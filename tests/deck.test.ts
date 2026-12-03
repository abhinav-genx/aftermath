import { describe, it, expect, beforeEach } from "vitest";
import JSZip from "jszip";
import { freshDb, scriptedLLM } from "./helpers";
import { seedNovaPay, applyDemoEdit } from "@/lib/demo/seed";
import { createArtifact, generateArtifact, getArtifact } from "@/lib/artifacts/generate";
import { chartBlocksValid, parseDeck, slideTemplate } from "@/lib/artifacts/deck";
import { buildPptx } from "@/lib/artifacts/pptx";
import { createRun, executeRun } from "@/lib/agent/orchestrator";
import { commitRun, decidePatches, listPatches } from "@/lib/agent/commit";
import { getDocument, getDocumentBySlug } from "@/lib/ingest/documents";
import { setLLMForTesting } from "@/lib/gemini/provider";

const WS = "default";
const none = { type: "none", title: "", series: [] };

function idOf(prompt: string, label: string) {
  const esc = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`- (\\S+) \\| [^|]+\\| ${esc} =`).exec(prompt);
  if (!m) throw new Error(`fact ${label} not in prompt`);
  return m[1];
}

function deckLLM() {
  return scriptedLLM({
    deck: (prompt) => {
      const price = idOf(prompt, "Pro monthly price");
      const mrr = idOf(prompt, "Monthly recurring revenue");
      const annual = idOf(prompt, "Annual subscription revenue");
      const subs = idOf(prompt, "Paying subscribers (Y1)");
      return {
        title: "NovaPay Board Update",
        subtitle: "FY2027 plan",
        slides: [
          { layout: "title", title: "NovaPay Board Update", bullets: [], metrics: [], chart: none, notes: "Welcome", sources: [] },
          { layout: "metrics", title: "Headline numbers", bullets: [], metrics: [{ label: "Price", value: `{{f:${price}}}` }, { label: "Subscribers", value: `{{f:${subs}}}` }], chart: none, notes: "", sources: [price, subs] },
          {
            layout: "chart",
            title: "Revenue outlook",
            bullets: [`Annual revenue reaches {{f:${annual}}} in year one`],
            metrics: [],
            chart: { type: "bar", title: "Revenue (₹)", series: [{ label: "MRR", value: `{{f:${mrr}}}` }, { label: "Annual", value: `{{f:${annual}}}` }] },
            notes: "Point at the annual bar",
            sources: [mrr, annual, price],
          },
          { layout: "closing", title: "Next steps", bullets: ["Approve the FY2027 plan"], metrics: [], chart: none, notes: "", sources: [] },
        ],
      };
    },
    patch: () => ({ edits: [], needs_human_review: false, no_change_needed: true, notes: "still accurate" }),
    tool: () => ({ text: "no decision" }),
  });
}

describe("slide decks", () => {
  beforeEach(() => {
    freshDb();
    setLLMForTesting(null);
    seedNovaPay(WS);
  });

  it("round-trips the deck format and validates chart blocks", () => {
    const md = ["# Deck", "", slideTemplate({ layout: "chart", title: "Rev", bullets: ["b1"], metrics: [], chart: { type: "line", title: "t", series: [{ label: "A", value: "₹4,99,000" }] }, notes: "n" })].join("\n");
    const d = parseDeck(md);
    expect(d.title).toBe("Deck");
    expect(d.slides[0].layout).toBe("chart");
    expect(d.slides[0].chart?.series[0]).toMatchObject({ label: "A", display: "₹4,99,000", amount: 499000 });
    expect(d.slides[0].bullets).toEqual(["b1"]);
    expect(d.slides[0].notes).toBe("n");
    expect(chartBlocksValid(md)).toBeNull();
    expect(chartBlocksValid(md.replace('"series":[', '"series":[{'))).toMatch(/invalid/);
  });

  it("generates a deck, keeps chart values bound, syncs them on change and exports a real .pptx", async () => {
    const llm = deckLLM();
    const sources = ["pricing-policy", "financial-projections"].map((s) => getDocumentBySlug(WS, s)!.id);
    const id = createArtifact({ workspaceId: WS, title: "Board update", instructions: "Board deck on pricing and revenue", sourceDocumentIds: sources, folderId: null, tier: "flash", policy: "review", createdBy: "t", kind: "deck" });
    await generateArtifact(id, llm);
    const a = getArtifact(id)!;
    expect(a.error ?? "").toBe("");
    const doc = getDocument(a.document_id!)!;
    expect(doc.file_format).toBe("pptx");
    let deck = parseDeck(doc.content);
    expect(deck.slides.map((s) => s.layout)).toEqual(["title", "metrics", "chart", "closing"]);
    expect(deck.slides[2].chart?.series.map((p) => p.amount)).toEqual([499000, 5988000]);

    // price change → chart data and metrics patched deterministically, JSON stays valid
    const ev = applyDemoEdit(WS).changeEvents[0];
    const runId = createRun(WS, [ev.id]);
    await executeRun(runId, llm);
    const deckPatches = listPatches(runId).filter((p) => p.document_id === doc.id);
    expect(deckPatches.length).toBeGreaterThanOrEqual(2);
    expect(deckPatches.every((p) => p.method === "deterministic" && p.status === "verified")).toBe(true);
    decidePatches(runId, { patchIds: deckPatches.map((p) => p.id), decision: "approve" });
    commitRun(runId);
    deck = parseDeck(getDocument(doc.id)!.content);
    expect(deck.slides[1].metrics.find((m) => m.label === "Price")?.value).toBe("₹699");
    expect(deck.slides[2].chart?.series.map((p) => p.amount)).toEqual([699000, 8388000]);
    // the same fact in the chart data AND in a bullet: both occurrences are updated
    expect(deck.slides[2].bullets[0]).toBe("Annual revenue reaches ₹8,388,000 in year one");
    expect(chartBlocksValid(getDocument(doc.id)!.content)).toBeNull();

    // native PowerPoint file built from the current version
    const buf = await buildPptx(getDocument(doc.id)!.content);
    const zip = await JSZip.loadAsync(buf);
    const slides = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f));
    expect(slides).toHaveLength(4);
    const all = (await Promise.all(slides.map((f) => zip.file(f)!.async("string")))).join("");
    expect(all).toContain("₹699");
    expect(all).toContain("₹8,388,000");
    const charts = Object.keys(zip.files).filter((f) => /^ppt\/charts\/chart\d+\.xml$/.test(f));
    expect(charts.length).toBe(1);
    const chartXml = await zip.file(charts[0])!.async("string");
    expect(chartXml).toContain("8388000");
    const notes = Object.keys(zip.files).filter((f) => /notesSlide/.test(f));
    expect(notes.length).toBeGreaterThan(0);
  });
});

describe("claim paraphrase linking", () => {
  it("links a line that restates a claim in words, even without digits", async () => {
    const { validateReport } = await import("@/lib/artifacts/generate");
    const claim = {
      node: { id: "fct_claim", type: "value", key: null, label: "Below ₹500 rationale", content: "", value: { amount: 500, kind: "currency", role: "semantic" }, sourceDocumentId: "d", sourceSectionId: "s", hash: "h", confidence: 1, status: "current", verification: "verified", origin: "fixture", evidence: "deliberately priced below ₹500 to remove purchase friction", version: 1 },
      document: "Pitch",
      display: "₹500",
    };
    const r = validateReport(
      { title: "t", blocks: [{ markdown: "## Positioning\n- Priced intentionally below five hundred rupees to minimise purchase friction.", sources: [] }] },
      [claim as never],
    );
    expect(r.blocks[0].semanticSources).toContain("fct_claim");
    const unrelated = validateReport({ title: "t", blocks: [{ markdown: "- Data is encrypted at rest with AES-256.", sources: [] }] }, [claim as never]);
    expect(unrelated.blocks[0].semanticSources).not.toContain("fct_claim");
  });
});
