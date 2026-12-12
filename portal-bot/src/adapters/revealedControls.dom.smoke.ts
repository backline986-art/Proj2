// WHAT AN ANSWER REVEALS IS PLANNED TOO — ON THE REVIEW PAGE, AND BY ITS REAL LABEL (#717).
//
// A supervised permit learn (2026-12-12) reached the application's one long page, whose Submit sits
// under its questions (so it reads as the review page). The planner answered "who is doing the work"
// = "A contractor"; that answer revealed the Contractor Information block (six text boxes) and the
// fire-access radios. Nothing planned them: the block stayed blank and the radios never reached the
// recipe. And every box on that page reached the planner as its raw id ("d_1653969620299"): the
// page labels each control <label id="lbl_<id>" class="control-label"><span>…</span></label>, with
// no for= and no aria-labelledby, so even a planned box had no words for the contractor rules.
//
// The page here is that shape (a DevHub-like SmartGuide replica, infoPageFixture; ids and labels as
// the run's own files show them, no client data). The planner is the backend's in miniature: a model
// that answers the choice, the CCB licence and the two fire questions by their words, then the
// shared contractor pass (contactRoles.applyContractorBlock), as autoLearn.buildPortalPlanner runs it.
//
// MUST-PASS   learn: every box is read by its words (no raw id reaches the planner as a label).
// MUST-PASS   learn: the five contractor boxes hold the client's values in the browser, each recorded
//             BOUND to its key (#715), marked conditional (an answer revealed it), no literal.
// MUST-PASS   learn: both fire-access radio groups are recipe steps; the licence box too.
// MUST-PASS   learn: the run still stops at review, and the box present at entry is not planned twice.
// MUST-PASS   the same block on a mid-flow page (Next, not Submit) is planned the same way.
// MUST-PASS   a PowerClerk-shaped utility page (labels by for= and asterisk): a storage "Yes" reveals a
//             box and two Yes/No questions sharing the word "No" — all planned at review, all recorded.
// MUST-PASS   a signed-in page (account dropdown holding Sign Out, closed) reads as already signed in,
//             and the stored credential is never typed; a "Sign In / Register" menu does not.
// Nothing is ever filed: 0 POSTs.
//
// Run: npx tsx portal-bot/src/adapters/revealedControls.dom.smoke.ts
import "../smokeArtifactDirs"; // hand-run safe: artifact dirs default to a temp folder, never data/
import http from "node:http";
import { chromium, type Page } from "playwright";
import { AutoLearnAdapter, type ExtractedField, type LearnPlanner } from "./autoLearnAdapter";
import { performLogin } from "./loginFlow";
import { devhubReplica } from "./infoPageFixture";
import { applyContractorBlock } from "../../../shared/src/contactRoles";
import type { ProjectRecord, RecipeStep } from "../../../shared/src/types";

delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
process.env.ENTRY_SETTLE_MS = "0";
process.env.PORTAL_SECTION_READY_MS = "2000";

let failures = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};

// The run's shapes, verbatim (ids and labels only).
const CHOICE_ID = "d_1640899319010";
const CONTRACTOR: Array<[string, string]> = [
  ["d_1650402443788", "Contractor Business Name"],
  ["d_1650402443864", "Contractor Address"],
  ["d_1650402443862", "Contractor City State Zip"],
  ["d_1650402443863", "Contractor or Representative Contact Name"],
  ["d_1650402443865", "Contractor Email Address"],
];
const CCB: [string, string] = ["d_1641280536129", "Contractor CCB License Number"];
const FIRE: Array<[string, string]> = [
  ["d_1702000000101", "Is the roof slope greater than 2:12?"],
  ["d_1702000000102", "Is the array within 3 feet of a ridge?"],
];
const DESC: [string, string] = ["d_1653969620299", "Project Description"];

// A DevHub control: the label names the control by id convention, nothing ties it otherwise.
const lblGroup = (id: string, label: string, control: string): string => `<div id="div_${id}" class="form-group">
  <div class="d-flex label-group"><label id="lbl_${id}" class="control-label" data-toggle="tooltip" title=""><span>${label}</span> <i class="tip" aria-label="More about this"></i> <span class="zzl-req">(required)</span></label></div>
  ${control}</div>`;
const textBox = ([id, label]: [string, string]): string => lblGroup(id, label, `<input type="text" class="form-control" id="${id}" name="${id}" required>`);
const yesNo = ([id, label]: [string, string]): string => lblGroup(id, label,
  `<div class="form-check"><input type="radio" class="form-check-input" id="${id}_0" name="${id}" value="Yes"><label class="form-check-label" for="${id}_0">Yes</label></div>
  <div class="form-check"><input type="radio" class="form-check-input" id="${id}_1" name="${id}" value="No"><label class="form-check-label" for="${id}_1">No</label></div>`);
const REVEALED = `<div id="d_1650402443787" class="section"><h3>Contractor Information</h3>
  ${CONTRACTOR.map(textBox).join("\n  ")}
  ${textBox(CCB)}
</div>
<div id="d_1702000000100" class="section"><h3>Fire Access</h3>
  ${FIRE.map(yesNo).join("\n  ")}
</div>`;

// The step: one box at entry, the choice, and the place the answer's controls arrive (the portal
// fetches them after the change — inserted ~250 ms later, as an AJAX reveal is).
const stepContent = (): string => `${textBox(DESC)}
${lblGroup(CHOICE_ID, "Who is performing the work?", `<select class="form-select" id="${CHOICE_ID}" name="${CHOICE_ID}" required><option value="">Select…</option><option>The property owner</option><option>A contractor</option></select>`)}
<div id="revealHere"></div>
<script>
// On Next the page keeps what every control held (sessionStorage), so the smoke reads what was entered.
function keepHeld() {
  var h = {};
  document.querySelectorAll("input[type=text], select").forEach(function (el) { h[el.id] = el.value; });
  document.querySelectorAll("input[type=radio]:checked").forEach(function (el) { h[el.name] = el.value; });
  sessionStorage.setItem("held", JSON.stringify(h));
}
document.getElementById("${CHOICE_ID}").addEventListener("change", function (e) {
  var v = e.target.value;
  setTimeout(function () { document.getElementById("revealHere").innerHTML = v === "A contractor" ? ${JSON.stringify(REVEALED)} : ""; }, 250);
});
</script>`;

const SUBMIT_NAME = "t_s1685049573549";
const NEXT_NAME = "t_n1685049573549";
const page = (p: string, final: boolean): string => devhubReplica({
  p,
  title: final ? "Application Details" : "Project Details",
  content: stepContent(),
  nav: final
    ? `<button type="submit" name="${SUBMIT_NAME}" class="btn btn-primary ms-auto">Submit</button>`
    : `<button type="button" name="${NEXT_NAME}" class="btn btn-primary ms-auto" onclick="keepHeld();location.href='${p}/permits/sfjsp?interviewID=Review'">Next</button>`,
  formExtra: final ? `<p>Please review your application. It will not be submitted until you click Submit.</p>` : "",
});
// The mid-flow page's next step: a plain review page (nothing to fill, Submit only).
const REVIEW = (p: string): string => devhubReplica({
  p, title: "Review",
  content: `<p>Please review your application. It will not be submitted until you click Submit.</p>`,
  nav: `<button type="submit" name="${SUBMIT_NAME}" class="btn btn-primary ms-auto">Submit</button>`,
});
const SIGNED_OUT = (p: string): string => devhubReplica({ p, toggleLabel: "Account" })
  .replace(/<li><a class="dropdown-item" href="[^"]*interviewID=MyProfile">My Profile<\/a><\/li>/, `<li><a class="dropdown-item" href="#">Sign In</a></li><li><a class="dropdown-item" href="#">Register</a></li>`)
  .replace(/<li><a class="dropdown-item" href="#" onclick="return false">Sign Out<\/a><\/li>/, "");

// A POWERCLERK-SHAPED UTILITY PAGE (not the permit generator above): labels tied by for= with the
// red asterisk, Bootstrap form-groups, a storage question whose "Yes" reveals a manufacturer box and
// two more Yes/No questions (each offering the same option words), and Submit under the questions.
const pcGroup = (id: string, label: string, control: string): string =>
  `<div class="form-group"><label for="${id}" class="control-label">${label} <span class="text-danger">*</span></label>${control}</div>`;
const pcYesNo = (id: string, q: string): string => `<div class="form-group"><div class="control-label">${q} <span class="text-danger">*</span></div>
  <label><input type="radio" id="${id}Y" name="${id}" value="Yes"> Yes</label> <label><input type="radio" id="${id}N" name="${id}" value="No"> No</label></div>`;
const PC_REVEALED = `<fieldset><legend>Energy Storage</legend>
  ${pcGroup("battMake", "Battery Manufacturer", `<input type="text" class="form-control" id="battMake" name="battMake" required>`)}
  ${pcYesNo("battExport", "Will the battery export to the grid?")}
  ${pcYesNo("battBackup", "Is the battery used for backup only?")}
</fieldset>`;
const PC_PAGE = `<!doctype html><html><head><title>Sample Utility Interconnection - Generator</title></head><body>
<h1>Sample Utility Interconnection Application</h1>
<div class="pagination"><span class="pagination-num">4</span> Generator and Storage</div>
<form onsubmit="return false">
<fieldset><legend>Generator</legend>
  ${pcGroup("sysSize", "System Size (kW DC)", `<input type="text" class="form-control" id="sysSize" name="sysSize" required>`)}
  ${pcGroup("hasStorage", "Will the system include battery storage?", `<select class="form-control" id="hasStorage" name="hasStorage" required><option value="">Please select...</option><option>Yes</option><option>No</option></select>`)}
</fieldset>
<div id="pcReveal"></div>
<p>Please review your application. It will not be submitted until you click Submit Application.</p>
<button type="button" onclick="fetch('/pc/submit',{method:'POST'})">Submit Application</button>
</form>
<script>
document.getElementById("hasStorage").addEventListener("change", function (e) {
  var v = e.target.value;
  // The portal fetches the section the answer opens (an AJAX partial, ~600 ms like PowerClerk's cascade).
  if (v !== "Yes") { document.getElementById("pcReveal").innerHTML = ""; return; }
  fetch("/pc/partial/storage").then(function (r) { return r.text(); }).then(function (h) { document.getElementById("pcReveal").innerHTML = h; });
});
</script>
</body></html>`;

const posts: string[] = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url || "/", "http://127.0.0.1");
  if (req.method !== "GET" && req.method !== "HEAD") { posts.push(u.pathname); res.writeHead(200, { "content-type": "text/plain" }); res.end("ok"); return; }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  const p = u.pathname.split("/")[1] ? `/${u.pathname.split("/")[1]}` : "";
  if (u.pathname === "/pc/partial/storage") { setTimeout(() => res.end(PC_REVEALED), 600); return; }
  if (p === "/pc") res.end(PC_PAGE);
  else if (p === "/final") res.end(page(p, true));
  else if (p === "/mid") res.end(u.searchParams.get("interviewID") === "Review" ? REVIEW(p) : page(p, false));
  else if (p === "/signedout") res.end(SIGNED_OUT(p));
  else res.end(devhubReplica({ p }));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const CLIENT = { installerCompanyName: "Alder Ridge Solar Test LLC", installerStreet: "100 Synthetic Way", installerCityStateZip: "Fernhollow, OR 97000", installerContactName: "Robin Testperson", installerEmail: "office@alder-ridge.test", ccbLicenseNumber: "999001" };
const KEYS = ["installerCompanyName", "installerStreet", "installerCityStateZip", "installerContactName", "installerEmail"] as const;

/** The backend's learn planner in miniature: the model answers by the words it is shown, then the
 *  contractor pass. Every request is kept, so the smoke can read what the planner was shown. */
function plannerFor(seen: ExtractedField[][]): LearnPlanner {
  return async (req) => {
    seen.push(req.fields);
    const label = (f: ExtractedField | undefined): string => String(f?.label ?? "");
    const at = (re: RegExp, type?: string) => req.fields.findIndex((f) => (!type || f.fieldType === type) && re.test(label(f)));
    const fills: Array<{ selectorIndex: number; value: string; field?: string }> = [];
    const desc = at(/^project description$/i, "text");
    if (desc >= 0) fills.push({ selectorIndex: desc, value: "Roof-mounted PV, 7.2 kW" });
    const who = at(/who is performing the work/i, "select");
    if (who >= 0) fills.push({ selectorIndex: who, value: "A contractor" });
    const ccb = at(/ccb license/i, "text");
    if (ccb >= 0) fills.push({ selectorIndex: ccb, value: CLIENT.ccbLicenseNumber, field: "ccbLicenseNumber" });
    // A fire question is answered "No" by its own words (the radio's question, not its option word).
    req.fields.forEach((f, i) => {
      if (f.fieldType !== "radio" || !/^no$/i.test(label(f))) return;
      const q = [f.groupPrompt ?? "", ...(f.questions ?? [])].join(" | ");
      if (/roof slope|within 3 feet of a ridge/i.test(q)) fills.push({ selectorIndex: i, value: "true" });
    });
    const size = at(/^system size/i, "text");
    if (size >= 0) fills.push({ selectorIndex: size, value: "7.2" });
    const storage = at(/include battery storage/i, "select");
    if (storage >= 0) fills.push({ selectorIndex: storage, value: "Yes" });
    const make = at(/^battery manufacturer/i, "text");
    if (make >= 0) fills.push({ selectorIndex: make, value: "Sample Battery Co" });
    req.fields.forEach((f, i) => {
      if (f.fieldType !== "radio" || !/^no$/i.test(label(f))) return;
      const q = [f.groupPrompt ?? "", ...(f.questions ?? [])].join(" | ");
      if (/export to the grid|backup only/i.test(q)) fills.push({ selectorIndex: i, value: "true" });
    });
    applyContractorBlock(req.fields, fills, CLIENT);
    const submit = at(/^submit( application)?$/i, "button");
    if (submit >= 0) return { fills, atReview: true, finalSubmitSelectorIndex: submit };
    const next = at(/^next$/i, "button");
    return { fills, atReview: false, ...(next >= 0 ? { advanceSelectorIndex: next } : {}) };
  };
}

const browser = await chromium.launch();
const newPage = async (): Promise<Page> => {
  const ctx = await browser.newContext();
  ctx.setDefaultTimeout(8000);
  await ctx.addInitScript({ content: "globalThis.__name = globalThis.__name || ((f) => f);" });
  return ctx.newPage();
};
const learn = async (path: string, entryPath = "/permits/sfjsp?interviewID=ApplyForAPermit") => {
  const pg = await newPage();
  const entry = `${base}${path}${entryPath}`;
  await pg.goto(entry);
  const seen: ExtractedField[][] = [];
  const adapter = new AutoLearnAdapter("Revealed Controls Smoke", plannerFor(seen), { maxPages: 2 });
  (adapter as unknown as { page: unknown }).page = pg;
  let r: Awaited<ReturnType<AutoLearnAdapter["learn"]>> | null = null;
  let threw = "";
  try { r = await adapter.learn({ portalUrl: entry } as never, { state: "OR", permitType: "structural" } as unknown as ProjectRecord); } catch (e) { threw = String(e).slice(0, 300); }
  const held = await pg.evaluate(() => {
    const kept = sessionStorage.getItem("held");
    if (kept) return JSON.parse(kept) as Record<string, string>;
    const out: Record<string, string> = {};
    document.querySelectorAll("input[type=text], select").forEach((el) => { out[el.id] = (el as HTMLInputElement).value; });
    document.querySelectorAll("input[type=radio]:checked").forEach((el) => { out[(el as HTMLInputElement).name] = (el as HTMLInputElement).value; });
    return out;
  }).catch(() => ({} as Record<string, string>));
  await pg.context().close().catch(() => null);
  return { r, threw, held, seen };
};
const trace = (o: unknown) => JSON.stringify(o).slice(0, 900);
const stepSummary = (steps: RecipeStep[]) => steps.map((s) => `${s.action}:${s.field ?? ""}:${s.conditional ? "C" : ""}:${String(s.note ?? "").slice(0, 50)}`);

const blockChecks = (tag: string, run: Awaited<ReturnType<typeof learn>>, atReview: boolean): void => {
  const steps: RecipeStep[] = run.r?.steps ?? [];
  const labelsShown = run.seen.flat().map((f) => String(f.label ?? ""));
  if (atReview) check(`${tag}: the learn stopped at review`, !!run.r?.reachedReview, `${run.threw} ${run.r?.message ?? ""}`);
  check(`${tag}: no control reached the planner labelled by its raw id`, !labelsShown.some((l) => /^d_\d+(_\d+)?$/.test(l)), trace(labelsShown.filter((l) => /^d_\d/.test(l))));
  check(`${tag}: the planner was shown every contractor box and both fire questions, by their words`,
    [...CONTRACTOR, CCB].every(([, l]) => labelsShown.includes(l))
      && FIRE.every(([, q]) => run.seen.flat().some((f) => f.fieldType === "radio" && [f.groupPrompt ?? "", ...(f.questions ?? [])].some((x) => x.includes(q)))),
    trace(labelsShown));
  check(`${tag}: the browser holds the client's five contractor values`,
    CONTRACTOR.map(([id]) => run.held[id]).join("|") === KEYS.map((k) => CLIENT[k]).join("|"), trace(run.held));
  const bound = KEYS.map((k) => steps.find((s) => s.action === "fill" && s.field === k));
  check(`${tag}: each contractor box is recorded BOUND to its key`, bound.every(Boolean), trace(stepSummary(steps)));
  check(`${tag}: ...and marked conditional (an answer revealed it)`, bound.every((s) => s?.conditional === true), trace(stepSummary(steps)));
  check(`${tag}: no step carries a client literal`,
    !/Alder|Synthetic Way|Fernhollow, OR|alder-ridge/.test(JSON.stringify(steps.map((s) => ({ ...s, selector: undefined, fingerprint: undefined })))),
    trace(steps.filter((s) => s.value).map((s) => `${s.note}=${s.value}`)));
  check(`${tag}: the CCB licence box is a recipe step`, steps.some((s) => s.action === "fill" && s.field === "ccbLicenseNumber"), trace(stepSummary(steps)));
  check(`${tag}: both fire-access questions answered in the browser`, FIRE.every(([id]) => run.held[id] === "No"), trace(run.held));
  const fireSteps = steps.filter((s) => (s.action === "check" || s.action === "click" || s.action === "fill" || s.action === "select")
    && FIRE.some(([id]) => JSON.stringify(s.selector ?? {}).includes(id)));
  check(`${tag}: both fire-access radio groups are recipe steps`, FIRE.every(([id]) => fireSteps.some((s) => JSON.stringify(s.selector).includes(id))), trace(stepSummary(steps)));
  check(`${tag}: the choice and the entry box were each recorded once`,
    steps.filter((s) => JSON.stringify(s.selector ?? {}).includes(CHOICE_ID)).length === 1
      && steps.filter((s) => JSON.stringify(s.selector ?? {}).includes(DESC[0])).length === 1, trace(stepSummary(steps)));
};

try {
  console.log("\n1. MUST-PASS: the review page — the contractor block and fire radios an answer revealed are planned");
  const fin = await learn("/final");
  blockChecks("review page", fin, true);
  check("review page: the Submit was recorded, NOT clicked", (fin.r?.steps ?? []).filter((s) => s.isFinalSubmit).every((s) => /NOT clicked/.test(String(s.note ?? ""))), trace(stepSummary(fin.r?.steps ?? [])));

  console.log("\n2. MUST-PASS: the same block on a mid-flow page (Next)");
  const mid = await learn("/mid");
  blockChecks("mid-flow page", mid, true);

  console.log("\n2b. MUST-PASS: a PowerClerk-shaped utility page — what the storage answer revealed is planned at review");
  {
    const pc = await learn("/pc", "/interconnection/generator");
    const steps: RecipeStep[] = pc.r?.steps ?? [];
    const sel = (s: RecipeStep) => JSON.stringify(s.selector ?? {});
    check("utility page: the learn stopped at review", !!pc.r?.reachedReview, `${pc.threw} ${pc.r?.message ?? ""}`);
    check("utility page: the revealed manufacturer box holds its value", pc.held.battMake === "Sample Battery Co", trace(pc.held));
    check("utility page: BOTH revealed Yes/No questions answered (they share the option word \"No\")", pc.held.battExport === "No" && pc.held.battBackup === "No", trace(pc.held));
    check("utility page: the box and both groups are recipe steps, marked conditional",
      ["battMake", "battExport", "battBackup"].every((id) => steps.some((s) => sel(s).includes(id) && s.conditional === true)), trace(stepSummary(steps)));
    check("utility page: the storage question and the size box recorded once each",
      steps.filter((s) => sel(s).includes("hasStorage") || /battery storage/i.test(String(s.note ?? ""))).length === 1
        && steps.filter((s) => /system size/i.test(String(s.note ?? ""))).length === 1, trace(stepSummary(steps)));
  }

  console.log("\n3. MUST-PASS: an already signed-in session is noticed, the credential never typed");
  {
    const pg = await newPage();
    await pg.goto(`${base}/home/permits/sfjsp?interviewID=Home`);
    const typed: string[] = [];
    await pg.exposeFunction("__typed", (v: string) => { typed.push(v); });
    await pg.evaluate(() => document.addEventListener("input", (e) => (window as unknown as { __typed: (v: string) => void }).__typed(String((e.target as HTMLInputElement).value || ""))));
    const res = await performLogin(pg, { username: "smoke-user@example.test", password: "not-a-real-password" });
    check("the signed-in page reads as already_authenticated", res.status === "already_authenticated", `${res.status}: ${res.message}`);
    check("nothing was typed", typed.length === 0, trace(typed));
    await pg.context().close().catch(() => null);
  }
  {
    const pg = await newPage();
    await pg.goto(`${base}/signedout/permits/sfjsp?interviewID=Home`);
    const res = await performLogin(pg, { username: "smoke-user@example.test", password: "not-a-real-password" });
    check("MUST-EXCLUDE: a menu offering Sign In / Register is NOT a session", res.status !== "already_authenticated", `${res.status}: ${res.message}`);
    await pg.context().close().catch(() => null);
  }

  check("nothing was filed (0 POSTs)", posts.length === 0, trace(posts));
} finally {
  await browser.close().catch(() => null);
  server.close();
}
if (failures) { console.error(`\n${failures} revealed-controls check(s) FAILED.`); process.exit(1); }
console.log("\nAll revealed-controls checks passed (real Chromium, real AutoLearnAdapter.learn + performLogin).");
process.exit(0);
