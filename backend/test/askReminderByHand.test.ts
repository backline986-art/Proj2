// REMINDER SENT BY HAND (2026-12-01 process review, "finish buttons" item 4).
//
// The server reminds an open client ask once. When a person reminds the client themselves (a call,
// their own email) there was no way to say so: the ask read as un-reminded and the automatic
// reminder would still go. Now a named person records it (recordAskReminderByHand, the route
// /api/projects/:id/client-asks/:askId/reminder-by-hand, the banner's "Reminder sent by hand"). Checks:
//   - the ask's one reminder is stamped as theirs (by_hand + name), audited, and the Next step reads it;
//   - the automatic reminder never repeats it, and NOTHING is sent (outbox and communications unchanged);
//   MUST EXCLUDE: a draft ask (never reached the client) is a 409; a second by-hand is a 409; another
//     project's ask is a 404 (rule 6); no name is a 400;
//   - THE BANNER (lifted out of dashboard.js): the button shows only on a sent, un-reminded ask; a
//     by-hand reminder reads "Reminder sent by hand by <name>", never as an email Keelix sent.
//
// Synthetic data only; delivery goes through the injected sender.
//   npx tsx backend/test/askReminderByHand.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ask-reminder-by-hand-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
process.env.SESSION_ENCRYPTION_KEY = process.env.SESSION_ENCRYPTION_KEY || "ask-reminder-by-hand-key-not-a-secret";
delete process.env.SMTP_HOST;
delete process.env.SMTP_FROM;
delete process.env.CLIENT_NOTIFICATIONS;
delete process.env.CLIENT_REQUEST_AUTO_SEND;
delete process.env.CLIENT_REQUEST_REMINDER_DAYS;
delete process.env.PUBLIC_BASE_URL;
delete process.env.ANTHROPIC_API_KEY;

const { openDatabase } = await import("../src/db");
const { createClient, updateClient } = await import("../src/clients");
const { createProject } = await import("../src/repository");
const { setPortalQuestionSource } = await import("../src/intakeRequests");
const { WAITING_ON_BILL_ISSUE_TYPE } = await import("../src/qc");
const { computeNextStep } = await import("../src/nextStep");
const { autoSendClientRequests, remindClientRequests, recordAskReminderByHand } = await import("../src/clientRequestLinks");

let failures = 0;
const run = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};
const status = (e: unknown): number | undefined => (e as { status?: number } | null)?.status;
const attempt = (fn: () => unknown): unknown => { try { fn(); return null; } catch (e) { return e; } };

const db = await openDatabase();
setPortalQuestionSource(() => []);
const outbox: string[] = [];
const send = async (to: string): Promise<void> => { outbox.push(to); };
const noPortal = () => "";

let seq = 0;
function makeProject(tag: string): string {
  seq++;
  const c = createClient(db, { companyName: `${tag} Solar LLC`, ccbLicenseNumber: "999001", businessEmail: `office@${tag}.test` });
  updateClient(db, c.id, { updatesInbox: `updates@${tag}.test` } as never);
  const pid = createProject(db, {
    clientId: c.id, owner: `Sample Owner ${seq}`, street: `${200 + seq} Sample Rd`, city: "Salem", state: "OR",
    ahj: "Salem", utility: "PGE", dcKw: "7", acKw: "5", interconnectionMethod: "Net metering",
  } as never).project.id;
  db.run("UPDATE projects SET status = 'ready_to_stage' WHERE id = ?", [pid]);
  const n = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM human_review_items WHERE project_id = ? AND status = 'pending' AND issue_type = ?", [pid, WAITING_ON_BILL_ISSUE_TYPE]);
  if (!Number(n?.n ?? 0)) {
    const now = new Date().toISOString();
    db.run("INSERT INTO human_review_items (id, project_id, issue_type, field_name, status, created_at, updated_at) VALUES (?, ?, ?, 'accountNumber', 'pending', ?, ?)",
      [`hri-${pid}`, pid, WAITING_ON_BILL_ISSUE_TYPE, now, now]);
  }
  return pid;
}
const askOf = (pid: string) => db.get<{ id: string; delivery_status: string; reminder_at: string; reminder_status: string; reminder_by: string }>(
  "SELECT * FROM client_request_sends WHERE project_id = ? ORDER BY sent_at DESC LIMIT 1", [pid])!;
const comms = (): number => Number(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM communications")?.n ?? 0);

// A SENT ask (through the injected sender) and a DRAFT ask (no SMTP).
const sentP = makeProject("sentask");
process.env.PUBLIC_BASE_URL = "https://keelix.example.test"; // a link that opens off this machine
await autoSendClientRequests(db, sentP, { nemPortalUrl: noPortal, send });
delete process.env.PUBLIC_BASE_URL;
const draftP = makeProject("draftask");
await autoSendClientRequests(db, draftP, { nemPortalUrl: noPortal });
const outboxBefore = outbox.length;
const commsBefore = comms();

await run("premise: one sent ask and one draft ask, neither reminded", () => {
  assert.equal(askOf(sentP).delivery_status, "sent");
  assert.equal(askOf(draftP).delivery_status, "draft");
  assert.equal(askOf(sentP).reminder_at, "");
});
await run("MUST EXCLUDE: no name is a 400; another project's ask is a 404; nothing written", () => {
  assert.equal(status(attempt(() => recordAskReminderByHand(db, sentP, askOf(sentP).id, " "))), 400);
  assert.equal(status(attempt(() => recordAskReminderByHand(db, draftP, askOf(sentP).id, "Kim Caller"))), 404);
  assert.equal(askOf(sentP).reminder_at, "");
});
await run("MUST EXCLUDE: a draft ask (never reached the client) is a 409", () => {
  assert.equal(status(attempt(() => recordAskReminderByHand(db, draftP, askOf(draftP).id, "Kim Caller"))), 409);
  assert.equal(askOf(draftP).reminder_at, "");
});
await run("BY HAND: the ask's reminder is stamped as the person's, audited, and the Next step reads it", () => {
  const ask = recordAskReminderByHand(db, sentP, askOf(sentP).id, "Kim Caller");
  assert.equal(ask.reminderStatus, "by_hand");
  assert.equal(ask.reminderBy, "Kim Caller");
  const row = askOf(sentP);
  assert.ok(row.reminder_at);
  assert.equal(row.reminder_by, "Kim Caller");
  assert.ok(db.get("SELECT id FROM audit_logs WHERE project_id = ? AND action = 'client.ask_reminder_by_hand' AND actor_name = 'Kim Caller'", [sentP]));
  const shown = (computeNextStep(db, sentP).clientAsks ?? []).find((a) => a.id === row.id);
  assert.equal(shown?.reminderStatus, "by_hand");
});
await run("MUST EXCLUDE: a second by-hand reminder is a 409", () => {
  assert.equal(status(attempt(() => recordAskReminderByHand(db, sentP, askOf(sentP).id, "Kim Caller"))), 409);
});
await run("NOTHING SENT: the automatic reminder never repeats it, and no email or communication was made", async () => {
  const later = new Date(Date.now() + 30 * 86_400_000);
  await remindClientRequests(db, { now: later, send, nemPortalUrl: noPortal });
  assert.equal(askOf(sentP).reminder_status, "by_hand", "still the person's reminder");
  assert.equal(outbox.length, outboxBefore, "no email left for the by-hand ask");
  assert.equal(comms(), commsBefore);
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
const step = (asks: unknown[]) => ({ key: "ready_to_stage", who: "customer", urgency: "waiting", headline: "x", why: [], button: null, gateChecked: true, clientAsks: asks });
const ask = (over: Record<string, unknown>) => ({ id: "ask-<1>", kind: "intake", recipient: "updates@x.test", sentAt: "2026-11-20T10:00:00Z", deliveryStatus: "sent", needs: ["The utility bill"], ...over });

await run("BANNER: a sent, un-reminded ask offers Reminder sent by hand (id escaped)", () => {
  const { html } = banner(step([ask({})]), {});
  assert.match(html, /data-ask-reminder-by-hand="ask-&lt;1&gt;"/);
});
await run("BANNER MUST EXCLUDE: no button on a draft, a failed send, an ask already reminded, or one with no id", () => {
  for (const a of [ask({ deliveryStatus: "draft" }), ask({ deliveryStatus: "failed" }), ask({ reminderAt: "2026-11-22T10:00:00Z", reminderStatus: "sent" }), ask({ id: undefined })]) {
    assert.doesNotMatch(banner(step([a]), {}).html, /data-ask-reminder-by-hand/, JSON.stringify(a));
  }
});
await run("BANNER: a by-hand reminder reads as the person's, never as 'not sent' or an email we sent", () => {
  const { html } = banner(step([ask({ reminderAt: "2026-11-22T10:00:00Z", reminderStatus: "by_hand", reminderBy: "Kim Caller" })]), {});
  assert.match(html, /Reminder sent by hand by Kim Caller 2026-11-22\./);
  assert.doesNotMatch(html, /not sent \(by_hand\)/);
});

if (failures) { console.error(`\n${failures} askReminderByHand test(s) failed.`); process.exit(1); }
console.log("\nAll askReminderByHand tests passed.");
process.exit(0);
