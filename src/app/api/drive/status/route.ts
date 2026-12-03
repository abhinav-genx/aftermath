import { z } from "zod";
import { handle, IdSchema, workspace } from "@/lib/api";
import { getDb } from "@/lib/db";

/** Indexing status for recently uploaded files (polled by the upload panel). */
export async function GET(req: Request) {
  return handle(() => {
    const ids = z.array(IdSchema).max(100).parse((new URL(req.url).searchParams.get("ids") ?? "").split(",").filter(Boolean));
    if (!ids.length) return { files: [] };
    const rows = getDb().all(
      `SELECT d.id, d.index_status, d.index_error, d.index_method,
         (SELECT COUNT(*) FROM knowledge_nodes n WHERE n.source_document_id = d.id AND n.type NOT IN ('document','section')) facts
       FROM documents d WHERE d.workspace_id = ? AND d.id IN (${ids.map(() => "?").join(",")})`,
      workspace(),
      ...ids,
    );
    return { files: rows };
  });
}
