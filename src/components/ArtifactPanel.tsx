"use client";
/** Provenance and sync controls for an AI-generated report. */
import Link from "next/link";
import { useState } from "react";
import { ArrowRight, ChevronDown, ChevronRight, Lock, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import { api, useApi } from "@/lib/client";
import { cn, timeAgo } from "@/lib/utils";
import { Card } from "@/components/ui";
import { useDrive } from "@/components/drive/DriveProvider";

interface Detail {
  artifact: {
    id: string;
    kind: string;
    title: string;
    instructions: string;
    status: string;
    status_reason: string | null;
    policy: "review" | "auto" | "freeze";
    model: string | null;
    tier: string;
    created_by: string | null;
    generated_at: string | null;
    last_synced_at: string | null;
    warnings: string[];
  };
  sources: { id: string; title: string; trashed_at: string | null; current_version: number }[];
  provenance: {
    id: string;
    kind: "bound_value" | "paragraph";
    label: string;
    display: string | null;
    evidence: string | null;
    status: string;
    sources: { id: string; label: string; document: string | null; documentId: string | null; type: string; value: { display?: string; amount?: number } | null }[];
  }[];
  pending: number;
  latestRun: string | null;
}

const POLICY = {
  review: { label: "Review changes", icon: ShieldCheck },
  auto: { label: "Auto-update", icon: RefreshCw },
  freeze: { label: "Freeze", icon: Lock },
} as const;

export function ArtifactPanel({ artifactId, reloadKey }: { artifactId: string; reloadKey?: number }) {
  const { data, reload } = useApi<Detail>(`/api/artifacts/${artifactId}?k=${reloadKey ?? 0}`);
  const { trackGeneration, bump } = useDrive();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  if (!data) return null;
  const a = data.artifact;
  const values = data.provenance.filter((p) => p.kind === "bound_value");
  const paragraphs = data.provenance.filter((p) => p.kind === "paragraph");
  const state =
    a.status === "outdated"
      ? { text: "Outdated — sources changed", tone: "text-amber" }
      : data.pending > 0
        ? { text: "Update proposed", tone: "text-amber" }
        : { text: "In sync with sources", tone: "text-green" };

  async function setPolicy(policy: string) {
    setBusy("policy");
    await api(`/api/artifacts/${a.id}`, { method: "PATCH", body: { policy } }).catch(() => {});
    setBusy(null);
    reload();
  }
  async function regenerate() {
    setBusy("regen");
    try {
      const r = await api<{ id: string }>(`/api/artifacts/${a.id}/regenerate`, { method: "POST" });
      trackGeneration(r.id, `${a.title.replace(/ \(updated [^)]*\)$/, "")} (updated).${a.kind === "deck" ? "pptx" : "md"}`);
      bump();
      setMsg("Creating an updated version in the same folder — watch the tray in the bottom right.");
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="mb-5 overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[13.5px] font-semibold text-text">
            <Sparkles className="h-4 w-4" /> AI-generated {a.kind === "deck" ? "slide deck" : "report"}
            <span className={cn("text-[12.5px] font-medium", state.tone)}>· {state.text}</span>
          </div>
          <div className="mt-1 text-[12.5px] text-muted">
            Written by <span className="mono text-text">{a.model ?? "Gemini"}</span> {a.generated_at && <>· {timeAgo(a.generated_at)}</>}
            {a.last_synced_at && <> · last synced {timeAgo(a.last_synced_at)}</>}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[12px]">
            <span className="text-muted">Sources:</span>
            {data.sources.map((s) => (
              <Link key={s.id} href={`/documents/${s.id}`} className="rounded-full border border-line-2 px-2.5 py-0.5 text-text hover:bg-raised">
                {s.title}
                {s.trashed_at ? " (in trash)" : ""}
              </Link>
            ))}
          </div>
          <div className="mt-2 max-w-2xl text-[12px] italic text-muted">Brief: “{a.instructions}”</div>
        </div>
        <div className="flex flex-col items-end gap-2">
          <div className="flex overflow-hidden rounded-full border border-line-2">
            {(Object.keys(POLICY) as (keyof typeof POLICY)[]).map((k) => {
              const Icon = POLICY[k].icon;
              return (
                <button
                  key={k}
                  disabled={busy === "policy"}
                  onClick={() => setPolicy(k)}
                  className={cn("flex h-8 cursor-pointer items-center gap-1.5 px-3 text-[12px]", a.policy === k ? "bg-text text-white" : "text-text hover:bg-raised")}
                  title={k === "review" ? "Propose updates for approval" : k === "auto" ? "Apply verified, safe updates automatically" : "Never edit; mark outdated"}
                >
                  <Icon className="h-3.5 w-3.5" /> {POLICY[k].label}
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-2">
            {data.pending > 0 && data.latestRun && (
              <Link href={`/runs/${data.latestRun}`} className="flex h-8 items-center gap-1 rounded-full bg-amber/10 px-3 text-[12px] font-medium text-amber hover:bg-amber/20">
                Review update <ArrowRight className="h-3 w-3" />
              </Link>
            )}
            <button onClick={regenerate} disabled={busy === "regen"} className="flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-line-2 px-3 text-[12px] font-medium text-text hover:bg-raised disabled:opacity-50">
              <RefreshCw className="h-3.5 w-3.5" /> Create updated version
            </button>
          </div>
        </div>
      </div>
      {msg && <div className="border-t border-line bg-panel-2 px-5 py-2 text-[12px] text-muted">{msg}</div>}
      <button onClick={() => setOpen(!open)} className="flex w-full cursor-pointer items-center gap-1.5 border-t border-line px-5 py-2.5 text-left text-[12.5px] font-medium text-text hover:bg-panel-2">
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        Provenance — {values.length} bound value{values.length === 1 ? "" : "s"}, {paragraphs.length} dependent paragraph{paragraphs.length === 1 ? "" : "s"}
      </button>
      {open && (
        <div className="grid gap-5 border-t border-line px-5 py-4 lg:grid-cols-2">
          <div>
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">Bound values · updated deterministically</div>
            <div className="space-y-1.5">
              {values.map((v) => (
                <div key={v.id} className="flex items-center justify-between gap-3 rounded-md border border-line px-3 py-2 text-[12.5px]">
                  <span className="min-w-0">
                    <span className="mono font-medium text-text">{v.display}</span>
                    <span className="ml-2 text-muted">{v.label}</span>
                  </span>
                  {v.sources[0] && (
                    <Link href={`/documents/${v.sources[0].documentId}`} className="shrink-0 text-[11.5px] text-muted hover:text-text hover:underline">
                      ← {v.sources[0].document}
                    </Link>
                  )}
                </div>
              ))}
              {!values.length && <div className="text-[12px] text-muted">No bound values.</div>}
            </div>
          </div>
          <div>
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">Dependent paragraphs · revised by Gemini only when needed</div>
            <div className="space-y-1.5">
              {paragraphs.map((p) => (
                <div key={p.id} className="rounded-md border border-line px-3 py-2 text-[12.5px]">
                  <div className="line-clamp-2 text-text">{p.evidence}</div>
                  <div className="mt-1 text-[11.5px] text-muted">
                    depends on {p.sources.map((s) => `${s.label} (${s.document})`).join(", ")}
                    {p.status === "synchronized" && " · verified in sync"}
                  </div>
                </div>
              ))}
              {!paragraphs.length && <div className="text-[12px] text-muted">Every sourced statement is a bound value.</div>}
            </div>
            {a.warnings.length > 0 && <div className="mt-3 text-[11.5px] text-faint">Generation notes: {a.warnings.slice(0, 4).join(" ")}</div>}
          </div>
        </div>
      )}
    </Card>
  );
}
