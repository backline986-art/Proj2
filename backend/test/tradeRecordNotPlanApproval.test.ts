// ANOTHER AGENCY'S TRADE PERMIT IS NOT THE JOB'S PLAN APPROVAL (#615).
//
// Some jobs have two agencies: a city reviews the building plans and a county issues only the
// electrical permit over the counter. The county's "Permit ELE-0001 issued" mail was bucketed as the
// job's permit approval, and the job read approved while the city's review was still open. Two more
// wordings read the wrong way round: a reply typed "issued" / "approved" whose body lists things to
// fix, and an "On Hold" that returns the plans.
//
// Made-up mail and places only. Driven through the real classifier (classifyMboxMessages), the real
// reading (emailStatusText -> classifyPermitStatusText) and the real email tracker (runEmailTracker).
//
//   npx tsx backend/test/tradeRecordNotPlanApproval.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "trade-record-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTO_STAGE_STEPS = "0";
for (const k of ["BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH", "CLIENT_NOTIFICATIONS"]) process.env[k] = "off";
for (const k of ["SMTP_HOST", "SMTP_FROM", "ANTHROPIC_API_KEY", "STAFF_ALERT_TO", "STAFF_ALERT_WEBHOOK_URL"]) delete process.env[k];

const { openDatabase } = await import("../src/db");
const R = await import("../src/repository");
const { createClient } = await import("../src/clients");
const { classifyMboxMessages, tradeOnlyRecordOf } = await import("../src/knowledgeBase");
const { classifyPermitStatusText } = await import("../src/permitMonitor");
const { requiredTracks } = await import("../src/submittalTracks");

let failures = 0;
let passes = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); passes++; console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const mboxOf = (subject: string, body: string, from = "permits@county.example.gov"): string =>
  `From x@x Mon Jan 1 00:00:00 2026\nFrom: ${from}\nSubject: ${subject}\nDate: Mon, 1 Jun 2026 10:00:00 -0700\n\n${body}\n`;
const readingOf = async (subject: string, body: string) => {
  const { messages: [m] } = await classifyMboxMessages({ mboxText: mboxOf(subject, body), sourceLabel: "probe" });
  assert.ok(m, `no message for ${subject}`);
  const read = classifyPermitStatusText(R.emailStatusText(m), "permit");
  return { bucket: m.record.type, outcome: read.outcome };
};

// ---------------------------------------------------------------------------------------------
// 1. Which records are a trade alone.
// ---------------------------------------------------------------------------------------------
await check("a trade-only record is named by its number or its words", () => {
  assert.equal(tradeOnlyRecordOf("Permit ELE-0001 issued"), "electrical");
  assert.equal(tradeOnlyRecordOf("Record 24-0031-ELEC has been issued"), "electrical");
  assert.equal(tradeOnlyRecordOf("Your electrical permit is ready"), "electrical");
  assert.equal(tradeOnlyRecordOf("Permit PLB-12 issued"), "plumbing");
  assert.equal(tradeOnlyRecordOf("Mechanical permit MECH-0090 issued"), "mechanical");
});
await check("must exclude: a building record, a combination, two trades or a bare solar record is not trade-only", () => {
  assert.equal(tradeOnlyRecordOf("Permit BLD-0002 issued"), null);
  assert.equal(tradeOnlyRecordOf("Permits ELE-0001 and BLD-0002 issued"), null);
  assert.equal(tradeOnlyRecordOf("Combination permit ELE-0001 issued"), null);
  assert.equal(tradeOnlyRecordOf("Permits ELE-0001 and PLB-0002 issued"), null);
  assert.equal(tradeOnlyRecordOf("Permit SOL-25-0007 has been issued"), null);
  assert.equal(tradeOnlyRecordOf("Please call 555-0100 about your permit"), null);
});

// ---------------------------------------------------------------------------------------------
// 2. The wordings that read the wrong way round.
// ---------------------------------------------------------------------------------------------
await check("a reply typed \"issued\" that lists things to fix is a correction", async () => {
  const r = await readingOf("RE: Permit BLD-0002 issued", "Hi, please address the following items before we can continue:\n1. Show the rafter span on sheet S1.\n2. Add the roof access pathway.\nThanks");
  assert.deepEqual([r.bucket, r.outcome], ["permit_correction", "correction_flagged"], JSON.stringify(r));
});
await check("a reply typed \"approved\" that lists things to fix is a correction, not reviewed", async () => {
  const r = await readingOf("RE: Solar permit BLD-0002 approved", "The following items need to be addressed:\n1. Label the disconnect.\n2. Show the attachment spacing.");
  assert.deepEqual([r.bucket, r.outcome], ["permit_correction", "correction_flagged"], JSON.stringify(r));
});
await check("an \"On Hold\" that returns the plans is a correction", async () => {
  const r = await readingOf("Permit BLD-0002 status: On Hold", "Your solar permit application BLD-0002 has been placed On Hold. See the comments below.");
  assert.deepEqual([r.bucket, r.outcome], ["permit_correction", "correction_flagged"], JSON.stringify(r));
});
await check("must exclude: an approval stated in the body, with items to address on site, stays an approval", async () => {
  const r = await readingOf("Permit BLD-0002 approved", "Your solar permit BLD-0002 has been approved. The following items must be addressed on site: label the disconnect.");
  assert.equal(r.bucket, "permit_approval", JSON.stringify(r));
});
await check("must exclude: a plain approval still reads as one", async () => {
  const r = await readingOf("Permit BLD-0002 approved", "Your solar permit BLD-0002 has been approved and is ready to issue.");
  assert.deepEqual([r.bucket, r.outcome], ["permit_approval", "ready_for_issue"], JSON.stringify(r));
});

// ---------------------------------------------------------------------------------------------
// 3. End to end through the email tracker.
// ---------------------------------------------------------------------------------------------
const db = await openDatabase();
const clientId = createClient(db, { companyName: "Probe Solar", businessEmail: "ops@probe.test", updatesInbox: "ops@probe.test" } as never).id;
const SEPARATE = { state: "OR", dcKw: "8.6", acKw: "5.8", permitPath: "prescriptive", city: "Salem", zip: "97301", ahj: "City of Salem", utility: "Portland General Electric" };
const COMBO = { state: "AZ", dcKw: "8.4", acKw: "7.7", permitPath: "prescriptive", city: "Sampleville", zip: "85000", ahj: "City of Sampleville", utility: "Example Power" };
const mkProject = (owner: string, street: string, place: Record<string, string>): string => {
  const pid = R.createProject(db, { owner, street, ...place } as never).project.id;
  db.run("UPDATE projects SET client_id = ?, status = 'submitted' WHERE id = ?", [clientId, pid]);
  return pid;
};
const mkTarget = (pid: string, applicationNumber: string, permitType: string): string =>
  R.createPermitCheckTarget(db, pid, { targetType: "permit", permitType, jurisdiction: "Probe", portalName: "X", portalUrl: "", applicationNumber } as never)
    .permitCheckTargets.find((t: { applicationNumber?: string }) => t.applicationNumber === applicationNumber)!.id;
let seq = 0;
const deliver = async (subject: string, body: string, street: string, city: string, zip: string, state = city === "Salem" ? "OR" : "AZ") => {
  const file = path.join(tmp, `m${++seq}.mbox`);
  fs.writeFileSync(file, mboxOf(subject, `${body}\nService address: ${street}, ${city}, ${state} ${zip}`));
  const label = path.basename(file);
  const source = R.configureEmailTrackingSource(db, { filePath: file, label }).sources.find((s) => s.label === label)!;
  const run = await R.runEmailTracker(db, { sourceId: source.id });
  await new Promise((r) => setTimeout(r, 200));
  return run;
};
const matchBuckets = (pid: string): string[] => db.query<{ email_bucket: string }>("SELECT email_bucket FROM email_project_matches WHERE project_id = ? ORDER BY rowid", [pid]).map((r) => r.email_bucket);
const checkTargets = (pid: string): (string | null)[] => db.query<{ target_id: string | null }>("SELECT target_id FROM permit_status_checks WHERE project_id = ? ORDER BY rowid", [pid]).map((r) => r.target_id);
const listItem = (pid: string) => R.getProjectList(db, { orgId: null, limit: 500 }).projects.find((p) => p.id === pid)!;
const COUNTY_ISSUED = (n: string) => ({ subject: `Permit ${n} issued`, body: `Electrical permit ${n} has been issued. A receipt is attached.` });

await check("fixture: the separate-permit job files building and electrical apart; the combo job files one permit", () => {
  assert.ok(requiredTracks(R.getProjectDetail(db, mkProject("Fixture A", "1 Probe Rd", SEPARATE)).project).includes("building"));
  assert.ok(!requiredTracks(R.getProjectDetail(db, mkProject("Fixture B", "2 Probe Rd", COMBO)).project).includes("building"));
});

await check("THE BITE: the county's ELE issued mail leaves the city's building review open, and is read on the electrical record", async () => {
  const pid = mkProject("Two Agency Owner", "11 Probe Rd", SEPARATE);
  mkTarget(pid, "STR-0011", "building");
  const ele = mkTarget(pid, "ELE-0011", "electrical");
  const { subject, body } = COUNTY_ISSUED("ELE-0011");
  const run = await deliver(subject, body, "11 Probe Rd", "Salem", "97301");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.deepEqual(matchBuckets(pid), ["status_update"]);
  assert.deepEqual(checkTargets(pid), [ele]);
  assert.equal(listItem(pid).readyForIssue, false);
});

await check("with no electrical record on file, the reading lands on no target, never on the building review", async () => {
  const pid = mkProject("Two Agency Owner 2", "12 Probe Rd", SEPARATE);
  mkTarget(pid, "STR-0012", "building");
  const { subject, body } = COUNTY_ISSUED("ELE-0012");
  const run = await deliver(subject, body, "12 Probe Rd", "Salem", "97301");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.deepEqual(matchBuckets(pid), ["status_update"]);
  assert.deepEqual(checkTargets(pid), [null]);
  assert.equal(listItem(pid).readyForIssue, false);
});

await check("a combination job whose building record is another number: the trade record is still not its approval", async () => {
  const pid = mkProject("Combo Two Record Owner", "13 Probe Rd", COMBO);
  mkTarget(pid, "BLD-0013", "combo");
  const { subject, body } = COUNTY_ISSUED("ELE-0013");
  await deliver(subject, body, "13 Probe Rd", "Sampleville", "85000");
  assert.deepEqual(matchBuckets(pid), ["status_update"]);
  assert.equal(listItem(pid).readyForIssue, false);
});

await check("must exclude: a single-agency job whose one record is issued still reads as approved", async () => {
  const pid = mkProject("Single Agency Owner", "14 Probe Rd", COMBO);
  const own = mkTarget(pid, "ELE-0014", "combo");
  const { subject, body } = COUNTY_ISSUED("ELE-0014");
  const run = await deliver(subject, body, "14 Probe Rd", "Sampleville", "85000");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.deepEqual(matchBuckets(pid), ["permit_approval"]);
  assert.deepEqual(checkTargets(pid), [own]);
  assert.equal(listItem(pid).readyForIssue, true);
});

await check("must exclude: a building record's approval on a separate-permit job still reads as approved", async () => {
  const pid = mkProject("Building Approved Owner", "15 Probe Rd", SEPARATE);
  mkTarget(pid, "STR-0015", "building");
  mkTarget(pid, "ELE-0015", "electrical");
  const run = await deliver("Permit STR-0015 approved", "Your building permit STR-0015 has been approved and is ready to issue.", "15 Probe Rd", "Salem", "97301");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.deepEqual(matchBuckets(pid), ["permit_approval"]);
  assert.equal(listItem(pid).readyForIssue, true);
});

console.log(failures ? `\n${failures} of ${passes + failures} trade-record check(s) FAILED` : `\nAll ${passes} of ${passes} trade-record checks passed`);
process.exit(failures ? 1 : 0);
