/**
 * PowerPoint export (pptxgenjs). Always built from the deck's CURRENT version, so a downloaded
 * .pptx reflects every synchronised update. Charts are native, editable PowerPoint charts.
 */
import PptxGenJS from "pptxgenjs";
import { parseDeck, plain, runs, type Slide } from "./deck";

const INK = "0A0A0A";
const MUTED = "52525B";
const FAINT = "8B8B94";
const LINE = "E4E4E7";
const FONT = "Arial";
const W = 13.333;
const H = 7.5;

type PSlide = ReturnType<PptxGenJS["addSlide"]>;

function richRuns(text: string, base: Record<string, unknown>) {
  return runs(text).map((r) => ({ text: r.text, options: { ...base, bold: r.bold || (base.bold as boolean) } }));
}

function header(s: PSlide, slide: Slide) {
  s.addText(plain(slide.title), { x: 0.6, y: 0.4, w: W - 1.2, h: 0.85, fontFace: FONT, fontSize: 28, bold: true, color: INK, valign: "middle", margin: 0 });
  s.addShape("line", { x: 0.6, y: 1.32, w: W - 1.2, h: 0, line: { color: LINE, width: 1 } });
}

function footer(s: PSlide, deckTitle: string, n: number, total: number) {
  s.addText(plain(deckTitle), { x: 0.6, y: H - 0.5, w: 8, h: 0.3, fontFace: FONT, fontSize: 9, color: FAINT, margin: 0 });
  s.addText(`${n} / ${total}`, { x: W - 2.1, y: H - 0.5, w: 1.5, h: 0.3, fontFace: FONT, fontSize: 9, color: FAINT, align: "right", margin: 0 });
}

function bullets(s: PSlide, items: string[], box: { x: number; y: number; w: number; h: number }, size = 18, color = INK) {
  if (!items.length) return;
  const paras = items.flatMap((b, i) =>
    richRuns(b, { fontFace: FONT, fontSize: size, color, bullet: { indent: 18 }, paraSpaceAfter: 10, breakLine: i < items.length - 1 }).map((r, j, arr) =>
      j === arr.length - 1 ? r : { ...r, options: { ...r.options, breakLine: false } },
    ),
  );
  s.addText(paras, { ...box, valign: "top", margin: 0.05 });
}

export async function buildPptx(markdown: string, meta: { author?: string; company?: string } = {}): Promise<Buffer> {
  const deck = parseDeck(markdown);
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  pptx.title = deck.title;
  pptx.author = meta.author ?? "AfterMath";
  pptx.company = meta.company ?? "AfterMath";
  pptx.subject = "Generated with Google Gemini · kept in sync by AfterMath";

  const total = deck.slides.length;
  deck.slides.forEach((slide, i) => {
    const s = pptx.addSlide();
    const n = i + 1;
    if (slide.layout === "title" || slide.layout === "closing") {
      s.background = { color: INK };
      s.addText(plain(slide.title), { x: 0.9, y: slide.layout === "title" ? 2.4 : 1.2, w: W - 1.8, h: 1.4, fontFace: FONT, fontSize: 40, bold: true, color: "FFFFFF", margin: 0 });
      const sub = slide.layout === "title" ? [...slide.paragraphs, ...slide.bullets] : [];
      if (sub.length) s.addText(plain(sub.join("  ·  ")), { x: 0.9, y: 3.9, w: W - 1.8, h: 1, fontFace: FONT, fontSize: 18, color: "D4D4D8", margin: 0, valign: "top" });
      if (slide.layout === "closing") bullets(s, [...slide.bullets, ...slide.paragraphs], { x: 0.9, y: 2.8, w: W - 1.8, h: 3.6 }, 20, "FFFFFF");
      s.addText(plain(deck.title), { x: 0.9, y: H - 0.6, w: 9, h: 0.3, fontFace: FONT, fontSize: 10, color: "A1A1AA", margin: 0 });
    } else {
      s.background = { color: "FFFFFF" };
      header(s, slide);
      if (slide.layout === "metrics") {
        const m = slide.metrics.slice(0, 8);
        const perRow = m.length <= 4 ? m.length || 1 : 4;
        const cardW = (W - 1.2 - (perRow - 1) * 0.3) / perRow;
        const rows = Math.ceil(m.length / perRow);
        const cardH = rows > 1 ? 1.9 : 2.4;
        m.forEach((metric, k) => {
          const x = 0.6 + (k % perRow) * (cardW + 0.3);
          const y = 1.8 + Math.floor(k / perRow) * (cardH + 0.3);
          s.addShape("rect", { x, y, w: cardW, h: cardH, fill: { color: "FAFAFA" }, line: { color: LINE, width: 1 } });
          s.addText(plain(metric.value), { x: x + 0.25, y: y + 0.3, w: cardW - 0.5, h: cardH * 0.5, fontFace: FONT, fontSize: rows > 1 ? 28 : 34, bold: true, color: INK, margin: 0, valign: "middle", fit: "shrink" });
          s.addText(plain(metric.label), { x: x + 0.25, y: y + cardH * 0.62, w: cardW - 0.5, h: cardH * 0.3, fontFace: FONT, fontSize: 13, color: MUTED, margin: 0, valign: "top" });
        });
        bullets(s, [...slide.bullets, ...slide.paragraphs], { x: 0.6, y: 1.8 + rows * (cardH + 0.3) + 0.1, w: W - 1.2, h: 1.4 }, 15);
      } else if (slide.layout === "chart" && slide.chart && slide.chart.series.some((p) => p.amount !== null)) {
        const pts = slide.chart.series.filter((p) => p.amount !== null);
        const side = [...slide.bullets, ...slide.paragraphs];
        const chartW = side.length ? 8 : W - 1.2;
        const type = ({ bar: "bar", line: "line", pie: "pie", doughnut: "doughnut" } as const)[slide.chart.type];
        const round = slide.chart.type === "pie" || slide.chart.type === "doughnut";
        s.addChart(type, [{ name: slide.chart.title || plain(slide.title), labels: pts.map((p) => p.label), values: pts.map((p) => p.amount as number) }], {
          x: 0.6,
          y: 1.6,
          w: chartW,
          h: H - 2.5,
          chartColors: round ? ["0A0A0A", "52525B", "8B8B94", "A1A1AA", "D4D4D8", "3F3F46"] : ["0A0A0A"],
          showTitle: !!slide.chart.title,
          title: slide.chart.title,
          titleFontFace: FONT,
          titleFontSize: 13,
          titleColor: MUTED,
          showValue: !round,
          showPercent: round,
          showLegend: round,
          legendPos: "r",
          legendFontFace: FONT,
          dataLabelFontFace: FONT,
          dataLabelFontSize: 11,
          dataLabelColor: INK,
          dataLabelFormatCode: "#,##0",
          valAxisLabelFormatCode: "#,##0",
          valAxisLabelFontFace: FONT,
          valAxisLabelFontSize: 10,
          valAxisLabelColor: MUTED,
          catAxisLabelFontFace: FONT,
          catAxisLabelFontSize: 11,
          catAxisLabelColor: INK,
          valGridLine: { color: LINE, style: "solid", size: 0.5 },
          lineSize: 3,
          lineDataSymbolSize: 8,
          barGapWidthPct: 60,
        });
        if (side.length) bullets(s, side, { x: 8.9, y: 1.8, w: W - 9.5, h: H - 2.8 }, 15);
        // exact values as text (PowerPoint number formats cannot show ₹/lakh styles)
        s.addText(pts.map((p) => `${p.label}: ${p.display}`).join("   ·   "), { x: 0.6, y: H - 0.85, w: W - 1.2, h: 0.3, fontFace: FONT, fontSize: 10, color: MUTED, margin: 0 });
      } else if (slide.layout === "quote") {
        const q = slide.bullets[0] ?? slide.paragraphs[0] ?? "";
        s.addText(`“${plain(q)}”`, { x: 1.2, y: 2.1, w: W - 2.4, h: 2.6, fontFace: FONT, fontSize: 30, bold: true, color: INK, align: "center", valign: "middle" });
        bullets(s, slide.bullets.slice(1), { x: 1.2, y: 5, w: W - 2.4, h: 1.2 }, 15);
      } else {
        bullets(s, [...slide.bullets, ...slide.paragraphs], { x: 0.6, y: 1.7, w: W - 1.2, h: H - 2.5 }, 20);
      }
      footer(s, deck.title, n, total);
    }
    if (slide.notes) s.addNotes(plain(slide.notes));
  });
  if (!total) {
    const s = pptx.addSlide();
    s.addText(deck.title || "Empty deck", { x: 0.6, y: 3, w: W - 1.2, h: 1, fontSize: 32, bold: true, fontFace: FONT });
  }
  const out = (await pptx.write({ outputType: "nodebuffer" })) as Buffer;
  return out;
}
