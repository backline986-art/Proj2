import crypto from "node:crypto";
import { currentMessageText, decodeEncodedWords, decodeMimeBody, mimeAttachments } from "./mimeText";
import fs from "node:fs";
import readline from "node:readline";
import type {
  AgencyAskTally,
  AhjProcessProfile,
  CitedFact,
  CommonCorrectionPattern,
  CorrectionBucket,
  KnowledgeSource,
  MboxEmailBucket,
  MboxExtractedLearningRecord,
  MboxKnowledgeImportResult,
  PermitStatusCheck,
  AhjResearchResult,
  UtilityResearchResult,
  PermitProcessLookup,
  PermitProcessPermitAnswer,
  PermitUtilityKnowledgeProfile,
  ProjectRecord,
  ProjectStatus,
} from "../../shared/src/types";
import { classifyCorrection, humanizeEnum, type CorrectionClassification } from "./corrections";
import type { AppDb } from "./db";
import { DEFAULT_ORG_ID } from "./db";
import { id } from "./ids";
import { asJson, bool, parseJson, text } from "./json";
import { FALLBACK_PROFILE_IDS, findApplicationProfile } from "./applicationDocs";
import { citedFilingMethodFor, classifyChannelWords, getPermitProcessLookup, isStatewidePortalUrl, permitProcessKey, savePermitProcessLookup, UNCITED_FILING_METHOD } from "./permitProcess";
import { usStateCode } from "./permitPath";
import { enrichMboxLearningWithLlm, stripUrlsFromModelMemory } from "./llm";
import { allAhjProcessProfiles, findAhjProcessProfile, jurisdictionNameRelation } from "./processProfiles";
import { hasMpuScope } from "./serviceScope";
import { nowIso } from "./time";
import { logger } from "./logger";
import { STOP_NOTICE_LABELS, acknowledgesRequestedInformation, stopNoticeOf, type StopNoticeKind } from "./permitMonitor";
import { inferPlatform, isRecognizedPlatform, looksLikeBareUrl } from "./portalPlatformRules";
import { isInformationalPageUrl, isUtilityPlatformUrl, portalHostOf, recipeDisciplineForTrack } from "./portalChannel";
import { parsePortalRequiredUpload, portalRequiredUploadLine, requirementSlots } from "./requirementSlots";
import { addressDomains, bodyOnlyPointsToAttachment, buildSenderPrefilter, dateInWindow, messagePassesSenderPrefilter, pdfAttachmentText, senderDomainPasses, windowBound, type SenderPrefilter } from "./mboxNotice";
import { HttpError } from "./httpError";
import { pickAliasKey, utilityAliasNames } from "./utilityKey";
import { foreignKnownTenant, knownPowerClerkPortalFor, knownPowerClerkUtility, knownTenantOwner, pacifiCorpBrand, provablyDifferentUtility, sameUtilityEntity, utilityIdentityOf, type UtilityIdentity } from "./utilityIdentity";
import { SECRET_DIGIT_CLASS, SECRET_SEPARATOR_DASHES, SECRET_SEPARATOR_INVISIBLE } from "../../shared/src/portalSafety";
import { addAuditLog } from "./audit";
import { projectClassHoldReason } from "./projectClassHold";

type Row = Record<string, unknown>;

interface KnowledgeFacts {
  state?: string;
  ahj?: string;
  utility?: string;
  portalName?: string;
  portalUrl?: string;
  portalPlatform?: string;
  submissionMethod?: string;
  requiredDocuments?: string[];
  timelineNote?: string;
  correction?: {
    bucket: CorrectionBucket;
    rootCause: string;
    requiredAction: string;
    sample: string;
  };
  sources?: KnowledgeSource[];
  notes?: string;
  confidence?: PermitUtilityKnowledgeProfile["confidence"];
  /** Set ONLY by the three human-verification writers (saveVerifiedAhjProfile,
   *  saveVerifiedUtilityProfile, the operator-ruling seeder). A write carrying it is
   *  itself verified: it may overwrite a verified row, and it stamps verified_at. */
  verifiedAt?: string;
  verifiedBy?: string;
}

interface KnowledgeEventInput {
  projectId?: string | null;
  eventType: string;
  details?: Record<string, unknown>;
}

function clean(value: unknown): string {
  return text(value).replace(/\s+/g, " ").trim();
}

function titleCase(value: string): string {
  return clean(value)
    .toLowerCase()
    .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

function normalize(value: unknown): string {
  return clean(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() || "unknown";
}

function profileKey(input: { state?: string; ahj?: string; utility?: string }): string {
  return [normalize(input.state), normalize(input.ahj), normalize(input.utility)].join("|");
}

export function knowledgeProfileKey(input: { state?: string; ahj?: string; utility?: string }): string {
  return profileKey(input);
}

/**
 * THIS UTILITY'S OWN KB ROW (utility-wide: no AHJ) in this state, under ANY of its spellings (#647):
 * the alias group's state-pinned keys (utilityAliasNames — data, state-scoped), a row a person
 * verified first, then the job's own spelling's, then a sibling's (pickAliasKey, the one rule the
 * filing lookups use too). With no alias group this is exactly the job's own key. Read-only.
 */
export function utilityKnowledgeRow(db: AppDb, state: string | undefined, utility: string | undefined): Row | null {
  const names = utilityAliasNames(state, utility);
  if (!names.length) return null;
  const keys = [...new Set(names.map((n) => profileKey({ state, ahj: "", utility: n })))];
  const rows = keys.length < 2
    ? [db.get<Row>("SELECT * FROM permit_utility_knowledge WHERE profile_key = ?", [keys[0]])].filter((r): r is Row => Boolean(r))
    : db.query<Row>(`SELECT * FROM permit_utility_knowledge WHERE profile_key IN (${keys.map(() => "?").join(", ")})`, keys);
  const key = pickAliasKey(keys, rows.map((r) => ({ key: text(r.profile_key), verified: isVerifiedKnowledge(r) })));
  return rows.find((r) => text(r.profile_key) === key) ?? null;
}

// A CREDENTIAL TYPED INTO A SHARED TABLE REACHES EVERY TENANT, AND THEN THE MODEL.
//
// Found on 2026-09-12 by decrypting the credential store and hunting the plaintext on disk:
// FOUR permit_utility_knowledge rows carried a real stored secret in their notes —
//     "Sec- Q: <security answer>"                  (md|aaco md)
//     "permit@<company>.com Walmart<password>"      (wa|wa portal)
// plus two more under Sacramento. permit_utility_knowledge is one of the tables CLAUDE.md
// shares across tenants ON PURPOSE, so those were readable by every customer of the system.
//
// Worse, the notes are not inert. knowledgeResearchHint puts up to 700 characters of them into
// the `knownContext` that ahjFormAuto hands to llm.findAhjFormUrl, and autoLearn's KB block
// puts up to 900 into the learner prompt. So a password pasted here went to a language model —
// against §6 of the onboarding guide ("never displayed, printed or passed to a language model")
// and against hard rule 2.
//
// The rows have been redacted. This is the part that stops it coming back: the guard sits at
// the ONE place every writer's notes pass through — imports, research, human patches and the
// learner all route through noteSegments — so no caller has to remember. A dropped segment is
// logged, never silently swallowed, because an operator who typed something useful alongside a
// password needs to know which half went.
// TWO NARROW TESTS, NOT ONE BROAD ONE. The first attempt joined three patterns with "|" and one
// of them carried its own top-level alternation (`...\d|\d\S*[A-Za-z]`), which leaked out and made
// the whole regex match "a digit followed by a letter" — every kVA bracket and fee amount in the
// knowledge base. Separate predicates cannot do that to each other.
//
// A LABEL, with its value. "Sec- Q:" is the real row's wording, so the label side tolerates the
// abbreviation and the stray hyphen.
const CREDENTIAL_LABEL =
  /\b(pass(word|wd|phrase)?|pwd|sec(urity)?\s*[-–—]?\s*(q(uestion)?|a(nswer)?)|secret\s*[qa]|login\s*(pw|pass)|pin|passcode|otp|totp|mfa\s*(seed|secret))\b\s*[:=]/i;

// AN EMAIL FOLLOWED BY A PASSWORD-SHAPED TOKEN, which is how the Washington row read:
// "permit@<company>.com Walmart<secret>". The lookaheads keep this off ordinary prose: requiring
// lower AND upper AND a digit in the same token means "Contact permits@city.gov regarding
// corrections" does not trip it, while a real password almost always does. A password of all one
// case slips through, and that is the accepted cost of not refusing half the notes anyone writes
// about a portal contact address.
const USER_PASS_PAIR =
  /[\w.+-]+@[\w-]+\.[a-z]{2,}\s+(?=\S{6,})(?=\S*[a-z])(?=\S*[A-Z])(?=\S*\d)\S+/;

// A LOGIN HANDLE AND ITS PASSWORD, NOTHING ELSE (leak sweep company-leak-5, 2026-09-28). A shared
// row carried "<Handle> & <password>" — no label, no email — and neither test above saw it. Both
// shapes below are anchored to the WHOLE segment (an optional short "Accela login:" label first),
// so prose never matches: the second token must be one unbroken token of 6+ characters with no
// parentheses (a fee line's "(5-15kVA)" has them).
//   "<handle> & <secret>": the secret carries a letter AND a digit or a password symbol, and is not
//     an email ("Contact & permits@city.gov" is a contact; "Solar & Battery-Storage" is a scope).
//   "<handle> <secret>": the handle looks like a login (CamelCase, a digit, "_" or "."), the secret
//     is lower + upper + digit — "Model IQ8Plus-72" is a model line, not a login.
const HANDLE_AMP_SECRET =
  /^\s*(?:[^:|]{1,40}:\s*)?[A-Za-z][\w.@+-]{2,63}\s*&\s*(?![\w.+-]+@[\w-]+\.[\w.-]+\s*$)(?=[^\s()]{6,}\s*$)(?=[^\s()]*[A-Za-z])(?=[^\s()]*[\d!#$%^&*?~+=@])[^\s()]+\s*$/;
const HANDLE_SPACE_SECRET =
  /^\s*(?:[^:|]{1,40}:\s*)?(?=[A-Za-z][\w.+-]*(?:[a-z][A-Z]|\d|_|\.))[A-Za-z][\w.+-]{2,63}\s+(?=[^\s()]{6,}\s*$)(?=[^\s()]*[a-z])(?=[^\s()]*[A-Z])(?=[^\s()]*\d)[^\s()]+\s*$/;

/** True when a note segment looks like it carries a credential rather than portal knowledge. */
export function looksLikeCredentialNote(segment: string): boolean {
  const s = String(segment ?? "");
  return CREDENTIAL_LABEL.test(s) || USER_PASS_PAIR.test(s) || HANDLE_AMP_SECRET.test(s) || HANDLE_SPACE_SECRET.test(s);
}

/** A shared row's notes as ANY reader is served them: every credential-shaped segment
 *  (looksLikeCredentialNote — the write guard's own predicate) dropped. Byte-identical when clean. */
export function servedKnowledgeNotes(notes: string): string {
  const raw = String(notes ?? "");
  if (!raw) return raw;
  const segs = raw.split(" | ");
  if (!segs.some((seg) => looksLikeCredentialNote(seg.trim()))) return raw;
  return segs.filter((seg) => !looksLikeCredentialNote(seg.trim())).join(" | ");
}

/**
 * THE ONE-TIME CLEANUP OF A CREDENTIAL ALREADY SITTING IN A SHARED NOTE (migration v42, forms skeptic
 * K1 — rule 2). The write guard (noteSegments) only runs when a row is written, so a row seeded before
 * it — one unverified row carried a plaintext "<handle> & <password>" pair — kept it in the shared
 * knowledge base every org can read. Drops the credential-shaped segments from UNVERIFIED rows only:
 * a human-verified row is never auto-rewritten (rule 3, isVerifiedKnowledge) — its notes are filtered
 * when served (servedKnowledgeNotes) and it is counted for the operator. Never logs a segment or a
 * row's text. Idempotent.
 */
export function purgeCredentialNoteSegments(db: AppDb): { cleaned: string[]; keptVerified: string[] } {
  const cleaned: string[] = [];
  const keptVerified: string[] = [];
  const rows = db.query<{ id: string; notes: string | null; verified_at: string | null }>(
    "SELECT id, notes, verified_at FROM permit_utility_knowledge WHERE notes IS NOT NULL AND notes <> ''");
  for (const row of rows) {
    const notes = String(row.notes ?? "");
    const next = servedKnowledgeNotes(notes);
    if (next === notes) continue;
    if (isVerifiedKnowledge(row)) { keptVerified.push(row.id); continue; }
    db.run("UPDATE permit_utility_knowledge SET notes = ? WHERE id = ?", [next, row.id]);
    cleaned.push(row.id);
  }
  return { cleaned, keptVerified };
}

// ---------------------------------------------------------------------------------------------
// WHAT A LEARN PLANNER MAY READ FROM A SHARED NOTE (leak sweep company-leak-5). The KB is shared
// across every company on purpose — but its notes were written from ONE company's sheets, and they
// carry that company's facts: "Operator credential stored for this portal.", its login usernames and
// emails, its licence numbers ("metro license # <n>"). Handed to another company's learn planner as
// AHJ context, the planner could type the first company's licence into the second company's filing,
// and a login pair reached the model (hard rule 2). The row stays as it is (shared knowledge, and
// rule 3 for verified rows); what leaves for the model is filtered here, segment by segment.
// ---------------------------------------------------------------------------------------------
const LOGIN_FACT = /\bcredentials?\b[^|]{0,40}\b(stored|on file|saved)\b|«pw»|\b(user\s*-?\s*name|user\s*id|log\s*-?\s*in|logon|sign\s*-?\s*in|pw|pwd|password|pass)\s*[:=]/i;
/** A login label directly followed by the email it logs in with ("User name <email>", "Login - <email>").
 *  Never the bare word: "…/Login/Index" in a portal URL and "only the login differs per AHJ" are knowledge. */
const LOGIN_EMAIL = /\b(user\s*-?\s*name|username|user\s*id|log\s*-?\s*in|logon|sign\s*-?\s*in)\s*(?:[:=-]\s*|\s+(?:is\s+)?)[\w.+-]+@[\w-]+\.[a-z]{2,}/i;
/** "<handle> & <email>" — a username paired with the login email, the whole segment. */
const HANDLE_AMP_EMAIL = /^\s*(?:[^:|]{1,40}:\s*)?[A-Za-z][\w.+-]{2,63}\s*&\s*[\w.+-]+@[\w-]+\.[\w.-]+\s*$/;
/** A licence / registration NUMBER after its label ("metro license # 12345", "CCB# 123456",
 *  "License No. C1234"). The label stays (the AHJ asks for that licence); the number is the
 *  job's company's own and comes from the job's client, never from a shared note. */
const LICENCE_NUMBER = /\b((?:licen[cs]e|lic\.|registration|reg\.?|ccb|cslb|hic)\s*(?:no\.?|number|num\.?|#)?\s*[:#]?\s*)([A-Z]{0,4}-?\d{3,}[A-Z]?)\b/gi;

/** One shared note segment is another company's fact (a login, a stored credential) — never sent to a model. */
export function isCompanyLoginSegment(segment: string): boolean {
  const s = String(segment ?? "");
  return looksLikeCredentialNote(s) || LOGIN_FACT.test(s) || HANDLE_AMP_EMAIL.test(s) || LOGIN_EMAIL.test(s);
}

/** A licence / registration number in shared prose, replaced by a pointer to the job's own company
 *  (the label stays — the AHJ asking for that licence is knowledge; the number is one company's). */
export function redactLicenceNumbers(text: string): string {
  return String(text ?? "").replace(LICENCE_NUMBER, (_m, label: string) => `${label}[the job's company's own number]`);
}

/** The shared notes as a learn planner may read them: credential / login segments dropped, licence
 *  numbers replaced by a pointer to the job's own company. " | "-joined segments in, the same out. */
export function learnSafeNotes(notes: string): string {
  return String(notes ?? "")
    .split(" | ")
    .map((seg) => seg.trim())
    .filter((seg) => seg && !isCompanyLoginSegment(seg))
    .map((seg) => redactLicenceNumbers(seg))
    .join(" | ");
}

// Notes are stored as " | "-joined segments. Split before merging so dedupe
// compares SEGMENTS — merging the whole blob as one item re-appends the same
// seed sentence on every startup/learn event (the runaway-notes bug).
function noteSegments(value: unknown): string[] {
  const kept: string[] = [];
  for (const seg of clean(value).split(" | ").map((s) => s.trim()).filter(Boolean)) {
    if (looksLikeCredentialNote(seg)) {
      // Never log the segment itself — that would move the secret into the log file, which is
      // the same mistake one layer along.
      logger.warn("kb", "refused a knowledge note that looks like a credential", { chars: seg.length });
      continue;
    }
    kept.push(seg);
  }
  return kept;
}

// THE PLATFORM SENTENCE IS ONE SEGMENT, WRITTEN ONCE (issue #15). A researched card read "reuse
// existing PowerClerk (Clean Power Research) — PNM uses PowerClerk for … automation; only the entry
// URL and login differ (reuse existing PowerClerk … automation; …)": the model answered portalPlatform
// with the reuse sentence itself (the research prompt and the KB hint both say it), the saver wrapped
// its template around that, and because the sentence sat INSIDE the one research blob, a re-research
// that worded anything differently kept a second blob with a second sentence. Now the researched
// savers store only the platform's LABEL and write the sentence as its own segment, and a new one
// replaces the old on an unverified row (mergeNoteSegments).
const RESEARCHED_PLATFORM_SEGMENT = /^Portal platform: [\s\S]*reuse existing/i;
// The same sentence inside a pre-#15 research blob; non-greedy to the template's own ending, which a
// nested copy (the live shape) carries only once with its closing ")." .
const EMBEDDED_PLATFORM_SENTENCE = /\s*Portal platform: [\s\S]*?differ per (?:AHJ|utility)\)\./gi;

/** The platform's NAME out of whatever research returned: no "Portal platform:" prefix, nothing from
 *  "reuse existing" on, no explanatory clause after a dash or semicolon. "Tyler EnerGov" stays as is. */
export function portalPlatformLabel(raw: unknown): string {
  let s = clean(raw).replace(/^portal platform:\s*/i, "");
  const reuse = s.search(/reuse existing/i);
  if (reuse >= 0) s = s.slice(0, reuse);
  s = s.split(/\s+[—–]\s+|;/)[0];
  if (s.lastIndexOf("(") > s.lastIndexOf(")")) s = s.slice(0, s.lastIndexOf("("));
  return s.replace(/[\s,.;:—–-]+$/, "").trim();
}

/** Merge note segments (dedupe by segment, cap 40). An incoming researched platform sentence
 *  replaces the row's earlier ones — standalone, or inside a legacy research blob — unless the row
 *  is human-verified (rule 3), where the person's own platform sentence stands and research adds
 *  none when one is already there. */
function mergeNoteSegments(currentNotes: unknown, incomingNotes: unknown, humanVerified: boolean): string {
  let current = noteSegments(currentNotes);
  let incoming = noteSegments(incomingNotes);
  if (incoming.some((seg) => RESEARCHED_PLATFORM_SEGMENT.test(seg))) {
    if (humanVerified) {
      if (/Portal platform:/i.test(current.join(" | "))) incoming = incoming.filter((seg) => !RESEARCHED_PLATFORM_SEGMENT.test(seg));
    } else {
      current = current
        .filter((seg) => !RESEARCHED_PLATFORM_SEGMENT.test(seg))
        .map((seg) => (/^AI-researched/i.test(seg) ? seg.replace(EMBEDDED_PLATFORM_SENTENCE, "").trim() : seg));
    }
  }
  return mergeUnique(current, incoming, 40).join(" | ");
}

function mergeUnique(existing: string[], incoming: string[], limit = 80): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of [...existing, ...incoming].map(clean).filter(Boolean)) {
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

function sourceKey(source: KnowledgeSource): string {
  return `${source.sourceType}|${source.label}|${source.url}`.toLowerCase();
}

function mergeSources(existing: KnowledgeSource[], incoming: KnowledgeSource[]): KnowledgeSource[] {
  const map = new Map<string, KnowledgeSource>();
  for (const source of [...existing, ...incoming]) {
    if (!source.label && !source.url) continue;
    map.set(sourceKey(source), source);
  }
  return [...map.values()].slice(0, 40);
}

// A LABEL, NEVER A LOCK. This used to return "mixed" whenever a seeded row met a learned
// write -- and every rule-3 check read "mixed" as "a person verified this", so an automatic
// merge locked 25 production rows against correction and re-import. Seeded + learned is now
// "learned" (it has real evidence behind it, and nobody checked it). "mixed" survives only
// where a verified writer put it, or on a legacy row that already carries it; either way
// nothing reads it as verification -- isVerifiedKnowledge() reads verified_at.
function confidenceFrom(existing: string, incoming?: PermitUtilityKnowledgeProfile["confidence"]): PermitUtilityKnowledgeProfile["confidence"] {
  if (existing === "mixed" || incoming === "mixed") return "mixed";
  if (existing === "learned" || incoming === "learned") return "learned";
  return incoming || (existing as PermitUtilityKnowledgeProfile["confidence"]) || "seeded";
}

/**
 * HARD RULE 3's one question: did a PERSON verify this shared knowledge row?
 *
 * True only when verified_at is set -- by a human-verification writer, or by the v30
 * backfill from recorded human-verification events. NOT confidence === "mixed", which an
 * automatic seeded+learned merge also produced. Every rule-3 check (the learn-path scalar
 * lock, the reference-import skip, the dead-link auto-replace, the fuzzy tie-break, the
 * maintenance scripts) calls this, so they cannot drift apart again. Accepts a mapped
 * profile (verifiedAt) or a raw row (verified_at).
 */
export function isVerifiedKnowledge(row: { verifiedAt?: unknown; verified_at?: unknown } | null | undefined): boolean {
  if (!row) return false;
  return text(row.verifiedAt ?? row.verified_at).trim() !== "";
}

/**
 * IS THIS NAME A JURISDICTION THE SHARED KB KNOWS ON SOMEONE'S AUTHORITY — a human-verified row
 * (isVerifiedKnowledge) or one an official / sanitized-reference source wrote. What the product
 * LEARNED never counts: the birth learn (learnFromProject, run right after a project's first QC)
 * writes `<state>|<ahj as typed>|<utility>` for a typo the moment it is saved, and AI research lands
 * under the same key — either would silence the near-miss question on the very next QC run.
 * EXACT key reads only, by state: the fuzzy resolver (knowledgeNameMatchScore) scores
 * "City Of Smonroe" against "Monroe" at 82 by containment and would call the typo known. The
 * utility segment is left open (`state|name|%`; a normalized key holds only [a-z0-9 |]) so a
 * verified row filed under a utility still answers. Read-only.
 */
export function knownKnowledgeName(db: AppDb, state: string, name: string): boolean {
  if (!clean(name)) return false;
  const prefix = `${normalize(state)}|${normalize(name)}|`;
  try {
    for (const row of db.query<Row>("SELECT verified_at, sources_json FROM permit_utility_knowledge WHERE profile_key LIKE ?", [`${prefix}%`])) {
      if (isVerifiedKnowledge(row)) return true;
      const sources = parseJson<KnowledgeSource[]>(text(row.sources_json), []);
      if (sources.some((s) => s && (s.sourceType === "official" || s.sourceType === "sanitized_reference"))) return true;
    }
  } catch { /* table not there yet: not known */ }
  return false;
}

/**
 * THE ONE-TIME CLEANUP OF A KNOWN TENANT WRITTEN AS ANOTHER UTILITY'S PORTAL (migration v41, leak
 * sweep 2026-09-28). The bare /PACIFIC/ and /PGE/ regexes in portalFromProject wrote PacifiCorp's
 * PowerClerk as "Pacific Gas and Electric Company"'s own portal, Portland General's as a CA "PGE"'s,
 * and PacifiCorp's as WA "Pacific County PUD"'s — pooled knowledge, so one project poisoned the row
 * for every tenant. This clears the portal (URL, and the name/platform describing that tenant) from
 * every row carrying pacificorpnetmetering / pgenm whose utility is provably NOT that tenant's owner
 * (utilityIdentity.foreignKnownTenant — the one identity). It also drops the utility-NAMED document
 * lines projectDocs added under the same regexes ("Pacific Power customer generation application",
 * "PGE SLD/site/spec upload package", "PowerClerk interconnection application").
 *
 * NEVER a human-verified row (rule 3, isVerifiedKnowledge). A correct row (Pacific Power in OR/WA/
 * CA/UT/ID/WY, PGE in OR) is not touched. Idempotent; returns what it did.
 */
export function purgeForeignKnownTenantPortals(db: AppDb): { cleared: string[]; docsTrimmed: string[]; keptVerified: string[] } {
  const out = { cleared: [] as string[], docsTrimmed: [] as string[], keptVerified: [] as string[] };
  const FOREIGN_DOC_LINES: Array<{ line: string; owner: "pacificorp" | "portland_general" }> = [
    { line: "Pacific Power customer generation application", owner: "pacificorp" },
    { line: "PGE SLD/site/spec upload package", owner: "portland_general" },
    { line: "PowerClerk interconnection application", owner: "portland_general" },
  ];
  const rows = db.query<Row>(
    `SELECT * FROM permit_utility_knowledge
     WHERE lower(portal_url) LIKE '%powerclerk.com%' OR required_documents_json LIKE '%Pacific Power customer generation application%'
        OR required_documents_json LIKE '%PGE SLD/site/spec upload package%' OR required_documents_json LIKE '%PowerClerk interconnection application%'`,
  );
  const ts = nowIso();
  for (const row of rows) {
    const key = text(row.profile_key);
    const entity = { state: text(row.state), utility: text(row.utility) };
    const url = text(row.portal_url);
    const host = portalHostOf(url);
    const owner = knownTenantOwner(host);
    const foreignPortal = owner ? foreignKnownTenant(host, entity) : null;
    const identity = knownPowerClerkUtility(entity);
    const docs = parseJson<string[]>(text(row.required_documents_json), []);
    const keptDocs = docs.filter((d) => {
      const hit = FOREIGN_DOC_LINES.find((f) => f.line.toLowerCase() === String(d).trim().toLowerCase());
      return !hit || hit.owner === identity;
    });
    const trimDocs = keptDocs.length !== docs.length;
    if (!foreignPortal && !trimDocs) continue;
    if (isVerifiedKnowledge(row)) { out.keptVerified.push(key); continue; }
    if (foreignPortal) {
      const portalName = text(row.portal_name);
      const platform = text(row.portal_platform);
      db.run(
        "UPDATE permit_utility_knowledge SET portal_url = '', portal_name = ?, portal_platform = ?, updated_at = ? WHERE profile_key = ?",
        [
          /powerclerk|(?:pacific|rocky mountain) power customer generation/i.test(portalName) ? "" : portalName,
          /powerclerk/i.test(platform) ? "" : platform,
          ts, key,
        ],
      );
      out.cleared.push(key);
    }
    if (trimDocs) {
      db.run("UPDATE permit_utility_knowledge SET required_documents_json = ?, updated_at = ? WHERE profile_key = ?", [asJson(keptDocs), ts, key]);
      out.docsTrimmed.push(key);
    }
  }
  return out;
}

function correctionSignature(correction: KnowledgeFacts["correction"]): string {
  if (!correction) return "";
  return normalize(`${correction.bucket} ${correction.rootCause} ${correction.requiredAction}`);
}

// A digit run grouped by spaces/tabs, any dash (\p{Dash}: ASCII, U+2010-2015, minus, the small and
// fullwidth hyphen-minus...), any invisible format character (\p{Cf}: a soft hyphen, a zero-width
// space), "#", a dot with a digit straight after it, or a single line break — the dash and format
// sets are the shared ones redactSecretValues and wordingNamesProject read (portalSafety, #292),
// never a hand copy; "/" stays out ("120/240 V" is a service voltage). Fullwidth digits and
// "＃"/"．" count as their ASCII forms. Identifier-shaped once it holds 5+ digits:
// "80 000 1234", "1234-5678-90", "SA# 1234 5678", a bare "8000012345", or a number a line wrap
// split ("1234\n5678": clean() rejoins it afterwards). NOT a separator: a sentence-ending ". ",
// or a line break into a list item (a numbered letter's "2." must not join the line above it).
// Applied after the phone rule so a phone keeps its own tag.
const GROUPED_DIGITS = new RegExp(
  `(?<!${SECRET_DIGIT_CLASS})${SECRET_DIGIT_CLASS}+(?:(?:[ \\t${SECRET_SEPARATOR_DASHES}${SECRET_SEPARATOR_INVISIBLE}#\\uFF03]|[.\\uFF0E](?=${SECRET_DIGIT_CLASS})|\\n(?!\\d{1,3}[.)](?:\\s|$)))+${SECRET_DIGIT_CLASS}+)*(?!${SECRET_DIGIT_CLASS})`,
  "gu",
);
// ...unless EVERY whitespace-separated chunk of the run is a shape a reviewer must still read: a
// plausible date ("2026-10-08", "10.08.2026" — a 19xx/20xx year, month 1-12, day 1-31, one
// separator), a code section ("690.12", "R324.6.1" — its letter is outside the run; no leading
// zero, at most 7 digits, so "1234.567" is not one) or a dash-joined pair of them
// ("690.12-690.15"), an edition ("1547-2018"; at most a 4-digit head, so "Meter 12345-2018" is
// not one) or a bare year ("690.12 2023"). Or every chunk but the last is a date / section /
// edition or a bare year, at least one of them not a year, and the last is a 1-2 digit count or
// hour: "2026-10-08 10:30 AM", "NEC 690.12 2 disconnects", "IEEE 1547-2018 2 inverters",
// "NEC 690.12 2023" before a list item's "2.".
const READABLE_DATE = /^(?:(?:19|20)\d{2}([-.])(?:0?[1-9]|1[0-2])\1(?:0?[1-9]|[12]\d|3[01])|(?:0?[1-9]|1[0-2])([-.])(?:0?[1-9]|[12]\d|3[01])\2(?:(?:19|20)\d{2}|\d{2})|(?:0?[1-9]|[12]\d|3[01])([-.])(?:0?[1-9]|1[0-2])\3(?:19|20)\d{2})$/;
const READABLE_SECTION = /^(?:[1-9]\d{0,2}\.\d{1,3}(?:\.\d{1,2})*|[1-9]\d{3}(?:\.\d{1,2})+)$/;
const READABLE_EDITION = /^[1-9]\d{1,3}(?:\.\d{1,2})?-(?:19|20)\d{2}$/;
const READABLE_YEAR = /^(?:19|20)\d{2}$/;
const isSection = (chunk: string): boolean => READABLE_SECTION.test(chunk) && chunk.replace(/\D/g, "").length <= 7;
const namedReference = (chunk: string): boolean =>
  READABLE_DATE.test(chunk) || READABLE_EDITION.test(chunk) || isSection(chunk) ||
  (/^[^-]+-[^-]+$/.test(chunk) && chunk.split("-").every(isSection));
// The run's FIRST chunk may also be a standard's number by context: a 3-5 digit head (optionally
// "-19xx/20xx") right after a standards body ("UL 1741", "IEEE 1547", "IEC 61730-2016",
// "NEC 2023"), or a 3-4 digit head right after a rating word ("Max system voltage 1000"). That
// keeps the head readable when the pass after clean() joins it to a list item's number
// ("UL 1741\n4. Provide placards." -> "UL 1741 4."), where the run alone looks exactly like a
// wrapped secret ("Account 4455\n7)"); only the words before it tell them apart.
const STANDARDS_BODY_BEFORE = /\b(?:UL|IEEE|IEC|ANSI|NEC|NFPA|IBC|IRC|IFC|CBC|CRC|CEC|ASCE)\s+$/;
const RATING_WORD_BEFORE = /\b(?:voltage|current|amperage|rating)\s+$/i;
const STANDARD_NUMBER = /^[1-9]\d{2,4}(?:-(?:19|20)\d{2})?$/;
const RATING_NUMBER = /^[1-9]\d{2,3}$/;
const scrubDigitRun = (run: string, offset = 0, whole = ""): string => {
  if (run.replace(/[^0-9\uFF10-\uFF19]/g, "").length < 5) return run;
  const chunks = run.split(/\s+/);
  const before = whole.slice(Math.max(0, offset - 40), offset);
  const citedHead = (STANDARDS_BODY_BEFORE.test(before) && STANDARD_NUMBER.test(chunks[0])) ||
    (RATING_WORD_BEFORE.test(before) && RATING_NUMBER.test(chunks[0]));
  const named = (c: string, i: number): boolean => namedReference(c) || (i === 0 && citedHead);
  const nameOrYear = (c: string, i: number): boolean => named(c, i) || READABLE_YEAR.test(c);
  const last = chunks[chunks.length - 1];
  const lead = chunks.slice(0, -1);
  const readable = chunks.every(nameOrYear) ||
    (lead.length > 0 && /^\d{1,2}$/.test(last) && lead.every(nameOrYear) && lead.some(named));
  return readable ? run : "[number]";
};

// Strip PII (emails, street addresses, identifier-shaped digit runs, phone numbers) from a
// learning/email sample and cap its length. Shared by redactSample/redactEmailText. Scrubs
// BEFORE clean() collapses newlines into spaces (each whitespace run becomes one "\n" or " ",
// so the address and phone rules match exactly what they matched on the collapsed text).
function redact(value: string, maxLen: number): string {
  const lines = text(value).replace(/\s+/g, (ws) => (/[\r\n]/.test(ws) ? "\n" : " "));
  return clean(
    lines
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
      .replace(/\b\d{2,6}\s+[A-Z0-9\s.'-]{3,60}\s+(?:ST|STREET|AVE|AVENUE|RD|ROAD|DR|DRIVE|LN|LANE|CT|COURT|PL|PLACE|WAY|BLVD|CIR|CIRCLE)\b(?:[,\s]+[A-Z\s.'-]{2,40})?/gi, "[address]")
      .replace(/\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b/g, "[phone]")
      .replace(GROUPED_DIGITS, scrubDigitRun),
  )
    // Second pass on the collapsed text: the list-item carve-out above keeps a wrapped secret
    // whose next line is a 1-3 digit tail before "." or ")" ("9535-\n70. Please" would leave
    // "9535- 70." once clean() rejoins it). Now that the line break is a space, the run is whole.
    .replace(GROUPED_DIGITS, scrubDigitRun)
    .slice(0, maxLen);
}

function redactSample(value: string): string {
  return redact(value, 240);
}

export function redactEmailText(value: string): string {
  return redact(value, 6000);
}

/**
 * FREE TEXT BOUND FOR A SHARED ROW (#631). The correction rollup (common_corrections_json) is read by
 * every tenant, and its root cause and required action are free text: a correction typed on the
 * dashboard put a street address and a permit record number there. Before such text reaches a shared
 * row it loses emails, street addresses, phone numbers and identifier-shaped digit runs (redact), record
 * numbers ("BLD-0002", "SOL-25-0007"), a name after a greeting, an honorific or an owner / applicant /
 * customer label, and any name or address the caller knows belongs to the job. A code section, a
 * standard ("IEEE 1547-2018", "UL 1741-SA"), a date or plain advice passes unchanged.
 */
/** Capitalised words after an owner label that name a document or a role, not a person. */
const NOT_A_PERSON_WORD = /^(?:Must|Shall|Should|To|The|A|An|Is|Has|Needs?|Provide|Builder|Authorization|Authorisation|Signature|Letter|Info|Information|Affidavit|Consent|Agreement|Form|Approval|Address|Account|Portal|Packet|Statement|Name|Occupied|Contractor|Copy|Sign|Signed)$/;

export function sharedCorrectionText(value: string, known: { names?: readonly string[]; addresses?: readonly string[] } = {}): string {
  let out = text(value);
  if (!out.trim()) return "";
  for (const raw of [...(known.addresses || []), ...(known.names || [])]) {
    const v = text(raw).split(",")[0].trim();
    if (v.length < 4) continue;
    const pattern = new RegExp(`\\b${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}\\b`, "gi");
    out = out.replace(pattern, (known.addresses || []).includes(raw) ? "[address]" : "[name]");
  }
  // Record numbers first, whole: the digit rule below would leave "BLD-[number]".
  out = out.replace(new RegExp(String.raw`(?<![\w.-])${MBOX_RECORD_TOKEN}(?![\w.-])`, "gi"), (token: string, offset: number, whole: string) =>
    (STANDARDS_BODY_BEFORE.test(whole.slice(Math.max(0, offset - 12), offset)) ? token : "[record]"));
  out = redact(out, 400)
    .replace(/\b(Hi|Hello|Hey|Dear|Attn:?|Attention:?)([ ,]+)((?:(?:Mr|Mrs|Ms|Dr)\.?\s+)?[A-Z][a-z]+(?:\s+[A-Z][a-z'-]+)?)/g, (whole: string, greet: string, sep: string, name: string) =>
      (/^(?:All|Team|Everyone|There|Applicant|Customer|Contractor|Sir|Madam|Permit|Permits|Staff|Reviewer|Inspector)\b/.test(name) ? whole : `${greet}${sep}[name]`))
    .replace(/\b(?:Mr|Mrs|Ms|Dr)\.?\s+[A-Z][a-z'-]+(?:\s+[A-Z][a-z'-]+)?/g, "[name]")
    // "Owner: Jane Roe", "Homeowner Jane Roe": a labelled name. Without a colon only a two-word
    // capitalised name counts, and never a form or document word ("Owner Builder form").
    .replace(/\b((?:[Hh]ome\s*[Oo]wner|[Pp]roperty\s+[Oo]wner|[Oo]wner|[Aa]pplicant|[Cc]ustomer|[Rr]esident)(?:'s)?(?:\s+[Nn]ame)?)(\s*:\s*|\s+)([A-Z][a-z'-]+(?:\s+[A-Z][a-z'-]+){0,2})/g, (whole: string, label: string, sep: string, name: string) => {
      const words = name.split(/\s+/);
      if (words.some((w) => NOT_A_PERSON_WORD.test(w))) return whole;
      if (!sep.includes(":") && words.length !== 2) return whole;
      return `${label}${sep}[name]`;
    });
  return out;
}

export interface ClassifiedMboxMessage {
  sourceSignature: string;
  /** The pre-#277 signature of the same message (mboxSourceSignatures) — dedupe checks both. */
  legacySourceSignature: string;
  sourceLabel: string;
  subject: string;
  from: string;
  date: string;
  rawSearchText: string;
  redactedText: string;
  /** The NEWEST message of the body only (mimeText.currentMessageText: no quoted history, no
   *  signature block), unredacted — read in-process (emailOwesOrWarns), never logged or sent. */
  newestText: string;
  record: MboxExtractedLearningRecord;
  state: string;
  portalName: string;
  /** The In-Reply-To and References headers, raw: a reply to one of our filing emails (#667) is
   *  placed by the Message-ID they carry (filingEmail.filingEmailReplyProject). */
  threadRefs?: string;
  /** From a sender already known to send notices (#498/#473: mboxNotice.senderDomainPasses): its mail
   *  is never dropped unread, at worst it waits in the unmatched queue for a person. */
  knownSender?: boolean;
}

function signatureFor(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

// The mbox message's dedupe signature. Seeded from the body itself (hashed, never stored), not
// from its redacted form, so a change to redact() can never make a re-imported mailbox look new.
// The LEGACY signature is the one written before #277 — the body as redact() read it then. It is
// frozen here (never edit it) and looked up alongside, so a mailbox imported before this change
// is still recognised on re-import instead of duplicating rows and inflating the shared rollup.
function legacyMboxBodySeed(body: string): string {
  return clean(body)
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/\b\d{2,6}\s+[A-Z0-9 .'-]{3,60}\s+(?:ST|STREET|AVE|AVENUE|RD|ROAD|DR|DRIVE|LN|LANE|CT|COURT|PL|PLACE|WAY|BLVD|CIR|CIRCLE)\b(?:[, ]+[A-Z .'-]{2,40})?/gi, "[address]")
    .replace(/\b\d{5,}\b/g, "[number]")
    .replace(/\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b/g, "[phone]")
    .slice(0, 180);
}

function mboxSourceSignatures(sourceLabel: string, subject: string, date: string, body: string): { sourceSignature: string; legacySourceSignature: string } {
  return {
    sourceSignature: signatureFor(`mbox-v2|${sourceLabel}|${subject}|${date}|${clean(body).slice(0, 180)}`),
    legacySourceSignature: signatureFor(`${sourceLabel}|${subject}|${date}|${legacyMboxBodySeed(body)}`),
  };
}

function hashValue(value: string): string {
  return value ? crypto.createHash("sha256").update(clean(value).toLowerCase()).digest("hex").slice(0, 24) : "";
}

/** The mailbox import's address hash of a text (agencyEstimate: a job Keelix timed is not counted
 *  again from its mail). */
export function mboxAddressHash(value: string): string {
  return extractAddressHash(value);
}

function extractAddressHash(value: string): string {
  const match = value.match(/\b\d{2,6}\s+[A-Z0-9 .'-]{3,60}\s+(?:ST|STREET|AVE|AVENUE|RD|ROAD|DR|DRIVE|LN|LANE|CT|COURT|PL|PLACE|WAY|BLVD|CIR|CIRCLE)\b(?:[, ]+[A-Z .'-]{2,40})?/i);
  return match ? hashValue(match[0]) : "";
}

function parserText(project: ProjectRecord): string {
  return [
    project.homeownerName,
    project.projectAddress,
    project.ahj,
    project.utility,
    project.interconnectionMethod,
    text(project.parserSnapshot.moduleMake),
    text(project.parserSnapshot.moduleModel),
    text(project.parserSnapshot.invMake),
    text(project.parserSnapshot.invModel),
    text(project.parserSnapshot.pvMicroMake),
    text(project.parserSnapshot.pvMicroModel),
    text(project.parserSnapshot.batteryMake),
    text(project.parserSnapshot.batteryModel),
    text(project.parserSnapshot.gatewayModel),
    text(project.parserSnapshot.utilityDownloadChecklistText),
    text(project.parserSnapshot.splitPagesText),
    text(project.parserSnapshot.utilityUploadNotesText),
    text(project.parserSnapshot.projectDescriptionText),
  ].join("\n");
}

function tag(value: string): string {
  return normalize(value).replace(/\s+/g, "_");
}

export function extractProjectFeatureTags(project: ProjectRecord): string[] {
  const all = parserText(project);
  const tags = new Set<string>();
  if (project.state) tags.add(`state:${tag(project.state)}`);
  if (project.ahj) tags.add(`ahj:${tag(project.ahj)}`);
  if (project.utility) tags.add(`utility:${tag(project.utility)}`);
  const portal = portalFromProject(project);
  if (portal.portalName) tags.add(`portal:${tag(portal.portalName)}`);
  // The project's utility family by the one state-gated identity (utilityIdentity) — a PG&E job is
  // not the Pacific Power family and must not match PacifiCorp's history.
  const family = knownPowerClerkUtility(project);
  if (family === "pacificorp") tags.add("utility_family:pacific_power");
  if (family === "portland_general") tags.add("utility_family:pge");
  if (/powerwall|tesla/i.test(all)) tags.add("battery:powerwall");
  if (/battery|\bESS\b|backup|encharge|powerwall/i.test(all)) tags.add("scope:ess");
  if (/non.backup|rate saver|self.consumption/i.test(all)) tags.add("ess_mode:non_backup");
  if (/backup|whole.home|critical.load/i.test(all)) tags.add("ess_mode:backup");
  if (/line.side|supply.side|tap/i.test(project.interconnectionMethod + "\n" + all)) tags.add("interco:supply_side");
  if (/load.side|breaker|back.?feed/i.test(project.interconnectionMethod + "\n" + all)) tags.add("interco:load_side");
  if (/ground.mount|ground mounted/i.test(all)) tags.add("mount:ground");
  else tags.add("mount:roof");
  // THE ONE MPU predicate (serviceScope): a "no MSP upgrade" job is not tagged an MPU (#200).
  if (hasMpuScope(project)) tags.add("scope:mpu");
  if (/meter collar|connectder|mmd/i.test(all)) tags.add("scope:meter_adapter");
  if (/trench|underground|811|locate/i.test(all)) tags.add("scope:locates");
  const moduleMake = text(project.parserSnapshot.moduleMake);
  const inverterMake = text(project.parserSnapshot.invMake || project.parserSnapshot.pvMicroMake);
  if (moduleMake) tags.add(`module_make:${tag(moduleMake)}`);
  if (inverterMake) tags.add(`inverter_make:${tag(inverterMake)}`);
  return [...tags].sort();
}

function mergeCorrections(existing: CommonCorrectionPattern[], rawIncoming?: KnowledgeFacts["correction"], at = nowIso()): CommonCorrectionPattern[] {
  if (!rawIncoming) return existing;
  // The shared row gets the scrubbed text only (#631).
  const incoming = { ...rawIncoming, rootCause: sharedCorrectionText(rawIncoming.rootCause), requiredAction: sharedCorrectionText(rawIncoming.requiredAction) };
  const signature = correctionSignature(incoming);
  const found = existing.find((item) => item.signature === signature);
  // NO SAMPLE on the shared rollup. A raw correction excerpt can name the homeowner or a
  // co-customer, and this JSON is served to every tenant; the excerpt stays in the
  // org-scoped historical_failure_examples row only.
  if (found) {
    found.count += 1;
    found.lastSeenAt = at;
  } else {
    existing.push({
      signature,
      bucket: incoming.bucket,
      rootCause: incoming.rootCause,
      requiredAction: incoming.requiredAction,
      count: 1,
      lastSeenAt: at,
    });
  }
  return existing.sort((a, b) => b.count - a.count || b.lastSeenAt.localeCompare(a.lastSeenAt)).slice(0, 25);
}

function mapKnowledge(row: Row): PermitUtilityKnowledgeProfile {
  return {
    id: text(row.id),
    profileKey: text(row.profile_key),
    state: text(row.state),
    ahj: text(row.ahj),
    utility: text(row.utility),
    portalName: text(row.portal_name),
    // A URL FILED UNDER "NAME" IS STILL THE PORTAL. Reference imports have twice now put the
    // portal link in portal_name with portal_url empty (Tigard's EnerGov, Douglas County's
    // iWorQ) — and no resolver reads a URL out of a name, so both AHJs staged to the wrong
    // portal until an operator caught it live. When the url column is empty and the name IS
    // an http(s) URL, the name is the url. Never the reverse, and never when a real url exists.
    portalUrl: text(row.portal_url) || (/^https?:\/\/\S+$/i.test(text(row.portal_name).trim()) ? text(row.portal_name).trim() : ""),
    portalPlatform: text(row.portal_platform),
    submissionMethod: text(row.submission_method),
    requiredDocuments: parseJson<string[]>(text(row.required_documents_json), []),
    averageTimelineDays: row.average_timeline_days == null ? null : Number(row.average_timeline_days),
    timelineSampleCount: Number(row.timeline_sample_count ?? 0),
    timelineNotes: parseJson<string[]>(text(row.timeline_notes_json), []),
    commonCorrections: sharedCorrectionPatterns(parseJson<CommonCorrectionPattern[]>(text(row.common_corrections_json), [])),
    projectCount: Number(row.project_count ?? 0),
    correctionCount: Number(row.correction_count ?? 0),
    confidence: text(row.confidence) as PermitUtilityKnowledgeProfile["confidence"],
    verifiedAt: text(row.verified_at).trim() || null,
    verifiedBy: text(row.verified_by),
    sources: parseJson<KnowledgeSource[]>(text(row.sources_json), []),
    // Served WITHOUT a credential-shaped segment (rule 2): a shared row written before the write guard
    // existed — or a human-verified one the v42 cleanup may not touch (rule 3) — never shows a
    // password to any reader (GET /api/knowledge-base is readable by every org).
    notes: servedKnowledgeNotes(text(row.notes)),
    firstSeenAt: text(row.first_seen_at),
    lastLearnedAt: text(row.last_learned_at),
    updatedAt: text(row.updated_at),
  };
}

// Only the fields a shared rollup may carry. Rows written before the rollup stopped copying
// raw samples still hold a `sample` key in their JSON until the scrub script runs; this
// keeps it off every read path (the KB API, the next upsert's merge) in the meantime.
export function sharedCorrectionPatterns(items: CommonCorrectionPattern[]): CommonCorrectionPattern[] {
  return (Array.isArray(items) ? items : []).map((item) => sharedCorrectionPattern(item));
}

/** One rollup entry as a shared row may carry it (#631): the fixed fields, its free text scrubbed
 *  (sharedCorrectionText) and its signature re-made from the scrubbed text (the old one spelled the
 *  raw root cause out). A row the scrub does not change keeps its signature as written. */
function sharedCorrectionPattern(item: CommonCorrectionPattern, known: { names?: readonly string[]; addresses?: readonly string[] } = {}): CommonCorrectionPattern {
  const rootCause = sharedCorrectionText(text(item?.rootCause), known);
  const requiredAction = sharedCorrectionText(text(item?.requiredAction), known);
  const changed = rootCause !== text(item?.rootCause) || requiredAction !== text(item?.requiredAction);
  return {
    signature: changed ? correctionSignature({ bucket: item?.bucket, rootCause, requiredAction } as NonNullable<KnowledgeFacts["correction"]>) : text(item?.signature),
    bucket: item?.bucket,
    rootCause,
    requiredAction,
    // A non-numeric count (a hand-edited or legacy row) is 0, never NaN: NaN fails every `> 0`
    // filter silently and poisons a `b.count - a.count` sort (#183).
    count: Number.isFinite(Number(item?.count)) ? Number(item?.count) : 0,
    lastSeenAt: text(item?.lastSeenAt),
  };
}

/**
 * THE ONE-OFF CLEANUP OF A STORED ROLLUP (#631; scripts/scrub-shared-correction-rollup.ts). The
 * entries as a shared row may carry them (sharedCorrectionPattern: no `sample`, scrubbed text), with
 * entries the scrub made equal counted together: no count is lost. Says what it changed, in counts.
 */
export function scrubSharedCorrectionRollup(
  raw: unknown,
  known: { names?: readonly string[]; addresses?: readonly string[] } = {},
): { items: CommonCorrectionPattern[]; samples: number; scrubbed: number; merged: number } {
  const list = (Array.isArray(raw) ? raw : []).filter((c) => c && typeof c === "object") as CommonCorrectionPattern[];
  let samples = 0;
  let scrubbed = 0;
  const bySignature = new Map<string, CommonCorrectionPattern>();
  for (const item of list) {
    if ("sample" in (item as unknown as Record<string, unknown>)) samples += 1;
    const clean = sharedCorrectionPattern(item, known);
    if (clean.rootCause !== text(item.rootCause) || clean.requiredAction !== text(item.requiredAction)) scrubbed += 1;
    const seen = bySignature.get(clean.signature);
    if (seen) {
      seen.count += clean.count;
      if (clean.lastSeenAt > seen.lastSeenAt) seen.lastSeenAt = clean.lastSeenAt;
    } else {
      bySignature.set(clean.signature, clean);
    }
  }
  const items = [...bySignature.values()];
  return { items, samples, scrubbed, merged: list.length - items.length };
}

function projectFromRow(row: Row): ProjectRecord {
  return {
    id: text(row.id),
    clientId: row.client_id == null ? null : text(row.client_id),
    homeownerName: text(row.homeowner_name),
    projectAddress: text(row.project_address),
    city: text(row.city),
    state: text(row.state),
    zip: text(row.zip),
    ahj: text(row.ahj),
    utility: text(row.utility),
    accountNumber: text(row.account_number),
    meterNumber: text(row.meter_number),
    systemSizeDcKw: row.system_size_dc_kw == null ? null : Number(row.system_size_dc_kw),
    systemSizeAcKw: row.system_size_ac_kw == null ? null : Number(row.system_size_ac_kw),
    totalExportKw: row.total_export_kw == null ? null : Number(row.total_export_kw),
    interconnectionMethod: text(row.interconnection_method),
    status: text(row.status) as ProjectStatus,
    currentStage: text(row.current_stage),
    parserConfidenceSummary: text(row.parser_confidence_summary),
    parserSnapshot: parseJson<Record<string, unknown>>(text(row.parser_json), {}),
    createdAt: text(row.created_at),
    updatedAt: text(row.updated_at),
  };
}

function upsertKnowledge(db: AppDb, facts: KnowledgeFacts, event?: KnowledgeEventInput): PermitUtilityKnowledgeProfile {
  // A URL IS A URL, WHICHEVER FIELD THE SPREADSHEET PUT IT IN. The operator's AHJ process
  // workbook import filed 71 portal links in portalName with portalUrl empty — and no resolver
  // reads a URL out of a name, so Tigard and Douglas County both staged toward the wrong
  // portal before an operator caught each one live (2026-09-20/21). Every importer and the
  // learn path funnel through THIS function, so this is the one seam that makes the swap
  // impossible rather than the two callers that happened to be caught doing it. Exactly-one
  // URL only: a name carrying two links (Newberg) stays ambiguous and is left for a human.
  if (!clean(facts.portalUrl) && looksLikeBareUrl(clean(facts.portalName))) {
    facts = { ...facts, portalUrl: clean(facts.portalName) };
  }
  // AND A URL IS STILL NOT A NAME WHEN THE URL FIELD IS ALSO SET — the mirror case, which
  // the guard above could not reach. AI research returns both fields (its own prompt asks
  // for "the BRANDED portal name" and it answers with the link), so the operator's screen
  // reads "Portal/process: https://energovweb.capecoral.gov/energovprod/selfservice#/..."
  // where a name belongs. Counted 2026-09-22 while checking multi-state readiness: 29 real
  // AHJ rows (OR 11, WA 10, FL 5, ID/TX/CA 1 each) — plus 23 benchmark fixtures, which is
  // why the first count of "77" was wrong and is written down here as a caution.
  //
  // The URL is not discarded: portalUrl already holds it, and the host tells us the portal
  // FAMILY, which is the more useful fact — half those Florida rows are Tyler EnerGov, the
  // same platform as Tigard, so one adapter serves them. Name becomes the platform label
  // when the host is recognized, and is otherwise CLEARED rather than left showing a link:
  // an unknown must not read as an answer.
  if (looksLikeBareUrl(clean(facts.portalName))) {
    const platform = inferPlatform(clean(facts.portalUrl) || clean(facts.portalName));
    facts = {
      ...facts,
      portalName: isRecognizedPlatform(platform) ? platform : "",
      portalPlatform: clean(facts.portalPlatform) || (isRecognizedPlatform(platform) ? platform : facts.portalPlatform),
    };
  }
  // AN INFORMATION PAGE IS NEVER A PORTAL (portal-truth D2, 2026-09-28). City of Corvallis's row
  // held Oregon BCD's help page ("…/bcd/epermitting/help/…/permit-for-solar.aspx") as its portal,
  // and every door downstream had to refuse it again. Every writer funnels through here — learn,
  // AI research, the reference import, the verified saves (which refuse loudly before they get
  // here: saveVerifiedAhjProfile / saveVerifiedUtilityProfile) — so this is the one seam that keeps
  // a help/guide page or a document out of portal_url, judged by THE one predicate
  // (portalChannel.isInformationalPageUrl). The refused URL is kept as a note segment, never lost.
  if (clean(facts.portalUrl) && isInformationalPageUrl(clean(facts.portalUrl))) {
    const refused = clean(facts.portalUrl);
    facts = {
      ...facts,
      portalUrl: "",
      notes: [clean(facts.notes), `Refused as a portal URL: ${refused} is an information page (help / guide / document), not an application portal`].filter(Boolean).join(" | "),
    };
  }
  // RULE 5 AT THE KB WRITE (close-2 item 7): an AHJ-KEYED row never carries a UTILITY portal. The
  // learn path used to stamp PGE's PowerClerk login onto every (ahj, utility) row a PGE project
  // touched ("or|city of tigard|portland general electric" -> pgenm.powerclerk.com), and the
  // permit track then had to be guarded against its own knowledge base. Every importer and every
  // learn path funnel through here, so this is the one seam: the utility portal (its URL and the
  // name / platform that describe it) is moved to the UTILITY's own row (state, "", utility) —
  // verified rows there still fill blanks only — or dropped when no utility is named.
  // A KNOWN UTILITY'S TENANT IS NEVER WRITTEN AS ANOTHER UTILITY'S PORTAL (leak sweep 2026-09-28).
  // PacifiCorp's / Portland General's PowerClerk belongs to that utility only (utilityIdentity — the
  // one state-gated identity). Whatever path carries it here for a utility that provably is not the
  // owner (a CA "Pacific Gas and Electric", a WA "Pacific County PUD"), the portal is dropped; only a
  // person's own verified write may say otherwise.
  if (!facts.verifiedAt && clean(facts.portalUrl) && foreignKnownTenant(portalHostOf(clean(facts.portalUrl)), { state: facts.state, utility: facts.utility })) {
    facts = { ...facts, portalUrl: "", portalName: "", portalPlatform: "" };
  }
  if (clean(facts.ahj) && isUtilityPlatformUrl(clean(facts.portalUrl))) {
    const utilityPortal = { portalUrl: clean(facts.portalUrl), portalName: clean(facts.portalName), portalPlatform: clean(facts.portalPlatform) };
    facts = { ...facts, portalUrl: "", portalName: "", portalPlatform: "" };
    if (clean(facts.utility)) {
      upsertKnowledge(db, {
        state: facts.state, ahj: "", utility: facts.utility, ...utilityPortal,
        sources: facts.sources, confidence: facts.confidence === "mixed" ? "learned" : facts.confidence,
      });
    }
  }
  const key = profileKey(facts);
  const ts = nowIso();
  const existing = db.get<Row>("SELECT * FROM permit_utility_knowledge WHERE profile_key = ?", [key]);

  const current = existing ? mapKnowledge(existing) : null;
  const requiredDocuments = mergeUnique(current?.requiredDocuments || [], facts.requiredDocuments || []);
  const timelineNotes = mergeUnique(current?.timelineNotes || [], facts.timelineNote ? [facts.timelineNote] : [], 60);
  const commonCorrections = mergeCorrections([...(current?.commonCorrections || [])], facts.correction, ts);
  const correctionCount = commonCorrections.reduce((sum, item) => sum + item.count, 0);
  const sources = mergeSources(current?.sources || [], facts.sources || []);
  // TIMELINES ARE NOT LEARNED HERE. This used to fold a "days since submission" into a running
  // average on EVERY status check, so the figure measured how often the monitor polled, not how
  // long the AHJ took (Coos Bay 5.6 days, Hood River 0.0). The two columns are now derived only
  // from permit_timeline_samples (recomputeTimelineFromSamples); every write here carries the
  // current values through unchanged.
  const averageTimelineDays = current?.averageTimelineDays ?? null;
  const timelineSampleCount = current?.timelineSampleCount ?? 0;

  if (current) {
    // SAFETY RULE 3: a human-verified row (isVerifiedKnowledge — verified_at set,
    // NOT confidence "mixed") must never have its verified scalar facts
    // overwritten by a learn path (learnFromProject seeds hard-coded portal URLs
    // on every save). For verified rows the scalar precedence flips to
    // FILL-BLANKS-ONLY — the current value always wins and incoming facts only
    // land where the row is empty. Notes/docs/corrections merging stays additive
    // (segment merge) for every confidence level.
    // Exception: an update that is ITSELF human-verified (facts.verifiedAt —
    // saveVerifiedAhjProfile / verified utility edits / operator rulings) may
    // still overwrite; a human correcting their own verified row is not a regression.
    const humanVerified = isVerifiedKnowledge(current) && !facts.verifiedAt;
    const scalar = (currentValue: string, incoming: string | undefined): string =>
      humanVerified ? currentValue || clean(incoming) : clean(incoming) || currentValue;
    db.run(
      `UPDATE permit_utility_knowledge
       SET state = ?, ahj = ?, utility = ?, portal_name = ?, portal_url = ?,
           portal_platform = ?, submission_method = ?,
           required_documents_json = ?, average_timeline_days = ?, timeline_sample_count = ?,
           timeline_notes_json = ?, common_corrections_json = ?, correction_count = ?,
           confidence = ?, sources_json = ?, notes = ?, last_learned_at = ?, updated_at = ?,
           verified_by = CASE WHEN verified_at IS NULL AND ? IS NOT NULL THEN ? ELSE verified_by END,
           verified_at = COALESCE(verified_at, ?)
       WHERE profile_key = ?`,
      [
        scalar(current.state, facts.state),
        scalar(current.ahj, facts.ahj),
        scalar(current.utility, facts.utility),
        scalar(current.portalName, facts.portalName),
        scalar(current.portalUrl, facts.portalUrl),
        scalar(current.portalPlatform, facts.portalPlatform),
        scalar(current.submissionMethod, facts.submissionMethod),
        asJson(requiredDocuments),
        averageTimelineDays,
        timelineSampleCount,
        asJson(timelineNotes),
        asJson(commonCorrections),
        correctionCount,
        confidenceFrom(current.confidence, facts.confidence),
        asJson(sources),
        // Cap counts SEGMENTS (reference imports alone carry up to 16 labeled
        // fields), so it must be generous — a tight cap here silently drops the
        // newest note (e.g. a human-verified profile) once existing segments
        // fill it. 40 bounds growth without ever truncating legitimate content.
        mergeNoteSegments(current.notes, facts.notes, humanVerified),
        event ? ts : current.lastLearnedAt,
        ts,
        // FIRST verification wins (the backfill takes MIN(created_at) for the same reason):
        // a learn write passes null and can never clear it, and the operator-ruling seeder
        // re-running on every boot cannot keep moving it.
        facts.verifiedAt || null,
        clean(facts.verifiedBy) || "human",
        facts.verifiedAt || null,
        key,
      ],
    );
  } else {
    db.run(
      `INSERT INTO permit_utility_knowledge
        (id, profile_key, state, ahj, utility, portal_name, portal_url, portal_platform, submission_method, required_documents_json,
         average_timeline_days, timeline_sample_count, timeline_notes_json, common_corrections_json,
         project_count, correction_count, confidence, sources_json, notes, first_seen_at, last_learned_at, updated_at,
         verified_at, verified_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id(),
        key,
        clean(facts.state),
        clean(facts.ahj),
        clean(facts.utility),
        clean(facts.portalName),
        clean(facts.portalUrl),
        clean(facts.portalPlatform),
        clean(facts.submissionMethod),
        asJson(requiredDocuments),
        averageTimelineDays,
        timelineSampleCount,
        asJson(timelineNotes),
        asJson(commonCorrections),
        0,
        correctionCount,
        facts.confidence || "seeded",
        asJson(sources),
        // THE INSERT BRANCH HAD NO GUARD, and a brand-new jurisdiction is exactly where a
        // credential gets pasted — somebody sets a portal up, writes what they had to type, and
        // the row is created rather than updated. noteSegments (which filters) was applied only
        // on the UPDATE path above, so the first write of any profile went through raw. Caught by
        // kbCredentialNote.test.ts driving the real import path instead of the predicate.
        noteSegments(facts.notes).join(" | "),
        ts,
        event ? ts : "",
        ts,
        facts.verifiedAt || null,
        facts.verifiedAt ? clean(facts.verifiedBy) || "human" : "",
      ],
    );
  }

  if (event) {
    db.run(
      `INSERT INTO knowledge_events (id, profile_key, project_id, event_type, details, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id(), key, event.projectId || null, event.eventType, asJson(event.details || {}), ts],
    );
    recalculateKnowledgeStats(db, key);
  }

  return mapKnowledge(db.get<Row>("SELECT * FROM permit_utility_knowledge WHERE profile_key = ?", [key])!);
}

function upsertProjectFingerprint(db: AppDb, project: ProjectRecord): void {
  // Fingerprints feed matchedProjectCount in every tenant's risk report — a demo or benchmark
  // project must not become "a prior project like this one".
  if (isLearningExcluded(db, project.id)) return;
  // Derive the key with the SAME city fallback that learnFromProject/upsertKnowledge
  // uses, so the fingerprint's profile_key always matches an existing profile.
  const key = profileKey({ state: project.state, ahj: project.ahj || project.city, utility: project.utility });
  // FK safety: the fingerprint references permit_utility_knowledge(profile_key).
  // If that profile row doesn't exist yet (e.g. fingerprint called before the
  // profile is learned), skip rather than throwing a FOREIGN KEY constraint error.
  const profileExists = db.get<{ one: number }>("SELECT 1 one FROM permit_utility_knowledge WHERE profile_key = ?", [key]);
  if (!profileExists) return;
  const portal = portalFromProject(project);
  const ts = nowIso();
  db.run(
    `INSERT INTO historical_project_fingerprints
      (project_id, profile_key, state, ahj, utility, portal_name, feature_tags_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(project_id) DO UPDATE SET
      profile_key = excluded.profile_key,
      state = excluded.state,
      ahj = excluded.ahj,
      utility = excluded.utility,
      portal_name = excluded.portal_name,
      feature_tags_json = excluded.feature_tags_json,
      updated_at = excluded.updated_at`,
    [
      project.id,
      key,
      project.state,
      project.ahj || project.city,
      project.utility,
      portal.portalName,
      asJson(extractProjectFeatureTags(project)),
      project.createdAt || ts,
      ts,
    ],
  );
}

// ---------------------------------------------------------------------------
// LEARNING EXCLUSION (L3). Demo, benchmark and fixture projects run the product's real paths,
// and every one of those paths teaches the SHARED knowledge base — which every tenant reads.
// projects.learning_excluded (set at creation through createProject's option) is checked at
// the top of every project-sourced learn write: the project-event upsert below, the failure
// example insert, the fingerprint, and the timeline sample. One predicate, read from the row.
// ---------------------------------------------------------------------------
//
// THE CLASS GUARD (#688) rides the same predicate: a job held by its class — a commercial job, or one
// whose own evidence says "probably commercial" and no person has confirmed — teaches NOTHING to the
// shared rows. Every shared row here is a residential profile (its project_count, required
// documents, confidence tier, timeline and failure examples are what every residential job reads),
// and a 750 kW warehouse is not evidence about any of them. Nothing stored is deleted or rewritten;
// the job simply is not counted. Once a person confirms it residential it learns like any other.
export function isLearningExcluded(db: AppDb, projectId: string | null | undefined): boolean {
  if (!projectId) return false;
  const row = db.get<Row>("SELECT learning_excluded FROM projects WHERE id = ?", [projectId]);
  if (Number(row?.learning_excluded ?? 0) === 1) return true;
  return row ? projectClassHoldReason(db, projectId) !== null : false;
}

/** ONE AUDIT LINE when the class guard skips a project's learn (#688) — written by learnFromProject
 *  (the learn every save runs), and only when the newest such line for the project does not already
 *  say the same, so a held job saved twenty times leaves one line, not twenty. */
function auditClassSkippedLearn(db: AppDb, projectId: string, eventType: string): void {
  const reason = projectClassHoldReason(db, projectId);
  if (!reason) return;
  const last = db.get<Row>(
    "SELECT details FROM audit_logs WHERE project_id = ? AND action = 'knowledge.learn_skipped_class_hold' ORDER BY created_at DESC, rowid DESC LIMIT 1",
    [projectId],
  );
  let lastReason = "";
  try { lastReason = String(JSON.parse(String(last?.details ?? "{}")).reason ?? ""); } catch { lastReason = ""; }
  if (last && lastReason === reason) return;
  addAuditLog(db, projectId, "system", "knowledge base", "knowledge.learn_skipped_class_hold", { eventType, reason });
}

/** upsertKnowledge for a PROJECT-sourced fact: null (nothing written) when the project is
 *  excluded from learning. The only door the project learn functions use. */
function upsertProjectKnowledge(
  db: AppDb,
  projectId: string,
  facts: KnowledgeFacts,
  event: Omit<KnowledgeEventInput, "projectId">,
): PermitUtilityKnowledgeProfile | null {
  if (isLearningExcluded(db, projectId)) return null;
  return upsertKnowledge(db, facts, { ...event, projectId });
}

// The org a project's learning belongs to — read from the project ROW, never from a caller.
function orgIdForProject(db: AppDb, projectId: string): string {
  return text(db.get<Row>("SELECT org_id FROM projects WHERE id = ?", [projectId])?.org_id) || DEFAULT_ORG_ID;
}

// historical_failure_examples is the ONE org-scoped learning table (raw correction excerpts
// name homeowners and co-customers). Every row carries the org that produced it: a project's
// own org when there is a project, otherwise the org of the session / job that imported it.
// Callers never pass a request-body value here.
function insertHistoricalFailureExample(
  db: AppDb,
  input: {
    orgId: string;
    project?: ProjectRecord;
    facts: KnowledgeFacts;
    correction: NonNullable<KnowledgeFacts["correction"]>;
    sourceType: string;
    sourceLabel: string;
    occurredAt?: string;
    signatureSeed: string;
    /** The live correction this row was learned from (L4) — the key relearnCorrection
     *  replaces and retracts by. Absent for imports (mbox, batch scan). */
    correctionId?: string | null;
  },
): void {
  if (input.project && isLearningExcluded(db, input.project.id)) return;
  const key = profileKey(input.facts);
  const tags = input.project ? extractProjectFeatureTags(input.project) : tagsFromText(`${input.facts.utility} ${input.facts.ahj} ${input.correction.sample}`);
  const sourceSignature = signatureFor(input.signatureSeed);
  const orgId = input.project ? orgIdForProject(db, input.project.id) : clean(input.orgId) || DEFAULT_ORG_ID;
  db.run(
    `INSERT OR IGNORE INTO historical_failure_examples
      (id, org_id, source_signature, profile_key, project_id, state, ahj, utility, portal_name, feature_tags_json,
       outcome, correction_bucket, root_cause, required_action, sample, source_type, source_label, occurred_at, created_at,
       correction_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id(),
      orgId,
      sourceSignature,
      key,
      input.project?.id || null,
      clean(input.facts.state),
      clean(input.facts.ahj),
      clean(input.facts.utility),
      clean(input.facts.portalName),
      asJson(tags),
      "rejected_or_delayed",
      input.correction.bucket,
      input.correction.rootCause,
      input.correction.requiredAction,
      redactSample(input.correction.sample),
      input.sourceType,
      input.sourceLabel,
      input.occurredAt || nowIso(),
      nowIso(),
      input.correctionId || null,
    ],
  );
}

function insertMboxLearningRecord(
  db: AppDb,
  input: {
    record: MboxExtractedLearningRecord;
    sourceSignature: string;
    sourceLabel: string;
    state: string;
    profileKey: string;
  },
): boolean {
  const existing = db.get<Row>("SELECT id FROM mbox_learning_records WHERE source_signature = ?", [input.sourceSignature]);
  if (existing) return false;
  db.run(
    `INSERT INTO mbox_learning_records
      (id, source_signature, source_label, bucket, workflow, profile_key, state, jurisdiction, utility, portal_name,
       project_address_hash, project_address_redacted, correction_category, correction_subcategory, required_action,
       preventable, required_documents_json, timeline_signal, status_label, classifier, confidence, sample, occurred_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id(),
      input.sourceSignature,
      input.sourceLabel,
      input.record.type,
      input.record.workflow,
      input.profileKey,
      input.state,
      input.record.jurisdiction || "",
      input.record.utility || "",
      input.record.portalName || "",
      input.record.projectAddressHash || "",
      input.record.projectAddress || "",
      input.record.correctionCategory || "",
      input.record.correctionSubcategory || "",
      input.record.requiredAction || "",
      input.record.preventable ? 1 : 0,
      asJson(input.record.requiredDocuments),
      input.record.timelineSignal || "",
      input.record.statusLabel || "",
      input.record.classifier,
      input.record.confidence,
      input.record.sample,
      input.record.occurredAt,
      nowIso(),
    ],
  );
  return true;
}

function recalculateKnowledgeStats(db: AppDb, key: string): void {
  const row = db.get<Row>(
    `SELECT COUNT(DISTINCT project_id) AS project_count
     FROM knowledge_events
     WHERE profile_key = ? AND project_id IS NOT NULL`,
    [key],
  );
  db.run("UPDATE permit_utility_knowledge SET project_count = ?, updated_at = ? WHERE profile_key = ?", [
    Number(row?.project_count ?? 0),
    nowIso(),
    key,
  ]);
}

function officialSource(label: string, url: string): KnowledgeSource {
  return { label, url, sourceType: "official", observedAt: nowIso() };
}

function learnedSource(sourceType: KnowledgeSource["sourceType"], label: string): KnowledgeSource {
  return { label, url: "", sourceType, observedAt: nowIso() };
}

function projectDocs(project: ProjectRecord): string[] {
  const docs = new Set<string>();
  const add = (value: string) => {
    if (value) docs.add(value);
  };
  const appProfile = findApplicationProfile(project);
  for (const doc of appProfile.requiredDocuments) add(doc);

  const process = findAhjProcessProfile(project);
  if (process?.requiresElectricalPermitApplication) add("Electrical permit application");
  if (process?.requiresBuildingPermitApplication) add("Building/structural permit application");
  if (process?.requiresSolarChecklist) add("Solar checklist / prescriptive worksheet");
  if (process?.requiresPlanSet) add("Complete plan set");
  if (process?.requiresUtilityApproval) add("Utility approval / interconnection evidence");
  if (process?.requiresCustomerSignature) add("Customer signature / owner authorization");
  if (process?.requiresFloodplainCheck) add("Floodplain/FEMA check evidence");

  const textBlob = [
    text(project.parserSnapshot.splitPagesText),
    text(project.parserSnapshot.utilityDownloadChecklistText),
    text(project.parserSnapshot.packetReadinessText),
  ].join("\n");
  if (/sld|single.line|3-line|three.line/i.test(textBlob)) add("Electrical one-line / SLD / 3-line");
  if (/site|plot/i.test(textBlob)) add("Site / plot plan");
  if (/fire|pathway|access/i.test(textBlob)) add("Fire access pathway plan");
  if (/roof|framing|rafter|truss/i.test(textBlob)) add("Roof framing plan or structural documentation");
  if (/rack|mount|attachment/i.test(textBlob)) add("Racking attachment detail");
  if (/module/i.test(textBlob)) add("Module specification sheet");
  if (/inverter|microinverter/i.test(textBlob)) add("Inverter / microinverter specification sheet");
  if (/label|placard/i.test(textBlob)) add("PV label / placard schedule");
  if (/utility bill|account|meter/i.test(textBlob)) add("Utility bill / account / meter evidence");

  // WHICH UTILITY, by the one anchored state-gated answer (utilityIdentity) — a CA "Pacific Gas and
  // Electric" or "PGE" (PG&E) job is neither Portland General nor PacifiCorp.
  const knownUtility = knownPowerClerkUtility(project);
  if (knownUtility === "portland_general") {
    add("PowerClerk interconnection application");
    add("PGE SLD/site/spec upload package");
    add("Utility account and meter verification");
  }
  if (knownUtility === "pacificorp") {
    // Named by the job's brand (#562): a Utah job files Rocky Mountain Power's application.
    add(`${pacifiCorpBrand(project.state)} customer generation application`);
    add("Meter photo");
    add("UL 1741 SB / inverter settings evidence");
    add("Inspection and safety sign upload after install");
  }

  return [...docs];
}

/** The AHJ's portal a project's profiles name (the process profile's submission method, the
 *  application profile's portal and source URL), and — separately — the UTILITY's interconnection
 *  portal for the utilities whose entry URL is known here. The two never share a row (close-2
 *  item 7): the AHJ half lands on the (ahj, utility) row, the utility half on (state, "", utility). */
function portalFromProject(project: ProjectRecord): { portalName: string; portalUrl: string; utilityPortal: { portalName: string; portalUrl: string } | null } {
  const appProfile = findApplicationProfile(project);
  const process = findAhjProcessProfile(project);
  // A FALLBACK PROFILE IS NOT THE AHJ'S KNOWLEDGE (portal-truth D2). The generic Oregon profile's
  // name ("Oregon ePermitting") and source (BCD's help page) were written into EVERY Oregon AHJ's
  // row with no profile of its own as "learned" — Corvallis's row among them — and the next
  // resolver read them back as that AHJ's portal. Only a profile written for THIS jurisdiction
  // (a hand-written registry entry, or one synthesized from its own seeded process) contributes.
  const ownProfile = !FALLBACK_PROFILE_IDS.has(appProfile.id);
  const portalName = process?.submissionMethod || (ownProfile ? appProfile.portalName : "") || "";
  const portalUrl = ownProfile ? appProfile.sourceUrl || "" : "";
  // The interconnection application lives behind the PowerClerk login, NOT on the public
  // resource-library / marketing page. Seed the real portal-ENTRY URL so the universal self-seed
  // (auto-learn) launches against the actual form instead of an info page it can never fill. Same
  // values the hand-coded PowerClerk adapter targets (powerClerk.ts PGE_LOGIN_URL);
  // portalCredentials.ts aliases the PacifiCorp marketing hosts to its tenant.
  //
  // ONLY for the utility that IS Portland General / PacifiCorp (utilityIdentity: an anchored name in
  // that utility's own states). The bare /PACIFIC/ and /PGE/ regexes this replaced wrote PacifiCorp's
  // tenant as Pacific Gas & Electric's own portal (and Portland General's for a CA "PGE") into the
  // shared KB, and NEM staging launched it — leak sweep 2026-09-28.
  const knownUtility = knownPowerClerkUtility(project);
  // Named by the job's brand (#562: Rocky Mountain Power in UT/ID/WY), same tenant either way.
  const known = knownUtility ? knownPowerClerkPortalFor(knownUtility, project.state) : null;
  const utilityPortal = known ? { portalName: known.portalName, portalUrl: known.portalUrl } : null;
  return { portalName, portalUrl, utilityPortal };
}

export function learnFromProject(db: AppDb, project: ProjectRecord, eventType = "project.saved"): PermitUtilityKnowledgeProfile | null {
  // A job held by its class teaches nothing (isLearningExcluded), and says so once (#688).
  auditClassSkippedLearn(db, project.id, eventType);
  const portal = portalFromProject(project);
  // The utility's interconnection portal lands on the UTILITY's own row — never on the AHJ-keyed
  // row below (upsertKnowledge refuses it there too).
  if (portal.utilityPortal && clean(project.utility) && !isLearningExcluded(db, project.id)) {
    upsertKnowledge(db, {
      state: project.state, ahj: "", utility: project.utility, ...portal.utilityPortal,
      sources: [learnedSource("learned_project", "Saved project parser snapshot")], confidence: "learned",
    });
  }
  const profile = upsertProjectKnowledge(
    db,
    project.id,
    {
      state: project.state,
      ahj: project.ahj || project.city,
      utility: project.utility,
      portalName: portal.portalName,
      portalUrl: portal.portalUrl,
      requiredDocuments: projectDocs(project),
      sources: [learnedSource("learned_project", "Saved project parser snapshot")],
      confidence: "learned",
      notes: "Learned from project parser payload and generated application profile.",
    },
    { eventType, details: { status: project.status } },
  );
  if (!profile) return null;
  upsertProjectFingerprint(db, project);
  return profile;
}

export function learnFromPermitTarget(
  db: AppDb,
  project: ProjectRecord,
  input: { jurisdiction?: string; portalName?: string; portalUrl?: string; applicationNumber?: string; permitNumber?: string },
  eventType = "permit_target.created",
): PermitUtilityKnowledgeProfile | null {
  return upsertProjectKnowledge(
    db,
    project.id,
    {
      state: project.state,
      ahj: input.jurisdiction || project.ahj || project.city,
      utility: project.utility,
      portalName: input.portalName,
      portalUrl: input.portalUrl,
      requiredDocuments: projectDocs(project),
      sources: [learnedSource("learned_project", "Permit target configured")],
      confidence: "learned",
      notes: "Portal and tracking target learned from dashboard permit monitor setup.",
    },
    {
      eventType,
      details: {
        jurisdiction: input.jurisdiction || "",
        portalName: input.portalName || "",
        hasApplicationNumber: Boolean(input.applicationNumber),
        hasPermitNumber: Boolean(input.permitNumber),
      },
    },
  );
}

/**
 * The slot label a learn's missingRequiredDocs entry names, when it is worth writing into the shared
 * AHJ list (#140): the review-page hand-off suffix stripped, a rejected upload or the ACA Save warning
 * dropped (the slot was satisfiable; the attach failed), and ONLY a label the one requirement
 * vocabulary maps to a document slot. A picker face ("Choose File"), a bare "Required document", or a
 * label no slot can hold never lands in a row every tenant reads.
 */
export function portalRequiredUploadLabel(raw: string): string | null {
  const t = clean(raw);
  if (!t || /portal rejected the upload|Save did not confirm/i.test(t)) return null;
  const label = t.replace(/\s*\(on the review page[^)]*\)\s*$/i, "").replace(/[\s*:]+$/, "").trim();
  if (!label || label.length > 80 || /^required document$/i.test(label)) return null;
  return requirementSlots(label).length ? label : null;
}

/**
 * A REQUIRED UPLOAD SLOT A LEARN COULD NOT FILL BECOMES PART OF THE AHJ'S CHECKLIST (#140, owner).
 *
 * City of Star's iWorQ form requires a "Bid"; the learn holds none and the portal will not submit
 * without it. Written into the AHJ's shared required-documents list (the row the document inventory
 * reads — findKnowledgeForLearn's AHJ match, else a new (state, ahj) row), the next job at Star is
 * stopped at staging naming the document (requiredDocuments.portalRequiredUploadItems) instead of
 * reaching the portal and failing there. Pooled on purpose: the slot is the portal's own wording,
 * no customer data.
 *
 * Seeded, and NEVER onto a human-verified row (rule 3): a person's list is theirs to change. A job
 * excluded from learning teaches nothing. Only labels portalRequiredUploadLabel accepts.
 */
export function learnPortalRequiredUploads(
  db: AppDb,
  project: Pick<ProjectRecord, "id" | "state" | "ahj">,
  missingRequiredDocs: string[],
  track: string | null | undefined,
): { written: string[]; profileKey: string } | { skipped: "no_ahj" | "nothing" | "excluded" | "verified"; profileKey?: string } {
  const ahj = clean(project.ahj);
  if (!ahj) return { skipped: "no_ahj" };
  const discipline = recipeDisciplineForTrack(track);
  const lines = [...new Set((missingRequiredDocs || [])
    .map(portalRequiredUploadLabel)
    .filter((l): l is string => Boolean(l))
    .map((l) => portalRequiredUploadLine(l, discipline)))];
  if (!lines.length) return { skipped: "nothing" };
  if (isLearningExcluded(db, project.id)) return { skipped: "excluded" };
  // The row the inventory will read. Written by its own state/ahj/utility so the key is the same row.
  const match = findKnowledgeForLearn(db, { state: project.state, ahj }).ahj;
  const target = match && profileKey(match) === match.profileKey
    ? { state: match.state, ahj: match.ahj, utility: match.utility }
    : { state: project.state, ahj, utility: "" };
  const key = profileKey(target);
  if (isHumanVerifiedProfile(db, key)) return { skipped: "verified", profileKey: key };
  const existing = db.get<Row>("SELECT required_documents_json FROM permit_utility_knowledge WHERE profile_key = ?", [key]);
  const before = new Set(existing ? parseJson<string[]>(text(existing.required_documents_json), []) : []);
  upsertKnowledge(db, {
    ...target,
    requiredDocuments: lines,
    sources: [learnedSource("learned_project", "Required upload slot met on the permit portal during an auto-learn")],
    confidence: "seeded",
  }, { projectId: project.id, eventType: "portal.required_upload_learned", details: { lines } });
  return { written: lines.filter((l) => !before.has(l)), profileKey: key };
}

/**
 * Is this classification a REJECTION worth learning as a failure pattern? A reviewer asking a
 * question (C_reviewer_clarification) changed nothing about the package, so it is not a cause
 * the next filing can prevent. The ONE predicate every correction learn path asks — intake,
 * triage, resolve. (The triage agent has no separate "not a correction" verdict; it says so by
 * choosing C.)
 */
export function isLearnableCorrectionBucket(bucket: string): boolean {
  return bucket === "A_we_fix" || bucket === "B_designer_fix";
}

export function learnFromCorrection(
  db: AppDb,
  project: ProjectRecord,
  /** The corrections row this came from. With it, the failure row is keyed by the correction
   *  and re-derived from the row's CURRENT classification (relearnCorrection). null only for
   *  callers with no row (tests of the classifier alone). */
  correctionId: string | null,
  classification: CorrectionClassification,
  correctionText: string,
  source: string,
  eventType = "correction.learned",
): PermitUtilityKnowledgeProfile | null {
  const portal = portalFromProject(project);
  // The shared profile learns the documents and the provenance; the PATTERN is not merged in
  // here any more. It is derived from historical_failure_examples by rebuildKnowledgeRollup, so
  // the intake regex guess and the later triage verdict are one row that gets replaced, not two
  // counts that both stay.
  const profile = upsertProjectKnowledge(
    db,
    project.id,
    {
      state: project.state,
      ahj: project.ahj || project.city,
      utility: project.utility,
      portalName: portal.portalName,
      portalUrl: portal.portalUrl,
      requiredDocuments: docsFromCorrection(correctionText),
      sources: [learnedSource("learned_correction", `Correction intake: ${source}`)],
      confidence: "learned",
      notes: "Common correction pattern learned from correction intake.",
    },
    {
      eventType,
      details: {
        source,
        correctionId: correctionId || null,
        bucket: classification.bucket,
        rootCause: classification.rootCause,
        newRuleRecommended: classification.newRuleRecommended,
      },
    },
  );
  if (!profile) return null;
  if (correctionId) {
    relearnCorrection(db, correctionId);
  } else if (isLearnableCorrectionBucket(classification.bucket)) {
    insertHistoricalFailureExample(db, {
      orgId: orgIdForProject(db, project.id),
      project,
      facts: correctionFacts(project),
      correction: {
        bucket: classification.bucket,
        rootCause: classification.rootCause,
        requiredAction: classification.requiredAction,
        sample: correctionText,
      },
      sourceType: source,
      sourceLabel: "dashboard correction intake",
      occurredAt: nowIso(),
      signatureSeed: `${project.id}|${eventType}|${source}|${correctionText}`,
    });
    rebuildKnowledgeRollup(db, profile.profileKey);
  }
  return mapKnowledge(db.get<Row>("SELECT * FROM permit_utility_knowledge WHERE profile_key = ?", [profile.profileKey])!);
}

function correctionFacts(project: ProjectRecord): KnowledgeFacts {
  const portal = portalFromProject(project);
  return {
    state: project.state,
    ahj: project.ahj || project.city,
    utility: project.utility,
    portalName: portal.portalName,
    portalUrl: portal.portalUrl,
  };
}

/**
 * RE-DERIVE ONE LIVE CORRECTION'S LEARNED FAILURE ROW FROM ITS FINAL CLASSIFICATION (L4).
 *
 * Intake learns from the regex classifier's guess; the paid triage agent (persistTriage) and the
 * operator (resolve) come later and are better. Every one of those moments calls this, and it
 * replaces the row keyed by correction_id with what the corrections row says NOW:
 *   - learnable bucket (A/B), not retracted, project not learning-excluded -> one row, whose
 *     root cause and required action are the corrections row's (titles and severity never read
 *     the raw sample — historicalFailures.ts);
 *   - C_reviewer_clarification, an operator retraction, or an excluded project -> no row.
 * Then the shared rollup is rebuilt for every key the row touched, so common_corrections_json
 * cannot keep a pattern the source table no longer holds.
 *
 * Replace = DELETE then INSERT: the table has two UNIQUE keys (id, source_signature), and an
 * INSERT OR IGNORE would silently keep the stale regex row.
 */
export function relearnCorrection(db: AppDb, correctionId: string): "learned" | "removed" | "skipped" {
  const correction = db.get<Row>("SELECT * FROM corrections WHERE id = ?", [correctionId]);
  if (!correction) return "skipped";
  const projectRow = db.get<Row>("SELECT * FROM projects WHERE id = ?", [text(correction.project_id)]);
  if (!projectRow) return "skipped";
  const project = projectFromRow(projectRow);
  const key = profileKey({ state: project.state, ahj: project.ahj || project.city, utility: project.utility });
  const touched = new Set<string>([
    key,
    ...db
      .query<Row>("SELECT DISTINCT profile_key FROM historical_failure_examples WHERE correction_id = ?", [correctionId])
      .map((r) => text(r.profile_key)),
  ]);
  db.run("DELETE FROM historical_failure_examples WHERE correction_id = ?", [correctionId]);
  const bucket = text(correction.correction_bucket);
  const learn =
    isLearnableCorrectionBucket(bucket) &&
    Number(correction.learning_retracted ?? 0) !== 1 &&
    !isLearningExcluded(db, project.id) &&
    // FK: the failure row points at the shared profile. Intake created it; if it is gone there
    // is nothing to attach the pattern to, and inventing a profile here is not this job.
    Boolean(db.get<Row>("SELECT 1 AS one FROM permit_utility_knowledge WHERE profile_key = ?", [key]));
  if (learn) {
    insertHistoricalFailureExample(db, {
      orgId: orgIdForProject(db, project.id),
      project,
      facts: correctionFacts(project),
      correction: {
        bucket: bucket as CorrectionBucket,
        rootCause: text(correction.root_cause),
        requiredAction: text(correction.required_action),
        sample: text(correction.correction_text),
      },
      sourceType: text(correction.source),
      sourceLabel: "dashboard correction",
      occurredAt: text(correction.created_at) || nowIso(),
      signatureSeed: `correction:${correctionId}`,
      correctionId,
    });
  }
  for (const k of touched) if (k) rebuildKnowledgeRollup(db, k);
  return learn ? "learned" : "removed";
}

/**
 * The operator's "this was not a real rejection, forget it" (L4 #6). Sticky: the corrections
 * row is marked, so a later triage or resolve cannot learn it back. Returns how many learned
 * rows were removed.
 */
export function retractCorrectionLearning(db: AppDb, correctionId: string): number {
  const before = Number(
    db.get<Row>("SELECT COUNT(*) AS n FROM historical_failure_examples WHERE correction_id = ?", [correctionId])?.n ?? 0,
  );
  db.run("UPDATE corrections SET learning_retracted = 1 WHERE id = ?", [correctionId]);
  relearnCorrection(db, correctionId);
  return before;
}

function correctionRollupSignature(row: Row): string {
  return [text(row.correction_bucket), text(row.root_cause), text(row.required_action)]
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Recompute a shared profile's DERIVED fields from their source tables: project_count from
 * knowledge_events, common corrections from historical_failure_examples, and the timeline from
 * permit_timeline_samples. Called after anything that removes or replaces source rows
 * (deleteProject, a correction relearn/retraction, a new timeline sample, demo reset).
 */
export function rebuildKnowledgeRollup(db: AppDb, key: string): void {
  const projectRow = db.get<Row>(
    `SELECT COUNT(DISTINCT project_id) AS project_count
     FROM knowledge_events
     WHERE profile_key = ? AND project_id IS NOT NULL`,
    [key],
  );
  // The source rows are org-scoped free text; what reaches the SHARED row is scrubbed first (#631),
  // with the job's own homeowner name and address as known values, and entries the scrub makes
  // equal are counted together.
  const sourceRows = db.query<Row>(
    `SELECT h.correction_bucket, h.root_cause, h.required_action, MAX(h.created_at) AS last_seen_at, COUNT(*) AS count,
            p.homeowner_name, p.project_address
     FROM historical_failure_examples h
     LEFT JOIN projects p ON p.id = h.project_id
     WHERE h.profile_key = ?
     GROUP BY h.correction_bucket, h.root_cause, h.required_action, h.project_id`,
    [key],
  );
  const grouped = new Map<string, Row>();
  for (const row of sourceRows) {
    const known = { names: [text(row.homeowner_name)].filter(Boolean), addresses: [text(row.project_address)].filter(Boolean) };
    const scrubbed: Row = {
      correction_bucket: text(row.correction_bucket),
      root_cause: sharedCorrectionText(text(row.root_cause), known),
      required_action: sharedCorrectionText(text(row.required_action), known),
    };
    const signature = correctionRollupSignature(scrubbed);
    const seen = grouped.get(signature);
    if (seen) {
      seen.count = Number(seen.count) + Number(row.count ?? 0);
      if (text(row.last_seen_at) > text(seen.last_seen_at)) seen.last_seen_at = text(row.last_seen_at);
    } else {
      grouped.set(signature, { ...scrubbed, count: Number(row.count ?? 0), last_seen_at: text(row.last_seen_at) });
    }
  }
  const correctionRows = [...grouped.values()]
    .sort((a, b) => Number(b.count) - Number(a.count) || text(b.last_seen_at).localeCompare(text(a.last_seen_at)))
    .slice(0, 25);
  const commonCorrections = correctionRows.map((row) => ({
    signature: correctionRollupSignature(row),
    bucket: text(row.correction_bucket),
    rootCause: text(row.root_cause),
    requiredAction: text(row.required_action),
    count: Number(row.count ?? 0),
    lastSeenAt: text(row.last_seen_at),
    // NO sample: this rollup is the SHARED row every tenant reads, and a raw correction
    // excerpt can name a homeowner. The excerpt stays in the org-scoped source table.
  }));
  db.run(
    `UPDATE permit_utility_knowledge
     SET project_count = ?, common_corrections_json = ?, correction_count = ?, updated_at = ?
     WHERE profile_key = ?`,
    [
      Number(projectRow?.project_count ?? 0),
      asJson(commonCorrections),
      commonCorrections.reduce((sum, item) => sum + item.count, 0),
      nowIso(),
      key,
    ],
  );
  recomputeTimelineFromSamples(db, key);
}

// The per-check note the monitor used to append on every look ("issued: Issued after 5.6
// day(s)", "waiting: In Review"): humanizeEnum(outcome) + ": ". Lower-case enum prefixes, so the
// capitalized mbox labels ("Permit approved/issued: ...") and seeded "Reference timeline: ..."
// segments can never match. A rebuild drops these and its own previous derived segments ONLY.
const MONITOR_TIMELINE_NOTE_RE = /^(waiting|correction flagged|reviewed by ahj|ready for issue|issued|nem approved|needs human review|no change): /;
const MEASURED_TIMELINE_PREFIX = "Measured turnaround";
const MILESTONE_LABELS: Record<string, string> = {
  issued: "issued / approved",
  reviewed: "review complete",
  correction_flagged: "first correction",
};

/** The KB's timeline median (average of the middle pair). The KPI report reads per-AHJ medians
 *  through this so, read across orgs, the panel uses the same rule as average_timeline_days. */
export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The KB's timeline fields, DERIVED (L2): average_timeline_days is the MEDIAN days from the
 * filing's own submitted_at to its first "issued/approved" reading, and timeline_sample_count is
 * how many filings that median rests on. Milestones never mix: review-complete and
 * first-correction turnaround are reported as their own notes, never averaged into issuance.
 * No samples = no number (null / 0), which is what an unmeasured AHJ honestly has.
 */
export function recomputeTimelineFromSamples(db: AppDb, key: string): void {
  const row = db.get<Row>("SELECT timeline_notes_json FROM permit_utility_knowledge WHERE profile_key = ?", [key]);
  if (!row) return;
  const samples = db.query<Row>("SELECT milestone, days FROM permit_timeline_samples WHERE profile_key = ?", [key]);
  const byMilestone = new Map<string, number[]>();
  for (const sample of samples) {
    const list = byMilestone.get(text(sample.milestone)) || [];
    list.push(Number(sample.days));
    byMilestone.set(text(sample.milestone), list);
  }
  const issued = byMilestone.get("issued") || [];
  const round = (value: number) => Math.round(value * 10) / 10;
  const kept = parseJson<string[]>(text(row.timeline_notes_json), []).filter(
    (note) => !MONITOR_TIMELINE_NOTE_RE.test(note) && !note.startsWith(MEASURED_TIMELINE_PREFIX),
  );
  const derived = ["issued", "reviewed", "correction_flagged"]
    .filter((m) => (byMilestone.get(m) || []).length > 0)
    .map((m) => {
      const list = byMilestone.get(m)!;
      return `${MEASURED_TIMELINE_PREFIX} (submitted to ${MILESTONE_LABELS[m]}): median ${round(median(list)).toFixed(1)} day(s), n=${list.length}`;
    });
  db.run(
    `UPDATE permit_utility_knowledge
     SET average_timeline_days = ?, timeline_sample_count = ?, timeline_notes_json = ?
     WHERE profile_key = ?`,
    [issued.length ? round(median(issued)) : null, issued.length, asJson([...kept, ...derived]), key],
  );
}

function docsFromCorrection(correctionText: string): string[] {
  const docs: string[] = [];
  const text = correctionText.toLowerCase();
  if (/site|plot/.test(text)) docs.push("Site / plot plan");
  if (/fire|pathway|setback/.test(text)) docs.push("Fire access pathway plan");
  if (/rafter|truss|framing|span|structural/.test(text)) docs.push("Roof framing plan or structural documentation");
  if (/engineer|stamp|calculation|calc/.test(text)) docs.push("Stamped engineering calculations / structural letter");
  if (/single line|sld|3-line|one-line|electrical/.test(text)) docs.push("Electrical one-line / SLD / 3-line");
  if (/module/.test(text)) docs.push("Module specification sheet");
  if (/inverter|1741|settings/.test(text)) docs.push("Inverter / microinverter specification sheet");
  if (/label|placard/.test(text)) docs.push("PV label / placard schedule");
  if (/application|signature|owner authorization/.test(text)) docs.push("Signed application / owner authorization");
  return docs;
}

function tagsFromText(value: string): string[] {
  const tags = new Set<string>();
  if (/pacific|pacificorp/i.test(value)) tags.add("utility_family:pacific_power");
  if (/\bpge\b|portland general/i.test(value)) tags.add("utility_family:pge");
  if (/powerwall|tesla/i.test(value)) tags.add("battery:powerwall");
  if (/battery|\bESS\b|backup|encharge|powerwall/i.test(value)) tags.add("scope:ess");
  if (/line.side|supply.side|tap/i.test(value)) tags.add("interco:supply_side");
  if (/load.side|breaker|back.?feed/i.test(value)) tags.add("interco:load_side");
  if (/meter photo|meter picture/i.test(value)) tags.add("evidence:meter_photo");
  if (/one.line|single line|sld|3.line/i.test(value)) tags.add("evidence:sld");
  if (/account/i.test(value)) tags.add("evidence:account");
  return [...tags].sort();
}

function inferUtility(value: string): string {
  if (/pacific power|pacificorp/i.test(value)) return "Pacific Power";
  if (/\bpge\b|portland general/i.test(value)) return "PGE";
  if (/\bsrp\b|salt river project/i.test(value)) return "SRP";
  if (/\baps\b|arizona public service/i.test(value)) return "APS";
  if (/unisource/i.test(value)) return "UniSource";
  if (/nv energy/i.test(value)) return "NV Energy";
  if (/duke energy/i.test(value)) return "Duke Energy";
  if (/florida power|fpl/i.test(value)) return "FPL";
  if (/idaho power/i.test(value)) return "Idaho Power";
  if (/rocky mountain power/i.test(value)) return "Rocky Mountain Power";
  if (/pseg|public service electric/i.test(value)) return "PSE&G";
  return "";
}

function inferAhj(value: string): string {
  const stopWords =
    /\b(?:permit|permitting|building|electrical|solar|pv|application|app|plan|plans|review|correction|comments?|fees?|invoice|payment|missing|required|revision|narrative|approved|approval|issued|status|inspection|final|nem|interconnection|utility|pto|resubmit|upload|submit)\b.*$/i;
  const explicitMunicipality = value.match(/\b(city|town|village|borough) of ([A-Z][A-Za-z .'-]{2,50})/i);
  if (explicitMunicipality) {
    const name = clean(explicitMunicipality[2]).replace(stopWords, "").replace(/[,:;.-]+$/, "").trim();
    if (name) return `${titleCase(explicitMunicipality[1])} of ${titleCase(name)}`;
  }
  const explicitCountyOf = value.match(/\bcounty of ([A-Z][A-Za-z .'-]{2,50})/i);
  if (explicitCountyOf) {
    const name = clean(explicitCountyOf[1]).replace(stopWords, "").replace(/[,:;.-]+$/, "").trim();
    if (name) return `County of ${titleCase(name)}`;
  }
  const explicitCounty = value.match(/\b([A-Z][A-Za-z .'-]{2,50}?) county\b/i);
  if (explicitCounty) {
    const name = clean(explicitCounty[1]).replace(stopWords, "").replace(/[,:;.-]+$/, "").trim();
    if (name) return `${titleCase(name)} County`;
  }
  const match = value.match(/\b(?:city of|county of)?\s*(portland|clackamas county|washington county|hillsboro|salem|oregon city)\b/i);
  if (!match) return "";
  const raw = match[1].toLowerCase();
  if (raw === "portland") return "City of Portland";
  return titleCase(raw);
}

function inferPortal(value: string, state: string): string {
  if (/powerclerk/i.test(value)) return "PowerClerk";
  if (/devhub/i.test(value)) return "DevHub";
  if (/projectdox/i.test(value)) return "ProjectDox";
  if (/energov/i.test(value)) return "EnerGov";
  // Whole words: a bare "aca" substring matched "vacation", "academy" and "Placa".
  if (/\baca\b|\baccela\b/i.test(value)) return "Accela";
  if (/mygov/i.test(value)) return "MyGov";
  // An e-permitting portal is OREGON's ePermitting only in Oregon (usStateCode — the one "is this
  // Oregon" answer). Elsewhere it is the jurisdiction's own online portal.
  if (/\be-?permitting\b/i.test(value)) return usStateCode(state) === "OR" ? "Oregon ePermitting" : "Online e-permitting portal";
  if (/development direct/i.test(value)) return "Development Direct";
  return "";
}

/** Test hooks for the mbox learner's state / portal inference (pure). */
export function inferMboxState(value: string, ahj: string, utility: string): string { return inferState(value, ahj, utility); }
export function inferMboxPortal(value: string, state: string): string { return inferPortal(value, state); }

function inferState(value: string, ahj: string, utility: string): string {
  const stateMatch = value.match(/\b(AK|AL|AR|AZ|CA|CO|FL|GA|ID|IL|MA|MD|MI|MN|MO|NC|NJ|NM|NV|NY|OH|OR|PA|SC|TN|TX|UT|VA|WA|WI)\b/);
  if (stateMatch) return stateMatch[1].toUpperCase();
  // A PLACE NAME IS NOT A STATE. "Portland", "Salem", "Washington County" and a town named Oregon
  // exist in several states (ME, MA, PA, WI, IL, OH…); guessing Oregon from them filed another
  // state's email under Oregon's knowledge. Only the state's own name, in a state position
  // ("Salem, Oregon", "State of Oregon", "Oregon 97301"), says Oregon. Otherwise: unknown.
  if (/,\s*oregon\b|\bstate of oregon\b|\boregon\s+9[78]\d{3}\b/i.test(`${ahj}\n${value}`)) return "OR";
  // (The utility line is a separate sweep finding — PacifiCorp / Pacific Power serve more than
  // Oregon — left to its own round.)
  if (/pacific power|pacificorp|pge|portland general/i.test(utility)) return "OR";
  if (/srp|aps|unisource|maricopa|pinal|phoenix|tucson/i.test(`${utility}\n${ahj}\n${value}`)) return "AZ";
  if (/fpl|duke energy|miami|tampa|orange county|broward/i.test(`${utility}\n${ahj}\n${value}`)) return "FL";
  return "";
}

function hasAnyText(value: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(value));
}

// WHAT A NOTICE MEANS, READ BY MEANING WORDS (#427). The 2026-12 mailbox re-review found the bucket
// misreading the notice templates that make up much of real agency and utility mail: a utility's
// "Revision Needed" filed as a permit inspection notice, a withdrawn application as a fee request
// ("including any associated fees"), "Notice of Required Revisions" / "Resubmittal Required" /
// "Application Void" dropped, a receipt of our corrections upload read as a new correction, a failed
// final inspection as an inspection notice. The order below is the fix: a stop for a person first,
// then a receipt of something we sent, then a correction, then a fee, then the rest. Never a sender's
// name (placeNameGuard): only words that say what the notice means.

/** A receipt of something WE sent, said in the subject ("Corrections Upload Accepted", "Permit
 *  Request Submission Received"). */
const MBOX_RECEIPT_SUBJECT = /\b(?:upload|submission|submittal|resubmittal|resubmission|request|application|documents?|payments?|revisions?)\s+(?:has\s+been\s+|have\s+been\s+|was\s+)?(?:received|accepted)\b/i;
/** Words in a receipt's BODY that say more than "received": a correction, a denial or return, a
 *  missing item, a fee to pay (Helm's review of #468). */
const MBOX_RECEIPT_MORE = /\b(?:corrections?|deficien\w*|rejected|revise|resubmit\w*|revisions?|review\s+comments|plan\s+check\s+comments|check\s?sheets?|denied|disapproved|not\s+approved|returned|failed|incomplete|missing|provide|please\s+(?:upload|submit|resubmit)|required\s+documents?|additional\s+information|more\s+information|cannot\s+process|on\s+hold|hold|fees?|payment|invoice|pay)\b/i;
/** A missing-item word, for whether a stated approval stands. */
const MBOX_MISSING_ITEM = /\b(?:missing|incomplete|provide|please\s+upload|please\s+submit|required\s+documents?|additional\s+information|more\s+information|cannot\s+process|hold)\b/i;
/** A VERDICT or present state: counts whatever leads its sentence ("After review, the application
 *  was denied"; "When you can, provide the missing licence number"). */
const MBOX_VERDICT = /\b(?:denied|disapproved|rejected|returned|not\s+approved|failed|on\s+hold|placed\s+on\s+hold|incomplete|missing|cannot\s+process|can\s?not\s+process|void(?:ed)?|deficien\w*)\b/i;
/** An OBLIGATION: counts whatever leads its sentence ("Once you log in you will see the plan check
 *  comments that must be addressed"). "Required details" (an adjective) is not one. */
const MBOX_OBLIGATION = /\b(?:must|needs?\s+to|(?:is|are|be|been)\s+required|requires?|shall|ha(?:ve|s)\s+to)\b/i;
/** A lead that puts a bare mention or ask LATER or in a maybe. */
const MBOX_LATER_LEAD = /\b(?:if|should|may|might|whether|when|once|after|will|would)\b/i;
const SENTENCES = /(?<=[.!?;])\s+|\n+/;

/**
 * DOES THIS SENTENCE SAY `words` NOW? The one rule for a receipt's body and for a stated approval
 * (Helm's re-review of #468): a verdict or present state, or an obligation, always counts; only a
 * bare mention or ask with neither is excused by a later / maybe lead ("A plan reviewer will evaluate
 * your checksheet responses"; "If we need more information we will send a list"; "Once your system
 * is installed and inspected, please upload ...").
 */
function sentenceSaysNow(sentence: string, words: RegExp): boolean {
  const m = words.exec(sentence);
  if (!m) return false;
  if (MBOX_VERDICT.test(sentence) || MBOX_OBLIGATION.test(sentence)) return true;
  return !MBOX_LATER_LEAD.test(sentence.slice(0, m.index));
}

/** A CONSEQUENCE ON A CLOCK: what happens to the filing if nobody acts ("will be considered withdrawn",
 *  "will be closed", "will expire"), with or without "if no response". */
const MBOX_CLOCK = /\bwill\s+(?:be\s+)?(?:(?:considered|deemed)\s+)?(?:withdrawn|closed|cancell?ed|void(?:ed)?|expired?|denied|abandoned)\b/i;
/** The agency waiting on the applicant, said outright. */
const MBOX_AWAITING_APPLICANT = /\b(?:awaiting|pending|waiting\s+(?:on|for))\s+(?:the\s+)?applicant\b|\baction\s+(?:is\s+)?(?:required|needed)\b/i;

/**
 * DOES THIS EMAIL'S NEWEST MESSAGE ASK SOMETHING OF US OR WARN OF A DEADLINE? (#497, Helm's review of
 * PR #523). A status email is "In review" only when it neither asks nor warns: "Action is required
 * from you in the portal before review can continue" or "if no response is received within 30 days
 * the application will be considered withdrawn" goes to a person. The verdict and obligation word
 * classes are #468's (MBOX_VERDICT, MBOX_OBLIGATION) — the same that decide whether a receipt says
 * more than "received" — and they count whatever leads their sentence. Newest message only: quoted
 * history is not what this email says.
 */
export function emailOwesOrWarns(newest: string): boolean {
  return String(newest || "")
    .split(SENTENCES)
    .some((sentence) => MBOX_VERDICT.test(sentence) || MBOX_OBLIGATION.test(sentence) || MBOX_CLOCK.test(sentence) || MBOX_AWAITING_APPLICANT.test(sentence));
}

/** Does a receipt's body (its newest message, WITHOUT the subject) say anything but "received"? */
function receiptSaysMore(newest: string): boolean {
  return String(newest || "")
    .split(SENTENCES)
    .some((sentence) => sentenceSaysNow(sentence, MBOX_RECEIPT_MORE) || Boolean(stopNoticeOf(sentence, "", { proseAlways: true })));
}

/** Is every missing item in the text only a later / maybe ask? Only then does a stated approval
 *  outrank it. */
function missingItemsAllLater(text: string): boolean {
  return String(text || "")
    .split(SENTENCES)
    .every((sentence) => !sentenceSaysNow(sentence, MBOX_MISSING_ITEM));
}
/** An approval stated outright ("System Design Approved", "your design is approved"). */
const MBOX_APPROVAL_STATED = /\b(?:is|are|has\s+been|have\s+been|was|were)\s+(?:now\s+)?approved\b|\b(?:design|application|plans?|permit|interconnection)\s+approved\b/i;
/**
 * A LIST OF THINGS TO FIX (#615). A reply typed "Permit … issued" or "… approved" whose body says
 * "please address the following" and lists items is a return for corrections, whatever the subject
 * says. Read on the newest message only, and only when that message states no approval of its own
 * ("has been approved, with the following conditions to be addressed at inspection" stays an approval).
 */
const MBOX_FIX_ITEMS = /\b(?:please\s+(?:address|correct|fix|revise|resolve)\s+the\s+following|address\s+the\s+following\s+(?:items?|comments?)|the\s+following\s+(?:items?|comments?)\s+(?:must|need\s+to|needs\s+to)\s+be\s+(?:addressed|corrected|resolved|revised|fixed)|(?:items?|comments?)\s+(?:to\s+be|that\s+(?:must|need\s+to)\s+be)\s+(?:addressed|corrected|resolved)|returned\s+for\s+(?:corrections?|revisions?))\b/i;
/** "On Hold" that returns the plans: a hold beside a return, a resubmittal or comments to answer (#615). */
const MBOX_HOLD_RETURN = /\b(?:on\s+hold|placed\s+on\s+hold)\b[\s\S]{0,400}\b(?:returned|resubmit\w*|revised\s+plans?|upload\s+(?:revised|corrected)|see\s+(?:the\s+)?comments|comments?\s+(?:below|attached))\b/i;

/**
 * THE TRADE A RECORD BELONGS TO, WHEN IT IS ONLY A TRADE (#615): "Permit ELE-0001 issued",
 * "plumbing permit PLB-12 issued", "24-0031-ELEC". Some jobs have two agencies: a city reviews the
 * building plans and a county issues only the electrical permit over the counter. That trade record
 * being issued is not the job's plan approval.
 *
 * Returns the one trade the email names, or null when it names none, names more than one, or also
 * names a building, structural, combination or plan-review record (then it is not trade-only).
 */
export function tradeOnlyRecordOf(text: string): "electrical" | "plumbing" | "mechanical" | null {
  const value = String(text || "");
  const found = new Set<"electrical" | "plumbing" | "mechanical">();
  const add = (word: string): void => {
    const w = word.toUpperCase();
    if (/^(?:ELEC?|ELC|EP|ELECTRICAL)$/.test(w)) found.add("electrical");
    else if (/^(?:PLMB?|PLUM|PLB|PLUMBING)$/.test(w)) found.add("plumbing");
    else if (/^(?:MECH?|MCH|MECHANICAL)$/.test(w)) found.add("mechanical");
  };
  for (const m of value.matchAll(/\b(ELEC?|ELC|EP|PLMB?|PLUM|PLB|MECH?|MCH)[-\s]?\d{2,}/gi)) add(m[1]);
  for (const m of value.matchAll(/\b\d{2,}[-\w]*-(ELEC?|PLMB?|PLB|MECH?)\b/gi)) add(m[1]);
  for (const m of value.matchAll(/\b(electrical|plumbing|mechanical)\s+(?:permit|record)\b/gi)) add(m[1]);
  if (found.size !== 1) return null;
  const planRecord = /\b(?:BLDG?|BP|RES|STR|COM|CMB)[-\s]?\d{2,}|\b\d{2,}[-\w]*-(?:BLDG?|STR|RES)\b|\b(?:building|structural|combination|combo)\s+(?:permit|record|review)\b|\bplan\s+review\b/i;
  if (planRecord.test(value)) return null;
  return [...found][0];
}
/** Words that say an email is about a filing at all, for a correction or stop that carries no solar word. */
const MBOX_FILING_WORDS = /\b(?:application|permit|project|record|plans?|drawings?|submittal|resubmittal|inspection)\b/i;
/** The stored label a receipt carries (emailStatusText reads it: a receipt is "received", whatever
 *  else its subject says). */
export const MBOX_RECEIPT_STATUS_LABEL = "Submission received";

// ---------------------------------------------------------------------------------------------
// NOTHING AN AGENCY SENDS IS DROPPED BEFORE A PERSON CAN SEE IT (#498, owner ruling 2026-12-03:
// "98 yes"). A replay of 236 made-up notices found a third dropped as "not relevant" before anything
// read them: the word lists matched one spelling only ("Corrections Required", "Deficiency",
// "rejection", "Invoices", "Payment is required", "HoldForReview" all missed), there was no stage at
// all for an application closed / expired / withdrawn / void, for "Action Required", "returned to
// you", "Step Blocked" or "Pending Payment", and a notice carrying a record number but no solar or
// permit word ("Application Closed - SOL-25-0007") failed the relevance gate. The rules below:
//   1. Word FAMILIES, and glued forms read apart ("HoldForReview" -> "Hold For Review").
//   2. New person-visible stages, never a positive reading: closed (cancelled / withdrawn / void /
//      closed, with the record's number as the subject), expiring ("Expires in 30 days"), payment
//      due, and applicant action (action required, returned to you, step blocked, a deadline).
//   3. A notice from a sender already known to send notices (a government domain, a permit-platform
//      or utility-platform domain, a host a knowledge row files at: mboxNotice.senderDomainPasses)
//      that no rule sorts is "agency_notice_unsorted": a person opens it. Never "not relevant".
//   4. Only mail that is account housekeeping (a password reset, a sign-in code, a newsletter, a
//      survey) and names no record, or mail that says no stage and comes from an unknown sender, is
//      still dropped.
// Meaning words only, never a sender's or place's name (placeNameGuard).
// ---------------------------------------------------------------------------------------------

/** Glued words read apart ("HoldForReview", "Ready_To_Issue"): the original text, plus its split
 *  copy when that differs, so a rule that wants the glued spelling ("PowerClerk") still finds it. */
function withGluedWordsApart(text: string): string {
  const apart = String(text || "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_+/g, " ");
  return apart === text ? text : `${text}\n${apart}`;
}

/** A record number as agencies print it: letters and digits joined by a dash, with a run of three
 *  digits ("SOL-25-0007", "24-000123", "BLD23-00001", "APP-112491"). A model number
 *  ("IQ8PLUS-72-2-US"), a size ("7.2-kW") or a time ("8-10 am") is not one (Helm's review of #540). */
// Not a date ("2026-12-03", "12-03-2026") or a phone number ("541-555-0100").
const MBOX_RECORD_TOKEN = String.raw`(?<![\w-])(?!\d{4}-\d{1,2}-\d{1,2}(?![\w-]))(?!\d{1,2}-\d{1,2}-\d{2,4}(?![\w-]))(?!\d{3}-\d{3}-\d{4}(?![\w-]))(?=[A-Z0-9-]*\d{3})(?=[A-Z0-9]+-)[A-Z0-9]+(?:-[A-Z0-9]+)+(?![\w-])`;
const MBOX_RECORD_TOKEN_RE = new RegExp(MBOX_RECORD_TOKEN, "i");

/** CLOSED, with the record itself as what was closed. stopNoticeOf (permitMonitor) wants the noun
 *  "application / permit / record" ahead of "has been / was"; an email names the record by its number
 *  ("SOL-25-0007 was withdrawn", "Permit SOL-25-0007 voided") or says it in a title ("Application
 *  Closed"). A cancelled INSPECTION is a rescheduling (the sentence's lead names an inspection), and a
 *  consequence on a clock ("will be cancelled if ...") is a warning, not a closing: neither matches,
 *  as "will be" is not one of the verbs' leads. */
const MBOX_CLOSED: RegExp[] = [
  new RegExp(String.raw`${MBOX_RECORD_TOKEN}\s+(?:has\s+been\s+|have\s+been\s+|was\s+|is\s+(?:now\s+)?)?(?:withdrawn|voided|void|cancell?ed|closed)\b`, "i"),
  /\b(?:application|permit|project|record|case)\s+(?:has\s+been\s+|was\s+|is\s+(?:now\s+)?)?(?:withdrawn|voided|void|cancell?ed|closed)\b/i,
  /\b(?:withdrawn|voided|cancell?ed)\s*[:-]\s*(?:application|permit|project|record)?\s*\S*\d/i,
];
/** EXPIRED, with the record's number as what expired ("Permit SOL-25-0007 has expired" is
 *  stopNoticeOf's own). */
const MBOX_EXPIRED = new RegExp(String.raw`${MBOX_RECORD_TOKEN}\s+(?:has\s+|have\s+)?expired\b`, "i");
/** EXPIRING ON A CLOCK ("Expires in 30 days", "will expire within 14 days"): a to-do for a person.
 *  Never the "permits expire 180 days after issuance" rule a page or an issuance letter states. */
const MBOX_EXPIRES_IN = /\b(?:expires?|expiring|will\s+expire)\s+(?:in|within)\s+\d+\s+days?\b/i;
/** Sign-in and account words, whose "expires in 30 days" is a password's or a link's, not a permit's. */
const MBOX_ACCOUNT_WORDS = /\b(?:password|passcode|sign[-\s]?in|log[-\s]?in|link|code|session|subscription|account)\b/i;

/** THE AGENCY IS WAITING ON THE APPLICANT, said outright. "No action required" is not one. */
const MBOX_APPLICANT_ACTION = /\b(?:action\s+(?:is\s+)?(?:required|needed)|(?:returned|sent\s+back)\s+to\s+(?:you|the\s+applicant)|step\s+blocked|(?:awaiting|pending|waiting\s+(?:on|for))\s+(?:the\s+)?applicant|applicant\s+action)\b/i;
const MBOX_NO_ACTION = /\bno\s+(?:further\s+)?(?:action|response)\s+(?:is\s+)?(?:required|needed|necessary)\b/gi;

/** A FEE TO PAY, in its word family ("Invoices", "Payment is required", "Pending Payment"). */
const MBOX_FEE = /\b(?:fees?|invoices?|payment\s+due|balance\s+due|amount\s+due|pay\s+online|payment\s+request(?:ed)?|payments?\s+(?:is\s+|are\s+)?(?:required|due|requested|needed|pending|owed)|pending\s+payment|awaiting\s+payment|permit\s+fee)\b/i;

/** Account housekeeping a portal or agency also sends: never a notice about a filing unless it names
 *  a record. ("Land survey required" is a permit requirement, so "survey" alone is not one.) */
const MBOX_HOUSEKEEPING = /\b(?:reset\s+(?:your\s+)?password|password\s+(?:reset|change|expir\w*)|verify\s+your\s+(?:e-?mail|account|address)|verification\s+code|one[-\s]time\s+(?:code|passcode|password)|(?:sign[-\s]?in|log[-\s]?in|security)\s+code|newsletter|(?:take|complete)\s+(?:our|a|the|this)\s+(?:short\s+|quick\s+|brief\s+)?survey|customer\s+(?:satisfaction\s+)?survey|tell\s+us\s+how\s+we\s+did|how\s+did\s+we\s+do|webinar)\b/i;

/** Which of the new stages (#498) the email's own words say, read from its subject and newest
 *  message, glued words apart. */
function noticeStageOf(askText: string): { closed: boolean; expiring: boolean; applicantAction: boolean; clock: boolean } {
  const ask = withGluedWordsApart(askText);
  const closed = MBOX_CLOSED.some((re) => {
    const m = re.exec(ask);
    if (!m) return false;
    // "The final inspection SOL-25-0007 was cancelled": the inspection, not the filing.
    const lead = ask.slice(0, m.index);
    const sentenceLead = lead.slice(Math.max(lead.lastIndexOf(". "), lead.lastIndexOf("\n")) + 1);
    return !/\binspections?\b/i.test(sentenceLead + m[0]);
  });
  const expiring = MBOX_EXPIRED.test(ask)
    || ask.split(SENTENCES).some((sentence) => MBOX_EXPIRES_IN.test(sentence) && !MBOX_ACCOUNT_WORDS.test(sentence));
  const applicantAction = MBOX_APPLICANT_ACTION.test(ask.replace(MBOX_NO_ACTION, " "));
  const clock = MBOX_CLOCK.test(ask);
  return { closed, expiring, applicantAction, clock };
}

/** The attached files' names, read as words ("Invoice_SOL-25-0007.pdf" -> "Invoice SOL-25-0007"),
 *  for a cover email whose subject and body say nothing (#498). Names only: nothing is decoded. */
export function attachmentNamesOf(headers: Record<string, string>, encodedBody: string): string[] {
  const names: string[] = [];
  mimeAttachments(headers, encodedBody, (a) => {
    const name = String(a.filename || "").replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/[_+.]+/g, " ").trim();
    if (name && names.length < 5) names.push(name.slice(0, 120));
    return false; // names only: nothing is decoded or kept
  });
  return names;
}

/** Is this sender one already known to send permit / interconnection notices? (Relevance only:
 *  it decides that a person sees what no rule sorts, never what the notice means.) */
function fromKnownNoticeSender(from: string, prefilter: SenderPrefilter): boolean {
  return addressDomains(from).some((domain) => senderDomainPasses(domain, prefilter));
}

/** The shared host lists alone (government, permit platform, utility platform). */
const DEFAULT_NOTICE_SENDERS = buildSenderPrefilter({});

type MboxBucketParts = { askText: string; subject: string; newest: string; knownSender?: boolean };

function classifyMboxBucket(rawValue: string, rawParts: MboxBucketParts = { askText: rawValue, subject: "", newest: rawValue }): { bucket: MboxEmailBucket; workflow: MboxExtractedLearningRecord["workflow"]; confidence: number; stop?: StopNoticeKind; receipt?: boolean } {
  // Glued words read apart (#498): "HoldForReview", "ReadyToIssue", "Corrections_Required".
  const value = withGluedWordsApart(rawValue);
  const parts = { ...rawParts, askText: withGluedWordsApart(rawParts.askText), subject: withGluedWordsApart(rawParts.subject) };
  const lower = value.toLowerCase();
  const nem = /\b(nem|net meter|net-meter|interconnection|powerclerk|pto|permission to operate|customer generation|utility application|export|meter photo|inverter settings)\b/i.test(value);
  const permit = /\b(permit|building|electrical|inspection|inspector|plans examiner|ahj|jurisdiction|devhub|projectdox|epermitting|accela|energov)\b/i.test(value);
  // A UTILITY PLATFORM'S EMAIL IS ABOUT THE UTILITY'S APPLICATION, whatever else it says (#427). A
  // utility's closeout letter asks for "a revised, approved electrical inspection" and its design
  // approval names the "Inspection" still owed: the words "electrical" / "inspection" made it a
  // permit email and filed the utility's notice on the PERMIT track. The platform names below are
  // the ones the two word lists above already carry.
  const utilityPlatform = /\bpowerclerk\b/i.test(value);
  const permitPlatform = /\b(devhub|projectdox|epermitting|accela|energov)\b/i.test(value);
  // "Checksheet" is Portland's word for its correction letter ("A checksheet has been issued for your
  // permit") — without it the letter's "issued" bucketed it as a permit approval (#522). "Corrections",
  // "resubmittal" and "revision(s) needed / required" are #427's: "Notice of Required Revisions",
  // "Resubmittal Required", "Ready For Corrections Upload" and a utility's "Revision Needed" were missed.
  // Word families (#498): "Deficiency" / "deficiencies", "rejection", "Revisions" (plural, as a
  // notice's title), "resubmission required". "Denied" / "disapproved" read as the correction the
  // reading classifier already makes of them (permitMonitor.correctionPattern): a person answers it.
  const correctionWords = /\b(corrections?|required correction|deficien\w*|reject(?:ed|ions?)|denied|disapproved|revise|resubmit|resubmittal|resubmission\s+(?:required|needed)|revisions|revisions?\s+(?:needed|required|requested)|required\s+revisions?|review comments|not approved|failed review|plan check comments|check ?sheets?)\b/i.test(value);
  // A reply typed "issued" / "approved" that states no approval and lists things to fix, or an
  // "On Hold" that returns the plans, is a return for corrections (#615).
  const fixItemsListed = MBOX_FIX_ITEMS.test(parts.newest) && !MBOX_APPROVAL_STATED.test(parts.newest);
  const correction = correctionWords || fixItemsListed || MBOX_HOLD_RETURN.test(parts.askText);
  const approval = /\b(approved|approval|accepted|issued|issuance|ready to issue|ready for issue|permit issued|interconnection approved|application approved|pto granted|permission to operate)\b/i.test(value);
  const missingInfo = /\b(missing|incomplete|provide|please upload|please submit|required documents?|additional information|more information|cannot process|hold)\b/i.test(value);
  const fee = MBOX_FEE.test(value);
  const inspection = /\b(inspection|final inspection|inspection scheduled|inspection result|certificate of completion|coc|final notice|passed final)\b/i.test(value);
  const status = /\b(received|submitted|under review|in review|processing|routed|assigned|queued|pending review|status update)\b/i.test(value);
  const solarSignal = /\b(solar|photovoltaic|\bpv\b|battery|powerwall|ess|permit|inspection|interconnection|nem|net meter|customer generation|powerclerk)\b/i.test(value);
  const stage = noticeStageOf(parts.askText);
  const stop: StopNoticeKind | null = stopNoticeOf(parts.askText, "", { proseAlways: true })
    ?? (stage.closed ? "closed" : stage.expiring ? "expiring" : null);
  const askedNow = emailAsksForInformation(parts.askText);
  const receiptSubject = MBOX_RECEIPT_SUBJECT.test(parts.subject);
  const applicantAction = stage.applicantAction || stage.clock;
  const recordNamed = MBOX_RECORD_TOKEN_RE.test(parts.askText);
  const knownSender = Boolean(parts.knownSender);

  const workflow: MboxExtractedLearningRecord["workflow"] = utilityPlatform && !permitPlatform ? "nem" : nem && permit ? "both" : nem ? "nem" : permit ? "permit" : "unknown";
  // A notice with no NEM word is the jurisdiction's — an unknown track is a permit, never guessed
  // into the utility's queue (permitMonitor.trackKind).
  const permitOr = (w: MboxExtractedLearningRecord["workflow"]): MboxExtractedLearningRecord["workflow"] => (w === "unknown" ? "permit" : w);
  // A correction or stop with no solar word ("Project BLD23-00001 requires corrections", "Your
  // application has been voided") is still about a filing; the project match decides whose.
  //
  // A STAGE THE EMAIL STATES ABOUT A NAMED FILING is read, whatever else it lacks (#498): a stop, a
  // correction, a fee, an applicant action or a receipt, with a filing word or a record number.
  // Account housekeeping naming no record is dropped first, from any sender.
  // A hold or an issuance that names a record ("SOL-25-0007 HoldForReview", "Notice of issuance
  // SOL-25-0007") is a stage too, but not one a rule reads alone: it lands unsorted, for a person.
  const heldOrIssued = recordNamed && (approval || /\b(?:on\s+hold|hold\s+for\s+review|placed\s+on\s+hold)\b/i.test(parts.askText));
  const stated = Boolean(stop || correction || fee || applicantAction || receiptSubject || heldOrIssued);
  if (MBOX_HOUSEKEEPING.test(parts.askText) && !recordNamed && !stop && !correction && !applicantAction) {
    return { bucket: "spam_irrelevant", workflow, confidence: 0.9 };
  }
  if (!solarSignal && !(stated && (MBOX_FILING_WORDS.test(value) || recordNamed))) {
    // A known notice sender's mail about a filing is never dropped: a person opens it.
    if (knownSender && (stated || recordNamed || MBOX_FILING_WORDS.test(value) || approval || missingInfo || status)) {
      return { bucket: "agency_notice_unsorted", workflow: permitOr(workflow), confidence: 0.6 };
    }
    return { bucket: "spam_irrelevant", workflow, confidence: 0.96 };
  }
  // 1. A STOP FOR A PERSON: withdrawn / cancelled / void, a failed inspection, an expiring permit.
  if (stop) return { bucket: "stop_notice", workflow: permitOr(workflow), confidence: 0.88, stop };
  // 2. A RECEIPT OF WHAT WE SENT, said in the subject, whose body says nothing but "received" (no
  //    correction, denial, return, missing item or fee to pay now).
  //    The SUBJECT's own word is excused ("Corrections Upload Accepted"), never the body's.
  if (receiptSubject && !askedNow && !receiptSaysMore(parts.newest)) {
    return { bucket: "status_update", workflow: permitOr(workflow), confidence: 0.8, receipt: true };
  }
  // 3. A correction outranks a fee or an inspection the same letter mentions.
  if (correction && nem) return { bucket: "nem_correction", workflow: workflow === "permit" ? "both" : "nem", confidence: 0.9 };
  if (correction) return { bucket: "permit_correction", workflow: workflow === "nem" ? "both" : permitOr(workflow), confidence: 0.9 };
  if (fee) return { bucket: "fee_request", workflow: permitOr(workflow), confidence: 0.9 };
  // A utility's mention of the jurisdiction's inspection is not an inspection notice.
  if (inspection && workflow !== "nem") return { bucket: "inspection_final_notice", workflow: "permit", confidence: 0.88 };
  // An approval stated outright beats an ask that is not a present ask ("Once your system is installed
  // and inspected, please upload ..."): a design approval is not a request for information. A present
  // ask ("approved; please upload the signed form") still reads as the request it always did.
  if (MBOX_APPROVAL_STATED.test(parts.askText) && !emailAsksForInformation(parts.askText, { afterIsConditional: true }) && missingItemsAllLater(parts.askText)) {
    if (nem) return { bucket: "nem_approval", workflow: workflow === "permit" ? "both" : "nem", confidence: 0.88 };
    if (permit) return { bucket: "permit_approval", workflow: workflow === "nem" ? "both" : "permit", confidence: 0.88 };
  }
  if (missingInfo && nem) return { bucket: "nem_correction", workflow: workflow === "permit" ? "both" : "nem", confidence: 0.82 };
  if (missingInfo && permit) return { bucket: "missing_info_request", workflow: workflow === "nem" ? "both" : "permit", confidence: 0.82 };
  if (approval && nem) return { bucket: "nem_approval", workflow: workflow === "permit" ? "both" : "nem", confidence: 0.88 };
  if (approval && permit) return { bucket: "permit_approval", workflow: workflow === "nem" ? "both" : "permit", confidence: 0.88 };
  // A status email that asks or warns stays a status update: emailStatusText reads it as the agency
  // waiting on the applicant (emailOwesOrWarns), never "In review" (Helm's review of PR #523).
  if (status) return { bucket: "status_update", workflow, confidence: 0.74 };
  // THE AGENCY WAITS ON THE APPLICANT (#498): "Action Required", "returned to you", "Step Blocked",
  // or a consequence on a clock ("will be cancelled if not submitted in 30 days" is a warning, not a
  // cancellation). After a correction, a fee and an information request, which say what to do.
  if (applicantAction) return { bucket: "applicant_action", workflow: permitOr(workflow), confidence: 0.8 };
  // A notice about a filing that no rule above reads goes to a person (#498): any from a known
  // sender; from an unknown sender only a stage stated about a named record ("Notice of issuance
  // SOL-25-0007", "SOL-25-0007 HoldForReview"). A bare approval or ask word, or a dashed token alone,
  // from anyone else (a designer's spec sheet, a supplier's order, a crew's schedule) stays dropped
  // as on main (Helm's review of #540). An approval is never guessed from a bare "issuance".
  if (knownSender || heldOrIssued) return { bucket: "agency_notice_unsorted", workflow: permitOr(workflow), confidence: 0.6 };
  if (lower.trim()) return { bucket: "spam_irrelevant", workflow, confidence: 0.75 };
  return { bucket: "spam_irrelevant", workflow: "unknown", confidence: 0.99 };
}

// Words that make a message say something of its own: what classifyMboxBucket reads as a solar /
// permit / interconnection signal, and verdict words a notice states (denied, void, failed ...).
const NOTICE_SUBSTANCE = /\b(?:solar|photovoltaic|pv|battery|powerwall|ess|permits?|permitting|inspections?|inspector|interconnection|nem|net[\s-]?meter\w*|customer\s+generation|powerclerk|applications?|approv\w*|issued|issuance|deni\w*|reject\w*|void\w*|cancel\w*|withdr[ae]w\w*|fail\w*|pass(?:ed)?|correct\w*|revis\w*|resubmit\w*|missing|incomplete|required|requir\w*|fees?|payment|invoice|expir\w*|hold)\b/i;

/** Does the newest message, read alone, say nothing of its own (no bucket, no notice word)? Only
 *  then may an attached notice stand in for it (#428). */
function newestMessageSaysNothing(text: string): boolean {
  const t = String(text || "").trim();
  if (!t) return true;
  return classifyMboxBucket(t).bucket === "spam_irrelevant" && !NOTICE_SUBSTANCE.test(t);
}

/** Test hook: the bucket, workflow and stop kind of one message's text (pure). */
/**
 * ACCOUNT HOUSEKEEPING THAT NAMES NO RECORD (#473): a password reset, a sign-in code, a newsletter,
 * a survey. The one kind of "not relevant" mail the tracker drops without trying a match.
 */
export function mboxIsAccountHousekeeping(message: Pick<ClassifiedMboxMessage, "subject" | "newestText">): boolean {
  const ask = `${message.subject}\n${message.newestText}`;
  return MBOX_HOUSEKEEPING.test(ask) && !MBOX_RECORD_TOKEN_RE.test(ask);
}

/**
 * JOB MAIL THE WORDS DID NOT SORT (#473): a message the rules read as "not relevant" that the tracker
 * found to be job mail anyway (it names a job's record number, street line, account or meter, it is
 * a reply to our filing email, or it comes from a known notice sender). It is read as an unsorted
 * agency notice, so a person opens it: never as an approval or any other stage.
 */
export function asUnsortedJobNotice(message: ClassifiedMboxMessage): ClassifiedMboxMessage {
  return {
    ...message,
    record: {
      ...message.record,
      type: "agency_notice_unsorted",
      workflow: message.record.workflow === "unknown" ? "permit" : message.record.workflow,
      statusLabel: statusLabelForBucket("agency_notice_unsorted"),
      confidence: 0.6,
    },
  };
}

export function classifyMboxBucketForTest(combined: string, subject: string, newestMessage: string, opts: { knownSender?: boolean } = {}) {
  return classifyMboxBucket(combined, { askText: `${subject}\n${newestMessage}`, subject, newest: newestMessage, knownSender: opts.knownSender });
}

/**
 * DOES THIS EMAIL ASK THE APPLICANT FOR SOMETHING? (#522)
 *
 * The bucket classifier calls an email `missing_info_request` on loose words ("missing", "provide",
 * "hold"), which a plain receipt can also carry ("if anything is missing we will contact you"). So
 * the bucket alone is not enough to open a correction on a job — an email has to ASK, directly:
 * "please upload / submit / resubmit / revise / correct", "information needed / required /
 * requested", "we cannot process", "on hold pending". An ask led by a condition ("if", "should",
 * "may") or a negation ("no documents are missing") never counts. Pure; regex only.
 */
const INFORMATION_ASK = /\b(?:please\s+(?:re-?upload|upload|submit|resubmit|revise|correct)|(?:additional\s+)?(?:information|documents?|documentation|items?)\s+(?:is\s+|are\s+)?(?:needed|required|requested|missing|outstanding)|(?:cannot|can\s?not|unable\s+to)\s+(?:process|proceed|continue)|on\s+hold\s+(?:pending|until)|placed\s+on\s+hold|(?:application|submittal|submission|package)\s+(?:is|was)\s+incomplete|(?:missing|outstanding)\s+(?:elements?|items?)\s+(?:from|for|on|in)\s+(?:your|the|this)\s+[\w-]+(?:\s+[\w-]+)?\s+(?:are|is)\s+(?:as\s+follows|listed\s+below))\b/i;
const CONDITIONAL_OR_NEGATED = /\b(?:if|should|may|might|in\s+case|whether|no|none|nothing)\b/i;
// An ask for LATER ("Once your system is installed and inspected, please upload ..."). Counted as
// conditional only where the caller asks (classifyMboxBucket: does a stated approval stand?); the
// correction path keeps reading it as the ask it may be.
const AFTER_SOMETHING = /\b(?:once|after|when)\b/i;

export function emailAsksForInformation(text: string, opts: { afterIsConditional?: boolean } = {}): boolean {
  return String(text || "")
    .split(/(?<=[.!?])\s+|\n+/)
    .some((sentence) => {
      const ask = INFORMATION_ASK.exec(sentence);
      // Only what LEADS UP TO the ask can make it conditional or negated: "if more information is
      // needed" / "no documents are missing" do not ask; "please upload it no later than Friday"
      // and "please upload it; if you have questions, call" do.
      const lead = sentence.slice(0, ask?.index ?? 0);
      // "We have received the information requested" acknowledges an earlier ask; it asks nothing (#497).
      return Boolean(ask) && !CONDITIONAL_OR_NEGATED.test(lead) && !(opts.afterIsConditional && AFTER_SOMETHING.test(lead))
        && !acknowledgesRequestedInformation(sentence, ask!.index, ask![0]);
    });
}

// WHAT AN IMPORTED EMAIL ASKS FOR, read from the NEWEST message only (mimeText.currentMessageText:
// no quoted history, no signature block). Each pattern names the thing being asked for, not a word
// that can sit anywhere in an email: the back-test (2026-11-23) found a footer's "signature" filed as
// a missing owner signature and any "application"/"form" filed as a missing application form.
const MBOX_DEFICIENCY_PATTERNS: Array<{ re: RegExp; category: string; subcategory: string; action: string; doc: string }> = [
  { re: /\brev(?:ision)?\.?\s+narrative\b/i, category: "Documentation", subcategory: "Revision Narrative", action: "Upload revision narrative.", doc: "Revision narrative" },
  {
    re: /\b(?:home)?owner'?s?\s+authori[sz]ation\b|\bletter\s+of\s+authori[sz]ation\b|\b(?:missing|required|requires?|needs?|provide|obtain|lacks?|without)\s+(?:a\s+|the\s+)?(?:(?:home)?owner'?s?\s+|customer'?s?\s+|applicant'?s?\s+|wet\s+)?signatures?\b|\b(?:not|un)\s?signed\b|\bmust\s+be\s+signed\b|\bsign(?:ed)?\s+(?:and|&)\s+(?:dated?|return)/i,
    category: "Documentation", subcategory: "Owner Authorization", action: "Upload signed owner authorization/application.", doc: "Signed application / owner authorization",
  },
  { re: /\bmeter\s+(?:photo|picture|image)s?\b/i, category: "Utility/NEM", subcategory: "Meter Photo", action: "Upload legible meter photo that matches parsed meter number.", doc: "Meter photo" },
  { re: /\b(?:copy\s+of\s+(?:the\s+|a\s+)?utility\s+bill|utility\s+bill\s+(?:is\s+)?(?:required|needed|missing)|account\s+holder\s+(?:name\s+)?(?:does\s+not|doesn'?t)\s+match|account\s+verification|(?:incorrect|invalid|missing)\s+account\s+number)\b/i, category: "Utility/NEM", subcategory: "Account Verification", action: "Upload/verify utility bill account holder, account number, and service address.", doc: "Utility bill / account / meter evidence" },
  { re: /\b(?:ul\s?)?1741(?:-?sb)?\b|\binverter\s+settings?\b|\bsmart\s+inverter\b|\bieee\s?1547\b/i, category: "Utility/NEM", subcategory: "Inverter Settings", action: "Upload inverter settings / UL 1741 SB evidence.", doc: "UL 1741 SB / inverter settings evidence" },
  { re: /\bsingle[\s-]line\b|\bone[\s-]line\b|\bsld\b|\b(?:3|three)[\s-]line\b/i, category: "Electrical", subcategory: "One-Line / SLD", action: "Revise/upload one-line or SLD.", doc: "Electrical one-line / SLD / 3-line" },
  { re: /\b(?:site|plot|roof)\s+plan\b/i, category: "Documentation", subcategory: "Site/Roof Plan", action: "Revise/upload site or roof plan.", doc: "Site / plot plan" },
  { re: /\bfire\s+(?:access|pathways?|setbacks?|clearances?|code)\b|\b(?:access\s+)?pathways?\b|\bsetbacks?\b/i, category: "Design", subcategory: "Fire Pathway", action: "Add fire pathway/setback evidence to plan set.", doc: "Fire access pathway plan" },
  { re: /\b(?:rafters?|truss(?:es)?|framing|structural|engineer(?:ing|ed)?\s+(?:letter|calcs?|calculations?|report|review)|(?:pe|wet|engineer'?s?)\s+stamp|stamped)\b/i, category: "Structural", subcategory: "Framing/Engineering", action: "Provide structural/framing evidence or stamped engineering.", doc: "Roof framing plan or structural documentation" },
  { re: /\b(?:labels?|placards?)\b/i, category: "Electrical", subcategory: "Labels/Placards", action: "Upload label/placard schedule.", doc: "PV label / placard schedule" },
  {
    re: /\b(?:complete|completed|submit|fill(?:ed)?\s+out|provide|upload|attach|missing|incomplete|revise|correct)\s+(?:the\s+|a\s+|an\s+|your\s+)?(?:[\w-]+\s+){0,3}(?:application|form)s?\b|\b(?:application|form)s?\s+(?:is\s+|are\s+|was\s+)?(?:incomplete|missing|required|not\s+(?:complete|signed))\b/i,
    category: "Documentation", subcategory: "Application Form", action: "Complete and upload required application form.", doc: "Required application form",
  },
];

// A plan-review correction stated outright, not only an "information needed" ask (emailAsksForInformation).
const MBOX_CORRECTION_STATED = /\b(?:corrections?\s+(?:are\s+|is\s+)?(?:required|needed)|deficienc(?:y|ies)|(?:plan\s+(?:check|review)|review)\s+comments|check\s?sheets?|not\s+approved|(?:was|has\s+been|is)\s+rejected|(?:revise|correct)\s+and\s+resubmit|please\s+resubmit|failed\s+review)\b/i;

/**
 * Category, action and document for an imported email — ONLY when it is a real deficiency request:
 * a correction bucket, the newest message ASKS (emailAsksForInformation) or states a correction, and
 * it names a specific thing. A notice ("has been assigned to your application", "is under review"),
 * a generic "additional information is required, log in to view" and an approval carry none: they
 * stay timeline/status records and are never filed as a correction example or a required document.
 * Fee and inspection emails keep their own categories (they are not deficiencies).
 */
function correctionTaxonomy(askText: string, bucket: MboxEmailBucket): { category: string | null; subcategory: string | null; requiredAction: string | null; docs: string[] } {
  // Worded so the reading of the email never hears its own words: "fee due before issuance" read
  // as "Ready for issue" on every emailed fee request (#427), an intake fee included.
  if (bucket === "fee_request") return { category: "Fees", subcategory: "Payment", requiredAction: "Record the fee the agency asked for; a person pays it on the portal.", docs: [] };
  if (bucket === "inspection_final_notice") return { category: "Inspection", subcategory: "Final notice", requiredAction: "Record inspection/final status and update project stage.", docs: [] };
  const none = { category: null, subcategory: null, requiredAction: null, docs: [] as string[] };
  if (bucket !== "permit_correction" && bucket !== "nem_correction" && bucket !== "missing_info_request") return none;
  if (!emailAsksForInformation(askText) && !MBOX_CORRECTION_STATED.test(askText)) return none;
  const hit = MBOX_DEFICIENCY_PATTERNS.find((p) => p.re.test(askText));
  return hit ? { category: hit.category, subcategory: hit.subcategory, requiredAction: hit.action, docs: [hit.doc] } : none;
}

/** An attached letter from the line that holds its first ask or stated correction (the whole text
 *  when it has none). */
function fromFirstAsk(text: string): string {
  const value = String(text || "");
  const at = [INFORMATION_ASK.exec(value)?.index, MBOX_CORRECTION_STATED.exec(value)?.index]
    .filter((i): i is number => typeof i === "number")
    .sort((a, b) => a - b)[0];
  if (at === undefined) return value;
  return value.slice(value.lastIndexOf("\n", at) + 1);
}

function statusLabelForBucket(bucket: MboxEmailBucket): string {
  const map: Record<MboxEmailBucket, string> = {
    permit_approval: "Permit approved/issued",
    permit_correction: "Permit correction",
    nem_approval: "NEM/interconnection approved",
    nem_correction: "NEM/interconnection correction",
    status_update: "Status update",
    missing_info_request: "Missing information request",
    fee_request: "Fee request",
    inspection_final_notice: "Inspection/final notice",
    stop_notice: "Stop: a person checks",
    applicant_action: "Action required from the applicant",
    agency_notice_unsorted: "Agency notice, not sorted: a person opens it",
    spam_irrelevant: "Irrelevant",
  };
  return map[bucket];
}

function timelineSignalForBucket(bucket: MboxEmailBucket): string | null {
  if (bucket === "permit_approval") return "permit_approved";
  if (bucket === "nem_approval") return "nem_approved";
  if (bucket === "permit_correction" || bucket === "nem_correction" || bucket === "missing_info_request") return "correction_or_missing_info";
  if (bucket === "fee_request") return "fee_due";
  if (bucket === "inspection_final_notice") return "inspection_or_final";
  if (bucket === "status_update") return "review_status";
  if (bucket === "stop_notice") return "stop_for_person";
  if (bucket === "applicant_action") return "applicant_action";
  if (bucket === "agency_notice_unsorted") return "notice_for_person";
  return null;
}

function isPreventableBucket(bucket: MboxEmailBucket): boolean {
  return bucket === "permit_correction" || bucket === "nem_correction" || bucket === "missing_info_request" || bucket === "fee_request";
}

function splitMboxMessages(mboxText: string): string[] {
  const normalized = mboxText.replace(/\r\n/g, "\n");
  return normalized
    .split(/\n(?=From [^\n]+\n)/g)
    .map((message) => message.trim())
    .filter(Boolean);
}

/**
 * One mbox message: its headers, the READABLE body (MIME decoded: mimeText.decodeMimeBody), the
 * decoded subject, and `rawBody`, the body exactly as this reader used to return it. rawBody and the
 * raw subject header are what a message's source signature is made of, frozen: a mailbox imported
 * or watched before decoding is still recognised, so nothing is imported twice and a watched
 * mailbox's old notices are never matched to a job again.
 */
function parseHeaderBlock(rawHeaders: string): Record<string, string> {
  const headers: Record<string, string> = {};
  let current = "";
  for (const line of rawHeaders.split("\n")) {
    if (/^\s/.test(line) && current) {
      headers[current] = `${headers[current]} ${line.trim()}`;
      continue;
    }
    const index = line.indexOf(":");
    if (index > 0) {
      current = line.slice(0, index).toLowerCase();
      headers[current] = line.slice(index + 1).trim();
    }
  }
  return headers;
}

/** A message's headers only (what parseMessage reads), without splitting its body: the sender
 *  prefilter and the date window decide from these before the body is touched. */
function messageHeaders(message: string): Record<string, string> {
  const cleaned = message.replace(/^From [^\n]+\n/, "");
  const end = cleaned.indexOf("\n\n");
  return parseHeaderBlock(end >= 0 ? cleaned.slice(0, end) : cleaned);
}

function parseMessage(message: string): { headers: Record<string, string>; body: string; rawBody: string; encodedBody: string; decodedBody: string; subject: string } {
  const cleaned = message.replace(/^From [^\n]+\n/, "");
  const [rawHeaders, ...bodyParts] = cleaned.split(/\n\n/);
  const headers = parseHeaderBlock(rawHeaders);
  const encodedBody = bodyParts.join("\n\n");
  const rawBody = encodedBody.replace(/--[a-z0-9_=-]+/gi, "\n");
  // decodedBody is "" when the message has no readable text part; body then falls back to the raw text.
  const decodedBody = decodeMimeBody(headers, encodedBody);
  const body = decodedBody || rawBody;
  return { headers, body, rawBody, encodedBody, decodedBody, subject: decodeEncodedWords(headers.subject || "") };
}

function safeDate(value: string): string {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : nowIso();
}

function buildMboxLearningRecord(input: {
  combined: string;
  /** The decoded body (parseMessage): the newest message of it is what the email asks. */
  body: string;
  /** The body is the attached notice's text (#428): a letter, not a reply chain. */
  bodyFromAttachment?: boolean;
  subject: string;
  from: string;
  date: string;
  defaults: { state?: string; ahj?: string; utility?: string };
  /** The attached files' names (attachmentNamesOf): read only when the email itself says nothing. */
  attachmentNames?: string[];
  /** Who is known to send notices (mboxNotice.buildSenderPrefilter); default: the shared host lists. */
  senderPrefilter?: SenderPrefilter;
}): { record: MboxExtractedLearningRecord; state: string; portalName: string; knownSender: boolean } {
  // What this email asks is read from its newest message only, never the quoted history or footer.
  // An attached letter has no reply chain (its signature rule "______" is not a quote marker): it is
  // read from its first ask on, so the sample is the ask and not the letterhead and addressee.
  const newest = input.bodyFromAttachment ? fromFirstAsk(input.body) : currentMessageText(input.body);
  // A COVER EMAIL ("See attached", a pointer and a footer) is read by its attachments' NAMES (#498):
  // "Invoice_SOL-25-0007.pdf" says what the cover does not.
  const names = (input.attachmentNames ?? []).filter(Boolean);
  const cover = names.length > 0 && newestMessageSaysNothing(`${input.subject}\n${newest}`.replace(/^\s*(?:re|fwd?|fw)\s*:\s*/i, ""));
  const attachmentLine = cover ? `\nAttachment: ${names.join("; ")}` : "";
  const askText = `${input.subject}\n${newest}${attachmentLine}`;
  const knownSender = fromKnownNoticeSender(input.from, input.senderPrefilter ?? DEFAULT_NOTICE_SENDERS);
  const bucket = classifyMboxBucket(`${input.combined}${attachmentLine}`, { askText, subject: input.subject, newest, knownSender });
  const utility = input.defaults.utility || inferUtility(input.combined);
  const jurisdiction = input.defaults.ahj || inferAhj(input.combined);
  const state = input.defaults.state || inferState(input.combined, jurisdiction, utility);
  const portalName = inferPortal(input.combined, state);
  const taxonomy = correctionTaxonomy(askText, bucket.bucket);
  // A readable sample: the subject and the newest message, redacted (was headers and HTML noise).
  const sample = redactSample(askText);
  const record: MboxExtractedLearningRecord = {
    source: "email",
    type: bucket.bucket,
    workflow: bucket.workflow,
    jurisdiction: jurisdiction || null,
    utility: utility || null,
    projectAddress: extractAddressHash(input.combined) ? "REDACTED" : null,
    projectAddressHash: extractAddressHash(input.combined) || null,
    portalName: portalName || null,
    correctionCategory: taxonomy.category,
    correctionSubcategory: taxonomy.subcategory,
    requiredAction: taxonomy.requiredAction,
    preventable: isPreventableBucket(bucket.bucket),
    requiredDocuments: taxonomy.docs,
    timelineSignal: timelineSignalForBucket(bucket.bucket),
    // A stop says which stop; a receipt says it is one (emailStatusText reads both).
    statusLabel: bucket.stop ? STOP_NOTICE_LABELS[bucket.stop] : bucket.receipt ? MBOX_RECEIPT_STATUS_LABEL : statusLabelForBucket(bucket.bucket),
    classifier: "deterministic",
    confidence: bucket.confidence,
    sample,
    occurredAt: safeDate(input.date),
  };
  return { record, state, portalName, knownSender };
}

/**
 * A UTILITY'S NOTICE IS READ FROM ITS SUBJECT ALONE (#504). A utility portal's notice body restates
 * the whole process ("Once approved and your city inspection is received, you will be granted
 * permission to operate"), so read as a status the body says approved, and its "inspection" made the
 * notice the AHJ's. When the sender speaks for the job's utility, the subject names the stage:
 * "Revision Needed", "Application Received", "AHJ Inspection Received", "Approved",
 * "Permission to Operate Granted", "Cancelled as requested".
 *
 * Returns the bucket and label the subject alone gives, always on the utility's track. A subject that
 * says nothing a rule reads keeps the body's stop or ask (a person's check), never the body's approval:
 * that becomes a notice a person opens. "Approved" is the approval to build, which the NEM track's
 * reading already takes as its approval (permitMonitor, operator ruling 2026-09-26).
 */
export function utilityNoticeRecordOf(subject: string, bodyRecord: Pick<MboxExtractedLearningRecord, "type" | "statusLabel">): { type: MboxEmailBucket; statusLabel: string } {
  const said = `Interconnection notice: ${String(subject || "")}`;
  const read = classifyMboxBucket(said, { askText: said, subject: String(subject || ""), newest: said, knownSender: true });
  const nemBucket = (bucket: MboxEmailBucket): MboxEmailBucket => {
    if (bucket === "permit_correction" || bucket === "missing_info_request") return "nem_correction";
    if (bucket === "permit_approval") return "nem_approval";
    // The AHJ's inspection, as the utility reports it, is a stage on the utility's record.
    if (bucket === "inspection_final_notice") return "status_update";
    return bucket;
  };
  if (read.bucket !== "agency_notice_unsorted" && read.bucket !== "spam_irrelevant") {
    const type = nemBucket(read.bucket);
    return {
      type,
      statusLabel: read.stop ? STOP_NOTICE_LABELS[read.stop] : read.receipt ? MBOX_RECEIPT_STATUS_LABEL : statusLabelForBucket(type),
    };
  }
  const body = nemBucket(bodyRecord.type);
  if (body === "nem_approval" || body === "permit_approval" || body === "status_update" || body === "spam_irrelevant") {
    return { type: "agency_notice_unsorted", statusLabel: statusLabelForBucket("agency_notice_unsorted") };
  }
  return { type: body, statusLabel: body === bodyRecord.type && bodyRecord.statusLabel ? bodyRecord.statusLabel : statusLabelForBucket(body) };
}

/** A correction example is filed only for a real deficiency request: a correction bucket AND a
 *  specific category (correctionTaxonomy names one only when the email asks for that thing). */
function shouldCreateFailureExample(record: MboxExtractedLearningRecord): boolean {
  const correctionBucket = record.type === "permit_correction" || record.type === "nem_correction" || record.type === "missing_info_request";
  return correctionBucket && Boolean(record.correctionCategory && record.correctionSubcategory);
}

function correctionForMboxRecord(record: MboxExtractedLearningRecord): NonNullable<KnowledgeFacts["correction"]> {
  const classification = classifyCorrection(`${record.requiredAction || ""}\n${record.sample}`);
  return {
    bucket: classification.bucket,
    rootCause: [record.correctionCategory, record.correctionSubcategory].filter(Boolean).join(" / ") || classification.rootCause,
    requiredAction: record.requiredAction || classification.requiredAction,
    sample: record.sample,
  };
}

function mergeLlmRecord(base: MboxExtractedLearningRecord, llm: Partial<MboxExtractedLearningRecord> | null): MboxExtractedLearningRecord {
  if (!llm) return base;
  // A MODEL NEVER DROPS WHAT THE RULES KEPT (#498): a notice the rules read (or sent to a person as
  // unsorted) is not turned into "not relevant" by an enrichment answer.
  const llmType = (llm.type as MboxEmailBucket) || base.type;
  return {
    ...base,
    type: llmType === "spam_irrelevant" && base.type !== "spam_irrelevant" ? base.type : llmType,
    workflow: llm.workflow || base.workflow,
    jurisdiction: llm.jurisdiction || base.jurisdiction,
    utility: llm.utility || base.utility,
    portalName: llm.portalName || base.portalName,
    correctionCategory: llm.correctionCategory || base.correctionCategory,
    correctionSubcategory: llm.correctionSubcategory || base.correctionSubcategory,
    requiredAction: llm.requiredAction || base.requiredAction,
    preventable: typeof llm.preventable === "boolean" ? llm.preventable : base.preventable,
    requiredDocuments: Array.isArray(llm.requiredDocuments) && llm.requiredDocuments.length ? mergeUnique(base.requiredDocuments, llm.requiredDocuments, 30) : base.requiredDocuments,
    timelineSignal: llm.timelineSignal || base.timelineSignal,
    statusLabel: llm.statusLabel || base.statusLabel,
    classifier: "llm",
    confidence: typeof llm.confidence === "number" ? Math.max(base.confidence, Math.min(1, llm.confidence)) : base.confidence,
  };
}

export async function classifyMboxMessages(input: {
  mboxText: string;
  sourceLabel?: string;
  defaultState?: string;
  defaultAhj?: string;
  defaultUtility?: string;
  /** Hosts knowledge rows file at, and the operator's extra notice domains: their mail that no rule
   *  sorts goes to a person (#498). The shared host lists apply either way. */
  knownSenderHosts?: string[];
}): Promise<{ messages: ClassifiedMboxMessage[]; llmReviewRecommended: number }> {
  const sourceLabel = input.sourceLabel || "Imported MBOX";
  const senderPrefilter = buildSenderPrefilter({ knownHosts: input.knownSenderHosts ?? [] });
  const messages: ClassifiedMboxMessage[] = [];
  let llmReviewRecommended = 0;

  for (const raw of splitMboxMessages(input.mboxText).slice(0, 10000)) {
    const parsed = parseMessage(raw);
    const subject = parsed.subject;
    const from = decodeEncodedWords(parsed.headers.from || "");
    const date = parsed.headers.date || "";
    const body = parsed.body.slice(0, 12000);
    const combined = `${subject}\n${from}\n${body}`;
    // The signature is made of the RAW subject and body, frozen (parseMessage): see there.
    const { sourceSignature, legacySourceSignature } = mboxSourceSignatures(sourceLabel, parsed.headers.subject || "", date, parsed.rawBody.slice(0, 12000));
    const built = buildMboxLearningRecord({
      combined,
      body,
      subject,
      from,
      date,
      defaults: { state: input.defaultState, ahj: input.defaultAhj, utility: input.defaultUtility },
      attachmentNames: attachmentNamesOf(parsed.headers, parsed.encodedBody),
      senderPrefilter,
    });
    let record = built.record;
    if (record.confidence < 0.72 || record.type === "spam_irrelevant") {
      const llm = await enrichMboxLearningWithLlm({
        redactedEmailText: redactEmailText(combined),
        deterministicRecord: record,
      });
      if (llm) record = mergeLlmRecord(record, llm);
      else if (record.type !== "spam_irrelevant") llmReviewRecommended += 1;
    }
    messages.push({
      sourceSignature,
      legacySourceSignature,
      sourceLabel,
      subject,
      from,
      date,
      rawSearchText: combined,
      redactedText: redactEmailText(combined),
      newestText: currentMessageText(body),
      record,
      state: built.state,
      portalName: built.portalName,
      threadRefs: `${parsed.headers["in-reply-to"] || ""} ${parsed.headers.references || ""}`.trim(),
      knownSender: built.knownSender,
    });
  }

  return { messages, llmReviewRecommended };
}

// Stream messages out of a (potentially multi-GB) mbox file without ever
// holding the whole file — or even a >512MB slice — in a single JS string.
// readline yields one line at a time; we accumulate a message and flush it
// when the next mbox "From " separator line appears.
//
// THE WHOLE MAILBOX (#428). This used to stop at MBOX_MESSAGE_CAP = 10,000 messages; an export is
// newest first, so a 129,000-message box taught only its newest 8%. There is no message cap now.
// What bounds memory is one message at a time: a single message is kept to MBOX_MESSAGE_MAX_CHARS
// (a 40 MB video attachment is not a notice; its lines past the cap are dropped, the message is
// still read for its headers and text).
const MBOX_MESSAGE_MAX_CHARS = 32 * 1024 * 1024;
async function* streamMboxMessagesFromFile(filePath: string): AsyncGenerator<string> {
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  let current: string[] = [];
  let chars = 0;
  for await (const line of rl) {
    if (/^From .+/.test(line) && current.length) {
      const msg = current.join("\n").trim();
      current = [];
      chars = 0;
      if (msg) yield msg;
    }
    if (chars > MBOX_MESSAGE_MAX_CHARS) continue;
    current.push(line);
    chars += line.length + 1;
  }
  if (current.length) {
    const msg = current.join("\n").trim();
    if (msg) yield msg;
  }
}

async function* messagesFromArray(messages: string[]): AsyncGenerator<string> {
  for (const message of messages) yield message;
}

/** Options every mailbox import takes (#428). */
export type MboxImportOptions = {
  /** Classify only mail whose sender can send a notice (mboxNotice.messagePassesSenderPrefilter).
   *  On for the file doors; a pasted mailbox and the email tracker's watched file keep reading all. */
  senderPrefilter?: boolean;
  /** More sender domains the operator says send notices (an agency on a .org / .com domain). */
  senderDomains?: string[];
  /** Only messages dated inside this window (ISO date or timestamp; either end may be left open). */
  since?: string;
  until?: string;
};

/** Test seam: the model enrichment call (llm.enrichMboxLearningWithLlm). */
export type MboxImportDeps = { enrich?: typeof enrichMboxLearningWithLlm };

const MBOX_EXTRACTED_RECORDS_KEPT = 100;

/**
 * THE TEXT A MESSAGE IS CLASSIFIED FROM: its decoded body, or — when the newest message only points
 * to its attachment ("Please see attached document.") — the attached PDFs' text (mboxNotice.ts),
 * which then goes through everything a body goes through, redaction included. One answer for the
 * import and the relearn, so a relearn never reads a notice back down to its pointer line.
 */
async function noticeBody(parsed: ReturnType<typeof parseMessage>): Promise<{ body: string; bodyFromAttachment: boolean; attachment: "read" | "unreadable" | null }> {
  const body = parsed.body.slice(0, 12000);
  // THE EMAIL'S OWN WORDS ARE NEVER DROPPED (Helm's review of #472): the attachment stands in only
  // when the newest message, read alone, says nothing — a pointer and a footer, or no text at all.
  // "Corrections are required ... the marked-up plans are attached" is read as written.
  const newest = currentMessageText(parsed.decodedBody);
  if (!bodyOnlyPointsToAttachment(newest) || !newestMessageSaysNothing(newest)) return { body, bodyFromAttachment: false, attachment: null };
  const attached = await pdfAttachmentText(parsed.headers, parsed.encodedBody);
  if (attached.text) return { body: attached.text, bodyFromAttachment: true, attachment: "read" };
  return { body, bodyFromAttachment: false, attachment: attached.pdfs ? "unreadable" : null };
}

/** The hosts knowledge rows file at: a domain that takes filings sends that filing's notices. */
export function knowledgePortalHosts(db: AppDb): string[] {
  try {
    return db.query<{ portal_url: string }>("SELECT DISTINCT portal_url FROM permit_utility_knowledge WHERE portal_url IS NOT NULL AND portal_url != ''")
      .map((r) => portalHostOf(r.portal_url))
      .filter(Boolean);
  } catch {
    return [];
  }
}

// Shared importer: consumes a stream of raw mbox message blocks and learns from
// each. Both the in-memory (string) and streaming (file path) entry points use
// this so behavior stays identical regardless of how the messages were read.
//
// WHAT IS LEARNED HERE IS NEVER VERIFIED (rule 3's tiers: seeded < official < human-verified): every
// fact lands as confidence "learned", and a learned row's document list only ever ADVISES
// (requiredDocuments.kbApplicationDocItems) — a line in the one shape that blocks (a portal-required
// upload, requirementSlots.parsePortalRequiredUpload) is written only by a portal learn, never from mail.
async function runMboxImport(
  db: AppDb,
  rawMessages: AsyncIterable<string>,
  // orgId: the importing session's / job's org. Required — the failure rows are org-scoped.
  input: { orgId: string; sourceLabel?: string; defaultState?: string; defaultAhj?: string; defaultUtility?: string } & MboxImportOptions,
  deps: MboxImportDeps = {},
): Promise<MboxKnowledgeImportResult> {
  const enrich = deps.enrich ?? enrichMboxLearningWithLlm;
  const touched = new Set<string>();
  // The first records only (the result shows a sample): a whole mailbox is ~100k records.
  const extractedRecords: MboxExtractedLearningRecord[] = [];
  const keepRecord = (record: MboxExtractedLearningRecord): void => {
    if (extractedRecords.length < MBOX_EXTRACTED_RECORDS_KEPT) extractedRecords.push(record);
  };
  const bucketCounts = {
    permit_approval: 0,
    permit_correction: 0,
    nem_approval: 0,
    nem_correction: 0,
    status_update: 0,
    missing_info_request: 0,
    fee_request: 0,
    inspection_final_notice: 0,
    stop_notice: 0,
    applicant_action: 0,
    agency_notice_unsorted: 0,
    spam_irrelevant: 0,
  } satisfies Record<MboxEmailBucket, number>;
  let messagesScanned = 0;
  let learningEvents = 0;
  let failuresImported = 0;
  let skippedMessages = 0;
  let duplicateMessages = 0;
  let llmReviewRecommended = 0;
  let prefilteredOut = 0;
  let outsideDateWindow = 0;
  let attachmentNoticesRead = 0;
  let attachmentNoticesUnreadable = 0;
  // Which senders the prefilter dropped (domains only, counted): an agency on a .org / .com domain
  // that no knowledge row names is found here and added to senderDomains.
  const droppedDomains = new Map<string, number>();
  const sourceLabel = input.sourceLabel || "Imported MBOX";
  const noticeSenders = buildSenderPrefilter({ extraDomains: input.senderDomains, knownHosts: knowledgePortalHosts(db) });
  const prefilter = input.senderPrefilter ? noticeSenders : null;
  const since = windowBound(input.since);
  const until = windowBound(input.until, true);
  // Each agency's notice system (#502): sender domain and link hosts of the notices read below,
  // folded into the notice-system table once the import is done (noticeSystems.ts). Never wording.
  const noticeEvidence: import("./noticeSystems").NoticeEvidence[] = [];
  const noticeSystems = await import("./noticeSystems");
  // The importer's and its clients' own domains: their systems' mail is never an agency's (rule 6).
  const ownSites = noticeSystems.ownSitesOf(db);
  // What each agency's notices asked for in their "Comment:" lines (#430): seeded candidates, read
  // only from messages this import records (a duplicate was read when it was first imported).
  const agencyAsks = await import("./agencyReviewAsks");
  const askTally = agencyAsks.emptyAgencyAskTally();

  for await (const raw of rawMessages) {
    messagesScanned += 1;
    // BEFORE ANY CLASSIFICATION: the date window and the sender prefilter, from the headers alone.
    // A message they drop is never classified, never stored and never sent to a model.
    const headers = messageHeaders(raw);
    if (!dateInWindow(headers.date || "", since, until)) {
      outsideDateWindow += 1;
      continue;
    }
    let parsed: ReturnType<typeof parseMessage> | null = null;
    if (prefilter && !messagePassesSenderPrefilter(headers, prefilter, () => (parsed ??= parseMessage(raw)).body)) {
      prefilteredOut += 1;
      const domain = addressDomains(headers.from || "")[0] || "(no sender)";
      droppedDomains.set(domain, (droppedDomains.get(domain) ?? 0) + 1);
      continue;
    }
    parsed ??= parseMessage(raw);
    const subject = parsed.subject;
    const from = decodeEncodedWords(parsed.headers.from || "");
    const date = parsed.headers.date || "";
    // The signature is made of the RAW subject and body, frozen (parseMessage): see there.
    const { sourceSignature, legacySourceSignature } = mboxSourceSignatures(sourceLabel, parsed.headers.subject || "", date, parsed.rawBody.slice(0, 12000));
    if (db.get<Row>("SELECT id FROM mbox_learning_records WHERE source_signature IN (?, ?)", [sourceSignature, legacySourceSignature])) {
      duplicateMessages += 1;
      continue;
    }
    // "Please see attached document.": the notice is the attached PDF (noticeBody).
    const { body, bodyFromAttachment, attachment } = await noticeBody(parsed);
    if (attachment === "read") attachmentNoticesRead += 1;
    else if (attachment === "unreadable") attachmentNoticesUnreadable += 1;
    const combined = `${subject}\n${from}\n${body}`;

    const built = buildMboxLearningRecord({
      combined,
      body,
      bodyFromAttachment,
      subject,
      from,
      date,
      defaults: { state: input.defaultState, ahj: input.defaultAhj, utility: input.defaultUtility },
      attachmentNames: attachmentNamesOf(parsed.headers, parsed.encodedBody),
      senderPrefilter: noticeSenders,
    });
    let record = built.record;
    if (record.confidence < 0.72 || record.type === "spam_irrelevant") {
      const llm = await enrich({
        redactedEmailText: redactEmailText(combined),
        deterministicRecord: record,
      });
      if (llm) record = mergeLlmRecord(record, llm);
      else if (record.type !== "spam_irrelevant") llmReviewRecommended += 1;
    }
    bucketCounts[record.type] += 1;

    if (record.type === "spam_irrelevant") {
      skippedMessages += 1;
      keepRecord(record);
      continue;
    }

    const utility = record.utility || "";
    const ahj = record.jurisdiction || "";
    const state = built.state || inferState(combined, ahj, utility);
    const correction = shouldCreateFailureExample(record) ? correctionForMboxRecord(record) : undefined;
    const facts: KnowledgeFacts = {
      state,
      ahj,
      utility,
      portalName: record.portalName || built.portalName,
      // Never the one line shape that blocks a filing (see above): mail only ever advises.
      requiredDocuments: record.requiredDocuments.filter((line) => !parsePortalRequiredUpload(line)),
      timelineNote: record.timelineSignal ? `${record.statusLabel}: ${record.timelineSignal}` : undefined,
      correction,
      sources: [learnedSource(shouldCreateFailureExample(record) ? "learned_correction" : "learned_permit_status", sourceLabel)],
      confidence: "learned",
      notes: bodyFromAttachment
        ? "Imported from an MBOX permitting/NEM notice whose text was in its attached PDF. Raw email and attachment were not stored; extracted record is redacted."
        : "Imported from MBOX permitting/NEM message. Raw email was not stored; extracted record is redacted.",
    };
    const profile = upsertKnowledge(db, facts, {
      projectId: null,
      eventType: "mbox.learned",
      details: {
        bucket: record.type,
        workflow: record.workflow,
        subject: redactSample(subject),
        fromDomain: (from.match(/@([^>\s]+)/)?.[1] || "").toLowerCase(),
        hasDate: Boolean(date),
        fromAttachment: bodyFromAttachment,
        correctionCategory: record.correctionCategory,
        correctionSubcategory: record.correctionSubcategory,
        preventable: record.preventable,
        classifier: record.classifier,
      },
    });
    touched.add(profile.profileKey);
    const inserted = insertMboxLearningRecord(db, {
      record,
      sourceSignature,
      sourceLabel,
      state,
      profileKey: profile.profileKey,
    });
    if (!inserted) {
      duplicateMessages += 1;
      continue;
    }
    keepRecord(record);
    learningEvents += 1;
    const recipients = [parsed.headers.to, parsed.headers.cc, parsed.headers["delivered-to"], parsed.headers["x-original-to"]].filter(Boolean).join(", ");
    const evidence = noticeSystems.noticeEvidenceOf({ state, agency: ahj, workflow: record.workflow, from, to: recipients, body: parsed.decodedBody || parsed.rawBody, date }, ownSites);
    if (evidence) noticeEvidence.push(evidence);
    try {
      agencyAsks.addAgencyAskTally(askTally, agencyAsks.learnAgencyReviewAsks(db, {
        state, ahj, utility, workflow: record.workflow, date, body, bodyFromAttachment,
        fromOwnSite: noticeSystems.sitesNamedIn(from).some((site) => ownSites.has(site)),
      }));
    } catch (err) {
      // A candidate is never worth the import: the message's record and example are already written.
      logger.warn("knowledge", `agency review asks not recorded: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (facts.correction) {
      insertHistoricalFailureExample(db, {
        orgId: input.orgId,
        facts,
        correction: facts.correction,
        sourceType: "mbox",
        sourceLabel,
        occurredAt: record.occurredAt,
        signatureSeed: sourceSignature,
      });
      failuresImported += 1;
    }
  }

  let noticeSystemResult: MboxKnowledgeImportResult["noticeSystems"];
  try {
    noticeSystemResult = noticeSystems.recordNoticeEvidence(db, noticeEvidence);
  } catch (err) {
    logger.warn("knowledge", `notice systems not recorded: ${err instanceof Error ? err.message : String(err)}`);
  }

  return {
    messagesScanned,
    learningEvents,
    failureExamplesImported: failuresImported,
    profilesTouched: touched.size,
    skippedMessages,
    duplicateMessages,
    llmReviewRecommended,
    prefilteredOut,
    prefilteredSenderDomains: [...droppedDomains].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 20).map(([domain, count]) => ({ domain, count })),
    outsideDateWindow,
    attachmentNoticesRead,
    attachmentNoticesUnreadable,
    bucketCounts,
    ...(noticeSystemResult ? { noticeSystems: noticeSystemResult } : {}),
    agencyAsks: askTally,
    extractedRecords,
  };
}

export async function importMboxKnowledge(
  db: AppDb,
  input: { orgId: string; mboxText: string; sourceLabel?: string; defaultState?: string; defaultAhj?: string; defaultUtility?: string } & MboxImportOptions,
  deps: MboxImportDeps = {},
): Promise<MboxKnowledgeImportResult> {
  return runMboxImport(db, messagesFromArray(splitMboxMessages(input.mboxText)), input, deps);
}

// Streaming variant for large local files — never loads the whole mbox into a
// string, so multi-GB Gmail/Outlook exports import without blowing the heap or
// Node's ~512MB max-string limit. The FILE doors prefilter by sender unless told otherwise (#428).
export async function importMboxKnowledgeFromFile(
  db: AppDb,
  input: { orgId: string; filePath: string; sourceLabel?: string; defaultState?: string; defaultAhj?: string; defaultUtility?: string } & MboxImportOptions,
  deps: MboxImportDeps = {},
): Promise<MboxKnowledgeImportResult> {
  return runMboxImport(db, streamMboxMessagesFromFile(input.filePath), { ...input, senderPrefilter: input.senderPrefilter ?? true }, deps);
}

export type MboxRelearnResult = {
  messagesScanned: number;
  /** Messages found among the earlier imports (by source signature, under any import label). */
  matched: number;
  /** Messages never imported before: left alone (an import imports them). */
  notImported: number;
  bucketChanged: number;
  failureExamplesBefore: number;
  failureExamplesAfter: number;
  /** Real deficiency requests per category after the re-read: names and counts only. */
  byCategory: Record<string, number>;
  profilesRebuilt: number;
  dryRun: boolean;
  /** The agencies' review asks read from the matched messages' "Comment:" lines (#430); on a dry run
   *  counted, nothing written. */
  agencyAsks: AgencyAskTally;
};

/**
 * RE-READ A MAILBOX THAT WAS ALREADY IMPORTED, WITH THE CURRENT READER (2026-11-23 back-test).
 *
 * The earlier reader classified raw MIME, so its stored records and correction examples are wrong.
 * A plain re-import cannot fix them: every message is recognised as a duplicate and skipped. This
 * finds each message's earlier record (by its frozen source signature, under every import label on
 * file), re-reads it, and replaces in place: the record's bucket, category, action, documents and
 * sample; its correction example is removed, and filed again only for a real deficiency request.
 * The shared rollup of every profile touched is then rebuilt from the examples
 * (rebuildKnowledgeRollup), so the old counts leave it.
 *
 * WHERE a record belongs (state, AHJ, utility, profile) is kept as stored: this re-reads what an
 * email says, it never moves knowledge to another place. Deterministic only (no model call). A
 * required-document line an earlier import merged into a shared profile is not removed (it cannot be
 * told apart from other sources); new imports add one only for a real deficiency request.
 * dryRun: counts only, nothing written (the database may be opened read-only).
 */
async function relearnMboxMessages(
  db: AppDb,
  rawMessages: AsyncIterable<string>,
  input: { orgId: string; dryRun?: boolean },
): Promise<MboxRelearnResult> {
  const dryRun = Boolean(input.dryRun);
  const labels = db.query<Row>("SELECT DISTINCT source_label FROM mbox_learning_records").map((r) => text(r.source_label));
  // An already-imported mailbox teaches its agencies' review asks here (#430): a plain re-import
  // skips every message as a duplicate. Idempotent: a notice read twice moves no date.
  const agencyAsks = await import("./agencyReviewAsks");
  const noticeSystems = await import("./noticeSystems");
  const ownSites = noticeSystems.ownSitesOf(db);
  const result: MboxRelearnResult = {
    messagesScanned: 0, matched: 0, notImported: 0, bucketChanged: 0,
    failureExamplesBefore: 0, failureExamplesAfter: 0, byCategory: {}, profilesRebuilt: 0, dryRun,
    agencyAsks: agencyAsks.emptyAgencyAskTally(),
  };
  const touched = new Set<string>();
  const relearnSenders = buildSenderPrefilter({ knownHosts: knowledgePortalHosts(db) });
  for await (const raw of rawMessages) {
    result.messagesScanned += 1;
    const parsed = parseMessage(raw);
    const date = parsed.headers.date || "";
    let row: Row | null | undefined;
    let sigs: { sourceSignature: string; legacySourceSignature: string } | null = null;
    for (const label of labels) {
      const s = mboxSourceSignatures(label, parsed.headers.subject || "", date, parsed.rawBody.slice(0, 12000));
      row = db.get<Row>("SELECT * FROM mbox_learning_records WHERE source_signature IN (?, ?)", [s.sourceSignature, s.legacySourceSignature]);
      if (row) { sigs = s; break; }
    }
    if (!row || !sigs) { result.notImported += 1; continue; }
    result.matched += 1;
    const subject = parsed.subject;
    const from = decodeEncodedWords(parsed.headers.from || "");
    const { body, bodyFromAttachment } = await noticeBody(parsed);
    const built = buildMboxLearningRecord({
      combined: `${subject}\n${from}\n${body}`,
      body,
      bodyFromAttachment,
      subject,
      from,
      date,
      defaults: { state: text(row.state), ahj: text(row.jurisdiction), utility: text(row.utility) },
      attachmentNames: attachmentNamesOf(parsed.headers, parsed.encodedBody),
      senderPrefilter: relearnSenders,
    });
    const record = built.record;
    if (record.type !== text(row.bucket)) result.bucketChanged += 1;
    const oldExamples = db.query<Row>(
      "SELECT id, profile_key, org_id FROM historical_failure_examples WHERE source_type = 'mbox' AND source_signature IN (?, ?)",
      [signatureFor(sigs.sourceSignature), signatureFor(sigs.legacySourceSignature)],
    );
    result.failureExamplesBefore += oldExamples.length;
    const file = shouldCreateFailureExample(record);
    if (file) {
      result.failureExamplesAfter += 1;
      const key = text(record.correctionSubcategory);
      result.byCategory[key] = (result.byCategory[key] ?? 0) + 1;
    }
    if (record.type !== "spam_irrelevant") {
      agencyAsks.addAgencyAskTally(result.agencyAsks, agencyAsks.learnAgencyReviewAsks(db, {
        state: text(row.state), ahj: text(row.jurisdiction), utility: text(row.utility), workflow: record.workflow,
        date, body, bodyFromAttachment, fromOwnSite: noticeSystems.sitesNamedIn(from).some((site) => ownSites.has(site)),
      }, { dryRun }));
    }
    if (dryRun) continue;
    db.transaction(() => {
      db.run(
        `UPDATE mbox_learning_records SET bucket = ?, workflow = ?, correction_category = ?, correction_subcategory = ?,
           required_action = ?, preventable = ?, required_documents_json = ?, timeline_signal = ?, status_label = ?,
           classifier = ?, confidence = ?, sample = ?
         WHERE id = ?`,
        [
          record.type, record.workflow, record.correctionCategory || "", record.correctionSubcategory || "",
          record.requiredAction || "", record.preventable ? 1 : 0, asJson(record.requiredDocuments), record.timelineSignal || "",
          record.statusLabel || "", record.classifier, record.confidence, record.sample, text(row!.id),
        ],
      );
      for (const old of oldExamples) {
        db.run("DELETE FROM historical_failure_examples WHERE id = ?", [text(old.id)]);
        touched.add(text(old.profile_key));
      }
      if (file) {
        const facts: KnowledgeFacts = {
          state: text(row!.state),
          ahj: text(row!.jurisdiction),
          utility: text(row!.utility),
          portalName: text(row!.portal_name),
          correction: correctionForMboxRecord(record),
          sources: [learnedSource("learned_correction", text(row!.source_label))],
          confidence: "learned",
        };
        insertHistoricalFailureExample(db, {
          orgId: text(oldExamples[0]?.org_id) || input.orgId,
          facts,
          correction: facts.correction!,
          sourceType: "mbox",
          sourceLabel: text(row!.source_label),
          occurredAt: record.occurredAt,
          signatureSeed: text(row!.source_signature),
        });
        touched.add(profileKey(facts));
      }
    });
  }
  if (!dryRun) {
    for (const key of touched) if (key) rebuildKnowledgeRollup(db, key);
    result.profilesRebuilt = [...touched].filter(Boolean).length;
  }
  return result;
}

export async function relearnMboxKnowledgeFromFile(
  db: AppDb,
  input: { orgId: string; filePath: string; dryRun?: boolean },
): Promise<MboxRelearnResult> {
  return relearnMboxMessages(db, streamMboxMessagesFromFile(input.filePath), input);
}

export async function relearnMboxKnowledge(
  db: AppDb,
  input: { orgId: string; mboxText: string; dryRun?: boolean },
): Promise<MboxRelearnResult> {
  return relearnMboxMessages(db, messagesFromArray(splitMboxMessages(input.mboxText)), input);
}

export function learnFromPermitStatus(
  db: AppDb,
  project: ProjectRecord,
  statusCheck: PermitStatusCheck,
  target?: { jurisdiction?: string; portalName?: string; portalUrl?: string; createdAt?: string | null } | null,
  eventType = "permit_status.learned",
): PermitUtilityKnowledgeProfile | null {
  // No timeline and no per-check note any more: a check is a LOOK, not a milestone. Turnaround
  // is measured once per (project, track, milestone) in permit_timeline_samples
  // (timelineSamples.ts recordTimelineSample) and the KB's timeline fields are derived from it.
  return upsertProjectKnowledge(
    db,
    project.id,
    {
      state: project.state,
      ahj: target?.jurisdiction || project.ahj || project.city,
      utility: project.utility,
      portalName: target?.portalName,
      portalUrl: target?.portalUrl,
      requiredDocuments: projectDocs(project),
      sources: [learnedSource("learned_permit_status", "Permit monitor status check")],
      confidence: "learned",
      notes: "Timeline learned from permit/utility monitor status checks.",
    },
    {
      eventType,
      details: {
        outcome: statusCheck.outcome,
        statusLabel: statusCheck.statusLabel,
        confidence: statusCheck.confidence,
        reviewedByAhj: statusCheck.reviewedByAhj,
        readyForIssue: statusCheck.readyForIssue,
      },
    },
  );
}

export function learnFromSubmissionConfirmation(
  db: AppDb,
  project: ProjectRecord,
  input: { applicationNumber?: string; permitNumber?: string; confirmationNumber?: string },
  eventType = "submission.confirmed",
): PermitUtilityKnowledgeProfile | null {
  const portal = portalFromProject(project);
  return upsertProjectKnowledge(
    db,
    project.id,
    {
      state: project.state,
      ahj: project.ahj || project.city,
      utility: project.utility,
      portalName: portal.portalName,
      portalUrl: portal.portalUrl,
      requiredDocuments: projectDocs(project),
      sources: [learnedSource("learned_project", "Submission confirmation captured")],
      confidence: "learned",
      notes: "Legal submit confirmation captured manually; future status checks can use this as timeline start.",
    },
    {
      eventType,
      details: {
        hasApplicationNumber: Boolean(input.applicationNumber),
        hasPermitNumber: Boolean(input.permitNumber),
        hasConfirmationNumber: Boolean(input.confirmationNumber),
      },
    },
  );
}

// Learn from a historical document WITHOUT creating a project. Used by the
// batch past-project scanner: it feeds AHJ/utility requirements, required-document
// lists, and correction patterns into the knowledge base so future live projects
// benefit, but never persists a project row or any PII.
export interface HistoricalDocFacts {
  /** The scanning job's org. The failure row is org-scoped; the shared profile is not. */
  orgId: string;
  state?: string;
  ahj?: string;
  utility?: string;
  portalName?: string;
  requiredDocuments?: string[];
  notes?: string;
  /** PRIVATE provenance (e.g. the file name). Past-project file names are
   *  "First Last - City, ST.pdf" — a homeowner's name — so this goes only to the org-scoped
   *  failure row and the dedupe signature, never into the shared profile. */
  sourceLabel: string;
  /** What KIND of document taught this (e.g. "correction", "sld"). The shared profile's
   *  source label is built from this, not from the file name. */
  docKind?: string;
  correctionText?: string;
}

export function learnFromHistoricalDocument(
  db: AppDb,
  input: HistoricalDocFacts,
): { profileKey: string; learnedCorrection: boolean } {
  const classification = input.correctionText ? classifyCorrection(input.correctionText) : null;
  const sharedBatchLabel = `batch scan: ${clean(input.docKind).replace(/_/g, " ") || "document"}`;
  const facts: KnowledgeFacts = {
    state: input.state,
    ahj: input.ahj,
    utility: input.utility,
    portalName: input.portalName,
    requiredDocuments: input.requiredDocuments,
    correction:
      classification && input.correctionText
        ? {
            bucket: classification.bucket,
            rootCause: classification.rootCause,
            requiredAction: classification.requiredAction,
            sample: input.correctionText,
          }
        : undefined,
    // A document-KIND label on the shared row, never the file name (see HistoricalDocFacts).
    sources: [learnedSource("learned_batch_import", sharedBatchLabel)],
    confidence: "learned",
    notes: input.notes || "Learned from historical past-project document (batch scan).",
  };
  const profile = upsertKnowledge(db, facts, {
    eventType: "batch_import.document_learned",
    details: { sourceLabel: sharedBatchLabel, hasCorrection: Boolean(classification) },
  });
  if (classification && facts.correction) {
    insertHistoricalFailureExample(db, {
      orgId: input.orgId,
      facts,
      correction: facts.correction,
      sourceType: "batch_import",
      sourceLabel: input.sourceLabel,
      occurredAt: nowIso(),
      signatureSeed: `batch|${input.sourceLabel}|${input.correctionText}`,
    });
  }
  return { profileKey: profile.profileKey, learnedCorrection: Boolean(classification) };
}

// WHERE DID AN AI-RESEARCHED ROW COME FROM? These rows are shared with every tenant, and until
// now a web-grounded answer and a 45-second-timeout fallback to model memory were stored
// identically ("AI AHJ research", seeded, with a portal URL). The research functions return
// `webGrounded` at runtime; it is optional here only because older callers build a result by
// hand (ahjFormAuto's form-URL learner) — those keep the unlabeled legacy source.
//   true      → source label says web-grounded.
//   false     → source label + a note segment say model memory, and NO link is persisted: not
//               portalUrl, not a URL-shaped portalName (upsertKnowledge would promote it back
//               into portalUrl), not one in the notes (form discovery harvests .pdf links there).
//   undefined → unchanged legacy behavior.
type ResearchProvenanceFlag = { webGrounded?: boolean };
function researchProvenance(research: ResearchProvenanceFlag, sourceLabel: string): { modelMemory: boolean; source: KnowledgeSource; note: string } {
  if (research.webGrounded === true) return { modelMemory: false, source: learnedSource("ai_researched", `${sourceLabel} (web-grounded)`), note: "" };
  if (research.webGrounded === false) {
    return {
      modelMemory: true,
      source: learnedSource("ai_researched", `${sourceLabel} (model memory — web search did not run)`),
      note: "Provenance: MODEL MEMORY ONLY — web search did not run, so this research pass stored no portal URL; verify every field against the official site.",
    };
  }
  return { modelMemory: false, source: learnedSource("ai_researched", sourceLabel), note: "" };
}

// Save an AI-researched AHJ profile to the knowledge base so the jurisdiction is
// known next time. Marked confidence "seeded" + source "ai_researched" + a
// human-verification note, because model-researched requirements are advisory
// until a real submittal confirms them.
export function saveResearchedAhjProfile(
  db: AppDb,
  input: { state: string; ahj: string; utility?: string },
  research: AhjResearchResult & ResearchProvenanceFlag & {
    /** The AHJ's forms / applications page the form search named (ahjFormAuto — already checked to
     *  be on the AHJ's own site). Kept as its OWN note segment ("Forms page: <url>"), so it merges
     *  and dedupes by segment and steers the next search (knowledgeResearchHint). */
    formsPageUrl?: string;
    /** A researched URL the write door refused as the portal (researchWithFittedUrl). */
    referenceUrl?: string;
  },
): PermitUtilityKnowledgeProfile {
  const provenance = researchProvenance(research, "AI AHJ research");
  const scrub = (s: string): string => (provenance.modelMemory ? stripUrlsFromModelMemory(s) : s);
  const formsPageSegment = research.formsPageUrl && /^https?:\/\//i.test(research.formsPageUrl) && !provenance.modelMemory
    ? `Forms page: ${research.formsPageUrl}` : "";
  // ONE CITED ANSWER TO "HOW DOES THIS AGENCY TAKE FILINGS" (#500). This research cites no agency page
  // for its method, so it stores none: not in submission_method, not as a "Submission:" note segment,
  // not as an "Email" / "in person" pseudo-platform or portal name. The method is the per-job lookup's
  // cited record (permitProcess.citedFilingMethodFor), read by the stage text; this row says "unknown"
  // only where it has nothing at all, and never fills a person-verified row's blank (rule 3).
  // A portal URL that differs from the lookup's cited answer is not written beside it as the portal:
  // it is kept as a reference link (the "retired portal" case). Forms, documents and notes still land.
  let cited: ReturnType<typeof citedFilingMethodFor> = null;
  let citedHosts: string[] = [];
  try {
    const lk = getPermitProcessLookup(db, input.state, input.ahj);
    cited = citedFilingMethodFor({ state: input.state, ahj: input.ahj }, null, lk);
    citedHosts = (lk?.permits ?? []).flatMap((p) => [p.portalUrl?.value, p.channel?.value?.kind === "portal" ? p.channel.value.value : ""])
      .map((u) => portalHostOf(clean(u))).filter(Boolean);
  } catch { cited = null; }
  const researchedUrl = provenance.modelMemory ? "" : clean(research.portalUrl);
  const urlBesideCited = Boolean(cited) && Boolean(researchedUrl) && !citedHosts.includes(portalHostOf(researchedUrl));
  const portalUrl = urlBesideCited ? "" : researchedUrl;
  const referenceSegment = referenceLinkSegment(urlBesideCited ? researchedUrl : research.referenceUrl, provenance.modelMemory);
  const notAPlatform = (v: string) => /^\s*(?:e-?mail|in[\s-]?person|mail|paper|counter|walk[\s-]?in|fax|drop[\s-]?off|unknown)\b/i.test(v);
  const rawPlatform = portalPlatformLabel(research.portalPlatform);
  const platform = notAPlatform(rawPlatform) ? "" : rawPlatform;
  const rawName = scrub(research.portalName);
  const portalName = notAPlatform(rawName) || (urlBesideCited && looksLikeBareUrl(rawName)) ? "" : rawName;
  const existingRow = db.get<Row>("SELECT submission_method, verified_at FROM permit_utility_knowledge WHERE profile_key = ?", [profileKey(input)]);
  // Only research and a person's verified save write this column on an AHJ row, so an unverified
  // row's method is an earlier research guess: it is replaced by "unknown", not kept beside.
  const submissionMethod = existingRow && isVerifiedKnowledge(existingRow) ? undefined : UNCITED_FILING_METHOD;
  const platformSegment = platform ? scrub(`Portal platform: ${platform} (reuse existing ${platform} portal automation; only the entry URL + login differ per AHJ).`) : "";
  const noteParts = [
    "AI-researched AHJ profile — verify against the official site before relying on it.",
    provenance.note,
    research.submissionSteps.length ? `Steps: ${research.submissionSteps.join(" → ")}` : "",
    research.tips.length ? `Tips: ${research.tips.join(" | ")}` : "",
  ].filter(Boolean).map(scrub).filter(Boolean);
  const facts: KnowledgeFacts = {
    state: input.state,
    ahj: input.ahj,
    utility: input.utility,
    portalName,
    portalUrl,
    portalPlatform: platform,
    submissionMethod,
    requiredDocuments: research.requiredDocuments.map(scrub).filter(Boolean),
    sources: [provenance.source],
    confidence: "seeded",
    // The research blob is one segment; the platform sentence and the forms page are segments of
    // their own (a re-research replaces the platform one — mergeNoteSegments).
    notes: [noteParts.join(" "), platformSegment, formsPageSegment, referenceSegment].filter(Boolean).join(" | "),
  };
  return upsertKnowledge(db, facts, {
    eventType: "ahj.ai_researched",
    details: { ahj: input.ahj, state: input.state, utility: input.utility || "", platform, confidence: research.confidence, docCount: research.requiredDocuments.length, webGrounded: research.webGrounded ?? null },
  });
}

/** A researched URL refused as the portal (an information page, another track's or entity's host,
 *  or one the research itself did not confirm — researchWithFittedUrl) is KEPT, as a reference link
 *  in its own note segment: never portal_url, never launched (issue #8). Model-memory research
 *  stores no links at all. */
function referenceLinkSegment(url: string | undefined, modelMemory: boolean): string {
  const u = clean(url);
  return u && /^https?:\/\//i.test(u) && !modelMemory ? `Reference link (not confirmed as the application portal): ${u}` : "";
}

/** A PERSON'S verified save naming an information page as the portal is refused OUT LOUD (a 409
 *  the editor shows), not silently dropped like an automatic write: they typed it, and a verified
 *  row outranks everything (portal-truth D2 — the one predicate, isInformationalPageUrl). */
function refuseInformationalPortal(input: { portalUrl?: string; portalName?: string }): void {
  for (const u of [clean(input.portalUrl), looksLikeBareUrl(clean(input.portalName)) ? clean(input.portalName) : ""]) {
    if (u && isInformationalPageUrl(u)) {
      throw new HttpError(409, `${u} is an information page (help / guide / document), not an application portal — save the portal's own entry page, where an application is filed.`, { hostRefused: true, code: "not_a_portal" });
    }
  }
}

// Human-verified AHJ profile upsert — a coordinator confirming/correcting what the
// AI researched (e.g. "Hillsboro actually uses email + ProjectDox, not Accela").
// Marks the profile mixed-confidence + a human-verified source so it outranks AI guesses.
export function saveVerifiedAhjProfile(
  db: AppDb,
  input: {
    state: string;
    ahj: string;
    utility?: string;
    portalName?: string;
    portalPlatform?: string;
    portalUrl?: string;
    submissionMethod?: string;
    requiredDocuments?: string[];
    notes?: string;
    /** The named person verifying (server.ts kbProfileVerifier: the signed-in user, or with auth
     *  off the name typed; a missing or placeholder name never reaches here). */
    verifiedBy?: string;
  },
): PermitUtilityKnowledgeProfile {
  if (!input.ahj?.trim()) throw new Error("ahj is required.");
  refuseInformationalPortal(input);
  const noteParts = [
    "Human-verified AHJ profile.",
    input.portalPlatform ? `Portal platform: ${input.portalPlatform} (reuse existing ${input.portalPlatform} automation; only entry URL + login differ per AHJ).` : "",
    input.submissionMethod ? `Submission: ${input.submissionMethod}.` : "",
    input.notes || "",
  ].filter(Boolean);
  const facts: KnowledgeFacts = {
    state: input.state,
    ahj: input.ahj.trim(),
    utility: input.utility,
    portalName: input.portalName,
    portalUrl: input.portalUrl,
    portalPlatform: input.portalPlatform,
    submissionMethod: input.submissionMethod,
    requiredDocuments: input.requiredDocuments,
    sources: [learnedSource("official", "Human-verified AHJ profile")],
    confidence: "mixed",
    verifiedAt: nowIso(),
    verifiedBy: clean(input.verifiedBy) || "human",
    notes: noteParts.join(" "),
  };
  return upsertKnowledge(db, facts, {
    eventType: "ahj.human_verified",
    details: { ahj: input.ahj, platform: input.portalPlatform || "", method: input.submissionMethod || "" },
  });
}

// Onboard an UNKNOWN utility the same way as an AHJ: save the AI-researched NEM /
// interconnection process as a utility-scoped KB profile (ahj = "" so it matches by
// state+utility for any AHJ). The smart-inverter-settings / disconnect / aggregation
// facts are folded into the notes so the NEM worksheet and a coordinator can see them.
export function saveResearchedUtilityProfile(
  db: AppDb,
  input: { state: string; utility: string; ahj?: string },
  research: UtilityResearchResult & ResearchProvenanceFlag & { referenceUrl?: string },
): PermitUtilityKnowledgeProfile {
  const provenance = researchProvenance(research, "AI utility NEM research");
  const referenceSegment = referenceLinkSegment(research.referenceUrl, provenance.modelMemory);
  const scrub = (s: string): string => (provenance.modelMemory ? stripUrlsFromModelMemory(s) : s);
  const platform = portalPlatformLabel(research.portalPlatform);
  const platformSegment = platform ? scrub(`Portal platform: ${platform} (reuse existing ${platform} automation; only the entry URL + login differ per utility).`) : "";
  const noteParts = [
    "AI-researched utility NEM profile — verify against the utility's official interconnection page before relying on it.",
    provenance.note,
    research.submissionMethod ? `Submission: ${research.submissionMethod}.` : "",
    research.smartInverterSettings ? `Smart inverter settings: ${research.smartInverterSettings}` : "",
    research.meterAggregation ? `Meter aggregation: ${research.meterAggregation}` : "",
    research.acDisconnectRule ? `AC disconnect: ${research.acDisconnectRule}` : "",
    research.exportLimitNote ? `Export limit: ${research.exportLimitNote}` : "",
    research.submissionSteps.length ? `Steps: ${research.submissionSteps.join(" → ")}` : "",
    research.tips.length ? `Tips: ${research.tips.join(" | ")}` : "",
  ].filter(Boolean).map(scrub).filter(Boolean);
  const facts: KnowledgeFacts = {
    state: input.state,
    // ALWAYS the utility's own row (ahj ""), whatever AHJ the research was run for (issue #8). The
    // caller passes the project's AHJ as research CONTEXT; keying the row on it made the NEM result
    // an AHJ-keyed row, and the permit track's KB read (WHERE ahj = ?) and the permit card's
    // "link on file" then served PNM's site as City of Albuquerque's permit portal (rule 5).
    ahj: "",
    utility: input.utility,
    portalName: scrub(research.portalName),
    portalUrl: provenance.modelMemory ? "" : research.portalUrl,
    portalPlatform: platform,
    submissionMethod: research.submissionMethod,
    requiredDocuments: research.requiredDocuments.map(scrub).filter(Boolean),
    sources: [provenance.source],
    confidence: "seeded",
    notes: [noteParts.join(" "), platformSegment, referenceSegment].filter(Boolean).join(" | "),
  };
  return upsertKnowledge(db, facts, {
    eventType: "utility.ai_researched",
    details: { utility: input.utility, state: input.state, platform, confidence: research.confidence, docCount: research.requiredDocuments.length, webGrounded: research.webGrounded ?? null },
  });
}

// ---------------------------------------------------------------------------
// Bulk reference-spreadsheet import (see referenceImport.ts). Imports write a
// SEEDED profile but must never clobber a human-verified one. Human verification
// is recorded in verified_at (isVerifiedKnowledge) — NOT confidence "mixed", which
// an automatic seeded+learned merge also produced and which therefore locked rows
// nobody had checked. The UPDATE would still overwrite portal/notes on a verified
// row, hence the explicit skip here rather than relying on the upsert's lock.
// ---------------------------------------------------------------------------

function isHumanVerifiedProfile(db: AppDb, key: string): boolean {
  return isVerifiedKnowledge(db.get<Row>("SELECT verified_at FROM permit_utility_knowledge WHERE profile_key = ?", [key]));
}

export interface ReferenceUtilityInput {
  state: string;
  utility: string;
  portalName?: string;
  portalUrl?: string;
  requiredDocuments?: string[];
  notes?: string;
  sourceLabel: string;
}

/** Import one utility NEM profile from a reference spreadsheet (seeded, skip verified). */
export function importSeededUtilityKnowledge(db: AppDb, input: ReferenceUtilityInput): "imported" | "skipped_verified" | "skipped_empty" {
  if (isJunkEntityName(input.utility)) return "skipped_empty"; // spreadsheet section header / artifact row
  const utility = input.utility.trim();
  if (!utility) return "skipped_empty";
  const key = knowledgeProfileKey({ state: input.state, ahj: "", utility });
  if (isHumanVerifiedProfile(db, key)) return "skipped_verified";
  upsertKnowledge(db, {
    state: input.state,
    ahj: "",
    utility,
    portalName: input.portalName,
    portalUrl: input.portalUrl,
    requiredDocuments: input.requiredDocuments,
    sources: [learnedSource("sanitized_reference", input.sourceLabel)],
    confidence: "seeded",
    notes: input.notes,
  }, { eventType: "utility.reference_imported", details: { utility, state: input.state } });
  return "imported";
}

export interface ReferenceAhjInput {
  state: string;
  ahj: string;
  portalName?: string;
  portalUrl?: string;
  requiredDocuments?: string[];
  notes?: string;
  sourceLabel: string;
}

/** Import one AHJ process profile from a reference spreadsheet (seeded, skip verified). */
export function importSeededAhjKnowledge(db: AppDb, input: ReferenceAhjInput): "imported" | "skipped_verified" | "skipped_empty" {
  if (isJunkEntityName(input.ahj)) return "skipped_empty"; // spreadsheet section header / artifact row
  const ahj = input.ahj.trim();
  if (!ahj) return "skipped_empty";
  const key = knowledgeProfileKey({ state: input.state, ahj, utility: "" });
  if (isHumanVerifiedProfile(db, key)) return "skipped_verified";
  upsertKnowledge(db, {
    state: input.state,
    ahj,
    utility: "",
    portalName: input.portalName,
    portalUrl: input.portalUrl,
    requiredDocuments: input.requiredDocuments,
    sources: [learnedSource("sanitized_reference", input.sourceLabel)],
    confidence: "seeded",
    notes: input.notes,
  }, { eventType: "ahj.reference_imported", details: { ahj, state: input.state } });
  return "imported";
}

// Human-verified utility NEM profile upsert — a coordinator confirming/correcting what
// the AI researched (or teaching a utility from scratch). Marks it mixed-confidence +
// a human-verified source so it outranks AI guesses.
export function saveVerifiedUtilityProfile(
  db: AppDb,
  input: {
    state: string;
    utility: string;
    ahj?: string;
    portalName?: string;
    portalPlatform?: string;
    portalUrl?: string;
    submissionMethod?: string;
    requiredDocuments?: string[];
    smartInverterSettings?: string;
    meterAggregation?: string;
    acDisconnectRule?: string;
    exportLimitNote?: string;
    notes?: string;
    /** The named person verifying (server.ts kbProfileVerifier: the signed-in user, or with auth
     *  off the name typed; a missing or placeholder name never reaches here). */
    verifiedBy?: string;
  },
): PermitUtilityKnowledgeProfile {
  if (!input.utility?.trim()) throw new Error("utility is required.");
  refuseInformationalPortal(input);
  const noteParts = [
    "Human-verified utility NEM profile.",
    input.portalPlatform ? `Portal platform: ${input.portalPlatform} (reuse existing ${input.portalPlatform} automation; only entry URL + login differ per utility).` : "",
    input.submissionMethod ? `Submission: ${input.submissionMethod}.` : "",
    input.smartInverterSettings ? `Smart inverter settings: ${input.smartInverterSettings}` : "",
    input.meterAggregation ? `Meter aggregation: ${input.meterAggregation}` : "",
    input.acDisconnectRule ? `AC disconnect: ${input.acDisconnectRule}` : "",
    input.exportLimitNote ? `Export limit: ${input.exportLimitNote}` : "",
    input.notes || "",
  ].filter(Boolean);
  const facts: KnowledgeFacts = {
    state: input.state,
    ahj: input.ahj || "",
    utility: input.utility.trim(),
    portalName: input.portalName,
    portalUrl: input.portalUrl,
    portalPlatform: input.portalPlatform,
    submissionMethod: input.submissionMethod,
    requiredDocuments: input.requiredDocuments,
    sources: [learnedSource("official", "Human-verified utility NEM profile")],
    confidence: "mixed",
    verifiedAt: nowIso(),
    verifiedBy: clean(input.verifiedBy) || "human",
    notes: noteParts.join(" "),
  };
  return upsertKnowledge(db, facts, {
    eventType: "utility.human_verified",
    details: { utility: input.utility, platform: input.portalPlatform || "", method: input.submissionMethod || "" },
  });
}

export function listKnowledgeProfiles(db: AppDb): PermitUtilityKnowledgeProfile[] {
  return db
    .query<Row>(
      `SELECT * FROM permit_utility_knowledge
       ORDER BY project_count DESC, correction_count DESC, state ASC, ahj ASC, utility ASC`,
    )
    .map(mapKnowledge);
}

export type KnowledgeDeleteResult =
  | { status: "not_found" }
  | { status: "verified_needs_confirmation"; profile: PermitUtilityKnowledgeProfile }
  | { status: "deleted"; profile: PermitUtilityKnowledgeProfile; removed: Record<string, number> };

// The tables whose profile_key is a FOREIGN KEY into permit_utility_knowledge (db.ts, with
// foreign_keys = ON). The row cannot go while any of these still points at it, and they are the
// evidence the row was built from: leaving them would let the next rebuildKnowledgeRollup /
// mbox re-import resurrect exactly the entry a person just removed (the poisoned Albuquerque row,
// issue #8). So a delete takes them with it, and the counts go in the audit.
const KNOWLEDGE_CHILD_TABLES = [
  "knowledge_events",
  "historical_project_fingerprints",
  "historical_failure_examples",
  "mbox_learning_records",
] as const;

/**
 * DELETE ONE SHARED KB ROW — the operator's way out of a poisoned or junk entry (issue #26).
 * A HUMAN-VERIFIED row (isVerifiedKnowledge, rule 3) is refused unless the caller passes
 * confirmVerified: nobody wipes a person's verified knowledge by a misclick. Authorization and
 * the audit entry live at the route edge (admin-only), like every other admin write.
 */
export function deleteKnowledgeProfile(db: AppDb, profileKey: string, options: { confirmVerified: boolean }): KnowledgeDeleteResult {
  const row = db.get<Row>("SELECT * FROM permit_utility_knowledge WHERE profile_key = ?", [profileKey]);
  if (!row) return { status: "not_found" };
  const profile = mapKnowledge(row);
  if (isVerifiedKnowledge(row) && !options.confirmVerified) return { status: "verified_needs_confirmation", profile };
  const removed: Record<string, number> = {};
  db.transaction(() => {
    for (const table of KNOWLEDGE_CHILD_TABLES) {
      removed[table] = Number(db.get<Row>(`SELECT COUNT(*) AS n FROM ${table} WHERE profile_key = ?`, [profileKey])?.n ?? 0);
      db.run(`DELETE FROM ${table} WHERE profile_key = ?`, [profileKey]);
    }
    db.run("DELETE FROM permit_utility_knowledge WHERE profile_key = ?", [profileKey]);
  });
  return { status: "deleted", profile, removed };
}

// Find the best-matching LEARNED profile for a project's jurisdiction, so the
// application-doc builder can use the AHJ's real learned requirements instead of
// a generic fallback. Tries most-specific key first (state+ahj+utility) down to
// ahj-only, and only returns a profile that actually carries required documents.
export function findLearnedProfileForProject(
  db: AppDb,
  input: { state?: string; ahj?: string; utility?: string },
  opts: { requireDocs?: boolean } = {},
): PermitUtilityKnowledgeProfile | null {
  if (!input.ahj) return null;
  const requireDocs = opts.requireDocs !== false;
  const candidates = [
    knowledgeProfileKey({ state: input.state, ahj: input.ahj, utility: input.utility }),
    knowledgeProfileKey({ state: input.state, ahj: input.ahj, utility: "" }),
    knowledgeProfileKey({ state: "", ahj: input.ahj, utility: input.utility }),
    knowledgeProfileKey({ state: "", ahj: input.ahj, utility: "" }),
  ];
  for (const key of candidates) {
    const row = db.get<Row>("SELECT * FROM permit_utility_knowledge WHERE profile_key = ?", [key]);
    if (row) {
      const profile = withoutInformationalPortal(mapKnowledge(row));
      if (!requireDocs || profile.requiredDocuments.length) return profile;
    }
  }
  // Fuzzy fallback so imported reference rows ("Woodburn" from a spreadsheet)
  // still serve a project entered as "City of Woodburn". Exact keys above stay
  // authoritative; this only fires when every exact candidate missed.
  const fuzzy = findKnowledgeByName(db, "ahj", input.ahj, input.state);
  if (fuzzy && (!requireDocs || fuzzy.requiredDocuments.length)) return fuzzy;
  return null;
}

/** A PERSON-VERIFIED filing method / platform for this AHJ (isVerifiedKnowledge — hard rule 3), for
 *  describePermitType's `learned`. An unverified row's method is an uncited research guess and is
 *  never returned (#500): the cited answer is permitProcess.citedFilingMethodFor. Empty when none. */
export function verifiedFilingFor(db: AppDb | null, project: { state?: string; ahj?: string; utility?: string }): { submissionMethod?: string; portalPlatform?: string } {
  if (!db) return {};
  try {
    const learned = findLearnedProfileForProject(db, { state: project.state, ahj: project.ahj, utility: project.utility }, { requireDocs: false });
    if (!learned || !isVerifiedKnowledge(learned)) return {};
    return { submissionMethod: learned.submissionMethod || "", portalPlatform: learned.portalPlatform || "" };
  } catch {
    return {};
  }
}

/** A ROW WRITTEN BEFORE THE WRITE DOOR (portal-truth D2) may still hold an information page as its
 *  portal: the profile the stage / the learner / the research hint read never returns it as one.
 *  The row itself is untouched (a verified row is never auto-edited); the listing still shows it. */
export function withoutInformationalPortal(profile: PermitUtilityKnowledgeProfile): PermitUtilityKnowledgeProfile {
  const url = clean(profile.portalUrl);
  const name = clean(profile.portalName);
  const badUrl = Boolean(url) && isInformationalPageUrl(url);
  const badName = looksLikeBareUrl(name) && isInformationalPageUrl(name);
  if (!badUrl && !badName) return profile;
  return { ...profile, ...(badUrl ? { portalUrl: "" } : {}), ...(badName ? { portalName: "" } : {}) };
}

// ---------------------------------------------------------------------------
// Fuzzy KB resolution for the auto-learn planner. Exact profile_key lookups miss
// most imported reference rows because operators type short names ("PGE", "APS")
// while the spreadsheets carry legal names ("Portland General Electric",
// "Arizona Public Service Company"). Normalized-token + acronym matching bridges
// that so an unknown AHJ/utility still gets its imported notes at learn time.
// ---------------------------------------------------------------------------

// Bare US state/territory names and pure-digit strings are section headers /
// artifacts from reference spreadsheets, not real entities — never import them
// as utilities/AHJs and never fuzzy-match against them ("Idaho Power" must not
// resolve to a junk row named "Idaho").
const US_STATE_NAMES = new Set([
  "alabama","alaska","arizona","arkansas","california","colorado","connecticut","delaware","florida","georgia",
  "hawaii","idaho","illinois","indiana","iowa","kansas","kentucky","louisiana","maine","maryland",
  "massachusetts","michigan","minnesota","mississippi","missouri","montana","nebraska","nevada","new hampshire","new jersey",
  "new mexico","new york","north carolina","north dakota","ohio","oklahoma","oregon","pennsylvania","rhode island","south carolina",
  "south dakota","tennessee","texas","utah","vermont","virginia","washington","west virginia","wisconsin","wyoming",
  "district of columbia","puerto rico",
]);

export function isJunkEntityName(name: unknown): boolean {
  const n = normalize(name);
  if (!n || n === "unknown") return true;
  if (/^[\d ]+$/.test(n)) return true;
  return US_STATE_NAMES.has(n);
}

const KB_MATCH_STOPWORDS = new Set([
  "city", "of", "county", "town", "township", "village", "borough", "parish",
  "company", "co", "inc", "corp", "corporation", "llc", "the", "and",
  "electric", "power", "energy", "utility", "utilities", "light", "gas",
  "dept", "department", "district", "cooperative", "coop", "authority", "services",
]);

function kbTokens(value: string): string[] {
  return normalize(value).split(" ").filter((t) => t && t !== "unknown");
}

function kbCompact(value: string): string {
  return normalize(value).replace(/\s+/g, "");
}

// Initials of the multi-word name: "Arizona Public Service Company" -> "apsc".
function kbAcronym(value: string): string {
  const toks = kbTokens(value);
  return toks.length >= 2 ? toks.map((t) => t[0]).join("") : "";
}

/** Score how well a project-entered name matches a KB row name (0-100). */
export function knowledgeNameMatchScore(projectValue: string, kbValue: string): number {
  const a = kbCompact(projectValue);
  const b = kbCompact(kbValue);
  if (!a || !b || a === "unknown" || b === "unknown") return 0;
  if (a === b) return 100;
  // Acronym: short entered value vs long KB legal name (and vice versa).
  const acrB = kbAcronym(kbValue);
  if (acrB && a.length >= 2 && (acrB === a || (a.length >= 3 && acrB.startsWith(a)))) return 78;
  const acrA = kbAcronym(projectValue);
  if (acrA && b.length >= 2 && (acrA === b || (b.length >= 3 && acrA.startsWith(b)))) return 78;
  // Containment after compaction ("woodburn" vs "city of woodburn").
  if (a.length >= 5 && b.includes(a)) return 82;
  if (b.length >= 5 && a.includes(b)) return 82;
  // Meaningful-token overlap.
  const ta = kbTokens(projectValue).filter((t) => !KB_MATCH_STOPWORDS.has(t));
  const tb = kbTokens(kbValue).filter((t) => !KB_MATCH_STOPWORDS.has(t));
  if (!ta.length || !tb.length) return 0;
  const setB = new Set(tb);
  const shared = ta.filter((t) => setB.has(t));
  const ratio = shared.length / Math.max(ta.length, tb.length);
  if (shared.length >= 2 && ratio >= 0.6) return 60 + Math.round(ratio * 15);
  if (shared.length === 1 && ta.length === 1 && tb.length === 1) return 65; // single distinctive token each
  return 0;
}

function findKnowledgeByName(
  db: AppDb,
  kind: "ahj" | "utility",
  value: string | undefined,
  state: string | undefined,
): PermitUtilityKnowledgeProfile | null {
  const wanted = clean(value);
  if (!wanted) return null;
  const stateNorm = normalize(state || "");
  // 1) Exact profile_key candidates (cheap, precise). A utility's state-pinned row is read under every
  //    spelling of its alias group (#647: a person-verified row under one spelling is found under both).
  if (kind === "utility") {
    const own = utilityKnowledgeRow(db, state, wanted);
    if (own) return withoutInformationalPortal(mapKnowledge(own));
  }
  const exactKeys =
    kind === "utility"
      ? [profileKey({ utility: wanted })]
      : [profileKey({ state, ahj: wanted }), profileKey({ ahj: wanted })];
  for (const key of exactKeys) {
    const row = db.get<Row>("SELECT * FROM permit_utility_knowledge WHERE profile_key = ?", [key]);
    if (row) return withoutInformationalPortal(mapKnowledge(row));
  }
  // 2) Fuzzy scan over rows of the same kind (thousands of rows is fine for SQLite+JS).
  const col = kind === "utility" ? "utility" : "ahj";
  const rows = db.query<Row>(`SELECT * FROM permit_utility_knowledge WHERE ${col} != ''`);
  let best: { profile: PermitUtilityKnowledgeProfile; score: number } | null = null;
  for (const row of rows) {
    const profile = mapKnowledge(row);
    if (isJunkEntityName(kind === "utility" ? profile.utility : profile.ahj)) continue;
    const rowState = normalize(profile.state || "");
    // A row pinned to a different state never matches; empty-state rows match anywhere.
    if (stateNorm !== "unknown" && rowState !== "unknown" && rowState !== stateNorm) continue;
    // The one utility identity first (utilityIdentity, judged in the PROJECT's state): "PacifiCorp"
    // IS "Pacific Power" in Oregon (the fuzzy scorer scores that 0), and "Pacific Gas and Electric"
    // is provably NOT "Pacific Power" (the fuzzy scorer scores that 65).
    let score = kind === "utility" && sameUtilityEntity(state, wanted, profile.utility)
      ? 100
      : kind === "utility" && provablyDifferentUtility(state, wanted, profile.utility)
        ? 0
        : knowledgeNameMatchScore(wanted, kind === "utility" ? profile.utility : profile.ahj);
    // An agency whose name only CONTAINS another's ("North Exampleton" / "Exampleton"), or names the
    // same place as another kind ("Exampleton County" / "City of Exampleton"), is a different
    // government: its row is never this AHJ's (#490). Acronyms and operator short names still score.
    if (score && kind === "ahj" && jurisdictionNameRelation(wanted, profile.ahj) === "contained") score = 0;
    if (!score) continue;
    if (rowState !== "unknown" && rowState === stateNorm) score += 6; // prefer state-pinned rows
    if (isVerifiedKnowledge(profile)) score += 4; // human-verified beats seeded on ties
    if (profile.notes) score += 2;
    if (!best || score > best.score) best = { profile, score };
  }
  return best && best.score >= 60 ? withoutInformationalPortal(best.profile) : null;
}

export interface LearnKnowledgeMatch {
  utility: PermitUtilityKnowledgeProfile | null;
  ahj: PermitUtilityKnowledgeProfile | null;
}

/** Resolve the best KB rows for a learn run: the utility's row AND the AHJ's row,
 *  via exact keys first then fuzzy name matching, state-filtered. Either may be null. */
export function findKnowledgeForLearn(
  db: AppDb,
  input: { state?: string; ahj?: string; utility?: string },
): LearnKnowledgeMatch {
  return {
    utility: findKnowledgeByName(db, "utility", input.utility, input.state),
    ahj: findKnowledgeByName(db, "ahj", input.ahj, input.state),
  };
}

export interface KnowledgeResearchHint {
  /** Compact prompt block for the research LLM: what we already know, marked verify-first. */
  text: string;
  /** Direct .pdf URLs found in the KB row (imported forms/application links) — free
   *  download candidates for the form-acquisition pipeline before/alongside web search. */
  pdfUrls: string[];
}

/** What the KB already knows about this AHJ/utility, packaged as a research hint so
 *  the onboarding web-search starts from the imported portal/notes instead of blind.
 *  Uses the same fuzzy resolver as the learn planner. Null when nothing matches. */
export function knowledgeResearchHint(
  db: AppDb,
  input: { state?: string; ahj?: string; utility?: string },
  scope: "ahj" | "utility",
): KnowledgeResearchHint | null {
  let profile: PermitUtilityKnowledgeProfile | null = null;
  try {
    const match = findKnowledgeForLearn(db, input);
    profile = scope === "ahj" ? match.ahj : match.utility;
  } catch { return null; }
  if (!profile) return null;
  const name = scope === "ahj" ? profile.ahj : profile.utility;
  const pdfUrls = [
    ...new Set(
      (`${profile.notes} ${profile.portalUrl}`.match(/https?:\/\/[^\s"'<>)\]]+\.pdf\b[^\s"'<>)\]]*/gi) || []).map((u) => u.trim()),
    ),
  ].slice(0, 5);
  // The same filter as the learn planner's KB block: this text goes to a model too (llm research).
  const notes = clean(learnSafeNotes(profile.notes)).slice(0, 700);
  // A STATEWIDE PORTAL NAMED ONLY IN WORDS is not asserted (portal-truth D1). Learned rows carry the
  // generic fallback's own "Oregon ePermitting" laundered in (City of Beaverton, Seaside, Willamina),
  // and "Known portal: Oregon ePermitting" steered research straight back to the statewide portal
  // for a city that files on its own. Omitted — at read; the row is untouched — unless a PERSON
  // verified the row or the row itself holds a statewide URL. Judged under the asking state and the
  // row's own (a row filed under the wrong state still carries Oregon's words).
  const statewideWordsOnly = !isVerifiedKnowledge(profile) && !looksLikeBareUrl(clean(profile.portalName)) && [input.state, profile.state].some((st) =>
    classifyChannelWords(st, profile!.portalName) === "statewide" && !isStatewidePortalUrl(st, profile!.portalUrl));
  const portalName = statewideWordsOnly ? "" : profile.portalName;
  const text = [
    `Our internal knowledge base already has a ${scope === "ahj" ? "jurisdiction" : "utility"} record for "${name}"${profile.state ? ` (${profile.state})` : ""} [confidence: ${profile.confidence}]:`,
    portalName ? `- Known portal: ${portalName}` : "",
    profile.portalUrl ? `- Known portal URL: ${profile.portalUrl}` : "",
    profile.requiredDocuments.length ? `- Known required documents: ${profile.requiredDocuments.slice(0, 12).join("; ")}` : "",
    notes ? `- Notes: ${notes}` : "",
    "Treat this as a STARTING POINT for your search — confirm against the official site (it may be stale) and fill the gaps.",
  ].filter(Boolean).join("\n").slice(0, 1400);
  // A record with only a name adds nothing worth prompting with.
  if (!portalName && !profile.portalUrl && !profile.requiredDocuments.length && !notes) return null;
  return { text, pdfUrls };
}

export function seedInitialKnowledgeBase(db: AppDb): void {
  seedOfficialKnowledge(db);
  seedSanitizedAhjProfiles(db);
  seedOperatorRulings(db);
  seedDeficiencyCureWindows(db);
  backfillExistingProjectLearning(db);
}

// A UTILITY'S CURE WINDOW for an interconnection deficiency, in days, by the one state-gated
// identity (utilityIdentityOf). Seed data: it lands on a utility row only where that row has no
// window yet (NULL) and no person has verified the row, so seed data never lands in a
// human-verified record (rule 3), and the KPI resolver (kpi.utilityDeficiencyCureDays) reads the
// row first and this table only for a row it has not reached. An explicit 0 is "none on record"
// (a person cleared the window): it is a value, so it is never re-seeded. Every other utility
// takes the 5-day default until its record says otherwise.
export const SEEDED_DEFICIENCY_CURE_DAYS: Partial<Record<UtilityIdentity, number>> = {
  pacific_gas_electric: 10,
};

export function seededDeficiencyCureDays(state: unknown, utility: unknown): number | null {
  const identity = utilityIdentityOf(state, utility);
  return (identity && SEEDED_DEFICIENCY_CURE_DAYS[identity]) || null;
}

function seedDeficiencyCureWindows(db: AppDb): void {
  const rows = db.query<{ id: string; state: string; utility: string; verified_at: string | null }>(
    "SELECT id, state, utility, verified_at FROM permit_utility_knowledge WHERE ahj = '' AND utility <> '' AND deficiency_cure_days IS NULL",
  );
  for (const row of rows) {
    if (isVerifiedKnowledge(row)) continue;
    const days = seededDeficiencyCureDays(row.state, row.utility);
    if (days) db.run("UPDATE permit_utility_knowledge SET deficiency_cure_days = ? WHERE id = ? AND deficiency_cure_days IS NULL", [days, row.id]);
  }
}

// ---------------------------------------------------------------------------
// OPERATOR RULINGS — decisions a human made about a jurisdiction, recorded as
// knowledge with their provenance and their date.
//
// An operator stating a rule IS a human gesture, so these land human-verified
// ("mixed") rather than "seeded" — that is the rule-3 exception, not a breach of
// it: rule 3 protects human-verified knowledge from being overwritten by imports
// and research, and this IS the human. What makes it legitimate is the
// provenance: every ruling carries an `official` source whose label names the
// operator ruling and whose observedAt is the DATE THEY RULED, not the date the
// server happened to boot — so a later reader can tell a human decision from an
// import, and can see how old the decision is.
//
// Runs AFTER seedSanitizedAhjProfiles on purpose: the workbook import lands
// first, then the ruling is layered over it. Idempotent by construction —
// upsertKnowledge merges note SEGMENTS and dedupes sources on
// (sourceType|label|url), so booting twice produces the identical row.
// ---------------------------------------------------------------------------

interface OperatorRuling {
  /** ISO date the operator made the call. Becomes the source's observedAt. */
  ruledOn: string;
  state: string;
  /** Every AHJ SPELLING this ruling must be findable under. permit_utility_knowledge
   *  keys on the normalized name, so "Salem" and "City of Salem" are DIFFERENT rows
   *  and a ruling recorded on one is invisible from the other. */
  ahjSpellings: string[];
  /** The ruling itself, as one note segment. */
  note: string;
  /** Rows superseded by this ruling — stamped with a pointer segment so a reader who
   *  lands on the old row is told where the answer moved. Not deleted: a stored row is
   *  a matching key, and deleting one silently changes what an old lookup resolves to. */
  supersedes?: Array<{ ahj: string; note: string }>;
}

const OPERATOR_RULINGS: OperatorRuling[] = [
  {
    // 2026-09-19: the operator ruled on Salem's stamp rule after two reference rows
    // were found disagreeing about it. The FUNCTIONAL fix is in
    // backend/data/reference-ahj-processes.json (Salem is now its own row with
    // requiresStructuralStamp:false, and is no longer listed on the combined Marion
    // County row) because resolveStampRequirement reads THAT, not this table. This
    // record is the provenance and the operator-visible statement of the same rule.
    ruledOn: "2026-09-19",
    state: "OR",
    ahjSpellings: ["Salem", "City of Salem"],
    note:
      "OPERATOR RULING 2026-09-19: Salem does NOT require a PE stamp on the PRESCRIPTIVE path; "
      + "a PE stamp and sealed structural letter ARE required on the ENGINEERED (non-prescriptive) path — "
      + "the same strict split as Coos Bay. Recorded human-verified with operator provenance. "
      + "Before this ruling the answer depended on how the AHJ was spelled: the reference workbook's bare "
      + "\"Salem\" row said a structural stamp was always required while its combined "
      + "\"Marion Co/Hubbard/Keizer/Mount Angel/Salem/Gervais\" row said the opposite, and the two tied on "
      + "match score so file order decided which one answered.",
    supersedes: [
      {
        ahj: "Marion Co/Hubbard OR/Keizer OR / Mount Angel / Salem / Gervais",
        note:
          "SALEM SPLIT OUT 2026-09-19 (operator ruling): this combined Marion County row no longer covers Salem. "
          + "Salem is its own jurisdiction row — see the Salem profile for its stamp rule. Hubbard, Keizer, "
          + "Mount Angel and Gervais still resolve here.",
      },
    ],
  },
];

function seedOperatorRulings(db: AppDb): void {
  for (const ruling of OPERATOR_RULINGS) {
    const source: KnowledgeSource = {
      label: `Operator ruling ${ruling.ruledOn}`,
      url: "",
      sourceType: "official",
      // The DATE OF THE DECISION, not of this boot — an operator reading the row needs to
      // know how old the call is, and nowIso() here would silently refresh it every restart.
      observedAt: `${ruling.ruledOn}T00:00:00.000Z`,
    };
    for (const ahj of ruling.ahjSpellings) {
      upsertKnowledge(
        db,
        {
          state: ruling.state, ahj, utility: "", notes: ruling.note, sources: [source], confidence: "mixed",
          // Verified on the DATE OF THE RULING, for the same reason as observedAt above.
          verifiedAt: source.observedAt, verifiedBy: `operator ruling ${ruling.ruledOn}`,
        },
        { eventType: "ahj.operator_ruling", details: { ahj, state: ruling.state, ruledOn: ruling.ruledOn } },
      );
    }
    for (const superseded of ruling.supersedes || []) {
      // Only stamp a row that actually exists — creating one would invent a jurisdiction.
      const key = profileKey({ state: ruling.state, ahj: superseded.ahj, utility: "" });
      if (!db.get<Row>("SELECT profile_key FROM permit_utility_knowledge WHERE profile_key = ?", [key])) continue;
      upsertKnowledge(db, { state: ruling.state, ahj: superseded.ahj, utility: "", notes: superseded.note, sources: [source] });
    }
  }
}

function seedOfficialKnowledge(db: AppDb): void {
  const officialSeeds: KnowledgeFacts[] = [
    {
      state: "OR",
      ahj: "City of Portland",
      utility: "",
      portalName: "DevHub",
      portalUrl: "https://devhub.portlandoregon.gov/",
      requiredDocuments: [
        "DevHub Solar Permit Request",
        "Solar worksheet / prescriptive path eligibility",
        "Structural design criteria",
        "Site plan",
        "Fire access path",
        "Roof framing plan or roof layout for trusses",
        "Roof cross-section when required",
        "System racking attachment",
        "Electrical Renewable Energy Permit Application",
        "Stamped engineering calculations for engineered systems",
      ],
      timelineNote: "Portland states permit requests are reviewed in received order and contacts applicants within one to two business days if more information is needed.",
      sources: [
        officialSource("Portland Solar Permits", "https://www.portland.gov/ppd/solar-development/solar-permits"),
        officialSource("Portland DevHub Solar Permit Guide", "https://www.portland.gov/ppd/solar-permit-app-guide"),
      ],
      confidence: "seeded",
      notes: "Official Portland seed for solar permit path, required documents, and DevHub portal.",
    },
    {
      state: "OR",
      ahj: "Generic Oregon ePermitting AHJ",
      utility: "",
      portalName: "Oregon ePermitting",
      portalUrl: "https://aca-oregon.accela.com/oregon/",
      requiredDocuments: [
        "Residential or Commercial Structural Solar/PV permit",
        "Submitted job value",
        "Prescriptive or non-prescriptive photovoltaic fee path",
        "Plans for plan review",
        "Inspection path after issuance",
      ],
      timelineNote: "Oregon BCD notes both prescriptive and non-prescriptive qualifying Solar/PV installs require plan review before issuance.",
      sources: [officialSource("Oregon BCD solar/PV ePermitting help", "https://www.oregon.gov/bcd/epermitting/help/records/pages/permit-for-solar.aspx")],
      confidence: "seeded",
      notes: "Official Oregon ePermitting seed for generic subscribed jurisdictions.",
    },
    {
      state: "OR",
      ahj: "",
      utility: "PGE",
      portalName: "PowerClerk",
      // Real portal-ENTRY URL (the PowerClerk login) so the universal self-seed launches the
      // actual interconnection form, not the public resource-library landing page. The
      // resource library remains cited under `sources` below for reference.
      portalUrl: "https://pgenm.powerclerk.com/MvcAccount/Login",
      requiredDocuments: [
        "PowerClerk interconnection application",
        "Electrical one-line / SLD / 3-line",
        "Site / plot plan",
        "Module specification sheet",
        "Inverter / microinverter specification sheet",
        "Utility account and meter verification",
        "Certificate of completion / as-built forms when required",
        "Commissioning or energization checklist when required",
      ],
      timelineNote: "PGE maintains PowerClerk access and interconnection resource forms/checklists for renewable installers.",
      sources: [officialSource("PGE Interconnection Resource Library", "https://portlandgeneral.com/resources-for-solar-installers/interconnection-resource-library")],
      confidence: "seeded",
      notes: "Official PGE seed for interconnection/NEM document package. Portal: PowerClerk (pgenm.powerclerk.com). Smart inverter settings: POLICY ANSWER = Yes — 'Will you be using PGE recommended smart inverter settings?' must be answered Yes for standard residential projects using UL 1741-SB listed inverters (IQ8, IQ7, SolarEdge HD-Wave, Tesla Inverter). This is a portal Yes/No radio — select Yes. Export limit: POLICY ANSWER = No — 'Do you propose to limit the export capacity?' must be answered No for standard residential NEM (full export allowed; systems over 25 kW are Tier 2). Meter aggregation: POLICY ANSWER = No — standard single-home residential does not aggregate meters. AC disconnect: lockable AC disconnect required within 10 ft of the PGE meter; max AC output without a disconnect is 7.2 kW at 240V single-phase. Meter base must meet ESR 3.10.2.1 (no ringless/banjo bases). Any required (asterisk-marked) Yes/No radio or dropdown for smart inverter settings or export limit MUST be answered per the policy answers above.",
    },
    {
      state: "OR",
      ahj: "",
      utility: "Pacific Power",
      portalName: "Pacific Power Customer Generation Portal",
      // Real portal ENTRY url: PacifiCorp customer generation runs on a PowerClerk tenant
      // (pacificorpnetmetering.powerclerk.com); pacificpower.net is the marketing/resource site,
      // kept as a source citation below. Mirrors the PGE seed fix.
      portalUrl: "https://pacificorpnetmetering.powerclerk.com/MvcAccount/Login",
      requiredDocuments: [
        "Pacific Power customer generation online application",
        "Meter picture",
        "Site plan",
        "Example one-line drawing / electrical one-line",
        "Examples of required labeling",
        "Provided inverter settings / UL 1741 SB evidence",
        "Inspection document upload",
        "Safety sign photo upload",
        "Electronic signature request",
      ],
      timelineNote: "Pacific Power states some projects may take longer than 70 business days depending on design or utility equipment upgrades.",
      sources: [
        officialSource("Pacific Power Customer Generation", "https://www.pacificpower.net/savings-energy-choices/customer-generation.html"),
        officialSource("Pacific Power Oregon Customer Generation Agreement", "https://www.pacificpower.net/content/dam/pcorp/documents/en/pacificpower/savings-energy-choices/customer-generation/OR_CG_Pre-Connection_Agreement.pdf"),
      ],
      confidence: "seeded",
      notes: "Official Pacific Power seed for customer generation/NEM path. Smart inverter settings work like PGE: a Yes/No election to use the utility's recommended smart inverter settings — answer Yes for UL 1741-SB listed inverters, plus an inverter spec/cut-sheet upload (not a grid-profile drawing). Witness test + meter exchange may apply; some projects exceed 70 business days when equipment upgrades are needed.",
    },
    {
      // Issue #562: Rocky Mountain Power is PacifiCorp's Utah brand, on the SAME PowerClerk tenant as
      // Pacific Power (KNOWN_POWERCLERK_PORTALS; the rule-5 host checks are unchanged). Its program is
      // Schedule 137, Net Billing Service (P.S.C.U. No. 52), read 2026-11-09 from the tariff sheets
      // cited below. SEEDED, never verified (rule 3): a person verifies it in the UI, and on a row a
      // person has verified this seed only fills blanks.
      state: "UT",
      ahj: "",
      utility: "Rocky Mountain Power",
      portalName: "Rocky Mountain Power Customer Generation Portal",
      portalPlatform: "PowerClerk",
      portalUrl: "https://pacificorpnetmetering.powerclerk.com/MvcAccount/Login",
      sources: [
        officialSource("Rocky Mountain Power Utah Schedule 137, Net Billing Service (tariff sheets 137.1-137.5)", "https://www.rockymountainpower.net/content/dam/pcorp/documents/en/rockymountainpower/rates-regulation/utah/rates/137_Net_Billing_Service.pdf"),
        officialSource("Rocky Mountain Power filing, Utah PSC Docket 26-035-T03: Schedule 137 Sheet 137.3 revision (effective 2026-03-01)", "https://pscdocs.utah.gov/electric/26docs/26035T03/343554Trf1-26-2026.pdf"),
      ],
      confidence: "seeded",
      notes: [
        "Rocky Mountain Power (PacifiCorp's Utah brand) takes residential interconnection applications on PacifiCorp's PowerClerk tenant (pacificorpnetmetering.powerclerk.com), the same portal as Pacific Power; the program is Utah Schedule 137, Net Billing Service",
        "Schedule 137 interconnection review request fee (non-refundable; Sheet 137.3, effective 2026-03-01), plus any other R746-312-13 charges: Level 1 $60 per application; Level 2 $75 per application plus $1.50 per kW of installed capacity; Level 3 $150 per application plus $3.00 per kW of installed capacity",
        "Schedule 137 residential cap: not more than 25 kW for a residential facility (Sheet 137.1); installed capacity is nameplate DC (Sheet 137.2)",
        "Schedule 137 utility disconnect (Sheet 137.4): none required for inverter-based systems of 10 kW or less; any other system needs a lockable, load-break manual disconnect showing open/closed, readily accessible to the utility and within 10 ft of the meter (except as R746-312-4(2)(a)(ii) provides)",
        "Seeded from the tariff — verify before relying on it",
      ].join(" | "),
    },
    {
      // Issue #31: research kept PNM's program page (www.pnm.com/customer-solar-program1) as the NEM
      // portal while naming PowerClerk; the owner confirmed PNM's own PowerClerk tenant live
      // (2026-10-02). SEEDED, never verified (rule 3): the owner verifies it in the UI.
      state: "NM",
      ahj: "",
      utility: "PNM",
      portalName: "PowerClerk",
      portalPlatform: "PowerClerk",
      portalUrl: "https://pnminterconnect.powerclerk.com/MvcAccount/Login",
      sources: [officialSource("PNM Customer Solar Program", "https://www.pnm.com/customer-solar-program1")],
      confidence: "seeded",
      notes: "PNM (Public Service Company of New Mexico) takes residential interconnection applications on its PowerClerk tenant (pnminterconnect.powerclerk.com); www.pnm.com pages are program information, not the portal. Seeded — verify before relying on it.",
    },
  ];

  for (const seed of officialSeeds) upsertKnowledge(db, seed);
}

function seedSanitizedAhjProfiles(db: AppDb): void {
  const source = {
    label: "Sanitized Infinity AHJ process workbook",
    url: "backend/data/reference-ahj-processes.json",
    sourceType: "sanitized_reference" as const,
    observedAt: nowIso(),
  };
  for (const profile of allAhjProcessProfiles()) {
    const docs: string[] = [];
    if (profile.requiresElectricalPermitApplication) docs.push("Electrical permit application");
    if (profile.requiresBuildingPermitApplication) docs.push("Building/structural permit application");
    if (profile.requiresSolarChecklist) docs.push("Solar checklist / prescriptive worksheet");
    if (profile.requiresPlanSet) docs.push("Complete plan set");
    if (profile.requiresUtilityApproval) docs.push("Utility approval / interconnection evidence");
    if (profile.requiresCustomerSignature) docs.push("Customer signature / owner authorization");
    if (profile.requiresFloodplainCheck) docs.push("Floodplain/FEMA check evidence");
    if (profile.requiresJurisdictionCheck) docs.push("Jurisdiction/address verification");
    upsertKnowledge(db, {
      state: profile.state,
      ahj: profile.ahj,
      utility: "",
      portalName: profile.submissionMethod,
      requiredDocuments: docs,
      timelineNote: profile.timeline ? `Reference timeline: ${profile.timeline}` : "",
      sources: [source],
      confidence: "seeded",
      notes: [profile.otherRequirements, profile.reviewerNotes].filter(Boolean).join(" | "),
    });
    seedReferenceDocumentChecklist(db, profile);
  }
}

// THE AHJ'S CITED CHECKLIST, SEEDED (issue #123). lookupRequiredList and the verified-list gate read
// only permit_process_lookups, so a reference row's cited `documents` land there as ONE 'seeded'
// permit (discipline "other": it names no track, so no portal or issuer is inferred from it). The
// portal, record type and fee are marked NOT ASKED (permitProcessLookup.isUnaskedFact reads the
// "not asked" prefix), so the per-job lookup still runs and answers them.
//   - A row a person verified (verified_at) is never touched (hard rule 3).
//   - A runtime lookup saved AFTER the page was read wins. LIKE IS COMPARED WITH LIKE (#560): a
//     date-only observedAt is compared with the runtime row's date, a timestamp with its timestamp.
//     The old text compare put "2026-10-06T…" after "2026-10-06", so a lookup run the same day the
//     page was read always won — Saratoga Springs, UT kept a list cited to a retired PDF beside the
//     reference read that day. On a same-day tie a date cannot say which came first, and the
//     reference is a person's read of the page: it wins.
//   - An OLDER runtime row keeps its own answers — its agency, portal, record type and fee — but
//     the reference REPLACES EVERY PERMIT'S DOCUMENTS LIST it covers (#560): the AHJ's published
//     checklist is the residential solar permit's list, so a runtime list beside it is a second,
//     older answer to the same question (the "5 of 7 missing" QC row). Each runtime permit's
//     documents say so (notFound), and the checklist permit carries the list.
//   - Our own row is rewritten only when the reference changed, so a reboot writes nothing new.
// Boot only: a read path never calls this (reads write nothing — nextStep.test).
export const REFERENCE_CHECKLIST_MODEL = "reference-ahj-processes";
export const REFERENCE_CHECKLIST_LABEL = "Residential solar PV permit (the AHJ's published checklist)";

/** Is the runtime row (its updated_at, a full ISO timestamp) NEWER than the page read (observedAt)?
 *  Like with like (#560): a date-only observedAt against the row's own date — strictly later wins,
 *  a same-day tie goes to the reference; a timestamp against the timestamp (on or after wins).
 *  An unreadable observedAt never lets the reference overwrite a runtime row. */
export function runtimeRowIsNewer(updatedAt: string, observedAt: string): boolean {
  const obs = String(observedAt ?? "").trim();
  const upd = String(updatedAt ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(obs)) return upd.slice(0, 10) > obs;
  const o = Date.parse(obs);
  const u = Date.parse(upd);
  if (!Number.isFinite(o)) return true;
  if (!Number.isFinite(u)) return false;
  return u >= o;
}

function seedReferenceDocumentChecklist(db: AppDb, profile: AhjProcessProfile): void {
  const docs = profile.documents;
  if (!docs || !/^https?:\/\//i.test(String(docs.sourceUrl || "")) || !text(profile.ahj)) return;
  const items = (docs.items ?? []).map((i) => text(i)).filter(Boolean);
  const notAsked = (what: string): CitedFact<never> => ({
    value: null, sourceUrl: "", quote: "", origin: "kb",
    notFound: `not asked — the reference seed carries only ${profile.ahj}'s cited documents list; the per-job lookup answers the ${what}`,
  });
  const permit: PermitProcessPermitAnswer = {
    discipline: "other",
    label: REFERENCE_CHECKLIST_LABEL,
    issuingAgency: notAsked("issuing agency"),
    portalUrl: notAsked("portal"),
    recordType: notAsked("record type"),
    documents: {
      value: items.length ? items : null,
      sourceUrl: docs.sourceUrl,
      quote: text(docs.quote),
      origin: "kb",
      ...(items.length ? {} : { notFound: text(docs.notFound) || "the page lists no documents" }),
    },
    fee: notAsked("fee"),
  };
  const row = db.get<Row>("SELECT payload_json, updated_at, verified_at FROM permit_process_lookups WHERE profile_key = ?", [permitProcessKey(profile.state, profile.ahj)]);
  if (row?.verified_at) return;
  const earlier = row ? parseJson<PermitProcessLookup | null>(text(row.payload_json), null) : null;
  const ours = earlier?.model === REFERENCE_CHECKLIST_MODEL;
  if (row && !ours && runtimeRowIsNewer(text(row.updated_at), text(docs.observedAt))) return;
  const superseded = `superseded by ${profile.ahj}'s published checklist (${docs.sourceUrl}, read ${text(docs.observedAt)}) — see "${REFERENCE_CHECKLIST_LABEL}"`;
  const kept = (earlier?.permits ?? []).filter((p) => p.label !== REFERENCE_CHECKLIST_LABEL)
    .map((p) => ({ ...p, documents: { value: null, sourceUrl: "", quote: "", origin: "kb" as const, notFound: superseded } }));
  // Nothing to change (our own row, or a runtime row this seed already applied on a same-day tie):
  // a reboot writes nothing.
  if (earlier && JSON.stringify(earlier.permits) === JSON.stringify([...kept, permit])) return;
  const base: Omit<PermitProcessLookup, "profileKey" | "confidence"> = earlier && !ours
    ? earlier
    : {
        state: profile.state,
        ahj: profile.ahj,
        issuingAgency: notAsked("issuing agency"),
        permitStructure: notAsked("permit structure"),
        permits: [],
        lookedUpAt: text(docs.observedAt),
        model: REFERENCE_CHECKLIST_MODEL,
        notes: [`Seeded from ${profile.sourceSheet || "the AHJ process reference"}: the documents list cited to ${docs.sourceUrl}. Not verified.`],
      };
  savePermitProcessLookup(db, { ...base, permits: [...kept, permit] });
}

function eventExists(db: AppDb, projectId: string, eventType: string): boolean {
  const row = db.get<Row>("SELECT id FROM knowledge_events WHERE project_id = ? AND event_type = ? LIMIT 1", [projectId, eventType]);
  return Boolean(row);
}

// Teach the shared knowledge base from projects that predate a learning change.
// Deliberately cross-tenant: an AHJ's behaviour learned from one job should help
// everyone (see the shared-knowledge policy in CLAUDE.md).
//
// BOUNDED. This used to `SELECT * FROM projects` unbounded on every single startup,
// re-walking the whole table plus several per-project queries even though every
// project was already backfilled and guarded by eventExists. That is fine at fifty
// projects and a slow boot at fifty thousand. It now takes only projects with no
// backfill event yet, a batch at a time, and says so when it caps out — the work is
// idempotent, so the remainder is simply picked up on the next restart.
const BACKFILL_BATCH = Number(process.env.KB_BACKFILL_BATCH || 500);

function backfillExistingProjectLearning(db: AppDb): void {
  const projects = db.query<Row>(
    `SELECT p.* FROM projects p
     WHERE COALESCE(p.learning_excluded, 0) = 0
       -- An excluded project never earns its backfill event (it learns nothing), so without
       -- this filter it would be re-selected on every boot and could fill the whole batch.
       AND NOT EXISTS (
       SELECT 1 FROM knowledge_events e
       WHERE e.project_id = p.id AND e.event_type = 'backfill.v2.project'
     )
     ORDER BY p.created_at ASC
     LIMIT ?`,
    [Math.max(1, BACKFILL_BATCH)],
  );
  if (projects.length >= BACKFILL_BATCH) {
    console.log(`[kb] backfilling ${projects.length} project(s) this start; more remain and will run on the next restart.`);
  }
  for (const row of projects) {
    const project = projectFromRow(row);
    upsertProjectFingerprint(db, project);
    if (!eventExists(db, project.id, "backfill.v2.project")) {
      learnFromProject(db, project, "backfill.v2.project");
    }

    for (const target of db.query<Row>("SELECT * FROM permit_check_targets WHERE project_id = ?", [project.id])) {
      const eventType = `backfill.v2.permit_target.${text(target.id)}`;
      if (eventExists(db, project.id, eventType)) continue;
      learnFromPermitTarget(
        db,
        project,
        {
          jurisdiction: text(target.jurisdiction),
          portalName: text(target.portal_name),
          portalUrl: text(target.portal_url),
          applicationNumber: text(target.application_number),
          permitNumber: text(target.permit_number),
        },
        eventType,
      );
    }

    for (const correction of db.query<Row>("SELECT * FROM corrections WHERE project_id = ?", [project.id])) {
      const eventType = `backfill.v2.correction.${text(correction.id)}`;
      if (eventExists(db, project.id, eventType)) continue;
      learnFromCorrection(
        db,
        project,
        text(correction.id),
        {
          bucket: text(correction.correction_bucket) as CorrectionBucket,
          rootCause: text(correction.root_cause),
          requiredAction: text(correction.required_action),
          assignedTo: text(correction.assigned_to),
          draftResponse: text(correction.draft_response),
          newRuleRecommended: bool(correction.new_rule_recommended),
        },
        text(correction.correction_text),
        text(correction.source),
        eventType,
      );
    }

    for (const status of db.query<Row>("SELECT * FROM permit_status_checks WHERE project_id = ? ORDER BY created_at ASC, rowid ASC", [project.id])) {
      const eventType = `backfill.v2.permit_status.${text(status.id)}`;
      if (eventExists(db, project.id, eventType)) continue;
      const target = status.target_id
        ? db.get<Row>("SELECT * FROM permit_check_targets WHERE id = ? AND project_id = ?", [text(status.target_id), project.id])
        : null;
      learnFromPermitStatus(
        db,
        project,
        {
          id: text(status.id),
          projectId: project.id,
          targetId: status.target_id == null ? null : text(status.target_id),
          source: text(status.source) as PermitStatusCheck["source"],
          rawStatusText: text(status.raw_status_text),
          statusLabel: text(status.status_label),
          outcome: text(status.outcome) as PermitStatusCheck["outcome"],
          confidence: Number(status.confidence ?? 0),
          correctionId: status.correction_id == null ? null : text(status.correction_id),
          reviewedByAhj: bool(status.reviewed_by_ahj),
          readyForIssue: bool(status.ready_for_issue),
          issueFeeDue: bool(status.issue_fee_due),
          applicationNumber: text(status.application_number),
          permitNumber: text(status.permit_number),
          message: text(status.message),
          createdAt: text(status.created_at),
        },
        target
          ? {
              jurisdiction: text(target.jurisdiction),
              portalName: text(target.portal_name),
              portalUrl: text(target.portal_url),
              createdAt: text(target.created_at),
            }
          : null,
        eventType,
      );
    }
  }
}
