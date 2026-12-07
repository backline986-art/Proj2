// A PICKED APPLICATION TYPE IS A MATCH FOR THE JOB'S TRACK, OR NOTHING IS PICKED (#373).
//
// Live finding (a city permit portal, nothing filed): a solar job's learn reached "What type of
// application do you need today?". The list offered same-for-same mechanical and plumbing, re-roof,
// re-siding, sewer and tank, and no solar, PV, building or electrical option; the page said permits
// that need plan review go through the city's digital plan-submittal process. The learner logged
// `choice_tiles_unmatched`, then the planner ticked "Re-Roof RESIDENTIAL" and pressed Next, and the
// draft recipe saved that step. A replay of it would have applied for the wrong permit.
//
// The fixtures are synthetic loopback replicas (invented wording, no portal or city named). The
// stub planner does what the live one did: it ticks the nearest option and presses Next.
//
//   MUST PASS
//     [1] a type list as a CHECKBOX GROUP with no solar option -> the learn stops (stopReason
//         type_not_offered, "…does not offer a solar, electrical or building application online"), names the
//         options and quotes the page's plan-submittal sentence; nothing ticked, Next never
//         requested, no type step in the recipe, the planner never asked about the page.
//     [2] the same as a RADIO GROUP on another layout (role=radiogroup, question in a <p>, a table)
//         -> the same stop, on the structural track, with no sentence to quote (none on the page).
//     [3] a SELECT "Application Type" with no match -> the same stop.
//     [4] a radio group WITH a solar option among others: the planner's pick of "Re-Roof" is refused
//         (no step, not checked), its pick of the solar option goes through, and the walk advances.
//     [5] tiles with a solar option among others -> the chooser picks the solar tile (the shared
//         track helper is the chooser's own).
//     [6] REPLAY: a stored step ticking "Re-Roof RESIDENTIAL" under the type question stops for a
//         person (nothing ticked, Next never requested); a stored "permit type: Re-Roof" click stops
//         too; a stored solar pick on [4]'s page replays and advances.
//     [10] the same list as LINKS under "Which type of permit do you need?": the planner's navigate
//         to "Re-Roof Permit" is refused, never followed, never recorded.
//     [12] REPLAY of the learn's own record-type picks (person-verified #166, or the record-type
//         pass's, and the category it ticked): a stored "Residential Alteration" or "Residential" on a
//         combo job replays and advances, as the learn made it (the learn's type-choice pass leaves those lists alone).
//     [12] (#373 review) the same "Residential Alteration" stored as an ORDINARY pick replays too: it
//         names no other kind of work, so it is a classification, never refused at replay.
//     [13] (#373 review) the question wording alone is not evidence. Each row of the review's table, a
//         select under "Application Type" / "Permit Type" whose options name no other kind of work
//         (Residential/Commercial, Level 1/2/3, New/Revision/Renewal, New Construction/Alteration/…,
//         Private/Customer Generation, Inverter-based sizes, Over the counter/Plan review): a learn with
//         no discipline does NOT stop, the planner's pick is recorded and Next is pressed, and the
//         learned steps replay and advance. "Permit Type: Electrical / Mechanical / Plumbing" as a
//         radio group with no discipline: "Electrical" goes through, as the replay accepts it.
//   MUST EXCLUDE
//     [12] an ordinary stored pick of "Re-Roof" on the same list still stops for a person.
//     [13] the Electrical / Mechanical / Plumbing list on the STRUCTURAL track stops (a building-permit
//         run; the list names other kinds of work and no building application).
//     [11] a bare Yes/No radio group with no question of its own under a type-question heading -> not
//         a type list: the pick is recorded and the walk advances.
//     [7] two plausible solar types (roof-mount vs ground-mount tiles) -> the existing "ambiguous"
//         memo, unchanged: no type_not_offered stop, no type_choice event.
//     [8] an ordinary form page with "Owner or contractor?" under a heading that asks the type
//         question -> not a type choice: the planner's "Owner" pick is recorded and Next is pressed.
//     [9] the predicate: "Type of Work" / "Work Type" is a detail of the application, never a type
//         question; a page with no other-process sentence quotes nothing.
//
//   npx tsx portal-bot/src/adapters/typeChoiceGuard.dom.smoke.ts
import "../smokeArtifactDirs"; // hand-run safe: artifact dirs default to a temp folder, never data/
import http from "node:http";
import { chromium, type Page } from "playwright";
import type { PortalRecipe, ProjectRecord, RecipeStep } from "../../../shared/src/types";
import { chooseApplicationType } from "./applicationEntry";
import { AutoLearnAdapter, type LearnPlanner, type LearnPlanRequest } from "./autoLearnAdapter";
import { RecipeAdapter } from "./recipeAdapter";
import * as tc from "./typeChoice";
import { gapFillMayAnswer } from "../llmGapFill";

delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
process.env.ENTRY_SETTLE_MS = "0";
process.env.PORTAL_SECTION_READY_MS = "2000";

let failures = 0;
let passes = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  if (ok) { passes++; console.log(`  ok   - ${label}`); }
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};

const ELSEWHERE = "Permits that require plan review cannot be applied for on this portal and must go through the digital plan submittal process.";
const shell = (body: string): string => `<!doctype html><html><head><meta charset="utf-8"><style>.tile{cursor:pointer;border:1px solid #999;padding:12px;margin:8px;min-height:50px}</style></head><body style="font:14px sans-serif;padding:16px">${body}</body></html>`;
// Next goes to <page>-next carrying what is ticked; with nothing ticked it stays and says so.
const nextScript = (to: string, sel: string): string => `<script>document.getElementById('next').addEventListener('click', function () {
  var on = Array.prototype.slice.call(document.querySelectorAll('${sel}')).filter(function (i) { return i.checked || (i.tagName === 'SELECT' && i.value); });
  if (!on.length) { document.getElementById('err').textContent = 'Please choose an application type.'; return; }
  location.href = '${to}?picked=' + encodeURIComponent(on.map(function (i) { return i.tagName === 'SELECT' ? i.value : i.getAttribute('data-v'); }).join('|'));
});</script>`;

const A_OPTIONS = ["Mechanical (same for same) RESIDENTIAL", "Plumbing (same for same) RESIDENTIAL", "Re-Roof RESIDENTIAL", "Re-Siding RESIDENTIAL", "Sewer and Tank RESIDENTIAL"];
const B_OPTIONS = ["Fence", "Sewer and Tank", "Water Heater Replacement", "Re-Roof"];
const C_OPTIONS = ["Fence", "Residential Solar Photovoltaic", "Re-Roof"];
const D_OPTIONS = ["Fence", "Re-Roof", "Water Heater Replacement"];
const C_SOLAR = "Residential Solar Photovoltaic";
// [12] a record-type list whose types fall outside the type vocabulary for a combo job.
const R_OPTIONS = ["Residential Alteration", "Fence", "Re-Roof"];
// [13] the review's table: lists a solar job legitimately answers under a type-sounding label.
const TABLE: Array<{ question: string; options: string[]; pick: string }> = [
  { question: "Application Type", options: ["Residential", "Commercial"], pick: "Residential" },
  { question: "Application Type", options: ["Level 1", "Level 2", "Level 3"], pick: "Level 2" },
  { question: "Application Type", options: ["New", "Revision", "Renewal"], pick: "New" },
  { question: "Permit Type", options: ["New Construction", "Alteration", "Addition", "Repair"], pick: "Alteration" },
  { question: "Application Type", options: ["Private Generation", "Customer Generation - Net Billing"], pick: "Customer Generation - Net Billing" },
  { question: "Select application type", options: ["Inverter-based ≤ 25 kW", "Inverter-based > 25 kW"], pick: "Inverter-based ≤ 25 kW" },
  { question: "Permit Type", options: ["Over the counter", "Plan review"], pick: "Over the counter" },
];
const EMP_OPTIONS = ["Electrical", "Mechanical", "Plumbing"];
const htmlEsc = (t: string): string => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const PAGES: Record<string, string> = {
  // [1] checkbox group under a fieldset legend, the plan-submittal sentence beside it.
  "/a": shell(`<h1>Online Permits</h1>
    <form onsubmit="return false"><fieldset><legend>What type of application do you need today?</legend>
    ${A_OPTIONS.map((o, i) => `<div><input type="checkbox" id="a${i}" name="a${i}" data-v="${o}"><label for="a${i}">${o}</label></div>`).join("")}
    </fieldset><p>${ELSEWHERE} Call us with questions.</p><div id="err" style="color:#b00"></div>
    <button type="button" id="next">Next</button></form>${nextScript("/a-next", "input[type=checkbox]")}`),
  // [2] radio group, another layout: the question is a <p> naming a role=radiogroup; the options sit in a table.
  "/b": shell(`<h2>New request</h2>
    <div class="q"><p id="q1">Select a permit type</p><div role="radiogroup" aria-labelledby="q1"><table>
    ${B_OPTIONS.map((o, i) => `<tr><td><input type="radio" name="ptype" id="b${i}" data-v="${o}"></td><td><label for="b${i}">${o}</label></td></tr>`).join("")}
    </table></div></div><div id="err" style="color:#b00"></div><button type="button" id="next">Next</button>${nextScript("/b-next", "input[type=radio]")}`),
  // [4] radio group with the solar option among others.
  "/c": shell(`<h2>Apply</h2><fieldset><legend>Which type of permit are you applying for?</legend>
    ${C_OPTIONS.map((o, i) => `<div><input type="radio" name="kind" id="c${i}" data-v="${o}"><label for="c${i}">${o}</label></div>`).join("")}
    </fieldset><div id="err" style="color:#b00"></div><button type="button" id="next">Next</button>${nextScript("/c-next", "input[type=radio]")}`),
  // [3] a select.
  "/d": shell(`<h2>Start</h2><div><label for="appType">Application Type</label><select id="appType" name="appType"><option value="">Select…</option>${D_OPTIONS.map((o) => `<option>${o}</option>`).join("")}</select></div>
    <div id="err" style="color:#b00"></div><button type="button" id="next">Next</button>${nextScript("/d-next", "select")}`),
  // [5] tiles with the solar one among others.
  "/t": shell(`<h1>Choose a permit</h1><div id="choices">
      <div class="tile"><h3>Fence Permit</h3><p>A fence over six feet.</p></div>
      <div class="tile"><h3>Residential Solar Permit</h3><p>Rooftop PV on a dwelling.</p></div>
      <div class="tile"><h3>Re-Roof Permit</h3><p>Same-for-same roofing.</p></div>
    </div><script>document.getElementById('choices').addEventListener('click', function (e) { var t = e.target.closest('.tile'); if (t) location.href = '/chosen?tile=' + encodeURIComponent(t.querySelector('h3').textContent); });</script>`),
  // [7] two plausible solar types as tiles (roof vs ground mount).
  "/e": shell(`<h1>Choose a permit</h1><div id="choices">
      <div class="tile"><h3>Residential Solar Permit - Roof Mount</h3><p>Panels on the roof.</p></div>
      <div class="tile"><h3>Residential Solar Permit - Ground Mount</h3><p>Panels on a rack in the yard.</p></div>
    </div><script>document.getElementById('choices').addEventListener('click', function (e) { var t = e.target.closest('.tile'); if (t) location.href = '/chosen?tile=' + encodeURIComponent(t.querySelector('h3').textContent); });</script>`),
  // [8] an ordinary form page under a heading that asks the type question; its radio group asks something else.
  "/f": shell(`<h3>What type of application do you need today?</h3><p>Residential solar.</p>
    <p>Owner or contractor?</p><label><input type="radio" name="oc" data-v="Owner" id="o1"> Owner</label> <label><input type="radio" name="oc" data-v="Contractor" id="o2"> Contractor</label>
    <div><label for="addr">Site Address</label><input id="addr" name="addr"></div>
    <div id="err" style="color:#b00"></div><button type="button" id="next">Next</button>${nextScript("/f-next", "input[type=radio]")}`),
  // [11] a Yes/No radio group with no readable question of its own, under a heading that asks the type question.
  "/h": shell(`<h3>What type of application do you need today?</h3>
    <ul><li><label><input type="radio" name="yn" data-v="Yes"> Yes</label></li><li><label><input type="radio" name="yn" data-v="No"> No</label></li></ul>
    <div id="err" style="color:#b00"></div><button type="button" id="next">Next</button>${nextScript("/h-next", "input[type=radio]")}`),
  // [12] a record-type page whose CATEGORY checkboxes open the types under them.
  "/s": shell(`<h1>Select a Record Type</h1><fieldset><legend>Choose one of the following available record types.</legend>
    ${["Residential", "Non-Residential"].map((o, i) => `<div><input type="checkbox" id="s${i}" name="s${i}" data-v="${o}"><label for="s${i}">${o}</label></div>`).join("")}
    </fieldset><div id="err" style="color:#b00"></div><button type="button" id="next">Next</button>${nextScript("/s-next", "input[type=checkbox]")}`),
  // [12] a record-type page: the question is the list's own, the types are a radio group.
  "/r": shell(`<h1>Select a Record Type</h1><fieldset><legend>Choose one of the following available record types.</legend>
    ${R_OPTIONS.map((o, i) => `<div><input type="radio" name="rt" id="r${i}" data-v="${o}"><label for="r${i}">${o}</label></div>`).join("")}
    </fieldset><div id="err" style="color:#b00"></div><button type="button" id="next">Next</button>${nextScript("/r-next", "input[type=radio]")}`),
  // [13] the review's table, one select page per row; and Electrical / Mechanical / Plumbing as radios.
  ...Object.fromEntries(TABLE.map((row, n) => [`/x${n}`, shell(`<h2>Start</h2><div><label for="sel${n}">${htmlEsc(row.question)}</label><select id="sel${n}" name="sel${n}"><option value="">Select…</option>${row.options.map((o) => `<option>${htmlEsc(o)}</option>`).join("")}</select></div>
    <div id="err" style="color:#b00"></div><button type="button" id="next">Next</button>${nextScript(`/x${n}-next`, "select")}`)])),
  "/emp": shell(`<h2>Start</h2><fieldset><legend>Permit Type</legend>
    ${EMP_OPTIONS.map((o, i) => `<div><input type="radio" name="emp" id="emp${i}" data-v="${o}"><label for="emp${i}">${o}</label></div>`).join("")}
    </fieldset><div id="err" style="color:#b00"></div><button type="button" id="next">Next</button>${nextScript("/emp-next", "input[type=radio]")}`),
  // [10] the type list as LINKS under a heading that asks the question.
  "/g": shell(`<h2>Which type of permit do you need?</h2><ul>
    <li><a href="/g-next?picked=Fence">Fence Permit</a></li><li><a href="/g-next?picked=Re-Roof">Re-Roof Permit</a></li><li><a href="/g-next?picked=Sewer">Sewer Repair Permit</a></li></ul>`),
};
const NEXT_PAGE = (title: string): string => shell(`<h1>${title}</h1><p>Step 2 of 4</p><label for="desc">Description of work</label><input id="desc" name="desc"><button type="button">Next</button>`);

const hits: string[] = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url || "/", "http://127.0.0.1");
  hits.push(`${u.pathname}${u.search}`);
  let body = PAGES[u.pathname];
  if (!body && /-next$|^\/chosen$/.test(u.pathname)) body = NEXT_PAGE(`Application details (${u.searchParams.get("picked") ?? u.searchParams.get("tile") ?? ""})`);
  if (!body) { res.writeHead(404); res.end("nope"); return; }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(body);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const browser = await chromium.launch();

type Run = { result: Record<string, unknown>; steps: RecipeStep[]; events: Array<Record<string, unknown>>; requests: LearnPlanRequest[]; hits: string[]; checked: string[]; url: string };
const labelOf = (s: RecipeStep): string => String(s.selector?.label ?? s.selector?.name ?? s.selector?.text ?? s.note ?? "");
const typeEvents = (r: Run): Array<Record<string, unknown>> => r.events.filter((e) => /^type_choice_/.test(String(e.type)));

/** The planner as the live one behaved: on its first look it picks every label in `picks` (a select
 *  gets `selectValue`), fills the address if asked, and presses Next; afterwards it says review. */
function stubPlanner(picks: string[], selectValue?: string): LearnPlanner {
  let asked = 0;
  return async (req) => {
    asked++;
    if (asked > 1) return { fills: [], atReview: true };
    const fills: Array<{ selectorIndex: number; value: string }> = [];
    req.fields.forEach((f, i) => {
      const l = String(f.label ?? "").trim();
      if ((f.fieldType === "checkbox" || f.fieldType === "radio") && picks.includes(l)) fills.push({ selectorIndex: i, value: "true" });
      if (f.fieldType === "select" && selectValue) fills.push({ selectorIndex: i, value: selectValue });
      if (f.fieldType === "text" && /site address/i.test(l)) fills.push({ selectorIndex: i, value: "1 Test St" });
    });
    const next = req.fields.findIndex((f) => f.fieldType === "button" && /^next$/i.test(String(f.label ?? "").trim()));
    return { fills, ...(next >= 0 ? { advanceSelectorIndex: next } : {}), atReview: false };
  };
}

async function learn(path: string, permitType: string, planner: LearnPlanner): Promise<Run> {
  const from = hits.length;
  const ctx = await browser.newContext();
  ctx.setDefaultTimeout(8000);
  await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
  const page: Page = await ctx.newPage();
  await page.goto(`${base}${path}`);
  const requests: LearnPlanRequest[] = [];
  const recording: LearnPlanner = async (req) => { requests.push(req); return planner(req); };
  const adapter = new AutoLearnAdapter("Type Choice Test", recording, { maxPages: 2, budgetMs: 120_000, policyProfile: "permit_standard" });
  (adapter as unknown as { page: unknown }).page = page;
  const events: Array<Record<string, unknown>> = [];
  const holder = adapter as unknown as { debug?: { event: (e: Record<string, unknown>) => void } };
  if (holder.debug && typeof holder.debug.event === "function") {
    const orig = holder.debug.event.bind(holder.debug);
    holder.debug.event = (e) => { events.push(e); orig(e); };
  } else holder.debug = { event: (e) => { events.push(e); } };
  const result = await adapter.learn(
    { portalUrl: `${base}${path}` } as never,
    { projectAddress: "1 Test St, Springfield, IL, 62701", city: "Springfield", state: "IL", zip: "62701", homeownerName: "T", ...(permitType ? { permitType } : {}) } as never,
  ) as unknown as Record<string, unknown>;
  const checked = await page.evaluate(() => (Array.from(document.querySelectorAll("input:checked")) as HTMLInputElement[]).map((i) => i.getAttribute("data-v") || i.id)).catch(() => [] as string[]);
  const url = page.url();
  await ctx.close().catch(() => null);
  return { result, steps: (result.steps as RecipeStep[]) ?? [], events, requests, hits: hits.slice(from), checked, url };
}

const brief = (r: Run): string => JSON.stringify({ ok: r.result.ok, stop: r.result.stopReason, msg: String(r.result.message ?? "").slice(0, 400), steps: r.steps.map((s) => `${s.action}:${labelOf(s)}`), hits: r.hits, checked: r.checked, ev: typeEvents(r) });
const NOT_OFFERED = (track: string): RegExp => new RegExp(`this portal does not offer an? ${track} application online`);

// ── [1] checkbox group, no solar option, solar track ───────────────────────────────────────────────
console.log("\n[1] a checkbox type list with no solar option (no discipline: every track)");
{
  const r = await learn("/a", "", stubPlanner(["Re-Roof RESIDENTIAL"]));
  console.log(`   ${brief(r)}`);
  const msg = String(r.result.message ?? "");
  check("[1] the learn STOPS, named: stopReason type_not_offered, not ok", r.result.ok === false && r.result.stopReason === "type_not_offered", brief(r));
  // No discipline: the run is held to every track (#373 review), and the reason names them all.
  check("[1] ...with the reason 'this portal does not offer a solar, electrical or building application online'", NOT_OFFERED("solar, electrical or building").test(msg), msg);
  check("[1] ...naming every option the page offered", A_OPTIONS.every((o) => msg.includes(`"${o}"`)), msg);
  check("[1] ...and quoting the page's own plan-submittal sentence", msg.includes(ELSEWHERE), msg);
  check("[1] nothing was ticked", r.checked.length === 0, JSON.stringify(r.checked));
  check("[1] Next was never pressed (the next page was never requested)", !r.hits.some((h) => h.startsWith("/a-next")), JSON.stringify(r.hits));
  check("[1] no type step in the recipe (no step names any offered option)", !r.steps.some((s) => A_OPTIONS.some((o) => labelOf(s).includes(o))), JSON.stringify(r.steps.map(labelOf)));
  check("[1] the planner was never asked about the page", r.requests.length === 0, `${r.requests.length} request(s)`);
}

// ── [2] radio group, another layout, structural track, no other-process sentence ─────────────────
console.log("\n[2] a radio type list on another layout (structural track)");
{
  const r = await learn("/b", "structural", stubPlanner(["Sewer and Tank"]));
  console.log(`   ${brief(r)}`);
  const msg = String(r.result.message ?? "");
  check("[2] the learn STOPS, named (type_not_offered), for the structural track", r.result.ok === false && r.result.stopReason === "type_not_offered" && NOT_OFFERED("structural").test(msg), brief(r));
  check("[2] ...naming the options", B_OPTIONS.every((o) => msg.includes(`"${o}"`)), msg);
  check("[2] ...and quoting nothing: the page names no other process", !/The page says:/.test(msg), msg);
  check("[2] nothing ticked, Next never requested, no type step",
    r.checked.length === 0 && !r.hits.some((h) => h.startsWith("/b-next")) && !r.steps.some((s) => B_OPTIONS.includes(labelOf(s))), brief(r));
}

// ── [3] select ──────────────────────────────────────────────────────────────────────────────────
console.log("\n[3] a select type list with no match (electrical track)");
{
  const r = await learn("/d", "electrical", stubPlanner([], "Re-Roof"));
  console.log(`   ${brief(r)}`);
  const msg = String(r.result.message ?? "");
  check("[3] the learn STOPS, named (type_not_offered, electrical)", r.result.ok === false && r.result.stopReason === "type_not_offered" && NOT_OFFERED("electrical").test(msg), brief(r));
  check("[3] ...naming the options, never the placeholder", D_OPTIONS.every((o) => msg.includes(`"${o}"`)) && !msg.includes("Select…"), msg);
  check("[3] nothing selected, Next never requested, no select step",
    !r.hits.some((h) => h.startsWith("/d-next")) && !r.steps.some((s) => s.action === "select"), brief(r));
}

// ── [4] a radio group with the solar option: the wrong pick refused, the solar pick kept ────────────
console.log("\n[4] a radio type list WITH a solar option: the planner picks Re-Roof, then the solar one");
{
  const r = await learn("/c", "electrical", stubPlanner(["Re-Roof", C_SOLAR]));
  console.log(`   ${brief(r)}`);
  check("[4] no stop: the list offers this job's type", r.result.stopReason !== "type_not_offered", brief(r));
  check("[4] the pick of \"Re-Roof\" was REFUSED (event type_choice_pick_refused) and never recorded",
    r.events.some((e) => e.type === "type_choice_pick_refused" && e.label === "Re-Roof") && !r.steps.some((s) => labelOf(s) === "Re-Roof"), brief(r));
  check(`[4] the pick of "${C_SOLAR}" went through and is recorded`, r.steps.some((s) => s.action === "check" && labelOf(s) === C_SOLAR), brief(r));
  check("[4] the walk advanced with the solar type picked", r.hits.some((h) => h === `/c-next?picked=${encodeURIComponent(C_SOLAR)}`), JSON.stringify(r.hits));
}

// ── [5] tiles with a solar option: the chooser picks it ─────────────────────────────────────────────
console.log("\n[5] tiles with the solar type among others");
{
  const ctx = await browser.newContext();
  await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
  const page = await ctx.newPage();
  for (const discipline of ["", "electrical", "structural"]) {
    await page.goto(`${base}/t`);
    const picked = await chooseApplicationType(page, tc.typeChoiceTrackOf(discipline));
    check(`[5] ${discipline || "no discipline"}: the chooser picks the solar tile`, picked.ok && picked.choice.label === "Residential Solar Permit",
      picked.ok ? picked.choice.label : JSON.stringify(picked.refusal));
  }
  await ctx.close();
}

// ── [6] replay ───────────────────────────────────────────────────────────────────────────────────
console.log("\n[6] replay of stored type steps");
async function replay(path: string, steps: RecipeStep[], fieldValues: Record<string, string>): Promise<{ ok: boolean; message: string; hits: string[]; checked: string[] }> {
  const from = hits.length;
  const recipe = {
    id: "type-choice", scopeType: "ahj", profileKey: "il|springfield|", state: "IL", ahj: "Springfield", utility: "",
    portalPlatform: "", portalUrl: `${base}${path}`, status: "complete", version: 1, createdBy: "smoke", createdAt: "", updatedAt: "", notes: "",
    steps: [{ action: "goto", value: `${base}${path}`, note: "open" } as RecipeStep, ...steps, { action: "stopForReview" } as RecipeStep],
  } as unknown as PortalRecipe;
  const ctx = await browser.newContext();
  ctx.setDefaultTimeout(8000);
  await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
  const page = await ctx.newPage();
  const adapter = new RecipeAdapter(recipe, fieldValues, {}, { autoSubmit: false });
  (adapter as unknown as { page: unknown }).page = page;
  let res: { ok: boolean; message: string };
  try { res = await adapter.fillApplication({} as ProjectRecord); } catch (e) { res = { ok: false, message: `threw ${String(e).slice(0, 300)}` }; }
  const checked = await page.evaluate(() => (Array.from(document.querySelectorAll("input:checked")) as HTMLInputElement[]).map((i) => i.getAttribute("data-v") || i.id)).catch(() => [] as string[]);
  await ctx.close().catch(() => null);
  return { ok: res.ok, message: String(res.message ?? ""), hits: hits.slice(from), checked };
}
const nextStep: RecipeStep = { action: "click", selector: { role: "button", name: "Next", exact: true }, note: "advance: Next" } as RecipeStep;
{
  const w = await replay("/a", [{ action: "check", selector: { label: "Re-Roof RESIDENTIAL" }, value: "true", note: "Re-Roof RESIDENTIAL" } as RecipeStep, nextStep], {});
  console.log(`   R1 ${JSON.stringify(w).slice(0, 500)}`);
  check("[6] R1: a stored tick of \"Re-Roof RESIDENTIAL\" under the type question STOPS for a person",
    !w.ok && /a person decides the application type/.test(w.message), w.message);
  check("[6] R1: ...nothing ticked, Next never requested", w.checked.length === 0 && !w.hits.some((h) => h.startsWith("/a-next")), JSON.stringify(w));
}
{
  const w = await replay("/a", [{ action: "click", selector: { text: "Re-Roof RESIDENTIAL" }, note: "permit type: Re-Roof RESIDENTIAL" } as RecipeStep, nextStep], { permitType: "electrical" });
  console.log(`   R2 ${JSON.stringify(w).slice(0, 500)}`);
  check("[6] R2: a stored \"permit type: Re-Roof RESIDENTIAL\" click STOPS for a person, nothing clicked",
    !w.ok && /a person decides the application type/.test(w.message) && w.checked.length === 0 && !w.hits.some((h) => h.startsWith("/a-next")), JSON.stringify(w));
}
{
  const w = await replay("/c", [{ action: "check", selector: { label: C_SOLAR }, value: "true", note: C_SOLAR } as RecipeStep, nextStep], { permitType: "electrical" });
  console.log(`   R3 ${JSON.stringify(w).slice(0, 500)}`);
  check("[6] R3 (must pass): a stored solar pick replays and advances",
    !/a person decides the application type/.test(w.message) && w.hits.some((h) => h === `/c-next?picked=${encodeURIComponent(C_SOLAR)}`), JSON.stringify(w));
}

// ── [12] the learn's own record-type picks replay as the learn made them ────────────────────────────
// The person-verified record type (#166), the record-type pass's pick and the category it opened are
// ticked by the learn directly; the learn's type-choice pass leaves those lists alone, so replay must
// too. The same option stored as an ordinary pick is still held to the job's type. (The verified
// case is a pin: a verified CHECK step already replays by label through the record-type route,
// recipeAdapter executeStepInner's isRecordTypeStep branch, before the type-pick check is reached.)
console.log("\n[12] replay of the learn's own record-type picks on a combo job");
{
  const w = await replay("/s", [{ action: "check", selector: { label: "Residential" }, value: "true", note: "record type category: Residential" } as RecipeStep, nextStep], { permitType: "combo" });
  console.log(`   R12 category ${JSON.stringify(w).slice(0, 400)}`);
  check("[12] (must pass) a stored record-type CATEGORY tick (\"Residential\") on a combo job replays and advances",
    !/a person decides the application type/.test(w.message) && w.hits.some((h) => h === "/s-next?picked=Residential"), JSON.stringify(w));
}
for (const [tag, note] of [["verified", "record type (verified): Residential Alteration"], ["record-type pass", "record type: Residential Alteration"]] as const) {
  const w = await replay("/r", [{ action: "check", selector: { label: "Residential Alteration" }, value: "true", note } as RecipeStep, nextStep], { permitType: "combo" });
  console.log(`   R12 ${tag} ${JSON.stringify(w).slice(0, 400)}`);
  check(`[12] (must pass) a stored ${tag} pick of "Residential Alteration" on a combo job replays and advances`,
    !/a person decides the application type/.test(w.message) && w.hits.some((h) => h === `/r-next?picked=${encodeURIComponent("Residential Alteration")}`), JSON.stringify(w));
}
{
  const w = await replay("/r", [{ action: "check", selector: { label: "Residential Alteration" }, value: "true", note: "Residential Alteration" } as RecipeStep, nextStep], { permitType: "combo" });
  console.log(`   R12 ordinary ${JSON.stringify(w).slice(0, 400)}`);
  check("[12] (must pass, #373 review) the same option stored as an ORDINARY pick replays and advances: it names no other kind of work",
    !/a person decides the application type/.test(w.message) && w.hits.some((h) => h === `/r-next?picked=${encodeURIComponent("Residential Alteration")}`), JSON.stringify(w));
}
{
  const w = await replay("/r", [{ action: "check", selector: { label: "Re-Roof" }, value: "true", note: "Re-Roof" } as RecipeStep, nextStep], { permitType: "combo" });
  console.log(`   R12 re-roof ${JSON.stringify(w).slice(0, 400)}`);
  check("[12] (must exclude) an ordinary stored pick of \"Re-Roof\" on the same list STOPS for a person, nothing ticked, Next never requested",
    !w.ok && /a person decides the application type/.test(w.message) && w.checked.length === 0 && !w.hits.some((h) => h.startsWith("/r-next")), JSON.stringify(w));
}

// ── [13] the review's table: a type-sounding label over a classification of the same application ───
console.log("\n[13] the review's table: no stop, the pick goes through, the learned steps replay");
for (const [n, row] of TABLE.entries()) {
  const tag = `${row.question}: ${row.options.join(" / ")}`;
  const r = await learn(`/x${n}`, "", stubPlanner([], row.pick));
  console.log(`   L13.${n} ${brief(r)}`);
  const picked = `/x${n}-next?picked=${encodeURIComponent(row.pick)}`;
  check(`[13] ${tag}: the learn does NOT stop, the pick "${row.pick}" is recorded and Next is pressed`,
    r.result.stopReason !== "type_not_offered" && !r.events.some((e) => e.type === "type_choice_pick_refused" || e.type === "type_choice_not_offered")
      && r.steps.some((s) => s.action === "select") && r.hits.includes(picked), brief(r));
  // The learned steps, through the real write path, replayed on a job with no discipline known.
  const learned = r.steps.filter((s) => s.action === "select" || (s.action === "click" && /next/i.test(labelOf(s))));
  const w = await replay(`/x${n}`, learned, {});
  console.log(`   R13.${n} ${JSON.stringify(w).slice(0, 300)}`);
  check(`[13] ${tag}: the learned pick replays and advances`, learned.length >= 2 && !/a person decides the application type/.test(w.message) && w.hits.includes(picked), JSON.stringify({ learned: learned.map((s) => `${s.action}:${labelOf(s)}=${s.value ?? ""}`), w }));
}
{
  const r = await learn("/emp", "", stubPlanner(["Electrical"]));
  console.log(`   L13.emp ${brief(r)}`);
  check("[13] Permit Type: Electrical / Mechanical / Plumbing, NO discipline: no stop, \"Electrical\" is recorded and Next is pressed",
    r.result.stopReason !== "type_not_offered" && r.steps.some((s) => s.action === "check" && labelOf(s) === "Electrical") && r.hits.includes("/emp-next?picked=Electrical"), brief(r));
  const s = await learn("/emp", "structural", stubPlanner(["Electrical"]));
  console.log(`   L13.emp-structural ${brief(s)}`);
  check("[13] (must exclude) the same list on the STRUCTURAL track stops (type_not_offered), nothing ticked, Next never requested",
    s.result.stopReason === "type_not_offered" && s.checked.length === 0 && !s.hits.some((h) => h.startsWith("/emp-next")), brief(s));
}

// ── [7] two plausible solar types: the existing ambiguous memo, unchanged ──────────────────────────
console.log("\n[7] two plausible solar tiles (roof vs ground mount)");
{
  const r = await learn("/e", "electrical", stubPlanner([]));
  console.log(`   ${brief(r)}`);
  check("[7] no type_not_offered stop and no type_choice event (tiles are the chooser's)",
    r.result.stopReason !== "type_not_offered" && typeEvents(r).length === 0, brief(r));
  check("[7] the chooser's ambiguous refusal is what happened (permit_type_ambiguous), nothing chosen",
    r.events.some((e) => e.type === "permit_type_ambiguous") && !r.hits.some((h) => h.startsWith("/chosen")), brief(r));
}

// ── [8] an ordinary form page: "Owner or contractor?" is not a type choice ──────────────────────────
console.log("\n[8] an ordinary form page under a type-question heading");
{
  const r = await learn("/f", "electrical", stubPlanner(["Owner"]));
  console.log(`   ${brief(r)}`);
  check("[8] no stop and no type_choice event", r.result.stopReason !== "type_not_offered" && typeEvents(r).length === 0, brief(r));
  check("[8] the planner's \"Owner\" pick is recorded and Next was pressed",
    r.steps.some((s) => s.action === "check" && labelOf(s) === "Owner") && r.hits.some((h) => h === "/f-next?picked=Owner"), brief(r));
}

// ── [10] a type list of links: the planner's navigate to a non-matching type is refused ───────────────
console.log("\n[10] a type list as links: the planner navigates to \"Re-Roof Permit\"");
{
  let asked = 0;
  const planner: LearnPlanner = async (req) => {
    asked++;
    if (asked > 1) return { fills: [], atReview: true };
    const i = req.fields.findIndex((f) => String(f.label ?? "").trim() === "Re-Roof Permit");
    return { fills: [], ...(i >= 0 ? { navigateSelectorIndex: i } : {}), atReview: false };
  };
  const r = await learn("/g", "electrical", planner);
  console.log(`   ${brief(r)}`);
  check("[10] the navigate to \"Re-Roof Permit\" is REFUSED (type_choice_nav_refused), never followed, never recorded",
    r.events.some((e) => e.type === "type_choice_nav_refused" && e.label === "Re-Roof Permit") && !r.hits.some((h) => h.startsWith("/g-next")) && !r.steps.some((s) => /Re-Roof/.test(labelOf(s))), brief(r));
}

// ── [11] a Yes/No group with no question of its own under the type heading is not a type list ───────
console.log("\n[11] a bare Yes/No radio group under a type-question heading");
{
  const r = await learn("/h", "electrical", stubPlanner(["Yes"]));
  console.log(`   ${brief(r)}`);
  check("[11] no stop, no refusal: the Yes pick is recorded and Next was pressed",
    r.result.stopReason !== "type_not_offered" && !r.events.some((e) => e.type === "type_choice_pick_refused")
      && r.steps.some((s) => s.action === "check" && labelOf(s) === "Yes") && r.hits.some((h) => h === "/h-next?picked=Yes"), brief(r));
}

// ── [9] the predicate's edges ───────────────────────────────────────────────────────────────────────
console.log("\n[9] the shared question vocabulary");
check("[9] 'Type of Work' and 'Work Type' are details, never a type question", !tc.isTypeQuestion("Type of Work:") && !tc.isTypeQuestion("Work Type"));
check("[9] 'What type of application do you need today?', 'Select a permit type', 'Record Type' are type questions",
  tc.isTypeQuestion("What type of application do you need today?") && tc.isTypeQuestion("Select a permit type") && tc.isTypeQuestion("Record Type"));
check("[9] 'Owner or contractor?' is not", !tc.isTypeQuestion("Owner or contractor?"));
check("[9] a utility's names for the job match ('Net Energy Metering', 'NEM', 'Distributed Generation'); 'NEM Rebate' and 'Level 1' do not",
  tc.typeOptionMatches("Net Energy Metering", "solar") && tc.typeOptionMatches("NEM", "solar") && tc.typeOptionMatches("Distributed Generation", "solar")
    && !tc.typeOptionMatches("NEM Rebate", "solar") && !tc.typeOptionMatches("Level 1", "solar"));
check("[9] a bare Yes/No list is never a type list", tc.isPolarityList(["Yes", "No"]) && !tc.isPolarityList(["Yes", "Re-Roof"]));
check("[9] the gap-fill never answers a type choice (radio group or select), and still answers an ordinary one",
  !gapFillMayAnswer({ label: "Re-Roof", groupPrompt: "What type of application do you need today?" })
    && !gapFillMayAnswer({ label: "Application Type", options: ["Fence", "Re-Roof"], questions: ["Application Type"] })
    && gapFillMayAnswer({ label: "Owner", groupPrompt: "Owner or contractor?" })
    && gapFillMayAnswer({ label: "Permit Type", questions: ["Permit Type"] }));
check("[9] the other-process sentence: found when present, '' when the page names none",
  tc.otherProcessSentence(`Intro text here. ${ELSEWHERE} Thanks.`) === ELSEWHERE
    && tc.otherProcessSentence(`What type of application do you need today?
Re-Roof RESIDENTIAL
Sewer and Tank RESIDENTIAL
${ELSEWHERE}`) === ELSEWHERE
    && tc.otherProcessSentence(`Online Permits What type of application do you need today? Re-Roof RESIDENTIAL Sewer and Tank RESIDENTIAL ${ELSEWHERE}`,
      ["What type of application do you need today?", "Re-Roof RESIDENTIAL", "Sewer and Tank RESIDENTIAL"]) === ELSEWHERE
    && tc.otherProcessSentence("Pick the type that fits your project. Then press Next.") === "");
check("[9] a matched option on a list with a job type and a discipline type: the job type alone (the chooser's tiers)",
  JSON.stringify(tc.matchedTypeOptions(["Electrical Permit", "Residential Solar Permit", "Fence"], "electrical")) === JSON.stringify(["Residential Solar Permit"]));

await browser.close();
server.close();
console.log(`\ntypeChoiceGuard.dom.smoke: ${passes} passed, ${failures} failed (of ${passes + failures})`);
console.log(failures === 0 ? "typeChoiceGuard.dom.smoke: PASS" : `typeChoiceGuard.dom.smoke: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
