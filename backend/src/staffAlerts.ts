// ---------------------------------------------------------------------------
// STAFF ALERTS + THE MORNING "NEEDS YOU TODAY" EMAIL (#487).
//
// Clients hear about their jobs (clientNotifier.ts) and the ops watchdog shouts when the server is
// sick (scripts/ops/watchdog.ts), but nothing told the TEAM that a job had stopped on them: a
// staging run paused for MFA or a blank required field, a run that failed or was interrupted, a
// final-submit click the portal never confirmed, a correction matched from email, a filing whose
// status moved. On a shared server those jobs sit until somebody happens to open the dashboard.
//
// WHAT IS SENT
//   alerts   one short message per TRANSITION into a needs-a-person state, never per poll:
//              run      a stage run ended paused_for_human / failed / interrupted /
//                       submitted_unconfirmed (ref = run id; a run ends once)
//              correction  a correction notice was matched (ref = correction id)
//              status   a permit/NEM tracking target's outcome changed (ref = target id)
//              unmatched_email  a correction email matched no job (ref = the message's signature;
//                       no project, so the org is the inbox source's) (#522)
//              unsorted_intake  an emailed job landed on the unsorted intake list (ref = the intake
//                       row id; the org is the row's own) (#541)
//              stage_held  the stage gate refused a filing before any browser opened: boxes its
//                       recipe types that the job has no value for, or a per-job question nobody
//                       answered (#445). No run row exists, so the run alert never fired (#551).
//                       ref = project + track, state = the gap keys, so a retry of the same
//                       refusal sends nothing and a changed set of gaps sends once more.
//              portal_wait  a staging / replay / learn run PARKED at a security code or CAPTCHA
//                       with its window open (owner process review 2026-12-01): sent AT the park,
//                       not at the run's end, because an emailed code dies in about 20 minutes.
//                       ref = the run id (a learn's: "learn:" + its run id), state = "waiting:"
//                       + the kind, so one park sends once. Staff only, never a client. Rule 1
//                       unchanged: it says a challenge is waiting; nothing types or requests it.
//              client_onboarding  a client submitted its Company setup page (ref = the link id,
//                       state = "submitted"): staff accept or reject what it sent on the Clients
//                       screen. No project; the org is the client row's own.
//            The dedupe is the newest staff_notifications row for (org, kind, ref): the same
//            state there means this transition was already handled, so a re-entered writer or a
//            re-poll sends nothing — the same idea as shouldNotifyClient, kept in the table so it
//            also survives a restart.
//   digest   once a day at STAFF_DIGEST_HOUR (server local time; unset = no digest): every open job whose next step
//            is the team's (decideNextStep's who === "me"), most urgent first, each with a link.
//
// HOW (staffAlertConfig.ts): the product's own SMTP settings + STAFF_ALERT_TO, and an optional
// STAFF_ALERT_WEBHOOK_URL in the watchdog's webhook shape (ntfy-style phone push). Unset = off.
// Every alert and digest is RECORDED (staff_notifications, migration v55) whether it went out,
// failed, or was off — "what did we fail to send" is a query, not a log search.
//
// SAFETY
//   Rule 2: the content is the project ADDRESS, the TRACK and a REASON only. No homeowner name, no
//   account/meter numbers, no credentials, no permit/application numbers, no raw portal text: the
//   status alert names the outcome in our own words (never the portal's label), and the one free
//   text that rides along — a run's own one-line reason — is scrubbed (scrubStaffText): first line
//   only, the project's known secrets redacted with the planner's redactSecretValues, URLs and
//   email addresses dropped, any bare run of 7+ digits masked, capped.
//   Rule 6: an alert goes only to its project's org's recipients; the digest of an org lists only
//   that org's projects. The default org's inbox is never another org's fallback.
//   No portal behaviour changes: everything here runs AFTER the writers commit, never throws into
//   them, and sends fire-and-forget.
// ---------------------------------------------------------------------------
import type { AppDb } from "./db";
import { DEFAULT_ORG_ID } from "./db";
import { id } from "./ids";
import { logger } from "./logger";
import { BRAND } from "./clientUpdates";
import { formatProjectAddress, sendEmail } from "./clientNotifier";
import { renderEmail, type EmailContent, type EmailSection } from "./emailLayout";
import { projectSecretValuesById } from "./projectSecrets";
import { redactSecretValues } from "../../shared/src/portalSafety";
import { usd } from "./feePause";
import { configuredStaffOrgs, smtpConfiguredFor, staffAlertChannels, staffDigestHour, type StaffAlertChannels } from "./staffAlertConfig";
import { addressIsClientSide, jobAlertAssignee, staffUserLabel } from "./jobAssignee";
import { SECURITY_CODE_EXPIRY_MINUTES, clockTime, personWaitWords, type PersonWaitKind } from "../../shared/src/personWait";

export type StaffAlertKind = "run" | "correction" | "status" | "digest" | "unmatched_email" | "unsorted_intake" | "stage_held" | "client_onboarding" | "portal_wait";

/** Stage-run endings that need a person. awaiting_human_submit (staged cleanly, waiting for
 *  review) is deliberately absent: it is the expected end of a run and the digest carries it. */
export const RUN_STATES_THAT_ALERT = ["paused_for_human", "awaiting_payment", "failed", "interrupted", "submitted_unconfirmed"] as const;

/** Tracking outcomes that are NOT news for staff. "waiting" is the agency holding the ball;
 *  correction_flagged has its own alert (the correction), so a status alert would double it. */
const STATUS_OUTCOMES_SILENT = new Set(["waiting", "no_change", "correction_flagged", ""]);

/** Our own words for each outcome — never the portal's label, which is scraped text. */
const OUTCOME_PHRASE: Record<string, string> = {
  reviewed_by_ahj: "plan review is done",
  ready_for_issue: "ready for issue (a fee or pickup is likely due)",
  issued: "permit issued (book the install / hand off)",
  nem_approved: "interconnection approved (PTO path open)",
  needs_human_review: "a status reading needs a person to confirm it on the portal",
};

/** Is this tracking change one staff hear about? Change-only, like shouldNotifyClient. */
export function shouldAlertStaffOnStatus(outcome: string, previousOutcome: string | null | undefined): boolean {
  if (STATUS_OUTCOMES_SILENT.has(outcome)) return false;
  return outcome !== (previousOutcome || "");
}

/**
 * Make a free-text reason safe for an alert (rule 2). First line only, then: the project's own
 * secrets redacted (separators ignored, the planner's predicate), the value after a password /
 * secret / token / key word dropped, URLs and email addresses dropped, any bare run of 7+ digits masked (an account or meter number this project does not
 * know about yet), capped at 200 characters.
 */
export function scrubStaffText(raw: string, secrets: Iterable<string>): string {
  let s = String(raw ?? "").split(/\r?\n/)[0].replace(/\s+/g, " ").trim();
  s = redactSecretValues(s, secrets);
  // A credential this project does not hold as a field (a portal login echoed in an error): the
  // value after a password/secret/token/key word goes, whatever it looks like.
  s = s.replace(/\b(pass(?:word|wd|code)|pwd|secret|token|api[\s_-]?key)\b(\s*(?:is|was|[:=]))?\s*("[^"]*"|'[^']*'|\S+)/gi, "$1 [redacted]");
  s = s.replace(/\bhttps?:\/\/\S+/gi, "[link]");
  s = s.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]");
  s = s.replace(/\d{7,}/g, "[number]");
  return s.length > 200 ? `${s.slice(0, 197)}...` : s;
}

function trackLabel(track: string): string {
  const t = String(track || "").trim().toLowerCase();
  if (!t || t === "permit") return "Permit";
  if (t === "nem" || t === "interconnection") return "NEM / interconnection";
  return `${t.charAt(0).toUpperCase()}${t.slice(1)} permit`;
}

export function projectLink(projectId: string): string {
  const base = (process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 4173}`).replace(/\/+$/, "");
  return `${base}/#/project/${encodeURIComponent(projectId)}`;
}

interface ProjectFacts { orgId: string; address: string; archived: boolean }
function projectFacts(db: AppDb, projectId: string): ProjectFacts | null {
  const row = db.get<{ org_id?: string; project_address?: string; city?: string; state?: string; archived_at?: string }>(
    "SELECT org_id, project_address, city, state, archived_at FROM projects WHERE id = ?", [projectId],
  );
  if (!row) return null;
  return {
    orgId: String(row.org_id || DEFAULT_ORG_ID),
    address: formatProjectAddress({ projectAddress: row.project_address || "", city: row.city || "", state: row.state || "" }) || projectId,
    archived: Boolean(String(row.archived_at || "").trim()),
  };
}

// ── delivery ────────────────────────────────────────────────────────────────────────────────

/** The webhook POST, in exactly the watchdog's shape (scripts/ops/mailer.ts postWebhook — the
 *  backend cannot import scripts/, which the server image does not ship; staffAlerts.test.ts pins
 *  the two against each other). */
export async function postStaffWebhook(url: string, format: "json" | "text", subject: string, body: string): Promise<void> {
  const asText = format === "text";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: asText ? { "Content-Type": "text/plain; charset=utf-8", Title: subject.replace(/[^\x20-\x7e]/g, "") } : { "Content-Type": "application/json" },
      body: asText ? body : JSON.stringify({ subject, text: body }),
      signal: ctrl.signal,
    });
    if (res.status >= 300) throw Object.assign(new Error(`HTTP ${res.status}`), { code: `HTTP_${res.status}` });
  } finally {
    clearTimeout(timer);
  }
}

/** Error CODE only — a mail server's or webhook's free text never lands in the table. */
function errorCode(err: unknown): string {
  const e = err as { code?: string; responseCode?: number; name?: string };
  return String(e?.code || (e?.responseCode ? `SMTP_${e.responseCode}` : e?.name === "AbortError" ? "TIMEOUT" : "ERROR"));
}

/** Where one message's email goes: To, and the shared list copied when To is the assignee. */
interface EmailRoute { to: string[]; cc: string[] }

async function deliverToChannels(channels: StaffAlertChannels, route: EmailRoute, subject: string, body: string, html?: string): Promise<{ status: string; detail: string }> {
  const results: Array<{ channel: string; ok: boolean; detail: string }> = [];
  if (route.to.length) {
    try {
      await sendEmail(route.to.join(", "), subject, body, [], { html, ...(route.cc.length ? { cc: route.cc.join(", ") } : {}) });
      results.push({ channel: "email", ok: true, detail: "sent" });
    } catch (err) {
      results.push({ channel: "email", ok: false, detail: errorCode(err) });
    }
  }
  for (const [i, url] of channels.webhooks.entries()) {
    try {
      await postStaffWebhook(url, channels.webhookFormat, subject, body);
      results.push({ channel: channels.webhooks.length > 1 ? `webhook${i + 1}` : "webhook", ok: true, detail: "sent" });
    } catch (err) {
      results.push({ channel: channels.webhooks.length > 1 ? `webhook${i + 1}` : "webhook", ok: false, detail: errorCode(err) });
    }
  }
  const ok = results.filter((r) => r.ok).length;
  const status = ok === results.length ? "sent" : ok ? "partial" : "failed";
  return { status, detail: results.map((r) => `${r.channel}: ${r.detail}`).join("; ") };
}

// ── record + dedupe ─────────────────────────────────────────────────────────────────────────

interface StaffMessage {
  orgId: string;
  projectId: string | null;
  kind: StaffAlertKind;
  ref: string;
  state: string;
  subject: string;
  body: string;
  /** The layout HTML part (email only; the webhook and the row carry `body`, the text twin). */
  html?: string;
  /** A person's own digest (#437): email to this one staff address only, no shared list, no
   *  webhook. Only ever set by sendStaffDigestsIfDue, from personalDigests (a checked login). */
  personalTo?: string;
}

/**
 * Claim this transition: null when the newest row for (org, kind, ref) already holds this state
 * (handled — a re-poll, a re-entered writer), else the new row's id. Synchronous on purpose:
 * better-sqlite3 runs it atomically on this process's one connection, so two writers racing on
 * the same transition cannot both claim it.
 */
function claim(db: AppDb, msg: StaffMessage, recipient: string, offStatus: string | null): string | null {
  const last = db.get<{ state?: string }>(
    "SELECT state FROM staff_notifications WHERE org_id = ? AND kind = ? AND ref = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
    [msg.orgId, msg.kind, msg.ref],
  );
  if (last && String(last.state ?? "") === msg.state) return null;
  const rowId = id();
  db.run(
    `INSERT INTO staff_notifications (id, org_id, project_id, kind, ref, state, subject, body, recipient, delivery_status, delivery_detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [rowId, msg.orgId, msg.projectId, msg.kind, msg.ref, msg.state, msg.subject, msg.body, recipient,
      offStatus ?? "pending", offStatus ? "No staff alert channel is configured for this org (STAFF_ALERT_TO with SMTP, or STAFF_ALERT_WEBHOOK_URL)." : "",
      new Date().toISOString()],
  );
  return rowId;
}

/**
 * THE JOB'S PERSON FIRST (#437, owner 2026-12-03: "alerts go to the person that owns them"). An
 * alert about a job with an assignee is addressed to the assignee, with the org's shared list
 * (STAFF_ALERT_TO) copied; a job with nobody assigned, and every alert with no job (unmatched
 * email, unsorted intake, a client's Company setup), goes to the shared list as before.
 * OFF STAYS OFF: the assignee is added only when this org's alerts are on and the product's SMTP is
 * configured — a job with an assignee never turns alerts on by itself. The address is a staff
 * login of the job's own org only (jobAlertAssignee: never a client-side address, rule 6).
 */
function emailRoute(db: AppDb, msg: StaffMessage, channels: StaffAlertChannels, on: boolean): EmailRoute {
  const shared = channels.emails;
  if (!on || !msg.projectId || !smtpConfiguredFor()) return { to: shared, cc: [] };
  const assignee = jobAlertAssignee(db, msg.projectId, msg.orgId);
  if (!assignee) return { to: shared, cc: [] };
  const lower = assignee.email.toLowerCase();
  return { to: [assignee.email], cc: shared.filter((e) => e.toLowerCase() !== lower) };
}

/** Record, then send. Never throws: a delivery problem must never reach the writer that called. */
async function recordAndSend(db: AppDb, msg: StaffMessage): Promise<void> {
  try {
    const orgChannels = staffAlertChannels(msg.orgId);
    const on = orgChannels.emails.length > 0 || orgChannels.webhooks.length > 0;
    // A person's digest rides on email alone, to that person: the org's shared list and webhook get
    // the lead digest instead. Still only while this org's alerts are on (OFF STAYS OFF).
    const channels: StaffAlertChannels = msg.personalTo ? { ...orgChannels, emails: [], webhooks: [] } : orgChannels;
    const route: EmailRoute = msg.personalTo
      ? { to: on && smtpConfiguredFor() ? [msg.personalTo] : [], cc: [] }
      : emailRoute(db, msg, channels, on);
    const recipient = [
      ...(route.cc.length ? [`${route.to.join(", ")} (cc ${route.cc.join(", ")})`] : route.to),
      ...(channels.webhooks.length ? ["webhook"] : []),
    ].join(", ");
    // OFF IS RECORDED TOO, once per transition: the table then answers "what would the team have
    // been told" for the weeks before somebody configured it, and turning alerts on later does not
    // replay a backlog of stale transitions.
    const live = on && (route.to.length > 0 || channels.webhooks.length > 0);
    const rowId = claim(db, msg, recipient, live ? null : "off");
    if (!rowId || !live) return;
    const { status, detail } = await deliverToChannels(channels, route, msg.subject, msg.body, msg.html);
    db.run(
      "UPDATE staff_notifications SET delivery_status = ?, delivery_detail = ?, sent_at = ? WHERE id = ?",
      [status, detail, status === "failed" ? null : new Date().toISOString(), rowId],
    );
    if (status === "sent") logger.info("staff-alert", `${msg.kind} alert sent (${msg.state})`, { projectId: msg.projectId });
    else logger.warn("staff-alert", `${msg.kind} alert NOT fully delivered (${status}): ${detail}`, { projectId: msg.projectId });
  } catch (err) {
    logger.warn("staff-alert", `staff alert failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Rows that did not reach every channel — failed, partial, or never tried because alerts were off. */
export function undeliveredStaffNotifications(db: AppDb, orgId: string | null): Array<{ id: string; kind: string; state: string; subject: string; deliveryStatus: string; deliveryDetail: string; createdAt: string }> {
  const rows = db.query<{ id: string; kind: string; state: string; subject: string; delivery_status: string; delivery_detail: string; created_at: string }>(
    `SELECT id, kind, state, subject, delivery_status, delivery_detail, created_at FROM staff_notifications
      WHERE delivery_status IN ('failed', 'partial', 'off')${orgId === null ? "" : " AND org_id = ?"}
      ORDER BY created_at`,
    orgId === null ? [] : [orgId],
  );
  return rows.map((r) => ({ id: r.id, kind: r.kind, state: r.state, subject: r.subject, deliveryStatus: r.delivery_status, deliveryDetail: r.delivery_detail, createdAt: r.created_at }));
}

// ── the messages (pure: the email preview and the tests render them without a database) ──────
//
// THE LOOK (#589): every message is layout content (emailLayout.ts) — a plain-words subject
// ("Action needed: permit corrections requested — 123 Example Way"), a headline, the address, the
// Track / What happened / Why rows, and one button to the project. `body` is the layout's text
// twin: what the row stores and the webhook receives. The CONTENT RULES above are unchanged: the
// address, the track and a reason in our own words (the free text already scrubbed by the caller).

/** A message: subject, the text twin (stored + webhook) and the HTML part (email only). */
export interface StaffEmail { subject: string; body: string; html: string }

/** The track as it reads inside a sentence: "permit", "building permit", "NEM / interconnection". */
function trackPhrase(track: string): string {
  const label = trackLabel(track);
  return /^[A-Z]{2}/.test(label) ? label : `${label.charAt(0).toLowerCase()}${label.slice(1)}`;
}

function sentenceCase(s: string): string {
  return s ? `${s.charAt(0).toUpperCase()}${s.slice(1)}` : s;
}

/** The street line ("123 Example Way") for a subject; the whole address when it has no comma. */
export function shortAddress(address: string): string {
  return String(address || "").split(",")[0].trim() || String(address || "");
}

function renderStaff(subject: string, content: EmailContent): StaffEmail {
  const { text, html } = renderEmail(content);
  return { subject, body: text, html };
}

/**
 * One project alert. `event` is the plain-words thing that happened ("run failed", "corrections
 * requested"); `what` and `why` are the Track / What happened / Why rows, as the alert always said.
 */
export function staffAlertEmail(input: { address: string; projectId: string; track: string; event: string; what: string; why: string }): StaffEmail {
  const track = trackLabel(input.track);
  const subject = `Action needed: ${trackPhrase(input.track)} ${input.event} — ${shortAddress(input.address)}`;
  return renderStaff(subject, {
    audience: "staff",
    preheader: `${input.address}: ${input.why || input.what}`,
    eyebrow: `Action needed · ${track}`,
    headline: sentenceCase(`${trackPhrase(input.track)} ${input.event}`),
    intro: [input.address],
    rows: [["Track", track], ["What happened", input.what], ...(input.why ? [["Why", input.why] as [string, string]] : [])],
    action: { label: "Open the project", url: projectLink(input.projectId) },
  });
}

const RUN_WHAT: Record<string, string> = {
  paused_for_human: "run paused for a person",
  awaiting_payment: "payment needed",
  failed: "run failed, nothing staged",
  interrupted: "run interrupted",
  submitted_unconfirmed: "submit clicked, portal did not confirm",
};
/** The subject's / headline's words for each run ending. */
const RUN_EVENT: Record<string, string> = {
  paused_for_human: "run paused",
  awaiting_payment: "payment needed",
  failed: "run failed",
  interrupted: "run interrupted",
  submitted_unconfirmed: "submit not confirmed",
};
/** The subject's / headline's words for each tracking outcome (OUTCOME_PHRASE is the Why row). */
const STATUS_EVENT: Record<string, string> = {
  reviewed_by_ahj: "plan review done",
  ready_for_issue: "ready for issue",
  issued: "issued",
  nem_approved: "approved",
  needs_human_review: "status needs a check",
};

/** A stage run ended on `runStatus`; `why` is already scrubbed (or one of our fixed sentences). */
export function runAlertEmail(input: { address: string; projectId: string; track: string; runStatus: string; why: string; what?: string }): StaffEmail {
  return staffAlertEmail({
    ...input,
    // A fee stop's own words (#576) name the fee and its amount in the subject too.
    event: input.what || (RUN_EVENT[input.runStatus] ?? "run needs a person"),
    what: input.what || (RUN_WHAT[input.runStatus] ?? input.runStatus.replace(/_/g, " ")),
  });
}

export function correctionAlertEmail(input: { address: string; projectId: string; track: string }): StaffEmail {
  return staffAlertEmail({
    ...input,
    event: "corrections requested",
    what: "correction notice received",
    why: "the agency asked for changes. Triage it and draft the reply.",
  });
}

/** `why` is already scrubbed: the gaps by their fieldName, never a portal label or a value. */
export function stageHeldAlertEmail(input: { address: string; projectId: string; track: string; why: string }): StaffEmail {
  return staffAlertEmail({ ...input, event: "staging held, details missing", what: "staging held, details missing" });
}

/** `outcome` is what was WRITTEN; named in our own words, never the portal's label. */
export function statusAlertEmail(input: { address: string; projectId: string; track: string; outcome: string }): StaffEmail {
  return staffAlertEmail({
    address: input.address,
    projectId: input.projectId,
    track: input.track,
    event: STATUS_EVENT[input.outcome] ?? "status changed",
    what: "status changed",
    why: OUTCOME_PHRASE[input.outcome] ?? input.outcome.replace(/_/g, " "),
  });
}

// ── the three triggers ──────────────────────────────────────────────────────────────────────
const RUN_FIXED_WHY: Record<string, string> = {
  interrupted: "the run's process went away; the portal may already hold a draft. Check the portal before staging this track again.",
  submitted_unconfirmed: "automation clicked the final submit and the portal did not confirm the filing. Verify on the portal before anything is staged or clicked again.",
};

/** A stage run ended. `reason` is the run's own one-line reason (its error_message); it is
 *  scrubbed before it goes anywhere. Returns the send so a test can await it; callers `void` it. */
export function alertStaffOnRunOutcome(
  db: AppDb,
  input: { projectId: string; runId: string; track: string; runStatus: string; reason: string; feeUsd?: number | null },
): Promise<void> {
  try {
    if (!(RUN_STATES_THAT_ALERT as readonly string[]).includes(input.runStatus)) return Promise.resolve();
    const facts = projectFacts(db, input.projectId);
    if (!facts || facts.archived) return Promise.resolve();
    // Fail closed on secrets: an unreadable project row means no free text at all.
    const secrets = projectSecretValuesById(db, input.projectId);
    const why = RUN_FIXED_WHY[input.runStatus] ?? (secrets ? scrubStaffText(input.reason, secrets) : "");
    // A FEE STOP NAMES THE FEE AND ITS AMOUNT (#576) in the "what" — read off the portal's page at
    // the stop; an amount that was not read is said to be unread, never $0. Our own words.
    const what = input.runStatus === "awaiting_payment"
      ? `${RUN_WHAT.awaiting_payment} (${typeof input.feeUsd === "number" && input.feeUsd > 0 ? `fee ${usd(input.feeUsd)}` : "fee amount unread"})`
      : undefined;
    const mail = runAlertEmail({ address: facts.address, projectId: input.projectId, track: input.track, runStatus: input.runStatus, why, what });
    return recordAndSend(db, { orgId: facts.orgId, projectId: input.projectId, kind: "run", ref: input.runId, state: input.runStatus, ...mail });
  } catch (err) {
    logger.warn("staff-alert", `run alert skipped: ${err instanceof Error ? err.message : String(err)}`);
    return Promise.resolve();
  }
}

/** A correction notice was matched (email or portal reading) and recorded. */
export function alertStaffOnCorrection(db: AppDb, input: { projectId: string; correctionId: string; track: string }): Promise<void> {
  try {
    const facts = projectFacts(db, input.projectId);
    if (!facts || facts.archived) return Promise.resolve();
    const mail = correctionAlertEmail({ address: facts.address, projectId: input.projectId, track: input.track });
    return recordAndSend(db, { orgId: facts.orgId, projectId: input.projectId, kind: "correction", ref: input.correctionId, state: "matched", ...mail });
  } catch (err) {
    logger.warn("staff-alert", `correction alert skipped: ${err instanceof Error ? err.message : String(err)}`);
    return Promise.resolve();
  }
}

const UNMATCHED_KIND: Record<string, string> = {
  permit_correction: "permit correction",
  nem_correction: "interconnection (NEM) correction",
  missing_info_request: "request for more information",
};

/** The sender's DOMAIN only ("portlandoregon.gov") — never the mailbox or display name. */
export function senderDomain(from: string): string {
  const all = String(from || "").match(/@([a-z0-9.-]+\.[a-z]{2,})/gi);
  return all?.length ? all[all.length - 1].slice(1).toLowerCase().replace(/\.+$/, "") : "unknown sender";
}

function dashboardLink(): string {
  return `${(process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 4173}`).replace(/\/+$/, "")}/`;
}

/** The unmatched-email alert: the sender's domain, the day and the kind — nothing else (below). */
export function unmatchedEmailAlert(input: { domain: string; day: string; bucket: string }): StaffEmail {
  const kind = UNMATCHED_KIND[input.bucket] ?? "correction";
  return renderStaff(`Action needed: a ${kind} email matched no job (${input.domain})`, {
    audience: "staff",
    preheader: `A ${kind} email from ${input.domain} (${input.day}) could not be matched to any job.`,
    eyebrow: "Action needed · Tracking inbox",
    headline: "An email matched no job",
    intro: [`A ${kind} email came into the tracking inbox and could not be matched to any job.`],
    rows: [
      ["From", input.domain],
      ["Received", input.day],
      ["Why", "it named no address, record number, account or meter that a job holds."],
      ["Next", "find it in the tracking inbox by sender and date, open the job, and add the record or application number to its tracking so the next email matches on its own."],
    ],
    action: { label: `Open ${BRAND}`, url: dashboardLink() },
  });
}

/**
 * A correction email from the tracking inbox matched no job (#522) — it used to be counted and
 * dropped. RULE 2 / no-homeowner-data: the alert carries the sender's domain, the date and the kind,
 * in our own words — never the subject, the body, an address or a record number. The team finds the
 * message in the inbox by sender and date. RULE 6: the org is the inbox SOURCE's (the tracker's
 * scope), never a guess. Deduped per message signature, so the next poll's re-read sends nothing.
 */
export function alertStaffOnUnmatchedCorrectionEmail(
  db: AppDb,
  input: { orgId: string; signature: string; from: string; receivedAt: string | null; bucket: string },
): Promise<void> {
  try {
    const mail = unmatchedEmailAlert({
      domain: senderDomain(input.from),
      day: String(input.receivedAt || "").slice(0, 10) || "unknown date",
      bucket: input.bucket,
    });
    return recordAndSend(db, { orgId: input.orgId || DEFAULT_ORG_ID, projectId: null, kind: "unmatched_email", ref: input.signature, state: "unmatched", ...mail });
  } catch (err) {
    logger.warn("staff-alert", `unmatched email alert skipped: ${err instanceof Error ? err.message : String(err)}`);
    return Promise.resolve();
  }
}

/** Why an emailed job is unsorted, in our own words for the team (never the message's text). */
const UNSORTED_INTAKE_WHY: Record<string, string> = {
  no_tag: "it was sent to the intake address without a client tag.",
  unknown_tag: "no client has the intake tag it was sent to.",
  ambiguous_tag: "more than one client has the intake tag it was sent to.",
  unknown_sender: "the sender is not one of the client's own addresses or intake senders.",
  sender_not_authenticated: "the sender's address could not be verified (authentication failed).",
  no_usable_attachments: "none of its attachments is a PDF or a photo we can use.",
  address_unreadable: "the project address could not be read from its documents.",
  plan_set_names_another_client: "the plan set's licence number belongs to a different client than the tag.",
  failed: "processing failed partway; it can be retried.",
};

/** The unsorted-intake alert: the sender's domain, the day, the reason in our words, a file count. */
export function unsortedIntakeAlert(input: { domain: string; day: string; reason: string; files: number }): StaffEmail {
  const why = scrubStaffText(UNSORTED_INTAKE_WHY[input.reason] ?? "intake could not place it.", []);
  return renderStaff(`Action needed: an emailed job could not be filed (${input.domain})`, {
    audience: "staff",
    preheader: `An emailed job from ${input.domain} (${input.day}) is waiting on the unsorted list.`,
    eyebrow: "Action needed · Emailed jobs",
    headline: "An emailed job needs a person",
    intro: ["A job emailed to the intake address could not be filed on its own. It is waiting on the dashboard's Emailed jobs list, with its files."],
    rows: [
      ["From", input.domain],
      ["Received", input.day],
      ["Files", String(Math.max(0, Math.floor(input.files)))],
      ["Why", why],
      ["Next", "open Emailed jobs on the dashboard: File under client, Retry, or Dismiss it."],
    ],
    action: { label: `Open ${BRAND}`, url: dashboardLink() },
  });
}

/**
 * An emailed job landed unsorted (#541): it used to wait on the dashboard until somebody looked.
 * RULE 2 / no-homeowner-data: the alert carries the sender's DOMAIN, the day, a file count and the
 * reason in our own words — never the subject, the body, a file name or an address. RULE 6: the org
 * is the intake row's own (its client's, else the polling source's). Deduped per intake row, so a
 * re-read or a person's re-run never alerts twice for the same message.
 */
export function alertStaffOnUnsortedIntake(
  db: AppDb,
  input: { orgId: string; intakeId: string; from: string; receivedAt: string | null; reason: string; files: number },
): Promise<void> {
  try {
    const mail = unsortedIntakeAlert({
      domain: senderDomain(input.from),
      day: String(input.receivedAt || "").slice(0, 10) || "unknown date",
      reason: input.reason,
      files: input.files,
    });
    return recordAndSend(db, { orgId: input.orgId || DEFAULT_ORG_ID, projectId: null, kind: "unsorted_intake", ref: input.intakeId, state: "unsorted", ...mail });
  } catch (err) {
    logger.warn("staff-alert", `unsorted intake alert skipped: ${err instanceof Error ? err.message : String(err)}`);
    return Promise.resolve();
  }
}

/** The Company setup alert: the company's name (it is our client, not a homeowner) and how many
 *  answers wait for a person. Never a value the client typed. */
export function clientOnboardingAlert(input: { companyName: string; proposals: number; files: number; filingAnswers?: number }): StaffEmail {
  const company = scrubStaffText(input.companyName || "A client", []);
  const n = Math.max(0, Math.floor(input.proposals));
  const f = Math.max(0, Math.floor(input.files));
  return renderStaff(`Action needed: ${company} sent its company setup`, {
    audience: "staff",
    preheader: `${company} filled in its Company setup page: ${n} answer${n === 1 ? "" : "s"} wait for a person.`,
    eyebrow: "Action needed · Clients",
    headline: "A client sent its company setup",
    intro: ["Nothing it typed is on the client record yet. Each answer waits on the Clients screen until a person accepts, edits or rejects it."],
    rows: [
      ["Client", company],
      ["Answers to review", String(n)],
      ["Certificates", String(f)],
      ...(Number(input.filingAnswers) > 0 ? [["How they file", `${Math.floor(Number(input.filingAnswers))} answer(s), in Destinations to confirm`] as [string, string]] : []),
      ["Next", "open Clients, pick the company, and review Company setup."],
    ],
    action: { label: `Open ${BRAND}`, url: dashboardLink() },
  });
}

/** A client submitted its Company setup page (clientOnboarding.ts). Deduped per link: a link submits
 *  once. RULE 6: the org is the client row's own. Callers `void` it. */
export function alertStaffOnClientOnboarding(
  db: AppDb,
  input: { orgId: string; linkId: string; companyName: string; proposals: number; files: number; filingAnswers?: number },
): Promise<void> {
  try {
    const mail = clientOnboardingAlert(input);
    return recordAndSend(db, { orgId: input.orgId || DEFAULT_ORG_ID, projectId: null, kind: "client_onboarding", ref: input.linkId, state: "submitted", ...mail });
  } catch (err) {
    logger.warn("staff-alert", `client onboarding alert skipped: ${err instanceof Error ? err.message : String(err)}`);
    return Promise.resolve();
  }
}

/** One gap the stage gate named — the shape of RecipeStageGap this needs: our own words for the
 *  field (fieldName), never the portal's recorded label, and never a value (there is none). */
export interface StageHeldGap { kind: string; key: string; fieldName: string; where?: string }

const STAGE_GAP_WHERE: Record<string, string> = {
  project: "project", client: "client record", documents: "documents", portal_questions: "portal questions",
};

/**
 * The stage gate refused a filing (#445) — before any browser opened, so no run row and no run
 * alert. RULE 2: each gap is named by its fieldName (our words: "Homeowner email", "CCB / contractor
 * licence number", a secret's fixed label), never by the step's recorded portal text, and carries no
 * value. Deduped per project + track on the sorted gap keys. Callers `void` it.
 */
export function alertStaffOnStageHeld(
  db: AppDb,
  input: { projectId: string; track: string; gaps: StageHeldGap[] },
): Promise<void> {
  try {
    const gaps = (input.gaps ?? []).filter((g) => g && g.key);
    if (!gaps.length) return Promise.resolve();
    const facts = projectFacts(db, input.projectId);
    if (!facts || facts.archived) return Promise.resolve();
    const state = [...new Set(gaps.map((g) => `${g.kind}:${g.key}`))].sort().join(",");
    const secrets = projectSecretValuesById(db, input.projectId) ?? [];
    const names = [...new Set(gaps.map((g) => {
      const where = STAGE_GAP_WHERE[String(g.where ?? "")];
      return `${String(g.fieldName || g.key)}${where ? ` (${where})` : ""}`;
    }))];
    const why = scrubStaffText(`nothing was opened. Missing: ${names.join("; ")}. Fill ${names.length === 1 ? "it" : "them"}, or send the intake link, then stage again.`, secrets);
    const mail = stageHeldAlertEmail({ address: facts.address, projectId: input.projectId, track: input.track, why });
    const track = String(input.track || "permit");
    return recordAndSend(db, { orgId: facts.orgId, projectId: input.projectId, kind: "stage_held", ref: `${input.projectId}:${track}`, state, ...mail });
  } catch (err) {
    logger.warn("staff-alert", `stage-held alert skipped: ${err instanceof Error ? err.message : String(err)}`);
    return Promise.resolve();
  }
}

/** What staff do for each kind of park, in our own words. */
const PORTAL_WAIT_NEXT: Record<PersonWaitKind, string> = {
  security_code: `enter the security code in that window now: a code usually expires in about ${SECURITY_CODE_EXPIRY_MINUTES} minutes.`,
  captcha: "solve the CAPTCHA in that window now.",
  challenge: `complete the security code or CAPTCHA in that window now: a code usually expires in about ${SECURITY_CODE_EXPIRY_MINUTES} minutes.`,
};

/**
 * The park alert (pure). The job's address, the track, the portal's SITE (a registrable domain we
 * derived from the URL, never the page's text), what it waits for, since when and how long the window
 * is held. Nothing from the portal's page and no credential.
 */
export function portalWaitAlertEmail(input: { address: string; projectId: string; track: string; site: string; kind: PersonWaitKind; sinceMs: number; waitMs: number }): StaffEmail {
  const track = trackLabel(input.track);
  const words = personWaitWords(input.kind);
  const held = input.waitMs > 0
    ? `up to ${Math.max(1, Math.round(input.waitMs / 60_000))} min (until ${clockTime(input.sinceMs + input.waitMs)})`
    : "for a person";
  const portal = input.site ? scrubStaffText(input.site, []) : "the portal";
  return renderStaff(`Action needed now: ${trackPhrase(input.track)} run ${words.charAt(0).toLowerCase()}${words.slice(1)} — ${shortAddress(input.address)}`, {
    audience: "staff",
    preheader: `${input.address}: ${words} on ${portal} since ${clockTime(input.sinceMs)}.`,
    eyebrow: `Action needed now · ${track}`,
    headline: `${words} on ${portal}`,
    intro: [input.address],
    rows: [
      ["Track", track],
      ["Portal", portal],
      ["What happened", `${words} since ${clockTime(input.sinceMs)}`],
      ["Window", `open on the server, held ${held}`],
      ["Next", PORTAL_WAIT_NEXT[input.kind]],
      ["Note", "automation never types, requests or solves it; it only waits and goes on once the portal moves past it."],
    ],
    action: { label: "Open the project", url: projectLink(input.projectId) },
  });
}

/**
 * A run PARKED at a security code or CAPTCHA (portal-bot index.ts personWaitReporter, told once per
 * run at the park). STAFF ONLY, through the same channel and config as every other staff alert (off
 * is recorded, never sent). Deduped per ref (the run). Callers `void` it.
 */
export function alertStaffOnPortalWait(
  db: AppDb,
  input: { projectId: string; ref: string; track: string; site: string; kind: PersonWaitKind; sinceMs: number; waitMs: number },
): Promise<void> {
  try {
    if (!input.projectId || !input.ref) return Promise.resolve();
    const facts = projectFacts(db, input.projectId);
    if (!facts || facts.archived) return Promise.resolve();
    const mail = portalWaitAlertEmail({ address: facts.address, projectId: input.projectId, track: input.track, site: input.site, kind: input.kind, sinceMs: input.sinceMs, waitMs: input.waitMs });
    return recordAndSend(db, { orgId: facts.orgId, projectId: input.projectId, kind: "portal_wait", ref: input.ref, state: `waiting:${input.kind}`, ...mail });
  } catch (err) {
    logger.warn("staff-alert", `portal wait alert skipped: ${err instanceof Error ? err.message : String(err)}`);
    return Promise.resolve();
  }
}

/** A tracking target's outcome changed. `outcome` is what was WRITTEN (a refused reading arrives
 *  as needs_human_review), never what the page said. */
export function alertStaffOnStatusChange(
  db: AppDb,
  input: { projectId: string; targetId: string; track: string; outcome: string; previousOutcome: string },
): Promise<void> {
  try {
    if (!shouldAlertStaffOnStatus(input.outcome, input.previousOutcome)) return Promise.resolve();
    const facts = projectFacts(db, input.projectId);
    if (!facts || facts.archived) return Promise.resolve();
    const mail = statusAlertEmail({ address: facts.address, projectId: input.projectId, track: input.track, outcome: input.outcome });
    // ref: the target (a project has one per filing). No target (an email with no filing to bind
    // to) dedupes per project + track.
    const ref = input.targetId || `${input.projectId}:${input.track || "permit"}`;
    return recordAndSend(db, { orgId: facts.orgId, projectId: input.projectId, kind: "status", ref, state: input.outcome, ...mail });
  } catch (err) {
    logger.warn("staff-alert", `status alert skipped: ${err instanceof Error ? err.message : String(err)}`);
    return Promise.resolve();
  }
}

// ── the morning digest ──────────────────────────────────────────────────────────────────────

const URGENCY_ORDER: Record<string, number> = { overdue: 0, today: 1, waiting: 2, done: 3 };
const URGENCY_HEADING: Record<string, string> = { overdue: "Overdue", today: "Today", waiting: "When you can" };

/** The server's local calendar date, YYYY-MM-DD — the digest's dedupe ref. */
export function localDateKey(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/**
 * The digest for ONE org: its open (unarchived) projects whose next step is the team's, most
 * urgent first. Built from the project list's own next-step answer (getProjectList runs
 * loadNextStepFacts + decideNextStep per row — the same rule table the dashboard shows), scoped
 * by org at the query, so another org's job cannot appear.
 */
export async function buildStaffDigest(db: AppDb, orgId: string, now: Date = new Date()): Promise<StaffEmail & { count: number; items: StaffDigestItem[] }> {
  // Dynamic: repository imports this module (the jobQueue/repository circular-import guard).
  const { getProjectList, unmatchedWaitingCount } = await import("./repository");
  const items: StaffDigestItem[] = [];
  for (let offset = 0; ; offset += 500) {
    const page = getProjectList(db, { orgId, includeArchived: false, limit: 500, offset, sort: "created_desc" });
    for (const p of page.projects) {
      const step = p.nextStep;
      if (!step || step.who !== "me" || step.urgency === "done") continue;
      const secrets = projectSecretValuesById(db, p.id);
      const holder = p.assignedUserId ? String(p.assignedUserId) : "";
      items.push({
        id: p.id,
        address: formatProjectAddress(p) || p.id,
        urgency: step.urgency,
        headline: secrets ? scrubStaffText(step.headline, secrets) : "",
        ...(holder ? { assigneeUserId: holder, assignee: staffUserLabel(db, holder) || "a team member" } : {}),
      });
    }
    if (page.projects.length < 500) break;
  }
  // #474: mail that matched no job, waiting on a person — this org's own count only (rule 6).
  return { ...staffDigestEmail(items, now, { unmatchedMail: unmatchedWaitingCount(db, orgId) }), count: items.length, items };
}

/** One job on the digest: its address, urgency and the next step's headline (already scrubbed),
 *  and who holds it (#437) — the holder's display name, never an address. */
export interface StaffDigestItem { id: string; address: string; urgency: string; headline: string; assignee?: string; assigneeUserId?: string }

/** A person's own digest (#437): the address it goes to and the message. */
export interface PersonalDigest { userId: string; email: string; count: number; subject: string; body: string; html: string }

/**
 * "YOUR JOBS" (#437, owner 2026-12-03: "alerts go to the person that owns them"): from the lead
 * digest's items, one digest per person who holds at least one of them, listing ONLY that person's
 * jobs. Addressed to the holder's login only when jobAlertAssignee accepts it for every one of those
 * jobs (an active staff login of this org, one plain address, not the job's client-side address)
 * AND the address is no client-side address anywhere in the org (addressIsClientSide). A person
 * who fails either check gets no personal digest; their jobs are still on the lead digest.
 */
export function personalDigests(db: AppDb, orgId: string, items: StaffDigestItem[], now: Date): PersonalDigest[] {
  const byUser = new Map<string, { email: string; items: StaffDigestItem[]; ok: boolean }>();
  for (const it of items) {
    if (!it.assigneeUserId) continue;
    const who = jobAlertAssignee(db, it.id, orgId);
    const entry = byUser.get(it.assigneeUserId) ?? { email: who?.email ?? "", items: [], ok: true };
    if (!who || who.userId !== it.assigneeUserId || (entry.email && entry.email !== who.email)) entry.ok = false;
    entry.items.push(it);
    byUser.set(it.assigneeUserId, entry);
  }
  const out: PersonalDigest[] = [];
  for (const [userId, e] of byUser) {
    if (!e.ok || !e.email || addressIsClientSide(db, orgId, e.email)) continue;
    // The person's own list: no holder names on it (they are all theirs).
    const mine = e.items.map(({ assignee: _a, assigneeUserId: _u, ...rest }) => rest);
    out.push({ userId, email: e.email, count: mine.length, ...staffDigestEmail(mine, now, { personal: true }) });
  }
  return out;
}

/** The digest message for a list of jobs (pure): most urgent first, grouped, a link per job. */
//
// THE LEAD DIGEST (the org's shared list, #437): when any listed job has a holder, the jobs nobody
// holds come FIRST under their own heading ("Nobody holds these yet"), and every held job names its
// holder. With no holder on any job it reads exactly as before. A PERSONAL digest (opts.personal)
// lists only that person's jobs and says "your"; the unmatched-mail count (#474) is the lead's only.
export function staffDigestEmail(jobs: StaffDigestItem[], now: Date, opts: { personal?: boolean; unmatchedMail?: number } = {}): StaffEmail {
  const anyHeld = !opts.personal && jobs.some((j) => j.assignee);
  const unheldFirst = (j: StaffDigestItem) => (anyHeld && !j.assignee ? 0 : 1);
  const items = [...jobs].sort((a, b) => unheldFirst(a) - unheldFirst(b)
    || (URGENCY_ORDER[a.urgency] ?? 9) - (URGENCY_ORDER[b.urgency] ?? 9) || a.address.localeCompare(b.address));
  const date = localDateKey(now);
  const n = items.length;
  const needs = opts.personal
    ? `${n} of your jobs need${n === 1 ? "s" : ""} you today`
    : `${n} job${n === 1 ? "" : "s"} need${n === 1 ? "s" : ""} you today`;
  const subject = n ? `${needs} (${date})` : `Nothing needs you today (${date})`;
  const sections: EmailSection[] = [];
  for (const it of items) {
    const heading = anyHeld && !it.assignee ? "Nobody holds these yet" : URGENCY_HEADING[it.urgency] ?? sentenceCase(it.urgency.replace(/_/g, " "));
    if (sections.at(-1)?.heading !== heading) sections.push({ heading, items: [] });
    const holder = anyHeld && it.assignee ? ` (${it.assignee})` : "";
    sections.at(-1)!.items!.push({ text: `${it.address}: ${it.headline || "open the project"}${holder}`, url: projectLink(it.id), linkLabel: "Open the project" });
  }
  const what = opts.personal ? "of your jobs whose next step is yours" : "whose next step is ours";
  // MAIL THAT MATCHED NO JOB (#474): a count and a link, never a sender, subject or address.
  const unmatched = opts.personal ? 0 : Math.max(0, Math.floor(Number(opts.unmatchedMail) || 0));
  if (unmatched) {
    sections.push({ heading: "Unmatched mail", items: [{ text: `${unmatched} agency or utility email${unmatched === 1 ? "" : "s"} matched no job. Attach each to its job or mark it not a job.`, url: dashboardLink(), linkLabel: "Open the Email tracker" }] });
  }
  return renderStaff(subject, {
    audience: "staff",
    preheader: n ? `${n} job${n === 1 ? "" : "s"} ${what}, most urgent first.` : "No open job is waiting on the team this morning.",
    eyebrow: `${opts.personal ? "Your morning digest" : "Morning digest"} · ${date}`,
    headline: n ? sentenceCase(needs) : "Nothing needs you today",
    intro: [n ? `${n} job(s) ${what}, ${anyHeld ? "the ones nobody holds first, then " : ""}most urgent first.` : "No open job is waiting on the team this morning."],
    sections,
    action: { label: "Open the dashboard", url: dashboardLink() },
  });
}

/**
 * Send today's digest to every configured org whose digest is due: the hour has come (server local
 * time) and today's row is not there yet. Idempotent per org per day through the same claim the
 * alerts use (kind digest, ref = local date). Never throws.
 */
export async function sendStaffDigestsIfDue(db: AppDb, now: Date = new Date()): Promise<string[]> {
  const sent: string[] = [];
  try {
    const hour = staffDigestHour();
    if (hour === null || now.getHours() < hour) return sent;
    const date = localDateKey(now);
    for (const orgId of configuredStaffOrgs()) {
      // Cheap pre-check before building: the digest reads every project of the org.
      const done = db.get("SELECT 1 FROM staff_notifications WHERE org_id = ? AND kind = 'digest' AND ref = ? LIMIT 1", [orgId, date]);
      if (done) continue;
      const { subject, body, html, items } = await buildStaffDigest(db, orgId, now);
      await recordAndSend(db, { orgId, projectId: null, kind: "digest", ref: date, state: "digest", subject, body, html });
      sent.push(orgId);
      // Each holder's own "your jobs" digest (#437): email only, so only with the product's SMTP; a
      // person with nothing on the list gets nothing. One per person per day (ref = date:user).
      if (smtpConfiguredFor()) {
        for (const d of personalDigests(db, orgId, items, now)) {
          await recordAndSend(db, { orgId, projectId: null, kind: "digest", ref: `${date}:${d.userId}`, state: "digest", subject: d.subject, body: d.body, html: d.html, personalTo: d.email });
        }
      }
    }
  } catch (err) {
    logger.warn("staff-alert", `morning digest failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  return sent;
}

/** Check every 5 minutes whether the morning digest is due. Mirrors the other schedulers
 *  (setInterval + unref, BACKGROUND_WORKERS=off means off). */
export function startStaffDigestScheduler(db: AppDb): void {
  if (process.env.BACKGROUND_WORKERS === "off") return;
  const hour = staffDigestHour();
  if (hour === null || !configuredStaffOrgs().length) {
    logger.info("staff-alert", `Morning digest off (${hour === null ? "STAFF_DIGEST_HOUR is off" : "no staff alert channel configured"}).`);
    return;
  }
  logger.info("staff-alert", `Morning digest on: ${String(hour).padStart(2, "0")}:00 server time.`);
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try { await sendStaffDigestsIfDue(db); } finally { running = false; }
  };
  setTimeout(() => void tick(), 60_000).unref();
  setInterval(() => void tick(), 5 * 60_000).unref();
}
