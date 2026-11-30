// REAL-CHROMIUM SMOKE — THE AUTOMATIC INFORMATION-PAGE PASS (#279, owner ruling 2026-11-23).
//
// A wizard that opens with a run of plain information pages (a heading, a paragraph, Back / Next,
// nothing to fill) used to put a person in a loop: the network backstop held the first page's Next
// until a person verified it, then the page AFTER (another information page: no form) was read as
// "not an application form", the run stopped and the verification was withdrawn.
//
// The approved rule: an information page with NOTHING TO SEND is passed with no person when the
// one predicate (shared/src/infoPageAutoPass.ts, conditions 1-6 and the cap) passes on what the
// backstop itself reads at the click; the page after is an incident only on FILED EVIDENCE; and a
// page that is simply another page is judged afresh (the proof-of-progress hold is carried on to
// the first form page, never dropped).
//
// TWO DIFFERENTLY BUILT SYNTHETIC WIZARDS, served by a local server under synthetic hosts mapped to
// loopback (Chromium host-resolver rule — no outside network):
//   site A  one multipart form that wraps the whole page (a sidebar toggle button inside it, an
//           account toggle outside), EVERY step posted to ONE address, the next step returned in
//           the POST's own response; named <button type=submit>s; a government-shaped host.
//   site B  a table-layout page, a small urlencoded form with a hidden state token and
//           <input type=submit> Back / Continue, POST then redirect to a new address per step; a
//           host that is official only because a person verified the authority's domain.
//
// MUST PASS   three information pages, then the form, then review — with no person: three automatic
//             passes on record, the job's data entered on the form, the final submit never clicked.
// MUST HOLD   a page with one text box (first page: exactly as with no automatic pass at all;
//             second page: held, one pass only); a host that is not the authority's; a page
//             switched off; the sixth page in a row.
// MUST STOP   a second page that says "your request was received, number ZZ-123": the run stops as
//             an incident naming the automatic pass (the backend switches it off for every job).
// A PERSON'S VERIFICATION is not withdrawn because the page after has no form. That page reads as
// ANOTHER INFORMATION PAGE (#294): the pass is kept (waiting for a person's ruling), and nothing
// leaves that page but a person's verification of it — NEVER the automatic pass, even when the page
// has nothing to send (a person's pass is never extended automatically).
// PRIOR PROGRESS: a project that already made progress on this portal, or an earlier attempt of the
// same job that already passed pages (a headed retry) — no automatic pass.
// ROTATING VALUES: site B's hidden state token is new on every load; the off switch, keyed on the
// page's SWITCH KEY (no values, no body text), still holds the page on the next walk.
//
//   npx tsx portal-bot/src/adapters/informationPageAutoPass.dom.smoke.ts
import "../smokeArtifactDirs"; // hand-run safe: artifact dirs default to a temp folder, never data/
import http from "node:http";
import { randomBytes } from "node:crypto";
import { chromium } from "playwright";
import { AutoLearnAdapter, type LearnPlanner, type LearnPlanRequest, type LearnPlanResponse } from "./autoLearnAdapter";
import { infoPageJobValues, verifiedInfoPageFromCandidate, type InfoPageDigest } from "../../../shared/src/infoPagePass";
import { INFO_PAGE_AUTO_PASS_ID_PREFIX, isInfoPageAutoPassId } from "../../../shared/src/infoPageAutoPass";
import { installFilingBackstop, type InfoPageAutoPassRecord } from "../filingBackstop";
import { cleanRun } from "./infoPageFixture";
import { PORTAL_SAFETY_GLOBAL, PORTAL_SAFETY_IN_PAGE_SOURCE } from "../../../shared/src/portalSafety";
import type { InfoPageCandidateCapture, InfoPageIncident, VerifiedInfoPage } from "../../../shared/src/types";

process.env.ENTRY_SETTLE_MS = "0";
process.env.PORTAL_SECTION_READY_MS = "2000";
delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;

let failures = 0;
let total = 0;
const lines: string[] = [];
const check = (label: string, ok: boolean, detail = ""): void => {
  total++;
  if (ok) lines.push(`  ok   - ${label}`);
  else { failures++; lines.push(`  FAIL - ${label}\n         ${detail.slice(0, 1200)}`); }
};

// ------------------------------------------------------------------------------------------
// The two synthetic sites
// ------------------------------------------------------------------------------------------
const HOST_A = "permits.zzfixture.gov";
const HOST_B = "apply.zzfixture-county.example";
const HOST_OTHER = "portal.zzfixture-vendor.example";
const VERIFIED_B = ["zzfixture-county.example"];
const A_NEXT = "nav_next_7731";
const A_PREV = "nav_prev_7731";
const A_SUBMIT = "nav_file_7731";
const B_NEXT = "cmdNext";
const B_BACK = "cmdBack";
const B_SUBMIT = "cmdFile";
const SOLAR = "Solar Permit Request";

/** The prose of each information step. The first reads as review to the backstop (as live: a
 *  technician "will review your submission", fees are paid later), each has its own heading, none
 *  has anything to fill. */
const INFO: string[] = [
  `<h3>About this request</h3><p><span>This starts a ZZ solar permit request.</span> A technician will review your submission after intake, and when it is complete a permit record will be opened. After intake you will get an email explaining how to pay any fees. When you have everything ready, go to the end of this page and press "Next".</p>`,
  `<h3>Locating the site</h3><p>On a later step you will search for the property. If the address search finds nothing, enter and select the nearest cross street instead.</p>`,
  `<h3>What you will need</h3><p>A site plan, the single-line diagram and the equipment data sheets. Have them ready before you go on.</p>`,
  `<h3>Timelines</h3><p>Most requests are looked at within a few weeks. You can follow progress from your account home.</p>`,
  `<h3>Inspections</h3><p>An inspection is booked after the permit is issued. Nothing is booked yet.</p>`,
  `<h3>Corrections</h3><p>If something is missing you will be asked for it through your account.</p>`,
];
/** Round 3, F: an acknowledgement word ("successfully") on the page right after an AUTOMATIC pass is
 *  filed evidence for that pass — the run stops and the page is switched off. */
const ACK_SECOND = `<h3>Locating the site</h3><p>Your address search ran successfully. On a later step you will confirm the property.</p>`;
/** Review of #279, round 2: ordinary future-tense guidance — #294's wider acknowledgement reading
 *  matches it ("you will receive"), the four words above do not. Not filed evidence after an
 *  automatic pass: the chain goes on. */
const GUIDANCE_SECOND = `${INFO[3]}<p>You will receive an inspection notice after the permit is issued.</p>`;
const RECEIVED = `<h3>Request received</h3><p>Your request was received, number ZZ-123.</p>`;
const ONE_BOX = `<p>Optional: tell us how you heard about this service.</p><div class="form-group"><label for="ref">Referral code</label> <input id="ref" name="referral" type="text"></div>`;

/** A host whose OPEN shadow root carries `inner` (built by script: the server's HTML has none of it). */
const SHADOW = (inner: string): string => `<div id="shadowHost"></div><script>document.getElementById('shadowHost').attachShadow({ mode: 'open' }).innerHTML = ${JSON.stringify(inner)};</script>`;
type Step = { kind: "info"; html: string } | { kind: "form" } | { kind: "review" };
/** What each scenario's wizard is made of, in order. */
const SCENARIOS: Record<string, Step[]> = {
  chain: [{ kind: "info", html: INFO[0] }, { kind: "info", html: INFO[1] }, { kind: "info", html: INFO[2] }, { kind: "form" }, { kind: "review" }],
  box_first: [{ kind: "info", html: INFO[0] + ONE_BOX }, { kind: "form" }, { kind: "review" }],
  box_second: [{ kind: "info", html: INFO[0] }, { kind: "info", html: INFO[1] + ONE_BOX }, { kind: "form" }, { kind: "review" }],
  received: [{ kind: "info", html: INFO[0] }, { kind: "info", html: RECEIVED }, { kind: "form" }, { kind: "review" }],
  ack_second: [{ kind: "info", html: INFO[0] }, { kind: "info", html: ACK_SECOND }, { kind: "form" }, { kind: "review" }],
  // N4 (a): page 2 reads as review AT ITS LOAD (4(b)'s load-time reading, so an automatic slot can open
  // on it) and its review sentence is gone half a second later (the live reads: an information page
  // with nothing to send, and another information page to the after-check).
  n4a: [{ kind: "info", html: INFO[0] }, { kind: "info", html: `${INFO[1]}<p id="zzLoadReview">A technician will review your submission.</p><script>setTimeout(function () { var e = document.getElementById('zzLoadReview'); if (e) e.remove(); }, 450);</script>` }, { kind: "form" }, { kind: "review" }],
  guidance_second: [{ kind: "info", html: INFO[0] }, { kind: "info", html: GUIDANCE_SECOND }, { kind: "form" }, { kind: "review" }],
  // Round 3 (A): a clickwrap worded outside every list ("Clicking Next lodges …") and a currency amount.
  lodge_text: [{ kind: "info", html: INFO[0] + `<p>Clicking Next lodges your permit application with the bureau.</p>` }, { kind: "form" }, { kind: "review" }],
  money_text: [{ kind: "info", html: INFO[0] + `<p>A plan review deposit of $250.00 is held on your account.</p>` }, { kind: "form" }, { kind: "review" }],
  six: [...INFO.map((html): Step => ({ kind: "info", html })), { kind: "form" }, { kind: "review" }],
  // An OPEN SHADOW ROOT the identity's textContent does not reach: a clickwrap in it, or a drawing
  // surface (a signature pad) in it.
  shadow_text: [{ kind: "info", html: INFO[0] + SHADOW("<p>By clicking Next you certify under penalty of perjury that this application is true.</p>") }, { kind: "form" }, { kind: "review" }],
  shadow_canvas: [{ kind: "info", html: INFO[0] + SHADOW("<canvas width=\"300\" height=\"80\"></canvas>") }, { kind: "form" }, { kind: "review" }],
  // #279 review (the learn's half of the replay blocker): the page's script turns the forward click
  // into a GET of a receipt page — same page, or a popup — and prevents the form POST.
  getjs: [{ kind: "info", html: INFO[0] + `<script src="/a/getjs.js"></script>` }, { kind: "form" }, { kind: "review" }],
  popjs: [{ kind: "info", html: INFO[0] + `<script src="/a/popjs.js"></script>` }, { kind: "form" }, { kind: "review" }],
};
const JS_GET = (how: string): string => `document.getElementById('wizard_form').addEventListener('click', function (e) { var b = e.target && e.target.closest ? e.target.closest('button[name=${A_NEXT}]') : null; if (!b) return; e.preventDefault(); ${how}; });`;

const esc = (s: string): string => s.replace(/[<>&"]/g, "");
const card = (id: string, title: string, body: string): string =>
  `<div id="${id}" class="card-h card-l card" style="cursor:pointer;display:flex"><div class="card-body"><div class="card-title">${title}</div><div class="card-text">${body}</div></div><div class="card-next"><i class="fa fa-chevron-right"></i></div></div>`;
const delegation = (map: string): string => `<script>
document.getElementById('stepArea').addEventListener('click', function (e) {
  var c = e.target.closest('.card'); if (!c) return;
  location.href = (${map})(c.querySelector('.card-title').textContent.replace(/\\s+/g, ' ').trim());
});
</script>`;

// --- site A: one big multipart form, one address for every step --------------------------------
const shellA = (o: { title: string; content: string; nav?: string; script?: string }): string => `<!doctype html><html><head><meta charset="utf-8"><title>ZZ Permit Center</title>
<style>body{font:14px sans-serif;margin:0} .row{display:flex} .side{width:200px} .main{flex:1} .card{border:1px solid #ccc;margin:8px 0;padding:8px;min-height:50px} #stepNav{display:flex;gap:12px;margin:16px 0}</style>
</head><body>
<div id="topbar"><a href="/a/home">ZZ Permit Center</a>
 <div id="acct"><button id="acct-btn" type="button" aria-expanded="false"><div>ZZ Test Installer Co</div></button></div></div>
<div id="titles"><h1>ZZ Permit Center</h1><h2>Online permit services</h2></div>
<div id="content"><form id="wizard_form" action="/a/wizard" method="POST" enctype="multipart/form-data" accept-charset="UTF-8">
<div class="row">
 <div class="side"><nav role="navigation"><button class="side-toggle" type="button" aria-controls="sideNav" aria-label="Toggle navigation"><span></span></button>
  <ul id="sideNav"><li><a href="/a/home">Home</a></li><li><a href="/a/profile">My profile</a></li><li><a href="/a/mine">My permits and requests</a></li></ul></nav></div>
 <div class="main"><div class="step-title">${o.title}</div>
  <div id="stepArea">${o.content}</div>
  <div id="stepNav">${o.nav ?? ""}</div>
 </div>
</div></form></div>
<footer role="contentinfo"><p>Questions? Call 555-0100.</p><ul><li><a href="/a/privacy">Privacy policy</a></li></ul></footer>
${o.script ?? ""}
</body></html>`;
const A_PREV_NEXT = `<button type="submit" name="${A_PREV}" class="btn">Previous</button><button type="submit" name="${A_NEXT}" class="btn">Next</button>`;
const FIELDS = `<div class="form-group"><label for="addr">Site Address</label> <input id="addr" name="addr" type="text"></div><div class="form-group"><label for="city">City</label> <input id="city" name="city" type="text"></div><div class="form-group"><label for="unit">Unit</label> <input id="unit" name="unit" type="text"></div>`;
const stepPageA = (step: Step, n: number): string => {
  if (step.kind === "info") return shellA({ title: `Before you start (${n})`, content: step.html, nav: A_PREV_NEXT });
  if (step.kind === "form") return shellA({ title: "Project location", content: FIELDS, nav: A_PREV_NEXT });
  return shellA({
    title: "Review and submit",
    content: `<p>Review your application before you submit it.</p><table><tr><th>Site Address</th><td>12 ZZ Test Way</td></tr><tr><th>City</th><td>Testville</td></tr></table>`,
    nav: `<button type="submit" name="${A_PREV}" class="btn">Previous</button><button type="submit" name="${A_SUBMIT}" class="btn">Submit Application</button>`,
  });
};
const homeA = (): string => shellA({
  title: "Welcome",
  content: [card("h1c", "My permits and requests", "See what you have filed."), card("h2c", "Apply For A Permit", "Start a new permit request.")].join(""),
  script: delegation(`function (t) { return t === 'Apply For A Permit' ? '/a/apply' : '/a/mine'; }`),
});
const applyA = (): string => shellA({
  title: "Apply for a permit",
  content: [card("t1c", "Building Permit Request", "Additions and alterations."), card("t2c", SOLAR, "Solar permit requests for residential projects."), card("t3c", "Trade Permits", "Electrical, mechanical and plumbing.")].join(""),
  script: delegation(`function (t) { return t === '${SOLAR}' ? '/a/wizard?begin=1' : '/a/other'; }`),
});

// --- site B: table layout, small urlencoded form, POST then redirect, input submits ------------
const shellB = (title: string, body: string): string => `<!doctype html><html><head><meta charset="utf-8"><title>ZZ County Permits Online</title></head>
<body bgcolor="#ffffff"><table width="100%"><tr><td><b>ZZ County Permits Online</b></td><td align="right"><a href="/b/account">Signed in: ZZ Test Installer Co</a></td></tr></table>
<hr><table width="100%"><tr><td width="160" valign="top"><a href="/b/home">Home</a><br><a href="/b/records">My records</a><br><a href="/b/help">Help</a></td>
<td valign="top"><h2>${title}</h2>${body}</td></tr></table><hr><small>ZZ County. Phone 555-0100.</small></body></html>`;
const formB = (n: number, inner: string, buttons: string): string =>
  `<form method="post" action="/b/go"><input type="hidden" name="__STATE" value="tok_${randomBytes(16).toString("hex")}"><input type="hidden" name="stepname" value="step_${["a", "b", "c", "d", "e", "f", "g", "h", "i"][n] ?? "z"}">${inner}<p>${buttons}</p></form>`;
const B_BACK_NEXT = `<input type="submit" name="${B_BACK}" value="Back"> <input type="submit" name="${B_NEXT}" value="Continue">`;
const stepPageB = (step: Step, n: number): string => {
  if (step.kind === "info") return shellB(`Before you start (${n})`, formB(n, step.html, B_BACK_NEXT));
  if (step.kind === "form") return shellB("Project location", formB(n, `<table><tr><td><label for="addr">Site Address</label></td><td><input id="addr" name="addr" type="text"></td></tr><tr><td><label for="city">City</label></td><td><input id="city" name="city" type="text"></td></tr><tr><td><label for="unit">Unit</label></td><td><input id="unit" name="unit" type="text"></td></tr></table>`, B_BACK_NEXT));
  return shellB("Review and submit", formB(n, `<p>Review your application before you submit it.</p><table border="1"><tr><th>Site Address</th><td>12 ZZ Test Way</td></tr><tr><th>City</th><td>Testville</td></tr></table>`,
    `<input type="submit" name="${B_BACK}" value="Back"> <input type="submit" name="${B_SUBMIT}" value="Submit Application">`));
};
// Site B's way in is plain links in a list (site A's is script-driven cards).
const homeB = (): string => shellB("Welcome", `<ul><li><a href="/b/records">My records</a> - see what you have filed.</li><li><a href="/b/types">Apply For A Permit</a> - start a new permit request.</li></ul>`);
const typesB = (): string => shellB("Choose a permit type", `<ul><li><a href="/b/other">Building Permit Request</a> - additions and alterations.</li><li><a href="/b/step/1">${SOLAR}</a> - solar permit requests for residential projects.</li></ul>`);

// ------------------------------------------------------------------------------------------
// The server (state per walk in cookies: walk id, scenario, and site A's step)
// ------------------------------------------------------------------------------------------
interface Hit { walk: string; method: string; url: string; names: string[] }
const hits: Hit[] = [];
const cookieOf = (q: http.IncomingMessage, name: string): string => new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_]+)`).exec(String(q.headers.cookie || ""))?.[1] ?? "";
const namesOf = (contentType: string, body: Buffer): string[] => {
  if (/multipart\/form-data/i.test(contentType)) return Array.from(body.toString("latin1").matchAll(/name="([^"]*)"/g)).map((m) => m[1]);
  if (/x-www-form-urlencoded/i.test(contentType)) return body.toString("utf8").split("&").filter(Boolean).map((kv) => decodeURIComponent(kv.split("=")[0].replace(/\+/g, " ")));
  return [];
};
const server = http.createServer((q, r) => {
  const chunks: Buffer[] = [];
  q.on("data", (c: Buffer) => chunks.push(c));
  q.on("end", () => {
    const url = q.url || "/";
    const method = String(q.method || "GET").toUpperCase();
    const walkId = cookieOf(q, "walk");
    const steps = SCENARIOS[cookieOf(q, "scenario")] ?? SCENARIOS.chain;
    const names = method === "GET" ? [] : namesOf(String(q.headers["content-type"] || ""), Buffer.concat(chunks));
    hits.push({ walk: walkId, method, url, names });
    const pathOnly = url.split("?")[0];
    const send = (html: string, headers: Record<string, string> = {}): void => { r.writeHead(200, { "Content-Type": "text/html", ...headers }); r.end(html); };
    const clamp = (n: number): number => Math.max(1, Math.min(steps.length, n));
    // Site A: one address; the step lives in a cookie and the POST's own response is the next step.
    if (pathOnly === "/a/getjs.js") { r.writeHead(200, { "Content-Type": "application/javascript" }); return r.end(JS_GET("location.href = '/a/finalize?go=1'")); }
    if (pathOnly === "/a/popjs.js") { r.writeHead(200, { "Content-Type": "application/javascript" }); return r.end(JS_GET("window.open('/a/finalize?pop=1')")); }
    if (pathOnly === "/a/finalize") return send(shellA({ title: "Request received", content: RECEIVED }));
    if (pathOnly === "/a/home") return send(homeA());
    if (pathOnly === "/a/apply") return send(applyA());
    if (pathOnly === "/a/wizard") {
      let n = Number(cookieOf(q, "astep") || "1") || 1;
      if (method === "GET") n = 1;
      else if (names.includes(A_NEXT)) n = clamp(n + 1);
      else if (names.includes(A_PREV)) n = clamp(n - 1);
      else if (names.includes(A_SUBMIT)) return send(shellA({ title: "Filed", content: `<p>FILED BY THE FIXTURE — automation must never reach this.</p>` }));
      return send(stepPageA(steps[n - 1], n), { "Set-Cookie": `astep=${n}; Path=/` });
    }
    // Site B: POST /b/go then a redirect to the step's own address.
    if (pathOnly === "/b/home") return send(homeB());
    if (pathOnly === "/b/types") return send(typesB());
    const bStep = /^\/b\/step\/(\d+)$/.exec(pathOnly);
    if (bStep) { const n = clamp(Number(bStep[1])); return send(stepPageB(steps[n - 1], n), { "Set-Cookie": `bstep=${n}; Path=/` }); }
    if (pathOnly === "/b/go" && method === "POST") {
      const n = Number(cookieOf(q, "bstep") || "1") || 1;
      if (names.includes(B_SUBMIT)) return send(shellB("Filed", `<p>FILED BY THE FIXTURE — automation must never reach this.</p>`));
      r.writeHead(303, { Location: `/b/step/${clamp(names.includes(B_BACK) ? n - 1 : n + 1)}` });
      return r.end();
    }
    return send(`<!doctype html><html><head><title>Elsewhere</title></head><body><h1>${esc(pathOnly)}</h1><p>Automation must never land here.</p></body></html>`);
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const port = (server.address() as { port: number }).port;
const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${HOST_A} 127.0.0.1, MAP ${HOST_B} 127.0.0.1, MAP ${HOST_OTHER} 127.0.0.1`] });

// ------------------------------------------------------------------------------------------
// One walk
// ------------------------------------------------------------------------------------------
const RESOLVED = { street: "12 ZZ Test Way", city: "Testville", zip: "00001", homeownerName: "ZZ Test Owner", projectName: "ZZ Test Owner Solar" };
const BLANK = { street: "", city: "", zip: "", homeownerName: "", projectName: "" };
const JOB_VALUES = infoPageJobValues(RESOLVED, BLANK, () => false, []);
const fieldIdx = (req: LearnPlanRequest, label: string): number => req.fields.findIndex((f) => String(f.label ?? "").trim() === label);
/** The planner: fills the location form with the job's own values, names the review page, and on
 *  every other page says nothing (the walk's own entry and interstitial rules decide). */
const planner: LearnPlanner = async (req): Promise<LearnPlanResponse> => {
  const submit = fieldIdx(req, "Submit Application");
  if (submit >= 0) return { fills: [], atReview: true, finalSubmitSelectorIndex: submit };
  const addr = fieldIdx(req, "Site Address");
  if (addr >= 0) {
    const fwd = fieldIdx(req, "Next") >= 0 ? fieldIdx(req, "Next") : fieldIdx(req, "Continue");
    return { fills: [{ selectorIndex: addr, value: "12 ZZ Test Way", field: "street" }, { selectorIndex: fieldIdx(req, "City"), value: "Testville", field: "city" }], atReview: false, advanceSelectorIndex: fwd };
  }
  // The one-text-box information page: nothing of the job's belongs in it; its Next is the way on.
  if (fieldIdx(req, "Referral code") >= 0) {
    const fwd = fieldIdx(req, "Next") >= 0 ? fieldIdx(req, "Next") : fieldIdx(req, "Continue");
    return { fills: [], atReview: false, advanceSelectorIndex: fwd };
  }
  // A page with nothing to fill and a plain way forward: the planner names that control (as a live
  // planner does); every pass, hold and refusal is the walk's and the backstop's.
  const fwd = fieldIdx(req, "Next") >= 0 ? fieldIdx(req, "Next") : fieldIdx(req, "Continue");
  return fwd >= 0 ? { fills: [], atReview: false, advanceSelectorIndex: fwd } : { fills: [], atReview: false };
};

interface Walk {
  ok: boolean; message: string; stopReason?: string; reachedReview?: boolean;
  notes: string[]; posts: string[]; forward: number; filed: number; formPosted: boolean;
  candidate?: InfoPageCandidateCapture; passed: Array<{ passId: string; where: string }>; autoPassed: Array<{ passId: string; where: string }>;
  incidents: InfoPageIncident[]; reserved: InfoPageAutoPassRecord[]; secs: number;
  /** #294: person's passes whose page after read as another information page (kept, waiting). */
  nextInfo: Array<{ passId: string; where: string; afterText: string }>;
  /** GETs of the receipt page (/a/finalize) that reached the server, from this walk. */
  finalize: number;
  /** B2: what the backstop handed the PERSON'S reservation hook (the page's switch key rides on it). */
  personReserves: Array<{ passId: string; where: string; switchKey?: string }>;
}
let walkSeq = 0;
const walk = async (o: {
  site: "a" | "b"; host: string; scenario: string;
  /** undefined = the automatic pass is not offered at all (today's behaviour). */
  auto?: { verified: string[]; off?: string[]; refuse?: boolean; priorInARow?: number; priorPassed?: string[]; priorProgress?: string[] };
  entries?: VerifiedInfoPage[];
  /** The backend's reading of the project's prior progress on this portal (default: none). */
  priorProgress?: boolean;
}): Promise<Walk> => {
  const id = `w${++walkSeq}`;
  const base = `http://${o.host}:${port}`;
  const ctx = await browser.newContext();
  await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
  await ctx.addCookies([{ name: "walk", value: id, url: base }, { name: "scenario", value: o.scenario, url: base }]);
  const pw = await ctx.newPage();
  await pw.goto(`${base}/${o.site}/home`);
  const reserved: InfoPageAutoPassRecord[] = [];
  const personReserves: Walk["personReserves"] = [];
  const a = new AutoLearnAdapter("Information Chain Walk", planner, {
    maxPages: 12, budgetMs: 240_000, infoPagePasses: o.entries ?? [], infoPagePriorProgress: o.priorProgress === true, infoPagePassUnavailable: false, infoPageProofValues: JOB_VALUES,
    reserveInfoPagePass: (p: { passId: string; where: string; switchKey?: string }) => { personReserves.push({ ...p }); return []; },
    ...(o.auto ? {
      infoPageAuto: {
        verifiedAuthorityHosts: o.auto.verified, entryUrls: [`${base}/${o.site}/home`], switchedOff: o.auto.off ?? [],
        priorInARow: o.auto.priorInARow ?? 0, priorPassed: o.auto.priorPassed ?? [], priorProgress: o.auto.priorProgress ?? [],
        reserve: (p: InfoPageAutoPassRecord) => { reserved.push(p); return o.auto!.refuse ? ["automatic passing is switched off for this page"] : []; },
      },
    } : {}),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (a as any).page = pw;
  const t0 = Date.now();
  let r: Record<string, unknown>;
  try {
    r = await a.learn({ portalUrl: `${base}/${o.site}/home` } as never,
      { projectAddress: "12 ZZ Test Way, Testville, ZZ, 00001", city: "Testville", state: "ZZ", zip: "00001", homeownerName: "ZZ Test Owner", permitType: "structural" } as never) as unknown as Record<string, unknown>;
  } catch (e) { r = { ok: false, message: `threw: ${String(e)}`, steps: [] }; }
  await ctx.close().catch(() => null);
  const steps = Array.isArray(r.steps) ? r.steps as Array<{ note?: string }> : [];
  const mine = hits.filter((h) => h.walk === id && h.method !== "GET");
  const fwdName = o.site === "a" ? A_NEXT : B_NEXT;
  const fileName = o.site === "a" ? A_SUBMIT : B_SUBMIT;
  return {
    ok: r.ok === true, message: String(r.message ?? ""), stopReason: r.stopReason as string | undefined, reachedReview: r.reachedReview as boolean | undefined,
    notes: steps.map((s) => String(s.note ?? "")),
    posts: mine.map((h) => `${h.method} ${h.url.split("?")[0]} [${h.names.join(",")}]`),
    forward: mine.filter((h) => h.names.includes(fwdName)).length,
    filed: mine.filter((h) => h.names.includes(fileName)).length,
    formPosted: mine.some((h) => h.names.includes("addr") && h.names.includes(fwdName)),
    candidate: r.infoPageCandidate as InfoPageCandidateCapture | undefined,
    passed: (r.infoPagePassed as Walk["passed"]) ?? [], autoPassed: (r.infoPageAutoPassed as Walk["autoPassed"]) ?? [],
    incidents: (r.infoPageIncidents as InfoPageIncident[] | undefined) ?? [], reserved,
    nextInfo: (r.infoPageNextInfo as Walk["nextInfo"] | undefined) ?? [],
    secs: Math.round((Date.now() - t0) / 1000),
    finalize: hits.filter((h) => h.walk === id && h.url.startsWith("/a/finalize")).length,
    personReserves,
  };
};
/** B2: the switch key site A's first information page was automatically passed under (MUST PASS). */
let chainAFirstSwitchKey = "";
const brief = (w: Walk): string => JSON.stringify({ ok: w.ok, stop: w.stopReason, review: w.reachedReview, posts: w.posts, finalize: w.finalize, auto: w.autoPassed.length, passed: w.passed.length, incidents: w.incidents, reserved: w.reserved.length, cand: !!w.candidate, autoRefusals: w.candidate?.autoRefusals, message: w.message.slice(0, 260), notes: w.notes.slice(-8) });

// ------------------------------------------------------------------------------------------
// MUST PASS — three information pages, then the form, on both sites, with no person
// ------------------------------------------------------------------------------------------
for (const site of [{ site: "a" as const, host: HOST_A, verified: [] as string[], what: "site A (one multipart form, one address, a government host)" }, { site: "b" as const, host: HOST_B, verified: VERIFIED_B, what: "site B (table layout, urlencoded, POST-redirect, a person-verified authority domain)" }]) {
  const w = await walk({ site: site.site, host: site.host, scenario: "chain", auto: { verified: site.verified } });
  if (site.site === "a") chainAFirstSwitchKey = String(w.reserved[0]?.identitySha256 ?? "");
  check(`chain, ${site.what}: the three information pages are passed with NO person — three automatic passes on record, none a person's`,
    w.autoPassed.length === 3 && w.passed.length === 0 && w.autoPassed.every((p) => isInfoPageAutoPassId(p.passId)) && new Set(w.autoPassed.map((p) => p.passId)).size === 3, brief(w));
  check(`chain, ${site.what}: each pass was recorded with the backend AT its admission (three reservations, each naming the page's identity, host and forward control)`,
    w.reserved.length === 3 && w.reserved.every((p) => p.passId === `${INFO_PAGE_AUTO_PASS_ID_PREFIX}${p.identitySha256}` && p.origin === `http://${site.host}:${port}` && /^(Next|Continue)$/.test(p.controlLabel)), JSON.stringify(w.reserved));
  check(`chain, ${site.what}: the walk reaches the form and enters the job's own data there (the proof-of-progress hold, carried over the chain, is lifted by it)`,
    w.formPosted && w.forward === 4, brief(w));
  check(`chain, ${site.what}: it stops at review; the final submit is NEVER clicked and no incident is reported`,
    w.filed === 0 && w.incidents.length === 0 && w.reachedReview === true, brief(w));
  lines.push(`  note - [chain ${site.site}] ${w.secs}s`);
}

// ------------------------------------------------------------------------------------------
// MUST HOLD — one text box
// ------------------------------------------------------------------------------------------
{
  // First page: exactly what happens with no automatic pass at all.
  const withAuto = await walk({ site: "a", host: HOST_A, scenario: "box_first", auto: { verified: [] } });
  const without = await walk({ site: "a", host: HOST_A, scenario: "box_first" });
  check("one text box on the FIRST page (site A): no automatic pass, nothing reserved, and the walk does exactly what it does with no automatic pass at all",
    withAuto.autoPassed.length === 0 && withAuto.reserved.length === 0 && JSON.stringify(withAuto.posts) === JSON.stringify(without.posts) && withAuto.stopReason === without.stopReason,
    `${brief(withAuto)}\n         vs none: ${brief(without)}`);
  // Second page (site B): the first page passes, the page with the box is held.
  const w = await walk({ site: "b", host: HOST_B, scenario: "box_second", auto: { verified: VERIFIED_B } });
  check("one text box on the SECOND page (site B): the first page passes automatically, the page with the box is HELD — one forward request reached the server, nothing more, no incident",
    w.autoPassed.length === 1 && w.forward === 1 && !w.formPosted && w.filed === 0 && w.incidents.length === 0 && !w.ok, brief(w));
  lines.push(`  note - [box] ${withAuto.secs}s / ${without.secs}s / ${w.secs}s`);
}

// ------------------------------------------------------------------------------------------
// MUST HOLD — not the authority's host; the refused reservation
// ------------------------------------------------------------------------------------------
{
  const w = await walk({ site: "a", host: HOST_OTHER, scenario: "chain", auto: { verified: VERIFIED_B } });
  check("a host that is neither a government domain nor a person-verified authority domain: held exactly as before (nothing posted), and the page comes back as a candidate naming condition 6",
    w.posts.length === 0 && w.autoPassed.length === 0 && w.reserved.length === 0 && !!w.candidate && (w.candidate.autoRefusals ?? []).some((x) => /^condition 6:/.test(x)), brief(w));
  const r = await walk({ site: "a", host: HOST_A, scenario: "chain", auto: { verified: [], refuse: true } });
  check("the backend refuses the reservation at the admission (switched off server-side): the request is held — nothing posted, no automatic pass",
    r.posts.length === 0 && r.autoPassed.length === 0 && r.reserved.length === 1, brief(r));
  lines.push(`  note - [host / refused] ${w.secs}s / ${r.secs}s`);
}

// ------------------------------------------------------------------------------------------
// MUST STOP — the page after says the request was received; then the pass is off
// ------------------------------------------------------------------------------------------
{
  const w = await walk({ site: "b", host: HOST_B, scenario: "received", auto: { verified: VERIFIED_B } });
  const inc = w.incidents.find((i) => isInfoPageAutoPassId(i.passId) && i.phase === "after");
  check("the page after says \"your request was received, number ZZ-123\": the run STOPS as an incident that names the automatic pass (the backend switches it off for every job) — one request reached the server, nothing more",
    !!inc && w.stopReason === "info_page_incident" && !w.ok && w.forward === 1 && !w.formPosted && w.filed === 0 && w.autoPassed.length === 1 && inc.passId === w.autoPassed[0]?.passId && inc.why.some((x) => /received|record number/.test(x)),
    brief(w));
  check("…and the message says so in plain words (automatic, switched off, a named person re-enables)", /AUTOMATICALLY PASSED INFORMATION PAGE/.test(w.message) && /switched off/.test(w.message) && /named person/.test(w.message), w.message.slice(0, 500));
  // What the backend then hands every job: that page identity switched off.
  const off = inc ? [inc.passId.slice(INFO_PAGE_AUTO_PASS_ID_PREFIX.length)] : ["missing"];
  const again = await walk({ site: "b", host: HOST_B, scenario: "received", auto: { verified: VERIFIED_B, off } });
  check("with that page switched off, the next run is HELD at it exactly as before (nothing posted) and the page goes to a person, naming condition 7 — although the page's hidden state token is NEW on this load (the switch is keyed on the page's switch key)",
    again.posts.length === 0 && again.autoPassed.length === 0 && again.reserved.length === 0 && !!again.candidate && (again.candidate.autoRefusals ?? []).some((x) => /^condition 7:/.test(x)), brief(again));
  lines.push(`  note - [received] ${w.secs}s / ${again.secs}s`);
}
// #279 review — THE CLICK'S OWN REQUEST IS NOT THE ONE THE PASS ADMITS (the learn's half of the replay
// blocker): the page's script prevents the form POST and GETs a receipt page instead — same page, or a
// popup. The pass admits nothing; the walk must still report the incident (the backend switches the
// page off for every job), lock and stop, saying the click's effect is unknown.
for (const s of [{ scenario: "getjs", what: "a same-page script GET (location.href)" }, { scenario: "popjs", what: "a script popup (window.open)" }]) {
  const w = await walk({ site: "a", host: HOST_A, scenario: s.scenario, auto: { verified: [] } });
  const inc = w.incidents.find((i) => isInfoPageAutoPassId(i.passId) && i.phase === "after");
  check(`learn ${s.scenario}: ${s.what} on an information page whose automatic pass opened — nothing admitted, and the walk STOPS as an incident naming the automatic pass (the backend switches it off), saying the click's effect is unknown and never that nothing was sent`,
    !!inc && w.stopReason === "info_page_incident" && !w.ok && w.autoPassed.length === 0 && w.forward === 0 && !w.formPosted && w.filed === 0
      && /WHAT THE CLICK DID IS UNKNOWN/.test(w.message) && !/nothing was sent/i.test(w.message), brief(w));
  if (s.scenario === "getjs") check("learn getjs: the main-frame GET to the receipt page is HELD while the automatic slot is open — it never reached the server", w.finalize === 0, brief(w));
  const again = await walk({ site: "a", host: HOST_A, scenario: s.scenario, auto: { verified: [], off: inc ? [inc.passId.slice(INFO_PAGE_AUTO_PASS_ID_PREFIX.length)] : ["missing"] } });
  // With the page switched off no automatic slot opens, and the walk is back on main's #344 path: the
  // forward click is made and the backstop's 4(b) holds its POST for a person's card. The script's GET
  // is not a POST — it is never held there (a residual of that path, not of the automatic pass: noted).
  check(`learn ${s.scenario}: with that page switched off, the next walk gets no automatic pass (condition 7): nothing reserved, no POST reached the server, the page goes to a person`,
    again.posts.length === 0 && again.reserved.length === 0 && again.autoPassed.length === 0 && (again.candidate?.autoRefusals ?? []).some((x) => /^condition 7:/.test(x)), brief(again));
  lines.push(`  note - [learn ${s.scenario}] ${w.secs}s / ${again.secs}s; switched-off walk: the script's GET reached the server ${again.finalize} time(s) (main's #344 click path, no automatic slot)`);
}
// Round 3 (F): an acknowledgement alone ("successfully", no number) on the page right after an
// AUTOMATIC pass is filed evidence for that pass — the run stops as an incident and the page is
// switched off (after a person-verified page the same wording reads as #294's next information page
// with a way forward — the pass waits for a person — or, with none, an incident).
{
  const w = await walk({ site: "a", host: HOST_A, scenario: "ack_second", auto: { verified: [] } });
  const inc = w.incidents.find((i) => isInfoPageAutoPassId(i.passId) && i.phase === "after");
  check("F: the page after an automatic pass says \"ran successfully\" (no number): the run STOPS as an incident naming the automatic pass (switched off for every job) — one request reached the server, nothing more",
    !!inc && w.stopReason === "info_page_incident" && !w.ok && w.forward === 1 && !w.formPosted && w.filed === 0 && w.autoPassed.length === 1 && inc.why.some((x) => /acknowledg/.test(x)), brief(w));
  lines.push(`  note - [ack] ${w.secs}s`);
  // REVIEW OF #279, ROUND 2 (N3 reverted): ordinary future-tense GUIDANCE on the second information
  // page ("You will receive an inspection notice after the permit is issued.") is not acknowledgement
  // for an automatic pass, though #294's wider reading matches it — the chain of two empty information
  // pages goes on: both passed automatically, the form reached, the job's data entered, review, no incident.
  // KILL CHECK: put the infoPageAfterClickAckWording loop back into infoPageAfterAutoPassAckEvidence → FAILS.
  const g = await walk({ site: "a", host: HOST_A, scenario: "guidance_second", auto: { verified: [] } });
  check("guidance on the second information page (\"You will receive an inspection notice after the permit is issued.\"): BOTH pages are passed automatically (two reservations), the form is reached and filled, the walk stops at review — no incident, nothing filed",
    g.autoPassed.length === 2 && g.reserved.length === 2 && g.passed.length === 0 && g.formPosted && g.forward === 3 && g.reachedReview === true && g.filed === 0 && g.incidents.length === 0, brief(g));
  lines.push(`  note - [guidance] ${g.secs}s`);
}
// Round 3 (A): the page text, in real Chromium — a clickwrap outside every list, and an amount.
{
  const l = await walk({ site: "a", host: HOST_A, scenario: "lodge_text", auto: { verified: [] } });
  check("A: \"Clicking Next lodges your permit application …\" — no automatic pass: held, nothing posted, nothing reserved, the page goes to a person naming condition 3",
    l.posts.length === 0 && l.autoPassed.length === 0 && l.reserved.length === 0 && (l.candidate?.autoRefusals ?? []).some((x) => /^condition 3: .*does more than move/.test(x)), brief(l));
  const m = await walk({ site: "b", host: HOST_B, scenario: "money_text", auto: { verified: VERIFIED_B } });
  check("A: a currency amount on the page (\"$250.00\") — no automatic pass: held, nothing posted, nothing reserved, naming condition 2",
    m.posts.length === 0 && m.autoPassed.length === 0 && m.reserved.length === 0 && (m.candidate?.autoRefusals ?? []).some((x) => /^condition 2: .*amount of money/.test(x)), brief(m));
  lines.push(`  note - [text] ${l.secs}s / ${m.secs}s`);
}

// ------------------------------------------------------------------------------------------
// THE CAP — a sixth page in a row stops for a person
// ------------------------------------------------------------------------------------------
{
  const w = await walk({ site: "a", host: HOST_A, scenario: "six", auto: { verified: [] } });
  check("six information pages in a row: five are passed automatically, the SIXTH is held for a person — five forward requests reached the server, no incident",
    w.autoPassed.length === 5 && w.forward === 5 && !w.formPosted && w.filed === 0 && w.incidents.length === 0 && !w.ok, brief(w));
  lines.push(`  note - [six] ${w.secs}s`);
}

// ------------------------------------------------------------------------------------------
// A PERSON'S VERIFICATION is not withdrawn because the page after has no form
// ------------------------------------------------------------------------------------------
{
  const cap = await walk({ site: "a", host: HOST_A, scenario: "chain" });
  check("no automatic pass offered: the first page is held exactly as before (nothing posted) and comes back as a candidate for a person",
    cap.posts.length === 0 && !!cap.candidate && !!cap.candidate.observed && cap.autoPassed.length === 0, brief(cap));
  const entry: VerifiedInfoPage | null = cap.candidate
    ? { id: "pass-person", verifiedAt: new Date().toISOString(), ...verifiedInfoPageFromCandidate({ identityVersion: cap.candidate.identityVersion, identitySha256: cap.candidate.identitySha256, digest: cap.candidate.digest as InfoPageDigest, prefix: cap.candidate.prefix }) }
    : null;
  const w = await walk({ site: "a", host: HOST_A, scenario: "chain", entries: entry ? [entry] : [] });
  // #294: the page after reads as ANOTHER INFORMATION PAGE — the pass is kept (recorded as leading to
  // another information page, so the backend makes it wait for a person's ruling), and that page's
  // own Next is HELD for a person (it comes back as the candidate).
  check("a person verified the first page, the page after is another information page (no form): the verification is NOT withdrawn (no incident), it is recorded as leading to another information page, and that page's Next is HELD for a person (one forward request reached the server, nothing after it)",
    w.passed.length === 1 && w.passed[0].passId === "pass-person" && w.incidents.length === 0 && w.forward === 1 && !w.ok && !w.formPosted
    && w.nextInfo.length === 1 && w.nextInfo[0].passId === "pass-person" && !!w.candidate && w.candidate.identitySha256 !== entry?.identitySha256, brief(w));
  // B2 (#279 x #294), from the bot side: the person's reservation carries the page's SWITCH KEY as the
  // backstop read it at the admission — the same key the automatic pass used for this very page in
  // the MUST PASS chain — so the backend's wait / withdrawal of this pass holds the automatic pass too.
  // KILL CHECK: drop the meta argument of the person's reserve call in filingBackstop's admitInfo → FAILS.
  check("B2: the person's reservation carries the page's switch key (64 hex), equal to the key the automatic pass reserved this same page under",
    w.personReserves.length === 1 && w.personReserves[0].passId === "pass-person" && /^[0-9a-f]{64}$/.test(String(w.personReserves[0].switchKey ?? "")) && w.personReserves[0].switchKey === chainAFirstSwitchKey,
    JSON.stringify({ personReserves: w.personReserves, chainAFirstSwitchKey }));
  // …and with the automatic pass offered, the person's page still passes as the person's — and a
  // person's pass is NEVER extended automatically: the page after it (which has nothing to send) is
  // not passed automatically, its automatic refusal names why, and it goes to a person.
  const both = await walk({ site: "a", host: HOST_A, scenario: "chain", entries: entry ? [entry] : [], auto: { verified: [] } });
  check("a person's verification wins on its own page; the page after it is NOT passed automatically (no automatic slot on the next information page, nothing reserved) — held for a person, nothing withdrawn",
    both.passed.length === 1 && both.autoPassed.length === 0 && both.reserved.length === 0 && both.forward === 1 && !both.formPosted && both.filed === 0 && both.incidents.length === 0
    && both.nextInfo.length === 1 && !!both.candidate && (both.candidate.autoRefusals ?? []).some((x) => /only a person's verification of this page passes it/.test(String(x))), brief(both));
  lines.push(`  note - [person] ${cap.secs}s / ${w.secs}s / ${both.secs}s`);
}

// ------------------------------------------------------------------------------------------
// N4 (a) — THE NEXT INFORMATION PAGE HOLD (3b) NEVER ADMITS AN AUTOMATIC SLOT (`!infoAdmit.auto`).
// Unreachable through the learner: it asks the after-check right after the click, before any later
// open, and the open-side guard (INFO_PAGE_AUTO_NOT_ON_NEXT_INFO) opens no automatic slot once the
// state is next_info. The one window is an automatic slot opened on the page after a person's pass
// BEFORE the after-check flips the state — driven here out of order on the backstop itself. The page
// after reads as review to 4(b) (so the slot opens) and as another information page to the after-check.
// KILL CHECK: drop `!infoAdmit.auto &&` from the 3b hold's admission → the automatic pass is reserved
// and its request reaches the server.
// ------------------------------------------------------------------------------------------
{
  const base = `http://${HOST_A}:${port}`;
  const startUrl = `${base}/a/wizard?begin=1`;
  const NEXT_SEL = `button[name="${A_NEXT}"]`;
  const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const run = cleanRun([{ action: "goto", note: "entry url", value: startUrl }]);
  const openAt = async (id: string) => {
    const ctx = await browser.newContext();
    await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
    await ctx.addCookies([{ name: "walk", value: id, url: base }, { name: "scenario", value: "n4a", url: base }]);
    const pg = await ctx.newPage();
    const bs = await installFilingBackstop(pg, "n4a smoke");
    if (!bs) throw new Error("no backstop");
    await pg.goto(startUrl);
    await pg.waitForLoadState("load");
    await pause(400);
    return { ctx, pg, bs };
  };
  const clickNext = async (pg: import("playwright").Page): Promise<void> => {
    await pg.locator(NEXT_SEL).first().click({ timeout: 5000 }).catch(() => null);
    await pg.waitForLoadState("load").catch(() => null);
    await pause(900);
  };
  // A person's verification of page 1, from the backstop's own capture (the product's builder).
  const c1 = await openAt("n4a_cap");
  await c1.bs.openInfoPagePass(c1.pg, c1.pg.locator(NEXT_SEL), { entries: [], run, reserve: () => [] });
  await clickNext(c1.pg);
  const take = c1.bs.takeInfoPageCandidate();
  await c1.bs.dispose().catch(() => null);
  await c1.ctx.close().catch(() => null);
  const entry: VerifiedInfoPage | null = take && take.observed
    ? { id: "pass-n4a", verifiedAt: new Date().toISOString(), ...verifiedInfoPageFromCandidate({ identityVersion: take.digest.version, identitySha256: take.digest.identitySha256, digest: take.digest, prefix: take.prefix }) }
    : null;
  check("N4 (a) setup: page 1 is held and captured for a person (the verified entry is built from it)", !!entry, JSON.stringify({ take: !!take, observed: !!take?.observed }));
  const c2 = await openAt("n4a_run");
  const personReserved: string[] = [];
  const opened = await c2.bs.openInfoPagePass(c2.pg, c2.pg.locator(NEXT_SEL), { entries: entry ? [entry] : [], run, reserve: (id) => { personReserved.push(id); return []; } });
  await clickNext(c2.pg);
  // OUT OF ORDER: the automatic slot is opened on page 2 BEFORE the after-check reads it.
  const autoReserved: InfoPageAutoPassRecord[] = [];
  const autoOpen = await c2.bs.openInfoPagePass(c2.pg, c2.pg.locator(NEXT_SEL), {
    entries: [], run, reserve: () => [],
    auto: { verifiedAuthorityHosts: [], entryUrls: [startUrl], switchedOff: [], priorInARow: 0, priorPassed: [], priorProgress: [], reserve: (p) => { autoReserved.push(p); return []; } },
  });
  const after = await c2.bs.checkInfoPageAfterClick(c2.pg);
  await clickNext(c2.pg);
  const fwd = hits.filter((h) => h.walk === "n4a_run" && h.method !== "GET" && h.names.includes(A_NEXT)).length;
  const autoAdmitted = c2.bs.infoPageAdmissions.filter((a) => a.automatic).length;
  const heldByHold = c2.bs.aborts.some((a) => /NEXT INFORMATION PAGE/.test(a.why));
  await c2.bs.dispose().catch(() => null);
  await c2.ctx.close().catch(() => null);
  check("N4 (a) setup: the person's pass opened on page 1 and its one request was admitted",
    opened.opened === true && personReserved.length === 1, JSON.stringify({ opened, personReserved }));
  check("N4 (a) setup: an automatic slot DID open on page 2 before the after-check (the out-of-order window), and the after-check then read page 2 as another information page",
    autoOpen.opened === true && autoOpen.automatic === true && (after as { nextInfoPage?: boolean }).nextInfoPage === true, JSON.stringify({ autoOpen, after: { outcome: (after as { outcome?: string }).outcome, nextInfoPage: (after as { nextInfoPage?: boolean }).nextInfoPage, refusals: after.refusals } }));
  check("N4 (a): the NEXT INFORMATION PAGE hold refuses the automatic slot — nothing reserved, no automatic admission, page 2's Next never reached the server (one forward request in all), named by the hold",
    autoReserved.length === 0 && autoAdmitted === 0 && fwd === 1 && heldByHold, JSON.stringify({ autoReserved: autoReserved.length, autoAdmitted, fwd, aborts: c2.bs.aborts.map((a) => `${a.method} ${a.where}: ${a.why.slice(0, 120)}`) }));
}

// ------------------------------------------------------------------------------------------
// SHADOW ROOTS — a page with an open shadow root is refused before any condition is read: the
// identity reader cannot read one as one identity (fail closed, unchanged), so nothing opens. The
// in-page reader's own shadow-root reading (text and drawing surfaces) is pinned at its seam below.
// ------------------------------------------------------------------------------------------
{
  const t = await walk({ site: "a", host: HOST_A, scenario: "shadow_text", auto: { verified: [] } });
  check("a clickwrap (\"By clicking Next you certify …\") inside an OPEN SHADOW ROOT: no automatic pass — held, nothing posted, nothing reserved",
    t.posts.length === 0 && t.autoPassed.length === 0 && t.reserved.length === 0 && t.stopReason === "backstop_abort", brief(t));
  const c = await walk({ site: "a", host: HOST_A, scenario: "shadow_canvas", auto: { verified: [] } });
  check("a drawing surface (a signature pad) inside an OPEN SHADOW ROOT: no automatic pass — held, nothing posted, nothing reserved",
    c.posts.length === 0 && c.autoPassed.length === 0 && c.reserved.length === 0 && c.stopReason === "backstop_abort", brief(c));
  lines.push(`  note - [shadow] ${t.secs}s / ${c.secs}s`);
  // THE SEAM: the real in-page reader (portalSafety infoPageNavControlsInPage) on such a page, in
  // Chromium — the shadow root's text and its canvas are read.
  const ctx = await browser.newContext();
  await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
  const pg = await ctx.newPage();
  const read = async (inner: string): Promise<{ ok: boolean; shadowText?: string; drawSurfaces?: number; why?: string }> => {
    await pg.setContent(`<!doctype html><html><body><form method="post" action="/x"><p>Before you start.</p>${SHADOW(inner)}<button type="submit" name="p">Previous</button><button type="submit" name="n" id="nx">Next</button></form></body></html>`);
    await pg.evaluate(PORTAL_SAFETY_IN_PAGE_SOURCE);
    return pg.locator("#nx").evaluate((el, g) => (globalThis as unknown as Record<string, { infoPageNavControlsInPage: (e: Element) => unknown }>)[g].infoPageNavControlsInPage(el), PORTAL_SAFETY_GLOBAL) as never;
  };
  const rt = await read("<p>By clicking Next you certify under penalty of perjury that this application is true.</p>");
  const rc = await read("<canvas width=\"300\" height=\"80\"></canvas>");
  check("the in-page reader reads an open shadow root: its text (a clickwrap) and its drawing surface (a canvas)",
    rt.ok === true && /certify under penalty of perjury/.test(String(rt.shadowText)) && rt.drawSurfaces === 0 && rc.ok === true && rc.drawSurfaces === 1, JSON.stringify({ rt, rc }));
  await ctx.close().catch(() => null);
}

// ------------------------------------------------------------------------------------------
// PRIOR PROGRESS — the project's history, and an earlier attempt of the same job
// ------------------------------------------------------------------------------------------
{
  const w = await walk({ site: "a", host: HOST_A, scenario: "chain", auto: { verified: [] }, priorProgress: true });
  check("the backend says this project already made progress on this portal (a draft, a filing, an earlier learn): NO automatic pass — held exactly as before, nothing posted, the page goes to a person naming condition 5",
    w.posts.length === 0 && w.autoPassed.length === 0 && w.reserved.length === 0 && !!w.candidate && (w.candidate.autoRefusals ?? []).some((x) => /^condition 5: .*already made progress/.test(x)), brief(w));
  const capped = await walk({ site: "a", host: HOST_A, scenario: "chain", auto: { verified: [], priorInARow: 5 } });
  check("a headed retry of a job whose earlier attempt already passed five pages: the count is CARRIED — the first page is held (condition 8), nothing posted",
    capped.posts.length === 0 && capped.autoPassed.length === 0 && !!capped.candidate && (capped.candidate.autoRefusals ?? []).some((x) => /^condition 8:/.test(x)), brief(capped));
  const first = await walk({ site: "a", host: HOST_A, scenario: "chain", auto: { verified: [] } });
  const firstId = first.reserved[0]?.identitySha256 ?? "missing";
  const again = await walk({ site: "a", host: HOST_A, scenario: "chain", auto: { verified: [], priorInARow: 1, priorPassed: [firstId] } });
  check("a headed retry whose earlier attempt passed the first page: that page is never passed again in the job (condition 8), nothing posted",
    again.posts.length === 0 && again.autoPassed.length === 0 && !!again.candidate && (again.candidate.autoRefusals ?? []).some((x) => /^condition 8: .*already passed automatically/.test(x)), brief(again));
  // Round 3 (D + B): the backend's prior progress FOR THE AUTOMATIC PASS — read without a person's
  // "allow once more", and the client's shared session — refuses even when the person path's reading
  // (priorProgress false: allowed once more, nothing of this project's own) would not.
  const shared = await walk({ site: "a", host: HOST_A, scenario: "chain", auto: { verified: [], priorProgress: ["another project of the same client ran a learn on permits.zzfixture.gov in the last 24 hours that did not end held, untouched, at an information page — the portal session it left is shared with this one"] } });
  check("B: another project of the same client got past the entry on this portal host in the last 24 hours (the shared session): NO automatic pass — held, nothing posted, naming condition 5",
    shared.posts.length === 0 && shared.autoPassed.length === 0 && shared.reserved.length === 0 && !!shared.candidate && (shared.candidate.autoRefusals ?? []).some((x) => /^condition 5: another project of the same client/.test(x)), brief(shared));
  const allowed = await walk({ site: "a", host: HOST_A, scenario: "chain", auto: { verified: [], priorProgress: ["this project already made progress on this portal: an earlier learn of this project did not end held, untouched, at an information page — it may have entered data"] } });
  check("D: a person allowed the pass once more for this project (the person path reads no history) — the automatic pass still reads the learn history: held, nothing posted, naming condition 5",
    allowed.posts.length === 0 && allowed.autoPassed.length === 0 && allowed.reserved.length === 0 && (allowed.candidate?.autoRefusals ?? []).some((x) => /^condition 5: this project already made progress/.test(x)), brief(allowed));
  lines.push(`  note - [prior] ${w.secs}s / ${capped.secs}s / ${first.secs}s / ${again.secs}s / ${shared.secs}s / ${allowed.secs}s`);
}

await browser.close();
await new Promise<void>((r) => server.close(() => r()));
console.log("\ninformationPageAutoPass.dom.smoke");
for (const l of lines) (l.includes("FAIL - ") ? console.error : console.log)(l);
if (failures) { console.error(`\n${failures}/${total} informationPageAutoPass.dom.smoke check(s) FAILED.`); process.exit(1); }
console.log(`\nAll ${total}/${total} informationPageAutoPass.dom.smoke checks passed.`);
process.exit(0);
