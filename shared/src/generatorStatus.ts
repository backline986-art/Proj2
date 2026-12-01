// IS THERE A BACK-UP GENERATOR ON THIS JOB? — ONE QUESTION, ONE ANSWER, THREE STATES.
//
// Interconnection applications ask it as a required Yes/No ("Is there a back-up generator?"),
// beside the battery question. Live (a utility PowerClerk program's Part 2, 2026-11-30) the learn's
// planner answered it with a literal "No" that no job fact stood behind — a guess, frozen into a
// shared recipe that would replay it onto every job, a job WITH a standby generator included. A
// generator on the premises is a fact about THIS house, exactly like a battery (shared
// batteryControls), so it is answered from the job or by a person, never by a planner:
//
//   yes      the job says so: an explicit flag (hasGenerator / hasBackupGenerator / backupGenerator /
//            generator = Yes), or a generator model / size on file.
//   no       the job says so: an explicit flag = No, or the plan set's own words state there is
//            none ("NO GENERATOR", "NO BACKUP GENERATOR", "Generator: None", "without a generator",
//            "no backup power").
//   unknown  anything else — silence is not a "No" (an unknown must not read as reassurance). The
//            learner then leaves the question for a person and the required-field sweep names it.
//
// Pure: no imports, so backend, portal-bot and every test import the same function.

export type GeneratorStatus = "yes" | "no" | "unknown";

/** The flag keys a job may carry the answer in, in the order they are read. */
const FLAG_KEYS = ["hasGenerator", "hasBackupGenerator", "backupGenerator", "generator", "standbyGenerator"];
/** Keys whose non-empty, non-placeholder value is a generator ON FILE (its make / model / size). */
const EVIDENCE_KEYS = ["generatorModel", "generatorMake", "generatorManufacturer", "generatorKw", "generatorSize", "generator", "backupGenerator", "standbyGenerator"];

const YES = /^(?:yes|y|true|1|present|existing|installed)$/i;
const NO = /^(?:no|n|false|0|none|n\/?a|not\s+applicable)$/i;

/** Plan-set / notes words that STATE there is no generator. Anchored on the negation so a sentence
 *  that merely mentions a generator ("show any back-up generator on the diagram") is not read as one. */
export const NO_GENERATOR_TEXT = /\bno\s+(?:existing\s+|on-?site\s+)?(?:back-?\s?up\s+|standby\s+|emergency\s+)?generators?\b|\bgenerators?\s*[:=\-–—]\s*(?:none|no|n\/?a)\b|\bwithout\s+(?:an?\s+|any\s+)?(?:back-?\s?up\s+|standby\s+)?generators?\b|\bno\s+back-?\s?up\s+power\b/i;

/** The yes/no question a portal asks about a generator ON THE PREMISES — "Is there a back-up
 *  generator?", "Is a standby generator installed?", "Does the site have a generator?", a bare
 *  "Back-up generator *". Never the solar system itself: a "customer generator" / "generating
 *  facility" / "Method of Generation" is the PV, and "generator" there is the utility's word for it. */
export const GENERATOR_PRESENCE_QUESTION = new RegExp(String.raw`^(?![^?]*\bcustomer[-\s]?generat)\s*(?:` + [
  String.raw`(?:is|are|will)\s+there\s+(?:be\s+)?(?:(?:an?|any)\s+)?(?:existing\s+|on-?site\s+)?(?:back-?\s?up|standby|emergency|portable)?\s*generators?\b`,
  String.raw`(?:is|will)\s+(?:(?:an?|any|the)\s+)?(?:existing\s+)?(?:back-?\s?up|standby|emergency)?\s*generator\s+(?:be\s+)?(?:installed|present|on\s+site|connected|part)`,
  String.raw`(?:does|do)\s+(?:the|this|your)\s+[\w-]+\s+(?:have|include|use)\s+(?:(?:an?|any)\s+)?(?:back-?\s?up|standby|emergency)?\s*generators?\b`,
  String.raw`(?:back-?\s?up|standby|emergency)\s+generators?\s*(?:present|installed|on\s+site)?\s*[?*:]*\s*$`,
].join("|") + String.raw`)`, "i");

function str(v: unknown): string {
  return v == null ? "" : String(v).trim();
}

/** DOES THIS JOB HAVE A BACK-UP GENERATOR? — read from the job's flat snapshot / field values. */
export function generatorStatus(snapshot: Record<string, unknown> | null | undefined): GeneratorStatus {
  const s = (snapshot ?? {}) as Record<string, unknown>;
  for (const key of FLAG_KEYS) {
    const v = str(s[key]);
    if (YES.test(v)) return "yes";
    if (NO.test(v)) return "no";
  }
  for (const key of EVIDENCE_KEYS) {
    const v = str(s[key]);
    if (v && !NO.test(v) && v !== "0") return "yes";
  }
  // The plan set's own words: a stated "no generator" anywhere in the job's text — a top-level note,
  // or one inside a list / group of notes (the parser keeps some sheet notes as arrays), two levels deep.
  return statesNoGenerator(Object.values(s), 0) ? "no" : "unknown";
}

function statesNoGenerator(values: unknown[], depth: number): boolean {
  for (const v of values) {
    if (typeof v === "string") {
      if (v.length >= 6 && NO_GENERATOR_TEXT.test(v)) return true;
    } else if (v && typeof v === "object" && depth < 2) {
      if (statesNoGenerator(Array.isArray(v) ? v : Object.values(v as Record<string, unknown>), depth + 1)) return true;
    }
  }
  return false;
}

/** The tri-state as the learner and replay carry it: true / false, undefined = unknown. */
export function parseHasGenerator(raw: unknown): boolean | undefined {
  const v = str(raw);
  if (YES.test(v)) return true;
  if (NO.test(v)) return false;
  return undefined;
}

/** The value written for the job's `hasGenerator` field: "Yes" / "No", "" when unknown. */
export function generatorFieldValue(status: GeneratorStatus): string {
  return status === "yes" ? "Yes" : status === "no" ? "No" : "";
}
