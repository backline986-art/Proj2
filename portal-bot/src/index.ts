import type { UploadNameRules } from "../../shared/src/uploadNaming";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PortalRecipe, ProjectRecord, ReviewerReport } from "../../shared/src/types";
import { MockPortalAdapter } from "./adapters/mock";
import { OregonEPermittingAdapter } from "./adapters/oregonEPermitting";
import { PowerClerkAdapter } from "./adapters/powerClerk";
import { RecipeAdapter } from "./adapters/recipeAdapter";
import pLimit from "p-limit";
import { decryptStorageState } from "./cryptoStorage";
import { resolveHeadless } from "./browser";
import { HUMAN_REVIEW_MESSAGE } from "./adapter";
import { clearReviewOpen, markReviewOpen } from "./reviewSession";
import { ACCOUNT_WAIT_MS, AccountLeaseBusy, accountLeaseKey, accountSiteOf, acquireAccountLease } from "./accountLease";
import { leaveDialogsToPerson } from "./personDialogs";
import { draftReferenceFromUrl } from "./adapters/submissionLedger";
import { readDraftCreated, type DraftCreatedRead } from "./draftCreated";
import type { SubmitRecordRead } from "./adapters/submissionLedger";
import { draftTenantKey } from "./draftSubmitGate";
import { HUMAN_SUBMIT_OBSERVED_NOTE } from "./humanCapture";
import { dropOpenWindow, noteOpenWindow, ownerLabel, projectFromOwner, trackFromOwner, type OpenWindowWhy } from "./openWindows";
import { personWaitKind, type PersonWaitKind } from "../../shared/src/personWait";
export { listOpenPortalWindows, type OpenPortalWindow } from "./openWindows";

/** A draft-created page observed after a person's submit click, with the control they clicked and
 *  the tenant the page was on (draftSubmitGate.draftTenantKey — what the heal stamps, #330; "" when
 *  the page's URL could not be read, and then nothing is stamped). */
export type DraftCreatedObserved = DraftCreatedRead & { clickedLabel: string; tenantKey?: string };

/**
 * THE LEARN'S LEFT-OPEN PAGE, WATCHED FOR A SUBMIT THAT ONLY MADE A DRAFT (#302). Every captured
 * step passes straight through, except the operator's final-submit signal: that one waits for
 * the page the click produced (read after it settles, like armSubmitCapture), and when the page
 * says a draft was created the signal is NOT passed on (the recording is not promoted on a click
 * that filed nothing) and onDraftCreated hears the draft instead. Read-only: it clicks nothing.
 */
export function draftAwareHumanSink(
  adapter: { readCurrentPageText?: () => Promise<string>; readCurrentPageUrl?: () => string },
  onHumanStep: (step: import("../../shared/src/types").RecipeStep) => void,
  onDraftCreated?: (draft: DraftCreatedObserved) => void,
  settleMs = 4000,
): (step: import("../../shared/src/types").RecipeStep) => void {
  if (typeof onDraftCreated !== "function" || typeof adapter.readCurrentPageText !== "function") return onHumanStep;
  return (step) => {
    if ((step.note || "") !== HUMAN_SUBMIT_OBSERVED_NOTE) { onHumanStep(step); return; }
    void (async () => {
      await new Promise((r) => setTimeout(r, settleMs));
      const text = await adapter.readCurrentPageText!().catch(() => "");
      const draft = readDraftCreated(text);
      if (draft.draft) {
        // The capture sink disarmed itself at this click (humanCapture.ts), so nothing a person does
        // after it on the same page is observed. Fine for PSE's flow: the next stage continues the draft.
        let tenantKey = "";
        try { tenantKey = draftTenantKey(typeof adapter.readCurrentPageUrl === "function" ? adapter.readCurrentPageUrl() : ""); } catch { /* no tenant: nothing is stamped */ }
        try { onDraftCreated({ ...draft, clickedLabel: String(step.value ?? ""), tenantKey }); } catch { /* reporting must never disturb the operator's window */ }
        return;
      }
      onHumanStep(step);
    })();
  };
}

// One shared cap across EVERY browser-launching path — recipe replay, hand-coded staging, AND the
// auto-learn self-seed. Each Playwright instance is ~200 MB; >2-3 concurrently OOMs/crashes Chromium.
// Previously only the auto-learn path was capped, so concurrent stages (autopilot fan-out) could
// launch unbounded browsers. The learner imports this same limiter so the cap is global, not per-path.
export const browserLimiter = pLimit(Number(process.env.MAX_CONCURRENT_PORTAL_RUNS ?? 2));

export async function stageWithMockPortal(project: ProjectRecord, files: string[] = [], reviewerReport?: ReviewerReport): Promise<Record<string, unknown>> {
  const adapter = new MockPortalAdapter();
  try {
    const steps = [
      await adapter.login({ portalProfileId: null }),
      await adapter.openSubmission(project),
      await adapter.fillApplication(project),
      await adapter.uploadFiles(project, files),
      await adapter.stopAtReview(project, reviewerReport),
    ];
    const allOk = steps.every((s) => s.ok);
    return {
      portalName: adapter.portalName,
      // Contract consumed by the backend: ok + finalSubmitClicked.
      ok: allOk,
      finalSubmitClicked: false,
      finalSubmitClickedByAutomation: false,
      ahjPreviewVisibleRequired: reviewerReport?.finalSubmitGate.mustShowAhjPreviewWindow ?? true,
      finalSubmitButtonAloneIsEnough: reviewerReport?.finalSubmitGate.finalSubmitButtonAloneIsEnough ?? false,
      internalFinalReviewPacketRequired: true,
      reviewerBlockerCount: reviewerReport?.findings.filter((finding) => finding.severity === "blocker").length ?? 0,
      steps,
    };
  } finally {
    // Mock opens no browser, but call close() for symmetry / future-proofing.
    await adapter.close();
  }
}

// POST-APPROVAL final submit (Segment B of the autopilot). Called ONLY after an
// authorized human has clicked Approve & Submit on an already-staged application. Re-opens
// the portal session, navigates back to the staged application's review screen, and asks
// the adapter to click the allowlisted final-submit control (never a fee-payment control).
// Returns the same backend contract as runAdapter so the caller can capture the permit /
// confirmation number. ALWAYS closes the browser and shreds the plaintext session file.
//
// Safety: when the adapter does not implement an autonomous submit (BasePortalAdapter
// default), this returns ok:false with finalSubmitClicked:false — the project stays
// awaiting_human_submit and a human completes the submit in the portal. Nothing is ever
// filed without an adapter that explicitly supports it.
export async function submitStagedRun(
  adapter: import("./adapter").PortalAdapter,
  project: ProjectRecord,
  options: StageOptions = {},
): Promise<Record<string, unknown>> {
  let tmpStatePath: string | undefined;
  // Hold the login (#281), then close any browser left open by a prior guided-manual stage of this
  // filing on this profile so the lock is free and this submit re-opens cleanly.
  let releaseLogin: () => void = () => {};
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    releaseLogin = await beginPortalSession({ userDataDir: options.userDataDir, loginUrl: options.loginUrl ?? (adapter as any)?.recipe?.portalUrl, username: options.credential?.username, owner: windowOwnerOf(project.id, adapter) });
    tmpStatePath = resolveStorageStatePath(options.encryptedStorageStatePath);
    const loginResult = await adapter.login({
      storageStatePath: tmpStatePath,
      headless: options.headless,
      credential: options.credential,
      userDataDir: options.userDataDir,
      // Same track-scoped portal URL runAdapter passes — without it a multi-tenant
      // platform adapter (PowerClerk) would fall back to its hardcoded PGE default.
      startUrl: options.loginUrl,
    });
    if (!loginResult.ok) {
      return { portalName: adapter.portalName, ok: false, finalSubmitClicked: false, pauseReason: loginResult.pauseReason ?? null, steps: [loginResult] };
    }
    // Re-open the existing application and return to its review screen before submitting.
    const openResult = await adapter.openSubmission(project);
    if (!openResult.ok) {
      return { portalName: adapter.portalName, ok: false, finalSubmitClicked: false, pauseReason: openResult.pauseReason ?? null, steps: [loginResult, openResult] };
    }
    const reviewResult = await adapter.stopAtReview(project, options.reviewerReport);
    if (!reviewResult.ok) {
      return { portalName: adapter.portalName, ok: false, finalSubmitClicked: false, pauseReason: reviewResult.pauseReason ?? null, steps: [loginResult, openResult, reviewResult] };
    }
    const submitResult = adapter.submitFromReview
      ? await adapter.submitFromReview(project)
      : { ok: false, message: HUMAN_REVIEW_MESSAGE };
    const finalSubmitClicked = submitResult.ok && submitResult.data?.finalSubmitClicked === true;
    return {
      portalName: adapter.portalName,
      ok: submitResult.ok,
      finalSubmitClicked,
      finalSubmitClickedByAutomation: finalSubmitClicked,
      capturedPermitNumber: String(submitResult.data?.permitNumber ?? ""),
      capturedConfirmationNumber: String(submitResult.data?.confirmationNumber ?? ""),
      capturedRecordLink: String(submitResult.data?.recordLink ?? ""),
      pauseReason: submitResult.pauseReason ?? null,
      steps: [loginResult, openResult, reviewResult, submitResult],
    };
  } catch (err) {
    return {
      portalName: adapter.portalName,
      ok: false,
      finalSubmitClicked: false,
      pauseReason: null,
      steps: [{ ok: false, message: `Post-approval submit errored: ${err instanceof Error ? err.message : String(err)}` }],
    };
  } finally {
    await adapter.close();
    releaseLogin();
    shredTmpStateFile(tmpStatePath);
  }
}

// Tracks every decrypted plaintext session file currently on disk so a crash exit
// handler can shred them even if a finally never runs. Paths only — never contents.
const activeTmpStateFiles = new Set<string>();

// Best-effort shred that unlinks the plaintext file, removes its private parent
// dir, and drops the path from the active set.
function shredTmpStateFile(tmp: string | undefined): void {
  if (!tmp) return;
  activeTmpStateFiles.delete(tmp);
  try {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  } catch {
    // ignore — best effort
  }
  try {
    fs.rmdirSync(path.dirname(tmp));
  } catch {
    // ignore — dir may be shared or already gone
  }
}

// Crash safety (P0-6): on any abrupt exit, unlink every outstanding plaintext
// session file. Registered once. Never logs the (secret) contents.
let exitHandlerRegistered = false;
function registerTmpStateCleanup(): void {
  if (exitHandlerRegistered) return;
  exitHandlerRegistered = true;
  const cleanupAll = () => {
    for (const tmp of [...activeTmpStateFiles]) shredTmpStateFile(tmp);
  };
  process.once("exit", cleanupAll);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(sig, () => {
      cleanupAll();
      // Re-raise default behaviour after cleanup.
      process.exit(130);
    });
  }
  // Shred plaintext session files if the process is dying on an uncaught exception, but do
  // NOT re-throw: re-throwing inside an uncaughtException listener is a fatal error that
  // terminates the process, which would override the backend's deliberate log-and-stay-alive
  // handler (server.ts process.on("uncaughtException", …)). Cleanup only; let the single
  // owner of crash policy (the backend) decide whether to exit.
  process.once("uncaughtException", () => {
    cleanupAll();
  });
}

// Resolves the encrypted session state file for a portal profile, writes a
// PRIVATE temp plaintext file (0700 dir + 0600 file) for Playwright to consume,
// and returns its path. The decrypted contents are NEVER logged. The caller MUST
// shred the file on every exit path (runAdapter does so in finally; a crash handler
// is the backstop).
function resolveStorageStatePath(encryptedStatePath: string | null | undefined): string | undefined {
  if (!encryptedStatePath || !fs.existsSync(encryptedStatePath)) return undefined;
  registerTmpStateCleanup();
  const decrypted = decryptStorageState(fs.readFileSync(encryptedStatePath, "utf8"));
  // mkdtempSync creates a directory with 0700 perms (owner-only), so the filename is
  // unpredictable AND unreadable by other users even before we tighten the file mode.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "portal-session-"));
  const tmp = path.join(dir, "state.json");
  // Owner read/write only (0600). Write via an explicit fd so perms apply atomically.
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(decrypted), "utf8");
  } finally {
    fs.closeSync(fd);
  }
  activeTmpStateFiles.add(tmp);
  return tmp;
}

interface StageOptions {
  beforeUpload?: (docType: string, file: string) => void;
  /** The issuing agency's own file-name rules (shared/src/uploadNaming.ts); recipe replays only. */
  uploadNameRules?: UploadNameRules | null;
  onUploadRenamed?: (r: { docType: string; from: string; to: string; sources: Array<{ sourceUrl: string; quote: string }> }) => void;
  encryptedStorageStatePath?: string;
  headless?: boolean;
  reviewerReport?: ReviewerReport;
  // Decrypted credential for auto-filling expired sessions.
  // Resolved server-side from the encrypted portal_credentials store;
  // passed in-memory only and never logged.
  credential?: { username: string; password: string };
  // Per-client browser profile directory (profiles/{clientId}/{portalType}).
  userDataDir?: string;
  // Hybrid auto-submit: when true AND the recipe is a trusted, operator-approved
  // portal, the recipe adapter may replay through the final application submit
  // (never fee payment). Default false = guided-manual (stop at review).
  autoSubmit?: boolean;
  // A NAMED PERSON'S APPROVAL OF ONE RUN — the only thing that lets a recipe replay click its
  // flagged final submit (with PORTAL_ALLOW_FINAL_SUBMIT=1 re-read at the click, and a valid
  // recipe shape). autoSubmit alone never clicks it. Absent/null → never clicked. There is no
  // standing per-recipe arm; the approval must name exactly `runId`.
  runApproval?: import("../../shared/src/portalSafety").RunApproval | null;
  // The run this stage IS (the approval's runId must equal it).
  runId?: string;
  // THE DOCUMENTS THIS FILING OWES beyond the recording's uploads (docs plan D7; the backend's
  // owedAttachmentsFor): attached through the page's recorded attachment row, one row each.
  owedAttachments?: Array<{ docType: string; label: string }>;
  // OPERATOR-DELEGATED FINAL SUBMIT. Distinct from autoSubmit, which is the RecipeAdapter
  // replaying a TRUSTED recipe through its own recorded submit step. This is the operator
  // saying "file it now, on my behalf" for a HAND-CODED adapter — the equivalent of them
  // clicking Submit in the CRM — and it is honoured only when the caller ALSO sets
  // PORTAL_ALLOW_FINAL_SUBMIT=1, so it can never be reached by a stray request body.
  // Fee payment is untouched by this: the adapter still refuses to pay and pauses instead.
  allowFinalSubmit?: boolean;
  // Who authorised it, for the audit row. Never a body-supplied name when auth is on.
  finalSubmitAuthorizedBy?: string;
  // LLM-assisted gap-fill: an injectable planner + the project's secret-free field values.
  // When both are present, hand-coded adapters fill any required field their fixed selectors
  // missed, from real project data only. Resolved server-side; secrets already stripped.
  gapFillPlanner?: import("./adapters/autoLearnAdapter").LearnPlanner;
  gapFillFields?: Record<string, string>;
  // The per-job lookup's issuing agency for this track (backend permitProcess.issuingAgencyFor),
  // for a HAND-CODED adapter choosing between an address's jurisdiction rows. A recipe replay
  // reads the same answer from its field values (issuingAgency, written by bindRecipeForReplay).
  issuingAgency?: string | null;
  // THE OPERATOR SUBMITTED IN THE OPEN WINDOW — here is what the completion page said.
  // Fires only on a guided-manual run left open at review, when the human clicks the final
  // submit. portal-bot never writes to the database; it reports, and the caller decides
  // whether the read is good enough to record (a wrong record number is worse than none,
  // because permit tracking keys on it forever).
  onSubmitCaptured?: (capture: {
    recordNumber: string;
    confidence: "high" | "low";
    source: string;
    reason: string;
    recordLink: string;
    /** UNSURE READS (#400): numbers seen after the submit — an unconfident completion-page read,
     *  or the new rows when several appeared in the account's list — for a person to confirm.
     *  Never written as fact. Present only on a low-confidence capture. */
    candidates?: Array<{ recordNumber: string; recordLink: string; source: string }>;
    /** The click only CREATED A DRAFT (#302): nothing was filed, recordNumber is "", and the
     *  caller records the draft for the next stage to continue — never a submission. */
    draftCreated?: DraftCreatedObserved;
    /** #569 — the page after the person's submit read as the completion (the adapter's judgement,
     *  never the number's confidence): what lets the caller keep the confirmation screenshot below
     *  when no number was read. */
    completionConfirmed?: boolean;
    /** #569 — that page's MASKED full-page screenshot (maskedFullPageScreenshot proved the mask), or
     *  absent when none was kept. */
    confirmationShotPath?: string;
  }) => void;
  // Track-scoped portal login URL (resolved server-side from portal_credentials/recipe/KB).
  // Lets platform adapters that host many tenants (PowerClerk: PGE, PacifiCorp…) land on
  // the right subdomain instead of a hardcoded default.
  loginUrl?: string;
  // LIVE PROGRESS from a recipe replay (RecipeAdapter options.onProgress): every wait longer than
  // ~10 s says what it is waiting on — "Opening the portal", "Waiting for the portal (error page,
  // retrying… 1/3)", "Step 12/53: …". Non-PII. The live run 99baa5d0's operator watched a frozen
  // login screen for three minutes; the dashboard needs this to say why. Recipe replays only.
  onProgress?: (p: import("./adapters/recipeAdapter").RecipeProgress) => void;
  /** The project's site, for the replay's existing-draft check (#302, RecipeAdapter siteDraft). */
  siteDraft?: { street?: string; city?: string; zip?: string; siblingAtSameStreet?: boolean; excludeNumbers?: string[] };
  /** The replay may click a recipe step healed as a KNOWN draft-creating submit itself (#330,
   *  RecipeAdapter draftSubmitStamp; draftSubmitGate decides). The backend's server-owned stamp,
   *  passed for the NEM track's own recipe only and only when the replayed steps are exactly the
   *  ones it was signed over. Never an approval to file, and never read by the final-submit gate. */
  draftSubmitStamp?: import("./draftSubmitGate").DraftCreatingStamp | null;
  /** #436 PR1 — read the staged draft for its review digest at the review stop (RecipeAdapter
   *  stagedReview; reviewDigest.ts). The backend passes it on a plain NEM recipe stage only. The
   *  capture comes back as the result's top-level `stagedReview`, in memory, for the one writer. */
  stagedReview?: { secrets: string[]; gapMs?: number } | null;
  /** #340 — a person's cancel of THIS run (the backend aborts it; reason { by, at }). A recipe replay
   *  stops at its next step boundary and closes its browser; the result carries `runCancelled`. */
  abortSignal?: AbortSignal | null;
  /** #340 — a replay with no new step for this long ends as a named failure (`replayStalled`).
   *  Default PORTAL_REPLAY_STALL_MINUTES, 8 minutes. */
  stallTimeoutMs?: number;
  /** MANUAL TEACHING THAT ADAPTS: a recipe replay reports the person's fixes in the window it leaves
   *  open (at review, or at a failed step — then the window stays open for them; see runAdapter). The
   *  backend keeps them on the run; a person decides whether they go into the recipe. */
  onHumanFixStep?: (step: import("../../shared/src/types").RecipeStep) => void;
  /** #279 (owner ruling 2026-11-24): what replay hands the network backstop so a recorded forward click
   *  on an information page with nothing to send may pass 4(b) once, through the same one-time automatic
   *  slot a learn opens (backend repository prepareSubmission; never a person's verified page). Absent =
   *  never asked: the terminal-page gate refuses an information page as drift. */
  infoPageAuto?: import("./adapters/recipeAdapter").ReplayInfoPageAuto | null;
  /** The run's sign-in PARKED for a person at a security code or CAPTCHA, window open (owner process
   *  review 2026-12-01). Told once per run; the backend raises a staff alert. Recipe replays only. */
  onPersonWait?: (wait: PersonWaitNotice) => void;
}

// Headed, guided-manual staging leaves the browser OPEN at the review screen so the human
// can verify every field and click Submit themselves — closing it (as the old code always
// did) destroyed the very window they were meant to submit in. We track each left-open
// adapter by its userDataDir — one per client + portal (backend portalProfileDir.ts, #375) — so the
// NEXT stage of the same filing on that portal closes the prior window first, releasing the profile
// lock and preventing orphan browsers; a run on another portal has its own directory and never waits.
const openStagingAdapters = new Map<string, import("./adapter").PortalAdapter>();
// #281 — WHOSE window each one is, and the account lease it still holds. A window a person is in
// is the same portal session as the run that opened it, so the run's login lease (accountLease.ts)
// stays with the window until it closes. The owner ("<project>|<filing>") tells a re-stage of the
// same filing (which closes its own old window, as always) from ANOTHER filing on the same profile
// (which must not take a window a person is reviewing in — a live permit's unsaved application was
// lost that way, 2026-11-23).
const openWindowOwners = new Map<string, string>();
const openWindowLeases = new Map<string, () => void>();
// The login each profile's newest session signed in with: its site, and whether an account lease
// was taken (a lease needs a user name and a site). Read by the open-windows list (openWindows.ts).
const sessionLogins = new Map<string, { site: string; leased: boolean }>();

/** The window on this profile is gone: stop tracking it and let its login go. */
function forgetOpenWindow(userDataDir: string): void {
  dropOpenWindow(userDataDir);
  openStagingAdapters.delete(userDataDir);
  openWindowOwners.delete(userDataDir);
  const release = openWindowLeases.get(userDataDir);
  openWindowLeases.delete(userDataDir);
  try { release?.(); } catch { /* release is idempotent */ }
}

/** A run's filing, for the prior-window rule: the project, and the recipe's track when there is one.
 *  "*" as the track matches any track of the same project (a learn). */
function windowOwnerOf(projectId: string | undefined, adapter: unknown, track?: string): string {
  if (!projectId) return "";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = (adapter as any)?.recipe as { scopeType?: string; discipline?: string } | undefined;
  return `${projectId}|${track ?? (r ? `${r.scopeType ?? ""}:${r.discipline ?? ""}` : String((adapter as { portalName?: string })?.portalName ?? ""))}`;
}
function sameFiling(a: string, b: string): boolean {
  if (!a || !b) return true; // unknown on either side: today's rule (the prior window is closed)
  const [pa, ta] = [a.slice(0, a.indexOf("|")), a.slice(a.indexOf("|") + 1)];
  const [pb, tb] = [b.slice(0, b.indexOf("|")), b.slice(b.indexOf("|") + 1)];
  return pa === pb && (ta === "*" || tb === "*" || ta === tb);
}

/**
 * #281 — BEFORE A RUN SIGNS IN: hold its login (waiting, bounded, for a run or open window on another
 * profile that uses the same login on the same platform), then deal with this profile's left-open
 * window: the same filing's is closed as always; another filing's is waited for, and the run is
 * refused if a person is still in it. Returns the lease's release; a refusal throws AccountLeaseBusy
 * (the run never opened a browser).
 */
export async function beginPortalSession(opts: { userDataDir?: string; loginUrl?: string; username?: string; owner?: string; waitMs?: number }): Promise<() => void> {
  const site = accountSiteOf(opts.loginUrl, opts.userDataDir);
  const key = accountLeaseKey(opts.loginUrl, opts.username, opts.userDataDir);
  const waitMs = opts.waitMs ?? ACCOUNT_WAIT_MS;
  const release = await acquireAccountLease(key, opts.userDataDir, waitMs, site, ownerLabel(opts.owner ?? ""));
  try {
    const dir = opts.userDataDir;
    if (dir && openStagingAdapters.has(dir) && !sameFiling(openWindowOwners.get(dir) ?? "", opts.owner ?? "")) {
      const deadline = Date.now() + Math.max(0, waitMs);
      while (openStagingAdapters.has(dir) && Date.now() < deadline) await new Promise((r) => setTimeout(r, Math.min(1000, Math.max(1, deadline - Date.now()))));
      if (openStagingAdapters.has(dir)) {
        // The refusal names the job whose window it is (owner process review 2026-12-01).
        const holder = ownerLabel(openWindowOwners.get(dir) ?? "");
        throw new AccountLeaseBusy(
          `Timed out after ${Math.round(waitMs / 1000)}s waiting for the portal login to free up${site ? ` on ${site}` : ""}: a window is still open on this portal for a person to review another filing in${holder ? ` (${holder})` : ""}, and starting this run would take it over (an unsaved application there would be lost). `
          + "This run was not started; retry it once that window is closed or that filing is marked submitted.",
        );
      }
    }
    await closePriorStagingBrowser(dir);
    if (dir) sessionLogins.set(dir, { site, leased: Boolean(key) });
  } catch (err) {
    release();
    throw err;
  }
  return release;
}

/** The run is over: keep its login with the window it left open for a person, else let it go. */
export function endPortalSession(userDataDir: string | undefined, release: () => void, leftOpen: boolean): void {
  if (leftOpen && userDataDir && openStagingAdapters.has(userDataDir)) {
    const prior = openWindowLeases.get(userDataDir);
    openWindowLeases.set(userDataDir, release);
    if (prior && prior !== release) { try { prior(); } catch { /* idempotent */ } }
    return;
  }
  release();
}

// Track a left-open adapter AND watch for the human closing its window by hand — without
// the close listener the Map keeps a dead adapter forever (and the UI can't tell the
// review browser is gone). Best-effort: adapters expose their live Playwright page.
/**
 * Arm the left-open review window so the operator's own submit click is noticed, then read
 * the completion page and report what it said.
 *
 * WHY THIS IS NOT A RULE-1 PROBLEM: the human still clicks submit. Nothing here clicks,
 * pays, or solves a challenge — it watches a page we already own and reads text off it
 * afterwards. The value is that the record number stops being a typing job.
 *
 * WHY IT REPORTS INSTEAD OF WRITING: a wrong record number is worse than none, because
 * every downstream check keys on it. The read carries its own confidence and the caller
 * decides; an unconfident read leaves the operator's manual form exactly as it is today.
 */
export async function armSubmitCapture(
  adapter: import("./adapter").PortalAdapter,
  options: StageOptions,
): Promise<void> {
  if (typeof options.onSubmitCaptured !== "function") return;
  try {
    if (typeof adapter.armSubmitWatch !== "function") return;
    await adapter.armSubmitWatch((clickedLabel?: string) => {
      // The click has happened; the portal is now navigating. Read AFTER it settles —
      // reading immediately catches the review screen the operator just left, which is the
      // one page guaranteed not to carry a record number.
      void (async () => {
        try {
          await new Promise((r) => setTimeout(r, 4000));
          const capture = await adapter.captureSubmissionConfirmation();
          const data = (capture.data ?? {}) as Record<string, unknown>;
          // THE CLICK MADE A DRAFT (#302): reported as such, with no record number, so the caller
          // never records a filing that did not happen.
          const draft = data.draftCreated as DraftCreatedRead | undefined;
          if (draft && draft.draft) {
            options.onSubmitCaptured?.({
              recordNumber: "", confidence: "low", source: "draft_created", reason: capture.message,
              recordLink: String(data.recordLink ?? ""),
              draftCreated: { ...draft, clickedLabel: String(clickedLabel ?? ""), tenantKey: String(data.draftTenantKey ?? "") },
            });
            return;
          }
          // THE ADAPTER'S OWN JUDGEMENT, when it gives one (#400, RecipeAdapter: submissionLedger
          // chooseSubmittedRecord): its confidence, its best link, and the unsure candidates. Every
          // other adapter keeps the reading below.
          const chosen = data.recordRead as SubmitRecordRead | undefined;
          // #569: the masked confirmation screenshot of a page the adapter judged the completion.
          const shot = {
            ...(data.completionConfirmed === true ? { completionConfirmed: true } : {}),
            ...(typeof data.confirmationShotPath === "string" && data.confirmationShotPath ? { confirmationShotPath: data.confirmationShotPath } : {}),
          };
          if (chosen && typeof chosen === "object" && typeof chosen.confidence === "string") {
            options.onSubmitCaptured?.({
              recordNumber: chosen.confidence === "high" ? String(chosen.recordNumber ?? "") : "",
              confidence: chosen.confidence === "high" ? "high" : "low",
              source: String(chosen.source ?? "none"),
              reason: String(chosen.reason || capture.message),
              recordLink: String(chosen.recordLink ?? ""),
              ...(chosen.confidence !== "high" && chosen.candidates?.length ? { candidates: chosen.candidates } : {}),
              ...shot,
            });
            return;
          }
          const recordNumber = String(data.permitNumber ?? data.confirmationNumber ?? "");
          const read = recordNumber
            ? { confidence: "high" as const, source: "completion_page", reason: capture.message }
            : { confidence: "low" as const, source: "none", reason: capture.message };
          options.onSubmitCaptured?.({
            recordNumber,
            confidence: read.confidence,
            source: read.source,
            reason: read.reason,
            recordLink: String(data.recordLink ?? ""),
          });
        } catch (err) {
          options.onSubmitCaptured?.({
            recordNumber: "", confidence: "low", source: "error",
            reason: `Could not read the completion page: ${err instanceof Error ? err.message : String(err)}`,
            recordLink: "",
          });
        }
      })();
    });
  } catch { /* watching is best-effort — a run must never fail because of it */ }
}

/**
 * #282 — A WINDOW LEFT OPEN AT A FAILED STEP IS WATCHED FOR THE PERSON'S SUBMIT TOO. The person's fixes
 * are reported (armFixCaptureAfterFailure), and — on the same page binding — their submit is read off
 * the page it led to, exactly as in a window left at review (armSubmitCapture): a person who finishes
 * the application and files it in that window is recorded whatever the run's stop reason. Hard rule 1
 * is untouched: the person clicks; this only reads. Best-effort: a run never fails because of it.
 */
export async function armFixWindow(adapter: import("./adapter").PortalAdapter, options: StageOptions): Promise<void> {
  let armed = false;
  try { armed = (await adapter.armFixCaptureAfterFailure?.()) === true; } catch { /* best-effort */ }
  // Only on a watch the fix capture armed: its reading of the pages before the submit is what the
  // completion page is judged against. Without it the read would be the loose one, never used here.
  if (armed) await armSubmitCapture(adapter, options);
}

export function trackOpenAdapter(userDataDir: string, adapter: import("./adapter").PortalAdapter, owner = "", why: OpenWindowWhy = "review", runId: string | null = null, pauseReason: string | null = null): void {
  openStagingAdapters.set(userDataDir, adapter);
  openWindowOwners.set(userDataDir, owner);
  // THE OPEN-WINDOWS LIST (owner process review 2026-12-01): which job, why, since when, which login.
  const login = sessionLogins.get(userDataDir);
  noteOpenWindow(userDataDir, {
    projectId: projectFromOwner(owner), track: trackFromOwner(owner), why,
    ...(pauseReason ? { pauseReason } : {}),
    site: login?.site ?? "", holdsLogin: login?.leased ?? false, runId: runId || null,
  });
  // ADVERTISE THE REVIEW SESSION ON DISK. In-memory tracking dies with this process; the
  // window it is tracking does not. The marker is what stops the NEXT process reaping the
  // operator mid-filing (see reviewSession.ts).
  markReviewOpen(userDataDir);
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const page = (adapter as any).page;
    // #381 — THE WINDOW IS THE PERSON'S NOW: a native dialog on it (a Submit's confirm()) waits for
    // their answer instead of being dismissed by Playwright. Automation never answers one. (A replay
    // that handed its review page over did this at the hand-over already; this covers every other
    // window left open — a refused hand-over, a hand-coded adapter, a paused run, the learner.)
    leaveDialogsToPerson(page);
    const ctx = page && typeof page.context === "function" ? page.context() : null;
    if (ctx && typeof ctx.on === "function") {
      ctx.on("close", () => {
        if (openStagingAdapters.get(userDataDir) === adapter) forgetOpenWindow(userDataDir);
        clearReviewOpen(userDataDir); // they closed it — the profile is reapable again
        // THE HUMAN CLOSING THE WINDOW IS THE END OF THIS ADAPTER'S BROWSER, so the large
        // documents it staged by path (uploadPayload.ts) can go now. Nothing else would remove
        // them: close() is never called for a window the human closed, and the 7-day prune
        // runs only when a later large file is staged. Release ONLY the staging — the context
        // is already closed, and this handler also fires when our own close() closes it.
        // Unconditional on the map identity above: a newer run owning this profile does not
        // make this adapter's copies any more readable.
        try {
          const release = (adapter as { releaseUploadStaging?: () => void }).releaseUploadStaging;
          if (typeof release === "function") release.call(adapter);
        } catch { /* best-effort — the prune is the backstop */ }
      });
    }
  } catch { /* tracking only — never fail the run */ }
}
async function closePriorStagingBrowser(userDataDir: string | undefined): Promise<void> {
  if (!userDataDir) return;
  const prior = openStagingAdapters.get(userDataDir);
  if (!prior) return;
  forgetOpenWindow(userDataDir);
  // A new run is taking this profile, so the previous review session is over whatever its
  // marker says — clear it before closing so a crash mid-close cannot leave the profile
  // protected by a marker for a window that no longer exists.
  clearReviewOpen(userDataDir);
  try { await prior.close(); } catch { /* best effort — the human may have closed it already */ }
}

// WHICH LEFT-OPEN WINDOWS A "DONE" DOOR CLOSES (#375). Profiles are per portal now
// (<client>/<AHJ|utility>/<portal key>), so one client can have windows open on several portals of one
// scope at once, and a stage and a correction reopen of one portal share a directory. Selection is by
// the window's OWNER ("<project>|<filing>", or "reopen:<application>|<scope>"), never by directory alone:
//   - mark-submitted for project P, track T closes P's own windows in T's scope — never another
//     project's, never a correction reopen's;
//   - recipe finish closes only the window(s) on that recipe's portal directory (computed by the
//     backend's one function), never a correction reopen's.
// Closing is narrowed, never widened: a window a person has open on another portal or for another
// project is theirs. Pure, so the choice is unit-tested without a browser.
export type StagingWindowClose =
  | { kind: "project"; clientRoot: string; scope: "utility" | "ahj"; projectId: string }
  | { kind: "portal"; dirs: string[] };

/** The profile subdirectories of a client root that hold one scope's stage windows: the per-portal
 *  scope directory, and the pre-#375 portal_profiles-type directories a hand-coded run may still use. */
function scopeSubdirs(scope: "utility" | "ahj"): string[] {
  return scope === "utility" ? ["utility", "powerclerk_pge", "mock"] : ["AHJ", "accela_oregon", "mock"];
}
function ownerProject(owner: string): string {
  const i = owner.indexOf("|");
  return i < 0 ? "" : owner.slice(0, i);
}
const isReopenOwner = (owner: string): boolean => owner.startsWith("reopen:");

export function stagingWindowsToClose(
  open: ReadonlyArray<{ dir: string; owner: string }>,
  rule: StagingWindowClose,
): string[] {
  const norm = (p: string) => path.resolve(p).toLowerCase();
  if (rule.kind === "portal") {
    const wanted = new Set(rule.dirs.filter(Boolean).map(norm));
    return open.filter((w) => wanted.has(norm(w.dir)) && !isReopenOwner(w.owner)).map((w) => w.dir);
  }
  if (!rule.clientRoot || !rule.projectId) return [];
  const roots = scopeSubdirs(rule.scope).map((sub) => norm(path.join(rule.clientRoot, sub)));
  return open
    .filter((w) => {
      const d = norm(w.dir);
      if (!roots.some((r) => d === r || d.startsWith(r + path.sep))) return false;
      return !isReopenOwner(w.owner) && ownerProject(w.owner) === rule.projectId;
    })
    .map((w) => w.dir);
}

/** Close the left-open review windows a "done" door owns (see stagingWindowsToClose). Safe if already
 *  closed. Returns how many it closed. */
export async function closeStagingBrowsers(rule: StagingWindowClose): Promise<number> {
  const open = [...openStagingAdapters.keys()].map((dir) => ({ dir, owner: openWindowOwners.get(dir) ?? "" }));
  let closed = 0;
  for (const dir of stagingWindowsToClose(open, rule)) {
    const adapter = openStagingAdapters.get(dir);
    if (!adapter) continue;
    forgetOpenWindow(dir);
    clearReviewOpen(dir);
    try { await adapter.close(); } catch { /* best effort — the human may have closed it already */ }
    closed++;
  }
  return closed;
}

// Close every left-open browser whose profile dir sits UNDER the given prefix — used with
// a client's profile ROOT (<profileBase>/<clientId>) so "the operator is done reviewing"
// closes that client's review window regardless of which adapter opened it. The self-seed
// learner tracks under <clientId>/utility|AHJ while replay/hand-coded staging tracks under
// <clientId>/<portal_profiles type> ("mock" fallback) — an exact-dir close misses one side.
export async function closeStagingBrowsersUnder(dirPrefix: string | undefined): Promise<number> {
  if (!dirPrefix) return 0;
  let closed = 0;
  for (const [dir, adapter] of [...openStagingAdapters]) {
    if (dir !== dirPrefix && !dir.startsWith(dirPrefix + path.sep)) continue;
    forgetOpenWindow(dir);
    try { await adapter.close(); } catch { /* best effort — the human may have closed it already */ }
    closed++;
  }
  return closed;
}

// Close every browser left open for human submit (call on server shutdown).
export async function closeAllStagingBrowsers(): Promise<void> {
  for (const [dir, adapter] of [...openStagingAdapters]) {
    forgetOpenWindow(dir);
    try { await adapter.close(); } catch { /* best effort */ }
  }
}

// Generic adapter runner: decrypts the session into a temp file, drives the
// adapter through login → open → fill → upload → stopAtReview, then either CLOSES the
// browser (autosubmit / headless / failed run) or LEAVES IT OPEN at the review screen for
// the human to submit (guided-manual headed run). ALWAYS shreds the plaintext session file.
//
// Returns the backend contract { ...details, ok, finalSubmitClicked } where:
//   - ok: false if any step failed, the run errored, or the review screen was not
//         reached; true only when the adapter staged cleanly through review.
//   - finalSubmitClicked: true ONLY when the automation actually clicked an approved
//         (allowlisted) final-submit step in autoSubmit mode AND the portal accepted it.
async function runAdapter(
  adapter: import("./adapter").PortalAdapter,
  project: ProjectRecord,
  files: string[],
  options: StageOptions
): Promise<Record<string, unknown>> {
  let tmpStatePath: string | undefined;
  // A headed, guided-manual run (stop at review, no autosubmit) leaves the browser open for
  // the human to submit. Set once we've staged cleanly to review; checked in finally.
  let leaveBrowserOpen = false;
  // ...and whether that is a FAILED recipe step's window kept for the person's fix (its submit is watched too, #282).
  let leftOpenForFix = false;
  // The step pause a left-open window is kept for (mfa_captcha, fee_payment…), for the windows list.
  let windowPause: string | null = null;
  // #281 — hold this run's portal login first (another run, or a person's open window, signed in
  // with the same login on this platform ends this run's session otherwise). Then re-staging the
  // same filing closes its previously left-open window so the profile lock is free to launch.
  const owner = windowOwnerOf(project.id, adapter);
  let releaseLogin: () => void = () => {};
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    releaseLogin = await beginPortalSession({ userDataDir: options.userDataDir, loginUrl: options.loginUrl ?? (adapter as any)?.recipe?.portalUrl, username: options.credential?.username, owner });
    tmpStatePath = resolveStorageStatePath(options.encryptedStorageStatePath);

    // Enable LLM-assisted gap-fill when the runner provided a planner + project values, so the
    // adapter fills any required field its fixed selectors miss (from real data only).
    if (options.gapFillPlanner && options.gapFillFields && adapter.enableLlmGapFill) {
      adapter.enableLlmGapFill(options.gapFillPlanner, options.gapFillFields);
    }
    if (adapter.setIssuingAgency) adapter.setIssuingAgency(options.issuingAgency ?? null);

    const loginResult = await adapter.login({
      storageStatePath: tmpStatePath,
      // Pass headless through so resolveHeadless picks the server-correct default
      // (headless unless PORTAL_HEADLESS=false). A hard `?? false` crashes on a server.
      headless: options.headless,
      credential: options.credential,
      userDataDir: options.userDataDir,
      // Track-scoped portal login URL (portal_credentials / recipe / KB). Lets the
      // PowerClerk adapter land on the RIGHT utility's subdomain (PacifiCorp vs PGE)
      // instead of its hardcoded PGE default.
      startUrl: options.loginUrl,
    });
    if (!loginResult.ok) {
      // SAY IT OUT LOUD. This carried the login failure only inside steps[0], which nothing
      // reads: the replay self-test printed "recipe did not reach review on replay" for
      // every login failure in this project's history, and a caller comparing a replay
      // against a learn had no way to tell "the recipe is wrong" from "we never got in".
      return {
        portalName: adapter.portalName,
        ok: false,
        finalSubmitClicked: false,
        finalSubmitClickedByAutomation: false,
        pauseReason: loginResult.pauseReason ?? null,
        message: `Login failed before the recipe ran: ${String(loginResult.message ?? loginResult.pauseReason ?? "no reason given")}`.slice(0, 300),
        steps: [loginResult],
      };
    }

    const openResult = await adapter.openSubmission(project);
    const fillResult = openResult.ok ? await adapter.fillApplication(project) : openResult;
    const uploadResult = fillResult.ok ? await adapter.uploadFiles(project, files) : fillResult;
    const reviewResult = await adapter.stopAtReview(project, options.reviewerReport);

    // The delegated submit, once the application is staged cleanly at review. Two independent
    // switches must agree — the per-run flag and the environment — because this is the one
    // action in the system that cannot be undone. The adapter's own submitFromReview still
    // owns the safety it always had: it refuses to submit if it is not on the review page,
    // and it PAUSES rather than pay when the portal puts a fee gate before the submit.
    const submitAllowed = options.allowFinalSubmit === true && process.env.PORTAL_ALLOW_FINAL_SUBMIT === "1";
    let submitResult: import("./adapter").PortalStepResult | null = null;
    if (submitAllowed && reviewResult.ok && typeof adapter.submitFromReview === "function") {
      submitResult = await adapter.submitFromReview(project);
    } else if (options.allowFinalSubmit === true && !submitAllowed) {
      submitResult = {
        ok: false,
        message: "Final submit was requested but PORTAL_ALLOW_FINAL_SUBMIT=1 is not set — staged to review only.",
      };
    }

    const steps = [loginResult, openResult, fillResult, uploadResult, reviewResult, ...(submitResult ? [submitResult] : [])];
    // The adapter reports whether it actually clicked the allowlisted final submit.
    // Default false; only the RecipeAdapter sets it true on a clean autoSubmit click.
    const finalSubmitClicked =
      (submitResult?.ok === true && submitResult.data?.finalSubmitClicked !== false)
      || (reviewResult.ok && (reviewResult.data?.finalSubmitClicked === true
        || (adapter as { finalSubmitClicked?: boolean }).finalSubmitClicked === true));
    // ok: every step must have succeeded AND the review screen must have been reached.
    const ok = steps.every((s) => s.ok);
    // Surface a permit/record number + record link captured off the completion page
    // after an authorized final submit, so the backend can store them automatically.
    const captured = steps.map((s) => s.data).find((d) => d && (d.permitNumber || d.recordLink));
    // WHERE THE EVIDENCE OF THIS RUN LIVES. The replay photographs each finished page and,
    // now, the outcome — so an operator can see the completion page and its record number
    // rather than take the run's word for it. Reported here so the submission record can
    // point at the folder, and at the one shot that shows how the filing ended.
    const evidenceDir = steps.map((s) => String(s?.data?.pageShotDir ?? "")).filter(Boolean).pop() ?? "";
    const outcomeShotPath = steps.map((s) => String(s?.data?.outcomeShotPath ?? "")).filter(Boolean).pop() ?? "";
    // #569 — THE MASKED CONFIRMATION SCREENSHOT of the page the portal confirmed the approved filing
    // on (only when the mask was proven), or why none was kept. The backend saves it to the project.
    const confirmationShotPath = finalSubmitClicked ? steps.map((s) => String(s?.data?.confirmationShotPath ?? "")).filter(Boolean).pop() ?? "" : "";
    const confirmationShotRefused = finalSubmitClicked ? steps.map((s) => String(s?.data?.confirmationShotRefused ?? "")).filter(Boolean).pop() ?? "" : "";
    // This address already had an unsubmitted draft on the portal (#302): carried up for the caller.
    const existingDraft = steps.map((s) => s?.data?.existingDraft).find((d) => d && typeof d === "object") ?? null;
    // THE REPLAY CLICKED A KNOWN DRAFT-CREATING SUBMIT ITSELF (#330): the draft it made, for the
    // caller to record — or the page after the click did NOT read as a draft, an incident the caller
    // records and never reads as a filing.
    const draftCreatedByReplay = steps.map((s) => s?.data?.draftCreatedByReplay).find((d) => d && typeof d === "object") ?? null;
    const draftSubmitUnexpected = steps.map((s) => s?.data?.draftSubmitUnexpected).find((d) => d && typeof d === "object") ?? null;
    // #436 PR1 — THE STAGED DRAFT'S REVIEW DIGEST, off the adapter itself (never a step's data): the
    // backend's one writer records it from this in-memory result and keeps it out of result_json.
    const stagedReview = (adapter as { stagedReviewCapture?: unknown }).stagedReviewCapture;
    // #340 — A RUN STOPPED FROM OUTSIDE (a person's cancel, or the stall clock), lifted for the backend:
    // it records `cancelled` / a named stall, never a filing.
    const runCancelled = steps.map((s) => s?.data?.runCancelled).find((d) => d && typeof d === "object") ?? null;
    const replayStalled = steps.map((s) => s?.data?.replayStalled).find((d) => d && typeof d === "object") ?? null;

    // Leave the browser OPEN for the human ONLY when: this is a guided-manual run (no
    // autosubmit), it's headed (the human is watching), it staged cleanly to review, and we
    // have a userDataDir to track/close it by later. Otherwise fall through to close().
    // A PAUSE IS TOLD, NOT DROPPED (portal-run-close 8). This read reviewResult.pauseReason only, and
    // stopAtReview never carries one: replay's fill-step pauses — signature_no_signer, and the
    // approved final submit's CAPTCHA (mfa_captcha) or fee page (fee_payment) — reached the backend
    // as plain failures (and its recipe-demote classifier). The first step that paused names it.
    const stepPause = steps.map((s) => (typeof s?.pauseReason === "string" ? s.pauseReason : "")).find(Boolean) || null;
    leaveBrowserOpen = !options.autoSubmit && options.headless === false && reviewResult.ok && !finalSubmitClicked && !!options.userDataDir;
    // A PAUSED HEADED RUN KEEPS ITS WINDOW for the person the pause is for — the challenge to solve,
    // the fee to pay, the signature to give — as the learner does at its park. The replay's network
    // backstop is already off (fillApplication disposes it before returning), so nothing blocks
    // that person's own clicks.
    if (stepPause && options.headless === false && !!options.userDataDir) leaveBrowserOpen = true;
    windowPause = stepPause;
    // A RECIPE STEP THAT FAILED (or a replay that ran its steps and still stopped short of the review
    // page) KEEPS ITS WINDOW FOR THE PERSON TO FINISH (owner 2026-11-21: "the fix
    // screen was hit, I approved it, then it was still getting stuck"). Closing it threw away the one
    // page where a person could show the step the recipe could not do. Only a headed guided replay
    // whose caller keeps the person's fixes (onHumanFixStep), that got past login into the steps, and
    // that clicked nothing filing-shaped: never after a cancel or a stall (a stopped run is closed),
    // never after a draft click or an approved run. The network backstop is already off (fillApplication
    // disposed it), so nothing blocks the person; automation does nothing more in this window.
    leftOpenForFix = !leaveBrowserOpen && !ok && !options.autoSubmit && options.headless === false && !!options.userDataDir
      && typeof options.onHumanFixStep === "function" && typeof adapter.armFixCaptureAfterFailure === "function"
      && openResult.ok && (fillResult.ok === false || reviewResult.ok === false) && !finalSubmitClicked && !runCancelled && !replayStalled
      && !draftCreatedByReplay && !draftSubmitUnexpected && !existingDraft;
    if (leftOpenForFix) leaveBrowserOpen = true;

    // DID THE APPROVED CLICK'S REQUEST REACH THE PORTAL? (portal-run-close-2 M3.) The network
    // backstop's own record: true = a state-changing request was admitted in the approved slot or
    // the clicked page navigated; false = the click sent nothing it saw (a native confirm()
    // Playwright dismissed used to end exactly so, while finalSubmitClicked said true and the
    // audit said "automation (final submit approved by …)"); null = no backstop to tell (a
    // hand-coded adapter). finalSubmitClicked stays the CLICK's record — the duplicate guard keys
    // on it, and a request by a channel the backstop cannot see (a WebSocket) would still be a
    // filing — except where a dialog WE dismissed cancelled the click (then it is false).
    const sentFlags = steps.map((s) => s?.data?.finalSubmitRequestSent).filter((v): v is boolean => typeof v === "boolean");
    const finalSubmitRequestSent: boolean | null = sentFlags.length ? sentFlags.some(Boolean) : null;

    // THE DRAFT THIS RUN LEFT, AS THE PORTAL NAMES IT (dryrun-0928 B11). A run that stopped at review
    // left a draft on a real account; its reference is read off the page it stopped on — its URL, by
    // the one identifier filter (submissionLedger.draftReferenceFromUrl) — so the draft ledger can
    // name it (PowerClerk's ProjectId). Never by navigating: this window is the one a person submits
    // in. An Accela wizard URL carries no record key, and the reference then says so (id "").
    let draftReference: { link: string; id: string } | null = null;
    // THE FEE AT THE STOP (#576): what a fee_payment stop read off the page (amount, lines, the
    // masked screenshot, the page's own link). Carried up for the backend's run row and card.
    const feeStop = stepPause === "fee_payment"
      ? steps.map((s) => s?.data?.feeStop).find((d) => d && typeof d === "object") ?? null
      : null;
    if (reviewResult.ok && !finalSubmitClicked) {
      try {
        const pg = (adapter as unknown as { page?: { url?: () => string } | null }).page;
        const here = pg && typeof pg.url === "function" ? String(pg.url() ?? "") : "";
        if (here) draftReference = draftReferenceFromUrl(here);
      } catch { /* a page we cannot read names no draft */ }
    }
    // A FEE STOP NAMES ITS APPLICATION TOO (#576): the stop happened on the application's own page
    // (the review page with "Submit & Pay", or the fee page after the click), and the person who
    // pays needs the way back to it. Read off the page the stop read, never by navigating.
    if (!draftReference && feeStop && typeof (feeStop as { pageLink?: unknown }).pageLink === "string" && (feeStop as { pageLink: string }).pageLink) {
      draftReference = { link: (feeStop as { pageLink: string }).pageLink, id: String((feeStop as { pageRef?: unknown }).pageRef ?? "") };
    }

    return {
      portalName: adapter.portalName,
      ok,
      finalSubmitClicked,
      finalSubmitRequestSent,
      // Legacy field kept for older consumers; mirrors finalSubmitClicked.
      finalSubmitClickedByAutomation: finalSubmitClicked,
      // True when the staged browser is left open at the review screen for the human to
      // submit (so the UI can say "the portal is open — verify and click Submit").
      browserLeftOpen: leaveBrowserOpen,
      // The window was kept at a FAILED step for the person to finish (their fixes are reported).
      // fixAnchorStepIndex: the failed step, as an index into the steps THIS run executed (the caller maps
      // it back to the stored recipe), so the person's fixes land exactly there.
      // fixAnchorAtEnd: every step ran but the run stopped short of the review page (a step found
      // nothing to act on and was skipped), so the person carries on from the page it ended on — their
      // fixes go after the last step, before the review stop.
      ...(leftOpenForFix
        ? fillResult.ok === false
          ? { browserLeftOpenForFix: true, fixAnchorStepIndex: typeof fillResult.data?.failedStepIndex === "number" ? fillResult.data.failedStepIndex : null }
          : { browserLeftOpenForFix: true, fixAnchorStepIndex: null, fixAnchorAtEnd: true }
        : {}),
      capturedPermitNumber: captured?.permitNumber || "",
      capturedConfirmationNumber: captured?.confirmationNumber || "",
      capturedRecordLink: captured?.recordLink || "",
      ...(draftReference && draftReference.link ? { draftReference } : {}),
      ...(existingDraft ? { existingDraft } : {}),
      // #682 review: the replay stopped because this project's own draft reads FILED on the portal —
      // the same named stop as the learner's (existing_draft_filed).
      ...(existingDraft && (existingDraft as { filed?: unknown }).filed === true ? { stopReason: "existing_draft_filed" } : {}),
      ...(draftCreatedByReplay ? { draftCreatedByReplay } : {}),
      ...(draftSubmitUnexpected ? { draftSubmitUnexpected } : {}),
      ...(stagedReview && typeof stagedReview === "object" ? { stagedReview } : {}),
      ...(runCancelled ? { runCancelled } : {}),
      ...(replayStalled ? { replayStalled } : {}),
      evidenceDir,
      outcomeShotPath,
      ...(confirmationShotPath ? { confirmationShotPath } : {}),
      ...(confirmationShotRefused ? { confirmationShotRefused } : {}),
      ...(feeStop ? { feeStop } : {}),
      pauseReason: stepPause,
      internalFinalReviewPacketRequired: true,
      reviewerBlockerCount: options.reviewerReport?.findings.filter((f) => f.severity === "blocker").length ?? 0,
      steps,
    };
  } catch (err) {
    // Any thrown error → ok:false (never let an exception read as success).
    return {
      portalName: adapter.portalName,
      ok: false,
      finalSubmitClicked: false,
      finalSubmitClickedByAutomation: false,
      pauseReason: null,
      steps: [{ ok: false, message: `Portal run errored: ${err instanceof Error ? err.message : String(err)}` }],
    };
  } finally {
    // Guided-manual headed run that staged cleanly: KEEP the browser open at the review
    // screen so the human can submit, tracked by userDataDir so the next run closes it.
    // Every other path (autosubmit, headless, failed, errored) closes so the profile lock
    // is released and the next run can launch.
    if (leftOpenForFix && options.userDataDir) {
      // The person finishes the step the replay could not; their fixes are reported, never merged
      // here; a submit they make in it is read and reported like one at review (#282).
      trackOpenAdapter(options.userDataDir, adapter, owner, "fix", options.runId ?? null);
      await armFixWindow(adapter, options);
    } else if (leaveBrowserOpen && options.userDataDir) {
      trackOpenAdapter(options.userDataDir, adapter, owner, windowPause ? "paused" : "review", options.runId ?? null, windowPause);
      // WATCH FOR THE OPERATOR'S SUBMIT. This is the window they file in, and the page that
      // comes back after their click carries the record number the whole product keys on —
      // which until now a person read off the screen and typed into a form (~258
      // interruptions per 100 projects, the largest avoidable cost measured). Hard rule 1
      // is untouched: the human clicks, we only read what appears afterwards. A failed or
      // unconfident read changes nothing and the manual form still works exactly as today.
      void armSubmitCapture(adapter, options);
    } else {
      await adapter.close();
    }
    endPortalSession(options.userDataDir, releaseLogin, (leftOpenForFix || leaveBrowserOpen) && !!options.userDataDir);
    // The plaintext session file is always shredded — it's already loaded into the open
    // context, so removing it from disk does not affect a left-open browser.
    shredTmpStateFile(tmpStatePath);
  }
}

export async function stageWithAccela(project: ProjectRecord, files: string[], options: StageOptions = {}): Promise<Record<string, unknown>> {
  return browserLimiter(() => runAdapter(new OregonEPermittingAdapter(), project, files, options));
}

export async function stageWithPowerClerk(project: ProjectRecord, files: string[], options: StageOptions = {}): Promise<Record<string, unknown>> {
  return browserLimiter(() => runAdapter(new PowerClerkAdapter(), project, files, options));
}

// Replay an admin-recorded recipe for an AHJ/utility portal the bot wasn't hand-coded
// for. fieldValues + docsByType are resolved server-side (project + client overlay +
// split docs). Same runner, same guardrail — stops at review, never submits.
export async function stageWithRecipe(
  recipe: PortalRecipe,
  project: ProjectRecord,
  fieldValues: Record<string, string>,
  docsByType: Record<string, string>,
  files: string[],
  options: StageOptions = {},
): Promise<Record<string, unknown>> {
  return browserLimiter(async () => {
    // A SIGN-IN PARKED AT A SECURITY CODE / CAPTCHA is listed as an open window and told to the caller
    // (the backend's staff alert) the moment it parks; the entry goes when the sign-in moves on or
    // the run ends (owner process review 2026-12-01).
    const loginUrl = options.loginUrl ?? recipe.portalUrl;
    const wait = personWaitReporter(`wait:${options.runId || `${project.id}:${Date.now()}`}`, {
      projectId: project.id ?? null,
      track: trackFromOwner(windowOwnerOf(project.id, { recipe })),
      site: accountSiteOf(loginUrl, options.userDataDir),
      holdsLogin: Boolean(accountLeaseKey(loginUrl, options.credential?.username, options.userDataDir)),
      runId: options.runId ?? null,
    }, options.onPersonWait);
    try {
      return await runAdapter(new RecipeAdapter(recipe, fieldValues, docsByType, {
        autoSubmit: options.autoSubmit, beforeUpload: options.beforeUpload,
        runApproval: options.runApproval ?? null, runId: options.runId,
        onProgress: options.onProgress,
        owedAttachments: options.owedAttachments,
        siteDraft: options.siteDraft,
        draftSubmitStamp: options.draftSubmitStamp ?? null,
        // The review page is handed to a person only when this caller watches for their submit (#333).
        handOverReview: typeof options.onSubmitCaptured === "function",
        stagedReview: options.stagedReview ?? null,
        abortSignal: options.abortSignal ?? null,
        stallTimeoutMs: options.stallTimeoutMs,
        onHumanFixStep: options.onHumanFixStep,
        infoPageAuto: options.infoPageAuto ?? null,
        uploadNameRules: options.uploadNameRules ?? null,
        onUploadRenamed: options.onUploadRenamed,
        onPersonWait: wait.start,
        onPersonWaitEnd: wait.end,
      }), project, files, options);
    } finally {
      wait.end();
    }
  });
}

/** What a caller hears when a run parks for a person: what for, since when (ms), how long the window
 *  is held, and the login's site. Never a credential, never the portal's text. */
export type PersonWaitNotice = { kind: PersonWaitKind; since: number; waitMs: number; site: string };

/**
 * A LIVE PARK, LISTED AND TOLD (owner process review 2026-12-01). `start` lists the run as an open
 * window waiting for a person and tells `tell` once; `end` takes it off the list (idempotent). A
 * notifier that throws never reaches the run.
 */
export function personWaitReporter(
  key: string,
  base: { projectId: string | null; track: string; site: string; holdsLogin: boolean; runId: string | null },
  tell?: (wait: PersonWaitNotice) => void,
): { start: (w: { kind: PersonWaitKind; since: number; waitMs: number }) => void; end: () => void } {
  let told = false;
  return {
    start: (w) => {
      noteOpenWindow(key, { ...base, why: "person_wait", waitKind: w.kind, since: new Date(w.since).toISOString() });
      if (told) return;
      told = true;
      try { tell?.({ kind: w.kind, since: w.since, waitMs: w.waitMs, site: base.site }); } catch { /* a notifier never changes the outcome */ }
    },
    end: () => dropOpenWindow(key),
  };
}

// CORRECTION CONTINUATION: reopen a SUSPENDED filing's correction form on the live portal.
//
// Binds the ORIGINAL application number (from the project's tracking target) and drives
// login → open THAT filing → choose the named correction form (correctionForm.ts — the
// cancellation form beside it is refused by name, ambiguity is refused outright) → stage
// revised documents through the attach-time gate → STOP for operator review. It never
// creates a new application and never clicks any submit/withdraw/cancel control; the
// resubmit confirmation is the human's click in the browser this run leaves open (headed).
//
// Returns the backend contract { ok, finalSubmitClicked:false, needsHuman?, offeredForms?,
// reopenedForm?, ... } — a refusal or ambiguity comes back needsHuman with the candidate
// forms listed, so the operator sees what was offered rather than a silent no-op.
export async function runCorrectionReopen(
  recipe: PortalRecipe,
  applicationNumber: string,
  docsByType: Record<string, string>,
  options: StageOptions = {},
): Promise<Record<string, unknown>> {
  return browserLimiter(async () => {
    const adapter = new RecipeAdapter(recipe, {}, docsByType, { beforeUpload: options.beforeUpload });
    let tmpStatePath: string | undefined;
    let leaveBrowserOpen = false;
    // Hold the login (#281), then release the profile lock a prior guided-manual review browser of
    // this filing may still hold.
    const owner = `reopen:${String(applicationNumber ?? "")}|${recipe.scopeType ?? ""}`;
    let releaseLogin: () => void = () => {};
    try {
      releaseLogin = await beginPortalSession({ userDataDir: options.userDataDir, loginUrl: options.loginUrl ?? recipe.portalUrl, username: options.credential?.username, owner });
      tmpStatePath = resolveStorageStatePath(options.encryptedStorageStatePath);
      const loginResult = await adapter.login({
        storageStatePath: tmpStatePath,
        headless: options.headless,
        credential: options.credential,
        userDataDir: options.userDataDir,
      });
      if (!loginResult.ok) {
        return {
          portalName: adapter.portalName,
          ok: false,
          finalSubmitClicked: false,
          finalSubmitClickedByAutomation: false,
          needsHuman: false,
          pauseReason: loginResult.pauseReason ?? null,
          message: `Login failed before the correction reopen ran: ${String(loginResult.message ?? loginResult.pauseReason ?? "no reason given")}`.slice(0, 300),
          steps: [loginResult],
        };
      }

      const reopenResult = await adapter.reopenSuspendedFiling(applicationNumber);
      const data = (reopenResult.data ?? {}) as Record<string, unknown>;
      // Leave the headed browser OPEN at the reopened form so the operator finishes and
      // resubmits in it (same guided-manual contract as staging); headless/server closes.
      leaveBrowserOpen = reopenResult.ok && options.headless === false && !!options.userDataDir;
      return {
        portalName: adapter.portalName,
        ok: reopenResult.ok,
        finalSubmitClicked: false,
        finalSubmitClickedByAutomation: false,
        needsHuman: data.needsHuman === true,
        offeredForms: Array.isArray(data.offeredForms) ? data.offeredForms.map((f) => String(f)) : [],
        reopenedForm: String(data.reopenedForm ?? ""),
        reopenWhy: String(data.reopenWhy ?? ""),
        attachedDocs: Number(data.attachedDocs ?? 0),
        attachGateStopped: data.attachGateStopped === true,
        // Why a document did not attach (a refused/failed attach), not just the count.
        driftWarnings: Array.isArray(data.driftWarnings) ? data.driftWarnings.map((w) => String(w)) : [],
        applicationNumber: String(applicationNumber ?? ""),
        browserLeftOpen: leaveBrowserOpen,
        pauseReason: reopenResult.pauseReason ?? null,
        message: reopenResult.message,
        steps: [loginResult, reopenResult],
      };
    } catch (err) {
      return {
        portalName: adapter.portalName,
        ok: false,
        finalSubmitClicked: false,
        finalSubmitClickedByAutomation: false,
        needsHuman: true,
        pauseReason: null,
        message: `Correction reopen errored: ${err instanceof Error ? err.message : String(err)}`,
        steps: [{ ok: false, message: `Correction reopen errored: ${err instanceof Error ? err.message : String(err)}` }],
      };
    } finally {
      if (leaveBrowserOpen && options.userDataDir) {
        trackOpenAdapter(options.userDataDir, adapter, owner, "reopen", options.runId ?? null);
      } else {
        await adapter.close();
      }
      endPortalSession(options.userDataDir, releaseLogin, leaveBrowserOpen && !!options.userDataDir);
      shredTmpStateFile(tmpStatePath);
    }
  });
}

// AUTONOMOUS LEARN: drive an unknown portal with an LLM planner, fill the form up to
// the review screen, record a reusable recipe, and STOP. Never clicks final submit/pay.
// Leaves a HEADED browser open at the review screen (tracked by userDataDir, released by the next
// stage) when the learn reached review so the human can verify + submit; otherwise closes the
// browser (releases the userDataDir lock). Always shreds the session file.
export async function learnPortal(input: {
  portalName: string;
  portalUrl: string;
  project: ProjectRecord;
  planner: import("./adapters/autoLearnAdapter").LearnPlanner;
  credential?: { username: string; password: string };
  userDataDir?: string;
  encryptedStorageStatePath?: string;
  headless?: boolean;
  maxPages?: number;
  /** The learn PARKED for a person at a security code or CAPTCHA, window open (owner process review
   *  2026-12-01): told once per learn, the backend raises a staff alert. A signature park is not one. */
  onPersonWait?: (wait: PersonWaitNotice) => void;
  /** Wall-clock cap for the page walk; the run stops itself rather than being abandoned. */
  budgetMs?: number;
  // docType → upload-ready file path (from the doc-splitting tools). Lets the learner
  // attach the right split document at each portal upload control while learning.
  docsByType?: Record<string, string>;
  beforeUpload?: (docType: string, file: string) => void;
  // "combined" (AHJ/Accela) attaches the full plan-set PDF to every upload control;
  // "split" (utility/PowerClerk) attaches the matching split sheet per control. Default split.
  uploadMode?: "split" | "combined";
  // Which deterministic policy-answer set the learner may apply ("residential_nem" for
  // utility NEM portals, "none" for AHJ/permit portals). See AutoLearnAdapter options.
  policyProfile?: "residential_nem" | "permit_standard" | "none";
  // Field keys a REPLAY can resolve. Passed through so the learner refuses to record a
  // binding that could never fill on a future project.
  bindableFields?: string[];
  // Optional live-progress sink so callers can drive a UI progress bar. Non-PII signals only.
  onProgress?: import("./adapters/autoLearnAdapter").LearnProgressFn;
  // PATCH-BY-DEMONSTRATION sink: when the headed browser is left open at review, every
  // hand-made fix (fill/select/check/upload/click) is captured and streamed here as a
  // RecipeStep so the backend can merge it into the learned recipe. Sensitive values are
  // never included; final-submit/pay clicks are never captured.
  onHumanStep?: (step: import("../../shared/src/types").RecipeStep) => void;
  // THE HUMAN'S SUBMIT ONLY MADE A DRAFT (#302). When the page the operator's final-submit click
  // produced reads as a draft-created page (draftCreated.ts), this fires INSTEAD of passing the
  // submit signal to onHumanStep: nothing was filed, so the recording is not promoted on it.
  onDraftCreated?: (draft: DraftCreatedObserved) => void;
  /** This project's existing draft to continue instead of starting an application (#302). */
  continueDraft?: import("./adapters/autoLearnAdapter").ContinueDraft;
  /** A named person's approval of THIS run's signature request (#308), and the run's id. */
  signatureRequestApproval?: import("../../shared/src/signatureRequestGate").SignatureRequestApproval | null;
  runId?: string;
  /** #344: the human-verified information pages (backend infoPages.liveInfoPagePasses) and the
   *  backend's answer to "did this project already make progress on this portal origin?" (not
   *  given = yes: refuses). Only the network backstop reads them. */
  infoPagePasses?: import("../../shared/src/types").VerifiedInfoPage[];
  infoPagePriorProgress?: boolean;
  /** #366: the backend handed this attempt no reading (its fail-closed stand-in): no pass, no card. */
  infoPagePassUnavailable?: boolean;
  /** #344 round 5: asked by the network backstop AT THE ADMISSION of a verified page's one request —
   *  the backend checks the verification's limits again and writes the use in one transaction
   *  (infoPages.reserveInfoPagePassUse). Refusals (empty = reserved); a refusal, a throw or none
   *  given holds the request exactly as on main. */
  reserveInfoPagePass?: (p: { passId: string; where: string; switchKey?: string }) => ReadonlyArray<string> | Promise<ReadonlyArray<string>>;
  /** #344 round 2: told at once of every information page the backstop admitted (the backend
   *  writes the use down before the walk goes on). */
  onInfoPagePassed?: (p: { passId: string; where: string }) => void;
  /** #344 round 3/4: THIS JOB'S OWN VALUES, key → value (backend autoLearn infoPageJobValues): the
   *  page after a verified information page must HOLD one of them, in a control bound to its key,
   *  before the run leaves it. */
  infoPageProofValues?: Record<string, string>;
  /** #279: the automatic information-page pass (backend autoLearn: the authority's person-verified
   *  domains, the page identities switched off, the admission hook). null / absent = none. */
  infoPageAuto?: import("./filingBackstop").InfoPageAutoOptions | null;
  // Equipment identity (inverterMake/inverterModel/moduleMake/moduleModel) for the
  // adapter's deterministic PV-spec combobox pass.
  equipment?: Record<string, string>;
  certifiedAliases?: Record<string, string[]>;
  contactIdentity?: import("./adapters/autoLearnAdapter").ContactIdentity;
  siteContactIdentity?: import("./adapters/autoLearnAdapter").ContactIdentity;
  /** City/ZIP/owner + discipline, so an address-disambiguation grid can refuse a row that
   *  belongs to another property rather than guessing between them. */
  siteIdentity?: import("./addressVersion").SiteIdentity;
  /** #166: the per-job lookup's record type / work item for this permit, with its standing. A
   *  VERIFIED one is ticked by the learner wherever a page offers it (by label); a seeded one is
   *  the planner's hint only. null / omitted on a utility learn or with nothing on file. */
  targetRecordType?: import("../../shared/src/types").LearnTargetRecordType | null;
  /** Operator delegation: click the recorded final submit rather than leaving it for a human.
   *  Honoured only alongside PORTAL_ALLOW_FINAL_SUBMIT=1, checked at the click itself. */
  allowFinalSubmit?: boolean;
  /** Whether the project says a battery exists; false guards against declaring one. */
  hasBattery?: boolean;
  /** #379: this job's new-vs-existing answer for the learner's mapping pass ("" = unknown). */
  systemNewness?: string;
  /** Whether the job says a back-up generator is on the premises; undefined = the job does not say. */
  hasGenerator?: boolean;
  /** Accept a cookie banner offering nothing but an acceptance; decline is always tried first. */
  allowConsentAccept?: boolean;
  /** The stored credential for a HOST, for a login form met mid-run (bound by name; see
   *  AutoLearnAdapter options). The backend should pass its host resolver
   *  (getDecryptedCredentialByUrl for the client); without it the run's own credential is used
   *  only on the start URL's site. */
  credentialForUrl?: (url: string) => { username: string; password: string } | null | undefined | Promise<{ username: string; password: string } | null | undefined>;
  /** No-fill-progress bound for the walk (default 360 s). */
  noProgressBudgetMs?: number;
  /** How long a real MFA/CAPTCHA holds the run for a person (see AutoLearnAdapter options).
   *  Omitted in production: headed = PORTAL_PROFILE_WAIT_MS under the run ceiling, headless = 0. */
  parkMs?: number;
}): Promise<import("./adapters/autoLearnAdapter").LearnResult> {
  const { AutoLearnAdapter } = await import("./adapters/autoLearnAdapter");
  // A PARK IS TOLD, NOT INFERRED. A second factor at login or a signature stop parks the run for
  // a person; the reason reaches the debug bundle as an event and the dashboard as a progress
  // message (phase "page" — the closed LearnProgress union is read by jobQueue's percent map),
  // so a parked run no longer looks like a hung one. Never a credential, never a name.
  const parkState: { last: { reason: string; waitMs: number } | null } = { last: null };
  // A PARK AT A SECURITY CODE / CAPTCHA is listed as an open window and told (staff alert) — only a
  // park holdForPerson named ("mfa_captcha: …"); a signature stop parks too and is not one. The entry
  // goes at the next progress that is not a park (the walk moved on) and when the learn ends.
  const learnWait = personWaitReporter(`wait:learn:${input.runId || `${input.project?.id ?? ""}:${Date.now()}`}`, {
    projectId: input.project?.id ?? null,
    track: "learn",
    site: accountSiteOf(input.portalUrl, input.userDataDir),
    holdsLogin: Boolean(accountLeaseKey(input.portalUrl, input.credential?.username, input.userDataDir)),
    runId: input.runId ?? null,
  }, input.onPersonWait);
  let learnWaiting = false;
  const onLearnProgress: typeof input.onProgress = input.onProgress || input.onPersonWait
    ? (p) => {
      if (learnWaiting && !/^Paused for a person/.test(String(p?.message ?? ""))) { learnWaiting = false; learnWait.end(); }
      input.onProgress?.(p);
    }
    : undefined;
  const onPark = (info: { reason: string; waitMs: number }): void => {
    parkState.last = info;
    if (/^mfa_captcha\b/.test(String(info?.reason ?? ""))) {
      learnWaiting = true;
      learnWait.start({ kind: personWaitKind(info.reason), since: Date.now(), waitMs: Math.max(0, Number(info.waitMs) || 0) });
    }
    try { adapter.debug?.event({ type: "parked", reason: String(info.reason ?? "").slice(0, 200), waitMs: info.waitMs }); } catch { /* diagnostics are best-effort */ }
    try {
      input.onProgress?.({ phase: "page", pageCount: 0, maxPages: input.maxPages ?? 18, message: `Paused for a person: ${String(info.reason ?? "").slice(0, 200)}` });
    } catch { /* a notifier must never change the outcome */ }
  };
  const adapter = new AutoLearnAdapter(input.portalName, input.planner, { parkMs: input.parkMs, credentialForUrl: input.credentialForUrl, noProgressBudgetMs: input.noProgressBudgetMs, maxPages: input.maxPages, budgetMs: input.budgetMs, docsByType: input.docsByType, beforeUpload: input.beforeUpload, uploadMode: input.uploadMode, policyProfile: input.policyProfile, bindableFields: input.bindableFields, onProgress: onLearnProgress, onPark, equipment: input.equipment, certifiedAliases: input.certifiedAliases, contactIdentity: input.contactIdentity, siteContactIdentity: input.siteContactIdentity, siteIdentity: input.siteIdentity, targetRecordType: input.targetRecordType ?? null, allowFinalSubmit: input.allowFinalSubmit, hasBattery: input.hasBattery, hasGenerator: input.hasGenerator, systemNewness: input.systemNewness, allowConsentAccept: input.allowConsentAccept, continueDraft: input.continueDraft, signatureRequestApproval: input.signatureRequestApproval ?? null, runId: input.runId, infoPagePasses: input.infoPagePasses, infoPagePriorProgress: input.infoPagePriorProgress, infoPagePassUnavailable: input.infoPagePassUnavailable, reserveInfoPagePass: input.reserveInfoPagePass, onInfoPagePassed: input.onInfoPagePassed, infoPageProofValues: input.infoPageProofValues, infoPageAuto: input.infoPageAuto ?? null });
  let tmpStatePath: string | undefined;
  let leaveOpen = false;
  // Hold the login (#281: the second sign-in of 2026-11-23 was a LEARN on another utility's tenant),
  // then close a browser a prior guided-manual stage of this project left open on this profile so the
  // recorder can launch. Before the wall-clock ceiling below, so waiting never eats the learn's time.
  const learnOwner = windowOwnerOf(input.project?.id, adapter, "*");
  let releaseLogin: () => void;
  try {
    releaseLogin = await beginPortalSession({ userDataDir: input.userDataDir, loginUrl: input.portalUrl, username: input.credential?.username, owner: learnOwner });
  } catch (err) {
    return {
      ok: false,
      portalName: input.portalName,
      steps: [],
      reviewScreen: { fields: [], bodyTextSnippet: "" },
      finalSubmitRecorded: false,
      pageCount: 0,
      pauseReason: null,
      message: `Auto-learn errored: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // HARD WALL-CLOCK CEILING. A learn could previously hang forever: measured live on
  // 2026-08-31, an Accela run went silent mid-wizard for 13+ minutes, still holding a
  // browser and a portal session, with no timeout anywhere to end it. The job-level
  // watchdog does not help — the in-flight guard exists precisely to stop it reclaiming a
  // long portal run, so a hung run is indistinguishable from a slow one and simply sits
  // there. On a workstation you notice; on an unattended server it is a wedged worker and,
  // now that profiles queue, everything behind it for that portal waits too.
  //
  // Force-closing the browser is what actually breaks the hang: whatever Playwright call is
  // stuck rejects, and the run unwinds through its normal error path into a failed job with
  // a real message. Generous by default — a legitimate LLM-driven learn takes minutes.
  const runCeilingMs = Math.max(60_000, Number(process.env.PORTAL_RUN_MAX_MS ?? 25 * 60_000));
  let ceiling: NodeJS.Timeout | undefined = setTimeout(() => {
    try {
      adapter.debug?.event({ type: "run_ceiling_exceeded", ms: runCeilingMs });
    } catch { /* diagnostics are best-effort */ }
    // Close the context out from under the stuck call; the run fails rather than hanging.
    void adapter.forceClose?.();
  }, runCeilingMs);
  const clearCeiling = () => { if (ceiling) { clearTimeout(ceiling); ceiling = undefined; } };

  try {
    tmpStatePath = resolveStorageStatePath(input.encryptedStorageStatePath);
    const loginResult = await adapter.login({
      storageStatePath: tmpStatePath,
      headless: input.headless,
      credential: input.credential,
      userDataDir: input.userDataDir,
      startUrl: input.portalUrl,
    });
    // How the login ended, carried on BOTH outcomes so the backend's login health is keyed on
    // the status (a success clears a stale mark; a never-posted form writes nothing).
    const login = (loginResult.data as { login?: import("./adapters/autoLearnAdapter").LearnResult["login"] } | undefined)?.login;
    if (!loginResult.ok) {
      adapter.debug?.finalize({ outcome: "login_failed", ok: false, pauseReason: loginResult.pauseReason ?? null, message: loginResult.message });
      return {
        ok: false,
        portalName: input.portalName,
        steps: [],
        reviewScreen: { fields: [], bodyTextSnippet: "" },
        finalSubmitRecorded: false,
        pageCount: 0,
        pauseReason: loginResult.pauseReason ?? null,
        message: loginResult.message,
        debugDir: adapter.debug?.dir,
        ...(login ? { login } : {}),
      };
    }
    input.onProgress?.({
      phase: "login",
      pageCount: 0,
      maxPages: input.maxPages ?? 18,
      message: "Logged in — opening the application…",
    });
    const learnResult = await adapter.learn(
      { storageStatePath: tmpStatePath, headless: input.headless, credential: input.credential, userDataDir: input.userDataDir, startUrl: input.portalUrl },
      input.project,
    );
    // Leave the headed browser OPEN at the review screen (tracked by userDataDir, released by the
    // next stage's closePriorStagingBrowser) so the human can verify + submit — mirroring the
    // guided-manual replay. Only when the learn actually REACHED review AND we're headed (the human
    // is watching); a headless/server run or a learn that never reached review still closes.
    // A DRAWN-SIGNATURE STOP is the same hand-off one page earlier (portal-run-close 6): the
    // portal wants a person's hand on the pad, so the browser stays open for that person exactly
    // as it does at review and at the second-factor park — closing it threw the walked draft away.
    const parkedForSignature = learnResult.pauseReason === "signature_drawn";
    leaveOpen = (learnResult.reachedReview === true || parkedForSignature) && !resolveHeadless(input.headless) && !!input.userDataDir;
    if (leaveOpen && parkedForSignature) {
      try { adapter.debug?.event({ type: "browser_left_open", why: "signature_drawn", parked: parkState.last?.reason ?? null }); } catch { /* best-effort */ }
    }
    // Arm patch-by-demonstration on the browser being left open: the human finishing the
    // missed fields at review teaches the recipe those fields for every future project.
    if (leaveOpen && input.onHumanStep) {
      try { await adapter.armHumanCapture(draftAwareHumanSink(adapter, input.onHumanStep, input.onDraftCreated)); } catch { /* capture is best-effort */ }
    }
    if (login && !learnResult.login) learnResult.login = login;
    return learnResult;
  } catch (err) {
    // learn() already recorded the error + stack into the bundle and finalized it; make sure
    // the bundle path still reaches the backend so a thrown run is diagnosable.
    adapter.debug?.finalize({ outcome: "error", ok: false, message: err instanceof Error ? err.message : String(err) });
    return {
      ok: false,
      portalName: input.portalName,
      steps: [],
      reviewScreen: { fields: [], bodyTextSnippet: "" },
      finalSubmitRecorded: false,
      pageCount: 0,
      pauseReason: null,
      message: `Auto-learn errored: ${err instanceof Error ? err.message : String(err)}`,
      debugDir: adapter.debug?.dir,
    };
  } finally {
    // Disarm the ceiling first: a run that finished must never have its browser closed out
    // from under a human who is being handed it at review.
    clearCeiling();
    learnWait.end();
    // Keep a reached-review headed browser open for the human (tracked for cleanup); every other
    // path (login fail, headless/server, error, never-reached-review) closes to release the lock.
    if (leaveOpen && input.userDataDir) {
      trackOpenAdapter(input.userDataDir, adapter, learnOwner, "learn", input.runId ?? null);
    } else {
      await adapter.close();
    }
    endPortalSession(input.userDataDir, releaseLogin, leaveOpen && !!input.userDataDir);
    shredTmpStateFile(tmpStatePath);
  }
}

// Read-only portal status scrape. Opens a browser session for the given adapter type,
// calls checkStatus(), and returns the raw status text (or null on failure/not supported).
// SAFETY: only calls login() + checkStatus() — never fill, click-submit, or pay.
// A null result is never silent (issue #161): `onReason` hears why (no reader for the portal,
// the sign-in failed or asked for MFA, the status read failed, or where it looked and how far).
export async function checkStatusWithAdapter(
  adapterType: "accela" | "powerclerk" | "recipe",
  applicationNumbers: string[],
  options: StageOptions & {
    recipe?: PortalRecipe; fieldValues?: Record<string, string>; docsByType?: Record<string, string>; onReason?: (reason: string) => void;
    /** The found filing's own record link (#413), reported only beside a status that was read. */
    onRecordLink?: (link: string) => void;
  },
): Promise<string | null> {
  let tmpStatePath: string | undefined;
  let adapter: import("./adapter").PortalAdapter | null = null;
  const report = (reason: string) => { try { options.onReason?.(reason.slice(0, 300)); } catch { /* reporting never breaks a check */ } };
  // Release a left-open guided-manual browser on this profile before opening a status check.
  await closePriorStagingBrowser(options.userDataDir);
  try {
    tmpStatePath = resolveStorageStatePath(options.encryptedStorageStatePath);
    const ctx = { storageStatePath: tmpStatePath, headless: options.headless ?? true, credential: options.credential, userDataDir: options.userDataDir, startUrl: options.loginUrl };

    adapter =
      adapterType === "accela" ? new OregonEPermittingAdapter() :
      adapterType === "powerclerk" ? new PowerClerkAdapter() :
      options.recipe ? new RecipeAdapter(options.recipe, options.fieldValues ?? {}, options.docsByType ?? {}, { beforeUpload: options.beforeUpload, onProgress: options.onProgress }) :
      null;

    if (!adapter || !adapter.checkStatus) { report("no status reader for this portal"); return null; }

    const loginResult = await adapter.login(ctx);
    if (!loginResult.ok) {
      report(loginResult.pauseReason === "mfa_captcha"
        ? "the portal asked for MFA or a CAPTCHA; a person has to sign in (a status check never answers one)"
        : `the sign-in failed: ${String(loginResult.message ?? "").slice(0, 200)}`);
      return null;
    }

    const text = await adapter.checkStatus(applicationNumbers);
    if (!text) report(adapter.lastStatusReason || "the portal page held no status for this application");
    const recordLink = text ? String(adapter.lastStatusRecordLink || "") : "";
    if (recordLink) { try { options.onRecordLink?.(recordLink); } catch { /* reporting never breaks a check */ } }
    return text;
  } catch (err) {
    report(`the status read failed: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`);
    return null;
  } finally {
    // P0-1: always close the browser (release the userDataDir lock) and shred the
    // plaintext session file, even on the status-check path.
    if (adapter) await adapter.close();
    shredTmpStateFile(tmpStatePath);
  }
}
