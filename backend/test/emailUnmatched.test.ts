// MAIL THAT MATCHED NO JOB IS LISTED, ATTACHABLE, AND TRIED AGAIN (#474).
//
// A replay of 263 job notices found 94 that matched nothing and left no item a person could see (22
// of them true correction requests), and a live inbox batch is read once, so a notice that arrived
// before its job had its record number was never looked at again.
//
// The issue's How-to-test rows: MUST-PASS (listed; attach runs the status update; a number added
// later attaches the waiting notice on the next run; the scan says "N unmatched"), MUST-EXCLUDE (a
// second run lists nothing twice; another org's user gets 404; an ignored newsletter is not listed),
// plus "not a job" sticks and the morning digest carries the count.
// ALL DATA IS INVENTED. Browser-free, no model, no network.
//   npx tsx backend/test/emailUnmatched.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "email-unmatched-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTO_STAGE_STEPS = "0";
for (const k of ["BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH"]) process.env[k] = "off";
for (const k of ["SMTP_HOST", "SMTP_FROM", "ANTHROPIC_API_KEY", "STAFF_ALERT_TO", "STAFF_ALERT_WEBHOOK_URL"]) delete process.env[k];

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const R = await import("../src/repository");
const { staffDigestEmail } = await import("../src/staffAlerts");

let failures = 0;
let passes = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); passes++; console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};
const tick = () => new Promise((r) => setTimeout(r, 15));

const db = await openDatabase();
const ORG_B = "org-other-company";
db.run("INSERT OR IGNORE INTO orgs (id, name, edition, created_at) VALUES (?, ?, 'full', ?)", [ORG_B, "Other Solar", new Date().toISOString()]);

const mkProject = (owner: string, street: string): string =>
  R.createProject(db, { owner, street, city: "Anytown", state: "OR", zip: "97000", dcKw: "8.0", ahj: "City of Anytown", utility: "Example Power" } as never).project.id;

let seq = 0;
const mboxFile = (messages: Array<{ subject: string; body: string; from?: string }>): string => {
  const file = path.join(tmp, `batch${++seq}.mbox`);
  fs.writeFileSync(file, messages.map((m, i) => `From x@x Mon Jan 1 00:00:00 2026\nFrom: ${m.from ?? "permits@anytown.example.gov"}\nSubject: ${m.subject}\nDate: Mon, ${String(i + 1).padStart(2, "0")} Mar 2026 ${String(seq % 24).padStart(2, "0")}:00:00 -0700\n\n${m.body}\n`).join("\n"));
  return file;
};
const run = (file: string, orgId = DEFAULT_ORG_ID) => R.runEmailTracker(db, { filePath: file, orgId });
const rowsFor = (orgId: string | null, status = "all") => R.listUnmatchedEmails(db, orgId, { status }).messages;
const statusOf = (rowId: string) => db.get<{ status: string; project_id: string | null }>("SELECT status, project_id FROM email_unmatched_messages WHERE id = ?", [rowId])!;
const checksOf = (pid: string) => db.query<{ id: string; source: string }>("SELECT id, source FROM permit_status_checks WHERE project_id = ?", [pid]);

const FEE = { subject: "Permit BLD-25-0042: fees due", body: "Permit BLD-25-0042: plan review fees are due. Please pay the permit fee of $250 online." };
const CORRECTION = { subject: "Permit BLD-25-0042: corrections required", body: "Permit BLD-25-0042: corrections required, resubmit within 30 days." };
const NEWSLETTER = { subject: "Our spring newsletter", body: "Read about our community garden and the spring festival. Unsubscribe any time.", from: "news@townnews.example.com" };

const jobA = mkProject("Avery Example", "145 Example St");
let feeRowId = "";

await check("must pass: an unmatched fee notice appears in the list, with sender, subject, date, reading, identifiers and why", async () => {
  const result = await run(mboxFile([FEE, NEWSLETTER]));
  assert.equal(result.unmatchedMessages, 1, JSON.stringify(result));
  const rows = rowsFor(DEFAULT_ORG_ID, "waiting");
  assert.equal(rows.length, 1, JSON.stringify(rows));
  const row = rows[0];
  feeRowId = row.id;
  assert.equal(row.subject, FEE.subject);
  assert.equal(row.sender, "permits@anytown.example.gov");
  assert.ok(row.occurredAt, "dated");
  assert.equal(row.emailBucket, "fee_request");
  assert.ok(row.reading, "a reading");
  assert.deepEqual(row.identifiers.recordNumbers, ["BLD-25-0042"]);
  assert.match(row.reason, /no job holds record number BLD-25-0042/i);
  // The tracker panel's own read carries the list and the count.
  const status = R.getEmailTrackerStatus(db, DEFAULT_ORG_ID);
  assert.equal(status.unmatchedWaiting, 1);
  assert.equal(status.unmatched[0].id, row.id);
});
await check("must exclude: an ignored newsletter is not listed as job mail", () => {
  assert.ok(!rowsFor(null).some((r) => r.subject === NEWSLETTER.subject));
});
await check("must exclude: a second run does not list the same message twice", async () => {
  await run(path.join(tmp, "batch1.mbox"));
  assert.equal(rowsFor(DEFAULT_ORG_ID).filter((r) => r.subject === FEE.subject).length, 1);
  assert.equal(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM email_unmatched_messages")!.n, 1);
});
await check("must exclude: another org's user gets 404 for the row (list, attach, not a job)", async () => {
  assert.equal(rowsFor(ORG_B).length, 0);
  assert.equal(R.getEmailTrackerStatus(db, ORG_B).unmatchedWaiting, 0);
  await assert.rejects(R.attachUnmatchedEmail(db, feeRowId, jobA, ORG_B, "other@org"), (e: { status?: number }) => e.status === 404);
  assert.throws(() => R.dismissUnmatchedEmail(db, feeRowId, ORG_B, "other@org"), (e: { status?: number }) => e.status === 404);
  // …and a job of another org is never a target, even for the row's own org.
  const otherJob = mkProject("Other Org Job", "9 Elsewhere Rd");
  db.run("UPDATE projects SET org_id = ? WHERE id = ?", [ORG_B, otherJob]);
  await assert.rejects(R.attachUnmatchedEmail(db, feeRowId, otherJob, DEFAULT_ORG_ID, "me@org"), (e: { status?: number }) => e.status === 404);
  assert.equal(statusOf(feeRowId).status, "waiting");
});
await check("must pass: attaching it by hand creates the status check on that job and settles the row", async () => {
  const before = checksOf(jobA).length;
  const out = await R.attachUnmatchedEmail(db, feeRowId, jobA, DEFAULT_ORG_ID, "staff@example-solar.test");
  assert.equal(out.match.projectId, jobA);
  assert.match(out.match.matchReason, /attached by staff@example-solar\.test/);
  assert.equal(checksOf(jobA).length, before + 1);
  assert.equal(checksOf(jobA).at(-1)!.source, "email");
  assert.deepEqual([statusOf(feeRowId).status, statusOf(feeRowId).project_id], ["attached", jobA]);
  assert.equal(out.message.resolvedBy, "staff@example-solar.test");
  assert.equal(rowsFor(DEFAULT_ORG_ID, "waiting").length, 0);
  // A re-read of the inbox finds it already matched: nothing new.
  const again = await run(path.join(tmp, "batch1.mbox"));
  assert.equal(again.projectMatches, 0, JSON.stringify(again));
  assert.equal(again.unmatchedMessages, 0, JSON.stringify(again));
});

await check("must pass: adding the record number to a job attaches the waiting notice on the next run (a new batch: the old one is not re-read)", async () => {
  const jobB = mkProject("Blake Sample", "2200 Sample Ave");
  const first = await run(mboxFile([CORRECTION]));
  assert.equal(first.unmatchedMessages, 1, JSON.stringify(first));
  const waiting = rowsFor(DEFAULT_ORG_ID, "waiting").find((r) => r.subject === CORRECTION.subject)!;
  assert.ok(waiting, "listed");
  await tick();
  R.createPermitCheckTarget(db, jobB, { targetType: "permit", permitType: "building", jurisdiction: "City of Anytown", portalName: "X", portalUrl: "", permitNumber: "BLD-25-0042" } as never);
  await tick();
  // The next live batch holds only an unrelated newsletter.
  const next = await run(mboxFile([{ ...NEWSLETTER, subject: "Our summer newsletter" }]));
  assert.equal(next.retriedAttached, 1, JSON.stringify(next));
  assert.deepEqual([statusOf(waiting.id).status, statusOf(waiting.id).project_id], ["attached", jobB]);
  const corrections = db.query<{ id: string }>("SELECT id FROM corrections WHERE project_id = ?", [jobB]);
  assert.equal(corrections.length, 1, "the correction reached its job");
});
await check("retry is gated: with no job change since its last try, a waiting row is not re-matched", async () => {
  const jobC = mkProject("Casey Gate", "3300 Gate Rd");
  void jobC;
  await run(mboxFile([{ subject: "Permit GTE-25-0001: corrections required", body: "Permit GTE-25-0001: corrections required, resubmit." }]));
  const row = rowsFor(DEFAULT_ORG_ID, "waiting").find((r) => /GTE-25-0001/.test(r.subject))!;
  const tried = db.get<{ last_tried_at: string }>("SELECT last_tried_at FROM email_unmatched_messages WHERE id = ?", [row.id])!.last_tried_at;
  await tick();
  // Freeze every job's "changed at" before the row's last try, then run a new batch.
  db.run("UPDATE projects SET updated_at = '2000-01-01T00:00:00.000Z'");
  db.run("UPDATE permit_check_targets SET updated_at = '2000-01-01T00:00:00.000Z'");
  db.run("UPDATE submissions SET created_at = '2000-01-01T00:00:00.000Z'");
  db.run("UPDATE email_seen_record_numbers SET created_at = '2000-01-01T00:00:00.000Z'");
  const next = await run(mboxFile([{ ...NEWSLETTER, subject: "Our autumn newsletter" }]));
  assert.equal(next.retriedAttached, 0);
  assert.equal(db.get<{ last_tried_at: string }>("SELECT last_tried_at FROM email_unmatched_messages WHERE id = ?", [row.id])!.last_tried_at, tried);
});

await check("not a job: marked, it leaves the list and a re-read inbox never brings it back", async () => {
  const file = mboxFile([{ subject: "Permit NJB-25-0001: corrections required", body: "Permit NJB-25-0001: corrections required, resubmit." }]);
  await run(file);
  const row = rowsFor(DEFAULT_ORG_ID, "waiting").find((r) => /NJB-25-0001/.test(r.subject))!;
  const out = R.dismissUnmatchedEmail(db, row.id, DEFAULT_ORG_ID, "staff@example-solar.test");
  assert.equal(out.status, "not_a_job");
  const again = await run(file);
  assert.equal(again.unmatchedMessages, 0, JSON.stringify(again));
  assert.equal(statusOf(row.id).status, "not_a_job");
  assert.ok(!rowsFor(DEFAULT_ORG_ID, "waiting").some((r) => r.id === row.id));
  await assert.rejects(R.attachUnmatchedEmail(db, row.id, jobA, DEFAULT_ORG_ID, "x"), (e: { status?: number }) => e.status === 409);
});

await check("must pass: the scan message and the morning digest show the unmatched count", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const js = fs.readFileSync(path.join(here, "..", "..", "frontend", "dashboard.js"), "utf8");
  assert.match(js, /\$\{result\.unmatchedMessages \|\| 0\} unmatched\./);
  const digest = staffDigestEmail([], new Date(2026, 2, 4, 7), { unmatchedMail: 3 });
  assert.match(digest.body, /3 agency or utility emails matched no job/);
  assert.doesNotMatch(staffDigestEmail([], new Date(2026, 2, 4, 7)).body, /matched no job/);
});
await check("deleting an attached job keeps the unmatched row, pointing at nothing", () => {
  R.deleteProject(db, jobA);
  const row = db.get<{ status: string; project_id: string | null }>("SELECT status, project_id FROM email_unmatched_messages WHERE id = ?", [feeRowId])!;
  assert.deepEqual([row.status, row.project_id], ["attached", null]);
});

console.log(failures ? `\n${failures} of ${passes + failures} unmatched-mail check(s) FAILED` : `\nAll ${passes} of ${passes} unmatched-mail checks passed`);
process.exit(failures ? 1 : 0);
