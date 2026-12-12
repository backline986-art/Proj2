// AN EMAIL'S APPLICATION AND PERMIT NUMBERS ARE NUMBERS, NEVER PIECES OF WORDS (#480).
//
// Two patterns took "the next run of four or more letters" after "application" or "permit", so
// "Thank you for your permit application. Application reviewed by our technician." stored the
// permit number "application" and the application number "reviewed". 112 of 140 status rows in a
// replay carried such a word piece. Now a number sits directly after its own label, holds a digit and
// is 5 or more characters; an invoice, receipt, inspection, request or licence number, a phone number
// and a date are never one; when nothing qualifies, nothing is stored.
//
// Made-up senders, numbers and places only. The rule alone (labelledTrackingNumber), then the real
// email tracker (runEmailTracker) to the stored status row.
//
//   npx tsx backend/test/emailTrackingNumbers.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tracking-numbers-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTO_STAGE_STEPS = "0";
for (const k of ["BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH", "CLIENT_NOTIFICATIONS"]) process.env[k] = "off";
for (const k of ["SMTP_HOST", "SMTP_FROM", "ANTHROPIC_API_KEY", "STAFF_ALERT_TO", "STAFF_ALERT_WEBHOOK_URL"]) delete process.env[k];

const { openDatabase } = await import("../src/db");
const R = await import("../src/repository");
const { createClient } = await import("../src/clients");
const { labelledTrackingNumber } = await import("../src/emailMatch");

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const FROM = "Permit Center <notices@sampleville.gov>";
const db = await openDatabase();
const clientId = createClient(db, { companyName: "Probe Solar", businessEmail: "ops@probe.test", updatesInbox: "ops@probe.test" } as never).id;
const street = "4521 Probe Rd";
const pid = R.createProject(db, {
  owner: "Number Probe", state: "AZ", dcKw: "8.4", acKw: "7.7", permitPath: "prescriptive",
  street, city: "Sampleville", zip: "85000", ahj: "City of Sampleville", utility: "Example Power",
} as never).project.id;
db.run("UPDATE projects SET client_id = ?, status = 'submitted' WHERE id = ?", [clientId, pid]);
R.createPermitCheckTarget(db, pid, { targetType: "permit", permitType: "combo", jurisdiction: "City of Sampleville", portalName: "City portal", portalUrl: "", applicationNumber: "" } as never);
let seq = 0;
const deliver = async (subject: string, body: string) => {
  const file = path.join(tmp, `m${++seq}.mbox`);
  fs.writeFileSync(file, `From x@x Mon Jan 1 00:00:00 2026\nFrom: ${FROM}\nSubject: ${subject}\nDate: Mon, ${seq} Jun 2026 10:00:00 -0700\n\n${body}\nService address: ${street}, Sampleville, AZ 85000\n`);
  const label = path.basename(file);
  const source = R.configureEmailTrackingSource(db, { filePath: file, label }).sources.find((s) => s.label === label)!;
  const run = await R.runEmailTracker(db, { sourceId: source.id });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(run.projectMatches, 1, `not placed: ${JSON.stringify(run)}`);
  return db.query<{ application_number: string; permit_number: string }>("SELECT application_number, permit_number FROM permit_status_checks WHERE project_id = ? ORDER BY rowid DESC LIMIT 1", [pid])[0];
};

// ── The rule ─────────────────────────────────────────────────────────────────────────────────
for (const [text, kind, want] of [
  ["Permit #B24-001234 was issued.", "permit", "B24-001234"],
  ["Application ID: 2025-000789 is in review.", "application", "2025-000789"],
  ["Record SOL-25-0007 was updated.", "application", "SOL-25-0007"],
  ["Permit number: BP2024-00123", "permit", "BP2024-00123"],
] as const) {
  await check(`MUST-PASS "${text}" gives ${want}`, () => assert.equal(labelledTrackingNumber(text, kind), want));
}
const EXAMPLE = "Thank you for your permit application. Application reviewed by our technician.";
for (const [text, kind] of [
  [EXAMPLE, "permit"],
  [EXAMPLE, "application"],
  ["Invoice 778899 for your permit is attached.", "permit"],
  ["Permit invoice 778899 is attached.", "permit"],
  ["Please call 555-0100 about your permit.", "permit"],
  ["Permit 541-555-0100", "permit"],
  ["Your permit approved today.", "permit"],
  ["Application received 2026-12-03.", "application"],
  ["Inspection permit #B24-001234 passed.", "permit"],
  ["Request application 123456 was opened.", "application"],
  ["Application 1234", "application"],
] as const) {
  await check(`MUST-EXCLUDE "${text}" gives no ${kind} number`, () => assert.equal(labelledTrackingNumber(text, kind), ""));
}

// ── End to end: what the status row stores ───────────────────────────────────────────────────
await check("MUST-EXCLUDE the example email stores no word as a number on the status row", async () => {
  const row = await deliver("Your permit application", EXAMPLE);
  assert.deepEqual([row.application_number, row.permit_number], ["", ""]);
});
await check("MUST-PASS a labelled permit number is stored as written", async () => {
  const row = await deliver("Permit issued", "Permit #B24-004521 was issued. Invoice 778899 is paid.");
  assert.deepEqual([row.application_number, row.permit_number], ["", "B24-004521"]);
});

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
