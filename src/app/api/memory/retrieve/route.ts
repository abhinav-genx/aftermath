import { z } from "zod";
import { body, handle, workspace } from "@/lib/api";
import { getLLM } from "@/lib/gemini/provider";
import { retrieveContext } from "@/lib/memory/memory";

const Body = z.object({ task: z.string().trim().min(2).max(1000), k: z.number().int().min(1).max(20).optional() });

/** Agent Context API — external agents can use AfterMath as a dependency-aware memory service. */
export async function POST(req: Request) {
  return handle(async () => {
    const b = await body(req, Body);
    const ws = workspace();
    return retrieveContext(ws, b.task, getLLM(), { workspaceId: ws, mode: "console" }, { k: b.k });
  });
}
