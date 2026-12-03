"use client";
import Link from "next/link";
import { Boxes, Coins, Database, FileWarning, GitBranch, HeartPulse, Network, Zap } from "lucide-react";
import { useApi } from "@/lib/client";
import { Badge, Card, CardHeader, Empty, ErrorNote, PageHeader, Spinner, Stat } from "@/components/ui";
import { ORIGIN_META, fmtNum, fmtPct, fmtUsd, timeAgo } from "@/lib/utils";
import { useAppStatus } from "@/components/shell/Shell";

interface Overview {
  workspace: { name: string; kind: string } | null;
  documents: number;
  nodes: number;
  sections: number;
  dependencies: number;
  candidates: number;
  staleDocuments: { document_id: string; title: string }[];
  reviewNodes: number;
  health: number;
  recentChanges: { id: string; classification: string; previous_value: string | null; updated_value: string | null; created_at: string; method: string; title: string }[];
  latestSteps: { run_id: string; kind: string; title: string; phase: string; model: string | null; created_at: string }[];
  tokens: { input: number; output: number; thinking: number; cached: number; cost: number; calls: number };
  cache: { entries: number; hits: number; tokens_saved: number; hitRate: number | null; providerCachedTokens: number };
  origins: { origin: string; n: number }[];
}

export default function OverviewPage() {
  const { data, error, loading } = useApi<Overview>("/api/overview");
  const { status } = useAppStatus();
  return (
    <div>
      <PageHeader
        title="Overview"
        description="A living map of what your workspace knows, where each fact came from, and what depends on it. When a fact changes, AfterMath traces the blast radius through the graph and patches only what is affected."
      />
      <ErrorNote>{error}</ErrorNote>
      {loading && !data && (
        <div className="flex justify-center py-20">
          <Spinner />
        </div>
      )}
      {data && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
            <Stat label="Workspace health" value={`${data.health}%`} tone={data.health === 100 ? "green" : "amber"} icon={<HeartPulse className="h-3.5 w-3.5" />} hint={data.staleDocuments.length ? `${data.staleDocuments.length} doc(s) awaiting sync` : "all documents consistent"} />
            <Stat label="Knowledge nodes" value={fmtNum(data.nodes)} icon={<Boxes className="h-3.5 w-3.5" />} hint={`${fmtNum(data.sections)} sections · ${data.documents} docs`} />
            <Stat label="Dependencies" value={fmtNum(data.dependencies)} icon={<GitBranch className="h-3.5 w-3.5" />} hint={`${data.candidates} unconfirmed candidate${data.candidates === 1 ? "" : "s"}`} />
            <Stat label="Stale documents" value={data.staleDocuments.length} tone={data.staleDocuments.length ? "amber" : "neutral"} icon={<FileWarning className="h-3.5 w-3.5" />} hint={data.staleDocuments.map((d) => d.title).slice(0, 2).join(", ") || "none"} />
            <Stat label="Gemini tokens" value={fmtNum(data.tokens.input + data.tokens.output + data.tokens.thinking)} icon={<Coins className="h-3.5 w-3.5" />} hint={`${data.tokens.calls} calls · est. ${fmtUsd(data.tokens.cost)}`} />
            <Stat label="Cache hit rate" value={fmtPct(data.cache.hitRate === null ? null : data.cache.hitRate * 100)} tone="cyan" icon={<Zap className="h-3.5 w-3.5" />} hint={`${data.cache.hits} hits · ${fmtNum(data.cache.tokens_saved)} tokens reused`} />
          </div>

          <div className="grid gap-5 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader title="Recent changes" description="Detected deterministically from section hashes and value diffs" icon={<GitBranch className="h-4 w-4" />} actions={<Link href="/changes" className="text-xs text-muted hover:text-text">All changes →</Link>} />
              {data.recentChanges.length ? (
                <div className="divide-y divide-line">
                  {data.recentChanges.map((c) => (
                    <Link key={c.id} href="/changes" className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-panel-2">
                      <div className="min-w-0">
                        <div className="text-[13px] text-text">{c.title}</div>
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-muted">
                          <Badge tone={c.classification === "value_change" ? "amber" : c.classification === "formatting" ? "neutral" : "violet"}>{c.classification.replace("_", " ")}</Badge>
                          {c.previous_value && (
                            <span className="mono">
                              <span className="text-red line-through decoration-red/50">{c.previous_value}</span> → <span className="text-green">{c.updated_value}</span>
                            </span>
                          )}
                        </div>
                      </div>
                      <span className="shrink-0 text-[11px] text-faint">{timeAgo(c.created_at)}</span>
                    </Link>
                  ))}
                </div>
              ) : (
                <Empty icon={<GitBranch className="h-5 w-5" />} title="No changes yet">
                  Edit a document or run the live demo — AfterMath will detect the factual change and trace its consequences.
                </Empty>
              )}
            </Card>

            <Card>
              <CardHeader title="Latest agent activity" description="Real execution events" icon={<Network className="h-4 w-4" />} actions={<Link href="/runs" className="text-xs text-muted hover:text-text">Runs →</Link>} />
              {data.latestSteps.length ? (
                <div className="divide-y divide-line">
                  {data.latestSteps.map((s, i) => (
                    <Link key={i} href={`/runs/${s.run_id}`} className="block px-4 py-2 hover:bg-panel-2">
                      <div className="truncate text-[12.5px] text-text">{s.title}</div>
                      <div className="mt-0.5 flex items-center gap-2 text-[10px] text-faint">
                        {s.phase} {s.model && <span className="mono text-cyan/80">{s.model}</span>} · {timeAgo(s.created_at)}
                      </div>
                    </Link>
                  ))}
                </div>
              ) : (
                <Empty title="No agent runs yet" />
              )}
            </Card>
          </div>

          <div className="grid gap-5 lg:grid-cols-3">
            <Card className="lg:col-span-2 p-5">
              <div className="text-[13px] font-semibold">How AfterMath keeps knowledge consistent</div>
              <div className="mt-4 grid gap-3 md:grid-cols-4">
                {[
                  ["Observe", "Section hashes + numeric diffs pinpoint the exact fact that changed. No model needed."],
                  ["Trace", "Reverse-dependency BFS finds every downstream fact; Tarjan SCC blocks cycles; topological order sets execution levels."],
                  ["Patch", "Literal values are rewritten deterministically; only semantic references go to Gemini Flash, escalating to Pro on failure."],
                  ["Verify & commit", "Deterministic checks, then Gemini verification. Human approval, atomic commit, full rollback."],
                ].map(([t, d], i) => (
                  <div key={t} className="rounded-lg border border-line bg-panel-2 p-3">
                    <div className="flex items-center gap-2 text-[12px] font-semibold text-text">
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-violet/15 text-[10px] text-violet">{i + 1}</span>
                      {t}
                    </div>
                    <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">{d}</p>
                  </div>
                ))}
              </div>
            </Card>
            <Card className="p-5">
              <div className="flex items-center gap-2 text-[13px] font-semibold">
                <Database className="h-4 w-4 text-muted" /> Knowledge provenance
              </div>
              <div className="mt-3 space-y-2">
                {data.origins.map((o) => (
                  <div key={o.origin} className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-2">
                      <Badge tone={ORIGIN_META[o.origin]?.tone ?? "neutral"} title={ORIGIN_META[o.origin]?.hint}>
                        {o.origin}
                      </Badge>
                      <span className="text-muted">{ORIGIN_META[o.origin]?.hint}</span>
                    </span>
                    <span className="tabular-nums text-text">{o.n}</span>
                  </div>
                ))}
              </div>
              <div className="mt-4 rounded-lg border border-line bg-panel-2 p-3 text-[11.5px] leading-relaxed text-muted">
                {status?.gemini.configured
                  ? "Gemini is connected: ingestion, semantic patches, verification and candidate resolution run live."
                  : "Gemini is not configured. The deterministic engine (detection, traversal, recalculation, literal patches) runs fully; semantic rewrites are routed to human review and labelled as such."}
              </div>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
