import { z } from "zod";
import { body, handle, HttpError, IdSchema, workspace } from "@/lib/api";
import { audit, getDb, nowIso, parseJson } from "@/lib/db";
import { getArtifact } from "@/lib/artifacts/generate";
import { rowToNode } from "@/lib/graph/store";

type Ctx = { params: Promise<{ id: string }> };

function own(id: string) {
  const a = getArtifact(IdSchema.parse(id));
  if (!a || a.workspace_id !== workspace()) throw new HttpError(404, "artifact not found");
  return a;
}

/** Artifact status + provenance: which source fact each bound value and paragraph depends on. */
export async function GET(_req: Request, { params }: Ctx) {
  return handle(async () => {
    const a = own((await params).id);
    const db = getDb();
    const sources = parseJson<string[]>(a.source_document_ids, []).map((id) => {
      const d = db.get<{ id: string; title: string; trashed_at: string | null; current_version: number }>("SELECT id, title, trashed_at, current_version FROM documents WHERE id = ?", id);
      return d ?? { id, title: "(deleted file)", trashed_at: null, current_version: 0 };
    });
    let provenance: unknown[] = [];
    if (a.document_id) {
      const nodes = db
        .all("SELECT * FROM knowledge_nodes WHERE source_document_id = ? AND origin = 'generated' AND type IN ('value','artifact') ORDER BY created_at", a.document_id)
        .map(rowToNode);
      provenance = nodes.map((n) => ({
        id: n.id,
        kind: n.type === "value" ? "bound_value" : "paragraph",
        label: n.label,
        display: n.value?.display ?? null,
        evidence: n.evidence,
        status: n.status,
        sources: db
          .all(
            `SELECT f.id, f.label, f.value_json, d.title AS document, d.id AS document_id, e.type
             FROM knowledge_edges e JOIN knowledge_nodes f ON f.id = e.to_id LEFT JOIN documents d ON d.id = f.source_document_id
             WHERE e.from_id = ? AND e.type IN ('DERIVED_FROM','DEPENDS_ON')`,
            n.id,
          )
          .map((r) => ({ id: r.id, label: r.label, document: r.document, documentId: r.document_id, type: r.type, value: parseJson<{ display?: string; amount?: number } | null>(r.value_json, null) })),
      }));
    }
    const pending = a.document_id
      ? Number(
          db.get<{ c: number }>(
            `SELECT COUNT(*) c FROM document_patches p JOIN agent_runs r ON r.id = p.run_id WHERE p.document_id = ?
             AND r.status IN ('awaiting_approval','paused_budget','partially_committed') AND p.status IN ('verified','review','failed','approved')`,
            a.document_id,
          )!.c,
        )
      : 0;
    const latestRun = a.document_id
      ? db.get<{ run_id: string }>("SELECT run_id FROM document_patches WHERE document_id = ? ORDER BY created_at DESC LIMIT 1", a.document_id)?.run_id ?? null
      : null;
    const recipe = parseJson<{ warnings?: string[] }>(a.recipe_json, {});
    return { artifact: { ...a, recipe_json: undefined, warnings: recipe.warnings ?? [] }, sources, provenance, pending, latestRun };
  });
}

const Patch = z.object({ policy: z.enum(["review", "auto", "freeze"]) });

export async function PATCH(req: Request, { params }: Ctx) {
  return handle(async (user) => {
    const a = own((await params).id);
    const b = await body(req, Patch);
    getDb().update("artifacts", "id", a.id, { policy: b.policy, updated_at: nowIso() });
    audit(a.workspace_id, user.email, "artifact.policy", "artifact", a.id, b);
    return { ok: true };
  });
}
