// #580 — WHEN THE REQUIRED-DOCUMENT LIST CANNOT BE READ, THE FORM TO-DO FAILS CLOSED, AND SAYS "NOT CHECKED".
//
// The form to-dos (keelixFormTodos.test.ts) are read off documentInventory. That refuses, with a 503,
// when the AHJ process knowledge base is unreadable (ahjKnowledgeUnavailable.test.ts): it never
// reports an empty list. Here the to-do lane must not read that refusal as "no form is missing":
// one to-do says the forms could not be checked, on every permit filing, Approve & auto-submit refuses
// while it stands, and every other to-do stands beside it. Its words never claim a form is absent
// (an unknown is not "cannot fill it" and not "not on file").
//
// MUST-PASS  (U1) the to-do is there, missing, every permit filing's, titled "could not be checked".
//            (U2) the approve route and the one gate (automaticSubmitRefusals, fed the real
//                 todoProblems) refuse on every permit filing, in "not checked" words.
// MUST-EXCLUDE (U3) never on the utility filing; never worded "not on file" / "cannot fill it";
//            (U4) the job's other to-dos still stand.
//
// Run: npx tsx backend/test/keelixFormTodosUnreadable.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
// Set before the first knowledge read, after _isolate (which points this env at the shipped copy).
process.env.AHJ_PROCESS_REFERENCE_PATH = path.join(os.tmpdir(), `no-such-ahj-reference-${process.pid}.json`);
const { setupStageFixture, check, finish } = await import("./_stageFixture");
import type { SubmittalTrackType } from "../../shared/src/types";

const fx = await setupStageFixture("keelix-form-todos-unreadable");
const { db, repo } = fx;
fx.verifyDoor();
const { todoProblems, planSetBinding } = await import("../src/approvalReviewItems");
const { ahjProcessKnowledgeStatus } = await import("../src/processProfiles");
const { documentInventory } = await import("../src/requiredDocuments");

const recipe = fx.completeRecipe();
const id = fx.newProject({ city: "Brookfield", ahj: "Brookfield" });
const project = () => repo.getProjectDetail(db, id).project;
const todos = () => repo.reviewerGateReportFor(db, project()).todos ?? [];
const BASE: Parameters<typeof repo.automaticSubmitRefusals>[1] = {
  recipeId: recipe.id, runApproval: { approver: "A. Person", runId: "run-580u" }, runId: "run-580u", env: { PORTAL_ALLOW_FINAL_SUBMIT: "1" }, filingDoor: { url: fx.FIXTURE_DOOR },
};
const PERMIT_TRACKS: Array<SubmittalTrackType | null> = ["building", "electrical", "combo", "permit", "mpu", null];

await check("premise: the knowledge base is unreadable and documentInventory refuses (never an empty list)", () => {
  assert.equal(ahjProcessKnowledgeStatus().status, "unavailable");
  assert.throws(() => documentInventory(db, project()), /knowledge base is unreadable/i);
});

await check("(U1) MUST-PASS: one 'could not be checked' to-do, missing, every permit filing's", () => {
  const t = todos().find((x) => x.id === "todo:form:unreadable");
  assert.ok(t, JSON.stringify(todos().map((x) => x.id)));
  assert.equal(t!.state, "missing");
  assert.equal(t!.neededBy, "permit");
  assert.equal(t!.title, "Keelix's application forms: could not be checked");
  assert.match(t!.text, /could not be read/);
});

await check("(U2) MUST-PASS: the approve route and the one gate refuse on every permit filing, in 'not checked' words", () => {
  for (const track of PERMIT_TRACKS) {
    const route = repo.approvalAcknowledgementRefusals(db, project(), track, fx.acknowledgeAll(id, track)).problems;
    assert.ok(route.includes("not checked: Keelix's application forms: could not be checked (the required-document list could not be read; a tick cannot stand in for that check)"), `${track}: ${JSON.stringify(route)}`);
    const run = repo.automaticSubmitRefusals(db, { ...BASE, unacknowledgedSinceApproval: todoProblems(todos(), fx.acknowledgeAll(id, track), planSetBinding(db, id), track) });
    assert.equal(run.length, 1, `${track}: ${JSON.stringify(run)}`);
    assert.match(run[0], /^the approval does not cover this filing's open review items \(not checked: Keelix's application forms: could not be checked /);
  }
});

await check("(U3) MUST-EXCLUDE: never on the utility filing, and never worded as a form that is absent", () => {
  const route = repo.approvalAcknowledgementRefusals(db, project(), "nem", fx.acknowledgeAll(id, "nem")).problems;
  assert.equal(route.some((p) => /application forms/.test(p)), false, JSON.stringify(route));
  for (const track of PERMIT_TRACKS) {
    const lines = repo.approvalAcknowledgementRefusals(db, project(), track, fx.acknowledgeAll(id, track)).problems.filter((p) => /application forms/.test(p));
    for (const p of lines) assert.doesNotMatch(p, /not on file|cannot fill it|not there/, p);
  }
  const t = todos().find((x) => x.id === "todo:form:unreadable")!;
  assert.doesNotMatch(`${t.title} ${t.text}`, /not on file|cannot fill it/);
});

await check("(U4) MUST-EXCLUDE: the job's other to-dos still stand beside it", () => {
  const ids = todos().map((x) => x.id);
  assert.ok(ids.some((x) => x.startsWith("todo:finding:")), JSON.stringify(ids));
});

finish("keelixFormTodosUnreadable");
