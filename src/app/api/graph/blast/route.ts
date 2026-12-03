import { handle, HttpError, IdSchema, workspace } from "@/lib/api";
import { loadGraph } from "@/lib/graph/store";
import { blastRadius } from "@/lib/graph/traversal";

/** Interactive "what if this node changed?" — pure graph traversal, no model calls. */
export async function GET(req: Request) {
  return handle(() => {
    const ws = workspace();
    const nodeId = IdSchema.parse(new URL(req.url).searchParams.get("nodeId"));
    const g = loadGraph(ws);
    if (!g.nodes.has(nodeId)) throw new HttpError(404, "node not found");
    const t0 = performance.now();
    const r = blastRadius(g, [nodeId]);
    return { ...r, traversalMs: performance.now() - t0 };
  });
}
