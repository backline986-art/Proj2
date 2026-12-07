// WHO A JOB BELONGS TO (#432, #435, #437; owner rulings 2026-12-03). In-process; the routes are
// pinned against the real server in jobAssigneeRoutes.test.ts.
//
//   MUST PASS   — a folder dropped by a signed-in person is assigned to that person when the project
//                 appears; "nobody" leaves it unassigned; a bulk assign of 5 jobs writes 5 audit rows
//                 naming the actor; a takeover is never refused and its audit row names BOTH people;
//                 an alert on an assigned job is addressed to the assignee with the shared list
//                 copied; an unassigned job's alert goes to the shared list only.
//   MUST NOT    — a drop with no signed-in person (an API key, sign-in off) assigns anybody; a bulk
//                 assign reaches a job outside the caller's org (404, and NOTHING is written); an
//                 alert reaches a client address (an assignee login sharing the client's address is
//                 not used); alerts off sends anything (an assignee never turns them on); one alert
//                 is sent twice; another org's login is addressed.
//
// KILL TESTS: drop the assignDroppedJob call in runBulkJobFolder → "dropped folder is the dropper's"
// fails; move the org check inside the write loop → "nothing written" fails; drop emailRoute's
// assignee → the assignee checks fail; drop its `on` guard → "alerts off" fails; drop
// clientSideAddresses → the client-address check fails.
//
// Synthetic data only (example.test / .invalid domains, made-up names). No network but loopback.
//   npx tsx backend/test/jobAssignee.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "job-assignee-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_TEST_SEAMS = "1";
process.env.BATCH_UPLOAD_DIR = path.join(scratch, "uploads");
process.env.AUTH_ENABLED = "true";
delete process.env.EMAIL_INTAKE_ADDRESS;
delete process.env.ANTHROPIC_API_KEY;

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { createUser } = await import("../src/users");
const repo = await import("../src/repository");
const ja = await import("../src/jobAssignee");
const { startDrop, runBulkJobFolder, setBulkDropExtractorForTests, previewUploadedDrop } = await import("../src/bulkJobDrop");
const sa = await import("../src/staffAlerts");
const { PDFDocument, StandardFonts } = await import("pdf-lib");
const { default: AdmZip } = await import("adm-zip");

let failures = 0;
const run = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.stack || err.message : String(err)}`); }
};
const rejects = async (fn: () => unknown, status: number, label: string): Promise<void> => {
  try { await fn(); } catch (err) { assert.equal((err as { status?: number }).status, status, `${label}: ${(err as Error).message}`); return; }
  assert.fail(`${label}: expected HTTP ${status}, nothing was thrown`);
};

const db = await openDatabase();
const ORG_B = "org-assign-b";
db.run("INSERT INTO orgs (id, name, edition, created_at) VALUES (?, ?, 'full', ?)", [ORG_B, ORG_B, new Date().toISOString()]);
const client = createClient(db, { companyName: "Assign Test Solar (synthetic)", businessEmail: "office@client.example.test" });
const clientB = createClient(db, { companyName: "Org B Solar (synthetic)", businessEmail: "office@orgb.example.test" }, ORG_B);
const dana = createUser(db, { name: "Dana Staff", email: "dana@team.example.test" });
const lee = createUser(db, { name: "Lee Staff", email: "lee@team.example.test" });
// A login whose address is ALSO the client's: a staff alert must never be addressed to it.
const shared = createUser(db, { name: "Shared Box", email: "office@client.example.test" });
const bUser = createUser(db, { name: "Org B Staff", email: "b@orgb.example.test", orgId: ORG_B });

let n = 0;
function newProject(orgId = DEFAULT_ORG_ID, clientId = client.id): string {
  n += 1;
  const made = repo.createProject(db, {
    clientId, owner: "Pat Example", street: `${100 + n} Synthetic Way`, city: "Testville", state: "OR", zip: "97000",
    ahj: "Test City", utility: "Test Power", dcKw: "6", acKw: "5",
  } as never, orgId) as { project?: { id: string }; id?: string };
  return String(made.project?.id ?? made.id);
}
const assigneeOf = (pid: string) => db.get<{ assigned_user_id: string | null }>("SELECT assigned_user_id FROM projects WHERE id = ?", [pid])?.assigned_user_id ?? null;
const audits = (pid: string, action: string) => db.query<{ actor_name: string; details: string }>(
  "SELECT actor_name, details FROM audit_logs WHERE project_id = ? AND action = ? ORDER BY created_at, rowid", [pid, action]);

// ── #432: bulk assign, take, nobody ──────────────────────────────────────────────────────────
await run("bulk assign: 5 jobs, one act, 5 audit rows naming the actor and the assignee", () => {
  const ids = [1, 2, 3, 4, 5].map(() => newProject());
  const changes = ja.assignJobs(db, ids, dana.id, DEFAULT_ORG_ID, "Lee Staff", "bulk");
  assert.equal(changes.filter((c) => c.kind === "assigned").length, 5);
  for (const pid of ids) {
    assert.equal(assigneeOf(pid), dana.id);
    const rows = audits(pid, "project.assigned");
    assert.equal(rows.length, 1, `one row for ${pid}`);
    assert.equal(rows[0].actor_name, "Lee Staff");
    assert.match(rows[0].details, /"assignee":"Dana Staff"/);
    assert.match(rows[0].details, /"via":"bulk"/);
  }
  // Again, unchanged: nothing more is written.
  ja.assignJobs(db, ids, dana.id, DEFAULT_ORG_ID, "Lee Staff", "bulk");
  assert.equal(audits(ids[0], "project.assigned").length, 1, "an unchanged job writes no second row");
});

await run("rule 6: a bulk assign holding ONE job of another org is a 404 and writes nothing at all", async () => {
  const mine = [newProject(), newProject()];
  const theirs = newProject(ORG_B, clientB.id);
  await rejects(() => ja.assignJobs(db, [...mine, theirs], dana.id, DEFAULT_ORG_ID, "Dana Staff", "bulk"), 404, "mixed bulk");
  for (const pid of [...mine, theirs]) {
    assert.equal(assigneeOf(pid), null, "nothing assigned");
    assert.equal(audits(pid, "project.assigned").length, 0, "nothing audited");
  }
  // Another org's login is never an assignee here, and an org-B job cannot be handed out from A.
  await rejects(() => ja.assignJobs(db, mine, bUser.id, DEFAULT_ORG_ID, "Dana Staff", "bulk"), 400, "org B's login");
  await rejects(() => ja.assignJobs(db, [theirs], null, DEFAULT_ORG_ID, "Dana Staff", "picker"), 404, "org B's job");
});

// ── #435: takeover is never refused, and is recorded with both names ─────────────────────────
await run("takeover: Lee takes Dana's job, never refused; project.taken_over names both people", () => {
  const pid = newProject();
  ja.assignJobs(db, [pid], dana.id, DEFAULT_ORG_ID, "Dana Staff", "take");
  const [change] = ja.assignJobs(db, [pid], lee.id, DEFAULT_ORG_ID, "Lee Staff", "take");
  assert.equal(change.kind, "taken_over");
  assert.equal(change.previousName, "Dana Staff");
  assert.equal(assigneeOf(pid), lee.id);
  const rows = audits(pid, "project.taken_over");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actor_name, "Lee Staff");
  assert.match(rows[0].details, /"assignee":"Lee Staff"/);
  assert.match(rows[0].details, /"previous":"Dana Staff"/);
  // Back to nobody: an ordinary assignment row with the previous holder named.
  const [cleared] = ja.assignJobs(db, [pid], null, DEFAULT_ORG_ID, "Lee Staff", "picker");
  assert.equal(cleared.kind, "unassigned");
  assert.match(audits(pid, "project.assigned").at(-1)!.details, /"previous":"Lee Staff"/);
});

// ── #432: the dropper owns the drop's jobs ───────────────────────────────────────────────────
await run("drop assignee: signed in = that person; 'nobody' = nobody; no person (API key / sign-in off) = nobody", async () => {
  const me = { id: dana.id, orgId: DEFAULT_ORG_ID };
  assert.equal(ja.resolveDropAssignee(db, DEFAULT_ORG_ID, me, undefined), dana.id);
  assert.equal(ja.resolveDropAssignee(db, DEFAULT_ORG_ID, me, "me"), dana.id);
  assert.equal(ja.resolveDropAssignee(db, DEFAULT_ORG_ID, me, "nobody"), null);
  assert.equal(ja.resolveDropAssignee(db, DEFAULT_ORG_ID, me, lee.id), lee.id, "a colleague may be named");
  assert.equal(ja.resolveDropAssignee(db, DEFAULT_ORG_ID, null, undefined), null, "no signed-in person");
  assert.equal(ja.resolveDropAssignee(db, ORG_B, me, undefined), null, "a superadmin dropping for another org is not that org's assignee");
  await rejects(() => ja.resolveDropAssignee(db, DEFAULT_ORG_ID, me, bUser.id), 400, "another org's login named");
});

async function pdf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  lines.forEach((line, i) => page.drawText(line, { x: 40, y: 740 - i * 18, size: 11, font }));
  return Buffer.from(await doc.save());
}
setBulkDropExtractorForTests(async (t) => {
  const street = /Address: ([^,]+), ([^,]+), ([A-Z]{2}) (\d{5})/.exec(t.planText);
  return {
    provider: "claude",
    fields: street ? {
      street: { value: street[1], confidence: 0.95 }, city: { value: street[2], confidence: 0.95 },
      state: { value: street[3], confidence: 0.95 }, zip: { value: street[4], confidence: 0.95 },
      owner: { value: "Pat Example", confidence: 0.9 }, utility: { value: "Test Power", confidence: 0.9 },
    } : {},
    lowConfidenceFields: [],
    notes: "",
  } as never;
});
async function dropOne(street: string, assigneeFor?: (orgId: string) => string | null): Promise<string | null> {
  const zip = new AdmZip();
  zip.addFile(`Job ${street}/planset.pdf`, await pdf(["PV-1 COVER SHEET", "SOLAR PHOTOVOLTAIC SYSTEM", `Address: ${street}, Salem, OR 97301`]));
  const scope = { orgId: DEFAULT_ORG_ID, crossOrg: false };
  const preview = previewUploadedDrop(db, scope, client.id, zip.toBuffer());
  startDrop(db, scope, { clientId: client.id, uploadId: preview.uploadId }, "dana@team.example.test", assigneeFor);
  const job = db.get<{ id: string; org_id: string; payload: string }>("SELECT id, org_id, payload FROM job_queue WHERE job_type = 'bulk_job_folder' ORDER BY created_at DESC, rowid DESC LIMIT 1")!;
  const out = await runBulkJobFolder(db, { id: job.id, orgId: job.org_id, payload: JSON.parse(job.payload) });
  return out.projectId;
}

await run("a folder dropped by a signed-in person is assigned to that person when the project appears", async () => {
  const pid = await dropOne("901 Dropper Way", (org) => ja.resolveDropAssignee(db, org, { id: dana.id, orgId: DEFAULT_ORG_ID }, undefined));
  assert.ok(pid, "the folder made a project");
  assert.equal(assigneeOf(pid!), dana.id);
  assert.match(audits(pid!, "project.assigned")[0].details, /"via":"drop"/);
});
await run("'nobody' on the drop screen, and a drop with no person (API key, sign-in off), assign nobody", async () => {
  const nobody = await dropOne("902 Nobody Way", (org) => ja.resolveDropAssignee(db, org, { id: dana.id, orgId: DEFAULT_ORG_ID }, "nobody"));
  const apiKey = await dropOne("903 Key Way", (org) => ja.resolveDropAssignee(db, org, null, undefined));
  const legacy = await dropOne("904 Old Caller Way");
  for (const pid of [nobody, apiKey, legacy]) {
    assert.ok(pid);
    assert.equal(assigneeOf(pid!), null);
    assert.equal(audits(pid!, "project.assigned").length, 0);
  }
});

// ── #437: alerts go to the job's person, the shared list copied ──────────────────────────────
const mails: Array<{ rcpt: string[]; data: string }> = [];
const smtp = net.createServer((sock) => {
  sock.write("220 fake.smtp.invalid ESMTP\r\n");
  let buf = ""; let inData = false; let data = ""; let rcpt: string[] = [];
  sock.on("data", (chunk) => {
    buf += chunk.toString("latin1");
    let idx: number;
    while ((idx = buf.indexOf("\r\n")) >= 0) {
      const lineIn = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      if (inData) {
        if (lineIn === ".") { inData = false; mails.push({ rcpt, data }); data = ""; rcpt = []; sock.write("250 2.0.0 queued\r\n"); }
        else data += `${lineIn}\n`;
        continue;
      }
      const cmd = lineIn.slice(0, 4).toUpperCase();
      if (cmd === "EHLO" || cmd === "HELO") sock.write("250 fake.smtp.invalid\r\n");
      else if (cmd === "RCPT") { rcpt.push(lineIn.replace(/^RCPT TO:\s*/i, "").replace(/[<>]/g, "")); sock.write("250 OK\r\n"); }
      else if (cmd === "DATA") { inData = true; sock.write("354 go ahead\r\n"); }
      else if (cmd === "QUIT") { sock.write("221 bye\r\n"); sock.end(); }
      else sock.write("250 OK\r\n");
    }
  });
});
await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
const ENV_KEYS = ["STAFF_ALERT_TO", "STAFF_ALERT_WEBHOOK_URL", "SMTP_HOST", "SMTP_PORT", "SMTP_FROM", "SMTP_SECURE", "SMTP_USER", "SMTP_PASS"];
const smtpEnv = { SMTP_HOST: "127.0.0.1", SMTP_PORT: String((smtp.address() as AddressInfo).port), SMTP_SECURE: "false", SMTP_FROM: "alerts@keelix.invalid" };
function setEnv(vars: Record<string, string>): void {
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, vars);
}
const notes = (pid: string) => db.query<{ recipient: string; delivery_status: string }>("SELECT recipient, delivery_status FROM staff_notifications WHERE project_id = ? ORDER BY created_at, rowid", [pid]);
let ref = 0;
const correctionAlert = (pid: string, correctionId = `corr-${++ref}`) => sa.alertStaffOnCorrection(db, { projectId: pid, correctionId, track: "building" });

await run("an alert on an assigned job is addressed to the assignee, with the shared list copied", async () => {
  setEnv({ ...smtpEnv, STAFF_ALERT_TO: "team@keelix.invalid" });
  mails.length = 0;
  const pid = newProject();
  ja.assignJobs(db, [pid], dana.id, DEFAULT_ORG_ID, "Dana Staff", "take");
  await correctionAlert(pid);
  assert.equal(mails.length, 1, "one mail");
  assert.deepEqual([...mails[0].rcpt].sort(), ["dana@team.example.test", "team@keelix.invalid"]);
  assert.match(mails[0].data, /^To: dana@team\.example\.test$/m);
  assert.match(mails[0].data, /^Cc: team@keelix\.invalid$/m);
  assert.equal(notes(pid)[0].recipient, "dana@team.example.test (cc team@keelix.invalid)");
  assert.equal(notes(pid)[0].delivery_status, "sent");
});

await run("an unassigned job's alert goes to the shared list only", async () => {
  setEnv({ ...smtpEnv, STAFF_ALERT_TO: "team@keelix.invalid" });
  mails.length = 0;
  const pid = newProject();
  await correctionAlert(pid);
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0].rcpt, ["team@keelix.invalid"]);
  assert.doesNotMatch(mails[0].data, /^Cc:/m);
  assert.equal(notes(pid)[0].recipient, "team@keelix.invalid");
});

await run("one alert is sent once: the same transition again sends nothing", async () => {
  setEnv({ ...smtpEnv, STAFF_ALERT_TO: "team@keelix.invalid" });
  mails.length = 0;
  const pid = newProject();
  ja.assignJobs(db, [pid], lee.id, DEFAULT_ORG_ID, "Lee Staff", "take");
  await correctionAlert(pid, "corr-once");
  await correctionAlert(pid, "corr-once");
  assert.equal(mails.length, 1);
  assert.equal(notes(pid).length, 1);
});

await run("alerts off sends nothing, even to an assignee (an assignee never turns alerts on)", async () => {
  setEnv({ ...smtpEnv }); // SMTP set, but no STAFF_ALERT_TO and no webhook: this org's alerts are off
  mails.length = 0;
  const pid = newProject();
  ja.assignJobs(db, [pid], dana.id, DEFAULT_ORG_ID, "Dana Staff", "take");
  await correctionAlert(pid);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(mails.length, 0);
  assert.equal(notes(pid)[0].delivery_status, "off");
});

await run("never a client address: an assignee whose login shares the client's address gets the shared list only", async () => {
  setEnv({ ...smtpEnv, STAFF_ALERT_TO: "team@keelix.invalid" });
  mails.length = 0;
  const pid = newProject();
  ja.assignJobs(db, [pid], shared.id, DEFAULT_ORG_ID, "Dana Staff", "picker");
  assert.equal(ja.jobAlertAssignee(db, pid, DEFAULT_ORG_ID), null);
  await correctionAlert(pid);
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0].rcpt, ["team@keelix.invalid"]);
  assert.ok(!mails[0].data.includes("office@client.example.test"), "the client's address appears nowhere in the mail");
});

await run("rule 6: an assignee row pointing at another org's login is never addressed; an inactive login neither", async () => {
  const pid = newProject();
  db.run("UPDATE projects SET assigned_user_id = ? WHERE id = ?", [bUser.id, pid]); // a stale/forged row
  assert.equal(ja.jobAlertAssignee(db, pid, DEFAULT_ORG_ID), null);
  const pid2 = newProject();
  const gone = createUser(db, { name: "Gone Staff", email: "gone@team.example.test" });
  ja.assignJobs(db, [pid2], gone.id, DEFAULT_ORG_ID, "Dana Staff", "picker");
  db.run("UPDATE users SET active = 0 WHERE id = ?", [gone.id]);
  assert.equal(ja.jobAlertAssignee(db, pid2, DEFAULT_ORG_ID), null);
  assert.equal(ja.jobAlertAssignee(db, pid2, ORG_B), null, "asked for the wrong org");
});

smtp.close();
db.close();
fs.rmSync(scratch, { recursive: true, force: true });
if (failures) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\njobAssignee: all checks passed.");
process.exit(0); // background chain timers the created projects queued would hold the process open
