/**
 * Bounded Gemini function-calling loop. The model can only reach the workspace through the
 * validated tools in tools.ts; iterations, calls and tokens are capped by the Governor.
 */
import type { Content } from "@google/genai";
import type { ModelTier } from "../config";
import { Governor, DEFAULT_BUDGET } from "./governor";
import { executeTool, toolDeclarations, type ToolContext } from "./tools";
import { emitStep } from "./events";

export interface ToolTrace {
  name: string;
  args: unknown;
  result: unknown;
}

export async function runToolAgent(args: {
  goal: string;
  system: string;
  tools: string[];
  ctx: ToolContext;
  tier?: ModelTier;
  maxIterations?: number;
  governor?: Governor;
  emit?: { runId: string; phase: "TRACE" | "PLAN" };
  /** stop as soon as this returns true after a round of tool calls (saves the final turn) */
  stopWhen?: () => boolean;
}): Promise<{ answer: string; trace: ToolTrace[]; iterations: number; stoppedBy: "answer" | "max_iterations" | "goal_reached" }> {
  const governor = args.governor ?? new Governor({ ...DEFAULT_BUDGET, maxIterations: args.maxIterations ?? 6 });
  const ctx: ToolContext = { ...args.ctx, meta: { ...args.ctx.meta, governor } };
  const contents: Content[] = [{ role: "user", parts: [{ text: args.goal }] }];
  const trace: ToolTrace[] = [];
  const max = args.maxIterations ?? 6;
  for (let i = 0; i < max; i++) {
    governor.nextIteration("tool agent");
    const resp = await ctx.llm.generateWithTools({
      tier: args.tier ?? "flash",
      system: args.system,
      contents,
      tools: toolDeclarations(args.tools),
      meta: { ...ctx.meta, taskType: "tool_agent", routingReason: "function-calling agent step → " + (args.tier ?? "flash") },
    });
    contents.push(resp.content);
    if (!resp.functionCalls.length) return { answer: resp.text, trace, iterations: i + 1, stoppedBy: "answer" };
    const parts = [];
    for (const fc of resp.functionCalls.slice(0, 8)) {
      const result = await executeTool(fc.name, fc.args, ctx, args.tools);
      trace.push({ name: fc.name, args: fc.args, result });
      if (args.emit)
        emitStep(args.emit.runId, args.emit.phase, "tool_call", `Tool call: ${fc.name}`, { args: fc.args, ok: !(result as { error?: string })?.error }, { model: resp.usage.model });
      parts.push({ functionResponse: { name: fc.name, id: fc.id, response: { result } } });
    }
    contents.push({ role: "user", parts });
    if (args.stopWhen?.()) return { answer: "All required decisions recorded.", trace, iterations: i + 1, stoppedBy: "goal_reached" };
  }
  return { answer: "Stopped: iteration limit reached.", trace, iterations: max, stoppedBy: "max_iterations" };
}
