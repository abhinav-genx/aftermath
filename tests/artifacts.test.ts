import { describe, it, expect, beforeEach } from "vitest";
import { freshDb, scriptedLLM } from "./helpers";
import { getDb } from "@/lib/db";
import { seedNovaPay, applyDemoEdit } from "@/lib/demo/seed";
import { createArtifact, generateArtifact, getArtifact } from "@/lib/artifacts/generate";
import { createRun, executeRun } from "@/lib/agent/orchestrator";
import { commitRun, decidePatches, listPatches } from "@/lib/agent/commit";
import { getDocument, getDocumentBySlug } from "@/lib/ingest/documents";
import { setLLMForTesting } from "@/lib/gemini/provider";

const WS = "default";

/** Find a fact id in the generation prompt by its label. */
function idOf(prompt: string, label: string) {
  const esc = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`- (\\S+) \\| [^|]+\\| ${esc} =`).exec(prompt);
  if (!m) throw new Error(`fact ${label} not in prompt`);
  return m[1];
}

function llm() {
  const generateCalls: string[] = [];
  const patchCalls: string[] = [];
  const l = scriptedLLM({
    generate: (prompt) => {
      generateCalls.push(prompt);
      const price = idOf(prompt, "Pro monthly price");
      const annual = idOf(prompt, "Annual subscription revenue");
      const subs = idOf(prompt, "Paying subscribers (Y1)");
      const mrr = idOf(prompt, "Monthly recurring revenue");
      return {
        title: "Investor brief",
        blocks: [
          { markdown: "## Pricing and revenue", sources: [] },
          { markdown: `NovaPay Pro costs {{f:${price}}} per business account.`, sources: [price] },
          { markdown: `Annual subscription revenue is projected at {{f:${annual}}} from {{f:${subs}}} paying subscribers.`, sources: [annual, subs] },
          { markdown: "This price point keeps NovaPay an accessible choice for small shops.", sources: [price] },
          { markdown: "Monthly recurring revenue stands at ₹4,99,000.", sources: [mrr] }, // raw number → auto-bound
          { markdown: "Unknown {{f:fct_doesnotexist}} reference.", sources: ["fct_doesnotexist"] },
        ],
      };
    },
    patch: (prompt) => {
      patchCalls.push(prompt);
      if (prompt.includes("accessible choice")) return { edits: [], needs_human_review: false, no_change_needed: true, notes: "still true" };
      return { edits: [], needs_human_review: true, notes: "not scripted" };
    },
    tool: () => ({ text: "no decision" }),
  });
  return { l, generateCalls, patchCalls };
}

async function makeReport(policy: "review" | "auto" | "freeze") {
  const { l, generateCalls, patchCalls } = llm();
  const sources = ["pricing-policy", "financial-projections"].map((s) => getDocumentBySlug(WS, s)!.id);
  const id = createArtifact({ workspaceId: WS, title: "Investor brief", instructions: "Summarise pricing and revenue for investors.", sourceDocumentIds: sources, folderId: null, tier: "flash", policy, createdBy: "test" });
  await generateArtifact(id, l);
  const a = getArtifact(id)!;
  return { a, doc: getDocument(a.document_id!)!, l, generateCalls, patchCalls };
}

describe("AI-generated reports that stay in sync", () => {
  beforeEach(() => {
    freshDb();
    setLLMForTesting(null);
    seedNovaPay(WS);
  });

  it("generates a report with bound values, provenance and repaired output", async () => {
    const { a, doc } = await makeReport("review");
    expect(a.error ?? "").toBe("");
    expect(a.status).toBe("ready");
    expect(doc.origin).toBe("generated");
    expect(doc.content).toContain("NovaPay Pro costs ₹499 per business account.");
    expect(doc.content).toContain("₹5,988,000 from 1,000 paying subscribers");
    expect(doc.content).toContain("₹4,99,000");
    expect(doc.content).not.toContain("{{f:"); // unknown placeholder removed
    const recipe = JSON.parse(getDb().get<{ recipe_json: string }>("SELECT recipe_json FROM artifacts WHERE id = ?", a.id)!.recipe_json);
    expect(recipe.warnings.join(" ")).toMatch(/Auto-bound "₹4,99,000"/);
    const bound = getDb().all("SELECT * FROM knowledge_nodes WHERE source_document_id = ? AND origin = 'generated' AND type = 'value'", doc.id);
    expect(bound.length).toBe(4); // price, annual revenue, subscribers, MRR
    const paragraphs = getDb().all("SELECT * FROM knowledge_nodes WHERE source_document_id = ? AND type = 'artifact'", doc.id);
    expect(paragraphs.length).toBe(1); // only the prose that depends on a fact without restating it
    expect(getDb().get("SELECT 1 FROM knowledge_edges WHERE from_id = ? AND type = 'GENERATED_BY'", doc.id)).toBeDefined();
  });

  it("updates bound numbers deterministically and asks Gemini only about dependent prose", async () => {
    const { a, doc, l, patchCalls } = await makeReport("review");
    const ev = applyDemoEdit(WS).changeEvents[0];
    const runId = createRun(WS, [ev.id]);
    await executeRun(runId, l);
    const reportPatches = listPatches(runId).filter((p) => p.document_id === doc.id);
    expect(reportPatches).toHaveLength(1);
    expect(reportPatches[0].method).toBe("deterministic");
    expect(reportPatches[0].status).toBe("verified");
    // Gemini was consulted once for the report: about the prose paragraph, which it kept
    expect(patchCalls.filter((p) => p.includes("accessible choice"))).toHaveLength(1);

    decidePatches(runId, { patchIds: reportPatches.map((p) => p.id), decision: "approve" });
    commitRun(runId);
    const updated = getDocument(doc.id)!.content;
    expect(updated).toContain("NovaPay Pro costs ₹699 per business account.");
    expect(updated).toContain("₹8,388,000 from 1,000 paying subscribers");
    expect(updated).toContain("₹6,99,000");
    expect(updated).toContain("accessible choice for small shops"); // untouched prose
    expect(getArtifact(a.id)!.last_synced_at).toBeTruthy();

    // re-running the same change: the report is already in sync → no new Gemini patch calls for it
    const before = patchCalls.length;
    const rerun = createRun(WS, [ev.id], {}, "replay");
    await executeRun(rerun, l);
    expect(listPatches(rerun).filter((p) => p.document_id === doc.id)).toHaveLength(0);
    expect(patchCalls.filter((p) => p.includes("accessible choice")).length).toBe(patchCalls.slice(0, before).filter((p) => p.includes("accessible choice")).length);
  });

  it("freeze policy: the report is never edited, only marked outdated", async () => {
    const { a, doc, l } = await makeReport("freeze");
    const ev = applyDemoEdit(WS).changeEvents[0];
    const runId = createRun(WS, [ev.id]);
    await executeRun(runId, l);
    expect(listPatches(runId).filter((p) => p.document_id === doc.id)).toHaveLength(0);
    expect(getArtifact(a.id)!.status).toBe("outdated");
    expect(getDocument(doc.id)!.content).toContain("₹499");
  });

  it("auto policy: safe report updates are committed without waiting for approval", async () => {
    const { doc, l } = await makeReport("auto");
    const ev = applyDemoEdit(WS).changeEvents[0];
    const runId = createRun(WS, [ev.id]);
    await executeRun(runId, l);
    const reportPatch = listPatches(runId).find((p) => p.document_id === doc.id)!;
    expect(reportPatch.status).toBe("applied");
    expect(getDocument(doc.id)!.content).toContain("₹699");
    // the other NovaPay documents still wait for human approval
    expect(listPatches(runId).some((p) => p.document_id !== doc.id && p.status === "verified")).toBe(true);
    expect(getDb().get<{ status: string }>("SELECT status FROM agent_runs WHERE id = ?", runId)!.status).toBe("partially_committed");
  });
});
