// #510 S6 review of PR #594 (Helm, 2026-12-05, blocker): A QUOTE THAT SAYS THE EDITION IS NOT IN FORCE
// NEVER LANDS IT OFFICIAL. "The City has not adopted the 2023 National Electrical Code." names NEC
// 2023 bound to its code, on the city's own .gov page, with the quote in the bytes; it must still land
// seeded, because an official edition is what lets the check policy hold a job. The quote must AFFIRM
// the adoption: the sentence that names the edition may not say it is not adopted, repealed,
// superseded, no longer in effect, under consideration, a draft or proposed. One predicate
// (editionLanding.editionQuoteAffirms) answers it for the landing AND for the read of a stored citation.
//
// Driven through the real landing function (landEdition) and the real read (officialEditionSourceOf).
// Pure: no DB, no network. The host is a Maine locality's own .us host, so only the quote decides.
//
//   (N1..N13) MUST-EXCLUDE: has not adopted, hasn't been adopted, is considering adoption of, repealed,
//             superseded by, a draft (with an effective date recorded), proposed (with an effective
//             date recorded), no longer in effect, in effect only until a date already past, and a
//             negation split from the code by an abbreviation ("has not, as of Jan. 1, 2025, adopted"),
//             "has been replaced", "failed to adopt", and a bare list item under a refusing heading.
//   (A1..A8)  MUST-PASS: "adopted the 2023 NEC effective ...", "the 2023 edition of the NEC is in
//             effect", "repeals Ordinance No. 2019-4 and adopts the 2023 NEC", "adopted without
//             amendments", "supersedes all prior editions", a not-in-force word in ANOTHER code's
//             sentence, "not effective until <date>" with that date recorded as the effective date, and
//             a PART of the code left out ("Annex H is not adopted").
//   (R1/R2)   the read side: a stored official citation whose quote says "has not adopted" backs
//             nothing; the same citation with an affirming quote does.
//
//   npx tsx backend/test/editionQuoteAffirms.test.ts
import assert from "node:assert/strict";
import type { CodeEdition } from "../../shared/src/types";
import { landEdition, officialEditionSourceOf } from "../src/editionLanding";

let failures = 0;
let passed = 0;
function check(label: string, fn: () => void): void {
  try { fn(); passed++; console.log(`  ok - ${label}`); } catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
}

const URL = "https://www.ci.harrowgate.me.us/building/codes";
const FETCHED = "2026-12-04T12:00:00.000Z";
const NEC = (edition: string, quote: string, effectiveDate?: string): CodeEdition =>
  ({ family: "electrical", code: "NEC", edition, sourceUrl: URL, quote, ...(effectiveDate ? { effectiveDate } : {}) });
/** Land on the AHJ's own host with the quote in the page's bytes: only the quote's words decide. */
function land(entry: CodeEdition) {
  return landEdition(entry, { text: `<p>Building Division. ${entry.quote} Contact the permit desk.</p>`, fetchedAt: FETCHED }, { state: "ME", ahj: "Harrowgate", familyModel: "local_adoption" });
}
function seededFor(entry: CodeEdition, reason: RegExp) {
  const l = land(entry);
  assert.equal(l.tier, "seeded", `landed ${l.tier}: ${JSON.stringify(l)}`);
  assert.equal(l.citations.length, 0, "a seeded landing stores no citation");
  assert.match(l.reasons.join(" | "), reason);
}
function officialFor(entry: CodeEdition) {
  const l = land(entry);
  assert.equal(l.tier, "official", `landed seeded: ${l.reasons.join(" | ")}`);
}

// ── (N) the quote says the edition is NOT in force: seeded ────────────────────────────────────────
check("(N1) MUST-EXCLUDE: \"The City has not adopted the 2023 National Electrical Code.\" (Helm's probe)", () => {
  seededFor(NEC("2023", "The City has not adopted the 2023 National Electrical Code."), /not in force: it is not adopted/);
});
check("(N2) MUST-EXCLUDE: \"The 2023 NEC hasn't been adopted yet.\"", () => {
  seededFor(NEC("2023", "The 2023 NEC hasn't been adopted yet."), /not in force: it is not adopted/);
});
check("(N3) MUST-EXCLUDE: \"Council is considering adoption of the 2023 NEC.\" (Helm's probe)", () => {
  seededFor(NEC("2023", "Council is considering adoption of the 2023 NEC."), /under consideration, a draft or proposed \("considering"\)/);
});
check("(N4) MUST-EXCLUDE: \"The 2017 NEC was repealed effective March 1, 2024.\"", () => {
  seededFor(NEC("2017", "The 2017 NEC was repealed effective March 1, 2024."), /repealed, superseded or no longer in effect \("repealed"\)/);
});
check("(N5) MUST-EXCLUDE: \"The 2020 NEC adopted by Ordinance 2020-15 has been superseded by state law.\"", () => {
  seededFor(NEC("2020", "The 2020 NEC adopted by Ordinance 2020-15 has been superseded by state law."), /repealed, superseded or no longer in effect \("superseded"\)/);
});
check("(N6) MUST-EXCLUDE: a draft ordinance, even with its effective date recorded", () => {
  seededFor(NEC("2023", "Draft Ordinance 2026-3 adopts the 2023 National Electrical Code effective January 1, 2027.", "2027-01-01"), /under consideration, a draft or proposed \("Draft"\)/);
});
check("(N7) MUST-EXCLUDE: a proposed adoption, even with its effective date recorded", () => {
  seededFor(NEC("2023", "The proposed adoption of the 2023 NEC would take effect January 1, 2027.", "2027-01-01"), /under consideration, a draft or proposed \("proposed"\)/);
});
check("(N8) MUST-EXCLUDE: \"The 2020 NEC is no longer in effect.\"", () => {
  seededFor(NEC("2020", "The 2020 NEC is no longer in effect."), /no longer in effect \("no longer"\)/);
});
check("(N9) MUST-EXCLUDE: in effect only until a date already past on the read day", () => {
  seededFor(NEC("2020", "The 2020 NEC remains in effect until December 31, 2023."), /applied only until 2023-12-31/);
});
check("(N10) MUST-EXCLUDE: a negation the abbreviation \"Jan.\" would split from the code (\"has not, as of Jan. 1, 2025, adopted the 2023 NEC\")", () => {
  seededFor(NEC("2023", "The City has not, as of Jan. 1, 2025, adopted the 2023 NEC."), /not in force: it is not adopted/);
});

check("(N11) MUST-EXCLUDE: \"The 2020 NEC has been replaced.\" (no \"by\")", () => {
  seededFor(NEC("2020", "The 2020 NEC has been replaced."), /repealed, superseded or no longer in effect \("has been replaced"\)/);
});
check("(N12) MUST-EXCLUDE: \"Council failed to adopt the 2023 NEC.\"", () => {
  seededFor(NEC("2023", "Council failed to adopt the 2023 NEC."), /not in force: it is not adopted/);
});
check("(N13) MUST-EXCLUDE: a bare list item under a heading that refuses it (\"The following codes have not been adopted. 2023 NEC.\")", () => {
  seededFor(NEC("2023", "The following codes have not been adopted. 2023 NEC."), /not in force: it is not adopted/);
});

// ── (A) ordinary affirming wording still lands official ───────────────────────────────────────────
check("(A1) MUST-PASS: \"The City adopted the 2023 NEC effective January 1, 2024.\"", () => {
  officialFor(NEC("2023", "The City adopted the 2023 NEC effective January 1, 2024.", "2024-01-01"));
});
check("(A2) MUST-PASS: \"Electrical: the 2023 edition of the NEC is in effect.\"", () => {
  officialFor(NEC("2023", "Electrical: the 2023 edition of the NEC is in effect."));
});
check("(A3) MUST-PASS: \"Ordinance No. 2023-15 repeals Ordinance No. 2019-4 and adopts the 2023 National Electrical Code.\"", () => {
  officialFor(NEC("2023", "Ordinance No. 2023-15 repeals Ordinance No. 2019-4 and adopts the 2023 National Electrical Code."));
  // ...but a repeal with no adoption after it is not blanked: the repealed ordinance's edition is out.
  seededFor(NEC("2020", "Ordinance 2023-4 repeals Ordinance 2020-15, which adopted the 2020 NEC."), /repealed/);
});
check("(A4) MUST-PASS: \"The 2023 NEC was adopted without amendments.\"", () => {
  officialFor(NEC("2023", "The 2023 NEC was adopted without amendments."));
});
check("(A5) MUST-PASS: \"The 2023 NEC supersedes all prior editions.\"", () => {
  officialFor(NEC("2023", "The 2023 NEC supersedes all prior editions."));
});
check("(A6) MUST-PASS: a not-in-force word in ANOTHER code's sentence does not touch this one", () => {
  officialFor(NEC("2023", "The City adopted the 2023 NEC; the 2024 IFC is under consideration."));
});
check("(A7) MUST-PASS: \"not effective until <date>\" lands with that date as the effective date (the policy waits)", () => {
  officialFor(NEC("2026", "The 2026 NEC is not effective until July 1, 2027.", "2027-07-01"));
  seededFor(NEC("2026", "The 2026 NEC is not effective until July 1, 2027."), /future/);
});

check("(A8) MUST-PASS: a PART of the code left out (\"except that Annex H is not adopted\") is an amendment, not a refusal", () => {
  officialFor(NEC("2023", "The 2023 NEC is adopted, except that Annex H is not adopted."));
  officialFor(NEC("2023", "The City adopted the 2023 NEC. Sections 210.8 and 230.67 are not adopted."));
});

// ── (R) the read side answers with the same predicate ─────────────────────────────────────────────
const stored = (quote: string) => [{ label: "Adopted edition: NEC 2023", kind: "edition_research", field: "adoptedCodes.electrical", sourceUrl: URL, quote, at: FETCHED, tier: "official" as const, fetchedAt: FETCHED }];
check("(R1) MUST-EXCLUDE: a stored official citation whose quote says \"has not adopted\" backs nothing at read", () => {
  const q = "The City has not adopted the 2023 National Electrical Code.";
  assert.equal(officialEditionSourceOf(stored(q), NEC("2023", q)), null);
});
check("(R2) MUST-PASS: the same stored citation with an affirming quote backs the entry", () => {
  const q = "The City adopted the 2023 National Electrical Code.";
  assert.equal(officialEditionSourceOf(stored(q), NEC("2023", q))?.host, "www.ci.harrowgate.me.us");
});

console.log(`\nedition quote affirms: ${passed} passed, ${failures} failed of ${passed + failures}`);
if (failures) { console.error("FAIL - edition quote affirms"); process.exit(1); }
console.log("edition quote affirms tests passed.");
