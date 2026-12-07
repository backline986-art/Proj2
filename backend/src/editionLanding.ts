// AN ADOPTED CODE EDITION READ ON THE JURISDICTION'S OWN OFFICIAL PAGE LANDS OFFICIAL (#510 S6, #591).
//
// The owner's ruling (2026-12-03, "research lands official"): an adopted code edition, and its
// effective and mandatory dates, read on an official page land OFFICIAL automatically under rule 3,
// so the check policy (checkPolicy.ts R6) can hold on them. Rule 3 is unchanged: "official" is never
// "verified by" anyone, it never overwrites a person-verified row (a differing read is the existing
// edition proposal for a person), and it never decides where a filing goes or whether one is sent.
//
// An edition lands official only when ALL of these hold:
//   - #683's one landing function passes (shared/src/officialSource.landingTierFor): an official host,
//     a fetched-at time, and the quote found in the bytes THIS process retrieved from that page;
//   - the quote AFFIRMS the adoption of the edition (editionQuoteAffirms, the one predicate, write and
//     read side): it names the edition's YEAR bound to THAT code (editionQuoteNames: "2024 International
//     Building Code ... 2023 National Electrical Code" never lands NEC 2024), and the sentence that
//     names it does not say it is not adopted, repealed, superseded, no longer in effect, under
//     consideration, a draft or proposed;
//   - the page is about THIS jurisdiction (editionSourceFitsJurisdiction): the adopting jurisdiction's
//     own host (the state's own domain for a state row, the AHJ's own for an AHJ row), or the AHJ's
//     state's own domain with a quote that names the AHJ, or states statewide applicability, in the
//     sentence or list item that names the edition. Another state's page, a federal adoption map, a
//     neighbouring city's or county's page lands seeded;
//   - a quote that names a date still in the future on the read day lands the edition only with that
//     date as its effective date (the policy then waits for it).
// A date (effectiveDate / mandatoryDate) lands official only with an official edition whose quote
// names that very date.
//
// Pure: no DB, no network. The writer is codeProfiles.landResearchedEditions; the read side is
// officialEditionSourceOf (codeProfiles.mapRow stamps it on each entry, per row, so a state row's
// cite never lifts an AHJ's entry and a cite that no longer names its entry is ignored), and a merge
// keeps exactly the citations that back the entries it keeps (editionCitationsFor).
import type { CodeEdition, CodeFamily, CodeFamilyAdoptionModel } from "../../shared/src/types";
import { isGovernmentHost, isOfficialSourceHost, landingTierFor, quoteText, sourceHostOf } from "../../shared/src/officialSource";
import { codeFamilyOf, modelBaseOf } from "./codeFamilies";
import { isAgencyOwnDomain, isAgencyOwnUrl, STATE_NAMES, stateCodeOfLabel } from "./permitPlatformCatalog";
import { registrableDomain } from "../../shared/src/registrableDomain";

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v)).trim();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The citation field an edition (and its dates) lands under. */
export const editionField = (family: CodeFamily): string => `adoptedCodes.${family}`;
export const editionDateField = (family: CodeFamily, which: "effectiveDate" | "mandatoryDate"): string => `adoptedCodes.${family}.${which}`;

/** The four-digit year of an edition ("2023", "2021 with amendments"); "" when it names none. */
export function editionYearOf(edition: unknown): string {
  return /(?<!\d)((?:19|20)\d{2})(?!\d)/.exec(str(edition))?.[1] ?? "";
}

/** The full names a model code goes by on an adoption page. */
const MODEL_NAMES: Readonly<Record<string, string[]>> = {
  NEC: ["National Electrical Code", "National Electric Code", "NFPA 70", "NFPA-70"],
  IRC: ["International Residential Code"], IBC: ["International Building Code"], IEBC: ["International Existing Building Code"],
  IFC: ["International Fire Code"], IECC: ["International Energy Conservation Code"], IMC: ["International Mechanical Code"],
  IPC: ["International Plumbing Code"], IFGC: ["International Fuel Gas Code"], UPC: ["Uniform Plumbing Code"], UMC: ["Uniform Mechanical Code"],
  NFPA1: ["NFPA 1", "NFPA-1"], NFPA101: ["NFPA 101", "NFPA-101", "Life Safety Code"], NSPC: ["National Standard Plumbing Code"],
};

/** "<Family> Code" as a page names it ("Residential Code" in "the 2021 ... Residential Code"). */
const FAMILY_PHRASE: Readonly<Record<CodeFamily, RegExp>> = {
  residential: /\bResidential\s+Code\b/i,
  building: /\bBuilding\s+Code\b/i,
  electrical: /\bElectric(?:al)?\s+Code\b/i,
  fire: /\bFire\s+(?:Prevention\s+)?Code\b/i,
  energy: /\bEnergy\s+(?:Conservation\s+)?Code\b/i,
  mechanical: /\bMechanical\s+Code\b/i,
  plumbing: /\bPlumbing\s+Code\b/i,
};

/** Every place the quote names this entry's code: its own token ("NEC", "OESC"), its model code's full
 *  name, its title, or its family's "<Family> Code" phrase. Spans of each mention; a mention inside a
 *  longer one, or inside ANOTHER model code's name ("Building Code" in "International Existing Building
 *  Code"), is dropped. */
function codeMentions(q: string, entry: Pick<CodeEdition, "code"> & Partial<Pick<CodeEdition, "family" | "basedOn" | "title">>): Array<{ at: number; end: number }> {
  const spansOf = (re: RegExp) => [...q.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`))].map((m) => ({ at: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
  const nameRe = (name: string) => new RegExp(`(?<![A-Za-z0-9])${esc(name).replace(/\s+/g, "\\s+")}(?![A-Za-z0-9])`, "i");
  const out: Array<{ at: number; end: number }> = [];
  // The entry's own token: the first word of its code ("IBC (Montgomery County amendments)" -> IBC).
  const token = /^[A-Za-z][A-Za-z0-9-]*(?:\s+\d+)?/.exec(str(entry.code))?.[0] ?? "";
  if (token.replace(/[^A-Za-z]/g, "").length >= 2) out.push(...spansOf(new RegExp(`(?<![A-Za-z0-9])${esc(token)}(?![A-Za-z0-9])`, "i")));
  const model = modelBaseOf(entry);
  for (const name of model ? MODEL_NAMES[model] ?? [] : []) out.push(...spansOf(nameRe(name)));
  const title = str(entry.title);
  if (title.length >= 8) out.push(...spansOf(new RegExp(esc(title).replace(/\s+/g, "\\s+"), "i")));
  const family = codeFamilyOf(entry);
  if (family) out.push(...spansOf(FAMILY_PHRASE[family]));
  const others = Object.entries(MODEL_NAMES).filter(([m]) => m !== model).flatMap(([, names]) => names.flatMap((n) => spansOf(nameRe(n))));
  const inside = (a: { at: number; end: number }, b: { at: number; end: number }) => a !== b && b.at <= a.at && a.end <= b.end && (b.end - b.at) > (a.end - a.at);
  return out.filter((m) => !out.some((o) => inside(m, o)) && !others.some((o) => inside(m, o)))
    .filter((m, i, all) => all.findIndex((o) => o.at === m.at && o.end === m.end) === i);
}

/**
 * THE QUOTE NAMES THIS EDITION: the edition's year AND its code, bound together.
 *   1. A year ATTACHED to a mention of the code is that mention's edition: "2020 NEC", "the 2020
 *      edition of the NEC", "NEC 2020", "NFPA 70-2020", "NEC (2020)".
 *   2. Else the nearest year marked as an edition ("(2020 edition)") within 120 characters is.
 *   3. Else (no mention has either) the nearest year within 120 characters is, as before.
 * When any mention has an attached or edition-marked year, only those decide, and they must all be
 * one year: "adopted the NEC in 2023 (2020 edition)" names 2020, never 2023; "2023 NEC ... except
 * 2020 NEC 705.12 retained" names two editions of one code and lands neither. "2024 International
 * Building Code; 2023 National Electrical Code" names NEC 2023 and IBC 2024, never NEC 2024.
 */
export function editionQuoteNames(quote: string, entry: EditionNamed): boolean {
  return boundMentions(quoteText(quote), entry).length > 0;
}

type EditionNamed = Pick<CodeEdition, "code" | "edition"> & Partial<Pick<CodeEdition, "family" | "basedOn" | "title">>;
type Span = { at: number; end: number };

/** The mentions of the entry's code that carry its edition year, by editionQuoteNames' rule (spans in
 *  the collapsed quote `q`); none when the quote does not name the edition. */
function boundMentions(q: string, entry: EditionNamed): Span[] {
  const year = editionYearOf(entry.edition);
  if (!q || !year) return [];
  // A year inside a stated date ("January 1, 2023") or a record number ("Ordinance 2020-15") is not an
  // edition year: it never stands in for the edition beside a code named with no year of its own.
  const spans = datesWithSpans(q);
  const years = [...q.matchAll(/(?<!\d)((?:19|20)\d{2})(?!\d)/g)]
    .map((m) => ({ at: m.index ?? 0, end: (m.index ?? 0) + m[1].length, y: m[1] }))
    .filter((y) => !spans.some((s) => y.at >= s.at && y.end <= s.end))
    .filter((y) => !/^[-/]\d/.test(q.slice(y.end)) && !/(?:ordinance|resolution|order|bill|no\.?|number|#)\s*$/i.test(q.slice(Math.max(0, y.at - 16), y.at)))
    .map((y) => ({
      ...y,
      marked: /^\s*(?:edition|ed\.)(?![A-Za-z])/i.test(q.slice(y.end)),
      // "adopted the NEC in 2026", "since January 2024": a year that says WHEN, not which edition. It
      // never binds as the nearest year (an attached or edition-marked year still decides).
      when: /(?:\b(?:in|since|during|from|by|on|until|till|through|thru|after|before|as\s+of|effective|beginning|starting)|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?)\s*,?\s*$/i.test(q.slice(Math.max(0, y.at - 20), y.at)),
    }));
  if (!years.length) return [];
  const distance = (y: Span, m: Span) => (y.end <= m.at ? m.at - y.end : Math.max(0, y.at - m.end));
  const strong: Array<{ m: Span; y: string }> = [];
  const weak: Span[] = [];
  for (const m of codeMentions(q, entry)) {
    const attached = years.filter((y) => (y.end <= m.at && /^\s*(?:edition\s+(?:of\s+)?(?:the\s+)?)?$/i.test(q.slice(y.end, m.at)))
      || (y.at >= m.end && /^\s*(?:[-:,(]\s*)?$/.test(q.slice(m.end, y.at))));
    if (attached.length) { for (const y of attached) strong.push({ m, y: y.y }); continue; }
    const nearest = (ys: typeof years) => ys.map((y) => ({ d: distance(y, m), y: y.y })).filter((x) => x.d <= 120).sort((a, b) => a.d - b.d)[0];
    const marked = nearest(years.filter((y) => y.marked));
    if (marked) { strong.push({ m, y: marked.y }); continue; }
    if (nearest(years.filter((y) => !y.when))?.y === year) weak.push(m);
  }
  if (strong.length) {
    const named = new Set(strong.map((s) => s.y));
    return named.size === 1 && named.has(year) ? [...new Set(strong.map((s) => s.m))] : [];
  }
  return weak;
}

// ── DOES THE QUOTE AFFIRM THE ADOPTION? (review of #594) ───────────────────────────────────────────
//
// A quote can name the edition bound to its code and still say it is NOT in force: "The City has not
// adopted the 2023 National Electrical Code", "Council is considering adoption of the 2023 NEC", "the
// 2017 NEC was repealed", "a draft ordinance adopting the 2023 NEC". An official edition is what lets
// the check policy hold a job, so such a quote lands seeded. The words judged are the SENTENCE (or
// semicolon clause) that holds a bound mention of the edition; another code's sentence does not count.

/** Abbreviations whose period does not end a sentence ("Ordinance No. 12", "Jan. 1", "Mt. Vernon"). */
const ABBREVIATIONS = new Set(["no", "nos", "ord", "res", "sec", "secs", "art", "ch", "chap", "vol", "st", "mt", "ft", "pt", "inc", "co", "corp", "dept", "div", "govt", "twp", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec", "vs", "approx", "e.g", "i.e", "u.s"]);

/** Sentence spans of a text: a break at ".", ";", "!" or "?" followed by a space or the end, never
 *  after an abbreviation or an initial ("No.", "Jan.", "Mt.", "U.S.", "J."). */
function sentenceSpans(q: string): Span[] {
  const out: Span[] = [];
  let start = 0;
  for (const m of q.matchAll(/[.;!?]+(?=\s|$)/g)) {
    const at = m.index ?? 0;
    if (m[0][0] === ".") {
      const word = (/([A-Za-z][A-Za-z.]*)$/.exec(q.slice(Math.max(start, at - 12), at))?.[1] ?? "").toLowerCase();
      if (word.length === 1 || ABBREVIATIONS.has(word)) continue;
    }
    out.push({ at: start, end: at + m[0].length });
    start = at + m[0].length;
  }
  if (q.slice(start).trim()) out.push({ at: start, end: q.length });
  return out;
}

/** Wording that names a legal instrument or the earlier editions as what goes, while the sentence
 *  ADOPTS the edition: "repeals Ordinance 2019-4 and adopts the 2023 NEC", "supersedes all prior
 *  editions". Blanked before the not-in-force words are looked for. A repeal of an instrument with no
 *  adoption after it ("repeals Ordinance 2020-15, which adopted the 2020 NEC") is not blanked. */
const AFFIRMING_REPLACEMENT: readonly RegExp[] = [
  /\b(?:repeal|rescind|supersede|replace)(?:s|d|ed|ing)?(?:\s+and\s+replac(?:es|ed|ing))?\s+(?:the\s+)?(?:former\s+|prior\s+|previous\s+|existing\s+)?(?:ordinances?|resolutions?|chapters?|sections?|titles?|articles?)\b(?:\bno\.|[^.;]){0,80}?\band\s+(?:hereby\s+)?(?=adopt|enact)/gi,
  /\b(?:supersed|replac)(?:es|ing)\s+(?:all\s+|any\s+)?(?:prior|previous|earlier|older|former)\s+(?:editions?|versions?|codes?|adoptions?)\b/gi,
  // A PART of the code left out of an adoption ("Annex H is not adopted", "Sections 210.8 and 230.67
  // are not adopted"): an amendment, not a refusal of the edition.
  /\b(?:articles?|sections?|annex(?:es)?|appendix|appendices|chapters?|parts?|tables?)\s+[\w.()-]+(?:(?:\s*,\s*|\s+(?:and|or)\s+)[\w.()-]+)*\s+(?:is|are)\s+(?:hereby\s+)?not\s+(?:adopted|enforced|in\s+effect)\b/gi,
];

/** Wording that says an edition is not (or no longer, or not yet) in force, with what it says. */
const NOT_IN_FORCE: ReadonlyArray<{ re: RegExp; says: string }> = [
  { says: "it is not adopted or not in force", re: /\b(?:not|never)\s+(?:yet\s+)?(?:been\s+|be\s+)?(?:the\s+)?(?:currently\s+)?(?:adopt\w*|in\s+(?:effect|force)|effective|enforced?|appl(?:y|ies|ied|icable)|in\s+use|used|accepted|recogni[sz]ed)\b(?!\s+(?:until|before)\b)|\b(?:not|never)\b.{0,40}?\badopt\w*|n['’]t\s+(?:yet\s+)?(?:been\s+)?(?:adopt\w*|in\s+(?:effect|force)|enforced?|appl(?:y|ies|ied))\b|\b(?:has|have)\s+yet\s+to\b|\byet\s+to\s+be\b|\bdeclin\w*\s+to\s+adopt\b|\bfail\w*\s+to\s+(?:adopt|pass|approve)\b|\bvot\w*\s+(?:down|against)\b|\breject\w*\b/i },
  { says: "it is repealed, superseded or no longer in effect", re: /\brepeal\w*|\brescind\w*|\brevok\w*|\bsupersed\w*|\breplaced\s+by\b|\b(?:has|have|had)\s+been\s+replaced\b|\b(?:is|are|was|were)\s+(?:being\s+)?replaced\b|\bno\s+longer\b|\bexpired?\b|\bsunset\w*|\bwithdrawn\b|\bvoid(?:ed)?\b|\bobsolete\b|\bformerly\b|\bout\s+of\s+(?:effect|force)\b/i },
  { says: "it is under consideration, a draft or proposed", re: /\bconsider\w*|\bunder\s+(?:review|consideration|discussion|appeal)\b|\bpublic\s+(?:hearing|comment)\b|\bfirst\s+reading\b|\bpending\b|\bdraft\w*|\bpropos\w*|\btentative\w*|\bupcoming\b|\banticipat\w*|\bexpected\s+to\b|\b(?:plans?|planning|intends?|intending|seeks?|seeking|hopes?|hoping|aims?)\s+to\b|\b(?:will|shall|would|to)\s+be\s+adopted\b|\b(?:will|would|may|might|could|should|can)\s+(?:\w+\s+){0,2}(?:adopt|enforce|apply|begin|start)\w*|\bscheduled\b|\bawait\w*|\brecommend\w*|\bintroduc\w*|\bfirst\s+step\b|\bworking\s+toward|\bset\s+to\b|\bnext\s+year\b|\b(?:begin|start)\s+enforc\w*/i },
  // #594 review round 3: stalled, undone, past or hedged wording; a status cell that says no.
  { says: "its adoption is stalled, undone or set aside", re: /\bsuspend\w*|\bstay(?:ed|s)?\s+(?:by|pending)\b|\b(?:has|have|had|was|were|been)\s+stayed\b|\benjoin\w*|\bhalt\w*|\bpaus\w*|\bpostpon\w*|\bdelay\w*|\bdefer\w*|\btabled\b|\bon\s+hold\b|\bveto\w*|\bstruck\s+down\b|\boverturn\w*|\binvalid\w*|\bannul\w*|\bnullif\w*|\bblocked\b|\bappeal\w*|\bin\s+error\b|\bstopped\b|\bceased?\b|\bopted\s+out\b|\bexempt\w*|\bskipp\w*|\binstead\s+of\b|\brather\s+than\b|\b(?:for\s+)?reference\s+only\b|\bfor\s+reference\b|\binformational\b/i },
  { says: "it applied before, not now", re: /\bpreviously\b|\bused\s+to\b|\bat\s+one\s+time\b|\bhistor(?:y|ic|ical)\b|\barchiv\w*|\bprior\s+to\b|\bbefore\s+(?:the\s+)?adopt\w*/i },
  { says: "a status cell says it is not adopted", re: /\b(?:adopted|enforced|in\s+(?:effect|force)|effective|status|current|in\s+use|applies|applicable)\s*[:=?]?\s*[-—–]?\s*(?:no|n\/?a|none|false|pending|tbd|not\b)\b|(?:^|[:=—–(]|\s-)\s*(?:no|n\/a|na|none|false|tbd)\s*[).;]?\s*$/i },
];
/** "until <year>" or "until <event>": the edition applied only up to then. A full date after it is
 *  judged by UNTIL_DATE with the read day; a year later than the read year says it is still in force. */
const UNTIL_WORD = /\b(?:until|till|through|thru)\b/gi;
/**
 * WORDING THAT AFFIRMS THE ADOPTION, PRESENT OR PAST (#594 review round 3: fail-closed). An edition lands
 * official only when the sentence that names it holds one of these: adopted / adopts / hereby adopt,
 * enforces / is enforced, is in effect / in force, became effective / took effect, is effective or
 * applicable, applies, governs, shall / must comply or conform, "currently adopted", effective <date>,
 * or "supersedes all prior editions". The noun "adoption", "adopting", "to adopt", "enforcing", a bare
 * past "enforced" / "applied" and "takes / goes into effect" are not here: everything else is seeded.
 */
const AFFIRMS = /\b(?:hereby\s+)?adopt(?:s|ed)\b|\benforces\b|\b(?:is|are|was|were|been|being|currently)\s+enforced\b|\bin\s+(?:effect|force)\b|\bbecame\s+effective\b|\btook\s+effect\b|\b(?:is|are)\s+(?:now\s+)?(?:effective|applicable|in\s+use)\b|\bapplies\b|\bgoverns\b|\b(?:shall|must)\s+(?:comply|conform|meet|be\s+(?:designed|installed|constructed|built|in\s+accordance))\b|\bsupersed(?:es|ing)\s+(?:all\s+|any\s+)?(?:prior|previous|earlier|older|former)\s+(?:editions?|versions?|codes?|adoptions?)\b/gi;
/** Anywhere in the sentence that names the edition, wording that takes an affirmation back or makes it
 *  conditional. Over-refusal is the safe side: such a sentence lands seeded for a person to read.
 *  #594 review round 4 adds three more: a date not yet set ("effective date to be determined", TBD,
 *  TBA), a scope limit ("for commercial projects only", solely, limited to), and someone else's
 *  adoption ("in effect in neighbouring / surrounding / other jurisdictions, cities or counties"). */
const SENTENCE_UNDONE = /\b(?:not|never|nor|neither)\b|n['’]t\b|\bno\b(?!\.?\s*\d)|\bfail(?:s|ed|ure)?\b|\b(?:if|unless|once|whether|should|upon|when|whenever|provided\s+that|providing\s+that|subject\s+to|contingent|conditional\w*|conditioned)\b|\bto\s+be\s+(?:determined|announced|decided|confirmed|set)\b|\bTB[ADC]\b|\b(?:only|solely|exclusively|limited\s+to|restricted\s+to)\b|\b(?:neighbou?ring|surrounding|nearby|adjacent|adjoining|other|another)\s+(?:\w+\s+)?(?:jurisdictions?|cit(?:y|ies)|count(?:y|ies)|municipalit(?:y|ies)|towns?|townships?|villages?|boroughs?|communities|community|states?|parishes|parish)\b/i;
/** "not effective until <date>": blanked only when that date is the edition's recorded effective date. */
const NOT_UNTIL = /\bnot\s+(?:be\s+)?(?:effective|in\s+(?:effect|force)|enforced)\s+(?:until|before)\b/gi;
/** "effective <full date>": affirming wording when the date is stated right after it. */
const EFFECTIVE_LEAD = /\beffective\s+(?:on\s+|as\s+of\s+|from\s+|beginning\s+)?$/i;
/** Wording before an affirming word in its clause that takes the affirmation back: a negation, a
 *  condition ("until it is adopted", "when the state adopts it"), a modal ("may be adopted"), or a past. */
const AFFIRM_UNDONE = /\bno\b(?!\.?\s*\d)|\b(?:not|never|nor|without|until|till|unless|if|once|when|whenever|whether|after|before|prior\s+to|upon|pending|previously|formerly|used\s+to|instead\s+of|rather\s+than)\b|n['’]t\b|\b(?:will|would|may|might|could|should|can)\b(?:\s+\w+){0,3}\s*$/i;
/** Wording that the adoption takes effect on a stated day: it affirms only with that day recorded as
 *  the edition's effective date (the policy then waits for it). */
const TAKES_EFFECT_ON = /\b(?:takes?|took|will\s+take)\s+effect\b|\bgo(?:es)?\s+into\s+effect\b|\bbecomes?\s+effective\b|\bwill\s+become\s+effective\b|\b(?:is|are|will\s+be)\s+effective\b|\bnot\s+(?:be\s+)?(?:effective|in\s+(?:effect|force)|enforced)\s+(?:until|before)\b/i;

/** The words of a sentence that affirm the adoption: an AFFIRMS hit no AFFIRM_UNDONE wording in its
 *  clause takes back, or "effective <full date>". "" when none does. */
function affirmingWords(raw: string): string {
  for (const m of raw.matchAll(AFFIRMS)) {
    const at = m.index ?? 0;
    const before = raw.slice(Math.max(0, at - 80), at);
    const clause = before.slice(Math.max(...[",", ":", ";", "(", "—", "–"].map((c) => before.lastIndexOf(c) + 1)));
    if (!AFFIRM_UNDONE.test(clause)) return m[0];
  }
  for (const d of datesWithSpans(raw)) {
    const before = raw.slice(0, d.at);
    if (EFFECTIVE_LEAD.test(before) && !AFFIRM_UNDONE.test(before.slice(Math.max(0, before.length - 60)).replace(EFFECTIVE_LEAD, ""))) return "effective";
  }
  return "";
}

/** The first not-in-force wording in `words` (already blanked of AFFIRMING_REPLACEMENT), or null. */
function notInForce(words: string): { says: string; hit: string } | null {
  for (const n of NOT_IN_FORCE) {
    const hit = n.re.exec(words);
    if (hit) return { says: n.says, hit: hit[0].trim() };
  }
  return null;
}
const blankAffirmingReplacements = (raw: string): string => AFFIRMING_REPLACEMENT.reduce((t, re) => t.replace(re, (w) => " ".repeat(w.length)), raw);
/** Wording that the adoption takes effect LATER: it affirms only with the effective date it names. */
const TAKES_EFFECT_LATER = /\b(?:will|shall|would)\s+(?:be\s+)?(?:take\s+effect|become\s+effective|go\s+into\s+effect|be\s+effective|be\s+enforced|apply)\b|\bnot\s+(?:be\s+)?(?:effective|in\s+(?:effect|force)|enforced)\s+(?:until|before)\b/i;
/** "in effect until <date>": a date already past on the read day says it is no longer in effect. */
const UNTIL_DATE = /\b(?:until|through|thru|expires?(?:\s+on)?|ending(?:\s+on)?|ends(?:\s+on)?)\s*$/i;

/**
 * THE QUOTE AFFIRMS THE ADOPTION OF THIS EDITION (the one predicate for it, write and read side): it
 * names the edition's year bound to its code (editionQuoteNames), and no sentence holding a bound
 * mention says the edition is not adopted, repealed, superseded, no longer in effect, under
 * consideration, a draft or proposed. Wording that it takes effect later affirms only with the entry's
 * effective date stated in that sentence. `asOf` (the read day) dates an "until <date>" already past.
 */
export function editionQuoteAffirms(quote: string, entry: EditionNamed & Partial<Pick<CodeEdition, "effectiveDate">>, asOf?: string): { affirms: boolean; reason: string } {
  const q = quoteText(quote);
  const label = `${str(entry.code)} ${str(entry.edition)}`.trim();
  const bound = boundMentions(q, entry);
  if (!bound.length) return { affirms: false, reason: `the quote does not name ${label} (its year bound to the code)` };
  const day = /^\d{4}-\d{2}-\d{2}/.test(str(asOf)) ? str(asOf).slice(0, 10) : "";
  const eff = /^\d{4}-\d{2}-\d{2}/.test(str(entry.effectiveDate)) ? str(entry.effectiveDate).slice(0, 10) : "";
  const all = sentenceSpans(q);
  const sentences = all.map((s, i) => ({ s, i })).filter(({ s }) => bound.some((m) => m.at >= s.at && m.at < s.end));
  for (const { s, i } of sentences) {
    // A BARE ITEM ("2023 NEC.", "Electrical: 2023 NEC.") takes its meaning from the line before it
    // ("The following codes have not been adopted. 2023 NEC.") and the one after it ("Code: 2023 NEC.
    // Status: Not adopted."): both are judged with it; only the one before can affirm it. A short
    // sentence with its own affirming wording ("The City adopted the 2023 NEC; ...") is not bare.
    const own = q.slice(s.at, s.end);
    const bare = wordCount(own) <= 6 && !affirmingWords(own);
    const from = bare && i > 0 ? all[i - 1].at : s.at;
    const to = bare && i + 1 < all.length ? all[i + 1].end : s.end;
    const raw = q.slice(from, to);
    const words = blankAffirmingReplacements(raw);
    const no = notInForce(words);
    if (no) return { affirms: false, reason: `the quote says ${label} is not in force: ${no.says} ("${no.hit}")` };
    if (TAKES_EFFECT_LATER.test(words) && !(eff && quoteNamesDate(raw, eff))) {
      return { affirms: false, reason: "the quote announces a future adoption, and no effective date it states is recorded for it" };
    }
    // "until <date>", "until 2025", "until the state adopts it": a stated end. A full date is judged with
    // the read day; a year with the read year (a later year is still in force); any other end refuses.
    if (day) {
      const ended = datesWithSpans(raw).find((d) => d.day < day && UNTIL_DATE.test(raw.slice(0, d.at)));
      if (ended) return { affirms: false, reason: `the quote says ${label} applied only until ${ended.day}: no longer in effect` };
    }
    for (const u of words.matchAll(UNTIL_WORD)) {
      const after = raw.slice((u.index ?? 0) + u[0].length);
      if (datesWithSpans(after).some((d) => !after.slice(0, d.at).trim())) continue; // a full date: judged just above
      const y = /^\s*((?:19|20)\d{2})(?![\d/-])/.exec(after)?.[1];
      if (y && day && y > day.slice(0, 4)) continue;
      if (!y && /^thr/i.test(u[0])) continue; // "through the portal", "adopted through Ordinance 12"
      return { affirms: false, reason: `the quote says ${label} applies only until ${y || "an event"} ("${u[0]}${after.slice(0, 30).trimEnd()}")` };
    }
    // A NEGATION, CONDITION OR QUESTION ANYWHERE in the sentence (#594 review round 3): "If approved by
    // voters, the City adopts...", "The motion that the City adopts ... failed", "in effect in Portland,
    // not in Harrowgate", "Has the City adopted...?". Only plain affirming wording lands official; a
    // stated "not effective until <date>" is blanked only when that date is the recorded effective date.
    const scan = eff && quoteNamesDate(raw, eff) ? words.replace(NOT_UNTIL, (w) => " ".repeat(w.length)) : words;
    const undone = SENTENCE_UNDONE.exec(scan) ?? /\?/.exec(scan);
    if (undone) return { affirms: false, reason: `the quote's sentence for ${label} carries a negation, condition or question ("${undone[0].trim()}"): only plain affirming wording lands official` };
    // FAIL-CLOSED (#594 review round 3): the sentence (with the line before a bare item) must AFFIRM
    // the adoption in present or past wording; a recorded effective date stated with "takes effect"
    // counts. Anything else is seeded.
    const affirm = affirmingWords(raw.slice(0, s.end - from)) || (eff && TAKES_EFFECT_ON.test(words) && quoteNamesDate(raw, eff) ? "effective" : "");
    if (!affirm) return { affirms: false, reason: `the quote does not say ${label} is adopted or in force (no present or past adoption wording in its sentence)` };
  }
  return { affirms: true, reason: "" };
}

/** A label, heading or note beside a sentence: at most this many words. */
const SHORT_WORDS = 8;
const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/**
 * THE PAGE AROUND THE QUOTE AFFIRMS THE ADOPTION (#594 review round 3, blocker 2). The quote is the
 * model's choice of words; what the page says is in its sentence. For EVERY place the quote sits on the
 * page (its text collapsed the way landingTierFor finds it), the full page sentence(s) holding it are
 * judged by editionQuoteAffirms (the one predicate), and the short label sentences next to it (a
 * heading such as "PROPOSED CODE CHANGES.", a note such as "Public hearing March 3.") and the nearest
 * heading line above it may not say it is not in force. A single line break never ends a sentence (a PDF
 * wraps "has not\nadopted"). Not found on the page = not affirmed. `context` is every judged sentence.
 */
export function editionPageAffirms(pageText: string, quote: string, entry: EditionNamed & Partial<Pick<CodeEdition, "effectiveDate">>, asOf?: string): { affirms: boolean; reason: string; context: string[] } {
  const lines = str(pageText).split(/\r?\n/).map(quoteText).filter(Boolean);
  const flat = lines.join(" ");
  const q = quoteText(quote);
  const label = `${str(entry.code)} ${str(entry.edition)}`.trim();
  const context: string[] = [];
  if (!q) return { affirms: false, reason: "the quote is empty", context };
  // Where each line starts in `flat`, to find the heading line above an occurrence.
  const lineAt: number[] = [];
  lines.reduce((at, l) => { lineAt.push(at); return at + l.length + 1; }, 0);
  const spans = sentenceSpans(flat);
  let found = 0;
  for (let at = flat.indexOf(q); at >= 0; at = flat.indexOf(q, at + 1)) {
    found++;
    const end = at + q.length;
    const first = spans.findIndex((s) => s.end > at);
    let last = first;
    while (last + 1 < spans.length && spans[last + 1].at < end) last++;
    if (first < 0) break;
    const sentence = flat.slice(spans[first].at, spans[last].end).trim();
    // A bare item takes the sentences beside it into the predicate (its bare-item rule).
    const bare = wordCount(sentence) <= 6 && !affirmingWords(sentence);
    const judged = flat.slice(spans[bare && first > 0 ? first - 1 : first].at, spans[bare && last + 1 < spans.length ? last + 1 : last].end).trim();
    context.push(judged);
    const own = editionQuoteAffirms(judged, entry, asOf);
    if (!own.affirms) return { affirms: false, reason: own.reason.replace(/^the quote /, "the page sentence holding the quote "), context };
    // Short label sentences beside it, and the nearest short heading line above it.
    const beside = [first - 1, last + 1].filter((i) => i >= 0 && i < spans.length).map((i) => flat.slice(spans[i].at, spans[i].end).trim()).filter((s) => wordCount(s) <= SHORT_WORDS);
    let li = lineAt.findIndex((l, k) => k + 1 === lineAt.length || lineAt[k + 1] > at);
    let heading = "";
    while (--li >= 0) {
      const l = lines[li];
      if (wordCount(l) <= SHORT_WORDS && !/[.;!?,]$/.test(l)) { heading = l; break; }
    }
    for (const s of [...beside, heading].filter(Boolean)) {
      const no = notInForce(blankAffirmingReplacements(s));
      if (no) { context.push(s); return { affirms: false, reason: `the page says ${label} is not in force beside the quote: ${no.says} ("${no.hit}" in "${s.slice(0, 80)}")`, context }; }
    }
  }
  if (!found) return { affirms: false, reason: "the quote's place on the page was not found", context };
  return { affirms: true, reason: "", context };
}

const MONTHS =["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const pad = (n: number) => String(n).padStart(2, "0");
const isoOf = (y: number, m: number, d: number): string => {
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 1900 && y <= 2100)) return "";
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : "";
};

/** Every full date a quote states, with where it sits: "2025-01-01", "1/1/2025", "January 1, 2025", "1 January 2025". */
function datesWithSpans(q: string): Array<{ day: string; at: number; end: number }> {
  const out: Array<{ day: string; at: number; end: number }> = [];
  const push = (m: RegExpMatchArray, d: string) => { if (d) out.push({ day: d, at: m.index ?? 0, end: (m.index ?? 0) + m[0].length }); };
  for (const m of q.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g)) push(m, isoOf(+m[1], +m[2], +m[3]));
  for (const m of q.matchAll(/(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4})(?![\d/])/g)) push(m, isoOf(+m[3], +m[1], +m[2]));
  const mon = `(${MONTHS.join("|")}|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\\.?`;
  const monthOf = (w: string) => MONTHS.findIndex((x) => x.startsWith(w.toLowerCase().replace(/\.$/, "").slice(0, 3))) + 1;
  for (const m of q.matchAll(new RegExp(`\\b${mon}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})(?!\\d)`, "gi"))) push(m, isoOf(+m[3], monthOf(m[1]), +m[2]));
  for (const m of q.matchAll(new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s+${mon}\\s+(\\d{4})(?!\\d)`, "gi"))) push(m, isoOf(+m[3], monthOf(m[2]), +m[1]));
  return out;
}

/** Every full date a quote states (ISO days). */
export function datesInQuote(quote: string): string[] {
  return [...new Set(datesWithSpans(quoteText(quote)).map((d) => d.day))];
}

/** The quote states this very day ("2025-01-01" is "January 1, 2025" on the page). */
export function quoteNamesDate(quote: string, isoDay: string | undefined): boolean {
  const d = /^\d{4}-\d{2}-\d{2}/.test(str(isoDay)) ? str(isoDay).slice(0, 10) : "";
  return !!d && datesInQuote(quote).includes(d);
}

const STATEWIDE = /\bstate[-\s]?wide\b|\bthroughout\s+the\s+state\b|\ball\s+(?:local\s+)?jurisdictions\b|\bevery\s+(?:local\s+)?jurisdiction\b|\bapplies\s+(?:state[-\s]?wide|in\s+all)\b/i;

export interface EditionJurisdiction {
  /** Two-letter state of the row. */
  state: string;
  /** "" = the state's own row. */
  ahj: string;
  /** How the state adopts this family (codeFamilies.familyAdoptionModel); undefined = not known. */
  familyModel?: CodeFamilyAdoptionModel;
  /** Hosts recorded as the AHJ's own (a person's verify, or a government page's vouch). */
  ownHosts?: readonly string[];
}

/** The quote names the AHJ by its distinctive name words ("Chandler", "Montgomery County"). */
function quoteNamesAhj(quote: string, ahj: string): boolean {
  const words = str(ahj).toLowerCase().replace(/^\s*(?:the\s+)?(?:city|town|county|village|borough|township)\s+of\s+/, "")
    .split(/[^a-z]+/).filter((w) => w.length >= 3 && !["city", "town", "county", "village", "borough", "township", "the", "and", "unknown"].includes(w));
  if (!words.length) return false;
  const q = quoteText(quote).toLowerCase();
  if (!words.every((w) => new RegExp(`(?<![a-z])${esc(w)}(?![a-z])`).test(q))) return false;
  // "Baltimore County" is not "Baltimore City": a type the AHJ's name carries must be in the quote too.
  const type = /\b(city|town|county|village|borough|township|parish)\b/i.exec(str(ahj))?.[1]?.toLowerCase();
  return !type || new RegExp(`\\b${type}\\b`, "i").test(q);
}

const bareHost = (h: string) => str(h).toLowerCase().replace(/\.$/, "").replace(/^www\./, "");

/** `host` is the recorded `own` host or a host under it; or the recorded host sits under `host` and
 *  `host` is a government root that is its own jurisdiction (permits.cityx.gov recorded, cityx.gov read).
 *  Never a shared suffix: <st>.us, <state>.gov and a hosting vendor's domain cover many jurisdictions. */
function hostIsUnder(host: string, own: string): boolean {
  const h = bareHost(host), o = bareHost(own);
  if (!h || !o || !o.includes(".")) return false;
  if (h === o || h.endsWith(`.${o}`)) return !isSharedSuffix(o);
  return o.endsWith(`.${h}`) && /\.(?:gov|mil|us)$/.test(h) && !isSharedSuffix(h) && registrableDomain(h) === h;
}

/** A suffix many jurisdictions share: <st>.us, state.<st>.us, and a state's own <state>.gov (utah.gov). */
function isSharedSuffix(h: string): boolean {
  const labels = bareHost(h).split(".");
  if (/^(?:state\.)?[a-z]{2}\.us$/.test(labels.join("."))) return true;
  return labels.length === 2 && /^(?:gov|mil)$/.test(labels[1]) && !!stateCodeOfLabel(labels[0]);
}

/**
 * A HOST NAMED FOR THE AHJ IS BOUND TO ITS STATE when the host itself says the state: a locality under
 * the state's .us (ci.<name>.tx.us) or the state's .gov (<name>.utah.gov), or a name label carrying the
 * state's letters or name next to the AHJ's ("<name>tx.gov", "<name>texas.gov", "tx<name>.org").
 */
function hostBoundToState(host: string, ahj: string, st: string): boolean {
  const h = bareHost(host);
  if (!h || !st) return false;
  const us = /\.([a-z]{2})\.us$/.exec(h);
  if (us) return us[1] === st;
  const reg = registrableDomain(h);
  const regLabels = reg.split(".");
  if (regLabels.length === 2 && /^(?:gov|mil)$/.test(regLabels[1]) && stateCodeOfLabel(regLabels[0])) return stateCodeOfLabel(regLabels[0]) === st && h.split(".").length > 2;
  const label = regLabels[0].replace(/-/g, "");
  for (const s of [st, (STATE_NAMES[st] ?? "").replace(/ /g, "")].filter(Boolean)) {
    if (label.length <= s.length) continue;
    if (label.endsWith(s) && isAgencyOwnDomain(`${label.slice(0, -s.length)}.gov`, [ahj], st)) return true;
    if (label.startsWith(s) && isAgencyOwnDomain(`${label.slice(s.length)}.gov`, [ahj], st)) return true;
  }
  return false;
}

/**
 * IS THIS PAGE ABOUT THE JURISDICTION WHOSE ROW THE EDITION LANDS ON? (design round 3, recheck 3)
 *   a state row:  the state's own government domain (isAgencyOwnUrl with the state's name);
 *   an AHJ row:   the AHJ's own domain (isAgencyOwnUrl: its name, and no other TYPE of jurisdiction —
 *                 baltimorecountymd.gov is not Baltimore City's), or a host recorded as the AHJ's own;
 *                 or the state's own domain when the quote names the AHJ, or states statewide
 *                 applicability for a family the state adopts for every jurisdiction.
 * Anything else (another state's domain, a federal adoption map, a neighbouring city) does not fit.
 */
export function editionSourceFitsJurisdiction(sourceUrl: string, quote: string, j: EditionJurisdiction, entry: EditionNamed): { fits: boolean; reason: string } {
  const host = sourceHostOf(sourceUrl);
  if (!host) return { fits: false, reason: "no http(s) source page" };
  const st = str(j.state).toLowerCase();
  const stateName = STATE_NAMES[st] ?? "";
  const stateOwn = !!stateName && isAgencyOwnUrl(sourceUrl, [stateName], st);
  const ahj = str(j.ahj);
  if (!ahj) return stateOwn ? { fits: true, reason: `${host} is ${stateName}'s own domain` } : { fits: false, reason: `${host} is not ${stateName || "the state"}'s own domain` };
  const named = isAgencyOwnUrl(sourceUrl, [ahj], st);
  // A host recorded as the AHJ's own: THAT host (or one under it), never its whole state's suffix —
  // ci.<neighbour>.tx.us and <neighbour>.utah.gov are other jurisdictions (review of #594). A state
  // agency's page recorded for the AHJ (a verified lookup pointing at a state board) still has to name
  // the AHJ or say statewide, below.
  if ((!stateOwn || named) && (j.ownHosts ?? []).some((h) => hostIsUnder(host, h))) return { fits: true, reason: `${host} is recorded as ${ahj}'s own domain` };
  // A domain NAMED for the AHJ counts only when it is bound to the AHJ's state: cityofportland.gov is
  // a Portland, but not which state's (review of #594). Unbound, it needs a recorded own host.
  if (named) {
    if (hostBoundToState(host, ahj, st)) return { fits: true, reason: `${host} is ${ahj}'s own domain` };
    if (!stateOwn) return { fits: false, reason: `${host} is named for ${ahj} but nothing in it binds it to ${stateName || "its state"} (a same-name place elsewhere shares the name), and it is not recorded as ${ahj}'s own` };
  }
  if (stateOwn) {
    // A state page often lists many places ("Mesa and Gilbert: 2023 NEC. Chandler: local."): the AHJ's
    // name, or the statewide words, must sit in the SAME sentence or list item as the edition it binds
    // (review of #594). A page's place names cannot be counted without a gazetteer, so this holds on
    // every state page; a statewide rule stated beside the edition still fits a statewide family.
    const items = itemsNamingEdition(quote, entry);
    if (items.some((s) => quoteNamesAhj(s, ahj))) return { fits: true, reason: `${host} is ${stateName}'s own domain and the quote names ${ahj} beside the edition` };
    const statewideFamily = j.familyModel === "statewide_uniform" || j.familyModel === "statewide_minimum_local_amend";
    if (statewideFamily && items.some((s) => STATEWIDE.test(s))) return { fits: true, reason: `${host} is ${stateName}'s own domain and the quote states statewide applicability beside the edition` };
    if (quoteNamesAhj(quote, ahj)) return { fits: false, reason: `${host} is the state's domain, and the quote names ${ahj}, but not in the sentence or list item that names the edition` };
    return { fits: false, reason: `${host} is the state's domain, and the quote names neither ${ahj} nor statewide applicability` };
  }
  return { fits: false, reason: `${host} is not ${ahj}'s own domain or ${stateName || "its state"}'s` };
}

/** The sentences and list items of a quote that name the entry's edition bound to its code: each line
 *  or bulleted item of the quote as given, split into sentences (sentenceSpans). */
function itemsNamingEdition(quote: string, entry: EditionNamed): string[] {
  return str(quote).split(/\r?\n|[•·▪◦]/).flatMap((line) => {
    const q = quoteText(line);
    return sentenceSpans(q).map((s) => q.slice(s.at, s.end));
  }).filter((s) => boundMentions(s, entry).length > 0);
}

/** What one edition's landing decided. `citations` are what the row stores (none when seeded). */
export interface EditionLanding {
  tier: "official" | "seeded";
  host: string;
  fetchedAt: string;
  reasons: string[];
  effectiveDate: boolean;
  mandatoryDate: boolean;
  citations: EditionCitation[];
}

export interface EditionCitation {
  label: string;
  sourceUrl: string;
  kind: "edition_research";
  field: string;
  quote: string;
  at: string;
  tier: "official";
  fetchedAt: string;
  /** The recorded own host (not a government host) that made the page official at landing: the read
   *  accepts a non-government host only on this record (editionCitationBacks). */
  authorityHost?: string;
}

/**
 * LAND ONE RESEARCHED EDITION: "official" (with its citations) or "seeded" with every reason. `page`
 * is what this process read from the entry's sourceUrl (absent = not read: a model's answer).
 */
export function landEdition(
  entry: CodeEdition,
  page: { text: string; fetchedAt: string } | undefined,
  j: EditionJurisdiction & { verifiedAuthorityHosts?: readonly string[] },
): EditionLanding {
  const sourceUrl = str(entry.sourceUrl);
  const quote = str(entry.quote);
  const family = codeFamilyOf(entry);
  const year = editionYearOf(entry.edition);
  const land = landingTierFor({
    sourceUrl, quote, value: year || str(entry.edition),
    ...(page ? { fetchedAt: page.fetchedAt, retrievedText: page.text } : {}),
    verifiedAuthorityHosts: j.verifiedAuthorityHosts ?? j.ownHosts ?? [],
  });
  const reasons = [...land.reasons];
  if (!family) reasons.push("the entry's code family is not known");
  const readDay = str(page?.fetchedAt).slice(0, 10);
  // The one predicate (editionQuoteAffirms): the quote names the edition bound to its code AND the
  // sentence that names it affirms the adoption (not "has not adopted", "repealed", "proposed"...).
  const affirms = quote ? editionQuoteAffirms(quote, entry, readDay) : { affirms: true, reason: "" };
  if (!affirms.affirms) reasons.push(affirms.reason);
  // ...and the PAGE around it says so too (#594 review round 3): the quote is the model's choice of
  // words; the sentence and the heading it sits in on the page are what the page says.
  const onPage = quote && page && affirms.affirms ? editionPageAffirms(page.text, quote, entry, readDay) : { affirms: true, reason: "", context: [] as string[] };
  if (!onPage.affirms && !land.reasons.some((r) => /not in the retrieved page/.test(r))) reasons.push(onPage.reason);
  const fit = editionSourceFitsJurisdiction(sourceUrl, quote, j, entry);
  if (!fit.fits) reasons.push(fit.reason);
  // A FUTURE DATE ON THE PAGE: "takes effect <date>" lands only with that date as the edition's
  // effective date, so the policy waits for it.
  const future = readDay ? [...new Set([quote, ...onPage.context].flatMap((t) => datesInQuote(t)))].filter((d) => d > readDay) : [];
  const eff = /^\d{4}-\d{2}-\d{2}/.test(str(entry.effectiveDate)) ? str(entry.effectiveDate).slice(0, 10) : "";
  if (future.length && !future.includes(eff)) reasons.push(`the page names a future date (${future.join(", ")}), and the edition does not carry it as its effective date`);
  if (reasons.length || !family) {
    return { tier: "seeded", host: land.host, fetchedAt: str(page?.fetchedAt), reasons, effectiveDate: false, mandatoryDate: false, citations: [] };
  }
  const fetchedAt = str(page!.fetchedAt);
  // A host that is official only because it is RECORDED as the authority's own (a city's .org) carries
  // that record on its citation, so the read can tell it from an arbitrary host (officialEditionSourceOf).
  const authorityHost = isGovernmentHost(land.host) ? "" : (j.verifiedAuthorityHosts ?? j.ownHosts ?? []).find((h) => isOfficialSourceHost(sourceUrl, [h])) ?? "";
  const base = { sourceUrl: sourceUrl.slice(0, 500), kind: "edition_research" as const, quote: quote.slice(0, 300), at: fetchedAt, tier: "official" as const, fetchedAt, ...(authorityHost ? { authorityHost } : {}) };
  const citations: EditionCitation[] = [{ ...base, label: `Adopted edition: ${entry.code} ${entry.edition}`, field: editionField(family) }];
  const effectiveDate = !!eff && quoteNamesDate(quote, eff);
  const mandatoryDate = quoteNamesDate(quote, entry.mandatoryDate);
  if (effectiveDate) citations.push({ ...base, label: `Effective date: ${entry.code} ${entry.edition} from ${eff}`, field: editionDateField(family, "effectiveDate") });
  if (mandatoryDate) citations.push({ ...base, label: `Mandatory date: ${entry.code} ${entry.edition} from ${str(entry.mandatoryDate).slice(0, 10)}`, field: editionDateField(family, "mandatoryDate") });
  return { tier: "official", host: land.host, fetchedAt, reasons: [], effectiveDate, mandatoryDate, citations };
}

/** The read-time stamp an entry carries when ITS OWN ROW holds an official citation for it. */
export interface EditionOfficialSource {
  host: string;
  sourceUrl: string;
  fetchedAt: string;
  /** The entry's effectiveDate / mandatoryDate is backed by an official citation naming that day. */
  effectiveDate: boolean;
  mandatoryDate: boolean;
}

type RowCitation = { field?: string; sourceUrl: string; quote?: string; tier?: "official"; fetchedAt?: string; kind?: string; authorityHost?: string };
type Backed = "edition" | "effectiveDate" | "mandatoryDate";

/**
 * DOES THIS STORED CITATION BACK THIS ENTRY (its edition, or that date)? An official edition-research
 * citation from the entry's own source page, fetched at a stated time, on an official host by the one
 * shared predicate (isOfficialSourceHost: a government host, or the host the landing recorded as the
 * authority's own: never an arbitrary host a stored citation names), whose quote affirms the entry's
 * adoption (editionQuoteAffirms, the landing's own predicate) and, for a date, states that day.
 */
export function editionCitationBacks(c: RowCitation | undefined, entry: CodeEdition, which: Backed = "edition"): boolean {
  const family = codeFamilyOf(entry);
  if (!c || !family || c.kind !== "edition_research" || c.tier !== "official") return false;
  if (c.field !== (which === "edition" ? editionField(family) : editionDateField(family, which))) return false;
  const fetchedAt = str(c.fetchedAt);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(fetchedAt) || !sourceHostOf(c.sourceUrl) || str(c.sourceUrl) !== str(entry.sourceUrl).slice(0, 500)) return false;
  const recorded = str(c.authorityHost);
  if (!isOfficialSourceHost(c.sourceUrl, recorded ? [recorded] : [])) return false;
  if (which !== "edition" && !quoteNamesDate(str(c.quote), str(entry[which]).slice(0, 10))) return false;
  return editionQuoteAffirms(str(c.quote), entry, fetchedAt).affirms;
}

/**
 * READ SIDE: the official citation on THIS row that backs THIS entry (editionCitationBacks; the newest
 * when several do), or null; a date counts only when its own official citation states that day. A cite
 * left over after an import replaced the entry, or one for another edition of the family (a phase-in's
 * other row), does not back it.
 */
export function officialEditionSourceOf(citations: readonly RowCitation[] | undefined, entry: CodeEdition): EditionOfficialSource | null {
  const backing = (which: Backed) => (citations ?? []).filter((c) => editionCitationBacks(c, entry, which));
  const edition = backing("edition").pop();
  if (!edition) return null;
  return { host: sourceHostOf(edition.sourceUrl), sourceUrl: edition.sourceUrl, fetchedAt: str(edition.fetchedAt), effectiveDate: backing("effectiveDate").length > 0, mandatoryDate: backing("mandatoryDate").length > 0 };
}

/**
 * EDITION CITATIONS FOLLOW THE ENTRIES ON THE ROW (#510 S6 with #578): of `pool` (oldest first), the
 * edition-research citations that back an entry in `entries`, the newest per entry and per edition /
 * date, in pool order. A merge that keeps, puts back or replaces entries keeps exactly these, so a held
 * entry put back brings its official citation with it and a replaced one's leaves with it.
 */
export function editionCitationsFor<T extends RowCitation>(pool: readonly T[], entries: readonly CodeEdition[]): T[] {
  const keep = new Set<T>();
  for (const e of entries) {
    for (const which of ["edition", "effectiveDate", "mandatoryDate"] as const) {
      const newest = pool.filter((c) => editionCitationBacks(c, e, which)).pop();
      if (newest) keep.add(newest);
    }
  }
  return pool.filter((c) => keep.has(c));
}
