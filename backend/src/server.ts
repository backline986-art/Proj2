import "dotenv/config";
import { validate, portalCredentialCreateSchema, portalCredentialUpdateSchema, autoLearnSchema, codeProfileResearchSchema, codeProfileVerifySchema, jurisdictionQcScreenSchema, permitProcessVerifySchema, reviewSubjectSchema, utilityFilingVerifySchema, jobScopeSchema, utilityStorageModesSchema, utilityStageMeaningSchema, utilityStageMeaningWithdrawSchema, utilityApplicationRequirementsSchema, nemTrackKeepSchema } from "./validation";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import { notFoundPageHtml } from "./notFoundPage";
import fs from "node:fs";
import path from "node:path";
import { applyStateDirEnvDefaults, dbPath as stateDbPath, learnRunsDir, portalProfilesDir } from "./statePaths";
import { openDatabase } from "./db";
import { HttpError } from "./httpError";
import { llmUsageForProject, runWithLlmContext } from "./llmAccounting";
import { parseJson } from "./json";
import { collectDiagnostics, logErrorBlock, logger, maskPublicTokenPath, requestLogger, startupBanner } from "./logger";
import { buildInfo, publicBuildInfo, versionString } from "./buildInfo";
import { COPYRIGHT_NOTICE, PROVENANCE_ID } from "../../shared/src/provenance";
import { checkConcurrencyConfig, readConcurrencyConfig } from "./concurrencyConfig";
import { deleteKnowledgeProfile, verifiedFilingFor, retractCorrectionLearning, saveVerifiedAhjProfile, saveVerifiedUtilityProfile } from "./knowledgeBase";
import {
  listPortalRecipes,
  getPortalRecipe,
  startPortalRecording,
  savePortalRecipeSteps,
  markPortalRecipeForRerecord,
  clearPortalRecipeFlag,
  deletePortalRecipe,
  resolveRecipeFieldValues,
  finishPortalRecipe,
  promoteRecordingIfEligible,
  findAnyRecipeForProject,
  assertOperatorPortalUrlFits,
} from "./portalRecipes";
import { applyRunFixSteps } from "./runFixSteps";
import { stampPermitPathSteps } from "../../shared/src/permitPathSteps";
import { resolvePermitPath } from "./permitPath";
import { recordingDisciplineOf, trackSafeUrl } from "./portalChannel";
import { listPortalPauses, pausePortal, resumePortal } from "./portalPause";
import {
  listPortalCredentials,
  createPortalCredential,
  updatePortalCredential,
  deletePortalCredential,
} from "./portalCredentials";
import {
  listProjectDocuments,
  saveProjectDocument,
  getProjectDocumentFile,
  deleteProjectDocument,
} from "./projectDocuments";
import { buildUtilityPackage } from "./docSplitter";
import { sniffFileKind } from "./fileTypes";
import { buildSubmittalEmailDraft } from "./applicationDocs";
import type { EvidenceTopic } from "./projectEvidence";
import { createClient, deleteClient, getClient, listClients, updateClient } from "./clients";
import { enqueueJob, getJob, inFlightJobCount, jobWorkerRunning, listJobs, processNextJob, startJobWorker } from "./jobQueue";
import { isPublicJobType } from "./publicJobTypes";
import { assigneeFilterKnown, createUser, getUserWorkload, listUsers, updateUser } from "./users";
import { UNASSIGNED_FILTER } from "./openJob";
import { assignJobs, assignDroppedJob, resolveDropAssignee } from "./jobAssignee";
import { listBackups, runBackup, startBackupScheduler } from "./backup";
import { startArtifactRetention } from "./artifactRetention";
import { startMonitorScheduler } from "./scheduler";
import { attachHostThrottleStore, hostPauseLine, listHostPauses } from "./hostThrottle";
import { startStaffDigestScheduler } from "./staffAlerts";
import { startAhjFormRefreshScheduler, startKbLinkCheckScheduler } from "./ahjFormRefresh";
import { startCecSyncScheduler, primeCecCache, syncCecEquipment } from "./cecEquipment";
import { extractZipToWorkdir } from "./batchZip";
import { AUTH_ENABLED, currentUser, login, logout, me, requireAuth, seedAdminUser, setUserPassword, entitlementGate, requestOrg, createApiKey, ADMIN_ROLES, ROLE_SUPERADMIN, bumpSessionVersion, clearSessionCookie, issueSessionCookie, type SessionUser } from "./auth";
import { changeOwnPassword, createStaffLogin, listStaffLogins, resetStaffPassword, setStaffLoginActive } from "./staffLogins";
import { listRecorderTokens, mintRecorderToken, recorderPrincipal, revokeRecorderToken } from "./recorderTokens";
import { PRODUCTS, PRODUCT_KEYS, grantProduct, revokeProduct, orgEntitlements, productsForEdition } from "./entitlements";
import { requestScope, orgFilter, orgClause, reqOrgFilter, assertInScope, auditCrossOrgAccess } from "./scope";
import { folderScanPayload } from "./batchZip";
import type { RequestScope } from "./scope";
import { DEFAULT_ORG_ID } from "./db";
import { ensureStatusShareToken, statusShareUrl } from "./clientNotifier";
import { sendInstallerHandoff } from "./installerHandoff";
import { listCodeProfiles, listRowlessDesignLookups, getCodeProfile, saveResearchedCodeProfile, essRulesOutcome, editionPagesFor, saveVerifiedCodeProfile, codeProfileKey, applyEditionProposal, dismissEditionProposal } from "./codeProfiles";
import { applyCorrectionApproval } from "./correctionAgent";
import { runStandaloneReview, getReviewSubmission, listReviewSubmissions, reviewSubjectToProject } from "./reviewSubject";
import { renderReviewerReportHtml } from "./reviewerEngine";
import { readCorrectionNotice, renderCorrectionNoticeText } from "./correctionNotice";
import { REVIEW_PACKS } from "./reviewPacks";
import { getAutopilotState, maybeResumeAutopilot, refusedTracksToStage, runAutopilotApproval, wantedTracks } from "./autopilot";
import { computeNextStep } from "./nextStep";
import {
  addCommunication,
  createCustomer,
  deleteCustomer,
  getCustomer,
  listCommunications,
  listCustomers,
  undeliveredCommunications,
  updateCustomer,
} from "./crm";
import { clientPortalPayload, clientPortalUrl, ensureClientPortalToken, publicProjectStatusPayload, trackLabel } from "./clientPortal";
import { clientLinkForStaff } from "./clientLinkGuard";
import { buildClientTimeline, clearProjectMilestone, projectMilestones, recordProjectMilestone } from "./clientTimeline";
import { scanStaleStatusClassifications } from "./permitMonitor";
import { getKpiReport, requestNoticedAt } from "./kpi";
import {
  ahjFormRegistry,
  buildFilledFormsForProject,
  effectiveStoredFieldMap,
  fetchFormTemplate,
  setStoredTemplateVerified,
  filledFormPath,
  inspectFormFields,
  matchingForms,
} from "./ahjForms";
import { acquireFromBytes, ensureAhjFormTemplate, formFindAuditDetails, templateProvenance } from "./ahjFormAuto";
import { officialFormDocument, officialFormWords } from "./officialFormDocument";
import { createSignature, deleteSignature, getSignatureImage, listSignatures, setDefaultSignature } from "./signatures";
import { addAuditLog } from "./audit";
import { cancelPortalRun } from "./stageCancel";
import { pauseReasonLabel } from "../../shared/src/pauseReason";
import { buildAuthUrl, exchangeCodeForTokens, gmailStatus, pollGmail } from "./gmail";
import { imapStatus, pollImap, upsertImapSource } from "./emailPoller";
import { projectFieldHistory } from "./fieldHistory";
import { answerPortalQuestions, createIntakeRequest, getIntakeRequestPublic, submitIntakeRequest, portalQuestionStatus } from "./intakeRequests";
import { billFieldReadingsForStaff } from "./billFieldReadings";
import { createCredentialRequest, getCredentialRequestPublic, listCredentialRequests, submitCredentialRequest } from "./credentialRequests";
import {
  addOnboardingFile, decideOnboardingProposals, getOnboardingFile, getOnboardingPublic, listOnboardingProposals, mintOnboardingLink,
  ONBOARDING_FILE_MAX_BYTES, pendingOnboardingProposalIds, removeOnboardingFile, requestOnboardingPortalLogins, revokeOnboardingLink,
  saveOnboardingDraft, submitOnboarding,
} from "./clientOnboarding";
import { publicRateLimit } from "./publicRateLimit";
import { ensureHeartbeat, sseBroadcast, sseSubscribe, setSseOrgResolver } from "./events";
import {
  addManualCorrection,
  draftLatestCorrectionResponse,
  recordDesignRevisionsReceived,
  reopenCorrectionOnPortal,
  resolveCorrection,
  closeCorrectionByHand,
  setCorrectionRejectionReason,
  listOverdueCorrections,
  setCorrectionsSlaDays,
  addProjectNote,
  assignProjectClient,
  captureConfirmation,
  markCorrectionResubmitted,
  createPermitCheckTarget,
  updatePermitCheckTarget,
  createProject,
  updateProject,
  setProjectStatusByOperator,
  setProjectClass,
  researchAndSaveAhj,
  researchAndSaveUtility,
  deleteProject,
  configureEmailTrackingSource,
  getEmailTrackerStatus,
  getHistoricalFailureReport,
  getApplicationDocumentPackage,
  getInstallerActionPacket,
  getKnowledgeBase,
  getLiveProjectReadinessReport,
  getOperationsActionQueue,
  getOperationsBrief,
  getOperationsDailyReport,
  getProjectCommunicationDrafts,
  getProjectDetail,
  rejudgeQcDocumentsAfterLookup,
  getProjectHandoffPacket,
  getProjectList,
  getProjectProcessMap,
  getProjectRunbook,
  getSubmitGateReport,
  getProjectTimelineReport,
  getReviewerReport,
  getReviewerReportWithVision,
  getReviewerReportHtml,
  reviewerReportHistory,
  readStageResults,
  humanVerify,
  suggestReviewValues,
  importKnowledgeFromMbox,
  importKnowledgeFromMboxFile,
  prepareSubmission,
  recordPermitStatusCheck,
  rerunQc,
  syncOperationsPlan,
  updateOperationStep,
  runEmailTracker,
  listUnmatchedEmails,
  attachUnmatchedEmail,
  dismissUnmatchedEmail,
  runProjectWorkflow,
  runPermitChecksNow,
  createRunApproval,
  approvalAcknowledgementRefusals,
  finalSubmitJobPayload,
} from "./repository";
import { createSignatureRequestApproval } from "./signatureRequestApproval";
import { confirmSignatureRequestSent } from "./signatureTrack";
import { getSubmittalTracks, markSecondStageUploaded, markTrackFirstStage, markTrackSubmitted, requiredTracks, assertTrackMayStage, trackFootprintHoldRefusal, trackStagingRefusal, trackStagingRefusalDetails, withPermitStageSentence } from "./submittalTracks";
import { confirmSecondStage, removeSecondStage, saveSecondStageScreenshot, secondStageScreenshotFile } from "./secondStage";
import { getUtilityFilingLookup, nemFiledWithPermit, verifyUtilityFilingLookup } from "./utilityFilingLookup";
import { runQcForProject } from "./qc";
import { personJobScope, setPersonJobScope } from "./jobScope";
import { clearUtilityStorageModes, recordUtilityStorageModes } from "./utilityStorageModes";
import { recordUtilityStageMeaning, withdrawUtilityStageMeaning } from "./utilityStageMeanings";
import { projectsDroppedFor, setNemTrackKept } from "./nemTrackDrop";
import { clearUtilityApplicationRequirements, recordUtilityApplicationRequirements, utilityRequirementsView } from "./utilityRequirements";
import { stagedReviewScreenshotFile } from "./stagedReviews";
import { submissionConfirmationFile } from "./submissionConfirmation";
import { reviewScreenshotFile } from "./reviewScreenshot";
import { buildApprovalSheet } from "./approvalSheet";
import { getPermitProcessLookup, projectForTrack, verifyPermitProcessLookup } from "./permitProcess";
import { officialAuthorityHosts } from "./officialAuthorityHosts";
import { withHonouredFactTiers } from "./lookupFactTiers";
import { ahjProcessKnowledgeStatus, AHJ_PROCESS_REFERENCE_ENV } from "./processProfiles";
import { enqueueStageSteps } from "./autoStageSteps";
import type { ClientResolution, EditionProposalDecisionResult, ParserExtractionResponse, SubmittalTrackType } from "../../shared/src/types";
import { FINAL_SUBMIT_GATE_SENTENCE, redactSecretValues } from "../../shared/src/portalSafety";
import { dropSecretFields, redactFieldValues } from "./projectSecrets";
import { resolveListenHost } from "./listenHost";
import { disableConsoleQuickEdit } from "./consoleQuickEdit";
import { projectClassHoldReason } from "./projectClassHold";
import { rejectionReasons, sideForTrack } from "./rejectionReasons";
import { markSubmittedCloseRule, recipeFinishCloseRule } from "./reviewBrowserClose";
import type { StagingWindowClose } from "../../portal-bot/src/index";

// First thing, before the first log line: a click in this window must never freeze the
// server (#360). Runs only when stdout is a real Windows console; see consoleQuickEdit.ts.
{
  const quickEdit = disableConsoleQuickEdit();
  if (!quickEdit.skipped) {
    if (quickEdit.ok) logger.info("console", "QuickEdit off for this window: a click or selection here no longer blocks the server", { mode: `${quickEdit.before?.toString(16)}->${quickEdit.after?.toString(16)}` });
    else logger.warn("console", `Could not turn QuickEdit off for this window (${quickEdit.error}); a click inside it can still freeze the server until Esc is pressed`);
  }
}

const app = express();

// Startup credential-key gate. Portal logins + email creds are encrypted at rest
// with SESSION_ENCRYPTION_KEY; booting with it unset or left at the shipped
// placeholder means either a crash the first time a credential is touched, or
// (worse) data encrypted under a guessable key. Fail fast on those two footguns
// only — any real value (including CI's fake key) passes; a short key just warns.
(function assertEncryptionKey(): void {
  const key = process.env.SESSION_ENCRYPTION_KEY;
  if (!key || key === "replace-with-a-long-random-secret") {
    logger.error(
      "security",
      "SESSION_ENCRYPTION_KEY is unset or still the default placeholder — refusing to start. Set it to a long random secret (e.g. `openssl rand -base64 48`) before running. Credentials are encrypted at rest with this key.",
    );
    process.exit(1);
  }
  if (key.length < 24) {
    logger.warn(
      "security",
      "SESSION_ENCRYPTION_KEY is short (<24 chars) — use a long random secret so the scrypt-derived credential key is not brute-forceable from a leaked DB.",
    );
  }
})();

// Startup AHJ-knowledge gate. backend/data/reference-ahj-processes.json holds the 381
// seeded jurisdiction process profiles, and it is the ONLY place the system knows that
// (say) Coos Bay files separate building + electrical permits and wants a prescriptive
// checklist. Booting without it does not fail loudly — it makes every jurisdiction look
// like one we have no requirements for, so nothing is demanded, missingBlocking comes
// back empty and the packet card prints "Every required document is attached". Measured
// against the live database with the file unreachable, that is exactly what happened to
// the two Coos Bay permits that stalled on "Intake Requirements Needed".
//
// A server that cannot answer "what does this AHJ require?" must not answer it wrongly
// for weeks. Fail fast, the way the credential-key gate above does, and name the cause:
// the repo's own .dockerignore excludes `backend/data`, so the Docker/Fly images never
// carry this file and mount an empty volume over the directory — a container that has
// silently been in this state since it was first built will now refuse to start and say
// why. Loads and COUNTS the profiles rather than stat-ing the path, so a truncated or
// malformed file fails the gate too.
(function assertAhjProcessKnowledge(): void {
  const knowledge = ahjProcessKnowledgeStatus();
  if (knowledge.status !== "resolved") {
    logger.error(
      "ahj-knowledge",
      `The AHJ process reference could not be read — refusing to start. Without it no jurisdiction's required documents can be resolved and every document verdict silently reads as "nothing is missing". Restore backend/data/reference-ahj-processes.json, or set ${AHJ_PROCESS_REFERENCE_ENV} to its absolute path (Docker/Fly: .dockerignore excludes backend/data, so ship the file into the image or mount it and point this env var at it). Cause: ${knowledge.error || "unknown"}`,
      { triedPaths: knowledge.triedPaths },
    );
    process.exit(1);
  }
  logger.info("ahj-knowledge", `AHJ process reference loaded: ${knowledge.profileCount} jurisdiction profiles.`, { path: knowledge.path });
})();

const db = await openDatabase();
// Portal pauses (a host that rate-limited or banned us) are read back BEFORE any scheduler or job can
// read a portal: a restart inside a Cloudflare ban must not knock again (hostThrottle.ts).
attachHostThrottleStore(db);
listHostPauses().forEach((p) => logger.warn("host-throttle", `still paused after restart: ${hostPauseLine(p)}`, { host: p.host }));
// FRONTEND_DIR pins the dashboard WITH the backend (production 2026-09-27). The pinned server ran
// 4bbd911's backend from .probe/prod-pinned but served frontend/ from the working directory — the
// dev tree — so every frontend commit went live against the old backend: parser.html posted
// scanned plan sets to /api/parser/plan-scan-extract, a route 4bbd911 does not have (404), and
// the operator's plan sets were not read. start-prod-pinned.cmd sets FRONTEND_DIR to the pinned
// checkout's frontend/; unset (dev, tests) it is the working directory's, as before.
const frontendDir = process.env.FRONTEND_DIR ? path.resolve(process.env.FRONTEND_DIR) : path.resolve(process.cwd(), "frontend");
const port = Number(process.env.PORT || 4173);
// What code is running — from the EXECUTING code's own git commit (pinned production runs
// .probe/prod-pinned with cwd = the live folder), computed once. See buildInfo.ts.
const BUILD = buildInfo();
logger.info("build", `Running ${BUILD.label}`, {
  version: BUILD.version, sha: BUILD.sha, commitDate: BUILD.commitDate, dirty: BUILD.dirty,
  pinned: BUILD.pinned, source: BUILD.source, codeRoot: BUILD.codeRoot,
});
// Ownership notice (#545): proprietary Keelix code; the provenance id is fixed, see shared/src/provenance.ts.
logger.info("build", COPYRIGHT_NOTICE, { provenance: PROVENANCE_ID });
const dbPath = stateDbPath();
applyStateDirEnvDefaults(); // replay output under AUTOPILOT_STATE_DIR too (statePaths.ts)

const asyncHandler =
  (handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => {
    handler(req, res, next).catch(next);
  };

// Turn raw Anthropic SDK errors into clean, actionable messages for the UI. Each one is marked
// OPERATOR-FACING (details.operatorFacing) so the 5xx error handler at the bottom of this file
// shows it instead of its generic "Internal error" (close-2 item 8: "credit balance is too low →
// add credits" used to be written here and then replaced before it reached the dashboard). The
// fallback carries the SDK's first line only, with any key-shaped token scrubbed; a stack never.
const OPERATOR_FACING = { operatorFacing: true } as const;
function normalizeLlmError(err: unknown): HttpError {
  const status = (err as { status?: number })?.status;
  const raw = (err as { message?: string })?.message || String(err);
  if (status === 401 || /authentication_error|invalid x-api-key/i.test(raw)) {
    return new HttpError(502, "Claude rejected the API key (401). Set a valid, active ANTHROPIC_API_KEY in your .env (it must start with 'sk-ant-'). A placeholder or expired key will be rejected — AI-assist stays off and the parser uses regex/OCR only.", OPERATOR_FACING);
  }
  if (status === 429 || /rate_limit/i.test(raw)) {
    return new HttpError(502, "Claude is rate-limited (429). Wait a moment and try again.", OPERATOR_FACING);
  }
  if (/credit|billing|insufficient|quota/i.test(raw)) {
    return new HttpError(502, "Claude rejected the request: your Anthropic account has no credit/billing (\"credit balance is too low\"). The API key is valid, but you must add credits at console.anthropic.com → Settings → Billing before AI-assist can run. Until then the parser uses regex/OCR only.", OPERATOR_FACING);
  }
  const firstLine = raw.split(/\r?\n/)[0].replace(/sk-ant-[A-Za-z0-9_-]+/g, "sk-ant-…").slice(0, 200);
  return new HttpError(502, `AI-assist failed: ${firstLine}`, OPERATOR_FACING);
}

// CORS: when ALLOWED_ORIGINS is set (comma-separated), restrict to those origins
// for internet-facing deploys. Unset = reflect any origin (same-origin SPA default).
const allowedOrigins = String(process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
app.use(
  cors(
    allowedOrigins.length
      ? { origin: allowedOrigins, credentials: true }
      : undefined,
  ),
);
// Behind the documented same-host reverse proxy (Caddy), req.ip must reflect the
// CLIENT (login brute-force lockout keys on it), not 127.0.0.1 — otherwise one
// attacker locks every user out and the lock never actually keys on the attacker.
app.set("trust proxy", process.env.TRUST_PROXY ?? "loopback");
app.use(requestLogger);
// Global JSON cap kept modest — an 80MB parser mounted before the auth gate let an
// unauthenticated request burn memory/CPU on this box. The one legitimately large
// JSON body (the pasted-mbox import) gets its own per-route parser below.
// STRIPE'S SIGNED EVENTS for prepaid credits (stripeCredits.ts). Registered BEFORE the JSON parser: the
// signature is over the exact bytes Stripe sent. No session (Stripe has none): the signature IS the
// authorization, checked against STRIPE_WEBHOOK_SECRET; unset = 404, nothing read. Rate-limited.
app.post(
  "/api/public/billing/stripe/webhook",
  publicRateLimit({ windowMs: 60_000, max: 300, maxMisses: 60 }),
  express.raw({ type: "application/json", limit: "1mb" }),
  asyncHandler(async (req, res) => {
    const { receiveStripeWebhook } = await import("./stripeCredits");
    const outcome = receiveStripeWebhook(db, req.body, req.headers["stripe-signature"]);
    res.json({ received: true, outcome });
  }),
);
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: false, limit: "1mb" }));

// Lightweight security headers (no extra deps). Safe for a same-origin app.
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "same-origin");
  next();
});

// Auth gate (no-op unless AUTH_ENABLED=true). Must run before static so
// unauthenticated requests for the dashboard are redirected to /login.
seedAdminUser(db);

// Teach the event bus how to attribute an event to a tenant. Injected here so
// events.ts (imported by nearly everything) stays free of a database dependency.
setSseOrgResolver((projectId) => {
  const row = db.get<{ org_id?: string }>("SELECT org_id FROM projects WHERE id = ?", [projectId]);
  return row ? String(row.org_id || DEFAULT_ORG_ID) : null;
});
app.post("/api/auth/login", (req, res) => login(db, req, res));
app.post("/api/auth/logout", (req, res) => logout(req, res));
app.get("/api/auth/me", (req, res) => me(db, req, res));
app.get("/login", (_req, res) => res.sendFile(path.join(frontendDir, "login.html")));
// Public client intake page (tokenized, no login) — served before the auth gate.
app.get("/intake", (_req, res) => res.sendFile(path.join(frontendDir, "intake.html")));
// The one-time secure credential link (onboarding guide S4) - the page the customer opens.
app.get("/credentials", (_req, res) => res.sendFile(path.join(frontendDir, "credentials.html")));
// Public read-only client status page (tokenized link, no login).
app.get("/status", (_req, res) => res.sendFile(path.join(frontendDir, "status.html")));
// The per-CLIENT tracker: one stable link listing every job we are filing for that company.
app.get("/portal", (_req, res) => res.sendFile(path.join(frontendDir, "portal.html")));
// The client's own Company setup page (clientOnboarding.ts): tokenized, no login, draft-saving.
app.get("/onboarding", (_req, res) => res.sendFile(path.join(frontendDir, "onboarding.html")));
app.use(requireAuth(db));
// Licensing: an org reaches only the routes of the products it holds. Deny-by-default,
// driven by the product registry in entitlements.ts.
app.use(entitlementGate(db));
// AHJ-facing review gate — AFTER the auth gate so anonymous visitors are sent to
// /login (the page's data calls are auth-gated regardless).
app.get("/review", (_req, res) => res.sendFile(path.join(frontendDir, "review.html")));

// ---------------------------------------------------------------------------
// TENANT SCOPE GUARDS. One registration per addressable root resource, covering
// every current AND future subroute beneath it — /api/projects/:id alone has 57.
// Threading an org id through the ~70 getProjectDetail call sites would have made
// every one of them a place to forget; this is a single place that cannot be
// forgotten, because a new route inherits it by virtue of its path.
//
// Out-of-scope resolves to 404, not 403 — the convention review_submissions
// already uses, so an id you don't own is indistinguishable from one that doesn't
// exist and can't be used to probe for existence.
//
// Scope is enforced HERE, at the edge, rather than in the data layer, precisely so
// background work (scheduler, job queue, permit monitor) can keep running as system
// with no request and no principal to fake.
// ---------------------------------------------------------------------------
function scopeGuard(table: string, label: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const scope = requestScope(db, req);
    if (scope.crossOrg) {
      auditCrossOrgAccess(db, scope, "read", { table, id: req.params.id, path: req.originalUrl });
      return next();
    }
    const row = db.get<{ org_id?: string }>(`SELECT org_id FROM ${table} WHERE id = ?`, [String(req.params.id)]);
    // A missing row falls through so the handler produces its own, more specific 404.
    if (!row) return next();
    try {
      assertInScope(scope, row.org_id, label);
    } catch (err) {
      next(err);
      return;
    }
    next();
  };
}

/**
 * Same guard for a CHILD row, which carries no org of its own and reaches one through
 * its project. Child tables deliberately have no org_id — denormalising it onto fifteen
 * of them would create fifteen ways to drift — so the join IS the scope check.
 */
function childScopeGuard(table: string, label: string, param = "id") {
  return (req: Request, res: Response, next: NextFunction) => {
    const scope = requestScope(db, req);
    const rowId = String(req.params[param] ?? "");
    if (scope.crossOrg) {
      auditCrossOrgAccess(db, scope, "read", { table, id: rowId, path: req.originalUrl });
      return next();
    }
    const row = db.get<{ org_id?: string }>(
      `SELECT p.org_id FROM ${table} c JOIN projects p ON p.id = c.project_id WHERE c.id = ?`,
      [rowId],
    );
    // Missing row (or one with no project) falls through to the handler's own 404.
    if (!row) return next();
    try {
      assertInScope(scope, row.org_id, label);
    } catch (err) {
      next(err);
      return;
    }
    next();
  };
}

/**
 * Check a row id that arrives in a request BODY rather than the path, where no mounted
 * guard can reach it. No-op when the id is absent.
 */
function assertRefInScope(scope: RequestScope, table: string, rawId: unknown, label: string): void {
  const rowId = typeof rawId === "string" ? rawId.trim() : "";
  if (!rowId || scope.crossOrg) return;
  const row = db.get<{ org_id?: string }>(`SELECT org_id FROM ${table} WHERE id = ?`, [rowId]);
  if (!row) throw new HttpError(404, `${label} not found.`);
  assertInScope(scope, row.org_id, label);
}

app.use("/api/projects/:id", scopeGuard("projects", "Project"));
app.use("/api/clients/:id", scopeGuard("clients", "Client"));
app.use("/api/customers/:id", scopeGuard("customers", "Customer"));
app.use("/api/corrections/:id", childScopeGuard("corrections", "Correction"));
app.use("/api/portal-runs/:id", childScopeGuard("portal_runs", "Portal run"));

// LLM-6: model calls made while serving a project-scoped request are attributed to that
// project (and its org) in llm_calls. AFTER the scope guard, so an out-of-scope request has
// already been refused; a missing project attributes nothing.
app.use("/api/projects/:id", (req: Request, _res: Response, next: NextFunction) => {
  const row = db.get<{ org_id?: string }>("SELECT org_id FROM projects WHERE id = ?", [String(req.params.id)]);
  if (!row) return next();
  runWithLlmContext({ projectId: String(req.params.id), orgId: row.org_id ?? null, jobId: null }, next);
});

app.use(express.static(frontendDir));

// Liveness AND readiness in one unauthenticated endpoint, because a monitor that only
// learns "the process is up" tells you nothing: the failure that matters on an unattended
// server is work silently piling up while the port still answers. Reports the few numbers
// worth paging on — the database answers, jobs are moving, and nothing is stuck.
// No secrets or PII: counts and ages only.
app.get("/health", (_req, res) => {
  const out: Record<string, unknown> = { ok: true, service: "Solar Submission Autopilot", version: versionString(BUILD), build: publicBuildInfo(BUILD) };
  try {
    db.get<{ one: number }>("SELECT 1 AS one"); // a DB that has gone away is the loudest failure
    out.db = "ok";
    const pending = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM job_queue WHERE status = 'pending'")?.n ?? 0;
    const running = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM job_queue WHERE status = 'running'")?.n ?? 0;
    const failed24h = db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM job_queue WHERE status = 'failed' AND COALESCE(finished_at, created_at) >= ?",
      [new Date(Date.now() - 24 * 3600_000).toISOString()],
    )?.n ?? 0;
    const oldest = db.get<{ created_at: string }>(
      "SELECT created_at FROM job_queue WHERE status = 'pending' ORDER BY created_at ASC LIMIT 1",
    )?.created_at;
    const oldestPendingAgeSec = oldest ? Math.max(0, Math.round((Date.now() - Date.parse(oldest)) / 1000)) : 0;
    out.jobs = { pending, running, failed24h, oldestPendingAgeSec, inFlightThisProcess: inFlightJobCount() };
    out.uptimeSec = Math.round(process.uptime());
    // A queue that is long AND not draining is the shape worth alerting on — a big backlog
    // is fine while work is flowing. Reported as a WARNING, not as unhealthy: /health is
    // also the startup and load-balancer probe, and a stuck queue is a reason to page
    // someone, not to pull a working server out of rotation (or to fail a boot, which is
    // exactly what conflating the two did to the test suite).
    if (pending > 0 && running === 0 && oldestPendingAgeSec > 900) {
      out.warning = "Jobs are pending but nothing is running — the worker may be stuck.";
    }
  } catch (err) {
    out.ok = false;
    out.db = "error";
    out.error = err instanceof Error ? err.message.slice(0, 200) : String(err);
  }
  res.status(out.ok ? 200 : 503).json(out);
});

// Full runtime diagnostics — paste this output to troubleshoot. No secrets/PII.
app.get("/api/diagnostics", (req, res) => {
  requireAdmin(req);
  res.json(collectDiagnostics(db, { build: BUILD, port, dbPath }));
});

// GO-LIVE CHECK (owner, 2026-11-10): every switch and setting this server reads, set / not set, and
// what each means, with the database version, the destinations waiting on a person and the job
// worker. A READ: env, SELECTs and file stats only; it never shows a value (goLiveCheck.ts). Staff
// only (requireAdmin), and the database counts are the caller's org (reqOrgFilter, routeScope.test).
app.get("/api/go-live", asyncHandler(async (req, res) => {
  requireAdmin(req);
  const { goLiveReport } = await import("./goLiveCheck");
  const { filingDestinationQueue } = await import("./filingDestinationProposals");
  res.json(await goLiveReport(process.env, db, reqOrgFilter(db, req), {
    source: "server",
    workerRunning: jobWorkerRunning(),
    destinationCounts: (orgId) => filingDestinationQueue(db, orgId, (project) => getSubmittalTracks(db, project)).counts,
  }));
}));

app.post("/api/projects", (req, res) => {
  const payload = req.body?.parserPayload ?? req.body?.payload ?? req.body;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new HttpError(400, "Project payload must be an object.");
  }
  // A PROJECT MAY NOT BE BORN WITHOUT A CLIENT.
  //
  // Every downstream decision keys off the client: which CCB/licence goes on the
  // permit application, which portal credentials log in, which business address the
  // AHJ sees. Created client-less, none of that is answerable — and the operator does
  // not find out at intake, they find out four stages later as the `needs_client`
  // staging blocker (autopilot.ts) after QC, the reviewer gate and doc-building have
  // all run against a project that could never have been filed.
  //
  // ENFORCED AT THE ROUTE EDGE ONLY, deliberately. createProject() itself stays
  // permissive so the smoke run, the fixtures and any import that legitimately builds
  // a project before its client is known keep working, and so the existing
  // `needs_client` path still catches stored rows that predate this gate. Nothing
  // retro-fixes an existing client-less row.
  const scope = requestScope(db, req);
  const clientId = String(payload.clientId ?? "").trim();
  if (!clientId) {
    throw new HttpError(400, "Pick the client this project is filed for before saving. Every filing carries that client's CCB/contractor licence and portal login, so a project cannot be created without one — choose one in the Client / Contractor picker, or create the client first under Clients.", { needsClient: true });
  }
  const { clause, params } = orgClause(orgFilter(scope), "org_id");
  const client = db.get<{ id: string }>(`SELECT id FROM clients WHERE id = ?${clause}`, [clientId, ...params]);
  if (!client) {
    throw new HttpError(400, `No client "${clientId}" exists here. Pick the client this project is filed for from the Client / Contractor list, or create it first under Clients.`, { needsClient: true });
  }
  // The intake form's "Job class" (#688) rides in the payload; createProject takes it as the
  // class column, never a parser key.
  const created = createProject(db, payload, scope.orgId);
  // A job a signed-in staff member saves from the Parser is theirs, as a dropped folder is (#432);
  // `assignTo: "nobody"` on the body leaves it unassigned. No person (API key, sign-in off): nobody.
  try {
    const signedIn = AUTH_ENABLED ? currentUser(db, req) : null;
    const assignee = resolveDropAssignee(db, scope.orgId, signedIn, req.body?.assignTo);
    if (assignDroppedJob(db, created.project.id, assignee, scope.orgId, staffActorName(req, undefined, "front-end parser"))) {
      created.project.assignedUserId = assignee;
    }
  } catch { /* an unknown assignee never loses the save */ }
  // THE LOCAL PIPELINE RUNS ITSELF from here (operator ruling 2026-09-21): a freshly parsed
  // project queues QC -> doc package -> reviewer gate automatically, stopping cold at
  // ready_to_stage. Staging is still a person's action. After the response, never blocking it.
  try { enqueueStageSteps(db, created.project.id); } catch { /* the chain is a convenience, not the save */ }
  res.status(201).json(created);
});

app.put("/api/projects/:id", (req, res) => {
  const rawPayload = req.body?.parserPayload ?? req.body?.payload ?? req.body;
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    throw new HttpError(400, "Project payload must be an object.");
  }
  // THE VERSION THE EDITOR LOADED (#440). Top-level on the body, never a project field: when the
  // body IS the payload it is lifted out so it never lands in the parser snapshot. The dashboard
  // always sends it; the parser and API keys don't, and their saves stay unconditional.
  const { expectedVersion: rawExpected, ...payload } = rawPayload as Record<string, unknown>;
  const expectedSource = rawPayload === req.body ? rawExpected : req.body?.expectedVersion;
  let expectedVersion: number | undefined;
  if (expectedSource !== undefined && expectedSource !== null) {
    expectedVersion = Number(expectedSource);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
      throw new HttpError(400, "expectedVersion must be the project's editVersion (a whole number).", { field: "expectedVersion" });
    }
  }
  // Signed in, the save is the person's (an API key or the parser has no person: "front-end parser").
  const editor = AUTH_ENABLED ? staffActorName(req, undefined, "") : "";
  // Auth off, the dashboard's save (it always sends the version it loaded) still reads as the
  // dashboard's, not the parser's, on each changed field's history (fieldHistory.ts).
  const changeSource = expectedVersion !== undefined ? "dashboard" : "front-end parser";
  const updated = updateProject(db, String(req.params.id), payload, { expectedVersion, changeSource, ...(editor ? { editedBy: editor } : {}) });
  // A re-save from the parser is the repair door for a qc_failed project — the operator fixed
  // the intake, so the chain gets a fresh start. Guarded inside: only statuses the chain owns
  // (parsed/qc_passed/ready_to_stage) do anything; a submitted project no-ops.
  try { enqueueStageSteps(db, String(req.params.id)); } catch { /* ditto */ }
  res.json(updated);
});

app.get("/api/projects", (req, res) => {
  const limit = req.query.limit ? Number(req.query.limit) : 200;
  const offset = req.query.offset ? Number(req.query.offset) : 0;
  const search = req.query.search ? String(req.query.search) : undefined;
  const status = req.query.status ? String(req.query.status) : undefined;
  const userId = req.query.userId ? String(req.query.userId) : undefined;
  // #434: "unassigned" or a person of this org. Anything else is refused, never answered with an
  // empty list that reads as "nobody has jobs". The lookup is the caller's own org, so a person of
  // another org reads exactly like an unknown value.
  if (userId && userId !== UNASSIGNED_FILTER && !assigneeFilterKnown(db, userId, reqOrgFilter(db, req))) {
    res.status(400).json({ error: "Unknown assignee filter: pick a person on the team or Unassigned." });
    return;
  }
  const clientId = req.query.clientId ? String(req.query.clientId) : undefined;
  const sort = (req.query.sort as string | undefined);
  const validSorts = ["updated_desc", "created_desc", "name_asc", "status_asc"] as const;
  type SortOption = typeof validSorts[number];
  const sortVal = validSorts.includes(sort as SortOption) ? (sort as SortOption) : undefined;
  res.json(getProjectList(db, { limit, offset, search, status, userId, clientId, includeArchived: req.query.includeArchived === "true", sort: sortVal, orgId: reqOrgFilter(db, req) }));
});

// --- Clients (contractor profiles + licensing) ---
app.get("/api/clients", (req, res) => {
  res.json({ clients: listClients(db, reqOrgFilter(db, req)) });
});

app.get("/api/clients/:id", (req, res) => {
  res.json(getClient(db, String(req.params.id)));
});

app.post("/api/clients", (req, res) => {
  const payload = req.body && typeof req.body === "object" ? req.body : {};
  res.status(201).json(createClient(db, payload, requestScope(db, req).orgId));
});

app.put("/api/clients/:id", (req, res) => {
  const payload = req.body && typeof req.body === "object" ? req.body : {};
  res.json(updateClient(db, String(req.params.id), payload));
});

app.delete("/api/clients/:id", (req, res) => {
  res.json(deleteClient(db, String(req.params.id)));
});

// Logo upload — accepts base64-encoded image in body { logoBase64, logoMime }.
// Capped at 400 KB encoded (≈ 300 KB raw) to keep SQLite rows reasonable.
app.put("/api/clients/:id/logo", (req, res) => {
  const MAX_B64 = 400 * 1024;
  const logoBase64 = String(req.body?.logoBase64 || "").trim();
  const logoMime = ["image/png", "image/jpeg", "image/webp"].includes(String(req.body?.logoMime))
    ? String(req.body.logoMime)
    : "image/png";
  if (!logoBase64) throw new HttpError(400, "logoBase64 is required.");
  if (logoBase64.length > MAX_B64) throw new HttpError(413, "Logo too large — max 300 KB (400 KB encoded).");
  db.run("UPDATE clients SET logo_base64 = ?, logo_mime = ?, updated_at = ? WHERE id = ?", [
    logoBase64, logoMime, new Date().toISOString(), String(req.params.id),
  ]);
  res.json({ ok: true });
});

app.delete("/api/clients/:id/logo", (req, res) => {
  db.run("UPDATE clients SET logo_base64 = NULL, logo_mime = 'image/png', updated_at = ? WHERE id = ?", [
    new Date().toISOString(), String(req.params.id),
  ]);
  res.json({ ok: true });
});

app.post("/api/projects/:id/client", (req, res) => {
  const clientId = req.body?.clientId === null ? null : String(req.body?.clientId || "").trim() || null;
  const assigned = assignProjectClient(db, String(req.params.id), clientId);
  maybeResumeAutopilot(db, String(req.params.id), "a client was assigned to the project"); // clears needsClient/CCB blockers
  res.json(assigned);
});

// --- Client billing (#700): statement, invoices and the ledger ---
// Under /api/clients/:id, so the client scope guard covers every one of them. An invoice id is read
// only through its own client (getClientInvoice), so another client's invoice is a 404.
// Nothing here pays or charges anything (rule 1): "Mark paid" records money a person saw arrive.
function billingActor(req: Request): string {
  const user = currentUser(db, req);
  return String(user?.name || user?.email || req.body?.by || "operator").trim().slice(0, 120) || "operator";
}
/** The named person behind an outward billing action (an invoice email, a QuickBooks write or connect):
 *  the signed-in user, or with sign-in off the name the dashboard sends (`decidedBy`). A placeholder
 *  such as "operator" is not a person. */
async function billingPerson(req: Request, what: string): Promise<string> {
  const { isConfirmingPerson } = await import("./feeConfirm");
  return namedPersonDecider(req, "decidedBy", `Sign in to ${what}.`,
    `Name the person who will ${what}: it is recorded against them, and "operator" is not a person.`, isConfirmingPerson);
}
app.get("/api/clients/:id/billing/statement", asyncHandler(async (req, res) => {
  const { buildClientStatement, resolvePeriod } = await import("./clientInvoices");
  const period = resolvePeriod({ month: req.query.month, periodStart: req.query.periodStart, periodEnd: req.query.periodEnd });
  const statement = buildClientStatement(db, String(req.params.id), period);
  // What we carry for this client in fees we paid, against its limit (feeFloat.ts), as a statement note.
  const { feeFloat, feeFloatSentence } = await import("./feeFloat");
  const float = feeFloat(db, String(req.params.id));
  if (float.owedUsd > 0) statement.notes.push(feeFloatSentence(float) + (float.over ? " At the limit: filings whose fee we pay wait until they pay." : ""));
  res.json({ statement });
}));
app.get("/api/clients/:id/invoices", asyncHandler(async (req, res) => {
  const { listClientInvoices } = await import("./clientInvoices");
  res.json({ invoices: listClientInvoices(db, String(req.params.id)) });
}));
app.post("/api/clients/:id/invoices", asyncHandler(async (req, res) => {
  const { createClientInvoice, resolvePeriod } = await import("./clientInvoices");
  const period = resolvePeriod({ month: req.body?.month, periodStart: req.body?.periodStart, periodEnd: req.body?.periodEnd });
  const by = billingActor(req);
  const invoice = createClientInvoice(db, String(req.params.id), period, by);
  addAuditLog(db, null, "human", by, "invoice.created", { clientId: invoice.clientId, invoiceId: invoice.id, number: invoice.number, dueTotalUsd: invoice.dueTotalUsd, lines: invoice.lines.length });
  res.status(201).json({ invoice });
}));
app.get("/api/clients/:id/invoices/:invoiceId", asyncHandler(async (req, res) => {
  const { getClientInvoice } = await import("./clientInvoices");
  res.json({ invoice: getClientInvoice(db, String(req.params.id), String(req.params.invoiceId)) });
}));
app.post("/api/clients/:id/invoices/:invoiceId/mark-sent", asyncHandler(async (req, res) => {
  const { markClientInvoiceSent } = await import("./clientInvoices");
  const invoice = markClientInvoiceSent(db, String(req.params.id), String(req.params.invoiceId));
  addAuditLog(db, null, "human", billingActor(req), "invoice.marked_sent", { clientId: invoice.clientId, invoiceId: invoice.id, number: invoice.number });
  res.json({ invoice });
}));
app.post("/api/clients/:id/invoices/:invoiceId/mark-paid", asyncHandler(async (req, res) => {
  const { markClientInvoicePaid } = await import("./clientInvoices");
  const reference = typeof req.body?.paymentReference === "string" ? req.body.paymentReference : "";
  const invoice = markClientInvoicePaid(db, String(req.params.id), String(req.params.invoiceId), reference);
  addAuditLog(db, null, "human", billingActor(req), "invoice.marked_paid", { clientId: invoice.clientId, invoiceId: invoice.id, number: invoice.number, reference: invoice.paidReference });
  await resumeAfterBillingHold(invoice.clientId, "a late invoice was marked paid");
  res.json({ invoice });
}));
app.post("/api/clients/:id/invoices/:invoiceId/void", asyncHandler(async (req, res) => {
  const { voidClientInvoice } = await import("./clientInvoices");
  const invoice = voidClientInvoice(db, String(req.params.id), String(req.params.invoiceId), String(req.body?.reason || ""));
  addAuditLog(db, null, "human", billingActor(req), "invoice.voided", { clientId: invoice.clientId, invoiceId: invoice.id, number: invoice.number, reason: invoice.voidReason });
  await resumeAfterBillingHold(invoice.clientId, "a late invoice was voided");
  res.json({ invoice });
}));

// --- Chasing late invoices (#199): the overdue list, reminders on a click, the filing hold ---
// The owner's rule (2026-11-12): remind at the due date and 7 days after, each a staff click; hold the
// client's new filings once an invoice is 30 days late; a named person may lift a hold. The list reads
// through reqOrgFilter (rule 6); the two actions sit under /api/clients/:id (the client scope guard)
// and read an invoice only through its own client.
/** When nothing holds the client any more, resume the autopilot runs that stopped on the hold. */
async function resumeAfterBillingHold(clientId: string, trigger: string): Promise<void> {
  const { clientBillingHold, clientProjectIds } = await import("./invoiceCollections");
  if (clientBillingHold(db, clientId).length) return;
  for (const projectId of clientProjectIds(db, clientId)) maybeResumeAutopilot(db, projectId, trigger);
}
app.get("/api/billing/overdue", asyncHandler(async (req, res) => {
  const { listOverdueInvoices, holdDays, reminderLateDays } = await import("./invoiceCollections");
  res.json({ overdue: listOverdueInvoices(db, reqOrgFilter(db, req)), holdDays: holdDays(), reminderLateDays: reminderLateDays() });
}));
app.post("/api/clients/:id/invoices/:invoiceId/remind", asyncHandler(async (req, res) => {
  const { sendInvoiceReminder } = await import("./invoiceCollections");
  // AN OUTWARD EMAIL IS A NAMED PERSON'S CLICK: never the "operator" fallback.
  const by = await billingPerson(req, "send a payment reminder");
  const result = await sendInvoiceReminder(db, String(req.params.id), String(req.params.invoiceId), by);
  addAuditLog(db, null, "human", by, result.delivered ? "invoice.reminder_sent" : "invoice.reminder_not_sent", { clientId: String(req.params.id), invoiceId: result.invoice.id, number: result.invoice.number, kind: result.kind, detail: result.detail });
  res.json({ delivered: result.delivered, detail: result.detail, kind: result.kind });
}));
app.post("/api/clients/:id/invoices/:invoiceId/lift-hold", asyncHandler(async (req, res) => {
  const { liftBillingHold } = await import("./invoiceCollections");
  const by = await billingPerson(req, "lift a filing hold");
  const holds = liftBillingHold(db, String(req.params.id), String(req.params.invoiceId), req.body?.reason, by);
  addAuditLog(db, null, "human", by, "invoice.hold_lifted", { clientId: String(req.params.id), invoiceId: String(req.params.invoiceId), reason: String(req.body?.reason || "").slice(0, 300), stillHeldBy: holds.map((h) => h.number) });
  await resumeAfterBillingHold(String(req.params.id), "a filing hold was lifted");
  res.json({ holds });
}));
// Emails the invoice through the one client-email switch (clientEmailsOffFor); silenced or without
// SMTP it is saved as a draft communication and the invoice is left as it was.
app.post("/api/clients/:id/invoices/:invoiceId/send", asyncHandler(async (req, res) => {
  const { sendClientInvoice } = await import("./clientInvoices");
  // AN OUTWARD EMAIL IS A NAMED PERSON'S CLICK (Helm, #700 review): never billingActor's "operator"
  // fallback. Named before anything is sent: an unnamed caller is a 400 (401 signed out) that sends nothing.
  const by = await billingPerson(req, "email an invoice");
  const result = await sendClientInvoice(db, String(req.params.id), String(req.params.invoiceId), by);
  addAuditLog(db, null, "human", by, result.delivered ? "invoice.emailed" : "invoice.email_not_sent", { clientId: result.invoice.clientId, invoiceId: result.invoice.id, number: result.invoice.number, detail: result.detail });
  res.json(result);
}));

// A line a PERSON adds to a draft invoice (#701): the client onboarding fee, or its credit back
// (negative). The amount is typed by the person; nothing in code knows a price.
app.post("/api/clients/:id/invoices/:invoiceId/lines", asyncHandler(async (req, res) => {
  const { addManualInvoiceLine } = await import("./clientInvoices");
  const by = await billingPerson(req, "add a line to an invoice");
  const invoice = addManualInvoiceLine(db, String(req.params.id), String(req.params.invoiceId), {
    kind: req.body?.kind, amountUsd: req.body?.amountUsd, description: req.body?.description, serviceDate: req.body?.serviceDate,
  }, by);
  addAuditLog(db, null, "human", by, "invoice.line_added", { clientId: invoice.clientId, invoiceId: invoice.id, number: invoice.number, dueTotalUsd: invoice.dueTotalUsd });
  res.json({ invoice });
}));
// SEND TO QUICKBOOKS (#701, safety-critical): a named person's click, never automatic or scheduled.
// Creates the QuickBooks invoice once (external_ref UNIQUE; a retry returns the one already made).
// Never emails the customer and never takes a payment. QUICKBOOKS_SYNC off = refused, zero network.
app.post("/api/clients/:id/invoices/:invoiceId/quickbooks", asyncHandler(async (req, res) => {
  const { pushInvoiceToQuickBooks } = await import("./quickbooks");
  const by = await billingPerson(req, "send an invoice to QuickBooks");
  res.json(await pushInvoiceToQuickBooks(db, String(req.params.id), String(req.params.invoiceId), by));
}));

// --- Our price per filing (#187): the org's price list, and each filing's saved price ---
// The price list is per org: every handler reads the org from requestScope(db, req).orgId, never the
// body. Setting it is admin-gated when sign-in is on, named (billingPerson) and audited. A new price
// applies to filings recorded from then on; a price saved on a filing never changes.
app.get("/api/billing/prices", asyncHandler(async (req, res) => {
  const { getServicePriceList } = await import("./servicePrices");
  res.json({ prices: getServicePriceList(db, requestScope(db, req).orgId) });
}));
app.put("/api/billing/prices", asyncHandler(async (req, res) => {
  requireAdmin(req);
  const { setServicePrices } = await import("./servicePrices");
  const by = await billingPerson(req, "set the prices");
  // { founding: {permitUsd, nemUsd, capUsd}, standard: {...} }: only the tiers sent change.
  const input = { founding: req.body?.founding, standard: req.body?.standard };
  const orgId = requestScope(db, req).orgId;
  const { list, changed } = setServicePrices(db, orgId, input, by);
  if (changed.length) addAuditLog(db, null, "human", by, "billing.prices_set", { orgId, changed });
  res.json({ prices: list });
}));
// --- Prepaid account credits (accountCredits.ts, stripeCredits.ts) ---
// The package list is per org (requestScope(db, req).orgId, never the body); setting it is admin-gated,
// named and audited. 1 credit = $1 off Keelix's own fees only.
app.get("/api/billing/credit-packages", asyncHandler(async (req, res) => {
  const { listCreditPackages, bonusExpiryDays, dailyPurchaseCapUsd } = await import("./accountCredits");
  const { stripeCheckoutEnabled } = await import("./stripeCredits");
  res.json({
    packages: listCreditPackages(db, requestScope(db, req).orgId),
    bonusExpiryDays: bonusExpiryDays(),
    dailyCapUsd: dailyPurchaseCapUsd(),
    paymentsEnabled: stripeCheckoutEnabled(),
  });
}));
app.put("/api/billing/credit-packages", asyncHandler(async (req, res) => {
  requireAdmin(req);
  const { setCreditPackages } = await import("./accountCredits");
  const by = await billingPerson(req, "set the credit packages");
  const orgId = requestScope(db, req).orgId;
  const packages = setCreditPackages(db, orgId, req.body?.packages, by);
  addAuditLog(db, null, "human", by, "billing.credit_packages_set", { orgId, packages: packages.filter((p) => p.active).map((p) => ({ key: p.key, priceUsd: p.priceUsd, bonusCredits: p.bonusCredits })) });
  res.json({ packages });
}));
// Finance view: purchases, credits used, deferred revenue, breakage, per client of this org.
app.get("/api/billing/credits/report", asyncHandler(async (req, res) => {
  requireAdmin(req);
  const { creditsReport } = await import("./accountCredits");
  res.json(creditsReport(db, requestScope(db, req).orgId));
}));
app.get("/api/clients/:id/credits", asyncHandler(async (req, res) => {
  const { creditBalance, listCreditPurchases, listCreditPackages } = await import("./accountCredits");
  const { stripeCheckoutEnabled } = await import("./stripeCredits");
  const client = getClient(db, String(req.params.id));
  res.json({
    balance: creditBalance(db, client.id),
    purchases: listCreditPurchases(db, client.id),
    packages: listCreditPackages(db, requestScope(db, req).orgId, { activeOnly: true }),
    paymentsEnabled: stripeCheckoutEnabled(),
  });
}));
// A payment received OUTSIDE Stripe (Mercury invoice, wire, check): a named admin records it with the
// bank's reference, and the package's credits are added once.
app.post("/api/clients/:id/credits/payments", asyncHandler(async (req, res) => {
  requireAdmin(req);
  const { recordManualCreditPayment } = await import("./accountCredits");
  const by = await billingPerson(req, "record a credit payment");
  const purchase = recordManualCreditPayment(db, String(req.params.id), req.body?.packageKey, req.body?.reference, by);
  addAuditLog(db, null, "human", by, "credits.payment_recorded", { clientId: purchase.clientId, purchaseId: purchase.id, packageKey: purchase.packageKey, priceUsd: purchase.priceUsd, reference: purchase.reference });
  res.json({ purchase });
}));
app.post("/api/clients/:id/credits/adjust", asyncHandler(async (req, res) => {
  requireAdmin(req);
  const { adjustCredits, creditBalance } = await import("./accountCredits");
  const by = await billingPerson(req, "adjust credits");
  adjustCredits(db, String(req.params.id), req.body?.credits, req.body?.reason, by);
  addAuditLog(db, null, "human", by, "credits.adjusted", { clientId: String(req.params.id), credits: Number(req.body?.credits), reason: String(req.body?.reason || "").slice(0, 300) });
  res.json({ balance: creditBalance(db, String(req.params.id)) });
}));
// Under /api/clients/:id, so the client scope guard covers both. A charge is read only through its
// own client's projects (another client's charge is a 404).
app.get("/api/clients/:id/filing-charges", asyncHandler(async (req, res) => {
  const { listFilingCharges } = await import("./servicePrices");
  getClient(db, String(req.params.id));
  res.json({ charges: listFilingCharges(db, String(req.params.id)) });
}));
app.post("/api/clients/:id/filing-charges/:chargeId/waive", asyncHandler(async (req, res) => {
  const { waiveFilingCharge } = await import("./servicePrices");
  const by = await billingPerson(req, "waive a filing charge");
  const charge = waiveFilingCharge(db, String(req.params.id), String(req.params.chargeId), req.body?.reason, by);
  addAuditLog(db, charge.projectId, "human", by, "billing.filing_charge_waived", { clientId: String(req.params.id), chargeId: charge.id, permitType: charge.permitType, priceUsd: charge.priceUsd, reason: charge.waiveReason });
  res.json({ charge });
}));

// --- QuickBooks Online connection (#701): ONE company per org ---
// Every handler takes the org from requestScope(db, req).orgId, never the body; the OAuth callback
// binds the org only through the single-use, expiring state a named person of that org minted.
// Connect, disconnect and the Item choice are admin-gated when sign-in is on, and named.
app.get("/api/quickbooks/status", asyncHandler(async (req, res) => {
  const { quickBooksStatus } = await import("./quickbooks");
  res.json({ quickbooks: quickBooksStatus(db, requestScope(db, req).orgId) });
}));
app.post("/api/quickbooks/connect", asyncHandler(async (req, res) => {
  requireAdmin(req);
  const { beginQuickBooksConnect } = await import("./quickbooks");
  const by = await billingPerson(req, "connect QuickBooks");
  res.json(beginQuickBooksConnect(db, requestScope(db, req).orgId, by));
}));
app.get("/api/quickbooks/oauth/callback", asyncHandler(async (req, res) => {
  const { completeQuickBooksConnect } = await import("./quickbooks");
  const { escapeHtml } = await import("./emailLayout");
  try {
    await completeQuickBooksConnect(db, { code: req.query.code, state: req.query.state, realmId: req.query.realmId });
    res.type("html").send("<h2>QuickBooks connected</h2><p>You can close this tab and return to the dashboard (Clients, Billing) to choose the Items.</p>");
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    res.status(status).type("html").send(`<h2>QuickBooks was not connected</h2><p>${escapeHtml(err instanceof Error ? err.message : "Unknown error.")}</p>`);
  }
}));
app.post("/api/quickbooks/disconnect", asyncHandler(async (req, res) => {
  requireAdmin(req);
  const { disconnectQuickBooks } = await import("./quickbooks");
  const by = await billingPerson(req, "disconnect QuickBooks");
  res.json({ quickbooks: disconnectQuickBooks(db, requestScope(db, req).orgId, by) });
}));
app.get("/api/quickbooks/items", asyncHandler(async (req, res) => {
  const { listQuickBooksItems } = await import("./quickbooks");
  res.json({ items: await listQuickBooksItems(db, requestScope(db, req).orgId) });
}));
app.put("/api/quickbooks/settings", asyncHandler(async (req, res) => {
  requireAdmin(req);
  const { saveQuickBooksItemSettings } = await import("./quickbooks");
  const by = await billingPerson(req, "choose the QuickBooks Items");
  res.json({ quickbooks: await saveQuickBooksItemSettings(db, requestScope(db, req).orgId, {
    serviceItemId: req.body?.serviceItemId, passthroughItemId: req.body?.passthroughItemId, onboardingItemId: req.body?.onboardingItemId,
  }, by) });
}));
// "Check payments now": the same read-only payment status read the daily tick runs.
app.post("/api/quickbooks/payment-status", asyncHandler(async (req, res) => {
  const { syncQuickBooksPaymentStatus } = await import("./quickbooks");
  await billingPerson(req, "check QuickBooks payments");
  res.json({ result: await syncQuickBooksPaymentStatus(db, requestScope(db, req).orgId) });
}));

// --- Per-client portal credentials (encrypted; plaintext never returned) ---
app.get("/api/clients/:id/portal-credentials", (req, res) => {
  res.json({ credentials: listPortalCredentials(db, String(req.params.id)) });
});
app.post("/api/clients/:id/portal-credentials", (req, res) => {
  const body = validate(portalCredentialCreateSchema, req.body);
  res.status(201).json(createPortalCredential(db, String(req.params.id), body));
});
app.put("/api/clients/:id/portal-credentials/:credId", (req, res) => {
  const body = validate(portalCredentialUpdateSchema, req.body);
  res.json(updatePortalCredential(db, String(req.params.id), String(req.params.credId), body));
});
app.delete("/api/clients/:id/portal-credentials/:credId", (req, res) => {
  res.json(deletePortalCredential(db, String(req.params.id), String(req.params.credId)));
});

// --- AHJ PDF forms (fetch official form, fill, attach) ---
app.get("/api/ahj-forms", (req, res) => {
  const ahj = String(req.query.ahj || "").trim();
  // A registry form belongs to ONE state: asking by AHJ name needs the state too (a blank state
  // matches nothing — "Portland" alone does not say which Portland).
  const matches = ahj ? matchingForms({ ahj, state: String(req.query.state || "") }) : ahjFormRegistry;
  res.json({
    forms: matches.map((def) => ({
      id: def.id,
      formName: def.formName,
      matchJurisdictions: def.matchJurisdictions,
      sourceUrl: def.sourceUrl,
      version: def.version,
      status: def.status,
      mappedTextFields: Object.keys(def.textFields).length,
      mappedCheckboxes: Object.keys(def.checkboxes ?? {}).length,
      notes: def.notes ?? [],
    })),
  });
});

// Vision-detect the signature lines on a built-in REGISTRY form (e.g. Portland
// electrical) and store them so the operator's signature is stamped there too.
app.post("/api/ahj-forms/:formId/detect-signatures", asyncHandler(async (req, res) => {
  const def = ahjFormRegistry.find((d) => d.id === String(req.params.formId));
  if (!def) throw new HttpError(404, "Registry form not found.");
  const bytes = await fetchFormTemplate(def);
  const { buildOverlayMapForPdf } = await import("./ahjFormAuto");
  const { saveRegistrySignatureOverride } = await import("./ahjForms");
  const { createLLMProvider } = await import("./llm");
  let overlay;
  try {
    overlay = await buildOverlayMapForPdf(createLLMProvider(), { ahj: def.formName, state: "", formName: def.formName, bytes });
  } catch (err) {
    throw normalizeLlmError(err);
  }
  const sigs = overlay?.signatureFields || [];
  saveRegistrySignatureOverride(db, def.id, sigs);
  res.json({ formId: def.id, signatureCount: sigs.length, signatures: sigs });
}));

// Inspect a fillable PDF's AcroForm field names — used to map a new form once.
app.post("/api/ahj-forms/inspect", asyncHandler(async (req, res) => {
  const url = String(req.body?.url || "").trim();
  if (!url) throw new HttpError(400, "url is required.");
  const def = { id: "inspect", formName: "inspect", state: "", matchJurisdictions: [], sourceUrl: url, version: "", status: "verified" as const, textFields: {} };
  const bytes = await fetchFormTemplate(def);
  const result = await inspectFormFields(bytes);
  res.json(result);
}));

app.post("/api/projects/:id/filled-forms", asyncHandler(async (req, res) => {
  const detail = getProjectDetail(db, String(req.params.id));
  res.json(await buildFilledFormsForProject(db, detail.project));
}));

// "VERIFY FILL WITH VISION" on a filled-form card (issue #428): read the filled PDF back page by
// page and table each value against the printed label it sits under. Opt-in (the operator's
// click), one vision call per page with a value, reports only — never corrects (rule 4). The
// prompt carries printed labels, never values; a page printing a secret field is not sent (rule 2).
app.post("/api/projects/:id/filled-forms/:formId/verify-vision", asyncHandler(async (req, res) => {
  const projectId = String(req.params.id);
  getProjectDetail(db, projectId); // 404 for a project out of scope
  const formId = String(req.params.formId);
  const file = filledFormPath(projectId, formId);
  if (!fs.existsSync(file)) throw new HttpError(404, "Filled form not found. Build it first.");
  const filled = new Uint8Array(fs.readFileSync(file));
  const { intendedFromAcroForm, intendedFromOverlay, verifyFilledForm } = await import("./formFillVision");
  let intended = await intendedFromAcroForm(filled);
  if (!intended.length) {
    // An overlay fill: what it drew is what the filled page prints and its blank does not.
    const row = db.get<{ pdf_blob?: Uint8Array | null }>("SELECT pdf_blob FROM ahj_form_templates WHERE id = ?", [formId.replace(/^tmpl-/, "")]);
    if (row?.pdf_blob) intended = await intendedFromOverlay(new Uint8Array(row.pdf_blob), filled);
  }
  if (!intended.length) throw new HttpError(422, "Nothing to verify: no filled values could be read from this form.");
  const { createLLMProvider } = await import("./llm");
  // #622: the project's own values (saved and printed in its stored texts) are painted over on every
  // page image; unreadable → nothing is sent.
  const { projectSecretValuesById } = await import("./projectSecrets");
  try { res.json(await verifyFilledForm(createLLMProvider(), filled, intended, { secrets: projectSecretValuesById(db, projectId) })); }
  catch (err) { throw normalizeLlmError(err); }
}));

app.get("/api/projects/:id/filled-forms/:formId", (req, res) => {
  const formId = String(req.params.formId);
  const file = filledFormPath(String(req.params.id), formId);
  if (!fs.existsSync(file)) throw new HttpError(404, "Filled form not found. Build it first.");
  // Name the download — without Content-Disposition the browser saves the raw form-id hash
  // with no extension, which the operator can't open ("are these downloads even real?").
  // A filled form comes from the built-in registry (formId = def.id) OR a stored
  // ahj_form_templates row (formId = template id) — resolve against BOTH; a naming
  // lookup failure must never 500 the download (the old query hit a nonexistent
  // ahj_forms table, so every AHJ-form download returned a JSON error instead of
  // the PDF — the "downloaded file won't open" bug).
  let base = "";
  const registryDef = ahjFormRegistry.find((def) => def.id === formId);
  if (registryDef) {
    base = registryDef.formName;
  } else {
    try {
      const formRow = db.get<{ ahj_name?: string; original_filename?: string }>(
        "SELECT ahj_name, original_filename FROM ahj_form_templates WHERE id = ?", [formId.replace(/^tmpl-/, "")],
      );
      base = String(formRow?.original_filename || (formRow?.ahj_name ? `${formRow.ahj_name} application` : ""));
    } catch { /* fall through to the generic name */ }
  }
  base = (base || "permit-application").replace(/\.pdf$/i, "");
  // The homeowner's name in the file name (operator 2026-09-28: "save it with the HO name in it") —
  // several jobs' "Residential Application - filled.pdf" otherwise collide in one Downloads folder.
  let homeowner = "";
  try {
    const row = db.get<{ homeowner_name?: string }>("SELECT homeowner_name FROM projects WHERE id = ?", [String(req.params.id)]);
    homeowner = String(row?.homeowner_name ?? "").normalize("NFKD").replace(/\p{M}/gu, "").replace(/['’]/g, "").replace(/[^A-Za-z0-9 .-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  } catch { /* the name is a convenience, never the download */ }
  const safeName = `${base} - filled${homeowner ? ` - ${homeowner}` : ""}.pdf`.replace(/[^A-Za-z0-9 ()._-]+/g, "_");
  res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
  res.type("application/pdf").sendFile(file);
});

// Auto-acquire the AHJ's official permit PDF (web research → download → field
// map → store), then re-fill. Falls back to "upload the blank PDF" when no form
// is found. This is the deliberate, opt-in step behind the "Find official form
// (AI)" button so the web search cost is only paid on demand.
app.post("/api/projects/:id/find-ahj-form", asyncHandler(async (req, res) => {
  const detail = getProjectDetail(db, String(req.params.id));
  const explicitType = String(req.body?.formType || "").trim();
  const { createLLMProvider } = await import("./llm");
  const llm = createLLMProvider();
  let ensure;
  let additional: Array<{ formType: string; status: string; message: string }> = [];
  let joined: { since: string } | undefined;
  try {
    if (explicitType) {
      // Operator asked for one specific form type — honor it exactly.
      ensure = await ensureAhjFormTemplate(db, llm, detail.project, explicitType);
    } else {
      // Default: acquire the AHJ's FULL needed set (application(s) + any
      // required checklist, per process profile + KB required docs).
      // A click while the chain's own search is running JOINS that search (ahjFormAuto's in-flight
      // registry) instead of paying for a second one; the audit says so.
      const { ensureAhjFormsForProject } = await import("./ahjFormAuto");
      const all = await ensureAhjFormsForProject(db, llm, detail.project);
      ensure = all.results[0] ?? { status: "not_found" as const, message: "No form was found for this jurisdiction, and none is listed as required." };
      additional = all.results.slice(1).map((r) => ({ formType: r.formType, status: r.status, message: r.message }));
      joined = all.joined;
    }
  } catch (err) {
    throw normalizeLlmError(err);
  }
  addAuditLog(db, String(req.params.id), "system", "ahj form acquisition", "ahj_form.find", {
    ...formFindAuditDetails(detail.project.ahj, ensure, additional), via: "find-button", ...(joined ? { joinedPassStartedAt: joined.since } : {}),
  });
  const filled = await buildFilledFormsForProject(db, detail.project);
  res.json({ ensure, additional, filled });
}));

// Manual KB link-freshness sweep: probe stored portal URLs (rotating batch),
// mark ok/unknown/dead, and re-research a capped number of dead ones so the
// KB heals itself when an AHJ/utility moves its portal.
app.post("/api/kb/check-links", asyncHandler(async (req, res) => {
  const { checkKnowledgeLinks } = await import("./ahjFormRefresh");
  const { createLLMProvider } = await import("./llm");
  const limit = req.body?.limit != null ? Number(req.body.limit) : undefined;
  const summary = await checkKnowledgeLinks(db, createLLMProvider(), { limit: Number.isFinite(limit) ? limit : undefined });
  addAuditLog(db, null, "human", "operator", "kb.link_check", { ...summary });
  res.json({ summary });
}));

// Draft a permit submittal email for email-submittal AHJs (e.g. City of Hillsboro).
// Deterministic — subject "<company> - BLD, ELE Permit submittal - <customer> - <address>".
app.get("/api/projects/:id/submittal-email", (req, res) => {
  const detail = getProjectDetail(db, String(req.params.id));
  let companyName = "";
  if (detail.project.clientId) {
    try {
      const client = getClient(db, detail.project.clientId);
      companyName = client.companyName || client.legalBusinessName || client.dba || "";
    } catch { /* no client */ }
  }
  // How this AHJ takes filings is ONE answer (#500): a person-verified KB row's method here, else the
  // per-job lookup's cited record (buildSubmittalEmailDraft reads permitProcess.citedFilingMethodFor).
  // An unverified row's method / "Email" pseudo-platform is an uncited research guess and is not read.
  const verified = verifiedFilingFor(db, detail.project);
  res.json(buildSubmittalEmailDraft(detail.project, {
    companyName,
    learnedMethod: verified.submissionMethod || "",
    learnedPlatform: verified.portalPlatform || "",
  }));
});

// --- Live Gmail polling (read-only) ---
app.get("/api/gmail/status", (_req, res) => {
  res.json(gmailStatus());
});

app.get("/api/gmail/auth-url", (_req, res) => {
  res.json({ url: buildAuthUrl() });
});

// One-time OAuth callback: exchanges the code and returns the refresh token to
// store in GMAIL_REFRESH_TOKEN. Shown as plain text so it's easy to copy.
app.get("/api/gmail/oauth/callback", asyncHandler(async (req, res) => {
  const code = String(req.query.code || "");
  if (!code) throw new HttpError(400, "Missing authorization code.");
  const { refreshToken } = await exchangeCodeForTokens(code);
  res.type("html").send(
    `<h2>Gmail authorized</h2>` +
      (refreshToken
        ? `<p>Add this to your environment and restart the server:</p><pre>GMAIL_REFRESH_TOKEN=${refreshToken}</pre>`
        : `<p>No refresh token returned. Revoke access in your Google account and try again with prompt=consent.</p>`),
  );
}));

app.post("/api/gmail/poll", asyncHandler(async (req, res) => {
  const query = typeof req.body?.query === "string" ? req.body.query : undefined;
  res.json(await pollGmail(db, query));
}));

// --- IMAP polling (generic IMAP/IMAPS for corporate/Exchange inboxes) ---
app.get("/api/imap/status", (_req, res) => {
  res.json(imapStatus());
});

app.post("/api/imap/poll", asyncHandler(async (_req, res) => {
  res.json(await pollImap(db));
}));

// List active IMAP sources stored in DB (credentials redacted).
app.get("/api/imap/sources", (_req, res) => {
  const rows = db.query(
    `SELECT id, label, imap_host, imap_port, imap_secure, imap_user, imap_mailbox,
            imap_max_messages, recipient_tag, client_id, active,
            last_checked_at, last_message_count, last_matched_count, last_error
     FROM email_tracking_sources WHERE source_type = 'imap' ORDER BY created_at`,
  );
  res.json(rows);
});

// Add or update an IMAP source. Password encrypted server-side; never returned.
app.post("/api/imap/sources", asyncHandler(async (req, res) => {
  const b = req.body as Record<string, unknown>;
  const id = upsertImapSource(db, {
    id: typeof b.id === "string" ? b.id : undefined,
    label: String(b.label ?? ""),
    host: String(b.host ?? ""),
    port: b.port ? Number(b.port) : undefined,
    secure: b.secure !== false,
    user: String(b.user ?? ""),
    password: typeof b.password === "string" ? b.password : undefined,
    mailbox: typeof b.mailbox === "string" ? b.mailbox : undefined,
    maxMessages: b.maxMessages ? Number(b.maxMessages) : undefined,
    recipientTag: typeof b.recipientTag === "string" ? b.recipientTag : undefined,
    clientId: typeof b.clientId === "string" ? b.clientId : undefined,
    active: b.active !== false,
  });
  res.json({ id });
}));

// Deactivate an IMAP source (soft delete — retains history).
app.delete("/api/imap/sources/:id", (req, res) => {
  const now = new Date().toISOString();
  db.run(
    "UPDATE email_tracking_sources SET active = 0, updated_at = ? WHERE id = ? AND source_type = 'imap'",
    [now, req.params.id],
  );
  res.json({ ok: true });
});

// --- Client intake links (collect valuation + homeowner contact from the installer) ---

// Operator: create (or reuse) a shareable intake link for a project.
app.post("/api/projects/:id/intake-request", asyncHandler(async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const result = await createIntakeRequest(db, String(req.params.id), {
    fields: Array.isArray(b.fields) ? (b.fields as ("jobValue" | "homeownerEmail" | "homeownerPhone")[]) : undefined,
    createdBy: typeof b.createdBy === "string" ? b.createdBy : undefined,
    expiresInDays: typeof b.expiresInDays === "number" ? b.expiresInDays : 30,
  });
  // Absolute URL so the operator can copy/paste it straight into an email. Built from PUBLIC_BASE_URL
  // like every other client link (#737), never from the request host (a staff member on localhost or
  // a LAN address would hand the client a link it cannot open); linkProblem carries the same
  // "do not send yet" warning the company setup and credentials links carry.
  const base = String(process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  res.json({ ...result, ...clientLinkForStaff(`${base}${result.path}`) });
}));

// Operator: which portal per-job questions are still unanswered for this project
// (and which the installer said "I'm not sure" about). Drives the dashboard's
// "N portal questions unanswered" blocker chip next to the readiness indicators.
app.get("/api/projects/:id/portal-questions", asyncHandler(async (req, res) => {
  res.json(await portalQuestionStatus(db, String(req.params.id)));
}));

// THE ACCOUNT / METER READINGS THE DOCUMENTS DISAGREE ON, FOR STAFF (#423, billFieldReadings.ts). The
// Human Review card on the field fetches them so a person sees both numbers, each with where it was
// read, and picks one (the pick is the ordinary /human-verify edit). Only open disagreements (the
// field still blank). Under /api/projects/:id, so the project scope guard applies (another org's
// project is a 404). Values are in the body only: never logged, never cached by the browser.
app.get("/api/projects/:id/bill-field-readings", asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ conflicts: billFieldReadingsForStaff(db, String(req.params.id)) });
}));

// The parser page is the intake surface: answers posted here get the SAME rigid validation
// as the public token path (only open questions, only the portal's own options), written
// through answerPortalQuestions so the snapshot and the v17 columns stay in step.
app.post("/api/projects/:id/portal-questions", asyncHandler(async (req, res) => {
  const out = await answerPortalQuestions(db, String(req.params.id), (req.body ?? {}).answers ?? {}, staffActorName(req, undefined, "") || undefined);
  // Answers re-run QC; like /qc and /human-verify, the chain continues from wherever QC left it.
  // A post that only closed an already-answered question wrote nothing: nothing to re-drive.
  if (out.written.length) {
    try { enqueueStageSteps(db, String(req.params.id)); } catch { /* convenience, never the answers */ }
  }
  res.json(out);
}));

// A PORTAL QUESTION THE JOB'S PLANS ANSWER (#661, planQuestionLookup.ts). GET: what the look-up found
// per question (the answer with its page, sheet and verbatim plan line, or what was found when nothing
// settled it). POST: a named staff member's one-click Yes / No for a question the plans did not settle;
// a reading never replaces it. Under /api/projects/:id, so the project scope guard applies (another
// org's project is a 404). Nothing here builds a prompt.
app.get("/api/projects/:id/plan-answers", asyncHandler(async (req, res) => {
  const { storedPlanAnswers } = await import("./planAnswers");
  res.json({ answers: storedPlanAnswers(db, String(req.params.id)) });
}));
app.post("/api/projects/:id/plan-answers", asyncHandler(async (req, res) => {
  const { isConfirmingPerson } = await import("./feeConfirm");
  const by = namedPersonDecider(req, "decidedBy", "Sign in to answer a plan question.",
    "Name the person answering: a plan question is answered by a named person.", isConfirmingPerson);
  const { answerPlanQuestion } = await import("./planQuestionLookup");
  const body = (req.body ?? {}) as { key?: unknown; answer?: unknown };
  let saved;
  try {
    saved = answerPlanQuestion(db, String(req.params.id), String(body.key ?? ""), body.answer, by);
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 400) throw new HttpError(400, (err as Error).message);
    throw err;
  }
  try { enqueueStageSteps(db, String(req.params.id)); } catch { /* convenience, never the answer */ }
  res.json({ answer: saved });
}));

// THE ONE-TIME SECURE CREDENTIAL LINK (onboarding guide §4). The operator mints a link for a
// client naming the portals we need logins for; the customer opens it once, types the
// credentials, and they land encrypted through the ordinary writer. Public routes sit under
// /api/public/ so they are exempt from the session gate BY THE SAME RULE the intake link uses -
// the TOKEN is the authorization, and it is single-use and expiring.
app.post("/api/clients/:id/credential-requests", (req, res) => {
  const body = (req.body ?? {}) as { portals?: unknown[]; ttlHours?: number };
  const made = createCredentialRequest(db, String(req.params.id), (body.portals ?? []) as never, {
    createdBy: requestScope(db, req).userId || "",
    ttlHours: Number(body.ttlHours) || undefined,
  });
  const base = String(process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  // linkProblem: the same warning the company setup link carries — staff are told before copying
  // a link a client could not open. The address itself is never chosen here.
  res.json({ ...made, ...clientLinkForStaff(`${base}/credentials?token=${made.token}`) });
});

app.get("/api/clients/:id/credential-requests", (req, res) => {
  res.json({ requests: listCredentialRequests(db, String(req.params.id)) });
});

// Public (no auth): the customer's view of what we are asking for, and the one-time write.
app.get("/api/public/credential-request/:token", (req, res) => {
  res.json(getCredentialRequestPublic(db, String(req.params.token)));
});

app.post("/api/public/credential-request/:token", (req, res) => {
  const body = (req.body ?? {}) as { portals?: unknown[] };
  res.json(submitCredentialRequest(db, String(req.params.token), (body.portals ?? []) as never));
});

// ---------------------------------------------------------------------------
// COMPANY SETUP: the client fills in its own onboarding (backend/src/clientOnboarding.ts).
// Staff mint / revoke the link and decide each answer under /api/clients/:id (scope-guarded). The
// public routes are scoped to ONE client by the token (rule 6), rate-limited, and answer 404 for a
// bad, expired or revoked token. Nothing a client sends writes the client record: each answer waits
// as a "client-supplied" proposal until a named person accepts it. Portal logins go through the
// existing one-time credential link, never through these routes (rule 2).
// ---------------------------------------------------------------------------
// Per caller, per 10 minutes: 300 requests (a person filling in the form never gets near it) and 20
// refused tokens, after which that caller waits out the window.
const onboardingLimiter = publicRateLimit({ windowMs: 10 * 60_000, max: 300, maxMisses: 20 });
const onboardingDecider = async (req: Request, what: string): Promise<string> => {
  const { isConfirmingPerson } = await import("./feeConfirm");
  return namedPersonDecider(req, "decidedBy", `Sign in to ${what}.`,
    `Name the person who will ${what}: it is recorded against them, and "operator" is not a person.`, isConfirmingPerson);
};
app.post("/api/clients/:id/onboarding-links", asyncHandler(async (req, res) => {
  const by = await onboardingDecider(req, "create a company setup link");
  res.json(mintOnboardingLink(db, String(req.params.id), { createdBy: by, ttlDays: Number((req.body ?? {}).ttlDays) || undefined }));
}));
app.post("/api/clients/:id/onboarding-links/:linkId/revoke", asyncHandler(async (req, res) => {
  const by = await onboardingDecider(req, "revoke a company setup link");
  res.json(revokeOnboardingLink(db, String(req.params.id), String(req.params.linkId), by));
}));
app.get("/api/clients/:id/onboarding", (req, res) => {
  res.json(listOnboardingProposals(db, String(req.params.id), { all: req.query.all === "1" }));
});
app.post("/api/clients/:id/onboarding/decide", asyncHandler(async (req, res) => {
  const body = (req.body ?? {}) as { accept?: unknown; reject?: unknown; edits?: unknown; acceptAll?: boolean };
  // Named BEFORE anything is written: a blank name (sign-in off) is a 400 that changes nothing.
  const by = await onboardingDecider(req, "decide a client's company setup answers");
  const clientId = String(req.params.id);
  const accept = body.acceptAll === true ? pendingOnboardingProposalIds(db, clientId) : body.accept;
  res.json(decideOnboardingProposals(db, clientId, { accept, reject: body.reject, edits: body.edits }, by));
}));
// A named person sets a client's "how we file there" answer aside (wrong, or the verified door
// stands). The client's own row only: no door, no proposal source of the authority's is touched.
app.post("/api/clients/:id/onboarding/filing-statements/:statementId/dismiss", asyncHandler(async (req, res) => {
  const by = await onboardingDecider(req, "set a client's filing answer aside");
  const { dismissFilingStatement } = await import("./clientFilingStatements");
  res.json(dismissFilingStatement(db, String(req.params.id), String(req.params.statementId), by));
}));
app.get("/api/clients/:id/onboarding/files/:fileId", (req, res) => {
  const f = getOnboardingFile(db, String(req.params.id), String(req.params.fileId));
  res.setHeader("Content-Type", f.mime);
  res.setHeader("Content-Disposition", `attachment; filename="${f.fileName.replace(/"/g, "")}"`);
  res.setHeader("Cache-Control", "no-store");
  res.send(f.bytes);
});
// Public (no auth): the page's data and its writes.
// Rate limit + no caching on every public onboarding route (a page holding a company's details is
// never cached by a browser or a proxy). Attached per route, so each stays a plain registration.
const onboardingPublic = [onboardingLimiter, (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
}];
// HOW THE CLIENT FILES IN EACH PLACE (clientFilingStatements.ts): the page asks about the authorities
// the client's service area names, resolved as the Destinations queue resolves them. Names only go to
// the page; an answer is stored as the client's word and shown to staff as a "client-supplied"
// proposal in that queue. It is never a door: a named person confirms through the queue as before.
const onboardingContext = async (): Promise<import("./clientOnboarding").OnboardingContext> => {
  const { clientFilingAuthorities } = await import("./filingDestinationProposals");
  return { filingAuthorities: (clientId, draftArea) => clientFilingAuthorities(db, clientId, draftArea) };
};
app.get("/api/public/onboarding/:token", ...onboardingPublic, asyncHandler(async (req, res) => {
  res.json(getOnboardingPublic(db, String(req.params.token), await onboardingContext()));
}));
app.post("/api/public/onboarding/:token/draft", ...onboardingPublic, asyncHandler(async (req, res) => {
  res.json(saveOnboardingDraft(db, String(req.params.token), req.body, await onboardingContext()));
}));
app.post("/api/public/onboarding/:token/submit", ...onboardingPublic, asyncHandler(async (req, res) => {
  res.json(submitOnboarding(db, String(req.params.token), req.body, await onboardingContext()));
}));
app.post("/api/public/onboarding/:token/portal-logins", ...onboardingPublic, (req, res) => {
  res.json(requestOnboardingPortalLogins(db, String(req.params.token), req.body));
});
app.post(
  "/api/public/onboarding/:token/files",
  ...onboardingPublic,
  express.raw({ type: ["application/pdf", "image/png", "image/jpeg", "application/octet-stream"], limit: ONBOARDING_FILE_MAX_BYTES + 1024 }),
  (req, res) => {
    res.json(addOnboardingFile(db, String(req.params.token), { kind: req.query.kind, fileName: req.query.name, bytes: req.body }));
  },
);
app.delete("/api/public/onboarding/:token/files/:fileId", ...onboardingPublic, (req, res) => {
  res.json(removeOnboardingFile(db, String(req.params.token), String(req.params.fileId)));
});

// Public (no auth): read an intake request by token.
app.get("/api/intake/:token", asyncHandler(async (req, res) => {
  const view = getIntakeRequestPublic(db, String(req.params.token));
  // The documents' boxes (#731) take what the portal page's boxes take, from the same lists.
  const { portalUploadMaxBytes } = await import("./clientPortalUpload");
  const { PDF_ACCEPT, PHOTO_OR_PDF_ACCEPT } = await import("./fileTypes");
  res.json({
    ...view,
    documents: view.documents.map((d) => ({ ...d, accept: d.key === "structural_letter" ? PDF_ACCEPT : PHOTO_OR_PDF_ACCEPT })),
    maxMb: Math.round(portalUploadMaxBytes() / 1024 / 1024),
  });
}));

// ---------------------------------------------------------------------------
// Jurisdiction code profiles (review gate) — onboarding + verification.
// Research is LLM web-search grounded and lands as confidence "seeded"; a human
// verifies the values against the cited official sources before the review gate
// treats them as authoritative ("verify locally" phrasing until then).
// ---------------------------------------------------------------------------
app.get("/api/code-profiles", (_req, res) => {
  // designLookups: the checklist of a lookup with no AHJ row to live on (a county in a
  // statewide-minimum state) — the KB card shows "not found (lookup <date>)" from it.
  res.json({ profiles: listCodeProfiles(db), designLookups: listRowlessDesignLookups(db) });
});

app.get("/api/code-profiles/resolve", (req, res) => {
  const state = String(req.query.state || "").trim();
  const ahj = String(req.query.ahj || "").trim();
  if (!state) throw new HttpError(400, "state is required.");
  res.json({ profile: getCodeProfile(db, { state, ahj }) });
});

app.post("/api/code-profiles/research", asyncHandler(async (req, res) => {
  const b = validate(codeProfileResearchSchema, req.body);
  const { createLLMProvider } = await import("./llm");
  const llm = createLLMProvider();
  const research = await llm.researchJurisdictionCodes({ ahj: b.ahj, state: b.state });
  // #510 S6: an edition read on the jurisdiction's own official page lands official (the same landing
  // as the code_research job); everything else seeded.
  const editionPages = research.webGrounded ? await editionPagesFor(db, research.profile, undefined) : { pages: [], log: [] };
  const saved = saveResearchedCodeProfile(db, research.profile, { editionPages: editionPages.pages });
  addAuditLog(db, null, "llm", "code-profile research", "code_profile.researched", {
    key: codeProfileKey(b), state: b.state, ahj: b.ahj, webGrounded: research.webGrounded,
  });
  // The jurisdiction's own battery (ESS) rules the research read land field by field (official only on
  // a page this process read; never over a person's value). Absent when it read none.
  const ess = await essRulesOutcome(db, { state: b.state, ahj: b.ahj }, research, undefined);
  res.json({ profile: ess.essRules?.saved ? getCodeProfile(db, saved) ?? saved : saved, ...ess, webGrounded: research.webGrounded, notes: research.notes, needsHumanVerification: true });
}));

// EDITION PROPOSALS (#172): a due verify check on a HUMAN-VERIFIED row stores a proposal, never a
// write (rule 3); these are the person's two answers, under the existing code-profiles path (rule 6:
// shared knowledge, no new top-level route). Approve re-verifies the row through
// applyEditionProposal, stamping verified_by/verified_at with the decider; Dismiss marks it so it
// leaves the pending list and a repeat finding reports "dismissed", not "pending".
// THE DECIDER IS A NAMED PERSON: the signed-in user when auth is on (a body name is ignored — it
// would let a caller put someone else's name on a verification); with auth off, the name the
// dashboard sends, and no name is a 400 — "operator" is not a person.
// The same named person verifies a seeded code profile (#209): PUT /api/code-profiles/verify, from
// /review or the dashboard's KB card, stamps verified_by the same way (body field `verifiedBy`).
// `isPerson` (optional; the KB profile verify routes pass feeConfirm.isConfirmingPerson, #563) also
// refuses a placeholder or automation label ("human", "operator", "system", "bot"…) as the name, the
// same way fee confirm and the structural letter do; signed in, an account whose display name is a
// role ("Admin") is recorded by its email, which names the person who holds it.
const namedPersonDecider = (req: Request, field: "decidedBy" | "verifiedBy", signIn: string, nameIt: string, isPerson?: (name: string) => boolean): string => {
  if (AUTH_ENABLED) {
    const user = currentUser(db, req);
    if (!user) throw new HttpError(401, signIn);
    if (isPerson) {
      const who = String((user.name && isPerson(user.name) ? user.name : user.email) || "").trim();
      if (!isPerson(who)) throw new HttpError(400, nameIt);
      return who;
    }
    return String(user.name || user.email || "").trim() || "authenticated user";
  }
  const named = String(req.body?.[field] || "").trim().slice(0, 120);
  if (!named || (isPerson && !isPerson(named))) throw new HttpError(400, nameIt);
  return named;
};
// WHO DID IT, for a staff action that is RECORDED rather than decided (mark filed, a payment, a pause,
// an assignment…), so several staff on one server can see who did what. Signed in, it is the account:
// its name, or its email when the name is blank or only a role ("Admin") — a name the browser sends
// never stands in for the signed-in person. Sign-in off (one desk), the name the request carries, else
// the route's own label, exactly as before. Unlike namedPersonDecider it never refuses: recording who
// did it must not block the action.
const ROLE_ONLY_NAME = /^(?:super\s*admin|superadmin|admin(?:istrator)?|operator|staff|user)$/i;
const staffActorName = (req: Request, sentName: unknown, fallback: string): string => {
  if (AUTH_ENABLED) {
    const user = currentUser(db, req);
    const name = String(user?.name || "").trim();
    const who = name && !ROLE_ONLY_NAME.test(name) ? name : String(user?.email || name).trim();
    if (who) return who.slice(0, 120);
  }
  const sent = typeof sentName === "string" ? sentName.trim().slice(0, 120) : "";
  return sent || fallback;
};
const editionProposalDecider = (req: Request): string => namedPersonDecider(req, "decidedBy",
  "Sign in to decide an edition proposal.",
  "Name the person deciding: an edition proposal is approved or dismissed by a named person.");

app.put("/api/code-profiles/verify", (req, res) => {
  const b = validate(codeProfileVerifySchema, req.body);
  // Named BEFORE anything is written: a blank name (auth off) is a 400 that verifies nothing.
  const verifiedBy = namedPersonDecider(req, "verifiedBy",
    "Sign in to verify a code profile.",
    "Name the person verifying: a code profile is verified by a named person.");
  const saved = saveVerifiedCodeProfile(db, {
    key: "", confidence: "verified", updatedAt: "",
    state: b.state, ahj: b.ahj, ...(b.firePathwayPolicy ? { firePathwayPolicy: b.firePathwayPolicy } : {}),
    adoptedCodes: b.adoptedCodes, amendments: b.amendments,
    designCriteria: b.designCriteria, prescriptive: b.prescriptive,
    fireSetbacks: b.fireSetbacks.map((f) => ({ ...f })), citations: b.citations,
    ...(b.essRules ? { essRules: b.essRules } : {}),
  }, verifiedBy);
  res.json({ profile: saved });
});
// JURISDICTION QC SCREENS, WRITTEN BY A PERSON (review-audit draft 14). Draft 12 moved each state's and
// city's QC baseline screens to data (reference-jurisdiction-qc-rules.json, overlaid by state_permit_rules
// rows of family "qc") but left nothing that writes those rows. GET shows the screens a state's jobs are
// checked against, each with its tier; PUT records or rewords one: a NAMED person (namedPersonDecider, the
// placeholder names refused), the source's own words verbatim (quote) and the page they were read on. It
// lands person-verified (rule 3: nothing automatic replaces it), and it may block only under the #637 bar
// (jurisdictionQcRules.jurisdictionScreenMayBlock). Under the existing /api/code-profiles path (rule 6:
// shared jurisdiction knowledge, scoped in routeScope.test.ts).
app.get("/api/code-profiles/qc-screens", asyncHandler(async (req, res) => {
  const { usStateCode } = await import("./usState");
  const { resolveJurisdictionQcRecords } = await import("./jurisdictionQcRules");
  const state = usStateCode(req.query.state);
  if (!state) throw new HttpError(400, "state is required (a two-letter US state code or name).");
  const records = resolveJurisdictionQcRecords(db, state, String(req.query.ahj ?? "")).filter((r) => r.state === state);
  res.json({ state, records });
}));
app.put("/api/code-profiles/qc-screens", asyncHandler(async (req, res) => {
  const b = validate(jurisdictionQcScreenSchema, req.body);
  const { isConfirmingPerson } = await import("./feeConfirm");
  // Named BEFORE anything is written: a blank or placeholder name (auth off) is a 400 that writes nothing.
  const verifiedBy = namedPersonDecider(req, "verifiedBy",
    "Sign in to record a jurisdiction QC screen.",
    "Name the person recording this screen: a jurisdiction screen is recorded by a named person (\"operator\" or a bot's name is not a person).",
    isConfirmingPerson);
  const { writeVerifiedQcScreen } = await import("./stateRules");
  const row = writeVerifiedQcScreen(db, { state: b.state, ruleId: b.ruleId, screen: b.screen, quote: b.quote, sourceUrl: b.sourceUrl }, verifiedBy);
  if (!row) throw new HttpError(400, "That screen cannot be recorded: check the state, the screen's kind and fields (a submittal-documents screen lists its items), the quote and the source URL.");
  res.json({ rule: row, verifiedBy });
}));
const editionProposalFingerprint = (req: Request): string => {
  const fp = String(req.body?.fingerprint || "").trim();
  if (!fp || fp.length > 400) throw new HttpError(400, "fingerprint is required.");
  return fp;
};

app.post("/api/code-profiles/proposals/approve", (req, res) => {
  const fingerprint = editionProposalFingerprint(req);
  const decidedBy = editionProposalDecider(req);
  const r = applyEditionProposal(db, fingerprint, decidedBy);
  // A stale click (applied, dismissed or superseded since the card was drawn) changes nothing.
  if (r.status !== "applied") throw new HttpError(409, r.note);
  const out: EditionProposalDecisionResult = { status: "applied", note: r.note, fingerprint, decidedBy, ...(r.profile ? { profile: r.profile } : {}) };
  res.json(out);
});

app.post("/api/code-profiles/proposals/dismiss", (req, res) => {
  const fingerprint = editionProposalFingerprint(req);
  const decidedBy = editionProposalDecider(req);
  const r = dismissEditionProposal(db, fingerprint, decidedBy, String(req.body?.reason || ""));
  if (r.status !== "dismissed") throw new HttpError(409, r.note);
  const out: EditionProposalDecisionResult = { status: "dismissed", note: r.note, fingerprint, decidedBy };
  res.json(out);
});

// ---------------------------------------------------------------------------
// Standalone review gate — the sellable POST /api/review surface. Same engine
// as the internal reviewer, packaged for AHJ tenants: a small ReviewSubject DTO
// (+ optional plan-set PDF) in, a ReviewerReport with jurisdiction-adopted code
// citations out. Until the multi-tenant phase lands, submissions are scoped to
// the default org.
// ---------------------------------------------------------------------------
const reviewOrgId = (req: Request): string => requestOrg(db, req).id;

// Per-org daily review quota (in-memory; resets at UTC midnight). LLM vision
// reviews cost real money — a runaway integration must not burn the month's
// budget in an afternoon. REVIEW_DAILY_LIMIT=0 disables.
const reviewQuota = new Map<string, { day: string; count: number }>();
function checkReviewQuota(orgId: string): void {
  const limit = Number(process.env.REVIEW_DAILY_LIMIT ?? 200);
  if (!Number.isFinite(limit) || limit <= 0) return;
  const day = new Date().toISOString().slice(0, 10);
  const rec = reviewQuota.get(orgId);
  if (!rec || rec.day !== day) {
    reviewQuota.set(orgId, { day, count: 1 });
    return;
  }
  rec.count++;
  if (rec.count > limit) throw new HttpError(429, `Daily review limit reached (${limit}). Try again tomorrow or contact support to raise it.`);
}

app.get("/api/review/work-types", (_req, res) => {
  res.json({ workTypes: REVIEW_PACKS });
});

app.post("/api/review", asyncHandler(async (req, res) => {
  const subject = validate(reviewSubjectSchema, req.body);
  const orgId = reviewOrgId(req);
  checkReviewQuota(orgId);
  const { submission, report, ai } = await runStandaloneReview(db, orgId, subject);
  res.status(201).json({ submissionId: submission.id, report, aiSummary: ai?.summary || "", aiNotes: ai?.notes || "" });
}));

// Plan-set upload variant: raw PDF body + the subject JSON in x-review-subject.
app.post(
  "/api/review/upload",
  express.raw({ type: ["application/pdf", "application/octet-stream"], limit: process.env.DOC_UPLOAD_LIMIT || "100mb" }),
  asyncHandler(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, "Plan-set PDF body required.");
    let rawSubject: unknown = {};
    try { rawSubject = JSON.parse(String(req.headers["x-review-subject"] || "{}")); } catch { throw new HttpError(400, "x-review-subject header must be JSON."); }
    const subject = validate(reviewSubjectSchema, rawSubject);
    const filename = String(req.query.filename || "planset.pdf").trim();
    const orgId = reviewOrgId(req);
    checkReviewQuota(orgId);
    const { submission, report, ai } = await runStandaloneReview(db, orgId, subject, { buffer: req.body, filename });
    res.status(201).json({ submissionId: submission.id, report, aiSummary: ai?.summary || "", aiNotes: ai?.notes || "" });
  }),
);

app.get("/api/review/submissions", (req, res) => {
  res.json({ submissions: listReviewSubmissions(db, reviewOrgId(req)).map((sub) => ({
    id: sub.id, workType: sub.workType, state: sub.state, ahj: sub.ahj, status: sub.status, createdAt: sub.createdAt,
    blockers: sub.report ? sub.report.findings.filter((f) => f.severity === "blocker").length : 0,
    findings: sub.report ? sub.report.findings.length : 0,
  })) });
});

app.get("/api/review/submissions/:id", (req, res) => {
  const sub = getReviewSubmission(db, reviewOrgId(req), String(req.params.id));
  if (!sub) throw new HttpError(404, "Review submission not found.");
  if (String(req.query.format) === "html" && sub.report) {
    const subjectRow = db.get<{ subject_json?: string }>("SELECT subject_json FROM review_submissions WHERE id = ?", [sub.id]);
    const subject = validate(reviewSubjectSchema, JSON.parse(String(subjectRow?.subject_json || "{}")));
    res.setHeader("Content-Type", "text/html");
    res.send(renderReviewerReportHtml(reviewSubjectToProject(subject, sub.id), sub.report));
    return;
  }
  res.json(sub);
});

// ---------------------------------------------------------------------------
// Org / licensing administration (full-edition admins only): create review-gate
// tenant orgs, their users, and API keys (key plaintext returned exactly once).
// ---------------------------------------------------------------------------
function requireAdmin(req: Request): void {
  if (!AUTH_ENABLED) return; // local single-operator use
  const user = currentUser(db, req);
  // Admin administration belongs to the operator's own org: an admin/superadmin whose
  // org holds the autopilot. A tenant who bought one tool can never administer orgs,
  // no matter what role their own row claims.
  if (!user || !ADMIN_ROLES.has(user.role) || !orgEntitlements(db, user.orgId).has("autopilot")) {
    throw new HttpError(403, "Admin access required.");
  }
}

app.get("/api/orgs", (req, res) => {
  requireAdmin(req);
  const orgs = db.query<Record<string, unknown>>("SELECT id, name, edition, created_at FROM orgs ORDER BY created_at");
  res.json({ orgs: orgs.map((o) => ({ ...o, products: [...orgEntitlements(db, String(o.id))].sort() })) });
});

/** The products a licence can carry, for the admin UI. */
app.get("/api/products", (req, res) => {
  requireAdmin(req);
  res.json({ products: PRODUCTS.map((p) => ({ key: p.key, label: p.label })) });
});

app.post("/api/orgs", (req, res) => {
  requireAdmin(req);
  const name = String(req.body?.name || "").trim();
  const edition = String(req.body?.edition || "review_gate") === "full" ? "full" : "review_gate";
  if (!name) throw new HttpError(400, "name is required.");
  // Products may be named explicitly; otherwise they're implied by the legacy edition
  // so existing callers (and the review-gate flow) keep working unchanged.
  const requested = Array.isArray(req.body?.products) ? req.body.products.map((p: unknown) => String(p)) : null;
  const products = requested?.length ? requested : productsForEdition(edition);
  const unknown = products.filter((p: string) => !PRODUCT_KEYS.includes(p));
  if (unknown.length) throw new HttpError(400, `Unknown product(s): ${unknown.join(", ")}. Known: ${PRODUCT_KEYS.join(", ")}.`);
  const orgId = `org-${crypto.randomUUID().slice(0, 8)}`;
  db.run("INSERT INTO orgs (id, name, edition, created_at) VALUES (?, ?, ?, ?)", [orgId, name, edition, new Date().toISOString()]);
  for (const product of products) grantProduct(db, orgId, product);
  addAuditLog(db, null, "human", currentUser(db, req)?.email || "operator", "org.created", { orgId, name, edition, products });
  res.status(201).json({ org: { id: orgId, name, edition, products } });
});

/** Grant or revoke a product on an org — how a tool gets sold to an existing tenant. */
app.put("/api/orgs/:id/products", (req, res) => {
  requireAdmin(req);
  const orgId = String(req.params.id);
  if (!db.get("SELECT id FROM orgs WHERE id = ?", [orgId])) throw new HttpError(404, "Org not found.");
  const products = Array.isArray(req.body?.products) ? req.body.products.map((p: unknown) => String(p)) : [];
  const unknown = products.filter((p: string) => !PRODUCT_KEYS.includes(p));
  if (unknown.length) throw new HttpError(400, `Unknown product(s): ${unknown.join(", ")}. Known: ${PRODUCT_KEYS.join(", ")}.`);
  for (const product of PRODUCT_KEYS) {
    if (products.includes(product)) grantProduct(db, orgId, product);
    else revokeProduct(db, orgId, product);
  }
  addAuditLog(db, null, "human", currentUser(db, req)?.email || "operator", "org.products_changed", { orgId, products });
  res.json({ orgId, products });
});

app.post("/api/orgs/:id/users", (req, res) => {
  requireAdmin(req);
  const orgId = String(req.params.id);
  if (!db.get("SELECT id FROM orgs WHERE id = ?", [orgId])) throw new HttpError(404, "Org not found.");
  const name = String(req.body?.name || "").trim() || "Reviewer";
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  if (!email || !password) throw new HttpError(400, "email and password are required.");
  if (db.get("SELECT id FROM users WHERE email = ?", [email])) throw new HttpError(409, "A user with that email already exists.");
  const userId = crypto.randomUUID();
  db.run(
    "INSERT INTO users (id, name, email, role, color, active, created_at, org_id) VALUES (?, ?, ?, 'operator', '#0ea5e9', 1, ?, ?)",
    [userId, name, email, new Date().toISOString(), orgId],
  );
  // The one hash writer (auth.ts). This route used to inline its own copy of the scrypt format.
  setUserPassword(db, userId, password);
  addAuditLog(db, null, "human", currentUser(db, req)?.email || "operator", "org.user_created", { orgId, email });
  res.status(201).json({ user: { id: userId, name, email, orgId } });
});

app.post("/api/orgs/:id/api-keys", (req, res) => {
  requireAdmin(req);
  const orgId = String(req.params.id);
  if (!db.get("SELECT id FROM orgs WHERE id = ?", [orgId])) throw new HttpError(404, "Org not found.");
  const created = createApiKey(db, orgId, String(req.body?.name || "api key"));
  addAuditLog(db, null, "human", currentUser(db, req)?.email || "operator", "org.api_key_created", { orgId, keyId: created.id });
  res.status(201).json({ id: created.id, key: created.key, note: "Store this key now — it is shown only once." });
});

// ---------------------------------------------------------------------------
// Staff logins (issue #431): the dashboard's Team panel makes, resets and switches off
// teammates' sign-ins. Admin-gated (requireAdmin) and scoped to the ADMIN'S OWN ORG inside
// staffLogins.ts: another org's user id is a 404, never a 403 (rule 6), and nobody
// administers across orgs (owner ruling 2026-10-10). With sign-in off there is nothing to
// manage, so these say so (409 auth_disabled) instead of quietly writing passwords nobody uses.
// ---------------------------------------------------------------------------
const SIGN_IN_OFF = "Sign-in is off on this server (AUTH_ENABLED is not true), so logins and passwords are not used here.";

function requireStaffAdmin(req: Request): SessionUser {
  if (!AUTH_ENABLED) throw new HttpError(409, SIGN_IN_OFF, { code: "auth_disabled" });
  requireAdmin(req);
  const actor = currentUser(db, req);
  if (!actor) throw new HttpError(401, "Not authenticated.");
  return actor;
}

app.get("/api/staff/logins", (req, res) => {
  if (!AUTH_ENABLED) { res.json({ authEnabled: false, logins: [] }); return; }
  const actor = requireStaffAdmin(req);
  res.json({ authEnabled: true, logins: listStaffLogins(db, actor) });
});

app.post("/api/staff/logins", (req, res) => {
  const actor = requireStaffAdmin(req);
  res.status(201).json({ login: createStaffLogin(db, actor, req.body || {}) });
});

app.post("/api/staff/logins/:id/password", (req, res) => {
  const actor = requireStaffAdmin(req);
  res.json({ login: resetStaffPassword(db, actor, String(req.params.id), req.body?.password) });
});

app.post("/api/staff/logins/:id/active", (req, res) => {
  const actor = requireStaffAdmin(req);
  if (typeof req.body?.active !== "boolean") throw new HttpError(400, "active must be true or false.");
  res.json({ login: setStaffLoginActive(db, actor, String(req.params.id), req.body.active) });
});

// Self-service password change. It sits under /api/auth/, which the sign-in gate lets through
// (the login route lives there), so THIS HANDLER is the gate: no session, no change.
app.post("/api/auth/password", (req, res) => {
  if (!AUTH_ENABLED) throw new HttpError(409, SIGN_IN_OFF, { code: "auth_disabled" });
  const user = currentUser(db, req);
  if (!user) throw new HttpError(401, "Not authenticated.");
  changeOwnPassword(db, user, req.body?.currentPassword, req.body?.newPassword);
  // The new password ended every session this user had (setUserPassword bumps the session
  // version, #432), this one included; hand THIS device a fresh cookie so only the others drop.
  issueSessionCookie(db, req, res, user.id);
  res.json({ ok: true });
});

// "Sign out everywhere" (#432): ends every session this user has open, on every device, this one
// included (a lost laptop, a cookie copied off a shared machine). Under /api/auth/ like the route
// above, so THIS HANDLER is the gate: no session, nothing to end.
app.post("/api/auth/logout-everywhere", (req, res) => {
  if (!AUTH_ENABLED) throw new HttpError(409, SIGN_IN_OFF, { code: "auth_disabled" });
  const user = currentUser(db, req);
  if (!user) throw new HttpError(401, "Not authenticated.");
  bumpSessionVersion(db, user.id);
  addAuditLog(db, null, "human", user.email, "user.signed_out_everywhere", { userId: user.id });
  clearSessionCookie(res);
  res.json({ ok: true });
});

// Recorder tokens (#433): a signed-in person mints, lists and revokes their OWN tokens for the
// portal recorder CLI (recorderTokens.ts). Under /api/auth/, which the sign-in gate lets through,
// so THESE HANDLERS are the gate: a session cookie or nothing. A recorder token never authenticates
// these (requireAuth attaches a token's person only on the recorder's four routes), so a token can
// never mint another token or outlive its own revocation by re-minting.
function requireRecorderTokenOwner(req: Request): SessionUser {
  if (!AUTH_ENABLED) throw new HttpError(409, `${SIGN_IN_OFF} The recorder needs no token here.`, { code: "auth_disabled" });
  const user = currentUser(db, req);
  if (!user || recorderPrincipal(req)) throw new HttpError(401, "Not authenticated.");
  return user;
}

app.get("/api/auth/recorder-tokens", (req, res) => {
  if (!AUTH_ENABLED) { res.json({ authEnabled: false, tokens: [] }); return; }
  const user = requireRecorderTokenOwner(req);
  res.json({ authEnabled: true, tokens: listRecorderTokens(db, user) });
});

app.post("/api/auth/recorder-tokens", (req, res) => {
  const user = requireRecorderTokenOwner(req);
  const minted = mintRecorderToken(db, user, { name: req.body?.name, days: req.body?.days });
  res.status(201).json({ token: minted.token, recorderToken: minted.info, note: "Copy this token now. It is shown only once." });
});

app.delete("/api/auth/recorder-tokens/:id", (req, res) => {
  const user = requireRecorderTokenOwner(req);
  res.json({ recorderToken: revokeRecorderToken(db, user, String(req.params.id)) });
});

// Shareable read-only report link (e.g. the AHJ forwards a pre-review to an applicant).
app.post("/api/review/submissions/:id/share", (req, res) => {
  const sub = getReviewSubmission(db, reviewOrgId(req), String(req.params.id));
  if (!sub) throw new HttpError(404, "Review submission not found.");
  let token = String(db.get<{ share_token?: string }>("SELECT share_token FROM review_submissions WHERE id = ?", [sub.id])?.share_token || "");
  if (!token) {
    token = crypto.randomBytes(18).toString("base64url");
    db.run("UPDATE review_submissions SET share_token = ? WHERE id = ?", [token, sub.id]);
  }
  const base = (process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 4173}`).replace(/\/+$/, "");
  res.json({ url: `${base}/api/public/review/${token}` });
});

app.get("/api/public/review/:token", (req, res) => {
  const token = String(req.params.token || "").trim();
  if (!token) throw new HttpError(404, "Unknown report link.");
  const row = db.get<Record<string, unknown>>("SELECT id, org_id, subject_json, report_json FROM review_submissions WHERE share_token = ? AND share_token != ''", [token]);
  if (!row) throw new HttpError(404, "Unknown report link.");
  const subject = validate(reviewSubjectSchema, JSON.parse(String(row.subject_json || "{}")));
  const report = JSON.parse(String(row.report_json || "null"));
  if (!report) throw new HttpError(404, "Report unavailable.");
  res.setHeader("Content-Type", "text/html");
  res.send(renderReviewerReportHtml(reviewSubjectToProject(subject, String(row.id)), report));
});

// ---------------------------------------------------------------------------
// Client status sharing — a tokenized, read-only page the client (installer)
// can check any time, and the link included in automated client update emails.
// The payload is deliberately sanitized: address + status labels + track
// history only. Never account/meter numbers, credentials, documents, or raw
// scraped portal text.
// ---------------------------------------------------------------------------
app.post("/api/projects/:id/share-status", (req, res) => {
  const projectId = String(req.params.id);
  getProjectDetail(db, projectId); // 404 if missing
  const token = ensureStatusShareToken(db, projectId);
  addAuditLog(db, projectId, "human", currentUser(db, req)?.email || "operator", "client.status_link_shared", {});
  res.json({ token, url: statusShareUrl(token) });
});

// The payload is built in clientPortal.ts, next to the per-client tracker that publishes the same
// facts — see publicProjectStatusPayload. It used to be assembled inline here, and the "Recent
// updates" card was `permitStatusChecks.slice(0, 12)`: one line per CHECK rather than per change,
// with nothing naming which of the project's filings each line was about.
app.get("/api/public/status/:token", (req, res) => {
  const payload = publicProjectStatusPayload(db, String(req.params.token || ""));
  if (!payload) throw new HttpError(404, "Unknown status link.");
  res.json(payload);
});

// Public (no auth): a solar company's own tracking page. The token is on the CLIENT row, so one
// link covers every job we file for them — see backend/src/clientPortal.ts for what it carries
// and, more importantly, what it deliberately does not (correction text, other clients, any
// internal review state).
app.get("/api/public/portal/:token", (req, res) => {
  const payload = clientPortalPayload(db, String(req.params.token || ""));
  if (!payload) throw new HttpError(404, "Unknown tracking link.");
  res.json(payload);
});

// Public (no auth): "Send a new job" on the company's tracking page (clientPortalUpload.ts). Four
// labelled boxes, one multipart POST; the files are stored and answered at once, then run through
// email intake's own per-job pipeline in a background job under the token's client and ITS org (rule 6). Rate-limited per address on top of the per-link
// daily cap; never cached.
const portalUploadLimiter = publicRateLimit({ windowMs: 10 * 60_000, max: 60, maxMisses: 20 });
const portalUploadPublic = [portalUploadLimiter, (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
}];
app.get("/api/public/portal/:token/upload", ...portalUploadPublic, asyncHandler(async (req, res) => {
  const { portalUploadInfo } = await import("./clientPortalUpload");
  res.json(portalUploadInfo(db, String(req.params.token || "")));
}));
app.post(
  "/api/public/portal/:token/jobs",
  ...portalUploadPublic,
  // BEFORE THE BODY: an unknown link, a closed door, a spent day cap or a declared size over the cap is
  // answered by the gate, so none of them makes the server buffer an upload; only then the body parser.
  (req, res, next) => {
    void import("./clientPortalUpload").then(({ portalUploadGate, portalUploadMaxBytes }) =>
      portalUploadGate(db, () => express.raw({ type: "multipart/form-data", limit: portalUploadMaxBytes() + 64 * 1024 }))(req, res, next)).catch(next);
  },
  asyncHandler(async (req, res) => {
    const { submitPortalJob, clientForPortalToken } = await import("./clientPortalUpload");
    const { isIntakeSlot } = await import("./emailIntake");
    const token = String(req.params.token || "");
    // The token first: an unknown link learns nothing about the body it sent.
    if (!clientForPortalToken(db, token)) throw new HttpError(404, "Unknown tracking link.");
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, "Send the files as a multipart form.");
    let form: FormData;
    try {
      form = await new globalThis.Response(req.body as unknown as BodyInit, { headers: { "content-type": String(req.headers["content-type"] || "") } }).formData();
    } catch {
      throw new HttpError(400, "Could not read the uploaded files. Try again.");
    } finally {
      // Parsed (or not): the raw body is not needed again, so it is not held beside the parsed copy.
      req.body = undefined;
    }
    // Each file's form field name is the box it was put in; any other field name is ignored.
    const files: Array<{ filename: string; content: Buffer; slot: import("./emailIntake").IntakeSlot }> = [];
    for (const [field, value] of form.entries()) {
      if (!isIntakeSlot(field) || typeof value === "string") continue;
      files.push({ filename: String(value.name || "").slice(0, 200), content: Buffer.from(await value.arrayBuffer()), slot: field });
    }
    // Answered once the files are stored and the read is queued: the read (and the dashboard event
    // when it places the job) runs in the background job (clientPortalUpload.runPortalUploadJob).
    const { page } = submitPortalJob(db, token, files);
    res.json(page);
  }),
);

// Public (no auth): a document the job's own intake link asked for (#731, clientPortalUpload.
// submitIntakeLinkDocuments). The token resolves to ONE request and through it ONE project; the file
// attaches to that project under its own client and org (rule 6). Each file's form field name is the
// box it was put in, and only a box the request asked for is taken. Rate-limited like the portal page.
app.post(
  "/api/intake/:token/documents",
  ...portalUploadPublic,
  (req, res, next) => {
    void import("./clientPortalUpload").then(({ portalUploadMaxBytes }) =>
      express.raw({ type: "multipart/form-data", limit: portalUploadMaxBytes() + 64 * 1024 })(req, res, next)).catch(next);
  },
  asyncHandler(async (req, res) => {
    const { submitIntakeLinkDocuments } = await import("./clientPortalUpload");
    const { intakeDocumentTarget } = await import("./intakeRequests");
    const { isIntakeSlot } = await import("./emailIntake");
    const token = String(req.params.token || "");
    // The token first: an unknown or expired link learns nothing about the body it sent.
    intakeDocumentTarget(db, token);
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, "Send the file as a multipart form.");
    let form: FormData;
    try {
      form = await new globalThis.Response(req.body as unknown as BodyInit, { headers: { "content-type": String(req.headers["content-type"] || "") } }).formData();
    } catch {
      throw new HttpError(400, "Could not read the uploaded file. Try again.");
    } finally {
      req.body = undefined;
    }
    const files: Array<{ filename: string; content: Buffer; slot: import("./emailIntake").IntakeSlot }> = [];
    for (const [field, value] of form.entries()) {
      if (typeof value === "string") continue;
      if (!isIntakeSlot(field)) throw new HttpError(400, "This link does not ask for that document.");
      files.push({ filename: String(value.name || "").slice(0, 200), content: Buffer.from(await value.arrayBuffer()), slot: field });
    }
    res.json(submitIntakeLinkDocuments(db, token, files));
  }),
);

// Public (no auth): the company's own Account credits page on its tracking link. The token resolves to
// ONE client; everything read or started is that client's. Buying opens Stripe's own page (no card or
// bank number reaches Keelix); with payments off it is a preview and nothing is charged.
const creditsPublic = [publicRateLimit({ windowMs: 10 * 60_000, max: 60, maxMisses: 20 }), (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
}];
app.get("/api/public/portal/:token/credits", ...creditsPublic, asyncHandler(async (req, res) => {
  const { clientForPortalToken } = await import("./clientPortalUpload");
  const { creditBalance, listCreditPackages, listCreditPurchases, clientActivityText } = await import("./accountCredits");
  const { stripeCheckoutEnabled } = await import("./stripeCredits");
  const { getServicePriceList } = await import("./servicePrices");
  const client = clientForPortalToken(db, String(req.params.token || ""));
  if (!client) throw new HttpError(404, "Unknown tracking link.");
  const clientId = String(client.id);
  const orgId = String((client as unknown as { org_id?: string }).org_id || "");
  const balance = creditBalance(db, clientId);
  const tier = String(db.get<Record<string, unknown>>("SELECT pricing_tier FROM clients WHERE id = ?", [clientId])?.pricing_tier || "") === "founding" ? "founding" : "standard";
  res.json({
    companyName: String(client.company_name || ""),
    packages: listCreditPackages(db, orgId, { activeOnly: true }).map((p) => ({ key: p.key, name: p.name, priceUsd: p.priceUsd, bonusCredits: p.bonusCredits, totalCredits: p.totalCredits })),
    prices: (() => { const t = getServicePriceList(db, orgId).tiers[tier]; return { permitUsd: t.permit.priceUsd, nemUsd: t.nem.priceUsd, capUsd: t.project_cap.priceUsd }; })(),
    balance: { availableCredits: balance.availableCredits, paidCredits: balance.paidCredits, bonusCredits: balance.bonusCredits, owedCredits: balance.owedCredits, owedAfter: balance.owedAfter, nextBonusExpiry: balance.nextBonusExpiry, hasLedger: balance.hasLedger },
    activity: balance.activity.slice(0, 30).map((a) => ({ at: a.at, credits: a.credits, description: clientActivityText(a.description) })),
    purchases: listCreditPurchases(db, clientId).slice(0, 20).map((p) => ({ at: p.createdAt, name: p.packageName, priceUsd: p.priceUsd, credits: p.baseCredits + p.bonusCredits, status: p.status })),
    paymentsEnabled: stripeCheckoutEnabled(),
  });
}));
app.post("/api/public/portal/:token/credits/checkout", ...creditsPublic, asyncHandler(async (req, res) => {
  const { clientForPortalToken } = await import("./clientPortalUpload");
  const { startCreditCheckout } = await import("./stripeCredits");
  const token = String(req.params.token || "");
  const client = clientForPortalToken(db, token);
  if (!client) throw new HttpError(404, "Unknown tracking link.");
  const { url, purchase } = await startCreditCheckout(db, String(client.id), req.body?.packageKey, {
    returnUrl: clientPortalUrl(token).replace("/portal?", "/portal?view=credits&"),
    requestedBy: "client (tracking link)",
  });
  addAuditLog(db, null, "system", "client portal", "credits.checkout_started", { clientId: String(client.id), purchaseId: purchase.id, packageKey: purchase.packageKey, priceUsd: purchase.priceUsd });
  res.json({ url });
}));

// Mint (or re-read) a company's stable tracking link. Operator-only; the link itself is public.
app.post("/api/clients/:id/portal-link", (req, res) => {
  const clientId = String(req.params.id);
  const token = ensureClientPortalToken(db, clientId);
  addAuditLog(db, null, "human", currentUser(db, req)?.email || "operator", "client.portal_link_shared", { clientId });
  res.json(clientLinkForStaff(clientPortalUrl(token)));
});

// Public (no auth): submit answers for an intake request.
app.post("/api/intake/:token", asyncHandler(async (req, res) => {
  const result = submitIntakeRequest(db, String(req.params.token), (req.body ?? {}) as Record<string, unknown>);
  sseBroadcast({ type: "intake_submitted", projectId: result.projectId, message: "Client submitted intake details — valuation/contact/portal answers updated." });
  res.json(result);
}));

// --- Server-Sent Events (live background notifications) ---
// Frontend subscribes here to receive typed events: correction_received,
// permit_issued, nem_approved, run_paused, run_failed, etc. No sensitive data.
app.get("/api/events", (req, res) => {
  const scope = requestScope(db, req);
  sseSubscribe(res, { orgId: scope.orgId, crossOrg: scope.crossOrg });
  ensureHeartbeat();
});

app.get("/api/ops-actions", (req, res) => {
  res.json(getOperationsActionQueue(db, reqOrgFilter(db, req)));
});

// Open portal windows (owner process review 2026-12-01): read-only, the caller's org's windows only.
app.get("/api/portal-windows", asyncHandler(async (req, res) => {
  const { portalWindowsForOrg } = await import("./portalWindows");
  res.json(portalWindowsForOrg(db, reqOrgFilter(db, req)));
}));

app.get("/api/ops-report", (req, res) => {
  res.json(getOperationsDailyReport(db, reqOrgFilter(db, req)));
});

app.get("/api/knowledge-base", (_req, res) => {
  res.json(getKnowledgeBase(db));
});

// Remove one SHARED KB row (issue #26) — the way out of a poisoned or junk entry short of a
// SQLite edit. The table is shared across every tenant on purpose (CLAUDE.md), so this is
// ADMIN-ONLY (requireAdmin: the operator's own org) and AUDITED with the key and who. A
// human-verified row (rule 3) needs ?confirmVerified=1 or it is refused with 409.
app.delete("/api/knowledge-base/:profileKey", (req, res) => {
  requireAdmin(req);
  const profileKey = String(req.params.profileKey || "");
  const confirmVerified = ["1", "true"].includes(String(req.query.confirmVerified || "").toLowerCase());
  const result = deleteKnowledgeProfile(db, profileKey, { confirmVerified });
  if (result.status === "not_found") throw new HttpError(404, "Knowledge-base entry not found.");
  if (result.status === "verified_needs_confirmation") {
    throw new HttpError(409, `${profileKey} is human-verified knowledge. Confirm deleting a verified entry to remove it.`, { code: "verified_needs_confirmation", profileKey });
  }
  const { profile, removed } = result;
  addAuditLog(db, null, "human", currentUser(db, req)?.email || "operator", "knowledge.deleted", {
    profileKey, state: profile.state, ahj: profile.ahj, utility: profile.utility,
    portalUrl: profile.portalUrl, confidence: profile.confidence, wasVerified: Boolean(profile.verifiedAt), removed,
  });
  res.json({ deleted: true, profileKey, removed });
});

// EMAIL-IN INTAKE (#489): jobs emailed to intake+<client tag>@… that are waiting on a person, and
// the latest ones placed. Each row carries the org of its client (else of the polling source), so
// the list reads through reqOrgFilter and a row outside the caller's org is a 404.
app.get("/api/email-intake", asyncHandler(async (req, res) => {
  const { listEmailIntake } = await import("./emailIntake");
  res.json(listEmailIntake(db, reqOrgFilter(db, req)));
}));
app.get("/api/email-intake/:id/files/:index", asyncHandler(async (req, res) => {
  const { emailIntakeFile } = await import("./emailIntake");
  const file = emailIntakeFile(db, String(req.params.id), Number(req.params.index), reqOrgFilter(db, req));
  // Whatever an unknown sender attached is served as a download, never rendered in the page.
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.download(file.path, file.filename);
}));
app.post("/api/email-intake/:id/dismiss", asyncHandler(async (req, res) => {
  const { dismissEmailIntake } = await import("./emailIntake");
  res.json(dismissEmailIntake(db, String(req.params.id), reqOrgFilter(db, req), currentUser(db, req)?.email || "operator"));
}));
// #541: place an unsorted message in one step. "file" re-runs the intake pipeline with the client a
// person chose (that client must be in the message's own org: another org's id is a 404, rule 6);
// "retry" re-runs a message that failed partway. Both 404 a row outside reqOrgFilter, 409 a row
// that is no longer unsorted, and audit the person's name.
app.post("/api/email-intake/:id/file", asyncHandler(async (req, res) => {
  const { fileEmailIntake } = await import("./emailIntake");
  const clientId = String((req.body || {}).clientId || "").trim();
  if (!clientId) throw new HttpError(400, "Choose the client to file this message under.");
  res.json(await fileEmailIntake(db, String(req.params.id), clientId, reqOrgFilter(db, req), currentUser(db, req)?.email || "operator"));
}));
// #736: one click on an unsorted portal upload: the client's tracker asks them for a new plan set.
app.post("/api/email-intake/:id/ask-plan-set", asyncHandler(async (req, res) => {
  const { askClientForPlanSet } = await import("./emailIntake");
  res.json(askClientForPlanSet(db, String(req.params.id), reqOrgFilter(db, req), currentUser(db, req)?.email || "operator"));
}));
app.post("/api/email-intake/:id/retry", asyncHandler(async (req, res) => {
  const { retryEmailIntake } = await import("./emailIntake");
  res.json(await retryEmailIntake(db, String(req.params.id), reqOrgFilter(db, req), currentUser(db, req)?.email || "operator"));
}));

app.get("/api/email-tracker", (req, res) => {
  res.json(getEmailTrackerStatus(db, reqOrgFilter(db, req)));
});

app.post("/api/email-tracker/sources", (req, res) => {
  res.status(201).json(configureEmailTrackingSource(db, { ...(req.body || {}), orgId: requestOrg(db, req).id }));
});

// MAIL THAT MATCHED NO JOB (#474). Rows carry their own org (stamped from the source row); every
// handler reads through reqOrgFilter and an id outside it is a 404 (unmatchedRowInScope).
app.get("/api/email-tracker/unmatched", (req, res) => {
  res.json(listUnmatchedEmails(db, reqOrgFilter(db, req), { status: String(req.query.status || ""), limit: Number(req.query.limit || 100) }));
});
app.post("/api/email-tracker/unmatched/:id/attach", asyncHandler(async (req, res) => {
  const projectId = String((req.body || {}).projectId || "").trim();
  if (!projectId) throw new HttpError(400, "Choose the job to attach this message to.");
  res.json(await attachUnmatchedEmail(db, String(req.params.id), projectId, reqOrgFilter(db, req), currentUser(db, req)?.email || "operator"));
}));
app.post("/api/email-tracker/unmatched/:id/not-a-job", (req, res) => {
  res.json(dismissUnmatchedEmail(db, String(req.params.id), reqOrgFilter(db, req), currentUser(db, req)?.email || "operator"));
});

app.post("/api/email-tracker/run", asyncHandler(async (req, res) => {
  // orgId comes from the SESSION, never the body — otherwise a caller could post
  // {orgId:"..."} and fuzzy-match their inbound email against another tenant's
  // projects, which is a write (status checks, corrections, status transitions).
  res.json(await runEmailTracker(db, { ...(req.body || {}), orgId: requestOrg(db, req).id }));
}));

app.post("/api/knowledge-base/import-mbox", express.json({ limit: process.env.MBOX_JSON_LIMIT || "200mb" }), asyncHandler(async (req, res) => {
  const mboxText = String(req.body?.mboxText || "");
  if (!mboxText.trim()) throw new HttpError(400, "mboxText is required.");
  res.status(201).json(
    await importKnowledgeFromMbox(db, {
      mboxText,
      // The historical-failure rows this writes are org-scoped: the org is the SESSION's,
      // never a body field.
      orgId: requestScope(db, req).orgId,
      sourceLabel: req.body?.sourceLabel || "Imported MBOX",
      defaultState: req.body?.defaultState,
      defaultAhj: req.body?.defaultAhj,
      defaultUtility: req.body?.defaultUtility,
    }),
  );
}));

// The file doors' mailbox options (#428): the sender prefilter is on unless `allSenders` is set;
// `senderDomains` adds domains that send notices (comma-separated or a list); `since` / `until` bound
// the messages' dates. Read from the JSON body or the upload's query string.
function mboxImportOptionsFrom(src: Record<string, unknown>): { senderPrefilter: boolean; senderDomains?: string[]; since?: string; until?: string } {
  const flag = (v: unknown): boolean => v === true || /^(?:1|true|yes)$/i.test(String(v ?? ""));
  const list = (v: unknown): string[] | undefined => {
    const items = (Array.isArray(v) ? v : String(v ?? "").split(",")).map((x) => String(x).trim()).filter(Boolean);
    return items.length ? items.slice(0, 200) : undefined;
  };
  const date = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, 40) : undefined);
  return { senderPrefilter: !flag(src.allSenders), senderDomains: list(src.senderDomains), since: date(src.since), until: date(src.until) };
}

app.post("/api/knowledge-base/import-mbox-file", asyncHandler(async (req, res) => {
  // Stream the upload straight to a temp file, then import via the same on-disk
  // streaming path that the "Import Path" button uses. We deliberately do NOT
  // buffer the body with express.raw + Buffer.toString("utf8"): a mbox larger
  // than ~512MB exceeds Node's maximum string length and throws
  // "Cannot create a string longer than 0x1fffffe8 characters" — which is why
  // a 1GB upload failed while the local-path import (which streams) worked.
  const os = await import("node:os");
  const { pipeline } = await import("node:stream/promises");
  const { Transform } = await import("node:stream");

  const maxBytes = Number(process.env.MBOX_IMPORT_MAX_BYTES || 2 * 1024 * 1024 * 1024); // 2 GB default
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "solar-mbox-upload-"));
  const tmpFile = path.join(tmpDir, "upload.mbox");

  try {
    let bytes = 0;
    const limiter = new Transform({
      transform(chunk, _enc, cb) {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          cb(new HttpError(413, `Uploaded MBOX exceeds the ${Math.round(maxBytes / (1024 ** 3))} GB limit. Paste the file's full local path and click Import Path instead.`));
          return;
        }
        cb(null, chunk);
      },
    });
    await pipeline(req, limiter, fs.createWriteStream(tmpFile));

    const stat = await fs.promises.stat(tmpFile);
    if (stat.size === 0) throw new HttpError(400, "Uploaded MBOX file was empty or unreadable.");

    res.status(201).json(
      await importKnowledgeFromMboxFile(db, {
        filePath: tmpFile,
        orgId: requestScope(db, req).orgId,
        sourceLabel: String(req.header("x-source-label") || req.query.sourceLabel || "Imported MBOX file"),
        defaultState: req.query.defaultState ? String(req.query.defaultState) : undefined,
        defaultAhj: req.query.defaultAhj ? String(req.query.defaultAhj) : undefined,
        defaultUtility: req.query.defaultUtility ? String(req.query.defaultUtility) : undefined,
        ...mboxImportOptionsFrom(req.query),
      }),
    );
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}));

app.post("/api/knowledge-base/import-mbox-path", asyncHandler(async (req, res) => {
  const filePath = String(req.body?.filePath || "").trim().replace(/^"(.*)"$/, "$1");
  if (!filePath) throw new HttpError(400, "Paste the full local MBOX file path before importing.");
  const resolved = path.resolve(filePath);
  // LFI guard: this endpoint reads an operator-supplied absolute path. Constrain it to mailbox
  // file types so it can't be used to read the app's .env, the SQLite DB, SSH keys, /etc/passwd,
  // etc. (none of which carry these extensions). Optionally confine it to MBOX_IMPORT_BASE_DIR.
  const ext = path.extname(resolved).toLowerCase();
  const ALLOWED_MBOX_EXT = new Set([".mbox", ".eml", ".txt", ".gz"]);
  if (!ALLOWED_MBOX_EXT.has(ext)) {
    throw new HttpError(400, "MBOX import only accepts .mbox, .eml, .txt, or .gz files.");
  }
  const baseDir = process.env.MBOX_IMPORT_BASE_DIR ? path.resolve(process.env.MBOX_IMPORT_BASE_DIR) : null;
  if (baseDir && resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) {
    throw new HttpError(400, `MBOX path must be inside ${baseDir}.`);
  }
  if (!fs.existsSync(resolved)) throw new HttpError(404, `MBOX file path was not found: ${resolved}`);
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) throw new HttpError(400, "MBOX path must point to a file.");
  // Streamed line-by-line from disk — no size cap; multi-GB exports are fine.
  res.status(201).json(
    await importKnowledgeFromMboxFile(db, {
      filePath: resolved,
      orgId: requestScope(db, req).orgId,
      sourceLabel: req.body?.sourceLabel || path.basename(resolved),
      defaultState: req.body?.defaultState,
      defaultAhj: req.body?.defaultAhj,
      defaultUtility: req.body?.defaultUtility,
      ...mboxImportOptionsFrom(req.body ?? {}),
    }),
  );
}));

app.get("/api/projects/:id", (req, res) => {
  res.json(getProjectDetail(db, req.params.id));
});

app.delete("/api/projects/:id", (req, res) => {
  res.json(deleteProject(db, req.params.id, staffActorName(req, undefined, "dashboard")));
});

// Model spend for ONE project: per-label calls, tokens and ESTIMATED cost from llm_calls.
// Under /api/projects/:id, so it inherits the tenant scope guard (foreign org -> 404). There is
// deliberately no cross-org rollup route.
app.get("/api/projects/:id/llm-usage", (req, res) => {
  const exists = db.get<{ id: string }>("SELECT id FROM projects WHERE id = ?", [String(req.params.id)]);
  if (!exists) throw new HttpError(404, "Project not found.");
  res.json(llmUsageForProject(db, String(req.params.id)));
});

// What intake read for each field and every change after it, naming who (fieldHistory.ts). Staff view:
// values as stored. Under /api/projects/:id, so the project scope guard applies.
app.get("/api/projects/:id/field-history", (req, res) => {
  const exists = db.get<{ id: string }>("SELECT id FROM projects WHERE id = ?", [String(req.params.id)]);
  if (!exists) throw new HttpError(404, "Project not found.");
  const fields = projectFieldHistory(db, String(req.params.id));
  // WHICH FILE EACH READING CAME FROM (#483): the history names documents by id; their file names are
  // read from the job's own documents here (a document since deleted has no name to show).
  const cited = new Set(fields.flatMap((f) => f.changes.map((c) => c.documentId)).filter(Boolean) as string[]);
  const documents = Object.fromEntries(listProjectDocuments(db, String(req.params.id)).filter((d) => cited.has(d.id)).map((d) => [d.id, d.originalFilename]));
  res.json({ fields, documents });
});
// Every recorded run of the plan review on this job, each with the plan set it was made from (#483).
// Reads only. Under /api/projects/:id, so the project scope guard applies.
app.get("/api/projects/:id/reviewer-report/history", (req, res) => {
  const exists = db.get<{ id: string }>("SELECT id FROM projects WHERE id = ?", [String(req.params.id)]);
  if (!exists) throw new HttpError(404, "Project not found.");
  res.json({ reviews: reviewerReportHistory(db, String(req.params.id)) });
});

app.get("/api/projects/:id/historical-failures", (req, res) => {
  res.json(getHistoricalFailureReport(db, req.params.id));
});

app.get("/api/projects/:id/ops-plan", (req, res) => {
  res.json(syncOperationsPlan(db, req.params.id));
});

app.get("/api/projects/:id/ops-brief", (req, res) => {
  res.json(getOperationsBrief(db, req.params.id));
});

app.get("/api/projects/:id/runbook", (req, res) => {
  res.json(getProjectRunbook(db, req.params.id));
});

app.get("/api/projects/:id/handoff-packet", (req, res) => {
  res.json(getProjectHandoffPacket(db, req.params.id));
});

// SEND THE INSTALLER HANDOFF PACKET (#491) — the operator's door: the first send when the client
// sends by hand or the automatic one did not go, and every re-send. Under /api/projects/:id, so the
// tenant scope guard covers it; the recipient is always the project's own client.
app.post("/api/projects/:id/handoff-packet/send", asyncHandler(async (req, res) => {
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId); // 404 if missing
  const result = await sendInstallerHandoff(db, project, { trigger: "manual", actor: currentUser(db, req)?.email || "operator" });
  if (result.deliveryStatus === "skipped") throw new HttpError(result.refusedStatus ?? 409, result.detail);
  res.json(result);
}));

// HANDED OFF BY HAND (2026-12-01 "finish buttons"): a named person gave the installer the handoff
// outside Keelix (client email off, a call, their own email). Clears the closeout and SENDS NOTHING.
// Under /api/projects/:id, so the org scope guard 404s another org's project (rule 6).
app.post("/api/projects/:id/handoff-packet/by-hand", asyncHandler(async (req, res) => {
  const projectId = String(req.params.id);
  getProjectDetail(db, projectId); // 404 if missing
  const by = await handActPerson(req, "record a handoff by hand");
  const { recordHandoffByHand } = await import("./installerHandoff");
  res.json({ ok: true, handoff: recordHandoffByHand(db, projectId, { by, note: req.body?.note }) });
}));

// PARK UNTIL A DATE (2026-12-01 "finish buttons"): a named person sets the job's team step aside until
// a date, with a reason; it comes back by itself on the date. A view of the step only — no gate,
// status, run or automation changes. Under /api/projects/:id (org scope guard, rule 6).
app.post("/api/projects/:id/park", asyncHandler(async (req, res) => {
  const projectId = String(req.params.id);
  getProjectDetail(db, projectId); // 404 if missing
  const by = await handActPerson(req, "park a job");
  const { parkProject } = await import("./projectPark");
  res.json({ ok: true, nextStep: parkProject(db, projectId, { until: req.body?.until, reason: req.body?.reason, by }) });
}));
app.post("/api/projects/:id/unpark", asyncHandler(async (req, res) => {
  const projectId = String(req.params.id);
  getProjectDetail(db, projectId); // 404 if missing
  const by = await handActPerson(req, "take a job off park");
  const { unparkProject } = await import("./projectPark");
  res.json({ ok: true, nextStep: unparkProject(db, projectId, { by }) });
}));

// REMINDER SENT BY HAND (2026-12-01 "finish buttons"): a named person reminded the client about an
// open ask outside Keelix. Under /api/projects/:id (the org scope guard 404s another org's project),
// and the ask must be one of THIS project's open asks or it is a 404 too (rule 6). Sends nothing.
app.post("/api/projects/:id/client-asks/:askId/reminder-by-hand", asyncHandler(async (req, res) => {
  const projectId = String(req.params.id);
  getProjectDetail(db, projectId); // 404 if missing
  const by = await handActPerson(req, "record a reminder sent by hand");
  const { recordAskReminderByHand } = await import("./clientRequestLinks");
  res.json({ ok: true, ask: recordAskReminderByHand(db, projectId, String(req.params.askId), by) });
}));

app.get("/api/projects/:id/communication-drafts", (req, res) => {
  res.json(getProjectCommunicationDrafts(db, req.params.id));
});

app.get("/api/projects/:id/live-readiness", (req, res) => {
  res.json(getLiveProjectReadinessReport(db, req.params.id));
});

app.get("/api/projects/:id/timeline", (req, res) => {
  res.json(getProjectTimelineReport(db, req.params.id));
});

app.get("/api/projects/:id/process-map", (req, res) => {
  res.json(getProjectProcessMap(db, req.params.id));
});

app.get("/api/projects/:id/installer-actions", (req, res) => {
  res.json(getInstallerActionPacket(db, req.params.id));
});

app.get("/api/projects/:id/submit-gate", (req, res) => {
  res.json(getSubmitGateReport(db, req.params.id));
});

// THE NEXT STEP — one answer to "what is needed next, and from whom" (backend/src/nextStep.ts).
// Read-only. Under /api/projects/:id, so it inherits the project scope guard (out-of-scope 404).
app.get("/api/projects/:id/next-step", (req, res) => {
  res.json({ nextStep: computeNextStep(db, String(req.params.id)) });
});

app.post("/api/projects/:id/ops-plan/sync", (req, res) => {
  res.json(syncOperationsPlan(db, req.params.id));
});

app.post("/api/projects/:id/ops-steps/:stepId", (req, res) => {
  res.json(updateOperationStep(db, req.params.id, req.params.stepId, req.body || {}));
});

app.post("/api/projects/:id/notes", (req, res) => {
  const noteBody = req.body || {};
  res.status(201).json(addProjectNote(db, req.params.id, { ...noteBody, createdBy: staffActorName(req, noteBody.createdBy, "") || undefined }));
});

// THE CLOSEOUT MILESTONES (#497): installed, final passed, PTO requested, PTO granted — recorded by
// a person on the project page, read back with the client's timeline as the client sees it. Under
// /api/projects/:id, so each inherits the project scope guard (rule 6: out-of-scope 404) and the
// entitlement gate; no new top-level path. Recording a client-facing one sends the client update
// once (clientTimeline.recordProjectMilestone); the route does not wait on the email.
app.get("/api/projects/:id/milestones", (req, res) => {
  const detail = getProjectDetail(db, String(req.params.id));
  res.json({ milestones: projectMilestones(db, detail.project.id), timeline: buildClientTimeline(db, detail.project) });
});

app.post("/api/projects/:id/milestones", (req, res) => {
  const { milestones } = recordProjectMilestone(db, String(req.params.id), {
    milestone: String(req.body?.milestone ?? ""),
    at: req.body?.at,
    recordedBy: currentUser(db, req)?.email || "operator",
  });
  res.status(201).json({ milestones });
});

app.delete("/api/projects/:id/milestones/:milestone", (req, res) => {
  res.json({ milestones: clearProjectMilestone(db, String(req.params.id), String(req.params.milestone), currentUser(db, req)?.email || "operator") });
});

app.post("/api/projects/:id/workflow", (req, res) => {
  const out = runProjectWorkflow(db, req.params.id);
  // runProjectWorkflow re-runs QC; continue the chain the same way the other QC doors do.
  try { enqueueStageSteps(db, String(req.params.id)); } catch { /* convenience, never the workflow */ }
  res.json(out);
});

// OPERATOR STATUS OVERRIDE — the audited way to move a project the pipeline got wrong, and
// the only writer for `blocked` / the only way back out of it.
//
// Scope: under /api/projects/:id, so it sits behind requireAuth + entitlementGate and inherits
// the mounted tenancy guard (CLAUDE.md rule 6) — another tenant's project id resolves 404 here
// before the handler runs, exactly like every other subroute. No new top-level path, so
// routeScope.test.ts accounts for it automatically rather than by exemption.
//
// The refusals (reason required, unknown status, handoff_ready is computed) live in
// setProjectStatusByOperator with the write itself, not here, so a second caller cannot reach
// the UPDATE without passing them. This route only names the actor.
//
// Returns the refreshed ProjectDetail rather than {ok:true} — the same shape the other project
// POSTs return, so the dashboard re-renders the moved project without a follow-up GET.
app.post("/api/projects/:id/status", (req, res) => {
  const detail = setProjectStatusByOperator(
    db,
    String(req.params.id),
    String(req.body?.status ?? ""),
    String(req.body?.reason ?? ""),
    currentUser(db, req)?.email || "operator",
  );
  res.json(detail);
});

// A PERSON SETS OR CONFIRMS THE JOB'S CLASS (#688; repository.setProjectClass). Named like every
// decision that releases a hold: the signed-in person, or with sign-in off the `decidedBy` the
// caller sends — a blank, placeholder or automation name is a 400 that writes nothing. Under
// /api/projects/:id, so the project scope guard covers it.
app.post("/api/projects/:id/class", asyncHandler(async (req, res) => {
  const { isConfirmingPerson } = await import("./feeConfirm");
  const by = namedPersonDecider(req, "decidedBy",
    "Sign in to confirm the job's class.",
    'Name the person confirming the job\'s class (type your name; "human", "operator" or a bot\'s name is not a person).',
    isConfirmingPerson);
  res.json(setProjectClass(db, String(req.params.id), { projectClass: String(req.body?.projectClass ?? ""), by }));
}));

// A NAMED PERSON ACCEPTS THAT THE PROJECT AHJ FILES FOR THIS PARCEL (draft 16 A; parcelJurisdiction.ts).
// Only against a current parcel disagreement, with a reason; the gate's parcel blocker becomes a pass
// naming the person until the address, AHJ or parcel answer changes. Named like every decision that
// releases a hold (the signed-in person, or the `decidedBy` the caller sends; a blank, placeholder or
// automation name is a 400 that writes nothing). Under /api/projects/:id, so the scope guard covers it.
app.post("/api/projects/:id/parcel-jurisdiction/accept", asyncHandler(async (req, res) => {
  const { isConfirmingPerson } = await import("./feeConfirm");
  const by = namedPersonDecider(req, "decidedBy",
    "Sign in to accept the parcel's jurisdiction.",
    'Name the person accepting that this AHJ files for the parcel (type your name; "human", "operator" or a bot\'s name is not a person).',
    isConfirmingPerson);
  const { acceptParcelJurisdiction } = await import("./parcelJurisdiction");
  const project = getProjectDetail(db, String(req.params.id)).project;
  res.json({ parcelJurisdiction: await acceptParcelJurisdiction(db, project, { reason: String(req.body?.reason ?? ""), by }) });
}));
app.delete("/api/projects/:id/parcel-jurisdiction/accept", asyncHandler(async (req, res) => {
  const { isConfirmingPerson } = await import("./feeConfirm");
  const by = namedPersonDecider(req, "decidedBy",
    "Sign in to withdraw the parcel acceptance.",
    'Name the person withdrawing the acceptance ("human", "operator" or a bot\'s name is not a person).',
    isConfirmingPerson);
  const { withdrawParcelJurisdictionAcceptance, readParcelJurisdiction } = await import("./parcelJurisdiction");
  const projectId = String(req.params.id);
  const withdrawn = await withdrawParcelJurisdictionAcceptance(db, projectId, by);
  res.json({ withdrawn, parcelJurisdiction: readParcelJurisdiction(db, getProjectDetail(db, projectId).project) });
}));

app.get("/api/projects/:id/application-docs", (req, res) => {
  const pkg = getApplicationDocumentPackage(db, req.params.id);
  if (req.query.format === "html") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(pkg.html);
    return;
  }
  res.json(pkg);
});

// Page-load read of what the automatic chain already produced (docs, reviewer gate,
// historical check). Writes nothing — see readStageResults.
app.get("/api/projects/:id/stage-results", asyncHandler(async (req, res) => {
  res.json(await readStageResults(db, String(req.params.id)));
}));

app.get("/api/projects/:id/reviewer-report", asyncHandler(async (req, res) => {
  if (req.query.format === "html") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(await getReviewerReportHtml(db, String(req.params.id)));
    return;
  }
  // ?vision=1 runs the Claude-vision verification pass over weak findings (used
  // by the "Run Reviewer Gate" button). The default is the gate's severities
  // (reviewerGateReportFor: the text report plus verdicts already cached), with no
  // model call, so the many internal callers don't pay vision cost on every load.
  if (String(req.query.vision || "") === "1") {
    // ?refresh=1 clears cached vision verdicts so all pages are re-checked.
    if (String(req.query.refresh || "") === "1") {
      db.run("DELETE FROM reviewer_vision_cache WHERE project_id = ?", [String(req.params.id)]);
    }
    res.json(await getReviewerReportWithVision(db, String(req.params.id)));
    return;
  }
  res.json(getReviewerReport(db, String(req.params.id)));
}));

// The reviewer gate's findings as the AHJ's correction letter (#148), before submittal. A read:
// writes nothing and calls no model. ?format=text is the letter as plain text; the JSON carries both.
app.get("/api/projects/:id/correction-notice", asyncHandler(async (req, res) => {
  const notice = readCorrectionNotice(db, String(req.params.id));
  const text = renderCorrectionNoticeText(notice);
  if (req.query.format === "text") {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.send(text);
    return;
  }
  res.json({ notice, text });
}));

// Renders the source plan-set page behind a reviewer-gate evidence topic so the
// report's "screenshot crop slot" shows the actual sheet. 404 (handled as a soft
// fallback by the report's <img onerror>) when no plan-set PDF is stored.
app.get("/api/projects/:id/evidence-image", asyncHandler(async (req, res) => {
  const { renderEvidenceImage } = await import("./pageImages");
  const topic = String(req.query.topic || "") as EvidenceTopic;
  const hint = String(req.query.hint || "");
  const excerpt = String(req.query.excerpt || "");
  if (!topic) throw new HttpError(400, "topic is required.");
  const png = await renderEvidenceImage(db, String(req.params.id), topic, hint, excerpt);
  if (!png) throw new HttpError(404, "No source page image available for this evidence yet.");
  res.setHeader("Content-Type", "image/png");
  res.setHeader("Cache-Control", "private, max-age=600");
  res.send(png);
}));

app.post("/api/projects/:id/qc", (req, res) => {
  const detail = rerunQc(db, req.params.id);
  // "For it to auto go anyway" (operator, 2026-09-21): a HAND-RUN QC used to strand the
  // project at qc_passed under a banner promising automatic motion — the chain only enqueued
  // on save/upload/split. Whoever runs QC, the chain continues from wherever QC left it.
  try { enqueueStageSteps(db, String(req.params.id)); } catch { /* convenience, never the QC */ }
  res.json(detail);
});

app.get("/api/corrections/overdue", (req, res) => {
  res.json(listOverdueCorrections(db, reqOrgFilter(db, req)));
});

app.patch("/api/corrections/:id/sla", (req, res) => {
  const slaDays = Number(req.body?.slaDays);
  if (!Number.isInteger(slaDays) || slaDays < 1) throw new HttpError(400, "slaDays must be a positive integer.");
  setCorrectionsSlaDays(db, req.params.id, slaDays);
  res.json({ ok: true });
});

app.post("/api/projects/:id/corrections", asyncHandler(async (req, res) => {
  const correctionText = String(req.body?.correctionText || "").trim();
  if (!correctionText) throw new HttpError(400, "correctionText is required.");
  const noticedAt = requestNoticedAt(req.body?.noticedAt); // an unparseable date is a 400, not null (#58, #137)
  // The filing it answers and the notice it belongs to (#47); a submissionId off this project is a 404.
  addManualCorrection(db, String(req.params.id), correctionText, req.body?.source || "manual", {
    submissionId: typeof req.body?.submissionId === "string" ? req.body.submissionId : null,
    noticeId: typeof req.body?.noticeId === "string" ? req.body.noticeId : null,
    noticedAt,
  });
  // Generate the advisory AI draft reply (human reviews before sending). The
  // correction-handling agent (data-update proposals + richer bucket) runs
  // asynchronously as a correction_triage job enqueued by addManualCorrection.
  res.status(201).json(await draftLatestCorrectionResponse(db, String(req.params.id), correctionText));
}));

// Operator approves the correction agent's proposed data updates: apply them
// through updateProject and mark the correction human_approved. Optional
// `fields` limits which proposals to apply.
//
// The same approval also applies the correction's JURISDICTION proposals (a design requirement
// the AHJ stated, e.g. "Ground snow load 36 psf") to that AHJ's code profile — as seeded, with a
// citation to the comment, never over a verified row (correctionAgent.applyJurisdictionProposals).
// They are selected by id ("jurisdiction:<criterion>") in `fields`. When the approval selects
// ONLY jurisdiction values and there is no project work, the project apply below is skipped: it
// would refuse (409 "no selected data updates") after the jurisdiction write already happened.
app.post("/api/corrections/:id/apply", (req, res) => {
  const fields = Array.isArray(req.body?.fields) ? (req.body.fields as unknown[]).map(String) : undefined;
  res.json(applyCorrectionApproval(db, String(req.params.id), fields, currentUser(db, req)?.email || "operator"));
});

// THE DESIGNER WAIT ENDS HERE, AND ONLY BY A PERSON SAYING SO. A `B_designer_fix` triage
// applied above parks the project at `waiting_on_designer`; this is its only exit (short of the
// audited status override), and it deliberately has no automatic trigger — a revised document
// landing on the project is NOT evidence the revisions are complete, so nothing in the upload
// path may call it. Moves the project to `ready_to_resubmit`, where the full re-QC and every
// staging gate still apply.
//
// Nothing here submits, closes the correction, or enqueues a run: the ready_to_resubmit banner
// tells the operator to click 3 · Prepare Submittal themselves.
//
// Scope: a subroute of /api/corrections/:id, so it inherits the child scope guard (another
// tenant's correction 404s before the handler runs) and the deny-by-default entitlement gate —
// no new top-level path, so routeScope.test.ts accounts for it without an exemption. The
// refusals live in the repository function with the write, not here; this route names the actor.
app.post("/api/corrections/:id/revisions-received", (req, res) => {
  res.json(recordDesignRevisionsReceived(
    db,
    String(req.params.id),
    currentUser(db, req)?.email || "operator",
  ));
});

// Reopen the SUSPENDED filing's correction form on the live portal (the portal half of
// the correction flow). Binds the ORIGINAL application from the project's tracking
// target; the chooser refuses cancellation/withdraw forms and ambiguity; revised docs
// stage through the attach-time gate; automation STOPS for operator review — the
// resubmit click stays human (recorded via /resolve with resubmitted:true). Optional
// body.targetId picks the filing when more than one is tracked. Sits under the
// /api/corrections/:id child scope guard + the autopilot entitlement (wildcard-only,
// never API-key reachable) like its sibling actions.
app.post("/api/corrections/:id/reopen-portal", asyncHandler(async (req, res) => {
  res.json(await reopenCorrectionOnPortal(db, String(req.params.id), {
    targetId: req.body?.targetId ? String(req.body.targetId) : undefined,
  }));
}));

// Close a correction (first writer of closed_at/resubmitted). `resubmitted: true`
// records that the corrected package was resubmitted, completing cycle-time KPIs.
// WHY IT WAS SENT BACK (common rejection reasons, owner's list 2026-12-03): the catalogue's reasons for
// this correction's side, and a person setting one ("" clears). Scope: subroutes of
// /api/corrections/:id, so the child scope guard 404s another tenant's correction first and the
// deny-by-default entitlement gate applies — no new top-level path.
app.get("/api/corrections/:id/rejection-reasons", (req, res) => {
  const row = db.get<{ track: string; rejection_reason: string }>("SELECT track, rejection_reason FROM corrections WHERE id = ?", [String(req.params.id)]);
  if (!row) throw new HttpError(404, "Correction not found.");
  const side = sideForTrack(row.track);
  res.json({ current: row.rejection_reason || "", side, reasons: rejectionReasons().filter((r) => r.side === side).map((r) => ({ id: r.id, label: r.label })) });
});
app.patch("/api/corrections/:id/rejection-reason", (req, res) => {
  const reason = typeof req.body?.reason === "string" ? req.body.reason : "";
  res.json(setCorrectionRejectionReason(db, String(req.params.id), reason, currentUser(db, req)?.email || "operator"));
});

app.post("/api/corrections/:id/resolve", (req, res) => {
  const correction = resolveCorrection(db, String(req.params.id), {
    resubmitted: Boolean(req.body?.resubmitted),
    // The REAL actor, as revisions-received records it — not a hard-coded "human"/"correction".
    actor: { type: "human", name: currentUser(db, req)?.email || "operator" },
  });
  maybeResumeAutopilot(db, correction.projectId, "a correction was resolved"); // closing the last correction makes the project re-stageable
  res.json(correction);
});

// FINISH BUTTONS (2026-12-01 review): the person behind a hand-recorded act. The signed-in user when
// sign-in is on (never the body's name); with sign-in off, the name the dashboard asked for (`by`),
// which must name a person (isConfirmingPerson: not "operator", "system", blank...). 401/400 else.
async function handActPerson(req: express.Request, what: string): Promise<string> {
  const user = currentUser(db, req);
  if (AUTH_ENABLED && !user) throw new HttpError(401, `Sign in to ${what}.`);
  const { isConfirmingPerson } = await import("./feeConfirm");
  // A signed-in account whose display name is a role ("Admin") is recorded by its email — the same
  // rule as the other named-person doors; a typed name must name a person.
  const name = AUTH_ENABLED
    ? String((user?.name && isConfirmingPerson(user.name) ? user.name : user?.email) || "").trim()
    : String(req.body?.by || "").trim();
  if (!isConfirmingPerson(name)) throw new HttpError(400, `Enter your name to ${what}: it is recorded under a person's name.`);
  return name.slice(0, 120);
}

// CLOSE A CORRECTION BY HAND (2026-12-01 review, finish button 1): a named person closes an open
// correction as handled by hand / answered by reply / not really a correction. Under
// /api/corrections/:id, so the child scope guard 404s another org's correction (rule 6). Sends
// nothing; closing the last one moves the project back out of the correction state, as /resolve does.
app.post("/api/corrections/:id/close-by-hand", asyncHandler(async (req, res) => {
  const by = await handActPerson(req, "close a correction");
  const correction = closeCorrectionByHand(db, String(req.params.id), { reason: req.body?.reason, by });
  maybeResumeAutopilot(db, correction.projectId, "a correction was resolved");
  const project = getProjectDetail(db, correction.projectId).project;
  res.json({ correction, projectStatus: project.status });
}));

// "This was not a real rejection — stop learning from it" (L4). Deletes the failure pattern this
// correction taught the knowledge base and rebuilds the shared rollup; sticky, so a later triage
// or resolve cannot learn it back. Scope: a subroute of /api/corrections/:id, so the child scope
// guard 404s another tenant's correction before this runs, and the deny-by-default entitlement
// gate applies — no new top-level path (routeScope.test.ts accounts for it by prefix).
app.post("/api/corrections/:id/retract-learning", (req, res) => {
  const correctionId = String(req.params.id);
  const correction = db.get<{ project_id: string }>("SELECT project_id FROM corrections WHERE id = ?", [correctionId]);
  if (!correction) throw new HttpError(404, "Correction not found.");
  const removed = retractCorrectionLearning(db, correctionId);
  addAuditLog(db, correction.project_id, "human", currentUser(db, req)?.email || "operator", "correction.learning_retracted", {
    correctionId, removedRows: removed,
  });
  res.json({ ok: true, correctionId, removedRows: removed });
});

app.post("/api/projects/:id/permit-targets", (req, res) => {
  res.status(201).json(createPermitCheckTarget(db, req.params.id, req.body || {}));
});

// The tracked-filing card's Edit (#411). Under /api/projects/:id, so the project's org scope is the
// mounted guard's; the target must belong to the project (updatePermitCheckTarget: else 404). Only
// the named fields pass through — never a status (a status is a reading: POST .../permit-checks).
app.patch("/api/projects/:id/permit-targets/:targetId", (req, res) => {
  const body = req.body || {};
  res.json(updatePermitCheckTarget(db, String(req.params.id), String(req.params.targetId), {
    portalUrl: body.portalUrl,
    trackingUrl: body.trackingUrl,
    applicationNumber: body.applicationNumber,
    permitNumber: body.permitNumber,
    portalName: body.portalName,
    checkFrequencyDays: body.checkFrequencyDays,
    active: body.active,
  }, currentUser(db, req)?.email || "operator"));
});

// Onboard a new AHJ with the LLM (easy "add a jurisdiction" workflow for new
// hires): research requirements + portal + docs and save them to the KB.
app.post("/api/knowledge-base/research-ahj", asyncHandler(async (req, res) => {
  const ahj = String(req.body?.ahj || "").trim();
  const state = String(req.body?.state || "").trim();
  const utility = req.body?.utility ? String(req.body.utility).trim() : undefined;
  if (!ahj) throw new HttpError(400, "ahj is required.");
  try {
    res.status(201).json(await researchAndSaveAhj(db, { ahj, state, utility }));
  } catch (err) {
    throw normalizeLlmError(err);
  }
}));

// Human-verified AHJ profile — a coordinator confirming/correcting the AI's guess
// (e.g. "Hillsboro uses email + ProjectDox, not Accela"). Outranks AI research.
// WHO VERIFIED IS A NAMED PERSON (#563, rule 3): the same namedPersonDecider as code-profile verify —
// the signed-in user when auth is on (a body name is ignored); with auth off (how the live install
// runs) the `verifiedBy` the caller sends, and a missing, placeholder or automation name is a 400 that
// writes nothing. It used to stamp the session's user id, or "human" with auth off: a verified row
// with no person behind it.
const kbProfileVerifier = async (req: Request, what: string): Promise<string> => {
  const { isConfirmingPerson } = await import("./feeConfirm");
  return namedPersonDecider(req, "verifiedBy",
    `Sign in to verify ${what}.`,
    `Name the person verifying: ${what} is verified by a named person (type your name; "human", "operator" or a bot's name is not a person).`,
    isConfirmingPerson);
};
app.post("/api/knowledge-base/ahj-profile", asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!String(b.ahj || "").trim()) throw new HttpError(400, "ahj is required.");
  // Named BEFORE anything is written.
  const verifiedBy = await kbProfileVerifier(req, "an AHJ profile");
  // RULE 5 AT THE KB WRITE: a person verifying an AHJ can still paste the utility's portal (the
  // Happy Valley row had PowerClerk in portal_url). A verified row outranks everything, so a wrong
  // one here would pin the permit track to the NEM portal. The entity half is the person's call.
  if (b.portalUrl && !trackSafeUrl("permit", String(b.portalUrl))) {
    throw new HttpError(409, `${String(b.portalUrl)} is a utility interconnection portal — it belongs on the utility's profile, not the AHJ's.`, { hostRefused: true, code: "track_conflict" });
  }
  const profile = saveVerifiedAhjProfile(db, {
    state: String(b.state || ""),
    ahj: String(b.ahj),
    utility: b.utility ? String(b.utility) : undefined,
    portalName: b.portalName ? String(b.portalName) : undefined,
    portalPlatform: b.portalPlatform ? String(b.portalPlatform) : undefined,
    portalUrl: b.portalUrl ? String(b.portalUrl) : undefined,
    submissionMethod: b.submissionMethod ? String(b.submissionMethod) : undefined,
    requiredDocuments: Array.isArray(b.requiredDocuments) ? b.requiredDocuments.map(String) : undefined,
    notes: b.notes ? String(b.notes) : undefined,
    verifiedBy,
  });
  res.status(201).json({ saved: true, profileKey: profile.profileKey, profile });
}));

// Onboard a new UTILITY with the LLM — the same easy "add a utility" workflow used for
// AHJs: research the NEM/interconnection portal + required docs + smart-inverter/disconnect
// rules and save them to the KB so the utility is known next time.
app.post("/api/knowledge-base/research-utility", asyncHandler(async (req, res) => {
  const utility = String(req.body?.utility || "").trim();
  const state = String(req.body?.state || "").trim();
  const ahj = req.body?.ahj ? String(req.body.ahj).trim() : undefined;
  if (!utility) throw new HttpError(400, "utility is required.");
  try {
    res.status(201).json(await researchAndSaveUtility(db, { utility, state, ahj }));
  } catch (err) {
    throw normalizeLlmError(err);
  }
}));

// Human-verified utility NEM profile — a coordinator confirming/correcting the AI's
// guess, or teaching a utility from scratch (e.g. "Idaho Power uses PowerClerk; smart
// inverter settings = Yes"). Outranks AI research.
app.post("/api/knowledge-base/utility-profile", asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!String(b.utility || "").trim()) throw new HttpError(400, "utility is required.");
  // Named BEFORE anything is written (kbProfileVerifier, #563).
  const verifiedBy = await kbProfileVerifier(req, "a utility profile");
  if (b.portalUrl && !trackSafeUrl("nem", String(b.portalUrl))) {
    throw new HttpError(409, `${String(b.portalUrl)} is an AHJ permit portal — it belongs on the AHJ's profile, not the utility's.`, { hostRefused: true, code: "track_conflict" });
  }
  const profile = saveVerifiedUtilityProfile(db, {
    state: String(b.state || ""),
    utility: String(b.utility),
    ahj: b.ahj ? String(b.ahj) : undefined,
    portalName: b.portalName ? String(b.portalName) : undefined,
    portalPlatform: b.portalPlatform ? String(b.portalPlatform) : undefined,
    portalUrl: b.portalUrl ? String(b.portalUrl) : undefined,
    submissionMethod: b.submissionMethod ? String(b.submissionMethod) : undefined,
    requiredDocuments: Array.isArray(b.requiredDocuments) ? b.requiredDocuments.map(String) : undefined,
    smartInverterSettings: b.smartInverterSettings ? String(b.smartInverterSettings) : undefined,
    meterAggregation: b.meterAggregation ? String(b.meterAggregation) : undefined,
    acDisconnectRule: b.acDisconnectRule ? String(b.acDisconnectRule) : undefined,
    exportLimitNote: b.exportLimitNote ? String(b.exportLimitNote) : undefined,
    notes: b.notes ? String(b.notes) : undefined,
    verifiedBy,
  });
  res.status(201).json({ saved: true, profileKey: profile.profileKey, profile });
}));

// ---------------------------------------------------------------------------
// Portal record/replay recipes — teach the bot a new AHJ or utility portal by
// recording the steps once; admins can list, delete, and re-record. The recorder
// (npm run portal:record) drives a headed browser on the operator's machine and
// posts the captured steps to PUT …/steps.
// ---------------------------------------------------------------------------
app.get("/api/portal-recipes", (_req, res) => {
  res.json({ recipes: listPortalRecipes(db) });
});
app.get("/api/portal-recipes/:id", (req, res) => {
  res.json(getPortalRecipe(db, String(req.params.id)));
});
app.post("/api/portal-recipes/record", (req, res) => {
  const b = req.body || {};
  const scopeType = String(b.scopeType) === "utility" ? "utility" : "ahj";
  // An operator-supplied portal URL is judged like every other (rule 5 both ways + the entity).
  if (b.portalUrl) {
    assertOperatorPortalUrlFits(db, {
      track: scopeType === "utility" ? "nem" : "permit",
      state: b.state ? String(b.state) : "",
      name: scopeType === "utility" ? String(b.utility ?? "") : String(b.ahj ?? ""),
      url: String(b.portalUrl),
    });
  }
  // WHO RECORDED (#433): the signed-in person (a session, or the recorder token they minted) is
  // the author; a body-supplied createdBy is only a fallback when nobody is signed in (sign-in off).
  const user = currentUser(db, req);
  const recipe = startPortalRecording(db, {
    scopeType,
    state: b.state ? String(b.state) : undefined,
    ahj: b.ahj ? String(b.ahj) : undefined,
    utility: b.utility ? String(b.utility) : undefined,
    portalPlatform: b.portalPlatform ? String(b.portalPlatform) : undefined,
    portalUrl: b.portalUrl ? String(b.portalUrl) : undefined,
    createdBy: user ? (user.name || user.email) : b.createdBy ? String(b.createdBy) : undefined,
    // Which permit this recording is for (the recorder's --discipline / --track): keyed like a learn of
    // that permit, so the stage of that track replays it. A utility recording has none (blanked there).
    discipline: recordingDisciplineOf({ discipline: b.discipline, track: b.track }),
  });
  addAuditLog(db, null, "human", user?.email || "operator", "portal_recipe.recording_started", {
    recipeId: recipe.id, profileKey: recipe.profileKey, via: recorderPrincipal(req) ? "recorder_token" : user ? "session" : "none", orgId: user?.orgId ?? null,
  });
  res.status(201).json(recipe);
});
app.put("/api/portal-recipes/:id/steps", (req, res) => {
  let steps = Array.isArray(req.body?.steps) ? req.body.steps : [];
  // THE JOB A PERSON RECORDED ON (the recorder sends it): a choice that names a permit path is stamped
  // with that job's path, so it replays only on jobs of the same path (shared/src/permitPathSteps.ts).
  // The id arrives in the BODY, where no mounted scope guard reaches it: another org's project is a 404.
  const recordedOn = String(req.body?.recordedOnProjectId ?? "").trim();
  if (recordedOn) {
    assertRefInScope(requestScope(db, req), "projects", recordedOn, "Project");
    if (getPortalRecipe(db, String(req.params.id)).scopeType === "ahj") {
      steps = stampPermitPathSteps(steps, resolvePermitPath(getProjectDetail(db, recordedOn).project).path);
    }
  }
  const saved = savePortalRecipeSteps(db, String(req.params.id), steps, {
    status: req.body?.status,
    notes: req.body?.notes ? String(req.body.notes) : undefined,
  });
  // Audited with who saved them (#433): through the recorder CLI that is the token's person.
  const user = currentUser(db, req);
  addAuditLog(db, null, "human", user?.email || "operator", "portal_recipe.steps_saved", {
    recipeId: saved.id, profileKey: saved.profileKey, steps: steps.length, status: saved.status,
    via: recorderPrincipal(req) ? "recorder_token" : user ? "session" : "none", orgId: user?.orgId ?? null,
  });
  res.json(saved);
});
// Close the review browsers a "done" door owns (#375: per portal and per project, never a correction
// reopen's — reviewBrowserClose.ts builds the request, portal-bot stagingWindowsToClose selects).
// Fire-and-forget (a wedged Chromium shutdown must never hang the operator's HTTP response),
// sanitized clientId (a raw "../.." from the request body would otherwise reach outside the client's
// own profiles), verified against the clients table.
function closeReviewBrowsers(clientId: string, rule: (profileBase: string, safeClientId: string) => StagingWindowClose): void {
  const safeClientId = clientId.replace(/[^A-Za-z0-9_-]/g, "");
  if (!safeClientId || !db.get("SELECT id FROM clients WHERE id = ?", [safeClientId])) return;
  const request = rule(portalProfilesDir(), safeClientId);
  void import("../../portal-bot/src/index")
    .then(({ closeStagingBrowsers }) => closeStagingBrowsers(request))
    .catch(() => { /* browser close is best-effort — it may already be closed */ });
}

// Human verified/fixed the captured fill in the review browser → promote the recording to a
// replayable "complete" recipe and close the left-open review browser for that client profile.
app.post("/api/portal-recipes/:id/finish", asyncHandler(async (req, res) => {
  const finishedBy = staffActorName(req, req.body?.finishedBy, "") || undefined;
  const recipe = finishPortalRecipe(db, String(req.params.id), finishedBy);
  const clientId = req.body?.clientId ? String(req.body.clientId) : "";
  if (clientId) closeReviewBrowsers(clientId, (base, client) => recipeFinishCloseRule(base, client, recipe));
  addAuditLog(db, null, "human", finishedBy || "operator", "portal_recipe.finished", { recipeId: recipe.id, profileKey: recipe.profileKey });
  res.json(recipe);
}));
app.post("/api/portal-recipes/:id/rerecord", (req, res) => {
  // A HUMAN's decision — audited with who made it, so a run-driven demotion (which has its own
  // door, demoteOnReplayFailure) and a person's re-record can never be confused later.
  const user = currentUser(db, req);
  res.json(markPortalRecipeForRerecord(db, String(req.params.id), {
    actor: user?.name || "operator", actorType: "human", reason: String(req.body?.reason ?? "").slice(0, 240),
  }));
});
// A HUMAN CLEARS THE KEEP-AND-FLAG FLAG (trust skeptic M4): the operator looked at the run the
// flag names and the recipe stays replayable. Audited with who cleared it. The recipe's flag is
// returned with every recipe (flagReason / flaggedAt on GET /api/portal-recipes).
app.post("/api/portal-recipes/:id/clear-flag", (req, res) => {
  const user = currentUser(db, req);
  res.json(clearPortalRecipeFlag(db, String(req.params.id), {
    actor: user?.name || user?.email || String(req.body?.actor ?? "").trim() || "operator",
    note: String(req.body?.note ?? "").slice(0, 240),
  }));
});
app.delete("/api/portal-recipes/:id", (req, res) => {
  res.json(deletePortalRecipe(db, String(req.params.id)));
});
// Hybrid: trust a recorded portal for one-click approve-submit (must have been recorded
// through the final application submit). Off by default; fee payment is never automated.
// THERE IS NO STANDING PER-RECIPE ARM (operator ruling 2026-09-24). Automation may click a final
// submit only in a run a named person approved (Approve & Submit on the filing — see
// repository.maySubmitAutomatically), so arming a recipe is refused; DISarming is always allowed
// (it clears a legacy arm, which no decision reads any more). 404 for a recipe that is not there.
app.put("/api/portal-recipes/:id/auto-submit", (req, res) => {
  const recipe = getPortalRecipe(db, String(req.params.id));
  const enabled = req.body?.enabled === true || String(req.body?.enabled) === "true";
  if (enabled) {
    throw new HttpError(409,
      `Recipes are no longer armed for auto-submit. ${FINAL_SUBMIT_GATE_SENTENCE} Nothing was changed.`,
      { noStandingArm: true, recipeId: recipe.id });
  }
  db.run("UPDATE portal_recipes SET auto_submit_enabled = 0, updated_at = ? WHERE id = ?", [new Date().toISOString(), recipe.id]);
  const user = currentUser(db, req);
  addAuditLog(db, null, "human", user?.name || "operator", "portal_recipe.auto_submit_toggled", { recipeId: recipe.id, enabled: false, orgId: user?.orgId ?? null });
  res.json({ ok: true, autoSubmitEnabled: false });
});

// ── Per-portal legal kill-switch ───────────────────────────────────────────────────────────
// Pause a jurisdiction (or a whole platform) so staging routes it to a manual handoff instead
// of driving automation — the lawful response to a cease-and-desist or bot-block.
app.get("/api/portal-pauses", (_req, res) => {
  res.json({ pauses: listPortalPauses(db) });
});
app.post("/api/portal-pauses", (req, res) => {
  const body = req.body ?? {};
  const kind = String(body.kind) === "platform" ? "platform" : "profile";
  const pause = pausePortal(db, {
    kind,
    platform: body.platform,
    identity: kind === "profile"
      ? {
          scopeType: String(body.scopeType) === "utility" ? "utility" : "ahj",
          state: body.state,
          ahj: body.ahj,
          utility: body.utility,
        }
      : undefined,
    reason: body.reason,
    pausedBy: staffActorName(req, body.pausedBy, "") || undefined,
  });
  addAuditLog(db, null, "human", staffActorName(req, body.pausedBy, "operator"), "portal.paused", { kind: pause.kind, pauseKey: pause.pauseKey, reason: pause.reason });
  res.status(201).json(pause);
});
app.delete("/api/portal-pauses/:id", (req, res) => {
  const result = resumePortal(db, String(req.params.id));
  if (result.resumed) addAuditLog(db, null, "human", staffActorName(req, undefined, "operator"), "portal.resumed", { pauseId: String(req.params.id) });
  res.json(result);
});

// Resolved project+client field values — the recorder uses these to auto-bind a typed
// value to its field key (so the recipe replays each future project's own data).
app.get("/api/projects/:id/staging-field-values", (req, res) => {
  const detail = getProjectDetail(db, String(req.params.id));
  const portalType = String(req.query.portalType || "");
  // The filing being recorded (the licence keys are that permit's): ?track=building|electrical|combo|nem.
  const track = typeof req.query.track === "string" && req.query.track.trim() ? req.query.track.trim() : null;
  res.json({ fieldValues: resolveRecipeFieldValues(db, detail.project, portalType, track) });
});
// Launch a headed portal-record session on this machine. The recorder
// (portal-bot/src/recordRecipe.ts) opens a Playwright browser AND blocks on
// stdin waiting for the operator to type `save` — so it must run in a real,
// visible terminal window, not a detached/stdio-ignored process (that exits
// instantly on stdin EOF and the browser closes). We write a small launcher
// script in the project root and open it in the OS terminal. Only works when
// the server runs on the operator's own machine.
app.post("/api/projects/:id/launch-record", (req, res) => {
  const detail = getProjectDetail(db, String(req.params.id));
  const b = (req.body || {}) as Record<string, string>;
  const scope = String(b.scope || "ahj") === "utility" ? "utility" : "ahj";
  // The track card says which permit it records (optional `track`): a permit recording is keyed on
  // the agency that issues THAT permit (split issuer — permitProcess.projectForTrack).
  const p = scope === "ahj" && typeof b.track === "string" ? projectForTrack(detail.project, b.track) : detail.project;
  const name = scope === "utility" ? (p.utility || "") : (p.ahj || "");
  // The recorder opens THIS URL in a live browser: judged before any window opens.
  if (b.portalUrl) {
    assertOperatorPortalUrlFits(db, { track: scope === "utility" ? "nem" : "permit", state: p.state, name, url: String(b.portalUrl) });
  }
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || scope;
  // The server is started from the project root (`tsx backend/src/server.ts`),
  // so process.cwd() IS the root where `npm run portal:record` resolves.
  const root = process.cwd();
  const port = process.env.PORT || 4173;
  const q = (s: string): string => `"${String(s).replace(/(["\\])/g, "\\$1")}"`;
  const cmdline = [
    "npm", "run", "portal:record", "--",
    "--scope", scope,
    ...(scope === "ahj" ? ["--ahj", q(p.ahj || "")] : ["--utility", q(p.utility || "")]),
    ...(p.state ? ["--state", p.state] : []),
    ...(b.portalUrl ? ["--url", q(b.portalUrl)] : []),
    // The permit this recording is for, from the track card (or the picker): see recordingDisciplineOf.
    ...(scope === "ahj" && recordingDisciplineOf({ discipline: b.discipline, track: b.track })
      ? ["--discipline", recordingDisciplineOf({ discipline: b.discipline, track: b.track })] : []),
    "--project", p.id,
    "--api", `http://localhost:${port}`,
    "--profile", `./.portal-profiles/${slug}`,
  ].join(" ");

  try {
    if (process.platform === "win32") {
      const bat = path.join(root, "_record-session.bat");
      fs.writeFileSync(bat, `@echo off\r\ncd /d "%~dp0"\r\ntitle Portal Recorder - ${(name || scope).replace(/[<>|&]/g, "")}\r\n${cmdline}\r\necho.\r\necho Recording session ended - you can close this window.\r\npause\r\n`);
      // `start "" <bat>` opens a NEW console window that stays interactive.
      spawn("cmd.exe", ["/c", "start", "", bat], { cwd: root, detached: true, stdio: "ignore", windowsHide: false }).unref();
    } else if (process.platform === "darwin") {
      const cmd = path.join(root, "_record-session.command");
      fs.writeFileSync(cmd, `#!/bin/bash\ncd "$(dirname "$0")"\n${cmdline}\necho\necho "Recording session ended - you can close this window."\n`, { mode: 0o755 });
      spawn("open", [cmd], { cwd: root, detached: true, stdio: "ignore" }).unref();
    } else {
      // Linux: try common terminal emulators, best-effort.
      const sh = path.join(root, "_record-session.sh");
      fs.writeFileSync(sh, `#!/bin/bash\ncd "$(dirname "$0")"\n${cmdline}\necho\necho "Recording session ended."\nexec bash\n`, { mode: 0o755 });
      const terminals = ["x-terminal-emulator", "gnome-terminal", "konsole", "xfce4-terminal", "xterm"];
      const tryTerm = (i: number): void => {
        if (i >= terminals.length) return;
        const child = spawn(terminals[i], ["-e", "bash", sh], { cwd: root, detached: true, stdio: "ignore" });
        child.on("error", () => tryTerm(i + 1));
        child.unref();
      };
      tryTerm(0);
    }
    res.json({ ok: true, message: `Opening a recorder window + browser for ${name || scope}. In that window: complete the application up to (NOT including) the final submit, then type save and press Enter.` });
  } catch (err) {
    res.json({ ok: false, message: `Couldn't auto-open a terminal (${err instanceof Error ? err.message : String(err)}). Use "Download record.bat" instead — double-click it in your SOLAR-Proj folder.` });
  }
});
// LLM-assisted field binding: for fill/select steps the recorder couldn't auto-bind by
// exact match, ask the model which project/client field each typed value corresponds to.
// Called ONCE at save-time (not per keystroke). Returns the steps array with `field` filled in.
// Autonomous portal learning — drive an unknown AHJ/utility portal with the LLM,
// fill it to the review screen, record a recipe, and verify the fill. Never submits.
// Runs OFF the request path as a background job (like prepare-submission): a live
// LLM-driven browser pass routinely takes minutes, which hung — or got proxy-killed —
// as a synchronous request. Returns 202 + jobId; the client polls /api/jobs/:id and
// reads the learn verdict from job.result. Progress still streams over SSE
// (autolearn_progress, emitted by the job handler).
app.post("/api/projects/:id/auto-learn", asyncHandler(async (req, res) => {
  const b = validate(autoLearnSchema, req.body);
  const scope = b.scope === "utility" || b.scope === "nem" ? "utility" : "ahj";
  const portalUrl = (b.portalUrl || "").trim();
  if (!portalUrl) throw new HttpError(400, "portalUrl is required to auto-learn a portal.");
  const projectId = String(req.params.id);
  // Fail fast on a bad project id — a 404 at enqueue time beats a failed job later.
  if (!db.get<{ id?: string }>("SELECT id FROM projects WHERE id = ?", [projectId])) {
    throw new HttpError(404, "Project not found.");
  }
  // …and on a job held by its class (#688): autoLearnPortal refuses it at its own door too.
  const learnClassHold = projectClassHoldReason(db, projectId);
  if (learnClassHold) {
    throw new HttpError(409, `${learnClassHold} A held job is never used to learn a portal: its recording would replace the portal's residential recipe.`, { classHeld: true, reason: learnClassHold });
  }
  // …and on a held or filed track (the one predicate; autoLearnPortal asks it again at its own door).
  {
    const { learnTrackRefusal } = await import("./autoLearn");
    const learnRefusal = learnTrackRefusal(db, getProjectDetail(db, projectId).project, { scope, permitType: b.permitType as "structural" | "electrical" | undefined });
    if (learnRefusal) {
      throw new HttpError(409,
        `${learnRefusal.sentence} A learn fills a real application with this job's details, so it is never run on a held or filed track — learn the portal on another job.`,
        trackStagingRefusalDetails(learnRefusal));
    }
  }
  // RULE 5 BOTH WAYS + THE ENTITY, AT ENQUEUE — a 409 now beats a job that fails later (and
  // autoLearnPortal asks the same question again at its own door). The project's own recipe for
  // this key is not evidence for the URL being judged.
  {
    // A permit learn is judged against the agency that issues THAT permit (split issuer) — the same
    // view the learn's own door and its recipe key use (permitProcess.projectForTrack), so a city's
    // portal is not refused here for a building learn the learn itself would accept.
    const loaded = getProjectDetail(db, projectId).project;
    const lp = scope === "ahj"
      ? projectForTrack(loaded, b.permitType === "electrical" ? "electrical" : b.permitType === "structural" ? "building" : null)
      : loaded;
    const own = findAnyRecipeForProject(db, { scopeType: scope, state: lp.state, ahj: lp.ahj, utility: lp.utility });
    assertOperatorPortalUrlFits(db, {
      track: scope === "utility" ? "nem" : "permit", state: lp.state,
      name: scope === "utility" ? lp.utility : lp.ahj, url: portalUrl, excludeRecipeIds: own ? [own.id] : [],
    });
  }
  // maxRetries 0: a failed learn must NOT auto-relaunch browsers on a timer — the
  // operator reads the verdict/bundle and decides.
  const job = enqueueJob(db, "auto_learn", {
    scope,
    portalUrl,
    createdBy: staffActorName(req, b.createdBy, "operator"),
    permitType: b.permitType,
  }, { projectId, priority: 7, maxRetries: 0 });
  processNextJob(db).catch((err) => {
    logger.warn("auto-learn", `learn job error: ${err instanceof Error ? err.message : String(err)}`);
  });
  res.status(202).json({ jobId: job.id });
}));

app.post("/api/portal-recipes/:id/suggest-bindings", asyncHandler(async (req, res) => {
  const steps = Array.isArray(req.body?.steps) ? req.body.steps : [];
  const projectId = String(req.body?.projectId || "").trim();
  // The project id arrives in the BODY, where no mounted scope guard reaches it. This route is one
  // of the four a recorder token reaches (#433), so check it here: another org's project is a 404.
  assertRefInScope(requestScope(db, req), "projects", projectId, "Project");
  // RULE 2 (#622). This sent the WHOLE replay map, the saved account and meter numbers included, as
  // `current value: "..."`, from a route with no project context (so the model door knew no value
  // and its pattern does not read that shape). Now: the planner's own filter drops every secret key
  // and every value equal to a secret, scrubs a secret inside any kept value, and the same scrub runs
  // over the literals the person typed (a reformatted meter number is still the meter number). The
  // call runs in the project's model context, so the door also knows the project's values.
  // CONSEQUENCE: a step can no longer be suggested onto accountNumber / meterNumber (those keys are
  // not offered); the recorder's exact-value match still binds them by name.
  let fieldValues: Record<string, string> = {};
  let secrets: string[] = [];
  if (projectId) {
    try {
      const detail = getProjectDetail(db, projectId);
      const portalType = String(req.body?.portalType || "");
      const track = typeof req.body?.track === "string" && req.body.track.trim() ? String(req.body.track).trim() : null;
      const kept = dropSecretFields(detail.project, resolveRecipeFieldValues(db, detail.project, portalType, track));
      secrets = kept.secrets;
      fieldValues = redactFieldValues(kept.fields, secrets);
    } catch { /* proceed with empty map; all suggestions will be null */ }
  }
  const unbound = steps
    .map((s: Record<string, unknown>, i: number) => ({ s, i }))
    .filter(({ s }: { s: Record<string, unknown> }) => (s.action === "fill" || s.action === "select") && !s.field && s.value)
    .map(({ s, i }: { s: Record<string, unknown>; i: number }) => ({
      index: i,
      action: String(s.action),
      label: s.note ? String(s.note) : (s.selector as Record<string, string>)?.name,
      value: redactSecretValues(String(s.value), secrets),
    }));

  if (unbound.length === 0) return res.json({ steps });

  const { createLLMProvider } = await import("./llm");
  const llm = createLLMProvider();
  let suggestions: Array<{ index: number; field: string | null }> = [];
  try {
    const ask = () => llm.suggestRecipeFieldBindings({ unbound, fieldValues });
    const owner = projectId ? db.get<{ org_id?: string }>("SELECT org_id FROM projects WHERE id = ?", [projectId]) : undefined;
    suggestions = owner
      ? await runWithLlmContext({ projectId, orgId: owner.org_id ?? null, jobId: null }, ask)
      : await ask();
  } catch (err) {
    console.error("[suggest-bindings] LLM error:", err instanceof Error ? err.message : String(err));
    return res.json({ steps, warning: "LLM field-binding suggestion failed; steps saved without additional bindings." });
  }
  const byIndex = new Map(suggestions.map((s) => [s.index, s.field]));
  const annotated = steps.map((s: Record<string, unknown>, i: number) => {
    const suggested = byIndex.get(i);
    return suggested && !s.field ? { ...s, field: suggested } : s;
  });
  res.json({ steps: annotated, suggestionsApplied: suggestions.filter((s) => s.field !== null).length });
}));

// Auto-onboard the AHJ on a specific project (used when the docs builder has no
// known/learned profile), then return the refreshed application-doc package.
app.post("/api/projects/:id/research-ahj", asyncHandler(async (req, res) => {
  const detail = getProjectDetail(db, String(req.params.id));
  try {
    const result = await researchAndSaveAhj(db, {
      ahj: detail.project.ahj,
      state: detail.project.state,
      utility: detail.project.utility,
    });
    res.json({ ...result, applicationDocs: getApplicationDocumentPackage(db, String(req.params.id)) });
  } catch (err) {
    throw normalizeLlmError(err);
  }
}));

// THIS PROJECT'S AHJ PROCESS LOOKUP: READ, VERIFY / REPLACE, REFRESH (#560). Saratoga Springs, UT's
// lookup cited the city's retired solar PDF and nothing could correct it: no route read, wrote,
// verified or forced permit_process_lookups. Under /api/projects/:id, so each inherits the tenancy
// guard (rule 6) and getProjectDetail 404s an unknown or out-of-scope project first; the row itself
// is SHARED knowledge on purpose (one AHJ's process serves every tenant), keyed by the project's
// own state + AHJ — a body never names another AHJ.
//   GET     the row on file (null when none).
//   PUT     .../verify — a NAMED PERSON (namedPersonDecider: the signed-in user; with auth off the
//           name sent, or a 400) verifies the row as it stands, or replaces its permits. Lands
//           'verified'; research never overwrites it again (rule 3). QC's document rows re-judged.
//   POST    .../refresh — re-runs the lookup with `force` over a SEEDED row (a verified one is a
//           409: verify or replace it instead). 202 with the job.
app.get("/api/projects/:id/permit-process", (req, res) => {
  const { project } = getProjectDetail(db, String(req.params.id));
  // Each official fact's stamp re-checked against the authority's hosts as they stand (lookupFactTiers).
  const lookup = String(project.ahj || "").trim() ? getPermitProcessLookup(db, project.state, project.ahj) : null;
  const hosts = lookup ? (() => { try { return officialAuthorityHosts(db, project.state, project.ahj); } catch { return []; } })() : [];
  res.json({ state: project.state, ahj: project.ahj, lookup: withHonouredFactTiers(lookup, hosts) });
});
app.put("/api/projects/:id/permit-process/verify", (req, res) => {
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId);
  const b = validate(permitProcessVerifySchema, req.body);
  // Named BEFORE anything is written: a blank name (auth off) is a 400 that verifies nothing.
  const verifiedBy = namedPersonDecider(req, "verifiedBy",
    "Sign in to verify a permit-process lookup.",
    "Name the person verifying: a permit-process lookup is verified by a named person.");
  const r = verifyPermitProcessLookup(db, { state: project.state, ahj: project.ahj }, { verifiedBy, ...(b.permits ? { permits: b.permits } : {}) });
  if (!r.saved) throw new HttpError(r.lookup ? 409 : 400, r.reason);
  addAuditLog(db, projectId, "human", verifiedBy, b.permits ? "permit_process.replaced" : "permit_process.verified", {
    ahj: project.ahj, state: project.state, permits: (r.lookup?.permits ?? []).map((p) => p.discipline),
  });
  let rejudged: string[] = [];
  try { rejudged = rejudgeQcDocumentsAfterLookup(db, { state: project.state, ahj: project.ahj }, "permit_process_verified"); } catch { rejudged = []; }
  res.json({ lookup: r.lookup, rejudgedProjects: rejudged.length });
});
app.post("/api/projects/:id/permit-process/refresh", asyncHandler(async (req, res) => {
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId);
  const requestedBy = AUTH_ENABLED ? String(currentUser(db, req)?.email || currentUser(db, req)?.name || "") : String(req.body?.requestedBy || "").trim().slice(0, 120);
  const { queueProcessLookupRefresh } = await import("./permitProcessLookup");
  const r = await queueProcessLookupRefresh(db, project as never, requestedBy);
  if (!r.queued) throw new HttpError(r.status, r.reason);
  addAuditLog(db, projectId, "human", requestedBy || "dashboard", "permit_process.refresh_requested", { ahj: project.ahj, state: project.state, jobId: r.jobId ?? null });
  res.status(202).json({ queued: true, jobId: r.jobId, reason: r.reason, lookupKey: r.lookupKey });
}));

// THIS PROJECT'S UTILITY FILING ROW: READ AND VERIFY (#664). Nothing could verify a utility filing
// lookup, so the one fact that switches a NEM track to "filed inside the permit application" had no
// door a person could use. Under /api/projects/:id, so each inherits the tenancy guard (rule 6) and
// getProjectDetail 404s an unknown or out-of-scope project first; the row itself is SHARED knowledge
// on purpose (one utility's filing location serves every tenant), keyed by the project's own state +
// utility — a body never names another utility.
//   GET  the row on file (null when none).
//   PUT  .../verify — a NAMED PERSON (namedPersonDecider) verifies the row as it stands, or states the
//        with-permit method with the page and words they read it on. Lands 'verified'; a lookup never
//        overwrites it (rule 3). No URL can be stated here: nothing new reaches the NEM track (rule 5).
app.get("/api/projects/:id/utility-filing", (req, res) => {
  const { project } = getProjectDetail(db, String(req.params.id));
  res.json({ state: project.state, utility: project.utility, lookup: String(project.utility || "").trim() ? getUtilityFilingLookup(db, project.state, project.utility) : null });
});
app.put("/api/projects/:id/utility-filing/verify", (req, res) => {
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId);
  const b = validate(utilityFilingVerifySchema, req.body);
  const verifiedBy = namedPersonDecider(req, "verifiedBy",
    "Sign in to verify a utility filing location.",
    "Name the person verifying: a utility filing location is verified by a named person.");
  const r = verifyUtilityFilingLookup(db, { state: project.state, utility: project.utility }, { verifiedBy, ...(b.filedWithPermit ? { filedWithPermit: b.filedWithPermit } : {}) });
  if (!r.saved) throw new HttpError(r.lookup ? 409 : 400, r.reason);
  addAuditLog(db, projectId, "human", verifiedBy, b.filedWithPermit ? "utility_filing.stated_with_permit" : "utility_filing.verified", {
    utility: project.utility, state: project.state, method: r.lookup?.filing?.value?.method ?? null, sourceUrl: r.lookup?.filing?.sourceUrl ?? "",
  });
  res.json({ lookup: r.lookup });
});

// THIS JOB'S FILING DESTINATIONS: PROPOSED FROM THE AUTHORITY'S OFFICIAL PAGE, CONFIRMED BY A PERSON
// (owner, 2026-11-10; filingDestinationProposals.ts). Where a filing goes stays a person's fact (rule
// 3's last sentence): the GET computes proposals on read and stores nothing; Confirm / Edit write the
// EXISTING person-verified record (a verified KB portal, the filing-email record, the with-permit
// statement) under a named person and audit it; Reject stops a proposal being offered. Under
// /api/projects/:id, so each inherits the tenancy guard (rule 6) and getProjectDetail 404s an unknown
// or out-of-scope project first; the authority is always the project's own (a body never names one).
const destinationPerson = async (req: Request, what: string): Promise<string> => {
  const { isConfirmingPerson } = await import("./feeConfirm");
  return namedPersonDecider(req, "decidedBy", `Sign in to ${what}.`,
    `Name the person who will ${what}: it is recorded against them, and "operator" is not a person.`, isConfirmingPerson);
};
const destinationTrack = (v: unknown): SubmittalTrackType => {
  const t = String(v ?? "").trim() as SubmittalTrackType;
  if (!SUBMITTAL_TRACK_TYPES.includes(t)) throw new HttpError(400, "track is one of nem, building, electrical, combo, permit, mpu.");
  return t;
};
const destinationRefusal = (err: unknown): never => {
  if (err && typeof err === "object" && "status" in err && err instanceof Error && (err as { status?: unknown }).status) {
    throw new HttpError(Number((err as { status: number }).status), err.message);
  }
  throw err;
};
// DESTINATIONS TO CONFIRM (owner, 2026-11-10): every authority an open job of the caller's org files
// with and whose door no person has verified, grouped by client — one screen instead of one track
// card at a time. A READ: it writes nothing and adds no write path. Each proposal names the job and
// track whose card shows it, and the dashboard's Confirm / Edit / Reject send THAT job's routes above
// and below, unchanged. A new top-level path, so it is tenant-scoped here (reqOrgFilter) and declared
// in routeScope.test.
app.get("/api/filing-destinations", asyncHandler(async (req, res) => {
  const { filingDestinationQueue } = await import("./filingDestinationProposals");
  res.json(filingDestinationQueue(db, reqOrgFilter(db, req), (project) => getSubmittalTracks(db, project)));
}));
app.get("/api/projects/:id/filing-destinations", asyncHandler(async (req, res) => {
  const { project } = getProjectDetail(db, String(req.params.id));
  const { filingDestinationsFor } = await import("./filingDestinationProposals");
  res.json({ destinations: filingDestinationsFor(db, project, getSubmittalTracks(db, project)) });
}));
app.put("/api/projects/:id/filing-destinations", asyncHandler(async (req, res) => {
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId);
  const b = req.body || {};
  const track = destinationTrack(b.track);
  // Named BEFORE anything is written.
  const by = await destinationPerson(req, "confirm where this filing goes");
  const { decideFilingDestination, filingDestinationsFor } = await import("./filingDestinationProposals");
  let r;
  try {
    r = decideFilingDestination(db, project, getSubmittalTracks(db, project), {
      track, ...(b.proposalId ? { proposalId: String(b.proposalId) } : {}),
      kind: String(b.kind ?? "") as never, address: String(b.address ?? ""), ...(b.name ? { name: String(b.name) } : {}),
      sourceUrl: String(b.sourceUrl ?? ""), quote: String(b.quote ?? ""),
    }, by);
  } catch (err) { destinationRefusal(err); }
  const fresh = getProjectDetail(db, projectId).project;
  res.json({ ...r, destinations: filingDestinationsFor(db, fresh, getSubmittalTracks(db, fresh)) });
}));
app.post("/api/projects/:id/filing-destinations/reject", asyncHandler(async (req, res) => {
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId);
  const b = req.body || {};
  const track = destinationTrack(b.track);
  const by = await destinationPerson(req, "reject this proposed destination");
  const { rejectFilingDestination, filingDestinationsFor } = await import("./filingDestinationProposals");
  let r;
  try {
    r = rejectFilingDestination(db, project, getSubmittalTracks(db, project), { track, proposalId: String(b.proposalId ?? ""), reason: b.reason ? String(b.reason) : "" }, by);
  } catch (err) { destinationRefusal(err); }
  res.json({ ...r, destinations: filingDestinationsFor(db, project, getSubmittalTracks(db, project)) });
}));
app.delete("/api/projects/:id/filing-destinations/reject", asyncHandler(async (req, res) => {
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId);
  const b = req.body || {};
  const track = destinationTrack(b.track);
  const by = await destinationPerson(req, "offer this proposed destination again");
  const { withdrawDestinationRejection, filingDestinationsFor } = await import("./filingDestinationProposals");
  let r;
  try {
    r = withdrawDestinationRejection(db, project, { track, proposalId: String(b.proposalId ?? "") }, by);
  } catch (err) { destinationRefusal(err); }
  res.json({ ...r, destinations: filingDestinationsFor(db, project, getSubmittalTracks(db, project)) });
}));

// THE SAME DECISIONS FROM A CLIENT'S SERVICE AREA (the area entries on its row): the client-scoped twins of
// the three routes above, for an authority the client's area names before any job does. Under
// /api/clients/:id, so each inherits the client scope guard (rule 6: another org's client is a 404);
// getClient 404s an unknown one. The body names the area entry and the authority the queue SHOWED;
// serviceAreaDecisionJob builds the entry's in-memory job (never stored) and refuses (409) unless the
// track resolves to exactly that authority. The person is named BEFORE anything is written, and the
// decision runs through the SAME decideFilingDestination / rejectFilingDestination /
// withdrawDestinationRejection: no new decision logic, no bulk, one authority per click, the same
// records written, audited with the person and time (the client and entry in the details).
const areaDecisionInput = (req: Request) => {
  const client = getClient(db, String(req.params.id));
  const b = req.body || {};
  return { client, b, track: destinationTrack(b.track), entryKey: String(b.areaEntry ?? ""), authorityKey: String(b.authorityKey ?? "") };
};
app.put("/api/clients/:id/service-area/filing-destinations", asyncHandler(async (req, res) => {
  const { client, b, track, entryKey, authorityKey } = areaDecisionInput(req);
  const by = await destinationPerson(req, "confirm where this filing goes");
  const { decideFilingDestination, serviceAreaDecisionJob } = await import("./filingDestinationProposals");
  let r;
  try {
    const job = serviceAreaDecisionJob(db, client, { entryKey, authorityKey, track });
    r = decideFilingDestination(db, job, getSubmittalTracks(db, job), {
      track, ...(b.proposalId ? { proposalId: String(b.proposalId) } : {}),
      kind: String(b.kind ?? "") as never, address: String(b.address ?? ""), ...(b.name ? { name: String(b.name) } : {}),
      sourceUrl: String(b.sourceUrl ?? ""), quote: String(b.quote ?? ""),
    }, by);
  } catch (err) { destinationRefusal(err); }
  res.json(r);
}));
app.post("/api/clients/:id/service-area/filing-destinations/reject", asyncHandler(async (req, res) => {
  const { client, b, track, entryKey, authorityKey } = areaDecisionInput(req);
  const by = await destinationPerson(req, "reject this proposed destination");
  const { rejectFilingDestination, serviceAreaDecisionJob } = await import("./filingDestinationProposals");
  let r;
  try {
    const job = serviceAreaDecisionJob(db, client, { entryKey, authorityKey, track });
    r = rejectFilingDestination(db, job, getSubmittalTracks(db, job), { track, proposalId: String(b.proposalId ?? ""), reason: b.reason ? String(b.reason) : "" }, by);
  } catch (err) { destinationRefusal(err); }
  res.json(r);
}));
app.delete("/api/clients/:id/service-area/filing-destinations/reject", asyncHandler(async (req, res) => {
  const { client, b, track, entryKey, authorityKey } = areaDecisionInput(req);
  const by = await destinationPerson(req, "offer this proposed destination again");
  const { withdrawDestinationRejection, serviceAreaDecisionJob } = await import("./filingDestinationProposals");
  let r;
  try {
    const job = serviceAreaDecisionJob(db, client, { entryKey, authorityKey, track });
    r = withdrawDestinationRejection(db, job, { track, proposalId: String(b.proposalId ?? "") }, by);
  } catch (err) { destinationRefusal(err); }
  res.json(r);
}));

// WHICH STORAGE MODES THIS PROJECT'S UTILITY TAKES NO APPLICATION FOR (#673 item 3;
// utilityStorageModes.ts). Same tenancy and keying as the utility-filing routes above: the record is
// shared knowledge on the utility's filing row, keyed by the project's own state + utility. A NAMED
// PERSON records it with the page and its words (rule 3: never a lookup, never a model, not the
// official tier); DELETE withdraws it. QC re-runs so the job says what now stands.
app.put("/api/projects/:id/utility-filing/storage-modes", (req, res) => {
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId);
  const b = validate(utilityStorageModesSchema, req.body);
  const verifiedBy = namedPersonDecider(req, "decidedBy",
    "Sign in to record a utility's storage-mode rule.",
    "Name the person recording it: a utility's storage-mode rule is recorded by a named person.");
  const r = recordUtilityStorageModes(db, { state: project.state, utility: project.utility }, { modesWithoutApplication: b.modesWithoutApplication, sourceUrl: b.sourceUrl, quote: b.quote, verifiedBy });
  if (!r.saved) throw new HttpError(r.reason.startsWith("No filing record") ? 409 : 400, r.reason);
  addAuditLog(db, projectId, "human", verifiedBy, "utility_filing.storage_modes_recorded", { utility: project.utility, state: project.state, modes: b.modesWithoutApplication, sourceUrl: b.sourceUrl });
  runQcForProject(db, projectId);
  res.json({ record: r.record });
});
// WHAT ONE PORTAL STAGE MEANS AT THIS PROJECT'S UTILITY (owner, 2026-12-04; utilityStageMeanings.ts).
// Same tenancy and keying as the storage-mode routes: shared knowledge on the utility's filing row,
// keyed by the project's own state + utility. A NAMED PERSON records it (rule 3); DELETE withdraws it.
// Nothing is re-read here: the monitor's next check of the filing (an open filing is read daily) or a
// Re-check reads the stage under the record, and the drift check offers that re-check meanwhile.
app.put("/api/projects/:id/utility-filing/stage-meanings", (req, res) => {
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId);
  const b = validate(utilityStageMeaningSchema, req.body);
  const verifiedBy = namedPersonDecider(req, "decidedBy",
    "Sign in to record what a utility's stage means.",
    "Name the person recording it: what a utility's stage means is recorded by a named person.");
  const r = recordUtilityStageMeaning(db, { state: project.state, utility: project.utility }, { stage: b.stage, meaning: b.meaning, note: b.note, verifiedBy });
  if (!r.saved) throw new HttpError(r.reason.startsWith("No filing record") ? 409 : 400, r.reason);
  addAuditLog(db, projectId, "human", verifiedBy, "utility_filing.stage_meaning_recorded", { utility: project.utility, state: project.state, stage: r.record?.stage, meaning: b.meaning });
  res.json({ record: r.record });
});
app.delete("/api/projects/:id/utility-filing/stage-meanings", (req, res) => {
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId);
  const b = validate(utilityStageMeaningWithdrawSchema, req.body);
  const verifiedBy = namedPersonDecider(req, "decidedBy",
    "Sign in to withdraw what a utility's stage means.",
    "Name the person withdrawing it.");
  const r = withdrawUtilityStageMeaning(db, { state: project.state, utility: project.utility }, b.stage);
  if (!r.withdrawn) throw new HttpError(404, "No recorded meaning for that stage at this utility.");
  addAuditLog(db, projectId, "human", verifiedBy, "utility_filing.stage_meaning_withdrawn", { utility: project.utility, state: project.state, stage: b.stage });
  res.json({ withdrawn: true });
});
app.delete("/api/projects/:id/utility-filing/storage-modes", (req, res) => {
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId);
  const verifiedBy = namedPersonDecider(req, "decidedBy",
    "Sign in to withdraw a utility's storage-mode rule.",
    "Name the person withdrawing it.");
  // Every job the record dropped a track on, read BEFORE the record goes (its stamp names the utility).
  const dropped = projectsDroppedFor(db, project.state, project.utility);
  clearUtilityStorageModes(db, { state: project.state, utility: project.utility });
  addAuditLog(db, projectId, "human", verifiedBy, "utility_filing.storage_modes_withdrawn", { utility: project.utility, state: project.state });
  // The utility track comes back on each of them now (draft 10), not at some later QC run. System
  // work, like the scheduler's: the record is shared knowledge, so its jobs may sit in any org, and
  // nothing about them — not even how many — reaches this response or this job's audit (rule 6).
  for (const id of new Set([projectId, ...dropped])) {
    try { runQcForProject(db, id); } catch { /* one job's QC failing never stops the others */ }
  }
  res.json({ record: null });
});

// PUT THE UTILITY TRACK BACK ON THIS JOB (draft 10; nemTrackDrop.ts). A person's storage record dropped
// the track; a NAMED PERSON can keep it on this one job (keep: true) — the customer wants the
// application anyway, the job differs from the page — or let the record drop it again (keep: false).
// Under /api/projects/:id, so it inherits the tenancy guard (rule 6). QC re-runs and writes the stamp;
// the response is the job as it now stands.
app.put("/api/projects/:id/utility-track/keep", (req, res) => {
  const projectId = String(req.params.id);
  getProjectDetail(db, projectId);
  const b = validate(nemTrackKeepSchema, req.body);
  const decidedBy = namedPersonDecider(req, "decidedBy",
    "Sign in to change whether this job files a utility application.",
    "Name the person deciding: whether a job files its utility application is decided by a named person.");
  setNemTrackKept(db, projectId, b.keep, decidedBy);
  addAuditLog(db, projectId, "human", decidedBy, b.keep ? "utility_track.kept" : "utility_track.released", {});
  runQcForProject(db, projectId);
  res.json(getProjectDetail(db, projectId));
});

// WHAT THIS PROJECT'S UTILITY'S OWN APPLICATION ASKS FOR (review-audit draft 03; utilityRequirements.ts).
// Same tenancy and keying as the storage-mode routes above: shared knowledge on the utility's filing row,
// keyed by the project's own state + utility. A NAMED PERSON records each item with the page and its words
// (rule 3: lands 'verified'; a verified item may block when the job lacks it); DELETE withdraws the
// person's items (the shipped seed and any official reads stand). QC re-runs so the gate reads it.
// The panel's read (dashboard utility-requirements.js): every item the shipped seed and the utility's
// filing row carry, with its tier, source and words, and which one the gates read per kind. A read: no
// lookup runs, nothing is written.
app.get("/api/projects/:id/utility-filing/application-requirements", (req, res) => {
  const { project } = getProjectDetail(db, String(req.params.id));
  const utility = String(project.utility || "").trim();
  const view = utility ? utilityRequirementsView(db, project.state, utility) : { displayName: "", rowExists: false, items: [] };
  res.json({ state: project.state, utility: project.utility, ...view });
});
app.put("/api/projects/:id/utility-filing/application-requirements", (req, res) => {
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId);
  const b = validate(utilityApplicationRequirementsSchema, req.body);
  const verifiedBy = namedPersonDecider(req, "decidedBy",
    "Sign in to record a utility's application requirements.",
    "Name the person recording them: a utility's application requirements are recorded by a named person.");
  const r = recordUtilityApplicationRequirements(db, { state: project.state, utility: project.utility }, { requirements: b.requirements, verifiedBy, ...(b.mode ? { mode: b.mode } : {}) });
  if (!r.saved) throw new HttpError(r.reason.startsWith("No filing record") ? 409 : 400, r.reason);
  addAuditLog(db, projectId, "human", verifiedBy, "utility_filing.application_requirements_recorded", {
    utility: project.utility, state: project.state, keys: b.requirements.map((x) => x.key), sources: b.requirements.map((x) => x.sourceUrl), mode: b.mode ?? "replace",
  });
  runQcForProject(db, projectId);
  res.json({ requirements: r.requirements });
});
app.delete("/api/projects/:id/utility-filing/application-requirements", (req, res) => {
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId);
  const verifiedBy = namedPersonDecider(req, "decidedBy",
    "Sign in to withdraw a utility's application requirements.",
    "Name the person withdrawing them.");
  clearUtilityApplicationRequirements(db, { state: project.state, utility: project.utility });
  addAuditLog(db, projectId, "human", verifiedBy, "utility_filing.application_requirements_withdrawn", { utility: project.utility, state: project.state });
  runQcForProject(db, projectId);
  res.json({ requirements: null });
});

// WHAT THE JOB INSTALLS, SET BY A PERSON (#673; jobScope.ts). Under /api/projects/:id, so it
// inherits the tenancy guard (rule 6) and getProjectDetail 404s an unknown or out-of-scope project
// first. A NAMED PERSON (namedPersonDecider) sets pv / pv+storage / storage-added-to-existing-pv /
// storage-only, or clears it (null) so the plan set's evidence decides again. A storage scope never
// drops a PV row on a job whose fields name new modules (jobScope.deriveJobScope: the evidence
// wins, QC says so). QC re-runs at once so the rows match the scope.
app.put("/api/projects/:id/job-scope", (req, res) => {
  const projectId = String(req.params.id);
  getProjectDetail(db, projectId);
  const b = validate(jobScopeSchema, req.body);
  const setBy = namedPersonDecider(req, "decidedBy",
    "Sign in to set what this job installs.",
    "Name the person setting the job scope: it decides which equipment QC checks.");
  const before = personJobScope(db, projectId);
  setPersonJobScope(db, projectId, b.scope, setBy);
  addAuditLog(db, projectId, "human", setBy, b.scope ? "job_scope.set" : "job_scope.cleared", { from: before?.scope ?? null, to: b.scope });
  runQcForProject(db, projectId);
  res.json(getProjectDetail(db, projectId));
});

// THE EMAIL FILING CHANNEL (#667; filingEmail.ts). Under /api/projects/:id, so each inherits the
// tenancy guard (rule 6) and getProjectDetail 404s an unknown or out-of-scope project first. The
// record itself is SHARED knowledge (one authority's address serves every tenant), keyed by the
// project's own utility / track issuer — a body never names another authority.
//   GET     ?track=  the authority, its record, whether it is usable (and why not), the drafts/sends.
//   PUT     a NAMED PERSON records (verifies) the address, the authority's page and its words. Refused
//           unless usable (address verbatim in the words; government or the page's own domain).
//   DELETE  ?track=  a named person withdraws it: the track files on its portal again.
//   GET     .../drafts/:sendId/eml  the staged draft as an .eml for a person to send (rule 1: the
//           person sends it; automation sends only through the gate, in the staging run).
const filingEmailTrack = (raw: unknown): SubmittalTrackType => {
  const t = String(raw ?? "").trim();
  if (!SUBMITTAL_TRACK_TYPES.includes(t as SubmittalTrackType)) throw new HttpError(400, "Name the track (nem, building, electrical, combo, permit or mpu).");
  return t as SubmittalTrackType;
};
app.get("/api/projects/:id/filing-email", asyncHandler(async (req, res) => {
  const fe = await import("./filingEmail");
  const { project } = getProjectDetail(db, String(req.params.id));
  const track = filingEmailTrack(req.query.track);
  const authority = fe.authorityForTrack(project, track);
  const record = authority ? fe.readFilingEmail(db, authority).record : null;
  const problems = record ? fe.filingEmailRecordProblems(record) : [];
  res.json({ track, authority, record, usable: Boolean(record) && problems.length === 0, problems, sends: fe.listFilingEmailSends(db, project.id, track) });
}));
app.put("/api/projects/:id/filing-email", asyncHandler(async (req, res) => {
  const fe = await import("./filingEmail");
  const { isConfirmingPerson } = await import("./feeConfirm");
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId);
  const track = filingEmailTrack(req.body?.track);
  // Named BEFORE anything is written: no name (auth off) is a 400 that records nothing.
  const verifiedBy = namedPersonDecider(req, "verifiedBy",
    "Sign in to verify an authority's filing email.",
    "Name the person verifying: an authority's filing email is verified by a named person.", isConfirmingPerson);
  const authority = fe.authorityForTrack(project, track);
  if (!authority) throw new HttpError(400, track === "nem" ? "The project names no utility." : "The project names no AHJ for this track.");
  const r = fe.setFilingEmail(db, authority, { address: String(req.body?.address ?? ""), sourceUrl: String(req.body?.sourceUrl ?? ""), quote: String(req.body?.quote ?? "") }, verifiedBy);
  if (!r.saved) throw new HttpError(r.problems.length ? 400 : 409, r.reason, { problems: r.problems });
  addAuditLog(db, projectId, "human", verifiedBy, "filing_email.verified", { track, authority: authority.name, kind: authority.kind, address: r.record?.address, sourceUrl: r.record?.sourceUrl });
  res.json({ track, authority, record: r.record, usable: true, problems: [] });
}));
app.delete("/api/projects/:id/filing-email", asyncHandler(async (req, res) => {
  const fe = await import("./filingEmail");
  const { isConfirmingPerson } = await import("./feeConfirm");
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId);
  const track = filingEmailTrack(req.query.track ?? req.body?.track);
  const by = namedPersonDecider(req, "verifiedBy",
    "Sign in to withdraw an authority's filing email.",
    "Name the person withdrawing an authority's filing email.", isConfirmingPerson);
  const authority = fe.authorityForTrack(project, track);
  if (!authority || !fe.clearFilingEmail(db, authority)) throw new HttpError(404, "No filing email is on file for this track's authority.");
  addAuditLog(db, projectId, "human", by, "filing_email.withdrawn", { track, authority: authority.name, kind: authority.kind });
  res.json({ track, authority, record: null, usable: false });
}));
// AGENCY FOLLOW-UPS (owner 2026-12-04): a status-check email to the agency when a review runs past
// its expected time (reviewFollowups.ts). Not a filing and never a status change.
//   GET    /api/review-followups  every filing in review for the caller's org and where its follow-up
//          stands. A read. A new top-level path: tenant-scoped (reqOrgFilter), declared in routeScope.test.
//   PUT    .../review-followups/contact  a NAMED PERSON verifies where the track's agency answers status
//          questions (address in the words of the agency's own page). The only writer of that address.
//   DELETE .../review-followups/contact?track=  a named person withdraws it.
//   POST   .../review-followups/send  a named person sends the follow-up that is DUE now: every rule
//          the automatic send keeps still holds (verified address, client switch, one per interval).
app.get("/api/review-followups", asyncHandler(async (req, res) => {
  const { reviewFollowupQueue, followupAutoSendOn, followupGraceDays, followupIntervalDays, followupMaxPerFiling } = await import("./reviewFollowups");
  const { smtpConfigured } = await import("./clientNotifier");
  res.json({
    items: reviewFollowupQueue(db, reqOrgFilter(db, req)),
    settings: { autoSend: followupAutoSendOn(), smtp: smtpConfigured(), graceDays: followupGraceDays(), intervalDays: followupIntervalDays(), maxPerFiling: followupMaxPerFiling() },
  });
}));
app.put("/api/projects/:id/review-followups/contact", asyncHandler(async (req, res) => {
  const fe = await import("./filingEmail");
  const rf = await import("./reviewFollowups");
  const { isConfirmingPerson } = await import("./feeConfirm");
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId);
  const track = filingEmailTrack(req.body?.track);
  const verifiedBy = namedPersonDecider(req, "verifiedBy",
    "Sign in to verify an agency's status address.",
    "Name the person verifying: an agency's status address is verified by a named person.", isConfirmingPerson);
  const authority = fe.authorityForTrack(project, track);
  if (!authority) throw new HttpError(400, track === "nem" ? "The project names no utility." : "The project names no AHJ for this track.");
  const r = rf.setFollowupContact(db, authority, { address: String(req.body?.address ?? ""), sourceUrl: String(req.body?.sourceUrl ?? ""), quote: String(req.body?.quote ?? "") }, verifiedBy);
  if (!r.saved) throw new HttpError(400, r.reason, { problems: r.problems });
  addAuditLog(db, projectId, "human", verifiedBy, "review_followup.contact_verified", { track, authority: authority.name, kind: authority.kind, address: r.record?.address, sourceUrl: r.record?.sourceUrl });
  res.json({ track, authority, record: r.record });
}));
app.delete("/api/projects/:id/review-followups/contact", asyncHandler(async (req, res) => {
  const fe = await import("./filingEmail");
  const rf = await import("./reviewFollowups");
  const { isConfirmingPerson } = await import("./feeConfirm");
  const projectId = String(req.params.id);
  const { project } = getProjectDetail(db, projectId);
  const track = filingEmailTrack(req.query.track ?? req.body?.track);
  const by = namedPersonDecider(req, "verifiedBy",
    "Sign in to withdraw an agency's status address.",
    "Name the person withdrawing an agency's status address.", isConfirmingPerson);
  const authority = fe.authorityForTrack(project, track);
  if (!authority || !rf.clearFollowupContact(db, authority)) throw new HttpError(404, "No status address is on file for this track's agency.");
  addAuditLog(db, projectId, "human", by, "review_followup.contact_withdrawn", { track, authority: authority.name, kind: authority.kind });
  res.json({ track, authority, record: null });
}));
app.post("/api/projects/:id/review-followups/send", asyncHandler(async (req, res) => {
  const rf = await import("./reviewFollowups");
  const { isConfirmingPerson } = await import("./feeConfirm");
  const projectId = String(req.params.id);
  getProjectDetail(db, projectId);
  const track = filingEmailTrack(req.body?.track);
  const by = namedPersonDecider(req, "decidedBy",
    "Sign in to send an agency follow-up.",
    "Name the person sending: an agency follow-up is sent by a named person.", isConfirmingPerson);
  const r = await rf.sendReviewFollowup(db, projectId, track, { by: { kind: "person", name: by } });
  if (r.status === "refused") throw new HttpError(409, r.reason);
  res.status(r.sent ? 200 : 502).json(r);
}));
app.get("/api/projects/:id/filing-email/drafts/:sendId/eml", asyncHandler(async (req, res) => {
  const fe = await import("./filingEmail");
  const { project } = getProjectDetail(db, String(req.params.id));
  const eml = await fe.filingEmailDraftEml(db, project, String(req.params.sendId));
  addAuditLog(db, project.id, "human", String(currentUser(db, req)?.email || "dashboard"), "filing_email.draft_downloaded", { sendId: String(req.params.sendId) });
  res.setHeader("Content-Type", "message/rfc822");
  res.setHeader("Content-Disposition", `attachment; filename="${eml.filename.replace(/[^a-z0-9._-]/gi, "_")}"`);
  res.send(eml.content);
}));

// THE MANUAL WRITER. The body is passed through as recordPermitStatusCheck's input, so
// `targetId`, `source`, `rawStatusText`, `applicationNumber`, `permitNumber` AND `track` are all
// body fields. `track` carries NO authority: it only words the classification of a reading that
// has no target. What may write a track status (nem_approved / ready_for_issue / issued /
// approved) is decided by provenance — permitMonitor.readingMayFinishTrack: a manual or portal
// reading against an ACTIVE target whose own kind is the outcome's track. A body that names a
// track and no target, or a `source` of "email", gets a needs_human_review row and a human-review
// item, never a status. (A re-check offered by the stale panel below is exactly the trusted shape:
// targetId + source public_url / manual.)
app.post("/api/projects/:id/permit-checks", asyncHandler(async (req, res) => {
  // The notice date through the same gate as the corrections route (#137): an unparseable one is a
  // 400 — passed through, a garbage value would silently become no date at all — and an accepted
  // one reaches the stamp in one shape (ISO), whatever form the caller wrote it in.
  const body = req.body || {};
  // A check that read nothing on a target with a known status records nothing (shouldSkipEmptyRead,
  // #412): 200, not 201, and `unreadable` carries the sentence the dashboard shows.
  const result = await recordPermitStatusCheck(db, String(req.params.id), { ...body, noticedAt: requestNoticedAt(body.noticedAt) });
  res.status(result.unreadable ? 200 : 201).json(result);
}));

// WHICH OF THIS PROJECT'S STORED READINGS TODAY'S RULES WOULD CHANGE — and how to get a real one.
//
// The monitor's rules move. When they do, every row already in permit_status_checks keeps the
// verdict the OLD rules gave it, and the client page reads stored rows: Coos Bay's stalled
// structural permits were reclassified as "the city is waiting on us" one hour after the last
// check ran, so the customer-facing page went on saying "In review by the jurisdiction" about a
// permit nobody was reviewing. A classifier fix that never reaches the stored rows is invisible.
//
// NOTHING IS REWRITTEN HERE, and this route is deliberately a GET. permit_status_checks is an
// audit trail — email_project_matches.status_check_id is a foreign key into it and correction_id /
// reviewed_by_ahj feed other logic — so rewriting a row would change what we believed at the time.
// The cure is a NEW row from a REAL check, which is the existing POST directly above; each entry
// below carries the exact call that produces one, and `hasPortalUrl` says whether that call can
// fetch anything or will honestly come back with "no status text".
//
// Scope: under /api/projects/:id, so it inherits the tenancy guard (CLAUDE.md rule 6) — no new
// top-level path. getProjectDetail 404s an unknown project before anything is read.
//
// WHO CALLS IT: frontend/dashboard.js — loadStaleReadings() on every project open (in
// selectProject's allSettled batch) and again after recordPermitStatus(), rendered by
// renderPermitMonitor() as the "Readings today's rules would change" panel with a re-check
// control per row. It shipped once with no caller at all, which is the same defect as the bug it
// was written to fix: a classifier correction nobody can act on. If the panel is ever removed,
// remove this route with it rather than leaving it orphaned again.
//
// `checked` is the third answer. scanStaleStatusClassifications never throws; when the pass itself
// fails it returns checked:false with an empty list, and an empty list that means "we could not
// tell" must not reach the operator looking identical to "nothing is stale" — the dashboard prints
// the difference. This is the ONE surface that can say it: the customer pages render a boolean.
app.get("/api/projects/:id/permit-checks/stale", (req, res) => {
  const projectId = String(req.params.id);
  getProjectDetail(db, projectId); // 404 if missing / out of scope
  const scan = scanStaleStatusClassifications(db, [projectId]);
  res.json({
    projectId,
    checked: scan.checked,
    staleReadings: scan.readings.map((s) => ({
      ...s,
      label: trackLabel(s.targetType, s.permitType),
      // The production path, named rather than described. `public_url` is the fetching source for
      // a target that has a portal URL; without one a re-check can only record what a human pastes.
      recheck: {
        method: "POST",
        path: `/api/projects/${projectId}/permit-checks`,
        body: { targetId: s.targetId, source: s.hasPortalUrl ? "public_url" : "manual" },
      },
    })),
  });
});

// A PERSON'S CLICK CHECKS NOW (#160): every active target of the kind, paced one portal host at a
// time, the caller's own org only (rule 6) — one result per filing, not "0 due". The 15-minute
// background sweep (scheduler.ts) stays due-only.
app.post("/api/permit-monitor/run", asyncHandler(async (req, res) => {
  const targetType = req.body?.targetType || "all";
  if (!["permit", "nem", "all"].includes(targetType)) throw new HttpError(400, "targetType must be permit, nem or all.");
  res.json(await runPermitChecksNow(db, targetType, reqOrgFilter(db, req)));
}));

app.post("/api/nem-monitor/run", asyncHandler(async (req, res) => {
  res.json(await runPermitChecksNow(db, "nem", reqOrgFilter(db, req)));
}));

// Users
app.get("/api/users", (req, res) => { res.json(listUsers(db, reqOrgFilter(db, req))); });
app.post("/api/users", (req, res) => {
  if (!req.body?.name || !req.body?.email) throw new HttpError(400, "name and email are required.");
  res.status(201).json(createUser(db, { ...req.body, orgId: requestOrg(db, req).id }));
});
app.put("/api/users/:id", (req, res) => {
  // The actor is the SESSION identity, never anything from the body — updateUser uses
  // it to decide whether a role change is allowed at all.
  const user = currentUser(db, req);
  const actor = user ? { id: user.id, role: user.role, orgId: user.orgId } : null;
  res.json(updateUser(db, req.params.id, req.body || {}, actor));
});
app.get("/api/users/workload", (req, res) => { res.json(getUserWorkload(db, reqOrgFilter(db, req))); });
// WHO HOLDS A JOB (#432, #435). `take: true` gives it to the signed-in person ("take this job");
// otherwise `userId` (null/empty = nobody). Taking over someone else's job is never refused (owner,
// 2026-12-03: "You can just switch jobs"): it is recorded as project.taken_over with both names, and
// the reply says whose job it was so the page can show it.
app.post("/api/projects/:id/assign", (req, res) => {
  const me = AUTH_ENABLED ? currentUser(db, req) : null;
  let assignee: string | null;
  if (req.body?.take === true) {
    if (!me) throw new HttpError(400, "Sign in to take a job: \"take this job\" gives it to the signed-in person.");
    assignee = me.id;
  } else {
    assignee = req.body?.userId ? String(req.body.userId) : null;
  }
  const [change] = assignJobs(db, [String(req.params.id)], assignee, requestOrg(db, req).id,
    staffActorName(req, undefined, "dashboard"), req.body?.take === true ? "take" : "picker");
  res.json({ ok: true, change });
});
// BULK ASSIGN (#432): several jobs to one person (or nobody) in one act, one audit row per job that
// changed. Not under the /api/projects/:id guard's reach (no :id): assignJobs checks EVERY id
// against the caller's org before writing, and one outside it is a 404 that writes nothing (rule 6).
app.post("/api/projects/bulk-assign", (req, res) => {
  const me = AUTH_ENABLED ? currentUser(db, req) : null;
  const take = req.body?.take === true;
  if (take && !me) throw new HttpError(400, "Sign in to take jobs.");
  const assignee = take ? me!.id : (req.body?.userId ? String(req.body.userId) : null);
  const changes = assignJobs(db, req.body?.projectIds, assignee, requestOrg(db, req).id, staffActorName(req, undefined, "dashboard"), "bulk");
  res.json({ ok: true, changed: changes.filter((c) => c.kind !== "unchanged").length, changes });
});

// Customers / leads
app.get("/api/customers", (req, res) => {
  res.json(listCustomers(db, { stage: req.query.stage ? String(req.query.stage) : undefined, search: req.query.search ? String(req.query.search) : undefined, orgId: reqOrgFilter(db, req) }));
});
app.get("/api/customers/:id", (req, res) => {
  const customer = getCustomer(db, req.params.id);
  if (!customer) throw new HttpError(404, "Customer not found.");
  res.json(customer);
});
app.post("/api/customers", (req, res) => {
  if (!req.body?.name && !req.body?.email && !req.body?.phone) throw new HttpError(400, "A name, email, or phone is required.");
  res.status(201).json(createCustomer(db, req.body || {}, requestScope(db, req).orgId));
});
app.put("/api/customers/:id", (req, res) => {
  res.json(updateCustomer(db, req.params.id, req.body || {}));
});
app.delete("/api/customers/:id", (req, res) => {
  deleteCustomer(db, req.params.id);
  res.json({ ok: true });
});

// Communication log
app.get("/api/customers/:id/communications", (req, res) => {
  res.json(listCommunications(db, { customerId: req.params.id }));
});
app.get("/api/projects/:id/communications", (req, res) => {
  res.json(listCommunications(db, { projectId: req.params.id }));
});
app.post("/api/communications", (req, res) => {
  if (!req.body?.customerId && !req.body?.projectId) throw new HttpError(400, "customerId or projectId is required.");
  if (!req.body?.body && !req.body?.subject) throw new HttpError(400, "A subject or body is required.");
  // The subject id arrives in the BODY, so no path guard can cover this one — the
  // referenced project/customer has to be checked explicitly or a tenant could log a
  // communication against another company's job.
  const scope = requestScope(db, req);
  assertRefInScope(scope, "projects", req.body?.projectId, "Project");
  assertRefInScope(scope, "customers", req.body?.customerId, "Customer");
  res.status(201).json(addCommunication(db, { ...(req.body || {}), orgId: scope.orgId }));
});

// --- Project documents (upload / list / download / delete) -----------------
app.get("/api/projects/:id/documents", (req, res) => {
  res.json({ documents: listProjectDocuments(db, String(req.params.id)) });
});
app.post(
  "/api/projects/:id/documents",
  express.raw({ type: "*/*", limit: process.env.DOC_UPLOAD_LIMIT || "100mb" }),
  (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, "File body required.");
    const filename = String(req.query.filename || req.headers["x-filename"] || "upload.bin").trim();
    const docType = String(req.query.docType || req.headers["x-doc-type"] || "").trim();
    const contentType = String(req.headers["content-type"] || "application/octet-stream");
    const saved = saveProjectDocument(db, String(req.params.id), { filename, docType, contentType, buffer: req.body, source: "upload" });
    maybeResumeAutopilot(db, String(req.params.id), "a document was uploaded"); // may clear a missing-document blocker
    // A new document is new evidence for the LOCAL chain too — a project stalled at qc_passed
    // on a missing form re-checks itself instead of waiting for a click (guarded inside: only
    // chain-owned statuses do anything).
    try { enqueueStageSteps(db, String(req.params.id)); } catch { /* convenience, never the upload */ }
    res.status(201).json(saved);
  },
);
function storedFileIsPdf(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, "r");
    try {
      const head = Buffer.alloc(16);
      fs.readSync(fd, head, 0, head.length, 0);
      return sniffFileKind(head) === "pdf";
    } finally { fs.closeSync(fd); }
  } catch {
    return false;
  }
}
app.get("/api/projects/:id/documents/:docId", (req, res) => {
  const file = getProjectDocumentFile(db, String(req.params.id), String(req.params.docId));
  res.setHeader("Content-Type", file.contentType);
  // ?inline=1 opens a PDF in the browser's viewer (the structural-letter card links "#page=N"
  // into it, #198) — only a file whose BYTES are a PDF, never sniffed into anything else (an
  // uploaded HTML file labelled application/pdf stays a download). The default stays a download.
  let disposition = "attachment";
  if (req.query.inline === "1") {
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (file.contentType === "application/pdf" && storedFileIsPdf(file.path)) disposition = "inline";
  }
  res.setHeader("Content-Disposition", `${disposition}; filename="${file.filename.replace(/[^A-Za-z0-9._-]+/g, "_")}"`);
  res.sendFile(file.path);
});
// "THIS FILE IS THE PLAN SET" (#484): a person names the plan set among the job's documents, and
// that choice wins over the door's own typing (planSetChoice.namePlanSetDocument: the row is
// retyped, never copied). Under /api/projects/:id, so the project scope guard applies (rule 6).
app.post("/api/projects/:id/documents/:docId/plan-set", asyncHandler(async (req, res) => {
  const { namePlanSetDocument } = await import("./planSetChoice");
  const out = namePlanSetDocument(db, String(req.params.id), String(req.params.docId), staffActorName(req, undefined, "dashboard"));
  // The plan set changed: the local chain splits it, QC re-judges its document rows, and the plan
  // review can run (guarded inside: chain-owned statuses only).
  try { enqueueStageSteps(db, String(req.params.id)); } catch { /* convenience, never the choice */ }
  res.json(out);
}));
app.delete("/api/projects/:id/documents/:docId", (req, res) => {
  const out = deleteProjectDocument(db, String(req.params.id), String(req.params.docId));
  // A removal changes the documents QC judged, like an upload does — re-drive the chain so its
  // "every document is attached" row is re-judged (guarded inside: chain-owned statuses only).
  try { enqueueStageSteps(db, String(req.params.id)); } catch { /* convenience, never the delete */ }
  res.json(out);
});
// Split the plan set and assemble the upload package. SLD splitting is ONLY needed for
// utility NEM submittals and ProjectDox AHJ portals — standard Accela/EnerGov portals
// receive the full plan set PDF (no splitting needed for those).
// target: nem (utility NEM: meter photo + SLD + site plan + inverter spec) |
//         permit (ProjectDox AHJ: SLD + site plan + structural + specs + labels) |
//         all (everything, for debug). Defaults to nem.
app.post("/api/projects/:id/build-utility-package", asyncHandler(async (req, res) => {
  const target = String(req.query.target || req.body?.target || "nem");
  const pkg = await buildUtilityPackage(db, String(req.params.id), target);
  // New split documents are new evidence — re-drive the local chain so a project stalled on a
  // missing document (the submit gate names them) re-checks itself without a human click.
  try { enqueueStageSteps(db, String(req.params.id)); } catch { /* convenience, never the split */ }
  res.status(201).json(pkg);
}));

// Backups (manual trigger + list; a scheduled snapshot also runs automatically)
// Manual CEC equipment-list sync (weekly scheduler does this automatically).
app.post("/api/admin/cec-sync", asyncHandler(async (req, res) => {
  requireAdmin(req);
  res.json(await syncCecEquipment(db));
}));

app.post("/api/admin/backup", (req, res) => {
  requireAdmin(req);
  res.json(runBackup(db));
});
app.get("/api/admin/backups", (req, res) => {
  requireAdmin(req);
  res.json(listBackups());
});

// KPIs
app.get("/api/kpi", (req, res) => {
  const startDate = typeof req.query.startDate === "string" ? req.query.startDate : undefined;
  const endDate = typeof req.query.endDate === "string" ? req.query.endDate : undefined;
  res.json(getKpiReport(db, { startDate, endDate, orgId: reqOrgFilter(db, req) }));
});
// Job queue
app.get("/api/jobs", (req, res) => {
  res.json(listJobs(db, {
    status: req.query.status as string | undefined as any,
    jobType: req.query.jobType as string | undefined as any,
    limit: req.query.limit ? Number(req.query.limit) : 100,
    orgId: reqOrgFilter(db, req),
  }));
});
app.get("/api/jobs/:id", (req, res) => {
  const scope = requestScope(db, req);
  const job = getJob(db, req.params.id);
  if (!job) throw new HttpError(404, "Job not found.");
  assertInScope(scope, job.orgId, "Job");
  res.json(job);
});
app.post("/api/jobs", (req, res) => {
  const { jobType, payload, priority, assignedToUser, projectId, scheduledAt } = req.body || {};
  if (!jobType) throw new HttpError(400, "jobType is required.");
  if (!isPublicJobType(jobType)) throw new HttpError(400, "This jobType cannot be queued through /api/jobs.");
  const scope = requestScope(db, req);
  // A job naming another tenant's project would run against it as system, so the
  // reference is checked before the job is ever queued.
  assertRefInScope(scope, "projects", projectId, "Project");
  // FINAL-SUBMIT AUTHORITY NEVER RIDES THE GENERIC ROUTE (close M1-jobs). The job handler reads
  // autoSubmit / allowFinalSubmit from the payload and the run claims the approval whose id the
  // RUNNING job's payload names — so a body written here, carrying someone's live approval id
  // (GET /api/jobs returns payloads) at a higher priority, was a run that person never approved.
  // Approve & Submit enqueues through POST /api/projects/:id/prepare-submission, which mints the
  // approval for THIS request; through /api/jobs a staging run carries its track and nothing else.
  // A FOLDER SCAN IS CONFINED HERE TOO (#276): this door used to enqueue the body verbatim,
  // so a tenant could scan any server folder that /api/batch-import/scan refuses.
  let scanPayload: Record<string, unknown> | null = null;
  if (jobType === "folder_scan") {
    scanPayload = folderScanPayload(scope, payload || {});
    if (!scanPayload) throw new HttpError(404, `Folder not found: ${String(payload?.folderPath || "")}`);
  }
  const jobPayload = jobType === "prepare_submission"
    ? (typeof payload?.track === "string" && payload.track.trim() ? { track: payload.track.trim() } : {})
    : scanPayload || payload || {};
  res.status(201).json(enqueueJob(db, jobType, jobPayload, { priority, assignedToUser, projectId, scheduledAt, orgId: scope.orgId }));
});
// Batch folder scan — enqueues a background job to classify + import all PDFs in a folder
// ---------------------------------------------------------------------------
// AHJ form templates — store blank PDFs, extract field map, wipe raw bytes
// ---------------------------------------------------------------------------

// Upload a blank AHJ application PDF for storage in the moat
app.post(
  "/api/ahj-templates/upload",
  express.raw({ type: "application/pdf", limit: "50mb" }),
  asyncHandler(async (req, res) => {
    const ahjName = String(req.query.ahj || req.headers["x-ahj-name"] || "").trim();
    const state = String(req.query.state || req.headers["x-state"] || "").trim();
    const formType = String(req.query.formType || "permit_application").trim() || "permit_application";
    const filename = String(req.query.filename || req.headers["x-filename"] || "upload.pdf").trim();
    if (!ahjName) throw new HttpError(400, "ahj query param required.");
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, "PDF body required.");
    const bytes = new Uint8Array(req.body);

    // Map the blank form's fields to project data so it can be auto-filled for
    // every project under this AHJ. AcroForm fields are mapped directly; flat/
    // scanned PDFs fall back to vision-derived coordinate overlay.
    const { createLLMProvider } = await import("./llm");
    const llm = createLLMProvider();
    const formName = filename.replace(/\.pdf$/i, "") || `${ahjName} ${formType.replace(/_/g, " ")}`;
    let result;
    try {
      result = await acquireFromBytes(db, llm, { ahj: ahjName, state, formType, formName, bytes, sourceUrl: "" });
    } catch (err) {
      throw normalizeLlmError(err);
    }
    res.status(201).json({
      ahjName, state, formType,
      status: result.status,
      message: result.message,
      fieldCount: result.mappedFields || 0,
      fillable: result.status === "acquired",
    });
  }),
);

// --- Operator signatures (stored once, stamped onto permit forms) ---
app.get("/api/signatures", (req, res) => {
  res.json({ signatures: listSignatures(db, reqOrgFilter(db, req)) });
});

app.post(
  "/api/signatures",
  express.raw({ type: ["image/png", "image/jpeg"], limit: "5mb" }),
  asyncHandler(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, "PNG/JPEG image body required.");
    const role = String(req.query.role || "applicant").trim();
    const name = String(req.query.name || "").trim();
    const isDefault = String(req.query.default || "") === "1" || String(req.query.default || "") === "true";
    const mime = String(req.headers["content-type"] || "image/png");
    // A licence-holder signature (electrician, contractor) names its company; createSignature checks
    // that the company is one of THIS org's clients (404 otherwise) and ignores it for other roles.
    const clientId = String(req.query.clientId || "").trim();
    const view = await createSignature(db, { role, name, bytes: new Uint8Array(req.body), mime, isDefault, orgId: requestScope(db, req).orgId, clientId });
    res.status(201).json(view);
  }),
);

app.patch("/api/signatures/:id/default", (req, res) => {
  setDefaultSignature(db, String(req.params.id), requestScope(db, req).orgId);
  res.json({ ok: true });
});

app.delete("/api/signatures/:id", (req, res) => {
  deleteSignature(db, String(req.params.id), requestScope(db, req).orgId);
  res.json({ deleted: true });
});

app.get("/api/signatures/:id/image", (req, res) => {
  const img = getSignatureImage(db, String(req.params.id), reqOrgFilter(db, req));
  res.setHeader("Content-Type", img.mime);
  res.setHeader("Cache-Control", "private, max-age=300");
  res.send(img.bytes);
});

// --- Standalone form-filler tool (decoupled from projects/DB/LLM) ---------
// Upload any flat AHJ/utility form, place values by coordinate, download filled.
// DOCX is converted to PDF server-side (LibreOffice); overlay draw is server-side
// so the coordinate math is the unit-tested path.
app.post(
  "/api/tools/form-fill/convert",
  express.raw({ type: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/msword", "application/octet-stream"], limit: "50mb" }),
  asyncHandler(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, "DOCX body required.");
    const { convertDocxToPdf } = await import("./formFiller");
    let pdf: Uint8Array;
    try { pdf = await convertDocxToPdf(new Uint8Array(req.body)); }
    catch (err) { throw new HttpError(422, err instanceof Error ? err.message : "Conversion failed."); }
    res.type("application/pdf").send(Buffer.from(pdf));
  }),
);

app.post(
  "/api/tools/form-fill/inspect",
  express.raw({ type: "application/pdf", limit: "50mb" }),
  asyncHandler(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, "PDF body required.");
    const { inspectPdf, isPdf } = await import("./formFiller");
    if (!isPdf(req.body)) throw new HttpError(400, "Not a PDF.");
    res.json(await inspectPdf(new Uint8Array(req.body)));
  }),
);

// Batch fill: for each row {url, data}, fetch the blank (cached per URL — many
// rows share one AHJ form), auto-fill by field name, and return all filled PDFs
// zipped. Output stays FILLABLE (autoFillByFieldName sets values, never flattens).
app.post("/api/tools/form-fill/batch", express.json({ limit: "8mb" }), asyncHandler(async (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  if (!rows.length) throw new HttpError(400, "rows required.");
  if (rows.length > 200) throw new HttpError(400, "Max 200 rows per batch.");
  const { fetchPdfOutcome, FORM_FILL_TOOL_FETCH } = await import("./ahjFormAuto");
  const { autoFillByFieldName, listAcroFields, overlayText, isPdf } = await import("./formFiller");
  const { extractLabels, hasTextLayer, autoPlaceFromData } = await import("./formTextLayer");
  const AdmZip = (await import("adm-zip")).default;
  const zip = new AdmZip();
  // Fill a blank from data: AcroForm by field name, else text-layer overlay for
  // flat forms (e.g. the Jackson County refund). Returns filled bytes + how many
  // fields were populated.
  const fillOne = async (blank: Uint8Array, data: Record<string, string>): Promise<{ filled: Uint8Array; count: number }> => {
    if ((await listAcroFields(blank)).length > 0) {
      const { filled, matched, checked } = await autoFillByFieldName(blank, data);
      return { filled, count: matched.length + checked.length };
    }
    const items = await extractLabels(blank);
    if (hasTextLayer(items)) {
      const placements = autoPlaceFromData(items, data);
      return { filled: await overlayText(blank, placements), count: placements.length };
    }
    return { filled: blank, count: 0 };
  };
  // Optional single form used for every row that has no URL of its own (the
  // common case: load one AHJ form at the top, then batch-fill many rows).
  const sharedB64 = String(req.body?.sharedPdfBase64 || "");
  const shared = sharedB64 ? new Uint8Array(Buffer.from(sharedB64, "base64")) : null;
  const blankCache = new Map<string, { bytes: Uint8Array | null; privateTarget?: string; reason?: string }>();
  const results: Array<{ index: number; ok: boolean; filename?: string; matched?: number; error?: string }> = [];
  const usedNames = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] as { url?: string; data?: Record<string, string>; filename?: string };
    const url = String(row?.url || "").trim();
    const data = (row?.data && typeof row.data === "object") ? row.data : {};
    try {
      let blank: Uint8Array | null;
      if (/^https?:\/\//i.test(url)) {
        let got = blankCache.get(url);
        if (got === undefined) { got = await fetchPdfOutcome(url, FORM_FILL_TOOL_FETCH); blankCache.set(url, got); }
        // A refused address is the row's answer, said plainly — not "did not return a PDF".
        if (got.privateTarget) throw new Error(got.reason || "Refused: that URL points at a private address.");
        blank = got.bytes;
      } else {
        blank = shared; // no per-row URL → use the loaded form
      }
      if (!blank || !isPdf(blank)) throw new Error(shared ? "form URL did not return a PDF" : "no form URL and no loaded form");
      const { filled, count } = await fillOne(blank, data);
      let name = String(row.filename || data.permitNumber || `form-${i + 1}`).replace(/[^A-Za-z0-9._-]+/g, "_").replace(/\.pdf$/i, "");
      let unique = name; let n = 2; while (usedNames.has(unique)) unique = `${name}-${n++}`;
      usedNames.add(unique);
      zip.addFile(`${unique}.pdf`, Buffer.from(filled));
      results.push({ index: i, ok: true, filename: `${unique}.pdf`, matched: count });
    } catch (err) {
      results.push({ index: i, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }
  const okCount = results.filter((r) => r.ok).length;
  res.json({ total: rows.length, filled: okCount, results, zipBase64: okCount ? zip.toBuffer().toString("base64") : "" });
}));

// Fetch a blank form PDF from a direct URL (the operator has the link — e.g. from
// their tracking sheet). Server-side so it dodges browser CORS; validates it's a PDF.
app.post("/api/tools/form-fill/fetch", express.json({ limit: "1mb" }), asyncHandler(async (req, res) => {
  const url = String(req.body?.url || "").trim();
  if (!/^https?:\/\//i.test(url)) throw new HttpError(400, "A http(s) URL is required.");
  const { fetchPdfOutcome, FORM_FILL_TOOL_FETCH } = await import("./ahjFormAuto");
  const got = await fetchPdfOutcome(url, FORM_FILL_TOOL_FETCH);
  // A private/loopback/link-local target (or a redirect to one) is a bad request, not a fetch
  // that failed: 400, and nothing was sent there (issue #391).
  if (got.privateTarget) throw new HttpError(400, got.reason || "Refused: that URL points at a private address.");
  if (!got.bytes) throw new HttpError(422, `Could not fetch a PDF from that URL${got.reason ? `: ${got.reason}` : " (not reachable, or not a PDF)."}`);
  res.type("application/pdf").send(Buffer.from(got.bytes));
}));

// Look up an AHJ's form from its website (LLM web-search), then fetch the blank
// PDF — the "grab it from the AHJ site" path when you don't already have the URL.
app.post("/api/tools/form-fill/lookup", express.json({ limit: "1mb" }), asyncHandler(async (req, res) => {
  const ahj = String(req.body?.ahj || "").trim();
  const state = String(req.body?.state || "").trim();
  const formType = String(req.body?.formType || "").trim() || undefined;
  if (!ahj) throw new HttpError(400, "ahj is required.");
  const { createLLMProvider } = await import("./llm");
  const { fetchPdf, FORM_FILL_TOOL_FETCH } = await import("./ahjFormAuto");
  let research;
  try { research = await createLLMProvider().findAhjFormUrl({ ahj, state, formType }); }
  catch (err) { throw normalizeLlmError(err); }
  if (research.provider === "stub") throw new HttpError(422, "Form lookup needs an LLM (set ANTHROPIC_API_KEY). Paste the form URL instead.");
  // Try candidate URLs best-first; return the first that yields a real PDF.
  for (const url of research.candidateUrls || []) {
    const bytes = await fetchPdf(url, FORM_FILL_TOOL_FETCH);
    if (bytes) { res.json({ found: true, formName: research.formName, sourceUrl: url, pdfBase64: Buffer.from(bytes).toString("base64"), notes: research.notes }); return; }
  }
  // None were directly downloadable — hand back what we found so the operator can grab it.
  res.json({ found: false, formName: research.formName, candidateUrls: research.candidateUrls || [], formsPageUrl: research.formsPageUrl || "", notes: research.notes || "No directly-downloadable PDF found." });
}));

// Auto-fill from provided data: AcroForm forms are filled by field name (exact);
// flat forms with a text layer get label-anchored overlay placements returned for
// review; scanned forms fall back to manual placement.
app.post("/api/tools/form-fill/auto", express.json({ limit: "60mb" }), asyncHandler(async (req, res) => {
  const pdfBase64 = String(req.body?.pdfBase64 || "");
  const data = (req.body?.data && typeof req.body.data === "object") ? req.body.data as Record<string, string> : {};
  if (!pdfBase64) throw new HttpError(400, "pdfBase64 required.");
  const bytes = new Uint8Array(Buffer.from(pdfBase64, "base64"));
  const { isPdf, listAcroFields, autoFillByFieldName } = await import("./formFiller");
  if (!isPdf(bytes)) throw new HttpError(400, "pdfBase64 is not a PDF.");
  const acro = await listAcroFields(bytes);
  if (acro.length > 0) {
    const { filled, matched, fieldNames } = await autoFillByFieldName(bytes, data);
    res.json({ mode: "acroform", matched, fieldNames, filledBase64: Buffer.from(filled).toString("base64") });
    return;
  }
  const { extractLabels, hasTextLayer, autoPlaceFromData } = await import("./formTextLayer");
  const items = await extractLabels(bytes);
  if (hasTextLayer(items)) {
    res.json({ mode: "overlay", placements: autoPlaceFromData(items, data) });
    return;
  }
  res.json({ mode: "manual", placements: [], message: "This form has no fillable fields or text layer — place values manually." });
}));

// "Verify fill with vision" for the standalone tool (issue #428): the filled PDF, plus — for a
// flat form — the placements the auto-fill made ({page, label, text}); a fillable form's values
// and printed captions are read off the PDF itself. Opt-in, one vision call per page with a
// value, reports only (rule 4); labels only in the prompt and no page that prints a secret field
// (rule 2). Stateless like every other /api/tools/form-fill route: nothing is stored.
app.post("/api/tools/form-fill/verify", express.json({ limit: "60mb" }), asyncHandler(async (req, res) => {
  const pdfBase64 = String(req.body?.pdfBase64 || "");
  if (!pdfBase64) throw new HttpError(400, "pdfBase64 required.");
  const bytes = new Uint8Array(Buffer.from(pdfBase64, "base64"));
  const { isPdf } = await import("./formFiller");
  if (!isPdf(bytes)) throw new HttpError(400, "pdfBase64 is not a PDF.");
  const { intendedFromAcroForm, verifyFilledForm } = await import("./formFillVision");
  const given = Array.isArray(req.body?.placements) ? req.body.placements as Array<Record<string, unknown>> : [];
  const intended = given.length
    ? given.slice(0, 400).map((p) => ({ page: Number(p.page) || 0, label: String(p.label ?? ""), value: String(p.text ?? p.value ?? "") })).filter((r) => r.value.trim())
    : await intendedFromAcroForm(bytes);
  if (!intended.length) throw new HttpError(422, "Nothing to verify: auto-fill the form first.");
  const { createLLMProvider } = await import("./llm");
  try { res.json(await verifyFilledForm(createLLMProvider(), bytes, intended)); }
  catch (err) { throw normalizeLlmError(err); }
}));

app.post("/api/tools/form-fill/fill", express.json({ limit: "60mb" }), asyncHandler(async (req, res) => {
  const pdfBase64 = String(req.body?.pdfBase64 || "");
  const placements = Array.isArray(req.body?.placements) ? req.body.placements : [];
  if (!pdfBase64) throw new HttpError(400, "pdfBase64 required.");
  const bytes = new Uint8Array(Buffer.from(pdfBase64, "base64"));
  const { overlayText, isPdf } = await import("./formFiller");
  if (!isPdf(bytes)) throw new HttpError(400, "pdfBase64 is not a PDF.");
  const filled = await overlayText(bytes, placements);
  res.type("application/pdf").send(Buffer.from(filled));
}));

// Re-check every stored form's source link now and refresh any that changed.
// Runs automatically on a ~60-day schedule; this is the manual trigger.
app.post("/api/ahj-templates/refresh", asyncHandler(async (_req, res) => {
  const { refreshAhjFormTemplates } = await import("./ahjFormRefresh");
  const { createLLMProvider } = await import("./llm");
  res.json(await refreshAhjFormTemplates(db, createLLMProvider()));
}));

// List stored AHJ templates
app.get("/api/ahj-templates", (req, res) => {
  const state = req.query.state ? String(req.query.state) : null;
  // PROVENANCE TRAVELS WITH THE LISTING. An operator about to fill a stored
  // blank needs three facts the row used to keep to itself: where it came from,
  // what the document says about ITSELF, and whether that is old enough to
  // re-check. Coos County's electrical application says "Revised 12/23/2022"
  // and prints a fee table 1.70x below the adopted schedule — the staleness
  // flag is computed here, server-side, so no date parsing lands in the
  // browser and every surface agrees on what "stale" means.
  const cols = "id, ahj_name, state, form_type, original_filename, field_map, source_url, document_date, retrieved_at, fee_table_found, created_at";
  const rows = state
    ? db.query(`SELECT ${cols} FROM ahj_form_templates WHERE state = ? ORDER BY ahj_name`, [state])
    : db.query(`SELECT ${cols} FROM ahj_form_templates ORDER BY state, ahj_name`);
  res.json(rows.map((r) => {
    // The map the fill USES (ahjForms.effectiveStoredFieldMap): a built-in map for an exact blank
    // shows as such, never the stale copy stamped into the row.
    const effective = effectiveStoredFieldMap(r as { ahj_name: string; state: string; field_map: string; source_url?: string });
    // WHOSE DOCUMENT THE BLANK IS (official-source slice 5): read-time grade, the blob hashed against the
    // stamp taken at download. The mapping's own standing (fieldMap.verified) is untouched by it.
    const row = r as { id: string; ahj_name: string; state: string; field_map: string; source_url?: string; retrieved_at?: string };
    const stamped = parseJson<{ sourceHash?: string }>(String(row.field_map || "{}"), {});
    const blob = row.source_url ? db.get<{ pdf_blob: Buffer | null }>("SELECT pdf_blob FROM ahj_form_templates WHERE id = ?", [row.id])?.pdf_blob : null;
    const officialDocument = officialFormDocument(db, { state: row.state, ahj: row.ahj_name }, {
      sourceUrl: String(row.source_url || ""), retrievedAt: String(row.retrieved_at || ""), sourceHash: String(stamped.sourceHash || ""),
      bytes: blob ? new Uint8Array(blob) : null,
    });
    const mapping = effective.map.verified === true ? "person" : effective.builtInMap ? "built_in" : "unchecked";
    return {
      ...r,
      fieldMap: effective.map,
      builtInMap: effective.builtInMap,
      provenance: templateProvenance(r as Record<string, unknown>),
      officialDocument,
      officialDocumentWords: officialFormWords(officialDocument, mapping),
    };
  }));
});

// Re-map a stored template's fields from its stored blob (AcroForm first, then
// vision overlay) — used after a bad auto-map or to refresh the mapping. A
// HUMAN-VERIFIED map is never re-mapped (hard rule 3) — ahjFormAuto.remapStoredTemplate.
// A re-map re-reads bytes we already had, so the row's retrieved_at is kept.
app.post("/api/ahj-templates/:id/remap", asyncHandler(async (req, res) => {
  const { remapStoredTemplate } = await import("./ahjFormAuto");
  const { createLLMProvider } = await import("./llm");
  let result;
  try {
    result = await remapStoredTemplate(db, createLLMProvider(), String(req.params.id));
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw normalizeLlmError(err);
  }
  res.json(result);
}));

// Mark a stored form's mapping verified (or not) — gates real submit. The
// operator does this after previewing the filled PDF.
app.patch("/api/ahj-templates/:id/verify", (req, res) => {
  const verified = req.body?.verified !== false; // default true
  // A person verifies WHAT THEY PREVIEWED (ahjForms.setStoredTemplateVerified).
  if (!setStoredTemplateVerified(db, String(req.params.id), verified)) throw new HttpError(404, "Template not found.");
  res.json({ id: String(req.params.id), verified });
});

// SHARED cross-tenant knowledge: a template row (and any human-verified field map on
// it) serves EVERY tenant, so anything that destroys it — the row itself, or the PDF
// blob the map is useless without (fill needs pdf_blob; remap and download answer 410
// without it) — is admin-only, and a verified map needs the explicit ?force=1
// acknowledgement. Verified mapping work is the product's asset and must never vanish,
// or be made unusable, on a casual click (#393). One guard for both deletes.
function guardSharedTemplateDestruction(req: Request): void {
  requireAdmin(req);
  const row = db.get<{ id: string; field_map?: string }>("SELECT id, field_map FROM ahj_form_templates WHERE id = ?", [String(req.params.id)]);
  if (!row) throw new HttpError(404, "Template not found.");
  const map = parseJson<Record<string, unknown>>(String(row.field_map || "{}"), {});
  if (map.verified === true && String(req.query.force || "") !== "1") {
    throw new HttpError(409, "This template's field map is HUMAN-VERIFIED. Deleting it destroys that work for every tenant — retry with ?force=1 if you really mean it.");
  }
}

// Fully delete a stored template (blob + map).
app.delete("/api/ahj-templates/:id", (req, res) => {
  guardSharedTemplateDestruction(req);
  db.run("DELETE FROM ahj_form_templates WHERE id = ?", [String(req.params.id)]);
  res.json({ deleted: true });
});

// Wipe the raw PDF blob (keep moat data + field map for submission prep). Same guard
// as the full delete: without the blob the template cannot be filled for anyone.
app.delete("/api/ahj-templates/:id/blob", (req, res) => {
  guardSharedTemplateDestruction(req);
  db.run("UPDATE ahj_form_templates SET pdf_blob = NULL, updated_at = ? WHERE id = ?", [new Date().toISOString(), String(req.params.id)]);
  res.json({ wiped: true });
});

// Get the stored PDF blob for a template
app.get("/api/ahj-templates/:id/pdf", (req, res) => {
  const row = db.get<{ pdf_blob: Buffer | null; original_filename: string }>(
    "SELECT pdf_blob, original_filename FROM ahj_form_templates WHERE id = ?",
    [req.params.id],
  );
  if (!row) throw new HttpError(404, "Template not found.");
  if (!row.pdf_blob) throw new HttpError(410, "PDF blob has been wiped. Only field map is available.");
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${row.original_filename}"`);
  res.send(row.pdf_blob);
});

// A SERVER FOLDER IS NOT A TENANT'S TO NAME (#276). The scan job is stamped with the
// caller's org, so whatever folder it reads comes back through that org's job list:
// pointed at PROJECT_DOCS_DIR or another org's upload, it returned their document paths and
// homeowner-named filenames. folderScanPayload (batchZip.ts) is the one answer, shared with
// POST /api/jobs and re-checked by the worker. Refused is the SAME 404 as missing (rule 6).
app.post("/api/batch-import/scan", (req, res) => {
  const { folderPath } = req.body || {};
  if (!folderPath) throw new HttpError(400, "folderPath is required.");
  const scope = requestScope(db, req);
  const payload = folderScanPayload(scope, req.body || {});
  if (!payload) throw new HttpError(404, `Folder not found: ${folderPath}`);
  if (!fs.existsSync(folderPath)) throw new HttpError(404, `Folder not found: ${folderPath}`);
  if (!fs.statSync(folderPath).isDirectory()) throw new HttpError(400, "Path must be a directory.");
  const job = enqueueJob(db, "folder_scan", payload, { priority: 2, maxRetries: 1, orgId: scope.orgId });
  res.status(201).json(job);
});

// Upload a .zip of past-project PDFs: extract it server-side, then kick off the
// same folder scan against the extracted directory.
app.post(
  "/api/batch-import/upload-zip",
  express.raw({ type: "*/*", limit: process.env.BATCH_ZIP_LIMIT || "2gb" }),
  (req, res) => {
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      throw new HttpError(400, "Uploaded zip was empty or unreadable.");
    }
    const label = String(req.query.label || "batch");
    let extracted;
    try {
      extracted = extractZipToWorkdir(body, label, requestScope(db, req).orgId);
    } catch (err) {
      throw new HttpError(400, `Could not read that zip file. ${(err as Error).message || ""}`.trim());
    }
    if (extracted.pdfCount === 0) {
      throw new HttpError(400, `Zip extracted (${extracted.totalEntries} entries) but contained no PDF files.`);
    }
    // Through the same payload builder as /scan, so the job carries its `scanAs` marker. The
    // folder was just extracted under the caller's own root, so it always passes.
    const scanPayload = folderScanPayload(requestScope(db, req), {
      folderPath: extracted.folderPath,
      defaultState: req.query.defaultState ? String(req.query.defaultState) : undefined,
      defaultAhj: req.query.defaultAhj ? String(req.query.defaultAhj) : undefined,
      defaultUtility: req.query.defaultUtility ? String(req.query.defaultUtility) : undefined,
      useLlm: String(req.query.useLlm || "") === "true",
    });
    if (!scanPayload) throw new HttpError(404, "Folder not found.");
    const job = enqueueJob(
      db,
      "folder_scan",
      scanPayload,
      // The scan writes org-scoped historical-failure rows under the JOB's org, so the job
      // must carry the caller's — /scan above already did; this one fell back to the default.
      { priority: 2, maxRetries: 1, orgId: requestScope(db, req).orgId },
    );
    res.status(201).json({ ...job, extractedPdfCount: extracted.pdfCount, folderPath: extracted.folderPath });
  },
);

// BULK JOB-FOLDER DROP (#538): one zip (or, for the operator, a server folder) with one sub-folder
// per job becomes one project per folder, each through email intake's per-job pipeline
// (bulkJobDrop.ts). Two steps: upload/preview lists the job folders and queues nothing, so the person
// sees the count (one Parser-cost model read per folder) before starting. The org is the CHOSEN
// client's, never the archive's (rule 6): a client outside the caller's org is a 404, the zip lands
// under that org's root, and every folder job is stamped with it. No server path is returned.
app.post(
  "/api/batch-import/job-drop/upload",
  express.raw({ type: "*/*", limit: process.env.BATCH_ZIP_LIMIT || "2gb" }),
  asyncHandler(async (req, res) => {
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) throw new HttpError(400, "Uploaded zip was empty or unreadable.");
    const { previewUploadedDrop } = await import("./bulkJobDrop");
    res.status(201).json(previewUploadedDrop(db, requestScope(db, req), String(req.query.clientId || ""), body));
  }),
);
app.post("/api/batch-import/job-drop/preview", asyncHandler(async (req, res) => {
  const { previewFolderDrop } = await import("./bulkJobDrop");
  res.json(previewFolderDrop(db, requestScope(db, req), (req.body || {}).clientId, (req.body || {}).folderPath));
}));
app.post("/api/batch-import/job-drop/start", asyncHandler(async (req, res) => {
  const { startDrop } = await import("./bulkJobDrop");
  // The dropper owns the drop's jobs (#432, owner 2026-12-03): signed in, the person who starts it
  // is each new job's assignee unless the drop screen says "nobody" (assignTo) or names a colleague.
  // An API key or sign-in off has no person: nobody is assigned.
  const signedIn = AUTH_ENABLED ? currentUser(db, req) : null;
  res.status(201).json(startDrop(db, requestScope(db, req), req.body || {}, signedIn?.email || "operator",
    (orgId) => resolveDropAssignee(db, orgId, signedIn, (req.body || {}).assignTo)));
}));
app.get("/api/batch-import/job-drops", asyncHandler(async (req, res) => {
  const { listBulkDrops } = await import("./bulkJobDrop");
  res.json(listBulkDrops(db, reqOrgFilter(db, req)));
}));
// THE DOOR'S QUESTION, ANSWERED (#484): "this file is the plan set" for one folder of a drop. The
// folder is looked up among the caller's own org's folder jobs (another org's drop is a 404).
app.post("/api/batch-import/job-drop/plan-set", asyncHandler(async (req, res) => {
  const { nameDropPlanSet } = await import("./bulkJobDrop");
  res.json(nameDropPlanSet(db, requestScope(db, req), req.body || {}, staffActorName(req, undefined, "dashboard")));
}));

// Check folder scan job status + get full result. SCOPED to the caller's org: a folder_scan
// job's payload carries a server folderPath and its results name every scanned PDF's path, and
// /scan + /upload-zip stamp the caller's org on it. Without the orgId, listJobs fell back to the
// default org, so every tenant saw the default org's scans and never its own (#276).
app.get("/api/batch-import/jobs", (req, res) => {
  res.json(listJobs(db, { jobType: "folder_scan", limit: 20, orgId: reqOrgFilter(db, req) }));
});

// LLM-assisted parser extraction. The browser does the PDF text / OCR extraction
// (pdf.js + Tesseract) and posts the raw text here; Claude returns structured
// fields with confidences which the parser merges into the form. Account/meter
// numbers may be returned (the project record needs them to fill forms) but are
// never logged here.
app.post("/api/parser/llm-extract", asyncHandler(async (req, res) => {
  const planText = typeof req.body?.planText === "string" ? req.body.planText : "";
  const utilityBillText = typeof req.body?.utilityBillText === "string" ? req.body.utilityBillText : "";
  const meterText = typeof req.body?.meterText === "string" ? req.body.meterText : "";
  const structuralLetterText = typeof req.body?.structuralLetterText === "string" ? req.body.structuralLetterText : "";
  const defaultState = typeof req.body?.defaultState === "string" ? req.body.defaultState : undefined;
  if (!planText.trim() && !utilityBillText.trim() && !meterText.trim() && !structuralLetterText.trim()) {
    throw new HttpError(400, "Provide at least one of planText, utilityBillText, meterText, or structuralLetterText.");
  }
  const { createLLMProvider } = await import("./llm");
  const llm = createLLMProvider();
  try {
    // The supplements, the hybrid merge and the client suggestion live in parserExtraction.ts,
    // shared with email-in intake (#489) so the two doors read a plan set the same way.
    const { extractParserFields } = await import("./parserExtraction");
    const extraction = await extractParserFields(db, llm, {
      planText, utilityBillText, meterText, structuralLetterText, defaultState, planImageRead: req.body?.planImageRead,
    }, reqOrgFilter(db, req));
    res.json(extraction satisfies ParserExtractionResponse);
  } catch (err) {
    throw normalizeLlmError(err);
  }
}));

// IMAGE-ONLY PLAN SET (a scan with no text layer): the PDF itself is posted; its key sheets are
// chosen by content, rendered and read by vision, capped (scannedPlanSet.ts). A plan set WITH a
// text layer whose image-only pages (datasheets pasted in as pictures) hold fields the text cannot
// reach is read the same way, those pages only: mode "hybrid", which the parser page posts back to
// /api/parser/llm-extract as planImageRead so the text read stays authoritative. A text set with
// no image-only page is refused here (409) — the text path reads it. The response names every
// vision-read field.
app.post(
  "/api/parser/plan-scan-extract",
  express.raw({ type: ["application/pdf", "application/octet-stream"], limit: process.env.DOC_UPLOAD_LIMIT || "100mb" }),
  asyncHandler(async (req, res) => {
    const bytes = Buffer.isBuffer(req.body) ? new Uint8Array(req.body) : null;
    if (!bytes || bytes.length < 5 || Buffer.from(bytes.subarray(0, 5)).toString() !== "%PDF-") throw new HttpError(400, "Post the plan-set PDF as the request body (application/pdf).");
    const defaultState = typeof req.query.defaultState === "string" ? req.query.defaultState : undefined;
    const { createLLMProvider } = await import("./llm");
    const { readPlanSetImagePages } = await import("./parserExtraction");
    try {
      // ONE READ FOR EVERY DOOR (parserExtraction.readPlanSetImagePages): the unattended doors (email
      // intake, bulk drop) call the same function, so they read the image-only pages this page does.
      // It also keeps the server's own note of what this image read said about the AC disconnect,
      // keyed by these bytes and the caller's org (#135, planSetImageReads): the read's result goes
      // back to the parser page and returns on save as plain fields, which are never evidence by
      // themselves. A failed note never takes down the read; the job is then held exactly as before.
      const read = await readPlanSetImagePages(db, createLLMProvider(), bytes, { orgId: requestScope(db, req).orgId, defaultState });
      // Pages whose text is drawn as outlines (#696) are named even here: the text parser reads the
      // rest, those pages are read by nobody, and the parser review says so.
      if (read.mode === "text" || !read.extraction) throw new HttpError(409, `This plan set has a text layer (${read.textChars} characters over ${read.pageCount} page(s)) and no image-only page; the text parser reads it.`, read.outlinedPages?.length ? { outlinedTextPages: read.outlinedPages } : {});
      // Hybrid: the image pages' read goes back to the parser page, which merges it under the text
      // read (the text read resolves the client).
      if (read.mode === "hybrid") { res.json(read.extraction satisfies ParserExtractionResponse); return; }
      // A name read off an IMAGE is not in any text layer: it may suggest a client, never pre-select one.
      let clientResolution: ClientResolution | undefined;
      try {
        const { installerIdentityFromExtraction, resolveClientFromPlanSet } = await import("./clientMatch");
        clientResolution = resolveClientFromPlanSet(db, { ...installerIdentityFromExtraction(read.extraction.fields), companyNameInText: false }, reqOrgFilter(db, req));
      } catch { /* a resolution failure never takes down the read */ }
      res.json({ ...read.extraction, clientResolution } satisfies ParserExtractionResponse);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw normalizeLlmError(err);
    }
  }),
);

// Vision-based extraction from the actual document IMAGES (utility bill, meter
// photo). Far more accurate for account/meter numbers than in-browser OCR text.
// Account/meter values flow back to populate the project record but are never logged.
app.post("/api/parser/vision-extract", asyncHandler(async (req, res) => {
  const images = Array.isArray(req.body?.images) ? req.body.images : [];
  const cleaned = images
    .filter((i: unknown): i is { kind: string; base64: string; mimeType: string } =>
      Boolean(i) && typeof (i as { base64?: unknown }).base64 === "string")
    .map((i: { kind?: string; base64: string; mimeType?: string }) => ({
      kind: (["utility_bill", "meter_photo", "plan_page"].includes(String(i.kind)) ? i.kind : "utility_bill") as "utility_bill" | "meter_photo" | "plan_page",
      base64: i.base64,
      mimeType: (["image/png", "image/jpeg", "image/webp"].includes(String(i.mimeType)) ? i.mimeType : "image/jpeg") as "image/png" | "image/jpeg" | "image/webp",
    }))
    .slice(0, 4);
  if (!cleaned.length) throw new HttpError(400, "Provide at least one image with base64 data.");
  const defaultState = typeof req.body?.defaultState === "string" ? req.body.defaultState : undefined;
  const { createLLMProvider } = await import("./llm");
  const llm = createLLMProvider();
  try {
    const result = await llm.extractProjectFieldsFromImages({ images: cleaned, defaultState });
    res.json(result);
  } catch (err) {
    throw normalizeLlmError(err);
  }
}));

// --- Per-submission payment gate (the Payment screen at the start of the flow) ---
// Quote = real permit fees (portal-calculated actual > learned history > valuation
// estimate) + the client's service fee. Staging is blocked for per-submission
// clients until the track's payment is marked paid or waived. This bills the
// CLIENT — the AHJ/utility portal's own fee checkout is never automated.
app.get("/api/projects/:id/payment-quote", asyncHandler(async (req, res) => {
  const { buildPaymentQuote } = await import("./submissionFees");
  const detail = getProjectDetail(db, String(req.params.id));
  const { paidFeeReceiptsForProject } = await import("./feeReceipts");
  res.json({ quote: buildPaymentQuote(db, detail.project, String(req.query.track || "")),
    receipts: paidFeeReceiptsForProject(db, detail.project.id) });
}));

app.post("/api/projects/:id/payment/mark-paid", asyncHandler(async (req, res) => {
  const { markSubmissionPaid } = await import("./submissionFees");
  const detail = getProjectDetail(db, String(req.params.id));
  const quote = markSubmissionPaid(db, detail.project, String(req.body?.track || ""), {
    paymentReference: typeof req.body?.paymentReference === "string" ? req.body.paymentReference : "",
    actualPermitFeeUsd: req.body?.actualPermitFeeUsd,
  });
  const payActor = staffActorName(req, undefined, "operator");
  addAuditLog(db, detail.project.id, "human", payActor, "payment.marked_paid", {
    track: quote.track, totalUsd: quote.totalUsd, reference: quote.payment?.paymentReference || "",
  });
  if (req.body?.actualPermitFeeUsd != null && req.body?.actualPermitFeeUsd !== "") {
    (await import("./feeFloat")).afterFeeRecorded(db, detail.project, payActor);
  }
  maybeResumeAutopilot(db, detail.project.id, "a fee payment was recorded"); // clears the 402 gate
  res.json({ quote });
}));

app.post("/api/projects/:id/payment/waive", asyncHandler(async (req, res) => {
  const { waiveSubmissionPayment } = await import("./submissionFees");
  const detail = getProjectDetail(db, String(req.params.id));
  const quote = waiveSubmissionPayment(db, detail.project, String(req.body?.track || ""));
  addAuditLog(db, detail.project.id, "human", staffActorName(req, undefined, "operator"), "payment.waived", { track: quote.track });
  maybeResumeAutopilot(db, detail.project.id, "a fee was waived"); // clears the 402 gate
  res.json({ quote });
}));

// True-up: record the REAL portal-calculated fee (from the portal's fee/review
// screen) without marking paid — the quote total updates and the fee feeds the
// per-AHJ fee history for future quotes.
app.post("/api/projects/:id/payment/record-fee", asyncHandler(async (req, res) => {
  const { recordActualPermitFee } = await import("./submissionFees");
  const detail = getProjectDetail(db, String(req.params.id));
  const feeActor = staffActorName(req, undefined, "operator");
  const quote = recordActualPermitFee(db, detail.project, String(req.body?.track || ""), req.body?.actualPermitFeeUsd, "operator");
  addAuditLog(db, detail.project.id, "human", feeActor, "payment.fee_recorded", {
    track: quote.track, permitFeeUsd: quote.permitFeeUsd,
  });
  // A fee we paid goes on the job's own invoice now, due on receipt (owner 2026-11-13), as a draft.
  const jobInvoice = (await import("./feeFloat")).afterFeeRecorded(db, detail.project, feeActor);
  res.json({ quote, jobInvoice: jobInvoice ? { id: jobInvoice.id, number: jobInvoice.number, dueTotalUsd: jobInvoice.dueTotalUsd } : null });
}));

// FEE ACCURACY (#494) — what we quoted at filing beside what was paid, per AHJ/utility and track,
// flagging any jurisdiction whose quotes miss by more than ?thresholdPct (default 10, or
// FEE_ACCURACY_THRESHOLD_PCT). A new top-level path, so it is tenant-scoped here (reqOrgFilter)
// and declared in routeScope.test. Read-only: never writes "verified", never touches a schedule.
app.get("/api/fee-accuracy", asyncHandler(async (req, res) => {
  const { buildFeeAccuracyReport } = await import("./feeAccuracy");
  res.json(buildFeeAccuracyReport(db, reqOrgFilter(db, req), { thresholdPct: req.query.thresholdPct }));
}));

// THE FEE SHEET — "what does this job cost, and where did that number come from?"
//
// Both tracks in one answer: the amount, the schedule line it fell in, the published page it
// was read from, the confidence, how it is paid, and — explicitly — what is still unknown. A
// fee with no number is reported UNKNOWN and never as $0, because zero is an answer ("this
// utility charges nothing") and a customer gets invoiced off this screen.
//
// Distinct from /payment-quote above, which is the per-submission BILLING gate and is shown
// only to clients on per-submission billing. The fee sheet is the money FACTS, and every
// project has them regardless of how the client is invoiced.
//
// GET, and read-only in intent — but note `buildProjectFeeSheet` builds from fresh quotes and
// `buildPaymentQuote` persists a `submission_payments` row, which is the same write the
// payment screen has always made on load. `scripts/fee-sheet.ts` rolls that write back; this
// route deliberately does not, so the dashboard's two fee panels stay consistent with each
// other. Nothing here pays anything: the portal's own checkout is always a human's (rule 1).
app.get("/api/projects/:id/fee-sheet", asyncHandler(async (req, res) => {
  const { buildProjectFeeSheet } = await import("./submissionFees");
  const detail = getProjectDetail(db, String(req.params.id));
  res.json({ feeSheet: buildProjectFeeSheet(db, detail.project) });
}));

// ONE-CLICK CONFIRM (operator 2026-09-27: "there is no place to verify them"). A person marks
// the published schedule behind a researched fee line human-verified — the only dashboard door
// to "verified" on a fee (hard rule 3). WHO comes from the session when auth is on, never the
// body; with auth off it is the name the person typed, and a placeholder is refused
// (feeConfirm.isConfirmingPerson). Scoped by the /api/projects/:id guard.
app.post("/api/projects/:id/fee-sheet/confirm", asyncHandler(async (req, res) => {
  const { confirmPublishedFee, feeConfirmSeenFrom, isConfirmingPerson } = await import("./feeConfirm");
  const { buildProjectFeeSheet } = await import("./submissionFees");
  const detail = getProjectDetail(db, String(req.params.id));
  const user = currentUser(db, req);
  if (AUTH_ENABLED && !user) throw new HttpError(401, "Sign in to confirm a fee.");
  // A signed-in account whose display name is a role ("Admin", the seeded first login) is
  // recorded by its email, which names the person who holds it.
  const confirmedBy = AUTH_ENABLED
    ? String((user?.name && isConfirmingPerson(user.name) ? user.name : user?.email) || "").trim()
    : String(req.body?.confirmedBy || "").trim();
  // The confirming person's ORG is recorded with the verification: their name is that org's fact
  // and is shown only on its projects (every other tenant reads "human-verified" + the date).
  // WHAT THE PERSON SAW (feeUsd + the line's confirmRows) is verified only if it still stands —
  // 409 "the fee changed since you looked" otherwise; 400 when the body does not say.
  const outcome = confirmPublishedFee(db, detail.project, String(req.body?.track || ""), confirmedBy, requestScope(db, req).orgId, feeConfirmSeenFrom(req.body));
  addAuditLog(db, detail.project.id, "human", outcome.confirmedBy, "fee.schedule_confirmed", {
    track: outcome.track, verified: outcome.verified, alreadyVerified: outcome.alreadyVerified,
  });
  res.json({ outcome, feeSheet: buildProjectFeeSheet(db, detail.project) });
}));

// THE ENGINEER'S STRUCTURAL LETTER: A NAMED PERSON CONFIRMS IT (#198; owner ruling 2026-10-08).
// Text matching only suggests the candidate; this is the ONLY door that credits the letter and
// releases city.struct.stamped-engineering-missing (structuralLetter.ts). WHO comes from the
// session when auth is on, never the body; with auth off it is the name the person typed, and a
// placeholder is refused (feeConfirm.isConfirmingPerson). The body names the document (and page)
// the person looked at — it must be one of THIS project's `structural` documents, else 404. Under
// /api/projects/:id, so the tenant scope guard answers 404 for another org's project (rule 6).
function structuralLetterPerson(
  req: Request, typed: unknown, isConfirmingPerson: (n: string) => boolean, act: "confirm" | "withdraw",
): { name: string; userId: string } {
  const what = act === "confirm" ? "confirm the structural letter" : "withdraw the structural-letter confirmation";
  const user = currentUser(db, req);
  if (AUTH_ENABLED && !user) throw new HttpError(401, `Sign in to ${what}.`);
  // A signed-in account whose display name is a role ("Admin") is recorded by its email.
  const name = AUTH_ENABLED
    ? String((user?.name && isConfirmingPerson(user.name) ? user.name : user?.email) || "").trim()
    : String(typed || "").trim();
  if (!isConfirmingPerson(name)) throw new HttpError(400, `A named person must ${what} — type your name.`);
  return { name, userId: user?.id ?? "" };
}
app.post("/api/projects/:id/structural-letter/confirm", asyncHandler(async (req, res) => {
  const { isConfirmingPerson } = await import("./feeConfirm");
  const { confirmStructuralLetter, structuralLetterState } = await import("./structuralLetter");
  const detail = getProjectDetail(db, String(req.params.id));
  const who = structuralLetterPerson(req, req.body?.confirmedBy, isConfirmingPerson, "confirm");
  const confirmation = await confirmStructuralLetter(db, detail.project.id, {
    documentId: String(req.body?.documentId || ""), page: Number(req.body?.page || 0), confirmedBy: who.name, userId: who.userId,
  });
  res.json({ confirmation, structuralLetter: structuralLetterState(db, detail.project.id) });
}));
app.post("/api/projects/:id/structural-letter/withdraw", asyncHandler(async (req, res) => {
  const { isConfirmingPerson } = await import("./feeConfirm");
  const { withdrawStructuralLetterConfirmation, structuralLetterState } = await import("./structuralLetter");
  const detail = getProjectDetail(db, String(req.params.id));
  const who = structuralLetterPerson(req, req.body?.withdrawnBy ?? req.body?.confirmedBy, isConfirmingPerson, "withdraw");
  const outcome = withdrawStructuralLetterConfirmation(db, detail.project.id, who.name, who.userId);
  res.json({ outcome, structuralLetter: structuralLetterState(db, detail.project.id) });
}));

// A NAMED PERSON OVERRIDES ONE REVIEWER BLOCKER ON ONE PROJECT, WITH A REASON (#640; owner request
// 2026-11-09). The escape hatch past a reviewer blocker; defaults stay strict (reviewerOverrides.ts).
// Any signed-in account may (every role is staff: superadmin / admin / operator, auth.ts). WHO comes
// from the session when sign-in is on, never the body; with it off it is the typed name, and a
// placeholder is refused (feeConfirm.isConfirmingPerson) — the structuralLetterPerson rule, own
// wording. A non-empty reason is required. city.struct.stamped-engineering-missing (and its tile
// twin) is refused with 409 naming its own door (/structural-letter/confirm). The finding must be a blocker on the gate as
// it stands, else 409. Under /api/projects/:id, so the tenant scope guard answers 404 for another
// org's project (rule 6). The override is folded into the gate by reviewerGateReportFor alone.
function reviewerOverridePerson(
  req: Request, typed: unknown, isConfirmingPerson: (n: string) => boolean, act: "override" | "withdraw",
): { name: string; userId: string } {
  const what = act === "override" ? "override a reviewer blocker" : "withdraw a reviewer-blocker override";
  const user = currentUser(db, req);
  if (AUTH_ENABLED && !user) throw new HttpError(401, `Sign in to ${what}.`);
  // A signed-in account whose display name is a role ("Admin") is recorded by its email.
  const name = AUTH_ENABLED
    ? String((user?.name && isConfirmingPerson(user.name) ? user.name : user?.email) || "").trim()
    : String(typed || "").trim();
  if (!isConfirmingPerson(name)) throw new HttpError(400, `A named person must ${what} — type your name.`);
  return { name, userId: user?.id ?? "" };
}
app.post("/api/projects/:id/reviewer-blockers/:findingId/override", asyncHandler(async (req, res) => {
  const { isConfirmingPerson } = await import("./feeConfirm");
  const { overrideReviewerBlocker } = await import("./reviewerOverrides");
  const detail = getProjectDetail(db, String(req.params.id));
  const who = reviewerOverridePerson(req, req.body?.overriddenBy, isConfirmingPerson, "override");
  // Bound to what the person looked at: the page echoes the blocker's overrideSeenAs. Always passed
  // (as "" when absent), so the writer requires it from this route — 400 when missing, 409 when the
  // finding or the plan set changed since the page was drawn.
  const outcome = await overrideReviewerBlocker(db, detail.project.id, String(req.params.findingId), {
    reason: String(req.body?.reason ?? ""), by: who.name, userId: who.userId,
    seenAs: typeof req.body?.seenAs === "string" ? req.body.seenAs : "",
  });
  res.json({ outcome, reviewerReport: getReviewerReport(db, detail.project.id) });
}));
app.post("/api/projects/:id/reviewer-blockers/:findingId/withdraw", asyncHandler(async (req, res) => {
  const { isConfirmingPerson } = await import("./feeConfirm");
  const { withdrawReviewerBlockerOverride } = await import("./reviewerOverrides");
  const detail = getProjectDetail(db, String(req.params.id));
  const who = reviewerOverridePerson(req, req.body?.withdrawnBy ?? req.body?.overriddenBy, isConfirmingPerson, "withdraw");
  const outcome = withdrawReviewerBlockerOverride(db, detail.project.id, String(req.params.findingId), who.name, who.userId);
  res.json({ outcome, reviewerReport: getReviewerReport(db, detail.project.id) });
}));

// ---------------------------------------------------------------------------
// HUMAN-VERIFIED INFORMATION PAGES (#344, owner ruling 2026-10-15: option B). A learn the network
// backstop held at an information page (its Next held by rule 4b, nothing entered) records the page
// as a CANDIDATE on the project; a NAMED PERSON marks it "an information page — OK to advance", and
// the backstop then lets that exact page's ONE forward request through 4(b) on later runs
// (backend/src/infoPages.ts, shared/src/infoPagePass.ts). One verification relaxes rule 1's
// lockdown for every tenant on that page, so the decision routes are guarded three ways:
//   - SAME ORIGIN (critique [6]): JSON only; Sec-Fetch-Site same-origin or an Origin equal to this
//     server's own; with auth off (the live install: no login, 127.0.0.1), a Host of
//     127.0.0.1 / localhost:<port> — a DNS-rebinding page cannot pose as the dashboard.
//   - A NAMED PERSON: the session user when auth is on (a body name is ignored), else the typed
//     name; either must pass feeConfirm.isConfirmingPerson ("operator" / "admin" / "bot" are not
//     people) AND infoPages.isInfoPageDeciderName (Helm's review of #349: at least three letters,
//     never an agent's name — "Claude", "auto-learn", "system" …). A sibling of
//     structuralLetterPerson (whose texts stay untouched).
//   - WHO MAY (critique [7]): with auth on, verify and withdraw need ROLE_SUPERADMIN (the platform
//     operator); an org admin may dismiss its own project's candidate (requireAdmin + the scope guard).
// The project routes sit under /api/projects/:id (the scope guard answers 404 for another org's
// project, rule 6). /api/info-page-passes is shared knowledge (names and places only), justified in
// routeScope.test.ts.
// ---------------------------------------------------------------------------
function requireSameOriginMutation(req: Request): void {
  if (!/^application\/json\b/i.test(String(req.headers["content-type"] || ""))) throw new HttpError(415, "Send this decision as JSON.");
  const host = String(req.headers.host || "");
  const site = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  const origin = String(req.headers.origin || "");
  const sameOrigin = site === "same-origin" || (!!origin && !!host && (origin === `http://${host}` || origin === `https://${host}`));
  if (!sameOrigin) throw new HttpError(403, "This decision is taken only from the dashboard itself (same origin).");
  if (!AUTH_ENABLED && !new RegExp(`^(127\\.0\\.0\\.1|localhost|\\[::1\\]):${port}$`, "i").test(host)) {
    throw new HttpError(403, "With no login, this decision is taken only on this machine's own address (127.0.0.1 / localhost).");
  }
}
async function infoPagePerson(req: Request, typed: unknown, what: string): Promise<{ name: string; userId: string }> {
  const { isConfirmingPerson } = await import("./feeConfirm");
  const { isInfoPageDeciderName } = await import("./infoPages");
  const isPerson = (n: string): boolean => isConfirmingPerson(n) && isInfoPageDeciderName(n);
  const user = currentUser(db, req);
  if (AUTH_ENABLED && !user) throw new HttpError(401, `Sign in to ${what}.`);
  const name = AUTH_ENABLED
    ? String((user?.name && isPerson(user.name) ? user.name : user?.email) || "").trim()
    : String(typed || "").trim().slice(0, 120);
  if (!isPerson(name)) throw new HttpError(400, `A named person must ${what} — type your full name (at least three letters; an agent's or the product's own name is not a person).`);
  return { name, userId: user?.id ?? "" };
}
function requireSuperadminWhenSignedIn(req: Request, what: string): void {
  if (!AUTH_ENABLED) return;
  const user = currentUser(db, req);
  if (!user) throw new HttpError(401, `Sign in to ${what}.`);
  if (user.role !== ROLE_SUPERADMIN) throw new HttpError(403, `Only the platform operator (superadmin) may ${what}: one verification applies to every tenant.`);
}
const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const infoPageProjectId = (req: Request): string => {
  const pid = String(req.params.id);
  if (!db.get<{ id: string }>("SELECT id FROM projects WHERE id = ?", [pid])) throw new HttpError(404, "Project not found.");
  return pid;
};
const infoPageCandidateId = (req: Request): string => {
  const cid = String(req.params.cid || "");
  if (!UUIDISH.test(cid)) throw new HttpError(404, "Information page candidate not found.");
  return cid;
};
app.get("/api/projects/:id/info-page-candidates", asyncHandler(async (req, res) => {
  const { listInfoPageCandidates, listInfoPageProjectState, listInfoPageFilingWarnings } = await import("./infoPages");
  const pid = infoPageProjectId(req);
  // #344 round 3: filingWarnings — a pass this project used was withdrawn by an after-click incident
  // (the verified page may have filed for it).
  res.json({ candidates: listInfoPageCandidates(db, pid), projectState: listInfoPageProjectState(db, pid), filingWarnings: listInfoPageFilingWarnings(db, pid) });
}));
// "ALLOW ONCE MORE FOR THIS PROJECT" (#344 round 2): a pass admits at most once per project and side;
// after that the project's runs stop at the page as on main until a NAMED PERSON who checked the
// application on the portal allows it once more. It lifts rule 1's lockdown for one more request, so
// it is guarded exactly as verify is (same origin, superadmin when signed in, a named person).
app.post("/api/projects/:id/info-page-allow-once-more", asyncHandler(async (req, res) => {
  requireSameOriginMutation(req);
  requireSuperadminWhenSignedIn(req, "allow a verified information page once more");
  const { allowInfoPagePassOnceMore, listInfoPageCandidates, listInfoPageProjectState, listInfoPageFilingWarnings } = await import("./infoPages");
  const pid = infoPageProjectId(req);
  const scope = String(req.body?.scope || "");
  const who = await infoPagePerson(req, req.body?.allowedBy, "allow a verified information page once more");
  allowInfoPagePassOnceMore(db, pid, scope, { by: who.name, userId: who.userId });
  res.json({ candidates: listInfoPageCandidates(db, pid), projectState: listInfoPageProjectState(db, pid), filingWarnings: listInfoPageFilingWarnings(db, pid) });
}));
app.get("/api/projects/:id/info-page-candidates/:cid/screenshot", asyncHandler(async (req, res) => {
  const { infoPageCandidateScreenshot } = await import("./infoPages");
  const png = infoPageCandidateScreenshot(db, infoPageProjectId(req), infoPageCandidateId(req));
  if (!png) throw new HttpError(404, "No screenshot for this candidate.");
  res.setHeader("Content-Type", "image/png");
  res.setHeader("Cache-Control", "no-store");
  res.end(png);
}));
app.post("/api/projects/:id/info-page-candidates/:cid/verify", asyncHandler(async (req, res) => {
  requireSameOriginMutation(req);
  requireSuperadminWhenSignedIn(req, "verify an information page");
  const { verifyInfoPageCandidate, listInfoPageCandidates } = await import("./infoPages");
  const pid = infoPageProjectId(req);
  const cid = infoPageCandidateId(req);
  const identitySha256 = String(req.body?.identitySha256 || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(identitySha256)) throw new HttpError(400, "identitySha256 (the card's page identity) is required.");
  const who = await infoPagePerson(req, req.body?.verifiedBy, "verify an information page");
  const out = verifyInfoPageCandidate(db, pid, cid, { identitySha256, verifiedBy: who.name, userId: who.userId });
  res.json({ passId: out.passId, candidates: listInfoPageCandidates(db, pid) });
}));
app.post("/api/projects/:id/info-page-candidates/:cid/dismiss", asyncHandler(async (req, res) => {
  requireSameOriginMutation(req);
  requireAdmin(req);
  const { dismissInfoPageCandidate, listInfoPageCandidates } = await import("./infoPages");
  const pid = infoPageProjectId(req);
  const cid = infoPageCandidateId(req);
  const who = await infoPagePerson(req, req.body?.dismissedBy, "dismiss an information page candidate");
  dismissInfoPageCandidate(db, pid, cid, { dismissedBy: who.name, userId: who.userId });
  res.json({ candidates: listInfoPageCandidates(db, pid) });
}));
app.get("/api/info-page-passes", asyncHandler(async (req, res) => {
  const { listInfoPagePasses, listInfoPagePassFilingWarnings, listInfoPageAutoPasses } = await import("./infoPages");
  // #344 round 3: each pass an after-click incident withdrew, with the projects that used it NAMED
  // only inside the caller's own org (reqOrgFilter; null = the superadmin) — rule 6.
  // #279: autoPasses — the pages passed AUTOMATICALLY (nothing to send), listed beside the passes
  // people verified, always worded "passed automatically", never "verified by" (places and labels only).
  res.json({ passes: listInfoPagePasses(db), filingWarnings: listInfoPagePassFilingWarnings(db, reqOrgFilter(db, req)), autoPasses: listInfoPageAutoPasses(db) });
}));
// #279 — AN AUTOMATIC PASS IS WITHDRAWABLE: a named person switches automatic passing OFF for that
// page (every job's runs then hold it for a person), and only a named person re-enables it. Guarded
// as a withdrawal of a person's verification is (same origin, superadmin when signed in, a named
// person). The id is "auto:" + the page identity.
const infoPageAutoIdentity = (req: Request): string => {
  const m = /^auto:([0-9a-f]{64})$/.exec(String(req.params.autoId || ""));
  if (!m) throw new HttpError(404, "Automatically passed information page not found.");
  return m[1];
};
app.post("/api/info-page-passes/auto/:autoId/switch-off", asyncHandler(async (req, res) => {
  requireSameOriginMutation(req);
  requireSuperadminWhenSignedIn(req, "switch off an automatic information-page pass");
  const { switchInfoPageAutoPassOff, listInfoPageAutoPasses } = await import("./infoPages");
  const identity = infoPageAutoIdentity(req);
  const reason = String(req.body?.reason || "").trim();
  if (!reason || reason.length > 200) throw new HttpError(400, "A reason (up to 200 characters) is required to switch an automatic pass off.");
  const who = await infoPagePerson(req, req.body?.switchedOffBy, "switch off an automatic information-page pass");
  switchInfoPageAutoPassOff(db, identity, { actorType: "human", by: who.name, reason, userId: who.userId });
  res.json({ autoPasses: listInfoPageAutoPasses(db) });
}));
app.post("/api/info-page-passes/auto/:autoId/reenable", asyncHandler(async (req, res) => {
  requireSameOriginMutation(req);
  requireSuperadminWhenSignedIn(req, "re-enable an automatic information-page pass");
  const { reenableInfoPageAutoPass, listInfoPageAutoPasses } = await import("./infoPages");
  const identity = infoPageAutoIdentity(req);
  const who = await infoPagePerson(req, req.body?.reenabledBy, "re-enable an automatic information-page pass");
  reenableInfoPageAutoPass(db, identity, { by: who.name, userId: who.userId });
  res.json({ autoPasses: listInfoPageAutoPasses(db) });
}));
app.post("/api/info-page-passes/:passId/withdraw", asyncHandler(async (req, res) => {
  requireSameOriginMutation(req);
  requireSuperadminWhenSignedIn(req, "withdraw a verified information page");
  const { withdrawInfoPagePass, listInfoPagePasses } = await import("./infoPages");
  const passId = String(req.params.passId || "");
  if (!UUIDISH.test(passId)) throw new HttpError(404, "Verified information page not found.");
  const reason = String(req.body?.reason || "").trim();
  if (!reason || reason.length > 200) throw new HttpError(400, "A reason (up to 200 characters) is required to withdraw a verified page.");
  const who = await infoPagePerson(req, req.body?.withdrawnBy, "withdraw a verified information page");
  withdrawInfoPagePass(db, passId, { by: who.name, userId: who.userId, reason });
  res.json({ passes: listInfoPagePasses(db) });
}));

// READ THE PORTAL'S OWN FEE NOW (portalFeeReadings.readProjectPortalFees): every filed permit
// record's public page, its Fees section read and stored with provenance — what the weekly
// monitor sweep does, on request. READ-ONLY: a GET and a headless read that never clicks, so
// nothing is paid (hard rule 1). What it reads is the portal's number, labelled "read from the
// portal record", never "verified". Scoped by the /api/projects/:id guard.
app.post("/api/projects/:id/fee-sheet/read-portal", asyncHandler(async (req, res) => {
  const { readProjectPortalFees } = await import("./portalFeeReadings");
  const { buildProjectFeeSheet } = await import("./submissionFees");
  const detail = getProjectDetail(db, String(req.params.id));
  const results = await readProjectPortalFees(db, detail.project);
  addAuditLog(db, detail.project.id, "human", "dashboard", "fee.portal_read_requested", { results });
  res.json({ results, feeSheet: buildProjectFeeSheet(db, getProjectDetail(db, detail.project.id).project) });
}));

// What the assigned client owes for this project: fees we ADVANCED and re-bill, kept apart
// from our own service fee, because one is a pass-through and the other is revenue. Reads
// only — unlike the payment-quote route below it, asking for an invoice never creates a row.
app.get("/api/projects/:id/invoice", asyncHandler(async (req, res) => {
  const { buildProjectInvoice } = await import("./invoices");
  const { projectLedgerEntries } = await import("./clientInvoices");
  const detail = getProjectDetail(db, String(req.params.id));
  // ledger (#700): which of this project's lines are already on a client invoice, and which one.
  res.json({ invoice: buildProjectInvoice(db, detail.project), ledger: projectLedgerEntries(db, detail.project.id) });
}));

app.post("/api/projects/:id/prepare-submission", (req, res) => {
  // Optional track scopes staging to one filing (nem | building | electrical | combo);
  // omitted = the legacy combined stage.
  const projectId = String(req.params.id);
  const rawTrack = String(req.body?.track || "").trim();
  const track = SUBMITTAL_TRACK_TYPES.includes(rawTrack as SubmittalTrackType) ? (rawTrack as SubmittalTrackType) : undefined;
  // Hybrid: operator-approved auto-submit. Only honored backend-side when the resolved
  // recipe is trusted (auto_submit_enabled); otherwise it falls back to guided-manual.
  const autoSubmit = req.body?.autoSubmit === true || String(req.body?.autoSubmit) === "true";
  // Operator-delegated final submit — the CRM's "Submit" button for a hand-coded adapter.
  // Recorded in the audit trail BEFORE the run, with the approver's identity, exactly as
  // autopilot/approve does: a filing must always be attributable to a person.
  const allowFinalSubmit = req.body?.allowFinalSubmit === true || String(req.body?.allowFinalSubmit) === "true";
  // #436 RULING 5 (owner 2026-11-03): A TRACK ALREADY SUBMITTED AND TRACKED IS NEVER STAGED AGAIN — a
  // filing is on record for it (trackSubmittedAndTracked: main's duplicate guard, asked here too).
  // Refused HERE, before an approval is minted or a job enqueued (the card holds Stage with the same
  // reason, and the job asks the same predicate again). A number on the tracking card alone is NOT
  // this (PowerClerk numbers a draft), and neither is a staged draft awaiting approval: both run.
  // The trackless legacy stage keeps its own filed/staged refusals in the job.
  // A HELD OR FILED TRACK IS NEVER STAGED AGAIN (process review 2026-12-01): the one predicate
  // (trackStagingRefusal — a person's hold first, then a filing on record), asked before an approval is
  // minted. A trackless Stage covers every track, so any hold on the project refuses it here too.
  if (!track) {
    const held = trackFootprintHoldRefusal(db, projectId);
    if (held) throw new HttpError(409, held.sentence, trackStagingRefusalDetails(held));
  }
  if (track) {
    const { project } = getProjectDetail(db, projectId);
    assertTrackMayStage(db, projectId, track, requiredTracks(project));
    // #664: a utility a person verified as filing INSIDE the permit application has no NEM filing of
    // its own to stage — refused here, before an approval is minted (the job asks again).
    const withPermit = track === "nem" ? nemFiledWithPermit(db, project) : null;
    if (withPermit) throw new HttpError(409, withPermitStageSentence(withPermit, project.utility), { track, nemFiledWithPermit: true });
  }
  // APPROVE & SUBMIT: A NAMED PERSON APPROVES THIS RUN. The approval row is the only thing that
  // lets the run click the portal's final submit (repository.maySubmitAutomatically also needs
  // PORTAL_ALLOW_FINAL_SUBMIT=1, a complete recipe and its one flagged terminal submit). The
  // approver is the signed-in user when auth is on — never a body-supplied name then; with auth off
  // it is the name the dashboard sends, and "dashboard" (no name) is not a person: no approval is
  // recorded and the run stops at review like any other.
  // THE APPROVAL IS BOUND TO THIS REQUEST (trust skeptic M1): the job carries the flag AND the
  // approval's id only when this request minted one; a request that named nobody is enqueued as
  // an ordinary run (autoSubmit false) — it can never pick up an approval someone else minted.
  let approval: { id: string; approver: string } | null = null;
  if (autoSubmit || allowFinalSubmit) {
    const user = currentUser(db, req);
    if (AUTH_ENABLED && !user) throw new HttpError(401, "Sign in to approve a final submit.");
    const approverName = AUTH_ENABLED ? String(user?.name || user?.email || "").trim() : String(req.body?.approverName || "").trim();
    if (approverName) {
      // THE OPEN REVIEW ITEMS ARE ACKNOWLEDGED FIRST (review-audit draft 01). Each measured reviewer
      // warning and unverified form mapping this filing carries must have been ticked on the approval
      // sheet — with the content the server holds now, against the plan set on file — or no approval
      // is minted and nothing is enqueued. Adds a stop only: what is acknowledged is recorded with the
      // approval, and the run checks it again (automaticSubmitRefusals).
      const ack = approvalAcknowledgementRefusals(db, getProjectDetail(db, projectId).project, track ?? null, req.body?.acknowledgements);
      if (ack.problems.length) {
        addAuditLog(db, projectId, "human", approverName, "portal.final_submit_acknowledgement_missing", { track: track ?? "permit", problems: ack.problems });
        throw new HttpError(409,
          `Approve & auto-submit needs each open review item acknowledged on the approval sheet first: ${ack.problems.join("; ")}. Nothing was approved or started — reopen the approval sheet, read the items and tick each one.`,
          { acknowledgementsNeeded: true, problems: ack.problems });
      }
      approval = createRunApproval(db, { projectId, track: track ?? "permit", approver: approverName, approverUserId: user?.id ?? null, acknowledgements: ack.acknowledgements });
    } else {
      addAuditLog(db, projectId, "human", "dashboard", "portal.final_submit_not_approved", {
        track: track ?? "permit", reason: "no named approver — the run will stop at review",
      });
    }
  }
  // Staging runs OFF the request path as a background job: a live portal pass can take
  // many seconds (sometimes minutes), which would otherwise hang or time out the HTTP
  // request. Enqueue + kick the worker, return 202 with the jobId; the client polls
  // /api/jobs/:id and refetches the project once it's done. SSE still fires on completion.
  // APPROVE & REQUEST SIGNATURES (#308; owner ruling 2026-10-14 on #305): a named person approves
  // THIS run's click on the utility portal's Request Signatures (a DocuSign email to the homeowner).
  // Its own approval, bound to this request the same way (the id rides in the job payload and is
  // claimed by id); a request that names nobody records nothing and the run stops in front of it.
  // One approval per run: asking for a final submit and a signature request at once is refused.
  const requestSignatures = req.body?.requestSignatures === true || String(req.body?.requestSignatures) === "true";
  let signatureApproval: { id: string } | null = null;
  if (requestSignatures) {
    if (autoSubmit || allowFinalSubmit) throw new HttpError(400, "Approve the signature request and the final submit in separate runs: the homeowner signs in between.");
    const user = currentUser(db, req);
    if (AUTH_ENABLED && !user) throw new HttpError(401, "Sign in to approve a signature request.");
    const approverName = AUTH_ENABLED ? String(user?.name || user?.email || "").trim() : String(req.body?.approverName || "").trim();
    if (approverName) {
      signatureApproval = createSignatureRequestApproval(db, { projectId, track: track ?? "", approver: approverName, approverUserId: user?.id ?? null });
    } else {
      addAuditLog(db, projectId, "human", "dashboard", "portal.signature_request_not_approved", {
        track: track ?? null, reason: "no named approver — the run will stop in front of Request Signatures",
      });
    }
  }
  const job = enqueueJob(db, "prepare_submission", {
    ...finalSubmitJobPayload({ track, autoSubmit, allowFinalSubmit, approval }),
    ...(signatureApproval ? { signatureRequestApprovalId: signatureApproval.id } : {}),
  }, { projectId, priority: 7, maxRetries: 0 });
  // Who pressed Stage (an approval names its approver separately): with several staff on one server,
  // the job alone does not say whose run this is. A record only; it gates nothing.
  addAuditLog(db, projectId, "human", staffActorName(req, undefined, "dashboard"), "portal.stage_requested", { track: track ?? null, jobId: job.id });
  processNextJob(db)
    .then(() => {
      // Check the JOB first: a staging-gate 409 (QC/docs/CCB/permit-path/host conflict)
      // throws BEFORE any portal_run is recorded, so detail.portalRuns[0] is a STALE run
      // from an earlier stage — reading it here used to broadcast a generic (or even a
      // false-success) message while the real reason sat unseen in the job row.
      const finishedJob = getJob(db, job.id);
      if (finishedJob?.status === "failed") {
        const reason = (finishedJob.error || "Staging failed — see server log.").replace(/^(Http)?Error:\s*/i, "");
        logger.warn("prepare-submission", `staging blocked/failed: ${reason}`, { projectId });
        sseBroadcast({ type: "run_failed", projectId, message: `Staging failed: ${reason}` });
        return;
      }
      // processNextJob claims the single highest-priority pending job — under concurrent
      // load that may have been a DIFFERENT job (or the background worker already claimed
      // THIS one). If our job isn't done yet, do NOT read the project's newest portal run:
      // it belongs to an EARLIER stage and would broadcast a false success/failure. The
      // dashboard's /api/jobs poller reports this job when it actually finishes.
      if (finishedJob?.status !== "done") return;
      const detail = getProjectDetail(db, projectId);
      const run = detail.portalRuns?.[0];
      if (!run) return;
      if (run.status === "awaiting_payment") {
        // A FEE STOP (#576): the payment sentence (amount, portal, pay there) — never MFA wording.
        sseBroadcast({ type: "run_paused", projectId, message: run.errorMessage || "Payment needed on the portal. Pay there, then press We paid the portal on the track.", data: { pauseReason: "fee_payment" } });
      } else if (run.pauseReason === "mfa_captcha") {
        // There is no Resume button. The pause can come after a draft exists, so: check the portal first.
        sseBroadcast({ type: "run_paused", projectId, message: `Portal paused: ${pauseReasonLabel(run.pauseReason)}. Complete it in its window if that is still open; check the portal for a draft before staging this track again when someone can enter the code.`, data: { pauseReason: run.pauseReason } });
      } else if (run.status === "failed") {
        const why = run.errorMessage || "see the run log on the project for details";
        sseBroadcast({ type: "run_failed", projectId, message: `Portal run failed: ${why}` });
      } else if (run.status === "paused_for_human" && run.errorMessage) {
        // Any other pause (a stop before the review page, the kVA tier, a signer) says its own why.
        sseBroadcast({ type: "run_paused", projectId, message: `Portal run paused for you: ${run.errorMessage}`, data: { pauseReason: run.pauseReason } });
      } else if (run.status === "awaiting_human_submit" || run.status === "paused_for_human") {
        sseBroadcast({ type: "run_complete", projectId, message: "Portal staged — verify and submit manually." });
      }
    })
    .catch((err) => {
      const reason = err instanceof Error ? err.message : String(err);
      sseBroadcast({ type: "run_failed", projectId, message: `Staging failed: ${reason}` });
      logger.warn("prepare-submission", `staging error: ${reason}`, { projectId });
    });
  sseBroadcast({ type: "staging_started", projectId, message: "Staging started — preparing the portal application." });
  // SAY WHETHER AN APPROVAL WAS RECORDED (#422): with sign-in off a request that named nobody used
  // to stage silently to review after the dashboard promised the click. The answer is this
  // request's own: recorded only when THIS request minted an approval, with the name it carries.
  const finalSubmitApproval = autoSubmit || allowFinalSubmit
    ? { recorded: Boolean(approval), approver: approval ? approval.approver : null }
    : undefined;
  res.status(202).json({ jobId: job.id, state: getAutopilotState(db, projectId), ...(finalSubmitApproval ? { finalSubmitApproval } : {}) });
});

// AUTOPILOT — autonomous run to the approval gate. Start enqueues Segment A (QC →
// build → reviewer-gate → stage) as a background job so it survives HTTP timeouts.
app.post("/api/projects/:id/autopilot/start", (req, res) => {
  const projectId = String(req.params.id);
  const rawTrack = String(req.body?.track || "").trim();
  const track = SUBMITTAL_TRACK_TYPES.includes(rawTrack as SubmittalTrackType) ? rawTrack : undefined;
  // DEDUPE: an autopilot job may already be queued (createProject auto-start or
  // an auto-resume). Two queued Segment A jobs would stage the same project
  // TWICE against a live portal — return the in-flight job instead.
  const pendingAutopilot = db.get<{ id?: string }>(
    "SELECT id FROM job_queue WHERE project_id = ? AND job_type = 'autopilot' AND status IN ('pending','running') LIMIT 1",
    [projectId],
  );
  if (pendingAutopilot?.id) {
    res.status(202).json({ jobId: String(pendingAutopilot.id), state: getAutopilotState(db, projectId), deduped: true });
    return;
  }
  // A HELD OR FILED TRACK IS NEVER STAGED AGAIN (the one predicate, trackStagingRefusal): refused here
  // when every track this start would stage is held or filed — nothing is enqueued. (Segment A skips a
  // held/filed track per track when others remain, and prepareSubmission asks again.)
  {
    const { project } = getProjectDetail(db, projectId);
    const wanted = wantedTracks(db, project, track as SubmittalTrackType | undefined);
    const refused = refusedTracksToStage(db, project, track as SubmittalTrackType | undefined);
    if (wanted.length && refused.length === wanted.length) {
      throw new HttpError(409, refused.map((r) => r.refusal.sentence).join(" "), trackStagingRefusalDetails(refused[0].refusal));
    }
  }
  // maxRetries 0: staging drives a live portal and is NOT idempotent portal-side
  // (a timer/orphan re-run could create a duplicate application draft). Failures
  // escalate via job_failed; recovery is the event-driven auto-resume path.
  // origin:"operator" is what makes this chain resumable: maybeResumeAutopilot only
  // relaunches a chain a person started (autopilot.ts autopilotOriginResumable).
  const job = enqueueJob(db, "autopilot", { track, origin: "operator" }, { projectId, priority: 7, maxRetries: 0 });
  // Kick the worker immediately so Segment A starts without waiting for the poll
  // interval. The claim is atomic, so the background worker can't double-process
  // it. The outcome broadcast happens in the job handler (jobQueue.ts) so every
  // path — route kick, worker drain, auto-start, auto-resume — announces it.
  processNextJob(db)
    .catch((err) => logger.warn("autopilot", `segment A error: ${err instanceof Error ? err.message : String(err)}`));
  sseBroadcast({ type: "autopilot_started", projectId, message: "Autopilot started — running QC, build, reviewer gate, and staging." });
  res.status(202).json({ jobId: job.id, state: getAutopilotState(db, projectId) });
});

// The single regulatory-submission gate. Auth-gated and audit-logged with the
// approver's identity. Only a staged (awaiting_human_submit), blocker-free project
// can be approved.
app.post("/api/projects/:id/autopilot/approve", asyncHandler(async (req, res) => {
  const projectId = String(req.params.id);
  const rawTrack = String(req.body?.track || "").trim();
  const track = SUBMITTAL_TRACK_TYPES.includes(rawTrack as SubmittalTrackType) ? (rawTrack as SubmittalTrackType) : undefined;
  const user = currentUser(db, req);
  // When auth is ON, the audit trail's approver MUST be the authenticated session identity —
  // never a body-supplied name (which would let the caller forge who authorized a real filing).
  // When auth is OFF there is no identity, so fall back to the body/"dashboard" label.
  if (AUTH_ENABLED && !user) throw new HttpError(401, "Sign in to approve a submission.");
  const approverName = AUTH_ENABLED
    ? (user?.name || "authenticated user")
    : (String(req.body?.approverName || "").trim() || "dashboard");
  const state = await runAutopilotApproval(db, projectId, { approverUserId: user?.id ?? null, approverName, track });
  if (state.phase === "submitted") {
    sseBroadcast({ type: "run_complete", projectId, message: "Approved & submitted — confirmation captured." });
  } else {
    sseBroadcast({ type: "run_complete", projectId, message: "Approval recorded — complete the final submit in the portal." });
  }
  res.json({ state });
}));

app.get("/api/projects/:id/autopilot", (req, res) => {
  res.json({ state: getAutopilotState(db, String(req.params.id)) });
});

app.post("/api/projects/:id/human-verify", (req, res) => {
  const reviewItemId = String(req.body?.reviewItemId || "").trim();
  const action = String(req.body?.action || "").trim();
  if (!reviewItemId) throw new HttpError(400, "reviewItemId is required.");
  if (!["approve", "edit", "reject"].includes(action)) throw new HttpError(400, "action must be approve, edit, or reject.");
  const verifyResult = humanVerify(db, req.params.id, {
    reviewItemId,
    action: action as "approve" | "edit" | "reject",
    fieldValue: req.body?.fieldValue,
    notes: req.body?.notes,
    // No fallback label: an unnamed click is not a person's check (#421; humanVerify audits it as "dashboard").
    verifiedBy: staffActorName(req, undefined, ""),
  });
  maybeResumeAutopilot(db, String(req.params.id), "a human review item was verified"); // may unblock QC
  // humanVerify re-runs QC, so a verified item can carry a project to qc_passed. /qc already
  // continues the chain from wherever QC leaves it; this door did not, so the last verified
  // item passed QC and then nothing built. Deduped, and a no-op at any status the chain skips.
  try { enqueueStageSteps(db, String(req.params.id)); } catch { /* convenience, never the verify */ }
  res.json(verifyResult);
});

// Equipment-spec auto-fill: look up the inverter's rated output from its model
// (datasheet knowledge first, web search fallback), derive a suggested PV breaker,
// and pre-fill the pending inverterOutput / pvBreaker review items for human approval.
app.post("/api/projects/:id/autofill-specs", asyncHandler(async (req, res) => {
  const detail = getProjectDetail(db, String(req.params.id));
  const snap = (detail.project.parserSnapshot || {}) as Record<string, unknown>;
  // Projects parsed before the API key was configured (stub mode) have an empty
  // invModel — let the operator type the model/qty inline instead of hitting a
  // dead 400. An explicit override always wins over the snapshot.
  const bodyModel = String((req.body as Record<string, unknown>)?.modelOverride || "").trim();
  const bodyQty = Number((req.body as Record<string, unknown>)?.qtyOverride || 0);
  // The same keys, in the same order, as the dashboard's inverter item prefills from (#544:
  // inverterSpecsFromSnapshot) — so the model the person sees is the model looked up.
  const model = bodyModel || String(snap.invModel || snap.inverterModel || snap.pvMicroModel || "").trim();
  const qtyRaw = bodyQty > 0 ? bodyQty : Number(snap.invQty || snap.inverterQty || snap.inverterQuantity || snap.inverterCount || snap.pvMicroQty || 0);
  const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? qtyRaw : undefined;
  if (!model) throw new HttpError(400, "No inverter model on file. Type the inverter or microinverter model on the Inverter output item, then look it up again.");

  const { createLLMProvider } = await import("./llm");
  const llm = createLLMProvider();
  // Pass the AC nameplate + service voltage so the lookup can derive the continuous
  // output current when the model/part number can't be resolved (the AC nameplate IS
  // the inverter's continuous output) — this is what unblocks Tesla part numbers etc.
  const acNameplateKw = detail.project.systemSizeAcKw != null && Number(detail.project.systemSizeAcKw) > 0
    ? Number(detail.project.systemSizeAcKw)
    : undefined;
  const voltageRaw = String(snap.voltage || "").replace(/[^0-9.]/g, "");
  const serviceVoltageV = voltageRaw && Number(voltageRaw) > 0 ? Number(voltageRaw) : undefined;
  let spec;
  try {
    spec = await llm.lookupInverterSpec({ inverterModel: model, inverterQty: qty, acNameplateKw, serviceVoltageV });
  } catch (err) {
    throw normalizeLlmError(err);
  }
  const suggestions: Record<string, string> = {};
  // The "Inverter output (A)" review item wants the SYSTEM TOTAL current used for
  // PV-breaker sizing — for microinverters that's per-unit × qty. totalContinuousCurrentA
  // already equals the per-unit value for a single string inverter (qty 1), so it's
  // correct in both cases. Fall back to per-unit only if the total wasn't computed.
  const inverterOutputA = spec.totalContinuousCurrentA ?? spec.outputCurrentA;
  if (inverterOutputA != null) suggestions.inverterOutput = String(inverterOutputA);
  if (spec.derivedPvBreakerA != null) suggestions.pvBreaker = String(spec.derivedPvBreakerA);
  const applied = Object.keys(suggestions).length ? suggestReviewValues(db, String(req.params.id), suggestions) : 0;
  res.json({ spec, suggestions, applied, detail: getProjectDetail(db, String(req.params.id)) });
}));

// #340 — STOP A RUNNING STAGE. A person asks a recipe replay this server is driving to stop: it ends
// at its next step boundary (no further fill or click), closes its browser, and is recorded
// 'cancelled' with who and when (stageCancel.ts). Never submits and never clicks to clean up (rule 1);
// a run already at the review screen is refused (that window is the person's).
// Scope: /api/portal-runs/:id, so the child scope guard 404s another tenant's run (rule 6).
app.post("/api/portal-runs/:id/cancel", (req, res) => {
  res.json(cancelPortalRun(db, String(req.params.id), currentUser(db, req)?.email || "operator"));
});

// "SAVE MY FIXES" (runFixSteps.ts): a named person writes what they did by hand in the window a
// failed replay step left open into the recipe, at the step that got stuck. Never clicks anything.
// mode "insert" (default) or "replace_rest" (they finished the application by hand to review).
// Scope: /api/portal-runs/:id, so the child scope guard 404s another tenant's run (rule 6).
app.post("/api/portal-runs/:id/save-fixes", asyncHandler(async (req, res) => {
  // A NAMED PERSON, like every decision that changes shared state: signed in, the account (a role-only
  // display name is recorded by its email); signed out, the name the dashboard sends, never a blank or
  // a placeholder such as "operator".
  const { isConfirmingPerson } = await import("./feeConfirm");
  const appliedBy = namedPersonDecider(req, "decidedBy", "Sign in to save fixes into a recipe.",
    `Name the person saving these fixes: a recipe change is recorded against them, and "operator" is not a person.`, isConfirmingPerson);
  const mode = String(req.body?.mode ?? "") === "replace_rest" ? "replace_rest" : "insert";
  const saved = applyRunFixSteps(db, String(req.params.id), { appliedBy, mode });
  const projectId = db.get<{ project_id: string }>("SELECT project_id FROM portal_runs WHERE id = ?", [String(req.params.id)])?.project_id;
  res.json({ ...saved, ...(projectId ? { detail: getProjectDetail(db, projectId) } : {}) });
}));

app.post("/api/portal-runs/:id/capture-confirmation", (req, res) => {
  const b = req.body || {};
  res.json(captureConfirmation(db, req.params.id, { ...b, submittedBy: staffActorName(req, b.submittedBy, "") || undefined }));
});

// The HUMAN's record that a reopened correction form was actually resubmitted in the portal.
// Closes the corrections it answers (the single closer, resolveOpenCorrectionsOnResubmit),
// returns the project to `submitted`, and pulls the filing's tracking check forward.
//
// Rule 1: automation NEVER clicks the portal's resubmit and never asserts that a person did —
// the reopen stops at the review screen and this route exists because only the operator can
// say what happened next. Nothing but the dashboard button calls it.
//
// Scope: /api/portal-runs/:id, so it inherits the child scope guard registered at :372 (a
// foreign tenant's run 404s, never 403s) and sits behind the same deny-by-default
// entitlementGate as its capture-confirmation sibling — no new top-level path.
app.post("/api/portal-runs/:id/mark-resubmitted", (req, res) => {
  const b = req.body || {};
  res.json(markCorrectionResubmitted(db, String(req.params.id), { ...b, submittedBy: staffActorName(req, b.submittedBy, "") || undefined }));
});

// Save a public AHJ portal tracking URL (no login required) for a portal run or
// permit check target. Operators paste the CapDetail / record-detail URL after
// submission so the system can surface it for unauthenticated status checks.
// #436 PR1 — THE STAGED REVIEW'S MASKED PICTURE. Serves ONLY the file the staged-review row names (the
// review page with every known secret masked, inside statePaths.stagedReviewShotsDir), for a row of
// THIS project — never portal_runs.screenshots_path (the unmasked outcome shot) and never the recipe
// notes' fallback below (which can serve another project's picture). Under /api/projects/:id, so the
// scope guard covers it (rule 6); another project's run, or no row, is a 404.
app.get("/api/projects/:id/staged-reviews/:runId/screenshot", (req, res) => {
  const file = stagedReviewScreenshotFile(db, String(req.params.id), String(req.params.runId));
  if (!file) throw new HttpError(404, "No staged review picture for this project's run.");
  res.setHeader("Content-Type", "image/png");
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(file);
});

// #569 — A FILING'S CONFIRMATION SCREENSHOT (the portal's "submitted / your application number is …"
// page, every known secret masked). Serves ONLY the submission_confirmation document the submission row
// names, of THIS project (submissionConfirmation.submissionConfirmationFile) — never the run's unmasked
// outcome shot. Under /api/projects/:id, so the scope guard covers it (rule 6); another project's
// submission, or none, is a 404.
app.get("/api/projects/:id/submissions/:submissionId/confirmation-screenshot", (req, res) => {
  const file = submissionConfirmationFile(db, String(req.params.id), String(req.params.submissionId));
  if (!file) throw new HttpError(404, "No confirmation screenshot for this project's filing.");
  res.setHeader("Content-Type", "image/png");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(file);
});

// Serve the auto-captured review-page screenshot for a portal run (or auto-learn recipe).
app.get("/api/projects/:id/portal-runs/:runId/review-screenshot", (req, res) => {
  const projectId = String(req.params.id);
  const runId = String(req.params.runId);
  // #316 — this project's runs first (reviewScreenshot.ts): the run's picture, its folder's masked
  // review shot when the row names none, or — for the track card's recipe id — this project's newest
  // run of that recipe by its masked review shot.
  const own = reviewScreenshotFile(db, projectId, runId);
  if (own) {
    res.setHeader("Content-Type", "image/png");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(own);
    return;
  }
  // Fall back to portal_recipes (auto-learn stores recipe id; screenshot path in notes).
  const recipe = db.get<{ notes: string; ahj: string; utility: string }>(
    "SELECT notes, ahj, utility FROM portal_recipes WHERE id = ?",
    [runId],
  );
  if (recipe) {
    const match = recipe.notes.match(/\[screenshot:([^\]]+)\]/);
    if (match) {
      const screenshotPath = match[1];
      if (fs.existsSync(screenshotPath)) {
        res.setHeader("Content-Type", "image/png");
        res.sendFile(screenshotPath);
        return;
      }
    }
  }
  res.status(404).json({ error: "No review screenshot available." });
});

// ---------------------------------------------------------------------------
// Learn-run debug bundles — one folder per auto-learn run under data/learn-runs/<runId>:
// run.json manifest, events.jsonl timeline, per-page plan sidecars + screenshots,
// Playwright trace.zip, llm-calls.json, verdict.json, result.json, review.png.
// These two endpoints are the troubleshooting handoff: list the runs, download one
// zipped, and paste/send the zip when asking for help with a failed learn.
// ---------------------------------------------------------------------------
const learnRunsBase = (): string => learnRunsDir();
const SAFE_RUN_ID = /^[A-Za-z0-9._-]+$/;

app.get("/api/learn-runs", (req, res) => {
  requireAdmin(req); // portal debug bundles: operator artifacts, not tenant rows
  const base = learnRunsBase();
  let names: string[] = [];
  try {
    names = fs.readdirSync(base, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort()
      .reverse(); // newest first — runIds start with the timestamp
  } catch { names = []; }
  const runs = names.map((name) => {
    let manifest: Record<string, unknown> = {};
    try { manifest = JSON.parse(fs.readFileSync(path.join(base, name, "run.json"), "utf8")) as Record<string, unknown>; } catch { /* partial/legacy run */ }
    return { runId: name, ...manifest };
  });
  res.json({ runs, note: "Download a bundle at /api/learn-runs/<runId>/bundle.zip ('latest' works too) and send it when reporting a learn problem." });
});

app.get("/api/learn-runs/:runId/bundle.zip", asyncHandler(async (req, res) => {
  requireAdmin(req); // portal debug bundles: operator artifacts, not tenant rows
  const base = learnRunsBase();
  let runId = String(req.params.runId);
  if (runId === "latest") {
    try {
      const names = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
      runId = names[names.length - 1] || "";
    } catch { runId = ""; }
  }
  // Strict id charset + existence check — never resolves outside data/learn-runs.
  if (!runId || !SAFE_RUN_ID.test(runId)) throw new HttpError(404, "Unknown learn run.");
  const dir = path.join(base, runId);
  if (!fs.existsSync(path.join(dir, "run.json"))) throw new HttpError(404, "Unknown learn run.");
  const { default: AdmZip } = await import("adm-zip");
  const zip = new AdmZip();
  zip.addLocalFolder(dir, runId);
  const buf = zip.toBuffer();
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="learn-run-${runId}.zip"`);
  res.send(buf);
}));

app.put("/api/portal-runs/:id/tracking-url", (req, res) => {
  const url = String(req.body?.url || "").trim();
  if (!url) throw new HttpError(400, "url is required.");
  db.run(
    "UPDATE portal_runs SET tracking_url = ? WHERE id = ?",
    [url, String(req.params.id)],
  );
  res.json({ ok: true, trackingUrl: url });
});

// Per-permit submittal tracks — NEM + building/electrical (or combo), each tracked
// independently through to issuance.
app.get("/api/projects/:id/submittal-tracks", (req, res) => {
  const detail = getProjectDetail(db, String(req.params.id));
  res.json({ tracks: getSubmittalTracks(db, detail.project) });
});

const SUBMITTAL_TRACK_TYPES: SubmittalTrackType[] = ["nem", "building", "electrical", "combo", "permit", "mpu"];

// THE APPROVAL SHEET (#486): what Approve & auto-submit is about to file for this track — the
// replay's own values, account / meter masked to the last 4, every disagreement with the bill or the
// plan set named first. A READ: it writes nothing and decides nothing; the approve request
// (POST prepare-submission) and the gate are unchanged. Under /api/projects/:id, so the org scope
// guard answers another org's project with a 404 before this handler runs (rule 6).
app.get("/api/projects/:id/approval-sheet", (req, res) => {
  const track = String(req.query.track ?? "").trim() as SubmittalTrackType;
  if (!SUBMITTAL_TRACK_TYPES.includes(track)) throw new HttpError(400, `track must be one of ${SUBMITTAL_TRACK_TYPES.join(", ")}.`);
  const detail = getProjectDetail(db, String(req.params.id));
  res.json({ sheet: buildApprovalSheet(db, detail.project, track) });
});

// "I SENT THE SIGNATURE REQUEST" (#310): a named person clicked the utility portal's Request
// Signatures themselves. Recorded with who and when; the NEM track then waits on the homeowner's
// signature (signatureTrack). The name is the signed-in user's when auth is on, never the body's.
app.post("/api/projects/:id/submittal-tracks/:type/signature-request-sent", asyncHandler(async (req, res) => {
  const type = String(req.params.type);
  if (type !== "nem") throw new HttpError(400, "Request Signatures is a step of the utility (NEM) application.");
  const detail = getProjectDetail(db, String(req.params.id));
  const user = currentUser(db, req);
  if (AUTH_ENABLED && !user) throw new HttpError(401, "Sign in to record a signature request.");
  const confirmedBy = AUTH_ENABLED ? String(user?.name || user?.email || "").trim() : String(req.body?.confirmedBy || "").trim();
  const signature = confirmSignatureRequestSent(db, detail.project.id, { confirmedBy, userId: user?.id ?? null });
  res.json({ ok: true, signature, tracks: getSubmittalTracks(db, detail.project) });
}));
// "PAID" (#576 item 4): a person paid this track's fee ON THE PORTAL — the fee a staging run stopped
// on (awaiting_payment: the filing is recorded with the portal's record number) or a fee due after
// approval / an emailed fee request (fee_due is cleared). The amount actually paid becomes the actual
// fee fee accuracy reads. Automation never pays (rule 1); this records a person's payment. Under
// /api/projects/:id, so the org scope guard answers another org's project with a 404 (rule 6). The
// name is the signed-in user's when auth is on, never the body's.
app.post("/api/projects/:id/submittal-tracks/:type/paid", asyncHandler(async (req, res) => {
  const type = String(req.params.type) as SubmittalTrackType;
  if (!SUBMITTAL_TRACK_TYPES.includes(type)) throw new HttpError(400, "Unknown submittal track type.");
  const detail = getProjectDetail(db, String(req.params.id));
  const user = currentUser(db, req);
  if (AUTH_ENABLED && !user) throw new HttpError(401, "Sign in to record a payment.");
  const paidBy = AUTH_ENABLED ? String(user?.name || user?.email || "").trim() : String(req.body?.paidBy || "").trim();
  const { markTrackPaid } = await import("./trackPaid");
  const result = markTrackPaid(db, detail.project, type, {
    recordNumber: req.body?.recordNumber,
    amountPaidUsd: req.body?.amountPaidUsd,
    paidBy,
  });
  addAuditLog(db, detail.project.id, "human", paidBy || "operator", "track.fee_paid", {
    track: type, kind: result.paid.kind, amountUsd: result.paid.amountUsd, actualFeeUsd: result.actualFeeUsd,
  });
  // A fee we paid goes on the job's own invoice now, due on receipt (owner 2026-11-13), as a draft.
  const jobInvoice = (await import("./feeFloat")).afterFeeRecorded(db, detail.project, paidBy || "operator");
  const billed = jobInvoice ? ` Billed to the client on draft invoice ${jobInvoice.number} (due on receipt once sent).` : "";
  res.json({ ok: true, message: result.message + billed, paid: result.paid, tracks: getSubmittalTracks(db, detail.project) });
}));
// "DO NOT STAGE THIS TRACK AGAIN" (process review 2026-12-01; trackHold.ts). A NAMED person sets the
// hold with a reason, and a named person clears it — the signed-in person, or with sign-in off the
// `decidedBy` the dashboard sends (a blank, placeholder or automation name is a 400 that writes
// nothing). Both acts are audited. While it stands every staging door refuses the track through the one
// predicate (submittalTracks.trackStagingRefusal). Under /api/projects/:id, so the scope guard covers it.
app.post("/api/projects/:id/submittal-tracks/:type/hold", asyncHandler(async (req, res) => {
  const { isConfirmingPerson } = await import("./feeConfirm");
  const by = namedPersonDecider(req, "decidedBy",
    "Sign in to hold a track.",
    'Name the person holding this track (type your name; "human", "operator" or a bot\'s name is not a person).',
    isConfirmingPerson);
  const { setTrackHold } = await import("./trackHold");
  const detail = getProjectDetail(db, String(req.params.id));
  const hold = setTrackHold(db, detail.project, String(req.params.type), { reason: String(req.body?.reason ?? ""), by });
  res.status(201).json({ ok: true, hold, tracks: getSubmittalTracks(db, detail.project) });
}));
app.delete("/api/projects/:id/submittal-tracks/:type/hold", asyncHandler(async (req, res) => {
  const { isConfirmingPerson } = await import("./feeConfirm");
  const by = namedPersonDecider(req, "decidedBy",
    "Sign in to clear a track's hold.",
    'Name the person clearing this hold (type your name; "human", "operator" or a bot\'s name is not a person).',
    isConfirmingPerson);
  const { clearTrackHold } = await import("./trackHold");
  const detail = getProjectDetail(db, String(req.params.id));
  const result = clearTrackHold(db, detail.project, String(req.params.type), { by, note: req.body?.note ? String(req.body.note) : undefined });
  res.json({ ok: true, ...result, tracks: getSubmittalTracks(db, detail.project) });
}));
app.post("/api/projects/:id/submittal-tracks/:type/mark-submitted", asyncHandler(async (req, res) => {
  const type = String(req.params.type) as SubmittalTrackType;
  if (!SUBMITTAL_TRACK_TYPES.includes(type)) throw new HttpError(400, "Unknown submittal track type.");
  const detail = getProjectDetail(db, String(req.params.id));
  const b = req.body || {};
  // The person who says this track went in: the signed-in account (or, sign-in off, the name sent).
  const submittedBy = staffActorName(req, b.submittedBy, "") || undefined;
  markTrackSubmitted(db, detail.project, type, {
    applicationNumber: b.applicationNumber ? String(b.applicationNumber) : undefined,
    permitNumber: b.permitNumber ? String(b.permitNumber) : undefined,
    confirmationNumber: b.confirmationNumber ? String(b.confirmationNumber) : undefined,
    trackingUrl: b.trackingUrl ? String(b.trackingUrl) : undefined,
    submittedBy,
    notes: b.notes ? String(b.notes) : undefined,
    // Blank means today, which is the same-sitting case. Supplied means the filing really went
    // in on that day and is being recorded later — the client's review clock runs from it.
    submittedAt: b.submittedAt ? String(b.submittedAt) : undefined,
  });
  // A filing recorded by hand is the moment the client's clock starts: say who recorded it.
  addAuditLog(db, detail.project.id, "human", submittedBy || "dashboard", "track.marked_submitted", {
    track: type,
    applicationNumber: b.applicationNumber ? String(b.applicationNumber).slice(0, 80) : "",
    permitNumber: b.permitNumber ? String(b.permitNumber).slice(0, 80) : "",
    confirmationNumber: b.confirmationNumber ? String(b.confirmationNumber).slice(0, 80) : "",
    submittedAt: b.submittedAt ? String(b.submittedAt).slice(0, 40) : "",
  });
  // The operator just SUBMITTED this track by hand from the staged review browser — that
  // manual submit is the strongest verification the captured fill works. If the track's
  // recipe is still a draft "recording" (auto-learn left it pending human verification),
  // promote it to a replayable "complete" and close the left-open review browser.
  try {
    const scoped = type === "nem"
      ? { scopeType: "utility" as const, state: detail.project.state, utility: detail.project.utility }
      : { scopeType: "ahj" as const, state: detail.project.state, ahj: detail.project.ahj, utility: detail.project.utility };
    // A job held by its class (#688) is not evidence that a residential draft works: its manual
    // filing promotes nothing.
    const draft = projectClassHoldReason(db, detail.project.id) ? null : findAnyRecipeForProject(db, scoped);
    if (draft) {
      // Eligibility-guarded (reached-review) promotion — a paused/partial or stale
      // abandoned recording must NOT be silently promoted by an unrelated manual submit.
      promoteRecordingIfEligible(db, draft.id, {
        finishedBy: submittedBy || "operator (marked track submitted)",
        via: "mark_submitted",
        projectId: detail.project.id,
      });
    }
    if (detail.project.clientId) {
      // Track-scoped close: marking the NEM track submitted must not destroy the permit
      // track's still-open review browser (or vice versa). Fire-and-forget.
      closeReviewBrowsers(detail.project.clientId, (base, client) => markSubmittedCloseRule(base, client, detail.project.id, type));
    }
  } catch { /* promotion/close are best-effort — marking submitted must never fail on them */ }
  res.status(201).json({ ok: true, tracks: getSubmittalTracks(db, getProjectDetail(db, String(req.params.id)).project) });
}));

// ── TWO-STAGE PERMIT FILINGS (#28 part 1): the second stage as a tracked HUMAN step ──────────────
// Every route here records what a person did or decided; none opens, fills, uploads to or submits in
// any system, and none stores a filing destination. All sit under /api/projects/:id, so the org scope
// guard answers another org's project with a 404 before a handler runs (rule 6). The person's name is
// the signed-in user's when auth is on, never the body's.
function secondStageTrack(req: express.Request): SubmittalTrackType {
  const type = String(req.params.type) as SubmittalTrackType;
  if (!SUBMITTAL_TRACK_TYPES.includes(type)) throw new HttpError(400, "Unknown submittal track type.");
  return type;
}
function secondStagePerson(req: express.Request, what: string): string {
  const user = currentUser(db, req);
  if (AUTH_ENABLED && !user) throw new HttpError(401, `Sign in to ${what}.`);
  return AUTH_ENABLED ? String(user?.name || user?.email || "").trim() : String(req.body?.by || req.query?.by || "").trim();
}
// A named person CONFIRMS the agency's second stage (pre-filled from the cited description). Until
// this, a described second stage changes nothing about the track (rule 3).
app.post("/api/projects/:id/submittal-tracks/:type/second-stage/confirm", (req, res) => {
  const type = secondStageTrack(req);
  const detail = getProjectDetail(db, String(req.params.id));
  const by = secondStagePerson(req, "confirm a second stage");
  const stage = confirmSecondStage(db, detail.project, type, { system: req.body?.system, trigger: req.body?.trigger }, by);
  res.json({ ok: true, stage, tracks: getSubmittalTracks(db, detail.project) });
});
// A named person says the agency has no second stage (any more).
app.post("/api/projects/:id/submittal-tracks/:type/second-stage/remove", (req, res) => {
  const type = secondStageTrack(req);
  const detail = getProjectDetail(db, String(req.params.id));
  const removed = removeSecondStage(db, detail.project, type, secondStagePerson(req, "remove a second stage"));
  res.json({ ok: true, removed, tracks: getSubmittalTracks(db, detail.project) });
});
// The application was made BY HAND on a two-stage agency (no fee-stop run to press Paid on): recorded
// as waiting on its second stage — not filed.
app.post("/api/projects/:id/submittal-tracks/:type/second-stage/application-made", (req, res) => {
  const type = secondStageTrack(req);
  const detail = getProjectDetail(db, String(req.params.id));
  const by = secondStagePerson(req, "record an application");
  markTrackFirstStage(db, detail.project, type, { recordNumber: String(req.body?.recordNumber ?? ""), by, via: "by_hand" });
  res.status(201).json({ ok: true, tracks: getSubmittalTracks(db, getProjectDetail(db, String(req.params.id)).project) });
});
// The person's own screenshot of the second system's confirmation (PNG / JPEG by its bytes): evidence
// for the mark below. Staff-only; never a project document, never attached to a filing.
app.post(
  "/api/projects/:id/submittal-tracks/:type/second-stage/screenshot",
  express.raw({ type: ["image/png", "image/jpeg"], limit: "10mb" }),
  (req, res) => {
    const type = secondStageTrack(req);
    const detail = getProjectDetail(db, String(req.params.id));
    const by = secondStagePerson(req, "attach a screenshot");
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, "PNG/JPEG image body required.");
    saveSecondStageScreenshot(db, detail.project, type, req.body, by);
    res.status(201).json({ ok: true, tracks: getSubmittalTracks(db, detail.project) });
  },
);
app.get("/api/projects/:id/submittal-tracks/:type/second-stage/screenshot", (req, res) => {
  const type = secondStageTrack(req);
  getProjectDetail(db, String(req.params.id));
  const file = secondStageScreenshotFile(db, String(req.params.id), type);
  if (!file) throw new HttpError(404, "No screenshot is on file for this track's second stage.");
  res.setHeader("Content-Type", file.contentType);
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.sendFile(file.path);
});
// A NAMED PERSON MARKS THE PLAN UPLOAD DONE, with the confirmation number or a saved screenshot. This
// is what files a track that waits on its second stage (submittalTracks.markSecondStageUploaded).
app.post("/api/projects/:id/submittal-tracks/:type/second-stage/uploaded", (req, res) => {
  const type = secondStageTrack(req);
  const detail = getProjectDetail(db, String(req.params.id));
  const uploadedBy = secondStagePerson(req, "mark an upload done");
  markSecondStageUploaded(db, detail.project, type, { confirmationNumber: req.body?.confirmationNumber, uploadedBy });
  res.status(201).json({ ok: true, tracks: getSubmittalTracks(db, getProjectDetail(db, String(req.params.id)).project) });
});

app.get("/parser", (_req, res) => {
  res.sendFile(path.join(frontendDir, "parser.html"));
});

// Friendly aliases so a new hire can land on the dashboard at "/" or "/dashboard".
app.get("/new-project", (_req, res) => {
  res.sendFile(path.join(frontendDir, "new-project.html"));
});

app.get("/fill-form", (_req, res) => {
  res.sendFile(path.join(frontendDir, "fill-form.html"));
});

// Standalone form-filler tool (upload any form, place values, download filled).
app.get("/tools/form-filler", (_req, res) => {
  res.sendFile(path.join(frontendDir, "form-filler.html"));
});

app.get(["/", "/dashboard"], (_req, res) => {
  res.sendFile(path.join(frontendDir, "dashboard.html"));
});

app.use((_req, _res, next) => {
  next(new HttpError(404, "Route not found."));
});

app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  const bodyParserStatus = typeof (err as { status?: unknown })?.status === "number" ? Number((err as { status: number }).status) : null;
  const bodyParserType = String((err as { type?: unknown })?.type || "");
  const httpError =
    err instanceof HttpError
      ? err
      : bodyParserStatus === 413 || bodyParserType === "entity.too.large"
        // A client's page (/api/public/*) gets client words; the .env advice is for the operator.
        ? new HttpError(413, /^\/api\/public\//i.test(req.path)
          ? "That file is too large to send here. Send a smaller PDF or photo."
          : `Upload is too large. For a big .zip of project PDFs, raise BATCH_ZIP_LIMIT in your .env (default 2gb) or unzip it locally and use the "Scan Folder" path instead. For a big .mbox file, paste its full local path and click Import Path.`)
        : new HttpError(bodyParserStatus && bodyParserStatus >= 400 && bodyParserStatus < 600 ? bodyParserStatus : 500, err instanceof Error ? err.message : "Unknown error.");
  // 5xx are real bugs — print a copy-pasteable block. 4xx are client errors — one line.
  // A tokenized public path logs with its token masked; a client's onboarding answer (a refusal can
  // quote what was typed) is never logged at all (rule 2, clientOnboarding.ts).
  const logPath = maskPublicTokenPath(req.path);
  const withheld = /^\/api\/public\/onboarding\//i.test(req.path);
  if (httpError.status >= 500) logErrorBlock("http", withheld ? new Error("onboarding route failed (detail withheld: client answers)") : err, { route: `${req.method} ${logPath}`, status: httpError.status });
  else logger.warn("http", `${httpError.status} ${req.method} ${logPath}`, { reason: withheld ? "(withheld: a client's onboarding answer)" : httpError.message });
  // A 5xx whose message was WRITTEN FOR THE OPERATOR (normalizeLlmError: "add credits", "rate-
  // limited", "rejected the API key") reaches the dashboard as written; the generic line stands in
  // only when no safe message exists (an uncaught Error's message may carry a path or a stack).
  const operatorFacing = err instanceof HttpError && httpError.details?.operatorFacing === true;
  // A link opened IN A BROWSER that leads nowhere (a mistyped page, an old reviewer-report link)
  // gets a branded page, not raw JSON. API callers keep the JSON body.
  if (httpError.status === 404 && req.method === "GET" && (!/^\/api\//i.test(req.path) || /^\/api\/public\/review\//i.test(req.path))
    && req.accepts(["json", "html"]) === "html") {
    res.status(404).type("html").send(notFoundPageHtml(/^\/api\/public\/review\//i.test(req.path)));
    return;
  }
  res.status(httpError.status).json({
    error: httpError.status >= 500 && !operatorFacing ? "Internal error. Details are in the server log." : httpError.message,
    details: httpError.details,
  });
});

// Crash visibility — never die silently.
process.on("unhandledRejection", (reason) => logErrorBlock("unhandledRejection", reason));
process.on("uncaughtException", (err) => {
  // Log, then EXIT. Swallowing left a zombie process in an unknown state serving
  // real filings; the systemd unit (Restart=always, see SERVER_SETUP) restarts a
  // clean one, and migrations/orphan recovery handle the rest on boot.
  logErrorBlock("uncaughtException", err);
  setTimeout(() => process.exit(1), 250).unref();
});

// Where to listen: loopback unless SERVER_HOST asks for more, and never the network without a
// login unless ALLOW_UNAUTHENTICATED_NETWORK=1 asks again (hard rule 6, #82 — the 0.0.0.0
// default served every customer's data to a Public-profile LAN). See listenHost.ts.
const listen = resolveListenHost(process.env);
if (!listen.ok) {
  logger.error("security", listen.refusal);
  process.exit(1);
}
const server = app.listen(port, listen.host, () => {
  const diag = collectDiagnostics(db, { build: BUILD, port, dbPath });
  startupBanner(diag, { base: `http://localhost:${port}` });
  // Auth off on a non-loopback host, opted in twice: still say it loudly at every boot.
  if (listen.warning) logger.warn("security", listen.warning);
  // Do the concurrency numbers agree? Raising JOB_CONCURRENCY without raising the profile
  // wait arms a permanent-failure mode that no test catches and no portal reports (see
  // concurrencyConfig.ts). Stated at boot, while an operator is still looking.
  for (const warning of checkConcurrencyConfig(readConcurrencyConfig())) {
    logger.warn("concurrency", warning.message);
  }
  // Clear browsers orphaned by a previous crash/deploy BEFORE the worker starts claiming
  // jobs. An orphan still holds its profile's OS lock, so without this the first run for
  // that client+portal fails to launch and stays failing until a human kills the process.
  // Safe here and only here: nothing of ours is in flight at startup.
  // AWAITED, and the worker starts only after it finishes. Fire-and-forget made the comment
  // above a lie: the scan takes seconds, the worker would already be claiming jobs, and the
  // reaper could SIGKILL a browser this very process had just launched — killing a live
  // portal submission and escalating it to a human for nothing. (The reaper also refuses to
  // kill anything younger than this process, so the two guards are belt and braces.)
  if (process.env.BACKGROUND_WORKERS !== "off") void (async () => {
    try {
      const { reapOrphanedProfileBrowsers } = await import("../../portal-bot/src/browser");
      const profileBase = portalProfilesDir();
      const killed = await reapOrphanedProfileBrowsers(profileBase);
      if (killed > 0) logger.warn("portal", `Reaped ${killed} orphaned portal browser(s) left by a previous run — their profiles are free again.`);
    } catch { /* cleanup is best-effort; never block startup */ }
    startJobWorker(db);
  })();
  // A COUNT AT BOOT. The drafts that went unnoticed for twelve days accumulated while the
  // process was already running, so the per-event warning above is the primary channel — but a
  // restart is when somebody is actually looking at the log, and a backlog should greet them.
  try {
    const stranded = undeliveredCommunications(db);
    if (stranded.length) {
      const oldest = stranded[0];
      logger.warn("notify", `${stranded.length} client message(s) were never delivered — oldest ${oldest.occurredAt.slice(0, 10)} "${oldest.subject}". Run: npx tsx scripts/undelivered.ts`);
    }
  } catch { /* never block startup on a report */ }
  if (process.env.BACKGROUND_WORKERS === "off") return;
  startBackupScheduler(db);
  startArtifactRetention();
  startMonitorScheduler(db);
  // #701: the daily READ of QuickBooks payment status. Does nothing unless QUICKBOOKS_SYNC=1; never sends.
  void import("./quickbooks").then((m) => m.startQuickBooksStatusScheduler(db)).catch(() => undefined);
  startStaffDigestScheduler(db);
  startAhjFormRefreshScheduler(db);
  startKbLinkCheckScheduler(db);
  startCecSyncScheduler(db);
  primeCecCache(db);
});

// Graceful shutdown so the DB/WAL flushes cleanly on deploy restarts — and so a
// deploy does NOT kill a live portal browser mid-staging: while this process has
// jobs in flight (a staging/learn run driving a real portal), exit is held until
// they finish or the drain window elapses. The window is bounded so a hung run
// can't wedge a deploy forever (systemd's TimeoutStopSec remains the backstop).
const SHUTDOWN_DRAIN_MS = Number(process.env.SHUTDOWN_DRAIN_MS ?? 5 * 60_000);
let shuttingDown = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    if (shuttingDown) { process.exit(0); } // second signal = operator insists
    shuttingDown = true;
    server.close(() => { /* stop accepting new work; exit is decided below */ });
    const deadline = Date.now() + SHUTDOWN_DRAIN_MS;
    const inFlight = inFlightJobCount();
    if (inFlight > 0) {
      logger.info("server", `${sig} received — draining ${inFlight} in-flight job(s) before exit (up to ${Math.round(SHUTDOWN_DRAIN_MS / 1000)}s; send the signal again to force)`);
    } else {
      logger.info("server", `${sig} received — shutting down`);
    }
    const poll = setInterval(() => {
      if (inFlightJobCount() === 0 || Date.now() >= deadline) {
        if (inFlightJobCount() > 0) logger.warn("server", "drain window elapsed with jobs still in flight — exiting; orphan recovery will escalate them on next boot");
        clearInterval(poll);
        process.exit(0);
      }
    }, 500);
    poll.unref();
    // With nothing in flight this exits on the first poll tick (~500ms).
  });
}
