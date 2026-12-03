// ESTIMATES BEFORE KEELIX HAS FIVE OF ITS OWN FILINGS (#507 follow-up; Seamus 2026-12-03: "we can
// use historical data too, or find some way to get estimated times prior").
//
//   PAST FILINGS (from the imported mailbox, through the real importMboxKnowledge)
//     H1 an agency's past filings (receipt, then approval, per job address) count toward its five,
//        and the count of past ones is shown to staff and to the client;
//     H2 an approval with no receipt before it gives no duration;
//     H3 a fee notice is not an approval;
//     H4 a correction from mail is a correction round, apart from first review;
//     H5 another agency's mail (another name, or the same name in another state) never counts;
//     H6 a job Keelix itself timed is not counted again from its mail.
//   WHAT THE AGENCY SAYS (the permit-process / utility lookup's cited review time)
//     S1 an official page's stated time (government host, tier official) is shown to the client as
//        the agency's words when there is no figure, and to staff;
//     S2 a seeded (model-only) answer is never shown; an "official" tier on a non-government host is
//        not trusted; a person-verified row is;
//     S3 once the agency has five records, the client sees the figure and not the stated time;
//     S4 a utility's stated time is shown when a person verified the lookup, never from a seeded one.
//   KILL CHECKS: drop addPastFilings → H1 fails; treat every first notice as clean → C2 fails;
//   drop the official / verified gate → S2 fails.
// All data is invented.  npx tsx backend/test/agencyEstimatePrior.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agency-prior-"));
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
const { permitProcessKey } = await import("../src/permitProcess");
const { utilityFilingKey } = await import("../src/utilityFilingLookup");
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
const AGENCY = "Pastville";

let n = 0;
/** One invented agency notice, dated `daysAgo`, about the job at `street`. */
const notice = (daysAgo: number, subject: string, body: string, street: string): string => {
  n += 1;
  const date = new Date(Date.now() - daysAgo * DAY).toUTCString().replace("GMT", "+0000");
  return `From x@x Mon Jun 01 00:00:00 2026\nFrom: Permits <permits@pastville.example.gov>\nTo: ops@probe.test\nSubject: ${subject}\nDate: ${date}\nMessage-ID: <p${n}@example.test>\n\n${body}\nService address: ${street}\n`;
};
const RECEIPT = ["Solar permit application received", "Your solar permit application has been received and will be reviewed in order."];
const APPROVED = ["Solar permit approved", "Your solar permit has been approved and issued. Download the permit card from the portal."];
const CORRECTION = ["Corrections required on your solar permit", "Corrections are required. Please revise the site plan to show the fire setbacks and resubmit."];
const FEE = ["Solar permit fees due", "Plan review fees are due for your solar permit. Pay online."];

async function importMail(mbox: string, state = "OR", ahj = AGENCY): Promise<void> {
  await kb.importMboxKnowledge(db, { orgId: "default", mboxText: mbox, sourceLabel: `past-${++n}.mbox`, defaultState: state, defaultAhj: ahj });
}
const turnaround = (agency = AGENCY, state = "OR") => est.agencyTurnaround(db, { nem: false, state, agency, utility: UTILITY });

function makeProject(owner: string, ahj: string, street = "1 Test St"): string {
  return R.createProject(db, { owner, street, city: ahj, state: "OR", zip: "97000", ahj, utility: UTILITY, dcKw: "5", acKw: "4" } as never).project.id;
}
async function currentPermitStep(ahj: string) {
  const pid = makeProject(`Client ${ahj} ${++n}`, ahj, `${n} Client Rd`);
  db.run(`INSERT INTO submissions (id, project_id, submission_type, permit_type, status, submitted_at, created_at) VALUES (?, ?, 'permit', 'combo', 'submitted', ?, ?)`,
    [`sub-c${n}`, pid, iso(2 * DAY), iso(2 * DAY)]);
  const t = R.createPermitCheckTarget(db, pid, { jurisdiction: ahj, applicationNumber: `APP-C${n}`, permitType: "combo" }).permitCheckTargets.find((x) => x.targetType === "permit")!;
  await R.recordPermitStatusCheck(db, pid, { targetId: t.id, source: "manual", rawStatusText: "Plan review in progress." });
  return buildClientTimeline(db, R.getProjectDetail(db, pid).project).steps.find((s) => s.key === "permit_issued")!;
}

// ── PAST FILINGS ────────────────────────────────────────────────────────────────────────────
// Four past jobs at Pastville: received, then approved 3 / 5 / 7 / 9 days later.
const threads: Array<[string, number]> = [["11 Elm St", 3], ["12 Elm St", 5], ["13 Elm St", 7], ["14 Elm St", 9]];
await importMail(threads.flatMap(([street, d]) => [notice(100, RECEIPT[0], RECEIPT[1], street), notice(100 - d, APPROVED[0], APPROVED[1], street)]).join("\n"));

await check("SETUP: the import kept the receipts and approvals with an address hash", () => {
  const rows = db.query<{ bucket: string; project_address_hash: string }>("SELECT bucket, project_address_hash FROM mbox_learning_records");
  assert.equal(rows.filter((r) => r.bucket === "status_update" && r.project_address_hash).length, 4, JSON.stringify(rows));
  assert.equal(rows.filter((r) => r.bucket === "permit_approval" && r.project_address_hash).length, 4, JSON.stringify(rows));
});
await check("H1 four past filings are the agency's records, too few alone (4 of 5), and labelled", () => {
  const t = turnaround();
  assert.equal(t.firstReview?.count, 4, JSON.stringify(t));
  assert.equal(t.pastFilings.firstReview, 4);
  assert.equal(t.clientMayQuote, false);
  assert.match(est.turnaroundStaffLine(t), /4 records, 4 from past filings in the mailbox/);
});
await check("H1 …one Keelix filing makes five: the client is quoted, and told 4 are past records", async () => {
  const pid = makeProject("Keelix Own", AGENCY, "99 Keelix Way");
  db.run(`INSERT INTO submissions (id, project_id, submission_type, permit_type, status, submitted_at, created_at) VALUES ('sub-own', ?, 'permit', 'combo', 'submitted', ?, ?)`, [pid, iso(6 * DAY), iso(6 * DAY)]);
  const t = R.createPermitCheckTarget(db, pid, { jurisdiction: AGENCY, applicationNumber: "APP-OWN", permitType: "combo" }).permitCheckTargets.find((x) => x.targetType === "permit")!;
  await R.recordPermitStatusCheck(db, pid, { targetId: t.id, source: "manual", rawStatusText: "Plan review in progress." });
  await R.recordPermitStatusCheck(db, pid, { targetId: t.id, source: "manual", rawStatusText: "Permit issued. Download permit card." });
  const fig = turnaround();
  assert.equal(fig.firstReview?.count, 5, JSON.stringify(fig));
  assert.equal(fig.clientMayQuote, true);
  const step = await currentPermitStep(AGENCY);
  assert.equal(step.typicalDays, 6, JSON.stringify(step));
  assert.equal(step.typicalRecordCount, 5);
  assert.equal(step.typicalPastFilingCount, 4);
});
await check("H2 an approval with no receipt before it gives no duration", async () => {
  await importMail(notice(50, APPROVED[0], APPROVED[1], "21 Oak St"));
  assert.equal(turnaround().firstReview?.count, 5);
});
await check("H3 a fee notice is not an approval", async () => {
  await importMail([notice(60, RECEIPT[0], RECEIPT[1], "22 Oak St"), notice(58, FEE[0], FEE[1], "22 Oak St")].join("\n"));
  assert.equal(turnaround().firstReview?.count, 5);
});
await check("H4 a correction from mail is a correction round, not first review", async () => {
  await importMail([notice(70, RECEIPT[0], RECEIPT[1], "23 Oak St"), notice(66, CORRECTION[0], CORRECTION[1], "23 Oak St")].join("\n"));
  const t = turnaround();
  assert.equal(t.firstReview?.count, 5);
  assert.equal(t.correctionRound?.count, 1, JSON.stringify(t.correctionRound));
  assert.equal(t.pastFilings.correctionRound, 1);
});
await check("H5 another agency's mail never counts (another name; the same name in another state)", async () => {
  await importMail([notice(40, RECEIPT[0], RECEIPT[1], "31 Pine St"), notice(38, APPROVED[0], APPROVED[1], "31 Pine St")].join("\n"), "OR", "Pastville County");
  await importMail([notice(40, RECEIPT[0], RECEIPT[1], "32 Pine St"), notice(38, APPROVED[0], APPROVED[1], "32 Pine St")].join("\n"), "WA", AGENCY);
  assert.equal(turnaround().firstReview?.count, 5);
  assert.equal(turnaround("Pastville County").firstReview?.count, 1);
  assert.equal(turnaround(AGENCY, "WA").firstReview?.count, 1);
});
await check("H6 a job Keelix timed is not counted again from its own mail", async () => {
  await importMail([notice(6, RECEIPT[0], RECEIPT[1], "99 Keelix Way"), notice(1, APPROVED[0], APPROVED[1], "99 Keelix Way")].join("\n"));
  assert.equal(turnaround().firstReview?.count, 5);
});

// ── WHERE THE CLOCK STARTS (Helm's review of #561) ─────────────────────────────────────────
// Midtown: one past filing that starts at the original application's receipt, and four whose mail
// starts elsewhere. All five count for staff; only the first counts toward a client quote.
const UPLOAD_RECEIPT = ["Solar permit corrections upload accepted", "Thank you. We will review it in order."];
const IN_REVIEW = ["Solar permit status update", "Your solar permit is under review."];
const MID_REVIEW = ["Solar permit routed to plan review", "Your solar permit was routed to the plan reviewer."];
const RESUBMITTAL_RECEIPT = ["Solar permit resubmittal received", "Thank you. We will review it in order."];
await importMail([
  notice(200, RECEIPT[0], RECEIPT[1], "41 Main St"), notice(190, APPROVED[0], APPROVED[1], "41 Main St"),
  // first notice is a corrections-upload receipt
  notice(200, UPLOAD_RECEIPT[0], UPLOAD_RECEIPT[1], "42 Main St"), notice(198, APPROVED[0], APPROVED[1], "42 Main St"),
  // first notice is a plain status line
  notice(200, IN_REVIEW[0], IN_REVIEW[1], "43 Main St"), notice(198, APPROVED[0], APPROVED[1], "43 Main St"),
  // the mailbox starts mid-review
  notice(200, MID_REVIEW[0], MID_REVIEW[1], "44 Main St"), notice(199, APPROVED[0], APPROVED[1], "44 Main St"),
  // the original receipt, then a resubmittal's receipt with no correction counted, then approval
  notice(200, RECEIPT[0], RECEIPT[1], "45 Main St"), notice(195, RESUBMITTAL_RECEIPT[0], RESUBMITTAL_RECEIPT[1], "45 Main St"), notice(193, APPROVED[0], APPROVED[1], "45 Main St"),
].join("\n"), "OR", "Midtown");

await check("C1 SETUP: the bad starts imported as status notices (the upload and resubmittal as receipts)", () => {
  const rows = db.query<{ bucket: string; status_label: string; sample: string }>("SELECT bucket, status_label, sample FROM mbox_learning_records WHERE jurisdiction = 'Midtown'");
  const of = (word: string) => rows.find((r) => r.sample.includes(word));
  assert.equal(of("corrections upload")?.bucket, "status_update", JSON.stringify(rows));
  assert.equal(of("corrections upload")?.status_label, kb.MBOX_RECEIPT_STATUS_LABEL);
  assert.equal(of("under review")?.bucket, "status_update");
  assert.equal(of("routed")?.bucket, "status_update");
  assert.equal(of("resubmittal received")?.status_label, kb.MBOX_RECEIPT_STATUS_LABEL);
});
await check("C2 a corrections-upload receipt, a plain status line, a mid-review start and a resubmittal before approval count for staff only", () => {
  const t = turnaround("Midtown");
  assert.equal(t.firstReview?.count, 5, JSON.stringify(t));
  assert.equal(t.pastFilings.firstReview, 5);
  assert.equal(t.clientFirstReview?.count, 1, "only the filing that starts at the original application's receipt");
  assert.equal(t.pastFilings.clientFirstReview, 1);
  assert.equal(t.clientMayQuote, false, "five staff records never unlock a client quote");
  assert.match(est.turnaroundStaffLine(t), /4 past filings staff only/);
});
await check("C3 the original-receipt test itself", () => {
  const L = kb.MBOX_RECEIPT_STATUS_LABEL;
  assert.equal(est.isOriginalApplicationReceipt(L, "Solar permit application received\nYour solar permit application has been received."), true);
  assert.equal(est.isOriginalApplicationReceipt(L, "Corrections upload accepted\nThank you."), false);
  assert.equal(est.isOriginalApplicationReceipt(L, "Resubmittal received\nThank you."), false);
  assert.equal(est.isOriginalApplicationReceipt(L, "Revised application received"), false);
  assert.equal(est.isOriginalApplicationReceipt("In review", "Your application has been received and is under review."), false, "only a receipt starts a client clock");
});
await check("C4 a client is never quoted from the staff-only spans: five of them leave the client at 'no estimate yet'", async () => {
  const step = await currentPermitStep("Midtown");
  assert.equal(step.typicalDays, null, JSON.stringify(step));
  assert.equal(step.noEstimateYet, true);
});

// ── WHAT THE AGENCY SAYS ────────────────────────────────────────────────────────────────────
function savePermitLookup(ahj: string, reviewTime: Record<string, unknown>, verified = false): void {
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO permit_process_lookups (profile_key, state, ahj, confidence, payload_json, looked_up_at, updated_at, verified_at, verified_by)
     VALUES (?, 'OR', ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(profile_key) DO UPDATE SET payload_json = excluded.payload_json, verified_at = excluded.verified_at, verified_by = excluded.verified_by`,
    [permitProcessKey("OR", ahj), ahj, verified ? "verified" : "seeded", JSON.stringify({ state: "OR", ahj, permits: [], reviewTime }), now, now, verified ? now : null, verified ? "Staff Person" : null],
  );
}
const QUOTE = "Allow 10 business days for review of residential solar permits.";
await check("S1 an official page's stated time is shown to the client as the agency's words, and to staff", async () => {
  savePermitLookup("Saidtown", { value: "10 business days", sourceUrl: "https://www.saidtown.example.gov/solar", quote: QUOTE, tier: "official", fetchedAt: iso(DAY) });
  const step = await currentPermitStep("Saidtown");
  assert.equal(step.typicalDays, null);
  assert.deepEqual(step.agencyStated, { text: "10 business days", host: "www.saidtown.example.gov" });
  assert.equal(step.noEstimateYet, false, "the step has the agency's words instead");
  const stated = est.agencyStatedReviewTime(db, { nem: false, state: "OR", agency: "Saidtown", utility: UTILITY });
  assert.equal(stated?.basis, "official");
});
await check("S2 a seeded answer is not shown; 'official' on a non-government host is not trusted; a person-verified row is", async () => {
  savePermitLookup("Seedville", { value: "10 business days", sourceUrl: "https://www.seedville.example.gov/solar", quote: QUOTE });
  const seeded = await currentPermitStep("Seedville");
  assert.equal(seeded.agencyStated, null, JSON.stringify(seeded));
  assert.equal(seeded.noEstimateYet, true);
  savePermitLookup("Comtown", { value: "10 business days", sourceUrl: "https://www.comtown-permits.example.com/solar", quote: QUOTE, tier: "official" });
  assert.equal((await currentPermitStep("Comtown")).agencyStated, null);
  savePermitLookup("Checkedtown", { value: "2 weeks", sourceUrl: "https://www.checkedtown-permits.example.com/solar", quote: "Review takes about 2 weeks." }, true);
  assert.deepEqual((await currentPermitStep("Checkedtown")).agencyStated, { text: "2 weeks", host: "www.checkedtown-permits.example.com" });
});
await check("S3 with five records the client sees the figure, not the stated time", async () => {
  savePermitLookup(AGENCY, { value: "10 business days", sourceUrl: "https://www.pastville.example.gov/solar", quote: QUOTE, tier: "official" });
  const step = await currentPermitStep(AGENCY);
  assert.equal(step.typicalDays, 6);
  assert.equal(step.agencyStated, null);
  const staff = R.getKnowledgeBase(db).profiles.find((p) => p.profileKey === kb.knowledgeProfileKey({ state: "OR", ahj: AGENCY, utility: UTILITY }));
  assert.match(String(staff?.turnaroundLine), /Agency says: "10 business days" \(www\.pastville\.example\.gov, official page\)/, String(staff?.turnaroundLine));
});
await check("S4 a utility's stated time is shown when a person verified the lookup, never from a seeded one", async () => {
  const now = new Date().toISOString();
  const seededKey = utilityFilingKey("OR", "Seeded Power");
  db.run(
    `INSERT INTO utility_filing_lookups (profile_key, state, utility, confidence, payload_json, looked_up_at, updated_at)
     VALUES (?, 'OR', 'Seeded Power', 'seeded', ?, ?, ?)`,
    [seededKey, JSON.stringify({ state: "OR", utility: "Seeded Power", lookedUpAt: now,
      reviewTime: { value: "5 days", sourceUrl: "https://www.seededpower.example.com/nem", quote: "Reviewed in 5 days." } }), now, now],
  );
  assert.equal(est.agencyStatedReviewTime(db, { nem: true, state: "OR", agency: "Seeded Power", utility: "Seeded Power" }), null, "a seeded utility answer on its own site is not shown");
  db.run(
    `INSERT INTO utility_filing_lookups (profile_key, state, utility, confidence, payload_json, looked_up_at, updated_at, verified_at, verified_by)
     VALUES (?, 'OR', ?, 'verified', ?, ?, ?, ?, 'Staff Person')`,
    [utilityFilingKey("OR", UTILITY), UTILITY, JSON.stringify({ state: "OR", utility: UTILITY, lookedUpAt: now,
      reviewTime: { value: "up to 15 business days", sourceUrl: "https://www.examplepower.example.com/net-metering", quote: "Applications are reviewed in up to 15 business days." } }), now, now, now],
  );
  const stated = est.agencyStatedReviewTime(db, { nem: true, state: "OR", agency: UTILITY, utility: UTILITY });
  assert.equal(stated?.text, "up to 15 business days");
  assert.equal(stated?.basis, "verified");
});

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall estimate-prior checks passed");
process.exit(failures ? 1 : 0);
