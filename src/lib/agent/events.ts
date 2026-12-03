/** Persisted agent execution events (streamed to the UI via SSE from the agent_steps table). */
import { getDb, newId, nowIso, parseJson } from "../db";

export type Phase = "OBSERVE" | "UNDERSTAND" | "TRACE" | "PLAN" | "PATCH" | "VERIFY" | "COMMIT";

export function emitStep(
  runId: string,
  phase: Phase,
  kind: string,
  title: string,
  detail?: unknown,
  extra: { model?: string | null; durationMs?: number } = {},
) {
  const db = getDb();
  const seq = Number((db.get<{ m: number | null }>("SELECT MAX(seq) m FROM agent_steps WHERE run_id = ?", runId)?.m ?? 0)) + 1;
  db.insert("agent_steps", {
    id: newId("stp"),
    run_id: runId,
    seq,
    phase,
    kind,
    title,
    detail_json: detail === undefined ? null : JSON.stringify(detail),
    model: extra.model ?? null,
    duration_ms: extra.durationMs ?? null,
    created_at: nowIso(),
  });
  db.update("agent_runs", "id", runId, { phase });
}

export function getSteps(runId: string, afterSeq = 0) {
  return getDb()
    .all("SELECT * FROM agent_steps WHERE run_id = ? AND seq > ? ORDER BY seq", runId, afterSeq)
    .map((r) => ({
      id: r.id as string,
      seq: Number(r.seq),
      phase: r.phase as Phase,
      kind: r.kind as string,
      title: r.title as string,
      detail: parseJson(r.detail_json, null),
      model: (r.model as string) ?? null,
      durationMs: r.duration_ms === null ? null : Number(r.duration_ms),
      createdAt: r.created_at as string,
    }));
}
