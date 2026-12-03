"use client";
/**
 * In-app slide renderer. Slides are laid out on a fixed 1280×720 canvas and scaled to fit, so
 * thumbnails, the viewer and presentation mode all look identical (and match the .pptx export).
 */
import { useEffect, useRef, useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { runs, type Slide } from "@/lib/artifacts/deck";
import { cn } from "@/lib/utils";

const W = 1280;
const H = 720;
const GREYS = ["#0a0a0a", "#52525b", "#8b8b94", "#a1a1aa", "#d4d4d8", "#3f3f46"];

function Rich({ text }: { text: string }) {
  return (
    <>
      {runs(text).map((r, i) =>
        r.bold ? (
          <b key={i} className="font-semibold">
            {r.text}
          </b>
        ) : (
          <span key={i}>{r.text}</span>
        ),
      )}
    </>
  );
}

function compact(n: number) {
  if (Math.abs(n) >= 1e7) return `${(n / 1e7).toFixed(1)} Cr`;
  if (Math.abs(n) >= 1e5) return `${(n / 1e5).toFixed(1)} L`;
  if (Math.abs(n) >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

function SlideChart({ slide, animate }: { slide: Slide; animate: boolean }) {
  const pts = (slide.chart?.series ?? []).filter((p) => p.amount !== null).map((p) => ({ label: p.label, value: p.amount as number, display: p.display }));
  if (!slide.chart || !pts.length) return <div className="flex h-full items-center justify-center text-[22px] text-[#8b8b94]">{slide.chartError ? "Chart data unavailable" : "No chart data"}</div>;
  const t = slide.chart.type;
  return (
    <div className="flex h-full flex-col">
      {slide.chart.title && <div className="mb-2 text-[20px] text-[#52525b]">{slide.chart.title}</div>}
      <div className="min-h-0 flex-1">
        <ResponsiveContainer width="100%" height="100%">
          {t === "pie" || t === "doughnut" ? (
            <PieChart>
              <Pie data={pts} dataKey="value" nameKey="label" innerRadius={t === "doughnut" ? "55%" : 0} outerRadius="85%" isAnimationActive={animate} stroke="#fff" strokeWidth={2} label={(p: { payload?: { label: string; display: string } }) => `${p.payload?.label}: ${p.payload?.display}`} labelLine={false} fontSize={18}>
                {pts.map((_, i) => (
                  <Cell key={i} fill={GREYS[i % GREYS.length]} />
                ))}
              </Pie>
              <Tooltip formatter={(_v, _n, p) => (p.payload as { display: string }).display} />
            </PieChart>
          ) : t === "line" ? (
            <LineChart data={pts} margin={{ top: 30, right: 30, left: 10, bottom: 10 }}>
              <CartesianGrid stroke="#e4e4e7" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 18, fill: "#0a0a0a" }} axisLine={{ stroke: "#d4d4d8" }} tickLine={false} />
              <YAxis tickFormatter={compact} tick={{ fontSize: 16, fill: "#52525b" }} axisLine={false} tickLine={false} width={80} />
              <Line type="monotone" dataKey="value" stroke="#0a0a0a" strokeWidth={4} dot={{ r: 7, fill: "#0a0a0a" }} isAnimationActive={animate}>
                <LabelList dataKey="display" position="top" fontSize={18} fill="#0a0a0a" />
              </Line>
            </LineChart>
          ) : (
            <BarChart data={pts} margin={{ top: 36, right: 20, left: 10, bottom: 10 }}>
              <CartesianGrid stroke="#e4e4e7" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 18, fill: "#0a0a0a" }} axisLine={{ stroke: "#d4d4d8" }} tickLine={false} />
              <YAxis tickFormatter={compact} tick={{ fontSize: 16, fill: "#52525b" }} axisLine={false} tickLine={false} width={80} />
              <Bar dataKey="value" fill="#0a0a0a" radius={[6, 6, 0, 0]} maxBarSize={140} isAnimationActive={animate}>
                <LabelList dataKey="display" position="top" fontSize={18} fill="#0a0a0a" />
              </Bar>
            </BarChart>
          )}
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function SlideCanvas({ slide, deckTitle, n, total, animate }: { slide: Slide; deckTitle: string; n: number; total: number; animate: boolean }) {
  if (slide.layout === "title" || slide.layout === "closing") {
    const sub = slide.layout === "title" ? [...slide.paragraphs, ...slide.bullets] : [];
    return (
      <div className="relative flex h-full w-full flex-col justify-center bg-[#0a0a0a] px-[90px] text-white">
        <div className={cn("font-bold leading-tight tracking-tight", slide.layout === "title" ? "text-[64px]" : "text-[52px]")}>{slide.title}</div>
        {sub.length > 0 && <div className="mt-6 text-[28px] text-[#d4d4d8]">{sub.join("  ·  ")}</div>}
        {slide.layout === "closing" && (
          <ul className="mt-10 space-y-4 text-[30px] text-white">
            {[...slide.bullets, ...slide.paragraphs].map((b, i) => (
              <li key={i} className="flex gap-4">
                <span className="mt-[16px] h-2.5 w-2.5 shrink-0 rounded-full bg-white" />
                <span>
                  <Rich text={b} />
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="absolute bottom-[40px] left-[90px] text-[16px] text-[#a1a1aa]">{deckTitle}</div>
      </div>
    );
  }
  const side = [...slide.bullets, ...slide.paragraphs];
  return (
    <div className="flex h-full w-full flex-col bg-white px-[60px] pb-[50px] pt-[40px] text-[#0a0a0a]">
      <div className="border-b border-[#e4e4e7] pb-5 text-[44px] font-bold leading-tight tracking-tight">{slide.title}</div>
      <div className="min-h-0 flex-1 pt-8">
        {slide.layout === "metrics" ? (
          <div className="flex h-full flex-col">
            <div className={cn("grid gap-6", slide.metrics.length <= 2 ? "grid-cols-2" : slide.metrics.length === 3 ? "grid-cols-3" : "grid-cols-4")}>
              {slide.metrics.slice(0, 8).map((m, i) => (
                <div key={i} className="rounded-xl border border-[#e4e4e7] bg-[#fafafa] px-7 py-8">
                  <div className="whitespace-nowrap font-bold tracking-tight" style={{ fontSize: metricSize(slide.metrics.slice(0, 8).map((x) => x.value), slide.metrics.length) }}>
                    {m.value}
                  </div>
                  <div className="mt-2 text-[22px] text-[#52525b]">
                    <Rich text={m.label} />
                  </div>
                </div>
              ))}
            </div>
            {side.length > 0 && (
              <ul className="mt-8 space-y-3 text-[24px]">
                {side.map((b, i) => (
                  <li key={i} className="flex gap-4">
                    <span className="mt-[14px] h-2 w-2 shrink-0 rounded-full bg-[#0a0a0a]" />
                    <Rich text={b} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : slide.layout === "chart" ? (
          <div className="flex h-full gap-10">
            <div className={cn("h-full", side.length ? "w-[65%]" : "w-full")}>
              <SlideChart slide={slide} animate={animate} />
            </div>
            {side.length > 0 && (
              <ul className="flex-1 space-y-5 pt-10 text-[24px]">
                {side.map((b, i) => (
                  <li key={i} className="flex gap-4">
                    <span className="mt-[14px] h-2 w-2 shrink-0 rounded-full bg-[#0a0a0a]" />
                    <span>
                      <Rich text={b} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : slide.layout === "quote" ? (
          <div className="flex h-full flex-col items-center justify-center px-16 text-center">
            <div className="text-[46px] font-bold leading-snug">“{side[0] ?? ""}”</div>
            {side.slice(1).map((b, i) => (
              <div key={i} className="mt-6 text-[24px] text-[#52525b]">
                <Rich text={b} />
              </div>
            ))}
          </div>
        ) : (
          <ul className="space-y-6 text-[30px] leading-snug">
            {side.map((b, i) => (
              <li key={i} className="flex gap-5">
                <span className="mt-[16px] h-2.5 w-2.5 shrink-0 rounded-full bg-[#0a0a0a]" />
                <span>
                  <Rich text={b} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex justify-between text-[15px] text-[#8b8b94]">
        <span>{deckTitle}</span>
        <span>
          {n} / {total}
        </span>
      </div>
    </div>
  );
}

/** A slide scaled to the width of its container (16:9). */
export function SlideView({ slide, deckTitle, n, total, animate = false, className }: { slide: Slide; deckTitle: string; n: number; total: number; animate?: boolean; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScale(el.clientWidth / W));
    ro.observe(el);
    setScale(el.clientWidth / W);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={ref} className={cn("relative w-full overflow-hidden", className)} style={{ aspectRatio: "16 / 9" }}>
      {scale > 0 && (
        <div className="absolute left-0 top-0 origin-top-left" style={{ width: W, height: H, transform: `scale(${scale})` }}>
          <SlideCanvas slide={slide} deckTitle={deckTitle} n={n} total={total} animate={animate} />
        </div>
      )}
    </div>
  );
}

/** Shrink headline numbers so the longest value fits its card (no truncated amounts). */
function metricSize(values: string[], count: number) {
  const inner = count <= 2 ? 470 : count === 3 ? 300 : 200; // card content width in slide px
  const longest = Math.max(4, ...values.map((v) => v.replace(/\*\*/g, "").length));
  return Math.max(24, Math.min(52, Math.floor(inner / (longest * 0.6))));
}
