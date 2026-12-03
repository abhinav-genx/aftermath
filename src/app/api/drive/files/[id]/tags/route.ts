import { z } from "zod";
import { body, handle, HttpError, IdSchema, workspace } from "@/lib/api";
import { getDocument } from "@/lib/ingest/documents";
import { listTags, tagUser, untagUser } from "@/lib/notify/notify";

type Ctx = { params: Promise<{ id: string }> };

function own(id: string) {
  const d = getDocument(IdSchema.parse(id));
  if (!d || d.workspace_id !== workspace()) throw new HttpError(404, "File not found");
  return d;
}

export async function GET(_req: Request, { params }: Ctx) {
  return handle(async () => ({ tags: listTags(own((await params).id).id) }));
}

/** Admin: tag a person on a file — they'll be notified whenever it changes. */
export async function POST(req: Request, { params }: Ctx) {
  return handle(async (user) => {
    if (user.role !== "admin") throw new HttpError(403, "Only admins can tag people on files.");
    const d = own((await params).id);
    const b = await body(req, z.object({ userId: IdSchema }));
    return tagUser(d.workspace_id, d.id, b.userId, user);
  });
}

export async function DELETE(req: Request, { params }: Ctx) {
  return handle(async (user) => {
    if (user.role !== "admin") throw new HttpError(403, "Only admins can remove tags.");
    const d = own((await params).id);
    const userId = IdSchema.parse(new URL(req.url).searchParams.get("userId"));
    untagUser(d.workspace_id, d.id, userId, user.email);
    return { ok: true };
  });
}
