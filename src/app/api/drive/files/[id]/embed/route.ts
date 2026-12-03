import { z } from "zod";
import { audit } from "@/lib/db";
import { body, handle, HttpError, IdSchema, workspace } from "@/lib/api";
import { getDocument } from "@/lib/ingest/documents";
import { setEmbed } from "@/lib/artifacts/imageServer";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Publish / revoke a live link for an AI-generated image. Anyone with the link can view the image
 * (e.g. on a website); it always serves the current, synchronised version. Revoking breaks the link.
 */
export async function POST(req: Request, { params }: Ctx) {
  return handle(async (user) => {
    const ws = workspace();
    const id = IdSchema.parse((await params).id);
    const d = getDocument(id);
    if (!d || d.workspace_id !== ws) throw new HttpError(404, "File not found");
    if (d.file_format !== "png" || d.origin !== "generated") throw new HttpError(400, "Only AI-generated images can be published as a live link.");
    const { enabled } = await body(req, z.object({ enabled: z.boolean() }));
    if (user.role !== "admin") throw new HttpError(403, "Only admins can publish or revoke live links.");
    const token = setEmbed(id, enabled);
    audit(ws, user.email, enabled ? "image.embed.publish" : "image.embed.revoke", "document", id, {});
    return { embedUrl: token ? `/api/embed/${token}` : null };
  });
}
