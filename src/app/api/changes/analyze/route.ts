import { z } from "zod";
import { body, handle, IdSchema, workspace } from "@/lib/api";
import { analyzeImpact } from "@/lib/agent/analyze";

const Body = z.object({ changeEventIds: z.array(IdSchema).min(1).max(50) });

/** Impact analysis for change events: graph traversal + deterministic propagation. No model calls. */
export async function POST(req: Request) {
  return handle(async () => {
    const b = await body(req, Body);
    return analyzeImpact(workspace(), b.changeEventIds);
  });
}
