// LOAD MAIL FEE OBSERVATIONS (#505) into permit_fee_history as `mail_observation:` rows.
//
//   npx tsx scripts/load-mail-fee-observations.ts --db <path> --file <observations.json>            (dry run)
//   npx tsx scripts/load-mail-fee-observations.ts --db <path> --file <observations.json> --apply    (writes)
//
// The file is a JSON array (or {"observations": [...]}) of objects with ONLY these fields:
//   {"state":"XX","ahj":"City of Example","amountUsd":168,"times":31,"years":["2025","2026"],"permitType":"unknown"}
// (permitType optional, default "unknown"; "kind":"paid" optional). Any other field is REFUSED, so
// a record number, a homeowner or an address cannot be loaded into shared knowledge by accident.
//
// Same shape as delete-knowledge-rows.ts: --db is REQUIRED (never a default database); the dry run
// opens the file READ-ONLY at the SQLite level (never through openDatabase(), which migrates — a
// write); --apply first takes a `.backup` copy next to the database and then writes inside ONE
// transaction. ATOMIC: with any refused entry, --apply writes nothing at all.
//
// Idempotent: one row per state + agency + amount (recordMailFeeObservation), so a re-run updates
// counts and years instead of adding rows.
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { AppDb } from "../backend/src/db";
import { recordMailFeeObservation, type MailFeeObservationWrite } from "../backend/src/mailFeeObservations";
import { backupBeside } from "./delete-knowledge-rows";

export function readObservationFile(file: string): unknown[] {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === "object" && Array.isArray((parsed as { observations?: unknown }).observations)) {
    return (parsed as { observations: unknown[] }).observations;
  }
  throw new Error("the file must be a JSON array of observations, or {\"observations\": [...]}");
}

export function planMailFeeObservations(db: AppDb, entries: unknown[]): MailFeeObservationWrite[] {
  return entries.map((e) => recordMailFeeObservation(db, e, { dryRun: true }));
}

export function applyMailFeeObservations(db: AppDb, entries: unknown[]): MailFeeObservationWrite[] {
  const plan = planMailFeeObservations(db, entries);
  const refused = plan.filter((p) => p.action === "refused");
  if (refused.length) throw new Error(`refusing to apply: ${refused.length} entr${refused.length === 1 ? "y" : "ies"} refused — nothing written`);
  let done: MailFeeObservationWrite[] = [];
  db.transaction(() => { done = entries.map((e) => recordMailFeeObservation(db, e)); });
  return done;
}

const describe = (p: MailFeeObservationWrite, i: number): string => p.action === "refused"
  ? `  REFUSE    #${i + 1}  — ${p.reason}`
  : `  ${p.action.padEnd(9)} ${p.state} ${p.ahj}: $${p.payload.amountUsd.toFixed(2)} x${p.payload.times} (${p.payload.years.join(", ")}; ${p.payload.permitType})`;

const invokedDirectly = ((): boolean => {
  try {
    return !!process.argv[1] && path.resolve(process.argv[1]).toLowerCase().endsWith(path.join("scripts", "load-mail-fee-observations.ts").toLowerCase());
  } catch { return false; }
})();

if (invokedDirectly) {
  const argv = process.argv.slice(2);
  const apply = argv.includes("--apply");
  const arg = (name: string): string => { const i = argv.indexOf(name); return i >= 0 ? String(argv[i + 1] ?? "") : ""; };
  const dbPath = arg("--db");
  const file = arg("--file");
  if (!dbPath || !file) {
    console.error("Usage: npx tsx scripts/load-mail-fee-observations.ts --db <path> --file <observations.json> [--apply]\n  --db is required so this is never pointed at a database by default.");
    process.exit(2);
  }
  const run = async (): Promise<number> => {
    const entries = readObservationFile(file);
    const probe = new Database(dbPath, { readonly: true, fileMustExist: true });
    const plan = planMailFeeObservations(new AppDb(probe), entries);
    probe.close();
    console.log(`\nMail fee observations — ${apply ? "APPLY" : "DRY RUN (read-only; nothing written)"} — ${plan.length} entr${plan.length === 1 ? "y" : "ies"}\n`);
    plan.forEach((p, i) => console.log(describe(p, i)));
    const count = (a: string): number => plan.filter((p) => p.action === a).length;
    console.log(`\n  ${count("insert")} insert, ${count("update")} update, ${count("unchanged")} unchanged, ${count("refused")} refused.`);
    if (!apply) { console.log("\n  Dry run. Re-run with --apply to write (a .backup copy is taken first).\n"); return 0; }
    if (count("refused")) { console.error("\n  Refused entries present — nothing written. Fix or drop them.\n"); return 2; }
    const backup = await backupBeside(dbPath);
    console.log(`\n  Backup: ${path.basename(backup)}`);
    const rw = new Database(dbPath, { fileMustExist: true });
    rw.pragma("busy_timeout = 5000");
    try {
      const done = applyMailFeeObservations(new AppDb(rw), entries);
      console.log(`  Written: ${done.filter((d) => d.action === "insert").length} inserted, ${done.filter((d) => d.action === "update").length} updated.\n`);
    } finally { rw.close(); }
    return 0;
  };
  run().then((code) => process.exit(code), (err) => { console.error(err instanceof Error ? err.message : String(err)); process.exit(1); });
}
