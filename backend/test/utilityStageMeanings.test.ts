// WHAT A PORTAL STAGE MEANS AT ONE UTILITY — DATA, NEVER CODE (owner, 2026-12-04).
//
// A PowerClerk record parked at "PP - AHJ Inspection & Signatures Needed" read as "Waiting on
// inspection and signatures" (#170's platform vocabulary, the strict default). At the owner's
// utility that stage IS the interconnection approval: clear to build; the passed final inspection is
// uploaded later, then PTO (which Keelix does not do). The meaning is a per-utility record a NAMED
// PERSON writes on the utility's filing row (utility_filing_lookups.stage_meanings_json, v101).
//
// MUST-PASS: with a person's record for the stage, the NEM reading is nem_approved "Interconnection
// approved, clear to build" — whether the stage is spelled with "&" or "And", with or without the
// program prefix — from a portal check through the real writer; the client sees vetted words with
// no PTO promise; a record made after a reading makes that reading stale (re-check offered), and
// the approved reading is not stale under the record.
// MUST-EXCLUDE: no record, a seeded record, a record for another stage or another utility, a permit
// track, or text with no PowerClerk shape read exactly as before; an email saying the stage stays
// "Reported, unconfirmed" (an email never finishes a track); the writer refuses without a filing row
// or a named person.
//   npx tsx backend/test/utilityStageMeanings.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "utility-stage-meanings-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTO_STAGE_STEPS = "0";
for (const k of ["CLIENT_NOTIFICATIONS", "BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH"]) process.env[k] = "off";
delete process.env.ANTHROPIC_API_KEY;

const { openDatabase } = await import("../src/db");
const R = await import("../src/repository");
const PM = await import("../src/permitMonitor");
const { classifyPermitStatusText, POWERCLERK_STAGE_LABELS, stageKey, staleStatusClassifications, UNCONFIRMED_READING_LABEL } = PM;
const { recordUtilityStageMeaning, withdrawUtilityStageMeaning, utilityStageMeanings } = await import("../src/utilityStageMeanings");
const { utilityFilingKey } = await import("../src/utilityKey");
const { publicCheckLabel } = await import("../src/clientPortal");

const db = await openDatabase();
let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

// Synthetic PowerClerk shapes (fictional utility, masked record ids; no real application).
const STAGE = "AHJ Inspection & Signatures Needed";
const recordPage = (stage: string): string =>
  "View/Edit: APP-**1651 Application Received Technical Review Field Work Inspection & Contract Signatures "
  + `Site Inspection & Meter Install Billing Updates Complete Current Status Status marked as ${stage} on 9/21/2026 at 8:27 AM `
  + "Project Owner: Example Applicant Current Forms PP - AHJ Inspection & Signatures Needed Continue View In Progress PP - Cancellation Form Begin";
const person = (stage: string, extra: Partial<PM.UtilityStageMeaning> = {}): PM.UtilityStageMeaning =>
  ({ stage, meaning: "approved", tier: "person", verifiedBy: "Owner Example", verifiedAt: "2026-12-04T22:00:00Z", ...extra });
const ctx = (...records: PM.UtilityStageMeaning[]): PM.StatusReadingContext => ({ utility: "Example Power", utilityStages: records });
const read = (text: string, track: "nem" | "permit", context?: PM.StatusReadingContext): [string, string] => {
  const c = classifyPermitStatusText(text, track, context);
  return [c.outcome, c.statusLabel];
};
const APPROVED: [string, string] = ["nem_approved", POWERCLERK_STAGE_LABELS.approvedToBuild];
const WAITING: [string, string] = ["waiting", POWERCLERK_STAGE_LABELS.inspectionAndSignatures];

await check("MUST-PASS: a person's record turns the stage into the approval, clear to build", () => {
  assert.deepEqual(read(recordPage(`PP - ${STAGE}`), "nem"), WAITING, "no record: the platform vocabulary, as before");
  assert.deepEqual(read(recordPage(`PP - ${STAGE}`), "nem", ctx(person(STAGE))), APPROVED);
  const c = classifyPermitStatusText(recordPage(`PP - ${STAGE}`), "nem", ctx(person(STAGE)));
  assert.match(c.message, /clear to build/);
  assert.match(c.message, /Example Power/);
  assert.match(c.message, /Owner Example/);
  assert.match(c.message, /Keelix does not handle/, "PTO is named only as not Keelix's");
  assert.ok(c.confidence >= 0.85);
});

await check("the stage matches by meaning of spelling: '&' or 'And', prefix or none, case and spacing", () => {
  assert.equal(stageKey("PP - AHJ Inspection & Signatures Needed"), stageKey("ahj  inspection and signatures needed"));
  for (const recorded of [`PP - ${STAGE}`, "AHJ Inspection And Signatures Needed", "ahj inspection & signatures needed"]) {
    assert.deepEqual(read(recordPage(`PP - ${STAGE}`), "nem", ctx(person(recorded))), APPROVED, recorded);
    assert.deepEqual(read(`APP-**0001 PP - AHJ Inspection And Signatures Needed 10/02/2026`, "nem", ctx(person(recorded))), APPROVED, `grid row / ${recorded}`);
  }
});

await check("MUST-EXCLUDE: a record that is not a person's, or names another stage, changes nothing", () => {
  const page = recordPage(`PP - ${STAGE}`);
  assert.deepEqual(read(page, "nem", ctx(person(STAGE, { tier: "seeded" }))), WAITING, "seeded");
  assert.deepEqual(read(page, "nem", ctx(person(STAGE, { tier: undefined }))), WAITING, "no tier");
  assert.deepEqual(read(page, "nem", ctx(person(STAGE, { verifiedBy: "" }))), WAITING, "no named person");
  assert.deepEqual(read(page, "nem", ctx(person(STAGE, { meaning: "issued" as never }))), WAITING, "unknown meaning");
  assert.deepEqual(read(page, "nem", ctx(person("Field Work"))), WAITING, "another stage");
  // The other stages of the same record still read by the vocabulary.
  assert.deepEqual(read(recordPage("PP - Engineering Review"), "nem", ctx(person(STAGE))), ["waiting", "In review"]);
});

await check("MUST-EXCLUDE: a permit track, or text with no PowerClerk shape, never reads the utility's record", () => {
  assert.notEqual(read(recordPage(`PP - ${STAGE}`), "permit", ctx(person(STAGE)))[0], "nem_approved");
  assert.deepEqual(read(STAGE, "nem", ctx(person(STAGE))), ["needs_human_review", "Needs human review"]);
});

await check("the client's words: approved, clear to build — never PTO", () => {
  const words = publicCheckLabel("nem_approved", POWERCLERK_STAGE_LABELS.approvedToBuild, "nem");
  assert.ok(words && words !== POWERCLERK_STAGE_LABELS.approvedToBuild, `raw label passed through: ${words}`);
  assert.match(words, /approved/i);
  assert.match(words, /clear to build/i);
  assert.doesNotMatch(words, /\bPTO\b|permission to operate/i);
});

const STOP_STAGES = ["Changes Needed From Customer", "Application Withdrawn", "Application Cancelled"];

await check("MUST-EXCLUDE (Helm review): a correction or stop stage is never read as approval, even with a person's record", () => {
  for (const stage of STOP_STAGES) {
    const page = recordPage(`PP - ${stage}`);
    const before = read(page, "nem");
    assert.notEqual(before[0], "nem_approved", `${stage} already approved?`);
    assert.deepEqual(read(page, "nem", ctx(person(stage))), before, `${stage}: a record changed a stop/correction reading`);
    assert.equal(PM.stageRefusesApproval(stage), true, stage);
    assert.equal(PM.stageRefusesApproval(`PP - ${stage}`), true, `PP - ${stage}`);
  }
  assert.equal(PM.stageRefusesApproval(STAGE), false);
  assert.equal(PM.stageRefusesApproval("Field Work"), false, "an unknown stage stays recordable");
});

// ---- Through the real writer ----------------------------------------------------------------
const makeJob = (utility: string): { pid: string; tid: string } => {
  const pid = R.createProject(db, {
    owner: "Stage Meaning Owner", state: "OR", dcKw: "8.4", acKw: "7.7", permitPath: "prescriptive",
    street: "1 Test Way", city: "Testville", zip: "97000", ahj: "City of Testville", utility,
  } as never).project.id;
  const detail = R.createPermitCheckTarget(db, pid, {
    jurisdiction: utility, portalName: `${utility} interconnection portal (PowerClerk)`,
    portalUrl: "", applicationNumber: "APP-**1651", permitType: "nem", targetType: "nem",
  } as never) as unknown as { permitCheckTargets: Array<{ id: string; targetType: string }> };
  db.run("UPDATE projects SET status = 'submitted' WHERE id = ?", [pid]);
  return { pid, tid: detail.permitCheckTargets.find((t) => t.targetType === "nem")!.id };
};
const latest = (tid: string): [string, string] => {
  const t = db.get<{ latest_outcome: string; latest_status_label: string }>("SELECT latest_outcome, latest_status_label FROM permit_check_targets WHERE id = ?", [tid])!;
  return [t.latest_outcome, t.latest_status_label];
};
const where = { state: "OR", utility: "Example Power" };

await check("the writer refuses without a filing row, and without a named person", () => {
  const r = recordUtilityStageMeaning(db, where, { stage: STAGE, meaning: "approved", verifiedBy: "Owner Example" });
  assert.equal(r.saved, false);
  assert.match(r.reason, /No filing record/);
  const ts = new Date().toISOString();
  db.run(`INSERT INTO utility_filing_lookups (profile_key, state, utility, confidence, payload_json, looked_up_at, updated_at)
          VALUES (?, 'OR', 'Example Power', 'seeded', '{}', ?, ?)`, [utilityFilingKey("OR", "Example Power"), ts, ts]);
  assert.equal(recordUtilityStageMeaning(db, where, { stage: STAGE, meaning: "approved", verifiedBy: "  " }).saved, false);
  assert.deepEqual(utilityStageMeanings(db, "OR", "Example Power").records, []);
});

const job = makeJob("Example Power");
const other = makeJob("Other Example Electric");
const pageText = recordPage(`PP - ${STAGE}`);

await check("before any record: the portal check reads the wait, as before", async () => {
  await R.recordPermitStatusCheck(db, job.pid, { targetId: job.tid, source: "portal", rawStatusText: pageText });
  assert.deepEqual(latest(job.tid), WAITING);
  assert.equal(staleStatusClassifications(db, [job.pid]).length, 0);
});

await check("MUST-EXCLUDE (Helm review): the writer refuses approval for a correction or stop stage", () => {
  for (const stage of STOP_STAGES) {
    const r = recordUtilityStageMeaning(db, where, { stage: `PP - ${stage}`, meaning: "approved", verifiedBy: "Owner Example" });
    assert.equal(r.saved, false, stage);
    assert.match(r.reason, /never be recorded as approval/);
  }
  assert.deepEqual(utilityStageMeanings(db, "OR", "Example Power").records, []);
});

await check("a record made after the reading makes it stale, so a re-check is offered", () => {
  const r = recordUtilityStageMeaning(db, where, { stage: `PP - ${STAGE}`, meaning: "approved", verifiedBy: "Owner Example", note: "approved in the utility's terms; final inspection uploaded later" });
  assert.equal(r.saved, true, r.reason);
  const stale = staleStatusClassifications(db, [job.pid]);
  assert.equal(stale.length, 1);
  assert.deepEqual([stale[0].currentOutcome, stale[0].currentStatusLabel], APPROVED);
});

await check("MUST-PASS: the next portal check writes the approval; it is current under the record", async () => {
  await R.recordPermitStatusCheck(db, job.pid, { targetId: job.tid, source: "portal", rawStatusText: pageText });
  assert.deepEqual(latest(job.tid), APPROVED);
  assert.equal(staleStatusClassifications(db, [job.pid]).length, 0, "the approved reading re-reads as stale");
});

await check("MUST-EXCLUDE: another utility's job at the same stage still reads the wait", async () => {
  await R.recordPermitStatusCheck(db, other.pid, { targetId: other.tid, source: "portal", rawStatusText: pageText });
  assert.deepEqual(latest(other.tid), WAITING);
});

await check("MUST-EXCLUDE: an email saying the stage is reported, never a finished track", async () => {
  const mailed = makeJob("Example Power");
  await R.recordPermitStatusCheck(db, mailed.pid, {
    targetId: mailed.tid, source: "email",
    rawStatusText: `Your application APP-**1651 status marked as PP - ${STAGE} on 9/21/2026.`,
  });
  assert.deepEqual(latest(mailed.tid), ["needs_human_review", UNCONFIRMED_READING_LABEL]);
});

await check("a lookup refresh of the row keeps the record; withdrawing it restores the vocabulary", async () => {
  const ts = new Date().toISOString();
  db.run(`INSERT INTO utility_filing_lookups (profile_key, state, utility, confidence, payload_json, looked_up_at, updated_at)
          VALUES (?, 'OR', 'Example Power', 'seeded', '{"x":1}', ?, ?)
          ON CONFLICT(profile_key) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
  [utilityFilingKey("OR", "Example Power"), ts, ts]);
  assert.equal(utilityStageMeanings(db, "OR", "Example Power").records.length, 1);
  assert.equal(withdrawUtilityStageMeaning(db, where, STAGE).withdrawn, true);
  assert.deepEqual(utilityStageMeanings(db, "OR", "Example Power").records, []);
  await R.recordPermitStatusCheck(db, job.pid, { targetId: job.tid, source: "portal", rawStatusText: pageText });
  assert.deepEqual(latest(job.tid), WAITING);
});

if (failures) { console.error(`\n${failures} utility stage meaning test(s) failed.`); process.exit(1); }
console.log("\nAll utility stage meaning tests passed.");
