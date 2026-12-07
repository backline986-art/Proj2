// THE ONE READING OF AN EQUIPMENT MAKE / MODEL CONTROL, AND THE ONE JOIN (#391) — shared/equipmentParts.
// Asked by the learner, the save binder, the replay binder and the replay adapter, so a label means
// one thing at every door. MUST-PASS and MUST-EXCLUDE rows, invented equipment only.
//
//   npx tsx backend/test/equipmentParts.test.ts
import assert from "node:assert/strict";
import {
  COMBINED_EQUIPMENT_KEYS, decomposeMakeModel, equipmentKeyFor, equipmentMakeModelFields, equipmentPartOf,
  joinMakeModel, literalIsJobsPart, mayBlankUnmatchedEquipmentLiteral, sideOfMakeModelLiteral,
} from "../../shared/src/equipmentParts";
import { isPlaceholderBatteryModel } from "../../shared/src/batteryControls";

let failures = 0;
let checks = 0;
const check = (label: string, fn: () => void): void => {
  checks++;
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (e) { failures++; console.error(`  FAIL - ${label}\n         ${(e as Error).message}`); }
};
const read = (label: string, section = "") => {
  const r = equipmentPartOf(label, section);
  return r ? `${r.side}/${r.part}/${r.order}${r.existing ? "/existing" : ""}` : null;
};

check("MUST-PASS: combined boxes, in the order the label names the parts", () => {
  for (const [label, section, want] of [
    ["PV Module Manufacturer and Model", "Equipment", "module/makeModel/makeFirst"],
    ["Inverter Manufacturer and Model", "Equipment", "inverter/makeModel/makeFirst"],
    ["Battery Make/Model", "Equipment", "battery/makeModel/makeFirst"],
    ["Model and Manufacturer", "PV Module Information", "module/makeModel/modelFirst"],
    ["Solar Panel Brand & Model", "", "module/makeModel/makeFirst"],
    ["Microinverter Mfr / Model", "", "inverter/makeModel/makeFirst"],
    ["Energy Storage Make and Model", "", "battery/makeModel/makeFirst"],
    ["Battery Inverter Model", "", "battery/model/makeFirst"],
  ]) assert.equal(read(label, section), want, `${label} @ ${section}`);
});
check("MUST-PASS: bare parts take the section's side; the label's side wins over the section's", () => {
  assert.equal(read("Manufacturer", "PV Module Information"), "module/make/makeFirst");
  assert.equal(read("Model", "Inverter Information"), "inverter/model/makeFirst");
  assert.equal(read("Model Number", "Inverter Information"), "inverter/model/makeFirst");
  assert.equal(read("Inverter Manufacturer", "PV Module Information"), "inverter/make/makeFirst");
  assert.equal(read("Manufacturer", "Equipment"), "unknown/make/makeFirst");
  assert.equal(read("Manufacturer", "PV System Specification"), "unknown/make/makeFirst", "a PV SYSTEM is not a module");
  assert.equal(read("Optimizer Manufacturer and Model", "Equipment"), "optimizer/makeModel/makeFirst");
});
check("MUST-PASS: the existing system is read as existing", () => {
  assert.equal(read("Existing Battery Make and Model"), "battery/makeModel/makeFirst/existing");
  assert.equal(read("Manufacturer", "Existing Inverter"), "inverter/make/makeFirst/existing");
  assert.equal(read("New Module Model", "Existing System and Additions"), "module/model/makeFirst");
});
check("MUST-EXCLUDE: quantities, ratings, the disconnect, other equipment, programs, taxonomy, questions", () => {
  for (const [label, section] of [
    ["Module Quantity", "Equipment"], ["Number of Inverters", "Equipment"], ["Battery Qty", "Equipment"],
    ["Module Wattage", ""], ["Inverter Rating (kW)", ""], ["Battery Capacity", ""],
    ["AC Disconnect Make/Model", "Equipment"], ["Disconnect Switch Manufacturer", ""], ["Manufacturer", "AC Disconnect"],
    ["Racking Manufacturer", "Inverter Information"], ["Main Panel Manufacturer", ""], ["EV Charger Make and Model", ""],
    ["Model", "EV Charger Information"], ["Generator Make", ""], ["Meter Manufacturer", ""],
    ["Incentive Program", ""], ["Battery Program Manufacturer", ""], ["Inverter Model Type", ""], ["Inverter Type", ""],
    ["Is the inverter model listed on the CEC list?", ""], ["Inverter", ""], ["Please select...", "PV System"],
    ["PV Module", "Equipment"],
  ]) assert.equal(read(label, section), null, `${label} @ ${section}`);
});
// Review of PR #662: the live #391 page's solar box sits under a QUESTION about inverters. The label's
// "Solar" is the module; a question heading lends no side; a label with another subject is not ours.
const LIVE_SOLAR_LABEL = "Solar (or Wind Turbine) Manufacturer and Model";
const LIVE_QUESTION_SECTION = "Is the system using UL 1741 rated inverters?";
check("P-LIVE: the solar box under the inverter QUESTION is the module's, never the inverter's", () => {
  assert.equal(read(LIVE_SOLAR_LABEL, LIVE_QUESTION_SECTION), "module/makeModel/makeFirst");
  assert.equal(equipmentPartOf(LIVE_SOLAR_LABEL, LIVE_QUESTION_SECTION)!.sideFrom, "label");
  assert.equal(read("Solar Manufacturer", "Equipment"), "module/make/makeFirst");
  assert.equal(read("Solar Inverter Manufacturer", ""), "inverter/make/makeFirst", "a solar inverter is the inverter");
  assert.equal(read("Solar Battery Make and Model", ""), "battery/makeModel/makeFirst", "a solar battery is the battery");
});
check("P-LIVE: a question heading lends NO side; a plain heading still does (sideFrom says which)", () => {
  assert.equal(read("Manufacturer and Model", LIVE_QUESTION_SECTION), "unknown/makeModel/makeFirst");
  assert.equal(equipmentPartOf("Manufacturer and Model", LIVE_QUESTION_SECTION)!.sideFrom, "none");
  assert.equal(read("Model", "Does the inverter have a battery port"), "unknown/model/makeFirst");
  assert.equal(read("Manufacturer and Model", "Inverter Information"), "inverter/makeModel/makeFirst");
  assert.equal(equipmentPartOf("Manufacturer and Model", "Inverter Information")!.sideFrom, "section");
  assert.equal(read("Manufacturer Name", "Inverter Information"), "inverter/make/makeFirst", "a bare label's filler words keep it bare");
  assert.equal(read("Equipment Make and Model", "PV Module Information"), "module/makeModel/makeFirst");
  assert.equal(read("Array 1 Model", "PV Module Information"), "module/model/makeFirst", "a repeater row's number keeps it bare");
  assert.equal(read("Model Number1", "Inverter Information"), "inverter/model/makeFirst");
});
check("MUST-EXCLUDE: other subjects, code / year / edition lists, \"make\" as a verb, solar systems", () => {
  for (const [label, section] of [
    ["Applicable Model Code", "Permit"], ["Model Energy Code", "Inverter Information"], ["Model Year", "Equipment"],
    ["Make a selection", "PV Module Information"], ["Roofing Material Manufacturer", "PV Module Information"],
    ["Truss Manufacturer", "Inverter Information"], ["Water Heater Model", "Equipment"],
    ["Wind Turbine Manufacturer", "Equipment"], ["Solar System Manufacturer", "Equipment"],
    ["Solar Installer Make", ""], ["Inverter Code Edition", ""],
  ]) assert.equal(read(label, section), null, `${label} @ ${section}`);
});
check("mayBlankUnmatchedEquipmentLiteral: never a select with no side; a fill, or a select with a side", () => {
  assert.equal(mayBlankUnmatchedEquipmentLiteral(equipmentPartOf("Brand", "Equipment")!, "select"), false);
  assert.equal(mayBlankUnmatchedEquipmentLiteral(equipmentPartOf("Manufacturer", LIVE_QUESTION_SECTION)!, "select"), false);
  assert.equal(mayBlankUnmatchedEquipmentLiteral(equipmentPartOf("Manufacturer", "Equipment")!, "fill"), true);
  assert.equal(mayBlankUnmatchedEquipmentLiteral(equipmentPartOf("Inverter Manufacturer")!, "select"), true);
  assert.equal(mayBlankUnmatchedEquipmentLiteral(equipmentPartOf("Manufacturer", "Inverter Information")!, "select"), true);
});
check("keys: separate parts, combined by order, the existing system's own, none for an optimizer", () => {
  const k = (label: string, section = "") => equipmentKeyFor(equipmentPartOf(label, section)!);
  assert.equal(k("Manufacturer", "PV Module Information"), "moduleMake");
  assert.equal(k("Model", "Inverter Information"), "inverterModel");
  assert.equal(k("Battery Make/Model"), "batteryMakeModel");
  assert.equal(k("Model and Manufacturer", "PV Module Information"), "moduleModelMake");
  assert.equal(k("Existing Battery Make and Model"), "existingBatteryMakeModel");
  assert.equal(k("Manufacturer", "Existing Module"), "existingModuleMake");
  assert.equal(k("Existing Module Manufacturer and Model"), null);
  assert.equal(k("Optimizer Manufacturer and Model"), null);
  assert.equal(k("Manufacturer", "Equipment"), null);
});
check("join: one space, in order; \"\" unless BOTH parts", () => {
  assert.equal(joinMakeModel("Testmake Alpha", "TA-410"), "Testmake Alpha TA-410");
  assert.equal(joinMakeModel("Testmake Alpha", "TA-410", "modelFirst"), "TA-410 Testmake Alpha");
  assert.equal(joinMakeModel("Testmake Alpha", ""), "");
  assert.equal(joinMakeModel("", "TA-410"), "");
  const f = equipmentMakeModelFields({ moduleMake: "Testmake Alpha", moduleModel: "TA-410", batteryMake: "Testmake Store", batteryModel: "None" }, isPlaceholderBatteryModel);
  assert.deepEqual(Object.keys(f).sort(), [...COMBINED_EQUIPMENT_KEYS].sort());
  assert.equal(f.moduleMakeModel, "Testmake Alpha TA-410");
  assert.equal(f.batteryMakeModel, "", "a placeholder battery model is no battery");
  assert.equal(f.inverterMakeModel, "");
});
check("decompose: every joiner, either order, case and spacing ignored; a near miss is not the pair", () => {
  for (const lit of ["Testmake Alpha TA-410", "testmake alpha  ta-410", "Testmake Alpha - TA-410", "Testmake Alpha / TA-410", "Testmake Alpha, TA-410", "Testmake Alpha: TA-410"]) {
    assert.equal(decomposeMakeModel(lit, "Testmake Alpha", "TA-410"), "makeFirst", lit);
  }
  assert.equal(decomposeMakeModel("TA-410 Testmake Alpha", "Testmake Alpha", "TA-410"), "modelFirst");
  assert.equal(decomposeMakeModel("Testmake Alpha TA-41", "Testmake Alpha", "TA-410"), null);
  assert.equal(decomposeMakeModel("Testmake Alpha", "Testmake Alpha", "TA-410"), null);
  assert.equal(decomposeMakeModel("Testmake Beta Battery Program", "Testmake Beta", "TB-385"), null);
});
check("sideOfMakeModelLiteral: exactly one side, else null", () => {
  const parts = { moduleMake: "Testmake Alpha", moduleModel: "TA-410", inverterMake: "Testmake Inverters", inverterModel: "TI-7600" };
  assert.deepEqual(sideOfMakeModelLiteral("Testmake Inverters TI-7600", parts), { side: "inverter", order: "makeFirst" });
  assert.equal(sideOfMakeModelLiteral("Testmake Alpha", parts), null);
});
check("literalIsJobsPart: this job's make, model, certified model or pair; never another job's", () => {
  const values = { inverterMake: "Testmake Inverters", inverterModel: "TI-7600", inverterModelCertified: "TI-7600 [240V]" };
  const make = equipmentPartOf("Inverter Manufacturer")!;
  const model = equipmentPartOf("Inverter Model")!;
  assert.equal(literalIsJobsPart("testmake  inverters", make, values), true);
  assert.equal(literalIsJobsPart("Testmake Grid", make, values), false);
  assert.equal(literalIsJobsPart("TI-7600 [240V]", model, values), true);
  assert.equal(literalIsJobsPart("Testmake Inverters TI-7600", equipmentPartOf("Inverter Make and Model")!, values), true);
  assert.equal(literalIsJobsPart("Testmake Inverters", equipmentPartOf("Existing Inverter Manufacturer")!, values), false, "the new inverter is never the existing one");
});

if (failures) {
  console.error(`\nequipmentParts: ${failures} of ${checks} check(s) FAILED`);
  process.exit(1);
}
console.log(`\nequipmentParts: all ${checks} checks passed.`);
