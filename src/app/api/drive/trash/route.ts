import { handle, workspace } from "@/lib/api";
import { emptyTrash } from "@/lib/drive/drive";

/** Empty trash (permanent). */
export async function DELETE() {
  return handle((user) => emptyTrash(workspace(), user.email));
}
