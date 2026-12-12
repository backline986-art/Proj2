// EVERY WITHHELD READING IS OFFERED BACK ON A REVIEW ITEM: THE VALUE, WHERE IT WAS READ, ONE CLICK (#413).
//
// An unattended parse withholds a low-confidence reading and lists it in the snapshot's parse-review
// record (parseReview.ts). The values sat only in the notes of one advisory item, and the item a
// person was actually sent to (QC's "Homeowner name" blocker) had an empty box: the person re-read
// the sheet and typed what the reader had already read. 103 stored reads, 2026-12-03: 977 withheld
// readings, 9 on the median job.
//
// THE RECORD IS NEVER REWRITTEN HERE. A reading counts as still withheld while the record lists it
// `saved: false` AND its field holds no value (stillWithheld): once any door gives the field a value
// the offer is over, and the record keeps what the reader read (the to-do lane and the bill wait
// read it, and whether a NAMED person answered is the field history's question, #421).
//
// ONE ITEM PER FIELD, AND QC'S WINS. Review items are keyed by field name and QC dedupes on it
// (qc.ensureReviewItem), so a second row on a field QC asks about would stand in the way of its
// blocker. So: where QC has (or later files) the field's item, the offer rides THAT item, in its
// suggested-value box and its source line; only a field nothing else asks about gets an item of its
// own, of the advisory type PARSE_WITHHELD_ISSUE_TYPE (never a gate). QC adopts such an item if it
// later fails on the field, and never closes one merely because its own check passes.
//
// RULE 2. An account / meter reading is never in the record (parseReview blanks it), so it is never
// offered here either: the item says which sheet it was read on and to read it from the bill or the
// meter photo — or, when the documents print two different numbers, that both are shown on the item
// (kept for staff in billFieldReadings, #423; the card fetches them, no value is written here).
// Nothing in this file reaches a model.
import type { ParserPayload, ParseReviewRecord, ParseReviewValue } from "../../shared/src/types";
import type { AppDb } from "./db";
import { id } from "./ids";
import { fieldAliases } from "./normalize";
import { PARSE_REVIEW_KEY, PARSE_WITHHELD_ISSUE_TYPE } from "./parseReview";
import { isPlannerSecretKey } from "./projectSecrets";
import { billFieldOfKey, openBillFieldConflicts } from "./billFieldReadings";
import { nowIso } from "./time";

const text = (v: unknown): string => (v == null ? "" : String(v).replace(/\s+/g, " ").trim());
const blank = (snapshot: ParserPayload | null | undefined, key: string): boolean => {
  const v = snapshot ? snapshot[key] : undefined;
  return v == null || (Array.isArray(v) ? v.length === 0 : typeof v === "object" ? false : String(v).trim() === "");
};

function recordOf(snapshot: ParserPayload | null | undefined): Partial<ParseReviewRecord> | null {
  const raw = snapshot ? snapshot[PARSE_REVIEW_KEY] : null;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Partial<ParseReviewRecord>) : null;
}

/** The readings still withheld: listed `saved: false` and their field still holds no value. */
export function stillWithheld(snapshot: ParserPayload | null | undefined): ParseReviewValue[] {
  const rows = recordOf(snapshot)?.uncertain;
  if (!Array.isArray(rows)) return [];
  return rows.filter((u): u is ParseReviewValue => Boolean(u) && typeof u === "object" && typeof u.field === "string" && u.field !== "" && u.saved !== true && blank(snapshot, u.field));
}

/** The name a parser key is asked under in the review queue: QC's name where it has one (owner ->
 *  homeownerName, pvMicroModel -> inverterModel), else the key itself. */
export function reviewFieldFor(parserKey: string): string {
  for (const [name, keys] of Object.entries(fieldAliases)) if (keys.includes(parserKey)) return name;
  return parserKey;
}

/** The parser keys a review field's answer may land on, in the queue's own order. */
const keysOf = (fieldName: string): string[] => fieldAliases[fieldName] ?? [fieldName];

/** What the field holds now under any of its keys ("" when every one is empty): once this is not
 *  blank, the offer to accept the parser's withheld reading is over. */
export function heldValueFor(snapshot: ParserPayload | null | undefined, fieldName: string): string {
  for (const key of [...new Set([...keysOf(fieldName), fieldName])]) if (!blank(snapshot, key)) return text(snapshot![key]);
  return "";
}

/**
 * WHERE AN ANSWER TO THIS REVIEW FIELD LANDS. The queue writes a field's first parser key (inverter
 * model -> invModel). When that key is empty and was never read, and the reader's withheld reading
 * sits under a LATER key of the same field (the micro's model), the answer lands there: the person
 * is answering what the reader read, and the offer on the item is that reading. Any other case is
 * the first key, as before.
 */
export function withheldAnswerKey(snapshot: ParserPayload | null | undefined, fieldName: string): string {
  const keys = keysOf(fieldName);
  if (!blank(snapshot, keys[0])) return keys[0];
  const withheld = new Set(stillWithheld(snapshot).map((u) => u.field));
  if (withheld.has(keys[0])) return keys[0];
  return keys.find((k) => withheld.has(k)) ?? keys[0];
}

/** A value a person can accept as it stands: short, and nothing in it was redacted. */
const OFFER_MAX = 60;
const offerable = (value: string): boolean => value !== "" && value.length <= OFFER_MAX && !/\[(?:number )?withheld\]/i.test(value);

const KIND_WORDS: Record<string, string> = {
  unreadable: "hard to read", guessed: "a guess, no line to cite", inferred: "worked out, not printed as this value",
  conflicting: "the documents disagree", unconfirmed: "printed once", unsure: "low confidence",
};

export interface WithheldOffer {
  /** The parser key the reading was read under (what an accept writes). */
  parserKey: string;
  /** The reading, "" when it cannot be offered (an account / meter reading, a long or redacted value). */
  value: string;
  /** Where it was read and why it was not saved: the item's source line. */
  source: string;
  /** One plain sentence for an item of its own. */
  notes: string;
  /** The source line says the documents disagree and both readings are on the item (#423): it
   *  replaces an older line on the field's item, which said the reading was not kept. */
  supersedesSource?: boolean;
}

/** The offer one withheld reading makes. `disagreeing`: the bill fields whose readings the documents
 *  disagree on and that are still blank (billFieldReadings.openBillFieldConflicts, #423) — both
 *  readings are kept for staff and shown on the field's item, so the line says so (never a value). */
function offerOf(snapshot: ParserPayload | null | undefined, u: ParseReviewValue, disagreeing: ReadonlySet<string> = new Set()): WithheldOffer {
  const secret = isPlannerSecretKey(u.field);
  const value = secret ? "" : text(u.value);
  const where = text(u.sheet) ? `on ${text(u.sheet)}` : "in the documents";
  const kind = KIND_WORDS[text(u.kind)] ?? "low confidence";
  const conflict = (recordOf(snapshot)?.conflicts ?? []).find((c) => c && c.field === u.field);
  const readings = !secret && conflict ? (conflict.readings ?? []).map((r) => [text(r.value), text(r.sheet) || text(r.source)].filter(Boolean).join(" on ")).filter(Boolean) : [];
  const billField = secret ? billFieldOfKey(u.field) : null;
  const keptForStaff = billField !== null && disagreeing.has(billField);
  const parts = [
    keptForStaff
      ? `Read ${where} and not saved: the documents print two different ${billField === "accountNumber" ? "account" : "meter"} numbers. Both readings are shown on this item, each with where it was read.`
      : secret
      ? `Read ${where} and not saved. The reading is not kept here: read it from the bill or the meter photo.`
      : `Read ${where} and not saved (${kind})${text(u.excerpt) ? `: "${text(u.excerpt)}"` : ""}.`,
    secret ? "" : text(u.reason),
    !secret && text(u.printedOn) ? `The same value is printed on ${text(u.printedOn)}.` : "",
    readings.length >= 2 ? `The documents disagree: ${readings.slice(0, 4).join(" vs ")}.` : conflict && secret && !keptForStaff ? "The documents disagree on it." : "",
  ].filter(Boolean);
  const source = parts.join(" ").slice(0, 600);
  const shown = offerable(value) ? value : "";
  const notes = shown
    ? `The parser read "${shown}" ${where} and did not save it (${kind}). Accept it if the documents say so, correct it, or dismiss it to leave the field blank.`
    : `The parser read a value ${where} and did not save it (${kind}). Enter it from the documents, or dismiss this to leave the field blank.`;
  return { parserKey: u.field, value: shown, source, notes, ...(keptForStaff ? { supersedesSource: true } : {}) };
}

/** The offer a review item on `fieldName` carries: the first still-withheld reading among the
 *  field's keys. null when none of them was withheld (or every one has a value by now). */
export function withheldOffer(snapshot: ParserPayload | null | undefined, fieldName: string, disagreeing: ReadonlySet<string> = new Set()): WithheldOffer | null {
  const open = stillWithheld(snapshot);
  if (!open.length) return null;
  for (const key of [...new Set([...keysOf(fieldName), fieldName])]) {
    const hit = open.find((u) => u.field === key);
    if (hit) return offerOf(snapshot, hit, disagreeing);
  }
  return null;
}

/**
 * KEEP THE ITEMS IN STEP WITH THE RECORD. Runs at the end of every QC run (creation, every edit door,
 * a review answer), after QC has written its own items:
 *   - a still-withheld reading whose field has NO item gets one of its own (advisory), when its value
 *     can be offered; one whose field has a pending item with an empty suggestion gets the offer there;
 *   - an item of this type whose field now holds a value is closed (the offer is over);
 *   - an item a person dismissed is never raised again (any existing row for the field is left alone).
 * Returns how many items of its own it opened and closed.
 */
export function syncWithheldReadingItems(db: AppDb, projectId: string, snapshot: ParserPayload | null | undefined): { opened: number; closed: number } {
  const ts = nowIso();
  let opened = 0;
  let closed = 0;
  const open = stillWithheld(snapshot);
  const openFields = new Set(open.map((u) => reviewFieldFor(u.field)));
  // The bill fields the documents print two different numbers for (#423): presence only.
  let disagreeing: ReadonlySet<string> = new Set();
  try { disagreeing = new Set(Object.keys(openBillFieldConflicts(db, projectId))); } catch { disagreeing = new Set(); }
  // The offer is over: the field holds a value now (a person's accept, an edit, a later read).
  const mine = db.query<{ id: string; field_name: string }>(
    "SELECT id, field_name FROM human_review_items WHERE project_id = ? AND issue_type = ? AND status = 'pending'", [projectId, PARSE_WITHHELD_ISSUE_TYPE]);
  for (const item of mine) {
    if (openFields.has(String(item.field_name))) continue;
    const answered = heldValueFor(snapshot, String(item.field_name)) !== "";
    db.run("UPDATE human_review_items SET status = 'approved', notes = ?, updated_at = ? WHERE id = ?",
      [answered ? "Auto-resolved: the field holds a value now." : "Auto-resolved: a later read no longer lists this reading as withheld.", ts, item.id]);
    closed++;
  }
  for (const fieldName of openFields) {
    const offer = withheldOffer(snapshot, fieldName, disagreeing);
    if (!offer) continue;
    const existing = db.get<{ id: string; status: string; llm_suggested_value: string | null; source_excerpt: string | null }>(
      "SELECT id, status, llm_suggested_value, source_excerpt FROM human_review_items WHERE project_id = ? AND field_name = ? LIMIT 1", [projectId, fieldName]);
    if (existing) {
      if (existing.status !== "pending") continue;
      if (!text(existing.llm_suggested_value) && offer.value) db.run("UPDATE human_review_items SET llm_suggested_value = ?, updated_at = ? WHERE id = ?", [offer.value, ts, existing.id]);
      if (!text(existing.source_excerpt) || (offer.supersedesSource && text(existing.source_excerpt) !== offer.source)) db.run("UPDATE human_review_items SET source_excerpt = ?, updated_at = ? WHERE id = ?", [offer.source, ts, existing.id]);
      continue;
    }
    // An item of its own only when there is a value to accept: a reading that cannot be offered (an
    // account / meter number, a long or structured value) stays on the one summary item.
    if (!offer.value) continue;
    db.run(
      `INSERT INTO human_review_items
         (id, project_id, issue_type, field_name, parser_value, llm_suggested_value, source_excerpt, status, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, '', ?, ?, 'pending', ?, ?, ?)`,
      [id(), projectId, PARSE_WITHHELD_ISSUE_TYPE, fieldName, offer.value, offer.source, offer.notes, ts, ts],
    );
    opened++;
  }
  return { opened, closed };
}
