/**
 * Governor — enforces execution budgets, retry limits, confidence thresholds and stop conditions.
 * Every model call is admitted by the governor first; usage is charged afterwards from the
 * provider's measured usage metadata.
 */
import { z } from "zod";

export const BudgetSchema = z.object({
  maxTokens: z.number().int().min(0).max(5_000_000).default(150_000),
  maxModelCalls: z.number().int().min(0).max(500).default(60),
  maxCostUsd: z.number().min(0).max(100).default(0.5),
  maxDurationMs: z.number().int().min(1_000).max(900_000).default(600_000),
  maxIterations: z.number().int().min(1).max(50).default(6),
  maxRetries: z.number().int().min(0).max(5).default(1),
  /** patches at/above this confidence (and passing verification) are "safe" */
  confidenceThreshold: z.number().min(0).max(1).default(0.8),
  /** allow escalation to the Pro model */
  allowPro: z.boolean().default(true),
  /** read verified results from the execution cache */
  useCache: z.boolean().default(true),
  concurrency: z.number().int().min(1).max(8).default(3),
});
export type Budget = z.infer<typeof BudgetSchema>;

export const DEFAULT_BUDGET: Budget = BudgetSchema.parse({});

export class BudgetExceededError extends Error {
  constructor(
    public readonly limit: keyof Budget,
    message: string,
  ) {
    super(message);
    this.name = "BudgetExceededError";
  }
}

export interface Charge {
  input: number;
  output: number;
  thinking: number;
  cached: number;
  costUsd: number;
}

export class Governor {
  readonly startedAt = Date.now();
  calls = 0;
  tokens = 0;
  costUsd = 0;
  iterations = 0;

  constructor(public readonly budget: Budget) {}

  /** Throws BudgetExceededError if a call with this estimated size would break a limit. */
  admit(estimatedTokens: number, label: string) {
    const b = this.budget;
    if (Date.now() - this.startedAt > b.maxDurationMs)
      throw new BudgetExceededError("maxDurationMs", `Duration budget (${b.maxDurationMs} ms) exhausted before ${label}`);
    if (this.calls + 1 > b.maxModelCalls)
      throw new BudgetExceededError("maxModelCalls", `Model-call budget (${b.maxModelCalls}) exhausted before ${label}`);
    if (this.tokens + estimatedTokens > b.maxTokens)
      throw new BudgetExceededError(
        "maxTokens",
        `Token budget (${b.maxTokens}) would be exceeded by ${label} (~${estimatedTokens} tokens, ${this.tokens} used)`,
      );
    if (this.costUsd >= b.maxCostUsd)
      throw new BudgetExceededError("maxCostUsd", `Cost budget ($${b.maxCostUsd}) exhausted before ${label}`);
  }

  charge(c: Charge) {
    this.calls++;
    this.tokens += c.input + c.output + c.thinking;
    this.costUsd += c.costUsd;
  }

  nextIteration(label: string) {
    this.iterations++;
    if (this.iterations > this.budget.maxIterations)
      throw new BudgetExceededError("maxIterations", `Iteration limit (${this.budget.maxIterations}) reached in ${label}`);
  }

  elapsedMs() {
    return Date.now() - this.startedAt;
  }

  snapshot() {
    return {
      calls: this.calls,
      tokens: this.tokens,
      costUsd: this.costUsd,
      iterations: this.iterations,
      elapsedMs: this.elapsedMs(),
      budget: this.budget,
    };
  }
}

/** Rough pre-call token estimate (≈4 chars/token) used only for admission control. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
