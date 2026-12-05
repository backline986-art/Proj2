// ---------------------------------------------------------------------------
// HOW LONG THIS AGENCY USUALLY TAKES, WITH ITS BASIS (#507).
//
// Owner ruling 2026-12-03 ("We can get estimates off emails too of able"): a CLIENT is shown an
// expected range only where Keelix holds FIVE or more of its own timed records for that agency;
// otherwise "no estimate yet". Staff still see the rough guess, labelled as a prior.
//
// Read from permit_timeline_samples alone (timelineSamples.recordTimelineSample: one row per
// project, track and milestone, from the track's own filing time to the agency's first reading of
// the milestone; an agency email's own date where the reading came from one). So:
//   · "own" figures are this agency's samples, by its exact profile key: never a state's or a
//     vendor's average, never a fuzzy name match;
//   · first review (filed to issued / approved) and a correction round (filed to the first
//     correction) are separate figures, never blended;
//   · a same-day share is reported beside the median, because many agencies approve over the
//     counter the same day and one blended median hides the reviewed case;
//   · the PRIOR (staff only) is pooled from the OTHER agencies of the same kind (permit or
//     utility) that hold five or more samples each: each agency's own median counts once, so a
//     busy agency does not stand in for all of them. It is always labelled as a prior.
// Pure reads; nothing is written.
// ---------------------------------------------------------------------------
import type { AppDb } from "./db";
import type { AgencyStatedReviewTime, AgencyTurnaround, CitedFact, TurnaroundFigure } from "../../shared/src/types";
import { text } from "./json";
import { knowledgeProfileKey, MBOX_RECEIPT_STATUS_LABEL, mboxAddressHash } from "./knowledgeBase";
import { getPermitProcessLookup } from "./permitProcess";
import { getUtilityFilingLookup } from "./utilityFilingLookup";
import { utilityOfficialHosts } from "./utilityRequirements";
import { isOfficialSourceHost, sourceHostOf } from "../../shared/src/officialSource";

/** Own timed records an agency needs before a client is shown its expected range (owner ruling). */
export const CLIENT_ESTIMATE_MIN_RECORDS = 5;

type Row = Record<string, unknown>;

/** The q-th quantile (0..1) of sorted values, nearest-rank: the value at or below which q of them fall. */
function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return NaN;
  const rank = Math.max(1, Math.ceil(q * sorted.length));
  return sorted[Math.min(sorted.length, rank) - 1];
}

const round1 = (v: number): number => Math.round(v * 10) / 10;

/** Median, 9-in-10 and same-day share of a list of day counts, or null when empty. */
export function turnaroundFigure(days: number[]): TurnaroundFigure | null {
  const sorted = days.filter((d) => Number.isFinite(d) && d >= 0).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    count: sorted.length,
    medianDays: round1(median),
    nineInTenDays: round1(quantile(sorted, 0.9)),
    sameDayShare: round1(sorted.filter((d) => d < 1).length / sorted.length * 100) / 100,
  };
}

/** The profile key an agency's samples are written under (timelineSamples.recordTimelineSample). */
export function agencySampleKey(input: { nem: boolean; state: string; agency: string; utility: string }): string | null {
  if (input.nem ? !text(input.utility).trim() : !text(input.agency).trim()) return null;
  return input.nem
    ? knowledgeProfileKey({ state: input.state, ahj: "", utility: input.utility })
    : knowledgeProfileKey({ state: input.state, ahj: input.agency, utility: input.utility });
}

/** The first-review milestone: issued for a permit, approved (stored as issued) for a utility. */
const FIRST_REVIEW = "issued";

/** issued / correction: every record (staff). clientIssued: only records whose clock surely starts
 *  at the filing (Keelix's own, and past filings that began at the original application's receipt). */
type Durations = { issued: number[]; correction: number[]; clientIssued: number[]; pastIssued: number; pastClientIssued: number; pastCorrection: number };
const emptyDurations = (): Durations => ({ issued: [], correction: [], clientIssued: [], pastIssued: 0, pastClientIssued: 0, pastCorrection: 0 });

/** THE AGENCY a record belongs to, by its normalized name and state: the permit agency (state|ahj)
 *  or the utility (state|utility). Exact names only, never a fuzzy match, never a state alone. */
function agencyIdOfKey(profileKey: string, nem: boolean): string {
  const [state = "", ahj = "", utility = ""] = profileKey.split("|");
  const name = nem ? utility : ahj;
  return name ? `${nem ? "n" : "p"}:${state}|${name}` : "";
}
export function agencyIdOf(input: { nem: boolean; state: string; agency: string; utility: string }): string {
  const key = agencySampleKey(input);
  return key ? agencyIdOfKey(key, input.nem) : "";
}

/** Keelix's own samples (permit_timeline_samples), by agency. */
function addKeelixSamples(db: AppDb, nem: boolean, out: Map<string, Durations>): void {
  const rows = db.query<Row>(
    `SELECT profile_key, milestone, days FROM permit_timeline_samples
      WHERE ${nem ? "track = 'nem'" : "track <> 'nem'"} AND milestone IN ('issued', 'correction_flagged')`,
  );
  for (const r of rows) {
    const id = agencyIdOfKey(text(r.profile_key), nem);
    if (!id) continue;
    const entry = out.get(id) ?? emptyDurations();
    if (text(r.milestone) === FIRST_REVIEW) {
      entry.issued.push(Number(r.days));
      entry.clientIssued.push(Number(r.days));
    } else entry.correction.push(Number(r.days));
    out.set(id, entry);
  }
}

// ---------------------------------------------------------------------------
// PAST FILINGS FROM THE IMPORTED MAILBOX (#507 follow-up; Seamus 2026-12-03: "we can use historical
// data too"). Every agency notice the mailbox import learned is a row in mbox_learning_records with
// its own date, its bucket, its agency and a hash of the job's street address (never the address).
// For one agency and one address: the FIRST receipt or status notice is when the filing was in; the
// first approval after it ends first review; the first correction after it ends a correction round.
// A filing whose mail has no start (an approval with no receipt before it) gives no duration, a fee
// notice is never an approval, and an address Keelix itself filed for is left to Keelix's own sample
// (counted once). These count toward the agency's records, labelled as past filings.
//
// WHERE THE CLOCK STARTS (Helm's review of #561). The first notice in the mailbox may not be the
// filing: a mailbox that begins mid-job, a receipt of a corrections upload, a plain "in review" line.
// Any of those gives a span SHORTER than first review. So a past filing counts toward the figure a
// CLIENT is quoted only when its first notice is a receipt of the original application, and no
// receipt of a later submittal comes before its approval without a correction counted between them.
// Every other past filing still shows to staff, labelled, but never unlocks a client quote.
// ---------------------------------------------------------------------------
const PAST_START = new Set(["status_update"]);
const PAST_APPROVAL = { permit: new Set(["permit_approval"]), nem: new Set(["nem_approval"]) };
const PAST_CORRECTION = { permit: new Set(["permit_correction", "missing_info_request"]), nem: new Set(["nem_correction"]) };
/** A past filing longer than this is two filings at one address, not one review. */
const PAST_MAX_DAYS = 365;
/** A receipt names the application itself as received or submitted ("Your solar permit application
 *  has been received"). */
const ORIGINAL_RECEIPT = /\b(?:application|submittal|submission|request)\b[^.\n]{0,60}\b(?:received|submitted|accepted)\b|\b(?:received|submitted|accepted)\b[^.\n]{0,40}\b(?:application|submittal|submission|request)\b/i;
/** …and nothing says it is a later submittal: a correction, resubmittal, revision, response or upload. */
const LATER_SUBMITTAL = /\b(?:correct\w*|re-?submi\w*|revis\w*|response|respond\w*|upload\w*|additional|supplement\w*|amend\w*|re-?review|second\s+review|cycle\s*[2-9])\b/i;
/** Is this start row the receipt of the ORIGINAL application (a clock a client figure may use)? */
export function isOriginalApplicationReceipt(statusLabel: string, sample: string): boolean {
  return statusLabel === MBOX_RECEIPT_STATUS_LABEL && ORIGINAL_RECEIPT.test(sample) && !LATER_SUBMITTAL.test(sample);
}

function addPastFilings(db: AppDb, nem: boolean, out: Map<string, Durations>, keelixAddressHashes: ReadonlySet<string>): void {
  let rows: Row[] = [];
  try {
    rows = db.query<Row>(
      `SELECT state, jurisdiction, utility, workflow, bucket, status_label, sample, project_address_hash, occurred_at FROM mbox_learning_records
        WHERE project_address_hash <> '' AND occurred_at <> '' ORDER BY occurred_at ASC`,
    );
  } catch { return; }
  const kind = nem ? "nem" : "permit";
  // clean: the clock starts at the original application's receipt and no later submittal's receipt
  // comes before the approval unless a correction round was counted first.
  type Thread = { start: number | null; issuedAt: number | null; correctionAt: number | null; clean: boolean };
  const threads = new Map<string, Thread>();
  for (const r of rows) {
    const bucket = text(r.bucket);
    const workflow = text(r.workflow);
    const isStart = PAST_START.has(bucket) && (nem ? workflow === "nem" || workflow === "both" : workflow !== "nem");
    const isApproval = PAST_APPROVAL[kind].has(bucket);
    const isCorrection = PAST_CORRECTION[kind].has(bucket);
    if (!isStart && !isApproval && !isCorrection) continue;
    const hash = text(r.project_address_hash);
    if (keelixAddressHashes.has(hash)) continue;
    const id = agencyIdOf({ nem, state: text(r.state), agency: text(r.jurisdiction), utility: text(r.utility) });
    if (!id) continue;
    const at = Date.parse(text(r.occurred_at));
    if (!Number.isFinite(at)) continue;
    const threadKey = `${id}\u0000${hash}`;
    const t = threads.get(threadKey) ?? { start: null, issuedAt: null, correctionAt: null, clean: false };
    if (isStart && t.start == null) {
      t.start = at;
      t.clean = isOriginalApplicationReceipt(text(r.status_label), text(r.sample));
    } else if (isStart && t.issuedAt == null && t.correctionAt == null) {
      // Another notice before any approval: a later submittal's receipt makes the span uncertain.
      if (text(r.status_label) === MBOX_RECEIPT_STATUS_LABEL && !isOriginalApplicationReceipt(text(r.status_label), text(r.sample))) t.clean = false;
    } else if (isApproval && t.start != null && t.issuedAt == null) t.issuedAt = at;
    else if (isCorrection && t.start != null && t.correctionAt == null && t.issuedAt == null) t.correctionAt = at;
    threads.set(threadKey, t);
  }
  for (const [threadKey, t] of threads) {
    if (t.start == null) continue;
    const id = threadKey.split("\u0000")[0];
    const entry = out.get(id) ?? emptyDurations();
    const days = (end: number) => round1((end - t.start!) / 86_400_000);
    if (t.issuedAt != null && days(t.issuedAt) <= PAST_MAX_DAYS) {
      entry.issued.push(days(t.issuedAt));
      entry.pastIssued += 1;
      if (t.clean) { entry.clientIssued.push(days(t.issuedAt)); entry.pastClientIssued += 1; }
    }
    if (t.correctionAt != null && days(t.correctionAt) <= PAST_MAX_DAYS) { entry.correction.push(days(t.correctionAt)); entry.pastCorrection += 1; }
    out.set(id, entry);
  }
}

/** Hashes of the street addresses Keelix's own jobs carry, in the mailbox import's own hashing, so a
 *  job Keelix timed is not counted again from its mail. */
function keelixAddressHashes(db: AppDb): Set<string> {
  const out = new Set<string>();
  try {
    for (const r of db.query<Row>("SELECT DISTINCT p.project_address, p.city FROM projects p JOIN permit_timeline_samples s ON s.project_id = p.id")) {
      const address = text(r.project_address);
      const street = address.split(",")[0].trim();
      // The mail names the job as "12 Elm St" or "12 Elm St, Town": hash each form the import may have seen.
      for (const form of [address, street, `${street}, ${text(r.city)}`, `${street} ${text(r.city)}`]) {
        const h = mboxAddressHash(form);
        if (h) out.add(h);
      }
    }
  } catch (err) {
    // Never silent: a missed exclusion would count a job twice.
    console.warn(`[agency-estimate] could not read Keelix job addresses: ${err instanceof Error ? err.message : String(err)}`);
  }
  return out;
}

function durationsByAgency(db: AppDb, nem: boolean): Map<string, Durations> {
  const out = new Map<string, Durations>();
  addKeelixSamples(db, nem, out);
  addPastFilings(db, nem, out, keelixAddressHashes(db));
  return out;
}

/**
 * THE ESTIMATE FOR ONE AGENCY, with its basis. `clientMayQuote` is true only on the agency's own
 * first-review figure (Keelix's filings and past filings from the mailbox) with
 * CLIENT_ESTIMATE_MIN_RECORDS or more records.
 */
export function agencyTurnaround(db: AppDb, input: { nem: boolean; state: string; agency: string; utility: string }): AgencyTurnaround {
  const id = agencyIdOf(input);
  if (!id) return estimateFrom(new Map(), "");
  return estimateFrom(durationsByAgency(db, input.nem), id);
}

/** Staff view of every knowledge row at once (one read per track kind): the row's own estimate. */
export function turnaroundForProfiles(db: AppDb, profiles: Array<{ profileKey: string; ahj: string; utility: string }>): Map<string, AgencyTurnaround> {
  const permit = durationsByAgency(db, false);
  const nem = durationsByAgency(db, true);
  const out = new Map<string, AgencyTurnaround>();
  for (const p of profiles) {
    // A utility's row has no AHJ (state|—|utility, the key NEM samples are written under).
    const isNem = !text(p.ahj).trim() && Boolean(text(p.utility).trim());
    out.set(p.profileKey, estimateFrom(isNem ? nem : permit, agencyIdOfKey(p.profileKey, isNem)));
  }
  return out;
}

function estimateFrom(all: Map<string, Durations>, id: string): AgencyTurnaround {
  const own = id ? all.get(id) : undefined;
  const firstReview = turnaroundFigure(own?.issued ?? []);
  const clientFirstReview = turnaroundFigure(own?.clientIssued ?? []);
  const correctionRound = turnaroundFigure(own?.correction ?? []);
  const pastFilings = {
    firstReview: own?.pastIssued ?? 0,
    clientFirstReview: own?.pastClientIssued ?? 0,
    correctionRound: own?.pastCorrection ?? 0,
  };
  if (clientFirstReview && clientFirstReview.count >= CLIENT_ESTIMATE_MIN_RECORDS) {
    return { basis: "own", firstReview, clientFirstReview, correctionRound, pastFilings, prior: null, clientMayQuote: true, minRecords: CLIENT_ESTIMATE_MIN_RECORDS };
  }
  // THE PRIOR: other agencies of the same kind with enough records each, one median apiece.
  const medians: number[] = [];
  for (const [otherId, entry] of all) {
    if (otherId === id || entry.clientIssued.length < CLIENT_ESTIMATE_MIN_RECORDS) continue;
    const fig = turnaroundFigure(entry.clientIssued);
    if (fig) medians.push(fig.medianDays);
  }
  const pooled = turnaroundFigure(medians);
  return {
    basis: pooled ? "prior" : firstReview || correctionRound ? "own_too_few" : "none",
    firstReview,
    clientFirstReview,
    correctionRound,
    pastFilings,
    prior: pooled ? { agencies: pooled.count, typicalDays: pooled.medianDays, nineInTenDays: pooled.nineInTenDays } : null,
    clientMayQuote: false,
    minRecords: CLIENT_ESTIMATE_MIN_RECORDS,
  };
}

/** Staff line for one estimate, in fixed words. */
export function turnaroundStaffLine(t: AgencyTurnaround, stated: AgencyStatedReviewTime | null = null): string {
  const past = (n: number) => (n > 0 ? `, ${n} from past filings in the mailbox` : "");
  const fig = (f: TurnaroundFigure, pastN = 0) => `median ${f.medianDays} days, 9 in 10 within ${f.nineInTenDays} (${f.count} record${f.count === 1 ? "" : "s"}${past(pastN)}${f.sameDayShare > 0 ? `, ${Math.round(f.sameDayShare * 100)}% same day` : ""})`;
  const clientFirstReview = (f: TurnaroundFigure) => `${f.count} records: median ${f.medianDays} days, 9 in 10 within ${f.nineInTenDays}`;
  const parts: string[] = [];
  const clientN = t.clientFirstReview?.count ?? 0;
  const staffOnly = t.pastFilings.firstReview - t.pastFilings.clientFirstReview;
  if (t.basis === "own" && t.firstReview) parts.push(`First review: ${fig(t.firstReview, t.pastFilings.firstReview)}`);
  else if (t.firstReview) parts.push(`Own records too few for clients (${clientN} of ${t.minRecords}): ${fig(t.firstReview, t.pastFilings.firstReview)}`);
  if (staffOnly > 0) parts.push(`${staffOnly} past filing${staffOnly === 1 ? "" : "s"} staff only: the mail does not start at the original application, so the span may be short`);
  if (t.basis === "own" && t.clientFirstReview && t.firstReview && t.clientFirstReview.count !== t.firstReview.count) parts.push(`Clients are quoted from ${clientFirstReview(t.clientFirstReview)}`);
  if (t.correctionRound) parts.push(`To a correction: ${fig(t.correctionRound, t.pastFilings.correctionRound)}`);
  if (stated) parts.push(`Agency says: "${stated.text}" (${stated.host}${stated.basis === "verified" ? ", checked by a person" : ", official page"})`);
  if (t.prior) parts.push(`Prior, not this agency's own: agencies we have timed usually take about ${t.prior.typicalDays} days, 9 in 10 of them within ${t.prior.nineInTenDays} (${t.prior.agencies} agencies)`);
  return parts.join(" · ") || "No timed records yet";
}

// ---------------------------------------------------------------------------
// WHAT THE AGENCY ITSELF SAYS (#507 follow-up; Seamus 2026-12-03: "find some way to get estimated
// times prior"). The permit-process and utility lookups already read an agency's stated review time
// ("Allow 10 business days for review") with its page and verbatim quote (citedReviewTime). It is
// shown as the agency's words, never as Keelix's measurement, and only when it is trustworthy:
//   · a person verified the lookup row, or
//   · the fact is OFFICIAL: its page is on a government host and the quote was confirmed in the bytes
//     Keelix read (lookupFactTiers stamps tier "official" on the permit lookup; the host is re-checked
//     here against the government predicate alone).
// A seeded or model-only answer is never shown. It is display only: never a filing door, never a
// deadline anything acts on.
// ---------------------------------------------------------------------------
export function agencyStatedReviewTime(db: AppDb, input: { nem: boolean; state: string; agency: string; utility: string }): AgencyStatedReviewTime | null {
  try {
    if (input.nem) {
      if (!text(input.utility).trim()) return null;
      const lk = getUtilityFilingLookup(db, input.state, input.utility);
      const rt = lk?.reviewTime;
      if (!lk || !rt?.value || !/^https?:\/\//i.test(text(rt.sourceUrl))) return null;
      const verified = lk.confidence === "verified";
      // OFFICIAL = the one rule (owner 2026-12-05, "Published review time can be auto verified"): the
      // lookup read the page itself and found the quote naming the value (tier "official", stamped by
      // utilityFilingLookup.stampOfficialReviewTime), AND its host is still the utility's official
      // host today (government, a person's record or a government page's vouch). A government host
      // alone with a model's quote is no longer enough.
      const stamped = rt as { tier?: string; fetchedAt?: string };
      const official = stamped.tier === "official" && Boolean(text(stamped.fetchedAt))
        && isOfficialSourceHost(text(rt.sourceUrl), officialUtilityHosts(db, input.state, input.utility));
      if (!verified && !official) return null;
      return statedOf(rt, verified ? "verified" : "official", text(stamped.fetchedAt) || text(lk.lookedUpAt));
    }
    if (!text(input.agency).trim()) return null;
    const lk = getPermitProcessLookup(db, input.state, input.agency);
    const rt = lk?.reviewTime as (CitedFact<string> & { tier?: string; fetchedAt?: string }) | undefined;
    if (!lk || !rt?.value || !/^https?:\/\//i.test(text(rt.sourceUrl))) return null;
    const verified = lk.confidence === "verified";
    const official = rt.tier === "official" && isOfficialSourceHost(text(rt.sourceUrl));
    if (!verified && !official) return null;
    return statedOf(rt, verified ? "verified" : "official", text(rt.fetchedAt));
  } catch {
    return null;
  }
}

/** The utility's official hosts (utilityRequirements.utilityOfficialHosts), [] when unreadable. */
function officialUtilityHosts(db: AppDb, state: string, utility: string): string[] {
  try { return utilityOfficialHosts(db, state, utility); } catch { return []; }
}

function statedOf(rt: { value?: string | null; sourceUrl?: string; quote?: string }, basis: "official" | "verified", readAt: string): AgencyStatedReviewTime {
  return {
    text: text(rt.value).slice(0, 120),
    sourceUrl: text(rt.sourceUrl),
    host: sourceHostOf(text(rt.sourceUrl)),
    quote: text(rt.quote).slice(0, 300),
    basis,
    readAt: readAt || null,
  };
}
