/**
 * Agent tool system exposed to Gemini via function calling.
 * - Every argument is validated with Zod (untrusted model output).
 * - Tools are scoped to one workspace; ids from another workspace are rejected.
 * - Tools are read-only, except propose_document_patch / request_human_approval, which only
 *   create *proposals* that go through the validated patch-and-commit service.
 */
import { z } from "zod";
import type { FunctionDeclaration } from "@google/genai";
import { getDb, newId, nowIso, audit } from "../db";
import { getConfig, estimateCostUsd } from "../config";
import { getDependencies, getDependents, getNode, loadGraph } from "../graph/store";
import { blastRadius } from "../graph/traversal";
import { getDocument, getSectionByNode, getSections } from "../ingest/documents";
import { semanticSearch } from "../memory/embeddings";
import { retrieveContext } from "../memory/memory";
import { cacheKey } from "../cache/cache";
import { toGeminiSchema, type CallMeta, type LLMProvider } from "../gemini/provider";

export interface ToolContext {
  workspaceId: string;
  llm: LLMProvider;
  meta: Omit<CallMeta, "taskType" | "routingReason">;
  runId?: string | null;
  /** decisions recorded by the candidate-resolution agent */
  decisions?: Map<string, { include: boolean; reason: string }>;
}

interface ToolDef<S extends z.ZodType> {
  name: string;
  description: string;
  schema: S;
  handler: (args: z.infer<S>, ctx: ToolContext) => Promise<unknown> | unknown;
}

function def<S extends z.ZodType>(t: ToolDef<S>): ToolDef<z.ZodType> {
  return t as unknown as ToolDef<z.ZodType>;
}

const id = z.string().min(3).max(64).regex(/^[A-Za-z0-9_-]+$/);

function ownNode(nodeId: string, ctx: ToolContext) {
  const n = getNode(nodeId);
  if (!n) throw new Error(`unknown node ${nodeId}`);
  const ws = getDb().get<{ workspace_id: string }>("SELECT workspace_id FROM knowledge_nodes WHERE id = ?", nodeId)!;
  if (ws.workspace_id !== ctx.workspaceId) throw new Error("access denied: node belongs to another workspace");
  return n;
}

const brief = (n: { id: string; type: string; label: string; key: string | null; evidence: string | null; status: string; value: unknown }) => ({
  id: n.id,
  type: n.type,
  key: n.key,
  label: n.label,
  evidence: n.evidence?.slice(0, 300) ?? null,
  status: n.status,
  value: n.value,
});

export const TOOLS: ToolDef<z.ZodType>[] = [
  def({
    name: "search_knowledge",
    description: "Semantic search over facts, values, decisions and sections in this workspace.",
    schema: z.object({ query: z.string().min(1).max(300), limit: z.number().int().min(1).max(10).optional() }),
    handler: async (a, ctx) =>
      (await semanticSearch(ctx.workspaceId, a.query, ctx.llm, { ...ctx.meta, taskType: "tool.search", routingReason: "tool call" }, { k: a.limit ?? 6 })).map((h) => ({
        ...brief(getNode(h.nodeId)!),
        score: Number(h.score.toFixed(3)),
      })),
  }),
  def({
    name: "get_document",
    description: "Document metadata and its section list (headings + ids), without full text.",
    schema: z.object({ document_id: id }),
    handler: (a, ctx) => {
      const d = getDocument(a.document_id);
      if (!d || d.workspace_id !== ctx.workspaceId) throw new Error("unknown document");
      return {
        id: d.id,
        title: d.title,
        version: d.current_version,
        authoritative: !!d.authoritative,
        sections: getSections(d.id).map((s) => ({ section_id: s.node_id, heading: s.heading, chars: s.content.length })),
      };
    },
  }),
  def({
    name: "get_document_section",
    description: "Full text of one section (by section node id).",
    schema: z.object({ section_id: id }),
    handler: (a, ctx) => {
      ownNode(a.section_id, ctx);
      const s = getSectionByNode(a.section_id);
      if (!s) throw new Error("section not found");
      return { section_id: a.section_id, heading: s.heading, document_id: s.document_id, version: s.version, text: s.content.slice(0, 4000) };
    },
  }),
  def({
    name: "get_fact",
    description: "One knowledge node with its value, evidence quote, provenance and status.",
    schema: z.object({ fact_id: id }),
    handler: (a, ctx) => {
      const n = ownNode(a.fact_id, ctx);
      return { ...brief(n), origin: n.origin, confidence: n.confidence, document_id: n.sourceDocumentId, section_id: n.sourceSectionId };
    },
  }),
  def({
    name: "get_dependencies",
    description: "Prerequisites the node depends on (outgoing edges).",
    schema: z.object({ node_id: id }),
    handler: (a, ctx) => {
      ownNode(a.node_id, ctx);
      return getDependencies(a.node_id).map((d) => ({ edge: d.edge.type, status: d.edge.status, confidence: d.edge.confidence, evidence: d.edge.evidence, node: brief(d.node) }));
    },
  }),
  def({
    name: "get_dependents",
    description: "Nodes that depend on this node (reverse adjacency).",
    schema: z.object({ node_id: id }),
    handler: (a, ctx) => {
      ownNode(a.node_id, ctx);
      return getDependents(a.node_id).map((d) => ({ edge: d.edge.type, status: d.edge.status, confidence: d.edge.confidence, evidence: d.edge.evidence, node: brief(d.node) }));
    },
  }),
  def({
    name: "calculate_blast_radius",
    description: "Deterministic downstream impact of changing a node: affected documents, classes and percentage.",
    schema: z.object({ node_id: id }),
    handler: (a, ctx) => {
      ownNode(a.node_id, ctx);
      const g = loadGraph(ctx.workspaceId);
      const r = blastRadius(g, [a.node_id]);
      return {
        affected_pct: Number(r.totals.affectedPct.toFixed(1)),
        by_class: r.totals.byClass,
        documents: r.documents.map((d) => ({ id: d.documentId, title: g.nodes.get(d.documentId)?.label, classification: d.classification, depth: d.minDepth })),
        cycles: r.cycles.length,
      };
    },
  }),
  def({
    name: "retrieve_relevant_context",
    description: "Smallest relevant context pack for a task: facts + 1-hop dependency neighbourhood with provenance.",
    schema: z.object({ task: z.string().min(1).max(500) }),
    handler: async (a, ctx) => {
      const p = await retrieveContext(ctx.workspaceId, a.task, ctx.llm, ctx.meta, { k: 5 });
      return { retrieval: p.retrieval, items: p.items.map((i) => ({ ...i.node, dependencies: i.dependencies, dependents: i.dependents })) };
    },
  }),
  def({
    name: "estimate_execution_cost",
    description: "Estimate tokens and USD for a plan of N deterministic and M model-patched sections.",
    schema: z.object({ deterministic_sections: z.number().int().min(0).max(500), model_sections: z.number().int().min(0).max(500), avg_section_chars: z.number().int().min(0).max(50000).optional() }),
    handler: (a) => {
      const chars = a.avg_section_chars ?? 900;
      const input = a.model_sections * (Math.ceil(chars / 4) + 700) * 2; // patch + verify
      const output = a.model_sections * 350;
      const model = getConfig().models.flash;
      return { model, estimated_input_tokens: input, estimated_output_tokens: output, estimated_cost_usd: Number(estimateCostUsd(model, { input, output, thinking: 0, cached: 0 }).toFixed(6)), note: "estimate only; deterministic sections cost 0 tokens" };
    },
  }),
  def({
    name: "propose_document_patch",
    description: "Record a proposed text change for human review. Does NOT modify documents; the patch is validated and committed only after approval.",
    schema: z.object({ section_id: id, find: z.string().min(1).max(2000), replace: z.string().max(2000), reason: z.string().min(3).max(500) }),
    handler: (a, ctx) => {
      ownNode(a.section_id, ctx);
      const s = getSectionByNode(a.section_id);
      if (!s) throw new Error("section not found");
      if (!s.content.includes(a.find)) throw new Error("find text is not an exact substring of the section");
      if (!ctx.runId) return { accepted: false, reason: "proposals require an active agent run" };
      const doc = getDocument(s.document_id)!;
      const pid = newId("pat");
      const start = s.content.indexOf(a.find);
      getDb().insert("document_patches", {
        id: pid,
        run_id: ctx.runId,
        workspace_id: ctx.workspaceId,
        document_id: s.document_id,
        expected_version: doc.current_version,
        section_id: a.section_id,
        original_text: s.content,
        replacement_text: s.content.slice(0, start) + a.replace + s.content.slice(start + a.find.length),
        hunks_json: JSON.stringify([{ find: a.find, replace: a.replace, start, reason: a.reason, method: "gemini-flash", confidence: 0.6 }]),
        reason: a.reason,
        confidence: 0.6,
        method: "gemini-flash",
        routing_reason: "proposed via tool call",
        status: "review",
        safe: 0,
        created_at: nowIso(),
        updated_at: nowIso(),
      });
      return { accepted: true, patch_id: pid, status: "review" };
    },
  }),
  def({
    name: "validate_patch",
    description: "Return the deterministic validation report of a proposed patch.",
    schema: z.object({ patch_id: id }),
    handler: (a, ctx) => {
      const p = getDb().get<{ workspace_id: string; status: string; validation_json: string | null }>("SELECT workspace_id, status, validation_json FROM document_patches WHERE id = ?", a.patch_id);
      if (!p || p.workspace_id !== ctx.workspaceId) throw new Error("unknown patch");
      return { status: p.status, validation: p.validation_json ? JSON.parse(p.validation_json) : null };
    },
  }),
  def({
    name: "get_cached_result",
    description: "Check whether a verified cached result exists for a task type + input hash.",
    schema: z.object({ task_type: z.string().max(40), input_hash: z.string().max(80) }),
    handler: (a) => {
      const row = getDb().get<{ key: string; valid: number; hits: number }>("SELECT key, valid, hits FROM execution_cache WHERE task_type = ? AND input_hash = ? ORDER BY created_at DESC LIMIT 1", a.task_type, a.input_hash);
      return row ? { found: true, valid: !!row.valid, hits: row.hits } : { found: false, key_example: cacheKey({ taskType: a.task_type, inputHash: a.input_hash, deps: [], model: "", promptVersion: "" }).slice(0, 12) };
    },
  }),
  def({
    name: "request_human_approval",
    description: "Flag something for a human reviewer (recorded in the audit log and run timeline).",
    schema: z.object({ summary: z.string().min(3).max(600), node_ids: z.array(id).max(20).optional() }),
    handler: (a, ctx) => {
      audit(ctx.workspaceId, "agent", "approval.requested", "run", ctx.runId ?? undefined, a);
      return { recorded: true };
    },
  }),
  def({
    name: "record_candidate_decision",
    description: "Decide whether a possibly-affected node truly depends on the change (include=true) or not. Give a short evidence-based reason.",
    schema: z.object({ node_id: id, include: z.boolean(), reason: z.string().min(3).max(400) }),
    handler: (a, ctx) => {
      ownNode(a.node_id, ctx);
      ctx.decisions?.set(a.node_id, { include: a.include, reason: a.reason });
      return { recorded: true };
    },
  }),
];

export function toolDeclarations(names?: string[]): FunctionDeclaration[] {
  return TOOLS.filter((t) => !names || names.includes(t.name)).map((t) => ({
    name: t.name,
    description: t.description,
    parametersJsonSchema: toGeminiSchema(t.schema),
  }));
}

/** Validate and run one tool call. Errors are returned to the model, never thrown into the run. */
export async function executeTool(name: string, rawArgs: unknown, ctx: ToolContext, allowed?: string[]) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool || (allowed && !allowed.includes(name))) return { error: `tool ${name} is not available` };
  const parsed = tool.schema.safeParse(rawArgs);
  if (!parsed.success) return { error: `invalid arguments: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
  try {
    const out = await tool.handler(parsed.data, ctx);
    const s = JSON.stringify(out);
    return s.length > 12000 ? { truncated: true, result: JSON.parse(JSON.stringify(out, null, 0).slice(0, 0) || "null"), preview: s.slice(0, 12000) } : out;
  } catch (e) {
    return { error: String((e as Error).message).slice(0, 300) };
  }
}
