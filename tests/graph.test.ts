import { describe, it, expect } from "vitest";
import { KnowledgeGraph, blastRadius, propagateValues, stronglyConnected, topologicalLevels } from "@/lib/graph/traversal";
import type { GEdge, GNode, FactValue, EdgeType } from "@/lib/graph/types";
import { evaluate } from "@/lib/graph/formula";
import { parseFormula } from "@/lib/graph/expr-parse";

let e = 0;
const node = (id: string, doc: string, value: Partial<FactValue> | null = null, type: GNode["type"] = "value"): GNode => ({
  id,
  type,
  key: null,
  label: id,
  content: "",
  value: value ? ({ amount: 0, kind: "number", role: "independent", ...value } as FactValue) : null,
  sourceDocumentId: doc,
  sourceSectionId: null,
  hash: `h_${id}`,
  confidence: 1,
  status: "current",
  verification: "verified",
  origin: "test",
  evidence: null,
  version: 1,
});
const doc = (id: string): GNode => ({ ...node(id, id, null, "document") });
const edge = (from: string, to: string, type: EdgeType = "DEPENDS_ON", extra: Partial<GEdge> = {}): GEdge => ({
  id: `e${++e}`,
  from,
  to,
  type,
  confidence: 1,
  status: "confirmed",
  origin: "test",
  evidence: null,
  ...extra,
});

describe("blast radius", () => {
  it("finds direct dependents through the reverse adjacency index", () => {
    const g = new KnowledgeGraph([doc("A"), doc("B"), doc("C"), node("src", "A"), node("dep", "B"), node("other", "C")], [edge("dep", "src"), edge("A", "src", "CONTAINS"), edge("B", "dep", "CONTAINS"), edge("C", "other", "CONTAINS")]);
    const r = blastRadius(g, ["src"]);
    expect(r.entries.map((x) => x.nodeId)).toContain("dep");
    expect(r.entries.find((x) => x.nodeId === "dep")!.depth).toBe(1);
    expect(r.unaffectedDocumentIds).toEqual(["C"]);
    expect(r.documents.map((d) => d.documentId).sort()).toEqual(["A", "B"]);
  });

  it("follows transitive dependencies and records depth + path", () => {
    const g = new KnowledgeGraph([node("a", "D"), node("b", "D"), node("c", "D"), node("d", "D")], [edge("b", "a"), edge("c", "b", "DERIVED_FROM"), edge("d", "c")]);
    const r = blastRadius(g, ["a"]);
    const d = r.entries.find((x) => x.nodeId === "d")!;
    expect(d.depth).toBe(3);
    expect(d.path).toEqual(["a", "b", "c", "d"]);
  });

  it("eliminates duplicate work: each node is visited once via its best path", () => {
    const g = new KnowledgeGraph([node("a", "D"), node("b", "D"), node("c", "D"), node("x", "D")], [edge("b", "a"), edge("c", "a"), edge("x", "b"), edge("x", "c")]);
    const r = blastRadius(g, ["a"]);
    expect(r.entries.filter((x) => x.nodeId === "x")).toHaveLength(1);
  });

  it("detects circular dependencies and blocks them for review", () => {
    const g = new KnowledgeGraph([node("a", "D"), node("b", "D"), node("c", "D")], [edge("b", "a"), edge("c", "b"), edge("b", "c")]);
    const r = blastRadius(g, ["a"]);
    expect(r.cycles.some((c) => c.includes("b") && c.includes("c"))).toBe(true);
    expect(r.entries.find((x) => x.nodeId === "b")!.classification).toBe("requires_review");
    // cyclic nodes are excluded from execution levels
    expect(r.executionLevels.flat()).not.toContain("b");
  });

  it("classifies candidate and low-confidence paths as possibly affected, and prunes very weak ones", () => {
    const g = new KnowledgeGraph(
      [node("a", "D"), node("cand", "D"), node("weak", "D")],
      [edge("cand", "a", "DEPENDS_ON", { status: "candidate", confidence: 0.6 }), edge("weak", "a", "RELATES_TO", { confidence: 0.2 })],
    );
    const r = blastRadius(g, ["a"]);
    expect(r.entries.find((x) => x.nodeId === "cand")!.classification).toBe("possibly_affected");
    expect(r.entries.find((x) => x.nodeId === "weak")).toBeUndefined();
  });

  it("flags CONTRADICTS conflicts and ignores non-propagating edge types", () => {
    const g = new KnowledgeGraph([node("a", "D"), node("b", "D"), node("z", "D")], [edge("b", "a"), edge("b", "z", "CONTRADICTS"), edge("z", "a", "SUPERSEDES")]);
    const r = blastRadius(g, ["a"]);
    expect(r.entries.find((x) => x.nodeId === "b")!.classification).toBe("blocked_conflict");
    expect(r.entries.find((x) => x.nodeId === "z")).toBeUndefined();
  });

  it("orders execution topologically", () => {
    const g = new KnowledgeGraph([node("a", "D"), node("b", "D"), node("c", "D")], [edge("b", "a"), edge("c", "b"), edge("c", "a")]);
    const levels = topologicalLevels(g, new Set(["a", "b", "c"]));
    expect(levels).toEqual([["a"], ["b"], ["c"]]);
    expect(stronglyConnected(g, new Set(["a", "b", "c"])).every((s) => s.length === 1)).toBe(true);
  });
});

describe("deterministic value propagation", () => {
  it("recalculates derived financial values exactly", () => {
    const price = node("price", "P", { amount: 499, kind: "currency", role: "source" });
    const fPrice = node("fprice", "F", { amount: 499, kind: "currency", role: "mention" });
    const subs = node("subs", "F", { amount: 1000, role: "source" });
    const mrr = node("mrr", "F", { amount: 499000, kind: "currency", role: "derived", formula: { op: "mul", args: [{ ref: "fprice" }, { ref: "subs" }] } });
    const annual = node("annual", "F", { amount: 5988000, kind: "currency", role: "derived", formula: { op: "mul", args: [{ ref: "mrr" }, { const: 12 }] } });
    const g = new KnowledgeGraph([price, fPrice, subs, mrr, annual], [edge("fprice", "price", "DERIVED_FROM"), edge("mrr", "fprice", "DERIVED_FROM"), edge("mrr", "subs", "DERIVED_FROM"), edge("annual", "mrr", "DERIVED_FROM")]);
    const p = propagateValues(g, new Map([["price", 699]]));
    expect(p.get("fprice")!.newAmount).toBe(699);
    expect(p.get("mrr")!.newAmount).toBe(699000);
    expect(p.get("annual")!.newAmount).toBe(8388000);
    expect(p.get("annual")!.oldAmount).toBe(5988000);
    expect(p.has("subs")).toBe(false); // prerequisites that did not change are untouched
  });

  it("copies a value only from a prerequisite that held the same value (regression: annual ← MRR)", () => {
    // live upload: "Annual Subscription Revenue" (no formula) was linked to BOTH MRR and the
    // pitch's annual target; it used to copy MRR's new value (₹6,99,000) instead of ₹83,88,000
    const price = node("price", "P", { amount: 499, kind: "currency", role: "source" });
    const subs = node("subs", "F", { amount: 1000, role: "source" });
    const mrr = node("mrr", "F", { amount: 499000, kind: "currency", role: "derived", formula: { op: "mul", args: [{ ref: "price" }, { ref: "subs" }] } });
    const target = node("target", "I", { amount: 5988000, kind: "currency", role: "derived", formula: { op: "mul", args: [{ ref: "mrr" }, { const: 12 }] } });
    const annual = node("annual", "F", { amount: 5988000, kind: "currency", role: "mention" });
    const orphan = node("orphan", "F", { amount: 123, kind: "currency", role: "mention" });
    const g = new KnowledgeGraph(
      [price, subs, mrr, target, annual, orphan],
      [edge("mrr", "price", "DERIVED_FROM"), edge("mrr", "subs", "DERIVED_FROM"), edge("target", "mrr", "DERIVED_FROM"), edge("annual", "mrr", "DERIVED_FROM"), edge("annual", "target", "DERIVED_FROM"), edge("orphan", "mrr", "DERIVED_FROM")],
    );
    const p = propagateValues(g, new Map([["price", 699]]));
    expect(p.get("annual")).toMatchObject({ method: "copy", newAmount: 8388000, drivenBy: ["target"] });
    // no prerequisite held its value → never guessed; left for a reviewed language-level patch
    expect(p.get("orphan")).toMatchObject({ method: "semantic", newAmount: null });
  });

  it("parses model-proposed formulas safely", () => {
    const ex = parseFormula("{a} * 12 * ({b} + 1)", new Set(["a", "b"]));
    expect(evaluate(ex, (r) => ({ a: 2, b: 3 })[r])).toBe(96);
    expect(() => parseFormula("{a} * process.exit()", new Set(["a"]))).toThrow();
    expect(() => parseFormula("{zzz} * 2", new Set(["a"]))).toThrow(/unknown id/);
  });
});
