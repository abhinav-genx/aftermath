import { handle, workspace } from "@/lib/api";
import { getDb } from "@/lib/db";
import { rowToEdge, rowToNode } from "@/lib/graph/store";

export async function GET() {
  return handle(() => {
    const ws = workspace();
    const db = getDb();
    const nodes = db
      .all(`SELECT * FROM knowledge_nodes n WHERE n.workspace_id = ? AND n.status != 'removed' AND (n.source_document_id IS NULL OR n.source_document_id NOT IN (SELECT id FROM documents WHERE trashed_at IS NOT NULL))`, ws)
      .map(rowToNode);
    const ids = new Set(nodes.map((n) => n.id));
    const edges = db.all("SELECT * FROM knowledge_edges WHERE workspace_id = ?", ws).map(rowToEdge).filter((e) => ids.has(e.from) && ids.has(e.to));
    const documents = db.all("SELECT id, title, slug, authoritative, index_method, current_version FROM documents WHERE workspace_id = ? AND trashed_at IS NULL ORDER BY authoritative DESC, created_at", ws);
    return { nodes, edges, documents };
  });
}
