// ---------------------------------------------------------------------------
// Client notifier — PORTAL UPDATES DELIVERED TO CLIENTS, not just drafted.
//
// Before this module, every approval/correction produced an operator toast and
// a copy/paste draft, but nothing ever reached the client (installer). Now,
// when a monitored permit/NEM status CHANGES to something the client cares
// about (permit issued, ready for issue/fees, NEM approved, correction, ready
// for install handoff), we:
//   1. build a plain-language update email for the submitting client (text + HTML, one layout
//      for every email we send: emailLayout.ts, #589),
//   2. include their tokenized read-only status link (auto-created on first
//      send) so they can self-serve progress checks,
//   3. SEND it over SMTP when configured (SMTP_HOST + SMTP_FROM), and
//   4. ALWAYS record the communication in the CRM (channel "email", with
//      delivery_status/delivery_detail/recipient as COLUMNS — migration v25;
//      it used to be a prefix inside the subject, which made "what did we fail
//      to send?" unqueryable), and
//   5. record the SAME sentences as a client_update note on the project, so the
//      client's portal and their inbox never carry two wordings for one event.
//      The note is written before the send is attempted, deliberately: it must
//      not go dark just because SMTP is unconfigured.
//
// No SMTP configured → the email is still recorded as a DRAFT communication
// (visible in the dashboard to copy/send by hand), so behaviour degrades
// gracefully instead of silently dropping the update.
//
// PII: client-facing content carries the project address + status labels only —
// never account/meter numbers, credentials, or raw scraped portal text.
// ---------------------------------------------------------------------------
import crypto from "node:crypto";
import type { AppDb } from "./db";
import type { ProjectRecord } from "../../shared/src/types";
import { addCommunication, undeliveredCommunications } from "./crm";
import { clientEmailSubject, clientUpdateFor, clientUpdateEmail, isClientFacingOutcome, recordClientUpdateNote, type ClientUpdate } from "./clientUpdates";
import { mailFrom, wrapPlainText } from "./emailLayout";
import { addAuditLog } from "./audit";
import { clientLinkRefusal } from "./clientLinkGuard";
import { text } from "./json";
import { logger } from "./logger";
import { outcomeTrack, type ReadingProvenance } from "./permitMonitor";
import { INSTALLER_HANDOFF_SENDER, installerHandoffAttachments, type HandoffAttachment } from "./handoffDocuments";

/**
 * `provenance` is REQUIRED, not an optional trailing argument (CLAUDE.md: an omitted one fails
 * open). It is the writer's own readingMayFinishTrack verdict on this reading — the SAME predicate
 * that decided whether the track status was written — so a reading the writer refused (an email's
 * approval, a no-target reading, the other track's family on this target) is refused here for the
 * same reason, and a client is never told what the project was not. Only the finishing family
 * (outcomeTrack != null) is provenance-gated: a correction from an AHJ's own email is still news
 * the client hears ("we are reading exactly what they asked for"), as it always was.
 */
export function shouldNotifyClient(outcome: string, previousOutcome: string | null | undefined, provenance: ReadingProvenance): boolean {
  // Derived from clientUpdates.ts, never a second copy — see CLIENT_FACING_OUTCOMES there.
  if (!isClientFacingOutcome(outcome)) return false;
  if (outcomeTrack(outcome) && !provenance.trusted) return false;
  // Only on a CHANGE — the monitor re-checks every few days and must not re-send
  // "permit issued" on every poll of an already-issued permit.
  return outcome !== (previousOutcome || "");
}

// Lazily create the project's read-only status-share token (also used by the
// dashboard's "share status link" action). Idempotent.
export function ensureStatusShareToken(db: AppDb, projectId: string): string {
  const row = db.get<{ status_share_token?: string }>("SELECT status_share_token FROM projects WHERE id = ?", [projectId]);
  const existing = row?.status_share_token ? String(row.status_share_token) : "";
  if (existing) return existing;
  const token = crypto.randomBytes(18).toString("base64url");
  db.run("UPDATE projects SET status_share_token = ?, updated_at = ? WHERE id = ?", [token, new Date().toISOString(), projectId]);
  return token;
}

// projectAddress is often already the FULL "street, city, state" string — appending
// city/state again produced "…, Salem, OR, Salem, OR". Append only what's missing.
export function formatProjectAddress(p: { projectAddress?: string; city?: string; state?: string }): string {
  const base = (p.projectAddress || "").trim();
  const parts = [base];
  if (p.city && !base.toLowerCase().includes(p.city.toLowerCase())) parts.push(p.city);
  if (p.state && !new RegExp(`\\b${p.state}\\b`, "i").test(base)) parts.push(p.state);
  // ONE address format on every client page and email: "Bend, OR 97701", never "Bend, OR, 97701"
  // (the plan-set parser stores the comma before the ZIP).
  return parts.filter(Boolean).join(", ").replace(/, ([A-Z]{2}), (\d{5}(?:-\d{4})?)$/, ", $1 $2");
}

let warnedLocalhostBase = false;
export function statusShareUrl(token: string): string {
  const base = (process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 4173}`).replace(/\/+$/, "");
  // A client-facing email carrying a localhost link is dead on arrival — say so
  // once, loudly, instead of letting every notification quietly ship broken links.
  if (!process.env.PUBLIC_BASE_URL && !warnedLocalhostBase) {
    warnedLocalhostBase = true;
    console.warn("[notify] PUBLIC_BASE_URL is not set — client-facing status links will point at localhost and will not work off this machine. Set PUBLIC_BASE_URL in .env.");
  }
  return `${base}/status?token=${encodeURIComponent(token)}`;
}

/** SMTP_HOST and SMTP_FROM are both set. Shared with clientRequestLinks.ts (#488), so the two
 *  outbound client channels agree on what "configured" means. */
export function smtpConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_FROM);
}

export interface SendEmailOptions {
  /** The HTML part, rendered by the layout (emailLayout.renderEmail) from the same content as the
   *  text. Unset: the text is wrapped in the layout (wrapPlainText), so every email gets the look. */
  html?: string;
  /** Where the recipient's Reply should go, when that is not SMTP_FROM: the intake reply (#540)
   *  sends the client back to intake+<their tag>@…, so the files they reply with reach the job. */
  replyTo?: string;
  /** The message's own Message-ID ("<…@…>"), when the sender needs to recognise a reply to it by
   *  its In-Reply-To / References (#540). Unset: nodemailer mints one. */
  messageId?: string;
  /** Copy recipients (staff alerts: the shared list, when the job's assignee is the To, #437). */
  cc?: string;
}

/**
 * What sendEmail hands nodemailer — split out so a test can compile the message without opening a
 * connection. MULTIPART: the text twin and the HTML part, always both. FROM (#589): SMTP_FROM is
 * the bare address and SMTP_FROM_NAME the display name ("<BRAND> Filings" when unset); an older
 * "Name <address>" SMTP_FROM still works (emailLayout.mailFrom).
 */
export function buildMailOptions(to: string, subject: string, textBody: string, attachments: HandoffAttachment[] = [], opts: SendEmailOptions = {}) {
  return {
    from: mailFrom(process.env.SMTP_FROM, process.env.SMTP_FROM_NAME),
    to,
    subject,
    text: textBody,
    html: opts.html || wrapPlainText(textBody, { subject }),
    ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
    ...(opts.messageId ? { messageId: opts.messageId } : {}),
    ...(opts.cc ? { cc: opts.cc } : {}),
    ...(attachments.length ? { attachments: attachments.map((a) => ({ filename: a.filename, path: a.path, ...(a.contentType ? { contentType: a.contentType } : {}) })) } : {}),
  };
}

/** `attachments`: the installer handoff's issued documents (handoffDocuments.ts) — the one caller
 *  that attaches anything. `opts.html`: the layout's HTML part (see buildMailOptions). */
export async function sendEmail(to: string, subject: string, textBody: string, attachments: HandoffAttachment[] = [], opts: SendEmailOptions = {}): Promise<void> {
  const { default: nodemailer } = await import("nodemailer");
  const port = Number(process.env.SMTP_PORT || 587);
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: process.env.SMTP_SECURE === "true" || port === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || "" } : undefined,
  });
  await transporter.sendMail(buildMailOptions(to, subject, textBody, attachments, opts));
}

/**
 * Re-send one message that never left. Used by scripts/undelivered.ts after SMTP is configured,
 * so a backlog written during an outage is not simply lost.
 *
 * THE RECIPIENT IS RE-RESOLVED, not replayed. Rows backfilled from the old subject-line prefix
 * carry no recipient at all, and an address recorded weeks ago may since have been corrected —
 * this is exactly the window in which somebody fixes the address that caused the failure. The
 * stored one is the fallback, not the source of truth.
 *
 * Never throws: a failure re-stamps the row and is reported, so a bad address in a backlog of
 * twenty cannot stop the other nineteen.
 */
/**
 * Rebuild the status link inside a stored message body.
 *
 * THE LINK IS FROZEN INTO THE PROSE. A message drafted while PUBLIC_BASE_URL was unset carries
 * "Live status page (no login needed): http://localhost:4173/status?token=..." as literal text.
 * Setting the env var later does not rewrite it, so re-sending the backlog would deliver a dead
 * link to a real client and then mark the row `sent` — the precise failure scripts/undelivered.ts
 * refuses to risk, arriving by a different door. All three stranded rows on the live database
 * were written that way.
 */
function refreshStatusLink(db: AppDb, projectId: string | null, body: string): string {
  if (!projectId) return body;
  try {
    const link = statusShareUrl(ensureStatusShareToken(db, projectId));
    return body.replace(/^Live status page \(no login needed\): .*$/m, `Live status page (no login needed): ${link}`);
  } catch {
    return body;   // a body we cannot rewrite still beats not sending
  }
}

export async function resendCommunication(
  db: AppDb,
  comm: { id: string; projectId: string | null; recipient: string; subject: string; body: string; loggedBy?: string },
): Promise<{ delivered: boolean; to: string; detail: string }> {
  // A HELD MESSAGE IS NEVER RE-SENT BY THE BACKLOG. It was written while client email was switched
  // off (HELD_DELIVERY_STATUS), and it stays unsent whatever the switch says now: only a person's
  // release of that one message may send it, and there is no such door yet. Asked FIRST, from the
  // row itself (never the caller's copy), and the row is left exactly as it was.
  try {
    const current = db.get<{ delivery_status?: string }>("SELECT delivery_status FROM communications WHERE id = ?", [comm.id]);
    if (String(current?.delivery_status ?? "") === HELD_DELIVERY_STATUS) {
      return { delivered: false, to: comm.recipient.trim() || "(none)", detail: HELD_NOT_RESENT_DETAIL };
    }
  } catch {
    // A row we cannot read is not known to be sendable: refuse rather than guess.
    return { delivered: false, to: comm.recipient.trim() || "(none)", detail: "The message's delivery status could not be read, so it was not re-sent." };
  }
  let to = "";
  let clientId: string | null = null;
  try {
    const project = comm.projectId
      ? db.get<{ client_id?: string }>("SELECT client_id FROM projects WHERE id = ?", [comm.projectId])
      : null;
    if (project?.client_id) {
      clientId = project.client_id;
      const client = db.get<{ business_email?: string; updates_inbox?: string }>(
        "SELECT business_email, updates_inbox FROM clients WHERE id = ?", [project.client_id],
      );
      to = (client?.updates_inbox || "").trim() || (client?.business_email || "").trim();
    }
  } catch { /* fall through to the stored address */ }
  to = to || comm.recipient.trim();

  // THE CLIENT-EMAIL SWITCH GUARDS THE BACKLOG TOO. A re-send is a client email like any other, so
  // it asks the one answer (clientEmailsOffFor) before anything else. Silenced = the row stays a
  // draft with the reason, never marked failed (nothing was tried) and never sent. A message with
  // no project (so no client to name) counts as off while the switch is off.
  if (clientEmailsOffFor(clientId)) {
    const detail = "Client email is switched off (CLIENT_NOTIFICATIONS) and this client is not on the allow list, so it was not re-sent.";
    db.run("UPDATE communications SET delivery_status = 'draft', delivery_detail = ? WHERE id = ?", [detail, comm.id]);
    logger.warn("notify", `held a stranded client message: ${detail}`);
    return { delivered: false, to: to || "(none)", detail };
  }

  if (!to) {
    const detail = "No recipient: the project has no client, or the client has neither an updates inbox nor a business email.";
    db.run("UPDATE communications SET delivery_status = 'failed', delivery_detail = ? WHERE id = ?", [detail, comm.id]);
    return { delivered: false, to: "(none)", detail };
  }
  const body = refreshStatusLink(db, comm.projectId, comm.body);
  // NO DEAD LINK TO A CLIENT (clientLinkGuard.ts): a project's message carries its status link, so it
  // needs a base a client can open; every body is scanned for a local link. Refused = left a draft
  // with the reason, never marked failed (nothing was tried) and never sent.
  const linkRefusal = clientLinkRefusal({ body, carriesLink: Boolean(comm.projectId) });
  if (linkRefusal) {
    db.run("UPDATE communications SET delivery_status = 'draft', delivery_detail = ?, recipient = ?, body = ? WHERE id = ?", [linkRefusal, to, body, comm.id]);
    logger.warn("notify", `held back a stranded client message to ${to}: ${linkRefusal}`);
    return { delivered: false, to, detail: linkRefusal };
  }
  // AN INSTALLER HANDOFF DRAFTED WHILE SMTP WAS UNSET (#491) lists its documents as attached, so
  // the backlog sends it WITH them — resolved now through the same allowlist the first attempt
  // used, never a list stored on the row.
  const attachments = comm.loggedBy === INSTALLER_HANDOFF_SENDER && comm.projectId
    ? installerHandoffAttachments(db, comm.projectId)
    : [];
  try {
    // Only the stored text exists here, so the message goes out as that text wrapped in the
    // layout (sendEmail's wrapPlainText fallback) — still the look, never a bare text email.
    await sendEmail(to, comm.subject, body, attachments);
    db.run(
      "UPDATE communications SET delivery_status = 'sent', delivery_detail = '', recipient = ?, body = ? WHERE id = ?",
      [to, body, comm.id],
    );
    logger.info("notify", `re-sent a stranded client message to ${to} (${comm.subject})`);
    return { delivered: true, to, detail: "" };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    // The rewritten body is persisted on failure TOO. The row should always hold what we would
    // actually send, so the next attempt starts from the repaired link rather than re-deriving
    // it — and so a human reading the row sees the message as it now stands.
    db.run(
      "UPDATE communications SET delivery_status = 'failed', delivery_detail = ?, recipient = ?, body = ? WHERE id = ?",
      [detail, to, body, comm.id],
    );
    logger.warn("notify", `re-send failed for ${to}: ${detail}`);
    return { delivered: false, to, detail };
  }
}

/**
 * THE CLIENT-EMAIL SWITCH, ONE ANSWER for every client email: status and filing updates, the
 * installer handoff, intake and login request links and their reminders, and the email-intake
 * reply. Four copies of this regex used to answer it separately.
 *
 * CLIENT_NOTIFICATIONS=off (or 0/false) silences them all. "off" too: every other kill switch in
 * this codebase accepts it, and the demo kit's .env said CLIENT_NOTIFICATIONS=off for weeks while
 * the old line quietly ignored it. CLIENT_NOTIFICATIONS_ALLOW_CLIENTS names the clients (ids,
 * separated by commas or spaces) that are still mailed while it is off: a test client, so email
 * can be exercised end to end while every real client stays silent (owner, 2026-11-03: never
 * email the real client while email is being worked on). A caller that cannot name the client
 * gets "off": the exception never widens to an unknown recipient.
 */
export function clientEmailsOffFor(clientId: string | null | undefined): boolean {
  if (!/^(0|false|off)$/i.test(String(process.env.CLIENT_NOTIFICATIONS ?? "").trim())) return false;
  const id = String(clientId ?? "").trim();
  if (!id) return true;
  const allowed = String(process.env.CLIENT_NOTIFICATIONS_ALLOW_CLIENTS ?? "").split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  return !allowed.includes(id);
}

/**
 * THE DELIVERY STATUS OF A MESSAGE THE CLIENT-EMAIL SWITCH HELD (owner review 2026-12-01, item 3:
 * "keep records while email is off"). The note, the ask and the email are written as always; only
 * the send obeys the switch, and the email is kept as `held`.
 *
 * NOT "draft". A draft is a message we could not send yet (SMTP unset, a dead link), and the
 * backlog (crm.undeliveredCommunications, scripts/undelivered.ts --send) re-sends drafts. A held
 * message must NEVER go out by itself — not on a retry, a reminder, a digest or the backlog, and
 * not when the switch is turned back on. Only a person's release of that one message may send it,
 * and no such door exists yet, so a held message is unsendable. resendCommunication refuses it.
 */
export const HELD_DELIVERY_STATUS = "held";
export const CLIENT_EMAIL_HELD_DETAIL =
  "Client email is switched off on this server (CLIENT_NOTIFICATIONS), so this was recorded and not sent. It is never sent automatically, even after the switch is turned on.";
const HELD_NOT_RESENT_DETAIL =
  "This message was held while client email was switched off; a held message is never re-sent automatically.";

/**
 * Whether a client update must not even be RECORDED: no submitting client, or an archived project.
 * The client-email switch is deliberately NOT a reason here: with email off the note, the ask and
 * the email are still written and only the send is held (clientEmailsOffFor, asked at the send).
 * Synchronous, so the filing door can ask it before it claims its once-per-track marker.
 */
export function clientUpdatesUnrecorded(db: AppDb, project: Pick<ProjectRecord, "id" | "clientId">): boolean {
  if (!project.clientId) return true;
  return projectArchived(db, project.id);
}

/**
 * Whether this project's client would be EMAILED nothing: the switch, no client, or an archived
 * project. Every client update records first (clientUpdatesUnrecorded) and asks the switch at the
 * send; this stays the one "would anything be sent" answer.
 */
export function clientUpdatesSilenced(db: AppDb, project: Pick<ProjectRecord, "id" | "clientId">): boolean {
  if (clientEmailsOffFor(project.clientId)) return true;
  return clientUpdatesUnrecorded(db, project);
}

function projectArchived(db: AppDb, projectId: string): boolean {
  // AN ARCHIVED PROJECT DOES NOT TALK. Hiding the card was only half the feature: the monitor
  // keeps polling an archived project's permit_check_targets row, and on an outcome change this
  // function emailed the client about a job their tracker says does not exist — and minted a
  // working per-project status link while doing it. That is the duplicate-job confusion the
  // archive exists to remove, arriving down the other channel.
  //
  // Read fresh from the row, not from the passed record: callers hold a ProjectRecord captured
  // before the archive and it carries no archived_at.
  const archived = db.get<{ archived_at?: string }>(
    "SELECT archived_at FROM projects WHERE id = ?", [projectId],
  );
  if (String(archived?.archived_at || "").trim()) {
    logger.info("notify", "skipped a client update for an archived project", { projectId });
    return true;
  }
  return false;
}

/**
 * The client notice for one update: subject, the text twin (the stored body) and the HTML part.
 * BRAND — EVENT — HOMEOWNER — ADDRESS (clientEmailSubject); the address falls back to the project
 * id so a subject always identifies the job.
 */
export function clientUpdateNotice(
  update: ClientUpdate,
  opts: { company: string; homeownerName: string; address: string; fallbackRef: string; statusLine: string; link: string },
): { subject: string; body: string; html: string } {
  const subject = clientEmailSubject(update.subject, opts.homeownerName, opts.address || opts.fallbackRef);
  const { body, html } = clientUpdateEmail(update, { company: opts.company, address: opts.address, statusLine: opts.statusLine, link: opts.link });
  return { subject, body, html };
}

/** Notify the submitting client of a status change. Never throws — a delivery
 *  problem must never break the monitor tick that detected the change. */
export async function notifyClientOfStatusChange(
  db: AppDb,
  project: ProjectRecord,
  evt: {
    outcome: string; statusLabel: string; targetType: string; permitType?: string; permitNumber?: string; applicationNumber?: string;
    /** The filing event's resolved agency and measured review time (clientFilingUpdate.ts). */
    agency?: string; reviewDays?: number | null;
  },
): Promise<void> {
  try {
    // No client or an archived project: nothing is recorded. The client-email switch is NOT asked
    // here — with email off the note and the email are still written; only the send is held below.
    if (clientUpdatesUnrecorded(db, project)) return;

    // THE NOTE IS WRITTEN FIRST, BEFORE ANYTHING THAT CAN BAIL OUT.
    //
    // It used to sit below the recipient lookup, which meant a client with no updates_inbox AND
    // no business_email got no portal note either — the silent return INTAKE_CHECKLIST.md
    // documents, now taking a second channel down with it. That is precisely the "both channels
    // go dark together" this ordering exists to prevent, and the email backlog already proved
    // how long that goes unnoticed. The page is the channel that does not need a mail server, a
    // configured base URL, or a correct address, so it must not inherit their failures.
    const update = clientUpdateFor(db, project, evt.outcome, {
      targetType: evt.targetType,
      permitType: evt.permitType,
      permitNumber: evt.permitNumber,
      applicationNumber: evt.applicationNumber,
      agency: evt.agency,
      reviewDays: evt.reviewDays,
    });
    if (!update) return;   // not a client-facing outcome; that gate lives in clientUpdates.ts
    try {
      recordClientUpdateNote(db, project.id, update);
    } catch (err) {
      logger.warn("notify", `could not record the client note: ${err instanceof Error ? err.message : String(err)}`);
    }

    // THE SHARED INBOX IS THE ONE FIELD WHOSE ENTIRE PURPOSE IS THIS MESSAGE.
    //
    // The onboarding guide asks for it as REQUIRED, in these words: "Shared inbox for Keelix
    // updates — where we send confirmations, status updates and corrections. A shared inbox,
    // not one person's." Migration v18 added the column, the intake template collects it and
    // INTAKE_CHECKLIST.md documents it — and this function sent to business_email, so every
    // status update went to the general company address the customer was explicitly told it
    // would not go to. A contract term that the software quietly does not honour.
    //
    // business_email stays as the fallback, because an update reaching the wrong inbox beats
    // an update nobody gets.
    const client = db.get<{ company_name?: string; business_email?: string; updates_inbox?: string }>(
      "SELECT company_name, business_email, updates_inbox FROM clients WHERE id = ?",
      [project.clientId],
    );
    const to = (client?.updates_inbox || "").trim() || (client?.business_email || "").trim();
    if (!to) return;

    const token = ensureStatusShareToken(db, project.id);
    const link = statusShareUrl(token);
    const address = formatProjectAddress(project);

    // ONE VOICE, TWO CHANNELS: the same `update` the note above was rendered from.
    const { subject, body, html } = clientUpdateNotice(update, {
      company: String(client?.company_name || ""),
      homeownerName: text(project.homeownerName),
      address,
      fallbackRef: project.id,
      statusLine: evt.statusLabel || evt.outcome,
      link,
    });

    // THE TWO WAYS THIS DOES NOT ARRIVE ARE DIFFERENT PROBLEMS, so they are recorded as
    // different statuses. "draft" means we never tried — SMTP_HOST/SMTP_FROM are unset, which is
    // a deployment step nobody has done. "failed" means we tried and the server refused, which
    // is an incident with an error message worth keeping. They used to share one subject-line
    // string, and the deployment step went undone for twelve days behind it.
    let deliveryStatus = "draft";
    let deliveryDetail = "SMTP is not configured (SMTP_HOST / SMTP_FROM are unset), so no send was attempted.";
    // THE SWITCH GOVERNS THE SEND, AND ONLY THE SEND. Asked here, immediately before the transport,
    // so the note above and the record below are written either way. A held message is stored as
    // `held`, never `draft`: nothing re-sends it later (HELD_DELIVERY_STATUS).
    const held = clientEmailsOffFor(project.clientId);
    // NO DEAD LINK TO A CLIENT (clientLinkGuard.ts): the status link must open off this machine.
    // Asked only when a send would happen, so the "never tried" draft above keeps its own reason.
    const linkRefusal = !held && smtpConfigured() ? clientLinkRefusal({ body, html }) : null;
    if (held) {
      deliveryStatus = HELD_DELIVERY_STATUS;
      deliveryDetail = CLIENT_EMAIL_HELD_DETAIL;
    } else if (linkRefusal) {
      deliveryDetail = linkRefusal;
    } else if (smtpConfigured()) {
      try {
        await sendEmail(to, subject, body, [], { html });
        deliveryStatus = "sent";
        deliveryDetail = "";
      } catch (err) {
        deliveryStatus = "failed";
        deliveryDetail = err instanceof Error ? err.message : String(err);
        logger.warn("notify", `client email send failed (${to}): ${deliveryDetail}`);
      }
    }
    const delivered = deliveryStatus === "sent";
    // Always on the record — the project timeline shows what the client was told. The subject is
    // the subject: delivery state is in its own column, so "what did we fail to send?" is a
    // query, and a stranded row still holds exactly what we would send if we re-tried.
    addCommunication(db, {
      projectId: project.id,
      direction: "outbound",
      channel: "email",
      subject,
      body,
      loggedBy: "client-notifier (automated)",
      deliveryStatus,
      deliveryDetail,
      recipient: to,
    });
    addAuditLog(db, project.id, "system", "client-notifier",
      delivered ? "client.notified" : held ? "client.notification_held" : "client.notification_drafted", {
        outcome: evt.outcome, targetType: evt.targetType, to: to.replace(/(.).+(@.*)/, "$1***$2"),
      });
    if (delivered) {
      logger.info("notify", `sent client update (${evt.outcome}) for project ${project.id}`);
    } else if (held) {
      // Not "waiting" and no undelivered.ts hint: a held message is never sent by the backlog.
      logger.info("notify", `client update (${evt.outcome}) recorded and held for project ${project.id}: client email is switched off`);
    } else {
      // WARN, WITH THE RUNNING TOTAL. An INFO line saying "drafted" is what this used to be, and
      // it scrolled past three times without anyone reading it. A number that only goes up is
      // harder to ignore than an event that looks the same every time.
      const stranded = undeliveredCommunications(db).length;
      logger.warn("notify", `client update NOT delivered (${deliveryStatus}) for project ${project.id}: ${deliveryDetail} — ${stranded} message(s) now waiting. Run: npx tsx scripts/undelivered.ts`);
    }
  } catch (err) {
    logger.warn("notify", `client notification failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
