// PARK UNTIL A DATE, WITH A REASON (2026-12-01 process review, "finish buttons" item 5).
//
// A named person sets a job's team step aside until a date (parkProject, POST /api/projects/:id/park).
// Checks:
//   - parked: the answer is `parked` (nobody / waiting — never done), its headline names the date, the
//     person and the reason, the step it set aside is the first why; on BOTH tiers (the project page's
//     full answer and the board's list answer), and the staff digest no longer lists it;
//   - THE DATE BOUNDARY: in force the day before, back by itself at the start of the date;
//   - take off park restores the step at once; parking and unparking are audited;
//   MUST EXCLUDE: a running clock is never hidden (an overdue correction arriving while parked shows);
//     a past / today / unreadable date, no reason, no name are 400s; a step a park may not hide and an
//     archived job are 409s; unpark of a job not parked is a 409; nothing else about the job changes
//     (status untouched) and nothing is sent.
//   - THE BANNER (lifted out of dashboard.js): "Park until…" only where the server says parkable;
//     a parked step offers "Take off park" and never reads "nothing is asked"; the chip names the date.
//
//   npx tsx backend/test/parkUntilDate.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "park-until-date-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.PORTAL_AUTOSEED = "0";
process.env.CLIENT_NOTIFICATIONS = "off";
for (const k of ["BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "AHJ_FORM_RESEARCH", "FEE_RESEARCH", "PORTAL_URL_RESEARCH", "RUN_TRIAGE"]) process.env[k] = "off";
delete process.env.SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const { openDatabase } = await import("../src/db");
const R = await import("../src/repository");
const { computeNextStep, decideNextStep, loadFullNextStepFacts, parkInForce } = await import("../src/nextStep");
const { parkProject, unparkProject } = await import("../src/projectPark");
const { buildStaffDigest } = await import("../src/staffAlerts");

const db = await openDatabase();
type Row = Record<string, unknown>;
let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};
const status = (e: unknown): number | undefined => (e as { status?: number } | null)?.status;
const attempt = (fn: () => unknown): unknown => { try { fn(); return null; } catch (e) { return e; } };
const p2 = (n: number) => String(n).padStart(2, "0");
const localDate = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const daysFromNow = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));

const newProject = (owner: string) => R.createProject(db, {
  owner, street: "40 Placeholder Rd", city: "Exampleton", state: "WA", zip: "98000",
  ahj: "Exampleton", utility: "Pacific Power", dcKw: "5", acKw: "4",
} as never).project.id;
const listStep = (pid: string) => R.getProjectList(db, { limit: 500 } as never).projects.find((p: { id: string }) => p.id === pid)!.nextStep!;
const orgOf = (pid: string) => String(db.get<Row>("SELECT org_id FROM projects WHERE id = ?", [pid])!.org_id ?? "");

const pid = newProject("Park Sample");
const before = computeNextStep(db, pid);
const statusBefore = String(db.get<Row>("SELECT status FROM projects WHERE id = ?", [pid])!.status);
const comms = () => Number(db.get<Row>("SELECT COUNT(*) AS n FROM communications")!.n);
const commsBefore = comms();
const UNTIL = daysFromNow(5);

const digestBefore = await buildStaffDigest(db, orgOf(pid));
await check("premise: the job's step is the team's, the server says it may be parked, and the staff digest lists it", () => {
  assert.equal(before.who, "me", before.headline);
  assert.equal(before.parkable, true, before.key);
  assert.match(digestBefore.body, new RegExp(pid));
});
await check("MUST EXCLUDE: a past / today / unreadable date, no reason, no name are 400s; nothing written", () => {
  for (const until of [daysFromNow(-1), daysFromNow(0), "next week", "2026-13-45", ""]) {
    assert.equal(status(attempt(() => parkProject(db, pid, { until, reason: "Homeowner away", by: "Alex Parker" }))), 400, until);
  }
  assert.equal(status(attempt(() => parkProject(db, pid, { until: UNTIL, reason: " ", by: "Alex Parker" }))), 400);
  assert.equal(status(attempt(() => parkProject(db, pid, { until: UNTIL, reason: "Homeowner away", by: "" }))), 400);
  assert.equal(status(attempt(() => parkProject(db, pid, { until: daysFromNow(400), reason: "Homeowner away", by: "Alex Parker" }))), 400);
  assert.equal(db.get<Row>("SELECT parked_until FROM projects WHERE id = ?", [pid])!.parked_until, "");
});
await check("PARKED (full tier): parked / nobody / waiting, the date, person and reason; the set-aside step is the first why", () => {
  const step = parkProject(db, pid, { until: UNTIL, reason: "Homeowner away until then", by: "Alex Parker" });
  assert.equal(step.key, "parked");
  assert.equal(step.who, "nobody");
  assert.equal(step.urgency, "waiting");
  assert.notEqual(step.urgency, "done");
  assert.equal(step.headline, `Parked until ${UNTIL} by Alex Parker: Homeowner away until then`);
  assert.equal(step.why[0].text, `Set aside: ${before.headline}`);
  assert.deepEqual({ until: step.parked?.until, by: step.parked?.by }, { until: UNTIL, by: "Alex Parker" });
  assert.ok(db.get("SELECT id FROM audit_logs WHERE project_id = ? AND action = 'project.parked' AND actor_name = 'Alex Parker'", [pid]));
});
await check("PARKED (list tier): the board's answer is parked too, and the staff digest no longer lists the job", async () => {
  const step = listStep(pid);
  assert.equal(step.key, "parked");
  assert.match(step.headline, new RegExp(`^Parked until ${UNTIL}`));
  const digest = await buildStaffDigest(db, orgOf(pid));
  assert.doesNotMatch(digest.body, new RegExp(pid));
  assert.equal(digest.count, digestBefore.count - 1);
});
await check("NOTHING ELSE CHANGES: the status is untouched and nothing is sent", () => {
  assert.equal(String(db.get<Row>("SELECT status FROM projects WHERE id = ?", [pid])!.status), statusBefore);
  assert.equal(comms(), commsBefore);
});
await check("DATE BOUNDARY: in force the day before, back by itself at the start of the date", () => {
  const park = { until: UNTIL, reason: "x", by: "y", at: "" };
  const startOfDate = new Date(`${UNTIL}T00:00:00`).getTime();
  assert.equal(parkInForce(park, startOfDate - 1), true);
  assert.equal(parkInForce(park, startOfDate), false);
  const facts = loadFullNextStepFacts(db, pid);
  assert.equal(decideNextStep(facts, startOfDate - 1).key, "parked");
  assert.equal(decideNextStep(facts, startOfDate).key, before.key, "the rule table's own answer is back");
});
await check("MUST EXCLUDE: a running clock is never hidden — an overdue correction arriving while parked shows", () => {
  const other = newProject("Park Clock");
  parkProject(db, other, { until: UNTIL, reason: "Waiting on the homeowner", by: "Alex Parker" });
  R.addManualCorrection(db, other, "Revise the attachment detail.", "manual", { noticedAt: new Date(Date.now() - 30 * 86_400_000).toISOString() });
  const step = computeNextStep(db, other);
  assert.equal(step.key, "correction_overdue", step.headline);
  assert.equal(step.parkable, undefined, "and it is not offered for parking");
  assert.equal(status(attempt(() => parkProject(db, other, { until: UNTIL, reason: "Again", by: "Alex Parker" }))), 409);
});
await check("MUST EXCLUDE: news after the park shows — a new (not overdue) correction recorded since is not hidden", async () => {
  const other = newProject("Park News");
  parkProject(db, other, { until: UNTIL, reason: "Waiting on the homeowner", by: "Alex Parker" });
  assert.equal(computeNextStep(db, other).key, "parked");
  await new Promise((r) => setTimeout(r, 5));
  R.addManualCorrection(db, other, "Add the conductor schedule to sheet E-2.");
  const step = computeNextStep(db, other);
  assert.notEqual(step.key, "parked", step.headline);
  assert.notEqual(listStep(other).key, "parked", "the board shows it too");
});
await check("MUST EXCLUDE: an answer with a draft on a portal, or an approved filing to make, is never parkable", async () => {
  const { stepParkable } = await import("../src/nextStep");
  assert.equal(stepParkable({ key: "gate_blocked", who: "me", urgency: "today", hasStagedDraft: true }), false);
  assert.equal(stepParkable({ key: "approved_awaiting_filing", who: "me", urgency: "today", hasStagedDraft: false }), false);
  assert.equal(stepParkable({ key: "gate_blocked", who: "me", urgency: "today", hasStagedDraft: false }), true, "premise: the same step with no draft is");
});
await check("TAKE OFF PARK: the step is back at once, audited; a job not parked is a 409", () => {
  const step = unparkProject(db, pid, { by: "Alex Parker" });
  assert.equal(step.key, before.key);
  assert.ok(db.get("SELECT id FROM audit_logs WHERE project_id = ? AND action = 'project.unparked'", [pid]));
  assert.equal(status(attempt(() => unparkProject(db, pid, { by: "Alex Parker" }))), 409);
});
await check("MUST EXCLUDE: an archived job cannot be parked", () => {
  const arch = newProject("Park Archived");
  db.run("UPDATE projects SET archived_at = ? WHERE id = ?", [new Date().toISOString(), arch]);
  assert.equal(status(attempt(() => parkProject(db, arch, { until: UNTIL, reason: "Nothing to do", by: "Alex Parker" }))), 409);
});

// ── THE BANNER AND THE CHIP ─────────────────────────────────────────────────────────────────────
const here = path.dirname(fileURLToPath(import.meta.url));
const dashboard = fs.readFileSync(path.join(here, "..", "..", "frontend", "dashboard.js"), "utf8").replace(/\r\n/g, "\n");
const cut = (name: string, isConst = false): string => {
  const m = new RegExp(isConst ? `^const ${name} = ` : `^function ${name}\\(`, "m").exec(dashboard);
  if (!m) throw new Error(`dashboard.js: could not find ${name}`);
  let depth = 0, end = -1;
  for (let j = dashboard.indexOf(isConst ? (dashboard[m.index + `const ${name} = `.length]) : "{", m.index); j < dashboard.length; j++) {
    const ch = dashboard[j];
    if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") { depth--; if (depth === 0) { end = j + 1; break; } }
  }
  return dashboard.slice(m.index, end) + (isConst ? ";" : "");
};
// eslint-disable-next-line no-new-func
const ui = new Function([
  cut("esc"), cut("humanize"), "function stageLabelFor() { return ''; }",
  cut("NEXT_STEP_WHO", true), cut("NEXT_STEP_PROBLEM_KEYS", true), cut("clientAskLine"), cut("nextStepBannerHtml"),
  cut("NEXT_STEP_CHIP", true), cut("WAITING_ON_LABEL", true), cut("nextStepChip"),
  "return { banner: nextStepBannerHtml, chip: nextStepChip };",
].join("\n"))() as { banner: (s: unknown, c: unknown) => { html: string }; chip: (s: unknown) => { label: string; key: string } };
const step = (over: Record<string, unknown>) => ({ key: "qc_not_run", who: "me", urgency: "today", headline: "Run QC.", why: [], button: null, gateChecked: true, ...over });

await check("BANNER: Park until… only where the server says parkable", () => {
  assert.match(ui.banner(step({ parkable: true }), {}).html, /data-park="1"/);
  assert.doesNotMatch(ui.banner(step({}), {}).html, /data-park=/, "no parkable flag, no button");
  assert.doesNotMatch(ui.banner(step({ key: "portal_paused" }), {}).html, /data-park=/);
});
await check("BANNER: a parked step offers Take off park and never reads 'nothing is asked'; the chip names the date", () => {
  const parked = step({ key: "parked", who: "nobody", urgency: "waiting", headline: `Parked until ${UNTIL} by Alex Parker: Homeowner away` });
  const html = ui.banner(parked, {}).html;
  assert.match(html, /data-unpark="1"/);
  assert.doesNotMatch(html, /data-park="1"/);
  assert.doesNotMatch(html, /nothing is asked/);
  const chip = ui.chip(parked);
  assert.equal(chip.label, `Parked until ${UNTIL}`);
  assert.equal(chip.key, "waiting");
});

if (failures) { console.error(`\n${failures} parkUntilDate test(s) failed.`); process.exit(1); }
console.log("\nAll parkUntilDate tests passed.");
process.exit(0);
