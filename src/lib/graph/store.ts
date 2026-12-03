/** Persistence layer for the knowledge graph (nodes, typed edges, reverse adjacency via idx_edges_to). */
import { getDb, newId, nowIso, parseJson, type Row } from "../db";
import { hashObject } from "../core/hash";
import { KnowledgeGraph } from "./traversal";
import type { EdgeType, FactValue, GEdge, GNode, NodeType } from "./types";

export function rowToNode(r: Row): GNode {
  return {
    id: r.id as string,
    type: r.type as NodeType,
    key: (r.key as string) ?? null,
    label: r.label as string,
    content: (r.content as string) ?? "",
    value: parseJson<FactValue | null>(r.value_json, null),
    sourceDocumentId: (r.source_document_id as string) ?? null,
    sourceSectionId: (r.source_section_id as string) ?? null,
    hash: r.content_hash as string,
    confidence: Number(r.confidence),
    status: r.status as string,
    verification: r.verification as string,
    origin: r.origin as string,
    evidence: (r.evidence as string) ?? null,
    version: Number(r.version),
  };
}

export function rowToEdge(r: Row): GEdge {
  return {
    id: r.id as string,
    from: r.from_id as string,
    to: r.to_id as string,
    type: r.type as EdgeType,
    confidence: Number(r.confidence),
    status: r.status as "confirmed" | "candidate",
    origin: r.origin as string,
    evidence: (r.evidence as string) ?? null,
  };
}

export function nodeHash(n: { type: string; label: string; content: string; value?: unknown; evidence?: string | null }) {
  return hashObject({ t: n.type, l: n.label, c: n.content, v: n.value ?? null, e: n.evidence ?? null });
}

export interface NewNode {
  id?: string;
  workspaceId: string;
  type: NodeType;
  key?: string | null;
  label: string;
  content?: string;
  value?: FactValue | null;
  sourceDocumentId?: string | null;
  sourceSectionId?: string | null;
  confidence?: number;
  status?: string;
  verification?: string;
  evidence?: string | null;
  origin: string;
  generatedBy?: string | null;
  version?: number;
}

export function createNode(n: NewNode): string {
  const id = n.id ?? newId(n.type.slice(0, 3));
  const t = nowIso();
  const content = n.content ?? "";
  getDb().insert("knowledge_nodes", {
    id,
    workspace_id: n.workspaceId,
    type: n.type,
    key: n.key ?? null,
    label: n.label,
    content,
    value_json: n.value ? JSON.stringify(n.value) : null,
    source_document_id: n.sourceDocumentId ?? null,
    source_section_id: n.sourceSectionId ?? null,
    version: n.version ?? 1,
    content_hash: nodeHash({ type: n.type, label: n.label, content, value: n.value, evidence: n.evidence }),
    confidence: n.confidence ?? 1,
    status: n.status ?? "current",
    verification: n.verification ?? "unverified",
    evidence: n.evidence ?? null,
    origin: n.origin,
    generated_by: n.generatedBy ?? null,
    created_at: t,
    updated_at: t,
  });
  return id;
}

/** Update a node, bump its version and recompute its content hash. Returns the new hash. */
export function updateNode(
  id: string,
  patch: Partial<Pick<GNode, "label" | "content" | "value" | "evidence" | "status" | "verification" | "confidence">> & {
    sourceSectionId?: string;
  },
): string {
  const db = getDb();
  const cur = db.get("SELECT * FROM knowledge_nodes WHERE id = ?", id);
  if (!cur) throw new Error(`node ${id} not found`);
  const n = rowToNode(cur);
  const next = { ...n, ...patch };
  const hash = nodeHash({ type: n.type, label: next.label, content: next.content, value: next.value, evidence: next.evidence });
  const changedContent = hash !== n.hash;
  db.update("knowledge_nodes", "id", id, {
    label: next.label,
    content: next.content,
    value_json: next.value ? JSON.stringify(next.value) : null,
    evidence: next.evidence,
    status: next.status,
    verification: next.verification,
    confidence: next.confidence,
    source_section_id: patch.sourceSectionId,
    content_hash: hash,
    version: changedContent ? n.version + 1 : n.version,
    updated_at: nowIso(),
  });
  return hash;
}

export function createEdge(e: {
  workspaceId: string;
  from: string;
  to: string;
  type: EdgeType;
  confidence?: number;
  status?: "confirmed" | "candidate";
  evidence?: string | null;
  origin: string;
}): string | null {
  if (e.from === e.to && e.type !== "SUPERSEDES") return null;
  const db = getDb();
  const existing = db.get<{ id: string }>(
    "SELECT id FROM knowledge_edges WHERE from_id = ? AND to_id = ? AND type = ?",
    e.from,
    e.to,
    e.type,
  );
  if (existing) return existing.id;
  const id = newId("edg");
  db.insert("knowledge_edges", {
    id,
    workspace_id: e.workspaceId,
    from_id: e.from,
    to_id: e.to,
    type: e.type,
    confidence: e.confidence ?? 1,
    status: e.status ?? "confirmed",
    evidence: e.evidence ?? null,
    origin: e.origin,
    created_at: nowIso(),
  });
  return id;
}

export function getNode(id: string): GNode | null {
  const r = getDb().get("SELECT * FROM knowledge_nodes WHERE id = ?", id);
  return r ? rowToNode(r) : null;
}

export function getNodes(ids: string[]): GNode[] {
  if (!ids.length) return [];
  return getDb()
    .all(`SELECT * FROM knowledge_nodes WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids)
    .map(rowToNode);
}

/** Direct dependents (reverse adjacency) of a node. */
export function getDependents(id: string): { edge: GEdge; node: GNode }[] {
  return getDb()
    .all(
      `SELECT e.*, n.id AS nid FROM knowledge_edges e JOIN knowledge_nodes n ON n.id = e.from_id WHERE e.to_id = ?`,
      id,
    )
    .map((r) => ({ edge: rowToEdge(r), node: getNode(r.nid as string)! }));
}

/** Direct prerequisites of a node. */
export function getDependencies(id: string): { edge: GEdge; node: GNode }[] {
  return getDb()
    .all(`SELECT * FROM knowledge_edges WHERE from_id = ?`, id)
    .map((r) => ({ edge: rowToEdge(r), node: getNode(r.to_id as string)! }));
}

export function loadGraph(workspaceId: string): KnowledgeGraph {
  const db = getDb();
  // files in the trash are excluded from impact analysis until restored
  const nodes = db
    .all(`SELECT * FROM knowledge_nodes n WHERE n.workspace_id = ? AND (n.source_document_id IS NULL OR n.source_document_id NOT IN (SELECT id FROM documents WHERE trashed_at IS NOT NULL))`, workspaceId)
    .map(rowToNode);
  const edges = db.all("SELECT * FROM knowledge_edges WHERE workspace_id = ?", workspaceId).map(rowToEdge);
  return new KnowledgeGraph(nodes, edges);
}

/** Fingerprint of the whole graph's content — used as a cache dependency for graph-level tasks. */
export function graphFingerprint(workspaceId: string): string {
  const db = getDb();
  const n = db.all<{ id: string; content_hash: string }>(
    "SELECT id, content_hash FROM knowledge_nodes WHERE workspace_id = ? ORDER BY id",
    workspaceId,
  );
  const e = db.all<{ id: string; status: string }>(
    "SELECT id, status FROM knowledge_edges WHERE workspace_id = ? ORDER BY id",
    workspaceId,
  );
  return hashObject({ n, e });
}

export function factsInSection(sectionNodeId: string): GNode[] {
  return getDb()
    .all(
      "SELECT * FROM knowledge_nodes WHERE source_section_id = ? AND type NOT IN ('section','document') ORDER BY created_at",
      sectionNodeId,
    )
    .map(rowToNode);
}
