import { documentForEmbed, renderImage } from "@/lib/artifacts/imageServer";

type Ctx = { params: Promise<{ token: string }> };

/** Public live link: always the current version of a published AfterMath image. */
export async function GET(_req: Request, { params }: Ctx) {
  const token = (await params).token.replace(/\.png$/i, "");
  const docId = documentForEmbed(token);
  const r = docId ? renderImage(docId, "png") : null;
  if (!r) return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain" } });
  return new Response(new Uint8Array(r.body), {
    headers: {
      "Content-Type": "image/png",
      // short cache so websites pick up updates within a minute
      "Cache-Control": "public, max-age=60, must-revalidate",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
