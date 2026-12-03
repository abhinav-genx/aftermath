import { handle, HttpError, IdSchema, workspace } from "@/lib/api";
import { parseJson } from "@/lib/db";
import { getLLM, LLMUnavailableError } from "@/lib/gemini/provider";
import { createArtifact, getArtifact, startGeneration, type ArtifactKind, type ArtifactOptions } from "@/lib/artifacts/generate";

type Ctx = { params: Promise<{ id: string }> };

/** "Create updated version": generate a fresh copy from the same brief and (current) sources. */
export async function POST(_req: Request, { params }: Ctx) {
  return handle(async (user) => {
    const ws = workspace();
    const a = getArtifact(IdSchema.parse((await params).id));
    if (!a || a.workspace_id !== ws) throw new HttpError(404, "artifact not found");
    const llm = getLLM();
    if (!llm.available) throw new LLMUnavailableError("Report generation needs Gemini — set GEMINI_API_KEY.");
    const date = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
    const base = a.title.replace(/ \(updated [^)]*\)$/, "");
    let id: string;
    try {
      id = createArtifact({
        workspaceId: ws,
        title: `${base} (updated ${date})`,
        instructions: a.instructions,
        sourceDocumentIds: parseJson<string[]>(a.source_document_ids, []),
        folderId: a.folder_id,
        tier: a.tier === "pro" ? "pro" : "flash",
        policy: a.policy,
        createdBy: user.email,
        derivedFrom: a.id,
        kind: (["deck", "chart_image", "ai_image"].includes(a.kind) ? a.kind : "report") as ArtifactKind,
        options: parseJson<ArtifactOptions | undefined>(a.options_json, undefined),
      });
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    void startGeneration(id, llm);
    return { id, status: "generating" };
  });
}
