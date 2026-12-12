// ---------------------------------------------------------------------------
// Submittal tracks — a project's independent permit/interconnection filings.
//
// A residential solar project usually needs MORE than one filing:
//   - the UTILITY net-metering (NEM) / interconnection application — this is the
//     utility submission (PowerClerk, etc.), NOT a permit.
//   - an AHJ permit, which is EITHER one combined building+electrical permit
//     (combo) OR two separate filings: building (BLD) and electrical (ELE).
//
// Each track is submitted to its own portal and tracked independently from
// "not started" → staged → submitted → in review → issued. This module derives
// the required tracks for a project and reads/writes their status, reusing the
// existing submissions + permit_check_targets tables (which already drive the
// status poller) rather than introducing a parallel store.
// ---------------------------------------------------------------------------

import type { AppDb } from "./db";
import type {
  LastUnreadableCheck,
  PermitCheckOutcome,
  PermitSubmissionChannel,
  ProjectRecord,
  StageDetail,
  StagedReviewView,
  SubmittalTrack,
  SubmittalTrackStatus,
  SubmittalTrackType,
} from "../../shared/src/types";
import { latestStagedReview, stagedReviewView } from "./stagedReviews";
import { paidConfirmationUrl, trackConfirmationView, type TrackConfirmationView } from "./submissionConfirmation";
import { findApplicationProfile, describePermitType, permitStructureAnswer, permitStructureIsCitedOrVerified, type PermitPrerequisiteStep, type PermitStructureAnswer } from "./applicationDocs";
import { findAhjProcessProfile, jurisdictionKind, jurisdictionKindsCompatible } from "./processProfiles";
import { findAnyRecipeForProject, findCompleteRecipeForProject } from "./portalRecipes";
import { stageGapsForTrack } from "./recipeStageGapsView";
import { detectPlatform } from "./publicPermitStatus";
import { NEM_APPROVAL_OUTCOME, isNemApprovalOutcome, trackKind } from "./permitMonitor";
import { HttpError } from "./httpError";
import { isInformationalPageUrl, isUtilityPlatformUrl, portalHostOf, recipeDisciplineForTrack, trackSafeUrl } from "./portalChannel";
import { ahjNameCore, classifyChannelWords, normalizeAhjName, permitAnswerForTrackFrom, permitChannelLabel, permitProcessFor, projectForTrack, trackIssuer } from "./permitProcess";
import { agencyNameKey, JURISDICTION_TYPE_WORDS, sameAgencyName } from "./agencyName";
import { statewideDecisionFor, statewideUrlRefusal } from "./statewideEvidence";
import { getUtilityFilingLookup, nemFiledWithPermit, utilityFeesAndReviewSentence, utilityTrackPresentation, type NemFiledWithPermit } from "./utilityFilingLookup";
import { shippedRecordFor } from "./utilityRequirements";
import { nemTrackDropFor } from "./utilityStorageModes";
import { nowIso } from "./time";
import { hasMpuScope } from "./serviceScope";
import { essPermitStep, type EssPermitStep } from "./essRequirements";
import { separateCounterFor } from "./ahjRowCitations";
import { randomUUID } from "node:crypto";
import { snapshotFilingQuote } from "./feeAccuracy";
import { recordFilingServiceCharge } from "./servicePrices";
import { nemSignatureState, type NemSignatureView } from "./signatureTrack";
import { notifyClientOfFiling } from "./clientFilingUpdate";
import { trackPaymentView, type TrackPaymentView } from "./feePauseView";
import { feeDueReadings, feePaidMarks, trackFeeDueFrom, type FeeDueReading } from "./feeDue";
import { lastUnreadableByTarget } from "./lastUnreadable";
import { projectSecretValuesById } from "./projectSecrets";
import { projectClassHoldReason } from "./projectClassHold";
import { AWAITING_SECOND_STAGE, beginSecondStageUpload, recordFirstStage, secondStagePending, secondStageView, trackSecondStage, trackSecondStageRow, type SecondStageView, type TrackSecondStageRow } from "./secondStage";
import { documentInventory } from "./requiredDocuments";
import { docFitsTrack } from "./docDiscipline";

/** Words that claim the statewide portal ("Oregon ePermitting", "OR E-permitting") with no URL —
 *  on a learned row, often the generic fallback's own words laundered in (portal-truth D2/D4). */
function isStatewideClaimWithoutUrl(state: string | null | undefined, words: string): boolean {
  return Boolean(words) && classifyChannelWords(state, words) === "statewide";
}

interface Row { [key: string]: unknown }
const s = (v: unknown): string => (v == null ? "" : String(v));

// The TYPE's name — used where a track is named in notes and stage details. What a card is TITLED
// comes from permitTrackLabel() / utilityTrackPresentation: a permit card says what the ONE structure answer settled, and the
// utility card says what the utility's program IS (utilityFilingLookup) — "net metering" only
// where that is known, never by default.
export const TRACK_LABELS: Record<SubmittalTrackType, string> = {
  nem: "Utility interconnection",
  building: "Building permit (BLD)",
  electrical: "Electrical permit (ELE)",
  combo: "Building + electrical permit (combo)",
  permit: "AHJ permit",
  mpu: "Main panel / service upgrade permit (MPU)",
};

/** The card title. A single permit track whose structure is NOT settled is the one filing the
 *  operator must still confirm — "Building + electrical permit (combo)" on it was a template
 *  default dressed as a fact (Waltham files fire review + building + wires). */
function permitTrackLabel(type: SubmittalTrackType, answer: PermitStructureAnswer): string {
  if (type === "combo" || type === "permit") {
    if (answer.structure === "combo") return "Building + electrical permit (combo)";
    return "AHJ permit — one permit or separate building + electrical not yet confirmed";
  }
  // THE AHJ'S OWN PAGE, QUOTED (the reference row's citations, worker-trackissuer): said as what it is —
  // a page and its words, not a person's check — instead of "the operator's seeded note".
  if ((type === "building" || type === "electrical") && answer.level === "reference_cited") {
    let host = "";
    try { host = answer.sourceUrl ? new URL(answer.sourceUrl).host : ""; } catch { host = ""; }
    return `${TRACK_LABELS[type]} — from the AHJ's own page${host ? ` (${host})` : ""}, quoted; not person-verified`;
  }
  if ((type === "building" || type === "electrical") && !permitStructureIsCitedOrVerified(answer)) {
    return `${TRACK_LABELS[type]} — per the operator's seeded note, not confirmed on an agency page`;
  }
  return TRACK_LABELS[type];
}

/** A track as the tracks panel receives it: the shared SubmittalTrack plus the evidence behind
 *  its title and channel (declared here — shared/src/types.ts is not this module's to change). */
export interface SubmittalTrackView extends SubmittalTrack {
  /** Permit tracks: the ONE permit-structure answer's basis line. */
  structureBasis?: string;
  /** Permit tracks: steps at another office BEFORE this filing (fire review, zoning), each cited. */
  prerequisites?: PermitPrerequisiteStep[];
  /** Permit tracks: how the issuing agency wants the files (file names, format, upload window,
   *  authorization form…), each its own page's sentence, cited (city how-to pages, 2026-12-07).
   *  Display only: never a door, never a blocker. */
  filingRules?: Array<{ kind: string; rule: string; sourceUrl: string; official: boolean }>;
  /** How the channel is known: "cited" (per-job lookup), "verified", "profile", "researched", "unknown". */
  channelBasis?: string;
  /** The page and its verbatim words a NOT-YET-VERIFIED channel came from (Helm nit on the filing-
   *  destination PR): shown beside the channel so a person reads the source before confirming it.
   *  Display only: it never decides the channel, its kind or a URL. Absent when verified or uncited. */
  channelCitation?: { sourceUrl: string; quote: string; fetchedAt?: string };
  /** Battery jobs only (#246): the fire review / separate ESS permit as the records on file say it. */
  essStep?: EssPermitStep;
  /** Permit tracks: how the authority takes submissions, step by step, as its own pages say it (the
   *  per-AHJ lookup's `submission`, submissionChannel.ts). Display only — found from the source,
   *  never person-verified, never a door: it decides no channel, kind or URL. */
  submission?: PermitSubmissionChannel;
  /** The track's newest staging run stopped on a fee (#576): what to pay, where, with whose card,
   *  and the way back to the application. Absent unless the track waits on payment. */
  payment?: TrackPaymentView;
  /** A fee is due on this track (#576 item 4, feeDue.ts): the agency approved it (ready for issue)
   *  or asked for a fee, and no person has pressed Paid since. Absent otherwise. */
  feeDue?: { label: string; since: string; approved: boolean; sentence: string };
  /** 2026-12-01 "finish buttons": no fee stop and no fee due, but a filing is on record for this
   *  track, so a person may still record a fee they paid on it (trackPaidAfterFiling). Absent otherwise. */
  paidAfterFiling?: boolean;
  /** Every Paid a person recorded on this track, newest first (track_fee_payments). */
  paid?: Array<{ kind: string; amountUsd: number; recordNumber: string; paidBy: string; paidAt: string; receiptRef?: string; confirmationUrl?: string }>;
  /** #436 PR1 — NEM only, while the track is staged: the newest staged review the server holds (the
   *  masked picture of the review page, and what the draft's pages show). Shown beside Approve,
   *  which stays held exactly as #449 holds it. null = none recorded. */
  stagedReview?: StagedReviewView | null;
  /** #436 ruling 5 — why Stage (and Approve & auto-submit) is refused on this track: it is already
   *  submitted and tracked (trackSubmittedAndTracked). Absent when Stage may run. */
  stageBlocked?: string;
  /** A person's "do not stage again" hold on this track (v107, trackHoldOn). Absent when none. Stage
   *  and Approve are held while it stands; a named person clears it on the card. */
  hold?: TrackHold;
  /** THE FILING ON RECORD (trackSubmittedAndTracked), as the card shows it: "Filed" only when a person
   *  recorded it (via 'submitted'); an automation click nobody confirmed says so. Absent when none. A
   *  number on the tracking card alone is never this (PowerClerk numbers a draft). */
  filed?: { via: TrackSubmittedEvidence["via"]; number: string; at: string | null; confirmed: boolean };
  /** #569 — the newest filing of this track that keeps a confirmation screenshot (masked): the card's
   *  "Submitted: <number> · confirmation screenshot". Absent when none was kept. */
  confirmation?: TrackConfirmationView;
  /** #28 — a two-stage filing's second stage (secondStage.ts): a cited description awaiting a
   *  person's Confirm, or (confirmed) where this job stands in it, with the documents to upload by
   *  hand while the plans are still out. Absent when the track's agency has none on file. */
  secondStage?: SecondStageView & { documents?: SecondStageDocument[] };
}

/** One line of the hand-upload list: a document the job's required-documents list names for this
 *  track, and whether the job holds it. Never a file path. */
export interface SecondStageDocument { label: string; docType: string; present: boolean; via: string }

/** WHAT TO UPLOAD IN THE SECOND SYSTEM: the job's own required-documents list (documentInventory),
 *  narrowed to this track with the one doc/track table (docFitsTrack) the staging run uses. A read. */
export function secondStageDocuments(db: AppDb, project: ProjectRecord, track: SubmittalTrackType): SecondStageDocument[] {
  try {
    return documentInventory(db, project).presence
      .filter((d) => d.lane !== "nem" && docFitsTrack(d.docType, track, new Set()))
      .map((d) => ({ label: d.label, docType: d.docType, present: d.present, via: d.via }));
  } catch { return []; }
}

/** Every submittal track, derived from the label Record so it cannot go stale: adding a
 *  member to SubmittalTrackType fails the compile until TRACK_LABELS names it, and this
 *  list picks it up for free. Callers holding a track as a loose string (a portal run's
 *  permit_type column) narrow through this. */
export const SUBMITTAL_TRACK_TYPES = Object.keys(TRACK_LABELS) as SubmittalTrackType[];

// Main-panel / service-upgrade scope detection: the ONE predicate (serviceScope.ts), which the
// reviewer's MPU callout and the electrical fee lines read too.

// THE MPU RIDES ON THE ELECTRICAL PERMIT (operator ruling 2026-09-28, City of Corvallis: the main
// panel upgrade went on the electrical permit as its "Service 0-200 amps" line — "not a separate
// permit"). The upgrade is filed with the job's electrical (or combination) permit unless the AHJ's
// own process notes say it needs a permit of its own:
//   - a separate / second / additional / another electrical permit or application for it (Wasco Co
//     "mpu need to fill out separate epa", Hillsboro "two epas if you have an mpu");
//   - or an electrical permit "required for" / "pulled for" the MPU where this job files ONE
//     combination permit (Santa Fe "mpu requires electrical permit to be pulled", Wylie "if mpu pull
//     an electrical") — a job that already files its own electrical permit carries it there.
// A note that says it goes "under one electric trade permit" (Beaverton), or that negates the
// separate permit, keeps it on the electrical permit. Read per note segment, so a negation or an MPU
// mention in another sentence never borrows this one's words.
const MPU_WORDS = /\bmpu\b|panel upgrade|service upgrade|service change/;
function mpuNeedsOwnPermit(project: ProjectRecord, electricalFiledSeparately: boolean): boolean {
  const ahj = findAhjProcessProfile(project);
  const notes = `${ahj?.reviewerNotes || ""} | ${ahj?.otherRequirements || ""}`.toLowerCase();
  return notes.split(/[.;|\n]+/).some((segment) => {
    if (!MPU_WORDS.test(segment)) return false;
    if (/under one (electric|combination)|one electric trade permit/.test(segment)) return false;
    if (/\b(?:not|no|never|without|doesn'?t|don'?t)\b[^,]{0,30}\b(?:separate|second|additional|another|own)\b/.test(segment)) return false;
    if (/\b(?:separate|second|additional|another|two|its own)\s+(?:electric(?:al)?\s+)?(?:permits?|applications?|apps?|epas?)\b/.test(segment)) return true;
    return !electricalFiledSeparately && /\b(?:requires?|required|need(?:s|ed)?|pull(?:ed)?)\b[^,]{0,30}\belectric(?:al)?\b/.test(segment);
  });
}

/** Map a permit track to the permit_check_targets.target_type used by the poller. */
function targetTypeFor(track: SubmittalTrackType): "permit" | "nem" {
  return track === "nem" ? "nem" : "permit";
}

function hasUtility(project: ProjectRecord): boolean {
  return Boolean((project.utility || "").trim());
}

/**
 * The tracks a project must file. NEM whenever there's a utility (unless a person's cited storage
 * record dropped it on this job: nemTrackDropFor), plus the AHJ
 * permit(s): one combo permit, or separate building + electrical when the AHJ
 * files them apart. "unknown" structure defaults to a single combo permit (the
 * common case) so the operator always has at least one actionable permit track.
 */
export function requiredTracks(project: ProjectRecord): SubmittalTrackType[] {
  const tracks: SubmittalTrackType[] = [];
  // A storage job whose utility's PERSON-verified record says its battery mode needs no application
  // (draft 10): THE ONE PREDICATE, read here so every door that asks for the tracks loses it together.
  if (hasUtility(project) && !nemTrackDropFor(project)) tracks.push("nem");

  // Resolve combo vs separate across all signals (AHJ process notes/flags included),
  // so AHJs like Beaverton that file SEPARATE building + electrical permits split into
  // two permit tracks instead of one mislabelled "combo".
  // THE ONE ANSWER (permitStructureAnswer): "separate" only when a cited page, a person, a
  // hand-written profile, the operator's own unhedged note or a cited state rule says so.
  const separate = permitStructureAnswer(project).structure === "separate";
  if (separate) {
    tracks.push("building", "electrical");
  } else {
    tracks.push("combo");
  }

  // A main panel / service upgrade in scope is filed on the electrical/combination permit; it
  // gets its OWN tracked permit only when the AHJ says it needs one (mpuNeedsOwnPermit).
  if (hasMpuScope(project) && mpuNeedsOwnPermit(project, separate)) {
    tracks.push("mpu");
  }
  return tracks;
}

/** A permit track's portal as the per-job lookup found it (cited): this track's own permit, or —
 *  for the single combo/unknown filing — the one portal every looked-up permit agrees on. A URL
 *  that is a utility portal (rule 5) or an information page is never a permit channel. */
function lookedUpPermitPortal(project: ProjectRecord, track: SubmittalTrackType): { url: string; sourceUrl: string; recordType: string; from: "issuer" | "project" } | null {
  const lk = permitProcessFor(project);
  // On a track view (projectForTrack) the permit's cited answer can come from the PROJECT's own
  // lookup while the issuer has none of its own — ask for it before giving up on an empty lookup.
  // `from` says whose row answered, so the card credits the right lookup (#59).
  const sourced = permitAnswerForTrackFrom(project, track);
  const own = sourced?.answer ?? null;
  if (!own && !lk?.permits?.length) return null;
  const pool = own ? [own] : track === "combo" || track === "permit" ? (lk?.permits ?? []) : [];
  const found = pool
    .map((p) => ({ p, url: typeof p.portalUrl?.value === "string" ? p.portalUrl.value.trim() : "" }))
    .filter(({ p, url }) => url && /^https?:\/\//i.test(p.portalUrl.sourceUrl || "") && trackSafeUrl(track, url) && !isInformationalPageUrl(url));
  if (!found.length || new Set(found.map((f) => portalHostOf(f.url))).size !== 1) return null;
  const recordTypes = [...new Set(found.map(({ p }) => (typeof p.recordType?.value === "string" ? p.recordType.value.trim() : "")).filter(Boolean))];
  return { url: found[0].url, sourceUrl: found[0].p.portalUrl.sourceUrl, recordType: recordTypes.length === 1 ? recordTypes[0] : "", from: sourced?.from ?? "issuer" };
}

/** The AHJ's knowledge-base row, EXACT name (a fuzzy bridge is how a county inherits a city). */
function kbAhjRow(db: AppDb | null, project: ProjectRecord): Row | null {
  if (!db || !(project.ahj || "").trim()) return null;
  try {
    const row = db.get<Row>(
      `SELECT ahj, portal_url, portal_name, submission_method, verified_at FROM permit_utility_knowledge
        WHERE ahj = ? AND (utility IS NULL OR utility = '') AND (state = '' OR UPPER(state) = UPPER(?))
        ORDER BY (verified_at IS NOT NULL AND verified_at != '') DESC, updated_at DESC LIMIT 1`,
      [project.ahj, project.state || ""],
    );
    if (!row || !jurisdictionKindsCompatible(jurisdictionKind(project.ahj), jurisdictionKind(s(row.ahj)))) return null;
    return row;
  } catch {
    return null;
  }
}

/** IS A VERIFIED ROW SAVED UNDER `rowAhj` THE JOB'S AGENCY `jobAhj` BY ANOTHER SPELLING (#646)?
 *  A person verified the door under "Portland"; the job's AHJ reads "City of Portland". The KB's
 *  one agency-name predicate (agencyName.sameAgencyName) says so, held to three further bounds,
 *  because this answer is the final-submit gate's door (personVerifiedFilingDoor):
 *   - the distinctive core is the same (permitProcess.ahjNameCore): agencyNameKey drops trailing
 *     department words, so "Liberty Center" keys as "liberty" — a different place from Liberty;
 *   - a county / township / parish never bridges by dropping its type word: a bare "Marion" is
 *     not Marion County, nor the reverse. Only the keys being EQUAL ("County of Marin" / "Marin
 *     County") match such a name; a bare name bridges only to a municipal one (city / town /
 *     village / borough);
 *   - two names that BOTH carry a government-type word carry the SAME one. sameAgencyName lets
 *     city / town / village / borough stand for each other (a spelling slip in a cited source), but
 *     in New York, Vermont, Wisconsin and others the Town of X and the Village (or City) of X are
 *     two governments with two doors. Only a bare name bridges to its own typed form ("Portland" ->
 *     "City of Portland"); "City of X" never bridges to "Town of X";
 *   - the state is the caller's (verifiedAhjPortalUrl): both states present and equal. */
function verifiedRowNamesJobAgency(rowAhj: string, jobAhj: string): boolean {
  if (!sameAgencyName(rowAhj, jobAhj)) return false;
  const coreA = ahjNameCore(rowAhj);
  if (!coreA || coreA !== ahjNameCore(jobAhj)) return false;
  const ka = agencyNameKey(rowAhj);
  const kb = agencyNameKey(jobAhj);
  const nonMunicipal = (k: string) => /\b(?:county|township|parish)$/.test(k);
  if ((nonMunicipal(ka) || nonMunicipal(kb)) && ka !== kb) return false;
  const typeWord = (k: string): string => new RegExp(`\\b(${JURISDICTION_TYPE_WORDS})$`).exec(k)?.[1] ?? "";
  const ta = typeWord(ka);
  const tb = typeWord(kb);
  if (ta && tb && ta !== tb) return false;
  return true;
}

/** A PERSON'S VERIFIED PORTAL for this AHJ (same state, the AHJ's name, ANY utility column — the
 *  verified Corvallis row is keyed "or|city of corvallis|pacificorp", and a utility filter hid it
 *  from the card while the stage's own KB read found it), when it fits this track and is not an
 *  information page. "" otherwise.
 *  THE NAME, TWO WAYS, IN ORDER (#646 — a door verified under "Portland" counted for no job at
 *  "City of Portland"): the AHJ's exact normalized name first, exactly as before (a blank-state row
 *  still answers that); only when no exact row gives a usable door, a row naming the same agency by
 *  another spelling (verifiedRowNamesJobAgency) — and that wider match is held to the job's state
 *  strictly (a row and a job that both carry it, equal: a blank-state row and a stateless job never
 *  bridge; Portland, ME is never an Oregon job's door), and to one door: wider rows that name
 *  different URLs answer nothing (a person settles it). Only rows a person verified are read, so no seeded,
 *  researched or learned row gains authority from the wider match. Every candidate still passes the
 *  track's host predicate (trackSafeUrl, hard rule 5) and the information-page test. */
function verifiedAhjPortalUrl(db: AppDb | null, project: ProjectRecord, track: SubmittalTrackType): string {
  if (!db || !(project.ahj || "").trim()) return "";
  try {
    const key = normalizeAhjName(project.ahj);
    const jobState = (project.state || "").trim().toUpperCase();
    const rows = db.query<Row>(
      `SELECT ahj, state, portal_url, portal_name FROM permit_utility_knowledge
        WHERE ahj IS NOT NULL AND ahj != '' AND verified_at IS NOT NULL AND verified_at != ''
          AND (state = '' OR UPPER(state) = UPPER(?)) ORDER BY updated_at DESC`,
      [project.state || ""],
    );
    const usable = (r: Row): string => {
      for (const u of [s(r.portal_url).trim(), s(r.portal_name).trim()]) {
        if (/^https?:\/\/\S+$/i.test(u) && trackSafeUrl(track, u) && !isInformationalPageUrl(u)) return u;
      }
      return "";
    };
    for (const r of rows.filter((r) => normalizeAhjName(s(r.ahj)) === key)) {
      const u = usable(r);
      if (u) return u;
    }
    if (!jobState) return "";
    const wider = rows
      .filter((r) => s(r.state).trim().toUpperCase() === jobState && normalizeAhjName(s(r.ahj)) !== key && verifiedRowNamesJobAgency(s(r.ahj), project.ahj))
      .map(usable)
      .filter(Boolean);
    if (wider.length && new Set(wider).size === 1) return wider[0];
  } catch { /* table missing on an old schema */ }
  return "";
}

/**
 * THE WORDS BEHIND A NOT-YET-VERIFIED CHANNEL (display only). The utility's own filing lookup or its
 * shipped door when that is what the channel names; the per-job permit lookup's cited portal; the AHJ's
 * reference profile citation for its submission method. Never read by channelKindOf, staging or a gate.
 */
function channelCitationFor(
  db: AppDb | null, track: SubmittalTrackType, project: ProjectRecord,
  res: { basis: string; portalUrl: string; citation?: { sourceUrl: string; quote: string; fetchedAt?: string } },
): { sourceUrl: string; quote: string; fetchedAt?: string } | undefined {
  if (res.basis === "verified") return undefined;
  // The resolution names its own page (a separate counter's): that page, never the AHJ's door's.
  if (res.citation) return res.citation;
  const cite = (sourceUrl: unknown, quote: unknown, fetchedAt?: unknown) => {
    const u = s(sourceUrl).trim(); const q = s(quote).trim();
    return /^https?:\/\//i.test(u) && q.length >= 3 ? { sourceUrl: u, quote: q.slice(0, 400), ...(s(fetchedAt).trim() ? { fetchedAt: s(fetchedAt).trim() } : {}) } : undefined;
  };
  try {
    if (track === "nem") {
      const lookup = db ? getUtilityFilingLookup(db, project.state, project.utility) : null;
      const f = lookup?.filing;
      if (f?.value && (!res.portalUrl || s(f.value.url) === res.portalUrl)) {
        const c = cite(f.sourceUrl, f.quote, lookup?.lookedUpAt);
        if (c) return c;
      }
      const door = shippedRecordFor(project.state, project.utility)?.filingDoor;
      if (door && res.portalUrl && door.url === res.portalUrl) return cite(door.sourceUrl, door.quote, door.fetchedAt);
      return undefined;
    }
    if (res.basis === "cited" && res.portalUrl) {
      for (const p of permitProcessFor(project)?.permits ?? []) {
        if (s(p.portalUrl?.value) === res.portalUrl) { const c = cite(p.portalUrl.sourceUrl, p.portalUrl.quote); if (c) return c; }
      }
    }
    if (res.basis === "profile") {
      const raw = (findAhjProcessProfile(project) as unknown as { citations?: unknown } | null)?.citations;
      for (const c of Array.isArray(raw) ? raw as Array<Record<string, unknown>> : []) {
        if (s(c?.field) !== "submissionMethod") continue;
        const got = cite(c.sourceUrl, c.quote, c.fetchedAt);
        if (got) return got;
      }
    }
  } catch { /* display only: a failed read shows no citation */ }
  return undefined;
}

/**
 * WHERE THIS TRACK IS FILED, and how that is known. A portal / "no portal, paper" / record type
 * the per-job lookup FOUND reaches the card (new-AHJ e2e: Iowa City's EnerGov URL and Waltham's
 * "paper drop-off" were found, and the tracks still said "Unknown — verify"). Order: the lookup
 * (cited) → the AHJ's hand-written / seeded profile → the AHJ's knowledge-base row (a person's
 * verified row, else research — said as such) → unknown.
 */
function channelResolution(db: AppDb | null, track: SubmittalTrackType, project: ProjectRecord): { channel: string; basis: string; portalUrl: string; filedWithPermit?: boolean; citation?: { sourceUrl: string; quote: string; fetchedAt?: string } } {
  if (track === "nem") {
    const u = utilityTrackPresentation(db, project);
    return { channel: `${u.channel}${utilityFeesAndReviewSentence(db, project)}`, basis: u.basis, portalUrl: u.portalUrl, ...(u.filedWithPermit ? { filedWithPermit: true } : {}) };
  }
  // ANOTHER COUNTER OF THE SAME AHJ (worker-trackissuer): the AHJ's page says its electrical permit is
  // filed somewhere other than its building permit ("purchased separately at City Hall"). This track's
  // door is that counter, as the page words it — never the AHJ's own door, not even one a person
  // verified for the AHJ (they verified where the building permit files), and no URL: it starts
  // unknown, so the gate (personVerifiedFilingDoor) never finds a verified door here.
  const counter = separateCounterFor(project, track);
  if (counter) {
    return {
      channel: `${counter.value} — a separate counter from ${String(project.ahj ?? "").trim() || "the AHJ"}'s building permit (from the AHJ's own page, quoted — verify)`,
      basis: "profile",
      portalUrl: "",
      citation: { sourceUrl: counter.sourceUrl, quote: counter.quote.slice(0, 400), ...(counter.fetchedAt ? { fetchedAt: counter.fetchedAt } : {}) },
    };
  }
  // THE LABEL IS THE RESOLVED PORTAL'S HOST (portal-truth D4, permitProcess.permitChannelLabel):
  // "Oregon ePermitting (Accela)" only on the statewide host; an AHJ's own Accela tenant is
  // "Accela Citizen Access (<AHJ>'s own portal)"; anything else keeps "Online portal".
  const labelFor = (url: string) => permitChannelLabel(project.state, project.ahj, url) ?? "Online portal";
  // WHOSE ANSWER IT IS (#59). On a track view (projectForTrack: another agency issues this permit —
  // New Mexico CID for Valencia County) every answer below is the ISSUER's: the lookup was run for it
  // and the site to verify on is its own. Saying "the AHJ site" sent the operator to the county.
  const issuerName = project.trackView ? String(project.ahj ?? "").trim() : "";
  const lookupFor = issuerName ? `per-job lookup for ${issuerName}` : "per-job lookup";
  const site = issuerName ? `the ${issuerName} site` : "the AHJ site";
  // The project AHJ's own lookup can answer for the issuer (its permit cites the issuer — the Marion
  // case, permitAnswerForTrackFrom): that is the AHJ's lookup, NAMING the issuer, not the issuer's.
  const projectAhjName = String(project.trackView?.projectAhj ?? "").trim();
  const foundLookupFor = (from: "issuer" | "project") =>
    issuerName && from === "project" && projectAhjName ? `per-job lookup for ${projectAhjName}, naming ${issuerName}` : lookupFor;
  // A PERSON'S VERIFIED PORTAL FOR THIS AHJ OUTRANKS every derived answer (hard rule 3 — the same
  // precedence the stage's fitUrl gives it). Corvallis's card read "Oregon ePermitting (Accela)"
  // beside a verified row naming the city's own tenant.
  const verifiedUrl = verifiedAhjPortalUrl(db, project, track);
  if (verifiedUrl) {
    return { channel: `${labelFor(verifiedUrl)}: ${verifiedUrl} (verified by a person)`, basis: "verified", portalUrl: verifiedUrl };
  }
  const found = lookedUpPermitPortal(project, track);
  if (found) {
    return {
      channel: `${labelFor(found.url)}: ${found.url}${found.recordType ? ` — record type "${found.recordType}"` : ""} (${foundLookupFor(found.from)}, cited: ${found.sourceUrl})`,
      basis: "cited",
      portalUrl: found.url,
    };
  }
  // The lookup looked and found NO online portal (its words, e.g. "applications must be dropped
  // off in person"): that is a finding, shown as one — not a cited quote, so "verify".
  const noPortal = (permitProcessFor(project)?.permits ?? [])
    .map((p) => (p.portalUrl?.value ? "" : s(p.portalUrl?.notFound).trim()))
    // Negations of an online filing only — "only paper application PDFs found" is a search
    // report, not a statement that there is no portal.
    .find((nf) => /\bno online (?:application )?portal\b|\bno (?:application )?portal (?:exists|is available|available)\b|\bdoes not (?:have|offer|use) an? (?:online )?(?:application )?portal\b|\bnot (?:accepted|available|submitted) online\b|\bno online (?:application|submission|filing)\b|\b(?:must|are to) be (?:dropped off|submitted in[- ]person|mailed)\b|\bin[- ]person (?:only|drop[- ]?off|submittal)\b|\bdrop[- ]off only\b/i.test(nf));
  if (noPortal) {
    return { channel: `No online application portal found — ${noPortal.slice(0, 200)} (${lookupFor}; verify on ${site})`, basis: "researched", portalUrl: "" };
  }
  // THE STATEWIDE PORTAL, ONLY ON EVIDENCE (portal-truth D1) — the same decision the stage makes, so
  // the card and the stage can never disagree. Withheld → the card falls through to what is known.
  const statewide = statewideDecisionFor(db, project, track);
  if (statewide && statewide.url !== null && trackSafeUrl(track, statewide.url)) {
    const cited = statewide.basis.origin === "lookup";
    return {
      channel: `${labelFor(statewide.url)}: ${statewide.url} (${cited ? `${lookupFor}, cited: ${statewide.basis.sourceUrl}` : `${String(statewide.basis.quote).slice(0, 160)} — verify`})`,
      basis: cited ? "cited" : "profile",
      portalUrl: statewide.url,
    };
  }
  const profile = findApplicationProfile(project);
  const method = describePermitType(profile).submissionMethod || "";
  if (method && !/^\s*unknown/i.test(method)) {
    const seeded = profile.id.startsWith("process-");
    return { channel: seeded ? `${method} (seeded AHJ profile — verify)` : method, basis: "profile", portalUrl: "" };
  }
  const kb = kbAhjRow(db, project);
  if (kb) {
    const verified = s(kb.verified_at).trim() !== "";
    const url = s(kb.portal_url).trim();
    // A statewide URL on a row, for an AHJ whose evidence says it files elsewhere, is not shown as
    // its portal — the stage refuses it too (statewideUrlRefusal, the one predicate; D1).
    const safeUrl = url && trackSafeUrl(track, url) && !isInformationalPageUrl(url)
      && (verified || !statewideUrlRefusal(db, project, track, url, statewide)) ? url : "";
    // A resolved URL is labelled by its host; the row's own words (which, on a learned row, can be
    // the generic fallback's "Oregon ePermitting") never earn the statewide label (D4).
    const words = s(kb.submission_method).trim() || s(kb.portal_name).trim();
    const how = safeUrl ? (permitChannelLabel(project.state, project.ahj, safeUrl) ?? (words || "Online portal"))
      : isStatewideClaimWithoutUrl(project.state, words) ? "" : words;
    if (safeUrl || how) {
      return {
        channel: `${how || "Online portal"}${safeUrl ? `: ${safeUrl}` : ""} (${verified ? "verified by a person" : `researched — verify on ${site}`})`,
        basis: verified ? "verified" : "researched",
        portalUrl: safeUrl,
      };
    }
  }
  return { channel: `Unknown — verify on ${site}`, basis: "unknown", portalUrl: "" };
}

/**
 * THE FILING DOOR A NAMED PERSON VERIFIED FOR THIS TRACK, or null. The same answer the track card
 * shows as "verified by a person" (channelResolution basis "verified" with a portal URL: a person's
 * verified knowledge-base row for the AHJ / utility, or the utility filing lookup a named person
 * verified); every other basis (cited, seeded profile, shipped door, researched, known, unknown) is
 * null, and so is a verified "filed inside the permit application" (it names no portal). Read by
 * the final-submit gate (repository.automaticSubmitRefusals): automation clicks a final submit only
 * on this door. `trackProject` is the track's own view (permitProcess.projectForTrack: the issuer
 * for a permit track, the project for NEM). Reads only; a failed read is null (the gate refuses).
 */
export function personVerifiedFilingDoor(db: AppDb, track: SubmittalTrackType, trackProject: ProjectRecord): { url: string } | null {
  try {
    const res = channelResolution(db, track, trackProject);
    const url = s(res.portalUrl).trim();
    return res.basis === "verified" && /^https?:\/\//i.test(url) && !res.filedWithPermit ? { url } : null;
  } catch {
    return null;
  }
}

/** HOW THIS TRACK IS FILED, AS A KIND (operator 09-28: "City of Waltham only does in-person permit
 *  submission ... ensure they're bold enough to know, same with email submissions as it will require
 *  us to go outside of the submission tool"). ONE answer, read from the channel resolution: a portal
 *  URL on file is a portal; otherwise the channel's own words decide in-person / email / mail; else
 *  unknown. "offTool" = a person must deliver the packet outside this tool. */
export type TrackChannelKind = "portal" | "in_person" | "email" | "mail" | "with_permit" | "unknown";
export function channelKindOf(res: { channel: string; portalUrl: string; filedWithPermit?: boolean }): TrackChannelKind {
  // #664: a person VERIFIED that this NEM application rides in the AHJ permit application — read off
  // the resolution's flag (nemFiledWithPermit), never off the sentence's words.
  if (res.filedWithPermit) return "with_permit";
  if (res.portalUrl) return "portal";
  const t = String(res.channel || "");
  // A guess is not a finding: "unknown — likely in-person ..." / "not yet identified" stay unknown.
  if (/^\s*unknown\b/i.test(t) || /\bnot yet identified\b/i.test(t)) return "unknown";
  // A portal named or linked (a URL, a platform name, "portal", "online") and not negated is a portal —
  // "Oregon ePermitting (Accela)", "PowerClerk", a Tyler EnerGov self-service link, "Portland DevHub".
  const negated = /\bno online\b|\bno (?:application )?portal\b|\bnot (?:online|through a portal)\b/i.test(t);
  // AN IN-PERSON CLAUSE WINS (leak sweep, 2026-09-28): Bernalillo County's seeded method reads "BPA: In
  // person EPA: Bernalillo County accela" — the building permit is filed at the counter, and the
  // platform word further along made the whole track read "portal", so no in-person banner showed.
  // Tested before the platform words; a negated clause ("no in-person submittals") is not one.
  const inPerson = /\bin[\s-]?person\b|\bdrop(?:ped)?[\s-]?off\b|\bover[\s-]the[\s-]counter\b|\bat the counter\b|\bwalk[\s-]?in\b|\bpaper (?:application|submi\w*|drop)/i;
  // READ CLAUSE BY CLAUSE (forms skeptic note 1): an in-person clause that REFUSES in-person ("In-person
  // submittals are not accepted; apply online", "Paper applications are no longer accepted — apply
  // online", "the permit counter is closed") is not an in-person channel at all; one that ALLOWS it
  // beside another channel ("Apply online; in-person drop off also accepted") does not outrank the
  // portal — it is only the fallback when no portal is named.
  const clauses = t.split(/[;.\n|]+|\s[—–-]\s/).map((c) => c.trim()).filter(Boolean);
  const refusesInPerson = (c: string): boolean => /\bnot\s+(?:be\s+)?accepted\b|\bno\s+longer\b|\bclosed\b|\b(?:no|not)\s+(?:accepted\s+)?(?:in[\s-]?person|walk[\s-]?in|drop[\s-]?off)\b/i.test(c);
  const inPersonClauses = clauses.filter((c) => inPerson.test(c) && !refusesInPerson(c));
  if (inPersonClauses.some((c) => !/\balso\s+accepted\b/i.test(c))) return "in_person";
  // "online" only as FILING online — Waltham's "permit fees payable online" is paying, not filing.
  if (!negated && (/https?:\/\//i.test(t) || /\b(?:portal|accela|e-?\s?permitting|energov|powerclerk|devhub|iworq|citizenserve|etrakit|opengov|self[\s-]?service)\b/i.test(t)
    || /\bonline (?:application|submi\w*|filing|permit(?:ting)? (?:system|application))\b|\b(?:apply|submit(?:ted)?|file[ds]?) online\b/i.test(t))) return "portal";
  if (inPersonClauses.length) return "in_person";
  if (/\be-?mail(?:ed|ing)?\b|\b[\w.+-]+@[\w-]+\.[\w.-]+\b/i.test(t)) return "email";
  if (/\b(?:by|via|through the) (?:us )?(?:postal )?mail\b|\bmail(?:ed)? to\b|\bpostal\b/i.test(t)) return "mail";
  return "unknown";
}

/** A tracking target's portal_name: the found portal's host, else the channel without its
 *  evidence parenthetical — a name, not the card's sentence. */
function targetPortalName(track: SubmittalTrackType, project: ProjectRecord, db: AppDb | null): string {
  const r = channelResolution(db, track, project);
  return r.portalUrl ? portalHostOf(r.portalUrl) : r.channel.replace(/s*([^)]*)s*$/, "");
}

function channelFor(track: SubmittalTrackType, project: ProjectRecord, db: AppDb | null = null): string {
  return channelResolution(db, track, project).channel;
}

/**
 * The permit_type values (on submissions and permit_check_targets) that belong to one track.
 *
 *  - combo / permit are one filing: legacy rows created before per-track support carry
 *    permit_type 'permit', and the trackless stage still records its run that way.
 *  - building / structural are one trade. The fee layer, the discipline recipes and the
 *    operator's own target tags say "structural"; the track says "building" (clientPortal's
 *    trackLabel already names both "Building permit"). Unfolded, a project whose building
 *    permit was tagged 'structural' read "building: not started" forever and could never hand
 *    off — and handoff_ready cannot be set by hand.
 */
export function trackPermitTypes(track: SubmittalTrackType): string[] {
  if (track === "combo" || track === "permit") return ["combo", "permit"];
  if (track === "building") return ["building", "structural"];
  return [track];
}

/**
 * Does this ONE reading finish this track, on this kind of target? The outcome half of
 * isTrackDone below (which also reads the target's history and the project's other targets).
 *
 *  - an AHJ permit track is done at `issued` — NOT `ready_for_issue`, which is "approved, pay
 *    the issuance fee": a person still owes the jurisdiction money and there is no permit card.
 *  - the NEM track is done at `nem_approved`.
 *  - an outcome counts ONLY on a target of its own kind. A utility target whose text happened
 *    to classify as "issued", or a permit target reading "nem_approved", has not finished that
 *    track — the same rule updateProjectForPermitOutcome applies before it writes a status.
 *
 * `targetKind` is the target's KIND — trackKind(target_type, permit_type), the ONE answer — never
 * raw target_type: a legacy row typed '' or 'permit' beside permit_type 'nem' is the NEM filing
 * the writer classifies it as, and its approval must finish the NEM track (not stay "in review").
 */
export function outcomeFinishesTrack(track: SubmittalTrackType, outcome: PermitCheckOutcome | string | null, targetKind: string): boolean {
  // isNemApprovalOutcome: the ONE "is this NEM target approved" predicate (permitMonitor.ts).
  if (track === "nem") return targetKind === "nem" && isNemApprovalOutcome(outcome);
  return targetKind === "permit" && outcome === "issued";
}

/** The target row's kind — trackKind, the ONE answer (never raw target_type). */
function kindOf(target: Row): "permit" | "nem" {
  return trackKind(s(target.target_type), s(target.permit_type));
}

/**
 * Has this one tracking target FINISHED the track? Its newest reading is not the whole answer.
 *
 * The monitor polls a target forever, and after issuance the jurisdiction's text moves on:
 * "Record Status: Finaled", "Status: Closed", "Status: Complete" classify needs_human_review,
 * "Final Approved" reviewed_by_ahj, "Inspections in progress" waiting. Judged on latest_outcome
 * alone, a FINALED permit read "not done" and the project could never hand off. So: the target
 * is done when it has EVER read the track's done outcome and no correction was read AFTER that
 * (a correction after issuance re-opens the filing; the same target reading issued again after
 * the correction closes it). ready_for_issue is still not done — it never is.
 *
 * Only readings that changed something are rows in permit_status_checks (shouldRecordStatusCheck),
 * and an issued / correction transition always is one. created_at ties (same millisecond) break
 * on rowid, i.e. insertion order.
 */
function targetFinishedTrack(db: AppDb, track: SubmittalTrackType, target: Row): boolean {
  const done = track === "nem" ? NEM_APPROVAL_OUTCOME : "issued";
  if (!outcomeFinishesTrack(track, done, kindOf(target))) return false; // wrong kind of target
  const latest = s(target.latest_outcome);
  if (latest === "correction_flagged") return false;
  if (latest === done) return true;
  const last = db.get<Row>(
    `SELECT outcome FROM permit_status_checks
      WHERE target_id = ? AND outcome IN (?, 'correction_flagged')
      ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    [s(target.id), done],
  );
  return s(last?.outcome) === done;
}

/**
 * Which active tracking targets speak for one track.
 *
 *  - `own`: the newest-updated target TAGGED with this track's permit_type family.
 *  - otherwise the POOL: active targets of this track's kind (permit / nem) that are tagged to
 *    NO track in `required` — untagged ones (the dashboard's add-target form sends no
 *    permitType, so they carry ''), and ones tagged to a track this project does not require
 *    (a 'building' tag on a combo project). `poolDemand` is how many required tracks of this
 *    kind have no tagged target of their own and so draw on the pool.
 */
function trackTargets(db: AppDb, projectId: string, track: SubmittalTrackType, required: readonly SubmittalTrackType[]): { own: Row | null; pool: Row[]; poolDemand: number } {
  const active = db.query<Row>(
    "SELECT * FROM permit_check_targets WHERE project_id = ? AND active = 1 ORDER BY updated_at DESC, created_at DESC",
    [projectId],
  );
  const tagged = (t: SubmittalTrackType): Row | null => active.find((r) => trackPermitTypes(t).includes(s(r.permit_type))) ?? null;
  const own = tagged(track);
  const kind = targetTypeFor(track);
  const claimed = new Set([...required, track].flatMap(trackPermitTypes));
  const pool = active.filter((r) => kindOf(r) === kind && !claimed.has(s(r.permit_type)));
  const poolDemand = [...new Set([...required, track])].filter((t) => targetTypeFor(t) === kind && !tagged(t)).length;
  return { own, pool, poolDemand };
}

/**
 * IS THIS TRACK DONE? The ONE answer — read by the tracks panel (getSubmittalTracks) and by the
 * installer handoff (repository.handoffBlockers → triggerHandoffIfReady). Two readers that
 * answered it differently let the panel say "1/3 issued" while the project handed off.
 *
 *  - A track with its own tagged target is judged by that target (targetFinishedTrack: ever
 *    issued / approved on its own kind of target, no correction since).
 *  - A track with none draws on the pool (trackTargets). ONE UNATTRIBUTED TARGET NEVER FINISHES
 *    TWO TRACKS: the pool finishes the tracks that draw on it only when it holds at least one
 *    target per such track AND every target in it is finished. Before this, on a multi-permit
 *    project the '' fallback resolved building AND electrical to the same newest-polled target,
 *    so the electrical permit's "issued" handed off a project whose building permit was still in
 *    plan review. We cannot tell which unattributed filing is which, so none may be unfinished.
 *
 * `required` is the full list of tracks being judged together (it decides which tags are
 * claimed and how many tracks draw on the pool).
 */
export function isTrackDone(db: AppDb, projectId: string, track: SubmittalTrackType, required: readonly SubmittalTrackType[]): boolean {
  const { own, pool, poolDemand } = trackTargets(db, projectId, track, required);
  if (own) return targetFinishedTrack(db, track, own);
  if (pool.length === 0 || pool.length < poolDemand) return false;
  return pool.every((r) => targetFinishedTrack(db, track, r));
}

/** IS A FEE DUE ON THIS TRACK? (#576 item 4) The reading that asks for it, or null — the same
 *  answer nextStep's fee_due gives (feeDue.ts: own target or the kind's unclaimed pool, and no Paid
 *  since the reading). A read. */
export function trackFeeDue(db: AppDb, projectId: string, track: SubmittalTrackType, required: readonly SubmittalTrackType[]): FeeDueReading | null {
  const claimed = new Set([...required, track].flatMap(trackPermitTypes));
  return trackFeeDueFrom(
    feeDueReadings(db, [projectId]).get(projectId) ?? [],
    feePaidMarks(db, [projectId]).get(projectId) ?? [],
    track,
    trackPermitTypes(track),
    targetTypeFor(track),
    claimed,
  );
}

/**
 * A FILING ON RECORD FOR THIS TRACK — the duplicate guard's three readings (A3), moved here from
 * prepareSubmission so the route, the job and the card ask one question: a person captured it
 * (submissions 'submitted'), automation clicked the final submit whatever the run row ended up
 * saying (a 'submitted_unconfirmed' submission, a run whose result reports the click), a person's
 * submit the run SAW from its driven review window (#378's "filed" verdict: the review step reports
 * humanSubmittedInReviewWindow / humanClick.verdict "filed" while the run itself ends
 * awaiting_human_submit, its number saved only when read confidently — #682 review), or a
 * portal.auto_submitted audit row for the track. By track family (trackPermitTypes). A read.
 */
export function trackFilingOnRecord(db: AppDb, projectId: string, track: SubmittalTrackType | string): Record<string, unknown> | null {
  const family = trackPermitTypes(track as SubmittalTrackType);
  const ph = family.map(() => "?").join(", ");
  return db.get<Row>(
    `SELECT permit_number, application_number, submitted_at, status AS via FROM submissions
      WHERE project_id = ? AND permit_type IN (${ph})
        AND (status IN ('submitted', 'submitted_unconfirmed')
          -- a fee stop AFTER the approved click (#576): submitted_at is stamped only on a click
          OR (status = 'awaiting_payment' AND submitted_at IS NOT NULL)
          -- a two-stage filing's application, made on the first portal (#28): never staged again
          OR status = 'awaiting_second_stage')
      ORDER BY submitted_at DESC LIMIT 1`,
    [projectId, ...family],
  ) ?? db.get<Row>(
    `SELECT '' AS permit_number, '' AS application_number, started_at AS submitted_at, 'automation_click' AS via FROM portal_runs
      WHERE project_id = ? AND permit_type IN (${ph})
        AND (status IN ('submitted', 'submitted_unconfirmed')
          OR json_extract(result_json, '$.finalSubmitClicked') = 1
          OR json_extract(result_json, '$.finalSubmitClickedByAutomation') = 1)
      ORDER BY started_at DESC LIMIT 1`,
    [projectId, ...family],
  ) ?? db.get<Row>(
    // A PERSON'S SUBMIT THE RUN SAW (#378 "filed"): read off the run's own report, in any step's data or
    // at the top. Unparseable JSON reads as no report here (json_valid), never as a read error.
    `SELECT '' AS permit_number, '' AS application_number, started_at AS submitted_at, '${HUMAN_REVIEW_WINDOW_VIA}' AS via FROM portal_runs
      WHERE project_id = ? AND permit_type IN (${ph}) AND ${HUMAN_REVIEW_WINDOW_FILED_SQL}
      ORDER BY started_at DESC LIMIT 1`,
    [projectId, ...family],
  ) ?? db.get<Row>(
    `SELECT '' AS permit_number, '' AS application_number, created_at AS submitted_at, 'automation_click' AS via FROM audit_logs
      WHERE project_id = ? AND action = 'portal.auto_submitted'
        AND COALESCE(json_extract(details, '$.track'), 'permit') IN (${ph})
      ORDER BY created_at DESC LIMIT 1`,
    [projectId, ...family],
  );
}

/** PAID ON ANY FILED TRACK (2026-12-01 "finish buttons"): may a person record a fee they paid on this
 *  track although nothing waits on a payment? Yes once a filing is on record for it
 *  (trackFilingOnRecord, the duplicate guard's one answer). It only RECORDS a person's payment —
 *  automation never pays (rule 1). The track card and markTrackPaid ask this one question. A read. */
export function trackPaidAfterFiling(db: AppDb, projectId: string, track: SubmittalTrackType): boolean {
  const filing = trackFilingOnRecord(db, projectId, track);
  // A TWO-STAGE application whose plans are still owed (#28) is not filed yet: its doors stay shut,
  // a second Paid included, until a person marks the upload done.
  return filing != null && String(filing.via ?? "") !== "awaiting_second_stage";
}

/** The via of a person's submit the run saw from its driven review window (#378 "filed", #682 review). */
export const HUMAN_REVIEW_WINDOW_VIA = "person_in_review_window";
/** A portal_runs row whose own report says a person's submit from the review window FILED (#378): in any
 *  step's data or at the top. Unparseable JSON reads as no report (json_valid), never as a read error. */
const HUMAN_REVIEW_WINDOW_FILED_SQL = `(json_valid(result_json)
        AND (json_extract(result_json, '$.humanSubmittedInReviewWindow') = 1
          OR json_extract(result_json, '$.humanClick.verdict') = 'filed'
          OR EXISTS (SELECT 1 FROM json_each(result_json, '$.steps') st
                      WHERE json_extract(st.value, '$.data.humanSubmittedInReviewWindow') = 1
                         OR json_extract(st.value, '$.data.humanClick.verdict') = 'filed')))`;

/** #436 ruling 5 — the filing on record that refuses a Stage of the track, by name. */
export interface TrackSubmittedEvidence {
  track: SubmittalTrackType;
  /** How the filing is on record (trackFilingOnRecord): a person captured it ('submitted'), or
   *  automation clicked the final submit ('submitted_unconfirmed' / 'automation_click'). */
  via: "submitted" | "submitted_unconfirmed" | "automation_click" | "awaiting_second_stage" | typeof HUMAN_REVIEW_WINDOW_VIA;
  /** The filing's number ("" when automation clicked and nothing was captured). */
  number: string;
  at: string | null;
  /** Whether a tracking card follows the track (an active tracking target speaks for it). Said in the
   *  refusal's details; it never decides the refusal. */
  tracked: boolean;
}

/**
 * #436 RULING 5 (owner 2026-11-03: "let a plain Stage run, but BLOCK when the track is already
 * SUBMITTED AND TRACKED"): IS A FILING ON RECORD FOR THIS TRACK? The ONE predicate the Stage route (a
 * 409 before an approval is minted), prepareSubmission (the job, before anything opens) and the track
 * card (the reason beside a held Stage) all read: a filing is on record (trackFilingOnRecord — the
 * submissions record, or automation's click, main's duplicate guard). Tracked or not, a filed track
 * is never staged again (main's guard refused it already; "a filed application is never re-staged").
 *
 * NOT a reason to refuse (#436 fix round 1):
 *   - a number on the track's TRACKING CARD alone. PowerClerk assigns its NEM-xxxxx at DRAFT time, so
 *     a card can hold a draft's own number before anything is filed — it held Stage (and one-click)
 *     on a track nobody had submitted;
 *   - a staged draft awaiting approval (an awaiting_human_submit submission — whose row can hold the
 *     draft's own number: it is never read here). A plain Stage over it runs.
 * A read: writes nothing.
 */
export function trackSubmittedAndTracked(db: AppDb, projectId: string, track: SubmittalTrackType, required: readonly SubmittalTrackType[] = [track]): TrackSubmittedEvidence | null {
  const filed = trackFilingOnRecord(db, projectId, track);
  if (!filed) return null;
  const via = s(filed.via);
  // Tracked: the tracking target that speaks for the track — its own tagged target, or an untagged
  // one only when this is the one track drawing on that pool (isTrackDone's rule).
  const { own, pool, poolDemand } = trackTargets(db, projectId, track, Array.from(new Set([...required, track])));
  return {
    track,
    via: via === "submitted" || via === "submitted_unconfirmed" || via === AWAITING_SECOND_STAGE || via === HUMAN_REVIEW_WINDOW_VIA ? via : "automation_click",
    number: s(filed.permit_number) || s(filed.application_number),
    at: s(filed.submitted_at) || null,
    tracked: Boolean(own) || (poolDemand <= 1 && pool.length > 0),
  };
}

/** The refusal a Stage of a filed track reads (the route's 409, the job's, the card) — main's
 *  duplicate-guard sentence, word for word. */
export function trackSubmittedSentence(e: TrackSubmittedEvidence): string {
  // A two-stage filing (#28): the application exists; what is left is the hand upload, never a Stage.
  if (e.via === AWAITING_SECOND_STAGE) {
    return `The ${e.track} track's application is already made on the portal${e.number ? ` as ${e.number}` : ""}; it is not filed until its plans are uploaded in the second system. `
      + "Staging it again would open a duplicate application with the jurisdiction. Upload the plans by hand and mark the upload done on this card.";
  }
  const when = e.at ? ` on ${e.at.slice(0, 10)}` : "";
  const num = e.number
    || (e.via === HUMAN_REVIEW_WINDOW_VIA
      ? "(no number captured — a person submitted from the review window while the run was finishing; verify on the portal and enter its number with the capture form)"
      : e.via !== "submitted"
      ? "(no number captured — automation clicked the final submit and the portal did not confirm it; verify on the portal)"
      : "(no number captured)");
  return `The ${e.track} track is already filed as ${num}${when}. `
    + "Staging it again would open a duplicate application with the jurisdiction. "
    + "Withdraw the existing filing first if it needs to be replaced.";
}

/** A person's "do not stage this track again" (migration v107; set and cleared in trackHold.ts). */
export interface TrackHold {
  /** The track the person named when they set it (may be a family sibling of the one asked about). */
  track: string;
  reason: string;
  setBy: string;
  setAt: string;
}

/** The kind a track files with: the utility's application, or a permit. */
const holdKind = (track: string): "nem" | "permit" => (track === "nem" ? "nem" : "permit");

/**
 * THE HOLD ON THIS TRACK, or null. A read: writes nothing.
 *  - By FAMILY (trackPermitTypes): a trackless stage records 'permit' while the card says 'combo',
 *    and building/structural are one trade — a hold on one is a hold on the other.
 *  - AN ORPHAN HOLD NEVER VANISHES: a hold on a track the project no longer requires (its permit
 *    structure changed after the hold was set) cannot be told apart from the filing it meant, so it
 *    holds every track of the same kind (permit or utility). An unknown never reads as "clear".
 * `required`: the project's required tracks (requiredTracks); omitted, only the family is read.
 */
export function trackHoldOn(db: AppDb, projectId: string, track: SubmittalTrackType | string, required?: readonly SubmittalTrackType[]): TrackHold | null {
  return pickTrackHold(projectTrackHolds(db, projectId), track, required);
}

/** THE SELECTION trackHoldOn makes, over a project's holds already read (newest first) — pure, so the
 *  batched next-step facts (nextStep.ts, one query for the board) choose exactly as the doors do. */
export function pickTrackHold(holds: readonly TrackHold[], track: SubmittalTrackType | string, required?: readonly SubmittalTrackType[]): TrackHold | null {
  if (!holds.length) return null;
  const family = new Set(trackPermitTypes(track as SubmittalTrackType));
  const requiredFamilies = new Set((required ?? []).flatMap((t) => trackPermitTypes(t)));
  return holds.find((h) => family.has(h.track))
    ?? (required ? holds.find((h) => !requiredFamilies.has(h.track) && holdKind(h.track) === holdKind(String(track))) : undefined)
    ?? null;
}

/** Every hold on the project (a read), newest first — for the trackless stage, which covers them all. */
export function projectTrackHolds(db: AppDb, projectId: string): TrackHold[] {
  return db.query<Row>("SELECT track, reason, set_by, set_at FROM track_holds WHERE project_id = ? ORDER BY set_at DESC", [projectId])
    .map((r) => ({ track: s(r.track), reason: s(r.reason), setBy: s(r.set_by), setAt: s(r.set_at) }));
}

/** The refusal a held track reads at every door, and on its card. Never "stage it again". */
export function trackHoldSentence(track: string, h: TrackHold): string {
  const named = h.track === track ? "" : ` (held as ${h.track})`;
  return `The ${track} track is on hold${named}: do not stage it again. Held by ${h.setBy} on ${h.setAt.slice(0, 10)} — ${h.reason} `
    + "Nothing stages, approves, learns or replays this track until a named person clears the hold on the project page.";
}

export type TrackStagingRefusal =
  | { kind: "held"; track: SubmittalTrackType; sentence: string; hold: TrackHold }
  | { kind: "filed"; track: SubmittalTrackType; sentence: string; filed: TrackSubmittedEvidence };

/**
 * MAY THIS TRACK BE STAGED (or approved, learned, replayed) AGAIN? THE ONE PREDICATE every door asks
 * (process review 2026-12-01: "a filed or held track is never staged again"): the Stage route, the
 * prepare_submission job (so every retry and /api/jobs), Approve & auto-submit, autopilot Segment A and
 * its resume, the learn door, the correction reopen (held only — a correction reopens the filing it
 * corrects), and the track card. Null = it may.
 *  - HELD: a person set "do not stage again" on it (trackHoldOn — family, orphan holds included).
 *  - FILED: a filing is on record for it (trackSubmittedAndTracked — main's duplicate guard).
 * Held is read first: a held, filed track says who held it and why. A read: writes nothing.
 */
export function trackStagingRefusal(db: AppDb, projectId: string, track: SubmittalTrackType, required: readonly SubmittalTrackType[] = [track]): TrackStagingRefusal | null {
  const hold = trackHoldOn(db, projectId, track, required);
  if (hold) return { kind: "held", track, sentence: trackHoldSentence(track, hold), hold };
  const filed = trackSubmittedAndTracked(db, projectId, track, required);
  if (filed) return { kind: "filed", track, sentence: trackSubmittedSentence(filed), filed };
  return null;
}

/** The 409's details for a refusal (route, job, approval, learn): what it is and whose. */
export function trackStagingRefusalDetails(r: TrackStagingRefusal): Record<string, unknown> {
  return r.kind === "held"
    ? { track: r.track, trackHeld: true, heldBy: r.hold.setBy, heldAt: r.hold.setAt, holdReason: r.hold.reason, heldTrack: r.hold.track }
    : { track: r.track, submittedAndTracked: r.filed.via, number: r.filed.number, tracked: r.filed.tracked, submittedAt: r.filed.at };
}

/** A TRACKLESS stage (the legacy combined Stage, a trackless autopilot) covers every track, so ANY hold
 *  on the project refuses it — the hold's own sentence, by the one predicate's words. Null when none. */
export function trackFootprintHoldRefusal(db: AppDb, projectId: string): TrackStagingRefusal | null {
  const hold = projectTrackHolds(db, projectId)[0];
  if (!hold) return null;
  const track = hold.track as SubmittalTrackType;
  return { kind: "held", track, sentence: trackHoldSentence(track, hold), hold };
}

/** Throws the one 409 when the track may not be staged again (trackStagingRefusal). */
export function assertTrackMayStage(db: AppDb, projectId: string, track: SubmittalTrackType, required: readonly SubmittalTrackType[] = [track]): void {
  const r = trackStagingRefusal(db, projectId, track, required);
  if (r) throw new HttpError(409, r.sentence, trackStagingRefusalDetails(r));
}

/**
 * #682 (owner ruling 2026-12-07: "We should only have this issue if it's submitted so it doesn't do it
 * again"; "drafts don't matter") — IS A TRACK OF THIS SIDE FILED ON ITS PORTAL? The ONE track answer
 * the information-page passes ask before a run of this project goes through a verified page (backend
 * infoPages.infoPageFiledOnPortalReasons: the learn's hand-out, the automatic pass of a learn AND of a
 * replay, and the admission). Each sentence is one filing on record; empty = nothing filed. An earlier
 * UNFINISHED run (a stopped learn, a passed information page, an open or staged draft, a paused or
 * interrupted stage) is never a reason here.
 *
 *   - a filing on record for a track of this side (trackSubmittedAndTracked, the Stage door's own
 *     predicate: a person's recorded submit, automation's final-submit click, a two-stage filing's
 *     application, a fee stop after the approved click). Side "utility" = the NEM track; side "ahj" =
 *     every other track, plus every permit type this project's submissions or runs carry that no
 *     track names (an unknown tag still counts: a filing is never missed because its tag is new);
 *   - HELD: an application of this side waiting on payment (a submission or a run at
 *     awaiting_payment; the Stage door refuses it too, it sits on the portal at its pay step).
 *   - HELD BY A PERSON (#410): a person's "do not stage again" hold on a track of this side
 *     (projectTrackHolds, read by kind so an orphan hold still counts) — the hold half of
 *     trackStagingRefusal, in this one place.
 * A read error THROWS (the caller refuses: an unknown never reassures). A read: writes nothing.
 */
export function sideFiledOnPortal(db: AppDb, projectId: string, side: "ahj" | "utility"): string[] {
  const out = new Set<string>();
  const nem = side === "utility";
  const onSide = (permitType: unknown): boolean => (s(permitType) === "nem") === nem;
  const tracks = new Set<string>(SUBMITTAL_TRACK_TYPES.filter((t) => (t === "nem") === nem));
  const known = new Set(Array.from(tracks).flatMap((t) => trackPermitTypes(t as SubmittalTrackType)));
  for (const r of db.query<Row>(
    "SELECT permit_type FROM submissions WHERE project_id = ? UNION SELECT permit_type FROM portal_runs WHERE project_id = ?",
    [projectId, projectId])) {
    if (s(r.permit_type) && onSide(r.permit_type) && !known.has(s(r.permit_type))) tracks.add(s(r.permit_type));
  }
  for (const t of tracks) {
    const e = trackSubmittedAndTracked(db, projectId, t as SubmittalTrackType);
    if (e) out.add(trackSubmittedSentence(e));
  }
  for (const r of db.query<Row>(
    "SELECT permit_type FROM submissions WHERE project_id = ? AND status = 'awaiting_payment' UNION ALL SELECT permit_type FROM portal_runs WHERE project_id = ? AND status = 'awaiting_payment'",
    [projectId, projectId])) {
    if (onSide(r.permit_type)) { out.add(`The ${s(r.permit_type) || "permit"} track's application is waiting on payment on the portal; it is never staged again.`); break; }
  }
  // HELD BY A PERSON (#410): a "do not stage again" hold on a track of this side. A hold is read by
  // kind (holdKind), so an orphan hold on a track the project no longer requires still counts.
  for (const h of projectTrackHolds(db, projectId)) {
    if ((holdKind(h.track) === "nem") === nem) { out.add(trackHoldSentence(h.track, h)); break; }
  }
  // HELD: AN APPROVED RUN THAT WAS INTERRUPTED (#682 review). The submit gate cleared this run to click
  // the final submit (portal.auto_submit_allowed names its runId) and its process died before an
  // outcome was written ('interrupted'): it may have filed, and nothing above can tell. Unknown is never
  // free. ('running' is not read here: a live run is the admission's in-flight refusal, and the
  // staging self-seed learn runs under its own approved row.)
  for (const r of db.query<Row>(
    `SELECT r.permit_type FROM portal_runs r
      WHERE r.project_id = ? AND r.status = 'interrupted'
        AND EXISTS (SELECT 1 FROM audit_logs a WHERE a.project_id = r.project_id AND a.action = 'portal.auto_submit_allowed'
                     AND json_valid(a.details) AND json_extract(a.details, '$.runId') = r.id)`,
    [projectId])) {
    if (onSide(r.permit_type)) { out.add(`A run of the ${s(r.permit_type) || "permit"} track cleared to click the final submit was interrupted before its outcome was recorded; it may have filed. Check the portal before another run passes this portal's pages.`); break; }
  }
  // AN UNTAGGED ROW (permit_type NULL or blank — a legacy row) is on the permit side; trackFilingOnRecord's
  // IN (...) never matches NULL, so its filing readings are asked here, the same ones.
  if (!nem) {
    const untagged = db.get<Row>(
      `SELECT 1 AS hit FROM submissions WHERE project_id = ? AND COALESCE(permit_type, '') = ''
          AND (status IN ('submitted', 'submitted_unconfirmed', 'awaiting_second_stage') OR (status = 'awaiting_payment' AND submitted_at IS NOT NULL))
       UNION ALL
       SELECT 1 AS hit FROM portal_runs WHERE project_id = ? AND COALESCE(permit_type, '') = ''
          AND (status IN ('submitted', 'submitted_unconfirmed')
            OR json_extract(result_json, '$.finalSubmitClicked') = 1
            OR json_extract(result_json, '$.finalSubmitClickedByAutomation') = 1
            OR ${HUMAN_REVIEW_WINDOW_FILED_SQL})
       LIMIT 1`,
      [projectId, projectId]);
    if (untagged) out.add("An untagged filing of this project is on record on the permit side; it is never staged again.");
  }
  return Array.from(out);
}

/** Does this track have a TRACKED filing — its own tagged target, or pool targets it draws on?
 *  (A required track with none is unknown, not "in review": nobody has told us it was filed.) */
export function trackHasFiling(db: AppDb, projectId: string, track: SubmittalTrackType, required: readonly SubmittalTrackType[]): boolean {
  const { own, pool } = trackTargets(db, projectId, track, required);
  return Boolean(own) || pool.length > 0;
}

// PermitCheckOutcome → track status. Issued-family wins; corrections surface next.
//
// ready_for_issue is NOT issued. It is the AHJ saying "approved, pay the issuance fee" — the
// project reads fees-due at the same moment, and folding it into "issued" made this track read
// "Permit issued / Done", count toward "N/M issued" and drop out of `outstanding` while the
// permit could not yet be downloaded and a person still had to pay.
//
// "issued" is decided by isTrackDone BEFORE this runs (deriveStatus); here an issued-family
// newest reading that isTrackDone did not accept — the wrong kind of target, or one pooled
// target that cannot finish two tracks — is a filing still under review, not a finished track.
function statusFromOutcome(outcome: PermitCheckOutcome | null): SubmittalTrackStatus | null {
  // The NEM approval (isNemApprovalOutcome) sits with "issued" here on purpose: done is decided
  // by isTrackDone above, so an approval that did not finish the track is a filing in review.
  if (isNemApprovalOutcome(outcome)) return "in_review";
  switch (outcome) {
    case "issued":
      return "in_review";
    case "ready_for_issue":
      return "ready_for_issue";
    case "correction_flagged":
      return "correction";
    case "reviewed_by_ahj":
    case "waiting":
      return "in_review";
    default:
      return null;
  }
}

interface TrackState {
  submissionStatus: string | null;
  submittedAt: string | null;
  applicationNumber: string;
  permitNumber: string;
  confirmationNumber: string;
  trackingUrl: string;
  outcome: PermitCheckOutcome | null;
  statusLabel: string;
  lastCheckedAt: string | null;
  /** The target's newest check that read nothing, while no later reading superseded it (#173). */
  lastUnreadable: LastUnreadableCheck | null;
  /** isTrackDone's verdict for this track (the ONE "is this track done" rule). */
  done: boolean;
}

// Read the latest submission + tracking target for one track. Legacy rows created
// before per-track support carry permit_type='permit'; fold those into the combo/
// permit track so existing projects still show their submission status (trackPermitTypes).
function readTrackState(db: AppDb, projectId: string, track: SubmittalTrackType, required: readonly SubmittalTrackType[]): TrackState {
  const permitTypes = trackPermitTypes(track);
  const placeholders = permitTypes.map(() => "?").join(",");

  const submission = db.get<Row>(
    `SELECT * FROM submissions
      WHERE project_id = ? AND permit_type IN (${placeholders})
      ORDER BY created_at DESC LIMIT 1`,
    [projectId, ...permitTypes],
  );

  // Tracking target: the one tagged with this track, else the newest of the pool (untagged,
  // or tagged to a track this project does not require) — the same resolution isTrackDone
  // judges, so what the panel shows is the target the verdict came from.
  const { own, pool } = trackTargets(db, projectId, track, required);
  const target = own ?? pool[0] ?? null;

  return {
    submissionStatus: submission ? s(submission.status) : null,
    submittedAt: submission && submission.submitted_at != null ? s(submission.submitted_at) : null,
    applicationNumber: s(submission?.application_number) || s(target?.application_number),
    permitNumber: s(submission?.permit_number) || s(target?.permit_number),
    confirmationNumber: s(submission?.confirmation_number),
    trackingUrl: s(target?.tracking_url),
    outcome: target?.latest_outcome ? (s(target.latest_outcome) as PermitCheckOutcome) : null,
    statusLabel: s(target?.latest_status_label),
    lastCheckedAt: target?.last_checked_at != null ? s(target.last_checked_at) : null,
    // The SAME target the card's status came from, so "read nothing" is never another filing's.
    lastUnreadable: target ? lastUnreadableByTarget(db, projectId, projectSecretValuesById(db, projectId)).get(s(target.id)) ?? null : null,
    done: isTrackDone(db, projectId, track, required),
  };
}

/**
 * The tracks among `tracks` that are NOT done, judged together (they are the `required` list
 * isTrackDone attributes targets against). Empty means every one is done.
 */
export function unfinishedTracks(db: AppDb, projectId: string, tracks: readonly SubmittalTrackType[]): SubmittalTrackType[] {
  return tracks.filter((t) => !isTrackDone(db, projectId, t, tracks));
}

/**
 * On a MULTI-PERMIT project (more than one permit track among `tracks`): active PERMIT targets
 * attributed to none of them (untagged, or tagged to a track the project does not require) that
 * have not finished — judged by the same targetFinishedTrack rule. isTrackDone consults that pool
 * only when a track has no target of its own; this catches the rest: every permit track tagged
 * and issued, plus an unattributed permit the monitor is still polling in review (an MPU filed
 * without an MPU track, a dashboard-added target). With several permits in play we cannot say
 * which filing that is, so the handoff waits for it too.
 *
 * Deliberately NOT applied to a single-permit project: there the pool rule already covers the
 * one permit track, and nothing in the app can deactivate or delete one tracking target, so a
 * stale stray target would strand the handoff with no remedy but SQL.
 */
export function unfinishedUnattributedTargets(db: AppDb, projectId: string, tracks: readonly SubmittalTrackType[]): number {
  if (tracks.filter((t) => targetTypeFor(t) === "permit").length < 2) return 0;
  const claimed = new Set(tracks.flatMap(trackPermitTypes));
  // Permit KIND by trackKind (kindOf), not a raw `target_type = 'permit'` filter.
  const active = db.query<Row>("SELECT * FROM permit_check_targets WHERE project_id = ? AND active = 1", [projectId]).filter((r) => kindOf(r) === "permit");
  return active.filter((r) => !claimed.has(s(r.permit_type)) && !targetFinishedTrack(db, "permit", r)).length;
}

function deriveStatus(state: TrackState): SubmittalTrackStatus {
  if (state.done) return "issued";
  const fromOutcome = statusFromOutcome(state.outcome);
  if (fromOutcome === "ready_for_issue") return "ready_for_issue";
  if (fromOutcome === "correction") return "correction";
  // Submitted to the portal already?
  if (state.submissionStatus === "submitted") {
    return fromOutcome === "in_review" || state.trackingUrl ? "in_review" : "submitted";
  }
  // A fee stop (#576) left the application on the portal at its pay step: staged, waiting on a
  // person to pay — the card's payment block says what and where.
  if (state.submissionStatus === "awaiting_human_submit" || state.submissionStatus === "staged" || state.submissionStatus === "awaiting_payment") {
    return "staged";
  }
  // A two-stage filing whose application is made (#28): on the first portal, its plans not yet
  // uploaded in the second system. NOT filed — the card's second-stage block says what is next.
  if (state.submissionStatus === AWAITING_SECOND_STAGE) return "staged";
  // paused_for_human / failed runs staged NOTHING on the portal — the track genuinely
  // has not started; the portal-runs panel carries the pause/failure banner.
  if (fromOutcome) return fromOutcome; // a target exists even without a submission row
  return "not_started";
}

// ── THE NEM TRACK THAT RIDES IN THE PERMIT APPLICATION (#664) ────────────────────────────────────
// A person VERIFIED that the utility takes its application inside the AHJ permit application
// (utilityFilingLookup.nemFiledWithPermit — a seeded row never gets here). There is no separate
// filing: the track's status FOLLOWS THE PERMIT'S, until the NEM track has evidence of its own (a
// person's tracking target or submission for it), which always wins. The permit approved = the net
// metering approved PENDING THE METER SET — never "done": the track finishes only on its own approval
// reading (isTrackDone, unchanged), which a person records once the utility has set the meter.
const FOLLOW_RANK: SubmittalTrackStatus[] = ["not_started", "staged", "submitted", "in_review", "ready_for_issue", "issued"];
/** The least advanced of the permit tracks (a correction on any of them first); approved → pending the meter set. */
export function nemStatusFollowingPermit(permitStatuses: readonly SubmittalTrackStatus[]): { status: SubmittalTrackStatus; permitStatus: SubmittalTrackStatus } {
  if (!permitStatuses.length) return { status: "not_started", permitStatus: "not_started" };
  const permitStatus = permitStatuses.includes("correction")
    ? "correction"
    : permitStatuses.reduce((a, b) => (FOLLOW_RANK.indexOf(a) <= FOLLOW_RANK.indexOf(b) ? a : b));
  return { status: permitStatus === "issued" ? "ready_for_issue" : permitStatus, permitStatus };
}
/** Has the NEM track evidence of its OWN (a submission or a tracking target speaking for it)? Then
 *  its own readings decide, as on any other track. */
function hasOwnTrackEvidence(state: TrackState): boolean {
  return state.done || state.submissionStatus !== null || state.outcome !== null;
}
function withPermitStatusLabel(status: SubmittalTrackStatus, permitStatus: SubmittalTrackStatus): string {
  if (status === "ready_for_issue") return "Approved with the permit — meter set pending";
  return `With the permit — ${statusLabelFor(permitStatus, "permit")}`;
}
function withPermitNextAction(status: SubmittalTrackStatus, w: NemFiledWithPermit, utility: string): string {
  const who = utility || w.utility || "the utility";
  const human = `The property owner signs ${who}'s agreement and a person pays any utility fee (automation never signs for the owner and never pays).`;
  if (status === "correction") return `The permit has a correction — resolve it on the permit track; ${who}'s application rides with it.`;
  if (status === "ready_for_issue") {
    return `The permit is approved, so ${who}'s net metering is approved pending the meter set: after the inspection a person calls ${who} to set the meter, pays any utility fee, then records the approval on this track's tracking card.`;
  }
  return `No separate utility filing: ${who}'s application is filed inside the AHJ permit application, and its documents are on the permit's checklist. Stage and submit the permit track. ${human}`;
}
/** Why Stage is held on the NEM track of a with-permit utility — the route, the job and the card. */
export function withPermitStageSentence(w: NemFiledWithPermit, utility = ""): string {
  const who = utility || w.utility || "the utility";
  return `There is no separate utility filing to stage: ${who}'s interconnection application is filed inside the AHJ permit application (verified by ${w.verifiedBy || "a person"}: ${w.sourceUrl}). Stage the permit track; its packet carries ${who}'s documents.`;
}

/**
 * WHEN ONE TARGET FINISHED ITS TRACK: its first done reading after the last correction before it
 * (targetFinishedTrack's own rule — a correction after issuance re-opens the filing, and the
 * reading that closes it again is when it finished). Falls back to the target's last check when
 * the history holds no done row (a target whose latest outcome was written without one).
 */
function targetDoneAt(db: AppDb, track: SubmittalTrackType, target: Row): string | null {
  const done = track === "nem" ? NEM_APPROVAL_OUTCOME : "issued";
  const rows = db.query<Row>(
    `SELECT outcome, created_at FROM permit_status_checks
      WHERE target_id = ? AND outcome IN (?, 'correction_flagged')
      ORDER BY created_at ASC, rowid ASC`,
    [s(target.id), done],
  );
  let at: string | null = null;
  for (const row of rows) {
    if (s(row.outcome) === "correction_flagged") at = null;
    else if (at === null) at = s(row.created_at) || null;
  }
  return at ?? (target.last_checked_at != null ? s(target.last_checked_at) || null : null);
}

/** One required track's progress, for the client timeline (#497). */
export interface TrackProgress {
  type: SubmittalTrackType;
  /** The tracks panel's own status (deriveStatus over readTrackState) — the ONE answer. */
  status: SubmittalTrackStatus;
  /** The earliest time a person actually SENT this track's filing (a `submitted` row), or null. */
  filedAt: string | null;
  /** When the track finished (isTrackDone's targets), or null while it is open. */
  doneAt: string | null;
}

/**
 * EVERY REQUIRED TRACK'S STATUS AND DATES — read-only, without the panel's channel and recipe
 * resolution. The client timeline reads this instead of keeping a second copy of "is it filed, is
 * it done": status is deriveStatus over the same readTrackState the panel uses, done is
 * isTrackDone's verdict, and the done date is read off the SAME targets that verdict judged
 * (trackTargets: the track's own, else the pool, where every target must be finished — so the
 * track finished when its last one did).
 *
 * filedAt counts `submitted` rows only, the client pages' rule (clientPortal.ts): a staged
 * application sits at awaiting_human_submit with nothing filed, and a submit the portal did not
 * confirm is not announced as filed either.
 */
export function trackProgress(db: AppDb, project: ProjectRecord): TrackProgress[] {
  const required = requiredTracks(project);
  const out = required.map((type) => {
    const state = readTrackState(db, project.id, type, required);
    const status = deriveStatus(state);
    const types = trackPermitTypes(type);
    const filed = db.get<Row>(
      `SELECT MIN(submitted_at) AS t FROM submissions
        WHERE project_id = ? AND permit_type IN (${types.map(() => "?").join(",")})
          AND status = 'submitted' AND submitted_at IS NOT NULL AND TRIM(submitted_at) <> ''`,
      [project.id, ...types],
    );
    let doneAt: string | null = null;
    if (state.done) {
      const { own, pool } = trackTargets(db, project.id, type, required);
      const dates = (own ? [own] : pool).map((t) => targetDoneAt(db, type, t)).filter((d): d is string => Boolean(d));
      doneAt = dates.sort().pop() ?? null;
    }
    return { type, status, filedAt: s(filed?.t) || null, doneAt, ownEvidence: hasOwnTrackEvidence(state) };
  });
  // #664: the NEM track of a with-permit utility follows the permit (the panel's own rule).
  const nem = out.find((t) => t.type === "nem");
  if (nem && !nem.ownEvidence && nemFiledWithPermit(db, project)) {
    const permits = out.filter((t) => t.type !== "nem");
    nem.status = nemStatusFollowingPermit(permits.map((t) => t.status)).status;
    nem.filedAt = permits.length && permits.every((t) => t.filedAt) ? permits.map((t) => t.filedAt!).sort()[0] : null;
  }
  return out.map(({ ownEvidence: _own, ...t }) => t);
}

function categoryFor(type: SubmittalTrackType): "utility" | "permit" {
  return type === "nem" ? "utility" : "permit";
}

// Status wording differs by category — a utility NEM filing is "interconnection approved",
// an AHJ permit is "issued". Keeps the operator's mental model correct.
// A done NEM track means the utility APPROVED the interconnection (permitMonitor.NEM_APPROVAL_OUTCOME,
// nem_approved). Permission to operate is a later, separate fact a person records as a closeout
// milestone (#497, pto_granted), so the track never says "PTO granted" (process review 2026-12-01).
export function statusLabelFor(status: SubmittalTrackStatus, category: "utility" | "permit"): string {
  if (category === "utility") {
    const utilityLabels: Record<SubmittalTrackStatus, string> = {
      not_started: "Not started",
      staged: "Staged — awaiting manual submit",
      submitted: "Submitted to utility",
      in_review: "Under utility review",
      correction: "Utility correction requested",
      ready_for_issue: "Approved — fee due",
      issued: "Interconnection approved",
    };
    return utilityLabels[status];
  }
  const permitLabels: Record<SubmittalTrackStatus, string> = {
    not_started: "Not started",
    staged: "Staged — awaiting manual submit",
    submitted: "Submitted to AHJ",
    in_review: "Under AHJ review",
    correction: "Correction requested",
    ready_for_issue: "Ready for issue — fee due",
    issued: "Permit issued",
  };
  return permitLabels[status];
}

// The NEM card between the signature request and the filing (#310): what it reads and what is next.
// None of these says "submitted": the application is an unsubmitted draft until step 5's Submit.
const SIGNATURE_STATUS_LABEL: Record<string, string> = {
  awaiting_signature_request: "Staged — awaiting signature request",
  signature_request_unconfirmed: "Signature request unconfirmed",
  awaiting_customer_signature: "Awaiting customer signature",
  ready_to_submit: "Signed — ready to submit",
  awaiting_human_submit: "Signed — staged, awaiting manual submit",
};
const SIGNATURE_NEXT_ACTION: Record<string, string> = {
  awaiting_signature_request: "Click Request Signatures on the portal (it emails the homeowner a DocuSign request), then confirm it here with \"I sent the signature request\" — or approve a run that clicks it. Nothing is submitted yet.",
  signature_request_unconfirmed: "A Request Signatures click was not confirmed by the portal: check the portal's signature status before anyone clicks it again, then confirm it here if the request went.",
  awaiting_customer_signature: "Waiting on the homeowner's DocuSign signature. Once they have signed, press \"Check signature now\": the bot reopens the draft, reads the signature status, and only if it reads signed stages step 5 up to its Submit. Not submitted yet.",
  ready_to_submit: "The homeowner has signed. Stage again to reach step 5's Submit (the last run did not get there); the application is not submitted yet.",
  awaiting_human_submit: "The homeowner has signed and step 5 is staged up to its Submit: verify it, click Submit on the portal, then record the number below.",
};

function nextActionFor(status: SubmittalTrackStatus, channel: string, type: SubmittalTrackType, prerequisites: PermitPrerequisiteStep[] = [], issuerName = ""): string {
  const base = nextActionCore(status, channel, type, issuerName);
  // A PREREQUISITE OFFICE IS ITS OWN STEP, BEFORE this filing (Waltham: "ALL Plans need to go to
  // Fire Prevention Prior to Building Department drop off"). Said first, cited, until filed.
  if (!prerequisites.length || !(status === "not_started" || status === "staged")) return base;
  const steps = prerequisites.map((p, i) => `(${i + 1}) ${p.step} [${p.sourceUrl}]`).join(" ");
  return `FIRST, at another office: ${steps}. THEN: ${base}`;
}

/** `issuerName`: the agency that issues this permit when it is not the AHJ (a track view, #59) —
 *  the unresolved channel is then that agency's portal, verified on its site, never "the AHJ's". */
function nextActionCore(status: SubmittalTrackStatus, channel: string, type: SubmittalTrackType, issuerName = ""): string {
  // Accela (Oregon ePermitting) instant-issues most ELECTRICAL/renewable-energy permits
  // right after the fee is paid and the final submit is clicked — the approval arrives by
  // email, which the email tracker already detects. Set that expectation on those tracks.
  const isAccela = /accela|epermitting/i.test(channel);
  const isElectricalLike = type === "electrical" || type === "combo" || type === "permit" || type === "mpu";
  const accelaInstantNote = isAccela && isElectricalLike
    ? " On Accela this electrical/renewable-energy permit is usually issued instantly once fees are paid and the final submit is clicked — watch for the approval email."
    : "";
  switch (status) {
    // An unresolved channel arrives as "Unknown — verify on the AHJ site"; "Stage in Unknown"
    // read as a broken template on the project page.
    case "not_started": return /^\s*(unknown|$)|not yet identified/i.test(channel)
      ? (type === "nem"
        ? "Find where this utility takes interconnection applications (its interconnection / contractor page), stage it there, submit manually, then record the number here."
        : issuerName
          ? `Stage in ${issuerName}'s portal (not yet identified — verify it on ${issuerName}'s website), submit manually, then record the number here.`
          : "Stage in the AHJ portal (not yet identified — verify it on the AHJ's website), submit manually, then record the number here.")
      : `Stage in ${channel}, submit manually, then record the number here.${accelaInstantNote}`;
    case "staged": return `Review the staged portal, submit manually, then mark it submitted below.${accelaInstantNote}`;
    case "submitted": return `Add the public status URL so the poller can track it to approval.${accelaInstantNote}`;
    case "in_review": return "Tracking — the poller is checking the portal for status changes.";
    case "correction": return "A correction was requested — resolve it and resubmit.";
    case "ready_for_issue": return "Approved — a person pays the issuance fee in the portal (automation never pays fees); the poller then watches for the issued permit.";
    case "issued": return "Done — issued / approved.";
  }
}

// Capture fields differ by category: a utility NEM application has no AHJ "permit
// number" (its final artifact is the PTO/approval, captured as confirmation), while
// an AHJ permit issues a permit number.
function captureFieldsFor(type: SubmittalTrackType): SubmittalTrack["captureFields"] {
  if (categoryFor(type) === "utility") {
    return [
      { key: "applicationNumber", label: "Interconnection / case #", placeholder: "e.g. APP-2026-0042" },
      { key: "confirmationNumber", label: "Confirmation / PTO #", placeholder: "submission or PTO reference" },
      { key: "trackingUrl", label: "Public status URL", placeholder: "no-login status link, if any" },
    ];
  }
  return [
    { key: "applicationNumber", label: "Application / record #", placeholder: "e.g. 24-001234-STR" },
    { key: "permitNumber", label: "Permit # (once issued)", placeholder: "issued permit number" },
    { key: "confirmationNumber", label: "Confirmation #", placeholder: "submission confirmation" },
    { key: "trackingUrl", label: "Public status URL", placeholder: "no-login record link (e.g. Accela CapDetail)" },
  ];
}

/** Build the full submittal-track view for a project: every required track + status. */
export function getSubmittalTracks(db: AppDb, project: ProjectRecord): SubmittalTrackView[] {
  const required = requiredTracks(project);
  const answer = permitStructureAnswer(project);
  const utility = required.includes("nem") ? utilityTrackPresentation(db, project) : null;
  // A step on the permit card, never a track of its own (#246): null unless the job has a battery.
  const essStep = essPermitStep(project);
  // Every track's own state first: the NEM track of a with-permit utility (#664) follows the permits'.
  const states = new Map(required.map((type) => [type, readTrackState(db, project.id, type, required)] as const));
  // THE CLASS HOLD (#688): one read for every card. A held job's cards say so and name no recipe
  // (none on file was learned for a job like this one) — a read, like the rest of this view.
  const classHold = projectClassHoldReason(db, project.id);
  const withPermit = utility?.filedWithPermit ?? null;
  const nemFollow = withPermit && !hasOwnTrackEvidence(states.get("nem")!)
    ? nemStatusFollowingPermit(required.filter((t) => t !== "nem").map((t) => deriveStatus(states.get(t)!)))
    : null;
  return required.map((type) => {
    const state = states.get(type)!;
    const follows = type === "nem" ? nemFollow : null;
    const status = follows ? follows.status : deriveStatus(state);
    const category = categoryFor(type);
    // #436 RULING 5: the reason the card holds Stage — the same predicate the route and the job refuse on.
    // #664: the NEM track of a with-permit utility has nothing of its own to stage.
    // A person's hold (v107) reads first, through the same one predicate every door refuses on.
    const refusal = trackStagingRefusal(db, project.id, type, required);
    const submittedEvidence = refusal?.kind === "filed" ? refusal.filed : trackSubmittedAndTracked(db, project.id, type, required);
    const stageBlocked = refusal
      ? refusal.sentence
      : type === "nem" && withPermit ? withPermitStageSentence(withPermit, project.utility)
      : classHold ? classHold : "";
    // A PERMIT CARD IS ITS ISSUER'S (split issuer): channel, recipe and portal on file are the agency
    // that issues THIS track's permit — the same view staging stages with (projectForTrack; the
    // project itself when that is the project AHJ). The utility card: the project.
    const issuerProject = category === "permit" ? projectForTrack(project, type) : project;
    const issuer = category === "permit" ? trackIssuer(project, type) : undefined;
    const resolved = channelResolution(db, type, issuerProject);
    const channel = resolved.channel;
    // Prerequisites precede the building-side filing (the one that goes to the other office's
    // stamp first); on a single-permit project, that one permit.
    const prerequisites = category === "permit" && type !== "electrical" && type !== "mpu" ? answer.prerequisites : [];

    // WHICH RECIPE THIS TRACK USES — ONE QUESTION, ONE PREDICATE (dry run 2026-09-28, B9: "they just
    // look blank"). The card used to ask its own raw `profile_key = ?` query: no name-alias fallback
    // (a project spelling its utility "PacifiCorp" missed every "Pacific Power" AHJ recipe that
    // staging replayed) and no discipline (the electrical card showed the structural recipe). It now
    // answers what staging would replay NEXT, then what the last run used:
    //   1. a COMPLETE recipe from the resolver staging itself uses (findCompleteRecipeForProject —
    //      exact key, then the name/identity alias, discipline-scoped exactly as prepareSubmission
    //      asks): with one on file, that is what the next stage replays;
    //   2. else what THIS project's newest staging run of this track used — a BORROWED recipe
    //      (result_json.borrowedRecipe, portalRecipes.findBorrowableRecipe) or its recipe_id;
    //   3. else any draft the resolver finds (findAnyRecipeForProject — staging's own fallback).
    const scopeType = category === "utility" ? "utility" : "ahj";
    const family = trackPermitTypes(type);
    const resolverInput = {
      scopeType, state: project.state, ahj: issuerProject.ahj, utility: project.utility,
      ...(scopeType === "ahj" ? { discipline: recipeDisciplineForTrack(type) } : {}),
    } as const;
    type CardRecipe = { id: string; status: string; portal_url: string };
    const cardRecipe = (r: { id: string; status?: unknown; portalUrl?: unknown } | null): CardRecipe | null =>
      r ? { id: r.id, status: s(r.status), portal_url: s(r.portalUrl) } : null;
    // #664: a with-permit NEM track has no portal of its own — no recipe, no portal URL (rule 5).
    const noPortal = type === "nem" && Boolean(withPermit);
    // A held job (#688) replays no recipe, so its card names none.
    const noRecipe = noPortal || Boolean(classHold);
    const completeRecipe = noRecipe ? null : findCompleteRecipeForProject(db, resolverInput);
    let recipeRow: CardRecipe | null = cardRecipe(completeRecipe);
    // WHAT THAT RECIPE WILL FILL THAT THIS JOB HAS NO VALUE FOR (#445) — the stage gate's own reading,
    // shown before anyone clicks Stage. Only for a complete recipe of the track's own (what the next
    // stage replays), and only before the filing (not started, or staged and not yet submitted).
    const stageGaps = completeRecipe && (status === "not_started" || status === "staged")
      ? stageGapsForTrack(db, project, type, completeRecipe)
      : [];
    // NO RECIPE OF ITS OWN IS NOT "NOTHING RAN" (operator 09-28: "if we're using the Coos Bay recipe can
    // we make it say that somewhere? They just look blank"). Stage borrows a recipe learned for another
    // entity on the same portal (portalRecipes.findBorrowableRecipe) and records it on the run
    // (result_json.borrowedRecipe). The card says which one THIS project's last run of this track used.
    let borrowedRecipe: SubmittalTrackView["borrowedRecipe"] = null;
    if (!recipeRow && !noRecipe) for (const r of db.query<Row>(
      `SELECT recipe_id, result_json, started_at FROM portal_runs
        WHERE project_id = ? AND permit_type IN (${family.map(() => "?").join(",")}) AND run_type = 'prepare_submit'
        ORDER BY started_at DESC, rowid DESC LIMIT 5`,
      [project.id, ...family],
    )) {
      let b: Record<string, unknown> | undefined;
      try { b = (JSON.parse(s(r.result_json) || "{}") as { borrowedRecipe?: Record<string, unknown> }).borrowedRecipe; } catch { /* an unreadable result is simply not evidence */ }
      if (b && typeof b.recipeId === "string" && b.recipeId) {
        borrowedRecipe = {
          recipeId: String(b.recipeId), recipeVersion: Number(b.recipeVersion) || null, learnedFor: String(b.learnedFor ?? ""),
          recordType: String(b.recordType ?? ""), portalHost: String(b.portalHost ?? ""), lastUsedAt: s(r.started_at),
        };
        break;
      }
      const used = s(r.recipe_id) ? db.get<Row>("SELECT id, status, portal_url FROM portal_recipes WHERE id = ?", [s(r.recipe_id)]) : undefined;
      if (used) { recipeRow = { id: s(used.id), status: s(used.status), portal_url: s(used.portal_url) }; break; }
    }
    if (!recipeRow && !borrowedRecipe && !noRecipe) recipeRow = cardRecipe(findAnyRecipeForProject(db, resolverInput));

    // WHERE THE NEM TRACK STANDS BETWEEN THE SIGNATURE REQUEST AND THE FILING (#308, #310): the card
    // offers "Approve & request signatures" (and "I sent the signature request") only in front of
    // Request Signatures, and "Check signature now" while the homeowner's signature is awaited. One
    // derivation (signatureTrack.nemSignatureState), shared with the stage that resumes.
    let signatureRequest: SubmittalTrackView["signatureRequest"] = null;
    let signature: NemSignatureView | null = null;
    if (type === "nem") {
      signature = nemSignatureState(db, project.id);
      if (signature && signature.state !== "submitted") {
        signatureRequest = { state: signature.state, at: signature.at, ...(signature.by ? { by: signature.by } : {}), ...(signature.why ? { why: signature.why } : {}) };
      }
    }
    // NOTHING READS AS FILED BEFORE THE FINAL SUBMIT: while the track is at the signature part of the
    // flow (not filed, nothing past staged), the card's status and next action say where it waits.
    const signatureHolds = Boolean(signatureRequest) && (status === "staged" || status === "not_started");

    // Fallback portal URL when no recipe exists yet — used by the credential-matching
    // chip so the operator can store a login before recording. Try in order:
    // 1. KB profile (user-accumulated knowledge from previous projects)
    // 2. applicationDocs profile (built-in AHJ/utility definitions)
    //
    // A found portal (the per-job lookup's, or the utility lookup's, cited) comes first. Every
    // candidate must be SOMEWHERE AN APPLICATION IS FILED on THIS track: a profile's sourceUrl is
    // often an information page (portland.gov/ppd/solar-development/solar-permits), and a KB
    // row can hold the other track's portal (rule 5).
    const fitsHere = (u: string) => Boolean(u) && Boolean(trackSafeUrl(type, u)) && !isInformationalPageUrl(u);
    let kbPortalUrl: string | undefined;
    // A separate counter's track has no portal of the AHJ's to fall back on (its door is the counter).
    const ownCounter = category === "permit" && Boolean(separateCounterFor(issuerProject, type));
    if (!noPortal && !ownCounter && (!recipeRow || !s(recipeRow.portal_url))) {
      if (fitsHere(resolved.portalUrl)) kbPortalUrl = resolved.portalUrl;
      const kbField = scopeType === "utility" ? "utility" : "ahj";
      const kbVal = scopeType === "utility" ? project.utility : issuerProject.ahj;
      const kbRow = !kbPortalUrl && kbVal
        ? db.get<Row>(`SELECT portal_url FROM permit_utility_knowledge WHERE ${kbField} = ? AND portal_url IS NOT NULL AND portal_url != '' LIMIT 1`, [kbVal])
        : null;
      if (kbRow && fitsHere(s(kbRow.portal_url))) {
        kbPortalUrl = s(kbRow.portal_url);
      } else if (!kbPortalUrl) {
        // Fall back to applicationDocs profile sourceUrl (built-in AHJ/utility definitions).
        const appProfile = findApplicationProfile(issuerProject);
        if (appProfile?.sourceUrl && fitsHere(appProfile.sourceUrl)) kbPortalUrl = appProfile.sourceUrl;
      }
    }

    // WAITING ON PAYMENT (#576): the newest staging run of this track stopped on a fee. The card's
    // portal is its own (rule 5 — the same filtered URL shown above); a link elsewhere is never shown.
    const payment = status === "issued" ? null : trackPaymentView(db, project, type, family, (recipeRow ? s(recipeRow.portal_url) : undefined) || kbPortalUrl);
    // #569: the filing's confirmation screenshot, on the card beside the number (a read).
    const confirmation = trackConfirmationView(db, project.id, family);
    // A FEE DUE (#576 item 4): the one answer nextStep's fee_due reads too (feeDue.ts). Paid clears it.
    const feeAsk = status === "issued" || payment ? null : trackFeeDue(db, project.id, type, required);
    const feeDue = feeAsk
      ? {
          label: feeAsk.label,
          since: feeAsk.readAt,
          approved: feeAsk.approved,
          sentence: feeAsk.approved
            ? "Approved: pay the issuance fee on the portal, then press We paid the portal with the permit number and the amount."
            : "The agency asked for a fee: pay it on the portal, then press We paid the portal with the record number and the amount.",
        }
      : null;
    // A TWO-STAGE FILING (#28): the cited description, or where this job stands once a person
    // confirmed it. While the application is made and the plans are out, the card says so in place
    // of "staged — submit manually", and lists what to upload by hand.
    const second = category === "permit" ? secondStageView(db, project, type) : null;
    const secondHolds = Boolean(second?.pending) && status === "staged" && !payment;
    const secondDocuments = second?.pending ? secondStageDocuments(db, project, type) : [];
    // PAID ON ANY FILED TRACK (2026-12-01 "finish buttons"): with no fee stop and no fee due, a track
    // with a filing on record still takes a person's Paid (a fee paid after filing). The same
    // question markTrackPaid asks (trackPaidAfterFiling), so the form shows only where the press works.
    const paidAfterFiling = !payment && !feeDue && trackPaidAfterFiling(db, project.id, type);
    const paid = db.query<Row>(
      "SELECT kind, amount_usd, record_number, paid_by, paid_at, confirmation_shot_path, receipt_ref FROM track_fee_payments WHERE project_id = ? AND track = ? ORDER BY paid_at DESC, rowid DESC",
      [project.id, type],
    ).map((r) => {
      // #665: the filing's masked confirmation route, re-checked to be this project's own (never a path).
      const confirmationUrl = paidConfirmationUrl(project.id, r.confirmation_shot_path);
      return { kind: s(r.kind), amountUsd: Number(r.amount_usd), recordNumber: s(r.record_number), paidBy: s(r.paid_by), paidAt: s(r.paid_at), ...(s(r.receipt_ref) ? { receiptRef: s(r.receipt_ref) } : {}), ...(confirmationUrl ? { confirmationUrl } : {}) };
    });

    return {
      type,
      label: type === "nem" ? (utility?.label ?? TRACK_LABELS.nem) : permitTrackLabel(type, answer),
      category,
      channel,
      channelBasis: resolved.basis,
      ...((): { channelCitation?: { sourceUrl: string; quote: string; fetchedAt?: string } } => {
        const c = channelCitationFor(db, type, issuerProject, resolved);
        return c ? { channelCitation: c } : {};
      })(),
      channelKind: channelKindOf(resolved),
      ...(category === "permit" ? { structureBasis: answer.basis, prerequisites } : {}),
      ...((): { submission?: PermitSubmissionChannel } => {
        const s = category === "permit" ? permitProcessFor(issuerProject)?.submission : undefined;
        return s && (s.kind || s.unread?.length) ? { submission: s } : {};
      })(),
      // How THIS track's issuing agency wants the files (its own lookup row: a county issuing the
      // electrical permit has its own rules).
      ...(() => {
        if (category !== "permit") return {};
        const rules = (permitProcessFor(issuerProject)?.filingRules ?? [])
          .filter((r) => r && typeof r.value === "string" && r.value.trim() && /^https?:\/\//i.test(String(r.sourceUrl || "")))
          .slice(0, 12)
          .map((r) => ({ kind: String(r.kind), rule: String(r.value).trim().slice(0, 300), sourceUrl: String(r.sourceUrl), official: (r as { tier?: string }).tier === "official" }));
        return rules.length ? { filingRules: rules } : {};
      })(),
      // On the card the prerequisites ride (the building-side filing, or the one permit).
      ...(essStep && category === "permit" && type !== "electrical" && type !== "mpu" ? { essStep } : {}),
      status,
      // The portal's own words — unless they say "issued" of a track isTrackDone did not accept
      // (one pooled target cannot finish two tracks), where they would contradict the status.
      // A PERSON'S HOLD reads first on an unfiled card: its status and next action are the hold's own
      // words — never "staged — submit manually" or a stage/sign/submit step a held track may not take.
      statusLabel: refusal?.kind === "held" && !submittedEvidence && status !== "issued" ? "On hold — do not stage again"
        : payment ? "Payment needed" : secondHolds ? second!.statusLabel : follows ? withPermitStatusLabel(follows.status, follows.permitStatus) : signatureHolds && signatureRequest
        ? SIGNATURE_STATUS_LABEL[signatureRequest.state] ?? statusLabelFor(status, category)
        : (!state.done && (state.outcome === "issued" || state.outcome === "nem_approved") ? "" : state.statusLabel)
          || statusLabelFor(status, category),
      nextAction: refusal?.kind === "held" && !submittedEvidence && status !== "issued" ? refusal.sentence
        : payment ? payment.sentence : secondHolds ? second!.sentence : follows && withPermit ? withPermitNextAction(follows.status, withPermit, project.utility)
        : signatureHolds && signatureRequest && SIGNATURE_NEXT_ACTION[signatureRequest.state]
        ? SIGNATURE_NEXT_ACTION[signatureRequest.state]
        : nextActionFor(status, channel, type, prerequisites, issuerProject.trackView ? issuerProject.ahj : ""),
      captureFields: captureFieldsFor(type),
      applicationNumber: state.applicationNumber,
      permitNumber: state.permitNumber,
      confirmationNumber: state.confirmationNumber,
      trackingUrl: state.trackingUrl,
      submittedAt: state.submittedAt,
      lastCheckedAt: state.lastCheckedAt,
      lastUnreadable: state.lastUnreadable,
      outstanding: status !== "issued",
      hasRecipe: !!recipeRow,
      recipeStatus: recipeRow ? s(recipeRow.status) : undefined,
      recipePortalUrl: (recipeRow ? s(recipeRow.portal_url) : undefined) || kbPortalUrl,
      recipeId: recipeRow ? s(recipeRow.id) : undefined,
      recipeScopeType: scopeType,
      borrowedRecipe,
      ...(stageGaps.length ? { stageGaps } : {}),
      ...(type === "nem" ? { signatureRequest } : {}),
      ...(issuer ? { issuer } : {}),
      ...(payment ? { payment } : {}),
      ...(feeDue ? { feeDue } : {}),
      ...(paidAfterFiling ? { paidAfterFiling } : {}),
      ...(paid.length ? { paid } : {}),
      // #436 PR1: the staged draft's review (NEM, while staged), and ruling 5's Stage block.
      ...(type === "nem" && status === "staged" ? { stagedReview: stagedReviewViewFor(db, project.id) } : {}),
      ...(stageBlocked ? { stageBlocked } : {}),
      ...(refusal?.kind === "held" ? { hold: refusal.hold } : {}),
      // A two-stage application (#28) is not filed: its card keeps the second-stage wording.
      ...(submittedEvidence && submittedEvidence.via !== AWAITING_SECOND_STAGE
        ? { filed: { via: submittedEvidence.via, number: submittedEvidence.number, at: submittedEvidence.at, confirmed: submittedEvidence.via === "submitted" } }
        : {}),
      ...(confirmation ? { confirmation } : {}),
      ...(second ? { secondStage: { ...second, ...(secondDocuments.length ? { documents: secondDocuments } : {}) } } : {}),
    };
  });
}

/** The card's staged review (a read: writes nothing). */
function stagedReviewViewFor(db: AppDb, projectId: string): StagedReviewView | null {
  const row = latestStagedReview(db, projectId, "nem");
  return row ? stagedReviewView(row) : null;
}

/**
 * Record that the operator manually submitted one track, capturing its numbers and
 * (optionally) the public tracking URL. Writes a `submitted` submission row tagged
 * with the track's permit_type and ensures a permit_check_target exists so the
 * poller follows it through to issuance. The system NEVER auto-submits — this is the
 * human confirming a submit they performed.
 */
export function markTrackSubmitted(
  db: AppDb,
  project: ProjectRecord,
  type: SubmittalTrackType,
  input: {
    applicationNumber?: string;
    permitNumber?: string;
    confirmationNumber?: string;
    trackingUrl?: string;
    submittedBy?: string;
    notes?: string;
    /** WHEN IT ACTUALLY WENT IN. Defaults to now, which is right when the operator files in the
     *  portal and records it in the same sitting. File on Monday and record on Wednesday and the
     *  default is wrong in the one field the client tracker exists to report — their review clock
     *  would appear to start two days late. ISO date or datetime. */
    submittedAt?: string;
  },
  /** Internal: true only from markSecondStageUploaded, the one door that files a track whose
   *  application waits on its second stage. Never a request field. */
  opts: { secondStageUploaded?: boolean } = {},
): void {
  if (!requiredTracks(project).includes(type)) {
    throw new HttpError(400, `This project does not require a "${type}" submittal track.`);
  }
  // A TWO-STAGE FILING IS FILED BY THE UPLOAD MARK, NOT HERE (#28): while the application waits on
  // its plan upload, "I submitted it" would call the track filed with the plans still out.
  const hold = opts.secondStageUploaded ? null : secondStageHold(db, project, type);
  if (hold) throw new HttpError(409, hold.sentence, { track: type, secondStage: true, owed: hold.owed });
  const ts = nowIso();
  // THE FILING DATE IS VALIDATED, NEVER COERCED. An unparseable string stored here reaches a
  // client's page as a confident wrong fact about the only date that matters to them, and a
  // future one says a jurisdiction received something it has not. Both refuse.
  //
  // The skew allowance exists because "now" from a browser whose clock runs a little fast is not
  // somebody claiming to have filed tomorrow, and refusing it is a support call for nothing.
  const FUTURE_SKEW_MS = 5 * 60_000;
  const submittedAt = ((): string => {
    const raw = (input.submittedAt || "").trim();
    if (!raw) return ts;
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      throw new HttpError(400, `Could not read "${raw}" as a filing date. Use YYYY-MM-DD, or leave it blank for today.`);
    }
    if (parsed.getTime() > Date.now() + FUTURE_SKEW_MS) {
      throw new HttpError(400, `That filing date is in the future (${raw}). A permit cannot have been submitted tomorrow.`);
    }
    return parsed.toISOString();
  })();
  const applicationNumber = (input.applicationNumber || "").trim();
  const permitNumber = (input.permitNumber || "").trim();
  const confirmationNumber = (input.confirmationNumber || "").trim();
  const trackingUrl = (input.trackingUrl || "").trim();
  // Refused before anything is written — the same rule ensureCheckTarget enforces inside the
  // transaction below, checked here too so the refusal is the whole answer rather than a
  // rollback of a half-written submission.
  refuseUtilityUrlOnPermitTarget(targetTypeFor(type), trackingUrl);

  let submissionId = "";
  db.transaction(() => {
    // If a staged run left an awaiting_human_submit submission for this track, the
    // operator's manual submit RESOLVES it — update that row in place rather than
    // inserting a second one, so the track never counts as both staged and submitted.
    // A track that stopped on a fee (#576) resolves the same way: the person paid and filed on the
    // portal, so its awaiting_payment row becomes the filing, and the run that waited on the fee is
    // closed as submitted (staging is refused while a run waits on payment).
    // BY FAMILY, not the literal permit_type (process review 2026-12-01): a trackless Stage records its
    // submission and run as 'permit' while the card files 'combo' (trackPermitTypes). Matched literally,
    // "I submitted it" on the combo card left the 'permit' draft awaiting — the project stayed
    // awaiting_human_submit, the page kept saying "submit manually" and Approve stayed enabled on a
    // filed application.
    const runFamily = trackPermitTypes(type);
    const awaiting = db.get<Row>(
      `SELECT id FROM submissions
        WHERE project_id = ? AND permit_type IN (${runFamily.map(() => "?").join(",")}) AND status IN ('awaiting_human_submit', 'awaiting_payment', 'awaiting_second_stage')
        ORDER BY created_at DESC LIMIT 1`,
      [project.id, ...runFamily],
    );
    db.run(
      `UPDATE portal_runs SET status = 'submitted', finished_at = COALESCE(finished_at, ?)
        WHERE project_id = ? AND permit_type IN (${runFamily.map(() => "?").join(",")}) AND status = 'awaiting_payment'`,
      [nowIso(), project.id, ...runFamily],
    );
    if (awaiting) {
      submissionId = s(awaiting.id);
      db.run(
        `UPDATE submissions
           SET status = 'submitted', application_number = ?, permit_number = ?,
               confirmation_number = ?, submitted_at = ?, submitted_by = ?, notes = ?
         WHERE id = ?`,
        [
          applicationNumber,
          permitNumber,
          confirmationNumber,
          submittedAt,
          (input.submittedBy || "").trim(),
          (input.notes || `${TRACK_LABELS[type]} submitted manually by operator.`),
          s(awaiting.id),
        ],
      );
    } else {
      db.run(
        `INSERT INTO submissions
          (id, project_id, portal_profile_id, submission_type, permit_type, status,
           application_number, permit_number, confirmation_number, submitted_at, submitted_by,
           screenshots_path, notes, created_at)
         VALUES (?, ?, ?, ?, ?, 'submitted', ?, ?, ?, ?, ?, '', ?, ?)`,
        [
          (submissionId = randomUUID()),
          project.id,
          null,
          type === "nem" ? "interconnection" : "permit",
          type,
          applicationNumber,
          permitNumber,
          confirmationNumber,
          submittedAt,
          (input.submittedBy || "").trim(),
          (input.notes || `${TRACK_LABELS[type]} submitted manually by operator.`),
          ts,   // created_at is when the ROW was written; submitted_at is when it was FILED
        ],
      );
    }

    // Close out the staged portal run for this track too, so the autopilot approve
    // gate (which keys on an awaiting_human_submit run) can't re-submit a filing the
    // human already completed in the portal.
    db.run(
      `UPDATE portal_runs SET status = 'submitted', finished_at = ?
        WHERE project_id = ? AND permit_type IN (${runFamily.map(() => "?").join(",")}) AND status = 'awaiting_human_submit'`,
      [ts, project.id, ...runFamily],
    );

    // Advance the project once every staged track is resolved — mirrors
    // captureConfirmation. Only post-staging statuses advance: a manual submit recorded
    // on a project that never staged must not skip the pre-stage pipeline.
    // A second arm of this test used to also accept the submit-staging status. That status
    // was removed from ProjectStatus (2026-09-19) because it had zero writers anywhere, so
    // the arm was unreachable. `awaiting_human_submit` is the only post-staging status a
    // manual submit can be recorded against.
    if (project.status === "awaiting_human_submit") {
      const stillAwaiting = db.get<{ n: number }>(
        // An application waiting on its second stage (#28) is a track still to be filed too.
        "SELECT COUNT(*) AS n FROM submissions WHERE project_id = ? AND status IN ('awaiting_human_submit', 'awaiting_second_stage')",
        [project.id],
      );
      const remaining = Number(stillAwaiting?.n ?? 0);
      db.run("UPDATE projects SET status = ?, current_stage = ?, stage_detail = ?, updated_at = ? WHERE id = ?", [
        remaining > 0 ? "awaiting_human_submit" : "submitted",
        remaining > 0
          ? `${TRACK_LABELS[type]} submitted; ${remaining} track(s) still awaiting human submit.`
          : `${TRACK_LABELS[type]} submitted manually. Tracking approval.`,
        // Same two states captureConfirmation records, from the manual-submit door — a project
        // half-filed here must not read any differently from one half-filed there.
        (remaining > 0 ? "submitted_partial" : "submitted_all") satisfies StageDetail,
        ts,
        project.id,
      ]);
    }

    // Ensure a tracking target so the poller follows this track. THE ONE CREATOR —
    // see ensureCheckTarget below; this door and captureConfirmation's and the
    // operator's "add target" all go through it so a re-run supersedes, never appends.
    ensureCheckTarget(db, project, {
      track: type,
      applicationNumber,
      permitNumber,
      portalUrl: trackingUrl,
      trackingUrl,
      notes: `${TRACK_LABELS[type]} tracking`,
      nextCheckAt: ts, // check on the next poll tick
    });
  });
  // The operator recorded a filing they made — the client hears we filed (#490). Once per track:
  // a track already announced by its capture or auto-submit sends nothing more.
  void notifyClientOfFiling(db, project, { track: type, applicationNumber, permitNumber, via: "mark_submitted" });

  // THE QUOTE IN FORCE AS IT WAS FILED (#494), kept once per billing track for the fee accuracy
  // report. After the transaction and never throwing: the filing is the fact that matters.
  snapshotFilingQuote(db, project, type, submissionId);
  // OUR PRICE IN FORCE AS IT WAS FILED (#187), once per filing type; never throws.
  recordFilingServiceCharge(db, project, type, submissionId);
}

// ── TWO-STAGE FILINGS (#28): the two person doors, here because they close and record filings ──

/**
 * WHAT A FILING DOOR OWES INSTEAD OF A FILING on this track, or null when it may file as ever:
 *   "upload"       the application is on record and its plans are not marked uploaded — only the
 *                  upload's mark (markSecondStageUploaded) files it;
 *   "application"  a person confirmed a second stage for this track's agency and the track has no
 *                  filing and no application on record yet — what a person submits at the first
 *                  portal is the APPLICATION (markTrackFirstStage), never the filing.
 * A track already filed (before anyone confirmed the stage, or by its upload's mark) owes nothing.
 * Every door that would call a track filed asks this: "I submitted it", the confirmation capture,
 * and the approved run's gate.
 */
export function secondStageHold(
  db: AppDb,
  project: ProjectRecord,
  type: SubmittalTrackType,
): { owed: "application" | "upload"; system: string; sentence: string } | null {
  const waiting = secondStagePending(db, project.id, type);
  if (waiting) {
    return {
      owed: "upload", system: waiting.system,
      sentence: `The ${type} track's application (${waiting.firstStageNumber}) is made, and its plans are not marked as uploaded in ${waiting.system || "the second system"} yet. Mark the upload done on the track card (with the confirmation number or a screenshot): that records the filing.`,
    };
  }
  const stage = trackSecondStage(db, project, type);
  if (!stage || trackSecondStageRow(db, project.id, type)) return null;
  const family = trackPermitTypes(type);
  const filed = db.get<Record<string, unknown>>(
    `SELECT id FROM submissions WHERE project_id = ? AND permit_type IN (${family.map(() => "?").join(",")}) AND status = 'submitted' LIMIT 1`,
    [project.id, ...family],
  );
  if (filed) return null;
  return {
    owed: "application", system: stage.system,
    sentence: `${stage.agency || "This agency"} takes the plans in a second system (${stage.system}) after the application, by hand. What is submitted at its portal is the application, not the filing: record it on the track card ("The application was made by hand", or Paid at a fee stop), then mark the plan upload done. That mark records the filing.`,
  };
}

/** Does this track's agency have a person-verified second stage (secondStage.trackSecondStage)?
 *  Yes/no only: a door deciding what to do asks secondStageHold above. */
export function trackHasSecondStage(db: AppDb, project: ProjectRecord, type: SubmittalTrackType): boolean {
  return Boolean(trackSecondStage(db, project, type));
}

/**
 * THE APPLICATION IS MADE on a two-stage agency (a person paid at the fee stop, or made it by hand):
 * recorded as waiting on its second stage, never as the filing. Refuses a track the project does not
 * require and one whose agency has no person-verified second stage (secondStage.recordFirstStage).
 */
export function markTrackFirstStage(
  db: AppDb,
  project: ProjectRecord,
  type: SubmittalTrackType,
  input: { recordNumber: string; by: string; via: "paid" | "by_hand"; note?: string },
): TrackSecondStageRow {
  if (!requiredTracks(project).includes(type)) {
    throw new HttpError(400, `This project does not require a "${type}" submittal track.`);
  }
  return recordFirstStage(db, project, type, input, trackPermitTypes(type));
}

/**
 * A NAMED PERSON MARKS THE PLAN UPLOAD DONE (the second system, by hand), with its confirmation
 * number or a screenshot. This — and only this — files a track that waits on its second stage: the
 * ordinary filing door records it (the waiting row becomes the filing; tracking target; the client
 * hears "filed"; the quote snapshot), then the mark is stamped and audited.
 */
export function markSecondStageUploaded(
  db: AppDb,
  project: ProjectRecord,
  type: SubmittalTrackType,
  input: { confirmationNumber?: unknown; uploadedBy?: unknown },
): TrackSecondStageRow {
  const mark = beginSecondStageUpload(db, project, type, input);
  markTrackSubmitted(db, project, type, {
    applicationNumber: mark.row.firstStageNumber,
    confirmationNumber: mark.confirmationNumber || undefined,
    submittedBy: mark.uploadedBy,
    notes: `Plans uploaded in ${mark.row.system || "the second system"} by hand; filed. Application ${mark.row.firstStageNumber} was made ${mark.row.firstStageAt.slice(0, 10)}.`,
  }, { secondStageUploaded: true });
  mark.finish();
  return { ...mark.row, uploadedAt: nowIso(), uploadedBy: mark.uploadedBy, confirmationNumber: mark.confirmationNumber };
}

// ---------------------------------------------------------------------------
// ensureCheckTarget — THE ONE PLACE A permit_check_targets ROW IS BORN.
//
// Three doors record that a filing went out, and until this function existed two
// of them wrote their own INSERT and the third wrote nothing at all:
//
//   1. markTrackSubmitted (above)          — the operator's "mark this track submitted".
//   2. createPermitCheckTarget (repository)— the operator's "add target" form.
//   3. captureConfirmation (repository)    — the human's confirmation after they clicked
//                                            the portal's final submit. CREATED NO TARGET,
//                                            so a filing confirmed through the normal panel
//                                            was never polled again. On the live database
//                                            every target was hand-added by the operator
//                                            60-90 seconds AFTER each confirmation
//                                            (audit: submission.confirmation_captured at
//                                            16:42:00 → permit_target.created at 16:43:05).
//
// DEDUPE, because re-running an action must SUPERSEDE, not append. The live database
// records the same portal run (b364128a, project ec5c36d3) captured TWICE, five minutes
// apart. A second confirmation must not mint a second target: two rows for one filing
// poll the same application twice, and the poller would report a filing as both "issued"
// and "waiting" depending on which row was read.
//
// MATCH ORDER (active rows only — a deactivated target is deliberately retired):
//   (a) FILING IDENTITY — same target_type, and any non-empty identifier we carry
//       (application OR permit number) equals any non-empty identifier the row carries.
//       The cross-match matters on real rows: Accela writes the same string into BOTH
//       columns (187-26-000309-STR) while PowerClerk leaves permit_number empty.
//   (b) TRACK IDENTITY — same non-empty permit_type. A project files ONE live building
//       permit at a time; a new number for that track is a correction or a refiling, and
//       the right answer is to update the row rather than leave a sibling polling a dead
//       application forever. (This is exactly what markTrackSubmitted did before the
//       extraction, preserved deliberately.)
//
// What a reuse NEVER touches: last_checked_at, latest_outcome, latest_status_label.
// Nothing was checked, and aging a reading that never happened is the lie
// markCorrectionResubmitted already refuses to tell.
// ---------------------------------------------------------------------------

export interface EnsureCheckTargetInput {
  /** The submittal track, when the caller knows it. Supplies permit_type, target_type
   *  and the portal_name default. Omit it and the caller must say targetType itself. */
  track?: SubmittalTrackType;
  /** Override when there is no track (the operator's add-target form). */
  targetType?: "permit" | "nem";
  /** Override when there is no track. '' is honest — it means "discipline unknown". */
  permitType?: string;
  applicationNumber?: string;
  permitNumber?: string;
  jurisdiction?: string;
  portalName?: string;
  portalUrl?: string;
  trackingUrl?: string;
  notes?: string;
  checkFrequencyDays?: number;
  /** When the poller should first look. Defaults to NOW — a filing just confirmed is due
   *  on the next sweep, not in check_frequency_days' time. The operator's add-target form
   *  passes its own value so that path stays byte-identical to what it did before. */
  nextCheckAt?: string;
}

export interface EnsureCheckTargetResult {
  targetId: string;
  /** False means an existing active target was reused — the caller must not audit a create. */
  created: boolean;
  /** WHICH rule matched, so an operator reading an audit row can tell a filing-number hit
   *  from a track-level one. "none" accompanies created:true. */
  matchedOn: "application_number" | "permit_type" | "none";
}

// RULE 5 AT THE ONE CREATOR. A permit target whose URL is a utility interconnection portal is
// the wrong-system filing bug in waiting: the permit monitor, the correction reopen and the
// knowledge learner all treat a permit target's URL as the AHJ's. Production row 99ea32c3 came
// in through the add-target form; the mark-submitted door (the track card's "Public status URL")
// wrote the same row from a building/electrical/combo track until this guard sat here, where
// every door passes. captureConfirmation passes no URL, so it is never refused.
//
// THE MESSAGE NAMES A CONTROL THAT EXISTS. It used to say "add it as a NEM target (target type:
// NEM)", and nothing on the page lets an operator pick a target type. The place a utility status
// link belongs is the NEM track card's "Public status URL" (captureFields below), saved with
// "Save & track".
export const UTILITY_URL_ON_PERMIT_TARGET_MESSAGE =
  "That URL is a utility interconnection portal, not a permit portal, so it was not saved on a permit. "
  + "Record it on the utility interconnection track card (the card under \"Utility\") instead: open \"I submitted it → capture #\" "
  + `(or "Update numbers / status link"), paste it into "Public status URL" and click "Save & track". `
  + "The permit's tracking target takes the AHJ's permit portal URL.";

export function refuseUtilityUrlOnPermitTarget(targetType: "permit" | "nem", ...urls: Array<string | null | undefined>): void {
  if (targetType === "nem") return;
  if (urls.some((u) => isUtilityPlatformUrl((u || "").trim()))) {
    throw new HttpError(400, UTILITY_URL_ON_PERMIT_TARGET_MESSAGE);
  }
}

export function ensureCheckTarget(
  db: AppDb,
  project: ProjectRecord,
  input: EnsureCheckTargetInput,
): EnsureCheckTargetResult {
  const ts = nowIso();
  const track = input.track;
  const permitType = (input.permitType ?? (track ?? ((input.targetType ?? (track ? targetTypeFor(track) : "permit")) === "nem" ? "nem" : ""))).trim();
  // THE ROW IS BORN WITH ITS KIND — trackKind of what the door said, so `permit_type: 'nem'` with
  // no (or a 'permit') target type is stored as the NEM filing it is. Every reader judges rows by
  // trackKind anyway (older rows and raw writes cannot be trusted); this stops the split shape
  // being written at all through any door (decisions-0926 skeptic MF3).
  const targetType: "permit" | "nem" = trackKind(input.targetType ?? (track ? targetTypeFor(track) : "permit"), permitType);
  const applicationNumber = (input.applicationNumber || "").trim();
  const permitNumber = (input.permitNumber || "").trim();
  const trackingUrl = (input.trackingUrl || "").trim();
  const portalUrl = (input.portalUrl || "").trim();
  refuseUtilityUrlOnPermitTarget(targetType, portalUrl, trackingUrl);

  const candidates = db.query<Row>(
    "SELECT * FROM permit_check_targets WHERE project_id = ? AND active = 1 ORDER BY created_at ASC",
    [project.id],
  );
  const mine = [applicationNumber, permitNumber].filter(Boolean);
  let matchedOn: EnsureCheckTargetResult["matchedOn"] = "none";
  let existing: Row | undefined;
  if (mine.length) {
    existing = candidates.find((row) => {
      if (kindOf(row) !== targetType) return false;
      const theirs = [s(row.application_number).trim(), s(row.permit_number).trim()].filter(Boolean);
      return theirs.some((t) => mine.includes(t));
    });
    if (existing) matchedOn = "application_number";
  }
  if (!existing && permitType) {
    existing = candidates.find((row) => s(row.permit_type).trim() === permitType);
    if (existing) matchedOn = "permit_type";
  }

  if (existing) {
    db.run(
      `UPDATE permit_check_targets
         SET application_number = COALESCE(NULLIF(?, ''), application_number),
             permit_number = COALESCE(NULLIF(?, ''), permit_number),
             tracking_url = COALESCE(NULLIF(?, ''), tracking_url),
             portal_url = COALESCE(NULLIF(?, ''), portal_url),
             updated_at = ?
       WHERE id = ?`,
      [applicationNumber, permitNumber, trackingUrl, portalUrl, ts, s(existing.id)],
    );
    return { targetId: s(existing.id), created: false, matchedOn };
  }

  const frequency = Math.max(1, Math.floor(Number(input.checkFrequencyDays || 7)));
  const targetId = randomUUID();
  // A PERMIT FILING IS TRACKED AT THE AGENCY THAT ISSUES IT (split issuer): the building permit a city
  // issues on a county-AHJ project is followed on the city's portal, under the city's name
  // (permitProcess.projectForTrack — the project itself when the issuer is the project AHJ).
  const trackedAt = targetType === "nem" ? project : projectForTrack(project, track ?? permitType);
  db.run(
    `INSERT INTO permit_check_targets
      (id, project_id, jurisdiction, portal_name, portal_url, application_number, permit_number,
       check_frequency_days, active, last_checked_at, next_check_at, latest_outcome, latest_status_label,
       notes, target_type, permit_type, portal_platform, tracking_url, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, NULL, '', ?, ?, ?, ?, ?, ?, ?)`,
    [
      targetId,
      project.id,
      input.jurisdiction ?? (targetType === "nem" ? project.utility || "" : trackedAt.ahj || ""),
      input.portalName ?? (track ? targetPortalName(track, trackedAt, db) : ""),
      portalUrl,
      applicationNumber,
      permitNumber,
      frequency,
      input.nextCheckAt ?? ts,
      input.notes ?? "",
      targetType,
      permitType,
      // Auto-detected from the URL, the way the operator's add-target form has always done
      // it, so the status-check strategy is chosen without anyone picking a platform.
      portalUrl ? detectPlatform(portalUrl) : "unknown",
      trackingUrl,
      ts,
      ts,
    ],
  );
  return { targetId, created: true, matchedOn: "none" };
}
