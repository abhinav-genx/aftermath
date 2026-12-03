import { z } from "zod";
import { body, handle, IdSchema, workspace } from "@/lib/api";
import { deleteFolderForever, updateFolder } from "@/lib/drive/drive";

type Ctx = { params: Promise<{ id: string }> };
const Patch = z.object({ name: z.string().max(120).optional(), parentId: IdSchema.nullish(), starred: z.boolean().optional(), trashed: z.boolean().optional() });

export async function PATCH(req: Request, { params }: Ctx) {
  return handle(async (user) => {
    const id = IdSchema.parse((await params).id);
    const b = await body(req, Patch);
    return { folder: updateFolder(workspace(), id, { ...b, parentId: "parentId" in b ? (b.parentId ?? null) : undefined }, user.email) };
  });
}

/** Permanent deletion (folder and everything inside it). */
export async function DELETE(_req: Request, { params }: Ctx) {
  return handle(async (user) => deleteFolderForever(workspace(), IdSchema.parse((await params).id), user.email));
}
