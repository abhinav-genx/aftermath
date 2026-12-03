import { z } from "zod";
import { body, handle, IdSchema, workspace } from "@/lib/api";
import { deleteFileForever, updateFile } from "@/lib/drive/drive";

type Ctx = { params: Promise<{ id: string }> };
const Patch = z.object({ name: z.string().max(160).optional(), folderId: IdSchema.nullish(), starred: z.boolean().optional(), trashed: z.boolean().optional() });

export async function PATCH(req: Request, { params }: Ctx) {
  return handle(async (user) => {
    const id = IdSchema.parse((await params).id);
    const b = await body(req, Patch);
    updateFile(workspace(), id, { ...b, folderId: "folderId" in b ? (b.folderId ?? null) : undefined }, user.email);
    return { ok: true };
  });
}

/** Permanent deletion. */
export async function DELETE(_req: Request, { params }: Ctx) {
  return handle(async (user) => {
    deleteFileForever(workspace(), IdSchema.parse((await params).id), user.email);
    return { ok: true };
  });
}
