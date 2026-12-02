// THE LEARN'S YES/NO PRESENCE QUESTIONS, ITS SCHEMATIC SLOT AND ITS ID SELECTORS — the pure readings.
//
// Live (a utility PowerClerk program's "System Information" step, 2026-11-30): the learn left a
// battery question and a back-up generator question unanswered (both "No" clicks went to a label "No"
// whose #id fallback was not valid CSS), left the REQUIRED "System Schematic" slot empty while the job
// held a split one-line, and reported no required field blank. The page-level proof is the DOM smoke
// learnRadioHoldSchematic.dom.smoke.ts; this pins the pure pieces it stands on:
//
//   1. generatorStatus: yes only from an explicit flag or a generator on file; no only from an
//      explicit flag; free text (plan set, notes, a utility's checklist) is "unknown", never "no".
//   2. GENERATOR_PRESENCE_QUESTION reads a back-up / standby generator question, never the solar
//      system's own "customer generator" / "generating facility" wording.
//   3. A "System Schematic" slot is the one-line on both tables (the learner's UPLOAD_LABEL_PATTERNS
//      and the backend's requirementSlots), and a site-plan slot stays a site plan.
//   4. idCss / usableCss: an id that starts with a digit is addressed as [id="…"], never `#1…`.
//
// KILL: drop the schematic alternative from shared SLD_SLOT_LABEL → check 3 fails; put back a bare
// `\bschematics?\b` there → the MUST-EXCLUDE schematic checks fail; make
// generatorStatus return "no" on silence → check 1 fails; make idCss return `#${id}` → check 4 fails;
// drop the tail allowlist (the `...)*$` line) from SLD_SLOT_LABEL → the trade-AFTER checks fail.
// Run: npx tsx portal-bot/src/learnPresenceSchematicRequired.test.ts
import assert from "node:assert/strict";
import { generatorStatus, GENERATOR_PRESENCE_QUESTION, parseHasGenerator, generatorFieldValue, readsAsGeneratorPresenceQuestion } from "../../shared/src/generatorStatus";
import { idCss, usableCss } from "../../shared/src/recipeSelector";
import { UPLOAD_LABEL_PATTERNS } from "./adapters/autoLearnAdapter";
import { requirementSlots } from "../../backend/src/requirementSlots";
import { RecipeAdapter } from "./adapters/recipeAdapter";
import type { RecipeStep } from "../../shared/src/types";

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (e) { failures++; console.error(`  FAIL - ${label}\n         ${(e as Error).message}`); }
};

console.log("[1] generatorStatus: the job's answer, or unknown");
check("an explicit flag reads yes / no", () => {
  assert.equal(generatorStatus({ hasGenerator: "Yes" }), "yes");
  assert.equal(generatorStatus({ hasBackupGenerator: "No" }), "no");
  assert.equal(generatorStatus({ generator: "none" }), "no");
});
check("a generator on file (its model / size) reads yes", () => {
  assert.equal(generatorStatus({ generatorModel: "ZZ-STANDBY-22" }), "yes");
  assert.equal(generatorStatus({ generatorKw: "22" }), "yes");
});
check("FREE TEXT NEVER ANSWERS NO (PR #395 review blocker 1): prose is unknown, wherever it sits", () => {
  // The reviewer's three: a plan set WITH a standby generator, the PV's own "no backup power", and a
  // utility checklist's wording. Each read "no" while the free-text scan existed.
  assert.equal(generatorStatus({ planSetExtractedText: "ELECTRICAL NOTES: (E) 22KW STANDBY GENERATOR WITH ATS ON EXTERIOR WALL. NO GENERATOR CONNECTION TO PV SYSTEM PERMITTED." }), "unknown");
  assert.equal(generatorStatus({ planSetExtractedText: "GRID-TIED PV SYSTEM WITHOUT STORAGE. THIS SYSTEM PROVIDES NO BACKUP POWER DURING A UTILITY OUTAGE." }), "unknown");
  assert.equal(generatorStatus({ utilityDownloadChecklistText: "Section 4: Applicants with no backup generator may skip this section." }), "unknown");
  // Even a sentence that does say "none" is not a structured fact: a person or the intake sets the flag.
  assert.equal(generatorStatus({ notes: "EXISTING 200A SERVICE. NO BACKUP GENERATOR ON SITE." }), "unknown");
  assert.equal(generatorStatus({ notes: "Generator: None" }), "unknown");
  assert.equal(generatorStatus({ sheetNotes: ["PV GENERATOR OUTPUT CIRCUIT", "NO BACKUP GENERATOR"] }), "unknown");
  // Prose inside a flag key is not a flag either (neither a clean yes nor a clean no).
  assert.equal(generatorStatus({ generator: "No generator on site" }), "unknown");
  assert.equal(generatorStatus({ backupGenerator: "see sheet E-1" }), "unknown");
  // A zero size is no generator on file, not a generator.
  assert.equal(generatorStatus({ generatorKw: "0.0" }), "unknown");
});
check("SILENCE IS UNKNOWN, never no", () => {
  assert.equal(generatorStatus({}), "unknown");
  assert.equal(generatorStatus(null), "unknown");
  assert.equal(generatorStatus({ notes: "Show any back-up generator on the one-line diagram." }), "unknown");
  assert.equal(generatorStatus({ hasBattery: "No" }), "unknown");
});
check("the tri-state carries through the field value and its parse", () => {
  assert.equal(parseHasGenerator(generatorFieldValue("yes")), true);
  assert.equal(parseHasGenerator(generatorFieldValue("no")), false);
  assert.equal(parseHasGenerator(generatorFieldValue("unknown")), undefined);
});

console.log("[2] GENERATOR_PRESENCE_QUESTION");
check("reads back-up / standby generator questions", () => {
  for (const q of ["Is there a back-up generator?", "Is there any standby generator on site?", "Is a standby generator installed?", "Does the home have a backup generator?", "Back-up generator *"]) {
    assert.ok(GENERATOR_PRESENCE_QUESTION.test(q), q);
  }
});
check("never the solar system's own generator wording", () => {
  for (const q of ["Customer generator name", "Is the customer-generator facility new?", "Method of Generation", "Generating facility capacity (kW)", "Is there a battery backup system?"]) {
    assert.ok(!GENERATOR_PRESENCE_QUESTION.test(q), q);
  }
});
// PR #395 re-check Q1: the common wordings the first regex missed, and the ones it must keep out.
const GEN_MUST_PASS = [
  "Do you have a back-up generator?", "Do you have a standby generator on site?", "Back-up generator (Y/N)", "Generator on site?",
  "Is a generator installed at this location?", "Does the customer have a backup generator?", "Is there an existing generator?",
  "Is there a stand-by generator?", "Portable generator on the premises? *", "Generator present (Yes/No)",
  "Is there a back-up generator? If yes, provide its size in kW.", "Do you own a whole-home generator?",
];
const GEN_MUST_EXCLUDE = [
  "Generator size (kW)", "Back-up generator size (kW)", "Standby generator manufacturer", "Generator make", "Generator model",
  "Generator fuel type", "Backup generator kW rating", "Is there a generator disconnect within 10 feet?", "Generator type",
  "Generator owner", "Is the generator connected to the PV system?", "Generator interconnection agreement on file?",
  "How many generators are on site?", "PV generator output circuit", "Is there a battery backup system or generator?",
  // A generator PRESUPPOSED ("the generator" + a predicate) or a heading that only names one - on an
  // interconnection form "the generator" is often the PV system itself.
  "Generator Information", "Generator Details", "Generator", "Generator?", "Is the generator UL 1741 certified?",
  "Is the generator inverter-based?", "Does the generator have anti-islanding protection?",
  "Will the generator be owned by the customer?", "Is the generator part of this application?",
];
check("MUST-PASS: the presence question in the wordings portals use", () => {
  for (const q of GEN_MUST_PASS) assert.ok(readsAsGeneratorPresenceQuestion(q), q);
});
check("MUST-EXCLUDE: a generator's details, a presupposed 'the generator', a heading naming one - not presence", () => {
  for (const q of GEN_MUST_EXCLUDE) assert.ok(!readsAsGeneratorPresenceQuestion(q), q);
});
// PR #395 re-check 2: an adjective that INTRODUCES a generator ("a standby generator") does not when the
// generator is already named ("the / your / this standby generator", "the customer's back-up generator").
const GEN_ADJECTIVES = ["back-up", "backup", "standby", "stand-by", "emergency", "portable", "permanent", "existing", "whole-home"];
const GEN_PRESUPPOSING = [
  "Will {D} {A} generator be removed?", "Will {D} {A} generator be interlocked?", "Is {D} {A} generator required by code?",
  "Will {D} {A} generator be owned by the customer?", "Is {D} {A} generator part of this application?",
];
check("MUST-EXCLUDE: a generator already named ('the / your / this <adjective> generator', a possessive) - not presence", () => {
  for (const d of ["the", "your", "this", "that", "the customer's"]) {
    for (const a of GEN_ADJECTIVES) {
      for (const t of GEN_PRESUPPOSING) {
        const q = t.replace("{D}", d).replace("{A}", a);
        assert.ok(!readsAsGeneratorPresenceQuestion(q), q);
      }
    }
  }
  assert.ok(!readsAsGeneratorPresenceQuestion("Is a standby generator interlocked with the main panel?"), "interlock is a connection detail");
});
check("MUST-PASS: 'the' elsewhere in a presence question does not exclude it", () => {
  for (const q of ["Does the home have a back-up generator?", "Does your home have a standby generator?",
    "Is there a standby generator at the customer's home?", "Is there an emergency generator on the property?",
    "Does the customer have a portable generator on the premises?"]) {
    assert.ok(readsAsGeneratorPresenceQuestion(q), q);
  }
});
check("a truncated caption still reads", () => {
  // A caption cut short with an ellipsis still reads.
  assert.ok(readsAsGeneratorPresenceQuestion("Is there a back-up generator on the prem\u2026"));
});

console.log("[3] a schematic slot is the one-line, on both tables");
const learnerType = (label: string): string | undefined => UPLOAD_LABEL_PATTERNS.find(({ re }) => re.test(label))?.docType;
check("learner: System Schematic / Wiring Schematic / Line Diagram → sld", () => {
  for (const l of ["System Schematic", "PV System Schematic", "Electrical Schematic", "Wiring Schematic", "Electrical Line Diagram", "Single-Line Diagram", "One Line"]) assert.equal(learnerType(l), "sld", l);
});
check("learner: Site Plan diagram stays the site plan", () => assert.equal(learnerType("Site Plan diagram"), "site_plan"));
check("backend requirementSlots: System Schematic → sld", () => assert.deepEqual(requirementSlots("System Schematic"), ["sld"]));
// PR #395 review blocker 2: a bare \bschematics?\b took every schematic. Only electrical wording is
// the one-line; a schematic that names a site / layout / mount / rack / attachment keeps the row it
// had on origin/main (or none: left for a person).
check("MUST-EXCLUDE: a non-electrical schematic keeps its origin/main row (learner)", () => {
  const want: Record<string, string | undefined> = {
    "Schematic Site Plan": "site_plan",
    "Site Plan Schematic": "site_plan",
    "Mounting Schematic": "structural",
    "Racking Attachment Schematic": undefined,
    "Array Layout Schematic": undefined,
    "Schematic": undefined,
    "Site Plan diagram": "site_plan",
  };
  for (const [l, t] of Object.entries(want)) assert.equal(learnerType(l), t, l);
});
check("ONE ANSWER: the learner and the backend agree on whether a label is the one-line", () => {
  const corpus = ["System Schematic", "PV System Schematic", "Electrical Schematic", "Wiring Schematic", "Schematic Site Plan",
    "Site Plan Schematic", "Mounting Schematic", "Racking Attachment Schematic", "Array Layout Schematic", "Schematic",
    "Site Plan diagram", "Single-Line Diagram", "One Line", "Electrical Line Diagram", "Three-line diagram", "SLD", "Riser diagram"];
  for (const l of corpus) assert.equal(requirementSlots(l).includes("sld"), learnerType(l) === "sld", l);
  assert.deepEqual(requirementSlots("Site Plan Schematic"), ["site_plan"]);
});
// PR #395 re-check Q2: "system schematic" is the one-line only with an ELECTRICAL qualifier (or none).
// The trades below each have a "System Schematic" of their own; the held-out ones (mechanical,
// elevator, security, pool) were not in the review's list - an allowlist must catch them too.
const SLD_MUST_PASS = ["System Schematic", "PV System Schematic", "Solar System Schematic", "Solar PV System Schematic",
  "Photovoltaic System Schematic", "Electrical System Schematic", "Electric System Schematic", "Wiring Schematic",
  "PV Wiring Schematic", "Electrical Schematic", "Electric Schematic", "PV Schematic", "1. System Schematic *", "Upload System Schematic"];
const OTHER_TRADES = ["Fire Sprinkler", "Plumbing", "HVAC", "Fire Alarm", "Solar Thermal", "Drainage", "Roof Drain", "Gas Piping", "Septic",
  "Irrigation", "Water Heater", "Framing", "Roof", "Structural", "Grounding", "Ventilation", "Mechanical", "Elevator", "Security", "Pool"];
check("MUST-PASS: an electrical / unqualified system schematic is the one-line, on both tables", () => {
  for (const l of SLD_MUST_PASS) {
    assert.equal(learnerType(l), "sld", `learner: ${l}`);
    assert.ok(requirementSlots(l).includes("sld"), `backend: ${l}`);
  }
});
check("MUST-EXCLUDE: another trade's 'System Schematic' is never the one-line, on either table", () => {
  for (const t of OTHER_TRADES) {
    const l = `${t} System Schematic`;
    assert.notEqual(learnerType(l), "sld", `learner: ${l}`);
    assert.ok(!requirementSlots(l).includes("sld"), `backend: ${l}`);
    assert.ok(!requirementSlots(`${t} Wiring Schematic`).includes("sld") && learnerType(`${t} Wiring Schematic`) !== "sld", `${t} Wiring Schematic`);
  }
});
check("MUST-EXCLUDE: the rows origin/main gave stand (structural / inverter spec / none)", () => {
  assert.equal(learnerType("Roof Framing System Schematic"), "structural");
  assert.equal(learnerType("Inverter System Schematic"), "inverter_spec");
  assert.equal(learnerType("Fire Sprinkler System Schematic"), undefined);
  assert.equal(learnerType("Mechanical System Schematic"), undefined);
});
// PR #395 re-check 2 (R1): a trade word AFTER the phrase names the slot just as one before it does.
// The allowlist guards both sides; a label that goes on past the phrase with any other word is not
// the one-line here, and roof framing keeps origin/main's structural row.
const SLD_TAIL_MUST_PASS = ["System Schematic *", "System Schematic (PV)", "System Schematic - Solar", "PV Schematic - Required",
  "System Schematic (required)", "Wiring Schematic:", "System Schematics", "System Schematic (PDF)", "Electrical System Schematic 2"];
check("MUST-PASS: a schematic followed only by punctuation, an electrical qualifier or filler is the one-line, on both tables", () => {
  for (const l of SLD_TAIL_MUST_PASS) {
    assert.equal(learnerType(l), "sld", `learner: ${l}`);
    assert.ok(requirementSlots(l).includes("sld"), `backend: ${l}`);
  }
});
check("MUST-EXCLUDE: a trade / structural word AFTER 'system / wiring schematic' is never the one-line, on either table", () => {
  const seps = [" - ", " (", " / ", ", ", " and ", " for "];
  for (const t of OTHER_TRADES) for (const s of seps) for (const head of ["System Schematic", "Wiring Schematic", "PV Schematic"]) {
    const l = `${head}${s}${t}${s === " (" ? ")" : ""}`;
    assert.notEqual(learnerType(l), "sld", `learner: ${l}`);
    assert.ok(!requirementSlots(l).includes("sld"), `backend: ${l}`);
  }
  for (const l of ["Wiring Schematic for EV Charger", "System Schematic (Battery Storage)", "System Schematics for Mechanical"]) {
    assert.notEqual(learnerType(l), "sld", `learner: ${l}`);
    assert.ok(!requirementSlots(l).includes("sld"), `backend: ${l}`);
  }
});
check("MUST-EXCLUDE, QUICKLY: a long separator run before a trade word fails in linear time (no catastrophic backtracking)", () => {
  for (const pad of [" ", ".", " -", "\t\n ", " - pv", "1"]) {
    const l = `System Schematic${pad.repeat(60)}Plumbing`;
    const t0 = Date.now();
    assert.notEqual(learnerType(l), "sld", `learner: ${JSON.stringify(pad)}`);
    assert.ok(!requirementSlots(l).includes("sld"), `backend: ${JSON.stringify(pad)}`);
    assert.ok(Date.now() - t0 < 250, `took ${Date.now() - t0} ms on ${JSON.stringify(pad)} x60`);
  }
  assert.equal(learnerType(`System Schematic${" -".repeat(60)}`), "sld");
});
check("MUST-EXCLUDE: roof framing after the phrase keeps origin/main's structural row (learner)", () => {
  for (const l of ["System Schematic / Roof Framing Plan", "System Schematic and Roof Framing", "System Schematic, Roof Framing"]) assert.equal(learnerType(l), "structural", l);
});

console.log("[4] an id that is not a CSS identifier is never `#id`");
check("idCss", () => {
  assert.equal(idCss("SitePlanInput"), "#SitePlanInput");
  assert.equal(idCss("7bInput_2"), '[id="7bInput_2"]');
  assert.equal(idCss('a"b'), '[id="a\\"b"]');
});
check("usableCss rewrites only a bare digit-first #id", () => {
  assert.equal(usableCss("#7bInput_2"), '[id="7bInput_2"]');
  assert.equal(usableCss("#ok_id"), "#ok_id");
  assert.equal(usableCss("form #7b"), "form #7b");
  assert.equal(usableCss('[name="x"]'), '[name="x"]');
});

console.log("[5] replay: a generator answer bound to hasGenerator is ticked only when it is this job's");
type Replay = { batteryRadioConflict(s: RecipeStep): string | null };
const replayWith = (fieldValues: Record<string, string>): Replay => {
  const a = Object.create(RecipeAdapter.prototype) as Record<string, unknown>;
  a.fieldValues = fieldValues;
  a.recipe = { steps: [] };
  return a as unknown as Replay;
};
const GEN_Q = "Is there any standby generator on site?";
const genStep = (label: string): RecipeStep =>
  ({ action: "check", phase: "fill", field: "hasGenerator", note: label, selector: { label }, fingerprint: { section: GEN_Q } } as RecipeStep);
check("a job with no generator: the recorded No is ticked", () => assert.equal(replayWith({ hasGenerator: "No" }).batteryRadioConflict(genStep("No")), null));
check("a job WITH a generator: the learn job's No is left for a person, named", () => {
  assert.match(String(replayWith({ hasGenerator: "Yes" }).batteryRadioConflict(genStep("No"))), /^left "Is there any standby generator on site\?" for a person .* has a back-up generator$/);
});
check("a job silent about one: the recorded answer is NEVER replayed (no guessed No)", () => {
  assert.match(String(replayWith({ hasGenerator: "" }).batteryRadioConflict(genStep("No"))), /does not say whether it has a back-up generator$/);
});
// PR #395 re-check Q1: a recipe recorded with the generator answer UNBOUND (before the learner bound
// it, or a caption its reading missed) is the same answer: ticked only when it is this job's.
const unboundGen = (section: string, label = "No"): RecipeStep =>
  ({ action: "check", phase: "fill", note: label, selector: { label }, fingerprint: { section } } as RecipeStep);
for (const section of ["Is there a back-up generator?", "Do you have a back-up generator? *", "Generator on site?", "Back-up generator (Y/N)", "Do you have a standby generator on the prem\u2026"]) {
  check(`unbound "${section}" No: never replayed onto a job WITH a generator, or one silent about it`, () => {
    assert.match(String(replayWith({ hasGenerator: "Yes" }).batteryRadioConflict(unboundGen(section))), /has a back-up generator$/);
    assert.match(String(replayWith({ hasGenerator: "" }).batteryRadioConflict(unboundGen(section))), /does not say whether it has a back-up generator$/);
    assert.equal(replayWith({ hasGenerator: "No" }).batteryRadioConflict(unboundGen(section)), null);
  });
}
check("an unbound generator select 'No' is the same answer (left on a silent job)", () => {
  const sel = { action: "select", phase: "fill", value: "No", note: "Back-up generator?", selector: { label: "Back-up generator?" } } as RecipeStep;
  assert.match(String(replayWith({ hasGenerator: "" }).batteryRadioConflict(sel)), /does not say whether/);
  assert.equal(replayWith({ hasGenerator: "No" }).batteryRadioConflict(sel), null);
});
check("MUST-EXCLUDE: an unbound No on a generator DETAIL question is not the presence answer", () => {
  for (const section of ["Is the generator connected to the PV system?", "Is there a generator disconnect within 10 feet?",
    "Generator Information", "Is the generator UL 1741 certified?", "Will the generator be owned by the customer?"]) {
    assert.equal(replayWith({ hasGenerator: "" }).batteryRadioConflict(unboundGen(section)), null, section);
  }
});
check("MUST-EXCLUDE: an unbound No on another question is not touched by the generator rule", () => {
  const other = { action: "check", phase: "fill", note: "No", selector: { label: "No" }, fingerprint: { section: "Have you submitted a pre-application?" } } as RecipeStep;
  assert.equal(replayWith({ hasGenerator: "Yes" }).batteryRadioConflict(other), null);
});
check("MUST-EXCLUDE: the PV system's own 'generator' wording in the plan set is not a stated no", () => {
  assert.equal(generatorStatus({ notes: "Customer generator: 7.2 kW DC photovoltaic generator, roof mounted." }), "unknown");
});
check("MUST-EXCLUDE: a 'Site Plan' slot is a site plan even with 'diagram' or 'schematic' in it", () => {
  assert.equal(learnerType("Site Plan diagram"), "site_plan");
  assert.equal(learnerType("Site Plan Schematic"), "site_plan", "a schematic that names the site is the site plan, never the one-line");
});

if (failures > 0) { console.error(`\n${failures} presence / schematic / id check(s) FAILED.`); process.exit(1); }
console.log("\nAll presence / schematic / id checks passed.");
