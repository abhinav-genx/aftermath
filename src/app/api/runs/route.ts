import { handle, workspace } from "@/lib/api";
import { getDb, parseJson } from "@/lib/db";
import { sweepInterruptedRuns } from "@/lib/agent/orchestrator";

export async function GET() {
  return handle(() => {
    const ws = workspace();
    sweepInterruptedRuns(ws);
    const runs = getDb().all("SELECT * FROM agent_runs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 50", ws);
    return { runs: runs.map((r) => ({ ...r, totals: parseJson(r.totals_json, {}), budget: parseJson(r.budget_json, {}), snapshot_json: undefined })) };
  });
}
