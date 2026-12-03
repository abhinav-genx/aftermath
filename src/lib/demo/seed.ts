import { getDb, nowIso, audit } from "../db";
import { createEdge, createNode } from "../graph/store";
import { mapRefs, formulaRefs } from "../graph/formula";
import type { FactValue } from "../graph/types";
import { applyDocumentEdit, type UpdateResult } from "../changes/detect";
import { createDocument, getDocumentBySlug, getSections, DEFAULT_WORKSPACE } from "../ingest/documents";
import { DEMO_EDIT, NOVAPAY_DOCS } from "./novapay";

/** Remove a workspace and everything in it (cascades). */
export function deleteWorkspace(workspaceId: string) {
  const db = getDb();
  db.tx(() => {
    db.run("DELETE FROM document_patches WHERE workspace_id = ?", workspaceId);
    db.run("DELETE FROM token_usage WHERE workspace_id = ?", workspaceId);
    db.run("DELETE FROM execution_cache WHERE workspace_id = ?", workspaceId);
    db.run("DELETE FROM document_sections WHERE document_id IN (SELECT id FROM documents WHERE workspace_id = ?)", workspaceId);
    db.run("DELETE FROM workspaces WHERE id = ?", workspaceId);
  });
}

/** Seed a fresh, dedicated workspace with NovaPay (tests and benchmark snapshots). */
export function seedNovaPay(workspaceId = DEFAULT_WORKSPACE, opts: { name?: string; kind?: string } = {}) {
  const db = getDb();
  deleteWorkspace(workspaceId);
  db.insert("workspaces", { id: workspaceId, name: opts.name ?? "NovaPay", kind: opts.kind ?? "demo", created_at: nowIso() });
  return insertNovaPay(workspaceId, null);
}

export const SAMPLE_FOLDER = "NovaPay sample";

export function sampleLoaded(workspaceId: string): boolean {
  return !!getDb().get("SELECT id FROM documents WHERE workspace_id = ? AND origin = 'fixture' AND slug = 'pricing-policy'", workspaceId);
}

/**
 * Opt-in: add the NovaPay sample files to a user's drive, inside a "NovaPay sample" folder.
 * Never touches the user's own files.
 */
export function addNovaPaySample(workspaceId: string, ownerId: string | null) {
  if (sampleLoaded(workspaceId)) return { added: false, documents: 0, facts: 0 };
  const db = getDb();
  const folderId = `fld_s${workspaceId.slice(-14)}`;
  db.run("DELETE FROM folders WHERE id = ?", folderId);
  const t = nowIso();
  db.insert("folders", { id: folderId, workspace_id: workspaceId, parent_id: null, name: SAMPLE_FOLDER, origin: "sample", created_at: t, updated_at: t });
  const r = insertNovaPay(workspaceId, folderId, ownerId);
  return { added: true, ...r };
}

/** Remove the sample files (and their knowledge) from a user's drive. */
export function removeNovaPaySample(workspaceId: string) {
  const db = getDb();
  const docs = db.all<{ id: string }>("SELECT id FROM documents WHERE workspace_id = ? AND origin = 'fixture'", workspaceId);
  db.tx(() => {
    for (const d of docs) {
      db.run("DELETE FROM knowledge_nodes WHERE source_document_id = ? OR id = ?", d.id, d.id);
      db.run("DELETE FROM change_events WHERE document_id = ?", d.id);
      db.run("DELETE FROM documents WHERE id = ?", d.id);
    }
    db.run("DELETE FROM folders WHERE workspace_id = ? AND origin = 'sample'", workspaceId);
  });
  return { removed: docs.length };
}

function insertNovaPay(workspaceId: string, folderId: string | null, ownerId: string | null = null) {
  const db = getDb();
  const ids = new Map<string, string>(); // fixture id -> node id
  const pending: { nodeId: string; fact: (typeof NOVAPAY_DOCS)[number]["facts"][number] }[] = [];

  db.tx(() => {
    for (const d of NOVAPAY_DOCS) {
      const { document } = createDocument({
        workspaceId,
        title: d.title,
        content: d.content,
        docType: d.docType,
        authoritative: d.authoritative,
        origin: "fixture",
        slug: d.slug,
        folderId,
        fileName: `${d.title}.md`,
        fileFormat: "md",
        ownerId,
      });
      db.update("documents", "id", document.id, { index_method: "fixture" });
      const sections = getSections(document.id);
      for (const f of d.facts) {
        const sec = sections.find((s) => s.content.includes(f.quote));
        if (!sec) throw new Error(`fixture quote not found in ${d.slug}: ${f.quote}`);
        const value: FactValue | null =
          f.amount !== undefined
            ? { amount: f.amount, kind: f.kind ?? "number", currency: f.kind === "currency" ? "INR" : null, unit: f.unit ?? null, role: f.role ?? "independent" }
            : null;
        const nodeId = createNode({
          workspaceId,
          type: f.type ?? (value ? "value" : "fact"),
          key: f.key ?? null,
          label: f.label,
          content: f.quote,
          value,
          sourceDocumentId: document.id,
          sourceSectionId: sec.node_id,
          confidence: 1,
          verification: "verified",
          evidence: f.quote,
          origin: "fixture",
          generatedBy: "fixture",
        });
        createEdge({ workspaceId, from: sec.node_id, to: nodeId, type: "CONTAINS", origin: "fixture", evidence: f.quote });
        ids.set(f.id, nodeId);
        pending.push({ nodeId, fact: f });
      }
    }
    // dependency edges + formulas (refs resolved to node ids)
    for (const { nodeId, fact } of pending) {
      if (fact.source) {
        createEdge({
          workspaceId,
          from: nodeId,
          to: ids.get(fact.source)!,
          type: fact.role === "semantic" ? "DEPENDS_ON" : "DERIVED_FROM",
          confidence: fact.role === "semantic" ? 0.9 : 1,
          evidence:
            fact.role === "semantic"
              ? `"${fact.quote}" is only true while the source value holds`
              : `restates the value defined by the source ("${fact.quote}")`,
          origin: "fixture",
        });
      }
      if (fact.formula) {
        const mapped = mapRefs(fact.formula, (r) => ids.get(r)!);
        const row = db.get<{ value_json: string }>("SELECT value_json FROM knowledge_nodes WHERE id = ?", nodeId)!;
        const v = JSON.parse(row.value_json) as FactValue;
        v.formula = mapped;
        db.update("knowledge_nodes", "id", nodeId, { value_json: JSON.stringify(v) });
        for (const r of formulaRefs(mapped))
          createEdge({ workspaceId, from: nodeId, to: r, type: "DERIVED_FROM", confidence: 1, evidence: "computed by formula", origin: "fixture" });
      }
      if (fact.candidateOf) {
        createEdge({
          workspaceId,
          from: nodeId,
          to: ids.get(fact.candidateOf)!,
          type: "RELATES_TO",
          confidence: 0.55,
          status: "candidate",
          evidence: "Topically related to billing/pricing; dependency not confirmed.",
          origin: "fixture",
        });
      }
    }
    // a document-level citation for provenance
    const spec = getDocumentBySlug(workspaceId, "product-spec");
    const pricing = getDocumentBySlug(workspaceId, "pricing-policy");
    if (spec && pricing)
      createEdge({ workspaceId, from: spec.id, to: pricing.id, type: "REFERENCES", confidence: 1, evidence: "“see Pricing Policy”", origin: "fixture" });
  });
  audit(workspaceId, "system", "sample.load", "workspace", workspaceId, { documents: NOVAPAY_DOCS.length });
  return { workspaceId, documents: NOVAPAY_DOCS.length, facts: pending.length };
}

/** Apply the live-demo edit (₹499 → ₹699) through the normal edit path. */
export function applyDemoEdit(workspaceId = DEFAULT_WORKSPACE): UpdateResult {
  const doc = getDocumentBySlug(workspaceId, DEMO_EDIT.slug);
  if (!doc || doc.origin !== "fixture") throw new Error("The NovaPay sample files are not in your drive — load them first.");
  if (doc.trashed_at) throw new Error("The sample Pricing Policy is in the trash — restore it first.");
  if (!doc.content.includes(DEMO_EDIT.find)) throw new Error("Pricing Policy no longer contains ₹499/month — reset or roll back first");
  return applyDocumentEdit(doc.id, doc.content.replace(DEMO_EDIT.find, DEMO_EDIT.replace), {
    actor: "user",
    reason: "Live demo: raise Pro price to ₹699/month",
    expectedVersion: doc.current_version,
  });
}
