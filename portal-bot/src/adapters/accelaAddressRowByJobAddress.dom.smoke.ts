// THE REPLAY PICKS THE ADDRESS ROW BY THE JOB'S OWN ADDRESS, AND AN UNSELECTED LIST IS NEVER "NOT SERVED".
//
// Production replay, 2026-11-27. A job on a one-letter avenue in a small city whose permit its COUNTY
// issues on a statewide Accela portal borrowed the recipe learned for another city of that county.
// The run log (no trace was kept) says: the address list offered 10 results, ONE of them a version of
// "this property", and the row re-ranked live was "DEQ Applications" — another agency's version. The
// portal's sentence about that version, "No Building services were returned for this address.", was
// then read as the verdict, the backend wrote "the county does not file this permit on that portal",
// saved a refused recipe row for the county and told a person to confirm the county's own portal. A
// person who searches by the street TYPE gets two rows — `<number> AVE "D"` and `<number> AVE "E"`,
// both COUNTY APPLICATIONS — and the first lists the county's building services, among them
// "Residential - Structural", under the county's own group heading.
//
// REPLICA (no live portal; every value synthetic — Testville, ZZ; Zzcounty County). One work-location
// page: Street Number + Street Name boxes, a Search link, a results grid nested in a layout table
// (Action / Address / Description / City / State / Zip / Parcel / Owner), a services area, Continue.
// The search is the portal's: house number, and the stored street name STARTS WITH what was typed.
//   live       the grid the run log describes: by the letter, 10 rows — nine "100 D ST" in other towns
//              and ONE in the job's town, "100 D AVE, DEQ Applications" (no services: the sentence);
//              by the type word, the two COUNTY APPLICATIONS rows `100 AVE "D"` / `100 AVE "E"`.
//   two        the page as the owner saw it: lands on the two-row grid with the sentence standing in
//              the services area until a row is selected.
//   single     one COUNTY row inside the layout table (the wrapper <tr> reaches the same Select).
//   tie        two `100 AVE "D"` COUNTY rows (two parcels, neither owner the job's).
//   noservice  the county's own row lists no services — the sentence IS the portal's answer.
//   versions   the county's row lists no services and a City version of the address is listed too.
//   twogroups  the row's services stand under two agency headings, the same type under both.
//   othergroup the row's services stand under ANOTHER county's heading only.
// Fix round on the PR #304 review (the "A / C / D / G…" checks at the end):
//   legacy     the recipe's row pick is the learner's FALLBACK shape (a plain click on a row's
//              "Select" by the donor's description); the county's only row lists no services.
//   took       the letter search has one match and the portal takes it itself ("Address found.").
//   cells      a row whose City cell is another city and whose Owner cell names the job's city.
//   stuck      a second click on Search changes nothing.
//   Also: the row counter on small pages (an acknowledgement row is not an address list), and the
//   LEARN door (AutoLearnAdapter.chooseProjectAddressRow) on tie / two.
//
// MUST-PASS    live / two / single: the job's own row is selected (never DEQ's, never the other
//              letter), the type is ticked under the county's heading, the run reaches review, and
//              nothing says "not served". An "E Ave" job takes the "E" row. twogroups: the county's.
//              noservice: the verdict stands, with what it stood on (portal-truth D5 is kept).
// MUST-EXCLUDE no row for the job (an "F Ave" job), a tie, another agency's group: NOTHING is clicked
//              or ticked — not even through the recorded "Select" fallback — and the run stops with
//              the rows named, worded "is not offered here", with no notServed. versions: a pick
//              problem, no notServed. The learn job's recorded literals are never typed.
//
// Run: npx tsx portal-bot/src/adapters/accelaAddressRowByJobAddress.dom.smoke.ts
import "../smokeArtifactDirs";
import http from "node:http";
import { chromium, type Page } from "playwright";
import type { PortalRecipe, ProjectRecord, RecipeStep } from "../../../shared/src/types";
import { RecipeAdapter } from "./recipeAdapter";
import { AutoLearnAdapter } from "./autoLearnAdapter";
import { listedAddressRowCount } from "../addressRowsListed";
import { parseStreetName, parseStreetNumber } from "../addressParse";

delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
process.env.AUTOLEARN_SAVE_SETTLE_MS = "1";

let failures = 0;
let checks = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  checks++;
  if (ok) console.log(`  ok   - ${label}${process.env.SMOKE_VERBOSE ? `\n         ${detail}` : ""}`);
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};

const SENTENCE = "No Building services were returned for this address.";
const COUNTY_TYPES = ["Commercial - Electrical", "Commercial - Structural", "Residential - Electrical", "Residential - Mechanical", "Residential - Structural"];

interface Row { id: string; name: string; address: string; desc: string; city: string; zip: string; parcel: string; owner: string; services: string }
const county = (id: string, letter: string, parcel: string, owner: string, services = "county"): Row => ({
  id, name: `AVE "${letter}"`, address: `100 AVE "${letter}", COUNTY APPLICATIONS, TESTVILLE ZZCOUNTY ZZ 00001`, desc: "COUNTY APPLICATIONS", city: "TESTVILLE", zip: "00001", parcel, owner, services,
});
const DEQ: Row = { id: "deq-d", name: "D", address: "100 D AVE, DEQ Applications, TESTVILLE Zzcounty ZZ 00001", desc: "DEQ Applications", city: "TESTVILLE", zip: "00001", parcel: "00S0000AA00100", owner: "FIXTURE, ALEX", services: "none" };
const ELSEWHERE: Row[] = Array.from({ length: 9 }, (_, i) => ({
  id: `else-${i}`, name: "D", address: `100 D ST, City Applications, OTHERTOWN${i} ZZOTHER ZZ 0010${i}`, desc: "City Applications", city: `OTHERTOWN${i}`, zip: `0010${i}`, parcel: `11S000${i}`, owner: "PERSON, OTHER", services: "county",
}));
const DBS: Record<string, Row[]> = {
  live: [...ELSEWHERE.slice(0, 5), DEQ, ...ELSEWHERE.slice(5), county("county-d", "D", "00S0000AA00100", "FIXTURE, ALEX"), county("county-e", "E", "00S0000AA00101", "SAMPLE, JORDAN W")],
  two: [county("county-d", "D", "00S0000AA00100", "FIXTURE, ALEX"), county("county-e", "E", "00S0000AA00101", "SAMPLE, JORDAN W")],
  mixed: [DEQ, county("county-d", "D", "00S0000AA00100", "FIXTURE, ALEX"), county("county-e", "E", "00S0000AA00101", "SAMPLE, JORDAN W")],
  auto: [DEQ, county("county-d", "D", "00S0000AA00100", "FIXTURE, ALEX"), county("county-e", "E", "00S0000AA00101", "SAMPLE, JORDAN W")],
  single: [county("county-d", "D", "00S0000AA00100", "FIXTURE, ALEX")],
  tie: [county("county-d", "D", "00S0000AA00100", "FIXTURE, ALEX"), county("county-d2", "D", "00S0000AA00199", "PERSON, OTHER"), county("county-e", "E", "00S0000AA00101", "SAMPLE, JORDAN W")],
  noservice: [county("county-d", "D", "00S0000AA00100", "FIXTURE, ALEX", "none"), county("county-e", "E", "00S0000AA00101", "SAMPLE, JORDAN W")],
  versions: [
    { id: "county-d", name: "D", address: "100 D AVE, COUNTY APPLICATIONS, TESTVILLE ZZCOUNTY ZZ 00001", desc: "COUNTY APPLICATIONS", city: "TESTVILLE", zip: "00001", parcel: "00S0000AA00100", owner: "FIXTURE, ALEX", services: "none" },
    { id: "city-d", name: "D", address: "100 D AVE, City Applications, TESTVILLE ZZ 00001", desc: "City Applications", city: "TESTVILLE", zip: "00001", parcel: "00S0000AA00100", owner: "FIXTURE, ALEX", services: "county" },
  ],
  twogroups: [county("county-d", "D", "00S0000AA00100", "FIXTURE, ALEX", "two"), county("county-e", "E", "00S0000AA00101", "SAMPLE, JORDAN W")],
  othergroup: [county("county-d", "D", "00S0000AA00100", "FIXTURE, ALEX", "other"), county("county-e", "E", "00S0000AA00101", "SAMPLE, JORDAN W")],
  // ── the fix round on the PR #304 review ──
  // legacy: the county's own row, the only version, lists no services (the reviewer's probe v1).
  legacy: [county("county-d", "D", "00S0000AA00100", "FIXTURE, ALEX", "none")],
  // took: the letter search has ONE match, the county's own row; the portal takes it itself.
  took: [{ id: "county-d", name: "D", address: "100 D AVE, COUNTY APPLICATIONS, TESTVILLE ZZCOUNTY ZZ 00001", desc: "COUNTY APPLICATIONS", city: "TESTVILLE", zip: "00001", parcel: "00S0000AA00100", owner: "FIXTURE, ALEX", services: "county" }],
  // stuck: the first search lists the two rows; a second click on Search changes nothing.
  stuck: [county("county-d", "D", "00S0000AA00100", "FIXTURE, ALEX"), county("county-e", "E", "00S0000AA00101", "SAMPLE, JORDAN W")],
  // cells: a row in ANOTHER city (its City cell says so, no ZIP anywhere) whose OWNER cell names the job's city.
  cells: [{ id: "other-d", name: "AVE", address: "100 D AVE, COUNTY APPLICATIONS", desc: "COUNTY APPLICATIONS", city: "OTHERVILLE", zip: "", parcel: "00S1", owner: "ESTATE, TESTVILLE", services: "county" }],
};
// Variants that LAND on a searched grid (the search already made, by the type word).
const PRESEARCHED = new Set(["two", "mixed", "single", "tie", "noservice", "twogroups", "othergroup", "legacy", "cells"]);
// Variants whose services area carries the sentence while NO row is selected.
const SENTENCE_UNSELECTED = new Set(["two", "mixed", "single", "tie", "twogroups", "othergroup"]);
// The landed list holds EVERY row of the variant (the name-first and the type-first forms together).
const LISTS_ALL = new Set(["mixed", "cells"]);
// The portal takes a search's SINGLE match itself: no list is shown, the services area answers for it.
const AUTO_SELECTS = new Set(["auto", "took"]);

const workLocation = (variant: string): string => `<!doctype html><html><head><title>BuildingPermits.Test.gov</title></head><body>
  <h2>Enter Work Site Location</h2>
  <p>FOR BEST RESULTS: enter JUST the exact street number and a portion of the street name.</p>
  <label for="ctl00_PlaceHolderMain_StreetNo4Search">Street Number:</label> <input id="ctl00_PlaceHolderMain_StreetNo4Search" type="text">
  <label for="ctl00_PlaceHolderMain_txtStreetName">Street Name:</label> <input id="ctl00_PlaceHolderMain_txtStreetName" type="text">
  <a id="ctl00_PlaceHolderMain_WorkLocationEdit_btnSearch" href="#" onclick="runSearch();return false;">Search</a>
  <table><tr><td><div id="grid"></div></td></tr></table>
  <div id="services"></div>
  <a id="cont" href="#" onclick="go();return false;">Continue Application »</a>
  <div id="types"></div>
  <script>
    // What the run did is kept by the SERVER (a replay retry may reload this page).
    function log(kind, value){ var x = new XMLHttpRequest(); x.open('GET', '/log?kind=' + kind + '&v=' + encodeURIComponent(value), false); try { x.send(); } catch (e) {} }
    var DB = ${JSON.stringify(DBS[variant] ?? [])};
    var TYPES = ${JSON.stringify(COUNTY_TYPES)};
    var SENTENCE = ${JSON.stringify(SENTENCE)};
    var sentenceUnselected = ${JSON.stringify(SENTENCE_UNSELECTED.has(variant))};
    function esc(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;'); }
    function notice(){ return '<div class="ACA_Message_Notice"><span>' + SENTENCE + '</span></div>'; }
    function group(n, heading){
      // Two header shapes: a toggle link beside the name, and (odd groups) the header the #174 smoke
      // records from a live Accela tenant — the name INSIDE the toggle, after an <img alt>.
      var h = n % 2
        ? '<div class="ServiceListGroupName"><a href="#" onclick="return false;"><img alt="Collapse" src="data:,"><span>' + heading + '</span></a></div><div class="ServiceItemList"><table>'
        : '<div class="ACA_TabRow"><a href="#" onclick="return false;">&#9660;</a> <span>' + heading + '</span></div><div><table>';
      for (var i = 0; i < TYPES.length; i++) {
        var id = 'ctl00_PlaceHolderMain_serviceControl_rptAgency_ctl0' + n + '_cbListServices_' + i;
        h += '<tr><td><input type="checkbox" id="' + id + '" value="' + esc(heading + '/' + TYPES[i]) + '" onchange="ticked()"><label for="' + id + '">' + TYPES[i] + '</label></td></tr>';
      }
      return h + '</table></div>';
    }
    function ticked(){
      var out = [];
      document.querySelectorAll('#services input[type=checkbox]').forEach(function(c){ if (c.checked) out.push(c.value); });
      document.getElementById('types').textContent = out.join(';');
      log('ticked', out.join(';'));
    }
    function render(rows){
      var h = '';
      if (rows.length) {
        h = '<span>Showing 1-' + rows.length + ' of ' + rows.length + '</span><table id="results"><tr><th>Action</th><th>Address</th><th>Description</th><th>City</th><th>State</th><th>Zip</th><th>Parcel</th><th>Owner</th></tr>';
        rows.forEach(function(r){
          h += '<tr><td><a href="#" onclick="pick(\\'' + r.id + '\\');return false;">Select</a></td><td>' + esc(r.address) + '</td><td>' + r.desc + '</td><td>' + r.city + '</td><td>ZZ</td><td>' + r.zip + '</td><td>' + r.parcel + '</td><td>' + r.owner + '</td></tr>';
        });
        h += '</table>';
      } else h = '<span>Address Not Found.</span>';
      document.getElementById('grid').innerHTML = h;
      document.getElementById('services').innerHTML = rows.length && sentenceUnselected ? notice() : '';
      document.getElementById('types').textContent = '';
    }
    function find(no, name){
      return DB.filter(function(r){ return r.address.indexOf(no + ' ') === 0 && r.name.toUpperCase().indexOf(String(name).toUpperCase()) === 0; }).slice(0, 10);
    }
    // (Not named "search": inside an anchor's inline handler that is the link's own URL property.)
    function runSearch(){
      var no = document.getElementById('ctl00_PlaceHolderMain_StreetNo4Search').value.trim();
      var name = document.getElementById('ctl00_PlaceHolderMain_txtStreetName').value.trim();
      log('search', no + '|' + name);
      var rows = no && name ? find(no, name) : [];
      if (${JSON.stringify(variant === "stuck")}) {
        // The first search lists every row whatever was typed; a later click changes NOTHING.
        if (window.__searched) return;
        window.__searched = true;
        rows = DB;
      }
      if (${JSON.stringify(AUTO_SELECTS.has(variant))} && rows.length === 1) {
        // Answered AT ONCE (no list, no wait): the sentence is on the page when the click returns,
        // so it is the replay's "not served" reading that meets it — not an empty-list wait.
        document.getElementById('grid').innerHTML = '<span>Address found.</span>';
        show(rows[0]);
        return;
      }
      document.getElementById('grid').innerHTML = '<span>Please wait...</span>';
      setTimeout(function(){ render(rows); }, 250);
    }
    function pick(id){
      log('pick', id);
      show(DB.filter(function(x){ return x.id === id; })[0]);
    }
    function show(r){
      var s = r.services;
      document.getElementById('services').innerHTML = s === 'none' ? notice()
        : s === 'two' ? group(0, 'Zzother County') + group(1, 'Zzcounty County')
        : s === 'other' ? group(0, 'Zzother County')
        : group(0, 'Zzcounty County');
      document.getElementById('types').textContent = '';
    }
    function go(){ location.href = '/review?types=' + encodeURIComponent(document.getElementById('types').textContent); }
    if (${JSON.stringify(PRESEARCHED.has(variant))}) {
      document.getElementById('ctl00_PlaceHolderMain_StreetNo4Search').value = '100';
      document.getElementById('ctl00_PlaceHolderMain_txtStreetName').value = 'Ave';
      render(${JSON.stringify(LISTS_ALL.has(variant))} ? DB : find('100', 'Ave'));
    }
  </script>
</body></html>`;

// What one replay did on the replica: every search typed, every row selected, the types left ticked
// (the last state), and the types the review page was reached with.
const did = { searches: [] as string[], picks: [] as string[], ticked: "", submitted: "" };
const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  if (url.pathname === "/log") {
    const v = url.searchParams.get("v") ?? "";
    const kind = url.searchParams.get("kind");
    if (kind === "search") did.searches.push(v);
    else if (kind === "pick") did.picks.push(v);
    else if (kind === "ticked") did.ticked = v;
    res.end("ok");
    return;
  }
  if (url.pathname === "/review") {
    did.submitted = url.searchParams.get("types") ?? "";
    res.end(`<!doctype html><html><head><title>BuildingPermits.Test.gov - Review</title></head><body><h2>Step 3: Review</h2><p>Please review all information below.</p>
      <div id="types">${did.submitted.replace(/</g, "&lt;")}</div></body></html>`);
    return;
  }
  const variant = url.pathname.replace(/^\/wl\//, "");
  res.end(DBS[variant] ? workLocation(variant) : "<!doctype html><title>nf</title><h1>Not found</h1>");
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

// THE BORROWED RECIPE, as the learner records this page (autoLearnAdapter's work-location pass): the
// number and name fills BOUND to the job, their recorded values the LEARN job's; the row pick a
// learn-time tag with the first "Select" as its fallback; the row described as the donor city's.
const searchSteps = (): RecipeStep[] => [
  { action: "fill", phase: "fill", selector: { css: "input[id*='StreetNo4Search']", fallbacks: [{ label: "Street Number" }] }, field: "streetNumber", value: "999", note: "work location: street number" },
  { action: "fill", phase: "fill", selector: { css: "input[id*='txtStreetName']", fallbacks: [{ label: "Street Name" }] }, field: "streetNameSearchPortion", value: "Zzz", note: "work location: street name (portion)" },
  { action: "click", phase: "fill", selector: { css: "a[id$='WorkLocationEdit_btnSearch'], a[id^='ctl00_PlaceHolderMain'][id$='_btnSearch']" }, note: "work location: search" },
] as RecipeStep[];
// The learner's FALLBACK shape for the row pick (autoLearnAdapter's work-location pass, when its
// ranked chooser did not pick): a plain click on the row by the DONOR city's description.
const LEGACY_PICK = { action: "click", phase: "fill", selector: { css: "tr:has-text(\"CITY APPLICATIONS\") a:has-text(\"Select\")", fallbacks: [{ role: "link", name: "Select", exact: true }] }, note: "work location: select city/structural address row" } as unknown as RecipeStep;
const recipeFor = (variant: string, agency: string, pick: "tag" | "legacy" = "tag"): PortalRecipe => pick === "legacy"
  ? { ...taggedRecipeFor(variant, agency), steps: taggedRecipeFor(variant, agency).steps.map((s) => (/data-al-row/.test(s.selector?.css ?? "") ? LEGACY_PICK : s)) }
  : taggedRecipeFor(variant, agency);
const taggedRecipeFor = (variant: string, agency: string): PortalRecipe => ({
  id: `borrowed-${variant}`, scopeType: "ahj", profileKey: "zz|city of zzdonor|zz power", state: "ZZ", ahj: "City of Zzdonor", utility: "ZZ Power",
  portalPlatform: "auto-learned", portalUrl: `${base}/`, status: "complete", version: 1, createdBy: "smoke", createdAt: "", updatedAt: "", notes: "", discipline: "structural",
  steps: [
    { action: "goto", phase: "open", value: `${base}/wl/${variant}`, note: "entry url" },
    ...(PRESEARCHED.has(variant) ? [] : searchSteps()),
    { action: "click", phase: "fill", selector: { css: "[data-al-row=\"ar1\"]", fallbacks: [{ role: "link", name: "Select" }] }, note: `address version: City Applications${agency ? ` — issuing agency: ${agency} (per-job lookup)` : ""}` },
    { action: "check", phase: "fill", selector: { label: "Residential - Structural", fallbacks: [{ css: "#ctl00_PlaceHolderMain_serviceControl_rptAgency_ctl00_cbListServices_2" }] }, note: "record type: Residential - Structural" },
    { action: "click", phase: "fill", selector: { css: "a:has-text(\"Continue Application\")", fallbacks: [{ role: "link", name: "Continue Application »" }] }, note: "record type: continue" },
    { action: "stopForReview" } as RecipeStep,
  ] as RecipeStep[],
} as unknown as PortalRecipe);

// THIS JOB'S VALUES, cut the way the backend binds them (portalRecipes.resolveRecipeFieldValues:
// streetNumber / streetNameCore / streetNameSearchPortion from addressParse — pinned for a lettered
// street by backend/test/notServedBorrowedPick.test.ts).
const jobValues = (street: string, agency = "Zzcounty County"): Record<string, string> => {
  const projectAddress = `${street}, Testville, ZZ, 00001`;
  return {
    __replayBlank: "", city: "Testville", zip: "00001", state: "ZZ", homeownerName: "Pat Example", street, projectAddress,
    streetNumber: parseStreetNumber(projectAddress), streetNameCore: parseStreetName(projectAddress), streetNameSearchPortion: parseStreetName(projectAddress).slice(0, 3),
    ...(agency ? { issuingAgency: agency } : {}),
  };
};

const browser = await chromium.launch();
interface Out { ok: boolean; message: string; picked: string; searches: string; types: string; at: string; notServed: unknown; basis: unknown; aging: string[]; drift: string[]; failedAt: unknown }
async function replay(variant: string, street: string, agency = "Zzcounty County", pick: "tag" | "legacy" = "tag"): Promise<Out> {
  const ctx = await browser.newContext();
  ctx.setDefaultTimeout(8000);
  await ctx.route("**/*", (route) => (/^https?:\/\/127\.0\.0\.1:/.test(route.request().url()) ? route.continue() : route.abort()));
  await ctx.addInitScript({ content: "globalThis.__name = globalThis.__name || ((f) => f);" });
  const page: Page = await ctx.newPage();
  did.searches = []; did.picks = []; did.ticked = ""; did.submitted = "";
  const adapter = new RecipeAdapter(recipeFor(variant, agency, pick), jobValues(street, agency), {}, {});
  (adapter as unknown as { page: unknown }).page = page;
  let result: { ok: boolean; message: string; data?: Record<string, unknown> };
  try { result = await adapter.fillApplication({} as ProjectRecord) as typeof result; }
  catch (e) { result = { ok: false, message: `threw ${String(e).slice(0, 400)}` }; }
  const out: Out = {
    ok: result.ok, message: String(result.message ?? ""), picked: did.picks.map((p) => `${p};`).join(""), searches: did.searches.map((s) => `${s};`).join(""),
    types: /\/review\?/.test(page.url()) ? did.submitted : did.ticked, at: page.url(),
    notServed: result.data?.notServed ?? null, basis: result.data?.notServedBasis ?? null,
    aging: (result.data?.agingNotes as string[] | undefined) ?? [], drift: (result.data?.driftWarnings as string[] | undefined) ?? [], failedAt: result.data?.failedStepIndex ?? null,
  };
  await ctx.close().catch(() => undefined);
  return out;
}
const say = (o: Out): string => `ok=${o.ok} at=${o.at.replace(base, "")} picked=${JSON.stringify(o.picked)} searches=${JSON.stringify(o.searches)} types=${JSON.stringify(o.types)} notServed=${JSON.stringify(o.notServed)} basis=${JSON.stringify(o.basis)} failedAt=${JSON.stringify(o.failedAt)} msg=${o.message.slice(0, 420)} aging=${JSON.stringify(o.aging.filter((a) => /address|served/i.test(a)))} drift=${JSON.stringify(o.drift.slice(0, 4))}`;
const reachedReview = (o: Out): boolean => /\/review\?/.test(o.at) && o.ok;
const OWN_TYPE = "Zzcounty County/Residential - Structural";

try {
  // ── the run the log describes ──────────────────────────────────────────────────────────────
  const live = await replay("live", "100 D Ave");
  check("MUST-PASS live: the job's own `100 AVE \"D\"` COUNTY row is the ONE row selected — never another agency's version (DEQ), never the other letter", live.picked === "county-d;", say(live));
  check("MUST-PASS live: the search is this job's — its number and the letter, then ONCE more by the street type; the learn job's recorded \"999\" / \"Zzz\" are never typed", live.searches === "100|D;100|Ave;", say(live));
  check("MUST-PASS live: the run log says the second search and the row it found", live.aging.some((a) => /searched again by "Ave"/.test(a)) && live.aging.some((a) => /COUNTY APPLICATIONS/.test(a) && /second search/.test(a)), say(live));
  check("MUST-PASS live: \"Residential - Structural\" is ticked under the county's heading and the run reaches review", reachedReview(live) && live.types === OWN_TYPE, say(live));
  check("MUST-PASS live: nothing says \"not served\" (the county files here)", live.notServed === null && !/not served/i.test(live.message), say(live));

  // ── the page as the owner saw it: two rows, the sentence standing until a row is selected ──
  const two = await replay("two", "100 D Ave");
  check("MUST-PASS two rows that differ only in the quoted letter: the job's letter is selected, and the sentence over the unselected list is not a verdict", two.picked === "county-d;" && two.notServed === null && reachedReview(two) && two.types === OWN_TYPE, say(two));
  check("MUST-PASS two rows: the run log says the sentence stood over a list with no row selected", two.aging.some((a) => /no row selected yet/.test(a)), say(two));
  const twoE = await replay("two", "100 E Ave");
  check("MUST-PASS an \"E Ave\" job (a compass letter): the \"E\" row, never \"D\"", twoE.picked === "county-e;" && reachedReview(twoE), say(twoE));
  const liveE = await replay("live", "100 E Ave");
  check("MUST-PASS an \"E Ave\" job whose first search lists nothing: searched once more by the type, the \"E\" row", liveE.picked === "county-e;" && liveE.searches === "100|E;100|Ave;" && reachedReview(liveE), say(liveE));
  const noAgency = await replay("two", "100 D Ave", "");
  check("MUST-PASS the recorded description (\"City Applications\") never rejects the job's own row: no agency known, a structural recipe, both rows COUNTY → the job's row", noAgency.picked === "county-d;" && reachedReview(noAgency), say(noAgency));
  const mixed = await replay("mixed", "100 D Ave");
  check("MUST-PASS one list holds the name-first DEQ row and the type-first quoted COUNTY rows: the issuing agency's `AVE \"D\"` row is selected — never DEQ's, never \"E\"", mixed.picked === "county-d;" && mixed.notServed === null && reachedReview(mixed) && mixed.types === OWN_TYPE, say(mixed));
  const mixedE = await replay("mixed", "100 E Ave");
  check("MUST-PASS ...and an \"E Ave\" job takes the \"E\" row from that list (the \"D\" rows are another street)", mixedE.picked === "county-e;" && reachedReview(mixedE), say(mixedE));
  const auto = await replay("auto", "100 D Ave");
  check("MUST-PASS the portal took the letter search's single match itself (another agency's version; no list, the sentence): not a verdict yet — searched ONCE more by the street type, the county's row selected",
    auto.searches === "100|D;100|Ave;" && auto.picked === "county-d;" && auto.notServed === null && reachedReview(auto) && auto.types === OWN_TYPE, say(auto));
  const unconfirmed = await replay("live", "100 D Ave", "");
  check("MUST-EXCLUDE no issuing agency known and the only version listed is an agency's labelled one (DEQ) that offers no services: that version's answer, a stop for a person — never \"not served\"",
    !unconfirmed.ok && unconfirmed.notServed === null && unconfirmed.types === "" && /not known to be the issuing agency's/.test(unconfirmed.message) && /is not offered here/.test(unconfirmed.message) && !/not served there/.test(unconfirmed.message), say(unconfirmed));
  const single = await replay("single", "100 D Ave");
  check("MUST-PASS one row inside the layout table: the wrapper <tr> is not a second, equal version — the row is selected", single.picked === "county-d;" && reachedReview(single), say(single));

  // ── no row this run may click: a named stop, nothing clicked ───────────────────────────────
  const none = await replay("live", "100 F Ave");
  check("MUST-EXCLUDE no row is the job's (an \"F Ave\" job): NOTHING is selected — not through the recorded \"Select\" fallback either — and no type is ticked", none.picked === "" && none.types === "" && !none.ok && !/\/review/.test(none.at), say(none));
  check("MUST-EXCLUDE ...the stop names the rows listed (address and description only), is worded \"is not offered here\", and carries no notServed",
    /100 AVE "D", COUNTY APPLICATIONS/.test(none.message) && /100 AVE "E", COUNTY APPLICATIONS/.test(none.message) && /is not offered here/.test(none.message)
    && !/FIXTURE|SAMPLE|00S0000/.test(none.message) && none.notServed === null && /Searched twice/.test(none.message), say(none));
  check("MUST-EXCLUDE ...the stop is the run's own message at the pick step — never a retried \"Recipe step failed\" that names the learn job's recorded row (\"City Applications\")",
    /^Address row:/.test(none.message) && !/Recipe step failed|City Applications/.test(none.message) && none.failedAt === 4, say(none));
  const tie = await replay("tie", "100 D Ave");
  check("MUST-EXCLUDE two rows read as the job's address equally: NOTHING is selected, the stop names both", tie.picked === "" && !tie.ok && /2 rows read as this job's address/.test(tie.message) && /is not offered here/.test(tie.message) && tie.notServed === null, say(tie));

  // ── the sentence after a selected row ──────────────────────────────────────────────────────
  const noservice = await replay("noservice", "100 D Ave");
  check("MUST KEEP (portal-truth D5): the job's own row selected, no other version listed, and the portal still says it — the verdict stands, with what it stood on",
    noservice.picked === "county-d;" && !noservice.ok && noservice.notServed === SENTENCE && noservice.basis === "row-selected" && noservice.types === "", say(noservice));
  const versions = await replay("versions", "100 D Ave");
  check("MUST-EXCLUDE the selected version lists no services and ANOTHER version of the address is listed: a pick problem for a person — no notServed",
    versions.picked === "county-d;" && !versions.ok && versions.notServed === null && /other version\(s\) of this address/.test(versions.message) && /City Applications/.test(versions.message) && /is not offered here/.test(versions.message), say(versions));

  // ── the record type under the issuing agency's group ───────────────────────────────────────
  const twogroups = await replay("twogroups", "100 D Ave");
  check("MUST-PASS the same type under two agency headings: the one under the job's issuing agency is ticked", reachedReview(twogroups) && twogroups.types === OWN_TYPE, say(twogroups));
  const othergroup = await replay("othergroup", "100 D Ave");
  check("MUST-EXCLUDE the type stands only under ANOTHER county's heading: nothing is ticked, the stop names the heading and the agency",
    othergroup.types === "" && !othergroup.ok && !/\/review/.test(othergroup.at) && /Zzother County/.test(othergroup.message) && /Zzcounty County/.test(othergroup.message) && /is not offered here/.test(othergroup.message), say(othergroup));

  // ── the fix round on the PR #304 review ────────────────────────────────────────────────────
  // A — the recipe's OWN recorded click selects the row (the learner's fallback shape).
  const legacy = await replay("legacy", "100 D Ave", "Zzcounty County", "legacy");
  check("A MUST KEEP (the reviewer's probe v1): the recorded plain \"Select\" click picks the job's own, only row and the portal says it has no services — the run STOPS with the verdict, as main does; it never walks on to review",
    legacy.picked === "county-d;" && !legacy.ok && !/\/review/.test(legacy.at) && legacy.notServed === SENTENCE && legacy.basis === "row-selected", say(legacy));
  const legacyE = await replay("two", "100 E Ave", "Zzcounty County", "legacy");
  check("A MUST-PASS: that recorded click goes through the one picker — the job's own row (\"E\"), never the donor's description or the first \"Select\"", legacyE.picked === "county-e;" && reachedReview(legacyE) && legacyE.types === OWN_TYPE, say(legacyE));
  const legacyNone = await replay("two", "100 F Ave", "Zzcounty County", "legacy");
  check("A MUST-EXCLUDE: ...and with no row for the job it selects NOTHING (a named stop), not the first \"Select\"", legacyNone.picked === "" && !legacyNone.ok && /^Address row:/.test(legacyNone.message) && /is not offered here/.test(legacyNone.message), say(legacyNone));

  // C — the second search only after a positive no-result answer.
  const took = await replay("took", "100 D Ave");
  check("C MUST-PASS: the portal took the search's single match itself and says so (no list, its services shown): NO second search replaces it — the type is ticked and the run reaches review",
    took.searches === "100|D;" && took.picked === "" && reachedReview(took) && took.types === OWN_TYPE, say(took));
  const empty = await replay("live", "777 D Ave");
  check("C MUST-EXCLUDE: both searches answer \"not found\" — the work location is empty: a named stop at the pick, never \"stopped at review\" as ok",
    !empty.ok && !/\/review/.test(empty.at) && empty.searches === "777|D;777|Ave;" && /^Address row:/.test(empty.message) && /is not offered here/.test(empty.message) && /Address Not Found/.test(empty.message) && empty.notServed === null && empty.types === "", say(empty));

  // D — the grid's own Address / City / ZIP cells.
  const cells = await replay("cells", "100 D Ave");
  check("D MUST-EXCLUDE: a row whose City cell is another city is never picked because its OWNER cell names the job's city", cells.picked === "" && !cells.ok && /^Address row:/.test(cells.message) && /is not offered here/.test(cells.message), say(cells));

  // G5 — a second search that changed nothing is not "searched twice".
  const stuck = await replay("stuck", "100 F Ave");
  check("G5 MUST-EXCLUDE: the second Search click left the list as it was — the stop does not claim \"Searched twice\", and the run log says the list did not change",
    stuck.picked === "" && !stuck.ok && /^Address row:/.test(stuck.message) && !/Searched twice/.test(stuck.message) && stuck.drift.some((d) => /did not change/.test(d)), say(stuck));

  // G1 — "is an address list on the page": rows of a results grid with a Select control AND an address.
  {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const count = async (body: string): Promise<number> => { await page.setContent(`<!doctype html><html><body>${body}</body></html>`); return listedAddressRowCount(page); };
    const ack = await count(`<table><tr><td><input type="checkbox" id="a"></td><td><label for="a">I have read notice 2 of the permit guide</label></td></tr></table><p>${SENTENCE}</p>`);
    check("G1 MUST-EXCLUDE: an acknowledgement row (one checkbox, a digit in its words) is not an address list", ack === 0, `counted ${ack}`);
    const grid = await count(`<table><tr><td><table><tr><th>Action</th><th>Address</th><th>Description</th></tr>
      <tr><td><a href="#">Select</a></td><td>100 AVE "D", COUNTY APPLICATIONS, TESTVILLE ZZ 00001</td><td>COUNTY APPLICATIONS</td></tr>
      <tr><td><a href="#">Select</a></td><td>2500 HWY 101, TESTVILLE ZZ 00001</td><td>CITY APPLICATIONS</td></tr></table></td></tr></table>`);
    check("G1 MUST-PASS: the rows of a results grid (inside its layout table) are counted once each", grid === 2, `counted ${grid}`);
    const radios = await count(`<table><tr><th></th><th>Address</th></tr><tr><td><input type="radio" name="r"></td><td>150 N CAPITOL BLVD, Testville ZZ 00001</td></tr><tr><td><input type="radio" name="r"></td><td>150 N CAPITOL BLVD, B C O T, Testville ZZ 00001</td></tr></table>
      <table><tr><td><input type="radio" name="q"></td><td>Yes, 2 or more</td></tr></table><table><tr><td><a href="#">Select</a></td><td>License 12345 — Example Electric LLC</td></tr></table>`);
    check("G1 MUST-PASS: radio rows that carry an address are counted; a Yes / No row and a licence row are not", radios === 2, `counted ${radios}`);
    await ctx.close().catch(() => undefined);
  }

  // G4 — the LEARN door asks the same one decision: a tie or "no row" is a named refusal, never a click.
  {
    type Chooser = { page: unknown; typeaheadSite: { street: string; city?: string; zip?: string }; chooseProjectAddressRow(steps: RecipeStep[]): Promise<boolean>; addressRowRefusal?: string | null };
    const learn = async (variant: string, street: string) => {
      const ctx = await browser.newContext();
      await ctx.addInitScript({ content: "globalThis.__name = globalThis.__name || ((f) => f);" });
      const page = await ctx.newPage();
      did.picks = [];
      await page.goto(`${base}/wl/${variant}`);
      await page.waitForSelector("#results");
      const adapter = new AutoLearnAdapter("Address Row Smoke", {} as never, { maxPages: 1, siteIdentity: { city: "Testville", zip: "00001", homeownerName: "Pat Example", isElectrical: false, issuingAgency: "Zzcounty County" } });
      const a = adapter as unknown as Chooser;
      a.page = page;
      a.typeaheadSite = { street, city: "Testville", zip: "00001" };
      const steps: RecipeStep[] = [];
      const chose = await a.chooseProjectAddressRow(steps).catch((e: unknown) => { console.error(e); return false; });
      const out = { chose, picked: did.picks.join(";"), recorded: steps.length, refusal: String(a.addressRowRefusal ?? "") };
      await ctx.close().catch(() => undefined);
      return out;
    };
    const lTie = await learn("tie", "100 D Ave");
    check("G4 MUST-EXCLUDE learn: two rows read as the job's address equally — NOTHING is clicked or recorded, the refusal names both", lTie.chose === false && lTie.picked === "" && lTie.recorded === 0 && /2 rows read as this job's address/.test(lTie.refusal), JSON.stringify(lTie));
    const lNone = await learn("two", "100 F Ave");
    check("G4 MUST-EXCLUDE learn: no row is the job's — NOTHING is clicked, and a named refusal stands (so the pass cannot fall through to the first \"Select\")", lNone.chose === false && lNone.picked === "" && /none of the 2 row\(s\) listed is this job's address/.test(lNone.refusal), JSON.stringify(lNone));
    const lOwn = await learn("two", "100 E Ave");
    check("G4 MUST-PASS learn: the job's own row is clicked and recorded", lOwn.chose === true && lOwn.picked === "county-e" && lOwn.recorded === 1 && lOwn.refusal === "", JSON.stringify(lOwn));
  }
} finally {
  await browser.close().catch(() => undefined);
  await new Promise<void>((r) => server.close(() => r()));
}
if (failures) { console.error(`\n${failures} of ${checks} address-row-by-job-address check(s) FAILED.`); process.exit(1); }
console.log(`\nAll ${checks} address-row-by-job-address checks passed (real Chromium, replica portal).`);
process.exit(0);
