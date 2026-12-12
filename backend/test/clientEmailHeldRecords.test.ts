// KEEP CLIENT RECORDS WHILE CLIENT EMAIL IS OFF; ONLY THE SEND OBEYS THE SWITCH
// (owner process review 2026-12-01, item 3; owner order: NO email of any kind to the client
// company while client email is off).
//
// Before: every client-update door returned BEFORE recording anything when CLIENT_NOTIFICATIONS
// was off, so the tracker showed no "Latest updates" and staff could not see what the client would
// have been told. Now the note, the ask and the email are always written; the email is stored as
// HELD, which nothing automatic ever sends, not even after the switch is turned back on.
//
// The five doors, each driven through its real function, with a REAL SMTP transport configured
// (a local listener on 127.0.0.1 that records what nodemailer hands it) and a good public base,
// so a send that the switch did not stop WOULD arrive here — "zero mail" is never a side effect of
// SMTP being unset or the link guard refusing:
//   1. clientNotifier.notifyClientOfStatusChange   (a monitored status change)
//   2. clientFilingUpdate.notifyClientOfFiling      ("we filed it")
//   3. clientTimeline.recordProjectMilestone        (final / PTO milestones)
//   4. installerHandoff.sendInstallerHandoff        (the automatic handoff packet)
//   5. clientRequestLinks.autoSendClientRequests    (the intake ask and the login ask)
//
//   MUST PASS    switch off (globally, and for a client outside the allow list): every door records
//                its note / ask / email, the email is `held`, the tracker shows the updates, and
//                the transport is called ZERO times. Switch on: unchanged, every door sends.
//   MUST NOT     a held message is sent by the backlog (undeliveredCommunications + the re-send),
//                the request reminder, a second chain run, a re-recorded filing or milestone, or
//                the automatic handoff — including after the switch is turned on. A manual handoff
//                Send while off is refused. No client / an archived project records nothing.
//
// Synthetic data only.
//   npx tsx backend/test/clientEmailHeldRecords.test.ts
import "./_isolate"; // FIRST: runs in a temp cwd
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "client-email-held-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.BACKUP_DIR = path.join(tmpDir, "backups");
process.env.PROJECT_DOCS_DIR = path.join(tmpDir, "docs");
process.env.PORTAL_PROFILES_DIR = path.join(tmpDir, "profiles");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.PORTAL_AUTOSEED = "0";
process.env.SESSION_ENCRYPTION_KEY = process.env.SESSION_ENCRYPTION_KEY || "client-email-held-test-key-not-a-real-secret";
for (const k of ["BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "AHJ_FORM_RESEARCH", "FEE_RESEARCH", "PORTAL_URL_RESEARCH", "RUN_TRIAGE"]) process.env[k] = "off";
process.env.PUBLIC_BASE_URL = "https://status.example.test";
delete process.env.CLIENT_NOTIFICATIONS;
delete process.env.CLIENT_NOTIFICATIONS_ALLOW_CLIENTS;
delete process.env.CLIENT_REQUEST_AUTO_SEND;
delete process.env.CLIENT_REQUEST_REMINDER_DAYS;
delete process.env.SMTP_USER;
delete process.env.ANTHROPIC_API_KEY;

// ── a local SMTP listener: every message nodemailer hands over, by envelope recipient ─────────
interface Mail { to: string; data: string }
const mails: Mail[] = [];
const smtp = net.createServer((sock) => {
  let buf = "";
  let inData = false;
  let to = "";
  let data = "";
  sock.write("220 test ESMTP\r\n");
  sock.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    for (;;) {
      if (inData) {
        const end = buf.indexOf("\r\n.\r\n");
        if (end < 0) return;
        data += buf.slice(0, end);
        buf = buf.slice(end + 5);
        inData = false;
        mails.push({ to, data });
        sock.write("250 queued\r\n");
        continue;
      }
      const nl = buf.indexOf("\r\n");
      if (nl < 0) return;
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 2);
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === "EHLO" || cmd === "HELO") sock.write("250-test\r\n250 OK\r\n");
      else if (cmd === "MAIL") sock.write("250 OK\r\n");
      else if (cmd === "RCPT") { to = (line.match(/<([^>]*)>/) ?? [])[1] ?? ""; sock.write("250 OK\r\n"); }
      else if (cmd === "DATA") { inData = true; data = ""; sock.write("354 go\r\n"); }
      else if (cmd === "QUIT") { sock.write("221 bye\r\n"); sock.end(); return; }
      else sock.write("250 OK\r\n");
    }
  });
  sock.on("error", () => { /* client hung up */ });
});
await new Promise<void>((resolve) => smtp.listen(0, "127.0.0.1", () => resolve()));
// SMTP IS CONFIGURED FOR THE WHOLE TEST: a send the switch fails to stop lands in `mails`.
process.env.SMTP_HOST = "127.0.0.1";
process.env.SMTP_PORT = String((smtp.address() as net.AddressInfo).port);
process.env.SMTP_FROM = "keelix@example.test";

const { openDatabase } = await import("../src/db");
const { createClient, updateClient } = await import("../src/clients");
const R = await import("../src/repository");
const notifier = await import("../src/clientNotifier");
const { notifyClientOfFiling } = await import("../src/clientFilingUpdate");
const { recordProjectMilestone } = await import("../src/clientTimeline");
const { sendInstallerHandoff } = await import("../src/installerHandoff");
const { autoSendClientRequests, remindClientRequests } = await import("../src/clientRequestLinks");
const { undeliveredCommunications, heldCommunications, listCommunications } = await import("../src/crm");
const { clientPortalPayload, ensureClientPortalToken } = await import("../src/clientPortal");
const { computeNextStep } = await import("../src/nextStep");
const { setPortalQuestionSource } = await import("../src/intakeRequests");
const { WAITING_ON_BILL_ISSUE_TYPE } = await import("../src/qc");

const db = await openDatabase();
setPortalQuestionSource(() => []);
type Row = Record<string, unknown>;

let failures = 0;
let passed = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); passed++; console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};
const settle = (ms = 120): Promise<void> => new Promise((r) => setTimeout(r, ms));
const setSwitch = (value: string | undefined, allow?: string): void => {
  if (value === undefined) delete process.env.CLIENT_NOTIFICATIONS; else process.env.CLIENT_NOTIFICATIONS = value;
  if (allow === undefined) delete process.env.CLIENT_NOTIFICATIONS_ALLOW_CLIENTS; else process.env.CLIENT_NOTIFICATIONS_ALLOW_CLIENTS = allow;
};

const PORTAL = "https://interconnect.example-utility.test/apply/";
let seq = 0;
interface Job { clientId: string; inbox: string; pid: string; askPid: string }
/** A client with an updates inbox, one project for doors 1-4 and one held on the bill for door 5. */
function makeJob(label: string): Job {
  seq++;
  const inbox = `updates${seq}@${label}.example.test`;
  const client = createClientRow(`${label} Solar ${seq}`, inbox);
  const mk = (n: number): string => {
    const detail = R.createProject(db, {
      clientId: client, owner: `Synthetic Owner ${seq}-${n}`, street: `${100 + seq} Test Ln`, city: "Salem", state: "OR", zip: "97301",
      ahj: "Salem", utility: "PGE", dcKw: "7", acKw: "5", interconnectionMethod: "Net metering",
    } as never);
    return detail.project.id;
  };
  const pid = mk(1);
  const askPid = mk(2);
  db.run("UPDATE projects SET status = 'ready_to_stage' WHERE id = ?", [askPid]);
  const pending = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM human_review_items WHERE project_id = ? AND status = 'pending' AND issue_type = ?", [askPid, WAITING_ON_BILL_ISSUE_TYPE]);
  if (!Number(pending?.n ?? 0)) {
    const now = new Date().toISOString();
    db.run(
      "INSERT INTO human_review_items (id, project_id, issue_type, field_name, status, created_at, updated_at) VALUES (?, ?, ?, 'accountNumber', 'pending', ?, ?)",
      [`hri-${askPid}`, askPid, WAITING_ON_BILL_ISSUE_TYPE, now, now],
    );
  }
  return { clientId: client, inbox, pid, askPid };
}
function createClientRow(name: string, inbox: string): string {
  const c = createClient(db, { companyName: name, ccbLicenseNumber: `77${seq}001`, businessEmail: `office${seq}@example.test` });
  updateClient(db, c.id, { updatesInbox: inbox } as never);
  return c.id;
}
const project = (pid: string) => R.getProjectDetail(db, pid).project;
const mailedTo = (inbox: string): number => mails.filter((m) => m.to === inbox).length;
const notes = (pid: string): Row[] => db.query<Row>("SELECT * FROM project_notes WHERE project_id = ? AND note_type = 'client_update' ORDER BY created_at, rowid", [pid]);
const emails = (pid: string): Row[] => db.query<Row>(
  "SELECT * FROM communications WHERE project_id = ? AND direction = 'outbound' AND channel = 'email' ORDER BY created_at, rowid", [pid]);
const asks = (pid: string): Row[] => db.query<Row>("SELECT * FROM client_request_sends WHERE project_id = ? ORDER BY sent_at", [pid]);
const trackerUpdates = (clientId: string, pid: string): number => {
  const payload = clientPortalPayload(db, ensureClientPortalToken(db, clientId));
  const owner = project(pid).homeownerName;
  const p = (payload?.projects ?? []).find((x) => String((x as { homeownerName?: string }).homeownerName ?? "") === owner
    || JSON.stringify(x).includes(owner));
  return (p?.updates ?? []).length;
};

/** Run all five doors once on a job. */
async function runFiveDoors(job: Job): Promise<void> {
  // 1. A monitored status change.
  await notifier.notifyClientOfStatusChange(db, project(job.pid), { outcome: "issued", statusLabel: "Issued", targetType: "permit" });
  // 2. "We filed it" (the door every filing recorder calls).
  await notifyClientOfFiling(db, project(job.pid), { track: "nem", applicationNumber: "APP-424242", via: "mark_submitted" });
  // 3. A client-facing milestone.
  await (recordProjectMilestone(db, job.pid, { milestone: "final_passed", recordedBy: "test operator" }).announced ?? Promise.resolve());
  // 4. The automatic installer handoff (the status is set as the transition sets it).
  db.run("UPDATE projects SET status = 'handoff_ready' WHERE id = ?", [job.pid]);
  await sendInstallerHandoff(db, project(job.pid), { trigger: "automatic" });
  // 5. The automatic client asks (intake: waiting on the bill; credentials: no login for the portal).
  await autoSendClientRequests(db, job.askPid, { nemPortalUrl: () => PORTAL });
  await settle();
}

try {
  // ═══ A. SWITCH OFF GLOBALLY ═══════════════════════════════════════════════════════════════════
  setSwitch("off");
  const off = makeJob("globaloff");
  const before = mails.length;
  await runFiveDoors(off);

  await check("A1. THE HEADLINE: CLIENT_NOTIFICATIONS=off, the five doors send NOTHING — zero mails reach the transport", () => {
    assert.equal(mails.length - before, 0, JSON.stringify(mails.slice(before).map((m) => m.to)));
    assert.equal(mailedTo(off.inbox), 0);
  });
  await check("A2. the client update notes are recorded (status change, filing, milestone, handoff)", () => {
    const bodies = notes(off.pid).map((n) => String(n.body));
    assert.ok(bodies.length >= 4, `expected 4 notes, got ${bodies.length}: ${JSON.stringify(bodies)}`);
    assert.ok(bodies.some((b) => /^We have filed/.test(b)), "no filing note");
  });
  await check("A3. every door records its email, as HELD (never draft, never sent), with the switch's reason", () => {
    const rows = [...emails(off.pid), ...emails(off.askPid)];
    const subjects = rows.map((r) => String(r.subject));
    assert.ok(rows.length >= 6, `expected status, filed, milestone, handoff, intake and login emails; got ${JSON.stringify(subjects)}`);
    for (const r of rows) {
      assert.equal(r.delivery_status, "held", `${r.subject}: ${r.delivery_status}`);
      assert.match(String(r.delivery_detail), /switched off/);
      assert.equal(r.recipient, off.inbox);
    }
    assert.ok(rows.some((r) => String(r.logged_by) === "installer-handoff (automated)" || /Ready for install/.test(String(r.subject))), "no handoff packet row");
  });
  await check("A4. the asks are recorded (intake + login), as held", () => {
    const a = asks(off.askPid);
    assert.deepEqual(a.map((r) => r.kind).sort(), ["credentials", "intake"]);
    for (const r of a) assert.equal(r.delivery_status, "held");
  });
  await check("A5. the tracker shows the recorded updates (Latest updates)", () => {
    assert.ok(trackerUpdates(off.clientId, off.pid) >= 4, String(trackerUpdates(off.clientId, off.pid)));
  });
  await check("A5b. the project page panel's real sources carry it: the detail's notes and the project's communications list", () => {
    const detailNotes = R.getProjectDetail(db, off.pid).projectNotes.filter((n) => n.noteType === "client_update");
    assert.ok(detailNotes.length >= 4, String(detailNotes.length));
    for (const n of detailNotes) assert.ok(n.body && n.createdAt, JSON.stringify(n));
    const listed = listCommunications(db, { projectId: off.pid }).filter((c) => c.direction === "outbound" && c.channel === "email");
    assert.ok(listed.length >= 4 && listed.every((c) => c.deliveryStatus === "held"), JSON.stringify(listed.map((c) => c.deliveryStatus)));
  });
  await check("A5c. the tracker note never tells the client an email was sent while it was held", () => {
    for (const n of notes(off.pid)) assert.ok(!/by email|to your updates inbox/i.test(String(n.body)), String(n.body));
  });
  await check("A6. the Next step says the ask was held, never 'sent'", () => {
    const step = computeNextStep(db, off.askPid);
    const a = step.clientAsks ?? [];
    assert.ok(a.length >= 1, JSON.stringify(step));
    for (const x of a) assert.equal(x.deliveryStatus, "held");
  });
  await check("A7. a held message is not on the backlog list the re-send script mails; it is counted on its own", () => {
    const ids = new Set(undeliveredCommunications(db).map((c) => c.id));
    for (const r of [...emails(off.pid), ...emails(off.askPid)]) assert.ok(!ids.has(String(r.id)), `held row on the backlog: ${r.subject}`);
    assert.ok(heldCommunications(db, null).length >= 6);
  });
  await check("A8. a person pressing Send on the handoff while off is refused, and nothing is mailed", async () => {
    const r = await sendInstallerHandoff(db, project(off.pid), { trigger: "manual", actor: "tester" });
    assert.equal(r.deliveryStatus, "skipped");
    assert.match(r.detail, /switched off/);
    assert.equal(mailedTo(off.inbox), 0);
  });

  // ═══ B. SWITCH OFF FOR A CLIENT OUTSIDE THE ALLOW LIST ═════════════════════════════════════════
  const allowedJob = makeJob("allowed");
  const listed = makeJob("unlisted");
  setSwitch("off", allowedJob.clientId);
  await runFiveDoors(listed);
  await check("B1. off + an allow list naming ANOTHER client: this client's five doors mail nothing, and record held", () => {
    assert.equal(mailedTo(listed.inbox), 0);
    assert.ok(notes(listed.pid).length >= 4);
    const rows = [...emails(listed.pid), ...emails(listed.askPid)];
    assert.ok(rows.length >= 6);
    for (const r of rows) assert.equal(r.delivery_status, "held");
    assert.equal(asks(listed.askPid).length, 2);
  });
  await runFiveDoors(allowedJob);
  await check("B2. the allowed test client is still mailed by every door (the exception is unchanged)", () => {
    const rows = [...emails(allowedJob.pid), ...emails(allowedJob.askPid)];
    assert.ok(rows.length >= 6);
    for (const r of rows) assert.equal(r.delivery_status, "sent", `${r.subject}: ${r.delivery_status} ${r.delivery_detail}`);
    assert.equal(mailedTo(allowedJob.inbox), rows.length);
  });

  // ═══ C. THE SWITCH IS TURNED ON: NOTHING HELD GOES OUT BY ITSELF ════════════════════════════════
  setSwitch(undefined);
  const heldBefore = mailedTo(off.inbox) + mailedTo(listed.inbox);
  // The backlog, as scripts/undelivered.ts --send drives it.
  for (const c of undeliveredCommunications(db)) await notifier.resendCommunication(db, c);
  // A direct re-send of every held row (a caller that does not filter first).
  for (const c of heldCommunications(db, null)) {
    const r = await notifier.resendCommunication(db, c);
    await check(`C1. re-send refuses a held row (${c.subject.slice(0, 40)})`, () => {
      assert.equal(r.delivered, false);
      assert.match(r.detail, /held/);
      const row = db.get<Row>("SELECT delivery_status FROM communications WHERE id = ?", [c.id])!;
      assert.equal(row.delivery_status, "held", "the row was rewritten");
    });
  }
  // The request reminder, with the clock well past the reminder window.
  const later = new Date(Date.now() + 30 * 86_400_000);
  const reminded = await remindClientRequests(db, { now: later });
  // A second chain run, a re-recorded filing and milestone, the automatic handoff again.
  for (const job of [off, listed]) {
    await autoSendClientRequests(db, job.askPid, { nemPortalUrl: () => PORTAL });
    await notifyClientOfFiling(db, project(job.pid), { track: "nem", applicationNumber: "APP-424242", via: "capture" });
    await (recordProjectMilestone(db, job.pid, { milestone: "final_passed", recordedBy: "test operator" }).announced ?? Promise.resolve());
    await sendInstallerHandoff(db, project(job.pid), { trigger: "automatic" });
  }
  await settle();
  await check("C2. after the switch is ON: no backlog, reminder, chain run, re-recorded filing/milestone or automatic handoff mails a held client", () => {
    assert.equal(mailedTo(off.inbox) + mailedTo(listed.inbox), heldBefore);
    assert.equal(heldBefore, 0);
    for (const job of [off, listed]) {
      for (const r of asks(job.askPid)) assert.equal(r.reminder_at, "", `a held ${r.kind} ask was reminded`);
    }
    // MUST-PASS twin: the reminder itself still runs — the allowed client's SENT ask was reminded.
    assert.ok(reminded.reminded >= 1, "the reminder did not run at all, so this check proves nothing");
  });
  await check("C3. every held row is still held", () => {
    for (const job of [off, listed]) {
      for (const r of [...emails(job.pid), ...emails(job.askPid)]) assert.equal(r.delivery_status, "held", `${r.subject}`);
      for (const r of asks(job.askPid)) assert.equal(r.delivery_status, "held");
    }
  });

  // ═══ D. SWITCH ON FROM THE START: BEHAVIOUR UNCHANGED ═══════════════════════════════════════════
  const on = makeJob("switchon");
  await runFiveDoors(on);
  await check("D1. switch on: every door sends, once each, and records `sent`", () => {
    const rows = [...emails(on.pid), ...emails(on.askPid)];
    assert.ok(rows.length >= 6, JSON.stringify(rows.map((r) => r.subject)));
    for (const r of rows) assert.equal(r.delivery_status, "sent", `${r.subject}: ${r.delivery_status} ${r.delivery_detail}`);
    assert.equal(mailedTo(on.inbox), rows.length);
    assert.ok(notes(on.pid).length >= 4);
    for (const r of asks(on.askPid)) assert.equal(r.delivery_status, "sent");
  });

  // ═══ E. NO CLIENT / ARCHIVED: STILL NOTHING RECORDED ════════════════════════════════════════════
  setSwitch("off");
  const arch = makeJob("archived");
  db.run("UPDATE projects SET archived_at = ? WHERE id = ?", [new Date().toISOString(), arch.pid]);
  await notifier.notifyClientOfStatusChange(db, project(arch.pid), { outcome: "issued", statusLabel: "Issued", targetType: "permit" });
  await notifyClientOfFiling(db, project(arch.pid), { track: "nem", applicationNumber: "APP-1", via: "mark_submitted" });
  await settle();
  await check("E1. MUST-EXCLUDE: an archived project records no note and no email, switch off or not", () => {
    assert.equal(notes(arch.pid).length, 0);
    assert.equal(emails(arch.pid).length, 0);
    assert.equal(mailedTo(arch.inbox), 0);
  });
  const orphan = R.createProject(db, {
    owner: "Synthetic Orphan", street: "1 Nowhere Ln", city: "Salem", state: "OR", zip: "97301", ahj: "Salem", utility: "PGE", dcKw: "7", acKw: "5",
  } as never).project.id;
  db.run("UPDATE projects SET client_id = NULL WHERE id = ?", [orphan]);
  await notifier.notifyClientOfStatusChange(db, project(orphan), { outcome: "issued", statusLabel: "Issued", targetType: "permit" });
  await notifyClientOfFiling(db, project(orphan), { track: "nem", applicationNumber: "APP-2", via: "mark_submitted" });
  await settle();
  await check("E2. MUST-EXCLUDE: a project with no client records no note and no email", () => {
    assert.equal(notes(orphan).length, 0);
    assert.equal(emails(orphan).length, 0);
  });
  setSwitch(undefined);
} finally {
  setSwitch(undefined);
  smtp.close();
  db.close();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows may hold the file */ }
}

console.log(`\n${passed} passed, ${failures} failed`);
if (failures) console.error(`FAIL - ${failures} check(s) failed`);
process.exit(failures ? 1 : 0);
