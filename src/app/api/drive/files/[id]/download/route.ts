import { handle, HttpError, IdSchema, workspace } from "@/lib/api";
import { getBlob, MIME } from "@/lib/drive/drive";
import { getDocument } from "@/lib/ingest/documents";
import { buildPptx } from "@/lib/artifacts/pptx";
import { renderImage } from "@/lib/artifacts/imageServer";

type Ctx = { params: Promise<{ id: string }> };

function disposition(name: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Download. Unchanged uploads return the original bytes (PDF/DOCX/MD/TXT). Once a file has been
 * edited or synchronised by AfterMath, the current version is returned as Markdown, unless
 * ?original=1 asks for the originally uploaded file.
 */
export async function GET(req: Request, { params }: Ctx) {
  return handle(async () => {
    const ws = workspace();
    const id = IdSchema.parse((await params).id);
    const d = getDocument(id);
    if (!d || d.workspace_id !== ws) throw new HttpError(404, "File not found");
    const wantOriginal = new URL(req.url).searchParams.get("original") === "1";
    const blob = getBlob(ws, id);
    const base = d.title.replace(/[\\/:*?"<>|]/g, "_");
    if (blob && (wantOriginal || d.current_version === 1)) {
      return new Response(new Uint8Array(blob.bytes), {
        headers: { "Content-Type": blob.mime, "Content-Disposition": disposition(d.file_name ?? `${base}.${d.file_format}`), "Content-Length": String(blob.size) },
      });
    }
    if (d.file_format === "pptx" && new URL(req.url).searchParams.get("format") !== "md") {
      const bytes = await buildPptx(d.content, { author: "AfterMath" });
      return new Response(new Uint8Array(bytes), {
        headers: { "Content-Type": MIME.pptx, "Content-Disposition": disposition(`${base}.pptx`), "Content-Length": String(bytes.byteLength) },
      });
    }
    if (d.file_format === "png" && d.origin === "generated" && new URL(req.url).searchParams.get("format") !== "md") {
      const svg = new URL(req.url).searchParams.get("format") === "svg";
      const r = renderImage(d.id, svg ? "svg" : "png");
      if (!r) throw new HttpError(404, "File not found");
      return new Response(new Uint8Array(r.body), {
        headers: { "Content-Type": r.mime, "Content-Disposition": disposition(`${base}.${svg ? "svg" : "png"}`), "Content-Length": String(r.body.byteLength) },
      });
    }
    const ext = d.file_format === "txt" ? "txt" : "md";
    return new Response(d.content, { headers: { "Content-Type": MIME[ext], "Content-Disposition": disposition(`${base}.${ext}`) } });
  });
}
