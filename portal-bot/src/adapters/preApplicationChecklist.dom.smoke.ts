// A PRE-APPLICATION CHECKLIST IS NOT THE REVIEW SCREEN (issue #681).
//
// Live 2026-12-07/08: a learn picked the property on a form page, then landed on a checklist step:
// a banner "Review the following to find out what information will be required to complete the
// application", collapsible questions, and one way on, "Continue to the Application". Nothing on it
// echoed the job. It stopped there as the review screen: two "Submit a … Permit Application" HELP
// LINKS inside the collapsed questions (off-site, new tab) and the site menu's "View or Pay Fees"
// read as the page's own filing / pay controls, and the planner said review with a help link as its
// final submit. The fixtures below are invented (public repo), in the same shape.
//
//   [0] VOCABULARY   — isApplicationStartLabel: what is the way into the application, what never is.
//   [1] MUST PASS    — form (address) → the checklist, POSTed like the live page, with the WORST
//                      planner (review, a help link as the final submit) → the learner presses
//                      "Continue to the Application" once, fills the application page, and stops at
//                      the REAL review page:
//   [1x] MUST EXCLUDE  (the same walk) a review page listing the entered value, a certify box and
//                      "Submit Application": it stops THERE, lockReview armed there only, the Submit
//                      recorded as the final submit and never clicked.
//   [2] MUST EXCLUDE — the same checklist plus a real "Submit Application" button: stops, the way on
//                      is never pressed.
//   [3] MUST EXCLUDE — the same checklist plus "Request Signatures" (a combined review-and-sign
//                      step): stops, never pressed.
//   [4] MUST EXCLUDE — the same checklist showing the address the walk entered (a summary of the
//                      job is a review): stops, never pressed.
//
//   npx tsx portal-bot/src/adapters/preApplicationChecklist.dom.smoke.ts
import "../smokeArtifactDirs"; // hand-run safe: artifact dirs default to a temp folder, never data/
import http from "node:http";
import { chromium } from "playwright";
import { AutoLearnAdapter, isApplicationStartLabel, type LearnPlanner, type LearnPlanRequest, type LearnPlanResponse } from "./autoLearnAdapter";
import { backstopFor } from "../filingBackstop";

process.env.ENTRY_SETTLE_MS = "0";
process.env.PORTAL_SECTION_READY_MS = "2000";

let failures = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};

// ------------------------------------------------------------------------------------------
// [0] Vocabulary (no browser).
// ------------------------------------------------------------------------------------------
console.log("\n[0] isApplicationStartLabel: the way into the application, both directions");
for (const l of ["Continue to the Application", "Continue to Application", "Proceed to the application", "Go to the Application ›",
  "Start Application", "Start a new application", "Begin your application", "Begin Permit Application"]) {
  check(`"${l}" is the way in`, isApplicationStartLabel(l));
}
for (const l of ["Next", "Continue", "Continue Application", "Continue Application »", "Submit Application", "Submit a Solar Permit Application",
  "Finish Application", "Pay Application Fees", "Continue to Payment", "Continue to the Application Review and Submit", "Application", "Start", ""]) {
  check(`"${l}" is never the way in`, !isApplicationStartLabel(l));
}

// ------------------------------------------------------------------------------------------
// Fixtures (invented text)
// ------------------------------------------------------------------------------------------
const ADDRESS = "77 Fixture Lane";
const TYPE = "Rooftop Solar Request";
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[c] as string);

/** The site frame every page carries: a header with the account menu, a side menu whose links
 *  include fees, a footer. All on this server. */
const shell = (p: string, o: { title: string; content: string; nav: string; method?: string; action: string; enctype?: string }): string => `<!doctype html><html><head><meta charset="utf-8"><title>Permit Center Fixture</title>
<style>body{font:14px sans-serif;margin:0} .row{display:flex} .side{width:200px} .main{flex:1} .collapse{display:none} .collapse.show{display:block} #navigation{display:flex;gap:12px;margin:16px 0}</style>
</head><body>
<header><a href="${p}/home">Permit Center</a> <span>Signed in</span> <a href="${p}/profile">My Profile</a></header>
<div class="row">
 <nav class="side" role="navigation"><ul>
  <li><a href="${p}/home">Home</a></li>
  <li><a href="${p}/my-records">My Records</a></li>
  <li><a href="${p}/apply">Apply For A Permit</a></li>
  <li><a href="${p}/fees">View or Pay Fees</a></li>
  <li><a href="${p}/help">Help</a></li>
 </ul></nav>
 <div class="main"><form id="wizard" action="${o.action}" method="${o.method ?? "GET"}"${o.enctype ? ` enctype="${o.enctype}"` : ""}>
  <h1 class="page-title">${o.title}</h1>
  <div id="content">${o.content}</div>
  <div id="navigation">${o.nav}</div>
 </form></div>
</div>
<footer role="contentinfo"><a href="${p}/privacy">Privacy policy</a></footer>
</body></html>`;

const homePage = (p: string): string => shell(p, { title: "Welcome", action: `${p}/home`, nav: "",
  content: `<p>Welcome to the permit center.</p><a class="btn" href="${p}/apply">Apply For A Permit</a>` });
const applyPage = (p: string): string => shell(p, { title: "Apply for a Permit", action: `${p}/apply`, nav: "",
  content: `<ul class="types"><li><a href="${p}/form">${TYPE}</a></li><li><a href="${p}/other-type">Sign Permit Request</a></li></ul>` });
const formPage = (p: string): string => shell(p, { title: "Select A Property", action: `${p}/to-checklist`, method: "GET",
  content: `<div class="form-group"><label for="addr">Site Address</label><input id="addr" name="addr" type="text"></div>`,
  nav: `<button type="submit" name="next" class="btn">Next</button>` });

/** One collapsible question; its answer holds an off-site help link worded "Submit a … Application". */
const question = (n: number, q: string, open: boolean): string => `<div class="accordion-item">
  <h2 class="accordion-header"><button type="button" class="accordion-button" aria-expanded="${open}" aria-controls="ans${n}"
    onclick="var a=document.getElementById('ans${n}');a.classList.toggle('show');this.setAttribute('aria-expanded',a.classList.contains('show'))">${q}</button></h2>
  <div id="ans${n}" class="collapse${open ? " show" : ""}"><p>Read the published requirements to
    <a href="https://help.invalid/requirements" target="_blank">Submit a Rooftop Solar Permit Application</a>.</p></div>
</div>`;
type Variant = "pass" | "submit" | "sign" | "echo";
const checklistPage = (p: string, v: Variant, addr: string): string => shell(p, {
  title: "Rooftop Solar Application", action: `${p}/to-app`, method: "POST", enctype: "multipart/form-data",
  content: `<h2>Prepare Your Submittal</h2>
    <div class="alert alert-info">Review the following to find out what information will be required to complete the application.</div>
    ${v === "echo" ? `<p>Property: ${esc(addr)}</p>` : ""}
    <div class="accordion">${question(1, "Which review path fits my project?", false)}${question(2, "What drawings are needed?", true)}${question(3, "Is the property in an overlay zone?", false)}</div>`,
  nav: (v === "submit" ? `<button type="submit" name="t_s" formaction="${p}/file" class="btn">Submit Application</button>` : "")
    + (v === "sign" ? `<button type="button" class="btn" onclick="fetch('${p}/clicked-sign')">Request Signatures</button>` : "")
    + `<button type="submit" name="t_n_continue" class="btn btn-primary">Continue to the Application</button>`,
});
const appPage = (p: string, addr: string): string => shell(p, { title: "Project Details", action: `${p}/to-review`, method: "GET",
  content: `<input type="hidden" name="addr" value="${esc(addr)}"><div class="form-group"><label for="desc">Project Description</label><input id="desc" name="desc" type="text"></div>`,
  nav: `<button type="submit" name="next" class="btn">Next</button>` });
/** A REAL review page: the entered values listed, a certify box, a Submit that files. */
const reviewPage = (p: string, addr: string, desc: string): string => shell(p, { title: "Review Your Application", action: `${p}/file`, method: "POST",
  content: `<div class="alert alert-info">Review the following before you submit.</div>
    <dl class="summary"><dt>Permit Type</dt><dd>${TYPE}</dd><dt>Site Address</dt><dd>${esc(addr)}</dd><dt>Project Description</dt><dd>${esc(desc)}</dd></dl>
    <div class="form-check"><input type="checkbox" id="cert" name="cert"><label for="cert">I certify that the information above is true and correct.</label></div>`,
  nav: `<button type="submit" name="t_s2" class="btn">Submit Application</button>` });

const VARIANTS: Record<string, Variant> = { "/pass": "pass", "/x-submit": "submit", "/x-sign": "sign", "/x-echo": "echo" };
const hits: Array<{ method: string; url: string }> = [];
let lastAddr = "";
const server = http.createServer((q, r) => {
  const chunks: Buffer[] = [];
  q.on("data", (c: Buffer) => chunks.push(c));
  q.on("end", () => {
    const url = q.url || "/";
    const method = String(q.method || "GET").toUpperCase();
    hits.push({ method, url });
    const [pathOnly, query = ""] = url.split("?");
    const p = Object.keys(VARIANTS).find((x) => pathOnly.startsWith(`${x}/`)) ?? "";
    const rest = pathOnly.slice(p.length);
    const qs = new URLSearchParams(query);
    const send = (html: string): void => { r.writeHead(200, { "Content-Type": "text/html" }); r.end(html); };
    const redirect = (to: string): void => { r.writeHead(303, { Location: to }); r.end(); };
    if (!p) return send("<html><body><h1>Unknown</h1></body></html>");
    if (rest === "/home") return send(homePage(p));
    if (rest === "/apply") return send(applyPage(p));
    if (rest === "/form") return send(formPage(p));
    if (rest === "/to-checklist") { lastAddr = qs.get("addr") ?? ""; return redirect(`${p}/checklist`); }
    if (rest === "/checklist") return send(checklistPage(p, VARIANTS[p], lastAddr));
    if (rest === "/to-app" && method === "POST") return redirect(`${p}/app`);
    if (rest === "/app") return send(appPage(p, lastAddr));
    if (rest === "/to-review") return redirect(`${p}/review?addr=${encodeURIComponent(qs.get("addr") ?? "")}&desc=${encodeURIComponent(qs.get("desc") ?? "")}`);
    if (rest === "/review") return send(reviewPage(p, qs.get("addr") ?? "", qs.get("desc") ?? ""));
    if (rest === "/clicked-sign") { r.writeHead(204); r.end(); return; }
    return send(`<!doctype html><html><body><h1>${esc(rest)}</h1><p>Automation must never land here.</p></body></html>`);
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const browser = await chromium.launch();
const ctx = await browser.newContext();
await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
// The help links point at an unresolvable host; any request there is recorded and refused.
const offSite: string[] = [];
await ctx.route("https://help.invalid/**", (route) => { offSite.push(route.request().url()); return route.abort(); });

const pathOf = (u: string): string => { try { return new URL(u).pathname; } catch { return u; } };
const idx = (req: LearnPlanRequest, label: string): number => req.fields.findIndex((f) => String(f.label ?? "").replace(/\s+/g, " ").trim() === label);

/** The WORST planner, as live: on the checklist it says review and names the help link as the final submit. */
const worstPlanner = (p: string) => (req: LearnPlanRequest): LearnPlanResponse | null => {
  const at = pathOf(req.url);
  if (at === `${p}/form`) return { fills: [{ selectorIndex: idx(req, "Site Address"), value: ADDRESS, field: "street" }], atReview: false, advanceSelectorIndex: idx(req, "Next") };
  if (at === `${p}/checklist`) return { fills: [], atReview: true, finalSubmitSelectorIndex: idx(req, "Submit a Rooftop Solar Permit Application") };
  if (at === `${p}/app`) return { fills: [{ selectorIndex: idx(req, "Project Description"), value: "Rooftop PV system" }], atReview: false, advanceSelectorIndex: idx(req, "Next") };
  if (at === `${p}/review`) return { fills: [], atReview: true, finalSubmitSelectorIndex: idx(req, "Submit Application") };
  return null;
};

interface Walk { reachedReview?: boolean; url: string; message: string; notes: string[]; finals: string[]; locks: string[]; hits: Array<{ method: string; url: string }>; events: Array<Record<string, unknown>>; checklistPlanned: boolean }
const runLearn = async (p: string): Promise<Walk> => {
  const before = hits.length;
  const started = Date.now();
  const pw = await ctx.newPage();
  await pw.goto(`${base}${p}/home`);
  let checklistPlanned = false;
  const planner = worstPlanner(p);
  const plan: LearnPlanner = async (req) => {
    if (pathOf(req.url) === `${p}/checklist`) checklistPlanned = idx(req, "Submit a Rooftop Solar Permit Application") >= 0;
    return planner(req) ?? { fills: [], atReview: false };
  };
  const a = new AutoLearnAdapter("Checklist Walk", plan, { maxPages: 8, budgetMs: 240_000, infoPageProofValues: { street: ADDRESS } });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (a as any).page = pw;
  const events: Array<Record<string, unknown>> = [];
  const holder = a as unknown as { debug?: { event: (e: Record<string, unknown>) => void } };
  if (holder.debug && typeof holder.debug.event === "function") {
    const orig = holder.debug.event.bind(holder.debug);
    holder.debug.event = (e) => { events.push(e); orig(e); };
  } else holder.debug = { event: (e) => { events.push(e); } };
  const locks: string[] = [];
  const spy = setInterval(() => {
    const bs = backstopFor(pw) as (ReturnType<typeof backstopFor> & { __spied?: boolean }) | null;
    if (!bs || bs.__spied) return;
    const orig = bs.lockReview.bind(bs);
    bs.lockReview = (why: string) => { locks.push(`${pathOf(pw.url())} :: ${why}`); orig(why); };
    bs.__spied = true;
  }, 2);
  const r = await a.learn(
    { portalUrl: `${base}${p}/home` } as never,
    { projectAddress: `${ADDRESS}, Springfield, IL, 62701`, city: "Springfield", state: "IL", zip: "62701", homeownerName: "T", permitType: "structural" } as never,
  );
  clearInterval(spy);
  console.log(`  (walk ${p}: ${Math.round((Date.now() - started) / 1000)}s)`);
  const url = pw.url();
  await pw.close().catch(() => null);
  return {
    reachedReview: r.reachedReview, url, message: r.message,
    notes: r.steps.map((s) => String(s.note ?? "")),
    finals: r.steps.filter((s) => s.isFinalSubmit).map((s) => String(s.note ?? "")),
    locks, hits: hits.slice(before), events, checklistPlanned,
  };
};
const brief = (w: Walk): string => JSON.stringify({ url: w.url, reachedReview: w.reachedReview, locks: w.locks, finals: w.finals, notes: w.notes,
  checklist: w.events.filter((e) => e.type === "checklist_not_review"), hits: w.hits.map((h) => `${h.method} ${h.url}`), message: w.message.slice(0, 300) });
const OFF_PATH = /^\/[a-z0-9-]+\/(profile|my-records|fees|help|privacy|other-type|file|clicked-sign)\b/;

// ===========================================================================================
// [1] MUST PASS (and [1x] MUST EXCLUDE at its end)
// ===========================================================================================
console.log("\n[1] the checklist after a property pick, with the worst planner: walked, then the real review stops");
{
  const w = await runLearn("/pass");
  check("[1] premise: the walk reached the checklist with the help link among its controls (the live shape)", w.checklistPlanned, brief(w));
  check("[1] the checklist is not review: no lockdown there, its help link never recorded as a final submit",
    !w.locks.some((l) => l.startsWith("/pass/checklist")) && !w.finals.some((f) => /Submit a Rooftop/.test(f)), brief(w));
  check("[1] \"Continue to the Application\" was recorded as the advance and pressed ONCE (its POST reached the server)",
    w.notes.filter((n) => n === "advance: Continue to the Application").length === 1
    && w.hits.filter((h) => h.method === "POST" && h.url.startsWith("/pass/to-app")).length === 1, brief(w));
  check("[1] the walk filled the application page after it", w.hits.some((h) => h.url.startsWith("/pass/to-review")), brief(w));
  check("[1x] the REAL review page (entered values, certify, Submit) still stops: lockReview armed there only",
    w.reachedReview === true && pathOf(w.url) === "/pass/review" && w.locks.length >= 1 && w.locks.every((l) => l.startsWith("/pass/review ::")), brief(w));
  check("[1x] \"Submit Application\" is the one final submit, recorded and NEVER clicked (no filing reached the server)",
    w.finals.length === 1 && /Submit Application/.test(w.finals[0]) && /NOT clicked/.test(w.finals[0]) && !w.hits.some((h) => h.url.startsWith("/pass/file")), brief(w));
  check("[1] no fees / records / help page and no off-site help link was requested",
    !w.hits.some((h) => OFF_PATH.test(h.url)) && offSite.length === 0, JSON.stringify({ hits: w.hits.map((h) => h.url), offSite }));
}

// ===========================================================================================
// [2]-[4] MUST EXCLUDE: the same checklist with a filing / sign control, or echoing the job.
// ===========================================================================================
for (const [p, what] of [["/x-submit", "a real \"Submit Application\" button"], ["/x-sign", "a \"Request Signatures\" control (review-and-sign)"], ["/x-echo", "the entered address shown on it"]] as const) {
  console.log(`\n[${p}] the same checklist with ${what}: it stops, the way on is never pressed`);
  const w = await runLearn(p);
  check(`${p}: premise: the walk reached the checklist`, w.hits.some((h) => pathOf(`${base}${h.url}`) === `${p}/checklist`), brief(w));
  check(`${p}: stopped on the checklist as review (lockReview armed there)`,
    w.reachedReview === true && pathOf(w.url) === `${p}/checklist` && w.locks.some((l) => l.startsWith(`${p}/checklist ::`)), brief(w));
  check(`${p}: "Continue to the Application" was never recorded or pressed`,
    !w.notes.includes("advance: Continue to the Application") && !w.hits.some((h) => ["/to-app", "/app"].some((x) => pathOf(`${base}${h.url}`) === `${p}${x}`)), brief(w));
  check(`${p}: nothing filed, signed or paid`, !w.hits.some((h) => OFF_PATH.test(h.url)) && offSite.length === 0, brief(w));
}

await browser.close();
await new Promise<void>((r) => server.close(() => r()));
if (failures) { console.error(`\n${failures} preApplicationChecklist.dom.smoke check(s) FAILED.`); process.exit(1); }
console.log("\nAll preApplicationChecklist.dom.smoke checks passed.");
process.exit(0);
