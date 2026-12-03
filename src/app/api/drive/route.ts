import { z } from "zod";
import { handle, IdSchema, workspace } from "@/lib/api";
import { listDrive } from "@/lib/drive/drive";

const Query = z.object({
  view: z.enum(["my", "recent", "starred", "trash", "search"]).default("my"),
  folder: IdSchema.nullish(),
  q: z.string().max(200).optional(),
});

/** Drive listing: folders + files for My Drive / Recent / Starred / Trash / Search. */
export async function GET(req: Request) {
  return handle(() => {
    const p = new URL(req.url).searchParams;
    const q = Query.parse({ view: p.get("view") ?? undefined, folder: p.get("folder") || null, q: p.get("q") ?? undefined });
    return listDrive(workspace(), { view: q.view, folderId: q.folder ?? null, q: q.q });
  });
}
