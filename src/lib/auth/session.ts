/** Request-scoped helpers (Next.js route handlers only). */
import { cookies } from "next/headers";
import { SESSION_COOKIE, userForToken, type PublicUser } from "./auth";

export async function currentUser(): Promise<PublicUser | null> {
  const store = await cookies();
  return userForToken(store.get(SESSION_COOKIE)?.value);
}

export async function sessionToken(): Promise<string | undefined> {
  return (await cookies()).get(SESSION_COOKIE)?.value;
}
