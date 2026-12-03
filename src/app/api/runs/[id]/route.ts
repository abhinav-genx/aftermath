import { handle, HttpError, workspace } from "@/lib/api";
import { getDb, parseJson } from "@/lib/db";
import { getSteps } from "@/lib/agent/events";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    const ws = workspace();
    const db = getDb();
    const run = db.get("SELECT * FROM agent_runs WHERE id = ? AND workspace_id = ?", id, ws);
    if (!run) throw new HttpError(404, "run not found");
    const totals = parseJson<{ changeEventIds: string[]; impactAnalysisId?: string }>(run.totals_json, { changeEventIds: [] });
    const impact = totals.impactAnalysisId ? db.get("SELECT * FROM impact_analyses WHERE id = ?", totals.impactAnalysisId) : null;
    const plan = run.plan_id ? db.get("SELECT * FROM execution_plans WHERE id = ?", run.plan_id as string) : null;
    const patches = db.all(
      `SELECT p.*, d.title document_title, s.label section_label FROM document_patches p
       JOIN documents d ON d.id = p.document_id LEFT JOIN knowledge_nodes s ON s.id = p.section_id
       WHERE p.run_id = ? ORDER BY p.created_at`,
      id,
    );
    const usage = db.all("SELECT task_type, model, tier, input_tokens, output_tokens, thinking_tokens, cached_tokens, latency_ms, est_cost_usd, routing_reason, success, created_at FROM token_usage WHERE run_id = ? ORDER BY created_at", id);
    const events = totals.changeEventIds.map((cid) => db.get("SELECT c.*, d.title document_title FROM change_events c JOIN documents d ON d.id = c.document_id WHERE c.id = ?", cid)).filter(Boolean);
    return {
      run: { ...run, totals, budget: parseJson(run.budget_json, {}), snapshot_json: undefined },
      steps: getSteps(id),
      events: events.map((e) => ({ ...e, value_changes: parseJson(e!.value_changes_json, []) })),
      impact: impact ? { ...impact, result: parseJson(impact.result_json, null), result_json: undefined } : null,
      plan: plan ? { ...plan, plan: parseJson(plan.plan_json, []), estimate: parseJson(plan.estimate_json, {}) } : null,
      patches: patches.map((p) => ({ ...p, hunks: parseJson(p.hunks_json, []), validation: parseJson(p.validation_json, null), dependencies: parseJson(p.dependencies_json, []) })),
      usage,
    };
  });
}
