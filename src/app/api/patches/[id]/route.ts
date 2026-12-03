import { z } from "zod";
import { body, handle, HttpError, workspace } from "@/lib/api";
import { getDb } from "@/lib/db";
import { editPatch } from "@/lib/agent/commit";

type Ctx = { params: Promise<{ id: string }> };
const Body = z.object({ replacement: z.string().max(200_000) });

/** Human edit of a proposed patch (re-validated deterministically). */
export async function PATCH(req: Request, { params }: Ctx) {
  return handle(async (user) => {
    const { id } = await params;
    if (!getDb().get("SELECT id FROM document_patches WHERE id = ? AND workspace_id = ?", id, workspace())) throw new HttpError(404, "patch not found");
    const b = await body(req, Body);
    return editPatch(id, b.replacement, user.email);
  });
}
