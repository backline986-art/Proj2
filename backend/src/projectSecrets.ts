// SAFETY RULE 2 — which values on a project are secrets. A LEAF module (types and the db handle
// only): the planner (autoLearn), the evidence reader (projectEvidence) and the vision pass
// (reviewerVision) all scrub with these, and reaching them through autoLearn pulled the
// Playwright / llm / portalRecipes graph into every reader and made an import cycle (#260 review).
import type { ProjectRecord } from "../../shared/src/types";
import { redactSecretValues } from "../../shared/src/portalSafety";
import type { AppDb } from "./db";
import { storedBillFieldReadingsByKind } from "./billFieldReadings";
import { llmCallStoreDb } from "./llmAccounting";

// Which parser/field keys hold a secret. ONE predicate for the planner's key filter and for
// collecting the values to redact from free text. Who HOLDS the account (ubAccountHolder*) is
// identity the portal asks for, not a secret (see buildPortalPlanner).
const PLANNER_SECRET_KEY = /acc(oun)?t|meter|ssn|social|passw|agreement\s*num|application\s*num|agreementnumber|applicationnumber|\besi\b|esiid|service\s*agreement/i;
const PLANNER_IDENTITY_KEY = /^ubAccountHolder/i;
export function isPlannerSecretKey(k: string): boolean {
  return PLANNER_SECRET_KEY.test(k) && !PLANNER_IDENTITY_KEY.test(k);
}

/** What the secret list is read from: the saved account/meter, the parser snapshot (its secret keys'
 *  values, and its texts, which may print an id), and the address and zip (numbers the job states,
 *  never read as a printed id). */
export type SecretSource = { id?: unknown; accountNumber?: unknown; meterNumber?: unknown; parserSnapshot?: unknown; projectAddress?: unknown; zip?: unknown };

/** Every known secret on the project, as the values to scrub: projectKnownSecrets without the kinds. */
export function projectSecretValues(project: SecretSource | null | undefined, opts: KnownSecretOpts = {}): string[] {
  return [...new Set(projectKnownSecrets(project, opts).map((s) => s.value))];
}

/** The same values read straight off the project row and the project's own stored text (its
 *  documents' text, its corrections and the portal records they were read from) and every account /
 *  meter reading the documents disagreed on (billFieldReadings, #423), for a caller that holds only
 *  the id. null when any of it cannot be read — the caller fails closed. */
export function projectSecretValuesById(db: AppDb, projectId: string): string[] | null {
  const known = projectKnownSecretsById(db, projectId);
  return known === null ? null : [...new Set(known.map((s) => s.value))];
}

/** projectKnownSecrets for a project id (see projectSecretValuesById); null when it cannot be read. */
export function projectKnownSecretsById(db: AppDb, projectId: string): KnownSecret[] | null {
  try {
    const row = db.get<{ account_number: string; meter_number: string; parser_json: string; project_address: string; zip: string }>(
      "SELECT account_number, meter_number, parser_json, project_address, zip FROM projects WHERE id = ?", [projectId]);
    if (!row) return null;
    const parserSnapshot = row.parser_json ? JSON.parse(row.parser_json) : {};
    return projectKnownSecrets(
      { id: projectId, accountNumber: row.account_number, meterNumber: row.meter_number, parserSnapshot, projectAddress: row.project_address, zip: row.zip },
      { texts: projectStoredTexts(db, projectId), stored: false, db, strict: true },
    );
  } catch {
    return null;
  }
}

/** THE PROJECT'S OWN STORED TEXT beyond its row: every document's extracted text (the plan set, the
 *  bill, the letters — the overlay getProjectDetail adds as planSetExtractedText is one of them), each
 *  correction's text and the portal record page it was read from. Plain reads: nothing is started or
 *  written (planSetTextForProject would start a missing extraction). Throws when a table cannot be
 *  read, so the caller fails closed. */
export function projectStoredTexts(db: AppDb, projectId: string): string[] {
  const out: string[] = [];
  for (const r of db.query<{ extracted_text: string }>(
    "SELECT extracted_text FROM project_documents WHERE project_id = ? AND extracted_text != '' AND extracted_text != '[no text layer]'", [projectId])) {
    out.push(String(r.extracted_text ?? ""));
  }
  for (const r of db.query<{ correction_text: string; source_text: string }>(
    "SELECT correction_text, source_text FROM corrections WHERE project_id = ?", [projectId])) {
    if (r.correction_text) out.push(String(r.correction_text));
    if (r.source_text) out.push(String(r.source_text));
  }
  return out;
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

/** The secrets the project HAS SAVED, with their kinds: the canonical account/meter plus every
 *  parser-snapshot value under a secret key. */
export function savedKnownSecrets(project: SecretSource | null | undefined): KnownSecret[] {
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

/** EVERY secret on a project, with its kind: the saved ones (savedKnownSecrets) AND every id the
 *  project's own text prints under a label (printedSecretValues, #622) — the parser snapshot's texts
 *  (the narratives intake wrote, the plan-set text when the caller's project carries that overlay) and
 *  any `texts` the caller read for it (projectStoredTexts). Computed on read, never stored: a job
 *  whose meter was withheld or never read, or saved as another number than the plan prints, still
 *  holds the printed one here, so every door keyed on these values (the image mask, the planner's
 *  filter, the digest, the emails, the model door's context) finds it. */
/** `texts`: more texts the caller read for the project. `stored: false`: the caller already passed the
 *  project's stored texts (projectKnownSecretsById, the model door) — do not read them again. */
/** `db`: the database the record's stored texts and readings are read from (default the process's own,
 *  llmCallStoreDb). `strict`: a failed read of the readings throws instead of adding none, for a caller
 *  that fails closed on a throw (projectKnownSecretsById). Never at the model door's context read
 *  (modelPayloadScan.contextKnownSecrets): its catch keeps what it holds, so a throw there would drop
 *  the project's other values too (#641 re-review). */
export type KnownSecretOpts = { texts?: readonly unknown[]; stored?: boolean; db?: AppDb | null; strict?: boolean };

/** THE ACCOUNT / METER READINGS THE DOCUMENTS DISAGREED ON (billFieldReadings, #423), as known values
 *  with their kinds. The parse saved neither reading, so nothing on the row or in the snapshot names
 *  them; they live in their own table, keyed by the project id, and join the ONE known-values list
 *  here so every value-keyed door (the image mask, the planner's filter, the digest, the emails, a
 *  shared rule row, the model door's context) knows both. Read even when `stored: false` (that flag
 *  is about the stored texts only). A record with no id or no db has none. */
function storedReadingsFor(project: SecretSource, opts: KnownSecretOpts): KnownSecret[] {
  const id = typeof project.id === "string" ? project.id : "";
  const db = id ? (opts.db ?? llmCallStoreDb()) : null;
  if (!db) return [];
  try {
    return storedBillFieldReadingsByKind(db, id);
  } catch (err) {
    if (opts.strict) throw err;
    console.warn(`[project-secrets] bill-field readings unreadable for project ${id} (rule 2): ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

/** THE PROJECT'S STORED TEXTS, read through the process's own database (#622). A builder that holds only
 *  the project RECORD (the reviewer evidence, the emails, the approval sheet, a spread copy of the
 *  record) still learns an id that is labelled only in a correction, a portal record or a document and
 *  quoted bare in a narrative. Keyed by the record's id, so a copy keeps it; a record with no id or no
 *  row (a preview never saved) has none. A read that fails adds nothing (the record's own values and
 *  the model door's context read still apply) and says so in the log. */
function storedTextsFor(project: SecretSource, opts: KnownSecretOpts = {}): string[] {
  const id = typeof project.id === "string" ? project.id : "";
  const db = id ? (opts.db ?? llmCallStoreDb()) : null;
  if (!db) return [];
  try {
    return projectStoredTexts(db, id);
  } catch (err) {
    console.warn(`[project-secrets] stored texts unreadable for project ${id} (rule 2): ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

export function projectKnownSecrets(project: SecretSource | null | undefined, opts: KnownSecretOpts = {}): KnownSecret[] {
  if (!project) return [];
  const out = savedKnownSecrets(project);
  const seen = new Set(out.map((s) => `${s.kind}|${s.value}`));
  const snap = (project.parserSnapshot || {}) as Record<string, unknown>;
  const texts = [...Object.values(snap).filter((v) => typeof v === "string" && v.length >= 8), ...(opts.texts ?? []), ...(opts.stored === false ? [] : storedTextsFor(project, opts))];
  for (const s of [...printedSecretValues(texts, statedNonSecretNumbers(project)), ...storedReadingsFor(project, opts)]) {
    const key = `${s.kind}|${s.value}`;
    if (!seen.has(key)) { seen.add(key); out.push(s); }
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
 *  (b) VALUE filter — a value that string-equals a SAVED secret (after trim) is dropped under ANY
 *  key. Returns the kept fields and every secret value known here (the printed ids too), for (c) the
 *  embedded scrub (redactFieldValues) once the caller has added its own fields. */
export function dropSecretFields(
  project: SecretSource,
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
  // The map's own texts (a narrative under 400 characters rides in it) may print an id too.
  return { fields, secrets: [...secretValues, ...projectSecretValues(project, { texts: Object.values(fieldValues) })] };
}

/** (c) EMBEDDED filter — a secret inside any field's text (a design digest or a description that
 *  quotes the meter) is redacted in place, and so is any id a field's text prints under a label (the
 *  shared predicate). Returns a new map. */
export function redactFieldValues(fields: Record<string, string>, secrets: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) out[k] = typeof v === "string" && v ? redactPrintedSecretIds(redactSecretValues(v, secrets)) : v;
  return out;
}

// ---------------------------------------------------------------------------------------------
// A PRINTED ACCOUNT / METER / UTILITY ID (#622). THE ONE PLACE that answers "does this text print
// one, and which characters are it?" — findPrintedSecrets. Every door asks it, never its own regex:
//   - printedSecretLabelKinds: the kinds a text prints a label of (the vision doors' refusal);
//   - redactPrintedSecretIds: each id replaced in place, its label kept — the model door's fallback
//     (modelPayloadScan.scanText), the reviewer-evidence excerpt (projectEvidence.cleanExcerpt, the
//     WHOLE id), the design digest BEFORE it is split (autoLearn.digestLines), the correction
//     agent's carriers, the vision cache, the intake answer sample's label half;
//   - printedSecretValues: the ids that become the project's KNOWN VALUES (projectKnownSecrets),
//     computed on read and never stored, so every value-keyed door (the image mask, the planner's
//     filter, the emails, the door's context) works for a job whose meter is blank, withheld, or
//     saved as a different number than the plan prints;
//   - looksLikeBillOrMeterPage (scannedPlanSet) and formFillVision: the label half of their
//     page-level withholds.
// ---------------------------------------------------------------------------------------------

/** The utility identifiers a plan set or a bill prints under a label. */
export type PrintedSecretKind = Extract<SecretKind, "account" | "meter" | "utility-id">;
const PRINTED_KINDS: ReadonlySet<SecretKind> = new Set<SecretKind>(["account", "meter", "utility-id"]);

// THE MODEL DOOR'S OLD SHAPES (moved from modelPayloadScan by part A, byte for byte): a label, then 5+
// digits with single separators between them. Part B moved the door onto findPrintedSecrets; these
// stay as one of its three label sources, so it is never narrower than the old door (rule 3 below).
const DOOR_ID_VALUE = "(?<v>[0-9](?:[ .\\-\\u2010-\\u2015\\u2212]?[0-9]){4,}[A-Za-z]?)";
const DOOR_LABEL_TAIL = "\\s*(?:number|num|no\\.?|#|id|serial)?\\s*[:#.]?\\s*";
export const DOOR_PRINTED_ID_SOURCES: ReadonlyArray<{ kind: PrintedSecretKind; source: string }> = [
  { kind: "utility-id", source: `(?<p>\\b(?:esi\\s*-?\\s*id|esiid|service\\s+agreement(?:\\s+id)?|sa\\s*(?:id|#|no\\.?|number))\\s*[:#.]?\\s*)${DOOR_ID_VALUE}` },
  { kind: "account", source: `(?<p>\\b(?:account|acct)\\b${DOOR_LABEL_TAIL})${DOOR_ID_VALUE}` },
  { kind: "meter", source: `(?<p>\\bmeter\\s*(?:number|num|no\\.?|#|serial|id)\\s*[:#.]?\\s*|\\bmeter\\s*:\\s*)${DOOR_ID_VALUE}` },
];

// A LABEL. A text "prints" a kind when it shows:
//   1. A FIELD NAME: the kind's word with a qualifier — METER #, METER# -, METER NO., METER NUMBER,
//      MTR #, METER S/N, METER S#, METER SERIAL, METER-ID, METER/ID, METER_ID, METRE NO., ACCOUNT NO.,
//      ACCOUNT-NO, ACCT #, ACCT-#, CUSTOMER NO., ESI ID, ESI #, ESI NO., ESI NUMBER, SA #, SA ID, SERVICE AGREEMENT NO., PREMISE ID,
//      SERVICE POINT ID, SPID, POD ID, POD #, POINT OF DELIVERY NO., SITE ID (utility id labels).
//      A field name says an id of that kind is printed there, whatever the id looks like: a letter
//      prefix (METER #G…), a dash after the label, the value in the next table row. One separator
//      (space, - _ / .) may stand between the word and its qualifier. A word qualifier must END there:
//      "METER NOTES" and "METER IDENTIFICATION" are not field names, and "no" counts only before ".",
//      ":", "#" or an id ("METER NO CHANGE" is a note). "SA" takes a word qualifier only after a
//      separator, so the word SAID is not "SA ID".
//   2. A WORD with an id written right after it ON THE SAME LINE (only spaces and one of : # . -
//      between, and an opening bracket before them: METER (#7766…)): UTILITY METER 5551…, METER - 7771…,
//      MTR: 12345, ACCT: A1234-…, SERVICE POINT 6677…, POINT OF DELIVERY: 1100…. The id is 5+ digits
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
//   3. One of the old door's shapes (DOOR_PRINTED_ID_SOURCES) — with one exception: where its label is
//      a bare word (no qualifier, no ":" or "#": ACCOUNT 503-555-0142, SAID 12345), the number after
//      it passes the not-an-id test first. Those two, and a zip-shaped number after a bare ACCOUNT,
//      are the only strings the old door redacted that the door no longer does (pinned).
// What it never takes on its own: a rating (METER 200A, MAIN BREAKER 200A, BUS 225A), a zip, a
// phone number, a permit or record number, an address number, a date, or a note that only names
// the meter (UTILITY METER ON SOUTH WALL).
//
// THE ID after a label (readIdAt): after a field name, any run of spaces (one line break at most) and
// : # . = - is skipped first (METER# - 777…, METER NO.⏎5551…), with up to two more qualifier or
// linking words in it (METER SERIAL NUMBER: …, METER NUMBER IS …). Then an optional letter prefix
// written on the digits (G6661…, A1234-…), two or three letters joined to them by a dash (AB-1234…),
// or one letter and one separator (G 666 123 40), then groups that
// each start with a digit (letters may follow inside a group: 88812XA340), joined by ONE space, dash
// or dot. It ends at anything else — a comma, a word, a line break — and BEFORE a group that is a
// rating (200A) or that a unit follows (240 V): so "METER # 5551…0099 200A MAIN" is the id and not the
// breaker. A label followed by a value already masked ("[redacted]", "[number withheld]") is a hit
// with no id: what intake or an earlier pass scrubbed is handled, never re-read as unknown.
const DIGIT = "[0-9\\uFF10-\\uFF19]";
const QUALIFIER = `(?:#|s\\s*(?:/\\s*n(?![a-z])|#)|(?:numbers?|num|id|serial)(?![a-z])|no(?=\\s*[.:#]|\\s*[a-z]{0,3}${DIGIT}))`;
/** Between a label word and its qualifier: spaces, and at most one of - _ / . (METER-ID, MTR. NO.). */
const WORD_SEP = "\\s*[\\-_/.]?\\s*";
const FIELD_NAME: ReadonlyArray<{ kind: PrintedSecretKind; re: RegExp }> = [
  { kind: "meter", re: new RegExp(`\\b(?:meter|metre|mtr)${WORD_SEP}${QUALIFIER}`, "gi") },
  { kind: "account", re: new RegExp(`\\b(?:account|acct|customer)${WORD_SEP}${QUALIFIER}`, "gi") },
  { kind: "utility-id", re: new RegExp(`\\b(?:esi${WORD_SEP}${QUALIFIER}|(?:esiid|spid)(?![a-z])|sa(?:\\s*#|(?:\\s+|\\s*[\\-_/.]\\s*)${QUALIFIER})|(?:service\\s+agreement|premise|service\\s+point|point\\s+of\\s+delivery|pod)${WORD_SEP}${QUALIFIER}|site${WORD_SEP}id(?![a-z]))`, "gi") },
];
const FIELD_NAME_ONE: ReadonlyMap<PrintedSecretKind, RegExp> = new Map(FIELD_NAME.map(({ kind, re }) => [kind, new RegExp(re.source, "i")]));
/** True when a FIELD LABEL (a portal review-screen label, a form caption) names an account, meter or
 *  utility id by the shared predicate's field names (Meter #, ESI ID, SA ID, Service agreement no.,
 *  Premise ID, Customer no.…). Read as a label: its value follows it. */
export function isSecretFieldLabel(label: unknown): boolean {
  const l = `${String(label ?? "").trim()}:`;
  return [...FIELD_NAME_ONE.values()].some((re) => re.test(l));
}
/** After a bare word: spaces and tabs (never a line break) and at most one of : # . - */
const BARE_PUNCT = "[^\\S\\r\\n]*[(\\[]?[^\\S\\r\\n]*[:#.\\-\\u2010-\\u2015]?[^\\S\\r\\n]*";
const BARE_WORD: ReadonlyArray<{ kind: PrintedSecretKind; re: RegExp }> = [
  { kind: "meter", re: new RegExp(`\\b(?:meter|metre|mtr)(?![a-z])${BARE_PUNCT}`, "gi") },
  { kind: "account", re: new RegExp(`\\b(?:account|acct)(?![a-z])${BARE_PUNCT}`, "gi") },
  { kind: "utility-id", re: new RegExp(`\\b(?:service\\s+agreement|service\\s+point|point\\s+of\\s+delivery)(?![a-z])${BARE_PUNCT}`, "gi") },
];
const UNIT_AFTER = "\\s*(?:v|vac|vdc|a|amps?|w|kw|kva|kwh|ph|hz|%)(?![a-z])";
const UNIT_AFTER_RE = new RegExp(`^${UNIT_AFTER}`, "i");
const BARE_ID = new RegExp(`^[a-z]{0,3}${DIGIT}(?:[ .\\-\\u2010-\\u2015\\u2212]?${DIGIT}){4,}(?!${DIGIT}|${UNIT_AFTER})`, "i");
const DATE_SHAPED = /^(?:\d{4}[-./ ]\d{1,2}[-./ ]\d{1,2}|\d{1,2}[-./ ]\d{1,2}[-./ ]\d{2,4})$/;
// What a sheet prints after a bare METER / ACCOUNT that is not an id (a number with no letter prefix).
const ZIP_SHAPED = /^\d{5}(?:[ \-]\d{4})?$/;
const PHONE_SHAPED = /^(?:1[ .\-])?\d{3}[ .\-]\d{3}[ .\-]\d{4}$/;
const YEAR_LED_RECORD = /^(?:19|20)\d{2}[ .\-]\d{3,}$/;
/** A house number's street right after it: a street word within the next four words. */
const STREET_AFTER = /^[^\S\r\n]+(?:[A-Za-z0-9'.\-]+[^\S\r\n]+){0,3}?(?:st|street|ave|avenue|rd|road|dr|drive|ln|lane|way|blvd|boulevard|court|place|hwy|highway|pkwy|parkway|cir|circle|ter|terrace|trl|trail|loop)\b/i;
/** A ":" or "#" written after a label word: it labels the value that follows (METER: 12345). */
const LABEL_MARK = /[:#]/;

// The id grammar (see above).
const ID_SEP = "[ .\\-\\u2010-\\u2015\\u2212]";
const ID_GROUP = `${DIGIT}[0-9A-Za-z\\uFF10-\\uFF19]*`;
const ID_PREFIX = `(?:[A-Za-z]{1,3}(?=${DIGIT})|[A-Za-z]{2,3}[\\-\\u2010-\\u2015](?=${DIGIT})|[A-Za-z]${ID_SEP}(?=${DIGIT}))`;
const ID_AT = new RegExp(`^${ID_PREFIX}?${ID_GROUP}(?:${ID_SEP}${ID_GROUP})*`);
const ID_PREFIX_AT = new RegExp(`^${ID_PREFIX}?`);
const ID_SEP_SPLIT = new RegExp(`(${ID_SEP})`);
/** A group that is a rating, not part of an id: 200A, 240V, 7600W, 60HZ. */
const RATING_GROUP = /^\d{1,4}(?:a|v|w|kw|kva|kwh|vac|vdc|amps?|ph|hz)$/i;
/** After a field name, before its id: spaces (one line break at most) and : # . = - */
const FIELD_GAP = /^[\s:#.=\-‐-―−]{0,12}(?:(?:numbers?|num|no|id|is|was|reads?)(?![a-z])[\s:#.=\-‐-―−]{0,12}){0,2}/i;
/** A value an earlier pass already masked. A value scrub masks the id's DIGITS (redactSecretValues), so
 *  a letter-prefixed id scrubbed at intake reads "G[redacted]": the prefix left in front of the mask is
 *  still a masked value, never an id of its own that nobody can read (which would refuse the project). */
const MASKED_VALUE = /^(?:[A-Za-z]{1,3}[ .\-]?)?\[(?:redacted|number withheld|withheld)\]/i;

const toAsciiDigits = (s: string) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFF10 + 48));
const asciiOf = (s: string) => toAsciiDigits(s).normalize("NFKC");
const digitCount = (s: string) => asciiOf(s).replace(/\D/g, "").length;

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

interface ReadId { id: string; end: number; prefixes: string[] }

/** The id printed at `at` (the id grammar above), with each shorter run of its groups that holds 5+
 *  digits (a reader may print the groups apart elsewhere), or null. */
function readIdAt(text: string, at: number): ReadId | null {
  const slice = text.slice(at, at + 96);
  const m = ID_AT.exec(slice);
  if (!m) return null;
  const pre = ID_PREFIX_AT.exec(m[0])?.[0] ?? "";
  const parts = m[0].slice(pre.length).split(ID_SEP_SPLIT);
  let offset = pre.length;
  let end = -1;
  const prefixes: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const group = parts[i];
    const start = offset + (i > 0 ? parts[i - 1].length : 0);
    const groupEnd = start + group.length;
    const ascii = asciiOf(group);
    const unitAfter = UNIT_AFTER_RE.test(slice.slice(groupEnd));
    // A rating ends the id before it. The first group is a rating only when it is short: a 6+ digit
    // id followed by the word "A" is still an id.
    if (RATING_GROUP.test(ascii) || (unitAfter && (i > 0 || ascii.replace(/\D/g, "").length <= 5))) break;
    end = groupEnd;
    offset = groupEnd;
    if (digitCount(slice.slice(0, end)) >= 5) prefixes.push(slice.slice(0, end));
  }
  if (end < 0) return null;
  const id = slice.slice(0, end);
  if (digitCount(id) < 5) return null;
  if (DATE_SHAPED.test(asciiOf(id).replace(/^[a-z]+/i, ""))) return null;
  return { id, end: at + end, prefixes };
}

/** One label a text prints, and the id after it when one could be read. */
export interface PrintedSecretHit {
  kind: PrintedSecretKind;
  /** Where the label begins. */
  at: number;
  /** The id as printed (null: a field name with nothing id-shaped after it — METER # TBD, a label row
   *  over its value row — or a value already masked). */
  id: string | null;
  /** The id's place in the text (both -1 when there is none). */
  idStart: number;
  idEnd: number;
  /** The id, and each shorter run of its groups with 5+ digits. */
  idForms: string[];
  /** The value after the label was already masked ("[redacted]", "[number withheld]"). */
  masked: boolean;
}

function hitAt(text: string, kind: PrintedSecretKind, at: number, idAt: number, fallback: string | null = null): PrintedSecretHit {
  if (MASKED_VALUE.test(text.slice(idAt, idAt + 20))) return { kind, at, id: null, idStart: -1, idEnd: -1, idForms: [], masked: true };
  const read = readIdAt(text, idAt);
  if (read) return { kind, at, id: read.id, idStart: idAt, idEnd: read.end, idForms: read.prefixes, masked: false };
  // A bare-word / door id the grammar would not take (it ends at a rating): keep the rule's own read.
  if (fallback && digitCount(fallback) >= 5) return { kind, at, id: fallback, idStart: idAt, idEnd: idAt + fallback.length, idForms: [fallback], masked: false };
  return { kind, at, id: null, idStart: -1, idEnd: -1, idForms: [], masked: false };
}

const DOOR_PRINTED_ID_ALL: ReadonlyArray<{ kind: PrintedSecretKind; re: RegExp; field: RegExp }> =
  DOOR_PRINTED_ID_SOURCES.map(({ kind, source }) => ({ kind, re: new RegExp(source, "gi"), field: FIELD_NAME_ONE.get(kind)! }));

function computePrintedSecrets(t: string, stated: ReadonlySet<string>): PrintedSecretHit[] {
  const hits: PrintedSecretHit[] = [];
  // 1. Field names: every one is a hit, id or not.
  for (const { kind, re } of FIELD_NAME) {
    re.lastIndex = 0;
    for (const m of t.matchAll(re)) {
      const end = (m.index ?? 0) + m[0].length;
      const gap = FIELD_GAP.exec(t.slice(end, end + 40))?.[0] ?? "";
      const crossesTwoLines = (gap.match(/\n/g) ?? []).length > 1;
      hits.push(crossesTwoLines ? { kind, at: m.index ?? 0, id: null, idStart: -1, idEnd: -1, idForms: [], masked: false } : hitAt(t, kind, m.index ?? 0, end + gap.length));
    }
  }
  // 2. A bare word with an id right after it on its line.
  for (const { kind, re } of BARE_WORD) {
    re.lastIndex = 0;
    for (const m of t.matchAll(re)) {
      const at = (m.index ?? 0) + m[0].length;
      const rest = t.slice(at, at + 128);
      const id = BARE_ID.exec(rest);
      if (!id) continue;
      // "METER:" / "ACCT #": a field label, so only a date is set aside; a bare word gets the whole test.
      const notAnId = LABEL_MARK.test(m[0])
        ? DATE_SHAPED.test(toAsciiDigits(id[0]).replace(/^[a-z]+/i, ""))
        : notAnIdAfterBareWord(id[0], rest.slice(id[0].length), stated);
      if (!notAnId) hits.push(hitAt(t, kind, m.index ?? 0, at, id[0]));
    }
  }
  // 3. The old door's shapes.
  for (const { kind, re, field } of DOOR_PRINTED_ID_ALL) {
    re.lastIndex = 0;
    for (const m of t.matchAll(re)) {
      const label = m.groups?.p ?? "";
      const v = m.groups?.v ?? "";
      const vAt = (m.index ?? 0) + label.length;
      const end = (m.index ?? 0) + m[0].length;
      if (field.test(label) || LABEL_MARK.test(label) || !notAnIdAfterBareWord(v, t.slice(end, end + 128), stated)) hits.push(hitAt(t, kind, m.index ?? 0, vAt, v));
    }
  }
  return hits;
}

// The same texts are asked about many times (every model call reads the project's stored text; one
// gate read asks the evidence sources dozens of times): the hits of a long text are kept in process,
// keyed by the text itself and the stated numbers, never written anywhere.
const HITS_MEMO = new Map<string, { stated: string; hits: PrintedSecretHit[] }>();
const HITS_MEMO_MAX = 48;
const HITS_MEMO_MIN_CHARS = 256;

/** Every label `text` prints of an account / meter / utility id, with the id after each one when it
 *  could be read (the rules above). `stated`: the numbers the job states under non-secret fields
 *  (statedNonSecretNumbers), never read as a bare id. The returned list is shared: do not change it. */
export function findPrintedSecrets(text: unknown, opts: { stated?: ReadonlySet<string> } = {}): readonly PrintedSecretHit[] {
  const t = typeof text === "string" ? text : "";
  if (!t) return [];
  const stated = opts.stated ?? new Set<string>();
  const statedKey = stated.size ? [...stated].sort().join(",") : "";
  if (t.length >= HITS_MEMO_MIN_CHARS) {
    const hit = HITS_MEMO.get(t);
    if (hit && hit.stated === statedKey) {
      HITS_MEMO.delete(t); HITS_MEMO.set(t, hit);
      return hit.hits;
    }
  }
  const hits = computePrintedSecrets(t, stated);
  if (t.length >= HITS_MEMO_MIN_CHARS) {
    HITS_MEMO.delete(t);
    HITS_MEMO.set(t, { stated: statedKey, hits });
    while (HITS_MEMO.size > HITS_MEMO_MAX) HITS_MEMO.delete(HITS_MEMO.keys().next().value as string);
  }
  return hits;
}

/** The kinds of utility identifier `text` prints under a label (see the rules above). */
export function printedSecretLabelKinds(text: string, opts: { stated?: ReadonlySet<string> } = {}): Set<PrintedSecretKind> {
  return new Set(findPrintedSecrets(text, opts).map((h) => h.kind));
}

/** Each printed id in `text` replaced in place (its label kept): what the model door, the evidence
 *  excerpt, the digest and the correction agent's carriers write. `exempt` kinds are left as printed
 *  (the intake read); `onHit` is told the kind of each id replaced. */
export function redactPrintedSecretIds(
  text: string,
  opts: { stated?: ReadonlySet<string>; exempt?: ReadonlySet<SecretKind>; replace?: (id: string, kind: PrintedSecretKind) => string; onHit?: (kind: PrintedSecretKind) => void } = {},
): string {
  if (!text) return text;
  const spans = findPrintedSecrets(text, opts)
    .filter((h) => h.id !== null && !opts.exempt?.has(h.kind))
    .map((h) => ({ start: h.idStart, end: h.idEnd, kind: h.kind }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  // Merge overlapping spans (a field name and the old door's shape read the same id).
  const merged: Array<{ start: number; end: number; kind: PrintedSecretKind }> = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s.start < last.end) last.end = Math.max(last.end, s.end);
    else merged.push({ ...s });
  }
  let out = text;
  for (let i = merged.length - 1; i >= 0; i--) {
    const s = merged[i];
    const id = out.slice(s.start, s.end);
    opts.onHit?.(s.kind);
    out = out.slice(0, s.start) + (opts.replace ? opts.replace(id, s.kind) : "[redacted]") + out.slice(s.end);
  }
  return out;
}

/** A PAGE THAT MAY PRINT A LABEL, for a door that withholds a whole page before it is rendered (the
 *  spec-page index, scannedPlanSet.looksLikeBillOrMeterPage). The shared predicate, plus the bare
 *  label forms the page rule took before #622 and keeps: a qualifier with nothing after it (METER NO,
 *  ACCOUNT NO SEE BILL), and the run-together SA / ESI forms (SANO, ESINUMBER). Broader than
 *  findPrintedSecrets on purpose and only here: a page withheld by mistake stays undecided for a
 *  person, so this never narrows; it never rewrites text and never refuses a whole project. */
const PAGE_LABEL_BROAD = /\b(?:ACCOUNT|ACCT|METER|SERVICE\s+AGREEMENT|SA|ESI)\s*(?:NUMBER|NO\b|NO\.|#|ID\b)|\bESI\s*-?\s*ID\b/i;
export function pagePrintsSecretLabel(text: unknown): boolean {
  const t = typeof text === "string" ? text : "";
  return Boolean(t) && (printedSecretLabelKinds(t).size > 0 || PAGE_LABEL_BROAD.test(t));
}

/** The forms of a hit's id that may become a KNOWN VALUE of the project: 5+ digits, and never a
 *  number the job states under a non-secret field (`stated`, read by shape — so a zip printed after
 *  "METER #" is still withheld as a label, but the zip is never painted out of the address). */
function adoptableForms(hit: PrintedSecretHit, stated: ReadonlySet<string>): string[] {
  if (!hit.id) return [];
  const digitsOfForm = (f: string) => asciiOf(f).replace(/\D/g, "");
  if (stated.has(digitsOfForm(hit.id))) return [];
  // A SHORTER run of the id's groups (a reader that took a trailing group too: "55512340099 4") is a
  // known value only with MIN_PREFIX_FORM_DIGITS or more: a 5-6 digit lead ("44 512" of "44 512 340")
  // is a valuation, a permit, a parcel or a zip as often as it is an id, and as a value it is painted
  // wherever those digits run. The whole id is adopted at 5+ as before (it IS what the label prints).
  return [...new Set([hit.id, ...hit.idForms])].filter((f) => {
    const d = digitsOfForm(f);
    return d.length >= (f === hit.id ? 5 : MIN_PREFIX_FORM_DIGITS) && !stated.has(d);
  });
}
const MIN_PREFIX_FORM_DIGITS = 7;

/** Every id `texts` print under a label that may stand as one of the project's KNOWN VALUES (with its
 *  kind): the shared predicate's ids, guarded by `stated`. Computed when asked; never stored. */
export function printedSecretValues(texts: readonly unknown[], stated: ReadonlySet<string> = new Set()): KnownSecret[] {
  const out: KnownSecret[] = [];
  const seen = new Set<string>();
  for (const t of texts) {
    for (const hit of findPrintedSecrets(t, { stated })) {
      for (const value of adoptableForms(hit, stated)) {
        const key = `${hit.kind}|${value}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ kind: hit.kind, value });
      }
    }
  }
  return out;
}

// NUMBERS THE JOB STATES UNDER A NON-SECRET FIELD: its zip, its house number, a phone number on it.
// Read by shape, so a value filed under the wrong key cannot stand in for an id: a zip is 5 or 5+4
// digits, a house number 5-6 digits at the start of an address, a phone 10 digits (11 with a leading
// 1). Narratives (…Text) are never read here: they quote the sheet, meter label and all. THE ONE
// answer to "which numbers does this job state?" for the printed-id rules — both the bare-word test
// and the guard on what becomes a known value. (parseReview.knownNumbers is a different question:
// which numbers intake's prose may KEEP when every other 5+ digit run is withheld.)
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

/** The identifier kinds the project has SAVED a value of that the mask can paint over (the saved
 *  secrets, filtered to values the mask can find). This is a GATE: a kind counts as held only when it
 *  would actually be masked, so a non-id value under a meter-ish key never opens it. A printed id is
 *  never "held" here: it covers its own printing (unheldPrintedSecretKinds), not another label's. */
export function heldPrintedSecretKinds(project: { accountNumber?: unknown; meterNumber?: unknown; parserSnapshot?: unknown } | null | undefined): Set<PrintedSecretKind> {
  const out = new Set<PrintedSecretKind>();
  for (const s of savedKnownSecrets(project)) if (PRINTED_KINDS.has(s.kind) && maskableValue(s.value)) out.add(s.kind as PrintedSecretKind);
  return out;
}

/** The kinds `texts` print a label of that NO value-keyed mask or scrub can find, so a door that
 *  cannot read the text it sends (a page image) must not send it. PER LABEL: a label whose id was
 *  read is covered by that id (it is a known value now: printedSecretValues), and a label whose value
 *  is already masked is handled; a label with no readable id (METER # TBD, a label row over its value
 *  row, an id under 5 digits) is covered only by a value of its kind the project SAVED. Per kind, not
 *  "the list is empty": a job with the account saved and the meter withheld holds a value, and none of
 *  it is the meter. */
export function unheldPrintedSecretKinds(
  texts: readonly unknown[],
  project: { accountNumber?: unknown; meterNumber?: unknown; parserSnapshot?: unknown; projectAddress?: unknown; zip?: unknown } | null | undefined,
): PrintedSecretKind[] {
  const held = heldPrintedSecretKinds(project);
  const stated = statedNonSecretNumbers(project);
  const unheld = new Set<PrintedSecretKind>();
  for (const t of texts) {
    if (typeof t !== "string" || !t) continue;
    for (const hit of findPrintedSecrets(t, { stated })) {
      if (hit.masked || held.has(hit.kind) || unheld.has(hit.kind)) continue;
      if (adoptableForms(hit, stated).length) continue;
      unheld.add(hit.kind);
    }
  }
  return (["meter", "account", "utility-id"] as PrintedSecretKind[]).filter((k) => unheld.has(k));
}

/** The kinds `texts` print a label of AT ALL (an id read, an id that cannot be read, or a value an
 *  earlier pass masked) that the project has SAVED no value of (heldPrintedSecretKinds). Wider than
 *  unheldPrintedSecretKinds on purpose: a read id covers the TEXT that prints it (the mask finds it
 *  there), never a copy of it drawn in a picture, where no text layer places it. So this is the
 *  question for a sheet that is mostly picture (visionSheetGate): the plan says the number exists,
 *  nobody saved it, and the picture may carry it. A saved value of the kind answers "no" exactly as it
 *  always did (the sheets of a saved-meter job go as they did before #622 part B). */
export function printedKindsNotSaved(
  texts: readonly unknown[],
  project: { accountNumber?: unknown; meterNumber?: unknown; parserSnapshot?: unknown; projectAddress?: unknown; zip?: unknown } | null | undefined,
): PrintedSecretKind[] {
  const held = heldPrintedSecretKinds(project);
  const stated = statedNonSecretNumbers(project);
  const printed = new Set<PrintedSecretKind>();
  for (const t of texts) {
    if (typeof t !== "string" || !t) continue;
    for (const hit of findPrintedSecrets(t, { stated })) if (!held.has(hit.kind)) printed.add(hit.kind);
  }
  return (["meter", "account", "utility-id"] as PrintedSecretKind[]).filter((k) => printed.has(k));
}

/** "a meter number", "a meter number or an account number": how staff read the kinds. */
export function printedSecretKindsInWords(kinds: readonly PrintedSecretKind[]): string {
  const words: Record<PrintedSecretKind, string> = { meter: "a meter number", account: "an account number", "utility-id": "a utility id (ESI / service agreement)" };
  const list = kinds.map((k) => words[k]);
  return list.length <= 1 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} or ${list[list.length - 1]}`;
}
