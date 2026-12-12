// EVERY RUN STARTS A NEW APPLICATION; A NEW APPLICATION TAKES THE DRAFT RECORD (#682, owner ruling
// 2026-12-07 "drafts don't matter"; #683, owner ruling 2026-12-08 "Always new"); A SIGNATURE-HELD DRAFT
// IS KEPT (#683, owner 2026-12-08 01:50Z "Keep that draft" — pinned in signatureResume.test (d2)).
//
// A recorded draft that waits on no customer signature is never continued, by any actor: the NEM stage
// is the no-draft run and starts a new application. Pinned on the REAL prepareSubmission with only the
// browser stubbed:
//   (a) MUST PASS — a draft on record + PORTAL_AUTOSEED=0: the replay RUNS (a new application),
//       audited portal.draft_not_continued, and the replay's draft pre-check is told the number to
//       READ, never to open (siteDraft.excludeNumbers);
//   (a2) MUST PASS (#683) — the same with the LEARNER ON: the draft is still not continued — the
//       replay runs a new application, the learner never drives the stage;
//   (b) MUST PASS — the run reached the portal, so the record goes to the new application:
//       openPortalDraftFor now answers null, a portal.draft_superseded row names the old draft, the
//       old draft_created row is still there (history, never deleted), and the run's notes say the
//       earlier draft was left on the portal untouched;
//   (c) MUST PASS — the new application's own draft, once recorded, is the one later runs set aside
//       next (openPortalDraftFor answers it; the old number stays excluded);
//   (d) a run that never reached the portal (every step failed at sign-in) leaves the record where
//       it was;
//   (e) no draft on record: the replay runs as before, nothing audited, nothing excluded;
//   (f) MUST EXCLUDE — a FILED track still refuses (the duplicate-filing guard), a draft on record or
//       not: no new application, nothing superseded.
//   (g) MUST EXCLUDE — the recorded draft a run sets aside was submitted by hand outside Keelix (no
//       filing recorded here): the replay is handed that number to READ (its pre-check stops,
//       existing_draft_filed — replayCloseMessage (a3)), and its filed report records nothing as a
//       draft, supersedes nothing and is audited portal.existing_draft_filed;
//   (h) MUST EXCLUDE — the final-submit gate for a new-application run is never computed more
//       permissively than for the draft run it replaced: a recorded draft the stage does not continue
//       still has the gate asked with NO recipe (nemStageDraftDecision) — end to end in
//       signatureResume.test (d): approved + PORTAL_ALLOW_FINAL_SUBMIT=1, still refused, never armed;
//   (i) the actor question is asked only for a signature-held draft: only the learner resumes one;
//       the replay with PORTAL_AUTOSEED off and the hand-coded adapters stop (they cannot resume it,
//       and a new application would send the customer a second signature request).
//
// KILL TESTS: drop `&& existingDraft.filed !== true` in repository.ts → (g) fails; make gateAsksRecipe
// `!continue` in nemStageDraftDecision → (h) fails; continue every recorded draft in
// nemStageDraftDecision (ignore signatureKept) → (a), (a2), (h) fail; drop the supersedePortalDraft call
// after the run → (b) fails; drop the run-notes line → (b) fails; drop the supersession check in
// openPortalDraftFor → (b) fails.
// Run: npx tsx backend/test/portalDraftDispatch.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("portal-draft-dispatch");
const { db, repo, recipes } = fx;
const draftMod = await import("../src/portalDraft");
process.env.PORTAL_AUTOSEED = "0";

// A complete NEM recipe for the fixture's utility, on a PowerClerk host (the utility track's own).
const nemRecipe = () => {
  const r = recipes.startPortalRecording(db, {
    scopeType: "utility", state: "OR", ahj: "Portland", utility: "PGE",
    portalUrl: "https://pge.powerclerk.example/MvcAccount/Login", portalPlatform: "powerclerk", createdBy: "test",
  });
  return recipes.savePortalRecipeSteps(db, r.id, [...fx.fills(3), fx.REVIEW, fx.FINAL], { status: "complete", notes: "Auto-learned and verified (high confidence)." });
};
const recordDraft = (projectId: string, applicationNumber: string) => draftMod.recordPortalDraft(db, {
  projectId, track: "nem", source: "learn",
  draft: { applicationNumber, nextForm: "Interconnection Application - Part 2", evidence: "synthetic", strength: "created" },
});
const ofProject = (action: string, projectId: string) => fx.audits(action).filter((a) => a.project_id === projectId);

let runnerCalls = 0;
let lastSiteDraft: { excludeNumbers?: string[] } | null = null;
const REACHED = { portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null, steps: [{ ok: true, message: "Human review required. AUTOMATION HAS STOPPED.", data: { finalSubmitClicked: false } }] };
let reply: Record<string, unknown> = REACHED;
fx.stubRunner(async (_recipe, _project, _values, _docs, _files, options) => {
  runnerCalls += 1;
  lastSiteDraft = ((options ?? {}) as { siteDraft?: { excludeNumbers?: string[] } }).siteDraft ?? null;
  return reply;
});
nemRecipe();
// The learner, stubbed: it must never drive a stage over a plain draft (a2). Counted, never a browser.
const autoLearn = await import("../src/autoLearn");
let learnCalls = 0;
autoLearn.setAutoLearnSeamsForTests({ learnPortal: (async () => {
  learnCalls += 1;
  return { ok: false, portalName: "stub", steps: [], reviewScreen: { fields: [], bodyTextSnippet: "" }, finalSubmitRecorded: false, pageCount: 0, pauseReason: null, message: "stub learn: nothing walked" };
}) as never });

const projectA = fx.newProject();
await check("(a) a draft on record with the learner off: the replay RUNS a new application, audited, the old number excluded", async () => {
  recordDraft(projectA, "NEM-90017");
  runnerCalls = 0; reply = REACHED;
  await repo.prepareSubmission(db, projectA, "nem");
  assert.equal(runnerCalls, 1, `the replay did not run (run: ${JSON.stringify(fx.latestRun(projectA))?.slice(0, 600)})`);
  assert.equal(ofProject("portal.draft_continuation_unavailable", projectA).length, 0, "the old stop's audit was written");
  const audits = ofProject("portal.draft_not_continued", projectA);
  assert.equal(audits.length, 1, "no draft_not_continued audit");
  const d = JSON.parse(audits[0].details);
  assert.equal(d.applicationNumber, "NEM-90017");
  assert.equal(d.newApplication, true);
  assert.match(String(d.why), /every run starts a new application/);
  assert.deepEqual(lastSiteDraft?.excludeNumbers, ["NEM-90017"], `siteDraft=${JSON.stringify(lastSiteDraft)}`);
});

await check("(a2) #683 the same with the LEARNER ON: the draft is not continued — the replay runs a new application", async () => {
  const projectId = fx.newProject();
  recordDraft(projectId, "NEM-90020");
  process.env.PORTAL_AUTOSEED = "1";
  runnerCalls = 0; learnCalls = 0; reply = REACHED;
  try { await repo.prepareSubmission(db, projectId, "nem"); } finally { process.env.PORTAL_AUTOSEED = "0"; }
  assert.equal(learnCalls, 0, "the learner drove the stage: the draft was continued");
  assert.equal(runnerCalls, 1, `the replay did not run (run: ${JSON.stringify(fx.latestRun(projectId))?.slice(0, 600)})`);
  const audits = ofProject("portal.draft_not_continued", projectId);
  assert.equal(audits.length, 1, "no draft_not_continued audit");
  assert.equal(JSON.parse(audits[0].details).applicationNumber, "NEM-90020");
  assert.deepEqual(lastSiteDraft?.excludeNumbers, ["NEM-90020"]);
  assert.equal(draftMod.openPortalDraftFor(db, projectId, "nem"), null, "the record did not go to the new application");
});

await check("(b) the run reached the portal: the record goes to the new application, the old one kept as history", async () => {
  assert.equal(draftMod.openPortalDraftFor(db, projectA, "nem"), null, "the old draft is still the track's open draft");
  const sup = ofProject(draftMod.DRAFT_SUPERSEDED_ACTION, projectA);
  assert.equal(sup.length, 1);
  const d = JSON.parse(sup[0].details);
  assert.equal(d.applicationNumber, "NEM-90017");
  assert.equal(d.track, "nem");
  assert.ok(d.draftRecordedAt, "the supersession does not name which record it replaced");
  assert.equal(ofProject(draftMod.DRAFT_CREATED_ACTION, projectA).length, 1, "the old draft's record was deleted");
  assert.deepEqual(draftMod.supersededDraftNumbers(db, projectA, "nem"), ["NEM-90017"]);
  const run = fx.latestRun(projectA);
  assert.match(String(run?.result_json ?? ""), /earlier draft NEM-90017 was left on the portal untouched/, `the run's notes do not say the earlier draft was left: ${String(run?.result_json ?? "").slice(0, 400)}`);
});

await check("(c) the new application's own draft is the one later runs follow; the old number stays excluded", async () => {
  recordDraft(projectA, "NEM-90555");
  assert.equal(draftMod.openPortalDraftFor(db, projectA, "nem")?.applicationNumber, "NEM-90555");
  assert.deepEqual(draftMod.supersededDraftNumbers(db, projectA, "nem"), ["NEM-90017"]);
  // A supersession that names the OLD record never hides the new one.
  assert.equal(draftMod.supersedePortalDraft(db, { projectId: projectA, track: "nem", applicationNumber: "NEM-90017", why: "late", source: "stage" }), null);
  assert.equal(draftMod.openPortalDraftFor(db, projectA, "nem")?.applicationNumber, "NEM-90555");
});

await check("(d) a run that never reached the portal leaves the record where it was", async () => {
  const projectId = fx.newProject();
  recordDraft(projectId, "NEM-91000");
  runnerCalls = 0;
  reply = { portalName: "stub", ok: false, finalSubmitClicked: false, pauseReason: null, steps: [{ ok: false, message: "Recipe login failed: net::ERR_NAME_NOT_RESOLVED" }] };
  await repo.prepareSubmission(db, projectId, "nem");
  assert.equal(runnerCalls, 1);
  assert.equal(ofProject(draftMod.DRAFT_SUPERSEDED_ACTION, projectId).length, 0, "a run that never reached the portal moved the record");
  assert.equal(draftMod.openPortalDraftFor(db, projectId, "nem")?.applicationNumber, "NEM-91000");
  reply = REACHED;
});

await check("(e) no draft on record: the NEM replay runs as before", async () => {
  const projectId = fx.newProject();
  runnerCalls = 0;
  await repo.prepareSubmission(db, projectId, "nem");
  assert.equal(ofProject("portal.draft_not_continued", projectId).length, 0);
  assert.equal(ofProject(draftMod.DRAFT_SUPERSEDED_ACTION, projectId).length, 0);
  assert.equal(runnerCalls, 1, `the replay did not run (run: ${JSON.stringify(fx.latestRun(projectId))?.slice(0, 600)})`);
  assert.deepEqual(lastSiteDraft?.excludeNumbers, []);
});

await check("(f) MUST EXCLUDE — a FILED track still refuses: no new application, nothing superseded", async () => {
  const projectId = fx.newProject();
  recordDraft(projectId, "NEM-93000");
  db.run(
    `INSERT INTO submissions (id, project_id, submission_type, permit_type, status, submitted_at, created_at)
     VALUES (?, ?, 'portal', 'nem', 'submitted', ?, ?)`,
    [`sub-${projectId}`, projectId, "2999-01-01T00:00:00.000Z", "2999-01-01T00:00:00.000Z"],
  );
  runnerCalls = 0;
  let refused = "";
  try { await repo.prepareSubmission(db, projectId, "nem"); } catch (e) { refused = String((e as Error)?.message ?? e); }
  assert.equal(runnerCalls, 0, `a filed track was staged again (run: ${JSON.stringify(fx.latestRun(projectId))?.slice(0, 400)})`);
  assert.equal(ofProject(draftMod.DRAFT_SUPERSEDED_ACTION, projectId).length, 0);
  assert.equal(ofProject("portal.draft_not_continued", projectId).length, 0);
  assert.match(refused, /already filed/, `the filed track was not refused by the duplicate-filing guard: ${refused.slice(0, 200)}`);
});

await check("(g) MUST EXCLUDE — a recorded draft a person submitted by hand stops the fallback: nothing recorded, nothing superseded", async () => {
  const projectId = fx.newProject();
  recordDraft(projectId, "NEM-94000");
  runnerCalls = 0;
  // What the replay's pre-check reports when the set-aside draft's row reads filed (RecipeAdapter.openSubmission).
  const why = "this project's own draft NEM-94000 reads as filed on the portal (its row says \"NEM-94000 Submitted - Under Utility Review\")";
  reply = {
    portalName: "stub", ok: false, finalSubmitClicked: false, pauseReason: null, stopReason: "existing_draft_filed",
    existingDraft: { applicationNumber: "NEM-94000", why, ambiguous: false, filed: true },
    steps: [{ ok: true, message: "Opened" }, { ok: false, message: `stub: Stopped before starting an application: ${why}.`, data: { existingDraft: { applicationNumber: "NEM-94000", why, ambiguous: false, filed: true }, stopReason: "existing_draft_filed" } }],
  };
  await repo.prepareSubmission(db, projectId, "nem");
  reply = REACHED;
  assert.equal(runnerCalls, 1);
  assert.ok(lastSiteDraft?.excludeNumbers?.includes("NEM-94000"), `the replay was not handed the set-aside number to read: ${JSON.stringify(lastSiteDraft)}`);
  assert.equal(ofProject(draftMod.DRAFT_SUPERSEDED_ACTION, projectId).length, 0, "a hand-filed draft was recorded as superseded");
  assert.equal(ofProject(draftMod.DRAFT_CREATED_ACTION, projectId).length, 1, "the filed draft was recorded again as this project's open draft");
  assert.equal(draftMod.openPortalDraftFor(db, projectId, "nem")?.applicationNumber, "NEM-94000");
  const filed = ofProject("portal.existing_draft_filed", projectId);
  assert.equal(filed.length, 1, "the filed stop was not audited");
  assert.equal(JSON.parse(filed[0].details).applicationNumber, "NEM-94000");
});

await check("(h) MUST EXCLUDE — a recorded draft the stage does not continue keeps the draft run's gate: no recipe judged", () => {
  const rec = { applicationNumber: "NEM-95000" };
  const plain = draftMod.nemStageDraftDecision(rec, false);
  assert.equal(plain.continue, null, "a draft that waits on no signature was continued (#683: every run starts a new application)");
  assert.equal(plain.fallback?.applicationNumber, "NEM-95000");
  assert.match(String(plain.fallback?.why), /every run starts a new application/);
  assert.equal(plain.gateAsksRecipe, false, "the new-application run had the gate judge the recipe — more permissive than the draft run it replaced");
  const kept = draftMod.nemStageDraftDecision(rec, true);
  assert.equal(kept.continue, rec, "a signature-held draft was not resumed");
  assert.equal(kept.fallback, null);
  assert.equal(kept.gateAsksRecipe, false);
  // Control: with no draft recorded, the gate judges the recipe that runs.
  for (const sig of [false, true]) assert.deepEqual(draftMod.nemStageDraftDecision(null, sig), { continue: null, fallback: null, gateAsksRecipe: true, keptFor: null });
});

await check("(i) a signature-held draft: only the learner resumes it; every other actor stops (never a new application)", () => {
  for (const actor of ["PowerClerkAdapter", "OregonEPermittingAdapter"]) {
    for (const seed of [false, true]) {
      const d = draftMod.nemDraftActorDecision(actor, seed);
      assert.equal(d.kind, "stop", `${actor} (seed ${seed}) would not stop for a signature-held draft: ${JSON.stringify(d)}`);
    }
  }
  const replay = draftMod.nemDraftActorDecision("RecipeAdapter", false);
  assert.equal(replay.kind, "stop");
  assert.match(String((replay as { why?: string }).why), /PORTAL_AUTOSEED is off/);
  assert.equal(draftMod.nemDraftActorDecision("RecipeAdapter", true).kind, "continue", "with the learner on, the learner resumes the draft");
});

fx.stubRunner(null as never);
autoLearn.setAutoLearnSeamsForTests({ learnPortal: null });
finish("portalDraftDispatch");
