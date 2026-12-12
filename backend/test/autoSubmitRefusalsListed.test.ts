// EVERY REASON APPROVE & AUTO-SUBMIT REFUSES TODAY, LISTED (hard rule 1; #580).
//
// #580 turns a missing Keelix-side application form into an approval-sheet to-do. Helm's scope: Approve
// & auto-submit still refuses while that to-do is open, through the ONE gate (automaticSubmitRefusals,
// fed the to-do through its existing `unacknowledgedSinceApproval` input, and the approve route), and NO
// existing refusal changes. This file is the "no existing refusal changes" half: it was written and run
// GREEN on main's behaviour BEFORE the #580 change, committed on its own, and left unedited after it.
// recipeShapeGatePin.test.ts pins the gate's source bytes; this pins what it SAYS, scenario by scenario,
// on a real project and a real recipe (the stage fixture: verified door, complete recipe, a Portland
// prescriptive job that clears every gate). keelixFormTodos.test.ts is the other half (the new refusal).
//
//   BASE   every condition holds -> no refusal at all.
//   ONE    each condition broken alone -> exactly its own refusal line(s), in the gate's words.
//   ROUTE  the approve route on the clean job: every tick given -> no problem; none given -> only the
//          acknowledgement lines (never a "not on file" line: the clean job has no missing to-do).
//   TODOS  the clean job's to-dos refuse nothing on any track (todoProblems is empty).
//
// Run: npx tsx backend/test/autoSubmitRefusalsListed.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";
import type { SubmittalTrackType } from "../../shared/src/types";

const fx = await setupStageFixture("auto-submit-refusals-listed");
const { db, repo } = fx;
fx.verifyDoor();
const { todoProblems, planSetBinding } = await import("../src/approvalReviewItems");
const { personVerifiedFilingDoor } = await import("../src/submittalTracks");

const projectId = fx.newProject();
const project = () => repo.getProjectDetail(db, projectId).project;
const recipe = fx.completeRecipe();
const door = personVerifiedFilingDoor(db, "building", project());

type GateInput = Parameters<typeof repo.automaticSubmitRefusals>[1];
const BASE: GateInput = {
  recipeId: recipe.id,
  runApproval: { approver: "A. Person", runId: "run-listed-1" },
  runId: "run-listed-1",
  env: { PORTAL_ALLOW_FINAL_SUBMIT: "1" },
  filingDoor: door,
};
const refusals = (delta: Partial<GateInput>): string[] => repo.automaticSubmitRefusals(db, { ...BASE, ...delta });

await check("premise: a named person verified the fixture's building door (the gate's filingDoor input is real)", () => {
  assert.deepEqual(door, { url: fx.FIXTURE_DOOR });
});

await check("BASE: every condition holds -> no refusal", () => {
  assert.deepEqual(refusals({}), []);
});

const ONE: Array<[label: string, delta: Partial<GateInput>, expected: string[]]> = [
  ["no person-verified filing door", { filingDoor: null }, [
    "this track's filing destination is not person-verified — a named person confirms where it files (the track card's Confirm or Verify) before a run may file automatically",
  ]],
  ["PORTAL_ALLOW_FINAL_SUBMIT not 1", { env: {} }, [
    "PORTAL_ALLOW_FINAL_SUBMIT is not 1 on this process",
  ]],
  ["a borrowed recipe", { borrowedFrom: "Elsewhere County" }, [
    "the recipe was learned for Elsewhere County, not this jurisdiction — a borrowed recipe always stops at review",
  ]],
  ["a vision verdict cached after the approval", { relaxedSinceApproval: ["reviewer.sample.one"] }, [
    "a vision verdict cached after the approval relaxed reviewer.sample.one — the approver saw it as a blocker; approve again to file",
  ]],
  ["an override not in force at the approval", { overriddenSinceApproval: ["reviewer.sample.two"] }, [
    "a blocker override not in force at the approval (recorded after it, or void then) released reviewer.sample.two — the approver saw it as a blocker; approve again to file",
  ]],
  ["an open review item the approval does not cover", { unacknowledgedSinceApproval: ["not acknowledged: Sample measured warning"] }, [
    "the approval does not cover this filing's open review items (not acknowledged: Sample measured warning) — read them on the approval sheet and approve again to file",
  ]],
  ["no approval", { runApproval: null }, [
    "no named person approved this run",
  ]],
  ["an approval for another run", { runApproval: { approver: "A. Person", runId: "run-listed-other" } }, [
    "the approval is for a different run",
  ]],
  ["an approval naming nobody", { runApproval: { approver: "  ", runId: "run-listed-1" } }, [
    "the approval names no approver",
  ]],
  ["no recipe", { recipeId: null }, [
    "no recorded recipe drives this run (a final submit needs a recipe with a flagged, terminal submit step)",
  ]],
];
for (const [label, delta, expected] of ONE) {
  await check(`ONE: ${label} -> exactly its own refusal`, () => {
    assert.deepEqual(refusals(delta), expected);
  });
}

await check("ONE: a recipe with no flagged final-submit step -> its own lines, in order", () => {
  const r = fx.completeRecipe([...fx.fills(4), fx.REVIEW]);
  try {
    assert.deepEqual(refusals({ recipeId: r.id }), [
      "the recipe has no flagged final-submit step",
    ]);
  } finally { fx.completeRecipe(); }
});

await check("ONE: a recipe that drives another host -> its own line", () => {
  const steps = [{ action: "goto", selector: {}, value: "https://elsewhere.example/apply" } as never, ...fx.fills(2), fx.REVIEW, fx.FINAL];
  const r = fx.completeRecipe(steps);
  try {
    assert.deepEqual(refusals({ recipeId: r.id }), [
      "the recipe drives elsewhere.example, not the person-verified filing destination (permits.portland.example) — confirm this track's destination, or re-record on it",
    ]);
  } finally { fx.completeRecipe(); }
});

await check("ONE: the restored recipe is the base again (no refusal)", () => {
  assert.deepEqual(refusals({ recipeId: fx.completeRecipe().id }), []);
});

const TRACKS: Array<SubmittalTrackType | null> = ["building", "electrical", "combo", "permit", "mpu", "nem", null];

await check("ROUTE: every tick given -> the approve route finds no problem, on every track", () => {
  for (const track of TRACKS) {
    const out = repo.approvalAcknowledgementRefusals(db, project(), track, fx.acknowledgeAll(projectId, track));
    assert.deepEqual(out.problems, [], `${track}: ${JSON.stringify(out.problems)}`);
  }
});

await check("ROUTE: no ticks -> only acknowledgement lines, never a 'not on file' line", () => {
  for (const track of TRACKS) {
    const out = repo.approvalAcknowledgementRefusals(db, project(), track, null);
    assert.equal(out.problems.some((p) => /^not on file:/.test(p)), false, `${track}: ${JSON.stringify(out.problems)}`);
    for (const p of out.problems) assert.match(p, /^(no acknowledgement was recorded with the approval|not acknowledged: )/, `${track}: ${p}`);
  }
});

await check("TODOS: the clean job's to-dos refuse nothing on any track", () => {
  const todos = repo.reviewerGateReportFor(db, project()).todos ?? [];
  for (const track of TRACKS) {
    assert.deepEqual(todoProblems(todos, fx.acknowledgeAll(projectId, track), planSetBinding(db, projectId), track), [], `${track}`);
  }
});

finish("autoSubmitRefusalsListed");
