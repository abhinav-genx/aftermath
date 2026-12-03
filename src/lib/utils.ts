import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const fmtNum = (n: number | null | undefined) =>
  n === null || n === undefined || Number.isNaN(n) ? "—" : Math.round(n).toLocaleString("en-US");
export const fmtUsd = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : n === 0 ? "$0.00" : n < 0.01 ? `$${n.toFixed(5)}` : `$${n.toFixed(4)}`;
export const fmtMs = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(1)} s`;
export const fmtPct = (n: number | null | undefined, d = 0) => (n === null || n === undefined ? "N/A" : `${n.toFixed(d)}%`);

export function timeAgo(iso: string | null | undefined) {
  if (!iso) return "—";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return `${Math.max(1, Math.round(s))}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

export type Tone = "neutral" | "violet" | "cyan" | "amber" | "green" | "red" | "blue";

export const IMPACT_META: Record<string, { label: string; tone: Tone; hex: string }> = {
  requires_update: { label: "Requires update", tone: "amber", hex: "#b45309" },
  possibly_affected: { label: "Possibly affected", tone: "blue", hex: "#1d4ed8" },
  requires_review: { label: "Requires review", tone: "violet", hex: "#0a0a0a" },
  already_synchronized: { label: "Synchronized", tone: "green", hex: "#15803d" },
  blocked_conflict: { label: "Blocked: conflict", tone: "red", hex: "#b91c1c" },
  unaffected: { label: "Unaffected", tone: "neutral", hex: "#8b8b94" },
};

export const STATUS_META: Record<string, { label: string; tone: Tone }> = {
  queued: { label: "Queued", tone: "neutral" },
  running: { label: "Running", tone: "cyan" },
  awaiting_approval: { label: "Awaiting approval", tone: "amber" },
  committed: { label: "Committed", tone: "green" },
  partially_committed: { label: "Partially committed", tone: "amber" },
  completed: { label: "Completed", tone: "green" },
  failed: { label: "Failed", tone: "red" },
  paused_budget: { label: "Paused · budget", tone: "amber" },
  rolled_back: { label: "Rolled back", tone: "violet" },
  conflict: { label: "Conflict", tone: "red" },
  verified: { label: "Verified", tone: "green" },
  review: { label: "Needs review", tone: "violet" },
  approved: { label: "Approved", tone: "cyan" },
  rejected: { label: "Rejected", tone: "neutral" },
  applied: { label: "Applied", tone: "green" },
  proposed: { label: "Proposed", tone: "neutral" },
  superseded: { label: "Superseded", tone: "neutral" },
};

export const ORIGIN_META: Record<string, { label: string; tone: Tone; hint: string }> = {
  fixture: { label: "fixture", tone: "neutral", hint: "Hand-written demo fixture — not produced by Gemini" },
  gemini: { label: "gemini", tone: "violet", hint: "Extracted / established by Gemini with evidence" },
  heuristic: { label: "heuristic", tone: "amber", hint: "Regex heuristic used when Gemini is not configured" },
  system: { label: "system", tone: "neutral", hint: "Structural node created by AfterMath" },
  deterministic: { label: "deterministic", tone: "green", hint: "Computed deterministically" },
};
