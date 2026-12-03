import { describe, it, expect, beforeEach } from "vitest";
import { freshDb, scriptedLLM } from "./helpers";
import { getDb } from "@/lib/db";
import { AuthError, MemberSchema, SignupSchema, authenticate, changePassword, createMember, createUser, listMembers, removeMember, setMemberRole } from "@/lib/auth/auth";
import { createDocument } from "@/lib/ingest/documents";
import { listDrive } from "@/lib/drive/drive";
import { listNotifications, markRead, tagUser } from "@/lib/notify/notify";
import { applyDocumentEdit } from "@/lib/changes/detect";
import { afterUserEdit } from "@/lib/drive/afterEdit";
import { addNovaPaySample } from "@/lib/demo/seed";
import { createArtifact, generateArtifact } from "@/lib/artifacts/generate";
import { startRun } from "@/lib/agent/orchestrator";
import { commitRun, decidePatches, listPatches } from "@/lib/agent/commit";
import { DEFAULT_BUDGET } from "@/lib/agent/governor";
import { setLLMForTesting } from "@/lib/gemini/provider";

async function team() {
  const admin = await createUser(SignupSchema.parse({ name: "Asha Admin", email: "asha@example.com", password: "s3cretpass" }));
  const marketer = await createMember(admin, MemberSchema.parse({ name: "Mo Marketing", email: "mo@example.com", password: "temp1234x" }));
  return { admin, marketer };
}

describe("teams", () => {
  beforeEach(() => {
    freshDb();
    setLLMForTesting(null);
  });

  it("admins add members to the same workspace; members must change their temporary password", async () => {
    const { admin, marketer } = await team();
    expect(admin.role).toBe("admin");
    expect(marketer.role).toBe("member");
    expect(marketer.workspaceId).toBe(admin.workspaceId);
    expect(marketer.mustChangePassword).toBe(true);
    // shared files
    createDocument({ workspaceId: admin.workspaceId, title: "Plan", content: "# Plan\n\nx\n", origin: "user", ownerId: admin.id });
    expect(listDrive(marketer.workspaceId, {}).files).toHaveLength(1);
    await changePassword(marketer, { current: "temp1234x", next: "brandnew99" });
    const after = await authenticate({ email: "mo@example.com", password: "brandnew99" }, "ip");
    expect(after.mustChangePassword).toBe(false);
  });

  it("only admins manage users, and a workspace always keeps an admin", async () => {
    const { admin, marketer } = await team();
    await expect(createMember(marketer, MemberSchema.parse({ name: "X", email: "x@example.com", password: "abcdefg1" }))).rejects.toThrow(AuthError);
    expect(() => removeMember(marketer, admin.id)).toThrow(/Only workspace admins/);
    expect(() => removeMember(admin, admin.id)).toThrow(/yourself/);
    expect(() => setMemberRole(admin, admin.id, "member")).toThrow(/at least one admin/);
    removeMember(admin, marketer.id);
    expect(listMembers(admin.workspaceId).map((m) => m.email)).toEqual(["asha@example.com"]);
    // a user from another workspace cannot be managed
    const other = await createUser(SignupSchema.parse({ name: "Olu", email: "olu@example.com", password: "s3cretpass" }));
    expect(() => removeMember(admin, other.id)).toThrow(/not found/);
  });
});

describe("tags and notifications", () => {
  beforeEach(() => {
    freshDb();
    setLLMForTesting(null);
  });

  it("notifies tagged people when they are tagged and when the file changes; read is manual", async () => {
    const { admin, marketer } = await team();
    const doc = createDocument({ workspaceId: admin.workspaceId, title: "Price list", content: "# Price list\n\nPro costs ₹499/month.\n", origin: "user" }).document;
    tagUser(admin.workspaceId, doc.id, marketer.id, admin);
    let n = listNotifications(marketer.id);
    expect(n.unread).toBe(1);
    expect(n.notifications[0].type).toBe("tagged");

    const r = applyDocumentEdit(doc.id, "# Price list\n\nPro costs ₹699/month.\n", { actor: admin.email });
    afterUserEdit(admin.workspaceId, doc.id, r, admin, "new_version", DEFAULT_BUDGET);
    n = listNotifications(marketer.id);
    expect(n.unread).toBe(2);
    expect(n.notifications[0].title).toMatch(/uploaded a new version of Price list/);
    expect(n.notifications[0].body).toContain("₹499 → ₹699");
    // the person who made the change is not notified about their own change
    expect(listNotifications(admin.id).unread).toBe(0);

    markRead(marketer.id, [n.notifications[0].id as string]);
    expect(listNotifications(marketer.id).unread).toBe(1);
    markRead(marketer.id, "all");
    expect(listNotifications(marketer.id).unread).toBe(0);
  });

  it("tells people tagged on an AI artifact that it was updated, and why", async () => {
    const { admin, marketer } = await team();
    const ws = admin.workspaceId;
    addNovaPaySample(ws, admin.id);
    const ids = (s: string) => getDb().get<{ id: string }>("SELECT id FROM documents WHERE workspace_id = ? AND slug = ?", ws, s)!.id;
    const llm = scriptedLLM({
      generate: (prompt) => {
        const price = /- (\S+) \| [^|]+\| Pro monthly price =/.exec(prompt)![1];
        return { title: "One-pager", blocks: [{ markdown: `NovaPay Pro costs {{f:${price}}} per account.`, sources: [price] }] };
      },
      tool: () => ({ text: "no decision" }),
    });
    const art = createArtifact({ workspaceId: ws, title: "One-pager", instructions: "one pager", sourceDocumentIds: [ids("pricing-policy")], folderId: null, tier: "flash", policy: "review", createdBy: admin.email });
    await generateArtifact(art, llm);
    const reportId = getDb().get<{ document_id: string }>("SELECT document_id FROM artifacts WHERE id = ?", art)!.document_id;
    tagUser(ws, reportId, marketer.id, admin);
    markRead(marketer.id, "all");

    const pricing = getDb().get<{ content: string }>("SELECT content FROM documents WHERE id = ?", ids("pricing-policy"))!.content;
    const r = applyDocumentEdit(ids("pricing-policy"), pricing.replace("₹499/month", "₹699/month"), { actor: admin.email });
    const { autoRun } = afterUserEdit(ws, ids("pricing-policy"), r, admin, "edited", DEFAULT_BUDGET);
    expect(autoRun).not.toBeNull();
    await startRun(autoRun!.runId, llm); // joins the run afterUserEdit already started
    let n = listNotifications(marketer.id);
    expect(n.notifications[0].type).toBe("update_proposed");
    expect(n.notifications[0].body).toContain("₹499 → ₹699");

    decidePatches(autoRun!.runId, { patchIds: listPatches(autoRun!.runId).filter((p) => p.document_id === reportId).map((p) => p.id), decision: "approve" });
    commitRun(autoRun!.runId, admin.email);
    n = listNotifications(marketer.id);
    expect(n.notifications[0].type).toBe("updated");
    expect(n.notifications[0].title).toBe("One-pager.md was updated");
    expect(n.notifications[0].body).toMatch(/Because Pricing Policy changed \(₹499 → ₹699\)/);
  });
});
