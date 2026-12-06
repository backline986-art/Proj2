// WHAT AN AGENCY HAS ASKED FOR BEFORE, READ FROM ITS NOTICES' "Comment:" LINES (#430).
//
// An Accela notice carries the plan reviewer's ask verbatim after "Comment:" (rafter spans over the
// prescriptive table, a missing prescriptive checklist, a snow load too low for the location,
// another office's permit first). The mailbox holds hundreds of them across dozens of agencies, and
// jurisdiction_review_rules was empty: a check needs a comparable value (#146), and most asks state
// none. This keeps each ask as a CANDIDATE for that agency, so the reviewer gate can say "this
// agency has asked for X before".
//
// THREE KINDS OF COMMENT. A review ask -> a `rule` candidate. Another office's approval first
// ("a zoning permit is required prior to issuance") -> a `prerequisite` candidate. A payment-only
// comment ("Current balance = ...", "Ready for payment ... plan review fee") -> a FEE FACT: never a
// rule; the message stays the import's fee_request record and no amount is written anywhere new
// (permit_fee_history feeds the quote ladder; agency fee amounts from mail are #505's). A comment
// that asks for something AND carries a balance line is still an ask.
//
// THE SHARED ROW CARRIES THE ASK ONLY, BY CONSTRUCTION. A reviewer's comment often names the
// homeowner, the street or the record, and an imported message has no project to test its words
// against (ahjReviewRules.wordingNamesProject needs one). So nothing the reviewer wrote is stored:
// a comment is matched against a closed vocabulary of universal review topics below, and the row
// holds the agency, the kind, the topic id and the notices' dates. The wording shown, the category
// and the correction bucket are the vocabulary's own, read at load time. A comment no entry names
// is counted, never stored (its excerpt stays in the org-scoped historical_failure_examples, as
// before). The vocabulary is universal review wording, never an agency's: an agency's own asks are
// rows, data.
//
// RULE 3 / NEVER A CHECK. A row is `seeded` (the table's CHECK refuses anything else): an email
// comment is not an adopted rule, so a candidate is never verified, never official, and never
// compared with a plan. The gate shows the agency's candidates as ONE callout (never a blocker or a
// warning, never in QC), worded as mail it learned from. Nothing here approves anything (rule 4):
// an ask becomes a running check only as a comparable check a person approves on a real correction
// (#146, POST /api/corrections/:id/apply).
//
// WHICH MAIL TEACHES. Imported and live mail both pass through knowledgeBase.runMboxImport (the
// email tracker imports every polled batch), and a re-read of an already-imported mailbox through
// relearnMboxMessages. An agency teaches only when the importer knows its state and name, the
// message is not a utility's (NEM) notice, it carries a parseable Date header, and it is not our
// own outgoing mail (a sender on our or a client's own site — the caller asks noticeSystems, the
// one answer — or the gate's pre-submittal notice, which prints "Comment:" lines of its own). Only
// the newest message is read: a quoted earlier notice is not this message's ask.
//
// Deterministic: no model call, no network. Nothing here is sent to a prompt (rule 2).
import type { AgencyAskTally, AgencyReviewAsk, CorrectionBucket, ReviewerFinding } from "../../shared/src/types";
import { codeProfileKey, sameJurisdictionName, ahjLooksLikeHostname, type EffectiveCodeContext } from "./codeProfiles";
import type { AppDb } from "./db";
import { currentMessageText } from "./mimeText";
import { nowIso } from "./time";
import { usStateCode } from "./usState";

export const AGENCY_ASKED_BEFORE_ID = "city.ahj.agency-asked-before";

// --- the vocabulary ------------------------------------------------------------------------------

interface AskTopic {
  topic: string;
  category: string;
  subcategory: string;
  bucket: CorrectionBucket;
  /** The ask in our words — what the gate shows. Never the reviewer's. */
  ask: string;
  /** What a sentence must name for this topic. */
  re: RegExp;
}

// Category / subcategory names follow the mail importer's correction taxonomy where it has one
// (knowledgeBase MBOX_DEFICIENCY_PATTERNS: "Framing/Engineering", "Fire Pathway", "One-Line / SLD",
// "Labels/Placards", "Site/Roof Plan").
const RULE_TOPICS: AskTopic[] = [
  {
    topic: "rafter-span", category: "Structural", subcategory: "Framing/Engineering", bucket: "B_designer_fix",
    ask: "rafter spans within the prescriptive span table, or engineering for the roof framing where they exceed it",
    re: /\b(?:rafters?|joists?)\b[^.;]{0,60}?\bspans?\b|\bspans?\b[^.;]{0,30}?\b(?:rafters?|joists?)\b|\bspan\s+tables?\b|\bover[\s-]?spann?ed\b/i,
  },
  {
    topic: "prescriptive-checklist", category: "Documentation", subcategory: "Prescriptive Checklist", bucket: "A_we_fix",
    ask: "the agency's prescriptive solar checklist, completed and submitted with the plans",
    re: /\bprescriptive\b[^.;]{0,40}?\b(?:check\s*-?\s*lists?|worksheets?)\b|\b(?:solar|pv|photovoltaic)\b[^.;]{0,25}?\bcheck\s*-?\s*lists?\b/i,
  },
  {
    topic: "snow-load", category: "Structural", subcategory: "Design Loads", bucket: "B_designer_fix",
    ask: "the design snow load for the site's location, stated at or above what the agency requires",
    re: /\bsnow\s+loads?\b|\bground\s+snow\b/i,
  },
  {
    topic: "wind-load", category: "Structural", subcategory: "Design Loads", bucket: "B_designer_fix",
    ask: "the design wind speed and exposure category for the site's location",
    re: /\bwind\s+(?:speeds?|loads?|exposure)\b|\bexposure\s+(?:category\s+)?[bcd]\b/i,
  },
  {
    topic: "fire-pathway", category: "Design", subcategory: "Fire Pathway", bucket: "B_designer_fix",
    ask: "fire access pathways and ridge setbacks drawn on the roof plan",
    re: /\bfire\s+(?:access\s+)?(?:pathways?|setbacks?|clearances?)\b|\bpathways?\b|\bridge\s+setbacks?\b/i,
  },
  {
    topic: "attachment-spacing", category: "Structural", subcategory: "Attachments", bucket: "B_designer_fix",
    ask: "roof attachment spacing and rail cantilever within the racking manufacturer's limits",
    re: /\battachments?\s+spacing\b|\bspacing\s+(?:of\s+(?:the\s+)?)?(?:roof\s+)?(?:attachments?|mounts?|standoffs?)\b|\b(?:attachments?|mounts?|standoffs?)\b[^.;]{0,30}?\bspac(?:ing|ed)\b|\bcantilevers?\b/i,
  },
  {
    topic: "engineer-letter", category: "Structural", subcategory: "Framing/Engineering", bucket: "B_designer_fix",
    ask: "a structural letter or calculations stamped by a licensed engineer",
    re: /\bstructural\s+(?:letter|calc(?:ulation)?s?|analysis|report|evaluation)\b|\bengineer(?:'s|ing)?\s+(?:letter|stamp|seal|report)\b|\bstamped\b|\blicensed\s+(?:professional\s+)?engineer\b/i,
  },
  {
    topic: "one-line", category: "Electrical", subcategory: "One-Line / SLD", bucket: "B_designer_fix",
    ask: "a complete one-line (or three-line) electrical diagram",
    re: /\b(?:single|one|three|3)[\s-]line\b|\bsld\b/i,
  },
  {
    topic: "rapid-shutdown", category: "Electrical", subcategory: "Rapid Shutdown", bucket: "B_designer_fix",
    ask: "the rapid-shutdown method and its initiation device",
    re: /\brapid[\s-]?shut[\s-]?down\b/i,
  },
  {
    topic: "labels", category: "Electrical", subcategory: "Labels/Placards", bucket: "B_designer_fix",
    ask: "the PV warning labels and placard schedule",
    re: /\blabels?\b|\blabell?ing\b|\bplacards?\b|\bsignage\b/i,
  },
  {
    topic: "spec-sheets", category: "Documentation", subcategory: "Spec Sheets", bucket: "A_we_fix",
    ask: "manufacturer spec sheets for the modules, inverters and racking",
    re: /\b(?:spec(?:ification)?s?|cut|data)\s+sheets?\b|\bmanufacturer'?s?\s+(?:installation\s+)?(?:instructions|specifications|manuals?)\b/i,
  },
  {
    topic: "site-plan", category: "Documentation", subcategory: "Site/Roof Plan", bucket: "B_designer_fix",
    ask: "a site plan showing the array and the equipment locations",
    re: /\b(?:site|plot)\s+plans?\b/i,
  },
  {
    topic: "interconnection", category: "Electrical", subcategory: "Interconnection", bucket: "B_designer_fix",
    ask: "the busbar (120% rule) or supply-side interconnection calculation",
    re: /\b120\s*%|\bbus\s*-?\s*bars?\b|\bbackfeed(?:ing)?\s+breakers?\b|\b(?:supply|line)[\s-]side\s+(?:connection|tap|interconnection)\b/i,
  },
  {
    topic: "grounding", category: "Electrical", subcategory: "Grounding/Bonding", bucket: "B_designer_fix",
    ask: "grounding and bonding details",
    re: /\bgrounding\b|\bbonding\b/i,
  },
];

// ANOTHER OFFICE FIRST. The office names a sentence can carry, each with our wording of it.
const PREREQUISITE_OFFICES: Array<{ topic: string; office: string; re: RegExp }> = [
  { topic: "zoning", office: "zoning approval", re: /\bzoning\b/i },
  { topic: "planning", office: "planning (land use) approval", re: /\bplanning\b|\bland[\s-]use\b/i },
  { topic: "fire", office: "fire department approval", re: /\bfire\s+(?:department|district|marshal|prevention|authority)\b/i },
  { topic: "health", office: "health department (septic) approval", re: /\bhealth\s+(?:department|district|division)\b|\bseptic\b/i },
  { topic: "public-works", office: "public works (right-of-way) approval", re: /\bpublic\s+works\b|\bright[\s-]of[\s-]way\b|\bencroachment\b/i },
  { topic: "floodplain", office: "floodplain development approval", re: /\bflood\s*plain\b/i },
  { topic: "historic", office: "historic or design review approval", re: /\bhistoric(?:al)?\s+(?:preservation|commission|district|review|landmarks?)\b|\b(?:architectural|design)\s+review\b/i },
  { topic: "electrical", office: "a separate electrical permit", re: /\belectrical\s+(?:permit|division|board|bureau)\b/i },
  { topic: "hoa", office: "homeowners association approval", re: /\bhoa\b|\bhome\s*owners?'?\s+association\b/i },
];
/** The thing obtained from that office. */
const PREREQ_OBTAIN = /\b(?:permits?|approvals?|sign[\s-]?offs?|clearances?|releases?|reviews?|authori[sz]ations?)\b/i;
/** Before this agency acts: "prior to issuance", "before", "first", "until", "pending". */
const PREREQ_FIRST = /\b(?:prior\s+to|before|first|in\s+advance\s+of|ahead\s+of|until|pending)\b/i;

/** Payment talk. A sentence that carries it is read as payment and nothing else (the safe
 *  direction: a payment sentence never becomes a review rule). */
const FEE_SENTENCE = /\bcurrent\s+balance\b|\bbalance\s+(?:due|owed|of|is|=)|\bamount\s+(?:due|owed)\b|\bready\s+for\s+payment\b|\bpayments?\s+(?:is\s+|are\s+)?(?:due|required|received|accepted)\b|\bpay\s+(?:online|the|your|now|by)\b|\bfees?\s+(?:are\s+|is\s+|have\s+been\s+|has\s+been\s+)?(?:due|owed|outstanding|payable|assessed|invoiced|paid)\b|\b(?:plan\s+review|permit|issuance|application|review|re-?review)\s+fees?\b|\binvoice[sd]?\b|\$\s?\d/i;

/** The sentence asks for something or states a deficiency. "revise" / "correct" / "update" count
 *  only as the imperative: "Revised site plan approved" reports a fix, it asks nothing. */
const ASK_CUE = /\b(?:provide|submit|show|revise|missing|required|requires|must|shall|needs?|needed|exceeds?|exceeded|exceeding|does\s+not|doesn'?t|do\s+not|not\s+(?:meet|comply|shown|provided|included|submitted|adequate|sufficient|acceptable|approved|accepted|legible|correct)|insufficient|inadequate|too\s+(?:low|high|small|large|close)|below|less\s+than|incorrect|clarify|add|include|resubmit|indicate|specify|demonstrate|verify|identify)\b|^\s*(?:please\s+)?(?:correct|update)\b/i;
/** The sentence says the thing is fine ("Snow load meets the 30 psf required", "Pathways are
 *  acceptable") — unless it also negates, or opens with an imperative ("Provide engineering that
 *  meets the span table" is an ask). */
const SAYS_FINE = /\b(?:is|are|was|were|has\s+been|have\s+been)\s+(?:now\s+)?(?:approved|acceptable|accepted|compliant|resolved|cleared|satisfied|adequate|sufficient)\b|\b(?:meets|complies\s+with)\b/i;
const NEGATED = /\b(?:not|no|never|exceeds?|exceeded|missing|insufficient|inadequate|too)\b/i;
const IMPERATIVE = /^\s*(?:please\s+)?(?:provide|submit|show|revise|add|include|clarify|indicate|specify|demonstrate|verify|identify|update|correct|resubmit)\b/i;
const saysFine = (s: string): boolean => SAYS_FINE.test(s) && !NEGATED.test(s) && !IMPERATIVE.test(s);

// --- reading a notice ------------------------------------------------------------------------------

/** "Comment:" / "Comments:" / "Review Comment:" / "Plan Review Comments:" at the start of a line.
 *  Anchored: Accela's own application field "Additional Comments:" and an "Inspector Comments:"
 *  line are not a plan reviewer's ask and never match. */
const COMMENT_LABEL = /^[ \t]*(?:(?:plan\s+)?review(?:er)?(?:'s)?\s+)?comments?[ \t]*:[ \t]*(.*)$/i;
/** The next labelled field of the notice ("Status:", "Reviewer:", "Record Number:") ends a comment. */
const NEXT_LABEL = /^[ \t]*[A-Z][A-Za-z#/&'(). -]{0,40}:(?:\s|$)/;
const MAX_COMMENT = 1200;

/** The reviewer comments a notice's text carries, in order (each one label's value, continuation
 *  lines joined). Pure. */
export function noticeCommentsOf(text: string): string[] {
  const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = COMMENT_LABEL.exec(lines[i]);
    if (!m) continue;
    const parts = [m[1].trim()];
    let blanks = 0;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (!line.trim()) {
        // "Comment:" alone on its line, the value after a blank line (HTML mail as text).
        if (!parts.join("").trim() && blanks < 2) { blanks++; continue; }
        break;
      }
      if (COMMENT_LABEL.test(line) || NEXT_LABEL.test(line)) break;
      parts.push(line.trim());
      i = j;
    }
    const value = parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim().slice(0, MAX_COMMENT);
    if (value) out.push(value);
  }
  return out;
}

export interface AgencyAskReading {
  kind: "rule" | "prerequisite";
  topic: string;
}

export type AgencyCommentReading =
  | { kind: "asks"; asks: AgencyAskReading[] }
  | { kind: "fee" }
  | { kind: "unrecognized" }
  | { kind: "nothing" };

function sentencesOf(text: string): string[] {
  return String(text || "")
    .split(/\n+|(?<=[.;!?])\s+(?=[A-Z0-9(])/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/** The vocabulary entry a sentence names FIRST (its subject, usually): one per sentence, so a
 *  sentence about rafter spans that mentions the site plan as where to show them is a rafter-span ask. */
function earliest<T extends { re: RegExp }>(sentence: string, entries: T[]): T | null {
  let best: T | null = null;
  let at = Infinity;
  for (const e of entries) {
    const m = e.re.exec(sentence);
    if (m && m.index < at) { at = m.index; best = e; }
  }
  return best;
}

/** What one comment asks, read sentence by sentence. Pure. */
export function readAgencyComment(comment: string): AgencyCommentReading {
  const asks = new Map<string, AgencyAskReading>();
  let fee = false;
  let asked = false;
  for (const sentence of sentencesOf(comment)) {
    if (FEE_SENTENCE.test(sentence)) { fee = true; continue; }
    const office = earliest(sentence, PREREQUISITE_OFFICES);
    if (office && PREREQ_OBTAIN.test(sentence) && PREREQ_FIRST.test(sentence)) {
      asks.set(`prerequisite|${office.topic}`, { kind: "prerequisite", topic: office.topic });
      continue;
    }
    if (!ASK_CUE.test(sentence) || saysFine(sentence)) continue;
    asked = true;
    const topic = earliest(sentence, RULE_TOPICS);
    if (topic) asks.set(`rule|${topic.topic}`, { kind: "rule", topic: topic.topic });
  }
  if (asks.size) return { kind: "asks", asks: [...asks.values()] };
  if (fee) return { kind: "fee" };
  return asked ? { kind: "unrecognized" } : { kind: "nothing" };
}

// --- which mail teaches ----------------------------------------------------------------------------

/** The gate's own pre-submittal notice (correctionNotice.ts) prints "Comment:" lines: ours, never an agency's. */
const OWN_NOTICE = /\bPRE-SUBMITTAL CORRECTION NOTICE\b|\bNot issued by the AHJ\b/i;

export interface AgencyNoticeInput {
  /** What the importer decided about the message (state, agency, utility, workflow). */
  state: string;
  ahj: string;
  utility?: string;
  workflow?: string;
  /** The raw Date header: the candidate's date. */
  date: string;
  /** The sender is on our or a client's own site (the caller asks noticeSystems.ownSitesOf /
   *  sitesNamedIn, the one answer to "is this mail ours"): never an agency's ask. */
  fromOwnSite?: boolean;
  /** The decoded body; an attached notice's text when bodyFromAttachment (a letter: read whole). */
  body: string;
  bodyFromAttachment?: boolean;
}

interface Agency { state: string; ahj: string; profileKey: string; seenAt: string }

/** An agency name a shared row may carry: the shape noticeSystems.cleanAgency and the mail fee
 *  observations require (3-120 characters, no 3+ digit run, no "@" or "#"), so a record number,
 *  a street number or an address never rides in as the agency. */
function agencyName(name: unknown): string {
  const a = String(name ?? "").replace(/\s+/g, " ").trim();
  return a.length >= 3 && a.length <= 120 && !/\d{3,}/.test(a) && !/[@#]/.test(a) ? a : "";
}

function agencyThatTeaches(input: AgencyNoticeInput, text: string): Agency | null {
  const state = usStateCode(input.state);
  const ahj = agencyName(input.ahj);
  if (!state || !ahj || ahjLooksLikeHostname(ahj)) return null;
  const utility = String(input.utility || "").trim().toLowerCase();
  if (utility && ahj.toLowerCase() === utility) return null;
  // A utility's notice never teaches a permit agency (the tracks never cross, rule 5's shape).
  if (String(input.workflow || "").trim().toLowerCase() === "nem") return null;
  const at = Date.parse(String(input.date || ""));
  if (!Number.isFinite(at)) return null;
  if (OWN_NOTICE.test(text) || input.fromOwnSite) return null;
  return { state, ahj, profileKey: codeProfileKey({ state, ahj }), seenAt: new Date(at).toISOString() };
}

export function emptyAgencyAskTally(): AgencyAskTally {
  return { comments: 0, rules: 0, prerequisites: 0, feeFacts: 0, unrecognized: 0, skipped: 0, rowsWritten: 0 };
}

export function addAgencyAskTally(into: AgencyAskTally, add: AgencyAskTally): AgencyAskTally {
  for (const k of Object.keys(into) as Array<keyof AgencyAskTally>) into[k] += add[k];
  return into;
}

/** Insert the candidate, or widen its first/last seen dates. True when the row was written. */
function upsertCandidate(db: AppDb, agency: Agency, ask: AgencyAskReading): boolean {
  const prior = db.get<{ first_seen_at: string; last_seen_at: string }>(
    "SELECT first_seen_at, last_seen_at FROM agency_review_asks WHERE profile_key = ? AND kind = ? AND topic = ?",
    [agency.profileKey, ask.kind, ask.topic],
  );
  const ts = nowIso();
  if (!prior) {
    db.run(
      `INSERT INTO agency_review_asks (profile_key, state, ahj, kind, topic, confidence, source, first_seen_at, last_seen_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'seeded', 'mail', ?, ?, ?, ?)`,
      [agency.profileKey, agency.state, agency.ahj, ask.kind, ask.topic, agency.seenAt, agency.seenAt, ts, ts],
    );
    return true;
  }
  const first = agency.seenAt < prior.first_seen_at ? agency.seenAt : prior.first_seen_at;
  const last = agency.seenAt > prior.last_seen_at ? agency.seenAt : prior.last_seen_at;
  if (first === prior.first_seen_at && last === prior.last_seen_at) return false;
  db.run(
    "UPDATE agency_review_asks SET first_seen_at = ?, last_seen_at = ?, updated_at = ? WHERE profile_key = ? AND kind = ? AND topic = ?",
    [first, last, ts, agency.profileKey, ask.kind, ask.topic],
  );
  return true;
}

/**
 * Learn one notice's comments: a candidate row per (agency, kind, topic), seeded, dated by the
 * notice. Idempotent (the same notice twice moves no date). dryRun: read and count, write nothing.
 */
export function learnAgencyReviewAsks(db: AppDb, input: AgencyNoticeInput, opts: { dryRun?: boolean } = {}): AgencyAskTally {
  const tally = emptyAgencyAskTally();
  const text = input.bodyFromAttachment ? String(input.body || "") : currentMessageText(input.body);
  const comments = noticeCommentsOf(text);
  if (!comments.length) return tally;
  const agency = agencyThatTeaches(input, text);
  if (!agency) { tally.skipped = comments.length; return tally; }
  tally.comments = comments.length;
  const found = new Map<string, AgencyAskReading>();
  for (const comment of comments) {
    const reading = readAgencyComment(comment);
    if (reading.kind === "fee") tally.feeFacts++;
    else if (reading.kind === "unrecognized") tally.unrecognized++;
    else if (reading.kind === "asks") {
      for (const ask of reading.asks) {
        if (ask.kind === "rule") tally.rules++;
        else tally.prerequisites++;
        found.set(`${ask.kind}|${ask.topic}`, ask);
      }
    }
  }
  if (!opts.dryRun) for (const ask of found.values()) if (upsertCandidate(db, agency, ask)) tally.rowsWritten++;
  return tally;
}

// --- reading the candidates back -----------------------------------------------------------------

type Row = Record<string, unknown>;
const txt = (v: unknown): string => (v == null ? "" : String(v));

/** A row as the gate reads it, the vocabulary supplying the wording; null when its topic is no
 *  longer in the vocabulary (an entry removed is a candidate retired, never shown as raw id). */
export function agencyAskFromRow(row: Row): AgencyReviewAsk | null {
  const kind: AgencyReviewAsk["kind"] | null = txt(row.kind) === "prerequisite" ? "prerequisite" : txt(row.kind) === "rule" ? "rule" : null;
  if (!kind) return null;
  const base = { profileKey: txt(row.profile_key), state: txt(row.state), ahj: txt(row.ahj), kind, topic: txt(row.topic), confidence: "seeded" as const, firstSeenAt: txt(row.first_seen_at), lastSeenAt: txt(row.last_seen_at) };
  if (kind === "rule") {
    const t = RULE_TOPICS.find((x) => x.topic === base.topic);
    return t ? { ...base, category: t.category, subcategory: t.subcategory, bucket: t.bucket, ask: t.ask } : null;
  }
  const o = PREREQUISITE_OFFICES.find((x) => x.topic === base.topic);
  return o ? { ...base, category: "Process", subcategory: "Other office first", bucket: "A_we_fix", ask: `${o.office} before this agency issues the permit` } : null;
}

/**
 * The candidates of ONE agency. Never fuzzy, like listApprovedReviewRules: the exact profile key,
 * or the SAME jurisdiction under another label (sameJurisdictionName) in the same state. Read-only
 * (resolveEffectiveCodeContext runs on page-load paths that write nothing).
 */
export function listAgencyReviewAsks(db: AppDb, state: string, ahj: string): AgencyReviewAsk[] {
  const st = usStateCode(state);
  const name = String(ahj || "").trim();
  if (!st || !name) return [];
  const key = codeProfileKey({ state: st, ahj: name });
  return db
    .query<Row>("SELECT * FROM agency_review_asks WHERE state = ? ORDER BY kind DESC, last_seen_at DESC, topic", [st])
    .filter((row) => txt(row.profile_key) === key || sameJurisdictionName(name, txt(row.ahj), st))
    .map(agencyAskFromRow)
    .filter((a): a is AgencyReviewAsk => a !== null);
}

// --- the gate's note -------------------------------------------------------------------------------

const MAX_SHOWN = 8;
const day = (iso: string): string => iso.slice(0, 10);
const seen = (a: AgencyReviewAsk): string => (day(a.firstSeenAt) === day(a.lastSeenAt) ? day(a.lastSeenAt) : `${day(a.firstSeenAt)} to ${day(a.lastSeenAt)}`);

/**
 * "This agency has asked for these before": ONE callout listing the agency's candidates. Never a
 * blocker or a warning, never compared with the plan, never worded as something this plan lacks —
 * the agency asked it of earlier applications, by mail, and no person has confirmed it. Pure over
 * the context (resolveEffectiveCodeContext loads `agencyAsks`).
 */
export function evaluateAgencyAskFindings(ctx: EffectiveCodeContext): ReviewerFinding[] {
  const asks = ctx.agencyAsks ?? [];
  if (!asks.length) return [];
  const who = ctx.ahj || asks[0].ahj;
  const rules = asks.filter((a) => a.kind === "rule");
  const first = asks.filter((a) => a.kind === "prerequisite");
  const list = (xs: AgencyReviewAsk[]): string => {
    const shown = xs.slice(0, MAX_SHOWN).map((a) => `${a.ask} (${seen(a)})`).join("; ");
    return xs.length > MAX_SHOWN ? `${shown}; and ${xs.length - MAX_SHOWN} more` : shown;
  };
  const parts: string[] = [];
  if (rules.length) parts.push(`${who} has asked earlier applications for: ${list(rules)}.`);
  if (first.length) parts.push(`${who} has required first: ${list(first)}.`);
  const firstSeen = asks.map((a) => a.firstSeenAt).sort()[0] ?? "";
  const lastSeen = asks.map((a) => a.lastSeenAt).sort().slice(-1)[0] ?? "";
  return [{
    id: AGENCY_ASKED_BEFORE_ID,
    severity: "callout",
    category: "ahj_profile",
    title: "This agency has asked for these before",
    message: `${parts.join(" ")} Learned from the review comments in ${who}'s notices (agency mail, dates shown). `
      + "Seeded, not a rule: not compared with this plan, and no person has confirmed it.",
    cityFeedback: "",
    designTeamAction: "",
    evidenceNeeded: [],
    codeReferences: [],
    installerCallout: false,
    // ITS OWN EVIDENCE: what is on file about the agency, never a reading of this plan. Without it the
    // engine attaches a generic absence check (reviewerEngine.attachEvidence), and the pre-submittal
    // correction notice prints an absence check as "Not shown in the submitted package." — an ask
    // the agency made of OTHER jobs is not something this plan lacks.
    evidenceStatus: "profile",
    evidenceFound: [{
      kind: "process_profile",
      label: "Agency's earlier review comments (seeded)",
      source: "Agency mail: the review comments in this agency's notices",
      excerpt: `${asks.length} ask${asks.length === 1 ? "" : "s"} on file for ${who}, from notices dated ${day(firstSeen)}${day(lastSeen) !== day(firstSeen) ? ` to ${day(lastSeen)}` : ""}.`,
      confidence: "low",
      pageHint: "",
      screenshotPath: "",
      verifier: "ahj_profile",
      note: "Learned from agency mail, seeded: not a rule, not compared with this plan, not confirmed by a person.",
    }],
  }];
}
