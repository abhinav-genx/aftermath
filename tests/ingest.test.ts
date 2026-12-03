import { describe, it, expect, beforeEach } from "vitest";
import { freshDb, offlineLLM } from "./helpers";
import { ingestDocument } from "@/lib/ingest/ingest";
import { parseUpload } from "@/lib/ingest/parse";
import { getDb } from "@/lib/db";
import { rowToNode } from "@/lib/graph/store";
import { applyDocumentEdit } from "@/lib/changes/detect";
import { seedNovaPay } from "@/lib/demo/seed";
import { setLLMForTesting, type LLMProvider } from "@/lib/gemini/provider";
import { createRun, executeRun } from "@/lib/agent/orchestrator";

describe("document ingestion", () => {
  beforeEach(() => {
    freshDb();
    setLLMForTesting(null);
  });

  it("parses text/markdown uploads locally and rejects unsupported types", async () => {
    const r = await parseUpload("notes.md", new TextEncoder().encode("# T\r\n\r\nHello\u0007"));
    expect(r.text).toBe("# T\n\nHello");
    await expect(parseUpload("x.exe", new Uint8Array([1]))).rejects.toThrow(/Unsupported/);
  });

  it("indexes sections and (labelled) heuristic values without Gemini", async () => {
    const res = await ingestDocument(
      { workspaceId: "w1", title: "Partner pricing", content: "# Partner pricing\n\n## Terms\n\nResellers pay ₹499/month per seat and earn 15% commission.\n" },
      offlineLLM,
      { workspaceId: "w1", mode: "indexing" },
    );
    expect(res.method).toBe("heuristic");
    expect(res.sections).toBe(2);
    const facts = getDb().all("SELECT * FROM knowledge_nodes WHERE source_document_id = ? AND type = 'value'", res.documentId).map(rowToNode);
    expect(facts.map((f) => f.value!.amount).sort()).toEqual([15, 499]);
    expect(facts.every((f) => f.origin === "heuristic" && f.verification === "candidate")).toBe(true);
  });

  it("uses Gemini extraction output only when quotes are grounded in the text", async () => {
    let extractCalls = 0;
    const llm: LLMProvider = {
      ...offlineLLM,
      available: true,
      async generateJSON({ schema, meta }) {
        if (meta.taskType === "extract") {
          extractCalls++;
          return {
            data: schema.parse({
              sections: [
                {
                  section_ref: "S1",
                  items: [
                    { kind: "fact", label: "Seat price", statement: "Seat costs ₹499/month", key: "partner.seat_price", quote: "Resellers pay ₹499/month per seat", value_kind: "currency", amount: 499, unit: "INR/month", confidence: 0.95 },
                    { kind: "fact", label: "Invented", statement: "x", key: "x", quote: "this text does not exist", value_kind: "none", amount: 0, unit: "", confidence: 0.9 },
                  ],
                },
              ],
            }),
            usage: { model: "t", tier: "flash", input: 10, output: 5, thinking: 0, cached: 0, total: 15, latencyMs: 1, costUsd: 0 },
          };
        }
        return { data: schema.parse({ relationships: [] }), usage: { model: "t", tier: "flash", input: 1, output: 1, thinking: 0, cached: 0, total: 2, latencyMs: 1, costUsd: 0 } };
      },
      async embed(texts) {
        return { vectors: texts.map(() => [0.1, 0.2]), usage: { model: "e", tier: "embedding", input: 1, output: 0, thinking: 0, cached: 0, total: 1, latencyMs: 1, costUsd: 0 } };
      },
    };
    const content = "# Partner pricing\n\n## Terms\n\nResellers pay ₹499/month per seat and earn 15% commission.\n";
    const res = await ingestDocument({ workspaceId: "w2", title: "Partner", content }, llm, { workspaceId: "w2", mode: "indexing" });
    const nodes = getDb().all("SELECT * FROM knowledge_nodes WHERE source_document_id = ? AND type NOT IN ('document','section')", res.documentId).map(rowToNode);
    const seat = nodes.find((n) => n.label === "Seat price")!;
    expect(seat.verification).toBe("verified");
    expect(seat.value!.display).toBe("₹499");
    expect(nodes.find((n) => n.label === "Invented")!.verification).toBe("candidate");
    // identical content re-ingested → extraction served from cache (no new model call)
    await ingestDocument({ workspaceId: "w2", title: "Partner copy", content }, llm, { workspaceId: "w2", mode: "indexing" });
    expect(extractCalls).toBe(1);
  });

  it("finishes without any model call when a change has no downstream impact", async () => {
    seedNovaPay("default");
    const doc = getDb().get<{ id: string; content: string }>("SELECT id, content FROM documents WHERE slug = 'hiring-policy'")!;
    const r = applyDocumentEdit(doc.id, doc.content.replace("24 days", "26 days"), { actor: "t" });
    const runId = createRun("default", r.changeEvents.map((e) => e.id));
    await executeRun(runId, offlineLLM);
    const run = getDb().get<{ status: string; totals_json: string }>("SELECT status, totals_json FROM agent_runs WHERE id = ?", runId)!;
    expect(run.status).toBe("completed");
    expect(JSON.parse(run.totals_json).earlyExit).toMatch(/early exit/);
    expect(getDb().get<{ c: number }>("SELECT COUNT(*) c FROM token_usage WHERE run_id = ?", runId)!.c).toBe(0);
  });
});
