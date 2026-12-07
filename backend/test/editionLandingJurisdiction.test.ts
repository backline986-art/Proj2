// #510 S6 review of PR #594: WHOSE PAGE IS IT? An edition read on a government page lands official on
// an AHJ's row only when the page is THAT jurisdiction's, and only for the edition the quote binds to
// its code. Driven through the real landing function (editionLanding.landEdition), pure: no DB, no
// network. Invented jurisdiction names on real host shapes (<st>.us localities, <state>.gov localities,
// stateless city .gov domains) and real states, since an invented state never exercises those shapes.
//
//   (J1..J4) MUST-EXCLUDE: a neighbour on the same state suffix is not the AHJ's recorded own host
//            (ci.<other>.tx.us, <other>.utah.gov), and a state agency page is not the AHJ's own just
//            because the state's suffix was recorded for it.
//   (J5/J6)  MUST-PASS: the recorded own host itself, and a page under it, still land official.
//   (J7)     MUST-EXCLUDE: a same-name city's stateless .gov does not land on the other state's row.
//   (J8..J10) MUST-PASS: that .gov once recorded as the AHJ's own; a host carrying the state's letters
//            or the state's .gov locality shape lands without a recorded host.
//
//   npx tsx backend/test/editionLandingJurisdiction.test.ts
import assert from "node:assert/strict";
import type { CodeEdition } from "../../shared/src/types";
import { landEdition } from "../src/editionLanding";

let failures = 0;
let passed = 0;
function check(label: string, fn: () => void): void {
  try { fn(); passed++; console.log(`  ok - ${label}`); } catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
}

const FETCHED = "2026-12-04T12:00:00.000Z";
const NEC = (edition: string, sourceUrl: string, quote: string): CodeEdition => ({ family: "electrical", code: "NEC", edition, sourceUrl, quote });
/** Land with the page's bytes holding the quote (so only the jurisdiction / binding checks decide). */
function land(entry: CodeEdition, state: string, ahj: string, ownHosts: string[] = []) {
  return landEdition(entry, { text: `<p>Adopted codes. ${entry.quote}</p>`, fetchedAt: FETCHED }, { state, ahj, familyModel: "local_adoption", ownHosts, verifiedAuthorityHosts: ownHosts });
}
const QUOTE_2023 = "The 2023 National Electrical Code is adopted.";

// ── Recorded own hosts never stand for their whole state's suffix ────────────────────────────────
check("(J1) MUST-EXCLUDE: a neighbour on ci.<other>.tx.us does not land on an AHJ whose recorded own host is ci.<name>.tx.us", () => {
  const l = land(NEC("2023", "https://www.ci.brackenford.tx.us/codes", QUOTE_2023), "TX", "Lindell Springs", ["www.ci.lindellsprings.tx.us"]);
  assert.equal(l.tier, "seeded", JSON.stringify(l));
  assert.match(l.reasons.join(" | "), /not Lindell Springs's own domain/);
});
check("(J2) MUST-EXCLUDE: a neighbour on <other>.utah.gov does not land on an AHJ whose recorded own host is <name>.utah.gov", () => {
  const l = land(NEC("2023", "https://brackenford.utah.gov/codes", QUOTE_2023), "UT", "Lindell Springs", ["lindellsprings.utah.gov"]);
  assert.equal(l.tier, "seeded", JSON.stringify(l));
});
check("(J3) MUST-EXCLUDE: a state agency page under texas.gov is not the AHJ's own because a texas.gov host was recorded for it", () => {
  // A person-verified lookup for the AHJ may point at a state board; the state page must still name
  // the AHJ (or say statewide for a statewide family).
  const l = land(NEC("2023", "https://www.tdlr.texas.gov/electricians/codes", QUOTE_2023), "TX", "Lindell Springs", ["www.tdlr.texas.gov"]);
  assert.equal(l.tier, "seeded", JSON.stringify(l));
  assert.match(l.reasons.join(" | "), /names neither Lindell Springs nor statewide/);
});
check("(J4) MUST-EXCLUDE: a bare state suffix recorded as an own host matches nothing", () => {
  const l = land(NEC("2023", "https://brackenford.utah.gov/codes", QUOTE_2023), "UT", "Lindell Springs", ["utah.gov"]);
  assert.equal(l.tier, "seeded", JSON.stringify(l));
});
check("(J5) MUST-PASS: the recorded own host itself lands official", () => {
  const l = land(NEC("2023", "https://www.ci.lindellsprings.tx.us/codes", QUOTE_2023), "TX", "Lindell Springs", ["www.ci.lindellsprings.tx.us"]);
  assert.equal(l.tier, "official", JSON.stringify(l));
  const u = land(NEC("2023", "https://lindellsprings.utah.gov/building", QUOTE_2023), "UT", "Lindell Springs", ["lindellsprings.utah.gov"]);
  assert.equal(u.tier, "official", JSON.stringify(u));
});
check("(J6) MUST-PASS: a page under the recorded own host, or its government root, lands official", () => {
  const l = land(NEC("2023", "https://permits.ci.lindellsprings.tx.us/codes", QUOTE_2023), "TX", "Lindell Springs", ["www.ci.lindellsprings.tx.us"]);
  assert.equal(l.tier, "official", JSON.stringify(l));
  const r = land(NEC("2023", "https://quillmere.gov/codes", QUOTE_2023), "ME", "Harrowgate", ["permits.quillmere.gov"]);
  assert.equal(r.tier, "official", JSON.stringify(r));
});

// ── A stateless city .gov is not bound to a state ────────────────────────────────────────────────
check("(J7) MUST-EXCLUDE: cityof<name>.gov does not land on a same-name AHJ in another state", () => {
  const l = land(NEC("2023", "https://www.cityofharrowgate.gov/building/codes", QUOTE_2023), "ME", "Harrowgate");
  assert.equal(l.tier, "seeded", JSON.stringify(l));
  assert.match(l.reasons.join(" | "), /binds it to maine/);
});
check("(J8) MUST-PASS: that stateless .gov lands once it is recorded as the AHJ's own", () => {
  const l = land(NEC("2023", "https://www.cityofharrowgate.gov/building/codes", QUOTE_2023), "ME", "Harrowgate", ["www.cityofharrowgate.gov"]);
  assert.equal(l.tier, "official", JSON.stringify(l));
});
check("(J9) MUST-PASS: a host carrying the state's letters or name beside the AHJ's lands without a recorded host", () => {
  for (const url of ["https://www.harrowgateme.gov/codes", "https://www.harrowgatemaine.gov/codes", "https://www.ci.harrowgate.me.us/codes"]) {
    const l = land(NEC("2023", url, QUOTE_2023), "ME", "Harrowgate");
    assert.equal(l.tier, "official", `${url}: ${JSON.stringify(l)}`);
  }
});
check("(J10) MUST-PASS / MUST-EXCLUDE: <name>.utah.gov lands on that Utah AHJ and never on the same name in another state", () => {
  assert.equal(land(NEC("2023", "https://harrowgate.utah.gov/codes", QUOTE_2023), "UT", "Harrowgate").tier, "official");
  assert.equal(land(NEC("2023", "https://harrowgate.utah.gov/codes", QUOTE_2023), "ID", "Harrowgate").tier, "seeded");
  assert.equal(land(NEC("2023", "https://www.harrowgatetx.gov/codes", QUOTE_2023), "ME", "Harrowgate").tier, "seeded");
});

console.log(`\nedition landing jurisdiction: ${passed} passed, ${failures} failed of ${passed + failures}`);
if (failures) { console.error("FAIL - edition landing jurisdiction"); process.exit(1); }
console.log("edition landing jurisdiction tests passed.");
