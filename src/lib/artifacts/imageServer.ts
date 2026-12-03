/**
 * Server side of Phase 3: AI background generation (Gemini image model), PNG rasterisation and
 * regeneration when an approved change alters the image prompt.
 */
import { randomBytes } from "node:crypto";
import { Resvg } from "@resvg/resvg-js";
import { getDb, newId, nowIso } from "../db";
import { sha256 } from "../core/hash";
import { getLLM, type LLMProvider } from "../gemini/provider";
import { notifyTagged, docName } from "../notify/notify";
import { parseImageDoc, renderImageSvg, type ImageDoc } from "./image";

export function promptHash(doc: ImageDoc) {
  return sha256(`${doc.prompt}|${doc.aspect}`);
}

export function latestBackground(documentId: string, hash: string) {
  return getDb().get<{ id: string; mime: string; bytes: Uint8Array; status: string; error: string | null; model: string | null }>(
    "SELECT id, mime, bytes, status, error, model FROM image_renders WHERE document_id = ? AND prompt_hash = ? ORDER BY created_at DESC LIMIT 1",
    documentId,
    hash,
  );
}

const IMAGE_RULES =
  "Create a high-quality, professional image. Absolutely NO text, letters, numbers, prices, logos or watermarks anywhere in the image. Keep the lower third calm and uncluttered so a text overlay can be placed there.";

const inflight = new Map<string, Promise<void>>();

/**
 * Make sure the AI background for the document's CURRENT prompt exists; generate it if not.
 * Returns immediately when it already exists or is being generated.
 */
export function ensureBackground(documentId: string, llm: LLMProvider = getLLM(), opts: { notify?: boolean; force?: boolean } = {}): Promise<void> {
  const db = getDb();
  const d = db.get<{ content: string; workspace_id: string }>("SELECT content, workspace_id FROM documents WHERE id = ?", documentId);
  if (!d) return Promise.resolve();
  const doc = parseImageDoc(d.content);
  if (doc.kind !== "ai" || !doc.prompt) return Promise.resolve();
  const hash = promptHash(doc);
  const key = `${documentId}:${hash}`;
  if (inflight.has(key)) return inflight.get(key)!;
  const existing = latestBackground(documentId, hash);
  if (existing && !opts.force && existing.status !== "failed") return Promise.resolve();

  const id = newId("img");
  db.insert("image_renders", { id, document_id: documentId, prompt_hash: hash, mime: "image/png", bytes: new Uint8Array(0), status: "generating", created_at: nowIso() });
  const p = (async () => {
    try {
      if (!llm.available || !llm.generateImage) throw new Error("Image generation needs Gemini — set GEMINI_API_KEY.");
      const r = await llm.generateImage({
        prompt: `${IMAGE_RULES}\n\n${doc.prompt}`,
        aspectRatio: doc.aspect,
        meta: { workspaceId: d.workspace_id, mode: "generation", taskType: "generate.image", routingReason: "AI image background → Gemini image model" },
      });
      db.update("image_renders", "id", id, { mime: r.mime, bytes: r.bytes, status: "ready", model: r.model });
      if (opts.notify)
        notifyTagged(documentId, {
          type: "image_regenerated",
          title: `${docName(documentId)} has a new image`,
          body: "The visual was regenerated after an approved change to its prompt. The text layer is always up to date.",
          actor: "AfterMath",
        });
    } catch (e) {
      db.update("image_renders", "id", id, { status: "failed", error: String((e as Error).message).slice(0, 300) });
    }
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** The composed image for the document's current version (SVG string). */
export function composeSvg(documentId: string): { svg: string; doc: ImageDoc; background: "ready" | "generating" | "failed" | "none" } | null {
  const d = getDb().get<{ content: string }>("SELECT content FROM documents WHERE id = ?", documentId);
  if (!d) return null;
  const doc = parseImageDoc(d.content);
  if (doc.kind === "chart") return { svg: renderImageSvg(doc), doc, background: "none" };
  const bg = latestBackground(documentId, promptHash(doc));
  // fall back to the most recent ready background while a new one is generating
  const ready =
    bg?.status === "ready"
      ? bg
      : getDb().get<{ mime: string; bytes: Uint8Array }>(
          "SELECT mime, bytes FROM image_renders WHERE document_id = ? AND status = 'ready' ORDER BY created_at DESC LIMIT 1",
          documentId,
        );
  const dataUri = ready?.bytes?.byteLength ? `data:${ready.mime};base64,${Buffer.from(ready.bytes).toString("base64")}` : null;
  const status = bg?.status === "ready" ? "ready" : bg?.status === "failed" ? "failed" : bg ? "generating" : "generating";
  return { svg: renderImageSvg(doc, dataUri ? { dataUri } : null, status), doc, background: status };
}

export function svgToPng(svg: string): Buffer {
  // servers (e.g. the Docker image) set AFTERMATH_FONT to an installed font such as "DejaVu Sans"
  const family = process.env.AFTERMATH_FONT || "Helvetica";
  const r = new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: family, sansSerifFamily: process.env.AFTERMATH_FONT || "Arial" }, fitTo: { mode: "original" } });
  return Buffer.from(r.render().asPng());
}

// ── Rendering with a small cache (the PNG only changes with the document version or background) ──

const pngCache = new Map<string, Buffer>();

export function renderImage(documentId: string, format: "png" | "svg") {
  const db = getDb();
  const d = db.get<{ current_version: number }>("SELECT current_version FROM documents WHERE id = ?", documentId);
  if (!d) return null;
  const composed = composeSvg(documentId);
  if (!composed) return null;
  if (format === "svg") return { body: Buffer.from(composed.svg), mime: "image/svg+xml", background: composed.background };
  const bg = db.get<{ id: string }>("SELECT id FROM image_renders WHERE document_id = ? AND status = 'ready' ORDER BY created_at DESC LIMIT 1", documentId);
  const key = `${documentId}:${d.current_version}:${bg?.id ?? "none"}:${composed.background}`;
  let png = pngCache.get(key);
  if (!png) {
    png = svgToPng(composed.svg);
    if (pngCache.size > 40) pngCache.delete(pngCache.keys().next().value!);
    pngCache.set(key, png);
  }
  return { body: png, mime: "image/png", background: composed.background };
}

export function backgroundStatus(documentId: string) {
  const d = getDb().get<{ content: string }>("SELECT content FROM documents WHERE id = ?", documentId);
  if (!d) return null;
  const doc = parseImageDoc(d.content);
  if (doc.kind === "chart") return { kind: "chart" as const, background: "none" as const, aspect: doc.aspect };
  const bg = latestBackground(documentId, promptHash(doc));
  return {
    kind: "ai" as const,
    aspect: doc.aspect,
    background: (bg?.status ?? "missing") as "ready" | "generating" | "failed" | "missing",
    error: bg?.status === "failed" ? bg.error : null,
    model: bg?.model ?? null,
    prompt: doc.prompt,
  };
}

// ── Live embed links: a public URL that always serves the current version of the image ──

export function embedToken(documentId: string): string | null {
  const r = getDb().get<{ t: string | null }>(
    "SELECT json_extract(options_json, '$.embedToken') AS t FROM artifacts WHERE document_id = ? ORDER BY created_at DESC LIMIT 1",
    documentId,
  );
  return r?.t ?? null;
}

export function setEmbed(documentId: string, enabled: boolean): string | null {
  const db = getDb();
  const a = db.get<{ id: string; options_json: string | null }>("SELECT id, options_json FROM artifacts WHERE document_id = ? ORDER BY created_at DESC LIMIT 1", documentId);
  if (!a) throw new Error("Only AI-generated images can be published as a live link.");
  const opts = a.options_json ? (JSON.parse(a.options_json) as Record<string, unknown>) : {};
  if (enabled) opts.embedToken = (opts.embedToken as string) || randomBytes(18).toString("base64url");
  else delete opts.embedToken;
  db.update("artifacts", "id", a.id, { options_json: JSON.stringify(opts), updated_at: nowIso() });
  return (opts.embedToken as string) ?? null;
}

export function documentForEmbed(token: string): string | null {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const r = getDb().get<{ document_id: string }>(
    `SELECT a.document_id FROM artifacts a JOIN documents d ON d.id = a.document_id
     WHERE json_extract(a.options_json, '$.embedToken') = ? AND d.trashed_at IS NULL`,
    token,
  );
  return r?.document_id ?? null;
}
