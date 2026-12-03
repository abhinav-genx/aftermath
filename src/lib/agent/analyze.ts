/**
 * Read-only impact analysis + plan preview (used by /api/changes/analyze and /api/agents/plan).
 * Pure graph computation — no model calls, no writes.
 */
import { getDb, parseJson } from "../db";
import { estimateCostUsd, getConfig } from "../config";
import { loadGraph } from "../graph/store";
import { blastRadius, propagateValues } from "../graph/traversal";
import type { FactValueChange } from "../changes/detect";
import { getDocument, getSectionByNode } from "../ingest/documents";
import { deterministicHunks, type SectionTask } from "./patcher";

export function analyzeImpact(workspaceId: string, changeEventIds: string[], opts: { rootNodeIds?: string[] } = {}) {
  const db = getDb();
  const events = changeEventIds
    .map((id) => db.get("SELECT * FROM change_events WHERE id = ? AND workspace_id = ?", id, workspaceId))
    .filter(Boolean);
  const valueChanges = events.flatMap((e) => parseJson<FactValueChange[]>(e!.value_changes_json, []));
  const roots = new Map<string, number>(valueChanges.map((v) => [v.factId, v.newAmount]));
  const graph = loadGraph(workspaceId);
  const props = propagateValues(graph, roots);
  for (const v of valueChanges) {
    const p = props.get(v.factId);
    if (p) p.oldAmount = v.oldAmount;
  }
  const rootIds = [...roots.keys(), ...(opts.rootNodeIds ?? [])];
  const t0 = performance.now();
  const blast = blastRadius(graph, rootIds, { expected: props });
  const traversalMs = performance.now() - t0;

  // plan preview: which sections, which route
  const bySection = new Map<string, SectionTask>();
  for (const e of blast.entries) {
    const n = graph.nodes.get(e.nodeId)!;
    if (e.classification !== "requires_update" || n.type === "section" || n.type === "document" || !n.sourceSectionId) continue;
    const sec = getSectionByNode(n.sourceSectionId);
    const doc = n.sourceDocumentId ? getDocument(n.sourceDocumentId) : null;
    if (!sec || !doc) continue;
    let t = bySection.get(sec.node_id);
    if (!t) {
      t = { sectionNodeId: sec.node_id, documentId: doc.id, documentTitle: doc.title, expectedVersion: doc.current_version, heading: sec.heading, text: sec.content, textHash: sec.content_hash, facts: [], level: 0 };
      bySection.set(sec.node_id, t);
    }
    t.facts.push({ node: n, prop: props.get(n.id) });
  }
  const tasks = [...bySection.values()].map((t) => {
    const { hunks, semantic } = deterministicHunks(t);
    return {
      documentId: t.documentId,
      document: t.documentTitle,
      sectionId: t.sectionNodeId,
      section: t.heading,
      route: semantic.length ? (hunks.length ? "deterministic+gemini-flash" : "gemini-flash") : "deterministic",
      deterministicEdits: hunks.map((h) => ({ from: h.find, to: h.replace, reason: h.reason })),
      semanticFacts: semantic.map((s) => s.node.label),
      chars: t.text.length,
    };
  });
  const modelTasks = tasks.filter((t) => t.route !== "deterministic");
  const estInput = modelTasks.reduce((n, t) => n + 2 * (Math.ceil(t.chars / 4) + 700), 0);
  const estOutput = modelTasks.length * 350;
  const flash = getConfig().models.flash;
  const nodes: Record<string, { label: string; type: string; document: string | null }> = {};
  for (const e of blast.entries)
    for (const id of e.path) {
      const n = graph.nodes.get(id);
      if (n && !nodes[id]) nodes[id] = { label: n.label, type: n.type, document: n.sourceDocumentId ? (graph.nodes.get(n.sourceDocumentId)?.label ?? null) : null };
    }
  return {
    events,
    valueChanges,
    nodes,
    blast,
    traversalMs,
    propagation: [...props.values()].map((p) => ({ ...p, label: graph.nodes.get(p.nodeId)?.label })),
    plan: {
      tasks,
      estimate: {
        deterministic: tasks.length - modelTasks.length,
        model: modelTasks.length,
        estimatedInputTokens: estInput,
        estimatedOutputTokens: estOutput,
        estimatedCostUsd: estimateCostUsd(flash, { input: estInput, output: estOutput, thinking: 0, cached: 0 }),
        model_id: flash,
      },
    },
    documents: blast.documents.map((d) => ({ ...d, title: graph.nodes.get(d.documentId)?.label })),
    unaffected: blast.unaffectedDocumentIds.map((id) => ({ id, title: graph.nodes.get(id)?.label })),
  };
}
