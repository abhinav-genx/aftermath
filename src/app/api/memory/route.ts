import { handle, workspace } from "@/lib/api";
import { memoryOverview } from "@/lib/memory/memory";
import { cacheStats } from "@/lib/cache/cache";

export async function GET() {
  return handle(() => {
    const ws = workspace();
    return { ...memoryOverview(ws), cache: cacheStats(ws) };
  });
}
