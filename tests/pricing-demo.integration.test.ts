import { describe, it, expect, beforeEach } from "vitest";
import { freshDb, offlineLLM, scriptedLLM } from "./helpers";
import { seedNovaPay, applyDemoEdit } from "@/lib/demo/seed";
import { GROUND_TRUTH } from "@/lib/demo/novapay";
import { createRun, executeRun } from "@/lib/agent/orchestrator";
import { commitRun, decidePatches, listPatches, rollbackRun, editPatch } from "@/lib/agent/commit";
import { getDocumentBySlug, listDocuments } from "@/lib/ingest/documents";
import { getDb, parseJson } from "@/lib/db";
import { setLLMForTesting } from "@/lib/gemini/provider";

const WS = "default";

function docText(slug: string) {
  return getDocumentBySlug(WS, slug)!.content;
}

function checkGroundTruth(original: Map<string, string>) {
  const failures: string[] = [];
  for (const [slug, gt] of Object.entries(GROUND_TRUTH)) {
    const text = docText(slug);
    for (const s of gt.mustContain ?? []) if (!text.includes(s)) failures.push(`${slug} missing ${s}`);
    for (const s of gt.mustNotContain ?? []) if (text.includes(s)) failures.push(`${slug} still contains ${s}`);
    if (!gt.affected && text !== original.get(slug)) failures.push(`${slug} was modified but is unrelated`);
  }
  return failures;
}

describe("NovaPay pricing change — end to end", () => {
  beforeEach(() => {
    freshDb();
    setLLMForTesting(null);
    seedNovaPay(WS);
  });

  it("propagates ₹499 → ₹699 deterministically, flags semantic references, preserves unrelated docs", async () => {
    const original = new Map(listDocuments(WS).map((d) => [d.slug, d.content]));
    const edit = applyDemoEdit(WS);
    expect(edit.changeEvents).toHaveLength(1);
    const ev = edit.changeEvents[0];
    expect(ev.classification).toBe("value_change");
    expect(ev.previous_value).toBe("₹499");
    expect(ev.updated_value).toBe("₹699");
    expect(JSON.parse(ev.affected_fact_ids)).toHaveLength(1);

    const runId = createRun(WS, [ev.id]);
    await executeRun(runId, offlineLLM);
    const run = getDb().get("SELECT * FROM agent_runs WHERE id = ?", runId)!;
    expect(run.status).toBe("awaiting_approval");

    // impact analysis: all 7 dependent docs + source; unrelated docs untouched
    const impact = getDb().get<{ result_json: string }>("SELECT result_json FROM impact_analyses WHERE id = ?", parseJson<{ impactAnalysisId: string }>(run.totals_json, { impactAnalysisId: "" }).impactAnalysisId)!;
    const blast = JSON.parse(impact.result_json);
    const titleOf = (id: string) => listDocuments(WS).find((d) => d.id === id)?.slug;
    const affectedSlugs = blast.documents.map((d: { documentId: string }) => titleOf(d.documentId)).sort();
    expect(affectedSlugs).toEqual(
      ["financial-projections", "investor-pitch", "landing-page", "marketing-campaign", "onboarding-guide", "pricing-policy", "product-faq", "product-spec", "sales-proposal"].sort(),
    );
    const onboarding = blast.documents.find((d: { documentId: string }) => titleOf(d.documentId) === "onboarding-guide");
    expect(onboarding.classification).toBe("possibly_affected");
    expect(blast.unaffectedDocumentIds.map(titleOf).sort()).toEqual(["engineering-architecture", "hiring-policy", "privacy-policy"]);

    // patches: offline → deterministic only; semantic sections flagged for review
    const patches = listPatches(runId);
    const semantic = patches.filter((p) => p.status === "review");
    expect(semantic.length).toBe(3); // landing "under ₹500", campaign positioning, pitch "below ₹500"
    expect(patches.filter((p) => p.method === "deterministic" && p.status === "verified").length).toBeGreaterThanOrEqual(7);
    expect(getDb().get<{ c: number }>("SELECT COUNT(*) c FROM token_usage WHERE run_id = ?", runId)!.c).toBe(0);

    // human fixes the three semantic sections (Gemini would do this when configured)
    for (const p of semantic) {
      const fixed = p.replacement_text
        .replace("for under ₹500 a month", "for ₹699 a month")
        .replace("priced under ₹500 so it fits", "priced at ₹699 a month so it fits")
        .replace("deliberately priced below ₹500 to remove purchase friction", "priced to remove purchase friction");
      const r = editPatch(p.id, fixed);
      expect(r.status).toBe("verified");
    }
    decidePatches(runId, { decision: "approve" });
    const res = commitRun(runId);
    expect(res.committed.length).toBe(8);

    expect(checkGroundTruth(original)).toEqual([]);
    // financial recalculation
    expect(docText("financial-projections")).toContain("Annual subscription revenue: ₹8,388,000");
    expect(docText("sales-proposal")).toContain("Annual contract value: ₹2,09,700");
    expect(docText("investor-pitch")).toContain("₹83.88 lakh");

    // re-running the same task: everything is already synchronized → early exit, zero model calls
    const rerun = createRun(WS, [ev.id], {}, "replay");
    await executeRun(rerun, offlineLLM);
    const rr = getDb().get("SELECT * FROM agent_runs WHERE id = ?", rerun)!;
    expect(rr.status).toBe("completed");
    expect(JSON.parse(rr.totals_json as string).earlyExit).toMatch(/already synchronized|No downstream/);

    // rollback to the previous consistent state (including the source edit)
    rollbackRun(runId, { includeSource: true });
    for (const [slug, text] of original) expect(docText(slug)).toBe(text);
  });

  it("routes semantic references through the model, validates, and caches", async () => {
    const llm = scriptedLLM({
      patch: (prompt) => {
        if (prompt.includes("under ₹500 a month")) return { edits: [{ find: "for under ₹500 a month", replace: "for ₹699 a month", reason: "price claim", confidence: 0.92 }], needs_human_review: false, notes: "" };
        if (prompt.includes("priced under ₹500")) return { edits: [{ find: "priced under ₹500 so it fits", replace: "priced at ₹699 a month so it fits", reason: "positioning", confidence: 0.9 }], needs_human_review: false, notes: "" };
        if (prompt.includes("below ₹500")) return { edits: [{ find: ", deliberately priced below ₹500 to remove purchase friction", replace: ", priced to remove purchase friction", reason: "rationale", confidence: 0.9 }], needs_human_review: false, notes: "" };
        return { edits: [], needs_human_review: true, notes: "?" };
      },
      tool: () => ({ text: "no decision" }),
    });
    const original = new Map(listDocuments(WS).map((d) => [d.slug, d.content]));
    const ev = applyDemoEdit(WS).changeEvents[0];
    const runId = createRun(WS, [ev.id]);
    await executeRun(runId, llm);
    const patches = listPatches(runId);
    expect(patches.every((p) => p.status === "verified")).toBe(true);
    expect(patches.filter((p) => p.method === "gemini-flash").length).toBe(3);
    expect(llm.calls.filter((c) => c.task === "patch").length).toBe(3);
    decidePatches(runId, { decision: "approve", safeOnly: true });
    commitRun(runId);
    expect(checkGroundTruth(original)).toEqual([]);

    // roll back everything, re-apply the identical edit: model patches come from the cache
    rollbackRun(runId, { includeSource: true });
    const before = llm.calls.filter((c) => c.task === "patch").length;
    const ev2 = applyDemoEdit(WS).changeEvents[0];
    const run2 = createRun(WS, [ev2.id]);
    await executeRun(run2, llm);
    expect(llm.calls.filter((c) => c.task === "patch").length).toBe(before); // 0 new patch calls
    const totals = JSON.parse(getDb().get<{ totals_json: string }>("SELECT totals_json FROM agent_runs WHERE id = ?", run2)!.totals_json);
    expect(totals.cacheHits).toBeGreaterThanOrEqual(3);
  });

  it("escalates to Pro when the Flash patch fails verification", async () => {
    const llm = scriptedLLM({
      patch: (prompt, tier) => {
        const find = prompt.includes("under ₹500 a month") ? "for under ₹500 a month" : prompt.includes("priced under ₹500") ? "priced under ₹500 so it fits" : ", deliberately priced below ₹500 to remove purchase friction";
        // Flash invents an unsupported number; Pro restates the authoritative one
        const replace = tier === "flash" ? find.replace(/₹500/, "₹750") : find.includes("below") ? ", priced to remove purchase friction" : find.replace(/under ₹500/, "₹699");
        return { edits: [{ find, replace, reason: "update", confidence: 0.9 }], needs_human_review: false, notes: "" };
      },
    });
    const ev = applyDemoEdit(WS).changeEvents[0];
    const runId = createRun(WS, [ev.id]);
    await executeRun(runId, llm);
    const pro = listPatches(runId).filter((p) => p.method === "gemini-pro");
    expect(pro.length).toBeGreaterThanOrEqual(2);
    expect(pro.every((p) => p.status === "verified")).toBe(true);
    const totals = JSON.parse(getDb().get<{ totals_json: string }>("SELECT totals_json FROM agent_runs WHERE id = ?", runId)!.totals_json);
    expect(totals.proEscalations).toBeGreaterThanOrEqual(2);
  });
  it("supports partial commits: safe patches first, human-fixed semantic patches later, one rollback", async () => {
    const original = new Map(listDocuments(WS).map((d) => [d.slug, d.content]));
    const ev = applyDemoEdit(WS).changeEvents[0];
    const runId = createRun(WS, [ev.id]);
    await executeRun(runId, offlineLLM);
    decidePatches(runId, { decision: "approve", safeOnly: true });
    commitRun(runId);
    const status = () => getDb().get<{ status: string }>("SELECT status FROM agent_runs WHERE id = ?", runId)!.status;
    expect(status()).toBe("partially_committed");
    // the semantic patches were rebased onto the new versions and can now be fixed by a human
    for (const p of listPatches(runId).filter((x) => x.status === "review")) {
      const fixed = p.replacement_text
        .replace("for under ₹500 a month", "for ₹699 a month")
        .replace("priced under ₹500 so it fits", "priced at ₹699 a month so it fits")
        .replace(", deliberately priced below ₹500 to remove purchase friction", ", priced to remove purchase friction");
      expect(editPatch(p.id, fixed).status).toBe("verified");
    }
    decidePatches(runId, { decision: "approve" });
    commitRun(runId);
    expect(status()).toBe("committed");
    expect(checkGroundTruth(original)).toEqual([]);
    rollbackRun(runId, { includeSource: true });
    for (const [slug, text] of original) expect(docText(slug)).toBe(text);
  });
});
