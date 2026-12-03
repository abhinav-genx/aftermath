import { describe, it, expect, beforeEach } from "vitest";
import { freshDb } from "./helpers";
import { getDb } from "@/lib/db";
import { SignupSchema, createUser } from "@/lib/auth/auth";
import { createDocument } from "@/lib/ingest/documents";
import { assertQuota, createFolder, emptyTrash, listDrive, storage, updateFile, updateFolder, DriveError, QUOTA_BYTES } from "@/lib/drive/drive";
import { addNovaPaySample, removeNovaPaySample, sampleLoaded } from "@/lib/demo/seed";
import { loadGraph } from "@/lib/graph/store";

async function user(name: string) {
  return createUser(SignupSchema.parse({ name, email: `${name.toLowerCase()}@example.com`, password: "s3cretpass" }));
}

function file(ws: string, title: string, folderId: string | null = null) {
  return createDocument({ workspaceId: ws, title, content: `# ${title}\n\nPrice is ₹100.\n`, folderId, fileName: `${title}.md`, origin: "user" }).document.id;
}

describe("per-user drives", () => {
  beforeEach(() => freshDb());

  it("gives every new account its own empty drive, isolated from others", async () => {
    const a = await user("Alice");
    const b = await user("Bob");
    expect(a.workspaceId).toBeTruthy();
    expect(a.workspaceId).not.toBe(b.workspaceId);
    const empty = listDrive(a.workspaceId, {});
    expect(empty.files).toHaveLength(0);
    expect(empty.folders).toHaveLength(0);
    file(a.workspaceId, "Alice notes");
    expect(listDrive(a.workspaceId, {}).files.map((f) => f.title)).toEqual(["Alice notes"]);
    expect(listDrive(b.workspaceId, {}).files).toHaveLength(0);
    expect(listDrive(b.workspaceId, { view: "search", q: "Alice" }).files).toHaveLength(0);
  });

  it("organises files in folders, with recursive trash, restore and permanent delete", async () => {
    const { workspaceId: ws } = await user("Carol");
    const parent = createFolder(ws, "Finance", null, "t");
    const child = createFolder(ws, "2027", parent.id, "t");
    const doc = file(ws, "Budget", child.id);
    expect(listDrive(ws, { folderId: child.id }).files).toHaveLength(1);
    expect(listDrive(ws, { folderId: child.id }).breadcrumb.map((b) => b.name)).toEqual(["Finance", "2027"]);

    // a folder can't move into its own descendant
    expect(() => updateFolder(ws, parent.id, { parentId: child.id }, "t")).toThrow(DriveError);

    updateFolder(ws, parent.id, { trashed: true }, "t");
    expect(listDrive(ws, {}).folders).toHaveLength(0);
    const trash = listDrive(ws, { view: "trash" });
    expect(trash.folders.map((f) => f.name)).toEqual(["Finance"]); // only the top-level item
    expect(trash.files).toHaveLength(0);
    // trashed files are excluded from the knowledge graph
    expect(loadGraph(ws).nodes.has(doc)).toBe(false);

    updateFolder(ws, parent.id, { trashed: false }, "t");
    expect(listDrive(ws, { folderId: child.id }).files).toHaveLength(1);
    expect(loadGraph(ws).nodes.has(doc)).toBe(true);

    updateFile(ws, doc, { trashed: true }, "t");
    expect(emptyTrash(ws, "t").files).toBe(1);
    expect(getDb().get("SELECT id FROM documents WHERE id = ?", doc)).toBeUndefined();
  });

  it("supports rename (keeping the extension), star and move", async () => {
    const { workspaceId: ws } = await user("Dan");
    const f = createFolder(ws, "Docs", null, "t");
    const doc = file(ws, "Plan");
    updateFile(ws, doc, { name: "Roadmap.md", starred: true, folderId: f.id }, "t");
    const row = getDb().get<{ title: string; file_name: string; starred: number; folder_id: string }>("SELECT title, file_name, starred, folder_id FROM documents WHERE id = ?", doc)!;
    expect(row).toMatchObject({ title: "Roadmap", file_name: "Roadmap.md", starred: 1, folder_id: f.id });
    expect(listDrive(ws, { view: "starred" }).files).toHaveLength(1);
    expect(listDrive(ws, { view: "recent" }).files).toHaveLength(1);
  });

  it("enforces the storage quota", async () => {
    const { workspaceId: ws } = await user("Eve");
    file(ws, "Small");
    expect(storage(ws).used).toBeGreaterThan(0);
    expect(() => assertQuota(ws, QUOTA_BYTES)).toThrow(/Not enough storage/);
  });

  it("adds and removes the opt-in sample without touching the user's own files", async () => {
    const u = await user("Fay");
    const own = file(u.workspaceId, "My file");
    expect(sampleLoaded(u.workspaceId)).toBe(false);
    const r = addNovaPaySample(u.workspaceId, u.id);
    expect(r.documents).toBe(12);
    expect(sampleLoaded(u.workspaceId)).toBe(true);
    expect(listDrive(u.workspaceId, {}).folders.map((f) => f.name)).toEqual(["NovaPay sample"]);
    expect(addNovaPaySample(u.workspaceId, u.id).added).toBe(false); // idempotent
    removeNovaPaySample(u.workspaceId);
    expect(sampleLoaded(u.workspaceId)).toBe(false);
    expect(listDrive(u.workspaceId, {}).files.map((f) => f.id)).toEqual([own]);
  });
});
