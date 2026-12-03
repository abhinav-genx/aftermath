import { describe, it, expect, beforeEach } from "vitest";
import { freshDb } from "./helpers";
import { splitSections, joinSections } from "@/lib/core/sections";
import { extractValues, formatLike } from "@/lib/core/values";
import { applyDocumentEdit, classifySectionChange, diffValues, VersionConflictError } from "@/lib/changes/detect";
import { createDocument, getSections } from "@/lib/ingest/documents";
import { createEdge, createNode, getNode } from "@/lib/graph/store";
import { getDb } from "@/lib/db";

const DOC = `# Policy

## Price

Plan costs ₹499/month.

## Support

Email support within 24 hours.
`;

describe("sections and values", () => {
  it("splits markdown into sections that reconstruct the document exactly", () => {
    const s = splitSections(DOC);
    expect(s.map((x) => x.heading)).toEqual(["Policy", "Price", "Support"]);
    expect(joinSections(s)).toBe(DOC);
    const plain = "para one\n\npara two\n";
    expect(joinSections(splitSections(plain))).toBe(plain);
  });

  it("parses Indian/Western grouping and scales, and formats in the same style", () => {
    const v = extractValues("MRR ₹4,99,000; annual ₹5,988,000; ARR ₹59.88 lakh; 20% off; 1,000 users");
    expect(v.map((x) => x.amount)).toEqual([499000, 5988000, 5988000, 20, 1000]);
    expect(formatLike(v[0], 699000)).toBe("₹6,99,000");
    expect(formatLike(v[1], 8388000)).toBe("₹8,388,000");
    expect(formatLike(v[2], 8388000)).toBe("₹83.88 lakh");
  });

  it("classifies formatting-only vs value vs semantic changes", () => {
    expect(classifySectionChange("Plan costs **₹499**/month.", "Plan  costs ₹499/month.")).toBe("formatting");
    expect(classifySectionChange("Plan costs ₹499/month.", "Plan costs ₹699/month.")).toBe("value_change");
    expect(classifySectionChange("Support by email.", "Support by phone.")).toBe("semantic");
    const d = diffValues("a ₹499 b 12", "a ₹699 b 12");
    expect(d.pairs.map((p) => [p.old.raw, p.new.raw])).toEqual([["₹499", "₹699"]]);
  });
});

describe("incremental change detection", () => {
  beforeEach(() => freshDb());

  function setup() {
    getDb().insert("workspaces", { id: "w", name: "w", kind: "user", created_at: new Date().toISOString() });
    const { document } = createDocument({ workspaceId: "w", title: "Policy", content: DOC });
    const secs = getSections(document.id);
    const price = secs.find((s) => s.heading === "Price")!;
    const fact = createNode({ workspaceId: "w", type: "value", label: "price", content: "Plan costs ₹499/month.", evidence: "Plan costs ₹499/month.", value: { amount: 499, kind: "currency", role: "source", display: "₹499" }, sourceDocumentId: document.id, sourceSectionId: price.node_id, origin: "test" });
    createEdge({ workspaceId: "w", from: price.node_id, to: fact, type: "CONTAINS", origin: "test" });
    return { document, secs, fact };
  }

  it("detects the changed section, reuses unchanged sections and updates the fact", () => {
    const { document, secs, fact } = setup();
    const r = applyDocumentEdit(document.id, DOC.replace("₹499", "₹699"), { actor: "test" });
    expect(r.modifiedSections).toBe(1);
    expect(r.unchangedSections).toBe(2);
    expect(r.changeEvents).toHaveLength(1);
    expect(r.changeEvents[0].classification).toBe("value_change");
    expect(JSON.parse(r.changeEvents[0].affected_fact_ids)).toEqual([fact]);
    // unchanged sections keep their node ids
    const after = getSections(document.id);
    expect(after.map((s) => s.node_id)).toEqual(secs.map((s) => s.node_id));
    expect(getNode(fact)!.value!.amount).toBe(699);
  });

  it("ignores formatting-only edits and no-op saves", () => {
    const { document } = setup();
    expect(applyDocumentEdit(document.id, DOC, { actor: "t" }).noop).toBe(true);
    const r = applyDocumentEdit(document.id, DOC.replace("Plan costs", "Plan  costs"), { actor: "t" });
    expect(r.changeEvents.map((e) => e.classification)).toEqual(["formatting"]);
  });

  it("rejects edits based on a stale version (optimistic concurrency)", () => {
    const { document } = setup();
    applyDocumentEdit(document.id, DOC.replace("24 hours", "12 hours"), { actor: "a", expectedVersion: 1 });
    expect(() => applyDocumentEdit(document.id, DOC.replace("₹499", "₹599"), { actor: "b", expectedVersion: 1 })).toThrow(VersionConflictError);
  });

  it("rolls back the whole transaction when any step fails", () => {
    const { document } = setup();
    const db = getDb();
    const before = db.get<{ c: number }>("SELECT COUNT(*) c FROM document_versions")!.c;
    expect(() =>
      db.tx(() => {
        applyDocumentEdit(document.id, DOC.replace("₹499", "₹999"), { actor: "t" });
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(db.get<{ c: number }>("SELECT COUNT(*) c FROM document_versions")!.c).toBe(before);
    expect(db.get<{ content: string }>("SELECT content FROM documents WHERE id = ?", document.id)!.content).toBe(DOC);
  });
});
