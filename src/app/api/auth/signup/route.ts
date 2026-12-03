import { NextResponse } from "next/server";
import { body, handle } from "@/lib/api";
import { SESSION_COOKIE, SignupSchema, cookieOptions, createSession, createUser } from "@/lib/auth/auth";

export async function POST(req: Request) {
  return handle(
    async () => {
      const input = await body(req, SignupSchema);
      const user = await createUser(input);
      const { token, expiresAt } = createSession(user.id, req.headers.get("user-agent"));
      const res = NextResponse.json({ user }, { status: 201 });
      res.cookies.set(SESSION_COOKIE, token, cookieOptions(expiresAt));
      return res;
    },
    { public: true },
  );
}
