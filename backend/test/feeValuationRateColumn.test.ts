// A VALUATION TABLE THAT PRINTS ITS RATE IN A COLUMN IS A FORMULA (#316).
//
// Many building departments print the valuation fee table in three columns:
//
//   Total valuation      | Fee for the first value | Additional fee per $1,000
//   $2,001 - $25,000     | $125.00                 | $14.00
//
// and print the rule once, in a footnote: "Fee amount for the first value indicated plus additional
// fee per $1,000 or fraction thereof". Before #316 a row whose label carried that footnote was
// refused (a clamped estimate took its place), and an ASTERISKED row whose footnote lived on a
// sibling matched nothing at all, so its BASE was priced as a flat fee and every per-$1,000 step was
// silently dropped: an under-quote that looks finished.
//
// Every schedule here is synthetic (no real place). Two footnote layouts (on the row's own label;
// printed once on a sibling row) × two row layouts (a PDF row joined with " | "; an HTML table row
// read as text, with an asterisk).
//
//   MUST PASS     $9,500 → $237.00 · $3,000 → $139.00 · $3,001 → $153.00 · $30,000 → $497.00
//   MUST EXCLUDE  a rate column with no readable rule refuses; a two-column table prices flat; a
//                 base that disagrees with the bracket's own fee refuses.
//
//   npx tsx backend/test/feeValuationRateColumn.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fee-rate-column-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.BACKUP_DIR = path.join(tmpDir, "backups");
process.env.SEED_TEST_INSTALLER = "false";
process.env.FEE_RESEARCH = "off";
process.env.CODE_RESEARCH = "off";
process.env.PERMIT_PROCESS_LOOKUP = "off";
// The contract IS the valuation here, so each case names the valuation it walks.
process.env.PERMIT_VALUATION_CONTRACT_FACTOR = "1";
delete process.env.PERMIT_VALUATION_PER_WATT;

const { openDatabase } = await import("../src/db");
const FS = await import("../src/feeSchedules");
type ProjectRecord = import("../../shared/src/types").ProjectRecord;
type FeeScheduleFinding = import("../src/feeSchedules").FeeScheduleFinding;
type FeeBracket = import("../src/feeSchedules").FeeBracket;

const db = await openDatabase();
let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const FOOTNOTE = "* Fee amount for the first value indicated plus additional fee per $1,000 or fraction thereof";

// Row layouts. PDF: cells joined with " | ". HTML: a table row read as text, the range asterisked.
const PDF_ROWS = ["$501 - $2,000 | $50.00 | $5.00", "$2,001 - $25,000 | $125.00 | $14.00", "$25,001 - $50,000 | $447.00 | $10.00"];
const HTML_ROWS = ["$501 to $2,000* | $50.00 | $5.00", "$2,001 to $25,000* | $125.00 | $14.00", "$25,001 to $50,000* | $447.00 | $10.00"];
const BANDS: Array<[number, number, number]> = [[501, 2000, 50], [2001, 25000, 125], [25001, 50000, 447]];

/** Footnote appended to every row's own label. */
const footnoteOnRow = (rows: string[]): FeeBracket[] =>
  rows.map((label, i) => ({ minValuationUsd: BANDS[i][0], maxValuationUsd: BANDS[i][1], feeUsd: BANDS[i][2], label: `${label} ${FOOTNOTE}` }));
/** Footnote printed once, on a sibling row of the same schedule (the asterisked layout). */
const footnoteOnSibling = (rows: string[]): FeeBracket[] => [
  { minValuationUsd: 1, maxValuationUsd: 500, feeUsd: 50, label: `$1 - $500 | Minimum fee | $50.00 ${FOOTNOTE}` },
  ...rows.map((label, i) => ({ minValuationUsd: BANDS[i][0], maxValuationUsd: BANDS[i][1], feeUsd: BANDS[i][2], label })),
];

const finding = (over: Partial<FeeScheduleFinding>): FeeScheduleFinding => ({
  found: true, reason: "", basis: "valuation", brackets: [], notes: "", sourceUrl: "", sourceQuote: "", sourceKind: "official", ...over,
});
const save = (ahj: string, brackets: FeeBracket[]): void => {
  const out = FS.saveFeeSchedule(db, { state: "WY", ahj, track: "permit" }, finding({
    brackets, sourceUrl: `https://www.${ahj.toLowerCase().replace(/[^a-z]/g, "")}.example.gov/fees`, sourceQuote: String(brackets[1]?.label ?? ""),
  }));
  assert.equal(out.saved, true, out.reason);
};
const project = (ahj: string, snap: Record<string, unknown>, dcKw: number | null = null): ProjectRecord => ({
  id: `rate-col-${ahj}`, state: "WY", ahj, utility: "", systemSizeAcKw: null, systemSizeDcKw: dcKw,
  parserSnapshot: snap, clientId: "", status: "qc_passed",
} as unknown as ProjectRecord);
const line = (ahj: string, valuationUsd: number) => {
  const res = FS.feeForProject(db, project(ahj, { jobValue: String(valuationUsd) }), "permit");
  assert.ok(res && res.lines?.length, "no schedule line");
  return res.lines![0];
};

const LAYOUTS: Array<[string, FeeBracket[]]> = [
  ["Synthetic Town A (PDF rows, footnote on each row)", footnoteOnRow(PDF_ROWS)],
  ["Synthetic Town B (HTML rows, footnote on each row)", footnoteOnRow(HTML_ROWS)],
  ["Synthetic Town C (PDF rows, footnote once on a sibling)", footnoteOnSibling(PDF_ROWS)],
  ["Synthetic Town D (HTML asterisked rows, footnote once on a sibling)", footnoteOnSibling(HTML_ROWS)],
];
for (const [ahj, brackets] of LAYOUTS) save(ahj, brackets);

// ── MUST PASS ────────────────────────────────────────────────────────────────────────
const EXPECTED: Array<[number, number, string]> = [
  [9500, 237, "125 + ceil(7,500/1,000)=8 × 14"],
  [3000, 139, "125 + 1 × 14"],
  [3001, 153, "125 + ceil(1.001)=2 × 14 (or fraction thereof)"],
  [30000, 497, "447 + 5 × 10"],
];
for (const [ahj] of LAYOUTS) {
  for (const [valuation, fee, why] of EXPECTED) {
    check(`P1 ${ahj}: valuation $${valuation} → $${fee.toFixed(2)} (${why})`, () => {
      const l = line(ahj, valuation);
      assert.equal(l.feeUsd, fee, `quoted ${l.feeUsd} — ${l.reason}`);
    });
  }
}

check("P2 the reason names the reading used, and a contract-sourced walk is not an estimate", () => {
  const l = line(LAYOUTS[3][0], 9500);
  assert.match(l.reason, /rate column and its footnote/, l.reason);
  assert.match(l.reason, /\$125\.00 for the first \$2,000 plus \$14\.00 per \$1,000 or fraction thereof/, l.reason);
  assert.equal(l.valuationEstimated, false);
});

check("P3 fromEstimatedValuation is set exactly as the existing ladder sets it: a per-watt valuation is an estimate", () => {
  const res = FS.feeForProject(db, project(LAYOUTS[2][0], {}, 2), "permit");
  const l = res!.lines![0];
  assert.ok(l.feeUsd != null, `refused: ${l.reason}`);
  assert.equal(l.valuationEstimated, true);
});

check("P4 the printed-clause ladder still parses first and names its own reading", () => {
  const clause: FeeBracket = { feeUsd: 220, label: "$2,001 - $25,000 | Fee for the first $2,000 | $ 220.00 ... For each additional $1,000 or fraction thereof up to and including $25,000 | $ | 13.00" };
  const ladder = FS.parseValuationLadder(clause);
  assert.equal(ladder?.reading, "printed clause");
  assert.equal(ladder?.aboveUsd, 2000);
});

// ── MUST EXCLUDE ─────────────────────────────────────────────────────────────────────
save("Synthetic Town E (rate column, no footnote)", PDF_ROWS.map((label, i) => ({ minValuationUsd: BANDS[i][0], maxValuationUsd: BANDS[i][1], feeUsd: BANDS[i][2], label })));
check("X1 a rate column whose step rule is NOT in the schedule's stored text refuses — never the $125 base", () => {
  const l = line("Synthetic Town E (rate column, no footnote)", 9500);
  assert.equal(l.feeUsd, null, `priced ${l.feeUsd}`);
  assert.match(l.reason, /FORMULA, not a flat fee/, l.reason);
});

save("Synthetic Town F (two-column table)", [
  { minValuationUsd: 1, maxValuationUsd: 2000, feeUsd: 75, label: "$1 - $2,000 | $75.00" },
  { minValuationUsd: 2001, maxValuationUsd: 25000, feeUsd: 210, label: "$2,001 to $25,000 | $210.00" },
  { minValuationUsd: 25001, maxValuationUsd: null, feeUsd: 400, label: "$25,001 and up | $400.00 | N/A" },
]);
check("X2 a two-column valuation table (range | flat fee) still prices flat", () => {
  assert.equal(line("Synthetic Town F (two-column table)", 9500).feeUsd, 210);
  assert.equal(line("Synthetic Town F (two-column table)", 30000).feeUsd, 400, "an N/A third column is not a rate");
  assert.equal(FS.valuationRateColumn("$1 - $2,000 | $75.00"), null);
  assert.equal(FS.valuationRateColumn("$25,001 and up | $400.00 | N/A"), null);
});

save("Synthetic Town G (base disagrees)", footnoteOnSibling(PDF_ROWS).map((b) => b.feeUsd === 125 ? { ...b, feeUsd: 130 } : b));
check("X3 a printed base that disagrees with the bracket's own fee is refused (sub-cent rule)", () => {
  const l = line("Synthetic Town G (base disagrees)", 9500);
  assert.equal(l.feeUsd, null, `priced ${l.feeUsd}`);
  assert.equal(FS.parseValuationLadder({ feeUsd: 125.01, label: `${PDF_ROWS[1]} ${FOOTNOTE}` }), null);
});

check("X4 a footnote is not read off a sibling's own amount-bearing formula", () => {
  const siblings: FeeBracket[] = [{ feeUsd: 104, label: "$1 - $4,000 | $104 + $13.34 for each add'l $1000 over $1,000" }];
  assert.equal(FS.parseValuationLadder({ feeUsd: 125, label: PDF_ROWS[1] }, siblings), null);
});

db.close();
fs.rmSync(tmpDir, { recursive: true, force: true });
console.log(failures === 0 ? "\nfeeValuationRateColumn: all checks passed." : `\nfeeValuationRateColumn: ${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
