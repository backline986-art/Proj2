// WHEN THE DOCUMENTS PRINT TWO DIFFERENT ACCOUNT / METER NUMBERS, STAFF SEE BOTH — A MODEL NEVER DOES (#423).
//
// The plan set reads meter 11111 and the bill reads 22222 (made-up numbers). The parse rightly saves
// neither (emailIntake.payloadFromExtraction: a disagreement goes to a person), and its review record
// blanks both readings (parseReview.ts, rule 2). Before this module that was the end of them: the
// field was blank, the review item said "another reading exists; the reading is not kept here", and
// the reviewer said "Meter number missing" — the person was shown NEITHER number and re-read both
// documents by hand (12-job intake re-run, 2026-12-02).
//
// THE STORE. Each distinct reading is kept in its own table (bill_field_readings, migration v103),
// with the document it was read on (plan set, utility bill, meter photo) and the sheet. Two readings
// are "different" the way the bill cross-check compares them (billCrossChecks.billNumberAgreement):
// account numbers by their digits, meter numbers by letters and digits.
//
// WHO READS IT. Only:
//   - the staff route GET /api/projects/:id/bill-field-readings (server.ts), which the Human Review
//     card on the field fetches: both readings, each with where it was read, and a "use this one"
//     button that answers through the ordinary human-verify edit (a named person's pick, #421);
//   - presence-only callers (openBillFieldConflicts): QC, the reviewer and the withheld-reading offer
//     say "two different meter numbers" (sources named, never a value) instead of "missing";
//   - the secret scrubbers (storedBillFieldReadingsByKind): projectSecrets.projectKnownSecrets reads
//     them by the project id into THE ONE known-values list (#622), so every value-keyed door — the
//     image mask, the planner's filter, the digest, the emails, a shared rule row and the model payload
//     scan's job context — redacts a reading like the job's own account / meter number.
//
// RULE 2 IS UNCHANGED. No reading goes into the parser snapshot, the parse-review record, a review item,
// a QC or reviewer message, the project detail, an audit row or a log line. The readings stay after a
// pick (the other one is still a number printed on this job's documents, and the scrubbers keep it).
//
// A LEAF: the db handle and types only, so projectSecrets (itself a leaf) and the scan can import it.
import { randomUUID } from "node:crypto";
import type { ParserExtractionConflict } from "../../shared/src/types";
import type { AppDb } from "./db";

export type BillFieldKey = "accountNumber" | "meterNumber";

/** The parser keys each bill field is read under. The same lists as normalize.fieldAliases (plus the
 *  canonical name) — billFieldConflictReadings.test pins the two equal; a leaf cannot import normalize. */
export const BILL_FIELD_PARSER_KEYS: Readonly<Record<BillFieldKey, readonly string[]>> = {
  accountNumber: ["accountNumber", "account", "ubAccountNumber"],
  meterNumber: ["meterNumber", "meter", "ubMeterNumber"],
};

/** Which bill field a parser key reads ("meter" -> meterNumber). null: not a bill field. */
export function billFieldOfKey(key: string): BillFieldKey | null {
  for (const [field, keys] of Object.entries(BILL_FIELD_PARSER_KEYS) as Array<[BillFieldKey, readonly string[]]>) {
    if (keys.includes(key)) return field;
  }
  return null;
}

/** What two readings are compared by: an account number's digits (bills print separators), a meter
 *  number's letters and digits — billCrossChecks.billNumberAgreement's comparison. "" = no reading. */
export function readingKey(field: BillFieldKey, value: unknown): string {
  const s = String(value ?? "").normalize("NFKC");
  return field === "accountNumber" ? s.replace(/\D/g, "") : s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export interface BillFieldReading {
  /** As printed (whitespace collapsed). Staff-only: never in a message, a log or a prompt. */
  value: string;
  /** The document it was read on: plan_set | utility_bill | meter_photo | structural_letter | document. */
  source: string;
  /** The sheet / page hint the read gave ("E-1", "page 2"); "" when none. */
  sheet: string;
}

/** An account / meter number has at least 5 digits (the model payload scan's identifier shape). */
const identifierShaped = (value: unknown): boolean => (String(value ?? "").normalize("NFKC").match(/\d/g) ?? []).length >= 5;

const SOURCES = new Set(["plan_set", "utility_bill", "meter_photo", "structural_letter"]);
const MAX_READINGS = 4;
const MAX_VALUE = 40;
const sourceOf = (v: unknown): string => (SOURCES.has(String(v ?? "")) ? String(v) : "document");
/** A sheet hint as kept: letters, digits, spaces, dots, commas, hyphens; short. */
const sheetOf = (v: unknown): string => String(v ?? "").replace(/[^A-Za-z0-9 .,-]/g, "").replace(/\s+/g, " ").trim().slice(0, 40);

/**
 * THE DIFFERENT READINGS OF EACH BILL FIELD among a read's listed conflicts: two or more readings
 * that do not compare equal (readingKey), the first of each kept with its document and sheet. A
 * field whose listed readings all agree is no disagreement and is left out. Pure.
 */
export function billFieldConflictReadings(conflicts: readonly ParserExtractionConflict[] | null | undefined): Array<{ field: BillFieldKey; readings: BillFieldReading[] }> {
  const byField = new Map<BillFieldKey, Map<string, BillFieldReading>>();
  for (const conflict of conflicts ?? []) {
    const field = conflict && typeof conflict.field === "string" ? billFieldOfKey(conflict.field) : null;
    if (!field) continue;
    const seen = byField.get(field) ?? new Map<string, BillFieldReading>();
    for (const r of Array.isArray(conflict.readings) ? conflict.readings : []) {
      if (!r || (typeof r.value !== "string" && typeof r.value !== "number")) continue;
      const value = String(r.value).replace(/\s+/g, " ").trim();
      const key = readingKey(field, value);
      // Not an account / meter number: fewer than 5 digits (a stray "1", a "200A" rating misread as the
      // meter — kept, it would be scrubbed out of every model text and painted over on every page image
      // as if it were a secret), or longer than any number is. The scan's own shape (5+ digits).
      if (!identifierShaped(value) || value.length > MAX_VALUE || seen.has(key) || seen.size >= MAX_READINGS) continue;
      seen.set(key, { value, source: sourceOf(r.source), sheet: sheetOf(r.sheet) });
    }
    byField.set(field, seen);
  }
  return [...byField.entries()].filter(([, m]) => m.size >= 2).map(([field, m]) => ({ field, readings: [...m.values()] }));
}

/** Keep the readings for a project. Idempotent (one row per field and reading). Returns rows added. */
export function recordBillFieldReadings(db: AppDb, projectId: string, list: ReadonlyArray<{ field: BillFieldKey; readings: readonly BillFieldReading[] }>): number {
  let added = 0;
  const ts = new Date().toISOString();
  for (const { field, readings } of list) {
    for (const r of readings) {
      const key = readingKey(field, r.value);
      if (!identifierShaped(r.value)) continue;
      const before = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM bill_field_readings WHERE project_id = ? AND field = ? AND value_key = ?", [projectId, field, key]);
      if (Number(before?.n ?? 0) > 0) continue;
      db.run(
        "INSERT INTO bill_field_readings (id, project_id, field, value, value_key, source, sheet, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [randomUUID(), projectId, field, String(r.value).slice(0, MAX_VALUE), key, sourceOf(r.source), sheetOf(r.sheet), ts],
      );
      added++;
    }
  }
  return added;
}

interface Row { field: string; value: string; source: string; sheet: string }

function rowsOf(db: AppDb, projectId: string): Row[] {
  return db.query<Row>("SELECT field, value, source, sheet FROM bill_field_readings WHERE project_id = ? ORDER BY created_at, rowid", [projectId]);
}

/** Every reading kept for the project, as values only: what the secret scrubbers add to the job's own
 *  account / meter. Throws when the table cannot be read (callers already fail closed on a throw). */
export function storedBillFieldReadingValues(db: AppDb, projectId: string): string[] {
  return [...new Set(rowsOf(db, projectId).map((r) => String(r.value ?? "").trim()).filter((v) => v.length >= 4))];
}

/** The same readings with their kind, for the model payload scan's job context (modelPayloadScan,
 *  whose audit row names the kind, never the value). */
export function storedBillFieldReadingsByKind(db: AppDb, projectId: string): Array<{ kind: "account" | "meter"; value: string }> {
  return rowsOf(db, projectId)
    .map((r) => ({ kind: r.field === "accountNumber" ? "account" as const : "meter" as const, value: String(r.value ?? "").trim() }))
    .filter((r) => r.value.length >= 4);
}

const blankValue = (v: unknown): boolean => v == null || String(v).trim() === "";

/** The fields whose readings disagree AND that still hold no value on the project: the disagreements
 *  a person has not settled. The project's own columns decide (a pick, a typed value or a later read
 *  each give the field a value, and the question is over). */
function openFields(db: AppDb, projectId: string, project: { accountNumber?: unknown; meterNumber?: unknown }): Map<BillFieldKey, Row[]> {
  const out = new Map<BillFieldKey, Row[]>();
  for (const row of rowsOf(db, projectId)) {
    const field = row.field === "accountNumber" || row.field === "meterNumber" ? row.field : null;
    if (!field || !blankValue(project[field])) continue;
    out.set(field, [...(out.get(field) ?? []), row]);
  }
  for (const [field, rows] of out) if (rows.length < 2) out.delete(field);
  return out;
}

/** The project's account / meter columns, read straight off the row (callers that hold only the id). */
function projectColumns(db: AppDb, projectId: string): { accountNumber: string; meterNumber: string } {
  const row = db.get<{ account_number: string | null; meter_number: string | null }>("SELECT account_number, meter_number FROM projects WHERE id = ?", [projectId]);
  return { accountNumber: String(row?.account_number ?? ""), meterNumber: String(row?.meter_number ?? "") };
}

const SOURCE_WORDS: Record<string, string> = { plan_set: "the plan set", utility_bill: "the utility bill", meter_photo: "the meter photo", structural_letter: "the structural letter", document: "a document" };

/** The documents the readings came from, in words and without repeats ("the plan set", "the utility bill"). */
function sourceWords(rows: Row[]): string[] {
  return [...new Set(rows.map((r) => SOURCE_WORDS[r.source] ?? SOURCE_WORDS.document))];
}

/**
 * PRESENCE ONLY: each bill field whose readings disagree and that is still blank, with the documents
 * they were read on in words. Never a value or a sheet — what QC, the reviewer and the review item's
 * source line may say. `project` defaults to the project row's own columns.
 */
export function openBillFieldConflicts(db: AppDb, projectId: string, project?: { accountNumber?: unknown; meterNumber?: unknown }): Partial<Record<BillFieldKey, string[]>> {
  const out: Partial<Record<BillFieldKey, string[]>> = {};
  for (const [field, rows] of openFields(db, projectId, project ?? projectColumns(db, projectId))) out[field] = sourceWords(rows);
  return out;
}

/** THE STAFF VIEW (the route's body): each open disagreement with every reading, its document and its
 *  sheet. Values in it; served only to the staff screen, never logged. */
export function billFieldReadingsForStaff(db: AppDb, projectId: string): Array<{ field: BillFieldKey; readings: BillFieldReading[] }> {
  return [...openFields(db, projectId, projectColumns(db, projectId)).entries()]
    .map(([field, rows]) => ({ field, readings: rows.map((r) => ({ value: r.value, source: r.source, sheet: r.sheet })) }));
}

const FIELD_NAMES: Record<BillFieldKey, string> = { accountNumber: "account number", meterNumber: "meter number" };

/** "the plan set and the utility bill" / "the plan set" (two places on one document). */
function sourcesPhrase(sources: readonly string[]): string {
  const list = sources.length ? [...sources] : ["the documents"];
  return list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

/** The short title every door uses: "Two different meter numbers". */
export function conflictingReadingsTitle(field: BillFieldKey): string {
  return `Two different ${FIELD_NAMES[field]}s`;
}

/** The same disagreement as the installer is asked about it (the reviewer's correction comment): no
 *  value, and no pointer into the staff screens. */
export function conflictingReadingsAsk(field: BillFieldKey, sources: readonly string[]): string {
  const name = FIELD_NAMES[field];
  const where = sources.length === 1 ? `${sources[0]} prints two different ${name}s` : `${sourcesPhrase(sources)} print two different ${name}s`;
  return `${where.charAt(0).toUpperCase()}${where.slice(1)}. Confirm the ${name} for the service address from the customer's current bill${field === "meterNumber" ? " or a meter photo" : ""}.`;
}

/**
 * The sentence every door says instead of "missing" (QC's item, the reviewer, the withheld offer):
 * which documents disagree, that neither was saved, and where a person picks one. No value, ever.
 * `waitingOnBill`: no bill or meter photo is on file, so the job is also waiting on one.
 */
export function conflictingReadingsMessage(field: BillFieldKey, sources: readonly string[], waitingOnBill = false): string {
  const name = FIELD_NAMES[field];
  const where = sources.length === 1 ? `${sources[0]} prints two different ${name}s` : `${sourcesPhrase(sources)} print two different ${name}s`;
  const lead = `${where.charAt(0).toUpperCase()}${where.slice(1)}, so neither was saved. Both readings are shown on this job's ${name} item in Human Review, each with where it was read: pick the right one there.`;
  const wait = waitingOnBill ? ` No utility bill or meter photo is on file yet; the ${name} is confirmed from ${field === "accountNumber" ? "the customer's bill" : "the customer's bill or a meter photo"}.` : "";
  return `${lead}${wait} Only the interconnection (NEM) application needs it.`;
}
