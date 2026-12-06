// THE INVERTER OUTPUT CURRENT IS AMPS, AND ITS KEY SAYS SO (#424, shared/src/outputAmps.ts).
//
// The output current lived under keys ending in "W" (invOutputW, pvMicroOutputW) while every rule read
// it as amps. Now it lives under invOutputA / pvMicroOutputA, the old names read as aliases.
//
//   MUST-PASS
//     P1  a job saved under the OLD key (a row written before the rename) reads the same amps and sizes
//         exactly as the same job saved under the new key: QC rows, the reviewer's findings, the
//         electrical sizing checks, the AC cross-check and the Iowa worksheet's circuit current;
//     P2  every write lands on the amps key: a new job, a stale page's edit under the old key (it wins
//         over the stored value), a review-queue answer, the intake door and the parser page's save;
//     P3  the replay map carries the amps under both names (a recipe recorded against the old name
//         still fills), and the planner is offered only the new one;
//     P4  an output current above any residential inverter's (100 A) is QUESTIONED: QC's row warns that
//         it may be the watt rating and never fails, the value — person-verified included — is not
//         changed; the dashboard asks before saving one (same constant).
//   MUST-EXCLUDE
//     X1  no box whose label asks for power is filled from an amps key: the predicate (lists of labels
//         that must and must not count as power), the learn planner's fills, the replay adapter and the
//         AHJ form filler — while a box asking for amps / current, or naming no unit, still fills.
//
// Synthetic data only. Run: npx tsx backend/test/outputAmpsKeys.test.ts
import "./_isolate";
import { REPO } from "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "output-amps-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTOPILOT_TEST_SEAMS = "1";
process.env.SEED_TEST_INSTALLER = "false";
delete process.env.ANTHROPIC_API_KEY;

let failures = 0; let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); passed++; console.log(`  ok   - ${name}`); }
  catch (e) { failures++; console.error(`  FAIL - ${name}\n         ${String((e as Error).message).slice(0, 700)}`); }
};

const { openDatabase } = await import("../src/db");
const repo = await import("../src/repository");
const { resolveRecipeFieldValues } = await import("../src/portalRecipes");
const autoLearn = await import("../src/autoLearn");
const { evaluateElectricalSizingFindings } = await import("../src/electricalSizing");
const { inverterAcFromPlan } = await import("../src/sizesAgree");
const { iowaPvWorksheetValues } = await import("../src/iowaPvWorksheet");
const { payloadFromExtraction } = await import("../src/emailIntake");
const forms = await import("../src/ahjForms");
const normalize = await import("../src/normalize");
const amps = await import("../../shared/src/outputAmps");
const { RecipeAdapter } = await import("../../portal-bot/src/adapters/recipeAdapter");
const { PDFDocument } = await import("pdf-lib");
const db = await openDatabase();

// A string-inverter job (made-up equipment), the same except for the key its amps are saved under.
const BASE = {
  owner: "Pat Zzexample", street: "100 Test St", city: "Testville", state: "IA", zip: "00001", ahj: "City of Testville", utility: "Zzexample Power",
  dcKw: "7.6", acKw: "7.6", interco: "Load-side breaker", moduleMake: "Synth", moduleModel: "SYN-400", moduleWattage: "400", moduleQty: "19",
  invMake: "SynthInverter", invModel: "SI-7600", invQty: "1", busRating: "200A", mainBreaker: "200A", pvBreaker: "30A",
  moduleVoc: "40", siteLowTempC: "-26", modulesPerString: "10", invMaxDcInputV: "600",
};
const NEW = { ...BASE, invOutputA: "32" };
const OLD = { ...BASE, invOutputW: "32" };

const snapOf = (id: string) => repo.getProjectDetail(db, id).project.parserSnapshot as Record<string, unknown>;
const rawSnap = (id: string) => JSON.parse(db.get<{ parser_json: string }>("SELECT parser_json FROM projects WHERE id = ?", [id])!.parser_json) as Record<string, unknown>;
/** What a sizing reader says about a job, with the job's own id and address taken out. */
const qcRows = (id: string) => db.query<{ rule_id: string; qc_status: string; message: string }>("SELECT rule_id, qc_status, message FROM qc_results WHERE project_id = ? ORDER BY rule_id", [id])
  .map((r) => `${r.rule_id}|${r.qc_status}|${r.message}`);
const findings = (id: string) => repo.buildReviewerReportFor(db, repo.getProjectDetail(db, id).project).findings.map((f) => `${f.id}|${f.severity}|${f.message}`).sort();

// --- X1: the predicate ------------------------------------------------------------------------------

await check("X1: the power-label predicate — must-pass and must-exclude label lists", () => {
  const power = ["Inverter Output (W)", "Inverter output power", "Rated Power (kW)", "Nameplate rating (VA)", "Inverter Wattage", "Inverter Size (kW AC)", "Max AC output (watts)", "AC Rating W AC"];
  const notPower = ["Inverter Output Current (A)", "Max continuous output current", "Output (Amps)", "Inverter output", "Rated output current (A) / power (W)", "Inverter amperage", ""];
  for (const l of power) assert.equal(amps.labelAsksForPower(l), true, `"${l}" asks for power`);
  for (const l of notPower) assert.equal(amps.labelAsksForPower(l), false, `"${l}" is not a power box`);
  for (const key of ["invOutputA", "pvMicroOutputA", "invOutputW", "pvMicroOutputW"]) assert.equal(amps.ampsKeyInPowerBox(key, "Inverter Output (W)"), true, key);
  assert.equal(amps.ampsKeyInPowerBox("invRatedPowerW", "Inverter Output (W)"), false, "the watt rating's own key fills a watts box");
  assert.equal(amps.ampsKeyInPowerBox("invOutputA", "Inverter output current (A)"), false);
});

// --- P1: the alias read; sizing unchanged ---------------------------------------------------------------

const newJob = repo.createProject(db, { ...NEW, street: "100 Test St" } as never).project;
const oldJob = repo.createProject(db, { ...NEW, street: "100 Test St" } as never).project;
// A ROW WRITTEN BEFORE #424 holds the old key: the real write path can no longer produce one (it is the
// thing being migrated), so the second job's stored snapshot is put back to the pre-rename shape.
db.run("UPDATE projects SET parser_json = ? WHERE id = ?", [JSON.stringify({ ...rawSnap(oldJob.id), invOutputA: undefined, invOutputW: "32" }), oldJob.id]);
const { runQcForProject } = await import("../src/qc");
// No plan document is stored for these jobs: the review would be the one "no plan set" line (#484). The
// sizing comparison needs the rules to run, so the review presumes a plan set (the test seam).
repo.setReviewPresumesPlanSetForTests(true);
runQcForProject(db, oldJob.id);
runQcForProject(db, newJob.id);

await check("P1: a row saved under the OLD key reads the same amps (the alias), and nothing is written on the read", () => {
  assert.equal(rawSnap(oldJob.id).invOutputW, "32", "setup: the stored row is the pre-rename shape");
  assert.equal(snapOf(oldJob.id).invOutputA, "32", "read through the alias");
  assert.equal(snapOf(oldJob.id).invOutputW, undefined, "readers see one name");
  assert.equal(rawSnap(oldJob.id).invOutputW, "32", "a read writes nothing");
  assert.equal(amps.outputAmpsValue({ invOutputW: "1.21" }, "invOutputA"), "1.21");
  assert.equal(amps.outputAmpsValue({ invOutputW: "1.21", invOutputA: "1.6" }, "invOutputA"), "1.6", "the amps key wins");
});

await check("P1: sizing results are unchanged — QC rows, reviewer findings, electrical sizing, the AC cross-check, the Iowa worksheet", () => {
  assert.deepEqual(qcRows(oldJob.id), qcRows(newJob.id), "QC");
  assert.deepEqual(findings(oldJob.id), findings(newJob.id), "the reviewer");
  assert.ok(findings(newJob.id).length > 3, "the reviewer said something to compare");
  const sizing = (p: { parserSnapshot: Record<string, unknown> }) => evaluateElectricalSizingFindings(p as never).map((f) => `${f.id}|${f.severity}|${f.message}`);
  const literalOld = { ...newJob, parserSnapshot: { ...OLD } };
  const literalNew = { ...newJob, parserSnapshot: { ...NEW } };
  assert.deepEqual(sizing(literalOld), sizing(literalNew), "electrical sizing on a record that was never re-read");
  assert.ok(sizing(literalNew).some((s) => /32/.test(s)), "the sizing read the 32 A");
  const reader = (s: Record<string, unknown>) => ({ num: (k: string) => (s[k] == null || s[k] === "" ? null : Number.parseFloat(String(s[k]))), text: (k: string) => String(s[k] ?? "") });
  assert.deepEqual(inverterAcFromPlan(reader(OLD), { battery: false, existingSystem: false }), inverterAcFromPlan(reader(NEW), { battery: false, existingSystem: false }));
  assert.equal(inverterAcFromPlan(reader(NEW), { battery: false, existingSystem: false })?.unit, "A");
  const ia = (s: Record<string, unknown>) => iowaPvWorksheetValues({ ...newJob, parserSnapshot: s } as never).values["p2.maxCircuitCurrent"];
  assert.equal(ia(OLD), ia(NEW));
  assert.ok(Number.parseFloat(String(ia(NEW))) > 0, `the worksheet derived a circuit current: ${ia(NEW)}`);
});

// --- P2: every write lands on the amps key ---------------------------------------------------------------

await check("P2: a new job, a stale page's old-key edit (it wins) and a review answer all land on invOutputA", async () => {
  assert.equal(rawSnap(newJob.id).invOutputA, "32");
  const legacyCreate = repo.createProject(db, { ...OLD, street: "101 Test St" } as never).project;
  assert.equal(rawSnap(legacyCreate.id).invOutputA, "32", "an old-key payload is saved under the amps key");
  assert.ok(!("invOutputW" in rawSnap(legacyCreate.id)), "the old key is not written again");
  repo.updateProject(db, newJob.id, { invOutputW: "31.7" } as never);
  assert.equal(rawSnap(newJob.id).invOutputA, "31.7", "a stale page's edit under the old name is an edit of the amps key");
  assert.ok(!("invOutputW" in rawSnap(newJob.id)));
  // A person checked the value under the OLD name before the rename (#421: a named person's write).
  // A row of that history can only have been written by the code before #424, so it is put in as it was.
  db.run(`INSERT INTO extracted_fields (id, project_id, field_name, field_value, previous_value, source_file_id, source_method, confidence, human_verified, changed_by, notes, created_at)
    VALUES ('zz-old-check', ?, 'invOutputW', '32', NULL, NULL, 'human', NULL, 1, 'Zz Staffer', '', ?)`, [oldJob.id, new Date().toISOString()]);
  const rowsBefore = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM extracted_fields WHERE project_id = ? AND field_name IN ('invOutputA','invOutputW')", [oldJob.id])!.n;
  repo.updateProject(db, oldJob.id, { pvBreaker: "40A" } as never);
  assert.equal(rawSnap(oldJob.id).invOutputA, "32", "an unrelated edit migrates an old row");
  assert.ok(!("invOutputW" in rawSnap(oldJob.id)));
  assert.equal(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM extracted_fields WHERE project_id = ? AND field_name IN ('invOutputA','invOutputW')", [oldJob.id])!.n, rowsBefore,
    "the move is a rename, not a change: no history row is written for it");
  const { newestFieldWrites } = await import("../src/fieldHistory");
  const writes = newestFieldWrites(db, oldJob.id);
  const newest = ["invOutputA", "invOutputW"].map((k) => writes.get(k)).filter(Boolean).sort((a, b) => b!.order - a!.order)[0];
  assert.ok(newest?.byPerson && newest.value === String(rawSnap(oldJob.id).invOutputA), "the person's check is still the newest write, and still the value on file");
  // A person CLEARING the amps on a row still under the old name: the old value does not come back.
  const cleared = repo.createProject(db, { ...NEW, street: "105 Test St" } as never).project;
  db.run("UPDATE projects SET parser_json = ? WHERE id = ?", [JSON.stringify({ ...rawSnap(cleared.id), invOutputA: undefined, invOutputW: "32" }), cleared.id]);
  repo.updateProject(db, cleared.id, { invOutputA: "" } as never);
  assert.ok(!rawSnap(cleared.id).invOutputA && !("invOutputW" in rawSnap(cleared.id)), `a cleared value stays cleared: ${JSON.stringify(rawSnap(cleared.id).invOutputA)}`);
  // The same at the one merge door every edit takes, on a stored snapshot read raw (the review queue's path).
  const merged = normalize.canonicalizeSnapshot(normalize.mergeEditOverSnapshot({ invOutputW: "32", invQty: "1" } as never, { invOutputA: "" } as never));
  assert.ok(!merged.invOutputA && !("invOutputW" in merged), `the merge door: ${JSON.stringify(merged)}`);
  const stale = normalize.canonicalizeSnapshot(normalize.mergeEditOverSnapshot({ invOutputA: "32" } as never, { invOutputW: "30" } as never));
  assert.equal(stale.invOutputA, "30", "a stale page's old-name edit wins at the merge door");
  const blank = repo.createProject(db, { ...BASE, street: "102 Test St" } as never).project;
  const item = db.get<{ id: string }>("SELECT id FROM human_review_items WHERE project_id = ? AND field_name = 'inverterOutput'", [blank.id]);
  assert.ok(item, "QC asked for the output current");
  repo.humanVerify(db, blank.id, { reviewItemId: item!.id, action: "edit", fieldValue: "32", verifiedBy: "Zz Staffer" });
  assert.equal(rawSnap(blank.id).invOutputA, "32", "the review queue's answer lands on the amps key");
});

await check("P2: the intake read and the parser page write the amps keys; the read is asked for amps by name", () => {
  const f = (value: unknown) => ({ value, confidence: 0.9, evidence: { source: "plan_set", sheet: "E-1", excerpt: "x" } });
  const { payload } = payloadFromExtraction({ fields: { invOutputA: f(32), pvMicroOutputA: f(1.21), invOutputW: f(30) } as never, lowConfidenceFields: [], uncertainties: [], conflicts: [] } as never);
  assert.equal(String(payload.invOutputA), "32", "the amps key is on the intake allowlist");
  assert.equal(String(payload.pvMicroOutputA), "1.21");
  const llm = fs.readFileSync(path.join(REPO, "backend", "src", "llm.ts"), "utf8");
  assert.match(llm, /^- invOutputA: string-inverter rated output CURRENT in AMPS/m);
  assert.match(llm, /^- pvMicroOutputA: microinverter rated output CURRENT in AMPS/m);
  assert.doesNotMatch(llm, /^- (?:invOutputW|pvMicroOutputW):/m, "the read is no longer asked for a W-named key");
  const html = fs.readFileSync(path.join(REPO, "frontend", "parser.html"), "utf8");
  assert.match(html, /invOutputA: getVal\('invOutputW'\)/, "the parser page saves the amps key");
  assert.match(html, /pvMicroOutputA: getVal\('pvMicroOutputW'\)/);
  assert.doesNotMatch(html, /^\s*invOutputW: getVal/m, "nor the old one");
});

// --- P3: the replay map and the planner --------------------------------------------------------------------

await check("P3: the replay map carries the amps under both names; the planner and the binder use only the amps key", async () => {
  const v = resolveRecipeFieldValues(db, repo.getProjectDetail(db, oldJob.id).project, "accela", "electrical");
  assert.equal(v.invOutputA, "32");
  assert.equal(v.invOutputW, "32", "a recipe recorded against the old name still fills the same amps");
  // The save-time binder (a learn's recorded literal, a person's patch) sees the same amps under both
  // names and binds the amps key: never an ambiguity that would force the recipe to a draft, and the old
  // name is never a new binding. (A pin of today's binder behaviour with the map this PR emits.)
  const { convertLiteralsToBoundFields } = await import("../src/portalRecipes");
  const bound = convertLiteralsToBoundFields([{ action: "fill", selector: { label: "Inverter output current" }, value: "32", note: "Inverter output current" } as never], v);
  assert.equal(bound.steps[0].field, "invOutputA", JSON.stringify(bound));
  assert.equal(bound.steps[0].value, undefined, "no frozen literal");
  assert.deepEqual(bound.ambiguous, []);
  const view = autoLearn.plannerFieldView(v);
  assert.equal(view.invOutputA, "32");
  assert.ok(!("invOutputW" in view) && !("pvMicroOutputW" in view), "the planner never sees the old name");
});

// --- X1 at the three doors -----------------------------------------------------------------------------------

await check("X1: the learn planner's fill of an amps key into a watts box is dropped; the amps box keeps it", async () => {
  autoLearn.setAutoLearnSeamsForTests({ llm: () => ({
    planPortalFields: async () => ({ fills: [{ index: 0, field: "invOutputA", value: "32" }, { index: 1, field: "invOutputA", value: "32" }, { index: 2, field: "invOutputW", value: "32" }] }),
  }) as never });
  try {
    const { planner } = autoLearn.buildPortalPlanner(db, repo.getProjectDetail(db, oldJob.id).project, { portalType: "accela", scopeType: "ahj", permitType: "electrical" });
    const plan = await planner({ url: "https://portal.test/app", pageTitle: "Equipment", bodyText: "", alreadyFilledLabels: [],
      fields: [{ label: "Inverter Output (W)", fieldType: "text" }, { label: "Inverter output current (A)", fieldType: "text" }, { label: "AC Output Power", fieldType: "text" }] } as never);
    assert.deepEqual(plan.fills.map((f) => f.selectorIndex), [1], "only the amps box is filled");
  } finally { autoLearn.setAutoLearnSeamsForTests({ llm: null }); }
});

interface Log { fills: Array<{ target: string; value: string }> }
function fakePage(log: Log): unknown {
  const held = new Map<string, string>();
  const loc = (target: string): Record<string, unknown> => {
    const l: Record<string, unknown> = {
      first: () => l, nth: () => l, count: async () => 1, isVisible: async () => true, isEnabled: async () => true, isEditable: async () => true,
      waitFor: async () => undefined, scrollIntoViewIfNeeded: async () => undefined, click: async () => undefined, check: async () => undefined,
      fill: async (v: string) => { held.set(target, String(v)); log.fills.push({ target, value: String(v) }); }, type: async (v: string) => { held.set(target, String(v)); log.fills.push({ target, value: String(v) }); },
      selectOption: async (v: unknown) => { log.fills.push({ target, value: typeof v === "string" ? v : String((v as { label?: string })?.label ?? "") }); },
      press: async () => undefined, inputValue: async () => held.get(target) ?? "", textContent: async () => "", innerText: async () => "", getAttribute: async () => null,
      evaluate: async () => "", allInnerTexts: async () => [], setInputFiles: async () => undefined, dispatchEvent: async () => undefined,
      boundingBox: async () => ({ x: 0, y: 0, width: 10, height: 10 }), locator: () => l, elementHandle: async () => null, focus: async () => undefined, blur: async () => undefined,
    };
    return l;
  };
  const page: Record<string, unknown> = {
    url: () => "https://portal.test/app", title: async () => "Application", goto: async () => undefined, waitForLoadState: async () => undefined,
    reload: async () => undefined, waitForTimeout: async () => undefined, isClosed: () => false, bringToFront: async () => undefined,
    keyboard: { press: async () => undefined }, frames: () => [], evaluate: async () => "", screenshot: async () => Buffer.from(""), content: async () => "<html></html>",
    getByRole: (r: string, o?: { name?: string }) => loc(`role:${r}:${o?.name ?? ""}`), getByLabel: (lbl: string) => loc(`label:${lbl}`),
    getByPlaceholder: (p: string) => loc(`placeholder:${p}`), getByTestId: (t: string) => loc(`testId:${t}`), getByText: () => ({ ...loc("text"), count: async () => 0 }),
    locator: (css: string) => loc(`css:${css}`), $$eval: async () => [],
  };
  page.frameLocator = () => page;
  page.context = () => ({ pages: () => [page] });
  return page;
}

await check("X1: the replay adapter never types the amps into a watts box (either key name); an amps box and an unlabelled one still fill", async () => {
  const detail = repo.getProjectDetail(db, oldJob.id).project;
  const typed = async (field: string, label: string): Promise<string[]> => {
    const log: Log = { fills: [] };
    const recipe = { id: "r-amps", scopeType: "ahj", profileKey: "ia|x|", state: "IA", ahj: detail.ahj, utility: "", portalPlatform: "", portalUrl: "https://portal.test/app",
      status: "complete", version: 1, steps: [{ action: "fill", selector: { label }, field, note: label }], createdBy: "test", createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), notes: "" };
    const adapter = new RecipeAdapter(recipe as never, resolveRecipeFieldValues(db, detail, "accela", "electrical"), {});
    (adapter as unknown as { page: unknown }).page = fakePage(log);
    (adapter as unknown as { opened: unknown }).opened = { context: { pages: () => [(adapter as unknown as { page: unknown }).page] } };
    await adapter.fillApplication(detail);
    return log.fills.map((f) => f.value);
  };
  assert.ok(!(await typed("invOutputW", "Inverter Output (W)")).includes("32"), "an old-name binding into a watts box");
  assert.ok(!(await typed("invOutputA", "Inverter Rating (kW)")).includes("32"), "an amps binding into a kW box");
  assert.deepEqual(await typed("invOutputW", "Inverter output current (A)"), ["32"], "an old-name binding into an amps box still fills");
  assert.deepEqual(await typed("invOutputA", "Inverter output"), ["32"], "no unit on the label: fills as before");
});

await check("X1: the pre-run replay binder blanks a watts box bound to an amps key and says so; an amps box keeps its binding", async () => {
  const { bindRecipeForReplay, REPLAY_BLANK_FIELD } = await import("../src/recipeReplayBinding");
  const detail = repo.getProjectDetail(db, oldJob.id).project;
  const r = bindRecipeForReplay({
    steps: [{ action: "fill", selector: { label: "Inverter Output (W)" }, field: "invOutputW", note: "Inverter Output (W)" }, { action: "fill", selector: { label: "Inverter output current (A)" }, field: "invOutputA", note: "Inverter output current (A)" }] as never,
    project: { ...detail, clientId: detail.clientId }, fieldValues: resolveRecipeFieldValues(db, detail, "accela", "electrical"), track: "electrical", borrowed: null, agency: null,
  });
  assert.equal(r.steps[0].field, REPLAY_BLANK_FIELD, JSON.stringify(r.steps[0]));
  assert.match(String(r.steps[0].operatorItem ?? ""), /asks for power .*in amps — left blank for a person/);
  assert.equal(r.steps[1].field, "invOutputA");
});

await check("X1: the AHJ form filler leaves a watts field blank and names it; the amps field fills", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  for (const [i, name] of ["Inverter Output (W)", "Inverter output current (A)"].entries()) form.createTextField(name).addToPage(page, { x: 50, y: 700 - i * 40, width: 200, height: 20 });
  const bytes = await doc.save();
  const def = { id: "zz-amps-form", formName: "Synthetic inverter form", state: "IA", matchJurisdictions: [], sourceUrl: "", version: "1", status: "unverified_template", preserveInteractive: true,
    textFields: { "Inverter Output (W)": "snapshot.invOutputW", "Inverter output current (A)": "snapshot.invOutputA" } };
  const ctx = forms.buildContext(db, repo.getProjectDetail(db, oldJob.id).project);
  const out = path.join(scratch, "amps-form.pdf");
  const res = await forms.fillLoadedForm(def as never, bytes, ctx, out);
  const filled = (await PDFDocument.load(fs.readFileSync(out))).getForm();
  assert.equal(filled.getTextField("Inverter output current (A)").getText(), "32", "the amps field fills (an old-name source too)");
  assert.equal(filled.getTextField("Inverter Output (W)").getText() ?? "", "", "the watts field is left blank");
  assert.ok((res.operatorItems ?? []).some((i) => /Inverter Output \(W\).*asks for power/.test(i)), `named for a person: ${JSON.stringify(res.operatorItems)}`);
});

// --- P4: implausible amps are questioned, never refused or rewritten --------------------------------------------

await check("P4: 290 A is questioned by QC (a warning that it may be the watt rating), never failed, never rewritten — person-verified too", () => {
  const job = repo.createProject(db, { ...BASE, street: "103 Test St", invOutputA: "290" } as never).project;
  const row = db.get<{ qc_status: string; severity: string; message: string }>("SELECT qc_status, severity, message FROM qc_results WHERE project_id = ? AND rule_id = 'critical.inverter_output' ORDER BY rowid DESC LIMIT 1", [job.id])!;
  assert.equal(row.qc_status, "warning");
  assert.equal(row.severity, "warning");
  assert.match(row.message, /290 A, more than any residential inverter puts out \(100 A\)\. It may be the watt rating/);
  assert.equal(rawSnap(job.id).invOutputA, "290", "not rewritten");
  const item = db.get<{ id: string; status: string }>("SELECT id, status FROM human_review_items WHERE project_id = ? AND field_name = 'inverterOutput'", [job.id])!;
  assert.equal(item.status, "pending", "a person is asked");
  assert.equal(repo.isCriticalReviewItem({ status: "pending", fieldName: "inverterOutput", issueType: "Inverter output" }), false, "a to-do, never a gate hold");
  repo.humanVerify(db, job.id, { reviewItemId: item.id, action: "edit", fieldValue: "290", verifiedBy: "Zz Staffer" });
  assert.equal(rawSnap(job.id).invOutputA, "290", "a person's confirmed value stays exactly as entered");
  const plausible = repo.createProject(db, { ...BASE, street: "104 Test St", invOutputA: "32" } as never).project;
  assert.equal(db.get<{ qc_status: string }>("SELECT qc_status FROM qc_results WHERE project_id = ? AND rule_id = 'critical.inverter_output' ORDER BY rowid DESC LIMIT 1", [plausible.id])!.qc_status, "pass", "32 A passes");
  assert.equal(amps.implausibleOutputAmps("100"), null, "the bound itself is plausible");
  assert.equal(amps.implausibleOutputAmps("290 W"), 290);
  assert.equal(amps.implausibleOutputAmps("1,200 W"), 1200);
  assert.equal(amps.implausibleOutputAmps("20 x 1.21 A"), null, "the first number, never digits joined across words");
});

await check("P4: the dashboard asks before saving an implausible current, with the shared bound", () => {
  const dash = fs.readFileSync(path.join(REPO, "frontend", "dashboard.js"), "utf8").replace(/\r\n/g, "\n");
  const bound = Number(dash.match(/^const PLAUSIBLE_OUTPUT_AMPS = (\d+);$/m)?.[1]);
  assert.equal(bound, amps.PLAUSIBLE_OUTPUT_AMPS, "one bound");
  const start = dash.indexOf("function confirmOutputAmps(");
  const fn = dash.slice(start, dash.indexOf("\n}\n", start) + 2);
  const asked: string[] = [];
  const confirmOutputAmps = new Function("window", "PLAUSIBLE_OUTPUT_AMPS", `${fn}\nreturn confirmOutputAmps;`)({ confirm: (m: string) => { asked.push(m); return false; } }, bound) as (v: string) => boolean;
  assert.equal(confirmOutputAmps("32"), true);
  assert.equal(confirmOutputAmps("20 x 1.21 A"), true, "the first number, never digits joined across words");
  assert.equal(asked.length, 0, "a plausible value is never asked about");
  assert.equal(confirmOutputAmps("290"), false, "declined: not saved");
  assert.match(asked[0], /290 A is more than any residential inverter puts out/);
  assert.match(dash, /reviewed\.fieldName === "inverterOutput" && !confirmOutputAmps\(value\)/, "the review edit asks it");
});

console.log(`\noutputAmpsKeys: ${passed} passed, ${failures} failed`);
if (failures) { console.error(`FAIL - outputAmpsKeys (${failures})`); process.exit(1); }
console.log("ok - outputAmpsKeys");
process.exit(0);
