/**
 * Agent memory layers:
 *   semantic   — facts, entities, relationships (knowledge_nodes / knowledge_edges)
 *   episodic   — previous tasks, decisions, execution history (memory_entries layer=episodic)
 *   artifact   — documents, versions, sections (documents / document_versions)
 *   procedural — reusable, verified workflows (memory_entries layer=procedural)
 * Memories record the node hashes they depended on, so a fact change marks them stale.
 */
import { getDb, newId, nowIso, parseJson } from "../db";
import { sha256 } from "../core/hash";
import { getNodes, getDependencies, getDependents, rowToNode } from "../graph/store";
import type { GNode } from "../graph/types";
import type { CallMeta, LLMProvider } from "../gemini/provider";
import { semanticSearch } from "./embeddings";

export function markMemoryStale(nodeIds: string[], reason: string): number {
  if (!nodeIds.length) return 0;
  const ph = nodeIds.map(() => "?").join(",");
  const res = getDb().run(
    `UPDATE memory_entries SET stale = 1, stale_reason = ?, updated_at = ? WHERE stale = 0 AND id IN (SELECT memory_id FROM memory_deps WHERE node_id IN (${ph}))`,
    reason,
    nowIso(),
    ...nodeIds,
  );
  return Number(res.changes);
}

export interface EpisodeRecord {
  task: string;
  runId?: string;
  nodesConsumed: string[];
  artifactsGenerated: string[];
  models: string[];
  tokens: { input: number; output: number; thinking: number; cached: number };
  durationMs: number;
  dependencies: string[];
  validation: string;
  outcome: string;
  [k: string]: unknown;
}

export function recordEpisode(workspaceId: string, kind: string, title: string, rec: EpisodeRecord): string {
  const db = getDb();
  const id = newId("mem");
  const content = JSON.stringify(rec);
  const t = nowIso();
  db.tx(() => {
    db.insert("memory_entries", {
      id,
      workspace_id: workspaceId,
      layer: "episodic",
      kind,
      title,
      content_json: content,
      output_hash: sha256(content),
      created_at: t,
      updated_at: t,
    });
    const deps = getNodes([...new Set(rec.dependencies)]);
    for (const n of deps) db.insert("memory_deps", { memory_id: id, node_id: n.id, node_hash: n.hash });
  });
  return id;
}

/** Upsert a procedural memory (verified workflow template) and bump its usage count. */
export function recordProcedure(workspaceId: string, kind: string, title: string, template: Record<string, unknown>) {
  const db = getDb();
  const existing = db.get<{ id: string; content_json: string; uses: number }>(
    "SELECT id, content_json, uses FROM memory_entries WHERE workspace_id = ? AND layer = 'procedural' AND kind = ?",
    workspaceId,
    kind,
  );
  const t = nowIso();
  if (existing) {
    const prev = parseJson<Record<string, unknown>>(existing.content_json, {});
    const merged = { ...prev, ...template, successes: Number(prev.successes ?? 0) + 1 };
    db.update("memory_entries", "id", existing.id, { content_json: JSON.stringify(merged), uses: existing.uses + 1, updated_at: t });
    return existing.id;
  }
  const id = newId("mem");
  db.insert("memory_entries", {
    id,
    workspace_id: workspaceId,
    layer: "procedural",
    kind,
    title,
    content_json: JSON.stringify({ ...template, successes: 1 }),
    uses: 1,
    created_at: t,
    updated_at: t,
  });
  return id;
}

export function memoryOverview(workspaceId: string) {
  const db = getDb();
  const count = (sql: string, ...a: string[]) => Number((db.get<{ c: number }>(sql, ...a) ?? { c: 0 }).c);
  return {
    semantic: {
      facts: count("SELECT COUNT(*) c FROM knowledge_nodes WHERE workspace_id = ? AND type NOT IN ('document','section')", workspaceId),
      entities: count("SELECT COUNT(*) c FROM knowledge_nodes WHERE workspace_id = ? AND type = 'entity'", workspaceId),
      relationships: count("SELECT COUNT(*) c FROM knowledge_edges WHERE workspace_id = ? AND type != 'CONTAINS'", workspaceId),
      candidates: count("SELECT COUNT(*) c FROM knowledge_edges WHERE workspace_id = ? AND status = 'candidate'", workspaceId),
    },
    artifact: {
      documents: count("SELECT COUNT(*) c FROM documents WHERE workspace_id = ?", workspaceId),
      versions: count(
        "SELECT COUNT(*) c FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE d.workspace_id = ?",
        workspaceId,
      ),
      sections: count("SELECT COUNT(*) c FROM knowledge_nodes WHERE workspace_id = ? AND type = 'section'", workspaceId),
    },
    episodic: db
      .all("SELECT * FROM memory_entries WHERE workspace_id = ? AND layer = 'episodic' ORDER BY created_at DESC LIMIT 30", workspaceId)
      .map((r) => ({ ...r, content: parseJson(r.content_json, {}) })),
    procedural: db
      .all("SELECT * FROM memory_entries WHERE workspace_id = ? AND layer = 'procedural' ORDER BY uses DESC", workspaceId)
      .map((r) => ({ ...r, content: parseJson(r.content_json, {}) })),
  };
}

export interface ContextPack {
  task: string;
  retrieval: "embedding" | "lexical";
  items: {
    node: Pick<GNode, "id" | "type" | "key" | "label" | "content" | "evidence" | "status" | "origin" | "confidence"> & {
      value: GNode["value"];
      document: string | null;
      documentId: string | null;
    };
    score: number;
    dependencies: { id: string; label: string; type: string }[];
    dependents: { id: string; label: string; type: string }[];
  }[];
  staleMemories: { id: string; title: string; reason: string | null }[];
  approxTokens: number;
}

/**
 * Agent Context API: return the smallest current context for a task — relevant facts plus their
 * 1-hop dependency neighbourhood with provenance — instead of the whole workspace.
 */
export async function retrieveContext(
  workspaceId: string,
  task: string,
  llm: LLMProvider,
  meta: Omit<CallMeta, "taskType" | "routingReason">,
  opts: { k?: number } = {},
): Promise<ContextPack> {
  const db = getDb();
  const hits = await semanticSearch(workspaceId, task, llm, { ...meta, taskType: "retrieve", routingReason: "query embedding for context retrieval" }, {
    k: opts.k ?? 8,
    types: ["fact", "value", "decision", "requirement", "entity", "section"],
  });
  const titles = new Map(db.all<{ id: string; title: string }>("SELECT id, title FROM documents WHERE workspace_id = ?", workspaceId).map((r) => [r.id, r.title]));
  const items = hits.map((h) => {
    const n = rowToNode(db.get("SELECT * FROM knowledge_nodes WHERE id = ?", h.nodeId)!);
    const brief = (x: { node: GNode }) => ({ id: x.node.id, label: x.node.label, type: x.node.type });
    return {
      node: {
        id: n.id,
        type: n.type,
        key: n.key,
        label: n.label,
        content: n.type === "section" ? n.content.slice(0, 600) : n.content,
        evidence: n.evidence,
        status: n.status,
        origin: n.origin,
        confidence: n.confidence,
        value: n.value,
        document: n.sourceDocumentId ? (titles.get(n.sourceDocumentId) ?? null) : null,
        documentId: n.sourceDocumentId,
      },
      score: Number(h.score.toFixed(4)),
      dependencies: getDependencies(n.id).filter((d) => d.edge.type !== "CONTAINS").map(brief),
      dependents: getDependents(n.id).filter((d) => d.edge.type !== "CONTAINS").map(brief),
    };
  });
  const staleMemories = db
    .all<{ id: string; title: string; stale_reason: string | null }>(
      "SELECT id, title, stale_reason FROM memory_entries WHERE workspace_id = ? AND stale = 1 ORDER BY updated_at DESC LIMIT 10",
      workspaceId,
    )
    .map((m) => ({ id: m.id, title: m.title, reason: m.stale_reason }));
  const pack: ContextPack = {
    task,
    retrieval: hits[0]?.method ?? "lexical",
    items,
    staleMemories,
    approxTokens: 0,
  };
  pack.approxTokens = Math.ceil(JSON.stringify(items).length / 4);
  return pack;
}
