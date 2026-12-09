// WIRE TABLES WHOSE ROWS CARRY NO "TAG n" MARKER (#352), AND A TABLE THAT IS ON THE SHEET BUT COULD
// NOT BE READ (#349).
//
// The #315 job's three wire tables all added up by hand, and the reader read none of them: it starts a
// row at "TAG 3" (or, since #416, at a bare number in sequence), and it takes an OCPD only beside an
// OCPD word or from a "|"-separated cell. In reading-order text (#350/#351) a row is ONE line with
// its cells separated by spaces, so three common layouts still read nothing:
//   (a) WIRE / #C.C.C. / CONDUCTOR / CONDUIT / TEMP DE-RATE / FILL / AMP / DERATED AMPACITY /
//       MAX CURRENT / OCPD / GND / LENGTH / VOLTAGE DROP, rows starting with a bare index, the
//       ground printed with no label and the OCPD as one of four bare amp values;
//   (b) a "WIRE TAG #" column header followed by bare row numbers;
//   (c) WIRE / OCP / TEMP DE-RATE / WIRE AMP / WIRE SIZE-TYPE-AMP, rows with no index at all.
// Under a detected header, a reading-order row is read by the header's column order: the OCPD is the
// amp value at the OCPD column's place when the row prints exactly one amp value per amp column, and
// an unlabelled, uninsulated second callout is the ground. Anything else stays unread.
//
//   MUST PASS    — (a), (b), (c) produce rows and pass records; an undersized EGC in an (a) row raises
//                  city.elec.wire-table-egc-undersized (a warning); a header with no readable row says
//                  "a table is on the sheet but its rows could not be read", for two header layouts.
//   MUST EXCLUDE — a numbered NOTES list is never rows; a row with two phase sizes or two OCPDs is
//                  skipped; no row is read outside a detected header; stream text is never read by
//                  position (reviewerInputGaps keeps its "cells do not line up" case).
//   REVERT CHECK — on main, (a) and (c) read no rows ((b) is already read since #416), and the
//                  header-only fixtures read "a wire table ... is not on the plans".
// Synthetic data only.
//   npx tsx backend/test/wireTableUntaggedRows.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import type { ProjectRecord, ReviewerFinding } from "../../shared/src/types";
import { evaluateWireTableFindings, hasWireTableHeader, readWireTables, wireTableHeaderBefore } from "../src/wireTableArithmetic";

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const mk = (): ProjectRecord => ({
  id: "untagged", clientId: "c", homeownerName: "Synthetic Owner", projectAddress: "1 Test Way",
  city: "Testville", state: "OR", zip: "97000", ahj: "City of Testville", utility: "Test Power",
  interconnectionMethod: "Load-side breaker", status: "pending",
  parserSnapshot: { state: "OR", ahj: "City of Testville", mounting: "Roof mount", interco: "Load-side breaker" },
} as unknown as ProjectRecord);
/** A stored reading-order text: page-marked, one printed row per line. */
const layout = (...lines: string[]) => `--- PAGE 1 ---\n${lines.join("\n")}`;
const findings = (text: string) => evaluateWireTableFindings(mk(), { documentTexts: [{ label: "Plan set", text: "SHEET E-3" }], layoutTexts: [{ label: "Plan set", text }] });
const rowsOf = (text: string) => readWireTables([{ label: "Plan set", text: text.replace(/^--- PAGE \d+ ---$/m, "").trim().split(/\n+/).join(" ¶ ") }], false).rows;
const byId = (fs: ReviewerFinding[], id: string) => fs.find((f) => f.id === id);
const brief = (text: string) => rowsOf(text).map((r) => `${r.tag}:#${r.phase.size}/#${r.ground.size}/${r.ocpd}A`);

const A_HEADER = "WIRE #C.C.C. CONDUCTOR CONDUIT TEMP DE-RATE FILL AMP DERATED AMPACITY MAX CURRENT OCPD GND LENGTH VOLTAGE DROP";
const A = (row3Ground = "#10 CU") => layout("SHEET E-3 ELECTRICAL", "WIRE SCHEDULE", A_HEADER,
  "1 2 #10 THWN-2 3/4\" EMT 0.91 1.00 40A 36.4A 15A 20A #10 CU 50 FT 0.8%",
  "2 2 #10 THWN-2 3/4\" EMT 0.91 1.00 40A 36.4A 15A 20A #10 CU 40 FT 0.6%",
  `3 3 #6 THWN-2 3/4" EMT 0.91 1.00 75A 68.25A 48A 60A ${row3Ground} 20 FT 0.4%`,
  "GENERAL NOTES", "1. ALL CONDUCTORS SHALL BE COPPER #10 AWG MIN 20A");
const B = layout("SHEET E-3 ELECTRICAL", "WIRE TAG # CONDUCTOR GROUND OCPD CONDUIT",
  "1 (2) #10 THWN-2 #10 EGC 20A 3/4\" EMT",
  "2 (2) #10 THWN-2 #10 EGC 20A 3/4\" EMT",
  "3 (3) #6 THWN-2 #10 EGC 60A 3/4\" EMT");
const C = layout("SHEET E-3 ELECTRICAL", "WIRE OCP TEMP DE-RATE WIRE AMP WIRE SIZE-TYPE-AMP",
  "DC STRINGS 20A 0.71 40A (2) #10 PV WIRE, (1) #6 BARE CU EGC 40A",
  "INVERTER OUTPUT 40A 0.91 55A (3) #8 THWN-2, (1) #10 THWN-2 EGC 50A");

console.log("\n1. THE THREE LAYOUTS READ AS ROWS");
check("(a) bare index, unlabelled ground, OCPD among four amp values: three rows", () => {
  assert.deepEqual(brief(A()), ["1:#10/#10/20A", "2:#10/#10/20A", "3:#6/#10/60A"]);
});
check("(b) a \"WIRE TAG #\" column with bare row numbers: three rows", () => {
  assert.deepEqual(brief(B), ["1:#10/#10/20A", "2:#10/#10/20A", "3:#6/#10/60A"]);
});
check("(c) rows with no index: read by their place under the header", () => {
  assert.deepEqual(brief(C), ["row 1:#10/#6/20A", "row 2:#8/#10/40A"]);
});
for (const [name, text] of [["(a)", A()], ["(b)", B], ["(c)", C]] as const) {
  check(`${name} MUST PASS: the EGC and ampacity checks pass, read from the table, no not-checked record`, () => {
    const fs = findings(text);
    assert.ok(byId(fs, "city.elec.wire-table-egc-undersized.pass"), JSON.stringify(fs.map((f) => f.id)));
    assert.ok(byId(fs, "city.elec.wire-table-ocpd-over-ampacity.pass"), JSON.stringify(fs.map((f) => f.id)));
    assert.equal(byId(fs, "city.elec.wire-table.not-checked"), undefined);
  });
}
check("(c) a row with no printed tag is named \"Row n\", never a made-up tag", () => {
  const rec = byId(findings(C), "city.elec.wire-table-egc-undersized.pass");
  assert.match(rec?.message ?? "", /Row 1 \(.+\): #6 CU EGC >= #12 CU behind 20 A; Row 2 \(.+\): #10 CU EGC >= #10 CU behind 40 A/);
  assert.doesNotMatch(rec?.message ?? "", /Tag row/);
});
check("MUST PASS: an undersized EGC in an (a) row raises wire-table-egc-undersized, a warning", () => {
  const fs = findings(A("#12 CU"));
  const f = byId(fs, "city.elec.wire-table-egc-undersized");
  assert.ok(f, JSON.stringify(fs.map((x) => x.id)));
  assert.equal(f.severity, "warning");
  assert.match(f.message, /Tag 3 .*#6 CU THWN-2 behind a 60 A OCPD -> Table 250\.122 requires at least #10 CU; the table shows a #12 CU EGC/);
});

console.log("\n2. WHAT STAYS UNREAD");
check("MUST EXCLUDE: a numbered NOTES list under the table is never read as rows", () => {
  assert.ok(!rowsOf(A()).some((r) => r.tag === "1" && /ALL CONDUCTORS/.test(r.text)));
  assert.deepEqual(rowsOf(layout("GENERAL NOTES", "1. ALL CONDUCTORS SHALL BE COPPER #10 AWG THWN-2 #10 EGC 20A OCPD", "2. ALL CONDUCTORS IN 3/4\" EMT #10 AWG THWN-2 #10 EGC 20A OCPD")), []);
});
check("MUST EXCLUDE: a row with two phase sizes is skipped (the second is insulated: not a ground)", () => {
  const text = layout(A_HEADER,
    "1 2 #10 THWN-2 3/4\" EMT 0.91 1.00 40A 36.4A 15A 20A #8 THWN-2 50 FT 0.8%",
    "2 2 #10 THWN-2 3/4\" EMT 0.91 1.00 40A 36.4A 15A 20A #10 CU 40 FT 0.6%");
  assert.deepEqual(brief(text), ["2:#10/#10/20A"]);
});
check("MUST EXCLUDE: a row with two OCPDs, or one amp value more or fewer than the header's columns, is skipped", () => {
  const text = layout(A_HEADER,
    "1 2 #10 THWN-2 3/4\" EMT 0.91 1.00 40A 36.4A 15A 20A 30A #10 CU 50 FT 0.8%",
    "2 2 #10 THWN-2 3/4\" EMT 0.91 1.00 40A 15A 20A #10 CU 40 FT 0.6%",
    "3 2 #10 THWN-2 3/4\" EMT 0.91 1.00 40A 36.4A 15A 20A #10 CU 40 FT 0.6%");
  assert.deepEqual(brief(text), ["3:#10/#10/20A"]);
  assert.deepEqual(brief(layout("WIRE OCP TEMP DE-RATE WIRE AMP WIRE SIZE-TYPE-AMP", "DC STRINGS 20A OCPD, 30A FUSE 0.71 40A (2) #10 PV WIRE, (1) #6 BARE CU EGC 40A")), []);
});
check("MUST EXCLUDE: no row is read outside a detected header", () => {
  assert.deepEqual(rowsOf(layout("SHEET E-3", "DC STRINGS 20A 0.71 40A (2) #10 PV WIRE, (1) #6 BARE CU EGC 40A", "INVERTER OUTPUT 40A 0.91 55A (3) #8 THWN-2, (1) #10 THWN-2 EGC 50A")), []);
  assert.deepEqual(rowsOf(layout("PANEL SCHEDULE", "CKT BREAKER WIRE LOAD", "BRANCH 20A (2) #12 THWN-2, (1) #12 EGC 1.5 KVA")), []);
});
check("MUST EXCLUDE: stream text (no line breaks) is never read by position", () => {
  const stream = readWireTables([{ label: "p", text: A().replace(/^--- PAGE 1 ---\n/, "").replace(/\n/g, " ") }], false).rows;
  assert.deepEqual(stream, []);
});

console.log("\n3. A TABLE ON THE SHEET WHOSE ROWS COULD NOT BE READ (#349)");
const unreadable = [
  ["WIRE / OCPD / TEMP DE-RATE / DERATED AMPACITY header", layout("SHEET E-3 ELECTRICAL", "WIRE OCPD TEMP DE-RATE DERATED AMPACITY", "SEE CALCULATION ON E-4")],
  ["\"WIRE TAG #\" header", layout("SHEET E-3 ELECTRICAL", "WIRE TAG # CONDUCTOR GROUND OCPD", "REFER TO SCHEDULE")],
] as const;
for (const [name, text] of unreadable) {
  check(`header detector: ${name}`, () => assert.equal(hasWireTableHeader(text), true));
  check(`MUST PASS: ${name} with no readable row says the table is on the sheet and its rows could not be read`, () => {
    const rec = byId(findings(text), "city.elec.wire-table.not-checked");
    assert.ok(rec);
    assert.match(rec.message, /^Not checked: the rows of the wire table on .+ \(a table is on the sheet, but no row read as one conductor size, one ground size and one OCPD per tag; a person checks it\) could not be read\.$/);
    assert.equal(rec.notCheckedReason, "unreadable");
  });
}
check("header detector: scattered words, a panel schedule and a plain sheet are not a wire-table header", () => {
  assert.equal(hasWireTableHeader(layout("ALL CONDUCTORS SHALL BE COPPER", "OCPD PER NEC 240", "AMPACITY PER 310.16")), false);
  assert.equal(hasWireTableHeader(layout("PANEL SCHEDULE", "CKT WIRE OCPD AMPACITY LOAD")), false);
  assert.equal(hasWireTableHeader("SHEET A-1 SITE PLAN. ARRAY ON SOUTH ROOF."), false);
  assert.deepEqual(wireTableHeaderBefore("TAG CONDUCTOR GROUND OCPD "), ["tag", "conductor", "ground", "ocpd"]);
});
check("no header and no row: \"not found in the plan text\", never \"not on the plans\"", () => {
  const rec = byId(findings(layout("SHEET A-1 SITE PLAN", "ARRAY ON SOUTH ROOF")), "city.elec.wire-table.not-checked");
  assert.ok(rec);
  assert.match(rec.message, /was not found in the plan text \(the sheets may state it; a person checks\)/);
  assert.doesNotMatch(rec.message, /not on the plans/);
  assert.match(rec.designTeamAction, /^A person checks the sheets for .*; if the plan set does not state it, add it/);
});

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log("\nall untagged wire-table checks passed");
