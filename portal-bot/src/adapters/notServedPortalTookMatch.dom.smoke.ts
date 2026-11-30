// "NOT SERVED" ABOUT A MATCH THE PORTAL TOOK ITSELF STANDS — no second search clears it (PR #304 review r2).
//
// A recipe in the learner's fallback shape (street number, street-name portion, Search, then a plain
// click on a row's "Select" noted "work location: select … address row"). For this job the portal
// takes the search's single match itself — no list — shows THIS job's own address line, and says
// "No … services were returned for this address." right after Search. On main the replay stops
// there with notServed after ONE search. The step loop's second search (for a match that is another
// agency's version of a lettered street) must not fire over the job's OWN address: a second term
// could clear the portal's match and its answer.
//
// REPLICA (no live portal): /wl — the first term takes the job's match and says the sentence; any
// later term answers per variant:
//   v4a: "No records were returned for this search." and the match is cleared;
//   v4b: nothing recognisable, the match cleared;
//   v4c: the same match and the same sentence again (the control).
// MUST-PASS (all three): the replay fails with notServed = the portal's words, basis
//   "no-address-list", and the search was asked ONCE.
//
// Run: npx tsx portal-bot/src/adapters/notServedPortalTookMatch.dom.smoke.ts
import "../smokeArtifactDirs"; // hand-run safe: artifact dirs default to a temp folder, never data/
import http from "node:http";
import { chromium } from "playwright";
import type { PortalRecipe, ProjectRecord } from "../../../shared/src/types";
import { RecipeAdapter } from "./recipeAdapter";

delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;

let failures = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};

const SAID = "No Building services were returned for this address.";
const html = (title: string, body: string): string => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const variant = (req.headers.cookie || "").match(/v=(\w+)/)?.[1] || "v4a";
  res.writeHead(200, { "content-type": "text/html" });
  if (url.pathname === "/wl") {
    res.end(html("Permits - Work Location", `<h2>Enter Work Site Location</h2>
      <label for="sn">Street Number:</label> <input id="sn" type="text">
      <label for="nm">Street Name:</label> <input id="nm" type="text">
      <button type="button" id="go">Search</button>
      <div id="out"></div><div id="svc"></div>
      <form action="/next" method="get"><input type="hidden" id="ok" name="ok" value="0"><input type="hidden" id="asked" name="asked" value="">
      <label for="jv">Job Value:</label> <input id="jv" name="jv" type="text">
      <button type="submit">Continue Application</button></form>
      <script>
        var V = ${JSON.stringify(variant)};
        document.getElementById("go").addEventListener("click", function () {
          var nm = document.getElementById("nm").value.trim().toLowerCase();
          var asked = document.getElementById("asked"); asked.value = asked.value + "[" + nm + "]";
          var take = function () { document.getElementById("out").textContent = "953 TEST ST, TESTVILLE ZZ 00001"; document.getElementById("svc").innerHTML = '<div class="ACA_Message_Notice"><span>${SAID}</span></div>'; document.getElementById("ok").value = "1"; };
          if (nm === "tes" || V === "v4c") { take(); return; }
          document.getElementById("svc").innerHTML = "";
          document.getElementById("ok").value = "0";
          document.getElementById("out").textContent = V === "v4a" ? "No records were returned for this search." : "";
        });
      </script>`));
    return;
  }
  if (url.pathname === "/next") {
    const ok = url.searchParams.get("ok") === "1";
    res.end(html(ok ? "Permits - Review" : "Permits - Work Location", ok
      ? `<h2>Step 3: Review</h2><p>Please review all information below.</p>`
      : `<h2>Enter Work Site Location</h2><div class="ACA_Message_Error">A work location is required before you continue.</div>`));
    return;
  }
  res.end(html("Not found", "<h1>Not found</h1>"));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const project = { projectAddress: "953 Test St, Testville, ZZ 00001", city: "Testville", state: "ZZ", zip: "00001", homeownerName: "Test Owner", permitType: "structural", ahj: "City of Testville", parserSnapshot: {} } as unknown as ProjectRecord;
const values: Record<string, string> = { streetNumber: "953", street: "953 Test St", projectAddress: "953 Test St, Testville, ZZ 00001", city: "Testville", zip: "00001", streetNameCore: "Test", streetNameSearchPortion: "Tes", valuation: "20000", issuingAgency: "City of Testville", homeownerName: "Test Owner" };
const recipe = {
  id: "zz-portal-took-match", scopeType: "ahj", profileKey: "zz|city of testville|", state: "ZZ", ahj: "City of Testville", utility: "", portalPlatform: "accela",
  status: "complete", version: 1, createdBy: "smoke", createdAt: "", updatedAt: "", notes: "", discipline: "structural",
  portalUrl: `${base}/wl`, steps: [
    { action: "goto", value: `${base}/wl`, note: "entry url" },
    { action: "fill", selector: { label: "Street Number:" }, field: "streetNumber", note: "work location: street number" },
    { action: "fill", selector: { label: "Street Name:" }, field: "streetNameSearchPortion", note: "work location: street name (portion)" },
    { action: "click", selector: { css: "#go", fallbacks: [{ role: "button", name: "Search" }] }, note: "work location: search" },
    { action: "click", selector: { css: `tr:has-text("CITY APPLICATIONS") a:has-text("Select")`, fallbacks: [{ role: "link", name: "Select", exact: true }] }, note: "work location: select city/structural address row" },
    { action: "fill", selector: { label: "Job Value:" }, field: "valuation", note: "Job Value" },
    { action: "click", selector: { text: "Continue Application", fallbacks: [{ role: "button", name: "Continue Application" }] }, note: "record type: continue" },
    { action: "stopForReview" },
  ],
} as unknown as PortalRecipe;

const browser = await chromium.launch();
try {
  for (const v of ["v4a", "v4b", "v4c"]) {
    const ctx = await browser.newContext();
    ctx.setDefaultTimeout(8000);
    await ctx.addCookies([{ name: "v", value: v, url: base }]);
    await ctx.addInitScript({ content: "globalThis.__name = globalThis.__name || ((f) => f);" });
    const page = await ctx.newPage();
    const adapter = new RecipeAdapter(recipe, { ...values }, {}, { autoSubmit: false });
    (adapter as unknown as { page: unknown }).page = page;
    let result: { ok: boolean; message: string; data?: Record<string, unknown> };
    try { result = await adapter.fillApplication(project) as typeof result; } catch (e) { result = { ok: false, message: `threw ${String(e).slice(0, 300)}` }; }
    const asked = await page.evaluate(() => (document.getElementById("asked") as HTMLInputElement | null)?.value ?? "").catch(() => "");
    const why = JSON.stringify({ ok: result.ok, notServed: result.data?.notServed ?? null, basis: result.data?.notServedBasis ?? null, asked, message: String(result.message).slice(0, 200) });
    check(`${v}: the portal's answer about the match it took itself stands — notServed is the portal's words, basis "no-address-list"`,
      result.ok === false && result.data?.notServed === SAID && result.data?.notServedBasis === "no-address-list", why);
    check(`${v}: the search was asked once — no second term over the job's own address`, asked === "[tes]", why);
    await ctx.close().catch(() => null);
  }
} finally {
  await browser.close().catch(() => null);
  server.close();
}

if (failures) { console.error(`\n${failures} portal-took-match check(s) FAILED.`); process.exit(1); }
console.log("\nAll portal-took-match checks passed.");
process.exit(0);
