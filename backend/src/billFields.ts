// THE ACCOUNT AND METER NUMBERS ARE THE UTILITY'S FIELDS — ONE ANSWER FOR QC, THE GATE AND THE
// REVIEWER (#511).
//
// The account and meter numbers are printed on the customer's utility bill (the meter number also on
// the meter). Only the interconnection (NEM) application asks for them; no agency holds a permit for
// either. QC already treated a missing one with no bill on file as a named WAIT ("the permit side
// proceeds"), and so did the submit gate, while the reviewer raised "Critical project field missing"
// as a BLOCKER on the same field. A strictness run (27 plan sets agencies approved first time) found
// the reviewer's account blocker on 27 of 27 and its meter blocker on 17 of 27 — on every one of
// those 17 the plan printed a meter number that intake read and, by rule 2, withheld.
//
// ONE PREDICATE (billFieldStanding) answers "what is the standing of this bill field?" for every
// door: present; waiting on the customer's bill (no utility bill or meter photo on file — a wait, a
// note at most, never a blocker); or missing although a bill IS on file (something read the bill and
// could not find it — the ordinary blocker, which still holds only the utility filing:
// gateScope.criticalFieldHoldScope).
//
// RULE 2 IS UNCHANGED. This module moves no value. "Read on the plan" is a yes/no from the parse
// record's own list of withheld fields (checkRecords.withheldReading, presence only); the reading
// itself is never looked at, never put in a message and never saved here.
//
// A LEAF: types, the db handle, and two small readers — so qc, repository and reviewerEngine can all
// import it.
import type { AppDb } from "./db";
import { withheldReading } from "./checkRecords";
import { fieldAliases } from "./normalize";

export type BillFieldName = "accountNumber" | "meterNumber";

/** The two fields read only from the customer's own bill / meter. */
export const BILL_FIELDS: ReadonlySet<string> = new Set<BillFieldName>(["accountNumber", "meterNumber"]);

export function isBillField(field: string): field is BillFieldName {
  return BILL_FIELDS.has(field);
}

/** The project documents that carry the account / meter number: the bill, and a meter photo. */
export const BILL_DOC_TYPES: readonly string[] = ["utility_bill", "meter_photo"];

/** A utility bill or a meter photo is on file for this project. */
export function customerBillOnFile(db: AppDb, projectId: string): boolean {
  try {
    const row = db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM project_documents WHERE project_id = ? AND doc_type IN (${BILL_DOC_TYPES.map(() => "?").join(", ")})`,
      [projectId, ...BILL_DOC_TYPES],
    );
    return Number(row?.n ?? 0) > 0;
  } catch {
    // No documents table: nothing is on file, which is the wait.
    return false;
  }
}

/**
 * The parse READ this field off the documents and withheld it (rule 2 keeps an account / meter
 * number out of the project; parseReview lists the field with saved:false and no reading). Presence
 * only — the reading is never returned. The parse lists the parser's own key ("meter", "account",
 * "ubMeterNumber"), so the canonical name and its aliases are all asked.
 */
export function billFieldReadOnPlan(snapshot: Record<string, unknown> | null | undefined, field: BillFieldName): boolean {
  const keys = [field, ...(fieldAliases[field] ?? [])];
  return keys.some((key) => withheldReading(snapshot, key) != null);
}

export type BillFieldStanding =
  /** The value is on the project. */
  | { state: "present" }
  /** Missing, and no bill / meter photo is on file: a named wait for the utility filing only. */
  | { state: "waiting_on_bill"; readOnPlan: boolean }
  /** Missing although a bill / meter photo is on file (or whether one is is unknown): a blocker,
   *  held on the utility filing only. */
  | { state: "missing"; readOnPlan: boolean };

/**
 * THE ONE PREDICATE. `billOnFile` undefined = not known to the caller: an unknown never reads as
 * reassurance, so it answers "missing" (today's blocker), never the wait.
 */
export function billFieldStanding(input: { value: unknown; billOnFile: boolean | undefined; readOnPlan?: boolean }): BillFieldStanding {
  const present = input.value != null && String(input.value).trim() !== "";
  if (present) return { state: "present" };
  const readOnPlan = input.readOnPlan === true;
  if (input.billOnFile === false) return { state: "waiting_on_bill", readOnPlan };
  return { state: "missing", readOnPlan };
}

const FIELD_WORDS: Record<BillFieldName, { name: string; source: string }> = {
  accountNumber: { name: "account number", source: "the customer's utility bill" },
  meterNumber: { name: "meter number", source: "the customer's utility bill or a meter photo" },
};

/** The wait, in words: which number, where it comes from, and that only the utility filing needs it. */
export function waitingOnBillMessage(field: BillFieldName, readOnPlan: boolean): string {
  const w = FIELD_WORDS[field];
  const lead = readOnPlan
    ? `Read on the plan, waiting on ${w.source} to confirm — a plan set's ${w.name} is not saved (plans can carry the wrong one); it is taken from ${w.source}, never typed from memory. `
    : `Waiting on the customer's utility bill — the ${w.name} is read from ${w.source}, never typed from memory. `;
  return lead + "Upload the bill (or send the customer an intake request). Only the interconnection (NEM) application needs it; the permit side proceeds meanwhile.";
}

/** The short title the reviewer's note carries. */
export function waitingOnBillTitle(field: BillFieldName, readOnPlan: boolean): string {
  const w = FIELD_WORDS[field];
  return readOnPlan ? `Utility ${w.name}: read on the plan, waiting on the bill to confirm` : `Utility ${w.name}: waiting on the customer's bill`;
}
