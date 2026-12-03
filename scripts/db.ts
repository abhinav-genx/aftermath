/**
 * Database utility.
 *   npm run db:init  → create/migrate the SQLite database (data/aftermath.db)
 *   npm run db:seed  → (re)seed the NovaPay demonstration workspace
 * The dev server also seeds NovaPay automatically on first use.
 */
import { getDb } from "../src/lib/db";
import { getConfig } from "../src/lib/config";
import { seedNovaPay } from "../src/lib/demo/seed";

const cmd = process.argv[2] ?? "init";
const db = getDb(); // opening the DB applies migrations
const version = (db.get("PRAGMA user_version") as { user_version: number }).user_version;
console.log(`[aftermath] database ${getConfig().dbPath} at schema v${version}`);
if (cmd === "seed") {
  const r = seedNovaPay("default");
  console.log(`[aftermath] seeded NovaPay: ${r.documents} documents, ${r.facts} fixture facts`);
}
db.close();
