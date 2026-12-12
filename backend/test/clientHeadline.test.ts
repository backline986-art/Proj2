// THE CLIENT TRACKER'S HEADLINE FOLLOWS THE FURTHEST TRUE FACT (#734).
//
// The two-client soft run on main f35f850 found the job headline reading the project status alone:
// "Approved — ready for installation" on a job with installation, the final and PTO all recorded;
// "Submitted — awaiting agency review" on a job where only the interconnection had gone in; and
// "Ready to file" on jobs whose staff board said "Payment due". Pinned here: the pure headline rule
// (clientHeadline) and both public payloads (tracker and status link) on a scratch database.
// Synthetic data only.
//
//   npx tsx backend/test/clientHeadline.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "client-headline-test-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SKIP_CODE_RESEARCH = "1";
delete process.env.SMTP_HOST;
delete process.env.SMTP_FROM;
delete process.env.CLIENT_NOTIFICATIONS;

const { openDatabase } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { createProject } = await import("../src/repository");
const { ensureClientPortalToken, clientPortalPayload, publicProjectStatusPayload, clientHeadline } = await import("../src/clientPortal");
const { ensureStatusShareToken } = await import("../src/clientNotifier");
const { recordProjectMilestone } = await import("../src/clientTimeline");
type ClientTimeline = import("../../shared/src/types").ClientTimeline;
type TrackProgress = import("../src/submittalTracks").TrackProgress;

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

// ── the pure rule ─────────────────────────────────────────────────────────────────────────
const tl = (...done: string[]): ClientTimeline => ({ steps: done.map((key) => ({ key, label: key, state: "done", at: null, detail: "" })) as never });
const tracks = (...statuses: string[]): { tracks: TrackProgress[] } => ({
  tracks: statuses.map((status, i) => ({ type: (["building", "electrical", "nem"] as const)[i], status, filedAt: status === "not_started" || status === "staged" ? null : "2026-11-01T00:00:00.000Z", doneAt: null })) as TrackProgress[],
});

await check("milestones recorded → the furthest one is the headline, whatever the status says", () => {
  const base = "Approved — ready for installation";
  assert.equal(clientHeadline({ base, statusKey: "handoff_ready", timeline: tl("permit_issued", "installed"), progress: null }), "Installed");
  assert.equal(clientHeadline({ base, statusKey: "handoff_ready", timeline: tl("installed", "final_passed"), progress: null }), "Final inspection passed");
  assert.equal(clientHeadline({ base, statusKey: "handoff_ready", timeline: tl("installed", "final_passed", "pto_requested"), progress: null }), "Installed — permission to operate requested");
  assert.equal(clientHeadline({ base, statusKey: "handoff_ready", timeline: tl("installed", "final_passed", "pto_requested", "pto_granted"), progress: null }), "Permission to operate granted");
  assert.equal(clientHeadline({ base, statusKey: "handoff_ready", timeline: tl("permit_issued"), progress: null }), base, "no milestone: the status's own words");
});

await check("some filings not in → never 'Submitted' for the whole job", () => {
  const base = "Submitted — awaiting agency review";
  const h = clientHeadline({ base, statusKey: "submitted", timeline: tl(), progress: tracks("not_started", "not_started", "submitted") });
  assert.equal(h, "Partly submitted — 1 of 3 filings in, the rest being prepared");
  assert.doesNotMatch(h, /^Submitted/);
  assert.equal(clientHeadline({ base, statusKey: "submitted", timeline: tl(), progress: tracks("submitted", "in_review", "issued") }), base, "all in: unchanged");
  assert.equal(clientHeadline({ base, statusKey: "submitted", timeline: tl(), progress: tracks("submitted") }), base, "a one-filing job: unchanged");
});

await check("Keelix waiting on the client is said before 'Ready to file'; milestones still win", () => {
  assert.equal(clientHeadline({ base: "Ready to file", statusKey: "ready_to_stage", timeline: tl(), progress: null, waitingOn: "Waiting on you — the filing fee is due before we file" }),
    "Waiting on you — the filing fee is due before we file");
  assert.equal(clientHeadline({ base: "x", statusKey: "handoff_ready", timeline: tl("installed"), progress: null, waitingOn: "Waiting on you" }), "Installed");
});

// ── both public payloads, scratch database ────────────────────────────────────────────────
const db = await openDatabase();
const client = createClient(db, { companyName: "Headline Solar", ccbLicenseNumber: "734001", businessEmail: "ops@headline.test" });
const mk = (owner: string, street: string, clientId = client.id) => createProject(db, {
  clientId, owner, street, city: "Coos Bay", state: "OR", ahj: "City of Coos Bay", utility: "Pacific Power", dcKw: "8", acKw: "6.4",
}).project;
const token = ensureClientPortalToken(db, client.id);
const trackerStatus = (projectId: string) => clientPortalPayload(db, token)!.projects.find((p) => p.id === projectId)!.status;
let seq = 0;
const at = "2026-11-01T12:00:00.000Z";
const submit = (projectId: string, permitType: string, app: string) => db.run(
  `INSERT INTO submissions (id, project_id, submission_type, status, application_number, permit_type, submitted_at, created_at)
   VALUES (?, ?, ?, 'submitted', ?, ?, ?, ?)`,
  [`sub-${++seq}`, projectId, permitType === "nem" ? "interconnection" : "permit", app, permitType, at, at],
);

await check("tracker + status link: only the NEM filed → not 'Submitted — awaiting agency review'", () => {
  const job = mk("Partial Owner", "1 Partial St");
  submit(job.id, "nem", "APP-734001");
  db.run("UPDATE projects SET status = 'submitted' WHERE id = ?", [job.id]);
  const s = trackerStatus(job.id);
  assert.match(s, /^Partly submitted — 1 of \d filings in/, s);
  const link = publicProjectStatusPayload(db, ensureStatusShareToken(db, job.id))!;
  assert.match(link.project.statusText, /^Partly submitted — 1 of \d filings in/);
});

await check("tracker + status link: installed, final passed, PTO requested and granted → 'Permission to operate granted'", () => {
  const job = mk("Closeout Owner", "2 Closeout St");
  db.run("UPDATE projects SET status = 'handoff_ready' WHERE id = ?", [job.id]);
  assert.match(trackerStatus(job.id), /^Approved — ready for installation/, "premise: no milestone yet");
  const now = new Date("2026-11-10T12:00:00.000Z");
  recordProjectMilestone(db, job.id, { milestone: "installed", at: "2026-11-05", recordedBy: "pm@keelix.test", now });
  assert.equal(trackerStatus(job.id), "Installed");
  for (const m of ["final_passed", "pto_requested", "pto_granted"] as const) recordProjectMilestone(db, job.id, { milestone: m, at: "2026-11-06", recordedBy: "pm@keelix.test", now });
  assert.equal(trackerStatus(job.id), "Permission to operate granted");
  assert.equal(publicProjectStatusPayload(db, ensureStatusShareToken(db, job.id))!.project.statusText, "Permission to operate granted");
});

await check("tracker: a per-submission client's unpaid job waiting on payment reads 'Waiting on you', never 'Ready to file'", () => {
  const payer = createClient(db, { companyName: "Payer Solar", ccbLicenseNumber: "734002", businessEmail: "ops@payer.test", billingMode: "per_submission" });
  const job = mk("Payer Owner", "3 Payer St", payer.id);
  db.run("UPDATE projects SET status = 'ready_to_stage' WHERE id = ?", [job.id]);
  db.run("DELETE FROM qc_results WHERE project_id = ?", [job.id]);
  db.run("DELETE FROM human_review_items WHERE project_id = ?", [job.id]);
  db.run(`INSERT INTO qc_results (id, project_id, rule_id, rule_name, qc_status, message, severity, created_at) VALUES ('qc-734', ?, 'premise', 'premise', 'pass', 'ok', 'info', ?)`, [job.id, at]);
  const payerToken = ensureClientPortalToken(db, payer.id);
  const s = clientPortalPayload(db, payerToken)!.projects.find((p) => p.id === job.id)!.status;
  assert.equal(s, "Waiting on you — the filing fee is due before we file");
});

if (failures) { console.error(`\nclientHeadline: ${failures} check(s) failed`); process.exit(1); }
console.log("\nclientHeadline: all checks passed");
process.exit(0);
