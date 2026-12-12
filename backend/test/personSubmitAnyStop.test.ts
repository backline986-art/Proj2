// #282 — A PERSON'S SUBMIT IS RECORDED WHATEVER THE RUN'S STOP REASON.
//
// Live 2026-11-23: three person-submits from windows the tool left open; one was recorded. A run that
// paused short of review (stopped_before_review) or failed at a step (the window kept for the person's
// fixes, portal-bot browserLeftOpenForFix) left its window open just as a run staged at review does,
// and the person filed from it. portal-bot now reads the person's submit in every such window; here,
// on the REAL prepareSubmission with only the browser stubbed (the window's capture fired after the
// stage returns, when a person's click lands), synthetic values:
//   (a) GUARD a paused run (stopped before review): a confident read files the track (run + submission
//       submitted, a tracking target, project submitted).
//   (b) GUARD a run that failed at a step with its window left for the fix: the same.
//   (c) a paused run: an UNSURE read holds its candidates on that run and the project's next step
//       offers them, naming that run; one confirm files the track and starts tracking.
//   (d) a failed fix-window run: the same, on the failed run.
//   (e) MUST-EXCLUDE a submitted run, and a correction-reopen run, never take candidates.
//   (f) a draft read off a FIX window's submit is recorded as a draft, never with the recipe (the page
//       the person submitted on was never reached by the replay: no #330 heal off it). MUST-PASS beside
//       it: a draft read off a paused run's window (one the replay handed over) still names the recipe.
//
// KILLS: recordSubmitCaptureCandidates back to "awaiting_human_submit only" → (c) (d) fail; nextStep
// offering candidates from the staged run only → (c) (d) fail; the draft write back to
// `recipeId: recipe?.id` → (f) fails. (a) (b) are GUARD pins, green before by design.
// Run: npx tsx backend/test/personSubmitAnyStop.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("person-submit-any-stop");
const { db, repo } = fx;
const { computeNextStep } = await import("../src/nextStep");

type Capture = Parameters<NonNullable<Parameters<typeof repo.setRecipeStageRunnerForTests>[0]>>[5] extends infer O
  ? O extends { onSubmitCaptured?: infer F } ? F : never : never;
type CaptureArg = Parameters<NonNullable<Capture>>[0];

// What portal-bot's runAdapter returns for a replay that stopped short of review, and for one that
// failed at a step and kept its window for the person.
const PAUSED = {
  portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: "stopped_before_review", browserLeftOpen: true,
  steps: [
    { ok: true, message: "Opened stub portal." },
    { ok: true, message: "Replayed 66 recorded step(s); STOPPED on \"Terms\" — NOT the review page.", pauseReason: "stopped_before_review", data: { stoppedBeforeReview: "Terms" } },
    { ok: true, message: "Human review required. The recipe did NOT stage the portal at its review screen. AUTOMATION HAS STOPPED.", data: { finalSubmitClicked: false, stoppedBeforeReview: true } },
  ],
};
const FIX_WINDOW = { ...fx.failingStep("Step 12 failed: the control is not on the page."), browserLeftOpen: true, browserLeftOpenForFix: true, fixAnchorStepIndex: 1 };

async function stageAndHoldWindow(projectId: string, result: Record<string, unknown>): Promise<NonNullable<Capture>> {
  let captured: Capture | undefined;
  fx.stubRunner(async (_recipe, _project, _values, _docs, _files, opts) => {
    captured = opts?.onSubmitCaptured as Capture;
    return result as never;
  });
  await repo.prepareSubmission(db, projectId);
  assert.ok(captured, "the stage handed the runner no onSubmitCaptured");
  return captured!;
}
const row = (sql: string, params: unknown[]) => db.get<Record<string, unknown>>(sql, params as never);
const targetOf = (projectId: string) => row("SELECT * FROM permit_check_targets WHERE project_id = ? AND active = 1 ORDER BY updated_at DESC LIMIT 1", [projectId]);
const submittedOf = (projectId: string) => db.query<Record<string, unknown>>("SELECT * FROM submissions WHERE project_id = ? AND status = 'submitted'", [projectId]);
const projectStatus = (projectId: string) => String(row("SELECT status FROM projects WHERE id = ?", [projectId])!.status);

const READ = (n: string): CaptureArg => ({ recordNumber: n, confidence: "high", source: "completion_page", reason: `Captured submission confirmation: ${n}.`, recordLink: "" });
const UNSURE: CaptureArg = {
  recordNumber: "", confidence: "low", source: "none", reason: "This page does not read as the application's completion: no record number recorded.", recordLink: "",
  candidates: [{ recordNumber: "APP-5550188", recordLink: "https://grid.example.test/Projects/View?ProjectId=5550188", source: "completion_page" }],
};
const DRAFT_CAPTURE: CaptureArg = {
  recordNumber: "", confidence: "low", source: "draft_created", reason: "the submit created draft NEM-90044", recordLink: "",
  draftCreated: { applicationNumber: "NEM-90044", nextForm: "Part 2", evidence: "Draft NEM-90044 created", strength: "created", clickedLabel: "Save and Continue", tenantKey: "fixture" },
};

fx.completeRecipe([...fx.fills(3), fx.REVIEW, fx.FINAL]);

for (const [tag, result, status] of [["(a) paused (stopped before review)", PAUSED, "paused_for_human"], ["(b) failed at a step, window left for the fix", FIX_WINDOW, "failed"]] as const) {
  await check(`${tag}: a confident read of the person's submit files the track and starts tracking`, async () => {
    const projectId = fx.newProject();
    const capture = await stageAndHoldWindow(projectId, result);
    const run = fx.latestRun(projectId)!;
    assert.equal(run.status, status, `setup: the run reads ${String(run.status)}`);
    capture(READ("187-26-000777-STR"));
    assert.equal(fx.latestRun(projectId)!.status, "submitted");
    assert.equal(submittedOf(projectId)[0]?.application_number, "187-26-000777-STR", "no filing recorded");
    assert.equal(targetOf(projectId)?.application_number, "187-26-000777-STR", "tracking did not start");
    assert.equal(projectStatus(projectId), "submitted");
  });
}

for (const [tag, result] of [["(c) paused (stopped before review)", PAUSED], ["(d) failed at a step, window left for the fix", FIX_WINDOW]] as const) {
  await check(`${tag}: an unsure read is held on that run, offered on the next step, and one confirm files it`, async () => {
    const projectId = fx.newProject();
    const capture = await stageAndHoldWindow(projectId, result);
    const run = fx.latestRun(projectId)!;
    capture(UNSURE);
    assert.equal(submittedOf(projectId).length, 0, "an unsure read was written as a filing");
    assert.ok(!targetOf(projectId), "an unsure read started tracking");
    const held = String(row("SELECT submit_capture_candidates FROM portal_runs WHERE id = ?", [run.id])!.submit_capture_candidates);
    assert.match(held, /APP-5550188/, `the candidate was dropped: run ${String(run.status)} holds ${JSON.stringify(held)}`);
    const cands = computeNextStep(db, projectId).recordCandidates ?? [];
    assert.deepEqual(cands.map((c) => c.recordNumber), ["APP-5550188"], "the next step does not offer it");
    assert.ok(cands.every((c) => c.runId === run.id), "a candidate names another run");
    repo.captureConfirmation(db, String(run.id), { applicationNumber: cands[0].recordNumber, recordLink: cands[0].recordLink, submittedBy: "confirmed from the next-step panel" });
    assert.equal(submittedOf(projectId)[0]?.application_number, "APP-5550188");
    assert.ok(targetOf(projectId), "the confirm started no tracking");
    assert.equal((computeNextStep(db, projectId).recordCandidates ?? []).length, 0, "the panel still offers a confirmed number");
  });
}

await check("(e) MUST-EXCLUDE a submitted run and a correction-reopen run never take candidates", async () => {
  const projectId = fx.newProject();
  const capture = await stageAndHoldWindow(projectId, PAUSED);
  const run = fx.latestRun(projectId)!;
  capture(READ("187-26-000778-STR"));
  assert.equal(repo.recordSubmitCaptureCandidates(db, String(run.id), UNSURE.candidates!, "late"), 0, "a submitted run took candidates");
  const other = fx.newProject();
  await stageAndHoldWindow(other, PAUSED);
  const reopen = fx.latestRun(other)!;
  db.run("UPDATE portal_runs SET run_type = 'correction_reopen' WHERE id = ?", [reopen.id]);
  assert.equal(repo.recordSubmitCaptureCandidates(db, String(reopen.id), UNSURE.candidates!, "reopen"), 0, "a correction reopen took candidates");
});

const draftAudit = (projectId: string) => {
  const a = fx.audits("portal.draft_created").filter((x) => x.project_id === projectId);
  assert.equal(a.length, 1, `expected one portal.draft_created audit, found ${a.length}`);
  return JSON.parse(a[0].details) as Record<string, unknown>;
};
await check("(f) a draft read off a FIX window's submit is recorded with no recipe (no #330 heal); a paused run's still names it", async () => {
  const fixProject = fx.newProject();
  (await stageAndHoldWindow(fixProject, FIX_WINDOW))(DRAFT_CAPTURE);
  const fixDraft = draftAudit(fixProject);
  assert.equal(fixDraft.applicationNumber, "NEM-90044");
  assert.equal(fixDraft.recipeId, null, `the fix window's draft was recorded against the recipe: ${String(fixDraft.recipeId)}`);
  assert.equal(submittedOf(fixProject).length, 0, "a draft was recorded as a filing");
  const pausedProject = fx.newProject();
  (await stageAndHoldWindow(pausedProject, PAUSED))(DRAFT_CAPTURE);
  const pausedDraft = draftAudit(pausedProject);
  assert.ok(typeof pausedDraft.recipeId === "string" && pausedDraft.recipeId.length > 0, "the handed-over window's draft lost its recipe");
});

finish("person-submit-any-stop");
