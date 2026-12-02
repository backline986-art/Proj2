// HANDED OFF BY HAND (2026-12-01 process review, "finish buttons" item 3).
//
// With client email off (CLIENT_NOTIFICATIONS=off) the installer handoff packet never goes, so a
// handed-off job's closeout stayed "send the installer the handoff packet" forever. Now a named
// person records that they handed it off themselves (recordHandoffByHand, the route
// /api/projects/:id/handoff-packet/by-hand, the banner's "Handed off by hand"). Checks:
//   - it clears the closeout: the Next step reads "Handed off by hand — recorded by <name> on <date>.
//     No packet was emailed." (nobody / done), audited, and NOTHING is sent (no communications row);
//   - it counts for the CURRENT handoff only: a later handoff (a newer `handoff` note) is open again;
//   MUST EXCLUDE: a project not at handoff_ready (409), a second record (409), no name (400);
//   - THE BANNER: the button shows only while the closeout is the team's (handoff_ready, who = me).
//
//   npx tsx backend/test/handoffByHand.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-by-hand-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.BACKUP_DIR = path.join(tmpDir, "backups");
process.env.PROJECT_DOCS_DIR = path.join(tmpDir, "docs");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.PORTAL_AUTOSEED = "0";
for (const k of ["BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "AHJ_FORM_RESEARCH", "FEE_RESEARCH", "PORTAL_URL_RESEARCH", "RUN_TRIAGE"]) process.env[k] = "off";
process.env.CLIENT_NOTIFICATIONS = "off"; // the review's case: client email is off
delete process.env.SMTP_HOST;
delete process.env.SMTP_FROM;
delete process.env.ANTHROPIC_API_KEY;

const { openDatabase } = await import("../src/db");
const { createClient, updateClient } = await import("../src/clients");
const R = await import("../src/repository");
const { computeNextStep } = await import("../src/nextStep");
const { recordHandoffByHand } = await import("../src/installerHandoff");

const db = await openDatabase();
type Row = Record<string, unknown>;
let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};
const status = (e: unknown): number | undefined => (e as { status?: number } | null)?.status;
const attempt = (fn: () => unknown): unknown => { try { fn(); return null; } catch (e) { return e; } };
const comms = (pid: string): number => Number(db.get<Row>("SELECT COUNT(*) AS n FROM communications WHERE project_id = ?", [pid])!.n);
const statusOf = (pid: string): string => String(db.get<Row>("SELECT status FROM projects WHERE id = ?", [pid])?.status ?? "");

let n = 0;
const makeJob = () => {
  n += 1;
  const client = createClient(db, { companyName: `Sample Install ${n}`, ccbLicenseNumber: `66${n}000`, businessEmail: `office${n}@sample${n}.test` });
  updateClient(db, client.id, { updatesInbox: `permits${n}@sample${n}.test` });
  const pid = R.createProject(db, {
    clientId: client.id, owner: `Sample Owner ${n}`, street: `${300 + n} Example Ave`, city: "Portland",
    state: "OR", zip: "97201", ahj: "Portland", utility: "PGE", dcKw: "8.6", acKw: "6.5", permitPath: "prescriptive",
  } as never).project.id;
  R.createPermitCheckTarget(db, pid, { jurisdiction: "Portland", applicationNumber: `CMB-${n}`, permitType: "combo" } as never);
  const detail = R.createPermitCheckTarget(db, pid, { jurisdiction: "PGE", applicationNumber: `NM-${n}`, permitType: "nem", targetType: "nem" } as never);
  const byNumber = Object.fromEntries(detail.permitCheckTargets.map((t) => [t.applicationNumber, t.id]));
  return { pid, permitTarget: byNumber[`CMB-${n}`], nemTarget: byNumber[`NM-${n}`] };
};
const read = (pid: string, targetId: string, text: string) => R.recordPermitStatusCheck(db, pid, { targetId, source: "manual", rawStatusText: text });

const notYet = makeJob();
const job = makeJob();
await read(job.pid, job.permitTarget, "Permit issued. Download permit card from the portal.");
await read(job.pid, job.nemTarget, "Interconnection application approved. Permission to operate granted.");
await new Promise((r) => setTimeout(r, 100));
const commsBefore = comms(job.pid);

await check("premise: handed off with client email off — no packet went, the closeout is the team's", () => {
  assert.equal(statusOf(job.pid), "handoff_ready");
  const step = computeNextStep(db, job.pid);
  assert.equal(step.key, "handoff_ready");
  assert.equal(step.who, "me");
});
await check("MUST EXCLUDE: a project not at handoff_ready is a 409; no name is a 400; nothing written", () => {
  assert.equal(status(attempt(() => recordHandoffByHand(db, notYet.pid, { by: "Lee Handler" }))), 409);
  assert.equal(status(attempt(() => recordHandoffByHand(db, job.pid, { by: "" }))), 400);
  assert.equal(db.get<Row>("SELECT handoff_by_hand_at FROM projects WHERE id = ?", [job.pid])!.handoff_by_hand_at, "");
});
await check("BY HAND: clears the closeout as the person's act, audited, and sends nothing", () => {
  const rec = recordHandoffByHand(db, job.pid, { by: "Lee Handler", note: "Called the crew lead." });
  assert.equal(rec.deliveryStatus, "by_hand");
  assert.equal(rec.by, "Lee Handler");
  const step = computeNextStep(db, job.pid);
  assert.equal(step.who, "nobody");
  assert.equal(step.urgency, "done");
  assert.match(step.headline, /^Handed off by hand — recorded by Lee Handler on \d{4}-\d{2}-\d{2}\. No packet was emailed\.$/);
  assert.doesNotMatch(step.headline, /went to|sent to/i, "never reads as a packet that was sent");
  assert.ok(db.get("SELECT id FROM audit_logs WHERE project_id = ? AND action = 'installer_handoff.by_hand' AND actor_name = 'Lee Handler'", [job.pid]));
  assert.equal(comms(job.pid), commsBefore, "no communications row");
});
await check("MUST EXCLUDE: a second record is a 409 and the first one's date stands", () => {
  const was = db.get<Row>("SELECT handoff_by_hand_at FROM projects WHERE id = ?", [job.pid])!.handoff_by_hand_at;
  assert.equal(status(attempt(() => recordHandoffByHand(db, job.pid, { by: "Lee Handler" }))), 409);
  assert.equal(db.get<Row>("SELECT handoff_by_hand_at FROM projects WHERE id = ?", [job.pid])!.handoff_by_hand_at, was);
});
await check("CURRENT HANDOFF ONLY: a later handoff (a newer handoff note) is the team's again", async () => {
  await new Promise((r) => setTimeout(r, 5));
  // Fixture: the transition's own note, as triggerHandoffIfReady writes it when the job comes back.
  db.run("INSERT INTO project_notes (id, project_id, note_type, body, created_by, created_at) VALUES (?, ?, 'handoff', 'again', 'system', ?)",
    [`note-${job.pid}`, job.pid, new Date().toISOString()]);
  const step = computeNextStep(db, job.pid);
  assert.equal(step.who, "me", step.headline);
});

const job2 = makeJob();
await read(job2.pid, job2.permitTarget, "Permit issued. Download permit card from the portal.");
await read(job2.pid, job2.nemTarget, "Interconnection application approved. Permission to operate granted.");
await new Promise((r) => setTimeout(r, 100));
await check("MUST EXCLUDE: a later DRAFT send (Send pressed, mail not set up) does not reopen a by-hand handoff", async () => {
  recordHandoffByHand(db, job2.pid, { by: "Lee Handler" });
  await new Promise((r) => setTimeout(r, 5));
  delete process.env.CLIENT_NOTIFICATIONS; // client email on, SMTP unset: the press records a draft
  try {
    const { sendInstallerHandoff } = await import("../src/installerHandoff");
    const res = await sendInstallerHandoff(db, R.getProjectDetail(db, job2.pid).project, { trigger: "manual", actor: "Lee Handler" });
    assert.equal(res.deliveryStatus, "draft", res.detail);
  } finally {
    process.env.CLIENT_NOTIFICATIONS = "off";
  }
  const step = computeNextStep(db, job2.pid);
  assert.equal(step.who, "nobody", step.headline);
  assert.match(step.headline, /^Handed off by hand/);
});

// ── THE BANNER ──────────────────────────────────────────────────────────────────────────────────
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
const banner = new Function([
  cut("esc"), cut("humanize"), "function stageLabelFor() { return ''; }",
  cut("NEXT_STEP_WHO", true), cut("NEXT_STEP_PROBLEM_KEYS", true), cut("clientAskLine"), cut("nextStepBannerHtml"),
  "return nextStepBannerHtml;",
].join("\n"))() as (step: unknown, ctx: unknown) => { html: string };
const step = (over: Record<string, unknown>) => ({ key: "handoff_ready", who: "me", urgency: "today", headline: "x", why: [], button: null, gateChecked: true, ...over });
await check("BANNER: the team's closeout offers Handed off by hand", () => {
  assert.match(banner(step({}), {}).html, /data-handoff-by-hand/);
});
await check("BANNER MUST EXCLUDE: not once it is handed off (nobody), nor on any other step", () => {
  assert.doesNotMatch(banner(step({ who: "nobody", urgency: "done" }), {}).html, /data-handoff-by-hand/);
  assert.doesNotMatch(banner(step({ key: "waiting_on_agency" }), {}).html, /data-handoff-by-hand/);
});

if (failures) { console.error(`\n${failures} handoffByHand test(s) failed.`); process.exit(1); }
console.log("\nAll handoffByHand tests passed.");
process.exit(0);
