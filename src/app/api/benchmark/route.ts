import { z } from "zod";
import { body, handle, workspace } from "@/lib/api";
import { getLLM, LLMUnavailableError } from "@/lib/gemini/provider";
import { listBenchmarks, runBenchmark } from "@/lib/benchmark/benchmark";
import { getDb } from "@/lib/db";

const Body = z.object({ baselineTier: z.enum(["flash", "pro"]).default("flash") });

export async function GET() {
  return handle(() => ({ benchmarks: listBenchmarks(workspace()) }));
}

/** Starts a measured baseline-vs-AfterMath benchmark in the background. */
export async function POST(req: Request) {
  return handle(async () => {
    const b = await body(req, Body);
    const llm = getLLM();
    if (!llm.available) throw new LLMUnavailableError("The benchmark measures real Gemini usage; set GEMINI_API_KEY first.");
    const ws = workspace();
    if (getDb().get("SELECT id FROM benchmarks WHERE status = 'running' AND workspace_id = ?", ws)) return { started: false, reason: "a benchmark is already running" };
    void runBenchmark(llm, { baselineTier: b.baselineTier, ownerWorkspaceId: ws });
    return { started: true };
  });
}
