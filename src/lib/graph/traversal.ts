/**
 * Blast Radius Engine — pure, deterministic graph algorithms (no model calls).
 *
 * Edges point from dependent -> prerequisite. Impact flows the opposite way, so traversal walks
 * the reverse adjacency index (prerequisite -> dependents) breadth-first from the changed nodes.
 */
import { evaluate, formulaRefs } from "./formula";
import { IMPACT_SEVERITY, type GEdge, type GNode, type ImpactClass } from "./types";
import { amountsEqual } from "../core/values";

function isSyncedWith(node: GNode, roots: Set<string>, graph: KnowledgeGraph): boolean {
  const st = node.value?.syncedTo;
  if (!st) return false;
  const relevant = [...roots].filter((r) => r in st);
  return relevant.length > 0 && relevant.every((r) => graph.nodes.get(r)?.hash === st[r]);
}

export interface ImpactLink {
  dependent: string;
  prerequisite: string;
  weak: boolean;
}

/** Map a typed edge to the direction impact travels, or null when it does not propagate. */
export function impactDirection(e: GEdge): ImpactLink | null {
  switch (e.type) {
    case "DEPENDS_ON":
    case "DERIVED_FROM":
    case "REFERENCES":
    case "CONTAINS":
    case "GENERATED_BY":
      return { dependent: e.from, prerequisite: e.to, weak: false };
    case "USED_BY": // prerequisite USED_BY consumer
      return { dependent: e.to, prerequisite: e.from, weak: false };
    case "RELATES_TO":
      return { dependent: e.from, prerequisite: e.to, weak: true };
    default: // SUPERSEDES, CONTRADICTS: informational, no propagation
      return null;
  }
}

export class KnowledgeGraph {
  readonly nodes = new Map<string, GNode>();
  readonly edges: GEdge[] = [];
  /** prerequisite id -> outgoing impact links (reverse adjacency index) */
  readonly dependentsOf = new Map<string, { edge: GEdge; link: ImpactLink }[]>();
  /** dependent id -> its prerequisites */
  readonly prerequisitesOf = new Map<string, { edge: GEdge; link: ImpactLink }[]>();

  constructor(nodes: GNode[], edges: GEdge[]) {
    for (const n of nodes) this.nodes.set(n.id, n);
    for (const e of edges) {
      if (!this.nodes.has(e.from) || !this.nodes.has(e.to)) continue;
      this.edges.push(e);
      const link = impactDirection(e);
      if (!link) continue;
      push(this.dependentsOf, link.prerequisite, { edge: e, link });
      push(this.prerequisitesOf, link.dependent, { edge: e, link });
    }
  }

  documentOf(id: string): string | null {
    const n = this.nodes.get(id);
    if (!n) return null;
    if (n.type === "document") return n.id;
    return n.sourceDocumentId;
  }

  documentNodes(): GNode[] {
    return [...this.nodes.values()].filter((n) => n.type === "document");
  }
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V) {
  const arr = m.get(k);
  if (arr) arr.push(v);
  else m.set(k, [v]);
}

export interface BlastOptions {
  /** Paths whose cumulative confidence drops below this are pruned entirely. */
  minConfidence?: number;
  /** Paths below this (or through candidate edges) are classified "possibly affected". */
  reviewThreshold?: number;
  maxDepth?: number;
  /** Expected new numeric values (from propagateValues) for synchronisation checks. */
  expected?: Map<string, ValuePropagation>;
}

export interface ImpactEntry {
  nodeId: string;
  depth: number;
  confidence: number;
  /** node ids from a root to this node */
  path: string[];
  edgeIds: string[];
  viaCandidate: boolean;
  viaWeak: boolean;
  classification: ImpactClass;
  reasons: string[];
}

export interface DocumentImpact {
  documentId: string;
  classification: ImpactClass;
  nodeIds: string[];
  minDepth: number;
  reasons: string[];
}

export interface BlastResult {
  roots: string[];
  entries: ImpactEntry[];
  documents: DocumentImpact[];
  unaffectedDocumentIds: string[];
  cycles: string[][];
  executionLevels: string[][];
  totals: {
    nodes: number;
    documents: number;
    affectedNodes: number;
    affectedDocuments: number;
    affectedPct: number;
    affectedNodePct: number;
    edgesTraversed: number;
    byClass: Record<ImpactClass, number>;
  };
}

/**
 * BFS over the reverse dependency graph. Each node is visited once with its best-confidence path
 * (duplicate task elimination); cycles are detected with Tarjan's SCC on the impacted subgraph.
 */
export function blastRadius(graph: KnowledgeGraph, roots: string[], opts: BlastOptions = {}): BlastResult {
  const minConfidence = opts.minConfidence ?? 0.3;
  const reviewThreshold = opts.reviewThreshold ?? 0.7;
  const maxDepth = opts.maxDepth ?? 16;
  const rootSet = new Set(roots.filter((r) => graph.nodes.has(r)));

  const best = new Map<string, ImpactEntry>();
  const queue: ImpactEntry[] = [];
  for (const r of rootSet) {
    const e: ImpactEntry = {
      nodeId: r,
      depth: 0,
      confidence: 1,
      path: [r],
      edgeIds: [],
      viaCandidate: false,
      viaWeak: false,
      classification: "requires_update",
      reasons: ["changed at source"],
    };
    best.set(r, e);
    queue.push(e);
  }

  let edgesTraversed = 0;
  while (queue.length) {
    const cur = queue.shift()!;
    if (cur.depth >= maxDepth) continue;
    for (const { edge, link } of graph.dependentsOf.get(cur.nodeId) ?? []) {
      edgesTraversed++;
      const dep = link.dependent;
      if (cur.path.includes(dep)) continue; // back-edge: cycle, handled by SCC below
      const conf = cur.confidence * edge.confidence * (link.weak ? 0.75 : 1);
      if (conf < minConfidence) continue;
      const prev = best.get(dep);
      if (prev && (prev.depth === 0 || prev.confidence >= conf)) continue;
      const entry: ImpactEntry = {
        nodeId: dep,
        depth: cur.depth + 1,
        confidence: conf,
        path: [...cur.path, dep],
        edgeIds: [...cur.edgeIds, edge.id],
        viaCandidate: cur.viaCandidate || edge.status === "candidate",
        viaWeak: cur.viaWeak || link.weak,
        classification: "requires_update",
        reasons: [],
      };
      best.set(dep, entry);
      queue.push(entry);
    }
  }

  const impacted = new Set(best.keys());
  const cycles = stronglyConnected(graph, impacted).filter((c) => c.length > 1 || selfLoop(graph, c[0]));
  const inCycle = new Set(cycles.flat());

  // Conflicts: CONTRADICTS edges touching impacted nodes
  const conflicted = new Set<string>();
  for (const e of graph.edges) {
    if (e.type !== "CONTRADICTS") continue;
    if (impacted.has(e.from) || impacted.has(e.to)) {
      conflicted.add(e.from);
      conflicted.add(e.to);
    }
  }

  // Classify leaf (non-structural) nodes first
  const structural = (id: string) => {
    const t = graph.nodes.get(id)!.type;
    return t === "section" || t === "document";
  };
  for (const entry of best.values()) {
    if (entry.depth === 0 || structural(entry.nodeId)) continue;
    const node = graph.nodes.get(entry.nodeId)!;
    const exp = opts.expected?.get(entry.nodeId);
    if (inCycle.has(entry.nodeId)) {
      entry.classification = "requires_review";
      entry.reasons.push("part of a dependency cycle — blocked for controlled resolution");
    } else if (conflicted.has(entry.nodeId)) {
      entry.classification = "blocked_conflict";
      entry.reasons.push("contradicts another affected fact");
    } else if (entry.viaCandidate || entry.viaWeak || entry.confidence < reviewThreshold) {
      entry.classification = "possibly_affected";
      entry.reasons.push(
        entry.viaCandidate
          ? "reached through an unconfirmed (candidate) relationship"
          : entry.viaWeak
            ? "reached through a weak RELATES_TO link"
            : `path confidence ${entry.confidence.toFixed(2)} below threshold`,
      );
    } else if (isSyncedWith(node, rootSet, graph)) {
      entry.classification = "already_synchronized";
      entry.reasons.push("synchronised against the current source in a previous run");
    } else if (exp && exp.newAmount !== null && node.value && amountsEqual(node.value.amount, exp.newAmount)) {
      entry.classification = "already_synchronized";
      entry.reasons.push("already holds the expected value");
    } else if (node.value?.role === "semantic") {
      entry.classification = "requires_update";
      entry.reasons.push("semantic reference — needs a language-level rewrite");
    } else if (exp?.method === "formula") {
      entry.reasons.push("derived value — recalculated deterministically");
    } else {
      entry.reasons.push("direct dependency on a changed fact");
    }
  }
  // Structural nodes inherit the most severe class of what they contain
  const leaves = [...best.values()].filter((e) => !structural(e.nodeId));
  for (const entry of best.values()) {
    if (entry.depth === 0 || !structural(entry.nodeId)) continue;
    const s = graph.nodes.get(entry.nodeId)!;
    const pool = leaves.filter((c) => {
      const n = graph.nodes.get(c.nodeId)!;
      return s.type === "section" ? n.sourceSectionId === s.id : n.sourceDocumentId === s.id;
    });
    const worst = pool.reduce<ImpactClass | null>((w, c) => {
      const cls: ImpactClass = c.depth === 0 ? "requires_update" : c.classification;
      return w === null || IMPACT_SEVERITY[cls] > IMPACT_SEVERITY[w] ? cls : w;
    }, null);
    entry.classification = worst ?? (entry.viaCandidate ? "possibly_affected" : "requires_update");
    entry.reasons.push("contains affected knowledge");
  }

  // Document roll-up
  const docMap = new Map<string, DocumentImpact>();
  for (const entry of best.values()) {
    const docId = graph.documentOf(entry.nodeId);
    if (!docId) continue;
    const node = graph.nodes.get(entry.nodeId)!;
    let d = docMap.get(docId);
    if (!d) {
      d = { documentId: docId, classification: "unaffected", nodeIds: [], minDepth: Infinity, reasons: [] };
      docMap.set(docId, d);
    }
    d.nodeIds.push(entry.nodeId);
    d.minDepth = Math.min(d.minDepth, entry.depth);
    if (node.type !== "document" && node.type !== "section" && entry.depth > 0) {
      if (IMPACT_SEVERITY[entry.classification] > IMPACT_SEVERITY[d.classification]) d.classification = entry.classification;
      for (const r of entry.reasons) if (!d.reasons.includes(r)) d.reasons.push(r);
    }
    if (entry.depth === 0) d.reasons.unshift("contains the changed source fact");
  }
  for (const d of docMap.values()) {
    // the source document itself is already up to date unless it also holds derived values
    if (d.classification === "unaffected" && d.minDepth === 0) d.classification = "already_synchronized";
  }

  const allDocs = graph.documentNodes().map((n) => n.id);
  const affectedDocs = [...docMap.values()].filter((d) => d.classification !== "unaffected" || d.minDepth === 0);
  const unaffectedDocumentIds = allDocs.filter((id) => !docMap.has(id));
  const entries = [...best.values()].filter((e) => e.depth > 0).sort((a, b) => a.depth - b.depth);

  const byClass: Record<ImpactClass, number> = {
    requires_update: 0,
    possibly_affected: 0,
    requires_review: 0,
    unaffected: 0,
    already_synchronized: 0,
    blocked_conflict: 0,
  };
  for (const e of entries) byClass[e.classification]++;
  byClass.unaffected = graph.nodes.size - best.size;

  return {
    roots: [...rootSet],
    entries,
    documents: affectedDocs.sort((a, b) => a.minDepth - b.minDepth),
    unaffectedDocumentIds,
    cycles,
    executionLevels: topologicalLevels(graph, impacted, inCycle),
    totals: {
      nodes: graph.nodes.size,
      documents: allDocs.length,
      affectedNodes: best.size,
      affectedDocuments: affectedDocs.length,
      affectedPct: allDocs.length ? (affectedDocs.length / allDocs.length) * 100 : 0,
      affectedNodePct: graph.nodes.size ? (best.size / graph.nodes.size) * 100 : 0,
      edgesTraversed,
      byClass,
    },
  };
}

function selfLoop(graph: KnowledgeGraph, id: string): boolean {
  return (graph.dependentsOf.get(id) ?? []).some(({ link }) => link.dependent === id);
}

/** Tarjan's strongly connected components restricted to `subset`. */
export function stronglyConnected(graph: KnowledgeGraph, subset: Set<string>): string[][] {
  let index = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];

  const strong = (v: string) => {
    // iterative DFS to avoid recursion limits on large graphs
    const work: { v: string; i: number }[] = [{ v, i: 0 }];
    idx.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);
    while (work.length) {
      const top = work[work.length - 1];
      const deps = (graph.dependentsOf.get(top.v) ?? []).map((d) => d.link.dependent).filter((d) => subset.has(d));
      if (top.i < deps.length) {
        const w = deps[top.i++];
        if (!idx.has(w)) {
          idx.set(w, index);
          low.set(w, index);
          index++;
          stack.push(w);
          onStack.add(w);
          work.push({ v: w, i: 0 });
        } else if (onStack.has(w)) {
          low.set(top.v, Math.min(low.get(top.v)!, idx.get(w)!));
        }
      } else {
        work.pop();
        if (work.length) {
          const parent = work[work.length - 1].v;
          low.set(parent, Math.min(low.get(parent)!, low.get(top.v)!));
        }
        if (low.get(top.v) === idx.get(top.v)) {
          const comp: string[] = [];
          let w: string;
          do {
            w = stack.pop()!;
            onStack.delete(w);
            comp.push(w);
          } while (w !== top.v);
          out.push(comp);
        }
      }
    }
  };
  for (const v of subset) if (!idx.has(v)) strong(v);
  return out;
}

/**
 * Kahn's algorithm over the impacted subgraph: prerequisites come before dependents. Returns
 * levels — nodes in the same level are independent and may run concurrently. Cyclic nodes are
 * excluded (they are blocked for human resolution).
 */
export function topologicalLevels(graph: KnowledgeGraph, subset: Set<string>, exclude = new Set<string>()): string[][] {
  const nodes = [...subset].filter((n) => !exclude.has(n));
  const set = new Set(nodes);
  const indeg = new Map<string, number>(nodes.map((n) => [n, 0]));
  for (const n of nodes) {
    for (const { link } of graph.dependentsOf.get(n) ?? []) {
      if (set.has(link.dependent) && link.dependent !== n) indeg.set(link.dependent, indeg.get(link.dependent)! + 1);
    }
  }
  const levels: string[][] = [];
  let frontier = nodes.filter((n) => indeg.get(n) === 0);
  const seen = new Set<string>();
  while (frontier.length) {
    levels.push(frontier);
    const next: string[] = [];
    for (const n of frontier) {
      seen.add(n);
      for (const { link } of graph.dependentsOf.get(n) ?? []) {
        const d = link.dependent;
        if (!set.has(d) || d === n || seen.has(d)) continue;
        indeg.set(d, indeg.get(d)! - 1);
        if (indeg.get(d) === 0) next.push(d);
      }
    }
    frontier = [...new Set(next)];
  }
  return levels;
}

export interface ValuePropagation {
  nodeId: string;
  oldAmount: number | null;
  newAmount: number | null;
  method: "source" | "copy" | "formula" | "semantic";
  /** prerequisite whose change drives this node */
  drivenBy: string[];
  error?: string;
}

/**
 * Deterministically recompute values downstream of changed facts, in topological order.
 *   mention  -> copies its prerequisite's new value
 *   derived  -> re-evaluates its formula
 *   semantic -> no numeric value; flagged for a language-level patch (Gemini)
 */
export function propagateValues(graph: KnowledgeGraph, changes: Map<string, number>): Map<string, ValuePropagation> {
  const out = new Map<string, ValuePropagation>();
  for (const [id, amount] of changes) {
    const n = graph.nodes.get(id);
    out.set(id, { nodeId: id, oldAmount: n?.value?.amount ?? null, newAmount: amount, method: "source", drivenBy: [] });
  }
  // impacted fact-like nodes only
  const reach = new Set<string>(changes.keys());
  const queue = [...changes.keys()];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const { link } of graph.dependentsOf.get(cur) ?? []) {
      const dep = graph.nodes.get(link.dependent);
      if (!dep || dep.type === "section" || dep.type === "document" || reach.has(dep.id) || link.weak) continue;
      reach.add(dep.id);
      queue.push(dep.id);
    }
  }
  const cyc = new Set(stronglyConnected(graph, reach).filter((c) => c.length > 1).flat());
  const levels = topologicalLevels(graph, reach, cyc);
  const current = (id: string) => (out.get(id)?.newAmount ?? graph.nodes.get(id)?.value?.amount) ?? undefined;

  for (const level of levels) {
    for (const id of level) {
      if (changes.has(id)) continue;
      const n = graph.nodes.get(id)!;
      const prereqs = (graph.prerequisitesOf.get(id) ?? []).map((p) => p.link.prerequisite).filter((p) => out.has(p));
      const v = n.value;
      if (!v) continue;
      if (v.role === "derived" && v.formula) {
        try {
          const refs = formulaRefs(v.formula);
          out.set(id, {
            nodeId: id,
            oldAmount: v.amount,
            newAmount: evaluate(v.formula, (r) => current(r) ?? undefined),
            method: "formula",
            drivenBy: refs.filter((r) => out.has(r)),
          });
        } catch (e) {
          out.set(id, { nodeId: id, oldAmount: v.amount, newAmount: null, method: "formula", drivenBy: prereqs, error: String(e) });
        }
      } else if (v.role === "mention" || v.role === "source") {
        // A copy is only valid from a prerequisite that held the SAME value before the change
        // (e.g. annual revenue linked to both MRR and the pitch's annual target must follow the
        // target, never MRR). With no such prerequisite the new value is unknown → language-level
        // review instead of a wrong deterministic number.
        const moved = prereqs.filter((p) => out.get(p)?.newAmount !== null && out.get(p)?.newAmount !== undefined);
        // (the changed source facts themselves are already stored with their new value, so a
        // mention of a changed source always follows it)
        const src =
          moved.find((p) => {
            const o = out.get(p)!;
            return o.method !== "source" && o.oldAmount !== null && amountsEqual(o.oldAmount, v.amount);
          }) ?? moved.find((p) => out.get(p)!.method === "source");
        out.set(
          id,
          src
            ? { nodeId: id, oldAmount: v.amount, newAmount: out.get(src)!.newAmount, method: "copy", drivenBy: [src] }
            : { nodeId: id, oldAmount: v.amount, newAmount: null, method: moved.length ? "semantic" : "copy", drivenBy: prereqs },
        );
      } else if (v.role === "semantic") {
        out.set(id, { nodeId: id, oldAmount: v.amount, newAmount: null, method: "semantic", drivenBy: prereqs });
      }
    }
  }
  return out;
}
