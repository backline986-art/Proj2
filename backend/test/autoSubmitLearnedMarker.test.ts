// A LEARNED RECIPE WITH THE REVIEW MARKER STILL FILES ONLY IN A RUN A NAMED PERSON APPROVED, WITH
// PORTAL_ALLOW_FINAL_SUBMIT=1 (#242, hard rule 1).
//
// Owner ruling 2026-11-30 on #242: the learner now records a stopForReview marker in front of the
// flagged final-submit click (autoLearnAdapter.pushFinalSubmitBehindReviewMarker), so a learned
// recipe has the one shape the gate accepts. "Nothing changes for a run without a named person's
// approval of that exact run plus PORTAL_ALLOW_FINAL_SUBMIT=1." Every case drives the REAL
// prepareSubmission (the gate: repository.automaticSubmitRefusals); the approval is written by
// createRunApproval (the Approve & auto-submit route's writer); the bot is stubbed and reports only
// what it was ALLOWED. The steps are built by the learner's own recording helper.
//
//   BEFORE        the pre-#242 learned shape (flagged click, no marker), approved, env 1 → refused on
//                 "recipe shape" (why #242 exists; it always failed safe).
//   MUST-PASS     the learned shape WITH the marker, approved, env 1 → allowed (it is now eligible).
//   MUST-EXCLUDE  the learned shape with the marker and NO approval (env 1) → never allowed to click:
//                 the bot is told autoSubmit=false, no approval, and the refusal is the approval.
//   MUST-EXCLUDE  the learned shape with the marker, approved, PORTAL_ALLOW_FINAL_SUBMIT unset → the
//                 same, and the refusal is the switch.
//   MUST-EXCLUDE  a learned recipe with a mid-flow flagged Submit, two terminal flagged submits, or
//                 the marker AFTER the submit → still refused on "recipe shape", approved, env 1.
//   BOT SIDE      the portal-bot's own click gate (mayClickFinalSubmit) on that valid shape is false
//                 without the approval and false without the switch.
//
// Revert checks (run by hand when this was written): make pushFinalSubmitBehindReviewMarker a plain
// steps.push → MUST-PASS fails (shape refusal); drop the finalSubmitEnvAllows line in
// automaticSubmitRefusals → the env-unset MUST-EXCLUDE fails; drop runApprovalRefusals there → the
// no-approval MUST-EXCLUDE fails.
//
// Run: npx tsx backend/test/autoSubmitLearnedMarker.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import type { RecipeStep } from "../../shared/src/types";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("auto-submit-learned-marker");
const { db, repo } = fx;
fx.verifyDoor(); // the gate refuses an unverified filing door (filingDoorGate.test pins that)
const { pushFinalSubmitBehindReviewMarker } = await import("../../portal-bot/src/adapters/autoLearnAdapter");
const { mayClickFinalSubmit, finalSubmitEnvAllows, isRecipeShapeValid } = await import("../../shared/src/portalSafety");

/** The steps a learn records: its fills, then the flagged final-submit click, through the learner's helper. */
function learnedSteps(): RecipeStep[] {
  const steps = fx.fills(4);
  pushFinalSubmitBehindReviewMarker(steps, { action: "click", phase: "review", selector: { text: "Submit Application" }, isFinalSubmit: true, note: "final submit: Submit Application (recorded, NOT clicked)" });
  return steps;
}
/** What the learner recorded before #242: the same click with no marker. */
const preFixSteps = (): RecipeStep[] => [...fx.fills(4), { action: "click", phase: "review", selector: { text: "Submit Application" }, isFinalSubmit: true, note: "final submit" } as RecipeStep];

type Seen = { autoSubmit?: boolean; runApproval?: { approver: string; runId: string } | null };
async function stageAsking(projectId: string, opts: { env?: string | null; approvalId?: string | null } = {}) {
  if (opts.env === null || opts.env === undefined) delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
  else process.env.PORTAL_ALLOW_FINAL_SUBMIT = opts.env;
  let seen: Seen | null = null;
  fx.stubRunner(async (_r, _p, _f, _d, _files, options) => {
    seen = { autoSubmit: options?.autoSubmit, runApproval: options?.runApproval ?? null };
    return { portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null, steps: [{ ok: true, message: "staged" }] };
  });
  try {
    await repo.prepareSubmission(db, projectId, undefined, /* autoSubmit */ true, undefined, opts.approvalId ?? null);
  } finally {
    delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
  }
  assert.equal(JSON.parse(String(fx.latestRun(projectId)!.result_json)).actor, "RecipeAdapter", "setup: the stage did not take the recipe branch");
  assert.ok(seen, "setup: the bot was never started");
  return seen as Seen;
}
const approve = (projectId: string) =>
  repo.createRunApproval(db, { projectId, track: "permit", approver: "A. Person", approverUserId: null, acknowledgements: fx.acknowledgeAll(projectId, null) });
const declineReasons = (projectId: string): string => {
  const rows = fx.audits("portal.auto_submit_declined").filter((a) => a.project_id === projectId);
  assert.ok(rows.length, "the declined run wrote no portal.auto_submit_declined row");
  return (JSON.parse(rows[rows.length - 1].details).reasons as string[]).join(" | ");
};

await check("setup: the learned steps carry the marker right before the one terminal flagged click", () => {
  const steps = learnedSteps();
  assert.equal(steps[steps.length - 2].action, "stopForReview");
  assert.equal(steps[steps.length - 1].isFinalSubmit, true);
  assert.equal(steps.filter((st) => st.isFinalSubmit === true).length, 1);
  assert.equal(isRecipeShapeValid(steps), true);
});

await check("BEFORE: the pre-#242 learned shape (no marker), approved, env 1 → refused on recipe shape (it always failed safe)", async () => {
  fx.completeRecipe(preFixSteps());
  const projectId = fx.newProject();
  const seen = await stageAsking(projectId, { env: "1", approvalId: approve(projectId).id });
  assert.equal(seen.autoSubmit, false);
  assert.match(declineReasons(projectId), /recipe shape: the isFinalSubmit step does not immediately follow a stopForReview marker/);
});

await check("MUST-PASS: the learned shape WITH the marker, a named approval of THIS run and PORTAL_ALLOW_FINAL_SUBMIT=1 → allowed", async () => {
  fx.completeRecipe(learnedSteps());
  const projectId = fx.newProject();
  const approval = approve(projectId);
  const seen = await stageAsking(projectId, { env: "1", approvalId: approval.id });
  assert.equal(seen.autoSubmit, true, "a fully approved run on a learned recipe was not allowed — #242 did not make it eligible");
  assert.deepEqual(seen.runApproval, { approver: "A. Person", runId: approval.id });
});

await check("MUST-EXCLUDE: the learned shape with the marker and NO approval (env 1) → never allowed to click the final submit", async () => {
  const recipe = fx.completeRecipe(learnedSteps());
  const projectId = fx.newProject();
  const seen = await stageAsking(projectId, { env: "1" });
  assert.equal(seen.autoSubmit, false, "a learned recipe with the marker was allowed to submit with nobody's approval");
  assert.equal(seen.runApproval, null);
  const reasons = declineReasons(projectId);
  assert.match(reasons, /no named person approved this run/);
  assert.doesNotMatch(reasons, /recipe shape/, "the shape should no longer be a reason — the approval is");
  const direct = repo.automaticSubmitRefusals(db, { recipeId: recipe.id, runApproval: null, runId: "run-x", env: { PORTAL_ALLOW_FINAL_SUBMIT: "1" }, filingDoor: { url: fx.FIXTURE_DOOR } });
  assert.deepEqual(direct, ["no named person approved this run"], "the only refusal on a door-verified learned recipe with the switch on must be the missing approval");
});

await check("MUST-EXCLUDE: the learned shape with the marker and a named approval, PORTAL_ALLOW_FINAL_SUBMIT unset → never allowed to click the final submit", async () => {
  const recipe = fx.completeRecipe(learnedSteps());
  const projectId = fx.newProject();
  const approval = approve(projectId);
  const seen = await stageAsking(projectId, { env: null, approvalId: approval.id });
  assert.equal(seen.autoSubmit, false, "an approved run filed with PORTAL_ALLOW_FINAL_SUBMIT unset");
  assert.equal(seen.runApproval, null, "the bot was handed an approval the process switch forbids");
  assert.match(declineReasons(projectId), /PORTAL_ALLOW_FINAL_SUBMIT is not 1/);
  const direct = repo.automaticSubmitRefusals(db, { recipeId: recipe.id, runApproval: { approver: "A. Person", runId: "run-y" }, runId: "run-y", env: {}, filingDoor: { url: fx.FIXTURE_DOOR } });
  assert.deepEqual(direct, ["PORTAL_ALLOW_FINAL_SUBMIT is not 1 on this process"]);
});

await check("MUST-EXCLUDE: a learned recipe with a mid-flow flagged Submit, two terminal flagged submits, or the marker AFTER the submit → still refused on recipe shape, even approved with PORTAL_ALLOW_FINAL_SUBMIT=1", () => {
  const submit = (): RecipeStep => ({ action: "click", phase: "review", selector: { text: "Submit Application" }, isFinalSubmit: true, note: "final submit" } as RecipeStep);
  const marker = (): RecipeStep => ({ action: "stopForReview", phase: "review" } as RecipeStep);
  const shapes: Array<[name: string, steps: RecipeStep[]]> = [
    // The learner's helper used for a mid-flow submit: steps keep coming after it.
    ["a mid-flow flagged Submit", (() => { const st = fx.fills(2); pushFinalSubmitBehindReviewMarker(st, submit()); return [...st, ...fx.fills(2)]; })()],
    ["two terminal flagged submits", (() => { const st = fx.fills(3); pushFinalSubmitBehindReviewMarker(st, submit()); return [...st, submit()]; })()],
    ["the marker after the submit", [...fx.fills(3), submit(), marker()]],
  ];
  for (const [name, steps] of shapes) {
    const recipe = fx.completeRecipe(steps);
    const refusals = repo.automaticSubmitRefusals(db, { recipeId: recipe.id, runApproval: { approver: "A. Person", runId: "run-z" }, runId: "run-z", env: { PORTAL_ALLOW_FINAL_SUBMIT: "1" }, filingDoor: { url: fx.FIXTURE_DOOR } });
    assert.ok(refusals.some((r) => /^recipe shape/.test(r)), `${name}: not refused on recipe shape — refusals: ${JSON.stringify(refusals)}`);
    assert.equal(mayClickFinalSubmit({ envAllows: true, runApproval: { approver: "A. Person", runId: "r" }, runId: "r", stepIsTerminalFlagged: true, recipeShapeValid: isRecipeShapeValid(steps) }), false, `${name}: the bot's click gate allowed it`);
  }
});

await check("BOT SIDE: on the learned valid shape the bot's own click gate is false without the approval, and false without the switch", () => {
  const shapeOk = isRecipeShapeValid(learnedSteps());
  assert.equal(shapeOk, true);
  assert.equal(mayClickFinalSubmit({ envAllows: finalSubmitEnvAllows({ PORTAL_ALLOW_FINAL_SUBMIT: "1" }), runApproval: null, runId: "r", stepIsTerminalFlagged: true, recipeShapeValid: shapeOk }), false);
  assert.equal(mayClickFinalSubmit({ envAllows: finalSubmitEnvAllows({}), runApproval: { approver: "A. Person", runId: "r" }, runId: "r", stepIsTerminalFlagged: true, recipeShapeValid: shapeOk }), false);
  assert.equal(mayClickFinalSubmit({ envAllows: finalSubmitEnvAllows({ PORTAL_ALLOW_FINAL_SUBMIT: "1" }), runApproval: { approver: "A. Person", runId: "r" }, runId: "r", stepIsTerminalFlagged: true, recipeShapeValid: shapeOk }), true, "control: all conditions hold");
});

finish("autoSubmitLearnedMarker");
