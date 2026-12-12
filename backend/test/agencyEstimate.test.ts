// HOW LONG AN AGENCY USUALLY TAKES, WITH ITS BASIS (#507; owner ruling 2026-12-03: a client sees an
// expected range only from five or more of Keelix's own timed records for that agency, otherwise
// "no estimate yet"; staff see the rough guess as a labelled prior; agency email dates may time it).
//
//   MUST-PASS
//     P1 an agency with 5 records shows its own median, 9-in-10 and count, to staff and to the client;
//     P2 an agency with 2 shows the prior, labelled, to staff; the client reads "no estimate yet";
//     P3 a correction round is reported separately from first review;
//     P4 an agency email's own date stops the clock (the reading came from that email).
//   MUST-EXCLUDE
//     X1 a state average (another agency in the same state) is never shown as this agency's figure;
//     X2 an up-front plan-review fee notice ("fees due") does not stop the clock as an approval;
//     X3 a record with an approval but no start contributes no duration;
//     X4 an inspection notice with no stated result is not a pass (no sample, no milestone).
//   HELD-OUT: the prior an agency sees is built only from OTHER agencies; its own records never
//     enter it, so it is an out-of-sample guess.
//   KILL CHECK: set CLIENT_ESTIMATE_MIN_RECORDS to 2 and P2 fails (the 2-record agency is quoted).
// All data is invented.  npx tsx backend/test/agencyEstimate.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agency-estimate-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.PORTAL_AUTOSEED = "0";
process.env.CLIENT_NOTIFICATIONS = "off";
for (const k of ["BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "AHJ_FORM_RESEARCH", "FEE_RESEARCH", "PORTAL_URL_RESEARCH", "RUN_TRIAGE"]) process.env[k] = "off";
for (const k of ["SMTP_HOST", "ANTHROPIC_API_KEY"]) delete process.env[k];

const { openDatabase } = await import("../src/db");
const R = await import("../src/repository");
const kb = await import("../src/knowledgeBase");
const est = await import("../src/agencyEstimate");
const { buildClientTimeline } = await import("../src/clientTimeline");
const db = await openDatabase();

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const DAY = 86_400_000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const UTILITY = "Example Power";

function makeProject(owner: string, ahj: string, state = "OR"): string {
  return R.createProject(db, {
    owner, street: "1 Test St", city: ahj, state, zip: "97000", ahj, utility: UTILITY, dcKw: "5", acKw: "4",
  } as never).project.id;
}
function seedSubmission(projectId: string, permitType: string, submittedAt: string | null): void {
  db.run(
    `INSERT INTO submissions (id, project_id, submission_type, permit_type, status, submitted_at, created_at)
     VALUES (?, ?, 'permit', ?, 'submitted', ?, ?)`,
    [`sub-${Math.random().toString(36).slice(2, 10)}`, projectId, permitType, submittedAt, submittedAt || iso(30 * DAY)],
  );
}
const samplesOf = (pid: string) =>
  db.query<{ milestone: string; days: number; end_at: string }>("SELECT milestone, days, end_at FROM permit_timeline_samples WHERE project_id = ? ORDER BY milestone", [pid]);

/** Timed records for an agency, through the REAL write path: a filing N days ago, read in review,
 *  then read issued now. */
async function timedFiling(ahj: string, daysAgo: number, state = "OR", via: "issued" | "correction" = "issued"): Promise<string> {
  const pid = makeProject(`${ahj} ${daysAgo} ${Math.random().toString(36).slice(2, 6)}`, ahj, state);
  seedSubmission(pid, "combo", iso(daysAgo * DAY));
  const t = R.createPermitCheckTarget(db, pid, { jurisdiction: ahj, applicationNumber: `APP-${Math.random().toString(36).slice(2, 8)}`, permitType: "combo" })
    .permitCheckTargets.find((x) => x.targetType === "permit")!;
  await R.recordPermitStatusCheck(db, pid, { targetId: t.id, source: "manual", rawStatusText: "Plan review in progress." });
  await R.recordPermitStatusCheck(db, pid, { targetId: t.id, source: "manual", rawStatusText: via === "issued"
    ? "Permit issued. Download permit card." : "Review comments: correction required, revise and resubmit." });
  return pid;
}
const turnaround = (ahj: string, state = "OR") => est.agencyTurnaround(db, { nem: false, state, agency: ahj, utility: UTILITY });

// Five records for Busytown (2, 3, 4, 6, 20 days), two for Quietville (1, 9), five for a THIRD
// agency in Quietville's own state (Statewide average bait, 40..44 days), five for one elsewhere.
for (const d of [2, 3, 4, 6, 20]) await timedFiling("Busytown", d);
for (const d of [1, 9]) await timedFiling("Quietville", d);
for (const d of [40, 41, 42, 43, 44]) await timedFiling("Neighbortown", d);
for (const d of [10, 11, 12, 13, 14]) await timedFiling("Fartown", d, "ID");

await check("SETUP: the real write path wrote one issued sample per timed filing", () => {
  const n = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM permit_timeline_samples WHERE milestone = 'issued'")!.n;
  assert.equal(n, 17);
});

// ── MUST-PASS ───────────────────────────────────────────────────────────────────────────────
await check("P1 an agency with 5 records shows its own median, 9-in-10 and count", () => {
  const t = turnaround("Busytown");
  assert.equal(t.basis, "own");
  assert.equal(t.clientMayQuote, true);
  assert.equal(t.firstReview?.count, 5);
  assert.ok(Math.abs(t.firstReview!.medianDays - 4) <= 0.15, JSON.stringify(t.firstReview));
  assert.ok(Math.abs(t.firstReview!.nineInTenDays - 20) <= 0.15, JSON.stringify(t.firstReview));
  assert.equal(t.prior, null, "an agency with its own figure carries no prior");
  assert.match(est.turnaroundStaffLine(t), /^First review: median 4 days, 9 in 10 within 20 \(5 records\)/);
});
await check("P1 …and the client's current review step shows it, with the 9-in-10 figure and count", async () => {
  const pid = makeProject("Client Busy", "Busytown");
  seedSubmission(pid, "combo", iso(3 * DAY));
  const tgt = R.createPermitCheckTarget(db, pid, { jurisdiction: "Busytown", applicationNumber: "APP-CB1", permitType: "combo" })
    .permitCheckTargets.find((x) => x.targetType === "permit")!;
  await R.recordPermitStatusCheck(db, pid, { targetId: tgt.id, source: "manual", rawStatusText: "Plan review in progress." });
  const tl = buildClientTimeline(db, R.getProjectDetail(db, pid).project);
  const step = tl.steps.find((s) => s.key === "permit_issued")!;
  assert.equal(step.state, "current", JSON.stringify(step));
  assert.equal(step.typicalDays, 4, JSON.stringify(step));
  assert.equal(step.typicalNineInTenDays, 20, JSON.stringify(step));
  assert.equal(step.typicalRecordCount, 5, JSON.stringify(step));
  assert.equal(step.noEstimateYet, false);
});
await check("P2 an agency with 2 records shows the prior, labelled, to staff", () => {
  const t = turnaround("Quietville");
  assert.equal(t.basis, "prior");
  assert.equal(t.clientMayQuote, false);
  assert.equal(t.firstReview?.count, 2, "its own two records are still shown to staff, as too few");
  assert.ok(t.prior, JSON.stringify(t));
  assert.equal(t.prior!.agencies, 3, "the prior is the three OTHER agencies with five records each");
  const line = est.turnaroundStaffLine(t);
  assert.match(line, /Own records too few for clients \(2 of 5\)/, line);
  assert.match(line, /Prior, not this agency's own/, line);
});
await check("P2 …and the client reads 'no estimate yet', never the prior or the two records", async () => {
  const pid = makeProject("Client Quiet", "Quietville");
  seedSubmission(pid, "combo", iso(3 * DAY));
  const tgt = R.createPermitCheckTarget(db, pid, { jurisdiction: "Quietville", applicationNumber: "APP-CQ1", permitType: "combo" })
    .permitCheckTargets.find((x) => x.targetType === "permit")!;
  await R.recordPermitStatusCheck(db, pid, { targetId: tgt.id, source: "manual", rawStatusText: "Plan review in progress." });
  const step = buildClientTimeline(db, R.getProjectDetail(db, pid).project).steps.find((s) => s.key === "permit_issued")!;
  assert.equal(step.state, "current");
  assert.equal(step.typicalDays, null, JSON.stringify(step));
  assert.equal(step.typicalNineInTenDays, null);
  assert.equal(step.noEstimateYet, true);
});
await check("P3 a correction round is reported apart from first review", async () => {
  for (const d of [5, 7]) await timedFiling("Busytown", d, "OR", "correction");
  const t = turnaround("Busytown");
  assert.equal(t.firstReview?.count, 5, "the correction rounds did not enter first review");
  assert.equal(t.correctionRound?.count, 2, JSON.stringify(t.correctionRound));
  assert.ok(Math.abs(t.correctionRound!.medianDays - 6) <= 0.15, JSON.stringify(t.correctionRound));
  assert.match(est.turnaroundStaffLine(t), /To a correction: median 6 days/);
});
await check("P4 an agency email's own date stops the clock, not when the inbox was read", async () => {
  const pid = makeProject("Email Dated", "Maildale");
  seedSubmission(pid, "combo", iso(10 * DAY));
  const t = R.createPermitCheckTarget(db, pid, { jurisdiction: "Maildale", applicationNumber: "APP-EM1", permitType: "combo" })
    .permitCheckTargets.find((x) => x.targetType === "permit")!;
  await R.recordPermitStatusCheck(db, pid, { targetId: t.id, source: "manual", rawStatusText: "Plan review in progress." });
  // The correction email was SENT 4 days after filing; Keelix reads it today (6 days later).
  await R.recordPermitStatusCheck(db, pid, { targetId: t.id, source: "email", rawStatusText: "Agency request: corrections requested.", noticedAt: iso(6 * DAY) });
  const s = samplesOf(pid).find((x) => x.milestone === "correction_flagged");
  assert.ok(s, JSON.stringify(samplesOf(pid)));
  assert.ok(Math.abs(s!.days - 4) <= 0.15, `timed from the email's date (4 days), got ${s!.days}`);
});
await check("P4 …a date outside filing-to-reading keeps the reading's time", async () => {
  const pid = makeProject("Email Odd", "Maildale");
  seedSubmission(pid, "combo", iso(10 * DAY));
  const t = R.createPermitCheckTarget(db, pid, { jurisdiction: "Maildale", applicationNumber: "APP-EM2", permitType: "combo" })
    .permitCheckTargets.find((x) => x.targetType === "permit")!;
  await R.recordPermitStatusCheck(db, pid, { targetId: t.id, source: "manual", rawStatusText: "Plan review in progress." });
  await R.recordPermitStatusCheck(db, pid, { targetId: t.id, source: "email", rawStatusText: "Agency request: corrections requested.", noticedAt: iso(20 * DAY) });
  const s = samplesOf(pid).find((x) => x.milestone === "correction_flagged");
  assert.ok(s && Math.abs(s.days - 10) <= 0.15, JSON.stringify(samplesOf(pid)));
});

// ── MUST-EXCLUDE ────────────────────────────────────────────────────────────────────────────
await check("X1 a state average is never this agency's figure (Neighbortown's 42 days is not Quietville's)", () => {
  const t = turnaround("Quietville");
  assert.notEqual(t.basis, "own");
  assert.ok(!t.firstReview || t.firstReview.count === 2, JSON.stringify(t.firstReview));
  assert.ok(t.firstReview!.medianDays < 10, "its own figure is its own two records, not the state's");
  // And nothing reads a fuzzy or state-level row: an agency with NO records has no own figure at all.
  const none = turnaround("Nowhereville");
  assert.equal(none.firstReview, null);
  assert.equal(none.clientMayQuote, false);
});
await check("X2 an up-front plan-review fee notice does not stop the clock as an approval", async () => {
  const pid = makeProject("Fee Upfront", "Feeburg");
  seedSubmission(pid, "combo", iso(5 * DAY));
  const t = R.createPermitCheckTarget(db, pid, { jurisdiction: "Feeburg", applicationNumber: "APP-FE1", permitType: "combo" })
    .permitCheckTargets.find((x) => x.targetType === "permit")!;
  await R.recordPermitStatusCheck(db, pid, { targetId: t.id, source: "manual", rawStatusText: "Application received. Intake in progress." });
  const fee = await R.recordPermitStatusCheck(db, pid, { targetId: t.id, source: "manual", rawStatusText: "Plan review fees due. Pay fees online to begin review." });
  assert.equal(fee.permitStatusChecks[0]?.outcome, "ready_for_issue", "SETUP: the classifier reads the fee notice as ready_for_issue");
  assert.deepEqual(samplesOf(pid), [], "the fee notice wrote a 'reviewed' sample");
  // A real ready-to-issue reading still stops the clock.
  await R.recordPermitStatusCheck(db, pid, { targetId: t.id, source: "manual", rawStatusText: "Ready to issue. Issuance fees due." });
  assert.deepEqual(samplesOf(pid).map((s) => s.milestone), ["reviewed"]);
});
await check("X3 a record with an approval but no start contributes no duration", async () => {
  const pid = makeProject("No Start", "Busytown");
  seedSubmission(pid, "combo", null);
  const t = R.createPermitCheckTarget(db, pid, { jurisdiction: "Busytown", applicationNumber: "APP-NS1", permitType: "combo" })
    .permitCheckTargets.find((x) => x.targetType === "permit")!;
  await R.recordPermitStatusCheck(db, pid, { targetId: t.id, source: "manual", rawStatusText: "Plan review in progress." });
  await R.recordPermitStatusCheck(db, pid, { targetId: t.id, source: "manual", rawStatusText: "Permit issued. Download permit card." });
  assert.deepEqual(samplesOf(pid), []);
  assert.equal(turnaround("Busytown").firstReview?.count, 5);
});
await check("X4 an inspection notice with no stated result is not a pass", async () => {
  const pid = makeProject("Inspect", "Busytown");
  seedSubmission(pid, "combo", iso(30 * DAY));
  const t = R.createPermitCheckTarget(db, pid, { jurisdiction: "Busytown", applicationNumber: "APP-IN1", permitType: "combo" })
    .permitCheckTargets.find((x) => x.targetType === "permit")!;
  await R.recordPermitStatusCheck(db, pid, { targetId: t.id, source: "manual", rawStatusText: "Plan review in progress." });
  await R.recordPermitStatusCheck(db, pid, { targetId: t.id, source: "manual", rawStatusText: "Final inspection scheduled for Tuesday." });
  assert.deepEqual(samplesOf(pid), []);
});

// ── HELD-OUT ────────────────────────────────────────────────────────────────────────────────
await check("HELD-OUT the prior never contains the agency's own records", async () => {
  // Quietville's prior is the median of the three OTHER agencies' medians (Busytown 4, Neighbortown
  // 42, Fartown 12), never its own 1 and 9.
  const t = turnaround("Quietville");
  assert.ok(Math.abs(t.prior!.typicalDays - 12) <= 0.15, JSON.stringify(t.prior));
  // An agency in a state no other timed agency is in still gets only other states' figures.
  for (const d of [3, 3]) await timedFiling("Lonetown", d, "NV");
  const lone = turnaround("Lonetown", "NV");
  assert.equal(lone.basis, "prior");
  assert.equal(lone.prior!.agencies, 3, JSON.stringify(lone.prior));
});

// ── Staff view on the knowledge-base route ──────────────────────────────────────────────────
await check("the knowledge base carries each row's basis and line for staff", () => {
  const busyKey = kb.knowledgeProfileKey({ state: "OR", ahj: "Busytown", utility: UTILITY });
  const quietKey = kb.knowledgeProfileKey({ state: "OR", ahj: "Quietville", utility: UTILITY });
  const profiles = R.getKnowledgeBase(db).profiles;
  const busy = profiles.find((p) => p.profileKey === busyKey);
  const quiet = profiles.find((p) => p.profileKey === quietKey);
  assert.equal(busy?.turnaround?.basis, "own", JSON.stringify(busy?.turnaround));
  assert.equal(quiet?.turnaround?.basis, "prior", JSON.stringify(quiet?.turnaround));
  assert.match(String(quiet?.turnaroundLine), /Prior, not this agency's own/);
});

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall agency-estimate checks passed");
process.exit(failures ? 1 : 0);
