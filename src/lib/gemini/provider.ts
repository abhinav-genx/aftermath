/**
 * Gemini provider (official Google Gen AI SDK, server-side only).
 *
 * Every call: governor admission -> request with retry/backoff -> measured usage recorded to
 * token_usage -> structured output validated with Zod (one corrective retry on schema failure).
 */
import { GoogleGenAI, ThinkingLevel, type Content, type FunctionDeclaration, type GenerateContentConfig } from "@google/genai";
import { z } from "zod";
import { estimateCostUsd, getConfig, type ModelTier } from "../config";
import { getDb, newId, nowIso } from "../db";
import { estimateTokens, type Governor } from "../agent/governor";

export interface CallMeta {
  workspaceId?: string | null;
  runId?: string | null;
  benchmarkId?: string | null;
  mode: "aftermath" | "baseline" | "indexing" | "console" | "generation";
  taskType: string;
  routingReason: string;
  governor?: Governor;
}

export interface Usage {
  model: string;
  tier: ModelTier | "embedding" | "image";
  input: number;
  output: number;
  thinking: number;
  cached: number;
  total: number;
  latencyMs: number;
  costUsd: number;
}

export class LLMUnavailableError extends Error {
  constructor(msg = "Gemini is not configured. Set GEMINI_API_KEY in .env.local and restart the server.") {
    super(msg);
    this.name = "LLMUnavailableError";
  }
}

export class LLMCallError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "LLMCallError";
  }
}

export interface LLMProvider {
  readonly available: boolean;
  readonly name: string;
  modelFor(tier: ModelTier): string;
  generateJSON<T>(args: {
    tier: ModelTier;
    system: string;
    prompt: string;
    schema: z.ZodType<T>;
    meta: CallMeta;
    temperature?: number;
  }): Promise<{ data: T; usage: Usage }>;
  embed(texts: string[], meta: CallMeta): Promise<{ vectors: number[][]; usage: Usage }>;
  generateWithTools(args: {
    tier: ModelTier;
    system: string;
    contents: Content[];
    tools: FunctionDeclaration[];
    meta: CallMeta;
  }): Promise<{ content: Content; text: string; functionCalls: { name: string; args: unknown; id?: string }[]; usage: Usage }>;
  /** Native image generation. Optional so test doubles can omit it. */
  generateImage?(args: { prompt: string; aspectRatio: string; meta: CallMeta }): Promise<{ mime: string; bytes: Uint8Array; model: string; usage: Usage }>;
}

/** JSON Schema for Gemini's responseJsonSchema, derived from the Zod schema. */
export function toGeminiSchema(schema: z.ZodType): unknown {
  const js = z.toJSONSchema(schema, { target: "draft-7", unrepresentable: "any" }) as Record<string, unknown>;
  delete js.$schema;
  return js;
}

export function recordUsage(u: Usage, meta: CallMeta, extra: { cacheHit?: boolean; success?: boolean; error?: string } = {}) {
  getDb().insert("token_usage", {
    id: newId("tok"),
    workspace_id: meta.workspaceId ?? null,
    run_id: meta.runId ?? null,
    benchmark_id: meta.benchmarkId ?? null,
    mode: meta.mode,
    task_type: meta.taskType,
    model: u.model,
    tier: u.tier,
    input_tokens: u.input,
    output_tokens: u.output,
    thinking_tokens: u.thinking,
    cached_tokens: u.cached,
    total_tokens: u.total,
    latency_ms: u.latencyMs,
    est_cost_usd: u.costUsd,
    routing_reason: meta.routingReason,
    cache_hit: extra.cacheHit ? 1 : 0,
    success: extra.success === false ? 0 : 1,
    error: extra.error ?? null,
    created_at: nowIso(),
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function errorStatus(e: unknown): number | undefined {
  const any = e as { status?: number; code?: number; message?: string };
  if (typeof any?.status === "number") return any.status;
  if (typeof any?.code === "number") return any.code;
  const m = /\b(4\d\d|5\d\d)\b/.exec(String(any?.message ?? ""));
  return m ? Number(m[1]) : undefined;
}

const THINKING: Record<string, ThinkingLevel> = {
  minimal: ThinkingLevel.MINIMAL,
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
  high: ThinkingLevel.HIGH,
};

export class GeminiProvider implements LLMProvider {
  readonly name = "gemini";
  private client: GoogleGenAI | null;
  private thinkingUnsupported = new Set<string>();

  constructor(apiKey = getConfig().geminiApiKey) {
    // per-request timeout so a hung call can never freeze an agent run
    this.client = apiKey ? new GoogleGenAI({ apiKey, httpOptions: { timeout: getConfig().requestTimeoutMs } }) : null;
  }

  get available() {
    return this.client !== null;
  }

  modelFor(tier: ModelTier) {
    return getConfig().models[tier];
  }

  private thinkingConfig(tier: ModelTier, model: string): GenerateContentConfig["thinkingConfig"] | undefined {
    if (this.thinkingUnsupported.has(model)) return undefined;
    const lvl = tier === "flash" ? getConfig().flashThinking : getConfig().proThinking;
    const v = THINKING[lvl];
    return v ? { thinkingLevel: v } : undefined;
  }

  /** Models temporarily skipped: overloaded (503) or out of quota (429) → until timestamp. */
  private cooldown = new Map<string, { until: number; reason: string }>();

  /** Primary model for a tier followed by its configured fallbacks (skipping cooled-down ones last). */
  private chain(tier: ModelTier): string[] {
    const cfg = getConfig();
    const all = [cfg.models[tier], ...cfg.fallbacks[tier]].filter((m, i, a) => m && a.indexOf(m) === i);
    const now = Date.now();
    const ready = all.filter((m) => (this.cooldown.get(m)?.until ?? 0) <= now);
    const cooling = all.filter((m) => !ready.includes(m));
    return [...ready, ...cooling];
  }

  /**
   * Call with retry + exponential backoff, then fail over along the model chain when a model is
   * overloaded (503), out of quota (429), or not available to this key (404). The model that
   * actually served the request is returned so usage and routing are recorded truthfully.
   */
  private async callWithFallback<T>(tier: ModelTier, fn: (model: string) => Promise<T>): Promise<{ resp: T; model: string; fellBackFrom: string[] }> {
    const max = getConfig().maxRetries;
    const tried: string[] = [];
    let lastErr: LLMCallError | null = null;
    for (const model of this.chain(tier)) {
      for (let attempt = 0; ; attempt++) {
        try {
          const resp = await fn(model);
          this.cooldown.delete(model);
          return { resp, model, fellBackFrom: tried };
        } catch (e) {
          const status = errorStatus(e);
          const msg = String((e as Error)?.message ?? e);
          if (status === 400 && /thinking/i.test(msg) && !this.thinkingUnsupported.has(model)) {
            this.thinkingUnsupported.add(model); // model rejects thinking config — retry without it
            continue;
          }
          lastErr = new LLMCallError(`Gemini request failed (${model}): ${msg.slice(0, 400)}`, status);
          const hardQuota = status === 429 && /quota|billing|limit: 0/i.test(msg);
          const timedOut = /timed? ?out|abort/i.test(msg) && status === undefined;
          const hasNext = this.chain(tier).some((m) => m !== model && !tried.some((t) => t.startsWith(m + " ")));
          // overloaded: fail over immediately when another model is available, otherwise retry
          // overloaded (503) or deadline exceeded (504): switch model rather than wait on the same one
          const failOver = status === 404 || hardQuota || timedOut || ((status === 503 || status === 504) && (hasNext || attempt >= 1)) || (status === 429 && attempt >= 1);
          if (failOver) {
            if (status !== 404) this.cooldown.set(model, { until: Date.now() + (hardQuota ? 600_000 : 60_000), reason: String(status) });
            tried.push(`${model} (${timedOut ? "timeout" : status})`);
            break; // next model in the chain
          }
          const retryable = status === 429 || status === 500 || status === 503 || status === 504 || /fetch failed|ECONNRESET|ETIMEDOUT/i.test(msg);
          if (!retryable || attempt >= max) throw lastErr;
          await sleep(Math.min(8000, 700 * 2 ** attempt) + Math.random() * 250);
        }
      }
    }
    throw lastErr ?? new LLMCallError(`No Gemini model available for tier ${tier}`);
  }

  /** Retry with exponential backoff + jitter (single model; used for embeddings). */
  private async withRetry<T>(fn: () => Promise<T>, model: string): Promise<T> {
    const max = getConfig().maxRetries;
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (e) {
        const status = errorStatus(e);
        const msg = String((e as Error)?.message ?? e);
        const retryable = status === 429 || status === 500 || status === 503 || status === 504 || /fetch failed|ECONNRESET|ETIMEDOUT/i.test(msg);
        if (!retryable || attempt >= max) throw new LLMCallError(`Gemini request failed (${model}): ${msg.slice(0, 400)}`, status);
        await sleep(Math.min(8000, 500 * 2 ** attempt) + Math.random() * 250);
      }
    }
  }

  private usageFrom(resp: { usageMetadata?: Record<string, number | undefined> }, model: string, tier: Usage["tier"], latencyMs: number): Usage {
    const um = resp.usageMetadata ?? {};
    const input = um.promptTokenCount ?? 0;
    const output = um.candidatesTokenCount ?? 0;
    const thinking = um.thoughtsTokenCount ?? 0;
    const cached = um.cachedContentTokenCount ?? 0;
    return {
      model,
      tier,
      input,
      output,
      thinking,
      cached,
      total: um.totalTokenCount ?? input + output + thinking,
      latencyMs,
      costUsd: estimateCostUsd(model, { input, output, thinking, cached }),
    };
  }

  async generateJSON<T>(args: {
    tier: ModelTier;
    system: string;
    prompt: string;
    schema: z.ZodType<T>;
    meta: CallMeta;
    temperature?: number;
  }): Promise<{ data: T; usage: Usage }> {
    if (!this.client) throw new LLMUnavailableError();
    const jsonSchema = toGeminiSchema(args.schema);
    let prompt = args.prompt;
    let lastErr = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      args.meta.governor?.admit(estimateTokens(args.system + prompt) + 800, args.meta.taskType);
      const t0 = Date.now();
      let resp;
      let model = this.modelFor(args.tier);
      let meta = args.meta;
      try {
        const r = await this.callWithFallback(args.tier, (m) =>
          this.client!.models.generateContent({
            model: m,
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            config: {
              systemInstruction: args.system,
              responseMimeType: "application/json",
              responseJsonSchema: jsonSchema,
              temperature: args.temperature ?? 0.1,
              thinkingConfig: this.thinkingConfig(args.tier, m),
            },
          }),
        );
        resp = r.resp;
        model = r.model;
        if (r.fellBackFrom.length) meta = { ...args.meta, routingReason: `${args.meta.routingReason} · fallback from ${r.fellBackFrom.join(", ")}` };
      } catch (e) {
        recordUsage(
          { model, tier: args.tier, input: 0, output: 0, thinking: 0, cached: 0, total: 0, latencyMs: Date.now() - t0, costUsd: 0 },
          args.meta,
          { success: false, error: String((e as Error).message).slice(0, 300) },
        );
        throw e;
      }
      const usage = this.usageFrom(resp as never, model, args.tier, Date.now() - t0);
      args.meta.governor?.charge(usage);
      const text = resp.text ?? "";
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        lastErr = "response was not valid JSON";
        recordUsage(usage, meta, { success: false, error: lastErr });
        prompt = `${args.prompt}\n\nYour previous reply was not valid JSON. Reply with JSON only.`;
        continue;
      }
      const res = args.schema.safeParse(parsed);
      if (res.success) {
        recordUsage(usage, meta);
        return { data: res.data, usage };
      }
      lastErr = res.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ").slice(0, 500);
      recordUsage(usage, meta, { success: false, error: `schema: ${lastErr}` });
      prompt = `${args.prompt}\n\nYour previous reply failed schema validation (${lastErr}). Reply again with JSON that matches the schema exactly.`;
    }
    throw new LLMCallError(`Structured output failed validation after retry: ${lastErr}`);
  }

  async embed(texts: string[], meta: CallMeta): Promise<{ vectors: number[][]; usage: Usage }> {
    if (!this.client) throw new LLMUnavailableError();
    const cfg = getConfig();
    const model = cfg.models.embedding;
    const vectors: number[][] = [];
    const usage: Usage = { model, tier: "embedding", input: 0, output: 0, thinking: 0, cached: 0, total: 0, latencyMs: 0, costUsd: 0 };
    for (let i = 0; i < texts.length; i += 50) {
      const batch = texts.slice(i, i + 50);
      meta.governor?.admit(estimateTokens(batch.join(" ")), meta.taskType);
      const t0 = Date.now();
      const resp = await this.withRetry(
        () =>
          this.client!.models.embedContent({
            model,
            contents: batch,
            config: { outputDimensionality: cfg.embeddingDims, taskType: "RETRIEVAL_DOCUMENT" },
          }),
        model,
      );
      for (const e of resp.embeddings ?? []) vectors.push(e.values ?? []);
      const um = (resp as { usageMetadata?: Record<string, number | undefined> }).usageMetadata ?? {};
      const input = um.promptTokenCount ?? um.totalTokenCount ?? 0; // 0 when the API does not report it
      usage.input += input;
      usage.total += input;
      usage.latencyMs += Date.now() - t0;
    }
    usage.costUsd = estimateCostUsd(model, { input: usage.input, output: 0, thinking: 0, cached: 0 });
    meta.governor?.charge(usage);
    recordUsage(usage, meta);
    return { vectors, usage };
  }

  async generateWithTools(args: {
    tier: ModelTier;
    system: string;
    contents: Content[];
    tools: FunctionDeclaration[];
    meta: CallMeta;
  }) {
    if (!this.client) throw new LLMUnavailableError();
    args.meta.governor?.admit(estimateTokens(args.system + JSON.stringify(args.contents)) + 800, args.meta.taskType);
    const t0 = Date.now();
    const { resp, model, fellBackFrom } = await this.callWithFallback(args.tier, (m) =>
      this.client!.models.generateContent({
        model: m,
        contents: args.contents,
        config: {
          systemInstruction: args.system,
          tools: [{ functionDeclarations: args.tools }],
          temperature: 0.1,
          thinkingConfig: this.thinkingConfig(args.tier, m),
        },
      }),
    );
    const usage = this.usageFrom(resp as never, model, args.tier, Date.now() - t0);
    args.meta.governor?.charge(usage);
    recordUsage(usage, fellBackFrom.length ? { ...args.meta, routingReason: `${args.meta.routingReason} · fallback from ${fellBackFrom.join(", ")}` } : args.meta);
    const content: Content = resp.candidates?.[0]?.content ?? { role: "model", parts: [] };
    const functionCalls = (resp.functionCalls ?? []).map((fc) => ({ name: fc.name ?? "", args: fc.args ?? {}, id: fc.id }));
    const text = (content.parts ?? []).map((p) => p.text ?? "").join("").trim();
    return { content, text, functionCalls, usage };
  }

  /** Image generation lives outside the tier chain: its own primary model + fallbacks. */
  async generateImage(args: { prompt: string; aspectRatio: string; meta: CallMeta }): Promise<ImageResult> {
  if (!this.client) throw new LLMUnavailableError();
  const cfg = getConfig();
  const models = [cfg.models.image, ...cfg.imageFallbacks].filter((m, i, a) => m && a.indexOf(m) === i);
  let lastErr: unknown = null;
  for (const model of models) {
    for (let attempt = 0; attempt <= Math.min(2, cfg.maxRetries); attempt++) {
      const t0 = Date.now();
      try {
        const resp = await this.client.models.generateContent({
          model,
          contents: args.prompt,
          config: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: args.aspectRatio } },
        });
        const part = resp.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
        if (!part?.inlineData?.data) throw new LLMCallError(`Gemini returned no image (${model})${resp.candidates?.[0]?.finishReason ? `: ${resp.candidates[0].finishReason}` : ""}`);
        const um = (resp as { usageMetadata?: Record<string, number | undefined> }).usageMetadata ?? {};
        const input = um.promptTokenCount ?? 0;
        const output = um.candidatesTokenCount ?? 0;
        const usage: Usage = {
          model,
          tier: "image",
          input,
          output,
          thinking: um.thoughtsTokenCount ?? 0,
          cached: 0,
          total: um.totalTokenCount ?? input + output,
          latencyMs: Date.now() - t0,
          costUsd: estimateCostUsd(model, { input, output, thinking: um.thoughtsTokenCount ?? 0, cached: 0 }),
        };
        recordUsage(usage, args.meta);
        return { mime: part.inlineData.mimeType ?? "image/png", bytes: new Uint8Array(Buffer.from(part.inlineData.data, "base64")), model, usage };
      } catch (e) {
        lastErr = e;
        const status = errorStatus(e);
        if (status === 404 || status === 400 || e instanceof LLMCallError) break; // try next model
        const retryable = status === 429 || status === 500 || status === 503 || status === 504 || /fetch failed|ECONNRESET|ETIMEDOUT/i.test(String((e as Error)?.message));
        if (!retryable) break;
        await sleep(Math.min(8000, 1000 * 2 ** attempt));
      }
    }
  }
  const msg = String((lastErr as Error)?.message ?? lastErr ?? "unknown error").slice(0, 300);
  recordUsage(
    { model: models[0], tier: "image", input: 0, output: 0, thinking: 0, cached: 0, total: 0, latencyMs: 0, costUsd: 0 },
    args.meta,
    { success: false, error: msg },
  );
  throw lastErr instanceof LLMCallError ? lastErr : new LLMCallError(`Image generation failed: ${msg}`, errorStatus(lastErr));
}
}


export interface ImageResult {
  mime: string;
  bytes: Uint8Array;
  model: string;
  usage: Usage;
}

let provider: LLMProvider | null = null;
let override: LLMProvider | null = null;

export function getLLM(): LLMProvider {
  if (override) return override;
  if (!provider) provider = new GeminiProvider();
  return provider;
}

/** Tests only: inject a provider. */
export function setLLMForTesting(p: LLMProvider | null) {
  override = p;
}
