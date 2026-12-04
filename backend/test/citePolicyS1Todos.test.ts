// #510 S1 — KEELIX'S OWN DATA GAPS LEAVE PLAN REVIEW AND GO ONTO THE APPROVAL SHEET.
//
// The check-policy table names the critical field rows, the reviewer's core-field findings and the
// knowledge gaps as Keelix's own data / knowledge gaps (rule R2): never a plan-review hold. A strictness
// run found them holding 25 of 27 plan sets the agencies approved. The design's S1 row, pinned here on
// invented jobs (the stage fixture's scratch DB, no portal, no model):
//
// MUST-PASS
//   (P1) an empty homeowner name does not hold the permit gate, and Stage refuses at form fill (the
//        form-input precondition, in the missingRecipeInputs shape).
//   (P2) an Approve & auto-submit with an unticked "read, please confirm" homeowner to-do stops at
//        review, saying why (never a click); with every item ticked the same run is allowed.
//   (P3) a job with no plan document uploaded is held on every track, in every state (plan-set-absent).
// MUST-EXCLUDE
//   (E1) an uploaded plan set whose text read failed is a "not readable" to-do, never a hold.
//   (E2) an empty account number never refuses a permit Stage (with or without a bill on file).
//   (E3) a Keelix-filled solar checklist never holds — pinned in stagingFilledFormsNotMissing.test.ts.
//   (E4) Approve without ticking leaves a to-do unconfirmed (#421): the approve route refuses, Approve
//        writes nothing onto the field, a tick confirms only its own item, and a value changed after
//        the tick needs a new one.
//   (T)  table-driven: every data-gap QC field row that is a form input, left empty, is a MISSING to-do
//        whose refusal fires on every filing its form belongs to — an empty field is never tickable.
// KILL: drop the to-do problems from the list prepareSubmission hands automaticSubmitRefusals (its existing
// `unacknowledgedSinceApproval` input; the pinned gate function is unchanged) → (P2a) fails.
//
// Run: npx tsx backend/test/citePolicyS1Todos.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";
import type { PolicyTodo, SubmittalTrackType } from "../../shared/src/types";

const fx = await setupStageFixture("cite-policy-s1-todos");
const { db, repo } = fx;
fx.verifyDoor();
fx.completeRecipe();
const docs = await import("../src/projectDocuments");
const { buildPolicyTodos } = await import("../src/policyTodos");
const { qcFieldRules, isDataGapRule } = await import("../src/qc");
const { todoRowFor, rowNeededBy } = await import("../src/checkPolicy");
const { todoProblems, planSetBinding } = await import("../src/approvalReviewItems");
const { scopeHoldsTrack, GATE_TRACKS } = await import("../src/gateScope");

const projectOf = (id: string) => repo.getProjectDetail(db, id).project;
const todosOf = (id: string): PolicyTodo[] => repo.reviewerGateReportFor(db, projectOf(id)).todos ?? [];
const gateOf = (id: string) => repo.getSubmitGateReport(db, id);
const gateHoldsTrack = (id: string, track: SubmittalTrackType) =>
  gateOf(id).checks.filter((c) => c.status === "blocker" && (c.holds ? c.holds.some((h) => h.tracks.includes(track)) : true));
async function stageError(fn: () => Promise<unknown>): Promise<{ status?: number; message: string; details?: Record<string, unknown> } | null> {
  try { await fn(); return null; } catch (err) {
    const e = err as { status?: number; statusCode?: number; message?: string; details?: Record<string, unknown>; data?: Record<string, unknown> };
    return { status: e.status ?? e.statusCode, message: String(e.message ?? err), details: e.details ?? e.data };
  }
}
let runnerCalls = 0;
fx.stubRunner(async () => { runnerCalls += 1; return { portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null, steps: [{ ok: true, message: "staged" }] }; });

// ── (P1) empty homeowner ─────────────────────────────────────────────────────────────────────────
await check("(P1) MUST-PASS: an empty homeowner name does not hold the permit gate (QC, review items, reviewer, gate)", () => {
  const id = fx.newProject({ owner: "" });
  const d = repo.getProjectDetail(db, id);
  assert.equal(d.project.homeownerName ?? "", "", "setup: the homeowner is on file");
  assert.equal(d.qcResults.some((q) => q.ruleId === "critical.homeowner" && q.qcStatus === "fail"), false, "QC still fails on a data gap");
  assert.equal(d.humanReviewItems.filter(repo.isCriticalReviewItem).some((i) => i.fieldName === "homeownerName"), false, "the homeowner item is still critical");
  const f = repo.reviewerGateReportFor(db, d.project).findings.find((x) => x.id === "reviewer.core.homeowner");
  assert.ok(f, "no reviewer.core.homeowner finding");
  assert.equal(f!.severity, "callout");
  assert.equal(f!.policyFrom, "blocker");
  for (const t of ["building", "electrical", "permit"] as const) {
    assert.deepEqual(gateHoldsTrack(id, t).map((c) => c.id), [], `${t}: the gate still holds on a data gap`);
  }
  const todo = todosOf(id).find((t) => t.id === "todo:field:homeownerName");
  assert.equal(todo?.state, "missing");
  assert.equal(todo?.neededBy, "all");
});

await check("(P1) MUST-PASS: and Stage refuses at form fill, naming the field (missingRecipeInputs shape), before any browser", async () => {
  const id = fx.newProject({ owner: "" });
  const before = runnerCalls;
  const err = await stageError(() => repo.prepareSubmission(db, id, "building"));
  assert.ok(err, "Stage went through with no homeowner name");
  assert.equal(err!.status, 409, err!.message);
  assert.match(err!.message, /application form needs a value that is not on file — Homeowner name/);
  const inputs = (err!.details?.missingRecipeInputs ?? []) as Array<{ label: string; fieldName: string | null }>;
  assert.deepEqual(inputs.map((i) => [i.label, i.fieldName]), [["Homeowner name", "homeownerName"]]);
  assert.equal(runnerCalls, before, "a browser run started");
});

// ── (P2) auto-submit with a read-unconfirmed homeowner ──────────────────────────────────────────────
const readHomeowner = () => fx.newProject({
  parseReview: { door: "email_intake", recordedAt: "2026-12-01T00:00:00.000Z", flags: [], conflicts: [], visionPages: [], visionFields: [], pagesNotRead: [],
    uncertain: [{ field: "homeownerName", value: "", kind: "text", reason: "one reading", saved: true }] },
} as never);
const HOMEOWNER_TODO = "todo:field:homeownerName";
async function approvedRun(projectId: string, acknowledgements: ReturnType<typeof fx.acknowledgeAll> | null) {
  const approval = repo.createRunApproval(db, { projectId, track: "permit", approver: "A. Person", approverUserId: null, acknowledgements });
  process.env.PORTAL_ALLOW_FINAL_SUBMIT = "1";
  let seen: { autoSubmit?: boolean } = {};
  fx.stubRunner(async (_r, _p, _f, _d, _files, options) => {
    seen = { autoSubmit: options?.autoSubmit };
    return { portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null, steps: [{ ok: true, message: "staged" }] };
  });
  try {
    await repo.prepareSubmission(db, projectId, undefined, true, undefined, approval.id);
  } finally {
    delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
  }
  const declined = fx.audits("portal.auto_submit_declined").filter((a) => a.project_id === projectId)
    .flatMap((a) => (JSON.parse(a.details).reasons as string[]));
  return { seen, declined };
}
const without = (acks: ReturnType<typeof fx.acknowledgeAll>, id: string) => ({ ...acks, items: acks.items.filter((i) => i.id !== id) });

await check("(P2) premise: the read homeowner is a 'read, please confirm' to-do every filing's form needs, and it is tickable", () => {
  const id = readHomeowner();
  const t = todosOf(id).find((x) => x.id === HOMEOWNER_TODO);
  assert.equal(t?.state, "read_unconfirmed", JSON.stringify(todosOf(id).map((x) => [x.id, x.state])));
  assert.match(t!.text, /On file: "Replay Owner \d+"/);
  assert.ok(fx.acknowledgeAll(id, null).items.some((i) => i.id === HOMEOWNER_TODO), "the sheet does not ask for the tick");
});

await check("(P2a) MUST-PASS: an auto-submit with the homeowner to-do unticked stops at review, saying why", async () => {
  const id = readHomeowner();
  const { seen, declined } = await approvedRun(id, without(fx.acknowledgeAll(id, null), HOMEOWNER_TODO));
  assert.equal(seen.autoSubmit, false, "an unconfirmed form input was handed to the bot for a click");
  assert.ok(declined.some((r) => /does not cover this filing's open review items/.test(r) && /Homeowner name: read, please confirm/.test(r)), JSON.stringify(declined));
});

await check("(P2b) MUST-PASS companion: with every item ticked the same run is allowed (a gate nothing passes is an outage)", async () => {
  const id = readHomeowner();
  const { seen, declined } = await approvedRun(id, fx.acknowledgeAll(id, null));
  assert.equal(seen.autoSubmit, true, `the fully ticked run was refused: ${JSON.stringify(declined)}`);
});

// ── (E4) #421 ─────────────────────────────────────────────────────────────────────────────────────
await check("(E4) MUST-EXCLUDE: Approve without ticking — the approve route refuses, naming the to-do", () => {
  const id = readHomeowner();
  const acks = without(fx.acknowledgeAll(id, null), HOMEOWNER_TODO);
  const out = repo.approvalAcknowledgementRefusals(db, projectOf(id), null, acks);
  assert.ok(out.problems.some((p) => /not acknowledged: Homeowner name: read, please confirm/.test(p)), JSON.stringify(out.problems));
});

await check("(E4) MUST-EXCLUDE: an approval minted without the tick writes nothing onto the field; the to-do stays unconfirmed", () => {
  const id = readHomeowner();
  repo.createRunApproval(db, { projectId: id, track: "permit", approver: "A. Person", approverUserId: null, acknowledgements: without(fx.acknowledgeAll(id, null), HOMEOWNER_TODO) });
  const personRows = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM extracted_fields WHERE project_id = ? AND human_verified = 1", [id]);
  assert.equal(Number(personRows?.n), 0, "Approve recorded a person's check on a field");
  assert.equal(todosOf(id).find((x) => x.id === HOMEOWNER_TODO)?.state, "read_unconfirmed");
});

await check("(E4) a tick confirms its own item only: ticking the homeowner leaves the homeowner-email to-do open", () => {
  const id = readHomeowner();
  const all = fx.acknowledgeAll(id, null);
  assert.ok(all.items.some((i) => i.id === "todo:finding:reviewer.submit.homeowner-email"), "setup: no homeowner-email to-do on the sheet");
  const only = { ...all, items: all.items.filter((i) => i.id === HOMEOWNER_TODO) };
  const probs = todoProblems(todosOf(id), only, planSetBinding(db, id), null);
  assert.ok(probs.some((p) => /Homeowner email/.test(p)), JSON.stringify(probs));
  assert.equal(probs.some((p) => /Homeowner name/.test(p)), false, JSON.stringify(probs));
});

await check("(E4) the tick binds to the value shown: a value changed after the tick (not by a person) needs a new tick", () => {
  const id = readHomeowner();
  const acks = fx.acknowledgeAll(id, null);
  repo.updateProject(db, id, { owner: "Replay Owner Changed" } as never, { changeSource: "bill reader" });
  const probs = todoProblems(todosOf(id), acks, planSetBinding(db, id), null);
  assert.ok(probs.some((p) => /changed since it was acknowledged: Homeowner name/.test(p)), JSON.stringify(probs));
});

await check("(E4) a NAMED PERSON's change confirms the field (#421): the to-do is gone", () => {
  const id = readHomeowner();
  repo.updateProject(db, id, { owner: "Replay Owner Corrected" } as never, { editedBy: "A. Person" });
  assert.equal(todosOf(id).some((x) => x.id === HOMEOWNER_TODO), false, JSON.stringify(todosOf(id).map((x) => [x.id, x.state])));
});

// ── (P3) no plan document ────────────────────────────────────────────────────────────────────────
await check("(P3) MUST-PASS: no plan document uploaded holds every track in every state (gate), Oregon, Texas, Vermont", () => {
  for (const [state, city] of [["OR", "Portland"], ["TX", "Austin"], ["VT", "Burlington"]] as const) {
    const id = repo.createProject(db, { clientId: fx.client.id, owner: `No Plans ${state}`, street: "9 Paper Lane", city, state, zip: "00000", ahj: city, utility: "Sample Utility" } as never).project.id;
    const c = gateOf(id).checks.find((x) => x.id === "plan-set-absent");
    assert.equal(c?.status, "blocker", `${state}: ${JSON.stringify(c)}`);
    const held = new Set((c!.holds ?? []).flatMap((h) => h.tracks));
    for (const t of GATE_TRACKS) assert.ok(held.has(t), `${state}: ${t} not held`);
  }
});

await check("(P3) MUST-PASS: and Stage refuses on it, before any browser", async () => {
  const id = repo.createProject(db, { clientId: fx.client.id, owner: "No Plans Stage", street: "10 Paper Lane", city: "Portland", state: "OR", zip: "97201", ahj: "Portland", utility: "PGE" } as never).project.id;
  const err = await stageError(() => repo.prepareSubmission(db, id, "building"));
  assert.equal(err?.status, 409, err?.message);
  assert.equal(err?.details?.planSetAbsent, true, err?.message);
});

// ── (E1) unreadable plan set ──────────────────────────────────────────────────────────────────────
await check("(E1) MUST-EXCLUDE: a plan set whose text read failed is a 'not readable' to-do, never a hold", async () => {
  const id = fx.newProject();
  const row = db.get<{ id: string; stored_path: string }>("SELECT id, stored_path FROM project_documents WHERE project_id = ? AND doc_type = 'plan_set'", [id])!;
  await docs.extractDocumentText(db, row.id, row.stored_path);
  // The upload's own read may be the one in flight: wait for it to land.
  let stored = "";
  for (let i = 0; i < 200 && !stored; i++) {
    stored = String(db.get<{ t: string }>("SELECT extracted_text AS t FROM project_documents WHERE id = ?", [row.id])?.t ?? "");
    if (!stored) await new Promise((r) => setTimeout(r, 50));
  }
  assert.match(stored, /no text layer/, `setup: the read did not fail (${JSON.stringify(stored.slice(0, 60))})`);
  const t = todosOf(id).find((x) => x.id === "todo:plan-set-unreadable");
  assert.ok(t, JSON.stringify(todosOf(id).map((x) => x.id)));
  assert.equal(t!.neededBy, undefined, "an unreadable set is not a form input");
  const g = gateOf(id);
  assert.equal(g.checks.find((c) => c.id === "plan-set-absent")?.status, "pass");
  assert.notEqual(g.checks.find((c) => c.id === "qc-human-review")?.status, "blocker");
  assert.deepEqual(gateHoldsTrack(id, "building").map((c) => c.id), [], "the unreadable set held the building permit");
});

// ── (E2) empty account ────────────────────────────────────────────────────────────────────────────
await check("(E2) MUST-EXCLUDE: an empty account number never refuses a permit Stage (no bill on file)", async () => {
  const id = fx.newProject({ account: "" });
  const err = await stageError(() => repo.prepareSubmission(db, id, "building"));
  assert.equal(err, null, `the permit Stage was refused: ${err?.message}`);
  const nem = await stageError(() => repo.prepareSubmission(db, id, "nem"));
  assert.equal(nem?.status, 409, "the NEM stage went through with no account number");
});

await check("(E2) MUST-EXCLUDE: an empty account number never refuses a permit Stage (a bill IS on file)", async () => {
  const id = fx.newProject({ account: "" });
  docs.saveProjectDocument(db, id, { docType: "utility_bill", filename: "bill.pdf", contentType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% bill\n", "utf8"), source: "upload" });
  (await import("../src/qc")).runQcForProject(db, id);
  const err = await stageError(() => repo.prepareSubmission(db, id, "building"));
  assert.equal(err, null, `the permit Stage was refused: ${err?.message}`);
  const nem = await stageError(() => repo.prepareSubmission(db, id, "nem"));
  assert.equal(nem?.status, 409, "the NEM stage went through with no account number");
});

// ── (T) table-driven ──────────────────────────────────────────────────────────────────────────────
await check("(T) every data-gap QC form-input row, left empty, is a MISSING to-do that refuses every filing its form belongs to", () => {
  let n = 0;
  for (const rule of qcFieldRules()) {
    if (!isDataGapRule(rule.ruleId)) continue;
    const row = todoRowFor(rule.ruleId)!;
    const neededBy = rowNeededBy(row);
    if (!neededBy) continue;
    n += 1;
    const todos = buildPolicyTodos({
      project: { parserSnapshot: {} } as never, findings: [], pendingItems: [], personFields: new Set(), planSetUnreadable: null,
      qcRows: [{ ruleId: rule.ruleId, ruleName: rule.ruleName, qcStatus: "warning", message: "" }],
    }, []);
    const t = todos.find((x) => x.field === rule.fieldName);
    assert.equal(t?.state, "missing", `${rule.ruleId}: ${JSON.stringify(todos)}`);
    for (const track of GATE_TRACKS) {
      const fullTicks = { planSet: null, items: todos.map((x) => ({ id: x.id, contentHash: x.contentHash })) };
      const probs = todoProblems(todos, fullTicks, null, track);
      assert.equal(probs.length > 0, scopeHoldsTrack(neededBy, track), `${rule.ruleId} on ${track}: ${JSON.stringify(probs)}`);
    }
  }
  assert.ok(n >= 20, `only ${n} form-input rows were checked`);
});

finish("citePolicyS1Todos");
