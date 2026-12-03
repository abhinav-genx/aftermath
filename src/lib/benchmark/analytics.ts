/** Workspace analytics — every figure is read from persisted measurements. */
import { getDb, parseJson } from "../db";
import { cacheStats } from "../cache/cache";
import { getConfig } from "../config";
import { latestBenchmark } from "./benchmark";

export function getAnalytics(workspaceId: string) {
  const db = getDb();
  const num = (sql: string, ...a: string[]) => Number((db.get<{ c: number }>(sql, ...a) ?? { c: 0 }).c ?? 0);

  const byMode = db.all(
    `SELECT mode, COUNT(*) calls, SUM(input_tokens) input, SUM(output_tokens) output, SUM(thinking_tokens) thinking,
            SUM(cached_tokens) cached, SUM(est_cost_usd) cost, AVG(latency_ms) avg_latency, SUM(1 - success) failures
     FROM token_usage WHERE workspace_id = ? GROUP BY mode`,
    workspaceId,
  );
  const byModel = db.all(
    `SELECT model, tier, COUNT(*) calls, SUM(input_tokens + output_tokens + thinking_tokens) tokens, SUM(est_cost_usd) cost
     FROM token_usage WHERE workspace_id = ? GROUP BY model, tier ORDER BY calls DESC`,
    workspaceId,
  );
  const byTask = db.all(
    `SELECT task_type, COUNT(*) calls, SUM(input_tokens + output_tokens + thinking_tokens) tokens, AVG(latency_ms) avg_latency
     FROM token_usage WHERE workspace_id = ? GROUP BY task_type ORDER BY calls DESC`,
    workspaceId,
  );
  const routing = db.all(
    `SELECT method, COUNT(*) n FROM document_patches WHERE workspace_id = ? GROUP BY method`,
    workspaceId,
  );
  const routingReasons = db.all(
    `SELECT routing_reason reason, model, COUNT(*) n FROM token_usage WHERE workspace_id = ? GROUP BY routing_reason, model ORDER BY n DESC LIMIT 12`,
    workspaceId,
  );
  const timeline = db.all(
    `SELECT substr(created_at, 1, 16) minute, mode, SUM(input_tokens) input, SUM(output_tokens + thinking_tokens) output
     FROM token_usage WHERE workspace_id = ? GROUP BY minute, mode ORDER BY minute DESC LIMIT 60`,
    workspaceId,
  );
  const runs = db
    .all("SELECT id, status, mode, created_at, finished_at, totals_json FROM agent_runs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 25", workspaceId)
    .map((r) => ({ ...r, totals: parseJson(r.totals_json, {}), totals_json: undefined }));

  const totals = db.get<{ input: number; output: number; thinking: number; cached: number; cost: number; calls: number }>(
    `SELECT COALESCE(SUM(input_tokens),0) input, COALESCE(SUM(output_tokens),0) output, COALESCE(SUM(thinking_tokens),0) thinking,
            COALESCE(SUM(cached_tokens),0) cached, COALESCE(SUM(est_cost_usd),0) cost, COUNT(*) calls
     FROM token_usage WHERE workspace_id = ?`,
    workspaceId,
  )!;
  const cache = cacheStats(workspaceId);
  const lookups = cache.hits + num("SELECT COUNT(*) c FROM token_usage WHERE workspace_id = ? AND task_type IN ('patch','verify','extract','relate','classify') AND success = 1", workspaceId);

  return {
    totals,
    byMode,
    byModel,
    byTask,
    routing,
    routingReasons,
    timeline: timeline.reverse(),
    runs,
    cache: { ...cache, hitRate: lookups ? cache.hits / lookups : null, providerCachedTokens: totals.cached },
    benchmark: latestBenchmark(workspaceId),
    pricing: getConfig().pricing,
    models: getConfig().models,
  };
}

export function getOverview(workspaceId: string) {
  const db = getDb();
  const num = (sql: string, ...a: string[]) => Number((db.get<{ c: number }>(sql, ...a) ?? { c: 0 }).c ?? 0);
  const documents = num("SELECT COUNT(*) c FROM documents WHERE workspace_id = ?", workspaceId);
  const staleDocs = db.all<{ document_id: string; title: string }>(
    `SELECT DISTINCT p.document_id, d.title FROM document_patches p
     JOIN agent_runs r ON r.id = p.run_id JOIN documents d ON d.id = p.document_id
     WHERE p.workspace_id = ? AND r.status IN ('awaiting_approval','paused_budget','partially_committed') AND p.status IN ('verified','review','failed','approved')`,
    workspaceId,
  );
  const reviewNodes = num(
    "SELECT COUNT(*) c FROM knowledge_nodes WHERE workspace_id = ? AND status IN ('stale','conflict','review')",
    workspaceId,
  );
  const ws = db.get<{ name: string; kind: string }>("SELECT name, kind FROM workspaces WHERE id = ?", workspaceId);
  const recentChanges = db.all(
    `SELECT c.id, c.classification, c.previous_value, c.updated_value, c.created_at, c.method, d.title
     FROM change_events c JOIN documents d ON d.id = c.document_id WHERE c.workspace_id = ? ORDER BY c.created_at DESC LIMIT 6`,
    workspaceId,
  );
  const latestSteps = db.all(
    `SELECT s.run_id, s.kind, s.title, s.phase, s.model, s.created_at FROM agent_steps s JOIN agent_runs r ON r.id = s.run_id
     WHERE r.workspace_id = ? ORDER BY s.created_at DESC, s.seq DESC LIMIT 8`,
    workspaceId,
  );
  const a = getAnalytics(workspaceId);
  return {
    workspace: ws ?? null,
    documents,
    nodes: num("SELECT COUNT(*) c FROM knowledge_nodes WHERE workspace_id = ? AND type NOT IN ('document','section')", workspaceId),
    sections: num("SELECT COUNT(*) c FROM knowledge_nodes WHERE workspace_id = ? AND type = 'section'", workspaceId),
    dependencies: num("SELECT COUNT(*) c FROM knowledge_edges WHERE workspace_id = ? AND type != 'CONTAINS'", workspaceId),
    candidates: num("SELECT COUNT(*) c FROM knowledge_edges WHERE workspace_id = ? AND status = 'candidate'", workspaceId),
    staleDocuments: staleDocs,
    reviewNodes,
    health: documents ? Math.round(100 * (1 - staleDocs.length / documents)) : 100,
    recentChanges,
    latestSteps,
    tokens: a.totals,
    cache: a.cache,
    origins: db.all("SELECT origin, COUNT(*) n FROM knowledge_nodes WHERE workspace_id = ? AND type NOT IN ('document','section') GROUP BY origin", workspaceId),
  };
}
