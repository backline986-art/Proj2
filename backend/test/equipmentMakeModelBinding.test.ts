// AN EQUIPMENT MAKE / MODEL BOX ASKS FOR THIS JOB'S EQUIPMENT (#391) — THE BACKEND DOORS.
//
// A learn on a utility's equipment page saved its own job's "<make> <model>" as FIXED TEXT in one
// "Manufacturer and Model" box per side; recipes are shared across companies and orgs, so every later
// replay would have filed that customer's equipment. Pinned here, with invented equipment only:
//   the resolver's six combined keys (always present, "" unless BOTH parts), the save binder
//   (convertLiteralsToBoundFields), the replay binder's R15, the stage gate's name for the pair and
//   the planner view that never offers them.
//
//   npx tsx backend/test/equipmentMakeModelBinding.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RecipeStep } from "../../shared/src/types";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "equipment-make-model-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");

const { openDatabase } = await import("../src/db");
const { resolveRecipeFieldValues, convertLiteralsToBoundFields, deadFieldBindings, RECIPE_FIELD_DESCRIPTIONS } = await import("../src/portalRecipes");
const { bindRecipeForReplay, REPLAY_BLANK_FIELD } = await import("../src/recipeReplayBinding");
const { plannerFieldView } = await import("../src/autoLearn");
const { recipeStageGaps } = await import("../src/recipeStageGaps");
const { COMBINED_EQUIPMENT_KEYS } = await import("../../shared/src/equipmentParts");

let failures = 0;
let checks = 0;
const check = (label: string, fn: () => void): void => {
  checks++;
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (e) { failures++; console.error(`  FAIL - ${label}\n         ${(e as Error).message}`); }
};

const db = await openDatabase();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const job = (snapshot: Record<string, unknown>): any => ({
  id: "p-equipment", clientId: null, homeownerName: "ZZ Test Owner", projectAddress: "1234 Example Way, Testville, OR 97000",
  city: "Testville", state: "OR", zip: "97000", ahj: "City of Testville", utility: "Test Power", parserSnapshot: snapshot,
});
const JOB_A = resolveRecipeFieldValues(db, job({
  pvArrays: [{ quantity: 10, moduleManufacturer: "Testmake Alpha", moduleModel: "TA-410" }],
  inverterManufacturer: "Testmake Inverters", inverterModel: "TI-7600",
  batteryMake: "Testmake Cells", batteryModel: "TC-10", hasBattery: "Yes",
}), "powerclerk", "nem");
const JOB_B = resolveRecipeFieldValues(db, job({
  pvArrays: [{ quantity: 12, moduleManufacturer: "Testmake Beta", moduleModel: "TB-385" }],
  inverterManufacturer: "Testmake Grid", inverterModel: "TG-5000",
  batteryMake: "Testmake Store", batteryModel: "TS-13", hasBattery: "Yes",
}), "powerclerk", "nem");
// Job C: a module make with no model.
const JOB_C = resolveRecipeFieldValues(db, job({
  moduleManufacturer: "Testmake Gamma", inverterManufacturer: "Testmake Grid", inverterModel: "TG-5000",
}), "powerclerk", "nem");
const NO_BATTERY_MODEL = resolveRecipeFieldValues(db, job({ batteryMake: "Testmake Store", batteryModel: "N/A", hasBattery: "No" }), "powerclerk", "nem");

const st = (action: RecipeStep["action"], label: string, extra: Partial<RecipeStep> = {}): RecipeStep =>
  ({ action, phase: "fill", note: label, selector: { label }, ...extra } as RecipeStep);
const inSection = (action: RecipeStep["action"], label: string, section: string, value: string): RecipeStep =>
  st(action, label, { value, fingerprint: { section } });

// ── THE RESOLVER ────────────────────────────────────────────────────────────────────────────────
check("resolver: the six combined keys, joined with one space from the plan-set parts", () => {
  assert.equal(JOB_A.moduleMakeModel, "Testmake Alpha TA-410");
  assert.equal(JOB_A.moduleModelMake, "TA-410 Testmake Alpha");
  assert.equal(JOB_A.inverterMakeModel, "Testmake Inverters TI-7600");
  assert.equal(JOB_A.inverterModelMake, "TI-7600 Testmake Inverters");
  assert.equal(JOB_A.batteryMakeModel, "Testmake Cells TC-10");
  assert.equal(JOB_A.batteryModelMake, "TC-10 Testmake Cells");
  assert.equal(JOB_B.moduleMakeModel, "Testmake Beta TB-385");
});
check("P6 resolver: half an identity is \"\" — job C has a module make and no model", () => {
  assert.equal(JOB_C.moduleMakeModel, "");
  assert.equal(JOB_C.moduleModelMake, "");
  assert.equal(JOB_C.inverterMakeModel, "Testmake Grid TG-5000");
  assert.equal(NO_BATTERY_MODEL.batteryMakeModel, "", "a battery model that says there is none is no battery");
});
check("resolver: every combined key is ALWAYS present (never dead), and catalogued", () => {
  for (const k of COMBINED_EQUIPMENT_KEYS) {
    assert.ok(Object.prototype.hasOwnProperty.call(JOB_C, k), `${k} missing on a job without the parts`);
    assert.ok(RECIPE_FIELD_DESCRIPTIONS[k], `${k} not in RECIPE_FIELD_DESCRIPTIONS`);
  }
  const bound = COMBINED_EQUIPMENT_KEYS.map((k) => st("fill", k, { field: k }));
  assert.deepEqual(deadFieldBindings(bound, JOB_C), []);
});
check("planner view: the combined keys are never offered to the model (the prompt does not grow)", () => {
  const view = plannerFieldView(JOB_A);
  for (const k of COMBINED_EQUIPMENT_KEYS) assert.equal(k in view, false, `${k} reached the planner`);
  assert.equal(view.moduleMake, "Testmake Alpha", "the separate parts still reach it");
});

// ── THE SAVE BINDER ─────────────────────────────────────────────────────────────────────────────
const P1_LEARNED: RecipeStep[] = [
  inSection("fill", "PV Module Manufacturer and Model", "Equipment", "Testmake Alpha TA-410"),
  inSection("fill", "Module Quantity", "Equipment", "10"),
  inSection("fill", "Inverter Manufacturer and Model", "Equipment", "Testmake Inverters TI-7600"),
  inSection("fill", "Number of Inverters", "Equipment", "1"),
  inSection("fill", "Battery Make/Model", "Equipment", "Testmake Cells TC-10"),
  inSection("fill", "Battery Qty", "Equipment", "1"),
];
check("P5a save: each combined box binds its combined key, and no literal survives", () => {
  const r = convertLiteralsToBoundFields(P1_LEARNED, JOB_A);
  assert.equal(r.steps[0].field, "moduleMakeModel");
  assert.equal(r.steps[2].field, "inverterMakeModel");
  assert.equal(r.steps[4].field, "batteryMakeModel");
  for (const i of [0, 2, 4]) assert.equal(r.steps[i].value, undefined, `step ${i} kept its literal`);
  assert.equal(JSON.stringify(r.steps).includes("Testmake Alpha"), false, "job A's module text is in the saved steps");
  assert.deepEqual(r.withheldEquipment ?? [], []);
});
check("E2 save: the quantity boxes beside them keep their bindings (never a make/model key)", () => {
  const r = convertLiteralsToBoundFields(P1_LEARNED, JOB_A);
  // Exactly what the quantity boxes bind to on their own (today's rules), whatever that is.
  const alone = convertLiteralsToBoundFields([P1_LEARNED[1], P1_LEARNED[3], P1_LEARNED[5]], JOB_A).steps;
  assert.deepEqual([1, 3, 5].map((i) => r.steps[i]), alone);
  for (const i of [1, 3, 5]) assert.ok(!/make|model/i.test(String(r.steps[i].field ?? "")), `quantity box ${i} bound to ${r.steps[i].field}`);
});
check("P5b save: a box labelled just \"PV Module\" holding job A's make + model binds by decomposition", () => {
  const r = convertLiteralsToBoundFields([inSection("fill", "PV Module", "Equipment", "Testmake Alpha TA-410")], JOB_A);
  assert.equal(r.steps[0].field, "moduleMakeModel");
  assert.equal(r.steps[0].value, undefined);
});
check("P5c save: an optimizer box is recognised — dropped, named, and it blocks promotion", () => {
  const r = convertLiteralsToBoundFields([inSection("fill", "Optimizer Manufacturer and Model", "Equipment", "Testmake Optimizers TO-1")], JOB_A);
  assert.equal(r.steps[0].value, undefined);
  assert.equal(r.steps[0].field, undefined);
  assert.match(String(r.steps[0].operatorItem), /optimizer/);
  assert.equal(r.withheldEquipment.length, 1);
});
check("P5c save: a box the LEARNER already withheld is reported too (no value, an operatorItem)", () => {
  const learned = st("fill", "Optimizer Manufacturer and Model", { operatorItem: "left for a person" });
  assert.equal(convertLiteralsToBoundFields([learned], JOB_A).withheldEquipment.length, 1);
});
check("P3 save: \"Model and Manufacturer\" binds the model-first key", () => {
  const r = convertLiteralsToBoundFields([inSection("fill", "Model and Manufacturer", "PV Module Information", "TA-410 Testmake Alpha")], JOB_A);
  assert.equal(r.steps[0].field, "moduleModelMake");
});
check("P3 save: a \"Manufacturer and Model\" literal written model first binds the model-first key (the literal wins)", () => {
  const r = convertLiteralsToBoundFields([inSection("fill", "PV Module Manufacturer and Model", "Equipment", "TA-410 Testmake Alpha")], JOB_A);
  assert.equal(r.steps[0].field, "moduleModelMake");
});
check("P2 save: bare Manufacturer / Model under the side's section bind the separate part keys", () => {
  const r = convertLiteralsToBoundFields([
    inSection("select", "Manufacturer", "PV Module Information", "Testmake Alpha"),
    inSection("select", "Model", "PV Module Information", "TA-410"),
    inSection("fill", "Manufacturer", "Inverter Information", "Testmake Inverters"),
    inSection("fill", "Model", "Inverter Information", "TI-7600"),
  ], JOB_A);
  assert.deepEqual(r.steps.map((s) => s.field), ["moduleMake", "moduleModel", "inverterMake", "inverterModel"]);
  assert.equal(r.steps.some((s) => /MakeModel|ModelMake/.test(String(s.field))), false, "no combined key on the separate layout");
});
check("save: a side the page does not name binds when the literal is exactly one side's part", () => {
  const r = convertLiteralsToBoundFields([inSection("fill", "Manufacturer", "Equipment", "Testmake Inverters")], JOB_A);
  assert.equal(r.steps[0].field, "inverterMake");
});
check("E1 save: a brand-named program option is a portal constant — not bound, dropped or named", () => {
  const program = inSection("select", "Incentive Program", "Programs", "Testmake Beta Battery Program");
  const r = convertLiteralsToBoundFields([program], JOB_A);
  assert.equal(r.steps[0].value, "Testmake Beta Battery Program");
  assert.equal(r.steps[0].field, undefined);
  assert.equal(r.steps[0].operatorItem, undefined);
  assert.deepEqual(r.withheldEquipment ?? [], []);
});
check("E3 save: the AC disconnect's make/model is not equipment here (left to the disconnect rules)", () => {
  const r = convertLiteralsToBoundFields([
    inSection("fill", "AC Disconnect Make/Model", "Equipment", "Testswitch DS-30"),
    inSection("fill", "Disconnect Switch Manufacturer", "Equipment", "Testswitch"),
  ], JOB_A);
  assert.ok(!r.steps.some((s) => /^(module|inverter|battery)/.test(String(s.field ?? ""))), JSON.stringify(r.steps.map((s) => s.field)));
  assert.deepEqual(r.withheldEquipment ?? [], []);
});
check("E4 save: other equipment never binds module / inverter / battery keys", () => {
  const r = convertLiteralsToBoundFields([
    inSection("fill", "Racking Manufacturer", "Inverter Information", "Testrail Co"),
    inSection("fill", "Main Panel Manufacturer", "Electrical", "Testpanel Co"),
    inSection("fill", "EV Charger Make and Model", "Equipment", "Testcharge EC-1"),
  ], JOB_A);
  assert.deepEqual(r.steps.map((s) => s.value), ["Testrail Co", "Testpanel Co", "Testcharge EC-1"]);
  assert.deepEqual(r.withheldEquipment ?? [], []);
});
check("E4 save: the EXISTING system's boxes never bind the new equipment's keys", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const withExisting = resolveRecipeFieldValues(db, { ...job({ pvArrays: [{ quantity: 10, moduleManufacturer: "Testmake Alpha", moduleModel: "TA-410" }] }), existingSystem: { hasExistingSystem: true, existingModuleMake: "Testmake Old", existingBatteryMakeModel: "Testmake Old OB-1" } } as any, "powerclerk", "nem");
  const r = convertLiteralsToBoundFields([
    inSection("fill", "Existing Battery Make and Model", "Existing System", "Testmake Old OB-1"),
    inSection("fill", "Manufacturer", "Existing System", "Testmake Old"),
    inSection("fill", "Existing Module Manufacturer and Model", "Existing System", "Testmake Alpha TA-410"),
    inSection("fill", "Existing PV", "Existing System", "Testmake Alpha TA-410"),
  ], withExisting);
  assert.equal(r.steps[0].field, "existingBatteryMakeModel");
  assert.equal(r.steps[1].field, "existingModuleMake");
  assert.equal(r.steps[2].field, undefined, "an existing module combined box has no key: withheld");
  assert.equal(r.steps[2].value, undefined);
  assert.equal(r.steps[3].field, undefined, "a value equal to the NEW module under an existing label is never the new module");
  assert.equal(r.steps[3].value, undefined);
  assert.equal(r.withheldEquipment.length, 2);
});

// Review of PR #662: the live #391 page (label and heading as the portal shows them; equipment invented).
const LIVE_SOLAR_LABEL = "Solar (or Wind Turbine) Manufacturer and Model";
const LIVE_QUESTION_SECTION = "Is the system using UL 1741 rated inverters?";
check("P-LIVE save: the solar box under the inverter QUESTION binds the MODULE's combined key", () => {
  const r = convertLiteralsToBoundFields([inSection("fill", LIVE_SOLAR_LABEL, LIVE_QUESTION_SECTION, "Testmake Alpha TA-410")], JOB_A);
  assert.equal(r.steps[0].field, "moduleMakeModel");
  assert.equal(r.steps[0].value, undefined);
});
check("P-LIVE save: a bare combined box under a question heading binds by its literal, never the heading's side", () => {
  const r = convertLiteralsToBoundFields([inSection("fill", "Manufacturer and Model", LIVE_QUESTION_SECTION, "Testmake Alpha TA-410")], JOB_A);
  assert.equal(r.steps[0].field, "moduleMakeModel");
});
check("P-SECTION save: a side the HEADING lent is withheld when the literal is another side's equipment", () => {
  const wrong = convertLiteralsToBoundFields([inSection("fill", "Manufacturer and Model", "Inverter Information", "Testmake Alpha TA-410")], JOB_A);
  assert.equal(wrong.steps[0].field, undefined, "never inverterMakeModel for the module's answer");
  assert.equal(wrong.steps[0].value, undefined);
  assert.match(String(wrong.steps[0].operatorItem), /inverter.*module/);
  assert.equal(wrong.withheldEquipment.length, 1);
  const wrongPart = convertLiteralsToBoundFields([inSection("fill", "Manufacturer", "Inverter Information", "Testmake Alpha")], JOB_A);
  assert.equal(wrongPart.steps[0].field, undefined, "never inverterMake for the module's make");
  // MUST-PASS: the heading agrees with the literal — bound as before.
  const right = convertLiteralsToBoundFields([inSection("fill", "Manufacturer and Model", "Inverter Information", "Testmake Inverters TI-7600")], JOB_A);
  assert.equal(right.steps[0].field, "inverterMakeModel");
  assert.deepEqual(right.withheldEquipment, []);
});
check("MUST-EXCLUDE save: a select with no side holding none of the job's equipment keeps its literal", () => {
  const r = convertLiteralsToBoundFields([
    inSection("select", "Brand", "Equipment", "Testmake Roofing"),
    inSection("select", "Applicable Model Code", "Permit", "2021 Example Residential Code"),
  ], JOB_A);
  assert.deepEqual(r.steps.map((s) => s.value), ["Testmake Roofing", "2021 Example Residential Code"]);
  assert.deepEqual(r.withheldEquipment, []);
});

// ── THE REPLAY BINDER (R15) ─────────────────────────────────────────────────────────────────────
const replay = (steps: RecipeStep[], fieldValues: Record<string, string>) => bindRecipeForReplay({
  steps, project: { state: "OR", ahj: "City of Testville", parserSnapshot: {} }, fieldValues, track: "nem", borrowed: null, agency: null,
});
const OLD_RECIPE: RecipeStep[] = [
  inSection("fill", "PV Module Manufacturer and Model", "Equipment", "Testmake Alpha TA-410"),
  inSection("select", "Manufacturer", "Inverter Information", "Testmake Inverters"),
];
check("P4 replay binder: an old recipe's two equipment literals bind to job B's keys, both named", () => {
  const b = replay(OLD_RECIPE, JOB_B);
  assert.equal(b.steps[0].field, "moduleMakeModel");
  assert.equal(b.steps[1].field, "inverterMake");
  assert.equal(b.steps[0].value, undefined);
  assert.equal(b.steps[1].value, undefined);
  assert.equal(b.changes.filter((c) => c.kind === "rebound").length, 2, JSON.stringify(b.changes));
  assert.equal(JOB_B[b.steps[0].field!], "Testmake Beta TB-385");
  assert.equal(JOB_B[b.steps[1].field!], "Testmake Grid");
});
check("R15: \"Model and Manufacturer\" replays model first", () => {
  const b = replay([inSection("fill", "Model and Manufacturer", "PV Module Information", "TA-410 Testmake Alpha")], JOB_B);
  assert.equal(b.steps[0].field, "moduleModelMake");
  assert.equal(JOB_B.moduleModelMake, "TB-385 Testmake Beta");
});
check("R15: a combined SELECT reads <side>Model (the certified-string path)", () => {
  const b = replay([inSection("select", "Inverter Make/Model", "Equipment", "Testmake Inverters TI-7600")], JOB_B);
  assert.equal(b.steps[0].field, "inverterModel");
});
check("R15: no key — an optimizer's recorded answer replays blank, named for a person", () => {
  const b = replay([inSection("fill", "Optimizer Manufacturer and Model", "Equipment", "Testmake Optimizers TO-1")], JOB_B);
  assert.equal(b.steps[0].field, REPLAY_BLANK_FIELD);
  assert.equal(b.steps[0].value, "");
  assert.match(String(b.steps[0].operatorItem), /left blank for a person/);
});
check("R15: side unknown — a literal that already IS this job's part plays; another job's is blanked", () => {
  const mine = replay([inSection("fill", "Manufacturer", "Equipment", "Testmake Grid")], JOB_B);
  assert.equal(mine.steps[0].value, "Testmake Grid");
  assert.equal(mine.steps[0].field, undefined);
  const theirs = replay([inSection("fill", "Manufacturer", "Equipment", "Testmake Inverters")], JOB_B);
  assert.equal(theirs.steps[0].field, REPLAY_BLANK_FIELD);
});
check("E1 replay binder: the brand-named program option replays as recorded, unchanged", () => {
  const b = replay([inSection("select", "Incentive Program", "Programs", "Testmake Beta Battery Program")], JOB_B);
  assert.equal(b.steps[0].value, "Testmake Beta Battery Program");
  assert.equal(b.steps[0].field, undefined);
  assert.equal(b.changes.length, 0);
});
check("E2/E3/E4 replay binder: quantities, the disconnect and other equipment are not R15's", () => {
  const b = replay([
    inSection("fill", "Module Quantity", "Equipment", "10"),
    inSection("fill", "AC Disconnect Make/Model", "Equipment", "Testswitch DS-30"),
    inSection("fill", "EV Charger Make and Model", "Equipment", "Testcharge EC-1"),
  ], JOB_B);
  assert.equal(b.changes.some((c) => /equipment/.test(c.reason) && /make|model/.test(c.reason)), false, JSON.stringify(b.changes));
  assert.equal(b.steps[2].value, "Testcharge EC-1");
});

check("P-LIVE replay binder: the solar box under the inverter QUESTION replays job B's MODULE, never its inverter", () => {
  const b = replay([
    inSection("fill", LIVE_SOLAR_LABEL, LIVE_QUESTION_SECTION, "Testmake Alpha TA-410"),
    inSection("fill", LIVE_SOLAR_LABEL, LIVE_QUESTION_SECTION, "Testmake Alpha TA-410"),
  ], JOB_B);
  for (const s of b.steps) {
    assert.equal(s.field, "moduleMakeModel", JSON.stringify(b.changes));
    assert.equal(JOB_B[s.field!], "Testmake Beta TB-385");
  }
  assert.equal(b.steps.some((s) => /^inverter/.test(String(s.field))), false);
});
check("P-LIVE replay binder: a bare combined box under a question heading is blanked and named, never bound to a side", () => {
  const b = replay([inSection("fill", "Manufacturer and Model", LIVE_QUESTION_SECTION, "Testmake Alpha TA-410")], JOB_B);
  assert.equal(b.steps[0].field, REPLAY_BLANK_FIELD);
  assert.match(String(b.steps[0].operatorItem), /left blank for a person/);
});
check("MUST-EXCLUDE replay binder: portal-vocabulary selects replay as recorded (code lists, a side-less brand list)", () => {
  const b = replay([
    inSection("select", "Applicable Model Code", "Permit", "2021 Example Residential Code"),
    inSection("select", "Model Year", "Equipment", "2024"),
    inSection("select", "Brand", "Equipment", "Testmake Roofing"),
    inSection("select", "Roofing Material Manufacturer", "PV Module Information", "Testmake Shingles"),
  ], JOB_B);
  assert.deepEqual(b.steps.map((s) => s.value), ["2021 Example Residential Code", "2024", "Testmake Roofing", "Testmake Shingles"]);
  assert.equal(b.steps.some((s) => s.field === REPLAY_BLANK_FIELD), false, JSON.stringify(b.changes));
});

// ── THE STAGE GATE ──────────────────────────────────────────────────────────────────────────────
check("P6 stage gate: a bound combined box blank for job C is named \"Module make and model\"", () => {
  const steps = convertLiteralsToBoundFields([P1_LEARNED[0]], JOB_A).steps;
  const gaps = recipeStageGaps(steps, JOB_C, {});
  assert.ok(gaps.some((g) => g.key === "moduleMakeModel" && g.fieldName === "Module make and model"), JSON.stringify(gaps));
});
check("E6 stage gate: a battery combined box on a job without storage is not a gap", () => {
  const steps = convertLiteralsToBoundFields([P1_LEARNED[4]], JOB_A).steps;
  assert.equal(recipeStageGaps(steps, NO_BATTERY_MODEL, {}).some((g) => /battery/i.test(g.key)), false);
});

try { (db as unknown as { close?: () => void }).close?.(); } catch { /* already closed */ }
try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may still hold the file */ }
if (failures) {
  console.error(`\nequipment make/model binding: ${failures} of ${checks} check(s) FAILED`);
  process.exit(1);
}
console.log(`\nequipment make/model binding: all ${checks} checks passed.`);
