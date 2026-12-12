// A YES/NO ANSWER THE LEARN GAVE MUST HOLD; A SCHEMATIC SLOT TAKES THE ONE-LINE; THE REQUIRED SWEEP
// COUNTS RADIO GROUPS AND FILE SLOTS.
//
// Live (a utility PowerClerk program's "System Information" page, 2026-11-30), one learn left:
//   (1) two REQUIRED Yes/No questions — a battery one and a back-up generator one — unanswered,
//       though the planner had chosen "No" for each and the walk believed it had clicked them;
//   (2) the REQUIRED "System Schematic" slot empty ("no document of this job fits it", read as
//       optional) while the job held a split one-line diagram;
//   (3) and its result said its required-field sweep "found no required field left blank".
//
// This page is a synthetic replica of that page's SHAPE (no portal text, no ids from the live page):
//   - every Yes/No question is a caption + a red " * " span ABOVE a fieldset whose visually hidden
//     legend repeats the caption bare; the options are labelled just "Yes" / "No";
//   - the battery and generator options have ids that START WITH A DIGIT (generated ids do), so
//     `#<id>` is not valid CSS — the bug that sent both "No" clicks to the first "No" on the page;
//   - the radios are STYLED: ticking the input alone is put back by the widget's own model a moment
//     later; only clicking the LABEL changes the model (and so holds);
//   - three attachment slots: "System Schematic" * and "Site Plan diagram" * (asterisk beside the
//     heading, several wrappers above an input whose own label is the empty Browse face) and an
//     optional "Supplemental Attachments"; an attached slot turns into a disabled box with the file
//     name and Download / Remove buttons, as the live portal does.
// The job: no battery, no back-up generator (and, in the second run, a job silent about one), with a
// plan set, a split one-line and a site plan.
//
// KILL (3b)/(3c): put back the pre-R2 requiredControlSweep.ts -> the mark route adds requiredness beside
// generated legend layouts. The status-word route is origin/main's (the tagger run WITHOUT the mark route),
// so these checks compare the two: a legend main itself misreads is main's, not this PR's.
// Run: npx tsx portal-bot/src/adapters/learnRadioHoldSchematic.dom.smoke.ts
import "../smokeArtifactDirs"; // hand-run safe: artifact dirs default to a temp folder, never data/
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import type { ProjectRecord, RecipeStep } from "../../../shared/src/types";
import { AutoLearnAdapter, tagUploadControls, type LearnPlanner, type LearnResult, type UploadSlot } from "./autoLearnAdapter";
import { requiredMarkNearInPage, sweepEmptyRequiredControls } from "../requiredControlSweep";

let failures = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};

const EXPORT_Q = "Will the system send power back to the grid?";
const BATTERY_Q = "Is there any battery storage on this system?";
const GENERATOR_Q = "Is there any standby generator on site?";
// A question whose widget keeps NO answer, whatever is clicked: the walk's answer cannot hold, and
// must be named as not held (never left looking answered).
const LOCKED_Q = "Is the service panel behind a locked door?";

// One required Yes/No question, in the replica's shape. `base` is the option ids' stem.
const question = (base: string, group: string, caption: string): string => `
  <div class="p-2" data-type="RadioButtonListElement"><div class="row"><div class="mb-3 col-12">
    <div id="${base}Input"><div><div class="d-inline-block">
      <span class="d-inline" data-test-role="input-label">${caption}</span><span data-test-role="required-indicator" class="text-danger"> * </span>
      <button type="button" aria-label="help" class="help">?</button>
    </div></div>
    <fieldset><legend class="visually-hidden">${caption}</legend><div class="">
      <div class="ms-3 form-check"><input id="${base}Input_1" name="${group}" class="form-check-input" type="radio" value=""><label for="${base}Input_1" class="form-check-label">Yes</label></div>
      <div class="ms-3 form-check"><input id="${base}Input_2" name="${group}" class="form-check-input" type="radio" value=""><label for="${base}Input_2" class="form-check-label">No</label></div>
    </div></fieldset>
    </div>
  </div></div></div>`;

// One attachment slot. `required` puts the red " * " beside the heading — nowhere else.
const slot = (id: string, heading: string, required: boolean): string => `
  <div class="p-2" data-type="AttachmentElement" data-heading="${heading}"><div class="row align-items-baseline">
    <div class="d-inline-block col-auto"><label for="${id}" class="d-inline" data-test-role="input-label">${heading}</label>${required ? '<span data-test-role="required-indicator" class="text-danger"> * </span>' : ""}<button type="button" aria-label="help" class="help">?</button></div>
    <div class="col-12"><div class="row"><div class="col-6"><div class="row"><div class="col-auto">
      <div data-test-role="input-file-wrapper" class="wrap"><div data-test-role="input-file">
        <label tabindex="0" class="form-control pc-custom-file" data-browse="Browse"> <input class="invisible" type="file" id="${id}" accept=".docx, .xlsx, .csv, .pdf"></label>
      </div></div>
    </div></div></div></div></div>
  </div></div>`;

const UPLOADED = (id: string, name: string): string => `
  <div data-test-role="input-file-uploaded" class="input-group"><input id="${id}" disabled type="text" class="form-control" value="${name}">
  <button type="button" data-test-role="view-btn">Download</button><button type="button" data-test-role="remove-btn">Remove</button></div>
  <div class="small">Uploaded just now</div>`;

// `withLocked`: the page with the question whose widget keeps no answer (job-says), or without it
// (job-silent), so that run's ONLY blank is the generator question — and with the sweep extension
// killed its misses come back EMPTY, the false "none blank" of the live run.
// `genQ`: the generator question's wording ([F] asks it the ways portals do; default GENERATOR_Q).
const FORM = (withLocked: boolean, genQ = GENERATOR_Q): string => `
  <h2>System Details</h2>
  ${question("Xq", "g_export", EXPORT_Q)}
  ${question("7b", "g_battery", BATTERY_Q)}
  ${question("4g", "g_generator", genQ)}
  ${withLocked ? question("Lk", "g_locked", LOCKED_Q) : ""}
  ${slot("9schInput", "System Schematic", true)}
  ${slot("SitePlanInput", "Site Plan diagram", true)}
  ${slot("SuppInput", "Supplemental Attachments", false)}
  <div><button id="next" type="button">Next</button></div>`;

const REVIEW = `<h2>Review</h2><p>Please review your application before submitting.</p><button id="submit" type="button">Submit Application</button>`;

const PAGE = (withLocked: boolean, genQ = GENERATOR_Q): string => `<!doctype html><html><head><title>Edit Project</title><style>
  body { font: 14px sans-serif; padding: 16px }
  .visually-hidden { position: absolute !important; width: 1px !important; height: 1px !important; overflow: hidden !important; clip: rect(0,0,0,0) !important; white-space: nowrap !important }
  .invisible { visibility: hidden }
  .form-check { position: relative; padding-left: 1.8em; margin: 2px 0 }
  .form-check-input { position: absolute; left: 0; top: 2px; opacity: 0; width: 14px; height: 14px; margin: 0 }
  .form-check-label::before { content: ""; display: inline-block; width: 11px; height: 11px; border: 1px solid #333; border-radius: 50%; margin-right: 4px }
  .form-check-label[aria-checked="true"]::before { background: #333 }
  .pc-custom-file { display: inline-block; min-width: 14em; border: 1px solid #999; padding: 4px }
  .pc-custom-file::after { content: attr(data-browse) }
  .text-danger { color: #b00 }
</style></head>
<body><div id="app"></div>
<script>
  // The widget's own model: an option is selected only when its LABEL was clicked. Any change on
  // the input is re-rendered from the model a moment later (a Vue-style controlled component).
  var model = {};
  var uploads = {};
  window.__model = model;
  window.__uploads = uploads;
  function render(group) {
    var inputs = document.querySelectorAll('input[type=radio][name="' + group + '"]');
    for (var i = 0; i < inputs.length; i++) {
      inputs[i].checked = model[group] === inputs[i].id;
      var l = document.querySelector('label[for="' + inputs[i].id + '"]');
      if (l) l.setAttribute('aria-checked', String(model[group] === inputs[i].id));
    }
  }
  function wire() {
    var radios = document.querySelectorAll('input[type=radio]');
    for (var i = 0; i < radios.length; i++) {
      (function (r) {
        r.addEventListener('change', function () { setTimeout(function () { render(r.name); }, 60); });
        var l = document.querySelector('label[for="' + r.id + '"]');
        if (l) l.addEventListener('click', function () { if (r.name !== 'g_locked') model[r.name] = r.id; });
      })(radios[i]);
    }
    var files = document.querySelectorAll('input[type=file]');
    for (var j = 0; j < files.length; j++) {
      (function (f) {
        f.addEventListener('change', function () {
          var name = f.files && f.files[0] ? f.files[0].name : '';
          if (!name) return;
          var box = f.closest('[data-type="AttachmentElement"]');
          uploads[box.getAttribute('data-heading')] = name;
          var wrap = f.closest('[data-test-role="input-file-wrapper"]');
          wrap.innerHTML = ${JSON.stringify(UPLOADED("__ID__", "__NAME__"))}.replace('__ID__', f.id).replace('__NAME__', name);
        });
      })(files[j]);
    }
    document.getElementById('next').addEventListener('click', function () {
      document.getElementById('app').innerHTML = ${JSON.stringify(REVIEW)};
      window.__step = 2;
    });
  }
  document.getElementById('app').innerHTML = ${JSON.stringify(FORM(withLocked, genQ))};
  window.__step = 1;
  wire();
</script></body></html>`;

const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html" });
  const url = new URL(String(req.url ?? "/"), "http://x");
  res.end(PAGE(!url.pathname.startsWith("/nolock"), url.searchParams.get("gq") ?? GENERATOR_Q));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;

// The job's documents: a plan set, its split one-line and its site plan (tiny synthetic PDFs).
const docDir = fs.mkdtempSync(path.join(os.tmpdir(), "radio-hold-docs-"));
const doc = (name: string): string => { const p = path.join(docDir, name); fs.writeFileSync(p, "%PDF-1.4\n% synthetic\n"); return p; };
const DOCS = { plan_set: doc("zz-plan-set.pdf"), sld: doc("zz-one-line.pdf"), site_plan: doc("zz-site-plan.pdf") };

// The planner answers as the live one did: by INDEX, "No" for the battery and generator questions
// and "Yes" for the export one — it sees only the option words, never the questions.
const planner: LearnPlanner = async (req) => {
  if (/please review your application/i.test(req.bodyText)) return { fills: [], atReview: true };
  const next = req.fields.findIndex((f) => f.fieldType === "button" && /^next$/i.test(String(f.label ?? "").trim()));
  const radios = req.fields.map((f, i) => ({ f, i })).filter((x) => x.f.fieldType === "radio");
  const pick = (n: number) => (radios[n] ? [{ selectorIndex: radios[n].i, value: "true" }] : []);
  return { fills: [...pick(0), ...pick(3), ...pick(5), ...pick(7)], advanceSelectorIndex: next >= 0 ? next : undefined, atReview: false };
};

const browser = await chromium.launch();
type Run = { result: LearnResult; checked: Record<string, string>; uploads: Record<string, string>; events: string };
async function learnOn(tag: string, job: { hasBattery?: boolean; hasGenerator?: boolean }, pagePath = "/"): Promise<Run> {
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), `radio-hold-${tag}-`));
  process.env.AUTOLEARN_RUN_DIR = runDir;
  const adapter = new AutoLearnAdapter(`radio-hold smoke (${tag})`, planner, { policyProfile: "none", maxPages: 4, docsByType: DOCS, ...job });
  const ctx = await browser.newContext();
  await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
  const p = await ctx.newPage();
  // What the page holds as the walk leaves it: read on the Next click, before the review replaces it.
  await p.goto(`${base}${pagePath}`);
  await p.evaluate(() => {
    document.addEventListener("click", (e) => {
      const t = e.target as HTMLElement | null;
      if (t && t.id === "next") {
        const out: Record<string, string> = {};
        document.querySelectorAll("input[type=radio]").forEach((r) => { if ((r as HTMLInputElement).checked) out[(r as HTMLInputElement).name] = String((r.nextElementSibling as HTMLElement | null)?.textContent ?? ""); });
        (window as unknown as { __leftChecked: Record<string, string> }).__leftChecked = out;
      }
    }, true);
  });
  (adapter as unknown as { page: unknown }).page = p;
  const result = await adapter.learn({} as never, {} as ProjectRecord);
  const checked = await p.evaluate(() => (window as unknown as { __leftChecked?: Record<string, string> }).__leftChecked ?? {}).catch(() => ({}));
  const uploads = await p.evaluate(() => (window as unknown as { __uploads?: Record<string, string> }).__uploads ?? {}).catch(() => ({}));
  const dir = adapter.debug?.dir ?? "";
  const events = dir && fs.existsSync(path.join(dir, "events.jsonl")) ? fs.readFileSync(path.join(dir, "events.jsonl"), "utf8") : "";
  await ctx.close();
  return { result, checked: checked as Record<string, string>, uploads: uploads as Record<string, string>, events };
}

const T0 = Date.now();
const [main, silent] = await Promise.all([
  learnOn("job-says", { hasBattery: false, hasGenerator: false }),
  learnOn("job-silent", { hasBattery: false }, "/nolock"),
]);
console.log(`  [${((Date.now() - T0) / 1000).toFixed(0)}s] both learns finished`);
const misses = (r: LearnResult): string[] => r.requiredFieldMisses ?? [];
const checks = (r: LearnResult): RecipeStep[] => (r.steps ?? []).filter((s) => s.action === "check");
const stepFor = (r: LearnResult, idStem: string): RecipeStep | undefined => checks(r).find((s) => JSON.stringify(s.selector ?? {}).includes(idStem));
console.log(`   job-says:   reachedReview=${main.result.reachedReview} checked=${JSON.stringify(main.checked)} uploads=${JSON.stringify(main.uploads)} misses=${JSON.stringify(misses(main.result))}`);
console.log(`   job-silent: reachedReview=${silent.result.reachedReview} checked=${JSON.stringify(silent.checked)} misses=${JSON.stringify(misses(silent.result))}`);
const trail = (events: string): string => events.split("\n")
  .filter((l) => /"type":"(choice_[a-z_]+|presence_[a-z_]+|fills_did_not_hold|required_never_filled|upload_slot[a-z_]*|upload_slots_headed)"/.test(l))
  .map((l) => l.replace(/^\{"t":"[^"]*","ms":\d+,/, "{")).slice(0, 24).join("\n         ");
console.log(`   job-says trail:\n         ${trail(main.events)}`);
console.log(`   job-silent trail:\n         ${trail(silent.events)}`);

console.log("\n[A] a Yes/No answer the learn chose is HELD on the page it leaves (styled radios, digit-first ids)");
check("the battery question is left answered No", main.checked.g_battery === "No", `left checked: ${JSON.stringify(main.checked)}`);
check("the generator question is left answered No", main.checked.g_generator === "No", `left checked: ${JSON.stringify(main.checked)}`);
check("the export question is left answered Yes (its click held through the label)", main.checked.g_export === "Yes", `left checked: ${JSON.stringify(main.checked)}`);
const LOCKED_NOT_HELD = `${LOCKED_Q} (answer "No" did not hold)`;
check("an answer the widget will not keep is named as NOT HELD, by its question (fills_did_not_hold)", main.events.split("\n").some((l) => /"type":"fills_did_not_hold"/.test(l) && l.includes(JSON.stringify(LOCKED_NOT_HELD))), trail(main.events));
check("…and it is a required miss under that name, once (no bare \"No\", no second copy)", JSON.stringify(misses(main.result)) === JSON.stringify([LOCKED_NOT_HELD]), JSON.stringify(misses(main.result)));

console.log("\n[B] job-dependent questions are answered from the job, bound, never a guessed literal");
const bat = stepFor(main.result, "7bInput_2");
const gen = stepFor(main.result, "4gInput_2");
check("the battery No is recorded bound to hasBattery", bat?.field === "hasBattery", `step: ${JSON.stringify(bat ?? null)}`);
check("the generator No is recorded bound to hasGenerator", gen?.field === "hasGenerator", `step: ${JSON.stringify(gen ?? null)}`);
check("no Yes option of either question is recorded", !stepFor(main.result, "7bInput_1") && !stepFor(main.result, "4gInput_1"), JSON.stringify(checks(main.result).map((s) => s.selector)));
check("a job silent about a generator: the generator question is NOT answered (left for a person)", !silent.checked.g_generator && !stepFor(silent.result, "4gInput_"), `left checked: ${JSON.stringify(silent.checked)}; steps: ${JSON.stringify(checks(silent.result).map((s) => s.selector))}`);

console.log("\n[C] the schematic slot takes the one-line, the site-plan slot the site plan, the optional slot nothing");
check("System Schematic holds the one-line", /one-line/.test(main.uploads["System Schematic"] ?? ""), JSON.stringify(main.uploads));
check("Site Plan diagram holds the site plan", /site-plan/.test(main.uploads["Site Plan diagram"] ?? ""), JSON.stringify(main.uploads));
check("Supplemental Attachments stays empty", !main.uploads["Supplemental Attachments"], JSON.stringify(main.uploads));
check("the schematic slot is read as REQUIRED (its asterisk sits beside its heading)", /System Schematic \(required\)/.test(main.events), trail(main.events));

console.log("\n[D] the required sweep counts radio groups and file slots; never 'none blank' while one is");
check("job-silent: its ONE blank, the unanswered generator question, is the whole list of required misses", JSON.stringify(misses(silent.result)) === JSON.stringify([GENERATOR_Q]), JSON.stringify(misses(silent.result)));
check("job-silent: the run is not reported as free of required blanks", misses(silent.result).length > 0, JSON.stringify(misses(silent.result)));

// [F] PR #395 re-check Q1: the generator question asked the other ways portals ask it. Each wording:
// a job with no generator records its No BOUND to hasGenerator; a job silent about one ticks nothing,
// records nothing and names the question as a required miss. MUST-EXCLUDE: a Yes/No question that
// names a generator but asks how it is CONNECTED is not the presence question - never bound to
// hasGenerator (the planner's answer stands, as it does for any other question).
console.log("\n[F] the generator presence question in other wordings; a non-presence generator question is not one");
const WORDINGS = ["Do you have a back-up generator?", "Do you have a standby generator on site?", "Back-up generator (Y/N)", "Generator on site?"];
const NOT_PRESENCE = "Is the generator connected to the PV system?";
const genRuns = await Promise.all([
  ...WORDINGS.flatMap((q, i) => [
    learnOn(`w${i}-says`, { hasBattery: false, hasGenerator: false }, `/nolock?gq=${encodeURIComponent(q)}`),
    learnOn(`w${i}-silent`, { hasBattery: false }, `/nolock?gq=${encodeURIComponent(q)}`),
  ]),
  learnOn("np-silent", { hasBattery: false }, `/nolock?gq=${encodeURIComponent(NOT_PRESENCE)}`),
]);
WORDINGS.forEach((q, i) => {
  const says = genRuns[i * 2];
  const silentRun = genRuns[i * 2 + 1];
  const g = stepFor(says.result, "4gInput_2");
  check(`"${q}": a job with no generator records its No bound to hasGenerator`, says.checked.g_generator === "No" && g?.field === "hasGenerator", `left checked: ${JSON.stringify(says.checked)}; step: ${JSON.stringify(g ?? null)}`);
  check(`"${q}": a job silent about one ticks nothing and records no generator answer`, !silentRun.checked.g_generator && !stepFor(silentRun.result, "4gInput_"), `left checked: ${JSON.stringify(silentRun.checked)}; steps: ${JSON.stringify(checks(silentRun.result).map((s) => s.selector))}`);
  check(`"${q}": a job silent about one names the question as a required miss`, misses(silentRun.result).some((m) => /generator/i.test(m)), JSON.stringify(misses(silentRun.result)));
});
{
  const np = genRuns[WORDINGS.length * 2];
  const npSteps = checks(np.result).filter((s) => JSON.stringify(s.selector ?? {}).includes("4gInput_"));
  check(`MUST-EXCLUDE "${NOT_PRESENCE}": never bound to hasGenerator`, !npSteps.some((s) => s.field === "hasGenerator"), JSON.stringify(npSteps));
  check(`MUST-EXCLUDE "${NOT_PRESENCE}": the planner's answer stands (not left for a person as a presence question)`, np.checked.g_generator === "No", `left checked: ${JSON.stringify(np.checked)}`);
}

// The readers, on still pages: the tagger's required reading, and THE sweep (replay's too).
const ctx = await browser.newContext();
await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
const sp = await ctx.newPage();
const still = (body: string): string => `<!doctype html><html><head><style>.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}.invisible{visibility:hidden}.pc-custom-file{display:inline-block;min-width:10em;border:1px solid #999}</style></head><body>${body}</body></html>`;
await sp.setContent(still(`${question("7b", "g_battery", BATTERY_Q)}${slot("9schInput", "System Schematic", true)}${slot("SuppInput", "Supplemental Attachments", false)}`));
const slots = await sp.evaluate(`globalThis.__name = globalThis.__name || function (fn) { return fn; };\n(${tagUploadControls.toString()})(${requiredMarkNearInPage.toString()})`) as UploadSlot[];
check("tagger: the schematic slot is required", slots.find((s) => /schematic/i.test(s.label))?.required === true, JSON.stringify(slots));
check("tagger: the supplemental slot is optional", slots.find((s) => /supplemental/i.test(s.label))?.required === false, JSON.stringify(slots));
const swept = await sweepEmptyRequiredControls(sp);
const names = swept.empty.map((e) => e.name);
check("sweep: the unanswered battery question is named by its question", names.some((n) => n.includes(BATTERY_Q.replace(/\?$/, ""))), JSON.stringify(swept.empty));
check("sweep: the empty schematic slot is named", names.some((n) => /System Schematic/.test(n)), JSON.stringify(swept.empty));
check("sweep: the optional slot is not named", !names.some((n) => /Supplemental/.test(n)), JSON.stringify(swept.empty));
await sp.setContent(still(`<div data-type="AttachmentElement"><label for="9schInput">System Schematic</label><span class="text-danger" data-test-role="required-indicator"> * </span>${UPLOADED("9schInput", "zz-one-line.pdf")}</div>`));
const after = await sweepEmptyRequiredControls(sp);
check("sweep: an attached slot (now a disabled box with its file name) is not named", !after.empty.some((e) => /Schematic/.test(e.name)), JSON.stringify(after.empty));

// [E] PR #395 review, blockers 3 and 4. Each layout both ways: must report / must not report.
console.log("\n[E] a page legend's '*' is no slot's marker; styled radios and Browse-button file slots are swept");
const tagged = async (): Promise<UploadSlot[]> => await sp.evaluate(`globalThis.__name = globalThis.__name || function (fn) { return fn; };\n(${tagUploadControls.toString()})(${requiredMarkNearInPage.toString()})`) as UploadSlot[];
// The tagger WITHOUT the mark route: origin/main's reading. The PR's route may only ADD requiredness, and
// never beside a legend (PR #395 re-check 2).
const taggedPlain = async (): Promise<UploadSlot[]> => await sp.evaluate(`globalThis.__name = globalThis.__name || function (fn) { return fn; };\n(${tagUploadControls.toString()})()`) as UploadSlot[];
const LEGEND = `<p class="hint"><span class="text-danger">*</span> indicates a required field</p>`;
// (3) the legend beside an "(optional)" slot, and beside a slot that says neither (no <form>).
for (const heading of ["Additional Documents (optional)", "Other Documents"]) {
  await sp.setContent(still(`<main><div class="panel">${LEGEND}<div class="slot"><div><label>${heading}</label></div><div><input type="file" id="f1"></div></div></div></main>`));
  const t = await tagged();
  check(`tagger: "${heading}" beside the page legend is NOT required`, t.length === 1 && t[0].required === false, JSON.stringify(t));
  const s = await sweepEmptyRequiredControls(sp);
  check(`sweep: "${heading}" beside the page legend is not a required blank`, s.empty.length === 0, JSON.stringify(s.empty));
}
// (3) the slot's OWN marker still counts beside a legend.
await sp.setContent(still(`<main><div class="panel">${LEGEND}<div class="slot"><div><label>Other Documents</label><span class="text-danger"> * </span></div><div><input type="file" id="f1"></div></div></div></main>`));
check("tagger: a slot with its own '*' beside the page legend IS required", (await tagged())[0]?.required === true, JSON.stringify(await tagged()));
// (3) "(optional)" in the slot's label wins over a "*" in its block.
await sp.setContent(still(`<main><div class="slot"><div><label>Extra Photos (optional)</label><span class="text-danger"> * </span></div><div><input type="file" id="f1"></div></div></main>`));
check("tagger: '(optional)' in the slot's label wins over a '*' in its block", (await tagged())[0]?.required === false, JSON.stringify(await tagged()));

// (3b) PR #395 re-check Q3: a FLAT panel (no wrapper per slot) whose legend reads "* Required",
// "* = required", "* required" or "<span>*</span><span>Required</span>": the slot's heading block holds
// the legend, and the legend's "*" / "Required" must give the optional slot or question nothing.
const FLAT_LEGENDS = [
  `<p class="hint"><span class="text-danger">*</span> Required</p>`,
  `<p class="hint"><span class="text-danger">*</span> = required</p>`,
  `<div class="hint">* required</div>`,
  `<p class="hint"><span class="text-danger">*</span><span>Required</span></p>`,
];
for (const legend of FLAT_LEGENDS) {
  const shown = legend.replace(/<[^>]+>/g, "").trim();
  await sp.setContent(still(`<main><div class="panel">${legend}<label>Additional Documents</label> <input type="file" id="f1"></div></main>`));
  const t = await tagged();
  const tp = await taggedPlain();
  check(`MUST-EXCLUDE tagger: the mark route adds nothing to optional "Additional Documents" in a flat panel with legend "${shown}"`, t.length === 1 && tp.length === 1 && t[0].required === tp[0].required, `${JSON.stringify(t)} vs plain ${JSON.stringify(tp)}`);
  const s = await sweepEmptyRequiredControls(sp);
  // The sweep reads requiredness as main does (Helm review of e758e3ff): in a one-control panel the
  // legend's "*" is main's over-read, so the slot is named for a person. The safe direction, and main's.
  check(`MAIN-PARITY sweep: the same slot reads as main reads it - a required blank ("${shown}")`, s.empty.length === 1, JSON.stringify(s.empty));
  for (const own of [false, true]) {
    await sp.setContent(still(`<main><div class="panel">${legend}<div>Would you like a paper copy mailed?</div>${own ? '<div class="opts">' : ""}<input type="radio" name="paper" id="p1"><label for="p1">Yes</label><input type="radio" name="paper" id="p2"><label for="p2">No</label>${own ? "</div>" : ""}</div></main>`));
    const r = await sweepEmptyRequiredControls(sp);
    // Main reads the group's own container: options in their own div do not hold the legend (optional);
    // options loose in the panel share it (main's over-read: required, named by the question).
    if (own) check(`MAIN-PARITY sweep: a Yes/No question beside legend "${shown}" (options in their own div) is not a required blank, as on main`, r.empty.length === 0, JSON.stringify(r.empty));
    else check(`MAIN-PARITY sweep: a Yes/No question beside legend "${shown}" reads as main reads it - a required blank, named by its question`, r.empty.length === 1 && /paper copy/i.test(r.empty[0].name), JSON.stringify(r.empty));
  }
}
// MUST-PASS: the slot's OWN marker beside such a legend still counts: its own "*", or an inline
// "* Required" badge beside its heading (a per-slot badge, not the page's notation).
await sp.setContent(still(`<main><div class="panel">${FLAT_LEGENDS[1]}<label>Signed Authorization Form</label><span class="text-danger"> * </span> <input type="file" id="f1"></div></main>`));
check("MUST-PASS tagger: a flat-panel slot with its own '*' beside a '* = required' legend IS required", (await tagged())[0]?.required === true, JSON.stringify(await tagged()));
await sp.setContent(still(`<main><div class="slot"><div><label>Signed Authorization Form</label> <span class="badge">* Required</span></div><div><input type="file" id="f1"></div></div></main>`));
check("MUST-PASS tagger: an inline '* Required' badge beside the slot's heading IS its marker", (await tagged())[0]?.required === true, JSON.stringify(await tagged()));
await sp.setContent(still(`<main><div class="panel">${FLAT_LEGENDS[0]}<div>Is the meter inside a locked area? <span class="text-danger">*</span></div><div class="opts"><input type="radio" name="lk" id="l1"><label for="l1">Yes</label><input type="radio" name="lk" id="l2"><label for="l2">No</label></div></div></main>`));
const ownQ = await sweepEmptyRequiredControls(sp);
check("MUST-PASS sweep: a question with its own '*' beside a '* Required' legend IS a required blank", ownQ.empty.some((e) => /locked area/i.test(e.name)), JSON.stringify(ownQ.empty));

// (3d) Helm review of e758e3ff: a control's OWN block hint ("<div>* Required</div>") is written like the
// form's legend. The sweep must still read each of these as main does: required. legendFree may shape a
// name only. (A scratch run of main's sweep vs this one over 6,489 generated pages: 0 read optional here
// and required on main.)
{
  const NINE: Record<string, string> = {
    "hint after the label": `<div class="field"><label for="a">Owner name</label><div class="hint">* Required</div><input id="a"></div>`,
    "hint before the label": `<div class="field"><div class="hint">* Required</div><label for="a">Owner name</label><input id="a"></div>`,
    "form-group <p>* Required</p> over a select": `<div class="form-group"><label for="a">Owner name</label><p>* Required</p><select id="a"><option value=""></option><option>x</option></select></div>`,
    "file input with <div>* Required</div> under its label": `<div class="field"><label for="a">Owner name</label><div>* Required</div><input type="file" id="a"></div>`,
    "<div>Required *</div> beside a text input": `<div class="field"><label for="a">Owner name</label><div>Required *</div><input id="a"></div>`,
    "table cell <td><input><div>* required</div></td>": `<table><tr><td><input id="a" aria-label="Owner name"><div>* required</div></td></tr></table>`,
    "<div>* Mandatory</div> beside a text input": `<div class="field"><label for="a">Owner name</label><div>* Mandatory</div><input id="a"></div>`,
    "Yes/No radios in a .field with <div>* Required</div>": `<div class="field"><div>Owner name?</div><div>* Required</div><input type="radio" name="q" id="y"><label for="y">Yes</label><input type="radio" name="q" id="n"><label for="n">No</label></div>`,
    "fieldset legend + <p class=help>* Required</p> + radios": `<fieldset><legend>Owner name?</legend><p class="help">* Required</p><input type="radio" name="q" id="y"><label for="y">Yes</label><input type="radio" name="q" id="n"><label for="n">No</label></fieldset>`,
  };
  for (const [shape, html] of Object.entries(NINE)) {
    await sp.setContent(still(`<main>${html}</main>`));
    const r = await sweepEmptyRequiredControls(sp);
    check(`MUST-PASS sweep (as main): ${shape} is a required blank`, r.empty.length === 1 && /owner name/i.test(r.empty[0].name), JSON.stringify(r.empty));
    check(`MUST-PASS sweep: ${shape} is named without the hint`, r.empty.length === 1 && !/required|mandatory|\*/i.test(r.empty[0].name), JSON.stringify(r.empty));
  }
}

// (3c) PR #395 re-check 2 (R2): ANY legend wording, read by position, not by a list. Legends are
// GENERATED from templates (lead words x star form x tail; leading-star forms; held-out wordings the
// review never named), each in a <p>, a <div>, as bare text in the panel, and in an inline span + <br>,
// in a flat panel with and without an <h4> heading. The one slot is optional by construction: the
// tagger must never read it required (a required slot falls through to substitute documents).
{
  const STARS = [`<span class="text-danger">*</span>`, `(<span class="text-danger">*</span>)`, `*`];
  const LEADS = ["Fields marked", "Items marked", "Questions marked with an", "Items with", "Entries denoted by", "Anything flagged with"];
  const TAILS = ["are required.", "are mandatory", "must be completed", "is <b>required</b>", "are compulsory"];
  const STANDALONE = ["{S} Required", "{S} Required to submit", "{S} Required. Max 10 MB per file.", "{S} = mandatory", "{S}Required",
    "{S} <span>Required</span>", "{S} indicates a mandatory item", "{S} signifies a required entry", "Required fields {S}"];
  const legends: string[] = [];
  for (const s of STARS) {
    for (const l of LEADS) for (const t of TAILS) legends.push(`${l} ${s} ${t}`);
    for (const x of STANDALONE) legends.push(x.replace("{S}", s));
  }
  const WRAPS: Array<(l: string) => string> = [(l) => `<p>${l}</p>`, (l) => `<div class="hint">${l}</div>`, (l) => `${l} `, (l) => `<span class="legend">${l}</span><br>`];
  const bad: string[] = [];
  let n = 0;
  for (const lg of legends) for (const w of WRAPS) for (const h of ["", "<h4>Attachments</h4>"]) {
    await sp.setContent(still(`<main><div class="panel">${h}${w(lg)}<label>Cut Sheets</label> <input type="file" id="f1"></div></main>`));
    const t = await tagged();
    const tp = await taggedPlain();
    n++;
    if (!(t.length === 1 && tp.length === 1 && t[0].required === tp[0].required)) bad.push(`${h ? "H " : ""}${w(lg)} -> ${JSON.stringify(t.map((s) => s.required))}`);
  }
  check(`MUST-EXCLUDE tagger: the mark route adds no requiredness to an optional flat-panel slot beside ANY of ${n} generated legend layouts`, bad.length === 0, `${bad.length}/${n} read required: ${bad.slice(0, 6).join(" | ")}`);
  // MUST-PASS: the slot's own marker, in the shapes it takes - none of them may be lost to the reading.
  const OWN: Record<string, string> = {
    "its own '*' beside a 'Fields marked * are required' legend": `<div class="panel"><p>Fields marked <span class="text-danger">*</span> are required.</p><label>Site Plan</label><span class="text-danger"> * </span> <input type="file" id="f1"></div>`,
    "its own '*' beside a '(*) Required' legend": `<div class="panel"><p>(<span class="text-danger">*</span>) Required</p><div class="slot"><div><label>Site Plan</label> <span class="text-danger">*</span></div><div><input type="file" id="f1"></div></div></div>`,
    "a '*' then an accept hint '(.pdf)'": `<div class="slot"><div><label>Site Plan</label> <span class="text-danger">*</span> <small>(.pdf)</small></div><div><input type="file" id="f1"></div></div>`,
    "a '*' then a hidden 'This field is required'": `<div class="slot"><div><label>Site Plan</label> <span class="text-danger">*</span><span style="display:none">This field is required</span></div><div><input type="file" id="f1"></div></div>`,
    "a '*' then a shown 'This field is required.'": `<div class="slot"><div><label>Site Plan</label> <span class="text-danger">*</span> <span class="err">This field is required.</span></div><div><input type="file" id="f1"></div></div>`,
    "a caption that ends in its '*'": `<div class="slot"><div>Site Plan *</div><div><input type="file" id="f1"></div></div>`,
    "a requirements table: name * | Required": `<table><tr><td>Site Plan *</td><td>Required</td><td><input type="file" id="f1"></td></tr></table>`,
    "a requirements table: name | Required": `<table><tr><td>Site Plan</td><td>Required</td><td><input type="file" id="f1"></td></tr></table>`,
    "a label with its own '*'": `<div class="form-group"><label>Site Plan *</label><input type="file" id="f1"></div>`,
    // The slot that says both: its own "*" and then a bare "Required" (origin/main reads the flat rows
    // required through the status word; the position reading must not lose them).
    "its own '*' then a <span>Required</span>": `<div><label>Site Plan</label> <span class="text-danger">*</span> <span>Required</span></div><div><input type="file" id="f1"></div>`,
    "a flat row: <span>Site Plan *</span> <span>Required</span>": `<div class="row"><span>Site Plan *</span> <span>Required</span> <input type="file" id="f1"></div>`,
    "inline-block cells: Site Plan * | Required": `<div class="row"><span style="display:inline-block">Site Plan *</span> <span style="display:inline-block">Required</span> <input type="file" id="f1"></div>`,
    // A caption whose last word is one a legend also uses ("Items", "By") keeps its own "*".
    "'Additional Items' with its own '*'": `<div><label>Additional Items</label> <span class="text-danger">*</span></div><div><input type="file" id="f1"></div>`,
    "'Plans Stamped By' with its own '*'": `<div><label>Plans Stamped By</label> <span class="text-danger">*</span></div><div><input type="file" id="f1"></div>`,
  };
  for (const [what, body] of Object.entries(OWN)) {
    await sp.setContent(still(`<main>${body}</main>`));
    const t = await tagged();
    check(`MUST-PASS tagger: ${what} IS required`, t.length === 1 && t[0].required === true, JSON.stringify(t));
  }
  // MUST-PASS (re-check 2): a flat block holding SEVERAL slots, where a slot's own "* Required" is
  // followed by the next slot's caption. origin/main reads the first slot required; a legend filter on
  // the status word read it optional and the learn reported nothing missing.
  const MULTI: Record<string, string> = {
    "a fieldset with two slots, each 'Name * Required'": `<fieldset><legend>Documents</legend>Bid <span class="req">*</span> <span>Required</span> <input type="file"><br>Owner Authorization <span class="req">*</span> <span>Required</span> <input type="file"><br></fieldset>`,
    "one table cell holding two slots": `<table><tr><td>Bid <span>*</span> <span>Required</span><br><input type="file"><br>Other <br><input type="file"></td></tr></table>`,
    "a flat panel, 'Bid * Required' then an optional slot": `<div class="panel"><span>Bid *</span> <span>Required</span> <input type="file"><br><span>Other Documents</span> <input type="file"><br></div>`,
  };
  for (const [what, body] of Object.entries(MULTI)) {
    await sp.setContent(still(`<main>${body}</main>`));
    const t = await tagged();
    check(`MUST-PASS tagger: ${what} - the first slot IS required`, t.length >= 2 && t[0].required === true, JSON.stringify(t));
  }
}

// (4a) a required Yes/No group whose inputs are display:none, answered through sibling <label for> faces.
const hiddenRadios = (star: boolean, checked: boolean, sectionHidden = false): string => `<form id="frm"><div class="sec"${sectionHidden ? ' style="display:none"' : ""}>
  <div class="row"><div>Is there a back-up generator?${star ? ' <span class="text-danger">*</span>' : ""}</div>
    <div><input class="sr" type="radio" id="hg1" name="hgen"${checked ? " checked" : ""}><label for="hg1">Yes</label>
         <input class="sr" type="radio" id="hg2" name="hgen"><label for="hg2">No</label></div></div></div>
  <div class="row"><label for="nm">Name *</label><input id="nm" value="filled"></div></form>`;
const SR = `<style>.sr{display:none}</style>`;
const sweepNames = async (html: string): Promise<string[]> => { await sp.setContent(still(SR + html)); return (await sweepEmptyRequiredControls(sp)).empty.map((e) => `${e.why}:${e.name}`); };
let got = await sweepNames(hiddenRadios(true, false));
check("sweep: a blank required group with display:none inputs and <label for> faces IS reported", got.some((n) => /radio-group:.*back-up generator/i.test(n)), JSON.stringify(got));
got = await sweepNames(hiddenRadios(true, true));
check("sweep: the same group answered (a hidden input checked) is NOT reported", !got.some((n) => /generator/i.test(n)), JSON.stringify(got));
got = await sweepNames(hiddenRadios(false, false));
check("sweep: the same group with no marker is NOT reported", !got.some((n) => /generator/i.test(n)), JSON.stringify(got));
got = await sweepNames(hiddenRadios(true, false, true));
check("sweep: the same group inside a display:none section is NOT reported", !got.some((n) => /generator/i.test(n)), JSON.stringify(got));

// (4b) a required file slot whose input is display:none behind a Browse <button>.
const hiddenFile = (star: boolean, listing = "", hint = ""): string => `<form id="frm2">
  <div class="row"><div><label>System Schematic</label>${star ? ' <span class="text-danger">*</span>' : ""}${hint}</div>
    <div><input class="sr" type="file" id="sch"><button type="button" onclick="document.getElementById('sch').click()">Browse</button>${listing}</div></div>
  <div class="row"><label for="nm2">Name *</label><input id="nm2" value="filled"></div></form>`;
got = await sweepNames(hiddenFile(true));
check("sweep: an empty required file slot behind a Browse button IS reported, by its heading", got.some((n) => /^asterisk:System Schematic$/.test(n)), JSON.stringify(got));
got = await sweepNames(hiddenFile(true, "", ` <small>(.pdf)</small>`));
check("sweep: an accept hint '(.pdf)' is not an uploaded file: still reported", got.some((n) => /System Schematic/.test(n)), JSON.stringify(got));
got = await sweepNames(hiddenFile(true, `<span class="fname">zz-one-line.pdf</span><button type="button">Remove</button>`));
check("sweep: the same slot listing its uploaded file is NOT reported", !got.some((n) => /Schematic/.test(n)), JSON.stringify(got));
got = await sweepNames(hiddenFile(false));
check("sweep: the same slot with no marker is NOT reported", !got.some((n) => /Schematic/.test(n)), JSON.stringify(got));

// (4c) PR #395 re-check Q4: the Browse face is an <a> / an onclick "btn" span, not a <button>; and a
// heading that OFFERS a template by its file name is not an uploaded file.
const authSlot = (opts: { star?: boolean; face?: "a" | "span"; help?: string; listing?: string; hidden?: boolean }): string => `<form id="frm3"><div class="row"${opts.hidden ? ' style="display:none"' : ""}>
  <div><label>Signed Authorization Form</label>${opts.star === false ? "" : ' <span class="text-danger">*</span>'}${opts.help ?? ""}</div>
  <div><input class="sr" type="file" id="a1">${opts.face === "span"
    ? `<span class="btn" onclick="document.getElementById('a1').click()">Browse...</span>`
    : `<a href="#" class="btn" onclick="document.getElementById('a1').click();return false">Browse</a>`}${opts.listing ?? ""}</div></div>
  <div class="row"><label for="nm3">Name *</label><input id="nm3" value="filled"></div></form>`;
const TEMPLATE_HELP = `<div class="help">Download <a href="/forms/zz-authorization-form.pdf">zz-authorization-form.pdf</a>, sign it and upload it here.</div>`;
got = await sweepNames(authSlot({ face: "a" }));
check("MUST-PASS sweep: an empty required slot behind an <a class=btn> Browse face IS reported, by its heading", got.some((n) => /Signed Authorization Form/.test(n)), JSON.stringify(got));
got = await sweepNames(authSlot({ face: "span" }));
check("MUST-PASS sweep: an empty required slot behind an onclick <span class=btn> Browse face IS reported", got.some((n) => /Signed Authorization Form/.test(n)), JSON.stringify(got));
got = await sweepNames(authSlot({ face: "a", help: TEMPLATE_HELP }));
check("MUST-PASS sweep: a heading that offers a template by its file name is not an uploaded file: still reported", got.some((n) => /Signed Authorization Form/.test(n)), JSON.stringify(got));
got = await sweepNames(hiddenFile(true, "", TEMPLATE_HELP));
check("MUST-PASS sweep: behind a <button> face too, a template offered by its file name is not an uploaded file", got.some((n) => /System Schematic/.test(n)), JSON.stringify(got));
// The listing sits in the slot's HEADING block (beside the template sentence), so the slot is read as
// required by its "*" and only `listed` can keep it out: without the listing each one IS reported.
const listedSlot = async (listing: string, face: "a" | "span" = "a", help = TEMPLATE_HELP): Promise<string[]> => await sweepNames(authSlot({ face, help: `${help}${listing}` }));
got = await listedSlot("");
check("(control) the template slot with no listing IS reported", got.some((n) => /Authorization/.test(n)), JSON.stringify(got));
got = await listedSlot(`<div class="uploaded"><a href="/files/zz-signed-auth.pdf">zz-signed-auth.pdf</a></div>`);
check("MUST-EXCLUDE sweep: the same slot listing its uploaded file AS A LINK (no Remove button) is NOT reported", !got.some((n) => /Authorization/.test(n)), JSON.stringify(got));
got = await listedSlot(`<div class="uploaded"><span>zz-signed-auth.pdf</span> <a href="#">Download</a></div>`, "span", "");
check("MUST-EXCLUDE sweep: an uploaded file beside its own Download link is NOT reported", !got.some((n) => /Authorization/.test(n)), JSON.stringify(got));
got = await listedSlot(`<div class="uploaded"><a href="/files/zz-sample-layout.pdf">zz-sample-layout.pdf</a></div>`, "a", "");
check("MUST-EXCLUDE sweep: an uploaded file whose NAME holds an offer word ('sample') is still a held upload", !got.some((n) => /Authorization/.test(n)), JSON.stringify(got));
got = await sweepNames(authSlot({ face: "a", star: false }));
check("MUST-EXCLUDE sweep: the <a> Browse slot with no marker is NOT reported", !got.some((n) => /Authorization/.test(n)), JSON.stringify(got));
got = await sweepNames(authSlot({ face: "a", hidden: true }));
check("MUST-EXCLUDE sweep: the <a> Browse slot inside a display:none row is NOT reported", !got.some((n) => /Authorization/.test(n)), JSON.stringify(got));
await ctx.close();

// (G) Helm review of e758e3ff: the learner's own sweep leaves light-DOM radio groups to the shared
// sweep, so a shared sweep that cannot read the page must not read as clean. The page here holds one
// required, unanswered Yes/No group; the shared sweep's evaluate (the one called with source text)
// is made to throw. The learner must still report a required miss and record why.
console.log("\n[G] an unreadable shared sweep is never a clean page");
{
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "radio-hold-unreadable-"));
  process.env.AUTOLEARN_RUN_DIR = runDir;
  const adapter = new AutoLearnAdapter("radio-hold smoke (unreadable sweep)", planner, { policyProfile: "none", maxPages: 1, docsByType: DOCS, hasBattery: false });
  const ectx = await browser.newContext();
  const ep = await ectx.newPage();
  await ep.setContent(still(`<main><fieldset><legend>Is there a back-up generator? *</legend><input type="radio" name="g" id="gy"><label for="gy">Yes</label><input type="radio" name="g" id="gn"><label for="gn">No</label></fieldset></main>`));
  const realEval = ep.evaluate.bind(ep);
  const broken = new Proxy(ep, { get(t, k, r) {
    if (k === "evaluate") return (fn: unknown, arg?: unknown) => (typeof fn === "string" ? Promise.reject(new Error("page navigated")) : realEval(fn as never, arg as never));
    const v = Reflect.get(t, k, r); return typeof v === "function" ? v.bind(t) : v;
  } });
  (adapter as unknown as { page: unknown }).page = broken;
  const got = await (adapter as unknown as { collectUnfilledRequired(): Promise<string[]> }).collectUnfilledRequired();
  check("MUST-PASS: a shared sweep that throws leaves a required miss (never 'nothing blank')", got.length > 0, JSON.stringify(got));
  const dir = adapter.debug?.dir ?? "";
  const ev = dir && fs.existsSync(path.join(dir, "events.jsonl")) ? fs.readFileSync(path.join(dir, "events.jsonl"), "utf8") : "";
  check("…and records required_sweep_unreadable", /"type":"required_sweep_unreadable"/.test(ev), ev.slice(0, 400));
  (adapter as unknown as { page: unknown }).page = ep;
  const ok = await (adapter as unknown as { collectUnfilledRequired(): Promise<string[]> }).collectUnfilledRequired();
  check("(control) the same page read normally names the generator question", ok.some((n) => /generator/i.test(n)) && !ok.some((n) => /could not read/i.test(n)), JSON.stringify(ok));
  await ectx.close();
}

await browser.close();
server.close();
fs.rmSync(docDir, { recursive: true, force: true });

if (failures > 0) {
  console.error(`\n${failures} radio-hold / schematic / required-sweep smoke check(s) FAILED.`);
  process.exit(1);
}
console.log("\nAll radio-hold / schematic / required-sweep smoke checks passed (real Chromium).");
process.exit(0);
