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
//   (E5) only a NAMED person's write that is still the NEWEST write of the field confirms it: a person
//        edit then a machine edit is "read, please confirm" again; an unnamed review-queue answer
//        (sign-in off) or a legacy "dashboard" row confirms nothing; a named one does.
//   (E6) the approve route refuses a MISSING form input even with every tick given.
//   (E7) a tick binds to what the person confirms: a secret field's machine change needs a new tick
//        (rule 2: its value is never shown or hashed), and a pending question's text is on the to-do.
//   (P2e) the emailed-application door (#667): an unticked homeowner to-do stays a draft, never sent;
//        fully ticked, the same filing is sent.
//   (T)  table-driven: every data-gap QC field row that is a form input, left empty, is a MISSING to-do
//        whose refusal fires on every filing its form belongs to — an empty field is never tickable.
// KILLS: (K1a) drop unconfirmedTodos at the portal door → (P2a); (K1b) at the email door → (P2e);
// (K2) personFields back to DISTINCT any human_verified row → (E5a); (K3) drop the "not a person"
// actor names → (E5c); (K4) drop the approve route's missing lines → (E6); (K5) drop the secret's
// revision from the hash → (E7a); (K6) drop the pending questions from the text → (E7b).
//   (E8) the snapshot is asked directly (Helm's review of PR #571): an in-scope form input left empty
//        is a MISSING to-do and refuses Stage with qc_results and human_review_items wiped.
// KILL (K7): drop the snapshot loop in buildPolicyTodos → all three (E8) refusals fail.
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

// ── (E5) #421: only a named person's NEWEST write confirms ─────────────────────────────────────────
const todoState = (id: string) => todosOf(id).find((x) => x.id === HOMEOWNER_TODO)?.state ?? null;
await check("(E5a) MUST-EXCLUDE: a person's edit, then a MACHINE edit — the field is 'read, please confirm' again and the sheet asks for the tick", () => {
  const id = readHomeowner();
  repo.updateProject(db, id, { owner: "Replay Owner Corrected" } as never, { editedBy: "A. Person" });
  assert.equal(todoState(id), null, "setup: the person's edit did not confirm it");
  repo.updateProject(db, id, { owner: "Machine Changed Name" } as never, { changeSource: "bill reader" });
  assert.equal(todoState(id), "read_unconfirmed", JSON.stringify(todosOf(id).map((x) => [x.id, x.state])));
  assert.ok(fx.acknowledgeAll(id, null).items.some((i) => i.id === HOMEOWNER_TODO), "the sheet does not ask for the homeowner tick");
});

await check("(E5b) MUST-PASS companion: person, machine, then the person again — confirmed", () => {
  const id = readHomeowner();
  repo.updateProject(db, id, { owner: "Replay Owner Corrected" } as never, { editedBy: "A. Person" });
  repo.updateProject(db, id, { owner: "Machine Changed Name" } as never, { changeSource: "bill reader" });
  repo.updateProject(db, id, { owner: "Replay Owner Final" } as never, { editedBy: "A. Person" });
  assert.equal(todoState(id), null, JSON.stringify(todosOf(id).map((x) => [x.id, x.state])));
});

const homeownerQuestion = (id: string, notes = "The bill names a different account holder.") => {
  const itemId = `hri-${id}-${Math.random().toString(36).slice(2, 8)}`;
  const ts = new Date().toISOString();
  db.run("INSERT INTO human_review_items (id, project_id, issue_type, field_name, parser_value, llm_suggested_value, source_excerpt, status, notes, created_at, updated_at) VALUES (?, ?, 'Value conflict', 'homeownerName', '', '', '', 'pending', ?, ?, ?)",
    [itemId, id, notes, ts, ts]);
  return itemId;
};
await check("(E5c) MUST-EXCLUDE: an UNNAMED review-queue answer (sign-in off) or a legacy 'dashboard' row confirms nothing; a named answer does", () => {
  const id = readHomeowner();
  repo.humanVerify(db, id, { reviewItemId: homeownerQuestion(id), action: "approve", fieldValue: "Replay Owner Unnamed", verifiedBy: "" });
  assert.equal(todoState(id), "read_unconfirmed", "an unnamed click confirmed the field");
  const legacy = readHomeowner();
  db.run("INSERT INTO extracted_fields (id, project_id, field_name, field_value, previous_value, source_file_id, source_method, confidence, human_verified, changed_by, notes, created_at) VALUES (?, ?, 'homeownerName', ?, NULL, NULL, 'human', 1, 1, 'dashboard', '', ?)",
    [`legacy-${legacy}`, legacy, String(projectOf(legacy).homeownerName ?? ""), new Date().toISOString()]);
  assert.equal(todoState(legacy), "read_unconfirmed", "a legacy 'dashboard' row confirmed the field");
  const named = readHomeowner();
  repo.humanVerify(db, named, { reviewItemId: homeownerQuestion(named), action: "approve", fieldValue: "Replay Owner Named", verifiedBy: "A. Person" });
  assert.equal(todoState(named), null, "a named person's review-queue answer did not confirm the field");
});

// ── (E6) the approve route and a missing form input ──────────────────────────────────────────────
await check("(E6) MUST-EXCLUDE: the approve route refuses an empty homeowner even with every tick given", () => {
  const id = fx.newProject({ owner: "" });
  const out = repo.approvalAcknowledgementRefusals(db, projectOf(id), null, fx.acknowledgeAll(id, null));
  assert.ok(out.problems.some((p) => /^not on file: Homeowner name/.test(p)), JSON.stringify(out.problems));
});

// ── (E7) the tick binds to what the person confirms ──────────────────────────────────────────────
await check("(E7a) a secret field (account): its value is never shown or hashed, and a machine change after the tick needs a new tick", () => {
  const id = fx.newProject({
    parseReview: { door: "email_intake", recordedAt: "2026-12-01T00:00:00.000Z", flags: [], conflicts: [], visionPages: [], visionFields: [], pagesNotRead: [],
      uncertain: [{ field: "accountNumber", value: "", kind: "text", reason: "one reading", saved: true }] },
  } as never);
  const t = todosOf(id).find((x) => x.id === "todo:field:accountNumber");
  assert.equal(t?.state, "read_unconfirmed", JSON.stringify(todosOf(id).map((x) => [x.id, x.state])));
  const account = String(projectOf(id).accountNumber ?? "");
  assert.ok(account.length > 3, "setup: no account on file");
  assert.ok(!t!.text.includes(account), "the account number is in the to-do text");
  const acks = fx.acknowledgeAll(id, "nem");
  assert.deepEqual(todoProblems(todosOf(id), acks, planSetBinding(db, id), "nem"), [], "setup: the full tick set does not cover the account");
  repo.updateProject(db, id, { accountNumber: "5550001112" } as never, { changeSource: "bill reader" });
  const probs = todoProblems(todosOf(id), acks, planSetBinding(db, id), "nem");
  assert.ok(probs.some((p) => /changed since it was acknowledged: Account/i.test(p)), JSON.stringify(probs));
});

await check("(E7b) a to-do raised by a pending review question shows that question, and a changed question needs a new tick", () => {
  const id = readHomeowner();
  const itemId = homeownerQuestion(id, "The bill names a different account holder.");
  const t = todosOf(id).find((x) => x.id === HOMEOWNER_TODO);
  assert.match(t?.text ?? "", /Open question \(Value conflict\): The bill names a different account holder\./, t?.text);
  const acks = fx.acknowledgeAll(id, null);
  db.run("UPDATE human_review_items SET notes = ? WHERE id = ?", ["The permit names a third person.", itemId]);
  const probs = todoProblems(todosOf(id), acks, planSetBinding(db, id), null);
  assert.ok(probs.some((p) => /changed since it was acknowledged: Homeowner name/.test(p)), JSON.stringify(probs));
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

// ── (P2e) the emailed-application door (#667) ────────────────────────────────────────────────────
{
  const fe = await import("../src/filingEmail");
  const ufl = await import("../src/utilityFilingLookup");
  const ADDRESS = "interconnections@utility-example.com";
  const PAGE = "https://www.utility-example.com/solar/apply";
  const QUOTE = `Email your completed application and attachments to ${ADDRESS}.`;
  const sent: string[] = [];
  fe.setFilingEmailSenderForTests(async (to) => { sent.push(to); });
  const emailReady = (id: string) => {
    const saved = ufl.saveUtilityFilingLookup(db, {
      state: "OR", utility: "PGE", lookedUpAt: new Date().toISOString(),
      filing: { value: { name: "email", url: null }, sourceUrl: PAGE, quote: QUOTE, origin: "lookup" },
      program: { value: "net_metering", sourceUrl: PAGE, quote: "Net metering program", origin: "lookup" },
    } as never);
    assert.equal(saved.saved, true, `setup: the lookup row was not written (${saved.reason})`);
    const r = fe.setFilingEmail(db, fe.authorityForTrack(projectOf(id), "nem")!, { address: ADDRESS, sourceUrl: PAGE, quote: QUOTE }, "A. Person");
    assert.equal(r.saved, true, `setup: the filing email was not saved (${r.reason})`);
  };
  const emailRun = async (id: string, acks: ReturnType<typeof fx.acknowledgeAll>) => {
    const approval = repo.createRunApproval(db, { projectId: id, track: "nem", approver: "A. Person", approverUserId: null, acknowledgements: acks });
    process.env.FILING_EMAIL_ALLOW_SEND = "1";
    fx.stubRunner(async () => { throw new Error("the portal path ran on an email-channel track"); });
    try {
      await repo.prepareSubmission(db, id, "nem", true, undefined, approval.id);
    } finally {
      delete process.env.FILING_EMAIL_ALLOW_SEND;
    }
    return fe.listFilingEmailSends(db, id, "nem")[0];
  };
  try {
    await check("(P2e) MUST-PASS: on the email door an unticked homeowner to-do stays a DRAFT, never sent, saying why", async () => {
      const id = readHomeowner();
      emailReady(id);
      const before = sent.length;
      const row = await emailRun(id, without(fx.acknowledgeAll(id, "nem"), HOMEOWNER_TODO));
      assert.ok(row, "no filing email was staged");
      assert.equal(row.status, "draft", `the email door sent an unconfirmed form input: ${row.refusals.join(" | ")}`);
      assert.equal(sent.length, before, "a filing email was sent");
      assert.match(row.refusals.join(" | "), /Homeowner name: read, please confirm/);
    });
    await check("(P2e) MUST-PASS companion: fully ticked, the same filing is sent (a door nothing passes is an outage)", async () => {
      const id = readHomeowner();
      emailReady(id);
      const before = sent.length;
      const row = await emailRun(id, fx.acknowledgeAll(id, "nem"));
      assert.equal(row?.status, "sent", `refused: ${row?.refusals.join(" | ")}`);
      assert.equal(sent.length, before + 1);
    });
  } finally {
    fe.setFilingEmailSenderForTests(null);
    db.run("DELETE FROM utility_filing_lookups");
  }
}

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
      project: { parserSnapshot: {} } as never, findings: [], pendingItems: [], fieldWrites: new Map(), planSetUnreadable: null,
      qcRows: [{ ruleId: rule.ruleId, ruleName: rule.ruleName, qcStatus: "warning", message: "" }], scopeRuleIds: [],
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

// ── (E8) the snapshot is asked directly: no QC row, no review item (Helm's review of PR #571) ──────
await check("(E8) MUST-EXCLUDE (table-driven): with NO QC row and NO review item, every in-scope form-input row left empty is still a MISSING to-do on every filing its form belongs to; a row outside the job's scope is not", () => {
  let n = 0;
  for (const rule of qcFieldRules()) {
    if (!isDataGapRule(rule.ruleId)) continue;
    const neededBy = rowNeededBy(todoRowFor(rule.ruleId)!);
    if (!neededBy) continue;
    n += 1;
    const input = { project: { parserSnapshot: {} } as never, findings: [], pendingItems: [], fieldWrites: new Map(), planSetUnreadable: null, qcRows: [] };
    const todos = buildPolicyTodos({ ...input, scopeRuleIds: [rule.ruleId] }, []);
    assert.equal(todos.find((x) => x.field === rule.fieldName)?.state, "missing", `${rule.ruleId} with the rows wiped: ${JSON.stringify(todos)}`);
    for (const track of GATE_TRACKS) {
      const fullTicks = { planSet: null, items: todos.map((x) => ({ id: x.id, contentHash: x.contentHash })) };
      assert.equal(todoProblems(todos, fullTicks, null, track).length > 0, scopeHoldsTrack(neededBy, track), `${rule.ruleId} on ${track}`);
    }
    assert.deepEqual(buildPolicyTodos({ ...input, scopeRuleIds: [] }, []), [], `${rule.ruleId}: a row the job's scope does not run made a to-do`);
  }
  assert.ok(n >= 20, `only ${n} form-input rows were checked`);
});

for (const [label, overrides, field, name] of [
  ["module model", { moduleModel: "" }, "moduleModel", "Module model"],
  ["PV breaker", { pvBreaker: "" }, "pvBreaker", "PV breaker/OCPD"],
] as const) {
  await check(`(E8) MUST-EXCLUDE: an empty ${label} with qc_results and human_review_items WIPED is still refused at Stage, before any browser`, async () => {
    const id = fx.newProject(overrides);
    db.run("DELETE FROM qc_results WHERE project_id = ?", [id]);
    db.run("DELETE FROM human_review_items WHERE project_id = ?", [id]);
    assert.equal(todosOf(id).find((t) => t.id === `todo:field:${field}`)?.state, "missing", JSON.stringify(todosOf(id)));
    const before = runnerCalls;
    const err = await stageError(() => repo.prepareSubmission(db, id, "building"));
    assert.ok(err, `Stage went through with no ${label} and no QC rows`);
    assert.equal(err!.status, 409, err!.message);
    assert.equal(err!.details?.formInputsMissing, true, err!.message);
    const inputs = (err!.details?.missingRecipeInputs ?? []) as Array<{ label: string; fieldName: string | null }>;
    assert.ok(inputs.some((i) => i.label === name && i.fieldName === field), JSON.stringify(inputs));
    assert.equal(runnerCalls, before, "a browser run started");
  });
}

await check("(E8) a complete job with qc_results and human_review_items WIPED gets no new to-do and still stages", async () => {
  const id = fx.newProject();
  db.run("DELETE FROM qc_results WHERE project_id = ?", [id]);
  db.run("DELETE FROM human_review_items WHERE project_id = ?", [id]);
  assert.deepEqual(todosOf(id).filter((t) => t.state === "missing"), []);
  const err = await stageError(() => repo.prepareSubmission(db, id, "building"));
  assert.equal(err, null, `a complete job was refused: ${err?.message}`);
});

finish("citePolicyS1Todos");
