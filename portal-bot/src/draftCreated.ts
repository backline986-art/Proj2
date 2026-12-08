// ---------------------------------------------------------------------------
// A SUBMIT THAT MAKES A DRAFT IS NOT THE FILING (#302).
//
// Some utilities split one interconnection application into two forms. PSE's PowerClerk
// tenant (live, 2026-10-10): "Interconnection Application Part 1 (Preliminary Validation)"
// asks for an application date and type, and its Submit only CREATES the record:
//
//     Your draft application NEM-44131 has been created. Please continue to
//     Interconnection Application - Part 2 to complete your interconnection application
//     and submit to PSE.
//
// The record then lists status "Application Draft / Unsubmitted", with Part 2 under Current
// Forms as a New Form [Begin]. The filing is Part 2's own submit, five steps later. The learner
// had recorded Part 1's Submit as THE final submit, so the run stopped in front of a step that
// files nothing, and Part 2 was never staged (operator ruling 2026-09-26: a stop on a legitimate
// intermediate step is a bug; the review stop belongs before the step that actually files).
//
// Nothing about the Part 1 page itself says its Submit only makes a draft; the page AFTER the
// click does. So this module reads that page, and the record page the run comes back to, and
// nothing else. It is an engine reading, not a PSE patch: any portal that answers a submit with
// "your draft ... has been created ... continue to <form> to complete ... and submit" has filed
// nothing yet.
//
// Every reader here can only make FEWER things count as a filing. None of them clicks, and the
// final-submit gate (shared/src/portalSafety.ts mayClickFinalSubmit) never reads them.
// ---------------------------------------------------------------------------
import { classifySubmissionText } from "../../shared/src/portalSafety";
import { CORRECTION_ACTIONABLE, CORRECTION_REFUSE, type ProjectFormRow } from "./adapters/correctionForm";
import type { LedgerEntry } from "./adapters/submissionLedger";

export interface DraftCreatedRead {
  /** The page says a draft (or an unsubmitted record) exists and the filing is still ahead. */
  draft: boolean;
  /** The number the portal gave the draft ("NEM-44131"), or "" when the page names none. */
  applicationNumber: string;
  /** The form the page says to continue to ("Interconnection Application - Part 2"), or "". */
  nextForm: string;
  /** The words that decided it, for the run log. Portal wording only, capped. */
  evidence: string;
  /** "created": the page said a draft was just created (the tell that heals a recipe step).
   *  "status": only a record status reads Application Draft / Unsubmitted — enough to say this
   *  is not a filing, never enough to rewrite what a recipe step does. "" when not a draft. */
  strength: "created" | "status" | "";
}

const NOT_A_DRAFT: DraftCreatedRead = { draft: false, applicationNumber: "", nextForm: "", evidence: "", strength: "" };

// A record number on a draft page: letters, an optional hyphen, digits ("NEM-44131", "APP-111681").
const DRAFT_NUMBER = String.raw`([A-Z]{1,8}-?\d{3,10})`;

// "Your draft application NEM-44131 has been created." The number is optional; so is "your".
const DRAFT_CREATED = new RegExp(
  String.raw`\b(?:your\s+)?draft\s+(?:interconnection\s+)?(?:application|project|request|record|submission)\b(?:\s+(?:no\.?|number|#)?\s*[:#]?\s*${DRAFT_NUMBER})?\s+(?:has\s+been|was|is\s+now)\s+(?:created|saved|started|generated)\b`,
  "i",
);

// "Your application NEM-44131 has been created" — no "draft", so it only counts beside a
// "continue to <form> to complete ... submit" sentence that says the filing is still ahead.
const RECORD_CREATED = new RegExp(
  String.raw`\b(?:application|project|request|record)\s+(?:(?:no\.?|number|#)\s*[:#]?\s*)?${DRAFT_NUMBER}?\s*(?:has\s+been|was)\s+created\b`,
  "i",
);

// "Please continue to Interconnection Application - Part 2 to complete your interconnection
// application and submit to PSE." The form name is what the run opens next.
const CONTINUE_TO_FORM =
  /\bcontinue\s+(?:on\s+)?(?:to|with)\s+(?:the\s+)?["“']?(.{3,90}?)["”']?\s+to\s+(?:complete|finish)\b[^.]{0,160}?\bsubmit/i;

// PowerClerk's record status: "Application Draft", "Unsubmitted Draft Application started", or a
// bare "Status: Unsubmitted". A bare "unsubmitted" anywhere else ("you have unsubmitted
// changes") is not a status and does not count.
const DRAFT_STATUS = /\bapplication\s+draft\b|\bunsubmitted\s+draft\b|\bstatus\s*[:\-–—]?\s*(?:unsubmitted|draft)\b/i;

// A page that STILL ASKS for the submit (the review page a slow portal has not left four seconds
// after the click, a form page whose header shows the record's status) is not the page the click
// produced. A status word on it says nothing about what the click did; only the "created" wording
// decides there. Only the review page's own asks count ("review your application", "before
// submitting"): a record page's help text ("has not yet been submitted", "to submit your
// application, complete the forms", "click Submit to file") describes a draft and must not veto it.
// (classifySubmissionText's own still-asks test includes the word "draft", so it cannot be reused here.)
const PAGE_STILL_ASKS = /\bbefore\s+(?:you\s+)?(?:submit|submitting|filing)\b|\breview\s+(?:all\s+)?(?:your|the)\s+(?:application|information|submission|details|entries)\b/i;

const squash = (s: string): string => String(s || "").replace(/\s+/g, " ").trim();
const cleanFormName = (s: string): string => squash(s).replace(/^["“'\s]+|["”'.,;:\s]+$/g, "").slice(0, 90);

/**
 * Does the page in front of us (the one a submit click just produced) say a DRAFT was created and
 * the filing is still ahead? A page that also says the application was submitted/filed is not a
 * draft: both at once is a page this reader cannot settle, so it leaves it to the existing
 * confirmation readers, unchanged.
 */
export function readDraftCreated(bodyText: string | null | undefined): DraftCreatedRead {
  const text = squash(String(bodyText ?? ""));
  if (!text) return NOT_A_DRAFT;
  const created = text.match(DRAFT_CREATED);
  const recordCreated = text.match(RECORD_CREATED);
  const cont = text.match(CONTINUE_TO_FORM);
  const status = text.match(DRAFT_STATUS);
  const createdTell = created ?? (recordCreated && cont ? recordCreated : null);
  const tell = createdTell ?? status;
  if (!tell) return NOT_A_DRAFT;
  if (!createdTell && PAGE_STILL_ASKS.test(text)) return NOT_A_DRAFT;
  // A sentence that says the application WAS submitted wins over every draft tell (positive
  // filing evidence, the same phrases classifySubmissionText accepts on). Record-number-only
  // "evidence" does not count here: a draft page carries the draft's own number.
  const filed = classifySubmissionText(text);
  if (filed.verdict === "accepted" && /submitted|received|filed|accepted|thank\s+you|complete|successful|confirmed/i.test(String(filed.evidence ?? ""))) {
    return NOT_A_DRAFT;
  }
  const applicationNumber = String((created?.[1] ?? recordCreated?.[1] ?? "")).toUpperCase();
  const nextForm = cont ? cleanFormName(cont[1]) : "";
  const evidence = squash([tell[0], cont ? cont[0] : ""].filter(Boolean).join(" … ")).slice(0, 240);
  return { draft: true, applicationNumber, nextForm, evidence, strength: created || (recordCreated && cont) ? "created" : "status" };
}

/** Does a record's own text (a list row, a record page) read as an UNSUBMITTED DRAFT? */
export function readsAsUnsubmittedDraft(text: string | null | undefined): boolean {
  return DRAFT_STATUS.test(squash(String(text ?? "")));
}

// ---------------------------------------------------------------------------
// OPENING THE DRAFT'S NEXT FORM — by name, never by position (the correctionForm lesson: the
// row beside the one we want can be a Cancellation Form with a byte-identical Begin button).
// ---------------------------------------------------------------------------

export interface DraftFormChoice { row: ProjectFormRow; why: string }
export interface DraftFormRefusal { refused: true; why: string; offered: string[] }

export function isDraftFormRefusal(r: DraftFormChoice | DraftFormRefusal): r is DraftFormRefusal {
  return (r as DraftFormRefusal).refused === true;
}

const formKey = (s: string): string => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Which row of the draft's form list continues it. With the form the draft page named, that
 * form and only that form (equal name, or one name containing the other). Without one, the
 * single openable form the record offers. Anything cancellation-shaped is out before scoring,
 * a "View" row is a receipt, and two candidates is a refusal, never a guess.
 */
export function chooseDraftForm(rows: ProjectFormRow[], nextForm: string): DraftFormChoice | DraftFormRefusal {
  const all = (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r.name === "string" && r.name.trim());
  const offered = all.map((r) => `${r.name}${r.action ? ` [${r.action}]` : ""}`);
  const openable = all
    .filter((r) => CORRECTION_ACTIONABLE.test(r.action || ""))
    .filter((r) => !/previously\s+submitted/i.test(r.section || ""));
  const safe = openable.filter((r) => !CORRECTION_REFUSE.test(r.name));
  if (!safe.length) {
    return { refused: true, why: openable.length ? "the only openable form(s) would cancel or withdraw the application" : "no form on this record can be opened", offered };
  }
  const want = formKey(nextForm);
  let hits: ProjectFormRow[];
  if (want) {
    const exact = safe.filter((r) => formKey(r.name) === want);
    hits = exact.length ? exact : safe.filter((r) => formKey(r.name).includes(want) || want.includes(formKey(r.name)));
    if (!hits.length) return { refused: true, why: `the form the draft page named ("${nextForm}") is not offered on this record`, offered };
  } else {
    hits = safe;
  }
  if (hits.length > 1) {
    return { refused: true, why: `${hits.length} forms could continue this draft (${hits.map((h) => h.name).join(" | ")}) — refusing rather than guessing between them`, offered };
  }
  return { row: hits[0], why: want ? `"${hits[0].name}" is the form the draft page said to continue to` : `"${hits[0].name}" is the only form this draft offers` };
}

// ---------------------------------------------------------------------------
// FINDING THE PROJECT'S EXISTING DRAFT in the account's application list (owner ruling,
// 2026-10-10: a re-stage opens the EXISTING draft and never mints a second application number).
// By the number the run recorded when it has one; otherwise by an unsubmitted-draft row that
// carries this project's street address. Exactly one, or nothing is opened.
// ---------------------------------------------------------------------------

export type SiteDraftFind =
  | { found: true; entry: LedgerEntry; why: string }
  | { found: false; ambiguous: boolean; why: string; filed?: boolean; filedNumber?: string;
      /** With filed: the row's status is one Keelix does not know (#684 review) — the same stop as a
       *  filed row (nothing started, nothing recorded), worded for a person to check the portal. */
      statusUnknown?: boolean };

// THE STREET VOCABULARY AND THE SITE KEY live in shared/src/addressMatch.ts (pdx-address: the proof of
// progress reads an address with the same rule); re-exported here so every importer is unchanged.
export { DIRECTIONAL, SUFFIXES, UNIT_WORD, STATE, DIRECTION_CANON, siteKey, rowFit, type SiteKey, type RowFit } from "../../shared/src/addressMatch";
import { siteKey, rowFit } from "../../shared/src/addressMatch";

export interface SiteToMatch {
  applicationNumber?: string;
  street?: string;
  city?: string;
  zip?: string;
  /** Another project of this client has the same house number and street words (the backend
   *  knows): a row that names no city or ZIP can then be either house, and is never claimed. */
  siblingAtSameStreet?: boolean;
  /** THIS PROJECT'S OWN DRAFTS THIS RUN WILL NOT CONTINUE (#682, owner ruling 2026-12-07): the old
   *  ones a new application replaced, and the recorded one this run falls back from. Never FOUND as
   *  the draft to open — but each one's row is READ first: one that reads filed stops the run
   *  (filed), and each still counts as a record on its street line (a second application there). */
  excludeNumbers?: string[];
}

/** A listed record's own status words, when it carries any that are not a draft's ("Not Submitted"
 *  is a draft's). */
const FILED_STATUS = /(?<!\bnot\s)(?<!\bnot\s\s)\b(?:submitted|under\s+review|in\s+review|utility\s+review|permission\s+to\s+operate|pending\s+interconnection\s+approval|approved|accepted|received|completed?|withdrawn|cancell?ed|closed|rejected|denied|issued|active)\b/i;

/** Words of a record that WAS filed (#682, #683): the known filed words, and the clearly
 *  post-submission wording utilities show ("Under Utility Review", "Permission to Operate",
 *  "Pending Interconnection Approval", "Approved"). A closed word (withdrawn / cancelled / rejected /
 *  denied / closed) is not one of them: alone, the record was closed, not filed. */
// "not submitted", "not yet submitted" are a draft's; "cancelled after submitted" is a closed record's
// (#684 review: both used to read filed).
const FILED_ONLY = /(?<!\bnot\s)(?<!\bnot\s\s)(?<!\bnot\syet\s)(?<!\bafter\s)(?<!\bafter\sbeing\s)\b(?:submitted|under\s+review|in\s+review|utility\s+review|permission\s+to\s+operate|pending\s+interconnection\s+approval|approved|accepted|received|completed?|issued|active)\b/i;

/** A record's own text (a list row, a record page) POSITIVELY reads as FILED (#682, #683): it is not
 *  an unsubmitted draft and it carries a filed word. Closed-only wording, or nothing read, is never
 *  filed. (Whether unknown wording may start a new application is readOwnDraftRow's answer.) */
export function readsAsFiled(text: string | null | undefined): boolean {
  const row = squash(String(text ?? ""));
  return !readsAsUnsubmittedDraft(row) && FILED_ONLY.test(row);
}

/** Unsubmitted wording beyond PowerClerk's own DRAFT_STATUS: "Not (yet) Submitted", "Unsubmitted". */
const NOT_SUBMITTED = /\bnot\s+(?:yet\s+)?submitted\b|\bunsubmitted\b/i;
/** A bare "Draft" status cell — counted only when no other status word sits beside it ("Draft
 *  Agreement Sent" is not an unsubmitted draft). */
const BARE_DRAFT = /\bdraft\b/gi;
/** A record that was closed without (or after) filing. */
const CLOSED_WORD = /\b(?:withdrawn|cancell?ed|closed|rejected|denied)\b/i;
/** Words a portal's STATUS uses (#684 review): any of them on a row that reads neither unsubmitted,
 *  closed nor filed is a status Keelix does not know. A row with none of them (an id, a name, an
 *  address, a date) carries no status at all. */
const STATUS_WORD = /\b(?:review(?:ed|ing)?|pending|progress|processing|processed|queued?|screen(?:ing|ed)|paid|payment|fees?|invoiced?|sign(?:ed|ature|ing)?|agreement|sent|scheduled|inspect(?:ion|ed)|granted|pto|hold|awaiting|waiting|open|opened|started|incomplete|assigned|approval|stud(?:y|ies)|engineering|technical|interconnect(?:ed|ion)?|energi[sz]ed|operational|installed|construction|verif(?:y|ied|ication)|required|requested|returned|resubmit(?:ted)?|corrections?|deficien(?:t|cy)|revisions?|utility|submittal|filed|lodged|registered|complete)\b/i;

/** WHAT THE PROJECT'S OWN EARLIER DRAFT'S LIST ROW SAYS (#682, #684 review) — the one predicate both
 *  doors use (the learner's look and the replay's pre-check, via findSiteDraft). A run starts a new
 *  application over it only on "unsubmitted" (a draft word), "closed" (withdrawn / cancelled /
 *  rejected / denied / closed, no filed word) or "blank" (no status words at all). "filed" stops as
 *  before; "unknown" (status wording Keelix does not know: "Pending Review", "Paid", "In Queue")
 *  stops too, named, for a person — an unknown status is never read as "not filed". */
export type OwnDraftRowReading = "unsubmitted" | "closed" | "filed" | "blank" | "unknown";
export function readOwnDraftRow(text: string | null | undefined): OwnDraftRowReading {
  const row = squash(String(text ?? ""));
  if (!row) return "blank";
  if (readsAsUnsubmittedDraft(row)) return "unsubmitted";
  if (readsAsFiled(row)) return "filed";
  if (NOT_SUBMITTED.test(row)) return "unsubmitted";
  if (CLOSED_WORD.test(row)) return "closed";
  const hasDraft = /\bdraft\b/i.test(row);
  const statusWords = STATUS_WORD.test(row.replace(BARE_DRAFT, " "));
  if (hasDraft && !statusWords) return "unsubmitted";
  return statusWords ? "unknown" : "blank";
}

export function findSiteDraft(entries: LedgerEntry[], site: SiteToMatch): SiteDraftFind {
  const idOf = (e: LedgerEntry | null | undefined) => String(e?.id || "").trim().toUpperCase();
  const excluded = new Set((Array.isArray(site.excludeNumbers) ? site.excludeNumbers : []).map((n) => String(n ?? "").trim().toUpperCase()).filter(Boolean));
  const all = Array.isArray(entries) ? entries : [];
  // THE PROJECT'S OWN DRAFTS THIS RUN WILL NOT CONTINUE ARE READ BEFORE THEY ARE SET ASIDE (#682
  // review). A recorded draft a person finished and submitted by hand on the portal is a filing for
  // this house: a new application would file it twice, so the run stops, named — whichever door
  // (the learner's look, or the replay's pre-check) is reading the list.
  for (const e of all) {
    const id = idOf(e);
    if (!id || !excluded.has(id)) continue;
    const row = String(e.row || "");
    const reading = readOwnDraftRow(row);
    if (reading === "filed") {
      return { found: false, ambiguous: false, filed: true, filedNumber: String(e.id || "").trim(), why: `this project's own draft ${id} reads as filed on the portal (its row says "${squash(row).slice(0, 120)}")` };
    }
    // #684 review: a status Keelix does not know is never "not filed" — the same stop, named for a person.
    if (reading === "unknown") {
      return { found: false, ambiguous: false, filed: true, statusUnknown: true, filedNumber: String(e.id || "").trim(), why: `this project's own draft ${id} is listed with a status Keelix does not know (its row says "${squash(row).slice(0, 120)}")` };
    }
  }
  const list = all.filter((e) => !excluded.has(idOf(e)));
  const number = String(site.applicationNumber ?? "").trim().toUpperCase();
  if (number) {
    const hits = list.filter((e) => String(e.id || "").trim().toUpperCase() === number);
    if (hits.length === 1) {
      const row = String(hits[0].row || "");
      // A recorded draft whose row now carries a filed status was completed by hand: nothing to continue.
      if (!readsAsUnsubmittedDraft(row) && FILED_STATUS.test(row)) {
        // #682: a row that reads withdrawn / cancelled / rejected / denied (and not filed) is a closed
        // draft, not a filing — the run starts a new application. Anything else that reads filed stops.
        const filed = readsAsFiled(row);
        return { found: false, ambiguous: false, ...(filed ? { filed: true, filedNumber: String(hits[0].id || "").trim() } : {}), why: `the recorded draft ${number} no longer reads as an unsubmitted draft (its row says "${squash(row).slice(0, 120)}")` };
      }
      return { found: true, entry: hits[0], why: `the recorded draft ${number} is listed` };
    }
    return { found: false, ambiguous: hits.length > 1, why: hits.length > 1 ? `${hits.length} rows carry ${number}` : `the recorded draft ${number} is not on this list` };
  }
  const key = siteKey(site);
  if (!key) return { found: false, ambiguous: false, why: "the project has no street address to match a draft by" };
  const where = (e: LedgerEntry) => `${e.id} ("${squash(e.row || "").slice(0, 100)}")`;
  // Every row on this street line (house number and street words), whatever its status or city: a
  // second record there, filed or not, is the portal's own proof that the line holds more than one
  // application, and a draft whose row names no city or ZIP could then be either one.
  // The project's own set-aside drafts are counted here too (#682 review): never a draft to open,
  // but still the portal's proof that this line holds another application.
  const fitted = all.map((e) => ({ e, ...rowFit(e.row || "", key) }));
  const onLine = fitted.filter((x) => x.why !== "another street");
  const drafts = onLine.filter((x) => !excluded.has(idOf(x.e)) && x.fit !== "other" && readsAsUnsubmittedDraft(x.e.row));
  if (!drafts.length) return { found: false, ambiguous: false, why: "no unsubmitted draft is listed for this street address" };
  if (drafts.length > 1) return { found: false, ambiguous: true, why: `${drafts.length} unsubmitted drafts are listed for this street address (${drafts.map((x) => where(x.e)).join(", ")}) — a person opens the right one` };
  const one = drafts[0];
  if (one.fit === "ambiguous") return { found: false, ambiguous: true, why: `${where(one.e)} is an unsubmitted draft at this house number and street, but ${one.why} — a person opens the right one` };
  if (one.fit === "confirmed") return { found: true, entry: one.e, why: `${one.e.id} is the one unsubmitted draft listed for this site (${squash(one.e.row || "").slice(0, 100)}; ${one.why})` };
  const others = onLine.filter((x) => x !== one);
  if (site.siblingAtSameStreet || others.length) {
    const proof = others.length ? `the list also carries ${others.map((x) => x.e.id).join(", ")} on that line` : "this client has more than one project on that street line";
    return { found: false, ambiguous: true, why: `${where(one.e)} is an unsubmitted draft whose row names no city or ZIP, and ${proof} — a person opens the right one` };
  }
  return { found: true, entry: one.e, why: `${one.e.id} is the one unsubmitted draft listed for this street address (${squash(one.e.row || "").slice(0, 100)}; the row names no city or ZIP)` };
}

// ---------------------------------------------------------------------------
// PSE's red Part 1 notice: a change to an existing system must be filed as a MODIFICATION on the
// original record when one exists. A person decides that; the run says so at review and goes on.
// ---------------------------------------------------------------------------

const MODIFICATION_NOTICE = /[^.!?]*\bmodification\b[^.!?]{0,120}\boriginal\s+(?:record|application|project|interconnection)\b[^.!?]*[.!?]?/i;

/** The notice sentence, digits masked, or "" when the page carries none. */
export function modificationOnOriginalNotice(bodyText: string | null | undefined): string {
  const m = squash(String(bodyText ?? "")).match(MODIFICATION_NOTICE);
  if (!m) return "";
  return squash(m[0]).replace(/\d{4,}/g, "####").slice(0, 280);
}
