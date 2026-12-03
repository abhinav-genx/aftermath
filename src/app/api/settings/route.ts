import { body, getBudgetDefaults, handle, setBudgetDefaults } from "@/lib/api";
import { BudgetSchema } from "@/lib/agent/governor";
import { getConfig } from "@/lib/config";
import { getLLM } from "@/lib/gemini/provider";

export async function GET() {
  return handle(() => {
    const c = getConfig();
    return { budget: getBudgetDefaults(), models: c.models, pricing: c.pricing, geminiConfigured: getLLM().available, embeddingDims: c.embeddingDims, flashThinking: c.flashThinking, concurrency: c.concurrency, maxUploadBytes: c.maxUploadBytes };
  });
}

export async function PUT(req: Request) {
  return handle(async () => ({ budget: setBudgetDefaults(await body(req, BudgetSchema.partial())) }));
}
