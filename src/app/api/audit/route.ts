import { handle, workspace } from "@/lib/api";
import { getDb, parseJson } from "@/lib/db";

export async function GET() {
  return handle(() => ({
    logs: getDb()
      .all("SELECT * FROM audit_logs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100", workspace())
      .map((l) => ({ ...l, details: parseJson(l.details_json, null), details_json: undefined })),
  }));
}
