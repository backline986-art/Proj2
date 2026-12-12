// JOB MAIL IS MATCHED BEFORE IT IS THROWN AWAY AS "NOT RELEVANT" (#473).
//
// The tracker asked the words first ("a solar or permit word, and a bucket word?") and dropped what
// failed, before any job was tried. A notice naming a job's own record number or street line, in
// words no rule knows, left no row, no alert and nothing on a screen. Now the match is tried first:
// mail that names something only a job holds is that job's mail, read as an unsorted notice for a
// person; a known notice sender's mail waits in the unmatched queue at worst. Account housekeeping,
// and unknown senders' mail naming no job, are still ignored.
//
// Made-up senders, numbers and places only. Driven through the real email tracker (runEmailTracker).
//
//   npx tsx backend/test/emailMatchBeforeDrop.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "match-before-drop-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTO_STAGE_STEPS = "0";
for (const k of ["BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH", "CLIENT_NOTIFICATIONS"]) process.env[k] = "off";
for (const k of ["SMTP_HOST", "SMTP_FROM", "ANTHROPIC_API_KEY", "STAFF_ALERT_TO", "STAFF_ALERT_WEBHOOK_URL"]) delete process.env[k];

const { openDatabase } = await import("../src/db");
const R = await import("../src/repository");
const { createClient } = await import("../src/clients");

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const UNKNOWN_FROM = "Notifications <no-reply@appsportal.example>";
const KNOWN_FROM = "City of Sampleville <notices@sampleville.gov>";

const db = await openDatabase();
const clientId = createClient(db, { companyName: "Probe Solar", businessEmail: "ops@probe.test", updatesInbox: "ops@probe.test" } as never).id;
const mkJob = (n: string, record: string) => {
  const street = `${n} Probe Rd`;
  const pid = R.createProject(db, {
    owner: `Match Probe ${n}`, state: "AZ", dcKw: "8.4", acKw: "7.7", permitPath: "prescriptive",
    street, city: "Sampleville", zip: "85000", ahj: "City of Sampleville", utility: "Example Power",
  } as never).project.id;
  db.run("UPDATE projects SET client_id = ?, status = 'submitted' WHERE id = ?", [clientId, pid]);
  R.createPermitCheckTarget(db, pid, { targetType: "permit", permitType: "combo", jurisdiction: "City of Sampleville", portalName: "City portal", portalUrl: "", applicationNumber: record } as never);
  return { pid, street };
};
let seq = 0;
const deliver = async (from: string, subject: string, body: string) => {
  const file = path.join(tmp, `m${++seq}.mbox`);
  fs.writeFileSync(file, `From x@x Mon Jan 1 00:00:00 2026\nFrom: ${from}\nSubject: ${subject}\nDate: Mon, 1 Jun 2026 10:00:00 -0700\n\n${body}\n`);
  const label = path.basename(file);
  const source = R.configureEmailTrackingSource(db, { filePath: file, label }).sources.find((s) => s.label === label)!;
  const run = await R.runEmailTracker(db, { sourceId: source.id });
  await new Promise((r) => setTimeout(r, 150));
  return run;
};
const matchesOn = (pid: string) => db.query<{ email_bucket: string }>("SELECT email_bucket FROM email_project_matches WHERE project_id = ?", [pid]);
const count = (table: string): number => Number(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)?.n ?? 0);
const listItem = (pid: string) => R.getProjectList(db, { orgId: null, limit: 500 }).projects.find((p) => p.id === pid)!;

const a = mkJob("4521", "APP-24-000123");
const b = mkJob("4522", "APP-24-000456");

await check("MUST-PASS a status mail naming the job's record number in words no rule knows reaches that job", async () => {
  const run = await deliver(UNKNOWN_FROM, "Application APP-24-000123 updated", "A new comment was added to your application. Log in to view it.");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.deepEqual(matchesOn(a.pid).map((m) => m.email_bucket), ["agency_notice_unsorted"]);
});

await check("…and it is read as a notice for a person, never as an approval", () => {
  assert.equal(listItem(a.pid).readyForIssue, false);
});

await check("MUST-PASS a notice with only the job's street and \"Declined\" reaches the job at that address", async () => {
  const run = await deliver(UNKNOWN_FROM, "Update on your request", `The request for ${b.street}, Sampleville has been Declined.`);
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.deepEqual(matchesOn(b.pid).map((m) => m.email_bucket), ["agency_notice_unsorted"]);
});

await check("MUST-PASS a known notice sender's mail with no job hit waits in the unmatched queue", async () => {
  const before = count("email_unmatched_messages");
  const run = await deliver(KNOWN_FROM, "A message from the city", "You have a new message waiting. Log in to read it.");
  assert.equal(run.projectMatches, 0, JSON.stringify(run));
  assert.equal(run.unmatchedMessages, 1, JSON.stringify(run));
  assert.equal(count("email_unmatched_messages"), before + 1);
});

for (const [label, subject, body] of [
  ["a password reset", "Reset your password", "Click the link below to reset your password. This link expires in 24 hours."],
  ["a city newsletter", "Sampleville newsletter: spring events", "Join us for spring cleanup events across Sampleville this month."],
  ["a survey blast", "Tell us how we did", "Please take our short survey about your recent visit."],
  ["a mail naming the homeowner and city but nothing only the job holds", "Spring events", "Dear Match Probe 4521, join your Sampleville neighbors for spring cleanup."],
] as const) {
  await check(`MUST-EXCLUDE ${label} from an unknown sender is still ignored and attaches to nothing`, async () => {
    const matches = count("email_project_matches");
    const unmatched = count("email_unmatched_messages");
    const run = await deliver(UNKNOWN_FROM, subject, body);
    assert.equal(run.projectMatches, 0, JSON.stringify(run));
    assert.equal(run.unmatchedMessages, 0, JSON.stringify(run));
    assert.deepEqual([count("email_project_matches"), count("email_unmatched_messages")], [matches, unmatched]);
  });
}

await check("MUST-EXCLUDE a known sender's password reset naming no record is still ignored", async () => {
  const unmatched = count("email_unmatched_messages");
  const run = await deliver(KNOWN_FROM, "Reset your password", "Click the link below to reset your password.");
  assert.deepEqual([run.projectMatches, run.unmatchedMessages, count("email_unmatched_messages")], [0, 0, unmatched]);
});

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
