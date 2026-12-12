// ---------------------------------------------------------------------------
// EMAIL-IN INTAKE (#489, owner request #485).
//
// Every job used to start with a person uploading the plan set and bill in the Parser and
// pressing Save to project. Now an installer can email the job to the intake address with their
// tag — intake+acme@… — and the server creates the project, attaches the files, runs the same
// extraction and local chain as the Parser path, and replies with the project's status link and
// what is still missing. Anything it cannot place waits on the unsorted intake list for a person.
//
// WHICH MESSAGES. Only mail addressed to EMAIL_INTAKE_ADDRESS (To, Cc, Delivered-To or
// X-Original-To), with or without a +tag. That address is distinct from the status-tracking
// tags (permits+acme@…): the poller hands intake mail here and never to the status tracker, and
// mail to any other address never reaches this module. Unset = intake is off.
//
// WHICH CLIENT (rule 6). The tag picks the client (clients.intake_tag), and the org is that
// client's org — never anything the message text or the plan set says. The sender must be one of
// that client's own addresses (contact, business, updates, billing) or an entry an operator added
// to clients.intake_senders; anything else is unsorted, never filed on a guessed client. A
// message whose DMARC result is a fail is unsorted too, and with EMAIL_INTAKE_REQUIRE_AUTH on so is
// one without a passing result from the receiving server (intakeAuth.ts, #510). A plan set whose licence number binds to
// a DIFFERENT client (the parser's exact-CCB auto-assign) is unsorted rather than filed under
// either. A per-client IMAP source (a DB row) only ever matches clients in its own org.
//
// WHICH FILES. Each attachment is sniffed by its bytes (fileTypes.ts) and saved through the same
// saveProjectDocument the documents route uses, so the same type checks apply; a refused file is
// listed in the reply and never drops the others (compare #311). Inline signature images are not
// attachments and are skipped.
//
// THE PARSE. The documents' text is read on the server (batchImport.extractPdfText) and handed to
// extractParserFields — the function behind /api/parser/llm-extract, not a copy. A field the
// model flagged as low-confidence is NOT written (a doubt never becomes a fact on an application);
// it is named in the reply as something we will confirm. Then the project is created exactly as
// the Parser's save creates it (createProject) and the local chain is queued (enqueueStageSteps),
// which splits the plan set and reads a photographed bill as it does for any project.
//
// SAME JOB TWICE. The same street address (and ZIP, when both have one) for the same client within
// EMAIL_INTAKE_DEDUPE_DAYS (default 30) attaches the files to that project instead of making a
// second one; a file already on it (same slot, name and size) is not added again. The same MESSAGE
// is never processed twice: every message is recorded by its Message-ID (else a hash of it), and
// a poll that fails before its read cursor moves reads the same messages again (#539). Intake runs
// in an email_intake job, never inline in the monitor tick.
//
// RULE 2. Reading the customer's own bill at intake is the one allowed read: its text goes to the
// extraction, as on the Parser page. Nothing is logged from it, and the reply never carries the
// account or meter number (labels only, then redactSecretValues with the project's own values).
// The email's own body is never sent to a model.
//
// THE REPLY. Only to a known sender, only once a project was created or attached, to the From
// address (never the incoming message's Reply-To). Scrubbed with the project's own secret values (projectSecretValuesById)
// and the read's; when those cannot be read the reply is withheld, never sent unscrubbed. SMTP_HOST + SMTP_FROM set and PUBLIC_BASE_URL set → sent; otherwise a
// DRAFT communication on the project, like every other client email. EMAIL_INTAKE_AUTO_REPLY=off
// or CLIENT_NOTIFICATIONS=off keeps it a draft.
//
// THE WAY BACK TO THE JOB (#540). The reply asks for what is still missing ("reply with these"), so
// a Reply must come back HERE, not to SMTP_FROM (the status tracker's mailbox, which ignores
// attachments). The reply carries Reply-To: intake+<the client's own tag>@<intake domain> — only the
// tag, nothing secret (rule 2) — and a Message-ID of our own that names the project it answers
// (intakeReplyMessageId). A message that comes back with that id in its In-Reply-To or References
// attaches to THAT project, even when its files carry no readable address (a bill photo alone):
// only after the tag, the sender and its authentication chose the client, only a project of that
// same client in that same org (rule 6), never an archived one, and never when the files read a
// DIFFERENT street (a new job sent as a reply is still a new job). Otherwise the normal path runs:
// the same address attaches, a new one creates.
//
// UNSORTED NEVER SITS UNSEEN (#541). A message that lands unsorted raises ONE staff alert
// (staffAlerts.alertStaffOnUnsortedIntake: the sender's domain, the day and the reason in our own
// words — never the subject, the body or a file name; rule 2), deduped per row. Its raw message is
// kept beside its files, so a person can place it in one step instead of redoing the job in the
// Parser:
//   File under client …  re-runs this same per-message pipeline with the client the person chose
//                        (in the message's own org, else 404: rule 6). The person's choice stands in
//                        for the tag and the sender check — that is what choosing the client means —
//                        and, when it is the row's own reason, for the DMARC check or the plan set's
//                        other licence. Every other check runs again; a message that trips one lands
//                        unsorted again with that reason, for the person to see and decide on.
//   Retry                re-runs a `failed` message exactly as the poll would have.
// The person's name is audited on the row and the project. A reply to a sender the person vouched for
// (not one of the client's own addresses, or one that failed authentication) is kept as a DRAFT on
// the project, never sent automatically. Only an `unsorted` row can be re-run, and only one run per
// row at a time; a placed or dismissed message is never processed again (its key stays recorded).
// ---------------------------------------------------------------------------
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Attachment, ParsedMail } from "mailparser";
import type { AppDb } from "./db";
import { DEFAULT_ORG_ID } from "./db";
import type {
  EmailIntakeFile, EmailIntakeReason, EmailIntakeRunResult, EmailIntakeStatus, EmailIntakeView,
  LLMProvider, ParserExtractionResponse, ParserPayload, ProjectRecord,
} from "../../shared/src/types";
import { PARSE_REVIEW_KEY, parseReviewFromExtraction, raiseParseReviewItem, type UncertainRead } from "./parseReview";
import { disagreeingReadings, documentPlaces, listedReadingsAgree, placesPhrase, readingBacking, type IntakeDocumentTexts } from "./readingCorroboration";
import { redactSecretValues } from "../../shared/src/portalSafety";
import { addAuditLog } from "./audit";
import { enqueueStageSteps } from "./autoStageSteps";
import { classifyDoc, extractPdfLayoutText, extractPdfTextAndPages } from "./batchImport";
import { planSetEvidence, type PlanSetEvidence } from "./intakeTyping";
import { joinSlotDocuments } from "./slotText";
import { isTextlessPdf, modelIntakeLook, type IntakeLook, type LookVerdict } from "./intakeLook";
import { BRAND } from "./clientUpdates";
import { clientEmailsOffFor, ensureStatusShareToken, formatProjectAddress, sendEmail, smtpConfigured, statusShareUrl } from "./clientNotifier";
import { mapEmailText, renderEmail, type EmailContent, type EmailSection } from "./emailLayout";
import { addCommunication } from "./crm";
import { beginDropRead, finishDropRead, sameFilesOnJob, type AttachedReading } from "./attachedReading";
import { clientLinkRefusal } from "./clientLinkGuard";
import { describeKind, isImageKind, looksLikeCad, sniffFileKind } from "./fileTypes";
import { HttpError } from "./httpError";
import { intakeAuthRefusal } from "./intakeAuth";
import { intakeAddressSetting, intakeTagFrom } from "./intakeAddress";
import { id } from "./ids";
import { text } from "./json";
import { logger } from "./logger";
import { fieldAliases, normalizeProject, normalizeTokens } from "./normalize";
import { saveProjectDocument } from "./projectDocuments";
import { askAboutPlanSet, personNamedPlanSetFiles, withReadSourceFlag } from "./planSetChoice";
import { isPlannerSecretKey, projectSecretValuesById, statedNonSecretNumbers } from "./projectSecrets";
import { createProject, getProjectDetail, updateProject } from "./repository";
import { runQcForProject } from "./qc";
import { billFieldConflictReadings, recordBillFieldReadings } from "./billFieldReadings";
import { INTAKE_FIELD_LABELS, createIntakeRequest, missingIntakeFields } from "./intakeRequests";
import { alertStaffOnUnsortedIntake } from "./staffAlerts";
import { INTAKE_LINK_UPLOAD_KEY_PREFIX, PLAN_SET_ASKED_AUDIT_ACTION, PORTAL_UPLOAD_KEY_PREFIX, PORTAL_UPLOAD_SENDER } from "./portalUploadRows";
import { backendDataDir } from "./statePaths";
import { nowIso } from "./time";

type Row = Record<string, unknown>;
const ACTOR = "email intake";
const MAX_FILES = 20;

/** `html`: the layout part (emailLayout.ts), rendered from the same scrubbed content as `body`. */
export type IntakeSender = (to: string, subject: string, body: string, html?: string, headers?: IntakeReplyHeaders) => Promise<void>;
/** The reply's way back to the job (#540): Reply-To intake+<tag>@… and a Message-ID naming the project. */
export interface IntakeReplyHeaders { replyTo?: string; messageId?: string }
/** `documents.planSetPdf`: the plan set's own bytes, for the image-only pages its text layer cannot
 *  reach (parserExtraction.extractParserFieldsFromDocuments). A separate argument, so the first
 *  stays the documents' TEXT and nothing else (rule 2: never the email body). */
export type IntakeExtractor = (
  input: { planText: string; utilityBillText: string; structuralLetterText: string },
  orgId: string,
  documents?: { planSetPdf?: Uint8Array },
) => Promise<ParserExtractionResponse>;

export interface IntakeOptions {
  /** Org of the polling source. A DB-row IMAP source passes its org and `restrictToOrg`; the
   *  central (env) inbox and Gmail are operator-level and match a tag in any org. */
  sourceOrgId?: string;
  restrictToOrg?: boolean;
  /** Test doors: the model read and the mail send. Production uses extractParserFields / SMTP. */
  extract?: IntakeExtractor;
  /** The content look for files no name types (#412). Tests pass their own; default the model's. */
  look?: IntakeLook;
  send?: IntakeSender;
}

// ---------------------------------------------------------------------------
// The intake address.
// ---------------------------------------------------------------------------

// The address predicate itself lives in the leaf intakeAddress.ts, so goLiveCheck asks the very
// question the poller routes by (#559) without importing this module.
export { intakeAddressSetting, intakeTagFrom };

/** Intake is configured (EMAIL_INTAKE_ADDRESS is an address). */
export function intakeEnabled(): boolean {
  return intakeAddressSetting() !== null;
}

/** Where a client's Reply to the intake acknowledgement goes (#540): the intake address with the
 *  client's OWN tag, so the reply comes back through intake to the same client. Null when intake is
 *  off or the client has no tag: the bare intake address would land the reply unsorted (no_tag), so
 *  then no Reply-To is set at all. */
export function intakeReplyToAddress(db: AppDb, clientId: string, addr = intakeAddressSetting()): string | null {
  if (!addr) return null;
  const tag = text(db.get<Row>("SELECT intake_tag FROM clients WHERE id = ?", [clientId])?.intake_tag).trim().toLowerCase();
  return tag ? `${addr.local}+${tag}@${addr.domain}` : null;
}

const REPLY_REF_RE = /<intake-reply\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[0-9a-f]+@([^<>\s@]+)>/gi;

/** The acknowledgement's own Message-ID: it names the project it answers, so a reply to it (whose
 *  In-Reply-To / References carry it back) reaches that project (#540). The project id is not a
 *  secret (the status link's token is); the random part keeps every acknowledgement's id unique. */
export function intakeReplyMessageId(projectId: string, addr = intakeAddressSetting()): string | undefined {
  if (!addr || !/^[0-9a-f-]{36}$/i.test(projectId)) return undefined;
  return `<intake-reply.${projectId.toLowerCase()}.${crypto.randomBytes(8).toString("hex")}@${addr.domain}>`;
}

/** The projects a message says it answers: our own acknowledgement ids (intakeReplyMessageId) in
 *  its In-Reply-To first, then its References newest first. Ids minted for another domain are
 *  not ours and are ignored. Only candidates: placeIntakeJob holds each to the chosen client. */
export function answeredProjectIds(parsed: Pick<ParsedMail, "inReplyTo" | "references">, addr = intakeAddressSetting()): string[] {
  if (!addr) return [];
  const refs = Array.isArray(parsed.references) ? parsed.references.join(" ") : String(parsed.references ?? "");
  const ordered = [String(parsed.inReplyTo ?? ""), ...refs.split(/\s+/).reverse()].join(" ");
  const out: string[] = [];
  for (const m of ordered.matchAll(REPLY_REF_RE)) {
    const projectId = m[1].toLowerCase();
    if (m[2].toLowerCase() === addr.domain && !out.includes(projectId)) out.push(projectId);
  }
  return out;
}

const ADDRESS_RE = /[^\s<>,;:"'()[\]]+@[^\s<>,;:"'()[\]]+/g;

/** A header as plain text, whatever shape mailparser gave it (a string, an address object, a
 *  structured { value } header, or an array of those when the header repeats). */
function flatHeader(v: unknown): string {
  if (v == null) return "";
  if (Array.isArray(v)) return v.map(flatHeader).join(" ");
  if (typeof v === "object") {
    const o = v as { text?: unknown; value?: unknown };
    return o.text != null ? String(o.text) : flatHeader(o.value);
  }
  return String(v);
}
function headerText(parsed: ParsedMail, name: string): string {
  return flatHeader(parsed.headers?.get(name) as unknown);
}

/** Each occurrence of a repeated header, in message order (top first), as plain text. */
function headerValues(parsed: ParsedMail, name: string): string[] {
  const v = parsed.headers?.get(name) as unknown;
  return (v == null ? [] : Array.isArray(v) ? v : [v]).map(flatHeader).filter((t) => t.trim());
}

/** Every address the message was delivered to: To, Cc, and the Delivered-To / X-Original-To a
 *  server adds (the only trace of a Bcc). */
export function messageRecipients(parsed: ParsedMail): string[] {
  const out: string[] = [];
  for (const field of [parsed.to, parsed.cc]) {
    for (const obj of field ? (Array.isArray(field) ? field : [field]) : []) {
      for (const a of obj.value ?? []) if (a.address) out.push(a.address);
    }
  }
  for (const name of ["delivered-to", "x-original-to"]) out.push(...(headerText(parsed, name).match(ADDRESS_RE) ?? []));
  return out.map((a) => a.toLowerCase());
}

/** Is this parsed message addressed to the intake address? */
export function isIntakeMessage(parsed: ParsedMail): boolean {
  return intakeTagFrom(messageRecipients(parsed)) !== null;
}

// ---------------------------------------------------------------------------
// Client and sender.
// ---------------------------------------------------------------------------

export interface IntakeClient {
  id: string; org_id: string; company_name: string;
  contact_email: string; business_email: string; updates_inbox: string; billing_contact_email: string; intake_senders: string;
}
type ClientRow = IntakeClient;

/** The client with this id IN THIS ORG, else null (rule 6: a person's choice of client never
 *  reaches across orgs — "File under client" and the bulk job-folder drop both ask this). */
export function intakeClientInOrg(db: AppDb, clientId: string, orgId: string): IntakeClient | null {
  return db.get<IntakeClient>(
    "SELECT id, org_id, company_name, contact_email, business_email, updates_inbox, billing_contact_email, intake_senders FROM clients WHERE id = ? AND org_id = ?",
    [String(clientId || ""), orgId],
  ) ?? null;
}

function clientsForTag(db: AppDb, tag: string, opts: IntakeOptions): ClientRow[] {
  const sql = "SELECT id, org_id, company_name, contact_email, business_email, updates_inbox, billing_contact_email, intake_senders FROM clients WHERE intake_tag = ?";
  return opts.restrictToOrg
    ? db.query<ClientRow>(`${sql} AND org_id = ?`, [tag, opts.sourceOrgId || DEFAULT_ORG_ID])
    : db.query<ClientRow>(sql, [tag]);
}

/** The client's own addresses plus its intake_senders entries ("@domain" allows a whole domain). */
export function senderIsKnown(client: Pick<ClientRow, "contact_email" | "business_email" | "updates_inbox" | "billing_contact_email" | "intake_senders">, sender: string): boolean {
  const from = sender.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(from)) return false;
  const entries = [client.contact_email, client.business_email, client.updates_inbox, client.billing_contact_email, ...String(client.intake_senders || "").split(/[\s,;]+/)]
    .map((e) => String(e || "").trim().toLowerCase())
    .filter(Boolean);
  const domain = from.slice(from.lastIndexOf("@"));
  return entries.some((e) => (e.startsWith("@") ? e === domain : e === from));
}


// ---------------------------------------------------------------------------
// Attachments.
// ---------------------------------------------------------------------------

export interface WorkingFile extends EmailIntakeFile {
  content: Buffer;
  kind: string;
  pdfText: string;
  /** Placed by the box a person put it in: nothing typed later (its pages, its name, the reader's
   *  word) moves it. */
  boxed?: boolean;
  /** A PDF's own evidence of being a plan set (intakeTyping.planSetEvidence). Absent on an image. */
  planEvidence?: PlanSetEvidence;
  /** What the content look said of a file its name did not type, or why it was not looked at (#412).
   *  Absent on a file that needed no look (boxed, named, a text PDF). */
  looked?: LookVerdict;
}

/** One file handed to the per-job pipeline: an email's attachment, a file in one job folder of
 *  a bulk drop (#538), or a file a client put in a labelled box on their portal page. Its name and
 *  bytes, plus, from the portal page only, the box it was put in: nothing else about where it came
 *  from is read. */
export interface IntakeJobFile { filename?: string; content: Buffer | Uint8Array; slot?: IntakeSlot }

/** THE BOXES A CLIENT FILLS ON THEIR PORTAL PAGE, each the document type it lands as. A file in a box
 *  goes to that slot (when its kind fits) instead of being guessed from its name; the guess is still
 *  what places every file that came without a box. "other" (owner 2026-12-07) is the box for
 *  anything else the job has (spec sheets, HOA letter, site photos): it names NO slot, so a file in
 *  it is sorted exactly as an emailed attachment is (it can still be found to be the bill, or the
 *  plan set when the plan set box is empty). */
export const INTAKE_SLOTS = ["plan_set", "structural_letter", "utility_bill", "meter_photo", "other"] as const;
export type IntakeSlot = typeof INTAKE_SLOTS[number];
export function isIntakeSlot(v: unknown): v is IntakeSlot {
  return typeof v === "string" && (INTAKE_SLOTS as readonly string[]).includes(v);
}
/** Which kinds each box takes. A plan set and structural calcs are submitted as PDFs; a bill or a
 *  meter shot may be a PDF or a photo. */
function slotRefusal(slot: IntakeSlot, kind: string): string | undefined {
  if (slot === "plan_set" || slot === "structural_letter") {
    return kind === "pdf" ? undefined : `The ${slot === "plan_set" ? "plan set" : "structural calculations"} must be a PDF.`;
  }
  return kind === "pdf" || isImageKind(kind as Parameters<typeof isImageKind>[0]) ? undefined : "Send a PDF or a photo.";
}

function maxFileBytes(): number {
  const mb = Number(process.env.EMAIL_INTAKE_MAX_FILE_MB || 100);
  return (Number.isFinite(mb) && mb > 0 ? mb : 100) * 1024 * 1024;
}

/** The message's real attachments: an inline image a signature or a quoted reply embeds
 *  (cid:, multipart/related) is part of the body, not a file the installer sent. */
function realAttachments(parsed: ParsedMail): Attachment[] {
  return (parsed.attachments ?? []).filter((a) => !(a.related || (a.contentDisposition === "inline" && a.cid && /^image\//i.test(a.contentType || ""))));
}

/** A PDF's text (as extractPdfText gives it) and each page's own text, from one parse. */
async function pdfTextOf(content: Buffer): Promise<{ text: string; pages: string[] }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "email-intake-"));
  try {
    const file = path.join(dir, "doc.pdf");
    fs.writeFileSync(file, content);
    const { text, pages } = await extractPdfTextAndPages(file, INTAKE_PDF_MAX_PAGES);
    return { text, pages };
  } catch {
    return { text: "", pages: [] }; // an encrypted or broken PDF reads as a scan: kept, never parsed
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
/** How many pages of a PDF this door reads the text of. Pages past it are NAMED as not read. */
const INTAKE_PDF_MAX_PAGES = 60;

/**
 * THE PLAN SET'S TEXT AS THE MODEL IS GIVEN IT: page-marked and in reading order
 * (batchImport.extractPdfLayoutText — the reader the Parser page runs), where pdfTextOf's
 * stream-order run is what slots and classifies the files. null when it cannot be built: the
 * caller then falls back to the stream-order text, as before.
 */
async function planLayoutTextOf(content: Buffer): Promise<{ text: string; pageCount: number; pagesRead: number } | null> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "email-intake-"));
  try {
    const file = path.join(dir, "doc.pdf");
    fs.writeFileSync(file, content);
    return await extractPdfLayoutText(file, INTAKE_PDF_MAX_PAGES);
  } catch {
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * WHY NO SLOT CAN TAKE THIS FILE, from its bytes, name and box alone (no text is read), or undefined
 * when it is usable. The ONE refusal ladder: sortAttachments runs it before reading any text, and the
 * portal send runs it before answering, so the client is told at once that a file is empty or not
 * a PDF or a photo (clientPortalUpload.submitPortalJob). `i` is the file's place in the job.
 */
export function intakeFileRefusal(a: IntakeJobFile, i: number): string | undefined {
  const name = (a.filename || `attachment-${i + 1}`).trim().slice(0, 200);
  const content = Buffer.isBuffer(a.content) ? a.content : Buffer.from(a.content ?? []);
  const kind = sniffFileKind(content);
  if (i >= MAX_FILES) return `More than ${MAX_FILES} files in one job; send the rest separately.`;
  if (!content.length) return "The file is empty.";
  if (content.length > maxFileBytes()) return `Larger than ${Math.round(maxFileBytes() / 1024 / 1024)} MB.`;
  if (looksLikeCad(name, kind)) return "A CAD drawing, not a submittable document: export the plan set to PDF and send that.";
  if (kind !== "pdf" && !isImageKind(kind)) return `${describeKind(kind, name)}, not a PDF or a photo.`;
  if (a.slot) return slotRefusal(a.slot, kind);
  return undefined;
}

/** The job's files, each with its slot, and what the door did with them that a person must be told
 *  (a second plan set left unread): lines for the parse-review record, never a reason to stop. */
export interface SortedFiles { files: WorkingFile[]; notes: string[] }

/** Sniff, refuse what no slot can take, read each PDF's text, and give every usable file a slot.
 *  `look` is the content look for the files no name types (#412); without one nothing looks inside,
 *  and those files are marked NOT CHECKED rather than left to read as "no bill here". */
export async function sortAttachments(attachments: IntakeJobFile[], look?: IntakeLook): Promise<SortedFiles> {
  return sortWorkingFiles(workingFilesOf(attachments), look);
}

/** Sniff and refuse each file and take its box: nothing is read and no model is asked. */
function workingFilesOf(attachments: IntakeJobFile[]): WorkingFile[] {
  return attachments.map((a, i) => {
    const name = (a.filename || `attachment-${i + 1}`).trim().slice(0, 200);
    const content = Buffer.isBuffer(a.content) ? a.content : Buffer.from(a.content ?? []);
    const f: WorkingFile = { name, size: content.length, content, kind: sniffFileKind(content), pdfText: "" };
    const refused = intakeFileRefusal(a, i);
    if (refused) f.refused = refused;
    // The box the client put it in IS its slot: no guess from the name overrides a person's choice.
    // The Other box is not a choice of slot: its files are sorted below as if they came by email.
    if (!f.refused && a.slot && a.slot !== "other") { f.docType = a.slot; f.boxed = true; }
    return f;
  });
}

async function sortWorkingFiles(files: WorkingFile[], look?: IntakeLook): Promise<SortedFiles> {
  const notes: string[] = [];
  for (const f of files) {
    if (f.refused || f.kind !== "pdf") continue;
    const read = await pdfTextOf(f.content);
    f.pdfText = read.text;
    f.planEvidence = planSetEvidence(read.pages);
  }
  const usable = files.filter((f) => !f.refused);
  const base = (f: WorkingFile) => path.basename(f.name, path.extname(f.name));
  // A PLAN SET IS KNOWN BY ITS OWN PAGES, BEFORE ANY NAME OR PHRASE IS READ (#414). A set named
  // "…Stamped_Plans.pdf" went to the letter slot on its name, and a set whose cover prints "METER
  // NUMBER" went to the bill slot on that phrase (7 of 19 real sets, whatever the name), and the
  // whole plan read was lost with nothing said. A PDF holding a set's core (its sheet index, or a
  // one-line and a site plan among its sheets) takes none of the name rules below.
  const drawn = new Set(usable.filter((f) => !f.docType && f.kind === "pdf" && f.planEvidence?.isPlanSet));
  for (const f of usable) {
    if (f.docType || drawn.has(f)) continue; // placed by its box, or a plan set by its own pages
    if (/meter/i.test(base(f)) && !/bill|statement/i.test(base(f))) f.docType = "meter_photo";
    else if (f.kind === "pdf" ? classifyDoc(f.name, f.pdfText) === "utility_bill" : /bill|statement|invoice|account/i.test(base(f))) f.docType = "utility_bill";
    else if (f.kind === "pdf" && /struct|engineer|stamp|letter|calc/i.test(base(f))) f.docType = "structural_letter";
  }
  // THE CONTENT LOOK (#412): a file no rule above could type — a photo with a camera's name, a PDF
  // with no text layer and no telling name — is looked at once, and only such a file: a boxed file,
  // a named one and a text PDF never reach it. It answers bill / meter face / sealed letter / none
  // of these; "none" and "not checked" leave the file exactly where it was going (a photo; a PDF
  // still in the running for the plan set below).
  const unnamed = usable.filter((f) => !f.docType && !drawn.has(f) && (f.kind !== "pdf" || isTextlessPdf(f.kind, f.pdfText)));
  if (unnamed.length) {
    const verdicts = look ? await look(unnamed.map((f) => ({ kind: f.kind, content: f.content }))) : [];
    unnamed.forEach((f, i) => {
      const v: LookVerdict = verdicts[i] ?? { checked: false, why: "nothing looked inside" };
      f.looked = v;
      if (!v.checked || v.shows === "none") return;
      if (v.shows === "structural_letter" && f.kind !== "pdf") {
        // The letter slot takes a PDF (slotRefusal): a photo of a letter is said, and stays a photo.
        notes.push(`"${f.name}" looks like an engineer's letter, but a letter must be a PDF: it was kept as a photo. Ask for the PDF.`);
        return;
      }
      f.docType = v.shows;
    });
    const unchecked = unnamed.filter((f) => f.looked && !f.looked.checked);
    const byWhy = new Map<string, string[]>();
    for (const f of unchecked) { const why = f.looked && !f.looked.checked ? f.looked.why : ""; byWhy.set(why, [...(byWhy.get(why) ?? []), f.name]); }
    for (const [why, names] of byWhy) {
      notes.push(`NOT CHECKED for being a bill, a meter photo or a letter (${why}): ${names.slice(0, 6).map((n) => `"${n}"`).join(", ")}${names.length > 6 ? ` and ${names.length - 6} more` : ""}. Open ${names.length === 1 ? "it" : "them"} and set the type under Documents.`);
    }
  }
  // THE PLAN SET is the PDF its own pages say is one. Of several (a set and its stamped copy), the
  // one with the most plan sheets, then the most text: the rest are kept as "other" and SAID, since
  // which of two sets ships is a person's call. With none, it is as before: the PDF with the most
  // text among those not yet placed (a scan has none: then the largest one). Every other PDF is kept
  // as "other"; an image nobody named stays a "photo" — guessing a photo is the bill would hand a
  // meter shot to the bill reader.
  const mostText = (a: WorkingFile, b: WorkingFile) => b.pdfText.length - a.pdfText.length || b.size - a.size;
  const pdfs = usable.filter((f) => f.kind === "pdf" && !f.docType && !drawn.has(f));
  // ONE LOOK NEVER TAKES AWAY THE JOB'S ONLY PLAN SET (#412). A scan with no text layer that the look
  // read as a bill or a letter was, before the look, the job's plan set when no other PDF could be
  // (the largest unplaced PDF), so everything that looks for the plan set (the split, the reviewer's
  // vision checks, the plan-set-absent gate) found it. The look sees its first page only, so with no
  // other candidate the scan stays the plan set, and the look's word is SAID for a person.
  const lookTyped = usable.filter((f) => f.kind === "pdf" && f.looked?.checked && f.docType && f.docType !== "plan_set" && !f.boxed);
  const kept = !usable.some((f) => f.docType === "plan_set") && !drawn.size && !pdfs.length
    ? [...lookTyped].sort(mostText)[0] : undefined;
  if (kept) {
    const said = kept.docType === "utility_bill" ? "a utility bill" : kept.docType === "meter_photo" ? "a meter photo" : "an engineer's letter";
    kept.docType = undefined;
    pdfs.push(kept);
    notes.push(`"${kept.name}" has no text layer and its first page looks like ${said}, but it is the only file that can be this job's plan set, so it was kept as the plan set. If it is not the plan set, set its type under Documents and upload the plan set.`);
  }
  const plan = usable.some((f) => f.docType === "plan_set") ? undefined // a client named their plan set
    : [...drawn].sort((a, b) => (b.planEvidence?.sheetPages ?? 0) - (a.planEvidence?.sheetPages ?? 0) || mostText(a, b))[0] ?? pdfs.sort(mostText)[0];
  if (plan) plan.docType = "plan_set";
  const read = usable.find((f) => f.docType === "plan_set");
  for (const f of drawn) {
    if (f === plan) continue;
    notes.push(`A second plan set is among the files ("${f.name}"). It was kept on the job but NOT read: the plan set that was read is "${read?.name ?? ""}". If the wrong one was read, set each file's type under Documents.`);
  }
  for (const f of usable) if (!f.docType) f.docType = f.kind === "pdf" ? "other" : "photo";
  return { files, notes };
}

/**
 * THE READER SAYS A SLOT HOLDS A PLAN SET (#414). A set whose pages the door could not tell (sheet
 * names it does not know, a thin text layer) can still go to the letter or bill slot on its file
 * name; the model reading that slot then wrote "this is a full plan set" in its notes and nothing
 * acted on it. It now says so as data (misfiledPlanSets), and the file is re-typed: the plan set
 * when the job has none, else kept as "other" (two plan sets: which ships is a person's call).
 * Returns whether anything moved, so the caller reads the job again, ONCE. A file a person put in a
 * box is never moved, and only a PDF can be a plan set.
 */
function retypeOnTheReadersWord(usable: WorkingFile[], said: ParserExtractionResponse["misfiledPlanSets"], notes: string[]): boolean {
  const moved: WorkingFile[] = [];
  for (const m of said ?? []) {
    // The slot's documents as joinSlotDocuments numbered them: its files that have text, in order.
    const f = usable.filter((x) => x.docType === m.slot && x.pdfText.trim())[m.document - 1];
    if (f && f.kind === "pdf" && !f.boxed && !moved.includes(f)) moved.push(f);
  }
  if (!moved.length) return false;
  const best = usable.some((f) => f.docType === "plan_set") ? undefined
    : [...moved].sort((a, b) => b.pdfText.length - a.pdfText.length || b.size - a.size)[0];
  for (const f of moved) {
    const was = f.docType === "utility_bill" ? "a utility bill" : "a structural letter";
    if (f === best) {
      f.docType = "plan_set";
      notes.push(`"${f.name}" was first typed ${was}. The reader said its content is a plan set, so it was re-typed as the plan set and the job was read again.`);
    } else {
      f.docType = "other";
      notes.push(`"${f.name}" was first typed ${was}. The reader said its content is a plan set. This job already has a plan set, so the file was kept as "other" and left out of the second read: set each file's type under Documents if the wrong one was read.`);
    }
  }
  return true;
}

/** Said when a job is created with no plan set among its files (#414): never a silent empty read. */
export const NO_PLAN_SET_NOTE = "No plan set is among this job's files: nothing was read as a plan set. Upload the plan set under Documents.";

// ---------------------------------------------------------------------------
// The parse → project payload.
// ---------------------------------------------------------------------------

/** THE FIELDS THE PARSER PAGE SAVES from a model read: its LLM_SNAPSHOT_KEYS and the keys of its
 *  LLM_FIELD_TARGETS (frontend/parser.html; emailIntake.test fails when the two drift). An
 *  ALLOWLIST, as the page's is: a key the model invents — "client_id", say, from a plan set that
 *  tries to steer it — never reaches createProject (rule 6), and the contractor block (a client
 *  suggestion on the page) and structureDescription (a person's answer there) are not in it. */
export const PARSER_PROJECT_FIELDS: ReadonlySet<string> = new Set([
  "owner", "street", "city", "state", "zip", "ahj", "utility", "account", "meter", "dcKw", "acKw", "interco",
  "moduleMake", "moduleModel", "moduleWattage", "moduleQty", "invMake", "invModel", "invQty", "batteryMake",
  "batteryModel", "batteryQty", "batteryCapacityKwh", "batteryOutputKw", "essInverterModel", "essBreaker", "batteryMode",
  "newModulesOnSchedule", "newModulesOnSld", "roofMaterial", "mounting", "rackingSystem", "roofRafterSpan", "invOutputA",
  "pvMicroMake", "pvMicroModel", "pvMicroQty", "pvMicroOutputA", "inverterSettings", "moduleVoc",
  // The output current's names before #424 (a read made against the old prompt): saved, and moved under
  // the amps keys at createProject (shared/outputAmps).
  "invOutputW", "pvMicroOutputW",
  "moduleIsc", "moduleVocTempCoeff", "pvMicroMaxDcInputV", "modulesPerString", "siteLowTempC",
  "dwellingUnits", "constructionCategory", "invMaxDcInputV", "siteHighTempC", "acConductor",
  "acConductorCount", "acRunLengthFt", "roofMaterialSubtype", "tileAttachmentMethod", "attachmentHardware",
  "busRating", "mainBreaker", "pvBreaker", "acDiscReq", "acDiscMakeModel", "acDiscQty", "acDiscAmps",
  "acDiscFused", "acDiscVoltage", "snow", "deadLoad", "roofRafterSpacing", "roofRafterSize", "woodGrade", "wind", "permitPath", "windSpeed",
  "riskCategory", "lightFrame", "framingType", "roofLayers", "moduleHeightAboveRoof", "gravityWindDesign",
  "manufacturerInstallation", "rafterExceptionCompliant", "moduleFiguresCompliant", "attachmentToFraming",
  "attachmentSpacingIn", "attachmentEdgeSpacingIn", "attachmentsOutsideEdgeZone",
  "standingSeamMethod2Compliant", "moduleListingAgency", "existingSystem", "existingDcKw", "existingAcKw",
  "existingModuleMake", "existingModuleModel", "existingModuleQty", "existingInvMake", "existingInvModel",
  "existingInvQty", "combinedDcKw", "combinedAcKw", "utilitySchedule", "serviceVoltage", "servicePhase",
  "numberOfCircuits", "parcelNumber", "jobValue", "homeownerEmail", "homeownerPhone", "statedValuation",
  "azimuth", "tilt", "roofSlope", "mainServiceRating", "pvArrays", "stampRecommendation",
  "electricalCalcText", "structuralCalcText", "sitePlanNotesText", "roofPlanNotesText", "labelsText",
  "projectDescriptionText", "locateCalloutText",
  "existingBuildingArea", "buildingHeightFeet", "buildingHeightInches", "numberOfStories", "numberOfBuildings",
  "invRatedPowerW", "pvMicroRatedPowerW",
]);

/** The fields that say WHO the job is for and WHERE it and its filings go: the nine ids and every
 *  key normalizeProject reads the same facts from (fieldAliases), so an alias cannot stand in. */
export const IDENTITY_AND_ROUTING_FIELDS: ReadonlySet<string> = new Set([
  "owner", "street", "city", "state", "zip", "ahj", "utility", "account", "meter",
  ...["homeownerName", "projectAddress", "ahj", "utility", "accountNumber", "meterNumber"].flatMap((canonical) => [canonical, ...(fieldAliases[canonical] ?? [])]),
]);
/** A low-confidence reading of this field is never saved unattended, whatever kind the model gave it. */
export const withheldWhenLow = (key: string): boolean => IDENTITY_AND_ROUTING_FIELDS.has(key) || isPlannerSecretKey(key);

/**
 * Every confident extracted value the Parser page would save, keyed by its own field ids
 * (normalizeProject reads them).
 *
 * A LOW-CONFIDENCE FIELD IS NEVER A FACT HERE, AND NEVER LOST. Nobody is at this door to confirm
 * a value, so a field the model listed in lowConfidenceFields is WITHHELD from the payload
 * (`unsure`, as before) — but its reading, kind, reason and evidence now come back in `uncertain`,
 * which placeIntakeJob saves with the project (parseReview.ts) and raises in the review queue.
 * Before this the reading was dropped and only the field name reached the audit log, so a person
 * saw a blank field and a "clean" parse.
 * ONE KIND IS KEPT: a field whose every uncertainty row says `unconfirmed`. The prompt defines that
 * as a value PRINTED beside its label and merely not repeated on a second document — stated, not
 * guessed. It is saved and still listed (`saved: true`). A low-confidence field with no uncertainty
 * row, or with any other kind, stays withheld.
 * ONE MORE IS KEPT (#413, owner ruling 2026-12-02): a reading a SECOND SOURCE BACKS. The answer comes
 * from the documents' own text (readingCorroboration.ts), not from the model's label for its own
 * confidence, which is what made the same evidence save on one job and withhold on the next: an
 * equipment name or model that is printed in the reader's own excerpt and on a second page, the bill
 * or the letter, with no different value anywhere, is saved and listed with where it is printed.
 * Without `documents` (a caller that holds no text) nothing is backed and the rule above stands alone.
 * NEVER FOR WHO AND WHERE (withheldWhenLow): the owner, the address, the AHJ, the utility, the
 * account and the meter decide which job this is and where its filings go. The kind is the model's
 * own label, and nothing here checks it against the page (the Parser page does, with a person
 * looking). So a low-confidence one of these is ALWAYS withheld, whatever its kind — a job with no
 * address then lands unsorted for a person, as it always did — and its reading still goes to
 * `uncertain` for the record. Being printed on every sheet does not change that (the ruling keeps
 * these strict): where it is printed is recorded, and the review item offers the value for one click.
 */

export function payloadFromExtraction(
  extraction: Pick<ParserExtractionResponse, "fields" | "lowConfidenceFields" | "uncertainties" | "conflicts">,
  /** The documents' own text, as this door read it: where a second printing of a reading is looked for. */
  documents?: IntakeDocumentTexts | null,
): { payload: ParserPayload; unsure: string[]; uncertain: UncertainRead[] } {
  const payload: ParserPayload = {};
  const unsure: string[] = [];
  const uncertain: UncertainRead[] = [];
  const low = new Set(extraction.lowConfidenceFields ?? []);
  const places = documentPlaces(documents);
  for (const [key, field] of Object.entries(extraction.fields ?? {})) {
    if (!PARSER_PROJECT_FIELDS.has(key)) continue;
    const value = field?.value;
    if (value == null || value === "" || (Array.isArray(value) && !value.length)) continue;
    if (low.has(key)) {
      const rows = (extraction.uncertainties ?? []).filter((u) => u?.field === key);
      const identity = withheldWhenLow(key);
      const statedOnly = !identity && rows.length > 0 && rows.every((u) => u.kind === "unconfirmed");
      const excerpt = field?.evidence?.excerpt;
      // An account / meter reading is never searched for or described (rule 2): it has no backing.
      const backing = isPlannerSecretKey(key) ? null : readingBacking(key, { value, excerpt }, places);
      // Two different values on the documents go to a person, whatever else is printed twice. A
      // "conflicting" label with nothing listed to compare is still a disagreement nobody checked.
      const disagree = disagreeingReadings(extraction.conflicts, key, value).length > 0
        || (rows.some((u) => u.kind === "conflicting") && !listedReadingsAgree(extraction.conflicts, key, value));
      const backed = !identity && !disagree && Boolean(backing?.backed);
      const saved = statedOnly || backed;
      uncertain.push({
        field: key, value,
        kind: rows.find((u) => u.kind !== "unconfirmed")?.kind ?? rows[0]?.kind ?? "unsure",
        reason: rows.map((u) => u.reason).filter(Boolean).join(" ") || "the read marked this value low confidence and gave no reason",
        sheet: field?.evidence?.sheet, excerpt,
        saved,
        ...(backing?.printedOn.length ? { printedOn: placesPhrase(backing.printedOn) } : {}),
      });
      if (!saved) { unsure.push(key); continue; }
    }
    payload[key] = value as ParserPayload[string];
  }
  // The page fills its Racking box from the racking callouts' product (LLM_FIELD_TARGETS), and its
  // save sends that box as `racking`.
  if (payload.rackingSystem != null && payload.racking == null) payload.racking = payload.rackingSystem;
  return { payload, unsure, uncertain };
}

/** The street line, normalised: what "the same address" compares. */
function streetKey(address: string): string {
  return normalizeTokens(String(address || "").split(",")[0]);
}

function dedupeDays(): number {
  const n = Number(process.env.EMAIL_INTAKE_DEDUPE_DAYS || 30);
  return Number.isFinite(n) && n >= 0 ? n : 30;
}

/** The client's project at the same street (and ZIP when both have one) created within the window. */
export function recentProjectAtAddress(db: AppDb, orgId: string, clientId: string, project: Pick<ProjectRecord, "projectAddress" | "zip">): string | null {
  const key = streetKey(project.projectAddress);
  if (!key) return null;
  const since = new Date(Date.now() - dedupeDays() * 86_400_000).toISOString();
  const rows = db.query<Row>(
    `SELECT id, project_address, zip FROM projects
     WHERE org_id = ? AND client_id = ? AND created_at >= ? AND COALESCE(archived_at, '') = ''
     ORDER BY created_at DESC`,
    [orgId, clientId, since],
  );
  const hit = rows.find((r) => sameAddress({ projectAddress: text(r.project_address), zip: text(r.zip) }, project));
  return hit ? text(hit.id) : null;
}

/** The same street, and the same ZIP when both have one: what "the same job" means. */
function sameAddress(a: Pick<ProjectRecord, "projectAddress" | "zip">, b: Pick<ProjectRecord, "projectAddress" | "zip">): boolean {
  const key = streetKey(b.projectAddress);
  const za = String(a.zip || "").trim();
  const zb = String(b.zip || "").trim();
  return Boolean(key) && streetKey(a.projectAddress) === key && (!za || !zb || za === zb);
}

/** The first of the candidate projects that is THIS client's, in THIS org, and not archived (#540). */
function answeredProject(db: AppDb, orgId: string, clientId: string, candidates: string[]): { id: string; projectAddress: string; zip: string } | null {
  for (const candidate of candidates) {
    const row = db.get<Row>(
      "SELECT id, project_address, zip FROM projects WHERE id = ? AND org_id = ? AND client_id = ? AND COALESCE(archived_at, '') = ''",
      [candidate, orgId, clientId],
    );
    if (row) return { id: text(row.id), projectAddress: text(row.project_address), zip: text(row.zip) };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Records.
// ---------------------------------------------------------------------------

const REASON_TEXT: Record<EmailIntakeReason, string> = {
  no_tag: "Sent to the intake address without a client tag (intake+<tag>@…), so no client could be chosen.",
  unknown_tag: "No client has this intake tag.",
  ambiguous_tag: "More than one client has this intake tag.",
  unknown_sender: "The sender is not one of this client's addresses. Add it to the client's intake senders if it should be.",
  sender_not_authenticated: "The From address could not be verified: the sender's domain failed its DMARC check, or EMAIL_INTAKE_REQUIRE_AUTH is on and the mail server recorded no passing result for it.",
  no_usable_attachments: "None of the attachments is a PDF or a photo we can use.",
  address_unreadable: "The project address could not be read from the documents (a scanned plan set, or no plan set). Open the files in the Parser.",
  plan_set_names_another_client: "The plan set's licence number belongs to a different client than the tag.",
  failed: "Processing failed; the files are kept here.",
};

function intakeDir(rowId: string): string {
  return path.join(backendDataDir(), "email-intake", rowId);
}

/** The kept raw message (what a re-run reads) and how its poll was scoped (#541). */
const RAW_FILE = "message.eml";
const SOURCE_FILE = "source.json";
interface KeptSource { sourceOrgId: string; restrictToOrg: boolean }

/** Keep an unplaced message whole, so "File under client" and "Retry" re-run the real pipeline on
 *  the real headers (authentication results included), not on a reconstruction. */
function keepRaw(rowId: string, raw: Buffer, opts: IntakeOptions): void {
  const dir = intakeDir(rowId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, RAW_FILE), raw);
  const source: KeptSource = { sourceOrgId: opts.sourceOrgId || DEFAULT_ORG_ID, restrictToOrg: Boolean(opts.restrictToOrg) };
  fs.writeFileSync(path.join(dir, SOURCE_FILE), JSON.stringify(source));
}

function hasRaw(rowId: string): boolean {
  return fs.existsSync(path.join(intakeDir(rowId), RAW_FILE));
}

/** Reasons a person can place by choosing the client (the rest need different files, or a Retry). */
const FILEABLE_REASONS: ReadonlySet<string> = new Set<EmailIntakeReason>([
  "no_tag", "unknown_tag", "ambiguous_tag", "unknown_sender", "sender_not_authenticated", "plan_set_names_another_client",
]);
/** Reasons a person's "File under client" overrides only when it is the row's OWN reason: each is a
 *  check the person must have seen named before vouching past it. */
const OVERRIDABLE_ONLY_WHEN_SEEN: ReadonlySet<string> = new Set<EmailIntakeReason>(["sender_not_authenticated", "plan_set_names_another_client"]);

function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 120) || "file";
}

/** `stored`: where the kept copy is on disk. `slot`: the box a client put it in on their portal
 *  page (the background read places it there). Neither ever leaves the server (mapRow). */
interface StoredFile extends EmailIntakeFile { stored?: string; slot?: IntakeSlot }

/** #736: the audit action "Ask the client for a new plan set" writes; the tracker reads it. */
export const PLAN_SET_ASKED_ACTION = PLAN_SET_ASKED_AUDIT_ACTION;

/** #736: WHAT IS IN THE PORTAL'S PLAN SET BOX WHEN IT IS NOT A PLAN SET. A photo; or a PDF with no plan
 *  sheets (intakeTyping.planSetEvidence) whose text reads as a utility bill. A scanned PDF with no text
 *  is not called anything here: the unreadable-address reason already says so. Read from what the
 *  background read already has (no model, no second read). */
const BILL_WORDS = /\b(?:kwh|billing period|amount due|account number|service period|meter read|total due|due date|statement date)\b/gi;
export function planSetBoxMismatch(f: Pick<WorkingFile, "kind" | "pdfText" | "planEvidence" | "refused">, slot: string | undefined): "photo" | "bill" | null {
  if (slot !== "plan_set" || f.refused) return null;
  if (isImageKind(f.kind as never)) return "photo";
  if (f.kind !== "pdf" || f.planEvidence?.isPlanSet) return null;
  const hits = new Set((String(f.pdfText || "").match(BILL_WORDS) ?? []).map((m) => m.toLowerCase()));
  return hits.size >= 2 ? "bill" : null;
}

/** When a person asked this portal upload's client for a new plan set, or null. */
function planSetAskedAt(db: AppDb, rowId: string): string | null {
  const r = db.get<Row>("SELECT created_at FROM audit_logs WHERE action = ? AND details LIKE ? ORDER BY created_at DESC LIMIT 1",
    [PLAN_SET_ASKED_ACTION, `%"intakeId":"${rowId.replace(/[%"\\]/g, "")}"%`]);
  return r ? text(r.created_at) : null;
}

function mapRow(row: Row, db?: AppDb): EmailIntakeView {
  let files: StoredFile[] = [];
  try { files = JSON.parse(text(row.files_json) || "[]"); } catch { files = []; }
  const reason = text(row.reason) as EmailIntakeReason | "";
  const rerunnable = text(row.status) === "unsorted" && hasRaw(text(row.id));
  const portalUpload = text(row.message_key).startsWith(PORTAL_UPLOAD_KEY_PREFIX);
  return {
    id: text(row.id),
    status: text(row.status) as EmailIntakeStatus,
    reason,
    reasonText: reason ? REASON_TEXT[reason] ?? reason : "",
    sender: text(row.sender),
    intakeTag: text(row.intake_tag),
    subject: text(row.subject),
    clientId: text(row.client_id) || null,
    projectId: text(row.project_id) || null,
    files: files.map(({ stored: _stored, slot: _slot, ...f }) => f),
    replyStatus: text(row.reply_status),
    receivedAt: text(row.received_at),
    createdAt: text(row.created_at),
    canFile: rerunnable && FILEABLE_REASONS.has(reason),
    canRetry: rerunnable && reason === "failed",
    ...(portalUpload ? { portalUpload: true, planSetAskedAt: db && text(row.status) === "unsorted" ? planSetAskedAt(db, text(row.id)) : null } : {}),
  };
}

/**
 * #736: "ASK THE CLIENT FOR A NEW PLAN SET" — one click on an unsorted portal upload. Recorded (with
 * the person's name) and shown on the client's own tracker at once, on the upload's "Just sent" card,
 * in fixed words. Nothing is emailed from here. A message that came by email, or a row that is no
 * longer unsorted, is refused; a row outside the caller's org is a 404 (rule 6).
 */
export function askClientForPlanSet(db: AppDb, intakeId: string, orgFilter: string | null, by: string): EmailIntakeView {
  const row = rowInScope(db, intakeId, orgFilter);
  if (!text(row.message_key).startsWith(PORTAL_UPLOAD_KEY_PREFIX)) throw new HttpError(409, "Only a job sent from the client's portal page can be asked about on their tracker.");
  if (text(row.status) !== "unsorted") throw new HttpError(409, "Only an unsorted upload can be asked about.");
  if (!planSetAskedAt(db, text(row.id))) {
    addAuditLog(db, null, "human", by || "operator", PLAN_SET_ASKED_ACTION, { intakeId: text(row.id), reason: text(row.reason) });
  }
  return mapRow(db.get<Row>("SELECT * FROM email_intake_messages WHERE id = ?", [text(row.id)])!, db);
}

function insertRow(db: AppDb, row: {
  id: string; key: string; orgId: string; clientId: string | null; projectId: string | null; status: EmailIntakeStatus;
  reason: EmailIntakeReason | ""; sender: string; tag: string; subject: string; files: StoredFile[]; replyStatus: string; receivedAt: string;
}): EmailIntakeView {
  db.run(
    `INSERT INTO email_intake_messages
       (id, message_key, org_id, client_id, project_id, status, reason, sender, intake_tag, subject, files_json, reply_status, received_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [row.id, row.key, row.orgId, row.clientId, row.projectId, row.status, row.reason, row.sender.slice(0, 320), row.tag.slice(0, 80),
      row.subject.slice(0, 240), JSON.stringify(row.files), row.replyStatus, row.receivedAt, nowIso()],
  );
  return mapRow(db.get<Row>("SELECT * FROM email_intake_messages WHERE id = ?", [row.id])!);
}

/** A re-run (#541) writes its outcome onto the message's existing row: the key stays, so the poll
 *  still never reads the message again. */
function updateRow(db: AppDb, row: {
  id: string; orgId: string; clientId: string | null; projectId: string | null; status: EmailIntakeStatus;
  reason: EmailIntakeReason | ""; files: StoredFile[]; replyStatus: string;
}): EmailIntakeView {
  const placed = row.status === "created" || row.status === "attached";
  db.run(
    `UPDATE email_intake_messages SET org_id = ?, client_id = ?, project_id = ?, status = ?, reason = ?, files_json = ?, reply_status = ?, resolved_at = ?
     WHERE id = ?`,
    [row.orgId, row.clientId, row.projectId, row.status, row.reason, JSON.stringify(row.files), row.replyStatus, placed ? nowIso() : "", row.id],
  );
  return mapRow(db.get<Row>("SELECT * FROM email_intake_messages WHERE id = ?", [row.id])!);
}

/** Keep an unplaced message's attachments for the person who will place it. */
function keepFiles(rowId: string, attachments: IntakeJobFile[], working: WorkingFile[] | null): StoredFile[] {
  if (!attachments.length) return [];
  const dir = intakeDir(rowId);
  fs.mkdirSync(dir, { recursive: true });
  return attachments.slice(0, MAX_FILES).map((a, i) => {
    const w = working?.[i];
    const name = w?.name ?? (a.filename || `attachment-${i + 1}`).slice(0, 200);
    const content = Buffer.isBuffer(a.content) ? a.content : Buffer.from(a.content ?? []);
    const out: StoredFile = {
      name, size: content.length, ...(a.slot ? { slot: a.slot } : {}),
      ...(w?.docType ? { docType: w.docType } : {}), ...(w?.refused ? { refused: w.refused } : {}),
      ...(w?.planSetQuestion ? { planSetQuestion: w.planSetQuestion } : {}),
    };
    if (content.length && content.length <= maxFileBytes()) {
      const stored = path.join(dir, `${i + 1}-${safeName(name)}`);
      fs.writeFileSync(stored, content);
      out.stored = stored;
    }
    return out;
  });
}

// ---------------------------------------------------------------------------
// The reply.
// ---------------------------------------------------------------------------

const FIELD_LABELS: Record<string, string> = {
  owner: "Homeowner name", street: "Project address", city: "City", state: "State", zip: "ZIP", ahj: "Permitting jurisdiction (AHJ)",
  utility: "Utility", account: "Utility account number", meter: "Meter number", dcKw: "System size (DC kW)", acKw: "System size (AC kW)",
  moduleMake: "Module make", moduleModel: "Module model", moduleQty: "Module count", invMake: "Inverter make", invModel: "Inverter model",
  moduleWattage: "Module wattage", invQty: "Inverter count", invOutputA: "Inverter output current (A)", invOutputW: "Inverter output current (A)", pvMicroOutputA: "Microinverter output current (A)", invRatedPowerW: "Inverter rated power (W)", pvMicroRatedPowerW: "Microinverter rated power (W)",
  existingBuildingArea: "Existing house floor area (sq ft)", buildingHeightFeet: "Building height (ft)", buildingHeightInches: "Building height (remaining inches)", numberOfStories: "Number of storeys", numberOfBuildings: "Number of buildings",
  batteryMake: "Battery make", batteryModel: "Battery model", batteryQty: "Battery count",
  pvMicroMake: "Microinverter make", pvMicroModel: "Microinverter model", pvMicroQty: "Microinverter count",
  roofMaterial: "Roof material", roofMaterialSubtype: "Roof material type", mounting: "Mounting type", rackingSystem: "Racking system",
  roofRafterSpan: "Rafter span", roofRafterSpacing: "Rafter spacing", roofRafterSize: "Rafter size", woodGrade: "Lumber grade", roofLayers: "Roof layers", framingType: "Roof framing type",
  interco: "Interconnection method", busRating: "Main panel bus rating (A)", mainBreaker: "Main breaker (A)", pvBreaker: "PV breaker (A)",
  snow: "Snow load", wind: "Wind speed", windSpeed: "Wind speed", existingSystem: "Existing solar system",
};

/** A field's name in words for a client email. Every key has one: the table above, else the key
 *  itself split at its capitals ("acRunLengthFt" -> "Ac run length ft"), never the raw camelCase
 *  name (an intake reply once asked a client to double-check "roofMaterial"). */
export function intakeFieldLabel(key: string): string {
  if (FIELD_LABELS[key]) return FIELD_LABELS[key];
  const words = String(key).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : String(key);
}

export function intakeReplyEmail(input: {
  project: ProjectRecord; attached: boolean; link: string; missing: string[]; unsure: string[]; refused: EmailIntakeFile[];
  /** Every secret value to scrub (projectSecretValuesById plus the read's own secret fields). */
  secrets: string[];
  /** ASKED IN THE FIRST REPLY (back-test 2026-11-24: every later client ask carried job value,
   *  homeowner email and phone): the details the documents did not give, with the job's own
   *  no-login form. Labels only, never a value. */
  form?: { url: string; items: string[] };
}): { subject: string; body: string; html: string } {
  const address = formatProjectAddress(input.project) || "your job";
  const sections: EmailSection[] = [];
  if (input.form?.items.length && /^https?:\/\//i.test(input.form.url)) {
    sections.push({
      heading: "Please fill these in on one short form (no login needed)",
      items: input.form.items.map((text, i, all) => (i === all.length - 1 ? { text, url: input.form!.url, linkLabel: "Open the form" } : text)),
    });
  }
  if (input.missing.length) sections.push({ heading: "Still needed — reply with these, or send them in a new email to the same address", items: input.missing });
  if (input.unsure.length) sections.push({ heading: "We will double-check these against your documents before anything is filed", items: input.unsure });
  if (input.refused.length) sections.push({ heading: "Files we could not use", items: input.refused.map((f) => `${f.name}: ${f.refused}`) });
  const content: EmailContent = {
    audience: "client",
    preheader: input.attached
      ? `We received your email for ${address} and added the files to the project.`
      : `We received your email for ${address} and started a new project for it.`,
    eyebrow: "Files received",
    headline: input.attached ? "Files added to your project" : "New project started",
    greeting: "Hello,",
    intro: [input.attached
      ? `We received your email for ${address} and added the files to the project we already have for that address.`
      : `We received your email for ${address} and started a new project for it.`],
    sections,
    action: { label: "View live status", textLabel: "Live status page (no login needed)", url: input.link },
    signoff: ["Thank you,", BRAND],
  };
  const secrets = [...input.secrets, String(input.project.accountNumber ?? ""), String(input.project.meterNumber ?? "")];
  // Both parts from the SCRUBBED content (rule 2), and the text twin once more whole, as before.
  const { text: body, html } = renderEmail(mapEmailText(content, (s) => redactSecretValues(s, secrets)));
  return {
    subject: redactSecretValues(`Received: ${address}`, secrets),
    body: redactSecretValues(body, secrets),
    html,
  };
}

function autoReplyOff(clientId: string | null | undefined): string {
  if (/^(0|false|off)$/i.test(String(process.env.EMAIL_INTAKE_AUTO_REPLY ?? "").trim())) return "EMAIL_INTAKE_AUTO_REPLY is off, so no send was attempted.";
  if (clientEmailsOffFor(clientId)) return "CLIENT_NOTIFICATIONS is off, so no send was attempted.";
  return "";
}

const sendWithLayout: IntakeSender = (to, subject, body, html, headers) => sendEmail(to, subject, body, [], { html, ...headers });

async function reply(db: AppDb, input: { project: ProjectRecord; orgId: string; to: string; subject: string; body: string; html: string; headers: IntakeReplyHeaders; draftOnly?: string }, opts: IntakeOptions): Promise<string> {
  let status: "sent" | "draft" | "failed" = "draft";
  let detail = input.draftOnly || autoReplyOff(input.project.clientId);
  // NO DEAD LINK TO A CLIENT (clientLinkGuard.ts): the other dead bases, and a scan of the reply's links.
  const linkRefusal = clientLinkRefusal({ body: input.body, html: input.html });
  if (detail) { /* stays a draft */ }
  else if (!String(process.env.PUBLIC_BASE_URL ?? "").trim()) detail = "PUBLIC_BASE_URL is not set, so the status link would point at this machine; nothing was sent.";
  // NO DEAD LINK TO A CLIENT (clientLinkGuard.ts): the other dead bases, and a scan of the reply's links.
  else if (linkRefusal) detail = linkRefusal;
  else if (!opts.send && !smtpConfigured()) detail = "SMTP is not configured (SMTP_HOST / SMTP_FROM are unset), so no send was attempted.";
  else {
    try { await (opts.send ?? sendWithLayout)(input.to, input.subject, input.body, input.html, input.headers); status = "sent"; }
    catch (err) { status = "failed"; detail = err instanceof Error ? err.message : String(err); }
  }
  addCommunication(db, {
    projectId: input.project.id, direction: "outbound", channel: "email", subject: input.subject, body: input.body,
    loggedBy: `${ACTOR} (automated)`, deliveryStatus: status, deliveryDetail: detail, recipient: input.to, orgId: input.orgId,
  });
  if (status !== "sent") logger.warn("email-intake", `reply ${status} for project ${input.project.id}: ${detail}`);
  return status;
}

// ---------------------------------------------------------------------------
// One message.
// ---------------------------------------------------------------------------

function messageKey(parsed: ParsedMail, raw: Buffer): string {
  const mid = String(parsed.messageId || "").trim().toLowerCase();
  return mid ? `mid:${mid}` : `sha256:${crypto.createHash("sha256").update(raw).digest("hex")}`;
}

/** THE UNATTENDED DOORS' MODEL READ: the documents' text and the plan set's image-only pages, through
 *  the one function the Parser page's two routes are built from (parserExtraction). `llm` is the
 *  provider (tests pass a fake one, so the real path runs under it). */
export function modelIntakeExtractor(db: AppDb, llm?: LLMProvider): IntakeExtractor {
  return async (input, orgId, documents) => {
    const { createLLMProvider } = await import("./llm");
    const { extractParserFieldsFromDocuments } = await import("./parserExtraction");
    return extractParserFieldsFromDocuments(db, llm ?? createLLMProvider(), { ...input, planSetPdf: documents?.planSetPdf }, orgId);
  };
}

const MISSING_DOCS: Array<[string, string]> = [["plan_set", "The plan set (PDF)"], ["utility_bill", "The customer's utility bill (PDF or photo)"]];
/** The bill line when no bill was typed AND some files could not be looked inside (#412): an unread
 *  file is never worded as a missing bill. */
export function billNotCheckedLabel(notChecked: number): string {
  return `The customer's utility bill (PDF or photo): ${notChecked} file${notChecked === 1 ? "" : "s"} in this job could not be checked for being the bill`;
}
const IDENTITY_FIELDS: Array<[keyof ProjectRecord, string]> = [
  ["homeownerName", "Homeowner name"], ["utility", "Utility"], ["ahj", "Permitting jurisdiction (AHJ)"], ["systemSizeDcKw", "System size (DC kW)"],
];

/**
 * THE DETAILS ONLY THE CLIENT HAS, ASKED IN THE FIRST REPLY. Job value, homeowner email and phone
 * are rarely on the documents, and the job's client form used to be sent only when the automatic
 * chain stopped on the client — often days in (back-test 2026-11-24: all 8 later asks carried these
 * three). So the first reply already links the job's own no-login form (intakeRequests — the same
 * request the later ask reuses, so the client never gets two different links) with what it still
 * lacks, plus any per-job portal question already known. Nothing is asked when nothing is missing,
 * and the form link is only offered when PUBLIC_BASE_URL makes it reachable.
 */
async function firstReplyForm(db: AppDb, projectId: string): Promise<{ url: string; items: string[] } | null> {
  const base = String(process.env.PUBLIC_BASE_URL ?? "").trim().replace(/\/+$/, "");
  if (!base) return null;
  try {
    const fields = missingIntakeFields(db, projectId);
    if (!fields.length) return null;
    const req = await createIntakeRequest(db, projectId, { fields, createdBy: ACTOR, expiresInDays: FIRST_REPLY_FORM_DAYS });
    const items = [
      ...req.fields.map((f) => INTAKE_FIELD_LABELS[f]),
      ...req.questions.map((q) => `Your answer to the portal's question: "${q.label}"`),
    ];
    return items.length ? { url: `${base}${req.path}`, items } : null;
  } catch (err) {
    logger.warn("email-intake", `first-reply form not offered for project ${projectId}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}
const FIRST_REPLY_FORM_DAYS = 30;

/** What the per-job pipeline did with one job's files. */
export type IntakeJobPlacement =
  | { outcome: "unsorted"; reason: Extract<EmailIntakeReason, "no_usable_attachments" | "address_unreadable" | "plan_set_names_another_client">; files: WorkingFile[] }
  | {
    outcome: "created" | "attached"; projectId: string; project: ProjectRecord; files: WorkingFile[];
    extraction: ParserExtractionResponse | null; unsure: string[]; missing: string[]; refused: EmailIntakeFile[];
    /** Attached because the message is a reply to this project's acknowledgement (#540). */
    viaReply: boolean;
    /** What an attaching drop's read changed on the job (#483, attachedReading.ts). */
    reading?: AttachedReading;
    /** Every file was already on this job: nothing was read and nothing changed (#483). */
    sameFiles?: boolean;
  };

/**
 * THE PER-JOB PIPELINE: one job's files, for a client already decided, become a project (or are
 * attached to the same job sent again). Email intake calls it once per message, after the tag, the
 * sender and its authentication have chosen the client; the bulk job-folder drop (#538) calls it
 * once per folder with the client a person chose. ONE pipeline, so the two doors slot, read, dedupe
 * and create alike:
 *   slot the files (sortAttachments) → read the documents' text only (rule 2) → a plan set licensed
 *   to another client stays unsorted → no address stays unsorted → the same address for the same
 *   client within EMAIL_INTAKE_DEDUPE_DAYS attaches, else createProject → save each document →
 *   enqueueStageSteps (the local chain, which stops at ready_to_stage: nothing here touches a portal).
 * The org is the client's (rule 6) and nothing the files say changes it. Throws only on a failure
 * the caller records as `failed`.
 */
/** The values this read gave under a secret key (account, meter, utility ids) — confident or
 *  withheld alike. Held in memory only; never saved by themselves. */
export function readSecretValues(extraction: Pick<ParserExtractionResponse, "fields"> | null | undefined): string[] {
  return Object.entries(extraction?.fields ?? {})
    .filter(([k, f]) => isPlannerSecretKey(k) && (typeof f?.value === "string" || typeof f?.value === "number"))
    .map(([, f]) => String(f.value).trim())
    .filter((v) => v.length >= 4);
}

/**
 * RULE 2 AT THE SAVE (#622). Every TEXT the intake payload will store under a non-secret key — the
 * narratives the read wrote (sitePlanNotesText, electricalCalcText, projectDescriptionText…) and any
 * other prose — is scrubbed of the read's own secret values in place. The secret keys themselves (a
 * confident account or meter the job saves) are never touched. A read value that is a number the job
 * states under a non-secret field (its zip, its house number, a phone: a misread) is not used, so a
 * zip is never scrubbed out of the address line of a narrative.
 */
export function scrubSavedTextWithReadSecrets(payload: ParserPayload, readSecrets: readonly string[]): void {
  const stated = statedNonSecretNumbers({ projectAddress: payload.projectAddress ?? payload.street, zip: payload.zip, parserSnapshot: payload });
  const secrets = readSecrets.filter((v) => !stated.has(v.normalize("NFKC").replace(/\D/g, "")));
  if (!secrets.length) return;
  for (const [key, value] of Object.entries(payload)) {
    if (typeof value !== "string" || !value || isPlannerSecretKey(key)) continue;
    const scrubbed = redactSecretValues(value, secrets);
    if (scrubbed !== value) payload[key] = scrubbed;
  }
}

export async function placeIntakeJob(db: AppDb, input: {
  client: IntakeClient;
  files: IntakeJobFile[];
  extract?: IntakeExtractor;
  /** Who the documents and audit name: "email intake", or the person who filed or dropped them. */
  uploadedBy: string;
  /** project_documents.source: "email_intake", "bulk_drop" or "client_portal". */
  source: string;
  /** A person already saw "the plan set's licence names another client" and vouched past it (#541). */
  otherLicenceVouched?: boolean;
  /** The projects the message says it answers (answeredProjectIds, #540): candidates only, each
   *  held here to this client and its org. */
  answersProjectIds?: string[];
  /** The content look for files no name types (#412). Default: the model's (intakeLook.modelIntakeLook). */
  look?: IntakeLook;
  /** THE JOB THESE FILES ARE FOR, KNOWN BEFORE THE READ (#731): a document the job's own intake link
   *  asked for. Held to THIS client and org and not archived (answeredProject), or the drop throws and
   *  its row goes to a person. The files attach to that job whatever address they read (a bill's
   *  mailing address is not the job's), and never to another one; the same-files checks only stop a
   *  read when the files are already on THIS job. The read fills blanks only, as any attach does. */
  intoProjectId?: string;
}): Promise<IntakeJobPlacement> {
  const { client } = input;
  const orgId = client.org_id || DEFAULT_ORG_ID;
  const into = input.intoProjectId ? answeredProject(db, orgId, client.id, [input.intoProjectId]) : null;
  if (input.intoProjectId && !into) throw new Error("The job these files were sent for is not this client's, or is archived.");
  const sameJobCounts = (jobId: string | null): jobId is string => Boolean(jobId) && (!into || jobId === into.id);
  const working = workingFilesOf(input.files);
  const since = new Date(Date.now() - dedupeDays() * 86_400_000).toISOString();
  // THE SAME FILES AGAIN, ASKED BEFORE ANY MODEL IS (#483 with #412 and #414). A file nobody boxed is
  // typed by the door's own guess, the content look and the reader's re-type, so the same name and
  // bytes on ONE of this client's recent jobs, in whatever slot it was filed, is the same file: a
  // drop of only such files spends no look and no read. A boxed file must match its box (below).
  const unread = working.filter((f) => !f.refused);
  if (unread.length) {
    let before: string | null = null;
    try { before = sameFilesOnJob(db, { orgId, clientId: client.id, since, files: unread.map((f) => ({ ...f, anySlot: !f.boxed })) }); } catch (err) {
      logger.warn("email-intake", `same-files check before the look failed; the drop is sorted: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (sameJobCounts(before)) return sameFilesPlacement(db, before, working);
  }
  const { files, notes: doorNotes } = await sortWorkingFiles(working, input.look ?? modelIntakeLook());
  const usable = files.filter((f) => !f.refused);
  if (!usable.length) return { outcome: "unsorted", reason: "no_usable_attachments", files };

  // THE PARSE: the documents' own text only — never the email body (rule 2).
  // EVERY file of a type is read, not just the first (#414): two letters in one folder go to the
  // reader as "DOCUMENT 1 of 2" and "DOCUMENT 2 of 2" of the one slot (slotText.joinSlotDocuments).
  const slotText = (docType: string) => joinSlotDocuments(usable.filter((f) => f.docType === docType).map((f) => f.pdfText));
  const readJob = async () => {
    // The plan set goes to the model page-marked and in READING ORDER (planLayoutTextOf): rows as the
    // sheet is displayed, whatever its rotation and whatever order the drawing tool wrote its text in.
    const plan = usable.find((f) => f.docType === "plan_set" && f.kind === "pdf");
    const layout = plan && plan.pdfText.trim() ? await planLayoutTextOf(plan.content) : null;
    const texts = { planText: layout ? layout.text : usable.find((f) => f.docType === "plan_set")?.pdfText ?? "", utilityBillText: slotText("utility_bill"), structuralLetterText: slotText("structural_letter") };
    let read: ParserExtractionResponse | null = null;
    if (texts.planText.trim() || texts.utilityBillText.trim() || texts.structuralLetterText.trim()) {
      // The plan set's own bytes ride beside the text: its image-only pages (datasheets pasted in as
      // pictures) are read by vision and merged under the text read, exactly as the Parser page does.
      read = await (input.extract ?? modelIntakeExtractor(db))(texts, orgId, plan && texts.planText.trim() ? { planSetPdf: plan.content } : undefined);
    }
    return { layout, texts, read };
  };
  // THE SAME FILES AGAIN ARE NOT READ AGAIN (#483, attachedReading.ts): every usable file already on
  // ONE of this client's recent jobs, byte for byte and in the same slot, means a read could change
  // nothing there. The model is not called, and nothing on that job changes. Checked BEFORE the first
  // read, on the slots the door gave the files.
  const dropRead = beginDropRead(db, { orgId, clientId: client.id, since, files: usable });
  if (sameJobCounts(dropRead.sameJob)) return sameFilesPlacement(db, dropRead.sameJob, files);
  let { layout: planLayout, texts, read: extraction } = await readJob();
  // The reader's own word that a bill or letter slot holds a plan set re-types the file and reads the
  // job again, ONCE: the second read's word is not asked, so this cannot loop. The drop's recorded
  // reading (dropRead) holds only its start time and the same-files answer; the slots it saves come
  // from the files as they stand after the re-type (finishDropRead below).
  if (retypeOnTheReadersWord(usable, extraction?.misfiledPlanSets, doorNotes)) ({ layout: planLayout, texts, read: extraction } = await readJob());
  // "IS THIS THE PLAN SET?" (#484, planSetChoice.ts): asked of the files as typed AFTER any re-type,
  // so a job the reader gave a plan set is not asked. When it is asked, its read-source flag is the
  // record's one "no plan set" sentence; else the door's own note says it (#414).
  const planSetAsk = await askAboutPlanSet(files);
  if (!planSetAsk && !usable.some((f) => f.docType === "plan_set")) doorNotes.push(NO_PLAN_SET_NOTE);
  const resolution = extraction?.clientResolution;
  if (resolution?.decision === "auto_assign" && resolution.clientId && resolution.clientId !== client.id
    && !input.otherLicenceVouched) {
    return { outcome: "unsorted", reason: "plan_set_names_another_client", files };
  }
  const { payload, unsure, uncertain } = extraction ? payloadFromExtraction(extraction, texts) : { payload: {} as ParserPayload, unsure: [], uncertain: [] };
  // RULE 2 (#622): the narratives this read wrote are saved as project data and every later builder
  // reads them; the read's OWN secret values (a withheld meter included, which is known only here,
  // in memory) are scrubbed out of them before anything is saved, as the intake reply already does.
  scrubSavedTextWithReadSecrets(payload, readSecretValues(extraction));
  // WHAT THIS PARSE DID NOT SETTLE, saved with the project it creates: the withheld readings, the
  // conflicts, and the plan-set pages nobody read (over the image-page cap, outlined text, over the
  // text bound). The door is the caller's own source ("email_intake", "bulk_drop").
  // Pages past this door's page cap had no text read at all: named, unless vision read them.
  const visionRead = new Set(extraction?.visionPages ?? []);
  const pastCap = planLayout && planLayout.pageCount > planLayout.pagesRead
    ? Array.from({ length: planLayout.pageCount - planLayout.pagesRead }, (_, i) => planLayout.pagesRead + 1 + i).filter((p) => !visionRead.has(p))
      .map((page) => ({ page, reason: `past the first ${planLayout.pagesRead} pages; text not read` }))
    : [];
  // No plan set among the files: the record's first line names the file and slot the fields came from (#484).
  const parseReview = withReadSourceFlag(parseReviewFromExtraction(input.source, extraction, uncertain, payload, pastCap, doorNotes), input.source, planSetAsk);
  if (parseReview) payload[PARSE_REVIEW_KEY] = parseReview;
  const probe = normalizeProject("probe", payload);

  // A REPLY TO THIS JOB'S ACKNOWLEDGEMENT (#540) attaches to it: a project of THIS client in THIS
  // org (rule 6), not archived, and only when the files read no street or the same street — a
  // different address sent as a reply is a different job and takes the normal path below.
  const answered = answeredProject(db, orgId, client.id, input.answersProjectIds ?? []);
  const replyTarget = answered && (!streetKey(probe.projectAddress) || sameAddress(answered, probe)) ? answered.id : null;
  const viaReply = replyTarget !== null;
  if (!into && !viaReply && !probe.projectAddress.trim()) return { outcome: "unsorted", reason: "address_unreadable", files };

  // CREATE, or ATTACH to the same job sent again (or to the job the intake link named, #731).
  const existingId = into?.id ?? replyTarget ?? recentProjectAtAddress(db, orgId, client.id, probe);
  let projectId: string;
  let keptReadings = 0;
  if (existingId) {
    projectId = existingId;
  } else {
    projectId = createProject(db, { ...payload, clientId: client.id }, orgId).project.id;
    // One advisory review-queue item names what was withheld and what was not read (it never holds a
    // gate). An attach that brings a new plan set raises its own (attachedReading.saveAttachedReading).
    try { raiseParseReviewItem(db, projectId, parseReview); } catch (err) { logger.warn("email-intake", `parse review item not raised for project ${projectId}: ${err instanceof Error ? err.message : String(err)}`); }
    // THE ACCOUNT / METER READINGS THE DOCUMENTS DISAGREE ON (#423) are kept for staff in their own
    // store (billFieldReadings.ts), taken from the read itself: the parse-review record blanks them
    // (rule 2) and the field holds neither. Only on CREATE, like the item above. The log line names
    // the project only, never a reading.
    try { keptReadings = recordBillFieldReadings(db, projectId, billFieldConflictReadings(extraction?.conflicts)); } catch { logger.warn("email-intake", `the disagreeing account / meter readings were not kept for project ${projectId}`); }
  }
  const existingDocs = new Set(
    db.query<Row>("SELECT doc_type, original_filename, size_bytes FROM project_documents WHERE project_id = ?", [projectId])
      .map((d) => `${text(d.doc_type)}|${text(d.original_filename)}|${Number(d.size_bytes)}`),
  );
  // A file a person named the plan set on this job is never filed again under the door's guess (#484).
  const namedPlanSets = personNamedPlanSetFiles(db, projectId);
  for (const f of usable) {
    if (existingDocs.has(`${f.docType}|${f.name}|${f.size}`) || namedPlanSets.has(`${f.name}|${f.size}`)) continue;
    try {
      saveProjectDocument(db, projectId, { filename: f.name, docType: f.docType, contentType: f.kind === "pdf" ? "application/pdf" : `image/${f.kind}`, buffer: f.content, source: input.source, uploadedBy: input.uploadedBy });
    } catch (err) {
      // The same door as an upload refuses it; it is reported, and the others still go on.
      f.refused = err instanceof HttpError || err instanceof Error ? err.message : String(err);
    }
  }
  // WHAT AN ATTACHING DROP READ IS SAVED ON THE JOB (#483, attachedReading.ts): blanks filled, a new
  // plan set's differing readings replace the automatic ones (never a person's, never who the job is
  // for or where it files), each history row naming the file it was read from. On a create, intake's
  // own readings are marked with their files. Before the chain is queued, so it judges the saved job.
  const reading = finishDropRead(db, projectId, dropRead, {
    attached: Boolean(existingId), extraction, payload, parseReview, files: usable.filter((f) => !f.refused), door: input.source,
    // Who the job is for and where it files: the door's own one answer (also what is never saved low).
    identity: (key) => IDENTITY_AND_ROUTING_FIELDS.has(key),
    save: (edit, opts) => { updateProject(db, projectId, edit, opts); },
  });
  // QC ran at create, before the readings above were kept and before the bill was on file: judged
  // again so the field's item says "two different numbers" from the start, not "missing" (#423).
  if (keptReadings) { try { runQcForProject(db, projectId); } catch { /* the chain's own QC step judges it again */ } }
  // The chain is queued after the files are on the project, so its first step sees the plan set.
  try { enqueueStageSteps(db, projectId); } catch { /* the chain is a convenience, not the intake */ }

  const project = getProjectDetail(db, projectId).project;
  // "BILL MISSING" IS ONLY SAID AFTER THE LOOK (#412): with files nothing could look inside, the
  // line says those were not checked, never that the bill is not here.
  const notChecked = usable.filter((f) => f.looked && !f.looked.checked).length;
  const refused = files.filter((f) => f.refused).map(({ name, size, refused: why }) => ({ name, size, refused: why }));
  return { outcome: existingId ? "attached" : "created", projectId, project, files, extraction, unsure, missing: jobMissing(db, project, notChecked), refused, viaReply, ...(reading ? { reading } : {}) };
}

/** What the job still lacks for the first reply: the identity fields and the two documents. With
 *  files the look could not check (#412), the bill line says so instead of "missing". */
function jobMissing(db: AppDb, project: ProjectRecord, notChecked = 0): string[] {
  const docTypes = new Set(db.query<Row>("SELECT doc_type FROM project_documents WHERE project_id = ?", [project.id]).map((d) => text(d.doc_type)));
  return [
    ...IDENTITY_FIELDS.filter(([k]) => project[k] == null || String(project[k]).trim() === "").map(([, label]) => label),
    ...MISSING_DOCS.filter(([t]) => !docTypes.has(t)).map(([t, label]) => (t === "utility_bill" && notChecked ? billNotCheckedLabel(notChecked) : label)),
  ];
}

/** A drop whose every usable file is already on one job (#483): attached there, nothing read,
 *  nothing changed: no document filed again, no field written, no chain queued. */
function sameFilesPlacement(db: AppDb, projectId: string, files: WorkingFile[]): IntakeJobPlacement {
  const project = getProjectDetail(db, projectId).project;
  // A file the door did not type (the check ran before it did) shows the slot it is filed under on the job.
  for (const f of files) {
    if (f.refused || f.docType) continue;
    f.docType = text(db.get<Row>("SELECT doc_type FROM project_documents WHERE project_id = ? AND original_filename = ? AND size_bytes = ? ORDER BY uploaded_at DESC, rowid DESC LIMIT 1", [projectId, f.name, f.size])?.doc_type) || undefined;
  }
  const refused = files.filter((f) => f.refused).map(({ name, size, refused: why }) => ({ name, size, refused: why }));
  return { outcome: "attached", projectId, project, files, extraction: null, unsure: [], missing: jobMissing(db, project), refused, viaReply: false, sameFiles: true };
}

/** A person's re-run of one kept message (#541). */
interface Rerun {
  rowId: string;
  /** The client a person chose ("File under client …"): stands in for the tag and the sender check. */
  client?: ClientRow;
  /** The row's own reason, when it is one a person may vouch past (OVERRIDABLE_ONLY_WHEN_SEEN). */
  overridden?: EmailIntakeReason;
  by: string;
}

async function processOne(db: AppDb, raw: Buffer, opts: IntakeOptions, result: EmailIntakeRunResult, rerun?: Rerun): Promise<void> {
  const { simpleParser } = await import("mailparser");
  const parsed = await simpleParser(raw);
  const recipientTag = intakeTagFrom(messageRecipients(parsed));
  if (recipientTag === null && !rerun) return; // not intake mail: never ours
  const tag = recipientTag ?? "";
  result.scanned += 1;
  const key = messageKey(parsed, raw);
  if (!rerun && db.get("SELECT id FROM email_intake_messages WHERE message_key = ?", [key])) { result.skippedDuplicates += 1; return; }

  const rowId = rerun?.rowId ?? id();
  const sender = String(parsed.from?.value?.[0]?.address || "").trim().toLowerCase();
  const subject = String(parsed.subject || "").trim();
  const receivedAt = parsed.date ? parsed.date.toISOString() : nowIso();
  const attachments = realAttachments(parsed);
  const base = { id: rowId, key, sender, tag, subject, receivedAt, replyStatus: "" };

  const unsorted = (reason: EmailIntakeReason, orgId: string, clientId: string | null, working: WorkingFile[] | null): void => {
    // A message with nothing attached is recorded (so it is never re-read) but never listed: the
    // unsorted list is for jobs a person can place, not for every stray email to the address.
    const status: EmailIntakeStatus = attachments.length ? "unsorted" : "ignored";
    const files = keepFiles(rowId, attachments, working);
    if (status === "unsorted" && !rerun) keepRaw(rowId, raw, opts);
    const fields = { orgId, clientId, projectId: null, status, reason, files };
    const item = rerun ? updateRow(db, { ...fields, id: rowId, replyStatus: "" }) : insertRow(db, { ...base, ...fields });
    if (status === "unsorted") { result.unsorted += 1; result.items.push(item); }
    logger.info("email-intake", `message ${status}: ${reason}`, { tag, files: attachments.length });
    // THE ALERT (#541): once, when the poll lands it. A person's own re-run is already in front of them.
    if (status === "unsorted" && !rerun) void alertStaffOnUnsortedIntake(db, { orgId, intakeId: rowId, from: sender, receivedAt, reason, files: attachments.length });
  };

  const sourceOrg = opts.sourceOrgId || DEFAULT_ORG_ID;
  let client: ClientRow;
  if (rerun?.client) {
    // A PERSON CHOSE THE CLIENT: that answers which client this is and whether this sender sends
    // for it. fileEmailIntake already held the choice to the message's own org (rule 6).
    client = rerun.client;
  } else {
    if (!tag) return unsorted("no_tag", sourceOrg, null, null);
    const clients = clientsForTag(db, tag, opts);
    if (!clients.length) return unsorted("unknown_tag", sourceOrg, null, null);
    if (clients.length > 1) return unsorted("ambiguous_tag", sourceOrg, null, null);
    client = clients[0];
  }
  const orgId = client.org_id || DEFAULT_ORG_ID;
  const knownSender = senderIsKnown(client, sender);
  if (!knownSender && !rerun?.client) return unsorted("unknown_sender", orgId, client.id, null);
  // A stated DMARC fail always refuses; with EMAIL_INTAKE_REQUIRE_AUTH on, so does the absence of a
  // pass in the topmost Authentication-Results header (intakeAuth.ts says why the topmost only).
  // A person's re-run vouches past it only when it is the reason they were shown.
  const authRefusal = intakeAuthRefusal(headerValues(parsed, "authentication-results"), sender);
  const authOverridden = Boolean(authRefusal) && rerun?.overridden === "sender_not_authenticated";
  if (authRefusal && !authOverridden) {
    logger.info("email-intake", `sender authentication: ${authRefusal}`, { tag });
    return unsorted("sender_not_authenticated", orgId, client.id, null);
  }

  const placed = await placeIntakeJob(db, {
    client, files: attachments, extract: opts.extract, look: opts.look, uploadedBy: rerun ? rerun.by : ACTOR, source: "email_intake",
    otherLicenceVouched: rerun?.overridden === "plan_set_names_another_client",
    answersProjectIds: answeredProjectIds(parsed),
  });
  if (placed.outcome === "unsorted") return unsorted(placed.reason, orgId, client.id, placed.files);
  const { projectId, project, files, extraction, unsure, missing, refused, viaReply } = placed;
  const existingId = placed.outcome === "attached" ? projectId : null;
  // A sender only a PERSON vouched for (not one of the client's own addresses, or one whose mail
  // failed authentication) never gets an automatic reply: it is a draft a person sends.
  const draftOnly = !knownSender || authOverridden
    ? "Filed by a person for a sender that intake could not verify, so the reply is a draft for a person to send."
    : "";
  // THE SCRUB FAILS CLOSED (rule 2): the reply is written only when the project's own secret values
  // could be read (projectSecretValuesById); the read's secret fields are added, so even a value
  // too unsure to be written to the project is never echoed.
  const projectSecrets = projectSecretValuesById(db, projectId);
  let replyStatus = "withheld";
  if (projectSecrets === null) {
    logger.warn("email-intake", `reply withheld for project ${projectId}: its secret values could not be read to scrub it`);
  } else {
    const readSecrets = readSecretValues(extraction);
    const form = await firstReplyForm(db, projectId);
    const email = intakeReplyEmail({
      project, attached: Boolean(existingId), link: statusShareUrl(ensureStatusShareToken(db, projectId)),
      missing, unsure: unsure.map((k) => intakeFieldLabel(k)), refused, secrets: [...projectSecrets, ...readSecrets],
      ...(form ? { form } : {}),
    });
    // THE WAY BACK (#540): a Reply goes to intake+<this client's tag>@… and names this project.
    const replyTo = intakeReplyToAddress(db, client.id);
    const messageId = intakeReplyMessageId(projectId);
    const headers: IntakeReplyHeaders = { ...(replyTo ? { replyTo } : {}), ...(messageId ? { messageId } : {}) };
    replyStatus = await reply(db, { project, orgId, to: sender, ...email, headers, draftOnly }, opts);
  }

  const status: EmailIntakeStatus = existingId ? "attached" : "created";
  const placedFiles = files.map(({ name, size, docType, refused: why, planSetQuestion }) => ({ name, size, ...(why ? { refused: why } : { docType }), ...(planSetQuestion ? { planSetQuestion } : {}) }));
  const fields = { orgId, clientId: client.id, projectId, status, reason: "" as const, replyStatus, files: placedFiles };
  const item = rerun ? updateRow(db, { ...fields, id: rowId }) : insertRow(db, { ...base, ...fields });
  // Placed: the files are on the project now, so the kept copies (and the raw message) go.
  if (rerun) fs.rmSync(intakeDir(rowId), { recursive: true, force: true });
  addAuditLog(db, projectId, rerun ? "human" : "system", rerun ? rerun.by : ACTOR, existingId ? "project.files_attached_from_email" : "project.created_from_email", {
    intakeId: rowId, files: item.files.map((f) => ({ docType: f.docType ?? null, refused: Boolean(f.refused) })), unsure, missing: missing.length, reply: replyStatus,
    ...(viaReply ? { matchedBy: "reply" } : {}),
    ...(rerun ? { placedBy: rerun.by, clientChosenByPerson: Boolean(rerun.client), overridden: rerun.overridden ?? null } : {}),
  });
  if (existingId) result.attached += 1; else result.created += 1;
  result.items.push(item);
}

/** Process raw RFC822 messages. Messages not addressed to the intake address are ignored. Never
 *  throws: a message that fails is recorded unsorted (reason "failed") with its files kept. */
export async function processIntakeMessages(db: AppDb, raws: Buffer[], opts: IntakeOptions = {}): Promise<EmailIntakeRunResult> {
  const result: EmailIntakeRunResult = { scanned: 0, created: 0, attached: 0, unsorted: 0, skippedDuplicates: 0, items: [] };
  if (!intakeEnabled()) return result;
  for (const raw of raws) {
    try {
      await processOne(db, raw, opts, result);
    } catch (err) {
      logger.warn("email-intake", `message failed: ${err instanceof Error ? err.message : String(err)}`);
      try {
        const { simpleParser } = await import("mailparser");
        const parsed = await simpleParser(raw);
        const key = messageKey(parsed, raw);
        if (!db.get("SELECT id FROM email_intake_messages WHERE message_key = ?", [key])) {
          const rowId = id();
          const orgId = opts.sourceOrgId || DEFAULT_ORG_ID;
          const sender = String(parsed.from?.value?.[0]?.address || "").toLowerCase();
          const receivedAt = parsed.date ? parsed.date.toISOString() : nowIso();
          const attachments = realAttachments(parsed);
          const files = keepFiles(rowId, attachments, null);
          keepRaw(rowId, raw, opts); // so a person can Retry it (#541)
          const item = insertRow(db, {
            id: rowId, key, orgId, clientId: null, projectId: null, status: "unsorted", reason: "failed",
            sender, tag: intakeTagFrom(messageRecipients(parsed)) ?? "",
            subject: String(parsed.subject || ""), files, replyStatus: "", receivedAt,
          });
          result.unsorted += 1;
          result.items.push(item);
          void alertStaffOnUnsortedIntake(db, { orgId, intakeId: rowId, from: sender, receivedAt, reason: "failed", files: attachments.length });
        }
      } catch { /* an unparseable message is left for the next poll */ }
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// A JOB A CLIENT SENT FROM THEIR PORTAL PAGE (clientPortalUpload.ts), in two steps so the client is
// answered as soon as the files are safe (owner 2026-12-02: "can we make the client upload faster?").
//
//   receivePortalUpload  — synchronous: the files are written under email-intake/<row id>/ (the
//                          same place an unsorted email's files are kept) and the intake row is
//                          written with status 'reading'. That row IS the job's place in the
//                          per-link daily cap from this moment on, so it is counted exactly once.
//   settlePortalUpload   — after the background read (placeIntakeJob): the SAME row becomes
//                          created/attached (its kept copies go: the files are on the project now)
//                          or unsorted with its reason, its files kept and the staff alert an
//                          unsorted email raises. Only a row still 'reading' is settled, so a job
//                          the queue re-runs after a restart never settles one twice.
//
// Staff see a placed one under Recent and an unplaced one under Unsorted, as for email. Nothing is
// replied: the client's page and tracker show the client the outcome.
// ---------------------------------------------------------------------------
export { PORTAL_UPLOAD_SENDER };

/** Store a portal job's files and write its 'reading' row. Synchronous by design (see above). On a
 *  write that fails, nothing is left behind and the error is the caller's. `refused[i]` is the
 *  refusal intakeFileRefusal already gave file i (the send answers it at once); it is written onto
 *  the kept file so staff see it, and a job with no usable file at all is settled by the caller
 *  (settlePortalUpload, reason no_usable_attachments) with no read queued. */
export function receivePortalUpload(db: AppDb, input: {
  client: IntakeClient; files: IntakeJobFile[]; refused?: Array<string | undefined>;
  /** A document a job's own intake link asked for (#731): the row names that job from the start, and
   *  its key says it came from the link (INTAKE_LINK_UPLOAD_KEY_PREFIX), so the tracker never lists
   *  it as a new job. Everything else (the cap, the background read, the sweep) is the portal's. */
  forProject?: { id: string; label: string };
}): EmailIntakeView {
  const { client } = input;
  const rowId = id();
  const orgId = client.org_id || DEFAULT_ORG_ID;
  const receivedAt = nowIso();
  const subject = input.forProject
    ? `Sent from the intake link for ${input.forProject.label || "a job"}`
    : `Sent from the portal page of ${client.company_name || "a client"}`;
  try {
    const files = keepFiles(rowId, input.files, null).map((f, i) => {
      const refused = input.refused?.[i];
      return refused ? { ...f, refused } : f;
    });
    return insertRow(db, {
      id: rowId, key: `${input.forProject ? INTAKE_LINK_UPLOAD_KEY_PREFIX : PORTAL_UPLOAD_KEY_PREFIX}${rowId}`, orgId, clientId: client.id,
      projectId: input.forProject?.id ?? null, status: "reading", reason: "",
      sender: PORTAL_UPLOAD_SENDER, tag: "", subject, replyStatus: "", receivedAt, files,
    });
  } catch (err) {
    fs.rmSync(intakeDir(rowId), { recursive: true, force: true });
    throw err;
  }
}

/** The kept files of a portal job's row, as the pipeline takes them (each in its box). `index[j]` is
 *  the kept-list position of `files[j]`; a file that was not kept (empty, or over the per-file size)
 *  is not read here, and settlePortalUpload names why. */
export function keptPortalUploadFiles(db: AppDb, rowId: string): { files: IntakeJobFile[]; index: number[] } {
  const row = db.get<Row>("SELECT files_json FROM email_intake_messages WHERE id = ?", [rowId]);
  let stored: StoredFile[] = [];
  try { stored = JSON.parse(text(row?.files_json) || "[]"); } catch { stored = []; }
  const dir = path.resolve(intakeDir(rowId));
  const files: IntakeJobFile[] = [];
  const index: number[] = [];
  stored.forEach((f, i) => {
    // Only a copy inside this row's own folder is ever read back.
    if (!f.stored || !path.resolve(f.stored).startsWith(dir + path.sep)) return;
    files.push({ filename: f.name, content: fs.readFileSync(f.stored), ...(f.slot ? { slot: f.slot } : {}) });
    index.push(i);
  });
  return { files, index };
}

/**
 * Write the background read's outcome onto the portal job's row. `placement` null = the read threw
 * (reason "failed"). `index` maps each placement file back to its kept file (keptPortalUploadFiles).
 * Returns null when the row is no longer 'reading' (already settled: nothing is written twice).
 */
export function settlePortalUpload(db: AppDb, rowId: string, placement: IntakeJobPlacement | null, index: number[] = []): EmailIntakeView | null {
  const row = db.get<Row>("SELECT * FROM email_intake_messages WHERE id = ? AND status = 'reading'", [rowId]);
  if (!row) return null;
  let kept: StoredFile[] = [];
  try { kept = JSON.parse(text(row.files_json) || "[]"); } catch { kept = []; }
  // What the read said of each file, laid back onto the kept list; a file that was never kept
  // (empty, or over the per-file size) says so instead of vanishing.
  const merged: StoredFile[] = kept.map((f) => ({ ...f }));
  placement?.files.forEach((w, j) => {
    const at = index[j];
    if (at === undefined || !merged[at]) return;
    const mismatch = planSetBoxMismatch(w, merged[at].slot);
    merged[at] = { ...merged[at], ...(w.refused ? { refused: w.refused } : {}), ...(!w.refused && w.docType ? { docType: w.docType } : {}), ...(mismatch ? { boxMismatch: mismatch } : {}) };
  });
  for (const f of merged) {
    if (f.stored || f.refused) continue;
    f.refused = f.size ? `Larger than ${Math.round(maxFileBytes() / 1024 / 1024)} MB.` : "The file is empty.";
  }
  const placedProject = placement && placement.outcome !== "unsorted" ? placement : null;
  const status: EmailIntakeStatus = placedProject ? placedProject.outcome : "unsorted";
  const reason: EmailIntakeReason | "" = placedProject ? "" : placement && placement.outcome === "unsorted" ? placement.reason : "failed";
  const files: StoredFile[] = placedProject ? merged.map(({ stored: _s, slot: _slot, ...f }) => f) : merged;
  db.run(
    `UPDATE email_intake_messages SET project_id = ?, status = ?, reason = ?, files_json = ?, resolved_at = ?
     WHERE id = ? AND status = 'reading'`,
    [placedProject ? placedProject.projectId : null, status, reason, JSON.stringify(files), placedProject ? nowIso() : "", rowId],
  );
  // Placed: the files are on the project now, so the kept copies go. The row is settled already, so
  // a copy that cannot be removed (a file held open on Windows) is left for a sweep, never thrown:
  // a throw here would re-run a job whose row says it is done, and lose the dashboard notice.
  if (placedProject) {
    try { fs.rmSync(intakeDir(rowId), { recursive: true, force: true }); }
    catch (err) { logger.warn("email-intake", `portal upload's kept copies not removed: ${err instanceof Error ? err.message : String(err)}`, { intakeId: rowId }); }
  } else {
    void alertStaffOnUnsortedIntake(db, {
      orgId: text(row.org_id) || DEFAULT_ORG_ID, intakeId: rowId, from: PORTAL_UPLOAD_SENDER, receivedAt: text(row.received_at),
      reason: reason as EmailIntakeReason, files: kept.length,
    });
  }
  return mapRow(db.get<Row>("SELECT * FROM email_intake_messages WHERE id = ?", [rowId])!);
}

/** Split an MBOX file's text into raw messages (the "From " separator line removed, the
 *  writer's ">From " escape undone). */
export function mboxMessages(mboxText: string): Buffer[] {
  return mboxText.replace(/\r\n/g, "\n")
    .split(/\n(?=From [^\n]*\n)/g)
    .map((m) => m.replace(/^From [^\n]*\n/, "").replace(/\n>From /g, "\nFrom ").trim())
    .filter(Boolean)
    .map((m) => Buffer.from(`${m}\n`, "utf8"));
}

// ---------------------------------------------------------------------------
// The unsorted list (routes).
// ---------------------------------------------------------------------------

/** Unsorted messages waiting on a person, and the most recent ones placed. `orgFilter` null reads
 *  every org (superadmin); a string, one org. */
export function listEmailIntake(db: AppDb, orgFilter: string | null): { enabled: boolean; address: string; unsorted: EmailIntakeView[]; recent: EmailIntakeView[] } {
  const where = orgFilter === null ? "" : " AND org_id = ?";
  const params = orgFilter === null ? [] : [orgFilter];
  const addr = intakeAddressSetting();
  return {
    enabled: Boolean(addr),
    address: addr ? `${addr.local}+<client tag>@${addr.domain}` : "",
    unsorted: db.query<Row>(`SELECT * FROM email_intake_messages WHERE status = 'unsorted'${where} ORDER BY created_at DESC LIMIT 100`, params).map((r) => mapRow(r, db)),
    recent: db.query<Row>(`SELECT * FROM email_intake_messages WHERE status IN ('created', 'attached')${where} ORDER BY created_at DESC LIMIT 20`, params).map((r) => mapRow(r)),
  };
}

/** The row, or a 404 when it is outside the caller's org (never a 403: rule 6). */
function rowInScope(db: AppDb, intakeId: string, orgFilter: string | null): Row {
  const row = db.get<Row>("SELECT * FROM email_intake_messages WHERE id = ?", [intakeId]);
  if (!row || (orgFilter !== null && text(row.org_id) !== orgFilter)) throw new HttpError(404, "Intake message not found.");
  return row;
}

export function emailIntakeFile(db: AppDb, intakeId: string, index: number, orgFilter: string | null): { path: string; filename: string } {
  const row = rowInScope(db, intakeId, orgFilter);
  let files: StoredFile[] = [];
  try { files = JSON.parse(text(row.files_json) || "[]"); } catch { files = []; }
  const f = files[index];
  const dir = path.resolve(intakeDir(text(row.id)));
  if (!f?.stored || !path.resolve(f.stored).startsWith(dir + path.sep) || !fs.existsSync(f.stored)) throw new HttpError(404, "File not found.");
  return { path: f.stored, filename: f.name };
}

/** A person cleared it: the row stays (so the message is never re-read), its files go. */
export function dismissEmailIntake(db: AppDb, intakeId: string, orgFilter: string | null, by: string): EmailIntakeView {
  const row = rowInScope(db, intakeId, orgFilter);
  if (text(row.status) !== "unsorted") throw new HttpError(409, "Only an unsorted message can be dismissed.");
  db.run("UPDATE email_intake_messages SET status = 'dismissed', resolved_at = ? WHERE id = ?", [nowIso(), text(row.id)]);
  fs.rmSync(intakeDir(text(row.id)), { recursive: true, force: true });
  addAuditLog(db, null, "human", by || "operator", "email_intake.dismissed", { intakeId: text(row.id), reason: text(row.reason) });
  return mapRow(db.get<Row>("SELECT * FROM email_intake_messages WHERE id = ?", [text(row.id)])!);
}

// ---------------------------------------------------------------------------
// File under client / Retry (#541).
// ---------------------------------------------------------------------------

/** One re-run per row at a time. The server is one process (one SQLite connection), so an in-memory
 *  set is the lock; a crash mid-run leaves the row `unsorted`, never hidden in a half state. */
const inFlight = new Set<string>();

async function rerunIntake(
  db: AppDb, row: Row, rerun: Omit<Rerun, "rowId">, action: "filed" | "retried", opts: IntakeOptions,
): Promise<EmailIntakeView> {
  const rowId = text(row.id);
  if (!intakeEnabled()) throw new HttpError(409, "Email-in intake is off (EMAIL_INTAKE_ADDRESS is not set).");
  if (!hasRaw(rowId)) {
    throw new HttpError(409, "This message arrived before re-filing was possible, so it cannot be re-run. Download its files and use the Parser.");
  }
  if (inFlight.has(rowId)) throw new HttpError(409, "This message is already being filed.");
  inFlight.add(rowId);
  const before = { status: text(row.status), reason: text(row.reason), clientId: text(row.client_id) || null };
  try {
    let source: KeptSource = { sourceOrgId: text(row.org_id) || DEFAULT_ORG_ID, restrictToOrg: true };
    try { source = { ...source, ...JSON.parse(fs.readFileSync(path.join(intakeDir(rowId), SOURCE_FILE), "utf8")) }; } catch { /* the row's org, restricted: never wider */ }
    const raw = fs.readFileSync(path.join(intakeDir(rowId), RAW_FILE));
    const result: EmailIntakeRunResult = { scanned: 0, created: 0, attached: 0, unsorted: 0, skippedDuplicates: 0, items: [] };
    try {
      await processOne(db, raw, { ...opts, sourceOrgId: source.sourceOrgId, restrictToOrg: source.restrictToOrg }, result, { ...rerun, rowId });
    } catch (err) {
      logger.warn("email-intake", `re-run failed: ${err instanceof Error ? err.message : String(err)}`);
      db.run("UPDATE email_intake_messages SET status = 'unsorted', reason = 'failed' WHERE id = ?", [rowId]);
    }
    const view = mapRow(db.get<Row>("SELECT * FROM email_intake_messages WHERE id = ?", [rowId])!);
    addAuditLog(db, view.projectId, "human", rerun.by || "operator", `email_intake.${action}`, {
      intakeId: rowId, before, clientId: rerun.client?.id ?? null, overridden: rerun.overridden ?? null,
      outcome: view.status, reason: view.reason, projectId: view.projectId,
    });
    return view;
  } finally {
    inFlight.delete(rowId);
  }
}

/** "File under client …": re-run the message with the client a person chose. The client must be in
 *  the message's own org (rule 6: another org's client, or an unknown id, is a 404). */
export async function fileEmailIntake(
  db: AppDb, intakeId: string, clientId: string, orgFilter: string | null, by: string, opts: IntakeOptions = {},
): Promise<EmailIntakeView> {
  const row = rowInScope(db, intakeId, orgFilter);
  const orgId = text(row.org_id) || DEFAULT_ORG_ID;
  const client = intakeClientInOrg(db, clientId, orgId);
  if (!client) throw new HttpError(404, "Client not found.");
  if (text(row.status) !== "unsorted") throw new HttpError(409, "Only an unsorted message can be filed; this one was already placed or dismissed.");
  const reason = text(row.reason);
  if (!FILEABLE_REASONS.has(reason)) {
    throw new HttpError(409, reason === "failed"
      ? "This message failed while it was processed: use Retry."
      : "Choosing a client does not change this: the files themselves need a person. Download them and use the Parser.");
  }
  const overridden = OVERRIDABLE_ONLY_WHEN_SEEN.has(reason) ? reason as EmailIntakeReason : undefined;
  return rerunIntake(db, row, { client, overridden, by }, "filed", opts);
}

/** "Retry": re-run a message that failed partway, exactly as the poll would have. */
export async function retryEmailIntake(
  db: AppDb, intakeId: string, orgFilter: string | null, by: string, opts: IntakeOptions = {},
): Promise<EmailIntakeView> {
  const row = rowInScope(db, intakeId, orgFilter);
  if (text(row.status) !== "unsorted") throw new HttpError(409, "Only an unsorted message can be retried; this one was already placed or dismissed.");
  if (text(row.reason) !== "failed") throw new HttpError(409, "Only a message that failed can be retried. Choose a client to file it under instead.");
  return rerunIntake(db, row, { by }, "retried", opts);
}
