// THE PROCESS LOOKUP READS A CITY'S WALLED AND DIGITAL-SUBMITTAL PAGES (owner, 2026-11-29: "if it's
// on the server, or on my pc for now. We'll just need to fix them to be dependable").
//
// Two live findings, reproduced on SYNTHETIC zzfixture hosts served from 127.0.0.1 (no public
// network, no Chromium — the browser rung is an injected launcher whose "window" asks the same local
// server, which serves the page only to it):
//   (i)   an official (government-host) page that 403s to the plain read is read by the one-window
//         rung, and its submission facts are recorded with quotes;
//   (ii)  the same wall on a NON-government host is not escalated (third-party hosts stay plain-only);
//   (iii) a challenge / "no automated access" answer is recorded as refused: no window, no retry, and
//         a window refused once on a host gets no second window there;
//   (iv)  a solar packet page that lists only a counter address links a digital-submittal page that
//         describes email-then-portal steps: the channel recorded is email_then_portal, with its steps
//         and quotes, and the counter fact is kept as outranked;
//   (v)   at most 3 digital-submittal follow-ups per lookup;
//   (vi)  no display -> the same rung runs headless, and the read records which ran;
//   (vii) a quote not present in the fetched bytes is rejected.
//
// Run: npx tsx backend/test/agencyPageWalledAndDigital.test.ts
// (No ./_isolate: its offline fetch refuses every non-loopback name, and these hosts are names. The
// test dispatcher below answers EVERY name with 127.0.0.1, so nothing here can reach the network; no
// database is opened.)
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Agent, setGlobalDispatcher } from "undici";
import type { DocumentBrowserLauncher, DocumentBrowserSession } from "../src/documentFetch";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "apwd-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.AUTOPILOT_LOG_FILE = "";
delete process.env.DOCUMENT_FETCH_BROWSER;
delete process.env.DOCUMENT_FETCH;
delete process.env.ANTHROPIC_API_KEY;
process.env.DOCUMENT_FETCH_HEADLESS = "0";

let failures = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); console.log(`  ok   - ${name}`); } catch (e) { failures++; console.error(`  FAIL - ${name}\n         ${(e as Error).message}`); }
};

// ── The synthetic sites ──────────────────────────────────────────────────────────────────────
const WALL = "<html><head><title>Access denied</title></head><body>Access denied. Error code 1020. Ray ID: 8f3b21c0de9a0001</body></html>";
const CHALLENGE = '<html><body><h1>Verify you are human</h1><div class="cf-turnstile"></div></body></html>';
const page = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body><main>${body}</main></body></html>`;
const requests: Array<{ host: string; path: string; browser: boolean }> = [];
let PORT = 0;
const H = {
  city: "zzfixture-city.wa.gov",
  vendor: "zzfixture-vendor.example.com",
  town: "zzfixture-town.or.gov",
  county: "zzfixture-county.co.gov",
  valley: "zzfixture-valley.wa.gov",
  cdn: "zzfixture-cdn.example.com",
  docs: "zzfixture-docs.wa.gov",
  many: "zzfixture-many.wa.gov",
};
const at = (host: string, p: string) => `http://${host}:${PORT}${p}`;
const SERVICES = () => page("Permit Services", [
  "<h1>Permit Services</h1>",
  `<p>All building permit applications are submitted online. Upload your plans through the <a href="${at(H.city, "/permit-center")}">Online Permit Center</a> once your account is set up.</p>`,
  "<p>Every PDF file name must start with the project address.</p>",
  "<p>Electrical permits are issued by the state Department of Labor and Industries, not the city.</p>",
].join(""));
const PACKET = () => page("Solar Permit Packet", [
  "<h1>Residential Solar Permit Packet</h1>",
  "<p>Bring the completed application and two sets of plans to the permit counter at City Hall, 100 Main Street.</p>",
  `<p>See also <a href="${at(H.valley, "/codes/digital-plan-submittal/")}">Digital Plan Submittal</a>.</p>`,
].join(""));
const DIGITAL = () => page("Digital Plan Submittal", [
  "<h1>Digital Plan Submittal</h1>",
  "<p>To submit digitally, email the completed application to codes@zzfixture-valley.wa.gov and ask to submit digitally.</p>",
  `<p>Staff will create the record in the <a href="${at(H.valley, "/permit-center")}">Online Permit Center</a> and email you an account access code.</p>`,
  "<p>Upload one flattened, unlocked PDF per document to the Plan Upload line, named by its content.</p>",
  "<p>Pay the fees online. No paper copies are required once you submit digitally.</p>",
].join(""));
const MANY_LINKS = () => page("Building", [1, 2, 3, 4, 5].map((n) => `<p><a href="${at(H.valley, `/e-plan-${n}`)}">Electronic plan review ${n}</a></p>`).join(""));

function route(host: string, p: string, browser: boolean): { status: number; type: string; body: string; server?: string; location?: string } {
  const walled = (ok: { type: string; body: string }) => browser ? { status: 200, ...ok } : { status: 403, type: "text/html", body: WALL, server: "cloudflare" };
  if (host === H.docs && p === "/building") return { status: 200, type: "text/html", body: page("Building", `<p><a href="${at(H.docs, "/DocumentCenter/View/12/Fee-Schedule")}">Building Permit Fee Schedule</a></p>`) };
  if (host === H.docs && p === "/DocumentCenter/View/12/Fee-Schedule") return walled({ type: "application/pdf", body: "%PDF-1.4\n%%EOF" });
  if (host === H.docs && p === "/empty.pdf") return walled({ type: "application/pdf", body: "" });
  if (host === H.docs && p === "/viewer") return walled({ type: "text/html", body: '<html><body style="margin:0"><embed type="application/pdf" src="about:blank"></body></html>' });
  if (host === H.many && ["/about", "/contact", "/permit-submittal"].includes(p)) return walled({ type: "text/html", body: page(`Page ${p}`, "<p>All building permit applications are submitted online through the Online Permit Center.</p>") });
  if (host === H.many && p === "/walled-both") return { status: 403, type: "text/html", body: WALL, server: "cloudflare" };
  if (host === H.many && p === "/fees.pdf") return walled({ type: "application/pdf", body: "%PDF-1.4\n%%EOF" });
  if (host === H.cdn && p === "/go") return { status: 302, type: "text/plain", body: "", location: at(H.city, "/permit-services") };
  if (host === H.city && p === "/permit-services") return browser ? { status: 200, type: "text/html", body: SERVICES() } : { status: 403, type: "text/html", body: WALL, server: "cloudflare" };
  if (host === H.vendor && p === "/permit-services") return browser ? { status: 200, type: "text/html", body: SERVICES() } : { status: 403, type: "text/html", body: WALL, server: "cloudflare" };
  if (host === H.town) return { status: 403, type: "text/html", body: CHALLENGE, server: "cloudflare" };
  if (host === H.county) return browser ? { status: 403, type: "text/html", body: CHALLENGE, server: "cloudflare" } : { status: 403, type: "text/html", body: WALL, server: "cloudflare" };
  if (host === H.valley && p === "/solar-packet") return { status: 200, type: "text/html", body: PACKET() };
  if (host === H.valley && p === "/codes/digital-plan-submittal/") return { status: 200, type: "text/html", body: DIGITAL() };
  if (host === H.valley && p === "/building") return { status: 200, type: "text/html", body: MANY_LINKS() };
  if (host === H.valley && /^\/e-plan-\d$/.test(p)) return { status: 200, type: "text/html", body: page("E-plan", "<p>Electronic plan review is available for residential permits.</p>") };
  return { status: 404, type: "text/plain", body: "Not Found" };
}
const server = http.createServer((req, res) => {
  const host = String(req.headers.host || "").replace(/:\d+$/, "");
  const browser = req.headers["x-zz-browser"] === "1";
  requests.push({ host, path: req.url || "/", browser });
  const r = route(host, req.url || "/", browser);
  res.writeHead(r.status, { "content-type": r.type, ...(r.server ? { server: r.server } : {}), ...(r.location ? { location: r.location } : {}) });
  res.end(r.body);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
PORT = (server.address() as { port: number }).port;
// Every zzfixture name resolves to the local server (a test dispatcher; the production guard is
// unchanged — these exact origins are allowed the way every stub-server suite allows its own).
setGlobalDispatcher(new Agent({ connect: { lookup: (_h: string, o: { all?: boolean }, cb: (e: Error | null, a: unknown, f?: number) => void) => (o?.all ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4)) } as never }));
process.env.DOCUMENT_FETCH_ALLOW_ORIGINS = Object.values(H).map((h) => `http://${h}:${PORT}`).join(",");

const df = await import("../src/documentFetch");
const apr = await import("../src/agencyPageReader");
const sc = await import("../src/submissionChannel");
const ppl = await import("../src/permitProcessLookup");
const { isOfficialSourceHost } = await import("../../shared/src/officialSource");
df._setDocumentFetchPoliteness({ minGapMs: 0, sleep: async () => {} });

/** A fake window: it asks the same local server as a browser would be answered (x-zz-browser). */
function makeLauncher() {
  const state = { launches: 0, headless: [] as boolean[], visits: [] as string[] };
  const ask = async (url: string) => {
    const res = await fetch(url, { headers: { "x-zz-browser": "1" } });
    return { status: res.status, contentType: res.headers.get("content-type") || "", bytes: new Uint8Array(await res.arrayBuffer()), url };
  };
  const launcher: DocumentBrowserLauncher = async (o): Promise<DocumentBrowserSession> => {
    state.launches++;
    state.headless.push(o.headless);
    return {
      async visit(url) { state.visits.push(url); const g = await ask(url); return { status: g.status, html: new TextDecoder().decode(g.bytes), url }; },
      async fetchInPage(url) { return ask(url); },
      async close() {},
    };
  };
  return { launcher, state };
}
const official = (u: string) => isOfficialSourceHost(u, []);
const fresh = () => { df._resetHostPoliteness(); apr._resetPoliteness(); requests.length = 0; };

// ── (i) a government page walled to the plain read, read by the window ─────────────────────────
await check("(i) a government-host page that 403s to the plain read is read by the one-window rung; facts recorded with quotes", async () => {
  fresh();
  const { launcher, state } = makeLauncher();
  const reader = apr.createPageReader({ launcher, minGapMs: 0 });
  const url = at(H.city, "/permit-services");
  const ev = await ppl.readAgencyEvidence(reader, { ahj: "City of Zzfixture", state: "WA", agencyNames: [], citedUrls: [url], agencyCitation: url, resultUrls: [], proposedPortals: [], officialFeeHost: official });
  const pg = ev.pages.find((p) => p.url === url);
  assert.ok(pg?.ok, `the page is read (${pg?.reason})`);
  assert.equal(pg?.browserMode, "headed", "the read records the window that ran");
  assert.equal(state.launches, 1, "exactly one window");
  assert.equal(requests.filter((r) => r.host === H.city && r.path === "/permit-services" && !r.browser).length, 1, "one plain request for the page, no retry");
  const s = ev.submission;
  assert.equal(s?.kind, "portal", `kind portal (${JSON.stringify(s)?.slice(0, 300)})`);
  assert.equal(s?.portalHost?.value, H.city);
  assert.ok(s?.fileRules?.some((r) => /start with the project address/i.test(r.quote)), "the naming rule is recorded");
  assert.equal(s?.electricalIssuer?.by, "state");
  assert.equal(s?.personVerified, false);
  for (const f of [s!.basis!, s!.portalHost!, s!.electricalIssuer!, ...(s!.fileRules ?? [])]) {
    assert.ok(apr.quoteOnPage(f.quote, pg!.text), `quote on the page: ${f.quote}`);
    assert.equal(f.sourceUrl, url);
  }
  assert.ok(!(s?.unread ?? []).length, "nothing left unread");
});

// ── (ii) the same wall on a third-party host ───────────────────────────────────────────────────
await check("(ii) the same wall on a non-government host is not escalated", async () => {
  fresh();
  const { launcher, state } = makeLauncher();
  const reader = apr.createPageReader({ launcher, minGapMs: 0 });
  const pg = await reader.read(at(H.vendor, "/permit-services"), { allowBrowserOn: official });
  assert.equal(pg.ok, false);
  assert.equal(state.launches, 0, "no window on a third-party host");
  assert.match(pg.reason, /only on the authority's own official pages/);
  assert.equal(requests.filter((r) => r.host === H.vendor).length, 1, "one plain request");
});

// ── (iii) a challenge / notice: refused, no window, no retry, no second window ─────────────────
await check("(iii-a) a challenge on the plain read is recorded as refused: no window, no retry", async () => {
  fresh();
  const { launcher, state } = makeLauncher();
  const reader = apr.createPageReader({ launcher, minGapMs: 0 });
  const first = await reader.read(at(H.town, "/permits"), { allowBrowserOn: official });
  const second = await reader.read(at(H.town, "/other"), { allowBrowserOn: official });
  assert.equal(first.ok, false);
  assert.match(first.reason, /challenge/i);
  assert.equal(state.launches, 0, "never escalated into a challenge");
  assert.equal(second.ok, false);
  assert.equal(requests.filter((r) => r.host === H.town).length, 1, "the host is not asked again");
  assert.ok(ppl.readsNeedingAPerson(reader.log).some((r) => r.url === at(H.town, "/permits")), "listed for a person");
});
await check("(iii-b) a wall whose window meets a challenge: refused, and no second window on that host", async () => {
  fresh();
  const { launcher, state } = makeLauncher();
  const reader = apr.createPageReader({ launcher, minGapMs: 0 });
  const first = await reader.read(at(H.county, "/a"), { allowBrowserOn: official });
  const second = await reader.read(at(H.county, "/b"), { allowBrowserOn: official });
  assert.equal(first.ok, false);
  assert.match(first.reason, /challenge/i);
  assert.equal(state.launches, 1, `one window only (got ${state.launches})`);
  assert.equal(second.ok, false);
  assert.equal(requests.filter((r) => r.host === H.county && r.path === "/b").length, 0, "nothing sent for the second page");
});

// ── (iv) the packet lists a counter; its digital-submittal link describes email-then-portal ────
await check("(iv) a counter-only packet linking a digital-submittal page: email_then_portal with steps and quotes", async () => {
  fresh();
  const reader = apr.createPageReader({ minGapMs: 0 });
  const packet = at(H.valley, "/solar-packet");
  const ev = await ppl.readAgencyEvidence(reader, { ahj: "City of Zzvalley", state: "WA", agencyNames: [], citedUrls: [packet], agencyCitation: packet, resultUrls: [], proposedPortals: [], officialFeeHost: official });
  const s = ev.submission;
  assert.equal(s?.kind, "email_then_portal", `kind (${JSON.stringify(s)?.slice(0, 400)})`);
  assert.equal(s?.inbox?.value, "codes@zzfixture-valley.wa.gov");
  assert.equal(s?.account?.how, "access_code_from_staff");
  assert.equal(s?.portalHost?.value, H.valley);
  assert.ok((s?.fileRules ?? []).some((r) => /flattened, unlocked PDF per document/i.test(r.quote)), "one flattened, unlocked PDF per document");
  assert.ok((s?.fileRules ?? []).some((r) => /no paper/i.test(r.quote)), "no paper once digital");
  assert.equal(s?.outranked?.kind, "counter_mail", "the packet's counter address is kept as outranked");
  const digital = ev.followUps?.find((p) => /digital-plan-submittal/.test(p.url));
  assert.ok(digital?.ok, "the digital-submittal page was read");
  for (const f of [s!.inbox!, s!.account!, s!.portalHost!, ...(s!.fileRules ?? [])]) {
    assert.ok(apr.quoteOnPage(f.quote, digital!.text), `quote on the digital page: ${f.quote}`);
    assert.equal(f.sourceUrl, digital!.finalUrl);
  }
  assert.ok(ev.seen.includes(digital!.url), "the follow-up counts as a page the lookup read");
});

// ── (v) the follow-up cap ──────────────────────────────────────────────────────────────────────
await check("(v) at most 3 digital-submittal follow-ups per lookup", async () => {
  fresh();
  const reader = apr.createPageReader({ minGapMs: 0 });
  const b = at(H.valley, "/building");
  const ev = await ppl.readAgencyEvidence(reader, { ahj: "City of Zzvalley", state: "WA", agencyNames: [], citedUrls: [b], agencyCitation: b, resultUrls: [], proposedPortals: [], officialFeeHost: official });
  assert.equal(ev.followUps?.length ?? 0, 3);
  // Three follow-up requests, not five. The one submittal-guide read the filing-rules pass makes
  // (main, 2026-12-07: its own budget of one page) may take one more e-plan page, never the rest.
  const eplan = requests.filter((r) => /^\/e-plan-/.test(r.path)).length;
  assert.ok(eplan >= 3 && eplan <= 4, `three follow-ups plus at most the one guide read, not ${eplan}`);
});

// ── (vi) no display: the same rung, headless, recorded ─────────────────────────────────────────
await check("(vi) no display -> the headless rung runs, and the read records it", async () => {
  assert.equal(df.documentBrowserMode({}, "linux"), "headless", "Linux with no DISPLAY / WAYLAND_DISPLAY");
  assert.equal(df.documentBrowserMode({ DISPLAY: ":0" }, "linux"), "headed");
  assert.equal(df.documentBrowserMode({ WAYLAND_DISPLAY: "wayland-0" }, "linux"), "headed");
  assert.equal(df.documentBrowserMode({}, "win32"), "headed");
  assert.equal(df.documentBrowserMode({ DOCUMENT_FETCH_HEADLESS: "1" }, "win32"), "headless");
  fresh();
  process.env.DOCUMENT_FETCH_HEADLESS = "1";
  try {
    const { launcher, state } = makeLauncher();
    const reader = apr.createPageReader({ launcher, minGapMs: 0 });
    const pg = await reader.read(at(H.city, "/permit-services"), { allowBrowserOn: official });
    assert.ok(pg.ok, pg.reason);
    assert.deepEqual(state.headless, [true], "the launcher was asked for a headless window");
    assert.equal(pg.browserMode, "headless");
    assert.match(pg.reason, /headless browser/);
    assert.equal(reader.log[0]?.browserMode, "headless", "the read log records it");
  } finally {
    process.env.DOCUMENT_FETCH_HEADLESS = "0";
  }
});

// ── (vii) a quote not in the fetched bytes ─────────────────────────────────────────────────────
await check("(vii) a quote not present in the fetched bytes is rejected", () => {
  const text = "To submit digitally, email the completed application to codes@zzfixture-valley.wa.gov and ask to submit digitally.";
  const src = at(H.valley, "/codes/digital-plan-submittal/");
  const real = { value: "codes@zzfixture-valley.wa.gov", sourceUrl: src, quote: text, fetchedAt: "2026-11-29T00:00:00Z" };
  assert.equal(sc.acceptSubmissionFact(real, text, { mustContainValue: true }), true);
  assert.equal(sc.acceptSubmissionFact({ ...real, quote: "Email your plans to codes@zzfixture-valley.wa.gov for digital review." }, text, { mustContainValue: true }), false, "a paraphrase is the model's word");
  assert.equal(sc.acceptSubmissionFact({ ...real, value: "permits@zzfixture-valley.wa.gov" }, text, { mustContainValue: true }), false, "the quote must carry the inbox");
});

// ── (viii) shapes the first live read found (2026-11-29), synthetic words ────────────────────
await check("(viii) a negated city issuer, a same-page over-the-counter line, board and image links", () => {
  const src = at(H.city, "/x");
  const mk = (text: string, links: Array<{ text: string; href: string }> = []) => ({ ok: true, url: src, finalUrl: src, status: 200, reason: "HTTP 200", text, links });
  const neg = sc.extractSubmissionChannel([mk("Online application submittal is available.\nThe City of Zz does not issue electrical permits.\nElectrical permits are issued by the Washington State Department of Labor and Industries.")], official);
  assert.equal(neg?.electricalIssuer?.by, "state", `negation then the state (${JSON.stringify(neg?.electricalIssuer)})`);
  const negOnly = sc.extractSubmissionChannel([mk("Online application submittal is available.\nThe City of Zz does not issue electrical permits.")], official);
  assert.equal(negOnly?.electricalIssuer, undefined, "a negation alone names no issuer — never 'the city'");
  const same = sc.extractSubmissionChannel([mk("Online application submittal is available.\nSome projects can be permitted over-the-counter in one visit.")], official);
  assert.equal(same?.kind, "portal");
  assert.equal(same?.outranked, undefined, "a digital page's own over-the-counter line is not a competing channel");
  const links = [
    { text: "Apply online", href: at(H.city, "/government/advisory-board-commission-application") },
    { text: "", href: at(H.city, "/files/My-Portal.png") },
    { text: "Digital Plan Submittal", href: at(H.city, "/codes/digital-plan-submittal") },
  ];
  assert.deepEqual(sc.submittalFollowUps([mk("x", links)], official), [at(H.city, "/codes/digital-plan-submittal")]);
});

// ── (ix) PR #308 review: a third-party URL that redirects onto an official wall ───────────────
await check("(ix) a third-party URL redirecting onto a walled official page gets no window; recorded as refused", async () => {
  fresh();
  const { launcher, state } = makeLauncher();
  const reader = apr.createPageReader({ launcher, minGapMs: 0 });
  const u = at(H.cdn, "/go");
  const pg = await reader.read(u, { allowBrowserOn: official });
  assert.equal(state.launches, 0, `no window (visits: ${state.visits.join(", ")})`);
  assert.equal(pg.ok, false);
  assert.match(pg.reason, /only on the authority's own official pages \(zzfixture-cdn/);
  assert.ok(ppl.readsNeedingAPerson(reader.log).some((r) => r.url === u), "listed for a person");
});

// ── (x) PR #308 review: a document URL is fetched as a document, never rendered as a page ─────
/** Like a real Chromium: visit() of a PDF shows the built-in viewer shell, not the PDF's text. */
function makeShellLauncher() {
  const state = { launches: 0, visits: [] as string[], inPage: [] as string[] };
  const ask = async (url: string) => {
    const res = await fetch(url, { headers: { "x-zz-browser": "1" } });
    return { status: res.status, contentType: res.headers.get("content-type") || "", bytes: new Uint8Array(await res.arrayBuffer()), url };
  };
  const launcher: DocumentBrowserLauncher = async (): Promise<DocumentBrowserSession> => {
    state.launches++;
    return {
      async visit(url) {
        state.visits.push(url);
        const g = await ask(url);
        const html = /pdf/i.test(g.contentType) ? '<html><body style="margin:0"><embed type="application/pdf" src="about:blank"></body></html>' : new TextDecoder().decode(g.bytes);
        return { status: g.status, html, url };
      },
      async fetchInPage(url) { state.inPage.push(url); return ask(url); },
      async close() {},
    };
  };
  return { launcher, state };
}
await check("(x-a) a walled /DocumentCenter/View/ fee document is fetched as bytes, never rendered as a page", async () => {
  fresh();
  const { launcher, state } = makeShellLauncher();
  const reader = apr.createPageReader({ launcher, minGapMs: 0 });
  const u = at(H.docs, "/building");
  await ppl.readAgencyEvidence(reader, { ahj: "City of Zzdocs", state: "WA", agencyNames: [], citedUrls: [u], agencyCitation: u, resultUrls: [], proposedPortals: [], officialFeeHost: official });
  const doc = at(H.docs, "/DocumentCenter/View/12/Fee-Schedule");
  assert.ok(reader.log.some((l) => l.url === doc), "the fee document was read");
  assert.ok(!state.visits.includes(doc), `never navigated as a page (visits: ${state.visits.join(", ")})`);
  assert.ok(state.inPage.includes(doc), "fetched in the page as a document");
  const entry = reader.log.find((l) => l.url === doc)!;
  assert.ok(!(entry.ok && entry.kind === "html"), `not an ok HTML page (${entry.kind}: ${entry.reason})`);
});
await check("(x-b) a window that gets 0 bytes for a document, or shows a viewer shell for a page: not ok, listed for a person", async () => {
  for (const p of ["/empty.pdf", "/viewer"]) {
    fresh();
    const { launcher, state } = makeShellLauncher();
    const reader = apr.createPageReader({ launcher, minGapMs: 0 });
    const u = at(H.docs, p);
    const pg = await reader.read(u, { allowBrowserOn: official });
    assert.equal(state.launches, 1, `${p}: the window ran`);
    assert.equal(pg.ok, false, `${p}: not ok (${pg.reason})`);
    const listed = ppl.readsNeedingAPerson(reader.log).find((r) => r.url === u);
    assert.ok(listed && /a person must check this document/.test(listed.reason), `${p}: listed for a person (${JSON.stringify(listed)})`);
  }
});

// ── (xi) PR #308 review: one window per walled official host per lookup pass ────────────────
await check("(xi) three walled pages on one official host: ONE window (the permit/submittal page), the rest listed for a person", async () => {
  fresh();
  const { launcher, state } = makeLauncher();
  const reader = apr.createPageReader({ launcher, minGapMs: 0 });
  const urls = ["/about", "/contact", "/permit-submittal"].map((p) => at(H.many, p));
  const ev = await ppl.readAgencyEvidence(reader, { ahj: "City of Zzmany", state: "WA", agencyNames: [], citedUrls: urls, agencyCitation: urls[0], resultUrls: [], proposedPortals: [], officialFeeHost: official });
  assert.equal(state.launches, 1, `windows on ${H.many} in one pass: ${state.launches} (visits: ${state.visits.join(", ")})`);
  const permit = ev.pages.find((p) => p.url === urls[2]);
  assert.ok(permit?.ok && permit.browserMode, `the permit/submittal page took the window (${permit?.reason})`);
  const listed = ppl.readsNeedingAPerson(reader.log).map((r) => r.url);
  for (const u of urls.slice(0, 2)) assert.ok(listed.includes(u), `${u} listed for a person (${JSON.stringify(reader.log.find((l) => l.url === u)?.reason)})`);
});

// ── (xii) PR #308 review: the lookup's refused window does not cost the fee pass its window ──
await check("(xii) a lookup window refused on one page leaves the fee pass its one window on that host", async () => {
  fresh();
  const { launcher, state } = makeLauncher();
  const reader = apr.createPageReader({ launcher, minGapMs: 0 });
  const lp = await reader.read(at(H.many, "/walled-both"), { allowBrowserOn: official });
  assert.equal(lp.ok, false);
  assert.equal(state.launches, 1, "the lookup's window ran and was refused");
  const fee = await df.fetchPublicDocument(at(H.many, "/fees.pdf"), { launcher });
  assert.equal(state.launches, 2, `the fee pass still gets its window (${fee.reason})`);
  // ...and a later lookup (a new reader) on the same host within the hour gets no window.
  const reader2 = apr.createPageReader({ launcher, minGapMs: 0 });
  apr._resetPoliteness();
  const again = await reader2.read(at(H.many, "/about"), { allowBrowserOn: official });
  assert.equal(state.launches, 2, "no second lookup window on that host this hour");
  assert.match(again.reason, /a person must check it/);
});

// ── (xiii) PR #308 review: >= 10 s between the refused plain request and the window's first ───
await check("(xiii) one wait of the gap between the refused plain request and the window's first request", async () => {
  fresh();
  let clock = 5_000_000;
  const sleeps: number[] = [];
  df._setDocumentFetchPoliteness({ minGapMs: 10_000, now: () => clock, sleep: async (ms) => { sleeps.push(ms); clock += ms; } });
  try {
    const inner = makeLauncher();
    let firstWindowAt = -1;
    const launcher: DocumentBrowserLauncher = async (o) => {
      const s = await inner.launcher(o);
      return { ...s, async visit(u, t) { if (firstWindowAt < 0) firstWindowAt = clock; return s.visit(u, t); }, async fetchInPage(u, t) { if (firstWindowAt < 0) firstWindowAt = clock; return s.fetchInPage(u, t); } };
    };
    const plainAt = clock;
    const reader = apr.createPageReader({ launcher, minGapMs: 0 });
    const pg = await reader.read(at(H.city, "/permit-services"), { allowBrowserOn: official });
    assert.ok(pg.ok, pg.reason);
    assert.ok(firstWindowAt - plainAt >= 10_000, `window's first request ${firstWindowAt - plainAt} ms after the plain one`);
    assert.deepEqual(sleeps, [10_000], `one wait (sleeps: ${JSON.stringify(sleeps)})`);
  } finally {
    df._setDocumentFetchPoliteness({ minGapMs: 0, sleep: async () => {} });
  }
});

// ── (xiv) PR #308 review: a headed launch with no display is retried once headless ───────────
await check("(xiv) a headed launch that fails for want of a display is retried ONCE headless, and recorded", async () => {
  fresh();
  const inner = makeLauncher();
  const asked: boolean[] = [];
  const launcher: DocumentBrowserLauncher = async (o) => {
    asked.push(o.headless);
    if (!o.headless) throw new Error("Target page, context or browser has been closed. Missing X server or $DISPLAY");
    return inner.launcher(o);
  };
  const reader = apr.createPageReader({ launcher, minGapMs: 0 });
  const pg = await reader.read(at(H.city, "/permit-services"), { allowBrowserOn: official });
  assert.ok(pg.ok, pg.reason);
  assert.deepEqual(asked, [false, true], "headed, then once headless");
  assert.equal(pg.browserMode, "headless");
  assert.equal(reader.log[0]?.browserMode, "headless", "the read log records the headless window");
  fresh();
  asked.length = 0;
  const d = await df.fetchPublicDocument(at(H.city, "/permit-services"), { launcher, render: true });
  assert.ok(d.ok && d.browserMode === "headless", d.reason);
  assert.match(d.reason, /retried once headless/, "the result says why it ran headless");
  // Any other launch failure is not retried.
  fresh();
  const asked2: boolean[] = [];
  const reader2 = apr.createPageReader({ launcher: async (o) => { asked2.push(o.headless); throw new Error("Executable doesn't exist"); }, minGapMs: 0 });
  const pg2 = await reader2.read(at(H.city, "/permit-services"), { allowBrowserOn: official });
  assert.equal(pg2.ok, false);
  assert.deepEqual(asked2, [false], "no retry for a missing Chromium");
});

// ── (xv) a plain-only read never cancels the window (PR #308 full review, item 8) ───────────────
await check("(xv) a plain-only read of a walled official page leaves the host unbacked-off and the later climbing read takes the window", async () => {
  fresh();
  const { launcher, state } = makeLauncher();
  const reader = apr.createPageReader({ launcher, minGapMs: 0 });
  const url = at(H.city, "/permit-services");
  const plain = await reader.read(url);
  assert.equal(plain.ok, false, "the plain read is walled");
  assert.equal(state.launches, 0, "a plain-only read opens no window");
  const climbed = await reader.read(url, { allowBrowserOn: official });
  assert.ok(climbed.ok, `the climbing read is not answered from the plain read's cache, nor backed off: ${climbed.reason}`);
  assert.equal(state.launches, 1, "one window");
  assert.match(climbed.text, /submitted online/);
  // A plain read that DID read the page answers a later climbing read (no second request).
  fresh();
  const r2 = apr.createPageReader({ launcher, minGapMs: 0 });
  const open = at(H.valley, "/solar-packet");
  const first = await r2.read(open);
  assert.ok(first.ok);
  const before = requests.length;
  const again = await r2.read(open, { allowBrowserOn: official });
  assert.ok(again.ok);
  assert.equal(requests.length, before, "an ok plain read is reused");
  // A challenge still backs the host off for everyone.
  fresh();
  const r3 = apr.createPageReader({ launcher, minGapMs: 0 });
  const ch = await r3.read(at(H.town, "/permits"));
  assert.equal(ch.ok, false);
  const ch2 = await r3.read(at(H.town, "/other"), { allowBrowserOn: official });
  assert.match(ch2.reason, /backed off/, ch2.reason);
});

server.close();
console.log(failures ? `\n${failures} FAILED` : "\nagencyPageWalledAndDigital: all checks passed");
if (failures) process.exitCode = 1;
