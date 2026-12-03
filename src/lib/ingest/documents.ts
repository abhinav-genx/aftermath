/** Document, version and section persistence. Sections keep a stable node id across versions. */
import { getDb, newId, nowIso, type Row } from "../db";
import { sha256 } from "../core/hash";
import { splitSections, type ParsedSection } from "../core/sections";
import { createEdge, createNode, updateNode } from "../graph/store";
import { NOVAPAY_DOCS } from "../demo/novapay";

const RESERVED_SLUGS = new Set(NOVAPAY_DOCS.map((d) => d.slug));

export const DEFAULT_WORKSPACE = "default";

export interface DocumentRow {
  id: string;
  folder_id?: string | null;
  file_name?: string | null;
  file_format?: string;
  file_size?: number;
  starred?: number;
  trashed_at?: string | null;
  workspace_id: string;
  title: string;
  slug: string;
  doc_type: string;
  authoritative: number;
  origin: string;
  current_version: number;
  content: string;
  content_hash: string;
  index_method: string;
  created_at: string;
  updated_at: string;
}

export interface SectionRow {
  id: string;
  document_id: string;
  version: number;
  node_id: string;
  position: number;
  heading: string;
  content: string;
  content_hash: string;
}

export function ensureWorkspace(id = DEFAULT_WORKSPACE, name = "Workspace", kind = "user") {
  const db = getDb();
  if (!db.get("SELECT id FROM workspaces WHERE id = ?", id)) {
    db.insert("workspaces", { id, name, kind, created_at: nowIso() });
  }
  return id;
}

export function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "doc"
  );
}

export function getDocument(id: string): DocumentRow | null {
  return (getDb().get("SELECT * FROM documents WHERE id = ?", id) as unknown as DocumentRow) ?? null;
}

export function getDocumentBySlug(workspaceId: string, slug: string): DocumentRow | null {
  return (
    (getDb().get("SELECT * FROM documents WHERE workspace_id = ? AND slug = ?", workspaceId, slug) as unknown as DocumentRow) ??
    null
  );
}

export function listDocuments(workspaceId: string): DocumentRow[] {
  return getDb().all("SELECT * FROM documents WHERE workspace_id = ? ORDER BY created_at, title", workspaceId) as unknown as DocumentRow[];
}

export function getSections(documentId: string, version?: number): SectionRow[] {
  const db = getDb();
  const v = version ?? (db.get<{ current_version: number }>("SELECT current_version FROM documents WHERE id = ?", documentId)?.current_version ?? 1);
  return db.all("SELECT * FROM document_sections WHERE document_id = ? AND version = ? ORDER BY position", documentId, v) as unknown as SectionRow[];
}

export function getSectionByNode(nodeId: string, version?: number): SectionRow | null {
  const db = getDb();
  const r = version
    ? db.get("SELECT * FROM document_sections WHERE node_id = ? AND version = ?", nodeId, version)
    : db.get(
        `SELECT s.* FROM document_sections s JOIN documents d ON d.id = s.document_id
         WHERE s.node_id = ? AND s.version = d.current_version`,
        nodeId,
      );
  return (r as unknown as SectionRow) ?? null;
}

export function getVersions(documentId: string): Row[] {
  return getDb().all(
    "SELECT id, version, content_hash, created_by, reason, run_id, created_at, length(content) AS size FROM document_versions WHERE document_id = ? ORDER BY version DESC",
    documentId,
  );
}

export function getVersionContent(documentId: string, version: number): string | null {
  const r = getDb().get<{ content: string }>("SELECT content FROM document_versions WHERE document_id = ? AND version = ?", documentId, version);
  return r?.content ?? null;
}

/** Insert section rows for a version. `nodeIds[i]` reuses an existing section node when given. */
export function writeSectionRows(
  workspaceId: string,
  documentId: string,
  version: number,
  parsed: ParsedSection[],
  nodeIds: (string | null)[],
): string[] {
  const db = getDb();
  const out: string[] = [];
  parsed.forEach((s, i) => {
    let nodeId = nodeIds[i];
    if (!nodeId) {
      nodeId = createNode({
        workspaceId,
        type: "section",
        label: s.heading,
        content: s.content,
        sourceDocumentId: documentId,
        origin: "system",
        verification: "verified",
      });
      createEdge({ workspaceId, from: documentId, to: nodeId, type: "CONTAINS", origin: "system" });
    } else {
      updateNode(nodeId, { label: s.heading, content: s.content, status: "current" });
    }
    db.insert("document_sections", {
      id: newId("sr"),
      document_id: documentId,
      version,
      node_id: nodeId,
      position: s.position,
      heading: s.heading,
      content: s.content,
      content_hash: s.hash,
      created_at: nowIso(),
    });
    out.push(nodeId);
  });
  return out;
}

export function createDocument(input: {
  workspaceId: string;
  title: string;
  content: string;
  docType?: string;
  authoritative?: boolean;
  origin?: string;
  slug?: string;
  folderId?: string | null;
  fileName?: string | null;
  fileFormat?: string;
  fileSize?: number;
  ownerId?: string | null;
  blob?: { bytes: Uint8Array; mime: string } | null;
}): { document: DocumentRow; sectionNodeIds: string[] } {
  const db = getDb();
  return db.tx(() => {
    ensureWorkspace(input.workspaceId);
    const id = newId("doc");
    const t = nowIso();
    let slug = input.slug ?? slugify(input.title);
    // sample-file slugs are reserved so user uploads never shadow the demo's source documents
    if (getDocumentBySlug(input.workspaceId, slug) || (input.origin !== "fixture" && RESERVED_SLUGS.has(slug))) slug = `${slug}-${id.slice(-4)}`;
    const hash = sha256(input.content);
    db.insert("documents", {
      id,
      workspace_id: input.workspaceId,
      title: input.title,
      slug,
      doc_type: input.docType ?? "document",
      authoritative: input.authoritative ? 1 : 0,
      origin: input.origin ?? "user",
      current_version: 1,
      content: input.content,
      content_hash: hash,
      index_method: "none",
      created_at: t,
      updated_at: t,
      folder_id: input.folderId ?? null,
      file_name: input.fileName ?? null,
      file_format: input.fileFormat ?? "md",
      file_size: input.fileSize ?? Buffer.byteLength(input.content),
      owner_id: input.ownerId ?? null,
    });
    if (input.blob)
      db.insert("file_blobs", { document_id: id, mime: input.blob.mime, size: input.blob.bytes.byteLength, bytes: input.blob.bytes, created_at: t });
    db.insert("document_versions", {
      id: newId("ver"),
      document_id: id,
      version: 1,
      content: input.content,
      content_hash: hash,
      created_by: input.origin === "fixture" ? "seed" : "user",
      reason: "initial version",
      created_at: t,
    });
    // the document's knowledge node shares the document id
    createNode({
      id,
      workspaceId: input.workspaceId,
      type: "document",
      label: input.title,
      content: "",
      sourceDocumentId: id,
      origin: "system",
      verification: "verified",
    });
    const parsed = splitSections(input.content);
    const sectionNodeIds = writeSectionRows(input.workspaceId, id, 1, parsed, parsed.map(() => null));
    return { document: getDocument(id)!, sectionNodeIds };
  });
}

/** Persist a new version (content + sections) inside the caller's transaction. */
export function writeNewVersion(
  doc: DocumentRow,
  content: string,
  parsed: ParsedSection[],
  nodeIds: (string | null)[],
  meta: { createdBy: string; reason: string; runId?: string | null },
): { version: number; sectionNodeIds: string[] } {
  const db = getDb();
  const version = doc.current_version + 1;
  const hash = sha256(content);
  const t = nowIso();
  db.insert("document_versions", {
    id: newId("ver"),
    document_id: doc.id,
    version,
    content,
    content_hash: hash,
    created_by: meta.createdBy,
    reason: meta.reason,
    run_id: meta.runId ?? null,
    created_at: t,
  });
  const sectionNodeIds = writeSectionRows(doc.workspace_id, doc.id, version, parsed, nodeIds);
  db.update("documents", "id", doc.id, { content, content_hash: hash, current_version: version, updated_at: t, file_size: Buffer.byteLength(content) });
  return { version, sectionNodeIds };
}

export function deleteDocument(id: string) {
  const db = getDb();
  db.tx(() => {
    db.run("DELETE FROM knowledge_nodes WHERE source_document_id = ? OR id = ?", id, id);
    db.run("DELETE FROM documents WHERE id = ?", id);
  });
}
