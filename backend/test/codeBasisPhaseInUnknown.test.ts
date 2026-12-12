// A CODE-EDITION MISMATCH BLOCKS ONLY PAST A RECORDED MANDATORY DATE (#512).
//
// Strictness run, 2026-12-02: a plan citing the 2023 residential and electrical codes was blocked on
// four approved jobs. The residential line was inside a recorded phase-in (allowed until 2027); the
// electrical line had no phase-in recorded, and blocked anyway. One job had been filed before the new
// codes took effect, but the check judged it on the day it was re-read. Owner ruling 2026-12-02: never
// hold a job for something an agency would not hold it for.
//
//   · the edition is judged on the FILING DATE (the earliest permit submission a person sent), or on
//     today for an unfiled job;
//   · inside a recorded phase-in -> a callout naming the mandatory date (#216);
//   · filed before the recorded edition took effect, on the edition it replaced -> a callout;
//   · past a RECORDED mandatory date -> a blocker;
//   · no mandatory date on file -> a WARNING that says the end date is unknown: never a blocker, and
//     never the phase-in's "still allowed" reassurance;
//   · the same message never appears at two severities.
//
// Fixtures are SYNTHETIC: made-up jurisdictions, dates and governing-codes strings.
//
// Run: npx tsx backend/test/codeBasisPhaseInUnknown.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CodeEdition, JurisdictionCodeProfile, ProjectRecord, ReviewerFinding } from "../../shared/src/types";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "autopilot-test-phasein-"));
// #484: this suite's jobs stand for jobs whose plan set is on file (they upload no document), so the
// review runs on them as it did before the no-plan-set guard. A test seam only (repository.ts).
process.env.AUTOPILOT_TEST_SEAMS = "1"; process.env.REVIEW_PRESUMES_PLAN_SET = "1";
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SKIP_CODE_RESEARCH = "1";

const { buildCodeContext, saveVerifiedCodeProfile } = await import("../src/codeProfiles");
const { evaluateDesignCriteriaFindings } = await import("../src/designCriteria");

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const BASIS = "city.code.basis-mismatch";
const ST = "NV";
const AHJ = "Town of Examplefield";

const plan = (codes: string): ProjectRecord => ({
  id: "phase-in-512", state: ST, ahj: AHJ, utility: "Example Power", homeownerName: "Pat Example",
  projectAddress: "12 Sample Ln", interconnectionMethod: "Load-side breaker",
  parserSnapshot: { mounting: "Roof mount", planSetExtractedText: `GOVERNING CODES: ${codes}. SYSTEM SIZE: 7.2 kW DC` },
} as unknown as ProjectRecord);
const profile = (adoptedCodes: CodeEdition[], confidence: "verified" | "seeded" = "verified"): JurisdictionCodeProfile => ({
  key: `${ST.toLowerCase()}|${AHJ.toLowerCase()}|unknown`, state: ST, ahj: AHJ, confidence, ...(confidence === "verified" ? { verifiedBy: "operator" } : {}),
  adoptedCodes, amendments: [], designCriteria: {}, prescriptive: {}, fireSetbacks: [], citations: [], updatedAt: "",
  researchedAt: "2026-09-01T00:00:00.000Z",
});
type Opts = { asOf?: string; filedAt?: string };
const basis = (codes: string, adopted: CodeEdition[], opts: Opts = {}, confidence: "verified" | "seeded" = "verified"): ReviewerFinding | undefined =>
  evaluateDesignCriteriaFindings(plan(codes), buildCodeContext(ST, AHJ, profile(adopted, confidence)), { roofMounted: true, ...opts })
    .find((f) => f.id === BASIS);

// A recorded phase-in that ENDED on 2026-10-01 (before today): NEC 2020 was accepted until then.
const ENDED_WINDOW: CodeEdition[] = [
  { family: "electrical", code: "NEC", edition: "2023", previousEdition: "2020", effectiveDate: "2026-04-01", mandatoryDate: "2026-10-01" },
];
// The issue's shape: residential inside a recorded phase-in; electrical with NO mandatory date.
const ISSUE_ROW: CodeEdition[] = [
  { family: "residential", code: "IRC", edition: "2024", previousEdition: "2021", effectiveDate: "2026-10-01", mandatoryDate: "2027-04-01" },
  { family: "electrical", code: "NEC", edition: "2026", previousEdition: "2023", effectiveDate: "2026-10-01" },
];

console.log("1. must-pass");

await check("MUST-PASS: filed INSIDE a recorded phase-in, re-read after it ended -> the callout, judged on the filing date", () => {
  const f = basis("2020 NEC", ENDED_WINDOW, { filedAt: "2026-09-15T17:00:00.000Z" });
  assert.ok(f, "the plan still gets an answer");
  assert.equal(f!.severity, "callout", f!.message);
  assert.match(f!.message, /still allowed during the phase-in/);
  assert.match(f!.message, /2026-10-01/);
  assert.match(f!.message, /Judged on the filing date, 2026-09-15/);
  assert.equal(f!.installerCallout, false);
});

await check("MUST-PASS: past a RECORDED mandatory date -> a blocker (unfiled: judged today; filed after the date: judged then)", () => {
  for (const opts of [{}, { filedAt: "2026-10-15" }] as Opts[]) {
    const f = basis("2020 NEC", ENDED_WINDOW, opts);
    assert.equal(f?.severity, "blocker", `${JSON.stringify(opts)}: ${f?.message}`);
    assert.match(f!.message, /mandatory since 2026-10-01/);
    assert.equal(f!.installerCallout, true);
  }
  // An unfiled job's message never carries today's date: a blocker override is keyed on the message
  // (reviewerOverrides.findingFingerprint), and a date in it would lapse the override at midnight.
  const unfiled = basis("2020 NEC", ENDED_WINDOW)!;
  assert.ok(!unfiled.message.includes(new Date().toISOString().slice(0, 10)), unfiled.message);
  assert.match(unfiled.message, /judged today/);
});

await check("MUST-PASS: no mandatory date on file -> a WARNING that names both editions and says the end date is unknown", () => {
  const f = basis("2023 NEC", [{ family: "electrical", code: "NEC", edition: "2026", previousEdition: "2023", effectiveDate: "2026-10-01" }], { asOf: "2026-11-09" });
  assert.ok(f, "the plan still gets an answer");
  assert.equal(f!.severity, "warning", f!.message);
  assert.match(f!.message, /NEC 2023/);
  assert.match(f!.message, /NEC 2026/);
  assert.match(f!.message, /no mandatory date is on file/);
  assert.match(f!.message, /is unknown/);
  assert.doesNotMatch(f!.message, /still allowed during the phase-in/, "an unknown must not read as the phase-in's reassurance");
  assert.match(f!.title, /unknown/i);
  assert.equal(f!.installerCallout, false, "the plan is not asked to change on an unknown");
  assert.doesNotMatch(f!.cityFeedback, /^Update the plan/);
});

await check("MUST-PASS (the issue's example): filed 2026-09-29 on the 2023 electrical code, new code effective 2026-10-01 with no end on file -> never a blocker", () => {
  const row: CodeEdition[] = [{ family: "electrical", code: "NEC", edition: "2026", previousEdition: "2023", effectiveDate: "2026-10-01" }];
  const filed = basis("2023 NEC", row, { filedAt: "2026-09-29" });
  assert.equal(filed?.severity, "callout", filed?.message);
  assert.match(filed!.message, /the one in effect on 2026-09-29/);
  assert.match(filed!.message, /takes effect 2026-10-01/);
  // The same job unfiled, read today: the new code is in effect, its end date unknown -> a warning.
  const unfiled = basis("2023 NEC", row);
  assert.equal(unfiled?.severity, "warning", unfiled?.message);
});

await check("MUST-PASS (the strictness run's shape): residential in a recorded phase-in + electrical with no mandatory date -> a warning, not a blocker; each line says its own state", () => {
  const f = basis("2021 IRC, 2023 NEC", ISSUE_ROW, { asOf: "2026-11-09" });
  assert.equal(f?.severity, "warning", f?.message);
  // (a phase-in note carries its own "; ", so the lines are matched in place, not split)
  assert.match(f!.message, /plan states IRC 2021 [^—]*— profile records IRC 2024 — still allowed during the phase-in: IRC 2024 took effect 2026-10-01; IRC 2021 is still allowed until 2027-04-01/);
  assert.match(f!.message, /plan states NEC 2023 [^—]*— profile records NEC 2026 — no mandatory date is on file for the recorded edition/);
});

await check("MUST-PASS: a mixed package blocks on the line past its date, and says only that line blocks", () => {
  const f = basis("2021 IRC, 2020 NEC", [
    { family: "residential", code: "IRC", edition: "2024", previousEdition: "2021", effectiveDate: "2026-10-01" },
    ...ENDED_WINDOW,
  ], { asOf: "2026-11-09" });
  assert.equal(f?.severity, "blocker", f?.message);
  assert.match(f!.message, /Only a line past its recorded mandatory date blocks/);
});

await check("MUST-PASS: a seeded profile stays a warning and its lines say the end date is unknown too", () => {
  const f = basis("2023 NEC", [{ family: "electrical", code: "NEC", edition: "2026", effectiveDate: "2026-10-01" }], { asOf: "2026-11-09" }, "seeded");
  assert.equal(f?.severity, "warning", f?.message);
  assert.match(f!.message, /no mandatory date is on file/);
});

await check("MUST-PASS: a date the compared row records is read even when the code token finds no family row (a model code against the state code built on it; a local code of no known family)", () => {
  const PAST = { effectiveDate: "2024-01-01", mandatoryDate: "2024-07-01" };
  const STATE_RC = { code: "ORSC", edition: "2023", title: "Oregon Residential Specialty Code (2023 edition, based on the 2021 IRC)" };
  const viaBase = basis("2018 IRC", [{ ...STATE_RC, ...PAST }], { asOf: "2026-11-09" });
  assert.equal(viaBase?.severity, "blocker", viaBase?.message);
  assert.match(viaBase!.message, /mandatory since 2024-07-01/);
  const viaBaseNoDate = basis("2018 IRC", [STATE_RC], { asOf: "2026-11-09" });
  assert.equal(viaBaseNoDate?.severity, "warning", viaBaseNoDate?.message);
  assert.match(viaBaseNoDate!.message, /no mandatory date is on file/);
  const local = basis("2020 TOWN OF EXAMPLEFIELD BUILDING CODE", [{ code: "TEBC", edition: "2023", ...PAST }], { asOf: "2026-11-09" });
  if (local) {
    assert.equal(local.severity, "blocker", local.message);
    assert.doesNotMatch(local.message, /records no effective or mandatory date/, "the row's dates are on file: the wording must say so");
  }
});

console.log("2. must-exclude");

await check("MUST-EXCLUDE: the same message never appears at two severities", () => {
  const severities = new Map<string, Set<string>>();
  const rows: Array<[string, CodeEdition[]]> = [
    ["ended window", ENDED_WINDOW],
    ["issue row", ISSUE_ROW],
    ["no dates", [{ family: "electrical", code: "NEC", edition: "2023" }, { family: "residential", code: "IRC", edition: "2024" }]],
    ["window, previous not on file", [{ family: "electrical", code: "NEC", edition: "2023", effectiveDate: "2026-04-01", mandatoryDate: "2027-01-01" }]],
    ["future edition", [{ family: "electrical", code: "NEC", edition: "2026", previousEdition: "2023", effectiveDate: "2027-01-01", mandatoryDate: "2027-07-01" }]],
  ];
  const plans = ["2020 NEC", "2023 NEC", "2017 NEC", "2021 IRC, 2020 NEC", "2021 IRC, 2023 NEC", "2018 IRC, 2017 NEC"];
  const days: Opts[] = [{ asOf: "2026-03-01" }, { asOf: "2026-09-29" }, { asOf: "2026-11-09" }, { asOf: "2027-02-01" }, { asOf: "2027-08-01" }, { filedAt: "2026-09-29" }, {}];
  let seen = 0;
  for (const [, row] of rows) for (const codes of plans) for (const opts of days) for (const conf of ["verified", "seeded"] as const) {
    const f = basis(codes, row, opts, conf);
    if (!f) continue;
    seen++;
    const set = severities.get(f.message) ?? new Set<string>();
    set.add(f.severity);
    severities.set(f.message, set);
  }
  assert.ok(seen > 100, `the matrix must exercise the check (${seen} findings)`);
  const both = [...severities].filter(([, s]) => s.size > 1);
  assert.deepEqual(both.map(([m, s]) => `${[...s].join("/")}: ${m}`), []);
});

await check("MUST-EXCLUDE: a row with no mandatory date never blocks, on any day, filed or not", () => {
  const row: CodeEdition[] = [{ family: "electrical", code: "NEC", edition: "2023", previousEdition: "2020", effectiveDate: "2020-01-01" }];
  for (const opts of [{}, { asOf: "2030-01-01" }, { filedAt: "2026-09-29" }] as Opts[]) {
    const f = basis("2020 NEC", row, opts);
    assert.ok(f, JSON.stringify(opts));
    assert.notEqual(f!.severity, "blocker", `${JSON.stringify(opts)}: ${f!.message}`);
  }
});

await check("MUST-EXCLUDE: a phase-in still pending is never read as ended (a plan older than its previous edition warns, never blocks, until the date)", () => {
  const row: CodeEdition[] = [{ family: "electrical", code: "NEC", edition: "2023", previousEdition: "2020", effectiveDate: "2026-04-01", mandatoryDate: "2027-01-01" }];
  const f = basis("2017 NEC", row, { asOf: "2026-11-09" });
  assert.equal(f?.severity, "warning", f?.message);
  assert.doesNotMatch(f!.message, /still allowed during the phase-in/);
  assert.equal(basis("2017 NEC", row, { asOf: "2027-01-02" })?.severity, "blocker");
});

console.log("3. the production path: the filing date reaches the check");

await check("MUST-PASS (real write path): a permit marked submitted inside the phase-in is judged on that day by buildReviewerReportFor", async () => {
  const { openDatabase } = await import("../src/db");
  const { createProject, getProjectDetail, buildReviewerReportFor } = await import("../src/repository");
  const { markTrackSubmitted, requiredTracks } = await import("../src/submittalTracks");
  const db = await openDatabase();
  saveVerifiedCodeProfile(db, { ...profile(ENDED_WINDOW), key: "" }, "operator");
  const projectId = createProject(db, {
    owner: "Pat Example", street: "12 Sample Ln", city: "Examplefield", state: ST, zip: "89000",
    ahj: AHJ, utility: "Example Power", dcKw: "7.2",
    planSetExtractedText: "GOVERNING CODES: 2020 NEC. SYSTEM SIZE: 7.2 kW DC",
  } as never).project.id;
  const read = (): ReviewerFinding | undefined => buildReviewerReportFor(db, getProjectDetail(db, projectId).project).findings.find((f) => f.id === BASIS);
  const before = read();
  assert.ok(before, "precondition: the plan's code basis is read and compared");
  assert.equal(before!.severity, "blocker", `unfiled, read today (after the 2026-10-01 mandatory date): ${before!.message}`);
  const project = getProjectDetail(db, projectId).project;
  const permitTrack = requiredTracks(project).find((t) => t !== "nem");
  assert.ok(permitTrack, "precondition: the job has a permit track");
  markTrackSubmitted(db, project, permitTrack!, { submittedAt: "2026-09-15", submittedBy: "Pat Example" });
  const after = read();
  assert.equal(after?.severity, "callout", after?.message);
  assert.match(after!.message, /Judged on the filing date, 2026-09-15/);
  // Nothing else in the report holds the job on the code edition.
  const otherEditionHolds = buildReviewerReportFor(db, getProjectDetail(db, projectId).project).findings
    .filter((f) => f.severity === "blocker" && f.id !== BASIS && /\b(editions?|code basis|NEC)\b/i.test(f.title));
  assert.deepEqual(otherEditionHolds.map((f) => `${f.id}: ${f.title}`), []);
  // An NEM filing is not the permit's filing date.
  assert.ok(requiredTracks(project).includes("nem"), "precondition: the job has an NEM track");
  {
    const p2 = createProject(db, {
      owner: "Sam Sample", street: "14 Sample Ln", city: "Examplefield", state: ST, zip: "89000",
      ahj: AHJ, utility: "Example Power", dcKw: "7.2",
      planSetExtractedText: "GOVERNING CODES: 2020 NEC. SYSTEM SIZE: 7.2 kW DC",
    } as never).project;
    markTrackSubmitted(db, p2, "nem", { submittedAt: "2026-09-15", submittedBy: "Sam Sample" });
    const nemOnly = buildReviewerReportFor(db, getProjectDetail(db, p2.id).project).findings.find((f) => f.id === BASIS);
    assert.equal(nemOnly?.severity, "blocker", `an NEM filing date must not judge the permit: ${nemOnly?.message}`);
  }
});

try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows keeps the sqlite handle */ }
if (failures) { console.error(`\n${failures} phase-in check(s) FAILED.`); process.exit(1); }
console.log("\nAll phase-in checks passed.");
