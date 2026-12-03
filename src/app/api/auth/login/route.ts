import { NextResponse } from "next/server";
import { body, handle } from "@/lib/api";
import { LoginSchema, SESSION_COOKIE, authenticate, cookieOptions, createSession } from "@/lib/auth/auth";

export async function POST(req: Request) {
  return handle(
    async () => {
      const input = await body(req, LoginSchema);
      const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
      const user = await authenticate(input, ip);
      const { token, expiresAt } = createSession(user.id, req.headers.get("user-agent"));
      const res = NextResponse.json({ user });
      res.cookies.set(SESSION_COOKIE, token, cookieOptions(expiresAt));
      return res;
    },
    { public: true },
  );
}
