// A BANDED OR LISTED DESIGN VALUE NEVER LANDS OFFICIAL (#394, follow-up to #333 / #366).
//
// The design-criteria lookup keeps a value only when its source gives ONE value for the quantity. On
// a .gov host a kept value lands `official` (rule 3), so a band or a second value that slips past the
// check becomes a "verified" fact that is only true for part of the jurisdiction. #366 closed most of
// the band vocabulary; three gaps were left on the QUOTE path (the model's own quote):
//   - a second number set off by a tab or a space ("Ground snow load: 25 psf<TAB>40") kept 25;
//   - "or more" / "or less" / "or higher" bands ("25 psf (4,000 ft or less)") kept 25;
//   - the same words on the PAGE path (the page this process read) bound the base line.
//
// WHAT THIS FILE REFUSES TO LET REGRESS:
//   MUST-EXCLUDE every example in #394, and the gaps above, on two layouts (PDF "=" lines and HTML
//                ":" notes), for ground snow, roof snow and frost: dropped, reported as a band or a list.
//   MUST-PASS    a plain single value is kept and lands official on a .gov page that confirms it; a band
//                of a DIFFERENT quantity next to it does not drop it; a code or table reference after
//                the value ("per ASCE 7-22 Section 7.2") is not a second value; a label holding digits
//                still binds on the page path.
// Not covered: "Mountain" alone is not a band word (it names agencies such as Mountain View).
// Fixtures are SYNTHETIC (invented jurisdictions, example .gov hosts). Nothing reaches the network.
//
//   npx tsx backend/test/designCriteriaBandOneValue.test.ts
import "./_isolate"; // FIRST: temp cwd, off the network
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "design-criteria-band-one-value-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTO_STAGE_STEPS = "0";
for (const k of ["CLIENT_NOTIFICATIONS", "BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH"]) process.env[k] = "off";
delete process.env.ANTHROPIC_API_KEY;

const { openDatabase } = await import("../src/db");
const CP = await import("../src/codeProfiles");
const { parseDesignCriteriaLookup } = await import("../src/llm");
const db = await openDatabase();

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const CITY = { state: "ZQ", ahj: "City of Larchmere" };
const PDF_URL = "https://www.larchmerezq.gov/DocumentCenter/View/41/Design-Criteria";
const HTML_URL = "https://www.larchmerezq.gov/departments/building/design-criteria";
const LAYOUTS = [["PDF", PDF_URL, " ="], ["HTML", HTML_URL, ":"]] as const;
const Q3 = [
  { key: "groundSnowLoadPsf", label: "Ground Snow Load", v: 25, u: "psf", b: 40 },
  { key: "roofSnowLoadPsf", label: "Roof Snow Load", v: 25, u: "psf", b: 40 },
  { key: "frostDepthIn", label: "Frost Depth", v: 30, u: "inches", b: 42 },
] as const;
type Key = (typeof Q3)[number]["key"];
// A table-shaped quote that binds nothing by itself: only the page's own line can bind the value.
const UNBOUND: Record<Key, string> = {
  groundSnowLoadPsf: "Wind Speed (mph) Snow (psf)\n115 25", roofSnowLoadPsf: "Wind Speed (mph) Snow (psf)\n115 25", frostDepthIn: "Wind Speed (mph) Depth (in)\n115 30",
};
const fromQuote = (key: Key, v: number, url: string, quote: string) =>
  parseDesignCriteriaLookup({ [key]: { value: v, sourceUrl: url, quote } } as never, true, false, CITY);
const kept = (r: ReturnType<typeof parseDesignCriteriaLookup>, key: Key) => r.values.filter((x) => x.criterion === key);
const fromPage = (key: Key, v: number, url: string, text: string) =>
  kept(parseDesignCriteriaLookup({ [key]: { value: v, sourceUrl: url, quote: UNBOUND[key] } } as never, true, false, CITY, [{ url, text }]), key);

// Every way #394 and its follow-up print a band or a second value. `sep` is the layout's separator.
const BANDED = (label: string, v: number, u: string, b: number, sep: string): string[] => [
  // #394's examples
  `${label}${sep} ${v} ${u}\n4,001 ft and higher: ${b} ${u}`,
  `${label}${sep} ${v} ${u}\n> 4,000 ft: ${b} ${u}`,
  `${label}${sep} ${v} ${u}\nAltitude 4,000 - 6,000 ft: ${b} ${u}`,
  `${label}${sep} ${v} ${u}\nMountain areas: ${b} ${u}`,
  `${label}${sep} ${v} ${u} (up to 4,000 ft)`,
  `${label} (Zone A)${sep} ${v} ${u}\nZone B${sep} ${b} ${u}`,
  `${label} (Zone 2)${sep} ${v}`,
  `${label} (High Zone) ${v} ${u}`,
  // the gaps closed here: "or more / or less" words, and a second number after a tab or a space
  `${label}${sep} ${v} ${u} (4,000 ft or less)`,
  `${label}${sep} ${v} ${u}\n4,001 ft or more: ${b} ${u}`,
  `${label}${sep} ${v} ${u}; ${b} ${u} at 4,000 ft or higher`,
  `${label}${sep} ${v} ${u}\t${b}`,
  `${label}${sep} ${v} ${u} ${b}`,
  `${label}${sep} ${v} ${u}\t${b} ${u}`,
  `${label}${sep} ${v} ${u} ≤ 4,000 ft`,
];

console.log("the quote path: a banded or listed value is dropped");

await check("sanity: the clean line IS kept for each quantity on both layouts (so each exclusion tests its band, not the fixture)", () => {
  for (const { key, label, v, u } of Q3) for (const [layout, url, sep] of LAYOUTS) {
    assert.equal(kept(fromQuote(key, v, url, `${label}${sep} ${v} ${u}`), key).length, 1, `${layout} ${key}`);
  }
});

await check("MUST-EXCLUDE: every banded or listed quote drops the value — ground snow, roof snow, frost, both layouts", () => {
  for (const { key, label, v, u, b } of Q3) for (const [layout, url, sep] of LAYOUTS) {
    for (const quote of BANDED(label, v, u, b, sep)) {
      const r = fromQuote(key, v, url, quote);
      assert.deepEqual(kept(r, key), [], `${layout} ${key}: kept from ${JSON.stringify(quote)}`);
      assert.match(r.notes, /site-specific|range or list/, `${layout} ${key}: ${JSON.stringify(quote)} dropped for another reason: ${r.notes}`);
    }
  }
});

await check("MUST-EXCLUDE: Helm's follow-up on #366 — 'Ground snow load: 25 psf<TAB>40' is a list, not 25", () => {
  const r = fromQuote("groundSnowLoadPsf", 25, HTML_URL, "Ground snow load: 25 psf\t40");
  assert.deepEqual(kept(r, "groundSnowLoadPsf"), [], r.notes);
  assert.match(r.notes, /range or list/);
});

console.log("the page path: the same words on the page block the binding line");

await check("sanity: the clean page line DOES bind each quantity on both layouts", () => {
  for (const { key, label, v, u } of Q3) for (const [layout, url, sep] of LAYOUTS) {
    assert.equal(fromPage(key, v, url, `${label}${sep} ${v} ${u}`).length, 1, `${layout} ${key}`);
  }
});

await check("MUST-EXCLUDE: a page that bands the quantity with 'or more / or less' never binds its base line — both layouts", () => {
  for (const { key, label, v, u, b } of Q3) for (const [layout, url, sep] of LAYOUTS) {
    const base = `${label}${sep} ${v} ${u}`;
    for (const extra of [`4,001 ft or more${sep} ${b} ${u}`, `Sites at 4,000 ft or higher require a site-specific study`, `${label} (4,000 ft or less)${sep} ${v} ${u}`]) {
      for (const text of [`${base}\n${extra}`, `${extra}\n${base}`]) {
        assert.deepEqual(fromPage(key, v, url, text), [], `${layout} ${key}: bound from ${JSON.stringify(text)}`);
      }
    }
  }
});

console.log("what must still hold");

await check("MUST-PASS: a band of a DIFFERENT quantity next to the value does not drop it (#333's case), both layouts", () => {
  for (const [layout, url, sep] of LAYOUTS) {
    const quote = `Ground Snow Load${sep} 25 psf\nRoof Snow Load${sep} 20 psf for elevations 4,500 ft or under; 25 psf for elevations 4,501 ft or more`;
    assert.equal(kept(fromQuote("groundSnowLoadPsf", 25, url, quote), "groundSnowLoadPsf").length, 1, `${layout}: ${quote}`);
  }
});

await check("MUST-PASS: a code or table reference after the value is not a second value", () => {
  for (const quote of [
    "Ground Snow Load = 25 psf per ASCE 7-22 Section 7.2",
    "Ground snow load: 25 psf (IRC Table R301.2(1))",
    "Frost Depth = 30 inches per Section R403.1.4.1",
  ]) {
    const key: Key = /frost/i.test(quote) ? "frostDepthIn" : "groundSnowLoadPsf";
    const v = key === "frostDepthIn" ? 30 : 25;
    const r = fromQuote(key, v, PDF_URL, quote);
    assert.equal(kept(r, key).length, 1, `${JSON.stringify(quote)}: ${r.notes}`);
  }
});

await check("MUST-PASS: a label holding digits still binds on the page path ('Ground Snow Load (ASCE 7-22) = 25 psf')", () => {
  assert.equal(fromPage("groundSnowLoadPsf", 25, PDF_URL, "Ground Snow Load (ASCE 7-22) = 25 psf").length, 1);
});

await check("MUST-PASS: a plain single value lands OFFICIAL on the .gov page that confirms it; a listed one lands nothing", () => {
  const AT = "2026-12-10T12:00:00.000Z";
  const plain = "Ground Snow Load = 25 psf\nFrost Depth = 30 inches";
  const research = fromQuote("groundSnowLoadPsf", 25, PDF_URL, "Ground Snow Load = 25 psf");
  const landed = CP.mergeResearchedDesignCriteria(db, CITY, { ...research, retrieved: [{ url: PDF_URL, text: plain, fetchedAt: AT }] });
  assert.deepEqual(landed.official, ["groundSnowLoadPsf"], JSON.stringify(landed));
  assert.equal(CP.ownCodeProfileRow(db, CITY.state, CITY.ahj)?.profile.designCriteria.groundSnowLoadPsf, 25);

  const OTHER = { state: "ZQ", ahj: "City of Tessbury" };
  const url = "https://www.tessburyzq.gov/DocumentCenter/View/7/Design-Criteria";
  const listed = "Ground snow load: 25 psf\t40";
  const dropped = fromQuote("groundSnowLoadPsf", 25, url, listed);
  CP.mergeResearchedDesignCriteria(db, OTHER, { ...dropped, retrieved: [{ url, text: listed, fetchedAt: AT }] });
  assert.equal(CP.ownCodeProfileRow(db, OTHER.state, OTHER.ahj)?.profile.designCriteria.groundSnowLoadPsf, undefined);
});

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log("\ndesignCriteriaBandOneValue: all checks passed");
process.exit(0);
