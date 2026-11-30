// REAL-CHROMIUM SMOKE — REPLAY OF A RECORDED "NEXT" ON AN INFORMATION PAGE (#279).
//
// OWNER RULING 2026-11-24 ("1 is yes"): replay may pass an AUTOMATICALLY passed information page
// through the network backstop's 4(b) admission. Replay opens the same one-time pass a learn uses
// (filingBackstop.openInfoPagePass with `auto`, NEVER a person's verified page: `entries: []`); the
// backstop lets through exactly that one request and nothing else, writing the ledger row AT THE
// ADMISSION; afterwards it runs the same "did anything get filed" check. This smoke replaces the
// round-3 pin (which asserted replay had no such door) with the new behaviour, on two differently
// built synthetic wizards served under synthetic hosts mapped to loopback (no outside network):
//
//   a  a clean, empty information page: passes ONCE through 4(b) (one reservation, made at the
//      admission — after nothing, before the server saw the request), the run continues to the next
//      recorded step, enters the job's data on the form and stops at review (never files). Also a
//      chain of two information pages.
//   b  the same page with a money / consent sentence: refused as drift, naming condition 2; nothing
//      admitted or reserved.
//   c  a real review page: still refused as drift (the predicate's own reason named), no "passed
//      automatically" note.
//   d  the page after shows a record number: incident (reported to the backend, which switches the
//      page off for every job), the run stops; one request reached the server, nothing more.
//   e  a page a PERSON verified that fails the automatic predicate: replay hands the backstop no
//      verified page at all (entries: [] on every ask, no person's reservation) and does not pass it.
//   f  a replay that filled a field before reaching an information page: refused (condition 5).
//   g  the slot admits one request only: a second request the page fires is held; a request whose
//      body differs from the expected one is held, with NO reservation (no ledger row before the click).
//   h  the page's switch key already switched off: refused (condition 7), nothing reserved.
// Plus a pin: the replay engine names openInfoPagePass only with a literal `entries: []`, imports no
// predicate, and neither StageOptions nor the staging path hands replay a person's verified page.
//
//   npx tsx portal-bot/src/adapters/informationPageReplay.dom.smoke.ts
import nodeFs from "node:fs";
import nodeOs from "node:os";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
const SMOKE_ARTIFACTS = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "replay-smoke-"));
process.env.REPLAY_CAPTURE_DIR = SMOKE_ARTIFACTS;
process.env.REPLAY_RUN_DIR = nodePath.join(SMOKE_ARTIFACTS, "runs");
process.env.PORTAL_SCREENSHOT_DIR = nodePath.join(SMOKE_ARTIFACTS, "screenshots");
delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
import http from "node:http";
import { randomBytes } from "node:crypto";
import { chromium } from "playwright";
import type { PortalRecipe, ProjectRecord, RecipeStep } from "../../../shared/src/types";
import { infoPageJobValues } from "../../../shared/src/infoPagePass";
import { INFO_PAGE_AUTO_PASS_ID_PREFIX } from "../../../shared/src/infoPageAutoPass";
import type { InfoPageAutoPassRecord } from "../filingBackstop";
import { RecipeAdapter, type ReplayInfoPageAuto } from "./recipeAdapter";

let failures = 0;
let total = 0;
const lines: string[] = [];
const check = (label: string, ok: boolean, detail = ""): void => {
  total++;
  if (ok) lines.push(`  ok   - ${label}`);
  else { failures++; lines.push(`  FAIL - ${label}\n         ${detail.slice(0, 1600)}`); }
};

const HOST_A = "permits.zzfixture.gov";
const HOST_B = "apply.zzfixture-county.example";
const VERIFIED_B = ["zzfixture-county.example"];

// The information pages: headings of their own, nothing to fill. The first reads as review to the
// replay's gate and to the backstop (a technician "will review your submission").
const INFO: string[] = [
  `<h3>About this request</h3><p><span>This starts a ZZ solar permit request.</span> A technician will review your submission after intake, and when it is complete a permit record will be opened. After intake you will get an email explaining how to pay any fees. When you have everything ready, go to the end of this page and press "Next".</p>`,
  `<h3>Locating the site</h3><p>On a later step you will search for the property. If the address search finds nothing, enter and select the nearest cross street instead.</p>`,
];
const MONEY = `<p>Your escrow account is debited at this step.</p>`;
const RECEIVED = `<h3>Request received</h3><p>Your request was received, number ZZ-123.</p>`;
// g: the page's own script fires a SECOND request when its form is submitted (an extra POST).
const EXTRA_FETCH = `<script src="/a/extra.js"></script>`;
// g': the page's own script changes the form's body at submit (the request is not the expected one).
const MUTATE = `<script src="/a/mutate.js"></script>`;
// getjs / popjs (#279 replay blocker): the page's script turns the forward click into a GET of a
// receipt page — the same page (location.href) or a new one (window.open) — and prevents the form POST.
const GETJS = `<script src="/a/getjs.js"></script>`;
const POPJS = `<script src="/a/popjs.js"></script>`;

type Step = { kind: "info"; html: string } | { kind: "form" } | { kind: "review" };
const SCENARIOS: Record<string, Step[]> = {
  one: [{ kind: "info", html: INFO[0] }, { kind: "form" }, { kind: "review" }],
  chain: [{ kind: "info", html: INFO[0] }, { kind: "info", html: INFO[1] }, { kind: "form" }, { kind: "review" }],
  money: [{ kind: "info", html: INFO[0] + MONEY }, { kind: "form" }, { kind: "review" }],
  review_first: [{ kind: "review" }, { kind: "form" }],
  received: [{ kind: "info", html: INFO[0] }, { kind: "info", html: RECEIVED }, { kind: "form" }, { kind: "review" }],
  form_first: [{ kind: "form" }, { kind: "info", html: INFO[0] }, { kind: "form" }, { kind: "review" }],
  extra: [{ kind: "info", html: INFO[0] + EXTRA_FETCH }, { kind: "form" }, { kind: "review" }],
  mutate: [{ kind: "info", html: INFO[0] + MUTATE }, { kind: "form" }, { kind: "review" }],
  getjs: [{ kind: "info", html: INFO[0] + GETJS }, { kind: "form" }, { kind: "review" }],
  popjs: [{ kind: "info", html: INFO[0] + POPJS }, { kind: "form" }, { kind: "review" }],
  // popboth: the form POST goes (and is admitted) AND the script opens a popup with it.
  popboth: [{ kind: "info", html: INFO[0] + `<script src="/a/popboth.js"></script>` }, { kind: "form" }, { kind: "review" }],
};

// --- site A: one multipart form wrapping the page, one address for every step -------------------
const shellA = (title: string, content: string, nav: string): string => `<!doctype html><html><head><meta charset="utf-8"><title>ZZ Permit Center</title></head><body>
<div id="topbar"><a href="/a/home">ZZ Permit Center</a></div>
<div id="titles"><h1>ZZ Permit Center</h1><h2>Online permit services</h2></div>
<div id="content"><form id="wizard_form" action="/a/wizard" method="POST" enctype="multipart/form-data" accept-charset="UTF-8">
 <nav role="navigation"><button class="side-toggle" type="button" aria-label="Toggle navigation"><span></span></button><ul><li><a href="/a/home">Home</a></li></ul></nav>
 <div class="main"><div class="step-title">${title}</div><div id="stepArea">${content}</div><div id="stepNav">${nav}</div></div>
</form></div>
<footer role="contentinfo"><p>Questions? Call 555-0100.</p></footer></body></html>`;
const A_NAV = `<button type="submit" name="nav_prev_1" class="btn">Previous</button><button type="submit" name="nav_next_1" class="btn">Next</button>`;
const FIELDS_A = `<div class="form-group"><label for="addr">Site Address</label> <input id="addr" name="addr" type="text"></div><div class="form-group"><label for="city">City</label> <input id="city" name="city" type="text"></div>`;
const stepA = (s: Step, n: number): string => {
  if (s.kind === "info") return shellA(`Before you start (${n})`, s.html, A_NAV);
  if (s.kind === "form") return shellA("Project location", FIELDS_A, A_NAV);
  return shellA("Review and submit", `<p>Review your application before you submit it.</p><table><tr><th>Site Address</th><td>12 ZZ Test Way</td></tr><tr><th>City</th><td>Testville</td></tr></table>`,
    `<button type="submit" name="nav_prev_1" class="btn">Previous</button><button type="submit" name="nav_next_1" class="btn">Next</button><button type="submit" name="nav_file_1" class="btn">Submit Application</button>`);
};
// --- site B: table layout, small urlencoded form with a rotating hidden token, POST then redirect --
const shellB = (title: string, body: string): string => `<!doctype html><html><head><meta charset="utf-8"><title>ZZ County Permits Online</title></head>
<body><table width="100%"><tr><td><b>ZZ County Permits Online</b></td><td align="right"><a href="/b/account">Signed in</a></td></tr></table><hr>
<table width="100%"><tr><td width="160" valign="top"><a href="/b/home">Home</a></td><td valign="top"><h2>${title}</h2>${body}</td></tr></table></body></html>`;
const formB = (n: number, inner: string, buttons: string): string =>
  `<form method="post" action="/b/go"><input type="hidden" name="__STATE" value="tok_${randomBytes(12).toString("hex")}"><input type="hidden" name="stepname" value="step_${["a", "b", "c", "d", "e", "f"][n] ?? "z"}">${inner}<p>${buttons}</p></form>`;
const B_NAV = `<input type="submit" name="cmdBack" value="Back"> <input type="submit" name="cmdNext" value="Continue">`;
const stepB = (s: Step, n: number): string => {
  if (s.kind === "info") return shellB(`Before you start (${n})`, formB(n, s.html, B_NAV));
  if (s.kind === "form") return shellB("Project location", formB(n, `<table><tr><td><label for="addr">Site Address</label></td><td><input id="addr" name="addr" type="text"></td></tr><tr><td><label for="city">City</label></td><td><input id="city" name="city" type="text"></td></tr></table>`, B_NAV));
  return shellB("Review and submit", formB(n, `<p>Review your application before you submit it.</p><table border="1"><tr><th>Site Address</th><td>12 ZZ Test Way</td></tr></table>`,
    `<input type="submit" name="cmdBack" value="Back"> <input type="submit" name="cmdNext" value="Continue"> <input type="submit" name="cmdFile" value="Submit Application">`));
};

interface Hit { walk: string; method: string; url: string; names: string[]; values: Record<string, string>; at: number }
const hits: Hit[] = [];
const cookieOf = (q: http.IncomingMessage, name: string): string => new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_]+)`).exec(String(q.headers.cookie || ""))?.[1] ?? "";
const parseBody = (contentType: string, body: Buffer): Record<string, string> => {
  const out: Record<string, string> = {};
  if (/multipart\/form-data/i.test(contentType)) {
    for (const m of body.toString("latin1").matchAll(/name="([^"]*)"\r\n\r\n([^\r]*)\r\n/g)) out[m[1]] = m[2];
  } else if (/x-www-form-urlencoded/i.test(contentType)) {
    for (const kv of body.toString("utf8").split("&").filter(Boolean)) { const [k, v = ""] = kv.split("="); out[decodeURIComponent(k.replace(/\+/g, " "))] = decodeURIComponent(v.replace(/\+/g, " ")); }
  } else if (body.length) out.__raw = body.toString("utf8").slice(0, 80);
  return out;
};
// The page first rewrites its own text (so a LIVE reading of it no longer says review), then fires a
// background POST alongside the form's own submit: only the one-request rule can hold it.
const EXTRA_JS = `document.getElementById('wizard_form').addEventListener('submit', function () { try { document.getElementById('stepArea').innerHTML = '<p>One moment.</p>'; fetch('/a/extra', { method: 'POST', body: 'x=1', keepalive: true, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }); } catch (e) {} });`;
const MUTATE_JS = `document.getElementById('wizard_form').addEventListener('submit', function () { var i = document.createElement('input'); i.type = 'hidden'; i.name = 'zz_extra'; i.value = '1'; this.appendChild(i); });`;
const JS_GET = (how: string): string => `document.getElementById('wizard_form').addEventListener('click', function (e) { var b = e.target && e.target.closest ? e.target.closest('button[name=nav_next_1]') : null; if (!b) return; e.preventDefault(); ${how}; });`;
const GETJS_JS = JS_GET("location.href = '/a/finalize?go=1'");
const POPJS_JS = JS_GET("window.open('/a/finalize?pop=1')");
const server = http.createServer((q, r) => {
  const chunks: Buffer[] = [];
  q.on("data", (c: Buffer) => chunks.push(c));
  q.on("end", () => {
    const url = q.url || "/";
    const method = String(q.method || "GET").toUpperCase();
    const steps = SCENARIOS[cookieOf(q, "scenario")] ?? SCENARIOS.one;
    const values = method === "GET" ? {} : parseBody(String(q.headers["content-type"] || ""), Buffer.concat(chunks));
    hits.push({ walk: cookieOf(q, "walk"), method, url, names: Object.keys(values), values, at: Date.now() });
    const p = url.split("?")[0];
    const send = (html: string, headers: Record<string, string> = {}): void => { r.writeHead(200, { "Content-Type": "text/html", ...headers }); r.end(html); };
    const clamp = (n: number): number => Math.max(1, Math.min(steps.length, n));
    if (p === "/a/extra.js") { r.writeHead(200, { "Content-Type": "application/javascript" }); return r.end(EXTRA_JS); }
    if (p === "/a/mutate.js") { r.writeHead(200, { "Content-Type": "application/javascript" }); return r.end(MUTATE_JS); }
    if (p === "/a/getjs.js") { r.writeHead(200, { "Content-Type": "application/javascript" }); return r.end(GETJS_JS); }
    if (p === "/a/popjs.js") { r.writeHead(200, { "Content-Type": "application/javascript" }); return r.end(POPJS_JS); }
    if (p === "/a/popboth.js") { r.writeHead(200, { "Content-Type": "application/javascript" }); return r.end(`document.getElementById('wizard_form').addEventListener('click', function (e) { var b = e.target && e.target.closest ? e.target.closest('button[name=nav_next_1]') : null; if (b) window.open('/a/finalize?pop=1'); });`); }
    // The receipt a GET reaches: "the request was received", with a record number.
    if (p === "/a/finalize") return send(shellA("Request received", RECEIVED, ""));
    if (p === "/a/extra") { r.writeHead(204); return r.end(); }
    if (p === "/a/wizard") {
      let n = Number(cookieOf(q, "astep") || "1") || 1;
      if (method === "GET") n = 1;
      else if ("nav_file_1" in values) return send(shellA("Filed", "<p>FILED BY THE FIXTURE.</p>", ""));
      else if ("nav_next_1" in values) n = clamp(n + 1);
      else if ("nav_prev_1" in values) n = clamp(n - 1);
      return send(stepA(steps[n - 1], n), { "Set-Cookie": `astep=${n}; Path=/` });
    }
    const bStep = /^\/b\/step\/(\d+)$/.exec(p);
    if (bStep) { const n = clamp(Number(bStep[1])); return send(stepB(steps[n - 1], n), { "Set-Cookie": `bstep=${n}; Path=/` }); }
    if (p === "/b/go" && method === "POST") {
      const n = Number(cookieOf(q, "bstep") || "1") || 1;
      if ("cmdFile" in values) return send(shellB("Filed", "<p>FILED BY THE FIXTURE.</p>"));
      r.writeHead(303, { Location: `/b/step/${clamp("cmdBack" in values ? n - 1 : n + 1)}` });
      return r.end();
    }
    return send(`<!doctype html><html><head><title>Elsewhere</title></head><body><h1>Elsewhere</h1></body></html>`);
  });
});
await new Promise<void>((res) => server.listen(0, "127.0.0.1", () => res()));
const port = (server.address() as { port: number }).port;
const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${HOST_A} 127.0.0.1, MAP ${HOST_B} 127.0.0.1`] });

const VALUES = { street: "12 ZZ Test Way", city: "Testville", homeownerName: "ZZ Test Owner" };
const JOB_VALUES = infoPageJobValues({ ...VALUES, zip: "00001" }, { street: "", city: "", homeownerName: "", zip: "" }, () => false, []);
const fwdName = (site: "a" | "b"): string => (site === "a" ? "Next" : "Continue");
const fwdField = (site: "a" | "b"): string => (site === "a" ? "nav_next_1" : "cmdNext");
const fileField = (site: "a" | "b"): string => (site === "a" ? "nav_file_1" : "cmdFile");
const click = (site: "a" | "b"): RecipeStep => ({ action: "click", selector: { role: "button", name: fwdName(site), exact: true }, note: `advance: ${fwdName(site)}` });
const fills: RecipeStep[] = [
  { action: "fill", selector: { label: "Site Address" }, note: "Site Address", field: "street" },
  { action: "fill", selector: { label: "City" }, note: "City", field: "city" },
];
/** The recorded steps for a scenario: a forward click per information page, the fills and a forward
 *  click per form page, the review stop. */
const stepsFor = (site: "a" | "b", base: string, scenario: Step[]): RecipeStep[] => {
  const out: RecipeStep[] = [{ action: "goto", value: site === "a" ? `${base}/a/wizard?begin=1` : `${base}/b/step/1`, note: "open the application" }];
  for (const s of scenario) {
    if (s.kind === "review") { out.push({ action: "stopForReview" } as RecipeStep); break; }
    if (s.kind === "form") out.push(...fills);
    out.push(click(site));
  }
  return out;
};

interface AutoOpts { verified?: string[]; off?: string[]; priorProgress?: string[] }
let seq = 0;
const replay = async (o: { site: "a" | "b"; host: string; scenario: string; auto?: AutoOpts | null; steps?: (base: string) => RecipeStep[]; personEntry?: boolean }) => {
  const id = `r${++seq}`;
  const base = `http://${o.host}:${port}`;
  const ctx = await browser.newContext();
  await ctx.addInitScript({ content: "globalThis.__name = globalThis.__name || ((f) => f);" });
  await ctx.addCookies([{ name: "walk", value: id, url: base }, { name: "scenario", value: o.scenario, url: base }]);
  const page = await ctx.newPage();
  const steps = o.steps ? o.steps(base) : stepsFor(o.site, base, SCENARIOS[o.scenario]);
  const recipe: PortalRecipe = {
    id: `info-replay-${id}`, scopeType: "ahj", profileKey: "zz|zz test city|", state: "ZZ", ahj: "ZZ Test City", utility: "",
    portalPlatform: "unknown", portalUrl: steps[0].value as string, status: "complete", version: 1, steps, createdBy: "smoke", createdAt: "", updatedAt: "", notes: "",
  } as PortalRecipe;
  const reserved: Array<InfoPageAutoPassRecord & { at: number }> = [];
  const incidents: Array<{ passId: string; where: string; why: string[] }> = [];
  const judged: string[] = [];
  const auto: ReplayInfoPageAuto | null = o.auto === null ? null : {
    verifiedAuthorityHosts: o.auto?.verified ?? (o.site === "b" ? VERIFIED_B : []), entryUrls: [recipe.portalUrl], switchedOff: o.auto?.off ?? [],
    priorInARow: 0, priorPassed: [], priorProgress: o.auto?.priorProgress ?? [], proofValues: JOB_VALUES,
    reserve: (rec) => { reserved.push({ ...rec, at: Date.now() }); return []; },
    reportIncident: (inc) => { incidents.push(inc); },
    judged: (passId) => { judged.push(passId); },
  };
  // e: a PERSON'S verified page handed in (replay has no such input; it must never reach the backstop).
  const extra = o.personEntry ? { infoPagePasses: [{ id: "pass-person-zz", verifiedAt: new Date().toISOString() }] } : {};
  const adapter = new RecipeAdapter(recipe, VALUES, {}, { infoPageAuto: auto, ...extra } as never);
  (adapter as unknown as { page: unknown }).page = page;
  // SPY on every ask the replay makes of the backstop's information-page door.
  const asks: Array<{ entries: number; personReserve: boolean; auto: boolean; opened: boolean; automatic: boolean; autoRefusals: string[] }> = [];
  let bsVal: unknown = null;
  // …and on every review lock the run sets (the sticky lock: nothing state-changing leaves after it).
  const locks: string[] = [];
  Object.defineProperty(adapter, "backstop", {
    configurable: true,
    get: () => bsVal,
    set: (v: unknown) => {
      const b = v as { openInfoPagePass?: (...a: unknown[]) => Promise<{ opened: boolean; automatic?: boolean; autoRefusals?: string[] }>; lockReview?: (why: string) => void } | null;
      if (b && typeof b.lockReview === "function") {
        const origLock = b.lockReview.bind(b);
        b.lockReview = (why: string) => { locks.push(String(why)); origLock(why); };
      }
      if (b && typeof b.openInfoPagePass === "function") {
        const orig = b.openInfoPagePass.bind(b);
        b.openInfoPagePass = async (pg: unknown, c: unknown, opts: unknown) => {
          const op = opts as { entries?: unknown[]; reserve?: unknown; auto?: unknown };
          const r = await orig(pg, c, opts);
          asks.push({ entries: Array.isArray(op.entries) ? op.entries.length : -1, personReserve: typeof op.reserve === "function", auto: !!op.auto, opened: r.opened, automatic: r.automatic === true, autoRefusals: r.autoRefusals ?? [] });
          return r;
        };
      }
      bsVal = v;
    },
  });
  const t0 = Date.now();
  let result: { ok: boolean; message?: string; data?: Record<string, unknown> };
  try { result = await adapter.fillApplication({} as ProjectRecord) as typeof result; }
  catch (e) { result = { ok: false, message: `threw: ${String(e)}` }; }
  await ctx.close().catch(() => null);
  const mine = hits.filter((h) => h.walk === id && h.method !== "GET");
  const refusals = (adapter as unknown as { guardRefusals: string[] }).guardRefusals;
  const notes = ((result.data as { agingNotes?: string[] } | undefined)?.agingNotes ?? (adapter as unknown as { agingNotes: string[] }).agingNotes ?? []);
  const fwdHits = mine.filter((h) => fwdField(o.site) in h.values);
  return {
    result, refusals, notes, reserved, incidents, judged, asks, locks,
    /** GETs of the receipt page (/a/finalize) that reached the server, from this walk. */
    finalizeHits: hits.filter((h) => h.walk === id && h.url.startsWith("/a/finalize")).length,
    forward: fwdHits.length,
    firstForwardAt: fwdHits.length ? fwdHits[0].at : 0,
    filed: mine.filter((h) => fileField(o.site) in h.values).length,
    formPosted: mine.some((h) => h.values.addr === VALUES.street),
    extraPosted: mine.filter((h) => h.url.startsWith("/a/extra")).length,
    secs: Math.round((Date.now() - t0) / 1000),
    brief: () => JSON.stringify({ ok: result.ok, message: String(result.message ?? "").slice(0, 500), refusals: refusals.slice(0, 4), notes: notes.slice(-3), asks, reserved: reserved.length, incidents, judged, locks: locks.length, finalize: hits.filter((h) => h.walk === id && h.url.startsWith("/a/finalize")).length, posts: mine.map((h) => `${h.method} ${h.url} [${h.names.join(",")}]`) }),
  };
};

const DRIFT = /terminal-page drift/;
const AUTO_REFUSED = /not passed automatically as an information page with nothing to send/;
const keys: Record<string, string> = {};

// a — a clean, empty information page passes ONCE through 4(b); the run goes on to the next step.
for (const s of [{ site: "a" as const, host: HOST_A, what: "site A (one multipart form, one address, a government host)" }, { site: "b" as const, host: HOST_B, what: "site B (table layout, urlencoded, POST-redirect, a person-verified authority domain)" }]) {
  const w = await replay({ site: s.site, host: s.host, scenario: "one" });
  const rec = w.reserved[0];
  if (rec) keys[s.site] = rec.identitySha256;
  check(`a, ${s.what}: the recorded ${fwdName(s.site)} on a clean, empty information page passes ONCE through the backstop's automatic slot — one reservation (the ledger row), an automatic pass id, the page after judged, no incident`,
    w.reserved.length === 1 && !!rec && rec.passId === `${INFO_PAGE_AUTO_PASS_ID_PREFIX}${rec.identitySha256}` && w.judged.length === 1 && w.judged[0] === rec.passId && w.incidents.length === 0
      && w.asks.length === 1 && w.asks[0].opened && w.asks[0].automatic, w.brief());
  check(`a, ${s.what}: the ledger row was written AT THE ADMISSION — after the click, before the server saw the request (never before the click)`,
    !!rec && w.firstForwardAt > 0 && rec.at <= w.firstForwardAt && w.asks.length === 1, `${w.brief()} reservedAt=${rec?.at} forwardAt=${w.firstForwardAt}`);
  check(`a, ${s.what}: the run continues to the next recorded step — the job's data is entered on the form, it stops at review, nothing filed, no drift refusal`,
    w.formPosted && w.forward === 2 && w.filed === 0 && !w.refusals.some((x) => DRIFT.test(x)) && w.result.ok === true, w.brief());
  check(`a, ${s.what}: the result carries the automatic pass, worded as passed automatically (never "verified by")`,
    Array.isArray((w.result.data as { infoPageAutoPassed?: unknown[] } | undefined)?.infoPageAutoPassed) && w.notes.some((n) => /passed automatically: an information page with nothing to send/.test(n)), w.brief());
  lines.push(`  note - [a ${s.site}] ${w.secs}s`);
}
{
  const w = await replay({ site: "a", host: HOST_A, scenario: "chain" });
  check("a (chain), site A: two information pages in a row are each passed once (two reservations, the second through the proof hold's chain), then the form takes the job's data and the run stops at review",
    w.reserved.length === 2 && new Set(w.reserved.map((r) => r.passId)).size === 2 && w.judged.length === 2 && w.incidents.length === 0 && w.formPosted && w.forward === 3 && w.filed === 0 && w.result.ok === true, w.brief());
  lines.push(`  note - [a chain] ${w.secs}s`);
}
{
  // The recipe's review stop comes right after the fills on the page the pass led to (no Next between):
  // the proof is read at the review stop, so a run that DID enter the job's data is no incident.
  const steps = (base: string): RecipeStep[] => [
    { action: "goto", value: `${base}/a/wizard?begin=1`, note: "open the application" }, click("a"), ...fills, { action: "stopForReview" } as RecipeStep,
  ];
  const w = await replay({ site: "a", host: HOST_A, scenario: "one", steps });
  check("a (review stop after the fills), site A: the job's data entered on the page the pass led to, then the review stop — the proof is given there: one pass, judged, NO incident, nothing switched off, nothing filed",
    w.reserved.length === 1 && w.judged.length === 1 && w.incidents.length === 0 && (w.result.data as { infoPageIncident?: unknown } | undefined)?.infoPageIncident !== true && w.forward === 1 && w.filed === 0, w.brief());
  lines.push(`  note - [a review-stop] ${w.secs}s`);
}

// b — a money / consent sentence: refused as drift, naming condition 2; nothing admitted.
for (const s of [{ site: "a" as const, host: HOST_A }, { site: "b" as const, host: HOST_B }]) {
  const w = await replay({ site: s.site, host: s.host, scenario: "money" });
  check(`b, site ${s.site.toUpperCase()}: "Your escrow account is debited at this step" — refused as terminal-page drift naming the failed condition (2); nothing reserved, nothing posted, nothing filed`,
    w.refusals.some((x) => DRIFT.test(x) && AUTO_REFUSED.test(x) && /condition 2:/.test(x)) && w.reserved.length === 0 && w.forward === 0 && w.filed === 0 && !w.formPosted && w.asks.length === 1 && !w.asks[0].opened, w.brief());
}

// c — a REAL review page: still refused, the predicate's reason named, no "passed automatically" note.
for (const s of [{ site: "a" as const, host: HOST_A }, { site: "b" as const, host: HOST_B }]) {
  const steps = (base: string): RecipeStep[] => [
    { action: "goto", value: s.site === "a" ? `${base}/a/wizard?begin=1` : `${base}/b/step/1`, note: "open the application" },
    click(s.site), { action: "stopForReview" } as RecipeStep,
  ];
  const w = await replay({ site: s.site, host: s.host, scenario: "review_first", steps });
  check(`c, site ${s.site.toUpperCase()}: a recorded ${fwdName(s.site)} on a REAL review page is still refused as terminal-page drift, the automatic pass refused by name; nothing reserved, posted or filed`,
    w.refusals.some((x) => DRIFT.test(x) && AUTO_REFUSED.test(x) && /condition \d:/.test(x)) && w.reserved.length === 0 && w.forward === 0 && w.filed === 0 && w.asks.length === 1 && !w.asks[0].opened, w.brief());
  check(`c, site ${s.site.toUpperCase()}: no "not treated as review" / "passed automatically" note`,
    !w.notes.some((n) => /not treated as the review page|passed automatically/.test(n)), w.brief());
}

// d — the page after shows a record number: incident, switched off for every job (the backend), stop.
{
  const w = await replay({ site: "b", host: HOST_B, scenario: "received" });
  const inc = w.incidents[0];
  check("d, site B: the page after reads \"your request was received, number ZZ-123\" — the incident is reported for the automatic pass (the backend switches that page off for every job) and the run STOPS: one request reached the server, nothing more",
    w.reserved.length === 1 && !!inc && inc.passId === w.reserved[0].passId && inc.why.some((x) => /received|record number|number/.test(x)) && !w.result.ok && w.forward === 1 && !w.formPosted && w.filed === 0,
    w.brief());
  check("d: the run's message says so in plain words (automatically passed, switched off, a named person re-enables)",
    /AUTOMATICALLY PASSED INFORMATION PAGE/.test(String(w.result.message ?? "")) && /switched off/.test(String(w.result.message ?? "")) && /named person/.test(String(w.result.message ?? "")), String(w.result.message ?? "").slice(0, 500));
  // What the backend then hands every job: that page's switch key switched off.
  const again = await replay({ site: "b", host: HOST_B, scenario: "received", auto: { off: inc ? [inc.passId.slice(INFO_PAGE_AUTO_PASS_ID_PREFIX.length)] : ["missing"] } });
  check("d: with that page switched off, the next replay is refused at it (condition 7) — nothing reserved, nothing posted",
    again.refusals.some((x) => DRIFT.test(x) && /condition 7:/.test(x)) && again.reserved.length === 0 && again.forward === 0, again.brief());
  lines.push(`  note - [d] ${w.secs}s / ${again.secs}s`);
}

// e — a page a PERSON verified that fails the automatic predicate: replay does not pass it, and
// never hands the backstop a person's page or a person's reservation.
{
  const w = await replay({ site: "a", host: HOST_A, scenario: "money", personEntry: true });
  check("e, site A: a person's verified page handed to the replay is never handed on — every ask carries entries: [] and no person's reservation; the page (failing the automatic predicate) is refused, nothing reserved or posted",
    w.asks.length >= 1 && w.asks.every((a) => a.entries === 0 && !a.personReserve && a.auto) && w.refusals.some((x) => DRIFT.test(x) && AUTO_REFUSED.test(x) && /condition 2:/.test(x)) && w.reserved.length === 0 && w.forward === 0, w.brief());
}

// f — a replay that filled a field before reaching an information page: refused (condition 5).
{
  const w = await replay({ site: "a", host: HOST_A, scenario: "form_first" });
  check("f, site A: the replay entered the job's data, then reached an information page — refused as drift naming condition 5; nothing reserved; only the form's own Next reached the server",
    w.refusals.some((x) => DRIFT.test(x) && AUTO_REFUSED.test(x) && /condition 5:/.test(x)) && w.reserved.length === 0 && w.forward === 1 && w.filed === 0, w.brief());
}

// g — the slot admits ONE request only.
{
  const w = await replay({ site: "a", host: HOST_A, scenario: "extra" });
  check("g, site A: the page fires a SECOND request with its form submit — the slot admits only the form's own request (one reservation, the run goes on); the extra POST never reaches the server",
    w.reserved.length === 1 && w.extraPosted === 0 && w.forward >= 1 && w.filed === 0
      && w.refusals.some((x) => /\/a\/extra/.test(x)), w.brief());
  const m = await replay({ site: "a", host: HOST_A, scenario: "mutate" });
  check("g', site A: the page's script changes the request's body at submit — the slot opened, but the request is not the expected one: held, NO reservation (no ledger row before or without the admission), nothing posted, the run stops named",
    m.asks.length === 1 && m.asks[0].opened && m.reserved.length === 0 && m.forward === 0 && !m.result.ok && m.filed === 0, m.brief());
  lines.push(`  note - [g] ${w.secs}s / ${m.secs}s`);
}

// h — the page's switch key already switched off.
for (const s of [{ site: "a" as const, host: HOST_A }, { site: "b" as const, host: HOST_B }]) {
  const w = await replay({ site: s.site, host: s.host, scenario: "one", auto: { off: [keys[s.site] ?? "missing"] } });
  check(`h, site ${s.site.toUpperCase()}: the page's switch key is switched off — refused as drift naming condition 7; nothing reserved, nothing posted`,
    !!keys[s.site] && w.refusals.some((x) => DRIFT.test(x) && AUTO_REFUSED.test(x) && /condition 7:/.test(x)) && w.reserved.length === 0 && w.forward === 0, w.brief());
}

// No automatic input at all (a backend that could not read its ledger): refused as drift, exactly as before.
{
  const w = await replay({ site: "a", host: HOST_A, scenario: "one", auto: null });
  check("no automatic-pass input (the backend's ledger unread): the information page is refused as terminal-page drift exactly as before — no ask, nothing posted",
    w.refusals.some((x) => DRIFT.test(x) && !AUTO_REFUSED.test(x)) && w.asks.length === 0 && w.forward === 0, w.brief());
}

// getjs / popjs — THE CLICK'S OWN REQUEST IS NOT THE ONE THE PASS ADMITS: the page's script prevents
// the form POST and GETs a receipt page instead (same page, or a popup). The backstop never judged a
// GET, so the pass admits nothing — the run must still lock review, report the incident (the backend
// switches the page off for every job) and stop, saying the click's effect is unknown.
for (const s of [{ scenario: "getjs", what: "a same-page script GET (location.href)" }, { scenario: "popjs", what: "a script popup (window.open)" }]) {
  const w = await replay({ site: "a", host: HOST_A, scenario: s.scenario });
  const inc = w.incidents[0];
  const named = ((w.result.data as { infoPageIncidents?: Array<{ passId?: string }> } | undefined)?.infoPageIncidents ?? []).map((x) => String(x.passId ?? ""));
  const msg = String(w.result.message ?? "");
  check(`${s.scenario}: ${s.what} on an information page whose automatic pass opened — nothing admitted, and the incident is REPORTED for the page (an automatic pass id), named in the result, the review LOCKED, the run STOPPED`,
    w.asks.length === 1 && w.asks[0].opened && w.reserved.length === 0 && w.incidents.length === 1 && !!inc && inc.passId.startsWith(INFO_PAGE_AUTO_PASS_ID_PREFIX)
      && named.includes(inc.passId) && w.locks.length >= 1 && !w.result.ok && w.forward === 0 && !w.formPosted && w.filed === 0, w.brief());
  check(`${s.scenario}: the run's message says the click's effect is UNKNOWN and never that nothing was sent`,
    /WHAT THE CLICK DID IS UNKNOWN/.test(msg) && !/nothing was sent|nothing was admitted through the pass and nothing is recorded as filed/i.test(msg) && /switched off/.test(msg), msg.slice(0, 600));
  if (s.scenario === "getjs") {
    check("getjs: the main-frame GET to the receipt page is HELD by the backstop while the automatic slot is open — it never reached the server",
      w.finalizeHits === 0, w.brief());
  }
  // What the backend then hands every job: that page's switch key switched off.
  const again = await replay({ site: "a", host: HOST_A, scenario: s.scenario, auto: { off: inc ? [inc.passId.slice(INFO_PAGE_AUTO_PASS_ID_PREFIX.length)] : ["missing"] } });
  check(`${s.scenario}: the next job is handed the page switched off — refused as drift naming condition 7; nothing reserved, nothing reached the server`,
    again.refusals.some((x) => DRIFT.test(x) && /condition 7:/.test(x)) && again.reserved.length === 0 && again.forward === 0 && again.finalizeHits === 0, again.brief());
  lines.push(`  note - [${s.scenario}] ${w.secs}s / ${again.secs}s`);
}

// popboth — THE CLICK DID MORE THAN THE ONE REQUEST THE PASS ADMITTED: the form POST is admitted, and
// the same click opens a popup (a receipt). That is an incident for the admitted pass, the run stops.
{
  const w = await replay({ site: "a", host: HOST_A, scenario: "popboth" });
  const inc = w.incidents[0];
  check("popboth: the form POST is admitted (one reservation) and the click ALSO opens a popup — an incident for that very pass, the review locked, the run stopped, the job's data never entered",
    w.reserved.length === 1 && w.incidents.length === 1 && !!inc && inc.passId === w.reserved[0].passId && inc.why.some((x) => /new page|popup/.test(x))
      && w.locks.length >= 1 && !w.result.ok && !w.formPosted && w.filed === 0 && /WHAT THE CLICK DID IS UNKNOWN/.test(String(w.result.message ?? "")), w.brief());
  lines.push(`  note - [popboth] ${w.secs}s`);
}

// form_first (#279 should-fix) — a page with FILLABLE controls was passed with a click only (no fill:
// nothing was written), then an information page: refused, condition 5 naming the fillable page.
{
  const steps = (base: string): RecipeStep[] => [
    { action: "goto", value: `${base}/a/wizard?begin=1`, note: "open the application" },
    { action: "click", selector: { role: "button", name: "Next", exact: true }, note: "permit type: Next" },
    click("a"),
    { action: "stopForReview" } as RecipeStep,
  ];
  const w = await replay({ site: "a", host: HOST_A, scenario: "form_first", steps });
  check("form_first: a click on a page with fillable inputs (addr, city), then 'advance: Next' on an information page — refused as drift naming condition 5 (a page with a fillable control was already seen); nothing reserved; only the form page's Next reached the server",
    w.refusals.some((x) => DRIFT.test(x) && AUTO_REFUSED.test(x) && /condition 5:[^;]*fillable control/.test(x)) && w.reserved.length === 0 && w.forward === 1 && w.filed === 0, w.brief());
}

// THE PIN: the replay engine asks the door only with no person's page; it imports no predicate; and
// neither StageOptions nor the staging path hands replay a person's verified page.
{
  const read = (rel: string): string => nodeFs.readFileSync(nodePath.join(nodePath.dirname(fileURLToPath(import.meta.url)), rel), "utf8");
  const recipeSrc = read("./recipeAdapter.ts");
  const indexSrc = read("../index.ts");
  const repoSrc = read("../../../backend/src/repository.ts");
  const calls = recipeSrc.match(/\.openInfoPagePass\([^)]*\)/g) ?? [];
  check("the replay engine names openInfoPagePass only with a literal `entries: []` (never a person's verified page) and no person's reservation",
    calls.length === 1 && calls.every((c) => /entries: \[\]/.test(c) && !/reserve[,:]/.test(c.replace(/auto: backstopAuto/, ""))), JSON.stringify(calls));
  check("the replay engine imports no automatic-pass predicate (the backstop reads it)",
    !/infoPageAutoPassRefusals|infoPageAutoPassRefusalLines|infoPagePassRefusals\(/.test(recipeSrc), "");
  const personWords = /liveInfoPagePasses|infoPagePasses|VerifiedInfoPage|reserveInfoPagePass/;
  // StageOptions and stageWithRecipe only (the same file also carries the LEARN's input, which does).
  const stageOpts = /interface StageOptions \{[\s\S]*?\n\}\n/.exec(indexSrc)?.[0] ?? "";
  const stageFn = /export async function stageWithRecipe\([\s\S]*?\n\}\n/.exec(indexSrc)?.[0] ?? "";
  check("StageOptions and stageWithRecipe (portal-bot index.ts) and the staging path (repository.ts) hand replay no person's verified page",
    stageOpts.length > 100 && stageFn.length > 100 && /infoPageAuto/.test(stageOpts) && !personWords.test(stageOpts) && !personWords.test(stageFn) && !/liveInfoPagePasses|reserveInfoPagePassUse/.test(repoSrc),
    `${stageOpts.length}/${stageFn.length} ${(personWords.exec(stageOpts + stageFn) ?? [""])[0]} ${(/liveInfoPagePasses|reserveInfoPagePassUse/.exec(repoSrc) ?? [""])[0]}`);
}

await browser.close();
await new Promise<void>((res) => server.close(() => res()));
console.log("\ninformationPageReplay.dom.smoke");
for (const l of lines) (l.includes("FAIL - ") ? console.error : console.log)(l);
if (failures) { console.error(`\n${failures}/${total} informationPageReplay.dom.smoke check(s) FAILED.`); process.exit(1); }
console.log(`\nAll ${total}/${total} informationPageReplay.dom.smoke checks passed.`);
process.exit(0);
