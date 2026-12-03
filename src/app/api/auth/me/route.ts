import { handle } from "@/lib/api";

export async function GET() {
  return handle((user) => ({ user }));
}
