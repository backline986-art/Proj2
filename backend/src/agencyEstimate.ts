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
import type { AgencyTurnaround, TurnaroundFigure } from "../../shared/src/types";
import { text } from "./json";
import { knowledgeProfileKey } from "./knowledgeBase";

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

/** "First review" milestone of a track kind: issued for a permit (or reviewed when that is all a
 *  permit agency's samples carry), approved (stored as issued) for a utility. */
const FIRST_REVIEW = "issued";

function samplesByKey(db: AppDb, nem: boolean): Map<string, { issued: number[]; correction: number[] }> {
  const rows = db.query<Row>(
    `SELECT profile_key, milestone, days FROM permit_timeline_samples
      WHERE ${nem ? "track = 'nem'" : "track <> 'nem'"} AND milestone IN ('issued', 'correction_flagged')`,
  );
  const out = new Map<string, { issued: number[]; correction: number[] }>();
  for (const r of rows) {
    const key = text(r.profile_key);
    const entry = out.get(key) ?? { issued: [], correction: [] };
    (text(r.milestone) === FIRST_REVIEW ? entry.issued : entry.correction).push(Number(r.days));
    out.set(key, entry);
  }
  return out;
}

/**
 * THE ESTIMATE FOR ONE AGENCY, with its basis. `clientMayQuote` is true only on the agency's own
 * first-review figure with CLIENT_ESTIMATE_MIN_RECORDS or more records.
 */
export function agencyTurnaround(db: AppDb, input: { nem: boolean; state: string; agency: string; utility: string }): AgencyTurnaround {
  const key = agencySampleKey(input);
  if (!key) return estimateFrom(new Map(), "");
  return estimateFrom(samplesByKey(db, input.nem), key);
}

/** Staff view of every knowledge row at once (one read per track kind): the row's own estimate. */
export function turnaroundForProfiles(db: AppDb, profiles: Array<{ profileKey: string; ahj: string; utility: string }>): Map<string, AgencyTurnaround> {
  const permit = samplesByKey(db, false);
  const nem = samplesByKey(db, true);
  const out = new Map<string, AgencyTurnaround>();
  for (const p of profiles) {
    // A utility's row has no AHJ (state|—|utility, the key NEM samples are written under).
    const isNem = !text(p.ahj).trim() && Boolean(text(p.utility).trim());
    out.set(p.profileKey, estimateFrom(isNem ? nem : permit, p.profileKey));
  }
  return out;
}

function estimateFrom(all: Map<string, { issued: number[]; correction: number[] }>, key: string): AgencyTurnaround {
  const own = key ? all.get(key) : undefined;
  const firstReview = turnaroundFigure(own?.issued ?? []);
  const correctionRound = turnaroundFigure(own?.correction ?? []);
  if (firstReview && firstReview.count >= CLIENT_ESTIMATE_MIN_RECORDS) {
    return { basis: "own", firstReview, correctionRound, prior: null, clientMayQuote: true, minRecords: CLIENT_ESTIMATE_MIN_RECORDS };
  }
  // THE PRIOR: other agencies of the same kind with enough records each, one median apiece.
  const medians: number[] = [];
  for (const [otherKey, entry] of all) {
    if (otherKey === key || entry.issued.length < CLIENT_ESTIMATE_MIN_RECORDS) continue;
    const fig = turnaroundFigure(entry.issued);
    if (fig) medians.push(fig.medianDays);
  }
  const pooled = turnaroundFigure(medians);
  return {
    basis: pooled ? "prior" : firstReview || correctionRound ? "own_too_few" : "none",
    firstReview,
    correctionRound,
    prior: pooled ? { agencies: pooled.count, typicalDays: pooled.medianDays, nineInTenDays: pooled.nineInTenDays } : null,
    clientMayQuote: false,
    minRecords: CLIENT_ESTIMATE_MIN_RECORDS,
  };
}

/** Staff line for one estimate, in fixed words. */
export function turnaroundStaffLine(t: AgencyTurnaround): string {
  const fig = (f: TurnaroundFigure) => `median ${f.medianDays} days, 9 in 10 within ${f.nineInTenDays} (${f.count} record${f.count === 1 ? "" : "s"}${f.sameDayShare > 0 ? `, ${Math.round(f.sameDayShare * 100)}% same day` : ""})`;
  const parts: string[] = [];
  if (t.basis === "own" && t.firstReview) parts.push(`First review: ${fig(t.firstReview)}`);
  else if (t.firstReview) parts.push(`Own records too few for clients (${t.firstReview.count} of ${t.minRecords}): ${fig(t.firstReview)}`);
  if (t.correctionRound) parts.push(`To a correction: ${fig(t.correctionRound)}`);
  if (t.prior) parts.push(`Prior, not this agency's own: agencies we have timed usually take about ${t.prior.typicalDays} days, 9 in 10 of them within ${t.prior.nineInTenDays} (${t.prior.agencies} agencies)`);
  return parts.join(" · ") || "No timed records yet";
}
