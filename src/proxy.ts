/**
 * Optimistic auth gate (Next.js 16 Proxy). It only checks that a session cookie is present and
 * redirects anonymous visitors to /login. The real check — a database-backed session lookup —
 * happens in every API route handler (src/lib/api.ts → handle), as the Next.js docs recommend.
 */
import { NextResponse, type NextRequest } from "next/server";

const SESSION_COOKIE = "am_session";
const PUBLIC_PAGES = ["/login", "/signup"];

export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  // /api/embed/* serves images published as live links (token-checked in the route)
  if (pathname.startsWith("/api/auth/") || pathname.startsWith("/api/embed/") || PUBLIC_PAGES.includes(pathname)) return NextResponse.next();
  if (req.cookies.get(SESSION_COOKIE)?.value) return NextResponse.next();
  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Authentication required", authRequired: true }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
