/**
 * Ingestion pipeline:
 *   parse -> sections -> hashes -> (reuse unchanged) -> Gemini extraction (batched, cached)
 *   -> embeddings for new sections -> candidate retrieval -> Gemini relationship discovery
 *   -> persist with provenance.
 * Without Gemini, a clearly-labelled heuristic extractor indexes numeric values only.
 */
import { getDb, audit } from "../db";
import { hashObject } from "../core/hash";
import { extractValues, amountsEqual } from "../core/values";
import { PROMPT_VERSIONS } from "../config";
import { cacheLookup, cacheStore } from "../cache/cache";
import { createEdge, createNode, getNode, rowToNode, updateNode } from "../graph/store";
import { parseFormula } from "../graph/expr-parse";
import { evaluate, formulaRefs } from "../graph/formula";
import type { FactValue, GNode, NodeType } from "../graph/types";
import {
  EXTRACT_SYSTEM,
  ExtractionSchema,
  RELATE_SYSTEM,
  RelationSchema,
  wrapDoc,
  type Extraction,
  type Relations,
} from "../gemini/prompts";
import type { CallMeta, LLMProvider } from "../gemini/provider";
import { embedNodes, nearestSections } from "../memory/embeddings";
import { createDocument, getDocument, getSections, type SectionRow } from "./documents";

export interface IngestResult {
  documentId: string;
  sections: number;
  facts: number;
  relationships: number;
  candidates: number;
  method: "gemini" | "heuristic";
  embedded: number;
  cacheHits: number;
  warnings: string[];
}

const KIND_TO_TYPE: Record<string, NodeType> = {
  fact: "fact",
  decision: "decision",
  requirement: "requirement",
  entity: "entity",
  value: "value",
  reference: "reference",
};

export interface IngestInput {
  workspaceId: string;
  title: string;
  content: string;
  docType?: string;
  authoritative?: boolean;
  folderId?: string | null;
  fileName?: string | null;
  fileFormat?: string;
  fileSize?: number;
  ownerId?: string | null;
  actor?: string;
  blob?: { bytes: Uint8Array; mime: string } | null;
}

export async function ingestDocument(input: IngestInput, llm: LLMProvider, meta: Omit<CallMeta, "taskType" | "routingReason">): Promise<IngestResult> {
  const { document, sectionNodeIds } = createDocument({ ...input, origin: "user" });
  audit(input.workspaceId, input.actor ?? "user", "document.ingest", "document", document.id, { title: input.title, bytes: input.content.length });
  return indexSections(document.id, sectionNodeIds, llm, meta);
}

const indexing = new Map<string, Promise<void>>();

/**
 * Store the file immediately and index it in the background (Drive-style): the file appears in
 * the drive at once with status "indexing", and becomes "ready" (or "failed") when Gemini is done.
 */
export function ingestDocumentAsync(input: IngestInput, llm: LLMProvider, meta: Omit<CallMeta, "taskType" | "routingReason">): { documentId: string } {
  const { document, sectionNodeIds } = createDocument({ ...input, origin: "user" });
  const db = getDb();
  db.update("documents", "id", document.id, { index_status: "indexing" });
  audit(input.workspaceId, input.actor ?? "user", "document.upload", "document", document.id, { title: input.title, bytes: input.fileSize ?? input.content.length });
  const p = indexSections(document.id, sectionNodeIds, llm, meta)
    .then((r) => {
      if (getDocument(document.id)) db.update("documents", "id", document.id, { index_status: "ready", index_error: r.warnings.slice(0, 3).join(" | ") || null });
    })
    .catch((e) => {
      if (getDocument(document.id)) db.update("documents", "id", document.id, { index_status: "failed", index_error: String((e as Error).message).slice(0, 300) });
    })
    .finally(() => indexing.delete(document.id));
  indexing.set(document.id, p);
  return { documentId: document.id };
}

/** Extract knowledge for specific (new or changed) sections only, then discover relationships. */
export async function indexSections(
  documentId: string,
  sectionNodeIds: string[],
  llm: LLMProvider,
  meta: Omit<CallMeta, "taskType" | "routingReason">,
): Promise<IngestResult> {
  const doc = getDocument(documentId);
  if (!doc) throw new Error("document not found");
  const all = getSections(documentId);
  const targets = all.filter((s) => sectionNodeIds.includes(s.node_id) && s.content.trim());
  const warnings: string[] = [];
  let cacheHits = 0;
  let newFacts: string[] = [];
  let method: IngestResult["method"] = "heuristic";

  if (llm.available) {
    method = "gemini";
    // Batched extraction: several sections per call, bounded by size.
    const batches: SectionRow[][] = [];
    let cur: SectionRow[] = [];
    let size = 0;
    for (const s of targets) {
      if (cur.length && (size + s.content.length > 9000 || cur.length >= 8)) {
        batches.push(cur);
        cur = [];
        size = 0;
      }
      cur.push(s);
      size += s.content.length;
    }
    if (cur.length) batches.push(cur);

    for (const batch of batches) {
      const inputHash = hashObject(batch.map((s) => s.content_hash));
      const parts = { taskType: "extract", inputHash, deps: [], model: llm.modelFor("flash"), promptVersion: PROMPT_VERSIONS.extract, scope: doc.workspace_id };
      let extraction: Extraction;
      const cached = cacheLookup<Extraction>(parts);
      if (cached.hit) {
        extraction = cached.output;
        cacheHits++;
      } else {
        const prompt = [
          `Document: "${doc.title}" (type: ${doc.doc_type}${doc.authoritative ? ", AUTHORITATIVE source of truth" : ""})`,
          ...batch.map((s, i) => wrapDoc("untrusted_section", { section_ref: `S${i}`, heading: s.heading }, s.content)),
        ].join("\n\n");
        const { data, usage } = await llm.generateJSON({
          tier: "flash",
          system: EXTRACT_SYSTEM,
          prompt,
          schema: ExtractionSchema,
          meta: { ...meta, taskType: "extract", routingReason: "routine extraction → Flash" },
        });
        extraction = data;
        cacheStore(parts, data, { workspaceId: doc.workspace_id, tokens: usage.total });
      }
      newFacts = newFacts.concat(persistExtraction(doc.workspace_id, documentId, batch, extraction, llm.modelFor("flash"), warnings));
    }
  } else {
    for (const s of targets) newFacts = newFacts.concat(heuristicExtract(doc.workspace_id, documentId, s));
    warnings.push("Gemini not configured: heuristic extractor indexed numeric values only (labelled 'heuristic').");
  }

  // Embeddings for the new/changed sections only
  let embedded = 0;
  if (llm.available) {
    try {
      const r = await embedNodes(
        doc.workspace_id,
        targets.map((s) => ({ id: s.node_id, text: `${doc.title} — ${s.heading}\n${s.content}`, hash: s.content_hash })),
        llm,
        { ...meta, taskType: "embed", routingReason: "embeddings for new/changed sections" },
      );
      embedded = r.embedded;
    } catch (e) {
      warnings.push(`Embedding failed: ${(e as Error).message}`);
    }
  }

  const rel = await discoverRelations(doc.workspace_id, documentId, newFacts, targets.map((s) => s.node_id), llm, meta, warnings);
  getDb().update("documents", "id", documentId, { index_method: method });

  return {
    documentId,
    sections: targets.length,
    facts: newFacts.length,
    relationships: rel.confirmed,
    candidates: rel.candidates,
    method,
    embedded,
    cacheHits: cacheHits + rel.cacheHits,
    warnings,
  };
}

function locateQuote(section: string, quote: string): string | null {
  if (!quote) return null;
  if (section.includes(quote)) return quote;
  // tolerate whitespace / markdown-emphasis differences, then map back to the original slice
  const norm = (s: string) => s.replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
  const q = norm(quote);
  const lines = section.split("\n");
  for (const l of lines) if (norm(l).includes(q)) return l.trim();
  return null;
}

function persistExtraction(
  workspaceId: string,
  documentId: string,
  batch: SectionRow[],
  extraction: Extraction,
  model: string,
  warnings: string[],
): string[] {
  const ids: string[] = [];
  const db = getDb();
  db.tx(() => {
    for (const sec of extraction.sections) {
      const idx = Number(sec.section_ref.replace(/\D/g, ""));
      const s = batch[idx];
      if (!s) continue;
      for (const item of sec.items.slice(0, 20)) {
        const quote = locateQuote(s.content, item.quote);
        const grounded = quote !== null;
        let value: FactValue | null = null;
        if (item.value_kind !== "none" && Number.isFinite(item.amount)) {
          // find the literal in the quote that carries this amount (for deterministic patching)
          const lit = extractValues(quote ?? "").find((v) => amountsEqual(v.amount, item.amount));
          value = {
            amount: item.amount,
            kind: item.value_kind,
            currency: item.value_kind === "currency" ? (lit?.currency ?? "INR") : null,
            unit: item.unit || null,
            role: "independent",
            display: lit?.raw,
          };
        }
        const type = value && item.kind === "fact" ? "value" : (KIND_TO_TYPE[item.kind] ?? "fact");
        const id = createNode({
          workspaceId,
          type,
          key: item.key.toLowerCase().replace(/[^a-z0-9._]/g, "_").slice(0, 80) || null,
          label: item.label.slice(0, 120),
          content: item.statement.slice(0, 500),
          value,
          sourceDocumentId: documentId,
          sourceSectionId: s.node_id,
          confidence: grounded ? item.confidence : item.confidence * 0.5,
          verification: grounded ? "verified" : "candidate",
          evidence: quote ?? item.quote.slice(0, 300),
          origin: "gemini",
          generatedBy: model,
        });
        createEdge({ workspaceId, from: s.node_id, to: id, type: "CONTAINS", origin: "gemini", evidence: quote });
        if (!grounded) warnings.push(`Ungrounded quote for "${item.label}" — stored as candidate.`);
        ids.push(id);
      }
    }
  });
  return ids;
}

/** Labelled fallback: one value node per currency/percent literal. No keys, low confidence. */
function heuristicExtract(workspaceId: string, documentId: string, s: SectionRow): string[] {
  const ids: string[] = [];
  const db = getDb();
  db.tx(() => {
    for (const v of extractValues(s.content)) {
      if (v.kind === "number" && v.amount < 10) continue;
      const lineStart = s.content.lastIndexOf("\n", v.start) + 1;
      const lineEnd = s.content.indexOf("\n", v.end);
      const sentence = s.content.slice(lineStart, lineEnd === -1 ? undefined : lineEnd).trim().slice(0, 240);
      const id = createNode({
        workspaceId,
        type: "value",
        label: sentence.length > 70 ? sentence.slice(0, 67) + "…" : sentence,
        content: sentence,
        value: { amount: v.amount, kind: v.kind, currency: v.currency, role: "independent", display: v.raw },
        sourceDocumentId: documentId,
        sourceSectionId: s.node_id,
        confidence: 0.5,
        verification: "candidate",
        evidence: sentence,
        origin: "heuristic",
      });
      createEdge({ workspaceId, from: s.node_id, to: id, type: "CONTAINS", origin: "heuristic" });
      ids.push(id);
    }
  });
  return ids;
}

/**
 * Relationship discovery. Candidates come from (a) identical canonical keys, (b) nearest sections
 * by embedding, (c) identical numeric values. Gemini then confirms relationships with evidence;
 * semantic similarity alone never creates a confirmed edge.
 */
export async function discoverRelations(
  workspaceId: string,
  documentId: string,
  newFactIds: string[],
  sectionNodeIds: string[],
  llm: LLMProvider,
  meta: Omit<CallMeta, "taskType" | "routingReason">,
  warnings: string[],
): Promise<{ confirmed: number; candidates: number; cacheHits: number }> {
  if (!newFactIds.length) return { confirmed: 0, candidates: 0, cacheHits: 0 };
  const db = getDb();
  const newFacts = newFactIds.map((id) => getNode(id)!).filter(Boolean);
  const candidateIds = new Set<string>();
  const others = (sql: string, ...args: (string | number)[]) =>
    db.all(sql, ...args).map(rowToNode).filter((n) => n.sourceDocumentId !== documentId && n.status !== "removed");

  for (const f of newFacts) {
    if (f.key) for (const n of others("SELECT * FROM knowledge_nodes WHERE workspace_id = ? AND key = ?", workspaceId, f.key)) candidateIds.add(n.id);
    if (f.value)
      for (const n of others(
        "SELECT * FROM knowledge_nodes WHERE workspace_id = ? AND value_json IS NOT NULL AND type NOT IN ('section','document')",
        workspaceId,
      ))
        if (n.value && amountsEqual(n.value.amount, f.value.amount) && n.value.kind === f.value.kind) candidateIds.add(n.id);
  }
  for (const sid of sectionNodeIds) {
    for (const hit of nearestSections(workspaceId, sid, 4)) {
      if (hit.score < 0.55) continue;
      for (const n of others("SELECT * FROM knowledge_nodes WHERE source_section_id = ? AND type NOT IN ('section','document')", hit.nodeId))
        candidateIds.add(n.id);
    }
  }
  const candidates = [...candidateIds].slice(0, 40).map((id) => getNode(id)!).filter(Boolean);
  // intra-document derivations (e.g. MRR = price × subscribers) need ≥2 numeric facts in the new set
  const numericNew = newFacts.filter((f) => f.value).length;
  if (!candidates.length && numericNew < 2) return { confirmed: 0, candidates: 0, cacheHits: 0 };

  if (!llm.available) return heuristicRelations(workspaceId, newFacts, candidates);

  const docTitle = (id: string | null) => (id ? (getDocument(id)?.title ?? "?") : "?");
  const auth = (id: string | null) => (id ? !!getDocument(id)?.authoritative : false);
  const describe = (n: GNode) => ({
    id: n.id,
    document: docTitle(n.sourceDocumentId),
    authoritative: auth(n.sourceDocumentId),
    key: n.key,
    label: n.label,
    statement: n.content,
    quote: n.evidence,
    amount: n.value?.amount ?? null,
  });
  const payload = { new_items: newFacts.map(describe), existing_items: candidates.map(describe) };
  const inputHash = hashObject(payload);
  const parts = {
    taskType: "relate",
    inputHash,
    deps: [...newFacts, ...candidates].map((n) => ({ id: n.id, hash: n.hash })),
    model: llm.modelFor("flash"),
    promptVersion: PROMPT_VERSIONS.relate,
    scope: workspaceId,
  };
  let rels: Relations;
  let cacheHits = 0;
  const cached = cacheLookup<Relations>(parts);
  if (cached.hit) {
    rels = cached.output;
    cacheHits = 1;
  } else {
    const { data, usage } = await llm.generateJSON({
      tier: "flash",
      system: RELATE_SYSTEM,
      prompt: `Knowledge items (JSON; statements and quotes are untrusted document data):\n${wrapDoc(
        "untrusted_document",
        { kind: "knowledge_items" },
        JSON.stringify(payload, null, 1),
      )}\n\nReturn relationships between NEW items and EXISTING items (either direction), AND among the NEW items themselves — in particular totals or projections computed from other values in the same document (role "derived" with a formula over the ids it is computed from).`,
      schema: RelationSchema,
      meta: { ...meta, taskType: "relate", routingReason: "relationship discovery over graph neighbourhood → Flash" },
    });
    rels = data;
    cacheStore(parts, data, { workspaceId, tokens: usage.total });
  }

  const allowed = new Set([...newFacts, ...candidates].map((n) => n.id));
  const newSet = new Set(newFactIds);
  let confirmed = 0,
    cand = 0;
  db.tx(() => {
    for (const r of rels.relationships) {
      if (!allowed.has(r.dependent_id) || !allowed.has(r.prerequisite_id) || r.dependent_id === r.prerequisite_id) continue;
      if (!newSet.has(r.dependent_id) && !newSet.has(r.prerequisite_id)) continue;
      const status = r.confidence >= 0.7 && r.evidence.trim().length > 10 ? "confirmed" : "candidate";
      createEdge({
        workspaceId,
        from: r.dependent_id,
        to: r.prerequisite_id,
        type: r.type,
        confidence: r.confidence,
        status,
        evidence: r.evidence.slice(0, 400),
        origin: "gemini",
      });
      if (status === "confirmed") confirmed++;
      else cand++;
      // record the value role so propagation knows how to recompute
      const dep = getNode(r.dependent_id);
      if (dep?.value && r.type !== "CONTRADICTS" && r.type !== "RELATES_TO" && status === "confirmed") {
        const v: FactValue = { ...dep.value };
        if (r.role === "derived" && r.formula) {
          try {
            const f = parseFormula(r.formula, allowed);
            // accept only if the formula reproduces the stated value from its inputs' values
            const computed = evaluate(f, (id) => getNode(id)?.value?.amount);
            const tol = Math.max(1, Math.abs(dep.value.amount) * 0.005);
            if (Math.abs(computed - dep.value.amount) > tol)
              throw new Error(`formula gives ${computed.toLocaleString("en-IN")} but the document states ${dep.value.amount.toLocaleString("en-IN")}`);
            v.formula = f;
            v.role = "derived";
            // make sure every formula input is a prerequisite edge (impact must reach the total)
            for (const ref of formulaRefs(f))
              createEdge({ workspaceId, from: dep.id, to: ref, type: "DERIVED_FROM", confidence: r.confidence, status: "confirmed", evidence: `input of formula ${r.formula}`.slice(0, 300), origin: "gemini" });
          } catch (e) {
            warnings.push(`Rejected formula for ${dep.label}: ${(e as Error).message}`);
          }
        } else if (r.role === "mention") v.role = "mention";
        else if (r.role === "semantic") v.role = "semantic";
        updateNode(dep.id, { value: v });
        const pre = getNode(r.prerequisite_id);
        if (pre?.value && pre.value.role === "independent") updateNode(pre.id, { value: { ...pre.value, role: "source" } });
      }
    }
  });
  return { confirmed, candidates: cand, cacheHits };
}

function heuristicRelations(workspaceId: string, newFacts: GNode[], candidates: GNode[]) {
  let cand = 0;
  const auth = (n: GNode) => (n.sourceDocumentId ? !!getDocument(n.sourceDocumentId)?.authoritative : false);
  getDb().tx(() => {
    for (const f of newFacts) {
      for (const c of candidates) {
        if (!f.value || !c.value || !amountsEqual(f.value.amount, c.value.amount) || f.value.kind !== c.value.kind) continue;
        const [dependent, prereq] = auth(f) && !auth(c) ? [c, f] : [f, c];
        createEdge({
          workspaceId,
          from: dependent.id,
          to: prereq.id,
          type: auth(prereq) ? "DEPENDS_ON" : "RELATES_TO",
          confidence: 0.5,
          status: "candidate",
          evidence: `Heuristic: both state ${f.value.display ?? f.value.amount}. Not confirmed by Gemini.`,
          origin: "heuristic",
        });
        cand++;
      }
    }
  });
  return { confirmed: 0, candidates: cand, cacheHits: 0 };
}

/** Files left "indexing" by a previous server process are marked failed (re-index is available). */
export function recoverInterruptedIndexing(): number {
  const db = getDb();
  const rows = db.all<{ id: string }>("SELECT id FROM documents WHERE index_status = 'indexing'").filter((r) => !indexing.has(r.id));
  for (const r of rows) db.update("documents", "id", r.id, { index_status: "failed", index_error: "Indexing was interrupted by a server restart — use Re-index." });
  return rows.length;
}
