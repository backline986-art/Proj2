// SAFETY RULE 2 — which values on a project are secrets. A LEAF module (types and the db handle
// only): the planner (autoLearn), the evidence reader (projectEvidence) and the vision pass
// (reviewerVision) all scrub with these, and reaching them through autoLearn pulled the
// Playwright / llm / portalRecipes graph into every reader and made an import cycle (#260 review).
import type { ProjectRecord } from "../../shared/src/types";
import { redactSecretValues } from "../../shared/src/portalSafety";
import type { AppDb } from "./db";

// Which parser/field keys hold a secret. ONE predicate for the planner's key filter and for
// collecting the values to redact from free text. Who HOLDS the account (ubAccountHolder*) is
// identity the portal asks for, not a secret (see buildPortalPlanner).
const PLANNER_SECRET_KEY = /acc(oun)?t|meter|ssn|social|passw|agreement\s*num|application\s*num|agreementnumber|applicationnumber|\besi\b|esiid|service\s*agreement/i;
const PLANNER_IDENTITY_KEY = /^ubAccountHolder/i;
export function isPlannerSecretKey(k: string): boolean {
  return PLANNER_SECRET_KEY.test(k) && !PLANNER_IDENTITY_KEY.test(k);
}

/** Every known secret on the project: the canonical account/meter plus any parser-snapshot
 *  value under a secret key (the parser's own aliases: "account", "meter", "ubMeterNumber"...). */
export function projectSecretValues(project: Pick<ProjectRecord, "accountNumber" | "meterNumber" | "parserSnapshot">): string[] {
  const out = new Set<string>();
  const add = (v: unknown) => {
    const s = v == null ? "" : String(v).trim();
    if (s.length >= 4) out.add(s);
  };
  add(project.accountNumber);
  add(project.meterNumber);
  const snap = (project.parserSnapshot || {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(snap)) {
    if ((typeof v === "string" || typeof v === "number") && isPlannerSecretKey(k)) add(v);
  }
  return [...out];
}

/** The same values read straight off the project row, for a caller that holds only the id.
 *  null when the row or its parser snapshot cannot be read — the caller fails closed. */
export function projectSecretValuesById(db: AppDb, projectId: string): string[] | null {
  try {
    const row = db.get<{ account_number: string; meter_number: string; parser_json: string }>(
      "SELECT account_number, meter_number, parser_json FROM projects WHERE id = ?", [projectId]);
    if (!row) return null;
    const parserSnapshot = row.parser_json ? JSON.parse(row.parser_json) : {};
    return projectSecretValues({ accountNumber: row.account_number, meterNumber: row.meter_number, parserSnapshot });
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// WHICH KIND OF SECRET. Lived in modelPayloadScan until #622; moved here so this leaf can say which
// kinds a project HOLDS without importing the model client. modelPayloadScan re-exports them.
// ---------------------------------------------------------------------------------------------

/** The KIND of a secret — what the model door's audit row names. Never the value. */
export type SecretKind =
  | "account"
  | "meter"
  | "utility-id"
  | "ssn"
  | "portal-password"
  | "password"
  | "credential-token";

export interface KnownSecret { kind: SecretKind; value: string }

/** Which kind a parser/field key's value is (the key already passed isPlannerSecretKey). */
export function secretKindForKey(key: string): SecretKind {
  if (/ssn|social/i.test(key)) return "ssn";
  if (/passw/i.test(key)) return "portal-password";
  if (/meter/i.test(key)) return "meter";
  if (/\besi\b|esiid|service\s*agreement|agreement|application/i.test(key)) return "utility-id";
  return "account";
}

/** Every secret on a project, with its kind: the canonical account/meter plus every parser-snapshot
 *  value under a secret key (the same set projectSecretValues returns, kinds added). */
export function projectKnownSecrets(project: { accountNumber?: unknown; meterNumber?: unknown; parserSnapshot?: unknown } | null | undefined): KnownSecret[] {
  if (!project) return [];
  const out: KnownSecret[] = [];
  const add = (kind: SecretKind, v: unknown) => {
    const s = v == null ? "" : String(v).trim();
    if (s.length >= 4) out.push({ kind, value: s });
  };
  add("account", project.accountNumber);
  add("meter", project.meterNumber);
  const snap = (project.parserSnapshot || {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(snap)) {
    if ((typeof v === "string" || typeof v === "number") && isPlannerSecretKey(k)) add(secretKindForKey(k), v);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// THE REPLAY MAP AS IT MAY REACH A MODEL (#622: one filter, not one per builder). The portal
// planner (autoLearn.buildPortalPlanner) built it alone; "Suggest bindings" on a recipe save sent
// the whole map, saved account and meter included, as `current value: "..."`. Both use this now.
// ---------------------------------------------------------------------------------------------

/** (a) KEY filter — broad, not exact-name: parser-snapshot alias keys spread into the map first
 *  (resolveRecipeFieldValues), so "acctNum", "utilityAccount", "meterNo", "customerSSN",
 *  "nemAgreementNumber" etc. are all caught, not just the canonical accountNumber/meterNumber keys.
 *  (b) VALUE filter — a value that string-equals a known secret (after trim) is dropped under ANY
 *  key. Returns the kept fields and every secret value known here, for (c) the embedded scrub
 *  (redactFieldValues) once the caller has added its own fields. */
export function dropSecretFields(
  project: Pick<ProjectRecord, "accountNumber" | "meterNumber" | "parserSnapshot">,
  fieldValues: Record<string, string>,
): { fields: Record<string, string>; secrets: string[] } {
  const secretValues = new Set<string>();
  const addSecret = (v: unknown) => {
    const s = v == null ? "" : String(v).trim();
    if (s.length >= 4) secretValues.add(s);
  };
  addSecret(project.accountNumber);
  addSecret(project.meterNumber);
  for (const [k, v] of Object.entries(fieldValues)) {
    if (isPlannerSecretKey(k)) addSecret(v);
  }
  const fields: Record<string, string> = {};
  for (const [k, v] of Object.entries(fieldValues)) {
    if (isPlannerSecretKey(k)) continue;
    if (v && secretValues.has(String(v).trim())) continue;
    if (v) fields[k] = v;
  }
  return { fields, secrets: [...secretValues, ...projectSecretValues(project)] };
}

/** (c) EMBEDDED filter — a secret inside any field's text (a design digest or a description that
 *  quotes the meter) is redacted in place. Returns a new map. */
export function redactFieldValues(fields: Record<string, string>, secrets: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) out[k] = typeof v === "string" && v ? redactSecretValues(v, secrets) : v;
  return out;
}

// ---------------------------------------------------------------------------------------------
// A PRINTED ACCOUNT / METER / UTILITY ID (#622). The ONE place that answers "does this text print
// one?". The model door's no-value fallback (modelPayloadScan.SECRET_SHAPED_PATTERNS) is built from
// DOOR_PRINTED_ID_SOURCES below, unchanged; printedSecretLabelKinds widens it to decide, never to
// rewrite. Part B of #622 moves the door onto the wider shapes.
// ---------------------------------------------------------------------------------------------

/** The utility identifiers a plan set or a bill prints under a label. */
export type PrintedSecretKind = Extract<SecretKind, "account" | "meter" | "utility-id">;
const PRINTED_KINDS: ReadonlySet<SecretKind> = new Set<SecretKind>(["account", "meter", "utility-id"]);

// THE MODEL DOOR'S SHAPES (moved from modelPayloadScan, byte for byte): a label, then 5+ digits with
// single separators between them (space, dash, dot) — an identifier, not "240 V". With no value
// known, the door redacts exactly these. Meter needs a qualifier ("meter 200A" is a rating).
const DOOR_ID_VALUE = "(?<v>[0-9](?:[ .\\-\\u2010-\\u2015\\u2212]?[0-9]){4,}[A-Za-z]?)";
const DOOR_LABEL_TAIL = "\\s*(?:number|num|no\\.?|#|id|serial)?\\s*[:#.]?\\s*";
export const DOOR_PRINTED_ID_SOURCES: ReadonlyArray<{ kind: PrintedSecretKind; source: string }> = [
  { kind: "utility-id", source: `(?<p>\\b(?:esi\\s*-?\\s*id|esiid|service\\s+agreement(?:\\s+id)?|sa\\s*(?:id|#|no\\.?|number))\\s*[:#.]?\\s*)${DOOR_ID_VALUE}` },
  { kind: "account", source: `(?<p>\\b(?:account|acct)\\b${DOOR_LABEL_TAIL})${DOOR_ID_VALUE}` },
  { kind: "meter", source: `(?<p>\\bmeter\\s*(?:number|num|no\\.?|#|serial|id)\\s*[:#.]?\\s*|\\bmeter\\s*:\\s*)${DOOR_ID_VALUE}` },
];

// WIDER THAN THE DOOR, BECAUSE IT ONLY DECIDES. A text "prints" a kind when it shows:
//   1. A FIELD NAME: the kind's word with a qualifier — METER #, METER# -, METER NO., METER NUMBER,
//      MTR #, METER S/N, METER S#, METER SERIAL, METER-ID, METER/ID, METER_ID, METRE NO., ACCOUNT NO.,
//      ACCOUNT-NO, ACCT #, ACCT-#, CUSTOMER NO., ESI ID, SA #, SA ID, SERVICE AGREEMENT NO., PREMISE ID.
//      A field name says an id of that kind is printed there, whatever the id looks like: a letter
//      prefix (METER #G…), a dash after the label, the value in the next table row. One separator
//      (space, - _ / .) may stand between the word and its qualifier. A word qualifier must END there:
//      "METER NOTES" and "METER IDENTIFICATION" are not field names, and "no" counts only before ".",
//      ":", "#" or an id ("METER NO CHANGE" is a note). "SA" takes a word qualifier only after a
//      separator, so the word SAID is not "SA ID".
//   2. A WORD with an id written right after it ON THE SAME LINE (only spaces and one of : # . -
//      between): UTILITY METER 5551…, METER - 7771…, MTR: 12345, ACCT: A1234-…. The id is 5+ digits
//      (fullwidth counted) with single separators and an optional letter prefix written ON the digits,
//      never a rating (a unit right after: 240V, 200A, 7.6 kW) or a date.
//      A ":" or "#" after the word makes it a field label (METER: 12345, ACCOUNT: 123-456-7890): any
//      id-shaped number counts, whatever else it could be. With only spaces, "." or "-" it is a BARE
//      word that names a thing, not a field, so the number must look like an id and like nothing else
//      a sheet prints there (notAnIdAfterBareWord): never a zip (5 digits, or 5+4), a phone number
//      (3-3-4), a year-led record number (2026-001665), a house number followed by its street, or a
//      number the job itself states under a non-secret field (its zip, its house number, a phone on
//      it). A plan set's page text is ONE line per page (pdf.js items joined by spaces), so the shape
//      is what decides there, not the line break.
//   3. One of the door's own shapes, so this is never narrower than the door — with one exception:
//      where the door's label is a bare word (no qualifier, no ":" or "#": ACCOUNT 503-555-0142,
//      SAID 12345), the number after it passes rule 2's not-an-id test first. The door still redacts
//      such text as it always has (unchanged until #622 part B); nothing is withheld for a number that
//      is not an id.
// What it never takes on its own: a rating (METER 200A, MAIN BREAKER 200A, BUS 225A), a zip, a
// phone number, a permit or record number, an address number, a date, or a note that only names
// the meter (UTILITY METER ON SOUTH WALL).
const DIGIT = "[0-9\\uFF10-\\uFF19]";
const QUALIFIER = `(?:#|s\\s*(?:/\\s*n(?![a-z])|#)|(?:numbers?|num|id|serial)(?![a-z])|no(?=\\s*[.:#]|\\s*[a-z]{0,3}${DIGIT}))`;
/** Between a label word and its qualifier: spaces, and at most one of - _ / . (METER-ID, MTR. NO.). */
const WORD_SEP = "\\s*[\\-_/.]?\\s*";
const FIELD_NAME: ReadonlyArray<{ kind: PrintedSecretKind; re: RegExp }> = [
  { kind: "meter", re: new RegExp(`\\b(?:meter|metre|mtr)${WORD_SEP}${QUALIFIER}`, "i") },
  { kind: "account", re: new RegExp(`\\b(?:account|acct|customer)${WORD_SEP}${QUALIFIER}`, "i") },
  { kind: "utility-id", re: new RegExp(`\\b(?:esi${WORD_SEP}id(?![a-z])|esiid(?![a-z])|sa(?:\\s*#|(?:\\s+|\\s*[\\-_/.]\\s*)${QUALIFIER})|(?:service\\s+agreement|premise)${WORD_SEP}${QUALIFIER})`, "i") },
];
/** After a bare word: spaces and tabs (never a line break) and at most one of : # . - */
const BARE_PUNCT = "[^\\S\\r\\n]*[:#.\\-\\u2010-\\u2015]?[^\\S\\r\\n]*";
const BARE_WORD: ReadonlyArray<{ kind: PrintedSecretKind; re: RegExp }> = [
  { kind: "meter", re: new RegExp(`\\b(?:meter|metre|mtr)(?![a-z])${BARE_PUNCT}`, "gi") },
  { kind: "account", re: new RegExp(`\\b(?:account|acct)(?![a-z])${BARE_PUNCT}`, "gi") },
  { kind: "utility-id", re: new RegExp(`\\bservice\\s+agreement(?![a-z])${BARE_PUNCT}`, "gi") },
];
const UNIT_AFTER = "\\s*(?:v|vac|vdc|a|amps?|w|kw|kva|kwh|ph|hz|%)(?![a-z])";
const BARE_ID = new RegExp(`^[a-z]{0,3}${DIGIT}(?:[ .\\-\\u2010-\\u2015\\u2212]?${DIGIT}){4,}(?!${DIGIT}|${UNIT_AFTER})`, "i");
const DATE_SHAPED = /^(?:\d{4}[-./ ]\d{1,2}[-./ ]\d{1,2}|\d{1,2}[-./ ]\d{1,2}[-./ ]\d{2,4})$/;
// What a sheet prints after a bare METER / ACCOUNT that is not an id (a number with no letter prefix).
const ZIP_SHAPED = /^\d{5}(?:[ \-]\d{4})?$/;
const PHONE_SHAPED = /^(?:1[ .\-])?\d{3}[ .\-]\d{3}[ .\-]\d{4}$/;
const YEAR_LED_RECORD = /^(?:19|20)\d{2}[ .\-]\d{3,}$/;
/** A house number's street right after it: a street word within the next four words. */
const STREET_AFTER = /^[^\S\r\n]+(?:[A-Za-z0-9'.\-]+[^\S\r\n]+){0,3}?(?:st|street|ave|avenue|rd|road|dr|drive|ln|lane|way|blvd|boulevard|court|place|hwy|highway|pkwy|parkway|cir|circle|ter|terrace|trl|trail|loop)\b/i;

const toAsciiDigits = (s: string) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFF10 + 48));

/** True when the number written after a bare label is not an id (rule 2 above). `after` is the text
 *  right after the number; `stated` the numbers the job states under non-secret fields. */
function notAnIdAfterBareWord(id: string, after: string, stated: ReadonlySet<string>): boolean {
  const ascii = toAsciiDigits(id);
  const body = ascii.replace(/^[a-z]+/i, "");
  if (DATE_SHAPED.test(body)) return true;
  if (body !== ascii) return false; // a letter written on the digits (G6661…) is an id's shape, not a zip's or a phone's
  if (ZIP_SHAPED.test(body) || PHONE_SHAPED.test(body) || YEAR_LED_RECORD.test(body)) return true;
  if (/^\d{5,6}$/.test(body) && STREET_AFTER.test(after)) return true;
  return stated.has(body.replace(/\D/g, ""));
}

function bareIdFollows(text: string, re: RegExp, stated: ReadonlySet<string>): boolean {
  re.lastIndex = 0;
  for (const m of text.matchAll(re)) {
    const at = (m.index ?? 0) + m[0].length;
    const rest = text.slice(at, at + 128);
    const id = BARE_ID.exec(rest);
    if (!id) continue;
    // "METER:" / "ACCT #": a field label, so only a date is set aside; a bare word gets the whole test.
    const notAnId = LABEL_MARK.test(m[0])
      ? DATE_SHAPED.test(toAsciiDigits(id[0]).replace(/^[a-z]+/i, ""))
      : notAnIdAfterBareWord(id[0], rest.slice(id[0].length), stated);
    if (notAnId) continue;
    return true;
  }
  return false;
}
/** A ":" or "#" written after a label word: it labels the value that follows (METER: 12345). */
const LABEL_MARK = /[:#]/;

/** Rule 3: a door shape whose label is a field name (rule 1) or carries ":" / "#" counts as it
 *  stands; one whose label is a bare word counts only when the number after it passes the not-an-id
 *  test. */
const DOOR_PRINTED_ID_ALL: ReadonlyArray<{ kind: PrintedSecretKind; re: RegExp; field: RegExp }> =
  DOOR_PRINTED_ID_SOURCES.map(({ kind, source }) => ({ kind, re: new RegExp(source, "gi"), field: FIELD_NAME.find((f) => f.kind === kind)!.re }));
function doorIdFollows(text: string, re: RegExp, field: RegExp, stated: ReadonlySet<string>): boolean {
  re.lastIndex = 0;
  for (const m of text.matchAll(re)) {
    const label = m.groups?.p ?? "";
    if (field.test(label) || LABEL_MARK.test(label)) return true;
    const end = (m.index ?? 0) + m[0].length;
    if (!notAnIdAfterBareWord(m.groups?.v ?? "", text.slice(end, end + 128), stated)) return true;
  }
  return false;
}

/** The kinds of utility identifier `text` prints under a label (see the rules above). `stated`: the
 *  numbers the job states under non-secret fields (statedNonSecretNumbers), never read as a bare id. */
export function printedSecretLabelKinds(text: string, opts: { stated?: ReadonlySet<string> } = {}): Set<PrintedSecretKind> {
  const out = new Set<PrintedSecretKind>();
  const t = String(text ?? "");
  if (!t) return out;
  const stated = opts.stated ?? new Set<string>();
  for (const { kind, re } of FIELD_NAME) if (!out.has(kind) && re.test(t)) out.add(kind);
  for (const { kind, re } of BARE_WORD) if (!out.has(kind) && bareIdFollows(t, re, stated)) out.add(kind);
  for (const { kind, re, field } of DOOR_PRINTED_ID_ALL) if (!out.has(kind) && doorIdFollows(t, re, field, stated)) out.add(kind);
  return out;
}

// NUMBERS THE JOB STATES UNDER A NON-SECRET FIELD: its zip, its house number, a phone number on it.
// Read by shape, so a value filed under the wrong key cannot stand in for an id: a zip is 5 or 5+4
// digits, a house number 5-6 digits at the start of an address, a phone 10 digits (11 with a leading
// 1). Narratives (…Text) are never read here: they quote the sheet, meter label and all.
const STATED_ZIP_KEY = /zip|postal/i;
const STATED_PHONE_KEY = /phone|mobile|cell|fax|\btel/i;
const STATED_ADDRESS_KEY = /address|street/i;
type StatedSource = { projectAddress?: unknown; zip?: unknown; parserSnapshot?: unknown };
/** The digit strings of the numbers the job states under non-secret fields (see above). */
export function statedNonSecretNumbers(project: StatedSource | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!project) return out;
  const consider = (key: string, value: unknown) => {
    if (typeof value !== "string" && typeof value !== "number") return;
    if (isPlannerSecretKey(key) || /text$/i.test(key)) return;
    const v = String(value).normalize("NFKC").trim();
    if (STATED_ZIP_KEY.test(key)) {
      const m = /^(\d{5})(?:[ \-]?(\d{4}))?$/.exec(v);
      if (m) { out.add(m[1]); if (m[2]) out.add(m[1] + m[2]); }
    } else if (STATED_PHONE_KEY.test(key)) {
      const d = v.replace(/[\s().+\-]/g, "");
      if (/^1?\d{10}$/.test(d)) { out.add(d); out.add(d.slice(-10)); }
    } else if (STATED_ADDRESS_KEY.test(key)) {
      const m = /^(\d{5,6})(?!\d)/.exec(v);
      if (m) out.add(m[1]);
    }
  };
  consider("projectAddress", project.projectAddress);
  consider("zip", project.zip);
  const snap = (project.parserSnapshot || {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(snap)) consider(k, v);
  return out;
}

/** A value the mask and the scrub can actually find in text (redactSecretValues' own gate: 5+ digits,
 *  or 6+ characters carrying a digit). The key filter that collects secret values is broad on purpose
 *  (any key naming a meter or an account), so "meterLocation: south wall" or "meterOnPole: false" is
 *  collected too — harmless for a scrub, but such a value can paint nothing, so it holds nothing. */
function maskableValue(value: string): boolean {
  const v = value.normalize("NFKC");
  return v.replace(/\D/g, "").length >= 5 || (v.trim().length >= 6 && /\d/.test(v));
}

/** The identifier kinds the project holds a value of that the mask can paint over (projectKnownSecrets
 *  filtered to values the mask can find). This is a GATE: a kind counts as held only when it would
 *  actually be masked, so a non-id value under a meter-ish key never opens it. */
export function heldPrintedSecretKinds(project: { accountNumber?: unknown; meterNumber?: unknown; parserSnapshot?: unknown } | null | undefined): Set<PrintedSecretKind> {
  const out = new Set<PrintedSecretKind>();
  for (const s of projectKnownSecrets(project)) if (PRINTED_KINDS.has(s.kind) && maskableValue(s.value)) out.add(s.kind as PrintedSecretKind);
  return out;
}

/** The kinds `texts` print a label of that the project holds NO value of: what no value-keyed mask
 *  or scrub can find, so a door that cannot read the text it sends (a page image) must not send it.
 *  Per kind, not "the list is empty": a job with the account saved and the meter withheld holds a
 *  value, and none of it is the meter. */
export function unheldPrintedSecretKinds(
  texts: readonly unknown[],
  project: { accountNumber?: unknown; meterNumber?: unknown; parserSnapshot?: unknown; projectAddress?: unknown; zip?: unknown } | null | undefined,
): PrintedSecretKind[] {
  const held = heldPrintedSecretKinds(project);
  const stated = statedNonSecretNumbers(project);
  const printed = new Set<PrintedSecretKind>();
  for (const t of texts) {
    if (typeof t !== "string" || !t) continue;
    for (const k of printedSecretLabelKinds(t, { stated })) printed.add(k);
  }
  return (["meter", "account", "utility-id"] as PrintedSecretKind[]).filter((k) => printed.has(k) && !held.has(k));
}

/** "a meter number", "a meter number or an account number": how staff read the kinds. */
export function printedSecretKindsInWords(kinds: readonly PrintedSecretKind[]): string {
  const words: Record<PrintedSecretKind, string> = { meter: "a meter number", account: "an account number", "utility-id": "a utility id (ESI / service agreement)" };
  const list = kinds.map((k) => words[k]);
  return list.length <= 1 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} or ${list[list.length - 1]}`;
}
