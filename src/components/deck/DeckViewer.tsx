"use client";
/** Slide-deck viewer: thumbnails, current slide, speaker notes, keyboard navigation, present mode. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Maximize2, StickyNote } from "lucide-react";
import { parseDeck } from "@/lib/artifacts/deck";
import { cn } from "@/lib/utils";
import { SlideView } from "./SlideView";

export function DeckViewer({ markdown }: { markdown: string }) {
  const deck = useMemo(() => parseDeck(markdown), [markdown]);
  const [i, setI] = useState(0);
  const [presenting, setPresenting] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const total = deck.slides.length;
  const go = useCallback((d: number) => setI((x) => Math.max(0, Math.min(total - 1, x + d))), [total]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
      if (e.key === "ArrowRight" || e.key === "PageDown" || (presenting && e.key === " ")) go(1);
      if (e.key === "ArrowLeft" || e.key === "PageUp") go(-1);
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [go, presenting]);
  useEffect(() => {
    const f = () => setPresenting(document.fullscreenElement === stage.current);
    document.addEventListener("fullscreenchange", f);
    return () => document.removeEventListener("fullscreenchange", f);
  }, []);

  if (!total) return <div className="rounded-lg border border-line p-8 text-center text-[13px] text-muted">This deck has no slides.</div>;
  const slide = deck.slides[Math.min(i, total - 1)];

  return (
    <div className="grid gap-4 lg:grid-cols-[180px_1fr]">
      <div className="order-2 flex gap-2 overflow-x-auto lg:order-1 lg:max-h-[640px] lg:flex-col lg:overflow-y-auto lg:pr-1">
        {deck.slides.map((s, k) => (
          <button key={k} onClick={() => setI(k)} className={cn("group flex shrink-0 cursor-pointer items-start gap-2 text-left", "w-[160px] lg:w-full")}>
            <span className={cn("w-4 pt-1 text-right text-[11px]", k === i ? "font-semibold text-text" : "text-faint")}>{k + 1}</span>
            <span className={cn("block flex-1 overflow-hidden rounded-md border-2", k === i ? "border-text" : "border-line group-hover:border-line-2")}>
              <SlideView slide={s} deckTitle={deck.title} n={k + 1} total={total} />
            </span>
          </button>
        ))}
      </div>
      <div className="order-1 min-w-0 lg:order-2">
        <div ref={stage} className={cn("relative", presenting && "flex items-center justify-center bg-black")}>
          <div className={cn("overflow-hidden rounded-lg border border-line shadow-[0_2px_10px_rgba(0,0,0,0.06)]", presenting && "w-full max-w-[min(100vw,177.78vh)] rounded-none border-0")}>
            <SlideView key={i} slide={slide} deckTitle={deck.title} n={i + 1} total={total} animate />
          </div>
          {presenting && (
            <div className="absolute bottom-4 right-6 text-[13px] text-white/60">
              {i + 1} / {total} · ← → to navigate · Esc to exit
            </div>
          )}
        </div>
        <div className="mt-3 flex items-center justify-between">
          <div className="flex items-center gap-1">
            <button onClick={() => go(-1)} disabled={i === 0} className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-line-2 hover:bg-raised disabled:opacity-30" aria-label="Previous slide">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="w-16 text-center text-[12.5px] tabular-nums text-muted">
              {i + 1} / {total}
            </span>
            <button onClick={() => go(1)} disabled={i === total - 1} className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-line-2 hover:bg-raised disabled:opacity-30" aria-label="Next slide">
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
          <button onClick={() => stage.current?.requestFullscreen?.()} className="flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-text px-3.5 text-[12.5px] font-medium text-white hover:bg-[#27272a]">
            <Maximize2 className="h-3.5 w-3.5" /> Present
          </button>
        </div>
        {slide.notes && (
          <div className="mt-3 rounded-lg border border-line bg-panel-2 px-4 py-3 text-[13px] text-muted">
            <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">
              <StickyNote className="h-3 w-3" /> Speaker notes
            </div>
            {slide.notes}
          </div>
        )}
      </div>
    </div>
  );
}
