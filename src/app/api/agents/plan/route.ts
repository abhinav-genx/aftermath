import { z } from "zod";
import { body, handle, IdSchema, workspace } from "@/lib/api";
import { analyzeImpact } from "@/lib/agent/analyze";

const Body = z.object({ changeEventIds: z.array(IdSchema).min(1).max(50) });

/** Execution plan preview: per-section routing (deterministic vs Gemini) and cost estimate. */
export async function POST(req: Request) {
  return handle(async () => {
    const b = await body(req, Body);
    const a = analyzeImpact(workspace(), b.changeEventIds);
    return { plan: a.plan, documents: a.documents, totals: a.blast.totals };
  });
}
