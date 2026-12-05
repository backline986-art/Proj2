// THE SEALED LETTER MUST MATCH THE PLAN SET IT IS FILED WITH (#447).
//
// Agencies return packages whose engineer's letter covers another plan revision, another module
// count, other racking or another site. These checks compare the letter's own statements with the
// plan set, and warn only when both sides are read. Made-up letters and plan sets only.
//
// Browser-free. Run: tsx backend/test/letterPlanSet.test.ts
import assert from "node:assert/strict";
import { letterPlanSetFindings, letterPlanReference, readDates, statedModuleCounts, LETTER_PLAN_SET_FINDING_IDS } from "../src/letterPlanSet";
import { visionMayRelax } from "../src/reviewerVision";
import { buildReviewerReport } from "../src/reviewerEngine";
import { loadPolicyTable, resolvePolicyRow } from "../src/checkPolicy";
import type { ProjectRecord } from "../../shared/src/types";

let failures = 0;
let total = 0;
const check = (label: string, fn: () => void): void => {
  total++;
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const PLAN = [
  "PV-1 COVER SHEET. PROJECT: 1450 EXAMPLE AVE. 20 MODULES QCELLS Q.PEAK DUO BLK ML-G10+ 400W.",
  "RACKING: IRONRIDGE XR100 RAIL WITH FLASHFOOT2. REVISIONS: REV 0 INITIAL DESIGN 3/10/26.",
  "PV-2 ROOF PLAN. PV-3 ATTACHMENT DETAIL. PV-4 SINGLE LINE DIAGRAM.",
].join(" ");
const CLEAN_LETTER = [
  "Re: Structural certification, Sample Residence, 1450 Example Ave",
  "We reviewed the existing roof framing for the installation of (20) PV modules on IronRidge XR100 rails,",
  "as shown on the plans dated March 10, 2026. The structure is adequate for the added loads.",
].join("\n");

const project = (planText: string, extra: Record<string, unknown> = {}): ProjectRecord => ({
  id: "t447",
  state: "CO",
  ahj: "Example Town",
  utility: "Example Power",
  homeownerName: "Pat Sample",
  projectAddress: "1450 Example Ave, Example Town, CO",
  parserSnapshot: { permitPath: "engineered", moduleQty: 20, moduleMake: "Qcells", planSetExtractedText: planText, ...extra },
} as unknown as ProjectRecord);
const letter = (text: string, label = "Structural letter") => [{ label, text }];
const ids = (planText: string, letterText: string, extra: Record<string, unknown> = {}) =>
  letterPlanSetFindings(project(planText, extra), letter(letterText)).map((f) => f.id);

// ── Readers ──────────────────────────────────────────────────────────────────────────────────
check("one date written four ways reads as one date", () => {
  const isos = ["3/10/26", "03-10-2026", "March 10, 2026", "2026-03-10", "10 Mar 2026"].map((t) => readDates(t)[0]?.iso);
  assert.deepEqual([...new Set(isos)], ["2026-03-10"]);
});
check("the letter's plan reference: date and revision after 'plans dated'", () => {
  const r = letterPlanReference("racking placed as shown on the plans dated 03/20/2026, Rev 1.");
  assert.deepEqual(r.dates.map((d) => d.iso), ["2026-03-20"]);
  assert.deepEqual(r.revisions, ["1"]);
});
check("a letter's own date line is not a plan reference", () => {
  assert.equal(letterPlanReference("Date: 04/01/2026\nWe reviewed the roof framing.").dates.length, 0);
});
check("module counts: per-rail notes and tiny counts are not the array", () => {
  assert.deepEqual(statedModuleCounts("(24) PV modules; maximum 3 modules per rail; 6 modules per row"), [24]);
});

// ── Must pass ────────────────────────────────────────────────────────────────────────────────
check("MUST PASS (the issue's example): letter 'plans dated 03/20/2026', sheets 'Initial design 3/10/26, Rev 0' -> one finding naming both dates", () => {
  const out = letterPlanSetFindings(project(PLAN), letter(CLEAN_LETTER.replace("March 10, 2026", "03/20/2026")));
  const f = out.filter((x) => x.id === "city.struct.letter-plan-date-mismatch");
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, "warning");
  assert.match(f[0].message, /03\/20\/2026/);
  assert.match(f[0].message, /3\/10\/2026/);
});
check("MUST PASS: letter names Rev 2, the set carries only Rev 0", () => {
  assert.ok(ids(PLAN, CLEAN_LETTER.replace("dated March 10, 2026", "Rev 2")).includes("city.struct.letter-plan-date-mismatch"));
});
check("MUST PASS: the set was revised after the plans the letter covers", () => {
  const revised = PLAN.replace("REV 0 INITIAL DESIGN 3/10/26.", "REV 0 INITIAL DESIGN 3/10/26 REV 1 MODULES ADDED 4/02/26.");
  assert.ok(ids(revised, CLEAN_LETTER).includes("city.struct.letter-earlier-revision"));
});
check("MUST PASS: modules were added after the letter (letter 16, job 20)", () => {
  const f = letterPlanSetFindings(project(PLAN), letter(CLEAN_LETTER.replace("(20) PV modules", "(16) PV modules")))
    .find((x) => x.id === "city.struct.letter-module-count-mismatch");
  assert.ok(f);
  assert.match(f!.designTeamAction, /Modules were added/);
});
check("MUST PASS: the letter certifies other racking than the plan set", () => {
  assert.ok(ids(PLAN, CLEAN_LETTER.replace("IronRidge XR100 rails", "Unirac SolarMount rails")).includes("city.struct.letter-equipment-mismatch"));
});
check("MUST PASS: the letter is written for another site", () => {
  assert.ok(ids(PLAN, CLEAN_LETTER.replace("1450 Example Ave", "98 Other Rd")).includes("city.struct.letter-address-mismatch"));
});
check("MUST PASS: the reviewer report carries the finding (wired in buildReviewerReport)", () => {
  const r = buildReviewerReport(project(PLAN), { documentTexts: letter(CLEAN_LETTER.replace("(20) PV modules", "(16) PV modules"), "Engineering letter") });
  assert.ok(r.findings.some((f) => f.id === "city.struct.letter-module-count-mismatch"));
});

// ── Must exclude ─────────────────────────────────────────────────────────────────────────────
check("MUST-EXCLUDE: a clean matching letter raises nothing", () => {
  assert.deepEqual(ids(PLAN, CLEAN_LETTER), []);
});
check("MUST-EXCLUDE: the same date written two ways is a match", () => {
  assert.deepEqual(ids(PLAN, CLEAN_LETTER.replace("March 10, 2026", "3/10/2026")), []);
});
check("MUST-EXCLUDE: a letter with no plan date raises nothing about dates", () => {
  const out = ids(PLAN, CLEAN_LETTER.replace(", as shown on the plans dated March 10, 2026", ""));
  assert.ok(!out.some((id) => /plan-date|earlier-revision/.test(id)), out.join());
});
check("MUST-EXCLUDE: the letter's own signing date after the plan date is not a mismatch", () => {
  assert.deepEqual(ids(PLAN, `Date: April 2, 2026\n${CLEAN_LETTER}`), []);
});
check("MUST-EXCLUDE: no letter on file -> nothing (an unread side never reads as a mismatch)", () => {
  assert.deepEqual(letterPlanSetFindings(project(PLAN), []), []);
  assert.deepEqual(letterPlanSetFindings(project(PLAN), [{ label: "Structural letter", text: "[no text layer]" }]), []);
});
check("MUST-EXCLUDE: a plan set whose only dates are spec-sheet / code dates is not 'another revision'", () => {
  const undated = PLAN.replace(" REVISIONS: REV 0 INITIAL DESIGN 3/10/26.", "").concat(" MODULE DATASHEET 01/2025 EDITION 05/15/2025. CODE EFFECTIVE 01/01/2026.");
  const out = ids(undated, CLEAN_LETTER.replace("March 10, 2026", "03/20/2026"));
  assert.ok(!out.includes("city.struct.letter-plan-date-mismatch"), out.join());
});
check("MUST-EXCLUDE: the plan set unread -> nothing", () => {
  assert.deepEqual(ids("", CLEAN_LETTER.replace("March 10, 2026", "03/20/2026")), []);
});
check("MUST-EXCLUDE: a per-array count the plan set also states is not a mismatch", () => {
  const perArray = PLAN.replace("20 MODULES", "20 MODULES: ARRAY 1 (14) MODULES, ARRAY 2 (6) MODULES");
  assert.deepEqual(ids(perArray, CLEAN_LETTER.replace("(20) PV modules", "(14) PV modules")), []);
});
check("MUST-EXCLUDE: a letter naming the attachment maker the plan set also names is not a racking mismatch", () => {
  const both = PLAN.replace("RACKING: IRONRIDGE XR100 RAIL WITH FLASHFOOT2.", "RACKING: UNIRAC SOLARMOUNT WITH QUICKBOLT MICROFLASHING.");
  assert.deepEqual(ids(both, CLEAN_LETTER.replace("IronRidge XR100 rails", "QuickBOLT attachments")), []);
});
check("MUST-EXCLUDE: a design-document that is not a letter is never read as one", () => {
  assert.deepEqual(letterPlanSetFindings(project(PLAN), [{ label: "Structural sheets", text: CLEAN_LETTER.replace("(20)", "(16)") }]), []);
});
check("MUST-EXCLUDE: 'site-specific analysis for 24 modules' is not an address line", () => {
  const out = ids(PLAN, CLEAN_LETTER.replace("Re: Structural certification, Sample Residence, 1450 Example Ave", "Site-specific analysis for 20 modules"));
  assert.ok(!out.includes("city.struct.letter-address-mismatch"), out.join());
});

// ── Policy table ─────────────────────────────────────────────────────────────────────────────
check("every new id has a reading-quality WARN row citing R106.1 (it may never hold)", () => {
  const t = loadPolicyTable();
  for (const id of ["city.struct.letter-plan-date-mismatch", "city.struct.letter-earlier-revision", "city.struct.letter-module-count-mismatch", "city.struct.letter-equipment-mismatch", "city.struct.letter-address-mismatch"]) {
    const row = resolvePolicyRow(id, t);
    assert.ok(row && row.id === id, id);
    assert.equal(row!.kind, "reading-quality");
    assert.equal(row!.defaultSeverity, "warn");
  }
});

check("a vision look at one sheet never relaxes a letter-vs-plan-set comparison", () => {
  const out = letterPlanSetFindings(project(PLAN), letter(CLEAN_LETTER.replace("1450 Example Ave", "98 Other Rd").replace("IronRidge XR100 rails", "Unirac SolarMount rails")));
  assert.ok(out.length >= 2, "setup: the site and racking findings (their titles name plan topics)");
  for (const id of LETTER_PLAN_SET_FINDING_IDS) assert.equal(visionMayRelax({ id } as never), false, id);
  for (const f of out) assert.equal(visionMayRelax(f), false, f.id);
});

console.log(`\n${total - failures}/${total} letter-vs-plan-set checks passed.`);
if (failures) { console.error(`${failures} FAILED.`); process.exit(1); }
process.exit(0);
