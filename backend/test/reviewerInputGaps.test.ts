// THE WIRE TABLE IS READ, AND A NOT-CHECKED RECORD SAYS WHY (#416).
//
// The 12-job intake re-run on main (2026-12-02) found "a wire table is not on the plans" on 12 of 12
// jobs whose one-line sheet carried one, and "the PV breaker rating is not on the plans" on 8 of 12,
// 6 of them a value the parse had read and withheld for a person. The row reader started a row only
// at "TAG n", so a table printing a bare tag number read zero rows; the breaker checks never ran on
// a withheld reading; and every gap read as the plans' fault. This suite pins:
//   1. a GENERATED set of table layouts (bare tags, separators, split headers, layout text, column
//      orders, amp spellings) is read row for row, and both per-tag breaker checks (Table 250.122
//      EGC, 240.4 ampacity) run on every tag;
//   2. what must stay unread: a conduit schedule with no OCPD column, numbered notes, a sheet with no
//      table, a table read column by column, an ampacity column that makes the OCPD a guess;
//   3. three messages: "not on the plans" (searched, absent), "read ... waiting for a person"
//      (withheld), "could not be read" (found, not parsed);
//   4. a withheld breaker / conductor is used, marked "(read, unconfirmed)", and never blocks.
// Every value and name is synthetic.
//
// Run: npx tsx backend/test/reviewerInputGaps.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import type { ProjectRecord, ReviewerFinding } from "../../shared/src/types";
import { evaluateWireTableFindings, readWireTableRows, readWireTables } from "../src/wireTableArithmetic";
import { evaluateElectricalSizingFindings } from "../src/electricalSizing";
import { notCheckedRecord, withheldReading } from "../src/checkRecords";
import { buildReviewerReport } from "../src/reviewerEngine";

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const mk = (snapshot: Record<string, unknown>, interco = "Load-side breaker"): ProjectRecord => ({
  id: "input-gaps", clientId: "c", homeownerName: "Synthetic Owner", projectAddress: "1 Test Way",
  city: "Testville", state: "OR", zip: "97000", ahj: "City of Testville", utility: "Test Power",
  interconnectionMethod: interco, status: "pending",
  parserSnapshot: { state: "OR", ahj: "City of Testville", mounting: "Roof mount", interco, ...snapshot },
} as unknown as ProjectRecord);
const byId = (fs: ReviewerFinding[], id: string): ReviewerFinding | undefined => fs.find((f) => f.id === id);
/** The tags a check (its violation, or its pass record) names. */
const tagsIn = (fs: ReviewerFinding[], ruleId: string): string[] =>
  [...new Set(fs.filter((f) => f.id === ruleId || f.id === `${ruleId}.pass`).flatMap((f) => [...f.message.matchAll(/Tag (\d+)/g)].map((m) => m[1])))].sort();

// --- 1. GENERATED TABLE LAYOUTS --------------------------------------------------------------------

// A small seeded generator, so a failure names a layout that reproduces.
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];

interface Row { tag: number; qty: number; size: string; ins: string; ocpd: number; ground: string; raceway: string }
// Circuits a residential one-line carries, each self-consistent (EGC per Table 250.122).
const CIRCUITS: Array<Omit<Row, "tag" | "raceway">> = [
  { qty: 2, size: "10", ins: "THWN-2", ocpd: 20, ground: "10" },
  { qty: 3, size: "10", ins: "THWN-2", ocpd: 30, ground: "10" },
  { qty: 3, size: "8", ins: "THWN-2", ocpd: 40, ground: "10" },
  { qty: 3, size: "6", ins: "THWN-2", ocpd: 60, ground: "10" },
  { qty: 3, size: "4", ins: "THWN-2", ocpd: 80, ground: "8" },
  { qty: 2, size: "12", ins: "THWN-2", ocpd: 20, ground: "12" },
];
const RACEWAYS = ["3/4 EMT", "3/4\" EMT", "1\" PVC", "1 EMT", "FREE AIR"];
const SEPARATORS = [" | ", " │ ", "\t", " • ", " "] as const;
const AMPS = [(n: number) => `${n}A`, (n: number) => `${n} A`, (n: number) => `${n} AMPS`];
type Order = "cog" | "cgo";
const HEADERS: Record<Order, { one: string[]; split: [string[], string[]] }> = {
  cog: { one: ["TAG", "CONDUCTORS", "OCPD", "EQUIPMENT GROUND", "CONDUIT"], split: [["TAG", "CONDUCTOR", "OCPD", "EQUIPMENT", "CONDUIT"], ["", "SIZE", "(A)", "GROUND", "SIZE"]] },
  cgo: { one: ["TAG", "CONDUCTORS", "EGC", "OCPD", "CONDUIT"], split: [["WIRE", "CONDUCTOR", "EQUIPMENT", "OCPD", "CONDUIT"], ["TAG", "SIZE", "GROUND", "(A)", "SIZE"]] },
};

interface Layout { seed: number; text: string; rows: Row[]; desc: string; layout: boolean }
function layoutFor(seed: number): Layout {
  const r = rng(seed);
  const sep = pick(r, SEPARATORS);
  const order = pick(r, ["cog", "cgo"] as const);
  const headerStyle = pick(r, ["one", "split"] as const);
  const lines = pick(r, [false, true]); // layout text: a page marker and one row per line
  const amp = pick(r, AMPS);
  const labelGround = sep === " " || sep === "\t" ? true : r() < 0.5; // unseparated: the ground is labelled
  const first = pick(r, [1, 1, 1, 3]);
  const rows: Row[] = Array.from({ length: 4 }, (_, i) => ({ tag: first + i, ...pick(r, CIRCUITS), raceway: pick(r, RACEWAYS) }));
  const head = headerStyle === "one" ? HEADERS[order].one.join(sep) : HEADERS[order].split.map((l) => l.filter(Boolean).join(sep)).join(lines ? "\n" : " ");
  const cell = (row: Row) => {
    const phase = `(${row.qty}) #${row.size} ${row.ins}`;
    const ground = labelGround ? `(1) #${row.ground} ${pick(r, ["EGC", "GND", "CU GROUND", "THWN-2 EGC"])}` : `(1) #${row.ground} THWN-2`;
    const cells = order === "cog" ? [String(row.tag), phase, amp(row.ocpd), ground, row.raceway] : [String(row.tag), phase, ground, amp(row.ocpd), row.raceway];
    return cells.join(sep);
  };
  const body = rows.map(cell).join(lines ? "\n" : " ");
  const title = pick(r, ["WIRE SCHEDULE", "CONDUCTOR AND CONDUIT SCHEDULE", "WIRE TABLE", ""]);
  const sheet = "SHEET NUMBER: E-3 ONE-LINE DIAGRAM";
  const tail = pick(r, ["", "NOTES: 1. ALL CONDUCTORS COPPER UNLESS NOTED.", "GROUNDING ELECTRODE PER NEC 250.50."]);
  const page = [sheet, title, head, body, tail].filter(Boolean).join(lines ? "\n" : " ");
  const text = lines ? `--- PAGE 1 ---\n${page}` : page;
  return { seed, text, rows, layout: lines, desc: `seed ${seed}: sep ${JSON.stringify(sep)}, ${order}, header ${headerStyle}, ${lines ? "layout lines" : "one line"}, ground ${labelGround ? "labelled" : "by column"}, tags from ${first}` };
}

console.log("\n1. GENERATED LAYOUTS: EVERY ROW READ, BOTH BREAKER CHECKS RUN ON EVERY TAG");
const LAYOUTS = Array.from({ length: 60 }, (_, i) => layoutFor(1000 + i));
check("the generator covers every separator, both column orders, both header styles and both text shapes", () => {
  const descs = LAYOUTS.map((l) => l.desc).join("\n");
  for (const s of SEPARATORS) assert.ok(descs.includes(`sep ${JSON.stringify(s)}`), `no layout with ${JSON.stringify(s)}`);
  for (const k of ["cog", "cgo", "header one", "header split", "layout lines", "one line", "ground by column", "ground labelled"]) assert.ok(descs.includes(k), k);
});
for (const l of LAYOUTS) {
  check(`MUST PASS: ${l.desc}`, () => {
    const docs = [{ label: "One-line", text: l.text }];
    // The reader sees the layout text with its page marker as one page (evaluate splits it so).
    const pages = l.layout ? [{ label: "One-line", text: l.text.replace(/^--- PAGE 1 ---\n/, "").split("\n").join(" ¶ ") }] : [{ label: "One-line", text: l.text }];
    const rows = readWireTableRows(pages, false);
    assert.deepEqual(
      rows.map((x) => [x.tag, x.phase.size, x.phaseQty, x.ground.size, x.ocpd]),
      l.rows.map((x) => [String(x.tag), x.size, x.qty, x.ground, x.ocpd]),
      l.text,
    );
    const fs = evaluateWireTableFindings(mk({ planSetExtractedText: "" }), { documentTexts: docs });
    const want = l.rows.map((x) => String(x.tag)).sort();
    assert.deepEqual(tagsIn(fs, "city.elec.wire-table-egc-undersized"), want, "the 250.122 EGC check covers every tag");
    assert.deepEqual(tagsIn(fs, "city.elec.wire-table-ocpd-over-ampacity"), want, "the 240.4 ampacity check covers every tag");
    assert.equal(byId(fs, "city.elec.wire-table.not-checked"), undefined);
  });
}
check("MUST PASS (issue example): a 4-row table with bare tags is read into 4 rows and both breaker checks run", () => {
  const text = "SHEET NUMBER: E-3 WIRE TABLE TAG | CONDUCTORS | OCPD | GROUND | CONDUIT "
    + "1 | (2) #10 THWN-2 | 20A | #10 EGC | 3/4 EMT 2 | (3) #8 THWN-2 | 40A | #10 EGC | 3/4 EMT "
    + "3 | (3) #6 THWN-2 | 60A | #10 EGC | 1 EMT 4 | (3) #4 THWN-2 | 80A | #8 EGC | 1-1/4 EMT";
  const fs = evaluateWireTableFindings(mk({ planSetExtractedText: text }));
  assert.equal(readWireTableRows([{ label: "p", text }], false).length, 4);
  assert.deepEqual(tagsIn(fs, "city.elec.wire-table-egc-undersized"), ["1", "2", "3", "4"]);
  assert.deepEqual(tagsIn(fs, "city.elec.wire-table-ocpd-over-ampacity"), ["1", "2", "3", "4"]);
  assert.doesNotMatch(fs.map((f) => f.message).join(" "), /not on the plans/);
});
check("a bare-tag row's arithmetic still bites: #10 EGC behind 80 A is short of Table 250.122's #8", () => {
  const text = "TAG | CONDUCTORS | OCPD | GROUND 1 | (2) #10 THWN-2 | 20A | #10 EGC 2 | (3) #4 THWN-2 | 80A | #10 EGC";
  const f = byId(evaluateWireTableFindings(mk({ planSetExtractedText: text })), "city.elec.wire-table-egc-undersized");
  assert.ok(f);
  assert.equal(f.severity, "warning");
  assert.match(f.message, /Tag 2 \(Uploaded plan-set document text\): #4 CU THWN-2 behind a 80 A OCPD -> Table 250\.122 requires at least #8 CU/);
});
check("an ampacity column beside the OCPD: the OCPD is read by cell position, never the ampacity", () => {
  const text = "TAG | CONDUCTOR | AMPACITY | OCPD | GROUND 1 | (2) #10 THWN-2 | 40A | 20A | #10 EGC 2 | (3) #8 THWN-2 | 55A | 40A | #10 EGC";
  assert.deepEqual(readWireTableRows([{ label: "p", text }], false).map((r) => [r.tag, r.ocpd]), [["1", 20], ["2", 40]]);
});
check("a description cell naming a string or inverter number is not read as the next tag", () => {
  const text = "TAG | DESCRIPTION | CONDUCTORS | OCPD | GROUND 1 | STRING 2 TO COMBINER | (2) #10 PV WIRE | 20A | #6 BARE 2 | COMBINER TO INVERTER 1 | (4) #10 THWN-2 | 20A | #10 EGC";
  assert.deepEqual(readWireTableRows([{ label: "p", text }], false).map((r) => [r.tag, r.phaseQty, r.ground.size]), [["1", 2, "6"], ["2", 4, "10"]]);
});
check("a \"TAG n\" table under a separated header reads its bare OCPD too", () => {
  const text = "TAG | CONDUCTORS | OCPD | GROUND TAG 1 | (2) #10 THWN-2 | 20A | #10 EGC TAG 2 | (3) #8 THWN-2 | 40A | #10 EGC";
  assert.deepEqual(readWireTableRows([{ label: "p", text }], false).map((r) => [r.tag, r.ocpd]), [["1", 20], ["2", 40]]);
});

console.log("\n2. WHAT MUST STAY UNREAD");
check("MUST EXCLUDE: a conduit schedule with no breaker or ampacity column invents no rows", () => {
  for (const sep of [" | ", " "]) {
    const text = ["CONDUIT SCHEDULE", ["TAG", "CONDUIT", "CONDUCTORS", "GROUND"].join(sep),
      ["1", "3/4\" EMT", "(3) #10 THWN-2", "#10 EGC"].join(sep), ["2", "1\" EMT", "(3) #8 THWN-2", "#10 EGC"].join(sep)].join(" ");
    assert.deepEqual(readWireTableRows([{ label: "p", text }], false), [], sep);
    const rec = byId(evaluateWireTableFindings(mk({ planSetExtractedText: text })), "city.elec.wire-table.not-checked");
    assert.ok(rec);
    assert.match(rec.message, /the OCPD rating per wire tag \(the conductor schedule on .+ lists none\) was not found in the plan text/);
    assert.doesNotMatch(rec.message, /a wire-table header or row .* was not found/);
  }
});
check("MUST EXCLUDE: a sheet with no table still says \"not found\" (worded as a failed read, #349)", () => {
  const rec = byId(evaluateWireTableFindings(mk({ planSetExtractedText: "SHEET NUMBER: A-1 SITE PLAN. ARRAY ON SOUTH ROOF. 36\" FIRE SETBACK FROM RIDGE." })), "city.elec.wire-table.not-checked");
  assert.ok(rec);
  assert.equal(rec.message, "Not checked: a wire-table header or row (conductor, OCPD, ground and raceway per tag) was not found in the plan text (the sheets may state it; a person checks).");
  assert.equal(rec.notCheckedReason, "not_on_plans");
});
check("MUST EXCLUDE: a panel schedule is not the wire table (its circuits never read as tags)", () => {
  const panel = "PANEL SCHEDULE CKT | BREAKER | WIRE | GROUND | LOAD | 1 | 20A | #12 THHN | #12 EGC | LIGHTING | 2 | 30A | #10 THHN | #10 EGC | DRYER |";
  assert.deepEqual(readWireTableRows([{ label: "p", text: panel }], false), []);
  const loadCalc = "LOAD CALCULATION CKT | WIRE | OCPD | GROUND 1 | #12 THHN | 20A | #12 EGC 2 | #10 THHN | 30A | #10 EGC";
  assert.deepEqual(readWireTableRows([{ label: "p", text: loadCalc }], false), []);
  const poles = "CKT | POLES | BREAKER | CONDUCTORS | GROUND 1 | 1 | 20A | #12 THHN | #12 EGC 2 | 2 | 30A | #10 THHN | #10 EGC";
  assert.deepEqual(readWireTableRows([{ label: "p", text: poles }], false), []);
});
check("MUST EXCLUDE: a table titled by its panel, sub-panel, load center or branch circuits reads no rows", () => {
  for (const title of ["MAIN PANEL", "SUBPANEL CIRCUITS", "SUB-PANEL A", "LOAD CENTER LC-1", "BRANCH CIRCUITS"]) {
    const text = `${title} CKT | BREAKER | WIRE | GROUND | DESCRIPTION | 1 | 20A | #12 THHN | #12 EGC | LIGHTING | 2 | 30A | #10 THHN | #10 EGC | DRYER |`;
    assert.deepEqual(readWireTableRows([{ label: "p", text }], false), [], title);
  }
});
check("MUST PASS: a wire table after text ending in \"... MAIN SERVICE PANEL\" still reads", () => {
  for (const head of ["WIRE TABLE TAG | CONDUCTORS | OCPD | GROUND", "TAG | CONDUCTORS | OCPD | GROUND"]) {
    const text = `INTERCONNECTION AT THE MAIN SERVICE PANEL ${head} 1 | (2) #10 THWN-2 | 20A | #10 EGC 2 | (3) #8 THWN-2 | 40A | #10 EGC`;
    assert.deepEqual(readWireTableRows([{ label: "p", text }], false).map((r) => [r.tag, r.ocpd]), [["1", 20], ["2", 40]], head);
  }
});
check("MUST PASS: a panel schedule and the wire table on one sheet, same tag numbers: the wire table still reads", () => {
  const sheet = "SHEET NUMBER: E-3 PANEL SCHEDULE CKT | BREAKER | WIRE | GROUND | LOAD | 1 | 20A | #12 THHN | #12 EGC | LIGHTING | 2 | 30A | #10 THHN | #10 EGC | DRYER | "
    + "WIRE TABLE TAG | CONDUCTORS | OCPD | GROUND | CONDUIT 1 | (2) #10 THWN-2 | 20A | #10 EGC | 3/4 EMT 2 | (3) #8 THWN-2 | 40A | #10 EGC | 3/4 EMT";
  assert.deepEqual(readWireTableRows([{ label: "p", text: sheet }], false).map((r) => [r.tag, r.phase.size, r.ocpd]), [["1", "10", 20], ["2", "8", 40]]);
});
check("numbered notes that mention conductors and breakers are not a table", () => {
  const text = "GENERAL NOTES 1 ALL CONDUCTORS SHALL BE COPPER, #10 MINIMUM. 2 BACKFED BREAKER 40A AT OPPOSITE END OF BUS. 3 EGC #10 CU THROUGHOUT.";
  assert.deepEqual(readWireTableRows([{ label: "p", text }], false), []);
});
check("a table pdf.js read column by column yields no row (header first, then every column)", () => {
  const text = "TAG | CONDUCTORS | OCPD | GROUND 1 2 3 4 (2) #10 THWN-2 (3) #8 THWN-2 (3) #6 THWN-2 (3) #4 THWN-2 20A 40A 60A 80A #10 EGC #10 EGC #10 EGC #8 EGC";
  assert.deepEqual(readWireTableRows([{ label: "p", text }], false), []);
});
check("with an ampacity column and cells that do not line up, the OCPD is a guess: no row", () => {
  const text = "TAG CONDUCTOR AMPACITY OCPD GROUND 1 (2) #10 THWN-2 40A 20A #10 EGC 2 (3) #8 THWN-2 55A 40A #10 EGC";
  assert.deepEqual(readWireTableRows([{ label: "p", text }], false), []);
});
check("a single bare-number row is not a table (two rows in sequence at least)", () => {
  assert.deepEqual(readWireTableRows([{ label: "p", text: "TAG | CONDUCTORS | OCPD | GROUND 1 | (2) #10 THWN-2 | 20A | #10 EGC" }], false), []);
});
check("a table found but not readable says \"could not be read\" and names the sheet, not \"not found\"", () => {
  const text = "SHEET NUMBER: E-3 WIRE SCHEDULE TAG | CONDUCTORS | OCPD | GROUND 1 2 3 4 (2) #10 THWN-2 (3) #8 THWN-2 (3) #6 THWN-2 (3) #4 THWN-2 20A 40A 60A 80A";
  assert.equal(readWireTables([{ label: "p", text }], false).tables.length, 1);
  const rec = byId(evaluateWireTableFindings(mk({ planSetExtractedText: text })), "city.elec.wire-table.not-checked");
  assert.ok(rec);
  assert.match(rec.message, /^Not checked: the rows of the wire table on E-3 \(a table is on the sheet, but no row read as one conductor size, one ground size and one OCPD per tag; a person checks it\) could not be read\.$/);
  assert.equal(rec.notCheckedReason, "unreadable");
});
check("no sheet text at all says the text could not be read, not that the plans lack a table", () => {
  const rec = byId(evaluateWireTableFindings(mk({ planSetExtractedText: "" })), "city.elec.wire-table.not-checked");
  assert.ok(rec);
  assert.match(rec.message, /could not be read/);
  assert.doesNotMatch(rec.message, /not on the plans/);
});

// --- 3 / 4. THE BREAKER: WITHHELD, UNCONFIRMED, NEVER "NOT ON THE PLANS" ---------------------------

// A string-inverter system: 24 A output, #8 THWN-2 CU, nothing on the sheets but the parse's reads.
const withheld = (field: string, value: string, saved = false) => ({ door: "email_intake", recordedAt: "2026-12-02T00:00:00Z", flags: [], uncertain: [{ field, value, kind: "unsure", reason: "synthetic: low confidence", sheet: "E-3", excerpt: "", saved }], conflicts: [], visionPages: [], visionFields: [], pagesNotRead: [], missing: [] });
const BASE = { invMake: "Synthetic Inverters", invModel: "SI-5000", invOutputW: "24", invQty: "1", acConductor: "#8 AWG THWN-2 CU", busRating: "200", mainBreaker: "200" };
const sizing = (snap: Record<string, unknown>) => evaluateElectricalSizingFindings(mk(snap), { loadSide: true });

console.log("\n3. THREE MESSAGES FOR THREE REASONS");
check("withheldReading: a saved:false entry is withheld, a saved:true one and an absent one are not", () => {
  assert.equal(withheldReading({ parseReview: withheld("pvBreaker", "40A") }, "pvBreaker"), "40A");
  assert.equal(withheldReading({ parseReview: withheld("pvBreaker", "40A", true) }, "pvBreaker"), null);
  assert.equal(withheldReading({}, "pvBreaker"), null);
  assert.equal(withheldReading({ parseReview: "garbage" }, "pvBreaker"), null);
});
check("notCheckedRecord keeps the absent-only wording, and says each reason in its own words", () => {
  const base = { ruleId: "x.rule", category: "electrical" as const, title: "X" };
  assert.equal(notCheckedRecord({ ...base, inputs: ["the busbar rating"] }).message, "Not checked: the busbar rating was not found in the plan text (the sheets may state it; a person checks).");
  // #349: the designer is never told unconditionally to add a value the reader did not find.
  assert.equal(notCheckedRecord({ ...base, inputs: ["the busbar rating"] }).designTeamAction, "A person checks the sheets for the busbar rating; if the plan set does not state it, add it so this check can run.");
  assert.doesNotMatch(notCheckedRecord({ ...base, inputs: ["a", "b"] }).message, /not on the plans/);
  const mixed = notCheckedRecord({ ...base, inputs: ["the busbar rating"], unconfirmed: ["the PV breaker rating"], unread: ["the wire table on E-3"] });
  assert.equal(mixed.message, "Not checked: the PV breaker rating was read from the documents but is waiting for a person to confirm it; the wire table on E-3 could not be read; the busbar rating was not found in the plan text (the sheets may state it; a person checks).");
  assert.equal(mixed.notCheckedReason, "unconfirmed");
  assert.deepEqual(mixed.evidenceNeeded, ["the PV breaker rating", "the wire table on E-3", "the busbar rating"]);
});
check("no breaker anywhere: \"not found in the plan text\"", () => {
  const rec = byId(sizing(BASE), "city.elec.sizing-ocpd-under-125.not-checked");
  assert.ok(rec);
  assert.equal(rec.message, "Not checked: the PV breaker / output circuit OCPD rating was not found in the plan text (the sheets may state it; a person checks).");
  assert.equal(rec.notCheckedReason, "not_on_plans");
});
check("a withheld breaker that is not one number: \"read ... waiting for a person\", never \"not on the plans\"", () => {
  const rec = byId(sizing({ ...BASE, parseReview: withheld("pvBreaker", "40A OR 50A (SEE E-3)") }), "city.elec.sizing-ocpd-under-125.not-checked");
  assert.ok(rec);
  assert.match(rec.message, /the PV breaker \/ output circuit OCPD rating was read from the documents but is waiting for a person to confirm it/);
  assert.doesNotMatch(rec.message, /not on the plans/);
  assert.equal(rec.notCheckedReason, "unconfirmed");
});
check("two different breaker values on the sheets: \"could not be read\"", () => {
  const rec = byId(sizing({ ...BASE, planSetExtractedText: "PV BREAKER 40A. ... PV BREAKER 50A." }), "city.elec.sizing-ocpd-under-125.not-checked");
  assert.ok(rec);
  assert.match(rec.message, /the PV breaker \/ output circuit OCPD rating \(the sheets state more than one value\) could not be read/);
  assert.equal(rec.notCheckedReason, "unreadable");
});
check("a withheld DC size reads as waiting for a person on the DC cross-check", () => {
  const fs = buildReviewerReport(mk({ moduleQty: "20", moduleWattage: "400", parseReview: withheld("dcKw", "8.0") })).findings;
  const rec = byId(fs, "city.elec.dc-size-mismatch.not-checked");
  assert.ok(rec);
  assert.match(rec.message, /the DC system size was read from the documents but is waiting for a person to confirm it/);
});

console.log("\n4. A WITHHELD BREAKER IS USED, MARKED UNCONFIRMED, AND NEVER BLOCKS");
check("MUST PASS: a withheld 40 A breaker runs the 125 % and ampacity checks, each saying \"read, unconfirmed\"", () => {
  const fs = sizing({ ...BASE, parseReview: withheld("pvBreaker", "40A") });
  assert.equal(byId(fs, "city.elec.sizing-ocpd-under-125.not-checked"), undefined);
  assert.equal(byId(fs, "city.elec.sizing-ocpd-over-ampacity.not-checked"), undefined);
  const p125 = byId(fs, "city.elec.sizing-ocpd-under-125.pass");
  const pAmp = byId(fs, "city.elec.sizing-ocpd-over-ampacity.pass");
  assert.ok(p125 && pAmp);
  for (const f of [p125, pAmp]) {
    assert.match(f.message, /the PV breaker is 40 A \(read, unconfirmed\)/);
    assert.match(f.message, /withheld for a person to confirm \(pvBreaker\); this result is unconfirmed/);
    assert.doesNotMatch(f.message, /not on the plans/);
  }
});
check("a withheld breaker that fails 125 % is a WARNING, never a blocker, even with every other input on the sheets", () => {
  const sheet = "SINGLE LINE DIAGRAM E-3. (1) SYNTHETIC INVERTERS SI-5000. MAX CONTINUOUS OUTPUT CURRENT 24 A. BUS RATING 200A, MAIN BREAKER 200A. #8 AWG THWN-2 CU INVERTER OUTPUT CIRCUIT.";
  const f = byId(sizing({ ...BASE, planSetExtractedText: sheet, parseReview: withheld("pvBreaker", "20") }), "city.elec.sizing-ocpd-under-125");
  assert.ok(f);
  assert.equal(f.severity, "warning");
  assert.match(f.message, /the PV breaker is 20 A \(read, unconfirmed\)/);
});
check("a saved breaker wins over a withheld reading of another value", () => {
  const f = byId(sizing({ ...BASE, pvBreaker: "40", parseReview: withheld("pvBreaker", "20") }), "city.elec.sizing-ocpd-under-125.pass");
  assert.ok(f);
  assert.match(f.message, /the PV breaker is 40 A \(parser\)/);
  assert.doesNotMatch(f.message, /unconfirmed/);
});
check("a withheld conductor is used for the ampacity check, marked unconfirmed", () => {
  const { acConductor: _c, ...noConductor } = BASE;
  const fs = sizing({ ...noConductor, pvBreaker: "40", parseReview: withheld("acConductor", "#8 AWG THWN-2 CU") });
  const f = byId(fs, "city.elec.sizing-ocpd-over-ampacity.pass");
  assert.ok(f);
  assert.match(f.message, /#8 CU THWN-2 \(read, unconfirmed\)/);
});
check("the reviewer report labels a withheld input as waiting for a person, not as missing from the plans", () => {
  const fs = buildReviewerReport(mk({ ...BASE, parseReview: withheld("pvBreaker", "SEE E-3") })).findings;
  const rec = byId(fs, "city.elec.sizing-ocpd-under-125.not-checked");
  assert.ok(rec);
  assert.equal(rec.evidenceFound?.[0]?.label, "Input read, waiting for a person to confirm");
  const absent = byId(buildReviewerReport(mk(BASE)).findings, "city.elec.sizing-ocpd-under-125.not-checked");
  assert.equal(absent?.evidenceFound?.[0]?.label, "Input not found in the plan text");
});

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nreviewerInputGaps: all checks passed");
