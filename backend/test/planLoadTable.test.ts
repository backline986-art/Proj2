// THE PLAN'S WEIGHT TABLE IS CHECKED AGAINST ITSELF AND THE BOUND MODULE DATA SHEET (#448).
//
// Agencies return structural packages for the weight table's numbers: a kilogram module weight used
// as pounds, a total that leaves out the ballast, a point load that does not follow from the lines
// above it. planLoadTable.ts reads the table off the sheets' own words and codeReviewRules emits three
// WARNINGS from it: city.struct.module-weight-mismatch, city.struct.load-table-math and
// city.struct.load-table-ballast-missing.
//
// Pinned here:
//   must pass    the issue's two made-up examples (20.0 "lbs" that is 20.0 kg on the data sheet; a
//                ballasted array whose weight table has no ballast line) each yield one finding;
//                a table whose count x weight, total, point load or psf does not close yields the
//                arithmetic finding naming the numbers; a point load that leaves out ballast is named;
//   must exclude 44.1 lbs against a 44 lbs data sheet, a lb/kg pair that agrees to its rounding, a
//                rail-mounted job with no ballast, a table that closes, the common modules-only point
//                load where only the rail and clamps are left out, a table whose labels and values the
//                text layer printed apart, and a number the text layer broke ("4 70.00 LBS" for 470.00);
//   wiring       the three ids reach the real rules entry (evaluateDesignCodeFindings) and the real
//                engine (buildReviewerReport) as warnings with their own evidence, never a blocker;
//                each id has a warn row in the #510 check-policy table and is a measured id for vision.
//
// Every fixture is SYNTHETIC (no plan excerpt from a real job). No database, no LLM, no network.
//
// Run: npx tsx backend/test/planLoadTable.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import type { ProjectRecord, ReviewerFinding } from "../../shared/src/types";
import { loadTableMathIssues, moduleWeightIssues, readDatasheetModuleWeight, readLoadTables } from "../src/planLoadTable";
import { planSheets } from "../src/planAttachmentRead";
import { evaluateDesignCodeFindings } from "../src/codeReviewRules";
import { buildReviewerReport } from "../src/reviewerEngine";
import { loadPolicyTable, resolvePolicyRow } from "../src/checkPolicy";
import { MEASURED_FINDING_IDS } from "../src/reviewerVision";

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

// One page per line, as the plan-set text overlay carries it.
const project = (pages: string[], snapshot: Record<string, unknown> = {}): ProjectRecord => ({
  id: "plan-load-table", state: "ZZ", ahj: "Testville", utility: "Test Power",
  homeownerName: "Test Owner", projectAddress: "1 Test St", interconnectionMethod: "Load-side breaker",
  parserSnapshot: { mounting: "Roof mount", planSetExtractedText: pages.join("\n"), ...snapshot },
} as unknown as ProjectRecord);
const sheetsOf = (pages: string[]) => planSheets(project(pages));
const kinds = (pages: string[], ballasted = false): string[] => {
  const s = sheetsOf(pages);
  const t = readLoadTables(s);
  return [...moduleWeightIssues(t, readDatasheetModuleWeight(s)), ...loadTableMathIssues(t, { ballasted })].map((i) => i.kind).sort();
};
const NEW_IDS = ["city.struct.module-weight-mismatch", "city.struct.load-table-math", "city.struct.load-table-ballast-missing"];
const findings = (pages: string[], snapshot: Record<string, unknown> = {}): ReviewerFinding[] =>
  evaluateDesignCodeFindings(project(pages, snapshot), null).filter((f) => NEW_IDS.includes(f.id));

// A table that closes: 10 x 44.0 = 440; 440 + 30 = 470; 470 / 20 = 23.5; 470 / 200 = 2.35.
const CLEAN_TABLE = "SHEET: S-1 ARRAY WEIGHT AND LOADING CALCULATION NUMBER OF MODULES 10 MODULE WEIGHT 44.0 LBS TOTAL MODULE WEIGHT 440.00 LBS MOUNTING SYSTEM WEIGHT 30.00 LBS TOTAL SYSTEM WEIGHT (MODULE WEIGHT + MOUNTING SYSTEM WEIGHT) 470.00 LBS NUMBER OF ATTACHMENT POINTS 20 WEIGHT AT EACH ATTACHMENT POINT (TOTAL SYSTEM WEIGHT / NUMBER OF ATTACHMENT POINTS) 23.50 LBS TOTAL ARRAY AREA 200.00 SQFT DISTRIBUTED LOAD (TOTAL SYSTEM WEIGHT / TOTAL ARRAY AREA) 2.35 PSF";
const DATASHEET = (weight: string) => `SHEET: DS-1 PV MODULE DATA SHEET MECHANICAL DATA CELLS 108 MONOCRYSTALLINE HALF CELLS GLASS 3.2 MM TEMPERED FRAME ANODIZED ALUMINUM JUNCTION BOX IP68 DIMENSIONS 1722 X 1134 X 30 MM WEIGHT ${weight}`;

console.log("\n1. Module weight against its kg figure and the bound data sheet (issue example a)");
check("MUST PASS: table 'module weight 20.0 lbs', data sheet '20.0 kg (44.1 lbs)' -> kg-as-lb", () => {
  const table = "SHEET: S-1 NUMBER OF MODULES 10 MODULE WEIGHT 20.0 LBS TOTAL MODULE WEIGHT 200.0 LBS MOUNTING SYSTEM WEIGHT 30.0 LBS TOTAL SYSTEM WEIGHT 230.0 LBS";
  assert.deepEqual(kinds([table, DATASHEET("20.0 KG (44.1 LBS)")]), ["module-weight-kg-as-lb"]);
});
check("MUST PASS: a data sheet stating kg only (21.5 kg) against a 30 lb table -> vs-datasheet", () => {
  assert.deepEqual(kinds([CLEAN_TABLE.replace("MODULE WEIGHT 44.0 LBS", "MODULE WEIGHT 30.0 LBS").replace("440.00", "300.00").replace("470.00 LBS NUMBER", "330.00 LBS NUMBER").replace("23.50", "16.50").replace("2.35 PSF", "1.65 PSF"), DATASHEET("21.5 KG")]), ["module-weight-vs-datasheet"]);
});
check("MUST PASS: '20.0 LBS / 20.0 KG' on one row -> vs-kg", () => {
  assert.deepEqual(kinds(["SHEET: PV-3 MODULE WEIGHT = 20.0 LBS / 20.0 KG NUMBER OF MODULES 8 TOTAL MODULE WEIGHT 160.0 LBS"]), ["module-weight-vs-kg"]);
});
check("MUST EXCLUDE: 44.1 lbs on the table against a data sheet of 44 lbs", () => {
  assert.deepEqual(kinds([CLEAN_TABLE.replace("44.0 LBS", "44.1 LBS").replace("440.00", "441.00").replace("470.00 LBS NUMBER", "471.00 LBS NUMBER").replace("23.50", "23.55").replace("2.35 PSF", "2.36 PSF"), DATASHEET("44 LBS")]), []);
});
check("MUST EXCLUDE: a lb / kg pair that agrees to its printed rounding (43.0 lbs / 20 kg; 50.59 lbs / 22.95 kg)", () => {
  assert.deepEqual(kinds(["SHEET: PV-3 MODULE WEIGHT : 43.0 LBS / 20 KG NUMBER OF MODULES 8 TOTAL MODULE WEIGHT 344.0 LBS"]), []);
  assert.deepEqual(kinds(["SHEET: PV-3 MODULE WEIGHT = 50.59 LBS / 22.95 KG NUMBER OF MODULES 8 TOTAL MODULE WEIGHT 404.72 LBS"]), []);
});
check("MUST EXCLUDE: two data sheets stating different weights -> which one is this module is unread, no finding", () => {
  assert.equal(readDatasheetModuleWeight(sheetsOf([DATASHEET("20.0 KG"), DATASHEET("25.0 KG").replace("DS-1", "DS-2")])), null);
});

console.log("\n2. The table's own arithmetic");
check("MUST EXCLUDE: a table that closes raises nothing", () => {
  assert.deepEqual(kinds([CLEAN_TABLE]), []);
});
check("the common template's racking-per-module row ('MOUNTING SYSTEM WEIGHT (PER MODULE) 3.00 LBS') is not a second module weight", () => {
  const withPerModule = CLEAN_TABLE.replace("MOUNTING SYSTEM WEIGHT 30.00 LBS", "MOUNTING SYSTEM WEIGHT (PER MODULE) 3.00 LBS MOUNTING SYSTEM WEIGHT 30.00 LBS");
  const t = readLoadTables(sheetsOf([withPerModule]));
  assert.equal(t[0].values.moduleWeightLb?.value, 44, "the module weight row is read, not left unread by a 3.00 duplicate");
  assert.equal(t[0].values.rackingLb?.value, 30);
  assert.deepEqual(kinds([withPerModule]), []);
  assert.deepEqual(kinds([withPerModule.replace("NUMBER OF MODULES 10", "NUMBER OF MODULES 6")]), ["module-total"], "so count x weight is checked on that template");
});
check("MUST PASS: count x weight != module total -> module-total", () => {
  assert.deepEqual(kinds([CLEAN_TABLE.replace("NUMBER OF MODULES 10", "NUMBER OF MODULES 6")]), ["module-total"]);
});
check("MUST PASS: modules + racking != total -> system-total", () => {
  assert.deepEqual(kinds([CLEAN_TABLE.replace("470.00 LBS NUMBER", "520.00 LBS NUMBER").replace("23.50", "26.00").replace("2.35 PSF", "2.60 PSF")]), ["system-total"]);
});
check("MUST PASS: total / attachments != point load (an arithmetic slip, 470 / 20 stated as 17.50) -> point-load", () => {
  const issues = loadTableMathIssues(readLoadTables(sheetsOf([CLEAN_TABLE.replace("23.50", "17.50")])), { ballasted: false });
  assert.deepEqual(issues.map((i) => i.kind), ["point-load"]);
  assert.match(issues[0].detail, /470 lb \/ 20 attachments = 23\.5 lb/);
});
check("MUST PASS: total / area != psf -> distributed-load", () => {
  assert.deepEqual(kinds([CLEAN_TABLE.replace("2.35 PSF", "1.20 PSF")]), ["distributed-load"]);
});
check("MUST EXCLUDE: the common modules-only point load (only rail and clamps left out) says nothing", () => {
  // 440 / 20 = 22.0: the modules alone; the 30 lb of racking is the template's accepted gap.
  assert.deepEqual(kinds([CLEAN_TABLE.replace("23.50", "22.00")]), []);
});
check("MUST PASS: a point load that leaves out BALLAST is named (point-load-modules-only)", () => {
  const t = "SHEET: S-1 NUMBER OF PANELS IN ARRAY 10 WEIGHT OF INDIVIDUAL PANEL 44.00 LBS TOTAL WEIGHT OF ARRAY 10*44.00 440.00 LBS WEIGHT OF RACKING SYSTEM 30.00 LBS WEIGHT OF BALLAST SYSTEM 600.00 LBS TOTAL WEIGHT ON ROOF (440+30+600) 1070.00 LBS NUMBER OF CONNECTION TO ARRAY 20 WEIGHT AT EACH CONNECTION (TOTAL WT OF ARRAY / NUMBER OF ATTACHMENT POINT) (10*44.00)/20 22.00 LBS";
  assert.deepEqual(kinds([t], true), ["point-load-modules-only"]);
});
check("MUST EXCLUDE: a table whose labels and values the text layer printed apart reads nothing", () => {
  const detached = "SHEET: S-1 MODULE WEIGHT X NUMBER OF MODULES RACKING WEIGHT TOTAL NUMBER OF ATTACHMENT POINTS TOTAL NUMBER OF MODULES WEIGHT PER ATTACHMENT POINT DISTRIBUTED WEIGHT 44.0 LBS 10 30 20 99 LBS 1.1 PSF";
  assert.deepEqual(readLoadTables(sheetsOf([detached])), []);
  assert.deepEqual(kinds([detached]), []);
});
check("MUST EXCLUDE: a number the text layer broke ('4 70.00 LBS' for 470.00) is unread, not read as 70", () => {
  const broken = CLEAN_TABLE.replace("TOTAL SYSTEM WEIGHT (MODULE WEIGHT + MOUNTING SYSTEM WEIGHT) 470.00 LBS", "TOTAL SYSTEM WEIGHT (MODULE WEIGHT + MOUNTING SYSTEM WEIGHT) 4 70.00 LBS");
  const t = readLoadTables(sheetsOf([broken]));
  assert.equal(t[0].values.systemTotalLb, undefined);
  assert.deepEqual(kinds([broken]), []);
});

console.log("\n3. Ballasted array whose weight table has no ballast line (issue example b)");
const BALLAST_JOB = ["SHEET: S-1 WEIGHT TABLE NUMBER OF MODULES 10 MODULE WEIGHT 40.0 LBS TOTAL MODULE WEIGHT 400.0 LBS MOUNTING SYSTEM WEIGHT 50.0 LBS TOTAL SYSTEM WEIGHT 450.0 LBS BILL OF MATERIALS: 60 BALLAST BLOCKS, BALLASTED NON-PENETRATING RACKING"];
check("MUST PASS: modules 400 + mounting 50 = 450, BOM lists ballast blocks, no ballast line -> ballast-line-missing", () => {
  assert.deepEqual(kinds(BALLAST_JOB, true), ["ballast-line-missing"]);
});
check("MUST EXCLUDE: a rail-mounted job with no ballast is not asked for a ballast line", () => {
  assert.deepEqual(kinds([CLEAN_TABLE], false), []);
});
check("MUST EXCLUDE: a ballasted job whose table carries the ballast and closes", () => {
  const t = "SHEET: S-1 NUMBER OF MODULES 10 MODULE WEIGHT 40.0 LBS TOTAL MODULE WEIGHT 400.0 LBS MOUNTING SYSTEM WEIGHT 50.0 LBS WEIGHT OF BALLAST SYSTEM 900.0 LBS TOTAL WEIGHT ON ROOF 1350.0 LBS";
  assert.deepEqual(kinds([t], true), []);
});

console.log("\n4. Wiring: the real rules entry, the real engine, the policy table, vision");
const BALLAST_SNAP = { rackingSystem: "Ballasted non-penetrating racking", roofMaterial: "TPO", roofSlope: "1/12" };
check("the issue's example a reaches evaluateDesignCodeFindings as one WARNING, module-weight-mismatch, with its own evidence", () => {
  const f = findings(["SHEET: S-1 NUMBER OF MODULES 10 MODULE WEIGHT 20.0 LBS TOTAL MODULE WEIGHT 200.0 LBS MOUNTING SYSTEM WEIGHT 30.0 LBS TOTAL SYSTEM WEIGHT 230.0 LBS", DATASHEET("20.0 KG (44.1 LBS)")]);
  assert.deepEqual(f.map((x) => `${x.id}:${x.severity}`), ["city.struct.module-weight-mismatch:warning"]);
  assert.match(f[0].title, /kilogram/i);
  assert.ok((f[0].evidenceFound ?? []).length > 0 && f[0].evidenceFound!.every((e) => e.kind === "source_excerpt"));
});
check("the issue's example b reaches evaluateDesignCodeFindings as one WARNING, load-table-ballast-missing", () => {
  const f = findings(BALLAST_JOB, BALLAST_SNAP);
  assert.deepEqual(f.map((x) => `${x.id}:${x.severity}`), ["city.struct.load-table-ballast-missing:warning"]);
  assert.match(f[0].message, /not settled/);
});
check("an arithmetic slip reaches evaluateDesignCodeFindings as load-table-math (warning)", () => {
  const f = findings([CLEAN_TABLE.replace("23.50", "17.50")]);
  assert.deepEqual(f.map((x) => `${x.id}:${x.severity}`), ["city.struct.load-table-math:warning"]);
});
check("MUST EXCLUDE: a clean approved-style set raises none of the three ids", () => {
  assert.deepEqual(findings([CLEAN_TABLE]), []);
  assert.deepEqual(findings([CLEAN_TABLE, DATASHEET("20.0 KG (44.1 LBS)")]), []);
});
check("MUST EXCLUDE: a ground-mounted job (no roof array) is not read", () => {
  assert.deepEqual(findings([CLEAN_TABLE.replace("23.50", "17.50")], { mounting: "Ground mount" }), []);
});
check("through buildReviewerReport the findings stay warnings and keep their source-excerpt evidence", () => {
  const r = buildReviewerReport(project([CLEAN_TABLE.replace("23.50", "17.50")]));
  const f = r.findings.find((x) => x.id === "city.struct.load-table-math");
  assert.equal(f?.severity, "warning");
  assert.ok(f!.evidenceFound?.length && f!.evidenceFound.every((e) => e.kind === "source_excerpt"));
  assert.ok(!r.findings.some((x) => NEW_IDS.includes(x.id) && x.severity === "blocker"));
});
check("each id has a WARN row in the check-policy table and is a measured id (vision never relaxes it)", () => {
  const table = loadPolicyTable();
  for (const id of NEW_IDS) {
    const row = resolvePolicyRow(id, table);
    assert.equal(row?.id, id, `row for ${id}`);
    assert.equal(row?.defaultSeverity, "warn", `${id} default`);
    assert.ok(MEASURED_FINDING_IDS.has(id), `${id} measured`);
  }
});

console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
