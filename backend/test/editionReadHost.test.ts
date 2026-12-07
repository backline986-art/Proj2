// #510 S6 review of PR #594 (Helm, 2026-12-05, hardening, read side): THE READ OF A STORED EDITION
// CITATION REFUSES A HOST THAT IS NOT OFFICIAL. officialEditionSourceOf is the last door before the
// check policy holds a job on an edition; before this fix it stamped ANY stored edition-research
// citation official whatever its host (Helm's probe: https://example.com/x returned a stamp). Now the
// host must pass the one shared predicate (officialSource.isOfficialSourceHost): a government host, or
// the host the LANDING recorded as the authority's own on that citation (authorityHost: a city's .org
// a person verified or a government page vouched for). mapRow has no database, so the read trusts the
// landing's record of the own host and does not re-ask the database.
//
// Driven through the real landing (landEdition) and the real read (officialEditionSourceOf). Pure.
//
//   (H1) MUST-EXCLUDE: Helm's probe, a stored official citation on https://example.com/x, backs nothing.
//   (H2) MUST-EXCLUDE: a non-government host whose recorded authority is ANOTHER site backs nothing.
//   (H3) MUST-PASS: a city's .org recorded as its own lands official and its citation backs the entry
//        at read (the landing records the own host on the citation).
//   (H4) MUST-EXCLUDE: that same .org citation without the landing's record backs nothing.
//   (H5) MUST-PASS: a government host needs no record.
//
//   npx tsx backend/test/editionReadHost.test.ts
import assert from "node:assert/strict";
import type { CodeEdition } from "../../shared/src/types";
import { landEdition, officialEditionSourceOf } from "../src/editionLanding";

let failures = 0;
let passed = 0;
function check(label: string, fn: () => void): void {
  try { fn(); passed++; console.log(`  ok - ${label}`); } catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
}

const FETCHED = "2026-12-04T12:00:00.000Z";
const QUOTE = "The City adopted the 2023 National Electrical Code.";
const NEC = (sourceUrl: string): CodeEdition => ({ family: "electrical", code: "NEC", edition: "2023", sourceUrl, quote: QUOTE });
const stored = (sourceUrl: string, extra: Record<string, string> = {}) =>
  [{ label: "Adopted edition: NEC 2023", kind: "edition_research", field: "adoptedCodes.electrical", sourceUrl, quote: QUOTE, at: FETCHED, tier: "official" as const, fetchedAt: FETCHED, ...extra }];

check("(H1) MUST-EXCLUDE: a stored official citation on https://example.com/x backs nothing (Helm's probe)", () => {
  assert.equal(officialEditionSourceOf(stored("https://example.com/x"), NEC("https://example.com/x")), null);
});
check("(H2) MUST-EXCLUDE: a non-government host whose recorded authority is another site backs nothing", () => {
  assert.equal(officialEditionSourceOf(stored("https://example.com/x", { authorityHost: "www.harrowgatecity.org" }), NEC("https://example.com/x")), null);
});

const ORG = "https://www.harrowgatecity.org/building/codes";
check("(H3) MUST-PASS: a city's .org recorded as its own lands official, and its citation backs the entry at read", () => {
  const l = landEdition(NEC(ORG), { text: `<p>${QUOTE}</p>`, fetchedAt: FETCHED }, { state: "ME", ahj: "Harrowgate", familyModel: "local_adoption", ownHosts: ["www.harrowgatecity.org"], verifiedAuthorityHosts: ["www.harrowgatecity.org"] });
  assert.equal(l.tier, "official", l.reasons.join(" | "));
  assert.equal(l.citations[0]?.authorityHost, "www.harrowgatecity.org", "the landing records the own host on its citation");
  assert.equal(officialEditionSourceOf(l.citations, NEC(ORG))?.host, "www.harrowgatecity.org");
});
check("(H4) MUST-EXCLUDE: that .org citation without the landing's record of the own host backs nothing", () => {
  assert.equal(officialEditionSourceOf(stored(ORG), NEC(ORG)), null);
});
check("(H5) MUST-PASS: a government host needs no record", () => {
  const gov = "https://www.ci.harrowgate.me.us/building/codes";
  assert.equal(officialEditionSourceOf(stored(gov), NEC(gov))?.host, "www.ci.harrowgate.me.us");
});

console.log(`\nedition read host: ${passed} passed, ${failures} failed of ${passed + failures}`);
if (failures) { console.error("FAIL - edition read host"); process.exit(1); }
console.log("edition read host tests passed.");
