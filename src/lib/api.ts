/** Shared helpers for route handlers: error mapping, validation, default workspace bootstrap. */
import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { getDb, nowIso, parseJson } from "./db";
import { recoverInterruptedRuns } from "./agent/orchestrator";
import { AuthError, type PublicUser } from "./auth/auth";
import { currentUser } from "./auth/session";
import { requestContext, contextUser } from "./auth/context";
import { DriveError } from "./drive/drive";
import { TagError } from "./notify/notify";
import { recoverInterruptedIndexing } from "./ingest/ingest";
import { recoverInterruptedGeneration } from "./artifacts/generate";
import { VersionConflictError } from "./changes/detect";
import { CommitConflictError } from "./agent/commit";
import { LLMCallError, LLMUnavailableError } from "./gemini/provider";
import { BudgetExceededError, BudgetSchema, DEFAULT_BUDGET, type Budget } from "./agent/governor";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}

/**
 * Wraps a route handler: enforces an authenticated session (unless `public`), maps errors to
 * HTTP responses. Authorization is checked here for every API call, independent of the proxy.
 */
export async function handle(fn: (user: PublicUser) => Promise<unknown> | unknown, opts: { public?: boolean } = {}) {
  try {
    const user = await currentUser();
    if (!user && !opts.public) return json({ error: "Authentication required", authRequired: true }, 401);
    const out = user ? await requestContext.run({ user }, () => fn(user)) : await fn(user as unknown as PublicUser);
    if (out instanceof Response) return out;
    return json(out);
  } catch (e) {
    if (e instanceof ZodError) return json({ error: "invalid request", issues: e.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, 400);
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    if (e instanceof AuthError) return json({ error: e.message }, e.status);
    if (e instanceof DriveError) return json({ error: e.message }, e.status);
    if (e instanceof TagError) return json({ error: e.message }, e.status);
    if (e instanceof VersionConflictError || e instanceof CommitConflictError) return json({ error: e.message, conflict: true }, 409);
    if (e instanceof LLMUnavailableError) return json({ error: e.message, geminiUnavailable: true }, 503);
    if (e instanceof LLMCallError) return json({ error: e.message, geminiError: true }, 502);
    if (e instanceof BudgetExceededError) return json({ error: e.message, budget: e.limit }, 402);
    const msg = (e as Error)?.message ?? String(e);
    if (/not found/i.test(msg)) return json({ error: msg }, 404);
    console.error("[aftermath] request failed:", (e as Error)?.name, msg.slice(0, 300));
    return json({ error: msg }, 500);
  }
}

export async function body<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  let raw: unknown = {};
  try {
    const text = await req.text();
    raw = text ? JSON.parse(text) : {};
  } catch {
    throw new HttpError(400, "request body must be JSON");
  }
  return schema.parse(raw);
}

const g = globalThis as unknown as { __aftermathRecovered?: boolean };

/**
 * The signed-in user's private drive. Every data-access route resolves its workspace through
 * this function, so one account can never read or modify another account's files.
 */
export function workspace(): string {
  const user = contextUser();
  if (!user) throw new HttpError(401, "Authentication required");
  if (!g.__aftermathRecovered) {
    g.__aftermathRecovered = true; // once per server process
    recoverInterruptedRuns();
    recoverInterruptedIndexing();
    recoverInterruptedGeneration();
  }
  const db = getDb();
  let ws = user.workspaceId;
  if (!ws) {
    // accounts created before per-user drives: provision an empty drive now
    ws = `ws_${user.id.slice(4)}`;
    db.run("UPDATE users SET workspace_id = ? WHERE id = ?", ws, user.id);
  }
  if (!db.get("SELECT id FROM workspaces WHERE id = ?", ws))
    db.insert("workspaces", { id: ws, name: `${user.name.split(" ")[0]}'s workspace`, kind: "user", owner_id: user.id, created_at: nowIso() });
  return ws;
}

export const IdSchema = z.string().min(3).max(64).regex(/^[A-Za-z0-9_-]+$/);

export function getBudgetDefaults(): Budget {
  const r = getDb().get<{ value_json: string }>("SELECT value_json FROM settings WHERE key = ?", `budget:${workspace()}`);
  return BudgetSchema.parse({ ...DEFAULT_BUDGET, ...parseJson(r?.value_json, {}) });
}

export function setBudgetDefaults(b: Partial<Budget>) {
  const merged = BudgetSchema.parse({ ...getBudgetDefaults(), ...b });
  const db = getDb();
  const key = `budget:${workspace()}`;
  db.run("DELETE FROM settings WHERE key = ?", key);
  db.insert("settings", { key, value_json: JSON.stringify(merged), updated_at: nowIso() });
  return merged;
}
