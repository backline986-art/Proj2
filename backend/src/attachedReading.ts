// ---------------------------------------------------------------------------
// WHAT A LATER DROP READS IS SAVED ON THE JOB IT ATTACHES TO (#483).
//
// A revised plan set for a job that already exists used to be read (the model call is how the door
// learns the address, so it was paid for), attached, split and re-judged by QC — and what it SAID
// was thrown away: every saved field kept the first set's reading, and the plan review on screen
// was the first set's. Seen on 1 of 1 backtested jobs where a second plan set arrived (2026-12-02).
//
// TWO RULES, both called from emailIntake.placeIntakeJob (email intake, the bulk drop and the
// client's portal page all run it):
//
// 1. THE SAME FILES AGAIN ARE NOT READ AGAIN (sameFilesOnJob). Before the model is called, the
//    drop's usable files are compared, byte for byte and slot for slot, with what this client's
//    recent jobs already hold. Every file already on ONE job: nothing new can come of a read, so
//    there is none, and nothing on the job changes.
//
// 2. A READ THAT ATTACHES IS SAVED (saveAttachedReading), field by field:
//      - a field the job has NO value for is filled, whatever arrived (a bill sent after the plans);
//      - when the drop brought a NEW PLAN SET, a differing reading REPLACES the automatic one;
//      - a field whose current value a NAMED PERSON wrote (fieldHistory.newestFieldWrites, #421;
//        asked across the field's aliases) is never overwritten (hard rule 3), and neither are
//        the fields that say who the job is for and where it files (owner, address, AHJ, utility,
//        account, meter): a differing reading of either is listed for a person as a conflict on
//        the parse's own record and its one advisory review item, never applied;
//      - a field the new read does not state is left as it was (an absent reading is not a blank).
//    The save is updateProject's (the Parser page's own re-save): one history row per changed
//    field, each naming the document it was read from, then QC. The job says which fields changed
//    (audit row, names only; the drop's list).
//
// "CHANGED" MEANS THE READING DIFFERS, not that a person compared the two sets. Measured offline on
// 12 jobs read twice from the same files by two code ages (815 readings, 2026-12-05): 67% the same,
// 13% long evidence texts reworded (replaced, counted as `refreshed`, never listed as changes), 6%
// short fields that differ, 14% newly filled, 2 identity readings held. So a revised set's list can
// name a few fields the designer did not touch; each row keeps the value before it.
//
// THE PLAN REVIEW FOLLOWS THE PLAN SET. Stages stay in order: the local chain re-splits, QC
// re-judges, and the review runs on the new set when the job is at the review's own stage. A job
// already past it (filed, in corrections) is reviewed here against the new set, so the newest review
// is never the old set's. Every review is recorded with the plan set it was made from
// (repository: ReviewerReport.planSet, the reviewer_report.generated row), and the earlier ones stay
// in the job's history under their own file.
// ---------------------------------------------------------------------------
import crypto from "node:crypto";
import fs from "node:fs";
import type { ParseReviewRecord, ParserExtractionResponse, ParserPayload } from "../../shared/src/types";
import { addAuditLog } from "./audit";
import type { AppDb } from "./db";
import { newestFieldWrites, stampIntakeReadDocuments } from "./fieldHistory";
import { text } from "./json";
import { logger } from "./logger";
import { CANONICAL_ALIAS_SOURCES, fieldAliases } from "./normalize";
import { PARSE_REVIEW_KEY, raiseParseReviewItem, sanitizeParseReview } from "./parseReview";
import { isPlannerSecretKey } from "./projectSecrets";
import { nowIso } from "./time";

type Row = Record<string, unknown>;

// ── 1. the same files again ────────────────────────────────────────────────────────────────────

const sha256 = (bytes: Buffer): string => crypto.createHash("sha256").update(bytes).digest("hex");

/**
 * The ONE job of this client, in this org, not archived and created since `since`, that already
 * holds every one of these files byte for byte in the same slot (size first, then a hash of the
 * stored file), or null. More than one such job is not an answer: the normal path reads and decides.
 * Rule 6: only this client's jobs in this org are ever looked at.
 */
export function sameFilesOnJob(db: AppDb, input: { orgId: string; clientId: string; since: string; files: ReadonlyArray<{ size: number; content: Buffer; docType?: string }> }): string | null {
  if (!input.files.length) return null;
  const projects = db.query<Row>(
    `SELECT id FROM projects WHERE org_id = ? AND client_id = ? AND created_at >= ? AND COALESCE(archived_at, '') = '' ORDER BY created_at DESC`,
    [input.orgId, input.clientId, input.since],
  );
  const wanted = input.files.map((f) => ({ size: f.size, slot: String(f.docType || ""), hash: "", content: f.content }));
  const hits: string[] = [];
  for (const p of projects) {
    const projectId = text(p.id);
    const docs = db.query<Row>("SELECT doc_type, size_bytes, stored_path FROM project_documents WHERE project_id = ?", [projectId]);
    const storedHash = new Map<string, string>();
    // The same bytes IN THE SAME SLOT: a file sent again in a different box is a person's (or the
    // door's) new statement about what it is, and is read.
    const holds = (file: { size: number; slot: string; hash: string; content: Buffer }): boolean => docs.some((d) => {
      if (Number(d.size_bytes) !== file.size || text(d.doc_type) !== file.slot) return false;
      const stored = text(d.stored_path);
      try {
        if (!storedHash.has(stored)) storedHash.set(stored, sha256(fs.readFileSync(stored)));
      } catch { return false; }
      if (!file.hash) file.hash = sha256(file.content);
      return storedHash.get(stored) === file.hash;
    });
    if (wanted.every(holds)) hits.push(projectId);
    if (hits.length > 1) return null;
  }
  return hits.length === 1 ? hits[0] : null;
}

// ── 2. a read that attaches is saved ────────────────────────────────────────────────────────────

/** The fields that say who the job is for and where its filings go: a later read never re-points them. */
export type IdentityPredicate = (key: string) => boolean;

/** Every key that carries the same fact as `key`: its canonical name and that name's other parser
 *  keys (normalize.fieldAliases), and a derived canonical key with its sources (CANONICAL_ALIAS_SOURCES).
 *  A person's verify is recorded under the canonical name, a drop's read under the parser key. */
export function relatedFieldKeys(key: string): string[] {
  const out = new Set<string>([key]);
  for (const [canonical, aliases] of Object.entries(fieldAliases)) {
    if (canonical === key || aliases.includes(key)) { out.add(canonical); for (const a of aliases) out.add(a); }
  }
  for (const [canonical, sources] of CANONICAL_ALIAS_SOURCES) {
    if (canonical === key || sources.includes(key)) { out.add(canonical); for (const s of sources) out.add(s); }
  }
  // The Parser page's Racking box is saved under both names (emailIntake.payloadFromExtraction).
  if (key === "racking" || key === "rackingSystem") { out.add("racking"); out.add("rackingSystem"); }
  return [...out];
}

const blank = (v: unknown): boolean => v == null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);
/** A value as compared: case, spacing and punctuation runs do not make a new reading ("8.60" is
 *  8.6; "Load-side breaker" is "load side breaker"); an object by its content, whatever its key order. */
const comparable = (v: unknown): string => {
  if (v && typeof v === "object") {
    const stable = (x: unknown): unknown => (Array.isArray(x) ? x.map(stable)
      : x && typeof x === "object" ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, val]) => [k, stable(val)]))
        : typeof x === "string" || typeof x === "number" ? comparable(x) : x);
    return JSON.stringify(stable(v));
  }
  const t = String(v ?? "").trim();
  if (/^-?\d+(?:\.\d+)?$/.test(t)) return String(Number(t));
  return t.toLowerCase().replace(/[^a-z0-9.]+/g, " ").trim();
};
const same = (a: unknown, b: unknown): boolean => comparable(a) === comparable(b);
const shown = (v: unknown): string => (typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : "");
/** A long text is the read's own prose about a sheet (site notes, calc text), reworded on every
 *  read: it is replaced with the new set's, and never listed as a field that changed. */
const NARRATIVE_CHARS = 60;
const narrative = (key: string, value: unknown): boolean => /Text$/.test(key) || (typeof value === "string" && value.length > NARRATIVE_CHARS);

export interface AttachedReading {
  /** Fields whose automatic reading the new plan set replaced (names only). */
  changed: string[];
  /** Fields the job had no value for, now filled. */
  filled: string[];
  /** How many long evidence texts were replaced with the new set's wording. */
  refreshed: number;
  /** Fields whose differing reading was NOT applied, and why. */
  kept: Array<{ field: string; why: "person" | "identity" }>;
}

/** Split a read into what may be written and what a person must see. Pure: the job's stored
 *  snapshot, who wrote each field last, the read, and whether a new plan set came with it. */
export function planAttachedReading(input: {
  snapshot: Record<string, unknown>;
  personWrote: (key: string) => boolean;
  identity: IdentityPredicate;
  payload: ParserPayload;
  newPlanSet: boolean;
}): { edit: ParserPayload; reading: AttachedReading; conflicts: ParseReviewRecord["conflicts"] } {
  const edit: ParserPayload = {};
  const reading: AttachedReading = { changed: [], filled: [], refreshed: 0, kept: [] };
  const conflicts: ParseReviewRecord["conflicts"] = [];
  for (const [key, value] of Object.entries(input.payload)) {
    if (key === PARSE_REVIEW_KEY || blank(value)) continue;
    const family = relatedFieldKeys(key);
    // The value the job holds for this fact: under this key, else under one that carries the same fact.
    const heldKey = [key, ...family].find((k) => !blank(input.snapshot[k]));
    const current = heldKey ? input.snapshot[heldKey] : undefined;
    if (blank(current)) { edit[key] = value; reading.filled.push(key); continue; }
    if (same(current, value)) continue;
    // A differing reading. Without a new plan set there is nothing newer to prefer: the job's stands.
    if (!input.newPlanSet) continue;
    const identity = family.some((k) => input.identity(k));
    const person = family.some((k) => input.personWrote(k));
    if (identity || person) {
      reading.kept.push({ field: key, why: person ? "person" : "identity" });
      // Rule 2: an account / meter reading is never copied (sanitizeParseReview blanks it again).
      const secret = family.some((k) => isPlannerSecretKey(k));
      conflicts.push({
        field: key,
        readings: [
          { value: secret ? "" : shown(value), source: "revised plan set", sheet: "" },
          { value: secret ? "" : shown(current), source: person ? "checked by a person" : "on the job", sheet: "" },
        ],
        note: person
          ? "The revised plan set reads a different value than the one a person checked. The person's value was kept: compare it with the new set."
          : "The revised plan set reads a different value. Who the job is for and where it files are never changed automatically: confirm it and edit the job if the new set is right.",
      });
      continue;
    }
    edit[key] = value;
    if (narrative(key, value)) reading.refreshed += 1;
    // The Racking box is saved under two names: one fact, listed once.
    else if (!(key === "racking" && !blank(input.payload.rackingSystem))) reading.changed.push(key);
  }
  reading.changed.sort(); reading.filled.sort();
  return { edit, reading, conflicts };
}

export const ATTACHED_READING_SAVED_ACTION = "project.reading_saved_from_attached_files";

/**
 * Save what a drop that ATTACHED read, on the job it attached to. `newPlanSetDocumentId`: the plan
 * set this drop put on the job (null when it brought none: then only blanks are filled). `save` is
 * repository.updateProject, handed in by the door (which already holds the repository). Never
 * throws: a failed save is logged and the attach stands.
 */
export function saveAttachedReading(db: AppDb, projectId: string, input: {
  payload: ParserPayload;
  parseReview: ParseReviewRecord | null;
  newPlanSetDocumentId: string | null;
  door: string;
  identity: IdentityPredicate;
  /** The document a field's reading came from (its slot's file in this drop), when the read says. */
  documentFor: (field: string) => string | undefined;
  save: (edit: ParserPayload, opts: { changeSource: string; changeDocumentFor: (field: string) => string | undefined }) => void;
}): AttachedReading {
  const nothing: AttachedReading = { changed: [], filled: [], refreshed: 0, kept: [] };
  try {
    const row = db.get<{ parser_json?: string }>("SELECT parser_json FROM projects WHERE id = ?", [projectId]);
    let snapshot: Record<string, unknown> = {};
    try { snapshot = JSON.parse(text(row?.parser_json) || "{}"); } catch { snapshot = {}; }
    const writes = newestFieldWrites(db, projectId);
    const newPlanSet = Boolean(input.newPlanSetDocumentId);
    const { edit, reading, conflicts } = planAttachedReading({
      snapshot, personWrote: (key) => writes.get(key)?.byPerson === true, identity: input.identity, payload: input.payload, newPlanSet,
    });
    // THE PARSE'S OWN RECORD FOLLOWS THE PLAN SET: a new set's read replaces the record (what the old
    // set left open is about a file no longer current), with the readings a person must compare. A
    // drop without a new plan set leaves the stored record alone: its read saw no plan page.
    let review: ParseReviewRecord | null = null;
    if (newPlanSet) {
      const base: ParseReviewRecord = input.parseReview
        ?? { door: input.door, recordedAt: nowIso(), flags: [], uncertain: [], missing: [], conflicts: [], visionPages: [], visionFields: [], pagesNotRead: [] };
      const merged = { ...base, conflicts: [...base.conflicts.filter((c) => !conflicts.some((x) => x.field === c.field)), ...conflicts] };
      review = sanitizeParseReview(merged, { ...snapshot, ...edit } as ParserPayload);
      // "" clears the stored record when the new set's read left nothing open (normalize drops an empty one).
      (edit as Record<string, unknown>)[PARSE_REVIEW_KEY] = review ?? "";
    }
    if (!Object.keys(edit).length) return reading;
    input.save(edit, { changeSource: newPlanSet ? "revised plan set" : "attached files", changeDocumentFor: input.documentFor });
    if (newPlanSet) {
      try { raiseParseReviewItem(db, projectId, review); } catch (err) { logger.warn("attached-reading", `parse review item not raised for project ${projectId}: ${err instanceof Error ? err.message : String(err)}`); }
    }
    if (reading.changed.length || reading.filled.length || reading.refreshed || reading.kept.length) {
      // Field NAMES only, and the document by id: values and file names stay out of the audit trail.
      addAuditLog(db, projectId, "system", input.door, ATTACHED_READING_SAVED_ACTION, {
        planSetDocumentId: input.newPlanSetDocumentId, changed: reading.changed, filled: reading.filled, refreshed: reading.refreshed,
        kept: reading.kept.map((k) => `${k.field} (${k.why === "person" ? "checked by a person" : "identity"})`),
      });
    }
    return reading;
  } catch (err) {
    logger.warn("attached-reading", `the attached read was not saved for project ${projectId}: ${err instanceof Error ? err.message : String(err)}`);
    return nothing;
  }
}

// ── the door's two calls ────────────────────────────────────────────────────────────────────────

/** One drop's files as the door typed them. */
export interface DropFile { name: string; size: number; content: Buffer; docType?: string }

/** What the door learned before the read: when the drop began, and the job that already holds every file. */
export interface DropRead { startedAt: string; sameJob: string | null }

/** Before the model is called: is every usable file already on one of this client's jobs? */
export function beginDropRead(db: AppDb, input: { orgId: string; clientId: string; since: string; files: readonly DropFile[] }): DropRead {
  let sameJob: string | null = null;
  try { sameJob = sameFilesOnJob(db, input); } catch (err) {
    // An unreadable stored file is not "the same": the normal path reads.
    logger.warn("attached-reading", `same-files check failed; the drop is read: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { startedAt: nowIso(), sameJob };
}

const SLOT_OF_SOURCE: Record<string, string> = { plan_set: "plan_set", utility_bill: "utility_bill", meter_photo: "meter_photo", structural_letter: "structural_letter" };

/**
 * After the drop's files are on the job: save what an ATTACHING drop read (rule 2 above), or, on a
 * new job, name the document each of intake's readings came from. Returns what changed on an attach,
 * null on a create.
 */
export function finishDropRead(db: AppDb, projectId: string, read: DropRead, input: {
  attached: boolean;
  extraction: Pick<ParserExtractionResponse, "fields"> | null;
  payload: ParserPayload;
  parseReview: ParseReviewRecord | null;
  files: readonly DropFile[];
  door: string;
  identity: IdentityPredicate;
  save: (edit: ParserPayload, opts: { changeSource: string; changeDocumentFor: (field: string) => string | undefined }) => void;
  /** Runs the plan review now (repository.getReviewerReport): only for a job already past the
   *  review's own stage, where the local chain will not run it. */
  reviewNow: () => void;
}): AttachedReading | null {
  // This drop's files as they stand on the job (the newest row of the same slot, name and size).
  const docOfSlot = new Map<string, string>();
  let newPlanSetDocumentId: string | null = null;
  for (const f of input.files) {
    const row = db.get<Row>(
      "SELECT id, uploaded_at FROM project_documents WHERE project_id = ? AND doc_type = ? AND original_filename = ? AND size_bytes = ? ORDER BY uploaded_at DESC, rowid DESC LIMIT 1",
      [projectId, String(f.docType || ""), f.name, f.size],
    );
    if (!row) continue;
    if (!docOfSlot.has(String(f.docType))) docOfSlot.set(String(f.docType), text(row.id));
    // A plan set THIS drop put on the job (saved since the drop began): the revised set.
    if (f.docType === "plan_set" && text(row.uploaded_at) >= read.startedAt) newPlanSetDocumentId = text(row.id);
  }
  // The document a field was read from: the read's own evidence names the slot (plan set, bill,
  // letter, meter photo); a field it gives no evidence for names none (an unknown is not a file).
  const documentFor = (field: string): string | undefined => {
    for (const key of [field, ...relatedFieldKeys(field)]) {
      const slot = SLOT_OF_SOURCE[String(input.extraction?.fields?.[key]?.evidence?.source ?? "")];
      const doc = slot ? docOfSlot.get(slot) : undefined;
      if (doc) return doc;
    }
    return undefined;
  };
  if (!input.attached) {
    try { stampIntakeReadDocuments(db, projectId, documentFor); } catch (err) {
      logger.warn("attached-reading", `intake's readings were not marked with their documents for project ${projectId}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return null;
  }
  const reading = saveAttachedReading(db, projectId, {
    payload: input.payload, parseReview: input.parseReview, newPlanSetDocumentId, door: input.door, identity: input.identity, documentFor, save: input.save,
  });
  // THE REVIEW FOLLOWS THE PLAN SET. A job the local chain owns is reviewed by the chain, after QC
  // (stages stay in order). One already past it gets its review against the new set here.
  if (newPlanSetDocumentId) {
    const status = text(db.get<Row>("SELECT status FROM projects WHERE id = ?", [projectId])?.status);
    if (!["parsed", "qc_failed", "qc_passed", "ready_to_stage"].includes(status)) {
      try { input.reviewNow(); } catch (err) {
        logger.warn("attached-reading", `the plan review was not re-run on the revised set for project ${projectId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  return reading;
}
