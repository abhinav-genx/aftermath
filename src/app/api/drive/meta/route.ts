import { handle, workspace } from "@/lib/api";
import { allFolders, storage } from "@/lib/drive/drive";
import { getDb } from "@/lib/db";

/** Storage usage, folder tree (for "Move to")  */
export async function GET() {
  return handle(() => {
    const ws = workspace();
    return {
      storage: storage(ws),
      folders: allFolders(ws),
      workspace: getDb().get("SELECT id, name FROM workspaces WHERE id = ?", ws),
    };
  });
}
