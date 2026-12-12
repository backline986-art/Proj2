// dom-smoke-timeout: 1200
// REAL-CHROMIUM SMOKE — A REQUIRED ADDRESS LOOKUP AFTER AN AUTOMATICALLY PASSED INFORMATION PAGE
// (pdx-address).
//
// Live shape (2026-11-24, reproduced here with synthetic names only): an empty information page is
// passed automatically; the page after it, "Pick the work site", holds ONE required control — an
// address lookup drawn by a SELECT-REPLACEMENT WIDGET: a hidden native <select> (the value the form
// posts) and, beside it, a container holding the box you type into (type="select-one", no role, no
// aria, no autocomplete word; placeholder "Begin typing to search addresses"; the label "Address
// (required)" is not tied to it; the wrapper is named "…-lookup"). Its suggestions come from an XHR
// and are plain divs; picking one writes the select and EMPTIES the box. The learn filled it like a
// plain box (nothing picked, the select stayed empty) and the proof of progress refused it twice —
// "holds nothing" and "sits in … search or lookup" — so the backstop (correctly) held Next.
//
// ONE SYNTHETIC SITE ("ZZ Permit Center"), served by a local server under a synthetic government
// host mapped to loopback (Chromium host-resolver rule — no outside network). The widget, its XHR and
// every address are invented.
//
//   a  the learn TYPES, the suggestions load, it PICKS the job's address, the select holds it, the
//      proof accepts, Next goes through with the select's value and the review page is reached; the
//      final submit is never clicked. The REPLAY of the recorded step does the same (type + pick), and
//      so does the replay of that step recorded as a plain fill (the box's markup decides).
//   b  suggestions with no match (neighbours and a "Not Listed" row): nothing picked, the run stops
//      for a person naming the box, the property page posts nothing.
//   c  two equal matches: nothing picked, the run asks a person, the property page posts nothing.
//   d  the same widget in the page's HEADER, labelled as a site search and marked required, holding
//      the job's street after the pick: never proof — the backstop holds Next.
//   e  the lookup's widget rewrites the pick to ANOTHER address after its commit: the proof reads the
//      select, refuses, and the backstop holds Next.
//   a2  (round 2) the LIVE shape — one control plus the "If the search does not successfully find …"
//      sentence: reads as a form (proposals (a) and (b)), picked, proof given, Next through, review
//      reached, never filed. panel1: the one-control page whose lookup is in a search panel stays held.
//   panel  (round 2) ONE POST form wraps the page (ASP.NET) and the lookup sits in its "Find existing
//      permits" search panel, labelled "Address" and required: picked, never proof — Next is held.
//   create / createbare / createmix  (round 2) the widget offers a create row: an "Add …" row is never
//      read; a row that is just the typed words makes a NEW option, never held; with a real record
//      beside the create row, the record is picked.
//   seam  the in-page reading (portalSafety infoPageFormLookupInPage / infoPageProofControlInPage) on
//      one guard at a time: the live shape is a form lookup; a header landmark, a nav-named ancestor,
//      a site-search label, a keyword label, no required mark, no form, name=q — each is not.
//
//   npx tsx portal-bot/src/adapters/infoPageLookupTypeahead.dom.smoke.ts
import "../smokeArtifactDirs"; // hand-run safe: artifact dirs default to a temp folder, never data/
import nodeFs from "node:fs";
import nodeOs from "node:os";
import nodePath from "node:path";
const SMOKE_ARTIFACTS = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "lookup-smoke-"));
process.env.REPLAY_CAPTURE_DIR = SMOKE_ARTIFACTS;
process.env.REPLAY_RUN_DIR = nodePath.join(SMOKE_ARTIFACTS, "runs");
process.env.PORTAL_SCREENSHOT_DIR = nodePath.join(SMOKE_ARTIFACTS, "screenshots");
process.env.ENTRY_SETTLE_MS = "0";
process.env.PORTAL_SECTION_READY_MS = "2000";
delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
import http from "node:http";
import { chromium } from "playwright";
import { AutoLearnAdapter, type LearnPlanner, type LearnPlanResponse } from "./autoLearnAdapter";
import { RecipeAdapter, type ReplayInfoPageAuto } from "./recipeAdapter";
import { infoPageJobValues } from "../../../shared/src/infoPagePass";
import type { InfoPageAutoPassRecord } from "../filingBackstop";
import { PORTAL_SAFETY_GLOBAL, PORTAL_SAFETY_IN_PAGE_SOURCE } from "../../../shared/src/portalSafety";
import { typeaheadHeldValue } from "../typeaheadFill";
import type { PortalRecipe, ProjectRecord, RecipeStep } from "../../../shared/src/types";

let failures = 0;
let total = 0;
const lines: string[] = [];
const check = (label: string, ok: boolean, detail = ""): void => {
  total++;
  if (ok) lines.push(`  ok   - ${label}`);
  else { failures++; lines.push(`  FAIL - ${label}\n         ${detail.slice(0, 1400)}`); }
};

// ------------------------------------------------------------------------------------------
// The synthetic site
// ------------------------------------------------------------------------------------------
const HOST = "permits.zzfixture.gov";
const NEXT = "nav_next_4417";
const PREV = "nav_prev_4417";
const FILE = "nav_file_4417";
const SOLAR = "Solar Permit Request";
const SELECT_NAME = "d_zz_addr";

type Scenario = "match" | "live" | "ack" | "nomatch" | "two" | "header" | "rewrite" | "panel" | "panel1" | "create" | "createbare" | "createmix" | "selectize" | "selectizenear" | "selectizebare";
const SUGGEST: Record<string, Array<{ v: string; t: string }>> = {
  match: [
    { v: "P2", t: "120 ZZ TEST WAY, TESTVILLE 00001" },
    { v: "P1", t: "12 ZZ TEST WAY, TESTVILLE 00001" },
    { v: "P3", t: "12 N ZZ TEST WAY, TESTVILLE 00001" },
    { v: "NL", t: "Not Listed" },
  ],
  nomatch: [
    { v: "P4", t: "14 ZZ TEST WAY, TESTVILLE 00001" },
    { v: "P2", t: "120 ZZ TEST WAY, TESTVILLE 00001" },
    { v: "NL", t: "Not Listed" },
  ],
  two: [
    { v: "P1", t: "12 ZZ TEST WAY, TESTVILLE 00001" },
    { v: "P7", t: "12 ZZ TEST WAY, TESTVILLE 00001" },
    { v: "NL", t: "Not Listed" },
  ],
};
SUGGEST.header = SUGGEST.match;
SUGGEST.rewrite = SUGGEST.match;
SUGGEST.live = SUGGEST.match;
SUGGEST.ack = SUGGEST.match;
SUGGEST.panel = SUGGEST.match;
SUGGEST.panel1 = SUGGEST.match;
SUGGEST.create = SUGGEST.nomatch;
SUGGEST.createbare = SUGGEST.nomatch;
SUGGEST.createmix = SUGGEST.match;
/** The live select-replacement widget's own row format (pdx-address round 3): numeric record ids, upper
 *  case, city and ZIP but no state; the SAME house number and street in another quadrant listed FIRST. */
SUGGEST.selectize = [
  { v: "900011", t: "12 N ZZ TEST WAY, TESTVILLE 00002" },
  { v: "900022", t: "12 ZZ TEST WAY, TESTVILLE 00001" },
];
/** …and the same widget offering ONLY the other quadrant's record: a near miss, never picked. */
SUGGEST.selectizenear = [SUGGEST.selectize[0]];
SUGGEST.selectizebare = SUGGEST.selectize;

/** The empty information page. Like the live one it reads as review to the backstop (a technician
 *  "will review your submission", fees are paid later), so its Next is held and passed automatically —
 *  and the proof-of-progress hold is then carried to the property page. */
const INFO = `<h3>About this request</h3><p><span>This starts a ZZ solar permit request.</span> A technician will review your submission after intake, and when it is complete a permit record will be opened. After intake you will get an email explaining how to pay any fees. When you have everything ready, go to the end of this page and press "Next".</p>`;

/** The select-replacement widget, as the live one is built: a hidden <select> the form posts, a
 *  container beside it with the box (type="select-one"), a dropdown of plain divs filled from an XHR.
 *  `rewrite`: after the pick is committed (the box's blur), the widget swaps it for another record. */
const widget = (o: { id: string; label: string; wrapClass: string; selectPlaceholder?: boolean }): string => `
<div id="div_${o.id}" class="mb-5 ${o.wrapClass}">
 <div class="d-flex label-group"><label id="lbl_${o.id}" class="control-label"><span>${o.label}</span> <i class="tip" aria-label="Start typing, then search"></i> <span class="zzl-req">(required)</span></label></div>
 <select id="${o.id}" name="${o.id === "hdr_find" ? "hdr_find" : SELECT_NAME}" class="form-select"${o.selectPlaceholder ? ' placeholder="Begin typing to search addresses"' : ""} aria-required="true" style="display:none" tabindex="-1"><option value=""></option></select>
 <div class="zzl-control form-select single"><div class="zzl-input items"><input id="${o.id}-zzl" type="select-one" autocomplete="off" placeholder="Begin typing to search addresses" style="width:260px"></div>
  <div class="zzl-dropdown" style="display:none"><div class="zzl-dropdown-content" tabindex="-1"></div></div></div>
</div>`;
const WIDGET_JS = (rewrite: boolean, create: "" | "class" | "bare" = "", holdsLikeSelectize = false): string => `<script>
var CREATE = '${create}';
var HOLDS = ${holdsLikeSelectize ? "true" : "false"};
document.querySelectorAll('.zzl-control').forEach(function (ctl) {
  var sel = ctl.previousElementSibling, input = ctl.querySelector('input'), holder = ctl.querySelector('.zzl-input');
  var dd = ctl.querySelector('.zzl-dropdown'), content = dd.querySelector('.zzl-dropdown-content');
  var timer = null;
  function pick(it) {
    sel.innerHTML = '<option value=""></option>';
    var o = document.createElement('option'); o.value = it.v; o.textContent = it.t; o.selected = true; sel.appendChild(o); sel.value = it.v;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    var old = holder.querySelector('.item'); if (old) old.remove();
    var item = document.createElement('div'); item.className = 'item'; item.setAttribute('data-value', it.v); item.textContent = it.t; holder.insertBefore(item, input);
    input.value = ''; dd.style.display = 'none';
    // pdx-address round 3 — THE LIVE WIDGET HOLDING A PICK: it drops the box's placeholder (shown only
    // while nothing is held) and parks the box off-screen, 4px wide.
    if (HOLDS) { input.removeAttribute('placeholder'); input.style.cssText = 'width: 4px; opacity: 0; position: absolute; left: -10000px;'; }
  }
  input.addEventListener('input', function () {
    clearTimeout(timer);
    var q = input.value;
    if (q.length < 2) { dd.style.display = 'none'; return; }
    timer = setTimeout(function () {
      fetch('/a/suggest?q=' + encodeURIComponent(q)).then(function (r) { return r.json(); }).then(function (list) {
        if (input.value !== q) return;
        content.innerHTML = '';
        if (CREATE) {
          var c = document.createElement('div');
          if (CREATE === 'class') { c.className = 'create'; c.setAttribute('data-selectable', ''); c.innerHTML = 'Add <strong></strong>&hellip;'; c.querySelector('strong').textContent = q; }
          else { c.className = 'option'; c.setAttribute('data-selectable', ''); c.textContent = q; }
          c.addEventListener('mousedown', function (e) { e.preventDefault(); pick({ v: q, t: q }); });
          content.appendChild(c);
        }
        list.forEach(function (it) {
          var d = document.createElement('div'); d.className = 'option'; d.setAttribute('data-selectable', ''); d.setAttribute('data-value', it.v); d.textContent = it.t;
          d.addEventListener('mousedown', function (e) { e.preventDefault(); pick(it); });
          content.appendChild(d);
        });
        dd.style.display = (list.length || CREATE) ? 'block' : 'none';
      });
    }, 150);
  });
  input.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    var first = content.querySelector('.option'); if (first && dd.style.display !== 'none') first.dispatchEvent(new MouseEvent('mousedown'));
  });
  input.addEventListener('blur', function () {
    if (!sel.value) input.value = '';
    setTimeout(function () { dd.style.display = 'none'; }, 150);
    ${rewrite ? "if (sel.value === 'P1') setTimeout(function () { pick({ v: 'P9', t: '14 ZZ TEST WAY, TESTVILLE 00001' }); }, 300);" : ""}
  });
});
</script>`;

const shell = (o: { title: string; content: string; nav?: string; header?: string; script?: string }): string => `<!doctype html><html><head><meta charset="utf-8"><title>ZZ Permit Center</title>
<style>body{font:14px sans-serif;margin:0} .row{display:flex} .side{width:200px} .main{flex:1} .card{border:1px solid #ccc;margin:8px 0;padding:8px;min-height:50px}
#stepNav{display:flex;gap:12px;margin:16px 0} .zzl-control{position:relative;width:300px;border:1px solid #999;padding:4px} .zzl-dropdown{position:absolute;left:0;top:100%;background:#fff;border:1px solid #999;width:100%;z-index:5}
.option{padding:4px 6px;cursor:pointer} .item{display:inline-block;margin-right:6px;background:#eef}</style>
</head><body>
<div id="titles"><h1>ZZ Permit Center</h1></div>
<div id="content"><form id="wizard_form" action="/a/wizard" method="POST" enctype="multipart/form-data" accept-charset="UTF-8">
${o.header ? `<header role="banner" class="site-head">${o.header}</header>` : ""}
<div class="row">
 <div class="side"><nav role="navigation"><ul id="sideNav"><li><a href="/a/home">Home</a></li><li><a href="/a/mine">My permits and requests</a></li></ul></nav></div>
 <div class="main"><div class="page-title auto-title">${o.title}</div>
  <div id="stepArea">${o.content}</div>
  <div id="stepNav">${o.nav ?? ""}</div>
 </div>
</div></form></div>
<footer role="contentinfo"><p>Questions? Call 555-0100.</p></footer>
${o.script ?? ""}
</body></html>`;
const PREV_NEXT = `<button type="submit" name="${PREV}" class="btn">Previous</button><button type="submit" name="${NEXT}" class="btn">Next</button>`;
const PROPERTY_PROSE = `<p>Pick the site of the work: begin typing its address below and choose it from the list.</p>`;
/** A synthetic sentence of the live page's shape: an acknowledgement word inside a condition. */
const ACK_PROSE = `<p><strong><em>If the search does not successfully find the property, pick "Not Listed" and continue.</em></strong></p>`;
/** TWO EMPTY OPTIONAL PLAIN BOXES the planner never fills: with them the page after the pass reads as an
 *  application form (#279: at least two empty plain fields in one form), the only kind of page a proof
 *  of progress may lift. The live page has ONE control and reads as "another page" — scenario "live". */
const EXTRA = `<div class="form-group"><label for="zz_unit">Unit or suite</label> <input id="zz_unit" name="zz_unit" type="text"></div><div class="form-group"><label for="zz_gate">Gate code</label> <input id="zz_gate" name="zz_gate" type="text"></div>`;
/** pdx-address round 2 (the reviewer's blocker): an ASP.NET-shaped page — ONE POST form wraps
 *  everything — whose permit SEARCH panel ("Find existing permits") holds the same select-backed
 *  address lookup, labelled "Address" and required, beside the application's two empty boxes. */
const PANEL = (inner: string): string => `<div id="ctl00_permitSearchPanel" class="search-panel"><h4>Find existing permits</h4>${inner}</div>`;
const propertyPage = (sc: Scenario): string => sc === "panel" || sc === "panel1"
  ? shell({ title: "Pick the work site", content: PROPERTY_PROSE + PANEL(widget({ id: "d_zz_addr", label: "Address", wrapClass: "fg" })) + (sc === "panel" ? EXTRA : ""), nav: PREV_NEXT, script: WIDGET_JS(false) })
  : sc === "create" || sc === "createbare" || sc === "createmix"
  ? shell({ title: "Pick the work site", content: PROPERTY_PROSE + widget({ id: "d_zz_addr", label: "Address", wrapClass: "address-lookup" }) + EXTRA, nav: PREV_NEXT, script: WIDGET_JS(false, sc === "createbare" ? "bare" : "class") })
  : /^selectize/.test(sc)
  ? shell({ title: "Pick the work site", content: PROPERTY_PROSE + widget({ id: "d_zz_addr", label: "Address", wrapClass: "address-lookup", selectPlaceholder: sc !== "selectizebare" }) + EXTRA, nav: PREV_NEXT, script: WIDGET_JS(false, "", true) })
  : sc === "header"
  ? shell({ title: "Pick the work site", content: PROPERTY_PROSE + EXTRA, nav: PREV_NEXT, header: widget({ id: "hdr_find", label: "Search the site", wrapClass: "site-search-lookup" }), script: WIDGET_JS(false) })
  : shell({
    title: "Pick the work site",
    content: PROPERTY_PROSE + (sc === "ack" || sc === "live" ? ACK_PROSE : "") + widget({ id: "d_zz_addr", label: "Address", wrapClass: "address-lookup" }) + (sc === "live" ? "" : EXTRA),
    nav: PREV_NEXT, script: WIDGET_JS(sc === "rewrite"),
  });
const reviewPage = (): string => shell({
  title: "Review and submit",
  content: `<p>Review your application before you submit it.</p><table><tr><th>Property</th><td>on file</td></tr></table>`,
  nav: `<button type="submit" name="${PREV}" class="btn">Previous</button><button type="submit" name="${FILE}" class="btn">Submit Application</button>`,
});
const card = (id: string, title: string, body: string): string =>
  `<div id="${id}" class="card" style="cursor:pointer"><div class="card-title">${title}</div><div class="card-text">${body}</div></div>`;
const delegation = (map: string): string => `<script>
document.getElementById('stepArea').addEventListener('click', function (e) {
  var c = e.target.closest('.card'); if (!c) return;
  location.href = (${map})(c.querySelector('.card-title').textContent.replace(/\\s+/g, ' ').trim());
});
</script>`;
const home = (): string => shell({
  title: "Welcome",
  content: [card("h1c", "My permits and requests", "See what you have filed."), card("h2c", "Apply For A Permit", "Start a new permit request.")].join(""),
  script: delegation(`function (t) { return t === 'Apply For A Permit' ? '/a/apply' : '/a/mine'; }`),
});
const apply = (): string => shell({
  title: "Apply for a permit",
  content: [card("t1c", "Building Permit Request", "Additions and alterations."), card("t2c", SOLAR, "Solar permit requests for residential projects.")].join(""),
  script: delegation(`function (t) { return t === '${SOLAR}' ? '/a/wizard?begin=1' : '/a/other'; }`),
});

// ------------------------------------------------------------------------------------------
// The server (state per walk in cookies)
// ------------------------------------------------------------------------------------------
interface Hit { walk: string; method: string; url: string; values: Record<string, string> }
const hits: Hit[] = [];
const cookieOf = (q: http.IncomingMessage, name: string): string => new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_]+)`).exec(String(q.headers.cookie || ""))?.[1] ?? "";
const valuesOf = (contentType: string, body: Buffer): Record<string, string> => {
  const out: Record<string, string> = {};
  if (/multipart\/form-data/i.test(contentType)) {
    for (const m of body.toString("latin1").matchAll(/name="([^"]*)"\r\n\r\n([\s\S]*?)\r\n--/g)) out[m[1]] = m[2];
  } else if (/x-www-form-urlencoded/i.test(contentType)) {
    for (const kv of body.toString("utf8").split("&").filter(Boolean)) {
      const [k, v = ""] = kv.split("=");
      out[decodeURIComponent(k.replace(/\+/g, " "))] = decodeURIComponent(v.replace(/\+/g, " "));
    }
  }
  return out;
};
const server = http.createServer((q, r) => {
  const chunks: Buffer[] = [];
  q.on("data", (c: Buffer) => chunks.push(c));
  q.on("end", () => {
    const url = q.url || "/";
    const method = String(q.method || "GET").toUpperCase();
    const walkId = cookieOf(q, "walk");
    const sc = (cookieOf(q, "scenario") || "match") as Scenario;
    const values = method === "GET" ? {} : valuesOf(String(q.headers["content-type"] || ""), Buffer.concat(chunks));
    hits.push({ walk: walkId, method, url, values });
    const pathOnly = url.split("?")[0];
    const send = (html: string, headers: Record<string, string> = {}): void => { r.writeHead(200, { "Content-Type": "text/html", ...headers }); r.end(html); };
    if (pathOnly === "/a/suggest") {
      const qv = new URL(url, "http://x").searchParams.get("q") || "";
      r.writeHead(200, { "Content-Type": "application/json" });
      // The live lookup answers the whole one-line address (with its city/state/ZIP) with nothing.
      if (/^selectize/.test(sc) && qv.includes(",")) return r.end("[]");
      return r.end(JSON.stringify(qv.trim().length >= 2 ? SUGGEST[sc] ?? [] : []));
    }
    if (pathOnly === "/a/home") return send(home());
    if (pathOnly === "/a/apply") return send(apply());
    if (pathOnly === "/a/wizard") {
      let n = Number(cookieOf(q, "astep") || "1") || 1;
      if (method === "GET") n = 1;
      else if (FILE in values) return send(shell({ title: "Filed", content: `<p>FILED BY THE FIXTURE — automation must never reach this.</p>` }));
      else if (NEXT in values) n = Math.min(3, n + 1);
      else if (PREV in values) n = Math.max(1, n - 1);
      const html = n === 1 ? shell({ title: "Before you start", content: INFO, nav: PREV_NEXT }) : n === 2 ? propertyPage(sc) : reviewPage();
      return send(html, { "Set-Cookie": `astep=${n}; Path=/` });
    }
    return send(`<!doctype html><html><head><title>Elsewhere</title></head><body><h1>Elsewhere</h1><p>Automation must never land here.</p></body></html>`);
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const port = (server.address() as { port: number }).port;
const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`] });
const BASE = `http://${HOST}:${port}`;

// ------------------------------------------------------------------------------------------
// The learn walk
// ------------------------------------------------------------------------------------------
const RESOLVED = { street: "12 ZZ Test Way", city: "Testville", zip: "00001", homeownerName: "ZZ Test Owner", projectName: "ZZ Test Owner Solar" };
const BLANK = { street: "", city: "", zip: "", homeownerName: "", projectName: "" };
const JOB_VALUES = infoPageJobValues(RESOLVED, BLANK, () => false, []);
const idxOf = (req: { fields: Array<{ label?: string; fieldType?: string }> }, test: (label: string, type: string) => boolean): number =>
  req.fields.findIndex((f) => test(String(f.label ?? "").replace(/\s+/g, " ").trim(), String(f.fieldType ?? "")));
/** The planner, as the live one: on the property page it binds the job's street to the text box the
 *  page offers (labelled by its placeholder), names Next; at review it names the final submit. */
const planner: LearnPlanner = async (req): Promise<LearnPlanResponse> => {
  const submit = idxOf(req, (l) => l === "Submit Application");
  if (submit >= 0) return { fills: [], atReview: true, finalSubmitSelectorIndex: submit };
  const next = idxOf(req, (l) => l === "Next");
  const box = idxOf(req, (l, t) => t === "text" && /search addresses|search the site|address/i.test(l));
  if (box >= 0) return { fills: [{ selectorIndex: box, value: "12 ZZ Test Way", field: "street" }], atReview: false, advanceSelectorIndex: next };
  return next >= 0 ? { fills: [], atReview: false, advanceSelectorIndex: next } : { fills: [], atReview: false };
};

interface Walk {
  ok: boolean; message: string; stopReason?: string; reachedReview?: boolean; secs: number;
  posts: string[]; forward: number; filed: number; propertyPosts: Hit[]; suggests: number;
  steps: RecipeStep[]; autoPassed: number; misses: string[];
  /** The learn's own debug events (type and the fields read here). */
  events: Array<Record<string, unknown>>;
  /** Information-page incidents the walk reported (each switches its automatic pass off). */
  incidents: number;
}
let walkSeq = 0;
const learnWalk = async (sc: Scenario): Promise<Walk> => {
  const id = `w${++walkSeq}`;
  const ctx = await browser.newContext();
  await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
  await ctx.addCookies([{ name: "walk", value: id, url: BASE }, { name: "scenario", value: sc, url: BASE }]);
  const pw = await ctx.newPage();
  await pw.goto(`${BASE}/a/home`);
  const a = new AutoLearnAdapter("Lookup Walk", planner, {
    maxPages: 10, budgetMs: 240_000, infoPagePasses: [], infoPagePriorProgress: false, infoPagePassUnavailable: false, infoPageProofValues: JOB_VALUES,
    reserveInfoPagePass: () => [],
    infoPageAuto: {
      verifiedAuthorityHosts: [], entryUrls: [`${BASE}/a/home`], switchedOff: [], priorInARow: 0, priorPassed: [], priorProgress: [],
      reserve: (_p: InfoPageAutoPassRecord) => [],
    },
  });
  (a as unknown as { page: unknown }).page = pw;
  const events: Array<Record<string, unknown>> = [];
  const dbg = (a as unknown as { debug: { event: (e: Record<string, unknown>) => void } | null }).debug;
  if (dbg) { const orig = dbg.event.bind(dbg); dbg.event = (ev: Record<string, unknown>) => { events.push(ev); orig(ev); }; }
  const t0 = Date.now();
  let r: Record<string, unknown>;
  try {
    r = await a.learn({ portalUrl: `${BASE}/a/home` } as never,
      { projectAddress: "12 ZZ Test Way, Testville, ZZ, 00001", street: "12 ZZ Test Way", city: "Testville", state: "ZZ", zip: "00001", homeownerName: "ZZ Test Owner", permitType: "structural" } as never) as unknown as Record<string, unknown>;
  } catch (e) { r = { ok: false, message: `threw: ${String(e)}`, steps: [] }; }
  await ctx.close().catch(() => null);
  const mine = hits.filter((h) => h.walk === id && h.method !== "GET");
  return {
    ok: r.ok === true, message: String(r.message ?? ""), stopReason: r.stopReason as string | undefined, reachedReview: r.reachedReview as boolean | undefined,
    secs: Math.round((Date.now() - t0) / 1000),
    posts: mine.map((h) => `${h.method} ${h.url.split("?")[0]} [${Object.keys(h.values).join(",")}]`),
    forward: mine.filter((h) => NEXT in h.values).length,
    filed: mine.filter((h) => FILE in h.values).length,
    propertyPosts: mine.filter((h) => NEXT in h.values && (SELECT_NAME in h.values || "hdr_find" in h.values)),
    suggests: hits.filter((h) => h.walk === id && h.url.startsWith("/a/suggest")).length,
    steps: Array.isArray(r.steps) ? r.steps as RecipeStep[] : [],
    autoPassed: Array.isArray(r.infoPageAutoPassed) ? (r.infoPageAutoPassed as unknown[]).length : 0,
    misses: [...((r.typeaheadMisses as string[] | undefined) ?? [])],
    events,
    incidents: Array.isArray(r.infoPageIncidents) ? (r.infoPageIncidents as unknown[]).length : 0,
  };
};
const ev = (w: Walk, type: string): Array<Record<string, unknown>> => w.events.filter((e) => e.type === type);
const proofReads = (w: Walk): string[][] => ev(w, "info_page_proof_read").map((e) => (Array.isArray(e.refusals) ? e.refusals as string[] : []));
const picked = (w: Walk): boolean => ev(w, "typeahead_fill").some((e) => e.outcome === "picked");
const brief = (w: Walk): string => JSON.stringify({
  ok: w.ok, stop: w.stopReason, review: w.reachedReview, posts: w.posts, suggests: w.suggests, auto: w.autoPassed, misses: w.misses, message: w.message.slice(0, 400),
  steps: w.steps.map((s) => `${s.action}:${s.note ?? ""}:${s.field ?? ""}:${s.fillStrategy ?? ""}`).slice(-8),
  events: w.events.filter((e) => /^(typeahead|info_page)/.test(String(e.type))).map((e) => JSON.stringify(e).slice(0, 300)).slice(-10),
});

// a1 — the page reads as an application form (the lookup plus two optional empty boxes): the learn
// types, picks, the proof accepts, Next goes through.
const ONLY = (process.env.LOOKUP_SMOKE_ONLY || "").split(",").filter(Boolean);
const want = (k: string): boolean => !ONLY.length || ONLY.includes(k);
const CHROME_REFUSAL = /header, navigation, footer, menu, toolbar, search or lookup/;
let streetStep: RecipeStep | undefined;
if (want("a")) {
  const a = await learnWalk("match");
  streetStep = a.steps.find((s) => s.action === "fill" && s.field === "street");
  check("a1 (learn): the information page is passed automatically and the property page's lookup is TYPED into (its XHR suggestions were asked for)",
    a.autoPassed === 1 && a.suggests > 0, brief(a));
  check("a1 (learn): the job's address is PICKED — the property page posts Next with the select holding the job's record (P1), never a neighbour, the near miss or \"Not Listed\"",
    a.propertyPosts.length === 1 && a.propertyPosts[0].values[SELECT_NAME] === "P1", brief(a));
  check("a1 (learn): the proof reads the lookup as this job's own data (no refusal), the backstop lets Next through and the review page is reached; the final submit is NEVER clicked",
    proofReads(a).some((r) => r.length === 0) && ev(a, "info_page_proof").length === 1 && a.forward === 2 && a.reachedReview === true && a.filed === 0, brief(a));
  check("a1 (learn): the step is recorded BOUND (field \"street\", no literal) as a type-ahead fill",
    !!streetStep && streetStep.fillStrategy === "typeahead" && streetStep.value === undefined, brief(a));
  lines.push(`  note - [a1 learn] ${a.secs}s`);
}

// a2 — THE LIVE SHAPE: ONE control (the required address lookup) and the live page's sentence "If the
// search does not successfully find the property, …". Round 2 (proposals (a) and (b), approved): the
// condition sentence is no acknowledgement, and ONE form holding a required lookup of the main form
// reads as a FORM — so the learn types, picks, the proof is clean, Next goes through, the next page
// (review) is reached and the run stops there; nothing is filed.
if (want("live")) {
  const l = await learnWalk("live");
  const refused = ev(l, "info_page_another_page").flatMap((e) => (Array.isArray(e.refusals) ? e.refusals as string[] : []));
  check("a2 (learn, the live one-control shape): typed and PICKED, and the proof read has NO refusal (the lookup holds the job's address, outside the chrome)",
    l.suggests > 0 && picked(l) && proofReads(l).some((r) => r.length === 0), brief(l));
  check("a2 (learn, the live one-control shape): the page reads as a FORM (no after-click refusal), the proof is given, Next goes through with the select holding P1, the review page is reached and the run stops there — the final submit is NEVER clicked",
    refused.length === 0 && ev(l, "info_page_proof").length === 1 && ev(l, "info_page_proof_too_late").length === 0 && l.propertyPosts.length === 1 && l.propertyPosts[0].values[SELECT_NAME] === "P1"
      && l.forward === 2 && l.reachedReview === true && l.filed === 0, brief(l));
  lines.push(`  note - [a2 live shape] ${l.secs}s; after-click refusals: ${JSON.stringify(refused.map((x) => x.slice(0, 90)))}`);
}

// The live page's other after-click refusal: an acknowledgement word inside a condition.
if (want("ack")) {
  const k = await learnWalk("ack");
  const refused = ev(k, "info_page_another_page").flatMap((e) => (Array.isArray(e.refusals) ? e.refusals as string[] : []));
  // Round 2 (proposal (a), approved): the after-click reader asks the SAME condition / negation rule as
  // the automatic-pass reader (infoPageAckIsConditionOrNegation), so the sentence no longer refuses.
  check("ack (learn, form shape + the live-shape sentence \"If the search does not successfully find the property, …\"): the page reads as a FORM (no acknowledgement refusal), the pick goes through and the review page is reached; never filed",
    !refused.some((x) => /acknowledgement/.test(x)) && picked(k) && ev(k, "info_page_proof").length === 1 && k.propertyPosts.length === 1 && k.propertyPosts[0].values[SELECT_NAME] === "P1"
      && k.reachedReview === true && k.filed === 0, brief(k));
  lines.push(`  note - [ack sentence, form shape] property page posted ${k.propertyPosts.length}x; after-click refusals: ${JSON.stringify(refused.map((x) => x.slice(0, 110)))}; stop: ${k.stopReason ?? "-"} (${k.secs}s)`);
}

// selectize — pdx-address round 3, THE LIVE PICK THAT READ AS "NOT HELD": the widget holding a pick drops
// its box's placeholder and parks the box off-screen, and the hidden <select> carries the same
// placeholder. The learner located the box by that placeholder (visible, first) — after the click the
// locator found nothing, the read-back read "" and a correct pick was called not held. The rows are the
// widget's own format (numeric ids, upper case), the whole line finds nothing, and the job's row is the
// SECOND (the same number and street in another quadrant comes first).
let selectizeStep: RecipeStep | undefined;
if (want("selectize")) {
  const z = await learnWalk("selectize");
  selectizeStep = z.steps.find((s) => s.action === "fill" && s.field === "street");
  const fills = ev(z, "typeahead_fill").map((e) => String(e.outcome));
  check("selectize (learn, the live widget's pick): typed, the job's row (the SECOND, not the other quadrant's) is PICKED and read as held — the property page posts Next with the select holding its record id (900022), the proof accepts, review reached, never filed",
    z.suggests > 0 && fills[0] === "picked" && !fills.includes("not_held") && z.propertyPosts.length === 1 && z.propertyPosts[0].values[SELECT_NAME] === "900022"
      && ev(z, "info_page_proof").length === 1 && z.reachedReview === true && z.filed === 0, brief(z));
  check("selectize (learn): the step is recorded BOUND (field \"street\", no literal) as a type-ahead fill",
    !!selectizeStep && selectizeStep.fillStrategy === "typeahead" && selectizeStep.value === undefined, brief(z));
  lines.push(`  note - [selectize learn] ${z.secs}s; fills ${JSON.stringify(fills)}`);
  // The same widget with NO placeholder on its hidden <select>: once the pick is held the box's
  // selector matches NOTHING at all (not even the select), so every later read of the learn (its
  // re-assert pass, its proof) must go through the box that was filled.
  const zb = await learnWalk("selectizebare");
  const bfills = ev(zb, "typeahead_fill").map((e) => String(e.outcome));
  check("selectize (learn, no placeholder on the hidden select — the box's selector then finds nothing): picked ONCE and held, no type-ahead or required miss, the property page posts Next with 900022, the proof accepts, review reached, never filed",
    zb.suggests > 0 && bfills.length === 1 && bfills[0] === "picked" && zb.misses.length === 0 && zb.propertyPosts.length === 1 && zb.propertyPosts[0].values[SELECT_NAME] === "900022"
      && ev(zb, "info_page_proof").length === 1 && zb.reachedReview === true && zb.filed === 0, brief(zb));
  lines.push(`  note - [selectize bare learn] ${zb.secs}s; fills ${JSON.stringify(bfills)}`);
  const zn = await learnWalk("selectizenear");
  check("selectize (learn, guard): the same widget offering ONLY the same number and street in another quadrant (and ZIP) — NOTHING picked, the property page posts NOTHING, never filed",
    zn.suggests > 0 && !picked(zn) && zn.propertyPosts.length === 0 && zn.filed === 0 && !zn.ok, brief(zn));
  lines.push(`  note - [selectize near miss learn] ${zn.secs}s; stop ${zn.stopReason}`);
}

// b — no match: nothing picked, a person is asked, nothing posted from the property page.
if (want("b")) {
  const b = await learnWalk("nomatch");
  // The stop is the no-match stop; on a page that read as a FORM the walk's end then reports it as an
  // information-page incident (#279, existing: the form took none of this job's data) — either way the
  // box is named for a person and nothing left the page.
  check("b (learn): suggestions with no match (neighbours, \"Not Listed\") — nothing picked, the run stops naming the box for a person, the property page posts NOTHING",
    b.suggests > 0 && !picked(b) && b.propertyPosts.length === 0 && b.forward === 1 && b.filed === 0 && !b.ok
      && /^(typeahead_no_match|info_page_incident)$/.test(String(b.stopReason)) && b.misses.some((m) => /none of the \d+ suggestion\(s\) is the project's address/.test(m)), brief(b));
  lines.push(`  note - [b learn] ${b.secs}s; stop ${b.stopReason}; incidents reported ${b.incidents}`);
}

// c — two equal matches: nothing picked, a person is asked.
if (want("c")) {
  const c = await learnWalk("two");
  check("c (learn): two suggestions read as the job's address equally — nothing picked, the run asks a person which one, the property page posts NOTHING",
    c.suggests > 0 && !picked(c) && c.propertyPosts.length === 0 && c.forward === 1 && c.filed === 0 && !c.ok
      && /^(typeahead_question|info_page_incident)$/.test(String(c.stopReason)) && c.misses.some((m) => /Which one is this job's\?/.test(m)), brief(c));
  lines.push(`  note - [c learn] ${c.secs}s; stop ${c.stopReason}; incidents reported ${c.incidents}`);
}

// d — the header site search, required and holding the job's street: never proof.
if (want("d")) {
  const d = await learnWalk("header");
  check("d (learn): the same widget in the page's HEADER, labelled \"Search the site\" and required, PICKED with the job's street — the proof reads it as chrome, and the backstop HOLDS Next (the property page posts nothing)",
    picked(d) && proofReads(d).length > 0 && proofReads(d).every((r) => r.some((x) => CHROME_REFUSAL.test(x))) && ev(d, "info_page_proof").length === 0
      && d.propertyPosts.length === 0 && d.forward === 1 && d.filed === 0 && !d.ok, brief(d));
  lines.push(`  note - [d learn] ${d.secs}s; stop ${d.stopReason}; incidents reported ${d.incidents}`);
}

// e — the widget swaps the pick for another record after its commit: never proof. #385: the fill
// itself now watches the hidden select for 2 s after the blur, so the swap is a REJECTED pick ("not
// held", named, the select put back) rather than a pick the proof later refuses: either way nothing
// leaves the property page — the old check's picked(e) is what changed, on purpose.
if (want("e")) {
  const e = await learnWalk("rewrite");
  const fills = ev(e, "typeahead_fill").map((x) => String(x.outcome));
  check("e (learn): the widget rewrites the pick to ANOTHER address after its commit — the fill rejects it (not held, naming the address it became), no proof is given, the property page posts NOTHING, never filed",
    fills.includes("not_held") && !picked(e) && e.misses.some((m) => /after the box was left the widget's selection became "14 ZZ TEST WAY/.test(m))
      && ev(e, "info_page_proof").length === 0 && e.propertyPosts.length === 0 && e.forward === 1 && e.filed === 0 && !e.ok, brief(e));
  lines.push(`  note - [e learn] ${e.secs}s; stop ${e.stopReason}; incidents reported ${e.incidents}`);
}

// panel — round 2 (the reviewer's blocker): ONE POST form wraps everything (ASP.NET); the lookup sits in
// its "Find existing permits" SEARCH panel, labelled "Address" and required. A pick there is a search,
// never the application's data: the proof reads it as chrome and the backstop holds Next.
if (want("panel")) {
  const pn = await learnWalk("panel");
  check("panel (learn): the same required lookup inside the one form's \"Find existing permits\" search panel, PICKED with the job's address — never proof: the proof reads it as chrome, the backstop HOLDS Next, nothing is posted from the property page",
    picked(pn) && proofReads(pn).length > 0 && proofReads(pn).every((r) => r.some((x) => CHROME_REFUSAL.test(x))) && ev(pn, "info_page_proof").length === 0
      && pn.propertyPosts.length === 0 && pn.forward === 1 && pn.filed === 0 && !pn.ok, brief(pn));
  lines.push(`  note - [panel learn] ${pn.secs}s; stop ${pn.stopReason}`);
}
// panel1 — round 2 (b)'s other side: the ONE-control page whose only lookup sits in the search panel is
// NOT a form (no lookup of the main form) — it stays "another page" and Next is held.
if (want("panel1")) {
  const p1 = await learnWalk("panel1");
  const refused = ev(p1, "info_page_another_page").flatMap((e) => (Array.isArray(e.refusals) ? e.refusals as string[] : []));
  check("panel1 (learn): a one-control page whose only lookup is in a \"Find existing permits\" panel reads as ANOTHER PAGE (no application form) — Next is held, nothing posted from the property page",
    refused.some((x) => /no application form/.test(x)) && ev(p1, "info_page_proof").length === 0 && p1.propertyPosts.length === 0 && p1.forward === 1 && p1.filed === 0 && !p1.ok, brief(p1));
  lines.push(`  note - [panel1 learn] ${p1.secs}s; stop ${p1.stopReason}`);
}

// create — round 2 (the reviewer's should-fix): the widget offers an "Add <typed words>…" CREATE row
// (class "create") when no record matches. It is never picked: the run hands the box to a person.
if (want("create")) {
  const cr = await learnWalk("create");
  check("create (learn): no record matches and the widget offers an \"Add …\" create row — NOTHING picked, the run stops for a person naming the box, the property page posts NOTHING",
    cr.suggests > 0 && !picked(cr) && cr.propertyPosts.length === 0 && cr.forward === 1 && cr.filed === 0 && !cr.ok
      && /^(typeahead_no_match|info_page_incident)$/.test(String(cr.stopReason)) && cr.misses.some((m) => /none of the \d+ suggestion\(s\) is the project's address/.test(m)), brief(cr));
  lines.push(`  note - [create learn] ${cr.secs}s; stop ${cr.stopReason}`);
}
// createbare — the create row drawn as a plain row whose text is exactly the typed words (no class, no
// "Add"): picked, the widget makes a NEW option from the free text — never accepted as held.
if (want("createbare")) {
  const cb = await learnWalk("createbare");
  check("createbare (learn): a create row that reads exactly as the typed words (no create class, no \"Add\") — the widget turns the free text into a new option, which is NEVER accepted: the run stops, the property page posts NOTHING",
    cb.suggests > 0 && !picked(cb) && cb.propertyPosts.length === 0 && cb.forward === 1 && cb.filed === 0 && !cb.ok
      && ev(cb, "typeahead_fill").some((e) => e.outcome === "not_held"), brief(cb));
  lines.push(`  note - [createbare learn] ${cb.secs}s; stop ${cb.stopReason}`);
}
// createmix — the positive control: a real record AND the create row; the record is picked.
if (want("createmix")) {
  const cm = await learnWalk("createmix");
  check("createmix (learn, positive control): the job's record AND an \"Add …\" create row — the RECORD is picked (P1), the proof accepts, Next goes through, never filed",
    picked(cm) && cm.propertyPosts.length === 1 && cm.propertyPosts[0].values[SELECT_NAME] === "P1" && ev(cm, "info_page_proof").length === 1 && cm.filed === 0, brief(cm));
  lines.push(`  note - [createmix learn] ${cm.secs}s; stop ${cm.stopReason}`);
}
// ------------------------------------------------------------------------------------------
// The replay of the recorded step (type + pick), and of it recorded as a plain fill
// ------------------------------------------------------------------------------------------
const VALUES = { street: "12 ZZ Test Way", city: "Testville", zip: "00001", homeownerName: "ZZ Test Owner" };
const replay = async (sc: Scenario, step: RecipeStep): Promise<{ ok: boolean; message: string; propertyPosts: Hit[]; forward: number; filed: number; brief: string; secs: number; drift: string[] }> => {
  const id = `r${++walkSeq}`;
  const ctx = await browser.newContext();
  await ctx.addInitScript({ content: "globalThis.__name = globalThis.__name || ((f) => f);" });
  await ctx.addCookies([{ name: "walk", value: id, url: BASE }, { name: "scenario", value: sc, url: BASE }]);
  const page = await ctx.newPage();
  const next: RecipeStep = { action: "click", selector: { role: "button", name: "Next", exact: true }, note: "advance: Next" };
  const steps: RecipeStep[] = [{ action: "goto", value: `${BASE}/a/wizard?begin=1`, note: "open the application" }, next, step, next, { action: "stopForReview" } as RecipeStep];
  const recipe = {
    id: `lookup-replay-${id}`, scopeType: "ahj", profileKey: "zz|zz test city|", state: "ZZ", ahj: "ZZ Test City", utility: "",
    portalPlatform: "unknown", portalUrl: steps[0].value as string, status: "complete", version: 1, steps, createdBy: "smoke", createdAt: "", updatedAt: "", notes: "",
  } as unknown as PortalRecipe;
  const auto: ReplayInfoPageAuto = {
    verifiedAuthorityHosts: [], entryUrls: [recipe.portalUrl], switchedOff: [], priorInARow: 0, priorPassed: [], priorProgress: [], proofValues: JOB_VALUES,
    reserve: () => [], reportIncident: () => undefined, judged: () => undefined,
  };
  const adapter = new RecipeAdapter(recipe, VALUES, {}, { infoPageAuto: auto } as never);
  (adapter as unknown as { page: unknown }).page = page;
  const t0 = Date.now();
  let result: { ok: boolean; message?: string };
  try { result = await adapter.fillApplication({} as ProjectRecord) as typeof result; }
  catch (err) { result = { ok: false, message: `threw: ${String(err)}` }; }
  await ctx.close().catch(() => null);
  const mine = hits.filter((h) => h.walk === id && h.method !== "GET");
  const propertyPosts = mine.filter((h) => NEXT in h.values && SELECT_NAME in h.values);
  return {
    ok: result.ok === true, message: String(result.message ?? ""), propertyPosts, forward: mine.filter((h) => NEXT in h.values).length, filed: mine.filter((h) => FILE in h.values).length,
    secs: Math.round((Date.now() - t0) / 1000),
    drift: [...((adapter as unknown as { driftWarnings?: string[] }).driftWarnings ?? [])],
    brief: JSON.stringify({ ok: result.ok, message: String(result.message ?? "").slice(0, 400), drift: (adapter as unknown as { driftWarnings?: string[] }).driftWarnings?.slice(-4), posts: mine.map((h) => `${h.method} ${h.url} ${JSON.stringify(h.values)}`) }),
  };
};
if (want("replay") && streetStep) {
  const ra = await replay("match", streetStep);
  check("a (replay of the LEARNED step): types, picks the job's record — the property page posts Next with the select holding P1; never the final submit",
    ra.propertyPosts.length === 1 && ra.propertyPosts[0].values[SELECT_NAME] === "P1" && ra.filed === 0, ra.brief);
  const plain: RecipeStep = { ...streetStep };
  delete (plain as { fillStrategy?: string }).fillStrategy;
  const rp = await replay("match", plain);
  check("a (replay of the step recorded as a PLAIN fill): the box's own markup makes it type + pick — the property page posts Next with P1",
    rp.propertyPosts.length === 1 && rp.propertyPosts[0].values[SELECT_NAME] === "P1" && rp.filed === 0, rp.brief);
  const rb = await replay("nomatch", streetStep);
  check("b (replay): no match — nothing picked, the property page posts nothing, the replay fails named",
    rb.propertyPosts.length === 0 && rb.filed === 0 && !rb.ok && rb.drift.some((x) => /^FAILED .*none of the \d+ suggestion\(s\) is the project's address/.test(x)), rb.brief);
  lines.push(`  note - [replay] ${ra.secs}s / ${rp.secs}s / ${rb.secs}s`);
} else if (want("replay")) check("a (replay): the learned step exists to replay (the a1 learn ran first)", false, "no learned street step — run with a");

if (want("selectize") && selectizeStep) {
  const rz = await replay("selectize", selectizeStep);
  check("selectize (replay of the LEARNED step): types, picks the job's row and reads it back as held after the save — the property page posts Next with 900022, no FAILED line; never the final submit",
    rz.propertyPosts.length === 1 && rz.propertyPosts[0].values[SELECT_NAME] === "900022" && rz.filed === 0 && !rz.drift.some((x) => /^FAILED/.test(x)), rz.brief);
  lines.push(`  note - [selectize replay] ${rz.secs}s`);
}

// ------------------------------------------------------------------------------------------
// THE SEAM — the in-page reading, one guard at a time, in Chromium
// ------------------------------------------------------------------------------------------
if (want("seam")) {
  const ctx = await browser.newContext();
  await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
  const pg = await ctx.newPage();
  type Read = { chrome: boolean; held: string[]; formLookup: boolean } | null;
  const read = async (html: string, pickText = ""): Promise<Read> => {
    await pg.setContent(`<!doctype html><html><body>${html}</body></html>`);
    if (pickText) {
      await pg.evaluate((t: string) => {
        const s = document.querySelector("select") as HTMLSelectElement;
        const o = document.createElement("option"); o.value = "P1"; o.textContent = t; s.appendChild(o); s.value = "P1";
      }, pickText);
    }
    await pg.evaluate(PORTAL_SAFETY_IN_PAGE_SOURCE);
    return pg.locator("input[type='select-one'], input.box").first().evaluate((el, g) => (globalThis as unknown as Record<string, { infoPageProofControlInPage: (e: Element) => unknown }>)[g].infoPageProofControlInPage(el), PORTAL_SAFETY_GLOBAL) as Promise<Read>;
  };
  const form = (inner: string, attrs = 'method="post" action="/x"'): string => `<form ${attrs}>${inner}<button type="submit" name="n">Next</button></form>`;
  const W = (label: string, wrap = "address-lookup", extra = 'aria-required="true"'): string => widget({ id: "d_zz_addr", label, wrapClass: wrap }).replace('aria-required="true"', extra);
  const live = await read(form(W("Address")), "12 ZZ TEST WAY, TESTVILLE 00001");
  check("seam: the live shape (main form, \"Address (required)\" label not tied to the box, \"…-lookup\" wrapper, \"search\" placeholder) is a FORM LOOKUP, still read as chrome by name, holding the select's pick",
    !!live && live.formLookup === true && live.chrome === true && live.held.includes("12 ZZ TEST WAY, TESTVILLE 00001"), JSON.stringify(live));
  const typedOnly = await read(form(W("Address")));
  await pg.locator("input[type='select-one']").fill("12 ZZ Test Way");
  const typedRead = await pg.locator("input[type='select-one']").evaluate((el, g) => (globalThis as unknown as Record<string, { infoPageProofControlInPage: (e: Element) => unknown }>)[g].infoPageProofControlInPage(el), PORTAL_SAFETY_GLOBAL) as Read;
  check("seam: words TYPED into the box with nothing picked are never what it holds (only the select's selection is)",
    !!typedOnly && !!typedRead && !typedRead.held.some((h) => /12 ZZ Test Way/i.test(h)), JSON.stringify(typedRead));
  const shapes: Array<[string, string]> = [
    ["a header landmark", form(`<header>${W("Address")}</header>`)],
    ["an ancestor named a navigation bar", form(`<div class="top-navbar">${W("Address")}</div>`)],
    ["a toolbar-named ancestor", form(`<div id="pageToolbar">${W("Address")}</div>`)],
    ["a site-search label", form(W("Search the site"))],
    ["a bare \"Search\" label", form(W("Search"))],
    ["a keyword label", form(W("Keyword"))],
    ["no required mark anywhere", form(W("Address", "address-lookup", "").replace('<span class="zzl-req">(required)</span>', ""))],
    ["no label at all (placeholder only)", form(W("Address").replace(/<label[\s\S]*?<\/label>/, ""))],
    ["no form", W("Address")],
    ["a search form", form(W("Address"), 'method="get" action="/search" role="search"')],
    ["a sign-in form", form(W("Address") + `<input type="password" name="pw">`)],
    ["the select named q", form(W("Address").replace(`name="${SELECT_NAME}"`, 'name="q"'))],
    ["the box's own id saying site search", form(W("Address").replace('id="d_zz_addr-zzl"', 'id="siteSearch-zzl"'))],
    ["the box's own placeholder saying feedback", form(W("Address").replace('placeholder="Begin typing to search addresses"', 'placeholder="Leave feedback here"'))],
    ["the box's own id saying sign-in", form(W("Address").replace('id="d_zz_addr-zzl"', 'id="loginLookup-zzl"'))],
    ["the box's own aria-label saying Search (a loose \"Address\" label beside it)", form(W("Address").replace('id="d_zz_addr-zzl"', 'id="d_zz_addr-zzl" aria-label="Search"'))],
    ["the box tied by form= to a form inside the header", `<header><form id="hdrform" method="post" action="/x"></form></header>` + form(W("Address").replace('id="d_zz_addr-zzl"', 'id="d_zz_addr-zzl" form="hdrform"').replace(`name="${SELECT_NAME}"`, `name="${SELECT_NAME}" form="hdrform"`))],
    ["the select's own name saying newsletter", form(W("Address").replace(`name="${SELECT_NAME}"`, 'name="newsletter_lookup"'))],
    // Round 2 — a search of EXISTING records inside the one form (each guard alone):
    ["an ancestor id naming a permit search panel (neutral class, no heading)", form(`<div id="ctl00_permitSearchPanel">${W("Address", "fg")}</div>`)],
    ["an ancestor class naming my permits", form(`<div class="my-permits">${W("Address", "fg")}</div>`)],
    ["the nearest heading \"Find existing permits\" (neutral containers)", form(`<div><h4>Find existing permits</h4><div>${W("Address", "fg")}</div></div>`)],
    ["a fieldset whose legend says \"Look up existing records\"", form(`<fieldset><legend>Look up existing records</legend>${W("Address", "fg")}</fieldset>`)],
    ["a region labelled \"Browse applications\" (aria-labelledby)", form(`<div role="region" aria-labelledby="rgn"><span id="rgn">Browse applications</span>${W("Address", "fg")}</div>`)],
    ["a <search> element", form(`<search>${W("Address", "fg")}</search>`)],
    ["the select named searchText", form(W("Address", "fg").replace(`name="${SELECT_NAME}"`, 'name="searchText"'))],
    ["the label \"Find a record\"", form(W("Find a record", "fg"))],
  ];
  for (const [what, html] of shapes) {
    const r = await read(html, "12 ZZ TEST WAY, TESTVILLE 00001");
    check(`seam: ${what} — NOT a form lookup`, !!r && r.formLookup === false, JSON.stringify(r));
  }
  const ownSection = await read(form(`<div class="search-results-note"></div><h4>Find existing permits</h4><p>Use the permits page.</p><h4>Work site</h4><div>${W("Address", "fg")}</div>`), "12 ZZ TEST WAY, TESTVILLE 00001");
  check("seam (round 2 control): a \"Find existing permits\" heading EARLIER in the form, with the application's own \"Work site\" heading nearest the lookup — still a FORM LOOKUP (only the nearest heading speaks)",
    !!ownSection && ownSection.formLookup === true, JSON.stringify(ownSection));
  const besideHidden = await read(form(`<div class="form-group"><label for="b">Street address (required)</label><input class="box" id="b" name="b" type="text" required value="12 ZZ Test Way"></div><select name="unused" style="display:none"><option value="x" selected>14 ZZ TEST WAY</option></select>`));
  check("seam: an ordinary text box with an unrelated hidden <select> beside it (no tabindex=-1, aria-hidden or id tie) is NOT a select-replacement box: it holds its own value",
    !!besideHidden && besideHidden.formLookup === false && besideHidden.held.length === 1 && besideHidden.held[0] === "12 ZZ Test Way", JSON.stringify(besideHidden));
  // Round 2 (the reviewer's note): a street box's column next to a select2-hidden STATE select, both in
  // one row that holds only those two controls — marked (tabindex=-1, aria-hidden), clipped to 1px.
  const S2 = `<select name="state" class="select2-hidden-accessible" tabindex="-1" aria-hidden="true" style="border:0;padding:0;margin:-1px;position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)"><option value="OR" selected>Oregon</option></select><span class="select2 select2-container"><span class="select2-selection" role="combobox">Oregon</span></span>`;
  const rowOf = (col: string): string => form(`<div class="row"><div class="col">${col}</div>${S2}</div>`);
  const street = (o: { named: boolean; labelInCol: boolean }): string =>
    `${o.labelInCol ? `<label for="st">Street address (required)</label>` : ""}<input class="box" id="st"${o.named ? ' name="street"' : ""} type="text" required value="12 ZZ Test Way">`;
  const layouts: Array<[string, string]> = [
    ["the reviewer's layout (named box, its label in its column)", rowOf(street({ named: true, labelInCol: true }))],
    ["a named box, its label outside the column", `<label for="st">Street address (required)</label>` + rowOf(street({ named: true, labelInCol: false }))],
    ["an unnamed box with its label in its column", rowOf(street({ named: false, labelInCol: true }))],
  ];
  const noIdTie = await read(form(W("Address").replace('id="d_zz_addr-zzl"', 'id="zzbox"')), "12 ZZ TEST WAY, TESTVILLE 00001");
  check("seam (round 2, positive): the live widget with NO id tie (the box's id does not extend the select's) still pairs through the shared widget element — a form lookup holding the select's pick",
    !!noIdTie && noIdTie.formLookup === true && noIdTie.held.includes("12 ZZ TEST WAY, TESTVILLE 00001"), JSON.stringify(noIdTie));
  for (const [what, html] of layouts) {
    const r = await read(html);
    check(`seam (round 2): a street box next to a select2-hidden state select — ${what} — is NOT paired: it holds its own value, never "Oregon"`,
      !!r && r.formLookup === false && r.held.length === 1 && r.held[0] === "12 ZZ Test Way", JSON.stringify(r));
  }
  const plainBox = await read(form(`<label for="b">Address (required)</label><input class="box" id="b" name="b" type="text" required value="12 ZZ Test Way">`));
  check("seam: a plain required text box is not a lookup (its proof reading is unchanged: its own value, exact match in Node)",
    !!plainBox && plainBox.formLookup === false && plainBox.held[0] === "12 ZZ Test Way", JSON.stringify(plainBox));
  // pdx-address round 3: the ONE read-back handed the widget's hidden <select> itself (a selector that
  // re-resolves to it once the box dropped its placeholder) reads the selected option's TEXT — never
  // the record id — and "" while the selected option has no value.
  await pg.setContent(`<!doctype html><html><body>${form(W("Address"))}</body></html>`);
  const heldEmpty = await typeaheadHeldValue(pg.locator("select"));
  await pg.evaluate(() => {
    const sl = document.querySelector("select") as HTMLSelectElement;
    const o = document.createElement("option"); o.value = "900022"; o.textContent = "12 ZZ TEST WAY, TESTVILLE 00001"; sl.appendChild(o); sl.value = "900022";
  });
  const heldPicked = await typeaheadHeldValue(pg.locator("select"));
  check("seam (round 3): typeaheadHeldValue on the widget's hidden <select> reads the selected option's text, never its record id, and \"\" while nothing with a value is selected",
    heldEmpty === "" && heldPicked === "12 ZZ TEST WAY, TESTVILLE 00001", JSON.stringify({ heldEmpty, heldPicked }));
  await ctx.close().catch(() => null);
}

await browser.close();
await new Promise<void>((r) => server.close(() => r()));
console.log("\ninfoPageLookupTypeahead.dom.smoke");
for (const l of lines) (l.includes("FAIL - ") ? console.error : console.log)(l);
if (failures) { console.error(`\n${failures}/${total} infoPageLookupTypeahead.dom.smoke check(s) FAILED.`); process.exit(1); }
console.log(`\nAll ${total}/${total} infoPageLookupTypeahead.dom.smoke checks passed.`);
process.exit(0);
