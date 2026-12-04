// =================================================================================================
// "AGENCY FOLLOW-UPS": THE LIST, THE ONE-CLICK VERIFY OF A PRE-FILLED STATUS ADDRESS, AND SEND NOW.
//
// Owner, 2026-12-04: when a review runs past the agency's expected time, Keelix emails the agency a
// status check — only to an address a named person verified. The view (GET /api/review-followups,
// opened from the "⋯" menu) lists every filing in review; a pre-filled address is verified in one
// click after the person is named; a due follow-up can be sent now by a named person.
//
// The whole shipped dashboard.js runs here in real Chromium against a stubbed /api (synthetic data,
// state ZZ, sign-in off). The person's name is typed into the prompt like an operator would.
//   [L] the list: both filings, the due one with Send, the switched-off client's without;
//   [V] Verify sends the pre-filled address, page and words with the person's name, then re-reads;
//   [S] Send now posts the track and the person's name to the job's route;
//   [N] cancelling the name prompt sends nothing.
//
// Discovered from disk by scripts/run-dom-smokes.ts: `npm run portal:test:dom`.
// Alone: `npx tsx frontend/reviewFollowups.dom.smoke.ts`
// =================================================================================================
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = process.env.DASHBOARD_REPO_DIR || path.resolve(HERE, "..");
const FRONTEND = process.env.DASHBOARD_FRONTEND_DIR || path.join(REPO, "frontend");
const require = createRequire(path.join(REPO, "package.json"));
const { chromium } = require("playwright");

let passed = 0;
const failures: string[] = [];
const check = (label: string, ok: boolean, detail = ""): void => {
  if (ok) { passed++; console.log(`  ok   - ${label}`); }
  else { failures.push(label); console.log(`  FAIL - ${label}${detail ? `\n         ${detail}` : ""}`); }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 8000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(50); }
  return fn();
}

const PERSON = "Pat Synthetic";
const DUE = "p-fu-due";
const QUIET = "p-fu-quiet";
const authority = { kind: "utility", name: "Brightwater Valley Electric", state: "ZZ", profileKey: "zz|—|brightwater valley electric" };
const base = {
  clientId: "c1", clientName: "Followup One Solar", track: "nem", trackLabel: "Utility interconnection", authority, recordNumber: "NEM-1001",
  clockStart: "2026-11-01T00:00:00.000Z", daysInReview: 24, expected: { days: 20, basis: "own", label: "9 in 10 of our filings there within 20 days" },
  graceDays: 3, dueAt: "2026-11-24T00:00:00.000Z", sends: [] as unknown[],
};
const payload = {
  items: [
    { ...base, projectId: DUE, jobLabel: "Synthetic Owner, 1 Test Way", state: "due", contact: null,
      blockers: ["No person has verified where this agency answers status questions."],
      suggestedContact: { address: "status@brightwater-zz.gov", sourceUrl: "https://www.brightwater-zz.gov/solar", quote: "Status questions: status@brightwater-zz.gov", from: "filing_email" } },
    { ...base, projectId: QUIET, jobLabel: "Synthetic Owner Two", clientId: "c2", clientName: "Quiet Solar", state: "due",
      contact: { address: "status@brightwater-zz.gov", verifiedBy: PERSON, verifiedAt: "2026-11-20T00:00:00Z", sourceUrl: "https://www.brightwater-zz.gov/solar" },
      suggestedContact: null, blockers: ["Follow-ups are switched off for Quiet Solar (Clients, Agency follow-up emails)."] },
  ],
  settings: { autoSend: true, smtp: true, graceDays: 3, intervalDays: 7, maxPerFiling: 3 },
};
// After Verify: the due filing has its address and nothing blocks it.
const afterVerify = {
  ...payload,
  items: [{ ...payload.items[0], blockers: [], suggestedContact: null, contact: { address: "status@brightwater-zz.gov", verifiedBy: PERSON, verifiedAt: "2026-12-04T00:00:00Z", sourceUrl: "https://www.brightwater-zz.gov/solar" } }, payload.items[1]],
};

const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".png": "image/png", ".json": "application/json", ".svg": "image/svg+xml" };
type Write = { method: string; path: string; body: Record<string, unknown> };

const browser = await chromium.launch({ headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
  const page = await ctx.newPage();
  const writes: Write[] = [];
  let gets = 0;
  let verified = false;
  const pageErrors: string[] = [];
  page.on("pageerror", (e: Error) => pageErrors.push(String(e && e.message || e)));
  let cancelNext = false;
  page.on("dialog", async (d: { type(): string; accept(v?: string): Promise<void>; dismiss(): Promise<void> }) => {
    if (cancelNext) { cancelNext = false; return d.dismiss(); }
    if (d.type() === "prompt") return d.accept(PERSON);
    return d.accept();
  });
  await page.route("**/*", async (route: any) => {
    const req = route.request();
    const u = new URL(req.url());
    const p = u.pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (u.hostname === "dash.test" && !p.startsWith("/api") && p !== "/health") {
      const f = path.join(FRONTEND, p === "/" ? "dashboard.html" : p.slice(1));
      if (fs.existsSync(f) && fs.statSync(f).isFile()) return route.fulfill({ status: 200, contentType: MIME[path.extname(f)] || "application/octet-stream", body: fs.readFileSync(f) });
      return route.fulfill({ status: 404, body: "" });
    }
    if (u.hostname !== "dash.test") return route.abort();
    const method = req.method();
    if (method !== "GET" && /\/review-followups\//.test(p)) {
      let body: Record<string, unknown> = {};
      try { body = JSON.parse(req.postData() || "{}"); } catch { body = {}; }
      writes.push({ method, path: p, body });
      if (/\/contact$/.test(p)) verified = true;
      if (/\/send$/.test(p)) return json({ sent: true, status: "sent", reason: "Follow-up 1 sent to Brightwater Valley Electric." });
      return json({ ok: true });
    }
    if (p === "/health") return json({ ok: true });
    if (p === "/api/events") return route.abort();
    if (p === "/api/auth/me") return json({ enabled: false, user: null });
    if (p === "/api/projects") return json({ projects: [], total: 0 });
    if (p === "/api/review-followups") { gets++; return json(verified ? afterVerify : payload); }
    if (p === "/api/users") return json([]);
    if (p === "/api/clients") return json({ clients: [] });
    return json({});
  });

  await page.goto("http://dash.test/dashboard.html", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean((window as unknown as { ReviewFollowups?: unknown }).ReviewFollowups), null, { timeout: 20000 }).catch(() => null);

  console.log("\n[L] the list");
  await page.evaluate(() => { (document.getElementById("openFollowupsBtn") as HTMLButtonElement).click(); });
  const verifyBtn = await page.waitForSelector(`#followupsBody button[data-rf-verify][data-rf-project="${DUE}"]`, { state: "attached", timeout: 15000 }).catch(() => null);
  check("the menu opens Agency follow-ups with the pre-filled Verify", Boolean(verifyBtn) && gets >= 1, pageErrors.slice(0, 3).join(" | "));
  const view = await page.evaluate(() => {
    const body = document.getElementById("followupsBody")!;
    return {
      items: body.querySelectorAll("li.rf-item").length,
      sends: Array.from(body.querySelectorAll("button[data-rf-send]")).map((b) => (b as HTMLElement).dataset.rfProject),
      address: (body.querySelector('[data-rf-field="address"]') as HTMLInputElement | null)?.value || "",
    };
  });
  check("both filings are listed", view.items === 2, JSON.stringify(view));
  check("no Send before an address is verified, and none for the switched-off client", view.sends.length === 0, JSON.stringify(view.sends));
  check("the address is pre-filled from the verified filing record", view.address === "status@brightwater-zz.gov", view.address);

  console.log("\n[N] cancelling the name sends nothing");
  cancelNext = true;
  await page.evaluate((pid: string) => { (document.querySelector(`#followupsBody button[data-rf-verify][data-rf-project="${pid}"]`) as HTMLButtonElement).click(); }, DUE);
  await sleep(800);
  check("no request when the person cancels", writes.length === 0, JSON.stringify(writes));

  console.log("\n[V] one-click Verify");
  const gets0 = gets;
  await page.evaluate((pid: string) => { (document.querySelector(`#followupsBody button[data-rf-verify][data-rf-project="${pid}"]`) as HTMLButtonElement).click(); }, DUE);
  await until(() => writes.length >= 1);
  const v = writes.shift();
  check("Verify PUTs the pre-filled address, page and words on the job's route, with the person's name",
    Boolean(v) && v!.method === "PUT" && v!.path === `/api/projects/${DUE}/review-followups/contact` && v!.body.track === "nem"
    && v!.body.address === "status@brightwater-zz.gov" && v!.body.sourceUrl === "https://www.brightwater-zz.gov/solar" && v!.body.verifiedBy === PERSON, JSON.stringify(v));
  check("the list re-reads after it", await until(() => gets > gets0), `${gets0} -> ${gets}`);

  console.log("\n[S] Send now");
  const sendBtn = await page.waitForSelector(`#followupsBody button[data-rf-send][data-rf-project="${DUE}"]`, { state: "attached", timeout: 10000 }).catch(() => null);
  check("with the address verified, the due filing offers Send", Boolean(sendBtn));
  const quietSend = await page.$(`#followupsBody button[data-rf-send][data-rf-project="${QUIET}"]`);
  check("the switched-off client's filing still offers no Send", !quietSend);
  if (sendBtn) await sendBtn.evaluate((b: HTMLButtonElement) => b.click());
  await until(() => writes.length >= 1);
  const s = writes.shift();
  check("Send POSTs the track and the person's name to the job's send route",
    Boolean(s) && s!.method === "POST" && s!.path === `/api/projects/${DUE}/review-followups/send` && s!.body.track === "nem" && s!.body.decidedBy === PERSON, JSON.stringify(s));
  if (pageErrors.length) console.log(`  (page errors from unstubbed panels: ${pageErrors.slice(0, 2).join(" | ").slice(0, 300)})`);
} finally {
  await browser.close();
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
