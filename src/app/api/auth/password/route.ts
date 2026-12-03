import { body, handle } from "@/lib/api";
import { PasswordChangeSchema, changePassword } from "@/lib/auth/auth";
import { sessionToken } from "@/lib/auth/session";

export async function POST(req: Request) {
  return handle(async (user) => {
    await changePassword(user, await body(req, PasswordChangeSchema), await sessionToken());
    return { ok: true };
  });
}
