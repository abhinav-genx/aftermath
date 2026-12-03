import { handle, HttpError, workspace } from "@/lib/api";
import { getDb } from "@/lib/db";
import { commitRun } from "@/lib/agent/commit";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: Request, { params }: Ctx) {
  return handle(async (user) => {
    const { id } = await params;
    if (!getDb().get("SELECT id FROM agent_runs WHERE id = ? AND workspace_id = ?", id, workspace())) throw new HttpError(404, "run not found");
    return commitRun(id, user.email);
  });
}
