import { NextResponse } from "next/server";
import { handle } from "@/lib/api";
import { audit } from "@/lib/db";
import { SESSION_COOKIE, cookieOptions, destroySession } from "@/lib/auth/auth";
import { sessionToken } from "@/lib/auth/session";

export async function POST() {
  return handle(
    async (user) => {
      destroySession(await sessionToken());
      if (user) audit(user.workspaceId || null, user.email, "auth.logout", "user", user.id);
      const res = NextResponse.json({ ok: true });
      res.cookies.set(SESSION_COOKIE, "", cookieOptions());
      return res;
    },
    { public: true },
  );
}
