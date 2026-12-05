// ---------------------------------------------------------------------------
// FOLLOW UP WITH THE AGENCY WHEN A REVIEW RUNS LATE (owner ask 2026-12-04: "if the AHJ isn't
// approved within their SLA it sends out an email to them to follow up"; card: fully automatic
// from day one).
//
// For every filed permit / NEM track still in review, Keelix knows how long the agency should take
// (agencyEstimate.ts: its own timed records once there are five, and the agency's own published
// time when an official page or a person-verified lookup states it). Once a filing has waited that
// long PLUS a grace period, Keelix sends the agency one short, polite status-check email quoting the
// record number — then waits an interval before the next, and stops after a few.
//
// RULES, AND HOW THIS MODULE KEEPS THEM:
//   · DOORS (owner 2026-11-10): it emails ONLY an address a NAMED PERSON verified for that agency
//     (agency_followup_contacts, setFollowupContact is the only writer), read from the agency's own
//     page with the address in its quoted words, on a government domain or the page's own domain —
//     filingEmail's filingEmailRecordProblems, the same test a filing address passes. Nothing sends
//     to a seeded, looked-up, model-read or reply-to address. The agency's verified filing-email
//     address is offered as a PRE-FILL for a person to confirm, never used on its own.
//   · NOT A FILING (rule 1): the email asks a question; it attaches nothing, files nothing, pays
//     nothing, and never changes a track's status. Its own switch, REVIEW_FOLLOWUP_ALLOW_SEND=1, turns
//     automatic sending on; FILING_EMAIL_ALLOW_SEND and PORTAL_ALLOW_FINAL_SUBMIT never do.
//   · NO GUESS: no expected time on record → no follow-up. A prior pooled from other agencies is
//     never a reason to email this one.
//   · ONE PER INTERVAL: each follow-up of one filing is a row claimed (UNIQUE project, track, clock,
//     sequence) BEFORE the mail server is touched, so two ticks — or a tick and a person's click —
//     cannot both send it. A failed or interrupted send counts: it is never retried inside the
//     interval. At most REVIEW_FOLLOWUP_MAX per filing; then a person calls.
//   · PER CLIENT (owner 2026-12-04, "Don't send emails for any Infinity projects"): the client's
//     "Agency follow-up emails" switch (clients.agency_followups = 'off') stops every follow-up for
//     its jobs, the staff button included. Data, never code naming a client.
//   · Rule 2: the email carries the service address, the record number (only a value that reads as
//     one, clientSafeRecordNumber) and the agency's name; it is scrubbed with the project's own
//     secret values all the same. Nothing here reaches a model.
//   · Rule 6: the list is read for one org (reqOrgFilter); a send is for a project the route's scope
//     guard already admitted.
// ---------------------------------------------------------------------------
import type { AppDb } from "./db";
import type { ProjectRecord, ReviewFollowupItem, SubmittalTrackType } from "../../shared/src/types";
import { redactSecretValues } from "../../shared/src/portalSafety";
import { agencyStatedReviewTime, agencyTurnaround } from "./agencyEstimate";
import { authorityForTrack, filingEmailRecordProblems, filingMessageId, filingRefTag, readFilingEmail, type FilingAuthority, type FilingEmailRecord } from "./filingEmail";
import { clientSafeRecordNumber } from "./clientFilingUpdate";
import { projectSecretValues } from "./projectSecrets";
import { sendEmail, smtpConfigured } from "./clientNotifier";
import { addCommunication } from "./crm";
import { addAuditLog } from "./audit";
import { mapProject } from "./repository";
import { getSubmittalTracks, TRACK_LABELS } from "./submittalTracks";
import { BRAND } from "./brand";
import { id as newId } from "./ids";
import { logger } from "./logger";

const str = (v: unknown): string => (v == null ? "" : String(v).trim());
const DAY = 86_400_000;
type Row = Record<string, unknown>;

// ── SETTINGS ─────────────────────────────────────────────────────────────────────────────────────

const numberSetting = (name: string, fallback: number, min: number): number => {
  const raw = str(process.env[name]);
  if (raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? n : fallback;
};
/** Days past the expected time before the first follow-up (REVIEW_FOLLOWUP_GRACE_DAYS, default 3). */
export const followupGraceDays = (): number => numberSetting("REVIEW_FOLLOWUP_GRACE_DAYS", 3, 0);
/** Days between follow-ups of one filing (REVIEW_FOLLOWUP_INTERVAL_DAYS, default 7, at least 1). */
export const followupIntervalDays = (): number => numberSetting("REVIEW_FOLLOWUP_INTERVAL_DAYS", 7, 1);
/** Follow-ups per filing before a person takes over (REVIEW_FOLLOWUP_MAX, default 3, at least 1). */
export const followupMaxPerFiling = (): number => Math.floor(numberSetting("REVIEW_FOLLOWUP_MAX", 3, 1));
/** Automatic sending: REVIEW_FOLLOWUP_ALLOW_SEND=1 exactly, its own switch. Off, staff send from the list. */
export const followupAutoSendOn = (env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): boolean =>
  str(env.REVIEW_FOLLOWUP_ALLOW_SEND) === "1";

/** The tracks a follow-up is for: filed and waiting on the agency. */
const IN_REVIEW = new Set(["submitted", "in_review"]);

// ── THE EXPECTED TIME ────────────────────────────────────────────────────────────────────────────

const REVIEW_SPAN = /\b(\d{1,3})(?:\s*(?:-|–|to)\s*(\d{1,3}))?\s+(business\s+|working\s+|calendar\s+)?(days?|weeks?|months?)\b/i;
/**
 * A stated review time in calendar days: "10 business days" is 14, "2-3 weeks" is 21 (the longer end
 * of a range: an agency is late only past what it said), "30 days" is 30. Null when it states no span.
 */
export function statedReviewDays(textValue: string): number | null {
  const m = REVIEW_SPAN.exec(str(textValue));
  if (!m) return null;
  const n = Math.max(Number(m[1]), Number(m[2] ?? 0));
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = m[4].toLowerCase();
  if (unit.startsWith("week")) return n * 7;
  if (unit.startsWith("month")) return n * 30;
  return m[3] && /business|working/i.test(m[3]) ? Math.ceil((n * 7) / 5) : n;
}

/**
 * HOW LONG THIS AGENCY SHOULD TAKE, for a follow-up: the longer of (a) its own first-review time as
 * a client may be quoted it — 9 in 10 of its records within it, five records or more — and (b) the
 * agency's own stated time from an official page or a person-verified lookup. Null when neither is
 * on record. Never the prior.
 */
export function expectedReviewTime(db: AppDb, input: { nem: boolean; state: string; agency: string; utility: string }): ReviewFollowupItem["expected"] {
  let own: number | null = null;
  try {
    const t = agencyTurnaround(db, input);
    if (t.clientMayQuote && t.clientFirstReview) own = Math.max(1, Math.ceil(t.clientFirstReview.nineInTenDays));
  } catch { /* no estimate */ }
  let stated: number | null = null;
  let statedText = "";
  try {
    // VERIFIED ONLY (owner 2026-12-05: "let's ensure their review times are verified"). A permit
    // office's stated time already needs a person's verify or an OFFICIAL tier (government page, quote
    // confirmed in the bytes Keelix read). A utility lookup stamps no such tier: its "official" answer
    // is only a government host with the model's quote, never confirmed in the page. So for a utility
    // only a person-verified lookup counts here. Seeded / model-only times never start an email.
    const s = agencyStatedReviewTime(db, input);
    if (s && (s.basis === "verified" || !input.nem)) { stated = statedReviewDays(s.text); statedText = s.text; }
  } catch { /* none */ }
  if (own == null && stated == null) return null;
  if (own != null && stated != null) {
    return { days: Math.max(own, stated), basis: "both", label: `published "${statedText}"; 9 in 10 of our filings there within ${own} days` };
  }
  if (stated != null) return { days: stated, basis: "agency_stated", label: `published "${statedText}"` };
  return { days: own!, basis: "own", label: `9 in 10 of our filings there within ${own} days` };
}

// ── THE STATUS CONTACT (a person's act) ──────────────────────────────────────────────────────────

export interface FollowupContact extends FilingEmailRecord {}

export function readFollowupContact(db: AppDb, authority: Pick<FilingAuthority, "kind" | "profileKey">): FollowupContact | null {
  try {
    const r = db.get<Row>("SELECT * FROM agency_followup_contacts WHERE authority_kind = ? AND profile_key = ?", [authority.kind, authority.profileKey]);
    if (!r) return null;
    return { address: str(r.address), sourceUrl: str(r.source_url), quote: str(r.quote), verifiedBy: str(r.verified_by), verifiedAt: str(r.verified_at) };
  } catch {
    return null;
  }
}

/** Why a status address is not usable — the filing address's own tests, reworded. Empty = usable. */
export function followupContactProblems(record: FollowupContact | null): string[] {
  if (!record) return ["no person has verified where this agency answers status questions"];
  return filingEmailRecordProblems(record).map((p) => p.replace("takes applications at this address", "answers status questions at this address"));
}

/** A NAMED PERSON records (and so verifies) where the agency answers status questions. The only writer. */
export function setFollowupContact(
  db: AppDb,
  authority: FilingAuthority,
  input: { address: string; sourceUrl: string; quote: string },
  verifiedBy: string,
  now = new Date(),
): { saved: boolean; reason: string; record: FollowupContact | null; problems: string[] } {
  const who = str(verifiedBy).slice(0, 120);
  if (!who) return { saved: false, reason: "a status address is verified by a named person", record: null, problems: [] };
  const record: FollowupContact = {
    address: str(input.address).toLowerCase().slice(0, 254),
    sourceUrl: str(input.sourceUrl).slice(0, 600),
    quote: str(input.quote).slice(0, 600),
    verifiedBy: who,
    verifiedAt: now.toISOString(),
  };
  const problems = followupContactProblems(record);
  if (problems.length) return { saved: false, reason: problems.join("; "), record: readFollowupContact(db, authority), problems };
  db.run(
    `INSERT INTO agency_followup_contacts (authority_kind, profile_key, authority_name, address, source_url, quote, verified_by, verified_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (authority_kind, profile_key) DO UPDATE SET authority_name = excluded.authority_name, address = excluded.address,
       source_url = excluded.source_url, quote = excluded.quote, verified_by = excluded.verified_by, verified_at = excluded.verified_at`,
    [authority.kind, authority.profileKey, authority.name, record.address, record.sourceUrl, record.quote, record.verifiedBy, record.verifiedAt],
  );
  return { saved: true, reason: "verified", record, problems: [] };
}

export function clearFollowupContact(db: AppDb, authority: Pick<FilingAuthority, "kind" | "profileKey">): boolean {
  if (!readFollowupContact(db, authority)) return false;
  db.run("DELETE FROM agency_followup_contacts WHERE authority_kind = ? AND profile_key = ?", [authority.kind, authority.profileKey]);
  return true;
}

// ── THE LIST ─────────────────────────────────────────────────────────────────────────────────────

/** The client's switch: 'off' (or no/false/0) = never follow up for its jobs. A job with no client follows up. */
export function clientFollowupsOff(db: AppDb, clientId: string | null | undefined): boolean {
  const id = str(clientId);
  if (!id) return false;
  const row = db.get<{ agency_followups?: string }>("SELECT agency_followups FROM clients WHERE id = ?", [id]);
  return /^(0|false|off|no)$/i.test(str(row?.agency_followups));
}

const serviceAddress = (p: ProjectRecord): string => {
  const base = str(p.projectAddress);
  const parts = [base];
  if (p.city && !base.toLowerCase().includes(str(p.city).toLowerCase())) parts.push(str(p.city));
  if (p.state && !new RegExp(`\\b${str(p.state)}\\b`, "i").test(base)) parts.push(str(p.state));
  return parts.filter(Boolean).join(", ");
};
const jobLabel = (p: ProjectRecord): string => [str(p.homeownerName), str(p.projectAddress) || str(p.city)].filter(Boolean).join(", ") || p.id;

type TrackView = { type: SubmittalTrackType; status: string; submittedAt: string | null; applicationNumber?: string; permitNumber?: string; confirmationNumber?: string };
export type ReadTracks = (project: ProjectRecord) => TrackView[];

/** Open jobs with a filing on record (the only ones that can be in review), for one org or all. */
function jobsWithFilings(db: AppDb, orgId: string | null, projectId?: string): Array<{ project: ProjectRecord; clientName: string }> {
  const where = [
    "COALESCE(p.archived_at, '') = ''",
    "EXISTS (SELECT 1 FROM submissions s WHERE s.project_id = p.id AND s.submitted_at IS NOT NULL)",
  ];
  const args: unknown[] = [];
  if (orgId) { where.push("p.org_id = ?"); args.push(orgId); }
  if (projectId) { where.push("p.id = ?"); args.push(projectId); }
  const rows = db.query<Row>(
    `SELECT p.*, COALESCE(c.company_name, '') AS followup_client_name FROM projects p LEFT JOIN clients c ON c.id = p.client_id
      WHERE ${where.join(" AND ")} ORDER BY p.created_at ASC, p.id ASC LIMIT 1000`,
    args as never,
  );
  return rows.map((r) => ({ project: mapProject(r as never), clientName: str(r.followup_client_name) }));
}

/**
 * WHEN THE REVIEW CLOCK STARTED: the filing, or — after a correction round on this track — the close
 * of that round (the resubmittal). Null while a correction round is open (the ball is ours, not the
 * agency's).
 */
function clockStartFor(db: AppDb, projectId: string, track: string, submittedAt: string): string | null {
  const rows = db.query<Row>(
    "SELECT created_at, closed_at FROM corrections WHERE project_id = ? AND (track = ? OR COALESCE(track, '') = '') AND created_at >= ?",
    [projectId, track, submittedAt],
  );
  let start = submittedAt;
  for (const r of rows) {
    const closed = str(r.closed_at);
    if (!closed) return null;
    if (closed > start) start = closed;
  }
  return start;
}

function sendsFor(db: AppDb, projectId: string, track: string, clockStart: string): ReviewFollowupItem["sends"] {
  return db.query<Row>(
    "SELECT * FROM review_followup_sends WHERE project_id = ? AND track = ? AND clock_start = ? ORDER BY sequence ASC",
    [projectId, track, clockStart],
  ).map((r) => ({
    id: str(r.id), sequence: Number(r.sequence), status: str(r.status), recipient: str(r.recipient), sentBy: str(r.sent_by),
    createdAt: str(r.created_at), sentAt: r.sent_at ? str(r.sent_at) : null, detail: str(r.detail),
  }));
}

/** Agency notices the email tracker placed on this job (email_project_matches), newest first:
 *  when the agency wrote (the email's own date, else when it was placed), its bucket and subject. */
function agencyEmailsSince(db: AppDb, projectId: string, sinceIso: string): Array<{ at: string; bucket: string; subject: string }> {
  try {
    return db.query<Row>(
      `SELECT COALESCE(NULLIF(occurred_at, ''), created_at) AS at, email_bucket, subject FROM email_project_matches
        WHERE project_id = ? AND COALESCE(NULLIF(occurred_at, ''), created_at) > ? ORDER BY at DESC LIMIT 20`,
      [projectId, sinceIso],
    ).map((r) => ({ at: str(r.at), bucket: str(r.email_bucket), subject: str(r.subject) }));
  } catch {
    return [];
  }
}
/** An approval notice the tracker read but could not confirm ("Reported, unconfirmed"). */
const APPROVAL_BUCKETS = new Set(["permit_approval", "nem_approval"]);
/** The blocker a HOLD carries; a person's Send lifts it (they read the email first). */
export const AGENCY_WROTE_PREFIX = "The agency wrote";

function itemFor(
  db: AppDb, project: ProjectRecord, clientName: string, view: TrackView, now: Date,
  opts: { autoSend: boolean; smtp: boolean; personSend?: boolean },
): ReviewFollowupItem | null {
  if (!IN_REVIEW.has(view.status) || !view.submittedAt) return null;
  const submittedAt = str(view.submittedAt);
  if (!Number.isFinite(Date.parse(submittedAt))) return null;
  const clockStart = clockStartFor(db, project.id, view.type, submittedAt);
  if (!clockStart) return null;
  const authority = authorityForTrack(project, view.type);
  const nem = view.type === "nem";
  const expected = authority
    ? expectedReviewTime(db, { nem, state: authority.state, agency: nem ? "" : authority.name, utility: str(project.utility) })
    : null;
  const secrets = projectSecretValues(project);
  const recordNumber = [view.applicationNumber, view.permitNumber, view.confirmationNumber]
    .map((v) => clientSafeRecordNumber(v, secrets)).find(Boolean) ?? "";
  const graceDays = followupGraceDays();
  const max = followupMaxPerFiling();
  const sends = sendsFor(db, project.id, view.type, clockStart);
  const startMs = Date.parse(clockStart);
  const daysInReview = Math.max(0, Math.floor((now.getTime() - startMs) / DAY));

  let dueAt: string | null = null;
  let state: ReviewFollowupItem["state"] = "not_followed";
  if (expected) {
    if (sends.length >= max) state = "max_reached";
    else {
      const last = sends[sends.length - 1];
      const dueMs = last
        ? Date.parse(last.createdAt) + followupIntervalDays() * DAY
        : startMs + (expected.days + graceDays) * DAY;
      dueAt = new Date(dueMs).toISOString();
      state = now.getTime() >= dueMs ? "due" : "waiting";
    }
  }

  // THE AGENCY ANSWERED (owner Q 2026-12-05, "what if they respond"): an email from the agency placed
  // on this job since our last follow-up — or, before the first, an approval notice the tracker could
  // not confirm — HOLDS the next follow-up for a person to read. Their reply may say approved, give a
  // date, or ask for something; a reminder on top of it would read as not listening. Only a stop.
  const lastSend = sends[sends.length - 1];
  const wrote = lastSend
    ? agencyEmailsSince(db, project.id, lastSend.createdAt)
    : agencyEmailsSince(db, project.id, clockStart).filter((e) => APPROVAL_BUCKETS.has(e.bucket));
  const agencyWrote = wrote.length ? { at: wrote[0].at, subject: wrote[0].subject.slice(0, 160), approval: wrote.some((e) => APPROVAL_BUCKETS.has(e.bucket)) } : null;

  const contactRecord = authority ? readFollowupContact(db, authority) : null;
  const contactUsable = Boolean(contactRecord) && followupContactProblems(contactRecord).length === 0;
  let suggestedContact: ReviewFollowupItem["suggestedContact"] = null;
  if (authority && !contactUsable) {
    const filing = readFilingEmail(db, authority).record;
    if (filing && filingEmailRecordProblems(filing).length === 0) {
      suggestedContact = { address: filing.address, sourceUrl: filing.sourceUrl, quote: filing.quote, from: "filing_email" };
    }
  }

  const blockers: string[] = [];
  if (!authority) blockers.push(nem ? "The job names no utility." : "The job names no permit office for this track.");
  if (!expected) {
    // THE SAMPLE IS COLLECTED ON ITS OWN: every filing of ours that the agency finishes is timed
    // (timelineSamples) and past filings are read from the imported mailbox; at five the agency's own
    // figure takes over. Say how far along it is.
    let have = 0;
    try {
      if (authority) have = agencyTurnaround(db, { nem, state: authority.state, agency: nem ? "" : authority.name, utility: str(project.utility) }).clientFirstReview?.count ?? 0;
    } catch { /* 0 */ }
    blockers.push(`No verified review time for this agency yet: it publishes none that is official or checked by a person, and Keelix has timed ${have} of the 5 filings there it needs (collected automatically as filings finish).`);
  }
  if (clientFollowupsOff(db, project.clientId)) blockers.push(`Follow-ups are switched off for ${clientName || "this client"} (Clients, Agency follow-up emails).`);
  if (authority && !contactUsable) blockers.push(contactRecord ? `The status address on file is not usable: ${followupContactProblems(contactRecord).join("; ")}.` : "No person has verified where this agency answers status questions.");
  if (agencyWrote && !opts.personSend) {
    blockers.push(`${AGENCY_WROTE_PREFIX} about this job on ${agencyWrote.at.slice(0, 10)}${lastSend ? " since our last follow-up" : ""}${agencyWrote.approval ? " (it reads as an approval, not yet confirmed)" : ""}: a person reads it before another follow-up goes.`);
  }
  if (!opts.smtp) blockers.push("The outgoing mail server is not set up (SMTP_HOST / SMTP_FROM).");
  if (!opts.autoSend) blockers.push("Automatic sending is off (REVIEW_FOLLOWUP_ALLOW_SEND): staff send from this list.");

  return {
    projectId: project.id,
    jobLabel: jobLabel(project),
    clientId: str(project.clientId),
    clientName,
    track: view.type,
    trackLabel: TRACK_LABELS[view.type] || view.type,
    authority: authority ? { kind: authority.kind, name: authority.name, state: authority.state, profileKey: authority.profileKey } : null,
    recordNumber,
    clockStart,
    daysInReview,
    expected,
    graceDays,
    dueAt,
    state,
    blockers,
    contact: contactUsable && contactRecord ? { address: contactRecord.address, verifiedBy: contactRecord.verifiedBy, verifiedAt: contactRecord.verifiedAt, sourceUrl: contactRecord.sourceUrl } : null,
    suggestedContact,
    sends,
    agencyWrote,
  };
}

const defaultReadTracks = (db: AppDb): ReadTracks => (project) => getSubmittalTracks(db, project) as unknown as TrackView[];

/**
 * EVERY FILING IN REVIEW for one org (null = every org), with where its follow-up stands. A read:
 * it writes nothing. Due first, then the longest in review.
 */
export function reviewFollowupQueue(
  db: AppDb, orgId: string | null,
  opts: { now?: Date; readTracks?: ReadTracks; projectId?: string; smtp?: boolean; autoSend?: boolean; personSend?: boolean } = {},
): ReviewFollowupItem[] {
  const now = opts.now ?? new Date();
  const readTracks = opts.readTracks ?? defaultReadTracks(db);
  const flags = { autoSend: opts.autoSend ?? followupAutoSendOn(), smtp: opts.smtp ?? smtpConfigured(), personSend: Boolean(opts.personSend) };
  const out: ReviewFollowupItem[] = [];
  for (const { project, clientName } of jobsWithFilings(db, orgId, opts.projectId)) {
    let views: TrackView[];
    try { views = readTracks(project); } catch { continue; }
    for (const v of views) {
      try {
        const item = itemFor(db, project, clientName, v, now, flags);
        if (item) out.push(item);
      } catch (err) {
        logger.warn("review-followups", `could not read ${project.id}/${v.type}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  const rank = { due: 0, waiting: 1, max_reached: 2, not_followed: 3 } as const;
  return out.sort((a, b) => rank[a.state] - rank[b.state] || b.daysInReview - a.daysInReview);
}

// ── THE EMAIL (deterministic: no model) ──────────────────────────────────────────────────────────

const longDate = (iso: string): string => {
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }) : iso.slice(0, 10);
};

export function composeFollowupEmail(input: {
  project: ProjectRecord; item: ReviewFollowupItem; sequence: number; refTag: string; signer: string;
}): { subject: string; body: string } {
  const { project, item } = input;
  const what = (item.trackLabel || "application").replace(/\s*application$/i, "");
  const where = serviceAddress(project) || "the address on the application";
  const record = item.recordNumber ? ` (record ${item.recordNumber})` : "";
  const usual = !item.expected ? ""
    : item.expected.basis === "own"
      ? `, longer than the review time we usually see from your office (about ${item.expected.days} days)`
      : `, past your published review time (${item.expected.label.replace(/^published\s+/, "").replace(/;.*$/, "")})`;
  const subject = `Status check: ${what} application${item.recordNumber ? ` ${item.recordNumber}` : ""} for ${where} [Ref ${input.refTag}]`;
  const body = [
    `Hello ${str(item.authority?.name) || "permit desk"} team,`,
    "",
    `We submitted the ${what.toLowerCase()} application for the solar installation at ${where}${record} on ${longDate(item.clockStart)}. `
      + `It has been in review for ${item.daysInReview} days${usual}, so we wanted to check on its status.`,
    "",
    input.sequence > 1
      ? "This is a follow-up to our earlier note. Could you let us know where the application stands, and whether you need anything from us?"
      : "Could you let us know where the application stands, and whether you need anything from us?",
    "",
    "Thank you,",
    input.signer,
    "",
    `Reference: ${input.refTag}`,
  ].join("\n");
  const secrets = projectSecretValues(project);
  return { subject: redactSecretValues(subject, secrets), body: redactSecretValues(body, secrets) };
}

// ── THE SEND ─────────────────────────────────────────────────────────────────────────────────────

export type FollowupSender = (to: string, subject: string, body: string, opts: { messageId: string }) => Promise<void>;

export interface FollowupSendResult {
  sent: boolean;
  status: "sent" | "failed" | "refused";
  reason: string;
  sendId?: string;
}

/**
 * SEND THE NEXT FOLLOW-UP FOR ONE FILING, if — read fresh, here — it is due and nothing blocks it.
 * `by`: "automatic" (the scheduler: needs REVIEW_FOLLOWUP_ALLOW_SEND=1) or a named person (the staff
 * button: every other rule still holds). Never throws.
 */
export async function sendReviewFollowup(
  db: AppDb, projectId: string, track: SubmittalTrackType,
  opts: { by: { kind: "automatic" } | { kind: "person"; name: string }; now?: Date; send?: FollowupSender; readTracks?: ReadTracks },
): Promise<FollowupSendResult> {
  const now = opts.now ?? new Date();
  const person = opts.by.kind === "person";
  try {
    const smtp = Boolean(opts.send) || smtpConfigured();
    // A person's click lifts two blockers only: automatic sending off, and the hold on an agency reply
    // (they read it). The client switch, the verified address, "due" and the cap all still hold.
    const [item] = reviewFollowupQueue(db, null, { now, projectId, readTracks: opts.readTracks, smtp, autoSend: person || followupAutoSendOn(), personSend: person })
      .filter((i) => i.track === track);
    if (!item) return { sent: false, status: "refused", reason: "This track is not in review with a filing on record." };
    if (item.state !== "due") {
      return { sent: false, status: "refused", reason: item.state === "waiting" ? `Not due until ${item.dueAt?.slice(0, 10)}.`
        : item.state === "max_reached" ? `${item.sends.length} follow-ups already went for this filing: call the agency.`
        : item.blockers[0] || "No follow-up is due." };
    }
    if (item.blockers.length || !item.contact || !item.authority) return { sent: false, status: "refused", reason: item.blockers.join(" ") || "No verified status address." };

    const project = mapProject(db.get<Row>("SELECT * FROM projects WHERE id = ?", [projectId]) as never);
    const sequence = item.sends.length + 1;
    const refTag = filingRefTag(project.id, track);
    const sendId = newId();
    const messageId = filingMessageId(project.id, sendId);
    const company = str(db.get<Row>("SELECT company_name FROM clients WHERE id = ?", [str(project.clientId)])?.company_name);
    const signer = company ? `${BRAND} Filings, on behalf of ${company}` : `${BRAND} Filings`;
    const mail = composeFollowupEmail({ project, item, sequence, refTag, signer });
    const sentBy = opts.by.kind === "person" ? opts.by.name : `${BRAND} (automatic)`;

    // THE CLAIM, before the mail server is touched: a second claim of this follow-up fails here.
    try {
      db.run(
        `INSERT INTO review_followup_sends (id, project_id, track, clock_start, sequence, authority_kind, authority_name, recipient, subject, body,
           ref_tag, message_id, status, sent_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sending', ?, ?)`,
        [sendId, project.id, track, item.clockStart, sequence, item.authority.kind, item.authority.name, item.contact.address,
          mail.subject, mail.body, refTag, messageId.toLowerCase(), sentBy, now.toISOString()],
      );
    } catch {
      return { sent: false, status: "refused", reason: "This follow-up was already sent (or is being sent)." };
    }

    let status: "sent" | "failed" = "sent";
    let detail = "";
    try {
      if (opts.send) await opts.send(item.contact.address, mail.subject, mail.body, { messageId });
      else await sendEmail(item.contact.address, mail.subject, mail.body, [], { messageId });
    } catch (err) {
      status = "failed";
      detail = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    }
    db.run("UPDATE review_followup_sends SET status = ?, detail = ?, sent_at = ? WHERE id = ?", [status, detail, status === "sent" ? now.toISOString() : null, sendId]);
    try {
      const orgId = str(db.get<Row>("SELECT org_id FROM projects WHERE id = ?", [project.id])?.org_id);
      addCommunication(db, {
        projectId: project.id, direction: "outbound", channel: "email", subject: mail.subject, body: mail.body,
        loggedBy: sentBy, ...(orgId ? { orgId } : {}), deliveryStatus: status, deliveryDetail: detail, recipient: item.contact.address,
      });
    } catch { /* the send row is the record */ }
    addAuditLog(db, project.id, person ? "human" : "system", sentBy, "review_followup.sent", {
      track, sequence, status, authority: item.authority.name, daysInReview: item.daysInReview, expectedDays: item.expected?.days ?? null, sendId,
    });
    return status === "sent"
      ? { sent: true, status, reason: `Follow-up ${sequence} sent to ${item.authority.name}.`, sendId }
      : { sent: false, status, reason: `The mail server refused it: ${detail}`, sendId };
  } catch (err) {
    logger.warn("review-followups", `follow-up for ${projectId}/${track} failed: ${err instanceof Error ? err.message : String(err)}`);
    return { sent: false, status: "refused", reason: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * THE AUTOMATIC SWEEP (monitor scheduler): every due follow-up nothing blocks, at most `limit` per
 * run. Does nothing unless REVIEW_FOLLOWUP_ALLOW_SEND=1 and the mail server is set up. Never throws.
 */
export async function runReviewFollowups(
  db: AppDb, opts: { now?: Date; send?: FollowupSender; readTracks?: ReadTracks; limit?: number } = {},
): Promise<{ sent: number; failed: number; due: number }> {
  const result = { sent: 0, failed: 0, due: 0 };
  try {
    if (!followupAutoSendOn()) return result;
    if (!opts.send && !smtpConfigured()) return result;
    const now = opts.now ?? new Date();
    const due = reviewFollowupQueue(db, null, { now, readTracks: opts.readTracks, smtp: true, autoSend: true })
      .filter((i) => i.state === "due" && i.blockers.length === 0);
    result.due = due.length;
    for (const item of due.slice(0, opts.limit ?? 10)) {
      const r = await sendReviewFollowup(db, item.projectId, item.track, { by: { kind: "automatic" }, now, send: opts.send, readTracks: opts.readTracks });
      if (r.status === "sent") result.sent++;
      else if (r.status === "failed") result.failed++;
    }
  } catch (err) {
    logger.warn("review-followups", `sweep failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  return result;
}
