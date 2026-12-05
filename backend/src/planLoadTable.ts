// THE PLAN'S WEIGHT / LOAD TABLE, READ OFF THE SHEETS AND CHECKED AGAINST ITSELF (#448).
//
// Most residential plan sets carry a "solar array weight and loading" table: module weight, module
// count, the modules' total, the racking (and on a ballasted array the ballast), the total on the
// roof, the number of attachments, the weight at each attachment, the array area and the distributed
// load in psf. The prescriptive screen and the engineer's letter both lean on its bottom lines (PV
// dead load in psf, point load per attachment), and the parse saved the printed figures as facts.
//
// Agencies send these back in a few general shapes (train corpus, structural-calcs / framing):
// "correct the attachment-load calculation", "reconcile the conflicting equipment loads", "provide an
// updated letter addressing the new PV weight". Three defects behind them are visible on the sheet:
//   (a) the module weight on the table is not the module's: a kilogram figure printed as pounds halves
//       the dead load, or the pound figure disagrees with the kilogram figure beside it, or with the
//       module data sheet bound into the same set;
//   (b) the table's own arithmetic does not close: count x weight, modules + racking (+ ballast) =
//       total, total / attachments = point load, total / area = psf. The common slip is a point load
//       computed from the modules alone, leaving the racking (or the ballast) out;
//   (c) a ballasted array whose weight table has no ballast line at all.
//
// EVERY READING HERE IS THE SHEETS' OWN WORDS, AND ONLY A CLEAN READING SPEAKS. A label whose value is
// not right after it (tables whose labels and values the text layer printed apart), a value read twice
// differently on one sheet, or a number broken by the text layer is UNREAD: it raises nothing and is
// never worded as "not on the plans". Every check needs all of its inputs read on the same sheet.
// Nothing is keyed to a state, city, utility or product: the arithmetic is the same everywhere.
//
// Synthetic strings only in tests: no plan excerpt from a real job goes into this repo.
import type { PlanSheet } from "./planAttachmentRead";

export const LB_PER_KG = 2.20462;

/** One number read off a sheet, with the precision it was printed to. */
export interface LoadValue {
  value: number;
  /** Digits after the decimal point as printed ("20" = 0, "22.95" = 2): the rounding it carries. */
  decimals: number;
  excerpt: string;
}

export type LoadField =
  | "moduleWeightLb" | "moduleWeightKg" | "moduleCount" | "moduleTotalLb" | "rackingLb" | "ballastLb"
  | "systemTotalLb" | "attachments" | "perAttachmentLb" | "arrayAreaSqft" | "distributedPsf";

/** The weight table on one sheet: every field read cleanly there. */
export interface LoadTableReading {
  sheet: string;
  values: Partial<Record<LoadField, LoadValue>>;
  /** The sheet names a ballast weight line (with or without a readable value). */
  ballastLine: boolean;
}

// A parenthetical on a weight table is the formula or a limit note ("(ARRAY WEIGHT / NUMBER OF
// ATTACHMENT POINTS)", "(<= 45 LBS; COMBINED POINT LOADS NOT TO EXCEED 200 LBS)", "(67.8"X44.6")"):
// its numbers are not the row's value, so it is taken out before the row is read. "(PER MODULE)"
// is kept as words, because it is what tells the racking-per-module row from the racking total.
function withoutParentheticals(text: string): string {
  let t = text.replace(/\(\s*PER\s+(MODULE|PANEL)\s*\)/g, " PER $1 ");
  for (let i = 0; i < 3; i++) t = t.replace(/\([^()]{0,160}\)/g, " ");
  return t.replace(/\s+/g, " ");
}

const NUM = String.raw`(\d{1,6}(?:\.\d{1,3})?)`;
// What may sit between a label and its value: a separator, then an optional formula made only of
// numbers and operators ("04*54.01", "465/10", "1238.95 X 2.6"). A word in between means the value
// is not this label's, so the row is unread.
const LEAD = String.raw`\s*[:=\-]?\s*((?:[*×\/+]\s*)?(?:[\d.]+\s*[*×xX\/+\-]\s*)*(?:[\d.]+\s+)?)?`;
const LB = String.raw`\s*(?:LBS?\b\.?|LBF\b|POUNDS?\b|#(?!\s*\d))`;
const KG = String.raw`\s*(?:KGS?\b\.?|KILOGRAMS?\b)`;
const SQFT = String.raw`\s*(?:SQ\.?\s*FT\.?|SQFT|SF\b|FT2|FT²|SQUARE\s+FEET)`;
const PSF = String.raw`\s*(?:PSF\b|LBS?\s*\/\s*(?:SQ\.?\s*FT|FT2|FT²|SF)\b)`;
const COUNT = String.raw`(?![\d.]|\s*(?:LBS?|KG|PSF|SQ|SF|FT|IN|"|'|%|W\b|KW))`;

interface Row { field: LoadField; label: string; unit: string }

const MODULE = String.raw`(?:PV\s+)?(?:MODULE|PANEL)`;
// "MOUNTING SYSTEM WEIGHT (PER MODULE) 1.5 LBS" is the racking's share per module, not the module's
// weight: the module-weight rows refuse a "WEIGHT PER MODULE" that a racking word opens. (Without this
// the common template read two module weights, 50.6 and 1.5, and left the row unread.)
const ROWS: Row[] = [
  { field: "moduleWeightLb", label: String.raw`(?<!TOTAL\s)(?<!TOTAL\s(?:PV\s)?)${MODULE}\s+WEIGHT(?:\s+EACH)?|WEIGHT\s+OF\s+(?:EACH|INDIVIDUAL|ONE|A)\s+${MODULE}|(?<!(?:MOUNTING|RACKING)(?:\sSYSTEM)?\s)WEIGHT\s+PER\s+${MODULE}`, unit: LB },
  // The kilogram figure printed beside the pound one ("50.6 LBS / 22.95 KG") belongs to the same row.
  { field: "moduleWeightKg", label: String.raw`(?:(?<!TOTAL\s)(?<!TOTAL\s(?:PV\s)?)${MODULE}\s+WEIGHT(?:\s+EACH)?|WEIGHT\s+OF\s+(?:EACH|INDIVIDUAL|ONE|A)\s+${MODULE}|(?<!(?:MOUNTING|RACKING)(?:\sSYSTEM)?\s)WEIGHT\s+PER\s+${MODULE})(?:\s*[:=\-]?\s*\d{1,4}(?:\.\d{1,3})?${LB}\s*\/)?`, unit: KG },
  { field: "moduleCount", label: String.raw`(?:TOTAL\s+)?(?:NUMBER|NO\.?|QTY\.?|QUANTITY)\s+OF\s+(?:PV\s+)?(?:MODULES|PANELS)(?:\s+IN\s+(?:THE\s+)?ARRAY)?`, unit: COUNT },
  { field: "moduleTotalLb", label: String.raw`TOTAL\s+${MODULE}S?\s+WEIGHT|TOTAL\s+WEIGHT\s+OF\s+(?:THE\s+)?(?:PV\s+)?(?:ARRAY|MODULES|PANELS)`, unit: LB },
  { field: "rackingLb", label: String.raw`(?:MOUNTING|RACKING)(?:\s+SYSTEM)?\s+WEIGHT(?!\s+PER)|WEIGHT\s+OF\s+(?:THE\s+)?(?:RACKING|MOUNTING)(?:\s+SYSTEM)?(?!\s+PER)`, unit: LB },
  { field: "ballastLb", label: String.raw`WEIGHT\s+OF\s+(?:THE\s+)?BALLAST(?:\s+(?:SYSTEM|BLOCKS?))?|(?:TOTAL\s+)?BALLAST(?:\s+(?:SYSTEM|BLOCKS?))?\s+WEIGHT`, unit: LB },
  { field: "systemTotalLb", label: String.raw`TOTAL\s+(?:PV\s+|ARRAY\s+)?SYSTEM\s+WEIGHT|TOTAL\s+WEIGHT\s+ON\s+(?:THE\s+)?ROOF|TOTAL\s+(?:DEAD\s+)?(?:LOAD|WEIGHT)\s+OF\s+(?:THE\s+)?(?:PV\s+)?SYSTEM|WEIGHT\s+OF\s+(?:THE\s+)?MODULES\s+(?:AND|&)\s+RACKING`, unit: LB },
  { field: "attachments", label: String.raw`(?:TOTAL\s+)?(?:NUMBER|NO\.?|QTY\.?|QUANTITY)\s+OF\s+(?:ROOF\s+)?(?:ATTACHMENTS?|CONNECTIONS?|MOUNTS|STANDOFFS|PENETRATIONS)(?:\s+POINTS?)?(?:\s+TO\s+(?:THE\s+)?ARRAY)?`, unit: COUNT },
  { field: "perAttachmentLb", label: String.raw`(?:WEIGHT|LOAD|POINT\s+LOAD)\s+(?:AT|PER)\s+(?:EACH\s+)?(?:ATTACHMENT|CONNECTION|MOUNT|STANDOFF)(?:\s+POINTS?)?`, unit: LB },
  { field: "arrayAreaSqft", label: String.raw`TOTAL\s+(?:PV\s+)?(?:ARRAY|MODULE|PANEL)S?\s+AREA|TOTAL\s+(?:SURFACE\s+)?AREA\s+OF\s+(?:THE\s+)?(?:PV\s+)?(?:MODULES|PANELS|ARRAY)`, unit: SQFT },
  { field: "distributedPsf", label: String.raw`DISTRIBUTED\s+(?:LOAD|WEIGHT)|(?:PV|ARRAY)\s+DEAD\s+LOAD`, unit: PSF },
];

const BALLAST_LINE = /\bBALLAST(?:\s+(?:SYSTEM|BLOCKS?))?\s+WEIGHT\b|\bWEIGHT\s+OF\s+(?:THE\s+)?BALLAST\b|\bBALLAST\s*(?:BLOCKS?)?\s*[:=]?\s*\d+(?:\.\d+)?\s*(?:LBS?|#)/;

function decimalsOf(raw: string): number {
  const dot = raw.indexOf(".");
  return dot < 0 ? 0 : raw.length - dot - 1;
}

/** Every clean value of one row on one sheet; null when the row is read twice with different values. */
function readRow(text: string, row: Row): LoadValue | null | undefined {
  const re = new RegExp(String.raw`(?:^|[^A-Z])(?:${row.label})${LEAD}${NUM}${row.unit}`, "g");
  const seen: LoadValue[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const formula = (m[1] || "").trim();
    // A bare number before the value with no operator is a number the text layer broke ("1344.0 0
    // LBS"), not a formula: the row is unread rather than read as 0.
    if (formula && !/[*×xX\/+\-]/.test(formula)) return null;
    const value = Number(m[2]);
    if (!Number.isFinite(value) || value <= 0) return null;
    seen.push({ value, decimals: decimalsOf(m[2]), excerpt: m[0].replace(/^[^A-Z]/, "").trim().slice(0, 120) });
  }
  if (!seen.length) return undefined;
  return seen.every((s) => s.value === seen[0].value) ? seen[0] : null;
}

/** The weight table on each sheet that has one (at least two rows read). */
export function readLoadTables(sheets: PlanSheet[]): LoadTableReading[] {
  const out: LoadTableReading[] = [];
  for (const s of sheets) {
    const text = withoutParentheticals(s.text);
    const values: Partial<Record<LoadField, LoadValue>> = {};
    for (const row of ROWS) {
      const v = readRow(text, row);
      if (v) values[row.field] = v;
    }
    const tableRows = (["moduleCount", "moduleTotalLb", "rackingLb", "ballastLb", "systemTotalLb", "attachments", "perAttachmentLb", "distributedPsf"] as LoadField[])
      .filter((f) => values[f]).length;
    if (tableRows >= 2) out.push({ sheet: s.sheet, values, ballastLine: BALLAST_LINE.test(text) });
  }
  return out;
}

// ── The module data sheet ────────────────────────────────────────────────────────────────────────

/** A page that reads as a PV module data sheet: cell + glass/frame words and a weight in kg or lb. */
const DATASHEET_WORDS = [/\bCELLS?\b/, /\b(?:GLASS|FRAME)\b/, /\bJUNCTION\s+BOX\b|\bCONNECTORS?\b|\bMECHANICAL\b|\bDIMENSIONS?\b/];
const LOAD_TABLE_WORDS = /\bTOTAL\s+(?:SYSTEM\s+)?WEIGHT\b|\bATTACHMENT\s+POINTS?\b|\bDISTRIBUTED\s+LOAD\b/;
const DATASHEET_WEIGHT = new RegExp(String.raw`\bWEIGHT\s*[:=]?\s*(?:APPROX\.?\s*)?${NUM}\s*(KGS?|LBS?)\b(?:\s*\(?\s*${NUM}\s*(KGS?|LBS?)\b)?`, "g");

export interface DatasheetWeight {
  sheet: string;
  /** The weight in pounds, as the data sheet states it (or converted from its kg). */
  lb: number;
  /** As printed: "22.0 KG (48.5 LBS)". */
  excerpt: string;
  /** The tolerance its printed rounding allows, in lb. */
  slackLb: number;
}

/** The module weight the bound data sheet(s) state, or null when none is read or they disagree. */
export function readDatasheetModuleWeight(sheets: PlanSheet[]): DatasheetWeight | null {
  const found: DatasheetWeight[] = [];
  for (const s of sheets) {
    if (LOAD_TABLE_WORDS.test(s.text) || !DATASHEET_WORDS.every((w) => w.test(s.text))) continue;
    for (const m of s.text.matchAll(DATASHEET_WEIGHT)) {
      const first = Number(m[1]);
      const firstKg = /KG/.test(m[2]);
      const kgRaw = firstKg ? m[1] : m[4] && /KG/.test(m[4]) ? m[3] : null;
      const lbRaw = !firstKg ? m[1] : m[4] && /LB/.test(m[4]) ? m[3] : null;
      const lb = lbRaw ? Number(lbRaw) : first * LB_PER_KG;
      // A module weighs 10-45 kg; outside that the number is something else (a pallet, a container).
      if (!(lb >= 22 && lb <= 100)) continue;
      const slackLb = lbRaw ? 0.5 * 10 ** -decimalsOf(lbRaw) : 0.5 * 10 ** -decimalsOf(kgRaw || String(first)) * LB_PER_KG;
      found.push({ sheet: s.sheet, lb, excerpt: m[0].trim().slice(0, 60), slackLb });
    }
  }
  if (!found.length) return null;
  // Two data sheets (or two variants) stating different weights: which one is this module is unread.
  return found.every((f) => Math.abs(f.lb - found[0].lb) <= Math.max(f.slackLb, found[0].slackLb) + 0.6) ? found[0] : null;
}

// ── The checks ───────────────────────────────────────────────────────────────────────────────────

/** The rounding a printed number carries, plus 2% for the steps a table rounds through. */
function tol(expected: number, ...printed: LoadValue[]): number {
  const rounding = printed.reduce((s, p) => s + 0.5 * 10 ** -p.decimals, 0);
  return Math.max(0.02 * Math.abs(expected), rounding) + 1e-9;
}
const fmt = (n: number): string => (Math.round(n * 100) / 100).toString();

export type LoadTableIssueKind =
  | "module-weight-vs-kg" | "module-weight-vs-datasheet" | "module-weight-kg-as-lb"
  | "module-total" | "system-total" | "system-total-no-ballast" | "point-load" | "point-load-modules-only" | "distributed-load"
  | "ballast-line-missing";

export interface LoadTableIssue {
  kind: LoadTableIssueKind;
  sheet: string;
  /** One sentence: what the sheet states and what its own numbers give. */
  detail: string;
  /** The sheet's own words the issue rests on. */
  excerpts: string[];
}

/** The module weight on the table against its own kg figure and against the bound data sheet. */
export function moduleWeightIssues(tables: LoadTableReading[], datasheet: DatasheetWeight | null): LoadTableIssue[] {
  const out: LoadTableIssue[] = [];
  const seen = new Set<string>();
  for (const t of tables) {
    const lb = t.values.moduleWeightLb;
    if (!lb) continue;
    const kg = t.values.moduleWeightKg;
    if (kg) {
      const fromKg = kg.value * LB_PER_KG;
      const slack = (0.5 * 10 ** -kg.decimals) * LB_PER_KG + 0.5 * 10 ** -lb.decimals + 0.01 * fromKg;
      if (Math.abs(fromKg - lb.value) > slack) {
        const key = `kg:${lb.value}:${kg.value}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ kind: "module-weight-vs-kg", sheet: t.sheet, detail: `The module weight is stated as ${fmt(lb.value)} lb and ${fmt(kg.value)} kg on ${t.sheet}, but ${fmt(kg.value)} kg is ${fmt(fromKg)} lb.`, excerpts: [lb.excerpt, kg.excerpt] });
        }
      }
    }
    if (datasheet) {
      const slack = datasheet.slackLb + 0.5 * 10 ** -lb.decimals + 0.01 * datasheet.lb + 0.05;
      if (Math.abs(datasheet.lb - lb.value) > slack) {
        // A kilogram figure printed as pounds is the one slip worth naming: it halves every load below.
        const kgAsLb = Math.abs(datasheet.lb / LB_PER_KG - lb.value) <= 0.5 * 10 ** -lb.decimals + 0.01 * lb.value + 0.05;
        const key = `ds:${lb.value}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({
            kind: kgAsLb ? "module-weight-kg-as-lb" : "module-weight-vs-datasheet",
            sheet: t.sheet,
            detail: kgAsLb
              ? `The weight table on ${t.sheet} uses ${fmt(lb.value)} lb per module, but the module data sheet (${datasheet.sheet}) states "${datasheet.excerpt}": ${fmt(lb.value)} is the weight in KILOGRAMS. In pounds the module weighs about ${fmt(datasheet.lb)} lb, so every load the table derives from it is understated by more than half.`
              : `The weight table on ${t.sheet} uses ${fmt(lb.value)} lb per module, but the module data sheet (${datasheet.sheet}) states "${datasheet.excerpt}" (about ${fmt(datasheet.lb)} lb).`,
            excerpts: [lb.excerpt, datasheet.excerpt],
          });
        }
      }
    }
  }
  return out;
}

/** The table's own arithmetic, and the ballast line on a ballasted array. */
export function loadTableMathIssues(tables: LoadTableReading[], opts: { ballasted: boolean }): LoadTableIssue[] {
  const out: LoadTableIssue[] = [];
  for (const t of tables) {
    const v = t.values;
    const w = v.moduleWeightLb, n = v.moduleCount, mt = v.moduleTotalLb, rk = v.rackingLb, bl = v.ballastLb;
    const st = v.systemTotalLb, at = v.attachments, pa = v.perAttachmentLb, ar = v.arrayAreaSqft, ps = v.distributedPsf;
    const near = (a: number, b: number, t2: number): boolean => Math.abs(a - b) <= t2;
    // (1) count x module weight = the modules' total (a total that already carries racking/ballast passes).
    if (w && n && mt) {
      const e = n.value * w.value;
      const withRest = e + (rk?.value ?? 0) + (bl?.value ?? 0);
      if (!near(e, mt.value, tol(e, w, mt)) && !(rk && near(withRest, mt.value, tol(withRest, w, mt)))) {
        out.push({ kind: "module-total", sheet: t.sheet, detail: `${fmt(n.value)} modules x ${fmt(w.value)} lb = ${fmt(e)} lb, but the table states a module total of ${fmt(mt.value)} lb.`, excerpts: [n.excerpt, w.excerpt, mt.excerpt] });
      }
    }
    // (2) modules + racking (+ ballast) = the total on the roof.
    const modules = mt?.value ?? (w && n ? w.value * n.value : null);
    if (st && modules != null && rk) {
      const e = modules + rk.value + (bl?.value ?? 0);
      if (!near(e, st.value, tol(e, st))) {
        const noBallast = bl && near(modules + rk.value, st.value, tol(modules + rk.value, st));
        out.push(noBallast
          ? { kind: "system-total-no-ballast", sheet: t.sheet, detail: `The total weight on the roof (${fmt(st.value)} lb) is the modules plus the racking; the ${fmt(bl!.value)} lb of ballast the same table lists is left out of it.`, excerpts: [st.excerpt, bl!.excerpt] }
          : { kind: "system-total", sheet: t.sheet, detail: `Modules ${fmt(modules)} lb + racking ${fmt(rk.value)} lb${bl ? ` + ballast ${fmt(bl.value)} lb` : ""} = ${fmt(e)} lb, but the table states a total of ${fmt(st.value)} lb.`, excerpts: [st.excerpt, rk.excerpt, ...(mt ? [mt.excerpt] : [])] });
      }
    }
    // The weight the roof carries, as the table's own lines give it.
    const total = st?.value ?? (modules != null && rk ? modules + rk.value + (bl?.value ?? 0) : null);
    // (3) the point load = the total / the attachments.
    if (pa && at && total != null) {
      const e = total / at.value;
      if (!near(e, pa.value, tol(e, pa) + 0.05)) {
        const modulesOnly = modules != null && total - modules > tol(total) && near(modules / at.value, pa.value, tol(modules / at.value, pa) + 0.05);
        // A MODULES-ONLY POINT LOAD IS A COMMON TEMPLATE ("ARRAY WEIGHT / NUMBER OF ATTACHMENTS"), and
        // agencies approve it when what it leaves out is the rail and clamps, a pound or two per
        // attachment. Measured on stored first submissions: that racking-only gap sat on most plan sets
        // agencies approved first time. So it is a question only when it leaves out BALLAST, which is
        // the weight that decides whether the roof carries the array.
        if (modulesOnly && !bl) continue;
        out.push(modulesOnly
          ? { kind: "point-load-modules-only", sheet: t.sheet, detail: `The weight at each attachment (${fmt(pa.value)} lb) is the modules alone divided by ${fmt(at.value)} attachments; with the ${fmt(total - modules!)} lb of racking${bl ? " and ballast" : ""} the table lists, it is ${fmt(e)} lb.`, excerpts: [pa.excerpt, at.excerpt] }
          : { kind: "point-load", sheet: t.sheet, detail: `${fmt(total)} lb / ${fmt(at.value)} attachments = ${fmt(e)} lb at each attachment, but the table states ${fmt(pa.value)} lb.`, excerpts: [pa.excerpt, at.excerpt] });
      }
    }
    // (4) the distributed load = the total / the array area (a modules-only figure is accepted: some
    // tables state the modules' own psf; a figure matching neither is the table not closing).
    if (ps && ar && total != null) {
      const e = total / ar.value;
      const eMods = modules != null ? modules / ar.value : null;
      if (!near(e, ps.value, tol(e, ps) + 0.05) && !(eMods != null && near(eMods, ps.value, tol(eMods, ps) + 0.05))) {
        out.push({ kind: "distributed-load", sheet: t.sheet, detail: `${fmt(total)} lb / ${fmt(ar.value)} sq ft = ${fmt(e)} psf, but the table states ${fmt(ps.value)} psf.`, excerpts: [ps.excerpt, ar.excerpt] });
      }
    }
  }
  // (5) a ballasted array whose weight table names no ballast at all.
  if (opts.ballasted && tables.length && !tables.some((t) => t.ballastLine)) {
    const t = tables[0];
    const lines = (["moduleTotalLb", "rackingLb", "systemTotalLb"] as LoadField[]).map((f) => t.values[f]).filter((x): x is LoadValue => !!x);
    out.push({ kind: "ballast-line-missing", sheet: t.sheet, detail: `The array is ballasted, but the weight table on ${t.sheet} has no ballast line: the dead load and point loads it states carry the modules${t.values.rackingLb ? " and racking" : ""} only.`, excerpts: lines.map((l) => l.excerpt) });
  }
  return out;
}
