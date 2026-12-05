// WHAT THE GATE CHECKED, NOT ONLY WHAT IT FOUND (review-audit draft 07).
//
// A measured rule (electrical sizing, the wire table, design criteria, pathway widths, anchor
// spacing, the DC and AC sizes) reported only a violation, so "the 120 % screen ran and passed" and
// "the screen was skipped: no bus rating" read the same on the gate — nothing. An AHJ plan reviewer
// marks every line of a checklist. Each such rule now also leaves a CHECK RECORD:
//   - passed:      severity "pass", id "<rule>.pass", the arithmetic that passed in the message;
//   - not checked: severity "callout", id "<rule>.not-checked", saying WHY (#416), per input:
//       "<input> was not found in the plan text ..."       searched, not found (#349: the reader is a
//                                                          regex over extracted text, so "not found"
//                                                          is all it knows; the sheets may state it);
//       "<input> was read but is waiting for a person"     the parse withheld its reading;
//       "<input> could not be read"                        the reader found it and could not parse it.
//     The 12-job intake re-run (2026-12-02) read "not on the plans" on every job for a wire table the
//     one-line sheet carried and for a breaker rating the parse had read and withheld: the message
//     blamed the plans for the reader's gap. A record says which of the three it is, and none of the
//     three claims a value is absent from the sheets or tells the designer to add one the reader
//     merely did not find (#349): "if the plan set does not state it, add it".
// Check records are DISPLAY ONLY. They never block, never relax a finding, never go into the
// correction notice (it lists corrections), never need an acknowledgement on the approval sheet and
// are never sent to vision (needsVision reads warnings and blockers only). Their ids are the rule's
// id plus a suffix, so a test or a reader looking for the violation by its id never finds a record.
// A leaf: type imports only.

import type { CodeReference, ReviewerFinding, ReviewerRuleBasis } from "../../shared/src/types";

export const PASS_SUFFIX = ".pass";
export const NOT_CHECKED_SUFFIX = ".not-checked";

/** A check record (passed or not checked), never a correction. */
export const isCheckRecord = (f: Pick<ReviewerFinding, "checkOutcome">): boolean =>
  f.checkOutcome === "passed" || f.checkOutcome === "not_checked";

/** The rule a check record reports on ("city.elec.sizing-busbar-120"), or the finding's own id. */
export function checkRuleId(f: Pick<ReviewerFinding, "id" | "checkOutcome">): string {
  if (f.checkOutcome === "passed" && f.id.endsWith(PASS_SUFFIX)) return f.id.slice(0, -PASS_SUFFIX.length);
  if (f.checkOutcome === "not_checked" && f.id.endsWith(NOT_CHECKED_SUFFIX)) return f.id.slice(0, -NOT_CHECKED_SUFFIX.length);
  return f.id;
}

interface CheckInput {
  /** The rule's own finding id (the violation's id). */
  ruleId: string;
  category: ReviewerFinding["category"];
  /** What was checked, in a few words: "Busbar 120 percent screen (705.12(B)(3)(2))". */
  title: string;
  codeReferences?: CodeReference[];
  ruleBasis?: ReviewerRuleBasis | null;
}

/** The rule ran and passed: `arithmetic` is the calculation as a person would check it. */
export function passRecord(input: CheckInput & { arithmetic: string }): ReviewerFinding {
  return {
    id: `${input.ruleId}${PASS_SUFFIX}`,
    severity: "pass",
    category: input.category,
    title: input.title,
    message: input.arithmetic,
    cityFeedback: "",
    designTeamAction: "",
    evidenceNeeded: [],
    codeReferences: input.codeReferences ?? [],
    installerCallout: false,
    checkOutcome: "passed",
    ...(input.ruleBasis ? { ruleBasis: input.ruleBasis } : {}),
  };
}

/** Why one input of a not-checked record is missing (#416), most actionable first. */
export type NotCheckedReason = NonNullable<ReviewerFinding["notCheckedReason"]>;

const plural = (n: number, one: string, many: string): string => (n > 1 ? many : one);
const words = (list: string[] | undefined): string[] => [...new Set((list ?? []).map((s) => s.trim()).filter(Boolean))];

/**
 * The rule could not run. Each list names inputs in words ("the busbar rating"):
 *   - `inputs`      searched for and not found in the plan text (the sheets may still state them);
 *   - `unconfirmed` read by the parse but withheld for a person to confirm (parseReview);
 *   - `unread`      the reader could not read them (a table it found and could not parse, two
 *                   different values stated); the words say what was found.
 */
export function notCheckedRecord(input: CheckInput & { inputs: string[]; unconfirmed?: string[]; unread?: string[] }): ReviewerFinding {
  const absent = words(input.inputs);
  const unconfirmed = words(input.unconfirmed).filter((w) => !absent.includes(w));
  const unread = words(input.unread).filter((w) => !absent.includes(w) && !unconfirmed.includes(w));
  const parts: string[] = [];
  const actions: string[] = [];
  if (unconfirmed.length) {
    const what = unconfirmed.join("; ");
    parts.push(`${what} ${plural(unconfirmed.length, "was", "were")} read from the documents but ${plural(unconfirmed.length, "is", "are")} waiting for a person to confirm ${plural(unconfirmed.length, "it", "them")}`);
    actions.push(`Confirm ${what} in the parser review (read, not yet saved) so this check can run.`);
  }
  if (unread.length) {
    const what = unread.join("; ");
    parts.push(`${what} could not be read`);
    actions.push(`A person reads ${what} from the sheets; the reader could not.`);
  }
  if (absent.length || !parts.length) {
    // #349: a failed read is worded as a failed read. The readers are regexes over the extracted text;
    // a value printed far from its label (a table pdf.js read column by column) is not found though it
    // is on the sheet, so the record never says the plans lack it and never tells the designer to add
    // it unconditionally.
    const what = absent.length ? absent.join("; ") : "an input";
    const many = absent.length > 1;
    parts.push(`${what} ${many ? "were" : "was"} not found in the plan text (the sheets may state ${many ? "them" : "it"}; a person checks)`);
    actions.push(`A person checks the sheets for ${what}; if the plan set does not state ${many ? "them" : "it"}, add ${many ? "them" : "it"} so this check can run.`);
  }
  const reason: NotCheckedReason = unconfirmed.length ? "unconfirmed" : unread.length ? "unreadable" : "not_on_plans";
  return {
    id: `${input.ruleId}${NOT_CHECKED_SUFFIX}`,
    severity: "callout",
    category: input.category,
    title: input.title,
    message: `Not checked: ${parts.join("; ")}.`,
    cityFeedback: "",
    designTeamAction: actions.join(" "),
    evidenceNeeded: [...unconfirmed, ...unread, ...absent],
    codeReferences: input.codeReferences ?? [],
    installerCallout: false,
    checkOutcome: "not_checked",
    notCheckedReason: reason,
    ...(input.ruleBasis ? { ruleBasis: input.ruleBasis } : {}),
  };
}

/**
 * THE READING A PARSE WITHHELD for `field` (#416): the intake doors keep a low-confidence value out
 * of the project and list it in parserSnapshot.parseReview.uncertain with saved:false (parseReview.ts).
 * The value is still the reading of the documents; a measured check may run on it, marked
 * unconfirmed, and a not-checked record says "read, waiting for a person", never "not found".
 * Returns the reading as text ("" when the record lists the field without a reading, which is how an
 * account / meter field is always listed, rule 2), or null when the parse did not withhold it.
 */
export function withheldReading(snapshot: Record<string, unknown> | null | undefined, field: string): string | null {
  const review = snapshot?.parseReview;
  if (!review || typeof review !== "object") return null;
  const uncertain = (review as { uncertain?: unknown }).uncertain;
  if (!Array.isArray(uncertain)) return null;
  for (const entry of uncertain) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as { field?: unknown; value?: unknown; saved?: unknown };
    if (e.field === field && e.saved !== true) return typeof e.value === "string" || typeof e.value === "number" ? String(e.value).trim() : "";
  }
  return null;
}
