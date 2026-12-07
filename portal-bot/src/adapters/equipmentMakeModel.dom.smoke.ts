// AN EQUIPMENT MAKE / MODEL BOX IS ANSWERED FROM THIS JOB, AT EVERY DOOR (#391) — REAL CHROMIUM.
//
// A learn on a utility's equipment page met ONE box per side asking for "Manufacturer and Model" and
// saved its own job's "<make> <model>" there as fixed text; recipes are shared across companies, so
// every later replay would have filed that customer's equipment. This smoke drives the real chain on
// loopback pages: AutoLearnAdapter.learn (job A) -> convertLiteralsToBoundFields (the save binder) ->
// resolveRecipeFieldValues + bindRecipeForReplay -> RecipeAdapter (job B, C, D).
//
//   P1  combined layout ("PV Module Manufacturer and Model", "Inverter Manufacturer and Model",
//       "Battery Make/Model", each beside a quantity box), learned with and without a certified
//       module model: each box saved BOUND to its combined key with no value, holding job A's pair at
//       the end of the learn, one step per control; replay on job B types job B's pair; job A's text
//       is in no saved step and never typed on the replay.
//   P2  separate layout (bare Manufacturer / Model under "PV Module Information" (selects) and
//       "Inverter Information" (text)): each control bound to its own part key; job B fills each.
//   P3  "Model and Manufacturer" binds moduleModelMake and replays "TB-385 Testmake Beta".
//   P4  an OLD recipe's two unbound literals replay as job B's equipment, both named.
//   P6  job C (a module make, no model): the box replays blank and the stage gate names it.
//   E1  the brand-named "Incentive Program" option replays as recorded.
//   E2  the quantity boxes keep their quantity bindings.
//   E6  on a job with no battery, the battery box is skipped.
//
// Invented equipment and synthetic pages only. Filed stays 0: nothing here submits.
// Run: npx tsx portal-bot/src/adapters/equipmentMakeModel.dom.smoke.ts
import "../smokeArtifactDirs";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright";
import type { PortalRecipe, ProjectRecord, RecipeStep } from "../../../shared/src/types";

delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "equipment-make-model-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOLEARN_RUN_DIR = path.join(scratch, "learn");

const { openDatabase } = await import("../../../backend/src/db");
const { resolveRecipeFieldValues, convertLiteralsToBoundFields, RECIPE_FIELD_DESCRIPTIONS } = await import("../../../backend/src/portalRecipes");
const { bindRecipeForReplay } = await import("../../../backend/src/recipeReplayBinding");
const { recipeStageGaps } = await import("../../../backend/src/recipeStageGaps");
const { AutoLearnAdapter } = await import("./autoLearnAdapter");
const { RecipeAdapter } = await import("./recipeAdapter");

let failures = 0;
let checks = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  checks++;
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};

// Every value typed or chosen into the page, in order — so "never typed" is read from the page.
const TYPED_LOG = `<script>
  window.__typed = [];
  document.addEventListener('change', (e) => { const t = e.target; if (t && 'value' in t) window.__typed.push((t.id || '?') + '=' + t.value); }, true);
  document.addEventListener('input', (e) => { const t = e.target; if (t && 'value' in t) window.__typed.push((t.id || '?') + '=' + t.value); }, true);
</script>`;
const opt = (xs: string[]): string => `<option value="">-- Select --</option>${xs.map((x) => `<option>${x}</option>`).join("")}`;
const PAGES: Record<string, string> = {
  // A permit-portal-like page with ONE "Equipment" section.
  "/combined": `<!doctype html><html><body>${TYPED_LOG}
    <h1>Application</h1>
    <section><h3>Equipment</h3>
      <label for="mod">PV Module Manufacturer and Model</label> <input id="mod">
      <label for="modQty">Module Quantity</label> <input id="modQty">
      <label for="inv">Inverter Manufacturer and Model</label> <input id="inv">
      <label for="invQty">Number of Inverters</label> <input id="invQty">
      <label for="bat">Battery Make/Model</label> <input id="bat">
      <label for="batQty">Battery Qty</label> <input id="batQty">
    </section>
    <section><h3>Programs</h3>
      <label for="prog">Incentive Program</label> <select id="prog">${opt(["Standard Net Metering", "Testmake Beta Battery Program"])}</select>
    </section>
  </body></html>`,
  // A utility-form-like spec page: bare labels, the side in the section.
  "/separate": `<!doctype html><html><body>${TYPED_LOG}
    <h1>PV System Specification</h1>
    <section><h3>PV Module Information</h3>
      <label for="modMfr">Manufacturer</label> <select id="modMfr">${opt(["Testmake Alpha", "Testmake Beta"])}</select>
      <label for="modModel">Model</label> <select id="modModel">${opt(["TA-410", "TB-385"])}</select>
    </section>
    <section><h3>Inverter Information</h3>
      <label for="invMfr">Manufacturer</label> <input id="invMfr">
      <label for="invModel">Model</label> <input id="invModel">
    </section>
  </body></html>`,
  "/order": `<!doctype html><html><body>${TYPED_LOG}
    <h1>Application</h1>
    <section><h3>PV Module Information</h3>
      <label for="mm">Model and Manufacturer</label> <input id="mm">
    </section>
  </body></html>`,
  // The live #391 page's shape (PR #662 review): the solar box sits under a heading that is a QUESTION
  // about inverters. Label and heading as the portal shows them; the equipment is invented.
  "/live": `<!doctype html><html><body>${TYPED_LOG}
    <h1>Generating Facility</h1>
    <section><h3>Is the system using UL 1741 rated inverters?</h3>
      <label for="ul">UL 1741 rated</label> <select id="ul">${opt(["Yes", "No"])}</select>
      <label for="solar">Solar (or Wind Turbine) Manufacturer and Model</label> <input id="solar">
      <label for="inv">Inverter Manufacturer and Model</label> <input id="inv">
    </section>
  </body></html>`,
  "/old": `<!doctype html><html><body>${TYPED_LOG}
    <h1>Application</h1>
    <section><h3>Equipment</h3>
      <label for="mod">PV Module Manufacturer and Model</label> <input id="mod">
    </section>
    <section><h3>Inverter Information</h3>
      <label for="invMfr">Manufacturer</label> <select id="invMfr">${opt(["Testmake Inverters", "Testmake Grid"])}</select>
    </section>
  </body></html>`,
};
const server = http.createServer((q, r) => { r.writeHead(200, { "Content-Type": "text/html" }); r.end(PAGES[String(q.url)] ?? "<p>not found</p>"); });
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const db = await openDatabase();
const projectWith = (snapshot: Record<string, unknown>): ProjectRecord => ({
  id: "p-equipment", clientId: null, homeownerName: "ZZ Test Owner", projectAddress: "1234 Example Way, Testville, OR 97000",
  city: "Testville", state: "OR", zip: "97000", ahj: "City of Testville", utility: "Test Power", parserSnapshot: snapshot,
} as unknown as ProjectRecord);
const JOB_A = projectWith({
  pvArrays: [{ quantity: 10, moduleManufacturer: "Testmake Alpha", moduleModel: "TA-410" }],
  inverterManufacturer: "Testmake Inverters", inverterModel: "TI-7600", inverterQuantity: 1,
  batteryMake: "Testmake Cells", batteryModel: "TC-10", batteryQty: 1, hasBattery: "Yes",
});
const JOB_B = projectWith({
  pvArrays: [{ quantity: 12, moduleManufacturer: "Testmake Beta", moduleModel: "TB-385" }],
  inverterManufacturer: "Testmake Grid", inverterModel: "TG-5000", inverterQuantity: 2,
  batteryMake: "Testmake Store", batteryModel: "TS-13", batteryQty: 2, hasBattery: "Yes",
});
const JOB_C = projectWith({
  moduleManufacturer: "Testmake Gamma", moduleQuantity: 8,
  inverterManufacturer: "Testmake Grid", inverterModel: "TG-5000", inverterQuantity: 1, hasBattery: "No",
});
const JOB_D = projectWith({
  pvArrays: [{ quantity: 12, moduleManufacturer: "Testmake Beta", moduleModel: "TB-385" }],
  inverterManufacturer: "Testmake Grid", inverterModel: "TG-5000", inverterQuantity: 1, hasBattery: "No",
});
const fieldsOf = (p: ProjectRecord) => resolveRecipeFieldValues(db, p, "powerclerk", "nem");
const A = fieldsOf(JOB_A);
const JOB_A_TEXT = ["Testmake Alpha", "TA-410", "Testmake Inverters", "TI-7600", "Testmake Cells", "TC-10"];

const browser = await chromium.launch();
const newPage = async (route: string): Promise<Page> => {
  const context = await browser.newContext();
  await context.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
  const page = await context.newPage();
  await page.goto(`${base}${route}`);
  return page;
};
const val = (page: Page, id: string): Promise<string> => page.$eval(`#${id}`, (e) => (e as HTMLInputElement).value).catch(() => "?");
const typedOf = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { __typed: string[] }).__typed ?? []).catch(() => []);

/** A learn on job A: the planner types what it typed live — the joined text, as a literal. */
async function learn(route: string, plannerFills: Record<string, string>, extra: Record<string, string> = {}): Promise<{ steps: RecipeStep[]; page: Page }> {
  const page = await newPage(route);
  let calls = 0;
  const planner = async (req: { fields: Array<{ label?: string }> }) => {
    calls++;
    if (calls > 1) return { fills: [], atReview: true };
    const fills = req.fields.flatMap((f, selectorIndex) => (f.label && plannerFills[f.label] !== undefined ? [{ selectorIndex, value: plannerFills[f.label] }] : []));
    return { fills, atReview: false };
  };
  const equipment: Record<string, string> = {
    inverterMake: A.inverterMake ?? "", inverterModel: A.inverterModel ?? "", moduleMake: A.moduleMake ?? "", moduleModel: A.moduleModel ?? "",
    inverterQty: A.inverterQty ?? "", moduleQty: A.moduleQty ?? "", batteryMake: A.batteryMake ?? "", batteryModel: A.batteryModel ?? "",
    batteryQty: A.batteryQty ?? "", moduleMakeModel: A.moduleMakeModel, inverterMakeModel: A.inverterMakeModel, batteryMakeModel: A.batteryMakeModel,
    moduleModelMake: A.moduleModelMake, inverterModelMake: A.inverterModelMake, batteryModelMake: A.batteryModelMake, tracking: "Fixed", ...extra,
  };
  const adapter = new AutoLearnAdapter("equipment smoke", planner as never, {
    equipment, hasBattery: true, bindableFields: [...new Set([...Object.keys(A), ...Object.keys(RECIPE_FIELD_DESCRIPTIONS)])],
  } as never);
  (adapter as unknown as { page: unknown }).page = page;
  const result = await adapter.learn({} as never, {} as ProjectRecord);
  return { steps: result.steps, page };
}
const recipeOf = (steps: RecipeStep[], route: string): PortalRecipe => ({
  id: "rcp-equipment", scopeType: "utility", profileKey: "or|test power", state: "OR", ahj: "", utility: "Test Power",
  portalPlatform: "powerclerk", portalUrl: `${base}${route}`, status: "complete", version: 1, steps,
  createdBy: "test", createdAt: "", updatedAt: "", notes: "", discipline: "",
} as unknown as PortalRecipe);
async function replay(steps: RecipeStep[], route: string, project: ProjectRecord, ids: string[]) {
  const fieldValues = fieldsOf(project);
  const binding = bindRecipeForReplay({ steps, project: project as never, fieldValues, track: "nem", borrowed: null, agency: null });
  const page = await newPage(route);
  const a = new RecipeAdapter({ ...recipeOf(binding.steps, route) }, { ...fieldValues, ...binding.fieldValues }, {}, { autoSubmit: false });
  (a as unknown as { page: unknown }).page = page;
  await a.fillApplication(project).catch((e: unknown) => console.log(`   (run ended: ${String((e as Error)?.message ?? e).slice(0, 120)})`));
  const values: Record<string, string> = {};
  for (const id of ids) values[id] = await val(page, id);
  const typed = await typedOf(page);
  await page.context().close();
  return { values, typed, binding, fieldValues, gaps: recipeStageGaps(binding.steps, fieldValues, {}) };
}
const stepsOn = (steps: RecipeStep[], label: string): RecipeStep[] =>
  steps.filter((s) => (s.action === "fill" || s.action === "select") && (s.selector?.label === label || s.note === label));
const carriesJobA = (text: string): string | undefined => JOB_A_TEXT.find((t) => text.includes(t));

// ── P1: the combined layout, learned without and with a certified module model ─────────────────────
const P1_PLANNER = {
  "PV Module Manufacturer and Model": "Testmake Alpha TA-410", "Module Quantity": "10",
  "Inverter Manufacturer and Model": "Testmake Inverters TI-7600", "Number of Inverters": "1",
  "Battery Make/Model": "Testmake Cells TC-10", "Battery Qty": "1", "Incentive Program": "Testmake Beta Battery Program",
};
let savedP1: RecipeStep[] = [];
for (const variant of [{ name: "no certified model", extra: {} as Record<string, string> }, { name: "a certified module model on file", extra: { moduleModelCertified: "TA-410 [certified]" } }]) {
  const { steps, page } = await learn("/combined", P1_PLANNER, variant.extra);
  const saved = convertLiteralsToBoundFields(steps, A).steps;
  console.log(`   learn (${variant.name}) -> ${JSON.stringify(saved.filter((s) => s.action === "fill" || s.action === "select").map((s) => [s.note, s.field ?? null, s.value ?? null]))}`);
  for (const [label, key, id, want] of [
    ["PV Module Manufacturer and Model", "moduleMakeModel", "mod", "Testmake Alpha TA-410"],
    ["Inverter Manufacturer and Model", "inverterMakeModel", "inv", "Testmake Inverters TI-7600"],
    ["Battery Make/Model", "batteryMakeModel", "bat", "Testmake Cells TC-10"],
  ] as const) {
    const on = stepsOn(saved, label);
    check(`P1 (${variant.name}): "${label}" saved once, bound to ${key}, no value`,
      on.length === 1 && on[0].field === key && on[0].value === undefined, JSON.stringify(on));
    const held = await val(page, id);
    check(`P1 (${variant.name}): "${label}" holds job A's "${want}" at the end of the learn`, held === want, `held ${JSON.stringify(held)}`);
  }
  const leak = carriesJobA(JSON.stringify(saved));
  check(`P1 (${variant.name}): job A's equipment text is in no saved step`, !leak, `found "${leak}" in ${JSON.stringify(saved).slice(0, 400)}`);
  check(`E2 (${variant.name}): the quantity boxes keep quantity bindings`,
    ["Module Quantity", "Number of Inverters", "Battery Qty"].every((l) => stepsOn(saved, l).every((s) => !/make|model/i.test(String(s.field ?? "")))),
    JSON.stringify(["Module Quantity", "Number of Inverters", "Battery Qty"].map((l) => stepsOn(saved, l))));
  const program = stepsOn(saved, "Incentive Program");
  check(`E1 (${variant.name}): the brand-named program option is saved as recorded, unbound, unnamed`,
    program.length === 1 && program[0].value === "Testmake Beta Battery Program" && !program[0].field && !program[0].operatorItem, JSON.stringify(program));
  await page.context().close();
  savedP1 = saved;
}

const b = await replay(savedP1, "/combined", JOB_B, ["mod", "modQty", "inv", "invQty", "bat", "batQty", "prog"]);
console.log(`   replay job B -> ${JSON.stringify(b.values)}`);
check("P1 replay: job B's module, inverter and battery pairs", b.values.mod === "Testmake Beta TB-385"
  && b.values.inv === "Testmake Grid TG-5000" && b.values.bat === "Testmake Store TS-13", JSON.stringify(b.values));
check("P1 replay: job A's equipment is never typed on job B", !carriesJobA(b.typed.join("|")), JSON.stringify(b.typed));
// The bound module quantity is job B's. The one-digit inverter / battery counts ("1") are under the
// value binder's two-character floor and stay unbound literals exactly as on main — not this issue's.
check("E2 replay: the module quantity is job B's, and no quantity box takes make / model text",
  b.values.modQty === "12" && ["modQty", "invQty", "batQty"].every((k) => !/[a-z]/i.test(b.values[k])), JSON.stringify(b.values));
check("E1 replay: the program option replays as recorded on a job with another battery make",
  b.values.prog === "Testmake Beta Battery Program", JSON.stringify(b.values));

// ── P6: half data ───────────────────────────────────────────────────────────────────────────────
const c = await replay(savedP1, "/combined", JOB_C, ["mod", "inv"]);
console.log(`   replay job C -> ${JSON.stringify(c.values)} gaps=${JSON.stringify(c.gaps.map((g) => g.fieldName))}`);
check("P6: the module box replays blank on a job with a make and no model", c.values.mod === "", JSON.stringify(c.values));
check("P6: the make is never typed alone, and job A's text never", !c.typed.some((t) => /Testmake Gamma/.test(t)) && !carriesJobA(c.typed.join("|")), JSON.stringify(c.typed));
check("P6: the stage gate names \"Module make and model\"", c.gaps.some((g) => g.fieldName === "Module make and model"), JSON.stringify(c.gaps));

// ── E6: no battery ──────────────────────────────────────────────────────────────────────────────
const d = await replay(savedP1, "/combined", JOB_D, ["bat", "mod"]);
check("E6: on a job without a battery the battery box is skipped", d.values.bat === "" && !d.typed.some((t) => /^bat=./.test(t)), JSON.stringify({ values: d.values, typed: d.typed }));

// ── P2: the separate layout ─────────────────────────────────────────────────────────────────────
{
  const { steps, page } = await learn("/separate", {});
  const saved = convertLiteralsToBoundFields(steps, A).steps;
  const fields = saved.filter((s) => s.action === "fill" || s.action === "select").map((s) => s.field ?? `literal:${s.value}`);
  console.log(`   learn separate -> ${JSON.stringify(fields)}`);
  check("P2: each control bound to its own part key", ["moduleMake", "moduleModel", "inverterMake", "inverterModel"].every((k) => fields.includes(k)), JSON.stringify(fields));
  check("P2: no combined key on the separate layout", !fields.some((f) => /MakeModel|ModelMake/.test(f)), JSON.stringify(fields));
  await page.context().close();
  const r = await replay(saved, "/separate", JOB_B, ["modMfr", "modModel", "invMfr", "invModel"]);
  console.log(`   replay separate job B -> ${JSON.stringify(r.values)}`);
  check("P2 replay: each control filled separately from job B", r.values.modMfr === "Testmake Beta" && r.values.modModel === "TB-385"
    && r.values.invMfr === "Testmake Grid" && r.values.invModel === "TG-5000", JSON.stringify(r.values));
}

// ── P3: order ───────────────────────────────────────────────────────────────────────────────────
{
  const { steps, page } = await learn("/order", { "Model and Manufacturer": "TA-410 Testmake Alpha" });
  const saved = convertLiteralsToBoundFields(steps, A).steps;
  const on = stepsOn(saved, "Model and Manufacturer");
  check("P3: \"Model and Manufacturer\" binds moduleModelMake", on.length === 1 && on[0].field === "moduleModelMake" && on[0].value === undefined, JSON.stringify(on));
  await page.context().close();
  const r = await replay(saved, "/order", JOB_B, ["mm"]);
  check("P3 replay: \"TB-385 Testmake Beta\"", r.values.mm === "TB-385 Testmake Beta", JSON.stringify(r.values));
}

// ── P4: an old recipe ───────────────────────────────────────────────────────────────────────────
{
  const old = [
    { action: "fill", phase: "fill", selector: { css: "#mod", label: "PV Module Manufacturer and Model" }, note: "PV Module Manufacturer and Model", value: "Testmake Alpha TA-410", fingerprint: { section: "Equipment" } },
    { action: "select", phase: "fill", selector: { css: "#invMfr", label: "Manufacturer" }, note: "Manufacturer", value: "Testmake Inverters", fingerprint: { section: "Inverter Information" } },
  ] as RecipeStep[];
  const r = await replay(old, "/old", JOB_B, ["mod", "invMfr"]);
  console.log(`   old recipe on job B -> ${JSON.stringify(r.values)} changes=${JSON.stringify(r.binding.changes.map((x) => x.reason))}`);
  check("P4: both replay as job B's equipment", r.values.mod === "Testmake Beta TB-385" && r.values.invMfr === "Testmake Grid", JSON.stringify(r.values));
  check("P4: the binding's change list names both", r.binding.changes.filter((x) => x.kind === "rebound").length === 2, JSON.stringify(r.binding.changes));
  check("P4: job A's text is never typed or selected", !carriesJobA(r.typed.join("|")), JSON.stringify(r.typed));
}

// ── P-LIVE: the solar box under the inverter QUESTION (PR #662 review) ───────────────────────────
{
  const SOLAR = "Solar (or Wind Turbine) Manufacturer and Model";
  const { steps, page } = await learn("/live", { "UL 1741 rated": "Yes", [SOLAR]: "Testmake Alpha TA-410", "Inverter Manufacturer and Model": "Testmake Inverters TI-7600" });
  const saved = convertLiteralsToBoundFields(steps, A).steps;
  const on = stepsOn(saved, SOLAR);
  console.log(`   learn live -> ${JSON.stringify(saved.filter((s) => s.action === "fill" || s.action === "select").map((s) => [s.note, s.field ?? null, s.value ?? null]))}`);
  check("P-LIVE learn: the solar box is saved once, bound to moduleMakeModel (never an inverter key), no value",
    on.length === 1 && on[0].field === "moduleMakeModel" && on[0].value === undefined, JSON.stringify(on));
  const held = await val(page, "solar");
  check("P-LIVE learn: the solar box holds job A's MODULE pair, not its inverter pair", held === "Testmake Alpha TA-410", `held ${JSON.stringify(held)}`);
  await page.context().close();
  const r = await replay(saved, "/live", JOB_B, ["solar", "inv"]);
  console.log(`   replay live job B -> ${JSON.stringify(r.values)}`);
  check("P-LIVE replay: job B's module in the solar box, job B's inverter in the inverter box",
    r.values.solar === "Testmake Beta TB-385" && r.values.inv === "Testmake Grid TG-5000", JSON.stringify(r.values));
  check("P-LIVE replay: the inverter pair is never typed into the solar box", !r.typed.some((t) => /^solar=.*TG-5000/.test(t)), JSON.stringify(r.typed));
}

await browser.close();
server.close();
try { (db as unknown as { close?: () => void }).close?.(); } catch { /* scratch */ }
try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the file a moment */ }
if (failures) { console.error(`\nequipment make/model smoke: ${failures} of ${checks} check(s) FAILED.`); process.exit(1); }
console.log(`\nequipment make/model smoke: all ${checks} checks passed.`);
process.exit(0);
