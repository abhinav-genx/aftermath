"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Check, CheckCheck, ChevronDown, ChevronRight, Edit3, GitCommitHorizontal, Network, RotateCcw, Repeat, ShieldCheck, X } from "lucide-react";
import { api, useApi, useRunEvents } from "@/lib/client";
import { Badge, Button, Card, CardHeader, ErrorNote, Spinner, Textarea } from "@/components/ui";
import { DiffView } from "@/components/DiffView";
import { PhaseBar, StepTimeline } from "@/components/StepTimeline";
import { IMPACT_META, STATUS_META, cn, fmtMs, fmtNum, fmtUsd } from "@/lib/utils";

export interface Patch {
  id: string;
  document_id: string;
  document_title: string;
  section_label: string | null;
  original_text: string;
  replacement_text: string;
  reason: string;
  method: string;
  routing_reason: string | null;
  status: string;
  safe: number;
  confidence: number;
  expected_version: number;
  validation: { pass: boolean; checks: { name: string; pass: boolean; detail: string }[]; model?: { consistent: boolean; issues: string[]; model: string; cached: boolean } | null; human?: boolean } | null;
}

export interface RunDetail {
  run: {
    id: string;
    status: string;
    mode: string;
    phase: string;
    error: string | null;
    created_at: string;
    totals: Record<string, number | string | string[] | undefined> & { earlyExit?: string; changeEventIds: string[] };
    budget: { maxTokens: number; maxModelCalls: number; maxCostUsd: number; confidenceThreshold: number };
  };
  steps: unknown[];
  events: { id: string; document_title: string; previous_value: string | null; updated_value: string | null; classification: string }[];
  impact: {
    result: {
      roots: string[];
      entries: { nodeId: string; depth: number; classification: string }[];
      documents: { documentId: string; classification: string; minDepth: number; reasons: string[] }[];
      unaffectedDocumentIds: string[];
      totals: { affectedPct: number; affectedDocuments: number; documents: number; byClass: Record<string, number> };
      propagation: { nodeId: string; oldAmount: number | null; newAmount: number | null; method: string }[];
    } | null;
  } | null;
  plan: { estimate: { estimatedInputTokens: number; estimatedOutputTokens: number; estimatedCostUsd: number } } | null;
  patches: Patch[];
  usage: { task_type: string; model: string; input_tokens: number; output_tokens: number; thinking_tokens: number; cached_tokens: number; latency_ms: number; est_cost_usd: number; routing_reason: string }[];
}

const METHOD_TONE: Record<string, "green" | "cyan" | "violet" | "neutral"> = { deterministic: "green", "gemini-flash": "cyan", "gemini-pro": "violet", human: "neutral" };

export function useRun(runId: string | null) {
  const detail = useApi<RunDetail>(runId ? `/api/runs/${runId}` : null);
  const ev = useRunEvents(runId);
  // refresh details whenever the live status changes or new verify/commit steps arrive
  const lastKind = ev.steps[ev.steps.length - 1]?.kind;
  useEffect(() => {
    if (runId) void detail.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ev.status, lastKind, ev.steps.length > 0 && ev.steps.length % 6 === 0]);
  return { ...detail, ...ev };
}

export function RunReview({ runId, onChanged, compact }: { runId: string; onChanged?: (status: string) => void; compact?: boolean }) {
  const { data, steps, live, status, reload, resubscribe } = useRun(runId);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [newRun, setNewRun] = useState<string | null>(null);

  const runStatus = status ?? data?.run.status ?? null;
  useEffect(() => {
    if (runStatus) onChanged?.(runStatus);
  }, [runStatus, onChanged]);

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    setErr(null);
    try {
      await fn();
      await reload();
      resubscribe();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const byDoc = useMemo(() => {
    const m = new Map<string, Patch[]>();
    for (const p of data?.patches ?? []) m.set(p.document_title, [...(m.get(p.document_title) ?? []), p]);
    return [...m.entries()];
  }, [data?.patches]);

  if (!data)
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  const r = data.run;
  const t = r.totals;
  const safeCount = data.patches.filter((p) => p.safe && ["verified"].includes(p.status)).length;
  const approved = data.patches.filter((p) => p.status === "approved").length;
  const reviewable = ["awaiting_approval", "completed", "paused_budget", "partially_committed"].includes(runStatus ?? "");
  const committedish = runStatus === "committed" || runStatus === "partially_committed";
  const usage = data.usage.reduce(
    (a, u) => ({ input: a.input + u.input_tokens, output: a.output + u.output_tokens + u.thinking_tokens, cached: a.cached + u.cached_tokens, cost: a.cost + u.est_cost_usd }),
    { input: 0, output: 0, cached: 0, cost: 0 },
  );

  return (
    <div className="space-y-5">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={STATUS_META[runStatus ?? ""]?.tone}>{STATUS_META[runStatus ?? ""]?.label ?? runStatus}</Badge>
              {data.events.map((e) => (
                <span key={e.id} className="text-[13px] text-text">
                  {e.document_title}:{" "}
                  <span className="mono">
                    <span className="text-red line-through decoration-red/50">{e.previous_value}</span> → <span className="text-green">{e.updated_value}</span>
                  </span>
                </span>
              ))}
              {t.earlyExit && <Badge tone="green">{t.earlyExit}</Badge>}
            </div>
            <PhaseBar steps={steps} status={runStatus} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/graph?run=${r.id}`}>
              <Button size="sm" variant="ghost">
                <Network className="h-3.5 w-3.5" /> View in graph
              </Button>
            </Link>
            {reviewable && (
              <>
                <Button size="sm" variant="success" disabled={!safeCount} loading={busy === "safe"} onClick={() => act("safe", () => api("/api/patches/approve", { body: { runId: r.id, safeOnly: true, decision: "approve" } }))}>
                  <CheckCheck className="h-3.5 w-3.5" /> Approve all safe ({safeCount})
                </Button>
                <Button size="sm" variant="primary" disabled={!approved} loading={busy === "commit"} onClick={() => act("commit", () => api(`/api/runs/${r.id}/commit`, { method: "POST" }))}>
                  <GitCommitHorizontal className="h-3.5 w-3.5" /> Apply {approved} approved
                </Button>
              </>
            )}
            {committedish && (
              <Button
                size="sm"
                variant="danger"
                loading={busy === "rollback"}
                onClick={() => {
                  if (confirm("Roll back this run? Documents are restored as new versions (history is kept), including the triggering source edit.")) void act("rollback", () => api(`/api/runs/${r.id}/rollback`, { body: { includeSource: true } }));
                }}
              >
                <RotateCcw className="h-3.5 w-3.5" /> Roll back
              </Button>
            )}
            {["committed", "partially_committed", "completed", "rolled_back", "awaiting_approval"].includes(runStatus ?? "") && (
              <Button
                size="sm"
                variant="cyan"
                loading={busy === "rerun"}
                onClick={() =>
                  act("rerun", async () => {
                    const x = await api<{ runId: string }>(`/api/runs/${r.id}/rerun`, { method: "POST" });
                    setNewRun(x.runId);
                  })
                }
              >
                <Repeat className="h-3.5 w-3.5" /> Re-run same task
              </Button>
            )}
          </div>
        </div>
        {newRun && (
          <div className="border-t border-line px-4 py-2 text-xs text-cyan">
            Started replay run{" "}
            <Link href={`/runs/${newRun}`} className="mono underline">
              {newRun}
            </Link>{" "}
            — watch for cache hits / early exit.
          </div>
        )}
        {r.error && <div className="border-t border-line px-4 py-2 text-xs text-red">{r.error}</div>}
      </Card>
      <ErrorNote>{err}</ErrorNote>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <MiniStat label="Blast radius" value={data.impact?.result ? `${data.impact.result.totals.affectedPct.toFixed(0)}%` : "—"} hint={data.impact?.result ? `${data.impact.result.totals.affectedDocuments}/${data.impact.result.totals.documents} docs` : ""} tone="text-amber" />
        <MiniStat label="Patches" value={`${t.deterministicPatches ?? 0} / ${t.modelPatches ?? 0}`} hint="deterministic / Gemini" />
        <MiniStat label="Model calls" value={String(data.usage.length)} hint={`budget ${r.budget.maxModelCalls}`} />
        <MiniStat label="Tokens (in / out)" value={`${fmtNum(usage.input)} / ${fmtNum(usage.output)}`} hint={`${fmtNum(usage.cached)} provider-cached`} />
        <MiniStat label="Cache hits" value={String(t.cacheHits ?? 0)} hint="app-level, verified" tone="text-cyan" />
        <MiniStat label="Est. cost" value={fmtUsd(usage.cost)} hint={`${fmtMs(Number(t.durationMs ?? 0))} wall-clock`} />
      </div>

      <div className={cn("grid gap-5", compact ? "" : "xl:grid-cols-[1fr_380px]")}>
        <div className="space-y-5">
          {byDoc.length === 0 && (
            <Card className="px-4 py-8 text-center text-xs text-muted">
              {live || runStatus === "running" ? "Generating patches…" : t.earlyExit ? "No patches needed — early exit." : "No patches in this run."}
            </Card>
          )}
          {byDoc.map(([title, ps]) => (
            <Card key={title}>
              <CardHeader title={title} description={`${ps.length} section patch${ps.length > 1 ? "es" : ""}`} />
              <div className="divide-y divide-line">
                {ps.map((p) => (
                  <PatchCard key={p.id} p={p} runId={r.id} runStatus={runStatus} onAct={act} busy={busy} />
                ))}
              </div>
            </Card>
          ))}
        </div>
        {!compact && (
          <div className="space-y-5">
            <Card>
              <CardHeader title="Execution monitor" description={live ? "Live (SSE)" : "Recorded events"} actions={live ? <span className="flex items-center gap-1.5 text-[11px] text-cyan"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan" />live</span> : null} />
              <div className="max-h-[560px] overflow-auto px-4 py-2">
                <StepTimeline steps={steps} live={live} />
              </div>
            </Card>
            {data.impact?.result && (
              <Card>
                <CardHeader title="Impact" description="From the persisted impact analysis" />
                <div className="divide-y divide-line">
                  {data.impact.result.documents.map((d) => (
                    <div key={d.documentId} className="flex items-center justify-between px-4 py-2 text-xs">
                      <Link href={`/documents/${d.documentId}`} className="text-text hover:text-violet">
                        {data.patches.find((p) => p.document_id === d.documentId)?.document_title ?? d.documentId}
                      </Link>
                      <Badge tone={IMPACT_META[d.classification]?.tone}>{IMPACT_META[d.classification]?.label}</Badge>
                    </div>
                  ))}
                  <div className="px-4 py-2 text-[11px] text-faint">{data.impact.result.unaffectedDocumentIds.length} documents unaffected and untouched</div>
                </div>
              </Card>
            )}
            {data.usage.length > 0 && (
              <Card>
                <CardHeader title="Gemini calls" description="Measured usage metadata; cost is an estimate" />
                <div className="divide-y divide-line">
                  {data.usage.map((u, i) => (
                    <div key={i} className="px-4 py-2 text-[11px]">
                      <div className="flex justify-between">
                        <span className="text-text">{u.task_type}</span>
                        <span className="mono text-cyan/80">{u.model}</span>
                      </div>
                      <div className="mt-0.5 flex justify-between text-faint">
                        <span>
                          {fmtNum(u.input_tokens)} in · {fmtNum(u.output_tokens)} out · {fmtNum(u.thinking_tokens)} think · {fmtNum(u.cached_tokens)} cached
                        </span>
                        <span>{fmtMs(u.latency_ms)}</span>
                      </div>
                      <div className="text-faint">{u.routing_reason}</div>
                    </div>
                  ))}
                </div>
              </Card>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function MiniStat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: string }) {
  return (
    <Card className="px-3.5 py-3">
      <div className="text-[10.5px] font-medium uppercase tracking-wider text-faint">{label}</div>
      <div className={cn("mt-1 text-lg font-semibold tabular-nums", tone ?? "text-text")}>{value}</div>
      {hint && <div className="text-[11px] text-muted">{hint}</div>}
    </Card>
  );
}

function PatchCard({ p, runId, runStatus, onAct, busy }: { p: Patch; runId: string; runStatus: string | null; onAct: (k: string, fn: () => Promise<unknown>) => Promise<void>; busy: string | null }) {
  const [open, setOpen] = useState(p.status !== "applied");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(p.replacement_text);
  const [checks, setChecks] = useState(false);
  const editable = ["verified", "review", "failed", "approved", "rejected"].includes(p.status) && runStatus !== "committed";
  return (
    <div className="px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button onClick={() => setOpen(!open)} className="flex cursor-pointer items-center gap-1.5 text-[13px] text-text">
          {open ? <ChevronDown className="h-3.5 w-3.5 text-faint" /> : <ChevronRight className="h-3.5 w-3.5 text-faint" />}
          {p.section_label}
        </button>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={METHOD_TONE[p.method] ?? "neutral"} title={p.routing_reason ?? undefined}>
            {p.method}
          </Badge>
          <Badge tone={STATUS_META[p.status]?.tone}>{STATUS_META[p.status]?.label ?? p.status}</Badge>
          {!!p.safe && (
            <Badge tone="green">
              <ShieldCheck className="h-3 w-3" /> safe
            </Badge>
          )}
          <span className="text-[10px] text-faint">conf {p.confidence.toFixed(2)}</span>
          {editable && (
            <>
              <Button size="sm" variant="ghost" onClick={() => setEditing(!editing)} title="Edit replacement">
                <Edit3 className="h-3.5 w-3.5" />
              </Button>
              <Button size="sm" variant="success" disabled={p.status === "approved" || p.original_text === p.replacement_text} loading={busy === "a" + p.id} onClick={() => onAct("a" + p.id, () => api("/api/patches/approve", { body: { runId, patchIds: [p.id], decision: "approve" } }))}>
                <Check className="h-3.5 w-3.5" />
              </Button>
              <Button size="sm" variant="danger" disabled={p.status === "rejected"} loading={busy === "r" + p.id} onClick={() => onAct("r" + p.id, () => api("/api/patches/approve", { body: { runId, patchIds: [p.id], decision: "reject" } }))}>
                <X className="h-3.5 w-3.5" />
              </Button>
            </>
          )}
        </div>
      </div>
      {open && (
        <div className="mt-2 space-y-2">
          <div className="text-[11.5px] text-muted">{p.reason}</div>
          {p.routing_reason && <div className="text-[10.5px] text-faint">Routing: {p.routing_reason}</div>}
          {editing ? (
            <div className="space-y-2">
              <Textarea rows={Math.min(14, draft.split("\n").length + 2)} value={draft} onChange={(e) => setDraft(e.target.value)} className="mono text-[12px]" />
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  loading={busy === "e" + p.id}
                  onClick={() =>
                    onAct("e" + p.id, async () => {
                      await api(`/api/patches/${p.id}`, { method: "PATCH", body: { replacement: draft } });
                      setEditing(false);
                    })
                  }
                >
                  Save & re-validate
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <DiffView original={p.original_text} replacement={p.replacement_text} />
          )}
          {p.validation && (
            <div>
              <button onClick={() => setChecks(!checks)} className={cn("cursor-pointer text-[11px]", p.validation.pass ? "text-green" : "text-red")}>
                {p.validation.checks.filter((c) => c.pass).length}/{p.validation.checks.length} deterministic checks passed
                {p.validation.model && ` · Gemini verifier: ${p.validation.model.consistent ? "consistent" : "issues"}${p.validation.model.cached ? " (cached)" : ""}`}
                {p.validation.human && " · human edit"} {checks ? "▾" : "▸"}
              </button>
              {checks && (
                <div className="mt-1.5 grid gap-1 md:grid-cols-2">
                  {p.validation.checks.map((c) => (
                    <div key={c.name} className="flex items-start gap-1.5 text-[11px]">
                      {c.pass ? <Check className="mt-0.5 h-3 w-3 shrink-0 text-green" /> : <X className="mt-0.5 h-3 w-3 shrink-0 text-red" />}
                      <span>
                        <span className="mono text-text">{c.name}</span> <span className="text-faint">— {c.detail}</span>
                      </span>
                    </div>
                  ))}
                  {p.validation.model?.issues.map((i, k) => (
                    <div key={k} className="text-[11px] text-amber">
                      verifier: {i}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
