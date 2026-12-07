// #510 S6 review of PR #594 (Helm, 2026-12-05, smaller): A STATE PAGE THAT LISTS SEVERAL PLACES LANDS AN
// EDITION ONLY ON THE PLACE IT NAMES BESIDE THAT EDITION. "Mesa and Gilbert: 2023 NEC. Chandler: local."
// fitted Chandler because the quote names Chandler anywhere. On the state's own domain the AHJ's name
// (or, for a statewide family, the statewide words) must now sit in the SAME sentence or list item as
// the edition it binds. A page's place names cannot be counted without a gazetteer, so the rule holds
// on every state page.
//
// Driven through the real landing function (editionLanding.landEdition). Pure: no DB, no network.
// Real state shapes (az.gov, wa.gov) with invented or real place names on invented pages.
//
//   (S1) MUST-EXCLUDE: Chandler on "Mesa and Gilbert: 2023 NEC. Chandler: local." (Helm's case).
//   (S2) MUST-PASS: Mesa and Gilbert on that same quote.
//   (S3) MUST-EXCLUDE / MUST-PASS: a table quote, one place per line: only the line's own place fits.
//   (S4) MUST-PASS: a statewide-rule page fits an AHJ of a statewide family without naming it.
//   (S5) MUST-EXCLUDE: the statewide words in ANOTHER code's sentence do not fit the edition.
//   (S6) MUST-PASS: abbreviations ("Ord.", "No.", "Jan.") never split the AHJ from its edition.
//
//   npx tsx backend/test/editionStatePageListing.test.ts
import assert from "node:assert/strict";
import type { CodeEdition, CodeFamilyAdoptionModel } from "../../shared/src/types";
import { landEdition } from "../src/editionLanding";

let failures = 0;
let passed = 0;
function check(label: string, fn: () => void): void {
  try { fn(); passed++; console.log(`  ok - ${label}`); } catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
}

const AZ = "https://roc.az.gov/local-code-adoptions";
const NEC = (edition: string, sourceUrl: string, quote: string): CodeEdition => ({ family: "electrical", code: "NEC", edition, sourceUrl, quote });
function land(entry: CodeEdition, state: string, ahj: string, familyModel: CodeFamilyAdoptionModel = "local_adoption") {
  return landEdition(entry, { text: `<p>Local code adoptions.</p><p>${entry.quote}</p>`, fetchedAt: "2026-12-04T12:00:00.000Z" }, { state, ahj, familyModel, ownHosts: [], verifiedAuthorityHosts: [] });
}

// Review round 3 (fail-closed): a listing lands official only with adoption wording in the item, so the
// fixtures carry "adopted"; a bare "Mesa: 2023 NEC." now lands seeded for every place.
const LISTING = "Mesa and Gilbert adopted the 2023 NEC. Chandler: local.";
check("(S1) MUST-EXCLUDE: Chandler does not fit \"Mesa and Gilbert: 2023 NEC. Chandler: local.\" (Helm's case)", () => {
  const l = land(NEC("2023", AZ, LISTING), "AZ", "Chandler");
  assert.equal(l.tier, "seeded", JSON.stringify(l));
  assert.match(l.reasons.join(" | "), /names Chandler, but not in the sentence or list item that names the edition/);
});
check("(S2) MUST-PASS: Mesa and Gilbert fit that same quote", () => {
  for (const ahj of ["Mesa", "Gilbert"]) {
    const l = land(NEC("2023", AZ, LISTING), "AZ", ahj);
    assert.equal(l.tier, "official", `${ahj}: ${l.reasons.join(" | ")}`);
  }
});
check("(S3) MUST-EXCLUDE / MUST-PASS: a table quote, one place per line: only the line's own place fits", () => {
  const table = "Mesa | 2023 NEC | adopted\nChandler | local code";
  assert.equal(land(NEC("2023", AZ, table), "AZ", "Chandler").tier, "seeded");
  assert.equal(land(NEC("2023", AZ, table), "AZ", "Mesa").tier, "official");
});
check("(S4) MUST-PASS: a statewide-rule page fits an AHJ of a statewide family without naming it", () => {
  const l = land(NEC("2023", "https://sbcc.wa.gov/codes/electrical", "The 2023 NEC applies statewide to all jurisdictions."), "WA", "Fir Hollow", "statewide_uniform");
  assert.equal(l.tier, "official", l.reasons.join(" | "));
});
check("(S5) MUST-EXCLUDE: the statewide words in ANOTHER code's sentence do not fit the edition", () => {
  const l = land(NEC("2023", "https://sbcc.wa.gov/codes/electrical", "The 2024 IBC applies statewide. Lantern Ridge and Cedar Bluff: 2023 NEC."), "WA", "Fir Hollow", "statewide_uniform");
  assert.equal(l.tier, "seeded", JSON.stringify(l));
  assert.match(l.reasons.join(" | "), /names neither Fir Hollow nor statewide/);
});
check("(S6) MUST-PASS: abbreviations (\"Ord.\", \"No.\", \"Jan.\") never split the AHJ from its edition", () => {
  const l = land(NEC("2023", "https://sbcc.wa.gov/local-adoptions/electrical", "Lantern Ridge, by Ord. No. 2024-7 effective Jan. 1, 2025, adopted the 2023 NEC."), "WA", "Lantern Ridge");
  assert.equal(l.tier, "official", l.reasons.join(" | "));
});

console.log(`\nedition state page listing: ${passed} passed, ${failures} failed of ${passed + failures}`);
if (failures) { console.error("FAIL - edition state page listing"); process.exit(1); }
console.log("edition state page listing tests passed.");
