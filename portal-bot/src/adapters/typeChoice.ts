// WHICH KIND OF APPLICATION THIS IS: A CHOICE THAT IS ANSWERED BY A MATCH OR NOT AT ALL (#373).
//
// A learn on a city portal reached "What type of application do you need today?". The list offered
// same-for-same mechanical and plumbing, re-roof, re-siding, sewer and tank, and nothing for solar,
// PV, building or electrical. The page said that permits needing plan review go through the city's
// digital plan-submittal process instead. The learner logged `choice_tiles_unmatched` and then the
// planner ticked "Re-Roof RESIDENTIAL" and pressed Next anyway. A replay of that recipe would have
// applied for the wrong permit.
//
// The tile path already refused to guess (applicationEntry.chooseApplicationType). The same list
// drawn as a checkbox group, a radio group or a select went to the planner unguarded. This module
// is the one answer for every rendering:
//   - a control is part of a TYPE CHOICE when the question it is read under asks which kind of
//     application / permit / record this is (TYPE_QUESTION_PATTERNS — the question wording only,
//     never the option words, which is what keeps "Owner or contractor?" out);
//   - an option of a type choice may be picked only when the record-type matcher
//     (applicationEntry.permitTypeCandidates — the chooser's own vocabulary and exclusions)
//     positively matches it for the job's track, never because it is the nearest one;
//   - a type choice that offers no match is a stop that names the options, and quotes the page's
//     own sentence when it points somewhere else (plan submittal, email, the counter);
//   - the question wording alone is NOT that evidence. "Application Type" / "Permit Type" is also
//     the label a portal puts on a classification of the SAME application (Residential/Commercial,
//     Level 1/2/3, New/Revision, Over the counter/Plan review). So the stop and every refusal need
//     POSITIVE evidence that the list is a list of DIFFERENT applications: an offered option that
//     names another kind of work (OTHER_WORK_PATTERNS: re-roof, siding, mechanical, plumbing,
//     sewer, tank, fence…). A list where no option names another kind of work stays the planner's,
//     as before #373, and a stored pick is refused at replay only when it itself names one.
// The learner's page pass and fill door, the gap-fill gate and the replay guard all ask here.
import { permitTypeCandidates } from "./applicationEntry";

/** The track a permit type is matched for: the discipline on the request (electrical, else the
 *  structural/building words), and "solar" when the request names neither (a utility filing, or a
 *  permit with no discipline). The one place this mapping lives; the tile chooser uses it too. */
export type TypeChoiceTrack = "solar" | "electrical" | "structural";
export function typeChoiceTrackOf(discipline: string | null | undefined): TypeChoiceTrack {
  const d = String(discipline ?? "");
  return /elec/i.test(d) ? "electrical" : /struct|build/i.test(d) ? "structural" : "solar";
}

/** The tracks a type-choice option is held to for a run's discipline: the discipline's own track
 *  when it names one; with NO discipline, every track (many small cities permit PV as an electrical
 *  permit, others as a building permit). The learn and the replay agree on this. */
export const ALL_TYPE_CHOICE_TRACKS: readonly TypeChoiceTrack[] = ["solar", "electrical", "structural"];
export function typeChoiceTracksOf(discipline: string | null | undefined): readonly TypeChoiceTrack[] {
  const t = typeChoiceTrackOf(discipline);
  return t === "solar" ? ALL_TYPE_CHOICE_TRACKS : [t];
}
/** The tracks named for a message: "solar", "electrical", "solar, electrical or building". */
export function typeChoiceTracksName(tracks: readonly TypeChoiceTrack[]): string {
  const names = [...new Set(tracks)].map((t) => (t === "structural" && tracks.length > 1 ? "building" : t));
  return names.length <= 1 ? (names[0] ?? "solar") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

/** ANOTHER KIND OF WORK: an option naming one of these is positively a different application from a
 *  solar / PV / electrical / building one. The only evidence that a list under a type question is a
 *  list of DIFFERENT applications (and not a class, level, action, size or review path of the same
 *  one). Bare "roof" is absent on purpose ("Solar Permit - Roof Mount"), so are the discipline words
 *  a solar job files under (electrical, building). */
export const OTHER_WORK_PATTERNS: readonly RegExp[] = [
  /\bre-?roof(?:ing)?\b|\broofing\b/i,
  /\b(?:re-?)?siding\b/i,
  /\bmechanical\b|\bhvac\b|\bfurnace\b|\bheat\s+pump\b|\bair\s+condition(?:er|ing)\b/i,
  /\bplumbing\b|\bwater\s+heater\b|\bgas\s+(?:line|piping|appliance)s?\b/i,
  /\bsewer\b|\bseptic\b|\btanks?\b/i,
  /\bfenc(?:e|es|ing)\b/i,
  /\bdemolition\b/i,
  /\b(?:swimming\s+)?pools?\b|\bhot\s+tubs?\b|\bspas?\b/i,
  /\bfire\s+(?:sprinkler|alarm|suppression)s?\b|\bsprinklers?\b|\birrigation\b/i,
  /\bdecks?\b|\bpatio\b|\bsheds?\b|\bretaining\s+walls?\b|\bdriveways?\b|\bgrading\b/i,
  /\bfireplace\b|\bwood\s*stove\b|\bwindows?\b/i,
  /^signs?\b|\bsign\s+permit\b/i,
];
export function isOtherWorkOption(option: string | null | undefined): boolean {
  const t = clean(option);
  return !!t && t.length <= 120 && OTHER_WORK_PATTERNS.some((re) => re.test(t));
}

/** A question that asks WHICH KIND of application, permit or record is being made. The wording of
 *  the question, never of an option. Work type / type of work is deliberately absent: it is a detail
 *  of the application (new, alteration, addition), not the application. */
export const TYPE_QUESTION_PATTERNS: readonly RegExp[] = [
  /\b(?:what|which)\s+(?:type|kind|sort)\s+of\s+(?:an?\s+)?(?:applications?|permits?|records?)\b/i,
  /\b(?:type|kind)\s+of\s+(?:applications?|permits?|records?)\b/i,
  /\b(?:application|permit|record)\s+types?\b/i,
  /\bwhat\s+(?:would|do)\s+you\s+(?:like|want|need)\s+to\s+apply\s+for\b/i,
];

/** The stricter form a page HEADING must take before it decides for the controls under it (a
 *  heading's reading spills onto every control below it, so only a direct question counts). */
const TYPE_HEADING_QUESTION = /\b(?:what|which)\s+(?:type|kind|sort)\s+of\s+(?:an?\s+)?(?:applications?|permits?|records?)\b|\bwhat\s+(?:would|do)\s+you\s+(?:like|want|need)\s+to\s+apply\s+for\b/i;

const clean = (t: unknown): string => String(t ?? "").replace(/\s+/g, " ").trim();

/** Does this text ask which kind of application / permit / record it is? */
export function isTypeQuestion(text: string | null | undefined): boolean {
  const t = clean(text);
  return !!t && t.length <= 200 && TYPE_QUESTION_PATTERNS.some((re) => re.test(t));
}

/** The shape every caller hands in: a control as the learner or the replay reads it. */
export interface TypeChoiceControl {
  fieldType?: string;
  label?: string;
  group?: string;
  groupPrompt?: string;
  questions?: string[];
  section?: string;
  options?: string[];
}

/** The control's OWN questions: the extractor's, the group prompt, and a select's label. A radio or
 *  checkbox's label is its option word, never its question. */
function ownQuestions(c: TypeChoiceControl): string[] {
  const out = [...(c.questions ?? []), c.groupPrompt ?? ""];
  if (c.fieldType === "select") out.push(c.label ?? "");
  return out.map(clean).filter(Boolean);
}

/** The type question this control is read under, or "" when it is not part of a type choice.
 *  `sectionAllowed`: the control (or its whole group) has no question of its own, so the heading it
 *  sits under may speak for it, but only when that heading is a direct type question. */
export function typeQuestionOf(c: TypeChoiceControl, sectionAllowed = false): string {
  if (c.fieldType !== "checkbox" && c.fieldType !== "radio" && c.fieldType !== "select") return "";
  const own = ownQuestions(c);
  // A select's label, or any question the control is read under, that is not a type question
  // settles it: the control asks something else ("Owner or contractor?").
  const hit = own.find((q) => isTypeQuestion(q));
  if (hit) return hit;
  if (own.length || !sectionAllowed || c.fieldType === "select") return "";
  const s = clean(c.section);
  return s && s.length <= 200 && TYPE_HEADING_QUESTION.test(s) ? s : "";
}

/** A LINK OR BUTTON offered as a type (a list of links under "Which type of permit?"): the type
 *  question it is read under — its own, else a heading in the direct question form — or "". A bare
 *  way forward ("Next", "Continue", "Back") is never a type option. */
const BARE_NAVIGATION = /^(?:next|continue|back|previous|prev|cancel|save|save\s*(?:and|&)\s*continue|help|close|home|log\s*out|sign\s*out|start|begin|apply|submit|search)\W*$/i;
export function isBareNavigation(label: string | null | undefined): boolean {
  return BARE_NAVIGATION.test(clean(label));
}
export function typeQuestionOfLink(c: TypeChoiceControl): string {
  if (c.fieldType !== "button" && c.fieldType !== "other") return "";
  if (BARE_NAVIGATION.test(clean(c.label))) return "";
  const own = [...(c.questions ?? []), c.groupPrompt ?? ""].map(clean).filter(Boolean);
  const hit = own.find((q) => isTypeQuestion(q));
  if (hit) return hit;
  const s = clean(c.section);
  return s && s.length <= 200 && TYPE_HEADING_QUESTION.test(s) ? s : "";
}

/** Which of a choice's options a written value names: the option itself (any case), else the one
 *  option that contains it. "" when the value names none, or several. */
export function optionNamedBy(options: readonly string[], value: string): string {
  const n = (t: string): string => clean(t).toLowerCase();
  const v = n(value);
  if (!v) return "";
  const exact = options.filter((o) => n(o) === v);
  if (exact.length === 1) return exact[0];
  const within = options.filter((o) => n(o).includes(v));
  return within.length === 1 ? within[0] : "";
}

/** A select's placeholder ("Select…", "-- Choose --", "Please select") is not an option. */
export function isPlaceholderOption(o: string): boolean {
  const t = clean(o);
  return !t || /^[-–—\s]*(?:select|choose|please\s+(?:select|choose)|pick)\b[^]{0,40}$/i.test(t) || /^[-–—_.\s]+$/.test(t) || /^none$/i.test(t);
}

/** The options this choice offers that the matcher positively matches for the track. The matcher's
 *  first tier with a hit wins (a type naming the JOB outranks one naming the discipline), so the
 *  set is read over the whole list, never option by option. */
export function matchedTypeOptions(options: readonly string[], track: TypeChoiceTrack | readonly TypeChoiceTrack[], opts: { ownNames?: readonly string[] } = {}): string[] {
  // Several tracks (a run with no discipline): the options any of them names, each by its own tiers.
  if (typeof track !== "string") {
    const out: string[] = [];
    for (const t of track) for (const m of matchedTypeOptions(options, t, opts)) if (!out.includes(m)) out.push(m);
    return out;
  }
  const offered = options.map(clean).filter((o) => o && !isPlaceholderOption(o));
  const direct = [...new Set(permitTypeCandidates(offered, track, { ownNames: opts.ownNames }))];
  if (direct.length) return direct;
  // A UTILITY'S NAMES FOR THE SAME JOB ("Net Energy Metering", "NEM", "Distributed Generation") read
  // as the job word, through the same matcher and its exclusions ("NEM Rebate" stays refused). Only
  // when nothing matched directly, so the chooser's own tiers decide wherever they can.
  const asJob = new Map<string, string>();
  for (const o of offered) {
    const swapped = UTILITY_JOB_WORDS.reduce((t, re) => t.replace(re, "solar"), o);
    if (swapped !== o) asJob.set(swapped, o);
  }
  if (!asJob.size) return [];
  return [...new Set(permitTypeCandidates([...asJob.keys()], track, { ownNames: opts.ownNames }).map((s) => asJob.get(s) ?? s))];
}
const UTILITY_JOB_WORDS: readonly RegExp[] = [/\bnet\s+energy\s+meter(?:ing)?\b/gi, /\bnem\b/gi, /\bdistributed\s+generation\b/gi];

/** A list of bare answers (Yes / No / N/A) is a question's answer, never a list of application types,
 *  whatever heading it sits under. */
const POLARITY_OPTION = /^(?:yes|no|y|n|n\/?a|not\s+applicable|unknown|true|false|none|other)$/i;
export function isPolarityList(options: readonly string[]): boolean {
  const o = options.map(clean).filter(Boolean);
  return o.length > 0 && o.every((x) => POLARITY_OPTION.test(x));
}

/** One option on its own: does the matcher name it for this track? (The fallback for a control met
 *  without its list, e.g. a replay step or a control revealed after the page was read.) */
export function typeOptionMatches(option: string, track: TypeChoiceTrack | readonly TypeChoiceTrack[], opts: { ownNames?: readonly string[] } = {}): boolean {
  return matchedTypeOptions([option], track, opts).length === 1;
}

/** A replay that does not know the job's track (no permit type on the project, no discipline on the
 *  recipe) holds an option to EVERY track (ALL_TYPE_CHOICE_TRACKS): a solar, electrical or building
 *  type passes, and a re-roof or a fence permit is still refused. */
export function typeOptionMatchesSome(option: string, tracks: readonly TypeChoiceTrack[], opts: { ownNames?: readonly string[] } = {}): boolean {
  return tracks.some((t) => typeOptionMatches(option, t, opts));
}

/** A type choice on one page: its question, the options it offers, which of them match. */
export interface TypeChoiceGroup {
  question: string;
  kind: "checkable" | "select";
  /** The controls that make up the choice (indexes into the fields handed in). */
  members: number[];
  options: string[];
  matched: string[];
  /** At least one option names another kind of work (isOtherWorkOption): the positive evidence that
   *  this is a list of DIFFERENT applications. Without it the list is the planner's. */
  differentKinds: boolean;
}

/** Every type choice on a page. Radios group by their name; checkboxes (one name each, often) by
 *  the question they are read under; a select is its own group. A radio group whose FIRST member
 *  carries the question speaks for all of them (the extractor gives the question to one radio). */
export function typeChoiceGroupsOf(fields: readonly TypeChoiceControl[], track: TypeChoiceTrack | readonly TypeChoiceTrack[], opts: { ownNames?: readonly string[] } = {}): TypeChoiceGroup[] {
  const groups: TypeChoiceGroup[] = [];
  const byKey = new Map<string, TypeChoiceGroup>();
  // Radio groups first: one question for the whole group, from any member's own questions; the
  // heading may speak only when NO member has a question of its own.
  const radioGroups = new Map<string, number[]>();
  fields.forEach((f, i) => {
    if (f.fieldType === "radio" && clean(f.group)) {
      const k = clean(f.group);
      radioGroups.set(k, [...(radioGroups.get(k) ?? []), i]);
    }
  });
  const radioQuestion = new Map<string, string>();
  for (const [k, idx] of radioGroups) {
    const anyOwn = idx.some((i) => ownQuestions(fields[i]).length > 0);
    const q = idx.map((i) => typeQuestionOf(fields[i], false)).find(Boolean) ?? "";
    radioQuestion.set(k, q || (!anyOwn ? typeQuestionOf(fields[idx[0]], true) : ""));
  }
  fields.forEach((f, i) => {
    if (f.fieldType === "select") {
      const q = typeQuestionOf(f);
      if (!q) return;
      const options = (f.options ?? []).map(clean).filter((o) => o && !isPlaceholderOption(o));
      groups.push({ question: q, kind: "select", members: [i], options, matched: matchedTypeOptions(options, track, opts), differentKinds: options.some(isOtherWorkOption) });
      return;
    }
    if (f.fieldType !== "radio" && f.fieldType !== "checkbox") return;
    const rk = f.fieldType === "radio" ? clean(f.group) : "";
    // A checkbox needs a question of its own (a legend, a group label): a heading spills onto every
    // box under it, an "I agree" among them, and one box is not a group the way a radio name is.
    const q = rk ? radioQuestion.get(rk) ?? "" : typeQuestionOf(f, false);
    if (!q) return;
    const key = rk ? `radio:${rk}` : `${f.fieldType}:${q.toLowerCase()}`;
    let g = byKey.get(key);
    if (!g) {
      g = { question: q, kind: "checkable", members: [], options: [], matched: [], differentKinds: false };
      byKey.set(key, g);
      groups.push(g);
    }
    g.members.push(i);
    const label = clean(f.label);
    if (label && !g.options.includes(label)) g.options.push(label);
  });
  for (const g of groups) {
    if (g.kind !== "checkable") continue;
    g.matched = matchedTypeOptions(g.options, track, opts);
    g.differentKinds = g.options.some(isOtherWorkOption);
  }
  return groups.filter((g) => !isPolarityList(g.options));
}

/** THE STOP: a type choice that offers two or more options, names another kind of work among them
 *  and offers nothing this job's track(s) match. One option is not a choice of type; a match (or
 *  several: roof vs ground mount) is the planner's, through the fill door; a list that names no other
 *  kind of work (a class, level, action, size or review path) is the planner's, as before #373. */
export function typeChoiceStops(g: Pick<TypeChoiceGroup, "options" | "matched" | "differentKinds">): boolean {
  return g.options.length >= 2 && g.matched.length === 0 && g.differentKinds;
}

/** THE FILL DOOR on a pick of `option`: "" = allowed, else why it is refused. With the choice read
 *  (`group`): only a list of different applications holds its picks to the matched options. Without
 *  it (a lone control met later, a link under a type question): only an option that itself names
 *  another kind of work, and that no track matches, is refused. */
export function typeChoicePickRefusal(group: Pick<TypeChoiceGroup, "options" | "matched" | "differentKinds"> | null, option: string, tracks: readonly TypeChoiceTrack[], opts: { ownNames?: readonly string[] } = {}): string {
  const opt = clean(option);
  if (group) {
    if (!group.differentKinds) return "";
    // `option` is the option the pick names ("" when a written value names none, or several).
    return opt && group.matched.includes(opt) ? "" : "not a matched option of a list of different applications";
  }
  return storedTypePickRefused(opt, tracks, opts) ? "names another kind of work" : "";
}

/** THE REPLAY'S RULE for a stored pick (and a lone pick at learn): refused only when the option
 *  itself names another kind of work and no track matches it. A stored "Level 2", "Residential" or
 *  "Alteration" under "Application Type" replays as recorded. */
export function storedTypePickRefused(option: string, tracks: readonly TypeChoiceTrack[], opts: { ownNames?: readonly string[] } = {}): boolean {
  const opt = clean(option);
  if (!opt || isPolarityList([opt]) || !isOtherWorkOption(opt)) return false;
  return !typeOptionMatches(opt, tracks, opts);
}

/** Sentences on the page that send this kind of application somewhere else: a plan-submittal or
 *  plan-review process, email, mail, in person, the permit counter. The first one is quoted in the
 *  stop so the operator sees where the portal says to go. "" when the page names no other process. */
export const OTHER_PROCESS_PATTERNS: readonly RegExp[] = [
  /\bplan\s+(?:review|submittals?|submissions?)\b/i,
  /\b(?:digital|electronic|online)\s+plan\b/i,
  /\be-?mail(?:ed)?\s+(?:to|us|your|the)\b|\bby\s+e-?mail\b/i,
  /\bin\s+person\b|\b(?:permit|service|front)\s+counter\b|\bat\s+the\s+counter\b/i,
  /\bby\s+mail\b|\bmail\s+(?:it|them|your|the)\b/i,
  /\bcannot\s+be\s+(?:applied|submitted|requested)\s+(?:for\s+)?(?:on|through|via|online)\b/i,
];
export function otherProcessSentence(bodyText: string | null | undefined, around: readonly string[] = []): string {
  // A page's text runs the question and its options straight into the paragraph after them (the
  // learner's body text is one collapsed line), so each of `around` (the question, the options) is
  // a sentence break; then lines, then sentences.
  let text = String(bodyText ?? "");
  const aroundClean = [...around].map(clean).filter((x) => x.length >= 3);
  // Where the question sits (the first of `around`), so a footer's "in person" or a payment note's
  // "by mail" loses to the sentence beside the list when several match.
  const qText = aroundClean[0] ?? "";
  for (const a of [...aroundClean].sort((x, y) => y.length - x.length)) {
    text = text.split(a).join(a === qText ? "\n\u0000\n" : "\n");
  }
  const lines = text.split(/\n+/);
  const sentences: Array<{ s: string; at: number }> = [];
  let qAt = -1;
  for (const line of lines) {
    if (line === "\u0000") { if (qAt < 0) qAt = sentences.length; continue; }
    // Only real sentences count toward the distance (the gaps between split-out options are empty).
    for (const s of clean(line).split(/(?<=[.!?])\s+/)) if (s) sentences.push({ s, at: sentences.length });
  }
  const hits = sentences.filter(({ s }) => s.length >= 12 && s.length <= 300 && OTHER_PROCESS_PATTERNS.some((re) => re.test(s)));
  if (!hits.length) return "";
  if (qAt < 0) return hits[0].s.trim();
  // Nearest to the question; a tie goes to the one after it (the list's own paragraph).
  const dist = (at: number): number => (at >= qAt ? at - qAt : qAt - at + 0.5);
  return hits.reduce((best, h) => (dist(h.at) < dist(best.at) ? h : best)).s.trim();
}

/** The stop's reason, named: "this portal does not offer a <track> application online". */
const an = (word: string): string => (/^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`);
export function typeNotOfferedReason(track: TypeChoiceTrack | readonly TypeChoiceTrack[]): string {
  return `this portal does not offer ${an(typeof track === "string" ? track : typeChoiceTracksName(track))} application online`;
}

/** The stop's whole message: the reason, the question, the options it offered, the page's own
 *  pointer elsewhere when it gave one, and what was (not) done. */
export function typeNotOfferedMessage(args: { track: TypeChoiceTrack | readonly TypeChoiceTrack[]; question: string; options: readonly string[]; elsewhere: string; page: number }): string {
  const offered = args.options.slice(0, 12).map((o) => `"${o.slice(0, 60)}"`).join(", ");
  const said = args.elsewhere ? ` The page says: "${args.elsewhere.slice(0, 240)}"` : "";
  return `Stopped on page ${args.page}: ${typeNotOfferedReason(args.track)}. The page asks "${args.question.slice(0, 120)}" and offers ${offered || "nothing"}, and none of them is ${an(typeof args.track === "string" ? args.track : typeChoiceTracksName(args.track))} application.${said} Nothing was selected, the page was not advanced, and no type step was recorded. A person decides how this job is filed here; the steps before this page were recorded.`;
}
