import { z } from "zod";
import { body, getBudgetDefaults, handle, HttpError, workspace } from "@/lib/api";
import { artifactForDocument } from "@/lib/artifacts/generate";
import { afterUserEdit } from "@/lib/drive/afterEdit";
import { getDb, parseJson } from "@/lib/db";
import { applyDocumentEdit } from "@/lib/changes/detect";
import { deleteDocument, getDocument, getSections, getVersions, getVersionContent } from "@/lib/ingest/documents";
import { rowToNode } from "@/lib/graph/store";
import { breadcrumb, getBlob, touchOpened } from "@/lib/drive/drive";

type Ctx = { params: Promise<{ id: string }> };

function own(id: string) {
  const ws = workspace();
  const d = getDocument(id);
  if (!d || d.workspace_id !== ws) throw new HttpError(404, "document not found");
  return d;
}

export async function GET(req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    const d = own(id);
    const url = new URL(req.url);
    const v = url.searchParams.get("version");
    if (v) return { version: Number(v), content: getVersionContent(id, Number(v)) };
    touchOpened(d.workspace_id, id);
    const db = getDb();
    const facts = db.all("SELECT * FROM knowledge_nodes WHERE source_document_id = ? AND type NOT IN ('document','section') ORDER BY created_at", id).map(rowToNode);
    const edges = db.all(
      `SELECT e.*, nf.label from_label, nt.label to_label, nt.source_document_id to_doc, nf.source_document_id from_doc
       FROM knowledge_edges e JOIN knowledge_nodes nf ON nf.id = e.from_id JOIN knowledge_nodes nt ON nt.id = e.to_id
       WHERE (nf.source_document_id = ? OR nt.source_document_id = ?) AND e.type != 'CONTAINS'`,
      id,
      id,
    );
    const titles = new Map(db.all<{ id: string; title: string }>("SELECT id, title FROM documents").map((r) => [r.id, r.title]));
    return {
      document: d,
      breadcrumb: breadcrumb(d.workspace_id, d.folder_id ?? null),
      hasOriginal: !!getBlob(d.workspace_id, id),
      artifact: (() => {
        const a = artifactForDocument(id);
        return a ? { id: a.id, status: a.status, policy: a.policy } : null;
      })(),
      sections: getSections(id),
      facts,
      edges: edges.map((e) => ({ ...e, to_title: titles.get(e.to_doc as string), from_title: titles.get(e.from_doc as string) })),
      versions: getVersions(id),
      changes: db.all("SELECT * FROM change_events WHERE document_id = ? ORDER BY created_at DESC LIMIT 20", id).map((c) => ({ ...c, value_changes: parseJson(c.value_changes_json, []) })),
    };
  });
}

const Patch = z.object({ content: z.string().max(2_000_000), expectedVersion: z.number().int().positive().optional() });

export async function PATCH(req: Request, { params }: Ctx) {
  return handle(async (user) => {
    const { id } = await params;
    own(id);
    const b = await body(req, Patch);
    const result = applyDocumentEdit(id, b.content, { actor: user.email, reason: "edited in workspace", expectedVersion: b.expectedVersion });
    const { autoRun } = afterUserEdit(workspace(), id, result, user, "edited", getBudgetDefaults());
    return { ...result, autoRun };
  });
}

export async function DELETE(_req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    own(id);
    deleteDocument(id);
    return { deleted: id };
  });
}
