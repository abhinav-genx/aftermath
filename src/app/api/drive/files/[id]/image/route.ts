import { z } from "zod";
import { body, handle, HttpError, IdSchema, workspace } from "@/lib/api";
import { getDocument } from "@/lib/ingest/documents";
import { getLLM, LLMUnavailableError } from "@/lib/gemini/provider";
import { backgroundStatus, embedToken, ensureBackground, renderImage } from "@/lib/artifacts/imageServer";

type Ctx = { params: Promise<{ id: string }> };

async function imageDoc(params: Ctx["params"]) {
  const ws = workspace();
  const id = IdSchema.parse((await params).id);
  const d = getDocument(id);
  if (!d || d.workspace_id !== ws) throw new HttpError(404, "File not found");
  if (d.file_format !== "png" || d.origin !== "generated") throw new HttpError(400, "Not an AfterMath image");
  return d;
}

/**
 * The composed image for the current version: ?format=png (default) | svg | json (status).
 * An AI image whose background is missing for the current prompt starts generating it.
 */
export async function GET(req: Request, { params }: Ctx) {
  return handle(async () => {
    const d = await imageDoc(params);
    const format = new URL(req.url).searchParams.get("format") ?? "png";
    const st = backgroundStatus(d.id);
    if (st?.kind === "ai" && st.background === "missing" && getLLM().available) void ensureBackground(d.id);
    if (format === "json") {
      const token = embedToken(d.id);
      return { ...st, background: st?.background === "missing" ? "generating" : st?.background, version: d.current_version, embedUrl: token ? `/api/embed/${token}` : null };
    }
    const r = renderImage(d.id, format === "svg" ? "svg" : "png");
    if (!r) throw new HttpError(404, "File not found");
    return new Response(new Uint8Array(r.body), {
      headers: { "Content-Type": r.mime, "Cache-Control": "private, no-store", "X-Background": r.background },
    });
  });
}

/** Re-generate the AI background for the current prompt (a new picture; costs one image call). */
export async function POST(req: Request, { params }: Ctx) {
  return handle(async () => {
    const d = await imageDoc(params);
    await body(req, z.object({ action: z.literal("regenerate") }));
    const llm = getLLM();
    if (!llm.available) throw new LLMUnavailableError("Image generation needs Gemini — set GEMINI_API_KEY.");
    if (backgroundStatus(d.id)?.kind !== "ai") throw new HttpError(400, "Chart images are drawn from data — nothing to regenerate.");
    void ensureBackground(d.id, llm, { force: true, notify: true });
    return { status: "generating" };
  });
}
