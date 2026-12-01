// IS THERE A BACK-UP GENERATOR ON THIS JOB? - ONE QUESTION, ONE ANSWER, THREE STATES.
//
// Interconnection applications ask it as a required Yes/No ("Is there a back-up generator?"),
// beside the battery question. Live (a utility PowerClerk program's Part 2, 2026-11-30) the learn's
// planner answered it with a literal "No" that no job fact stood behind - a guess, frozen into a
// shared recipe that would replay it onto every job, a job WITH a standby generator included. A
// generator on the premises is a fact about THIS house, exactly like a battery (shared
// batteryControls), so it is answered from the job's STRUCTURED facts or by a person, never by a
// planner and never by reading prose:
//
//   yes      an explicit flag says so (hasGenerator / hasBackupGenerator / backupGenerator /
//            generator / standbyGenerator = Yes), or a generator is listed in the job's equipment
//            (a generator make / model / size on file).
//   no       an explicit flag a person or the intake set says No.
//   unknown  anything else. The learner then leaves the question for a person and the
//            required-field sweep names it.
//
// FREE TEXT NEVER ANSWERS "NO" (PR #395 review). A scan of the job's notes for "no generator" read
// "NO GENERATOR CONNECTION TO PV SYSTEM PERMITTED" on a plan set that showed a 22 kW standby
// generator, "this system provides no backup power" (the PV, not the premises), and a utility
// checklist's "Applicants with no backup generator may skip" (the utility's words, not this job's).
// Each answered "No" for a job that may well have one. A sentence is not a structured fact, so prose
// - in a flag key or anywhere else - is unknown. An unknown must not read as reassurance.
//
// Pure: no imports, so backend, portal-bot and every test import the same function.

export type GeneratorStatus = "yes" | "no" | "unknown";

/** The flag keys a job may carry the answer in, in the order they are read. Only a clean yes / no
 *  token counts: prose in one of these keys ("No generator on site") is unknown, never an answer. */
const FLAG_KEYS = ["hasGenerator", "hasBackupGenerator", "backupGenerator", "generator", "standbyGenerator"];
/** Equipment keys whose value is a generator ON FILE (its make / model / size). */
const EQUIPMENT_KEYS = ["generatorModel", "generatorMake", "generatorManufacturer", "generatorKw", "generatorSize"];

const YES = /^(?:yes|y|true|1)$/i;
const NO = /^(?:no|n|false|0|none)$/i;
/** An equipment value that names nothing: blank, a placeholder, or a numeric zero ("0", "0.0 kW"). */
const NOTHING = /^(?:|no|n|false|none|n\/?a|not\s+applicable|-+|0+(?:\.0+)?\s*(?:kw|kva|w)?)$/i;

/** The yes/no question a portal asks about a generator ON THE PREMISES - "Is there a back-up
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
  return v == null || typeof v === "object" ? "" : String(v).trim();
}

/** DOES THIS JOB HAVE A BACK-UP GENERATOR? - read from the job's structured fields only. */
export function generatorStatus(snapshot: Record<string, unknown> | null | undefined): GeneratorStatus {
  const s = (snapshot ?? {}) as Record<string, unknown>;
  for (const key of FLAG_KEYS) {
    const v = typeof s[key] === "boolean" ? (s[key] ? "yes" : "no") : str(s[key]);
    if (YES.test(v)) return "yes";
    if (NO.test(v)) return "no";
  }
  for (const key of EQUIPMENT_KEYS) {
    const v = str(s[key]);
    if (!NOTHING.test(v)) return "yes";
  }
  return "unknown";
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
