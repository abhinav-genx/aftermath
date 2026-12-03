import { describe, it, expect, beforeEach } from "vitest";
import { freshDb } from "./helpers";
import { cacheLookup, cacheStore, invalidateForNodes } from "@/lib/cache/cache";
import { createNode, updateNode, getNode } from "@/lib/graph/store";
import { getDb } from "@/lib/db";
import { validatePatch, deterministicHunks, applyHunks, editsToHunks, diffToHunks, type SectionTask } from "@/lib/agent/patcher";
import { Governor, BudgetSchema, BudgetExceededError } from "@/lib/agent/governor";
import { ExtractionSchema, PatchSchema } from "@/lib/gemini/prompts";
import type { GNode } from "@/lib/graph/types";

describe("content-addressable cache", () => {
  beforeEach(() => {
    freshDb();
    getDb().insert("workspaces", { id: "w", name: "w", kind: "user", created_at: new Date().toISOString() });
  });

  it("hits only when every dependency hash is unchanged, and invalidates on change", () => {
    const n = createNode({ workspaceId: "w", type: "fact", label: "x", content: "v1", origin: "test" });
    const parts = () => ({ taskType: "patch", inputHash: "in", deps: [{ id: n, hash: getNode(n)!.hash }], model: "m", promptVersion: "p1" });
    expect(cacheLookup(parts()).hit).toBe(false);
    cacheStore(parts(), { ok: 1 }, { tokens: 500 });
    const hit = cacheLookup<{ ok: number }>(parts());
    expect(hit.hit && hit.output.ok).toBe(1);
    expect(hit.hit && hit.tokensSaved).toBe(500);

    // different model or prompt version → different key → miss
    expect(cacheLookup({ ...parts(), model: "other" }).hit).toBe(false);
    expect(cacheLookup({ ...parts(), promptVersion: "p2" }).hit).toBe(false);

    // dependency changes → entry invalidated
    const oldParts = parts();
    updateNode(n, { content: "v2" });
    expect(invalidateForNodes([n], "changed")).toBe(1);
    const miss = cacheLookup(oldParts);
    expect(miss.hit).toBe(false);
    expect(!miss.hit && miss.reason).toBe("stale");
  });

  it("can be disabled per run", () => {
    const parts = { taskType: "t", inputHash: "i", deps: [], model: "m", promptVersion: "v" };
    cacheStore(parts, 1, { tokens: 1 });
    expect(cacheLookup(parts, false).hit).toBe(false);
  });
});

function task(text: string, facts: { id: string; evidence: string; amount: number; newAmount: number | null; role?: "mention" | "semantic" | "derived" }[]): SectionTask {
  return {
    sectionNodeId: "s",
    documentId: "d",
    documentTitle: "Doc",
    expectedVersion: 3,
    heading: "H",
    text,
    textHash: "",
    level: 0,
    facts: facts.map((f) => ({
      node: { id: f.id, type: "value", key: null, label: f.id, content: f.evidence, value: { amount: f.amount, kind: "currency", role: f.role ?? "mention" }, sourceDocumentId: "d", sourceSectionId: "s", hash: "h", confidence: 1, status: "current", verification: "verified", origin: "test", evidence: f.evidence, version: 1 } as GNode,
      prop: { nodeId: f.id, oldAmount: f.amount, newAmount: f.newAmount, method: f.role === "derived" ? "formula" : f.role === "semantic" ? "semantic" : "copy", drivenBy: [] },
    })),
  };
}

describe("patch generation and validation", () => {
  const text = "## H\n\nUnit price: ₹499/month. Wellness stipend ₹499.\nTotal: ₹12,475\n";
  const t = task(text, [
    { id: "unit", evidence: "Unit price: ₹499/month.", amount: 499, newAmount: 699 },
    { id: "total", evidence: "Total: ₹12,475", amount: 12475, newAmount: 17475, role: "derived" },
  ]);

  it("patches only the literal inside the fact's evidence (not identical unrelated values)", () => {
    const { hunks, semantic } = deterministicHunks(t);
    expect(semantic).toHaveLength(0);
    const out = applyHunks(text, hunks);
    expect(out).toContain("Unit price: ₹699/month.");
    expect(out).toContain("Wellness stipend ₹499."); // unrelated ₹499 untouched
    expect(out).toContain("Total: ₹17,475");
  });

  it("passes all checks for a correct patch", () => {
    const { hunks } = deterministicHunks(t);
    const replacement = applyHunks(text, hunks);
    const v = validatePatch({ original: text, replacement, hunks: diffToHunks(text, replacement, "deterministic", ""), currentSectionText: text, expectedVersion: 3, currentVersion: 3, task: t, allowed: [699, 17475, 499, 12475], mustContain: hunks.map((h) => ({ factId: h.factId, text: h.replace })) });
    expect(v.pass).toBe(true);
  });

  it("rejects unsupported numbers, stale versions, changed sections and over-broad rewrites", () => {
    const bad = text.replace("₹499/month", "₹750/month");
    const v = validatePatch({ original: text, replacement: bad, hunks: diffToHunks(text, bad, "gemini-flash", ""), currentSectionText: text + "x", expectedVersion: 3, currentVersion: 4, task: t, allowed: [699, 17475], mustContain: [{ factId: "unit", text: "₹699/month" }] });
    const failed = v.checks.filter((c) => !c.pass).map((c) => c.name);
    expect(failed).toEqual(expect.arrayContaining(["document_version", "section_unchanged_since_plan", "no_unsupported_numbers", "values_match_authority"]));
    const rewrite = "## H\n\nCompletely different marketing copy that rewrites everything in the section entirely.\n";
    const v2 = validatePatch({ original: text, replacement: rewrite, hunks: diffToHunks(text, rewrite, "gemini-flash", ""), currentSectionText: text, expectedVersion: 3, currentVersion: 3, task: t, allowed: [], mustContain: [] });
    expect(v2.checks.find((c) => c.name === "unrelated_content_preserved")!.pass).toBe(false);
  });

  it("only accepts model edits that are exact, unique substrings", () => {
    const r = editsToHunks(text, [
      { find: "Unit price: ₹499/month.", replace: "Unit price: ₹699/month.", reason: "", confidence: 1 },
      { find: "not in text", replace: "x", reason: "", confidence: 1 },
      { find: "₹499", replace: "₹699", reason: "", confidence: 1 },
    ], "gemini-flash");
    expect(r.hunks).toHaveLength(1);
    expect(r.errors).toHaveLength(2);
  });

  it("validates structured model output schemas", () => {
    expect(PatchSchema.safeParse({ edits: [], needs_human_review: false, notes: "" }).success).toBe(true);
    expect(PatchSchema.safeParse({ edits: [{ find: "a" }] }).success).toBe(false);
    expect(ExtractionSchema.safeParse({ sections: [{ section_ref: "S0", items: [{ kind: "fact", label: "l", statement: "s", key: "k", quote: "q", value_kind: "none", amount: 0, unit: "", confidence: 0.9 }] }] }).success).toBe(true);
    expect(ExtractionSchema.safeParse({ sections: [{ section_ref: "S0", items: [{ kind: "opinion", label: "l" }] }] }).success).toBe(false);
  });
});

describe("governor budgets", () => {
  it("enforces call, token, cost and iteration limits", () => {
    const g = new Governor(BudgetSchema.parse({ maxModelCalls: 2, maxTokens: 1000, maxCostUsd: 0.01, maxIterations: 2 }));
    g.admit(100, "a");
    g.charge({ input: 300, output: 100, thinking: 0, cached: 0, costUsd: 0.001 });
    expect(() => g.admit(900, "big")).toThrow(BudgetExceededError);
    g.charge({ input: 100, output: 0, thinking: 0, cached: 0, costUsd: 0.02 });
    expect(() => g.admit(1, "third")).toThrow(/Model-call budget/);
    g.nextIteration("x");
    g.nextIteration("x");
    expect(() => g.nextIteration("x")).toThrow(/Iteration limit/);
  });
});
