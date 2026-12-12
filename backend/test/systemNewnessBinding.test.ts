// NEW VS EXISTING SYSTEM IS ANSWERED FROM THIS JOB AT EVERY BACKEND DOOR (#379).
//
// A shared recipe replayed its learn job's "Change to an existing system" into an "Application Type"
// select on a NEW-system job. Pinned on the REAL writers and binders (only the browser is stubbed):
//   SAVE   convertLiteralsToBoundFields binds the select literal and a radio check (read with its
//          section) to newOrExistingSystem; an answer naming neither side is dropped, named.
//   R10    bindRecipeForReplay rebinds an OLD literal (select or radio) to the key, and says when the
//          job's answer differs from the recorded one (P8).
//   GATE   recipeStageGaps / prepareSubmission stop BEFORE a browser opens when the job's answer is
//          unknown (P3, P4) or in conflict (P7), naming the question.
//   P7     a person's NEW answer through the intake link and the portal-questions panel lands under the
//          key, reaches the replay map, survives an unrelated edit, and never writes hasExistingSystem.
//   P8     a stamped (#330) NEM recipe whose stored steps hold "Change to an existing system": a NEW job
//          gets no draftSubmitStamp; an EXISTING job gets it as today.
//   E3     a recorded "New" in a "Type of Work" select is never bound to the key, by predicate or value.
//   E5     a "policy default:" radio stays literal.
//   E7     on a NEW job hasExistingSystem stays "" and an AHJ form checkbox rule on it stays unticked.
//
// Run: npx tsx backend/test/systemNewnessBinding.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import type { RecipeStep } from "../../shared/src/types";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("system-newness-binding");
const { db, repo, recipes } = fx;
const { bindRecipeForReplay, openPerJobQuestions } = await import("../src/recipeReplayBinding");
const { recipeStageGaps } = await import("../src/recipeStageGaps");
const intake = await import("../src/intakeRequests");
const draftMod = await import("../src/portalDraft");
const { checkboxRuleChecked } = await import("../src/ahjForms");
const { SYSTEM_NEWNESS_KEY, SYSTEM_NEWNESS_CONFLICT_KEY } = await import("../../shared/src/perJobQuestions");

const KEY = SYSTEM_NEWNESS_KEY;
const APP_TYPE_OPTIONS = ["New system", "Change to an existing system"];
const SECTION = "Is this a new installation or an addition to an existing system?";
const oldSelect = (): RecipeStep => ({ action: "select", phase: "fill", selector: { css: "#apptype", label: "Application Type" }, note: "Application Type", value: "Change to an existing system" } as RecipeStep);
const oldRadio = (): RecipeStep => ({ action: "check", phase: "fill", selector: { css: "#addExisting", label: "Addition to existing system" }, note: "Addition to existing system", fingerprint: { section: SECTION } } as RecipeStep);

const projectOf = (id: string) => repo.getProjectDetail(db, id).project;
const valuesOf = (id: string) => recipes.resolveRecipeFieldValues(db, projectOf(id), "powerclerk", "nem");
const bind = (id: string, steps: RecipeStep[]) => bindRecipeForReplay({ steps, portalUrl: "https://utility.example/apply", project: projectOf(id), fieldValues: valuesOf(id), track: "nem", borrowed: null, agency: null });

// ── SAVE ────────────────────────────────────────────────────────────────────
await check("SAVE an old select literal binds to the key and drops the literal", () => {
  const r = recipes.convertLiteralsToBoundFields([oldSelect()], {});
  assert.equal(r.steps[0].field, KEY);
  assert.equal(r.steps[0].value, undefined, "the learn job's answer was kept");
  assert.equal(r.steps[0].operatorItem, undefined);
});
await check("SAVE a radio check read with its section binds to the key and keeps the recorded option", () => {
  const r = recipes.convertLiteralsToBoundFields([oldRadio()], {});
  assert.equal(r.steps[0].field, KEY);
  assert.equal(r.steps[0].selector?.css, "#addExisting");
});
await check("SAVE an answer that names neither side is dropped with an operatorItem", () => {
  const step = { ...oldSelect(), value: "Other", options: ["New system", "Change to an existing system", "Other"] } as RecipeStep;
  const r = recipes.convertLiteralsToBoundFields([step], {});
  assert.equal(r.steps[0].field, KEY);
  assert.equal(r.steps[0].value, undefined);
  assert.equal(r.steps[0].operatorItem, recipes.SYSTEM_NEWNESS_OPERATOR_ITEM);
});
await check("E3 a recorded 'New' in a Type of Work select is never bound to the key — by predicate or by value", () => {
  const step = { action: "select", selector: { label: "Type of Work" }, note: "Type of Work", value: "New" } as RecipeStep;
  const r = recipes.convertLiteralsToBoundFields([step], { [KEY]: "New", [SYSTEM_NEWNESS_CONFLICT_KEY]: "" });
  assert.notEqual(r.steps[0].field, KEY);
  // A box holding the job's own answer text is never bound to the key BY VALUE (the value index skips it).
  const r2 = recipes.convertLiteralsToBoundFields([{ action: "fill", selector: { label: "Notes" }, note: "Notes", value: "New system" } as RecipeStep], { [KEY]: "New system" });
  assert.notEqual(r2.steps[0].field, KEY, "a value equal to the job's answer bound by value");
});
await check("the key and its conflict note are never offered to the planner as a binding target", async () => {
  const { plannerFieldView } = await import("../src/autoLearn");
  const view = plannerFieldView({ homeownerName: "A Person", [KEY]: "Existing system", [SYSTEM_NEWNESS_CONFLICT_KEY]: "x" });
  assert.deepEqual(Object.keys(view), ["homeownerName"]);
});
await check("a required control the recipe never recorded maps the job's answer onto its own options (unrecordedControls)", async () => {
  const { answerForUnrecordedControl } = await import("../../portal-bot/src/unrecordedControls");
  const control = { label: "Application Type", fieldType: "select", options: ["-- Select --", "New system", "Change to an existing system"] };
  assert.deepEqual(answerForUnrecordedControl(control as never, { [KEY]: "Existing system" }, "residential_nem" as never), { kind: "bound", key: KEY, value: "Change to an existing system" });
  assert.deepEqual(answerForUnrecordedControl(control as never, { [KEY]: "" }, "residential_nem" as never), { kind: "bound", key: KEY, value: "" });
});
await check("E5 a radio tick on a key the operator's standing answer settles (the disconnect distance 'Yes') stays as recorded at save and at replay", () => {
  const tick = { action: "check", selector: { css: "#distYes", label: "Yes" }, note: "Yes",
    fingerprint: { section: "Are the AC disconnect(s) for this installation within the state's required distance from the utility meter?" } } as RecipeStep;
  assert.deepEqual(recipes.convertLiteralsToBoundFields([tick], {}).steps, [tick]);
  const b = bind(fx.newProject(), [tick]);
  assert.equal(b.steps[0].field, undefined, "the standing-answer tick was rebound, so every job would stop for a person");
  // ...while a person-answered key's radio (ownership) is bound (radio support for every key a person answers).
  const own = { action: "check", selector: { label: "Customer-Owned" }, note: "Customer-Owned", fingerprint: { section: "Will the System be Customer-Owned or Third-Party Owned?" } } as RecipeStep;
  assert.equal(recipes.convertLiteralsToBoundFields([own], {}).steps[0].field, "ownershipModel");
});
await check("E1/E2/E5 a terms checkbox, a constant and a policy-default radio stay as recorded", () => {
  const steps = [
    { action: "check", selector: { label: "I agree to the terms and conditions" }, note: "I agree to the terms and conditions" },
    { action: "select", selector: { label: "Customer Type" }, note: "Customer Type", value: "Residential" },
    { action: "check", selector: { label: "No" }, note: "policy default: Do you propose to limit the export capacity? → No", fingerprint: { section: "Do you propose to limit the export capacity?" } },
  ] as RecipeStep[];
  const r = recipes.convertLiteralsToBoundFields(steps, {});
  assert.deepEqual(r.steps, steps);
});

// ── the job's answer in the replay map, P7, E7 ─────────────────────────────
const pNew = fx.newProject();
const pUnknown = fx.newProject();
const pEvidence = fx.newProject();
repo.updateProject(db, pEvidence, { existingDcKw: "4.2" } as never);
await check("a job with no answer and no evidence resolves unknown (\"\"), never NEW", () => {
  assert.equal(valuesOf(pUnknown)[KEY], "");
});
await check("affirmative existing-system evidence resolves EXISTING", () => {
  assert.equal(valuesOf(pEvidence).hasExistingSystem, "Yes");
  assert.equal(valuesOf(pEvidence)[KEY], "Existing system");
});

const QUESTION = { key: KEY, label: "Application Type", options: APP_TYPE_OPTIONS, kind: "bound-empty", classification: "per-job" };
intake.setPortalQuestionSource(() => [QUESTION]);
await check("P7 the intake link asks the question and stores a person's NEW answer under the key", async () => {
  const link = await intake.createIntakeRequest(db, pNew);
  assert.ok(link.questions.some((q) => q.key === KEY), `not asked: ${JSON.stringify(link.questions)}`);
  intake.submitIntakeRequest(db, link.token, { [KEY]: "New system", jobValue: "31,450", homeownerEmail: "owner@example.test", homeownerPhone: "5035550111" });
  const snap = projectOf(pNew).parserSnapshot as Record<string, unknown>;
  assert.equal(snap[KEY], "New system");
  assert.equal(valuesOf(pNew)[KEY], "New system");
});
await check("P7 ...and it survives a later unrelated project edit", () => {
  repo.updateProject(db, pNew, { homeownerPhone: "5035550199" } as never);
  assert.equal((projectOf(pNew).parserSnapshot as Record<string, unknown>)[KEY], "New system");
  assert.equal(valuesOf(pNew)[KEY], "New system");
});
await check("E7 on the NEW job hasExistingSystem stays \"\" (never \"No\") and an AHJ checkbox rule on it stays unticked", () => {
  const v = valuesOf(pNew);
  assert.equal(v.hasExistingSystem ?? "", "");
  assert.equal(String((projectOf(pNew).parserSnapshot as Record<string, unknown>).hasExistingSystem ?? ""), "");
  assert.equal(checkboxRuleChecked({ source: "snapshot.hasExistingSystem" } as never, String(v.hasExistingSystem ?? "")), false);
});
const pPanel = fx.newProject();
await check("P7 the portal-questions panel stores a person's NEW answer under the key", async () => {
  const res = await intake.answerPortalQuestions(db, pPanel, { [KEY]: "New system" }, "Panel Person");
  assert.deepEqual(res.written, [KEY]);
  assert.equal(valuesOf(pPanel)[KEY], "New system");
});
const pConflict = fx.newProject();
await check("P7 a NEW answer beside existing-system evidence is a named conflict: unknown in the replay map", async () => {
  await intake.answerPortalQuestions(db, pConflict, { [KEY]: "New system" }, "Panel Person");
  repo.updateProject(db, pConflict, { existingDcKw: "3.1" } as never);
  const v = valuesOf(pConflict);
  assert.equal(v[KEY], "");
  assert.match(v[SYSTEM_NEWNESS_CONFLICT_KEY], /existing system/i);
});
await check("the intake reads the key as the replay map does: evidence answers it (not asked), a conflict keeps it open (asked)", async () => {
  const asked = async (id: string) => (await intake.unansweredPortalQuestions(db, projectOf(id))).some((q) => q.key === KEY);
  assert.equal(await asked(pEvidence), false, "a job whose evidence answers EXISTING was asked");
  assert.equal(await asked(pConflict), true, "a job in conflict was not asked again");
  assert.equal(await asked(pUnknown), true, "an unknown job was not asked");
});
intake.setPortalQuestionSource(null);

// ── R10 and the stage gate ──────────────────────────────────────────────────
await check("P3 R10 rebinds an old select literal to the key; NEW job = a changed answer, EXISTING job = the same", () => {
  const onNew = bind(pNew, [oldSelect()]);
  assert.equal(onNew.steps[0].field, KEY);
  assert.equal(onNew.steps[0].value, undefined);
  assert.equal(onNew.perJobAnswerChanged, true);
  const onExisting = bind(pEvidence, [oldSelect()]);
  assert.equal(onExisting.steps[0].field, KEY);
  assert.ok(!onExisting.perJobAnswerChanged, "the same answer read as changed");
});
await check("P4 R10 rebinds an old radio literal (its section the question) and keeps the recorded option", () => {
  const b = bind(pNew, [oldRadio()]);
  assert.equal(b.steps[0].field, KEY);
  assert.equal(b.steps[0].selector?.css, "#addExisting");
  assert.equal(b.perJobAnswerChanged, true);
});
await check("R1 review: an old 'Existing Customer without Generation' select replays as recorded, and the gate asks nothing", () => {
  const step = { action: "select", phase: "fill", selector: { css: "#apptype", label: "Application Type" }, note: "Application Type", value: "Existing Customer without Generation" } as RecipeStep;
  const b = bind(pUnknown, [step]);
  assert.equal(b.steps[0].field, undefined, "rebound to the key");
  assert.equal(b.steps[0].value, "Existing Customer without Generation");
  assert.deepEqual(openPerJobQuestions(b.steps, valuesOf(pUnknown)), []);
  assert.ok(!recipeStageGaps(b.steps, valuesOf(pUnknown), {}).some((g) => g.kind === "question" && g.key === KEY));
});
await check("R1 review: an old 'new system at an existing site' select is rebound and carries its recorded option for a same-side tie", () => {
  const SITE_NEW = "This is a new generating system at an existing site.";
  const step = { action: "select", phase: "fill", selector: { css: "#svc", label: "Description of Service:" }, note: "Description of Service:", value: SITE_NEW } as RecipeStep;
  const onNew = bind(pNew, [step]);
  assert.equal(onNew.steps[0].field, KEY);
  assert.equal(onNew.steps[0].value, undefined);
  assert.equal(onNew.steps[0].recordedAnswer, SITE_NEW);
  assert.ok(!onNew.perJobAnswerChanged, "a NEW job read the recorded new-at-an-existing-site answer as changed");
  assert.equal(bind(pEvidence, [step]).perJobAnswerChanged, true);
  assert.equal(step.recordedAnswer, undefined, "the stored step was written");
});
await check("P3/P4 unknown job: the stage gate names the question (select by its label, radio by its section)", () => {
  const sel = bind(pUnknown, [oldSelect()]);
  assert.deepEqual(openPerJobQuestions(sel.steps, valuesOf(pUnknown)).map((q) => q.label), ["Application Type"]);
  const rad = bind(pUnknown, [oldRadio()]);
  const gaps = recipeStageGaps(rad.steps, valuesOf(pUnknown), {});
  assert.ok(gaps.some((g) => g.kind === "question" && g.key === KEY && g.label === SECTION), JSON.stringify(gaps));
});
await check("P7 conflict: the stage gate names the question WITH the conflict", () => {
  const b = bind(pConflict, [oldSelect()]);
  const qs = openPerJobQuestions(b.steps, valuesOf(pConflict));
  assert.equal(qs.length, 1);
  assert.match(qs[0].label, /^Application Type \(conflict: .*existing system/i);
});
await check("E5 a policy-default radio is not rebound at replay", () => {
  const step = { action: "check", selector: { label: "No" }, note: "policy default: Do you propose to limit the export capacity? → No", fingerprint: { section: "Do you propose to limit the export capacity?" } } as RecipeStep;
  assert.equal(bind(pUnknown, [step]).steps[0].field, undefined);
});

// ── P8: the #330 draft stamp, on the real prepareSubmission ─────────────────
const NEM_URL = "https://pgenm.powerclerk.com/MvcAccount/Login";
const stubbed = () => {
  const seen: { opts: Record<string, unknown> | null; called: number } = { opts: null, called: 0 };
  fx.stubRunner(async (_recipe, _project, _values, _docs, _files, opts) => {
    seen.called++;
    seen.opts = (opts ?? {}) as Record<string, unknown>;
    return { portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null,
      steps: [{ ok: true, message: "Opened stub portal." }, { ok: true, message: "Replayed.", data: { finalSubmitClicked: false } }] } as never;
  });
  return seen;
};
const armedNem = () => {
  const r = recipes.startPortalRecording(db, { scopeType: "utility", state: "OR", utility: "PGE", portalUrl: NEM_URL, portalPlatform: "powerclerk", createdBy: "test" });
  // Saved through the real writer as a recipe from BEFORE #379 would hold it: the literal, no field.
  const saved = recipes.savePortalRecipeSteps(db, r.id, [...fx.fills(2), oldSelect(), fx.REVIEW, fx.FINAL], { status: "complete", notes: "test" });
  const raw = JSON.parse(String(fx.recipeRow(saved.id).steps_json)) as RecipeStep[];
  if (raw[2].field) db.run("UPDATE portal_recipes SET steps_json = ? WHERE id = ?", [JSON.stringify(raw.map((s, i) => (i === 2 ? oldSelect() : s))), saved.id]);
  const h = draftMod.healDraftCreatingFinalSubmit(db, saved.id, { applicationNumber: "NEM-90379", nextForm: "Interconnection Application - Part 2",
    evidence: "Your draft application NEM-90379 has been created.", strength: "created", clickedLabel: "Submit Application", tenantKey: "pgenm.powerclerk.com" });
  assert.equal(h.healed, true, h.why);
  const stored = JSON.parse(String(fx.recipeRow(saved.id).steps_json)) as RecipeStep[];
  assert.equal(stored[2].value, "Change to an existing system", "the stored steps must hold the old literal");
  assert.ok(draftMod.draftSubmitStampForReplay(db, saved.id, stored), "the recipe is not stamped");
  return saved;
};
await check("P8 a NEW job (rebound to a different answer) is passed no draftSubmitStamp", async () => {
  armedNem();
  const p = fx.newProject();
  repo.updateProject(db, p, { [KEY]: "New system" } as never);
  const seen = stubbed();
  await repo.prepareSubmission(db, p, "nem" as never);
  assert.equal(seen.called, 1, "the NEM stage never reached the runner");
  assert.equal(seen.opts?.draftSubmitStamp ?? null, null, "a stamp seen with another answer was passed");
});
await check("P8 an EXISTING job (the same answer) is passed the stamp as today", async () => {
  armedNem();
  const p = fx.newProject();
  repo.updateProject(db, p, { existingDcKw: "4.2" } as never);
  const seen = stubbed();
  await repo.prepareSubmission(db, p, "nem" as never);
  assert.equal(seen.called, 1);
  assert.ok(seen.opts?.draftSubmitStamp, "the same answer lost the stamp");
});
await check("P3 an unknown job stops at the stage before a browser opens, naming the question; nothing filed", async () => {
  armedNem();
  const p = fx.newProject();
  const seen = stubbed();
  let msg = "";
  await repo.prepareSubmission(db, p, "nem" as never).catch((e: unknown) => { msg = String((e as Error)?.message ?? e); });
  assert.equal(seen.called, 0, "a browser was opened");
  assert.match(msg, /Application Type/, msg);
  assert.equal(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM submissions WHERE project_id = ? AND status = 'submitted'", [p])?.n ?? 0, 0);
  // THE STOP HAS A WAY OUT: the REAL question bank (no injected source) asks the question this old
  // recipe's literal holds; a person answers it on the panel, and the same stage then proceeds.
  const asked = (await intake.unansweredPortalQuestions(db, projectOf(p))).find((q) => q.key === KEY);
  assert.ok(asked, `the real bank does not ask it: ${JSON.stringify(await intake.unansweredPortalQuestions(db, projectOf(p)))}`);
  assert.ok(asked!.options.includes("New system"), JSON.stringify(asked));
  await intake.answerPortalQuestions(db, p, { [KEY]: "New system" }, "Panel Person");
  const again = stubbed();
  await repo.prepareSubmission(db, p, "nem" as never);
  assert.equal(again.called, 1, "the answered job still did not reach the runner");
  assert.equal(again.opts?.draftSubmitStamp ?? null, null, "a NEW answer against the recorded EXISTING kept the stamp");
});

// ── P5: the learn's stop reaches a person as a portal question ──────────────
await check("P5 a learn stopped at the question is read back by triage as a portal question, in the portal's words and options", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { blankPerJobQuestions } = await import("../src/runTriage");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "newness-triage-"));
  const question = { key: KEY, label: "Application Type", options: APP_TYPE_OPTIONS, control: "select" };
  fs.writeFileSync(path.join(dir, "events.jsonl"), `${JSON.stringify({ t: "x", type: "per_job_question_left", page: 1, key: KEY, question })}\n`);
  const qs = blankPerJobQuestions(dir);
  assert.deepEqual(qs.map((q) => [q.key, q.label, q.options.join("|")]), [[KEY, "Application Type", APP_TYPE_OPTIONS.join("|")]]);
  fs.rmSync(dir, { recursive: true, force: true });
});

finish("system-newness binding");
