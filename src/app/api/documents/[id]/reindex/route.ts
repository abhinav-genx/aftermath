import { handle, HttpError, workspace } from "@/lib/api";
import { getDb, audit } from "@/lib/db";
import { getLLM, LLMUnavailableError } from "@/lib/gemini/provider";
import { getDocument, getSections } from "@/lib/ingest/documents";
import { indexSections } from "@/lib/ingest/ingest";

type Ctx = { params: Promise<{ id: string }> };

/** Replace a document's knowledge (e.g. fixture facts) with live Gemini extraction. */
export async function POST(_req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    const ws = workspace();
    const d = getDocument(id);
    if (!d || d.workspace_id !== ws) throw new HttpError(404, "document not found");
    const llm = getLLM();
    if (!llm.available) throw new LLMUnavailableError();
    getDb().run("DELETE FROM knowledge_nodes WHERE source_document_id = ? AND type NOT IN ('document','section')", id);
    audit(ws, "user", "document.reindex", "document", id);
    getDb().update("documents", "id", id, { index_status: "indexing", index_error: null });
    try {
      const r = await indexSections(id, getSections(id).map((s) => s.node_id), llm, { workspaceId: ws, mode: "indexing" });
      getDb().update("documents", "id", id, { index_status: "ready" });
      return r;
    } catch (e) {
      getDb().update("documents", "id", id, { index_status: "failed", index_error: String((e as Error).message).slice(0, 300) });
      throw e;
    }
  });
}
