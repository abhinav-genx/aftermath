"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Database, FlaskConical, Gauge, Layers, Route, Zap } from "lucide-react";
import { api, ApiError, useApi } from "@/lib/client";
import { cn, fmtMs, fmtNum, fmtUsd, STATUS_META, timeAgo } from "@/lib/utils";
import { Badge, Button, Card, CardHeader, Empty, ErrorNote, PageHeader, Spinner, Stat, Tabs } from "@/components/ui";
import { CategoryBars, ComparisonBars, SeriesLegend } from "@/components/charts/Charts";

interface ModeResult {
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
interface BenchmarkResult {
  scenario: string;
  expectedAffected: number;
  baselineTier: string;
  baseline: ModeResult;
  aftermath: ModeResult;
  indexing: { method: string; tokens: number; note: string };
  cacheReadsDisabled: boolean;
  measuredAt: string;
}
interface BenchmarkRow {
  id: string;
  status: string;
  scenario: string;
  error: string | null;
  created_at: string;
  finished_at: string | null;
  result: BenchmarkResult | null;
}
interface RunRow {
  id: string;
  status: string;
  mode: string;
  created_at: string;
  totals: {
    tokens?: number;
    modelCalls?: number;
    costUsd?: number;
    durationMs?: number;
    cacheHits?: number;
    deterministicPatches?: number;
    modelPatches?: number;
    proEscalations?: number;
    earlyExit?: string;
    affectedPct?: number;
  };
}
interface Analytics {
  totals: { input: number; output: number; thinking: number; cached: number; cost: number; calls: number };
  byMode: { mode: string; calls: number; input: number; output: number; thinking: number; cached: number; cost: number; avg_latency: number; failures: number }[];
  byModel: { model: string; tier: string; calls: number; tokens: number; cost: number }[];
  byTask: { task_type: string; calls: number; tokens: number; avg_latency: number }[];
  routing: { method: string; n: number }[];
  routingReasons: { reason: string; model: string; n: number }[];
  runs: RunRow[];
  cache: {
    entries: number;
    valid: number;
    invalid: number;
    hits: number;
    tokens_saved: number;
    hitRate: number | null;
    providerCachedTokens: number;
    byTask: { task_type: string; entries: number; hits: number; valid: number }[];
  };
  benchmark: BenchmarkRow | null;
  pricing: Record<string, { input: number; output: number; cached: number }>;
  models: { flash: string; pro: string; embedding: string };
}

const OPTIMIZATIONS: { icon: React.ReactNode; title: string; body: string }[] = [
  { icon: <Layers className="h-4 w-4" />, title: "Incremental processing", body: "Sections are content-hashed; unchanged sections keep their node ids, facts and embeddings. Only changed sections are re-extracted or re-embedded." },
  { icon: <Route className="h-4 w-4" />, title: "Dependency-aware retrieval", body: "A change is traced through the reverse-adjacency index (BFS). Gemini only ever sees the one affected section plus the changed facts — never the workspace." },
  { icon: <Database className="h-4 w-4" />, title: "Content-addressable cache", body: "Keys hash task type, input content, dependency versions, model id, prompt version and settings. A hit is served only if every dependency hash still matches." },
  { icon: <Zap className="h-4 w-4" />, title: "Adaptive model routing", body: "No model for literal values (deterministic replacement + formula recalculation); Gemini Flash for semantic references; escalation to Gemini Pro only after a verification failure." },
  { icon: <Gauge className="h-4 w-4" />, title: "Delta patches", body: "Patches are minimal find/replace edits on a single section, validated to leave unrelated content untouched — documents are never regenerated." },
  { icon: <Layers className="h-4 w-4" />, title: "Controlled parallelism", body: "Independent sections in the same topological level patch concurrently under a configurable concurrency limit; dependent levels wait." },
  { icon: <Layers className="h-4 w-4" />, title: "Batched AI operations", body: "Extraction packs several sections into one bounded structured-output request; relationship discovery is one call per ingested document." },
  { icon: <Gauge className="h-4 w-4" />, title: "Budget-aware execution", body: "The Governor admits every model call against token, call, cost, duration and iteration budgets and pauses the run safely when one is exhausted." },
  { icon: <CheckCircle2 className="h-4 w-4" />, title: "Intelligent early exit", body: "No dependents, or everything already synchronised against the current source → the run finishes with zero model calls." },
  { icon: <Database className="h-4 w-4" />, title: "Provider caching (tracked, not relied on)", body: "Explicit Gemini context caching is not used: each call's context is a single section, below the minimum cacheable size. Implicit provider cache hits are recorded from usage metadata as reported, separately from AfterMath's own cache." },
];

function costLabel() {
  return <span title="Computed from measured tokens × the configurable price table. Not actual billing.">est.</span>;
}

export default function OptimizationPage() {
  const { data, error, loading, reload } = useApi<Analytics>("/api/analytics");
  const { data: benches, reload: reloadBenches } = useApi<{ benchmarks: BenchmarkRow[] }>("/api/benchmark");
  const [tier, setTier] = useState<"flash" | "pro">("flash");
  const [starting, setStarting] = useState(false);
  const [benchError, setBenchError] = useState<{ msg: string; gemini: boolean } | null>(null);

  const running = benches?.benchmarks.some((b) => b.status === "running") ?? false;
  useEffect(() => {
    if (!running) return;
    const iv = setInterval(() => {
      void reloadBenches();
    }, 2000);
    return () => clearInterval(iv);
  }, [running, reloadBenches]);
  // refresh analytics once a benchmark finishes
  const [wasRunning, setWasRunning] = useState(false);
  useEffect(() => {
    if (wasRunning && !running) void reload();
    setWasRunning(running);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);

  const start = async () => {
    setStarting(true);
    setBenchError(null);
    try {
      const r = await api<{ started: boolean; reason?: string }>("/api/benchmark", { body: { baselineTier: tier } });
      if (!r.started) setBenchError({ msg: r.reason ?? "not started", gemini: false });
      await reloadBenches();
    } catch (e) {
      const gem = e instanceof ApiError && !!(e.data as { geminiUnavailable?: boolean })?.geminiUnavailable;
      setBenchError({ msg: (e as Error).message, gemini: gem });
    } finally {
      setStarting(false);
    }
  };

  const latest = benches?.benchmarks.find((b) => b.status === "completed") ?? (data?.benchmark?.status === "completed" ? data.benchmark : null);
  const lastFailed = benches?.benchmarks[0]?.status === "failed" ? benches.benchmarks[0] : null;
  const res = latest?.result ?? null;

  const routingOrder = ["deterministic", "gemini-flash", "gemini-pro", "human"];
  const routing = routingOrder.map((m) => ({ name: m, value: data?.routing.find((r) => r.method === m)?.n ?? 0 }));
  const routingTotal = routing.reduce((n, r) => n + r.value, 0);

  return (
    <div>
      <PageHeader
        title="Optimization"
        description="Measured, not claimed: token counts come from Gemini usage metadata, latency from wall-clock timing, and cost is estimated from a configurable price table (not billing). Missing measurements show N/A."
        actions={
          <Button variant="ghost" size="sm" onClick={() => void reload()} loading={loading}>
            Refresh
          </Button>
        }
      />
      <ErrorNote>{error}</ErrorNote>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Model calls" value={fmtNum(data?.totals.calls)} hint="all Gemini requests in this workspace" />
        <Stat label="Tokens (in / out)" value={data ? `${fmtNum(data.totals.input)} / ${fmtNum(data.totals.output + data.totals.thinking)}` : "—"} hint="output includes thinking tokens" />
        <Stat label="Est. cost" value={fmtUsd(data?.totals.cost)} hint="estimated (configurable price table), not billing" />
        <Stat
          label="App cache hit rate"
          value={data?.cache.hitRate === null || data?.cache.hitRate === undefined ? "N/A" : `${(data.cache.hitRate * 100).toFixed(0)}%`}
          hint={data?.cache.hitRate === null ? "no cacheable model tasks yet" : `${fmtNum(data?.cache.hits)} hits · ${fmtNum(data?.cache.tokens_saved)} tokens saved`}
          tone="violet"
        />
      </div>

      {/* ───────── Benchmark ───────── */}
      <Card className="mt-5">
        <CardHeader
          icon={<FlaskConical className="h-4 w-4" />}
          title="Baseline vs AfterMath benchmark"
          description="Two identical NovaPay snapshots, the same ₹499 → ₹699 edit. Baseline sends the whole workspace to Gemini and applies the documents it returns; AfterMath runs its graph pipeline cold (cache reads disabled). Both are scored against the same ground truth."
          actions={
            <>
              <Tabs value={tier} onChange={setTier} items={[{ value: "flash", label: "Baseline: Flash" }, { value: "pro", label: "Baseline: Pro" }]} />
              <Button variant="primary" onClick={() => void start()} loading={starting || running} disabled={running}>
                {running ? "Benchmark running…" : "Run benchmark"}
              </Button>
            </>
          }
        />
        <div className="p-4">
          {benchError && (
            <div className={cn("mb-4 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs", benchError.gemini ? "border-amber/30 bg-amber/10 text-amber" : "border-red/30 bg-red/10 text-red")}>
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div>
                {benchError.gemini ? (
                  <>
                    <b>Gemini is not configured.</b> The benchmark only reports real measurements, so it needs a key: set <span className="mono">GEMINI_API_KEY</span> in <span className="mono">.env.local</span> and restart the server.
                  </>
                ) : (
                  benchError.msg
                )}
              </div>
            </div>
          )}
          {running && (
            <div className="mb-4 flex items-center gap-2 text-xs text-cyan">
              <Spinner className="h-3.5 w-3.5 text-cyan" /> Running both modes against fresh snapshots — this makes real Gemini calls and can take a minute.
            </div>
          )}
          {lastFailed && !running && (
            <div className="mb-4">
              <ErrorNote>Last benchmark failed: {lastFailed.error}</ErrorNote>
            </div>
          )}
          {!res ? (
            <Empty icon={<FlaskConical className="h-6 w-6" />} title="No benchmark measured yet">
              Run the benchmark to compare measured tokens, requests, latency, estimated cost and update accuracy. Nothing is shown until real measurements exist.
            </Empty>
          ) : (
            <BenchmarkView r={res} measuredAt={latest!.finished_at ?? res.measuredAt} />
          )}
        </div>
      </Card>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        {/* ───────── Routing ───────── */}
        <Card>
          <CardHeader icon={<Route className="h-4 w-4" />} title="Model routing" description="Patches by execution method across all runs in this workspace." />
          <div className="p-4">
            {routingTotal === 0 ? (
              <Empty title="No patches yet">Run the live demo or an agent run to populate routing data.</Empty>
            ) : (
              <>
                <CategoryBars data={routing} format={(n) => fmtNum(n)} height={170} />
                <div className="mt-2 text-[11px] text-faint">
                  {routingTotal ? `${((routing[0].value / routingTotal) * 100).toFixed(0)}% of patches needed no model call.` : null}
                </div>
              </>
            )}
            {data && data.routingReasons.length > 0 && (
              <div className="mt-4">
                <div className="text-[10px] uppercase tracking-wider text-faint">Why each model was selected</div>
                <div className="mt-2 divide-y divide-line rounded-lg border border-line">
                  {data.routingReasons.map((r, i) => (
                    <div key={i} className="flex items-center justify-between gap-3 px-3 py-1.5 text-[11.5px]">
                      <span className="min-w-0 truncate text-muted" title={r.reason}>
                        {r.reason ?? "—"}
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        <span className="mono text-[10px] text-faint">{r.model}</span>
                        <span className="mono text-text">{r.n}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Card>

        {/* ───────── Cache ───────── */}
        <Card>
          <CardHeader icon={<Database className="h-4 w-4" />} title="Caching" description="AfterMath's validated execution cache is tracked separately from Gemini provider-side cached tokens." />
          <div className="grid grid-cols-2 gap-3 p-4">
            <div className="rounded-lg border border-line bg-panel-2 p-3">
              <div className="text-[10px] font-medium uppercase tracking-wider text-violet">Application cache</div>
              <dl className="mt-2 space-y-1.5 text-[12px]">
                <Row k="Entries" v={fmtNum(data?.cache.entries)} />
                <Row k="Valid / invalidated" v={data ? `${fmtNum(data.cache.valid)} / ${fmtNum(data.cache.invalid)}` : "—"} />
                <Row k="Hits" v={fmtNum(data?.cache.hits)} />
                <Row k="Tokens saved" v={fmtNum(data?.cache.tokens_saved)} />
                <Row k="Hit rate" v={data?.cache.hitRate === null || data?.cache.hitRate === undefined ? "N/A" : `${(data.cache.hitRate * 100).toFixed(1)}%`} />
              </dl>
            </div>
            <div className="rounded-lg border border-line bg-panel-2 p-3">
              <div className="text-[10px] font-medium uppercase tracking-wider text-cyan">Gemini provider cache</div>
              <dl className="mt-2 space-y-1.5 text-[12px]">
                <Row k="Cached input tokens" v={fmtNum(data?.cache.providerCachedTokens)} />
                <Row k="Source" v="usageMetadata.cachedContentTokenCount" mono />
              </dl>
              <p className="mt-2 text-[10.5px] leading-snug text-faint">Implicit caching only — reported by Gemini, never relied on for correctness.</p>
            </div>
            {data && data.cache.byTask.length > 0 && (
              <div className="col-span-2">
                <table className="w-full text-[12px]">
                  <thead>
                    <tr className="text-left text-[10px] uppercase tracking-wider text-faint">
                      <th className="py-1 font-medium">Task</th>
                      <th className="py-1 text-right font-medium">Entries</th>
                      <th className="py-1 text-right font-medium">Valid</th>
                      <th className="py-1 text-right font-medium">Hits</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {data.cache.byTask.map((t) => (
                      <tr key={t.task_type}>
                        <td className="mono py-1.5 text-muted">{t.task_type}</td>
                        <td className="mono py-1.5 text-right">{fmtNum(t.entries)}</td>
                        <td className="mono py-1.5 text-right">{fmtNum(t.valid)}</td>
                        <td className="mono py-1.5 text-right">{fmtNum(t.hits)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* ───────── Runs ───────── */}
      <Card className="mt-5">
        <CardHeader title="Agent runs — measured usage" description="Per run: deterministic vs model patches, cache hits, early exits, tokens and estimated cost." />
        <div className="overflow-x-auto">
          {!data?.runs.length ? (
            <Empty title="No agent runs yet">Start the live demo to create one.</Empty>
          ) : (
            <table className="w-full text-[12px]">
              <thead>
                <tr className="border-b border-line text-left text-[10px] uppercase tracking-wider text-faint">
                  <th className="px-4 py-2 font-medium">Run</th>
                  <th className="px-2 py-2 font-medium">Status</th>
                  <th className="px-2 py-2 text-right font-medium">Deterministic</th>
                  <th className="px-2 py-2 text-right font-medium">Model</th>
                  <th className="px-2 py-2 text-right font-medium">Pro esc.</th>
                  <th className="px-2 py-2 text-right font-medium">Cache hits</th>
                  <th className="px-2 py-2 text-right font-medium">Calls</th>
                  <th className="px-2 py-2 text-right font-medium">Tokens</th>
                  <th className="px-2 py-2 text-right font-medium">Cost {costLabel()}</th>
                  <th className="px-2 py-2 text-right font-medium">Duration</th>
                  <th className="px-4 py-2 font-medium">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.runs.map((r) => (
                  <tr key={r.id} className="hover:bg-panel-2">
                    <td className="px-4 py-2">
                      <Link href={`/runs/${r.id}`} className="mono text-violet hover:underline">
                        {r.id.slice(0, 12)}
                      </Link>
                      <div className="text-[10px] text-faint">
                        {r.mode} · {timeAgo(r.created_at)}
                      </div>
                    </td>
                    <td className="px-2 py-2">
                      <Badge tone={STATUS_META[r.status]?.tone}>{STATUS_META[r.status]?.label ?? r.status}</Badge>
                    </td>
                    <td className="mono px-2 py-2 text-right">{fmtNum(r.totals.deterministicPatches ?? 0)}</td>
                    <td className="mono px-2 py-2 text-right">{fmtNum(r.totals.modelPatches ?? 0)}</td>
                    <td className="mono px-2 py-2 text-right">{fmtNum(r.totals.proEscalations ?? 0)}</td>
                    <td className="mono px-2 py-2 text-right">{fmtNum(r.totals.cacheHits ?? 0)}</td>
                    <td className="mono px-2 py-2 text-right">{fmtNum(r.totals.modelCalls ?? 0)}</td>
                    <td className="mono px-2 py-2 text-right">{fmtNum(r.totals.tokens ?? 0)}</td>
                    <td className="mono px-2 py-2 text-right">{fmtUsd(r.totals.costUsd ?? 0)}</td>
                    <td className="mono px-2 py-2 text-right">{fmtMs(r.totals.durationMs)}</td>
                    <td className="max-w-[260px] truncate px-4 py-2 text-[11px] text-muted" title={r.totals.earlyExit}>
                      {r.totals.earlyExit ? <span className="text-green">Early exit · </span> : null}
                      {r.totals.earlyExit ?? (r.totals.affectedPct !== undefined ? `${r.totals.affectedPct.toFixed(0)}% of docs in blast radius` : "")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      {/* ───────── By model / task ───────── */}
      {data && (data.byModel.length > 0 || data.byMode.length > 0) && (
        <div className="mt-5 grid gap-5 lg:grid-cols-2">
          <Card>
            <CardHeader title="Usage by model" description="Measured from Gemini usage metadata." />
            <table className="w-full text-[12px]">
              <thead>
                <tr className="border-b border-line text-left text-[10px] uppercase tracking-wider text-faint">
                  <th className="px-4 py-2 font-medium">Model</th>
                  <th className="px-2 py-2 text-right font-medium">Calls</th>
                  <th className="px-2 py-2 text-right font-medium">Tokens</th>
                  <th className="px-4 py-2 text-right font-medium">Cost {costLabel()}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.byModel.map((m) => (
                  <tr key={m.model + m.tier}>
                    <td className="px-4 py-2">
                      <span className="mono">{m.model}</span> <span className="text-[10px] text-faint">{m.tier}</span>
                    </td>
                    <td className="mono px-2 py-2 text-right">{fmtNum(m.calls)}</td>
                    <td className="mono px-2 py-2 text-right">{fmtNum(m.tokens)}</td>
                    <td className="mono px-4 py-2 text-right">{fmtUsd(m.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <Card>
            <CardHeader title="Usage by mode" description="Indexing is reported separately from update runs; benchmark rows are prefixed." />
            <table className="w-full text-[12px]">
              <thead>
                <tr className="border-b border-line text-left text-[10px] uppercase tracking-wider text-faint">
                  <th className="px-4 py-2 font-medium">Mode</th>
                  <th className="px-2 py-2 text-right font-medium">Calls</th>
                  <th className="px-2 py-2 text-right font-medium">In</th>
                  <th className="px-2 py-2 text-right font-medium">Out+think</th>
                  <th className="px-2 py-2 text-right font-medium">Avg latency</th>
                  <th className="px-4 py-2 text-right font-medium">Cost {costLabel()}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.byMode.map((m) => (
                  <tr key={m.mode}>
                    <td className="mono px-4 py-2 text-muted">{m.mode}</td>
                    <td className="mono px-2 py-2 text-right">{fmtNum(m.calls)}</td>
                    <td className="mono px-2 py-2 text-right">{fmtNum(m.input)}</td>
                    <td className="mono px-2 py-2 text-right">{fmtNum((m.output ?? 0) + (m.thinking ?? 0))}</td>
                    <td className="mono px-2 py-2 text-right">{fmtMs(m.avg_latency)}</td>
                    <td className="mono px-4 py-2 text-right">{fmtUsd(m.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      )}

      {/* ───────── Optimizations ───────── */}
      <Card className="mt-5">
        <CardHeader title="Optimizations used" description="Architectural features, not dashboard decoration — each is visible in run timelines and the tables above." />
        <div className="grid gap-px overflow-hidden rounded-b-xl bg-line sm:grid-cols-2">
          {OPTIMIZATIONS.map((o) => (
            <div key={o.title} className="bg-panel p-4">
              <div className="flex items-center gap-2 text-[13px] font-medium text-text">
                <span className="text-violet">{o.icon}</span>
                {o.title}
              </div>
              <p className="mt-1.5 text-[12px] leading-relaxed text-muted">{o.body}</p>
            </div>
          ))}
        </div>
      </Card>

      {data && (
        <p className="mt-4 text-[11px] text-faint">
          Price table (USD / 1M tokens, configurable via GEMINI_PRICING_JSON):{" "}
          {Object.entries(data.pricing)
            .filter(([m]) => [data.models.flash, data.models.pro, data.models.embedding].includes(m))
            .map(([m, p]) => `${m} in ${p.input} / out ${p.output} / cached ${p.cached}`)
            .join(" · ")}
          . Cost figures are estimates, not billing.
        </p>
      )}
    </div>
  );
}

function Row({ k, v, mono }: { k: string; v: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <dt className="text-muted">{k}</dt>
      <dd className={cn("text-text", mono ? "mono text-[10px] text-faint" : "mono")}>{v}</dd>
    </div>
  );
}

function BenchmarkView({ r, measuredAt }: { r: BenchmarkResult; measuredAt: string }) {
  const b = r.baseline;
  const a = r.aftermath;
  const accuracyRows: { k: string; b: number | string; a: number | string; good: "low" | "high" }[] = [
    { k: `Correctly identified (of ${r.expectedAffected})`, b: b.correctlyIdentified, a: a.correctlyIdentified, good: "high" },
    { k: "Missed dependencies", b: b.missedDependencies, a: a.missedDependencies, good: "low" },
    { k: "Unnecessary modifications", b: b.unnecessaryModifications, a: a.unnecessaryModifications, good: "low" },
    { k: "Validation failures (ground-truth checks)", b: b.validationFailures, a: a.validationFailures, good: "low" },
    { k: "Documents analyzed", b: b.documentsAnalyzed, a: a.documentsAnalyzed, good: "low" },
    { k: "Documents sent to the model", b: b.documentsSentToModel, a: a.documentsSentToModel, good: "low" },
    { k: "Documents updated", b: b.documentsUpdated, a: a.documentsUpdated, good: "high" },
    { k: "Provider cached tokens", b: b.cachedTokens, a: a.cachedTokens, good: "high" },
  ];
  const ex = a.extra ?? {};
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="text-[12px] text-muted">
          {r.scenario} · baseline on <span className="mono">{r.baselineTier}</span> · measured {timeAgo(measuredAt)}
          {r.cacheReadsDisabled && <span className="text-faint"> · AfterMath cache reads disabled (cold run)</span>}
        </div>
        <SeriesLegend />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <ComparisonBars title="Input tokens" baseline={b.inputTokens} aftermath={a.inputTokens} format={fmtNum} />
        <ComparisonBars title="Output + thinking tokens" baseline={b.outputTokens + b.thinkingTokens} aftermath={a.outputTokens + a.thinkingTokens} format={fmtNum} />
        <ComparisonBars title="API requests" baseline={b.requests} aftermath={a.requests} format={fmtNum} />
        <ComparisonBars title="End-to-end latency" baseline={b.latencyMs} aftermath={a.latencyMs} format={fmtMs} />
        <ComparisonBars title="Est. cost (not billing)" baseline={b.costUsd} aftermath={a.costUsd} format={fmtUsd} />
        <ComparisonBars title="Docs sent to model" baseline={b.documentsSentToModel} aftermath={a.documentsSentToModel} format={fmtNum} />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <div className="overflow-hidden rounded-lg border border-line">
          <table className="w-full text-[12px]">
            <thead>
              <tr className="border-b border-line bg-panel-2 text-left text-[10px] uppercase tracking-wider text-faint">
                <th className="px-3 py-2 font-medium">Accuracy & scope</th>
                <th className="px-3 py-2 text-right font-medium">Baseline</th>
                <th className="px-3 py-2 text-right font-medium">AfterMath</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {accuracyRows.map((row) => {
                const bn = Number(row.b);
                const an = Number(row.a);
                const aBetter = row.good === "low" ? an < bn : an > bn;
                const bBetter = row.good === "low" ? bn < an : bn > an;
                return (
                  <tr key={row.k}>
                    <td className="px-3 py-1.5 text-muted">{row.k}</td>
                    <td className={cn("mono px-3 py-1.5 text-right", bBetter && "text-green")}>{fmtNum(bn)}</td>
                    <td className={cn("mono px-3 py-1.5 text-right", aBetter && "text-green")}>{fmtNum(an)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="space-y-3">
          <div className="rounded-lg border border-line bg-panel-2 p-3 text-[12px]">
            <div className="text-[10px] uppercase tracking-wider text-faint">AfterMath routing in this run</div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Badge tone="green">{String(ex.deterministicPatches ?? 0)} deterministic</Badge>
              <Badge tone="violet">{String(ex.flashPatches ?? 0)} Flash</Badge>
              <Badge tone="cyan">{String(ex.proPatches ?? 0)} Pro</Badge>
              <Badge tone="amber">{String(ex.reviewItems ?? 0)} for review</Badge>
            </div>
            <div className="mt-2 text-[11px] text-faint">
              Models: baseline <span className="mono">{b.models.join(", ") || "N/A"}</span> · AfterMath <span className="mono">{a.models.join(", ") || "none"}</span>
            </div>
          </div>
          <div className="rounded-lg border border-line bg-panel-2 p-3 text-[12px]">
            <div className="text-[10px] uppercase tracking-wider text-faint">Indexing (reported separately)</div>
            <div className="mt-1 text-muted">
              {r.indexing.method} · {fmtNum(r.indexing.tokens)} tokens
            </div>
            <div className="mt-1 text-[11px] text-faint">{r.indexing.note}</div>
          </div>
          {(b.failures.length > 0 || a.failures.length > 0) && (
            <details className="rounded-lg border border-line bg-panel-2 p-3 text-[11.5px]">
              <summary className="cursor-pointer text-muted">Ground-truth failures ({b.failures.length} baseline · {a.failures.length} AfterMath)</summary>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                <ul className="space-y-1 text-muted">
                  {b.failures.map((f, i) => (
                    <li key={i}>• {f}</li>
                  ))}
                  {!b.failures.length && <li className="text-faint">none</li>}
                </ul>
                <ul className="space-y-1 text-muted">
                  {a.failures.map((f, i) => (
                    <li key={i}>• {f}</li>
                  ))}
                  {!a.failures.length && <li className="text-faint">none</li>}
                </ul>
              </div>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}
