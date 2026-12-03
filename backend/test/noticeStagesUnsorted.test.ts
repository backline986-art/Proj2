// NOTHING AN AGENCY SENDS IS DROPPED BEFORE A PERSON CAN SEE IT (#498, owner ruling 2026-12-03
// "98 yes"; the sorter half of #473). A replay of made-up notices found a third dropped as "not
// relevant": word lists matched one spelling only, there was no stage for closed / expired /
// withdrawn, payment due, action required or returned, a cover email was not read by its attachment's
// name, and a known agency's notice that no rule sorted was thrown away.
//
//   1. MUST-PASS: the nine dropped word forms, the closed / expiring stages, the applicant-action and
//      payment stages, a cover email read by its attachment name, #473's withdrawn example, and a
//      known sender's unsortable notice going to a person.
//   2. MUST-EXCLUDE: housekeeping mail (password reset, newsletter, survey) stays dropped and attaches
//      to nothing; "Electrical Final Scheduled" is not finaled; "will be cancelled if ..." is a
//      warning, not a cancellation; "Inspection cancelled" does not cancel the permit; "No Action
//      Required" is not an action; a password's "expires in 30 days" is not a permit's; a date is not
//      a record number.
//   3. NOTHING NEW READS POSITIVE: every reading the new rules add is a person's check.
//   4. A model's enrichment never drops what the rules kept.
//   5. End to end through the real runEmailTracker: an unsortable agency notice on a job lands as a
//      person's check on its permit target; nothing positive is written.
// All data is invented. Kill check: restore the old word lists and gate (git stash the src change)
// and the must-pass rows fail.
//   npx tsx backend/test/noticeStagesUnsorted.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "notice-stages-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTO_STAGE_STEPS = "0";
for (const k of ["BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH"]) process.env[k] = "off";
process.env.CLIENT_NOTIFICATIONS = "1"; // drafted, never sent: no SMTP is configured
for (const k of ["SMTP_HOST", "SMTP_FROM", "ANTHROPIC_API_KEY", "STAFF_ALERT_TO", "STAFF_ALERT_WEBHOOK_URL"]) delete process.env[k];

const { openDatabase } = await import("../src/db");
const R = await import("../src/repository");
const { createClient } = await import("../src/clients");
const kb = await import("../src/knowledgeBase");
const { classifyPermitStatusText, STOP_NOTICE_LABELS } = await import("../src/permitMonitor");

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const AGENCY = "Permit Desk <permits@testville.example.gov>";
const VENDOR = "Citizen Access <noreply@accela.com>";
const STRANGER = "Deals <news@example-shop.com>";

let n = 0;
/** One invented message, optionally with one attached file (a name only matters). */
const mboxOf = (from: string, subject: string, body: string, attachment?: string): string => {
  n += 1;
  const head = `From x@x Mon Jun 01 00:00:00 2026\nFrom: ${from}\nTo: ops@probe.test\nSubject: ${subject}\nDate: Mon, 1 Jun 2026 10:${String(n % 60).padStart(2, "0")}:00 -0700\nMessage-ID: <m${n}@example.test>\n`;
  if (!attachment) return `${head}Content-Type: text/plain\n\n${body}\n`;
  return `${head}MIME-Version: 1.0\nContent-Type: multipart/mixed; boundary="b1"\n\n--b1\nContent-Type: text/plain\n\n${body}\n--b1\nContent-Type: application/pdf; name="${attachment}"\nContent-Disposition: attachment; filename="${attachment}"\nContent-Transfer-Encoding: base64\n\nJVBERi0xLjQK\n--b1--\n`;
};
type Read = { bucket: string; stop: string; outcome: string; label: string };
const POSITIVE = new Set(["issued", "ready_for_issue", "reviewed_by_ahj", "nem_approved", "approved", "complete"]);
/** The live chain: classifyMboxMessages -> emailStatusText -> classifyPermitStatusText. */
const read = async (from: string, subject: string, body: string, attachment?: string): Promise<Read> => {
  const { messages } = await kb.classifyMboxMessages({ mboxText: mboxOf(from, subject, body, attachment), sourceLabel: "probe" });
  const m = messages[0];
  if (m.record.type === "spam_irrelevant") return { bucket: m.record.type, stop: "", outcome: "dropped", label: "" };
  const reading = classifyPermitStatusText(R.emailStatusText(m), m.record.workflow === "nem" ? "nem" : "permit");
  return { bucket: m.record.type, stop: m.record.statusLabel, outcome: reading.outcome, label: reading.statusLabel };
};

const CLOSED = STOP_NOTICE_LABELS.closed;
const EXPIRING = STOP_NOTICE_LABELS.expiring;
const allReads: Array<[string, Read]> = [];
const expectRead = async (label: string, from: string, subject: string, body: string, want: Partial<Read>, attachment?: string) =>
  check(label, async () => {
    const r = await read(from, subject, body, attachment);
    allReads.push([subject, r]);
    for (const [k, v] of Object.entries(want)) assert.equal((r as Record<string, string>)[k], v, `${subject} | ${body} -> ${JSON.stringify(r)}`);
  });

// ---------------------------------------------------------------------------------------------
// 1. MUST-PASS
// ---------------------------------------------------------------------------------------------
console.log("1. must-pass");
const LOGIN = "Please log in to the portal to view the details.";
// The nine word forms main dropped (#498), from an UNKNOWN sender: the words alone decide.
await expectRead("'Corrections Required' sorts as a correction", STRANGER, "Corrections Required - SOL-25-0007", LOGIN, { bucket: "permit_correction", outcome: "correction_flagged" });
await expectRead("'Revisions' sorts as a correction", STRANGER, "Revisions - SOL-25-0007", LOGIN, { bucket: "permit_correction", outcome: "correction_flagged" });
await expectRead("'Resubmittal' sorts as a correction", STRANGER, "Resubmittal - SOL-25-0007", LOGIN, { bucket: "permit_correction", outcome: "correction_flagged" });
await expectRead("'Deficiency' sorts as a correction", STRANGER, "Deficiency notice SOL-25-0007", LOGIN, { bucket: "permit_correction", outcome: "correction_flagged" });
await expectRead("'rejection' sorts as a correction", STRANGER, "Notice of rejection SOL-25-0007", LOGIN, { bucket: "permit_correction", outcome: "correction_flagged" });
await expectRead("'Invoices' sorts as a fee request", STRANGER, "Invoices for SOL-25-0007", LOGIN, { bucket: "fee_request" });
await expectRead("'Payment is required' sorts as a fee request", STRANGER, "SOL-25-0007: Payment is required", LOGIN, { bucket: "fee_request" });
// "issuance" with a permit word is the approval it always was; a bare one with only a record number
// goes to a person (never an approval guessed from one word).
await expectRead("'Permit issuance' sorts as an approval (as on main)", AGENCY, "Permit issuance notice SOL-25-0007", LOGIN, { bucket: "permit_approval" });
await expectRead("a bare 'issuance' naming a record goes to a person", STRANGER, "Notice of issuance SOL-25-0007", LOGIN, { bucket: "agency_notice_unsorted", outcome: "needs_human_review" });
await expectRead("glued 'HoldForReview' is read apart and goes to a person", STRANGER, "SOL-25-0007 HoldForReview", LOGIN, { bucket: "agency_notice_unsorted", outcome: "needs_human_review" });
// Closed-negative and expiring.
await expectRead("'has expired' is a stop: expired", STRANGER, "Permit SOL-25-0007 has expired", "", { bucket: "stop_notice", outcome: "needs_human_review", label: EXPIRING });
await expectRead("'SOL-25-0007 has expired' (number only) is a stop: expired", STRANGER, "SOL-25-0007 has expired", "", { bucket: "stop_notice", outcome: "needs_human_review", label: EXPIRING });
await expectRead("'was withdrawn' is a stop: closed", STRANGER, "SOL-25-0007 was withdrawn", "", { bucket: "stop_notice", outcome: "needs_human_review", label: CLOSED });
await expectRead("'voided' is a stop: closed", STRANGER, "SOL-25-0007 voided", "", { bucket: "stop_notice", outcome: "needs_human_review", label: CLOSED });
await expectRead("'Application Closed' is a stop: closed", STRANGER, "Application Closed - SOL-25-0007", "", { bucket: "stop_notice", outcome: "needs_human_review", label: CLOSED });
await expectRead("'Expires in 30 days' is a to-do: expiring", STRANGER, "SOL-25-0007 Expires in 30 days", "", { bucket: "stop_notice", outcome: "needs_human_review", label: EXPIRING });
// The agency waits on the applicant.
await expectRead("'Action Required' reaches a person as action needed", STRANGER, "Action Required - SOL-25-0007", "", { bucket: "applicant_action", outcome: "needs_human_review", label: "Action needed before review" });
await expectRead("'returned to you' reaches a person as action needed", STRANGER, "SOL-25-0007 returned to you", "", { bucket: "applicant_action", outcome: "needs_human_review", label: "Action needed before review" });
await expectRead("'Step Blocked' reaches a person as action needed", STRANGER, "Step Blocked - SOL-25-0007", "", { bucket: "applicant_action", outcome: "needs_human_review", label: "Action needed before review" });
await expectRead("'Pending Payment' is a fee request", STRANGER, "Pending Payment - SOL-25-0007", "", { bucket: "fee_request" });
// Receipts of what we sent.
await expectRead("'Payment received' is a receipt, not a fee to pay", STRANGER, "Payment received SOL-25-0007", "", { bucket: "status_update", outcome: "waiting" });
// A cover email read by its attachment's name.
await expectRead("'See attached' + Invoice_SOL-25-0007.pdf is a fee request", STRANGER, "See attached", "", { bucket: "fee_request" }, "Invoice_SOL-25-0007.pdf");
await expectRead("'See attached' + Corrections_Required_SOL-25-0007.pdf is a correction", STRANGER, "See attached", "Please see the attached document.", { bucket: "permit_correction", outcome: "correction_flagged" }, "Corrections_Required_SOL-25-0007.pdf");
// #473's made-up example, from a permit-platform vendor.
await expectRead("#473: a vendor's 'status changed … Withdrawn' is a stop: closed", VENDOR, "Application 24-000123 status changed", "Status: Withdrawn. See comment: please apply at the county.", { bucket: "stop_notice", outcome: "needs_human_review", label: CLOSED });
// A known sender's notice no rule sorts goes to a person; from an unknown sender it still drops.
await expectRead("a known agency's unsortable notice goes to a person", AGENCY, "Record SOL-25-0007 update", LOGIN, { bucket: "agency_notice_unsorted", outcome: "needs_human_review" });
await expectRead("a platform vendor's unsortable notice goes to a person", VENDOR, "Your record SOL-25-0007", "Something changed on your record.", { bucket: "agency_notice_unsorted", outcome: "needs_human_review" });
await expectRead("'Finaled' from a known agency goes to a person, never read as issued", AGENCY, "SOL-25-0007 Finaled", "", { bucket: "agency_notice_unsorted", outcome: "needs_human_review" });

await check("a host a knowledge row files at counts as a known sender (knownSenderHosts)", async () => {
  const mbox = mboxOf("Desk <desk@testville-permits.example.org>", "Record SOL-25-0007 update", LOGIN);
  const without = await kb.classifyMboxMessages({ mboxText: mbox, sourceLabel: "probe" });
  const withHost = await kb.classifyMboxMessages({ mboxText: mbox, sourceLabel: "probe", knownSenderHosts: ["https://portal.testville-permits.example.org/apply"] });
  assert.equal(without.messages[0].record.type, "spam_irrelevant", "SETUP: an unknown .org sender with no stage word drops");
  assert.equal(withHost.messages[0].record.type, "agency_notice_unsorted");
});

// ---------------------------------------------------------------------------------------------
// 2. MUST-EXCLUDE
// ---------------------------------------------------------------------------------------------
console.log("2. must-exclude");
await expectRead("a vendor newsletter stays not relevant", STRANGER, "Our spring newsletter", "Read about new products and save 20%.", { bucket: "spam_irrelevant" });
await expectRead("a password reset stays not relevant", STRANGER, "Reset your password", "Click the link to reset your password. The link expires in 30 days.", { bucket: "spam_irrelevant" });
await expectRead("a survey blast stays not relevant", STRANGER, "Tell us how we did", "Take our 2 minute survey.", { bucket: "spam_irrelevant" });
await expectRead("a password reset from a platform vendor stays not relevant", VENDOR, "Reset your password", "Click the link to reset your Citizen Access password.", { bucket: "spam_irrelevant" });
await expectRead("a city newsletter from an agency stays not relevant", AGENCY, "City newsletter: spring events", "Join us at the park on Saturday.", { bucket: "spam_irrelevant" });
await expectRead("a password expiring in 30 days is not a permit expiring", AGENCY, "Your portal password expires in 30 days", "Change it under My Account.", { bucket: "spam_irrelevant" });
await expectRead("an invoice dated 2026-12-03 from a shop names no record and stays dropped", STRANGER, "Your invoice 2026-12-03", "Thanks for shopping with us.", { bucket: "spam_irrelevant" });
// Designer, supplier and crew mail from an unknown sender is not an agency notice (Helm's review of #540).
await expectRead("a spec sheet naming a model number stays not relevant", STRANGER, "Spec sheet", "Here is the spec sheet for the IQ8PLUS-72-2-US solar install at 145 Example St.", { bucket: "spam_irrelevant" });
await expectRead("a solar quote asking for a time stays not relevant", STRANGER, "Quote", "Your 7.2-kW solar quote is ready. Please provide a time to talk.", { bucket: "spam_irrelevant" });
await expectRead("a battery order 'approved' stays not relevant", STRANGER, "Order update", "Your battery order has been approved and will ship Monday.", { bucket: "spam_irrelevant" });
await expectRead("a crew schedule saying 'hold the driveway' stays not relevant", STRANGER, "Install schedule", "Crew arrives 8-10 am for the solar install. Hold the driveway clear.", { bucket: "spam_irrelevant" });
await check("'Electrical Final Scheduled' is not finaled (no issued or positive reading)", async () => {
  for (const from of [AGENCY, STRANGER]) {
    const r = await read(from, "Electrical Final Scheduled SOL-25-0007", "");
    assert.ok(!POSITIVE.has(r.outcome), JSON.stringify(r));
    assert.notEqual(r.bucket, "permit_approval", JSON.stringify(r));
  }
});
await check("'will be cancelled if not submitted in 30 days' is a warning, not a cancellation", async () => {
  const r = await read(STRANGER, "Reminder SOL-25-0007", "Your application will be cancelled if not submitted in 30 days.");
  assert.notEqual(r.bucket, "stop_notice", JSON.stringify(r));
  assert.notEqual(r.label, CLOSED, JSON.stringify(r));
  assert.equal(r.outcome, "needs_human_review", JSON.stringify(r));
});
await check("'Inspection cancelled' does not cancel the permit", async () => {
  for (const [s, b] of [["Inspection cancelled SOL-25-0007", ""], ["Update on SOL-25-0007", "The final inspection SOL-25-0007 was cancelled and will be rescheduled."]]) {
    const r = await read(STRANGER, s, b);
    assert.notEqual(r.label, CLOSED, `${s} ${b} -> ${JSON.stringify(r)}`);
  }
});
await check("'No Action Required' is not an action", async () => {
  for (const from of [AGENCY, STRANGER]) {
    const r = await read(from, "No Action Required SOL-25-0007", "");
    assert.notEqual(r.bucket, "applicant_action", JSON.stringify(r));
  }
});

// ---------------------------------------------------------------------------------------------
// 3. NOTHING NEW READS POSITIVE
// ---------------------------------------------------------------------------------------------
console.log("3. nothing new reads positive");
await check("every reading the new rules add is a person's check (no issued / approved / ready)", () => {
  assert.ok(allReads.length >= 30, `SETUP: only ${allReads.length} reads`);
  const positive = allReads.filter(([subject, r]) => POSITIVE.has(r.outcome) && subject !== "Permit issuance notice SOL-25-0007");
  assert.deepEqual(positive, []);
});

// ---------------------------------------------------------------------------------------------
// 4. A model never drops what the rules kept
// ---------------------------------------------------------------------------------------------
console.log("4. enrichment");
const db = await openDatabase();
await check("an enrichment answer of 'not relevant' does not drop a known agency's unsorted notice", async () => {
  const res = await kb.importMboxKnowledge(db, {
    orgId: "default", mboxText: mboxOf(AGENCY, "Record SOL-25-0099 update", LOGIN), sourceLabel: "enrich.mbox", defaultState: "OR", defaultAhj: "City of Testville",
  }, { enrich: async () => ({ type: "spam_irrelevant" as const, confidence: 0.95 }) });
  assert.equal(res.skippedMessages, 0, JSON.stringify(res));
  const row = db.get<{ bucket: string }>("SELECT bucket FROM mbox_learning_records WHERE source_label = 'enrich.mbox'");
  assert.equal(row?.bucket, "agency_notice_unsorted", JSON.stringify(row));
});

// ---------------------------------------------------------------------------------------------
// 5. End to end through the real email tracker
// ---------------------------------------------------------------------------------------------
console.log("5. e2e");
const clientId = createClient(db, { companyName: "Probe Solar", businessEmail: "ops@probe.test", updatesInbox: "ops@probe.test" } as never).id;
const mkProject = (owner: string, street: string, app: string): { pid: string; target: string } => {
  const pid = R.createProject(db, {
    owner, state: "OR", dcKw: "8.4", acKw: "7.7", permitPath: "prescriptive",
    street, city: "Testville", zip: "97000", ahj: "City of Testville", utility: "Pacific Power",
  } as never).project.id;
  db.run("UPDATE projects SET client_id = ?, status = 'submitted' WHERE id = ?", [clientId, pid]);
  const target = R.createPermitCheckTarget(db, pid, {
    targetType: "permit", permitType: "building", jurisdiction: "City of Testville", portalName: "X", portalUrl: "", applicationNumber: app,
  } as never).permitCheckTargets.find((t: { applicationNumber?: string }) => t.applicationNumber === app)!.id;
  return { pid, target };
};
let seq = 0;
const deliver = async (mbox: string) => {
  const file = path.join(tmp, `e${++seq}.mbox`);
  fs.writeFileSync(file, mbox);
  const label = path.basename(file);
  const source = R.configureEmailTrackingSource(db, { filePath: file, label }).sources.find((s) => s.label === label)!;
  const run = await R.runEmailTracker(db, { sourceId: source.id });
  await new Promise((r) => setTimeout(r, 200));
  return run;
};
type CheckRow = { target_id: string | null; outcome: string; status_label: string };
const checksOf = (pid: string) => db.query<CheckRow>("SELECT target_id, outcome, status_label FROM permit_status_checks WHERE project_id = ? ORDER BY rowid", [pid]);

await check("e2e: a known agency's unsortable notice about a job is a person's check on its permit target", async () => {
  const { pid, target } = mkProject("Unsorted Probe", "21 Probe Ln", "SOL-25-0021");
  const run = await deliver(mboxOf(AGENCY, "Record SOL-25-0021 update", `${LOGIN}\nService address: 21 Probe Ln, Testville, OR 97000`));
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  const checks = checksOf(pid);
  assert.deepEqual(checks.map((c) => [c.target_id, c.outcome]), [[target, "needs_human_review"]], JSON.stringify(checks));
  assert.equal(String(db.get<{ status: string }>("SELECT status FROM projects WHERE id = ?", [pid])!.status), "submitted");
});
await check("e2e: 'Action Required' about a job is 'Action needed before review', no correction opened", async () => {
  const { pid, target } = mkProject("Action Probe", "22 Probe Ln", "SOL-25-0022");
  const run = await deliver(mboxOf(AGENCY, "Action Required - SOL-25-0022", `Service address: 22 Probe Ln, Testville, OR 97000`));
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.deepEqual(checksOf(pid).map((c) => [c.target_id, c.outcome, c.status_label]), [[target, "needs_human_review", "Action needed before review"]]);
  assert.equal(db.query<{ id: string }>("SELECT id FROM corrections WHERE project_id = ?", [pid]).length, 0);
});
await check("e2e: password-reset mail attaches to nothing", async () => {
  const { pid } = mkProject("Reset Probe", "23 Probe Ln", "SOL-25-0023");
  const run = await deliver(mboxOf(VENDOR, "Reset your password", "Click the link to reset your password.\nService address: 23 Probe Ln, Testville, OR 97000"));
  assert.equal(run.projectMatches, 0, JSON.stringify(run));
  assert.deepEqual(checksOf(pid), []);
});

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall notice-stage checks passed");
process.exit(failures ? 1 : 0);
