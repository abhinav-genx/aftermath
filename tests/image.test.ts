import { describe, it, expect, beforeEach } from "vitest";
import { Resvg } from "@resvg/resvg-js";
import { freshDb, scriptedLLM } from "./helpers";
import { getDb } from "@/lib/db";
import { seedNovaPay, applyDemoEdit } from "@/lib/demo/seed";
import { createArtifact, generateArtifact, getArtifact } from "@/lib/artifacts/generate";
import { parseImageDoc, renderImageSvg } from "@/lib/artifacts/image";
import { backgroundStatus, documentForEmbed, ensureBackground, renderImage, setEmbed } from "@/lib/artifacts/imageServer";
import { createRun, executeRun } from "@/lib/agent/orchestrator";
import { commitRun, decidePatches, listPatches } from "@/lib/agent/commit";
import { getDocument, getDocumentBySlug } from "@/lib/ingest/documents";
import { setLLMForTesting } from "@/lib/gemini/provider";
import { listNotifications } from "@/lib/notify/notify";

const WS = "default";
const none = { type: "none", title: "", series: [] };
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47];

function idOf(prompt: string, label: string) {
  const esc = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`- (\\S+) \\| [^|]+\\| ${esc} =`).exec(prompt);
  if (!m) throw new Error(`fact ${label} not in prompt`);
  return m[1];
}

/** A real 8×8 PNG produced by resvg — stands in for the image model's output. */
function tinyPng(color: string) {
  return new Uint8Array(new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="${color}"/></svg>`).render().asPng());
}

const sources = () => ["pricing-policy", "financial-projections"].map((s) => getDocumentBySlug(WS, s)!.id);

describe("image documents", () => {
  it("parses and renders chart and AI image documents", () => {
    const chart = parseImageDoc(
      ["# Revenue", "", "## Revenue (₹)", "<!-- layout: chart -->", "<!-- aspect: square -->", "Year one", "```chart", '{"type":"bar","title":"Revenue","series":[{"label":"MRR","value":"₹4,99,000"}]}', "```", "- From the plan"].join("\n"),
    );
    expect(chart).toMatchObject({ kind: "chart", aspect: "1:1", subtitle: "Year one", caption: "From the plan" });
    expect(chart.chart?.series[0].amount).toBe(499000);
    const svg = renderImageSvg(chart);
    expect(svg).toContain('width="1080" height="1080"');
    expect(svg).toContain("₹4,99,000");

    const ai = parseImageDoc(
      ["# Ad", "", "## Visual", "<!-- layout: visual -->", "<!-- aspect: portrait -->", "A calm desk at sunrise.", "", "## Text overlay", "<!-- layout: overlay -->", "- **Headline**: NovaPay Pro", "- **Price**: ₹499/month"].join("\n"),
    );
    expect(ai).toMatchObject({ kind: "ai", aspect: "4:5", prompt: "A calm desk at sunrise." });
    expect(ai.overlay).toEqual([
      { label: "Headline", value: "NovaPay Pro" },
      { label: "Price", value: "₹499/month" },
    ]);
    const aiSvg = renderImageSvg(ai, { dataUri: "data:image/png;base64,AAAA" });
    expect(aiSvg).toContain("NovaPay Pro");
    expect(aiSvg).toContain("₹499/month");
    expect(aiSvg).toContain("<image ");
  });
});

describe("images that stay in sync", () => {
  beforeEach(() => {
    freshDb();
    setLLMForTesting(null);
    seedNovaPay(WS);
  });

  it("a chart image is redrawn exactly when a source value changes (no image-model call)", async () => {
    const llm = scriptedLLM({
      chartImage: (p) => {
        const mrr = idOf(p, "Monthly recurring revenue");
        const annual = idOf(p, "Annual subscription revenue");
        return {
          title: "Revenue outlook",
          subtitle: "Year one",
          layout: "chart",
          chart: { type: "bar", title: "Revenue (₹)", series: [{ label: "MRR", value: `{{f:${mrr}}}` }, { label: "Annual", value: `{{f:${annual}}}` }] },
          metrics: [],
          caption: "Source: financial projections",
          sources: [mrr, annual],
        };
      },
      patch: () => ({ edits: [], needs_human_review: false, no_change_needed: true, notes: "ok" }),
      tool: () => ({ text: "no decision" }),
    });
    const id = createArtifact({ workspaceId: WS, title: "Revenue chart", instructions: "Revenue bar chart", sourceDocumentIds: sources(), folderId: null, tier: "flash", policy: "review", createdBy: "t", kind: "chart_image", options: { aspect: "16:9" } });
    await generateArtifact(id, llm);
    const a = getArtifact(id)!;
    expect(a.error ?? "").toBe("");
    const doc = getDocument(a.document_id!)!;
    expect(doc.file_format).toBe("png");
    expect(parseImageDoc(doc.content).chart?.series.map((p) => p.amount)).toEqual([499000, 5988000]);
    const png = renderImage(doc.id, "png")!;
    expect([...png.body.subarray(0, 4)]).toEqual(PNG_SIG);

    const ev = applyDemoEdit(WS).changeEvents[0];
    const runId = createRun(WS, [ev.id]);
    await executeRun(runId, llm);
    const patches = listPatches(runId).filter((p) => p.document_id === doc.id);
    expect(patches.length).toBeGreaterThanOrEqual(1);
    expect(patches.every((p) => p.method === "deterministic" && p.status === "verified" && p.safe === 1)).toBe(true);
    decidePatches(runId, { patchIds: patches.map((p) => p.id), decision: "approve" });
    commitRun(runId);
    const after = parseImageDoc(getDocument(doc.id)!.content);
    expect(after.chart?.series.map((p) => p.amount)).toEqual([699000, 8388000]);
    expect(renderImage(doc.id, "svg")!.body.toString()).toContain("₹8,388,000");
    expect(llm.calls.some((c) => c.tier === "image")).toBe(false);
  });

  it("an AI image keeps its price live; a changed concept needs approval, then a new picture notifies tagged people", async () => {
    const painted: string[] = [];
    const llm = scriptedLLM({
      aiImage: (p) => {
        const price = idOf(p, "Pro monthly price");
        return {
          title: "Launch ad",
          visualPrompt: "A young professional paying with a phone in a bright cafe, premium but affordable mood.",
          visualSources: [price],
          headline: "NovaPay Pro",
          subline: "Payments without the paperwork",
          price: `{{f:${price}}}/month`,
          footer: "novapay.in",
          overlaySources: [price],
        };
      },
      image: (prompt) => {
        painted.push(prompt);
        return tinyPng(painted.length === 1 ? "#123456" : "#654321");
      },
      patch: (prompt) =>
        /layout: visual/.test(prompt)
          ? { edits: [{ find: "premium but affordable mood", replace: "premium, aspirational mood", reason: "price moved up-market", confidence: 0.7 }], needs_human_review: false, notes: "" }
          : { edits: [], needs_human_review: false, no_change_needed: true, notes: "ok" },
      tool: () => ({ text: "no decision" }),
    });
    // a marketing member tagged on the image
    const db = getDb();
    db.insert("users", { id: "usr_mkt", email: "mo@example.com", name: "Mo Marketing", password_hash: "x", workspace_id: WS, role: "member", created_at: new Date().toISOString() });

    const id = createArtifact({ workspaceId: WS, title: "Launch ad", instructions: "Square launch ad", sourceDocumentIds: sources(), folderId: null, tier: "flash", policy: "auto", createdBy: "t", kind: "ai_image", options: { aspect: "1:1" } });
    await generateArtifact(id, llm);
    const a = getArtifact(id)!;
    expect(a.error ?? "").toBe("");
    const docId = a.document_id!;
    db.insert("file_tags", { document_id: docId, user_id: "usr_mkt", tagged_by: "t", created_at: new Date().toISOString() });
    expect(painted).toHaveLength(1);
    expect(painted[0]).toMatch(/NO text/);
    expect(painted[0]).not.toContain("₹"); // the price is never painted into the pixels
    expect(backgroundStatus(docId)).toMatchObject({ kind: "ai", aspect: "1:1", background: "ready", model: "test-image" });
    expect(renderImage(docId, "svg")!.body.toString()).toContain("₹499/month");

    // price change: the text layer is patched deterministically (auto policy → applied);
    // the visual concept is rewritten by Gemini but is never "safe" → waits for approval
    const ev = applyDemoEdit(WS).changeEvents[0];
    const runId = createRun(WS, [ev.id]);
    await executeRun(runId, llm);
    const patches = listPatches(runId).filter((p) => p.document_id === docId);
    const overlay = patches.find((p) => p.original_text.includes("layout: overlay"))!;
    const visual = patches.find((p) => p.original_text.includes("layout: visual"))!;
    expect(overlay).toMatchObject({ method: "deterministic", safe: 1, status: "applied" });
    expect(visual.safe).toBe(0);
    expect(visual.status).toBe("verified");
    expect(renderImage(docId, "svg")!.body.toString()).toContain("₹699/month");
    expect(painted).toHaveLength(1); // no new picture for a price change

    decidePatches(runId, { patchIds: [visual.id], decision: "approve" });
    commitRun(runId);
    expect(parseImageDoc(getDocument(docId)!.content).prompt).toContain("premium, aspirational mood");
    await ensureBackground(docId, llm); // joins the in-flight regeneration started by the commit
    expect(painted).toHaveLength(2);
    expect(backgroundStatus(docId)?.background).toBe("ready");
    const types = listNotifications("usr_mkt").notifications.map((n) => n.type);
    expect(types).toContain("updated");
    expect(types).toContain("image_regenerated");

    // live link: published → resolves to the document; revoked → gone
    const token = setEmbed(docId, true)!;
    expect(documentForEmbed(token)).toBe(docId);
    setEmbed(docId, false);
    expect(documentForEmbed(token)).toBeNull();
  });
});
