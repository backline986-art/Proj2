// A TWO-PART PORTAL'S PART 1 DRAFT IS RESUMED (owner ruling 2026-12-08, answering the PSE question:
// "Yeah, stuff like PSE we can keep it working"). A draft made by the recipe's STAMPED draft-creating
// submit (#330: the server-owned portal_recipe_draft_submits row, written only by portalDraft.ts) is
// continued into its next part on the next stage, like a signature-held draft — never by a portal's
// name. Every other draft still starts a new application (#683). The stamp never authorises a final
// submit, and the final-submit gate is asked with no recipe for the resumed draft.
//
// Pinned on the REAL prepareSubmission (browser and learner stubbed):
//   (a) MUST PASS — a draft recorded off a person's click of the recipe's last step, healed and
//       stamped for the page's tenant: the record says so (madeByStampedSubmit), and with the learner
//       on the next stage RESUMES it — the learner is handed the draft as required, keptFor
//       two_part, its number and next form, no signature wait; the replay never runs; nothing set
//       aside or superseded;
//   (a3) MUST PASS — the replay's own stamped click (recipeId null, stampRecipeId) is recorded the same;
//   (b) the learner off: the stage stops before a browser opens, named as a two-part draft (never a
//       signature wording), and the record stays where it was;
//   (c) MUST EXCLUDE — an unstamped draft (no recipe; a status-only read of the stamped recipe's
//       portal; another tenant; another clicked label) starts a new application, audited
//       portal.draft_not_continued;
//   (d) MUST EXCLUDE — a filed track refuses (the duplicate-filing guard), stamped draft or not;
//   (e) MUST EXCLUDE — the stamp never authorises a final submit: an approved run with
//       PORTAL_ALLOW_FINAL_SUBMIT=1 and a verified door over a stamped draft is DECLINED (the gate is
//       asked with no recipe), never allowed, and the learner is not armed to submit.
//
// KILL TESTS: drop the `twoPartKept` term in nemStageDraftDecision → (a), (a3-stage), (b) fail; record
// stampedSubmit on any recipe-bearing draft without the stamp-row check → (c) fails; make
// gateAsksRecipe `!continue` → (e) fails.
// Run: npx tsx backend/test/portalDraftTwoPart.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("portal-draft-two-part");
const newJob = () => fx.newProject({ invOutputW: "1.35" } as never);
const { db, repo, recipes } = fx;
const draftMod = await import("../src/portalDraft");
process.env.PORTAL_AUTOSEED = "0";

const PORTAL = "https://pge.powerclerk.example/MvcAccount/Login";
const TENANT = "pge.powerclerk.example";
// THE NEM RECIPE ON FILE, recorded through Part 1: its flagged terminal click is Part 1's Submit.
const rec0 = recipes.startPortalRecording(db, {
  scopeType: "utility", state: "OR", ahj: "Portland", utility: "PGE", portalUrl: PORTAL, portalPlatform: "powerclerk", createdBy: "test",
});
const recipe = recipes.savePortalRecipeSteps(db, rec0.id, [...fx.fills(3), fx.REVIEW, { ...fx.FINAL, selector: { text: "Submit" }, note: "Part 1 submit" }],
  { status: "complete", notes: "Auto-learned and verified (high confidence)." });
const recipeId = recipe.id;

const PART2 = "Interconnection Application - Part 2";
const record = (projectId: string, applicationNumber: string, over: Partial<Parameters<typeof draftMod.recordPortalDraft>[1]> = {}, draftOver: Record<string, unknown> = {}) =>
  draftMod.recordPortalDraft(db, {
    projectId, track: "nem", source: "learn", recipeId,
    draft: { applicationNumber, nextForm: PART2, evidence: "Your draft application has been created.", strength: "created", clickedLabel: "Submit", tenantKey: TENANT, ...draftOver } as never,
    ...over,
  });
const ofProject = (action: string, projectId: string) => fx.audits(action).filter((a) => a.project_id === projectId);

let runnerCalls = 0;
let lastRunnerOptions: Record<string, unknown> | null = null;
const REACHED = { portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null, steps: [{ ok: true, message: "Human review required. AUTOMATION HAS STOPPED.", data: { finalSubmitClicked: false } }] };
fx.stubRunner(async (_r, _p, _v, _d, _f, options) => { runnerCalls += 1; lastRunnerOptions = (options ?? {}) as Record<string, unknown>; return REACHED; });
const autoLearn = await import("../src/autoLearn");
let learnCalls = 0;
let lastLearnInput: Record<string, unknown> | null = null;
autoLearn.setAutoLearnSeamsForTests({ learnPortal: (async (input: Record<string, unknown>) => {
  learnCalls += 1;
  lastLearnInput = input;
  return { ok: false, portalName: "stub", steps: [], reviewScreen: { fields: [], bodyTextSnippet: "" }, finalSubmitRecorded: false, pageCount: 0, pauseReason: null, message: "stub learn: nothing walked" };
}) as never });

const withLearner = async <T>(fn: () => Promise<T>): Promise<T> => {
  process.env.PORTAL_AUTOSEED = "1";
  try { return await fn(); } finally { process.env.PORTAL_AUTOSEED = "0"; }
};

await check("setup: a person's click of Part 1's Submit heals and stamps the recipe for the page's tenant", () => {
  const projectId = newJob();
  const healed = record(projectId, "NEM-70001");
  assert.equal(healed.healed, true, healed.why);
  const stamp = draftMod.draftSubmitStampForReplay(db, recipeId, recipes.getPortalRecipe(db, recipeId)!.steps ?? []);
  assert.equal(stamp?.tenantKey, TENANT, "the heal did not stamp the step");
  const open = draftMod.openPortalDraftFor(db, projectId, "nem");
  assert.equal(open?.madeByStampedSubmit, true, "the record does not say the stamped submit made the draft");
});

await check("(a) MUST PASS — a stamped Part 1 draft is RESUMED into its next part by the learner", async () => {
  const projectId = newJob();
  record(projectId, "NEM-70002");
  assert.equal(draftMod.openPortalDraftFor(db, projectId, "nem")?.madeByStampedSubmit, true);
  runnerCalls = 0; learnCalls = 0; lastLearnInput = null;
  await withLearner(() => repo.prepareSubmission(db, projectId, "nem"));
  assert.equal(runnerCalls, 0, "the replay ran a new application over a two-part draft");
  assert.equal(learnCalls, 1, `the learner did not resume the draft (run: ${JSON.stringify(fx.latestRun(projectId))?.slice(0, 500)})`);
  const cd = (lastLearnInput?.continueDraft ?? null) as Record<string, unknown> | null;
  assert.ok(cd, "the learner was not handed the draft");
  assert.equal(cd.required, true);
  assert.equal(cd.keptFor, "two_part");
  assert.equal(cd.applicationNumber, "NEM-70002");
  assert.equal(cd.nextForm, PART2);
  assert.equal(cd.awaitingSignature, undefined, "a two-part draft was treated as waiting on a signature");
  assert.equal(ofProject("portal.draft_not_continued", projectId).length, 0, "the two-part draft was set aside");
  assert.equal(ofProject(draftMod.DRAFT_SUPERSEDED_ACTION, projectId).length, 0, "the two-part draft's record was superseded");
  assert.equal(draftMod.openPortalDraftFor(db, projectId, "nem")?.applicationNumber, "NEM-70002");
});

await check("(a3) MUST PASS — the replay's own stamped click records the same; without the stamp it does not", async () => {
  const projectId = newJob();
  draftMod.recordPortalDraft(db, {
    projectId, track: "nem", source: "replay", recipeId: null, stampRecipeId: recipeId,
    draft: { applicationNumber: "NEM-70003", nextForm: PART2, evidence: "created", strength: "created", clickedLabel: "Submit", tenantKey: TENANT },
  });
  assert.equal(draftMod.openPortalDraftFor(db, projectId, "nem")?.madeByStampedSubmit, true);
  runnerCalls = 0; learnCalls = 0;
  await withLearner(() => repo.prepareSubmission(db, projectId, "nem"));
  assert.equal(runnerCalls, 0);
  assert.equal(learnCalls, 1);
  const other = newJob();
  draftMod.recordPortalDraft(db, {
    projectId: other, track: "nem", source: "replay", recipeId: null,
    draft: { applicationNumber: "NEM-70004", nextForm: PART2, evidence: "created", strength: "created", clickedLabel: "Submit", tenantKey: TENANT },
  });
  assert.equal(draftMod.openPortalDraftFor(db, other, "nem")?.madeByStampedSubmit, false, "a draft with no stamped recipe in scope was marked stamped");
});

await check("(b) the learner off: the stage stops before a browser opens, named as a two-part draft", async () => {
  const projectId = newJob();
  record(projectId, "NEM-70005");
  runnerCalls = 0; learnCalls = 0;
  await repo.prepareSubmission(db, projectId, "nem");
  assert.equal(runnerCalls, 0, "a new application was started over a two-part draft");
  assert.equal(learnCalls, 0);
  const stop = ofProject("portal.draft_continuation_unavailable", projectId);
  assert.equal(stop.length, 1, "the stop was not audited");
  assert.equal(JSON.parse(stop[0].details).keptFor, "two_part");
  const msg = String(fx.latestRun(projectId)?.result_json ?? "");
  assert.match(msg, /first part/);
  assert.doesNotMatch(msg, /signature/i, "a two-part stop spoke of a signature");
  assert.equal(draftMod.openPortalDraftFor(db, projectId, "nem")?.applicationNumber, "NEM-70005");
});

await check("(c) MUST EXCLUDE — an unstamped draft starts a new application", async () => {
  const cases: Array<[string, () => void]> = [];
  const p1 = newJob(); cases.push([p1, () => record(p1, "NEM-71001", { recipeId: null })]);
  const p2 = newJob(); cases.push([p2, () => record(p2, "NEM-71002", { source: "replay" }, { strength: "status" })]);
  const p3 = newJob(); cases.push([p3, () => record(p3, "NEM-71003", { recipeId: null, stampRecipeId: recipeId, source: "replay" }, { tenantKey: "other.powerclerk.example" })]);
  const p4 = newJob(); cases.push([p4, () => record(p4, "NEM-71004", {}, { clickedLabel: "Save Draft" })]);
  const p5 = newJob(); cases.push([p5, () => record(p5, "NEM-71005", {}, { tenantKey: "" })]);
  for (const [projectId, write] of cases) {
    write();
    assert.equal(draftMod.openPortalDraftFor(db, projectId, "nem")?.madeByStampedSubmit, false, `${projectId}: an unstamped draft was marked stamped`);
    runnerCalls = 0; learnCalls = 0;
    await withLearner(() => repo.prepareSubmission(db, projectId, "nem"));
    assert.equal(learnCalls, 0, `${projectId}: the learner resumed an unstamped draft`);
    assert.equal(runnerCalls, 1, `${projectId}: the replay did not start a new application`);
    assert.equal(ofProject("portal.draft_not_continued", projectId).length, 1, `${projectId}: not audited as set aside`);
  }
});

await check("(d) MUST EXCLUDE — a filed track refuses, a stamped draft on record or not", async () => {
  const projectId = newJob();
  record(projectId, "NEM-72000");
  db.run(
    `INSERT INTO submissions (id, project_id, submission_type, permit_type, status, submitted_at, created_at)
     VALUES (?, ?, 'portal', 'nem', 'submitted', ?, ?)`,
    [`sub-${projectId}`, projectId, "2999-01-01T00:00:00.000Z", "2999-01-01T00:00:00.000Z"],
  );
  runnerCalls = 0; learnCalls = 0;
  let refused = "";
  try { await withLearner(() => repo.prepareSubmission(db, projectId, "nem")); } catch (e) { refused = String((e as Error)?.message ?? e); }
  assert.equal(runnerCalls + learnCalls, 0, "a filed track was staged again");
  assert.match(refused, /already filed/, refused.slice(0, 200));
});

await check("(e) MUST EXCLUDE — the stamp never authorises a final submit: an approved resume is declined", async () => {
  const declined = (projectId: string) => ofProject("portal.auto_submit_declined", projectId).map((a) => JSON.parse(a.details));
  const allowed = (projectId: string) => ofProject("portal.auto_submit_allowed", projectId);
  process.env.PORTAL_ALLOW_FINAL_SUBMIT = "1";
  try {
    fx.verifyDoor({ scope: "utility", utility: "PGE", portalUrl: PORTAL });
    const decision = draftMod.nemStageDraftDecision({ applicationNumber: "NEM-1" }, false, true);
    assert.equal(decision.gateAsksRecipe, false, "the gate would judge the Part 1 recipe for a resumed two-part draft");
    assert.equal(decision.keptFor, "two_part");
    const projectId = newJob();
    record(projectId, "NEM-73000");
    const a = repo.createRunApproval(db, { projectId, track: "nem", approver: "Pat Approver" });
    learnCalls = 0; lastLearnInput = null;
    await withLearner(() => repo.prepareSubmission(db, projectId, "nem", true, false, a.id));
    assert.equal(allowed(projectId).length, 0, "an approved run was allowed to submit over a stamped Part 1 draft");
    const d = declined(projectId);
    assert.equal(d.length, 1);
    assert.equal(d[0].continuesDraft, "NEM-73000");
    assert.ok(d[0].reasons.some((r: string) => /no recorded recipe drives this run/.test(r)), JSON.stringify(d[0].reasons));
    assert.equal(learnCalls, 1);
    assert.notEqual(lastLearnInput?.allowFinalSubmit, true, "the learner was armed to submit");
    void lastRunnerOptions;
  } finally {
    delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
  }
});

fx.stubRunner(null as never);
autoLearn.setAutoLearnSeamsForTests({ learnPortal: null });
finish("portalDraftTwoPart");
