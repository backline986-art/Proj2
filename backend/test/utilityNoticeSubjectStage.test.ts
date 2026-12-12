// A UTILITY'S NOTICE IS READ FROM ITS SUBJECT, ON THE UTILITY'S TRACK (#504).
//
// A utility portal's notice body restates the whole process ("Once approved and your city
// inspection is received, you will be granted permission to operate"). Read as a status, that body
// said approved whatever the stage, and its "inspection" filed the notice as the AHJ's: an "AHJ
// Inspection Received" or an "Approved" (to build) notice from the utility made the job's PERMIT read
// ready for issue and the NEM side read approved.
//
// Made-up utility, hosts, numbers and places only. Driven through the real email tracker
// (runEmailTracker) and the project list (getProjectList).
//
//   npx tsx backend/test/utilityNoticeSubjectStage.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "utility-notice-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTO_STAGE_STEPS = "0";
for (const k of ["BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH", "CLIENT_NOTIFICATIONS"]) process.env[k] = "off";
for (const k of ["SMTP_HOST", "SMTP_FROM", "ANTHROPIC_API_KEY", "STAFF_ALERT_TO", "STAFF_ALERT_WEBHOOK_URL"]) delete process.env[k];

const { openDatabase } = await import("../src/db");
const R = await import("../src/repository");
const { createClient } = await import("../src/clients");
const { classifyPermitStatusText } = await import("../src/permitMonitor");
const { utilityNoticeRecordOf } = await import("../src/knowledgeBase");

let failures = 0;
let passes = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); passes++; console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const UTILITY_FROM = "Example Power Interconnection <noreply@utilityportal.example>";
const CITY_FROM = "permits@sampleville.example.gov";
const PROCESS = "Once approved and your city inspection is received, you will be granted permission to operate.";

const db = await openDatabase();
const clientId = createClient(db, { companyName: "Probe Solar", businessEmail: "ops@probe.test", updatesInbox: "ops@probe.test" } as never).id;
type Job = { pid: string; nem: string; permit: string };
let jobSeq = 0;
const mkJob = (): Job & { n: string; street: string } => {
  const n = String(450 + ++jobSeq).padStart(4, "0");
  const street = `${n} Probe Rd`;
  const pid = R.createProject(db, {
    owner: `Utility Probe ${n}`, state: "AZ", dcKw: "8.4", acKw: "7.7", permitPath: "prescriptive",
    street, city: "Sampleville", zip: "85000", ahj: "City of Sampleville", utility: "Example Power",
  } as never).project.id;
  db.run("UPDATE projects SET client_id = ?, status = 'submitted' WHERE id = ?", [clientId, pid]);
  const add = (input: Record<string, string>): string =>
    R.createPermitCheckTarget(db, pid, input as never).permitCheckTargets.find((t: { applicationNumber?: string }) => t.applicationNumber === input.applicationNumber)!.id;
  const nem = add({ targetType: "nem", permitType: "nem", jurisdiction: "Example Power", portalName: "Utility portal", portalUrl: "https://utilityportal.example/apps", applicationNumber: `INT-${n}` });
  const permit = add({ targetType: "permit", permitType: "combo", jurisdiction: "City of Sampleville", portalName: "City portal", portalUrl: "", applicationNumber: `BLD-${n}` });
  return { pid, nem, permit, n, street };
};
let seq = 0;
const deliver = async (from: string, subject: string, body: string, street: string) => {
  const file = path.join(tmp, `m${++seq}.mbox`);
  fs.writeFileSync(file, `From x@x Mon Jan 1 00:00:00 2026\nFrom: ${from}\nSubject: ${subject}\nDate: Mon, 1 Jun 2026 10:00:00 -0700\n\n${body}\nService address: ${street}, Sampleville, AZ 85000\n`);
  const label = path.basename(file);
  const source = R.configureEmailTrackingSource(db, { filePath: file, label }).sources.find((s) => s.label === label)!;
  const run = await R.runEmailTracker(db, { sourceId: source.id });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(run.projectMatches, 1, `not placed: ${JSON.stringify(run)}`);
};
type CheckRow = { target_id: string | null; raw_status_text: string; correction_id: string | null };
const lastCheck = (pid: string): CheckRow => db.query<CheckRow>("SELECT target_id, raw_status_text, correction_id FROM permit_status_checks WHERE project_id = ? ORDER BY rowid DESC LIMIT 1", [pid])[0];
const lastMatch = (pid: string) => db.get<{ email_bucket: string; workflow: string }>("SELECT email_bucket, workflow FROM email_project_matches WHERE project_id = ? ORDER BY rowid DESC LIMIT 1", [pid])!;
const openCorrections = (pid: string): number => Number(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM corrections WHERE project_id = ?", [pid])?.n ?? 0);
const listItem = (pid: string) => R.getProjectList(db, { orgId: null, limit: 500 }).projects.find((p) => p.id === pid)!;
/** What the stored reading text says on the utility's track, before provenance holds it unconfirmed. */
const nemReading = (row: CheckRow): string => classifyPermitStatusText(row.raw_status_text, "nem").outcome;

// ---------------------------------------------------------------------------------------------
// 1. The subject names the stage.
// ---------------------------------------------------------------------------------------------
await check("the subject alone names the utility stage", () => {
  const body = { type: "inspection_final_notice" as const, statusLabel: "" };
  assert.equal(utilityNoticeRecordOf("INT-0456 Revision Needed", body).type, "nem_correction");
  assert.equal(utilityNoticeRecordOf("INT-0456 AHJ Inspection Received", body).type, "status_update");
  assert.equal(utilityNoticeRecordOf("INT-0456 Permission to Operate Granted", body).type, "nem_approval");
  assert.equal(utilityNoticeRecordOf("INT-0456 Approved", body).type, "nem_approval");
  assert.equal(utilityNoticeRecordOf("INT-0456 Cancelled as requested", body).type, "stop_notice");
});
await check("a subject that says nothing keeps the body's stop, never the body's approval", () => {
  assert.equal(utilityNoticeRecordOf("Your application INT-0456", { type: "nem_approval", statusLabel: "" }).type, "agency_notice_unsorted");
  assert.equal(utilityNoticeRecordOf("Your application INT-0456", { type: "stop_notice", statusLabel: "Withdrawn" }).type, "stop_notice");
});

// ---------------------------------------------------------------------------------------------
// 2. End to end.
// ---------------------------------------------------------------------------------------------
await check("MUST-PASS \"Revision Needed\" from the utility opens a correction on the utility's track", async () => {
  const j = mkJob();
  await deliver(UTILITY_FROM, `INT-${j.n} Revision Needed`, `Please revise. ${PROCESS}`, j.street);
  const row = lastCheck(j.pid);
  assert.equal(row.target_id, j.nem);
  assert.equal(nemReading(row), "correction_flagged", row.raw_status_text);
  assert.deepEqual(lastMatch(j.pid), { email_bucket: "nem_correction", workflow: "nem" });
  assert.equal(listItem(j.pid).nemApproved, false);
});

await check("MUST-PASS \"AHJ Inspection Received\" stays on the utility's track as a stage, never an approval", async () => {
  const j = mkJob();
  await deliver(UTILITY_FROM, `INT-${j.n} AHJ Inspection Received`, `Thank you. ${PROCESS}`, j.street);
  const row = lastCheck(j.pid);
  assert.equal(row.target_id, j.nem);
  assert.notEqual(nemReading(row), "nem_approved", row.raw_status_text);
  assert.deepEqual(lastMatch(j.pid), { email_bucket: "status_update", workflow: "nem" });
  const item = listItem(j.pid);
  assert.deepEqual([item.readyForIssue, item.nemApproved], [false, false]);
});

await check("MUST-PASS \"Permission to Operate Granted\" reads as the utility's final outcome (held unconfirmed)", async () => {
  const j = mkJob();
  await deliver(UTILITY_FROM, `INT-${j.n} Permission to Operate Granted`, "Your system is granted permission to operate.", j.street);
  const row = lastCheck(j.pid);
  assert.equal(row.target_id, j.nem);
  assert.equal(nemReading(row), "nem_approved", row.raw_status_text);
  assert.deepEqual(lastMatch(j.pid), { email_bucket: "nem_approval", workflow: "nem" });
  assert.equal(listItem(j.pid).readyForIssue, false);
});

await check("the utility's \"Approved\" (to build) is the utility's approval, never the permit's", async () => {
  const j = mkJob();
  await deliver(UTILITY_FROM, `INT-${j.n} Approved`, `Your application is approved to build. ${PROCESS}`, j.street);
  assert.equal(lastCheck(j.pid).target_id, j.nem);
  assert.deepEqual(lastMatch(j.pid), { email_bucket: "nem_approval", workflow: "nem" });
  assert.equal(listItem(j.pid).readyForIssue, false);
});

await check("MUST-EXCLUDE a utility body that restates permission to operate never yields an approval (\"Application Received\")", async () => {
  const j = mkJob();
  await deliver(UTILITY_FROM, `INT-${j.n} Application Received`, `We received your interconnection application. ${PROCESS}`, j.street);
  const row = lastCheck(j.pid);
  assert.equal(row.target_id, j.nem);
  assert.notEqual(nemReading(row), "nem_approved", row.raw_status_text);
  assert.doesNotMatch(row.raw_status_text, /permission to operate/i);
  assert.equal(listItem(j.pid).nemApproved, false);
});

await check("MUST-EXCLUDE \"cancelled as requested\" is not an approval and not a correction", async () => {
  const j = mkJob();
  await deliver(UTILITY_FROM, `INT-${j.n} Cancelled as requested`, `Your application was cancelled as requested. ${PROCESS}`, j.street);
  const row = lastCheck(j.pid);
  assert.notEqual(nemReading(row), "nem_approved", row.raw_status_text);
  assert.notEqual(nemReading(row), "correction_flagged", row.raw_status_text);
  assert.equal(lastMatch(j.pid).email_bucket, "stop_notice");
  assert.equal(openCorrections(j.pid), 0);
  assert.equal(listItem(j.pid).nemApproved, false);
});

await check("MUST-EXCLUDE the city's inspection notice stays on the permit track, read from its body", async () => {
  const j = mkJob();
  await deliver(CITY_FROM, `Permit BLD-${j.n} inspection result`, `Final inspection passed for permit BLD-${j.n}.`, j.street);
  assert.equal(lastCheck(j.pid).target_id, j.permit);
  assert.deepEqual(lastMatch(j.pid), { email_bucket: "inspection_final_notice", workflow: "permit" });
});

console.log(failures ? `\n${failures} of ${passes + failures} utility-notice check(s) FAILED` : `\nAll ${passes} of ${passes} utility-notice checks passed`);
process.exit(failures ? 1 : 0);
