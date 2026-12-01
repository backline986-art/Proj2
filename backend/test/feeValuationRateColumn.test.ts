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
  assert.match(l.reason, /\$125\.00 for the first \$2,000 plus \$14\.00 per \$1,000 or part thereof above it, on a valuation of \$9,500: \$237\.00/, l.reason);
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

// ── REVIEW #367: round-up synonyms, .99 bounds, a cell's own step, a percent cell ──────────────
// Every round-up wording a schedule prints rounds a part step up — on both footnote layouts.
for (const [wording, tag] of [["or portion thereof", "H"], ["or part thereof", "I"], ["or fractional part thereof", "J"], ["or any portion thereof", "K"]] as const) {
  const note = `* Fee amount for the first value indicated plus additional fee per $1,000 ${wording}`;
  const onRow = `Synthetic Town ${tag}1 ("${wording}" on each row)`;
  const onSibling = `Synthetic Town ${tag}2 ("${wording}" once on a sibling)`;
  save(onRow, PDF_ROWS.map((label, i) => ({ minValuationUsd: BANDS[i][0], maxValuationUsd: BANDS[i][1], feeUsd: BANDS[i][2], label: `${label} ${note}` })));
  save(onSibling, [
    { minValuationUsd: 1, maxValuationUsd: 500, feeUsd: 50, label: `$1 - $500 | Minimum fee | $50.00 ${note}` },
    ...HTML_ROWS.map((label, i) => ({ minValuationUsd: BANDS[i][0], maxValuationUsd: BANDS[i][1], feeUsd: BANDS[i][2], label })),
  ]);
  for (const ahj of [onRow, onSibling]) {
    check(`P5 ${ahj}: $3,001 → $153.00 and $9,500 → $237.00 (a part step rounds up)`, () => {
      assert.equal(line(ahj, 3001).feeUsd, 153);
      assert.equal(line(ahj, 9500).feeUsd, 237);
    });
  }
}
save("Synthetic Town L (unread rounding wording)", PDF_ROWS.map((label, i) => ({ minValuationUsd: BANDS[i][0], maxValuationUsd: BANDS[i][1], feeUsd: BANDS[i][2],
  label: `${label} * Fee amount for the first value indicated plus additional fee per $1,000 or increment thereof` })));
check("X5 an \"or <x> thereof\" rounding rule that cannot be read refuses — it never floors", () => {
  const l = line("Synthetic Town L (unread rounding wording)", 3001);
  assert.equal(l.feeUsd, null, `priced ${l.feeUsd}`);
  assert.match(l.reason, /FORMULA, not a flat fee/);
});

// .99 upper bounds: the first value indicated is $2,000 (the round figure), not $1,999.
const CENT_PDF = ["$500 - $1,999.99 | $50.00 | $5.00", "$2,000 - $24,999.99 | $125.00 | $14.00", "$25,000 - $49,999.99 | $447.00 | $10.00"];
const CENT_HTML = ["$500 to $1,999.99* | $50.00 | $5.00", "$2,000 to $24,999.99* | $125.00 | $14.00", "$25,000 to $49,999.99* | $447.00 | $10.00"];
const CENT_BANDS: Array<[number, number, number]> = [[500, 1999.99, 50], [2000, 24999.99, 125], [25000, 49999.99, 447]];
save("Synthetic Town M (.99 bounds, PDF, footnote on each row)", CENT_PDF.map((label, i) => ({ minValuationUsd: CENT_BANDS[i][0], maxValuationUsd: CENT_BANDS[i][1], feeUsd: CENT_BANDS[i][2], label: `${label} ${FOOTNOTE}` })));
save("Synthetic Town N (.99 bounds, HTML, footnote on a sibling)", [
  { minValuationUsd: 1, maxValuationUsd: 499.99, feeUsd: 50, label: `$1 - $499.99 | Minimum fee | $50.00 ${FOOTNOTE}` },
  ...CENT_HTML.map((label, i) => ({ minValuationUsd: CENT_BANDS[i][0], maxValuationUsd: CENT_BANDS[i][1], feeUsd: CENT_BANDS[i][2], label })),
]);
for (const ahj of ["Synthetic Town M (.99 bounds, PDF, footnote on each row)", "Synthetic Town N (.99 bounds, HTML, footnote on a sibling)"]) {
  check(`P6 ${ahj}: $2,000 → $125.00, $3,000 → $139.00, $25,000 → $447.00`, () => {
    assert.equal(line(ahj, 2000).feeUsd, 125);
    assert.equal(line(ahj, 3000).feeUsd, 139);
    assert.equal(line(ahj, 25000).feeUsd, 447);
  });
}

// A rate cell that names its own step must agree with the footnote.
check("X6 a cell printed \"per $100\" under a footnote that says $1,000 refuses (the schedule disagrees with itself)", () => {
  const sib: FeeBracket[] = [{ feeUsd: 50, label: `$1 - $500 | Minimum fee | $50.00 ${FOOTNOTE}` }];
  assert.equal(FS.parseValuationLadder({ feeUsd: 10, label: "$501 - $2,000 | $10.00 | $3.05 per $100" }, sib), null);
  save("Synthetic Town O (cell step disagrees)", [...sib, { minValuationUsd: 501, maxValuationUsd: 2000, feeUsd: 10, label: "$501 - $2,000 | $10.00 | $3.05 per $100" }]);
  assert.equal(line("Synthetic Town O (cell step disagrees)", 1500).feeUsd, null);
});
check("P7 a cell whose own step agrees with the footnote walks", () => {
  const sib: FeeBracket[] = [{ feeUsd: 50, label: `$1 - $500 | Minimum fee | $50.00 ${FOOTNOTE}` }];
  const l = FS.parseValuationLadder({ feeUsd: 125, label: "$2,001 - $25,000 | $125.00 | $14.00 per $1,000" }, sib);
  assert.ok(l, "no ladder");
  assert.equal(FS.evaluateValuationLadder(l!, 9500), 237);
});
check("X7 a percent third cell is not a dollar-per-step rate", () => {
  assert.equal(FS.valuationRateColumn("$2,001 - $25,000 | $125.00 | 2.5%"), null);
  assert.equal(FS.valuationRateColumn("$2,001 - $25,000 | $125.00 | 2.5 %"), null);
});

// ── RE-REVIEW #367: the round-up clause anywhere in the note, any cell unit, the marked footnote ──
const onEachRow = (ahj: string, note: string, rows = PDF_ROWS): void =>
  save(ahj, rows.map((label, i) => ({ minValuationUsd: BANDS[i][0], maxValuationUsd: BANDS[i][1], feeUsd: BANDS[i][2], label: `${label} ${note}` })));
const onASibling = (ahj: string, note: string, rows = HTML_ROWS): void =>
  save(ahj, [
    { minValuationUsd: 1, maxValuationUsd: 500, feeUsd: 50, label: `$1 - $500 | Minimum fee | $50.00 ${note}` },
    ...rows.map((label, i) => ({ minValuationUsd: BANDS[i][0], maxValuationUsd: BANDS[i][1], feeUsd: BANDS[i][2], label })),
  ]);
const NOTE = (ending: string) => `* Fee amount for the first value indicated plus additional fee per $1,000${ending}`;

// A round-up clause that does not come straight after the step still rounds up.
const ROUNDS_UP = [" (or fraction thereof)", " of valuation or fraction thereof", " valuation or fraction thereof",
  " of valuation, or any portion thereof", " (or portion thereof)", " or fraction of $1,000", " or portion of $1,000", " or any part of $1,000"];
ROUNDS_UP.forEach((ending, i) => {
  for (const [ahj, put] of [[`Synthetic Town R${i}a (row)`, onEachRow], [`Synthetic Town R${i}b (sibling)`, onASibling]] as const) {
    put(ahj, NOTE(ending));
    check(`P8 "${ending.trim()}" — ${ahj}: $3,001 → $153.00, $9,500 → $237.00`, () => {
      assert.equal(line(ahj, 3001).feeUsd, 153, line(ahj, 3001).reason);
      assert.equal(line(ahj, 9500).feeUsd, 237);
    });
  }
});
// Rounding words that cannot be read refuse, on both layouts, in both readers.
[" or fraction", " or a fraction", " or increment thereof"].forEach((ending, i) => {
  for (const [ahj, put] of [[`Synthetic Town U${i}a (row)`, onEachRow], [`Synthetic Town U${i}b (sibling)`, onASibling]] as const) {
    put(ahj, NOTE(ending));
    check(`X8 "${ending.trim()}" — ${ahj}: an unread rounding rule refuses, never floors`, () => {
      assert.equal(line(ahj, 3001).feeUsd, null);
    });
  }
});
check("X8b the printed-clause reader refuses \"or fraction\" alone and reads \"or fraction of $1,000\" as a round-up", () => {
  const clause = (tail: string): FeeBracket => ({ feeUsd: 220, label: `$2,001 - $25,000 | Fee for the first $2,000 | $ 220.00 ... For each additional $1,000 ${tail} up to and including $25,000 | $ | 13.00` });
  assert.equal(FS.parseValuationLadder(clause("or fraction")), null);
  assert.equal(FS.parseValuationLadder(clause("or fraction of $1,000"))?.roundUp, true);
  assert.equal(FS.parseValuationLadder(clause(""))?.roundUp, false);
});

// A rate cell's own unit, in any spelling, is never replaced by the footnote's step.
const CELL_UNITS = ["$3.05 per 100", "$3.05/100", "$3.05 (per $100)", "$3.05 per each $100", "$3.05 for every $100", "$3.05 ea. $100", "$3.05 per hundred", "$3.05 | per $100"];
CELL_UNITS.forEach((cell, i) => {
  for (const [ahj, rowLabel, withNote] of [
    [`Synthetic Town V${i}a (row)`, `$501 - $2,000 | $10.00 | ${cell}`, true],
    [`Synthetic Town V${i}b (sibling)`, `$501 to $2,000* | $10.00 | ${cell}`, false],
  ] as const) {
    save(ahj, [
      { minValuationUsd: 1, maxValuationUsd: 500, feeUsd: 5, label: `$1 - $500 | Minimum fee | $5.00${withNote ? "" : ` ${FOOTNOTE}`}` },
      { minValuationUsd: 501, maxValuationUsd: 2000, feeUsd: 10, label: withNote ? `${rowLabel} ${FOOTNOTE}` : rowLabel },
    ]);
    check(`X9 cell "${cell}" — ${ahj}: refuses, never $13.05`, () => {
      assert.equal(line(ahj, 1500).feeUsd, null, `priced ${line(ahj, 1500).feeUsd}`);
    });
  }
});

// Two footnotes that disagree: the marked row takes its own marker's note; an unmarked row refuses.
const TWO_NOTES: FeeBracket[] = [
  { minValuationUsd: 1, maxValuationUsd: 500, feeUsd: 50, label: "$1 - $500 | Minimum fee | $50.00 * Fee amount for the first value indicated plus additional fee per $100 or fraction thereof" },
  { minValuationUsd: 2001, maxValuationUsd: 25000, feeUsd: 125, label: "$2,001 to $25,000** | $125.00 | $14.00" },
  { minValuationUsd: 25001, maxValuationUsd: 50000, feeUsd: 447, label: "$25,001 to $50,000** | $447.00 | $10.00 ** Fee amount for the first value indicated plus additional fee per $1,000 or fraction thereof" },
];
save("Synthetic Town W (two marked footnotes)", TWO_NOTES);
check("P9 a row marked ** takes the ** footnote, not the first one in the schedule", () => {
  assert.equal(line("Synthetic Town W (two marked footnotes)", 3000).feeUsd, 139);
  assert.equal(line("Synthetic Town W (two marked footnotes)", 9500).feeUsd, 237);
});
save("Synthetic Town X (two notes, unmarked rows)", TWO_NOTES.map((b) => ({ ...b, label: String(b.label).replace(/\*\* \|/, " |") })));
check("X10 an unmarked row under two footnotes that disagree on the step refuses", () => {
  assert.equal(line("Synthetic Town X (two notes, unmarked rows)", 3000).feeUsd, null);
});
save("Synthetic Town Y (marker with no footnote)", [TWO_NOTES[0], { ...TWO_NOTES[1], label: "$2,001 to $25,000*** | $125.00 | $14.00" }]);
check("X11 a marked row whose marker no footnote carries refuses", () => {
  assert.equal(line("Synthetic Town Y (marker with no footnote)", 3000).feeUsd, null);
});
check("X7b \"2.5 percent\" is not a dollar-per-step rate either", () => {
  assert.equal(FS.valuationRateColumn("$2,001 - $25,000 | $125.00 | 2.5 percent"), null);
});

db.close();
fs.rmSync(tmpDir, { recursive: true, force: true });
console.log(failures === 0 ? "\nfeeValuationRateColumn: all checks passed." : `\nfeeValuationRateColumn: ${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
