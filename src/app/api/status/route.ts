import { handle, workspace } from "@/lib/api";
import { getConfig } from "@/lib/config";
import { getLLM } from "@/lib/gemini/provider";
import { getDb } from "@/lib/db";

export async function GET() {
  return handle(() => {
    const ws = workspace();
    const cfg = getConfig();
    const llm = getLLM();
    return {
      gemini: { configured: llm.available, models: cfg.models, embeddingDims: cfg.embeddingDims, flashThinking: cfg.flashThinking || "model default" },
      workspace: getDb().get("SELECT id, name, kind FROM workspaces WHERE id = ?", ws),
      mode: llm.available ? "live" : "offline-deterministic",
    };
  });
}
