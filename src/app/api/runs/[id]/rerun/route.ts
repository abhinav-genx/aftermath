import { getBudgetDefaults, handle, HttpError, workspace } from "@/lib/api";
import { getDb, parseJson } from "@/lib/db";
import { createRun, startRun } from "@/lib/agent/orchestrator";

type Ctx = { params: Promise<{ id: string }> };

/** Re-run the same task (same change events) — demonstrates early exit and cache reuse. */
export async function POST(_req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    const ws = workspace();
    const run = getDb().get<{ totals_json: string }>("SELECT totals_json FROM agent_runs WHERE id = ? AND workspace_id = ?", id, ws);
    if (!run) throw new HttpError(404, "run not found");
    const ids = parseJson<{ changeEventIds: string[] }>(run.totals_json, { changeEventIds: [] }).changeEventIds;
    const runId = createRun(ws, ids, getBudgetDefaults(), "replay");
    void startRun(runId);
    return { runId };
  });
}
