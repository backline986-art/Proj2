// ===========================================================================
// WHERE THE DISCONNECTS SIT, AND EVERY POWER SOURCE AT THE SITE (#491, #492).
//
// The correction asks utilities and agencies send back most often about the generation disconnect
// and the other sources at a site are plan-checkable from the sheets' own words:
//   - the sheets name the supply-side tap at one piece of equipment on one sheet and another on the
//     next (the caption says "at the main panel"; the site plan puts the main panel inside and the
//     tap at an outside disconnect);
//   - the one-line draws a PV / AC / utility disconnect that no site-plan sheet locates;
//   - an existing system and a new one each get their own generation meter or disconnect behind one
//     billing meter, where the utility wants one disconnect that isolates all generation;
//   - a generator is on the sheets with no transfer switch or interlock keeping it apart;
//   - the power-source directory lists its sources in words and leaves one of the site's out.
// And from the job's UTILITY RECORD (data, never code): the words the utility's own AC-disconnect rule
// uses ("visible", "lockable", "manual", "load break", "accessible", "outside") are compared with what
// the sheets say about the disconnect.
//
// Readers are deterministic and read only the designer's sheets (planSheets, spec / data sheets left
// out by the caller). A fact a reader did not find stays UNREAD and raises nothing, and a sheet with no
// text layer is never read as a sheet that leaves something out. Every finding WARNS at most (owner
// ruling #510: a new check warns; the check-policy table rows say so). Nothing here names a utility,
// state, city or portal; no model call; nothing logged. Synthetic strings only in tests.
// ===========================================================================
import type { CodeReference, ReviewerFinding, ReviewerFindingEvidence, UtilityApplicationRequirement, UtilityRequirementList } from "../../shared/src/types";
import type { PlanSheet, SheetQuote } from "./planAttachmentRead";
import { statedMatches, uniqueQuotes } from "./planConsistency";
import { sourceHostOf } from "../../shared/src/officialSource";

const EXISTING = String.raw`(?:\(E\)|EXISTING|EXIST\.?)`;
const NEW = String.raw`(?:\(N\)|NEW|PROPOSED)`;
const sheetsOf = (qs: SheetQuote[]): string => [...new Set(qs.map((q) => q.sheet))].join(", ");
const quoted = (qs: SheetQuote[], max = 3): string =>
  `${qs.slice(0, max).map((q) => `${q.sheet}: "${q.excerpt}"`).join("; ")}${qs.length > max ? ` (+${qs.length - max} more)` : ""}`;

function evidence(q: SheetQuote, label: string, note: string): ReviewerFindingEvidence {
  return { kind: "source_excerpt", label, source: q.sheet, excerpt: q.excerpt, confidence: "high", pageHint: q.sheet, screenshotPath: "", verifier: "rule_engine", note };
}

// ---------------------------------------------------------------------------------------------
// SHEET KINDS, BY THE SHEET'S OWN TITLE WORDS. A cover sheet's sheet index names every title
// ("PV-1 SITE PLAN, PV-3 ONE LINE, PV-4 LABELS"), so a page naming three or more kinds is an index,
// never the site plan or the one-line.
// ---------------------------------------------------------------------------------------------

const SITE_PLAN_TITLE = /\bSITE\s+(?:PLAN|MAP|LAYOUT)\b|\bPLOT\s+PLAN\b/;
const ONE_LINE_TITLE = /\b(?:ONE|SINGLE|THREE|1|3)[-\s]?LINE\s+(?:DIAGRAM|DWG|DRAWING|ELECTRICAL)?|\bSLD\b|\bELECTRICAL\s+(?:DIAGRAM|SCHEMATIC)\b|\bRISER\s+DIAGRAM\b/;
const INDEX_KINDS: RegExp[] = [
  SITE_PLAN_TITLE,
  ONE_LINE_TITLE,
  /\bROOF\s+PLAN\b|\bARRAY\s+LAYOUT\b|\bMODULE\s+LAYOUT\b/,
  /\bATTACHMENT\s+(?:PLAN|DETAIL)|\bMOUNTING\s+DETAIL|\bRACKING\s+(?:PLAN|DETAIL)|\bSTRUCTURAL\b/,
  /\bLABELS?\b|\bPLACARDS?\b|\bSIGNAGE\b/,
  /\b(?:SPEC(?:IFICATION)?|DATA)\s*SHEETS?\b|\bCUT\s*SHEETS?\b/,
  /\bCOVER\s+(?:SHEET|PAGE)\b|\bTITLE\s+SHEET\b/,
];
export function isIndexSheet(text: string): boolean {
  return INDEX_KINDS.filter((re) => re.test(text)).length >= 3;
}
export const isSitePlanSheet = (s: PlanSheet): boolean => SITE_PLAN_TITLE.test(s.text) && !isIndexSheet(s.text);
export const isOneLineSheet = (s: PlanSheet): boolean => ONE_LINE_TITLE.test(s.text) && !isIndexSheet(s.text);

// ---------------------------------------------------------------------------------------------
// (1) WHERE IS THE SUPPLY-SIDE TAP MADE? Read per sheet: "<tap> AT|IN <equipment>". A meter-main
// combination is the meter, the panel and the disconnect at once, so a sheet naming it never
// contradicts another. Two different pieces of equipment named as the tap's place is a question for
// the designer; where the sheets also put those two at different places (inside vs outside) it is a
// contradiction a reviewer sends back.
// ---------------------------------------------------------------------------------------------

export type TapEquipment = "main service panel" | "service disconnect" | "separate disconnect" | "meter" | "meter-main";
const LOCW = String.raw`(INTERIOR|EXTERIOR|INDOOR|OUTDOOR|OUTSIDE|INSIDE)`;
const TAP_SUBJECT = String.raw`(?:(?:LINE|SUPPLY)[-\s]?SIDE\s+(?:TAP|CONNECTION|INTERCONNECTION)|\bTAP\b|POINT\s+OF\s+(?:INTER)?CONNECTION|\bPOI\b)`;
const EQUIP = String.raw`(METER[-\s/]?MAIN(?:\s+COMBO)?|METER\s+COMBO|ALL[-\s]IN[-\s]ONE|MAIN\s+SERVICE\s+PANEL|MAIN\s+(?:ELECTRICAL\s+|BREAKER\s+)?PANEL|\bMSP\b|\bMDP\b|LOAD\s*CENTER|(?:MAIN\s+)?SERVICE\s+DISCONNECT(?:ING\s+MEANS)?|MAIN\s+DISCONNECT|(?:(?:PV|SOLAR|AC|A\/C|FUSED|NON[-\s]?FUSED|FUSIBLE|UTILITY|TAP)\s+)+(?:AC\s+)?DISCONNECT(?:\s+SWITCH)?|TAP\s+BOX|(?:UTILITY\s+)?METER\s+(?:SOCKET|BASE|ENCLOSURE|CAN)|UTILITY\s+METER)`;
const TAP_AT = new RegExp(String.raw`${TAP_SUBJECT}[^;.]{0,25}?\b(?:AT|IN|INSIDE|WITHIN|ON)\s+(?:THE\s+)?(?:(?:${EXISTING}|${NEW})\s+)?(?:${LOCW}\s+)?(?:(?:${EXISTING}|${NEW})\s+)?${EQUIP}`);

function tapEquipmentOf(raw: string): TapEquipment {
  const s = raw.replace(/\s+/g, " ");
  if (/METER[-\s/]?MAIN|METER COMBO|ALL[-\s]IN[-\s]ONE/.test(s)) return "meter-main";
  if (/MAIN SERVICE PANEL|MAIN (?:ELECTRICAL |BREAKER )?PANEL|\bMSP\b|\bMDP\b|LOAD ?CENTER/.test(s)) return "main service panel";
  if (/SERVICE DISCONNECT|MAIN DISCONNECT/.test(s)) return "service disconnect";
  if (/DISCONNECT|TAP BOX/.test(s)) return "separate disconnect";
  return "meter";
}

// Where the sheets put each piece of equipment: "MSP (INSIDE GARAGE)", "INTERIOR MAIN PANEL",
// "SERVICE DISCONNECT ON EXTERIOR WALL", "MAIN PANEL LOCATED IN GARAGE".
const PLACE_AFTER = String.raw`\s*(?:\(\s*${LOCW}[^)]{0,20}\)|,?\s+(?:IS\s+)?(?:LOCATED\s+|MOUNTED\s+)?(?:ON|IN|AT)\s+(?:THE\s+|AN\s+)?(?:${EXISTING}\s+)?(?:${LOCW}|(GARAGE|BASEMENT|UTILITY\s+ROOM|CLOSET)))`;
const EQUIP_PLACE_AFTER = new RegExp(`${EQUIP}${PLACE_AFTER}`);
const EQUIP_PLACE_BEFORE = new RegExp(String.raw`\b${LOCW}\s+(?:(?:${EXISTING}|${NEW})\s+)?${EQUIP}`);
const insideWord = (w: string): boolean => /^(?:INTERIOR|INDOOR|INSIDE|GARAGE|BASEMENT|UTILITY\s+ROOM|CLOSET)$/.test(w.replace(/\s+/g, " "));

export interface TapReading { equipment: TapEquipment; quote: SheetQuote; inside: boolean | null }
export interface TapLocationConflict {
  readings: TapReading[];
  /** Two of the named pieces of equipment are put at different places (inside vs outside) by the sheets. */
  placed: { inside: TapReading | { equipment: TapEquipment; quote: SheetQuote }; outside: TapReading | { equipment: TapEquipment; quote: SheetQuote } } | null;
}

/** Where each piece of equipment is placed (inside / outside), from every sheet. */
function equipmentPlaces(sheets: PlanSheet[]): Array<{ equipment: TapEquipment; inside: boolean; quote: SheetQuote }> {
  const out: Array<{ equipment: TapEquipment; inside: boolean; quote: SheetQuote }> = [];
  for (const m of statedMatches(sheets, EQUIP_PLACE_AFTER)) {
    const [equip, locParen, locAfter, room] = m.groups;
    const where = locParen || locAfter || room;
    if (!where) continue;
    out.push({ equipment: tapEquipmentOf(equip), inside: insideWord(where), quote: { sheet: m.sheet, excerpt: m.text } });
  }
  for (const m of statedMatches(sheets, EQUIP_PLACE_BEFORE)) {
    const [loc, equip] = m.groups;
    out.push({ equipment: tapEquipmentOf(equip), inside: insideWord(loc), quote: { sheet: m.sheet, excerpt: m.text } });
  }
  return out;
}

export function readTapLocationConflict(sheets: PlanSheet[]): TapLocationConflict | null {
  const readings: TapReading[] = [];
  const seen = new Set<string>();
  for (const m of statedMatches(sheets, TAP_AT)) {
    const [loc, equip] = m.groups;
    const equipment = tapEquipmentOf(equip);
    const key = `${m.sheet}\u0000${equipment}`;
    if (seen.has(key)) continue;
    seen.add(key);
    readings.push({ equipment, quote: { sheet: m.sheet, excerpt: m.text }, inside: loc ? insideWord(loc) : null });
  }
  if (readings.some((r) => r.equipment === "meter-main")) return null;
  const kinds = [...new Set(readings.map((r) => r.equipment))];
  if (kinds.length < 2) return null;
  // Places: the tap reading's own word first, then what any sheet says about that equipment.
  const places = [
    ...readings.filter((r) => r.inside != null).map((r) => ({ equipment: r.equipment, inside: r.inside as boolean, quote: r.quote })),
    ...equipmentPlaces(sheets).filter((p) => kinds.includes(p.equipment)),
  ];
  let placed: TapLocationConflict["placed"] = null;
  for (const a of places) {
    const b = places.find((p) => p.equipment !== a.equipment && p.inside !== a.inside);
    if (b) { placed = a.inside ? { inside: a, outside: b } : { inside: b, outside: a }; break; }
  }
  return { readings, placed };
}

// ---------------------------------------------------------------------------------------------
// (2) THE GENERATION DISCONNECT ON THE ONE-LINE, NOT LOCATED ON THE SITE PLAN. The site plan is only
// read as leaving it out when it is a sheet that labels equipment in words (it names the meter or the
// main panel), so an image-only site plan, or one whose labels are drawn as graphics, says nothing.
// ---------------------------------------------------------------------------------------------

const GEN_DISCONNECT = /\b(?:A\.?C\.?|PV|SOLAR|UTILITY|FUSED|NON[-\s]?FUSED|FUSIBLE|NON[-\s]?FUSIBLE|DG|DER|GENERATION|VISIBLE|LOCKABLE|KNIFE[-\s]?BLADE)\s+(?:A\.?C\.?\s+)?(?:SAFETY\s+)?DISCONNECT(?:\s+SWITCH)?\b|\bAC\s+DISCO\b/;
/** A statement of where a disconnect sits relative to other equipment. */
const GROUPING = /\b(?:ADJACENT|NEXT\s+TO|BESIDE|GROUPED|SAME\s+WALL|WITHIN\s+\d+(?:\.\d+)?\s*(?:'|FT\b|FEET\b)|\d+(?:\.\d+)?\s*(?:'|FT\b|FEET\b)\s+(?:FROM|OF|TO)\b|WITHIN\s+SIGHT|IN\s+SIGHT\s+OF)/;
const ANY_DISCONNECT =/\bDISCONNECTS?\b|\bDISCO\b|\bACD\s?\d?\b|\bDISC\.?\s+SW|\bSAFETY\s+SWITCH\b|\bA\.?C\.?\s+DISC\b/;
const SITE_EQUIPMENT = /\b(?:UTILITY\s+|ELECTRIC(?:AL)?\s+)?METER\b|\bMSP\b|\bMAIN\s+(?:SERVICE\s+|ELECTRICAL\s+)?PANEL\b|\bSERVICE\s+PANEL\b/;

export interface DisconnectSitingReading {
  oneLineDisconnect: SheetQuote[];
  sitePlanSheets: string[];
  /** Site-plan sheets that label equipment in words (the meter or the main panel). */
  sitePlanLabelled: string[];
  sitePlanDisconnect: SheetQuote[];
}

export function readDisconnectSiting(sheets: PlanSheet[]): DisconnectSitingReading {
  const oneLines = sheets.filter(isOneLineSheet);
  const sitePlans = sheets.filter(isSitePlanSheet);
  return {
    oneLineDisconnect: uniqueQuotes(statedMatches(oneLines, GEN_DISCONNECT)),
    sitePlanSheets: sitePlans.map((s) => s.sheet),
    sitePlanLabelled: sitePlans.filter((s) => SITE_EQUIPMENT.test(s.text)).map((s) => s.sheet),
    sitePlanDisconnect: uniqueQuotes(sitePlans.flatMap((s) => {
      const m = ANY_DISCONNECT.exec(s.text);
      return m ? [{ sheet: s.sheet, text: m[0] }] : [];
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// (3) MORE THAN ONE GENERATION PATH BEHIND ONE BILLING METER. An existing system (named as one) and a
// new one each drawn with their own generation meter, or their own generation disconnect, with no
// statement that the two are combined behind one disconnect.
// ---------------------------------------------------------------------------------------------

const GEN_METER = String.raw`(?:PV\s+|SOLAR\s+)?(?:PRODUCTION|GENERATION|PV|SOLAR|DER|DG|REC)\s+METER(?:\s+(?:SOCKET|BASE))?\b`;
const GEN_DISC = String.raw`(?:PV|SOLAR|A\.?C\.?|UTILITY|DG|DER|GENERATION|PRODUCTION)\s+(?:A\.?C\.?\s+)?DISCONNECT(?:\s+SWITCH)?\b`;
const EXISTING_PV = new RegExp(String.raw`${EXISTING}\s*(?:PV|SOLAR|PHOTOVOLTAIC)\s+(?:SYSTEM|ARRAY|MODULES?|PANELS?|INVERTERS?)|${EXISTING}\s*(?:MICRO[-\s]?)?INVERTERS?\b|${EXISTING}\s+\d+(?:\.\d+)?\s*KW\s+(?:PV|SOLAR)`);
const E_METER = new RegExp(String.raw`${EXISTING}\s*${GEN_METER}`);
const N_METER = new RegExp(String.raw`${NEW}\s*${GEN_METER}`);
const E_DISC = new RegExp(String.raw`${EXISTING}\s*${GEN_DISC}`);
const N_DISC = new RegExp(String.raw`${NEW}\s*${GEN_DISC}`);
/** The existing piece is going away: not a second path. */
const REMOVED_AFTER = /^[^;.]{0,30}?\b(?:TO\s+BE\s+(?:REMOVED|RELOCATED|ABANDONED|REPLACED)|REMOVED|ABANDONED|REPLACED\s+(?:BY|WITH))\b/;
/** The sheets say one disconnect isolates all generation, or that the systems are combined. */
const COMBINED = /\b(?:COMBIN(?:E|ED|ES|ING)|AGGREGAT(?:E|ED|ING))\b[^;.]{0,80}\b(?:EXISTING|\(E\)|BOTH|ALL)\b|\b(?:EXISTING|\(E\))\b[^;.]{0,80}\b(?:COMBIN(?:E|ED|ES|ING)|LANDED|TERMINATED|FED)\s+(?:IN|INTO|THROUGH|VIA)\b[^;.]{0,40}\b(?:NEW|\(N\))|\b(?:SINGLE|ONE)\s+(?:POINT\s+OF\s+)?(?:AC\s+|UTILITY\s+|PV\s+)?DISCONNECT(?:ING\s+MEANS)?\b[^;.]{0,60}\b(?:ALL|BOTH|ENTIRE)\b|\bISOLAT\w*\s+(?:THE\s+)?(?:ENTIRE|ALL|BOTH)\b/;

export interface GenerationPathsReading { existingSystem: SheetQuote[]; existingMeters: SheetQuote[]; newMeters: SheetQuote[]; existingDisconnects: SheetQuote[]; newDisconnects: SheetQuote[]; combined: SheetQuote[] }

function present(sheets: PlanSheet[], re: RegExp): SheetQuote[] {
  return uniqueQuotes(statedMatches(sheets, re).filter((m) => !REMOVED_AFTER.test(m.clause.slice(m.index + m.text.length))));
}

export function readGenerationPaths(sheets: PlanSheet[]): GenerationPathsReading {
  return {
    existingSystem: present(sheets, EXISTING_PV),
    existingMeters: present(sheets, E_METER),
    newMeters: present(sheets, N_METER),
    existingDisconnects: present(sheets, E_DISC),
    newDisconnects: present(sheets, N_DISC),
    combined: uniqueQuotes(statedMatches(sheets, COMBINED)),
  };
}

// ---------------------------------------------------------------------------------------------
// (4) A GENERATOR AT THE SITE. Named as equipment ("(E) STANDBY GENERATOR", "22 KW GENERATOR",
// "EXISTING GENERATOR"), never a gateway's "generator input" / "generator ready" port, which says the
// product can take one, not that the site has one.
// ---------------------------------------------------------------------------------------------

const GENERATOR = new RegExp(String.raw`(?:${EXISTING}|${NEW}|STANDBY|BACK[-\s]?UP|EMERGENCY|PORTABLE|WHOLE[-\s]HOUSE|NATURAL\s+GAS|PROPANE|GAS|DIESEL|\d{1,3}(?:\.\d+)?\s*KW)\s+(?:STANDBY\s+|BACK[-\s]?UP\s+)?GENERATOR\b(?!\s*(?:INPUT|READY|PORT|TERMINALS?|CONNECTION\s+(?:PORT|TERMINAL)|COMPATIBLE|SUPPORT|(?:AC\s+)?DISCONNECT|METER|NAMEPLATE|RATING|CAPACITY|OUTPUT))`);
// Utility wording calls the PV system the "generator" ("(N) GENERATOR DISCONNECT", "GENERATOR METER",
// "generator nameplate rating"): those name the PV path, never a generator on site.
const TRANSFER_MEANS = /\bTRANSFER\s+SWITCH(?:ES)?\b|\bATS\b|\bMTS\b|\bINTERLOCK(?:ED|ING)?\b|\bBREAK[-\s]BEFORE[-\s]MAKE\b|\bOPEN[-\s]TRANSITION\b|\bNON[-\s]?PARALLEL\b/;

export interface GeneratorReading { generator: SheetQuote[]; transfer: SheetQuote[] }
export function readGenerator(sheets: PlanSheet[]): GeneratorReading {
  return {
    generator: present(sheets, GENERATOR),
    transfer: uniqueQuotes(statedMatches(sheets, TRANSFER_MEANS)),
  };
}

// ---------------------------------------------------------------------------------------------
// (5) THE POWER-SOURCE DIRECTORY'S OWN LIST. Read only where the placard lists its sources IN WORDS
// (it names the utility or the PV system); a directory drawn as a map ("LOCATED AS SHOWN") lists them
// on the drawing, which is not read here, so it says nothing.
// ---------------------------------------------------------------------------------------------

const DIRECTORY_START = /\b(?:ALSO\s+(?:SUPPLIED|SERVED|FED|POWERED)\s+(?:BY|FROM)|(?:FOLLOWING|MULTIPLE|OTHER)\s+(?:POWER\s+|ENERGY\s+)?SOURCES|POWER\s+SOURCE\s+DIRECTORY|DIRECTORY\s+OF\s+(?:POWER\s+)?SOURCES)\b/;
const LISTS_IN_WORDS = /\b(?:UTILITY|GRID|PV|SOLAR|PHOTOVOLTAIC)\b/;
const SOURCE_WORDS: Record<"battery" | "generator", RegExp> = {
  battery: /\bBATTER(?:Y|IES)\b|\bESS\b|\bENERGY\s+STORAGE\b|\bSTORAGE\b|\bPOWERWALL\b/,
  generator: /\bGENERATORS?\b|\bGEN\b/,
};
export interface DirectoryReading { directory: SheetQuote | null; listsInWords: boolean; names: Record<"battery" | "generator", boolean> }
export function readDirectoryList(sheets: PlanSheet[]): DirectoryReading {
  for (const s of sheets) {
    const m = DIRECTORY_START.exec(s.text);
    if (!m) continue;
    const window = s.text.slice(m.index, m.index + 500);
    return {
      directory: { sheet: s.sheet, excerpt: m[0] },
      listsInWords: LISTS_IN_WORDS.test(window.slice(m[0].length)),
      names: { battery: SOURCE_WORDS.battery.test(window), generator: SOURCE_WORDS.generator.test(window) },
    };
  }
  return { directory: null, listsInWords: false, names: { battery: false, generator: false } };
}

// ---------------------------------------------------------------------------------------------
// (6) THE UTILITY'S OWN DISCONNECT WORDS. What the job's utility says its AC disconnect must be is
// read from the QUOTE on its record (the ac_disconnect item, and the distance rule's sentence): a word
// the utility's own sentence does not use is never asked. The sheets meet a word when any designer
// sheet or uploaded document says it of a disconnect (a disconnect datasheet saying "visible blade"
// counts: it is the part's own listing).
// ---------------------------------------------------------------------------------------------

export type DisconnectAttribute = "visible open (blade)" | "lockable" | "manual" | "load break" | "readily accessible" | "outside";
const ATTRIBUTES: Array<{ name: DisconnectAttribute; inQuote: RegExp; onPlans: RegExp }> = [
  // "visible from the meter" is about where it is, not a visible break.
  { name: "visible open (blade)", inQuote: /\bvisib(?:le|ly)\b(?!\s+(?:from|to|at)\b)|\bvisual(?:ly)?\s+(?:open|break)|\bknife[-\s]?blade|\bblade[-\s]?(?:type|style)\b/i, onPlans: /\bVISIB(?:LE|LY)\b|\bVISUAL\s+(?:OPEN|BREAK)|\bKNIFE[-\s]?BLADE\b|\bBLADES?\b/ },
  { name: "lockable", inQuote: /\block(?:able|ed|ing)?\b|\bpadlock/i, onPlans: /\bLOCK(?:ABLE|ED|ING|OUT)?\b|\bPAD[-\s]?LOCK/ },
  // The switch's kind ("manual disconnect switch", "manually operated", "manual, lockable"), never a
  // document's name ("the Interconnection Manual", "manual of standards").
  { name: "manual", inQuote: /\bmanually\b|\bmanual\b(?=[\s,]+(?:(?:and|or|lockable|visible|load[-\s]?break|visible[-\s]open|ac|safety)[\s,]+){0,3}(?:disconnect|switch|operat|lockable|visible|load))/i, onPlans: /\bMANUAL(?:LY)?\b/ },
  { name: "load break", inQuote: /\bload[-\s]?break/i, onPlans: /\bLOAD[-\s]?BREAK|\bLOAD\s+BREAKING\b|\bLOAD[-\s]?RATED\b/ },
  { name: "readily accessible", inQuote: /\baccessib(?:le|ility)\b|\b24\s*\/\s*7\b|\bat\s+all\s+times\b/i, onPlans: /\bACCESSIB(?:LE|ILITY)\b|\b24\s*\/\s*7\b|\b24\s+HOURS?\b|\bAT\s+ALL\s+TIMES\b/ },
  { name: "outside", inQuote: /\boutside\b|\boutdoors?\b|\bexterior\b/i, onPlans: /\bOUTSIDE\b|\bOUTDOORS?\b|\bEXTERIOR\b|\bNEMA\s*3R?\b/ },
];
// Near a disconnect: the attribute word within the same clause as a disconnect word.
const DISCONNECT_WORD = /DISCONNECT|\bDISCO\b|SAFETY\s+SWITCH|\bACD\b/;

export function disconnectAttributesAsked(items: UtilityApplicationRequirement[]): { attributes: DisconnectAttribute[]; item: UtilityApplicationRequirement | null } {
  const asked: DisconnectAttribute[] = [];
  let item: UtilityApplicationRequirement | null = null;
  for (const it of items) {
    if (it.key !== "ac_disconnect" && it.key !== "disconnect_distance_ft") continue;
    // Only the sentences (or ";" clauses) that are about the disconnect: "The meter must be accessible"
    // asks nothing of the disconnect.
    const aboutDisconnect = it.quote.split(/[.;](?=\s|$)/).filter((s) => /\bdisconnect/i.test(s));
    for (const sentence of aboutDisconnect) {
      for (const a of ATTRIBUTES) {
        if (a.inQuote.test(sentence) && !asked.includes(a.name)) { asked.push(a.name); item = item ?? it; }
      }
    }
  }
  return { attributes: asked, item };
}

export function disconnectAttributesShown(sheets: PlanSheet[]): Set<DisconnectAttribute> {
  const shown = new Set<DisconnectAttribute>();
  for (const a of ATTRIBUTES) {
    if (statedMatches(sheets, a.onPlans).some((m) => DISCONNECT_WORD.test(m.clause))) shown.add(a.name);
  }
  return shown;
}

// ---------------------------------------------------------------------------------------------
// THE FINDINGS.
// ---------------------------------------------------------------------------------------------

function utilityRef(u: string, item: UtilityApplicationRequirement): CodeReference[] {
  if (!item.quote) return [];
  const status = item.tier === "verified"
    ? `Recorded by ${item.verifiedBy || "a person"}`
    : item.tier === "official"
      ? `From ${sourceHostOf(item.sourceUrl) || "the utility's official page"} (official source)`
      : "Seeded from the utility's page; verify locally";
  return [{ code: item.sourceName || u, section: "", title: `${u} interconnection rule`, adoptionScope: status, sourceUrl: item.sourceUrl, note: `"${item.quote}"${item.fetchedAt ? ` (read ${item.fetchedAt.slice(0, 10)})` : ""}` }];
}

const NEC_URL = "https://www.nfpa.org/codes-and-standards/nfpa-70-standard-development/70";
const directoryRef: CodeReference = {
  code: "NEC", section: "705.10", title: "Identification of power sources (directory)",
  adoptionScope: "Every interconnected source; verify the locally adopted NEC edition.", sourceUrl: NEC_URL,
  note: "A permanent plaque or directory at each service equipment location denotes every power source and where its disconnect is.",
};
const transferRef: CodeReference = {
  code: "NEC", section: "702.5", title: "Transfer equipment (optional standby systems)",
  adoptionScope: "A standby generator serving premises wiring; verify the locally adopted NEC edition.", sourceUrl: NEC_URL,
  note: "Transfer equipment prevents inadvertent interconnection of normal and alternate sources.",
};
const supplySideRef: CodeReference = {
  code: "NEC", section: "705.11", title: "Supply-side source connections",
  adoptionScope: "PV connected on the supply side of the service disconnect (705.12(A) in 2017 and earlier).", sourceUrl: NEC_URL,
  note: "The tap point, the disconnect and the overcurrent device are shown where they actually are.",
};

function make(id: string, severity: ReviewerFinding["severity"], category: ReviewerFinding["category"], title: string, message: string, action: string, refs: CodeReference[], evidenceNeeded: string[], found: ReviewerFindingEvidence[]): ReviewerFinding {
  return {
    id, severity, category, title, message, cityFeedback: message, designTeamAction: action, evidenceNeeded, codeReferences: refs,
    installerCallout: true, evidenceStatus: "verified", evidenceFound: found,
  } as ReviewerFinding;
}

export interface DisconnectSitingInput {
  /** The designer's sheets (planSheets with spec / data sheets left out). */
  sheets: PlanSheet[];
  /** The gate's own interconnection classification (codeReviewRules' classifier), never re-read here. */
  supplySide: boolean;
  /** The job has storage (the one battery predicate). */
  battery: boolean;
  /** The job's utility's requirement list; null = none on file. */
  utilityList: UtilityRequirementList | null;
  utilityName: string;
}

export function disconnectSitingFindings(input: DisconnectSitingInput): ReviewerFinding[] {
  const { sheets } = input;
  if (!sheets.length) return [];
  const out: ReviewerFinding[] = [];
  const u = input.utilityList?.displayName || input.utilityName || "the utility";

  // (1) Tap location, supply side only.
  if (input.supplySide) {
    const tap = readTapLocationConflict(sheets);
    if (tap) {
      const named = tap.readings.map((r) => `the ${r.equipment} (${r.quote.sheet}: "${r.quote.excerpt}")`).join(" and ");
      const placedLine = tap.placed
        ? ` The sheets also put the ${tap.placed.inside.equipment} inside (${tap.placed.inside.quote.sheet}: "${tap.placed.inside.quote.excerpt}") and the ${tap.placed.outside.equipment} outside (${tap.placed.outside.quote.sheet}: "${tap.placed.outside.quote.excerpt}"), so these are two different places.`
        : " Confirm these are the same piece of equipment.";
      out.push(make("reviewer.plan.tap-location-conflict", tap.placed ? "warning" : "callout", "electrical",
        tap.placed ? "The sheets put the supply-side tap at two different places" : "The sheets name the supply-side tap at two different pieces of equipment",
        `The supply-side connection is said to be made at ${named}.${placedLine} The tap point decides where the PV disconnect and overcurrent device sit and what the utility inspects.`,
        `Show the tap at one piece of equipment, the same on every sheet (one-line caption, site plan, tap detail), with where it is (inside or outside).`,
        [supplySideRef], ["Tap point named the same on every sheet", "Where the tap equipment is (inside / outside)"],
        tap.readings.slice(0, 4).map((r) => evidence(r.quote, `Tap at the ${r.equipment}`, `Read on ${r.quote.sheet}.`))));
    }
  }

  // (1b) Supply side: no sheet says where the PV disconnect sits relative to the meter / service
  // disconnect. A NOTE: a drawing can show the grouping without saying it in words, so the words being
  // absent is a question, never a defect. The utility's distance rule is named when it is on file, and
  // said to be unknown when it is not (#491).
  if (input.supplySide) {
    const named = uniqueQuotes(statedMatches(sheets, GEN_DISCONNECT));
    if (named.length && !statedMatches(sheets, GROUPING).some((m) => /DISCONNECT|\bDISCO\b|\bACD\b/.test(m.clause))) {
      const distance = input.utilityList?.requirements.find((it) => it.key === "disconnect_distance_ft" && it.limit) ?? null;
      const ruleLine = distance
        ? ` ${u}'s rule on file: within ${distance.limit} ft of the meter.`
        : ` ${u}'s distance rule for the disconnect is not on file, so it is unknown.`;
      out.push(make("reviewer.plan.supply-side-disconnect-grouping-unstated", "callout", "electrical",
        "Where the supply-side PV disconnect sits is not stated",
        `The sheets name ${quoted(named, 2)} on a supply-side connection, but no sheet says where it sits relative to the meter and the service disconnect (grouped beside it, same wall, or a distance).${ruleLine}`,
        "State on the site plan and the one-line where the PV disconnect is: beside the service disconnect / meter, on which wall, and the distance where the utility sets one.",
        distance ? utilityRef(u, distance) : [supplySideRef], ["PV disconnect location relative to the meter and service disconnect"],
        named.slice(0, 2).map((q) => evidence(q, "Supply-side disconnect named", `Read on ${q.sheet}; no grouping or distance stated.`))));
    }
  }

  // (2) Generation disconnect on the one-line, not located on the site plan.
  const siting = readDisconnectSiting(sheets);
  if (siting.oneLineDisconnect.length && siting.sitePlanLabelled.length && !siting.sitePlanDisconnect.length) {
    out.push(make("reviewer.plan.disconnect-not-on-site-plan", "warning", "electrical",
      "The one-line's disconnect is not located on the site plan",
      `The one-line names ${quoted(siting.oneLineDisconnect, 2)}, and the site plan (${siting.sitePlanLabelled.join(", ")}) labels the service equipment in words but names no disconnect. Utilities and inspectors locate the disconnect from the site plan (distance to the meter, same wall, accessible).`,
      "Show and label every AC / PV disconnect from the one-line on the site plan, at its real location relative to the meter, with the distance where the utility sets one.",
      [], ["Site plan locating each disconnect the one-line shows"],
      siting.oneLineDisconnect.slice(0, 2).map((q) => evidence(q, "Disconnect on the one-line", `Read on ${q.sheet}; the site plan sheets name no disconnect.`))));
  }

  // (3) More than one generation path behind one billing meter.
  const paths = readGenerationPaths(sheets);
  const twoMeters = paths.existingMeters.length > 0 && paths.newMeters.length > 0;
  const twoDisconnects = paths.existingDisconnects.length > 0 && paths.newDisconnects.length > 0;
  if (paths.existingSystem.length && (twoMeters || twoDisconnects) && (twoMeters || !paths.combined.length)) {
    const drawn = [
      twoMeters ? `an existing generation meter (${quoted(paths.existingMeters, 1)}) and a new one (${quoted(paths.newMeters, 1)})` : "",
      twoDisconnects ? `an existing generation disconnect (${quoted(paths.existingDisconnects, 1)}) and a new one (${quoted(paths.newDisconnects, 1)})` : "",
    ].filter(Boolean).join(", and ");
    const ruleItem = input.utilityList?.requirements.find((it) => it.key === "ac_disconnect" && /\b(?:entire|all)\b[^.]{0,60}\b(?:generat|system|source)|\bisolat/i.test(it.quote)) ?? null;
    const ruleLine = ruleItem
      ? ` ${u}'s rule on file: "${ruleItem.quote}".`
      : input.utilityList ? ` No rule from ${u} on one disconnect for all generation is on file.` : " No interconnection rules for this utility are on file.";
    out.push(make("reviewer.plan.multiple-generation-paths", "warning", "utility_nem",
      "Existing and new generation on separate paths",
      `The sheets draw ${drawn}, for an existing system (${quoted(paths.existingSystem, 1)}) and the new one. Utilities commonly require one disconnect (and one generation meter) that isolates all generation on the site, existing and new.${ruleLine}`,
      "Combine the existing and new systems behind one generation disconnect (and meter, where one is required), or state on the one-line how one disconnect isolates all generation; confirm with the utility.",
      ruleItem ? utilityRef(u, ruleItem) : [], ["One-line showing one disconnect that isolates all generation"],
      [...paths.existingSystem.slice(0, 1), ...(twoMeters ? [...paths.existingMeters.slice(0, 1), ...paths.newMeters.slice(0, 1)] : []), ...(twoDisconnects ? [...paths.existingDisconnects.slice(0, 1), ...paths.newDisconnects.slice(0, 1)] : [])]
        .map((q) => evidence(q, "Generation path drawn", `Read on ${q.sheet}.`))));
  }

  // (4) A generator with no transfer means.
  const gen = readGenerator(sheets);
  if (gen.generator.length && !gen.transfer.length) {
    out.push(make("reviewer.plan.generator-not-isolated", "warning", "electrical",
      "Generator on the site with no transfer switch or interlock shown",
      `The sheets name a generator (${quoted(gen.generator, 2)}) but no transfer switch, interlock or other means keeping it from running in parallel with the grid and the PV system.`,
      "Show the generator on the one-line with its transfer switch (open transition / break-before-make) or listed interlock, and how it stays apart from the PV and battery system.",
      [transferRef], ["Generator and its transfer means on the one-line"],
      gen.generator.slice(0, 2).map((q) => evidence(q, "Generator named", `Read on ${q.sheet}; no transfer means named on any sheet.`))));
  }

  // (5) The directory leaves out a source the site has. A CALLOUT: a placard drawn as a map labels its
  // sources as drawing text, which reads exactly like a list, so a source missing from the words may be
  // on the drawing (measured: an approved-first-time set whose map placard never names its generator).
  const dir = readDirectoryList(sheets);
  if (dir.directory && dir.listsInWords) {
    const missing: string[] = [];
    if (input.battery && !dir.names.battery) missing.push("the battery (energy storage system)");
    if (gen.generator.length && !dir.names.generator) missing.push("the generator");
    for (const what of missing) {
      out.push(make("reviewer.plan.directory-source-missing", "callout", "electrical",
        `Check the power-source directory lists ${what.replace(/ \(.*\)$/, "")}`,
        `The directory placard (${dir.directory.sheet}: "${dir.directory.excerpt}") names sources in its text, and ${what}, which the design includes, is not among the words read. If the placard is a drawn map, confirm ${what} is on it.`,
        `Add ${what} and the location of its disconnect to the directory placard.`,
        [directoryRef], ["Directory listing every power source and its disconnect location"],
        [evidence(dir.directory, "Power-source directory", `Read on ${dir.directory.sheet}; ${what} not named.`)]));
    }
  }

  // (6) The utility's own disconnect words, missing from the sheets.
  if (input.utilityList && siting.oneLineDisconnect.length + sheets.filter((s) => GEN_DISCONNECT.test(s.text)).length > 0) {
    const asked = disconnectAttributesAsked(input.utilityList.requirements);
    if (asked.item && asked.attributes.length) {
      const shown = disconnectAttributesShown(sheets);
      const missing = asked.attributes.filter((a) => !shown.has(a));
      if (missing.length) {
        out.push(make("reviewer.utility.disconnect-attributes-not-shown", "warning", "utility_nem",
          `${u}'s AC disconnect requirements not stated on the plans`,
          `${u}'s rule asks for an AC disconnect that is ${asked.attributes.join(", ")}. No sheet says the disconnect is ${missing.join(", ")}.`,
          `State on the one-line (the disconnect callout) and the site plan that the AC disconnect is ${missing.join(", ")}, as ${u} words it, and name the part that is.`,
          utilityRef(u, asked.item), [`AC disconnect described as ${missing.join(", ")}`], []));
      }
    }
  }

  return out;
}
