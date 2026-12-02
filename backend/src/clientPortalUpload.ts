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
// day (default 40, jobs in flight counted), and CLIENT_PORTAL_UPLOADS=off closes the door everywhere.
// An unknown link, a closed door, a spent cap and an oversized body are refused BEFORE the body is
// read (portalUploadRefusal, run ahead of the route's body parser). Every job, placed or
// not, is an intake row staff see in the Email intake lists (emailIntake.recordPortalUpload).
//
// WHAT GOES BACK TO THE PAGE: the job's address, each file's box (or why it was refused) and the
// documents still missing, in words. Never a project id, a parse, a reading or another job.
// ---------------------------------------------------------------------------
import type { NextFunction, Request, Response } from "express";
import type { AppDb } from "./db";
import { formatProjectAddress } from "./clientNotifier";
import {
  INTAKE_SLOTS, PORTAL_UPLOAD_SENDER, placeIntakeJob, recordPortalUpload,
  type IntakeClient, type IntakeExtractor, type IntakeJobFile, type IntakeJobPlacement, type IntakeSlot,
} from "./emailIntake";
import { PDF_ACCEPT, PHOTO_OR_PDF_ACCEPT } from "./fileTypes";
import { HttpError } from "./httpError";
import { logger } from "./logger";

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

/** Jobs of each client being placed right now. Counted against the day's cap with the rows already
 *  written, so parallel sends on one link cannot each see the same count and all pass it. The check
 *  and the increment run in one synchronous step (submitPortalJob), so no two requests interleave. */
const inFlight = new Map<string, number>();
const CAP_TEXT = "This link has sent as many jobs as it can today. Email the rest to us, or try again tomorrow.";

/** This client's jobs in the last 24 hours, the ones being placed now included. */
function jobsToday(db: AppDb, clientId: string): number {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const written = Number(db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM email_intake_messages WHERE client_id = ? AND sender = ? AND created_at >= ?",
    [clientId, PORTAL_UPLOAD_SENDER, since],
  )?.n ?? 0);
  return written + (inFlight.get(clientId) ?? 0);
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
    accept: { plan_set: PDF_ACCEPT, structural_letter: PDF_ACCEPT, utility_bill: PHOTO_OR_PDF_ACCEPT, meter_photo: PHOTO_OR_PDF_ACCEPT },
  };
}

const SLOT_LABEL: Record<IntakeSlot | "other" | "photo", string> = {
  plan_set: "Plan set",
  structural_letter: "Structural calculations",
  utility_bill: "Utility bill",
  meter_photo: "Meter photo",
  other: "Other document",
  photo: "Photo",
};

export interface PortalUploadFileResult { name: string; slot: string; slotLabel: string; refused?: string }
export interface PortalUploadResult {
  /** created: a new job. attached: the files joined a job at the same address. received: kept for a person to place. */
  outcome: "created" | "attached" | "received";
  address: string;
  files: PortalUploadFileResult[];
  /** In words: what the job still lacks (documents, or a detail we could not read). */
  missing: string[];
  message: string;
}

const RECEIVED_TEXT: Record<string, string> = {
  no_usable_attachments: "None of these files is a PDF or a photo we can use. Our team has been told and will be in touch.",
  address_unreadable: "We could not read the job's address from the plan set, so a person on our team will open it and set the job up. Nothing else is needed from you right now.",
  plan_set_names_another_client: "The plan set names a different company's licence, so a person on our team will check it before the job opens.",
  failed: "Your files are safely with us, but we could not finish reading them. A person on our team will set the job up.",
};

/**
 * Run one job a client sent from their portal page. `files` carry the box each was put in. `page` is
 * all the browser gets; `projectId` is for the server's own staff notice. Throws a 404 for an unknown token or a closed door, 429 past the day's cap, 400 for an empty job.
 */
export async function submitPortalJob(
  db: AppDb,
  token: string,
  files: IntakeJobFile[],
  opts: { extract?: IntakeExtractor } = {},
): Promise<{ page: PortalUploadResult; projectId: string | null }> {
  const client = clientForPortalToken(db, token);
  if (!client) throw new HttpError(404, "Unknown tracking link.");
  if (!portalUploadsEnabled()) throw new HttpError(404, "Sending jobs from this page is not switched on. Email your files to us instead.");
  if (!files.length) throw new HttpError(400, "Add at least one file. The plan set is the one we need most.");
  if (files.length > PORTAL_UPLOAD_MAX_FILES) throw new HttpError(400, `At most ${PORTAL_UPLOAD_MAX_FILES} files in one job.`);
  // RESERVE THE SLOT before the (slow) read: the count and the reservation in one synchronous step.
  if (jobsToday(db, client.id) >= maxJobsPerDay()) throw new HttpError(429, CAP_TEXT);
  inFlight.set(client.id, (inFlight.get(client.id) ?? 0) + 1);

  let placement: IntakeJobPlacement | null = null;
  let row: ReturnType<typeof recordPortalUpload>;
  try {
    try {
      placement = await placeIntakeJob(db, { client, files, extract: opts.extract ?? extractSeam ?? undefined, uploadedBy: `${client.company_name || "Client"} (portal page)`, source: "client_portal" });
    } catch (err) {
      logger.warn("client-portal", `portal upload failed: ${err instanceof Error ? err.message : String(err)}`, { clientId: client.id });
    }
    row = recordPortalUpload(db, { client, files, placement });
  } finally {
    // The row (when written) now counts in its place.
    const n = (inFlight.get(client.id) ?? 1) - 1;
    if (n > 0) inFlight.set(client.id, n); else inFlight.delete(client.id);
  }
  logger.info("client-portal", "client sent a job from the portal page", { clientId: client.id, intakeId: row.id, status: row.status, reason: row.reason || undefined });

  const fileResults: PortalUploadFileResult[] = placement
    ? placement.files.map((f) => ({
      name: f.name,
      slot: f.refused ? "" : String(f.docType || ""),
      slotLabel: f.refused ? "" : SLOT_LABEL[(f.docType || "other") as keyof typeof SLOT_LABEL] ?? SLOT_LABEL.other,
      ...(f.refused ? { refused: f.refused } : {}),
    }))
    : files.map((f, i) => ({ name: String(f.filename || `file-${i + 1}`), slot: f.slot ?? "", slotLabel: f.slot ? SLOT_LABEL[f.slot] : "" }));

  if (!placement || placement.outcome === "unsorted") {
    const reason = placement ? placement.reason : "failed";
    return { page: { outcome: "received", address: "", files: fileResults, missing: [], message: RECEIVED_TEXT[reason] ?? RECEIVED_TEXT.failed }, projectId: null };
  }
  // "Bend, OR, 97701" as people write it: "Bend, OR 97701".
  const address = formatProjectAddress(placement.project).replace(/, ([A-Z]{2}), (\d{5}(?:-\d{4})?)$/, ", $1 $2");
  const page: PortalUploadResult = {
    outcome: placement.outcome,
    address,
    files: fileResults,
    missing: placement.missing,
    message: placement.outcome === "created"
      ? "We are reading the plan set and running our checks. It is on your projects page now, and you can follow it there as it moves."
      : "These files were added to the job we already have at this address.",
  };
  return { page, projectId: placement.projectId };
}

export { INTAKE_SLOTS };
