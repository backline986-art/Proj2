// #282 — A PERSON'S SUBMIT IS RECORDED WHATEVER THE RUN'S STOP REASON. Real Chromium, a local fixture
// portal on 127.0.0.1 (never a real one); every non-GET request it receives is counted.
//
// Live 2026-11-23: a person finished an application in a window the run had left open and submitted
// it; the tool recorded nothing — no number, the track still "awaiting". A window left at REVIEW read
// the person's completion page (index.ts armSubmitCapture); a window left at a FAILED STEP (index.ts
// runAdapter, leftOpenForFix) only reported their fixes and a bare "submit sighted" signal (#257), so a
// filing made there was never read. Now the fix window gets the same capture, on the same page
// binding, judged against what the pages showed BEFORE the person's submit (never read loosely: a
// wizard's temporary id is not the filing's number).
//
// The recipe's step 1 control is gone (the run fails there, as in replayFixCapture.dom.smoke). The
// person then, in the same window: Continue (a POST answered with the review page), Submit (a POST
// answered with the completion page).
//   W1 MUST-PASS the completion's record number is read HIGH and handed to the capture once; the #257
//      sighting signal is still handed on once, and the person's fix steps still reported.
//   W2 MUST-PASS a Submit answered with a draft-created page is reported as a draft, never a number.
//   W3 MUST-EXCLUDE the review page shows a temporary id ("Record Number: 26TMP-…"); the person's first
//      Submit sends nothing (an empty required box holds it): no number is recorded (never the temp
//      id). MUST-PASS: they fill the box and Submit again: the filing's number is recorded.
//   W4 MUST-EXCLUDE a completion-looking page reached by a GET link after a Submit that sent nothing
//      (another application's "My Applications" list): no number recorded.
//   W5 MUST-EXCLUDE no onHumanFixStep caller (the window is never left for a fix): nothing armed, and
//      the capture reports nothing.
//
// KILL TESTS (each must turn this file red):
//   K1 index.ts armFixWindow: drop the armSubmitCapture call                      → W1 W2 W3 fail.
//   K2 recipeAdapter.armFixCaptureAfterFailure: drop this.sightHumanSubmit(…)      → W1 W2 W3 fail.
//   K3 recipeAdapter.armFixCaptureAfterFailure: drop await this.armFixWindowReading() (the loose read)
//                                                                                   → W3 fails (temp id recorded).
//   K4 recipeAdapter.sightHumanSubmit: drop the fix-window lastCommittedClick       → W3's re-click fails.
//
// Run: npx tsx portal-bot/src/adapters/fixWindowSubmitCapture.dom.smoke.ts
import "../smokeArtifactDirs";
import http from "node:http";
import { chromium, type Page } from "playwright";
import type { PortalRecipe, RecipeStep } from "../../../shared/src/types";
import { RecipeAdapter } from "./recipeAdapter";
import { HUMAN_SUBMIT_OBSERVED_NOTE } from "../humanCapture";
import { armFixWindow } from "../index";

let failures = 0;
let total = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  total++;
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// Synthetic numbers only.
const TEMP_ID = "26TMP-007711";
const RECORD: Record<string, string> = { W1: "187-26-000901-STR", W3: "187-26-000903-STR" };
const posts: Array<{ k: string; path: string }> = [];
const html = (title: string, body: string): string => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
const STEP1 = (k: string): string => html("Step 1: Applicant", `<h1>Step 1: Applicant</h1>
  <label for="txtCompany">Company Name</label><input type="text" id="txtCompany">
  <form method="post" action="/h/${k}/continue"><button type="submit" id="btnContinue">Continue</button></form>`);
const SUMMARY = `<h1>Step 3: Review</h1><p>Please review your application before you submit it.</p><table><tr><th>Address</th><td>100 Fixture Way</td></tr></table>`;
const REVIEW = (k: string): string => {
  if (k === "W3") return html("Review and Submit", `${SUMMARY}<p>Record Number: ${TEMP_ID}</p><form method="post" action="/h/W3/apply/submit"><label for="initials">Initials</label> <input id="initials" name="initials" required> <button type="submit" id="btnSubmit">Submit Application</button></form>`);
  // W4: a Submit that sends nothing, and the account's list one GET link away.
  if (k === "W4") return html("Review and Submit", `${SUMMARY}<button type="button" id="btnSubmit" onclick="return false">Submit Application</button> <a id="myapps" href="/h/W4/myapps">My Applications</a>`);
  return html("Review and Submit", `${SUMMARY}<form method="post" action="/h/${k}/apply/submit"><button type="submit" id="btnSubmit">Submit Application</button></form>`);
};
const ANSWER = (k: string): string => {
  if (k === "W2") return html("Interconnection", `<h1>Interconnection</h1><p>Your draft application NEM-90031 has been created. Please continue to Interconnection Application - Part 2 to complete your interconnection application and submit it.</p>`);
  return html("Application Submitted", `<h1>Thank you</h1><p>Your application has been successfully submitted.</p><p>Record Number: ${RECORD[k] ?? "187-26-000999-STR"}</p>`);
};
const MY_APPS = html("My Applications", `<h1>My Applications</h1><p>Your application has been submitted.</p><p>Record Number: 187-26-000100-STR</p>`);
const server = http.createServer((req, res) => {
  const u = new URL(req.url || "/", "http://127.0.0.1");
  const parts = u.pathname.split("/").filter(Boolean);
  const k = parts[0] === "h" ? parts[1] || "" : "";
  const rest = parts.slice(2).join("/");
  if (req.method !== "GET" && req.method !== "HEAD") posts.push({ k, path: u.pathname });
  const send = (body: string): void => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(body); };
  if (req.method === "POST" && rest === "continue") { send(REVIEW(k)); return; }
  if (req.method === "POST" && rest === "apply/submit") { send(ANSWER(k)); return; }
  if (rest === "myapps") { send(MY_APPS); return; }
  if (rest === "step1") { send(STEP1(k)); return; }
  send(html("Not found", "<h1>Not found</h1>"));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const recipeFor = (k: string): PortalRecipe => ({
  id: `fix-window-${k}`, scopeType: "ahj", profileKey: "or|fernhollow|", state: "OR", ahj: "City of Fernhollow", utility: "",
  portalPlatform: "fixture", portalUrl: `${base}/h/${k}/step1`, status: "complete", version: 1, createdBy: "smoke", createdAt: "", updatedAt: "", notes: "",
  steps: [
    { action: "goto", phase: "open", value: `${base}/h/${k}/step1`, note: "entry url" } as RecipeStep,
    // THE STEP THAT FAILS: its control is not on the page.
    { action: "fill", phase: "fill", selector: { css: "#txtGoneForever" }, field: "zip", value: "00000", note: "contact: zip" } as RecipeStep,
    { action: "stopForReview", selector: {} } as RecipeStep,
    { action: "click", selector: { css: "#btnSubmit" }, note: "final submit: Submit Application", isFinalSubmit: true } as RecipeStep,
  ],
} as PortalRecipe);

type Capture = { recordNumber: string; confidence: string; source?: string; draftCreated?: unknown };
interface Case { fillOk: boolean; failedAt: unknown; captures: Capture[]; fixSteps: RecipeStep[]; posts: string[]; armed: boolean }

const browser = await chromium.launch();
/** One window left at a failed step, with the runner's arming (index.ts armFixWindow); `person` acts in it. */
async function fixWindow(k: string, person: (page: Page) => Promise<void>, opts: { fixCaller?: boolean; settleMs?: number } = {}): Promise<Case> {
  const ctx = await browser.newContext();
  await ctx.addInitScript({ content: "globalThis.__name = globalThis.__name || function (fn) { return fn; };" });
  const page = await ctx.newPage();
  const fixSteps: RecipeStep[] = [];
  const captures: Capture[] = [];
  const adapter = new RecipeAdapter(recipeFor(k), { zip: "97420" }, {}, {
    autoSubmit: false, ...(opts.fixCaller === false ? {} : { onHumanFixStep: (s: RecipeStep) => { fixSteps.push(s); } }),
  });
  (adapter as unknown as { page: unknown }).page = page;
  const from = posts.length;
  const fill = await adapter.fillApplication({ id: `p-${k}` } as never);
  // What runAdapter does for a window it keeps at the failed step.
  await armFixWindow(adapter, { onSubmitCaptured: (c) => { captures.push(c as Capture); } });
  const armed = !!(adapter as unknown as { submitWatch: unknown }).submitWatch;
  await person(page).catch((e) => { console.error(`  (${k} person: ${e instanceof Error ? e.message : String(e)})`); });
  await sleep(opts.settleMs ?? 7000); // the capture reads 4 s after the click
  await ctx.close().catch(() => null);
  return {
    fillOk: fill.ok, failedAt: (fill.data as { failedStepIndex?: unknown } | undefined)?.failedStepIndex,
    captures, fixSteps, posts: posts.slice(from).filter((p) => p.k === k).map((p) => p.path.replace(`/h/${k}/`, "")), armed,
  };
}
const toReview = async (page: Page): Promise<void> => {
  await page.click("#txtCompany");
  await page.keyboard.type("Hand Typed Co");
  await page.keyboard.press("Tab");
  await Promise.all([page.waitForLoadState("load"), page.waitForURL(/\/continue$/), page.click("#btnContinue")]);
  await sleep(800); // the page's reading is taken on its load
};
const recorded = (c: Case): string[] => c.captures.filter((x) => x.confidence === "high" && x.recordNumber).map((x) => x.recordNumber);
const brief = (c: Case): string => JSON.stringify({ fill: c.fillOk, failedAt: c.failedAt, armed: c.armed, posts: c.posts, captures: c.captures, fix: c.fixSteps.map((s) => `${s.action}:${s.note ?? ""}:${s.value ?? ""}`) }).slice(0, 1200);

console.log("[W] the person's submit in a window left at a failed step");
{
  const c = await fixWindow("W1", async (page) => {
    await toReview(page);
    await Promise.all([page.waitForURL(/apply\/submit$/), page.click("#btnSubmit")]);
  });
  check("W1 setup: the replay failed at the step whose control is gone", c.fillOk === false && c.failedAt === 1, brief(c));
  check("W1 MUST-PASS the person's filing in the fix window is read off its completion page: 187-26-000901-STR recorded HIGH",
    recorded(c).includes(RECORD.W1) && c.posts.filter((p) => p === "apply/submit").length === 1, brief(c));
  check("W1 …handed to the capture exactly once", c.captures.length === 1, brief(c));
  check("W1 …the #257 sighting signal is still handed on once (never a fix step)",
    c.fixSteps.filter((s) => s.note === HUMAN_SUBMIT_OBSERVED_NOTE).length === 1, brief(c));
  check("W1 …and the person's typing before it is still reported as a fix",
    c.fixSteps.some((s) => s.action === "fill" && s.value === "Hand Typed Co"), brief(c));
}
{
  const c = await fixWindow("W2", async (page) => {
    await toReview(page);
    await Promise.all([page.waitForURL(/apply\/submit$/), page.click("#btnSubmit")]);
  });
  check("W2 MUST-PASS a Submit answered with a draft-created page is reported as a draft (NEM-90031), never a record number",
    c.captures.length === 1 && !!c.captures[0].draftCreated && !c.captures[0].recordNumber, brief(c));
}
{
  const c = await fixWindow("W3", async (page) => {
    await toReview(page);
    await page.click("#btnSubmit"); // the empty required box holds it: nothing is sent
    await sleep(5500); // the capture of that click reads the review page
    await page.click("#initials");
    await page.keyboard.type("AB");
    await Promise.all([page.waitForURL(/apply\/submit$/), page.click("#btnSubmit")]);
  }, { settleMs: 7000 });
  check(`W3 MUST-EXCLUDE the review page's temporary id (${TEMP_ID}) is never recorded after a Submit that sent nothing`,
    !recorded(c).includes(TEMP_ID), brief(c));
  check("W3 MUST-PASS …and the person's real Submit after it is recorded (187-26-000903-STR)",
    recorded(c).includes(RECORD.W3) && c.posts.filter((p) => p === "apply/submit").length === 1, brief(c));
}
{
  const c = await fixWindow("W4", async (page) => {
    await toReview(page);
    await page.click("#btnSubmit"); // sends nothing
    await sleep(600);
    await Promise.all([page.waitForURL(/myapps$/), page.click("#myapps")]);
  });
  check("W4 MUST-EXCLUDE a list reached by a GET link after a Submit that sent nothing: no number recorded (never 187-26-000100-STR)",
    recorded(c).length === 0 && !c.posts.includes("apply/submit"), brief(c));
}
{
  const c = await fixWindow("W5", async (page) => {
    await toReview(page);
    await Promise.all([page.waitForURL(/apply\/submit$/), page.click("#btnSubmit")]);
  }, { fixCaller: false });
  check("W5 MUST-EXCLUDE no onHumanFixStep caller: no fix-window watch is armed and nothing is captured",
    c.armed === false && c.captures.length === 0, brief(c));
}
check("automation sent no submit of its own (every apply/submit POST above is the person's click, one per filing case)",
  posts.filter((p) => p.path.endsWith("/apply/submit")).length === 4, JSON.stringify(posts));

await browser.close();
server.close();
if (failures) { console.error(`\n${failures}/${total} fixWindowSubmitCapture.dom.smoke check(s) FAILED.`); process.exit(1); }
console.log(`\nAll ${total}/${total} fixWindowSubmitCapture.dom.smoke checks passed.`);
process.exit(0);
