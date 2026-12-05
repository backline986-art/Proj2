// ---------------------------------------------------------------------------
// "IS THIS THE PLAN SET?" — ASKED AT THE DOOR, AND A PERSON'S ANSWER WINS (#484).
//
// A drop whose only PDF was filed as something else (a 30-page set typed "utility bill") used to
// run as if normal: intake said "plan set missing", about fifty fields were saved from a read made
// in the wrong slot, and nothing asked the one question that would have fixed it. Seen on 7 of 19
// backtested jobs (2026-12-02).
//
// THE QUESTION (askAboutPlanSet). After the door has typed every file — this module never types
// one; the typing rules are emailIntake.sortAttachments' — a drop with NO plan set among its usable
// files and a PDF of PLAN_SET_QUESTION_MIN_PAGES or more is flagged on that file: "One PDF, 30
// pages, filed as the utility bill: is this the plan set?". It is a flag, never a stop: the job is
// still created, and its parse record says which file and slot its fields were read from
// (withReadSourceFlag), so none of them is shown as a plan reading.
//
// THE ANSWER (namePlanSetDocument). A person says "this file is the plan set" on the job, and that
// choice wins: the document row is retyped (never a second copy of the same bytes under a second
// type), it becomes the plan set the package ships (the one "newest plan set" rule), and a later
// re-drop of the same file is not filed again under the door's own guess (personNamedPlanSetFiles).
// Before a job exists, the choice travels as IntakeJobFile.slot, which already beats the guess.
// ---------------------------------------------------------------------------
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ParseReviewRecord } from "../../shared/src/types";
import { addAuditLog } from "./audit";
import { extractPdfPagesCounted } from "./batchImport";
import type { AppDb } from "./db";
import { sniffFileKind } from "./fileTypes";
import { HttpError } from "./httpError";
import { text } from "./json";
import { extractDocumentText } from "./projectDocuments";
import { stampStructuralLetterVoid } from "./structuralLetterVoid";
import { nowIso } from "./time";

type Row = Record<string, unknown>;

/** A PDF with at least this many pages, in a drop where nothing was typed plan set, is asked about.
 *  A bill runs two to four pages; the smallest residential plan sets run six or more. Asking about
 *  a long bill costs one question; not asking about a short plan set is the silent failure. */
export const PLAN_SET_QUESTION_MIN_PAGES = 6;

const SLOT_WORDS: Record<string, string> = {
  utility_bill: "the utility bill", structural_letter: "the structural letter", meter_photo: "the meter photo",
  other: "another document", photo: "a photo",
};
/** A document slot in words a person reads ("the utility bill"). */
export function slotWords(docType: string | undefined): string {
  const t = String(docType || "");
  return SLOT_WORDS[t] ?? (t ? `"${t.replace(/_/g, " ")}"` : "an untyped document");
}

/** One file as the door holds it after typing (emailIntake.WorkingFile is one). */
export interface DoorFile {
  name: string; kind: string; content: Buffer;
  docType?: string; refused?: string; planSetQuestion?: string;
}

/** A PDF's own page count, 0 when it cannot be opened (encrypted, broken): then nothing is asked. */
export async function pdfPageCount(content: Buffer): Promise<number> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-set-question-"));
  try {
    const file = path.join(dir, "doc.pdf");
    fs.writeFileSync(file, content);
    return (await extractPdfPagesCounted(file, 1)).pageCount;
  } catch {
    return 0;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export interface PlanSetQuestion { file: string; pages: number; typedAs: string; text: string }

/**
 * THE DOOR FLAG. No usable file was typed plan set, and a PDF has PLAN_SET_QUESTION_MIN_PAGES or
 * more: the longest such PDF carries the question (set on the file itself, so every door's file
 * list shows it). null when a plan set was typed, or no PDF is long enough: a real two-page bill
 * dropped beside a plan set, or alone, is never asked about.
 */
export async function askAboutPlanSet(files: DoorFile[], countPages: (content: Buffer) => Promise<number> = pdfPageCount): Promise<PlanSetQuestion | null> {
  const usable = files.filter((f) => !f.refused);
  if (usable.some((f) => f.docType === "plan_set")) return null;
  const pdfs = usable.filter((f) => f.kind === "pdf");
  let best: { file: DoorFile; pages: number } | null = null;
  for (const file of pdfs) {
    const pages = await countPages(file.content);
    if (pages >= PLAN_SET_QUESTION_MIN_PAGES && (!best || pages > best.pages)) best = { file, pages };
  }
  if (!best) return null;
  const typedAs = slotWords(best.file.docType);
  const question = pdfs.length === 1
    ? `One PDF, ${best.pages} pages, filed as ${typedAs}: is this the plan set?`
    : `No plan set was found among the files. "${best.file.name}" has ${best.pages} pages and was filed as ${typedAs}: is this the plan set?`;
  best.file.planSetQuestion = question;
  return { file: best.file.name, pages: best.pages, typedAs: String(best.file.docType || ""), text: question };
}

/**
 * THE FIELDS OF A JOB WITH NO PLAN SET ARE MARKED WITH THE FILE AND SLOT THEY WERE READ FROM: the
 * first line of the parse's own record (parseReview.ts; the project page shows it under "What the
 * parser did not settle"). A record is made when the parse left none, so the mark is never lost.
 */
export function withReadSourceFlag(review: ParseReviewRecord | null, door: string, question: PlanSetQuestion | null): ParseReviewRecord | null {
  if (!question) return review;
  const flag = `No plan set was identified among this job's files, so none of its saved fields is a plan reading: they were read from "${question.file}" (${question.pages} pages) filed as ${slotWords(question.typedAs)}. If that file is the plan set, say so on the job (Documents: "This is the plan set").`;
  const base: ParseReviewRecord = review ?? { door, recordedAt: nowIso(), flags: [], uncertain: [], missing: [], conflicts: [], visionPages: [], visionFields: [], pagesNotRead: [] };
  return { ...base, flags: [flag, ...base.flags.filter((f) => f !== flag)] };
}

const PLAN_SET_NAMED_ACTION = "project.plan_set_named";

/**
 * A PERSON SAYS "THIS FILE IS THE PLAN SET". The document row is retyped — the same bytes are never
 * filed twice — and stamped as the newest plan set, so the one "newest plan set ships" rule
 * (projectDocuments.shippedPlanSet) makes it the set the splitter cuts, QC judges and the reviewer
 * reads, and documentsChangedAt moves (the chain re-splits and QC re-judges). Only a PDF a person or
 * a door put on the job: never a sheet the splitter cut from another file. The caller queues the
 * chain. Idempotent: naming the current plan set again changes nothing.
 */
export function namePlanSetDocument(db: AppDb, projectId: string, docId: string, by: string): { documentId: string; changed: boolean; was: string } {
  const row = db.get<Row>("SELECT id, doc_type, stored_path, source, uploaded_at FROM project_documents WHERE id = ? AND project_id = ?", [docId, projectId]);
  if (!row) throw new HttpError(404, "Document not found.");
  const was = text(row.doc_type);
  const stored = text(row.stored_path);
  if (text(row.source) === "split") throw new HttpError(400, "That is a sheet cut from a plan set, not the plan set itself. Name the file that was uploaded.");
  if (!stored || !fs.existsSync(stored)) throw new HttpError(404, "Document file is missing on disk.");
  const head = Buffer.alloc(16);
  const fd = fs.openSync(stored, "r");
  try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
  if (sniffFileKind(head) !== "pdf") throw new HttpError(415, "The plan set must be a PDF.");
  const newest = text(db.get<Row>(
    "SELECT id FROM project_documents WHERE project_id = ? AND doc_type = 'plan_set' ORDER BY uploaded_at DESC, rowid DESC LIMIT 1", [projectId])?.id);
  if (was === "plan_set" && newest === docId) return { documentId: docId, changed: false, was };
  const person = String(by || "").trim() || "operator";
  db.transaction(() => {
    db.run("UPDATE project_documents SET doc_type = 'plan_set', uploaded_at = ? WHERE id = ?", [nowIso(), docId]);
    // The type and the upload time it had, never the file name (a name can carry a homeowner's).
    addAuditLog(db, projectId, "human", person, PLAN_SET_NAMED_ACTION, { documentId: docId, was, uploadedAt: text(row.uploaded_at) });
  });
  // A newer plan set can void the engineer's-letter confirmation (#198), as an upload of one does.
  stampStructuralLetterVoid(db, projectId, "plan_set");
  // The reading-order text and the outlined-pages check are kept for plan-set rows only: read now.
  void extractDocumentText(db, docId, stored);
  return { documentId: docId, changed: true, was };
}

/**
 * THE FILES A PERSON NAMED THE PLAN SET ON THIS JOB, as "name|size": a door that receives the same
 * file again must not file it once more under its own guess (the person's choice wins). Only rows
 * still typed plan set count.
 */
export function personNamedPlanSetFiles(db: AppDb, projectId: string): Set<string> {
  const named = new Set<string>();
  for (const a of db.query<Row>("SELECT details FROM audit_logs WHERE project_id = ? AND action = ?", [projectId, PLAN_SET_NAMED_ACTION])) {
    try { const docId = text(JSON.parse(text(a.details)).documentId); if (docId) named.add(docId); } catch { /* unreadable fact: skip */ }
  }
  const out = new Set<string>();
  if (!named.size) return out;
  for (const d of db.query<Row>("SELECT id, original_filename, size_bytes FROM project_documents WHERE project_id = ? AND doc_type = 'plan_set'", [projectId])) {
    if (named.has(text(d.id))) out.add(`${text(d.original_filename)}|${Number(d.size_bytes)}`);
  }
  return out;
}
