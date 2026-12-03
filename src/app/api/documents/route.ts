import { handle, workspace } from "@/lib/api";
import { getDb } from "@/lib/db";

export async function GET() {
  return handle(() => {
    const ws = workspace();
    const docs = getDb().all(
      `SELECT d.id, d.title, d.slug, d.doc_type, d.authoritative, d.origin, d.current_version, d.index_method, d.updated_at, length(d.content) size,
         (SELECT COUNT(*) FROM knowledge_nodes n WHERE n.source_document_id = d.id AND n.type NOT IN ('document','section')) facts,
         (SELECT COUNT(*) FROM knowledge_nodes n WHERE n.source_document_id = d.id AND n.type = 'section' AND n.status != 'removed') sections,
         (SELECT COUNT(*) FROM document_patches p JOIN agent_runs r ON r.id = p.run_id WHERE p.document_id = d.id AND r.status IN ('awaiting_approval','paused_budget','partially_committed') AND p.status IN ('verified','review','failed','approved')) pending
       FROM documents d WHERE d.workspace_id = ? ORDER BY d.authoritative DESC, d.created_at`,
      ws,
    );
    return { documents: docs };
  });
}
