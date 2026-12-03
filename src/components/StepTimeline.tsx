"use client";
import { motion, AnimatePresence } from "motion/react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  CircleDot,
  Database,
  GitBranch,
  Hammer,
  Layers,
  PauseCircle,
  Radar,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Wrench,
  XCircle,
  Zap,
} from "lucide-react";
import { useState } from "react";
import type { StepEvent } from "@/lib/client";
import { cn, fmtMs } from "@/lib/utils";

export const PHASES = ["OBSERVE", "UNDERSTAND", "TRACE", "PLAN", "PATCH", "VERIFY", "COMMIT"] as const;

const KIND: Record<string, { icon: React.ComponentType<{ className?: string }>; tone: string }> = {
  change_detected: { icon: Radar, tone: "text-violet" },
  facts_updated: { icon: Database, tone: "text-muted" },
  semantic_classified: { icon: Sparkles, tone: "text-cyan" },
  knowledge_mapped: { icon: Layers, tone: "text-cyan" },
  traversal_started: { icon: GitBranch, tone: "text-muted" },
  affected_nodes_discovered: { icon: GitBranch, tone: "text-amber" },
  tool_call: { icon: Wrench, tone: "text-cyan" },
  candidates_resolved: { icon: Bot, tone: "text-cyan" },
  plan_ready: { icon: Layers, tone: "text-violet" },
  deterministic_patch: { icon: Hammer, tone: "text-green" },
  model_selected: { icon: Sparkles, tone: "text-cyan" },
  patch_generated: { icon: Sparkles, tone: "text-cyan" },
  cache_hit: { icon: Zap, tone: "text-green" },
  validation_passed: { icon: ShieldCheck, tone: "text-green" },
  validation_failed: { icon: XCircle, tone: "text-red" },
  review_required: { icon: AlertTriangle, tone: "text-violet" },
  awaiting_approval: { icon: CircleDot, tone: "text-amber" },
  committed: { icon: CheckCircle2, tone: "text-green" },
  rolled_back: { icon: RotateCcw, tone: "text-violet" },
  early_exit: { icon: Zap, tone: "text-green" },
  budget_exhausted: { icon: PauseCircle, tone: "text-amber" },
  run_failed: { icon: XCircle, tone: "text-red" },
};

export function PhaseBar({ steps, status }: { steps: StepEvent[]; status?: string | null }) {
  const reached = new Set(steps.map((s) => s.phase));
  const current = steps[steps.length - 1]?.phase;
  const done = status && !["running", "queued"].includes(status);
  return (
    <div className="flex items-center gap-1">
      {PHASES.map((p, i) => {
        const on = reached.has(p);
        const active = !done && current === p;
        return (
          <div key={p} className="flex items-center gap-1">
            <div
              className={cn(
                "rounded-md border px-1.5 py-0.5 text-[10px] font-semibold tracking-wider transition-colors",
                active ? "border-cyan/50 bg-cyan/15 text-cyan" : on ? "border-line-2 bg-raised text-text" : "border-line bg-panel text-faint",
              )}
            >
              {p}
            </div>
            {i < PHASES.length - 1 && <div className={cn("h-px w-3", on ? "bg-line-2" : "bg-line")} />}
          </div>
        );
      })}
    </div>
  );
}

export function StepTimeline({ steps, live, max }: { steps: StepEvent[]; live?: boolean; max?: number }) {
  const [open, setOpen] = useState<string | null>(null);
  const shown = max ? steps.slice(-max) : steps;
  return (
    <div className="relative">
      <div className="absolute bottom-2 left-[11px] top-2 w-px bg-line" />
      <AnimatePresence initial={false}>
        {shown.map((s) => {
          const k = KIND[s.kind] ?? { icon: CircleDot, tone: "text-muted" };
          const Icon = k.icon;
          const isOpen = open === s.id;
          return (
            <motion.div
              key={s.id}
              initial={{ opacity: 0, x: -6 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.25 }}
              className="relative flex gap-3 py-1.5"
            >
              <div className="relative z-10 mt-0.5 flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full border border-line bg-panel">
                <Icon className={cn("h-3 w-3", k.tone)} />
              </div>
              <div className="min-w-0 flex-1">
                <button onClick={() => setOpen(isOpen ? null : s.id)} className="w-full cursor-pointer text-left">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[12.5px] text-text">{s.title}</span>
                    <span className="shrink-0 text-[10px] text-faint">
                      {s.durationMs !== null ? fmtMs(s.durationMs) + " · " : ""}
                      {new Date(s.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-[10px] text-faint">
                    <span className="tracking-wider">{s.phase}</span>
                    {s.model && <span className="mono rounded border border-cyan/25 bg-cyan/5 px-1 text-cyan/90">{s.model}</span>}
                  </div>
                </button>
                {isOpen && s.detail != null && (
                  <pre className="mono mt-1.5 max-h-64 overflow-auto rounded-md border border-line bg-panel-2 p-2 text-[10.5px] text-muted">
                    {JSON.stringify(s.detail, null, 2)}
                  </pre>
                )}
              </div>
            </motion.div>
          );
        })}
      </AnimatePresence>
      {live && (
        <div className="relative flex items-center gap-3 py-1.5 text-[12px] text-cyan">
          <div className="relative z-10 flex h-[22px] w-[22px] items-center justify-center rounded-full border border-cyan/40 bg-cyan/10">
            <span className="h-1.5 w-1.5 animate-ping rounded-full bg-cyan" />
          </div>
          streaming live events…
        </div>
      )}
      {!steps.length && !live && <div className="py-4 text-center text-xs text-faint">No events yet.</div>}
    </div>
  );
}
