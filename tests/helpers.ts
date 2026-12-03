import { Database, setDbForTesting } from "@/lib/db";
import { setLLMForTesting, type LLMProvider } from "@/lib/gemini/provider";

/** Fresh in-memory database for each test. */
export function freshDb() {
  const db = new Database(":memory:");
  setDbForTesting(db);
  return db;
}

/** Provider that reports Gemini as unavailable (deterministic engine only). */
export const offlineLLM: LLMProvider = {
  available: false,
  name: "none",
  modelFor: (t) => (t === "flash" ? "test-flash" : "test-pro"),
  generateJSON: async () => {
    throw new Error("offline");
  },
  embed: async () => {
    throw new Error("offline");
  },
  generateWithTools: async () => {
    throw new Error("offline");
  },
};

/**
 * Scripted stand-in for Gemini used ONLY in tests to exercise the model-routed code paths
 * (structured output handling, validation, escalation, caching). It is never used by the app.
 */
export function scriptedLLM(handlers: {
  patch?: (prompt: string, tier: string) => unknown;
  generate?: (prompt: string) => unknown;
  deck?: (prompt: string) => unknown;
  chartImage?: (prompt: string) => unknown;
  aiImage?: (prompt: string) => unknown;
  /** image-model stand-in: returns the bytes of a (tiny) image */
  image?: (prompt: string) => Uint8Array;
  verify?: (prompt: string) => unknown;
  tool?: (contents: unknown[]) => { text?: string; calls?: { name: string; args: unknown }[] };
}) {
  const calls: { task: string; tier: string }[] = [];
  const usage = (model: string) => ({ model, tier: "flash" as const, input: 100, output: 20, thinking: 0, cached: 0, total: 120, latencyMs: 1, costUsd: 0 });
  const p: LLMProvider & { calls: typeof calls } = {
    calls,
    available: true,
    name: "scripted",
    modelFor: (t) => (t === "flash" ? "test-flash" : "test-pro"),
    async generateJSON({ prompt, schema, meta, tier }) {
      calls.push({ task: meta.taskType, tier });
      meta.governor?.admit(100, meta.taskType);
      let out: unknown;
      if (meta.taskType === "patch") out = handlers.patch?.(prompt, tier) ?? { edits: [], needs_human_review: true, notes: "no script" };
      else if (meta.taskType === "verify") out = handlers.verify?.(prompt) ?? { consistent: true, issues: [], confidence: 0.95 };
      else if (meta.taskType === "classify") out = { meaningful: true, classification: "wording", summary: "x", confidence: 0.9 };
      else if (meta.taskType === "extract") out = { sections: [] };
      else if (meta.taskType === "relate") out = { relationships: [] };
      else if (meta.taskType === "generate.report") out = handlers.generate?.(prompt) ?? { title: "x", blocks: [] };
      else if (meta.taskType === "generate.deck") out = handlers.deck?.(prompt) ?? { title: "x", subtitle: "", slides: [] };
      else if (meta.taskType === "generate.chart_image") out = handlers.chartImage?.(prompt);
      else if (meta.taskType === "generate.ai_image") out = handlers.aiImage?.(prompt);
      else throw new Error("unscripted task " + meta.taskType);
      meta.governor?.charge({ input: 100, output: 20, thinking: 0, cached: 0, costUsd: 0 });
      return { data: schema.parse(out), usage: usage(tier === "flash" ? "test-flash" : "test-pro") };
    },
    async generateImage({ prompt, meta }) {
      calls.push({ task: meta.taskType, tier: "image" });
      if (!handlers.image) throw new Error("unscripted image");
      return { mime: "image/png", bytes: handlers.image(prompt), model: "test-image", usage: { ...usage("test-image"), tier: "image" as const } };
    },
    async embed(texts) {
      return { vectors: texts.map(() => [1, 0, 0]), usage: usage("test-embed") };
    },
    async generateWithTools({ contents, meta }) {
      calls.push({ task: meta.taskType, tier: "flash" });
      const r = handlers.tool?.(contents) ?? { text: "done" };
      return {
        content: { role: "model", parts: (r.calls ?? []).map((c) => ({ functionCall: { name: c.name, args: c.args as Record<string, unknown> } })) },
        text: r.text ?? "",
        functionCalls: (r.calls ?? []).map((c) => ({ name: c.name, args: c.args })),
        usage: usage("test-flash"),
      };
    },
  };
  setLLMForTesting(p);
  return p;
}
