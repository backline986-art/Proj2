// ---------------------------------------------------------------------------
// NEXT STEP — the ONE server-side answer to "what does this project need next, and from whom?"
//
// Before this module the answer was guessed in several places that disagreed: the dashboard's
// client-side nextStepFor/boardAttention, `current_stage` prose (15+ writers, goes stale), the
// autopilot badge replaying an OLD job result, and the gate notes. An operator could read
// "Staged and ready" beside a "Staging Failed" chip, or "BLOCKED" on a project whose gate was
// clean. The operator's goal (verbatim): "ensure an operator can easily understand what is
// needed and next steps."
//
// SHAPE. One pure rule table (decideNextStep) over one facts record (NextStepFacts). Facts are
// loaded in BATCH (loadNextStepFacts) so the project list can carry a compact answer per row
// for a handful of queries per page, and the detail tier (computeNextStep) adds the submit gate
// and the reviewer blockers on top — the two costly inputs (~50ms/project, measured). The list
// therefore says `gateChecked:false`, and its gate-dependent wording never asserts the gate is
// clean. Both tiers run the SAME rule table, so they cannot disagree about anything the list
// tier knows.
//
// FIRST MATCH WINS, in this order (derived from "who is stopped, and how badly"):
//   1  operator_blocked        a person said stop — nothing else matters until lifted
//   1b class_held              the job is commercial / probably commercial (#688) and still has a
//                              filing to make: a person works it or confirms the class
//   2  correction_overdue      an agency stopped a filing AND our clock ran out
//   3  portal_paused           a live browser is waiting on a human at MFA/CAPTCHA
//   4  automation_running      a staging/autopilot job is in flight — wait for it
//   4b track_held              every track still to file is on a person's "do not stage again" hold
//                              (track_holds, v107): who held it and why, never "stage it again"
//   5  staging_failed          a track's newest staging run failed; nothing staged for it
//   6  qc_not_run / qc_failed / qc_review_pending   QC work (QC items only — S6)
//   7  gate_blocked            submit-gate / reviewer blockers (detail tier only)
//   8  gap_fill_missing        a staged draft has required fields with no project data
//   9  resubmit_awaiting_me    a reopened correction form waits for the human resubmit
//  10  staged_awaiting_submit  a staged draft waits for review + approval (per track)
//  11  approved_awaiting_filing  approval recorded, the human filing not captured yet
//  11b second_stage_invite / second_stage_upload   a two-stage filing (#28): the application is made
//                              and paid; the agency's plan-upload invite is awaited, then a person
//                              uploads the plans in the second system by hand and marks it done
//  12  fee_due                 the AHJ approved a permit (or emailed a fee request); a person pays,
//                              then presses Paid (feeDue.ts)
//  13  correction_open         an open (not overdue) correction — owner by triage bucket
//  14  payment_due             a per-submission client's payment gates staging (the 402)
//      ready_to_stage          required tracks with nothing on the portal yet
//  15  filing_untracked        a filing carries no number, so nothing is tracking it
//  16  portal_readings         monitor readings it could not classify (track/ops items)
//  17  waiting_on_agency       everything filed; the AHJ / utility has the ball
//  18  handoff_ready → done → archived → unknown (an unknown never reads as reassurance)
//
// READ-ONLY. Nothing here writes: no audit rows, no reviewer-verdict recording, and the code-
// research enqueue that reviewerGateReportFor/resolvePermitPathForProject trigger for an
// un-profiled jurisdiction is suppressed for the duration of the read (withoutCodeResearch).
//
// IMPORTS. repository ↔ nextStep is a static cycle, used at CALL time only on both sides (the
// same shape as repository ↔ correctionAgent). Nothing at this module's top level touches a
// repository export; keep it that way.
// ---------------------------------------------------------------------------

import { withReadMemo } from "./readMemo";
import type { AppDb } from "./db";
import type {
  ClientAskSent,
  CorrectionRecord,
  NextStep,
  NextStepCompact,
  NextStepKey,
  NextStepUrgency,
  NextStepWho,
  NextStepWhy,
  ProjectRecord,
  ProjectStatus,
  ReviewerFinding,
  SubmitGateHold,
  SubmitCaptureCandidate,
  SubmitGateReport,
  SubmittalTrackType,
} from "../../shared/src/types";
import { stageForStatus } from "./projectStage";
import { isTrackDone, pickTrackHold, requiredTracks, trackPermitTypes, type TrackHold } from "./submittalTracks";
import { filedWithPermitFromKeys, verifiedFilingKeys } from "./utilityFilingLookup";
import { trackKind } from "./permitMonitor";
import { parseJson } from "./json";
import { billingTrack } from "./submissionFees";
import { findingHoldScope, gateCheckDefaultScope, scopeHoldsTrack, tracksHeld } from "./gateScope";
import { issuingAuthorityForTrack } from "./applicationDocsAgency";
import { parseJobProgressNote } from "./jobProgress";
import { clientAsksForProject } from "./clientAsks";
import { installerHandoffRecords, type InstallerHandoffRecord } from "./installerHandoff";
import { SIGNATURE_REQUEST_CONFIRMED_ACTION, reduceNemSignatureState } from "./signatureTrack";
import { visionRelaxedBlockers } from "./reviewerVision";
import { reviewerBlockerFindings } from "./reviewerEngine";
import { overriddenBlockers } from "./reviewerOverrides";
import { startedAtLabel } from "./formAcquisitionPlan";
import { paymentNeededForRun } from "./feePause";
import { pauseReasonLabel } from "../../shared/src/pauseReason";
import { feeDueReadings, feePaidMarks, trackFeeDueFrom } from "./feeDue";
import { projectClassStatusFor } from "./projectClassHold";
import { clientStagingRefusal, type ClientStagingRefusal } from "./clientStagingRefusal";
import { billingHoldSentence, listOverdueInvoices, type OverdueInvoice } from "./invoiceCollections";
import {
  getProjectDetail,
  getSubmitGateReport,
  reviewerGateReportFor,
  isCriticalReviewItem,
  mapCorrection,
  operatorHoldReason,
} from "./repository";

type Row = Record<string, unknown>;
const s = (v: unknown): string => (v == null ? "" : String(v));

// ── Portal-run result readers (moved from autopilot.ts; autopilot imports them) ─────────
export interface ReviewMismatch {
  field: string;
  expected: string;
  found: string;
}

function gapMissingFrom(data: Record<string, unknown> | undefined): string[] {
  const gf = data?.gapFill as { reportedMissing?: unknown } | undefined;
  const list = gf && Array.isArray(gf.reportedMissing) ? gf.reportedMissing.map((x) => String(x)) : [];
  return Array.from(new Set(list)).slice(0, 20);
}

/** Required portal fields left blank even though the PROJECT HOLDS the value. Separate
 *  from gapMissingFrom on purpose: that list is work only a person can do, this list is
 *  the engine's own failure and must never be phrased as "add them to the project". */
function gapUnfilledDespiteDataFrom(data: Record<string, unknown> | undefined): string[] {
  const gf = data?.gapFill as { unfilledDespiteData?: unknown } | undefined;
  const list = gf && Array.isArray(gf.unfilledDespiteData) ? gf.unfilledDespiteData.map((x) => String(x)) : [];
  return Array.from(new Set(list)).slice(0, 20);
}

/** Review-screen comparison + gap-fill lists from a portal_run's result_json. */
export function reviewInfoFromResultJson(resultJson: unknown): { reviewMismatches: ReviewMismatch[]; reviewAccurate: boolean | null; gapFillMissing: string[]; gapEngineUnfilled: string[]; reviewHandoffNotes: string[] } {
  const empty = { reviewMismatches: [] as ReviewMismatch[], reviewAccurate: null as boolean | null, gapFillMissing: [] as string[], gapEngineUnfilled: [] as string[], reviewHandoffNotes: [] as string[] };
  if (!resultJson) return empty;
  try {
    const result = JSON.parse(String(resultJson)) as Record<string, unknown>;
    // result_json shape: { steps: [{ok, data: {reviewMismatches, reviewAccurate, gapFill}}] }
    const steps = Array.isArray(result.steps) ? result.steps as Array<Record<string, unknown>> : [];
    // gapFill and reviewMismatches live on DIFFERENT steps for different adapters:
    // PowerClerk puts both on the review step, the RecipeAdapter reports gapFill on the
    // fill step and never emits reviewMismatches. Collect each wherever it appears.
    let reviewMismatches: ReviewMismatch[] = [];
    let reviewAccurate: boolean | null = null;
    const gapMissing = new Set<string>(gapMissingFrom(result));
    const gapEngineGaps = new Set<string>(gapUnfilledDespiteDataFrom(result));
    // What the person taking the review page must know (dryrun-0928 B3 / B14): unsaved answers, the
    // portal's own calls the lockdown held back. Its OWN list — never folded into the mismatches.
    const handoffNotes = new Set<string>();
    for (const step of steps) {
      const data = step.data as Record<string, unknown> | undefined;
      if (!data) continue;
      if (!reviewMismatches.length && Array.isArray(data.reviewMismatches)) {
        reviewMismatches = data.reviewMismatches as ReviewMismatch[];
        reviewAccurate = typeof data.reviewAccurate === "boolean" ? data.reviewAccurate : null;
      }
      for (const f of gapMissingFrom(data)) gapMissing.add(f);
      for (const f of gapUnfilledDespiteDataFrom(data)) gapEngineGaps.add(f);
      if (Array.isArray(data.reviewHandoffNotes)) for (const n of data.reviewHandoffNotes) if (typeof n === "string" && n.trim()) handoffNotes.add(n.trim());
    }
    if (!reviewMismatches.length && Array.isArray(result.reviewMismatches)) {
      reviewMismatches = result.reviewMismatches as ReviewMismatch[];
      reviewAccurate = typeof result.reviewAccurate === "boolean" ? result.reviewAccurate : null;
    }
    return { reviewMismatches, reviewAccurate, gapFillMissing: Array.from(gapMissing).slice(0, 20), gapEngineUnfilled: Array.from(gapEngineGaps).slice(0, 20), reviewHandoffNotes: Array.from(handoffNotes).slice(0, 6) };
  } catch { /* ignore parse errors */ }
  return empty;
}

/** Reviewer-gate blockers exactly as the submit gate, prepareSubmission and runAutopilotApproval
 *  judge them: the gate's severities with cached vision verdicts folded in (reviewerGateReportFor,
 *  owner ruling #214). Read-only: withoutCodeResearch suppresses the research enqueue, and the vision
 *  cache is only read. Each blocker carries the filings it holds (gateScope.findingHoldScope, the
 *  answer prepareSubmission filters by), so a reader judging ONE track asks reviewerBlockersFor,
 *  never the bare list. */
export function reviewerBlockerList(db: AppDb, project: ProjectRecord): ReviewerBlocker[] {
  return reviewerGateRead(db, project).blockers;
}

/** reviewerBlockerList plus the blockers a cached vision verdict relaxed (visionRelaxedBlockers),
 *  from ONE read of the gate: Approve passes the second list to the audit row it writes when it
 *  proceeds past one (#226). Read-only, like reviewerBlockerList. */
export function reviewerGateRead(db: AppDb, project: ProjectRecord): {
  blockers: ReviewerBlocker[];
  visionRelaxed: Array<ReviewerBlocker & { finding: ReviewerFinding }>;
  /** The blockers a named person's override released (#640; reviewerOverrides.overriddenBlockers). */
  overridden: Array<ReviewerBlocker & { finding: ReviewerFinding }>;
} {
  const report = withoutCodeResearch(() => reviewerGateReportFor(db, project));
  const asBlocker = (finding: ReviewerFinding): ReviewerBlocker => ({ code: finding.id, detail: finding.title, tracks: tracksHeld(findingHoldScope(finding)) });
  return {
    blockers: reviewerBlockerFindings(report).map(asBlocker),
    visionRelaxed: visionRelaxedBlockers(report).map((finding) => ({ ...asBlocker(finding), finding })),
    overridden: overriddenBlockers(report).map((finding) => ({ ...asBlocker(finding), finding })),
  };
}

export interface ReviewerBlocker { code: string; detail: string; /** The filings it holds; absent = every one. */ tracks?: SubmittalTrackType[] }

/** THE REVIEWER BLOCKERS THAT HOLD A FILING OF `track` (null = an unknown track: every blocker).
 *  The one filter Approve (autopilot), the next step's Approve button and runAutopilotApproval use. */
export function reviewerBlockersFor<T extends ReviewerBlocker>(blockers: T[], track: SubmittalTrackType | null): T[] {
  return blockers.filter((b) => track === null || !b.tracks || b.tracks.includes(track));
}

/** Does a gate blocker hold a filing of `track`? Its per-item `holds` when it carries them, else the
 *  check's own default scope (gateScope.gateCheckDefaultScope: the permit path never holds NEM;
 *  anything else holds every filing — an unknown never clears); a null track is held by every blocker. */
export function gateBlockerHoldsTrack(b: { id: string; holds?: Array<{ tracks: SubmittalTrackType[] }> }, track: SubmittalTrackType | null): boolean {
  if (track === null) return true;
  return b.holds ? b.holds.some((h) => h.tracks.includes(track)) : scopeHoldsTrack(gateCheckDefaultScope(b.id), track);
}

/**
 * Run `fn` with the jurisdiction code-research enqueue suppressed. buildReviewerReportFor and
 * resolvePermitPathForProject call ensureCodeProfilesResearched, which queues a code_research
 * job for an un-profiled jurisdiction — a WRITE. A read must not. ensureCodeProfilesResearched
 * honours SKIP_CODE_RESEARCH=1 synchronously before anything async starts, and everything in
 * `fn` is synchronous, so the toggle cannot leak into other work.
 */
export function withoutCodeResearch<T>(fn: () => T): T {
  const prev = process.env.SKIP_CODE_RESEARCH;
  process.env.SKIP_CODE_RESEARCH = "1";
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.SKIP_CODE_RESEARCH;
    else process.env.SKIP_CODE_RESEARCH = prev;
  }
}

// ── Facts ───────────────────────────────────────────────────────────────────────────────
export interface RunLite {
  id: string;
  status: string;
  permitType: string;
  startedAt: string;
  errorMessage: string;
  pauseReason: string | null;
}

export interface TrackFacts {
  track: SubmittalTrackType;
  /** FILED: a `submitted` submissions row in the track's family, or an active tracking target of
   *  it carrying an application number (the filing exists at the agency — the monitor reads it). */
  filed: boolean;
  filedAt: string | null;
  /** isTrackDone — issued / approved on its own kind of target, no correction since. */
  done: boolean;
  /** Newest staging run (run_type prepare_submit) in the track's family. */
  latestRun: RunLite | null;
  /** autopilot.trackAlreadyStaged: a run reached the portal (awaiting/submitted/paused) — Segment A will not stage it again. */
  onPortal: boolean;
  /** Newest awaiting_human_submit run in the family: a draft on the portal waiting for a person. */
  stagedRun: RunLite | null;
  gapFillMissing: string[];
  /** A tracking target of this track's kind reads ready_for_issue (approved, fee due). */
  feeDue: boolean;
  /** The fee due follows an approval (ready for issue); false = an agency asked for a fee (#576). */
  feeDueApproved?: boolean;
  /** The CLIENT's payment for this track is outstanding: a per-submission client with no paid /
   *  waived submission_payments row — exactly what assertSubmissionPaid's 402 refuses on. */
  paymentDue: boolean;
  /** NEM only (#310): where the staged draft stands between the signature request and the filing
   *  (signatureTrack.reduceNemSignatureState over the staged run and any person's confirmation), or
   *  undefined when the staged run is not at the signature part of the flow. */
  signatureState?: string;
  /** WHO ISSUES THIS TRACK: the utility for NEM; for a permit, the one predicate
   *  (applicationDocsAgency.issuingAuthorityForTrack -> formAuthorityFor), so a county-issued
   *  electrical permit is named as the county's. Optional: absent, the answer falls back to the
   *  AHJ / utility on the facts record (agencyOf). */
  agency?: string;
  /** #664, NEM only: a person verified that the utility takes its application INSIDE the AHJ permit
   *  application (utilityFilingLookup.nemFiledWithPermit) and the track has no evidence of its own —
   *  it is filed when the permit tracks are, and it is never "to stage". */
  followsPermit?: boolean;
  /** UNSURE RECORD NUMBERS read after a person's submit in this track's left-open window (#400,
   *  portal_runs.submit_capture_candidates of the staged run) — offered for one-click
   *  confirmation, never treated as a filing. Absent when there are none. */
  recordCandidates?: Array<{ recordNumber: string; recordLink: string; source: "completion_page" | "account_list" }>;
  /** #282: the run the candidates were held on — the staged run, or the track's newest run when it
   *  paused short of review or failed at a step and left its window open for a person. */
  candidateRunId?: string;
  /** #28: the track's application is made on a two-stage agency and its plans are NOT uploaded in the
   *  second system yet (track_second_stages, no upload mark). The track is not filed and is never
   *  "to stage". inviteAt: when the filings inbox matched the agency's plan-upload invite, else null. */
  secondStage?: { system: string; number: string; since: string; inviteAt: string | null };
  /** A person's "do not stage again" hold on this track (submittalTracks.pickTrackHold — the same
   *  selection every staging door refuses on). Absent when none. */
  held?: { reason: string; by: string; at: string; track: string };
  /** The number a PERSON captured when they recorded this track filed (a submitted filing row):
   *  "" when they captured none. Absent when no such row exists — a tracking card's number alone
   *  (targetEvidence) is never this. */
  filedNumber?: string;
}

export interface NextStepFacts {
  projectId: string;
  status: ProjectStatus;
  stageDetail: string;
  archived: boolean;
  ahj: string;
  utility: string;
  operatorHold: { reason: string; since: string | null } | null;
  /** The job is held for a person by its class (#688; shared/src/projectClass.ts): a commercial job,
   *  or "probably commercial" with nobody's confirmation. Optional so hand-built facts stay valid. */
  classHold?: { reason: string; commercial: boolean } | null;
  openCorrections: CorrectionRecord[];
  /** step: what the job says it is doing right now (job_queue.progress_note — the automatic chain
   *  names each step), so the banner can show "Checking the AHJ's required official forms… (started
   *  HH:MM)" instead of a bare "running". */
  jobInFlight: { jobType: string; since: string; step?: { label: string; since: string } } | null;
  tracks: TrackFacts[];
  /** The newest correction-reopen run, when it paused for a person and a correction is still open. */
  reopenPause: RunLite | null;
  qcRan: boolean;
  qcFails: Array<{ ruleName: string; message: string }>;
  qcReview: Array<{ issueType: string; fieldName: string }>;
  /** Pending permit_status readings (monitor text it could not classify). */
  portalReadings: number;
  approvedRunIds: string[];
  /** Detail tier only (undefined on the list tier). */
  gate?: { decision: SubmitGateReport["decision"]; blockers: Array<{ id: string; title: string; nextAction: string; holds?: SubmitGateHold[] }> };
  /** Detail tier only: reviewer blockers as the approve route judges them (each with its tracks). */
  reviewerBlockers?: ReviewerBlocker[];
  /** Detail tier only: the intake / login links the server emailed the client that are still open
   *  (clientAsks.ts, #488) — carried onto the answer whatever its key. */
  clientAsks?: ClientAskSent[];
  /** #732: the staging door's client gate, read LIVE (clientStagingRefusal — the predicate
   *  prepareSubmission refuses on): no submitting client, or an Oregon job's client with no CCB.
   *  Optional so hand-built facts stay valid. */
  clientRefusal?: ClientStagingRefusal | null;
  /** #732: the late invoices holding this client's new filings (invoiceCollections.clientBillingHold —
   *  the staging door's 402), live. Empty / absent = no hold. */
  billingHold?: Array<Pick<OverdueInvoice, "number" | "dueTotalUsd" | "daysLate">>;
  /** handoff_ready only: the installer handoff email on record for the CURRENT handoff
   *  (installerHandoff.installerHandoffRecords, #491), or null when none was sent or drafted. */
  installerHandoff?: InstallerHandoffRecord | null;
  /** PARKED UNTIL A DATE (2026-12-01 "finish buttons"): a person set the team's next step aside
   *  until `until` (YYYY-MM-DD) with a reason. Stored as given; whether it is still in force is read
   *  against the clock in decideNextStep (parkInForce). Optional so hand-built facts stay valid. */
  parked?: ParkRecord | null;
}

export interface ParkRecord { until: string; reason: string; by: string; at: string }

// awaiting_payment (#576): the application sits on the portal waiting on its fee — never "to stage".
const ON_PORTAL = new Set(["awaiting_human_submit", "submitted", "paused_for_human", "awaiting_payment"]);

/** How long a queued/started automatic chain (stage_step) reads as "automation running". A real
 *  chain takes about three minutes (2026-09-28: 2m45s on a Newberg job); past this it is stuck, and
 *  the page shows the real blockers again rather than "nothing to do". */
export const AUTO_CHAIN_FRESH_MS = 15 * 60 * 1000;

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const arr = out.get(k);
    if (arr) arr.push(r);
    else out.set(k, [r]);
  }
  return out;
}

function toRun(r: Row): RunLite {
  return {
    id: s(r.id),
    status: s(r.status),
    permitType: s(r.permit_type),
    startedAt: s(r.started_at),
    errorMessage: s(r.error_message),
    pauseReason: r.pause_reason == null || r.pause_reason === "" ? null : s(r.pause_reason),
  };
}

/**
 * Load the cheap facts for MANY projects in a fixed number of queries (plus isTrackDone for
 * projects that have tracking targets). Pure reads. `projects` must carry parserSnapshot —
 * requiredTracks reads it.
 */
export function loadNextStepFacts(db: AppDb, projects: ProjectRecord[]): Map<string, NextStepFacts> {
  const out = new Map<string, NextStepFacts>();
  if (!projects.length) return out;
  const ids = projects.map((p) => p.id);
  const ph = ids.map(() => "?").join(",");

  const openCorr = groupBy(
    db.query<Row>(`SELECT * FROM corrections WHERE project_id IN (${ph}) AND closed_at IS NULL ORDER BY created_at DESC`, ids).map(mapCorrection),
    (c) => c.projectId,
  );
  const runs = groupBy(
    db.query<Row>(
      `SELECT id, project_id, permit_type, status, started_at, error_message, pause_reason FROM portal_runs
        WHERE project_id IN (${ph}) AND COALESCE(run_type, '') <> 'correction_reopen'
        ORDER BY started_at DESC, rowid DESC`,
      ids,
    ),
    (r) => s(r.project_id),
  );
  const newestReopen = new Map<string, RunLite>();
  for (const r of db.query<Row>(
    `SELECT id, project_id, permit_type, status, started_at, error_message, pause_reason FROM portal_runs
      WHERE project_id IN (${ph}) AND run_type = 'correction_reopen' ORDER BY started_at DESC, rowid DESC`,
    ids,
  )) {
    if (!newestReopen.has(s(r.project_id))) newestReopen.set(s(r.project_id), toRun(r));
  }
  const filed = groupBy(
    db.query<Row>(`SELECT project_id, permit_type, submitted_at, application_number, permit_number FROM submissions WHERE project_id IN (${ph}) AND status = 'submitted' ORDER BY submitted_at DESC`, ids),
    (r) => s(r.project_id),
  );
  const jobs = new Map(
    db.query<Row>(
      `SELECT project_id, job_type, created_at FROM job_queue
        WHERE project_id IN (${ph}) AND status IN ('pending','running') AND job_type IN ('autopilot','prepare_submission')
        ORDER BY created_at ASC`,
      ids,
    ).map((r) => [s(r.project_id), { jobType: s(r.job_type), since: s(r.created_at) }] as const),
  );
  // THE AUTOMATIC CHAIN IS AUTOMATION RUNNING TOO (operator 2026-09-28, a real Newberg job: "Blocked
  // … Site / plot plan … attach it or split it out of the plan set … can we just not have it do this
  // automatically?"). It was doing it: the stage_step chain splits the plan set, reads the bill, runs
  // QC and finds/fills the official forms, and the page listed those very items as the operator's
  // work while the chain ran. A FRESH chain job (queued or started within AUTO_CHAIN_FRESH_MS) reads
  // as automation running; a stale one never does — a chain stuck behind a dead worker must not
  // read as "nothing to do" forever, so the real blockers show again once it is that old.
  const chainFreshSince = new Date(Date.now() - AUTO_CHAIN_FRESH_MS).toISOString();
  for (const r of db.query<Row>(
    `SELECT project_id, created_at, started_at, status, progress_note FROM job_queue
      WHERE project_id IN (${ph}) AND job_type = 'stage_step'
        AND ((status = 'pending' AND created_at >= ?) OR (status = 'running' AND COALESCE(started_at, created_at) >= ?))
      ORDER BY created_at ASC`,
    [...ids, chainFreshSince, chainFreshSince],
  )) {
    // Staging/autopilot in flight keeps its own (more specific) wording.
    if (jobs.has(s(r.project_id))) continue;
    // The step the RUNNING chain is on (its own progress note); a queued one has not started a step.
    const note = s(r.status) === "running" ? parseJobProgressNote(r.progress_note) : null;
    jobs.set(s(r.project_id), { jobType: "stage_step", since: s(r.created_at), ...(note ? { step: note } : {}) });
  }
  const qcFails = groupBy(
    db.query<Row>(`SELECT project_id, rule_name, message FROM qc_results WHERE project_id IN (${ph}) AND qc_status = 'fail' ORDER BY created_at DESC`, ids),
    (r) => s(r.project_id),
  );
  const qcRan = new Set(db.query<Row>(`SELECT DISTINCT project_id FROM qc_results WHERE project_id IN (${ph})`, ids).map((r) => s(r.project_id)));
  const pendingReview = groupBy(
    db.query<Row>(`SELECT project_id, field_name, issue_type, status FROM human_review_items WHERE project_id IN (${ph}) AND status = 'pending'`, ids),
    (r) => s(r.project_id),
  );
  const approvals = groupBy(
    db.query<Row>(`SELECT project_id, details FROM audit_logs WHERE project_id IN (${ph}) AND action = 'autopilot.approved'`, ids),
    (r) => s(r.project_id),
  );
  const withTargets = new Set(db.query<Row>(`SELECT DISTINCT project_id FROM permit_check_targets WHERE project_id IN (${ph}) AND active = 1`, ids).map((r) => s(r.project_id)));
  // The per-submission payment gate's inputs (assertSubmissionPaid), read without the quote
  // refresh it performs: the client's billing mode and each billing track's payment status.
  const clientIds = [...new Set(projects.map((p) => s(p.clientId)).filter(Boolean))];
  const perSubmissionClients = new Set(clientIds.length
    ? db.query<Row>(
        `SELECT id FROM clients WHERE id IN (${clientIds.map(() => "?").join(",")}) AND LOWER(COALESCE(billing_mode, '')) = 'per_submission'`,
        clientIds,
      ).map((r) => s(r.id))
    : []);
  // #732: the staging door's client gate and late-invoice hold, read once for the whole list.
  const clientRows = new Map(clientIds.length
    ? db.query<Row>(
        `SELECT id, company_name, legal_business_name, ccb_license_number FROM clients WHERE id IN (${clientIds.map(() => "?").join(",")})`,
        clientIds,
      ).map((r) => [s(r.id), { id: s(r.id), companyName: s(r.company_name), legalBusinessName: s(r.legal_business_name), ccbLicenseNumber: s(r.ccb_license_number) }] as const)
    : []);
  const holdsByClient = groupBy(
    clientIds.length ? listOverdueInvoices(db, null).filter((x) => x.holdsFilings && clientIds.includes(x.clientId)) : [],
    (x) => x.clientId,
  );
  const payments = groupBy(
    db.query<Row>(`SELECT project_id, track, status FROM submission_payments WHERE project_id IN (${ph})`, ids),
    (r) => s(r.project_id),
  );
  const numberedTargets = groupBy(
    db.query<Row>(
      `SELECT project_id, target_type, permit_type FROM permit_check_targets
        WHERE project_id IN (${ph}) AND active = 1 AND COALESCE(application_number, '') <> ''`,
      ids,
    ),
    (r) => s(r.project_id),
  );
  // The installer handoff email (#491), read only for handed-off projects.
  const handedOffIds = projects.filter((p) => p.status === "handoff_ready").map((p) => p.id);
  const handoffs = installerHandoffRecords(db, handedOffIds);
  // Parked jobs (migration v97) — one query; in force or not is decided against the clock later.
  const parks = new Map(db.query<Row>(
    `SELECT id, parked_until, parked_reason, parked_by, parked_at FROM projects WHERE id IN (${ph}) AND parked_until != ''`,
    ids,
  ).map((r) => [s(r.id), { until: s(r.parked_until), reason: s(r.parked_reason), by: s(r.parked_by), at: s(r.parked_at) }] as const));
  // A fee asked for (ready for issue, or an emailed fee request) that no Paid has answered (#576).
  const feeReadings = feeDueReadings(db, ids);
  const feePaid = feePaidMarks(db, ids);

  // #664: the utilities a person verified as filing inside the permit application — one query.
  const verifiedUtilityRows = verifiedFilingKeys(db);

  // #28: applications made on a two-stage agency whose plans are not marked as uploaded — one query.
  // (An older schema has no such table: nothing waits.)
  let secondStageRows: Row[] = [];
  try {
    secondStageRows = db.query<Row>(
      `SELECT project_id, track, system_name, first_stage_number, first_stage_at, invite_received_at, invite_subject
         FROM track_second_stages WHERE project_id IN (${ph}) AND uploaded_at = ''`,
      ids,
    );
  } catch { secondStageRows = []; }
  const secondStages = groupBy(secondStageRows, (r) => s(r.project_id));

  // A person's "do not stage again" holds (v107) — one query; each track's hold chosen by the same
  // selection the staging doors use (pickTrackHold). (An older schema has no such table: none held.)
  let holdRows: Row[] = [];
  try {
    holdRows = db.query<Row>(`SELECT project_id, track, reason, set_by, set_at FROM track_holds WHERE project_id IN (${ph}) ORDER BY set_at DESC`, ids);
  } catch { holdRows = []; }
  const holds = new Map<string, TrackHold[]>();
  for (const r of holdRows) {
    const list = holds.get(s(r.project_id)) ?? [];
    list.push({ track: s(r.track), reason: s(r.reason), setBy: s(r.set_by), setAt: s(r.set_at) });
    holds.set(s(r.project_id), list);
  }

  const stagedRunIds: string[] = [];
  const candidateRunIds: string[] = [];
  for (const project of projects) {
    const pid = project.id;
    const tracksRequired = requiredTracks(project);
    const projectRuns = (runs.get(pid) ?? []).map(toRun);
    const projectFiled = filed.get(pid) ?? [];
    const tracks: TrackFacts[] = tracksRequired.map((track) => {
      const family = trackPermitTypes(track);
      const familyRuns = projectRuns.filter((r) => family.includes(r.permitType));
      const filedRow = projectFiled.find((r) => family.includes(s(r.permit_type)));
      const staged = familyRuns.find((r) => r.status === "awaiting_human_submit") ?? null;
      if (staged) stagedRunIds.push(staged.id);
      // #282 — A PERSON'S SUBMIT IS HELD WHATEVER THE RUN'S STOP REASON: with no staged run, the newest
      // run that paused or failed (its window left open) may hold unsure numbers read after it.
      const candidateRun = staged ?? (familyRuns[0] && (familyRuns[0].status === "paused_for_human" || familyRuns[0].status === "failed") ? familyRuns[0] : null);
      if (candidateRun && candidateRun !== staged) candidateRunIds.push(candidateRun.id);
      const kind = track === "nem" ? "nem" : "permit";
      // A numbered tracking target is evidence of a filing: its own tag, or (like isTrackDone's
      // pool) an untagged target of this kind that no required track claims.
      const claimed = new Set(tracksRequired.flatMap(trackPermitTypes));
      const ownsTarget = (r: Row): boolean => family.includes(s(r.permit_type))
        || (trackKind(s(r.target_type), s(r.permit_type)) === kind && !claimed.has(s(r.permit_type)));
      const targetEvidence = (numberedTargets.get(pid) ?? []).some(ownsTarget);
      const feeAsk = trackFeeDueFrom(feeReadings.get(pid) ?? [], feePaid.get(pid) ?? [], track, family, kind, claimed);
      const second = (secondStages.get(pid) ?? []).find((r) => s(r.track) === track);
      const hold = pickTrackHold(holds.get(pid) ?? [], track, tracksRequired);
      return {
        track,
        filed: Boolean(filedRow) || targetEvidence,
        filedAt: filedRow ? s(filedRow.submitted_at) || null : null,
        ...(filedRow ? { filedNumber: s(filedRow.application_number) || s(filedRow.permit_number) } : {}),
        ...(hold ? { held: { reason: hold.reason, by: hold.setBy, at: hold.setAt, track: hold.track } } : {}),
        done: withTargets.has(pid) ? isTrackDone(db, pid, track, tracksRequired) : false,
        latestRun: familyRuns[0] ?? null,
        // An application made by hand on a two-stage agency (#28) is on the portal with no run of ours.
        onPortal: familyRuns.some((r) => ON_PORTAL.has(r.status)) || Boolean(second),
        stagedRun: staged,
        ...(candidateRun ? { candidateRunId: candidateRun.id } : {}),
        gapFillMissing: [],
        // THIS track's filing reads ready-for-issue — not "some permit filing does". Matched by kind
        // alone, one permit's fee made every permit track "approved", and the banner told the
        // operator the electrical permit was approved while it sat in plan review.
        // A person's Paid since the reading clears it (feeDue.ts, the card's answer too).
        feeDue: Boolean(feeAsk),
        feeDueApproved: Boolean(feeAsk?.approved),
        paymentDue: perSubmissionClients.has(s(project.clientId))
          && !(payments.get(pid) ?? []).some((r) => s(r.track) === billingTrack(track) && (s(r.status) === "paid" || s(r.status) === "waived")),
        // A registry read (permitProcess), never the db — the "reads write nothing" invariant holds.
        agency: track === "nem" ? s(project.utility).trim() : issuingAuthorityForTrack(project, track),
        ...(second ? { secondStage: {
          system: s(second.system_name), number: s(second.first_stage_number), since: s(second.first_stage_at),
          inviteAt: s(second.invite_received_at) || (s(second.invite_subject) ? s(second.first_stage_at) : null),
        } } : {}),
      };
    });
    // #664: the NEM track of a with-permit utility follows the permit tracks while it has no
    // evidence of its own (no run, no filing, no finished target).
    const nemFacts = tracks.find((t) => t.track === "nem");
    if (nemFacts && !nemFacts.filed && !nemFacts.done && !nemFacts.latestRun
      && filedWithPermitFromKeys(verifiedUtilityRows, s(project.state), s(project.utility))) {
      const permits = tracks.filter((t) => t.track !== "nem");
      nemFacts.followsPermit = true;
      nemFacts.filed = permits.length > 0 && permits.every((t) => t.filed);
      nemFacts.filedAt = nemFacts.filed ? permits.map((t) => t.filedAt ?? "").filter(Boolean).sort()[0] ?? null : null;
    }
    const pending = (pendingReview.get(pid) ?? []).map((r) => ({ status: "pending", fieldName: s(r.field_name), issueType: s(r.issue_type) }));
    const status = project.status;
    let operatorHold: NextStepFacts["operatorHold"] = null;
    if (status === "blocked") {
      const since = db.get<Row>(
        "SELECT created_at FROM audit_logs WHERE project_id = ? AND action = 'project.status_overridden' ORDER BY created_at DESC LIMIT 1",
        [pid],
      );
      operatorHold = { reason: operatorHoldReason(db, pid) ?? "(no reason recorded)", since: since ? s(since.created_at) : null };
    }
    out.set(pid, {
      projectId: pid,
      status,
      stageDetail: s(project.stageDetail),
      archived: Boolean(s(project.archivedAt)),
      ahj: s(project.ahj).trim(),
      utility: s(project.utility).trim(),
      operatorHold,
      classHold: (() => {
        // The same read every door makes (projectClassHold — the stored row), never a second derivation.
        const cs = projectClassStatusFor(db, pid);
        return cs?.held && cs.holdReason ? { reason: cs.holdReason, commercial: cs.projectClass === "commercial" } : null;
      })(),
      openCorrections: openCorr.get(pid) ?? [],
      jobInFlight: jobs.get(pid) ?? null,
      tracks,
      reopenPause: newestReopen.get(pid)?.status === "paused_for_human" && (openCorr.get(pid) ?? []).length ? newestReopen.get(pid)! : null,
      qcRan: qcRan.has(pid),
      qcFails: (qcFails.get(pid) ?? []).map((r) => ({ ruleName: s(r.rule_name), message: s(r.message) })),
      qcReview: pending.filter(isCriticalReviewItem).map((r) => ({ issueType: r.issueType, fieldName: r.fieldName })),
      portalReadings: pending.filter((r) => r.fieldName === "permit_status").length,
      approvedRunIds: (approvals.get(pid) ?? []).map((r) => s(parseJson<Row>(s(r.details), {}).portalRunId)).filter(Boolean),
      clientRefusal: clientStagingRefusal(project, project.clientId ? clientRows.get(s(project.clientId)) ?? null : null),
      billingHold: (holdsByClient.get(s(project.clientId)) ?? []).map((h) => ({ number: h.number, dueTotalUsd: h.dueTotalUsd, daysLate: h.daysLate })),
      ...(status === "handoff_ready" ? { installerHandoff: handoffs.get(pid) ?? null } : {}),
      ...(parks.has(pid) ? { parked: parks.get(pid)! } : {}),
    });
  }

  // Gap-fill lists for the staged drafts only (result_json can be large; never load it for all runs).
  if (stagedRunIds.length) {
    const rph = stagedRunIds.map(() => "?").join(",");
    const stagedRows = db.query<Row>(`SELECT id, result_json, submit_capture_candidates FROM portal_runs WHERE id IN (${rph})`, stagedRunIds);
    const gaps = new Map(stagedRows.map((r) => [s(r.id), reviewInfoFromResultJson(r.result_json).gapFillMissing] as const));
    // THE SIGNATURE PART OF THE NEM FLOW (#310): the staged run's review state, moved on by a person's
    // "I sent the signature request" recorded after it. Read-only, like everything here.
    const reviewStates = new Map(stagedRows.map((r) => [s(r.id), s(parseJson<Row>(s(r.result_json) || "{}", {}).reviewState)] as const));
    const candidates = new Map(stagedRows.map((r) => [s(r.id), recordCandidatesOf(r.submit_capture_candidates)] as const));
    const confirmations = groupBy(
      db.query<Row>(`SELECT project_id, details, created_at FROM audit_logs WHERE project_id IN (${ph}) AND action = ?`, [...ids, SIGNATURE_REQUEST_CONFIRMED_ACTION]),
      (r) => s(r.project_id),
    );
    for (const facts of out.values()) {
      for (const t of facts.tracks) {
        if (!t.stagedRun) continue;
        t.gapFillMissing = gaps.get(t.stagedRun.id) ?? [];
        const held = candidates.get(t.stagedRun.id) ?? [];
        if (held.length) t.recordCandidates = held;
        const reviewState = reviewStates.get(t.stagedRun.id) ?? "";
        if (t.track !== "nem" || !reviewState) continue;
        const view = reduceNemSignatureState([
          { kind: "run", reviewState, at: t.stagedRun.startedAt },
          ...(confirmations.get(facts.projectId) ?? []).map((r) => ({ kind: "confirmed" as const, by: s(parseJson<Row>(s(r.details) || "{}", {}).confirmedBy), at: s(r.created_at) })),
        ], null);
        if (view) t.signatureState = view.state;
      }
    }
  }
  // #282 — the unsure numbers held on a track's newest run that paused or failed with its window left
  // open (no staged run): only the candidates column is read, never result_json.
  if (candidateRunIds.length) {
    const cph = candidateRunIds.map(() => "?").join(",");
    const held = new Map(db.query<Row>(`SELECT id, submit_capture_candidates FROM portal_runs WHERE id IN (${cph})`, candidateRunIds)
      .map((r) => [s(r.id), recordCandidatesOf(r.submit_capture_candidates)] as const));
    for (const facts of out.values()) {
      for (const t of facts.tracks) {
        if (t.stagedRun || !t.candidateRunId) continue;
        const list = held.get(t.candidateRunId) ?? [];
        if (list.length) t.recordCandidates = list;
      }
    }
  }
  return out;
}

/** The staged run's held candidates (repository.recordSubmitCaptureCandidates), defensively read:
 *  only a non-empty number survives, and only an http(s) link. */
function recordCandidatesOf(raw: unknown): NonNullable<TrackFacts["recordCandidates"]> {
  const parsed = parseJson<{ candidates?: unknown }>(s(raw) || "{}", {});
  const list = Array.isArray(parsed?.candidates) ? parsed.candidates as Array<Record<string, unknown>> : [];
  return list
    .map((c) => ({
      recordNumber: s(c?.recordNumber).trim(),
      recordLink: /^https?:\/\//i.test(s(c?.recordLink)) ? s(c?.recordLink) : "",
      source: (s(c?.source) === "account_list" ? "account_list" : "completion_page") as "completion_page" | "account_list",
    }))
    .filter((c) => c.recordNumber)
    .slice(0, 5);
}

// ── The rule table ──────────────────────────────────────────────────────────────────────

/** Every button id the rule table can emit — a test checks each exists in dashboard.html. */
export const NEXT_STEP_BUTTON_IDS = [
  "applyStatusOverrideBtn",
  "runQcBtn",
  "openReviewerPacketBtn",
  "approveSubmitBtn",
  "startAutopilotBtn",
  "addPermitTargetBtn",
  "copyHandoffPacketBtn",
  "sendHandoffPacketBtn",
  "confirmProjectClassBtn",
] as const;
/** Every fixTarget id the rule table can emit — same test. */
export const NEXT_STEP_FIX_TARGETS = [
  "statusOverrideWrap",
  "correctionsPanel",
  "portalRuns",
  "portalRunsPinned",
  "qcResults",
  "reviewItems",
  "submitGate",
  "gapFillList",
  "confirmationForm",
  "submittalTracks",
  "permitTargets",
  "paymentPanel",
  "projectClassPanel",
] as const;
type ButtonId = typeof NEXT_STEP_BUTTON_IDS[number];
type FixTarget = typeof NEXT_STEP_FIX_TARGETS[number];

// A gate blocker as the ask it makes (the check's title names the CHECK, not the problem —
// "Required documents attached" is what passing looks like). The full nextAction rides in `why`.
const GATE_BLOCKER_ASK: Record<string, string> = {
  "single-project-record": "project fields are missing",
  "submitting-client": "assign the submitting client and its CCB number",
  "permit-path": "confirm the permit path (prescriptive vs engineered)",
  "qc-human-review": "QC failures or pending review items",
  "permit-requirements": "the designer has to clear the reviewer findings",
  // The fix is per document (find the form / upload the blank, or attach / split out) — it rides
  // in the check's nextAction, the `why` line; the headline names only the problem.
  "document-inventory": "required document(s) are missing",
};

/** The headline tail for a NEM draft held at the signature part of its flow (rule 10a, #310). */
const SIGNATURE_HOLD_HEADLINE: Record<string, string> = {
  awaiting_signature_request: "is staged to its signature step — click Request Signatures on the portal and confirm it on the track card, or approve a run that clicks it.",
  signature_request_unconfirmed: "has a signature request the portal did not confirm — check the portal's signature status before anyone clicks it again.",
  awaiting_customer_signature: "is waiting on the homeowner's DocuSign signature — press Check signature now on the track card once they have signed.",
  ready_to_submit: "is signed by the homeowner — stage it again to reach step 5's Submit.",
};

const TRACK_NAME: Record<SubmittalTrackType, string> = {
  nem: "interconnection (NEM)",
  building: "building permit",
  electrical: "electrical permit",
  combo: "permit",
  permit: "permit",
  mpu: "panel-upgrade permit",
};

function joinNames(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}
function trackList(tracks: TrackFacts[]): string {
  return joinNames(tracks.map((t) => TRACK_NAME[t.track]));
}
/** Who issues this track (TrackFacts.agency — the one predicate), else the facts record's AHJ /
 *  utility. Dry run 2026-09-28, B13: every permit track used to be named as the AHJ's. */
function agencyOf(facts: NextStepFacts, t: TrackFacts): string {
  const own = String(t.agency ?? "").trim();
  if (own) return own;
  return t.track === "nem" ? (facts.utility || "the utility") : (facts.ahj || "the AHJ");
}
/** A track named WITH its issuer — "the building permit (City of X)", "the interconnection (NEM) with
 *  Utility Y". Names who issues it, never whose portal it is (a statewide portal hosts many agencies). */
function trackWithAgency(facts: NextStepFacts, t: TrackFacts): string {
  return t.track === "nem" ? `${TRACK_NAME[t.track]} with ${agencyOf(facts, t)}` : `${TRACK_NAME[t.track]} (${agencyOf(facts, t)})`;
}
function tracksWithAgency(facts: NextStepFacts, tracks: TrackFacts[]): string {
  return joinNames(tracks.map((t) => trackWithAgency(facts, t)));
}
const isAre = (n: number): string => (n === 1 ? "is" : "are");
function why(text: string, fixTarget?: FixTarget): NextStepWhy {
  return fixTarget ? { text: text.slice(0, 240), fixTarget } : { text: text.slice(0, 240) };
}
function btn(id: ButtonId, label: string): { id: string; label: string } {
  return { id, label };
}

const BUCKET_OWNER: Record<string, { who: NextStepWho; ask: string }> = {
  A_we_fix: { who: "me", ask: "fix what the reviewer asked for and resubmit" },
  B_designer_fix: { who: "designer", ask: "the designer has to return revised plans" },
  C_reviewer_clarification: { who: "me", ask: "answer the reviewer's question" },
};
function correctionOwner(c: CorrectionRecord): { who: NextStepWho; ask: string } {
  return BUCKET_OWNER[c.correctionBucket] ?? { who: "me", ask: "triage it and draft the reply" };
}
function correctionWhy(c: CorrectionRecord): NextStepWhy {
  const owner = correctionOwner(c);
  return why(`Correction opened ${c.createdAt.slice(0, 10)}, due ${c.dueAt ?? "?"} — ${owner.ask}.`, "correctionsPanel");
}

/**
 * THE RULE TABLE. Pure: facts in, one answer out. First match wins (order documented at the top
 * of this file). `gateChecked` is true only when facts.gate was supplied. Then a park in force sets a
 * team step aside (applyPark) — it never changes the rule table's own answer underneath.
 */
export function decideNextStep(facts: NextStepFacts, now: number = Date.now()): NextStep {
  const step = decideNextStepUnparked(facts);
  // A PARK COVERS WHAT WAS THERE WHEN IT WAS SET, never news after it: a correction recorded since,
  // or a step whose own clock started since (a fee asked for, a reading), is shown as it is.
  const park = facts.parked ?? null;
  const newsSincePark = Boolean(park?.at) && (
    facts.openCorrections.some((c) => String(c.createdAt) > park!.at)
    || (Boolean(step.since) && String(step.since) > park!.at)
  );
  return applyPark(step, newsSincePark ? null : park, now);
}

/** PARK NEVER HIDES THESE: a clock is running or a live draft / browser waits on a person (a security
 *  code, a fee page, a draft on a portal, an approved filing to make, an overdue correction), or the
 *  answer is not known. A park set while one of these is the step simply does not apply until it
 *  clears. (Any answer with a draft on a portal is refused too: stepParkable reads hasStagedDraft.) */
export const PARK_NEVER_HIDES: ReadonlySet<NextStepKey> = new Set<NextStepKey>([
  "portal_paused", "payment_needed", "staged_awaiting_submit", "resubmit_awaiting_me", "approved_awaiting_filing",
  "correction_overdue", "unknown",
]);

/** Is this park in force now? Until the START of its date (local midnight): on the date it is back. */
export function parkInForce(park: ParkRecord | null | undefined, now: number = Date.now()): boolean {
  if (!park || !/^\d{4}-\d{2}-\d{2}$/.test(park.until)) return false;
  const back = new Date(`${park.until}T00:00:00`).getTime();
  return Number.isFinite(back) && now < back;
}

/** May a person park this answer? The team's own, not finished, not one PARK_NEVER_HIDES. The banner's
 *  "Park until…" and the park route ask this one question (NextStep.parkable). */
export function stepParkable(step: Pick<NextStep, "key" | "who" | "urgency" | "hasStagedDraft">): boolean {
  return step.who === "me" && step.urgency !== "done" && !PARK_NEVER_HIDES.has(step.key) && !step.hasStagedDraft;
}

/**
 * PARKED UNTIL A DATE (2026-12-01 "finish buttons"). A park in force on a parkable answer turns it
 * into `parked` (nobody / waiting — never done): the headline names the date, the person and the
 * reason, and the first why is the step it set aside, so nothing reads as finished. Every flag the
 * rule table computed (allFiled, hasStagedDraft, record candidates, client asks) carries through.
 * Past the date, or on a step a park may not hide, the answer is the rule table's own.
 */
function applyPark(step: NextStep, park: ParkRecord | null, now: number): NextStep {
  const parkable = stepParkable(step);
  if (!park || !parkInForce(park, now) || !parkable) return parkable ? { ...step, parkable: true } : step;
  return {
    ...step,
    key: "parked",
    who: "nobody",
    urgency: "waiting",
    headline: `Parked until ${park.until} by ${park.by || "a person"}: ${park.reason}`,
    why: [{ text: `Set aside: ${step.headline}` }, ...step.why].slice(0, 3),
    button: null,
    since: park.at || step.since,
    parked: { until: park.until, reason: park.reason, by: park.by, at: park.at },
  };
}

function decideNextStepUnparked(facts: NextStepFacts): NextStep {
  const stageIndex = stageForStatus(facts.status).index;
  const gateChecked = Boolean(facts.gate);
  // A track that rides in the permit application (#664) is unfinished only THROUGH the permit: it is
  // never staged, held or failed on its own.
  const unfinished = facts.tracks.filter((t) => !t.filed && !t.done && !t.followsPermit);
  // A PERSON'S HOLD (v107): a held track is still unfinished (never "all filed"), but it is never one
  // to stage, re-stage or approve — every staging rule below reads `stageable`, never the held ones.
  const heldTracks = unfinished.filter((t) => t.held);
  const stageable = unfinished.filter((t) => !t.held);
  // What a PERSON recorded as filed, with the number they captured (never a tracking card's number).
  const filedTracks = facts.tracks.filter((t) => t.filedNumber !== undefined).map((t) => ({ track: t.track, number: t.filedNumber ?? "" }));
  // THE THREE FLAGS THE CLIENT USED TO RE-DERIVE FROM `key` — each computed here, once, from the
  // facts (allFiled, hasStagedDraft) or from where the rule table actually stopped
  // (gateCanOverrule), so a reordered rule cannot leave a client-side key list behind.
  const allFiled = facts.tracks.length > 0 && unfinished.length === 0;
  const hasStagedDraft = !facts.archived && (stageable.some((t) => t.stagedRun) || facts.status === "awaiting_human_resubmit");
  // WHAT A PERSON MAY CONFIRM WITH ONE CLICK (#400), whatever the answer's key: numbers read after
  // their submit that were not sure enough to write. Carried on every answer of an unarchived job.
  const recordCandidates: SubmitCaptureCandidate[] = facts.archived ? [] : unfinished.flatMap((t) => (t.candidateRunId && t.recordCandidates?.length
    ? t.recordCandidates.map((c) => ({ runId: t.candidateRunId!, track: t.track, ...c }))
    : []));
  // Set once evaluation passes rule 7 (the submit gate). An answer produced after it, on a list
  // tier that never ran the gate, with something still to file, is one rule 7 could have pre-empted.
  let passedGateRule = false;
  const make = (
    key: NextStep["key"], who: NextStepWho, urgency: NextStepUrgency, headline: string,
    whys: NextStepWhy[], button: NextStep["button"], since?: string | null,
  ): NextStep => ({
    key, who, urgency, headline, why: whys.slice(0, 3), button, stageIndex,
    ...(since ? { since } : {}), gateChecked,
    allFiled,
    gateCanOverrule: passedGateRule && !gateChecked && unfinished.length > 0,
    hasStagedDraft,
    ...(recordCandidates.length ? { recordCandidates } : {}),
    ...(!facts.archived && facts.clientAsks?.length ? { clientAsks: facts.clientAsks } : {}),
    ...(!facts.archived && filedTracks.length ? { filedTracks } : {}),
    ...(!facts.archived && heldTracks.length ? { heldTracks: heldTracks.map((t) => t.track) } : {}),
  });

  if (facts.archived) return make("archived", "nobody", "done", "Archived — nothing is asked of anyone.", [], null);

  // 1. The operator's own stop.
  if (facts.operatorHold) {
    return make("operator_blocked", "me", "today",
      "Blocked by an operator — nothing is staged or filed until the block is lifted.",
      [why(`Reason given: ${facts.operatorHold.reason}`, "statusOverrideWrap")],
      btn("applyStatusOverrideBtn", "Change status"), facts.operatorHold.since);
  }

  // 1b. The job is held for a person by its class (#688) while something is still to file: nothing
  // below (QC, the gate, staging) is automation's to do. A commercial job a person filed by hand
  // falls through to the tracking steps like any other.
  if (facts.classHold && unfinished.length) {
    return facts.classHold.commercial
      ? make("class_held", "me", "today",
        "Commercial job — held for a person. Automation does not stage, replay or file it; file it by hand.",
        [why(facts.classHold.reason, "projectClassPanel")], null)
      : make("class_held", "me", "today",
        "Probably commercial — confirm the job's class. Automation holds it until a person does.",
        [why(facts.classHold.reason, "projectClassPanel")], btn("confirmProjectClassBtn", "Confirm class"));
  }

  // 2. An agency stopped a filing and our clock ran out.
  const overdue = facts.openCorrections.filter((c) => c.isOverdue).sort((a, b) => String(a.dueAt).localeCompare(String(b.dueAt)));
  if (overdue.length) {
    const first = overdue[0];
    const owner = correctionOwner(first);
    return make("correction_overdue", owner.who, "overdue",
      `A correction is overdue (was due ${first.dueAt}) — ${owner.ask}.`,
      overdue.map(correctionWhy), null, first.dueAt);
  }

  // 3a. A filing waits on a fee (#576): the person who pays is told what, where, and how to get
  //     back — never MFA wording, never "stage again" (staging is refused while it waits).
  const awaitingPayment = unfinished.filter((t) => t.latestRun?.status === "awaiting_payment");
  if (awaitingPayment.length && !facts.reopenPause) {
    const first = awaitingPayment[0];
    const sentence = first.latestRun?.errorMessage || paymentNeededForRun(null);
    return make("payment_needed", "me", "today",
      awaitingPayment.length === 1 ? `${TRACK_NAME[first.track]}: ${sentence}` : `${trackList(awaitingPayment)}: ${sentence}`,
      awaitingPayment.map((t) => why(`${TRACK_NAME[t.track]}: stopped on the fee ${t.latestRun?.startedAt.slice(0, 16).replace("T", " ")} — automation never pays.`, "submittalTracks")),
      null, first.latestRun?.startedAt);
  }

  // 3. A live browser is waiting on a human.
  const paused = unfinished.filter((t) => t.latestRun?.status === "paused_for_human");
  if (facts.reopenPause) {
    return make("portal_paused", "me", "today",
      `The correction reopen on the portal is paused (${pauseReasonLabel(facts.reopenPause.pauseReason)}) — finish it in the open browser.`,
      [why(`Paused ${facts.reopenPause.startedAt.slice(0, 16).replace("T", " ")}`, "portalRuns")], null, facts.reopenPause.startedAt);
  }
  if (paused.length) {
    // A replay that stopped BEFORE the review page left a draft on the portal: staging again would
    // start a second one. The person finishes that page, continues to review, and submits there.
    const beforeReview = paused[0].latestRun?.pauseReason === "stopped_before_review";
    // THE RUN'S OWN REASON (shared/src/pauseReason.ts), never a raw code or a blanket "MFA". No pause
    // is told to "stage again" outright: even a security-code / CAPTCHA pause can come after a draft
    // exists (mid-run, on the review page), and a second stage would open a second application.
    const reason = paused[0].latestRun?.pauseReason;
    return make("portal_paused", "me", "today",
      beforeReview
        ? `The ${trackList(paused)} portal run stopped before the portal's review page — finish that page in the open browser (every attachment listed), continue to review, verify and submit there, then record the confirmation.`
        : `The ${trackList(paused)} portal run is paused (${pauseReasonLabel(reason)}) — finish it in the open browser${paused.some((t) => t.held) ? " (the track is on hold: it is not staged again)" : "; check the portal for a draft before staging again"}.`,
      paused.map((t) => why(`${TRACK_NAME[t.track]}: paused ${t.latestRun?.startedAt.slice(0, 16).replace("T", " ")}${t.latestRun?.errorMessage ? ` — ${t.latestRun.errorMessage.slice(0, 240)}` : ""}`, "portalRuns")),
      null, paused[0].latestRun?.startedAt);
  }

  // 4. Automation is already doing the next thing.
  if (facts.jobInFlight) {
    // The step the chain is on, as a why line ("Checking the AHJ's required official forms… (started
    // HH:MM UTC)") — a six-minute form search on a never-seen AHJ otherwise reads as nothing happening
    // (operator 2026-09-28: "it looks like its getting lost finding the forms").
    const step = facts.jobInFlight.step;
    return make("automation_running", "nobody", "waiting",
      facts.jobInFlight.jobType === "stage_step"
        ? "Preparing this project automatically — splitting the plan set, reading the bill, running QC and finding/filling the official forms. Nothing to do until it finishes."
        : `${facts.jobInFlight.jobType === "autopilot" ? "Autopilot" : "Staging"} is running — nothing to do until it finishes.`,
      step ? [why(`${step.label} (${startedAtLabel(step.since)})`)] : [], null, facts.jobInFlight.since);
  }

  // 4b. EVERY TRACK STILL TO FILE IS ON A PERSON'S HOLD ("do not stage again", v107): nothing below is
  //     automation's or a Stage's to do. Said with who held it and why; never "stage it again".
  if (heldTracks.length && !stageable.length) {
    const first = heldTracks[0];
    return make("track_held", "me", "today",
      `The ${trackList(heldTracks)} ${heldTracks.length === 1 ? "is" : "are"} on hold — do not stage ${heldTracks.length === 1 ? "it" : "them"} again. A person clears the hold on the track card when it may be staged.`,
      heldTracks.map((t) => why(`${TRACK_NAME[t.track]}: held by ${t.held!.by} on ${t.held!.at.slice(0, 10)} — ${t.held!.reason}`, "submittalTracks")),
      null, first.held!.at);
  }

  // 5. The newest staging attempt for a track failed AND no draft of it sits on the portal. A
  //    failed RE-run does not un-stage an earlier draft — that track is staged, not failed.
  const failed = stageable.filter(stagingFailedFor);
  if (failed.length) {
    return make("staging_failed", "me", "today",
      `Staging failed for the ${trackList(failed)} — the newest run did not reach the review screen. Check the portal run, fix the cause, then stage it again.`,
      failed.map((t) => why(`${TRACK_NAME[t.track]}: ${t.latestRun?.errorMessage || "no error message recorded — see the run's debug bundle"}`, "portalRuns")),
      null, failed[0].latestRun?.startedAt);
  }

  // 6. QC work — only while something is still to be filed.
  if (unfinished.length) {
    if (!facts.qcRan && facts.status === "parsed") {
      return make("qc_not_run", "me", "today", "Run QC to check the data read from the plan set.", [], btn("runQcBtn", "Run QC"));
    }
    if (facts.qcFails.length) {
      return make("qc_failed", "me", "today",
        `QC found ${facts.qcFails.length} problem(s) in the project data — correct them, then re-run QC.`,
        facts.qcFails.map((f) => why(`${f.ruleName}: ${f.message}`, "qcResults")),
        btn("runQcBtn", "Re-run QC"));
    }
    if (facts.qcReview.length) {
      return make("qc_review_pending", "me", "today",
        `${facts.qcReview.length} extracted value(s) need a person's check before staging.`,
        facts.qcReview.map((r) => why(r.issueType || r.fieldName, "reviewItems")), null);
    }
  }

  // 7. Submit-gate / reviewer blockers (detail tier) — only those that hold a filing still to be
  //    made (gateScope: a structural finding does not hold a utility application that is all that
  //    is left, and a blocker holding only filed tracks holds nothing).
  const holding = facts.gate?.decision === "blocked"
    ? facts.gate.blockers.filter((b) => unfinished.some((t) => gateBlockerHoldsTrack(b, t.track)))
    : [];
  if (unfinished.length && holding.length) {
    // Reviewer findings / learned rejection patterns are the DESIGNER's to fix (the plan set
    // changes); every other gate blocker (fields, client/CCB, permit path, documents to attach)
    // is the operator's. The headline is the first blocker's own next action, not its check name.
    const first = holding[0];
    const designer = first.id === "permit-requirements";
    const more = holding.length > 1 ? ` (+${holding.length - 1} more)` : "";
    // Name the filings it holds when it does not hold them all.
    const heldTracks = unfinished.filter((t) => holding.some((b) => gateBlockerHoldsTrack(b, t.track)));
    const partial = heldTracks.length < unfinished.length ? ` — it holds the ${trackList(heldTracks)}` : "";
    return make("gate_blocked", designer ? "designer" : "me", "today",
      `The submit gate is blocked: ${GATE_BLOCKER_ASK[first.id] ?? first.title.toLowerCase()}${more}${partial}.`,
      holding.map((b) => why(b.nextAction, "submitGate")),
      designer ? btn("openReviewerPacketBtn", "Open Correction Packet") : null);
  }
  passedGateRule = true;

  // 8. A staged draft has required portal fields the project has no data for.
  const gapTracks = stageable.filter((t) => t.stagedRun && t.gapFillMissing.length);
  if (gapTracks.length) {
    const fields = [...new Set(gapTracks.flatMap((t) => t.gapFillMissing))];
    return make("gap_fill_missing", "me", "today",
      `The staged ${trackList(gapTracks)} left ${fields.length} required portal field(s) blank because the project has no data for them — add the data, then re-stage.`,
      [why(`Missing: ${fields.slice(0, 8).join(", ")}${fields.length > 8 ? ", …" : ""}`, "gapFillList")], null,
      gapTracks[0].stagedRun?.startedAt);
  }

  // 9. A reopened correction form waits for the human resubmit.
  if (facts.status === "awaiting_human_resubmit") {
    return make("resubmit_awaiting_me", "me", "today",
      "The correction form is reopened on the portal — review it, click the portal's resubmit yourself, then mark it resubmitted.",
      facts.openCorrections.map(correctionWhy), null);
  }

  // 10a. A STAGED NEM DRAFT AT THE SIGNATURE PART OF ITS FLOW (#310) is not a draft to approve and
  // submit: the filing waits on Request Signatures, or on the homeowner's DocuSign signature. Said
  // as such, and never as filed. Signed and staged up to the Submit is an ordinary staged draft (10).
  const signatureHeld = stageable.filter((t) => t.stagedRun && t.signatureState && SIGNATURE_HOLD_HEADLINE[t.signatureState]);
  const staged = stageable.filter((t) => t.stagedRun && !signatureHeld.includes(t));
  if (signatureHeld.length && !staged.length) {
    const t = signatureHeld[0];
    const waitsOnHomeowner = t.signatureState === "awaiting_customer_signature";
    return make("awaiting_signature", waitsOnHomeowner ? "customer" : "me", waitsOnHomeowner ? "waiting" : "today",
      `The ${trackWithAgency(facts, t)} application ${SIGNATURE_HOLD_HEADLINE[t.signatureState!]}`,
      [why("It is an unsubmitted draft on the utility portal until step 5's Submit — nothing is filed yet.", "submittalTracks")],
      null, t.stagedRun!.startedAt);
  }
  // 10/11. Staged drafts waiting on a person (per track).
  if (staged.length) {
    const approvedRuns = new Set(facts.approvedRunIds);
    const awaitingApproval = staged.filter((t) => !approvedRuns.has(t.stagedRun!.id));
    const approved = staged.filter((t) => approvedRuns.has(t.stagedRun!.id));
    // WHAT IS NOT STAGED YET IS NAMED HERE TOO (dry run 2026-09-28, B13). Rule 10 outranks rule 14
    // on purpose (a draft on the portal waits for a person), so "Ready to stage the electrical
    // permit and interconnection" could never fire while the building draft waited — and an operator
    // who read "Approve & Submit the building permit", filed it and stopped left two tracks unfiled.
    const notStaged = stageable.filter((t) => !t.onPortal);
    const notStagedTail = notStaged.length
      ? ` The ${trackList(notStaged)} ${isAre(notStaged.length)} not staged yet — stage ${notStaged.length === 1 ? "it" : "them"} next.`
      : "";
    const notStagedWhy = notStaged.length
      ? [why(`Not staged yet: ${tracksWithAgency(facts, notStaged)} — Stage portals skips a track already on the portal.`, "submittalTracks")]
      : [];
    if (awaitingApproval.length) {
      // The draft Approve acts on is the NEWEST awaiting one (autopilot.awaitingPortalRun); it is
      // refused only by a reviewer blocker that holds ITS track (gateScope — the filter
      // getAutopilotState's canApprove applies too).
      const newest = [...awaitingApproval].sort((a, b) => String(b.stagedRun!.startedAt).localeCompare(String(a.stagedRun!.startedAt)))[0];
      const approveRefused = reviewerBlockersFor(facts.reviewerBlockers ?? [], newest.track).length > 0;
      // EACH TRACK WITH ITS OWN ISSUER, and the verbs agree with the count. One merged "the X, Y and
      // Z application is staged on the A and B portal" read as one filing on one portal — it is one
      // draft per track, each reviewed and submitted on its own.
      const what = awaitingApproval.length === 1
        ? `The ${trackWithAgency(facts, awaitingApproval[0])} application is staged on its portal`
        : `Staged for review: the ${tracksWithAgency(facts, awaitingApproval)}`;
      // ONE APPROVE ACTION, ONE MEANING (#423). The button below takes the operator to the rail's
      // Approve & auto-submit, which opens the track card's own door (the approver prompt, then
      // prepare-submission { track, autoSubmit: true, approverName }): it starts its own run of the
      // newest draft's filing from the start of the application, and the bot clicks submit only
      // through the one gate (rule 1). It used to read "Approve & Submit" and record an approval that
      // filed nothing. On NEM the door is HELD while a draft is staged (#435, owner ruling 2026-10-31
      // "One click now"): a run from the start would stop on that draft or open a second
      // application, so the draft is finished by hand and no Approve button is offered.
      const approveHeld = newest.track === "nem";
      const ask = approveHeld
        ? (awaitingApproval.length === 1
          ? (gateChecked ? "review it and click its submit on the portal yourself." : "review it (the project page checks the gate first), then click its submit on the portal yourself.")
          : (gateChecked ? "review each on its own portal and click its submit yourself." : "review each on its own portal (the project page checks the gate first) and click its submit yourself."))
        : awaitingApproval.length === 1
          ? (gateChecked ? "review it, then click its submit yourself or press Approve & auto-submit." : "review it (the project page checks the gate before approval).")
          : (gateChecked ? "review each on its own portal, then click its submit yourself or press Approve & auto-submit for the newest." : "review each on its own portal (the project page checks the gate before approval).");
      const many = awaitingApproval.length > 1;
      const newestName = TRACK_NAME[newest.track];
      const approveWhy = approveHeld
        ? why(many
          ? `Approve & auto-submit acts on the newest draft only — the ${newestName} — and is held while that draft is staged: it would start a new run from the start of the application. Finish each draft on its portal yourself.`
          : `Approve & auto-submit is held while the ${newestName} has a staged draft: it would start a new run from the start of the application. Finish the draft on the portal yourself.`, "portalRunsPinned")
        : why(`${many ? `Approve & auto-submit acts on the newest draft only — the ${newestName} — and starts its own run of it` : `Approve & auto-submit starts its own run of the ${newestName}`} under your named approval; the bot clicks submit only with the server switch on and a recipe recorded through submit, otherwise it stops at review.${many ? " Each other draft needs its own review and its own submit." : ""}`, "portalRunsPinned");
      return make("staged_awaiting_submit", "me", "today",
        `${what} — ${ask}${notStagedTail}`,
        [
          // What is left to stage first: make() keeps three whys, and the per-track lines fill them.
          ...notStagedWhy,
          // What the one Approve action does here, or why it is held (only when it is not refused).
          ...(approveRefused ? [] : [approveWhy]),
          // The PINNED card: the staged draft renders there, not in the folded history (#portalRuns).
          ...awaitingApproval.map((t) => why(`${TRACK_NAME[t.track]} staged ${t.stagedRun!.startedAt.slice(0, 10)} — automation never clicks this draft's final submit.`, "portalRunsPinned")),
          // An approval the old rail button recorded (POST /autopilot/approve) filed nothing: say so.
          ...(approved.length ? [why(`An approval on record for the ${trackList(approved)} filed nothing — click its submit on the portal yourself, then capture the confirmation.`, "confirmationForm")] : []),
        ],
        approveRefused || approveHeld ? null : btn("approveSubmitBtn", "Approve & auto-submit"),
        awaitingApproval[0].stagedRun!.startedAt);
    }
    return make("approved_awaiting_filing", "me", "today",
      approved.length === 1
        ? `Approval recorded — the ${trackWithAgency(facts, approved[0])} application is NOT filed yet: click its submit on its portal, then capture the confirmation number.${notStagedTail}`
        : `Approval recorded — the ${tracksWithAgency(facts, approved)} applications are NOT filed yet: click each one's submit on its own portal, then capture each confirmation number.${notStagedTail}`,
      [...notStagedWhy, why("Until the confirmation is captured, nothing is tracking this filing.", "confirmationForm")], null,
      approved[0].stagedRun!.startedAt);
  }

  // 11b. A TWO-STAGE FILING (#28): the application is made (and paid) and the plans are not uploaded
  //      in the agency's second system. Not filed. First the agency's invite is awaited; once the
  //      inbox matched it (or whenever the person has it), a person uploads by hand and marks it done.
  const secondStage = unfinished.filter((t) => t.secondStage);
  if (secondStage.length) {
    const invited = secondStage.filter((t) => t.secondStage!.inviteAt);
    if (invited.length) {
      const first = invited[0];
      return make("second_stage_upload", "me", "today",
        `${joinNames(invited.map((t) => `${agencyOf(facts, t)}'s plan-upload invite for the ${TRACK_NAME[t.track]} arrived`))} — upload the plans in ${first.secondStage!.system || "the second system"} by hand, then mark the upload done on the track card with the confirmation number or a screenshot. Not filed until then.`,
        [
          ...invited.map((t) => why(`${TRACK_NAME[t.track]}: application ${t.secondStage!.number} made ${t.secondStage!.since.slice(0, 10)}; invite received ${String(t.secondStage!.inviteAt).slice(0, 10)}. The track card lists the documents to upload.`, "submittalTracks")),
          why("Automation does not open the invite, upload or submit in the second system.", "submittalTracks"),
        ], null, first.secondStage!.inviteAt);
    }
    const first = secondStage[0];
    return make("second_stage_invite", "ahj", "waiting",
      `Application made — waiting for ${joinNames(secondStage.map((t) => `${agencyOf(facts, t)}'s plan-upload invite for the ${TRACK_NAME[t.track]}`))}. Not filed until the plans are uploaded in ${first.secondStage!.system || "the second system"} by hand and marked done on the track card.`,
      [
        ...secondStage.map((t) => why(`${TRACK_NAME[t.track]}: application ${t.secondStage!.number} made ${t.secondStage!.since.slice(0, 10)}; no invite matched in the filings inbox yet.`, "submittalTracks")),
        why("If the invite reached another inbox, upload the plans and mark the upload done all the same.", "submittalTracks"),
      ], null, first.secondStage!.since);
  }

  // 12. Approved by the AHJ, issuance fee due (a person pays — automation never does).
  const feeDue = facts.tracks.filter((t) => t.feeDue && !t.done);
  if (feeDue.length) {
    return make("fee_due", "me", "today",
      feeDue.every((t) => t.feeDueApproved !== false)
        ? `${joinNames(feeDue.map((t) => `${agencyOf(facts, t)} approved the ${TRACK_NAME[t.track]}`))} — pay the issuance fee in the portal, then press We paid the portal on the track with the permit number and the amount (automation never pays fees).`
        : `Fee due: ${joinNames(feeDue.map((t) => `${agencyOf(facts, t)} asked for the ${TRACK_NAME[t.track]} fee`))} — pay it in the portal, then press We paid the portal on the track with the record number and the amount (automation never pays fees).`,
      [], null);
  }

  // 13. An open correction that is not yet overdue.
  if (facts.openCorrections.length || facts.status === "waiting_on_designer") {
    const first = facts.openCorrections[0];
    const owner = first ? correctionOwner(first) : { who: "designer" as NextStepWho, ask: "the designer has to return revised plans" };
    const designer = owner.who === "designer" || facts.status === "waiting_on_designer";
    return make("correction_open", designer ? "designer" : owner.who, designer ? "waiting" : "today",
      designer
        ? `Waiting on the designer for revised plans${first?.dueAt ? ` (correction due ${first.dueAt})` : ""}.`
        : `A correction is open${first?.dueAt ? ` (due ${first.dueAt})` : ""} — ${owner.ask}.`,
      facts.openCorrections.map(correctionWhy), null, first?.createdAt);
  }

  // 14. Required tracks with nothing on the portal yet.
  const toStage = stageable.filter((t) => !t.onPortal);
  // What is filed and what is held, beside "stage the rest" — so a job with its permit filed never
  // reads like a brand-new one (process review 2026-12-01).
  const filedWhy = filedTracks.length
    ? [why(`Filed: ${filedTracks.map((f) => `the ${TRACK_NAME[f.track]}${f.number ? ` as ${f.number}` : " (no number captured)"}`).join("; ")} — not staged again.`, "submittalTracks")]
    : [];
  const heldWhy = heldTracks.length
    ? [why(`On hold (do not stage again): ${heldTracks.map((t) => `the ${TRACK_NAME[t.track]} — held by ${t.held!.by}`).join("; ")}.`, "submittalTracks")]
    : [];
  // #732: WHAT THE STAGING DOOR WILL REFUSE ON, LIVE — before "Ready to stage". A last run that
  // stopped on one of these is not "nothing blocks it now" while the cause still holds, and the
  // answer goes back to ready_to_stage the moment it is fixed (it is re-read, never replayed).
  if (toStage.length && facts.clientRefusal) {
    const r = facts.clientRefusal;
    return make("gate_blocked", "me", "today",
      r.code === "needs_ccb"
        ? "The submit gate is blocked: the submitting client has no CCB number on file — add it under Clients, then stage."
        : "The submit gate is blocked: assign the submitting client whose licence goes on the filing, then stage.",
      [why(r.sentence, "submitGate")], null);
  }
  if (toStage.length && facts.billingHold?.length) {
    const h = facts.billingHold;
    return make("billing_hold", "customer", "today",
      `Held: invoice ${joinNames(h.map((x) => `${x.number} is ${x.daysLate} days late`))} — new filings for this client wait until it is paid, voided or a named person lifts the hold.`,
      [why(billingHoldSentence(h as OverdueInvoice[]))], null);
  }
  // A per-submission client's payment gates staging (the 402) — say so before "stage it".
  const unpaid = toStage.filter((t) => t.paymentDue);
  if (unpaid.length) {
    return make("payment_due", "customer", "today",
      `Payment is due before staging the ${trackList(unpaid)} — this client bills per submission; collect it, then mark it paid.`,
      [why("Staging refuses until the submission is paid or waived.", "paymentPanel")], null);
  }
  if (toStage.length) {
    if (stageIndex >= stageForStatus("submitted").index) {
      // Past Submit: the big Stage button is disabled (S8) — stage the one track from its card.
      return make("ready_to_stage", "me", "today",
        `The ${trackList(toStage)} filing has not been made — stage it from its track card.`,
        [why(`${toStage.length} required filing(s) not on any portal yet.`, "submittalTracks"), ...filedWhy, ...heldWhy], null);
    }
    return make("ready_to_stage", "me", "today",
      gateChecked
        ? `Ready to stage the ${trackList(toStage)} — press Stage portals; automation stops at the review screen.`
        : `Next: stage the ${trackList(toStage)} (the project page checks the submit gate first).`,
      [...filedWhy, ...heldWhy, why("Automation fills the application to its review screen and stops; a person clicks the final submit.")],
      btn("startAutopilotBtn", "Stage portals · Autopilot"));
  }

  // 15. A filing with no number is tracked by nobody.
  if (facts.stageDetail === "submitted_untracked") {
    return make("filing_untracked", "me", "today",
      "A filing was captured without an application number, so nothing is tracking it — add the number under Permit/NEM Checks.",
      [], btn("addPermitTargetBtn", "Add tracking target"));
  }

  // Everything left is on file (or on the portal); what is not done is the agency's.
  const notDone = facts.tracks.filter((t) => !t.done);

  // 16. Monitor readings it could not classify (track/ops items, not QC).
  if (facts.portalReadings > 0 && notDone.length) {
    return make("portal_readings", "me", "today",
      `Confirm ${facts.portalReadings} portal status reading(s) the monitor could not classify.`,
      notDone.map((t) => why(`${TRACK_NAME[t.track]}: waiting on ${agencyOf(facts, t)}`, "permitTargets")), null);
  }

  // 17a. #664: every permit is approved and the one track left rides in it — the net metering is
  //      approved pending the meter set, which is a person's call to the utility, never automation's.
  if (notDone.length && notDone.every((t) => t.followsPermit) && facts.tracks.some((t) => t.track !== "nem")) {
    const who = facts.utility || "the utility";
    return make("waiting_on_agency", "me", "today",
      `The permit is approved, so ${who}'s net metering (filed with it) is approved pending the meter set — call ${who} to set the meter after the inspection, then record the approval on the utility track.`,
      [why(`${who} takes its interconnection application inside the AHJ permit application (verified by a person); the meter set is a person's call.`, "permitTargets")], null);
  }
  // 17. Filed; the agency has the ball.
  if (notDone.length) {
    const permitWaiting = notDone.some((t) => t.track !== "nem");
    const since = facts.tracks.map((t) => t.filedAt ?? "").filter(Boolean).sort().pop();
    return make("waiting_on_agency", permitWaiting ? "ahj" : "utility", "waiting",
      `Filed — waiting on ${joinNames(notDone.map((t) => `${agencyOf(facts, t)} for the ${TRACK_NAME[t.track]}`))}.`,
      notDone.map((t) => why(`${TRACK_NAME[t.track]} filed${t.filedAt ? ` ${t.filedAt.slice(0, 10)}` : ""}; the monitor checks for changes.`, "permitTargets")),
      null, since);
  }

  // 18. Closeout.
  if (facts.status === "handoff_ready") {
    // THE PACKET IS EMAILED BY THE SERVER ON THE TRANSITION (#491). Sent: nobody owes anything,
    // and the step says when and to whom. Drafted, failed, or not sent (the client sends by hand,
    // or no inbox): a person sends it — the button re-sends through the same door.
    const sent = facts.installerHandoff;
    // HANDED OFF BY HAND (2026-12-01 "finish buttons"): a named person recorded it — said as theirs,
    // never as a packet that was sent.
    if (sent && sent.deliveryStatus === "by_hand") {
      return make("handoff_ready", "nobody", "done",
        `Handed off by hand — recorded by ${sent.by || "a person"} on ${sent.at.slice(0, 10)}. No packet was emailed.`,
        [why(sent.detail ? `Their note: ${sent.detail}` : "Permit issued and interconnection approved. Final inspection, then the utility's permission to operate, are the installer's.")],
        null, sent.at);
    }
    if (sent && sent.deliveryStatus === "sent") {
      return make("handoff_ready", "nobody", "done",
        `Handed off ${sent.at.slice(0, 10)} — the installer handoff packet went to ${sent.recipient}.`,
        [why("Permit issued and interconnection approved. Final inspection, then the utility's permission to operate, are the installer's.")],
        btn("sendHandoffPacketBtn", "Send handoff packet again"), sent.at);
    }
    // A send in flight — unless it is old enough that the process doing it must have died.
    const sending = sent?.deliveryStatus === "pending";
    if (sending && Date.now() - Date.parse(sent.at) < AUTO_CHAIN_FRESH_MS) {
      return make("handoff_ready", "nobody", "done",
        `Sending the installer handoff packet to ${sent.recipient}.`, [], null, sent.at);
    }
    const whyNot = sending
      ? why(`Sending the packet to ${sent!.recipient} never finished — send it again.`)
      : sent?.deliveryStatus === "held"
      ? why(`The packet to ${sent.recipient} was recorded but held, not sent: client email is switched off on this server. It is never sent by itself.`)
      : sent?.deliveryStatus === "draft"
      ? why(`The packet to ${sent.recipient} is drafted but was not sent: mail is not set up on this server.`)
      : sent?.deliveryStatus === "failed"
        ? why(`Sending the packet to ${sent.recipient} failed: ${sent.detail || "the mail server refused it"}.`)
        : null;
    return make("handoff_ready", "me", "today",
      "Permit issued and interconnection approved — send the installer the handoff packet.",
      whyNot ? [whyNot] : [], btn("sendHandoffPacketBtn", "Send handoff packet"));
  }
  if (facts.tracks.length && facts.tracks.every((t) => t.done)) {
    return make("done", "nobody", "done", "Every required filing is issued / approved.", [], null);
  }
  return make("unknown", "me", "today",
    `The next step could not be worked out from this project's records (status ${facts.status}) — open it and check.`, [], null);
}

/** A required track's staging FAILED: its newest staging run failed and no draft of it is on
 *  the portal awaiting a person. The one predicate for nextStep and the autopilot panel. */
export function stagingFailedFor(t: TrackFacts): boolean {
  return !t.filed && !t.done && t.latestRun?.status === "failed" && !t.stagedRun;
}

export function compactNextStep(step: NextStep): NextStepCompact {
  return {
    key: step.key, who: step.who, urgency: step.urgency, headline: step.headline, buttonId: step.button?.id ?? null,
    gateChecked: step.gateChecked, allFiled: step.allFiled, gateCanOverrule: step.gateCanOverrule, hasStagedDraft: step.hasStagedDraft,
    ...(step.filedTracks?.length ? { filedTracks: step.filedTracks } : {}),
    ...(step.heldTracks?.length ? { heldTracks: step.heldTracks } : {}),
    // HOW LONG THIS STEP HAS WAITED (process review 2026-12-01): the board and the projects table
    // print "N days" from it. Absent when the rule has no real timestamp: the card then shows no
    // age, never "today".
    ...(step.since ? { since: step.since } : {}),
  };
}

/** Detail-tier facts: the cheap facts plus the submit gate and the approve-route reviewer blockers. */
export function loadFullNextStepFacts(db: AppDb, projectId: string): NextStepFacts {
  const project = getProjectDetail(db, projectId).project;
  const facts = loadNextStepFacts(db, [project]).get(projectId)!;
  return withReadMemo(db, () => withoutCodeResearch(() => {
    const gate = getSubmitGateReport(db, projectId);
    return {
      ...facts,
      gate: {
        decision: gate.decision,
        blockers: gate.checks.filter((c) => c.status === "blocker").map((c) => ({ id: c.id, title: c.title, nextAction: c.nextAction, ...(c.holds ? { holds: c.holds } : {}) })),
      },
      reviewerBlockers: reviewerBlockerList(db, project),
      clientAsks: clientAsksForProject(db, projectId),
    };
  }));
}

/** S1 — the full answer for one project. READ-ONLY. */
export function computeNextStep(db: AppDb, project: ProjectRecord | string): NextStep {
  const projectId = typeof project === "string" ? project : project.id;
  return decideNextStep(loadFullNextStepFacts(db, projectId));
}
