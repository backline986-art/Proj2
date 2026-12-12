// ---------------------------------------------------------------------------
// A NEW JOB FROM THE CLIENT'S OWN PORTAL PAGE.
//
// The company's tracking page (/portal?token=, clientPortal.ts) gains a "Send a new job" screen:
// four labelled boxes (plan set, structural calculations, utility bill, meter photo) and one Send.
// It is a third door into the SAME per-job pipeline email intake and the bulk job-folder drop use
// (emailIntake.placeIntakeJob: called, never copied). The one difference is that a file in a box is
// placed in that box's slot instead of being guessed from its name (IntakeJobFile.slot).
//
// THE CLIENT IS THE TOKEN'S, NOTHING ELSE (rule 6). The token resolves to one client row, the org is
// that row's, and nothing in the files or the request changes either. A blank or unknown token is a
// 404, as on the tracker itself. A plan set licensed to ANOTHER client stays unsorted for a person,
// exactly as an email's does.
// RULE 2. Only the documents' text goes to the model read (placeIntakeJob), as for an email.
// NOTHING TOUCHES A PORTAL: the chain placeIntakeJob queues stops at ready_to_stage.
//
// THE TRACKING LINK NEVER ROTATES (clientPortal.ts header), so a forwarded link could send jobs. Each
// job costs one model read, so a client's link takes at most CLIENT_PORTAL_MAX_JOBS_PER_DAY jobs a
// day (default 40, jobs still being read counted), and CLIENT_PORTAL_UPLOADS=off closes the door
// everywhere. An unknown link, a closed door, a spent cap and an oversized body are refused BEFORE the
// body is read (portalUploadRefusal, run ahead of the route's body parser). Every job, placed or
// not, is an intake row staff see in the Email intake lists (emailIntake.receivePortalUpload).
//
// THE CLIENT IS ANSWERED WHEN THE FILES ARE SAFE, NOT WHEN THEY ARE READ (owner 2026-12-02: "can we
// make the client upload faster?"). The send stores the files and writes the intake row (status
// 'reading') in one synchronous step and queues a client_portal_upload job; the model read and the
// placement (create, or attach to the job already at that address) run in that job, so a restart
// re-runs it and staff see it in the jobs list. The tracker shows the upload as "Reading your plan
// set" until it settles (portalUploadRows.ts).
//
// WHAT GOES BACK TO THE PAGE: each file with the box it was put in (or, for a file no slot can take,
// why: known from its bytes and name before answering), and that Keelix is reading it. When no file
// can be used, nothing is queued and the page says so. A read the queue gives up on is settled for a
// person (settleAbandonedPortalUploads), never left 'reading'.
// Never a project id, a parse, a reading or another job.
// ---------------------------------------------------------------------------
import type { NextFunction, Request, Response } from "express";
import type { AppDb } from "./db";
import { formatProjectAddress } from "./clientNotifier";
import { DEFAULT_ORG_ID } from "./db";
import {
  INTAKE_SLOTS, intakeClientInOrg, intakeFileRefusal, keptPortalUploadFiles, placeIntakeJob, receivePortalUpload, settlePortalUpload,
  type IntakeClient, type IntakeExtractor, type IntakeJobFile, type IntakeJobPlacement, type IntakeSlot,
} from "./emailIntake";
import { enqueueJob, type JobRecord } from "./jobQueue";
import { text } from "./json";
import { PORTAL_BOX_LABEL, PORTAL_UPLOAD_ROW_SQL } from "./portalUploadRows";
import { PDF_ACCEPT, PHOTO_OR_PDF_ACCEPT } from "./fileTypes";
import { HttpError } from "./httpError";
import { logger } from "./logger";
import { intakeDocumentTarget } from "./intakeRequests";
import { saveProjectDocument } from "./projectDocuments";
import { sniffFileKind } from "./fileTypes";
import { enqueueStageSteps } from "./autoStageSteps";

/** The most files one job takes (emailIntake MAX_FILES refuses past it anyway). */
export const PORTAL_UPLOAD_MAX_FILES = 20;

/** The whole request's byte cap, for the route's body parser. 100 MB is several plan sets. */
export function portalUploadMaxBytes(): number {
  const mb = Number(process.env.CLIENT_PORTAL_UPLOAD_MAX_MB || 100);
  return (Number.isFinite(mb) && mb > 0 ? mb : 100) * 1024 * 1024;
}

export function portalUploadsEnabled(): boolean {
  return String(process.env.CLIENT_PORTAL_UPLOADS || "").trim().toLowerCase() !== "off";
}

function maxJobsPerDay(): number {
  const n = Number(process.env.CLIENT_PORTAL_MAX_JOBS_PER_DAY || 40);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 40;
}

/** The client a tracking token names, or null. The blank token never matches (clientPortal.ts). */
export function clientForPortalToken(db: AppDb, token: string): IntakeClient | null {
  const clean = String(token || "").trim();
  if (!clean) return null;
  return db.get<IntakeClient>(
    `SELECT id, org_id, company_name, contact_email, business_email, updates_inbox, billing_contact_email, intake_senders
       FROM clients WHERE portal_share_token = ? AND portal_share_token != ''`,
    [clean],
  ) ?? null;
}

const CAP_TEXT = "This link has sent as many jobs as it can today. Email the rest to us, or try again tomorrow.";

/** This client's jobs in the last 24 hours, the ones still being read included: a job's intake row is
 *  written (status 'reading') in the same synchronous step as this count (submitPortalJob), so the
 *  row is the reservation and nothing else is counted. Portal rows only, by their server-minted key:
 *  an email whose From reads "client portal" spends none of this link's day. */
function jobsToday(db: AppDb, clientId: string): number {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  return Number(db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM email_intake_messages WHERE client_id = ? AND ${PORTAL_UPLOAD_ROW_SQL} AND created_at >= ?`,
    [clientId, since],
  )?.n ?? 0);
}

/**
 * THE GATE BEFORE THE BODY IS READ. The route runs this ahead of its body parser, so an unknown
 * link, a closed door, a spent day cap or a declared size over the cap is answered without buffering
 * a byte of the upload. null = go on. (submitPortalJob asks the same questions again after the body,
 * and its cap check is the authoritative one.)
 */
export function portalUploadRefusal(db: AppDb, token: string, contentLength?: number): HttpError | null {
  const client = clientForPortalToken(db, token);
  if (!client) return new HttpError(404, "Unknown tracking link.");
  if (!portalUploadsEnabled()) return new HttpError(404, "Sending jobs from this page is not switched on. Email your files to us instead.");
  if (jobsToday(db, client.id) >= maxJobsPerDay()) return new HttpError(429, CAP_TEXT);
  if (contentLength !== undefined && Number.isFinite(contentLength) && contentLength > portalUploadMaxBytes() + 64 * 1024) {
    return new HttpError(413, `The files are larger than ${Math.round(portalUploadMaxBytes() / 1024 / 1024)} MB together. Send the plan set first, then the rest.`);
  }
  return null;
}

type Middleware = (req: Request, res: Response, next: NextFunction) => void;
/** The route's middleware: the gate above, then (only when it passes) the body parser `bodyParser()`
 *  makes. A refusal closes the connection, so the client does not stream the rest of the body. */
export function portalUploadGate(db: AppDb, bodyParser: () => Middleware): Middleware {
  return (req, res, next) => {
    const declared = req.headers["content-length"] === undefined ? undefined : Number(req.headers["content-length"]);
    const refusal = portalUploadRefusal(db, String(req.params.token || ""), declared);
    if (refusal) {
      res.setHeader("Connection", "close");
      res.status(refusal.status).json({ error: refusal.message });
      return;
    }
    bodyParser()(req, res, next);
  };
}

/** The model read, replaceable in tests only (the server runs the real one: modelIntakeExtractor). */
let extractSeam: IntakeExtractor | null = null;
export function setPortalUploadExtractorForTests(fn: IntakeExtractor | null): void {
  if (process.env.AUTOPILOT_TEST_SEAMS !== "1") throw new Error("setPortalUploadExtractorForTests needs AUTOPILOT_TEST_SEAMS=1 — it is a test seam only.");
  extractSeam = fn;
}

/** What the page shows before a job is sent: whether the door is open and the company's name. */
export interface PortalUploadInfo {
  enabled: boolean; company: string; maxFiles: number; maxMb: number;
  /** The file pickers' `accept` per box, from the one list the slot check uses (fileTypes.ts). */
  accept: Record<IntakeSlot, string>;
}
export function portalUploadInfo(db: AppDb, token: string): PortalUploadInfo {
  const client = clientForPortalToken(db, token);
  if (!client) throw new HttpError(404, "Unknown tracking link.");
  return {
    enabled: portalUploadsEnabled(), company: client.company_name || "", maxFiles: PORTAL_UPLOAD_MAX_FILES,
    maxMb: Math.round(portalUploadMaxBytes() / 1024 / 1024),
    accept: { plan_set: PDF_ACCEPT, structural_letter: PDF_ACCEPT, utility_bill: PHOTO_OR_PDF_ACCEPT, meter_photo: PHOTO_OR_PDF_ACCEPT, other: PHOTO_OR_PDF_ACCEPT },
  };
}

const SLOT_LABEL = PORTAL_BOX_LABEL as Record<IntakeSlot | "other" | "photo", string>;

export interface PortalUploadFileResult { name: string; slot: string; slotLabel: string; refused?: string }
export interface PortalUploadResult {
  /** reading: the files are stored and Keelix is reading them in the background (the tracker shows
   *  the job, or "Received: with the Keelix team", once that read finishes). received: not one file
   *  could be used (each says why in `refused`), so nothing is read; the files are kept for a person. */
  outcome: "reading" | "received";
  /** Not known yet (the plan set is still being read): always "". */
  address: string;
  /** Each file with the box the client put it in; a file that cannot be used says why (`refused`),
   *  told at once from its bytes and name (emailIntake.intakeFileRefusal), never after the read. */
  files: PortalUploadFileResult[];
  /** Not known yet: always []. */
  missing: string[];
  message: string;
}

// The done page heads it "Job received." (portal.html renderDone), so the sentence does not repeat it.
const READING_TEXT = "Keelix is reading your plan set now; it will show on your projects page in about a minute.";
// The done page heads it "Files received." with each file and its reason under it.
const NONE_USABLE_TEXT = "None of these files is a PDF or a photo we can use, so nothing was read. Send the plan set as a PDF and press Send again; Keelix has a copy of what you sent.";

/** Above stage_step (4) and the bulk drop's folders (3): a client is waiting on this one. */
const PORTAL_UPLOAD_JOB_PRIORITY = 5;

/**
 * Take one job a client sent from their portal page. `files` carry the box each was put in.
 *
 * FAST BY DESIGN (owner 2026-12-02): this stores the files, writes the intake row and queues the
 * read, then answers; the model read runs in the background job (runPortalUploadJob). Everything
 * from the cap check to the queued job is ONE SYNCHRONOUS STEP (no await): the count and the
 * reservation (the 'reading' row, which counts against the cap from then on) cannot interleave with
 * another send on the same link, and there is no in-flight counter left to leak.
 * Throws a 404 for an unknown token or a closed door, 429 past the day's cap, 400 for an empty job.
 */
export function submitPortalJob(db: AppDb, token: string, files: IntakeJobFile[]): { page: PortalUploadResult; intakeId: string } {
  const client = clientForPortalToken(db, token);
  if (!client) throw new HttpError(404, "Unknown tracking link.");
  if (!portalUploadsEnabled()) throw new HttpError(404, "Sending jobs from this page is not switched on. Email your files to us instead.");
  if (!files.length) throw new HttpError(400, "Add at least one file. The plan set is the one we need most.");
  if (files.length > PORTAL_UPLOAD_MAX_FILES) throw new HttpError(400, `At most ${PORTAL_UPLOAD_MAX_FILES} files in one job.`);
  if (jobsToday(db, client.id) >= maxJobsPerDay()) throw new HttpError(429, CAP_TEXT);
  // What is wrong with a file is known from its bytes and name now (empty, too large, not a PDF or
  // a photo, a photo in the plan set box): the client hears it in this answer, not after the read.
  const refused = files.map((f, i) => intakeFileRefusal(f, i));
  const fileResults: PortalUploadFileResult[] = files.map((f, i) => refused[i]
    ? { name: String(f.filename || `file-${i + 1}`), slot: "", slotLabel: "", refused: refused[i] }
    : { name: String(f.filename || `file-${i + 1}`), slot: f.slot ?? "", slotLabel: f.slot ? SLOT_LABEL[f.slot] : "" });
  let row: ReturnType<typeof receivePortalUpload>;
  try {
    row = receivePortalUpload(db, { client, files, refused });
  } catch (err) {
    logger.warn("client-portal", `portal upload not stored: ${err instanceof Error ? err.message : String(err)}`, { clientId: client.id });
    throw new HttpError(500, "Your files could not be saved. Press Send again, or email them to us.");
  }
  if (refused.every(Boolean)) {
    // Nothing to read: no job, no model read. The row (it still counts against the day's cap) goes
    // to Unsorted with the staff alert, as the read itself would have left it.
    settlePortalUpload(db, row.id, { outcome: "unsorted", reason: "no_usable_attachments", files: [] });
    logger.info("client-portal", "client sent a job from the portal page with no usable file", { clientId: client.id, intakeId: row.id, files: files.length });
    return { page: { outcome: "received", address: "", files: fileResults, missing: [], message: NONE_USABLE_TEXT }, intakeId: row.id };
  }
  try {
    // RULE 6: the job carries the client's id and is stamped with ITS org; the runner re-reads the
    // client in that org. No token, no bytes: the files are on disk under the row.
    enqueueJob(db, "client_portal_upload", { intakeId: row.id, clientId: client.id }, {
      priority: PORTAL_UPLOAD_JOB_PRIORITY, maxRetries: 2, orgId: client.org_id || DEFAULT_ORG_ID,
    });
  } catch (err) {
    // The files are safe; a person places them (the row goes to Unsorted with the staff alert).
    logger.warn("client-portal", `portal upload read not queued: ${err instanceof Error ? err.message : String(err)}`, { clientId: client.id, intakeId: row.id });
    settlePortalUpload(db, row.id, null);
  }
  logger.info("client-portal", "client sent a job from the portal page", { clientId: client.id, intakeId: row.id, files: files.length });
  const page: PortalUploadResult = { outcome: "reading", address: "", files: fileResults, missing: [], message: READING_TEXT };
  return { page, intakeId: row.id };
}

// ---------------------------------------------------------------------------
// A DOCUMENT THE JOB'S OWN INTAKE LINK ASKED FOR (#731).
//
// Staging held on the customer's bill used to say "upload the bill or send an intake request", and the
// intake request had no file box: the client had no way to answer. The intake link now asks for the
// documents the job is missing (intakeRequests.missingIntakeDocuments) and takes them here, attached
// to THAT job: the same stored-then-read path as the portal page (receivePortalUpload, the background
// client_portal_upload job, placeIntakeJob), with the job named up front (intoProjectId), so a bill
// whose mailing address differs from the job's still lands on the job, and never starts another one.
//
// THE LINK'S JOB, NOTHING ELSE (rule 6): the token resolves to one request, the request to one project,
// the client and org are that project's. Only a box the request asked for is taken. The client's day
// cap of reads is the portal page's (each read is one model call). RULE 2: the bill is the customer's
// own document, read at intake (the one allowed read); placeIntakeJob sends it to nothing else.
// ---------------------------------------------------------------------------

/** The link's answer after an upload: each file with its box, or why it was refused. */
export interface IntakeDocumentsResult { files: PortalUploadFileResult[]; message: string }

const INTAKE_READING_TEXT = "Thanks. Keelix has the file and is reading it now; it is attached to this job.";
const INTAKE_SAVED_TEXT = "Thanks. The file is attached to this job.";
const INTAKE_NONE_USABLE_TEXT = "None of these files is a PDF or a photo we can use. Send a PDF or a photo and try again.";

/**
 * Take the documents one intake link asked for. `files` carry the box each was put in. Throws 404/410
 * for an unknown or expired link, 400 for a box the link did not ask for or an empty send, 429 past the
 * client's day cap. Synchronous, like submitPortalJob: the read runs in the background job.
 */
export function submitIntakeLinkDocuments(db: AppDb, token: string, files: IntakeJobFile[]): IntakeDocumentsResult {
  const target = intakeDocumentTarget(db, token);
  if (!files.length) throw new HttpError(400, "Add the file first.");
  if (files.length > PORTAL_UPLOAD_MAX_FILES) throw new HttpError(400, `At most ${PORTAL_UPLOAD_MAX_FILES} files at once.`);
  const asked = new Set<string>(target.asked);
  if (files.some((f) => !f.slot || !asked.has(f.slot))) throw new HttpError(400, "This link does not ask for that document.");
  const refused = files.map((f, i) => intakeFileRefusal(f, i));
  const fileResults: PortalUploadFileResult[] = files.map((f, i) => refused[i]
    ? { name: String(f.filename || `file-${i + 1}`), slot: "", slotLabel: "", refused: refused[i] }
    : { name: String(f.filename || `file-${i + 1}`), slot: f.slot ?? "", slotLabel: f.slot ? SLOT_LABEL[f.slot] : "" });
  if (refused.every(Boolean)) return { files: fileResults, message: INTAKE_NONE_USABLE_TEXT };
  const usable = files.filter((_, i) => !refused[i]);

  const client = target.clientId ? intakeClientInOrg(db, target.clientId, target.orgId) : null;
  if (!client) {
    // A job with no client row (an old one): nothing to read it under, so the files are saved on the
    // job as a staff upload is, and the chain (its bill reader for a photo) takes it from there.
    for (const f of usable) {
      saveProjectDocument(db, target.projectId, {
        filename: String(f.filename || "document"), docType: String(f.slot), buffer: Buffer.from(f.content),
        contentType: ((k) => (k === "pdf" ? "application/pdf" : k === "unknown" ? "application/octet-stream" : `image/${k}`))(sniffFileKind(Buffer.from(f.content))),
        source: "client_portal", uploadedBy: "Client (intake link)",
      });
    }
    try { enqueueStageSteps(db, target.projectId); } catch { /* the chain is a convenience, not the upload */ }
    return { files: fileResults, message: INTAKE_SAVED_TEXT };
  }
  if (jobsToday(db, client.id) >= maxJobsPerDay()) throw new HttpError(429, "Too many files have been sent today. Try again tomorrow, or email the file to us.");
  let row: ReturnType<typeof receivePortalUpload>;
  try {
    row = receivePortalUpload(db, { client, files: usable, forProject: { id: target.projectId, label: target.label } });
  } catch (err) {
    logger.warn("intake-link", `intake link upload not stored: ${err instanceof Error ? err.message : String(err)}`, { projectId: target.projectId });
    throw new HttpError(500, "Your file could not be saved. Try again, or email it to us.");
  }
  try {
    enqueueJob(db, "client_portal_upload", { intakeId: row.id, clientId: client.id, projectId: target.projectId }, {
      priority: PORTAL_UPLOAD_JOB_PRIORITY, maxRetries: 2, orgId: client.org_id || DEFAULT_ORG_ID, projectId: target.projectId,
    });
  } catch (err) {
    logger.warn("intake-link", `intake link read not queued: ${err instanceof Error ? err.message : String(err)}`, { projectId: target.projectId, intakeId: row.id });
    settlePortalUpload(db, row.id, null);
  }
  logger.info("intake-link", "client sent a document the intake link asked for", { projectId: target.projectId, intakeId: row.id, files: usable.length });
  return { files: fileResults, message: INTAKE_READING_TEXT };
}

export interface PortalUploadJobResult extends Record<string, unknown> {
  intakeId: string;
  /** The row's status after this run ("reading" never: a run always settles it, or found it settled). */
  status: string;
  reason: string;
  projectId: string | null;
  /** True when the row had already been settled (a re-run after a restart): nothing was done. */
  alreadySettled: boolean;
}

/**
 * THE BACKGROUND READ of one portal job (the queue's client_portal_upload). Runs the stored files
 * through placeIntakeJob under the job's client IN THE JOB'S ORG (rule 6: the row must be that
 * client's, in that org, or nothing is read), then settles the row and tells the dashboard.
 * A pipeline failure never throws (it would be retried, and each retry is a model read): it settles
 * the row as unsorted "failed" for a person, as the synchronous path did.
 */
export async function runPortalUploadJob(db: AppDb, job: Pick<JobRecord, "id" | "orgId" | "payload">, opts: { extract?: IntakeExtractor } = {}): Promise<PortalUploadJobResult> {
  const intakeId = text(job.payload.intakeId);
  const clientId = text(job.payload.clientId);
  // A document an intake link asked for names its job (#731): the files attach there and nowhere else.
  const intoProjectId = text(job.payload.projectId);
  const orgId = job.orgId || DEFAULT_ORG_ID;
  const row = db.get<{ status?: string; org_id?: string; client_id?: string; reason?: string; project_id?: string }>(
    `SELECT status, org_id, client_id, reason, project_id FROM email_intake_messages WHERE id = ? AND ${PORTAL_UPLOAD_ROW_SQL}`,
    [intakeId],
  );
  if (!row || text(row.org_id) !== orgId || text(row.client_id) !== clientId) {
    throw new Error("This portal upload is not this client's in this org.");
  }
  if (text(row.status) !== "reading") {
    return { intakeId, status: text(row.status), reason: text(row.reason), projectId: text(row.project_id) || null, alreadySettled: true };
  }
  const client = intakeClientInOrg(db, clientId, orgId);
  let placement: IntakeJobPlacement | null = null;
  let index: number[] = [];
  if (client) {
    try {
      const kept = keptPortalUploadFiles(db, intakeId);
      index = kept.index;
      placement = await placeIntakeJob(db, {
        client, files: kept.files, extract: opts.extract ?? extractSeam ?? undefined,
        uploadedBy: `${client.company_name || "Client"} (${intoProjectId ? "intake link" : "portal page"})`, source: "client_portal",
        ...(intoProjectId ? { intoProjectId } : {}),
      });
    } catch (err) {
      logger.warn("client-portal", `portal upload read failed: ${err instanceof Error ? err.message : String(err)}`, { clientId, intakeId });
    }
  } else {
    logger.warn("client-portal", "portal upload's client is no longer in its org; kept for a person", { clientId, intakeId });
  }
  const view = settlePortalUpload(db, intakeId, placement, index);
  if (!view) {
    const now = db.get<{ status?: string; reason?: string; project_id?: string }>("SELECT status, reason, project_id FROM email_intake_messages WHERE id = ?", [intakeId]);
    return { intakeId, status: text(now?.status), reason: text(now?.reason), projectId: text(now?.project_id) || null, alreadySettled: true };
  }
  logger.info("client-portal", "portal upload read", { clientId, intakeId, status: view.status, reason: view.reason || undefined });
  const placed = placement && placement.outcome !== "unsorted" ? placement : null;
  // "Bend, OR, 97701" as people write it: "Bend, OR 97701".
  const address = placed ? formatProjectAddress(placed.project).replace(/, ([A-Z]{2}), (\d{5}(?:-\d{4})?)$/, ", $1 $2") : "";
  void import("./events").then(({ sseBroadcast }) => {
    sseBroadcast({ type: "intake_submitted", ...(placed ? { projectId: placed.projectId } : {}), message: placed
      ? (intoProjectId ? `A client sent a document from the job's intake link: ${address}.` : `A client sent a new job from their portal page: ${address}.`)
      : "A client sent files from their portal page; they are in Email intake, Unsorted." });
  }).catch(() => null);
  return { intakeId, status: view.status, reason: view.reason, projectId: view.projectId, alreadySettled: false };
}

/**
 * A READ NOBODY IS DOING ANY MORE: a portal row still 'reading' with no pending or running
 * client_portal_upload job for it. The queue gave up on the job (interrupted past its retry budget,
 * or a throw outside the read's own catch maxRetries times), or the process died between the row's
 * insert and its enqueue. Only settlePortalUpload moves a row out of 'reading', so without this the
 * row would sit there for good: in no staff list, no alert, Dismiss and Retry refused, while the
 * client's tracker says "Received: with the Keelix team". Each one is settled as unsorted "failed"
 * (the staff Unsorted list and the alert an unsorted email raises; its files stay kept).
 *
 * SYNCHRONOUS, so it can never land between a send's insert and its enqueue (one synchronous step in
 * submitPortalJob). The job worker runs it at start and on every tick, and right after a
 * client_portal_upload job fails for good (jobQueue). Returns the ids it settled.
 */
export function settleAbandonedPortalUploads(db: AppDb): string[] {
  const reading = db.query<{ id: string }>(
    `SELECT id FROM email_intake_messages WHERE status = 'reading' AND ${PORTAL_UPLOAD_ROW_SQL}`,
  );
  if (!reading.length) return [];
  const live = new Set<string>();
  for (const job of db.query<{ payload: string }>(
    "SELECT payload FROM job_queue WHERE job_type = 'client_portal_upload' AND status IN ('pending', 'running')",
  )) {
    try {
      const p = JSON.parse(String(job.payload || "{}")) as { intakeId?: unknown };
      if (p.intakeId) live.add(text(p.intakeId));
    } catch { /* an unreadable payload names no row: that row is swept */ }
  }
  const settled: string[] = [];
  for (const { id } of reading) {
    if (live.has(id)) continue;
    if (!settlePortalUpload(db, id, null)) continue;
    settled.push(id);
    logger.warn("client-portal", "portal upload's read was abandoned (no live job); kept unsorted for a person", { intakeId: id });
  }
  if (settled.length) {
    void import("./events").then(({ sseBroadcast }) => {
      sseBroadcast({ type: "intake_submitted", message: "A client sent files from their portal page; they are in Email intake, Unsorted." });
    }).catch(() => null);
  }
  return settled;
}

export { INTAKE_SLOTS };
