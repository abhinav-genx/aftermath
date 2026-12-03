/**
 * Validated patch-and-commit service. The only path by which agent output mutates documents.
 *   approve/reject  → status changes only
 *   commit          → one transaction: optimistic version check, apply, new versions, fact sync,
 *                     cache/memory invalidation, audit
 *   rollback        → restores pre-run content as *new* versions (history is preserved)
 */
import { getDb, nowIso, parseJson, audit } from "../db";
import { splitSections } from "../core/sections";
import { extractValues, sameDisplayedAmount } from "../core/values";
import { invalidateForNodes } from "../cache/cache";
import { getNode, rowToNode, updateNode } from "../graph/store";
import type { FactValue } from "../graph/types";
import { markMemoryStale, recordProcedure } from "../memory/memory";
import { matchSections } from "../changes/detect";
import { getDocument, getSections, writeNewVersion } from "../ingest/documents";
import { emitStep } from "./events";
import { docName, notifyTagged, runCause } from "../notify/notify";
import { diffToHunks, validatePatch } from "./patcher";
import { ensureBackground } from "../artifacts/imageServer";

export class CommitConflictError extends Error {
  constructor(public conflicts: { documentId: string; expected: number; actual: number }[]) {
    super(`Version conflict: ${conflicts.map((c) => `${c.documentId} expected v${c.expected} got v${c.actual}`).join(", ")}`);
    this.name = "CommitConflictError";
  }
}

interface PatchRow {
  id: string;
  run_id: string;
  workspace_id: string;
  document_id: string;
  expected_version: number;
  section_id: string;
  original_text: string;
  replacement_text: string;
  status: string;
  safe: number;
  method: string;
  dependencies_json: string;
  validation_json: string | null;
}

export function listPatches(runId: string) {
  return getDb().all("SELECT * FROM document_patches WHERE run_id = ? ORDER BY created_at", runId) as unknown as PatchRow[];
}

export function decidePatches(runId: string, opts: { patchIds?: string[]; safeOnly?: boolean; decision: "approve" | "reject"; actor?: string }) {
  const db = getDb();
  const patches = listPatches(runId).filter((p) => {
    if (opts.patchIds && !opts.patchIds.includes(p.id)) return false;
    if (opts.safeOnly && !p.safe) return false;
    return ["verified", "review", "failed", "approved", "rejected"].includes(p.status);
  });
  let changed = 0;
  const skipped: string[] = [];
  db.tx(() => {
    for (const p of patches) {
      if (opts.decision === "approve" && p.status === "failed" && p.method !== "human") {
        skipped.push(p.id); // failed verification cannot be approved; edit it first
        continue;
      }
      if (opts.decision === "approve" && p.status === "review" && p.original_text === p.replacement_text) {
        skipped.push(p.id); // nothing to apply until a human writes the change
        continue;
      }
      db.update("document_patches", "id", p.id, { status: opts.decision === "approve" ? "approved" : "rejected", updated_at: nowIso() });
      changed++;
    }
  });
  if (changed) audit(patches[0]?.workspace_id ?? null, opts.actor ?? "user", `patch.${opts.decision}`, "run", runId, { count: changed, safeOnly: !!opts.safeOnly });
  return { changed, skipped };
}

/** Human-edited replacement for a patch; re-validated deterministically. */
export function editPatch(patchId: string, replacement: string, actor = "user") {
  const db = getDb();
  const p = db.get("SELECT * FROM document_patches WHERE id = ?", patchId) as unknown as PatchRow | undefined;
  if (!p) throw new Error("patch not found");
  if (!["verified", "review", "failed", "approved", "rejected"].includes(p.status)) throw new Error(`cannot edit a ${p.status} patch`);
  const doc = getDocument(p.document_id)!;
  const cur = getSections(p.document_id).find((s) => s.node_id === p.section_id);
  const deps = parseJson<{ id: string; newAmount: number | null }[]>(p.dependencies_json, []);
  const allowed = [...extractValues(p.original_text).map((v) => v.amount), ...deps.map((d) => d.newAmount).filter((n): n is number => n !== null)];
  const v = validatePatch({
    original: p.original_text,
    replacement,
    hunks: diffToHunks(p.original_text, replacement, "human", "human edit"),
    currentSectionText: cur?.content ?? null,
    expectedVersion: p.expected_version,
    currentVersion: doc.current_version,
    task: { sectionNodeId: p.section_id, documentId: p.document_id, documentTitle: doc.title, expectedVersion: p.expected_version, heading: "", text: p.original_text, textHash: "", facts: [], level: 0 },
    allowed,
    mustContain: [],
  });
  // humans may legitimately introduce new numbers; that check is advisory for human edits
  const blocking = v.checks.filter((c) => !c.pass && c.name !== "no_unsupported_numbers" && c.name !== "unrelated_content_preserved");
  db.update("document_patches", "id", patchId, {
    replacement_text: replacement,
    hunks_json: JSON.stringify(diffToHunks(p.original_text, replacement, "human", "human edit")),
    method: "human",
    status: blocking.length ? "failed" : "verified",
    safe: 0,
    confidence: 1,
    validation_json: JSON.stringify({ ...v, pass: blocking.length === 0, human: true }),
    updated_at: nowIso(),
  });
  audit(p.workspace_id, actor, "patch.edit", "patch", patchId, { blocking: blocking.map((b) => b.name) });
  return { status: blocking.length ? "failed" : "verified", validation: v };
}

export function commitRun(runId: string, actor = "user") {
  const db = getDb();
  const run = db.get("SELECT * FROM agent_runs WHERE id = ?", runId);
  if (!run) throw new Error("run not found");
  if (!["awaiting_approval", "completed", "paused_budget", "partially_committed"].includes(run.status as string)) throw new Error(`run is ${run.status}; nothing to commit`);
  const approved = listPatches(runId).filter((p) => p.status === "approved");
  if (!approved.length) throw new Error("no approved patches to commit");

  const result = db.tx(() => {
    // optimistic concurrency: every document must still be at the version the patch was built on
    const conflicts: { documentId: string; expected: number; actual: number }[] = [];
    const byDoc = new Map<string, PatchRow[]>();
    for (const p of approved) byDoc.set(p.document_id, [...(byDoc.get(p.document_id) ?? []), p]);
    for (const [docId, ps] of byDoc) {
      const doc = getDocument(docId)!;
      for (const p of ps) if (p.expected_version !== doc.current_version) conflicts.push({ documentId: docId, expected: p.expected_version, actual: doc.current_version });
    }
    if (conflicts.length) throw new CommitConflictError(conflicts);

    // a run may be committed in several steps; keep the EARLIEST snapshot of each document/node
    const snapshot: { documents: { id: string; version: number; content: string }[]; nodes: { id: string; value_json: string | null; evidence: string | null; content: string; status: string }[] } = parseJson(
      run.snapshot_json,
      { documents: [], nodes: [] },
    );
    const snapDocs = new Set(snapshot.documents.map((d) => d.id));
    const snapNodes = new Set(snapshot.nodes.map((n) => n.id));
    const changedNodes: string[] = [];
    const committed: { documentId: string; version: number; sections: number }[] = [];
    // roots of this run, so a later re-run can recognise already-synchronised nodes
    const runTotals = parseJson<{ changeEventIds: string[] }>(run.totals_json, { changeEventIds: [] });
    const syncedTo: Record<string, string> = {};
    for (const evId of runTotals.changeEventIds) {
      const ev = db.get<{ affected_fact_ids: string }>("SELECT affected_fact_ids FROM change_events WHERE id = ?", evId);
      for (const fid of parseJson<string[]>(ev?.affected_fact_ids, [])) {
        const n = getNode(fid);
        if (n) syncedTo[fid] = n.hash;
      }
    }
    for (const [docId, ps] of byDoc) {
      const doc = getDocument(docId)!;
      if (!snapDocs.has(docId)) snapshot.documents.push({ id: docId, version: doc.current_version, content: doc.content });
      const sections = getSections(docId);
      const contents = sections.map((s) => {
        const p = ps.find((x) => x.section_id === s.node_id);
        if (!p) return s.content;
        if (s.content !== p.original_text) throw new CommitConflictError([{ documentId: docId, expected: p.expected_version, actual: doc.current_version }]);
        return p.replacement_text;
      });
      const newContent = contents.join("");
      const parsed = splitSections(newContent);
      const { matches } = matchSections(sections, parsed);
      const { version } = writeNewVersion(doc, newContent, parsed, matches.map((m) => m.old?.node_id ?? null), {
        createdBy: `agent:${runId}`,
        reason: `AfterMath sync (${ps.length} patch${ps.length > 1 ? "es" : ""})`,
        runId,
      });
      committed.push({ documentId: docId, version, sections: ps.length });
      // synchronise the facts each patch was responsible for
      for (const p of ps) {
        changedNodes.push(p.section_id);
        for (const d of parseJson<{ id: string; newAmount: number | null }[]>(p.dependencies_json, [])) {
          const n = getNode(d.id);
          if (!n) continue;
          if (!snapNodes.has(n.id)) {
            snapshot.nodes.push({ id: n.id, value_json: n.value ? JSON.stringify(n.value) : null, evidence: n.evidence, content: n.content, status: n.status });
            snapNodes.add(n.id);
          }
          const newEvidence = locateNewEvidence(p.original_text, p.replacement_text, n.evidence);
          let value: FactValue | null = n.value;
          if (value && d.newAmount !== null) {
            const lit = extractValues(newEvidence ?? "").find((v) => sameDisplayedAmount(v, d.newAmount!));
            value = { ...value, amount: d.newAmount, display: lit?.raw ?? value.display };
          } else if (value && value.role === "semantic") {
            const lit = extractValues(newEvidence ?? "").find((v) => v.kind === value!.kind);
            if (lit) value = { ...value, amount: lit.amount, display: lit.raw };
          }
          if (value) value = { ...value, syncedTo: { ...(value.syncedTo ?? {}), ...syncedTo } };
          updateNode(n.id, { value, evidence: newEvidence ?? n.evidence, status: "synchronized", verification: "verified" });
          changedNodes.push(n.id);
        }
      }
      for (const p of ps) db.update("document_patches", "id", p.id, { status: "applied", applied_version: version, updated_at: nowIso() });
    }
    const invalidated = invalidateForNodes(changedNodes, `run ${runId} committed`);
    const stale = markMemoryStale(changedNodes, `run ${runId} committed new versions`);
    const t = nowIso();
    // rebase still-open patches whose own section was untouched onto the new document version
    for (const c of committed) {
      const secs = getSections(c.documentId);
      for (const p of db.all<{ id: string; section_id: string; original_text: string }>(
        "SELECT id, section_id, original_text FROM document_patches WHERE run_id = ? AND document_id = ? AND status IN ('verified','review','failed','approved')",
        runId,
        c.documentId,
      )) {
        if (secs.find((s) => s.node_id === p.section_id)?.content === p.original_text)
          db.update("document_patches", "id", p.id, { expected_version: c.version, updated_at: nowIso() });
      }
    }
    // patches still open (human review / failed / not yet approved) keep the run partially committed
    const open = Number(
      db.get<{ c: number }>("SELECT COUNT(*) c FROM document_patches WHERE run_id = ? AND status IN ('verified','review','failed','approved')", runId)?.c ?? 0,
    );
    db.update("agent_runs", "id", runId, { status: open ? "partially_committed" : "committed", committed_at: t, snapshot_json: JSON.stringify(snapshot), phase: "COMMIT" });
    audit(run.workspace_id as string, actor, "run.commit", "run", runId, { committed, invalidated });
    return { committed, invalidatedCache: invalidated, staleMemories: stale };
  });
  emitStep(runId, "COMMIT", "committed", `Changes committed: ${result.committed.length} document(s), ${approved.length} patch(es)`, result);
  // proposals in other runs for the sections just committed are now stale → superseded
  const sections = [...new Set(approved.map((p) => p.section_id))];
  if (sections.length) {
    const ph = sections.map(() => "?").join(",");
    const affectedRuns = db.all<{ run_id: string }>(
      `SELECT DISTINCT run_id FROM document_patches WHERE run_id != ? AND section_id IN (${ph}) AND status IN ('verified','review','failed','approved')`,
      runId,
      ...sections,
    );
    db.run(
      `UPDATE document_patches SET status = 'superseded', updated_at = ? WHERE run_id != ? AND section_id IN (${ph}) AND status IN ('verified','review','failed','approved')`,
      nowIso(),
      runId,
      ...sections,
    );
    for (const r of affectedRuns) {
      const open = db.get<{ c: number }>("SELECT COUNT(*) c FROM document_patches WHERE run_id = ? AND status IN ('verified','review','failed','approved')", r.run_id)!.c;
      if (!Number(open)) db.run("UPDATE agent_runs SET status = CASE WHEN status = 'partially_committed' THEN 'committed' ELSE 'completed' END WHERE id = ? AND status IN ('awaiting_approval','partially_committed')", r.run_id);
    }
  }
  // tell people tagged on the updated files what changed and why
  const actorId = db.get<{ id: string }>("SELECT id FROM users WHERE email = ?", actor)?.id ?? null;
  const cause = runCause(runId);
  for (const c of result.committed) {
    const n = approved.filter((p) => p.document_id === c.documentId).length;
    notifyTagged(
      c.documentId,
      {
        type: "updated",
        title: `${docName(c.documentId)} was updated${actor === "auto-sync" ? " automatically" : ""}`,
        body: `Because ${cause}. ${n} section${n === 1 ? "" : "s"} updated${actor === "auto-sync" ? " by auto-sync" : ` — approved by ${actor}`}.`,
        runId,
        actor,
      },
      { excludeUserId: actorId },
    );
  }
  // AI-generated reports that were just synchronised
  for (const c of result.committed)
    db.run("UPDATE artifacts SET status = 'ready', status_reason = NULL, last_synced_at = ?, updated_at = ? WHERE document_id = ? AND policy != 'freeze'", nowIso(), nowIso(), c.documentId);
  // AI images whose visual prompt changed get a new background (no-op when the prompt is unchanged)
  for (const c of result.committed) if (getDocument(c.documentId)?.file_format === "png") void ensureBackground(c.documentId, undefined, { notify: true });
  recordProcedure(run.workspace_id as string, "numeric-propagation", "Propagate a numeric source change", {
    steps: ["deterministic value diff", "reverse-BFS blast radius", "formula recalculation", "literal patch (no model)", "Gemini Flash for semantic references", "deterministic + model verification", "human approval", "atomic commit"],
    lastRunId: runId,
  });
  return result;
}

/** Find the sentence in the replacement that corresponds to the old evidence quote. */
function locateNewEvidence(original: string, replacement: string, evidence: string | null): string | null {
  if (!evidence) return null;
  if (replacement.includes(evidence)) return evidence;
  const at = original.indexOf(evidence);
  if (at < 0) return null;
  // map the evidence span through the diff: take the replacement line at the same line index
  const lineIdx = original.slice(0, at).split("\n").length - 1;
  const span = evidence.split("\n").length;
  return replacement.split("\n").slice(lineIdx, lineIdx + span).join("\n").trim() || null;
}

export function rollbackRun(runId: string, opts: { includeSource?: boolean; actor?: string } = {}) {
  const db = getDb();
  const run = db.get("SELECT * FROM agent_runs WHERE id = ?", runId);
  if (!run) throw new Error("run not found");
  if (run.status !== "committed" && run.status !== "partially_committed") throw new Error(`only committed runs can be rolled back (run is ${run.status})`);
  const snapshot = parseJson<{ documents: { id: string; version: number; content: string }[]; nodes: { id: string; value_json: string | null; evidence: string | null; content: string; status: string }[] }>(
    run.snapshot_json,
    { documents: [], nodes: [] },
  );
  const totals = parseJson<{ changeEventIds: string[] }>(run.totals_json, { changeEventIds: [] });
  const result = db.tx(() => {
    const restored: { documentId: string; version: number }[] = [];
    const changedNodes: string[] = [];
    const restoreDoc = (docId: string, content: string, reason: string) => {
      const doc = getDocument(docId)!;
      if (doc.content === content) return;
      const sections = getSections(docId);
      const parsed = splitSections(content);
      const { matches } = matchSections(sections, parsed);
      const { version, sectionNodeIds } = writeNewVersion(doc, content, parsed, matches.map((m) => m.old?.node_id ?? null), {
        createdBy: `rollback:${runId}`,
        reason,
        runId,
      });
      changedNodes.push(...sectionNodeIds);
      restored.push({ documentId: docId, version });
    };
    for (const d of snapshot.documents) restoreDoc(d.id, d.content, `rollback of ${runId}`);
    for (const n of snapshot.nodes) {
      const node = getNode(n.id);
      if (!node) continue;
      updateNode(n.id, { value: n.value_json ? JSON.parse(n.value_json) : null, evidence: n.evidence, content: n.content, status: "current" });
      changedNodes.push(n.id);
    }
    if (opts.includeSource) {
      // also revert the triggering source edit(s) → previous consistent state
      for (const evId of totals.changeEventIds) {
        const ev = db.get<{ document_id: string; from_version: number; value_changes_json: string }>(
          "SELECT document_id, from_version, value_changes_json FROM change_events WHERE id = ?",
          evId,
        );
        if (!ev) continue;
        const prior = db.get<{ content: string }>("SELECT content FROM document_versions WHERE document_id = ? AND version = ?", ev.document_id, ev.from_version);
        if (prior) restoreDoc(ev.document_id, prior.content, `rollback of source edit (run ${runId})`);
        for (const vc of parseJson<{ factId: string; oldAmount: number; oldRaw: string; newRaw: string }[]>(ev.value_changes_json, [])) {
          const f = db.get("SELECT * FROM knowledge_nodes WHERE id = ?", vc.factId);
          if (!f) continue;
          const n = rowToNode(f);
          updateNode(n.id, {
            value: n.value ? { ...n.value, amount: vc.oldAmount, display: vc.oldRaw } : null,
            evidence: n.evidence ? n.evidence.split(vc.newRaw).join(vc.oldRaw) : n.evidence,
            content: n.content.split(vc.newRaw).join(vc.oldRaw),
            status: "current",
          });
          changedNodes.push(n.id);
        }
      }
    }
    db.run("UPDATE document_patches SET status = 'rolled_back', updated_at = ? WHERE run_id = ? AND status = 'applied'", nowIso(), runId);
    db.update("agent_runs", "id", runId, { status: "rolled_back", rolled_back_at: nowIso() });
    const invalidated = invalidateForNodes(changedNodes, `run ${runId} rolled back`);
    markMemoryStale(changedNodes, `run ${runId} rolled back`);
    audit(run.workspace_id as string, opts.actor ?? "user", "run.rollback", "run", runId, { restored, includeSource: !!opts.includeSource });
    return { restored, invalidatedCache: invalidated };
  });
  emitStep(runId, "COMMIT", "rolled_back", `Rolled back: ${result.restored.length} document(s) restored as new versions`, result);
  return result;
}
