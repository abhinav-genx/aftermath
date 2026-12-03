import { getDb } from "@/lib/db";
import { getSteps } from "@/lib/agent/events";
import { workspace } from "@/lib/api";
import { currentUser } from "@/lib/auth/session";
import { requestContext } from "@/lib/auth/context";

type Ctx = { params: Promise<{ id: string }> };

const TERMINAL = new Set(["awaiting_approval", "completed", "failed", "paused_budget", "committed", "partially_committed", "rolled_back"]);

/** Server-Sent Events: streams persisted agent steps as they are written by the orchestrator. */
export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  const user = await currentUser();
  if (!user) return new Response("Authentication required", { status: 401 });
  const ws = requestContext.run({ user }, () => workspace());
  const db = getDb();
  if (!db.get("SELECT id FROM agent_runs WHERE id = ? AND workspace_id = ?", id, ws)) return new Response("not found", { status: 404 });
  const enc = new TextEncoder();
  let closed = false;
  const stream = new ReadableStream({
    async start(controller) {
      let last = 0;
      let lastStatus = "";
      let idleAfterTerminal = 0;
      const send = (event: string, data: unknown) => controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      req.signal.addEventListener("abort", () => {
        closed = true;
      });
      const deadline = Date.now() + 10 * 60_000;
      while (!closed && Date.now() < deadline) {
        for (const s of getSteps(id, last)) {
          send("step", s);
          last = s.seq;
        }
        const run = db.get<{ status: string; phase: string }>("SELECT status, phase FROM agent_runs WHERE id = ?", id);
        if (run && run.status !== lastStatus) {
          send("status", run);
          lastStatus = run.status;
        }
        if (run && TERMINAL.has(run.status)) {
          if (++idleAfterTerminal > 3) break; // flush trailing steps, then close
        }
        await new Promise((r) => setTimeout(r, 350));
      }
      send("end", { status: lastStatus });
      controller.close();
    },
    cancel() {
      closed = true;
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" },
  });
}
