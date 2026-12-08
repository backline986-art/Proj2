// THE LEARNER'S DRAFT FALLBACK (#682, owner ruling 2026-12-07: "if you can re-open the draft as
// needed, good, but it shouldn't stop a new application; if a new one is started, the draft stuff
// goes to that one").
//
// The learner (AutoLearnAdapter continueDraft) could not open the draft on record, went back to
// where it began and started a NEW application, and reports draftNotReopened. Through the REAL
// autoLearnPortal with only the browser walk and the LLM stubbed:
//   (a) MUST PASS — the track's draft goes to the new application: a portal.draft_superseded row
//       (source "learn") names the old record, openPortalDraftFor answers null, and the old
//       draft_created row is kept as history;
//   (b) MUST EXCLUDE — a learn that did NOT report a fallback leaves the draft on record;
//   (c) a fallback walk never replaces the COMPLETE recipe on file, even when it verifies (the walk
//       ran only because a draft was on record): the shared recipe's steps and version are unchanged.
//       Control: the same trusted walk without the fallback does replace it.
//
// KILL TESTS: drop the supersedePortalDraft call in autoLearn.ts → (a) fails; drop the
// `|| learn.draftNotReopened` guard → (c) fails.
// Run: npx tsx backend/test/draftFallbackLearn.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("draft-fallback-learn");
const { db, repo, recipes } = fx;
const autoLearn = await import("../src/autoLearn");
const llmMod = await import("../src/llm");
const draftMod = await import("../src/portalDraft");

let nextLearn: Record<string, unknown> = {};
const failedLearn = { ok: false, portalName: "stub", steps: [], reviewScreen: { fields: [], bodyTextSnippet: "" }, finalSubmitRecorded: false, pageCount: 0, pauseReason: null, message: "stub learn: nothing walked" };
autoLearn.setAutoLearnSeamsForTests({ learnPortal: (async () => ({ ...failedLearn, ...nextLearn })) as never });
const verified = {
  accurate: true, overallConfidence: "high" as const, issues: [], notes: "",
  matches: [
    { label: "Owner", expected: "x", found: "x", ok: true },
    { label: "Address", expected: "x", found: "x", ok: true },
    { label: "I certify", expected: "checked", found: "checked", ok: true },
  ],
};
const base = llmMod.createLLMProvider();
const fakeLlm = Object.assign(Object.create(base), {
  verifyPortalFill: async () => verified,
  verifyPortalFillVision: async () => verified,
  planPortalFields: async () => ({ fills: [], advanceIndex: null, navigateIndex: null, finalSubmitIndex: null, atReview: false, notes: "" }),
});
autoLearn.setAutoLearnSeamsForTests({ llm: () => fakeLlm });

const NEM_URL = "https://pge.powerclerk.example/MvcAccount/Login";
const recordDraft = (projectId: string, applicationNumber: string) => draftMod.recordPortalDraft(db, {
  projectId, track: "nem", source: "learn",
  draft: { applicationNumber, nextForm: "Interconnection Application - Part 2", evidence: "synthetic", strength: "created" },
});
const ofProject = (action: string, projectId: string) => fx.audits(action).filter((a) => a.project_id === projectId);

await check("(a) a learn that started a new application moves the draft record to it; the old record is kept", async () => {
  const projectId = fx.newProject();
  recordDraft(projectId, "NEM-90017");
  nextLearn = { draftNotReopened: { applicationNumber: "NEM-90017", why: "the recorded draft NEM-90017 is not on this list" } };
  await autoLearn.autoLearnPortal(db, projectId, { scope: "utility", portalUrl: NEM_URL, createdBy: "test" });
  const sup = ofProject(draftMod.DRAFT_SUPERSEDED_ACTION, projectId);
  assert.equal(sup.length, 1, "no supersession was recorded");
  const d = JSON.parse(sup[0].details);
  assert.equal(d.applicationNumber, "NEM-90017");
  assert.equal(d.source, "learn");
  assert.equal(draftMod.openPortalDraftFor(db, projectId, "nem"), null, "the old draft is still the track's open draft");
  assert.equal(ofProject(draftMod.DRAFT_CREATED_ACTION, projectId).length, 1, "the old record was deleted");
});

await check("(b) a learn that did not fall back leaves the draft on record", async () => {
  const projectId = fx.newProject();
  recordDraft(projectId, "NEM-91000");
  nextLearn = {};
  await autoLearn.autoLearnPortal(db, projectId, { scope: "utility", portalUrl: NEM_URL, createdBy: "test" });
  assert.equal(ofProject(draftMod.DRAFT_SUPERSEDED_ACTION, projectId).length, 0);
  assert.equal(draftMod.openPortalDraftFor(db, projectId, "nem")?.applicationNumber, "NEM-91000");
});

await check("(c) a verified fallback walk never replaces the complete recipe on file (control: without the fallback it does)", async () => {
  const projectId = fx.newProject();
  const project = repo.getProjectDetail(db, projectId).project;
  const replay = recipes.resolveRecipeFieldValues(db, project, "AHJ", "building");
  const keys = Object.keys(replay).filter((k) => String(replay[k] ?? "").trim() && !/acc(oun)?t|meter|ssn|passw/i.test(k)).slice(0, 6);
  assert.ok(keys.length >= 5, `fixture: need 5 bindable fields, got ${keys.join(",")}`);
  const trustedWalk = {
    ok: true, portalName: "Portland Permits", pageCount: 4, pauseReason: null, finalSubmitRecorded: true,
    reachedReview: true, filledSomething: true, message: "reached review",
    steps: [
      { action: "goto", value: fx.FIXTURE_DOOR, note: "entry url" },
      ...keys.map((k, i) => ({ action: "fill", selector: { name: `g${i}` }, field: k, note: k })),
      { action: "stopForReview", selector: {} },
      { action: "click", selector: { text: "Submit" }, isFinalSubmit: true, note: "final submit: Submit (recorded, NOT clicked)" },
    ],
    reviewScreen: { fields: [{ label: "Owner", value: "x" }], bodyTextSnippet: "Review your application before submitting." },
    reviewScreenshotBase64: "iVBORw0KGgo=",
    pageExitReads: { read: [2, 3, 4], unread: [] },
  };
  const onFile = fx.completeRecipe();
  const before = recipes.getPortalRecipe(db, onFile.id);
  nextLearn = { ...trustedWalk, draftNotReopened: { applicationNumber: "", why: "the draft could not be opened" } };
  const r = await autoLearn.autoLearnPortal(db, projectId, { scope: "ahj", portalUrl: fx.FIXTURE_DOOR, createdBy: "test" });
  const after = recipes.getPortalRecipe(db, onFile.id);
  assert.equal(after.version, before.version, `the complete recipe was re-versioned by a fallback walk (${r.status}: ${r.message})`);
  assert.equal(JSON.stringify(after.steps), JSON.stringify(before.steps), "the complete recipe's steps were replaced by a fallback walk");
  assert.equal(after.status, "complete");
  // Control: the same verified walk, no fallback, is a normal trusted re-learn and replaces it.
  nextLearn = { ...trustedWalk };
  const c = await autoLearn.autoLearnPortal(db, projectId, { scope: "ahj", portalUrl: fx.FIXTURE_DOOR, createdBy: "test" });
  assert.equal(c.status, "trusted", `control: the walk must be trusted (${c.message})`);
  assert.notEqual(JSON.stringify(recipes.getPortalRecipe(db, onFile.id).steps), JSON.stringify(before.steps), "control: the trusted walk did not replace the recipe — (c) proves nothing");
});

autoLearn.setAutoLearnSeamsForTests({ learnPortal: null, llm: null });
finish("draftFallbackLearn");
