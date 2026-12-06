// #580 — A MISSING KEELIX-SIDE APPLICATION FORM IS AN APPROVAL-SHEET TO-DO, NEVER A PLAN-REVIEW HOLD,
// AND APPROVE & AUTO-SUBMIT STILL REFUSES WHILE IT IS OPEN.
//
// The 2026-12-04 accuracy re-score: the solar checklist, the electrical application and the building
// application ("no fillable blank held", downloads off) read as QC errors and held 28 of the 36 held
// plan sets the agencies approved first time. Missing one is a gap in Keelix's paperwork, not a defect
// in the plan set. Helm's triage (2026-12-05): an approval-sheet to-do with its reason, never a plan-
// review hold, and Approve & auto-submit refuses while it is open (nothing files with a form missing),
// through the one gate. autoSubmitRefusalsListed.test.ts pins that no EXISTING refusal changed; this
// file shows the to-do ADDS one. Invented jobs on the stage fixture's scratch DB (no portal, no model):
// "Brookfield" is a made-up Oregon city on the state checklist; Coos Bay is a shipped agency profile
// whose curated electrical application has a free source and whose building application has none.
//
// MUST-PASS
//   (P1) downloads off: QC says the checklist as a WARNING row (never severity error): a to-do on the
//        approval sheet, why (downloads off, the source) and what to do; QC does not fail on it.
//   (P2) the gate report's to-dos carry it: `todo:form:solar_checklist`, missing, the building permit's.
//   (P3) the approval sheet lists it first, untickable, with its own action (never "enter the value").
//   (P4) the approve route refuses it with every tick given, on every filing that carries it.
//   (P5) THE ONE GATE: automaticSubmitRefusals fed the real todoProblems (its existing
//        `unacknowledgedSinceApproval` input) refuses with exactly one line more than the base (none).
//   (P6) each form holds the filings that carry it: the electrical application the electrical permit
//        (and a panel upgrade), the building application and the checklist the building permit; a
//        combination permit or a trackless stage carries every one.
//   (P7) a real approved run on such a job: Stage's own document gate refuses first (409, after its own
//        acquisition and fill), the browser never opens, nothing is clicked.
// MUST-EXCLUDE
//   (E1) a file the client supplies (the structural detail) is still an error row and never a form to-do.
//   (E2) downloads on: Stage downloads and fills the checklist itself: no to-do, no refusal (= the base).
//   (E3) the filled checklist on file (the real upload path): no to-do, no refusal (= the base).
//   (E4) an electrical-only filing and the utility filing are never refused for the building-side forms;
//        the utility filing for none.
//   (E5) the form-input Stage refusal never names a form (Stage acquires and fills it itself); a missing
//        FIELD still does, in its own words, and its approve-route line is unchanged.
//   (E6) two rows for one form slot are one to-do held by every filing either names (pure).
//
// Run: npx tsx backend/test/keelixFormTodos.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";
import type { SubmittalTrackType } from "../../shared/src/types";

const fx = await setupStageFixture("keelix-form-todos");
const { db, repo } = fx;
fx.verifyDoor();
const docs = await import("../src/projectDocuments");
const { runQcForProject } = await import("../src/qc");
const { todoProblems, planSetBinding } = await import("../src/approvalReviewItems");
const { buildPolicyTodos, missingFormInputs } = await import("../src/policyTodos");
const { scopeHoldsTrack } = await import("../src/gateScope");
const { personVerifiedFilingDoor } = await import("../src/submittalTracks");
const { buildApprovalSheet } = await import("../src/approvalSheet");

const projectOf = (id: string) => repo.getProjectDetail(db, id).project;
const todosOf = (id: string) => repo.reviewerGateReportFor(db, projectOf(id)).todos ?? [];
const TRACKS: Array<SubmittalTrackType | null> = ["building", "electrical", "combo", "permit", "mpu", "nem", null];
const CHECKLIST_LINE = /^not on file: Solar prescriptive checklist: Keelix cannot fill it yet \(a tick cannot confirm a form that is not there; /;

// The base every refusal is measured against: the clean fixture job's verified door and complete recipe
// with every condition holding (autoSubmitRefusalsListed: no refusal at all).
const recipe = fx.completeRecipe();
const door = personVerifiedFilingDoor(db, "building", projectOf(fx.newProject()));
type GateInput = Parameters<typeof repo.automaticSubmitRefusals>[1];
const BASE: GateInput = { recipeId: recipe.id, runApproval: { approver: "A. Person", runId: "run-580" }, runId: "run-580", env: { PORTAL_ALLOW_FINAL_SUBMIT: "1" }, filingDoor: door };
/** What the run hands the one gate for this job and track: the base, plus this filing's to-do problems
 *  against a person who ticked everything the sheet let them tick (prepareSubmission's unconfirmedTodos). */
const runRefusals = (id: string, track: SubmittalTrackType | null): string[] => repo.automaticSubmitRefusals(db, {
  ...BASE, unacknowledgedSinceApproval: todoProblems(todosOf(id), fx.acknowledgeAll(id, track), planSetBinding(db, id), track),
});
const routeProblems = (id: string, track: SubmittalTrackType | null): string[] =>
  repo.approvalAcknowledgementRefusals(db, projectOf(id), track, fx.acknowledgeAll(id, track)).problems;

await check("premise: the base refuses nothing", () => {
  assert.deepEqual(repo.automaticSubmitRefusals(db, BASE), []);
});

process.env.DOCUMENT_FETCH = "off";
const brook = fx.newProject({ city: "Brookfield", ahj: "Brookfield" });

// ── (P1) QC ───────────────────────────────────────────────────────────────────────────────────────
type QcRow = { qc_status: string; severity: string; rule_id: string; message: string };
const qcRows = (id: string): { rows: QcRow[]; failCount: number } => {
  const res = runQcForProject(db, id);
  return { rows: db.query<QcRow>("SELECT qc_status, severity, rule_id, message FROM qc_results WHERE project_id = ? AND rule_id LIKE 'docs.%'", [id]), failCount: res.failCount };
};
const FORM_RULES = ["docs.solar_checklist", "docs.electrical_application", "docs.building_application"];

await check("(P1) MUST-PASS: downloads off, the checklist is a QC WARNING row saying it is an approval-sheet to-do, why, and what to do", () => {
  const { rows } = qcRows(brook);
  const r = rows.filter((x) => x.rule_id === "docs.solar_checklist");
  assert.equal(r.length, 1, JSON.stringify(rows.map((x) => x.rule_id)));
  assert.equal(r[0].qc_status, "warning", r[0].message);
  assert.equal(r[0].severity, "warning", "the checklist still reads as a QC error (a plan-review hold)");
  assert.match(r[0].message, /a to-do on the approval sheet, not a plan-review hold/);
  assert.match(r[0].message, /form downloads are switched off on this server \(Stage downloads it from https:\/\/www\.oregon\.gov\/bcd\/Formslibrary\/5952\.pdf\)/);
  assert.match(r[0].message, /Turn form downloads on for this server/);
  assert.match(r[0].message, /Approve & auto-submit refuses until it is resolved/);
  assert.doesNotMatch(r[0].message, /is not attached|Staging will refuse without it/);
});

await check("(P1) MUST-PASS: no Keelix-side form is a QC fail or an error row, on either job, and QC's fail count does not count them", () => {
  const coos = fx.newProject({ city: "Coos Bay", ahj: "Coos Bay" });
  for (const id of [brook, coos]) {
    const { rows, failCount } = qcRows(id);
    const forms = rows.filter((x) => FORM_RULES.includes(x.rule_id));
    assert.ok(forms.length > 0, "premise: a form row");
    for (const x of forms) {
      assert.notEqual(x.qc_status, "fail", x.message);
      assert.notEqual(x.severity, "error", `${x.rule_id}: ${x.message}`);
    }
    assert.equal(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM qc_results WHERE project_id = ? AND rule_id IN ('docs.solar_checklist','docs.electrical_application','docs.building_application') AND qc_status = 'fail'", [id])!.n, 0);
    assert.ok(failCount >= 0);
  }
});

// ── (E1) the client's own file ──────────────────────────────────────────────────────────────────
await check("(E1) MUST-EXCLUDE: a file the client supplies is unchanged: an error row, 'Staging will refuse without it', never a form to-do", () => {
  // The fixture's plan set without its roof-framing / attachment sheet: the structural detail is owed.
  const owedJob = fx.newProject({
    city: "Brookfield", ahj: "Brookfield", roofPlanNotesText: "", structuralCalcText: "",
    splitPagesText: "01 Site/Roof Plan and PV layout with fire pathway: pages 1-2\n02 SLD 3-Line Diagram with NEC 705.12 calculation and rapid shutdown: page 3\n04 Module spec UL 61730: pages 6-8\n05 Inverter spec UL 1741 SB: pages 9-11\n06 Label schedule and placards: page 12",
  });
  const { rows } = qcRows(owedJob);
  const owedErrors = rows.filter((x) => x.severity === "error");
  assert.ok(owedErrors.some((x) => x.rule_id === "docs.structural"), `premise: the job owes the structural detail: ${JSON.stringify(rows.map((x) => [x.rule_id, x.severity]))}`);
  // Whatever the job owes, every error row is a file a person supplies, said as before.
  for (const x of owedErrors) {
    assert.equal(FORM_RULES.includes(x.rule_id), false, `${x.rule_id} is a Keelix form said as an error`);
    assert.match(x.message, /Staging will refuse without it\./);
  }
  for (const t of todosOf(owedJob).filter((t) => t.id.startsWith("todo:form:"))) {
    assert.ok(["solar_checklist", "electrical_application", "building_application", "permit_application", "pv_worksheet"].includes(String(t.docType)), `a form to-do for a client file: ${t.id}`);
  }
});

// ── (P2) the to-do on the gate report ───────────────────────────────────────────────────────────
await check("(P2) MUST-PASS: the gate report carries the checklist as a MISSING form to-do, the building permit's, with its reason", () => {
  const t = todosOf(brook).find((x) => x.id === "todo:form:solar_checklist");
  assert.ok(t, JSON.stringify(todosOf(brook).map((x) => x.id)));
  assert.equal(t!.state, "missing");
  assert.equal(t!.docType, "solar_checklist");
  assert.equal(t!.neededBy, "building");
  assert.equal(t!.kind, "data-gap");
  assert.equal(t!.rowId, "docs.keelix-filled-form");
  assert.equal(t!.title, "Solar prescriptive checklist: Keelix cannot fill it yet");
  assert.match(t!.text, /form downloads are switched off on this server/);
  assert.match(String(t!.action), /^Turn form downloads on for this server/);
});

// ── (P3) the approval sheet ─────────────────────────────────────────────────────────────────────
await check("(P3) MUST-PASS: the approval sheet lists it first, untickable, with its own action (never 'enter the value')", () => {
  const sheet = buildApprovalSheet(db, projectOf(brook), "building");
  const item = sheet.openItems.find((i) => i.id === "todo:form:solar_checklist");
  assert.ok(item, JSON.stringify(sheet.openItems.map((i) => i.id)));
  assert.equal(item!.missing, true);
  assert.equal(item!.keelixForm, true);
  assert.equal(item!.needsAcknowledgement, false);
  assert.equal(sheet.openItems[0].missing, true, "a missing item is not shown first");
  assert.match(item!.action, /^Turn form downloads on for this server .*A tick cannot confirm a form that is not there\.$/);
  assert.doesNotMatch(item!.action, /Enter the value/);
});

// ── (P4) the approve route ──────────────────────────────────────────────────────────────────────
await check("(P4) MUST-PASS: the approve route refuses it with every tick given, on every filing that carries the checklist", () => {
  for (const track of ["building", "combo", "permit", null] as const) {
    const problems = routeProblems(brook, track);
    assert.equal(problems.filter((p) => CHECKLIST_LINE.test(p)).length, 1, `${track}: ${JSON.stringify(problems)}`);
  }
});

// ── (P5) the one gate ───────────────────────────────────────────────────────────────────────────
await check("(P5) MUST-PASS: automaticSubmitRefusals, fed the real todoProblems, refuses with exactly ONE line more than the base", () => {
  for (const track of ["building", "combo", "permit", null] as const) {
    const out = runRefusals(brook, track);
    assert.equal(out.length, 1, `${track}: ${JSON.stringify(out)}`);
    assert.match(out[0], /^the approval does not cover this filing's open review items \(not on file: Solar prescriptive checklist: Keelix cannot fill it yet \(a tick cannot confirm a form that is not there; .*\)\) — read them on the approval sheet and approve again to file$/);
  }
});

// ── (P6) / (E4) scope ───────────────────────────────────────────────────────────────────────────
const coos = fx.newProject({ city: "Coos Bay", ahj: "Coos Bay" });
await check("(P6) premise: Coos Bay with downloads off has all three forms as to-dos", () => {
  const ids = todosOf(coos).filter((t) => t.docType).map((t) => [t.id, t.neededBy]);
  assert.deepEqual(ids.sort(), [
    ["todo:form:building_application", "building"], ["todo:form:electrical_application", "electrical"], ["todo:form:solar_checklist", "building"],
  ]);
});
await check("(P6) MUST-PASS / (E4) MUST-EXCLUDE: each form refuses exactly the filings that carry it", () => {
  const expect: Record<string, string[]> = {
    building: ["building_application", "solar_checklist"],
    electrical: ["electrical_application"],
    mpu: ["electrical_application"],
    combo: ["building_application", "electrical_application", "solar_checklist"],
    permit: ["building_application", "electrical_application", "solar_checklist"],
    null: ["building_application", "electrical_application", "solar_checklist"],
    nem: [],
  };
  for (const track of TRACKS) {
    const named = (lines: string[]) => ["building_application", "electrical_application", "solar_checklist"]
      .filter((dt) => lines.some((p) => p.includes(dt === "building_application" ? "Prescriptive solar permit application: Keelix cannot fill it yet"
        : dt === "electrical_application" ? "Electrical (renewable-energy) permit application: Keelix cannot fill it yet" : "Solar prescriptive checklist: Keelix cannot fill it yet")));
    assert.deepEqual(named(routeProblems(coos, track)), expect[String(track)], `route ${track}`);
    assert.deepEqual(named(runRefusals(coos, track)), expect[String(track)], `run ${track}`);
  }
});
await check("(E4) MUST-EXCLUDE: Brookfield's checklist never refuses the electrical permit, a panel upgrade or the utility filing", () => {
  for (const track of ["electrical", "mpu", "nem"] as const) {
    assert.equal(routeProblems(brook, track).some((p) => /^not on file:/.test(p)), false, `route ${track}`);
    assert.deepEqual(runRefusals(brook, track), [], `run ${track}`);
  }
});

// ── (E5) Stage ──────────────────────────────────────────────────────────────────────────────────
await check("(E5) MUST-EXCLUDE: the form-input Stage refusal never names a form (Stage acquires and fills it itself)", () => {
  for (const track of TRACKS) {
    const named = missingFormInputs(todosOf(coos), (scope) => scopeHoldsTrack(scope, track));
    assert.deepEqual(named.map((t) => t.id), [], `${track}`);
  }
});
await check("(E5) MUST-EXCLUDE: a missing FIELD still refuses Stage and the approve route in its own unchanged words", () => {
  const id = fx.newProject({ city: "Brookfield", ahj: "Brookfield", owner: "" });
  const todos = todosOf(id);
  const named = missingFormInputs(todos, (scope) => scopeHoldsTrack(scope, "building")).map((t) => t.id);
  assert.deepEqual(named, ["todo:field:homeownerName"]);
  const problems = routeProblems(id, "building");
  assert.ok(problems.includes("not on file: Homeowner name: not on file — enter it (a tick cannot confirm it; enter the value)"), JSON.stringify(problems));
  assert.equal(problems.filter((p) => CHECKLIST_LINE.test(p)).length, 1, JSON.stringify(problems));
});

let runnerCalls = 0;
fx.stubRunner(async () => { runnerCalls += 1; return { portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null, steps: [{ ok: true, message: "staged" }] }; });
await check("(P7) MUST-PASS: an approved run on the job is refused by Stage's own document gate first (409), naming the form; no browser, no click", async () => {
  const approval = repo.createRunApproval(db, { projectId: brook, track: "building", approver: "A. Person", approverUserId: null, acknowledgements: fx.acknowledgeAll(brook, "building") });
  process.env.PORTAL_ALLOW_FINAL_SUBMIT = "1";
  let err: { status?: number; message?: string; details?: Record<string, unknown> } | null = null;
  try {
    await repo.prepareSubmission(db, brook, "building", true, true, approval.id);
  } catch (e) { err = e as typeof err; } finally { delete process.env.PORTAL_ALLOW_FINAL_SUBMIT; }
  assert.ok(err, "the run went through with the checklist missing");
  assert.equal(err!.status, 409, err!.message);
  assert.match(String(err!.message), /required document\(s\) not attached after Stage's own form acquisition and fill — Solar prescriptive checklist, filled/);
  assert.equal(Boolean(err!.details?.formInputsMissing), false, "Stage refused as a form input, before its own fill");
  assert.ok(((err!.details?.missingDocuments ?? []) as Array<{ docType: string }>).some((d) => d.docType === "solar_checklist"), JSON.stringify(err!.details));
  assert.equal(runnerCalls, 0, "a browser run started");
  assert.equal(fx.audits("portal.final_submit_clicked").filter((a) => a.project_id === brook).length, 0);
});

// THE TO-DO NEVER OVER-REPORTS: every form to-do a filing carries is one Stage's own document gate
// refuses on, after Stage's own acquisition and fill (a plain Stage, no approval). A to-do Stage could
// satisfy would make Approve & auto-submit refuse a job that files today.
await check("(P8) MUST-PASS: each form to-do on a filing is a form Stage's own document gate refuses on (downloads off and on)", async () => {
  for (const fetch of ["off", "on"] as const) {
    if (fetch === "on") delete process.env.DOCUMENT_FETCH; else process.env.DOCUMENT_FETCH = "off";
    try {
      const job = fx.newProject({ city: "Coos Bay", ahj: "Coos Bay" });
      for (const track of ["building", "electrical"] as const) {
        const wanted = todosOf(job).filter((t) => t.docType && scopeHoldsTrack(t.neededBy!, track)).map((t) => String(t.docType)).sort();
        assert.ok(fetch === "on" || wanted.length > 0, `premise (${fetch}, ${track}): a form to-do`);
        let err: { status?: number; message?: string; details?: Record<string, unknown> } | null = null;
        try { await repo.prepareSubmission(db, job, track); } catch (e) { err = e as typeof err; }
        if (!wanted.length) continue;
        assert.ok(err, `(${fetch}, ${track}) Stage went through although ${wanted.join(", ")} is a to-do`);
        assert.equal(err!.status, 409, err!.message);
        const refused = ((err!.details?.missingDocuments ?? []) as Array<{ docType: string }>).map((d) => d.docType);
        for (const dt of wanted) assert.ok(refused.includes(dt), `(${fetch}, ${track}) a to-do Stage does not refuse on: ${dt}; Stage said: ${err!.message}`);
      }
    } finally { process.env.DOCUMENT_FETCH = "off"; }
  }
  assert.equal(runnerCalls, 0, "a browser run started");
});

// ── (E2) / (E3) the form producible or on file ──────────────────────────────────────────────────
await check("(E2) MUST-EXCLUDE: downloads on, Stage downloads and fills the checklist: no to-do, a pass row, no refusal (= the base)", () => {
  delete process.env.DOCUMENT_FETCH;
  try {
    assert.equal(todosOf(brook).some((t) => t.docType), false, JSON.stringify(todosOf(brook).map((t) => t.id)));
    const r = qcRows(brook).rows.find((x) => x.rule_id === "docs.solar_checklist");
    assert.equal(r?.qc_status, "pass", r?.message);
    for (const track of TRACKS) {
      assert.equal(routeProblems(brook, track).some((p) => /^not on file:/.test(p)), false, `route ${track}`);
      assert.deepEqual(runRefusals(brook, track), [], `run ${track}`);
    }
  } finally { process.env.DOCUMENT_FETCH = "off"; }
});
await check("(E3) MUST-EXCLUDE: the filled checklist on file (the real upload path): no to-do, no refusal (= the base)", () => {
  const id = fx.newProject({ city: "Brookfield", ahj: "Brookfield" });
  assert.ok(todosOf(id).some((t) => t.id === "todo:form:solar_checklist"), "premise: the to-do before the upload");
  docs.saveProjectDocument(db, id, { docType: "solar_checklist", filename: "solar-checklist-filled.pdf", contentType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% filled checklist\n", "utf8"), source: "upload" });
  assert.equal(todosOf(id).some((t) => t.docType), false);
  for (const track of TRACKS) assert.deepEqual(runRefusals(id, track), [], `run ${track}`);
});

// ── (E6) pure ───────────────────────────────────────────────────────────────────────────────────
await check("(E6) MUST-EXCLUDE: two rows for one form slot are one to-do, held by every filing either names", () => {
  const todos = buildPolicyTodos({
    project: { parserSnapshot: {} } as never, findings: [], qcRows: [], pendingItems: [], fieldWrites: new Map(), planSetUnreadable: null, scopeRuleIds: [],
    keelixForms: [
      { docType: "building_application", label: "Building permit application, filled", scope: "building", reason: "r1", action: "a1" },
      { docType: "building_application", label: "Building permit application, filled", scope: "electrical", reason: "r2", action: "a2" },
    ],
  }, []);
  const forms = todos.filter((t) => t.docType);
  assert.equal(forms.length, 1, JSON.stringify(forms));
  assert.equal(forms[0].neededBy, "permit");
  assert.equal(forms[0].state, "missing");
});

delete process.env.DOCUMENT_FETCH;
finish("keelixFormTodos");
