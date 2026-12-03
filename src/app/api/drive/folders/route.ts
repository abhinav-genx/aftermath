import { z } from "zod";
import { body, handle, IdSchema, workspace } from "@/lib/api";
import { createFolder } from "@/lib/drive/drive";

const Body = z.object({ name: z.string().trim().min(1).max(120), parentId: IdSchema.nullish() });

export async function POST(req: Request) {
  return handle(async (user) => {
    const b = await body(req, Body);
    return { folder: createFolder(workspace(), b.name, b.parentId ?? null, user.email) };
  });
}
