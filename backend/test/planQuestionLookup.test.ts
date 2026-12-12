// A PORTAL QUESTION'S ANSWER, LOOKED UP IN THE JOB'S OWN PLANS (#661 part 1).
//
// The supervised PacifiCorp learn of 2026-12-07 froze "No" for "Will there be a Meter Mounted Device
// (MMD)" and for "Is this meter located inside a garage/residence/facility?"; the DevHub learn of
// 2026-12-08 (#687) left four fire-access questions blank. The owner's ruling: MMD comes from the
// one-line, meter-inside from the site plan. The look-up hint is DATA per question
// (shared/src/planLookupQuestions.ts); the reader is one text search, no model call.
//
// Pins:
//   P1  a job whose one-line draws a meter collar answers the MMD question "Yes", page and line cited,
//       and the replay's dictionary carries it;
//   P2  a site plan noting the meter inside the garage answers meter-inside "Yes";
//   P3  the four fire-access questions (#687) are per-job plan questions and read from the roof plan;
//   P4  the 10-18 line: no line, no answer — a job with no evidence either way asks a person (a staff
//       card, a blank value, and the stage gate holds the track naming the question); a cover-page
//       conditional note is not evidence; Yes and No both found is a conflict;
//   P5  a portal-constant question never looks anything up;
//   P6  the replay rebinds the learn job's frozen literal to this job's plan answer (R10b);
//   P7  a named person's one-click answer wins and a re-read never replaces it; a radio whose recorded
//       click disagrees with this job's answer holds the stage; an identifier never lands in a quote.
//
// Synthetic data only. Run: tsx backend/test/planQuestionLookup.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RecipeStep } from "../../shared/src/types";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-question-lookup-test-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.SEED_TEST_INSTALLER = "false";

const { openDatabase } = await import("../src/db");
const R = await import("../src/repository");
const { resolveRecipeFieldValues } = await import("../src/portalRecipes");
const { classifyPortalQuestion } = await import("../src/portalQuestionBank");
const { bindRecipeForReplay } = await import("../src/recipeReplayBinding");
const { recipeStageGaps, stageGapsRefusal } = await import("../src/recipeStageGaps");
const {
  lookUpPlanQuestionsForProject, planKeysAskedBySteps, answerPlanQuestion, lookUpPlanQuestion, classifyPlanPages,
  PLAN_QUESTION_ISSUE_TYPE,
} = await import("../src/planQuestionLookup");
const { storedPlanAnswers } = await import("../src/planAnswers");
const { planLookupHintByKey, planLookupHintFor } = await import("../../shared/src/planLookupQuestions");

const db = await openDatabase();

let failures = 0;
const check = (label: string, fn: () => void) => {
  try {
    fn();
    console.log(`ok   - ${label}`);
  } catch (err) {
    failures++;
    console.error(`FAIL - ${label}`);
    console.error(`       ${err instanceof Error ? err.message : String(err)}`);
  }
};

// ── fixtures ────────────────────────────────────────────────────────────────────────────────────
const mkProject = (name: string): string => R.createProject(db, {
  owner: name, state: "ZZ", dcKw: "8.4", acKw: "7.7", permitPath: "prescriptive",
  street: "1 Test Way", city: "Testville", zip: "00000", ahj: "City of Testville", utility: "Test Power",
} as never).project.id;

let docN = 0;
const addPlanSet = (projectId: string, pages: string[], docType = "plan_set"): string => {
  const docId = `doc-${++docN}`;
  const layout = pages.map((p, i) => `--- PAGE ${i + 1} ---\n${p}`).join("\n");
  db.run(
    `INSERT INTO project_documents (id, project_id, doc_type, original_filename, stored_path, content_type, size_bytes, source, uploaded_by, uploaded_at, extracted_text, layout_text)
     VALUES (?, ?, ?, ?, ?, 'application/pdf', 1, 'upload', 'test', ?, ?, ?)`,
    [docId, projectId, docType, `${docId}.pdf`, path.join(tmpDir, `${docId}.pdf`), new Date(Date.now() + docN).toISOString(), pages.join("\n"), layout],
  );
  return docId;
};

const COVER = [
  "PV-1 COVER SHEET",
  "SHEET INDEX",
  "PV-1 COVER  PV-2 SITE PLAN  PV-3 ROOF PLAN  PV-4 ONE-LINE DIAGRAM",
  "GENERAL NOTES: IF A METER COLLAR ADAPTER IS USED IT SHALL BE LISTED",
].join("\n");
const SITE_PLAN = (meterLine: string) => [
  "SITE PLAN",
  "SCALE: 1/16\" = 1'-0\"",
  meterLine,
  "(N) AC DISCONNECT WITHIN 10 FT OF METER",
  "SHEET NUMBER: PV-2",
].join("\n");
const ROOF_PLAN = [
  "ROOF PLAN",
  "ROOF 1: PITCH 6/12 AZIMUTH 180°",
  "ROOF 2: PITCH 26° ",
  "TOTAL ARRAY AREA: 412 SQ FT",
  "ARRAY DOES NOT INTERSECT ADJACENT ROOF WITHOUT PV",
  "ARRAY DIMENSIONS: 32'-6\" X 18'-0\"",
  "SHEET NUMBER: PV-3",
].join("\n");
const ONE_LINE = (collarLine: string) => [
  "ONE-LINE DIAGRAM",
  "(E) 200A MAIN SERVICE PANEL",
  collarLine,
  "(N) ENPHASE IQ COMBINER",
  "SHEET NUMBER: PV-4",
].join("\n");

const MMD = "Will there be a Meter Mounted Device (MMD)";
const METER_INSIDE = "Is this meter located inside a garage/residence/facility?";
// The four #687 fire-access questions, in the DevHub wording the learn recorded.
const FIRE = {
  slope: "Is the roof slope over 2:12?",
  area: "Is the array area 1,000 sq ft or less?",
  intersect: "Does the array intersect an adjacent roof without PV?",
  length: "Is the array 150 ft or less in length?",
};
const sel = (label: string, value: string): RecipeStep => ({ action: "select", phase: "fill", selector: { label }, note: label, value });

// ── P1 / P2 / P3 ───────────────────────────────────────────────────────────────────────────────
const good = mkProject("Plan Answers Good");
const goodDoc = addPlanSet(good, [
  COVER,
  SITE_PLAN("(E) UTILITY METER LOCATED INSIDE GARAGE"),
  ROOF_PLAN,
  ONE_LINE("(N) METER COLLAR ADAPTER (MMD) — METER #12345678"),
]);
const allKeys = ["meterMountedDevice", "meterInsideBuilding", "roofSlopeOver2In12", "arrayArea1000SqFtOrLess", "arrayIntersectsRoofWithoutPv", "arrayLength150FtOrLess"];
const goodResults = lookUpPlanQuestionsForProject(db, good, allKeys);
const resultOf = (key: string) => goodResults.find((r) => r.key === key)!;

check("P1: the one-line's meter collar answers MMD 'Yes' with its page, sheet and verbatim line", () => {
  const r = resultOf("meterMountedDevice");
  assert.equal(r.status, "answered", r.why);
  assert.equal(r.answer, "Yes");
  assert.equal(r.cited?.page, 4);
  assert.equal(r.cited?.sheetKind, "one_line");
  assert.equal(r.cited?.sheet, "PV-4");
  assert.equal(r.cited?.documentId, goodDoc);
  assert.match(r.cited!.quote, /^\(N\) METER COLLAR ADAPTER \(MMD\)/);
  const stored = storedPlanAnswers(db, good).find((a) => a.key === "meterMountedDevice")!;
  assert.equal(stored.answer, "Yes");
  assert.equal(stored.page, 4);
  assert.equal(stored.source, "plan");
});

check("P1: the cover's conditional note about a meter collar is never read (index page, conditional)", () => {
  const r = resultOf("meterMountedDevice");
  assert.ok(!r.evidence.some((e) => e.page === 1), "page 1 is the sheet index");
});

check("P1: the replay's dictionary carries this job's plan answer", () => {
  const project = R.getProjectDetail(db, good).project;
  const values = resolveRecipeFieldValues(db, project, "powerclerk", "nem");
  assert.equal(values.meterMountedDevice, "Yes");
  assert.equal(values.meterInsideBuilding, "Yes");
});

check("P7: an identifier on the cited line never lands in the quote", () => {
  const r = resultOf("meterMountedDevice");
  assert.ok(!/12345678/.test(r.cited!.quote), r.cited!.quote);
  assert.match(r.cited!.quote, /\[number withheld\]/);
  const raw = JSON.stringify(db.query("SELECT * FROM plan_question_answers WHERE project_id = ?", [good]));
  assert.ok(!/12345678/.test(raw));
});

check("P2: the site plan's 'meter located inside garage' answers meter-inside 'Yes', cited", () => {
  const r = resultOf("meterInsideBuilding");
  assert.equal(r.status, "answered", r.why);
  assert.equal(r.answer, "Yes");
  assert.equal(r.cited?.page, 2);
  assert.equal(r.cited?.sheetKind, "site_plan");
  assert.equal(r.cited?.quote, "(E) UTILITY METER LOCATED INSIDE GARAGE");
});

check("P3: the four #687 fire-access questions are per-job plan questions in the bank", () => {
  const want: Record<string, string> = { slope: "roofSlopeOver2In12", area: "arrayArea1000SqFtOrLess", intersect: "arrayIntersectsRoofWithoutPv", length: "arrayLength150FtOrLess" };
  for (const [k, label] of Object.entries(FIRE)) {
    const c = classifyPortalQuestion(label);
    assert.equal(c.classification, "per-job", `${label} -> ${c.classification}`);
    assert.equal(c.binding, want[k], `${label} binds ${c.binding}`);
  }
  assert.equal(classifyPortalQuestion(MMD).binding, "meterMountedDevice");
  assert.equal(classifyPortalQuestion(METER_INSIDE).binding, "meterInsideBuilding");
});

check("P3: the roof plan answers them — slope Yes (6/12, 26°), area Yes (412), intersect No, length Yes (32'-6\")", () => {
  assert.deepEqual(
    ["roofSlopeOver2In12", "arrayArea1000SqFtOrLess", "arrayIntersectsRoofWithoutPv", "arrayLength150FtOrLess"].map((k) => [k, resultOf(k).status, resultOf(k).answer]),
    [["roofSlopeOver2In12", "answered", "Yes"], ["arrayArea1000SqFtOrLess", "answered", "Yes"], ["arrayIntersectsRoofWithoutPv", "answered", "No"], ["arrayLength150FtOrLess", "answered", "Yes"]],
  );
  assert.equal(resultOf("arrayIntersectsRoofWithoutPv").cited?.quote, "ARRAY DOES NOT INTERSECT ADJACENT ROOF WITHOUT PV");
  assert.equal(resultOf("roofSlopeOver2In12").cited?.sheetKind, "roof_plan");
});

check("P3: an azimuth's degrees are never read as a slope; a flat roof reads No", () => {
  const hint = planLookupHintByKey("roofSlopeOver2In12")!;
  const pages = classifyPlanPages("d", "plan_set", "--- PAGE 1 ---\nROOF PLAN\nROOF 1: PITCH 1.5/12 AZIMUTH 180°\n");
  const r = lookUpPlanQuestion(hint, pages);
  assert.equal(r.answer, "No", r.why);
});

check("P2/P3: nothing staff-facing is open for a job the plans answered", () => {
  const open = db.query("SELECT id FROM human_review_items WHERE project_id = ? AND issue_type = ? AND status = 'pending'", [good, PLAN_QUESTION_ISSUE_TYPE]);
  assert.equal(open.length, 0);
});

// ── P4 — no line, no answer ─────────────────────────────────────────────────────────────────────
const silent = mkProject("Plan Answers Silent");
addPlanSet(silent, [COVER, SITE_PLAN("(N) PV ARRAY ON SOUTH ROOF"), ONE_LINE("(N) 60A AC DISCONNECT")]);
const recipe: RecipeStep[] = [
  { action: "goto", value: "https://example-utility.powerclerk.com/" },
  sel(MMD, "No"),
  sel("Who will install this generation system?", "Contractor"),
];

check("P4: a job with no evidence either way gets no answer, and one staff card says what was looked at", () => {
  const keys = planKeysAskedBySteps(recipe);
  assert.deepEqual(keys, ["meterMountedDevice"]);
  const [r] = lookUpPlanQuestionsForProject(db, silent, keys);
  assert.equal(r.status, "no_evidence");
  assert.equal(r.answer, "");
  assert.match(r.why, /silence is never a No/);
  const items = db.query<{ field_name: string; notes: string; source_excerpt: string }>(
    "SELECT field_name, notes, source_excerpt FROM human_review_items WHERE project_id = ? AND issue_type = ? AND status = 'pending'", [silent, PLAN_QUESTION_ISSUE_TYPE]);
  assert.equal(items.length, 1);
  assert.equal(items[0].field_name, "meterMountedDevice");
  // A second look-up refreshes the same card, never a second one.
  lookUpPlanQuestionsForProject(db, silent, keys);
  assert.equal(db.query("SELECT id FROM human_review_items WHERE project_id = ? AND issue_type = ? AND status = 'pending'", [silent, PLAN_QUESTION_ISSUE_TYPE]).length, 1);
});

check("P4/P6: the replay binds the learn job's frozen 'No' to this job's key, and the stage gate holds the track naming the question", () => {
  const project = R.getProjectDetail(db, silent).project;
  const values = resolveRecipeFieldValues(db, project, "powerclerk", "nem");
  assert.equal(values.meterMountedDevice, "", "no answer is project data");
  const bound = bindRecipeForReplay({ steps: recipe, portalUrl: "https://example-utility.powerclerk.com/", project, fieldValues: values, track: "nem", borrowed: null, agency: null });
  const mmd = bound.steps.find((s) => s.selector?.label === MMD)!;
  assert.equal(mmd.field, "meterMountedDevice");
  assert.equal(mmd.value, undefined, "the learn job's 'No' is dropped");
  const installer = bound.steps.find((s) => s.selector?.label === "Who will install this generation system?")!;
  assert.equal(installer.field, undefined, "a portal constant stays as recorded");
  const gaps = recipeStageGaps(bound.steps, { ...values, ...bound.fieldValues }, {});
  assert.deepEqual(gaps.map((g) => [g.kind, g.key]), [["question", "meterMountedDevice"]]);
  assert.match(stageGapsRefusal(gaps, "Test Power"), /plans did not answer with a line Keelix could quote/);
});

check("P4: a conditional note alone is unclear; Yes and No both found is a conflict", () => {
  const hint = planLookupHintByKey("meterMountedDevice")!;
  const unclear = lookUpPlanQuestion(hint, classifyPlanPages("d", "sld", "--- PAGE 1 ---\nONE-LINE DIAGRAM\nIF REQUIRED BY UTILITY, METER COLLAR ADAPTER MAY BE INSTALLED\n"));
  assert.equal(unclear.status, "unclear");
  assert.equal(unclear.answer, "");
  const conflict = lookUpPlanQuestion(hint, classifyPlanPages("d", "sld", "--- PAGE 1 ---\nONE-LINE DIAGRAM\n(N) METER COLLAR ADAPTER\nNO MMD ON THIS SERVICE\n"));
  assert.equal(conflict.status, "conflict");
  assert.equal(conflict.answer, "");
  assert.equal(conflict.evidence.length, 2);
});

check("P4: a code or rule note on the hinted sheet is never this job's answer (Helm's review of #691)", () => {
  const notes: Array<[string, string, string]> = [
    ["arrayArea1000SqFtOrLess", "roof_plan", "ARRAY AREA SHALL NOT EXCEED 1,000 SQ FT WITHOUT A 3 FT PATHWAY"],
    ["roofSlopeOver2In12", "roof_plan", "ROOF SLOPE GREATER THAN 2:12 REQUIRES 36\" SETBACK FROM RIDGE"],
    ["roofSlopeOver2In12", "roof_plan", "ON ROOFS WITH A SLOPE OF 2:12 OR LESS, SETBACKS DO NOT APPLY"],
    ["arrayIntersectsRoofWithoutPv", "roof_plan", "A 36\" PATHWAY SHALL BE PROVIDED WHERE THE ARRAY INTERSECTS AN ADJACENT ROOF"],
    ["meterMountedDevice", "sld", "METER COLLAR ADAPTERS SHALL BE APPROVED BY THE UTILITY PRIOR TO INSTALLATION"],
    ["roofSlopeOver2In12", "roof_plan", "ROOF SLOPE: 2:12"],
    ["arrayLength150FtOrLess", "roof_plan", "ARRAY LENGTH 150 FT PER IFC 1205"],
  ];
  for (const [key, docType, line] of notes) {
    const title = docType === "sld" ? "ONE-LINE DIAGRAM" : "ROOF PLAN";
    const r = lookUpPlanQuestion(planLookupHintByKey(key)!, classifyPlanPages("d", docType, `--- PAGE 1 ---\n${title}\n${line}\n`));
    assert.equal(r.answer, "", `${key}: "${line}" answered ${r.answer}`);
    assert.equal(r.status, "unclear", `${key}: "${line}" -> ${r.status}`);
  }
});

check("P4: the keepers still answer — one line per hint", () => {
  const keepers: Array<[string, string, string, string]> = [
    ["roofSlopeOver2In12", "roof_plan", "ROOF PITCH: 6/12", "Yes"],
    ["arrayArea1000SqFtOrLess", "roof_plan", "ARRAY AREA: 412 SQ FT", "Yes"],
    ["arrayLength150FtOrLess", "roof_plan", "ARRAY DIMENSIONS: 32'-6\" X 18'-0\"", "Yes"],
    ["arrayIntersectsRoofWithoutPv", "roof_plan", "ARRAY DOES NOT INTERSECT ADJACENT ROOF WITHOUT PV", "No"],
    ["meterInsideBuilding", "site_plan", "(E) UTILITY METER ON EXTERIOR WALL", "No"],
    ["meterMountedDevice", "sld", "(N) METER COLLAR ADAPTER", "Yes"],
  ];
  for (const [key, docType, line, want] of keepers) {
    const title = docType === "sld" ? "ONE-LINE DIAGRAM" : docType === "site_plan" ? "SITE PLAN" : "ROOF PLAN";
    const r = lookUpPlanQuestion(planLookupHintByKey(key)!, classifyPlanPages("d", docType, `--- PAGE 1 ---\n${title}\n${line}\n`));
    assert.equal(r.answer, want, `${key}: "${line}" -> ${r.status} ${r.answer} (${r.why})`);
  }
});

check("P4: a plan set with no page-marked text is 'no plan text', never an answer", () => {
  const bare = mkProject("Plan Answers Bare");
  const [r] = lookUpPlanQuestionsForProject(db, bare, ["meterInsideBuilding"]);
  assert.equal(r.status, "no_plan_text");
  assert.equal(r.answer, "");
});

check("P4: a plan reading without its line is not project data, even if a row says 'Yes'", () => {
  db.run("UPDATE plan_question_answers SET answer = 'Yes', status = 'answered', quote = '' WHERE project_id = ? AND question_key = 'meterMountedDevice'", [silent]);
  const values = resolveRecipeFieldValues(db, R.getProjectDetail(db, silent).project, "powerclerk", "nem");
  assert.equal(values.meterMountedDevice, "");
});

// ── P5 — a portal constant never looks up ───────────────────────────────────────────────────────
check("P5: portal-constant and consent wording never take a hint, and no key is looked up for them", () => {
  for (const label of ["Who will install this generation system?", "Generation Technology"]) {
    const c = classifyPortalQuestion(label);
    assert.equal(c.classification, "portal-constant", label);
    assert.equal(c.binding, null, label);
  }
  // A consent is decided by KIND at extraction (the bank's rule); its words never carry a hint.
  assert.equal(classifyPortalQuestion("I acknowledge the meter collar requirements of the utility").binding, null);
  assert.equal(planLookupHintFor("I acknowledge the meter collar requirements of the utility"), null);
  const constants: RecipeStep[] = [sel("Who will install this generation system?", "Contractor"), sel("Generation Technology", "Inverter"),
    { action: "check", phase: "fill", selector: { label: "I acknowledge the meter collar requirements of the utility" }, note: "" }];
  assert.deepEqual(planKeysAskedBySteps(constants), []);
  const p = mkProject("Plan Answers Constants");
  assert.deepEqual(lookUpPlanQuestionsForProject(db, p, planKeysAskedBySteps(constants)), []);
  assert.equal(db.query("SELECT id FROM plan_question_answers WHERE project_id = ?", [p]).length, 0);
});

// ── P7 — the person's answer, and a radio that disagrees ────────────────────────────────────────
check("P7: a named person's one-click answer closes the card, files, and a re-read never replaces it", () => {
  assert.throws(() => answerPlanQuestion(db, silent, "meterMountedDevice", "Maybe", "Pat Example"), /Yes or No/);
  assert.throws(() => answerPlanQuestion(db, silent, "meterMountedDevice", "Yes", ""), /Name the person/);
  assert.throws(() => answerPlanQuestion(db, silent, "ownershipModel", "Yes", "Pat Example"), /not a plan question/);
  const saved = answerPlanQuestion(db, silent, "meterMountedDevice", "No", "Pat Example");
  assert.equal(saved.source, "person");
  assert.equal(saved.answer, "No");
  assert.equal(db.query("SELECT id FROM human_review_items WHERE project_id = ? AND issue_type = ? AND status = 'pending'", [silent, PLAN_QUESTION_ISSUE_TYPE]).length, 0);
  // The plans change to show a collar: the person's answer still stands.
  addPlanSet(silent, [ONE_LINE("(N) METER COLLAR ADAPTER")]);
  const [r] = lookUpPlanQuestionsForProject(db, silent, ["meterMountedDevice"]);
  assert.equal(r.answer, "No");
  assert.equal(resolveRecipeFieldValues(db, R.getProjectDetail(db, silent).project, "powerclerk", "nem").meterMountedDevice, "No");
});

check("P7: a radio whose recorded click is not this job's answer holds the stage; a matching one does not", () => {
  const radio = (click: string): RecipeStep => ({ action: "check", phase: "fill", selector: { label: click }, note: click, fingerprint: { section: FIRE.intersect } as never });
  const values = resolveRecipeFieldValues(db, R.getProjectDetail(db, good).project, "devhub", "permit");
  assert.equal(values.arrayIntersectsRoofWithoutPv, "No");
  const held = recipeStageGaps([radio("Yes")], values, {});
  assert.equal(held.length, 1);
  assert.match(held[0].label, /the recipe clicks "Yes"; this job's answer is "No"/);
  assert.deepEqual(recipeStageGaps([radio("No")], values, {}), []);
  assert.deepEqual(planKeysAskedBySteps([radio("No")]), ["arrayIntersectsRoofWithoutPv"]);
});

fs.rmSync(tmpDir, { recursive: true, force: true });
if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall plan question look-up checks passed");
