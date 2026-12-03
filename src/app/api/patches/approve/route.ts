import { z } from "zod";
import { body, handle, HttpError, IdSchema, workspace } from "@/lib/api";
import { getDb } from "@/lib/db";
import { commitRun, decidePatches } from "@/lib/agent/commit";

const Body = z.object({
  runId: IdSchema,
  patchIds: z.array(IdSchema).max(200).optional(),
  safeOnly: z.boolean().optional(),
  decision: z.enum(["approve", "reject"]).default("approve"),
  commit: z.boolean().optional(),
});

export async function POST(req: Request) {
  return handle(async (user) => {
    const b = await body(req, Body);
    if (!getDb().get("SELECT id FROM agent_runs WHERE id = ? AND workspace_id = ?", b.runId, workspace())) throw new HttpError(404, "run not found");
    const r = decidePatches(b.runId, { ...b, actor: user.email });
    const committed = b.commit ? commitRun(b.runId, user.email) : null;
    return { ...r, committed };
  });
}
