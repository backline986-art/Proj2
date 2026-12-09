// #511 — THE ACCOUNT AND METER NUMBERS ARE THE UTILITY'S, NOT THE PERMIT'S.
//
// A strictness run on 27 plan sets agencies approved first time found the reviewer's
// reviewer.core.account blocker on 27 of 27 and reviewer.core.meter on 17 of 27 — while QC's twin rows
// (critical.account / critical.meter) said "waiting on the bill; the permit side proceeds". One
// question, one predicate (billFields.billFieldStanding): with no bill or meter photo on file the
// reviewer raises a NOTE worded as the wait, the NEM filing still asks for (and is held on) the bill,
// and nothing about the value moves (rule 2).
//
// Made-up data only.
//   npx tsx backend/test/billFieldsNotPermitBlockers.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bill-fields-511-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.BACKUP_DIR = path.join(tmpDir, "backups");
process.env.PROJECT_DOCS_DIR = path.join(tmpDir, "docs");
process.env.PORTAL_PROFILES_DIR = path.join(tmpDir, "profiles");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.PORTAL_AUTOSEED = "0";
process.env.MOCK_PORTAL = "1";
process.env.PORTAL_AUTOMATION = "off"; // no portal is ever opened by this test
process.env.CODE_RESEARCH = "off";
process.env.FEE_RESEARCH = "off";
process.env.PERMIT_PROCESS_LOOKUP = "off";
delete process.env.SMTP_HOST;
delete process.env.CLIENT_NOTIFICATIONS;

const { openDatabase } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { saveProjectDocument } = await import("../src/projectDocuments");
const { createProject, getProjectDetail, getSubmitGateReport, buildReviewerReportFor, prepareSubmission } = await import("../src/repository");
const { runQcForProject, WAITING_ON_BILL_ISSUE_TYPE } = await import("../src/qc");
const { buildReviewerReport } = await import("../src/reviewerEngine");
const { findingHoldScope, scopeHoldsTrack } = await import("../src/gateScope");
const { billFieldStanding, billFieldReadOnPlan } = await import("../src/billFields");

const db = await openDatabase();
let failures = 0;
const check = (label: string, fn: () => void | Promise<void>): Promise<void> => Promise.resolve()
  .then(fn)
  .then(() => { console.log(`  ok   - ${label}`); })
  .catch((err) => { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); });

const client = createClient(db, {
  companyName: "Sample Ridge Solar LLC", legalBusinessName: "Sample Ridge Solar LLC", ccbLicenseNumber: "",
  electricalLicenseNumber: "", businessEmail: "ops@sampleridge.test", businessPhone: "(814) 555-0142",
});

// A plan set's own fields — everything EXCEPT what only the customer's bill carries. Made up.
const PLAN_ONLY: Record<string, string> = {
  street: "12 Example Ln", city: "Corry", state: "PA", zip: "16407", ahj: "Corry City", utility: "FirstEnergy",
  dcKw: "8.0", acKw: "6.4", exportKw: "6.4", moduleMake: "Qcells", moduleModel: "Q.PEAK DUO BLK ML-G10+ 400", moduleWattage: "400",
  moduleQty: "20", invModel: "IQ8PLUS-72-2-US", invQty: "20", invOutputW: "290", interco: "Load-side breaker", busRating: "200",
  mainBreaker: "200", pvBreaker: "30", permitPath: "PRESCRIPTIVE", locateCalloutText: "Roof mount, no excavation.",
};
// The plan printed a meter number ("UTILITY METER #0000-TEST" style); the parse read it and WITHHELD it.
const PLAN_METER_DIGITS = "4455667788";
const PLAN_ACCOUNT_DIGITS = "9988776655";
const WITHHELD_REVIEW = {
  uncertain: [
    { field: "meter", value: PLAN_METER_DIGITS, kind: "unconfirmed", reason: `printed as UTILITY METER #${PLAN_METER_DIGITS}`, saved: false },
  ],
};

// A package whose sheets are mapped, so the NEM staging reaches the field gates (made-up sheet text).
const SHEETS = "PV-1 SITE PLAN. PV-2 ROOF PLAN with PV layout. E-1 SINGLE LINE DIAGRAM: one-line diagram showing modules, microinverters, AC disconnect, 30A PV breaker, 200A main panel, utility meter.";
let seq = 0;
const mk = (over: Record<string, unknown> = {}): string => {
  const d = createProject(db, { clientId: client.id, owner: `Sample Owner ${++seq}`, ...PLAN_ONLY, ...over } as never);
  saveProjectDocument(db, d.project.id, {
    docType: "plan_set", filename: "plan-set.pdf", contentType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\n% sample plan set\n", "utf8"), source: "upload",
  });
  return d.project.id;
};
const addBill = (pid: string) => saveProjectDocument(db, pid, {
  docType: "utility_bill", filename: "bill.pdf", contentType: "application/pdf",
  buffer: Buffer.from("%PDF-1.4\n% bill\n", "utf8"), source: "upload",
});
const project = (pid: string) => getProjectDetail(db, pid).project;
const core = (pid: string) => buildReviewerReportFor(db, project(pid)).findings.filter((f) => f.id === "reviewer.core.account" || f.id === "reviewer.core.meter");
const qcRow = (pid: string, ruleId: string) => getProjectDetail(db, pid).qcResults.find((r) => r.ruleId === ruleId);

// ── 1. The predicate ─────────────────────────────────────────────────────────────────
await check("1a predicate: present / waiting (no bill) / missing (bill on file) / missing (unknown is not reassurance)", () => {
  assert.equal(billFieldStanding({ value: "123", billOnFile: false }).state, "present");
  assert.equal(billFieldStanding({ value: "", billOnFile: false }).state, "waiting_on_bill");
  assert.equal(billFieldStanding({ value: null, billOnFile: false, readOnPlan: true }).state, "waiting_on_bill");
  assert.equal(billFieldStanding({ value: "", billOnFile: true }).state, "missing");
  assert.equal(billFieldStanding({ value: "  ", billOnFile: undefined }).state, "missing");
});
await check("1b read-on-plan is the parse's own withheld list, through the parser's key ('meter'), presence only", () => {
  assert.equal(billFieldReadOnPlan({ parseReview: WITHHELD_REVIEW }, "meterNumber"), true);
  assert.equal(billFieldReadOnPlan({ parseReview: WITHHELD_REVIEW }, "accountNumber"), false);
  assert.equal(billFieldReadOnPlan({}, "meterNumber"), false);
  assert.equal(billFieldReadOnPlan({ parseReview: { uncertain: [{ field: "meter", value: "1", saved: true }] } }, "meterNumber"), false, "a SAVED reading is not withheld");
});

// ── 2. MUST-PASS: a permit job with no bill shows no account/meter blocker ─────────────────
await check("2a MUST-PASS: plan set only, no bill -> reviewer.core.account / .meter are NOTES worded as the wait, never blockers", () => {
  const pid = mk();
  runQcForProject(db, pid);
  const found = core(pid);
  assert.equal(found.length, 2, `both fields are still raised: ${JSON.stringify(found.map((f) => f.id))}`);
  for (const f of found) {
    assert.equal(f.severity, "callout", `${f.id} is a ${f.severity} on a job with no bill`);
    assert.match(`${f.title} ${f.message}`, /waiting on the (customer's )?(utility )?bill/i, `${f.id} names the wait: ${f.title} / ${f.message}`);
    assert.match(f.message, /Only the interconnection \(NEM\) application needs it; the permit side proceeds/);
    assert.ok(!(f.evidenceFound ?? []).some((e) => /Missing from normalized project fields/.test(e.excerpt)), "the evidence says why it is missing, not 'missing from normalized fields'");
  }
  // QC's twins answer the same: a named wait, not a fail.
  for (const rule of ["critical.account", "critical.meter"]) assert.equal(qcRow(pid, rule)?.qcStatus, "warning", `${rule}`);
});

await check("2b MUST-PASS: no account/meter finding of blocker severity on the report, and no reviewer blocker about them holds a permit track", () => {
  const pid = mk();
  runQcForProject(db, pid);
  const report = buildReviewerReportFor(db, project(pid));
  const billBlockers = report.findings.filter((f) => f.severity === "blocker" && /account|meter/i.test(`${f.id} ${f.title}`));
  assert.deepEqual(billBlockers.map((f) => f.id), [], "a bill field blocks the permit review");
  for (const track of ["building", "electrical", "combo", "permit"] as const) {
    const held = report.findings.filter((f) => f.severity === "blocker" && (f.id === "reviewer.core.account" || f.id === "reviewer.core.meter") && scopeHoldsTrack(findingHoldScope(f), track));
    assert.equal(held.length, 0, `${track} held by a bill field`);
  }
  const rec = getSubmitGateReport(db, pid).checks.find((c) => c.id === "single-project-record")!;
  for (const h of rec.holds ?? []) assert.deepEqual(h.tracks, ["nem"], `the gate's bill wait holds a permit filing: ${JSON.stringify(h)}`);
});

await check("2d MUST-PASS: the gate never holds a permit filing on the bill wait; #510 S1: it is a staff to-do (warning), the NEM Stage door holds it", () => {
  const pid = mk();
  runQcForProject(db, pid);
  const gate = getSubmitGateReport(db, pid);
  const rec = gate.checks.find((c) => c.id === "single-project-record")!;
  // #510 S1 (supersedes "a blocker holding NEM only", deliberately): every field of this check is one
  // of Keelix's own data gaps, so the check is a WARNING with no holds; prepareSubmission's bill-wait
  // refusal still holds the NEM Stage (2e and billWaitStageDoors pin that door).
  assert.equal(rec.status, "warning", JSON.stringify(rec));
  assert.equal(rec.holds, undefined, JSON.stringify(rec.holds));
  for (const t of ["building", "electrical", "combo", "permit", "mpu"]) {
    assert.equal(gate.checks.some((c) => c.status === "blocker" && (c.holds ?? []).some((h) => h.tracks.includes(t as never)) && /bill/i.test(JSON.stringify(c.holds))), false, `${t} held by the bill wait`);
  }
  assert.match(rec.nextAction, /holds the interconnection \(NEM\) application only/i);
  assert.doesNotMatch(rec.nextAction, /permit side can proceed/i, "the check row sits beside permit blockers; it must not say the permit proceeds");
});

await check("2g MUST-PASS: another blocker on the job leads the gate's Next action — never the bill wait's NEM-only words", () => {
  const pid = mk();
  runQcForProject(db, pid);
  const gate = getSubmitGateReport(db, pid);
  const others = gate.checks.filter((c) => c.status === "blocker" && c.id !== "single-project-record");
  assert.ok(others.length > 0, "fixture: the Corry job should carry other blockers");
  assert.equal(gate.decision, "blocked");
  assert.doesNotMatch(gate.nextAction, /utility bill|permit side can proceed/i, `gate next action: ${gate.nextAction}`);
  assert.equal(gate.nextAction, others[0].nextAction, "the first other blocker leads");
});

await check("2c MUST-PASS: the plan printed a meter number intake withheld -> 'read on the plan, waiting on the bill/photo to confirm'", () => {
  const pid = mk({ parseReview: WITHHELD_REVIEW });
  runQcForProject(db, pid);
  const meter = core(pid).find((f) => f.id === "reviewer.core.meter")!;
  assert.ok(meter, "meter finding raised");
  assert.equal(meter.severity, "callout");
  assert.match(`${meter.title} ${meter.message}`, /read on the plan/i, meter.message);
  assert.match(meter.message, /waiting on the customer's utility bill or a meter photo to confirm/i, meter.message);
  const account = core(pid).find((f) => f.id === "reviewer.core.account")!;
  assert.doesNotMatch(`${account.title} ${account.message}`, /read on the plan/i, "the account was not read on the plan");
  assert.match(qcRow(pid, "critical.meter")!.message, /Read on the plan, waiting on/, "QC's twin says the same");
});

await check("2e MUST-PASS: a utility WITH a requirement list on file (PGE, Pacific Power) — the twin item neither evicts the wait nor blocks", () => {
  for (const [city, ahj, utility] of [["Salem", "City of Salem", "PGE"], ["Medford", "City of Medford", "Pacific Power"]]) {
    const pid = mk({ state: "OR", zip: "97301", city, ahj, utility, parseReview: WITHHELD_REVIEW });
    runQcForProject(db, pid);
    const report = buildReviewerReportFor(db, project(pid));
    const billish = report.findings.filter((f) => /account|meter/i.test(`${f.id} ${f.title}`));
    assert.deepEqual(billish.filter((f) => f.severity === "blocker" || f.severity === "warning").map((f) => `${f.severity} ${f.id}`), [], `${utility}: a bill field still warns or blocks`);
    assert.deepEqual(billish.map((f) => f.id).sort(), ["reviewer.core.account", "reviewer.core.meter"], `${utility}: the wait notes were evicted: ${billish.map((f) => f.id).join(", ")}`);
  }
});

await check("2f MUST-EXCLUDE: with the bill on file, Pacific Power's cited meter-photo item is checked again (still NEM only)", () => {
  const pid = mk({ state: "OR", zip: "97501", city: "Medford", ahj: "City of Medford", utility: "Pacific Power" });
  addBill(pid);
  runQcForProject(db, pid);
  const report = buildReviewerReportFor(db, project(pid));
  const meter = report.findings.filter((f) => /meter/i.test(`${f.id} ${f.title}`) && f.severity === "blocker");
  assert.ok(meter.length >= 1, `no meter blocker with a bill on file: ${JSON.stringify(report.findings.filter((f) => /meter/i.test(f.id)).map((f) => [f.id, f.severity]))}`);
  for (const f of meter) assert.equal(scopeHoldsTrack(findingHoldScope(f), "building"), false, `${f.id} holds the building permit`);
});

// ── 3. MUST-PASS: a NEM job with no bill still asks for the bill ─────────────────────────
await check("3a MUST-PASS: no bill -> the NEM filing still asks for the bill (finding laned NEM, QC wait item, gate names the wait)", () => {
  const pid = mk();
  runQcForProject(db, pid);
  for (const f of core(pid)) {
    assert.equal(findingHoldScope(f), "nem", `${f.id} is the utility filing's`);
    assert.match(f.designTeamAction, /Upload the customer's utility bill/);
  }
  const items = getProjectDetail(db, pid).humanReviewItems.filter((i) => i.fieldName === "accountNumber" || i.fieldName === "meterNumber");
  assert.ok(items.length === 2 && items.every((i) => i.issueType === WAITING_ON_BILL_ISSUE_TYPE && i.status === "pending"), JSON.stringify(items.map((i) => [i.issueType, i.status])));
  const rec = getSubmitGateReport(db, pid).checks.find((c) => c.id === "single-project-record")!;
  assert.ok(rec.evidence.some((e) => /Waiting on the customer's utility bill: Account, Meter/.test(e)), JSON.stringify(rec.evidence));
});

await check("3b MUST-PASS: staging the NEM track with no bill is still refused, as the wait, before any email or portal door", async () => {
  const pid = mk({ planSetExtractedText: SHEETS });
  runQcForProject(db, pid);
  let err: unknown = null;
  try { await prepareSubmission(db, pid, "nem"); } catch (e) { err = e; }
  assert.ok(err, "NEM staging went ahead with no account / meter number");
  const details = (err as { details?: Record<string, unknown> }).details ?? {};
  const message = String((err as Error).message);
  assert.match(message, /waiting on the customer's utility bill/i, `refused, but not as the bill wait: ${message.slice(0, 200)} ${JSON.stringify(details)}`);
  assert.equal(details.waitingOnBill, true, JSON.stringify(details));
});

await check("3c MUST-PASS: staging a PERMIT track with no bill is never refused for the bill", async () => {
  const pid = mk({ planSetExtractedText: SHEETS });
  runQcForProject(db, pid);
  for (const track of ["building", "electrical"] as const) {
    let err: unknown = null;
    try { await prepareSubmission(db, pid, track); } catch (e) { err = e; }
    const message = err ? String((err as Error).message) : "";
    const details = (err as { details?: Record<string, unknown> } | null)?.details ?? {};
    assert.doesNotMatch(message, /utility bill|account number|meter number/i, `${track} refused for the bill: ${message}`);
    assert.notEqual(details.waitingOnBill, true, track);
  }
});

// ── 4. MUST-EXCLUDE ─────────────────────────────────────────────────────────────────────
await check("4a MUST-EXCLUDE: a bill IS on file and the number is still missing -> the blocker stands (reviewer and QC), held on NEM only", () => {
  const pid = mk();
  addBill(pid);
  runQcForProject(db, pid);
  const found = core(pid);
  assert.equal(found.length, 2);
  for (const f of found) {
    assert.equal(f.severity, "blocker", `${f.id}`);
    assert.equal(findingHoldScope(f), "nem");
    assert.equal(scopeHoldsTrack(findingHoldScope(f), "building"), false);
  }
  // #510 S1: on QC the missing number is a data gap — a WARNING and a staff to-do, no longer a QC fail
  // (the NEM Stage refuses while it is missing).
  for (const rule of ["critical.account", "critical.meter"]) assert.equal(qcRow(pid, rule)?.qcStatus, "warning", rule);
});

await check("4b MUST-EXCLUDE: a caller that never said whether a bill is on file keeps the blocker (an unknown is not reassurance)", () => {
  const pid = mk();
  const r = buildReviewerReport(project(pid));
  const found = r.findings.filter((f) => f.id === "reviewer.core.account" || f.id === "reviewer.core.meter");
  assert.equal(found.length, 2);
  assert.ok(found.every((f) => f.severity === "blocker"), JSON.stringify(found.map((f) => f.severity)));
});

await check("4c MUST-EXCLUDE: present values raise nothing", () => {
  const pid = mk({ account: "1112223334", meter: "M-5556667" });
  runQcForProject(db, pid);
  assert.equal(core(pid).length, 0);
});

await check("4d MUST-EXCLUDE (rule 2): a number read on the plan is never saved, never in the report, the QC rows or the review items", () => {
  const pid = mk({ parseReview: { uncertain: [...WITHHELD_REVIEW.uncertain, { field: "account", value: PLAN_ACCOUNT_DIGITS, kind: "unreadable", reason: `smudged: ${PLAN_ACCOUNT_DIGITS}`, saved: false }] } });
  runQcForProject(db, pid);
  const p = project(pid);
  assert.equal(p.accountNumber ?? "", "", "the plan's account number was saved");
  assert.equal(p.meterNumber ?? "", "", "the plan's meter number was saved");
  const detail = getProjectDetail(db, pid);
  const report = buildReviewerReportFor(db, p);
  const surfaces = JSON.stringify({ report, qc: detail.qcResults, items: detail.humanReviewItems, snapshot: p.parserSnapshot });
  for (const digits of [PLAN_METER_DIGITS, PLAN_ACCOUNT_DIGITS]) assert.ok(!surfaces.includes(digits), `the withheld reading ${digits} reached a stored or reported surface`);
  const account = core(pid).find((f) => f.id === "reviewer.core.account")!;
  assert.match(`${account.title} ${account.message}`, /read on the plan/i, "the account was read and withheld too");
});

if (failures) {
  console.error(`\nFAIL - ${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nPASS - bill fields (account / meter) are the utility's, not permit blockers (#511)");
process.exit(0);
