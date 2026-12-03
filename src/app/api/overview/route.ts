import { handle, workspace } from "@/lib/api";
import { getOverview } from "@/lib/benchmark/analytics";

export async function GET() {
  return handle(() => getOverview(workspace()));
}
