import type { AppDb } from "./db";
import type { PermitCheckOutcome, PermitCheckSource, ReadingFreshness } from "../../shared/src/types";
import { logger } from "./logger";
import { normalizeUtilityName, resolvedUtilityFilingKey } from "./utilityKey";

export interface PermitStatusClassification {
  outcome: PermitCheckOutcome;
  statusLabel: string;
  confidence: number;
  reviewedByAhj: boolean;
  readyForIssue: boolean;
  issueFeeDue: boolean;
  message: string;
}

/**
 * WHICH TRACK A TRACKING TARGET IS ON — "nem" (the utility's interconnection queue) or "permit"
 * (the jurisdiction's). ONE predicate, defined here beside the classifier that needs it and
 * re-exported by clientPortal.ts for the wording layer: a second copy that tested only
 * target_type would disagree with the row's own name on a legacy target whose target_type is
 * blank and whose permit_type is 'nem'. An unknown track is a PERMIT — never guessed into the
 * utility's queue.
 */
export type TrackKind = "nem" | "permit";

export function trackKind(targetType: string, permitType: string): TrackKind {
  const type = String(targetType || "").trim().toLowerCase();
  const permit = String(permitType || "").trim().toLowerCase();
  return type === "nem" || permit === "nem" ? "nem" : "permit";
}

/**
 * IS THIS NEM TARGET APPROVED? The one outcome that means the utility approved the
 * interconnection — the same answer for the lane summary, the process map, the timeline, the
 * tracks panel, the handoff and the client update. Before this there were five copies and they
 * disagreed: two counted reviewed_by_ahj / ready_for_issue / issued on a NEM target as approved
 * and did NOT count nem_approved (a real "PTO granted" was not an approval while a plain
 * "Approved" was); the tracks panel and handoff counted only nem_approved. The classifier now
 * reads a NEM target's "Approved" as nem_approved (operator ruling 2026-09-26), so the outcome
 * that finishes the track is the outcome the classifier writes, and there is nothing to
 * approximate with the permit family any more.
 */
export const NEM_APPROVAL_OUTCOME: PermitCheckOutcome = "nem_approved";

export function isNemApprovalOutcome(outcome: string | null | undefined): boolean {
  return String(outcome || "").trim() === NEM_APPROVAL_OUTCOME;
}

// ---------------------------------------------------------------------------
// PROVENANCE: WHICH READINGS MAY FINISH A TRACK (decisions-0926-final, the fourth and last D2 round).
//
// Three skeptics found the same defect in three shapes: the rule "a NEM-kind reading of 'Approved'
// is nem_approved" was applied regardless of WHERE THE TEXT CAME FROM. An AHJ's plan-review email
// that merely mentioned the utility was bucketed nem by the mbox classifier and finished the NEM
// track; a no-target reading with no declared track opened both guards of the project-status
// writer and wrote nem_approved / issued / ready_for_issue from nothing; a NEM target polled
// "Permit Issued" drafted the client "the city has issued the permit".
//
// The answer is ONE predicate, asked at the writer AND at the client notifier, and it is about
// provenance, not words: a reading may write a track's finishing/positive status ONLY when it came
// from the portal (a poll, or an operator's re-check against a target) on a target that EXISTS, is
// ACTIVE, and whose kind IS the track that status belongs to. Everything else — an email of any
// bucket or workflow (heuristic or LLM classifier), a reading with no target, a track a request
// body declared — is recorded as `needs_human_review` with a human-review item naming the reading
// and why it was not trusted, and is never client-facing. The classifier's reliability becomes
// irrelevant: it can only ever route an email to a human.
// ---------------------------------------------------------------------------

/** The outcomes that write a track's status (project status / track finish / client update), and
 *  WHICH track each one belongs to. Everything else (waiting, correction_flagged,
 *  needs_human_review, no_change) is ungated news about a filing, not a finish. */
export function outcomeTrack(outcome: string | null | undefined): TrackKind | null {
  switch (String(outcome || "").trim()) {
    case NEM_APPROVAL_OUTCOME: return "nem";
    case "issued":
    case "ready_for_issue":
    case "reviewed_by_ahj": return "permit";
    default: return null;
  }
}

export type ReadingProvenance = { trusted: true } | { trusted: false; reason: string };

/** The sources that are US reading the portal — a sweep's poll (portal / public_url) or an
 *  operator's re-check against a target (manual). `email` is a third party's prose routed by a
 *  classifier; `mock` is no evidence at all. Neither may finish a track. */
const TRUSTED_READING_SOURCES: ReadonlySet<string> = new Set(["portal", "public_url", "manual"]);

/**
 * MAY THIS READING WRITE `track`'S STATUS? The one provenance predicate.
 *
 * `target` is the permit_check_targets row the reading was recorded against (null = no target),
 * `track` is the track the OUTCOME belongs to (outcomeTrack), never the reading's declared or
 * body-supplied track — a declared track is wording for the classifier, not authority.
 */
export function readingMayFinishTrack(
  source: string,
  target: { active?: unknown; target_type?: unknown; permit_type?: unknown } | null | undefined,
  track: TrackKind | null,
): ReadingProvenance {
  if (!track) return { trusted: false, reason: "the outcome names no track" };
  if (!TRUSTED_READING_SOURCES.has(String(source || "").trim())) {
    return { trusted: false, reason: `the reading came from ${String(source || "an unknown source")}, not from the portal or an operator's re-check against a target` };
  }
  if (!target) return { trusted: false, reason: "the reading is attached to no tracking target" };
  if (Number(target.active ?? 0) !== 1) return { trusted: false, reason: "the tracking target is inactive (a retired filing)" };
  const kind = trackKind(String(target.target_type || ""), String(target.permit_type || ""));
  if (kind !== track) {
    return { trusted: false, reason: `the outcome belongs to the ${track} track but the target is a ${kind} filing` };
  }
  return { trusted: true };
}

/** The ONE stored label for a reading recorded under provenance refusal: `needs_human_review` with
 *  this label. Fixed (not "Unverified: <label>") so the client page can word it (clientPortal
 *  PUBLIC_CHECK_LABELS) instead of passing an operator string through to a customer. */
export const UNCONFIRMED_READING_LABEL = "Reported, unconfirmed";

// "ADDL INFO NEEDED" IS A REVIEWER'S CORRECTION REQUEST. Oregon ePermitting (Accela) abbreviates
// it, and the record status reads "In Review/Addl Info Needed" — which matched waitingPattern's
// "in review" and was reported as "In review" at 0.72 while Coos Bay's building reviewer sat on
// 187-26-000309-STR asking for a 36 psf snow load, 2' o.c. attachments and UL listings. Lincoln
// City's 521-26-000356-STR went through the same status twice. The reviewer's comment itself lives
// in the AJAX-loaded Processing Status panel a plain fetch never sees, so the STATUS is the only
// signal we get — it has to be read as the correction it is.
const correctionPattern =
  /\b(correction|corrections|deficien(?:cy|cies)|rejected|returned|revision required|resubmit|resubmittal|required revisions|additional information|add(?:'?l|itional)\.?\s+info(?:rmation)?\.?\s+(?:needed|required|requested)|info(?:rmation)?\s+requested|incomplete|review comments|not approved|denied|failed review|revise and resubmit)\b/i;
const correctionPatternAll = new RegExp(correctionPattern.source, "gi");

// AN ACKNOWLEDGEMENT OF REQUESTED INFORMATION IS NOT A NEW REQUEST (#497). "We received the
// information requested. It is in review." read as a correction on "information requested" — a
// false "Correction requested" to the client. The requested-information phrase is excused only
// where it is the OBJECT of a received / thank-you-for verb ("we have received the additional
// information", "thank you for the information requested") or its subject is said to have been
// received ("the additional information requested has been received"). Only determiners may sit
// between the verb and the phrase, so "we received your plans and additional information is
// required" still asks. Information phrases only: "corrections received" is not touched. THE ONE
// ANSWER for the reading (statesCorrection) and the email ask test (knowledgeBase
// emailAsksForInformation).
const ACK_BEFORE_INFO =
  /\b(?:received|receipt\s+of|thank(?:s|\s+you)\s+for(?:\s+(?:sending|submitting|providing|uploading))?|(?:we|i)\s+(?:have\s+)?(?:got|accepted))\s+(?:(?:the|your|all|of|our|this|that|any)\s+){0,3}$/i;
const ACK_AFTER_INFO =
  /^\s*(?:(?:you|we)\s+)?(?:requested\s+)?(?:has|have|was|were|is|are)\s+(?:now\s+)?(?:been\s+)?(?:received|accepted)\b/i;
const INFO_WORD = /\binfo(?:rmation)?\b/i;

export function acknowledgesRequestedInformation(text: string, index: number, phrase: string): boolean {
  if (!INFO_WORD.test(phrase)) return false;
  const before = text.slice(0, index);
  const start = Math.max(before.lastIndexOf(". "), before.lastIndexOf("\n"), before.lastIndexOf("! "), before.lastIndexOf("? "), before.lastIndexOf("; "));
  const lead = before.slice(start + 1);
  const tail = text.slice(index + phrase.length, index + phrase.length + 80);
  return ACK_BEFORE_INFO.test(lead) || ACK_AFTER_INFO.test(tail);
}

/** Correction language, less any requested-information phrase the text only acknowledges. */
function statesCorrection(text: string): boolean {
  for (const m of text.matchAll(correctionPatternAll)) {
    if (!acknowledgesRequestedInformation(text, m.index ?? 0, m[0])) return true;
  }
  return false;
}

// A BARE STATED STATUS. Accela states "Record Status: Issued" or "Record Status: Finaled" with no
// other words, and issuedPattern wants a phrase ("permit issued", "status: issued") — the stated
// status is extracted WITHOUT its "Status:" label, so both read "Needs human review". Only the
// stated field is tested: a bare "issued" or "final" in page prose ("permits issued by the city",
// "final fees") says nothing about this record.
const statedIssuedPattern = /^(?:issued|finaled|permit finaled|closed\s*-\s*finaled?)$/i;

const readyForIssuePattern =
  /\b(ready for issue|ready to issue|ready for issuance|permit ready|ready for pickup|ready for pick up|approved pending payment|pay fees?|fees? due|issuance fees?|final fees?|ready to be issued)\b/i;

const issuedPattern =
  /\b(permit issued|issued permit|status:\s*(?:issued|finaled)|issued on|download permit|permit card|inspection card|permit has been issued)\b/i;

const nemApprovalPattern =
  /\b(pto granted|permission to operate|net metering approved|customer generation approved|(?:interconnection|nem)(?:\s+\w+){0,3}\s+approved|approved(?:\s+\w+){0,3}\s+(?:interconnection|nem)|authorization to (?:install|interconnect|operate))\b/i;

// "APPROVED WITH CONDITIONS" IS ITS OWN STATE (operator ruling 2026-09-26: "should the
// with-conditions case get its own label? Yes, for both."). An agency that approves subject to
// conditions has approved — the outcome is the track's approval — but the client is told about the
// conditions in the badge and the history line, instead of the reading being folded into
// "Reviewed by the jurisdiction". Checked AHEAD of reviewedPattern, which would otherwise take it
// on the word "approved".
const conditionalApprovalPattern =
  /\b(approved with conditions|conditional(?:ly)? approv(?:al|ed))\b/i;

const reviewedPattern =
  /\b(review complete|plan review complete|approved|reviewed by ahj|reviewed and approved|passed review|application approved)\b/i;

// NAMED REVIEW STAGES ARE STILL "THE AGENCY IS REVIEWING IT". Portals rarely print the
// tidy phrase "under review" — they print the name of the desk the file is sitting on.
// PowerClerk says "Engineering Review", AHJs say "Plan Review" / "Plans Examiner" /
// "Structural Review" / "Electrical Review". Measured 2026-09-22: of ten open "permit
// monitor status review" items — the single largest category of human interruption in the
// product — one was the perfectly legible "PP - Engineering Review as of 9/2/2026
// (APP-111651)", escalated to a person because this list did not contain the words.
// Every one of these means the same operational thing as "under review": nobody does
// anything, the next poll is the whole job.
const waitingPattern =
  /\b(under review|in review|review in progress|submitted|received|intake|pending review|processing|assigned to reviewer|awaiting review|queued|engineering review|plan(?:s)? review|plans? examiner|structural review|electrical review|technical review|application received|in progress|being reviewed|routed for review)\b/i;

// THE AGENCY IS WAITING ON US. Checked BEFORE waitingPattern, because these wordings contain
// the very words that pattern matches — Coos Bay's real status is "Intake Requirements Needed",
// which hit `intake` and was reported as "In review" at 0.72 while the permit sat stalled.
// Nobody chases a permit that says the city is reviewing it.
const actionNeededPattern =
  /\b(intake\s+requirements?\s+needed|requirements?\s+needed|additional\s+(?:information|documents?)\s+(?:required|needed)|pending\s+applicant|awaiting\s+applicant|resubmittal\s+required|application\s+incomplete|incomplete\b[^.;\n]{0,32}\brequired|on\s+hold)\b/i;

// A RECORD- OR PARCEL-LEVEL CONDITION stops a permit dead and has nothing to do with our
// documents. 5050 Placeholder carries one from 2019 — "Outstanding permit 187-M16-213 expired prior to
// final" — which sat in text we captured and stored, and which nothing ever read.
const conditionPattern =
  /\b(condition:\s*[a-z]|total\s+conditions:\s*[1-9]|parcel\s+notifications?|permit\s+outstanding|outstanding\s+permit|stop\s+work|lien\b)/i;

/**
 * The condition text as the portal printed it, so the operator sees the actual notice.
 *
 * THE SPECIFIC SENTENCE WINS. Accela prints a generic header ("Condition: PERMIT OUTSTANDING
 * Severity: Notice Total Conditions: 1 ...") ahead of the sentence that actually says what is
 * wrong ("Outstanding permit 187-M16-213 expired prior to final."). Taking the first match and
 * truncating produced a banner with no facts in it — the permit number, which is the one thing an
 * operator can act on, fell off the end.
 */
// The name OPENS with the portal's "nothing here" ("None", "None on file", "N/A", "No conditions"); the
// window may run on into the page's next words ("None Inspections Fees …"), so only the opening counts.
// "Nonconforming use" and "No construction in the easement" are real conditions.
const NO_CONDITION = /^(?:none|n\/a|not\s+applicable|no\s+conditions?)(?![A-Za-z0-9/])/i;

export function extractPortalCondition(text: string): string {
  const blob = String(text || "").replace(/\s+/g, " ");
  // NO LEADING WORD BOUNDARY: Accela renders this page with words glued together where markup was
  // stripped — the real record reads "PERMIT OUTSTANDINGOutstanding permit 187-M16-213", so \b
  // before "outstanding permit" never matches and the useless generic header wins instead.
  // "LIEN" IS A WORD, though: with no boundary, a page's "Client Services" read as the lien
  // "lient Services: …" and outranked the page's real condition. A lien is the whole word ("Lien",
  // "LIENS"), or glued after a lower-case word end ("…HoldLien recorded") — never inside a word.
  // (Case-sensitive on purpose: under the i flag, "(?<=[a-z])Lien" would match "Client" again.)
  const notice = /(outstanding permit[^.|]{0,140}|stop work order[^.|]{0,140})/i.exec(blob);
  const lien = /(?:(?<![A-Za-z])(?:[Ll]ien|LIEN)|(?<=[a-z])Lien)(?:s|S)?\b[^.|]{0,140}/.exec(blob);
  // The first one on the page, as the single pattern read it.
  const specific = notice && lien ? (lien.index < notice.index ? lien : notice) : notice ?? lien;
  if (specific) return specific[0].trim().slice(0, 180);
  // THE CONDITION'S NAME ENDS WHERE ACCELA'S NEXT FIELD BEGINS. The same glued markup puts the
  // severity straight after the name — "Condition: FloodplainSeverity: NoticeTotal Conditions: 1"
  // (and on production "Condition: Sewer RecoverySeverity: Notice...") — so reading to the next
  // "|" produced "FloodplainSeverity: NoticeTotal Conditions: 1 (Notice: 1)View Condition".
  // THE WINDOW FIRST, THEN THE CUT. The name is read up to 140 characters (or the next "|"), then
  // cut at the next field if one falls inside the window. A lookahead that had to find its marker
  // within 140 characters matched nothing on a written-out condition with no marker in reach, so
  // the page carried a condition and the reading showed none.
  // "Condition: None" / "N/A" / "none on file" is the portal saying there is NO condition — shown as
  // one, it read as a notice stopping the permit. Such a header is skipped, not the page: a later
  // "Condition: Floodplain" on the same page is still read.
  const headers = /condition:\s*([^|]{1,140})/gi;
  let header: RegExpExecArray | null;
  while ((header = headers.exec(blob))) {
    const name = header[1].split(/severity\s*:|total\s+conditions|view\s+condition/i)[0].trim();
    if (name && !NO_CONDITION.test(name)) return `Condition: ${name}`.slice(0, 180);
    headers.lastIndex = header.index + "condition:".length;
  }
  return "";
}

/** The record-level condition on this page, or "" — read from the WHOLE page (a condition lives
 *  outside the stated-status line), and only where the page carries condition wording. */
export function recordConditionOf(rawStatusText: string): string {
  return conditionPattern.test(rawStatusText) ? extractPortalCondition(rawStatusText) : "";
}



function clean(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

// A PORTAL THAT STATES THE STATUS OUTRIGHT HAS ALREADY ANSWERED THE QUESTION.
//
// The patterns below scan whatever text the fetcher scraped, which on a record page is the
// whole page — headings, help text and all. Accela prints an "Additional Information" section
// on every record, and correctionPattern matches that phrase, so a permit that had just been
// filed ("Record Status: App Submitted") classified as correction_flagged at 0.9: a false
// alarm to the client, a review item that then BLOCKS staging of the project's other tracks,
// and it would have happened on every Accela filing we ever made. Measured live on
// 187-26-000305-STR.
//
// So when the page states the status in a labelled field, classify on THAT and let the
// page-wide scan stay the fallback for portals that only render prose.
const STATUS_LINE = /\b(?:record|permit|application)\s+status\s*:?\s*([A-Za-z][A-Za-z /&-]{2,40}?)\s*(?:expiration|expires|date|record|permit|application|$)/i;

export function extractStatedStatus(rawStatusText: string): string {
  const m = clean(rawStatusText).match(STATUS_LINE);
  return m ? m[1].trim().replace(/\s+/g, " ") : "";
}

// THE PORTAL'S OWN DATE FOR THE STATUS IT SHOWS (#58). A correction raised off a polled page used
// to start its cure clock at ingestion — whenever the sweep happened to look — because only the
// email tracker supplied a notice date. Where the page prints the status's date in a LABELLED
// field ("Status Date: 09/28/2026", "Status Updated 2026-09-28", "Last Updated: Sep 28, 2026"),
// that date is the notice's. Deliberately narrow: only those labels, never an unlabelled date
// (a page carries filing, expiration and inspection dates too), and never a date after `now` or
// one that does not exist on the calendar. Nothing found: null, and the clock falls back to
// ingestion as before.
const STATUS_DATE_LINE = /\b(?:status\s+(?:date|updated|changed|as\s+of)|last\s+(?:updated|status\s+change)|date\s+of\s+status)\s*:?\s*([A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})/i;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export function extractStatusDate(rawStatusText: string, now: Date = new Date()): string | null {
  const m = clean(String(rawStatusText || "")).match(STATUS_DATE_LINE);
  if (!m) return null;
  const value = m[1];
  let y: number, mo: number, d: number;
  let parts: RegExpMatchArray | null;
  if ((parts = value.match(/^(\d{4})-(\d{2})-(\d{2})$/))) [y, mo, d] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  else if ((parts = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) [y, mo, d] = [Number(parts[3]), Number(parts[1]), Number(parts[2])];
  else if ((parts = value.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/))) {
    // A month NAME or its abbreviation ("Sep", "Sept", "September"), not any word.
    const name = parts[1].toLowerCase();
    const index = MONTHS.findIndex((month) => month.startsWith(name));
    if (index < 0) return null;
    [y, mo, d] = [Number(parts[3]), index + 1, Number(parts[2])];
  } else return null;
  const at = new Date(Date.UTC(y, mo - 1, d));
  // 02/30 rolls over to March in Date.UTC: a date the calendar does not have is no date.
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d) return null;
  if (at.getTime() > now.getTime()) return null;
  return at.toISOString().slice(0, 10);
}

// ACCELA'S RECORD-PAGE CHROME IS NOT THE RECORD (live 2026-09-28, a City of Corvallis building
// record reading "Record Status: Received"). On a record not yet issued, Accela prints the "Add to
// Existing Collection … Create a New Collection" widget where an issued record prints "Expiration
// Date", so STATUS_LINE finds no end to the value and the whole page is scanned — and two pieces
// of chrome on it then speak for the record:
//   - the record-detail heading pair "More Details" › "Additional Information" (the section that
//     holds Job Value) matched correctionPattern's "additional information": correction_flagged;
//   - the anonymous visitor's invitation "To schedule inspections, pay fees or upload documents,
//     please log in to your account." matched readyForIssuePattern's "pay fees": ready_for_issue,
//     a POSITIVE reading on a trusted poll, once the heading was gone.
// Both are removed from the text before any pattern runs; the patterns themselves are unchanged
// (a missed correction is worse than a false one — the previous attempt to "fix" this by rewriting
// the patterns lost real corrections). Deliberately narrow:
//   - the heading only when "Additional Information" DIRECTLY follows "More Details" (whitespace or
//     one > › » | - between, or glued), and never when it goes on to ask for something ("…
//     Additional Information Needed / Required / Requested" stays, and still reads as a correction);
//   - the invitation only as that whole sentence — "pay fees" anywhere else still counts.
// "More Details" itself is kept. The stated status is extracted from the page BEFORE this runs.
const ACCELA_DETAIL_HEADING =
  /More\s+Details\s*(?:[>›»|-]\s*)?Additional\s+Information(?!\s*(?:is\s+)?(?:needed|required|requested))/gi;
const ACCELA_VISITOR_INVITATION =
  /To\s+schedule\s+inspections,\s*pay\s+fees\s+or\s+upload\s+documents,\s*please\s+log\s*in\s+to\s+your\s+account\.?/gi;

export function withoutAccelaRecordChrome(text: string): string {
  return text.replace(ACCELA_DETAIL_HEADING, "More Details ").replace(ACCELA_VISITOR_INVITATION, " ").replace(/\s+/g, " ").trim();
}

// A LOGIN PAGE IS NOT A STATUS. A status check whose session has lapsed lands on the
// portal's sign-in screen, and that page's text scrapes like any other: the monitor recorded
// "PowerClerk Log In Username: Password: ..." as the status of three live interconnection
// applications and classified all three as needs_human_review, overwriting statuses that had
// been verified minutes earlier. The scrape succeeded; it just wasn't looking at the record.
// Portal-agnostic — every vendor's login page carries these same words.
export function isAuthWallText(rawStatusText: string): boolean {
  const t = String(rawStatusText || "").replace(/\s+/g, " ").trim().toLowerCase();
  if (!t || t.length > 1200) return false; // a real record page is longer and richer
  const saysLogin = /\b(log ?in|sign ?in|logon)\b/.test(t);
  const asksCredentials = /\busername\b|\bpassword\b|\bemail address\b.*\bpassword\b/.test(t);
  const offersRecovery = /forgot password|register a new account|reset your password|create an account/.test(t);
  // Two independent signals, so a record page that merely says "Log In" in a nav bar and
  // happens to be short is never mistaken for the wall itself.
  return [saysLogin, asksCredentials, offersRecovery].filter(Boolean).length >= 2;
}

// A RECORD CONDITION RIDES ON EVERY READING. It was appended only when the status said the
// agency was waiting on the applicant, so the same "Condition: Floodplain" notice was silent on
// a record reading "Addl Info Needed" (correction_flagged) or "In Review" (waiting) — and a
// floodplain condition stops a permit whatever its review status says. The classification
// (outcome / label / confidence) is unchanged; only the message carries it.
//
// `track` IS REQUIRED, never an optional trailing argument (which would default to some kind and
// be wrong half the time, silently). The same words mean different things on the two tracks: a
// utility's "Approved" IS the interconnection approval (nem_approved — client-facing, finishes
// the NEM track, feeds the handoff), where a jurisdiction's "Approved" is plan review done with
// the permit still to be issued (reviewed_by_ahj). Operator ruling 2026-09-26 on the utility
// "Approved" that showed grey as "Reviewed by the utility": "count as approved? Yes". Every
// caller has the target row in hand — pass trackKind(target_type, permit_type); a caller with no
// target passes "permit" and says why.
export function classifyPermitStatusText(rawStatusText: string, track: TrackKind, context: StatusReadingContext = NO_READING_CONTEXT): PermitStatusClassification {
  const result = classifyStatusOnly(rawStatusText, track, context);
  const condition = recordConditionOf(rawStatusText);
  return condition
    ? { ...result, message: `${result.message} The record also carries a condition: "${condition}".` }
    : result;
}

/** The NEM track's approval reading — one shape for the plain and the with-conditions case. */
function nemApproved(statusLabel: string, confidence: number, message: string): PermitStatusClassification {
  return {
    outcome: NEM_APPROVAL_OUTCOME,
    statusLabel,
    confidence,
    reviewedByAhj: true,
    readyForIssue: false,
    issueFeeDue: false,
    message,
  };
}

/** The fall-through reading's label: no rule matched the words at all. */
const UNMATCHED_STATUS_LABEL = "Needs human review";

// ---------------------------------------------------------------------------
// POWERCLERK STAGES (#170). PowerClerk — the interconnection platform PGE, PacifiCorp (Pacific
// Power / Rocky Mountain Power) and PSE all run — states each application's STAGE outright: a
// grid row reads "APP-**0001 PP - AHJ Inspection And Signatures Needed 10/02/2026", a record page
// "Status marked as PP - Application Submitted on 10/30/2026". The stage is the record's own
// answer, the same way Accela's "Record Status:" is (see STATUS_LINE), so it is read on its own
// and the rest of the page (the record page's tab strip prints "Application Received" and
// "Technical Review" on EVERY application) never speaks for it.
//
// "PP - AHJ Inspection And Signatures Needed" fell through to "Needs human review" while a live
// PacifiCorp filing sat in it: the utility waits on the jurisdiction's final inspection and the
// customer's signatures, a known stage that names what is owed.
//
// ONE MAPPING FOR THE PLATFORM, NEVER A TENANT'S STRING. The "<PROGRAM> - " prefix ("PP" at
// PacifiCorp) is the tenant's and is dropped; the stage is read for its MEANING (an inspection or
// signatures owed, the application suspended for changes, a review desk), so the same stage worded
// another way at another utility reads the same. The stage is first read by every rule above (a
// stage saying "Approved", "Submitted" or "Engineering Review" reads exactly as it always has);
// this vocabulary only answers a stage those rules have no words for, and a stage it does not know
// either stays "Needs human review".
//
// PowerClerk is a utility platform, so this is read only on the NEM track; a permit reading, or
// text with no PowerClerk shape, that happens to use the same words is classified as it always was.
// ---------------------------------------------------------------------------

/** The stage, from "Status marked as [<PROGRAM> - ]<stage>" on a record page. */
const POWERCLERK_MARKED_STAGE =
  /\b[Ss]tatus\s+[Mm]arked\s+[Aa]s\s+(?:[A-Z][A-Z0-9&]{0,5}\s+-\s+)?([A-Za-z][A-Za-z&/' -]{2,79}?)(?=\s+(?:on|as\s+of|at)\s+\d|\s*[\d(.;|,]|\s*$)/g;
/** The stage, from "<PROGRAM> - <stage>" (the program code in capitals, as PowerClerk prints it). */
const POWERCLERK_PROGRAM_STAGE =
  /(?<![A-Za-z0-9])[A-Z][A-Z0-9&]{0,5}\s+-\s+([A-Za-z][A-Za-z&/' -]{2,79}?)(?=\s+(?:on|as\s+of|at)\s+\d|\s*[\d(.;|,]|\s*$)/g;
/** PowerClerk's own record id ("APP-111651", masked "APP-**0001"). */
const POWERCLERK_RECORD_ID = /(?<![A-Za-z0-9])APP-[0-9*]{3,}(?![0-9*])/;

/**
 * The PowerClerk stage this text states, without the tenant's program prefix — or "" when the text
 * has no PowerClerk shape, or states more than one stage (a whole grid is not one application's
 * reading; the page-wide scan answers it as before).
 */
export function powerClerkStageOf(rawStatusText: string): string {
  const text = clean(String(rawStatusText || ""));
  if (!text) return "";
  const only = (pattern: RegExp): string => {
    const stages = new Map<string, string>();
    for (const m of text.matchAll(pattern)) {
      const stage = m[1].replace(/[\s-]+$/, "").replace(/\s+/g, " ").trim();
      if (stage) stages.set(stage.toLowerCase(), stage);
    }
    return stages.size === 1 ? Array.from(stages.values())[0] : "";
  };
  // "Status marked as …" IS the record's stage. It is asked first and alone: the same record page
  // lists its forms in the same "<PROGRAM> - <name>" shape ("PP - Cancellation Form"), and those
  // are things a person may begin, not where the application is.
  if (/\bstatus\s+marked\s+as\b/i.test(text)) return only(POWERCLERK_MARKED_STAGE);
  // A bare "<PROGRAM> - <stage>" (a grid row) is PowerClerk's only beside PowerClerk's own record id.
  if (!POWERCLERK_RECORD_ID.test(text) && !/\bpowerclerk\b/i.test(text)) return "";
  return only(POWERCLERK_PROGRAM_STAGE);
}

// ---------------------------------------------------------------------------
// WHAT A STAGE MEANS AT ONE UTILITY — DATA, NEVER CODE (owner, 2026-12-04). The platform vocabulary
// below reads a stage by its words, the strict default: "AHJ Inspection & Signatures Needed" names
// an inspection and signatures owed, so it reads "Waiting on inspection and signatures". At some
// utilities that same stage is ALREADY the interconnection approval: the owner, on a PacifiCorp
// record parked there, "this is NEM approved in PAC talk … we're good to build here" — the
// passed final inspection is uploaded later, then PTO (which Keelix does not do).
//
// So the meaning is a per-utility RECORD on the utility's filing row (utility_filing_lookups
// .stage_meanings_json, migration v102; utilityStageMeanings.ts), written only by a NAMED PERSON:
// the stage as the utility prints it, and that it means "approved, clear to build". This module
// takes the records in hand (it reads no database) and acts on one only when it is a person's
// (stageMeaningUsable) and names THIS stage exactly (stageKey: case, spacing, "&"/"and" and the
// tenant's program prefix aside). No record, a seeded or unnamed one, or another stage: the
// platform vocabulary answers as before. Only the NEM track, only a stage PowerClerk states.
// ---------------------------------------------------------------------------

/** The meanings a person may record for a stage. Only one today: the interconnection approval. */
export const UTILITY_STAGE_MEANINGS = ["approved"] as const;
export type UtilityStageMeaningKind = (typeof UTILITY_STAGE_MEANINGS)[number];

export interface UtilityStageMeaning {
  /** The stage as the utility prints it (its program prefix may be left on; stageKey drops it). */
  stage: string;
  meaning: UtilityStageMeaningKind;
  /** Who stands behind it. Only "person" acts; a record with no tier never does (fail closed). */
  tier?: "person" | "official" | "seeded";
  verifiedBy: string;
  verifiedAt: string;
  /** The person's own words on why ("approved in PAC terms; final inspection uploaded later"). */
  note?: string;
}

/** What the reader knows about the filing beyond the words: the utility's recorded stage meanings. */
export interface StatusReadingContext {
  /** The utility's name, for the message only. */
  utility?: string;
  utilityStages?: readonly UtilityStageMeaning[];
}
const NO_READING_CONTEXT: StatusReadingContext = Object.freeze({});

/** One spelling for comparing stages: no program prefix, "&" is "and", case and spacing ignored. */
export function stageKey(stage: string): string {
  return String(stage || "")
    .trim()
    .replace(/^[A-Z][A-Z0-9&]{0,5}\s+-\s+/, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A record that may change a reading: a person's, naming a stage, a known meaning, who and when. */
export function stageMeaningUsable(r: UtilityStageMeaning | null | undefined): r is UtilityStageMeaning {
  if (!r || typeof r !== "object") return false;
  return r.tier === "person"
    && stageKey(r.stage).length >= 3
    && (UTILITY_STAGE_MEANINGS as readonly string[]).includes(r.meaning)
    && Boolean(String(r.verifiedBy || "").trim())
    && Boolean(String(r.verifiedAt || "").trim());
}

/** Every record on the utility's filing row, parsed; [] for none or unreadable. Pure. */
export function parseStageMeanings(raw: unknown): UtilityStageMeaning[] {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return [];
  try {
    const list = JSON.parse(text);
    return Array.isArray(list) ? list.filter((r) => r && typeof r === "object") as UtilityStageMeaning[] : [];
  } catch {
    return [];
  }
}

/**
 * THE READING CONTEXT FOR ONE JOB: its utility's recorded stage meanings, keyed by the job's own
 * state + utility (the same key as every utility-filing record). A read. Fails closed to no context
 * (the platform vocabulary answers) on any error — a missing column or row never breaks a reading.
 */
export function statusReadingContextFor(db: AppDb, projectId: string): StatusReadingContext {
  try {
    const project = db.get<{ state?: string; utility?: string }>("SELECT state, utility FROM projects WHERE id = ?", [projectId]);
    const utility = String(project?.utility ?? "").trim();
    if (!project || !normalizeUtilityName(utility)) return NO_READING_CONTEXT;
    const row = db.get<{ stage_meanings_json?: string }>(
      "SELECT stage_meanings_json FROM utility_filing_lookups WHERE profile_key = ?",
      [resolvedUtilityFilingKey(db, String(project.state ?? ""), utility, "stage_meanings_json")],
    );
    const utilityStages = parseStageMeanings(row?.stage_meanings_json);
    return utilityStages.length ? { utility, utilityStages } : NO_READING_CONTEXT;
  } catch {
    return NO_READING_CONTEXT;
  }
}

/**
 * A STOP OR A CORRECTION IS NEVER AN APPROVAL (Helm's review of #588). A stage the platform reads
 * as the utility asking for changes ("Changes Needed From Customer"), or as a stop for a person
 * ("Application Withdrawn", "Application Cancelled", a failed inspection, an expiry), may not be
 * recorded as approval at any utility: one confirm would finish the track on a cancelled
 * application and tell the client it is clear to build. The writer refuses it and the reader
 * ignores such a record however it was written. A stage the platform does not know stays
 * recordable: that is what a utility's record is for.
 */
export function stageRefusesApproval(stage: string): boolean {
  const cleaned = String(stage || "").trim().replace(/^[A-Z][A-Z0-9&]{0,5}\s+-\s+/, "");
  if (!cleaned) return true;
  if (stopNoticeOf(cleaned, cleaned, { proseAlways: true })) return true;
  const platform = classifyPowerClerkStage(cleaned, "nem");
  if (platform.outcome === "correction_flagged") return true;
  return platform.outcome === "needs_human_review" && platform.statusLabel !== UNMATCHED_STATUS_LABEL;
}

/** The usable record for this stage at this utility, or null. */
export function recordedStageMeaning(stage: string, context: StatusReadingContext): UtilityStageMeaning | null {
  const key = stageKey(stage);
  if (!key || stageRefusesApproval(stage)) return null;
  return (context.utilityStages || []).find((r) => stageMeaningUsable(r) && stageKey(r.stage) === key) ?? null;
}

function readingFromRecordedMeaning(stage: string, record: UtilityStageMeaning, context: StatusReadingContext): PermitStatusClassification {
  const at = String(context.utility || "").trim() || "this utility";
  const when = String(record.verifiedAt || "").slice(0, 10);
  return nemApproved(
    POWERCLERK_STAGE_LABELS.approvedToBuild,
    0.9,
    `Utility stage "${stage}": at ${at} this stage means the interconnection application is approved and the installer is clear to build `
      + `(recorded by ${String(record.verifiedBy).trim()}${when ? ` on ${when}` : ""}). Your submission scope on this track is complete. `
      + "What follows at the utility: the passed final inspection goes on this record once the job passes, then permission to operate, which Keelix does not handle.",
  );
}

/** The stored labels the PowerClerk vocabulary writes. Matching keys for clientPortal's
 *  PUBLIC_CHECK_LABELS, which words each for the client — never shown raw. */
export const POWERCLERK_STAGE_LABELS = {
  inspectionAndSignatures: "Waiting on inspection and signatures",
  inspection: "Waiting on the inspection",
  signatures: "Waiting on signatures",
  changesNeeded: "Utility asked for changes",
  closed: "Application cancelled or withdrawn",
  /** A stage a person recorded as this utility's approval (UtilityStageMeaning, "approved"). */
  approvedToBuild: "Interconnection approved, clear to build",
} as const;

// What a stage says is OWED, and that it is still owed (never "Inspection Complete").
const STAGE_INSPECTION = /\binspections?\b/i;
const STAGE_SIGNATURES = /\b(?:signatures?|e-?sign(?:ature)?s?|sign(?:ing)?)\b/i;
const STAGE_OWED = /\b(?:needed|required|pending|awaiting|waiting|outstanding|due)\b/i;
const STAGE_DONE = /\b(?:complete[d]?|received|passed|approved|signed|done)\b/i;
const STAGE_CHANGES = /\b(?:suspended|changes?\s+(?:needed|required|requested)|pending\s+customer|customer\s+(?:action|information|response)\s+(?:needed|required))\b/i;
const STAGE_CLOSED = /\b(?:cancel(?:l)?ed|cancellation|withdrawn|withdrew)\b/i;
const STAGE_REVIEW = /\b(?:review|screening|screen|study|studies)\b/i;

function powerClerkVocabulary(stage: string): PermitStatusClassification | null {
  const owed = STAGE_OWED.test(stage) && !STAGE_DONE.test(stage);
  const inspection = owed && STAGE_INSPECTION.test(stage);
  const signatures = owed && STAGE_SIGNATURES.test(stage);
  const waitingOn = (statusLabel: string, what: string): PermitStatusClassification => ({
    outcome: "waiting",
    statusLabel,
    confidence: 0.85,
    reviewedByAhj: false,
    readyForIssue: false,
    issueFeeDue: false,
    message: `PowerClerk stage "${stage}": the utility is waiting on ${what} before the application moves on — `
      + "not reviewing it. Next: confirm the installer has the final inspection booked and the customer has the utility's documents to sign.",
  });
  if (inspection && signatures) return waitingOn(POWERCLERK_STAGE_LABELS.inspectionAndSignatures, "the jurisdiction's final inspection and the customer's signatures");
  if (inspection) return waitingOn(POWERCLERK_STAGE_LABELS.inspection, "the jurisdiction's final inspection");
  if (signatures) return waitingOn(POWERCLERK_STAGE_LABELS.signatures, "the customer's signatures");
  if (STAGE_CLOSED.test(stage)) {
    return {
      outcome: "needs_human_review",
      statusLabel: POWERCLERK_STAGE_LABELS.closed,
      confidence: 0.85,
      reviewedByAhj: false,
      readyForIssue: false,
      issueFeeDue: false,
      message: `PowerClerk stage "${stage}": the utility shows this application cancelled or withdrawn. Confirm whether that was intended before anything else is filed.`,
    };
  }
  // Suspended for changes (or held for the customer's information): the utility sent it back, and
  // a person opens the utility's correction form on the record (the "correct" recipe phase). A
  // correction like any other — the correction row, the due clock, the team alert and the client's
  // "Correction requested" update — now that the client's notice names the UTILITY on the NEM track
  // (#617); #170 held it as a human-review reading only because that notice named the city.
  if (STAGE_CHANGES.test(stage)) {
    return {
      outcome: "correction_flagged",
      statusLabel: POWERCLERK_STAGE_LABELS.changesNeeded,
      confidence: 0.85,
      reviewedByAhj: true,
      readyForIssue: false,
      issueFeeDue: false,
      message: `PowerClerk stage "${stage}": the utility wants changes from the applicant before the application goes further. Read the reviewer's notes on the record and file the correction form.`,
    };
  }
  // A review desk the rules above do not name ("Supplemental Review", "Fast Track Screening").
  if (STAGE_REVIEW.test(stage) && !STAGE_DONE.test(stage)) {
    return {
      outcome: "waiting",
      statusLabel: "In review",
      confidence: 0.72,
      reviewedByAhj: false,
      readyForIssue: false,
      issueFeeDue: false,
      message: `PowerClerk stage "${stage}": the application is still in the utility's review.`,
    };
  }
  return null;
}

/** A stated PowerClerk stage, read on its own: the general rules first, then the platform's
 *  vocabulary, then the honest "Needs human review". */
function classifyPowerClerkStage(stage: string, track: TrackKind): PermitStatusClassification {
  const general = classifyScannedText(stage, stage, track);
  if (!(general.outcome === "needs_human_review" && general.statusLabel === UNMATCHED_STATUS_LABEL)) return general;
  return powerClerkVocabulary(stage) ?? general;
}

// ---------------------------------------------------------------------------
// A STOP FOR A PERSON (#427). Three notices end or stall a filing, and none of them is a correction
// we can answer or a review in progress: the application was cancelled, withdrawn or voided; an
// inspection failed; the permit is about to expire (or has). They were read as "Ready for issue" (a
// withdrawn utility application whose letter mentions "associated fees"), "In review" (a failed final
// inspection) or dropped (a voided application). Each now reads as needs_human_review with its own
// stored label, so the review item and the client's line say what happened.
//
// MEANING WORDS ONLY, never a sender's name (placeNameGuard). Narrow on purpose: the subject of the
// cancel/void verb is the application/permit/record itself (an inspection that "has been cancelled"
// is a rescheduling, not a closed filing), and an expiry is a NOTICE of expiry, never the "permits
// expire 180 days after issuance" sentence a page or issuance letter carries. "Denied" is not here:
// it stays a correction (correctionPattern), which a person answers either way.
// ---------------------------------------------------------------------------
export type StopNoticeKind = "closed" | "failed_inspection" | "expiring";

export const STOP_NOTICE_LABELS: Record<StopNoticeKind, string> = {
  closed: POWERCLERK_STAGE_LABELS.closed,
  failed_inspection: "Inspection failed",
  expiring: "Permit expiring or expired",
};

/** An id as agencies print it ("APP-100002", "REP2026-0001", "451-25-000001-STR"): has a digit. */
const RECORD_ID = String.raw`(?:[A-Z0-9*-]*[0-9][A-Z0-9*-]*\s+)?`;
const RECORD_NOUN = String.raw`\b(?:application|permit|project|record)(?:\s+(?:number|no\.?|#))?\s*:?\s*`;

const STOP_CLOSED: RegExp[] = [
  new RegExp(`${RECORD_NOUN}${RECORD_ID}(?:has\\s+been|was)\\s+(?:cancell?ed|withdrawn|voided)\\b`, "i"),
  /\b(?:we\s+have|has\s+been|have\s+been)\s+withdrawn\s+(?:your|the|this)\s+(?:application|permit|project)\b/i,
  /\bapplication\s+(?:void(?:ed)?|withdrawn|cancell?ed)\b/i,
];
const STOP_FAILED_INSPECTION: RegExp[] = [
  /\bresult\s*(?:was|is)?\s*:?\s*\**\s*(?:fail(?:ed|ure)?|disapproved|not\s+approved)\b/i,
  /\binspection\s+(?:has\s+|was\s+)?(?:failed|disapproved|not\s+approved)\b/i,
  /\bfailed\s+(?:the\s+)?(?:\w+\s+){0,2}inspection\b/i,
];
const STOP_EXPIRING: RegExp[] = [
  /\b(?:upcoming|pending|approaching)\s+(?:permit\s+)?expiration\b/i,
  /\bexpiration\s+(?:notice|warning)\b/i,
  /\b(?:permit|application)\s+(?:is\s+)?(?:about|set|scheduled|due)\s+to\s+expire\b/i,
  new RegExp(String.raw`\b(?:application|permit)(?:\s+(?:number|no\.?|#))?\s*:?\s*` + RECORD_ID + String.raw`(?:has|have)\s+expired\b`, "i"),
  /\bpermit\s+expir(?:ing|ed)\b/i,
];
/** A status the text STATES, bare ("Withdrawn", "Void", "Expired"), read as a stop. */
const STATED_STOP: Array<[RegExp, StopNoticeKind]> = [
  [/^(?:withdrawn|void(?:ed)?|cancell?ed|application\s+(?:withdrawn|void(?:ed)?|cancell?ed))\b/i, "closed"],
  [/^expired\b/i, "expiring"],
];
/** A labelled status in the text ("Record Status: In Review", "Status: Complete"). */
const LABELLED_STATUS = /\bstatus\s*:\s*([^|\n]{1,60})/i;
/** The sentence a match sits in, up to the match: "The final inspection for your permit has been
 *  cancelled" names the INSPECTION as what was cancelled, not the permit. */
function leadOf(value: string, index: number): string {
  const before = value.slice(0, index);
  const start = Math.max(before.lastIndexOf(". "), before.lastIndexOf("\n"), before.lastIndexOf("! "), before.lastIndexOf("? "));
  return before.slice(start + 1);
}

/**
 * Which stop this text announces, or null. The one answer for the email bucket and the reading.
 *
 * A TEXT THAT STATES ITS STATUS IS ANSWERED BY THAT STATUS ONLY (Helm's review of #468). A record
 * page lists every past inspection ("Rough Electrical Result: Fail 05/01"), related records ("BLD19-0007
 * Permit Expired") and help text ("how do I get my application withdrawn?"); none of that is this
 * record's state. So where the text carries a stated or labelled status, only that value is read for
 * a stop (STATED_STOP); the prose patterns are for text with no stated status — an email, a pasted line.
 */
export function stopNoticeOf(text: string, stated = "", opts: { proseAlways?: boolean } = {}): StopNoticeKind | null {
  const value = String(text || "");
  const labelled = LABELLED_STATUS.exec(value)?.[1] ?? "";
  const head = String(stated || labelled || "").trim();
  if (head || LABELLED_STATUS.test(value)) {
    for (const [re, kind] of STATED_STOP) if (re.test(head)) return kind;
    // An EMAIL is prose even when it quotes a status ("... has been voided. Current status: Closed.",
    // a subject "Permit status: your application has been withdrawn"): the email bucket asks with
    // proseAlways, so a labelled value that is not itself a stop leaves the prose reading on.
    if (!opts.proseAlways) return null;
  }
  const closed = STOP_CLOSED.some((re) => {
    const m = re.exec(value);
    return Boolean(m) && !/\binspections?\b/i.test(leadOf(value, m!.index) + m![0]);
  });
  if (closed) return "closed";
  if (STOP_FAILED_INSPECTION.some((re) => re.test(value))) return "failed_inspection";
  if (STOP_EXPIRING.some((re) => re.test(value))) return "expiring";
  return null;
}

function stopReading(kind: StopNoticeKind): PermitStatusClassification {
  const message: Record<StopNoticeKind, string> = {
    closed: "The agency shows this application cancelled, withdrawn or void. Confirm whether that was intended before anything else is filed.",
    failed_inspection: "An inspection failed. Read the inspector's notes and tell the installer what it needs before the re-inspection.",
    expiring: "The agency says the permit is about to expire (or has). Check what keeps it alive (an inspection or an extension) before it lapses.",
  };
  return {
    outcome: "needs_human_review",
    statusLabel: STOP_NOTICE_LABELS[kind],
    confidence: 0.86,
    reviewedByAhj: false,
    readyForIssue: false,
    issueFeeDue: false,
    message: message[kind],
  };
}

function classifyStatusOnly(rawStatusText: string, track: TrackKind, context: StatusReadingContext): PermitStatusClassification {
  if (track === "nem") {
    const stage = powerClerkStageOf(rawStatusText);
    if (stage) {
      // The utility's own recorded meaning of THIS stage answers first: a person said what it is.
      const recorded = recordedStageMeaning(stage, context);
      if (recorded) return readingFromRecordedMeaning(stage, recorded, context);
      return classifyPowerClerkStage(stage, track);
    }
  }
  const stated = extractStatedStatus(rawStatusText);
  // Keep the full text when the portal states nothing — that is the old behaviour, and the
  // only behaviour available for portals that render status as prose.
  const scanned = stated || clean(rawStatusText);
  // Accela's record-page chrome is removed from whichever text is scanned — AFTER the stated
  // status was pulled out of the raw page, so extraction is exactly what it was.
  const withoutChrome = withoutAccelaRecordChrome(scanned);
  const read = classifyScannedText(withoutChrome, stated, track);
  // A CORRECTION THE HEADING RAISED STANDS WHEN THE PAGE'S OWN WORDS SAY NOTHING. Removing the
  // chrome may let the page's own words answer (the live "Received" -> waiting). When they answer
  // nothing at all — a status no rule knows, e.g. "Corr. Required" on a record page whose value
  // STATUS_LINE could not end — the page reads as it always did if that was a correction: a missed
  // correction is worse than a false one. Only a CORRECTION is restored: a fee reading the visitor
  // invitation produced is a positive written to the project and the client, and never comes back.
  //
  // "THE PAGE'S OWN WORDS" ARE THE WORDS AFTER THE STATUS LABEL, not the whole page: every Oregon
  // ePermitting record page also prints "Processing Status" and "Plan Review Required: No", which
  // waitingPattern reads — so a whole-page test would drop base's correction on "Corr. Required" or
  // "Revisions Required" (values STATUS_LINE cannot pull out). Base's correction stands unless the
  // status value itself answers a non-correction rule ("Received", "In Review", "Processing").
  if (withoutChrome !== scanned && !statusHeadSpeaks(rawStatusText, track)) {
    const base = classifyScannedText(scanned, stated, track);
    if (base.outcome === "correction_flagged") return base;
  }
  return read;
}

/** The status value as printed right after the "Record/Permit/Application Status" label, read loosely
 *  (punctuation allowed, e.g. "Corr. Required") and cut at the page's next field — "" if none. */
function statusHeadOf(rawStatusText: string): string {
  const m = /\b(?:record|permit|application)\s+status\s*:?\s*(.{1,80})/i.exec(clean(rawStatusText));
  if (!m) return "";
  return m[1].split(/\s*(?:\bexpiration\b|\bexpires\b|\bdate\b|\badd\s+to\s+existing\b|\bcreate\s+a\s+new\b|\brecord\b|\bpermit\b|\bapplication\b|\bwork\s+location\b)/i)[0].slice(0, 40).trim();
}

/**
 * WHAT THE PORTAL ITSELF SAYS, verbatim (operator 2026-09-28: "Can we just pull exactly what the AHJ
 * says … then we can just see what is needed directly without confusion"). The record's own status
 * field — "Ready to Issue", "App Submitted", "Corr. Required" — shown beside our reading so a stale
 * or mis-worded label is visible at a glance. "" when the page states no labelled status.
 */
export function portalStatedStatus(rawStatusText: string): string {
  return extractStatedStatus(rawStatusText) || statusHeadOf(rawStatusText);
}

/** Does the status value alone answer a rule other than a correction? */
function statusHeadSpeaks(rawStatusText: string, track: TrackKind): boolean {
  const head = statusHeadOf(rawStatusText);
  if (!head) return false;
  const own = classifyScannedText(head, head, track);
  return own.outcome !== "correction_flagged" && !(own.outcome === "needs_human_review" && own.statusLabel === UNMATCHED_STATUS_LABEL);
}

function classifyScannedText(text: string, stated: string, track: TrackKind): PermitStatusClassification {
  const lower = text.toLowerCase();

  if (!text) {
    return {
      outcome: "needs_human_review",
      statusLabel: "No status text",
      confidence: 0.2,
      reviewedByAhj: false,
      readyForIssue: false,
      issueFeeDue: false,
      message: "No AHJ/portal status text was provided. Manual check is required.",
    };
  }

  // A BARE STATUS IS ITS OWN STATED STATUS. Text that is nothing but "Issued" (a status pasted into the
  // monitor, the one word an operator reads off a list) has no "Status:" label for extractStatedStatus
  // to find, so `stated` is "" and the whole text is scanned — where issuedPattern wants a phrase. The
  // pattern is anchored, so only text that IS the status reads this way, never prose that holds it.
  if (issuedPattern.test(text) || statedIssuedPattern.test(stated) || (!stated && statedIssuedPattern.test(text))) {
    return {
      outcome: "issued",
      statusLabel: "Permit issued",
      confidence: 0.95,
      reviewedByAhj: true,
      readyForIssue: true,
      issueFeeDue: false,
      message: "Permit appears to be issued. Download/record permit documents and move to inspections/PTO path.",
    };
  }

  // A STOP FOR A PERSON (#427): withdrawn / void, a failed inspection, an expiring permit. After
  // "issued" (an issued page that lists a past failed inspection is still issued), ahead of the
  // correction words a withdrawal letter quotes ("we have not received the requested information").
  const stop = stopNoticeOf(text, stated);
  if (stop) return stopReading(stop);

  if (statesCorrection(text)) {
    return {
      outcome: "correction_flagged",
      statusLabel: "Correction flagged",
      confidence: 0.9,
      reviewedByAhj: true,
      readyForIssue: false,
      issueFeeDue: false,
      message: "AHJ/utility correction language detected. Correction was bucketed and queued for human follow-up.",
    };
  }

  if (nemApprovalPattern.test(text)) {
    return nemApproved(
      "NEM / interconnection approved",
      0.94,
      "Utility NEM / interconnection approval detected. Your submission scope is complete — hand off to installer for final inspection scheduling.",
    );
  }

  if (readyForIssuePattern.test(text)) {
    return {
      outcome: "ready_for_issue",
      statusLabel: lower.includes("fee") || lower.includes("payment") ? "Ready for issue - fee/payment needed" : "Ready for issue",
      confidence: 0.9,
      reviewedByAhj: true,
      readyForIssue: true,
      issueFeeDue: /\b(fee|fees|payment|pay)\b/i.test(text),
      message: "AHJ review appears complete and the permit is ready for issue. Human should pay fees/download permit as required.",
    };
  }

  // The with-conditions case, on either track: the approval outcome for the track, with its OWN
  // stored label (a matching key — clientPortal's PUBLIC_CHECK_LABELS words it for the client).
  if (conditionalApprovalPattern.test(text)) {
    if (track === "nem") {
      return nemApproved(
        "Interconnection approved with conditions",
        0.9,
        "Utility approved the interconnection WITH CONDITIONS. Read the conditions on the record before handing off — they may name work owed before permission to operate.",
      );
    }
    return {
      outcome: "reviewed_by_ahj",
      statusLabel: "Approved with conditions",
      confidence: 0.86,
      reviewedByAhj: true,
      readyForIssue: false,
      issueFeeDue: false,
      message: "AHJ approved the application WITH CONDITIONS. Read the conditions on the record; the permit still has to be issued.",
    };
  }

  if (reviewedPattern.test(text)) {
    // A UTILITY'S "APPROVED" IS THE APPROVAL. There is no issuance step after a utility approves an
    // interconnection application (PTO comes after the install), so on the NEM track this reading
    // is the track's terminal outcome, never a grey "reviewed".
    if (track === "nem") {
      return nemApproved(
        "NEM / interconnection approved",
        0.88,
        "Utility review reads as approved — the interconnection application is approved. Your submission scope on this track is complete.",
      );
    }
    return {
      outcome: "reviewed_by_ahj",
      statusLabel: "Reviewed by AHJ",
      confidence: 0.82,
      reviewedByAhj: true,
      readyForIssue: false,
      issueFeeDue: false,
      message: "AHJ review appears complete or approved, but ready-for-issue wording was not found.",
    };
  }

  // Checked ahead of waitingPattern on purpose — see the comment on actionNeededPattern.
  if (actionNeededPattern.test(text)) {
    // The record's condition is appended by classifyPermitStatusText, read AGAINST THE FULL PAGE,
    // not `text`: extractStatedStatus narrows `text` to the stated status ("Intake Requirements
    // Needed") and the condition lives elsewhere on the record — testing the narrowed string found
    // nothing, and the first version of the test passed anyway because it matched the word
    // "outstanding" in this very message rather than the portal's notice.
    return {
      outcome: "needs_human_review",
      statusLabel: "Action needed before review",
      confidence: 0.8,
      reviewedByAhj: false,
      readyForIssue: false,
      issueFeeDue: false,
      message:
        "The agency is waiting on the APPLICANT, not reviewing — the record says requirements are "
        + "outstanding at intake. Nothing moves until they are supplied.",
    };
  }


  if (waitingPattern.test(text)) {
    return {
      outcome: "waiting",
      statusLabel: "In review",
      confidence: 0.72,
      reviewedByAhj: false,
      readyForIssue: false,
      issueFeeDue: false,
      message: "Permit appears to still be in AHJ/utility review.",
    };
  }

  return {
    outcome: "needs_human_review",
    statusLabel: UNMATCHED_STATUS_LABEL,
    confidence: 0.45,
    reviewedByAhj: false,
    readyForIssue: false,
    issueFeeDue: false,
    message: "Status text did not match a known monitor rule. Human review is required.",
  };
}

// ---------------------------------------------------------------------------
// A HISTORY OF CHANGES, NOT A LOG OF LOOKUPS.
//
// permit_status_checks was written unconditionally on every poll, so a permit that sat in "In
// review" for three weeks produced a row per sweep. The client's "Recent updates" list reads
// those rows, so it showed twelve identical lines — six pairs seconds apart, because a sweep
// walks the project's STR target and then its ELEC target — and the client concluded nothing was
// happening because nothing legible was.
//
// The email side already had this right: shouldNotifyClient suppresses a re-send when the outcome
// has not moved. The row was written anyway, so the page showed the ladder the inbox was
// deliberately spared. This is that same gate, for the row.
//
// WHY THIS LIVES WITH THE CLASSIFIER AND NOT AT THE INSERT. "Did anything change?" is a judgement
// about monitor output — which labels count as the same state, which sources are polls — and it
// belongs beside the code that produces those labels. It does not belong in two places: a second
// copy of this rule would drift from the classifier that feeds it.
//
// WHO CALLS IT. recordPermitStatusCheck() in repository.ts, and nothing else — it is the one
// function that writes permit_status_checks, and it gates that INSERT (plus the
// human_review_items row and insertMonitorCorrection, which are the same check's other "this is
// news" artifacts) on the answer. This paragraph used to assert the call existed while the
// function had no production caller at all and only a test drove it; if you are moving this
// logic, grep for `shouldRecordStatusCheck` in backend/src before trusting the sentence above.
//
// WHAT IS NOT LOST. audit_logs already records one `permit_status.checked` row per check, inside
// the same transaction, carrying source/outcome/statusLabel/targetId. The per-check evidence trail
// is there and is unaffected. permit_check_targets.last_checked_at is also advanced on every
// check, so "when did we last look" is a different question from "when did it last move" and
// both still have an answer.
// ---------------------------------------------------------------------------

/**
 * The sources that are a POLL — us going and looking, on a timer, at something that usually has
 * not moved. These are the only ones that can ladder, and the only ones gated.
 *
 * `email` and `manual` are deliberately absent:
 *
 *   · `email` — an inbound AHJ email is an EVENT, not a poll. Two emails saying the same thing are
 *     two things that happened. It is already deduped upstream by email_project_matches
 *     .source_signature (UNIQUE), so it cannot ladder; and the match row stores the id of the
 *     check written for it, so suppressing that insert would silently link a new email to an
 *     older check.
 *   · `manual` — an operator pasting status text expects a record of having done so.
 */
const POLLED_CHECK_SOURCES: ReadonlySet<PermitCheckSource> = new Set<PermitCheckSource>([
  "portal",
  "public_url",
  "mock",
]);

export function isPolledCheckSource(source: string): boolean {
  return POLLED_CHECK_SOURCES.has(source as PermitCheckSource);
}

/**
 * Does this check represent a CHANGE worth recording as a row?
 *
 * `previous` is the target's latest_outcome / latest_status_label as they stood BEFORE this check
 * — the same pair the client-notification gate reads. Pass null when there is no target (a
 * project-level check has nothing to compare against and is always recorded).
 *
 * COMPARE ON BOTH FIELDS, NOT THE OUTCOME ALONE. One outcome carries several distinct labels:
 * `ready_for_issue` is either "Ready for issue" or "Ready for issue - fee/payment needed", and
 * `needs_human_review` is "No status text", "Needs human review" OR "Action needed before
 * review". A permit moving from "In review" to "Action needed before review" is the single most
 * important thing a client can be told — the agency has stopped and is waiting on us — and on an
 * outcome-only comparison from some prior states it would be swallowed as "no change".
 *
 * THE FIRST CHECK ALWAYS COUNTS. A blank previous outcome is a target that has never been looked
 * at; the first reading is a transition from nothing to something.
 *
 * A STALE BASELINE IS NO BASELINE. `previous.stale` says the newest STORED row for this target is
 * one today's rules would classify differently (classificationDrift). Comparing against it asks
 * "did anything move since a verdict we no longer believe", and a "no" left that row in place as
 * the reading every page publishes: 1fb3dc39's operator pressed Re-check three times, the target's
 * last_checked_at advanced, no row was written, and the dashboard went on saying "Last checked
 * 9/14" beside a panel offering the same Re-check. A fresh reading supersedes a stale one, always.
 */
export function shouldRecordStatusCheck(
  previous: { outcome?: string | null; statusLabel?: string | null; stale?: boolean } | null | undefined,
  next: { outcome: string; statusLabel: string },
  source: PermitCheckSource,
): boolean {
  if (!isPolledCheckSource(source)) return true;
  if (!previous) return true;
  if (previous.stale) return true;
  const previousOutcome = String(previous.outcome ?? "").trim();
  if (!previousOutcome) return true;
  const previousLabel = String(previous.statusLabel ?? "").trim();
  return previousOutcome !== String(next.outcome ?? "").trim()
    || previousLabel !== String(next.statusLabel ?? "").trim();
}

/**
 * A CHECK THAT READ NOTHING IS NOT A STATUS. Two ways a check gathers no evidence: it had nothing
 * to check at all (source "mock": no portal URL, no recipe), or it had a URL that could not be read
 * — a PowerClerk project page behind a login, an Accela global search that "returned no results".
 * Recording either as a status classifies the honest "no status available" text as
 * needs_human_review, which on a target we ALREADY know the status of is a downgrade: one sweep
 * turned three verified "In review" NEM rows into "Needs human review" and stomped each project's
 * current_stage with it, and one stale-panel re-check (#412, 7ddfbe48) replaced an issued
 * building permit with "Needs human review".
 *
 * true = record nothing; the caller only reschedules the target. A never-checked target is the one
 * exception: recording the honest "manual check required" is how the operator learns the link
 * needs a login.
 *
 * ONE ANSWER, TWO DOORS: the scheduled sweep (checkDuePermitTargets) and the manual/re-check door
 * (recordPermitStatusCheck, POST /api/projects/:id/permit-checks) both ask this, so "is an empty
 * read a status?" is not answered twice. `gatheredNothing` is the caller's own evidence — a pasted
 * text is never "nothing" unless it is literally blank.
 */
export function shouldSkipEmptyRead(read: { gatheredNothing: boolean; source: PermitCheckSource; alreadyKnown: boolean }): boolean {
  return read.gatheredNothing && (read.source === "mock" || read.alreadyKnown);
}

// AN OPEN FILING IS READ DAILY (2026-09-28: a Marion County building permit went "Ready to Issue"
// the same day while the card said "Waiting" — its last read was 14 hours old and the next was a
// week out). A filing the agency has not finished with is re-read at most OPEN_FILING_CHECK_DAYS
// apart, whatever the stored cadence; a finished one (issued / NEM-approved) keeps its own. One
// request per filing per day — gentle on any portal.
export const OPEN_FILING_CHECK_DAYS = 1;
const FINISHED_OUTCOMES = new Set(["issued", NEM_APPROVAL_OUTCOME]);
export function effectiveCheckDays(storedDays: unknown, latestOutcome: string | null | undefined): number {
  const stored = Math.max(1, Math.floor(Number(storedDays) || 7));
  return FINISHED_OUTCOMES.has(String(latestOutcome ?? "").trim()) ? stored : Math.min(stored, OPEN_FILING_CHECK_DAYS);
}

export function nextCheckIso(days: number, from = new Date(), spreadKey = ""): string {
  const next = new Date(from);
  next.setDate(next.getDate() + Math.max(1, Math.floor(days || 7)));
  if (spreadKey) next.setTime(next.getTime() + checkSpreadMs(spreadKey));
  return next.toISOString();
}

// SPREAD, DON'T BURST (live 2026-11-27). A sweep reads every due filing in one go and stamps each
// "next check" exactly N days after ITS read, so filings read together stay due together, every
// day, at the same minute: a burst on a shared portal host (Oregon ePermitting) that grew with the
// book of business until the site rate-limited the server. Each filing's next check is moved by a
// stable offset of its own (0 to CHECK_SPREAD_MS, from its id), so one burst becomes four sweeps'
// worth of reads the next day. Stable, not random: a test can predict it, and two reads of one
// filing never land on the same sweep by chance.
export const CHECK_SPREAD_MS = 60 * 60 * 1000;
export function checkSpreadMs(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % CHECK_SPREAD_MS;
}

// ---------------------------------------------------------------------------
// A CLASSIFIER FIX THAT NEVER REACHES THE STORED ROWS IS INVISIBLE TO THE CUSTOMER.
//
// THE LIVE CASE. Two Coos Bay structural permits (187-26-000309-STR, 187-26-000305-STR) have read
// "Record Status: Intake Requirements Needed" since Sep 3 — the city is waiting on US. The rule
// that says so landed at 21:12; the last status check ran at 20:12, one hour earlier. So the
// stored rows still say waiting / "In review", the client page reads STORED rows, and it will go
// on telling the customer the city is reviewing a permit the city has stalled until something
// checks again. The classifier was fixed and the customer never saw it.
//
// WHAT IS NOT DONE ABOUT IT, ON PURPOSE: the stored rows are NOT rewritten. permit_status_checks
// is an audit trail — email_project_matches.status_check_id is a foreign key into it, and
// correction_id / reviewed_by_ahj feed other logic. Rewriting a row changes what we believed at
// the time, which is the one thing an audit trail must never do. The fix is a NEW row, written by
// a real re-check through recordPermitStatusCheck; everything here exists to make the staleness
// VISIBLE so somebody triggers one.
//
// WHY RE-CLASSIFICATION AND NOT A "RULES CHANGED AT" CONSTANT. The obvious design is a version or
// date stamp on the rules, compared against created_at. It rots: the day somebody edits a pattern
// without bumping the stamp, every affected row reads as current. Re-running the classifier over
// the row's own stored text needs no maintenance and is stronger evidence — recordPermitStatusCheck
// takes NO outcome/statusLabel override (its input is targetId/source/rawStatusText/application
// /permit numbers only), so every stored label was produced by classifyPermitStatusText() from the
// very text stored beside it. If today's rules disagree with the stored pair, the rules have
// CHANGED since that row was written. That is a proof, not a heuristic.
//
// WHAT IT CANNOT SEE: a poll whose text moved but whose classification did not. Such a check is
// suppressed by shouldRecordStatusCheck, so the newest STORED text can be older than the newest
// text we fetched. The drift below is a statement about the reading we are still showing, which is
// exactly the reading the client page is publishing.
// ---------------------------------------------------------------------------

export interface StoredClassificationDrift {
  /** Today's rules disagree with what this row stored — i.e. the row predates the current rules. */
  stale: boolean;
  storedOutcome: string;
  storedStatusLabel: string;
  /** What classifyPermitStatusText() says about the SAME stored text today. */
  currentOutcome: string;
  currentStatusLabel: string;
}

/**
 * Would a re-read of this stored row's own text, under today's rules, say something else?
 *
 * Blank text or a blank stored outcome answers `false`: there is nothing to re-derive, and
 * inventing drift for a row we cannot re-classify would mark half a legacy table as suspect.
 */
export function classificationDrift(stored: {
  outcome?: string | null;
  statusLabel?: string | null;
  rawStatusText?: string | null;
}, track: TrackKind, context: StatusReadingContext = NO_READING_CONTEXT): StoredClassificationDrift {
  const raw = String(stored.rawStatusText ?? "").trim();
  const storedOutcome = String(stored.outcome ?? "").trim();
  const storedStatusLabel = String(stored.statusLabel ?? "").trim();
  // A ROW THE WRITER REFUSED ON PROVENANCE IS CURRENT. Its verdict came from readingMayFinishTrack
  // (an email's approval, a no-target reading, the other track's family), not from the words —
  // re-reading the same words under today's rules says "nem_approved" and always will, and that
  // is not drift: today's writer would refuse it again. Marking it stale would offer a re-check
  // as if the RULES had moved, and label the client page "being re-checked" for a reading whose
  // own label already says it is unconfirmed. The remedy is the same either way: a real poll or
  // manual re-check against the target, which writes a new row through the writer.
  const refusedOnProvenance = storedOutcome === "needs_human_review" && storedStatusLabel === UNCONFIRMED_READING_LABEL;
  if (!raw || !storedOutcome || refusedOnProvenance) {
    return {
      stale: false,
      storedOutcome,
      storedStatusLabel,
      currentOutcome: storedOutcome,
      currentStatusLabel: storedStatusLabel,
    };
  }
  // THE SAME KIND THE WRITER USED. The row was classified as its target's track; judged as the
  // other one, every NEM row would read stale (its "Approved" is nem_approved on the NEM track
  // and reviewed_by_ahj on the permit track) or none would.
  const current = classifyPermitStatusText(raw, track, context);
  return {
    stale: current.outcome !== storedOutcome || current.statusLabel !== storedStatusLabel,
    storedOutcome,
    storedStatusLabel,
    currentOutcome: current.outcome,
    currentStatusLabel: current.statusLabel,
  };
}

/** One filing whose CURRENT stored reading was classified by rules we no longer use. */
export interface StaleStatusReading extends StoredClassificationDrift {
  projectId: string;
  targetId: string;
  /** The permit_status_checks row that is stale. Never rewritten — quoted so it can be audited. */
  checkId: string;
  /** When that reading was taken. */
  checkedAt: string;
  source: string;
  targetType: string;
  permitType: string;
  applicationNumber: string;
  /**
   * Whether a re-check can actually FETCH anything. A `public_url` re-check against a target with
   * no portal URL reads nothing, so it records nothing (shouldSkipEmptyRead — the stale reading
   * stays and the operator is told so), and an operator being offered the trigger has to be told
   * which of the two they are about to get.
   */
  hasPortalUrl: boolean;
}

/**
 * The stale readings across a set of projects — newest stored row per TARGET, and only the ones
 * today's rules disagree with.
 *
 * NEWEST ROW PER TARGET, not per project: a project's structural filing can be stale while its
 * electrical one is current, and permit_check_targets.latest_outcome/latest_status_label always
 * mirror the newest row (the target UPDATE is never gated), so the row this finds is the one both
 * public pages are publishing.
 *
 * raw_status_text is read HERE and nowhere else. It is scraped portal prose carrying homeowner
 * names and examiners' direct lines; it is used to re-classify and is never returned. The client
 * payload takes a boolean off this and nothing more — see clientPortal.ts.
 */
export function staleStatusClassifications(db: AppDb, projectIds: string[]): StaleStatusReading[] {
  const ids = (projectIds || []).map((p) => String(p || "").trim()).filter(Boolean);
  if (!ids.length) return [];
  const placeholders = ids.map(() => "?").join(",");
  // rowid, not created_at: two checks recorded in the same millisecond tie, and the primary key is
  // a random UUID. SQLite's rowid is this table's insertion counter (TEXT primary key, so the
  // implicit rowid is intact) — the same ordering projectStatusHistory relies on.
  const rows = db.query<Record<string, unknown>>(
    `SELECT c.id, c.project_id, c.target_id, c.source, c.outcome, c.status_label,
            c.raw_status_text, c.created_at,
            t.target_type, t.permit_type, t.active, t.application_number, t.portal_url
       FROM permit_status_checks c
       JOIN permit_check_targets t ON t.id = c.target_id
      WHERE c.project_id IN (${placeholders})
        AND c.rowid = (SELECT MAX(c2.rowid) FROM permit_status_checks c2 WHERE c2.target_id = c.target_id)`,
    ids,
  );
  const stale: StaleStatusReading[] = [];
  const contexts = new Map<string, StatusReadingContext>();
  for (const row of rows) {
    const rowTrack = trackKind(String(row.target_type || ""), String(row.permit_type || ""));
    // The SAME context the writer used: a utility's recorded stage meaning re-reads as it was written
    // (and a meaning recorded since makes the older reading stale, so a re-check is offered).
    const projectKey = String(row.project_id || "");
    if (rowTrack === "nem" && !contexts.has(projectKey)) contexts.set(projectKey, statusReadingContextFor(db, projectKey));
    const reread = classificationDrift({
      outcome: String(row.outcome || ""),
      statusLabel: String(row.status_label || ""),
      rawStatusText: String(row.raw_status_text || ""),
    }, rowTrack, rowTrack === "nem" ? contexts.get(projectKey) : NO_READING_CONTEXT);
    // PROVENANCE APPLIES TO THE RE-READ TOO. "What today's rules say about this row" is what
    // today's WRITER would persist for it, and the writer refuses a finishing outcome from an
    // email, a retired target or the other track's family (readingMayFinishTrack). A legacy
    // email row (production 712cdb55: an email filed on a NEM target under the old routing,
    // stored reviewed_by_ahj) re-reads as nem_approved on the words alone — reporting THAT as
    // "today's rules" told the operator a re-check would confirm an approval the writer would
    // not accept from those words. The current verdict for such a row is "Reported, unconfirmed".
    const family = outcomeTrack(reread.currentOutcome);
    const provenance = family ? readingMayFinishTrack(String(row.source || ""), { active: row.active, target_type: row.target_type, permit_type: row.permit_type }, family) : { trusted: true as const };
    const drift: StoredClassificationDrift = provenance.trusted
      ? reread
      : {
          ...reread,
          currentOutcome: "needs_human_review",
          currentStatusLabel: UNCONFIRMED_READING_LABEL,
          stale: reread.storedOutcome !== "needs_human_review" || reread.storedStatusLabel !== UNCONFIRMED_READING_LABEL,
        };
    if (!drift.stale) continue;
    stale.push({
      ...drift,
      projectId: String(row.project_id || ""),
      targetId: String(row.target_id || ""),
      checkId: String(row.id || ""),
      checkedAt: String(row.created_at || ""),
      source: String(row.source || ""),
      // The target's kind by trackKind (the ONE answer), the same kind the drift above was judged with.
      targetType: trackKind(String(row.target_type || ""), String(row.permit_type || "")),
      permitType: String(row.permit_type || ""),
      applicationNumber: String(row.application_number || ""),
      hasPortalUrl: Boolean(String(row.portal_url || "").trim()),
    });
  }
  return stale;
}

/**
 * The drift pass, WITH THE THIRD ANSWER: "we could not tell".
 *
 * staleStatusClassifications above reads permit_status_checks, joins permit_check_targets and
 * RE-RUNS classifyPermitStatusText over stored portal prose. Any of that can throw — a schema
 * migration mid-deploy, a row the classifier chokes on, a locked database. Unguarded, that throw
 * propagates into clientPortalPayload / publicProjectStatusPayload / projectStatusHistory and
 * takes down the tokenized status page a CUSTOMER was emailed. A homeowner gets a 500 because a
 * diagnostic about our own rule changes failed. That trade is never worth making: the staleness
 * marker is a caveat on the page, not the page.
 *
 * So a failure degrades to NO MARKER — and says so. `checked:false` is not `readings:[]`:
 *
 *   checked:true,  readings:[]   — the drift pass ran and every stored reading is current.
 *   checked:false, readings:[]   — the drift pass FAILED. We do not know. Treat nothing here as
 *                                  confirmed fresh.
 *
 * Collapsing those two into a bare empty array is the bug this exists to prevent: "unknown"
 * rendering as an affirmative all-clear is exactly how a stalled permit goes on reading "In
 * review" to the person waiting on it. Callers that have somewhere to SAY it (the operator route,
 * which reports `checked` to the dashboard) must say it; the customer pages, which have no wording
 * for "our diagnostic broke", drop the caveat and leave the loud log below as the channel.
 *
 * NEVER RETHROWS. Every call site is a page render.
 */
export interface StaleReadingScan {
  /** false means the pass FAILED, not that nothing is stale. See above — the distinction is the point. */
  checked: boolean;
  readings: StaleStatusReading[];
}

/**
 * THE SAME PASS, IN A SHAPE A CALLER CANNOT COLLAPSE. This is what the customer payloads use.
 *
 * `scanStaleStatusClassifications` above is honest — `checked:false` is not `readings:[]` — and it
 * was STILL collapsed, one line later, in exactly the way its own comment warned about:
 *
 *     return new Set(scan.readings.map((s) => s.targetId));   // clientPortal.staleTargetIds
 *
 * That Set answers `has()` with `false` for a reading we confirmed is current AND for a pass that
 * exploded before it read anything, and the pages published the flattering one. Drew Example's
 * building permit went from "needs confirming" to an unqualified "In review by the jurisdiction",
 * on a permit that has been stalled at the counter since Sep 3, in a payload byte-identical to a
 * confirmed-fresh one. The guard was there. The SHAPE it returned is what lost the third answer.
 *
 * So the answer that reaches a page is not a membership test. It is a THREE-VALUED verdict per
 * target, and "we could not check" is a value of its own — there is no empty collection to read a
 * reassurance out of, and no boolean whose `false` branch has two meanings. A caller that ignores
 * `"unverified"` has to write the word, which is a thing a reviewer can see.
 *
 * NEVER THROWS, for the same reason the scan does not: every call site is a page a customer opened.
 * A failure means every reading on that page is `"unverified"` — not marked stale (we have no
 * evidence of drift) and never confirmed current (we have no evidence of freshness either).
 */
export type PublishedReadingFreshness = (targetId: string) => ReadingFreshness;

export function publishedReadingFreshness(db: AppDb, projectIds: string[]): PublishedReadingFreshness {
  const scan = scanStaleStatusClassifications(db, projectIds);
  // THE FAILURE BRANCH FIRST, and it ignores its argument on purpose: with no pass there is no
  // per-target answer to give, and every reading the page is about to publish is unverified.
  if (!scan.checked) return () => "unverified";
  const stale = new Set(scan.readings.map((s) => String(s.targetId || "")).filter(Boolean));
  return (targetId: string) => (stale.has(String(targetId || "")) ? "stale" : "current");
}

export function scanStaleStatusClassifications(db: AppDb, projectIds: string[]): StaleReadingScan {
  try {
    return { checked: true, readings: staleStatusClassifications(db, projectIds) };
  } catch (err) {
    // No project ids, no scraped prose — the ids are internal UUIDs and the count is the useful
    // number. logger redacts nothing for us here, so nothing identifying goes in.
    logger.error(
      "permit-monitor",
      "Stale-classification pass failed; status pages will render WITHOUT staleness markers. "
      + "An unmarked reading is now unverified, not confirmed current.",
      { projects: (projectIds || []).length, reason: err instanceof Error ? err.message : String(err) },
    );
    return { checked: false, readings: [] };
  }
}
