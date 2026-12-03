import { z } from "zod";
import { body, getBudgetDefaults, handle, IdSchema, workspace } from "@/lib/api";
import { BudgetSchema } from "@/lib/agent/governor";
import { createRun, startRun } from "@/lib/agent/orchestrator";

const Body = z.object({
  changeEventIds: z.array(IdSchema).min(1).max(50),
  budget: BudgetSchema.partial().optional(),
});

/** Start an agent run in the background; follow it via /api/runs/:id/events (SSE). */
export async function POST(req: Request) {
  return handle(async () => {
    const b = await body(req, Body);
    const ws = workspace();
    const runId = createRun(ws, b.changeEventIds, { ...getBudgetDefaults(), ...(b.budget ?? {}) });
    void startRun(runId);
    return { runId };
  });
}
