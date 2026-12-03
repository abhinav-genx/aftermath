import { z } from "zod";
import { handle, HttpError, IdSchema, workspace } from "@/lib/api";
import { getConfig } from "@/lib/config";
import { getLLM } from "@/lib/gemini/provider";
import { ingestDocumentAsync } from "@/lib/ingest/ingest";
import { parseUpload } from "@/lib/ingest/parse";
import { sanitizeText } from "@/lib/core/sections";
import { assertQuota, MIME } from "@/lib/drive/drive";

const MAX_TEXT = 1_500_000; // characters of extracted text sent for indexing

const JsonBody = z.object({
  title: z.string().trim().min(1).max(160),
  content: z.string().min(1),
  docType: z.string().max(40).optional(),
  authoritative: z.boolean().optional(),
  folderId: IdSchema.nullish(),
});

/**
 * Upload a file (multipart) or text (JSON). The file is stored immediately (original bytes kept
 * for download) and indexed with Gemini in the background; poll the drive listing for status.
 */
export async function POST(req: Request) {
  return handle(async (user) => {
    const ws = workspace();
    const max = getConfig().maxUploadBytes;
    const ct = req.headers.get("content-type") ?? "";
    if (ct.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) throw new HttpError(400, "missing file");
      if (file.size > max) throw new HttpError(413, `${file.name} is larger than the ${Math.round(max / 1048576)} MB upload limit`);
      assertQuota(ws, file.size);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = await parseUpload(file.name, bytes);
      if (parsed.text.length > MAX_TEXT) throw new HttpError(413, `${file.name} contains too much text to index (limit ${MAX_TEXT.toLocaleString()} characters)`);
      const ext = (file.name.split(".").pop() ?? "").toLowerCase();
      const format = ext === "pdf" ? "pdf" : ext === "docx" ? "docx" : ext === "txt" || ext === "text" ? "txt" : "md";
      const folderRaw = form.get("folderId");
      const folderId = folderRaw ? IdSchema.parse(String(folderRaw)) : null;
      const title = String(form.get("title") || file.name.replace(/\.[^.]+$/, "")).trim().slice(0, 160) || "Untitled";
      const r = ingestDocumentAsync(
        {
          workspaceId: ws,
          title,
          content: parsed.text,
          authoritative: form.get("authoritative") === "true",
          docType: "document",
          folderId,
          fileName: file.name.slice(0, 200),
          fileFormat: format,
          fileSize: file.size,
          ownerId: user.id,
          actor: user.email,
          blob: { bytes, mime: MIME[format] ?? (file.type || "application/octet-stream") },
        },
        getLLM(),
        { workspaceId: ws, mode: "indexing" },
      );
      return { ...r, status: "indexing", format };
    }
    const input = JsonBody.parse(await req.json());
    if (input.content.length > MAX_TEXT) throw new HttpError(413, "content too large");
    assertQuota(ws, Buffer.byteLength(input.content));
    const r = ingestDocumentAsync(
      {
        workspaceId: ws,
        title: input.title,
        content: sanitizeText(input.content),
        docType: input.docType,
        authoritative: input.authoritative,
        folderId: input.folderId ?? null,
        fileName: `${input.title}.md`,
        fileFormat: "md",
        ownerId: user.id,
        actor: user.email,
      },
      getLLM(),
      { workspaceId: ws, mode: "indexing" },
    );
    return { ...r, status: "indexing", format: "md" };
  });
}
