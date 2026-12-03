import { handle, workspace } from "@/lib/api";
import { getAnalytics } from "@/lib/benchmark/analytics";

export async function GET() {
  return handle(() => getAnalytics(workspace()));
}
