// SCRUB FREE TEXT OUT OF THE SHARED CORRECTION ROLLUP (#631).
//
//   npx tsx scripts/scrub-shared-correction-rollup.ts --db <path-to-sqlite>            (dry run)
//   npx tsx scripts/scrub-shared-correction-rollup.ts --db <path-to-sqlite> --apply    (writes)
//
// permit_utility_knowledge.common_corrections_json is read by EVERY tenant. It may carry only the
// bucket, root cause, required action, count and last-seen date (CLAUDE.md). A read-only check of
// a production copy (2026-12-05) found rows still holding a raw `sample` key, and a root cause typed
// on the dashboard holding a street address and a permit record number. The writers now scrub
// (knowledgeBase.sharedCorrectionText); this cleans the rows written before that.
//
// For each row: the entries as a shared row may carry them (no `sample`, text scrubbed with every
// job's homeowner name and address as known values), and entries the scrub made equal are counted
// together, so correction_count is unchanged. Nothing else is touched: no note, URL, confidence,
// verification or updated_at.
//
// Opens the database directly (NOT openDatabase(), which runs migrations and seeders: a write on a
// dry run). The dry run opens it READ-ONLY. Prints counts and 8-char row ids only, never text.
import Database from "better-sqlite3";
import { scrubSharedCorrectionRollup } from "../backend/src/knowledgeBase";

const argv = process.argv.slice(2);
const apply = argv.includes("--apply");
const dbIdx = argv.indexOf("--db");
const dbPath = dbIdx >= 0 ? argv[dbIdx + 1] : "";
if (!dbPath) {
  console.error("Usage: npx tsx scripts/scrub-shared-correction-rollup.ts --db <path> [--apply]\n  --db is required so this is never pointed at a database by default.");
  process.exit(2);
}
const db = new Database(dbPath, { readonly: !apply, fileMustExist: true });

const names: string[] = [];
const addresses: string[] = [];
for (const row of db.prepare("SELECT homeowner_name, project_address FROM projects").all() as Array<Record<string, unknown>>) {
  if (String(row.homeowner_name ?? "").trim()) names.push(String(row.homeowner_name));
  if (String(row.project_address ?? "").trim()) addresses.push(String(row.project_address));
}

const counts = { rowsScanned: 0, rowsChanged: 0, entriesBefore: 0, entriesAfter: 0, entriesWithSample: 0, entriesScrubbed: 0, entriesMerged: 0 };
const updates: Array<{ id: string; json: string; total: number }> = [];
for (const row of db.prepare("SELECT id, common_corrections_json, correction_count FROM permit_utility_knowledge WHERE common_corrections_json != '[]'").all() as Array<Record<string, unknown>>) {
  counts.rowsScanned += 1;
  let raw: unknown = [];
  try { raw = JSON.parse(String(row.common_corrections_json || "[]")); } catch { continue; }
  const before = Array.isArray(raw) ? raw.length : 0;
  const result = scrubSharedCorrectionRollup(raw, { names, addresses });
  counts.entriesBefore += before;
  counts.entriesAfter += result.items.length;
  counts.entriesWithSample += result.samples;
  counts.entriesScrubbed += result.scrubbed;
  counts.entriesMerged += result.merged;
  const json = JSON.stringify(result.items);
  if (json === String(row.common_corrections_json)) continue;
  counts.rowsChanged += 1;
  updates.push({ id: String(row.id), json, total: result.items.reduce((sum, item) => sum + item.count, 0) });
}

console.log(`\nShared correction rollup scrub (#631): ${apply ? "APPLY" : "DRY RUN (read-only; nothing written)"}\n`);
for (const [k, v] of Object.entries(counts)) console.log(`  ${k.padEnd(18)} ${v}`);
if (updates.length) console.log(`\n  rows to change: ${updates.map((u) => u.id.slice(0, 8)).join(", ")}`);

if (apply && updates.length) {
  const write = db.prepare("UPDATE permit_utility_knowledge SET common_corrections_json = ?, correction_count = ? WHERE id = ?");
  db.transaction(() => { for (const u of updates) write.run(u.json, u.total, u.id); })();
  console.log(`\n  wrote ${updates.length} row(s).`);
} else if (!apply && updates.length) {
  console.log("\n  Run again with --apply to write these changes.");
}
db.close();
