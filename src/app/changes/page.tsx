"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Bot, Calculator, GitBranch, GitCompareArrows, Network, Route } from "lucide-react";
import { api, useApi } from "@/lib/client";
import { Badge, Button, Card, CardHeader, Empty, ErrorNote, PageHeader, Spinner } from "@/components/ui";
import { IMPACT_META, STATUS_META, cn, fmtMs, fmtNum, fmtUsd, timeAgo } from "@/lib/utils";

interface ChangeEvent {
  id: string;
  document_title: string;
  section_label: string | null;
  classification: string;
  previous_value: string | null;
  updated_value: string | null;
  method: string;
  confidence: number;
  evidence: string | null;
  created_at: string;
  from_version: number;
  to_version: number;
  value_changes: { factId: string; label: string; oldRaw: string; newRaw: string }[];
  runs: { id: string; status: string; mode: string }[];
}

interface Analysis {
  nodes: Record<string, { label: string; type: string; document: string | null }>;
  blast: {
    entries: { nodeId: string; depth: number; confidence: number; path: string[]; classification: string; reasons: string[] }[];
    cycles: string[][];
    executionLevels: string[][];
    totals: { nodes: number; documents: number; affectedDocuments: number; affectedPct: number; affectedNodes: number; edgesTraversed: number; byClass: Record<string, number> };
  };
  traversalMs: number;
  propagation: { nodeId: string; label: string; oldAmount: number | null; newAmount: number | null; method: string }[];
  documents: { documentId: string; title: string; classification: string; minDepth: number; reasons: string[] }[];
  unaffected: { id: string; title: string }[];
  plan: {
    tasks: { document: string; section: string; route: string; deterministicEdits: { from: string; to: string }[]; semanticFacts: string[] }[];
    estimate: { deterministic: number; model: number; estimatedInputTokens: number; estimatedOutputTokens: number; estimatedCostUsd: number; model_id: string };
  };
}

export default function ChangesPage() {
  const router = useRouter();
  const { data, error } = useApi<{ events: ChangeEvent[] }>("/api/changes");
  const [sel, setSel] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const events = useMemo(() => data?.events ?? [], [data]);
  const current = events.find((e) => e.id === sel) ?? null;

  useEffect(() => {
    if (!sel && events.length) setSel(events.find((e) => e.classification !== "formatting")?.id ?? events[0].id);
  }, [events, sel]);

  useEffect(() => {
    if (!sel) return;
    setAnalysis(null);
    setErr(null);
    api<Analysis>("/api/changes/analyze", { body: { changeEventIds: [sel] } })
      .then(setAnalysis)
      .catch((e) => setErr((e as Error).message));
  }, [sel]);

  async function runAgent() {
    if (!sel) return;
    setBusy(true);
    try {
      const r = await api<{ runId: string }>("/api/agents/execute", { body: { changeEventIds: [sel] } });
      router.push(`/runs/${r.runId}`);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div>
      <PageHeader title="Changes" description="Every edit becomes a structured change event. Impact analysis here is pure graph computation — zero model calls." />
      <ErrorNote>{error}</ErrorNote>
      {!events.length && data ? (
        <Card>
          <Empty icon={<GitCompareArrows className="h-5 w-5" />} title="No change events yet">
            Edit a file in AfterMath and save it — the change and its impact appear here.
          </Empty>
        </Card>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[320px_1fr]">
          <Card className="h-fit">
            <CardHeader title="Change events" description="Newest first" />
            <div className="divide-y divide-line">
              {events.map((e) => (
                <button key={e.id} onClick={() => setSel(e.id)} className={cn("block w-full cursor-pointer px-4 py-2.5 text-left hover:bg-panel-2", sel === e.id && "bg-panel-2 shadow-[inset_2px_0_0_var(--violet)]")}>
                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="truncate text-text">{e.document_title}</span>
                    <span className="shrink-0 text-[10px] text-faint">{timeAgo(e.created_at)}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                    <Badge tone={e.classification === "value_change" ? "amber" : e.classification === "formatting" ? "neutral" : "violet"}>{e.classification.replace("_", " ")}</Badge>
                    {e.previous_value && (
                      <span className="mono">
                        <span className="text-red">{e.previous_value}</span> → <span className="text-green">{e.updated_value}</span>
                      </span>
                    )}
                  </div>
                  {e.runs.length > 0 && <div className="mt-1 text-[10px] text-faint">{e.runs.length} run(s) · latest {STATUS_META[e.runs[0].status]?.label ?? e.runs[0].status}</div>}
                </button>
              ))}
            </div>
          </Card>

          {current && (
            <div className="space-y-5">
              <Card>
                <CardHeader
                  title={
                    <span className="flex items-center gap-2">
                      {current.document_title} <span className="text-faint">›</span> {current.section_label ?? "—"}
                    </span>
                  }
                  description={`v${current.from_version} → v${current.to_version} · detected ${current.method} · confidence ${current.confidence.toFixed(2)}`}
                  actions={
                    <>
                      {current.runs[0] && (
                        <Link href={`/runs/${current.runs[0].id}`}>
                          <Button size="sm">Open latest run</Button>
                        </Link>
                      )}
                      <Button variant="cyan" size="sm" onClick={runAgent} loading={busy} disabled={current.classification === "formatting"}>
                        <Bot className="h-3.5 w-3.5" /> Run agent
                      </Button>
                    </>
                  }
                />
                <div className="grid gap-4 p-4 md:grid-cols-3">
                  <div className="rounded-lg border border-line bg-panel-2 p-3">
                    <div className="text-[11px] uppercase tracking-wider text-faint">Previous value</div>
                    <div className="mono mt-1 text-lg text-red">{current.previous_value ?? "—"}</div>
                  </div>
                  <div className="rounded-lg border border-line bg-panel-2 p-3">
                    <div className="text-[11px] uppercase tracking-wider text-faint">Updated value</div>
                    <div className="mono mt-1 text-lg text-green">{current.updated_value ?? "—"}</div>
                  </div>
                  <div className="rounded-lg border border-line bg-panel-2 p-3">
                    <div className="text-[11px] uppercase tracking-wider text-faint">Affected facts</div>
                    <div className="mt-1 text-[13px] text-text">{current.value_changes.map((v) => v.label).join(", ") || "—"}</div>
                  </div>
                </div>
                {current.evidence && <div className="border-t border-line px-4 py-2 text-xs text-muted">Evidence: {current.evidence}</div>}
              </Card>

              <ErrorNote>{err}</ErrorNote>
              {!analysis && !err && (
                <div className="flex justify-center py-10">
                  <Spinner />
                </div>
              )}
              {analysis && (
                <>
                  <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                    <Card className="p-3.5">
                      <div className="text-[11px] uppercase tracking-wider text-faint">Blast radius</div>
                      <div className="mt-1 text-2xl font-semibold text-amber">{analysis.blast.totals.affectedPct.toFixed(0)}%</div>
                      <div className="text-xs text-muted">
                        {analysis.blast.totals.affectedDocuments}/{analysis.blast.totals.documents} documents
                      </div>
                    </Card>
                    <Card className="p-3.5">
                      <div className="text-[11px] uppercase tracking-wider text-faint">Downstream nodes</div>
                      <div className="mt-1 text-2xl font-semibold">{analysis.blast.entries.length}</div>
                      <div className="text-xs text-muted">{analysis.blast.totals.edgesTraversed} edges traversed</div>
                    </Card>
                    <Card className="p-3.5">
                      <div className="text-[11px] uppercase tracking-wider text-faint">Traversal time</div>
                      <div className="mt-1 text-2xl font-semibold">{fmtMs(analysis.traversalMs)}</div>
                      <div className="text-xs text-muted">{analysis.blast.cycles.length} cycles · {analysis.blast.executionLevels.length} levels</div>
                    </Card>
                    <Card className="p-3.5">
                      <div className="text-[11px] uppercase tracking-wider text-faint">Planned routing</div>
                      <div className="mt-1 text-2xl font-semibold">
                        <span className="text-green">{analysis.plan.estimate.deterministic}</span>
                        <span className="text-faint"> / </span>
                        <span className="text-cyan">{analysis.plan.estimate.model}</span>
                      </div>
                      <div className="text-xs text-muted">deterministic / Gemini · est. {fmtUsd(analysis.plan.estimate.estimatedCostUsd)}</div>
                    </Card>
                  </div>

                  <div className="grid gap-5 xl:grid-cols-2">
                    <Card>
                      <CardHeader title="Affected documents" description="Classified by graph traversal; reasons are deterministic" icon={<Network className="h-4 w-4" />} />
                      <div className="divide-y divide-line">
                        {analysis.documents.map((d) => (
                          <div key={d.documentId} className="px-4 py-2.5">
                            <div className="flex items-center justify-between">
                              <Link href={`/documents/${d.documentId}`} className="text-[13px] text-text hover:text-violet">
                                {d.title}
                              </Link>
                              <span className="flex items-center gap-2">
                                <span className="text-[10px] text-faint">depth {d.minDepth}</span>
                                <Badge tone={IMPACT_META[d.classification]?.tone ?? "neutral"}>{IMPACT_META[d.classification]?.label ?? d.classification}</Badge>
                              </span>
                            </div>
                            <div className="mt-0.5 text-[11px] text-muted">{d.reasons.slice(0, 2).join(" · ")}</div>
                          </div>
                        ))}
                        {analysis.unaffected.map((d) => (
                          <div key={d.id} className="flex items-center justify-between px-4 py-2 opacity-60">
                            <span className="text-[13px] text-muted">{d.title}</span>
                            <Badge>Unaffected · untouched</Badge>
                          </div>
                        ))}
                      </div>
                    </Card>

                    <div className="space-y-5">
                      <Card>
                        <CardHeader title="Deterministic recalculation" description="Formula and copy propagation in topological order" icon={<Calculator className="h-4 w-4" />} />
                        <div className="divide-y divide-line">
                          {analysis.propagation
                            .filter((p) => p.method !== "semantic")
                            .map((p) => (
                              <div key={p.nodeId} className="flex items-center justify-between px-4 py-2 text-xs">
                                <span className="text-text">{p.label}</span>
                                <span className="mono">
                                  <span className="text-red">{fmtNum(p.oldAmount)}</span> <ArrowRight className="inline h-3 w-3 text-faint" /> <span className="text-green">{fmtNum(p.newAmount)}</span>
                                  <span className="ml-2 text-faint">{p.method}</span>
                                </span>
                              </div>
                            ))}
                        </div>
                      </Card>
                      <Card>
                        <CardHeader title="Dependency paths" description="Why each fact is affected" icon={<Route className="h-4 w-4" />} />
                        <div className="max-h-[320px] divide-y divide-line overflow-auto">
                          {analysis.blast.entries
                            .filter((e) => !["section", "document"].includes(analysis.nodes[e.nodeId]?.type))
                            .map((e) => (
                              <div key={e.nodeId} className="px-4 py-2 text-[11.5px]">
                                <div className="flex flex-wrap items-center gap-1 text-muted">
                                  {e.path.map((id, i) => (
                                    <span key={id} className="flex items-center gap-1">
                                      {i > 0 && <GitBranch className="h-3 w-3 rotate-90 text-faint" />}
                                      <span className={cn(i === e.path.length - 1 ? "text-text" : "")}>{analysis.nodes[id]?.label}</span>
                                    </span>
                                  ))}
                                </div>
                                <div className="mt-0.5 flex items-center gap-2 text-[10px] text-faint">
                                  <span style={{ color: IMPACT_META[e.classification]?.hex }}>{IMPACT_META[e.classification]?.label}</span>· conf {e.confidence.toFixed(2)} · {analysis.nodes[e.nodeId]?.document}
                                </div>
                              </div>
                            ))}
                        </div>
                      </Card>
                    </div>
                  </div>

                  <Card>
                    <CardHeader title="Execution plan preview" description={`Model routing per section · estimate on ${analysis.plan.estimate.model_id}: ~${fmtNum(analysis.plan.estimate.estimatedInputTokens)} in / ${fmtNum(analysis.plan.estimate.estimatedOutputTokens)} out tokens`} />
                    <div className="divide-y divide-line">
                      {analysis.plan.tasks.map((t, i) => (
                        <div key={i} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs">
                          <span className="text-text">
                            {t.document} <span className="text-faint">›</span> {t.section}
                          </span>
                          <span className="flex flex-wrap items-center gap-1.5">
                            {t.deterministicEdits.map((d, j) => (
                              <span key={j} className="mono text-[11px]">
                                <span className="text-red">{d.from}</span>→<span className="text-green">{d.to}</span>
                              </span>
                            ))}
                            {t.semanticFacts.length > 0 && <span className="text-[11px] text-muted">rewrite: {t.semanticFacts.join(", ")}</span>}
                            <Badge tone={t.route === "deterministic" ? "green" : "cyan"}>{t.route}</Badge>
                          </span>
                        </div>
                      ))}
                    </div>
                  </Card>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
