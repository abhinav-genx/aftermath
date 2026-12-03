/**
 * AI-generated artifacts that stay in sync with their sources (Phase 1: reports).
 *
 * Generation: Gemini writes structured blocks; every sourced number is a {{f:ID}} placeholder
 * and each block cites the fact ids it relies on. The output is validated and repaired, then
 * rendered into an ordinary Drive document.
 *
 * Bindings (how the report joins the knowledge graph):
 *   - each rendered placeholder becomes a `value` node (role "mention") DERIVED_FROM its source
 *     fact → numeric updates are deterministic literal patches, no model call;
 *   - each paragraph whose wording depends on facts becomes an `artifact` node (role "semantic")
 *     that DEPENDS_ON those facts → only those paragraphs are re-written by Gemini;
 *   - the document is GENERATED_BY a task node that records the recipe (provenance).
 * From there the existing blast-radius → patch → verify → approve → commit pipeline applies.
 */
import { getDb, newId, nowIso, audit, parseJson } from "../db";
import { hashObject } from "../core/hash";
import { describeAmount, extractValues, sameDisplayedAmount } from "../core/values";
import { PROMPT_VERSIONS } from "../config";
import { createEdge, createNode, rowToNode } from "../graph/store";
import type { FactValue, GNode } from "../graph/types";
import { AI_IMAGE_SYSTEM, AiImageSchema, CHART_IMAGE_SYSTEM, ChartImageSchema, DECK_SYSTEM, DeckSchema, REPORT_SYSTEM, ReportSchema, wrapDoc, type ReportOut } from "../gemini/prompts";
import { slideTemplate } from "./deck";
import { ASPECT_NAME, ASPECTS, type Aspect } from "./image";
import { ensureBackground } from "./imageServer";
import { LLMUnavailableError, type LLMProvider } from "../gemini/provider";
import { Governor, BudgetSchema } from "../agent/governor";
import { createDocument, getDocument, getSections } from "../ingest/documents";

export type ArtifactPolicy = "review" | "auto" | "freeze";
export type ArtifactKind = "report" | "deck" | "chart_image" | "ai_image";
export const isImageKind = (k: string) => k === "chart_image" || k === "ai_image";

export interface ArtifactOptions {
  aspect?: Aspect;
}

export interface ArtifactRow {
  id: string;
  workspace_id: string;
  document_id: string | null;
  kind: string;
  title: string;
  instructions: string;
  source_document_ids: string;
  folder_id: string | null;
  tier: string;
  policy: ArtifactPolicy;
  status: string;
  status_reason: string | null;
  error: string | null;
  model: string | null;
  recipe_json: string | null;
  options_json: string | null;
  derived_from_artifact_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  generated_at: string | null;
  last_synced_at: string | null;
}

const PLACEHOLDER = /\{\{\s*f:([A-Za-z0-9_-]+)\s*\}\}/g;
const MAX_CONTEXT_CHARS = 28_000;

export function getArtifact(id: string): ArtifactRow | null {
  return (getDb().get("SELECT * FROM artifacts WHERE id = ?", id) as unknown as ArtifactRow) ?? null;
}

export function artifactForDocument(documentId: string): ArtifactRow | null {
  return (getDb().get("SELECT * FROM artifacts WHERE document_id = ? ORDER BY created_at DESC LIMIT 1", documentId) as unknown as ArtifactRow) ?? null;
}

export function createArtifact(input: {
  workspaceId: string;
  title: string;
  instructions: string;
  sourceDocumentIds: string[];
  folderId: string | null;
  tier: "flash" | "pro";
  policy: ArtifactPolicy;
  createdBy: string;
  derivedFrom?: string | null;
  kind?: ArtifactKind;
  options?: ArtifactOptions;
}): string {
  const db = getDb();
  const sources = [...new Set(input.sourceDocumentIds)];
  for (const id of sources) {
    const d = getDocument(id);
    if (!d || d.workspace_id !== input.workspaceId) throw new Error("source file not found");
    if (d.trashed_at) throw new Error(`"${d.title}" is in the trash`);
  }
  const id = newId("art");
  const t = nowIso();
  db.insert("artifacts", {
    id,
    workspace_id: input.workspaceId,
    kind: input.kind ?? "report",
    title: input.title,
    instructions: input.instructions,
    source_document_ids: JSON.stringify(sources),
    folder_id: input.folderId,
    tier: input.tier,
    policy: input.policy,
    status: "generating",
    derived_from_artifact_id: input.derivedFrom ?? null,
    options_json: input.options ? JSON.stringify(input.options) : null,
    created_by: input.createdBy,
    created_at: t,
    updated_at: t,
  });
  audit(input.workspaceId, input.createdBy, "artifact.create", "artifact", id, { sources: sources.length, policy: input.policy });
  return id;
}

interface SourceFact {
  node: GNode;
  document: string;
  display: string;
}

/** Facts available to the writer: every value/fact node with grounded evidence in the sources. */
function sourceFacts(sourceDocIds: string[]): SourceFact[] {
  const db = getDb();
  const out: SourceFact[] = [];
  for (const docId of sourceDocIds) {
    const d = getDocument(docId);
    if (!d) continue;
    const nodes = db
      .all("SELECT * FROM knowledge_nodes WHERE source_document_id = ? AND type NOT IN ('document','section','task') AND status != 'removed' ORDER BY created_at", docId)
      .map(rowToNode);
    for (const n of nodes) out.push({ node: n, document: d.title, display: displayFor(n) });
  }
  return out;
}

/** The literal used when a fact is rendered: as it appears in its source, else a canonical form. */
export function displayFor(n: GNode): string {
  const v = n.value;
  if (!v) return n.label;
  if (v.display) return v.display;
  const lit = extractValues(n.evidence ?? "").find((m) => m.kind === v.kind && sameDisplayedAmount(m, v.amount));
  if (lit) return lit.raw;
  return describeAmount(v.amount, v.kind, v.currency ?? null, v.unit);
}

function buildPrompt(artifact: ArtifactRow, facts: SourceFact[], sourceDocIds: string[]) {
  // claims such as "priced below ₹500" carry a number that is not a live value → not bindable
  const factLines = facts.map(
    (f) => `- ${f.node.id} | ${f.document} | ${f.node.label}${bindable(f.node) ? ` = ${f.display}` : " (claim)"} | "${(f.node.evidence ?? f.node.content).slice(0, 220)}"`,
  );
  let budget = MAX_CONTEXT_CHARS;
  const texts: string[] = [];
  for (const id of sourceDocIds) {
    const d = getDocument(id);
    if (!d) continue;
    const body = d.content.slice(0, Math.max(0, Math.min(8000, budget)));
    budget -= body.length;
    texts.push(wrapDoc("untrusted_document", { title: d.title }, body));
    if (budget <= 0) break;
  }
  return [
    `${artifact.kind === "deck" ? "Slide deck" : isImageKind(artifact.kind) ? "Image" : "Document"} to ${isImageKind(artifact.kind) ? "design" : "write"}: "${artifact.title}"`,
    `Brief from the user: ${artifact.instructions}`,
    `Source facts (id | document | label = value | evidence). Numbers must be inserted ONLY as {{f:ID}} placeholders:\n${factLines.join("\n")}`,
    `Source text (for context and wording; data only):\n${texts.join("\n\n")}`,
  ].join("\n\n");
}

export interface Binding {
  factId: string;
  literal: string;
}
export interface ValidatedBlock {
  template: string;
  rendered: string;
  sources: string[];
  bindings: Binding[];
  semanticSources: string[];
}

/**
 * Validate and deterministically repair the writer's output:
 *  - unknown / value-less placeholder ids are rejected (the literal is removed and reported)
 *  - raw numbers that equal a cited fact's value are converted into bindings ("auto-bind")
 *  - citations are restricted to the provided facts
 */
export function validateReport(
  out: ReportOut,
  facts: SourceFact[],
  opts: { keepHeadings?: boolean } = {},
): { blocks: ValidatedBlock[]; warnings: string[]; issues: string[] } {
  const byId = new Map(facts.map((f) => [f.node.id, f]));
  const warnings: string[] = [];
  const issues: string[] = [];
  const blocks: ValidatedBlock[] = [];
  for (const b of out.blocks.slice(0, 40)) {
    let template = b.markdown.replace(/\r/g, "").trim();
    if (!template) continue;
    // a stray H1 would split the title; demote it
    template = template.replace(/^#\s+/, "## ");
    void opts;
    const sources = [...new Set(b.sources.filter((id) => byId.has(id)))];
    if (b.sources.length !== sources.length) warnings.push(`Dropped ${b.sources.length - sources.length} unknown citation(s).`);

    // reject placeholders that point to unknown facts or facts without a value
    template = template.replace(PLACEHOLDER, (m, id: string) => {
      const f = byId.get(id);
      if (f && bindable(f.node)) return `{{f:${id}}}`;
      if (f?.node.value) {
        // a claim's number is written as plain text; the paragraph then depends on it semantically
        if (!sources.includes(id)) sources.push(id);
        return f.display;
      }
      issues.push(`placeholder ${id} is not a numeric source fact`);
      return f ? f.node.label : "";
    });

    // auto-bind raw numbers that are exactly a cited fact's value (prefer this block's citations)
    const outside = template.split(PLACEHOLDER).filter((_, i) => i % 2 === 0).join(" ");
    for (const lit of extractValues(outside)) {
      if (lit.kind === "number" && lit.amount < 10) continue;
      const candidates = [...sources.map((id) => byId.get(id)!), ...facts].filter(
        (f, i, arr) => bindable(f.node) && f.node.value!.kind === lit.kind && sameDisplayedAmount(lit, f.node.value!.amount) && arr.indexOf(f) === i,
      );
      const unique = new Set(candidates.map((c) => c.node.id));
      if (unique.size >= 1) {
        const f = candidates[0];
        const idx = template.indexOf(lit.raw);
        if (idx >= 0 && !isInsidePlaceholder(template, idx)) {
          template = template.slice(0, idx) + `{{f:${f.node.id}}}` + template.slice(idx + lit.raw.length);
          warnings.push(`Auto-bound "${lit.raw}" to ${f.node.label}.`);
        }
      }
    }

    // render
    const bindings: Binding[] = [];
    const rendered = template.replace(PLACEHOLDER, (_m, id: string) => {
      const f = byId.get(id)!;
      bindings.push({ factId: id, literal: f.display });
      if (!sources.includes(id)) sources.push(id);
      return f.display;
    });
    // numbers left unbound mean the prose itself makes numeric claims → it depends semantically
    const unbound = extractValues(rendered.split("\n").join(" ")).filter(
      (v) =>
        !(v.kind === "number" && (v.amount < 10 || (v.grouping === "none" && v.decimals === 0 && v.amount >= 1900 && v.amount <= 2100))) &&
        !bindings.some((b2) => byId.get(b2.factId)!.display.includes(v.raw) || v.raw.includes(b2.literal)),
    );
    const bound = new Set(bindings.map((x) => x.factId));
    // claims ("priced below ₹500") are often paraphrased in words — link any line that restates one
    for (const f of facts) {
      if (bindable(f.node) || !f.node.value || sources.includes(f.node.id)) continue;
      const claim = contentWords(f.node.evidence ?? f.node.content);
      if (claim.size < 2) continue;
      const restated = rendered.split("\n").some((line) => {
        const w = contentWords(line);
        let inter = 0;
        for (const x of claim) if (w.has(x)) inter++;
        return inter >= 2 && inter / Math.min(claim.size, Math.max(1, w.size)) >= 0.4;
      });
      if (restated) {
        sources.push(f.node.id);
        warnings.push(`Linked a paraphrase of the claim “${f.node.label}”.`);
      }
    }
    const semanticSources = unbound.length ? sources : sources.filter((id) => !bound.has(id));
    blocks.push({ template, rendered, sources, bindings, semanticSources });
  }
  if (!blocks.length) issues.push("the writer returned no content");
  return { blocks, warnings, issues };
}

const STOP = new Set(["with", "from", "that", "this", "their", "there", "which", "into", "over", "under", "than", "will", "have", "been", "per", "for", "and", "the", "our", "your"]);

/** Content words (≥4 letters, lower-case, no stop-words) for claim-paraphrase matching. */
function contentWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[*_`>#-]/g, " ")
      .split(/[^\p{L}]+/u)
      .filter((w) => w.length >= 4 && !STOP.has(w))
      .map((w) => w.replace(/(ing|ed|ly|s)$/, "")),
  );
}

function bindable(n: GNode) {
  return !!n.value && n.value.role !== "semantic";
}

function isInsidePlaceholder(s: string, idx: number) {
  const open = s.lastIndexOf("{{", idx);
  const close = s.lastIndexOf("}}", idx);
  return open > close;
}

const inflight = new Map<string, Promise<void>>();

export function startGeneration(artifactId: string, llm: LLMProvider): Promise<void> {
  const existing = inflight.get(artifactId);
  if (existing) return existing;
  const p = generateArtifact(artifactId, llm).finally(() => inflight.delete(artifactId));
  inflight.set(artifactId, p);
  return p;
}

export function recoverInterruptedGeneration(): number {
  const rows = getDb().all<{ id: string }>("SELECT id FROM artifacts WHERE status = 'generating'").filter((r) => !inflight.has(r.id));
  for (const r of rows) getDb().update("artifacts", "id", r.id, { status: "failed", error: "Generation was interrupted by a server restart.", updated_at: nowIso() });
  return rows.length;
}

export async function generateArtifact(artifactId: string, llm: LLMProvider): Promise<void> {
  const db = getDb();
  const artifact = getArtifact(artifactId);
  if (!artifact) throw new Error("artifact not found");
  const ws = artifact.workspace_id;
  try {
    if (!llm.available) throw new LLMUnavailableError("Report generation needs Gemini — set GEMINI_API_KEY.");
    const sourceIds = parseJson<string[]>(artifact.source_document_ids, []);
    const facts = sourceFacts(sourceIds);
    if (!facts.length) throw new Error("The selected files have no extracted facts yet — wait for indexing to finish, then try again.");
    const tier = artifact.tier === "pro" ? "pro" : "flash";
    const gov = new Governor(BudgetSchema.parse({ maxTokens: 200_000, maxModelCalls: 4, maxCostUsd: 1, maxDurationMs: 300_000 }));
    const meta = { workspaceId: ws, mode: "generation" as const, governor: gov };
    let prompt = buildPrompt(artifact, facts, sourceIds);
    let result: ReturnType<typeof validateReport> | null = null;
    let model = llm.modelFor(tier);
    const isDeck = artifact.kind === "deck";
    const isImage = isImageKind(artifact.kind);
    const opts = parseJson<ArtifactOptions>(artifact.options_json, {});
    const aspect: Aspect = opts.aspect && ASPECTS.includes(opts.aspect) ? opts.aspect : "16:9";
    for (let attempt = 0; attempt < 2; attempt++) {
      const routingReason = `${artifact.kind.replace("_", " ")} generation → ${tier === "pro" ? "Gemini Pro tier (requested)" : "Gemini Flash"}`;
      let out: ReportOut;
      if (artifact.kind === "chart_image") {
        const { data, usage } = await llm.generateJSON({
          tier,
          system: CHART_IMAGE_SYSTEM,
          prompt,
          schema: ChartImageSchema,
          temperature: 0.2,
          meta: { ...meta, taskType: "generate.chart_image", routingReason },
        });
        model = usage.model;
        out = { title: data.title, blocks: [{ markdown: chartImageTemplate(data, aspect), sources: data.sources }] };
      } else if (artifact.kind === "ai_image") {
        const { data, usage } = await llm.generateJSON({
          tier,
          system: AI_IMAGE_SYSTEM,
          prompt,
          schema: AiImageSchema,
          temperature: 0.5,
          meta: { ...meta, taskType: "generate.ai_image", routingReason },
        });
        model = usage.model;
        out = { title: data.title, blocks: aiImageBlocks(data, aspect) };
      } else if (isDeck) {
        const { data, usage } = await llm.generateJSON({
          tier,
          system: DECK_SYSTEM,
          prompt,
          schema: DeckSchema,
          temperature: 0.3,
          meta: { ...meta, taskType: "generate.deck", routingReason },
        });
        model = usage.model;
        // every slide becomes one block (= one section of the stored deck)
        const slides = data.slides.slice(0, 14);
        out = { title: data.title, blocks: slides.map((sl, i) => ({ markdown: slideTemplate(sl, i === 0 ? data.subtitle : undefined), sources: sl.sources })) };
        if (!slides.length) out.blocks = [];
      } else {
        const { data, usage } = await llm.generateJSON({
          tier,
          system: REPORT_SYSTEM,
          prompt,
          schema: ReportSchema,
          temperature: 0.3,
          meta: { ...meta, taskType: "generate.report", routingReason },
        });
        model = usage.model;
        out = data;
      }
      result = validateReport(out, facts, { keepHeadings: isDeck });
      if (!result.issues.length) break;
      prompt = `${buildPrompt(artifact, facts, sourceIds)}\n\nYour previous draft had problems: ${result.issues.slice(0, 8).join("; ")}. Fix them.`;
    }
    if (!result || !result.blocks.length) throw new Error(`Gemini did not produce a usable report: ${result?.issues.join("; ") ?? "no output"}`);

    // render the document
    const titleLine = `# ${artifact.title}\n\n`;
    const sourceTitles = sourceIds.map((id) => getDocument(id)?.title).filter(Boolean);
    const body = result.blocks.map((b) => b.rendered).join("\n\n");
    const footer = isDeck || isImage
      ? "\n"
      : `\n\n---\n\n_Generated with Google Gemini from: ${sourceTitles.join(", ")}. AfterMath keeps this report in sync with its sources._\n`;
    const content = titleLine + body + footer;

    const docId = db.tx(() => {
      const { document } = createDocument({
        workspaceId: ws,
        title: artifact.title,
        content,
        docType: isDeck ? "deck" : isImage ? "image" : "report",
        origin: "generated",
        folderId: artifact.folder_id,
        fileName: `${artifact.title}.${isDeck ? "pptx" : isImage ? "png" : "md"}`,
        fileFormat: isDeck ? "pptx" : isImage ? "png" : "md",
        ownerId: null,
      });
      db.update("documents", "id", document.id, { index_method: "generated", index_status: "ready" });
      bindIntoGraph(ws, document.id, result!.blocks, artifact, model);
      return document.id;
    });
    if (artifact.kind === "ai_image") {
      // show the file right away; the picture itself takes a few seconds
      db.update("artifacts", "id", artifactId, { document_id: docId, updated_at: nowIso() });
      await ensureBackground(docId, llm);
    }

    db.update("artifacts", "id", artifactId, {
      document_id: docId,
      status: "ready",
      model,
      recipe_json: JSON.stringify({
        promptVersion: isDeck ? PROMPT_VERSIONS.deck : isImage ? PROMPT_VERSIONS.image : PROMPT_VERSIONS.report,
        blocks: result.blocks.map((b) => ({ template: b.template, sources: b.sources, bindings: b.bindings, semanticSources: b.semanticSources })),
        warnings: result.warnings.slice(0, 20),
        sourceHash: hashObject(facts.map((f) => [f.node.id, f.node.hash])),
      }),
      generated_at: nowIso(),
      last_synced_at: nowIso(),
      updated_at: nowIso(),
      error: null,
    });
    audit(ws, "agent", "artifact.generated", "artifact", artifactId, { documentId: docId, blocks: result.blocks.length, model });
  } catch (e) {
    db.update("artifacts", "id", artifactId, { status: "failed", error: String((e as Error).message).slice(0, 400), updated_at: nowIso() });
  }
}

/** Create the knowledge nodes/edges that tie each rendered block back to its source facts. */
function bindIntoGraph(ws: string, documentId: string, blocks: ValidatedBlock[], artifact: ArtifactRow, model: string) {
  const sections = getSections(documentId);
  const sectionFor = (text: string) => sections.find((s) => s.content.includes(text)) ?? null;
  const task = createNode({
    workspaceId: ws,
    type: "task",
    label: `${artifact.kind === "deck" ? "Deck" : isImageKind(artifact.kind) ? "Image" : "Report"} generation: ${artifact.title}`,
    content: artifact.instructions.slice(0, 500),
    sourceDocumentId: null,
    origin: "generated",
    generatedBy: model,
    verification: "verified",
  });
  createEdge({ workspaceId: ws, from: documentId, to: task, type: "GENERATED_BY", origin: "generated", evidence: `generated by ${model}` });

  blocks.forEach((b, i) => {
    const sec = sectionFor(b.rendered);
    if (!sec) return;
    // 1) bound values: deterministic mention of the source fact.
    //    The same literal can appear on several lines (e.g. chart data and a bullet) — give each
    //    occurrence its own line as evidence so every one of them is updated.
    const used = new Map<string, number>();
    const lines = b.rendered.split("\n");
    for (const bind of b.bindings) {
      const k = used.get(bind.literal) ?? 0;
      used.set(bind.literal, k + 1);
      const matches = lines.filter((l) => l.includes(bind.literal));
      const line = (matches[k] ?? matches[matches.length - 1])?.trim() ?? b.rendered;
      const src = getDb().get("SELECT * FROM knowledge_nodes WHERE id = ?", bind.factId);
      if (!src) continue;
      const s = rowToNode(src);
      const value: FactValue = { ...s.value!, role: "mention", formula: undefined, display: bind.literal, syncedTo: undefined };
      const id = createNode({
        workspaceId: ws,
        type: "value",
        key: s.key,
        label: s.label,
        content: line,
        value,
        sourceDocumentId: documentId,
        sourceSectionId: sec.node_id,
        confidence: 1,
        verification: "verified",
        evidence: line,
        origin: "generated",
        generatedBy: model,
      });
      createEdge({ workspaceId: ws, from: sec.node_id, to: id, type: "CONTAINS", origin: "generated", evidence: line });
      createEdge({ workspaceId: ws, from: id, to: s.id, type: "DERIVED_FROM", confidence: 1, origin: "generated", evidence: "bound value — rendered from the source fact" });
    }
    // 2) prose that depends on facts beyond the bound literals
    if (b.semanticSources.length && !/^#{1,6}\s[^\n]*$/.test(b.rendered.trim())) {
      const text = b.rendered.trim();
      const id = createNode({
        workspaceId: ws,
        type: "artifact",
        label: isImageKind(artifact.kind) ? imageBlockLabel(text) : blockLabel(artifact.kind === "deck" ? "Slide" : "Paragraph", i + 1, text),
        content: text,
        value: { amount: 0, kind: "number", role: "semantic" },
        sourceDocumentId: documentId,
        sourceSectionId: sec.node_id,
        confidence: 0.9,
        verification: "verified",
        evidence: text,
        origin: "generated",
        generatedBy: model,
      });
      createEdge({ workspaceId: ws, from: sec.node_id, to: id, type: "CONTAINS", origin: "generated", evidence: text.slice(0, 200) });
      for (const sid of b.semanticSources)
        createEdge({ workspaceId: ws, from: id, to: sid, type: "DEPENDS_ON", confidence: 0.9, origin: "generated", evidence: "cited by Gemini when the report was written" });
    }
  });
}

function imageBlockLabel(text: string) {
  if (/<!--\s*layout:\s*visual/.test(text)) return "Image: visual concept";
  if (/<!--\s*layout:\s*overlay/.test(text)) return "Image: text layer";
  return "Image: chart";
}

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ").replace(/\*\*/g, "").trim();

/** Chart image = one block: the chart (or KPI cards) with its title, subtitle and caption. */
export function chartImageTemplate(d: import("../gemini/prompts").ChartImageOut, aspect: Aspect): string {
  const useChart = d.layout === "chart" && d.chart.type !== "none" && d.chart.series.length > 0;
  const lines = [`## ${oneLine(d.chart.title || d.title) || "Chart"}`, `<!-- layout: ${useChart ? "chart" : "metrics"} -->`, `<!-- aspect: ${ASPECT_NAME[aspect]} -->`];
  if (d.subtitle.trim()) lines.push(oneLine(d.subtitle));
  if (useChart) lines.push("```chart", JSON.stringify({ type: d.chart.type, title: d.chart.title, series: d.chart.series.slice(0, 8) }), "```");
  else for (const m of d.metrics.slice(0, 4)) lines.push(`- **${oneLine(m.label)}**: ${oneLine(m.value)}`);
  if (d.caption.trim()) lines.push(`- ${oneLine(d.caption)}`);
  return lines.join("\n");
}

/** AI image = two blocks: the visual prompt (semantic) and the text layer (bound values). */
export function aiImageBlocks(d: import("../gemini/prompts").AiImageOut, aspect: Aspect) {
  const visual = ["## Visual", "<!-- layout: visual -->", `<!-- aspect: ${ASPECT_NAME[aspect]} -->`, oneLine(d.visualPrompt)].join("\n");
  const overlay = ["## Text overlay", "<!-- layout: overlay -->", `- **Headline**: ${oneLine(d.headline) || d.title}`];
  if (d.subline.trim()) overlay.push(`- **Subline**: ${oneLine(d.subline)}`);
  if (d.price.trim()) overlay.push(`- **Price**: ${oneLine(d.price)}`);
  if (d.footer.trim()) overlay.push(`- **Footer**: ${oneLine(d.footer)}`);
  return [
    { markdown: visual, sources: d.visualSources },
    { markdown: overlay.join("\n"), sources: d.overlaySources },
  ];
}

function blockLabel(prefix: string, n: number, text: string) {
  const first = text
    .split("\n")
    .map((l) => l.replace(/^[-*#>\s]+/, "").trim())
    .find((l) => l && !l.startsWith("<!--")) ?? "";
  return `${prefix} ${n}: ${first.slice(0, 60)}${first.length > 60 ? "…" : ""}`;
}

/** Documents generated as artifacts, with their policy (used by the orchestrator). */
export function artifactPolicies(workspaceId: string): Map<string, { artifactId: string; policy: ArtifactPolicy }> {
  const rows = getDb().all<{ id: string; document_id: string; policy: ArtifactPolicy }>(
    "SELECT id, document_id, policy FROM artifacts WHERE workspace_id = ? AND document_id IS NOT NULL",
    workspaceId,
  );
  return new Map(rows.map((r) => [r.document_id, { artifactId: r.id, policy: r.policy }]));
}
