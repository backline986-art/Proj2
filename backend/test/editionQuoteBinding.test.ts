// #510 S6 review of PR #594: THE EDITION YEAR IS THE ONE ATTACHED TO THE CODE. Real adoption pages
// say "adopted the NEC in 2023 (2020 edition)" and "2023 NEC ... except 2020 NEC 705.12 retained": the
// year nearest the code is not always its edition. Driven through the real binding function
// (editionLanding.editionQuoteNames) and the real landing function (landEdition). Pure: no DB, no network.
//
//   (Y1, Y3, Y4) MUST-EXCLUDE: an adoption year beside the code is not the edition when an edition year
//                is stated; a quote naming two editions of one code lands neither.
//   (Y7)         MUST-EXCLUDE: a year that says WHEN ("in 2026", "since January 2024") never binds.
//   (Y2, Y5, Y6, Y8) MUST-PASS: the stated / attached edition year wins; a multi-code list lands each
//                code's own year ("Existing Building Code" is not the Building Code).
//
//   npx tsx backend/test/editionQuoteBinding.test.ts
import assert from "node:assert/strict";
import type { CodeEdition } from "../../shared/src/types";
import { editionQuoteNames, landEdition } from "../src/editionLanding";

let failures = 0;
let passed = 0;
function check(label: string, fn: () => void): void {
  try { fn(); passed++; console.log(`  ok - ${label}`); } catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
}

const NEC = (edition: string, sourceUrl: string, quote: string): CodeEdition => ({ family: "electrical", code: "NEC", edition, sourceUrl, quote });
function land(entry: CodeEdition, state: string, ahj: string) {
  return landEdition(entry, { text: `<p>Adopted codes. ${entry.quote}</p>`, fetchedAt: "2026-12-04T12:00:00.000Z" }, { state, ahj, familyModel: "local_adoption", ownHosts: [], verifiedAuthorityHosts: [] });
}

// ── The edition year is the one attached to the code ─────────────────────────────────────────────
const ADOPTED_IN = "The City adopted the NEC in 2023 (2020 edition).";
check("(Y1) MUST-EXCLUDE: an adoption year beside the code is not the edition when an edition year is stated", () => {
  assert.equal(editionQuoteNames(ADOPTED_IN, NEC("2023", "", "")), false);
  assert.equal(land(NEC("2023", "https://www.harrowgateme.gov/codes", ADOPTED_IN), "ME", "Harrowgate").tier, "seeded");
});
check("(Y2) MUST-PASS: the stated edition year of that quote names the edition", () => {
  assert.equal(editionQuoteNames(ADOPTED_IN, NEC("2020", "", "")), true);
});
const TWO_EDITIONS = "The 2023 National Electrical Code is adopted, except that 2020 NEC 705.12 is retained.";
check("(Y3) MUST-EXCLUDE: a quote naming two editions of the same code lands neither", () => {
  assert.equal(editionQuoteNames(TWO_EDITIONS, NEC("2023", "", "")), false);
  assert.equal(editionQuoteNames(TWO_EDITIONS, NEC("2020", "", "")), false);
  assert.equal(land(NEC("2020", "https://www.harrowgateme.gov/codes", TWO_EDITIONS), "ME", "Harrowgate").tier, "seeded");
});
check("(Y4) MUST-EXCLUDE: \"NEC 2017 ... 2020 edition of the NEC\" names two editions", () => {
  assert.equal(editionQuoteNames("Permits filed under NEC 2017 remain valid; the 2020 edition of the NEC applies from now.", NEC("2020", "", "")), false);
});
check("(Y5) MUST-PASS: an attached year wins over a free-standing one (\"in 2024 the City adopted the 2023 NEC\")", () => {
  assert.equal(editionQuoteNames("In 2024 the City adopted the 2023 NEC.", NEC("2023", "", "")), true);
  assert.equal(editionQuoteNames("In 2024 the City adopted the 2023 NEC.", NEC("2024", "", "")), false);
  assert.equal(editionQuoteNames("NFPA 70-2020 (NEC) is in force.", NEC("2020", "", "")), true);
});
check("(Y6) MUST-PASS: a multi-code list lands each code's own year, and \"Existing Building Code\" is not the Building Code", () => {
  const q = "2021 International Building Code; 2018 International Existing Building Code (2018 edition); 2021 International Residential Code; 2020 National Electrical Code.";
  assert.equal(editionQuoteNames(q, { family: "building", code: "IBC", edition: "2021" }), true);
  assert.equal(editionQuoteNames(q, { family: "building", code: "IBC", edition: "2018" }), false);
  assert.equal(editionQuoteNames(q, { family: "building", code: "IEBC", edition: "2018" }), true);
  assert.equal(editionQuoteNames(q, { family: "residential", code: "IRC", edition: "2021" }), true);
  assert.equal(editionQuoteNames(q, NEC("2020", "", "")), true);
  assert.equal(editionQuoteNames(q, NEC("2021", "", "")), false);
});
check("(Y7) MUST-EXCLUDE: a year that says WHEN (\"adopted the NEC in 2026\", \"since January 2024\") is never the edition", () => {
  assert.equal(editionQuoteNames("The City adopted the National Electrical Code in 2026.", NEC("2026", "", "")), false);
  assert.equal(editionQuoteNames("The NEC has been enforced since January 2024.", NEC("2024", "", "")), false);
  assert.equal(land(NEC("2026", "https://www.harrowgateme.gov/codes", "The City adopted the National Electrical Code in 2026."), "ME", "Harrowgate").tier, "seeded");
});
check("(Y8) MUST-PASS: a year with no attachment that is not a WHEN still binds as the nearest (\"the NEC currently enforced is the 2023 version\")", () => {
  assert.equal(editionQuoteNames("The National Electrical Code currently enforced is the 2023 version.", NEC("2023", "", "")), true);
});

console.log(`\nedition quote binding: ${passed} passed, ${failures} failed of ${passed + failures}`);
if (failures) { console.error("FAIL - edition quote binding"); process.exit(1); }
console.log("edition quote binding tests passed.");
