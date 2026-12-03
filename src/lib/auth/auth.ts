/**
 * User accounts and database-backed sessions.
 *  - Passwords: scrypt (N=16384, r=8, p=1, 64-byte key, 16-byte random salt), constant-time compare.
 *  - Sessions: 32 random bytes in an httpOnly cookie; only SHA-256(token) is stored server-side,
 *    so a database leak does not expose usable session tokens.
 *  - Brute-force protection: per-email + per-IP attempt window for logins.
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { getDb, newId, nowIso, audit } from "../db";
import { sha256 } from "../core/hash";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, keylen: number, opts: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;

export const SESSION_COOKIE = "am_session";
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const SignupSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  email: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(200)
    .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), "Password must contain letters and numbers"),
});

export const LoginSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
  password: z.string().min(1, "Password is required").max(200),
});

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  /** the shared team workspace this user belongs to */
  workspaceId: string;
  role: "admin" | "member";
  mustChangePassword: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export class AuthError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

const N = 16384,
  R = 8,
  P = 1,
  KEYLEN = 64;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEYLEN, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, saltB64, keyB64] = stored.split("$");
  if (alg !== "scrypt" || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, "base64");
  const key = await scrypt(password, Buffer.from(saltB64, "base64"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: 64 * 1024 * 1024,
  });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

function toPublic(r: Record<string, unknown>): PublicUser {
  return {
    id: r.id as string,
    email: r.email as string,
    name: r.name as string,
    workspaceId: (r.workspace_id as string) ?? "",
    role: (r.role as string) === "member" ? "member" : "admin",
    mustChangePassword: !!r.must_change_password,
    createdAt: r.created_at as string,
    lastLoginAt: (r.last_login_at as string) ?? null,
  };
}

// ── brute-force throttle (in-memory, per process) ──
const attempts = new Map<string, { count: number; resetAt: number }>();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;

function throttle(key: string) {
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || a.resetAt < now) {
    attempts.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return;
  }
  a.count++;
  if (a.count > MAX_ATTEMPTS) throw new AuthError(429, "Too many sign-in attempts. Please wait 15 minutes and try again.");
}

export async function createUser(input: z.infer<typeof SignupSchema>): Promise<PublicUser> {
  const db = getDb();
  if (db.get("SELECT id FROM users WHERE email = ?", input.email)) throw new AuthError(409, "An account with this email already exists. Sign in instead.");
  const id = newId("usr");
  const passwordHash = await hashPassword(input.password);
  const workspaceId = `ws_${id.slice(4)}`;
  db.tx(() => {
    // whoever signs up becomes the admin of a new, empty workspace
    db.insert("users", { id, email: input.email, name: input.name, password_hash: passwordHash, created_at: nowIso(), workspace_id: workspaceId, role: "admin" });
    // every account starts with its own, completely empty drive
    db.insert("workspaces", { id: workspaceId, name: `${input.name.split(" ")[0]}'s workspace`, kind: "user", owner_id: id, created_at: nowIso() });
  });
  audit(workspaceId, input.email, "auth.signup", "user", id);
  return toPublic(db.get("SELECT * FROM users WHERE id = ?", id)!);
}

export async function authenticate(input: z.infer<typeof LoginSchema>, ip: string): Promise<PublicUser> {
  throttle(`email:${input.email}`);
  throttle(`ip:${ip}`);
  const db = getDb();
  const row = db.get("SELECT * FROM users WHERE email = ?", input.email);
  // verify against a dummy hash when the user does not exist to keep timing uniform
  const ok = await verifyPassword(input.password, (row?.password_hash as string) ?? DUMMY_HASH);
  if (!row || !ok) {
    audit((row?.workspace_id as string) ?? null, input.email, "auth.login_failed", "user", (row?.id as string) ?? undefined);
    throw new AuthError(401, "Incorrect email or password.");
  }
  attempts.delete(`email:${input.email}`);
  db.update("users", "id", row.id as string, { last_login_at: nowIso() });
  audit((row.workspace_id as string) ?? null, input.email, "auth.login", "user", row.id as string);
  return toPublic({ ...row, last_login_at: nowIso() });
}

const DUMMY_HASH = "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$" + Buffer.alloc(64).toString("base64");

export function createSession(userId: string, userAgent: string | null): { token: string; expiresAt: Date } {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const db = getDb();
  db.run("DELETE FROM sessions WHERE expires_at < ?", nowIso()); // opportunistic cleanup
  db.insert("sessions", {
    token_hash: sha256(token),
    user_id: userId,
    created_at: nowIso(),
    expires_at: expiresAt.toISOString(),
    user_agent: userAgent?.slice(0, 300) ?? null,
  });
  return { token, expiresAt };
}

export function userForToken(token: string | undefined | null): PublicUser | null {
  if (!token || token.length > 200) return null;
  const db = getDb();
  const r = db.get(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`,
    sha256(token),
    nowIso(),
  );
  return r ? toPublic(r) : null;
}

export function destroySession(token: string | undefined | null) {
  if (!token) return;
  getDb().run("DELETE FROM sessions WHERE token_hash = ?", sha256(token));
}

export function cookieOptions(expiresAt?: Date) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    ...(expiresAt ? { expires: expiresAt } : { maxAge: 0 }),
  };
}

// ── team management (admins) ──────────────────────────────────────────────────

export const MemberSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  email: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
  password: SignupSchema.shape.password,
  role: z.enum(["admin", "member"]).default("member"),
});

function requireAdmin(actor: PublicUser) {
  if (actor.role !== "admin") throw new AuthError(403, "Only workspace admins can manage users.");
}

/** Admin adds a user to their workspace with a temporary password (changed on first sign-in). */
export async function createMember(actor: PublicUser, input: z.infer<typeof MemberSchema>): Promise<PublicUser> {
  requireAdmin(actor);
  const db = getDb();
  if (db.get("SELECT id FROM users WHERE email = ?", input.email)) throw new AuthError(409, "A user with this email already exists.");
  const id = newId("usr");
  db.insert("users", {
    id,
    email: input.email,
    name: input.name,
    password_hash: await hashPassword(input.password),
    created_at: nowIso(),
    workspace_id: actor.workspaceId,
    role: input.role,
    must_change_password: 1,
    created_by: actor.id,
  });
  audit(actor.workspaceId, actor.email, "team.add_user", "user", id, { email: input.email, role: input.role });
  return toPublic(db.get("SELECT * FROM users WHERE id = ?", id)!);
}

export function listMembers(workspaceId: string) {
  return getDb()
    .all("SELECT * FROM users WHERE workspace_id = ? ORDER BY role, created_at", workspaceId)
    .map((r) => ({ ...toPublic(r), createdBy: (r.created_by as string) ?? null }));
}

function adminCount(workspaceId: string) {
  return Number(getDb().get<{ c: number }>("SELECT COUNT(*) c FROM users WHERE workspace_id = ? AND role = 'admin'", workspaceId)!.c);
}

/** Remove a user from the workspace. Their files stay in the workspace; their sessions end. */
export function removeMember(actor: PublicUser, userId: string) {
  requireAdmin(actor);
  const db = getDb();
  const u = db.get<{ id: string; email: string; role: string; workspace_id: string }>("SELECT id, email, role, workspace_id FROM users WHERE id = ?", userId);
  if (!u || u.workspace_id !== actor.workspaceId) throw new AuthError(404, "User not found in this workspace.");
  if (u.id === actor.id) throw new AuthError(400, "You can't remove yourself.");
  if (u.role === "admin" && adminCount(actor.workspaceId) <= 1) throw new AuthError(400, "A workspace needs at least one admin.");
  db.run("DELETE FROM users WHERE id = ?", userId); // sessions, tags and notifications cascade
  audit(actor.workspaceId, actor.email, "team.remove_user", "user", userId, { email: u.email });
}

export function setMemberRole(actor: PublicUser, userId: string, role: "admin" | "member") {
  requireAdmin(actor);
  const db = getDb();
  const u = db.get<{ id: string; role: string; workspace_id: string }>("SELECT id, role, workspace_id FROM users WHERE id = ?", userId);
  if (!u || u.workspace_id !== actor.workspaceId) throw new AuthError(404, "User not found in this workspace.");
  if (u.role === "admin" && role === "member" && adminCount(actor.workspaceId) <= 1) throw new AuthError(400, "A workspace needs at least one admin.");
  db.run("UPDATE users SET role = ? WHERE id = ?", role, userId);
  audit(actor.workspaceId, actor.email, "team.set_role", "user", userId, { role });
}

export const PasswordChangeSchema = z.object({ current: z.string().min(1).max(200), next: SignupSchema.shape.password });

export async function changePassword(actor: PublicUser, input: z.infer<typeof PasswordChangeSchema>, keepToken?: string) {
  const db = getDb();
  const row = db.get<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = ?", actor.id);
  if (!row || !(await verifyPassword(input.current, row.password_hash))) throw new AuthError(400, "Your current password is incorrect.");
  db.run("UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?", await hashPassword(input.next), actor.id);
  // sign out every other session
  if (keepToken) db.run("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?", actor.id, sha256(keepToken));
  audit(actor.workspaceId, actor.email, "auth.password_change", "user", actor.id);
}
