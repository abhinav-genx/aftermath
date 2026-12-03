/**
 * Incremental change detection. Deterministic first:
 *   1. split the new version into sections and hash them
 *   2. match to previous sections (hash -> heading -> position/similarity); unchanged sections
 *      keep their node ids and facts untouched
 *   3. for modified sections, diff numeric literals to obtain precise old -> new values and map
 *      them to fact nodes
 *   4. formatting-only edits are recognised and ignored
 * Gemini is only consulted for non-numeric (semantic) edits.
 */
import { diffArrays } from "diff";
import { getDb, newId, nowIso, audit } from "../db";
import { hashObject } from "../core/hash";
import { jaccard, normalizeForCompare, sanitizeText, splitSections, wordSet, type ParsedSection } from "../core/sections";
import { extractValues, sameDisplayedAmount, type ValueMention } from "../core/values";
import { PROMPT_VERSIONS } from "../config";
import { cacheLookup, cacheStore, invalidateForNodes } from "../cache/cache";
import { factsInSection, updateNode } from "../graph/store";
import { CLASSIFY_SYSTEM, ClassifySchema, wrapDoc, type ClassifyOut } from "../gemini/prompts";
import type { CallMeta, LLMProvider } from "../gemini/provider";
import { markMemoryStale } from "../memory/memory";
import { getDocument, getSections, writeNewVersion, type SectionRow } from "../ingest/documents";

export interface SectionMatch {
  index: number; // index in new sections
  status: "unchanged" | "modified" | "added";
  old?: SectionRow;
}

export function matchSections(oldS: SectionRow[], newS: ParsedSection[]): { matches: SectionMatch[]; removed: SectionRow[] } {
  const used = new Set<string>();
  const matches: SectionMatch[] = newS.map((_, index) => ({ index, status: "added" }));
  // 1. exact hash
  newS.forEach((s, i) => {
    const o = oldS.find((x) => !used.has(x.id) && x.content_hash === s.hash);
    if (o) {
      used.add(o.id);
      matches[i] = { index: i, status: "unchanged", old: o };
    }
  });
  // 2. same heading
  newS.forEach((s, i) => {
    if (matches[i].status !== "added") return;
    const o = oldS.find((x) => !used.has(x.id) && normalizeForCompare(x.heading) === normalizeForCompare(s.heading));
    if (o) {
      used.add(o.id);
      matches[i] = { index: i, status: "modified", old: o };
    }
  });
  // 3. best similarity
  newS.forEach((s, i) => {
    if (matches[i].status !== "added") return;
    let best: SectionRow | undefined;
    let bestScore = 0.5;
    for (const o of oldS) {
      if (used.has(o.id)) continue;
      const sc = jaccard(wordSet(o.content), wordSet(s.content));
      if (sc > bestScore) {
        best = o;
        bestScore = sc;
      }
    }
    if (best) {
      used.add(best.id);
      matches[i] = { index: i, status: "modified", old: best };
    }
  });
  return { matches, removed: oldS.filter((o) => !used.has(o.id)) };
}

export interface ValuePair {
  old: ValueMention;
  new: ValueMention;
}

/** Align numeric literals between two versions of a section. */
export function diffValues(oldText: string, newText: string): { pairs: ValuePair[]; added: ValueMention[]; removed: ValueMention[] } {
  const a = extractValues(oldText);
  const b = extractValues(newText);
  const parts = diffArrays(a, b, { comparator: (x, y) => x.raw === y.raw });
  const pairs: ValuePair[] = [];
  const added: ValueMention[] = [];
  const removed: ValueMention[] = [];
  for (let p = 0; p < parts.length; p++) {
    const part = parts[p];
    if (!part.added && !part.removed) {
      continue;
    }
    if (part.removed && parts[p + 1]?.added) {
      const rem = part.value as ValueMention[];
      const add = parts[p + 1].value as ValueMention[];
      const n = Math.min(rem.length, add.length);
      for (let k = 0; k < n; k++) {
        if (rem[k].kind === add[k].kind) pairs.push({ old: rem[k], new: add[k] });
        else {
          removed.push(rem[k]);
          added.push(add[k]);
        }
      }
      removed.push(...rem.slice(n));
      added.push(...add.slice(n));
      p++;
    } else if (part.removed) {
      removed.push(...(part.value as ValueMention[]));
    } else {
      added.push(...(part.value as ValueMention[]));
    }
  }
  return { pairs, added, removed };
}

/** Text with numeric literals masked, for "did anything besides numbers change?" */
function maskValues(text: string): string {
  let out = "";
  let last = 0;
  for (const v of extractValues(text)) {
    out += text.slice(last, v.start) + "§";
    last = v.end;
  }
  return normalizeForCompare(out + text.slice(last));
}

export function classifySectionChange(oldText: string, newText: string): "formatting" | "value_change" | "semantic" | "mixed" {
  if (normalizeForCompare(oldText) === normalizeForCompare(newText)) return "formatting";
  const { pairs, added, removed } = diffValues(oldText, newText);
  const textChanged = maskValues(oldText) !== maskValues(newText);
  const valueChanged = pairs.length > 0 || added.length > 0 || removed.length > 0;
  if (valueChanged && !textChanged) return "value_change";
  if (valueChanged && textChanged) return "mixed";
  return "semantic";
}

export interface FactValueChange {
  factId: string;
  label: string;
  oldAmount: number;
  newAmount: number;
  oldRaw: string;
  newRaw: string;
}

export interface ChangeEventRow {
  id: string;
  document_id: string;
  section_id: string | null;
  classification: string;
  previous_value: string | null;
  updated_value: string | null;
  affected_fact_ids: string;
  value_changes_json: string;
  confidence: number;
  method: string;
  evidence: string | null;
  from_version: number;
  to_version: number;
  created_at: string;
}

export interface UpdateResult {
  documentId: string;
  fromVersion: number;
  toVersion: number;
  unchangedSections: number;
  modifiedSections: number;
  addedSections: string[];
  removedSections: number;
  changeEvents: ChangeEventRow[];
  invalidatedCache: number;
  staleMemories: number;
  semanticSections: string[];
  noop: boolean;
}

/**
 * Apply a user edit: new version, section reuse, deterministic value-change events, cache and
 * memory invalidation. All inside one transaction.
 */
export function applyDocumentEdit(
  documentId: string,
  rawContent: string,
  meta: { actor: string; reason?: string; expectedVersion?: number },
): UpdateResult {
  const db = getDb();
  const content = sanitizeText(rawContent);
  return db.tx(() => {
    const doc = getDocument(documentId);
    if (!doc) throw new Error("document not found");
    if (meta.expectedVersion !== undefined && meta.expectedVersion !== doc.current_version)
      throw new VersionConflictError(documentId, meta.expectedVersion, doc.current_version);
    const base: UpdateResult = {
      documentId,
      fromVersion: doc.current_version,
      toVersion: doc.current_version,
      unchangedSections: 0,
      modifiedSections: 0,
      addedSections: [],
      removedSections: 0,
      changeEvents: [],
      invalidatedCache: 0,
      staleMemories: 0,
      semanticSections: [],
      noop: true,
    };
    if (content === doc.content) return base;

    const oldSections = getSections(documentId);
    const parsed = splitSections(content);
    const { matches, removed } = matchSections(oldSections, parsed);
    const nodeIds = matches.map((m) => m.old?.node_id ?? null);
    const { version, sectionNodeIds } = writeNewVersion(doc, content, parsed, nodeIds, {
      createdBy: meta.actor,
      reason: meta.reason ?? "edited",
    });

    const changedNodes: string[] = [];
    const events: ChangeEventRow[] = [];
    const t = nowIso();
    for (const m of matches) {
      const sectionNodeId = sectionNodeIds[m.index];
      const newText = parsed[m.index].content;
      if (m.status === "unchanged") {
        base.unchangedSections++;
        continue;
      }
      if (m.status === "added") {
        base.addedSections.push(sectionNodeId);
        changedNodes.push(sectionNodeId);
        events.push(
          insertEvent({
            workspace_id: doc.workspace_id,
            document_id: documentId,
            section_id: sectionNodeId,
            from_version: doc.current_version,
            to_version: version,
            classification: "added",
            evidence: newText.slice(0, 300),
            method: "deterministic",
            confidence: 1,
            created_at: t,
          }),
        );
        continue;
      }
      base.modifiedSections++;
      const oldText = m.old!.content;
      const cls = classifySectionChange(oldText, newText);
      changedNodes.push(sectionNodeId);
      if (cls === "formatting") {
        events.push(
          insertEvent({
            workspace_id: doc.workspace_id,
            document_id: documentId,
            section_id: sectionNodeId,
            from_version: doc.current_version,
            to_version: version,
            classification: "formatting",
            method: "deterministic",
            confidence: 1,
            evidence: "whitespace/markdown-only change",
            created_at: t,
          }),
        );
        continue;
      }
      const { pairs } = diffValues(oldText, newText);
      const facts = factsInSection(sectionNodeId);
      const valueChanges: FactValueChange[] = [];
      for (const p of pairs) {
        for (const f of facts) {
          if (!f.value || f.value.kind !== p.old.kind) continue;
          if (!sameDisplayedAmount(p.old, f.value.amount)) continue;
          if (f.evidence && !f.evidence.includes(p.old.raw) && f.value.display !== p.old.raw) continue;
          if (valueChanges.some((v) => v.factId === f.id)) continue;
          valueChanges.push({ factId: f.id, label: f.label, oldAmount: f.value.amount, newAmount: p.new.amount, oldRaw: p.old.raw, newRaw: p.new.raw });
          updateNode(f.id, {
            value: { ...f.value, amount: p.new.amount, display: p.new.raw },
            evidence: f.evidence ? f.evidence.split(p.old.raw).join(p.new.raw) : f.evidence,
            content: f.content.split(p.old.raw).join(p.new.raw),
            status: "current",
          });
          changedNodes.push(f.id);
        }
      }
      if (cls === "semantic" || cls === "mixed") base.semanticSections.push(sectionNodeId);
      events.push(
        insertEvent({
          workspace_id: doc.workspace_id,
          document_id: documentId,
          section_id: sectionNodeId,
          from_version: doc.current_version,
          to_version: version,
          classification: valueChanges.length ? "value_change" : cls === "value_change" ? "value_change" : "semantic",
          previous_value: pairs.map((p) => p.old.raw).join(", ") || null,
          updated_value: pairs.map((p) => p.new.raw).join(", ") || null,
          affected_fact_ids: JSON.stringify(valueChanges.map((v) => v.factId)),
          value_changes_json: JSON.stringify(valueChanges),
          method: "deterministic",
          confidence: valueChanges.length ? 1 : 0.6,
          evidence: pairs.length
            ? pairs.map((p) => `${p.old.raw} → ${p.new.raw}`).join("; ")
            : "text changed without numeric differences",
          details_json: JSON.stringify({ sectionClass: cls, unmatchedPairs: pairs.length - valueChanges.length }),
          created_at: t,
        }),
      );
    }
    for (const r of removed) {
      base.removedSections++;
      updateNode(r.node_id, { status: "removed" });
      for (const f of factsInSection(r.node_id)) updateNode(f.id, { status: "removed" });
      changedNodes.push(r.node_id);
      events.push(
        insertEvent({
          workspace_id: doc.workspace_id,
          document_id: documentId,
          section_id: r.node_id,
          from_version: doc.current_version,
          to_version: version,
          classification: "removed",
          evidence: r.content.slice(0, 300),
          method: "deterministic",
          confidence: 1,
          created_at: t,
        }),
      );
    }
    base.invalidatedCache = invalidateForNodes(changedNodes, `document ${doc.slug} v${version}`);
    base.staleMemories = markMemoryStale(changedNodes, `document ${doc.title} changed (v${version})`);
    audit(doc.workspace_id, meta.actor, "document.edit", "document", documentId, {
      from: doc.current_version,
      to: version,
      events: events.map((e) => e.classification),
    });
    return { ...base, toVersion: version, changeEvents: events, noop: false };
  });
}

function insertEvent(e: Record<string, unknown>): ChangeEventRow {
  const id = newId("chg");
  getDb().insert("change_events", { id, affected_fact_ids: "[]", value_changes_json: "[]", ...e });
  return getDb().get("SELECT * FROM change_events WHERE id = ?", id) as unknown as ChangeEventRow;
}

export class VersionConflictError extends Error {
  constructor(
    public documentId: string,
    public expected: number,
    public actual: number,
  ) {
    super(`Version conflict on ${documentId}: expected v${expected}, found v${actual}`);
    this.name = "VersionConflictError";
  }
}

/** Gemini interpretation of a non-numeric edit (only called when needed; cached). */
export async function classifySemanticChange(
  workspaceId: string,
  oldText: string,
  newText: string,
  llm: LLMProvider,
  meta: Omit<CallMeta, "taskType" | "routingReason">,
): Promise<ClassifyOut | null> {
  if (!llm.available) return null;
  const parts = {
    taskType: "classify",
    inputHash: hashObject({ oldText, newText }),
    deps: [],
    model: llm.modelFor("flash"),
    promptVersion: PROMPT_VERSIONS.classify,
    scope: workspaceId,
  };
  const c = cacheLookup<ClassifyOut>(parts);
  if (c.hit) return c.output;
  const { data, usage } = await llm.generateJSON({
    tier: "flash",
    system: CLASSIFY_SYSTEM,
    prompt: `${wrapDoc("untrusted_section", { version: "before" }, oldText)}\n\n${wrapDoc("untrusted_section", { version: "after" }, newText)}`,
    schema: ClassifySchema,
    meta: { ...meta, taskType: "classify", routingReason: "non-numeric edit needs semantic interpretation → Flash" },
  });
  cacheStore(parts, data, { workspaceId, tokens: usage.total });
  return data;
}
