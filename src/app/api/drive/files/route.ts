import { z } from "zod";
import { body, handle, IdSchema, workspace } from "@/lib/api";
import { allFiles, assertQuota } from "@/lib/drive/drive";
import { createDocument } from "@/lib/ingest/documents";
import { audit } from "@/lib/db";

const Body = z.object({ title: z.string().trim().min(1).max(160), folderId: IdSchema.nullish() });

/** Create a new blank document (like "New → Document"). */
export async function POST(req: Request) {
  return handle(async (user) => {
    const b = await body(req, Body);
    const ws = workspace();
    const content = `# ${b.title}\n\n`;
    assertQuota(ws, content.length);
    const { document } = createDocument({ workspaceId: ws, title: b.title, content, folderId: b.folderId ?? null, fileName: `${b.title}.md`, fileFormat: "md", ownerId: user.id, origin: "user" });
    audit(ws, user.email, "drive.file.create", "document", document.id);
    return { id: document.id };
  });
}

/** All live files (for pickers). */
export async function GET() {
  return handle(() => ({ files: allFiles(workspace()) }));
}
