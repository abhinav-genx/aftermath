import { z } from "zod";
import { body, handle, HttpError, workspace } from "@/lib/api";
import { getDb } from "@/lib/db";
import { rollbackRun } from "@/lib/agent/commit";

type Ctx = { params: Promise<{ id: string }> };
const Body = z.object({ includeSource: z.boolean().default(true) });

export async function POST(req: Request, { params }: Ctx) {
  return handle(async (user) => {
    const { id } = await params;
    if (!getDb().get("SELECT id FROM agent_runs WHERE id = ? AND workspace_id = ?", id, workspace())) throw new HttpError(404, "run not found");
    const b = await body(req, Body);
    return rollbackRun(id, { includeSource: b.includeSource, actor: user.email });
  });
}
