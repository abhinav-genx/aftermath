/**
 * Content-addressable execution cache.
 *
 * key = sha256(task type, input content hash, dependency versions, model, prompt version, settings)
 * A hit is only served when every recorded dependency still has the same content hash, so a
 * cached result can never outlive the facts it was computed from.
 */
import { getDb, nowIso, parseJson } from "../db";
import { hashObject, sha256 } from "../core/hash";

export interface CacheDep {
  id: string;
  hash: string;
}

export interface CacheKeyParts {
  taskType: string;
  inputHash: string;
  deps: CacheDep[];
  model: string;
  promptVersion: string;
  settings?: Record<string, unknown>;
  /** tenant scope (workspace id) — cached results are never shared across drives */
  scope?: string | null;
}

export function cacheKey(p: CacheKeyParts): string {
  return hashObject({
    t: p.taskType,
    i: p.inputHash,
    d: [...p.deps].sort((a, b) => a.id.localeCompare(b.id)).map((d) => `${d.id}@${d.hash}`),
    m: p.model,
    v: p.promptVersion,
    s: p.settings ?? {},
    w: p.scope ?? null,
  });
}

export type CacheLookup<T> =
  | { hit: true; output: T; key: string; tokensSaved: number }
  | { hit: false; key: string; reason: "miss" | "stale" | "disabled" };

export function cacheLookup<T>(parts: CacheKeyParts, useCache = true): CacheLookup<T> {
  const key = cacheKey(parts);
  if (!useCache) return { hit: false, key, reason: "disabled" };
  const db = getDb();
  const row = db.get("SELECT * FROM execution_cache WHERE key = ?", key);
  if (!row) return { hit: false, key, reason: "miss" };
  const deps = db.all<{ node_id: string; node_hash: string }>("SELECT node_id, node_hash FROM cache_deps WHERE cache_key = ?", key);
  for (const d of deps) {
    const cur = db.get<{ content_hash: string }>("SELECT content_hash FROM knowledge_nodes WHERE id = ?", d.node_id);
    if (!cur || cur.content_hash !== d.node_hash) {
      db.update("execution_cache", "key", key, { valid: 0, invalidated_reason: `dependency ${d.node_id} changed` });
      return { hit: false, key, reason: "stale" };
    }
  }
  const out = parseJson<{ output: T; tokens: number }>(row.output_json as string, { output: null as T, tokens: 0 });
  db.run(
    "UPDATE execution_cache SET hits = hits + 1, tokens_saved = tokens_saved + ?, last_hit_at = ?, valid = 1, invalidated_reason = NULL WHERE key = ?",
    out.tokens,
    nowIso(),
    key,
  );
  return { hit: true, output: out.output, key, tokensSaved: out.tokens };
}

export function cacheStore<T>(parts: CacheKeyParts, output: T, opts: { workspaceId?: string | null; tokens: number }) {
  const key = cacheKey(parts);
  const db = getDb();
  const payload = JSON.stringify({ output, tokens: opts.tokens });
  db.tx(() => {
    db.run("DELETE FROM execution_cache WHERE key = ?", key);
    db.insert("execution_cache", {
      key,
      workspace_id: opts.workspaceId ?? null,
      task_type: parts.taskType,
      model: parts.model,
      prompt_version: parts.promptVersion,
      input_hash: parts.inputHash,
      output_json: payload,
      output_hash: sha256(payload),
      valid: 1,
      hits: 0,
      tokens_saved: 0,
      created_at: nowIso(),
    });
    for (const d of parts.deps) db.insert("cache_deps", { cache_key: key, node_id: d.id, node_hash: d.hash });
  });
  return key;
}

/** Mark every cached result depending on any of these nodes as invalid. Returns count. */
export function invalidateForNodes(nodeIds: string[], reason: string): number {
  if (!nodeIds.length) return 0;
  const db = getDb();
  const ph = nodeIds.map(() => "?").join(",");
  const res = db.run(
    `UPDATE execution_cache SET valid = 0, invalidated_reason = ? WHERE valid = 1 AND key IN (SELECT cache_key FROM cache_deps WHERE node_id IN (${ph}))`,
    reason,
    ...nodeIds,
  );
  return Number(res.changes);
}

export function cacheStats(workspaceId?: string) {
  const db = getDb();
  const where = workspaceId ? "WHERE workspace_id = ?" : "";
  const args = workspaceId ? [workspaceId] : [];
  const r = db.get<{ entries: number; valid: number; hits: number; tokens_saved: number }>(
    `SELECT COUNT(*) entries, COALESCE(SUM(valid),0) valid, COALESCE(SUM(hits),0) hits, COALESCE(SUM(tokens_saved),0) tokens_saved FROM execution_cache ${where}`,
    ...args,
  )!;
  const byTask = db.all<{ task_type: string; entries: number; hits: number; valid: number }>(
    `SELECT task_type, COUNT(*) entries, SUM(hits) hits, SUM(valid) valid FROM execution_cache ${where} GROUP BY task_type`,
    ...args,
  );
  return { ...r, invalid: r.entries - r.valid, byTask };
}
