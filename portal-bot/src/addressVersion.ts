// WHICH VERSION OF AN ADDRESS IS THIS PROJECT'S?
//
// Permit portals disambiguate a street address with a grid: the same house appears once per
// issuing jurisdiction ("City Applications", "COUNTY APPLICATIONS", "DEQ Applications"), each
// row a DIFFERENT parcel with its own owner of record, and the permit types on offer differ
// per row. Two ways to get this wrong, both unrecoverable once filed:
//
//   - pick the wrong jurisdiction and the permit type you need is not offered (live: DEQ
//     issues onsite/septic and nothing else, and the run sat on "No Building services were
//     returned for this address");
//   - pick a row for a different property entirely — the street search is loose enough that
//     "119 7th" returns Milton Freewater, Portland, Corvallis and Pendleton.
//
// So: rows for another city or ZIP are REJECTED outright, never merely ranked low. Among the
// versions of this property, order is a hint and never a filter, because the operator's rule
// is that a single record often carries BOTH disciplines.
//
// Lives outside any one adapter: the auto-learn engine is the first-line path for these
// portals (it outranks the hand-coded adapters), so the discipline has to be reachable from
// there too, and the generic engine must not import a portal adapter to get it.
//
// THE ISSUING AGENCY DECIDES THE ROW WHEN IT IS KNOWN (production 2026-09-27, City of Jefferson
// OR). CITY-for-structural / COUNTY-for-electrical is Coos Bay's convention — Coos Bay issues its
// own building permits. Jefferson's are issued by MARION COUNTY, so the convention would take the
// city's row for a structural filing: the wrong agency. The per-job lookup's issuing agency for the
// track (backend permitProcess.issuingAgencyFor) now decides; the convention applies only when the
// agency is unknown, is neither a city nor a county, names both, or names no row this grid offers
// — and in every one of those cases the preference SAYS so (`note`), rather than silently
// reverting. No row is ever "matched" to an agency its own text does not name: the county row
// counts as Marion County's only because it reads "COUNTY APPLICATIONS … MARION …".
//
// ONE predicate for every door that clicks a row: the learner (autoLearnAdapter
// chooseProjectAddressRow, siteIdentity.issuingAgency), the replay (recipeAdapter
// pickAddressVersionLive, fieldValues.issuingAgency), the hand-coded Oregon adapter, and the
// backend's decision to lend a recipe across agencies (recipeReplayBinding imports issuingAgencyRow).

import { streetLineVerdict } from "../../shared/src/addressMatch";

export interface AddressVersion {
  index: number;
  text: string;
  score: number;
  ownerHit: boolean;
  /** "county" / "city" when the row carries that jurisdiction marker, else "". */
  kind: "county" | "city" | "";
  /** The row names the issuing agency (its kind AND its place). */
  agencyHit: boolean;
  /** The version label(s) the row carries, upper-case ("COUNTY", "DEQ"); [] for a row with none. */
  labels: string[];
}

/** Who and where the project is, for choosing between versions of an address. Not fill data. */
export interface SiteIdentity {
  city?: string;
  zip?: string;
  homeownerName?: string;
  isElectrical?: boolean;
  /** The agency the per-job lookup says issues THIS track's permit ("Marion County"). */
  issuingAgency?: string | null;
}

/** The issuing agency, read as the jurisdiction row it files under. */
export interface AgencyRow {
  /** "county" / "city"; "" when the name is empty, is neither, or names both (ambiguous). */
  kind: "county" | "city" | "";
  /** The place the agency is named for, upper-case ("MARION", "COOS BAY"); "" when kind is "". */
  place: string;
  /** Names BOTH a city and a county ("City of Jefferson / Marion County") — never guessed between. */
  ambiguous: boolean;
}

export interface AddressRowPreference {
  /** What decided the +2: the issuing agency, or the discipline convention. */
  basis: "agency" | "discipline";
  /** An issuing agency was supplied and no row of this property names it. */
  agencyUnmatched: boolean;
  /** ...and the top-ranked row is positively ANOTHER agency's version: it carries a version label
   *  and none of its labels is the agency's kind (a CITY row for a county agency or the reverse —
   *  and a DEQ row for either: production 2026-11-27, the only version a search listed was DEQ's,
   *  it was picked, and the portal's "no services" for THAT version was read as the county not
   *  filing there). A row with no version label contradicts nothing. A door about to file must not
   *  click it. */
  contradicts: boolean;
  /** One operator-readable line; "" when no agency was supplied. */
  note: string;
}

// Words that follow the place in an agency's name and are not part of it.
const AGENCY_TAIL = /\s+(?:building|planning|permit(?:s|ting)?|community|development|department|dept\.?|division|office|services?|inspections?|codes?|safety|government|commission|board|hall|zoning)\b.*$/i;
const placeOf = (s: string): string => s.replace(/\s+/g, " ").replace(AGENCY_TAIL, "").replace(/^the\s+/i, "").replace(/[\s,.;:()'-]+$/g, "").trim().toUpperCase();

/** "Marion County" → county MARION; "City of Coos Bay" → city COOS BAY; a bare name equal to the
 *  project's city → that city; a name carrying both → ambiguous; anything else → "". */
export function issuingAgencyRow(name: string | null | undefined, opts: { city?: string | null } = {}): AgencyRow {
  const n = String(name ?? "").replace(/\s+/g, " ").trim();
  const none: AgencyRow = { kind: "", place: "", ambiguous: false };
  if (!n) return none;
  const countyOf = /\bcounty of\s+([A-Za-z][A-Za-z .'-]*)/i.exec(n);
  const countyNamed = /([A-Za-z][A-Za-z .'-]*?)\s+county\b/i.exec(n);
  const cityOf = /\b(?:city|town|village) of\s+([A-Za-z][A-Za-z .'-]*)/i.exec(n);
  const cityHall = /([A-Za-z][A-Za-z .'-]*?)\s+city hall\b/i.exec(n);
  const cityNamed = cityHall ? null : /([A-Za-z][A-Za-z .'-]*?\s+city)\b/i.exec(n); // "Oregon City"
  const county = countyOf ? placeOf(countyOf[1]) : countyNamed ? placeOf(countyNamed[1]) : "";
  const city = cityOf ? placeOf(cityOf[1]) : cityHall ? placeOf(cityHall[1]) : cityNamed ? placeOf(cityNamed[1]) : "";
  if (county && city) return { kind: "", place: "", ambiguous: true };
  if (county) return { kind: "county", place: county, ambiguous: false };
  if (city) return { kind: "city", place: city, ambiguous: false };
  const projectCity = placeOf(String(opts.city ?? ""));
  const bare = placeOf(n);
  if (projectCity && bare === projectCity) return { kind: "city", place: bare, ambiguous: false };
  return none;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hasPhrase = (upper: string, phrase: string) => Boolean(phrase) && new RegExp(`(^|[^A-Z0-9])${escapeRe(phrase)}([^A-Z0-9]|$)`).test(upper);
const COUNTY_ROW = /\bCOUNTY APPLICATIONS\b/i;
const CITY_ROW = /\bCITY APPLICATIONS\b/i;

/** The jurisdiction marker a row carries ("" when none, or both). */
function rowKind(upper: string): "county" | "city" | "" {
  const county = COUNTY_ROW.test(upper);
  const city = CITY_ROW.test(upper);
  return county && !city ? "county" : city && !county ? "city" : "";
}

/** The version label(s) a row carries — the word before "APPLICATIONS" ("COUNTY", "CITY", "DEQ") —
 *  upper-case, each once. A row with no such label has none (Boise's plain address list). */
export function rowVersionLabels(text: string): string[] {
  const out: string[] = [];
  const re = /(?:^|[^A-Z0-9])([A-Z][A-Z&]*) APPLICATIONS(?![A-Z0-9])/g;
  const upper = String(text ?? "").toUpperCase().replace(/\s+/g, " ");
  for (let m = re.exec(upper); m; m = re.exec(upper)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** The row names the agency: its jurisdiction kind AND its place ("COUNTY APPLICATIONS … MARION"),
 *  or the agency's own name ("MARION COUNTY", "CITY OF COOS BAY"). */
function rowNamesAgency(upper: string, agency: AgencyRow): boolean {
  const p = agency.place;
  if (!p) return false;
  if (agency.kind === "county") return (COUNTY_ROW.test(upper) && hasPhrase(upper, p)) || hasPhrase(upper, `${p} COUNTY`) || hasPhrase(upper, `COUNTY OF ${p}`);
  if (agency.kind === "city") {
    return (CITY_ROW.test(upper) && hasPhrase(upper, p))
      || ["CITY", "TOWN", "VILLAGE"].some((w) => hasPhrase(upper, `${w} OF ${p}`));
  }
  return false;
}

/**
 * IS THIS ROW A VERSION THE RUN CANNOT TIE TO THE JOB'S ISSUING AGENCY? — true when the row carries
 * an agency-version label ("DEQ Applications", "City Applications") and either no issuing agency is
 * known or the row does not name it. A row with no version label is the address itself (false).
 * Asked by the "not served" reading (shared portalNotServed.readNotServed): the portal's "no
 * services" for such a row is that version's answer, never the address's.
 */
export function rowVersionUnconfirmed(rowText: string | null | undefined, issuingAgency: string | null | undefined, city?: string | null): boolean {
  const upper = String(rowText ?? "").toUpperCase().replace(/\s+/g, " ");
  if (rowVersionLabels(upper).length === 0) return false;
  const agency = issuingAgencyRow(issuingAgency, { city });
  return !(agency.kind && rowNamesAgency(upper, agency));
}

/**
 * DOES THIS GROUP HEADING NAME THE ISSUING AGENCY? — for a record type listed under an agency's own
 * heading ("Example County" over its record types). "names": the heading reads as the agency (same
 * kind, same place). "other": it positively reads as ANOTHER agency — a short heading written as a
 * jurisdiction's name ("Elsewhere County", "City of Elsewhere") that is not the agency's. "unknown":
 * no agency is known, or the heading is not plainly a jurisdiction's name (a category such as
 * "Residential Electrical", a code) — an unknown never blocks and never decides.
 */
export function agencyGroupFit(heading: string | null | undefined, issuingAgency: string | null | undefined, city?: string | null): "names" | "other" | "unknown" {
  const agency = issuingAgencyRow(issuingAgency, { city });
  if (!agency.kind) return "unknown";
  const text = String(heading ?? "").replace(/[^A-Za-z0-9 .,'/&-]+/g, " ").replace(/\s+/g, " ").trim();
  const h = issuingAgencyRow(text, { city });
  if (h.kind === agency.kind && h.place === agency.place) return "names";
  const writtenAsJurisdiction = /\bcounty\b/i.test(text) || /\b(?:city|town|village)\s+of\b/i.test(text);
  return h.kind && writtenAsJurisdiction && text.split(" ").length <= 6 ? "other" : "unknown";
}

const conventionLabel = (isElectrical: boolean) => (isElectrical ? "COUNTY APPLICATIONS" : "CITY APPLICATIONS");

/** The row label to aim at when there is no grid to rank (a single result, no identity): the
 *  agency's kind when the agency is a city or a county, else the discipline convention. */
export function preferredRowLabel(opts: { issuingAgency?: string | null; city?: string | null; isElectrical: boolean }): "CITY APPLICATIONS" | "COUNTY APPLICATIONS" {
  const a = issuingAgencyRow(opts.issuingAgency, { city: opts.city });
  if (a.kind === "county") return "COUNTY APPLICATIONS";
  if (a.kind === "city") return "CITY APPLICATIONS";
  return conventionLabel(opts.isElectrical);
}

export function rankAddressVersions(
  rowTexts: string[],
  opts: {
    city?: string; zip?: string; homeownerName?: string; isElectrical: boolean; issuingAgency?: string | null;
    /** #178: the job's street line ("33 N Broadway Ave") or just its number. When given, a row that
     *  does not carry the street NUMBER is rejected (an address list after a search can mix in a
     *  neighbour), and among equally scored rows the PLAIN address wins over one with a unit / suite /
     *  tenant qualifier (Boise's list: "150 N CAPITOL BLVD, B C O T, Boise City Hall, Boise ID 83702"
     *  and "150 N CAPITOL BLVD, Boise ID 83702" — the job has no unit, so the second is its row). */
    street?: string;
  },
): { ranked: AddressVersion[]; rejected: string[]; preference: AddressRowPreference; nearDirection: string[]; tied: AddressVersion[] } {
  const cityUpper = (opts.city || "").toUpperCase();
  const zip = (opts.zip || "").trim();
  const surname = (opts.homeownerName || "").trim().split(/\s+/).pop() || "";
  const streetNo = ((opts.street || "").trim().match(/^\d+[A-Za-z]?/) || [""])[0];
  // THE STREET NAME TOO, NOT ONLY THE NUMBER (Helm review of PR #247): on a free search grid "150 W
  // Main St, Boise ID 83702" carried the job's number 150 and city and beat the job's own "150 N
  // Capitol Blvd" on plainness. Every core word of the job's street line — the tokens after the
  // number that are not a direction or a street-type suffix ("capitol"; "8th") — must appear in the
  // row as a whole word. The plainness tie-break below then only ever chooses between versions of
  // the SAME property (#178's Boise case), never between two streets.
  const STREET_NOISE = /^(n|s|e|w|ne|nw|se|sw|north|south|east|west|st|street|ave|avenue|blvd|boulevard|dr|drive|rd|road|ln|lane|ct|court|cir|circle|pl|place|way|hwy|highway|pkwy|parkway|ter|terrace|trl|trail|loop)$/i;
  const streetCore = (opts.street || "").trim().replace(/^\d+[A-Za-z]?\s*/, "").split(/[^0-9A-Za-z]+/)
    .filter((w) => w.length >= 2 && !STREET_NOISE.test(w));
  const carriesStreetName = (text: string): boolean => streetCore.every((w) => new RegExp(`(^|[^0-9A-Za-z])${w}(?![0-9A-Za-z])`, "i").test(text));
  const convention = opts.isElectrical ? COUNTY_ROW : CITY_ROW;
  const agencyName = String(opts.issuingAgency ?? "").replace(/\s+/g, " ").trim();
  const agency = issuingAgencyRow(agencyName, { city: opts.city });
  const candidates: Array<{ index: number; text: string; upper: string }> = [];
  const rejected: string[] = [];
  const nearDirection: string[] = [];
  for (let index = 0; index < rowTexts.length; index++) {
    const text = (rowTexts[index] || "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const upper = text.toUpperCase();
    if (!((cityUpper && upper.includes(cityUpper)) || (zip && text.includes(zip)))) { rejected.push(text.slice(0, 60)); continue; }
    if (streetNo && !new RegExp(`(^|[^0-9A-Za-z])${streetNo}(?![0-9])`, "i").test(text)) { rejected.push(text.slice(0, 60)); continue; }
    if (streetNo && streetCore.length && !carriesStreetName(text)) { rejected.push(text.slice(0, 60)); continue; }
    // THE STREET LINE ITSELF, BY THE SHARED ADDRESS RULE (widget corpus, results-table lookups): the
    // word test above drops directionals and lets extra street words through, so "4821 S …" and
    // "4821 W … RIDGE DR" passed for a "4821 W … DR" job and the grid opened a stranger's house.
    // streetLineVerdict (shared/src/addressMatch) is the type-ahead pick's own street rule — house,
    // words in order, directional(s), suffix. Another street line is never a version of this
    // property; the same line under another directional is a near miss, never ranked, and named
    // (`nearDirection`) so the caller can say it. Unkeyable job street: the rules above stand.
    if (opts.street) {
      const v = streetLineVerdict(text, opts.street, opts.city);
      if (v === "other" || v === "dirs") {
        rejected.push(text.slice(0, 60));
        if (v === "dirs") nearDirection.push(text.slice(0, 80));
        continue;
      }
    }
    candidates.push({ index, text, upper });
  }
  // The agency decides only when a row of this property NAMES it; otherwise no row is invented.
  const agencyHits = agency.kind ? candidates.map((c) => rowNamesAgency(c.upper, agency)) : candidates.map(() => false);
  const byAgency = agencyHits.some(Boolean);
  const ranked: AddressVersion[] = candidates.map((c, i) => {
    // Owner of record is the strongest signal available — each version can be a different
    // parcel — so a surname hit outranks the jurisdiction preference. DEQ ranks last: it
    // issues onsite/septic permits, never a residential structural or electrical one.
    const ownerHit = surname.length >= 3 && c.upper.includes(surname.toUpperCase());
    const preferred = byAgency ? agencyHits[i] : convention.test(c.text);
    const score = (ownerHit ? 4 : 0) + (preferred ? 2 : 0) + (/DEQ/i.test(c.text) ? -3 : 0);
    return { index: c.index, text: c.text, score, ownerHit, kind: rowKind(c.upper), agencyHit: agencyHits[i], labels: rowVersionLabels(c.upper) };
  });
  // Equal scores: the plain address before one carrying a unit / suite / tenant qualifier (a unit
  // word, or more comma-separated parts), then the shorter text. Only with a street given (#178):
  // without one the order stays the grid's, as every existing caller expects.
  const UNIT = /\b(unit|suite|ste|apt|apartment|bldg|building|floor|fl|room|rm|tenant|space|lot)\b|#\s*\w/i;
  const plainness = (t: string): number => (UNIT.test(t) ? 1000 : 0) + t.split(",").length * 10 + Math.min(t.length, 400) / 400;
  ranked.sort((a, b) => (b.score - a.score) || (streetNo ? plainness(a.text) - plainness(b.text) : 0));
  // TWO ROWS THAT READ AS THIS JOB'S ROW EQUALLY WELL (with a street given): the same score and the
  // same qualifier class (unit word, comma-separated parts) — only the text length would order
  // them, and each row can be a different parcel. Named, so a door about to click stops for a person.
  const qualifier = (t: string): number => (UNIT.test(t) ? 1000 : 0) + t.split(",").length * 10;
  const tied = streetNo && ranked.length > 1
    ? ranked.filter((v) => v.score === ranked[0].score && qualifier(v.text) === qualifier(ranked[0].text))
    : [];

  const conv = `${conventionLabel(opts.isElectrical)} for ${opts.isElectrical ? "electrical" : "structural"}`;
  let note = "";
  let agencyUnmatched = false;
  let contradicts = false;
  if (agencyName) {
    if (byAgency) {
      note = `ranked by the issuing agency ${agencyName}: the ${agency.kind.toUpperCase()} row naming ${agency.place}`;
    } else if (agency.ambiguous) {
      note = `the issuing agency "${agencyName}" names both a city and a county — ranked by the discipline convention (${conv})`;
    } else if (!agency.kind) {
      note = `the issuing agency ${agencyName} is neither a city nor a county — ranked by the discipline convention (${conv})`;
    } else {
      agencyUnmatched = true;
      const top = ranked[0];
      contradicts = Boolean(top && top.labels.length && !top.labels.includes(agency.kind.toUpperCase()));
      note = `the issuing agency ${agencyName} names none of this property's ${candidates.length} version(s) (no ${agency.kind.toUpperCase()} row naming ${agency.place}) — no row invented; ranked by the discipline convention (${conv})`
        + (contradicts ? `, whose pick is a ${top!.kind ? top!.kind.toUpperCase() : `${top!.labels.join(" / ")} APPLICATIONS`} row while ${agencyName} is a ${agency.kind}` : "");
    }
  }
  return { ranked, rejected, nearDirection, tied: tied.length > 1 ? tied : [], preference: { basis: byAgency ? "agency" : "discipline", agencyUnmatched, contradicts, note } };
}

// ── THE ONE DECISION A DOOR ABOUT TO CLICK A ROW ASKS (replay: pickAddressVersionLive) ───────────
//
// THE ROW IS CHOSEN BY THIS JOB'S OWN ADDRESS. rankAddressVersions keeps only the rows that are the
// job's street line in the job's city / ZIP; this turns its answer into "click this row" or "stop,
// and say why" — never "skip the step and walk on" (production 2026-11-27: the pick fell through to
// another agency's version, and the portal's answer about that version was written down as where the
// job's agency files). The recorded description of the learn job's row ("City Applications") is not
// an input here at all: between versions of the SAME address the issuing agency decides, then the
// discipline convention, and neither ever rejects the job's own row.
export type AddressVersionChoice =
  | {
    kind: "pick"; index: number; text: string;
    /** The row for a person (`100 AVE "D", COUNTY APPLICATIONS, TESTVILLE … 00001`). */
    label: string;
    /** The row names the issuing agency (kind and place). */
    agencyNamed: boolean;
    /** The OTHER rows that are this job's address (its other versions), for a person. */
    otherVersions: string[];
    preference: AddressRowPreference; rejected: number;
  }
  | {
    kind: "stop";
    /** no-row: no row is this job's address; near-direction: only its line under another directional;
     *  other-agency: only another agency's version of it; tie: several rows read as it equally. */
    reason: "no-row" | "near-direction" | "other-agency" | "tie";
    /** The stop, for a person, with the rows named. Worded "is not offered here" (the replay-failure
     *  classifier keeps a recipe on that family: this is the job's address, not recipe drift). */
    message: string;
    /** Another search term could still list the job's own row (never for a tie). */
    searchAgain: boolean;
    preference: AddressRowPreference; rejected: number;
  };

/** A grid row named for a person: from its start to its first ZIP — the address and the version
 *  description, never the parcel or owner columns after them. 60 characters when no ZIP is read. */
export function addressRowLabel(text: string): string {
  const t = String(text ?? "").replace(/\s+/g, " ").replace(/^\s*select\s+/i, "").trim();
  const m = /^(.*?[A-Za-z].*?[^0-9]\d{5}(?:-\d{4})?)(?![0-9])/.exec(t);
  return (m ? m[1] : t.slice(0, 60)).trim();
}

export function chooseAddressVersion(rowTexts: string[], opts: Parameters<typeof rankAddressVersions>[1]): AddressVersionChoice {
  const { ranked, rejected, preference, nearDirection, tied } = rankAddressVersions(rowTexts, opts);
  const job = [String(opts.street ?? "").trim(), [opts.city, opts.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ") || "this job's address";
  const named = (texts: string[]): string => texts.slice(0, 4).map((t) => `"${addressRowLabel(t)}"`).join(" | ");
  const listed = rowTexts.map((t) => String(t ?? "").replace(/\s+/g, " ").trim()).filter(Boolean);
  if (ranked.length === 0) {
    if (nearDirection.length) {
      return {
        kind: "stop", reason: "near-direction", searchAgain: true, preference, rejected: rejected.length,
        message: `Address row: only another street direction is listed (${named(nearDirection)}) for ${job} — this job's own row is not offered here, and a person must say whether one of these is this job's property. Nothing was selected.`,
      };
    }
    return {
      kind: "stop", reason: "no-row", searchAgain: true, preference, rejected: rejected.length,
      message: `Address row: none of the ${listed.length} row(s) listed is this job's address (${job}) — its row is not offered here in this list (listed: ${named(listed)}${listed.length > 4 ? " …" : ""}). Nothing was selected: refusing to open an application against another property.`,
    };
  }
  if (preference.contradicts) {
    return {
      kind: "stop", reason: "other-agency", searchAgain: true, preference, rejected: rejected.length,
      message: `Address version: the issuing agency's row (${String(opts.issuingAgency ?? "").trim()}) is not offered here — ${preference.note}. Listed for this address: ${named(ranked.map((v) => v.text))}. Refusing to file with the wrong agency: choose the row by hand, or correct the issuing agency on the per-job lookup.`,
    };
  }
  if (tied.length > 1) {
    return {
      kind: "stop", reason: "tie", searchAgain: false, preference, rejected: rejected.length,
      message: `Address row: ${tied.length} rows read as this job's address (${job}) equally well (${named(tied.map((v) => v.text))}) — a single row for this job is not offered here, and each row can be a different parcel. A person picks the row; nothing was selected.`,
    };
  }
  const top = ranked[0];
  return {
    kind: "pick", index: top.index, text: top.text, label: addressRowLabel(top.text), agencyNamed: top.agencyHit,
    otherVersions: ranked.slice(1).map((v) => addressRowLabel(v.text)), preference, rejected: rejected.length,
  };
}
