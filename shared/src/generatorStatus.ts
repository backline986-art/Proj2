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

/** A generator named as a noun ("generator", "generators"). "Generation" / "generating" never are. */
const GENERATOR_WORD = /\bgenerators?\b/i;
/** The SOLAR SYSTEM called a generator: a "customer generator" / "customer-generator facility", a PV /
 *  solar / photovoltaic / inverter generator, a "generator output circuit". That is the PV, and
 *  "generator" there is the utility's word for it. */
const PV_GENERATOR = /\bcustomer[-\s]?generat|\b(?:pv|solar|photovoltaic|renewable|inverter|wind|net[-\s]?meter\w*)\s+generat|\bgenerators?\s+output\b/i;
/** A question NAMING a generator that asks something other than whether one is there: its size /
 *  rating / make / model / fuel / type / owner / location, how many, or how it is connected. Such a
 *  question is not the presence question, whatever its answer shape. */
const GENERATOR_DETAIL = new RegExp([
  String.raw`\b(?:sizes?|sized|kw|kva|kilowatts?|watts?|wattage|ratings?|rated|capacity|output|amps?|amperage|volts?|voltage)\b`,
  String.raw`\b(?:make|manufacturer|brand|model|serial|nameplate|fuel|propane|diesel|natural\s+gas)\b`,
  String.raw`\b(?:disconnect\w*|interconnect\w*|connect\w*|tie[-\s]?in|interlock\w*|parallel\w*|export\w*|synchron\w*|island\w*|transfer)\b`,
  String.raw`\bgenerators?(?:'s)?\s+(?:type|owner|location)\b|\b(?:type|owner|location)\s+of\s+(?:the\s+)?generator`,
  String.raw`\b(?:how\s+many|number\s+of|quantity|where)\b`,
].join("|"), "i");
/** The storage question is the battery predicate's (shared batteryControls), never this one: a
 *  question naming a battery / storage beside a generator is not answered from hasGenerator. */
const STORAGE_TOO = /\b(?:batter(?:y|ies)|storage|ess)\b/i;
/** Words that certify or describe a generator already on the form ("UL 1741 certified", "listed",
 *  "inverter-based", "anti-islanding") - a question about the generator, not whether there is one. */
const GENERATOR_QUALITY = /\b(?:ul\s*\d+|certif\w*|listed|inverter[-\s]?based|anti[-\s]?islanding|protection|warranty)\b/i;
/** THE GENERATOR IS INTRODUCED, NOT PRESUPPOSED. A presence question brings a generator in: "is there
 *  a / any ... generator", "a / an / any / existing ... generator", a back-up / standby / emergency /
 *  portable / permanent / whole-home generator, or a bare "Generator on site / present / installed".
 *  "THE generator" + a predicate ("Will the generator be owned by...", "Is the generator UL 1741
 *  certified?") and a heading that only names one ("Generator Information") presuppose a generator
 *  - and on an interconnection form "the generator" is very often the PV system itself. */
const INTRODUCED = new RegExp([
  String.raw`\bthere\s+(?:be\s+)?(?:(?:an?|any)\s+)?(?:[\w-]+\s+){0,2}generators?\b`,
  String.raw`\b(?:an?|any|existing)\s+(?:[\w-]+\s+){0,2}generators?\b`,
  String.raw`\b(?:back-?\s?up|stand-?\s?by|emergency|portable|permanent|whole[-\s]?(?:home|house))\s+generators?\b`,
  String.raw`^\W*generators?\s+(?:on[-\s]?site|on\s+(?:the\s+)?(?:premises|property|site)|present|installed|in\s+place|at\s+(?:this|the)\s+\w+)\b`,
].join("|"), "i");
/** A GENERATOR ALREADY NAMED (PR #395 re-check 2): "the / your / this / that" or a possessive ("the
 *  customer's") before the generator, with only describing words between ("Will the standby generator
 *  be interlocked?", "Is the emergency generator required by code?"). That question is about a
 *  generator the form already has, so it is never the presence question - whatever adjective in
 *  INTRODUCED would otherwise read as bringing one in. Left to the planner, as on main. */
const PRESUPPOSED = new RegExp(
  String.raw`\b(?:the|your|this|that|its|their|our|said|such|[\w-]+'s)\s+(?:(?:back-?\s?up|stand-?\s?by|emergency|portable|permanent|existing|whole[-\s]?(?:home|house)|automatic|on-?\s?site|optional|proposed|new|current|home|house|[\w-]+'s)\s+){0,3}generators?\b`,
  "i",
);

/**
 * IS THIS THE YES/NO QUESTION ABOUT A GENERATOR ON THE PREMISES? - the ONE reading the learner (which
 * binds the answer to hasGenerator, or leaves it for a person) and replay (which ticks a recorded
 * answer only when it is THIS job's) both ask. "Is there a back-up generator?", "Do you have a
 * standby generator on site?", "Back-up generator (Y/N)", "Generator on site?", a bare
 * "Back-up generator *".
 *
 * Read on the QUESTION (the text before its first "?": "If yes, give its size" after it is the
 * follow-up), whitespace collapsed, a trailing asterisk / colon / ellipsis (a truncated caption)
 * dropped. It is the presence question when it INTRODUCES a generator (above), is not the solar
 * system's own "generator" wording, asks no detail of one (size / kW / make / model / fuel / type /
 * owner / connection / certification) and names no battery. Never widened by the answer shape: a
 * Yes/No question that presupposes "the generator" is about that generator, and binding it to
 * hasGenerator would answer it from the wrong fact (PR #395 re-check, Q1 follow-up).
 */
export function readsAsGeneratorPresenceQuestion(question: unknown): boolean {
  const text = String(question ?? "").replace(/\s+/g, " ").replace(/(?:\s|\*|:|\.{3}|\u2026)+$/, "").trim();
  if (!text) return false;
  const q = text.includes("?") ? text.slice(0, text.indexOf("?")) : text;
  if (!GENERATOR_WORD.test(q) || PV_GENERATOR.test(q) || GENERATOR_DETAIL.test(q) || GENERATOR_QUALITY.test(q) || STORAGE_TOO.test(q) || PRESUPPOSED.test(q)) return false;
  return INTRODUCED.test(q);
}

/** The presence question as a `.test` object, so every caller of the old regex reads the one function. */
export const GENERATOR_PRESENCE_QUESTION: Pick<RegExp, "test"> = {
  test: (q: string): boolean => readsAsGeneratorPresenceQuestion(q),
};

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
