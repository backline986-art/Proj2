// AN OLD DRAFT NEVER STOPS A RUN; A NEW APPLICATION TAKES THE DRAFT RECORD (#682, owner ruling
// 2026-12-07: "if you can re-open the draft as needed, good, but it shouldn't stop a new
// application; if a new one is started, the draft stuff goes to that one").
//
// Only the learner can open a project's existing draft (AutoLearnAdapter continueDraft, #302). With
// PORTAL_AUTOSEED off the NEM stage goes to the recipe replay, which cannot continue it. Before #682
// that stopped the stage before a browser opened; now the stage is the no-draft run. Pinned on the
// REAL prepareSubmission with only the browser stubbed:
//   (a) MUST PASS — a draft on record + PORTAL_AUTOSEED=0: the replay RUNS (a new application),
//       audited portal.draft_not_continued, and the replay's draft pre-check is told never to find
//       that number again (siteDraft.excludeNumbers);
//   (b) MUST PASS — the run reached the portal, so the record goes to the new application:
//       openPortalDraftFor now answers null, a portal.draft_superseded row names the old draft, and
//       the old draft_created row is still there (history, never deleted);
//   (c) MUST PASS — the new application's own draft, once recorded, is the one later runs follow
//       (openPortalDraftFor answers it; the old number stays excluded);
//   (d) a run that never reached the portal (every step failed at sign-in) leaves the record where
//       it was: the draft is still on record for the next stage to try again;
//   (e) no draft on record: the replay runs as before, nothing audited, nothing excluded;
//   (f) MUST EXCLUDE — a FILED track still refuses (the duplicate-filing guard), a draft on record or
//       not: no new application, nothing superseded.
//   (g) MUST EXCLUDE (#682 review) — the recorded draft a fallback run sets aside was submitted by hand
//       outside Keelix (no filing recorded here): the replay is handed that number to READ (excludeNumbers;
//       its pre-check stops, existing_draft_filed — replayCloseMessage (a3)), and its filed report records
//       nothing as a draft, supersedes nothing and is audited portal.existing_draft_filed;
//   (h) MUST EXCLUDE (#682 review) — the final-submit gate for a fallback run is never computed more
//       permissively than for the draft run it replaced: a recorded draft the stage does not continue
//       (the data-gaps fallback) still has the gate asked with NO recipe (nemStageDraftDecision; that
//       branch is held earlier by the stage's data gates, so it is pinned on the decision itself).
//   (i) MUST EXCLUDE (#682 review) — a hand-coded actor (PowerClerkAdapter, OregonEPermittingAdapter) reads
//       no application list, so it can never read the recorded draft's status: it never starts a new
//       application for a project with a draft on record (nemDraftActorDecision "stop"); the replay
//       falls back (it reads the row first); the learner continues.
//
// (The draft's own data gaps — account, meter, name on the bill, address — no longer stop a stage
// either, but every one of them is held earlier by the stage's own data gates, so no fixture project
// reaches that branch through prepareSubmission.)
// KILL TESTS: drop `&& existingDraft.filed !== true` in repository.ts → (g) fails; make gateAsksRecipe
// `!continue` in nemStageDraftDecision → (h) fails; make the hand-coded actors "fallback" in
// nemDraftActorDecision → (i) fails;
// restore the `nemDraft && (runActorLabel === …)` stop in repository.ts → (a) fails;
// drop the supersedePortalDraft call after the run → (b) fails; drop the supersession check in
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
  assert.match(String(d.why), /PORTAL_AUTOSEED is off/);
  assert.deepEqual(lastSiteDraft?.excludeNumbers, ["NEM-90017"], `siteDraft=${JSON.stringify(lastSiteDraft)}`);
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
  const full = { accountNumber: "1234567890", meterNumber: "987654321", homeownerName: "Jo Sample", projectAddress: "1 Main St" };
  const gaps = draftMod.nemStageDraftDecision(rec, { ...full, meterNumber: "" });
  assert.equal(gaps.continue, null, "a draft whose continuation the project cannot validate was continued");
  assert.equal(gaps.fallback?.applicationNumber, "NEM-95000");
  assert.match(String(gaps.fallback?.why), /meter number/);
  assert.equal(gaps.gateAsksRecipe, false, "the data-gaps fallback had the gate judge the recipe — more permissive than the draft run it replaced");
  const cont = draftMod.nemStageDraftDecision(rec, full);
  assert.equal(cont.continue, rec);
  assert.equal(cont.fallback, null);
  assert.equal(cont.gateAsksRecipe, false);
  // Control: with no draft recorded, the gate judges the recipe that runs.
  const none = draftMod.nemStageDraftDecision(null, { ...full, meterNumber: "" });
  assert.deepEqual(none, { continue: null, fallback: null, gateAsksRecipe: true });
});

await check("(i) MUST EXCLUDE — an actor that reads no application list never starts a new application over a recorded draft", () => {
  for (const actor of ["PowerClerkAdapter", "OregonEPermittingAdapter"]) {
    for (const seed of [false, true]) {
      const d = draftMod.nemDraftActorDecision(actor, seed);
      assert.equal(d.kind, "stop", `${actor} (seed ${seed}) would start a new application without reading the recorded draft: ${JSON.stringify(d)}`);
    }
  }
  const replay = draftMod.nemDraftActorDecision("RecipeAdapter", false);
  assert.equal(replay.kind, "fallback");
  assert.match(String((replay as { why?: string }).why), /PORTAL_AUTOSEED is off/);
  assert.equal(draftMod.nemDraftActorDecision("RecipeAdapter", true).kind, "continue", "with the learner on, the learner continues the draft");
});

fx.stubRunner(null as never);
finish("portalDraftDispatch");
