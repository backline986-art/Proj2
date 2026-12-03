// A PAID RECEIPT IS FILED UNDER ITS PROJECT'S STATE (#524), never the constant 'OR'.
//
//   MUST PASS     — a WA project's receipt lands as WA and matches a WA jurisdiction (the surcharge
//                   evidence reader, receiptShowsSurcharge); the correction lists an old WA row filed
//                   as OR, the dry run writes nothing, --apply re-files it as WA.
//   MUST EXCLUDE  — an OR project's receipt is unchanged (OR, and it does not match a WA namesake);
//                   a WA receipt never matches an OR schedule of the same name; a receipt with no
//                   project is filed under no state (""), never OR; rows with no project are left.
//   KILL          — put 'OR' back in recordPaidFeeReceipt's INSERT and the WA checks fail.
//
// Synthetic jurisdictions and numbers only.
//   npx tsx backend/test/feeReceiptState.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "fee-receipt-state-"));
process.env.AUTOPILOT_DB_PATH = path.join(temp, "test.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.ANTHROPIC_API_KEY = "";
process.env.FEE_RESEARCH = "off";

const { openDatabase } = await import("../src/db");
const { recordPaidFeeReceipt, receiptStateCorrections, applyReceiptStateCorrections } = await import("../src/feeReceipts");
const { createProject } = await import("../src/repository");
const { receiptShowsSurcharge } = await import("../src/feeSchedules");
type Receipt = Parameters<typeof recordPaidFeeReceipt>[1];

let failures = 0;
const check = (label: string, fn: () => void) => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const db = await openDatabase();
const project = (state: string, street: string) => {
  const made = createProject(db, { owner: "Pat Example", street, city: "Sampleville", state, zip: "00000", ahj: "City of Sampleville", utility: "Test Power", dcKw: "6", acKw: "5" } as never) as { project?: { id: string }; id?: string };
  return String(made.project?.id ?? made.id);
};
const receipt = (jurisdiction: string, n: string): Receipt => ({
  jurisdiction, permitNumber: `SYN-${n}`, receiptNumber: `R-${n}`, discipline: "electrical",
  authorityAmountUsd: 112, processingFeeUsd: 0, totalPaidUsd: 112, paidAt: "2026-11-01",
  lines: [{ label: "Electrical permit", feeUsd: 100, paidUsd: 100 }, { label: "State surcharge", feeUsd: 12, paidUsd: 12 }],
});
const stateOf = (permitNumber: string) => String(db.get<{ state: string }>(
  "SELECT state FROM permit_fee_history WHERE source LIKE ?", [`receipt_component:%"permitNumber":"${permitNumber}"%`])?.state);

try {
  const wa = project("Washington", "1 Synthetic Way");
  const or = project("OR", "2 Synthetic Way");

  check("MUST PASS: a WA project's receipt lands as WA (the state spelled out on the project is normalised)", () => {
    assert.equal(recordPaidFeeReceipt(db, receipt("City of Sampleville", "WA1"), wa).recorded, true);
    assert.equal(stateOf("SYN-WA1"), "WA");
  });
  check("MUST PASS: it matches a WA jurisdiction's schedule", () => {
    assert.equal(receiptShowsSurcharge(db, { track: "permit", state: "WA", ahj: "City of Sampleville" }), true);
  });
  check("MUST EXCLUDE: an OR project's receipt is unchanged (OR)", () => {
    assert.equal(recordPaidFeeReceipt(db, receipt("City of Orville", "OR1"), or).recorded, true);
    assert.equal(stateOf("SYN-OR1"), "OR");
    assert.equal(receiptShowsSurcharge(db, { track: "permit", state: "OR", ahj: "City of Orville" }), true);
  });
  check("MUST EXCLUDE: a receipt never crosses states on a shared name (WA Sampleville is not OR Sampleville, nor OR Orville a WA one)", () => {
    assert.equal(receiptShowsSurcharge(db, { track: "permit", state: "OR", ahj: "City of Sampleville" }), false);
    assert.equal(receiptShowsSurcharge(db, { track: "permit", state: "WA", ahj: "City of Orville" }), false);
  });
  check("MUST EXCLUDE: a receipt with no project is filed under no state, never OR", () => {
    assert.equal(recordPaidFeeReceipt(db, receipt("City of Nowhere", "NP1")).recorded, true);
    assert.equal(stateOf("SYN-NP1"), "");
  });

  check("CORRECTION: an old WA row stamped OR is listed; the read writes nothing; apply re-files it as WA only", () => {
    const wa2 = project("WA", "3 Synthetic Way");
    recordPaidFeeReceipt(db, receipt("City of Sampleville", "WA2"), wa2);
    // The pre-#524 rows: everything was stamped OR, the project-less one included.
    db.run("UPDATE permit_fee_history SET state = 'OR' WHERE source LIKE ?", ['receipt_component:%"permitNumber":"SYN-WA2"%']);
    db.run("UPDATE permit_fee_history SET state = 'OR' WHERE source LIKE ?", ['receipt_component:%"permitNumber":"SYN-NP1"%']);
    const before = receiptStateCorrections(db);
    assert.deepEqual(before.fixes.map((f) => [f.projectId, f.from, f.to]), [[wa2, "OR", "WA"]]);
    assert.equal(before.withoutProject, 1);
    assert.equal(stateOf("SYN-WA2"), "OR", "reading wrote nothing");
    assert.equal(applyReceiptStateCorrections(db), 1);
    assert.equal(stateOf("SYN-WA2"), "WA");
    assert.equal(stateOf("SYN-OR1"), "OR", "the OR row is unchanged");
    assert.equal(stateOf("SYN-NP1"), "OR", "a row with no project is left as it was");
    assert.equal(receiptStateCorrections(db).fixes.length, 0, "a second pass finds nothing");
  });
} finally {
  db.close();
  fs.rmSync(temp, { recursive: true, force: true });
}

if (failures) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nfeeReceiptState: all checks passed.");
process.exit(0); // the receipt writer's lazy reconcile import would otherwise hold the process open
