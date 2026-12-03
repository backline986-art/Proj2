// RE-FILE PAID-FEE RECEIPTS UNDER THEIR PROJECT'S STATE (#524).
//
//   npx tsx scripts/fix-receipt-states.ts --db <path>            (dry run: read-only, writes nothing)
//   npx tsx scripts/fix-receipt-states.ts --db <path> --apply    (corrects the state column)
//
// Until #524 every paid-fee receipt was written to permit_fee_history with the state 'OR', whatever
// state the job was in, so a receipt from any other state never matched its own jurisdiction. This
// lists every receipt row whose project's state (normalised, usStateCode) differs from the row's and,
// with --apply, sets the row's state to the project's. Nothing else on the row changes. Rows with no
// project, or whose project's state is unknown, are counted and left alone: there is nothing to take
// a state from.
//
// DRY RUN BY DEFAULT, and the dry run opens the database READ-ONLY. --apply opens it through
// openDatabase(), which runs pending migrations first. --db is required, with no default.
// PRIVACY: prints row and project id prefixes and the two state codes only.
import Database from "better-sqlite3";

const argv = process.argv.slice(2);
const apply = argv.includes("--apply");
const dbAt = argv.indexOf("--db");
const dbPath = dbAt >= 0 ? argv[dbAt + 1] ?? "" : "";
if (!dbPath) {
  console.error("usage: npx tsx scripts/fix-receipt-states.ts --db <path> [--apply]");
  process.exit(2);
}
process.env.AUTOPILOT_DB_PATH = dbPath;

const { AppDb, openDatabase } = await import("../backend/src/db");
const { receiptStateCorrections, applyReceiptStateCorrections } = await import("../backend/src/feeReceipts");

const db = apply ? await openDatabase() : new AppDb(new Database(dbPath, { readonly: true, fileMustExist: true }));
const report = receiptStateCorrections(db);
console.log(`\nPaid-fee receipts filed under the wrong state${apply ? "" : "   (dry run: read-only, nothing written)"}\n`);
for (const f of report.fixes) console.log(`  ${f.id.slice(0, 20)}  project ${f.projectId.slice(0, 8)}  ${f.from || "(blank)"} -> ${f.to}`);
console.log(`\nreceipt rows ${report.receiptRows}: ${report.fixes.length} to correct, ${report.withoutProject} without a project (left), ${report.projectStateUnknown} whose project's state is unknown (left)`);
if (apply) console.log(`corrected ${applyReceiptStateCorrections(db)} row(s)`);
else if (report.fixes.length) console.log("run again with --apply to correct them");
db.close();
