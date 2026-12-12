// A PER-JOB QUESTION IS NEVER ANSWERED FROM A RECIPE LITERAL OR A PLANNER GUESS — ONE PREDICATE.
//
// Portals ask questions whose answer belongs to THIS job and that no document states: who owns the
// system (customer-owned / third-party / lease / PPA), whether it is behind the meter or community
// solar, whether the disconnect sits within the required distance of the meter. The production dry
// run of 2026-09-28 (B2) watched the NEM learn answer PacifiCorp's "Will the System be Customer-Owned
// or Third-Party Owned?" with "Customer-Owned" — a planner GUESS (the project's ownership was never
// answered, the prompt says a required dropdown MUST be answered), frozen by the save-time binder as
// a "portal-specific literal" into a SHARED, trusted recipe that then replays it on every PacifiCorp
// job, lease and PPA included. The question bank (backend portalQuestionBank) already classified the
// question as per-job; nothing that FILES asked the bank.
//
// So the question is asked in ONE place, here, by every door:
//   - the question bank classifies with PER_JOB_QUESTION_RULES (its per-job half);
//   - the save-time binder (portalRecipes.convertLiteralsToBoundFields) binds such a control to its
//     per-job key and drops the literal;
//   - the replay binder (recipeReplayBinding R10) rebinds an EXISTING recipe's frozen literal;
//   - the learn / gap-fill planner (autoLearn.buildPortalPlanner) files the job's own answer, or
//     leaves the box blank for a person — never its pick;
//   - staging (repository.prepareSubmission) stops BEFORE a browser opens when the recipe asks one
//     the job has not answered, naming the question (intake / the portal-questions panel answers it).
//
// THE ACTION FIRES ONLY FOR A PERSON-ANSWERED KEY, AND ONLY IN THAT KEY'S VOCABULARY. The table below
// is every per-job rule the bank knows, but most of their keys are PLAN-SET facts the resolver fills
// in the project's own words (hasBattery, mountType, azimuth...). Binding a control to one of those
// by its label alone breaks the portal's vocabulary: measured on the live PacifiCorp recipe, "Will
// you be participating in the Wattsmart Battery Program?" = "No, I will not be participating" would
// become hasBattery ("No") and "System Mounting Method" = "Roof Mounting" would become mountType —
// both then match no option on replay, a blank and a new stop on a recipe that works. Those stay as
// the bank's findings (the fleet audit lists them). The keys ONLY A PERSON answers — the v17 answer
// columns — are the ones whose recorded answer is always one job's, and whose portal wording the
// resolver already renders ("Customer-Owned", "Behind the Meter", "Yes").
//
// NEW VS EXISTING SYSTEM (#379) is the one person-answered key read from the OPTIONS rather than the
// label: "Application Type" says nothing, "New system" / "Change to an existing system" says it all.
// Its words are data (systemNewnessVocabulary.ts); the predicate, the job's answer and the one mapping
// onto a control's options are below, read by every door like the rest of this file.
//
// Pure: imports only the vocabulary data, so backend (bank, binders, planner, staging) and portal-bot
// can share it.

import { SYSTEM_NEWNESS_VOCABULARY, systemNewnessOfOption, systemNewnessOfTextUnambiguous, type SystemNewness } from "./systemNewnessVocabulary";
export { systemNewnessOfOption, systemNewnessOfTextUnambiguous, SYSTEM_NEWNESS_VOCABULARY, type SystemNewness } from "./systemNewnessVocabulary";

export interface PerJobQuestionRule {
  id: string;
  re: RegExp;
  /** The project field the answer binds to (null = no key yet: a human classifies it once). */
  binding: string | null;
  why: string;
}

/** THE disconnect-to-meter distance question ("Is your disconnect within 10 feet of the utility
 *  meter?", "Are the AC disconnect(s) … within the state's required distance of the meter?"). */
export const DISCONNECT_DISTANCE_QUESTION = /disconnect[^?]{0,80}\bwithin\s*(?:10|ten)\b|disconnect[^?]{0,80}\bwithin\s+(?:the\s+)?(?:state'?s?\s+)?required\s+distance|\bwithin\s*(?:10|ten)\s*(?:feet|ft)\b[^?]{0,60}\bdisconnect/i;

/**
 * Every PER-JOB rule of the question bank, in the bank's order (first match wins, and per-job rules
 * run before every portal-constant rule — misreading a per-job question as a constant files a
 * silently wrong answer; the reverse only asks a needless question).
 */
export const PER_JOB_QUESTION_RULES: PerJobQuestionRule[] = [
  { id: "per-job:ownership", re: /customer.?owned|third.?party|owner\s?ship|financ|\bleas(e|ed|ing)\b|\bppa\b|power\s?purchase/i,
    binding: "ownershipModel", why: "ownership/financing is a per-job fact" },
  // Grown from the adversarial rewording sweep (2026-09-11): "System owner" / "Who owns the
  // system?" / "Owner of generating facility" fell to unknown. NARROW on purpose: the owner must be
  // OF THE SYSTEM/facility/generation — "Property Owner Name" is an identity field, not financing.
  { id: "per-job:system-owner", re: /\bsystem\s?owner\b|who\s+owns\s+the\s+(system|generat|facility)|owner\s+of\s+(the\s+)?(system|generat\w*|facility)/i,
    binding: "ownershipModel", why: "who owns the system is the same per-job financing fact" },
  { id: "per-job:configuration", re: /community\s?solar|behind.?the.?meter|collectively\s?owned/i,
    binding: "systemConfiguration", why: "program/configuration is a per-job fact" },
  { id: "per-job:storage", re: /batter|energy\s?storage|\bess\b|powerwall|backup\s?power/i,
    binding: "hasBattery", why: "storage presence varies by project" },
  { id: "per-job:export-limit", re: /export\s?limit|non.?export|limited\s?export/i,
    binding: "exportLimiting", why: "export mode varies by project" },
  { id: "per-job:mounting", re: /mount(ing)?\s?(method|type)|ground.?mount/i,
    binding: "mountType", why: "mounting varies by project" },
  { id: "per-job:tilt", re: /\btilt\b/i,
    binding: "tilt", why: "array tilt comes from the plan set" },
  { id: "per-job:azimuth", re: /azimuth|\borientation\b/i,
    binding: "azimuth", why: "array azimuth comes from the plan set" },
  { id: "per-job:meter-location", re: /meter\s(located|location|access)|located inside/i,
    binding: "meterLocation", why: "meter siting varies by site" },
  { id: "per-job:meter-device", re: /meter.?(mounted.?device|collar)|\bmmd\b/i,
    binding: null, why: "a meter collar / meter-mounted device is installed per job" },
  // Per-job in principle, but the operator has a STANDING answer for it ("Yes" — the standard
  // residential detail always places the lockable AC disconnect within the required distance).
  // That standing answer lives as data in OPERATOR_POLICY_ANSWERS (below); it stays per-job HERE
  // so a project that genuinely differs can still record its own answer and win.
  { id: "per-job:disconnect-10ft", re: DISCONNECT_DISTANCE_QUESTION,
    binding: "disconnectWithin10ft",
    why: "disconnect placement is a site fact — settled for this operator by a standing policy answer, overridable per project" },
  { id: "per-job:connection-side", re: /line\s(or|\/)\s?load.?side|(line|load).?side of the main/i,
    binding: null, why: "point of connection comes from the electrical design" },
];

/** The per-job keys ONLY A PERSON answers (intake / the portal-questions panel — never a document):
 *  the v17 answer columns. The binders and the stage gate act on these keys only. */
export const PER_JOB_ANSWER_KEYS = ["ownershipModel", "systemConfiguration", "disconnectWithin10ft", "newOrExistingSystem"] as const;
export type PerJobAnswerKey = typeof PER_JOB_ANSWER_KEYS[number];
export function isPerJobAnswerKey(key: unknown): key is PerJobAnswerKey {
  return (PER_JOB_ANSWER_KEYS as readonly string[]).includes(String(key ?? ""));
}

// ---------------------------------------------------------------------------
// OPERATOR POLICY ANSWERS — a standing answer for a per-job binding, KEYED BY THE BINDING.
//
// "Is your disconnect within 10 feet of the PGE utility meter?" was reaching the
// homeowner's intake form on every PGE job. It is per-job in PRINCIPLE, but this
// operator has a standing call on it: the standard residential detail places the
// lockable AC disconnect within the required distance on every install. The
// learn-time pass already applies exactly that answer (POLICY_RADIO_DEFAULTS in
// portal-bot/src/adapters/autoLearnAdapter.ts), so the two halves of the system
// held opposite beliefs about the same question and the client paid for it.
//
// THIS IS DATA, NOT A RULE. The operator will one day have a job where the
// answer is No, and this table is deliberately the LOWEST-ranked answer source:
// the intake (backend intakeRequests projectAnswer) consults the parser snapshot,
// the project record, and the v17 per-job column FIRST, and the replay's answer to
// a required control its recipe never recorded (portal-bot unrecordedControls) takes
// the job's own answer first — anything recorded for a specific project still wins.
// Adding/removing a policy answer is a one-line data edit here, with its reason.
//
// ONE TABLE, READ BY THE KEY (PR #353 round 2). It lived in backend/intakeRequests.ts,
// out of portal-bot's reach, and the replay re-derived the standing answer by matching
// the question's WORDING against the learner's regexes: four wordings the per-job rule
// reads as the distance question ("Is the AC disconnect within ten feet of the utility
// meter?") matched no regex there, and the run stopped mid-wizard instead of filing the
// standing "Yes". Whoever has the per-job KEY (perJobAnswerKeyFor) asks this table by it.
const OPERATOR_POLICY_ANSWERS: Readonly<Record<string, { answer: string; why: string }>> = Object.freeze({
  disconnectWithin10ft: {
    answer: "Yes",
    why: "standard residential detail places the lockable AC disconnect within the required distance on every install — the operator's standing answer, and the same one autoLearnAdapter's POLICY_RADIO_DEFAULTS files at learn time",
  },
  // "Assume yes for inverter settings" (owner, 2026-11-13, project thread "Walk 30 jobs through
  // Keelix today"): installs are commissioned with the settings the utility requires. A utility's
  // "use the provided settings" item is something the installer DOES, not something a plan set shows.
  // Read only together with the CEC list's UL 1741 SB "Y" for the job's inverter (an inverter that
  // can take the required profile): utilityRequirements' inverter_settings item, QC and the gate.
  utilitySettingsCommissioned: {
    answer: "Yes",
    why: "owner's standing answer 2026-11-13: every install is commissioned with the utility's required inverter settings",
  },
});

/** The operator's standing answer for a binding, or "" when there is none. Own keys only — a key
 *  named like an Object.prototype member ("constructor") has no standing answer. */
export function operatorPolicyAnswer(key: string): string {
  const k = String(key ?? "");
  return Object.prototype.hasOwnProperty.call(OPERATOR_POLICY_ANSWERS, k) ? OPERATOR_POLICY_ANSWERS[k].answer : "";
}

/** How an answer to each person-answered key is worded (separators and case ignored). A recorded
 *  answer — or a dropdown whose options — outside it means the control asks something the key
 *  cannot answer ("Is the system leased?" = "No"), and the rule does not act on it. */
const ANSWER_VOCABULARY: Record<PerJobAnswerKey, RegExp> = {
  ownershipModel: /^(?:(?:customer|host|homeowner|home owner|owner|self|utility customer) owned|third party(?: owned)?|third party (?:lease|ppa)|(?:lease|leased|ppa|power purchase(?: agreement)?|purchase|purchased|cash|loan|financed))$/,
  systemConfiguration: /^(?:behind the meter|community solar|stand ?alone)$/,
  disconnectWithin10ft: /^(?:yes|no|y|n|true|false)$/,
  // Never reached through a label rule (no rule binds it): the key is read from the options and the
  // recorded answer by systemNewnessKeyFor below. Its own canonical answers, for completeness.
  newOrExistingSystem: /^(?:new|existing)(?: system)?$/,
};
const vocabNorm = (s: string): string => String(s ?? "").toLowerCase().replace(/[\s_\-–—/]+/g, " ").replace(/[.:]+$/, "").trim();
/** A dropdown's placeholder ("-- Select --", "Please choose…") is not an answer. */
const PLACEHOLDER_OPTION = /^(?:[-–—\s]*(?:please\s+)?(?:select|choose|pick)\b.*|[-–—\s]*|none selected|n\/?a)$/i;

/** The first per-job rule whose words the control's text carries, or null. */
export function perJobRuleFor(text: string): PerJobQuestionRule | null {
  const t = String(text ?? "");
  return PER_JOB_QUESTION_RULES.find((r) => r.re.test(t)) ?? null;
}

/** The text a recorded step's question is read from — the same string at every door.
 *
 *  A RADIO OPTION'S QUESTION LIVES IN ITS SECTION (#379, the batteryQuestionTextOfStep precedent): a
 *  `check` step's label and note are the option it ticked ("Addition to existing system"), so its
 *  question is the group's section ("Is this a new installation or an addition to an existing
 *  system?"). A check with no section asks nothing this file can read (a terms box). */
export function perJobQuestionText(step: { action?: string | null; selector?: { label?: string } | null; note?: string | null; fingerprint?: { section?: string } | null }): string {
  if (step.action === "check") return String(step.fingerprint?.section ?? "").replace(/\s+/g, " ").trim();
  return `${step.selector?.label ?? ""} ${step.note ?? ""}`.trim();
}

/**
 * WHAT KIND OF CONTROL ASKS THE QUESTION — a dropdown ("select"), a radio / choice group or a custom
 * picker that offers options ("choice"), or a free-text box ("text"). Every door says which; null
 * (a checkbox, a button, anything else) never binds.
 */
export type PerJobControl = "select" | "choice" | "text";

/** A recorded step's control: a `select` step is a dropdown, a `fill` step a text box, a `check` step
 *  one option of a choice group (#379 — read with its section, perJobQuestionText). */
export function perJobControlOfStep(step: { action?: string | null }): PerJobControl | null {
  if (step.action === "select") return "select";
  if (step.action === "fill") return "text";
  if (step.action === "check") return "choice";
  return null;
}

/** A learn page's field (autoLearnAdapter's fieldType): a custom "other" control that offers
 *  options is a choice; one that offers none is typed into, like a text box. */
export function perJobControlOfField(field: { fieldType?: string | null; options?: unknown[] | null }): PerJobControl | null {
  const t = String(field.fieldType ?? "");
  if (t === "select") return "select";
  if (t === "radio") return "choice";
  if (t === "text") return "text";
  if (t === "other") return Array.isArray(field.options) && field.options.length ? "choice" : "text";
  return null;
}

/** The evidence a RECORDED step carries (its control, its frozen answer, and the option list a
 *  recorder stored beside it, when it did) — the save-time and replay binders read the same. */
export function perJobStepEvidence(step: { action?: string | null; value?: string | null; selector?: { label?: string } | null; note?: string | null }): PerJobEvidence {
  const raw = (step as { options?: unknown }).options;
  return {
    control: perJobControlOfStep(step),
    // A ticked radio's answer is the option it ticked (its label), never a value.
    answer: step.action === "check" ? String(step.selector?.label || step.note || "") : String(step.value ?? ""),
    options: Array.isArray(raw) ? raw.map((o) => String(o ?? "")) : null,
  };
}

export interface PerJobEvidence {
  control: PerJobControl | null;
  answer?: string | null;
  options?: Array<string | null | undefined> | null;
}

/** THE OWNERSHIP MODEL IS ABOUT THE SYSTEM: its wording must speak of owning / financing / leasing
 *  it ("Will the System be Customer-Owned or Third-Party Owned?", "Who owns the system?", "Ownership
 *  type", "Is the system leased or owned?") — "Applicant is a third party?" asks about a PERSON. */
const OWNERSHIP_SUBJECT = /\bown(?:ed|er|ers|ership|s)?\b|financ|\bleas(?:e|ed|ing)\b|\bppa\b|power\s?purchase/i;
/** ...and never an identity / contact box for the owner, the financier or the applicant ("Third
 *  Party Owner Company Name", "Name of financing company", "Leasing company name", "Applicant ..."). */
const NOT_THE_OWNERSHIP_MODEL = /\bnames?\b|\baddress\b|\bphone\b|\be-?mail\b|\bcontact\b|\bapplicant\b|\bsubmitter\b|\brequest[eo]r\b|\bagent\b|\brepresentative\b/i;

/**
 * THE ONE PREDICATE: the person-answered per-job key this control asks for, or null.
 *
 * `text` is the control's own wording. The rule acts only when the WINNING per-job rule binds to a
 * person-answered key AND the evidence speaks that key's vocabulary:
 *   - the CONTROL must be named (a checkbox / button / unknown control never binds);
 *   - the ownership model binds only a dropdown or choice group — never a free-text box (a name box
 *     would be typed "PPA") — and only when the question is about the SYSTEM's ownership;
 *   - a recorded / planned answer that is not blank must be one of the key's words;
 *   - a BLANK answer is accepted only on a dropdown / choice group (a blank frozen into a per-job
 *     select still belongs to the job) — a blank text box is evidence of nothing;
 *   - a control's options (placeholders aside) must offer at least one of the key's words.
 */
export function perJobAnswerKeyFor(text: string, evidence: PerJobEvidence): PerJobAnswerKey | null {
  const rule = perJobRuleFor(text);
  // No label rule at all: the one question read from its options instead (#379). A label that matches
  // ANY per-job rule keeps that rule's answer — storage, export, ownership... are never this key.
  if (!rule) return systemNewnessKeyFor(text, evidence);
  if (!isPerJobAnswerKey(rule.binding)) return null;
  const key = rule.binding;
  const control = evidence?.control ?? null;
  if (!control) return null;
  if (key === "ownershipModel") {
    if (control === "text") return null;
    const t = String(text ?? "");
    if (!OWNERSHIP_SUBJECT.test(t) || NOT_THE_OWNERSHIP_MODEL.test(t)) return null;
  }
  const vocab = ANSWER_VOCABULARY[key];
  const answer = vocabNorm(String(evidence.answer ?? ""));
  if (answer && !vocab.test(answer)) return null;
  if (!answer && control === "text") return null;
  const options = (evidence.options ?? []).map((o) => String(o ?? "").trim()).filter((o) => o && !PLACEHOLDER_OPTION.test(o));
  if (options.length && !options.some((o) => vocab.test(vocabNorm(o)))) return null;
  return key;
}

// ---------------------------------------------------------------------------
// NEW VS EXISTING SYSTEM (#379) — the predicate, the job's answer, the one mapping.
// ---------------------------------------------------------------------------

/** The person-answered key for "is this application for a new system or a change to an existing one". */
export const SYSTEM_NEWNESS_KEY = "newOrExistingSystem" as const;
/** The replay map's companion key naming why the job's answer is unknown when two sources disagree
 *  (a person's NEW against affirmative existing-system evidence). Never a bindable value. */
export const SYSTEM_NEWNESS_CONFLICT_KEY = "newOrExistingSystemConflict" as const;
/** The answers the key is asked with when the recipe recorded no options (both speak the vocabulary). */
export const SYSTEM_NEWNESS_CANONICAL_OPTIONS: readonly string[] = Object.freeze(["New system", "Existing system"]);

const cleanedOptions = (options: unknown): string[] =>
  (Array.isArray(options) ? options : []).map((o) => String(o ?? "").replace(/\s+/g, " ").trim()).filter((o) => o && !PLACEHOLDER_OPTION.test(o));

/**
 * IS THIS CONTROL THE NEW-VS-EXISTING QUESTION? Read from the control's OPTIONS when it has them (the
 * options seen at learn, or the live control's at replay): at least one option must speak NEW and at
 * least one EXISTING — a real question offers both sides, so a program list ("Net Metering" /
 * "Rebates") or a building work type ("New" / "Addition" / "Alteration") never is. With no options
 * (an old recipe's literal), the recorded answer itself must speak the vocabulary. Only a dropdown or a
 * choice group: a text box is never answered by choosing. The caller has already found that no label
 * rule claims the text (perJobAnswerKeyFor); a question whose own words name a permit's work type or
 * record type ("Type of Work", "Record Type") is never this one, whatever its options say.
 */
function systemNewnessKeyFor(text: string, evidence: PerJobEvidence): PerJobAnswerKey | null {
  const control = evidence?.control ?? null;
  if (control !== "select" && control !== "choice") return null;
  if (SYSTEM_NEWNESS_VOCABULARY.notTheQuestion.test(String(text ?? ""))) return null;
  const options = cleanedOptions(evidence.options);
  if (options.length) {
    const sides = new Set(options.map(systemNewnessOfOption));
    return sides.has("new") && sides.has("existing") ? SYSTEM_NEWNESS_KEY : null;
  }
  // An old literal is rebound only when its recorded answer speaks ONE side alone (#379 review: an
  // "Existing Customer without Generation" literal speaks neither and keeps replaying as recorded).
  return systemNewnessOfTextUnambiguous(evidence.answer) ? SYSTEM_NEWNESS_KEY : null;
}

/** Which side a stored answer for the key says: the key's own words ("New", "Existing", "New system",
 *  "Existing system"), or a portal option a person chose that speaks the vocabulary. null = unknown. */
export function systemNewnessOfAnswer(value: unknown): SystemNewness | null {
  const t = String(value ?? "").replace(/\s+/g, " ").trim();
  if (/^new$/i.test(t)) return "new";
  if (/^existing$/i.test(t)) return "existing";
  return systemNewnessOfOption(t);
}

/**
 * THE JOB'S ANSWER. EXISTING when the job carries affirmative existing-system evidence (hasExistingSystem
 * "Yes" — that key keeps its "Yes"-or-blank meaning for every reader). NEW only from a person's explicit
 * answer, never from missing evidence. A person's NEW beside affirmative existing evidence is a conflict:
 * the answer is unknown and the conflict is named.
 * `value` is what the replay map carries under SYSTEM_NEWNESS_KEY: the person's own words when they
 * answered (a portal option they chose), else "Existing system" from the evidence, else "".
 */
export function jobSystemNewness(input: { personAnswer?: unknown; hasExistingSystem?: unknown }): { side: SystemNewness | null; value: string; conflict: string } {
  const person = String(input.personAnswer ?? "").replace(/\s+/g, " ").trim();
  const personSide = systemNewnessOfAnswer(person);
  const evidence = /^(?:yes|true|y)$/i.test(String(input.hasExistingSystem ?? "").trim());
  if (personSide === "new" && evidence) {
    return { side: null, value: "", conflict: `a person answered "${person.slice(0, 60)}" (a new system), but the job carries evidence of an existing system on site (hasExistingSystem = Yes)` };
  }
  if (personSide) return { side: personSide, value: person, conflict: "" };
  if (evidence) return { side: "existing", value: "Existing system", conflict: "" };
  return { side: null, value: "", conflict: "" };
}

/**
 * THE ONE MAPPING of the job's answer onto a control's options (the batteryDeclarationAnswer
 * precedent). An answer equal to one offered option's text picks that option; otherwise exactly one
 * option must speak the answer's side. None, several, or an unknown answer gives null — never a pick by
 * position. When several speak the side, the option an old recipe RECORDED breaks the tie only if it is
 * one of them (it speaks the same side as this job's answer): "a new system at an existing site" over
 * "...at a new construction site" for a NEW job, exactly as that recipe replayed before; never for the
 * other side, and never a guess.
 */
export function systemNewnessOptionFor(value: unknown, options: unknown, recorded?: unknown): string | null {
  const side = systemNewnessOfAnswer(value);
  if (!side) return null;
  const offered = cleanedOptions(options);
  const want = vocabNorm(String(value ?? ""));
  const exact = offered.filter((o) => vocabNorm(o) === want);
  if (exact.length === 1) return exact[0];
  const speaking = offered.filter((o) => systemNewnessOfOption(o) === side);
  if (speaking.length === 1) return speaking[0];
  const rec = vocabNorm(String(recorded ?? ""));
  const recordedPick = rec ? speaking.filter((o) => vocabNorm(o) === rec) : [];
  return recordedPick.length === 1 ? recordedPick[0] : null;
}

/** DO TWO ANSWERS TO A PER-JOB KEY SAY THE SAME THING? For the new-vs-existing key, the same side;
 *  for the others, the same words (separators and case ignored). An unknown on either side is not the
 *  same. The replay binder reads it to tell a rebind that changed the answer (#379 P8). */
export function samePerJobAnswer(key: string, a: unknown, b: unknown): boolean {
  if (key === SYSTEM_NEWNESS_KEY) {
    const sa = systemNewnessOfAnswer(a);
    return !!sa && sa === systemNewnessOfAnswer(b);
  }
  const na = vocabNorm(String(a ?? ""));
  return !!na && na === vocabNorm(String(b ?? ""));
}

// ---------------------------------------------------------------------------
// A PORTAL QUESTION A PERSON ANSWERS IN PLACE (#544).
//
// When a learn leaves a per-job question blank for a person (the planner above files the job's own
// answer or nothing), the person used to meet it as the triage agent's engineering note ("Add a
// systemOwnership field … and bind it to this question") in an editable box, and Save Edit wrote that
// sentence into the project. The question itself — the portal's wording and its options — is what
// they need, answered through the same per-job door the intake link and the parser page use.
// ---------------------------------------------------------------------------

/** The options a person can answer with: the portal's own, placeholders ("-- Select --") and blanks
 *  removed, duplicates dropped, in the portal's order. */
export function answerableOptions(options: unknown): string[] {
  if (!Array.isArray(options)) return [];
  const out: string[] = [];
  for (const o of options) {
    const s = String(o ?? "").replace(/\s+/g, " ").trim();
    if (!s || PLACEHOLDER_OPTION.test(s) || out.includes(s)) continue;
    out.push(s);
  }
  return out;
}

/** A per-job question in the portal's own words and options (shape of HumanReviewPortalQuestion). */
export interface PerJobPortalQuestion {
  key: PerJobAnswerKey;
  label: string;
  options: string[];
  control: "select" | "choice";
}

/**
 * A per-job key a run's blank may be ASKED of a person as a question: one only a person answers
 * (PER_JOB_ANSWER_KEYS) AND one the operator has no standing answer for (OPERATOR_POLICY_ANSWERS).
 *
 * THE STANDING ANSWER SETTLES IT HERE TOO. "Is your disconnect within 10 feet of the PGE utility
 * meter?" is per-job in principle, but the operator's standing "Yes" answers it on every job; it was
 * reaching the homeowner's intake form on every PGE job until that table was read. A run that left it
 * blank (a select that did not hold) is a run bug, not a question for the person: asked as a review
 * item, it fed the intake ("the run's question wins" over the bank's) and the client was emailed it
 * again. The bank's own disconnect question is untouched by this — it keeps its kind, so a recipe step
 * bound to the key with no value ("bound-empty") is still asked there, exactly as before.
 */
export function asksAPersonForThisJob(key: unknown): key is PerJobAnswerKey {
  return isPerJobAnswerKey(key) && !operatorPolicyAnswer(key);
}

/**
 * A learn page's control as a question ONLY A PERSON answers for this job, or null. The one predicate
 * (perJobAnswerKeyFor) names the key from the control's own words and options; the control must offer
 * at least two real options — a text box, or a dropdown whose options were not captured, cannot be
 * answered by choosing — and the key must be one the operator's standing answers leave open
 * (asksAPersonForThisJob).
 */
export function perJobPortalQuestionOfField(field: { label?: string | null; fieldType?: string | null; options?: unknown[] | null }): PerJobPortalQuestion | null {
  const label = String(field.label ?? "").replace(/\s+/g, " ").trim();
  const options = answerableOptions(field.options);
  const control = perJobControlOfField({ fieldType: field.fieldType, options });
  if (!label || (control !== "select" && control !== "choice") || options.length < 2) return null;
  const key = perJobAnswerKeyFor(label, { control, options });
  return key && asksAPersonForThisJob(key) ? { key, label: label.slice(0, 300), options: options.slice(0, 25), control } : null;
}

/** A stored question (human_review_items.portal_question_json) read back, or null when it is not one a
 *  person can answer: unparseable, a key outside PER_JOB_ANSWER_KEYS or settled by the operator's
 *  standing answer (asksAPersonForThisJob — so a stored row can never feed the intake or displace the
 *  bank's question for that key), no wording, under two options. */
export function parsePerJobPortalQuestion(raw: unknown): PerJobPortalQuestion | null {
  let v: unknown = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return null;
    try { v = JSON.parse(raw); } catch { return null; }
  }
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const key = String(o.key ?? "");
  const label = String(o.label ?? "").replace(/\s+/g, " ").trim();
  const options = answerableOptions(o.options);
  if (!asksAPersonForThisJob(key) || !label || options.length < 2) return null;
  return { key, label: label.slice(0, 300), options: options.slice(0, 25), control: o.control === "choice" ? "choice" : "select" };
}

const labelWords = (s: unknown): string => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * DOES THIS TEXT NAME THAT PORTAL QUESTION? A triage note's title or field (the agent's words) against
 * one question's own label (the portal's words): the label must appear in the text as whole words,
 * with case, punctuation and quotes ignored. A question is ONE question.
 *
 * NEVER THE KEY'S RULE (skeptic, round 2). perJobRuleFor classifies a portal CONTROL'S label; a note's
 * free text that merely mentions a lease, a third party, financing or ownership is not the ownership
 * question. Matching notes by that rule closed "The city asks whether a third-party inspector will be
 * used", "The utility asks for the signed lease agreement" and "proof of property ownership" the moment
 * the ownership question was asked. A short label ("Ownership") is a word such notes use, so under
 * three words only the whole text counts. A long label may end mid-word (a learn's fieldsSeen keeps 80
 * characters of it), so from 40 characters on only its start must begin a word.
 */
export function textNamesPortalQuestion(text: unknown, label: unknown): boolean {
  const t = labelWords(text);
  const l = labelWords(label);
  if (!t || !l) return false;
  if (t === l) return true;
  if (l.split(" ").length < 3) return false;
  const padded = ` ${t} `;
  return l.length >= 40 ? padded.includes(` ${l}`) : padded.includes(` ${l} `);
}
