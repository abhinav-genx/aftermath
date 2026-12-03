/**
 * What happens after a person changes a file (edit or new-version upload):
 *   1. people tagged on the file are notified (with the change summary)
 *   2. if the change reaches any AI-generated artifact, the update agent starts immediately
 */
import { getDocument } from "../ingest/documents";
import { artifactPolicies } from "../artifacts/generate";
import { analyzeImpact } from "../agent/analyze";
import { createRun, startRun } from "../agent/orchestrator";
import type { Budget } from "../agent/governor";
import type { UpdateResult } from "../changes/detect";
import { notifyTagged, docName } from "../notify/notify";
import type { PublicUser } from "../auth/auth";

export function afterUserEdit(ws: string, documentId: string, result: UpdateResult, user: PublicUser, kind: "edited" | "new_version", budget: Budget) {
  if (result.noop) return { autoRun: null };
  const meaningful = result.changeEvents.filter((e) => e.classification !== "formatting");
  const values = meaningful.filter((e) => e.previous_value).map((e) => `${e.previous_value} → ${e.updated_value}`);
  notifyTagged(
    documentId,
    {
      type: kind,
      title: kind === "new_version" ? `${user.name} uploaded a new version of ${docName(documentId)}` : `${user.name} edited ${docName(documentId)}`,
      body: values.length
        ? `Changed values: ${values.slice(0, 4).join(", ")}.`
        : meaningful.length
          ? `${meaningful.length} section${meaningful.length === 1 ? "" : "s"} changed.`
          : "Formatting changes only.",
      actor: user.email,
    },
    { excludeUserId: user.id },
  );

  const ids = meaningful.map((e) => e.id);
  if (!ids.length) return { autoRun: null };
  const policies = artifactPolicies(ws);
  if (!policies.size) return { autoRun: null };
  const affected = analyzeImpact(ws, ids)
    .documents.map((d) => d.documentId)
    .filter((docId) => policies.has(docId));
  if (!affected.length) return { autoRun: null };
  const runId = createRun(ws, ids, budget);
  void startRun(runId);
  return { autoRun: { runId, artifacts: affected.map((docId) => getDocument(docId)?.title ?? docId) } };
}
