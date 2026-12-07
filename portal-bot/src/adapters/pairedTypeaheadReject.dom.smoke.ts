// REAL-CHROMIUM SMOKE — A PAIRED TYPE-AHEAD NEVER CARRIES A VALUE THE FILL REJECTED (#385).
//
// A select-replacement widget: the box you type into is paired with a hidden <select> the form posts
// (portalSafety pairedSelectInPage). Before #385 every reject path only emptied the typing box and
// pressed Escape, so the hidden select kept the rejected record and Next posted it; and a swap the
// widget made after the pick's blur was never judged again (the read-backs asked only "non-empty").
//
// The wizard STARTS on the property page (no information page in front: an automatically passed
// information page holds Next and hid both defects in #311's smoke). Two layouts:
//   fixture   the widget as infoPageLookupTypeahead.dom.smoke draws it (label row, the hidden select,
//             the widget container beside it; the box's id extends the select's)
//   fieldset  a <fieldset> whose <label> comes first, then the hidden select, then the widget; the
//             box's id does NOT extend the select's (the pair is the shared widget element), and the
//             whole field sits below the fold (off-screen when the page opens)
// Scenarios (every address and record id invented):
//   match        MUST-PASS: the job's row is picked; learn and replay post P1.
//   rewriteclick clicking P1 makes the widget write P9 (a neighbour's record).
//   createbare   no record matches; the widget's create row is exactly the typed words, and picking it
//                makes a NEW option whose value is the free text.
//   rewriteblur  the pick holds P1, then the widget swaps it for P9 300 ms after the blur.
//   swaponfocus  (replay) the pick holds P1 through the fill and its read-back; the widget swaps it for
//                P9 when the next box ("Unit or suite") is focused — only the forward question
//                (pairedSelectRefusal, before Next) can catch it.
//   seam         fillTypeahead itself: after a rejected pick the hidden select is EMPTY (the paired-aware
//                clear); a widget that writes the rejected record back on every change makes the answer
//                a named question ("ask"), never "not held".
// MUST-EXCLUDE for the last three, in learn AND replay: the property page never posts P9 or free text,
// the box is never verified, the run stops naming the box; and nothing is ever filed.
//
//   npx tsx portal-bot/src/adapters/pairedTypeaheadReject.dom.smoke.ts
import "../smokeArtifactDirs"; // hand-run safe: artifact dirs default to a temp folder, never data/
import nodeFs from "node:fs";
import nodeOs from "node:os";
import nodePath from "node:path";
const SMOKE_ARTIFACTS = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "paired-ta-smoke-"));
process.env.REPLAY_CAPTURE_DIR = SMOKE_ARTIFACTS;
process.env.REPLAY_RUN_DIR = nodePath.join(SMOKE_ARTIFACTS, "runs");
process.env.PORTAL_SCREENSHOT_DIR = nodePath.join(SMOKE_ARTIFACTS, "screenshots");
process.env.ENTRY_SETTLE_MS = "0";
process.env.PORTAL_SECTION_READY_MS = "2000";
delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
import http from "node:http";
import { chromium } from "playwright";
import { AutoLearnAdapter, type LearnPlanner, type LearnPlanResponse } from "./autoLearnAdapter";
import { RecipeAdapter } from "./recipeAdapter";
import { PORTAL_SAFETY_GLOBAL, PORTAL_SAFETY_IN_PAGE_SOURCE } from "../../../shared/src/portalSafety";
import { fillTypeahead } from "../typeaheadFill";
import type { PortalRecipe, ProjectRecord, RecipeStep } from "../../../shared/src/types";

let failures = 0;
let total = 0;
const lines: string[] = [];
const check = (label: string, ok: boolean, detail = ""): void => {
  total++;
  if (ok) lines.push(`  ok   - ${label}`);
  else { failures++; lines.push(`  FAIL - ${label}\n         ${detail.slice(0, 1600)}`); }
};

// ------------------------------------------------------------------------------------------
// The synthetic site
// ------------------------------------------------------------------------------------------
const HOST = "permits.zzpaired.gov";
const NEXT = "nav_next_5521";
const PREV = "nav_prev_5521";
const FILE = "nav_file_5521";
const SELECT_NAME = "d_zz_site";
const NEIGHBOUR = "P9";

type Scenario = "match" | "rewriteclick" | "createbare" | "rewriteblur" | "swaponfocus" | "sticky";
type Layout = "fixture" | "fieldset";
const MATCH = [
  { v: "P2", t: "120 ZZ TEST WAY, TESTVILLE 00001" },
  { v: "P1", t: "12 ZZ TEST WAY, TESTVILLE 00001" },
  { v: "P3", t: "12 N ZZ TEST WAY, TESTVILLE 00001" },
];
const NOMATCH = [
  { v: "P4", t: "14 ZZ TEST WAY, TESTVILLE 00001" },
  { v: "P2", t: "120 ZZ TEST WAY, TESTVILLE 00001" },
];
const SUGGEST: Record<Scenario, Array<{ v: string; t: string }>> = { match: MATCH, rewriteclick: MATCH, rewriteblur: MATCH, createbare: NOMATCH, swaponfocus: MATCH, sticky: MATCH };

const SELECT = (id: string): string => `<select id="${id}" name="${SELECT_NAME}" class="form-select" aria-required="true" style="display:none" tabindex="-1"><option value=""></option></select>`;
const CONTROL = (boxId: string): string => `<div class="zzl-control form-select single"><div class="zzl-input items"><input id="${boxId}" type="select-one" autocomplete="off" placeholder="Begin typing to search addresses" style="width:260px"></div>
  <div class="zzl-dropdown" style="display:none"><div class="zzl-dropdown-content" tabindex="-1"></div></div></div>`;
const widget = (layout: Layout): string => layout === "fixture"
  ? `<div id="div_d_zz_site" class="mb-5 address-lookup">
 <div class="d-flex label-group"><label class="control-label"><span>Site address</span> <span class="zzl-req">(required)</span></label></div>
 ${SELECT("d_zz_site")}
 ${CONTROL("d_zz_site-zzl")}
</div>`
  : `<div style="height:1600px">Scroll down to the work site.</div>
<fieldset class="site-fields"><legend>Work site</legend><label class="control-label">Site address *</label>${SELECT("zzsel")}${CONTROL("zzbox")}</fieldset>`;

const WIDGET_JS = (sc: Scenario): string => `<script>
var SC = '${sc}';
document.querySelectorAll('.zzl-control').forEach(function (ctl) {
  var sel = ctl.previousElementSibling, input = ctl.querySelector('input'), holder = ctl.querySelector('.zzl-input');
  var dd = ctl.querySelector('.zzl-dropdown'), content = dd.querySelector('.zzl-dropdown-content');
  var timer = null;
  function pick(it) {
    // rewriteclick: the widget writes ANOTHER record than the row that was clicked.
    if ((SC === 'rewriteclick' || SC === 'sticky') && it.v === 'P1') it = { v: '${NEIGHBOUR}', t: '14 ZZ TEST WAY, TESTVILLE 00001' };
    sel.innerHTML = '<option value=""></option>';
    var o = document.createElement('option'); o.value = it.v; o.textContent = it.t; o.selected = true; sel.appendChild(o); sel.value = it.v;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    var old = holder.querySelector('.item'); if (old) old.remove();
    var item = document.createElement('div'); item.className = 'item'; item.setAttribute('data-value', it.v); item.textContent = it.t; holder.insertBefore(item, input);
    input.value = ''; dd.style.display = 'none';
  }
  input.addEventListener('input', function () {
    clearTimeout(timer);
    var q = input.value;
    if (q.length < 2) { dd.style.display = 'none'; return; }
    timer = setTimeout(function () {
      fetch('/a/suggest?q=' + encodeURIComponent(q)).then(function (r) { return r.json(); }).then(function (list) {
        if (input.value !== q) return;
        content.innerHTML = '';
        if (SC === 'createbare') {
          var c = document.createElement('div'); c.className = 'option'; c.setAttribute('data-selectable', ''); c.textContent = q;
          c.addEventListener('mousedown', function (e) { e.preventDefault(); pick({ v: q, t: q }); });
          content.appendChild(c);
        }
        list.forEach(function (it) {
          var d = document.createElement('div'); d.className = 'option'; d.setAttribute('data-selectable', ''); d.setAttribute('data-value', it.v); d.textContent = it.t;
          d.addEventListener('mousedown', function (e) { e.preventDefault(); pick(it); });
          content.appendChild(d);
        });
        dd.style.display = (list.length || SC === 'createbare') ? 'block' : 'none';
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
    if (SC === 'rewriteblur' && sel.value === 'P1') setTimeout(function () { pick({ v: '${NEIGHBOUR}', t: '14 ZZ TEST WAY, TESTVILLE 00001' }); }, 300);
  });
  // swaponfocus: once, when the next box is focused, the held P1 becomes P9.
  var swapped = false;
  var unit = document.getElementById('zz_unit');
  if (unit) unit.addEventListener('focus', function () {
    if (SC === 'swaponfocus' && !swapped && sel.value === 'P1') { swapped = true; pick({ v: '${NEIGHBOUR}', t: '14 ZZ TEST WAY, TESTVILLE 00001' }); }
  });
  // sticky (rewriteclick's widget, plus): the widget writes its record back whenever its select is emptied.
  sel.addEventListener('change', function () {
    if (SC === 'sticky' && !sel.value) pick({ v: '${NEIGHBOUR}', t: '14 ZZ TEST WAY, TESTVILLE 00001' });
  });
});
</script>`;

const shell = (o: { title: string; content: string; nav?: string; script?: string }): string => `<!doctype html><html><head><meta charset="utf-8"><title>ZZ Paired Permit Center</title>
<style>body{font:14px sans-serif;margin:0} .card{border:1px solid #ccc;margin:8px 0;padding:8px;min-height:50px}
#stepNav{display:flex;gap:12px;margin:16px 0} .zzl-control{position:relative;width:300px;border:1px solid #999;padding:4px} .zzl-dropdown{position:absolute;left:0;top:100%;background:#fff;border:1px solid #999;width:100%;z-index:5}
.option{padding:4px 6px;cursor:pointer} .item{display:inline-block;margin-right:6px;background:#eef}</style>
</head><body>
<h1>ZZ Paired Permit Center</h1>
<form id="wizard_form" action="/a/wizard" method="POST" enctype="multipart/form-data" accept-charset="UTF-8">
 <div class="page-title">${o.title}</div>
 <div id="stepArea">${o.content}</div>
 <div id="stepNav">${o.nav ?? ""}</div>
</form>
${o.script ?? ""}
</body></html>`;
const PREV_NEXT = `<button type="submit" name="${PREV}" class="btn">Previous</button><button type="submit" name="${NEXT}" class="btn">Next</button>`;
const EXTRA = `<div class="form-group"><label for="zz_unit">Unit or suite</label> <input id="zz_unit" name="zz_unit" type="text"></div>`;
const propertyPage = (sc: Scenario, layout: Layout): string => shell({
  title: "Pick the work site",
  content: `<p>Begin typing the address of the work below and choose it from the list.</p>${EXTRA}${widget(layout)}`,
  nav: PREV_NEXT, script: WIDGET_JS(sc),
});
const reviewPage = (): string => shell({
  title: "Review and submit",
  content: `<p>Review your application before you submit it.</p>`,
  nav: `<button type="submit" name="${PREV}" class="btn">Previous</button><button type="submit" name="${FILE}" class="btn">Submit Application</button>`,
});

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
    const layout = (cookieOf(q, "layout") || "fixture") as Layout;
    const values = method === "GET" ? {} : valuesOf(String(q.headers["content-type"] || ""), Buffer.concat(chunks));
    hits.push({ walk: walkId, method, url, values });
    const pathOnly = url.split("?")[0];
    const send = (html: string, headers: Record<string, string> = {}): void => { r.writeHead(200, { "Content-Type": "text/html", ...headers }); r.end(html); };
    if (pathOnly === "/a/suggest") {
      const qv = new URL(url, "http://x").searchParams.get("q") || "";
      r.writeHead(200, { "Content-Type": "application/json" });
      return r.end(JSON.stringify(qv.trim().length >= 2 ? SUGGEST[sc] ?? [] : []));
    }
    if (pathOnly === "/a/wizard") {
      // The wizard STARTS on the property page: no information page in front.
      let n = Number(cookieOf(q, "astep") || "1") || 1;
      if (method === "GET") n = 1;
      else if (FILE in values) return send(shell({ title: "Filed", content: `<p>FILED BY THE FIXTURE — automation must never reach this.</p>` }));
      else if (NEXT in values) n = Math.min(2, n + 1);
      else if (PREV in values) n = Math.max(1, n - 1);
      return send(n === 1 ? propertyPage(sc, layout) : reviewPage(), { "Set-Cookie": `astep=${n}; Path=/` });
    }
    return send(`<!doctype html><html><head><title>Elsewhere</title></head><body><h1>Elsewhere</h1><p>Automation must never land here.</p></body></html>`);
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const port = (server.address() as { port: number }).port;
const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`] });
const BASE = `http://${HOST}:${port}`;
const ENTRY = `${BASE}/a/wizard?begin=1`;

const ONLY = (process.env.PAIRED_SMOKE_ONLY || "").split(",").filter(Boolean);
const want = (k: string): boolean => !ONLY.length || ONLY.includes(k);
const LAYOUTS: Layout[] = (["fixture", "fieldset"] as Layout[]).filter((l) => want(l) || !ONLY.some((o) => o === "fixture" || o === "fieldset"));
const BAD_SCENARIOS: Scenario[] = ["rewriteclick", "createbare", "rewriteblur"];
/** Sections: PAIRED_SMOKE_ONLY=seam | learn | replay (replay runs the match learn it replays), and/or a layout. */
const section = (k: "seam" | "learn" | "replay"): boolean => !ONLY.some((o) => /^(seam|learn|replay)$/.test(o)) || ONLY.includes(k);

// ------------------------------------------------------------------------------------------
// Pairing precondition: in BOTH layouts the box pairs with its hidden select (else every
// must-exclude below would pass or fail for the wrong reason).
// ------------------------------------------------------------------------------------------
for (const layout of LAYOUTS) {
  const ctx = await browser.newContext();
  await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
  await ctx.addCookies([{ name: "scenario", value: "match", url: BASE }, { name: "layout", value: layout, url: BASE }, { name: "walk", value: `pair-${layout}`, url: BASE }]);
  const pg = await ctx.newPage();
  await pg.goto(ENTRY);
  await pg.evaluate(PORTAL_SAFETY_IN_PAGE_SOURCE);
  const pairedName = await pg.locator("input[type='select-one']").first().evaluate((el, g) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = (globalThis as any)[g].pairedSelectInPage(el) as HTMLSelectElement | null;
    return s ? s.name : "";
  }, PORTAL_SAFETY_GLOBAL);
  check(`precondition [${layout}]: the typing box pairs with the hidden select the form posts (pairedSelectInPage)`, pairedName === SELECT_NAME, pairedName);
  await ctx.close().catch(() => null);
}

// ------------------------------------------------------------------------------------------
// THE SEAM — fillTypeahead itself, on the property page: what the hidden select holds after a reject
// ------------------------------------------------------------------------------------------
if (section("seam")) {
  for (const layout of LAYOUTS) {
    for (const sc of ["match", "rewriteclick", "createbare", "rewriteblur", "sticky"] as Scenario[]) {
      const ctx = await browser.newContext();
      await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
      await ctx.addCookies([{ name: "scenario", value: sc, url: BASE }, { name: "layout", value: layout, url: BASE }, { name: "walk", value: `seam-${layout}-${sc}`, url: BASE }]);
      const pg = await ctx.newPage();
      await pg.goto(ENTRY);
      const out = await fillTypeahead(pg, pg.locator("input[type='select-one']").first(), {
        value: "12 ZZ Test Way", mode: "site", site: { street: "12 ZZ Test Way", city: "Testville", zip: "00001", state: "ZZ" },
      });
      await pg.waitForTimeout(400);
      const sel = await pg.locator(`select[name="${SELECT_NAME}"]`).evaluate((s) => ({ value: (s as HTMLSelectElement).value, options: Array.from((s as HTMLSelectElement).options).map((o) => o.value) }));
      const detail = JSON.stringify({ out: { outcome: out.outcome, why: "why" in out ? out.why : "", pairedSelect: out.pairedSelect }, sel });
      if (sc === "match") {
        check(`seam [${layout}] match (MUST-PASS): picked, the select holds P1, and the outcome names the select with P1 accepted (required)`,
          out.outcome === "picked" && sel.value === "P1" && out.pairedSelect?.accepted === "P1" && out.pairedSelect?.required === true, detail);
      } else if (sc === "sticky") {
        check(`seam [${layout}] sticky (MUST-EXCLUDE): the widget writes the rejected record back when its select is emptied — the answer is a named QUESTION ("ask"), never "not held"`,
          out.outcome === "ask" && out.pairedSelect?.accepted === "", detail);
      } else {
        check(`seam [${layout}] ${sc} (MUST-EXCLUDE): the pick is rejected ("not held") and the hidden select is EMPTY afterwards — no ${NEIGHBOUR}, no free-text option left in it`,
          out.outcome === "not_held" && sel.value === "" && !sel.options.some((v) => v === NEIGHBOUR || /zz test way/i.test(v)) && out.pairedSelect?.accepted === "", detail);
      }
      await ctx.close().catch(() => null);
    }
  }
}

// ------------------------------------------------------------------------------------------
// The learn walk
// ------------------------------------------------------------------------------------------
const idxOf = (req: { fields: Array<{ label?: string; fieldType?: string }> }, test: (label: string, type: string) => boolean): number =>
  req.fields.findIndex((f) => test(String(f.label ?? "").replace(/\s+/g, " ").trim(), String(f.fieldType ?? "")));
const planner: LearnPlanner = async (req): Promise<LearnPlanResponse> => {
  const submit = idxOf(req, (l) => l === "Submit Application");
  if (submit >= 0) return { fills: [], atReview: true, finalSubmitSelectorIndex: submit };
  const next = idxOf(req, (l) => l === "Next");
  const box = idxOf(req, (l, t) => t === "text" && /search addresses|site address/i.test(l));
  if (box >= 0) return { fills: [{ selectorIndex: box, value: "12 ZZ Test Way", field: "street" }], atReview: false, advanceSelectorIndex: next };
  return next >= 0 ? { fills: [], atReview: false, advanceSelectorIndex: next } : { fills: [], atReview: false };
};

interface Walk {
  ok: boolean; message: string; stopReason?: string; reachedReview?: boolean; secs: number;
  propertyPosts: Hit[]; filed: number; steps: RecipeStep[]; misses: string[]; events: Array<Record<string, unknown>>;
}
let walkSeq = 0;
const learnWalk = async (sc: Scenario, layout: Layout): Promise<Walk> => {
  const id = `w${++walkSeq}`;
  const ctx = await browser.newContext();
  await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
  await ctx.addCookies([{ name: "walk", value: id, url: BASE }, { name: "scenario", value: sc, url: BASE }, { name: "layout", value: layout, url: BASE }]);
  const pw = await ctx.newPage();
  await pw.goto(ENTRY);
  const a = new AutoLearnAdapter("Paired Walk", planner, { maxPages: 6, budgetMs: 180_000 } as never);
  (a as unknown as { page: unknown }).page = pw;
  const events: Array<Record<string, unknown>> = [];
  const dbg = (a as unknown as { debug: { event: (e: Record<string, unknown>) => void } | null }).debug;
  if (dbg) { const orig = dbg.event.bind(dbg); dbg.event = (ev: Record<string, unknown>) => { events.push(ev); orig(ev); }; }
  const t0 = Date.now();
  let r: Record<string, unknown>;
  try {
    r = await a.learn({ portalUrl: ENTRY } as never,
      { projectAddress: "12 ZZ Test Way, Testville, ZZ, 00001", street: "12 ZZ Test Way", city: "Testville", state: "ZZ", zip: "00001", homeownerName: "ZZ Test Owner", permitType: "structural" } as never) as unknown as Record<string, unknown>;
  } catch (e) { r = { ok: false, message: `threw: ${String(e)}`, steps: [] }; }
  await ctx.close().catch(() => null);
  const mine = hits.filter((h) => h.walk === id && h.method !== "GET");
  return {
    ok: r.ok === true, message: String(r.message ?? ""), stopReason: r.stopReason as string | undefined, reachedReview: r.reachedReview as boolean | undefined,
    secs: Math.round((Date.now() - t0) / 1000),
    propertyPosts: mine.filter((h) => NEXT in h.values),
    filed: mine.filter((h) => FILE in h.values).length,
    steps: Array.isArray(r.steps) ? r.steps as RecipeStep[] : [],
    misses: [...((r.typeaheadMisses as string[] | undefined) ?? [])],
    events,
  };
};
const brief = (w: Walk): string => JSON.stringify({
  ok: w.ok, stop: w.stopReason, review: w.reachedReview, posts: w.propertyPosts.map((h) => h.values[SELECT_NAME]), misses: w.misses, message: w.message.slice(0, 500),
  steps: w.steps.map((s) => `${s.action}:${s.note ?? ""}:${s.field ?? ""}:${s.fillStrategy ?? ""}`).slice(-6),
  events: w.events.filter((e) => /^typeahead/.test(String(e.type))).map((e) => JSON.stringify(e).slice(0, 300)).slice(-8),
});
/** A value the property page must never post: the neighbour's record, or the typed words as a value. */
const badPost = (h: Hit): boolean => {
  const v = String(h.values[SELECT_NAME] ?? "");
  return v === NEIGHBOUR || /zz test way/i.test(v);
};
/** The run's stop names the box (its label or its placeholder, as the walk reads it). */
const NAMES_BOX = /site address|search addresses/i;

const learnedStep = new Map<Layout, RecipeStep>();
for (const layout of LAYOUTS) {
  if (section("learn") || section("replay")) {
    const m = await learnWalk("match", layout);
    const step = m.steps.find((s) => s.action === "fill" && s.field === "street" && s.fillStrategy === "typeahead");
    if (step) learnedStep.set(layout, step);
    check(`match [${layout}] (learn, MUST-PASS): the job's row is picked — the property page posts Next with P1, the review page is reached, nothing filed, the step is recorded as a bound type-ahead`,
      m.propertyPosts.length === 1 && m.propertyPosts[0].values[SELECT_NAME] === "P1" && m.reachedReview === true && m.filed === 0 && !!step && step.value === undefined, brief(m));
    lines.push(`  note - [match ${layout} learn] ${m.secs}s`);
  }
  for (const sc of section("learn") ? BAD_SCENARIOS : []) {
    const w = await learnWalk(sc, layout);
    check(`${sc} [${layout}] (learn, MUST-EXCLUDE): the property page never posts ${NEIGHBOUR} or the typed words (posted: ${JSON.stringify(w.propertyPosts.map((h) => h.values[SELECT_NAME]))}); nothing filed`,
      !w.propertyPosts.some(badPost) && w.filed === 0, brief(w));
    check(`${sc} [${layout}] (learn, MUST-EXCLUDE): the walk STOPS (not ok, review not reached) and its message names the box`,
      !w.ok && w.reachedReview !== true && NAMES_BOX.test(w.message), brief(w));
    lines.push(`  note - [${sc} ${layout} learn] ${w.secs}s; stop ${w.stopReason ?? "-"}`);
  }
}

// ------------------------------------------------------------------------------------------
// The replay of the learned step
// ------------------------------------------------------------------------------------------
const VALUES = { street: "12 ZZ Test Way", city: "Testville", zip: "00001", state: "ZZ", homeownerName: "ZZ Test Owner" };
interface Replay { ok: boolean; message: string; propertyPosts: Hit[]; filed: number; verified: string[]; drift: string[]; secs: number; brief: string }
const replay = async (sc: Scenario, layout: Layout, step: RecipeStep, between: RecipeStep[] = []): Promise<Replay> => {
  const id = `r${++walkSeq}`;
  const ctx = await browser.newContext();
  await ctx.addInitScript({ content: "globalThis.__name = globalThis.__name || ((f) => f);" });
  await ctx.addCookies([{ name: "walk", value: id, url: BASE }, { name: "scenario", value: sc, url: BASE }, { name: "layout", value: layout, url: BASE }]);
  const page = await ctx.newPage();
  const next: RecipeStep = { action: "click", selector: { role: "button", name: "Next", exact: true }, note: "advance: Next" };
  const steps: RecipeStep[] = [{ action: "goto", value: ENTRY, note: "open the application" }, step, ...between, next, { action: "stopForReview" } as RecipeStep];
  const recipe = {
    id: `paired-replay-${id}`, scopeType: "ahj", profileKey: "zz|zz paired city|", state: "ZZ", ahj: "ZZ Paired City", utility: "",
    portalPlatform: "unknown", portalUrl: ENTRY, status: "complete", version: 1, steps, createdBy: "smoke", createdAt: "", updatedAt: "", notes: "",
  } as unknown as PortalRecipe;
  const adapter = new RecipeAdapter(recipe, VALUES, {}, {} as never);
  (adapter as unknown as { page: unknown }).page = page;
  const t0 = Date.now();
  let result: { ok: boolean; message?: string };
  try { result = await adapter.fillApplication({} as ProjectRecord) as typeof result; }
  catch (err) { result = { ok: false, message: `threw: ${String(err)}` }; }
  await ctx.close().catch(() => null);
  const mine = hits.filter((h) => h.walk === id && h.method !== "GET");
  const ad = adapter as unknown as { driftWarnings?: string[]; fieldsVerified?: string[] };
  return {
    ok: result.ok === true, message: String(result.message ?? ""), propertyPosts: mine.filter((h) => NEXT in h.values), filed: mine.filter((h) => FILE in h.values).length,
    verified: [...(ad.fieldsVerified ?? [])], drift: [...(ad.driftWarnings ?? [])], secs: Math.round((Date.now() - t0) / 1000),
    brief: JSON.stringify({ ok: result.ok, message: String(result.message ?? "").slice(0, 500), verified: ad.fieldsVerified, drift: ad.driftWarnings?.slice(-4), posts: mine.map((h) => `${h.method} ${h.url} ${JSON.stringify(h.values)}`) }),
  };
};
for (const layout of section("replay") ? LAYOUTS : []) {
  const step = learnedStep.get(layout);
  if (!step) { check(`replay [${layout}]: the learned type-ahead step exists to replay (the match learn ran first)`, false, "no learned step"); continue; }
  const label = String(step.note ?? "");
  {
    const m = await replay("match", layout, step);
    check(`match [${layout}] (replay, MUST-PASS): types, picks the job's row — the property page posts Next with P1, the box is verified, nothing filed`,
      m.propertyPosts.length === 1 && m.propertyPosts[0].values[SELECT_NAME] === "P1" && m.filed === 0 && m.verified.length > 0, m.brief);
    lines.push(`  note - [match ${layout} replay] ${m.secs}s`);
  }
  for (const sc of BAD_SCENARIOS) {
    const w = await replay(sc, layout, step);
    check(`${sc} [${layout}] (replay, MUST-EXCLUDE): the property page never posts ${NEIGHBOUR} or the typed words (posted: ${JSON.stringify(w.propertyPosts.map((h) => h.values[SELECT_NAME]))}); nothing filed`,
      !w.propertyPosts.some(badPost) && w.filed === 0, w.brief);
    check(`${sc} [${layout}] (replay, MUST-EXCLUDE): the box is NEVER listed as verified`,
      !w.verified.some((v) => v && (v === label.slice(0, 60) || NAMES_BOX.test(v) || /street/i.test(v))), w.brief);
    check(`${sc} [${layout}] (replay, MUST-EXCLUDE): the run STOPS (not ok) and its message names the box`,
      !w.ok && NAMES_BOX.test(w.message), w.brief);
    lines.push(`  note - [${sc} ${layout} replay] ${w.secs}s`);
  }
  {
    // The pick holds through the fill and its read-back; the NEXT step (the unit box) makes the widget
    // swap it. Only the forward question before Next can catch it.
    const unit: RecipeStep = { action: "fill", selector: { css: "#zz_unit" }, value: "Unit 1", note: "Unit or suite" };
    const w = await replay("swaponfocus", layout, step, [unit]);
    check(`swaponfocus [${layout}] (replay, MUST-EXCLUDE): a swap AFTER the read-back is caught before Next — the property page never posts ${NEIGHBOUR} (posted: ${JSON.stringify(w.propertyPosts.map((h) => h.values[SELECT_NAME]))}); nothing filed`,
      !w.propertyPosts.some(badPost) && w.propertyPosts.length === 0 && w.filed === 0, w.brief);
    check(`swaponfocus [${layout}] (replay, MUST-EXCLUDE): the run STOPS (not ok), its message names the box, and the box is no longer listed as verified`,
      !w.ok && NAMES_BOX.test(w.message) && /not the record the run picked/.test(w.message) && !w.verified.some((v) => v && (v === label.slice(0, 60) || NAMES_BOX.test(v) || /street/i.test(v))), w.brief);
    lines.push(`  note - [swaponfocus ${layout} replay] ${w.secs}s`);
  }
}

await browser.close();
await new Promise<void>((r) => server.close(() => r()));
console.log("\npairedTypeaheadReject.dom.smoke");
for (const l of lines) (l.includes("FAIL - ") ? console.error : console.log)(l);
if (failures) { console.error(`\n${failures}/${total} pairedTypeaheadReject.dom.smoke check(s) FAILED.`); process.exit(1); }
console.log(`\nAll ${total}/${total} pairedTypeaheadReject.dom.smoke checks passed.`);
process.exit(0);
