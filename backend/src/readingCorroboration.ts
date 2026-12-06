// IS THIS READING PRINTED IN A SECOND PLACE? (#413)
//
// At an unattended door nobody is there to confirm a low-confidence reading, so it was withheld and
// asked back from a person, whatever the documents said. Owner ruling 2026-12-02 ("intake as strict as
// it needs to be"): a reading a second source backs is KEPT; an uncorroborated or conflicting one is
// still withheld and offered for one click.
//
// "Backed" is answered HERE, from the documents' own text, and never from the reader's label for its
// own confidence: the label is the part that varied from job to job (three plan sets from one
// template: saved on two, withheld on one). The same reading and the same pages give the same answer
// every time. Three things must all hold:
//   1. THE VALUE WAS READ OFF THE PAGE: it is printed in the reader's own cited excerpt. A value worked
//      out from something else (a maker inferred from a product family) is printed nowhere as that
//      field, however often the same word appears on other sheets for another component.
//   2. A SECOND PLACE PRINTS IT: at least two distinct places hold it, a place being one plan-set page,
//      the bill, or the letter. Whole tokens at both ends, spacing and punctuation ignored, so "20A"
//      is never found inside "120A" and "IQ8PLUS-72-2-US" matches "IQ8 PLUS 72 2 US".
//   3. IT IS A PRINTED NAME: an equipment make, model or part name (PRINTED_NAME_FIELDS). The same
//      digits are not the same fact: "200" on a second sheet may be the main breaker, not the bus, so
//      a number is never backed by its digits appearing again; a yes/no or a judgment (permit path,
//      stamp recommendation) is not something a page prints twice.
// A disagreement between the documents is settled by a person, never here (disagreeingReadings).
//
// Pure: text in, answer out. Nothing here reaches a model, a log or the database.
import type { ParserExtractionConflict } from "../../shared/src/types";
import { splitPlanPages } from "./packetApplication";

/** The documents' text as the unattended door read it (emailIntake.placeIntakeJob). */
export interface IntakeDocumentTexts { planText?: string; utilityBillText?: string; structuralLetterText?: string }

/** One place a value can be printed: a plan-set page, the bill, or the letter. */
export interface DocumentPlace { label: string; page: number | null; tokens: string[] }

const tokensOf = (text: unknown): string[] => String(text ?? "").normalize("NFKC").toUpperCase().match(/[A-Z0-9]+/g) ?? [];
const scalar = (value: unknown): string => (typeof value === "string" || typeof value === "number" ? String(value).trim() : "");

/** Each plan-set page, then the bill, then the letter: the places a second printing can stand. */
export function documentPlaces(texts: IntakeDocumentTexts | null | undefined): DocumentPlace[] {
  const places: DocumentPlace[] = [];
  const plan = String(texts?.planText ?? "");
  if (plan.trim()) {
    const byPage = new Map<number | null, string[]>();
    for (const p of splitPlanPages(plan)) byPage.set(p.page, [...(byPage.get(p.page) ?? []), ...tokensOf(p.raw)]);
    for (const [page, tokens] of byPage) if (tokens.length) places.push({ label: page == null ? "the plan set" : `page ${page}`, page, tokens });
  }
  for (const [label, text] of [["the utility bill", texts?.utilityBillText], ["the structural letter", texts?.structuralLetterText]] as const) {
    const tokens = tokensOf(text);
    if (tokens.length) places.push({ label, page: null, tokens });
  }
  return places;
}

/** Is the value printed in this run of tokens? Whole tokens at both ends; the tokens between may be
 *  split or joined differently than in the value ("Q CELLS" / "QCELLS"). */
function printedIn(tokens: readonly string[], compact: string): boolean {
  if (!compact) return false;
  for (let i = 0; i < tokens.length; i++) {
    if (!compact.startsWith(tokens[i])) continue;
    let run = tokens[i];
    for (let j = i + 1; run.length < compact.length && j < tokens.length && compact.startsWith(run + tokens[j]); j++) run += tokens[j];
    if (run === compact) return true;
  }
  return false;
}

/** The same words in any order, side by side ("12 Sample St W" / "12 W Sample St"): an address. */
function printedInAnyOrder(tokens: readonly string[], valueTokens: readonly string[]): boolean {
  const want = [...valueTokens].sort().join(" ");
  for (let i = 0; i + valueTokens.length <= tokens.length; i++) {
    if ([...tokens.slice(i, i + valueTokens.length)].sort().join(" ") === want) return true;
  }
  return false;
}

/** Words that answer a question rather than name a thing: finding them on a page says nothing. */
const NOT_A_NAME = new Set(["YES", "NO", "NONE", "TRUE", "FALSE", "UNKNOWN", "EXISTING", "PROPOSED"]);

/** A value a page can be SEARCHED for: a short name or model with a letter in it. Never a bare number
 *  (the same digits are not the same fact), a yes/no, or a narrative. */
function searchable(value: unknown): boolean {
  const text = scalar(value);
  const compact = tokensOf(text).join("");
  return text.length <= 80 && compact.length >= 4 && /[A-Z]/.test(compact) && !NOT_A_NAME.has(compact);
}

/** Where a street line may be found in another word order. */
const ADDRESS_FIELDS: ReadonlySet<string> = new Set(["street", "projectAddress"]);

/** The places that print this value, in document order. [] for a value that cannot be searched for. */
export function placesPrinting(field: string, value: unknown, places: readonly DocumentPlace[]): DocumentPlace[] {
  if (!searchable(value)) return [];
  const valueTokens = tokensOf(scalar(value));
  const compact = valueTokens.join("");
  const anyOrder = ADDRESS_FIELDS.has(field) && valueTokens.length >= 3;
  return places.filter((p) => printedIn(p.tokens, compact) || (anyOrder && printedInAnyOrder(p.tokens, valueTokens)));
}

/**
 * THE FIELDS WHOSE VALUE IS A NAME THE DOCUMENTS PRINT: equipment makes, models and part names, the
 * things a bill of materials, a one-line and a data sheet each print again. Nothing here says who the
 * job is for or where it files (those stay withheld whatever the pages say: emailIntake.withheldWhenLow).
 */
export const PRINTED_NAME_FIELDS: ReadonlySet<string> = new Set([
  "moduleMake", "moduleModel", "invMake", "invModel", "pvMicroMake", "pvMicroModel", "batteryMake", "batteryModel",
  "essInverterModel", "rackingSystem", "attachmentHardware", "acDiscMakeModel",
  "existingModuleMake", "existingModuleModel", "existingInvMake", "existingInvModel",
]);

export interface ReadingBacking {
  /** Every place that prints the value ("page 1", "the utility bill"), in document order. */
  printedOn: string[];
  /** The value is printed in its own cited excerpt: read off the page, not worked out. */
  readOffThePage: boolean;
  /** A printed name, read off the page, that a second place prints too. */
  backed: boolean;
}

/** Does a second place in the documents back this reading? See the three conditions at the top. */
export function readingBacking(field: string, reading: { value: unknown; excerpt?: unknown }, places: readonly DocumentPlace[]): ReadingBacking {
  const printedOn = placesPrinting(field, reading.value, places).map((p) => p.label);
  const readOffThePage = searchable(reading.value) && printedIn(tokensOf(reading.excerpt), tokensOf(scalar(reading.value)).join(""));
  return { printedOn, readOffThePage, backed: PRINTED_NAME_FIELDS.has(field) && readOffThePage && printedOn.length >= 2 };
}

/** "pages 1, 3 and the utility bill" (page runs folded: "pages 1-9"). "" for no places. */
export function placesPhrase(labels: readonly string[]): string {
  const pages = labels.map((l) => /^page (\d+)$/.exec(l)).filter((m): m is RegExpExecArray => m !== null).map((m) => Number(m[1])).sort((a, b) => a - b);
  const others = labels.filter((l) => !/^page \d+$/.test(l));
  const runs: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    runs.push(j > i + 1 ? `${pages[i]}-${pages[j]}` : j > i ? `${pages[i]}, ${pages[j]}` : String(pages[i]));
    i = j;
  }
  const parts = [...(runs.length ? [`${pages.length === 1 ? "page" : "pages"} ${runs.join(", ")}`] : []), ...others];
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0] ?? "";
}

/** What "the same value" compares: its words and its numbers, whatever their order, case, spacing or
 *  punctuation. "12 Sample St W" is "12 W Sample St", "40A" is "40 A", "3.0 PSF" is "3 psf" and
 *  "1,200" is "1200"; "3.5" is not "35", and "125" is not "150". */
function sameValueKey(value: unknown): string {
  const text = scalar(value).normalize("NFKC").toUpperCase().replace(/(\d),(?=\d{3}(?!\d))/g, "$1");
  const parts = text.match(/\d+(?:\.\d+)?|[A-Z]+/g) ?? [];
  return parts.map((p) => (/^\d/.test(p) ? String(Number(p)) : p)).sort().join(" ");
}

/**
 * THE DIFFERENT VALUES THE DOCUMENTS GIVE A FIELD, each with where it stands; [] when they agree or
 * when nothing is listed. A difference of format alone (word order, case, punctuation) is not a
 * disagreement. Two different values always go to a person, both shown: nothing here picks one.
 */
export function disagreeingReadings(
  conflicts: readonly ParserExtractionConflict[] | null | undefined, field: string, value: unknown,
): Array<{ value: string; sheet: string }> {
  const seen = new Map<string, { value: string; sheet: string }>();
  const add = (v: unknown, sheet: unknown) => {
    const text = scalar(v);
    const key = sameValueKey(text);
    if (key && !seen.has(key)) seen.set(key, { value: text, sheet: scalar(sheet) });
  };
  add(value, "");
  for (const c of conflicts ?? []) {
    if (c?.field !== field) continue;
    for (const r of c.readings ?? []) add(r?.value, r?.sheet ?? r?.source);
  }
  return seen.size >= 2 ? [...seen.values()] : [];
}

/** The reader listed two or more readings of the field and every one says the same thing. */
export function listedReadingsAgree(conflicts: readonly ParserExtractionConflict[] | null | undefined, field: string, value: unknown): boolean {
  const readings = (conflicts ?? []).filter((c) => c?.field === field).flatMap((c) => c.readings ?? []);
  return readings.length >= 2 && disagreeingReadings(conflicts, field, value).length === 0;
}
