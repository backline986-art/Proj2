// A FIRE PATHWAY PASSES ONLY ON A LABELLED PATHWAY, AND A LABEL IS TIED TO ITS ROOF LINE FIRST
// (issues #514 and #340, 2026-12-05).
//
// #514: city.fire.pathway-below-required recorded a PASS on both agency-rejected pathway asks of a
// reviewer strictness run, each from a setback label that named no roof line, and on approved plans it
// fired on a site-plan walkway, on a hip label and on a setback legend read as the pathway. The
// agency correction mail asks for the same things in general shape (train asks, fire category: an
// eave-to-ridge pathway per array plane, pathways missing, the ridge setback by roof coverage).
// #340: under a state code built on the IRC/IFC, the IRC R324.6 default was named as the governing
// section. Fixtures are SYNTHETIC strings and two synthetic states (ZQ adopts the IRC directly, ZR a
// state residential code built on it): no names, addresses, real plan text or state names.
//
//   THE READER     — a fire label followed by the roof line it sits on is that line's (rake, hip,
//                    valley: not checked here); a site-plan walkway is not a roof pathway; a value
//                    whose own noun is a bare SETBACK is a setback, not the pathway word after it.
//   THE COMPARISON — setback strips only: never a pass, never a short pathway; "not measured",
//                    read from an unlabelled setback, and the presence check stays quiet. A labelled
//                    pathway still passes. A clean approved-style plan raises nothing.
//   THE STATE CODE — the requirement and the rule basis say the model section is a default and
//                    the state code's own pathway section is not on file; unchanged under the model
//                    code itself and where the jurisdiction's own rule is on file.
//
// Run: npx tsx backend/test/firePathwayRoofLine.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { JurisdictionCodeProfile, ProjectRecord, ReviewerFinding } from "../../shared/src/types";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fire-roof-line-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";

const { buildCodeContext } = await import("../src/codeProfiles");
const { evaluateDesignCodeFindings } = await import("../src/codeReviewRules");
const { readRoofPlanDimensions, requiredRoofPlanDimensions } = await import("../src/designCriteria");

let failures = 0;
let total = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  total++;
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const BELOW = "city.fire.pathway-below-required";
const PASS = `${BELOW}.pass`;
const NOT_CHECKED = `${BELOW}.not-checked`;
const UNMEASURED = "city.fire.pathway-unmeasured";
const MISSING = "city.fire.pathways-missing";

const project = (): ProjectRecord => ({
  id: "fire-roof-line-test", state: "ZQ", ahj: "Town of Larchmere", utility: "Test Power",
  homeownerName: "Test Owner", projectAddress: "1 Test St", interconnectionMethod: "Load-side breaker",
  parserSnapshot: { mounting: "Roof mount" },
} as unknown as ProjectRecord);
const profile = (state: string, over: Partial<JurisdictionCodeProfile> = {}): JurisdictionCodeProfile => ({
  key: `${state.toLowerCase()}|town of larchmere|unknown`, state, ahj: "Town of Larchmere", confidence: "seeded",
  adoptedCodes: [{ code: "IRC", edition: "2021" }, { code: "NEC", edition: "2023" }],
  amendments: [], designCriteria: {}, prescriptive: {}, fireSetbacks: [], citations: [], updatedAt: "",
  ...over,
});
// ZQ adopts the IRC itself; ZR adopts "ZRSC 2023", a state residential code built on the 2021 IRC.
const modelState = (over: Partial<JurisdictionCodeProfile> = {}) => buildCodeContext("ZQ", "Town of Larchmere", profile("ZQ", over));
const stateCodeState = (over: Partial<JurisdictionCodeProfile> = {}) => buildCodeContext("ZR", "Town of Larchmere", profile("ZR", {
  adoptedCodes: [{ code: "ZRSC", edition: "2023", family: "residential", basedOn: "2021 IRC" }, { code: "NEC", edition: "2023" }],
  ...over,
}));
const run = (text: string, ctx = modelState()): ReviewerFinding[] =>
  evaluateDesignCodeFindings(project(), null, ctx, [], [{ label: "Plan set", text }]);
const get = (list: ReviewerFinding[], id: string) => list.find((f) => f.id === id);
const read = (t: string) => readRoofPlanDimensions(t).map((d) => `${d.kind}=${d.inches}`);

console.log("\n1. THE READER — a label is tied to the roof line it sits on");
await check("MUST EXCLUDE: a fire setback ALONG a rake, EACH SIDE OF a hip, ON BOTH SIDES OF a valley is that line's", () => {
  assert.deepEqual(read('36" FIRE SETBACK ALONG RAKES'), []);
  assert.deepEqual(read('18" FIRE SETBACK EACH SIDE OF HIP'), []);
  assert.deepEqual(read('18" FIRE SETBACK ON BOTH SIDES OF VALLEYS'), []);
});
await check("MUST PASS: a fire setback along the ridge is the ridge setback; one naming no line stays unqualified", () => {
  assert.deepEqual(read('18" FIRE SETBACK ALONG RIDGE'), ["ridgeSetback=18"]);
  assert.deepEqual(read('36" FIRE SETBACK (TYP.)'), ["fireSetback=36"]);
});
await check("MUST EXCLUDE: a site-plan walkway beside a garage, shed or driveway is not a roof pathway", () => {
  assert.deepEqual(read("WALKWAY TO GARAGE 2'-6\""), []);
  assert.deepEqual(read("WALKWAY ALONG FENCE 3'-0\""), []);
  assert.deepEqual(read("CONCRETE WALKWAY 3'-0\" TO DRIVEWAY"), []);
});
await check("MUST PASS: a roof walkway or a fire walkway still reads as a pathway", () => {
  assert.deepEqual(read('36" ROOF WALKWAY'), ["pathwayWidth=36"]);
  assert.deepEqual(read('36" FIRE ACCESS PATHWAY'), ["pathwayWidth=36"]);
  assert.deepEqual(read('36" WALKWAY'), ["pathwayWidth=36"]);
});
await check("MUST PASS: a pathway on the street or driveway side of the roof is the code's own placement, not ground", () => {
  assert.deepEqual(read('36" PATHWAY ON STREET SIDE OF ROOF'), ["pathwayWidth=36"]);
  assert.deepEqual(read('36" PATHWAY - DRIVEWAY SIDE'), ["pathwayWidth=36"]);
  assert.deepEqual(read('36" WALKWAY ON STREET SIDE'), ["pathwayWidth=36"]);
  assert.deepEqual(read("Provide one 36-inch pathway on the street or driveway side of the roof."), ["pathwayWidth=36"]);
});
await check("MUST PASS: a value whose noun is a bare SETBACK is a setback, not the pathway word after it", () => {
  assert.deepEqual(read('12" SETBACKS INCLUDING FIRE PATHWAYS'), ["fireSetback=12"]);
  assert.deepEqual(read('24" SETBACKS / ACCESS PATHWAYS'), ["fireSetback=24"]);
  assert.deepEqual(read('18" SETBACKS AT RIDGES'), ["ridgeSetback=18"], "a setback at the ridge is still the ridge's");
});

console.log("\n2. THE COMPARISON — setback strips never pass and are never compared");
await check("MUST PASS (#514's made-up example): 36 in FIRE SETBACK on the rakes, 18 in at the ridge — the pathway is NOT passed", () => {
  const list = run('ROOF PLAN: 36" FIRE SETBACK (TYP.). 18" SETBACK FROM RIDGE. ROOF COVERAGE: 25%.');
  assert.doesNotMatch(get(list, PASS)?.message ?? "", /Fire access pathway width/, "the setback legend passed as the pathway");
  assert.match(get(list, PASS)?.message ?? "", /Array setback from the ridge: stated 18 in/, "the labelled ridge setback is still measured");
  const nc = get(list, NOT_CHECKED);
  assert.ok(nc, "the pathway gets a not-checked record");
  assert.match(nc!.message, /fire access pathway width.*read from an unlabelled setback \(no roof line named\)/);
  assert.doesNotMatch(nc!.message, /not on the plans/, "a read label is never worded as absent");
});
await check("MUST PASS: setback legend only — no finding, no pass, not measured, and no presence blocker", () => {
  const list = run('LEGEND: 18" FIRE SETBACK');
  assert.equal(get(list, BELOW), undefined, "an 18 in setback legend is not an 18 in pathway");
  assert.equal(get(list, PASS), undefined);
  assert.match(get(list, UNMEASURED)?.title ?? "", /read from an unlabelled setback/);
  assert.equal(get(list, MISSING), undefined);
});
await check("MUST EXCLUDE: the split form text extraction makes (\"FIRE SETBAC\") raises no presence blocker", () => {
  const list = run('36" FIRE SETBAC');
  assert.equal(get(list, MISSING), undefined, "a fire setback was read; the plan is not silent on fire access");
  assert.ok(get(list, UNMEASURED));
});
await check("MUST EXCLUDE: a site walkway and a setback with a pathway word raise no short-pathway warning", () => {
  const list = run("SITE PLAN: WALKWAY TO GARAGE 2'-6\". ROOF PLAN: 12\" SETBACKS INCLUDING FIRE PATHWAYS.");
  assert.equal(get(list, BELOW), undefined, get(list, BELOW)?.message);
});
await check("MUST PASS: a labelled eave-to-ridge pathway and a ridge setback that meet the rule — a pass, nothing raised", () => {
  const list = run('36" FIRE ACCESS PATHWAY FROM EAVE TO RIDGE ON EACH ARRAY PLANE. 18" SETBACK FROM RIDGE. ROOF COVERAGE: 25%.');
  assert.equal(get(list, BELOW), undefined, get(list, BELOW)?.message);
  assert.equal(get(list, UNMEASURED), undefined);
  assert.equal(get(list, NOT_CHECKED), undefined);
  assert.match(get(list, PASS)?.message ?? "", /Fire access pathway width: stated 36 in/);
});
await check("MUST PASS: a labelled pathway that is short still warns on the model code (unchanged)", () => {
  const f = get(run('18" FIRE ACCESS PATHWAY. 18" SETBACK FROM RIDGE. ROOF COVERAGE: 25%.'), BELOW);
  assert.equal(f?.severity, "warning");
  assert.match(f!.message, /pathway width: stated 18 in/);
});

console.log("\n3. THE STATE CODE — the model section is a default, said so (#340)");
const ridgeAndPath = (ctx: ReturnType<typeof modelState>) => requiredRoofPlanDimensions(ctx, null).map((r) => r.source);
await check("MUST PASS: a state code built on the IRC, no pathway rule on file — the source says the state section governs", () => {
  const sources = ridgeAndPath(stateCodeState());
  for (const s of sources) {
    assert.match(s, /^model-code default \(IRC 2021 R324\.6\.[12]\b/, s);
    assert.match(s, /ZRSC 2023's own pathway section is not on file\. Confirm against it/, s);
  }
});
await check("MUST PASS: the finding's rule basis no longer names IRC R324.6 as the governing section", () => {
  const f = get(run('18" FIRE ACCESS PATHWAY. 36" SETBACK FROM RIDGE.', stateCodeState()), BELOW);
  assert.ok(f, "a short labelled pathway is still measured");
  assert.equal(f!.severity, "warning", "a model-code line never blocks");
  assert.match(f!.ruleBasis?.source ?? "", /^model-code default \(IRC 2021 R324\.6\); ZRSC 2023's own pathway section is not on file$/);
  const cite = f!.codeReferences[0];
  assert.match(cite.adoptionScope ?? "", /adopts ZRSC 2023, built on the model code; this is the model code's section number/);
  assert.match(cite.note ?? "", /^ZRSC 2023's own pathway section is not on file\. Confirm against it\./);
});
await check("MUST EXCLUDE: the model code adopted directly — wording unchanged", () => {
  const sources = ridgeAndPath(modelState());
  assert.match(sources[0], /^IRC 2021 R324\.6\.1 model-code default; no /);
  assert.ok(sources.every((s) => !/own pathway section/.test(s)));
  const f = get(run('18" FIRE ACCESS PATHWAY. 36" SETBACK FROM RIDGE.'), BELOW);
  assert.equal(f?.ruleBasis?.source, "IRC 2021 R324.6 default");
  assert.doesNotMatch(f!.codeReferences[0].note ?? "", /own pathway section/);
});
await check("MUST EXCLUDE: the state code with the jurisdiction's own pathway rule on file — the rule decides, no default wording", () => {
  const ctx = stateCodeState({ fireSetbacks: [{ id: "fire-1", description: "Minimum 36-inch fire access pathways; arrays set back 18 inches from the ridge." }] });
  const sources = ridgeAndPath(ctx);
  assert.ok(sources.every((s) => /'s rule "/.test(s) && !/own pathway section/.test(s)), sources.join(" | "));
});

console.log(`\n${total - failures}/${total} passed`);
if (failures) { console.error(`${failures} FAILED`); process.exit(1); }
process.exit(0);
