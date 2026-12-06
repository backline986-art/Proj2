// HUMAN-VERIFIED INFORMATION PAGES (#344, owner ruling 2026-10-15: option B; proposal approved
// 2026-10-16) — the backend half.
//
// The network backstop (portal-bot/src/filingBackstop.ts openInfoPagePass) may let ONE forward
// request off an information page through hard rule 1's review lockdown (4b), only when a NAMED
// PERSON verified that exact page and the run has entered nothing (shared/src/infoPagePass.ts).
// This module is the ONLY writer of both tables (infoPagePass.test's source scan pins it):
//
//   portal_info_page_candidates — project-scoped EVIDENCE a learn recorded when the backstop held
//     an unverified information page (recordInfoPageCandidate, called by autoLearn's finalize).
//     Evidence, never authority.
//   portal_info_page_passes — the SERVER-OWNED RECORD (shared knowledge: hashes, names, structure).
//     ONE function creates a row: verifyInfoPageCandidate, a named person's verify, built from the
//     candidate ROW (never a request body). No path ever UPDATEs a row. A row is WITHDRAWN by a
//     DELETE (removeInfoPagePass, the one delete) — by a person, by an incident a run reports (§4 of
//     the proposal: the page drifted before the click, or did not read as "not filed" after it),
//     or with the project it was verified on. History stays in the audit log. Never written by a
//     learn, an import, research, a replay, a recipe save, a correction or a migration (rule 3).
//
// AUTHORITY IS THE PERSON'S VERIFICATION ON RECORD (liveInfoPagePasses, the ONE effective-row
// predicate the bot input and the KB list both read): a pass row counts only while its source
// candidate row says a person verified it — status 'verified', pass_id = this row, the same person
// and time — and the row is exactly what verifyInfoPageCandidate builds from that candidate. A row
// written any other way (a direct INSERT, a copy, a row "moved" to another host / path / control /
// step sequence) is never handed to a run (the #354 lesson: data a generic path can write is never
// authority for a click).
//
// AT MOST ONCE PER PROJECT (round 2): this module also owns the project's LEARN LEDGER in the audit
// log — each learn attempt's start (before it touches the portal), whether it ended as a clean hold,
// each admitted use (written the moment the learner reports it), each hold at a verified page, and
// a named person's "allow once more" — and infoPagePriorProgress reads it with the project's
// filings, numbers, drafts and staged / paused / interrupted runs. Every one of those actions is
// named only here and written by one function each (infoPagePass.test's source scan).
//
// MAY HAVE FILED (round 3): an after-click incident (a receipt-like page, the run entering none of
// the job's data on the page the verified click led to, or a learn that died before that page was
// judged) puts a warning on EVERY project in the pass's use ledger — "The verified page may have
// filed — check the portal for this project" — read on the project's card and, named within the
// viewer's own org, on the pass's knowledge-base entry.
import { DEFAULT_ORG_ID, type AppDb } from "./db";
import { trackKind } from "./permitMonitor";
import { isInformationalPageUrl, isPermitPortalUrl, isUtilityPlatformUrl, namedInterconnectionPlatforms, namedPermitPlatforms, portalHostOf, portalUrlsInText, salesforceTenantKind } from "./portalChannel";
import { resolvedUtilityFilingKey } from "./utilityFilingLookup";
import { KNOWN_POWERCLERK_PORTALS, knownPowerClerkPortalFor, knownPowerClerkUtility, sameUtilityEntity } from "./utilityIdentity";
import { isVerifiedKnowledge } from "./knowledgeBase";
import { isNotServedRecipe, sameEntity } from "./portalRecipes";
import { addAuditLog } from "./audit";
import { HttpError } from "./httpError";
import { id as newId } from "./ids";
import { nowIso } from "./time";
import {
  INFO_PAGE_IDENTITY_VERSION, infoPageAfterClickAckWording, infoPageJobValues, infoPagePassExpiryRefusals, infoPageProjectValueRefusals, infoPageRequestRefusals, infoPageShapeRefusals, infoPageVerifyWarnings,
  verifiedInfoPageFromCandidate,
  type InfoPageDigest, type InfoPageEvidence, type InfoPageObservedRequest, type InfoPagePrefixStep,
} from "../../shared/src/infoPagePass";
import { isPlannerSecretKey } from "./projectSecrets";
import type { ProjectRecord } from "../../shared/src/types";
import { isFilingOrPaymentRequest, isPayRequestUrl } from "../../shared/src/portalSafety";
import { INFO_PAGE_AUTO_PASS_WORDS, infoPageAutoPassIdentityOf, isInfoPageAutoPassId } from "../../shared/src/infoPageAutoPass";
import type { InfoPageAutoPassListing, InfoPageCandidateCapture, InfoPageCandidateRecord, InfoPageFilingWarning, InfoPageIncident, InfoPagePassFilingWarning, InfoPagePassRecord, InfoPageProjectSideState, VerifiedInfoPage } from "../../shared/src/types";

type Row = Record<string, unknown>;
const s = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
const parse = <T>(text: unknown, fallback: T): T => { try { return JSON.parse(s(text)) as T; } catch { return fallback; } };
const HEX64 = /^[0-9a-f]{64}$/;

/** Canonical JSON (object keys sorted, arrays in order): the provenance comparison. */
const canon = (v: unknown): string => {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canon(o[k])}`).join(",")}}`;
};

// ---------------------------------------------------------------------------------------------
// The bot's input
// ---------------------------------------------------------------------------------------------

const passRowToVerified = (r: Row): VerifiedInfoPage => ({
  id: s(r.id),
  identityVersion: Number(r.identity_version),
  identitySha256: s(r.identity_sha256),
  origin: s(r.origin),
  path: s(r.path),
  queryKeys: parse<string[]>(r.query_keys_json, []),
  components: {
    pageSha: s(r.page_sha256), titleSha: s(r.title_sha256), structureSha: s(r.structure_sha256),
    textSha: s(r.text_sha256), controlSha: s(r.control_sha256), requestSha: s(r.request_sha256),
  },
  controlTag: s(r.control_tag),
  controlType: s(r.control_type),
  controlName: s(r.control_name),
  controlLabel: s(r.control_label),
  request: { method: s(r.request_method), where: s(r.request_where), actionSha256: s(r.request_action_sha256), media: s(r.request_media), body: parse<Array<[string, string]>>(r.request_body_json, []) },
  prefix: parse<Array<[string, string, string]>>(r.prefix_json, []),
  verifiedAt: s(r.verified_at),
});

/**
 * IS THIS PASS ROW A PERSON'S VERIFICATION ON RECORD? Its source candidate says so (verified, this
 * pass, the same person at the same time), and the row is EXACTLY what verifyInfoPageCandidate
 * builds from that candidate. Anything else — a row inserted by another path, or one whose host,
 * path, control, request or step sequence was changed after the fact — is not authority.
 */
function passIsOnRecord(db: AppDb, r: Row): boolean {
  if (!s(r.verified_at) || !s(r.verified_by) || !s(r.source_candidate_id)) return false;
  const c = db.get<Row>("SELECT * FROM portal_info_page_candidates WHERE id = ?", [s(r.source_candidate_id)]);
  if (!c) return false;
  if (s(c.status) !== "verified" || s(c.pass_id) !== s(r.id)) return false;
  if (s(c.decided_by) !== s(r.verified_by) || s(c.decided_at) !== s(r.verified_at)) return false;
  const digest = parse<InfoPageDigest | null>(c.digest_json, null);
  if (!digest || digest.identitySha256 !== s(c.identity_sha256)) return false;
  let built: Omit<VerifiedInfoPage, "id" | "verifiedAt">;
  try {
    built = verifiedInfoPageFromCandidate({ identityVersion: Number(c.identity_version), identitySha256: s(c.identity_sha256), digest, prefix: parse<InfoPagePrefixStep[]>(c.prefix_json, []) });
  } catch { return false; }
  const { id: _id, verifiedAt: _at, ...row } = passRowToVerified(r);
  void _id; void _at;
  return canon(row) === canon(built);
}

/** THE effective-row predicate: a person's verification on record, at the current identity
 *  version, and (round 4) NOT EXPIRED — within INFO_PAGE_PASS_MAX_AGE_DAYS of the verification and
 *  under INFO_PAGE_PASS_MAX_PROJECTS distinct projects in the use ledger (shared
 *  infoPagePassExpiryRefusals; an unreadable ledger is expired). The bot input (autoLearn) and the KB
 *  list both read it. Reads only. */
export function liveInfoPagePasses(db: AppDb, nowMs: number = Date.now()): VerifiedInfoPage[] {
  const rows = db.query<Row>(
    `SELECT * FROM portal_info_page_passes
      WHERE verified_at <> '' AND verified_by <> '' AND identity_version = ?
      ORDER BY verified_at`, [INFO_PAGE_IDENTITY_VERSION]);
  const uses = infoPagePassUseCounts(db);
  return rows.filter((r) => passIsOnRecord(db, r))
    .filter((r) => infoPagePassExpiryRefusals(s(r.verified_at), uses ? uses.get(s(r.id)) ?? 0 : null, nowMs).length === 0)
    .map(passRowToVerified);
}

/** ROUND 4 — HOW MANY DISTINCT PROJECTS EACH PASS ADMITTED: the use ledger (ACT_PASSED, one row per
 *  admission, written the moment the learner reports it), plus the uses a deleted project left behind
 *  (ACT_USE_RETAINED — deleting a project deletes its audit rows, and must never hand a pass a use
 *  back). Read in JS (a malformed row names no pass). null = unreadable (the caller fails closed).
 *  Reads only. */
function infoPagePassUseCounts(db: AppDb): Map<string, number> | null {
  try {
    const by = new Map<string, Set<string>>();
    for (const u of db.query<{ project_id: string | null; action: string; details: string }>(
      "SELECT project_id, action, details FROM audit_logs WHERE action IN (?, ?)", [ACT_PASSED, ACT_USE_RETAINED])) {
      const d = parse<Row>(u.details, {});
      const passId = s(d.passId);
      const pid = u.action === ACT_PASSED ? s(u.project_id) : s(d.projectId);
      if (!passId || !pid) continue;
      if (!by.has(passId)) by.set(passId, new Set());
      by.get(passId)!.add(pid);
    }
    return new Map(Array.from(by.entries()).map(([k, v]) => [k, v.size]));
  } catch { return null; }
}

/** The use counts, read at most once per caller (a list reads the ledger once, not once per row). */
type UsesOf = () => Map<string, number> | null;
const usesOnce = (db: AppDb): UsesOf => {
  let memo: Map<string, number> | null | undefined;
  return () => (memo === undefined ? (memo = infoPagePassUseCounts(db)) : memo);
};

/** ROUND 4 — why this pass row's verification is no longer authority (empty = within both limits).
 *  Reads only. */
function passExpiry(db: AppDb, r: Row, nowMs: number = Date.now(), usesOf: UsesOf = usesOnce(db)): string[] {
  const uses = usesOf();
  return infoPagePassExpiryRefusals(s(r.verified_at), uses ? uses.get(s(r.id)) ?? 0 : null, nowMs);
}

/** ROUND 4 — the EXPIRED pass for this exact page, if one is on file: why it expired (the card and
 *  the run message say "verification expired — a person re-verifies"). Empty = none, or it is live.
 *  Reads only. */
export function expiredInfoPagePassFor(db: AppDb, identitySha256: string, nowMs: number = Date.now(), usesOf: UsesOf = usesOnce(db)): { passId: string; verifiedAt: string; why: string[] } | null {
  const r = db.get<Row>("SELECT * FROM portal_info_page_passes WHERE identity_sha256 = ?", [s(identitySha256)]);
  if (!r) return null;
  const why = passExpiry(db, r, nowMs, usesOf);
  return why.length ? { passId: s(r.id), verifiedAt: s(r.verified_at), why } : null;
}

// ---------------------------------------------------------------------------------------------
// The learn ledger and prior progress (round 2: a pass admits at most once per project)
// ---------------------------------------------------------------------------------------------

// THE AUDIT ACTIONS THAT ARE AUTHORITY for the information-page question. Named only here (the
// infoPagePass.test source scan pins every literal to this file, and each write to its one function):
// a forged "clean" row would turn a learn that entered data into one that did not, a forged
// allowance would lift a project's progress. Only addAuditLog writes audit_logs, never with an action
// a request body chose.
/** A learn of this project touched this portal (written BEFORE the walk: a learn that dies keeps it). */
const ACT_LEARN_STARTED = "portal.info_page_learn_started";
/** That learn ended HELD, untouched, at an information page (the only learn that is not progress). */
const ACT_LEARN_CLEAN = "portal.info_page_learn_clean";
/** The backstop admitted a verified page's one request on a run of this project (written at once). */
const ACT_PASSED = "portal.info_page_passed";
/** A run of this project was held at a verified page only because of its prior progress. */
const ACT_HELD_VERIFIED = "portal.info_page_held_verified";
/** A named person allowed the pass ONCE MORE for this project and side. */
const ACT_ALLOWED_AGAIN = "portal.info_page_pass_allowed_again";
/** ROUND 3: an after-click incident on a pass this project USED — the verified page may have filed
 *  for this project (the warning on its card and on the pass's knowledge-base entry). Evidence only.
 *  ROUND 4 (rule 6): the incident's text rides only on rows of projects in the incident project's
 *  org; any other org's project gets a GENERIC row (no text, no names, no counts). */
const ACT_MAY_HAVE_FILED = "portal.info_page_may_have_filed";
/** ROUND 4: a deleted project's uses of a pass, kept project-less so the expiry count never drops
 *  (deleting a project deletes its audit rows). Authority for the count: one writer. */
const ACT_USE_RETAINED = "portal.info_page_pass_use_retained";
/** #279 (Helm's review of #294): a verified page's click led to ANOTHER information page. The pass is
 *  kept, but it WAITS: no run may use it again until a person rules on the page it led to. */
const ACT_NEXT_INFO = "portal.info_page_next_information";
/** The page it led to, as recorded for a person to verify: the candidate that rules on the wait. */
const ACT_NEXT_INFO_PAGE = "portal.info_page_next_information_page";
/** The ruling: "released" (a person verified the page it led to) or "declined" (a person said it is
 *  not an information page: the pass is withdrawn as an after-click incident). */
const ACT_NEXT_INFO_RULED = "portal.info_page_next_information_ruled";

type Side = "ahj" | "utility";
const sideOf = (scope: unknown): Side | "" => (scope === "ahj" || scope === "utility" ? scope : "");
/** A row's side: its details.scope, else its track (nem = utility). Unknown = both sides. */
const rowOnSide = (details: Row, side: Side): boolean => {
  const sc = sideOf(details.scope);
  if (sc) return sc === side;
  const tr = s(details.track);
  if (tr) return (tr === "nem") === (side === "utility");
  return true;
};
const maskDigits = (x: unknown): string => s(x).replace(/\d/g, "#");

/** BEFORE EACH LEARN ATTEMPT TOUCHES THE PORTAL (autoLearn): on record first, so a learn that dies,
 *  throws or is interrupted is progress unless it ends clean. Returns the start's id. */
export function recordInfoPageLearnStart(db: AppDb, projectId: string, scope: Side, attempt: number, portalUrl: string): string {
  const startId = newId();
  // The learn's own portal URL: the project card reads it back (listInfoPageProjectState), so the
  // card judges the same portal the learner's own check did.
  addAuditLog(db, projectId, "system", "auto-learn", ACT_LEARN_STARTED, { startId, scope, attempt, portalUrl: s(portalUrl).slice(0, 300) });
  return startId;
}

/** IS THIS LEARN'S RESULT A CLEAN HOLD? It stopped at the backstop's hold of an information page
 *  whose run state was clean at the click (the candidate watch opens only then — #366: the
 *  project's history may also have refused, which is not this run's own state — and its request
 *  was observed — held), passed no verified page, reported no after-click incident, reached no
 *  review, paused for nothing and continued no draft — and (round 3, V9) its recorded steps are an
 *  array with NO write in them (fill / select / check / uncheck / upload / press), and it says it
 *  filled nothing. Nothing else is clean: unknown is progress. */
const WRITE_STEP = /^(fill|select|check|uncheck|upload|press|type)$/;
export function isCleanInfoPageHold(l: unknown): boolean {
  const r = (l && typeof l === "object" ? l : {}) as Row;
  const cand = r.infoPageCandidate as Row | undefined;
  const passed = r.infoPagePassed as unknown[] | undefined;
  const incidents = r.infoPageIncidents as Array<{ phase?: string }> | undefined;
  const steps = r.steps as Array<{ action?: unknown }> | undefined;
  // #279: a learn that passed an information page AUTOMATICALLY sent that page's request — never clean.
  const autoPassed = r.infoPageAutoPassed as unknown[] | undefined;
  return r.stopReason === "backstop_abort" && !!cand && typeof cand === "object" && !!cand.observed
    && !(Array.isArray(passed) && passed.length) && !(Array.isArray(autoPassed) && autoPassed.length) &&!(Array.isArray(incidents) && incidents.some((i) => i && i.phase === "after"))
    && r.reachedReview !== true && !r.pauseReason && !r.continuedDraft
    && Array.isArray(steps) && !steps.some((st) => !st || typeof st !== "object" || WRITE_STEP.test(String(st.action ?? "")))
    && r.filledSomething !== true;
}

/** THE LEARN ENDED CLEAN (isCleanInfoPageHold): its start no longer counts as progress. */
export function recordInfoPageLearnClean(db: AppDb, projectId: string, scope: Side, startId: string): void {
  if (!startId) return;
  addAuditLog(db, projectId, "system", "auto-learn", ACT_LEARN_CLEAN, { startId, scope });
}

/** A run of this project was held at a verified page because of its prior progress (the card then
 *  offers "Allow once more for this project"). Evidence, never authority. */
export function recordInfoPageHeldVerified(db: AppDb, projectId: string, scope: Side, runId: string, held: ReadonlyArray<{ passId: string; where: string; why?: string[] }> | null | undefined): void {
  for (const h of Array.isArray(held) ? held.slice(0, 3) : []) {
    addAuditLog(db, projectId, "portal_bot", "network backstop", ACT_HELD_VERIFIED, {
      scope, runId: s(runId).slice(0, 120), passId: s(h?.passId).slice(0, 80), where: s(h?.where).slice(0, 200),
    });
  }
}

/** Whose filing a tracked row is (#365): "utility" or "ahj" only when its columns say so and agree —
 *  trackKind, the one answer, plus a consistency check. A row on the columns' defaults (no
 *  permit_type: legacy rows, raw writes) or with contradictory columns ('nem' + a permit discipline)
 *  cannot say: null, and it counts on both sides. */
function trackedRowSide(t: Row): Side | null {
  const pt = s(t.permit_type).trim().toLowerCase();
  if (trackKind(s(t.target_type), pt) === "nem") return pt === "" || pt === "nem" ? "utility" : null;
  // Helm's review (S5): only the permit tracks ensureCheckTarget writes are positively the permit
  // side — free text a body field stored ("interconnection") cannot say, so it counts on both.
  return KNOWN_PERMIT_TRACKS.has(pt) ? "ahj" : null;
}
const KNOWN_PERMIT_TRACKS = new Set(["building", "electrical", "combo", "permit", "mpu", "structural"]);

/** A POSITIVE interconnection platform (Helm's review, blocker 1; round 3: THE HOST ONLY): a host on
 *  the utility platform list (PowerClerk, ConnectTheGrid, customerapplication.com, a utility's own
 *  domain) — and NEVER a Salesforce Experience site. isUtilityPlatformUrl fails closed for LAUNCHING
 *  on the permit track, so it reads an unknown tenant (a city's own my.site.com portal) as a
 *  utility's; and salesforceTenantKind's "utility" rests on words that say nothing about who owns
 *  the host — a utility word, suffix or brand anywhere in the label ("coopercity", "edisonnj",
 *  "cityofelectriccity") or an interconnection word in the PATH (a carve-out NEM learn on the city's
 *  own site at /s/interconnection-application). As evidence that a filing was made ELSEWHERE, either
 *  would fail open: a Salesforce site is never one here. */
function isPositiveInterconnectionPlatform(u: string): boolean {
  // Helm's 10-18 re-check (should-fix 3): a PARSED host only. isUtilityPlatformUrl reads
  // a scheme-less value as one raw string, so "status.cedarvale.gov/track?src=x.powerclerk.com" (a
  // NEM tracking URL saved verbatim) "ended with" a platform host. Read as asPortalUrl reads it.
  const url = asPortalUrl(u);
  return url !== "" && isUtilityPlatformUrl(url) && salesforceTenantKind(url) === null;
}

/** ONE STORED PIECE AS A PORTAL URL, or "" (round 4, the S4 residue; the 10-18 re-check, should-fix 3 and the
 *  nit): wrappers stripped (brackets, straight and smart quotes, a trailing comma or period); a piece
 *  with a scheme read as is; a scheme-less host[/path] — on ANY top-level domain ("permits.x.online/
 *  apply", "epermits.x.co/apply", which the KB route stores verbatim), or a dotted-quad IPv4
 *  ("10.20.30.40/apply") — read as https; a trailing-dot host ("permits.x.gov./apply") read without
 *  its dot. A piece that is no host at all ("N/A", "nem@x.gov") names no portal here. */
function asPortalUrl(raw: string): string {
  const p = s(raw).trim().replace(/^[<("'[“”‘’«]+/, "").replace(/[>)"'\].,“”‘’»]+$/, "");
  if (!p) return "";
  const u = /^https?:\/\//i.test(p) ? p
    : /^(?:(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+\.?|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?:[/?#]|$)/i.test(p) ? `https://${p}` : "";
  const out = u.replace(/^(https?:\/\/[^/?#:]+)\.(?=[:/?#]|$)/i, "$1");
  return portalHostOf(out) ? out : "";
}

/** The portal URLs a utility KB row's portal_url VALUE yields: the value split on whitespace, commas,
 *  semicolons and pipes, each piece read by asPortalUrl (Helm's review, S4: every URL in it). */
function kbPortalUrlField(portalUrl: string): string[] {
  return portalUrl.split(/[\s,;|]+/).map(asPortalUrl).filter(Boolean);
}

/** EVERY PORTAL URL A UTILITY KB ROW NAMES: its portal_url (kbPortalUrlField), plus the links
 *  portalUrlsInText finds in it ("[City portal](https://…)", "nem@cedarvale.gov") and in the
 *  free-text portal_name. unread: the portal_url holds a value that yields no URL at all. (Each
 *  value is read once: portalUrlsInText grows with the square of a long value.) */
function kbRowPortalUrls(portalUrl: string, portalName: string): { urls: string[]; unread: boolean } {
  const field = kbPortalUrlField(portalUrl);
  const inText = portalUrlsInText(portalUrl);
  return { urls: [...field, ...inText, ...portalUrlsInText(portalName)], unread: portalUrl.trim() !== "" && !field.length && !inText.length };
}

/** WHAT A KB ROW'S NOTES SAY ABOUT WHERE IT IS SUBMITTED (the 10-18 re-check, should-fix 2): every "Submit
 *  instructions:" segment (the reference import writes it as its own " | " segment) to the END of that
 *  segment — its value may hold labels of its own ("Two paths. Inside Mallow city limits: apply
 *  through …", "Step 1: … Step 2: …") — and every "Submission: …" sentence (research and a verify
 *  write it) up to the label research or a verify writes NEXT, or the segment's end. */
const SUBMISSION_NEXT_LABEL = /\b(?:Smart inverter settings|Meter aggregation|AC disconnect|Export limit|Steps|Tips):/;
function submissionSentence(segment: string): string | null {
  const at = /\bSubmission:\s*/.exec(segment);
  if (!at) return null;
  const rest = segment.slice(at.index + at[0].length);
  const stop = rest.search(SUBMISSION_NEXT_LABEL);
  return (stop >= 0 ? rest.slice(0, stop) : rest).trim().replace(/[.\s]+$/, "");
}
const noteSegmentsOf = (notes: unknown): string[] => s(notes).split(" | ").map((x) => x.trim()).filter(Boolean);
function submissionWordsInNotes(notes: unknown): string[] {
  const out: string[] = [];
  for (const seg of noteSegmentsOf(notes)) {
    const si = /\bSubmit instructions:\s*/i.exec(seg);
    if (si) out.push(seg.slice(si.index + si[0].length));
    const sub = submissionSentence(seg);
    if (sub) out.push(sub);
  }
  return out;
}
/** A person's verify writes ONE segment that begins so (knowledgeBase.saveVerifiedUtilityProfile). */
const VERIFY_SEGMENT = /^Human-verified utility NEM profile\./i;
/** Words that name only a CHANNEL, never whose portal ("Online", "Online portal", "Email", "In
 *  person"): no evidence against a platform (the 10-18 re-check, should-fix 1). */
const CHANNEL_WORDS = new Set(["online", "on", "line", "web", "website", "site", "internet", "electronic", "electronically", "email", "e", "mail", "mailed", "postal",
  "fax", "in", "person", "portal", "application", "applications", "form", "forms", "submit", "submitted", "submission", "upload", "via", "by", "through", "the", "an", "a",
  "or", "and", "to", "at", "of", "its", "our", "their", "own", "utility", "utilities", "s", "customer", "customers"]);

/** POSITIVE EVIDENCE THAT THIS UTILITY'S NEM IS FILED ON ITS OWN PLATFORM (#365): its own records —
 *  utility-keyed KB rows of ANY confidence and its COMPLETE utility recipes — name at least one
 *  portal, and every portal they name is a utility interconnection platform (information pages
 *  ignored). A utility that names a city's portal anywhere (a carve-out utility, verified or only
 *  seeded: the operator may have filed it there by hand), any other portal, or nothing at all: false.
 *  WHOSE records: only a STRONG match (a known identity, or the same name) is evidence FOR the
 *  platform; a row that matches only by the fuzzy entity score (portalRecipes.sameEntity) can add
 *  caution — a non-platform portal there counts the number — but never vouches for a platform.
 *  WHICH RECIPES VOUCH (Helm's 10-18 re-check, blocker 2): only a COMPLETE one that its portal
 *  never refused. A failed learn's stub (needs_rerecord), a paused one (recording) and a "not served
 *  here" refusal (recordPortalNotServed, which means the opposite) record only that a learn STARTED
 *  there; every recipe's URL still feeds the own-host guard and the every-portal-a-platform test.
 *  THE UTILITY FILING LOOKUP (round 3, items 2 and 4) can make the number count — a filing that
 *  names no platform, a URL its source page names off the platform, a source page on a host in
 *  question or on a permit vendor's — but is never the only record that vouches: a web-researched,
 *  shared lookup alone, with no KB row or complete utility recipe of this utility naming a platform,
 *  counts.
 *  WORDS (round 4): a record's words that name a permit vendor or a city's permit portal
 *  (portalChannel.namedPermitPlatforms — a lookup's filing name or quote, found or not; a KB row's
 *  portal name, platform, submission method or (the 10-18 re-check) submission notes, any confidence, strong or
 *  fuzzy) count the number, whatever else is on file. Words that merely name NO platform count it
 *  only from the lookup's filing NAME and from a person's VERIFIED row (its name, platform, or the
 *  method its own verify typed) — never from a seeded or learned row's free text (research writes
 *  labels this code cannot read: "Unknown (…)", "Custom"), never from a bare channel word ("Online",
 *  "email"), and never for a utility whose tenant this codebase knows by heart (utilityIdentity:
 *  PacifiCorp, Portland General — each files on exactly one tenant). */
function utilityFilesOnlyOnInterconnectionPlatform(db: AppDb, state: string, utility: string, hostsInQuestion: ReadonlySet<string>): boolean {
  if (!utility.trim()) return false;
  const st = state.trim().toUpperCase();
  const norm = (x: string): string => x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const positive = (u: string): boolean => isPositiveInterconnectionPlatform(u);
  // A STRONG match is in this state for certain: a row with no state can add caution, never vouch.
  const sameState = (r: Row) => s(r.state).trim().toUpperCase() === st && st !== "";
  const strong = (r: Row) => sameState(r) && (sameUtilityEntity(state, s(r.utility), utility) || norm(s(r.utility)) === norm(utility));
  const weak = (r: Row) => !strong(r) && sameEntity(state, utility, s(r.state).trim() || state, s(r.utility));
  const identity = knownPowerClerkUtility({ state, utility });
  /** urls: every portal the record names. vouches: the record may stand as evidence FOR a platform
   *  (every KB row; a recipe only when complete and never refused). urlUnread: a KB portal_url that
   *  holds a value but yields no URL. */
  type Rec = { r: Row; urls: string[]; words: string[]; verified: boolean; kb: boolean; vouches: boolean; urlUnread: boolean };
  // THIS UTILITY'S ROWS ONLY are read for URLs and words (the 10-18 re-check, a nit: portalUrlsInText grows
  // with the square of a value's length — one huge value on ANOTHER utility's row slowed every
  // hand-out and admission).
  const ours = (r: Row) => strong(r) || weak(r);
  const rows: Rec[] = [
    // portal_url read for every URL in it (kbRowPortalUrls); portal_name is free text, read for the
    // links in it — and, with the platform, the submission method and (the 10-18 re-check) the notes' own
    // submission words (not for a tenant known by heart: its prose may name the permit office as a
    // prerequisite), for its words.
    ...db.query<Row>("SELECT state, utility, portal_url, portal_name, portal_platform, submission_method, notes, verified_at FROM permit_utility_knowledge WHERE (ahj IS NULL OR ahj = '') AND utility != ''")
      .filter(ours)
      .map((r) => {
        const read = kbRowPortalUrls(s(r.portal_url), s(r.portal_name));
        return {
          r, urls: read.urls,
          words: [s(r.portal_name), s(r.portal_platform), s(r.submission_method), ...(identity ? [] : submissionWordsInNotes(r.notes))],
          verified: isVerifiedKnowledge(r), kb: true, vouches: true, urlUnread: read.unread,
        };
      }),
    ...db.query<Row>("SELECT state, utility, portal_url, status, flag_reason FROM portal_recipes WHERE scope_type = 'utility' AND portal_url IS NOT NULL AND portal_url != ''")
      .filter(ours)
      .map((r) => ({ r, urls: [s(r.portal_url)], words: [], verified: false, kb: false, vouches: s(r.status) === "complete" && !isNotServedRecipe(r), urlUnread: false })),
  ];
  const mine = rows.filter((x) => strong(x.r));
  const kin = rows.filter((x) => weak(x.r));
  // (1) A RECORD OF THIS UTILITY (strong or fuzzy, any confidence) WHOSE WORDS NAME A PERMIT VENDOR OR
  //     A CITY'S PERMIT PORTAL: a verified "City of Cedarvale Accela Citizen Access" / platform
  //     "Accela" / method "City permit portal" merged onto a row that still holds a stale seeded
  //     PowerClerk URL (a verify keeps a field it leaves blank), or the reference import's "Submit
  //     instructions: Submit through the City of Larkspur Accela Citizen Access portal" — it counts.
  if ([...mine, ...kin].some((x) => namedPermitPlatforms(x.words).length)) return false;
  // A PERSON'S VERIFIED portal_url THAT YIELDS NO URL (the 10-18 re-check, a nit: a value this code cannot read
  // as a host — smart quotes, an odd spelling): no evidence for a platform, so it counts.
  if ([...mine, ...kin].some((x) => x.kb && x.verified && x.urlUnread)) return false;
  // THIS UTILITY'S OWN PLATFORM PORTAL, BY NAME: what a strong KB row whose every URL is a platform
  // calls it — a person's verified row only when that name itself names a platform (the 10-18 re-check,
  // should-fix 1: a verify that typed the city's portal name kept the stale tenant URL) — and the
  // known tenant's name.
  const platformNames = new Set([
    ...mine.filter((x) => x.kb && x.urls.length > 0 && x.urls.every(positive) && (!x.verified || namedInterconnectionPlatforms(s(x.r.portal_name)).length > 0))
      .map((x) => norm(s(x.r.portal_name))),
    identity ? norm(KNOWN_POWERCLERK_PORTALS[identity].portalName) : "",
    // …and the name this job's brand gives it (#562: "Rocky Mountain Power Customer Generation Portal").
    identity ? norm(knownPowerClerkPortalFor(identity, state).portalName) : "",
  ].filter(Boolean));
  /** Words that name a portal but no interconnection platform — not a bare channel word, not this
   *  utility's own platform portal's name — for a utility whose tenant is not known by heart. */
  const namesNoPlatform = (w: string): boolean => !identity && norm(w) !== ""
    && !norm(w).split(" ").every((t) => CHANNEL_WORDS.has(t))
    && !namedInterconnectionPlatforms(w).length && !platformNames.has(norm(w));
  // (2) A PERSON'S VERIFIED ROW OF THIS UTILITY whose name, platform or method names no
  //     interconnection platform — WHATEVER URL it holds (the 10-18 re-check, should-fix 1: a verify that leaves
  //     the URL blank keeps the stale seeded tenant URL, upsertKnowledge's scalar()) — counts. The
  //     method is the one the verify ITSELF typed (its "Submission: …" sentence), or the column only
  //     when no other segment wrote a "Submission:" (research's "online portal" is not the person's).
  //     It stands down when that verify itself names a platform ("Portal platform: PowerClerk").
  for (const x of mine) {
    if (!x.kb || !x.verified) continue;
    const segs = noteSegmentsOf(x.r.notes);
    const verifies = segs.filter((seg) => VERIFY_SEGMENT.test(seg));
    const latest = verifies.length ? verifies[verifies.length - 1] : "";
    if (latest && namedInterconnectionPlatforms(latest).length) continue;
    const typed = latest ? submissionSentence(latest) : null;
    const othersWroteIt = segs.some((seg) => !VERIFY_SEGMENT.test(seg) && submissionSentence(seg) !== null);
    const method = typed !== null ? typed : othersWroteIt ? "" : s(x.r.submission_method);
    if ([s(x.r.portal_name), s(x.r.portal_platform), method].some(namesNoPlatform)) return false;
  }
  // WHERE THE PRODUCT SAYS THIS UTILITY TAKES ITS APPLICATION (Helm's review, blocker 2): the utility
  // filing lookup (migration v37) — the NEM track card shows its URL ahead of a seeded KB row, so it is
  // the utility's own record, keyed by its exact name. A lookup that cannot be read: no evidence for a
  // platform (counts).
  let lookupUrls: string[] = [];
  let lookupNamed: string[] = [];
  try {
    const row = db.get<Row>("SELECT payload_json FROM utility_filing_lookups WHERE profile_key = ?", [resolvedUtilityFilingKey(db, state, utility)]);
    if (row) {
      // A row that cannot be parsed throws: unknown, so no evidence for a platform (counts).
      const payload = JSON.parse(s(row.payload_json) || "{}") as unknown;
      // THE SHAPES THE WRITER STORES (saveUtilityFilingLookup; the 10-18 re-check, a nit): a payload object whose
      // filing is an object — its value null (not found) or an object whose name and url are strings
      // (url null when none), its quote and sourceUrl strings, its droppedUrls absent or a list of
      // strings. ANY OTHER SHAPE (a string or list filing, no filing at all, a list value, a number
      // where a string goes): unknown, so it counts.
      const plain = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
      const text = (v: unknown, nullable = true) => v === undefined || (nullable && v === null) || typeof v === "string";
      if (!plain(payload) || !plain(payload.filing)) return false;
      const fact = payload.filing;
      const raw = fact.value;
      if (raw !== undefined && raw !== null && !plain(raw)) return false;
      if (plain(raw) && (!text(raw.name) || !text(raw.url))) return false;
      if (!text(fact.quote) || !text(fact.sourceUrl)) return false;
      if (fact.droppedUrls !== undefined && !(Array.isArray(fact.droppedUrls) && fact.droppedUrls.every((u) => typeof u === "string"))) return false;
      const value = plain(raw) ? raw : null;
      const name = s(value?.name);
      const quote = s(fact.quote);
      // THE URLS THE DOOR DROPPED (round 4): the filing URL the answer named that acceptFilingUrl did
      // not keep — a permit vendor's portal, a host the search never returned, a page off the platform
      // the answer names. Evidence of where the lookup says the utility files, read by host.
      const dropped = (Array.isArray(fact.droppedUrls) ? (fact.droppedUrls as string[]) : []).map((u) => u.trim()).filter((u) => portalHostOf(u) !== "");
      // (3a) ITS WORDS NAME A PERMIT VENDOR OR A CITY'S PERMIT PORTAL — the filing's name or the quote,
      //      found or not ("inside city limits submit through the City of Cedarvale Accela Citizen
      //      Access portal; all other customers use PowerClerk"): it counts.
      if (namedPermitPlatforms([name, quote]).length) return false;
      // (3b) A FILING THAT NAMES NO PLATFORM IS EVIDENCE AGAINST ONE (round 3, B2). The door drops every
      //      permit-vendor URL and keeps only the name ("City of Cedarvale Accela Citizen Access", url
      //      null). Helm's 10-18 re-check (blocker 1): NOT evidence against it only when the
      //      KEPT filing URL is a platform, the filing's NAME names one, or the utility is one whose
      //      tenant is known by heart (the Portland pass — Pacific Power's lookup may name its
      //      "Customer Generation Portal" with no tenant URL kept). The quote is not read here ("no
      //      longer accepts applications on PowerClerk", "Rebates are applied for on PowerClerk"), a
      //      DROPPED URL only adds caution (the door dropped it: the search never attested it, or it is
      //      no application portal — model memory never relaxes the guard), and a name equal to a KB
      //      row's portal name is no exemption (a stale seeded row keeps the old portal's name).
      if (value && !positive(s(value.url)) && !namedInterconnectionPlatforms(name).length && !identity) return false;
      // (3c) Its URL, every URL its source page's own words name (the quote), and a dropped URL off the
      //      platform are portals the utility's lookup names: strong evidence.
      lookupUrls = [s(value?.url), ...portalUrlsInText(quote), ...dropped.filter((u) => !positive(u))].filter(Boolean);
      // The source page is where the answer was READ, not where it is filed (usually the utility's own
      //     interconnection page): it reaches the own-host guard below, so a lookup read off the city's
      //     own site counts the number there — and, on a permit vendor's host or a self-hosted permit
      //     install (the city's Accela tenant), the strong set too. Every dropped URL reaches the guard.
      const source = s(fact.sourceUrl).trim();
      if (isPermitPortalUrl(source)) lookupUrls.push(source);
      lookupNamed = [source, ...dropped];
    }
  } catch {
    return false;
  }
  const keep = (u: string) => portalHostOf(u) !== "" && !isInformationalPageUrl(u);
  // THE RECORDS THAT VOUCH: this utility's KB rows and its complete, never-refused recipes.
  const records = mine.filter((x) => x.vouches).flatMap((x) => x.urls).filter(keep);
  // EVERY PORTAL THIS UTILITY'S OWN RECORDS NAME — a failed, paused or refused recipe's too — must be a
  // platform.
  const own = [...mine.flatMap((x) => x.urls).filter(keep), ...lookupUrls.filter(keep)];
  const fuzzy = kin.flatMap((x) => x.urls).filter(keep);
  // THE OWN-HOST GUARD: a page this utility names (strong or fuzzy, platform or not, vouching or not,
  // an information page too — round 4: "a utility's page on a portal in question: it may have filed
  // here" holds for a KB row's net-metering guide as it does for the lookup's source page), or the page
  // its lookup was read off or named, ON a portal in question: never skipped.
  const named = [...mine.flatMap((x) => x.urls), ...kin.flatMap((x) => x.urls), ...lookupUrls, ...lookupNamed];
  if (named.some((u) => { const h = portalHostOf(u); return h !== "" && hostsInQuestion.has(h); })) return false;
  // THE LOOKUP NEVER VOUCHES ALONE (round 3, item 4), NOR DOES A LEARN THAT NEVER COMPLETED (the 10-18 re-check):
  // one of this utility's own KB rows or complete recipes must name a portal — and, with everything
  // else it names, a platform.
  if (!records.length || !own.every(positive)) return false;
  return fuzzy.every(positive);
}

/** A TRACKED NUMBER OF THIS PROJECT AS A HARD REASON (#365), or "" — the one answer for the hand-out
 *  (infoPagePriorProgressReasons) and the admission (reserveInfoPagePassUse). A number of the OTHER
 *  side is skipped only when its row positively is that side's, it was not recorded on any portal in
 *  question, and there is positive evidence it was filed elsewhere (see the HARD bullet above). No
 *  readable portal: every number counts. A read error is a reason. */
function trackedNumberHardReason(db: AppDb, projectId: string, side: Side, portalUrls: ReadonlyArray<string>): string {
  try {
    const nem = side === "utility";
    const urls = (Array.isArray(portalUrls) ? portalUrls : []).map((u) => s(u).trim()).filter((u) => portalHostOf(u) !== "");
    const hosts = new Set(urls.map((u) => portalHostOf(u)));
    let elsewhere: boolean | null = null;
    const filedElsewhere = (): boolean => {
      if (elsewhere !== null) return elsewhere;
      elsewhere = false;
      if (!urls.length) return false;
      if (nem) {
        // A permit number on the utility side: permits are never filed on an interconnection platform.
        elsewhere = urls.every((u) => isPositiveInterconnectionPlatform(u));
      } else {
        // A NEM number on the permit side: this utility files only on its own platform.
        const p = db.get<Row>("SELECT state, utility FROM projects WHERE id = ?", [projectId]);
        elsewhere = !!p && utilityFilesOnlyOnInterconnectionPlatform(db, s(p.state), s(p.utility), hosts);
      }
      return elsewhere;
    };
    for (const t of db.query<Row>("SELECT application_number, permit_number, target_type, permit_type, portal_url, tracking_url FROM permit_check_targets WHERE project_id = ?", [projectId])) {
      const n = s(t.application_number).trim() || s(t.permit_number).trim();
      if (!n) continue;
      const rowSide = trackedRowSide(t);
      if (rowSide !== null && rowSide !== side) {
        const rowUrls = [s(t.portal_url), s(t.tracking_url)].filter((u) => u.trim() !== "");
        const recordedHere = rowUrls.some((u) => { const h = portalHostOf(u); return h !== "" && hosts.has(h); });
        // THE PROJECT'S OWN NEM ROW (Helm's review, S3): a URL it kept that is not positively a
        // platform (a city status page, a sibling host, the city's Accela tenant) is its own evidence
        // that the filing was NOT on the utility's platform — it counts.
        const ownUrlNotPlatform = rowSide === "utility" && rowUrls.some((u) => !isPositiveInterconnectionPlatform(u));
        if (!recordedHere && !ownUrlNotPlatform && filedElsewhere()) continue;
      }
      return `a filing of this project is tracked by number (${maskDigits(n).slice(0, 24)})`;
    }
    return "";
  } catch {
    return INFO_PAGE_TRACKED_UNREADABLE;
  }
}
const INFO_PAGE_TRACKED_UNREADABLE = "this project's tracked filings could not be read";
const INFO_PAGE_PROGRESS_UNREADABLE = "this project's progress on this portal could not be read";

interface PriorProgressReasons {
  /** Never lifted by an allowance: a filing, a number, a draft, a stage that reached review, paused
   *  or was interrupted. */
  hard: string[];
  /** This project's earlier LEARNS on this side, after the latest allowance: lifted by a person's
   *  "Allow once more for this project". */
  learn: string[];
}

/**
 * WHY THIS PROJECT HAS ALREADY MADE PROGRESS ON THIS SIDE (critique [1]; round 2: fail closed). The
 * portal session and its server-side interview survive between runs (a persistent per-client
 * profile), so a page a person verified at the START of the interview could be shown again at a
 * later server position where its Next files.
 *
 * HARD (a person can never lift these here — the page is then done by hand for this project):
 *   - a tracked application or permit number of this project (trackedNumberHardReason, #365). A
 *     number of the OTHER side is skipped only on POSITIVE, HOST-LEVEL evidence that it was filed
 *     elsewhere: a NEM number when this utility's own records (KB rows of any confidence, its
 *     complete recipes) name a portal and every one is a utility interconnection platform host (PowerClerk
 *     and kin, a utility's own domain — never a city's permit portal, never a Salesforce site,
 *     whatever its label or path), and its filing lookup names no other (the lookup never vouches
 *     alone); a permit number when every portal in question is such a platform host (permits are
 *     never filed there). A row on the columns' defaults or with contradictory columns, a number
 *     recorded on this very host, a NEM row that kept a URL off the platform, a utility that names
 *     any other portal or none, or no portal given: it counts, as main counts it. Asked again at the
 *     admission on the page the request actually leaves from (reserveInfoPagePassUse);
 *   - a submission on this side in any status but "failed" (staged, awaiting a person, paused,
 *     submitted, approved, issued — and any status not known here);
 *   - a portal run on this side with a confirmation number, or in any status but queued / running
 *     (this stage's own row) / failed (interrupted, paused for a person, awaiting a submit or a
 *     resubmit, submitted — and any status not known here);
 *   - a draft recorded on this side (portal.draft_created);
 *   - a staging or autopilot job of this project interrupted mid-flight (side unknown: both).
 * LEARN (after the latest allowance on this side; lifted by the next one):
 *   - an earlier admitted pass (ACT_PASSED) — so a pass admits AT MOST ONCE per project and side;
 *   - an earlier learn that did not end clean (ACT_LEARN_STARTED with no ACT_LEARN_CLEAN): it may
 *     have entered data, it reached review, it paused, it threw, or it was cut off;
 *   - an earlier learn's own outcome on record: reached review (auto_learned_trusted / _draft),
 *     paused, continued a draft, filled fields without reaching review, a replay self-test, a
 *     person's fix captured mid-learn.
 * A read error is a hard reason: an unknown never reassures.
 */
export function infoPagePriorProgressReasons(db: AppDb, projectId: string, scopeType: Side, portalUrls: ReadonlyArray<string>): PriorProgressReasons {
  return priorProgressReasonsOf(db, projectId, scopeType, portalUrls, "with-allowance");
}

/** The one reading behind infoPagePriorProgressReasons (a person's allowance lifts the LEARN reasons)
 *  and infoPageAutoPassPriorProgress (#279 round 3, D: the automatic pass reads every learn reason,
 *  WITHOUT the allowance — a person allowed one verified page, never automatic passes). */
function priorProgressReasonsOf(db: AppDb, projectId: string, scopeType: Side, portalUrls: ReadonlyArray<string>, allowance: "with-allowance" | "ignore-allowance"): PriorProgressReasons {
  const hard: string[] = [];
  const learn: string[] = [];
  const side: Side = scopeType === "utility" ? "utility" : "ahj";
  const nem = side === "utility";
  try {
    const tracked = trackedNumberHardReason(db, projectId, side, portalUrls);
    if (tracked) hard.push(tracked);
    for (const x of db.query<Row>("SELECT permit_type, status, application_number, permit_number, confirmation_number FROM submissions WHERE project_id = ?", [projectId])) {
      if ((s(x.permit_type) === "nem") !== nem) continue;
      const numbered = !!(s(x.application_number).trim() || s(x.permit_number).trim() || s(x.confirmation_number).trim());
      if (s(x.status) !== "failed" || numbered) { hard.push(`a submission on this side is ${s(x.status) || "of unknown status"}${numbered ? " with a number" : ""}`); break; }
    }
    for (const x of db.query<Row>("SELECT permit_type, status, confirmation_number FROM portal_runs WHERE project_id = ?", [projectId])) {
      if ((s(x.permit_type) === "nem") !== nem) continue;
      const numbered = s(x.confirmation_number).trim() !== "";
      if (numbered || !["queued", "running", "failed"].includes(s(x.status))) { hard.push(`a portal run on this side ${numbered ? "recorded a confirmation number" : `is ${s(x.status) || "of unknown status"}`}`); break; }
    }
    for (const d of db.query<Row>("SELECT details FROM audit_logs WHERE project_id = ? AND action = 'portal.draft_created'", [projectId])) {
      if (rowOnSide(parse<Row>(d.details, {}), side)) { hard.push("a draft of this project is on record on this side"); break; }
    }
    const interrupted = db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM job_queue WHERE project_id = ? AND job_type IN ('prepare_submission', 'autopilot') AND status = 'failed' AND error LIKE 'portal run was interrupted%'",
      [projectId]);
    if (Number(interrupted?.n ?? 0) > 0) hard.push("a staging run of this project was interrupted mid-flight");
    // LEARN history, in write order (rowid), after the latest allowance on this side.
    const rows = db.query<{ rid: number; action: string; details: string; created_at: string }>(
      `SELECT rowid AS rid, action, details, created_at FROM audit_logs WHERE project_id = ? AND action IN
        (?, ?, ?, ?, 'portal.auto_learned_trusted', 'portal.auto_learned_draft', 'portal.auto_learn_paused', 'portal.draft_continued',
         'portal.auto_learn_failed', 'portal.replay_selftest_passed', 'portal.replay_selftest_failed', 'portal.recipe_human_patch_started')
       ORDER BY rowid`,
      [projectId, ACT_LEARN_STARTED, ACT_LEARN_CLEAN, ACT_PASSED, ACT_ALLOWED_AGAIN]);
    const parsed = rows.map((r) => ({ rid: Number(r.rid), action: s(r.action), d: parse<Row>(r.details, {}), at: s(r.created_at).slice(0, 10) }));
    const allowedAt = allowance === "ignore-allowance" ? 0 : Math.max(0, ...parsed.filter((r) => r.action === ACT_ALLOWED_AGAIN && sideOf(r.d.scope) === side).map((r) => r.rid));
    const clean = new Set(parsed.filter((r) => r.action === ACT_LEARN_CLEAN).map((r) => s(r.d.startId)).filter(Boolean));
    for (const r of parsed) {
      if (r.rid <= allowedAt || r.action === ACT_ALLOWED_AGAIN || r.action === ACT_LEARN_CLEAN || !rowOnSide(r.d, side)) continue;
      if (r.action === ACT_PASSED) learn.push(`an earlier run of this project passed a verified information page (${r.at})`);
      else if (r.action === ACT_LEARN_STARTED) { if (!clean.has(s(r.d.startId))) learn.push(`an earlier learn of this project did not end held, untouched, at an information page — it may have entered data (${r.at})`); }
      else if (r.action === "portal.auto_learn_failed") { if (s(r.d.reason)) learn.push(`an earlier learn of this project ${s(r.d.reason) === "no_review" ? "filled fields" : "reached a review-like screen"} (${r.at})`); }
      else learn.push(`an earlier learn of this project: ${r.action.replace(/^portal\./, "").replace(/_/g, " ")} (${r.at})`);
    }
  } catch {
    hard.push(INFO_PAGE_PROGRESS_UNREADABLE);
  }
  return { hard: Array.from(new Set(hard)), learn: Array.from(new Set(learn)) };
}

/**
 * HAS THIS PROJECT ALREADY MADE PROGRESS ON THIS PORTAL? true refuses the pass (the learner's
 * INFO_PAGE_PRIOR_PROGRESS_REFUSAL). Every reason of infoPagePriorProgressReasons counts; an
 * unparseable portal URL is true; a read error THROWS (the caller hands its stand-in): an unknown
 * never reassures, and never reads as this project's history.
 */
export function infoPagePriorProgress(db: AppDb, projectId: string, portalUrl: string, scopeType: Side): boolean {
  try { const o = new URL(portalUrl).origin; if (!o || o === "null") return true; } catch { return true; }
  const r = infoPagePriorProgressReasons(db, projectId, scopeType, [portalUrl]);
  // A READ ERROR IS NOT A READING (Helm's review, optional): it throws, so the caller hands its
  // fail-closed stand-in (passUnavailable: no pass AND no card), never a history reading that would
  // record a history-stamped card. The card itself still shows the reason (listInfoPageProjectState).
  const unreadable = r.hard.find((h) => h === INFO_PAGE_TRACKED_UNREADABLE || h === INFO_PAGE_PROGRESS_UNREADABLE);
  if (unreadable) throw new Error(unreadable);
  return r.hard.length > 0 || r.learn.length > 0;
}

/** How far back another project's run on the same portal host counts as sharing the session (B). */
export const INFO_PAGE_SHARED_SESSION_MS = 24 * 60 * 60 * 1000;

/**
 * #279 ROUND 3 — PRIOR PROGRESS FOR THE AUTOMATIC PASS ONLY (conditions 5): every reason the run may
 * not be before its first entry, read by the backend. Empty = none. Never lifted by anything a
 * person did for a VERIFIED page. Two halves:
 *   D. THIS PROJECT: every reason of the prior-progress reading (a filing, a number, a draft, a stage
 *      that reached review, paused or was interrupted, an earlier learn that did not end clean, an
 *      earlier pass) — WITHOUT a person's "Allow once more for this project" (that allowance covers
 *      one verified page, never automatic passes over that history).
 *   B. THE SHARED SESSION: the portal session (cookies, the server-side interview) is kept per client
 *      and portal host (repository portalProfileDir / autoLearn learnProfileName), so ANOTHER project
 *      of the same client that, within the last 24 hours, ran a learn, replay or staging on the same
 *      portal host that got past the entry and did not end in a recorded filing may have left an
 *      interview the portal resumes here. Read from the backend's run records: a learn start with no
 *      clean end (a learn ends clean only when it was held, untouched, at an information page), and
 *      a portal run (staging / replay / reopen) with no confirmation number and not submitted. A run
 *      whose host cannot be read counts (fail closed). Projects with no client share one profile and
 *      count as one client.
 * A read error is a reason (unread = refused). Reads only.
 */
export function infoPageAutoPassPriorProgress(db: AppDb, projectId: string, portalUrl: string, scopeType: Side, nowMs: number = Date.now()): string[] {
  const out: string[] = [];
  let host = "";
  try { host = new URL(portalUrl).hostname.toLowerCase().replace(/^www\./, ""); } catch { host = ""; }
  if (!host) return ["the portal's address could not be read, so its shared session could not be checked"];
  // D — this project, the allowance ignored.
  const own = priorProgressReasonsOf(db, projectId, scopeType, [portalUrl], "ignore-allowance");
  for (const x of [...own.hard, ...own.learn]) out.push(`this project already made progress on this portal: ${x}`);
  // B — this project's other track on the same host (siblings no longer count, 2026-11-24).
  try {
    const me = db.get<{ client_id: string | null }>("SELECT client_id FROM projects WHERE id = ?", [projectId]);
    if (!me) return [...out, "this project could not be read, so the portal session it shares could not be checked"];
    const since = new Date(nowMs - INFO_PAGE_SHARED_SESSION_MS).toISOString();
    const hostOfUrl = (u: unknown): string => { try { return new URL(s(u)).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };
    const sameHost = (u: unknown): boolean => { const h = hostOfUrl(u); return !h || h === host; };
    // This project's OTHER track on the same host (round-3 review note): a utility that takes its
    // application inside the city's portal (the rule-5 carve-out) uses the same login there, so a
    // learn of the other track that did not end clean counts as it would for a sibling.
    {
      const otherSide: Side = scopeType === "utility" ? "ahj" : "utility";
      const rows = db.query<{ action: string; details: string }>(
        "SELECT action, details FROM audit_logs WHERE project_id = ? AND action IN (?, ?) AND created_at >= ? ORDER BY rowid",
        [projectId, ACT_LEARN_STARTED, ACT_LEARN_CLEAN, since]).map((r) => ({ action: s(r.action), d: parse<Row>(r.details, {}) }));
      const clean = new Set(rows.filter((r) => r.action === ACT_LEARN_CLEAN).map((r) => s(r.d.startId)).filter(Boolean));
      const unclean = rows.filter((r) => r.action === ACT_LEARN_STARTED && sideOf(r.d.scope) === otherSide && !clean.has(s(r.d.startId)) && sameHost(r.d.portalUrl)).length;
      if (unclean) out.push(`this project's ${otherSide === "utility" ? "utility" : "permit"} track ran a learn on ${host} in the last 24 hours that did not end held, untouched, at an information page — the portal login it used is the same one`);
    }
    // (Sibling projects of the same client no longer count: owner ruling 2026-11-24, "Easier the better".)
  } catch {
    out.push("the other projects of this client could not be read, so the portal session it shares could not be checked");
  }
  return Array.from(new Set(out));
}

/**
 * #344 round 3/4 — THIS JOB'S OWN VALUES (key → value), for the PROOF OF PROGRESS after an information
 * page's pass: the keys whose value for this project is non-empty and differs from what a BLANK project
 * of the same company, portal and track resolves to (per-job fields emptied; the id, client, state,
 * AHJ, utility and account kept) — so a policy default ("0" stories, behind-the-meter), a company
 * constant (licence, phone) or a per-job answer column never counts, and secrets never do (shared
 * infoPageJobValues). Nothing the company or the defaults supply counts: a value the blank project
 * resolves under ANY key, any field of the client record (its id included), the org's id, an id-shaped
 * value or a key naming the company. `resolve` is the caller's own field resolver (the learn's, or the
 * staging replay's), so both read the job's values exactly as they bind them. Unreadable = none (every
 * admitted pass then ends as an incident). ONE helper for the learn (autoLearn) and the replay
 * (repository prepareSubmission, #279). Reads only.
 */
export function infoPageProofValuesFor(db: AppDb, projectId: string, project: ProjectRecord, resolve: (p: ProjectRecord) => Record<string, string>): Record<string, string> {
  try {
    const values = resolve(project);
    const blank: ProjectRecord = {
      ...project, homeownerName: "", projectAddress: "", city: "", zip: "",
      systemSizeDcKw: null, systemSizeAcKw: null, totalExportKw: null, parserSnapshot: {}, existingSystem: undefined,
    };
    const company: unknown[] = [project.clientId];
    const collect = (v: unknown, depth: number): void => {
      if (v === null || v === undefined) return;
      if (typeof v === "string") {
        company.push(v);
        if (depth < 3 && /^\s*[[{]/.test(v)) { try { collect(JSON.parse(v), depth + 1); } catch { /* plain text */ } }
      } else if (typeof v === "number") company.push(String(v));
      else if (typeof v === "object" && depth < 3) for (const x of Object.values(v as Record<string, unknown>)) collect(x, depth + 1);
    };
    if (project.clientId) collect(db.get<Record<string, unknown>>("SELECT * FROM clients WHERE id = ?", [project.clientId]) ?? {}, 0);
    collect(db.get<Record<string, unknown>>("SELECT org_id FROM projects WHERE id = ?", [projectId]) ?? {}, 0);
    return infoPageJobValues(values, resolve(blank), isPlannerSecretKey, company);
  } catch { return {}; }
}

/** What the project's card shows per side (round 2): the verified pages this project passed or was
 *  held at since the latest allowance, why later runs stop there, and whether a person may allow
 *  the pass once more (only when nothing HARD stands in the way). Reads only. */
export function listInfoPageProjectState(db: AppDb, projectId: string): InfoPageProjectSideState[] {
  const out: InfoPageProjectSideState[] = [];
  const rows = db.query<{ rid: number; action: string; details: string; created_at: string }>(
    "SELECT rowid AS rid, action, details, created_at FROM audit_logs WHERE project_id = ? AND action IN (?, ?, ?) ORDER BY rowid",
    [projectId, ACT_PASSED, ACT_HELD_VERIFIED, ACT_ALLOWED_AGAIN]);
  for (const side of ["ahj", "utility"] as const) {
    const parsed = rows.map((r) => ({ rid: Number(r.rid), action: s(r.action), d: parse<Row>(r.details, {}), at: s(r.created_at) }));
    const allowed = parsed.filter((r) => r.action === ACT_ALLOWED_AGAIN && sideOf(r.d.scope) === side);
    const last = allowed.length ? allowed[allowed.length - 1] : null;
    const since = parsed.filter((r) => r.rid > (last?.rid ?? 0) && r.action !== ACT_ALLOWED_AGAIN && rowOnSide(r.d, side));
    if (!since.length) continue;
    // THE PORTAL(S) IN QUESTION: every verified page this side passed or was held at, and every
    // learn's own portal URL on this side — a number counts unless it is ruled off ALL of them, so
    // the card is never more permissive than the learner's own check (which reads its portal URL).
    // None known: every number counts.
    const portals = [
      ...since.map((r) => s(r.d.where)),
      ...db.query<{ details: string }>("SELECT details FROM audit_logs WHERE project_id = ? AND action = ?", [projectId, ACT_LEARN_STARTED])
        .map((r) => parse<Row>(r.details, {})).filter((d) => rowOnSide(d, side)).map((d) => s(d.portalUrl)),
    ];
    const reasons = infoPagePriorProgressReasons(db, projectId, side, portals);
    out.push({
      scope: side,
      passed: since.filter((r) => r.action === ACT_PASSED).map((r) => ({ passId: s(r.d.passId), where: s(r.d.where), at: r.at })).slice(-5),
      held: since.filter((r) => r.action === ACT_HELD_VERIFIED).map((r) => ({ passId: s(r.d.passId), where: s(r.d.where), at: r.at })).slice(-5),
      hard: reasons.hard,
      learn: reasons.learn,
      canAllow: reasons.hard.length === 0 && reasons.learn.length > 0,
      lastAllowedBy: last ? s(last.d.by) : "",
      lastAllowedAt: last ? last.at : "",
    });
  }
  return out;
}

/**
 * "ALLOW ONCE MORE FOR THIS PROJECT" (round 2): a NAMED PERSON who checked this project's application
 * on the portal lifts its LEARN history on one side — the next run may pass a verified page once
 * more; after that it stops there again. THE ONLY WRITER of ACT_ALLOWED_AGAIN (the source scan pins
 * it). Refused (409) unless a verified page was passed or held on this side since the last allowance
 * and nothing HARD stands in the way (a filing, a number, a draft, a paused / interrupted / staged run).
 */
export function allowInfoPagePassOnceMore(db: AppDb, projectId: string, scope: string, input: { by: string; userId: string }): void {
  const side = sideOf(scope);
  if (!side) throw new HttpError(400, "scope must be \"ahj\" or \"utility\".");
  db.transaction(() => {
    const state = listInfoPageProjectState(db, projectId).find((x) => x.scope === side);
    if (!state) throw new HttpError(409, "No verified information page was passed or held for this project on this side since it was last allowed.");
    if (state.hard.length) throw new HttpError(409, `This project cannot be allowed again here: ${state.hard.join("; ")}. Do that page by hand.`, { refusals: state.hard });
    if (!state.learn.length) throw new HttpError(409, "Nothing stands in the way: the next run may already pass the page.");
    addAuditLog(db, projectId, "human", input.by, ACT_ALLOWED_AGAIN, { scope: side, by: input.by, byUserId: input.userId, lifted: state.learn.slice(0, 8) });
  });
}

// ---------------------------------------------------------------------------------------------
// Candidates (project-scoped evidence)
// ---------------------------------------------------------------------------------------------

/** A capture the bot handed back, checked before anything is written (the bot is trusted, its
 *  page is not: everything is re-validated for shape). null = unusable. */
function validCapture(c: InfoPageCandidateCapture | null | undefined): (InfoPageCandidateCapture & { digest: InfoPageDigest }) | null {
  if (!c || typeof c !== "object") return null;
  const d = c.digest as InfoPageDigest | undefined;
  if (!d || typeof d !== "object" || !HEX64.test(s(c.identitySha256)) || d.identitySha256 !== c.identitySha256) return null;
  if (typeof c.identityVersion !== "number" || !Number.isFinite(c.identityVersion)) return null;
  if (!s(c.origin) || !s(c.path) || !Array.isArray(c.prefix)) return null;
  return c as InfoPageCandidateCapture & { digest: InfoPageDigest };
}

/**
 * RECORD A HELD, UNVERIFIED INFORMATION PAGE for this project (autoLearn finalize; one transaction).
 * An open or dismissed row for the same identity is bumped (last seen, count, learn run; an OPEN row
 * also takes the new screenshot) — a dismissed page never re-nags. Otherwise a new open row (a first
 * sighting, or a page whose pass was withdrawn). A verified row is never touched.
 */
export function recordInfoPageCandidate(db: AppDb, projectId: string, learnRunId: string, capture: InfoPageCandidateCapture | null | undefined): { id: string; status: "open" | "dismissed"; inserted: boolean; decidedBy: string; decidedAt: string } | null {
  const c = validCapture(capture);
  if (!c) return null;
  const shot = c.screenshotBase64 ? Buffer.from(String(c.screenshotBase64), "base64") : null;
  const at = nowIso();
  return db.transaction(() => {
    const existing = db.get<Row>(
      "SELECT id, status, decided_by, decided_at, evidence_json FROM portal_info_page_candidates WHERE project_id = ? AND identity_sha256 = ? AND status <> 'verified'",
      [projectId, c.identitySha256]);
    if (existing) {
      const open = s(existing.status) === "open";
      if (open && shot && shot.length) {
        db.run("UPDATE portal_info_page_candidates SET last_seen_at = ?, seen_count = seen_count + 1, learn_run_id = ?, screenshot_png = ?, observed_json = CASE WHEN ? <> 'null' THEN ? ELSE observed_json END WHERE id = ?",
          [at, learnRunId, shot, JSON.stringify(c.observed ?? null), JSON.stringify(c.observed ?? null), s(existing.id)]);
      } else {
        db.run("UPDATE portal_info_page_candidates SET last_seen_at = ?, seen_count = seen_count + 1, learn_run_id = ? WHERE id = ?", [at, learnRunId, s(existing.id)]);
      }
      if (open && c.capturedWithHistory === true) {
        const ev = parse<Record<string, unknown>>(existing.evidence_json, {});
        if (ev.capturedWithHistory !== true) db.run("UPDATE portal_info_page_candidates SET evidence_json = ? WHERE id = ?", [JSON.stringify({ ...ev, capturedWithHistory: true }), s(existing.id)]);
      }
      return { id: s(existing.id), status: open ? "open" as const : "dismissed" as const, inserted: false, decidedBy: s(existing.decided_by), decidedAt: s(existing.decided_at) };
    }
    const cid = newId();
    db.run(
      `INSERT INTO portal_info_page_candidates
        (id, project_id, learn_run_id, first_seen_at, last_seen_at, seen_count, origin, path, identity_version, identity_sha256,
         digest_json, prefix_json, evidence_json, observed_json, screenshot_png, status)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')`,
      [cid, projectId, learnRunId, at, at, s(c.origin), s(c.path), c.identityVersion, c.identitySha256,
        JSON.stringify(c.digest), JSON.stringify(c.prefix), JSON.stringify(c.capturedWithHistory === true ? { ...((c.evidence ?? {}) as Record<string, unknown>), capturedWithHistory: true } : (c.evidence ?? {})), JSON.stringify(c.observed ?? null), shot && shot.length ? shot : null],
    );
    return { id: cid, status: "open" as const, inserted: true, decidedBy: "", decidedAt: "" };
  });
}

/** #366: the warning a card captured on a project with history carries. */
export const INFO_PAGE_HISTORY_CAPTURE_WARNING = "Captured on a project that already made progress on this portal: make sure this is the page EVERY project sees at this step — not this project's own resumed or in-progress application.";

/** The project's own values, read from its row (street, homeowner, parcel, system size). */
function projectValues(db: AppDb, projectId: string): string[] {
  const p = db.get<Row>("SELECT homeowner_name, project_address, system_size_dc_kw, parser_json FROM projects WHERE id = ?", [projectId]);
  if (!p) return [];
  const parser = parse<Row>(p.parser_json, {});
  const kw = Number(p.system_size_dc_kw);
  return [s(p.project_address).split(",")[0].trim(), s(p.homeowner_name).trim(), s(parser.apn).trim(), Number.isFinite(kw) && kw > 0 ? `${kw} kW` : ""]
    .filter((v) => v.length >= 4);
}

const prefixShapeRefusals = (prefix: InfoPagePrefixStep[]): string[] => {
  const out: string[] = [];
  prefix.forEach((st, i) => {
    const [action, note, place] = [s(st?.[0]), s(st?.[1]), s(st?.[2])];
    const ok = action === "goto" || action === "waitFor" || (action === "click" && /^(application entry|permit type):/.test(note))
      || (action === "click" && /^advance:/.test(note) && place === "admitted");
    if (!ok) out.push(`step ${i + 1} before the page (${action} "${note.slice(0, 40)}") is not an entry click`);
  });
  return out;
};

/** Every reason "OK to advance" is refused for this candidate ROW (verify and the card both ask). */
function candidateRefusals(db: AppDb, r: Row, usesOf: UsesOf = usesOnce(db)): string[] {
  const out: string[] = [];
  const digest = parse<InfoPageDigest | null>(r.digest_json, null);
  const observed = parse<InfoPageObservedRequest | null>(r.observed_json, null);
  const evidence = parse<InfoPageEvidence | null>(r.evidence_json, null);
  const prefix = parse<InfoPagePrefixStep[]>(r.prefix_json, []);
  if (s(r.status) !== "open") out.push(`the candidate is ${s(r.status)}, not open`);
  if (!r.screenshot_png) out.push("there is no screenshot of the page — re-run the learn so a person can see what they verify");
  if (Number(r.identity_version) !== INFO_PAGE_IDENTITY_VERSION) out.push(`the page was read with identity version ${s(r.identity_version)}, not ${INFO_PAGE_IDENTITY_VERSION} — re-run the learn`);
  if (!digest || digest.identitySha256 !== s(r.identity_sha256)) out.push("the page's identity is unreadable");
  else {
    out.push(...infoPageShapeRefusals(digest.shape));
    if (!observed) out.push("the backstop did not observe the page's forward request — nothing was held to verify");
    else {
      if (observed.body === null) out.push("the held request's body could not be read");
      if (observed.hasFilenamePart) out.push("the held request carried a file");
      const req = infoPageRequestRefusals(digest.expected, observed);
      for (const x of req) out.push(`the held request is not what the page's control sends: ${x}`);
    }
    if (isFilingOrPaymentRequest("POST", digest.expected.where) || isPayRequestUrl(digest.expected.where)) out.push("the request goes to a filing or payment URL");
  }
  out.push(...prefixShapeRefusals(prefix));
  out.push(...infoPageProjectValueRefusals(s(evidence?.text), projectValues(db, s(r.project_id))));
  // A pass for this exact page refuses a second one — unless its verification EXPIRED (round 4): then
  // this verify is the re-verification, and it replaces the expired row (verifyInfoPageCandidate).
  const existing = db.get<Row>("SELECT * FROM portal_info_page_passes WHERE identity_sha256 = ?", [s(r.identity_sha256)]);
  if (existing && !passExpiry(db, existing, Date.now(), usesOf).length) out.push("a pass for this exact page already exists (withdraw it first to verify again)");
  return Array.from(new Set(out));
}

const candidateRowToRecord = (db: AppDb, r: Row, usesOf: UsesOf = usesOnce(db)): InfoPageCandidateRecord => {
  const digest = parse<InfoPageDigest | null>(r.digest_json, null);
  const evidence = parse<InfoPageEvidence>(r.evidence_json, { title: "", headings: [], forms: [], frames: [], controlLabels: [], text: "" });
  return {
    id: s(r.id),
    projectId: s(r.project_id),
    learnRunId: s(r.learn_run_id),
    firstSeenAt: s(r.first_seen_at),
    lastSeenAt: s(r.last_seen_at),
    seenCount: Number(r.seen_count) || 1,
    origin: s(r.origin),
    path: s(r.path),
    queryKeys: digest ? digest.queryKeys : [],
    identityVersion: Number(r.identity_version),
    identitySha256: s(r.identity_sha256),
    controlLabel: digest ? digest.control.label : "",
    controlName: digest ? digest.control.name : "",
    request: digest ? { method: digest.expected.method, where: digest.expected.where, media: digest.expected.media, fieldNames: digest.expected.body.map(([n]) => n) } : { method: "", where: "", media: "", fieldNames: [] },
    steps: parse<InfoPagePrefixStep[]>(r.prefix_json, []).map(([action, note, place]) => (s(action) === "goto" ? `go to ${s(place) || "the entry page"}` : s(note) || s(action))),
    evidence,
    hasScreenshot: !!r.screenshot_png,
    status: (s(r.status) as InfoPageCandidateRecord["status"]) || "open",
    decidedBy: s(r.decided_by),
    decidedAt: s(r.decided_at),
    passId: s(r.pass_id),
    passLive: s(r.status) === "verified" && !!s(r.pass_id) && ((): boolean => {
      const p = db.get<Row>("SELECT * FROM portal_info_page_passes WHERE id = ?", [s(r.pass_id)]);
      return !!p && passExpiry(db, p, Date.now(), usesOf).length === 0;
    })(),
    refusals: s(r.status) === "open" ? candidateRefusals(db, r, usesOf) : [],
    warnings: [
      ...infoPageVerifyWarnings(digest ? digest.shape : null, evidence.text),
      ...((evidence as { capturedWithHistory?: unknown }).capturedWithHistory === true ? [INFO_PAGE_HISTORY_CAPTURE_WARNING] : []),
    ],
    // ROUND 4: this exact page's verification EXPIRED (30 days / 10 projects): the run was held as on
    // main, and a person re-verifies on this card.
    expiredPass: s(r.status) === "open" ? expiredInfoPagePassFor(db, s(r.identity_sha256), Date.now(), usesOf) : null,
    ledFromVerified: s(r.status) === "open" ? ledFromVerifiedOf(db, s(r.project_id), s(r.id)) : [],
  };
};

/** #279 — the waiting passes whose next-information page this candidate is, with what the run saw on
 *  it (its text as audited on THIS project, and its acknowledgement wording called out). Reads only. */
function ledFromVerifiedOf(db: AppDb, projectId: string, candidateId: string): NonNullable<InfoPageCandidateRecord["ledFromVerified"]> {
  return passesWaitingOn(db, candidateId).map((passId) => {
    const p = db.get<Row>("SELECT origin, path, control_label FROM portal_info_page_passes WHERE id = ?", [passId]);
    const ev = db.query<{ details: string; created_at: string }>("SELECT details, created_at FROM audit_logs WHERE project_id = ? AND action = ? ORDER BY rowid DESC LIMIT 20", [projectId, ACT_NEXT_INFO])
      .find((x) => s(parse<Row>(x.details, {}).passId) === passId);
    const d = ev ? parse<Row>(ev.details, {}) : {};
    const afterText = s(d.afterText);
    return {
      passId,
      where: p ? `${s(p.origin)}${s(p.path)}` : s(d.where),
      controlLabel: p ? s(p.control_label) : "",
      afterText,
      acknowledgement: infoPageAfterClickAckWording(afterText),
      at: ev ? s(ev.created_at) : "",
    };
  });
}

/** The project's candidates for the card (never screenshot bytes). Reads only. */
export function listInfoPageCandidates(db: AppDb, projectId: string): InfoPageCandidateRecord[] {
  const rows = db.query<Row>(
    "SELECT * FROM portal_info_page_candidates WHERE project_id = ? ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'dismissed' THEN 1 ELSE 2 END, last_seen_at DESC LIMIT 50",
    [projectId]);
  const usesOf = usesOnce(db);
  return rows.map((r) => candidateRowToRecord(db, r, usesOf));
}

/** The masked screenshot of THIS project's candidate, or null. */
export function infoPageCandidateScreenshot(db: AppDb, projectId: string, candidateId: string): Buffer | null {
  const r = db.get<{ screenshot_png: Buffer | null }>("SELECT screenshot_png FROM portal_info_page_candidates WHERE id = ? AND project_id = ?", [candidateId, projectId]);
  return r && r.screenshot_png && r.screenshot_png.length ? Buffer.from(r.screenshot_png) : null;
}

// ---------------------------------------------------------------------------------------------
// The record: ONE create (a person's verify), ONE delete (every withdrawal), no update
// ---------------------------------------------------------------------------------------------

/**
 * A NAMED PERSON VERIFIES the candidate: "This is an information page — OK to advance". One
 * transaction. THE ONLY WRITER THAT CREATES A PASS: the row is built ONLY from the candidate ROW
 * (verifiedInfoPageFromCandidate); the body names only which card the person looked at (its
 * identity), never what to write. The candidate is stamped verified with this pass's id, by the
 * same person at the same time — the record liveInfoPagePasses requires before a run may use it.
 */
export function verifyInfoPageCandidate(
  db: AppDb, projectId: string, candidateId: string,
  input: { identitySha256: string; verifiedBy: string; userId: string },
): { passId: string } {
  return db.transaction(() => {
    const r = db.get<Row>("SELECT * FROM portal_info_page_candidates WHERE id = ? AND project_id = ?", [candidateId, projectId]);
    if (!r) throw new HttpError(404, "Information page candidate not found.");
    const refusals: string[] = [];
    if (!HEX64.test(s(input.identitySha256)) || s(input.identitySha256) !== s(r.identity_sha256)) refusals.push("the card you verified is not the page on record (it changed): reload and look again");
    refusals.push(...candidateRefusals(db, r));
    if (refusals.length) throw new HttpError(409, `This page cannot be verified: ${refusals.join("; ")}`, { refusals });
    const digest = parse<InfoPageDigest>(r.digest_json, null as unknown as InfoPageDigest);
    const prefix = parse<InfoPagePrefixStep[]>(r.prefix_json, []);
    const pass = verifiedInfoPageFromCandidate({ identityVersion: Number(r.identity_version), identitySha256: s(r.identity_sha256), digest, prefix });
    // ROUND 4 — RE-VERIFICATION: a pass for this exact page whose verification EXPIRED (candidateRefusals
    // refused a live one) is withdrawn first, through the one delete, and the new verification replaces it.
    const expired = db.get<Row>("SELECT * FROM portal_info_page_passes WHERE identity_sha256 = ?", [s(r.identity_sha256)]);
    if (expired) {
      removeInfoPagePass(db, expired, { projectId, actorType: "human", actor: input.verifiedBy, action: "portal.info_page_pass_withdrawn",
        details: { reason: "verification expired — re-verified by a person", expired: passExpiry(db, expired).slice(0, 2), byUserId: input.userId } });
    }
    const passId = newId();
    const at = nowIso();
    const summary = { forms: digest.summary.forms, fillable: digest.summary.fillable, frames: digest.summary.frames, hiddenNames: digest.summary.hiddenNames, headings: digest.summary.headings };
    db.run(
      `INSERT INTO portal_info_page_passes
        (id, origin, path, query_keys_json, identity_version, identity_sha256, page_sha256, title_sha256, structure_sha256, text_sha256,
         control_sha256, request_sha256, control_label, control_name, control_tag, control_type, request_method, request_where,
         request_action_sha256, request_media, request_body_json, prefix_json, summary_json, verified_at, verified_by, verified_by_user_id, source_candidate_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [passId, pass.origin, pass.path, JSON.stringify(pass.queryKeys), pass.identityVersion, pass.identitySha256,
        pass.components.pageSha, pass.components.titleSha, pass.components.structureSha, pass.components.textSha, pass.components.controlSha, pass.components.requestSha,
        pass.controlLabel, pass.controlName, pass.controlTag, pass.controlType, pass.request.method, pass.request.where, pass.request.actionSha256, pass.request.media,
        JSON.stringify(pass.request.body), JSON.stringify(pass.prefix), JSON.stringify(summary), at, input.verifiedBy, input.userId, candidateId],
    );
    db.run("UPDATE portal_info_page_candidates SET status = 'verified', decided_by = ?, decided_by_user_id = ?, decided_at = ?, pass_id = ? WHERE id = ?",
      [input.verifiedBy, input.userId, at, passId, candidateId]);
    addAuditLog(db, projectId, "human", input.verifiedBy, "portal.info_page_verified", {
      passId, candidateId, origin: pass.origin, path: pass.path, controlLabel: pass.controlLabel, controlName: pass.controlName,
      request: { method: pass.request.method, where: pass.request.where, media: pass.request.media, fieldNames: pass.request.body.map(([n]) => n) },
      prefix: pass.prefix.map(([a, n]) => `${a}${n ? ` ${n}` : ""}`),
      identitySha256Prefix: pass.identitySha256.slice(0, 12),
    });
    // #279: this page was the one a verified page led to — those waits end here, released by this person.
    for (const waitingId of passesWaitingOn(db, candidateId)) {
      addAuditLog(db, projectId, "human", input.verifiedBy, ACT_NEXT_INFO_RULED, { passId: waitingId, candidateId, ruling: "released", nextPassId: passId, byUserId: input.userId });
    }
    return { passId };
  });
}

/** What the audit keeps of a withdrawn pass (the row is gone): places, names and dates — never a
 *  hash of a value or the verifier (the withdrawal row may carry no project).
 *  RULE 6 (Helm's review of #349): WHICH candidate the pass came from and WHEN a person verified it
 *  belong to the org of the project it was verified on. They ride only on an audit row written on a
 *  project of THAT org; a row on another org's project, on no project, or where either org cannot be
 *  read carries neither (the pass id still links it to the verification's own audit row). */
const passHistory = (db: AppDb, r: Row, auditProjectId: string | null): Record<string, unknown> => {
  let sameOrg = false;
  try {
    const src = db.get<{ project_id: string }>("SELECT project_id FROM portal_info_page_candidates WHERE id = ?", [s(r.source_candidate_id)]);
    const srcOrg = src && s(src.project_id) ? projectOrgOf(db, s(src.project_id)) : null;
    const auditOrg = auditProjectId ? projectOrgOf(db, auditProjectId) : null;
    sameOrg = srcOrg !== null && auditOrg !== null && srcOrg === auditOrg;
  } catch { sameOrg = false; }
  return {
    origin: s(r.origin), path: s(r.path), controlLabel: s(r.control_label), controlName: s(r.control_name),
    request: { method: s(r.request_method), where: s(r.request_where), media: s(r.request_media), fieldNames: parse<Array<[string, string]>>(r.request_body_json, []).map(([n]) => n) },
    identitySha256Prefix: s(r.identity_sha256).slice(0, 12),
    ...(sameOrg ? { verifiedAt: s(r.verified_at), sourceCandidateId: s(r.source_candidate_id) } : {}),
  };
};

/** THE ONE DELETE of a pass (every withdrawal goes through here), with its audit row. A run already
 *  in flight keeps the entries it started with (they are frozen per run). */
function removeInfoPagePass(db: AppDb, r: Row, audit: { projectId: string | null; actorType: "human" | "system" | "portal_bot"; actor: string; action: string; details: Record<string, unknown> }): void {
  // The history is read BEFORE the delete (it looks up the source candidate's project).
  const history = passHistory(db, r, audit.projectId);
  db.run("DELETE FROM portal_info_page_passes WHERE id = ?", [s(r.id)]);
  addAuditLog(db, audit.projectId, audit.actorType, audit.actor, audit.action, { passId: s(r.id), ...audit.details, pass: history });
}

/** HELM'S REVIEW OF #349 — A NAMED PERSON, NOT AN AGENT: the extra test an information-page decision's
 *  name must pass on top of feeConfirm.isConfirmingPerson (server.ts infoPagePerson asks both). At
 *  least three letters, and never an agent's or the product's own name ("Claude", "auto-learn",
 *  "bot", "system", "operator", "assistant", …): one verification relaxes rule 1's lockdown for every
 *  tenant, so a name a script or an agent would type is refused (fail closed: a real person whose
 *  whole name is one of these types their full name). */
const AGENT_NAME = /^(?:claude(?:[\s_-]*(?:code|ai|agent|bot|opus|sonnet|haiku))?|anthropic|auto[\s_-]*(?:learn(?:er|ing)?|pilot|mation|matic)?|autopilot|portal[\s_-]*bot|bot|robot|system|operator|assistant|agent|ai|llm|gpt|chat[\s_-]*gpt|copilot|helm|worker(?:[\s_-]*[\p{L}\p{N}]+)?|network[\s_-]*backstop|backstop|script|admin|dashboard)$/iu;
export function isInfoPageDeciderName(name: string): boolean {
  const n = String(name ?? "").replace(/\s+/g, " ").trim();
  if ((n.match(/\p{L}/gu) ?? []).length < 3) return false;
  const bare = n.replace(/[^\p{L}\p{N}\s_-]/gu, " ").replace(/\s+/g, " ").trim();
  return !AGENT_NAME.test(bare);
}

/** "Not an information page": the card leaves the open list and a re-capture never re-nags. */
export function dismissInfoPageCandidate(db: AppDb, projectId: string, candidateId: string, input: { dismissedBy: string; userId: string }): void {
  let declined: string[] = [];
  db.transaction(() => {
    const r = db.get<Row>("SELECT id, status, origin, path FROM portal_info_page_candidates WHERE id = ? AND project_id = ?", [candidateId, projectId]);
    if (!r) throw new HttpError(404, "Information page candidate not found.");
    if (s(r.status) !== "open") throw new HttpError(409, `This candidate is already ${s(r.status)}.`);
    db.run("UPDATE portal_info_page_candidates SET status = 'dismissed', decided_by = ?, decided_by_user_id = ?, decided_at = ? WHERE id = ?",
      [input.dismissedBy, input.userId, nowIso(), candidateId]);
    addAuditLog(db, projectId, "human", input.dismissedBy, "portal.info_page_candidate_dismissed", { candidateId, origin: s(r.origin), path: s(r.path) });
    declined = passesWaitingOn(db, candidateId);
    for (const passId of declined) {
      addAuditLog(db, projectId, "human", input.dismissedBy, ACT_NEXT_INFO_RULED, { passId, candidateId, ruling: "declined", byUserId: input.userId });
    }
  });
  // #279: the page a verified page led to is NOT an information page (a receipt, say): that pass is
  // withdrawn exactly as an after-click incident, with its may-have-filed warning on every project
  // that used it.
  if (declined.length) declineWaitingInfoPagePasses(db, projectId, declined, `${input.dismissedBy} marked the page this verified page led to "not an information page"`);
}

/** Withdraw waiting passes as AFTER-CLICK incidents (the one incident path: delete + may-have-filed). */
function declineWaitingInfoPagePasses(db: AppDb, projectId: string, passIds: ReadonlyArray<string>, why: string): void {
  recordInfoPagePassIncidents(db, projectId, "", passIds.map((passId) => {
    const p = db.get<Row>("SELECT origin, path FROM portal_info_page_passes WHERE id = ?", [passId]);
    return { passId, phase: "after" as const, why: [why.slice(0, 240)], where: p ? `${s(p.origin)}${s(p.path)}` : "" };
  }));
}

/** A PERSON WITHDRAWS a pass: the row is deleted (the audit keeps its history). Runs that start
 *  after this no longer receive it; a run already in flight keeps the pass it started with. */
export function withdrawInfoPagePass(db: AppDb, passId: string, input: { by: string; userId: string; reason: string }): void {
  db.transaction(() => {
    const r = db.get<Row>("SELECT * FROM portal_info_page_passes WHERE id = ?", [passId]);
    if (!r) throw new HttpError(404, "Verified information page not found.");
    // B2 (review round 2): a WAITING pass withdrawn keeps the automatic pass off for its page.
    holdAutoPassForRemovedWaitingPass(db, r, { actorType: "human", by: input.by, userId: input.userId });
    removeInfoPagePass(db, r, { projectId: null, actorType: "human", actor: input.by, action: "portal.info_page_pass_withdrawn", details: { reason: input.reason, byUserId: input.userId } });
  });
}

/**
 * AN INCIDENT A RUN REPORTED ON A PASS (proposal §4), audited on the run's project and the pass
 * WITHDRAWN (deleted):
 *   - before the click: the page at the pass's host + path read differently (signature, control,
 *     the steps before it, or the request) — the backstop held the click exactly as on main and the
 *     new page was recorded as a fresh candidate;
 *   - after the click: the page the verified click led to did not read as "not filed" (a receipt,
 *     a confirmation number, a filed status, the review page, an error, no form, unreadable) — the
 *     run stopped and nothing is recorded as filed.
 * A pass already gone is audited all the same (withdrawn: false).
 *
 * ROUND 3 — AN AFTER-CLICK INCIDENT MEANS THE VERIFIED PAGE MAY HAVE FILED: the page it led to was a
 * receipt-like page, or the run entered none of the job's data there (proof of progress), or the
 * learn died before it was judged. Every project that USED this pass (the use ledger, ACT_PASSED) —
 * and the incident's own — gets a may-have-filed row: the warning on its card ("The verified page may
 * have filed — check the portal for this project") and, named within the viewer's own org, on the
 * pass's knowledge-base entry. Before-click incidents sent nothing: no warning.
 *
 * ROUND 4 — RULE 6: the incident's text (its `why` quotes the incident project's page: a homeowner's
 * name, a confirmation code), the control label and the run id stay inside the INCIDENT PROJECT'S
 * ORG. A project of any other org in the use ledger gets only a GENERIC row — the pass and its place
 * (shared knowledge), `generic: true`, nothing else — and the run message counts only the incident
 * org's projects (`warnedInOrg`). An org that cannot be read is another org (generic).
 */
/** #279 (owner's option 1): a verified information page's click led to ANOTHER information page.
 *  Evidence only — the pass is KEPT (never withdrawn here), and the page after is audited with its
 *  text so a person can see what the run saw. */
export function recordInfoPageNextInformation(
  db: AppDb, projectId: string | null, runId: string, rows: ReadonlyArray<{ passId?: unknown; where?: unknown; afterText?: unknown }> | null | undefined,
  usesInOrder: ReadonlyArray<{ passId: string }> = [],
): void {
  for (const r of Array.isArray(rows) ? rows.slice(0, 3) : []) {
    const passId = s(r?.passId).slice(0, 80);
    if (!passId) continue;
    // A person's pass only: an automatic pass is never in this state (its page after is the automatic
    // chain's) and has no pass row to wait. One reported here anyway is not trusted: fail closed, as
    // an after-click incident (its page is switched off).
    if (isInfoPageAutoPassId(passId)) {
      recordInfoPagePassIncidents(db, projectId, runId, [{ passId, phase: "after", why: ["an automatic pass was reported as leading to another information page, a state only a person's pass may reach"], where: s(r?.where).slice(0, 200) }]);
      continue;
    }
    db.transaction(() => {
      // THE WAIT (Helm's review of #294): from this row on, the pass is not usable again until a person
      // rules on the page it led to (infoPagePassWaiting, asked at every admission).
      addAuditLog(db, projectId, "portal_bot", "network backstop", ACT_NEXT_INFO, {
        passId, where: s(r?.where).slice(0, 200), runId: s(runId).slice(0, 120), afterText: s(r?.afterText).slice(0, 1200), withdrawn: false, waiting: true,
      });
      // …unless a person ALREADY ruled on that page: the NEXT INFORMATION PAGE hold lets nothing leave
      // it but that page's own verified pass, so the use admitted right after this one in the same
      // attempt IS the page it led to, verified by a person. Its verification is the ruling, when it
      // is still a person's verification on record.
      const i = usesInOrder.findIndex((u) => s(u?.passId) === passId);
      const next = i >= 0 ? s(usesInOrder[i + 1]?.passId) : "";
      if (next && next !== passId) {
        const q = db.get<Row>("SELECT * FROM portal_info_page_passes WHERE id = ?", [next]);
        if (q && Number(q.identity_version) === INFO_PAGE_IDENTITY_VERSION && passIsOnRecord(db, q)) {
          addAuditLog(db, projectId, "portal_bot", "network backstop", ACT_NEXT_INFO_RULED, { passId, ruling: "released", nextPassId: next, runId: s(runId).slice(0, 120), why: "the page it led to is itself a verified information page" });
        }
      }
    });
  }
}

/** #279: the candidate a learn recorded for the page a verified page led to — the card where a person
 *  rules on each waiting pass. A page a person ALREADY marked "not an information page" declines the
 *  waits at once (withdrawn as an after-click incident). */
export function linkInfoPageNextInformationPage(db: AppDb, projectId: string, passIds: ReadonlyArray<string>, candidate: { id: string; status: "open" | "dismissed"; decidedBy?: string }): void {
  const waiting = passIds.map((x) => s(x).slice(0, 80)).filter((x) => x && infoPagePassWaiting(db, x) !== null);
  if (!waiting.length) return;
  db.transaction(() => {
    for (const passId of waiting) addAuditLog(db, projectId, "portal_bot", "network backstop", ACT_NEXT_INFO_PAGE, { passId, candidateId: s(candidate.id) });
  });
  if (candidate.status === "dismissed") {
    db.transaction(() => {
      for (const passId of waiting) addAuditLog(db, projectId, "portal_bot", "network backstop", ACT_NEXT_INFO_RULED, { passId, candidateId: s(candidate.id), ruling: "declined", why: "a person had already marked that page not an information page" });
    });
    declineWaitingInfoPagePasses(db, projectId, waiting, `the page this verified page led to was already marked "not an information page" by ${candidate.decidedBy || "a person"}`);
  }
}

export function recordInfoPagePassIncidents(db: AppDb, projectId: string | null, runId: string, incidents: ReadonlyArray<InfoPageIncident> | null | undefined): { withdrawn: string[]; warned: string[]; warnedInOrg: string[]; warnError: string } {
  const withdrawn: string[] = [];
  const warned: string[] = [];
  const warnedInOrg: string[] = [];
  let warnError = "";
  for (const inc of Array.isArray(incidents) ? incidents : []) {
    const passId = s(inc?.passId).slice(0, 80);
    const phase = inc?.phase === "after" ? "after" : "before";
    const why = (Array.isArray(inc?.why) ? inc.why as unknown[] : []).map((w: unknown) => s(w).slice(0, 240)).slice(0, 8);
    if (!passId) continue;
    // THE WITHDRAWAL FIRST, in its own transaction: nothing the warning below reads or writes can
    // keep a pass live after an incident (evidence never blocks the removal of authority).
    let where = s(inc?.where).slice(0, 200);
    let controlLabel = "";
    // #279 FAIL CLOSED: an automatic pass's page is off in THIS process before anything is written —
    // a ledger that cannot even open the transaction still never passes it again here.
    if (isInfoPageAutoPassId(passId)) switchInfoPageAutoPassOffInProcess(infoPageAutoPassIdentityOf(passId));
    // B2 — A PERSON'S PASS WITHDRAWN AFTER ITS CLICK (an after-click incident, or a person marking the
    // page after it "not an information page": #294's decline comes through here) switches the
    // AUTOMATIC pass off for the same page too — by its exact identity and by every switch key its
    // uses carried — so an automatic pass never clicks a page a person's own pass was withdrawn on.
    // Off in this process first (fail closed), then on the ledger below (a named person re-enables).
    let personOffKeys: string[] = [];
    if (phase === "after" && !isInfoPageAutoPassId(passId)) {
      try { personOffKeys = personPassAutoKeys(db, passId); } catch { personOffKeys = []; }
      for (const k of personOffKeys) switchInfoPageAutoPassOffInProcess(k);
    }
    db.transaction(() => {
      const afterText = phase === "after" ? s((inc as { afterText?: unknown })?.afterText).slice(0, 1200) : "";
      const details = { phase, why, runId: s(runId).slice(0, 120), where, ...(afterText ? { afterText } : {}) };
      // #279: AN AUTOMATIC PASS'S INCIDENT switches automatic passing OFF for that page identity, for
      // every job, until a named person re-enables it (it has no row of the pass table to withdraw).
      if (isInfoPageAutoPassId(passId)) {
        switchInfoPageAutoPassOff(db, infoPageAutoPassIdentityOf(passId), { actorType: "portal_bot", by: "network backstop", reason: `an incident ${phase} the click on a run`, why });
        addAuditLog(db, projectId, "portal_bot", "network backstop", "portal.info_page_pass_incident", { passId, ...details, withdrawn: false, automatic: true, switchedOff: true });
        return;
      }
      const r = db.get<Row>("SELECT * FROM portal_info_page_passes WHERE id = ?", [passId]);
      if (r) {
        if (!where) where = `${s(r.origin)}${s(r.path)}`;
        controlLabel = s(r.control_label);
        // B2: the automatic pass for this page goes off with it (project-less, generic reason: rule 6).
        if (phase === "after") {
          const keys = personPassAutoKeys(db, passId, r);
          for (const k of keys) {
            switchInfoPageAutoPassOff(db, k, { actorType: "portal_bot", by: "network backstop", reason: INFO_PAGE_AUTO_OFF_PERSON_WITHDRAWN, origin: s(r.origin), path: s(r.path) });
          }
        }
        removeInfoPagePass(db, r, { projectId, actorType: "portal_bot", actor: "network backstop", action: "portal.info_page_pass_incident", details: { ...details, withdrawn: true } });
        withdrawn.push(passId);
      } else {
        // B2 (review round 2): the pass row is already gone (withdrawn, or its project deleted, while
        // this run was in flight) — the automatic pass still goes off ON THE LEDGER, not only in this
        // process, by every switch key its uses carried (ACT_PASSED and the rows kept at a project's
        // deletion: personPassAutoKeys with no row). Its exact identity went with the row.
        if (phase === "after") {
          let place: { origin: string; path: string } | null = null;
          try { const u = new URL(where); place = { origin: u.origin, path: u.pathname }; } catch { place = null; }
          for (const k of personOffKeys) {
            switchInfoPageAutoPassOff(db, k, { actorType: "portal_bot", by: "network backstop", reason: INFO_PAGE_AUTO_OFF_PERSON_WITHDRAWN, ...(place ? place : {}) });
          }
        }
        addAuditLog(db, projectId, "portal_bot", "network backstop", "portal.info_page_pass_incident", { passId, ...details, withdrawn: false });
      }
    });
    if (phase !== "after") continue;
    // THEN THE WARNING (best effort, reported, never undoing the withdrawal): every project in the
    // pass's use ledger — read in JS, so one malformed audit row cannot fail the query — and the
    // incident's own. Only the incident's own row carries the run id.
    try {
      const users = new Set<string>();
      const inOrg: string[] = [];
      db.transaction(() => {
        for (const u of db.query<{ project_id: string; details: string }>("SELECT project_id, details FROM audit_logs WHERE action = ? AND project_id IS NOT NULL", [ACT_PASSED])) {
          if (s(parse<Row>(u.details, {}).passId) === passId && s(u.project_id)) users.add(s(u.project_id));
        }
        if (projectId) users.add(projectId);
        // RULE 6 (round 4): the incident's org; a project of any other org — or of an org that
        // cannot be read — gets the generic row only.
        const incidentOrg = projectId ? projectOrgOf(db, projectId) : null;
        for (const pid of users) {
          const same = incidentOrg !== null && projectOrgOf(db, pid) === incidentOrg;
          if (same) inOrg.push(pid);
          addAuditLog(db, pid, "portal_bot", "network backstop", ACT_MAY_HAVE_FILED, same
            ? { passId, where, controlLabel, why, org: incidentOrg, ...(pid === projectId ? { runId: s(runId).slice(0, 120) } : {}) }
            : { passId, where, generic: true });
        }
      });
      warned.push(...users);
      warnedInOrg.push(...inOrg);
    } catch (err) {
      warnError = `the may-have-filed warning could not be written (${err instanceof Error ? err.message.slice(0, 100) : String(err).slice(0, 100)})`;
    }
  }
  return { withdrawn, warned: Array.from(new Set(warned)), warnedInOrg: Array.from(new Set(warnedInOrg)), warnError };
}

/** A project's org (a project with no org row belongs to the default tenant, scope.assertInScope's
 *  rule); null = no such project, or unreadable. Reads only. */
function projectOrgOf(db: AppDb, projectId: string): string | null {
  try {
    const r = db.get<{ org_id: string | null }>("SELECT org_id FROM projects WHERE id = ?", [projectId]);
    return r ? (s(r.org_id) || DEFAULT_ORG_ID) : null;
  } catch { return null; }
}

/** THE WARNING ON A PROJECT'S CARD (round 3): every after-click incident on a pass this project used
 *  — the verified page may have filed for it. Newest first. Reads only.
 *  ROUND 4 (rule 6): a row carries the incident's text only when it was written for THIS project's
 *  org (its `org` stamp equals the project's org); any other row — a generic one, an older one, one
 *  whose org cannot be read — is returned GENERIC: the pass and its place, no text, no label, no time. */
export function listInfoPageFilingWarnings(db: AppDb, projectId: string): InfoPageFilingWarning[] {
  const own = projectOrgOf(db, projectId);
  return db.query<{ details: string; created_at: string }>(
    "SELECT details, created_at FROM audit_logs WHERE project_id = ? AND action = ? ORDER BY rowid DESC LIMIT 20", [projectId, ACT_MAY_HAVE_FILED])
    .map((r) => {
      const d = parse<Row>(r.details, {});
      const full = d.generic !== true && own !== null && s(d.org) === own;
      return full
        ? { passId: s(d.passId), where: s(d.where), controlLabel: s(d.controlLabel), at: s(r.created_at), why: (Array.isArray(d.why) ? d.why as unknown[] : []).map((w) => s(w)).slice(0, 4), generic: false }
        : { passId: s(d.passId), where: s(d.where), controlLabel: "", at: "", why: [], generic: true };
    });
}

/**
 * THE WARNING ON THE PASS'S KNOWLEDGE-BASE ENTRY (round 3): each pass an after-click incident
 * withdrew, with every project that used it NAMED — only the projects inside `orgId` (null = every
 * org: the superadmin). The pass itself is shared knowledge; which projects used it is tenant data,
 * so another org's project is never named or counted here (rule 6). Newest first. Reads only.
 * ROUND 4 (rule 6): each org sees ONLY ITS OWN ROWS — an entry exists for a caller's org only when
 * one of its own projects carries the warning, and its time and label come from those rows (a
 * generic row lends neither); another org's rows, times and projects never shape the entry.
 */
export function listInfoPagePassFilingWarnings(db: AppDb, orgId: string | null): InfoPagePassFilingWarning[] {
  const rows = db.query<{ project_id: string; details: string; created_at: string; pid: string | null; homeowner_name: string | null; project_address: string | null; org_id: string | null }>(
    `SELECT a.project_id, a.details, a.created_at, p.id AS pid, p.homeowner_name, p.project_address, p.org_id
       FROM audit_logs a LEFT JOIN projects p ON p.id = a.project_id
      WHERE a.action = ? ORDER BY a.rowid DESC LIMIT 500`, [ACT_MAY_HAVE_FILED]);
  const byPass = new Map<string, InfoPagePassFilingWarning>();
  for (const r of rows) {
    const d = parse<Row>(r.details, {});
    const passId = s(d.passId);
    if (!passId) continue;
    // A deleted project belongs to no org: only the superadmin sees its row (unnamed). A project with
    // no org row belongs to the default tenant (scope.assertInScope's rule).
    const rowOrg = r.project_id && r.pid ? (s(r.org_id) || DEFAULT_ORG_ID) : null;
    if (orgId !== null && rowOrg !== orgId) continue;
    const full = d.generic !== true && (orgId === null || s(d.org) === orgId);
    let w = byPass.get(passId);
    if (!w) { w = { passId, where: s(d.where), controlLabel: full ? s(d.controlLabel) : "", at: full ? s(r.created_at) : "", projects: [] }; byPass.set(passId, w); }
    else if (full && !w.at) { w.at = s(r.created_at); w.controlLabel = s(d.controlLabel); }
    if (!r.project_id || !r.pid) continue;
    if (w.projects.some((p) => p.id === s(r.project_id))) continue;
    w.projects.push({ id: s(r.project_id), name: s(r.homeowner_name), address: s(r.project_address).split(",")[0].trim() });
  }
  return Array.from(byPass.values()).slice(0, 50);
}

/** THE PROJECT IS BEING DELETED (repository.deleteProject, inside its transaction): its candidates
 *  go with it (tenant evidence), and every pass a person verified on one of them is withdrawn — a
 *  pass is authority only while the verification it came from is on record. */
export function deleteProjectInfoPages(db: AppDb, projectId: string): void {
  // ROUND 4 — THE EXPIRY COUNT NEVER DROPS: deleteProject deletes this project's audit rows after
  // this, so each pass it USED is first kept as a project-less row (infoPagePassUseCounts reads both).
  const used = new Map<string, Set<string>>();
  for (const u of db.query<{ details: string }>("SELECT details FROM audit_logs WHERE project_id = ? AND action = ?", [projectId, ACT_PASSED])) {
    const d = parse<Row>(u.details, {});
    const passId = s(d.passId);
    if (!passId) continue;
    const keys = used.get(passId) ?? new Set<string>();
    if (HEX64.test(s(d.switchKey))) keys.add(s(d.switchKey));
    used.set(passId, keys);
  }
  // B2: the switch keys the uses carried are kept with them (personPassSwitchKeys reads both rows).
  for (const [passId, keys] of used) addAuditLog(db, null, "system", "project deletion", ACT_USE_RETAINED, { passId, projectId, ...(keys.size ? { switchKeys: Array.from(keys).slice(0, 8) } : {}) });
  // #279 — A WAIT NEVER LAPSES WITH ITS PROJECT (Helm's review of #294): a pass waiting on a page this
  // project's run reached is on hold only through this project's audit rows, which deleteProject
  // deletes after this, and its card goes with the candidates below. Fail closed: such a pass is
  // WITHDRAWN here, before its rows go (nobody ruled; a person re-verifies the page if it is one).
  const waitedHere = new Set<string>();
  for (const w of db.query<{ details: string }>("SELECT details FROM audit_logs WHERE project_id = ? AND action = ?", [projectId, ACT_NEXT_INFO])) {
    const passId = s(parse<Row>(w.details, {}).passId);
    if (passId && infoPagePassWaiting(db, passId)) waitedHere.add(passId);
  }
  for (const passId of waitedHere) {
    const r = db.get<Row>("SELECT * FROM portal_info_page_passes WHERE id = ?", [passId]);
    if (!r) continue;
    // B2 (review round 2): nobody ruled — the automatic pass for this page stays off.
    holdAutoPassForRemovedWaitingPass(db, r, { actorType: "system", by: "project deletion" });
    removeInfoPagePass(db, r, { projectId: null, actorType: "system", actor: "project deletion", action: "portal.info_page_pass_withdrawn", details: { reason: "it waited for a person's ruling on the page it led to, and the project that page was recorded on was deleted" } });
  }
  const verified = db.query<Row>("SELECT id, pass_id FROM portal_info_page_candidates WHERE project_id = ? AND status = 'verified' AND pass_id <> ''", [projectId]);
  for (const c of verified) {
    const r = db.get<Row>("SELECT * FROM portal_info_page_passes WHERE id = ? AND source_candidate_id = ?", [s(c.pass_id), s(c.id)]);
    // A pass verified on this project may wait on a page another project's run reached: the same hold.
    if (r) holdAutoPassForRemovedWaitingPass(db, r, { actorType: "system", by: "project deletion" });
    if (r) removeInfoPagePass(db, r, { projectId: null, actorType: "system", actor: "project deletion", action: "portal.info_page_pass_withdrawn", details: { reason: "the project it was verified on was deleted" } });
  }
  db.run("DELETE FROM portal_info_page_candidates WHERE project_id = ?", [projectId]);
}

/** The shared list (critique [5]): places, names and dates only — no component or value hash, no
 *  verifier, no project. `live` = a person's verification on record and not expired (what a run
 *  receives); `expired` = why it expired (round 4: the limit reached, never a count — the count spans
 *  tenants). */
export function listInfoPagePasses(db: AppDb, nowMs: number = Date.now()): InfoPagePassRecord[] {
  const usesOf = usesOnce(db);
  return db.query<Row>("SELECT * FROM portal_info_page_passes ORDER BY verified_at DESC LIMIT 200").map((r) => {
    const expired = passExpiry(db, r, nowMs, usesOf);
    const waiting = infoPagePassWaiting(db, s(r.id));
    return {
      id: s(r.id),
      origin: s(r.origin),
      path: s(r.path),
      queryKeys: parse<string[]>(r.query_keys_json, []),
      controlLabel: s(r.control_label),
      controlName: s(r.control_name),
      request: { method: s(r.request_method), where: s(r.request_where), media: s(r.request_media), fieldNames: parse<Array<[string, string]>>(r.request_body_json, []).map(([n]) => n) },
      identityPrefix: s(r.identity_sha256).slice(0, 12),
      verifiedAt: s(r.verified_at),
      live: Number(r.identity_version) === INFO_PAGE_IDENTITY_VERSION && passIsOnRecord(db, r) && expired.length === 0 && !waiting,
      expired,
      ...(waiting ? { waiting: `led to another information page${waiting.at ? ` on ${waiting.at.slice(0, 10)}` : ""}: waits until a person rules on that page` } : {}),
    };
  });
}

/**
 * #279 — IS THIS PASS WAITING FOR A PERSON'S RULING ON THE PAGE IT LED TO? (Helm's review of #294.)
 * A receipt with only acknowledgement wording and a "Continue" reads as "another information page"
 * (shared infoPageAfterClickIsNextInformationPage), so a kept pass is not usable again until a person
 * has looked at that page: its latest next-information row with no "released" ruling after it is a
 * wait. A declined ruling deletes the pass (an incident), so only "released" ends a wait. Shared
 * knowledge, like the pass: a wait holds every tenant's runs. A ledger that cannot be read is a wait
 * (an unknown never reassures). Returns the wait's evidence, or null. Reads only.
 */
export function infoPagePassWaiting(db: AppDb, passId: string): { at: string; where: string; reason: string } | null {
  try {
    const rows = db.query<{ rid: number; action: string; details: string; created_at: string }>(
      "SELECT rowid AS rid, action, details, created_at FROM audit_logs WHERE action IN (?, ?) ORDER BY rowid", [ACT_NEXT_INFO, ACT_NEXT_INFO_RULED]);
    let wait: { at: string; where: string } | null = null;
    for (const r of rows) {
      const d = parse<Row>(r.details, {});
      if (s(d.passId) !== passId) continue;
      if (s(r.action) === ACT_NEXT_INFO) wait = { at: s(r.created_at), where: s(d.where) };
      else if (s(d.ruling) === "released") wait = null;
    }
    return wait ? { ...wait, reason: INFO_PAGE_WAITING_REFUSAL } : null;
  } catch {
    return { at: "", where: "", reason: "the use could not be reserved (whether this verification waits for a person's ruling could not be read)" };
  }
}

/** The refusal a waiting pass gives at the admission. */
export const INFO_PAGE_WAITING_REFUSAL = "this verified page last led to another information page, and it waits until a person rules on that page (verify it, or mark it not an information page) on the project's Portal runs";

/** The passes a candidate rules on: the waiting passes whose next-information page it is. */
function passesWaitingOn(db: AppDb, candidateId: string): string[] {
  const ids = new Set<string>();
  for (const r of db.query<{ details: string }>("SELECT details FROM audit_logs WHERE action = ?", [ACT_NEXT_INFO_PAGE])) {
    const d = parse<Row>(r.details, {});
    if (s(d.candidateId) === candidateId && s(d.passId)) ids.add(s(d.passId));
  }
  return Array.from(ids).filter((id) => infoPagePassWaiting(db, id) !== null);
}

/**
 * ROUND 5 — A USE IS RESERVED AT ADMISSION, NOT WHEN THE PASS IS HANDED OUT. The network backstop
 * awaits this (through the learner's reserveInfoPagePass, autoLearn) at the moment it would let a
 * verified page's ONE request through; a refusal — or a throw — holds that request exactly as on
 * main. Inside ONE transaction: re-read the pass (still a person's verification on record, at the
 * current identity version — a pass withdrawn while the run was in flight refuses), re-read the use
 * ledger, refuse when the verification is expired NOW (shared infoPagePassExpiryRefusals: 30 days,
 * a clock-skewed time, or INFO_PAGE_PASS_MAX_PROJECTS distinct projects already — so a NEW project
 * that would make it 11 refuses), refuse when THIS project already has an admitted use on this side
 * since the latest allowance (at most once per project — Helm's review of #349: two runs of one
 * project in flight were each handed the pass), else write the use row. The pass is handed out earlier
 * (liveInfoPagePasses, per attempt): runs in flight at the same time were each handed it, and only
 * this check decides. THE ONLY WRITER OF ACT_PASSED (the source scan pins it).
 *
 * `admitted` (recordInfoPagePassUses only): the request ALREADY went — a use the learner reported
 * without a reservation. Nothing can be refused then; it is written all the same (counted, never
 * dropped: over-counting holds runs, under-counting would admit them). Returns the refusals (empty =
 * reserved / recorded).
 */
export function reserveInfoPagePassUse(
  db: AppDb, projectId: string, runId: string, scope: Side, use: { passId: string; where: string; switchKey?: string },
  opts: { nowMs?: number; admitted?: boolean } = {},
): string[] {
  const passId = s(use?.passId);
  const where = s(use?.where).slice(0, 200);
  // B2: the page's SWITCH KEY as the backstop read it at the admission (a hash: place and shape only).
  const switchKey = HEX64.test(s(use?.switchKey)) ? s(use?.switchKey) : "";
  return db.transaction(() => {
    if (opts.admitted !== true) {
      // The clock is read HERE, at the admission — never the hand-out's.
      const nowMs = typeof opts.nowMs === "number" && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
      if (!passId) return ["the use could not be reserved (no verified page named)"];
      const r = db.get<Row>("SELECT * FROM portal_info_page_passes WHERE id = ?", [passId]);
      if (!r || Number(r.identity_version) !== INFO_PAGE_IDENTITY_VERSION || !passIsOnRecord(db, r)) {
        return ["the use could not be reserved (that verification is no longer on record: it was withdrawn or changed while the run was in flight)"];
      }
      const uses = infoPagePassUseCounts(db);
      const why = infoPagePassExpiryRefusals(s(r.verified_at), uses ? uses.get(passId) ?? 0 : null, nowMs);
      if (why.length) return why;
      // #279: the page this verified page last led to was another information page, and no person has
      // ruled on it yet (verified it, or marked it not an information page): held as on main.
      const waiting = infoPagePassWaiting(db, passId);
      if (waiting) return [waiting.reason];
      // AT MOST ONCE PER PROJECT, DECIDED HERE TOO (Helm's review of #349). The hand-out asks it
      // (infoPagePriorProgress), but runs of the SAME project in flight at once were each handed the
      // pass: only this transaction decides. An earlier admitted use of this project on this side,
      // after the latest "allow once more" on it, refuses. (Not infoPagePriorProgress itself: this
      // run's own learn start is on record, and it is not progress here.)
      const earlier = earlierInfoPageUseOnSide(db, projectId, scope === "utility" ? "utility" : "ahj");
      if (earlier) return [earlier];
      // #365, ASKED AGAIN ON THE REAL PAGE: the hand-out judged the learn's own portal URL; the walk
      // may have reached a page on another host. The use is judged on the page the verified request
      // leaves from. Only the tracked-number reason: this run's own learn start is on record.
      const tracked = trackedNumberHardReason(db, projectId, scope === "utility" ? "utility" : "ahj", [where]);
      if (tracked) return [`the use could not be reserved (${tracked})`];
    }
    addAuditLog(db, projectId, "portal_bot", "network backstop", ACT_PASSED, { runId, scope, passId, where, ...(switchKey ? { switchKey } : {}) });
    return [];
  });
}

/** The refusal a reservation gives when this project already used a verified page on this side. */
export const INFO_PAGE_ALREADY_USED_REFUSAL = "this project already passed a verified information page on this portal (an earlier or concurrent run of it) — a pass admits at most once per project; a person may allow it once more";

/** An admitted use (ACT_PASSED) of this project on this side after the latest allowance on that side,
 *  as a refusal; "" = none. A ledger that cannot be read is a refusal (an unknown never reassures).
 *  Reads only. */
function earlierInfoPageUseOnSide(db: AppDb, projectId: string, side: Side): string {
  try {
    const rows = db.query<{ rid: number; action: string; details: string }>(
      "SELECT rowid AS rid, action, details FROM audit_logs WHERE project_id = ? AND action IN (?, ?) ORDER BY rowid", [projectId, ACT_PASSED, ACT_ALLOWED_AGAIN]);
    const parsed = rows.map((r) => ({ rid: Number(r.rid), action: s(r.action), d: parse<Row>(r.details, {}) }));
    const allowedAt = Math.max(0, ...parsed.filter((r) => r.action === ACT_ALLOWED_AGAIN && sideOf(r.d.scope) === side).map((r) => r.rid));
    return parsed.some((r) => r.action === ACT_PASSED && r.rid > allowedAt && rowOnSide(r.d, side)) ? INFO_PAGE_ALREADY_USED_REFUSAL : "";
  } catch {
    return "the use could not be reserved (this project's earlier uses could not be read)";
  }
}

/** Every use of the relaxation is on record: one audit row per admission — RESERVED at the admission
 *  itself (round 5: reserveInfoPagePassUse, the one writer) — with its side, and every later run of
 *  this project on that side counts it as progress (a pass admits at most once per project and
 *  side). This records a use the learner reported that was NOT reserved (autoLearn skips the ones it
 *  reserved: one row per use, never two). A write that fails throws: the caller's own counter and
 *  the unclean learn start still refuse. */
export function recordInfoPagePassUses(db: AppDb, projectId: string, runId: string, scope: Side, passed: ReadonlyArray<{ passId: string; where: string }> | null | undefined): void {
  for (const p of Array.isArray(passed) ? passed : []) {
    reserveInfoPagePassUse(db, projectId, runId, scope, { passId: s(p.passId), where: s(p.where) }, { admitted: true });
  }
}

// ---------------------------------------------------------------------------------------------
// #279 — THE AUTOMATIC PASS (owner ruling 2026-11-23: "can we just auto verify somehow, only when it
// is not able to verify it comes to us?"). The network backstop passes an information page with
// NOTHING TO SEND with no person (shared/src/infoPageAutoPass.ts, conditions 1-6 and the cap). It
// is NEVER a row of portal_info_page_passes (that table is a person's verification and nothing
// else); it lives in the audit ledger, by page identity, project-less (a project's deletion must
// never switch a page back on), hashes, host, path and control label only (rule 6: no project, no
// text, no values):
//   ACT_AUTO_PASSED   one row per automatic admission — written at the admission itself
//                     (reserveInfoPageAutoPass, the one writer), after the off switch is read again.
//   ACT_AUTO_OFF      automatic passing switched OFF for that page identity, for every job: an
//                     incident a run reported after it (the page after read as filed, the job's data
//                     was never entered on the form it led to, or the learn died before it was judged),
//                     or a named person (switchInfoPageAutoPassOff, the one writer).
//   ACT_AUTO_ON       a NAMED PERSON re-enabled it (reenableInfoPageAutoPass, the one writer).
// The latest of OFF / ON decides (infoPageAutoPassSwitchedOff); unreadable = every page is off.
// ---------------------------------------------------------------------------------------------

const ACT_AUTO_PASSED = "portal.info_page_auto_passed";
const ACT_AUTO_OFF = "portal.info_page_auto_pass_off";
const ACT_AUTO_ON = "portal.info_page_auto_pass_reenabled";

// THE PAGE IDENTITY here is the SWITCH KEY (shared infoPagePass infoPageSwitchKey: host, path, title,
// headings and form shape — no body text, no labels, no control names, no values, digits masked), so
// a page whose view state, generated control names or signed-in company name change per load or per
// account is switched off for every later load and every job (round 3, item C).
//
// FAIL CLOSED IN THIS PROCESS: an automatic pass switched off here is held in memory FIRST, then
// written; if the write (or a run's incident record) throws, that page is still never passed
// automatically again in this process (until a restart and a named person). Never authority to pass.
const autoPassOffInProcess = new Set<string>();
/** #279: switch automatic passing off for a page SWITCH KEY in this process only (the fail-closed
 *  stand-in when the ledger write failed). */
export function switchInfoPageAutoPassOffInProcess(identitySha256: string): void {
  const identity = s(identitySha256);
  if (HEX64.test(identity)) autoPassOffInProcess.add(identity);
}

/** The page SWITCH KEYS whose automatic pass is switched off now (the ledger, and any switched
 *  off in this process whose write failed); null = the ledger could not be read (the caller hands the
 *  run no automatic pass at all). Reads only. */
export function infoPageAutoPassSwitchedOff(db: AppDb): string[] | null {
  try {
    const state = new Map<string, boolean>();
    for (const r of db.query<{ action: string; details: string }>(
      "SELECT action, details FROM audit_logs WHERE action IN (?, ?) ORDER BY rowid", [ACT_AUTO_OFF, ACT_AUTO_ON])) {
      const identity = s(parse<Row>(r.details, {}).identitySha256);
      if (HEX64.test(identity)) state.set(identity, r.action === ACT_AUTO_OFF);
    }
    for (const identity of autoPassOffInProcess) state.set(identity, true);
    return Array.from(state.entries()).filter(([, off]) => off).map(([k]) => k);
  } catch { return null; }
}

/**
 * THE ADMISSION OF AN AUTOMATIC PASS: the network backstop awaits this (through the learner's
 * infoPageAuto.reserve, autoLearn) the moment it would let the page's one request through. In ONE
 * transaction the off switch is read again (switched off while the run was in flight refuses; an
 * unreadable ledger refuses) and the pass is written. Returns the refusals (empty = recorded); a
 * refusal or a throw holds the request exactly as before. THE ONLY WRITER OF ACT_AUTO_PASSED.
 */
export function reserveInfoPageAutoPass(
  db: AppDb, rec: { passId: string; identitySha256: string; exactSha256?: string; origin: string; path: string; controlLabel: string; where: string },
): string[] {
  const identity = s(rec?.identitySha256);
  if (!HEX64.test(identity) || s(rec?.passId) !== `auto:${identity}`) return ["the automatic pass could not be recorded (no page identity)"];
  const exact = s(rec?.exactSha256);
  return db.transaction(() => {
    const off = infoPageAutoPassSwitchedOff(db);
    if (off === null) return ["the automatic pass could not be recorded (the off switches could not be read)"];
    // B2: switched off by its switch key — or, after a person's pass on this exact page was withdrawn
    // after its click (an incident or a person's decline), by its exact identity.
    if (off.includes(identity) || (HEX64.test(exact) && off.includes(exact))) return ["automatic passing is switched off for this page until a named person re-enables it"];
    // B2 — A PERSON'S PASS FOR THIS PAGE WAITS for a person's ruling on the page it led to (#294): the
    // automatic pass never clicks it meanwhile (same exact identity, same switch key, or — for a wait
    // whose uses carried no switch key — the same place).
    const held = infoPageAutoPassPersonHolds(db);
    if (held === null) return ["the automatic pass could not be recorded (whether a person's verification of this page waits could not be read)"];
    const place = `${s(rec?.origin)}${s(rec?.path)}`;
    if ((HEX64.test(exact) && held.exact.includes(exact)) || held.keys.includes(identity) || (!!s(rec?.origin) && held.places.includes(place))) return [INFO_PAGE_AUTO_PERSON_WAITING_REFUSAL];
    addAuditLog(db, null, "portal_bot", "network backstop", ACT_AUTO_PASSED, {
      passId: `auto:${identity}`, identitySha256: identity, ...(HEX64.test(exact) ? { exactSha256: exact } : {}), origin: s(rec.origin).slice(0, 200), path: s(rec.path).slice(0, 200),
      controlLabel: s(rec.controlLabel).slice(0, 80), where: s(rec.where).slice(0, 200),
    });
    return [];
  });
}

/** The refusal an automatic pass gets while a PERSON'S verification of the same page waits (B2). */
export const INFO_PAGE_AUTO_PERSON_WAITING_REFUSAL = "a person's verification of this page waits for a person's ruling on the page it led to — the automatic pass never clicks it meanwhile";
/** The (generic — rule 6: no project, no page text, no name) reason on the off row a person's
 *  withdrawn pass writes (B2). */
export const INFO_PAGE_AUTO_OFF_PERSON_WITHDRAWN = "a person's verification of this page was withdrawn after its click (an incident, or the page after it was marked not an information page)";

/** The (generic — rule 6) reason on the off row written when a person's pass is REMOVED while it waits
 *  for a ruling on the page it led to (a person's withdraw, or its project's deletion): nobody ruled. */
export const INFO_PAGE_AUTO_OFF_PERSON_WAIT_REMOVED = "a person's verification of this page was removed while it waited for a person's ruling on the page it led to (nobody ruled on that page)";

/** B2 (review round 2) — A WAITING PASS REMOVED never lifts the automatic pass's hold without a ruling:
 *  while it waited, infoPageAutoPassPersonHolds held the automatic pass for its page (it reads only
 *  passes still on record). Before the delete, the hold is made an OFF switch — its exact identity and
 *  every switch key its uses carried — through the one off-switch writer: project-less, generic
 *  reason, with the page's place, listed so a named person can re-enable. A pass not waiting: nothing.
 *  An unreadable wait reads as a wait (infoPagePassWaiting): off, fail closed. */
function holdAutoPassForRemovedWaitingPass(db: AppDb, r: Row, by: { actorType: "human" | "system"; by: string; userId?: string }): void {
  const passId = s(r.id);
  if (!passId || isInfoPageAutoPassId(passId) || infoPagePassWaiting(db, passId) === null) return;
  for (const k of personPassAutoKeys(db, passId, r)) {
    switchInfoPageAutoPassOff(db, k, { actorType: by.actorType, by: by.by, reason: INFO_PAGE_AUTO_OFF_PERSON_WAIT_REMOVED, ...(by.userId ? { userId: by.userId } : {}), origin: s(r.origin), path: s(r.path) });
  }
}

/** B2 — the automatic-pass keys of a PERSON'S pass: its exact identity (the row's identity_sha256,
 *  the same digest as an automatic record's exactSha256) and every switch key its uses carried
 *  (ACT_PASSED, and the rows kept when a project was deleted). Reads only. */
function personPassAutoKeys(db: AppDb, passId: string, row?: Row | null): string[] {
  const out = new Set<string>();
  const r = row ?? db.get<Row>("SELECT identity_sha256 FROM portal_info_page_passes WHERE id = ?", [passId]);
  if (r && HEX64.test(s(r.identity_sha256))) out.add(s(r.identity_sha256));
  for (const k of personPassSwitchKeys(db, passId)) out.add(k);
  return Array.from(out);
}
function personPassSwitchKeys(db: AppDb, passId: string): string[] {
  const out = new Set<string>();
  for (const u of db.query<{ details: string }>("SELECT details FROM audit_logs WHERE action IN (?, ?)", [ACT_PASSED, ACT_USE_RETAINED])) {
    const d = parse<Row>(u.details, {});
    if (s(d.passId) !== passId) continue;
    if (HEX64.test(s(d.switchKey))) out.add(s(d.switchKey));
    for (const k of Array.isArray(d.switchKeys) ? d.switchKeys as unknown[] : []) if (HEX64.test(s(k))) out.add(s(k));
  }
  return Array.from(out);
}

/**
 * B2 — WHAT A PERSON'S WAITING PASS HOLDS FROM THE AUTOMATIC PASS: every pass still on record whose
 * latest next-information row (#294) has no "released" ruling after it — its exact identity, its
 * switch keys and, for a wait none of whose uses carried a switch key (a use from before B2), its
 * place (origin + path: broader, on purpose). null = the ledger could not be read (refuse). Reads only.
 */
export function infoPageAutoPassPersonHolds(db: AppDb): { exact: string[]; keys: string[]; places: string[] } | null {
  try {
    const wait = new Map<string, boolean>();
    for (const r of db.query<{ action: string; details: string }>(
      "SELECT action, details FROM audit_logs WHERE action IN (?, ?) ORDER BY rowid", [ACT_NEXT_INFO, ACT_NEXT_INFO_RULED])) {
      const d = parse<Row>(r.details, {});
      const passId = s(d.passId);
      if (!passId) continue;
      if (s(r.action) === ACT_NEXT_INFO) wait.set(passId, true);
      else if (s(d.ruling) === "released") wait.set(passId, false);
    }
    const exact = new Set<string>();
    const keys = new Set<string>();
    const places = new Set<string>();
    for (const [passId, waiting] of wait) {
      if (!waiting) continue;
      const r = db.get<Row>("SELECT identity_sha256, origin, path FROM portal_info_page_passes WHERE id = ?", [passId]);
      if (!r) continue;
      if (HEX64.test(s(r.identity_sha256))) exact.add(s(r.identity_sha256));
      const sk = personPassSwitchKeys(db, passId);
      for (const k of sk) keys.add(k);
      if (!sk.length) places.add(`${s(r.origin)}${s(r.path)}`);
    }
    return { exact: Array.from(exact), keys: Array.from(keys), places: Array.from(places) };
  } catch { return null; }
}

/** B2 — the keys handed to a run with its automatic option (the precheck's `switchedOff` list): the
 *  pages switched off, plus every page a person's waiting pass holds (exact identity and switch
 *  key). null = unreadable (the run is handed no automatic pass). The reservation asks again. */
export function infoPageAutoPassHeldKeys(db: AppDb): string[] | null {
  const off = infoPageAutoPassSwitchedOff(db);
  const held = infoPageAutoPassPersonHolds(db);
  if (off === null || held === null) return null;
  return Array.from(new Set([...off, ...held.exact, ...held.keys]));
}

/** AUTOMATIC PASSING SWITCHED OFF for one page identity, for every job, until a named person
 *  re-enables it: by an incident a run reported (actorType portal_bot) or by a named person.
 *  Project-less on purpose. THE ONLY WRITER OF ACT_AUTO_OFF. `origin` / `path` (B2): the page's place,
 *  for the listing, when the page was never passed automatically (a person's withdrawn pass). */
export function switchInfoPageAutoPassOff(
  db: AppDb, identitySha256: string,
  input: { actorType: "portal_bot" | "human" | "system"; by: string; reason: string; why?: string[]; userId?: string; origin?: string; path?: string },
): void {
  const identity = s(identitySha256);
  if (!HEX64.test(identity)) throw new HttpError(400, "No such information page.");
  // In memory FIRST: a write that throws still leaves the page off in this process (fail closed).
  autoPassOffInProcess.add(identity);
  addAuditLog(db, null, input.actorType, s(input.by).slice(0, 120) || "network backstop", ACT_AUTO_OFF, {
    identitySha256: identity, passId: `auto:${identity}`, reason: s(input.reason).slice(0, 240),
    why: (Array.isArray(input.why) ? input.why : []).map((w) => maskDigits(w).slice(0, 240)).slice(0, 6),
    ...(input.userId ? { byUserId: s(input.userId) } : {}),
    ...(input.origin ? { origin: s(input.origin).slice(0, 200), path: s(input.path).slice(0, 200) } : {}),
  });
}

/** A NAMED PERSON re-enables automatic passing for a page that was switched off. Refused for a name
 *  that is not a person's (isInfoPageDeciderName) and for a page that is not switched off. THE ONLY
 *  WRITER OF ACT_AUTO_ON. */
export function reenableInfoPageAutoPass(db: AppDb, identitySha256: string, input: { by: string; userId: string }): void {
  const identity = s(identitySha256);
  if (!HEX64.test(identity)) throw new HttpError(400, "No such information page.");
  if (!isInfoPageDeciderName(input.by)) throw new HttpError(403, "Only a named person can re-enable automatic passing.");
  db.transaction(() => {
    const off = infoPageAutoPassSwitchedOff(db);
    if (off === null) throw new HttpError(409, "The off switches could not be read.");
    if (!off.includes(identity)) throw new HttpError(409, "Automatic passing is not switched off for this page.");
    addAuditLog(db, null, "human", s(input.by).slice(0, 120), ACT_AUTO_ON, { identitySha256: identity, passId: `auto:${identity}`, byUserId: s(input.userId) });
  });
  autoPassOffInProcess.delete(identity);
}

/** The automatic passes, as listed beside the passes people verified: one row per page identity,
 *  ALWAYS worded INFO_PAGE_AUTO_PASS_WORDS (never "verified by"), with whether it is switched off,
 *  by whom and why. Places, labels and dates only. Reads only. */
export function listInfoPageAutoPasses(db: AppDb): InfoPageAutoPassListing[] {
  const by = new Map<string, InfoPageAutoPassListing>();
  const blank = (identity: string): InfoPageAutoPassListing => ({
    id: `auto:${identity}`, origin: "", path: "", controlLabel: "", identityPrefix: identity.slice(0, 12), firstPassedAt: "", lastPassedAt: "",
    passCount: 0, status: "on", words: INFO_PAGE_AUTO_PASS_WORDS, offAt: "", offBy: "", offReason: "", reenabledAt: "", reenabledBy: "",
  });
  for (const r of db.query<{ action: string; actor_name: string; details: string; created_at: string }>(
    "SELECT action, actor_name, details, created_at FROM audit_logs WHERE action IN (?, ?, ?) ORDER BY rowid", [ACT_AUTO_PASSED, ACT_AUTO_OFF, ACT_AUTO_ON])) {
    const d = parse<Row>(r.details, {});
    const identity = s(d.identitySha256);
    if (!HEX64.test(identity)) continue;
    const e = by.get(identity) ?? blank(identity);
    if (r.action === ACT_AUTO_PASSED) {
      e.origin = s(d.origin); e.path = s(d.path); e.controlLabel = s(d.controlLabel);
      if (!e.firstPassedAt) e.firstPassedAt = s(r.created_at);
      e.lastPassedAt = s(r.created_at);
      e.passCount += 1;
    } else if (r.action === ACT_AUTO_OFF) {
      e.status = "off"; e.offAt = s(r.created_at); e.offBy = s(r.actor_name); e.offReason = s(d.reason); e.reenabledAt = ""; e.reenabledBy = "";
      // B2: a page switched off by a person's withdrawn pass may never have been passed automatically.
      if (!e.origin && s(d.origin)) { e.origin = s(d.origin); e.path = s(d.path); }
    } else {
      e.status = "on"; e.reenabledAt = s(r.created_at); e.reenabledBy = s(r.actor_name);
    }
    by.set(identity, e);
  }
  return Array.from(by.values()).sort((a, b) => (b.lastPassedAt || b.offAt).localeCompare(a.lastPassedAt || a.offAt)).slice(0, 200);
}
