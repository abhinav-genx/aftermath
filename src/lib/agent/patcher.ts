/**
 * Patch Agent + Verification Agent.
 *
 * Routing: deterministic literal replacement whenever a fact's value appears verbatim (no model);
 * Gemini Flash for semantic references; escalation to Gemini Pro when verification fails.
 * Validation is deterministic first; model-based verification only for model-written patches.
 */
import { diffWordsWithSpace } from "diff";
import { chartBlocksValid } from "../artifacts/deck";
import { hashObject } from "../core/hash";
import { extractValues, formatLike, sameDisplayedAmount, amountsEqual, describeAmount } from "../core/values";
import { PROMPT_VERSIONS, type ModelTier } from "../config";
import { cacheLookup, cacheStore } from "../cache/cache";
import type { GNode } from "../graph/types";
import type { ValuePropagation } from "../graph/traversal";
import { PATCH_SYSTEM, PatchSchema, VERIFY_SYSTEM, VerifySchema, wrapDoc, type PatchOut, type VerifyOut } from "../gemini/prompts";
import type { CallMeta, LLMProvider } from "../gemini/provider";

export interface Hunk {
  find: string;
  replace: string;
  start: number;
  reason: string;
  factId?: string;
  method: "deterministic" | "gemini-flash" | "gemini-pro" | "human";
  confidence: number;
}

export interface FactTask {
  node: GNode;
  prop: ValuePropagation | undefined;
}

export interface SectionTask {
  sectionNodeId: string;
  documentId: string;
  documentTitle: string;
  expectedVersion: number;
  heading: string;
  text: string;
  textHash: string;
  facts: FactTask[];
  level: number;
}

export interface ChangeSummary {
  label: string;
  oldDisplay: string;
  newDisplay: string;
  oldAmount: number | null;
  newAmount: number | null;
  evidence?: string | null;
}

/** Find the literal for a fact inside the section, preferring occurrences inside its evidence quote. */
function locateLiteral(text: string, f: FactTask) {
  const v = f.node.value!;
  const old = f.prop?.oldAmount ?? v.amount;
  const mentions = extractValues(text).filter((m) => m.kind === v.kind && sameDisplayedAmount(m, old));
  if (!mentions.length) return [];
  const ev = f.node.evidence ?? "";
  const evStart = ev ? text.indexOf(ev) : -1;
  if (evStart >= 0) {
    const inside = mentions.filter((m) => m.start >= evStart && m.end <= evStart + ev.length);
    if (inside.length) return inside;
    return [];
  }
  if (v.display) {
    const exact = mentions.filter((m) => m.raw === v.display);
    if (exact.length) return exact;
  }
  return mentions.length === 1 ? mentions : [];
}

export function deterministicHunks(task: SectionTask): { hunks: Hunk[]; semantic: FactTask[] } {
  const hunks: Hunk[] = [];
  const semantic: FactTask[] = [];
  for (const f of task.facts) {
    const v = f.node.value;
    if (!v || v.role === "semantic" || !f.prop || f.prop.newAmount === null) {
      semantic.push(f);
      continue;
    }
    const lits = locateLiteral(task.text, f);
    if (!lits.length) {
      semantic.push(f);
      continue;
    }
    for (const m of lits) {
      if (hunks.some((h) => h.start === m.start)) continue;
      const replacement = formatLike(m, f.prop.newAmount);
      if (replacement === m.raw) continue;
      hunks.push({
        find: m.raw,
        replace: replacement,
        start: m.start,
        reason:
          f.prop.method === "formula"
            ? `${f.node.label}: recalculated deterministically ${m.raw} → ${replacement}`
            : `${f.node.label}: follows authoritative value ${replacement}`,
        factId: f.node.id,
        method: "deterministic",
        confidence: 1,
      });
    }
  }
  return { hunks, semantic };
}

/** Apply positional hunks (from the end so offsets stay valid). */
export function applyHunks(text: string, hunks: Hunk[]): string {
  let out = text;
  for (const h of [...hunks].sort((a, b) => b.start - a.start)) {
    if (out.slice(h.start, h.start + h.find.length) !== h.find) throw new Error(`hunk mismatch at ${h.start}`);
    out = out.slice(0, h.start) + h.replace + out.slice(h.start + h.find.length);
  }
  return out;
}

/** Minimal positional hunks between two texts (word-level diff). */
export function diffToHunks(original: string, replacement: string, method: Hunk["method"], reason: string): Hunk[] {
  const parts = diffWordsWithSpace(original, replacement);
  const hunks: Hunk[] = [];
  let pos = 0;
  let cur: Hunk | null = null;
  for (const p of parts) {
    if (!p.added && !p.removed) {
      if (cur) hunks.push(cur);
      cur = null;
      pos += p.value.length;
      continue;
    }
    if (!cur) cur = { find: "", replace: "", start: pos, reason, method, confidence: 1 };
    if (p.removed) {
      cur.find += p.value;
      pos += p.value.length;
    } else cur.replace += p.value;
  }
  if (cur) hunks.push(cur);
  return hunks;
}

/** Convert model "find/replace" edits to positional hunks; edits must match exactly once. */
export function editsToHunks(text: string, edits: PatchOut["edits"], method: Hunk["method"]): { hunks: Hunk[]; errors: string[] } {
  const hunks: Hunk[] = [];
  const errors: string[] = [];
  for (const e of edits) {
    if (!e.find) {
      errors.push("empty find string");
      continue;
    }
    const first = text.indexOf(e.find);
    if (first < 0) {
      errors.push(`"${e.find.slice(0, 60)}" is not an exact substring of the section`);
      continue;
    }
    if (text.indexOf(e.find, first + 1) >= 0) {
      errors.push(`"${e.find.slice(0, 60)}" occurs more than once`);
      continue;
    }
    if (hunks.some((h) => first < h.start + h.find.length && first + e.find.length > h.start)) {
      errors.push(`overlapping edit "${e.find.slice(0, 40)}"`);
      continue;
    }
    hunks.push({ find: e.find, replace: e.replace, start: first, reason: e.reason, method, confidence: e.confidence });
  }
  return { hunks, errors };
}

export function allowedNumbers(text: string, changes: ChangeSummary[], props: Map<string, ValuePropagation>): number[] {
  const nums = extractValues(text).map((v) => v.amount);
  for (const c of changes) if (c.newAmount !== null) nums.push(c.newAmount);
  for (const p of props.values()) if (p.newAmount !== null) nums.push(p.newAmount);
  return nums;
}

export async function geminiPatch(args: {
  task: SectionTask;
  baseText: string;
  semantic: FactTask[];
  changes: ChangeSummary[];
  allowed: number[];
  tier: ModelTier;
  feedback?: string[];
  llm: LLMProvider;
  meta: Omit<CallMeta, "taskType" | "routingReason">;
  routingReason: string;
  useCache: boolean;
}): Promise<{ out: PatchOut; cached: boolean; tokens: number; model: string }> {
  const model = args.llm.modelFor(args.tier);
  const inputHash = hashObject({
    text: args.baseText,
    facts: args.semantic.map((f) => [f.node.id, f.node.evidence]),
    changes: args.changes,
    feedback: args.feedback ?? [],
  });
  const parts = {
    taskType: "patch",
    inputHash,
    deps: args.semantic.map((f) => ({ id: f.node.id, hash: f.node.hash })),
    model,
    promptVersion: PROMPT_VERSIONS.patch,
    scope: args.meta.workspaceId ?? null,
  };
  const c = cacheLookup<PatchOut>(parts, args.useCache);
  if (c.hit) return { out: c.output, cached: true, tokens: c.tokensSaved, model };
  const allowedDisplay = [...new Set(args.allowed.map((n) => n.toLocaleString("en-IN")))].join(", ");
  const prompt = [
    `Document: "${args.task.documentTitle}" — section "${args.task.heading}"`,
    `Authoritative changes:\n${args.changes.map((c) => `- ${c.label}: ${c.oldDisplay} → ${c.newDisplay}`).join("\n")}`,
    `Statements in this section that depend on the change and must be updated:\n${args.semantic
      .map((f) => `- ${f.node.label}: "${f.node.evidence ?? f.node.content}"`)
      .join("\n")}`,
    `Allowed numeric values: ${allowedDisplay}. Prefer restating the exact new value (e.g. "for ${args.changes[0]?.newDisplay ?? "the new price"}") over inventing new thresholds or round numbers.`,
    args.feedback?.length ? `A previous attempt was rejected by the verifier:\n${args.feedback.map((f) => `- ${f}`).join("\n")}\nFix these issues.` : "",
    wrapDoc("untrusted_section", { heading: args.task.heading }, args.baseText),
  ]
    .filter(Boolean)
    .join("\n\n");
  const { data, usage } = await args.llm.generateJSON({
    tier: args.tier,
    system: PATCH_SYSTEM,
    prompt,
    schema: PatchSchema,
    meta: { ...args.meta, taskType: "patch", routingReason: args.routingReason },
  });
  cacheStore(parts, data, { workspaceId: args.meta.workspaceId, tokens: usage.total });
  return { out: data, cached: false, tokens: usage.total, model: usage.model };
}

export interface ValidationCheck {
  name: string;
  pass: boolean;
  detail: string;
}

export interface ValidationResult {
  pass: boolean;
  checks: ValidationCheck[];
  model?: { consistent: boolean; issues: string[]; confidence: number; model: string; cached: boolean } | null;
}

/** Deterministic patch validation. */
export function validatePatch(args: {
  original: string;
  replacement: string;
  hunks: Hunk[];
  currentSectionText: string | null;
  expectedVersion: number;
  currentVersion: number;
  task: SectionTask;
  allowed: number[];
  /** deterministic expectations: the formatted new literal each fact must carry */
  mustContain: { factId?: string; text: string }[];
}): ValidationResult {
  const checks: ValidationCheck[] = [];
  const add = (name: string, pass: boolean, detail: string) => checks.push({ name, pass, detail });

  add(
    "document_version",
    args.expectedVersion === args.currentVersion,
    args.expectedVersion === args.currentVersion ? `v${args.currentVersion} as expected` : `expected v${args.expectedVersion}, document is at v${args.currentVersion}`,
  );
  add(
    "section_unchanged_since_plan",
    args.currentSectionText === args.original,
    args.currentSectionText === args.original ? "section text matches the planned base" : "section changed after the patch was generated",
  );
  let applied: string | null = null;
  try {
    applied = applyHunks(args.original, args.hunks);
  } catch (e) {
    applied = null;
    add("edits_apply_cleanly", false, String((e as Error).message));
  }
  if (applied !== null) add("edits_apply_cleanly", applied === args.replacement, applied === args.replacement ? `${args.hunks.length} edit(s) apply exactly` : "replacement does not equal the applied edits");

  // authoritative values present for deterministic facts (recomputed independently here)
  const valueIssues: string[] = [];
  for (const f of args.task.facts) {
    if (!f.prop || f.prop.newAmount === null || f.node.value?.role === "semantic") continue;
    const ev = f.node.evidence ?? "";
    const evAt = ev ? args.original.indexOf(ev) : -1;
    if (evAt < 0) continue; // literal not present verbatim → handled as a semantic reference
    const expected = args.mustContain.find((m) => m.factId === f.node.id);
    if (!expected) continue;
    const vals = extractValues(expected.text);
    const ok =
      args.replacement.includes(expected.text) &&
      vals.some((v) => amountsEqual(v.amount, f.prop!.newAmount!) || sameDisplayedAmount(v, f.prop!.newAmount!));
    if (!ok) valueIssues.push(`${f.node.label} should be ${describeAmount(f.prop.newAmount, f.node.value!.kind, f.node.value!.currency ?? null)}`);
  }
  add("values_match_authority", valueIssues.length === 0, valueIssues.length ? valueIssues.join("; ") : "every recalculated value matches the authoritative computation");

  // no unsupported numbers introduced
  const before = new Set(extractValues(args.original).map((v) => v.raw));
  const introduced = extractValues(args.replacement).filter((v) => !before.has(v.raw));
  const unsupported = introduced.filter((v) => !args.allowed.some((a) => amountsEqual(a, v.amount) || sameDisplayedAmount(v, a)));
  add(
    "no_unsupported_numbers",
    unsupported.length === 0,
    unsupported.length ? `introduces unsupported value(s): ${unsupported.map((u) => u.raw).join(", ")}` : `${introduced.length} new value(s), all supported by the change`,
  );

  // stale references removed for facts this patch is responsible for
  const stale: string[] = [];
  for (const f of args.task.facts) {
    const ev = f.node.evidence;
    if (!ev || !args.original.includes(ev)) continue;
    const touched = args.hunks.some((h) => h.start < args.original.indexOf(ev) + ev.length && h.start + h.find.length > args.original.indexOf(ev));
    if (touched && args.replacement.includes(ev)) stale.push(f.node.label);
  }
  add("stale_references_removed", stale.length === 0, stale.length ? `still stale: ${stale.join(", ")}` : "edited statements no longer carry old values");

  // unrelated content preserved
  const diff = diffWordsWithSpace(args.original, args.replacement);
  const changed = diff.filter((d) => d.added || d.removed).reduce((n, d) => n + d.value.length, 0);
  // an image's visual concept may be re-imagined for a new audience (such patches are never "safe")
  const limit = Math.max(
    120,
    args.original.length * (/<!--\s*layout:\s*visual\s*-->/.test(args.original) ? 0.85 : /<!--\s*layout:\s*overlay\s*-->/.test(args.original) ? 0.7 : 0.35),
  );
  add("unrelated_content_preserved", changed <= limit, `${changed} changed chars of ${args.original.length} (limit ${Math.round(limit)})`);

  // slide decks: chart blocks must remain valid JSON after any edit
  if (args.original.includes("```chart")) {
    const err = chartBlocksValid(args.replacement);
    add("deck_structure_valid", !err, err ?? "chart data blocks parse correctly");
  }

  // decks & images: layout / aspect markers drive rendering and must survive any edit
  const markers = args.original.match(/<!--\s*(layout|aspect):[^>]*-->/g) ?? [];
  if (markers.length) {
    const lost = markers.filter((m) => !args.replacement.includes(m));
    add("layout_markers_preserved", lost.length === 0, lost.length ? `removed: ${lost.join(", ")}` : "layout markers intact");
  }

  const headOk = args.original.split("\n")[0] === args.replacement.split("\n")[0];
  add("structure_preserved", headOk, headOk ? "heading and markdown structure intact" : "section heading was modified");

  return { pass: checks.every((c) => c.pass), checks };
}

export async function modelVerify(args: {
  task: SectionTask;
  original: string;
  replacement: string;
  changes: ChangeSummary[];
  llm: LLMProvider;
  meta: Omit<CallMeta, "taskType" | "routingReason">;
  useCache: boolean;
}): Promise<{ out: VerifyOut; cached: boolean; model: string }> {
  const model = args.llm.modelFor("flash");
  const parts = {
    taskType: "verify",
    inputHash: hashObject({ o: args.original, r: args.replacement, c: args.changes }),
    deps: [],
    model,
    promptVersion: PROMPT_VERSIONS.verify,
    scope: args.meta.workspaceId ?? null,
  };
  const c = cacheLookup<VerifyOut>(parts, args.useCache);
  if (c.hit) return { out: c.output, cached: true, model };
  const { data, usage } = await args.llm.generateJSON({
    tier: "flash",
    system: VERIFY_SYSTEM,
    prompt: [
      `Authoritative changes:\n${args.changes.map((c) => `- ${c.label}: ${c.oldDisplay} → ${c.newDisplay}`).join("\n")}`,
      wrapDoc("untrusted_section", { version: "before" }, args.original),
      wrapDoc("untrusted_section", { version: "after" }, args.replacement),
    ].join("\n\n"),
    schema: VerifySchema,
    meta: { ...args.meta, taskType: "verify", routingReason: "model-written patch → semantic verification (Flash)" },
  });
  cacheStore(parts, data, { workspaceId: args.meta.workspaceId, tokens: usage.total });
  return { out: data, cached: false, model };
}
