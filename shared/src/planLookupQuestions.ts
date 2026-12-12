// A PORTAL QUESTION THE JOB'S OWN PLANS ANSWER — ONE DATA LINE PER QUESTION (#661 part 1).
//
// Portals ask per-job yes/no questions that no project field carries but the plan set usually shows:
// "Will there be a Meter Mounted Device (MMD)?" (the one-line draws a meter collar or it does not),
// "Is this meter located inside a garage/residence/facility?" (the site plan says where the meter is),
// the fire-access questions a permit portal asks (roof slope over 2:12, array area 1,000 sq ft or
// less, an array intersecting an adjacent roof without PV, an array 150 ft or less). The supervised
// PacifiCorp learn of 2026-12-07 froze "No" for the first two; the DevHub learn of 2026-12-08 (#687)
// left the four fire-access questions blank. The owner's ruling (2026-12-01): MMD comes from the
// one-line, meter-inside from the site plan.
//
// Each entry below is a LOOK-UP HINT, as data: the portal's wording it answers, the sheet(s) that
// answer it, and how a plan line reads as Yes or No. Adding a question is one entry here, never code
// (and never code per portal or per place: placeNameGuard). The reader (backend planQuestionLookup.ts)
// is one generic text search over the job's stored plan text — no model call.
//
// THE 10-18 LINE (owner): an answer counts as project data only with the plan line it was read from —
// the sheet and the verbatim text. No line, no answer: the question goes to staff as a one-click
// question showing what was found, and the stage stops before the portal opens. Never a guess, and an
// absence of words is never a "No".
//
// Pure: no imports, so backend (bank, binders, resolver, gate) and portal-bot can share it.

/** The sheet a hint reads. "one_line" / "site_plan" are the plan-set splitter's own categories
 *  (docSplitter CATEGORY_PATTERNS: sld, site_plan); "roof_plan" is a page titled ROOF PLAN / ARRAY or
 *  MODULE LAYOUT. */
export type PlanLookupSheet = "one_line" | "site_plan" | "roof_plan";

/**
 * How a plan line on the hinted sheet answers the question.
 *   presence — a line naming the topic says Yes; the same line negated ("NO METER COLLAR",
 *              "ARRAY DOES NOT INTERSECT …") says No. No line at all is NO evidence, never a No.
 *   choice   — a topic line says Yes when it carries a `yes` word and No when it carries a `no` word;
 *              both on one line is unclear.
 *   measure  — a topic line carries a number in the hint's unit; Yes when every number read passes
 *              the hint's comparison, No when none does, a conflict when they disagree.
 */
export type PlanLookupReading =
  | { kind: "presence" }
  | { kind: "choice"; yes: RegExp[]; no: RegExp[] }
  | { kind: "measure"; unit: "rise-in-12" | "sq-ft" | "feet"; yesWhen: "over" | "at-most"; limit: number };

export interface PlanLookupHint {
  /** The job's answer key: what a recipe step binds to and replay files ("Yes" / "No"). */
  key: string;
  /** Short words for a person ("Meter mounted device (MMD)"). */
  label: string;
  /** The portal's wording this hint answers. Narrow on purpose: a hint never widens what counts. */
  question: RegExp;
  /** The sheet(s) whose lines answer it, most telling first. Other sheets are never read for it. */
  sheets: PlanLookupSheet[];
  /** The words a plan line must carry to be about this question at all. */
  topic: RegExp;
  reading: PlanLookupReading;
  why: string;
}

// Lines that only say what to do IF something applies ("IF A METER COLLAR IS USED …", "WHERE
// REQUIRED …") are about no job in particular: found, shown to staff, never an answer.
export const CONDITIONAL_PLAN_LINE = /\b(?:if|unless|where\s+(?:required|applicable|used|provided)|when\s+(?:required|applicable|used)|as\s+required|may\s+be|shall\s+be\s+(?:provided|installed)\s+if)\b/i;
// A line that states a RULE is a code or general note, not a fact about this job (Helm's review of
// #691): "ARRAY AREA SHALL NOT EXCEED 1,000 SQ FT …", "ROOF SLOPE GREATER THAN 2:12 REQUIRES …",
// "METER COLLAR ADAPTERS SHALL BE APPROVED …". Found, shown to staff, never an answer.
export const RULE_PLAN_LINE = /\b(?:shall|must|required|requires?|(?:not\s+)?exceed(?:s|ing)?|greater\s+than|less\s+than|or\s+less|or\s+more|maximum|minimum|max\.|min\.|at\s+least|no\s+more\s+than)\b|\b(?:IFC|IRC|IBC|NEC|OSSC|OSISC|R324)\b|\b1205(?:\.\d+)*\b|\b(?:690|705)\.\d/i;
// A presence line that denies the topic. "WITHOUT" is deliberately not here: "ADJACENT ROOF WITHOUT
// PV" is the topic's own wording.
export const NEGATED_PLAN_LINE = /\b(?:no|not|none|never|n\/a|na)\b|n't\b/i;

export const PLAN_LOOKUP_HINTS: readonly PlanLookupHint[] = Object.freeze([
  {
    key: "meterMountedDevice",
    label: "Meter mounted device (MMD / meter collar)",
    question: /meter.?mounted.?device|\bmmd\b|meter\s+collar|meter\s+(?:socket\s+)?adapter/i,
    sheets: ["one_line"],
    topic: /meter[\s-]*(?:mounted\s+device|collar|(?:socket\s+)?adapter)|\bMMD\b|\bcollar\s+adapter\b/i,
    reading: { kind: "presence" },
    why: "a meter collar / meter-mounted device is drawn on the one-line when the job has one (owner ruling 2026-12-01)",
  },
  {
    key: "meterInsideBuilding",
    label: "Meter located inside a building",
    question: /meter[^?]{0,60}\b(?:located\s+)?(?:inside|indoors?|interior)\b|\b(?:inside|indoor)\s+meter\b/i,
    sheets: ["site_plan"],
    topic: /\b(?:utility\s+|existing\s+|\(e\)\s*|main\s+|revenue\s+)?meter\b(?!\s*(?:#|no\.?|number))/i,
    reading: {
      kind: "choice",
      yes: [/\b(?:inside|interior|indoors?)\b/i, /\bin\s+(?:the\s+)?(?:garage|basement|utility\s+room|residence|building)\b/i],
      no: [/\b(?:exterior|outside|outdoors?)\b/i],
    },
    why: "where the meter sits is drawn and labelled on the site plan (owner ruling 2026-12-01)",
  },
  {
    key: "roofSlopeOver2In12",
    label: "Roof slope over 2:12",
    question: /\b(?:roof\s+)?(?:slope|pitch)\b[^?]{0,40}\b2\s*(?::|\/|\s+in\s+)\s*12\b/i,
    sheets: ["roof_plan", "site_plan"],
    topic: /\b(?:roof\s+)?(?:pitch|slope)\b/i,
    reading: { kind: "measure", unit: "rise-in-12", yesWhen: "over", limit: 2 },
    why: "the fire-access rules turn on roof slope, printed with each roof plane on the roof / site plan",
  },
  {
    key: "arrayArea1000SqFtOrLess",
    label: "Array area 1,000 sq ft or less",
    question: /\barray\b[^?]{0,40}\barea\b[^?]{0,40}\b1,?000\s*(?:sq\.?|square)/i,
    sheets: ["roof_plan", "site_plan"],
    topic: /\barray\s+area\b|\b(?:total\s+)?(?:pv\s+)?array\s+(?:sq\.?\s*ft|square\s+f(?:ee|oo)t(?:age)?)\b/i,
    reading: { kind: "measure", unit: "sq-ft", yesWhen: "at-most", limit: 1000 },
    why: "array area is printed on the roof / site plan; the fire-access rules turn on 1,000 sq ft",
  },
  {
    key: "arrayIntersectsRoofWithoutPv",
    label: "Array intersects an adjacent roof without PV",
    question: /\bintersect\w*\b[^?]{0,80}\broof\b|\badjacent\s+roof\b[^?]{0,60}\bwithout\s+(?:pv|solar|panels?|modules?)/i,
    sheets: ["roof_plan", "site_plan"],
    topic: /\bintersect\w*\b[^\n]{0,80}\broof\b|\broof\b[^\n]{0,80}\bintersect\w*\b/i,
    reading: { kind: "presence" },
    why: "a fire-access question about the drawn roof layout, noted on the roof / site plan",
  },
  {
    key: "arrayLength150FtOrLess",
    label: "Array 150 ft or less",
    question: /\barray\b[^?]{0,60}\b150\s*(?:ft|feet|')/i,
    sheets: ["roof_plan", "site_plan"],
    topic: /\barray\b[^\n]{0,40}\b(?:length|dimensions?|width|size|axis)\b|\b(?:length|dimensions?)\b[^\n]{0,20}\barray\b/i,
    reading: { kind: "measure", unit: "feet", yesWhen: "at-most", limit: 150 },
    why: "a fire-access question about the array's longest dimension, dimensioned on the roof / site plan",
  },
]);

/** Agreement / certification wording is a consent, never a plan question (the question bank decides
 *  consents by kind before any keyword: "I acknowledge the meter collar requirements" is not the MMD
 *  question). */
const CONSENT_WORDING = /\bagree\b|acknowledge|terms\s+(?:and|&)\s+conditions|certif(?:y|ies|ication)|disclaimer|warrant/i;

/** The hint whose question this portal wording asks, or null. Long agreement text is never one. */
export function planLookupHintFor(text: string): PlanLookupHint | null {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!t || t.length >= 200 || CONSENT_WORDING.test(t)) return null;
  return PLAN_LOOKUP_HINTS.find((h) => h.question.test(t)) ?? null;
}

export function planLookupHintByKey(key: unknown): PlanLookupHint | null {
  const k = String(key ?? "");
  return PLAN_LOOKUP_HINTS.find((h) => h.key === k) ?? null;
}

export function isPlanAnswerKey(key: unknown): boolean {
  return planLookupHintByKey(key) !== null;
}

/** A plan answer is a yes/no: the words a recorded answer, an option or a person's pick may use. */
export function planYesNo(value: unknown): "Yes" | "No" | null {
  const v = String(value ?? "").toLowerCase().replace(/[^a-z]+/g, " ").trim();
  if (/^(?:yes|y|true)(?:\b|$)/.test(v)) return "Yes";
  if (/^(?:no|n|false)(?:\b|$)/.test(v)) return "No";
  return null;
}

/** A dropdown's placeholder is not an option. */
const PLACEHOLDER = /^(?:[-–—\s]*(?:please\s+)?(?:select|choose|pick)\b.*|[-–—\s]*|none selected)$/i;

/**
 * A recorded control that asks a plan question, as the key it binds to — or null. The control must
 * be a dropdown or a text box (a radio group is recorded as a click on ONE option and is read by the
 * stage gate instead), its recorded answer (when there is one) a yes/no, and its options (when
 * captured) must offer a yes or a no.
 */
export function planAnswerKeyForControl(text: string, evidence: { action?: string | null; answer?: string | null; options?: unknown[] | null }): string | null {
  const hint = planLookupHintFor(text);
  if (!hint) return null;
  if (evidence.action !== "select" && evidence.action !== "fill") return null;
  const answer = String(evidence.answer ?? "").trim();
  if (answer && !planYesNo(answer)) return null;
  if (!answer && evidence.action === "fill") return null;
  const options = (Array.isArray(evidence.options) ? evidence.options : []).map((o) => String(o ?? "").trim()).filter((o) => o && !PLACEHOLDER.test(o));
  if (options.length && !options.some((o) => planYesNo(o))) return null;
  return hint.key;
}
