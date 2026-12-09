// ---------------------------------------------------------------------------
// IS THIS TEXT THE JOB'S ADDRESS? — the one address reading, shared (pdx-address).
//
// Moved here unchanged from portal-bot (draftCreated's street vocabulary and site key, typeaheadMatch's
// suggestion verdict) so the proof of progress (shared/src/infoPagePass.ts) asks the SAME question the
// learner's and the replay's type-ahead pick asks: a lookup that holds the job's address is judged by
// the rule that picked it, never by a second, looser reading. portal-bot re-exports every name from
// its old module, so no caller changed.
//
// Pure (no browser, no Node APIs).
// ---------------------------------------------------------------------------

const formKey = (s: string): string => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// Exported (#575) so the typeahead matcher reads a street with the same vocabulary.
export const DIRECTIONAL = /^(?:n|s|e|w|ne|nw|se|sw|north|south|east|west|northeast|northwest|southeast|southwest)$/;
export const SUFFIXES: Readonly<Record<string, string>> = {
  st: "st", street: "st", ave: "ave", av: "ave", avenue: "ave", rd: "rd", road: "rd", dr: "dr", drive: "dr", ln: "ln", lane: "ln",
  ct: "ct", court: "ct", cir: "cir", circle: "cir", blvd: "blvd", boulevard: "blvd", way: "way", pl: "pl", place: "pl", ter: "ter",
  terrace: "ter", trl: "trl", trail: "trl", pkwy: "pkwy", parkway: "pkwy", hwy: "hwy", highway: "hwy", loop: "loop", sq: "sq",
  square: "sq", aly: "aly", alley: "aly", cv: "cv", cove: "cv", pt: "pt", point: "pt", run: "run", row: "row", walk: "walk", path: "path",
};
/** A STREET WORD, CANONICAL: a street-type word and its abbreviation are one word WHEREVER they stand
 *  ("Highway 101" is "HWY 101"; "Hwy 20" is "HIGHWAY 20") — siteKey keeps a type word that LEADS the
 *  name as a street word, so two spellings of it read as two streets. The table is SUFFIXES above,
 *  which holds every pair of the repo's USPS table (backend/data/usps-street-abbreviations.json —
 *  pinned by addressRowByJobAddress.test). Any other word is itself: a number or a letter after the
 *  type ("HWY 10", "HWY 101A") is still another street. */
export const streetWordCanon = (w: string): string => SUFFIXES[w] ?? w;
// Exported (#236) so addressParse reads a unit designator and a state code with the same vocabulary.
export const UNIT_WORD = /^(?:unit|apt|apartment|ste|suite|bldg|building|lot|space|spc|trlr|rm|room|fl|floor|no|num|number)$/;
export const STATE =/^(?:al|ak|az|ar|ca|co|ct|de|fl|ga|hi|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy|dc)$/;
const ZIP = /^\d{5}$/;
const zip5 = (s: string): string => { const m = String(s || "").match(/\b(\d{5})(?:-\d{4})?\b/); return m ? m[1] : ""; };

/** The parts of a site a list row can be held against. "1234 N Example St Unit B, Lynden, WA 98264"
 *  → house "1234", words ["example"], suffix "st", unit "b", city "lynden", zip "98264". Ordinals
 *  are street words ("1st" ≠ "3rd"); directionals are not (the row may abbreviate them); the suffix
 *  is kept apart, canonical, and compared only when both sides carry one. The street line is the
 *  first comma segment of the address, so a suffix-less street ("1234 Broadway, Lynden, WA 98264")
 *  never absorbs its city, state and ZIP into the words; without a comma, the words stop at a
 *  state code, a ZIP, a unit word or the given city. A unit is read after a unit word or a "#";
 *  a single letter right after the suffix ("1234 Main St B") counts only on the project's own
 *  address (`strict` off): on a list row a bare letter or number after the street is an initial,
 *  a date, a size or a fee column, not a unit. `after` is what the row says past the street line. */
export interface SiteKey {
  house: string; words: string[]; suffix: string; unit: string; city: string; zip: string; after: string[];
  /** #575 — the street's directionals, canonical ("n", "sw"), in the order written: those inside the
   *  street line, and one right after its suffix ("Main St NW"), read without being consumed (`after`
   *  and the unit stay what they were). rowFit never reads it — a draft row may abbreviate them — but
   *  a typeahead's address suggestion (typeaheadMatch) is never picked when its directional is not
   *  the project's ("123 S Example Dr" for "123 W Example Dr"). */
  dirs: string[];
}
export const DIRECTION_CANON: Readonly<Record<string, string>> = { north: "n", south: "s", east: "e", west: "w", northeast: "ne", northwest: "nw", southeast: "se", southwest: "sw" };
export function siteKey(site: { street?: string; city?: string; zip?: string }, strict = false): SiteKey | null {
  const raw = String(site.street ?? "");
  const city = formKey(String(site.city ?? "")).split(" ")[0] || "";
  const line = raw.includes(",") ? raw.slice(0, raw.indexOf(",")) : raw;
  const toks = formKey(line.replace(/#/g, " unit ")).split(" ").filter(Boolean);
  const houseAt = toks.findIndex((w) => /^\d+[a-z]?$/.test(w));
  if (houseAt < 0) return null;
  const words: string[] = []; let suffix = ""; let unit = ""; let i = houseAt + 1;
  const dirs: string[] = [];
  for (; i < toks.length; i++) {
    const w = toks[i];
    if (UNIT_WORD.test(w)) { unit = toks[i + 1] ?? ""; i += 2; break; }
    if (ZIP.test(w) || STATE.test(w) || (city && w === city)) break;
    if (SUFFIXES[w] && words.length) {
      suffix = SUFFIXES[w]; i += 1;
      const n = toks[i] ?? "";
      if (UNIT_WORD.test(n)) { unit = toks[i + 1] ?? ""; i += 2; }
      else if (!strict && /^[a-z]$/.test(n) && !DIRECTIONAL.test(n)) { unit = n; i += 1; }
      else if (DIRECTIONAL.test(n)) dirs.push(DIRECTION_CANON[n] ?? n);
      break;
    }
    if (DIRECTIONAL.test(w)) { dirs.push(DIRECTION_CANON[w] ?? w); continue; }
    words.push(w);
  }
  const after = toks.slice(i).concat(formKey(raw.slice(line.length)).split(" ").filter(Boolean));
  // A unit named after the city or ZIP ("… Lynden 98264 Unit B", "…, Apt 4"): still this site's unit.
  if (!unit) { const k = after.findIndex((w) => UNIT_WORD.test(w)); if (k >= 0) unit = after[k + 1] ?? ""; }
  const zip = zip5(String(site.zip ?? "")) || zip5(after.join(" ")) || "";
  const cityOut = city || (after.find((w) => /^[a-z]{3,}$/.test(w) && !STATE.test(w)) ?? "");
  return words.length ? { house: toks[houseAt], words, suffix, unit, city: cityOut, zip, after, dirs } : null;
}

/** Words a list row carries after an address that are never a city: statuses, actions, programs. */
const ROW_NOISE = /^(?:application|applications|draft|unsubmitted|submitted|complete|completed|started|select|edit|view|open|continue|begin|delete|resume|withdraw|interconnection|net|metering|nem|solar|pv|residential|commercial|program|status|modified|created|updated|last|date|customer|account|acct|meter|id|no|num|number|total|kw|kwh|the|and|for|of)$/;
const NOT_A_ZIP_AFTER = /^(?:account|acct|customer|meter|id|no|num|number|unit|apt|suite|ste|lot|space|spc|bldg|rm|fl)$/;

export type RowFit = "confirmed" | "unconfirmed" | "ambiguous" | "other";
/** How a list row fits the project's site. "other": a different house (a street word missing, a
 *  suffix or ZIP that disagrees, both sides naming different units). "confirmed": the same street
 *  line and the row names the project's city or ZIP. "unconfirmed": the same street line and the
 *  row names no city or ZIP. "ambiguous": the same street line but only one side names a unit, or
 *  the row names a city word that is not the project's — it may or may not be this site, so it is
 *  never claimed and always shown to a person.
 *  Only the address part of the row (from the house number on) is read: the record number's own
 *  digits ("NEM-90017") and the columns before it are not a ZIP or a unit. */
export function rowFit(row: string, key: SiteKey): { fit: RowFit; why: string } {
  const r = formKey(String(row || "").replace(/#/g, " unit "));
  const has = (t: string, s = r) => new RegExp(`(^| )${t}( |$)`).test(s);
  if (!has(key.house) || !key.words.every((w) => has(w))) return { fit: "other", why: "another street" };
  const addressPart = r.slice(r.search(new RegExp(`(^| )${key.house}( |$)`))).trim();
  const rowKey = siteKey({ street: addressPart, city: key.city }, true);
  if (!rowKey || !key.words.every((w) => rowKey.words.includes(w))) return { fit: "other", why: "another street" };
  if (key.suffix && rowKey.suffix && key.suffix !== rowKey.suffix) return { fit: "other", why: `the row's street is a ${rowKey.suffix}, not a ${key.suffix}` };
  const toks = addressPart.split(" ");
  const zips = toks.filter((w, k) => k > 0 && ZIP.test(w) && w !== rowKey.unit && !NOT_A_ZIP_AFTER.test(toks[k - 1]));
  if (key.zip && zips.length && !zips.includes(key.zip)) return { fit: "other", why: `the row's ZIP ${zips[0]} is not ${key.zip}` };
  if (key.unit && rowKey.unit && key.unit !== rowKey.unit) return { fit: "other", why: `the row is unit ${rowKey.unit}, not ${key.unit}` };
  if (Boolean(key.unit) !== Boolean(rowKey.unit)) return { fit: "ambiguous", why: key.unit ? `the project is unit ${key.unit} and the row names no unit` : `the row names unit ${rowKey.unit} and the project names none` };
  if (key.zip && zips.includes(key.zip)) return { fit: "confirmed", why: `the row carries ZIP ${key.zip}` };
  if (key.city && has(key.city, addressPart)) return { fit: "confirmed", why: `the row names ${key.city}` };
  const cityLike = rowKey.after.find((w) => /^[a-z]{3,}$/.test(w) && !STATE.test(w) && !DIRECTIONAL.test(w) && !ROW_NOISE.test(w) && !SUFFIXES[w] && !UNIT_WORD.test(w));
  if (key.city && cityLike) return { fit: "ambiguous", why: `the row says "${cityLike}" after the street, not ${key.city}` };
  return { fit: "unconfirmed", why: "the row names no city or ZIP" };
}

/** What to do with a list of suggestions. */
export type TypeaheadChoice =
  /** Exactly one suggestion is the job's: click it. */
  | { kind: "pick"; index: number; text: string; why: string }
  /** A near miss or several equal candidates: pick nothing; ask a person `question`. */
  | { kind: "ask"; question: string; candidates: string[]; why: string }
  /** Nothing offered is the job's (or nothing was offered). */
  | { kind: "none"; why: string };

/** The job's address, as the typeahead is judged against it. `city` / `zip` only when the value
 *  being typed IS the project's address (never a contractor's mailing address). */
export interface TypeaheadSite { street: string; city?: string; zip?: string; state?: string }

/** A list row that is the widget saying it has nothing, not a suggestion. */
const NOT_A_SUGGESTION = /^(?:no\s+(?:results?|matches|matching\b.*|suggestions?|records?|addresses|items?|data|options?)(?:\s+(?:were\s+)?found)?|nothing\s+found|not\s+found|searching|loading|please\s+wait|type\s+(?:to|at\s+least)\b.*|enter\s+at\s+least\b.*)\W*$/i;

/** THE PORTAL SAYING ITS SEARCH FOUND NOTHING (#139): "The search value did not match an address"
 *  (a CityView location search, after Enter), "No results match your search" (an iWorQ property
 *  and contractor search), "No results found", "Property Address not found." The ONE reading of
 *  those words: a list row that says it is not a suggestion, and the message a no-match stop quotes.
 *  Short text only — a paragraph that happens to contain "not found" is not the search answering. */
const NO_MATCH_SAID = /\b(?:no\s+(?:results?|matches|match(?:ing)?|suggestions?|records?|addresses|propert(?:y|ies)|locations?|parcels?|contractors?)\b(?:\s+(?:were\s+|was\s+)?found)?|did\s+not\s+match|does\s+not\s+match|didn'?t\s+match|(?:could|can)\s*not\s+(?:be\s+)?(?:find|found|locate|located)|not\s+found|nothing\s+found|0\s+results?)\b/i;

/** The portal's own no-match words, trimmed ("" when `raw` does not say that). */
export function noMatchSaid(raw: unknown): string {
  const t = String(raw ?? "").replace(/\s+/g, " ").trim();
  return t && t.length <= 200 && NO_MATCH_SAID.test(t) ? t : "";
}

/** One suggestion's words, trimmed; "" for a widget's own status row ("No results found",
 *  "No results match your search"). */
export function suggestionText(raw: unknown): string {
  const t = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!t || NOT_A_SUGGESTION.test(t)) return "";
  // A status row that is a no-match sentence and names no house number is not an address.
  if (noMatchSaid(t) && !/\d/.test(t)) return "";
  // …nor is one that OPENS with the no-match words, even when it echoes the query back (widget
  // corpus: a select-replacement's "No results match 4821 W Example Dr, …" was read as the job's
  // address and clicked). An address never begins "No results" / "No matches" / "Nothing found".
  if (noMatchSaid(t) && /^(?:no\s+(?:results?|matches|match(?:ing)?|suggestions?|records?|addresses|propert(?:y|ies)|locations?|parcels?)\b|nothing\s+found\b|0\s+results?\b)/i.test(t)) return "";
  return t.slice(0, 200);
}

/** THE JOB'S ADDRESS AS ONE LINE (#139): "street, city, ST zip" from the parts the project holds —
 *  what a person types into a location search, and what a CityView search took (the owner, by hand,
 *  2026-11-11: "718 NE 8th St, Bend, OR 97701" + Enter selected the location; the street-name core
 *  "718 NE 8th" was "did not match"). "" without a street line. */
export function oneLineAddress(site: TypeaheadSite): string {
  const street = streetLineOf(site.street);
  if (!street) return "";
  const tail = [String(site.state ?? "").trim(), String(site.zip ?? "").trim()].filter(Boolean).join(" ");
  return [street, String(site.city ?? "").trim(), tail].filter(Boolean).join(", ");
}

export const streetLineOf = (street: string): string => String(street ?? "").split(",")[0].replace(/\s+/g, " ").trim();
const dirsWord = (dirs: string[]): string => (dirs.length ? dirs.join(" ").toUpperCase() : "none");
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The part of a suggestion from the job's house number on ("Parcel 12-34 | 123 W Example Dr" →
 *  "123 W Example Dr"), so a parcel id or a label in front of the address is not read as its house
 *  number. The whole text when the house number is not in it. */
function addressPart(text: string, house: string): string {
  const m = new RegExp(`(^|[^0-9a-z])(${escapeRe(house)})([^0-9a-z]|$)`, "i").exec(text);
  return (m ? text.slice(m.index + m[1].length) : text).replace(PARCEL_TAIL, "");
}

/** A PARCEL / ACCOUNT ID AFTER THE ADDRESS is a label, not a place (live City of Tigard, Esri
 *  search, 2026-11-12: "13125 SW HALL BLVD Parcel: 2S102DA00401" read "parcel" as the city and was
 *  asked about instead of picked). The label word, then an id that carries a digit, at the end. A
 *  street that merely starts with such a word ("Pin Oak Dr", "Parcel Rd") has no digit id after it
 *  and is kept. */
const PARCEL_TAIL = /[\s,;|(-]+(?:parcel|apn|pin|tax\s*lot|tax\s*id|tlid|property\s*id|acct|account)\b\.?\s*(?:#|no\.?|number|id)?\s*[:#]?\s*(?=[A-Z0-9.-]*\d)[A-Z0-9.-]+\)?\s*$/i;

// A STATE CODE THAT IS ALSO A STREET WORD. siteKey stops a street at a state code before it asks
// whether the token is a suffix or a directional, so "Quillfeather CT" reads as Connecticut (no
// suffix, which then matches ANY suffix — a Court for a Drive), "123 NE Example St" and
// "123 Mt Example Rd" read as Nebraska / Montana right after the house number (no street at all).
// Right after the house number (and a directional) neither can be a state, so they are spelled out
// before keying; a trailing CT is compared below as the suffix it is in that position.
export const keyable = (s: string): string => String(s ?? "")
  .replace(/^(\s*\d+[A-Za-z]?\s+)NE\b\.?/i, "$1Northeast")
  .replace(/^(\s*\d+[A-Za-z]?\s+(?:(?:[NSEW]|N[EW]|S[EW]|North|South|East|West|Northeast|Northwest|Southeast|Southwest)\.?\s+)?)Mt\b\.?/i, "$1Mount");

/** The suffix written right after the street words (from the house number on), canonical; "" when
 *  that token is not a suffix. "ct" there is Court — after the street words it is not a state. */
function suffixAfterWords(text: string, key: SiteKey): string {
  const toks = String(text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ");
  let i = toks.indexOf(key.house);
  if (i < 0) return "";
  i++;
  let w = 0;
  while (i < toks.length && w < key.words.length) {
    if (toks[i] === key.words[w]) { w++; i++; continue; }
    if (w === 0 && DIRECTIONAL.test(toks[i])) { i++; continue; }
    return "";
  }
  if (w < key.words.length) return "";
  const t = toks[i] ?? "";
  return SUFFIXES[t] ?? (t === "ct" ? "ct" : "");
}

type Verdict = { kind: "exact" } | { kind: "near"; why: string } | { kind: "other" };

/** THE STREET LINE of one text against the job's key: "other" (another house number, other street
 *  words, another suffix where both write one), "dirs" (the same line under another directional), or
 *  "same". fitSuggestion's street half, and the whole of sameStreetLine. */
function streetLineCompare(text: string, key: SiteKey, city: string, projectStreet: string): { verdict: "other" | "dirs" | "same"; part: string; rk: SiteKey | null } {
  const part = keyable(addressPart(text, key.house));
  const rk = siteKey({ street: part, city }, true);
  if (!rk || rk.house !== key.house) return { verdict: "other", part, rk };
  // THE STREET NAME EXACTLY: rowFit only asks that the project's words appear in the row, so
  // "Example" would also fit "Example Ridge". A suggestion is picked on the same words in order.
  // A type word that leads the name is compared canonically (streetWordCanon): "Highway" is "HWY".
  if (rk.words.map(streetWordCanon).join(" ") !== key.words.map(streetWordCanon).join(" ")) return { verdict: "other", part, rk };
  // ...AND THE SAME SUFFIX when both write one (Court is not Drive), read where it is written.
  const ownSuffix = suffixAfterWords(keyable(streetLineOf(projectStreet)), key);
  const theirSuffix = suffixAfterWords(part, rk);
  if (ownSuffix && theirSuffix && ownSuffix !== theirSuffix) return { verdict: "other", part, rk };
  return { verdict: rk.dirs.join(" ") !== key.dirs.join(" ") ? "dirs" : "same", part, rk };
}

// ── A LETTERED STREET: "100 D Ave" IS `100 AVE "D"` ─────────────────────────────────────────────
//
// Production replay, 2026-11-27 (a one-letter avenue on a statewide Accela portal): the job's street
// was written name-then-type ("<number> D Ave") and the portal's own record type-then-name with the
// letter quoted (`<number> AVE "D"`). siteKey reads street words in order, so the job's own row read
// as another street and was rejected, while a row of ANOTHER agency's version, written the job's way,
// was the only one left to pick. And a one-letter name that is also a compass letter ("E Ave") was
// keyed as a DIRECTION on a street called "Ave", which a bare "AVE" row — or the neighbouring
// lettered avenue under a grid that drops directionals — could then match.
//
// So a street whose NAME is one letter is read on its own, on both sides, before the word rule: the
// house number, the letter and the type, in either order, quotes and case ignored. When a street type
// stands beside it, a single letter is the street's name, never its direction. Another letter is
// another street — never a near miss, never picked.
export interface LetteredStreet {
  house: string;
  /** The street's one-letter name, lowercase. */
  letter: string;
  /** Its type, canonical ("ave"). */
  suffix: string;
  /** Directionals written around the pair, canonical ("n", "sw"), in order. */
  dirs: string[];
}

/** `text` read as a lettered street — "100 D Ave", "100 N E St", `100 AVE "D"`, "100 Avenue D" — or
 *  null when its street line is not exactly that: [directional] letter+type (either order)
 *  [directional], then nothing, a unit, or the place (the given city, a state code, a ZIP). Only the
 *  part before the first comma is read. Anything else after the pair ("100 D St Louis Rd") is a
 *  longer street name, so it is not a lettered street. */
export function letteredStreet(text: string | null | undefined, opts: { city?: string | null; row?: boolean } = {}): LetteredStreet | null {
  const raw = String(text ?? "");
  const line = raw.includes(",") ? raw.slice(0, raw.indexOf(",")) : raw;
  const toks = formKey(line.replace(/#/g, " unit ")).split(" ").filter(Boolean);
  const houseAt = toks.findIndex((w) => /^\d+[a-z]?$/.test(w));
  if (houseAt < 0) return null;
  const rest = toks.slice(houseAt + 1);
  const city = formKey(String(opts.city ?? "")).split(" ")[0] || "";
  const pairAt = (k: number): { letter: string; suffix: string } | null => {
    const a = rest[k] ?? "";
    const b = rest[k + 1] ?? "";
    if (/^[a-z]$/.test(a) && SUFFIXES[b]) return { letter: a, suffix: SUFFIXES[b] };
    if (SUFFIXES[a] && /^[a-z]$/.test(b)) return { letter: b, suffix: SUFFIXES[a] };
    return null;
  };
  // A leading directional when a whole pair still follows it ("N D Ave", "N Ave D"); otherwise the
  // first token is the pair's own ("E Ave": the letter is the name).
  const dirs: string[] = [];
  let at = 0;
  let pair = DIRECTIONAL.test(rest[0] ?? "") ? pairAt(1) : null;
  if (pair) { dirs.push(DIRECTION_CANON[rest[0]] ?? rest[0]); at = 1; }
  else pair = pairAt(0);
  if (!pair) return null;
  let next = at + 2;
  if (DIRECTIONAL.test(rest[next] ?? "")) { dirs.push(DIRECTION_CANON[rest[next]] ?? rest[next]); next++; }
  const ends = (w: string): boolean => UNIT_WORD.test(w) || ZIP.test(w) || STATE.test(w) || Boolean(city && w === city);
  const tail = rest[next] ?? "";
  if (tail && !ends(tail)) {
    // ON A LIST ROW (`row`) the cells can run on with no comma: a description or the portal's own
    // place word may follow the pair ("100 D AVE COUNTY APPLICATIONS TESTVILLE …", "100 D AVE
    // RURALAREA OR 00001"). Words are let through UP TO THE PLACE (a ZIP, a state code, the city, a
    // unit) — but never another street type, another single letter or a number ("100 D ST LOUIS RD"
    // is a longer street name), and never when the street line ends first: a word the portal kept
    // inside the line ("100 D AVE EXTENSION, TESTVILLE") is part of the street's name.
    if (!opts.row) return null;
    let k = next;
    for (; k < rest.length && !ends(rest[k]); k++) {
      if (SUFFIXES[rest[k]] || /^[a-z]$/.test(rest[k]) || /\d/.test(rest[k])) return null;
    }
    if (k >= rest.length) return null;
  }
  return { house: toks[houseAt], letter: pair.letter, suffix: pair.suffix, dirs };
}

/** The lettered-street half of the street-line rule: a row against a job whose street is lettered.
 *  The same house, the same letter, the same type; "dirs" when both write a directional and they
 *  differ. A row that is not itself a lettered street is another street. */
function letteredStreetVerdict(text: string, own: LetteredStreet, city: string): "other" | "dirs" | "same" {
  const theirs = letteredStreet(addressPart(text, own.house), { city, row: true });
  if (!theirs || theirs.house !== own.house || theirs.letter !== own.letter || theirs.suffix !== own.suffix) return "other";
  if (own.dirs.length && theirs.dirs.length && own.dirs.join(" ") !== theirs.dirs.join(" ")) return "dirs";
  return "same";
}

/**
 * IS THIS ROW ON THE JOB'S STREET LINE? — the street half of the suggestion rule, for a results grid
 * whose rows carry jurisdiction / owner / status columns the city and unit checks were never written
 * for: the same house number, the same street words in order (not "Example Ridge Dr" for "Example
 * Dr"), the same directional(s) where BOTH write one (not "123 S" for "123 W"), the same suffix where
 * both write one. "dirs" names that near miss so a caller can say it. A row that writes NO directional
 * for a job that has one (or the reverse) is not a conflict here: grids routinely drop it ("33 BROADWAY
 * AVE … CITY APPLICATIONS" for "33 N Broadway Ave", accelaStep1Lookups), and the grid's city / ZIP
 * rule still applies. null when the job's street has no house number and street name to compare (the
 * caller keeps its own rule).
 *
 * A LETTERED job street ("100 D Ave") is judged by letteredStreet above, on both sides: `100 AVE "D"`
 * is its line; `100 AVE "E"`, a bare "100 AVE" and "100 D St" are not.
 */
export function streetLineVerdict(text: string, street: string | null | undefined, city?: string | null): "other" | "dirs" | "same" | null {
  const lettered = letteredStreet(streetLineOf(String(street ?? "")));
  const key = siteKey({ street: keyable(String(street ?? "")), city: String(city ?? "") });
  if (lettered) {
    const v = letteredStreetVerdict(String(text ?? ""), lettered, String(city ?? ""));
    if (v !== "other" || !DIRECTIONAL.test(lettered.letter) || lettered.dirs.length || !key) return v;
    // A COMPASS LETTER MAY BE SPELLED OUT ON THE PORTAL ("100 E Ave" kept as "100 EAST AVE"): the old
    // reading stands only where the row itself WRITES that direction. A bare "100 AVE" (a grid that
    // drops directionals would have passed it) and "100 W AVE" are not this job's line.
    const spelled = streetLineCompare(String(text ?? ""), key, String(city ?? ""), String(street ?? ""));
    return spelled.verdict === "same" && spelled.rk?.dirs.length ? "same" : "other";
  }
  if (!key) return null;
  const line = streetLineCompare(String(text ?? ""), key, String(city ?? ""), String(street ?? ""));
  if (line.verdict === "dirs" && !(line.rk?.dirs.length && key.dirs.length)) return "same";
  return line.verdict;
}

/** How one suggestion fits the job's site key. */
function fitSuggestion(text: string, key: SiteKey, city: string, projectStreet: string): Verdict {
  const line = streetLineCompare(text, key, city, projectStreet);
  if (line.verdict === "other" || !line.rk) return { kind: "other" };
  const { part, rk } = line;
  const fit = rowFit(part, key);
  const reasons: string[] = [];
  if (fit.fit === "other") {
    // A unit that disagrees is the same building, another door: a person says which. A suffix
    // (Ct vs Dr) or a ZIP that disagrees is another address.
    if (/^the row is unit\b/.test(fit.why)) reasons.push(fit.why.replace(/^the row/, "the suggestion"));
    else return { kind: "other" };
  } else if (fit.fit === "ambiguous") {
    reasons.push(fit.why.replace(/\bthe row\b/g, "the suggestion"));
  }
  if (rk.dirs.join(" ") !== key.dirs.join(" ")) {
    reasons.push(`the street direction differs: ${dirsWord(rk.dirs)} on the portal, ${dirsWord(key.dirs)} on the project`);
  }
  return reasons.length ? { kind: "near", why: reasons.join("; ") } : { kind: "exact" };
}

/**
 * THE ADDRESS PREDICATE: which of `suggestions` (in the widget's order) is the job's address.
 * Exactly one exact suggestion → pick it (near misses beside it are other doors of the same street,
 * not doubt about this one). Several exact → ask. None exact and one or more near → ask, naming
 * them. Nothing near → none.
 */
export function chooseAddressSuggestion(suggestions: unknown[], site: TypeaheadSite): TypeaheadChoice {
  const street = streetLineOf(site.street);
  const key = siteKey({ street: keyable(String(site.street ?? "")), city: site.city, zip: site.zip });
  if (!key) return { kind: "none", why: `the project's address ("${street}") has no house number and street name to match a suggestion against` };
  const city = String(site.city ?? "");
  const texts = (Array.isArray(suggestions) ? suggestions : []).map(suggestionText);
  const exact: Array<{ index: number; text: string }> = [];
  const near: Array<{ index: number; text: string; why: string }> = [];
  for (let index = 0; index < texts.length; index++) {
    const text = texts[index];
    if (!text) continue;
    const v = fitSuggestion(text, key, city, String(site.street ?? ""));
    if (v.kind === "exact") exact.push({ index, text });
    else if (v.kind === "near") near.push({ index, text, why: v.why });
  }
  const offered = texts.filter(Boolean);
  if (exact.length === 1) {
    return { kind: "pick", index: exact[0].index, text: exact[0].text, why: `"${exact[0].text}" is the project's address (house number, street, direction${key.unit ? ", unit" : ""}${key.city || key.zip ? " and city/ZIP where shown" : ""})` };
  }
  if (exact.length > 1) {
    const list = exact.slice(0, 5).map((e) => `"${e.text}"`).join(" | ");
    return {
      kind: "ask",
      candidates: exact.map((e) => e.text),
      why: `${exact.length} suggestions read as the project's address equally well`,
      question: `The portal's address list shows ${exact.length} entries that each match the project's address "${street}": ${list}. Which one is this job's?`,
    };
  }
  if (near.length === 1) {
    const n = near[0];
    return {
      kind: "ask",
      candidates: [n.text],
      why: n.why,
      question: `The portal's address list shows "${n.text}"; the project says "${street}" (${n.why}). Use the portal's?`,
    };
  }
  if (near.length > 1) {
    const list = near.slice(0, 5).map((n) => `"${n.text}"`).join(" | ");
    return {
      kind: "ask",
      candidates: near.map((n) => n.text),
      why: `${near.length} suggestions are close to the project's address and none is exact`,
      question: `The portal's address list shows ${near.length} addresses close to the project's "${street}" but none exactly: ${list}. Which one, if any, is this job's?`,
    };
  }
  return {
    kind: "none",
    why: offered.length
      ? `none of the ${offered.length} suggestion(s) is the project's address "${street}" (offered: ${offered.slice(0, 5).map((t) => `"${t}"`).join(" | ")})`
      : "the box offered no suggestions",
  };
}

/**
 * DOES THIS ONE TEXT READ AS THE JOB'S ADDRESS? — what a lookup holds (its visible selection, or the
 * selected option of the native <select> it renders), judged by the very rule that picks a suggestion
 * (chooseAddressSuggestion over that one text): the same house number, the same street words in
 * order, the same directional(s), no unit disagreement, the job's city / ZIP wherever the text shows
 * one; case, punctuation and street suffixes (St / Street, Ave / Avenue) normalized. A near miss (a
 * directional, a unit, another city) is NOT the job's address — it is a question for a person, so a
 * caller that needs a yes reads it as no. Empty or unreadable is no.
 */
export function readsAsJobAddress(text: unknown, site: TypeaheadSite | null | undefined): boolean {
  if (!site || typeof site !== "object" || !String(site.street ?? "").trim()) return false;
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!t) return false;
  return chooseAddressSuggestion([t], site).kind === "pick";
}
