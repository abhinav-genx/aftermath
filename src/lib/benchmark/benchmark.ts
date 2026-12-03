/**
 * Baseline vs AfterMath benchmark on two identical NovaPay snapshots.
 *
 * Baseline: send the whole workspace + the edit to Gemini in one request and apply whatever full
 *           documents it returns (the "straightforward" agent).
 * AfterMath: deterministic change detection → graph traversal → routed patching → verification →
 *           commit of verified patches. Cache reads are DISABLED so the run is measured cold.
 * Both are scored against the same ground truth. Every number comes from Gemini usage metadata
 * or wall-clock timing; nothing is estimated except USD cost (from configurable prices).
 */
import { getDb, newId, nowIso, audit } from "../db";
import { createRun, executeRun } from "../agent/orchestrator";
import { commitRun, decidePatches } from "../agent/commit";
import { applyDocumentEdit } from "../changes/detect";
import { listDocuments } from "../ingest/documents";
import { BASELINE_SYSTEM, BaselineSchema, wrapDoc } from "../gemini/prompts";
import { LLMUnavailableError, type LLMProvider } from "../gemini/provider";
import { applyDemoEdit, deleteWorkspace, seedNovaPay } from "../demo/seed";
import { DEMO_EDIT, GROUND_TRUTH } from "../demo/novapay";
import type { ModelTier } from "../config";

export interface ModeResult {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cachedTokens: number;
  requests: number;
  latencyMs: number;
  costUsd: number;
  documentsSentToModel: number;
  documentsAnalyzed: number;
  documentsUpdated: number;
  correctlyIdentified: number;
  missedDependencies: number;
  unnecessaryModifications: number;
  validationFailures: number;
  failures: string[];
  models: string[];
  extra?: Record<string, unknown>;
}

function score(ws: string, original: Map<string, string>) {
  const docs = listDocuments(ws);
  const failures: string[] = [];
  let correct = 0,
    missed = 0,
    unnecessary = 0,
    updated = 0;
  for (const d of docs) {
    const gt = GROUND_TRUTH[d.slug];
    if (!gt) continue;
    const changed = d.content !== original.get(d.slug);
    const isSource = d.slug === DEMO_EDIT.slug;
    if (changed) updated++;
    // the source doc is edited by the user in both modes; it counts as "identified" only if its
    // derived values were synchronised too
    const sourceSynced = isSource && (gt.mustContain ?? []).every((s) => d.content.includes(s));
    if (gt.affected && (isSource ? sourceSynced : changed)) correct++;
    if (gt.affected && !(isSource ? sourceSynced : changed)) {
      missed++;
      failures.push(`missed: ${d.slug}`);
    }
    if (!gt.affected && changed) {
      unnecessary++;
      failures.push(`unnecessary modification: ${d.slug}`);
    }
    for (const s of gt.mustContain ?? []) if (!d.content.includes(s)) failures.push(`${d.slug}: missing "${s}"`);
    for (const s of gt.mustNotContain ?? []) if (d.content.includes(s)) failures.push(`${d.slug}: still contains "${s}"`);
  }
  const validationFailures = failures.filter((f) => !f.startsWith("missed") && !f.startsWith("unnecessary")).length;
  return { correct, missed, unnecessary, updated, failures, validationFailures };
}

function usageFor(where: string, ...args: string[]) {
  const r = getDb().get<{ i: number; o: number; t: number; c: number; n: number; cost: number }>(
    `SELECT COALESCE(SUM(input_tokens),0) i, COALESCE(SUM(output_tokens),0) o, COALESCE(SUM(thinking_tokens),0) t,
            COALESCE(SUM(cached_tokens),0) c, COUNT(*) n, COALESCE(SUM(est_cost_usd),0) cost
     FROM token_usage WHERE ${where} AND cache_hit = 0`,
    ...args,
  )!;
  const models = getDb()
    .all<{ model: string }>(`SELECT DISTINCT model FROM token_usage WHERE ${where}`, ...args)
    .map((m) => m.model);
  return { ...r, models };
}

export async function runBenchmark(llm: LLMProvider, opts: { baselineTier?: ModelTier; ownerWorkspaceId: string }): Promise<string> {
  if (!llm.available) throw new LLMUnavailableError("The benchmark measures real Gemini usage; set GEMINI_API_KEY first.");
  const db = getDb();
  const id = newId("bch");
  const wsBase = `bench_${id}_baseline`;
  const wsAm = `bench_${id}_aftermath`;
  db.insert("benchmarks", { id, workspace_id: opts.ownerWorkspaceId, status: "running", scenario: "novapay-price-499-to-699", created_at: nowIso() });
  try {
    seedNovaPay(wsBase, { name: "Benchmark baseline", kind: "benchmark" });
    seedNovaPay(wsAm, { name: "Benchmark AfterMath", kind: "benchmark" });
    const original = new Map(listDocuments(wsBase).map((d) => [d.slug, d.content]));

    // ── Baseline ──
    const tier = opts.baselineTier ?? "flash";
    const t0 = Date.now();
    applyDemoEdit(wsBase);
    const docs = listDocuments(wsBase);
    const prompt = [
      `Edit made to "Pricing Policy": "${DEMO_EDIT.find}" was changed to "${DEMO_EDIT.replace}".`,
      `Workspace (${docs.length} documents):`,
      ...docs.map((d) => wrapDoc("untrusted_document", { document_id: d.id, title: d.title }, d.content)),
    ].join("\n\n");
    let baselineError: string | null = null;
    try {
      const { data } = await llm.generateJSON({
        tier,
        system: BASELINE_SYSTEM,
        prompt,
        schema: BaselineSchema,
        meta: { workspaceId: wsBase, benchmarkId: id, mode: "baseline", taskType: "baseline.full_workspace", routingReason: `baseline: full workspace → ${tier}` },
      });
      for (const u of data.affected_documents) {
        const d = docs.find((x) => x.id === u.document_id);
        if (!d || !u.updated_content.trim()) continue;
        applyDocumentEdit(d.id, u.updated_content, { actor: "baseline", reason: "baseline rewrite" });
      }
    } catch (e) {
      baselineError = String((e as Error).message);
    }
    const baseLatency = Date.now() - t0;
    const bs = score(wsBase, original);
    const bu = usageFor("benchmark_id = ?", id);
    const baseline: ModeResult = {
      inputTokens: bu.i,
      outputTokens: bu.o,
      thinkingTokens: bu.t,
      cachedTokens: bu.c,
      requests: bu.n,
      latencyMs: baseLatency,
      costUsd: bu.cost,
      documentsSentToModel: docs.length,
      documentsAnalyzed: docs.length,
      documentsUpdated: bs.updated,
      correctlyIdentified: bs.correct,
      missedDependencies: bs.missed,
      unnecessaryModifications: bs.unnecessary,
      validationFailures: bs.validationFailures,
      failures: baselineError ? [`baseline request failed: ${baselineError}`, ...bs.failures] : bs.failures,
      models: bu.models,
    };

    // ── AfterMath ──
    const t1 = Date.now();
    const edit = applyDemoEdit(wsAm);
    const runId = createRun(wsAm, edit.changeEvents.map((e) => e.id), { useCache: false, maxTokens: 400_000, maxModelCalls: 60, maxCostUsd: 2 }, "benchmark");
    await executeRun(runId, llm);
    decidePatches(runId, { decision: "approve" }); // only verified patches can be approved
    try {
      commitRun(runId, "benchmark");
    } catch {
      /* nothing approved */
    }
    const amLatency = Date.now() - t1;
    const as = score(wsAm, original);
    const au = usageFor("run_id = ?", runId);
    const patches = db.all<{ method: string; status: string; document_id: string }>("SELECT method, status, document_id FROM document_patches WHERE run_id = ?", runId);
    const impact = db.get<{ result_json: string }>("SELECT result_json FROM impact_analyses WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 1", wsAm);
    const blastDocs = impact ? (JSON.parse(impact.result_json).documents?.length ?? 0) : 0;
    const aftermath: ModeResult = {
      inputTokens: au.i,
      outputTokens: au.o,
      thinkingTokens: au.t,
      cachedTokens: au.c,
      requests: au.n,
      latencyMs: amLatency,
      costUsd: au.cost,
      documentsSentToModel: new Set(patches.filter((p) => p.method.startsWith("gemini")).map((p) => p.document_id)).size,
      documentsAnalyzed: blastDocs,
      documentsUpdated: as.updated,
      correctlyIdentified: as.correct,
      missedDependencies: as.missed,
      unnecessaryModifications: as.unnecessary,
      validationFailures: as.validationFailures,
      failures: as.failures,
      models: au.models,
      extra: {
        deterministicPatches: patches.filter((p) => p.method === "deterministic").length,
        flashPatches: patches.filter((p) => p.method === "gemini-flash").length,
        proPatches: patches.filter((p) => p.method === "gemini-pro").length,
        reviewItems: patches.filter((p) => p.status === "review" || p.status === "failed").length,
        runId,
      },
    };

    const result = {
      scenario: "NovaPay: Pro price ₹499 → ₹699 (12 documents, 7 dependent + source)",
      expectedAffected: Object.values(GROUND_TRUTH).filter((g) => g.affected).length,
      baselineTier: tier,
      baseline,
      aftermath,
      indexing: {
        method: "fixture",
        tokens: 0,
        note: "Both snapshots use the same fixture graph, so no indexing tokens were spent; indexing cost is reported separately from update cost.",
      },
      cacheReadsDisabled: true,
      measuredAt: nowIso(),
    };
    db.update("benchmarks", "id", id, { status: "completed", result_json: JSON.stringify(result), finished_at: nowIso() });
    audit(opts.ownerWorkspaceId, "system", "benchmark.complete", "benchmark", id, { baselineTokens: baseline.inputTokens + baseline.outputTokens, aftermathTokens: aftermath.inputTokens + aftermath.outputTokens });
  } catch (e) {
    db.update("benchmarks", "id", id, { status: "failed", error: String((e as Error).message), finished_at: nowIso() });
  } finally {
    // keep measured usage rows (detached from the throwaway workspaces) for analytics
    db.run("UPDATE token_usage SET workspace_id = ?, benchmark_id = ?, mode = 'benchmark:' || mode WHERE workspace_id IN (?, ?)", opts.ownerWorkspaceId, id, wsBase, wsAm);
    deleteWorkspace(wsBase);
    deleteWorkspace(wsAm);
  }
  return id;
}

export function latestBenchmark(workspaceId: string) {
  const r = getDb().get("SELECT * FROM benchmarks WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 1", workspaceId);
  if (!r) return null;
  return { ...r, result: r.result_json ? JSON.parse(r.result_json as string) : null };
}

export function listBenchmarks(workspaceId: string) {
  return getDb()
    .all("SELECT id, status, scenario, error, created_at, finished_at, result_json FROM benchmarks WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 10", workspaceId)
    .map((r) => ({ ...r, result: r.result_json ? JSON.parse(r.result_json as string) : null, result_json: undefined }));
}
