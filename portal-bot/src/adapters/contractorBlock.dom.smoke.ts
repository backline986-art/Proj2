// THE CONTRACTOR BLOCK, IN A REAL BROWSER: LEARNED BY KEY, REPLAYED WITH THE NEXT CLIENT'S OWN VALUES (#687).
//
// A supervised permit learn (2026-12-08) reached the full application and left the Contractor
// Information block blank — Contractor Business Name, Contractor Address, Contractor City State Zip,
// Contractor or Representative Contact Name, Contractor Email Address — beside a filled licence
// number. The block here is that shape (labels as the page showed them, no client data), with a
// licence box and an owner box beside it, then a review page.
//
// The planner is the one the backend hands the learner: a model that fills only the licence (the live
// run) followed by the shared contractor pass (contactRoles.applyContractorBlock), as
// autoLearn.buildPortalPlanner runs it.
//
// MUST-PASS   learn for client A: all five boxes hold A's values in the browser (the combined box one
//             "City, ST Zip" string), each recorded BOUND to its key with no literal in the step.
// MUST-PASS   replay those steps for client B: the browser holds B's values, none of A's.
// MUST-EXCLUDE learn for client C (no business address on file): the address and city/state/zip boxes
//             stay EMPTY, never A's or B's, the plan's notes name both, and the rest of C's block fills;
//             both are still recorded BOUND, so a client who has the address gets it on replay.
// Found by this smoke: the learner's zip mask (MASKED_LABEL) cut the combined box to the zip alone.
// Nothing is ever filed: 0 POSTs to the submit endpoint.
//
// Run: npx tsx portal-bot/src/adapters/contractorBlock.dom.smoke.ts
import "../smokeArtifactDirs"; // hand-run safe: artifact dirs default to a temp folder, never data/
import http from "node:http";
import { chromium, type Page } from "playwright";
import { AutoLearnAdapter, type LearnPlanner } from "./autoLearnAdapter";
import { RecipeAdapter } from "./recipeAdapter";
import { applyContractorBlock } from "../../../shared/src/contactRoles";
import type { PortalRecipe, ProjectRecord, RecipeStep } from "../../../shared/src/types";

delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
process.env.ENTRY_SETTLE_MS = "0";
process.env.PORTAL_SECTION_READY_MS = "2000";

let failures = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};

const BOXES: Array<[string, string]> = [
  ["bizName", "Contractor Business Name"],
  ["bizAddr", "Contractor Address"],
  ["bizCsz", "Contractor City State Zip"],
  ["bizContact", "Contractor or Representative Contact Name"],
  ["bizEmail", "Contractor Email Address"],
];
const row = (id: string, label: string) => `<div class="row"><label for="${id}">${label}</label><input type="text" id="${id}" name="${id}"></div>`;
// On Next the page keeps what every box held (sessionStorage), so the smoke reads what was TYPED.
const APPLY = `<!doctype html><html><head><title>Sample Permit Application - Contractor</title></head><body>
  <h1>Sample Permit Application</h1>
  <h2>Step 2 of 3: Contractor and Owner</h2>
  <form onsubmit="return false">
    <fieldset><legend>Contractor Information</legend>
      ${BOXES.map(([id, label]) => row(id, label)).join("\n      ")}
      ${row("ccb", "CCB License Number")}
    </fieldset>
    <fieldset><legend>Property Owner</legend>${row("ownerAddr", "Owner Address")}</fieldset>
    <button type="button" id="next" onclick="var h={};document.querySelectorAll('input').forEach(function(i){h[i.id]=i.value});sessionStorage.setItem('held',JSON.stringify(h));location.href='/apply/review';">Next</button>
  </form>
</body></html>`;
const REVIEW = `<!doctype html><html><head><title>Sample Permit Application - Review</title></head><body>
  <h1>Sample Permit Application</h1>
  <h2>Step 3 of 3: Review</h2>
  <p>Please review all information below. Your application will not be submitted until you click Submit Application.</p>
  <form onsubmit="return false"><button type="button" onclick="fetch('/apply/submit',{method:'POST'})">Submit Application</button></form>
</body></html>`;

const posts: string[] = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url || "/", "http://127.0.0.1");
  if (req.method !== "GET" && req.method !== "HEAD") { posts.push(u.pathname); res.writeHead(200, { "content-type": "text/plain" }); res.end("ok"); return; }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(u.pathname === "/apply/review" ? REVIEW : APPLY);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const entry = `${base}/apply/contractor`;

// Three synthetic clients' resolved values (what resolveRecipeFieldValues gives a job of each).
const CLIENT_A = { installerCompanyName: "Alder Ridge Solar Test LLC", installerStreet: "100 Synthetic Way", installerCityStateZip: "Fernhollow, OR 97000", installerContactName: "Robin Testperson", installerEmail: "office@alder-ridge.test", ccbLicenseNumber: "999001" };
const CLIENT_B = { installerCompanyName: "Birchline Energy Test Inc", installerStreet: "200 Placeholder Rd", installerCityStateZip: "Millbrook, OR 97111", installerContactName: "Casey Mockname", installerEmail: "permits@birchline.test", ccbLicenseNumber: "999002" };
const CLIENT_C = { installerCompanyName: "Cedar Nomail Test", installerStreet: "", installerCityStateZip: "", installerContactName: "Jordan Sample", installerEmail: "hello@cedar.test", ccbLicenseNumber: "999003" };
const KEYS = ["installerCompanyName", "installerStreet", "installerCityStateZip", "installerContactName", "installerEmail"] as const;

/** The backend's learn planner in miniature: the model (licence only — the live run), then the pass. */
function plannerFor(values: Record<string, string>, notes: string[]): LearnPlanner {
  return async (req) => {
    const at = (re: RegExp, type?: string) => req.fields.findIndex((f) => (!type || f.fieldType === type) && re.test(String(f.label ?? "")));
    const review = at(/submit application/i, "button");
    if (review >= 0) return { fills: [], atReview: true, finalSubmitSelectorIndex: review };
    const fills: Array<{ selectorIndex: number; value: string; field?: string }> = [];
    const ccb = at(/ccb license/i);
    if (ccb >= 0) fills.push({ selectorIndex: ccb, value: values.ccbLicenseNumber, field: "ccbLicenseNumber" });
    notes.push(...applyContractorBlock(req.fields, fills, values));
    const next = at(/^next$/i, "button");
    return { fills, atReview: false, ...(next >= 0 ? { advanceSelectorIndex: next } : {}) };
  };
}

const held = async (page: Page): Promise<Record<string, string>> =>
  page.evaluate(() => JSON.parse(sessionStorage.getItem("held") || "{}") as Record<string, string>).catch(() => ({}));

const browser = await chromium.launch();
const newPage = async (): Promise<Page> => {
  const ctx = await browser.newContext();
  ctx.setDefaultTimeout(8000);
  await ctx.addInitScript({ content: "globalThis.__name = globalThis.__name || ((f) => f);" });
  return ctx.newPage();
};
const learn = async (values: Record<string, string>, notes: string[]) => {
  const page = await newPage();
  await page.goto(entry);
  const adapter = new AutoLearnAdapter("Contractor Block Smoke", plannerFor(values, notes), { maxPages: 4 });
  (adapter as unknown as { page: unknown }).page = page;
  let r: Awaited<ReturnType<AutoLearnAdapter["learn"]>> | null = null;
  let threw = "";
  try { r = await adapter.learn({ portalUrl: entry } as never, { state: "OR", permitType: "structural" } as unknown as ProjectRecord); } catch (e) { threw = String(e).slice(0, 300); }
  const h = await held(page);
  await page.context().close().catch(() => null);
  return { r, threw, held: h };
};
const ids = BOXES.map(([id]) => id);
const trace = (o: unknown) => JSON.stringify(o).slice(0, 900);

try {
  console.log("\n1. MUST-PASS: learn for client A — the five boxes hold A's values, each step bound by key");
  const notesA: string[] = [];
  const a = await learn(CLIENT_A, notesA);
  const stepsA: RecipeStep[] = a.r?.steps ?? [];
  check("the learn reached review", !!a.r?.reachedReview, `${a.threw} ${a.r?.message ?? ""}`);
  check("the browser held A's five values (the combined box one string)",
    ids.map((id) => a.held[id]).join("|") === KEYS.map((k) => CLIENT_A[k]).join("|"), trace(a.held));
  check("the owner's address box was left alone", !a.held.ownerAddr, trace(a.held));
  const blockSteps = KEYS.map((k) => stepsA.find((s) => s.action === "fill" && s.field === k));
  check("each box recorded as a fill BOUND to its key", blockSteps.every(Boolean), trace(stepsA.map((s) => `${s.action}:${s.field ?? ""}:${s.note ?? ""}`)));
  check("no step carries a client literal (A's name, street, composite or email)",
    !/Alder|Synthetic Way|Fernhollow, OR|alder-ridge/.test(JSON.stringify(stepsA.map((s) => ({ ...s, selector: undefined, fingerprint: undefined })))),
    trace(stepsA.filter((s) => s.value).map((s) => `${s.note}=${s.value}`)));

  console.log("\n2. MUST-PASS: replay A's steps for client B — B's values, none of A's");
  {
    const recipe = {
      id: "contractor-block", scopeType: "ahj", profileKey: "or|fernhollow|", state: "OR", ahj: "City of Fernhollow", utility: "",
      portalPlatform: "generic", portalUrl: entry, status: "complete", version: 1, createdBy: "smoke", createdAt: "", updatedAt: "", notes: "",
      steps: [{ action: "goto", value: entry, note: "entry url" } as RecipeStep, ...stepsA.filter((s) => !s.isFinalSubmit && s.action !== "goto"), { action: "stopForReview" } as RecipeStep],
    } as unknown as PortalRecipe;
    const page = await newPage();
    const adapter = new RecipeAdapter(recipe, { ...CLIENT_B }, {}, {});
    (adapter as unknown as { page: unknown }).page = page;
    let res: { ok: boolean; message?: string } | null = null;
    try { res = await adapter.fillApplication({} as ProjectRecord); } catch (e) { res = { ok: false, message: `threw ${String(e).slice(0, 200)}` }; }
    const h = await held(page);
    await page.context().close().catch(() => null);
    check("the replay typed B's five values", ids.map((id) => h[id]).join("|") === KEYS.map((k) => CLIENT_B[k]).join("|"), `${trace(h)} ok=${res?.ok} ${String(res?.message ?? "").slice(0, 200)}`);
    check("...and nothing of A's", !/Alder|Synthetic Way|Fernhollow|alder-ridge/.test(JSON.stringify(h)), trace(h));
  }

  console.log("\n3. MUST-EXCLUDE: learn for client C (no business address) — those boxes stay empty and are named");
  {
    const notesC: string[] = [];
    const c = await learn(CLIENT_C, notesC);
    check("the address and city/state/zip boxes are EMPTY (never another client's)", !c.held.bizAddr && !c.held.bizCsz && !/Synthetic|Placeholder|Fernhollow|Millbrook/.test(JSON.stringify(c.held)), trace(c.held));
    check("what C has is filled", c.held.bizName === CLIENT_C.installerCompanyName && c.held.bizContact === CLIENT_C.installerContactName && c.held.bizEmail === CLIENT_C.installerEmail, trace(c.held));
    check("the plan says which boxes and why",
      notesC.some((n) => /"Contractor Address" left empty: the client's record has no business street address/.test(n))
        && notesC.some((n) => /"Contractor City State Zip" left empty/.test(n)), trace(notesC));
    check("the learn still reached review", !!c.r?.reachedReview, `${c.threw} ${c.r?.message ?? ""}`);
    const stepsC: RecipeStep[] = c.r?.steps ?? [];
    check("the empty boxes are still recorded BOUND (a client who has the address gets it on replay), with no literal",
      ["installerStreet", "installerCityStateZip"].every((k) => stepsC.some((s) => s.action === "fill" && s.field === k && !s.value)),
      trace(stepsC.map((s) => `${s.action}:${s.field ?? ""}:${s.note ?? ""}`)));
  }

  check("nothing was filed (0 submit POSTs)", posts.length === 0, trace(posts));
} finally {
  await browser.close().catch(() => null);
  server.close();
}
if (failures) { console.error(`\n${failures} contractor-block check(s) FAILED.`); process.exit(1); }
console.log("\nAll contractor-block checks passed (real Chromium, real AutoLearnAdapter.learn + RecipeAdapter replay).");
process.exit(0);
