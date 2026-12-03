"use client";
import Link from "next/link";
import { Activity } from "lucide-react";
import { useApi } from "@/lib/client";
import { Badge, Card, Empty, PageHeader, Spinner } from "@/components/ui";
import { STATUS_META, fmtMs, fmtNum, fmtUsd, timeAgo } from "@/lib/utils";

interface RunRow {
  id: string;
  status: string;
  mode: string;
  phase: string;
  created_at: string;
  error: string | null;
  totals: {
    tokens?: number;
    modelCalls?: number;
    costUsd?: number;
    durationMs?: number;
    affectedPct?: number;
    deterministicPatches?: number;
    modelPatches?: number;
    cacheHits?: number;
    earlyExit?: string;
    proEscalations?: number;
  };
}

export default function RunsPage() {
  const { data, loading } = useApi<{ runs: RunRow[] }>("/api/runs");
  return (
    <div>
      <PageHeader title="Agent Runs" description="Each run is a bounded OBSERVE → UNDERSTAND → TRACE → PLAN → PATCH → VERIFY → COMMIT execution with measured token usage." />
      <Card>
        {loading && !data ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : !data?.runs.length ? (
          <Empty icon={<Activity className="h-5 w-5" />} title="No runs yet">
            Runs start automatically when a file that AI-generated documents depend on changes, or from a change event.
          </Empty>
        ) : (
          <table className="w-full text-left text-[13px]">
            <thead className="text-[11px] uppercase tracking-wider text-faint">
              <tr className="border-b border-line">
                <th className="px-4 py-2 font-medium">Run</th>
                <th className="px-2 py-2 font-medium">Status</th>
                <th className="px-2 py-2 text-right font-medium">Blast radius</th>
                <th className="px-2 py-2 text-right font-medium">Patches (det / model)</th>
                <th className="px-2 py-2 text-right font-medium">Model calls</th>
                <th className="px-2 py-2 text-right font-medium">Tokens</th>
                <th className="px-2 py-2 text-right font-medium">Cache hits</th>
                <th className="px-2 py-2 text-right font-medium">Est. cost</th>
                <th className="px-4 py-2 text-right font-medium">Duration</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data.runs.map((r) => (
                <tr key={r.id} className="hover:bg-panel-2">
                  <td className="px-4 py-2.5">
                    <Link href={`/runs/${r.id}`} className="mono text-[12px] text-text hover:text-violet">
                      {r.id}
                    </Link>
                    <div className="text-[11px] text-faint">
                      {r.mode} · {timeAgo(r.created_at)}
                    </div>
                  </td>
                  <td className="px-2 py-2.5">
                    <Badge tone={STATUS_META[r.status]?.tone}>{STATUS_META[r.status]?.label ?? r.status}</Badge>
                    {r.totals.earlyExit && <div className="mt-1 text-[10px] text-green">early exit</div>}
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums text-muted">{r.totals.affectedPct !== undefined ? `${r.totals.affectedPct.toFixed(0)}%` : "—"}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums">
                    <span className="text-green">{r.totals.deterministicPatches ?? 0}</span> / <span className="text-cyan">{r.totals.modelPatches ?? 0}</span>
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums text-muted">{r.totals.modelCalls ?? 0}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums text-muted">{fmtNum(r.totals.tokens ?? 0)}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums text-muted">{r.totals.cacheHits ?? 0}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums text-muted">{fmtUsd(r.totals.costUsd ?? 0)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-muted">{fmtMs(r.totals.durationMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
