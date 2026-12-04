import fs from "node:fs";
import path from "node:path";
import { projectDocsDir } from "./statePaths";
import type { AppDb } from "./db";
import { HttpError } from "./httpError";
import { addAuditLog } from "./audit";
import { id } from "./ids";
import { nowIso } from "./time";
import { text as s } from "./json";
import { extractPdfLayoutText, extractPdfPages, extractPdfText } from "./batchImport";
import { stampStructuralLetterVoid } from "./structuralLetterVoid";
import { parseFeeSummary, recordFeeSummary } from "./feeSummary";
import { parsePaidFeeReceipt, recordPaidFeeReceipt } from "./feeReceipts";
import { logger } from "./logger";
import { outlinedTextPagesOfPdf } from "./outlinedTextPages";
import { sniffFileKind, looksLikeCad, isImageKind, describeKind, PDF_ACCEPT, PHOTO_OR_PDF_ACCEPT, type SniffedKind } from "./fileTypes";

type Row = Record<string, unknown>;

// Doc types whose text is design/plan evidence for the reviewer gate.
export const PLAN_TEXT_DOC_TYPES = new Set(["plan_set", "sld", "site_plan", "structural", "structural_letter", "stamped_plans", "engineering_letter", "electrical", "inverter_spec", "module_spec", "labels", "ground_footing", "trench_detail"]);
const MAX_PLAN_TEXT_CHARS = 150_000;

function isPdfDoc(row: Row): boolean {
  return /pdf/i.test(s(row.content_type)) || /\.pdf$/i.test(s(row.stored_path)) || /\.pdf$/i.test(s(row.original_filename));
}

// Extract + store PDF text for one document row. Fire-and-forget from upload and
// from the lazy backfill — a failed extraction stores a marker so we don't retry
// the same broken file on every project view.
// Documents whose text extraction is ALREADY running. planSetTextForProject is called on
// every getProjectDetail (i.e. every project view, every reviewer-gate build), and it used
// to fire a fresh fire-and-forget extraction each time a document had no stored text yet —
// so ten views of one project meant ten concurrent parses of the same multi-megabyte plan
// set, each racing to write the same row. One in-flight extraction per document.
const extractionsInFlight = new Set<string>();

/** Exported for the regression test (projectDocumentsLayoutText); callers go through
 *  saveProjectDocument or the lazy trigger. */
export async function extractDocumentText(db: AppDb, docId: string, storedPath: string): Promise<void> {
  if (extractionsInFlight.has(docId)) return;
  extractionsInFlight.add(docId);
  let extracted = "";
  let pageTexts = "";
  try {
    extracted = (await extractPdfText(storedPath, MAX_PLAN_TEXT_PAGES)).slice(0, MAX_PLAN_TEXT_CHARS);
    // A `structural` document's pages, one entry each (#198): extracted_text collapses a run of
    // empty (scanned) pages, so the engineer's-letter candidate takes its page and page count here.
    if (s(db.get<Row>("SELECT doc_type FROM project_documents WHERE id = ?", [docId])?.doc_type) === "structural") {
      pageTexts = JSON.stringify((await extractPdfPages(storedPath, 200)).map((t) => t.slice(0, 20_000)));
    }
  } catch { /* fall through to marker */ } finally {
    extractionsInFlight.delete(docId);
  }
  db.run("UPDATE project_documents SET extracted_text = ?, page_texts_json = ? WHERE id = ?", [extracted || "[no text layer]", pageTexts, docId]);
  // The reading-order text of a plan-set-family document (#350), from the same file in the same pass.
  if (PLAN_TEXT_DOC_TYPES.has(s(db.get<Row>("SELECT doc_type FROM project_documents WHERE id = ?", [docId])?.doc_type))) await recordLayoutText(db, docId, storedPath);
  // A plan set's pages whose text is drawn as outlines (#696), while the file is in hand.
  if (isPlanSetDocType(s(db.get<Row>("SELECT doc_type FROM project_documents WHERE id = ?", [docId])?.doc_type))) await recordOutlinedPages(db, docId, storedPath);
  if (extracted) recordFeeSummaryIfPresent(db, docId, extracted);
  if (extracted && /PHOTOVOLTAIC WORKSHEET/i.test(extracted) && /PV SYSTEM OVERVIEW/i.test(extracted)) await recordFiledWorksheetReading(db, docId, storedPath);
}

// A PLAN-SET-FAMILY DOCUMENT'S TEXT IN READING ORDER (#350, layout_text, v95). extracted_text is
// pdf.js's stream order, one line per page, and stays byte for byte what it was: the design digest,
// the evidence windows and the splitter were tuned on it. But a CAD table the drawing tool wrote
// column by column comes apart there — every label, then every value — while the layout reader
// (shared/src/pageTextLayout.ts, the text the model is handed at intake) puts each label and its
// value on one line at any /Rotate. Stored here, under the same page and character caps, so a
// DETERMINISTIC reader can ask "what is on the same line as this label". It is never a prompt input:
// not the parser snapshot, not the design digest, not the planner or the reviewer (LLM cost and
// rule 2 stay as they were; projectDocumentsLayoutText.test pins it).
const MAX_PLAN_TEXT_PAGES = 40;
const NO_TEXT_LAYER = "[no text layer]";
// One read per document at a time. A second caller (the extraction pass while a view's lazy trigger
// is already reading the file) waits on the read in flight instead of starting another, so when the
// extraction pass returns, layout_text is written.
const layoutExtractionsInFlight = new Map<string, Promise<void>>();

/** Read and store one document's reading-order text. A failed or empty read stores the
 *  no-text marker, so it is tried once, not on every view. Never throws. */
function recordLayoutText(db: AppDb, docId: string, storedPath: string): Promise<void> {
  const running = layoutExtractionsInFlight.get(docId);
  if (running) return running;
  const read = (async () => {
    let layout = "";
    try {
      layout = (await extractPdfLayoutText(storedPath, MAX_PLAN_TEXT_PAGES)).text.slice(0, MAX_PLAN_TEXT_CHARS);
    } catch { /* fall through to marker */ }
    // Page markers alone are not text: an image-only set reads as no text layer.
    const hasText = layout.replace(/^--- PAGE \d+ ---$/gm, "").trim() !== "";
    try {
      db.run("UPDATE project_documents SET layout_text = ? WHERE id = ?", [hasText ? layout : NO_TEXT_LAYER, docId]);
    } catch { /* the row (or the DB) went away meanwhile */ }
  })().finally(() => layoutExtractionsInFlight.delete(docId));
  layoutExtractionsInFlight.set(docId, read);
  return read;
}

/** THE LAZY TRIGGER, for a plan-set-family row a reader just looked at: a row never extracted gets the
 *  whole extraction (both texts); a row extracted before layout_text existed gets the layout read only,
 *  once — extracted_text is not re-written. Nothing is written synchronously (reads write nothing).
 *  The row needs id, stored_path, content_type, original_filename, extracted_text and layout_text.
 *  Exported for designDocumentLayoutTexts, which can pick an OLDER row than the newest of its type
 *  (it skips split and text-less rows) — a row this module's own readers never visit. */
export function startMissingExtraction(db: AppDb, row: Row): void {
  if (!isPdfDoc(row) || !fs.existsSync(s(row.stored_path))) return;
  if (!s(row.extracted_text)) void extractDocumentText(db, s(row.id), s(row.stored_path));
  else if (!s(row.layout_text)) void recordLayoutText(db, s(row.id), s(row.stored_path));
}

/** The text a reading-order reader should use for one row: layout_text, or extracted_text until it
 *  is filled. '' when the document has no text at all. */
export function readingOrderTextOfRow(row: { layout_text?: unknown; extracted_text?: unknown }): string {
  const usable = (v: unknown) => { const t = s(v); return t.trim() && t !== NO_TEXT_LAYER ? t : ""; };
  return usable(row.layout_text) || usable(row.extracted_text);
}

/** The plan-set doc types (plan_set and the aliases operators file it under). */
function isPlanSetDocType(docType: string): boolean {
  return docType === "plan_set" || DOC_TYPE_ALIASES.plan_set.includes(docType);
}

// PLAN PAGES WHOSE TEXT IS DRAWN AS OUTLINES (#696, outlinedTextPages.ts). Checked once per plan-set
// document and stored (outlined_pages_json, v75), so QC and the submit gate — synchronous readers —
// can name the pages nobody read. One check in flight per document, like the text extraction.
const outlinedChecksInFlight = new Set<string>();

/** Find and store a plan-set document's outlined-text pages. A failed check stores nothing (''), so
 *  it is tried again; it never throws. */
async function recordOutlinedPages(db: AppDb, docId: string, storedPath: string): Promise<void> {
  if (outlinedChecksInFlight.has(docId)) return;
  outlinedChecksInFlight.add(docId);
  try {
    const bytes = new Uint8Array(fs.readFileSync(storedPath));
    const pageTexts = await extractPdfPages(storedPath, 80);
    const pages = await outlinedTextPagesOfPdf(bytes, { pageTexts, maxPages: 80 });
    recordOutlinedPagesValue(db, docId, pages);
  } catch { /* unknown stays '' */ } finally {
    outlinedChecksInFlight.delete(docId);
  }
}

/** Store a plan-set document's outlined-text pages (the splitter writes what it found too). */
export function recordOutlinedPagesValue(db: AppDb, docId: string, pages: readonly number[]): void {
  db.run("UPDATE project_documents SET outlined_pages_json = ? WHERE id = ?", [JSON.stringify([...pages].sort((a, b) => a - b)), docId]);
}

/**
 * The shipped plan set's pages whose text is drawn as outlines (#696): "unread: text drawn as
 * outlines; a person reads this page". [] when there are none, when there is no plan set, or when
 * the check has not run yet — in that last case it is started in the background (a plan set uploaded
 * before v75), and the next read has the answer. Synchronous: QC and the submit gate call it.
 */
export function shippedPlanSetOutlinedPages(db: AppDb, projectId: string): number[] {
  const docId = shippedPlanSetDocumentId(db, projectId);
  if (!docId) return [];
  const row = db.get<Row>("SELECT stored_path, outlined_pages_json, content_type, original_filename FROM project_documents WHERE id = ?", [docId]);
  if (!row) return [];
  const raw = s(row.outlined_pages_json);
  if (!raw) {
    if (isPdfDoc(row) && fs.existsSync(s(row.stored_path))) void recordOutlinedPages(db, docId, s(row.stored_path));
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  } catch { return []; }
}

/** A filed Iowa SFM PV worksheet, read by position, for the gate (pvWorksheetGate). Only the
 *  2020 edition's layout is read; anything else stores nothing. */
async function recordFiledWorksheetReading(db: AppDb, docId: string, storedPath: string): Promise<void> {
  try {
    const { readFiledPvWorksheet } = await import("./pvWorksheetGate");
    const reading = await readFiledPvWorksheet(new Uint8Array(fs.readFileSync(storedPath)));
    if (reading) db.run("UPDATE project_documents SET form_reading_json = ? WHERE id = ?", [JSON.stringify(reading), docId]);
  } catch { /* best effort: no reading, no worksheet findings */ }
}

// THE AUTHORITY ALREADY DID THE ARITHMETIC; READ IT WHILE THE TEXT IS IN HAND.
//
// The quote ladder's top two rungs are `actual` and `learned_history`, and both were EMPTY —
// permit_fee_history had 0 rows — so every quote fell to a published schedule or 1.5% of
// valuation. Meanwhile Portland issues a "Billing Summary" PDF per permit, those PDFs were
// already being attached and text-extracted, and the total was sitting unread in a column.
// Measured on a real one: $1,175.83 across 8 fee lines, where our schedule knows only the
// $283.00 electrical line — 24% of the bill.
//
// Runs HERE rather than at upload because this is the one place the text exists and is fresh,
// and it covers documents attached before the reader did. Everything it does is idempotent by
// permit number (see recordFeeSummary), which matters because extraction re-fires for any
// document whose text is missing.
//
// Never throws: a document is not worth less because a bill inside it was unreadable.
function recordFeeSummaryIfPresent(db: AppDb, docId: string, extracted: string): void {
  try {
    const receipt = parsePaidFeeReceipt(extracted);
    if (receipt) {
      const doc = db.get<{ project_id: string }>("SELECT project_id FROM project_documents WHERE id = ?", [docId]);
      if (doc) recordPaidFeeReceipt(db, receipt, doc.project_id);
      return;
    }
    const summary = parseFeeSummary(extracted);
    if (!summary || summary.totalUsd == null) return;
    const row = db.get<Row>(
      `SELECT p.id AS id, p.state AS state, p.ahj AS ahj, p.utility AS utility
         FROM project_documents d JOIN projects p ON p.id = d.project_id WHERE d.id = ?`,
      [docId],
    );
    if (!row?.id) return;
    const outcome = recordFeeSummary(db, {
      id: s(row.id), state: s(row.state), ahj: s(row.ahj), utility: s(row.utility),
    } as never, summary);
    if (outcome.recorded) {
      logger.info("documents", "a fee summary was attached, so the real permit fee is now on file", {
        projectId: s(row.id), permitNumber: summary.permitNumber, totalForPermitUsd: outcome.totalForPermitUsd,
      });
    }
  } catch (err) {
    logger.warn("documents", "could not read a fee summary out of a document", {
      docId, err: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Concatenated extracted text of the project's plan-set-family documents (latest per
 * doc_type). Used by the reviewer gate so evidence checks see the actual plan sheets.
 * Kicks off a background extraction for any PDF that hasn't been extracted yet, so
 * the text is available on the next report build.
 */
export function planSetTextForProject(db: AppDb, projectId: string): string {
  const parts: string[] = [];
  for (const row of newestPlanTextRows(db, projectId, false)) {
    const extracted = s(row.extracted_text);
    if (extracted && extracted !== "[no text layer]") parts.push(extracted);
    // Only whether layout_text is filled is selected here (this runs on every project view; the text
    // itself can be 150k characters a row).
    startMissingExtraction(db, row);
  }
  return parts.join("\n").slice(0, MAX_PLAN_TEXT_CHARS);
}

/** The plan-set equivalent of planSetTextForProject in READING ORDER (#350): the same documents
 *  (latest per plan-set-family doc_type), each one's layout_text — or its extracted_text until the
 *  lazy trigger has filled it. For deterministic readers only; never a prompt input. */
export function planSetLayoutTextForProject(db: AppDb, projectId: string): string {
  const parts: string[] = [];
  for (const row of newestPlanTextRows(db, projectId, true)) {
    const text = readingOrderTextOfRow(row);
    if (text) parts.push(text);
    startMissingExtraction(db, row);
  }
  return parts.join("\n").slice(0, MAX_PLAN_TEXT_CHARS);
}

/** The newest row per plan-set-family doc_type (ties: the later insert). `withLayout`: select the
 *  layout text itself; otherwise only a stand-in saying whether it is filled (startMissingExtraction). */
function newestPlanTextRows(db: AppDb, projectId: string, withLayout: boolean): Row[] {
  const layoutCol = withLayout ? "layout_text" : "CASE WHEN layout_text = '' THEN '' ELSE '1' END AS layout_text";
  const rows = db.query<Row>(
    `SELECT id, doc_type, stored_path, content_type, original_filename, extracted_text, ${layoutCol} FROM project_documents WHERE project_id = ? ORDER BY uploaded_at DESC, rowid DESC`,
    [projectId],
  );
  const out: Row[] = [];
  const seenTypes = new Set<string>();
  for (const row of rows) {
    const docType = s(row.doc_type);
    if (!PLAN_TEXT_DOC_TYPES.has(docType) || seenTypes.has(docType)) continue;
    seenTypes.add(docType);
    out.push(row);
  }
  return out;
}

// Uploaded files live OUTSIDE the SQLite database, so anything that backs the system
// up has to know where they are. Exported for backup.ts — the two must never drift.
export const DOCS_DIR = projectDocsDir();

export interface ProjectDocumentView {
  id: string;
  projectId: string;
  docType: string;
  originalFilename: string;
  contentType: string;
  sizeBytes: number;
  source: string;
  uploadedBy: string;
  uploadedAt: string;
}

function mapDoc(row: Row): ProjectDocumentView {
  return {
    id: s(row.id),
    projectId: s(row.project_id),
    docType: s(row.doc_type),
    originalFilename: s(row.original_filename),
    contentType: s(row.content_type),
    sizeBytes: Number(row.size_bytes ?? 0),
    source: s(row.source),
    uploadedBy: s(row.uploaded_by),
    uploadedAt: s(row.uploaded_at),
  };
}

// Keep a stored filename safe and unique on disk.
function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 120) || "file";
}

// Slots whose contents we later PARSE (split into sheets, extract text, hand to a
// portal file input). Anything that isn't a real PDF in one of these is not a
// degraded upload — it is an upload that cannot work, and every downstream step
// will fail confusingly instead of here.
const PDF_REQUIRED_DOC_TYPES = new Set([
  "plan_set", "plan", "plan_pdf", "combined_plan_set", "full_plan_set",
  "sld", "site_plan", "structural", "structural_letter", "stamped_plans",
  "engineering_letter", "electrical", "module_spec", "inverter_spec", "battery_spec", "ess_detail", "labels",
  "permit_application", "building_application", "electrical_application", "solar_checklist", "pv_worksheet",
  "ground_footing", "trench_detail", "zoning_approval",
]);

// Slots that hold a photo or a scan. A PDF is fine here too — people scan the meter
// tag and the utility bill to PDF constantly.
// The issued permit and the utility's approval / PTO letter (#492): downloaded off the filed record
// by the permit monitor, or attached by a person — a permit card is often a phone photo.
const IMAGE_OR_PDF_DOC_TYPES = new Set(["meter_photo", "site_photo", "roof_photo", "utility_bill", "photo", "issued_permit", "utility_approval"]);

/**
 * The file picker `accept` for a slot: the same sets `assertUploadUsable` refuses by, so a page
 * never offers a file this route will 415 (#311). "" means the slot takes anything but CAD.
 * The intake page (parser.html) carries these strings literally; intakeUploadTypes.test pins it.
 */
export function uploadAcceptFor(docType: string): string {
  if (PDF_REQUIRED_DOC_TYPES.has(docType)) return PDF_ACCEPT;
  if (IMAGE_OR_PDF_DOC_TYPES.has(docType)) return PHOTO_OR_PDF_ACCEPT;
  return "";
}

// Where a native CAD file is allowed to live: as reference material an operator can
// download, never as something the pipeline will try to read.
export const CAD_REFERENCE_DOC_TYPE = "cad_source";

/**
 * Reject an upload that cannot serve the slot it was given, with a message that says
 * what to do about it. Returns the sniffed kind so the caller can record it.
 */
function assertUploadUsable(docType: string, filename: string, buffer: Buffer): SniffedKind {
  const kind = sniffFileKind(buffer);
  const isCad = looksLikeCad(filename, kind);

  if (isCad && docType !== CAD_REFERENCE_DOC_TYPE) {
    throw new HttpError(
      415,
      `"${filename}" is a CAD drawing, not a submittable document. AHJ and utility portals only accept PDFs, ` +
        `and we cannot read sheets, sizes, or structural data out of a CAD file. Export the plan set to PDF and ` +
        `upload that. To keep the source drawing on the project for reference, upload it with document type "${CAD_REFERENCE_DOC_TYPE}".`,
    );
  }

  if (PDF_REQUIRED_DOC_TYPES.has(docType) && kind !== "pdf") {
    const what = describeKind(kind, filename);
    const extra = isImageKind(kind)
      ? " Scans and photos of plan sheets can't be split or read — print or export to PDF instead."
      : "";
    throw new HttpError(415, `"${filename}" is ${what}, but the "${docType}" slot needs a PDF.${extra}`);
  }

  if (IMAGE_OR_PDF_DOC_TYPES.has(docType) && kind !== "pdf" && !isImageKind(kind)) {
    throw new HttpError(415, `"${filename}" is ${describeKind(kind, filename)}, but the "${docType}" slot needs a photo or a PDF.`);
  }

  return kind;
}

export function listProjectDocuments(db: AppDb, projectId: string): ProjectDocumentView[] {
  return db
    .query<Row>("SELECT * FROM project_documents WHERE project_id = ? ORDER BY uploaded_at DESC, rowid DESC", [projectId])
    .map(mapDoc);
}

/**
 * Wrap a photo in a single-page PDF.
 *
 * The meter photo arrives from the field as a JPEG, but portals that accept "documents"
 * commonly reject a bare image — the upload control wants a PDF like every other
 * attachment. Fitted to Letter (orientation chosen by the photo's own aspect) rather than
 * left at native pixel size, so a 2048x1536 phone photo does not become a 28-inch page.
 */
export async function imageToSinglePagePdf(buffer: Buffer, contentType: string): Promise<Buffer> {
  const { PDFDocument } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const img = /png/i.test(contentType) ? await doc.embedPng(buffer) : await doc.embedJpg(buffer);
  const landscape = img.width >= img.height;
  const pageW = landscape ? 792 : 612;
  const pageH = landscape ? 612 : 792;
  const scale = Math.min(pageW / img.width, pageH / img.height);
  const w = img.width * scale;
  const h = img.height * scale;
  const page = doc.addPage([pageW, pageH]);
  page.drawImage(img, { x: (pageW - w) / 2, y: (pageH - h) / 2, width: w, height: h });
  return Buffer.from(await doc.save());
}

export function saveProjectDocument(
  db: AppDb,
  projectId: string,
  input: { docType?: string; filename: string; contentType?: string; buffer: Buffer; source?: string; uploadedBy?: string; sourceDocumentId?: string },
): ProjectDocumentView {
  const project = db.get<Row>("SELECT id FROM projects WHERE id = ?", [projectId]);
  if (!project) throw new HttpError(404, "Project not found.");
  if (!input.buffer || input.buffer.length === 0) throw new HttpError(400, "Empty file.");
  const kind = assertUploadUsable(s(input.docType), input.filename, input.buffer);
  const docId = id();
  const dir = path.join(DOCS_DIR, projectId);
  fs.mkdirSync(dir, { recursive: true });
  const stored = path.join(dir, `${docId}-${safeName(input.filename)}`);
  fs.writeFileSync(stored, input.buffer);
  db.run(
    `INSERT INTO project_documents
      (id, project_id, doc_type, original_filename, stored_path, content_type, size_bytes, source, uploaded_by, uploaded_at, source_document_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [docId, projectId, s(input.docType), s(input.filename), stored, s(input.contentType), input.buffer.length, input.source || "upload", s(input.uploadedBy), nowIso(), s(input.sourceDocumentId)],
  );
  // A newer `structural` row or plan set can void the engineer's-letter confirmation (#198): stamp it
  // now, so deleting this row later never revives it.
  stampStructuralLetterVoid(db, projectId, s(input.docType));
  // Extract PDF text in the background so the reviewer gate can check the actual sheets.
  // Keyed off the sniffed bytes, not the filename — a plan set saved as "plans" with no
  // extension is still a PDF we can read.
  if (kind === "pdf") void extractDocumentText(db, docId, stored);
  return mapDoc(db.get<Row>("SELECT * FROM project_documents WHERE id = ?", [docId])!);
}

export function getProjectDocumentFile(db: AppDb, projectId: string, docId: string): { path: string; filename: string; contentType: string } {
  const row = db.get<Row>("SELECT * FROM project_documents WHERE id = ? AND project_id = ?", [docId, projectId]);
  if (!row) throw new HttpError(404, "Document not found.");
  const stored = s(row.stored_path);
  if (!stored || !fs.existsSync(stored)) throw new HttpError(404, "Document file is missing on disk.");
  return { path: stored, filename: s(row.original_filename) || "document", contentType: s(row.content_type) || "application/octet-stream" };
}

export function deleteProjectDocument(db: AppDb, projectId: string, docId: string): { deleted: boolean } {
  const row = db.get<Row>("SELECT stored_path, doc_type FROM project_documents WHERE id = ? AND project_id = ?", [docId, projectId]);
  if (!row) throw new HttpError(404, "Document not found.");
  const stored = s(row.stored_path);
  if (stored && fs.existsSync(stored)) { try { fs.unlinkSync(stored); } catch { /* ignore */ } }
  db.run("DELETE FROM project_documents WHERE id = ?", [docId]);
  // A removal is a document change too (documentsChangedAt) — and a deleted row leaves no
  // timestamp of its own behind, so the fact is written where the audit trail keeps facts. The
  // doc type only: a filename can carry a homeowner's name.
  addAuditLog(db, projectId, "system", "documents", DOCUMENT_DELETED_ACTION, { docType: s(row.doc_type) });
  // Deleting the plan set a confirmed cut came from (or the confirmed letter) voids the
  // confirmation (#198 G2): stamp it, so nothing that lands later revives it.
  stampStructuralLetterVoid(db, projectId, s(row.doc_type));
  return { deleted: true };
}

const DOCUMENT_DELETED_ACTION = "project.document_deleted";

/**
 * WITHDRAW A PART THE SPLITTER WROTE (#77) — the splitter taking back its own cut, not a person's
 * ruling. Refuses anything but a `source = 'split'` row: a document a person uploaded is never
 * removed here. Recorded under its OWN audit action so documentTypesDeletedSince (a PERSON's
 * deletion, which forbids a re-cut) does not read it, while documentsChangedAt still does — a
 * verdict that counted the withdrawn part is stale.
 */
export function withdrawSplitPart(db: AppDb, projectId: string, docId: string): boolean {
  const row = db.get<Row>("SELECT stored_path, doc_type, source FROM project_documents WHERE id = ? AND project_id = ?", [docId, projectId]);
  if (!row || s(row.source) !== "split") return false;
  const stored = s(row.stored_path);
  if (stored && fs.existsSync(stored)) { try { fs.unlinkSync(stored); } catch { /* ignore */ } }
  db.run("DELETE FROM project_documents WHERE id = ? AND source = 'split'", [docId]);
  addAuditLog(db, projectId, "system", "documents", SPLIT_PART_WITHDRAWN_ACTION, { docType: s(row.doc_type) });
  return true;
}

const SPLIT_PART_WITHDRAWN_ACTION = "project.split_part_withdrawn";

/**
 * WHEN THIS PROJECT'S DOCUMENTS LAST CHANGED — the newest upload/split/generated row, or the
 * newest removal (a person's deletion, or the splitter withdrawing a stale part), whichever is
 * later (null when nothing was ever on file). THE one answer to "has the document set changed since X?": a verdict computed FROM the documents (QC's
 * "Required document … not attached … Staging will refuse without it" rows, the bill-on-file
 * wait) is stale once this is newer than the verdict, and is re-judged (autoStageSteps STEP 1).
 */
/** #569 — the slot a filing's confirmation screenshot is filed under (submissionConfirmation.ts). It is
 *  evidence OF a filing, never a document FOR one: no portal upload set carries it, and it is not a
 *  document change QC re-judges on. Declared here so this module needs no import of that one. */
export const SUBMISSION_CONFIRMATION_DOC_TYPE = "submission_confirmation";

export function documentsChangedAt(db: AppDb, projectId: string): string | null {
  // A confirmation screenshot (#569) lands AFTER a filing and no verdict reads it: not a change.
  const uploaded = s(db.get<Row>("SELECT MAX(uploaded_at) AS t FROM project_documents WHERE project_id = ? AND doc_type != ?", [projectId, SUBMISSION_CONFIRMATION_DOC_TYPE])?.t);
  const removed = s(db.get<Row>(
    "SELECT MAX(created_at) AS t FROM audit_logs WHERE project_id = ? AND action IN (?, ?)",
    [projectId, DOCUMENT_DELETED_ACTION, SPLIT_PART_WITHDRAWN_ACTION])?.t);
  const newest = uploaded > removed ? uploaded : removed;
  return newest || null;
}

/** Doc types a person deleted from this project at or after `since` (the audit facts above). */
export function documentTypesDeletedSince(db: AppDb, projectId: string, since: string): Set<string> {
  const out = new Set<string>();
  for (const row of db.query<Row>(
    "SELECT details FROM audit_logs WHERE project_id = ? AND action = ? AND created_at >= ?",
    [projectId, DOCUMENT_DELETED_ACTION, since],
  )) {
    try { const t = s(JSON.parse(s(row.details)).docType); if (t) out.add(t); } catch { /* unreadable fact: skip */ }
  }
  return out;
}

// docType -> the row that ships for it (latest per type, file on disk). ONE "newest" rule
// everywhere (#198, Helm's review of #218 at 0116f98a): uploaded_at, then rowid on a same-millisecond
// tie — the order the structural-letter gate judges by, so it never credits one row while the
// package ships another.
function shippedDocsByType(db: AppDb, projectId: string): Record<string, { id: string; path: string }> {
  const out: Record<string, { id: string; path: string }> = {};
  for (const row of db.query<Row>("SELECT id, doc_type, stored_path FROM project_documents WHERE project_id = ? ORDER BY uploaded_at DESC, rowid DESC", [projectId])) {
    const t = s(row.doc_type);
    const p = s(row.stored_path);
    if (t && p && !out[t] && fs.existsSync(p)) out[t] = { id: s(row.id), path: p };
  }
  return out;
}

/** The id of the plan set projectDocsByType ships as `plan_set` (its own type, else the first alias
 *  on file), or null. A split cut is current only when it was cut from this one (structuralLetterVoid). */
export function shippedPlanSetDocumentId(db: AppDb, projectId: string): string | null {
  const rows = shippedDocsByType(db, projectId);
  const hit = rows.plan_set ?? DOC_TYPE_ALIASES.plan_set.map((a) => rows[a]).find(Boolean);
  return hit ? hit.id : null;
}

/** The shipped plan set's row (shippedPlanSetDocumentId), or null: the plan set the splitter's
 *  recency checks (reconcile, ensurePlanSetSplit, the stage pass's split step) judge against, so
 *  they agree with the package and the structural-letter gate on WHICH plan set is current —
 *  rowid tiebreak and aliases included (#198, Helm's review at a6ef1b62). */
export function shippedPlanSet(db: AppDb, projectId: string): { id: string; storedPath: string; uploadedAt: string } | null {
  const docId = shippedPlanSetDocumentId(db, projectId);
  const row = docId ? db.get<Row>("SELECT id, stored_path, uploaded_at FROM project_documents WHERE id = ?", [docId]) : undefined;
  return row ? { id: s(row.id), storedPath: s(row.stored_path), uploadedAt: s(row.uploaded_at) } : null;
}

// docType -> stored file path map for a project (latest per type), for the submittal
// package and the portal bot to attach the right files.
export function projectDocsByType(db: AppDb, projectId: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [t, row] of Object.entries(shippedDocsByType(db, projectId))) out[t] = row.path;
  // The same physical document arrives under several names depending on which upload
  // path produced it (the parser's structural-letter slot, a batch import that called it
  // stamped plans, an operator picking "engineering letter"). Everything downstream —
  // the submittal package and the portal bot's upload-slot matcher — asks for the
  // canonical type, so fill it in from an alias rather than making each consumer guess.
  for (const [canonical, aliases] of Object.entries(DOC_TYPE_ALIASES)) {
    if (out[canonical]) continue;
    const hit = aliases.find((a) => out[a]);
    if (hit) out[canonical] = out[hit];
  }
  return out;
}

export const DOC_TYPE_ALIASES: Record<string, string[]> = {
  structural_letter: ["stamped_plans", "engineering_letter"],
  plan_set: ["combined_plan_set", "full_plan_set", "plan", "plan_pdf"],
};

// ── #510 S1: NO PLAN SET, NOTHING TO REVIEW (the `plan-set-absent` outside row) ─────────────────────
// A Stage precondition on every track, in every state: it fires only when NO plan document was
// uploaded at all. It never reads the docs.plan_set SLOT (that is Keelix's own classification, a slot
// row of the policy table), and a plan set that WAS uploaded but whose text could not be read (a
// scanned set, a failed read) never holds: it is a staff to-do, "plan set uploaded, not readable".

/** The doc types that ARE plan sheets: the plan set (and the names it is filed under) and the sheets
 *  a set is split into. A spec sheet or an engineer's letter alone is not a plan set. */
const PLAN_DOCUMENT_TYPES: ReadonlySet<string> = new Set([
  "plan_set", ...DOC_TYPE_ALIASES.plan_set, "sld", "site_plan", "structural", "electrical", "labels", "ground_footing", "trench_detail",
]);

/** Was any plan document uploaded to this project (a row of a plan-sheet type, whatever its file)? */
export function planDocumentUploaded(db: AppDb, projectId: string): boolean {
  const types = [...PLAN_DOCUMENT_TYPES];
  const row = db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM project_documents WHERE project_id = ? AND doc_type IN (${types.map(() => "?").join(", ")})`,
    [projectId, ...types],
  );
  return Number(row?.n ?? 0) > 0;
}

/** Why the uploaded plan set cannot be read, or null: the newest plan-set row's text read stored the
 *  no-text marker (a scanned set, or a read that failed). null too while no read has finished yet —
 *  an unknown is not "unreadable", and the plan review says what it could not read on its own. */
export function planSetUnreadableReason(db: AppDb, projectId: string): string | null {
  const types = ["plan_set", ...DOC_TYPE_ALIASES.plan_set];
  const row = db.get<Row>(
    `SELECT extracted_text FROM project_documents WHERE project_id = ? AND doc_type IN (${types.map(() => "?").join(", ")})
      ORDER BY uploaded_at DESC, rowid DESC LIMIT 1`,
    [projectId, ...types],
  );
  if (!row) return null;
  return s(row.extracted_text) === NO_TEXT_LAYER
    ? "no text could be read from it (a scanned set with no text layer, or the read failed); a person reads the sheets, or upload a text PDF"
    : null;
}
