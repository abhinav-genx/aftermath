"use client";
/**
 * Chart primitives. Monochrome palette on a white surface:
 *   baseline = #a1a1aa (grey), AfterMath = #0a0a0a (black) — distinguishable without colour vision.
 * Thin bars, 4px rounded data ends, recessive axes, hover tooltips, values in text ink.
 */
import { Bar, BarChart, CartesianGrid, Cell, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export const SERIES = { baseline: "#a1a1aa", aftermath: "#0a0a0a", single: "#0a0a0a" } as const;

const axisTick = { fill: "#52525b", fontSize: 11 };

function TipBox({ active, payload, format }: { active?: boolean; payload?: { payload: { name: string; value: number | null; color: string } }[]; format: (n: number) => string }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="rounded-md border border-line-2 bg-raised px-2.5 py-1.5 text-[11px] shadow-lg">
      <div className="flex items-center gap-1.5 text-muted">
        <span className="h-2 w-2 rounded-sm" style={{ background: p.color }} />
        {p.name}
      </div>
      <div className="mono mt-0.5 text-text">{p.value === null ? "N/A" : format(p.value)}</div>
    </div>
  );
}

/** Two-bar comparison (baseline vs AfterMath) for one metric — used as small multiples. */
export function ComparisonBars({
  title,
  baseline,
  aftermath,
  format,
  lowerIsBetter = true,
}: {
  title: string;
  baseline: number | null;
  aftermath: number | null;
  format: (n: number) => string;
  lowerIsBetter?: boolean;
}) {
  const data = [
    { name: "Baseline", value: baseline, color: SERIES.baseline },
    { name: "AfterMath", value: aftermath, color: SERIES.aftermath },
  ];
  const both = baseline !== null && aftermath !== null;
  let delta: string | null = null;
  if (both && baseline! > 0) {
    const r = (aftermath! - baseline!) / baseline!;
    const better = lowerIsBetter ? r < 0 : r > 0;
    delta = `${r > 0 ? "+" : ""}${(r * 100).toFixed(0)}%`;
    delta = `${delta} ${better ? "better" : r === 0 ? "" : "worse"}`.trim();
  }
  return (
    <div className="rounded-lg border border-line bg-panel-2 p-3">
      <div className="flex items-baseline justify-between gap-2">
        <div className="text-[11px] font-medium uppercase tracking-wider text-faint">{title}</div>
        {delta && <div className="mono text-[11px] text-muted">{delta}</div>}
      </div>
      <div className="mt-2 h-[86px]">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data.map((d) => ({ ...d, v: d.value ?? 0 }))} layout="vertical" margin={{ top: 0, right: 64, bottom: 0, left: 0 }} barCategoryGap={8}>
            <XAxis type="number" hide domain={[0, "dataMax"]} />
            <YAxis type="category" dataKey="name" width={70} tick={axisTick} axisLine={false} tickLine={false} />
            <Tooltip cursor={{ fill: "rgba(0,0,0,0.04)" }} content={<TipBox format={format} />} />
            <Bar dataKey="v" radius={[0, 4, 4, 0]} maxBarSize={18} isAnimationActive={false}>
              {data.map((d) => (
                <Cell key={d.name} fill={d.color} />
              ))}
              <LabelList
                dataKey="value"
                position="right"
                formatter={(v: unknown) => (v === null || v === undefined ? "N/A" : format(Number(v)))}
                style={{ fill: "#0a0a0a", fontSize: 11, fontFamily: "var(--font-geist-mono)" }}
              />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/** Single-series horizontal bars (magnitude by category). */
export function CategoryBars({ data, format, height = 180 }: { data: { name: string; value: number }[]; format: (n: number) => string; height?: number }) {
  const rows = data.map((d) => ({ ...d, color: SERIES.single }));
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 48, bottom: 4, left: 0 }} barCategoryGap={10}>
          <CartesianGrid horizontal={false} stroke="#e4e4e7" />
          <XAxis type="number" tick={axisTick} axisLine={false} tickLine={false} allowDecimals={false} />
          <YAxis type="category" dataKey="name" width={110} tick={axisTick} axisLine={false} tickLine={false} />
          <Tooltip cursor={{ fill: "rgba(0,0,0,0.04)" }} content={<TipBox format={format} />} />
          <Bar dataKey="value" fill={SERIES.single} radius={[0, 4, 4, 0]} maxBarSize={16} isAnimationActive={false}>
            <LabelList dataKey="value" position="right" formatter={(v: unknown) => format(Number(v))} style={{ fill: "#0a0a0a", fontSize: 11 }} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function SeriesLegend() {
  return (
    <div className="flex items-center gap-4 text-[11px] text-muted">
      <span className="flex items-center gap-1.5">
        <span className="h-2.5 w-2.5 rounded-sm" style={{ background: SERIES.baseline }} /> Baseline (full workspace → Gemini)
      </span>
      <span className="flex items-center gap-1.5">
        <span className="h-2.5 w-2.5 rounded-sm" style={{ background: SERIES.aftermath }} /> AfterMath (graph-routed)
      </span>
    </div>
  );
}
