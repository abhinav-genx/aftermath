import { body, handle, workspace } from "@/lib/api";
import { MemberSchema, createMember, listMembers } from "@/lib/auth/auth";

/** Everyone in the workspace (used for the team page and the tag picker). */
export async function GET() {
  return handle((user) => ({ members: listMembers(workspace()), me: { id: user.id, role: user.role } }));
}

/** Admin: add a user with a temporary password. */
export async function POST(req: Request) {
  return handle(async (user) => {
    workspace();
    return { member: await createMember(user, await body(req, MemberSchema)) };
  });
}
