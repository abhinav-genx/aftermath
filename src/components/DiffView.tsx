"use client";
import { diffLines, diffWordsWithSpace } from "diff";
import { useMemo } from "react";
import { cn } from "@/lib/utils";

type Row = { kind: "ctx" | "del" | "add" | "gap"; text: string; words?: { value: string; hl: boolean }[]; oldNo?: number; newNo?: number };

/** Git-style red/green diff with word-level highlights inside changed lines. */
export function DiffView({ original, replacement, context = 2, className }: { original: string; replacement: string; context?: number; className?: string }) {
  const rows = useMemo(() => buildRows(original, replacement, context), [original, replacement, context]);
  if (original === replacement)
    return <div className={cn("rounded-lg border border-line bg-panel-2 px-3 py-2 text-xs text-faint", className)}>No textual change.</div>;
  return (
    <div className={cn("mono overflow-x-auto rounded-lg border border-line bg-panel text-[12px] leading-[1.6]", className)}>
      {rows.map((r, i) =>
        r.kind === "gap" ? (
          <div key={i} className="border-y border-line/60 bg-panel-2/60 px-3 py-0.5 text-[10px] text-faint">⋯</div>
        ) : (
          <div
            key={i}
            className={cn(
              "flex whitespace-pre-wrap",
              r.kind === "del" && "bg-red/[0.05]",
              r.kind === "add" && "bg-green/[0.05]",
            )}
          >
            <span className="w-8 shrink-0 select-none pr-2 text-right text-faint/70">{r.kind === "add" ? "" : r.oldNo}</span>
            <span className="w-8 shrink-0 select-none pr-2 text-right text-faint/70">{r.kind === "del" ? "" : r.newNo}</span>
            <span className={cn("w-4 shrink-0 select-none", r.kind === "del" ? "text-red" : r.kind === "add" ? "text-green" : "text-faint")}>
              {r.kind === "del" ? "−" : r.kind === "add" ? "+" : " "}
            </span>
            <span className="min-w-0 flex-1 pr-3">
              {r.words
                ? r.words.map((w, j) => (
                    <span
                      key={j}
                      className={cn(
                        w.hl && r.kind === "del" && "rounded-sm bg-red/15 text-red line-through decoration-red/50",
                        w.hl && r.kind === "add" && "rounded-sm bg-green/15 text-green",
                        !w.hl && r.kind !== "ctx" && "text-text",
                      )}
                    >
                      {w.value}
                    </span>
                  ))
                : <span className="text-muted">{r.text}</span>}
            </span>
          </div>
        ),
      )}
    </div>
  );
}

function buildRows(a: string, b: string, context: number): Row[] {
  const parts = diffLines(a, b);
  const raw: Row[] = [];
  let oldNo = 1,
    newNo = 1;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const lines = p.value.replace(/\n$/, "").split("\n");
    if (p.removed && parts[i + 1]?.added) {
      const added = parts[i + 1].value.replace(/\n$/, "").split("\n");
      const words = diffWordsWithSpace(p.value, parts[i + 1].value);
      const del = words.filter((w) => !w.added).map((w) => ({ value: w.value, hl: !!w.removed }));
      const add = words.filter((w) => !w.removed).map((w) => ({ value: w.value, hl: !!w.added }));
      raw.push({ kind: "del", text: p.value, words: trimNl(del), oldNo });
      raw.push({ kind: "add", text: parts[i + 1].value, words: trimNl(add), newNo });
      oldNo += lines.length;
      newNo += added.length;
      i++;
      continue;
    }
    for (const l of lines) {
      if (p.removed) raw.push({ kind: "del", text: l, words: [{ value: l, hl: true }], oldNo: oldNo++ });
      else if (p.added) raw.push({ kind: "add", text: l, words: [{ value: l, hl: true }], newNo: newNo++ });
      else raw.push({ kind: "ctx", text: l, oldNo: oldNo++, newNo: newNo++ });
    }
  }
  // collapse unchanged context
  const keep = raw.map((r, i) => r.kind !== "ctx" || raw.slice(Math.max(0, i - context), i + context + 1).some((x) => x.kind !== "ctx"));
  const out: Row[] = [];
  raw.forEach((r, i) => {
    if (keep[i]) out.push(r);
    else if (out[out.length - 1]?.kind !== "gap") out.push({ kind: "gap", text: "" });
  });
  return out;
}

function trimNl(ws: { value: string; hl: boolean }[]) {
  if (ws.length) ws[ws.length - 1] = { ...ws[ws.length - 1], value: ws[ws.length - 1].value.replace(/\n$/, "") };
  return ws;
}
