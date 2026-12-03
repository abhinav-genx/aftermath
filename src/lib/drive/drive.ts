/**
 * Drive layer: folders, starring, trash/restore, storage quota and file listings for a user's
 * private workspace. Every function takes the workspace id and only touches rows inside it.
 */
import { getDb, newId, nowIso, audit } from "../db";
import { deleteDocument } from "../ingest/documents";

export const QUOTA_BYTES = Number(process.env.AFTERMATH_DRIVE_QUOTA_BYTES) || 100 * 1024 * 1024;

export type DriveView = "my" | "recent" | "starred" | "trash" | "search";

export interface DriveFolder {
  id: string;
  name: string;
  parent_id: string | null;
  starred: number;
  trashed_at: string | null;
  origin: string;
  created_at: string;
  updated_at: string;
  items: number;
}

export interface DriveFile {
  id: string;
  title: string;
  file_name: string | null;
  file_format: string;
  file_size: number;
  starred: number;
  trashed_at: string | null;
  folder_id: string | null;
  folder_name: string | null;
  origin: string;
  index_method: string;
  index_status: string;
  index_error: string | null;
  current_version: number;
  authoritative: number;
  created_at: string;
  updated_at: string;
  last_opened_at: string | null;
  facts: number;
  dependencies: number;
  pending: number;
  has_original: number;
  owner_id: string | null;
  owner_name: string | null;
  tags: number;
  artifact_kind: string | null;
  artifact_id: string | null;
  artifact_status: string | null;
  artifact_policy: string | null;
  preview: string;
}

const FILE_COLUMNS = `
  d.id, d.title, d.file_name, d.file_format, d.file_size, d.starred, d.trashed_at, d.folder_id, f.name AS folder_name,
  d.origin, d.index_method, d.index_status, d.index_error, d.current_version, d.authoritative, d.created_at, d.updated_at, d.last_opened_at,
  substr(d.content, 1, 600) AS preview,
  (SELECT COUNT(*) FROM knowledge_nodes n WHERE n.source_document_id = d.id AND n.type NOT IN ('document','section')) AS facts,
  (SELECT COUNT(*) FROM knowledge_edges e JOIN knowledge_nodes n ON n.id = e.from_id
     WHERE n.source_document_id = d.id AND e.type NOT IN ('CONTAINS')) AS dependencies,
  (SELECT COUNT(*) FROM document_patches p JOIN agent_runs r ON r.id = p.run_id
     WHERE p.document_id = d.id AND r.status IN ('awaiting_approval','paused_budget','partially_committed')
       AND p.status IN ('verified','review','failed','approved')) AS pending,
  (SELECT COUNT(*) FROM file_blobs b WHERE b.document_id = d.id) AS has_original,
  d.owner_id, (SELECT u.name FROM users u WHERE u.id = d.owner_id) AS owner_name,
  (SELECT COUNT(*) FROM file_tags t WHERE t.document_id = d.id) AS tags,
  (SELECT a.kind FROM artifacts a WHERE a.document_id = d.id ORDER BY a.created_at DESC LIMIT 1) AS artifact_kind,
  (SELECT a.id FROM artifacts a WHERE a.document_id = d.id ORDER BY a.created_at DESC LIMIT 1) AS artifact_id,
  (SELECT a.status FROM artifacts a WHERE a.document_id = d.id ORDER BY a.created_at DESC LIMIT 1) AS artifact_status,
  (SELECT a.policy FROM artifacts a WHERE a.document_id = d.id ORDER BY a.created_at DESC LIMIT 1) AS artifact_policy`;

function folderItems(id: string) {
  const db = getDb();
  const a = db.get<{ c: number }>("SELECT COUNT(*) c FROM folders WHERE parent_id = ? AND trashed_at IS NULL", id)!.c;
  const b = db.get<{ c: number }>("SELECT COUNT(*) c FROM documents WHERE folder_id = ? AND trashed_at IS NULL", id)!.c;
  return Number(a) + Number(b);
}

function withCounts(rows: Record<string, unknown>[]): DriveFolder[] {
  return rows.map((r) => ({ ...(r as unknown as DriveFolder), items: folderItems(r.id as string) }));
}

function likeEscape(q: string) {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export function getFolder(ws: string, id: string): DriveFolder | null {
  const r = getDb().get("SELECT * FROM folders WHERE id = ? AND workspace_id = ?", id, ws);
  return r ? withCounts([r])[0] : null;
}

export function breadcrumb(ws: string, folderId: string | null): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = [];
  let cur = folderId;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const f = getDb().get<{ id: string; name: string; parent_id: string | null }>("SELECT id, name, parent_id FROM folders WHERE id = ? AND workspace_id = ?", cur, ws);
    if (!f) break;
    out.unshift({ id: f.id, name: f.name });
    cur = f.parent_id;
  }
  return out;
}

export function listDrive(ws: string, opts: { view?: DriveView; folderId?: string | null; q?: string }) {
  const db = getDb();
  const view = opts.view ?? "my";
  const folderId = opts.folderId ?? null;
  let folders: Record<string, unknown>[] = [];
  let files: Record<string, unknown>[] = [];
  const base = `FROM documents d LEFT JOIN folders f ON f.id = d.folder_id WHERE d.workspace_id = ?`;
  if (view === "my") {
    folders = db.all(
      `SELECT * FROM folders WHERE workspace_id = ? AND trashed_at IS NULL AND ${folderId ? "parent_id = ?" : "parent_id IS NULL"} ORDER BY name COLLATE NOCASE`,
      ...(folderId ? [ws, folderId] : [ws]),
    );
    files = db.all(
      `SELECT ${FILE_COLUMNS} ${base} AND d.trashed_at IS NULL AND ${folderId ? "d.folder_id = ?" : "d.folder_id IS NULL"} ORDER BY d.title COLLATE NOCASE`,
      ...(folderId ? [ws, folderId] : [ws]),
    );
  } else if (view === "recent") {
    files = db.all(
      `SELECT ${FILE_COLUMNS} ${base} AND d.trashed_at IS NULL ORDER BY max(d.updated_at, COALESCE(d.last_opened_at, '')) DESC LIMIT 60`,
      ws,
    );
  } else if (view === "starred") {
    folders = db.all("SELECT * FROM folders WHERE workspace_id = ? AND starred = 1 AND trashed_at IS NULL ORDER BY name COLLATE NOCASE", ws);
    files = db.all(`SELECT ${FILE_COLUMNS} ${base} AND d.starred = 1 AND d.trashed_at IS NULL ORDER BY d.title COLLATE NOCASE`, ws);
  } else if (view === "trash") {
    // only top-level trashed items (contents of a trashed folder travel with it)
    folders = db.all(
      `SELECT * FROM folders x WHERE workspace_id = ? AND trashed_at IS NOT NULL
         AND (parent_id IS NULL OR NOT EXISTS (SELECT 1 FROM folders p WHERE p.id = x.parent_id AND p.trashed_at IS NOT NULL))
       ORDER BY trashed_at DESC`,
      ws,
    );
    files = db.all(
      `SELECT ${FILE_COLUMNS} ${base} AND d.trashed_at IS NOT NULL AND (d.folder_id IS NULL OR f.trashed_at IS NULL) ORDER BY d.trashed_at DESC`,
      ws,
    );
  } else if (view === "search") {
    const q = (opts.q ?? "").trim().slice(0, 200);
    if (q) {
      const like = likeEscape(q);
      folders = db.all("SELECT * FROM folders WHERE workspace_id = ? AND trashed_at IS NULL AND name LIKE ? ESCAPE '\\' ORDER BY name COLLATE NOCASE LIMIT 30", ws, like);
      files = db.all(
        `SELECT ${FILE_COLUMNS} ${base} AND d.trashed_at IS NULL AND (d.title LIKE ? ESCAPE '\\' OR d.file_name LIKE ? ESCAPE '\\' OR d.content LIKE ? ESCAPE '\\')
         ORDER BY (d.title LIKE ? ESCAPE '\\') DESC, d.updated_at DESC LIMIT 60`,
        ws,
        like,
        like,
        like,
        like,
      );
    }
  }
  return {
    view,
    folder: folderId ? getFolder(ws, folderId) : null,
    breadcrumb: breadcrumb(ws, folderId),
    folders: withCounts(folders),
    files: files.map((f) => ({ ...(f as unknown as DriveFile), facts: Number(f.facts), dependencies: Number(f.dependencies), pending: Number(f.pending) })),
  };
}

export function allFolders(ws: string) {
  return getDb().all<{ id: string; name: string; parent_id: string | null }>(
    "SELECT id, name, parent_id FROM folders WHERE workspace_id = ? AND trashed_at IS NULL ORDER BY name COLLATE NOCASE",
    ws,
  );
}

export function storage(ws: string) {
  const db = getDb();
  const r = db.get<{ used: number; files: number; trash: number }>(
    `SELECT COALESCE(SUM(max(d.file_size, COALESCE(b.size, 0))), 0) used, COUNT(*) files,
            COALESCE(SUM(CASE WHEN d.trashed_at IS NOT NULL THEN max(d.file_size, COALESCE(b.size, 0)) ELSE 0 END), 0) trash
     FROM documents d LEFT JOIN file_blobs b ON b.document_id = d.id WHERE d.workspace_id = ?`,
    ws,
  )!;
  return { used: Number(r.used), quota: QUOTA_BYTES, files: Number(r.files), trash: Number(r.trash) };
}

export function assertQuota(ws: string, incoming: number) {
  const s = storage(ws);
  if (s.used + incoming > s.quota) throw new DriveError(507, `Not enough storage: this upload needs ${fmt(incoming)}, ${fmt(Math.max(0, s.quota - s.used))} left. Empty the trash or delete files.`);
}

function fmt(n: number) {
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`;
}

export class DriveError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "DriveError";
  }
}

function ownFolder(ws: string, id: string) {
  const f = getDb().get<{ id: string; parent_id: string | null; name: string; trashed_at: string | null }>("SELECT * FROM folders WHERE id = ? AND workspace_id = ?", id, ws);
  if (!f) throw new DriveError(404, "Folder not found");
  return f;
}

function ownFile(ws: string, id: string) {
  const d = getDb().get<{ id: string; title: string; file_name: string | null; trashed_at: string | null; folder_id: string | null }>(
    "SELECT id, title, file_name, trashed_at, folder_id FROM documents WHERE id = ? AND workspace_id = ?",
    id,
    ws,
  );
  if (!d) throw new DriveError(404, "File not found");
  return d;
}

export function createFolder(ws: string, name: string, parentId: string | null, actor: string, origin = "user") {
  if (parentId) ownFolder(ws, parentId);
  const id = newId("fld");
  const t = nowIso();
  getDb().insert("folders", { id, workspace_id: ws, parent_id: parentId, name: name.trim().slice(0, 120) || "Untitled folder", origin, created_at: t, updated_at: t });
  audit(ws, actor, "drive.folder.create", "folder", id, { name });
  return getFolder(ws, id)!;
}

function descendants(ws: string, folderId: string): string[] {
  const out = [folderId];
  for (let i = 0; i < out.length; i++) {
    for (const c of getDb().all<{ id: string }>("SELECT id FROM folders WHERE parent_id = ? AND workspace_id = ?", out[i], ws)) out.push(c.id);
  }
  return out;
}

export function updateFolder(ws: string, id: string, patch: { name?: string; parentId?: string | null; starred?: boolean; trashed?: boolean }, actor: string) {
  const db = getDb();
  ownFolder(ws, id);
  const t = nowIso();
  db.tx(() => {
    if (patch.name !== undefined) db.update("folders", "id", id, { name: patch.name.trim().slice(0, 120) || "Untitled folder", updated_at: t });
    if (patch.starred !== undefined) db.update("folders", "id", id, { starred: patch.starred ? 1 : 0 });
    if (patch.parentId !== undefined) {
      if (patch.parentId) {
        ownFolder(ws, patch.parentId);
        if (descendants(ws, id).includes(patch.parentId)) throw new DriveError(400, "A folder can't be moved inside itself.");
      }
      db.update("folders", "id", id, { parent_id: patch.parentId, updated_at: t });
    }
    if (patch.trashed !== undefined) {
      const ids = descendants(ws, id);
      const ph = ids.map(() => "?").join(",");
      const value = patch.trashed ? t : null;
      db.run(`UPDATE folders SET trashed_at = ? WHERE id IN (${ph})`, value, ...ids);
      db.run(`UPDATE documents SET trashed_at = ? WHERE workspace_id = ? AND folder_id IN (${ph})`, value, ws, ...ids);
      if (!patch.trashed) {
        // restoring into a trashed or missing parent puts the folder back at the root
        const f = ownFolder(ws, id);
        if (f.parent_id && getDb().get("SELECT 1 FROM folders WHERE id = ? AND trashed_at IS NOT NULL", f.parent_id)) db.update("folders", "id", id, { parent_id: null });
      }
    }
  });
  audit(ws, actor, "drive.folder.update", "folder", id, patch);
  return getFolder(ws, id);
}

export function deleteFolderForever(ws: string, id: string, actor: string) {
  const db = getDb();
  const ids = descendants(ws, id);
  const ph = ids.map(() => "?").join(",");
  const docs = db.all<{ id: string }>(`SELECT id FROM documents WHERE workspace_id = ? AND folder_id IN (${ph})`, ws, ...ids);
  db.tx(() => {
    for (const d of docs) deleteDocument(d.id);
    db.run(`DELETE FROM folders WHERE id IN (${ph})`, ...ids);
  });
  audit(ws, actor, "drive.folder.delete_forever", "folder", id, { documents: docs.length });
  return { deletedFiles: docs.length, deletedFolders: ids.length };
}

export function updateFile(ws: string, id: string, patch: { name?: string; folderId?: string | null; starred?: boolean; trashed?: boolean }, actor: string) {
  const db = getDb();
  const cur = ownFile(ws, id);
  const t = nowIso();
  db.tx(() => {
    if (patch.name !== undefined) {
      const name = patch.name.trim().slice(0, 160) || "Untitled";
      const ext = cur.file_name?.match(/\.[A-Za-z0-9]{1,6}$/)?.[0] ?? "";
      const title = ext && name.toLowerCase().endsWith(ext.toLowerCase()) ? name.slice(0, -ext.length) : name;
      db.update("documents", "id", id, { title, file_name: cur.file_name ? `${title}${ext}` : null, updated_at: t });
      db.run("UPDATE knowledge_nodes SET label = ? WHERE id = ?", title, id);
    }
    if (patch.folderId !== undefined) {
      if (patch.folderId) ownFolder(ws, patch.folderId);
      db.update("documents", "id", id, { folder_id: patch.folderId });
    }
    if (patch.starred !== undefined) db.update("documents", "id", id, { starred: patch.starred ? 1 : 0 });
    if (patch.trashed !== undefined) {
      db.update("documents", "id", id, { trashed_at: patch.trashed ? t : null });
      if (!patch.trashed && cur.folder_id && db.get("SELECT 1 FROM folders WHERE id = ? AND trashed_at IS NOT NULL", cur.folder_id))
        db.update("documents", "id", id, { folder_id: null }); // parent still in trash → restore to My Drive
    }
  });
  audit(ws, actor, "drive.file.update", "document", id, patch);
}

export function deleteFileForever(ws: string, id: string, actor: string) {
  ownFile(ws, id);
  deleteDocument(id);
  audit(ws, actor, "drive.file.delete_forever", "document", id);
}

export function emptyTrash(ws: string, actor: string) {
  const db = getDb();
  const top = listDrive(ws, { view: "trash" });
  let files = 0;
  db.tx(() => {
    for (const f of top.folders) files += deleteFolderForever(ws, f.id, actor).deletedFiles;
    for (const f of top.files) {
      deleteDocument(f.id);
      files++;
    }
  });
  audit(ws, actor, "drive.trash.empty", "workspace", ws, { files });
  return { files };
}

export function touchOpened(ws: string, id: string) {
  getDb().run("UPDATE documents SET last_opened_at = ? WHERE id = ? AND workspace_id = ?", nowIso(), id, ws);
}

export function getBlob(ws: string, id: string) {
  return getDb().get<{ mime: string; bytes: Uint8Array; size: number }>(
    "SELECT b.mime, b.bytes, b.size FROM file_blobs b JOIN documents d ON d.id = b.document_id WHERE b.document_id = ? AND d.workspace_id = ?",
    id,
    ws,
  );
}

export const MIME: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  md: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  png: "image/png",
};

/** Every live file (for pickers such as "Create with AI → sources"). */
export function allFiles(ws: string) {
  return getDb().all(
    `SELECT d.id, d.title, d.file_name, d.file_format, d.origin, d.index_status, d.updated_at, f.name AS folder_name,
       (SELECT COUNT(*) FROM knowledge_nodes n WHERE n.source_document_id = d.id AND n.type NOT IN ('document','section','task')) AS facts
     FROM documents d LEFT JOIN folders f ON f.id = d.folder_id
     WHERE d.workspace_id = ? AND d.trashed_at IS NULL ORDER BY d.updated_at DESC LIMIT 500`,
    ws,
  );
}
