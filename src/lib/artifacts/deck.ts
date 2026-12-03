/**
 * Slide-deck format. A deck is stored as structured Markdown so the existing sync pipeline
 * (sections, bound values, patches, verification, versions) works on it unchanged:
 *
 *   # Deck title
 *
 *   ## Slide title                     ← one section per slide (no other headings inside)
 *   <!-- layout: chart -->             ← title | bullets | metrics | chart | quote | closing
 *   - bullet text
 *   - **Metric label**: ₹6,99,000      ← metrics layout
 *   ```chart
 *   {"type":"bar","title":"Revenue","series":[{"label":"MRR","value":"₹6,99,000"}]}
 *   ```
 *   > Notes: speaker notes
 *
 * Chart values are display strings (e.g. "₹5,988,000"), so the deterministic literal patcher
 * updates them like any other bound value and charts re-draw from the new numbers.
 * This module is pure (no Node APIs) and is shared by the server and the browser.
 */
import { extractValues } from "../core/values";

export const LAYOUTS = ["title", "bullets", "metrics", "chart", "quote", "closing"] as const;
export type SlideLayout = (typeof LAYOUTS)[number];
export const CHART_TYPES = ["bar", "line", "pie", "doughnut"] as const;
export type ChartType = (typeof CHART_TYPES)[number];

export interface ChartPoint {
  label: string;
  display: string;
  amount: number | null;
}
export interface SlideChart {
  type: ChartType;
  title: string;
  series: ChartPoint[];
}
export interface Slide {
  index: number;
  title: string;
  layout: SlideLayout;
  bullets: string[];
  metrics: { label: string; value: string }[];
  chart: SlideChart | null;
  paragraphs: string[];
  notes: string;
  /** chart block present but not parseable */
  chartError?: string;
}
export interface Deck {
  title: string;
  slides: Slide[];
}

const SLIDE_HEADING = /^##\s+(.+?)\s*$/;
const LAYOUT_RE = /^<!--\s*layout:\s*([a-z_]+)\s*-->$/i;
const METRIC_RE = /^\*\*(.+?)\*\*\s*[:—–-]\s*(.+)$/;

export function parseChart(json: string): SlideChart {
  const raw = JSON.parse(json) as { type?: string; title?: string; series?: { label?: unknown; value?: unknown }[] };
  const type = (CHART_TYPES as readonly string[]).includes(String(raw.type)) ? (raw.type as ChartType) : "bar";
  const series = (Array.isArray(raw.series) ? raw.series : []).slice(0, 12).map((p) => {
    const display = String(p.value ?? "");
    const lit = extractValues(display)[0];
    const n = lit ? lit.amount : Number(display.replace(/[^\d.-]/g, ""));
    return { label: String(p.label ?? ""), display, amount: Number.isFinite(n) ? n : null };
  });
  return { type, title: String(raw.title ?? ""), series };
}

export function parseDeck(md: string): Deck {
  const lines = md.replace(/\r/g, "").split("\n");
  let title = "";
  const slides: Slide[] = [];
  let cur: Slide | null = null;
  let inChart = false;
  let chartBuf: string[] = [];
  let inNotes = false;

  const finishChart = () => {
    if (!cur) return;
    try {
      cur.chart = parseChart(chartBuf.join("\n"));
    } catch (e) {
      cur.chartError = String((e as Error).message);
    }
    chartBuf = [];
  };

  for (const line of lines) {
    const t = line.trim();
    if (inChart) {
      if (t.startsWith("```")) {
        inChart = false;
        finishChart();
      } else chartBuf.push(line);
      continue;
    }
    if (!title && /^#\s+/.test(t)) {
      title = t.replace(/^#\s+/, "");
      continue;
    }
    const h = SLIDE_HEADING.exec(t);
    if (h) {
      cur = { index: slides.length, title: h[1].replace(/^Slide\s+\d+\s*[·:.-]\s*/i, ""), layout: "bullets", bullets: [], metrics: [], chart: null, paragraphs: [], notes: "" };
      slides.push(cur);
      inNotes = false;
      continue;
    }
    if (!cur) continue;
    const lay = LAYOUT_RE.exec(t);
    if (lay) {
      if ((LAYOUTS as readonly string[]).includes(lay[1].toLowerCase())) cur.layout = lay[1].toLowerCase() as SlideLayout;
      continue;
    }
    if (/^```chart\b/i.test(t)) {
      inChart = true;
      chartBuf = [];
      continue;
    }
    if (/^>\s*notes?:/i.test(t)) {
      inNotes = true;
      cur.notes = t.replace(/^>\s*notes?:\s*/i, "");
      continue;
    }
    if (inNotes && t.startsWith(">")) {
      cur.notes += " " + t.replace(/^>\s*/, "");
      continue;
    }
    inNotes = false;
    if (!t || t === "---") continue;
    if (/^[-*]\s+/.test(t)) {
      const item = t.replace(/^[-*]\s+/, "");
      const m = METRIC_RE.exec(item);
      if (cur.layout === "metrics" && m) cur.metrics.push({ label: m[1].trim(), value: m[2].trim() });
      else cur.bullets.push(item);
      continue;
    }
    if (t.startsWith("_") && t.endsWith("_") && /generated with/i.test(t)) continue; // footer line
    cur.paragraphs.push(t);
  }
  if (inChart) finishChart();
  return { title, slides };
}

/** Strip inline markdown for plain-text renderers (PowerPoint). */
export function plain(s: string): string {
  return s
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/(?<![*\w])\*(?!\s)(.+?)\*(?!\w)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
}

/** Split inline markdown into bold / regular runs (for rich renderers). */
export function runs(s: string): { text: string; bold: boolean }[] {
  const out: { text: string; bold: boolean }[] = [];
  const re = /\*\*(.+?)\*\*/g;
  let last = 0;
  for (const m of s.matchAll(re)) {
    if (m.index! > last) out.push({ text: plain(s.slice(last, m.index)), bold: false });
    out.push({ text: plain(m[1]), bold: true });
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push({ text: plain(s.slice(last)), bold: false });
  return out.filter((r) => r.text);
}

/** Check that every chart block in a slide section is still valid JSON (used by patch validation). */
export function chartBlocksValid(text: string): string | null {
  const re = /```chart\s*\n([\s\S]*?)```/g;
  for (const m of text.matchAll(re)) {
    try {
      const c = JSON.parse(m[1]) as { series?: unknown };
      if (!Array.isArray(c.series)) return "chart has no series array";
    } catch (e) {
      return `chart JSON is invalid: ${(e as Error).message}`;
    }
  }
  return null;
}

export interface DeckSlideSpec {
  layout: SlideLayout;
  title: string;
  bullets: string[];
  metrics: { label: string; value: string }[];
  chart: { type: string; title: string; series: { label: string; value: string }[] };
  notes: string;
}

/** Turn one generated slide spec into the Markdown template for that slide (placeholders intact). */
export function slideTemplate(s: DeckSlideSpec, subtitle?: string): string {
  const layout: SlideLayout = (LAYOUTS as readonly string[]).includes(s.layout) ? s.layout : "bullets";
  const title = s.title.replace(/\n/g, " ").replace(/^#+\s*/, "").trim() || "Untitled";
  const out = [`## ${title}`, `<!-- layout: ${layout} -->`];
  if (layout === "title" && subtitle) out.push(subtitle.replace(/\n/g, " "));
  if (layout === "metrics") for (const m of s.metrics.slice(0, 8)) out.push(`- **${m.label.replace(/\*/g, "")}**: ${m.value}`);
  if (layout === "chart" && s.chart && s.chart.type !== "none" && s.chart.series.length) {
    const chart = {
      type: (CHART_TYPES as readonly string[]).includes(s.chart.type) ? s.chart.type : "bar",
      title: s.chart.title,
      series: s.chart.series.slice(0, 8).map((p) => ({ label: p.label, value: p.value })),
    };
    out.push("```chart", JSON.stringify(chart), "```");
  }
  for (const b of s.bullets.slice(0, 7)) out.push(`- ${b.replace(/\n/g, " ")}`);
  if (s.notes.trim()) out.push(`> Notes: ${s.notes.replace(/\n/g, " ").trim()}`);
  return out.join("\n");
}
