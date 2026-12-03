/**
 * File tags and in-app notifications.
 *
 * People tagged on a file are notified whenever that file changes, with the cause:
 *   - someone edits it or uploads a new version          (edited / new_version)
 *   - AfterMath proposes an update after a source changed  (update_proposed)
 *   - an update is applied, manually or by auto-sync       (updated)
 *   - a frozen AI artifact becomes outdated                (outdated)
 *   - an AI image is regenerated                           (image_regenerated)
 *   - they are tagged on a file                            (tagged)
 * Notifications stay unread until the user marks them as read.
 */
import { getDb, newId, nowIso, parseJson, audit } from "../db";

export type NotificationType = "tagged" | "edited" | "new_version" | "update_proposed" | "updated" | "outdated" | "image_regenerated";

export interface NotifyPayload {
  type: NotificationType;
  title: string;
  body?: string | null;
  documentId?: string | null;
  runId?: string | null;
  actor?: string | null;
}

export function notify(workspaceId: string, userIds: string[], p: NotifyPayload, opts: { excludeUserId?: string | null } = {}) {
  const db = getDb();
  const t = nowIso();
  let n = 0;
  for (const uid of new Set(userIds)) {
    if (!uid || uid === opts.excludeUserId) continue;
    // only users that still belong to the workspace
    if (!db.get("SELECT 1 FROM users WHERE id = ? AND workspace_id = ?", uid, workspaceId)) continue;
    db.insert("notifications", {
      id: newId("ntf"),
      workspace_id: workspaceId,
      user_id: uid,
      type: p.type,
      title: p.title.slice(0, 300),
      body: p.body?.slice(0, 1000) ?? null,
      document_id: p.documentId ?? null,
      run_id: p.runId ?? null,
      actor: p.actor ?? null,
      created_at: t,
    });
    n++;
  }
  return n;
}

export function taggedUserIds(documentId: string): string[] {
  return getDb()
    .all<{ user_id: string }>("SELECT user_id FROM file_tags WHERE document_id = ?", documentId)
    .map((r) => r.user_id);
}

export function notifyTagged(documentId: string, p: Omit<NotifyPayload, "documentId">, opts: { excludeUserId?: string | null } = {}) {
  const d = getDb().get<{ workspace_id: string }>("SELECT workspace_id FROM documents WHERE id = ?", documentId);
  if (!d) return 0;
  return notify(d.workspace_id, taggedUserIds(documentId), { ...p, documentId }, opts);
}

// ── tags ──────────────────────────────────────────────────────────────────────

export function listTags(documentId: string) {
  return getDb().all<{ user_id: string; name: string; email: string; tagged_by: string | null; created_at: string }>(
    `SELECT t.user_id, u.name, u.email, t.tagged_by, t.created_at FROM file_tags t JOIN users u ON u.id = t.user_id
     WHERE t.document_id = ? ORDER BY t.created_at`,
    documentId,
  );
}

export class TagError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function tagUser(workspaceId: string, documentId: string, userId: string, actor: { id: string; email: string; name: string }) {
  const db = getDb();
  const doc = db.get<{ title: string; file_name: string | null }>("SELECT title, file_name FROM documents WHERE id = ? AND workspace_id = ?", documentId, workspaceId);
  if (!doc) throw new TagError(404, "File not found");
  if (!db.get("SELECT 1 FROM users WHERE id = ? AND workspace_id = ?", userId, workspaceId)) throw new TagError(404, "User not found in this workspace");
  if (db.get("SELECT 1 FROM file_tags WHERE document_id = ? AND user_id = ?", documentId, userId)) return { added: false };
  db.insert("file_tags", { document_id: documentId, user_id: userId, tagged_by: actor.id, created_at: nowIso() });
  notify(
    workspaceId,
    [userId],
    {
      type: "tagged",
      title: `${actor.name} tagged you on ${doc.file_name ?? doc.title}`,
      body: "You'll be notified whenever this file changes — including automatic updates.",
      documentId,
      actor: actor.email,
    },
    { excludeUserId: actor.id },
  );
  audit(workspaceId, actor.email, "file.tag", "document", documentId, { userId });
  return { added: true };
}

export function untagUser(workspaceId: string, documentId: string, userId: string, actorEmail: string) {
  const db = getDb();
  if (!db.get("SELECT 1 FROM documents WHERE id = ? AND workspace_id = ?", documentId, workspaceId)) throw new TagError(404, "File not found");
  db.run("DELETE FROM file_tags WHERE document_id = ? AND user_id = ?", documentId, userId);
  audit(workspaceId, actorEmail, "file.untag", "document", documentId, { userId });
}

// ── reading ───────────────────────────────────────────────────────────────────

export function listNotifications(userId: string, opts: { unreadOnly?: boolean; limit?: number } = {}) {
  const db = getDb();
  const rows = db.all(
    `SELECT n.*, d.title AS document_title, d.file_name, d.file_format, d.trashed_at
     FROM notifications n LEFT JOIN documents d ON d.id = n.document_id
     WHERE n.user_id = ? ${opts.unreadOnly ? "AND n.read_at IS NULL" : ""}
     ORDER BY n.created_at DESC LIMIT ?`,
    userId,
    Math.min(200, opts.limit ?? 50),
  );
  const unread = Number(db.get<{ c: number }>("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND read_at IS NULL", userId)!.c);
  return { notifications: rows, unread };
}

export function markRead(userId: string, ids: string[] | "all", read = true) {
  const db = getDb();
  const value = read ? nowIso() : null;
  if (ids === "all") return Number(db.run("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL", value, userId).changes);
  if (!ids.length) return 0;
  return Number(
    db.run(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND id IN (${ids.map(() => "?").join(",")})`, value, userId, ...ids).changes,
  );
}

// ── causes ────────────────────────────────────────────────────────────────────

/** Human-readable cause of a run, e.g. "Pricing Policy changed (₹499 → ₹699)". */
export function runCause(runId: string): string {
  const db = getDb();
  const run = db.get<{ totals_json: string }>("SELECT totals_json FROM agent_runs WHERE id = ?", runId);
  const ids = parseJson<{ changeEventIds: string[] }>(run?.totals_json, { changeEventIds: [] }).changeEventIds;
  const parts: string[] = [];
  for (const id of ids.slice(0, 3)) {
    const e = db.get<{ title: string; previous_value: string | null; updated_value: string | null }>(
      "SELECT d.title, c.previous_value, c.updated_value FROM change_events c JOIN documents d ON d.id = c.document_id WHERE c.id = ?",
      id,
    );
    if (e) parts.push(e.previous_value ? `${e.title} changed (${e.previous_value} → ${e.updated_value})` : `${e.title} changed`);
  }
  return parts.join("; ") || "a source file changed";
}

export function docName(documentId: string): string {
  const d = getDb().get<{ title: string; file_name: string | null }>("SELECT title, file_name FROM documents WHERE id = ?", documentId);
  return d?.file_name ?? d?.title ?? "a file";
}
