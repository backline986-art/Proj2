// A VALUE ITS OWN LINE BINDS IS KEPT (#333, parent #314 finding 2).
//
// A city's official design-criteria PDF printed "Ground Snow Load = 19 psf" on one line and, on the
// next, "Roof Snow Load = 20 psf for elevations ... ft or under; 25 psf ...". The lookup dropped the
// ground snow twice over: (a) the site-condition test read the WHOLE quote, so the roof line's
// "elevations" made the ground snow "site-specific"; (b) a table-shaped quote (a header row, then a
// value row) has no label between one number and the next, so the ground snow was "not bound". The
// plan's lower ground snow was then never compared with the city's.
//
// WHAT THIS FILE REFUSES TO LET REGRESS:
//   MUST-PASS  a site condition counts only in the value's own clause (two-line PDF text, and the
//              same two clauses joined on one line): ground snow kept as pg, roof snow dropped.
//   MUST-PASS  a quote that does not bind the value: a single "<label> [=:] <value> <unit>" line in
//              the page THIS process read binds it, and that line, verbatim, is its quote (an HTML
//              table on a different municipal CMS layout).
//   MUST-EXCLUDE no binding line in the bytes; a line only in the model's answer; the web-lookup path
//              with no bytes; a range/list; a banded ground snow (also wrapped across PDF lines);
//              two lines disagreeing; a roof-snow or pg(asd) number never relabelled Pg.
//   MUST-PASS  a value kept by the new path lands official only through the unchanged landing
//              (official host + quote in the retrieved bytes); otherwise seeded.
//   Universal: no AHJ name or URL in the parser's source.
// Fixtures are SYNTHETIC (invented jurisdictions, example .gov/.org hosts). Nothing reaches the network.
//
//   npx tsx backend/test/designCriteriaLineBinding.test.ts
import "./_isolate"; // FIRST: temp cwd, off the network
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "design-criteria-line-binding-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTO_STAGE_STEPS = "0";
for (const k of ["CLIENT_NOTIFICATIONS", "BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH"]) process.env[k] = "off";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.CODE_RESEARCH;
delete process.env.SKIP_CODE_RESEARCH;

const { openDatabase } = await import("../src/db");
const CP = await import("../src/codeProfiles");
const { parseDesignCriteriaLookup, ClaudeLLMProvider } = await import("../src/llm");
const db = await openDatabase();

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.stack ?? err.message : String(err)}`); }
};

// ── Fixtures ────────────────────────────────────────────────────────────────────────────
// 1. A PDF TEXT EXTRACTION (synthetic city, a CMS "DocumentCenter" PDF): one criterion per line.
const PDF_CITY = { state: "ZQ", ahj: "City of Quillmont" };
const PDF_URL = "https://www.quillmontzq.gov/DocumentCenter/View/88/Design-Criteria-PDF";
const PDF_TEXT = [
  "BUILDING DIVISION",
  "Climatic and Geographic Design Criteria",
  "Ground Snow Load = 19 psf",
  "Roof Snow Load = 20 psf for elevations 4,500 ft or under; 25 psf for elevations above 4,500 ft",
  "Ultimate Design Wind Speed = 115 mph",
  "Frost Depth = 30 inches",
].join("\n");
const TWO_LINES = "Ground Snow Load = 19 psf\nRoof Snow Load = 20 psf for elevations 4,500 ft or under; 25 psf for elevations above 4,500 ft";

// 2. AN HTML TABLE on another municipal CMS layout (synthetic county, a /departments/ page), as the
// page reader renders it: a header row over a value row, then the department's notes in prose.
const HTML_COUNTY = { state: "ZR", ahj: "Brindle County" };
const HTML_URL = "https://www.brindlecountyzr.gov/departments/building-safety/design-criteria";
const HTML_TEXT = [
  "Design Criteria",
  "Wind Speed (mph) | Ground Snow Load (psf) | Frost Depth (in) | Seismic",
  "115 | 19 | 30 | B",
  "Notes",
  "Ground snow load: 19 psf",
  "Frost depth: 30 inches below finished grade",
].join("\n");
const TABLE_QUOTE = "Wind Speed (mph) Ground Snow Load (psf) Frost Depth (in) Seismic 115 19 30 B";

const ans = (over: Record<string, unknown>) => over;
const snow = (r: ReturnType<typeof parseDesignCriteriaLookup>) => r.values.filter((v) => v.criterion === "groundSnowLoadPsf");
const roof = (r: ReturnType<typeof parseDesignCriteriaLookup>) => r.values.find((v) => v.criterion === "roofSnowLoadPsf");

console.log("(a) a site condition counts only in the value's own clause");

await check("MUST-PASS: two-line PDF quote -> ground snow 19 kept with qualifier pg; roof snow 20 dropped as site-specific", () => {
  const r = parseDesignCriteriaLookup(ans({
    groundSnowLoadPsf: { value: 19, sourceUrl: PDF_URL, quote: TWO_LINES },
    roofSnowLoadPsf: { value: 20, sourceUrl: PDF_URL, quote: TWO_LINES },
  }), true, false, PDF_CITY);
  assert.deepEqual(snow(r).map((v) => [v.value, v.qualifier]), [[19, "pg"]], r.notes);
  assert.equal(roof(r), undefined, "the banded roof snow was kept");
  assert.match(r.notes, /roofSnowLoadPsf 20 \(quote makes the value site-specific\)/);
});

await check("MUST-PASS: the same two clauses joined on ONE line -> the next label ends the ground-snow clause", () => {
  const oneLine = TWO_LINES.replace("\n", " ");
  const r = parseDesignCriteriaLookup(ans({
    groundSnowLoadPsf: { value: 19, sourceUrl: PDF_URL, quote: oneLine },
    roofSnowLoadPsf: { value: 20, sourceUrl: PDF_URL, quote: oneLine },
  }), true, false, PDF_CITY);
  assert.deepEqual(snow(r).map((v) => [v.value, v.qualifier]), [[19, "pg"]], r.notes);
  assert.equal(roof(r), undefined);
});

await check("MUST-EXCLUDE: a genuinely banded ground snow ('ground snow 25 psf above 1,000 ft') stays site-specific", () => {
  for (const quote of [
    "Ground snow load 25 psf above 1,000 ft",
    "Ground Snow Load = 25 psf for sites at\nelevations above 1,000 ft", // a PDF's wrapped line
    "For elevations above 1,000 ft, ground snow load = 25 psf",
    "Ground snow load = 25 psf, for elevations: 1,000 ft and above",
    "Ground snow load 25 psf below 3000 ft; site-specific above",
  ]) {
    const r = parseDesignCriteriaLookup(ans({ groundSnowLoadPsf: { value: 25, sourceUrl: PDF_URL, quote } }), true, false, PDF_CITY, [{ url: PDF_URL, text: quote }]);
    assert.deepEqual(snow(r), [], `kept from ${JSON.stringify(quote)}`);
    assert.match(r.notes, /site-specific/, quote);
  }
});

await check("MUST-EXCLUDE: a ground snow whose OWN line is banded is dropped even when another line is not", () => {
  const quote = "Ground snow load = 25 psf above 1,000 ft\nRoof snow load = 25 psf";
  const r = parseDesignCriteriaLookup(ans({ groundSnowLoadPsf: { value: 25, sourceUrl: PDF_URL, quote } }), true, false, PDF_CITY);
  assert.deepEqual(snow(r), [], "the roof line's unconditioned 25 let the banded ground snow through");
});

console.log("(b) a value the quote does not bind, bound by its own line in the bytes this process read");

await check("MUST-PASS: table-shaped quote + page text with 'Ground snow load: 19 psf' -> kept, the line verbatim as its quote", () => {
  const r = parseDesignCriteriaLookup(ans({
    groundSnowLoadPsf: { value: 19, sourceUrl: HTML_URL, quote: TABLE_QUOTE },
    frostDepthIn: { value: 30, sourceUrl: HTML_URL, quote: TABLE_QUOTE },
  }), true, false, HTML_COUNTY, [{ url: HTML_URL, text: HTML_TEXT }]);
  const g = snow(r);
  assert.equal(g.length, 1, r.notes);
  assert.equal(g[0].value, 19);
  assert.equal(g[0].qualifier, "pg");
  assert.equal(g[0].quote, "Ground snow load: 19 psf");
  assert.ok(HTML_TEXT.split("\n").includes(g[0].quote), "the quote is not a line of the page's bytes");
  const f = r.values.find((v) => v.criterion === "frostDepthIn");
  assert.equal(f?.value, 30);
  assert.equal(f?.quote, "Frost depth: 30 inches below finished grade");
});

await check("MUST-PASS: the PDF layout too — a table-shaped quote binds by the PDF's own '=' line", () => {
  const quote = "Ground Snow Load Roof Snow Load Wind Speed\n19 psf 20 psf 115 mph";
  const r = parseDesignCriteriaLookup(ans({ groundSnowLoadPsf: { value: 19, sourceUrl: PDF_URL, quote } }), true, false, PDF_CITY, [{ url: PDF_URL, text: PDF_TEXT }]);
  // "Roof Snow Load" is the label nearest 19 in the header: labelled roof, not unbound — dropped.
  assert.deepEqual(snow(r), [], "a number the quote labels roof snow was re-bound to ground snow");
  const quote2 = "Wind Speed Ground Snow Load Frost Depth\n115 mph 19 psf 30 inches";
  const r2 = parseDesignCriteriaLookup(ans({ groundSnowLoadPsf: { value: 19, sourceUrl: PDF_URL, quote: quote2 } }), true, false, PDF_CITY, [{ url: PDF_URL, text: PDF_TEXT }]);
  assert.deepEqual(snow(r2).map((v) => [v.value, v.qualifier, v.quote]), [[19, "pg", "Ground Snow Load = 19 psf"]], r2.notes);
});

await check("MUST-EXCLUDE: no binding line anywhere in the retrieved bytes -> dropped", () => {
  const text = HTML_TEXT.split("\n").filter((l) => !/^Ground snow load:/.test(l)).join("\n");
  const r = parseDesignCriteriaLookup(ans({ groundSnowLoadPsf: { value: 19, sourceUrl: HTML_URL, quote: TABLE_QUOTE } }), true, false, HTML_COUNTY, [{ url: HTML_URL, text }]);
  assert.deepEqual(snow(r), []);
  assert.match(r.notes, /groundSnowLoadPsf 19 \(quote does not bind the value to ground snow\)/);
});

await check("MUST-EXCLUDE: a binding line that exists only in the model's answer, not in the bytes -> dropped", () => {
  const text = HTML_TEXT.split("\n").filter((l) => !/^Ground snow load:/.test(l)).join("\n");
  const r = parseDesignCriteriaLookup(ans({
    groundSnowLoadPsf: { value: 19, sourceUrl: HTML_URL, quote: TABLE_QUOTE },
    notes: "Ground snow load: 19 psf",
    roofSnowLoadPsf: { value: 19, sourceUrl: HTML_URL, quote: "Ground snow load: 19 psf" },
  }), true, false, HTML_COUNTY, [{ url: HTML_URL, text }]);
  assert.deepEqual(snow(r), []);
});

await check("MUST-EXCLUDE: a line on a page the value does NOT cite never binds it", () => {
  const r = parseDesignCriteriaLookup(ans({ groundSnowLoadPsf: { value: 19, sourceUrl: `${HTML_URL}-2024`, quote: TABLE_QUOTE } }), true, false, HTML_COUNTY, [{ url: HTML_URL, text: HTML_TEXT }]);
  assert.deepEqual(snow(r), []);
});

await check("MUST-EXCLUDE: the web-lookup path (no retrieved bytes) keeps an unbound value dropped", async () => {
  const r = parseDesignCriteriaLookup(ans({ groundSnowLoadPsf: { value: 19, sourceUrl: HTML_URL, quote: TABLE_QUOTE } }), true, false, HTML_COUNTY);
  assert.deepEqual(snow(r), []);
  // The provider's own web round with no issuer page: nothing read, nothing re-bound.
  const provider = new ClaudeLLMProvider("sk-ant-test-not-a-key");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (provider as any).askWithWebSearch = async () => ({
    text: JSON.stringify({ groundSnowLoadPsf: { value: 19, sourceUrl: HTML_URL, quote: TABLE_QUOTE } }),
    searches: 1, groundedSearches: 1, fetches: 0, fetchedUrls: [], stopReason: "end_turn", resultUrls: [HTML_URL], resultTitles: {}, model: "claude-test",
  });
  const web = await provider.researchDesignCriteria(HTML_COUNTY);
  assert.deepEqual(web.values.filter((v) => v.criterion === "groundSnowLoadPsf"), []);
  assert.equal(web.retrieved, undefined, "the web lookup claims bytes it never read");
});

await check("MUST-EXCLUDE: ranges and lists ('20-25 psf', '20, 25 psf') never bind, in the quote or on a page line", () => {
  for (const line of ["Ground snow load: 20-25 psf", "Ground snow load: 20, 25 psf", "Ground snow load = 20 to 25 psf"]) {
    const r = parseDesignCriteriaLookup(ans({ groundSnowLoadPsf: { value: 20, sourceUrl: HTML_URL, quote: "Snow (psf) Wind (mph) 115 20" } }), true, false, HTML_COUNTY, [{ url: HTML_URL, text: line }]);
    assert.deepEqual(snow(r), [], line);
    const q = parseDesignCriteriaLookup(ans({ groundSnowLoadPsf: { value: 20, sourceUrl: HTML_URL, quote: line } }), true, false, HTML_COUNTY, [{ url: HTML_URL, text: line }]);
    assert.deepEqual(snow(q), [], `quote ${line}`);
  }
});

await check("MUST-EXCLUDE: a banded page line ('Ground snow load = 25 psf above 1,000 ft') never binds", () => {
  const r = parseDesignCriteriaLookup(ans({ groundSnowLoadPsf: { value: 25, sourceUrl: PDF_URL, quote: "Wind Ground snow 115 25" } }), true, false, PDF_CITY,
    [{ url: PDF_URL, text: "Ground snow load = 25 psf above 1,000 ft\nGround snow load = 25 psf for sites at\nelevations above 1,000 ft" }]);
  assert.deepEqual(snow(r), []);
});

await check("MUST-EXCLUDE: two page lines binding different ground snows -> not one value, dropped", () => {
  const r = parseDesignCriteriaLookup(ans({ groundSnowLoadPsf: { value: 19, sourceUrl: PDF_URL, quote: "Wind Ground snow 115 19" } }), true, false, PDF_CITY,
    [{ url: PDF_URL, text: "Ground Snow Load = 19 psf\nGround Snow Load (Zone 2) = 30 psf" }]);
  assert.deepEqual(snow(r), []);
  const banded = parseDesignCriteriaLookup(ans({ groundSnowLoadPsf: { value: 19, sourceUrl: PDF_URL, quote: "Wind Ground snow 115 19" } }), true, false, PDF_CITY,
    [{ url: PDF_URL, text: "Ground Snow Load = 19 psf\nGround Snow Load = 30 psf above 6,000 ft" }]);
  assert.deepEqual(snow(banded), [], "a page with an elevation band above it publishes no one value");
});

await check("MUST-EXCLUDE: a roof-snow number is never relabelled Pg (the page's only line for it is roof snow)", () => {
  const r = parseDesignCriteriaLookup(ans({ groundSnowLoadPsf: { value: 20, sourceUrl: PDF_URL, quote: "Wind Speed Snow Load\n115 mph 20 psf" } }), true, false, PDF_CITY,
    [{ url: PDF_URL, text: "Roof Snow Load = 20 psf\nFlat roof snow load pf = 20 psf" }]);
  assert.deepEqual(snow(r), [], "a roof snow line became the ground snow");
});

await check("MUST-EXCLUDE: a pg(asd) number is never relabelled Pg — the page's pg(asd) line keeps it pg_asd", () => {
  const page = [{ url: PDF_URL, text: "Ground snow load pg(asd) = 19 psf" }];
  const r = parseDesignCriteriaLookup(ans({ groundSnowLoadPsf: { value: 19, sourceUrl: PDF_URL, quote: "Wind Speed Snow Load\n115 mph 19 psf" } }), true, false, PDF_CITY, page);
  assert.deepEqual(snow(r).map((v) => v.qualifier), ["pg_asd"], r.notes);
  const asd = parseDesignCriteriaLookup(ans({ groundSnowLoadAsdPsf: { value: 19, sourceUrl: PDF_URL, quote: "Wind Speed Snow Load\n115 mph 19 psf" } }), true, false, PDF_CITY, page);
  assert.ok(!asd.values.some((v) => v.qualifier === "pg"), JSON.stringify(asd.values));
  // A page with both quantities on their own lines: the pg(asd) number stays pg(asd).
  const both = parseDesignCriteriaLookup(ans({ groundSnowLoadPsf: { value: 19, sourceUrl: PDF_URL, quote: "Wind Speed Snow Load\n115 mph 19 psf" } }), true, false, PDF_CITY,
    [{ url: PDF_URL, text: "Ground snow load pg = 27 psf\nGround snow load pg(asd) = 19 psf" }]);
  assert.ok(!snow(both).some((v) => v.qualifier === "pg" && v.value === 19), JSON.stringify(both.values));
});

console.log("the landing is unchanged: official only from an official host with the line in the bytes");

const AT = "2026-11-20T12:00:00.000Z";
const own = (who: { state: string; ahj: string }) => CP.ownCodeProfileRow(db, who.state, who.ahj)?.profile ?? null;
const cite = (who: { state: string; ahj: string }, field: string) => own(who)?.citations.filter((c) => c.field === `designCriteria.${field}`).pop();
const providerAnswering = (answer: Record<string, unknown>) => {
  const provider = new ClaudeLLMProvider("sk-ant-test-not-a-key");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (provider as any).askWithWebSearch = async () => ({
    text: JSON.stringify(answer), searches: 1, groundedSearches: 1, fetches: 1, fetchedUrls: [], stopReason: "end_turn", resultUrls: [], resultTitles: {}, model: "claude-test",
  });
  return provider;
};

await check("MUST-PASS: the web round grounded on the issuer page (HTML) binds the line, and it lands OFFICIAL on the .gov host", async () => {
  const research = await providerAnswering({ groundSnowLoadPsf: { value: 19, sourceUrl: HTML_URL, quote: TABLE_QUOTE } })
    .researchDesignCriteria({ ...HTML_COUNTY, issuerPage: { url: HTML_URL, text: HTML_TEXT } });
  assert.equal(snow(research)[0]?.quote, "Ground snow load: 19 psf", research.notes);
  const r = CP.mergeResearchedDesignCriteria(db, HTML_COUNTY, { ...research, retrieved: [{ url: HTML_URL, text: HTML_TEXT, fetchedAt: AT }] });
  assert.deepEqual(r.official, ["groundSnowLoadPsf"], JSON.stringify(r));
  assert.equal(own(HTML_COUNTY)?.designCriteria.groundSnowLoadPsf, 19);
  const c = cite(HTML_COUNTY, "groundSnowLoadPsf");
  assert.equal(c?.tier, "official");
  assert.equal(c?.quote, "Ground snow load: 19 psf");
  assert.equal(own(HTML_COUNTY)?.confidence, "seeded", "the row is never stamped verified");
});

await check("MUST-PASS: the PDF two-line page lands its ground snow OFFICIAL too (the probe's read as the bytes)", async () => {
  const research = await providerAnswering({
    groundSnowLoadPsf: { value: 19, sourceUrl: PDF_URL, quote: TWO_LINES },
    roofSnowLoadPsf: { value: 20, sourceUrl: PDF_URL, quote: TWO_LINES },
  }).researchDesignCriteria({ ...PDF_CITY, issuerPage: { url: PDF_URL, text: PDF_TEXT } });
  const r = CP.mergeResearchedDesignCriteria(db, PDF_CITY, { ...research, retrieved: [{ url: PDF_URL, text: PDF_TEXT, fetchedAt: AT }] });
  assert.deepEqual(r.official, ["groundSnowLoadPsf"], JSON.stringify(r));
  assert.equal(own(PDF_CITY)?.designCriteria.groundSnowLoadPsf, 19);
  assert.equal(own(PDF_CITY)?.designCriteria.roofSnowLoadPsf, undefined, "the banded roof snow landed");
});

await check("MUST-PASS: the same binding line on a host that is not official (an unverified .org) lands SEEDED", async () => {
  const ORG = { state: "ZS", ahj: "Village of Harrowgate" };
  const ORG_URL = "https://www.harrowgate.org/building/design-criteria";
  const research = await providerAnswering({ groundSnowLoadPsf: { value: 19, sourceUrl: ORG_URL, quote: TABLE_QUOTE } })
    .researchDesignCriteria({ ...ORG, issuerPage: { url: ORG_URL, text: HTML_TEXT } });
  assert.equal(snow(research)[0]?.quote, "Ground snow load: 19 psf", research.notes);
  const r = CP.mergeResearchedDesignCriteria(db, ORG, { ...research, retrieved: [{ url: ORG_URL, text: HTML_TEXT, fetchedAt: AT }] });
  assert.deepEqual(r.official ?? [], [], JSON.stringify(r));
  assert.equal(own(ORG)?.designCriteria.groundSnowLoadPsf, 19);
  assert.equal(cite(ORG, "groundSnowLoadPsf")?.tier, undefined, "an unverified .org landed official");
});

await check("MUST-PASS: without the retrieved page on the result, the bound value lands SEEDED (no bytes, no official)", async () => {
  const WHO = { state: "ZT", ahj: "Town of Ollerby" };
  const URL_ = "https://www.ollerbyzt.gov/departments/building-safety/design-criteria";
  const research = await providerAnswering({ groundSnowLoadPsf: { value: 19, sourceUrl: URL_, quote: TABLE_QUOTE } })
    .researchDesignCriteria({ ...WHO, issuerPage: { url: URL_, text: HTML_TEXT } });
  const r = CP.mergeResearchedDesignCriteria(db, WHO, research);
  assert.deepEqual(r.official ?? [], []);
  assert.equal(own(WHO)?.designCriteria.groundSnowLoadPsf, 19);
  assert.equal(cite(WHO, "groundSnowLoadPsf")?.tier, undefined);
});

console.log("universality");

await check("no AHJ name or URL lives in the parser's new code (llm.ts binding helpers)", () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/llm.ts"), "utf8");
  const from = src.indexOf("const RUNS_ON");
  const to = src.indexOf("export function parseDesignCriteriaLookup");
  assert.ok(from > 0 && to > from);
  const block = src.slice(from, to);
  assert.doesNotMatch(block, /https?:\/\//);
  assert.doesNotMatch(block, /\b(?:City|County|Town|Village) of\b/);
  for (const fixture of ["Quillmont", "Brindle", "Harrowgate", "Ollerby"]) assert.ok(!src.includes(fixture), fixture);
});

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log("\nall design-criteria line-binding checks passed");
