"use client";
import { Suspense, useMemo } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { X } from "lucide-react";
import { useApi } from "@/lib/client";
import { fmtNum, STATUS_META } from "@/lib/utils";
import { Badge, PageHeader, Spinner } from "@/components/ui";
import { GraphLegend, KnowledgeGraph, type ImpactOverlay } from "@/components/graph/KnowledgeGraph";

interface Overview {
  documents: number;
  nodes: number;
  sections: number;
  dependencies: number;
  candidates: number;
  origins: { origin: string; n: number }[];
}

interface RunDetail {
  run: { id: string; status: string };
  impact: { result: (ImpactOverlay & { totals: { affectedPct: number; affectedDocuments: number; documents: number } }) | null } | null;
}

function GraphPageInner() {
  const params = useSearchParams();
  const runId = params.get("run");
  const { data: ov } = useApi<Overview>("/api/overview");
  const { data: run, loading: runLoading } = useApi<RunDetail>(runId ? `/api/runs/${runId}` : null);
  const overlay = useMemo<ImpactOverlay | null>(() => {
    const r = run?.impact?.result;
    if (!r) return null;
    return { roots: r.roots, entries: r.entries.map((e) => ({ nodeId: e.nodeId, depth: e.depth, classification: e.classification })) };
  }, [run]);

  return (
    <div>
      <PageHeader
        title="Knowledge Graph"
        description="Every fact keeps its provenance — source document, section, version and exact quote. Edges point from a dependent to its prerequisite; impact is traced through the reverse-adjacency index, so a change reaches only what actually depends on it."
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge>{fmtNum(ov?.documents)} documents</Badge>
            <Badge>{fmtNum(ov?.nodes)} knowledge nodes</Badge>
            <Badge>{fmtNum(ov?.dependencies)} dependencies</Badge>
            <Badge tone="blue">{fmtNum(ov?.candidates)} candidate</Badge>
            {ov?.origins?.map((o) => (
              <Badge key={o.origin} tone={o.origin === "gemini" ? "violet" : o.origin === "heuristic" ? "amber" : "neutral"} title={o.origin === "fixture" ? "Hand-written demo fixture — not Gemini output" : undefined}>
                {o.n} {o.origin}
              </Badge>
            ))}
          </div>
        }
      />
      {runId && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-line bg-panel px-3 py-2 text-xs text-muted">
          {runLoading ? <Spinner className="h-3.5 w-3.5" /> : null}
          Impact overlay from run <Link href={`/runs/${runId}`} className="mono text-violet hover:underline">{runId}</Link>
          {run && <Badge tone={STATUS_META[run.run.status]?.tone}>{STATUS_META[run.run.status]?.label ?? run.run.status}</Badge>}
          {run?.impact?.result && (
            <span>
              · {run.impact.result.totals.affectedDocuments}/{run.impact.result.totals.documents} documents ({run.impact.result.totals.affectedPct.toFixed(0)}%) in blast radius
            </span>
          )}
          {run && !run.impact?.result && <span>· this run has no impact analysis</span>}
          <Link href="/graph" className="ml-auto text-faint hover:text-text" title="Clear overlay">
            <X className="h-3.5 w-3.5" />
          </Link>
        </div>
      )}
      <div className="mb-3">
        <GraphLegend />
      </div>
      <KnowledgeGraph impact={overlay} animate height="calc(100vh - 230px)" />
      <p className="mt-2 text-[11px] text-faint">
        Click a document header to collapse it; click any node for its evidence, typed edges and a deterministic &ldquo;what if this changes?&rdquo; blast-radius preview.
      </p>
    </div>
  );
}

export default function GraphPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <GraphPageInner />
    </Suspense>
  );
}
