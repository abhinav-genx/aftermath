import { z } from "zod";
import { body, handle, IdSchema } from "@/lib/api";
import { listNotifications, markRead } from "@/lib/notify/notify";

export async function GET(req: Request) {
  return handle((user) => listNotifications(user.id, { unreadOnly: new URL(req.url).searchParams.get("unread") === "1", limit: 60 }));
}

const Body = z.object({ ids: z.union([z.array(IdSchema).max(200), z.literal("all")]), read: z.boolean().default(true) });

/** Mark notifications as read (or unread). Reading is always an explicit action. */
export async function POST(req: Request) {
  return handle(async (user) => {
    const b = await body(req, Body);
    return { changed: markRead(user.id, b.ids, b.read) };
  });
}
