// AGENCY AND UTILITY NOTICES READ AS WHAT THEY MEAN (#427). The 2026-12 mailbox re-review ran the
// live email chain (classifyMboxMessages -> emailStatusText -> classifyPermitStatusText) over the
// common notice templates and found a withdrawn utility application read as "Ready for issue", a
// utility "Revision Needed" read as a permit inspection notice "Reviewed by AHJ", a failed final
// inspection read as "In review", and "Required Revisions" / "Resubmittal Required" / "Application
// Void" dropped. The fixture is 17 INVENTED look-alikes of those templates (no customer data):
// fixtures/notice-emails/notice-templates-synthetic.mbox.
//
//   1. MUST-PASS: a table over all 17 — bucket, track and reading for each.
//   2. MUST-EXCLUDE: no notice that is not itself an approval or issuance reads as one.
//   3. The stop / receipt / fee rules on their edges (what must NOT become a stop or a receipt).
//   4. End to end through the real runEmailTracker on a scratch DB: the reading stored on the
//      project's own track, and nothing positive written from an email.
// Revert-check: on main the table fails (11 of 17 misread).
//   npx tsx backend/test/noticeEmails.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, "fixtures", "notice-emails", "notice-templates-synthetic.mbox");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "notice-emails-"));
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
const { classifyMboxMessages, classifyMboxBucketForTest, emailAsksForInformation } = await import("../src/knowledgeBase");
const { classifyPermitStatusText, stopNoticeOf, STOP_NOTICE_LABELS } = await import("../src/permitMonitor");
const { publicCheckLabel } = await import("../src/clientPortal");

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const mbox = fs.readFileSync(FIXTURE, "utf8");
const { messages } = await classifyMboxMessages({ mboxText: mbox, sourceLabel: "fixture" });
const family = (raw: string): string => /^X-Family:\s*(.+)$/m.exec(raw)?.[1]?.trim() ?? "";
const rawMessages = mbox.split(/\n(?=From x@x )/).map((m) => m.trim()).filter(Boolean);
const families = rawMessages.map(family);

/** The reading the email tracker writes for one message, before provenance: the classifier on the
 *  email's reading text, on the email's own track (no NEM word = the permit track), with an emailed
 *  fee request worded "Fee requested" the way recordPermitStatusCheck words it (#576). A dropped
 *  (irrelevant) email is "dropped": the tracker skips it. */
type Reading = { bucket: string; track: "nem" | "permit" | "none"; outcome: string; label: string };
const readingOf = (m: (typeof messages)[number]): Reading => {
  if (m.record.type === "spam_irrelevant") return { bucket: m.record.type, track: "none", outcome: "dropped", label: "" };
  const track = m.record.workflow === "nem" ? "nem" : "permit";
  const read = classifyPermitStatusText(R.emailStatusText(m), track);
  const fee = m.record.type === "fee_request" && (read.outcome === "needs_human_review" || read.outcome === "waiting");
  return { bucket: m.record.type, track, outcome: read.outcome, label: fee ? "Fee requested" : read.statusLabel };
};
const readings = new Map(messages.map((m, i) => [families[i], readingOf(m)]));

// ---------------------------------------------------------------------------------------------
// 1. MUST-PASS: the table.
// ---------------------------------------------------------------------------------------------
const CLOSED = STOP_NOTICE_LABELS.closed;
const EXPECTED: Record<string, Reading> = {
  // A utility's closeout rejection: a correction, on the utility's track.
  "PacifiCorp revision": { bucket: "nem_correction", track: "nem", outcome: "correction_flagged", label: "Correction flagged" },
  // Withdrawn (no reply in time / as requested): a stop for a person, never "Ready for issue".
  "PacifiCorp withdrawn": { bucket: "stop_notice", track: "nem", outcome: "needs_human_review", label: CLOSED },
  "PacifiCorp withdrawn as requested": { bucket: "stop_notice", track: "nem", outcome: "needs_human_review", label: CLOSED },
  // The utility's design approval stays on the utility's track (its "Inspection" is the AHJ's, owed later).
  "PacifiCorp design approved": { bucket: "nem_approval", track: "nem", outcome: "nem_approved", label: "NEM / interconnection approved" },
  "PacifiCorp aggregation denied": { bucket: "nem_correction", track: "nem", outcome: "correction_flagged", label: "Correction flagged" },
  "Bend incomplete": { bucket: "missing_info_request", track: "permit", outcome: "correction_flagged", label: "Correction flagged" },
  "Bend required revisions": { bucket: "permit_correction", track: "permit", outcome: "correction_flagged", label: "Correction flagged" },
  // An issuance notice whose words ("General Permit Issuance", "Please see attached document") state no
  // status a rule knows: a person reads it. It read "Reviewed by AHJ" only because our own bucket label
  // "Permit approved/issued" sat in the text as a stated status (#497). (From email, a positive reading
  // is only ever "Reported, unconfirmed" in any case.)
  "Bend permit issuance": { bucket: "permit_approval", track: "permit", outcome: "needs_human_review", label: "Needs human review" },
  "Bend upcoming expiration": { bucket: "stop_notice", track: "permit", outcome: "needs_human_review", label: STOP_NOTICE_LABELS.expiring },
  "Portland ready for corrections": { bucket: "permit_correction", track: "permit", outcome: "correction_flagged", label: "Correction flagged" },
  // Receipts of what we sent: a status, never a correction or an issuance.
  "Portland corrections accepted": { bucket: "status_update", track: "permit", outcome: "waiting", label: "In review" },
  "Portland submission received": { bucket: "status_update", track: "permit", outcome: "waiting", label: "In review" },
  // Fees asked for at intake: a fee due, never ready for issue.
  "Avolve intake payment": { bucket: "fee_request", track: "permit", outcome: "waiting", label: "Fee requested" },
  "Accela intake fee": { bucket: "fee_request", track: "permit", outcome: "waiting", label: "Fee requested" },
  "Idaho DBS fail": { bucket: "stop_notice", track: "permit", outcome: "needs_human_review", label: STOP_NOTICE_LABELS.failed_inspection },
  "Boise resubmittal": { bucket: "permit_correction", track: "permit", outcome: "correction_flagged", label: "Correction flagged" },
  "Tigard void": { bucket: "stop_notice", track: "permit", outcome: "needs_human_review", label: CLOSED },
};

await check("the fixture is the 17 notices the table names", () => {
  assert.equal(messages.length, 17);
  assert.deepEqual([...families].sort(), Object.keys(EXPECTED).sort());
});
for (const [name, want] of Object.entries(EXPECTED)) {
  await check(`table: ${name} -> ${want.bucket} / ${want.track} / ${want.outcome} "${want.label}"`, () => {
    assert.deepEqual(readings.get(name), want);
  });
}

// ---------------------------------------------------------------------------------------------
// 2. MUST-EXCLUDE: nothing reads more positive than it is.
// ---------------------------------------------------------------------------------------------
const POSITIVE = new Set(["issued", "ready_for_issue", "reviewed_by_ahj", "nem_approved"]);
const ITSELF_POSITIVE = new Set(["PacifiCorp design approved", "Bend permit issuance"]);
await check("MUST-EXCLUDE: no notice that is not itself an approval or issuance reads as approved, issued or ready for issue", () => {
  const wrong = [...readings].filter(([name, r]) => !ITSELF_POSITIVE.has(name) && POSITIVE.has(r.outcome));
  assert.deepEqual(wrong, []);
});
await check("MUST-EXCLUDE: no notice lands in an approval or inspection-notice bucket unless it states an approval or issuance", () => {
  const wrong = [...readings].filter(([name, r]) => !ITSELF_POSITIVE.has(name) && ["permit_approval", "nem_approval", "inspection_final_notice"].includes(r.bucket));
  assert.deepEqual(wrong, []);
});
await check("MUST-EXCLUDE: a utility-platform notice is never filed on the permit track", () => {
  const wrong = messages.filter((m) => /powerclerk/i.test(m.from) && m.record.workflow !== "nem").map((m) => m.subject);
  assert.deepEqual(wrong, []);
});

// ---------------------------------------------------------------------------------------------
// 3. The rules on their edges.
// ---------------------------------------------------------------------------------------------
await check("stopNoticeOf: what is a stop", () => {
  for (const [text, kind] of [
    ["Project number: APP-123456 has been canceled", "closed"],
    ["As requested, we have withdrawn your application for interconnection.", "closed"],
    ["Your application REP2026-0042 has been voided because the required items were not received.", "closed"],
    ["Application Void", "closed"],
    ["Inspection: ELE-FINAL. And was given the result: FAIL (ELE)", "failed_inspection"],
    ["The final electrical inspection failed.", "failed_inspection"],
    ["Notice of Upcoming Permit Expiration", "expiring"],
    ["Permit 25-0042 has expired.", "expiring"],
  ] as const) assert.equal(stopNoticeOf(text), kind, text);
  assert.equal(stopNoticeOf("Record Status: Withdrawn", "Withdrawn"), "closed");
  assert.equal(stopNoticeOf("Record Status: Expired", "Expired"), "expiring");
});
await check("stopNoticeOf: what is NOT a stop (an inspection rescheduled, the expiry rule an issuance letter quotes, a passed result)", () => {
  for (const text of [
    "Your inspection request has been cancelled and moved to Tuesday.",
    "Permit inspection has been cancelled at your request.",
    "Your permit will expire if no inspection is made within 180 days.",
    "Permits expire 180 days after issuance unless work has begun.",
    "Expiration Date: 06/01/2027",
    "Inspection Result: Pass",
    "Outstanding permit 187-M16-213 expired prior to final.",
    "Plan review failed review; please revise and resubmit.",
    "Your application for meter aggregation has been denied.",
  ]) assert.equal(stopNoticeOf(text), null, text);
});
await check("a portal page that states Withdrawn / Void reads as the stop, and an issued page that lists a past failed inspection stays issued", () => {
  const withdrawn = classifyPermitStatusText("Record 187-26-000001-STR Record Status: Withdrawn Expiration Date:", "permit");
  assert.deepEqual([withdrawn.outcome, withdrawn.statusLabel], ["needs_human_review", CLOSED]);
  const issued = classifyPermitStatusText("Permit issued on 05/01/2026. Inspections: Footing - Result: Failed; Footing - Result: Passed", "permit");
  assert.equal(issued.outcome, "issued");
});
const bucketOf = (subject: string, body: string, from = "permits@agency.example.gov") =>
  classifyMboxBucketForTest(`${subject}\n${from}\n${body}`, subject, body);
await check("a receipt that still owes a correction, asks for something or bills a fee now is not just a receipt", () => {
  assert.equal(bucketOf("Resubmittal Received", "Your resubmittal for permit 25-0042 was received. Corrections are still required on sheet E-1.").bucket, "permit_correction");
  assert.equal(bucketOf("Submission Received", "Your permit submission was received. Please upload the signed owner authorization.").bucket, "missing_info_request");
  assert.equal(bucketOf("Application Received", "Your solar permit application was received. Intake fees are due: $150. Pay online.").bucket, "fee_request");
  const plain = bucketOf("Permit Request Submission Received", "Thank you for submitting a permit request. If we need more information from you, we will send a list.");
  assert.deepEqual([plain.bucket, plain.receipt], ["status_update", true]);
});
await check("an approval with a PRESENT ask stays the information request it always was; only a later ask ('once installed, please upload') yields to the approval", () => {
  assert.equal(bucketOf("Permit 25-0042", "Your solar permit has been approved. Please upload the signed owner authorization form before issuance.").bucket, "missing_info_request");
  const later = bucketOf("Design Approved", "Your interconnection design is approved. Once your system is installed and inspected, please upload the passed inspection.", "donotreply@powerclerk.com");
  assert.deepEqual([later.bucket, later.workflow], ["nem_approval", "nem"]);
  // The correction path still reads the later ask as an ask (only the bucket's approval test relaxes it).
  assert.equal(emailAsksForInformation("Once corrected, please resubmit the site plan."), true);
});
await check("the utility-platform rule does not take a jurisdiction platform's email: one that names both stays on both", () => {
  const r = bucketOf("Record 25-0042 status update", "Your permit record in ePermitting is under review. Your utility's PowerClerk application is separate.", "noreply@accela.example.com");
  assert.equal(r.workflow, "both");
});
await check("an emailed fee request never reads ready for issue from our own words (the stored required action)", () => {
  const r = bucketOf("Fee due", "A plan review fee of $120 is due for your solar permit.");
  assert.equal(r.bucket, "fee_request");
  const m = messages.find((x) => x.record.type === "fee_request")!;
  assert.ok(!/issuance|fee due/i.test(String(m.record.requiredAction)), String(m.record.requiredAction));
});
await check("the client is told each stop in words, on the track it is on", () => {
  assert.match(publicCheckLabel("needs_human_review", CLOSED, "permit"), /jurisdiction/);
  assert.match(publicCheckLabel("needs_human_review", CLOSED, "nem"), /utility/);
  assert.match(publicCheckLabel("needs_human_review", STOP_NOTICE_LABELS.failed_inspection, "permit"), /inspection did not pass/);
  assert.match(publicCheckLabel("needs_human_review", STOP_NOTICE_LABELS.expiring, "permit"), /expir/);
});

// ---------------------------------------------------------------------------------------------
// 3b. Helm's review of #468: each row measured against main, as a MUST-EXCLUDE.
// ---------------------------------------------------------------------------------------------
const readEmail = async (subject: string, body: string, from = "permits@agency.example.gov"): Promise<Reading> => {
  const one = `From x@x Mon Jan 1 00:00:00 2026\nFrom: ${from}\nSubject: ${subject}\nDate: Mon, 1 Jun 2026 10:00:00 -0700\n\n${body}\n`;
  const { messages: [m] } = await classifyMboxMessages({ mboxText: one, sourceLabel: "probe" });
  return readingOf(m);
};
await check("MUST-EXCLUDE (review 1): a receipt subject never hides a correction, denial or return in the body", async () => {
  for (const [subject, body] of [
    ["Permit 25-0042 Corrections Upload Accepted", "Your uploaded documents for permit 25-0042 were accepted. A new checksheet was issued in the second review cycle."],
    ["Permit 25-0042 Corrections Upload Accepted", "Your uploaded documents for permit 25-0042 were accepted. The reviewer has additional corrections; see the plan check comments."],
    ["Permit Application Received", "Your solar permit application was received. The application was denied by the plans examiner."],
    ["Resubmittal Received", "Your resubmittal for solar permit 25-0042 was received. The plans were disapproved."],
    ["Submittal received", "Your solar permit submittal has been returned to the applicant for changes."],
  ] as const) {
    const r = await readEmail(subject, body);
    assert.ok(!(r.outcome === "waiting" && r.label === "In review"), `${subject} / ${body} -> ${JSON.stringify(r)}`);
    assert.ok(!POSITIVE.has(r.outcome), `${body} -> ${r.outcome}`);
  }
});
await check("MUST-EXCLUDE (review 1, should-fix): a receipt that asks for a fee before review keeps the fee ask", async () => {
  for (const body of [
    "Your solar permit application was received. Payment of the plan review fee of $150 is required before review begins.",
    "Your solar permit application was received. You must pay the intake fee before we start review.",
  ]) {
    const r = await readEmail("Application Received", body);
    assert.equal(r.bucket, "fee_request", `${body} -> ${JSON.stringify(r)}`);
    assert.ok(!POSITIVE.has(r.outcome), `${body} -> ${r.outcome}`);
  }
});
await check("MUST-PASS (review 1): the plain receipts still read as received, in review", async () => {
  assert.deepEqual(readings.get("Portland corrections accepted"), EXPECTED["Portland corrections accepted"]);
  assert.deepEqual(readings.get("Portland submission received"), EXPECTED["Portland submission received"]);
});
await check("MUST-EXCLUDE (review 2): a stated approval never outranks a missing item in the same message", async () => {
  for (const body of [
    "Your solar permit plans are approved. Provide the contractor's licence number to complete processing of the permit.",
    "The electrical plans for the solar permit have been approved. The structural letter is missing and the permit is on hold.",
  ]) {
    const r = await readEmail("Permit 25-0042", body);
    assert.equal(r.bucket, "missing_info_request", `${body} -> ${JSON.stringify(r)}`);
    assert.ok(!POSITIVE.has(r.outcome), `${body} -> ${r.outcome}`);
  }
});
await check("MUST-EXCLUDE (review 3): on a record page with a stated status, words elsewhere on the page are not a stop", () => {
  for (const [page, want] of [
    ["Record 25-0042 Record Status: Approved Inspections Rough Electrical Result: Fail 05/01/2026", null],
    ["Status: Complete Inspections Final Building inspection failed 04/02/2026; passed 04/09/2026", null],
    ["Record 25-0042 Status: In Review Related records: BLD19-0007 Permit Expired", null],
    ["Record 25-0042 Status: Under Review Help: how do I get my application withdrawn?", null],
  ] as const) {
    for (const track of ["permit", "nem"] as const) {
      const r = classifyPermitStatusText(page, track);
      assert.ok(!Object.values(STOP_NOTICE_LABELS).includes(r.statusLabel), `${track}: ${page} -> ${r.statusLabel}`);
      void want;
    }
  }
  // The approved page reads as main read it: reviewed / approved, per track.
  assert.equal(classifyPermitStatusText("Record 25-0042 Record Status: Approved Inspections Rough Electrical Result: Fail 05/01/2026", "permit").outcome, "reviewed_by_ahj");
});
await check("MUST-EXCLUDE (re-review): a lead word never excuses a verdict or an obligation in a receipt", async () => {
  for (const [subject, body] of [
    ["Permit Application Received", "Your solar permit application was received. After review, the application was denied by the plans examiner."],
    ["Application received", "Your solar permit application was received. When the examiner reviewed it, it was denied."],
    ["Documents received", "We received your documents for solar permit 25-0042 after the deadline, so the application was rejected."],
    ["Application received", "Your solar permit application was received. Once you log in you will see the plan check comments that must be addressed."],
  ] as const) {
    const r = await readEmail(subject, body);
    assert.ok(!(r.outcome === "waiting" && r.label === "In review"), `${subject} / ${body} -> ${JSON.stringify(r)}`);
    assert.ok(!POSITIVE.has(r.outcome), `${body} -> ${r.outcome}`);
  }
});
await check("MUST-EXCLUDE (re-review): a lead word never lets a stated approval outrank a verdict or present missing item", async () => {
  for (const body of [
    "The plans have been approved. After our review the permit was placed on hold for a missing structural letter.",
    "Your plans are approved. When you can, provide the missing contractor licence number so the permit can be issued.",
  ]) {
    const r = await readEmail("Solar permit plan review", body);
    assert.ok(!POSITIVE.has(r.outcome), `${body} -> ${JSON.stringify(r)}`);
    assert.notEqual(r.bucket, "permit_approval", body);
  }
});
await check("MUST-PASS (re-review, should-fix): an email that quotes a status label is still read as prose for a stop", async () => {
  const voided = await readEmail("Solar permit 25-0042", "Your application has been voided because the required items were not received. Current status: Closed.");
  assert.deepEqual([voided.bucket, voided.outcome, voided.label], ["stop_notice", "needs_human_review", CLOSED]);
  const withdrawn = await readEmail("Permit status: your application has been withdrawn", "Please contact us with any questions.");
  assert.deepEqual([withdrawn.bucket, withdrawn.outcome, withdrawn.label], ["stop_notice", "needs_human_review", CLOSED]);
});
await check("MUST-EXCLUDE (review, should-fix): an inspection cancelled for rescheduling is not a closed application", () => {
  assert.equal(stopNoticeOf("The final inspection for your solar permit has been cancelled and will be rescheduled."), null);
});

// ---------------------------------------------------------------------------------------------
// 4. End to end through the real email tracker.
// ---------------------------------------------------------------------------------------------
const db = await openDatabase();
const clientId = createClient(db, { companyName: "Probe Solar", businessEmail: "ops@probe.test", updatesInbox: "ops@probe.test" } as never).id;
let seq = 0;
const mkProject = (owner: string, street: string): string => {
  const pid = R.createProject(db, {
    owner, state: "OR", dcKw: "8.4", acKw: "7.7", permitPath: "prescriptive",
    street, city: "Coos Bay", zip: "97420", ahj: "City of Coos Bay", utility: "Pacific Power",
  } as never).project.id;
  db.run("UPDATE projects SET client_id = ?, status = 'submitted' WHERE id = ?", [clientId, pid]);
  return pid;
};
const mkTarget = (pid: string, kind: "permit" | "nem", app: string): string =>
  R.createPermitCheckTarget(db, pid, {
    targetType: kind, permitType: kind === "nem" ? "nem" : "building", jurisdiction: kind === "nem" ? "Pacific Power" : "City of Coos Bay",
    portalName: "X", portalUrl: "", applicationNumber: app,
  } as never).permitCheckTargets.find((t: { applicationNumber?: string }) => t.applicationNumber === app)!.id;
const rawOf = (name: string): string => rawMessages[families.indexOf(name)];
/** One fixture notice, with the project's service address added to its body, through its own source. */
const deliver = async (name: string, street: string) => {
  const file = path.join(tmp, `m${++seq}.mbox`);
  fs.writeFileSync(file, `${rawOf(name)}\nService address: ${street}, Coos Bay, OR 97420\n`);
  const label = path.basename(file);
  const source = R.configureEmailTrackingSource(db, { filePath: file, label }).sources.find((s) => s.label === label)!;
  const run = await R.runEmailTracker(db, { sourceId: source.id });
  await new Promise((r) => setTimeout(r, 200));
  return run;
};
type CheckRow = { target_id: string | null; outcome: string; status_label: string; issue_fee_due: number };
const checksOf = (pid: string) => db.query<CheckRow>("SELECT target_id, outcome, status_label, issue_fee_due FROM permit_status_checks WHERE project_id = ? ORDER BY rowid", [pid]);
const correctionCount = (pid: string) => db.query<{ id: string }>("SELECT id FROM corrections WHERE project_id = ?", [pid]).length;

await check("e2e: a withdrawn utility application is a stop on the NEM target — no correction, nothing positive", async () => {
  const pid = mkProject("Withdrawn Probe", "11 Probe Ln");
  mkTarget(pid, "permit", "25-110001");
  const nem = mkTarget(pid, "nem", "APP-100002");
  const run = await deliver("PacifiCorp withdrawn", "11 Probe Ln");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.deepEqual(checksOf(pid).map((c) => [c.target_id, c.outcome, c.status_label]), [[nem, "needs_human_review", CLOSED]]);
  assert.equal(correctionCount(pid), 0);
  assert.equal(String(db.get<{ status: string }>("SELECT status FROM projects WHERE id = ?", [pid])!.status), "submitted");
});
await check("e2e: a utility 'Revision Needed' opens a correction on the NEM target, not the permit", async () => {
  const pid = mkProject("Revision Probe", "12 Probe Ln");
  mkTarget(pid, "permit", "25-110002");
  const nem = mkTarget(pid, "nem", "APP-100001");
  const run = await deliver("PacifiCorp revision", "12 Probe Ln");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.deepEqual(checksOf(pid).map((c) => [c.target_id, c.outcome]), [[nem, "correction_flagged"]]);
  assert.equal(correctionCount(pid), 1);
});
await check("e2e: an intake plan-review fee is a fee due on the permit target, never ready for issue", async () => {
  const pid = mkProject("Intake Probe", "13 Probe Ln");
  const permit = mkTarget(pid, "permit", "451-25-000001-STR");
  const run = await deliver("Accela intake fee", "13 Probe Ln");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.deepEqual(checksOf(pid).map((c) => [c.target_id, c.outcome, c.status_label, c.issue_fee_due]), [[permit, "waiting", "Fee requested", 1]]);
});
await check("e2e: a failed final inspection is a stop, and a corrections-upload receipt opens no second correction", async () => {
  const pid = mkProject("Inspect Probe", "14 Probe Ln");
  const permit = mkTarget(pid, "permit", "WEB0000-00001");
  const run = await deliver("Idaho DBS fail", "14 Probe Ln");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.deepEqual(checksOf(pid).map((c) => [c.target_id, c.outcome, c.status_label]), [[permit, "needs_human_review", STOP_NOTICE_LABELS.failed_inspection]]);

  const pid2 = mkProject("Accepted Probe", "15 Probe Ln");
  mkTarget(pid2, "permit", "5000001");
  const run2 = await deliver("Portland corrections accepted", "15 Probe Ln");
  assert.equal(run2.projectMatches, 1, JSON.stringify(run2));
  assert.equal(correctionCount(pid2), 0);
  assert.deepEqual(checksOf(pid2).map((c) => c.outcome), ["waiting"]);
});

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall notice-email checks passed");
process.exit(failures ? 1 : 0);
