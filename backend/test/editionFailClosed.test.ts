// #510 S6 review round 3 of PR #594 (rule 3, 2026-12-05): AN EDITION LANDS OFFICIAL ONLY ON WORDING THAT
// AFFIRMS ITS ADOPTION, AND ONLY WHEN THE PAGE AROUND THE QUOTE SAYS SO TOO.
//
// Blocker 1: the not-in-force check was a short denylist; deferring, stalled, undone, past and hedged
// wording ("postponed", "until the 2023 NEC is adopted", "Adopted: No", "goes into effect next year",
// "was vetoed", "previously enforced", "may adopt", "for reference only"...) still landed official. The
// rule is now FAIL-CLOSED: the sentence that names the edition must hold present or past adoption
// wording (adopted / adopts / enforces / is in effect / became effective / applies / shall comply /
// effective <date>), with no negation, condition or modal taking it back; everything else is seeded.
// Blocker 2: the quote was judged alone, so a model-chosen fragment of a negating page sentence landed
// official. The FULL page sentence(s) holding the quote, the short label sentences beside it and the
// nearest heading line above it are now judged too (editionLanding.editionPageAffirms).
//
// Driven through the real landing function (landEdition). Pure: no DB, no network. The host is a Maine
// locality's own .us host and the quote is in the bytes, so only the words decide.
//
//   (F1..F30) MUST-EXCLUDE, quote alone: the review's phrasings, plus wording no list names (F30).
//   (F32..F41) MUST-EXCLUDE: affirming wording with a condition before it, a negation after it, or a
//             question ("If approved by voters, the City adopts...", "...the City adopts the 2023 NEC
//             failed.", "in effect in Portland, not in Harrowgate", "Has the City adopted...?").
//   (F42..F51) MUST-EXCLUDE (review round 4): an effective date to be determined / TBD / to be
//             announced, a scope limit (only, solely, limited to), and someone else's adoption
//             (neighbouring / neighboring / surrounding / other jurisdictions, cities or counties).
//   (P1..P5)  MUST-EXCLUDE, page around the quote: a negating sentence, a "Draft Ordinance" label, a
//             "PROPOSED CODE CHANGES." heading sentence, a heading line above, a status cell after.
//   (A1..A8)  MUST-PASS: enforces, currently adopted, became effective, adopted effective <date>,
//             as amended is adopted, applies to permits, shall comply, and a quote whose page sentence
//             is the same affirming sentence under an ordinary heading.
//   (A9)      MUST-PASS: the affirming sentence wraps across a line break on the page.
//
//   npx tsx backend/test/editionFailClosed.test.ts
import assert from "node:assert/strict";
import type { CodeEdition } from "../../shared/src/types";
import { landEdition } from "../src/editionLanding";

let failures = 0;
let passed = 0;
function check(label: string, fn: () => void): void {
  try { fn(); passed++; console.log(`  ok - ${label}`); } catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
}

const URL = "https://www.ci.harrowgate.me.us/building/codes";
const FETCHED = "2026-12-04T12:00:00.000Z";
const J = { state: "ME", ahj: "Harrowgate", familyModel: "local_adoption" } as const;
const NEC = (quote: string): CodeEdition => ({ family: "electrical", code: "NEC", edition: "2023", sourceUrl: URL, quote });
const landQuote = (quote: string) => landEdition(NEC(quote), { text: `<p>Building Division. ${quote} Contact the permit desk.</p>`, fetchedAt: FETCHED }, J);
const landOnPage = (pageHtml: string, quote: string) => landEdition(NEC(quote), { text: pageHtml, fetchedAt: FETCHED }, J);
function seeded(l: ReturnType<typeof landEdition>) {
  assert.equal(l.tier, "seeded", `landed ${l.tier}`);
  assert.equal(l.citations.length, 0, "a seeded landing stores no citation");
}
function official(l: ReturnType<typeof landEdition>) {
  assert.equal(l.tier, "official", `landed seeded: ${l.reasons.join(" | ")}`);
}

// ── (F) the quote alone does not affirm the adoption: seeded ───────────────────────────────────────
const MUST_EXCLUDE = [
  "Prior to adoption of the 2023 NEC, permits follow the existing code.",
  "Until the 2023 NEC is adopted, permits follow the existing code.",
  "Electrical Code | 2023 NEC | Adopted: No",
  "2023 NEC - Adopted: No",
  "Code: 2023 NEC. Status: Not adopted.",
  "The 2023 NEC is not being enforced.",
  "Adoption of the 2023 NEC has been postponed.",
  "Adoption of the 2023 NEC was delayed indefinitely.",
  "Council tabled adoption of the 2023 NEC.",
  "The 2023 NEC adoption is on hold.",
  "The 2023 NEC was adopted but its enforcement is suspended.",
  "Enforcement of the 2023 NEC has been stayed by court order.",
  "The 2023 NEC is scheduled for adoption.",
  "The City will begin enforcing the 2023 NEC.",
  "The 2023 NEC goes into effect next year.",
  "The 2023 NEC is set to take effect in 2027.",
  "The 2023 NEC takes effect when the state adopts it.",
  "The ordinance adopting the 2023 NEC was vetoed.",
  "The ordinance adopting the 2023 NEC was struck down.",
  "Harrowgate previously enforced the 2023 NEC.",
  "Harrowgate used to enforce the 2023 NEC.",
  "Harrowgate enforced the 2023 NEC until 2025.",
  "Harrowgate may adopt the 2023 NEC.",
  "Staff recommends adoption of the 2023 NEC.",
  "An ordinance to adopt the 2023 NEC was introduced.",
  "Ordinance 2026-3, adopting the 2023 NEC, was tabled.",
  "The 2023 NEC is available for reference only.",
  "2023 NEC: N/A",
  "Harrowgate skipped the 2023 NEC.",
  // Wording no denylist names: refused only because nothing in it affirms the adoption.
  "A task force is studying the 2023 NEC.",
];
MUST_EXCLUDE.forEach((q, i) => check(`(F${i + 1}) MUST-EXCLUDE: ${JSON.stringify(q)}`, () => seeded(landQuote(q))));

check("(F31) MUST-EXCLUDE: the refusal for wording no list names says nothing affirms the adoption", () => {
  assert.match(landQuote("A task force is studying the 2023 NEC.").reasons.join(" | "), /does not say NEC 2023 is adopted or in force/);
});

const TAKEN_BACK = [
  "If approved by voters, the City adopts the 2023 NEC.",
  "Once the state acts, the 2023 NEC applies in Harrowgate.",
  "Subject to Council approval, the City adopts the 2023 NEC.",
  "The motion that the City adopts the 2023 NEC failed.",
  "The ordinance by which the City adopts the 2023 NEC did not pass.",
  "The 2023 NEC is in effect in Portland, not in Harrowgate.",
  "Has the City adopted the 2023 NEC?",
  "Is the 2023 NEC in effect? Please call the building office during business hours to ask.",
  "Contingent on state approval, the 2023 NEC is in effect.",
  "Should the state act, the City adopts the 2023 NEC.",
];
TAKEN_BACK.forEach((q, i) => check(`(F${i + 32}) MUST-EXCLUDE: ${JSON.stringify(q)}`, () => seeded(landQuote(q))));

// #594 review round 4 (Helm, 2026-12-06): a date not yet set, a scope limit, and someone else's adoption.
const NOT_SET_LIMITED_ELSEWHERE = [
  "The state adopted the 2023 NEC with an effective date to be determined.",
  "The state adopted the 2023 NEC, effective date TBD.",
  "The 2023 NEC is adopted, with the effective date to be announced.",
  "The 2023 NEC is in effect for commercial projects only.",
  "The 2023 NEC applies solely to new commercial construction.",
  "The 2023 NEC is adopted for use limited to commercial projects.",
  "The 2023 NEC is in effect in neighbouring jurisdictions.",
  "The 2023 NEC is in effect in neighboring cities.",
  "Surrounding counties have adopted the 2023 NEC.",
  "The 2023 NEC is enforced in other jurisdictions in the region.",
];
NOT_SET_LIMITED_ELSEWHERE.forEach((q, i) => check(`(F${i + 42}) MUST-EXCLUDE: ${JSON.stringify(q)}`, () => seeded(landQuote(q))));

// ── (P) the page around the quote says it is not in force: seeded ──────────────────────────────────
check("(P1) MUST-EXCLUDE: page \"Council has not yet decided whether the City adopts the 2023 NEC.\", quote its tail", () => {
  const l = landOnPage("<p>Council has not yet decided whether the City adopts the 2023 NEC.</p>", "the City adopts the 2023 NEC.");
  seeded(l);
  assert.match(l.reasons.join(" | "), /page sentence holding the quote/);
});
check("(P2) MUST-EXCLUDE: page \"Draft Ordinance 2026-3: The City adopts the 2023 National Electrical Code.\"", () => {
  seeded(landOnPage("<p>Draft Ordinance 2026-3: The City adopts the 2023 National Electrical Code.</p>", "The City adopts the 2023 National Electrical Code."));
});
check("(P3) MUST-EXCLUDE: page \"PROPOSED CODE CHANGES. The City adopts the 2023 NEC. Public hearing March 3.\"", () => {
  seeded(landOnPage("<p>PROPOSED CODE CHANGES. The City adopts the 2023 NEC. Public hearing March 3.</p>", "The City adopts the 2023 NEC."));
});
check("(P4) MUST-EXCLUDE: a heading line above the quote says the codes are proposed", () => {
  seeded(landOnPage("<h2>Proposed code updates</h2>\n<p>The City adopts the 2023 NEC.</p>\n<p>Contact the permit desk with questions.</p>", "The City adopts the 2023 NEC."));
});
check("(P5) MUST-EXCLUDE: a status cell after the quote on the page says it is not adopted", () => {
  seeded(landOnPage("<p>Electrical Code | The City adopts the 2023 NEC | Adopted: No</p>", "The City adopts the 2023 NEC"));
});

// ── (A) affirming wording, on an ordinary page: official ───────────────────────────────────────────
const MUST_PASS = [
  "The City enforces the 2023 NEC.",
  "Currently adopted codes: 2023 NEC.",
  "The 2023 NEC became effective January 1, 2024.",
  "Harrowgate adopted the 2023 National Electrical Code effective January 1, 2024.",
  "The 2023 NEC, as amended, is adopted. Annex H is not adopted.",
  "The 2023 NEC applies to all permits applied for on or after January 1, 2024.",
  "All work shall comply with the 2023 NEC.",
];
MUST_PASS.forEach((q, i) => check(`(A${i + 1}) MUST-PASS: ${JSON.stringify(q)}`, () => official(landQuote(q))));
check("(A8) MUST-PASS: the affirming sentence under an ordinary heading line, quoted as a fragment", () => {
  official(landOnPage("<h2>Adopted codes</h2>\n<p>Effective January 1, 2024, the City adopts the 2023 NEC with local amendments.</p>", "the City adopts the 2023 NEC"));
});

check("(A9) MUST-PASS: the affirming sentence wraps across a line break on the page; the quote is the collapsed text", () => {
  official(landOnPage("<p>Building Division.</p>\n<p>Effective January 1, 2024, the City adopts the\n2023 National Electrical Code with local amendments.</p>", "the City adopts the 2023 National Electrical Code"));
});

console.log(`\neditionFailClosed: ${passed}/${passed + failures} passed`);
if (failures) { console.error(`FAIL - editionFailClosed: ${failures} failed`); process.exit(1); }
