// #373 REVIEW: THE QUESTION WORDING ALONE IS NOT EVIDENCE OF A LIST OF DIFFERENT APPLICATIONS.
//
// "Application Type" / "Permit Type" is also the label a portal puts on a classification of the SAME
// application. Helm ran typeChoiceGroupsOf on the first head of this PR with a select under those
// labels and every row below STOPPED the learn ("this portal does not offer a solar application
// online") and refused a stored pick at replay. Each is a list a solar job legitimately answers.
//
//   MUST PASS (every rendering: select, radio group, checkbox group; every track unless noted)
//     the table rows: no stop, the planner's pick goes through the fill door, the stored pick replays,
//     the gap-fill may answer.
//     "Permit Type: Electrical / Mechanical / Plumbing" with NO discipline (all tracks, as the replay):
//     no stop, "Electrical" goes through.
//     the other-process sentence nearest the question wins over a footer's "in person".
//   MUST STOP / REFUSE (the #373 case, unchanged)
//     the live list (mechanical, plumbing, re-roof, re-siding, sewer and tank) on every track;
//     fence / sewer / water heater / re-roof on structural; fence / re-roof / water heater on
//     electrical and with no discipline; "Permit Type: Electrical / Mechanical / Plumbing" on the
//     STRUCTURAL track (a building-permit run, and the list offers no building application);
//     a pick of "Re-Roof" on a list that offers a solar type; a stored "Re-Roof RESIDENTIAL";
//     the gap-fill on a list naming another kind of work.
//
//   npx tsx portal-bot/src/adapters/typeChoice.test.ts
import * as tc from "./typeChoice";
import { gapFillMayAnswer } from "../llmGapFill";

let passes = 0;
let failures = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  if (ok) { passes++; console.log(`  ok   - ${label}`); }
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};

type Row = { question: string; options: string[]; pick: string };
const TABLE: Row[] = [
  { question: "Application Type", options: ["Residential", "Commercial"], pick: "Residential" },
  { question: "Application Type", options: ["Level 1", "Level 2", "Level 3"], pick: "Level 2" },
  { question: "Application Type", options: ["New", "Revision", "Renewal"], pick: "New" },
  { question: "Permit Type", options: ["New Construction", "Alteration", "Addition", "Repair"], pick: "Alteration" },
  { question: "Application Type", options: ["Private Generation", "Customer Generation - Net Billing"], pick: "Customer Generation - Net Billing" },
  { question: "Select application type", options: ["Inverter-based ≤ 25 kW", "Inverter-based > 25 kW"], pick: "Inverter-based ≤ 25 kW" },
  { question: "Permit Type", options: ["Over the counter", "Plan review"], pick: "Over the counter" },
];
const EMP: Row = { question: "Permit Type", options: ["Electrical", "Mechanical", "Plumbing"], pick: "Electrical" };

type Rendering = "select" | "radio" | "checkbox";
function render(row: Row, how: Rendering): tc.TypeChoiceControl[] {
  if (how === "select") return [{ fieldType: "select", label: row.question, options: ["Select…", ...row.options] }];
  if (how === "radio") return row.options.map((o) => ({ fieldType: "radio", label: o, group: "ptype", groupPrompt: row.question }));
  return row.options.map((o) => ({ fieldType: "checkbox", label: o, questions: [row.question] }));
}
const DISCIPLINES: Array<[string, string]> = [["no discipline", ""], ["electrical", "electrical"], ["structural", "structural"]];

function groupOf(row: Row, how: Rendering, discipline: string): tc.TypeChoiceGroup | null {
  const groups = tc.typeChoiceGroupsOf(render(row, how), tc.typeChoiceTracksOf(discipline));
  return groups.length === 1 ? groups[0] : null;
}

console.log("\n[A] must pass: the review's table (a classification of the same application)");
for (const row of TABLE) {
  for (const how of ["select", "radio", "checkbox"] as Rendering[]) {
    for (const [dname, d] of DISCIPLINES) {
      const tracks = tc.typeChoiceTracksOf(d);
      const g = groupOf(row, how, d);
      const tag = `${row.question}: ${row.options.join(" / ")} (${how}, ${dname})`;
      check(`[A] ${tag}: read as a type choice, NO stop`, !!g && !tc.typeChoiceStops(g), JSON.stringify(g));
      check(`[A] ${tag}: the pick "${row.pick}" goes through the fill door`, !!g && tc.typeChoicePickRefusal(g, row.pick, tracks) === "", JSON.stringify(g));
    }
  }
  const tag = `${row.question}: ${row.options.join(" / ")}`;
  check(`[A] ${tag}: the stored pick "${row.pick}" replays on every track set`,
    [...DISCIPLINES.map(([, d]) => tc.typeChoiceTracksOf(d)), tc.ALL_TYPE_CHOICE_TRACKS].every((t) => !tc.storedTypePickRefused(row.pick, t)));
  check(`[A] ${tag}: a lone pick (no list read) of "${row.pick}" is not refused`, tc.typeChoicePickRefusal(null, row.pick, ["solar"]) === "");
  check(`[A] ${tag}: the gap-fill may answer it (select and radio)`,
    gapFillMayAnswer({ label: row.question, options: row.options, questions: [row.question] }, row.pick)
      && gapFillMayAnswer({ label: row.pick, groupPrompt: row.question }));
}

console.log("\n[B] Permit Type: Electrical / Mechanical / Plumbing");
for (const how of ["select", "radio", "checkbox"] as Rendering[]) {
  for (const d of ["", "electrical"]) {
    const g = groupOf(EMP, how, d);
    check(`[B] ${how}, ${d || "no discipline"}: NO stop, "Electrical" is matched and goes through`,
      !!g && !tc.typeChoiceStops(g) && g.matched.includes("Electrical") && tc.typeChoicePickRefusal(g, "Electrical", tc.typeChoiceTracksOf(d)) === "", JSON.stringify(g));
    check(`[B] ${how}, ${d || "no discipline"}: a pick of "Plumbing" on it is still refused`,
      !!g && tc.typeChoicePickRefusal(g, "Plumbing", tc.typeChoiceTracksOf(d)) !== "", JSON.stringify(g));
  }
  const s = groupOf(EMP, how, "structural");
  check(`[B] ${how}, structural (must stop): a building-permit run, no building option, mechanical/plumbing named`, !!s && tc.typeChoiceStops(s), JSON.stringify(s));
}
check("[B] a stored \"Electrical\" under Permit Type replays with no discipline known", !tc.storedTypePickRefused("Electrical", tc.ALL_TYPE_CHOICE_TRACKS));
check("[B] the no-discipline tracks are every track, named for a message",
  tc.typeChoiceTracksOf("").length === 3 && tc.typeChoiceTracksName(tc.typeChoiceTracksOf("")) === "solar, electrical or building"
    && tc.typeChoiceTracksName(tc.typeChoiceTracksOf("Electrical")) === "electrical");

console.log("\n[C] must stop / refuse: lists of different applications");
const A_OPTIONS = ["Mechanical (same for same) RESIDENTIAL", "Plumbing (same for same) RESIDENTIAL", "Re-Roof RESIDENTIAL", "Re-Siding RESIDENTIAL", "Sewer and Tank RESIDENTIAL"];
const STOPS: Array<[string, Row, string[]]> = [
  ["the live #373 list", { question: "What type of application do you need today?", options: A_OPTIONS, pick: "Re-Roof RESIDENTIAL" }, ["", "electrical", "structural"]],
  ["fence / sewer / water heater / re-roof", { question: "Select a permit type", options: ["Fence", "Sewer and Tank", "Water Heater Replacement", "Re-Roof"], pick: "Sewer and Tank" }, ["", "electrical", "structural"]],
  ["fence / re-roof / water heater", { question: "Application Type", options: ["Fence", "Re-Roof", "Water Heater Replacement"], pick: "Re-Roof" }, ["", "electrical", "structural"]],
  ["a classification list with one other kind of work and nothing for the job", { question: "Permit Type", options: ["Residential Alteration", "Re-Roof"], pick: "Re-Roof" }, ["", "electrical"]],
];
for (const [name, row, ds] of STOPS) {
  for (const how of ["select", "radio", "checkbox"] as Rendering[]) {
    for (const d of ds) {
      const g = groupOf(row, how, d);
      check(`[C] ${name} (${how}, ${d || "no discipline"}): STOPS`, !!g && tc.typeChoiceStops(g) && tc.typeChoicePickRefusal(g, row.pick, tc.typeChoiceTracksOf(d)) !== "", JSON.stringify(g));
    }
  }
}
{
  const row: Row = { question: "Which type of permit are you applying for?", options: ["Fence", "Residential Solar Photovoltaic", "Re-Roof"], pick: "Re-Roof" };
  for (const how of ["select", "radio", "checkbox"] as Rendering[]) {
    const g = groupOf(row, how, "electrical");
    check(`[C] a list WITH a solar type (${how}): no stop; "Re-Roof" refused, the solar type goes through`,
      !!g && !tc.typeChoiceStops(g) && tc.typeChoicePickRefusal(g, "Re-Roof", ["electrical"]) !== "" && tc.typeChoicePickRefusal(g, "Residential Solar Photovoltaic", ["electrical"]) === "", JSON.stringify(g));
    check(`[C] ...and on it, a select value naming no option is refused (${how})`, how !== "select" || (!!g && tc.typeChoicePickRefusal(g, "", ["electrical"]) !== ""));
  }
}
check("[C] a stored \"Re-Roof RESIDENTIAL\" is refused on every track set; a lone one too",
  [...DISCIPLINES.map(([, d]) => tc.typeChoiceTracksOf(d))].every((t) => tc.storedTypePickRefused("Re-Roof RESIDENTIAL", t))
    && tc.typeChoicePickRefusal(null, "Re-Roof RESIDENTIAL", tc.ALL_TYPE_CHOICE_TRACKS) !== "");
check("[C] the gap-fill never answers a list of different applications (select, radio, or by its value)",
  !gapFillMayAnswer({ label: "Application Type", options: ["Fence", "Re-Roof"], questions: ["Application Type"] })
    && !gapFillMayAnswer({ label: "Re-Roof", groupPrompt: "What type of application do you need today?" })
    && !gapFillMayAnswer({ label: "Permit Type", questions: ["Permit Type"], options: ["Level 1", "Level 2"] }, "Re-Roof"));

console.log("\n[D] the other-work vocabulary's edges");
check("[D] a solar type's own words are never another kind of work ('Roof Mount', 'Electrical', 'Building', 'Battery')",
  ["Residential Solar Permit - Roof Mount", "Electrical", "Building Permit", "Solar + Battery Storage", "Residential Alteration", "Level 2", "Over the counter"].every((o) => !tc.isOtherWorkOption(o)));
check("[D] the live list's kinds of work are", A_OPTIONS.every((o) => tc.isOtherWorkOption(o)) && ["Fence", "Water Heater Replacement", "Swimming Pool", "Deck"].every((o) => tc.isOtherWorkOption(o)));

console.log("\n[E] the other-process sentence nearest the question");
{
  const Q = "What type of application do you need today?";
  const PLAN = "Permits that require plan review must go through the digital plan submittal process.";
  const FOOTER = "Payments may also be made in person at City Hall.";
  const HEADER = "Our permit counter is open in person Monday to Friday.";
  check("[E] a footer's 'in person' after the list loses to the plan-review sentence beside it",
    tc.otherProcessSentence(`${HEADER}\n${Q}\nRe-Roof\nFence\n${PLAN}\nSome other text here.\n${FOOTER}`, [Q, "Re-Roof", "Fence"]) === PLAN);
  check("[E] collapsed into one line, the same", tc.otherProcessSentence(`${HEADER} ${Q} Re-Roof Fence ${PLAN} Hours vary. ${FOOTER}`, [Q, "Re-Roof", "Fence"]) === PLAN);
  check("[E] with no question given, the first one (as before)", tc.otherProcessSentence(`${HEADER} ${PLAN}`) === HEADER);
}

console.log(`\ntypeChoice.test: ${passes} passed, ${failures} failed (of ${passes + failures})`);
console.log(failures === 0 ? "typeChoice.test: PASS" : `typeChoice.test: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
