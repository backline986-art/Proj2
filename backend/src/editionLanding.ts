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
//   - the quote names the edition's YEAR bound to THAT code (editionQuoteNames): the year nearest a
//     mention of the code is the edition's own, so "2024 International Building Code ... 2023 National
//     Electrical Code" never lands NEC 2024;
//   - the page is about THIS jurisdiction (editionSourceFitsJurisdiction): the adopting jurisdiction's
//     own host (the state's own domain for a state row, the AHJ's own for an AHJ row), or the AHJ's
//     state's own domain with a quote that names the AHJ or states statewide applicability. Another
//     state's page, a federal adoption map, a neighbouring city's or county's page lands seeded;
//   - a quote that names a date still in the future on the read day lands the edition only with that
//     date as its effective date (the policy then waits for it).
// A date (effectiveDate / mandatoryDate) lands official only with an official edition whose quote
// names that very date.
//
// Pure: no DB, no network. The writer is codeProfiles.landResearchedEditions; the read side is
// officialEditionSourceOf (codeProfiles.mapRow stamps it on each entry, per row, so a state row's
// cite never lifts an AHJ's entry and a cite that no longer names its entry is ignored).
import type { CodeEdition, CodeFamily, CodeFamilyAdoptionModel } from "../../shared/src/types";
import { landingTierFor, quoteText, sourceHostOf } from "../../shared/src/officialSource";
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
export function editionQuoteNames(quote: string, entry: Pick<CodeEdition, "code" | "edition"> & Partial<Pick<CodeEdition, "family" | "basedOn" | "title">>): boolean {
  const q = quoteText(quote);
  const year = editionYearOf(entry.edition);
  if (!q || !year) return false;
  // A year inside a stated date ("January 1, 2023") or a record number ("Ordinance 2020-15") is not an
  // edition year: it never stands in for the edition beside a code named with no year of its own.
  const spans = datesWithSpans(q);
  const years = [...q.matchAll(/(?<!\d)((?:19|20)\d{2})(?!\d)/g)]
    .map((m) => ({ at: m.index ?? 0, end: (m.index ?? 0) + m[1].length, y: m[1] }))
    .filter((y) => !spans.some((s) => y.at >= s.at && y.end <= s.end))
    .filter((y) => !/^[-/]\d/.test(q.slice(y.end)) && !/(?:ordinance|resolution|order|bill|no\.?|number|#)\s*$/i.test(q.slice(Math.max(0, y.at - 16), y.at)))
    .map((y) => ({ ...y, marked: /^\s*(?:edition|ed\.)(?![A-Za-z])/i.test(q.slice(y.end)) }));
  if (!years.length) return false;
  const distance = (y: { at: number; end: number }, m: { at: number; end: number }) => (y.end <= m.at ? m.at - y.end : Math.max(0, y.at - m.end));
  const strong = new Set<string>();
  let weak = false;
  for (const m of codeMentions(q, entry)) {
    const attached = years.filter((y) => (y.end <= m.at && /^\s*(?:edition\s+(?:of\s+)?(?:the\s+)?)?$/i.test(q.slice(y.end, m.at)))
      || (y.at >= m.end && /^\s*(?:[-:,(]\s*)?$/.test(q.slice(m.end, y.at))));
    if (attached.length) { for (const y of attached) strong.add(y.y); continue; }
    const nearest = (ys: typeof years) => ys.map((y) => ({ d: distance(y, m), y: y.y })).filter((x) => x.d <= 120).sort((a, b) => a.d - b.d)[0];
    const marked = nearest(years.filter((y) => y.marked));
    if (marked) { strong.add(marked.y); continue; }
    if (nearest(years)?.y === year) weak = true;
  }
  if (strong.size) return strong.size === 1 && strong.has(year);
  return weak;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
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
export function editionSourceFitsJurisdiction(sourceUrl: string, quote: string, j: EditionJurisdiction): { fits: boolean; reason: string } {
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
    if (quoteNamesAhj(quote, ahj)) return { fits: true, reason: `${host} is ${stateName}'s own domain and the quote names ${ahj}` };
    const statewideFamily = j.familyModel === "statewide_uniform" || j.familyModel === "statewide_minimum_local_amend";
    if (statewideFamily && STATEWIDE.test(quoteText(quote))) return { fits: true, reason: `${host} is ${stateName}'s own domain and the quote states statewide applicability` };
    return { fits: false, reason: `${host} is the state's domain, and the quote names neither ${ahj} nor statewide applicability` };
  }
  return { fits: false, reason: `${host} is not ${ahj}'s own domain or ${stateName || "its state"}'s` };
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
  if (quote && !editionQuoteNames(quote, entry)) reasons.push(`the quote does not name ${entry.code} ${entry.edition} (its year bound to the code)`);
  const fit = editionSourceFitsJurisdiction(sourceUrl, quote, j);
  if (!fit.fits) reasons.push(fit.reason);
  // A FUTURE DATE ON THE PAGE: "will adopt ... effective <date>" lands only with that date as the
  // edition's effective date, so the policy waits for it.
  const readDay = str(page?.fetchedAt).slice(0, 10);
  const future = readDay ? datesInQuote(quote).filter((d) => d > readDay) : [];
  const eff = /^\d{4}-\d{2}-\d{2}/.test(str(entry.effectiveDate)) ? str(entry.effectiveDate).slice(0, 10) : "";
  if (future.length && !future.includes(eff)) reasons.push(`the page names a future date (${future.join(", ")}), and the edition does not carry it as its effective date`);
  if (/\b(?:will|shall)\s+(?:be\s+)?(?:adopt|take\s+effect|become\s+effective)|\bproposed\b|\bupcoming\b/i.test(quote) && !eff) reasons.push("the quote announces a future adoption, and no effective date is recorded for it");
  if (reasons.length || !family) {
    return { tier: "seeded", host: land.host, fetchedAt: str(page?.fetchedAt), reasons, effectiveDate: false, mandatoryDate: false, citations: [] };
  }
  const fetchedAt = str(page!.fetchedAt);
  const base = { sourceUrl: sourceUrl.slice(0, 500), kind: "edition_research" as const, quote: quote.slice(0, 300), at: fetchedAt, tier: "official" as const, fetchedAt };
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

type RowCitation = { field?: string; sourceUrl: string; quote?: string; tier?: "official"; fetchedAt?: string; kind?: string };

/**
 * READ SIDE: the official citation on THIS row that backs THIS entry, or null. The newest
 * edition-research citation for the entry's family must be official, from the entry's own source
 * page, and its quote must still name the entry's code and year; a date counts only when its own
 * official citation names that day. A cite left over after an import replaced the entry, or one for
 * another edition of the family (a phase-in's other row), does not back it.
 */
export function officialEditionSourceOf(citations: readonly RowCitation[] | undefined, entry: CodeEdition): EditionOfficialSource | null {
  const family = codeFamilyOf(entry);
  if (!family) return null;
  const mine = (field: string) => (citations ?? []).filter((c) => c && c.kind === "edition_research" && c.field === field
    && c.tier === "official" && /^\d{4}-\d{2}-\d{2}T/.test(str(c.fetchedAt)) && sourceHostOf(c.sourceUrl)
    && str(c.sourceUrl) === str(entry.sourceUrl).slice(0, 500));
  const edition = mine(editionField(family)).filter((c) => editionQuoteNames(str(c.quote), entry)).pop();
  if (!edition) return null;
  const dateBacked = (which: "effectiveDate" | "mandatoryDate") => {
    const day = str(entry[which]).slice(0, 10);
    return !!day && mine(editionDateField(family, which)).some((c) => quoteNamesDate(str(c.quote), day) && editionQuoteNames(str(c.quote), entry));
  };
  return { host: sourceHostOf(edition.sourceUrl), sourceUrl: edition.sourceUrl, fetchedAt: str(edition.fetchedAt), effectiveDate: dateBacked("effectiveDate"), mandatoryDate: dateBacked("mandatoryDate") };
}
