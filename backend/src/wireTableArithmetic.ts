// CHECK THE WIRE TABLE'S ARITHMETIC (#334).
//
// electricalSizing.ts recomputes ONE circuit: the inverter output circuit the parser names
// (acConductor / pvBreaker). A plan reviewer reads the whole wire / OCPD table, tag by tag, and an
// audit of a live line-side-tap package found the gate silent on what an inspector fails as drawn:
// #2 THWN-2 behind 90 A fuses with a #10 ground (Table 250.122 asks #8 Cu; the tap's supply-side
// bonding jumper is sized from the #2 by Table 250.102(C)(1), #8 Cu), eleven #10 conductors in a
// 3/4" EMT (over 40 % fill), and five 2-pole breakers in an 8-space load center.
//
// This module reads those values straight off the sheet text, deterministically (no vision call,
// no LLM call, no new text to any model) and checks, per wire tag:
//   - the EGC against Table 250.122 for the tag's OCPD (250.122(A): never larger than the circuit
//     conductors);
//   - on a supply-side interconnection, a tag the table itself names as the tap / line side: the
//     supply-side bonding jumper against Table 250.102(C)(1) for the tag's ungrounded conductor;
//   - the conductor's ampacity after the 310.15(C)(1) fill adjustment and 110.14(C) terminations
//     against the tag's OCPD (240.4);
//   - 40 % raceway fill (Chapter 9 Tables 1, 4, 5, 8) ONLY when the tag states the raceway's trade
//     size and type and a count for every conductor;
// and, as a callout, a load center's stated spaces against the breaker poles listed with it.
//
// AN UNCERTAIN READING NEVER PRODUCES A FINDING. A row counts only when its tag is printed ("TAG 3")
// and it states, each under its own label, ONE phase conductor size, ONE ground size and ONE OCPD
// rating. A table pdf.js read column by column puts several sizes in one row's span: that row is
// skipped, not guessed at. A tag read twice with different values (two tables, a revision) is
// skipped. Every message names the values it read and the tag and sheet it read them from.
//
// Severity is "warning" (an inspection failure, not a filing blocker: a misread row must never
// block on its own); the panel-spaces check is a callout. Every id here is in reviewerVision's
// MEASURED_FINDING_IDS: a picture of the table shows it is there, never that it adds up.
import type { CodeReference, ProjectRecord, ReviewerFinding } from "../../shared/src/types";
import type { DesignTextSource } from "./designCriteria";
import { AMPACITY, copiesReplacedText, fillAdjustment, parseConductor, readingOrderDocuments, SMALL_CONDUCTOR_MAX, type ParsedConductor } from "./electricalSizing";
import { nextStandardOcpd } from "./iowaPvWorksheet";
import { sheetIdOf } from "./planAttachmentRead";
import { notCheckedRecord, passRecord } from "./checkRecords";
import { makeRuleBasis } from "../../shared/src/ruleBasis";

export const WIRE_TABLE_FINDING_IDS = [
  "city.elec.wire-table-egc-undersized",
  "city.elec.wire-table-bonding-jumper-undersized",
  "city.elec.wire-table-ocpd-over-ampacity",
  "city.elec.wire-table-raceway-fill",
  "city.elec.panel-spaces-short",
] as const;

const NEC_URL = "https://www.nfpa.org/codes-and-standards/nfpa-70-standard-development/70";
const egcRef: CodeReference = {
  code: "NEC", section: "250.122", title: "Size of equipment grounding conductors",
  adoptionScope: "Equipment grounding conductors of every circuit.", sourceUrl: NEC_URL,
  note: "Not smaller than Table 250.122 for the rating of the overcurrent device ahead of the circuit; 250.122(A): need not be larger than the circuit conductors.",
};
const bondingRef: CodeReference = {
  code: "NEC", section: "250.102(C)(1)", title: "Supply-side bonding jumper size",
  adoptionScope: "Bonding jumpers on the supply side of service (and PV supply-side disconnect) equipment.", sourceUrl: NEC_URL,
  note: "Not smaller than Table 250.102(C)(1) for the largest ungrounded supply conductor; an overcurrent device's rating does not size it.",
};
const ampacityRef: CodeReference = {
  code: "NEC", section: "240.4 / 310.15 / 110.14(C)", title: "Conductor protection against overcurrent",
  adoptionScope: "Every conductor and its overcurrent device.", sourceUrl: NEC_URL,
  note: "The OCPD may not exceed the conductor's ampacity after the 310.15(C)(1) fill adjustment and the 110.14(C) termination limit (next standard size up per 240.4(B); 240.4(D) small-conductor limits).",
};
const fillRef: CodeReference = {
  code: "NEC", section: "Chapter 9, Table 1 (Tables 4, 5, 8)", title: "Raceway fill",
  adoptionScope: "Conductors in conduit and tubing.", sourceUrl: NEC_URL,
  note: "Over two conductors: total conductor area at most 40 percent of the raceway's internal area (Table 4), conductor areas per Table 5 (insulated) and Table 8 (bare).",
};
const spacesRef: CodeReference = {
  code: "NEC", section: "110.3(B)", title: "Installation per listing and labeling",
  adoptionScope: "Panelboards and load centers.", sourceUrl: NEC_URL,
  note: "A load center takes only the breakers, and the number of poles, its listing and label allow; more poles than spaces needs a larger panel or breakers the label lists (tandem / quad).",
};

// Conductor sizes small to large; index order compares sizes.
const SIZES = ["14", "12", "10", "8", "6", "4", "3", "2", "1", "1/0", "2/0", "3/0", "4/0"];
const rank = (size: string): number => SIZES.indexOf(size);

// NEC Table 250.122: OCPD rating (at most) -> minimum EGC [copper, aluminum].
const TABLE_250_122: Array<[number, string, string]> = [
  [15, "14", "12"], [20, "12", "10"], [60, "10", "8"], [100, "8", "6"], [200, "6", "4"], [300, "4", "2"],
  [400, "3", "1"], [500, "2", "1/0"], [600, "1", "2/0"], [800, "1/0", "3/0"], [1000, "2/0", "4/0"],
];
function minEgc(ocpd: number, material: "CU" | "AL"): string | null {
  const row = TABLE_250_122.find(([amps]) => ocpd <= amps);
  return row ? (material === "CU" ? row[1] : row[2]) : null;
}

// NEC Table 250.102(C)(1): largest ungrounded conductor -> minimum bonding jumper [copper, aluminum].
function minSupplyBondingJumper(phase: ParsedConductor, material: "CU" | "AL"): string | null {
  const r = rank(phase.size);
  const bands: Array<[string, string, string]> = phase.material === "CU"
    ? [["2", "8", "6"], ["1/0", "6", "4"], ["3/0", "4", "2"], ["4/0", "2", "1/0"]]
    : [["1/0", "8", "6"], ["3/0", "6", "4"], ["4/0", "4", "2"]];
  const band = bands.find(([upTo]) => r <= rank(upTo));
  return band ? (material === "CU" ? band[1] : band[2]) : null;
}

// NEC Chapter 9 Table 5: approximate area (in^2) of THHN/THWN/THWN-2 and XHHW/XHHW-2 conductors.
const AREA_THWN: Record<string, number> = { "14": 0.0097, "12": 0.0133, "10": 0.0211, "8": 0.0366, "6": 0.0507, "4": 0.0824, "3": 0.0973, "2": 0.1158, "1": 0.1562, "1/0": 0.1855, "2/0": 0.2223, "3/0": 0.2679, "4/0": 0.3237 };
const AREA_XHHW: Record<string, number> = { "14": 0.0139, "12": 0.0181, "10": 0.0243, "8": 0.0437, "6": 0.0590, "4": 0.0814, "3": 0.0962, "2": 0.1146, "1": 0.1534, "1/0": 0.1825, "2/0": 0.2190, "3/0": 0.2642, "4/0": 0.3197 };
// NEC Chapter 9 Table 8: bare SOLID conductor area (the smaller, favourable reading of a bare EGC).
const AREA_BARE: Record<string, number> = { "14": 0.004, "12": 0.006, "10": 0.008, "8": 0.013, "6": 0.021, "4": 0.033 };
// NEC Chapter 9 Table 4: 40 percent of the raceway's internal area (in^2), by trade size.
const RACEWAY_40: Record<string, Record<string, number>> = {
  EMT: { "1/2": 0.122, "3/4": 0.213, "1": 0.346, "1-1/4": 0.598, "1-1/2": 0.814, "2": 1.342 },
  "PVC SCH 40": { "1/2": 0.114, "3/4": 0.203, "1": 0.333, "1-1/4": 0.581, "1-1/2": 0.794, "2": 1.316 },
  "PVC SCH 80": { "1/2": 0.087, "3/4": 0.164, "1": 0.275, "1-1/4": 0.495, "1-1/2": 0.684, "2": 1.15 },
  RMC: { "1/2": 0.125, "3/4": 0.22, "1": 0.355, "1-1/4": 0.61, "1-1/2": 0.829, "2": 1.363 },
  IMC: { "1/2": 0.137, "3/4": 0.235, "1": 0.384, "1-1/4": 0.659, "1-1/2": 0.89, "2": 1.452 },
};

/** The table area of one conductor, or null when its insulation is not one the tables here carry. */
function conductorArea(c: ParsedConductor, role: Role): number | null {
  if (!c.insulation) return role === "ground" ? AREA_BARE[c.size] ?? null : null;
  if (/^(THWN-2|THHN|THWN)$/.test(c.insulation)) return AREA_THWN[c.size] ?? null;
  if (/^(XHHW-2|XHHW)$/.test(c.insulation)) return AREA_XHHW[c.size] ?? null;
  return null;
}

// --- reading one tag's row ----------------------------------------------------------------------

type Role = "phase" | "ground" | "neutral" | "gec" | "noise";
interface Callout { qty: number | null; conductor: ParsedConductor; role: Role; raw: string }
export interface WireTableRow {
  tag: string;
  sheet: string;
  phase: ParsedConductor;
  phaseQty: number | null;
  ground: ParsedConductor;
  ocpd: number;
  supplySide: boolean;
  /** Present only when the row states the raceway and a count for every conductor in it. */
  fill: { raceway: string; tradeSize: string; allowance: number; area: number; parts: string[] } | null;
  neutralLabelled: boolean;
  text: string;
}

const SIZE = String.raw`[1-4]\s*\/\s*0|14|12|10|8|6|4|3|2|1`;
// One conductor callout, with its quantity when printed: "(3) #2", "#10 AWG", "(1) 6 AWG".
const CALLOUT = new RegExp(String.raw`(?:\(\s*(\d{1,2})\s*\)\s*)?(?:#\s*(${SIZE})(?![\d\/])(?:\s*AWG\b)?|\b(${SIZE})\s*AWG\b)`, "g");
const GEC_WORDS = /\bGEC\b|ELECTRODE/;
const GROUND_WORDS = /\b(?:EGC|E\.G\.C|GND|GRD|GROUND(?:ING)?|EQUIP(?:MENT)?\.?\s+GROUND(?:ING)?|BARE|BOND(?:ING)?\s+JUMPER|SSBJ)\b/;
const NEUTRAL_WORDS = /\bNEUT(?:RAL)?\b|\bNEU\b/;
const CONDUCTOR_WORDS = /\b(?:AWG|CU|AL|COPPER|ALUMINUM|THWN-2|THWN|THHN|XHHW-2|XHHW|USE-2|RHW-2|PV\s*WIRE|THW|UF-B|UF|NM-B|TW|TRUNK|CABLE|WIRE|CONDUCTORS?)\b/;
// A label written BEFORE the callout it names: "EGC: #10", "GROUND - (1) #8".
const LEADING_LABEL = /(?:\b(EGC|GND|GRD|GROUND|NEUTRAL|NEUT|GEC))\s*[:=\-–]?\s*$/;

/** Split a row's text into conductor callouts and give each the role its own label says. */
function readCallouts(row: string): Callout[] {
  const matches = [...row.matchAll(CALLOUT)];
  const out: Callout[] = [];
  let carried = "";
  matches.forEach((m, i) => {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const next = i + 1 < matches.length ? matches[i + 1].index ?? row.length : row.length;
    let trailing = row.slice(end, next);
    // A label at the very end of this callout's tail belongs to the NEXT callout.
    const lead = i + 1 < matches.length ? LEADING_LABEL.exec(trailing) : null;
    const nextCarried = lead ? lead[1] : "";
    if (lead) trailing = trailing.slice(0, lead.index);
    const before = i === 0 ? (LEADING_LABEL.exec(row.slice(Math.max(0, start - 20), start))?.[1] ?? "") : carried;
    carried = nextCarried;
    // A cell separator ("|", from normalisePage) or a line break ends the callout's own words too.
    const own = trailing.split(/[,;+&|¶]|\bAND\b|\bWITH\b|\bIN\b/)[0].slice(0, 40);
    const size = (m[2] ?? m[3]).replace(/\s/g, "");
    const label = `${before} ${own}`;
    const conductor = parseConductor(`#${size} AWG ${own}`);
    if (!conductor) return;
    const role: Role = GEC_WORDS.test(label) ? "gec"
      : GROUND_WORDS.test(label) ? "ground"
        : NEUTRAL_WORDS.test(label) ? "neutral"
          : CONDUCTOR_WORDS.test(own) || /AWG/.test(m[0]) ? "phase"
            : "noise";
    out.push({ qty: m[1] ? Number(m[1]) : null, conductor, role, raw: `${m[0]}${own}`.replace(/\s+/g, " ").trim() });
  });
  return out;
}

// The tag's OCPD, only under an OCPD word: "OCPD 90A", "OCPD: 90 A", "(2) 90A FUSES", "20A BREAKER".
// A MAIN breaker's rating is never the row's OCPD.
const OCPD_AFTER = /\b(?:OCPD|FUSES?|FUSED|BREAKER|CB|OVERCURRENT(?:\s+PROTECTION)?)\b\s*(?:\(\s*A\s*\)|RATING)?\s*[:=]?\s*(\d{2,4})\s*A(?:MPS?)?\b/g;
const OCPD_BEFORE = /\b(\d{2,4})\s*A(?:MPS?)?\s*(?:,\s*)?(?:[123]\s*-?\s*P(?:OLE)?\s+)?(?:FUSES?|BREAKERS?|CB|OCPD)\b/g;
function readOcpd(row: string): number[] {
  const values: number[] = [];
  for (const re of [OCPD_AFTER, OCPD_BEFORE]) {
    for (const m of row.matchAll(re)) {
      const at = m.index ?? 0;
      if (/\bMAIN\b[^#]{0,12}$/.test(row.slice(Math.max(0, at - 16), at)) || /\bMAIN\b/.test(m[0])) continue;
      values.push(Number(m[1]));
    }
  }
  return [...new Set(values.filter((v) => v > 0))];
}

// "3/4\" EMT", "1-1/4 IN. PVC SCH 80", "1\" RMC". The inch mark (or IN) is required: a bare "2 EMT"
// is not a trade size anyone can be sure of.
const RACEWAY = /(?<![#\/\d-])(1[-\s]1\/[24]|[13]\/[24]|[12])\s*(?:"|”|″|''|\bIN\b\.?|\bINCH(?:ES)?\b)\s*(?:CONDUIT\s+)?(EMT|PVC|RMC|IMC|RIGID|SCH(?:EDULE)?\.?\s*(?:40|80)\s*PVC)(\s*,?\s*SCH(?:EDULE)?\.?\s*(?:40|80))?/g;
function readRaceway(row: string): Array<{ tradeSize: string; raceway: string }> {
  const seen = new Map<string, { tradeSize: string; raceway: string }>();
  for (const m of row.matchAll(RACEWAY)) {
    const tradeSize = m[1].replace(/\s+/, "-");
    const type = `${m[2]}${m[3] ?? ""}`;
    // Plain "PVC" reads as Schedule 40 — the larger area, the favourable assumption.
    const raceway = /PVC/.test(type) ? (/80/.test(type) ? "PVC SCH 80" : "PVC SCH 40") : /RIGID/.test(type) ? "RMC" : type.trim();
    seen.set(`${tradeSize}|${raceway}`, { tradeSize, raceway });
  }
  return [...seen.values()];
}

// A row names the supply-side segment of a line-side interconnection.
const SUPPLY_ROW = /\bTAP\b|\bLINE[-\s]?SIDE\b|\bSUPPLY[-\s]?SIDE\b|\bSERVICE\s+(?:ENTRANCE\s+)?CONDUCTORS?\b|\bPOINT\s+OF\s+INTERCONNECTION\b|\bPOI\b/;

const TAG_MARK = /\b(?:WIRE\s+|CONDUCTOR\s+|CIRCUIT\s+)?TAG\s*(?:NO\.?\s*|#\s*)?(\d{1,2})\b\s*[:.)\-–]?/g;
const TAG_MARK_ONE = new RegExp(TAG_MARK.source);
// A row ends at the next tag, a notes block, a sentence break, a line break (¶, layout text only),
// or 260 characters.
const ROW_END = /\bNOTES?\b|¶|(?<!\b(?:IN|NO|SCH|MAX|MIN))\.\s/;

// The sheet id a page's title block states: one predicate, shared with the attachment readers.
const sheetOf = sheetIdOf;

// --- the table's header (#416) ------------------------------------------------------------------
//
// The 12-job intake re-run (2026-12-02) found "a wire table is not on the plans" on 12 of 12 jobs
// whose one-line sheet carried one: most tables print the tag as a bare number in its own column
// ("1 | (2) #10 THWN-2 | 20A | #10 EGC | 3/4 EMT") and the OCPD as a bare "20A" under an OCPD
// heading, so a reader that starts a row only at "TAG n" and takes an OCPD only beside an OCPD word
// read zero rows. The header says what the columns are. It is read as the column WORDS it holds, in
// order of first appearance, so a header wrapped over two lines ("CONDUCTOR / SIZE", "OCPD / (A)",
// "EQUIPMENT / GROUND") reads the same as one on a single line.

type Column = "tag" | "conductor" | "ground" | "ocpd" | "amps" | "raceway";
// Tried in this order at each word, so "GROUND CONDUCTOR" is the ground column and "AMPACITY" is
// never the OCPD.
const HEADER_WORDS: Array<[Column, RegExp]> = [
  ["ground", /^(?:EQUIP(?:MENT)?\.?\s+GROUND(?:ING)?(?:\s+CONDUCTOR)?|GROUND(?:ING)?(?:\s+CONDUCTOR)?|EGC|GND|GRD|EQUIP(?:MENT)?\.?\s*GROUND)\b/],
  // One column per phrase: "DERATED AMPACITY" is one column, so the amp columns can be counted (#352).
  // A bare "AMP" heading ("WIRE AMP", "SIZE-TYPE-AMP") is an amp column too.
  ["amps", /^(?:DERATED(?:\s+AMPACITY)?|(?:CONDUCTOR\s+|WIRE\s+)?AMPACITY|(?:MAX(?:IMUM|\.)?\s+)?(?:CONT(?:INUOUS|\.)?\s+)?CURRENT|I\s?MAX|ISC|125\s*%|AMPS?)\b/],
  ["ocpd", /^(?:OCPD|OCP|OVERCURRENT|BREAKER|FUSES?|CB)\b/],
  ["raceway", /^(?:CONDUIT|RACEWAY)\b/],
  ["conductor", /^(?:CONDUCTORS?|WIRES?|CABLES?|PHASE)\b/],
  ["tag", /^(?:TAG|ID|CKT|NO\.|WIRE\s+NO)\b|^#(?=\s|\||$)/],
];

// A header column only a panel schedule / load table has, and the titles those tables carry. A
// plain DESCRIPTION column is not one: wire tables print "TAG | DESCRIPTION | CONDUCTORS" too.
const PANEL_HEADER = /\b(?:LOADS?|POLES?|CIRCUIT\s+DESCRIPTION|LOAD\s+DESCRIPTION|KVA|VA)\b/;
const PANEL_WORDS_TITLE = /\b(?:SUB-?\s?PANEL(?:BOARD)?S?|PANEL(?:BOARD)?S?|LOAD\s*CENTERS?|LOAD\s*CENTRES?|BRANCH\s+CIRCUITS?)\b/g;
const PANEL_TITLE = /\b(?:PANEL(?:BOARD)?\s+SCHEDULE|LOAD\s+(?:CALC(?:ULATION)?S?|SCHEDULE|SUMMARY))\b/;

interface Header {
  columns: Column[];
  /** Every OCPD or amp column, in the order the header prints them, one entry per column (#352): a
   *  row whose amp values are exactly as many is read by position. */
  ampOrder: Array<"ocpd" | "amps">;
  /** The header's cells, each by the column word it holds (null: none), when "|" separates them. */
  cells: Array<Column | null> | null;
}

/** Every column word a run of header text names, in order, repeats included. */
function columnWordsIn(text: string): Column[] {
  const words: Column[] = [];
  for (let i = 0; i < text.length; i++) {
    if (i > 0 && /[A-Z0-9]/.test(text[i - 1]) && text[i] !== "#") continue;
    const rest = text.slice(i);
    const hit = HEADER_WORDS.find(([, re]) => re.test(rest));
    if (!hit) continue;
    words.push(hit[0]);
    i += (hit[1].exec(rest)?.[0].length ?? 1) - 1;
  }
  return words;
}

/** The columns a run of header text names, each once, in order of first appearance. */
function columnsIn(text: string): Column[] {
  return [...new Set(columnWordsIn(text))];
}

// What ends a header looking back from a row: a conductor callout, an amp value or a sentence.
const NOT_HEADER = new RegExp(String.raw`${CALLOUT.source}|\b\d{2,4}\s*A(?:MPS?)?\b|(?<!\b(?:IN|NO|SCH|MAX|MIN|QTY))\.\s|\bNOTES?\b`, "g");

/** The table header standing right before `at`, or null when the text there is not one. */
function headerBefore(page: string, at: number): Header | null {
  let from = Math.max(0, at - 240);
  for (const m of page.slice(from, at).matchAll(NOT_HEADER)) from = Math.max(from, Math.max(0, at - 240) + (m.index ?? 0) + m[0].length);
  const region = page.slice(from, at).replace(/¶/g, " ");
  // A PANEL SCHEDULE or load calculation lists the house's branch circuits (CKT | BREAKER | WIRE |
  // LOAD), not the PV wire table: its rows are never read, and its circuit numbers never stand in
  // for wire tags (Helm's review of #471).
  const lead = page.slice(Math.max(0, from - 40), at).replace(/¶/g, " ");
  if (PANEL_HEADER.test(region) || PANEL_TITLE.test(lead)) return null;
  // A table whose OWN title names a panel, sub-panel, load center or branch circuits ("MAIN PANEL
  // CKT | BREAKER | WIRE ..."): the last such words stand with no wire-table title and no TAG column
  // after them. Text that merely ends in "... MAIN SERVICE PANEL" before a wire table's own title or
  // TAG column does not.
  const panelWords = [...lead.matchAll(PANEL_WORDS_TITLE)].at(-1);
  if (panelWords) {
    const after = lead.slice((panelWords.index ?? 0) + panelWords[0].length);
    if (!TABLE_TITLE.test(after) && !/\bTAG\b/.test(after)) return null;
  }
  const columns = columnsIn(region);
  const has = (c: Column) => columns.includes(c);
  // A header names what the conductors are AND at least one other column.
  if (!((has("conductor") || has("ground")) && (has("tag") || has("ocpd") || has("raceway") || has("amps")))) return null;
  // Each cell by the LAST column word in it: a title run into the first cell ("WIRE TABLE TAG") is
  // the tag cell, "CONDUCTOR AMPACITY" is the ampacity cell.
  const cells = region.includes("|") ? region.split("|").map((c) => columnsIn(c).at(-1) ?? null) : null;
  const ampOrder = columnWordsIn(region).filter((c): c is "ocpd" | "amps" => c === "ocpd" || c === "amps");
  return { columns, cells, ampOrder };
}

/**
 * THE WIRE-TABLE HEADER DETECTOR (#349), exported for any reader that must know a wire table is on a
 * sheet before it reads rows under it: the header standing right before `at` in `text` names what the
 * conductors are (WIRE / CONDUCTOR / GROUND) AND at least one other column (TAG, OCP / OCPD, CONDUIT,
 * AMPACITY / DERATED / CURRENT / AMP). A panel schedule or load table is never one. Returns the
 * columns it names, or null.
 */
// The header words #349 names: a wire / conductor column with an OCP(D) column and a de-rate /
// ampacity column, or a "WIRE TAG #" column. Read within one printed line (reading-order text) or a
// 160-character window (stream text), so words scattered over a sheet never add up to a header.
const HEADER_WIRE = /\b(?:WIRES?|CONDUCTORS?)\b/;
const HEADER_OCP = /\bOCPD?\b|\bOVERCURRENT\b/;
const HEADER_DERATE = /\bDE-?\s?RATE(?:D|S)?\b|\bAMPACITY\b/;
const HEADER_TAG_COLUMN = /\bWIRE\s+TAG\s*(?:#|NO\.?)(?!\s*\d)/;

/**
 * Is a wire table's HEADER printed in this text (#349)? WIRE (or CONDUCTOR) with OCP / OCPD and
 * DE-RATE / AMPACITY / DERATED, or a "WIRE TAG #" column, within one line or a short window. A panel
 * schedule's header never counts. Exported: it tells a not-checked record "a table is on the sheet
 * but its rows could not be read" apart from "no table was found".
 */
export function hasWireTableHeader(text: string): boolean {
  // A line break (a stored layout text's own, or "¶" from pagesOf) ends a printed line.
  const page = normalisePage(String(text ?? "").replace(/^--- PAGE \d+ ---$/gm, "").trim().replace(/\n+/g, " ¶ "));
  const windows = page.includes("¶")
    ? page.split("¶")
    : Array.from({ length: Math.max(1, Math.ceil(page.length / 80)) }, (_, i) => page.slice(i * 80, i * 80 + 160));
  return windows.some((w) => !PANEL_HEADER.test(w) && !PANEL_TITLE.test(w)
    && (HEADER_TAG_COLUMN.test(w) || (HEADER_WIRE.test(w) && HEADER_OCP.test(w) && HEADER_DERATE.test(w))));
}

export function wireTableHeaderBefore(text: string, at = text.length): Column[] | null {
  const page = normalisePage(text.slice(0, at)).trimEnd();
  return headerBefore(page, page.length)?.columns ?? null;
}

// --- reading one row ------------------------------------------------------------------------------

// A bare amp value in a cell: "20A", "20 A", "20 AMPS". Never a conductor size or a quantity.
const BARE_AMPS = /(?<![#\/\d.(])\b(\d{2,4})\s*A(?:MPS?)?\b(?!\s*(?:IC|AIC|KAIC)\b)/g;
// Any amp value, decimals included ("36.4A"), for counting a row's amp cells against the header's.
const AMP_VALUE = /(?<![#\/\d.(])\b(\d{1,4}(?:\.\d{1,3})?)\s*A(?:MPS?)?\b(?!\s*(?:IC|AIC|KAIC)\b)/g;

/** The text of the row's cell under the header's `column`, or null when the cells do not line up. */
function cellUnder(row: string, header: Header, column: Column): string | null {
  if (!header.cells || !row.includes("|")) return null;
  // The header's cells from its tag cell on (a title before it is not a cell); the row's after its tag.
  const tagAt = header.cells.indexOf("tag");
  const heads = (tagAt >= 0 ? header.cells.slice(tagAt + 1) : header.cells).filter((c, i, all) => !(i === all.length - 1 && c == null));
  const cells = row.split("|").map((c) => c.trim());
  if (cells[0] === "") cells.shift();
  if (cells.length && cells[cells.length - 1] === "") cells.pop();
  if (cells.length !== heads.length || heads.filter((c) => c === column).length !== 1) return null;
  return cells[heads.indexOf(column)];
}

/** One row's values, or null when the row does not state ONE phase size, ONE ground size and ONE OCPD. */
/** `line`: the row is one line of reading-order text (#352), so its values stand in the header's
 *  column order. Pdf.js stream text is never read by position: a "row" there is the span between two
 *  tags, and a table written column by column interleaves its columns in it. */
function readRow(row: string, tag: string, sheet: string, header: Header | null, supplySideProject: boolean, line = false): WireTableRow | null {
  const callouts = readCallouts(row);
  let phases = callouts.filter((c) => c.role === "phase");
  let grounds = callouts.filter((c) => c.role === "ground");
  const distinct = (cs: Callout[]) => new Set(cs.map((c) => `${c.conductor.size}|${c.conductor.material}`));
  // A ground column with no label in the row: on a table whose cells are separated, two conductor
  // callouts in two different cells, and a header naming the conductors BEFORE the ground, the later
  // callout is the ground. Without separators, or with any doubt, the row stays unread.
  if (!grounds.length && phases.length === 2 && header && header.columns.includes("ground") && header.columns.includes("conductor")
      && header.columns.indexOf("conductor") < header.columns.indexOf("ground")) {
    const cellOf = (c: Callout) => (row.slice(0, row.indexOf(c.raw)).match(/\|/g) ?? []).length;
    if (row.includes("|") && cellOf(phases[0]) !== cellOf(phases[1])) {
      grounds = [{ ...phases[1], role: "ground" }];
      phases = [phases[0]];
    } else if (line && !row.includes("|") && !phases[1].conductor.insulation && (phases[1].qty == null || phases[1].qty === 1)) {
      // IN THE HEADER'S COLUMN ORDER, NO SEPARATORS (#352): reading-order text puts a row's cells on
      // one line with spaces between ("1 2 #10 THWN-2 ... #10 CU 50 FT"). The later callout stands in
      // the ground column only when it names no insulation and no count above one, the way a ground
      // is printed; a second insulated or counted conductor is a second phase size, and the row stays
      // unread.
      grounds = [{ ...phases[1], role: "ground" }];
      phases = [phases[0]];
    }
  }
  let ocpd = readOcpd(row);
  // A bare amp value is the OCPD only under a header with an OCPD column and NO other amp column
  // (an ampacity or current column would make two bare amp values a guess).
  // With an ampacity / current column too, the OCPD is the bare amp value in the OCPD cell, read by
  // position, and only when the header's cells and the row's cells line up one to one.
  const ocpdCell = !ocpd.length && header?.columns.includes("ocpd") && header.columns.includes("amps") ? cellUnder(row, header, "ocpd") : null;
  if (ocpdCell != null) {
    const bare = [...ocpdCell.matchAll(BARE_AMPS)].map((m) => Number(m[1])).filter((v) => v >= 10 && v <= 1200);
    ocpd = [...new Set(bare)];
  }
  // BY POSITION, NO SEPARATORS (#352): under a header with an OCPD column and amp columns, a row that
  // prints exactly one amp value per amp column (in the header's order) takes the OCPD column's value.
  // One value more or fewer is a guess: nothing is read.
  if (line && !ocpd.length && ocpdCell == null && header && header.ampOrder.filter((c) => c === "ocpd").length === 1 && header.columns.includes("amps") && !row.includes("|")) {
    const values = [...row.matchAll(AMP_VALUE)].map((m) => Number(m[1]));
    const v = values.length === header.ampOrder.length ? values[header.ampOrder.indexOf("ocpd")] : NaN;
    if (Number.isInteger(v) && v >= 10 && v <= 1200) ocpd = [v];
  }
  if (!ocpd.length && header?.columns.includes("ocpd") && !header.columns.includes("amps")) {
    const bare = [...row.matchAll(BARE_AMPS)]
      .filter((m) => !/\bMAIN\b[^#|]{0,12}$/.test(row.slice(Math.max(0, (m.index ?? 0) - 16), m.index ?? 0)))
      .map((m) => Number(m[1]))
      .filter((v) => v >= 10 && v <= 1200);
    ocpd = [...new Set(bare)];
  }
  if (distinct(phases).size !== 1 || distinct(grounds).size !== 1 || ocpd.length !== 1) return null;
  const phase = phases[0];
  const ground = grounds[0];
  const all = [...phases, ...grounds, ...callouts.filter((c) => c.role !== "phase" && c.role !== "ground")];
  // Fill: the raceway stated once, and a count printed for every conductor in the row.
  let fill: WireTableRow["fill"] = null;
  const raceways = readRaceway(row);
  const counted = all.filter((c) => c.role !== "noise" && c.role !== "gec");
  if (raceways.length === 1 && counted.every((c) => c.qty != null && c.qty > 0)) {
    const { tradeSize, raceway } = raceways[0];
    const allowance = RACEWAY_40[raceway]?.[tradeSize];
    const areas = counted.map((c) => conductorArea(c.conductor, c.role));
    const total = counted.reduce((n, c) => n + (c.qty ?? 0), 0);
    if (allowance && total > 2 && areas.every((a) => a != null)) {
      fill = {
        raceway, tradeSize, allowance,
        area: counted.reduce((sum, c, k) => sum + (c.qty ?? 0) * (areas[k] as number), 0),
        parts: counted.map((c, k) => `${c.qty} x #${c.conductor.size}${c.conductor.insulation ? ` ${c.conductor.insulation}` : " bare"} (${areas[k]} in²)`),
      };
    }
  }
  return {
    tag, sheet,
    phase: phase.conductor, phaseQty: phase.qty, ground: ground.conductor, ocpd: ocpd[0],
    supplySide: supplySideProject && SUPPLY_ROW.test(row),
    fill, neutralLabelled: callouts.some((c) => c.role === "neutral"),
    text: row.replace(/\s*¶\s*/g, " ").trim(),
  };
}

// --- finding the rows ----------------------------------------------------------------------------

// A tag printed as a bare number at the start of a row: "1 | ...", "| 2 | ...", "3: ...". Never a
// quantity ("(2)", "2 #10"), a size ("#10", "3/4", "1-1/4"), an amp, volt, pole, inch or spaces value,
// and never the number of a "TAG n" mark (that reader takes those).
const BARE_TAG = /(?<=^|[\s|¶])(?<!\b(?:STRING|INVERTER|INV|CIRCUIT|BRANCH|MPPT|NOTE|SHEET|PAGE|PANEL|ARRAY|PHASE|TYPE|SCH|SCHEDULE|ZONE|UNIT|OF|NO\.?|TAG|DETAIL|SECTION|E|PV)[\s#-]*)(\d{1,2})(?=\s*[|¶:.)\-–]?(?:\s|$))(?!\s*[:.)\-–]?\s*(?:A\b|AMPS?\b|AWG\b|IN\b|INCH|"|”|″|''|'|-\s?\d|\/|P\b|POLES?\b|SPACES?\b|V\b|VAC\b|VDC\b|KW\b|W\b|FT\b|FEET\b|%|°|MM\b|X\b|#|SETS?\b|PARALLEL\b|OF\b))/g;

/** A page's text as the readers take it: upper case, cell separators as "|", one space. */
function normalisePage(text: string): string {
  return text.toUpperCase()
    .replace(/[│┃¦‖•\t]/g, " | ")
    .replace(/\s+/g, " ");
}

export interface WireTablesRead {
  rows: WireTableRow[];
  /** Every table the sheets show (a header, or "TAG n" rows), read or not: the not-checked record
   *  says "could not be read" for these and "not found in the plan text" only when there are none. */
  tables: Array<{ sheet: string; ocpdStated: boolean }>;
}

/** Every wire-table row the sheets state clearly enough to check, and the tables found. */
export function readWireTables(pages: Array<{ label: string; text: string }>, supplySideProject: boolean): WireTablesRead {
  const byTag = new Map<string, WireTableRow[]>();
  const tables: WireTablesRead["tables"] = [];
  const keep = (read: WireTableRow | null) => { if (read) byTag.set(read.tag, [...(byTag.get(read.tag) ?? []), read]); };
  for (const { label, text } of pages) {
    const page = normalisePage(text);
    const sheet = sheetOf(page) || label;
    // Reading-order text (a layout page, rows ending at "¶"): each row is one printed line.
    const layout = page.includes("¶");
    // (1) "TAG n" rows. The header before the first mark, when there is one, names the columns.
    const marks = [...page.matchAll(TAG_MARK)];
    const markHeader = marks.length ? headerBefore(page, marks[0].index ?? 0) : null;
    let markOcpd = Boolean(markHeader?.columns.includes("ocpd"));
    marks.forEach((mark, i) => {
      const start = (mark.index ?? 0) + mark[0].length;
      let row = page.slice(start, i + 1 < marks.length ? marks[i + 1].index : page.length).slice(0, 260);
      const cut = ROW_END.exec(row);
      if (cut) row = row.slice(0, cut.index);
      if (readOcpd(row).length) markOcpd = true;
      keep(readRow(row, mark[1], sheet, markHeader, supplySideProject, layout));
    });
    if (marks.length) tables.push({ sheet, ocpdStated: markOcpd });
    // (2) Bare-number rows under a header: the tags run in sequence (n, n+1, ...), at least two rows.
    const tokens = [...page.matchAll(BARE_TAG)]
      .map((m) => ({ value: Number(m[1]), at: m.index ?? 0, end: (m.index ?? 0) + m[0].length }))
      .filter((t) => t.value > 0 && !/\bTAG\s*(?:NO\.?\s*|#\s*)?$/.test(page.slice(Math.max(0, t.at - 12), t.at)));
    // A tag is its own cell: a separator (or a line break) stands right before it or right after it.
    const atCellEdge = (t: { at: number; end: number }) => /(?:^|[|¶])\s*$/.test(page.slice(Math.max(0, t.at - 4), t.at)) || /^\s*[:.)\-–]?\s*[|¶]/.test(page.slice(t.end, t.end + 6));
    let after = -1;
    for (const first of tokens) {
      if (first.at <= after) continue;
      const header = headerBefore(page, first.at);
      if (!header) continue;
      // On a table whose cells are separated, a tag stands at a cell edge: "STRING 2" inside a cell
      // is never the next row.
      const separated = (page.slice(first.end, first.end + 120).match(/\|/g) ?? []).length >= 2;
      const rows = [first];
      for (const t of tokens) {
        if (t.at > rows[rows.length - 1].at && t.value === rows[rows.length - 1].value + 1 && (!separated || atCellEdge(t))) rows.push(t);
      }
      if (rows.length < 2) continue;
      let ocpdStated = header.columns.includes("ocpd");
      const lengths: number[] = [];
      const rowText = (from: number, to: number) => {
        const row = page.slice(from, to).slice(0, 260);
        const cut = ROW_END.exec(row);
        return cut ? row.slice(0, cut.index) : row;
      };
      rows.forEach((t, k) => {
        if (k + 1 < rows.length) {
          const row = rowText(t.end, rows[k + 1].at);
          lengths.push(row.length);
          if (readOcpd(row).length) ocpdStated = true;
          keep(readRow(row, String(t.value), sheet, header, supplySideProject, layout));
          return;
        }
        // THE LAST ROW has no next tag to end it, and the sheet's next words (a note, "GROUNDING
        // ELECTRODE ...") would join it. It is read at about the length of the longest row above it,
        // and once more at exactly that length when the longer reading is not one clean row. A cut
        // only ever removes words, so it never makes a row that the words do not state.
        const longest = Math.max(...lengths);
        const wide = rowText(t.end, t.end + Math.round(longest * 1.25) + 10);
        if (readOcpd(wide).length) ocpdStated = true;
        let stop = t.end + longest + 4;
        while (stop < page.length && /\S/.test(page[stop])) stop++; // never cut a word in two
        const narrow = rowText(t.end, stop);
        keep(readRow(wide, String(t.value), sheet, header, supplySideProject, layout) ?? readRow(narrow, String(t.value), sheet, header, supplySideProject, layout));
      });
      tables.push({ sheet, ocpdStated });
      after = rows[rows.length - 1].at;
    }
    // (2b) ROWS WITH NO INDEX AT ALL (#352): a WIRE / OCP / ... / WIRE SIZE-TYPE-AMP table names each
    // row by its circuit ("DC STRINGS", "INVERTER OUTPUT"), not a number. Only in reading-order text,
    // where a row is a line: under a detected header, each following line that is not already a TAG
    // or numbered row is read on its own, and a line that does not state one phase size, one ground
    // size and one OCPD is skipped. The run ends at a notes block, a table title, or a line with no
    // conductor callout. Such a row is named by its place under the header ("Row 2").
    if (layout) {
      const lines: Array<{ at: number; text: string }> = [];
      let at = 0;
      for (const part of page.split("¶")) { lines.push({ at, text: part }); at += part.length + 1; }
      const numbered = (t: string) => /^\s*\d{1,2}\b/.test(t) || TAG_MARK_ONE.test(t);
      const hasCallout = (t: string) => new RegExp(CALLOUT.source).test(t);
      for (let i = 0; i + 1 < lines.length; i++) {
        if (hasCallout(lines[i].text) || !hasCallout(lines[i + 1].text) || numbered(lines[i + 1].text)) continue;
        const header = headerBefore(page, lines[i + 1].at);
        if (!header) continue;
        let k = 0;
        let read = 0;
        let ocpdStated = header.columns.includes("ocpd");
        let j = i + 1;
        for (; j < lines.length; j++) {
          const line = lines[j].text;
          if (!hasCallout(line) || numbered(line) || /\bNOTES?\b/.test(line) || TABLE_TITLE.test(line)) break;
          k++;
          if (readOcpd(line).length) ocpdStated = true;
          const row = readRow(line, `row ${k}`, sheet, header, supplySideProject, true);
          if (row) { read++; keep(row); }
        }
        if (k) tables.push({ sheet, ocpdStated: ocpdStated || read > 0 });
        i = j - 1;
      }
    }
    // (3) A header with no row read under it still says a table is there.
    if (!tables.some((t) => t.sheet === sheet) && (TABLE_TITLE.test(page) || hasWireTableHeader(page))) tables.push({ sheet, ocpdStated: /\bOCPD?\b|\bOVERCURRENT\b|\bBREAKER\b|\bFUSE/.test(page) });
  }
  const rows: WireTableRow[] = [];
  for (const reads of byTag.values()) {
    const key = (r: WireTableRow) => JSON.stringify([r.phase, r.phaseQty, r.ground, r.ocpd, r.supplySide, r.fill]);
    // The same tag read twice with different values: a second table or a revision. Not a guess.
    if (new Set(reads.map(key)).size === 1) rows.push(reads[0]);
  }
  // Printed tags in number order, then rows with no tag in their order under the header.
  const order = (r: WireTableRow) => (/^row /.test(r.tag) ? 1000 + Number(r.tag.slice(4)) : Number(r.tag));
  return { rows: rows.sort((a, b) => order(a) - order(b)), tables };
}

// A wire / conductor / conduit schedule's title, for a table no row of which could be read.
const TABLE_TITLE = /\b(?:WIRE|WIRING|CONDUCTOR|CONDUIT|CABLE)(?:\s+AND\s+(?:CONDUIT|CONDUCTOR|WIRE)S?)?\s+(?:SCHEDULE|TABLE|CHART)\b/;

/** Every wire-table row the sheets state clearly enough to check; ambiguous rows are left out. */
export function readWireTableRows(pages: Array<{ label: string; text: string }>, supplySideProject: boolean): WireTableRow[] {
  return readWireTables(pages, supplySideProject).rows;
}

// --- load center spaces against breaker poles ---------------------------------------------------

const SPACES = /\b(\d{1,2})\s*-?\s*SPACES?\b/g;
const PANEL_WORDS = /\bLOAD\s*CENTER\b|\bPANEL(?:BOARD)?\b|\bCOMBINER\b|\bSUB-?PANEL\b/;
const BREAKER_SET = /\(\s*(\d{1,2})\s*\)\s*(?:(\d{2,3})\s*A(?:MPS?)?\s*,?\s*)?([123])\s*-?\s*P(?:OLE)?\b(?:\s*,?\s*(\d{2,3})\s*A(?:MPS?)?\b)?/g;
const POLE_SAVERS = /\bTANDEM|\bQUAD|\bTWIN\b|\bDUPLEX\b|\bHALF[-\s]?SIZE|\bTHIN\b/;

interface PanelRead { spaces: number; poles: number; sets: string[]; sheet: string }
function readPanelSpaces(pages: Array<{ label: string; text: string }>): PanelRead[] {
  const out: PanelRead[] = [];
  for (const { label, text } of pages) {
    const page = text.toUpperCase().replace(/\s+/g, " ");
    const sheet = sheetOf(page) || label;
    for (const m of page.matchAll(SPACES)) {
      const at = m.index ?? 0;
      const from = Math.max(0, at - 160);
      let lo = from;
      let hi = Math.min(page.length, at + m[0].length + 160);
      // The window stays inside the statement: a sentence break or another spaces statement ends it.
      for (const stop of page.slice(lo, at).matchAll(/\.\s|\b\d{1,2}\s*-?\s*SPACES?\b/g)) lo = Math.max(lo, from + (stop.index ?? 0) + stop[0].length);
      const stopAfter = page.slice(at + m[0].length, hi).search(/\.\s|\b\d{1,2}\s*-?\s*SPACES?\b/);
      if (stopAfter >= 0) hi = at + m[0].length + stopAfter;
      const window = page.slice(lo, hi);
      if (!PANEL_WORDS.test(window) || !/BREAKER/.test(window) || POLE_SAVERS.test(window)) continue;
      const sets = [...window.matchAll(BREAKER_SET)];
      if (!sets.length) continue;
      const poles = sets.reduce((n, s) => n + Number(s[1]) * Number(s[3]), 0);
      const spaces = Number(m[1]);
      if (spaces > 0 && poles > spaces) out.push({ spaces, poles, sets: sets.map((s) => s[0].trim()), sheet });
    }
  }
  const seen = new Set<string>();
  return out.filter((p) => {
    const k = `${p.spaces}|${p.poles}|${p.sets.join(",")}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// --- the findings ---------------------------------------------------------------------------------

export interface WireTableOptions {
  /** Per-document texts (one per uploaded document); the snapshot's plan-set text is read too. */
  documentTexts?: DesignTextSource[];
  /** Each document's stored READING-ORDER text (#351, repository.designDocumentLayoutTexts), read in
   *  place of its stream text where present: a table written column by column reads as rows there.
   *  Deterministic readers only, never a prompt. */
  layoutTexts?: DesignTextSource[];
  /** The interconnection classifies as SUPPLY (line) side only — the tap's bonding jumper is then
   *  sized by 250.102(C)(1) on a row the table names as the tap. */
  supplySide?: boolean;
  cite?: (code: string, fallback: CodeReference) => CodeReference;
}

const desc = (c: ParsedConductor): string => `#${c.size} ${c.material}${c.insulation ? ` ${c.insulation}` : ""}`;
// A row read with no printed tag (#352) is named by its place under the header: "Row 2".
const where = (r: WireTableRow): string => `${/^row /.test(r.tag) ? `Row ${r.tag.slice(4)}` : `Tag ${r.tag}`}${r.sheet ? ` (${r.sheet})` : ""}`;
const fmt = (n: number, d = 3): string => String(Math.round(n * 10 ** d) / 10 ** d);

function finding(input: Omit<ReviewerFinding, "category" | "installerCallout">): ReviewerFinding {
  return { ...input, category: "electrical", installerCallout: true };
}

// A reading-order (layout) text marks each page "--- PAGE n ---" and keeps one table row per line.
const PAGE_MARKER = /^--- PAGE \d+ ---$/m;

/** The sheet texts, split into pages. pdf.js text is one line per page; a layout text's pages are
 *  cut at their markers and keep each line break as "¶", a row's end (#416). */
function pagesOf(project: ProjectRecord, documentTexts: DesignTextSource[], layoutTexts?: DesignTextSource[]): Array<{ label: string; text: string }> {
  // A document's reading-order text replaces its stream text (#351); the snapshot's copy of a
  // replaced stream text is left out, so a sheet is not read twice in two orders.
  const { docs, replaced } = readingOrderDocuments(documentTexts, layoutTexts);
  const planSetText = String(project.parserSnapshot?.planSetExtractedText ?? "");
  const sources = [
    ...docs.map((d) => ({ label: d.label, text: String(d.text ?? "") })),
    ...(replaced.length && copiesReplacedText(planSetText, replaced) ? [] : [{ label: "Uploaded plan-set document text", text: planSetText }]),
  ];
  return sources.flatMap((s) => (PAGE_MARKER.test(s.text)
    ? s.text.split(/^--- PAGE \d+ ---$/m).map((page) => page.trim().split(/\n+/).join(" ¶ "))
    : s.text.split(/\n/)).map((text) => ({ label: s.label, text })).filter((p) => p.text.trim()));
}

export function evaluateWireTableFindings(project: ProjectRecord, opts: WireTableOptions = {}): ReviewerFinding[] {
  const cite = opts.cite ?? ((_code: string, fallback: CodeReference) => fallback);
  // CHECK RECORDS (review-audit draft 07, checkRecords.ts): each table check that ran clean, and one
  // "not checked" when no wire table row could be read at all. Display only.
  const basis = (ref: CodeReference) => { const c = cite("NEC", ref); return makeRuleBasis("model_code", `NEC ${c.section}`, c.sourceUrl); };
  const pages = pagesOf(project, opts.documentTexts ?? [], opts.layoutTexts);
  const { rows, tables } = pages.length ? readWireTables(pages, opts.supplySide === true) : { rows: [], tables: [] };
  if (!rows.length) {
    // WHY NO ROW (#416, #349): "not found in the plan text" only when the sheets were read and no table
    // header or row was found. A table the reader found (a header) and could not read, or no sheet text
    // at all, is "could not be read" and names the sheet; a table that lists no OCPD for any tag (a
    // conduit-only schedule) is missing that input, said as such.
    const sheets = [...new Set(tables.map((t) => t.sheet))].slice(0, 4).join(", ");
    const gap = !pages.length
      ? { inputs: [], unread: ["the plan-set sheet text (no text was extracted to look for a wire table in)"] }
      : !tables.length
        ? { inputs: ["a wire-table header or row (conductor, OCPD, ground and raceway per tag)"] }
        : tables.some((t) => t.ocpdStated)
          ? { inputs: [], unread: [`the rows of the wire table on ${sheets} (a table is on the sheet, but no row read as one conductor size, one ground size and one OCPD per tag; a person checks it)`] }
          : { inputs: [`the OCPD rating per wire tag (the conductor schedule on ${sheets} lists none)`] };
    return [notCheckedRecord({
      ruleId: "city.elec.wire-table", category: "electrical", title: "Wire table arithmetic (EGC, ampacity vs OCPD, raceway fill)",
      ...gap, codeReferences: [cite("NEC", egcRef), cite("NEC", ampacityRef)], ruleBasis: basis(egcRef),
    })];
  }
  const out: ReviewerFinding[] = [];
  const records: ReviewerFinding[] = [];

  // (a) EGC against Table 250.122, or (on the tap) the supply-side bonding jumper against 250.102(C)(1).
  const egcShort: string[] = [];
  const bondShort: string[] = [];
  const egcOk: string[] = [];
  const bondOk: string[] = [];
  for (const r of rows) {
    const g = r.ground;
    if (r.supplySide) {
      const need = minSupplyBondingJumper(r.phase, g.material);
      if (need && rank(g.size) >= rank(need)) bondOk.push(`${where(r)}: #${g.size} ${g.material} >= #${need} ${g.material} for ${desc(r.phase)}`);
      if (need && rank(g.size) < rank(need)) {
        bondShort.push(`${where(r)}: ungrounded ${desc(r.phase)} on the supply side -> Table 250.102(C)(1) requires at least #${need} ${g.material}; the table shows a #${g.size} ${g.material} ground`);
      }
      continue;
    }
    let need = minEgc(r.ocpd, g.material);
    // 250.122(A): the EGC need not be larger than the circuit conductors (same material only).
    if (need && g.material === r.phase.material && rank(r.phase.size) < rank(need)) need = r.phase.size;
    if (need && rank(g.size) >= rank(need)) egcOk.push(`${where(r)}: #${g.size} ${g.material} EGC >= #${need} ${g.material} behind ${r.ocpd} A`);
    if (need && rank(g.size) < rank(need)) {
      egcShort.push(`${where(r)}: ${desc(r.phase)} behind a ${r.ocpd} A OCPD -> Table 250.122 requires at least #${need} ${g.material}; the table shows a #${g.size} ${g.material} EGC`);
    }
  }
  if (!egcShort.length && egcOk.length) {
    records.push(passRecord({ ruleId: "city.elec.wire-table-egc-undersized", category: "electrical", title: "Equipment grounding conductors against Table 250.122", codeReferences: [cite("NEC", egcRef)], ruleBasis: basis(egcRef), arithmetic: `250.122, from the plan set's own wire table: ${egcOk.join("; ")}.` }));
  }
  if (!bondShort.length && bondOk.length) {
    records.push(passRecord({ ruleId: "city.elec.wire-table-bonding-jumper-undersized", category: "electrical", title: "Supply-side bonding jumper against Table 250.102(C)(1)", codeReferences: [cite("NEC", bondingRef)], ruleBasis: basis(bondingRef), arithmetic: `250.102(C)(1), from the plan set's own wire table: ${bondOk.join("; ")}.` }));
  }
  if (egcShort.length) {
    out.push(finding({
      id: "city.elec.wire-table-egc-undersized",
      severity: "warning",
      title: "Equipment grounding conductor smaller than Table 250.122 for its OCPD",
      message: `250.122, from the plan set's own wire table: ${egcShort.join("; ")}. Values as read from the sheet text; confirm against the sheet.`,
      cityFeedback: "The equipment grounding conductor shown is smaller than NEC Table 250.122 requires for the overcurrent device protecting the circuit. Upsize the EGC and update the wire table.",
      designTeamAction: "Upsize the EGC on each listed tag to at least the Table 250.122 size for its OCPD and revise the wire table / three-line.",
      evidenceNeeded: ["Wire table: OCPD rating, conductor size and EGC size per tag"],
      codeReferences: [cite("NEC", egcRef)],
    }));
  }
  if (bondShort.length) {
    out.push(finding({
      id: "city.elec.wire-table-bonding-jumper-undersized",
      severity: "warning",
      title: "Supply-side bonding jumper smaller than Table 250.102(C)(1)",
      message: `250.102(C)(1), from the plan set's own wire table on a supply-side (line-side tap) interconnection: ${bondShort.join("; ")}. On the supply side the jumper is sized from the ungrounded conductor, not from an OCPD. Values as read from the sheet text; confirm against the sheet.`,
      cityFeedback: "The bonding conductor on the supply side of the PV disconnect is smaller than NEC Table 250.102(C)(1) requires for the ungrounded conductors. Upsize it and update the wire table.",
      designTeamAction: "Size the supply-side bonding jumper from the largest ungrounded tap conductor per Table 250.102(C)(1) and revise the wire table / three-line.",
      evidenceNeeded: ["Wire table: tap conductor size and bonding jumper / ground size"],
      codeReferences: [cite("NEC", bondingRef)],
    }));
  }

  // (b) Conductor ampacity after fill and terminations against the tag's OCPD. The inverter output
  // circuit electricalSizing already recomputes (with the design ambient) is not repeated here.
  const sizedConductor = parseConductor(String(project.parserSnapshot?.acConductor ?? ""));
  const sizedBreaker = Number.parseFloat(String(project.parserSnapshot?.pvBreaker ?? ""));
  const overAmpacity: string[] = [];
  const ampacityOk: string[] = [];
  for (const r of rows) {
    const c = r.phase;
    if (sizedConductor && sizedConductor.size === c.size && sizedConductor.material === c.material && sizedBreaker === r.ocpd) continue;
    const column = c.column ?? 90;
    const base = AMPACITY[c.material][c.size][column === 60 ? 0 : column === 75 ? 1 : 2];
    // A stated count may include a neutral that 310.15(E) does not count; with no neutral labelled
    // apart, one is assumed (the favourable reading).
    const counted = r.phaseQty != null ? (r.neutralLabelled ? r.phaseQty : r.phaseQty - 1) : null;
    const factor = counted != null ? fillAdjustment(counted) : 1;
    const derated = base * factor;
    const terminal = AMPACITY[c.material][c.size][column === 60 ? 0 : 1];
    const ampacity = Math.min(derated, terminal);
    const small = SMALL_CONDUCTOR_MAX[c.material][c.size];
    const maxOcpd = Math.min(nextStandardOcpd(ampacity) ?? Infinity, small ?? Infinity);
    if (r.ocpd <= maxOcpd + 1e-9) ampacityOk.push(`${where(r)}: ${desc(c)} ${fmt(ampacity, 2)} A, largest permitted OCPD ${maxOcpd} A >= ${r.ocpd} A`);
    if (r.ocpd > maxOcpd + 1e-9) {
      overAmpacity.push(`${where(r)}: ${desc(c)}${c.insulation ? "" : " (insulation not stated; 90 C column assumed)"} ${base} A (Table 310.16, ${column} C)${counted != null ? ` x ${factor} for ${counted} current-carrying conductors` : ""} = ${fmt(derated, 2)} A${ampacity < derated ? `, ${fmt(ampacity, 2)} A at ${column === 60 ? 60 : 75} C terminations (110.14(C))` : ""}; largest permitted OCPD ${maxOcpd} A${small != null && small <= maxOcpd ? " (240.4(D))" : ""}, but the table shows ${r.ocpd} A`);
    }
  }
  if (!overAmpacity.length && ampacityOk.length) {
    records.push(passRecord({ ruleId: "city.elec.wire-table-ocpd-over-ampacity", category: "electrical", title: "Wire table OCPD within each conductor's adjusted ampacity", codeReferences: [cite("NEC", ampacityRef)], ruleBasis: basis(ampacityRef), arithmetic: `240.4 / 310.15, from the plan set's own wire table (30 C ambient assumed): ${ampacityOk.join("; ")}.` }));
  }
  if (overAmpacity.length) {
    out.push(finding({
      id: "city.elec.wire-table-ocpd-over-ampacity",
      severity: "warning",
      title: "Wire table OCPD larger than the conductor's adjusted ampacity",
      message: `240.4 / 310.15, from the plan set's own wire table (30 C ambient assumed): ${overAmpacity.join("; ")}. Values as read from the sheet text; confirm against the sheet.`,
      cityFeedback: "A conductor in the wire table is not protected by the overcurrent device shown once conduit fill and termination limits are applied. Upsize the conductor or reduce the OCPD.",
      designTeamAction: "Upsize the listed conductors (or reduce the OCPD where 125 percent of the load allows) and show the ampacity calculation in the wire table.",
      evidenceNeeded: ["Wire table: conductor size, insulation, count per raceway and OCPD per tag"],
      codeReferences: [cite("NEC", ampacityRef)],
    }));
  }

  // (c) 40 percent raceway fill, only where the tag states the raceway and every conductor's count.
  const overFill = rows.filter((r) => r.fill && r.fill.area > r.fill.allowance + 1e-9).map((r) => {
    const f = r.fill!;
    return `${where(r)}: ${f.parts.join(" + ")} = ${fmt(f.area)} in² in a ${f.tradeSize}" ${f.raceway}, above its 40 % allowance of ${f.allowance} in² (Chapter 9 Table 4)`;
  });
  const fillOk = rows.filter((r) => r.fill && r.fill.area <= r.fill.allowance + 1e-9).map((r) => `${where(r)}: ${fmt(r.fill!.area)} in² <= ${r.fill!.allowance} in² in a ${r.fill!.tradeSize}" ${r.fill!.raceway}`);
  if (!overFill.length && fillOk.length) {
    records.push(passRecord({ ruleId: "city.elec.wire-table-raceway-fill", category: "electrical", title: "Raceway fill within 40 percent", codeReferences: [cite("NEC", fillRef)], ruleBasis: basis(fillRef), arithmetic: `Chapter 9 Table 1, from the plan set's own wire table: ${fillOk.join("; ")}.` }));
  }
  if (overFill.length) {
    out.push(finding({
      id: "city.elec.wire-table-raceway-fill",
      severity: "warning",
      title: "Raceway over 40 percent fill in the wire table",
      message: `Chapter 9 Table 1, from the plan set's own wire table: ${overFill.join("; ")}. Values as read from the sheet text; confirm against the sheet.`,
      cityFeedback: "The conductors listed for a raceway exceed the 40 percent fill NEC Chapter 9 Table 1 allows. Use a larger raceway or split the circuits.",
      designTeamAction: "Upsize the raceway (or split the circuits) for each listed tag and revise the wire table.",
      evidenceNeeded: ["Wire table: raceway trade size and type, conductor count, size and insulation per tag"],
      codeReferences: [cite("NEC", fillRef)],
    }));
  }

  // (d) A load center's stated spaces against the breaker poles listed with it (callout).
  const panels = readPanelSpaces(pages);
  if (panels.length) {
    out.push(finding({
      id: "city.elec.panel-spaces-short",
      severity: "callout",
      title: "Load center has fewer spaces than the breaker poles listed for it",
      message: `110.3(B): ${panels.map((p) => `${p.sheet ? `${p.sheet}: ` : ""}load center stated as ${p.spaces} spaces, listed with ${p.sets.join(" + ")} = ${p.poles} poles`).join("; ")}. More poles than spaces needs a larger load center or tandem / quad breakers its label lists. Values as read from the sheet text; confirm against the sheet.`,
      cityFeedback: "The load center shown does not have enough spaces for the breakers listed. Show a larger load center or breakers listed for it (tandem / quad).",
      designTeamAction: "Revise the combiner / load center selection or specify listed tandem / quad breakers, and update the SLD.",
      evidenceNeeded: ["Load center spaces and the breakers (quantity and poles) installed in it"],
      codeReferences: [cite("NEC", spacesRef)],
    }));
  }
  return [...out, ...records];
}
