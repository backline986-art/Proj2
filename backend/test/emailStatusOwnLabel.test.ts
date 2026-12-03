// THE EMAIL STATUS READER NEVER READS ITS OWN LABEL AS THE PORTAL'S STATUS (#497).
//
// emailStatusText used to open every email's reading text with "Email bucket: …", "Workflow: permit"
// and "Status: <bucket label>". Whitespace is collapsed before reading, so "permit Status: <label>"
// was taken as the portal's own stated status line and the label decided the reading: "Status
// update" cut at "date" to "Status up" (no rule: needs human review), "Permit approved/issued" read
// "approved" (Reviewed by AHJ). The bucket and workflow now travel as fields; only the sender's words
// and guard sentences (a correction / information request, the required action) are read.
//
// Every notice below is MADE UP (no real names, addresses or records).
//   1. MUST-PASS: a plain "received" email reads as waiting; "is now in review" reads as in review;
//      "Permit issued" reads as issued (and, from email, is held unconfirmed).
//   2. MUST-EXCLUDE: the body's own "Record Status: Approved" is still the stated status; a
//      correction worded "Revisions needed" still reads as a correction; a correction email quoting
//      an older withdrawal stays a correction; an information request that does not ask stays a
//      person's check; no reading text carries our own header lines.
//   3. End to end through the real runEmailTracker: an emailed "Permit issued" is never written as
//      issued, never moves the project, and drafts nothing to the client.
// Kill check: put the three header lines back in emailStatusText and section 1 fails.
//   npx tsx backend/test/emailStatusOwnLabel.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "email-own-label-"));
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
const { classifyMboxMessages, emailAsksForInformation, MBOX_RECEIPT_STATUS_LABEL } = await import("../src/knowledgeBase");
const { classifyPermitStatusText, extractStatedStatus, portalStatedStatus, UNCONFIRMED_READING_LABEL } = await import("../src/permitMonitor");

let failures = 0;
let passes = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); passes++; console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const FROM = "permits@agency.example.gov";
const mboxOf = (subject: string, body: string, from = FROM): string =>
  `From x@x Mon Jan 1 00:00:00 2026\nFrom: ${from}\nSubject: ${subject}\nDate: Mon, 1 Jun 2026 10:00:00 -0700\n\n${body}\n`;
const messageOf = async (subject: string, body: string) => {
  const { messages: [m] } = await classifyMboxMessages({ mboxText: mboxOf(subject, body), sourceLabel: "probe" });
  assert.ok(m, `no message for ${subject}`);
  return m;
};
/** The reading the email tracker takes, before provenance: the classifier on the email's reading text,
 *  on the email's own track. */
const readingOf = (m: Awaited<ReturnType<typeof messageOf>>) => {
  const text = R.emailStatusText(m);
  const read = classifyPermitStatusText(text, m.record.workflow === "nem" ? "nem" : "permit");
  return { text, bucket: m.record.type, workflow: m.record.workflow, label: m.record.statusLabel, outcome: read.outcome, statusLabel: read.statusLabel };
};

// The three must-pass notices. Each is a PERMIT-workflow email in an ordinary bucket (never the
// receipt branch, whose text never carried the label): that is where "permit Status: <label>" formed.
const RECEIVED = { subject: "Solar permit SOL-25-0007 update", body: "We have received your solar permit application. Log in to view." };
const IN_REVIEW = { subject: "Solar permit SOL-25-0007 update", body: "Your solar permit application is now in review." };
const ISSUED = { subject: "Permit SOL-25-0007 has been issued", body: "Your permit has been issued. Log in to download it." };

// ---------------------------------------------------------------------------------------------
// 1. MUST-PASS
// ---------------------------------------------------------------------------------------------
await check("MUST-PASS: a plain \"we have received your application\" reads as waiting / In review", async () => {
  const r = readingOf(await messageOf(RECEIVED.subject, RECEIVED.body));
  assert.deepEqual([r.bucket, r.workflow], ["status_update", "permit"], JSON.stringify(r));
  assert.notEqual(r.label, MBOX_RECEIPT_STATUS_LABEL, "must not take the receipt branch");
  assert.deepEqual([r.outcome, r.statusLabel], ["waiting", "In review"], r.text);
});
await check("MUST-PASS: \"is now in review\" reads as waiting / In review", async () => {
  const r = readingOf(await messageOf(IN_REVIEW.subject, IN_REVIEW.body));
  assert.deepEqual([r.bucket, r.workflow], ["status_update", "permit"], JSON.stringify(r));
  assert.notEqual(r.label, MBOX_RECEIPT_STATUS_LABEL, "must not take the receipt branch");
  assert.deepEqual([r.outcome, r.statusLabel], ["waiting", "In review"], r.text);
});
await check("MUST-PASS: none of our own lines (guard sentences included) is ever shown as the portal's stated status", async () => {
  for (const n of [RECEIVED, IN_REVIEW, ISSUED]) {
    const text = R.emailStatusText(await messageOf(n.subject, n.body));
    assert.equal(extractStatedStatus(text), "", text);
    assert.equal(portalStatedStatus(text), "", text);
  }
});
await check("MUST-PASS: \"Permit issued\" reads as issued (before provenance), not \"Reviewed by AHJ\"", async () => {
  const r = readingOf(await messageOf(ISSUED.subject, ISSUED.body));
  assert.deepEqual([r.bucket, r.workflow], ["permit_approval", "permit"], JSON.stringify(r));
  assert.deepEqual([r.outcome, r.statusLabel], ["issued", "Permit issued"], r.text);
});
// A status email that ASKS or WARNS goes to a person, never "In review" (Helm's review of PR #523).
await check("MUST-PASS (to a person): a status email warning of withdrawal or saying action is required is never \"In review\"", async () => {
  for (const body of [
    "Your solar permit is in review. If no response is received within 30 days the application will be considered withdrawn.",
    "Your solar permit application was routed to plan review. Action is required from you in the portal before review can continue.",
    "Your solar permit application is in review. A response is required within 14 days.",
    "Your solar permit application is in review and awaiting applicant.",
  ]) {
    const r = readingOf(await messageOf("Solar permit SOL-25-0007 update", body));
    assert.deepEqual([r.bucket, r.workflow], ["status_update", "permit"], `${body} -> ${JSON.stringify(r)}`);
    assert.equal(r.outcome, "needs_human_review", `${body} -> ${JSON.stringify(r)}`);
    assert.notEqual(r.statusLabel, "In review", body);
  }
});
await check("MUST-PASS: \"Your application is under review.\" alone still reads as In review", async () => {
  const r = readingOf(await messageOf("Solar permit SOL-25-0007 update", "Your application is under review."));
  assert.deepEqual([r.bucket, r.workflow], ["status_update", "permit"], JSON.stringify(r));
  assert.deepEqual([r.outcome, r.statusLabel], ["waiting", "In review"], r.text);
});
await check("MUST-EXCLUDE: a warning only in quoted history does not hold a plain status email", async () => {
  const r = readingOf(await messageOf("RE: Solar permit SOL-25-0007 update",
    "Your application is under review.\n\nOn Mon, Jun 1, 2026 Permits wrote:\n> Action is required from you in the portal.\n"));
  assert.equal(r.bucket, "status_update", JSON.stringify(r));
  assert.deepEqual([r.outcome, r.statusLabel], ["waiting", "In review"], r.text);
});
await check("MUST-PASS (NEM workflow): a utility's \"is now in review\" reads as waiting / In review on the NEM track", async () => {
  const r = readingOf(await messageOf("Interconnection application APP-100010 update", "Your interconnection application is now in review."));
  assert.deepEqual([r.bucket, r.workflow], ["status_update", "nem"], JSON.stringify(r));
  assert.doesNotMatch(r.text, /^(?:Email bucket|Workflow|Status):/im, r.text);
  assert.deepEqual([r.outcome, r.statusLabel], ["waiting", "In review"], r.text);
});

// An acknowledgement that the agency RECEIVED the information it asked for is not a new request.
const ACKNOWLEDGEMENTS = [
  "We received the information requested for your solar permit. It is in review.",
  "Thank you for the additional information. Your solar permit application is in review.",
  "The additional information requested has been received. Your solar permit application is in review.",
  "We have received the additional information for your solar permit. It is now in review.",
];
await check("MUST-PASS: an email acknowledging the requested information reads as waiting / In review, never a correction", async () => {
  for (const body of ACKNOWLEDGEMENTS) {
    const r = readingOf(await messageOf("Solar permit SOL-25-0007 update", body));
    assert.notEqual(r.outcome, "correction_flagged", `${body} -> ${JSON.stringify(r)}`);
    // An acknowledgement the bucket files as an information request (its loose words: "additional
    // information") asks nothing, so the unasked-request guard sends it to a person — never a correction.
    if (r.bucket === "missing_info_request") assert.equal(r.outcome, "needs_human_review", `${body} -> ${JSON.stringify(r)}`);
    else assert.deepEqual([r.outcome, r.statusLabel], ["waiting", "In review"], `${body} -> ${JSON.stringify(r)}`);
  }
});
await check("MUST-PASS: the same acknowledgements, as plain text, read as waiting on either track", () => {
  for (const body of ACKNOWLEDGEMENTS) {
    for (const track of ["permit", "nem"] as const) {
      const r = classifyPermitStatusText(body, track);
      assert.deepEqual([r.outcome, r.statusLabel], ["waiting", "In review"], `${track}: ${body}`);
    }
  }
});

// ---------------------------------------------------------------------------------------------
// 2. MUST-EXCLUDE
// ---------------------------------------------------------------------------------------------
await check("MUST-EXCLUDE: a real request for information is still a correction (email and plain text)", async () => {
  for (const body of [
    "Additional information is requested: please provide the panel schedule for your solar permit.",
    "We received your plans and additional information is required for your solar permit.",
    "We received your solar permit application. Additional information requested: the structural letter.",
    "Information requested: provide the inverter spec sheet for your solar permit.",
  ]) {
    const r = readingOf(await messageOf("Solar permit SOL-25-0007", body));
    assert.equal(r.outcome, "correction_flagged", `${body} -> ${JSON.stringify(r)}`);
    assert.equal(classifyPermitStatusText(body, "permit").outcome, "correction_flagged", `plain: ${body}`);
  }
  // A portal's bare stated status is untouched.
  assert.equal(classifyPermitStatusText("Additional Information Requested", "permit").outcome, "correction_flagged");
  assert.equal(classifyPermitStatusText("Record Status: Additional Info Requested Expiration Date: 03/16/2027", "permit").outcome, "correction_flagged");
  // Only information phrases are excused: received corrections are read as they always were.
  assert.equal(classifyPermitStatusText("We received your corrections; review comments are attached.", "permit").outcome, "correction_flagged");
});
await check("MUST-EXCLUDE: the ask test agrees — an acknowledgement asks nothing, a request still asks", () => {
  for (const body of ACKNOWLEDGEMENTS) assert.equal(emailAsksForInformation(body), false, body);
  assert.equal(emailAsksForInformation("Additional information is requested: please provide the panel schedule."), true);
  assert.equal(emailAsksForInformation("We received your plans. Additional information is required."), true);
});
// ---------------------------------------------------------------------------------------------
await check("MUST-EXCLUDE: no reading text carries our own header lines (bucket, workflow, bucket label as a status)", async () => {
  for (const [s, b] of [
    [RECEIVED.subject, RECEIVED.body], [IN_REVIEW.subject, IN_REVIEW.body], [ISSUED.subject, ISSUED.body],
    ["Solar permit SOL-25-0007 status update", "Your solar permit status has changed. Log in to view."],
    ["Solar permit SOL-25-0007", "Revisions needed on sheet E-1 for your solar permit."],
  ] as const) {
    const m = await messageOf(s, b);
    const text = R.emailStatusText(m);
    assert.doesNotMatch(text, /^(?:Email bucket|Workflow|Status):/im, text);
    assert.ok(!text.includes(`Status: ${m.record.statusLabel}`), text);
  }
});
await check("MUST-EXCLUDE: the body's own \"Record Status: Approved\" is still read as the stated status", async () => {
  const r = readingOf(await messageOf("Solar permit SOL-25-0007", "Record Status: Approved Expiration Date: 03/16/2027"));
  assert.equal(r.workflow, "permit", JSON.stringify(r));
  assert.equal(extractStatedStatus(r.text), "Approved", r.text);
  assert.equal(r.outcome, "reviewed_by_ahj", r.text);
});
await check("MUST-EXCLUDE: a correction worded without a correction-rule word (\"Revisions needed\") still reads as a correction", async () => {
  const r = readingOf(await messageOf("Solar permit SOL-25-0007", "Revisions needed on sheet E-1 for your solar permit."));
  assert.deepEqual([r.bucket, r.workflow], ["permit_correction", "permit"], JSON.stringify(r));
  assert.deepEqual([r.outcome, r.statusLabel], ["correction_flagged", "Correction flagged"], r.text);
});
await check("MUST-EXCLUDE: a correction email quoting an older withdrawal stays a correction, never a stop", async () => {
  const r = readingOf(await messageOf("RE: Solar permit SOL-25-0007",
    "Corrections are required on sheet E-1. Please resubmit.\n\nOn Mon, Jun 1, 2026 Permits wrote:\n> Your application has been withdrawn.\n"));
  assert.equal(r.bucket, "permit_correction", JSON.stringify(r));
  assert.equal(r.outcome, "correction_flagged", r.text);
});
await check("MUST-EXCLUDE: a status email quoting an older withdrawal is not read as a stop (the bucket is the one answer on stops)", async () => {
  const r = readingOf(await messageOf("RE: Solar permit SOL-25-0007",
    "Your solar permit application is now in review.\n\nOn Mon, Jun 1, 2026 Permits wrote:\n> Your application has been withdrawn.\n"));
  assert.deepEqual([r.bucket, r.workflow], ["status_update", "permit"], JSON.stringify(r));
  assert.deepEqual([r.outcome, r.statusLabel], ["waiting", "In review"], r.text);
});
await check("MUST-EXCLUDE: an information-request email that does not ask is read by its subject alone (a person's check, no correction)", async () => {
  const r = readingOf(await messageOf("Solar permit SOL-25-0007", "If additional information is required, we will contact you. Missing items can delay the permit."));
  assert.deepEqual([r.bucket, r.workflow], ["missing_info_request", "permit"], JSON.stringify(r));
  assert.match(r.text, /^Subject: /m, r.text);
  assert.doesNotMatch(r.text, /^Agency request:/m, r.text);
  assert.equal(r.outcome, "needs_human_review", r.text);
});
await check("MUST-EXCLUDE: an information request that asks still reads as a correction (the agency-request guard)", async () => {
  const r = readingOf(await messageOf("Solar permit SOL-25-0007", "Please upload the signed owner authorization form for your solar permit."));
  assert.deepEqual([r.bucket, r.workflow], ["missing_info_request", "permit"], JSON.stringify(r));
  assert.match(r.text, /^Agency request: additional information requested\./m, r.text);
  assert.equal(r.outcome, "correction_flagged", r.text);
});

// ---------------------------------------------------------------------------------------------
// 3. End to end: an emailed positive reading is never written or sent to the client.
// ---------------------------------------------------------------------------------------------
const db = await openDatabase();
const clientId = createClient(db, { companyName: "Probe Solar", businessEmail: "ops@probe.test", updatesInbox: "ops@probe.test" } as never).id;
let seq = 0;
const mkProject = (owner: string, street: string): string => {
  const pid = R.createProject(db, {
    owner, state: "OR", dcKw: "8.4", acKw: "7.7", permitPath: "prescriptive",
    street, city: "Sampletown", zip: "97000", ahj: "City of Sampletown", utility: "Example Power",
  } as never).project.id;
  db.run("UPDATE projects SET client_id = ?, status = 'submitted' WHERE id = ?", [clientId, pid]);
  return pid;
};
const mkTarget = (pid: string, app: string): string =>
  R.createPermitCheckTarget(db, pid, {
    targetType: "permit", permitType: "building", jurisdiction: "City of Sampletown", portalName: "X", portalUrl: "", applicationNumber: app,
  } as never).permitCheckTargets.find((t: { applicationNumber?: string }) => t.applicationNumber === app)!.id;
const deliver = async (subject: string, body: string, street: string) => {
  const file = path.join(tmp, `m${++seq}.mbox`);
  fs.writeFileSync(file, mboxOf(subject, `${body}\nService address: ${street}, Sampletown, OR 97000`));
  const label = path.basename(file);
  const source = R.configureEmailTrackingSource(db, { filePath: file, label }).sources.find((s) => s.label === label)!;
  const run = await R.runEmailTracker(db, { sourceId: source.id });
  await new Promise((r) => setTimeout(r, 200));
  return run;
};
type CheckRow = { target_id: string | null; outcome: string; status_label: string; raw_status_text: string };
const checksOf = (pid: string) => db.query<CheckRow>("SELECT target_id, outcome, status_label, raw_status_text FROM permit_status_checks WHERE project_id = ? ORDER BY rowid", [pid]);
const clientNotes = (pid: string): string[] => db.query<{ body: string }>("SELECT body FROM project_notes WHERE project_id = ? AND note_type = 'client_update'", [pid]).map((n) => n.body);
const projectStatus = (pid: string): string => String(db.get<{ status: string }>("SELECT status FROM projects WHERE id = ?", [pid])!.status);
const targetRow = (tid: string) => db.get<{ latest_outcome: string; latest_status_label: string }>("SELECT latest_outcome, latest_status_label FROM permit_check_targets WHERE id = ?", [tid])!;

await check("e2e: an emailed \"Permit issued\" is held unconfirmed — no issued row, project unchanged, nothing drafted to the client", async () => {
  const pid = mkProject("Issued Probe", "21 Example Ln");
  const tid = mkTarget(pid, "SOL-25-0007");
  const run = await deliver(ISSUED.subject, ISSUED.body, "21 Example Ln");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  const rows = checksOf(pid);
  assert.deepEqual(rows.map((c) => [c.target_id, c.outcome, c.status_label]), [[tid, "needs_human_review", UNCONFIRMED_READING_LABEL]]);
  // The stored text is the sender's words, and today's rules still read it as the issuance it reports.
  assert.equal(classifyPermitStatusText(rows[0].raw_status_text, "permit").outcome, "issued", rows[0].raw_status_text);
  assert.deepEqual([targetRow(tid).latest_outcome, targetRow(tid).latest_status_label], ["needs_human_review", UNCONFIRMED_READING_LABEL]);
  assert.equal(projectStatus(pid), "submitted");
  // Nothing at all is drafted to the client for an unconfirmed reading.
  assert.deepEqual(clientNotes(pid), []);
});
await check("e2e: an emailed \"we have received your application\" is recorded as waiting / In review on the permit target", async () => {
  const pid = mkProject("Received Probe", "22 Example Ln");
  const tid = mkTarget(pid, "SOL-25-0008");
  // This job's OWN record number in the subject: the shared RECEIVED subject names SOL-25-0007, the
  // job above's — an email carrying one job's record number beside another's street line is now held
  // for a person (#475 / #476), not guessed onto the street line's job.
  const run = await deliver(RECEIVED.subject.replace("SOL-25-0007", "SOL-25-0008"), RECEIVED.body, "22 Example Ln");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.deepEqual(checksOf(pid).map((c) => [c.target_id, c.outcome, c.status_label]), [[tid, "waiting", "In review"]]);
  assert.equal(projectStatus(pid), "submitted");
});

console.log(failures ? `\n${failures} of ${passes + failures} email own-label check(s) FAILED` : `\nAll ${passes} of ${passes} email own-label checks passed`);
process.exit(failures ? 1 : 0);
