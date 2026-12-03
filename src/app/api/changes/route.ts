import { handle, workspace } from "@/lib/api";
import { getDb, parseJson } from "@/lib/db";

export async function GET() {
  return handle(() => {
    const ws = workspace();
    const db = getDb();
    const events = db.all(
      `SELECT c.*, d.title document_title, s.label section_label FROM change_events c
       JOIN documents d ON d.id = c.document_id LEFT JOIN knowledge_nodes s ON s.id = c.section_id
       WHERE c.workspace_id = ? ORDER BY c.created_at DESC LIMIT 50`,
      ws,
    );
    const runs = db.all("SELECT id, status, mode, totals_json, created_at FROM agent_runs WHERE workspace_id = ? ORDER BY created_at DESC", ws);
    return {
      events: events.map((e) => ({
        ...e,
        value_changes: parseJson(e.value_changes_json, []),
        runs: runs.filter((r) => parseJson<{ changeEventIds: string[] }>(r.totals_json, { changeEventIds: [] }).changeEventIds.includes(e.id as string)).map((r) => ({ id: r.id, status: r.status, mode: r.mode })),
      })),
    };
  });
}
