// THE ONE-LINE'S COUNTS ADD UP (#486).
//
// Utilities and plan reviewers send sets back when the branch labels, the site plan and the equipment
// total disagree (a branch label's inverter count vs the drawing, string labels adding up past the
// system's module count, the schedule's inverter total vs the branch labels). The reader
// (branchCounts.ts) compares them; codeReviewRules words one warning naming each sheet and branch.
//
// Every fixture is SYNTHETIC: made-up makes ("ACME"), models and sheets. No database, no LLM, no network.
// Must-pass AND must-exclude: a clean set, a string-inverter set, existing arrays and second systems
// must raise nothing.
//
// Run: npx tsx backend/test/branchCounts.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import type { ProjectRecord, ReviewerFinding } from "../../shared/src/types";
import { evaluateDesignCodeFindings } from "../src/codeReviewRules";
import { planSheets } from "../src/planAttachmentRead";
import { BRANCH_COUNTS_FINDING_ID, branchCountIssues, readBranchLabels, readStatedTotals } from "../src/branchCounts";
import { loadPolicyTable, resolvePolicyRow } from "../src/checkPolicy";
import { MEASURED_FINDING_IDS } from "../src/reviewerVision";

let failures = 0;
let checks = 0;
const check = (label: string, fn: () => void): void => {
  checks++;
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

// Every page carries a title block with an owner and an address, the way real sheets do: no excerpt
// may carry them into the report.
const TITLE = "OWNER: PAT EXAMPLE, 12 SAMPLE WAY";
const page = (id: string, body: string): string => `${TITLE} SHEET: ${id} ${body}`;

const SITE = (b1: string, b2: string) => page("PV 1.0", `SITE PLAN. ROOF #01 CIRCUIT #1 - ${b1} CIRCUIT #2 - ${b2} FIRE ACCESS PATHWAY 36"`);
const ONE_LINE = (labels: string, totals: string) => page("E 1.0", `ONE-LINE DIAGRAM. (E) MAIN SERVICE PANEL 200A. (N) 125A COMBINER PANEL. ${labels} ${totals} (N) 60A NON-FUSIBLE AC DISCONNECT`);

// The issue's made-up example: branch 1 "08 MODULES, 04 MICROINVERTERS"; branch 2 label "10 MODULES,
// 06 MICROINVERTERS" (drawn: 10 modules on 5 two-module inverters); the equipment total is 9.
const ISSUE_EXAMPLE = [
  SITE("08 MODULES WITH 04 MICROINVERTERS", "10 MODULES WITH 05 MICROINVERTERS"),
  ONE_LINE("BRANCH 1 - 08 MODULES WITH 04 MICRO INVERTERS BRANCH 2 - 10 MODULES WITH 06 MICRO INVERTERS", "(18) ACME AB-400 MODULES (09) ACME D2 [240V] INVERTERS"),
].join("\n");
// The same set, correct: 4 + 5 = 9 with matching labels.
const CLEAN = [
  SITE("08 MODULES WITH 04 MICROINVERTERS", "10 MODULES WITH 05 MICROINVERTERS"),
  ONE_LINE("BRANCH 1 - 08 MODULES WITH 04 MICRO INVERTERS BRANCH 2 - 10 MODULES WITH 05 MICRO INVERTERS", "(18) ACME AB-400 MODULES (09) ACME D2 [240V] INVERTERS"),
].join("\n");

const project = (text: string, fields: Record<string, unknown> = {}): ProjectRecord => ({
  id: "branch-counts", state: "ZZ", ahj: "City of Testville", utility: "Test Power", homeownerName: "Pat Example", projectAddress: "12 Sample Way",
  interconnectionMethod: "Load side breaker",
  parserSnapshot: { mounting: "Roof mount", interco: "Load side breaker", moduleQty: "18", pvMicroQty: "9", pvMicroModel: "ACME D2", planSetExtractedText: text, ...fields },
} as unknown as ProjectRecord);
const run = (text: string, fields: Record<string, unknown> = {}): ReviewerFinding[] => evaluateDesignCodeFindings(project(text, fields), null, undefined, [], []);
const get = (fs: ReviewerFinding[]): ReviewerFinding | undefined => fs.find((f) => f.id === BRANCH_COUNTS_FINDING_ID);
const issues = (text: string, moduleTotal: number | null, inverterTotal: number | null) =>
  branchCountIssues({ sheets: planSheets(project(text)), moduleTotal, inverterTotal });

console.log("A. must pass: the issue's example");
const example = run(ISSUE_EXAMPLE);
check("one warning naming the one-line, branch 2's label and the total of 9", () => {
  const f = get(example);
  assert.ok(f, "no finding");
  assert.equal(f.severity, "warning");
  assert.match(f.message, /E 1\.0: the branch labels add up to 10 inverters \(branch 1: 4, branch 2: 6\), but the equipment total is 9/);
  assert.match(f.message, /BRANCH 2 - 10 MODULES WITH 06 MICRO INVERTERS/);
});
check("the site plan and the one-line disagree on branch 2's inverters (5 vs 6), named sheet by sheet", () => {
  const f = get(example)!;
  assert.match(f.message, /Circuit 2 carries different inverter counts on different sheets: PV 1\.0 says 5 inverters .*E 1\.0 says 6 inverters/);
});
check("excerpts are the labels only: no title block (owner, address) in the message or the evidence", () => {
  const f = get(example)!;
  assert.doesNotMatch(f.message, /PAT EXAMPLE|SAMPLE WAY/);
  assert.ok(f.evidenceFound && f.evidenceFound.length > 0, "evidence is never empty");
  for (const e of f.evidenceFound!) assert.doesNotMatch(e.excerpt, /PAT EXAMPLE|SAMPLE WAY/);
});

console.log("B. must pass: the other shapes");
check("same branch, different module counts on the site plan and the one-line", () => {
  const text = [SITE("08 MODULES", "09 MODULES"), ONE_LINE("BRANCH 1 - 08 MODULES WITH 04 MICRO INVERTERS BRANCH 2 - 10 MODULES WITH 05 MICRO INVERTERS", "(18) ACME AB-400 MODULES (09) ACME D2 INVERTERS")].join("\n");
  const got = issues(text, 18, 9);
  assert.deepEqual(got.map((i) => i.kind), ["sheets-disagree"]);
  assert.equal(got[0].kind === "sheets-disagree" && got[0].device, "modules");
});
check("labels short of the total where the sheet is proved complete (inverters add up exactly): 17 of 18 modules", () => {
  const text = ONE_LINE("BRANCH 1 - 08 MODULES WITH 04 MICRO INVERTERS BRANCH 2 - 09 MODULES WITH 05 MICRO INVERTERS", "(18) ACME AB-400 MODULES (09) ACME D2 INVERTERS");
  const got = issues(text, 18, 9);
  assert.deepEqual(got.map((i) => [i.kind, "device" in i ? i.device : ""]), [["sum-under-total", "modules"]]);
});
check("more microinverters than modules on one label", () => {
  const got = issues(ONE_LINE("BRANCH 1 - 03 MODULES WITH 04 MICRO INVERTERS", ""), null, null);
  assert.deepEqual(got.map((i) => i.kind), ["more-inverters-than-modules"]);
});
check("letter-spaced text-layer words read the same (\"M ODULES W ITH 3 M ICROINVERTERS\")", () => {
  const read = readBranchLabels(planSheets(project(ONE_LINE("BRANCH 1 - 8 M ODULES W ITH 3 M ICROINVERTERS", ""))));
  assert.equal(read[0].labels[0].modules, 8);
  assert.equal(read[0].labels[0].inverters, 3);
});
check("a sheet's printed totals: new only, never a branch label or an existing count", () => {
  const t = readStatedTotals(planSheets(project(page("E 1.0", "(18) ACME AB-400 MODULES (09) ACME D2 [240V] INVERTERS BRANCH 1 - 08 MODULES WITH 04 MICRO INVERTERS EXISTING (12) OLDCO MODULES"))));
  assert.deepEqual([...t.modules.keys()], [18]);
  assert.deepEqual([...t.inverters.keys()], [9]);
});

console.log("C. must exclude");
check("the clean set (4 + 5 = 9, labels matching on both sheets) raises nothing", () => {
  assert.equal(get(run(CLEAN)), undefined);
  assert.deepEqual(issues(CLEAN, 18, 9), []);
});
check("a string-inverter set with no per-string inverter count raises nothing", () => {
  const text = [page("PV 1.0", "SITE PLAN. STRING #1 - 10 MODULES STRING #2 - 10 MODULES"), page("E 1.0", "ONE-LINE. STRING 1 - 10 MODULES STRING 2 - 10 MODULES (20) ACME AB-400 MODULES (01) ACME S7600 INVERTER")].join("\n");
  assert.deepEqual(issues(text, 20, 1), []);
  assert.equal(get(run(text, { moduleQty: "20", pvMicroQty: "", pvMicroModel: "", inverterQuantity: "1", invModel: "ACME S7600" })), undefined);
});
check("two-module inverters are counted per inverter, not per module (10 modules WITH 05 inverters is consistent)", () => {
  assert.deepEqual(issues(ONE_LINE("BRANCH 1 - 10 MODULES WITH 05 MICRO INVERTERS", "(10) ACME AB-400 MODULES (05) ACME D2 INVERTERS"), 10, 5), []);
});
check("a mixed-model branch (no single inverter count) is unread, never summed", () => {
  const text = ONE_LINE("BRANCH 1 - 10 MODULES WITH 02 ACME-1500 AND 01 ACME-700 MICRO INVERTERS BRANCH 2 - 08 MODULES WITH 02 ACME-1500 MICRO INVERTERS", "(18) ACME AB-400 MODULES (05) ACME INVERTERS");
  assert.deepEqual(issues(text, 18, 5), []);
});
check("a sheet that shows an EXISTING array's branches is not compared with the new total", () => {
  const text = page("E 1.0", "ONE-LINE. (E) JUNCTION BOX. BRANCH 1 - 08 MODULES WITH 04 MICRO INVERTERS BRANCH 2 - 08 MODULES WITH 04 MICRO INVERTERS (06) ACME AB-400 MODULES (03) ACME D2 INVERTERS");
  assert.deepEqual(issues(text, 6, 3), []);
});
check("a set with a second system (a shed's one-line) is not compared across sheets or with the totals", () => {
  const text = [ONE_LINE("BRANCH 1 - 10 MODULES WITH 05 MICRO INVERTERS", "(04) ACME AB-400 MODULES (02) ACME D2 INVERTERS"), page("E 2.0", "3-LINE DIAGRAM (SHED). BRANCH 1 - 04 MODULES WITH 02 MICRO INVERTERS")].join("\n");
  assert.deepEqual(issues(text, 4, 2), []);
});
check("only some strings labelled (24 of 37) is unread, never short", () => {
  const text = page("PV 1.0", "SITE PLAN. STRING #1 - 08 MODULES STRING #2 - 08 MODULES STRING #3 - 08 MODULES MODULE TYPE & AMOUNT: (37) ACME AB-430 MODULES");
  assert.deepEqual(issues(text, 37, 2), []);
});
check("a total the parser read that no sheet prints (one reader) compares nothing", () => {
  assert.deepEqual(issues(ONE_LINE("BRANCH 1 - 08 MODULES WITH 04 MICRO INVERTERS BRANCH 2 - 10 MODULES WITH 06 MICRO INVERTERS", ""), 18, 9), []);
});
check("a withheld (uncertain) inverter total never feeds the comparison (and the same set unwithheld does fire)", () => {
  const text = ONE_LINE("BRANCH 1 - 08 MODULES WITH 04 MICRO INVERTERS BRANCH 2 - 10 MODULES WITH 06 MICRO INVERTERS", "(18) ACME AB-400 MODULES (09) ACME D2 INVERTERS");
  assert.ok(get(run(text)), "the control (total not withheld) must fire");
  assert.equal(get(run(text, { parseReview: { uncertain: [{ field: "pvMicroQty", value: "9" }] } })), undefined);
});
check("a withheld total is not taken from its mirror key (pvMicroQty withheld, inverterQuantity still 9)", () => {
  const text = ONE_LINE("BRANCH 1 - 08 MODULES WITH 04 MICRO INVERTERS BRANCH 2 - 10 MODULES WITH 06 MICRO INVERTERS", "(18) ACME AB-400 MODULES (09) ACME D2 INVERTERS");
  assert.ok(get(run(text, { inverterQuantity: "9" })), "the control (nothing withheld) must fire");
  assert.equal(get(run(text, { inverterQuantity: "9", parseReview: { uncertain: [{ field: "pvMicroQty", value: "9" }] } })), undefined);
});
check("missing totals: no field, no finding from the total comparison", () => {
  const text = ONE_LINE("BRANCH 1 - 08 MODULES WITH 04 MICRO INVERTERS BRANCH 2 - 10 MODULES WITH 06 MICRO INVERTERS", "(18) ACME AB-400 MODULES (09) ACME D2 INVERTERS");
  assert.deepEqual(issues(text, null, null), []);
});

console.log("D. wiring");
check("the policy table has a row for the id, warn by default, never a hold", () => {
  const row = resolvePolicyRow(BRANCH_COUNTS_FINDING_ID, loadPolicyTable());
  assert.ok(row, "no policy row");
  assert.equal(row.defaultSeverity, "warn");
});
check("vision never relaxes it (a measured comparison)", () => {
  assert.ok(MEASURED_FINDING_IDS.has(BRANCH_COUNTS_FINDING_ID));
});

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) { console.error(`${failures} FAILED`); process.exit(1); }
