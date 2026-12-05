// DO THE ONE-LINE'S COUNTS ADD UP? (#486)
//
// A one-line labels each microinverter branch (or string) with what is on it: "BRANCH 2 - 10 MODULES
// WITH 05 MICRO INVERTERS". The site plan labels the same circuits again, and the equipment schedule
// states the totals. Utilities and plan reviewers send sets back when these disagree (paraphrased,
// numbers made up): the drawing shows N microinverters on a branch while its label says N+1; the
// string labels add up to more modules than the system has; the schedule says one inverter count and
// the branch labels another; a site-plan string carries a different module count than the one-line.
// Nothing compared them: the parser stored one total and the branch labels were never read.
//
// This reader is deterministic and reads only the sheets' own words (planSheets: one page per sheet,
// upper-cased). It makes no model call and sends nothing anywhere. It compares three things:
//   - the same branch number on two sheets with different counts (site plan vs one-line);
//   - a sheet's branch labels adding up to MORE than the equipment total;
//   - a sheet's branch labels adding up to LESS than the equipment total, only where the sheet is
//     proved to show every branch: its OTHER count (inverters when modules are short, modules when
//     inverters are short) adds up to its own total exactly.
// Plus one impossibility on a single label: more microinverters than modules on one branch.
//
// AN UNCERTAIN READING NEVER PRODUCES A FINDING. A label is read only in its full printed shape; a
// branch whose inverter count is not printed as one number ("WITH 02 HM-1500N AND 01 HM-700N") has
// none, and a sum that needs it is not taken. A branch number printed twice on one sheet with two
// different counts makes that sheet's labels unread. A sheet that shows EXISTING PV equipment (an
// existing array's branches are labelled the same way), and a set with a second system (a shed or
// garage array, a "combined system"), are not compared against the totals or against each other: the
// labels may belong to another array. The equipment total counts only when the parser's total AND a
// sheet's own printed total say the same number (two readers), and a label sum that some sheet prints
// as a total of its own is not called wrong. A partial set of labels (some strings labelled, others
// not) is never short: it is unread.
//
// An excerpt is the MATCHED LABEL, never the text around it (a page runs into its title block).
// Nothing here names a state, utility, city or portal. Synthetic strings only in tests.
import type { PlanSheet, SheetQuote } from "./planAttachmentRead";

/** The finding id (codeReviewRules words it; reviewerVision lists it as measured). */
export const BRANCH_COUNTS_FINDING_ID = "city.elec.branch-counts-disagree";

export type BranchKind = "BRANCH" | "STRING" | "CIRCUIT";
export interface BranchLabel {
  sheet: string;
  kind: BranchKind;
  n: number;
  modules: number;
  /** null when the label prints no single inverter count (a string inverter, a mixed-model branch). */
  inverters: number | null;
  excerpt: string;
}

/** A word whose letters a PDF text layer may split with single spaces ("M ODULES W ITH"). */
const spaced = (word: string): string => word.split("").join("\\s?");
const MODULES = `${spaced("MODULE")}S?`;
const WITH = `(?:${spaced("WITH")}|W\\/|&|AND|,)`;
const INVERTERS = `(?:${spaced("MICRO")}[\\s-]*)*${spaced("INVERTER")}S?`;
// "BRANCH 2 - 10 MODULES WITH 05 MICRO INVERTERS", "BRANCH1 - 11 MODULES WITH3 MICROINVERTERS",
// "STRING #3 - 08 MODULES", "CIRCUIT #1 - 09 MODULES WITH 03 MICROINVERTERS",
// "BRANCH 2 - 08 MODULES WITH 02 HM-1500N MICRO INVERTERS" (one model token allowed before the word).
const LABEL = new RegExp(
  String.raw`\b(BRANCH|STRING|CIRCUIT)\s*(?:#|NO\.?)?\s*(\d{1,2})\s*[-:–—]\s*\(?(\d{1,3})\)?\s*${MODULES}(?![A-Z])`
  + String.raw`(?:\s*${WITH}\s*\(?(\d{1,3})\)?\s*(?:[A-Z0-9][A-Z0-9-]*\d[A-Z0-9-]*\s+)?${INVERTERS}(?![A-Z]))?`,
  "g",
);

// EXISTING PV on the sheet: "(E) JUNCTION BOX", "(E) 125A COMBINER PANEL", "(E)(36) ... MODULES",
// "EXISTING (04) ... MODULES", "EXISTING PV ARRAY". An existing SERVICE ("(E) MAIN SERVICE PANEL",
// "(E) UTILITY METER") is on nearly every set and is not PV.
const EXISTING_PV = new RegExp(
  String.raw`\(E\)\s*(?:\(\s*\d{1,3}\s*\)\s*)?(?:\d{2,4}\s*A\s+)?[^()]{0,40}?\b(?:${MODULES}|${INVERTERS}|JUNCTION\s+BOX|J-?BOX|COMBINER|PV\s+(?:ARRAY|SYSTEM|DISCONNECT)|SOLAR\s+(?:ARRAY|SYSTEM|MODULES?|PANELS?))\b`
  + String.raw`|\bEXISTING\s+(?:\(\s*\d{1,3}\s*\)\s*)?[^.;()]{0,40}?\b(?:${MODULES}|${INVERTERS}|PV|SOLAR|ARRAY)\b`,
);
// A SECOND SYSTEM in the set: an outbuilding's array, a "combined system", "system 2".
const SECOND_SYSTEM = /\b(?:SHED|GARAGE|DETACHED|BARN|ADU|CARPORT|OUTBUILDING|GROUND[-\s]MOUNT(?:ED)?)\b[^.;]{0,30}?\b(?:SYSTEM|ARRAY|ONE[-\s]?LINE|THREE[-\s]?LINE|3[-\s]?LINE|DIAGRAM)\b|\b(?:ONE|THREE|3)[-\s]?LINE\s+DIAGRAM\s*\(\s*(?:SHED|GARAGE|DETACHED|BARN|ADU|CARPORT)|\bCOMBINED\s+SYSTEM\b|\b(?:SYSTEM|ARRAY)\s*(?:#|NO\.?)?\s*2\b|\bSECOND\s+(?:PV\s+)?(?:SYSTEM|ARRAY)\b/;

// A sheet's own printed total: "(19) ACME AB-440 MODULES", "(10) ACME D2 [240V] INVERTERS",
// "(N)30 - ACME P310 MODULES". Not a branch label ("BRANCH 1 - 08 MODULES"), not "PER BRANCH",
// and not an existing count.
const TOTAL = new RegExp(String.raw`(?:\(\s*(\d{1,3})\s*\)|\(N\)\s*(\d{1,3})\s*-)\s*([^()]{0,70}?)\b(${INVERTERS}|${MODULES}|PANELS)(?![A-Z])`, "g");
const NOT_A_TOTAL = /\b(?:BRANCH|STRING|CIRCUIT|WITH|PER|EXISTING|MAX|MIN)\b|\(E\)/;

export interface StatedTotals { modules: Map<number, SheetQuote>; inverters: Map<number, SheetQuote> }

/** Every total a sheet prints for modules and for (micro)inverters, as new equipment. */
export function readStatedTotals(sheets: PlanSheet[]): StatedTotals {
  const out: StatedTotals = { modules: new Map(), inverters: new Map() };
  for (const { sheet, text } of sheets) {
    for (const m of text.matchAll(TOTAL)) {
      const n = Number(m[1] ?? m[2]);
      if (!n || NOT_A_TOTAL.test(m[3])) continue;
      const before = text.slice(Math.max(0, (m.index ?? 0) - 12), m.index ?? 0);
      if (/\(E\)\s*$|EXISTING\s*$/.test(before)) continue;
      const device = /INVERTER/.test(m[4].replace(/\s/g, "")) ? "inverters" : "modules";
      if (!out[device].has(n)) out[device].set(n, { sheet, excerpt: m[0].replace(/\s+/g, " ").trim().slice(0, 120) });
    }
  }
  return out;
}

export interface SheetBranches {
  sheet: string;
  labels: BranchLabel[];
  /** The sheet shows existing PV equipment: its labels may be an existing array's. */
  existingPv: boolean;
  /** A branch number printed twice with different counts: the sheet's sums are not taken. */
  conflicted: boolean;
}

/** The branch / string / circuit labels each sheet prints, one entry per sheet that prints any. */
export function readBranchLabels(sheets: PlanSheet[]): SheetBranches[] {
  const out: SheetBranches[] = [];
  for (const { sheet, text } of sheets) {
    const byNumber = new Map<number, BranchLabel>();
    let conflicted = false;
    for (const m of text.matchAll(LABEL)) {
      const label: BranchLabel = {
        sheet,
        kind: m[1] as BranchKind,
        n: Number(m[2]),
        modules: Number(m[3]),
        inverters: m[4] != null ? Number(m[4]) : null,
        excerpt: m[0].replace(/\s+/g, " ").trim().slice(0, 120),
      };
      if (!label.n || !label.modules) continue;
      const prior = byNumber.get(label.n);
      if (prior) {
        if (prior.modules !== label.modules || (prior.inverters != null && label.inverters != null && prior.inverters !== label.inverters)) conflicted = true;
        if (prior.inverters == null && label.inverters != null) byNumber.set(label.n, label);
        continue;
      }
      byNumber.set(label.n, label);
    }
    if (byNumber.size) out.push({ sheet, labels: [...byNumber.values()].sort((a, b) => a.n - b.n), existingPv: EXISTING_PV.test(text), conflicted });
  }
  return out;
}

export type BranchCountDevice = "modules" | "inverters";
export type BranchCountIssue =
  | { kind: "sheets-disagree"; device: BranchCountDevice; n: number; readings: BranchLabel[] }
  | { kind: "sum-over-total" | "sum-under-total"; device: BranchCountDevice; sheet: string; sum: number; total: number; labels: BranchLabel[]; totalQuote: SheetQuote }
  | { kind: "more-inverters-than-modules"; label: BranchLabel };

export interface BranchCountInput {
  sheets: PlanSheet[];
  /** The parser's equipment totals (new equipment); null when it read none or withheld its reading. */
  moduleTotal: number | null;
  inverterTotal: number | null;
}

const sumOf = (labels: BranchLabel[], device: BranchCountDevice): number | null => {
  let sum = 0;
  for (const l of labels) {
    const v = device === "modules" ? l.modules : l.inverters;
    if (v == null) return null;
    sum += v;
  }
  return sum;
};

/** Every disagreement between the branch labels, the other sheets and the equipment totals. */
export function branchCountIssues(input: BranchCountInput): BranchCountIssue[] {
  const read = readBranchLabels(input.sheets);
  if (!read.length) return [];
  const out: BranchCountIssue[] = [];

  // ONE LABEL: more microinverters than modules on one branch. Only a label that names the inverters
  // as MICROinverters says each one has its own module(s).
  for (const s of read) {
    for (const l of s.labels) {
      if (l.inverters != null && l.inverters > l.modules && /MICRO/.test(l.excerpt.replace(/\s/g, ""))) out.push({ kind: "more-inverters-than-modules", label: l });
    }
  }

  // Everything below compares labels with something else, and the labels may be another array's.
  const secondSystem = input.sheets.some((s) => SECOND_SYSTEM.test(s.text));
  if (secondSystem) return out;
  const usable = read.filter((s) => !s.existingPv && !s.conflicted);

  // THE SAME BRANCH ON TWO SHEETS.
  const byNumber = new Map<number, BranchLabel[]>();
  for (const s of usable) for (const l of s.labels) byNumber.set(l.n, [...(byNumber.get(l.n) ?? []), l]);
  for (const [n, labels] of [...byNumber.entries()].sort((a, b) => a[0] - b[0])) {
    if (new Set(labels.map((l) => l.modules)).size > 1) out.push({ kind: "sheets-disagree", device: "modules", n, readings: labels });
    const withInv = labels.filter((l) => l.inverters != null);
    if (new Set(withInv.map((l) => l.inverters)).size > 1) out.push({ kind: "sheets-disagree", device: "inverters", n, readings: withInv });
  }

  // THE LABELS AGAINST THE EQUIPMENT TOTAL. The total counts only where a sheet prints the same
  // number the parser read; a label sum some sheet prints as a total is not called wrong.
  const stated = readStatedTotals(input.sheets);
  const totals: Record<BranchCountDevice, { value: number; quote: SheetQuote } | null> = {
    modules: input.moduleTotal != null && stated.modules.has(input.moduleTotal) ? { value: input.moduleTotal, quote: stated.modules.get(input.moduleTotal)! } : null,
    inverters: input.inverterTotal != null && stated.inverters.has(input.inverterTotal) ? { value: input.inverterTotal, quote: stated.inverters.get(input.inverterTotal)! } : null,
  };
  const reported = new Set<string>();
  for (const s of usable) {
    for (const device of ["modules", "inverters"] as const) {
      const total = totals[device];
      const sum = sumOf(s.labels, device);
      if (!total || sum == null || sum === total.value || stated[device].has(sum)) continue;
      const key = `${device}|${sum}|${total.value}`;
      if (reported.has(key)) continue;
      if (sum > total.value) {
        reported.add(key);
        out.push({ kind: "sum-over-total", device, sheet: s.sheet, sum, total: total.value, labels: s.labels, totalQuote: total.quote });
        continue;
      }
      // SHORT only where the sheet is proved to show every branch: its other count adds up exactly.
      const other: BranchCountDevice = device === "modules" ? "inverters" : "modules";
      const otherTotal = totals[other];
      const otherSum = sumOf(s.labels, other);
      if (otherTotal && otherSum === otherTotal.value) {
        reported.add(key);
        out.push({ kind: "sum-under-total", device, sheet: s.sheet, sum, total: total.value, labels: s.labels, totalQuote: total.quote });
      }
    }
  }
  return out;
}
