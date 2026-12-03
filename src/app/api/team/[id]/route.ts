import { z } from "zod";
import { body, handle, IdSchema, workspace } from "@/lib/api";
import { removeMember, setMemberRole } from "@/lib/auth/auth";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, { params }: Ctx) {
  return handle(async (user) => {
    workspace();
    const b = await body(req, z.object({ role: z.enum(["admin", "member"]) }));
    setMemberRole(user, IdSchema.parse((await params).id), b.role);
    return { ok: true };
  });
}

/** Admin: remove a user (their files stay in the workspace). */
export async function DELETE(_req: Request, { params }: Ctx) {
  return handle(async (user) => {
    workspace();
    removeMember(user, IdSchema.parse((await params).id));
    return { ok: true };
  });
}
