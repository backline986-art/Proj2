// AN EQUIPMENT MAKE / MODEL LITERAL IS ANOTHER JOB'S EQUIPMENT (#391) — THE REPLAY ADAPTER'S HALF.
//
//   P7  Defence in depth: an unbound select literal "Testmake Inverters" under "Inverter Manufacturer",
//       on a path that skipped the backend binder, resolves to "" on job B (named in agingNotes) and
//       plays on a job whose inverter make IS "Testmake Inverters". A select is no exception.
//   P8  Repeater: on array pass 2 with a different module, moduleMakeModel composes array 2's own
//       make and model (never half of one).
// Invented equipment only.
//
//   npx tsx portal-bot/src/adapters/equipmentMakeModel.test.ts
import assert from "node:assert/strict";
import type { RecipeStep } from "../../../shared/src/types";
import { RecipeAdapter } from "./recipeAdapter";

let failures = 0;
let checks = 0;
const check = (label: string, fn: () => void): void => {
  checks++;
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (e) { failures++; console.error(`  FAIL - ${label}\n         ${(e as Error).message}`); }
};

type Replay = { resolveValue(s: RecipeStep): string; agingNotes: string[]; arrayPass: number };
const replayWith = (fieldValues: Record<string, string>, arrayPass = 1): Replay => {
  const a = Object.create(RecipeAdapter.prototype) as Record<string, unknown>;
  a.fieldValues = fieldValues;
  a.recipe = { steps: [] };
  a.agingNotes = [];
  a.reviewHandoffNotes = [];
  a.inventedBindings = new Set<string>();
  a.withheldLiteralLabels = [];
  a.arrayPass = arrayPass;
  a.rowQtyOverride = new Map<number, number>();
  return a as unknown as Replay;
};
const JOB_B = { inverterMake: "Testmake Grid", inverterModel: "TG-5000", moduleMake: "Testmake Beta", moduleModel: "TB-385", inverterMakeModel: "Testmake Grid TG-5000" };
const JOB_SAME_INVERTER = { ...JOB_B, inverterMake: "Testmake Inverters", inverterModel: "TI-7600" };
const select = (label: string, value: string, section = ""): RecipeStep =>
  ({ action: "select", phase: "fill", note: label, selector: { label }, value, ...(section ? { fingerprint: { section } } : {}) } as RecipeStep);
const fill = (label: string, value: string, section = ""): RecipeStep =>
  ({ action: "fill", phase: "fill", note: label, selector: { label }, value, ...(section ? { fingerprint: { section } } : {}) } as RecipeStep);

check("P7: an unbound \"Inverter Manufacturer\" select literal from another job resolves to \"\" and is named", () => {
  const r = replayWith(JOB_B);
  assert.equal(r.resolveValue(select("Inverter Manufacturer", "Testmake Inverters")), "");
  assert.ok(r.agingNotes.some((n) => /Inverter Manufacturer/.test(n) && /not this job's/.test(n)), JSON.stringify(r.agingNotes));
});
check("P7: it plays on a job whose inverter make IS that make (case and spacing ignored)", () => {
  assert.equal(replayWith(JOB_SAME_INVERTER).resolveValue(select("Inverter Manufacturer", "Testmake Inverters")), "Testmake Inverters");
  assert.equal(replayWith(JOB_SAME_INVERTER).resolveValue(select("Inverter Manufacturer", "testmake  INVERTERS")), "testmake  INVERTERS");
});
check("P7: the same for a bare \"Manufacturer\" under the inverter section, and a combined fill", () => {
  assert.equal(replayWith(JOB_B).resolveValue(select("Manufacturer", "Testmake Inverters", "Inverter Information")), "");
  assert.equal(replayWith(JOB_B).resolveValue(fill("PV Module Manufacturer and Model", "Testmake Alpha TA-410", "Equipment")), "");
  assert.equal(replayWith(JOB_B).resolveValue(fill("PV Module Manufacturer and Model", "Testmake Beta TB-385", "Equipment")), "Testmake Beta TB-385");
});
check("P7: an invented key on an equipment control does not replay another job's literal either", () => {
  const step = { ...select("Inverter Manufacturer", "Testmake Inverters"), field: "inverterBrandName" } as RecipeStep;
  assert.equal(replayWith(JOB_B).resolveValue(step), "");
});
check("MUST-EXCLUDE: a brand-named program option and a quantity replay as recorded", () => {
  assert.equal(replayWith(JOB_B).resolveValue(select("Incentive Program", "Testmake Beta Battery Program")), "Testmake Beta Battery Program");
  assert.equal(replayWith(JOB_B).resolveValue(select("Inverter Type", "Microinverter")), "Microinverter");
});

// Review of PR #662: the live #391 page's solar box sits under a QUESTION about inverters.
const LIVE_SOLAR_LABEL = "Solar (or Wind Turbine) Manufacturer and Model";
const LIVE_QUESTION_SECTION = "Is the system using UL 1741 rated inverters?";
check("P-LIVE: the solar box never plays the job's INVERTER pair; it plays only the job's module pair", () => {
  assert.equal(replayWith(JOB_B).resolveValue(fill(LIVE_SOLAR_LABEL, "Testmake Grid TG-5000", LIVE_QUESTION_SECTION)), "", "the inverter's pair in the module's box");
  assert.equal(replayWith(JOB_B).resolveValue(fill(LIVE_SOLAR_LABEL, "Testmake Alpha TA-410", LIVE_QUESTION_SECTION)), "", "another job's module");
  assert.equal(replayWith(JOB_B).resolveValue(fill(LIVE_SOLAR_LABEL, "Testmake Beta TB-385", LIVE_QUESTION_SECTION)), "Testmake Beta TB-385");
});
check("MUST-EXCLUDE: portal-vocabulary selects with no side replay as recorded", () => {
  assert.equal(replayWith(JOB_B).resolveValue(select("Applicable Model Code", "2021 Example Residential Code", "Permit")), "2021 Example Residential Code");
  assert.equal(replayWith(JOB_B).resolveValue(select("Brand", "Testmake Roofing", "Equipment")), "Testmake Roofing");
  assert.equal(replayWith(JOB_B).resolveValue(select("Make a selection", "Option A", "PV Module Information")), "Option A");
  // MUST-PASS beside it: a side-less FILL holding another job's make is still blanked.
  assert.equal(replayWith(JOB_B).resolveValue(fill("Manufacturer", "Testmake Inverters", "Equipment")), "");
});

const ARRAYS = {
  moduleMake: "Testmake Alpha", moduleModel: "TA-410", moduleMakeModel: "Testmake Alpha TA-410", moduleModelMake: "TA-410 Testmake Alpha",
  array1ModuleManufacturer: "Testmake Alpha", array1ModuleModel: "TA-410",
  array2ModuleManufacturer: "Testmake Beta", array2ModuleModel: "TB-385",
};
const bound = (field: string): RecipeStep => ({ action: "fill", phase: "fill", note: "PV Module Manufacturer and Model", selector: { label: "PV Module Manufacturer and Model" }, field } as RecipeStep);
check("P8: array pass 2 with a different module composes array 2's own make and model, in the key's order", () => {
  assert.equal(replayWith(ARRAYS, 2).resolveValue(bound("moduleMakeModel")), "Testmake Beta TB-385");
  assert.equal(replayWith(ARRAYS, 2).resolveValue(bound("moduleModelMake")), "TB-385 Testmake Beta");
  assert.equal(replayWith(ARRAYS, 1).resolveValue(bound("moduleMakeModel")), "Testmake Alpha TA-410", "pass 1 is array 1");
});
check("P8: array 2 with only a make never types half — the job's combined value plays", () => {
  const half = { ...ARRAYS, array2ModuleModel: "" };
  assert.equal(replayWith(half, 2).resolveValue(bound("moduleMakeModel")), "Testmake Alpha TA-410");
});

if (failures) {
  console.error(`\nequipment make/model (replay): ${failures} of ${checks} check(s) FAILED`);
  process.exit(1);
}
console.log(`\nequipment make/model (replay): all ${checks} checks passed.`);
