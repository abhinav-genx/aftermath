import { getBudgetDefaults, handle, HttpError, IdSchema, workspace } from "@/lib/api";
import { getConfig } from "@/lib/config";
import { getDb, nowIso } from "@/lib/db";
import { applyDocumentEdit } from "@/lib/changes/detect";
import { parseUpload } from "@/lib/ingest/parse";
import { getDocument } from "@/lib/ingest/documents";
import { assertQuota, MIME } from "@/lib/drive/drive";
import { afterUserEdit } from "@/lib/drive/afterEdit";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Upload a new version of an existing file. The new text goes through change detection like an
 * edit: tagged people are notified, and AI-generated artifacts that depend on it are updated.
 */
export async function POST(req: Request, { params }: Ctx) {
  return handle(async (user) => {
    const ws = workspace();
    const id = IdSchema.parse((await params).id);
    const d = getDocument(id);
    if (!d || d.workspace_id !== ws) throw new HttpError(404, "File not found");
    if (d.origin === "generated") throw new HttpError(400, "AI-generated files are updated by AfterMath — edit their sources instead.");
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new HttpError(400, "missing file");
    const max = getConfig().maxUploadBytes;
    if (file.size > max) throw new HttpError(413, `${file.name} is larger than the ${Math.round(max / 1048576)} MB upload limit`);
    assertQuota(ws, file.size);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parsed = await parseUpload(file.name, bytes);
    const result = applyDocumentEdit(id, parsed.text, { actor: user.email, reason: `new version uploaded: ${file.name}` });
    if (!result.noop) {
      const ext = (file.name.split(".").pop() ?? "").toLowerCase();
      const format = ext === "pdf" ? "pdf" : ext === "docx" ? "docx" : ext === "txt" || ext === "text" ? "txt" : "md";
      const db = getDb();
      db.run("DELETE FROM file_blobs WHERE document_id = ?", id);
      db.insert("file_blobs", { document_id: id, mime: MIME[format] ?? "application/octet-stream", size: file.size, bytes, created_at: nowIso() });
      db.update("documents", "id", id, { file_format: format, file_size: file.size });
    }
    const { autoRun } = afterUserEdit(ws, id, result, user, "new_version", getBudgetDefaults());
    return { ...result, autoRun };
  });
}
