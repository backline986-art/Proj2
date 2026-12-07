// NEW SYSTEM OR A CHANGE TO AN EXISTING ONE — THE OPTION WORDS, AS DATA (#379).
//
// A utility interconnection form asks whether this application is for a NEW generating system or a
// change to one already interconnected, and the label usually carries no signal ("Application
// Type"): only the OPTIONS do ("New system" / "Change to an existing system"). A learn froze its own
// job's answer into a shared recipe, every tenant replayed it, and the portal told a new-system job
// that a change to an existing system must be filed on that system's original record.
//
// THIS FILE IS ONLY THE VOCABULARY: which option text speaks NEW and which speaks EXISTING. The one
// predicate, the job's answer and the one mapping onto a control's options live in perJobQuestions.ts.
//
// AN OPTION SPEAKS ONLY WHEN IT NAMES THE GENERATING SYSTEM. A bare "New", "Addition" or "Alteration"
// is a BUILDING work type (a permit's "Type of Work"), and "Existing building area" or an existing
// service/panel is the building's, so none of those speak. No portal, utility, AHJ or vendor name
// belongs here.
//
// Pure: no imports.

export type SystemNewness = "new" | "existing";

export const SYSTEM_NEWNESS_VOCABULARY: Readonly<{ system: RegExp; existing: RegExp; new: RegExp; buildingWork: RegExp; notTheQuestion: RegExp; reason: string }> = Object.freeze({
  /** The option must name the generating system: a system, PV / solar, generation, net metering, the
   *  interconnection, the facility, or the installation (of the system — "New installation"). */
  system: /\b(?:systems?|pv|photo\s?voltaics?|solar|generat(?:ing|ion|or)s?|net[\s-]?meter(?:ed|ing)?|nem|interconnect(?:ion|ed)?|facilit(?:y|ies)|installation)\b/i,
  /** ...with a word that makes it a change to a system already there. Read BEFORE `new`: "New
   *  battery added to an existing system" is a change to the existing system. */
  existing: /\b(?:existing|addition|additions|add[\s-]?on|modif(?:y|ies|ied|ication|ications)|change|changes|changing)\b/i,
  /** ...or a word that makes it a new one. */
  new: /\bnew\b/i,
  /** A BUILDING WORK TYPE that happens to name solar never speaks: "Addition/Alteration - Solar PV" and
   *  "New Construction - Solar PV" describe the work on the BUILDING (a rooftop PV job on an existing
   *  house is an alteration of it, though the system is new), not whether the generating system exists. */
  buildingWork: /\b(?:alteration|alterations|construction|remodel|renovation|repair|repairs|re-?roof|demolition|tenant improvement)\b/i,
  /** A question whose own words name a permit's work type or record type is never this question,
   *  whatever its options say ("Type of Work", "Record Type", "Permit Type", "Scope of Work"). */
  notTheQuestion: /\b(?:type of work|work (?:type|class|classification|scope)|scope of work|record type|permit type|construction type|occupancy)\b/i,
  reason: "an option speaks new vs existing only when it names the generating system together with new / existing / addition / modification / change, and is not a building work type",
});

/** Which side one option's own text speaks, or null (it names no generating system, or no side, or it
 *  is a building work type). */
export function systemNewnessOfOption(text: unknown): SystemNewness | null {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!t || !SYSTEM_NEWNESS_VOCABULARY.system.test(t) || SYSTEM_NEWNESS_VOCABULARY.buildingWork.test(t)) return null;
  if (SYSTEM_NEWNESS_VOCABULARY.existing.test(t)) return "existing";
  if (SYSTEM_NEWNESS_VOCABULARY.new.test(t)) return "new";
  return null;
}
