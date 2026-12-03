import { z } from "zod";
import { body, handle, HttpError, IdSchema, workspace } from "@/lib/api";
import { getDb } from "@/lib/db";
import { getLLM, LLMUnavailableError } from "@/lib/gemini/provider";
import { createArtifact, startGeneration } from "@/lib/artifacts/generate";

const Body = z.object({
  title: z.string().trim().min(1).max(160),
  instructions: z.string().trim().min(3).max(4000),
  sourceDocumentIds: z.array(IdSchema).min(1).max(20),
  folderId: IdSchema.nullish(),
  tier: z.enum(["flash", "pro"]).default("flash"),
  policy: z.enum(["review", "auto", "freeze"]).default("review"),
  kind: z.enum(["report", "deck", "chart_image", "ai_image"]).default("report"),
  aspect: z.enum(["16:9", "1:1", "4:5", "9:16"]).default("16:9"),
});

export async function GET() {
  return handle(() => ({
    artifacts: getDb().all(
      `SELECT a.id, a.kind, a.title, a.status, a.policy, a.document_id, a.created_at, a.generated_at, a.model, a.error, d.title AS document_title
       FROM artifacts a LEFT JOIN documents d ON d.id = a.document_id WHERE a.workspace_id = ? ORDER BY a.created_at DESC LIMIT 100`,
      workspace(),
    ),
  }));
}

/** Create an AI-generated report from files in the drive (generation runs in the background). */
export async function POST(req: Request) {
  return handle(async (user) => {
    const b = await body(req, Body);
    const llm = getLLM();
    if (!llm.available) throw new LLMUnavailableError("Report generation needs Gemini — set GEMINI_API_KEY.");
    const ws = workspace();
    if (b.folderId && !getDb().get("SELECT id FROM folders WHERE id = ? AND workspace_id = ?", b.folderId, ws)) throw new HttpError(404, "folder not found");
    let id: string;
    try {
      id = createArtifact({ workspaceId: ws, title: b.title, instructions: b.instructions, sourceDocumentIds: b.sourceDocumentIds, folderId: b.folderId ?? null, tier: b.tier, policy: b.policy, createdBy: user.email, kind: b.kind, options: b.kind.endsWith("_image") ? { aspect: b.aspect } : undefined });
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    void startGeneration(id, llm);
    return { id, status: "generating" };
  });
}
