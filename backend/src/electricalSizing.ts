// RECOMPUTE THE ELECTRICAL SIZING FROM THE SLD'S OWN NUMBERS (#144).
//
// The gate used to read the plan's calcs and ask whether they were PRESENT. A city plan checker
// redoes the arithmetic: the 705.12 busbar screen with the inverter's real output current, the
// inverter output circuit's OCPD against 1.25 x its current and against the conductor's ampacity
// after the 310.15 corrections, the string's cold-weather Voc against the inverter and the 690.7
// 600 V ceiling, and (advisory) the voltage drop on a stated run. This module does that, from
// values the parser already captures plus the sheet text — no vision call, no LLM call.
//
// SEVERITY IS ABOUT WHERE THE NUMBERS CAME FROM, not about how far over the line they are:
//   - every input the arithmetic USED is stated on the package's own sheets  -> BLOCKER. These are
//     plan-internal facts: the city rejects a set whose own numbers fail, whatever we know about
//     the jurisdiction;
//   - any input only the parser read                                         -> WARNING. A misread
//     must never block a filing on its own;
//   - inputs the check needs but nobody stated                               -> one CALLOUT
//     (city.elec.sizing-inputs-missing) naming what could not be read from the plan text (#349).
// An assumption FAVOURABLE to the design (no conduit-fill derate when the count is not stated, a
// 30 C ambient when no design high is stated, the 90 C column when the insulation is unnamed) is
// not an input: a design that fails even under it fails for real, so it does not soften severity.
//
// Every message prints the arithmetic so a reviewer can redo it by hand. Every finding id here is
// in reviewerVision's MEASURED_FINDING_IDS: a picture of the SLD says the calc is on the sheet,
// never that it passes.
import type { CodeReference, ElectricalSizingInput, ElectricalSizingInputKey, PolicyFindingFacts, ProjectRecord, ReviewerFinding } from "../../shared/src/types";
import { sheetTextSources, type DesignTextSource } from "./designCriteria";
import { dcDcConverterEvidence, essOutputCurrent, nextStandardOcpd, table6907AFactor } from "./iowaPvWorksheet";
import { batteryStatus } from "./batteryServiceFeeder";
import { notCheckedRecord, passRecord, withheldReading, type NotCheckedReason } from "./checkRecords";
import { makeRuleBasis } from "../../shared/src/ruleBasis";
import { LEGACY_OUTPUT_AMPS_KEY, outputAmpsValue } from "../../shared/src/outputAmps";
import { interconnectionKind, statedPvOcpdAmps } from "./pvOutputOcpd";

export const SIZING_FINDING_IDS = [
  "city.elec.sizing-busbar-120",
  "city.elec.sizing-ocpd-under-125",
  "city.elec.sizing-ocpd-over-ampacity",
  "city.elec.sizing-string-voc",
  "city.elec.sizing-voltage-drop",
  "city.elec.sizing-inputs-missing",
] as const;

const NEC_URL = "https://www.nfpa.org/codes-and-standards/nfpa-70-standard-development/70";
const busbarRef: CodeReference = {
  code: "NEC", section: "705.12(B)(3)(2)", title: "Load-side connections — the 120 percent busbar rule",
  adoptionScope: "PV connected on the load side of service equipment.", sourceUrl: NEC_URL,
  note: "125 percent of the power source output circuit current (before the 2017 edition: the PV breaker rating) plus the busbar's main OCPD may not exceed 120 percent of the busbar rating.",
};
const ocpdRef: CodeReference = {
  code: "NEC", section: "690.9 / 240.4 / 310.15", title: "Inverter output circuit OCPD and conductor ampacity",
  adoptionScope: "PV inverter output circuits.", sourceUrl: NEC_URL,
  note: "OCPD at least 125 percent of the continuous output current (690.9(B)), and no larger than the conductor's ampacity after 310.15(B) ambient and 310.15(C)(1) fill corrections (240.4, next size up per 240.4(B); 240.4(D) small-conductor limits).",
};
const maxVoltageRef: CodeReference = {
  code: "NEC", section: "690.7", title: "Maximum PV system voltage",
  adoptionScope: "PV source and output circuits.", sourceUrl: NEC_URL,
  note: "Voc corrected to the lowest expected ambient (690.7(A)(1) datasheet coefficient or Table 690.7(A)); at most 600 V on one- and two-family dwellings and at most the inverter's listed maximum DC input.",
};
const voltageDropRef: CodeReference = {
  code: "NEC", section: "210.19(A) Informational Note 4 / 215.2(A)(2) Informational Note 2", title: "Voltage drop (advisory)",
  adoptionScope: "Advisory; not an enforceable requirement unless the AHJ amends it in.", sourceUrl: NEC_URL,
  note: "The informational notes recommend no more than 3 percent drop on a branch circuit or feeder.",
};

// NEC Table 310.16 (60 / 75 / 90 C columns), copper and aluminum, AWG 14 - 4/0. Exported for the
// per-tag wire table check (wireTableArithmetic.ts, #334): one ampacity table, not two copies.
export const AMPACITY: Record<"CU" | "AL", Record<string, [number, number, number]>> = {
  CU: {
    "14": [15, 20, 25], "12": [20, 25, 30], "10": [30, 35, 40], "8": [40, 50, 55], "6": [55, 65, 75],
    "4": [70, 85, 95], "3": [85, 100, 115], "2": [95, 115, 130], "1": [110, 130, 145],
    "1/0": [125, 150, 170], "2/0": [145, 175, 195], "3/0": [165, 200, 225], "4/0": [195, 230, 260],
  },
  AL: {
    "12": [15, 20, 25], "10": [25, 30, 35], "8": [35, 40, 45], "6": [40, 50, 55], "4": [55, 65, 75],
    "3": [65, 75, 85], "2": [75, 90, 100], "1": [85, 100, 115],
    "1/0": [100, 120, 135], "2/0": [115, 135, 150], "3/0": [130, 155, 175], "4/0": [150, 180, 205],
  },
};
// NEC Chapter 9 Table 8, DC resistance at 75 C, ohms per 1000 ft, stranded uncoated copper / aluminum.
const RESISTANCE: Record<"CU" | "AL", Record<string, number>> = {
  CU: { "14": 3.14, "12": 1.98, "10": 1.24, "8": 0.778, "6": 0.491, "4": 0.308, "3": 0.245, "2": 0.194, "1": 0.154, "1/0": 0.122, "2/0": 0.0967, "3/0": 0.0766, "4/0": 0.0608 },
  AL: { "12": 3.25, "10": 2.04, "8": 1.28, "6": 0.808, "4": 0.508, "3": 0.403, "2": 0.319, "1": 0.253, "1/0": 0.201, "2/0": 0.159, "3/0": 0.126, "4/0": 0.1 },
};
// 240.4(D) small-conductor OCPD ceilings.
export const SMALL_CONDUCTOR_MAX: Record<"CU" | "AL", Record<string, number>> = { CU: { "14": 15, "12": 20, "10": 30 }, AL: { "12": 15, "10": 25 } };
// NEC Table 310.15(B)(1) ambient correction (30 C basis): [upper bound C, 60 C, 75 C, 90 C column].
const AMBIENT: Array<[number, number, number, number]> = [
  [30, 1, 1, 1], [35, 0.91, 0.94, 0.96], [40, 0.82, 0.88, 0.91], [45, 0.71, 0.82, 0.87], [50, 0.58, 0.75, 0.82],
  [55, 0.41, 0.67, 0.76], [60, 0, 0.58, 0.71], [65, 0, 0.47, 0.65], [70, 0, 0.33, 0.58], [75, 0, 0, 0.5], [80, 0, 0, 0.41], [85, 0, 0, 0.29],
];
// NEC Table 310.15(C)(1): more than three current-carrying conductors in a raceway.
export function fillAdjustment(count: number): number {
  if (count <= 3) return 1;
  if (count <= 6) return 0.8;
  if (count <= 9) return 0.7;
  if (count <= 20) return 0.5;
  if (count <= 30) return 0.45;
  if (count <= 40) return 0.4;
  return 0.35;
}
const COLUMN_INDEX: Record<60 | 75 | 90, 0 | 1 | 2> = { 60: 0, 75: 1, 90: 2 };
function ambientFactor(tempC: number, column: 60 | 75 | 90): number {
  // Below 30 C the table would RAISE the ampacity; we never take that credit (favourable to nobody).
  for (const row of AMBIENT) if (tempC <= row[0]) return row[COLUMN_INDEX[column] + 1];
  return 0;
}

export interface ParsedConductor {
  size: string;
  material: "CU" | "AL";
  /** Insulation temperature column, or null when the insulation is not named. */
  column: 60 | 75 | 90 | null;
  insulation: string;
}

/** "#10 AWG THWN-2 CU", "(3) 8 AWG XHHW-2 AL", "10 AWG CU THWN-2" -> size / material / column. */
export function parseConductor(raw: string): ParsedConductor | null {
  const text = raw.toUpperCase();
  const m = /(?:#\s*|\b)(14|12|10|8|6|4|3|2|1|[1-4]\s*\/\s*0)\s*(?:AWG\b)?(?=[\s,)]|$)/.exec(text.replace(/\(\s*\d+\s*\)/g, " "));
  if (!m) return null;
  // A bare number is a conductor size only when something says so ("#", or "AWG").
  if (!/#|AWG/.test(text)) return null;
  const size = m[1].replace(/\s/g, "");
  const material: "CU" | "AL" = /\bAL\b|ALUMIN/.test(text) ? "AL" : "CU";
  if (!AMPACITY[material][size]) return null;
  const ins = /\b(THWN-2|THHN|XHHW-2|USE-2|RHW-2|PV\s*WIRE|THWN|THW|XHHW|UF(?:-B)?|NM-B|TW)\b/.exec(text);
  const insulation = ins ? ins[1].replace(/\s+/g, " ") : "";
  let column: 60 | 75 | 90 | null = null;
  if (ins) {
    // NM-B is 90 C insulation but 334.80 holds it to the 60 C column.
    if (/^(UF|UF-B|NM-B|TW)$/.test(insulation)) column = 60;
    else if (/^(THWN|THW|XHHW)$/.test(insulation)) column = 75;
    else column = 90;
  }
  return { size, material, column, insulation };
}

// --- reading values off the sheets --------------------------------------------------------------

type Reader = (text: string) => number[];
const NUM = String.raw`(-?\d{1,4}(?:\.\d{1,3})?)`;
function labelled(label: string, unit: string, valueFirst = true): Reader {
  const after = new RegExp(String.raw`\b(?:${label})\b\s*(?:\([A-Z]+\))?\s*[:=]?\s*${NUM}\s*(?:${unit})`, "gi");
  const before = new RegExp(String.raw`${NUM}\s*(?:${unit})\s*(?:${label})\b`, "gi");
  return (text) => [
    ...[...text.matchAll(after)].map((m) => Number(m[1])),
    ...(valueFirst ? [...text.matchAll(before)].map((m) => Number(m[1])) : []),
  ].filter(Number.isFinite);
}
const AMPS = String.raw`A\b|AMPS?\b`;
const VOLTS = String.raw`V\b|VDC\b|VOLTS?\b`;
function temperature(label: string): Reader {
  const re = new RegExp(String.raw`\b(?:${label})\b\s*(?:\([^)]{0,12}\))?\s*[:=]?\s*(-?\d{1,3}(?:\.\d)?)\s*°?\s*([CF])\b`, "gi");
  return (text) => [...text.matchAll(re)].map((m) => {
    const v = Number(m[1]);
    return m[2].toUpperCase() === "F" ? Math.round(((v - 32) * 5) / 9 * 10) / 10 : v;
  });
}
const READERS: Partial<Record<ElectricalSizingInputKey, Reader>> = {
  busRating: labelled(String.raw`BUS\s*BAR(?:\s+RATING)?|BUSBAR(?:\s+RATING)?|BUS\s+RATING`, AMPS),
  mainBreaker: labelled(String.raw`MAIN\s+(?:BREAKER|OCPD|DISCONNECT)(?:\s+RATING)?`, AMPS),
  pvBreaker: labelled(String.raw`(?:PV|SOLAR)\s+(?:BACK\s*-?\s*FEED\s+)?(?:BREAKER|OCPD)|BACK\s*-?\s*FEED(?:ING)?\s+(?:BREAKER|OCPD)`, AMPS),
  invOutputA: labelled(String.raw`(?:MAX(?:IMUM|\.)?\s+)?(?:CONT(?:INUOUS|\.)?\s+)?OUTPUT\s+CURRENT`, AMPS, false),
  pvMicroOutputA: labelled(String.raw`(?:MAX(?:IMUM|\.)?\s+)?(?:CONT(?:INUOUS|\.)?\s+)?OUTPUT\s+CURRENT`, AMPS, false),
  moduleVoc: labelled(String.raw`OPEN[-\s]CIRCUIT\s+VOLTAGE|V\s?OC`, VOLTS, false),
  moduleVocTempCoeff: (text) => [...text.matchAll(/\bTEMPERATURE\s+COEFFICIENT\s+(?:OF\s+)?V\s?OC\s*(?:\(β\)|\(BETA\))?\s*[:=]?\s*(-\s?0?\.\d{1,3})\s*%/gi)].map((m) => Number(m[1].replace(/\s/g, ""))),
  modulesPerString: (text) => [
    ...[...text.matchAll(/\b(\d{1,2})\s*MODULES?\s*(?:IN\s+SERIES|PER\s+STRING|\/\s*STRING)/gi)].map((m) => Number(m[1])),
    ...[...text.matchAll(/\bMODULES?\s+PER\s+STRING\s*[:=]?\s*(\d{1,2})\b/gi)].map((m) => Number(m[1])),
    ...[...text.matchAll(/\bSTRINGS?\s+OF\s+(\d{1,2})\s*(?:MODULES?|PANELS?)/gi)].map((m) => Number(m[1])),
  ],
  siteLowTempC: temperature(String.raw`(?:ASHRAE\s+)?(?:EXTREME\s+)?(?:MIN(?:IMUM|\.)?|LOW(?:EST)?|RECORD\s+LOW|COLD(?:EST)?)\s+(?:DESIGN\s+|AMBIENT\s+|RECORD\s+|EXPECTED\s+)?(?:AMBIENT\s+)?TEMP(?:ERATURE)?|DESIGN\s+LOW\s+TEMP(?:ERATURE)?`),
  siteHighTempC: temperature(String.raw`(?:HIGH|MAX(?:IMUM|\.)?)\s+(?:DESIGN|AMBIENT)\s+TEMP(?:ERATURE)?|DESIGN\s+HIGH\s+TEMP(?:ERATURE)?|ASHRAE\s+(?:2|0\.4)\s*%\s*(?:HIGH\s+|DESIGN\s+)*TEMP(?:ERATURE)?`),
  invMaxDcInputV: labelled(String.raw`MAX(?:IMUM|\.)?\s+(?:DC\s+)?INPUT\s+(?:DC\s+)?VOLTAGE`, VOLTS, false),
  pvMicroMaxDcInputV: labelled(String.raw`MAX(?:IMUM|\.)?\s+(?:DC\s+)?INPUT\s+(?:DC\s+)?VOLTAGE`, VOLTS, false),
  acRunLengthFt: (text) => [
    ...[...text.matchAll(/\b(?:RUN|CIRCUIT|WIRE|CONDUCTOR|ONE[-\s]WAY)\s+LENGTH\s*[:=]?\s*(\d{1,4}(?:\.\d)?)\s*(?:FT\b|FEET\b|')/gi)].map((m) => Number(m[1])),
    ...[...text.matchAll(/\b(\d{1,4}(?:\.\d)?)\s*(?:FT\b|FEET\b|')\s*(?:ONE[-\s]WAY|RUN\b)/gi)].map((m) => Number(m[1])),
  ],
};

const same = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(0.011, Math.abs(b) * 0.005);

const CURRENT_KEYS = new Set(["busRating", "mainBreaker", "pvBreaker", "invOutputA", "pvMicroOutputA"]);

function snapshotNumber(project: ProjectRecord, key: string): number | null {
  // The inverter output current reads its amps key, else the old name (#424, shared/outputAmps).
  const raw = key === "invOutputA" || key === "pvMicroOutputA"
    ? outputAmpsValue(project.parserSnapshot as Record<string, unknown> | undefined, key)
    : project.parserSnapshot?.[key];
  if (raw == null || raw === "") return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  const nums = String(raw).replace(/,/g, "").match(/-?\d+(?:\.\d+)?/g);
  // One number means one number; "200A (Note 3)" is not 2003 (see codeReviewRules.parseRating).
  if (!nums) return null;
  const withUnit = String(raw).match(/-?\d+(?:\.\d+)?(?=\s*(?:A\b|AMPS?\b|V\b|VOLTS?\b|°|FT\b|FEET\b|'|%))/gi);
  // A current field may also print a voltage ("200A, 120/240V"): for these keys the amp-unit
  // value decides, as codeReviewRules.parseRating reads it, so the busbar rule (#153) reads the
  // same rating the load-side calc-missing door does.
  const amps = CURRENT_KEYS.has(key) ? String(raw).match(/-?\d+(?:\.\d+)?(?=\s*(?:A\b|AMPS?\b))/gi) : null;
  const pick = nums.length === 1 ? nums[0]
    : withUnit && new Set(withUnit).size === 1 ? withUnit[0]
    : amps && new Set(amps).size === 1 ? amps[0]
    : null;
  const value = pick == null ? null : Number.parseFloat(pick);
  return value != null && Number.isFinite(value) ? value : null;
}

/** A withheld reading as one number, the same way a saved field is read (snapshotNumber). */
function withheldNumber(project: ProjectRecord, key: string): number | null {
  // A record saved before #424 lists the output current's reading under its old name.
  const legacy = key === "invOutputA" || key === "pvMicroOutputA" ? LEGACY_OUTPUT_AMPS_KEY[key] : "";
  const reading = withheldReading(project.parserSnapshot as Record<string, unknown> | undefined, key)
    ?? (legacy ? withheldReading(project.parserSnapshot as Record<string, unknown> | undefined, legacy) : null);
  if (!reading) return null;
  const value = snapshotNumber({ parserSnapshot: { [key]: reading } } as unknown as ProjectRecord, key);
  return value != null && value > 0 ? value : null;
}

/**
 * One sizing input: the parser's value, confirmed when the sheets state the same value under the
 * input's label. With no parser value, ONE distinct stated value is used (document-stated); two
 * distinct values on the sheets are a conflict for a human, not a pick. With neither, a reading the
 * parse WITHHELD for a person (#416) is used, marked unconfirmed: the 12-job re-run found the PV
 * breaker read and withheld on 6 of 12 jobs, and the 125 % and ampacity checks then never ran while
 * the record blamed the plans. An unconfirmed input is never document-stated, so it only ever warns.
 */
/** Every value the sheets state for `key` under its label. */
function statedValues(project: ProjectRecord, sheetText: string, key: ElectricalSizingInputKey): number[] {
  // THE PV OUTPUT OCPD IS STATED BY METHOD (#415): on a supply-side / feeder tap the PV disconnect's
  // fuses are the device the sheets state; "30A/2P PV BREAKER" (the pole count between) is stated too.
  // A PV INVERTER'S OUTPUT CURRENT is never read off a line that names the battery (#510 S2): the
  // generic "MAX CONTINUOUS OUTPUT CURRENT" label also heads the ESS inverter's own current, and since
  // a differing stated value now makes the input a conflict, the battery's 48 A must not read as a
  // second value for the micros' 1.21 A. The ESS current is its own input (essOnBus).
  const pvOutput = key === "invOutputA" || key === "pvMicroOutputA";
  const text = pvOutput ? sheetText.split(/[\n;]|\.(?=\s|$)/).filter((seg) => !ESS_SEGMENT.test(seg)).join(". ") : sheetText;
  return [
    ...(READERS[key]?.(text) ?? []),
    ...(key === "pvBreaker" ? statedPvOcpdAmps(sheetText, interconnectionKind(`${project.interconnectionMethod ?? ""}\n${String(project.parserSnapshot?.interco ?? "")}`)) : []),
  ];
}

// #510 S2, NO DIFFERING STATED VALUE: the parser's value is document-stated only when the sheets
// state it AND no sheet states a different value under the same label. Before, ANY matching stated
// value confirmed it, so a set printing "BUS RATING 200A" on one sheet and "BUS RATING 225A" on
// another read as a stated 200 A bus and could block. A conflict is for a person: the check runs on
// the parser's value and only warns. The readers that state the value (the parse, the sheet text
// under its label) go with it for the check policy's two-reader test (checkPolicy R9).
function readInput(project: ProjectRecord, sheetText: string, key: ElectricalSizingInputKey): ElectricalSizingInput | null {
  const parsed = snapshotNumber(project, key);
  const stated = statedValues(project, sheetText, key);
  if (parsed != null) {
    const matches = stated.some((v) => same(v, parsed));
    const conflict = stated.some((v) => !same(v, parsed));
    return {
      key, value: parsed, documentStated: matches && !conflict, ...(conflict ? { conflict: true } : {}),
      readers: matches && !conflict ? ["parser", "sheet"] : ["parser"],
    };
  }
  const distinct = [...new Set(stated)];
  if (distinct.length === 1) return { key, value: distinct[0], documentStated: true, readers: ["sheet"] };
  if (distinct.length > 1) return null;
  const withheld = withheldNumber(project, key);
  return withheld != null ? { key, value: withheld, documentStated: false, unconfirmed: true, readers: ["withheld"] } : null;
}

/** #510 S2: a sizing finding's own facts for the check policy: a violation of the arithmetic, each
 *  input with the readers that state it and whether a sheet states another value. */
function sizingFacts(inputs: ElectricalSizingInput[]): PolicyFindingFacts {
  return {
    outcome: "violated",
    readings: [
      { reader: "parser" as const, agrees: inputs.some((i) => (i.readers ?? []).includes("parser")) },
      { reader: "sheet" as const, agrees: inputs.every((i) => i.documentStated) },
    ].filter((r) => r.agrees),
    inputs: inputs.map((i) => ({
      key: i.key,
      readers: i.readers ?? (i.documentStated ? ["sheet"] : i.unconfirmed ? ["withheld"] : ["parser"]),
      ...(i.conflict ? { conflict: true } : {}),
    })),
  };
}

/**
 * WHY AN INPUT IS MISSING (#416), for the not-checked record: the sheets state two different values
 * ("unreadable": a conflict for a person), the parse withheld a reading that is not one number
 * ("unconfirmed"), or nothing states it ("not_on_plans").
 */
function missingWhy(project: ProjectRecord, sheetText: string, key: ElectricalSizingInputKey): NotCheckedReason {
  if (new Set(statedValues(project, sheetText, key)).size > 1) return "unreadable";
  if (withheldReading(project.parserSnapshot as Record<string, unknown> | undefined, key) != null) return "unconfirmed";
  return "not_on_plans";
}

/** Sort the missing inputs of one check into the not-checked record's three lists. */
function missingInputs(project: ProjectRecord, sheetText: string, gaps: Array<[missing: boolean, words: string, keys?: ElectricalSizingInputKey[]]>): { inputs: string[]; unconfirmed: string[]; unread: string[] } {
  const out = { inputs: [] as string[], unconfirmed: [] as string[], unread: [] as string[] };
  for (const [missing, words, keys] of gaps) {
    if (!missing || !words) continue;
    // An input read from either of two fields (the output current per unit, or the breaker that
    // stands in for it) takes the most actionable reason of the two.
    const whys = (keys ?? []).map((key) => missingWhy(project, sheetText, key));
    const why = whys.includes("unconfirmed") ? "unconfirmed" : whys.includes("unreadable") ? "unreadable" : "not_on_plans";
    if (why === "unconfirmed") out.unconfirmed.push(words);
    else if (why === "unreadable") out.unread.push(`${words} (the sheets state more than one value)`);
    else out.inputs.push(words);
  }
  return out;
}

const fmt = (n: number, d = 2): string => String(Math.round(n * 10 ** d) / 10 ** d);
const tag = (i: ElectricalSizingInput): string => (i.documentStated ? "" : i.unconfirmed ? " (read, unconfirmed)" : " (parser)");
const severityOf = (inputs: ElectricalSizingInput[]): ReviewerFinding["severity"] =>
  inputs.every((i) => i.documentStated) ? "blocker" : "warning";
const provenance = (inputs: ElectricalSizingInput[]): string => {
  const parserOnly = inputs.filter((i) => !i.documentStated && !i.unconfirmed).map((i) => i.key);
  const unconfirmed = inputs.filter((i) => i.unconfirmed).map((i) => i.key);
  if (!parserOnly.length && !unconfirmed.length) return " Every value above is stated on the plan set's own sheets.";
  // #349: the parser read the value and the sheet-text reader did not read the same value. That says
  // nothing about whether the sheets print it (a column-written table hides it from the text reader).
  return (parserOnly.length ? ` Values marked (parser) were read by the parser, and the same value was not read from the sheet text (${parserOnly.join(", ")}); confirm them before treating this as a rejection.` : "")
    + (unconfirmed.length ? ` Values marked (read, unconfirmed) were read from the documents but withheld for a person to confirm (${unconfirmed.join(", ")}); this result is unconfirmed until a person confirms them.` : "");
};

function finding(input: Omit<ReviewerFinding, "category" | "installerCallout">): ReviewerFinding {
  return { ...input, category: "electrical", installerCallout: true };
}

// --- which conductor the PV breaker protects ----------------------------------------------------

// A conductor callout on the sheets: "#8 AWG THWN-2", "#12 CU", "10 AWG". A bare "#2" is a note
// marker unless a size word or a material/insulation follows it closely.
const CONDUCTOR_MENTION = /(?:#\s*([1-4]\s*\/\s*0|14|12|10|8|6|4|3|2|1)\b(?=\s*AWG\b|[^#;\n]{0,16}?\b(?:CU|AL|COPPER|ALUMINUM|THWN|THHN|XHHW|USE|RHW|PV\s*WIRE|THW|UF|NM-B|TW)\b)|\b([1-4]\s*\/\s*0|14|12|10|8|6|4|3|2|1)\s*AWG\b)/gi;
const conductorSizesIn = (text: string): string[] =>
  [...text.matchAll(CONDUCTOR_MENTION)].map((m) => (m[1] ?? m[2]).replace(/\s/g, ""));
// The circuit the PV breaker protects, by its label on the SLD / wire schedule. A BRANCH circuit
// (an Enphase combiner's #12 / 20 A branches) is never it, even when the line also names the PV.
const OUTPUT_CIRCUIT_LABEL = /\b(?:(?:INVERTER|PV|SOLAR|AC|COMBINER)\s+(?:AC\s+)?OUTPUT(?:\s+CIRCUIT)?|BACK\s*-?\s*FEED(?:ING)?|(?:PV|SOLAR)\s+(?:BREAKER|OCPD)|INTERCONNECTION\s+CONDUCTORS?)\b/i;

/**
 * Is `conductor` stated on the sheets AS the PV output circuit's conductor? Finding the string
 * somewhere is not enough (Helm's review of #152): on a micro system with a combiner, two #12 /
 * 20 A branches and a 40 A backfeed on #8, the parser's acConductor pairing of the breaker with
 * the #12 is a parser judgement, and a parser judgement may only ever warn (#141). So:
 *   - one distinct conductor size on the whole package -> there is no other circuit to confuse
 *     it with: stated when it appears;
 *   - more than one -> stated only on a segment (a line or schedule row) that carries an output-
 *     circuit / PV-breaker label, names no branch, and names no other conductor size.
 */
export function conductorStatedAsOutputCircuit(conductor: ParsedConductor, sheetText: string): boolean {
  const sizes = new Set(conductorSizesIn(sheetText));
  if (!sizes.has(conductor.size)) return false;
  if (sizes.size === 1) return true;
  return sheetText.split(/[\n;]|\.(?=\s|$)/).some((segment) => {
    if (!OUTPUT_CIRCUIT_LABEL.test(segment) || /\bBRANCH/i.test(segment)) return false;
    const here = new Set(conductorSizesIn(segment));
    return here.size === 1 && here.has(conductor.size);
  });
}

// --- the reading-order text (#351) ---------------------------------------------------------------
//
// pdf.js stream text (extracted_text) keeps a CAD sheet's table in the order the drawing tool wrote
// it; written column by column, every label comes first and every value after ("OPEN-CIRCUIT VOLTAGE
// (VOC) SHORT-CIRCUIT CURRENT (ISC) 10.89 AMPS 37.64 VOLTS 45.37 VOLTS"), and a reader that wants a
// label followed by its value reads nothing. The stored reading-order text (#350, layout_text, via
// repository.designDocumentLayoutTexts) puts each label and its value on one line. This sizing check
// and the wire-table reader (wireTableArithmetic.ts) read it — and ONLY they do: it is a separate
// option, never a field of DesignTextSource, never a prompt input. A document with no layout text is
// read from its extracted_text as before, and with no layout text at all nothing changes.

const PAGE_MARKER_LINE = /^--- PAGE \d+ ---$/gm;
const flatText = (t: string): string => t.replace(/\s+/g, " ").trim();
const usableLayout = (t: string): boolean => t.replace(PAGE_MARKER_LINE, "").trim() !== "" && t.trim() !== "[no text layer]";

/**
 * The per-document texts with each document's reading-order text in place of its stream text, where
 * one is stored (matched by the document's label: one source per document type). `replaced` holds
 * the stream texts swapped out, so a caller can leave out a parser-snapshot copy of the same stream
 * text (the plan-set text overlay) rather than read the same sheet twice in two orders.
 */
export function readingOrderDocuments(documentTexts: DesignTextSource[], layoutTexts: DesignTextSource[] = []): { docs: DesignTextSource[]; replaced: string[] } {
  const layout = new Map(layoutTexts.filter((l) => usableLayout(String(l.text ?? ""))).map((l) => [l.label, String(l.text)]));
  if (!layout.size) return { docs: documentTexts, replaced: [] };
  const replaced: string[] = [];
  const docs = documentTexts.map((d) => {
    const text = layout.get(d.label);
    if (text == null) return d;
    replaced.push(String(d.text ?? ""));
    return { label: d.label, text };
  });
  const labels = new Set(documentTexts.map((d) => d.label));
  for (const [label, text] of layout) if (!labels.has(label)) docs.push({ label, text });
  return { docs, replaced: replaced.filter((t) => t.trim()) };
}

/** A snapshot text that is a copy of a stream text the reading-order text replaced. */
export function copiesReplacedText(text: string, replaced: string[]): boolean {
  const flat = flatText(text);
  return replaced.some((r) => { const f = flatText(r); return f.length > 0 && flat.includes(f); });
}

/** The package's own sheet text for the sizing readers: sheetTextSources, with each document read in
 *  reading order where its layout text is stored (one line per printed row; page markers dropped). */
function sizingSheetText(project: ProjectRecord, documentTexts: DesignTextSource[], layoutTexts: DesignTextSource[] | undefined): string {
  const stream = sheetTextSources(project, documentTexts);
  const { docs, replaced } = readingOrderDocuments(documentTexts, layoutTexts);
  if (!replaced.length && docs === documentTexts) return stream.map((s) => s.text).join("\n");
  const docLabels = new Set(documentTexts.map((d) => d.label));
  // A printed row is one line, and a line break ENDS it: the lines are joined with ";" so no reader's
  // label-to-value gap reaches across one ("... 32 AMPS" ending one line is never the value of the
  // "PV BREAKER" that starts the next, the value-first reading). The segment readers split on ";" too.
  const asRows = (t: string) => t.replace(PAGE_MARKER_LINE, "").split("\n").map((l) => l.trim()).filter(Boolean).join(" ;\n");
  const layoutOf = new Map(docs.filter((d) => !documentTexts.includes(d)).map((d) => [d.label, asRows(String(d.text))]));
  const out: string[] = [];
  for (const s of stream) {
    if (docLabels.has(s.label)) out.push(layoutOf.get(s.label) ?? s.text);
    else if (!copiesReplacedText(s.text, replaced)) out.push(s.text);
  }
  for (const [label, text] of layoutOf) if (!docLabels.has(label)) out.push(text);
  return out.join("\n");
}

export interface ElectricalSizingOptions {
  /** Per-document texts (one per uploaded document); the snapshot's sheet text is read too. */
  documentTexts?: DesignTextSource[];
  /** Each document's stored READING-ORDER text (#350/#351, repository.designDocumentLayoutTexts),
   *  read in place of its stream text where present. Deterministic readers only, never a prompt. */
  layoutTexts?: DesignTextSource[];
  /** The interconnection classifies as LOAD side — only then is the 705.12 busbar screen the test. */
  loadSide?: boolean;
  /** The jurisdiction's adopted NEC edition (necEditions.adoptedNecEdition, read by the caller only
   *  from a profile that records editions), or null when unknown. Before 2017 the busbar screen
   *  reads the PV breaker rating, not the inverter output current. */
  adoptedNecEdition?: number | null;
  /** The adopted edition's own busbar-screen section (necEditions' interconnection.busbar120, e.g.
   *  2014: 705.12(D)(2)(3)(b)). Omitted: 705.12(B)(3)(2), the 2020 numbering. */
  busbarSection?: string;
  /** The jurisdiction's adopted-edition citation resolver (codeReviewRules' `cite`). */
  cite?: (code: string, fallback: CodeReference) => CodeReference;
}

/**
 * The inverter output circuit's continuous current: per-unit output current x quantity.
 * Returns the inputs it used so severity can follow their provenance.
 */
function outputCurrent(project: ProjectRecord, sheetText: string, micro: boolean): { amps: number; inputs: ElectricalSizingInput[]; calc: string } | null {
  const unit = readInput(project, sheetText, micro ? "pvMicroOutputA" : "invOutputA");
  // PLAUSIBILITY (baselineRules' xcheck-pv-breaker-125): a per-unit "current" above 100 A is a
  // watt rating in the amps field. Silence beats a confident calculation on a unit error.
  if (!unit || !(unit.value > 0) || unit.value > 100) return null;
  const qtyKey = micro ? "pvMicroQty" : "invQty";
  const qtyParsed = snapshotNumber(project, qtyKey);
  // A quantity the parse withheld (#416) is used, marked unconfirmed, like any other sizing input.
  const qtyWithheld = qtyParsed == null ? withheldNumber(project, qtyKey) : null;
  const qty = qtyParsed ?? qtyWithheld ?? (micro ? null : 1);
  if (qty == null || !(qty > 0)) return null;
  const amps = unit.value * qty;
  if (amps > 400) return null;
  const inputs = [unit];
  if (qty !== 1) {
    // A quantity is stated when the sheets print it against the unit's model: "(20) ENPHASE IQ8M-72-2-US".
    const model = String(project.parserSnapshot?.[micro ? "pvMicroModel" : "invModel"] ?? "").trim().split(/\s+/)[0] ?? "";
    const escaped = model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const qtyStated = escaped.length >= 3 && new RegExp(String.raw`(?:\(\s*${qty}\s*\)|\b${qty}\s*(?:X\b|PCS\b)?)\s*(?:NEW\s+)?(?:[A-Z][\w.&-]*\s+){0,2}${escaped}`, "i").test(sheetText);
    inputs.push({
      key: qtyKey, value: qty, documentStated: qtyStated, ...(qtyWithheld != null && !qtyStated ? { unconfirmed: true } : {}),
      readers: [...(qtyParsed != null ? ["parser" as const] : qtyWithheld != null ? ["withheld" as const] : []), ...(qtyStated ? ["sheet" as const] : [])],
    });
  }
  const calc = qty === 1 ? `${fmt(unit.value)} A${tag(unit)}` : `${qty}${tag(inputs[1])} x ${fmt(unit.value)} A${tag(unit)} = ${fmt(amps)} A`;
  return { amps, inputs, calc };
}

// --- the AC-coupled ESS on the same bus (#159) ----------------------------------------------------
//
// 705.12(B)(3)(2) sums "the power source output circuit current" of EVERY source on the busbar. An
// AC-coupled battery is its own inverter, so on a micro system with a Powerwall-class battery the
// micros' current alone undercounts: 20 x 1.21 A micros + a 48 A ESS on a 200 A bus / 200 A main is
// 1.25 x (24.2 + 48) + 200 = 290.25 A against 240 A. A DC-coupled battery shares the PV inverter, whose
// output current already carries it; a battery landed on another bus (supply side, a separate panel)
// is not on this busbar at all. Neither adds.
const ESS_WORDS = String.raw`\bBATTER(?:Y|IES)\b|\bESS\b|ENERGY\s+STORAGE|STORAGE\s+SYSTEM|POWERWALL`;
const ESS_SEGMENT = new RegExp(ESS_WORDS, "i");
const ESS_ELSEWHERE = /\b(?:SUPPLY|LINE)[-\s]+SIDE\b|\b(?:SEPARATE|DIFFERENT|DEDICATED|OWN)\s+(?:PANEL|SUB-?PANEL|BUS(?:\s*BAR)?|BUSBAR|LOAD\s+CENTER)\b|\bNOT\s+ON\s+THE\s+(?:SAME|MAIN)\s+(?:PANEL|BUS(?:\s*BAR)?|BUSBAR)\b/i;
const ESS_AMPS = new RegExp(String.raw`(?:${ESS_WORDS})[^.;\n]{0,40}?(?:MAX(?:IMUM|\.)?\s+)?(?:CONT(?:INUOUS|\.)?\s+)?(?:AC\s+)?OUTPUT\s+CURRENT\s*[:=]?\s*${NUM}\s*(?:${AMPS})`, "gi");
const ESS_KW = new RegExp(String.raw`(?:${ESS_WORDS})[^.;\n]{0,60}?${NUM}\s*KW\b`, "gi");

type EssOnBus =
  | { kind: "none"; why: string }
  | { kind: "unknown" }
  | { kind: "added"; input: ElectricalSizingInput; source: string };

/** Does an AC-coupled ESS add its output current to THIS busbar, and with what provenance? */
function essOnBus(project: ProjectRecord, sheetText: string, micro: boolean): EssOnBus {
  const s = (project.parserSnapshot ?? {}) as Record<string, unknown>;
  const str = (k: string) => String(s[k] ?? "").trim();
  // THE ONE BATTERY PREDICATE (batteryServiceFeeder.batteryStatus, #246): a placeholder model is not an ESS.
  const battery = batteryStatus(s) === "yes";
  if (!battery) return { kind: "none", why: "no battery" };
  // Coupling: the sheets' own word wins; otherwise a micro system's battery can only be AC-coupled
  // (micros put out AC — what iowaPvWorksheet assumes). A string/hybrid inverter's battery with no
  // stated coupling is not added: the common hybrid is DC-coupled and its output current is the
  // inverter's own, already in the screen.
  const ac = /\bAC[-\s]?COUPLED\b/i.test(sheetText);
  const dc = /\bDC[-\s]?COUPLED\b/i.test(sheetText);
  if (dc && !ac) return { kind: "none", why: "DC-coupled" };
  if (!ac && !micro) return { kind: "none", why: "coupling not stated on a string-inverter system" };
  // Same bus: a sheet line that names the battery and lands it elsewhere takes it off this busbar.
  const segments = sheetText.split(/[\n;]|\.(?=\s|$)/);
  if (segments.some((seg) => ESS_SEGMENT.test(seg) && ESS_ELSEWHERE.test(seg))) return { kind: "none", why: "separate bus" };
  const ess = essOutputCurrent(s);
  if (!ess || !(ess.amps > 0) || ess.amps >= 100) return { kind: "unknown" };
  // Document-stated when the sheets print that current under an ESS output-current label, or (the
  // kW source) print that kW against the battery. An operator answer alone is not the plan's own number.
  const kw = snapshotNumber(project, "batteryOutputKw");
  const statedAmps = [...sheetText.matchAll(ESS_AMPS)].some((m) => same(Number(m[1]), ess.amps));
  const statedKw = !str("iaPvEssOutputA") && kw != null && [...sheetText.matchAll(ESS_KW)].some((m) => same(Number(m[1]), kw));
  return { kind: "added", input: { key: "essOutputA", value: ess.amps, documentStated: statedAmps || statedKw, readers: statedAmps || statedKw ? ["parser", "sheet"] : ["parser"] }, source: ess.source };
}

export function evaluateElectricalSizingFindings(project: ProjectRecord, opts: ElectricalSizingOptions = {}): ReviewerFinding[] {
  const out: ReviewerFinding[] = [];
  // CHECK RECORDS (review-audit draft 07): each recompute that ran and passed, and each that could
  // not run for want of an input, appended after the findings (display only — checkRecords.ts).
  const records: ReviewerFinding[] = [];
  const cite = opts.cite ?? ((_code: string, fallback: CodeReference) => fallback);
  // The NEC's own arithmetic: the basis is the model code, at the adopted edition when one is known.
  const necBasis = (ref: CodeReference) => {
    const cited = cite("NEC", ref);
    return makeRuleBasis("model_code", `NEC${opts.adoptedNecEdition ? ` ${opts.adoptedNecEdition}` : ""} ${cited.section}`.trim(), cited.sourceUrl);
  };
  const sheetText = sizingSheetText(project, opts.documentTexts ?? [], opts.layoutTexts);
  const missing: string[] = [];
  const input = (key: ElectricalSizingInputKey) => readInput(project, sheetText, key);
  // Topology the way iowaPvWorksheet reads it: a micro make/model wins (parser.html also copies a
  // micro's make/model/amps into the inv* fields), otherwise an inv* make/model is a string inverter.
  const snap = (key: string): string => String(project.parserSnapshot?.[key] ?? "").trim();
  const micro = Boolean(snap("pvMicroMake") || snap("pvMicroModel"));
  const stringInverter = !micro && Boolean(snap("invMake") || snap("invModel"));
  const current = outputCurrent(project, sheetText, micro);
  const unitKey: ElectricalSizingInputKey = micro ? "pvMicroOutputA" : "invOutputA";

  // (a) 705.12(B)(3)(2): 125 % of the inverter output current + the main OCPD <= 120 % of the bus.
  //
  // THE ONE BUSBAR RULE (#153). The legacy city.elec.load-side-over-120 tested the PV BREAKER
  // rating, the pre-2017 wording. Since the 2017 NEC the source term is "125 percent of the power
  // source output circuit current", and the breaker is always at least that (rounded up to a
  // standard size), so the breaker test blocked compliant designs: 200 A bus, 200 A main, 50 A
  // breaker, 32 A inverter is 250 A on the breaker but 1.25 x 32 + 200 = 240 A on the current,
  // which passes. The breaker reading is kept in two places, and the message says which:
  //   - the adopted NEC is older than 2017 — the breaker IS that edition's test;
  //   - the output current is unknown or implausible — the breaker is the conservative proxy
  //     (it can only overstate 1.25 x I), and the message says the current-based test may pass.
  // Severity follows provenance like every other recompute here: parser-only inputs only warn.
  const breaker = input("pvBreaker");
  const nec = opts.adoptedNecEdition ?? null;
  const preNec2017 = nec != null && nec < 2017;
  if (opts.loadSide) {
    // The section every busbar message and citation prints, and its parent (the calculation as a
    // whole): 705.12(B)(3)(2) -> 705.12(B)(3); 2014's 705.12(D)(2)(3)(b) -> 705.12(D)(2)(3).
    const sec = opts.busbarSection || busbarRef.section;
    const parentSec = sec.replace(/\([^()]*\)$/, "");
    const bus = input("busRating");
    const main = input("mainBreaker");
    // An AC-coupled ESS on this bus is a second power source: its output current joins the sum
    // (#159). Unknown, the screen cannot be completed honestly, so the SLD is asked for it.
    const ess = !preNec2017 && current ? essOnBus(project, sheetText, micro) : null;
    if (ess?.kind === "unknown") missing.push(`Busbar 120 percent screen (${opts.busbarSection || busbarRef.section}): the AC-coupled ESS (battery) inverter's rated continuous output current`);
    const essAdded = ess?.kind === "added" ? ess : null;
    const sourceAmps = current ? current.amps + (essAdded?.input.value ?? 0) : 0;
    const source = !preNec2017 && current
      ? {
        amps: sourceAmps * 1.25,
        inputs: essAdded ? [...current.inputs, essAdded.input] : current.inputs,
        text: essAdded
          ? `inverter output current ${current.calc} + AC-coupled ESS output current ${fmt(essAdded.input.value)} A${tag(essAdded.input)} (${essAdded.source}) = ${fmt(sourceAmps)} A; 1.25 x ${fmt(sourceAmps)} A = ${fmt(sourceAmps * 1.25)} A`
          : `inverter output current ${current.calc}; 1.25 x ${fmt(current.amps)} A = ${fmt(current.amps * 1.25)} A`,
        onBreaker: false,
      }
      : breaker && breaker.value > 0
        ? { amps: breaker.value, inputs: [breaker], text: `PV breaker ${fmt(breaker.value)} A${tag(breaker)}`, onBreaker: true }
        : null;
    const busbarCheck = { ruleId: "city.elec.sizing-busbar-120", category: "electrical" as const, title: `Busbar 120 percent screen (${sec})`, codeReferences: [cite("NEC", { ...busbarRef, section: sec })], ruleBasis: necBasis({ ...busbarRef, section: sec }) };
    if (!(source && bus && main && bus.value > 0) || ess?.kind === "unknown") {
      records.push(notCheckedRecord({ ...busbarCheck, ...missingInputs(project, sheetText, [
        [!bus || !(bus.value > 0), "the busbar rating", ["busRating"]],
        [!main, "the main breaker rating", ["mainBreaker"]],
        [!source, "the inverter output current (or the PV breaker rating)", [unitKey, "pvBreaker"]],
        [ess?.kind === "unknown", "the AC-coupled battery inverter's output current"],
      ]) }));
    }
    if (source && bus && main && bus.value > 0) {
      const lhs = source.amps + main.value;
      const allowance = bus.value * 1.2;
      if (lhs <= allowance + 1e-9 && ess?.kind !== "unknown") {
        const used = [...source.inputs, bus, main];
        records.push(passRecord({ ...busbarCheck, arithmetic: `${sec}: ${source.text} + ${fmt(main.value)} A main${tag(main)} = ${fmt(lhs)} A, within 120 % of the ${fmt(bus.value)} A${tag(bus)} busbar (1.2 x ${fmt(bus.value)} = ${fmt(allowance)} A).${source.onBreaker ? " Measured on the PV breaker rating." : ""}${provenance(used)}` }));
      }
      if (lhs > allowance + 1e-9) {
        const used = [...source.inputs, bus, main];
        const basis = !source.onBreaker
          ? ""
          : preNec2017
            ? ` Measured on the PV breaker rating because the adopted NEC is the ${nec} edition (the 2017+ wording uses 125 percent of the inverter output current).`
            : " Measured on the PV breaker rating because the inverter output current is not stated; 125 percent of that current is the 2017+ NEC test and may pass.";
        out.push(finding({
          id: "city.elec.sizing-busbar-120",
          severity: severityOf(used), policyFacts: sizingFacts(used),
          // "Load-side" in the title maps the finding to the SLD topic (reviewerEngine.topicForFinding),
          // so the report keeps the one-line's crop slot the retired load-side-over-120 carried. The
          // id is in MEASURED_FINDING_IDS, so vision still never relaxes it.
          title: source.onBreaker ? "Load-side busbar over 120 percent on the PV breaker rating" : "Load-side busbar over 120 percent with the inverter's actual output current",
          message: `${sec}: ${source.text} + ${fmt(main.value)} A main${tag(main)} = ${fmt(lhs)} A, above 120 % of the ${fmt(bus.value)} A${tag(bus)} busbar (1.2 x ${fmt(bus.value)} = ${fmt(allowance)} A) by ${fmt(lhs - allowance)} A.${basis}${provenance(used)}`,
          cityFeedback: source.onBreaker
            ? `The load-side connection exceeds the 120 percent busbar allowance on the PV breaker rating. Revise: de-rate the main, connect supply side, upgrade the service panel, or provide another ${parentSec} compliant method.`
            : `The load-side connection exceeds the 120 percent busbar allowance using the inverter's own output current. Revise: de-rate the main, connect supply side, upgrade the service panel, or provide another ${parentSec} compliant method.`,
          designTeamAction: source.onBreaker && !preNec2017
            ? `State the inverter's maximum continuous output current and quantity on the SLD (the 2017+ test may then pass), or correct the interconnection and show the ${sec} calculation.`
            : `Correct the interconnection and show the ${sec} calculation on the SLD.`,
          evidenceNeeded: source.onBreaker
            ? ["Busbar rating", "Main breaker rating", "PV breaker / OCPD rating", ...(preNec2017 ? [] : ["Inverter maximum continuous output current and quantity"]), `${parentSec} calculation`]
            : ["Busbar rating", "Main breaker rating", "Inverter maximum continuous output current and quantity", ...(essAdded ? ["AC-coupled ESS (battery) inverter maximum continuous output current"] : []), `${parentSec} calculation`],
          codeReferences: [cite("NEC", { ...busbarRef, section: sec })],
        }));
      }
    }
  }

  // (b) The inverter output circuit: OCPD >= 1.25 x Imax, and OCPD <= the conductor's ampacity.
  // A conductor the parse withheld (#416) is read the same way, marked unconfirmed unless the sheets
  // state it as the output circuit's own conductor.
  const conductorWithheld = snap("acConductor") ? "" : withheldReading(project.parserSnapshot as Record<string, unknown> | undefined, "acConductor") ?? "";
  const conductorRaw = snap("acConductor") || conductorWithheld;
  const conductor = conductorRaw ? parseConductor(conductorRaw) : null;
  const conductorInput = (c: ParsedConductor): ElectricalSizingInput => {
    const documentStated = conductorStatedAsOutputCircuit(c, sheetText);
    return {
      key: "acConductor", value: 0, documentStated, ...(conductorWithheld && !documentStated ? { unconfirmed: true } : {}),
      readers: [conductorWithheld ? "withheld" as const : "parser" as const, ...(documentStated ? ["sheet" as const] : [])],
    };
  };
  const pvInverter = micro || stringInverter;
  const ocpdCheck = { ruleId: "city.elec.sizing-ocpd-under-125", category: "electrical" as const, title: "Inverter output OCPD at least 125 percent of the output current (690.9(B))", codeReferences: [cite("NEC", ocpdRef)], ruleBasis: necBasis(ocpdRef) };
  if (pvInverter && !(breaker && current)) {
    records.push(notCheckedRecord({ ...ocpdCheck, ...missingInputs(project, sheetText, [
      [!breaker, "the PV breaker / output circuit OCPD rating", ["pvBreaker"]],
      [!current, "the inverter's maximum continuous output current and quantity", [unitKey, micro ? "pvMicroQty" : "invQty"]],
    ]) }));
  }
  if (breaker && current) {
    const minOcpd = current.amps * 1.25;
    if (breaker.value >= minOcpd - 0.01) {
      const used = [breaker, ...current.inputs];
      records.push(passRecord({ ...ocpdCheck, arithmetic: `690.9(B): inverter output current ${current.calc}; 1.25 x ${fmt(current.amps)} A = ${fmt(minOcpd)} A minimum OCPD; the PV breaker is ${fmt(breaker.value)} A${tag(breaker)}.${provenance(used)}` }));
    }
    if (breaker.value < minOcpd - 0.01) {
      const used = [breaker, ...current.inputs];
      out.push(finding({
        id: "city.elec.sizing-ocpd-under-125",
        severity: severityOf(used), policyFacts: sizingFacts(used),
        title: "Inverter output OCPD below 125 percent of the output current",
        message: `690.9(B): inverter output current ${current.calc}; 1.25 x ${fmt(current.amps)} A = ${fmt(minOcpd)} A minimum OCPD (next standard size ${nextStandardOcpd(minOcpd) ?? "> 400"} A), but the PV breaker is ${fmt(breaker.value)} A${tag(breaker)}.${provenance(used)}`,
        cityFeedback: "The PV output circuit overcurrent device is smaller than 125 percent of the inverter's continuous output current. Resize the OCPD (and the conductors with it) and update the SLD.",
        designTeamAction: "Resize the PV breaker to at least 1.25 x the inverter output current (next standard size), re-check the conductor and the busbar screen with the new size.",
        evidenceNeeded: ["Inverter maximum continuous output current and quantity", "PV breaker / OCPD rating", "Conductor size"],
        codeReferences: [cite("NEC", ocpdRef)],
      }));
    }
  }
  const ampacityCheck = { ruleId: "city.elec.sizing-ocpd-over-ampacity", category: "electrical" as const, title: "Inverter output OCPD within the conductor's corrected ampacity (310.15 / 240.4)", codeReferences: [cite("NEC", ocpdRef)], ruleBasis: necBasis(ocpdRef) };
  if (pvInverter && !(breaker && conductor)) {
    records.push(notCheckedRecord({ ...ampacityCheck, ...missingInputs(project, sheetText, [
      [!breaker, "the PV breaker / output circuit OCPD rating", ["pvBreaker"]],
      [!conductor, "the inverter output circuit conductor size, material and insulation", ["acConductor"]],
    ]) }));
  }
  if (breaker && conductor) {
    const high = input("siteHighTempC");
    const count = input("acConductorCount");
    const column = conductor.column ?? 90; // unnamed insulation: the FAVOURABLE assumption
    const base = AMPACITY[conductor.material][conductor.size][COLUMN_INDEX[column]];
    const ambient = high ? Math.min(1, ambientFactor(high.value, column)) : 1;
    const fill = count ? fillAdjustment(count.value) : 1;
    const derated = base * ambient * fill;
    // 110.14(C): terminations at 75 C (60 C for NM-B/UF) cap the usable ampacity.
    const terminal = AMPACITY[conductor.material][conductor.size][COLUMN_INDEX[column === 60 ? 60 : 75]];
    const ampacity = Math.min(derated, terminal);
    const small = SMALL_CONDUCTOR_MAX[conductor.material][conductor.size];
    const nextUp = nextStandardOcpd(ampacity) ?? Infinity;
    const maxOcpd = Math.min(nextUp, small ?? Infinity);
    if (breaker.value <= maxOcpd + 1e-9) {
      const used: ElectricalSizingInput[] = [breaker, conductorInput(conductor)];
      if (high) used.push(high);
      if (count) used.push(count);
      records.push(passRecord({ ...ampacityCheck, arithmetic: `310.15 / 240.4: #${conductor.size} ${conductor.material}${conductor.insulation ? ` ${conductor.insulation}` : " (insulation not stated; 90 C column assumed)"}${tag(used[1])}: ${base} A (Table 310.16, ${column} C) x ${fmt(ambient)} ambient${high ? ` at ${fmt(high.value, 1)} C${tag(high)}` : " (30 C assumed)"} x ${fmt(fill)} fill${count ? ` for ${count.value} current-carrying conductors${tag(count)}` : " (3 or fewer assumed)"} = ${fmt(derated)} A${ampacity < derated ? `, ${fmt(ampacity)} A at the terminations` : ""}; largest permitted OCPD ${fmt(maxOcpd)} A; the PV breaker is ${fmt(breaker.value)} A${tag(breaker)}.${provenance(used)}` }));
    }
    if (breaker.value > maxOcpd + 1e-9) {
      const used: ElectricalSizingInput[] = [breaker, conductorInput(conductor)];
      if (high) used.push(high);
      if (count) used.push(count);
      const steps = [
        `#${conductor.size} ${conductor.material}${conductor.insulation ? ` ${conductor.insulation}` : " (insulation not stated; 90 C column assumed)"}${tag(used[1])}: ${base} A (Table 310.16, ${column} C)`,
        high ? `x ${fmt(ambient)} ambient at ${fmt(high.value, 1)} C${tag(high)}` : "x 1.00 ambient (no design high stated; 30 C assumed)",
        count ? `x ${fmt(fill)} for ${count.value} current-carrying conductors${tag(count)}` : "x 1.00 fill (count not stated; 3 or fewer assumed)",
        ampacity < derated ? `= ${fmt(derated)} A, limited to ${fmt(ampacity)} A by ${column === 60 ? 60 : 75} C terminations (110.14(C))` : `= ${fmt(derated)} A`,
      ];
      out.push(finding({
        id: "city.elec.sizing-ocpd-over-ampacity",
        severity: severityOf(used), policyFacts: sizingFacts(used),
        title: "Inverter output OCPD larger than the conductor's corrected ampacity",
        message: `310.15 / 240.4: ${steps.join(" ")}; largest permitted OCPD ${fmt(maxOcpd)} A${small != null && small <= nextUp ? ` (240.4(D) small-conductor limit)` : nextUp > ampacity + 1e-9 ? " (240.4(B) next standard size up)" : ""}, but the PV breaker is ${fmt(breaker.value)} A${tag(breaker)}.${provenance(used)}`,
        cityFeedback: "The PV output circuit conductors are not protected by the overcurrent device shown once ambient and conduit-fill corrections are applied. Upsize the conductors or show the correction basis that supports them.",
        designTeamAction: "Upsize the inverter output circuit conductors (or reduce the OCPD if 1.25 x output current allows) and show the ampacity calculation on the SLD/wire schedule.",
        evidenceNeeded: ["Conductor size, material and insulation", "Current-carrying conductors per raceway", "Design high ambient temperature", "PV breaker / OCPD rating"],
        codeReferences: [cite("NEC", ocpdRef)],
      }));
    }
  }
  if ((current || conductor) && !(breaker && current && conductor)) {
    const need = [
      !breaker ? "PV breaker / output circuit OCPD rating" : "",
      !current ? "inverter maximum continuous output current (per unit) and quantity" : "",
      !conductor ? "inverter output circuit conductor size, material and insulation" : "",
    ].filter(Boolean);
    missing.push(`OCPD and conductor sizing (690.9 / 310.15): ${need.join("; ")}`);
  }

  // (c) 690.7: the coldest-morning string voltage against the inverter's maximum DC input and the
  // 600 V dwelling ceiling. Optimizer systems answer to 690.7(B) (the listed DC-DC system), not this.
  const optimizer = dcDcConverterEvidence(project.parserSnapshot ?? {}, stringInverter).present;
  const voc = input("moduleVoc");
  const low = input("siteLowTempC");
  const perString = micro ? null : input("modulesPerString");
  const vocCheck = { ruleId: "city.elec.sizing-string-voc", category: "electrical" as const, title: micro ? "Module cold-weather Voc within the microinverter's maximum DC input (690.7)" : "String voltage at the design low temperature (690.7)", codeReferences: [cite("NEC", maxVoltageRef)], ruleBasis: necBasis(maxVoltageRef) };
  if (!optimizer && (stringInverter || micro)) {
    const betaInput = input("moduleVocTempCoeff");
    // A coefficient outside 0.05-1 %/C is a broken read (iowaPvWorksheet's bound): use the table.
    const beta = betaInput && Math.abs(betaInput.value) >= 0.05 && Math.abs(betaInput.value) <= 1 ? betaInput : null;
    const series = micro ? 1 : perString?.value ?? null;
    if (voc && low && series != null && series > 0) {
      const factor = beta ? 1 + (Math.abs(beta.value) / 100) * (25 - low.value) : table6907AFactor(low.value);
      if (factor != null) {
        const maxV = voc.value * Math.max(1, factor) * series;
        const limitInput = input(micro ? "pvMicroMaxDcInputV" : "invMaxDcInputV");
        const limits: Array<{ v: number; what: string; input?: ElectricalSizingInput }> = [];
        if (!micro) limits.push({ v: 600, what: "limit for one- and two-family dwellings (690.7)" });
        if (limitInput && limitInput.value > 0) limits.push({ v: limitInput.value, what: `${micro ? "microinverter" : "inverter"} maximum DC input${tag(limitInput)}`, input: limitInput });
        const exceeded = limits.filter((l) => maxV > l.v + 1e-9).sort((a, b) => a.v - b.v);
        if (!exceeded.length && limits.length) {
          const used = [voc, low, ...(beta ? [beta] : []), ...(perString ? [perString] : []), ...(limitInput ? [limitInput] : [])];
          const factorText = beta
            ? `(1 + ${fmt(Math.abs(beta.value), 3)} %/C${tag(beta)} x (25 - (${fmt(low.value, 1)})) C) = ${fmt(factor, 4)}`
            : `Table 690.7(A) factor ${factor} at ${fmt(low.value, 1)} C`;
          records.push(passRecord({ ...vocCheck, arithmetic: `690.7(A): ${fmt(voc.value)} V Voc${tag(voc)} x ${factorText}${micro ? "" : ` x ${fmt(series, 0)} modules in series${tag(perString as ElectricalSizingInput)}`} = ${fmt(maxV, 1)} V at ${fmt(low.value, 1)} C${tag(low)}, within the ${limits.map((l) => `${fmt(l.v, 0)} V ${l.what}`).join(" and the ")}.${provenance(used)}` }));
        } else if (!exceeded.length) {
          records.push(notCheckedRecord({ ...vocCheck, inputs: ["the microinverter's maximum DC input voltage"] }));
        }
        if (exceeded.length) {
          // Severity follows the inputs of the LOWEST limit exceeded — if only the inverter limit
          // is crossed, the inverter's rating is an input; the 600 V ceiling is code, not an input.
          const governing = exceeded.find((l) => !l.input) ?? exceeded[0];
          const used = [voc, low, ...(beta ? [beta] : []), ...(perString ? [perString] : []), ...(governing.input ? [governing.input] : [])];
          const factorText = beta
            ? `(1 + ${fmt(Math.abs(beta.value), 3)} %/C${tag(beta)} x (25 - (${fmt(low.value, 1)})) C) = ${fmt(factor, 4)}`
            : `Table 690.7(A) factor ${factor} at ${fmt(low.value, 1)} C`;
          out.push(finding({
            id: "city.elec.sizing-string-voc",
            severity: severityOf(used), policyFacts: sizingFacts(used),
            title: micro ? "Module cold-weather Voc above the microinverter's maximum DC input" : "String voltage at the design low temperature exceeds the limit",
            message: `690.7(A): ${fmt(voc.value)} V Voc${tag(voc)} x ${factorText}${micro ? "" : ` x ${fmt(series, 0)} modules in series${tag(perString as ElectricalSizingInput)}`} = ${fmt(maxV, 1)} V at ${fmt(low.value, 1)} C${tag(low)}, above the ${exceeded.map((l) => `${fmt(l.v, 0)} V ${l.what}`).join(" and the ")}.${provenance(used)}`,
            cityFeedback: micro
              ? "The module's cold-weather open-circuit voltage exceeds the microinverter's maximum DC input. Pair a compatible module and microinverter."
              : "The PV source circuit's maximum voltage at the design low temperature exceeds the permitted limit. Shorten the strings and show the 690.7 calculation on the SLD.",
            designTeamAction: micro
              ? "Confirm the module/microinverter pairing against both datasheets at the site's design low temperature."
              : "Re-string with fewer modules in series so the 690.7 corrected Voc stays under 600 V and the inverter's maximum DC input; update the string table.",
            evidenceNeeded: ["Module Voc and Voc temperature coefficient (datasheet)", "Site extreme minimum design temperature", micro ? "Microinverter maximum DC input voltage" : "Modules per string and inverter maximum DC input voltage"],
            codeReferences: [cite("NEC", maxVoltageRef)],
          }));
        }
      }
    }
    if (!(voc && low && (micro || perString))) {
      records.push(notCheckedRecord({ ...vocCheck, inputs: [
        !voc ? "the module Voc (datasheet)" : "",
        !low ? "the site's extreme minimum design temperature" : "",
        !micro && !perString ? "the modules in series per string" : "",
      ] }));
    }
    if ((voc || low || perString) && !(voc && low && (micro || perString))) {
      const need = [
        !voc ? "module Voc (datasheet)" : "",
        !low ? "site extreme minimum design temperature" : "",
        !micro && !perString ? "modules in series per string" : "",
      ].filter(Boolean);
      missing.push(`Maximum system voltage (690.7): ${need.join("; ")}`);
    }
  }

  // (d) Voltage drop on the inverter output circuit — advisory, and only on a STATED run length.
  const run = input("acRunLengthFt");
  if (run && run.value > 0 && conductor && current) {
    const r = RESISTANCE[conductor.material][conductor.size];
    const voltsRaw = snap("serviceVoltage");
    const volts = /\b208\b/.test(voltsRaw) ? 208 : 240;
    const drop = (2 * run.value * current.amps * r) / 1000;
    const pct = (drop / volts) * 100;
    if (pct <= 3) {
      records.push(passRecord({
        ruleId: "city.elec.sizing-voltage-drop", category: "electrical", title: "Inverter output circuit voltage drop (advisory, 3 percent)",
        codeReferences: [cite("NEC", voltageDropRef)], ruleBasis: necBasis(voltageDropRef),
        arithmetic: `Voltage drop: 2 x ${fmt(run.value, 0)} ft${tag(run)} x ${fmt(current.amps)} A x ${r} ohm/kft (#${conductor.size} ${conductor.material}) / 1000 = ${fmt(drop)} V; ${fmt(drop)} / ${volts} V${voltsRaw ? "" : " (assumed)"} = ${fmt(pct)} %, within 3 %.${provenance([run, ...current.inputs])}`,
      }));
    }
    if (pct > 3) {
      const used = [run, ...current.inputs];
      out.push(finding({
        id: "city.elec.sizing-voltage-drop",
        severity: "callout",
        title: "Inverter output circuit voltage drop above 3 percent (advisory)",
        message: `Voltage drop: 2 x ${fmt(run.value, 0)} ft${tag(run)} x ${current.calc.includes("=") ? `${fmt(current.amps)} A (${current.calc})` : current.calc} x ${r} ohm/kft (#${conductor.size} ${conductor.material}, Chapter 9 Table 8) / 1000 = ${fmt(drop)} V; ${fmt(drop)} / ${volts} V${voltsRaw ? "" : " (assumed)"} = ${fmt(pct)} %, above the 3 % the NEC informational notes recommend.${provenance(used)}`,
        cityFeedback: "The inverter output circuit's voltage drop exceeds 3 percent on the stated run length. Many reviewers ask for a larger conductor or a voltage-drop justification; inverters may also trip on high grid voltage.",
        designTeamAction: "Upsize the conductor or show the voltage-drop calculation and the inverter's voltage window on the SLD.",
        evidenceNeeded: ["Run length", "Conductor size", "Voltage-drop calculation"],
        codeReferences: [cite("NEC", voltageDropRef)],
      }));
    }
  }

  if (missing.length) {
    out.push(finding({
      id: "city.elec.sizing-inputs-missing",
      severity: "callout",
      // #349: these values could not be READ from the sheet text; the SLD may still state them.
      title: "Values the sizing checks need could not be read from the plan text",
      message: `The electrical sizing could not be recomputed in full. Could not be read from the plan text (the sheets may state them; a person checks): ${missing.join(". ")}.`,
      cityFeedback: "Where the SLD / wire schedule does not already state them, state the values a plan checker recomputes: inverter output current and quantity, OCPD ratings, conductor size/material/insulation and count per raceway, module Voc and string length, and the site design temperatures.",
      designTeamAction: "Check the SLD for these values; if the plan set does not state them, add them so the sizing can be checked before submittal.",
      evidenceNeeded: missing,
      codeReferences: [cite("NEC", ocpdRef), cite("NEC", maxVoltageRef)],
    }));
  }
  return [...out, ...records];
}
