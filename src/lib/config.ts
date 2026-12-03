/**
 * Central runtime configuration. Everything model-related is overridable via env vars
 * so model IDs and prices can be updated without code changes.
 *
 * Default model IDs were checked against the Gemini API models page (Dec 2026):
 *   - gemini-3.8-flash         (stable Flash)
 *   - gemini-4-carbon          (most capable reasoning model; paid tier only)
 *   - gemini-3.1-pro-preview   (Pro preview; not available to every key)
 *   - gemini-embedding-001     (text embeddings, supports outputDimensionality)
 */

export type ModelTier = "flash" | "pro";

export interface ModelPrice {
  /** USD per 1M input tokens */
  input: number;
  /** USD per 1M output tokens (incl. thinking tokens) */
  output: number;
  /** USD per 1M cached input tokens */
  cached: number;
}

/**
 * Default price table (USD per 1M tokens, paid tier, standard). These are *estimates* used
 * for cost projections only — never actual billing. Override with GEMINI_PRICING_JSON.
 */
const DEFAULT_PRICING: Record<string, ModelPrice> = {
  "gemini-3.8-flash": { input: 0.75, output: 3.75, cached: 0.075 },
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5, cached: 0.03 },
  "gemini-3.1-pro-preview": { input: 2.0, output: 12.0, cached: 0.2 },
  "gemini-4-carbon": { input: 4.0, output: 20.0, cached: 0.2 },
  "gemini-embedding-001": { input: 0.15, output: 0, cached: 0 },
  "gemini-embedding-2": { input: 0.2, output: 0, cached: 0 },
};

function list(v: string): string[] {
  return v.split(",").map((x) => x.trim()).filter(Boolean);
}

function num(v: string | undefined, fallback: number): number {
  const n = v === undefined ? NaN : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function getConfig() {
  let pricing = { ...DEFAULT_PRICING };
  if (process.env.GEMINI_PRICING_JSON) {
    try {
      pricing = { ...pricing, ...JSON.parse(process.env.GEMINI_PRICING_JSON) };
    } catch {
      // ignore malformed override; defaults stay in place
    }
  }
  return {
    geminiApiKey: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "",
    models: {
      flash: process.env.GEMINI_FLASH_MODEL || "gemini-3.8-flash",
      pro: process.env.GEMINI_PRO_MODEL || "gemini-4-carbon",
      embedding: process.env.GEMINI_EMBEDDING_MODEL || "gemini-embedding-001",
      /** Native image generation (AI image backgrounds). */
      image: process.env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image",
    },
    imageFallbacks: list(process.env.GEMINI_IMAGE_FALLBACKS ?? "gemini-3-pro-image"),
    /** Tried in order when the primary model is overloaded (503), out of quota (429) or unavailable (404). */
    fallbacks: {
      flash: list(process.env.GEMINI_FLASH_FALLBACKS ?? "gemini-3.7-flash,gemini-3.5-flash-lite"),
      pro: list(process.env.GEMINI_PRO_FALLBACKS ?? "gemini-4-hydrogen,gemini-3.8-flash"),
    } as Record<ModelTier, string[]>,
    embeddingDims: num(process.env.GEMINI_EMBEDDING_DIMS, 768),
    /** Thinking level for Flash calls: minimal | low | medium | high | "" (model default) */
    flashThinking: (process.env.GEMINI_FLASH_THINKING ?? "low").toLowerCase(),
    proThinking: (process.env.GEMINI_PRO_THINKING ?? "").toLowerCase(),
    pricing,
    dbPath: process.env.AFTERMATH_DB_PATH || "data/aftermath.db",
    maxUploadBytes: num(process.env.AFTERMATH_MAX_UPLOAD_BYTES, 10 * 1024 * 1024),
    concurrency: Math.max(1, num(process.env.AFTERMATH_CONCURRENCY, 3)),
    maxRetries: Math.max(0, num(process.env.AFTERMATH_MAX_RETRIES, 3)),
    requestTimeoutMs: Math.max(5_000, num(process.env.GEMINI_REQUEST_TIMEOUT_MS, 60_000)),
  };
}

export function priceFor(model: string): ModelPrice | null {
  return getConfig().pricing[model] ?? null;
}

/** Estimated cost in USD from measured token counts. Thinking tokens are billed as output. */
export function estimateCostUsd(
  model: string,
  u: { input: number; output: number; thinking: number; cached: number },
): number {
  const p = priceFor(model);
  if (!p) return 0;
  const uncachedInput = Math.max(0, u.input - u.cached);
  return (
    (uncachedInput * p.input + u.cached * p.cached + (u.output + u.thinking) * p.output) / 1_000_000
  );
}

export const PROMPT_VERSIONS = {
  extract: "extract.v3",
  relate: "relate.v3",
  patch: "patch.v6",
  verify: "verify.v3",
  classify: "classify.v1",
  baseline: "baseline.v2",
  resolve: "resolve.v2",
  report: "report.v1",
  deck: "deck.v2",
  image: "image.v1",
} as const;
