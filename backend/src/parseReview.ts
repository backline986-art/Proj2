// WHAT A PARSE DID NOT SETTLE, KEPT WITH THE PROJECT.
//
// Every intake door ends a parse knowing things a person needs: which values it read but could
// not vouch for, which plan-set pages nobody read (over the image-page cap, over the text bound,
// text drawn as outlines), which documents disagreed. The Parser page showed these and dropped
// them at Save; the unattended doors (email, bulk drop) wrote the withheld field names to the
// audit log only. So every saved project read "parser completed without explicit review flags".
//
// This module is the one shape for that record (shared ParseReviewRecord, snapshot key
// `parseReview`), its validator (the Parser page posts it, so it is never trusted), the summary
// counts normalize.ts prints, and the single advisory review-queue item the unattended doors raise.
//
// RULE 2: an account / meter field's reading is never copied here, and the job's own account and
// meter digits are scrubbed from every line. The record is an object, so it is not a fill value
// and never reaches the planner prompt (resolveRecipeFieldValues skips object values).
import crypto from "node:crypto";
import type { ParseReviewRecord, ParseReviewValue, ParserExtractionResponse, ParserPayload } from "../../shared/src/types";
import { redactDigitRuns, redactSecretValues } from "../../shared/src/portalSafety";
import type { AppDb } from "./db";
import { isPlannerSecretKey } from "./projectSecrets";
import { partlyReadLine } from "./slotText";
import { nowIso } from "./time";

export const PARSE_REVIEW_KEY = "parseReview";
/** The advisory review-queue item an unattended parse raises (never a gate: repository.ts
 *  ADVISORY_REVIEW_ISSUE_TYPES, dashboard.js the same list). */
export const PARSE_REVIEW_ISSUE_TYPE = "Parser read needs a look";
export const PARSE_REVIEW_FIELD = "parse_review";
/** ONE WITHHELD READING, ON ITS OWN ITEM (#413): the value, where it was read, and a box that already
 *  holds it, so accepting is one click (withheldReadings.ts writes and closes these). Advisory like
 *  the item above: it never holds a gate. A field QC asks about keeps QC's own item, which carries
 *  the same offer; this type is only for a field nothing else has an item on. */
export const PARSE_WITHHELD_ISSUE_TYPE = "Read but not saved";

const FIELD_ID = /^[A-Za-z][A-Za-z0-9_]{0,60}$/;
/** Field ids whose READING is a secret (rule 2): the planner's own predicate, so the two cannot differ. */
const SECRET_FIELD = { test: (field: string) => isPlannerSecretKey(field) };
const MAX = { flags: 60, flagChars: 600, values: 120, text: 300, value: 200, conflicts: 60, readings: 6, pages: 400, doorNotes: 20 } as const;

const str = (v: unknown, cap: number): string => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : v && typeof v === "object" ? JSON.stringify(v) : "").replace(/\s+/g, " ").trim().slice(0, cap);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** A "where it is printed" phrase as kept: "pages 1, 3 and the utility bill". Letters, digits, commas
 *  and hyphens only, so a posted record cannot carry anything else in it. */
const printedOnOf = (v: unknown): string => (typeof v === "string" ? v : "").replace(/[^A-Za-z0-9 ,-]/g, "").replace(/\s+/g, " ").trim().slice(0, 160);

/** The job's own account / meter readings, as a scrubber: the shared redactor (the one the planner's
 *  fields go through) replaces them wherever they stand in a line, separators ignored. */
function scrubberFor(secrets: readonly unknown[]): (text: string) => string {
  const list = secrets.map((v) => String(v ?? "").trim()).filter(Boolean);
  return (text) => (list.length ? redactSecretValues(text, list, () => "[withheld]") : text);
}

function secretsOf(payload: ParserPayload | null | undefined): unknown[] {
  const p = payload ?? {};
  return [p.account, p.meter, p.ubAccountNumber, p.ubMeterNumber, p.accountNumber, p.meterNumber];
}

/** What stands where a long number was (redactDigitRuns). No digit in it, so a second pass over a
 *  saved record changes nothing (normalize.ts validates the record again on every save). */
const NUMBER_WITHHELD = "[number withheld]";
/** All a record ever says about an account / meter reading it does not carry. */
const ANOTHER_READING = "another reading exists";
const SECRET_NOT_KEPT = "the reading is not kept here: read it from the bill or the meter photo";
/** A field value at most this long is a stated value (a zip, a size, a street line), not a narrative. */
const SHORT_VALUE = 60;

const digitsOf = (text: string): string => text.normalize("NFKC").replace(/\D/g, "");

/**
 * THE LONG NUMBERS THIS JOB STATES UNDER A NON-SECRET FIELD — the only ones prose may keep: each
 * number in a short value of the payload (kW, watts, zip, the street number, a phone) and in the
 * record's own non-secret readings (a withheld zip is shown as read, so prose repeating it says
 * nothing new). Never a narrative field's text, never a value under a secret key, and never a
 * number that IS one of the job's secrets.
 */
function knownNumbers(payload: ParserPayload | null | undefined, uncertain: unknown[], secrets: readonly unknown[]): Set<string> {
  const known = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== "string" && typeof value !== "number") return;
    const text = String(value).trim();
    if (!text || text.length > SHORT_VALUE) return;
    for (const part of [text, ...(text.match(/\d[\d,.]*\d/g) ?? [])]) {
      const digits = digitsOf(part);
      if (digits.length >= 5) known.add(digits);
    }
  };
  for (const [key, value] of Object.entries(payload ?? {})) {
    if (key !== PARSE_REVIEW_KEY && !SECRET_FIELD.test(key)) add(value);
  }
  for (const entry of uncertain.map(obj)) {
    if (!SECRET_FIELD.test(str(entry.field, 61))) add(entry.value);
  }
  for (const secret of secrets) known.delete(digitsOf(String(secret ?? "")));
  return known;
}

/** Validate and bound a posted record. Returns null when there is nothing in it. */
export function sanitizeParseReview(raw: unknown, payload?: ParserPayload | null): ParseReviewRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  // The secrets to scrub: the job's own account / meter, AND the reading of any secret field the
  // record itself lists (a withheld account number is not in the payload, but a reason beside it
  // may quote it).
  const listed = [...arr(r.uncertain), ...arr(r.conflicts).flatMap((c) => arr(obj(c).readings).map((x) => ({ field: obj(c).field, value: obj(x).value })))]
    .map(obj).filter((e) => SECRET_FIELD.test(str(e.field, 61))).map((e) => e.value);
  const secrets = [...secretsOf(payload), ...listed];
  const scrub = scrubberFor(secrets);
  const line = (v: unknown, cap: number) => scrub(str(v, cap));
  // FREE PROSE CAN QUOTE AN ACCOUNT OR METER NUMBER NOBODY HOLDS AS A VALUE: the read returned no
  // account field and quoted the digits in its notes, or in another field's reason or excerpt, or
  // as "the other reading". No value-keyed scrub can find those, and no later one will (the project
  // does not hold them as a secret). So every run of 5+ digits, separators ignored, leaves every
  // prose line of EVERY field — unless it is exactly a number this job states under a non-secret
  // field (knownNumbers: a zip, a wattage, a street number).
  const known = knownNumbers(payload, arr(r.uncertain), secrets);
  const prose = (v: unknown, cap: number) => redactDigitRuns(line(v, cap), (digits) => known.has(digits), () => NUMBER_WITHHELD);
  // A SECRET FIELD'S OWN PROSE IS NEVER KEPT AT ALL ("a smudged digit: … or …"; a meter id is often
  // letters and digits, which no digit rule finds). The record says only that the reading is not
  // here and, when the prose quoted one or the documents disagree, that another reading exists.
  const secretNote = (v: unknown, another = false) => {
    const said = str(v, MAX.text);
    return `${another || /\d/.test(said) || said.includes(ANOTHER_READING) ? `${ANOTHER_READING}; ` : ""}${SECRET_NOT_KEPT}`;
  };
  // A non-secret field's own READING is the thing a person must see (a withheld street, a zip): a
  // short one is kept as read; a long one is prose and takes the prose rule.
  const reading = (v: unknown) => (str(v, MAX.value).length <= SHORT_VALUE ? line(v, MAX.value) : prose(v, MAX.value));
  const pagesOf = (v: unknown) => [...new Set(arr(v).map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 100_000))].sort((a, b) => a - b).slice(0, MAX.pages);
  const flags = [...new Set(arr(r.flags).map((f) => prose(f, MAX.flagChars)).filter(Boolean))].slice(0, MAX.flags);
  const uncertain: ParseReviewValue[] = [];
  for (const entry of arr(r.uncertain).slice(0, MAX.values)) {
    const e = obj(entry);
    const field = str(e.field, 61);
    if (!FIELD_ID.test(field)) continue;
    const secret = SECRET_FIELD.test(field);
    uncertain.push({
      field,
      value: secret ? "" : reading(e.value),
      kind: str(e.kind, 24).toLowerCase().replace(/[^a-z_]/g, "") || "unsure",
      reason: secret ? secretNote(e.reason, arr(r.conflicts).some((c) => str(obj(c).field, 61) === field)) : prose(e.reason, MAX.text),
      sheet: prose(e.sheet, 60),
      excerpt: secret ? "" : prose(e.excerpt, MAX.value),
      saved: e.saved === true,
      // Where the documents print the value (#413): page numbers and document names only, and never
      // for a secret field (nothing about where an account / meter reading stands is kept).
      ...(printedOnOf(secret ? "" : e.printedOn) ? { printedOn: printedOnOf(e.printedOn) } : {}),
    });
  }
  const missing = arr(r.missing).slice(0, MAX.values).map(obj)
    .map((m) => ({ field: str(m.field, 61), why: SECRET_FIELD.test(str(m.field, 61)) ? prose(m.why, MAX.text).replace(/\S*\d\S*/g, NUMBER_WITHHELD) : prose(m.why, MAX.text) }))
    .filter((m) => FIELD_ID.test(m.field));
  const conflicts = arr(r.conflicts).slice(0, MAX.conflicts).map(obj)
    .map((c) => {
      const field = str(c.field, 61);
      const secret = SECRET_FIELD.test(field);
      return {
        field,
        // The OTHER reading of a field is prose here: kept only when it is a number the job states.
        readings: arr(c.readings).slice(0, MAX.readings).map(obj).map((x) => ({ value: secret ? "" : prose(x.value, MAX.value), source: str(x.source, 40).replace(/[^A-Za-z_ ]/g, ""), sheet: prose(x.sheet, 60) })),
        note: secret ? secretNote(c.note, true) : prose(c.note, MAX.text),
      };
    })
    .filter((c) => FIELD_ID.test(c.field));
  const seenPages = new Set<number>();
  const pagesNotRead = arr(r.pagesNotRead).map(obj)
    .map((p) => ({ page: Number(p.page), reason: prose(p.reason, 200) }))
    .filter((p) => Number.isInteger(p.page) && p.page > 0 && p.page < 100_000 && !seenPages.has(p.page) && Boolean(seenPages.add(p.page)))
    .sort((a, b) => a.page - b.page)
    .slice(0, MAX.pages);
  const record: ParseReviewRecord = {
    door: str(r.door, 40).toLowerCase().replace(/[^a-z_]/g, "") || "unknown",
    recordedAt: /^\d{4}-\d{2}-\d{2}T/.test(str(r.recordedAt, 40)) ? str(r.recordedAt, 40) : nowIso(),
    flags,
    uncertain,
    missing,
    conflicts,
    visionPages: pagesOf(r.visionPages),
    visionFields: [...new Set(arr(r.visionFields).map((f) => str(f, 61)).filter((f) => FIELD_ID.test(f)))].slice(0, MAX.values),
    pagesNotRead,
  };
  // The door's own sentences (#414). A file name in one is the client's text: it takes the prose
  // rule like every other line, so a number in a name is never kept.
  const doorNotes = [...new Set(arr(r.doorNotes).map((n) => prose(n, MAX.flagChars)).filter(Boolean))].slice(0, MAX.doorNotes);
  if (doorNotes.length) record.doorNotes = doorNotes;
  return parseReviewIsEmpty(record) ? null : record;
}

function parseReviewIsEmpty(r: ParseReviewRecord): boolean {
  return !r.flags.length && !r.uncertain.length && !r.missing.length && !r.conflicts.length && !r.visionPages.length && !r.visionFields.length && !r.pagesNotRead.length && !(r.doorNotes ?? []).length;
}

/**
 * VALUES READ FROM PICTURE PAGES ARE SAID, EVERYWHERE THE RECORD IS SHOWN. An image read is the
 * weakest read there is (no text layer to check it against), and at an unattended door nobody saw
 * it happen: a clean hybrid read used to save its picture-page values and show nothing. One
 * sentence, the same in the review item, the project's parser summary and the dashboard panel
 * (dashboard.js parseReviewPanelHtml carries the same words; parseReviewIntake.test pins them).
 * "" when no field came from the image read.
 */
export function visionReadLine(review: Pick<ParseReviewRecord, "visionFields"> | null | undefined): string {
  const n = review?.visionFields?.length ?? 0;
  if (!n) return "";
  return n === 1 ? "1 field was read from picture pages: check it against the sheet" : `${n} fields were read from picture pages: check them against the sheet`;
}

/** The counts normalize.ts prints in the project's parser summary. Nothing here ever reads as
 *  "clean": an empty list means the record holds none of that kind. */
export function parseReviewSummaryLines(review: ParseReviewRecord | null | undefined, payload?: ParserPayload | null): string[] {
  if (!review) return [];
  const lines: string[] = [];
  // A reading is "withheld" only while its field still holds no value (#413): once a person accepts
  // or enters it, the record keeps what the reader read but nothing waits on a person any more.
  const holds = (field: string): boolean => { const v = payload?.[field]; return v != null && String(v).trim() !== ""; };
  const withheld = review.uncertain.filter((u) => !u.saved && !holds(u.field)).length;
  const kept = review.uncertain.filter((u) => u.saved).length;
  if (withheld) lines.push(`${withheld} value(s) read but withheld for a person to confirm`);
  if (kept) lines.push(`${kept} saved value(s) the read could not confirm`);
  if (review.conflicts.length) lines.push(`${review.conflicts.length} conflict(s) between readings`);
  if (review.pagesNotRead.length) lines.push(`${review.pagesNotRead.length} plan-set page(s) not read`);
  if (review.missing.length) lines.push(`${review.missing.length} field(s) no document states`);
  const vision = visionReadLine(review);
  if (vision) lines.push(vision);
  const doorNotes = review.doorNotes ?? [];
  if (doorNotes.length) lines.push(`${doorNotes.length} note(s) on how the files were typed and read`);
  return lines;
}

/** One withheld or unconfirmed value an unattended parse hands to the record. */
export interface UncertainRead { field: string; value: unknown; kind: string; reason: string; sheet?: string; excerpt?: string; saved: boolean; printedOn?: string }

/** The record an UNATTENDED parse (email intake, bulk drop) leaves: built from the extraction the
 *  shared reader returned, through the same validator the Parser page's posted record takes. */
export function parseReviewFromExtraction(
  door: string,
  extraction: Pick<ParserExtractionResponse, "notes" | "conflicts" | "visionPages" | "visionFields" | "visionSkipped" | "outlinedTextPages" | "planTextPagesNotRead" | "imagePagesReadFailed" | "documentsPartlyRead"> | null | undefined,
  uncertain: readonly UncertainRead[],
  payload?: ParserPayload | null,
  /** Pages the door itself never took the text of (past its page cap), each with its reason. */
  alsoNotRead: ReadonlyArray<{ page: number; reason: string }> = [],
  /** What the door did with the files that a person must be told (emailIntake: a second plan set
   *  left unread, a file re-typed on the reader's word, no plan set at all). */
  doorNotes: readonly string[] = [],
): ParseReviewRecord | null {
  if (!extraction) return null;
  // A bill or letter the reader was given only part of is SAID, with how much (#414): it is the
  // door's own fact, kept whether or not the read left anything else open.
  const fileNotes = [...doorNotes, ...(extraction.documentsPartlyRead ?? []).map(partlyReadLine)];
  const pagesNotRead = [
    ...alsoNotRead,
    ...(extraction.visionSkipped ?? []).map((s) => ({ page: s.page, reason: s.reason })),
    ...(extraction.outlinedTextPages ?? []).map((page) => ({ page, reason: "text drawn as outlines; a person reads this page" })),
    ...(extraction.planTextPagesNotRead ?? []).map((page) => ({ page, reason: "over the text read's length bound; not read" })),
  ];
  // THE FIELDS THE IMAGE READ GAVE THIS JOB: the ones it SAVED. The merge already leaves out a field
  // the text read answered; a withheld one is listed under `uncertain`, and one outside the save
  // allowlist is on no project. (No payload: the caller's list as it stands.)
  const held = (field: string) => { const v = payload?.[field]; return v != null && v !== "" && !(Array.isArray(v) && !v.length); };
  const visionFields = (extraction.visionFields ?? []).filter((field) => !payload || held(field));
  // The model's notes are a review line only when the parse left something open: on a clean read
  // they are commentary, and a record that exists only to hold commentary would read as a problem.
  // A value read from a picture page IS something open: the notes name the pages and say to verify.
  const open = uncertain.length || pagesNotRead.length || (extraction.conflicts ?? []).length || extraction.imagePagesReadFailed || visionFields.length || fileNotes.length;
  return sanitizeParseReview({
    door,
    recordedAt: nowIso(),
    flags: open && extraction.notes ? [extraction.notes] : [],
    uncertain,
    conflicts: (extraction.conflicts ?? []).map((c) => ({ field: c.field, readings: c.readings, note: c.note })),
    visionPages: extraction.visionPages ?? [],
    visionFields,
    pagesNotRead,
    doorNotes: fileNotes,
  }, payload);
}

const listPages = (pages: number[]): string => {
  const out: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    out.push(j > i ? `${pages[i]}-${pages[j]}` : String(pages[i]));
    i = j;
  }
  return out.join(", ");
};

/** The one sentence set a person reads in the review queue. "" when nothing needs a look. */
export function parseReviewNotice(review: ParseReviewRecord | null | undefined): string {
  if (!review) return "";
  const parts: string[] = [];
  // What the door did with the files comes first: "no plan set" or "the letter was only partly
  // read" changes how every line after it is to be taken.
  const doorNotes = review.doorNotes ?? [];
  if (doorNotes.length) parts.push(`How the files were typed and read: ${doorNotes.slice(0, 8).join(" ")}`);
  const withheld = review.uncertain.filter((u) => !u.saved);
  if (withheld.length) {
    parts.push(`Read but NOT saved (${withheld.length}) — each short value has its own item to accept or correct; check the rest against the documents and enter the right value: ${withheld.slice(0, 20).map((u) => `${u.field}${u.value ? ` = ${u.value}` : " (value not shown here)"} [${u.kind}${u.sheet ? `, ${u.sheet}` : ""}${u.reason ? `: ${u.reason}` : ""}]`).join("; ")}${withheld.length > 20 ? `; and ${withheld.length - 20} more` : ""}.`);
  }
  if (review.conflicts.length) parts.push(`The documents disagree on: ${review.conflicts.slice(0, 12).map((c) => c.field).join(", ")}.`);
  if (review.pagesNotRead.length) {
    const byReason = new Map<string, number[]>();
    for (const p of review.pagesNotRead) byReason.set(p.reason, [...(byReason.get(p.reason) ?? []), p.page]);
    parts.push(`Plan-set pages nobody read: ${[...byReason.entries()].slice(0, 6).map(([reason, pages]) => `${listPages(pages)} (${reason})`).join("; ")}.`);
  }
  const vision = visionReadLine(review);
  if (vision) {
    const where = review.visionPages.length ? `; page${review.visionPages.length === 1 ? "" : "s"} ${listPages(review.visionPages)}` : "";
    parts.push(`${vision} (${review.visionFields.slice(0, 30).join(", ")}${review.visionFields.length > 30 ? `, and ${review.visionFields.length - 30} more` : ""}${where}).`);
  }
  return parts.join(" ").slice(0, 3000);
}

/**
 * Raise (or refresh) the project's ONE advisory review item for an unattended parse. One item, not
 * one per field: QC keys its own items by field name (ensureReviewItem dedupes on it), so a
 * per-field row here would stand in the way of a QC blocker on the same field. Advisory: it never
 * holds a gate, and a person dismisses it once the values are checked. Returns whether one is open.
 */
export function raiseParseReviewItem(db: AppDb, projectId: string, review: ParseReviewRecord | null | undefined): boolean {
  const notes = parseReviewNotice(review);
  if (!notes) return false;
  const ts = nowIso();
  const existing = db.get<{ id: string }>("SELECT id FROM human_review_items WHERE project_id = ? AND field_name = ? LIMIT 1", [projectId, PARSE_REVIEW_FIELD]);
  if (existing) {
    db.run("UPDATE human_review_items SET status = 'pending', issue_type = ?, notes = ?, updated_at = ? WHERE id = ?", [PARSE_REVIEW_ISSUE_TYPE, notes, ts, existing.id]);
    return true;
  }
  db.run(
    `INSERT INTO human_review_items
       (id, project_id, issue_type, field_name, parser_value, llm_suggested_value, source_excerpt, status, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, '', '', '', 'pending', ?, ?, ?)`,
    [crypto.randomUUID(), projectId, PARSE_REVIEW_ISSUE_TYPE, PARSE_REVIEW_FIELD, notes, ts, ts],
  );
  return true;
}
