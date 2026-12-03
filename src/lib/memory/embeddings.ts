/** Embedding storage and hybrid retrieval (Gemini embeddings with a lexical fallback). */
import { getDb, newId, nowIso } from "../db";
import { getConfig } from "../config";
import { wordSet, jaccard } from "../core/sections";
import type { CallMeta, LLMProvider } from "../gemini/provider";

function toBlob(v: number[]): Uint8Array {
  return new Uint8Array(new Float32Array(v).buffer);
}
function fromBlob(b: Uint8Array): Float32Array {
  const copy = new Uint8Array(b); // ensure alignment
  return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4);
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0,
    na = 0,
    nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * Embed only nodes whose content hash has no embedding yet (incremental). Identical content
 * elsewhere in the DB is reused without an API call.
 */
export async function embedNodes(
  workspaceId: string,
  nodes: { id: string; text: string; hash: string }[],
  llm: LLMProvider,
  meta: CallMeta,
): Promise<{ embedded: number; reused: number; skipped: number }> {
  const db = getDb();
  const model = getConfig().models.embedding;
  const todo: typeof nodes = [];
  let reused = 0,
    skipped = 0;
  for (const n of nodes) {
    const mine = db.get<{ content_hash: string }>("SELECT content_hash FROM embeddings WHERE node_id = ? AND model = ?", n.id, model);
    if (mine?.content_hash === n.hash) {
      skipped++;
      continue;
    }
    const same = db.get<{ vector: Uint8Array; dims: number }>(
      "SELECT vector, dims FROM embeddings WHERE content_hash = ? AND model = ? LIMIT 1",
      n.hash,
      model,
    );
    if (same) {
      upsert(workspaceId, n.id, model, same.dims, same.vector, n.hash);
      reused++;
    } else todo.push(n);
  }
  if (todo.length && llm.available) {
    const { vectors } = await llm.embed(
      todo.map((t) => t.text.slice(0, 8000)),
      meta,
    );
    todo.forEach((t, i) => {
      if (vectors[i]?.length) upsert(workspaceId, t.id, model, vectors[i].length, toBlob(vectors[i]), t.hash);
    });
  }
  return { embedded: llm.available ? todo.length : 0, reused, skipped };
}

function upsert(workspaceId: string, nodeId: string, model: string, dims: number, vector: Uint8Array, hash: string) {
  const db = getDb();
  db.run("DELETE FROM embeddings WHERE node_id = ? AND model = ?", nodeId, model);
  db.insert("embeddings", {
    id: newId("emb"),
    workspace_id: workspaceId,
    node_id: nodeId,
    model,
    dims,
    vector,
    content_hash: hash,
    created_at: nowIso(),
  });
}

export interface SearchHit {
  nodeId: string;
  score: number;
  method: "embedding" | "lexical";
}

/** Semantic search over embedded nodes; falls back to lexical overlap when unavailable. */
export async function semanticSearch(
  workspaceId: string,
  query: string,
  llm: LLMProvider,
  meta: CallMeta,
  opts: { k?: number; types?: string[] } = {},
): Promise<SearchHit[]> {
  const db = getDb();
  const k = opts.k ?? 8;
  const model = getConfig().models.embedding;
  const typeFilter = opts.types?.length ? `AND n.type IN (${opts.types.map(() => "?").join(",")})` : "";
  const rows = db.all<{ node_id: string; vector: Uint8Array }>(
    `SELECT e.node_id, e.vector FROM embeddings e JOIN knowledge_nodes n ON n.id = e.node_id
     WHERE e.workspace_id = ? AND e.model = ? AND n.status != 'removed' AND (n.source_document_id IS NULL OR n.source_document_id NOT IN (SELECT id FROM documents WHERE trashed_at IS NOT NULL)) ${typeFilter}`,
    workspaceId,
    model,
    ...(opts.types ?? []),
  );
  if (rows.length && llm.available) {
    try {
      const { vectors } = await llm.embed([query], meta);
      const q = vectors[0];
      return rows
        .map((r) => ({ nodeId: r.node_id, score: cosine(q, fromBlob(r.vector)), method: "embedding" as const }))
        .sort((a, b) => b.score - a.score)
        .slice(0, k);
    } catch {
      // fall through to lexical
    }
  }
  return lexicalSearch(workspaceId, query, { k, types: opts.types });
}

export function lexicalSearch(workspaceId: string, query: string, opts: { k?: number; types?: string[] } = {}): SearchHit[] {
  const db = getDb();
  const types = opts.types?.length ? opts.types : ["section", "fact", "value", "decision", "requirement", "entity"];
  const rows = db.all<{ id: string; label: string; content: string; evidence: string | null }>(
    `SELECT id, label, content, evidence FROM knowledge_nodes n WHERE n.workspace_id = ? AND n.status != 'removed' AND (n.source_document_id IS NULL OR n.source_document_id NOT IN (SELECT id FROM documents WHERE trashed_at IS NOT NULL)) AND n.type IN (${types.map(() => "?").join(",")})`,
    workspaceId,
    ...types,
  );
  const q = wordSet(query);
  return rows
    .map((r) => ({ nodeId: r.id, score: jaccard(q, wordSet(`${r.label} ${r.content} ${r.evidence ?? ""}`)), method: "lexical" as const }))
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.k ?? 8);
}

/** Nearest sections to a given section by stored embeddings (no API call). */
export function nearestSections(workspaceId: string, sectionNodeId: string, k = 6): SearchHit[] {
  const db = getDb();
  const model = getConfig().models.embedding;
  const me = db.get<{ vector: Uint8Array }>("SELECT vector FROM embeddings WHERE node_id = ? AND model = ?", sectionNodeId, model);
  if (!me) return [];
  const mine = fromBlob(me.vector);
  const docId = db.get<{ source_document_id: string }>("SELECT source_document_id FROM knowledge_nodes WHERE id = ?", sectionNodeId)?.source_document_id;
  return db
    .all<{ node_id: string; vector: Uint8Array }>(
      `SELECT e.node_id, e.vector FROM embeddings e JOIN knowledge_nodes n ON n.id = e.node_id
       WHERE e.workspace_id = ? AND e.model = ? AND n.type = 'section' AND n.source_document_id != ? AND n.status != 'removed'`,
      workspaceId,
      model,
      docId ?? "",
    )
    .map((r) => ({ nodeId: r.node_id, score: cosine(mine, fromBlob(r.vector)), method: "embedding" as const }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}
