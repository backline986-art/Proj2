// #510 S6 review of PR #594 (Helm, 2026-12-05): RECONCILE THE OFFICIAL EDITION LANDING WITH #595
// (keepHeldEditionFacts, "a refresh never drops what the row holds unless its source states the
// change"). #595 runs after mergeResearchIntoRow and may put a held entry back; S6's merge had already
// dropped a replaced family's edition citations, so a held OFFICIAL entry put back came back without
// its citation and silently read seeded. Now edition citations follow the entries on the final row
// (editionLanding.editionCitationsFor), and the landing report is judged on the row as stored.
//
// Driven through the real code_research job body (codeProfiles.runCodeResearch) with a fake researcher
// and a fake page reader (no network, no model), read back through getCodeProfile. Invented AHJs in an
// invented state; government hosts are invented subdomains.
//
//   (a)  R1 MUST-PASS: held official NEC 2023, then a same-host official read of an OLDER edition: #595
//           puts 2023 back WITH its official citation (and its official date); 2020 is proposed to a
//           person, never stored; the report says 2020 was not stored and 2023 was kept.
//        R2 MUST-PASS: held official NEC 2023, then the same edition read official on another page of
//           the same host: the held entry keeps its page, its official citation and its official date.
//        R6 MUST-EXCLUDE (rule 3): a seeded read of the same edition never changes the date of an
//           official entry (#595's same-edition merge does not run on a family kept official).
//   (b)  R3 MUST-PASS: a same-host official read of a NEWER edition lands, even worded so #595's own
//           "does the quote state it" check would not see it (a lower-case quote): the official landing
//           states it. The held edition becomes its previous edition.
//        R7 MUST-EXCLUDE: that bypass never carries a quote that names only WHEN ("adopted the NEC in
//           2026"): such a year never binds as the edition, so it lands seeded and #595 keeps the row.
//   (c)  R4 MUST-PASS: the report's official dates are the row's (the stored entry's backed dates), not
//           the read's.
//        R5 MUST-PASS: a seeded read of an official entry the row keeps is reported as KEPT, never as
//           if nothing official were on the row.
//
//   npx tsx backend/test/editionReconcileHeldFacts.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";
import type { CodeEdition, JurisdictionCodeProfile, JurisdictionCodeResearchInput, LLMProvider } from "../../shared/src/types";

const fx = await setupStageFixture("edition-reconcile-held-facts");
const { db } = fx;
const cp = await import("../src/codeProfiles");
const { createPageReader } = await import("../src/agencyPageReader");
cp.setDesignResearchEnqueuerForTests(() => { /* the design lookup is not under test here */ });

// ── Pages ────────────────────────────────────────────────────────────────────────────────────────
const site = new Map<string, string>();
const serve = (url: string, body: string) => site.set(url, `<!doctype html><html><head><title>Adopted Codes</title></head><body><h1>Adopted Codes</h1><p>${body}</p></body></html>`);
const fakeFetch = async (url: string) => {
  const t = site.get(url);
  if (!t) return { ok: false, status: 404, contentType: "text/html", text: "Not found", finalUrl: url, reason: "HTTP 404" };
  return { ok: true, status: 200, contentType: "text/html", text: t, finalUrl: url, reason: "HTTP 200" };
};
const reader = () => createPageReader({ fetch: fakeFetch, minGapMs: 0, maxReads: 12 });

// ── A fake researcher: grounded, returns exactly the editions it is given ──────────────────────────
const blank = (state: string, ahj: string, over: Partial<JurisdictionCodeProfile> = {}): JurisdictionCodeProfile => ({
  key: "", state, ahj, confidence: "seeded", adoptedCodes: [], amendments: [], designCriteria: {}, prescriptive: {},
  fireSetbacks: [], citations: [], updatedAt: "", ...over,
});
const researcher = (codes: CodeEdition[]): LLMProvider => ({
  async researchJurisdictionCodes(input: JurisdictionCodeResearchInput) {
    return {
      provider: "claude" as const,
      profile: blank(input.state, input.ahj, {
        adoptedCodes: codes,
        researchProvenance: { webGrounded: true, method: "web_search" as const, searches: 3, groundedSearches: 2, resultUrls: codes.map((c) => c.sourceUrl ?? ""), at: new Date().toISOString() },
      }),
      webGrounded: true, needsHumanVerification: true as const, notes: "",
    };
  },
} as unknown as LLMProvider);
type Editions = { official: Array<{ edition: string; host: string; effectiveDate: boolean }>; seeded: Array<{ edition: string; reasons: string[] }>; kept: string[] };
async function research(ahj: string, codes: CodeEdition[]): Promise<Editions> {
  const out = await cp.runCodeResearch(db, { state: "ZZ", ahj }, researcher(codes), reader());
  assert.equal(out.saved, true, `research did not save: ${JSON.stringify(out)}`);
  return (out.editions ?? { official: [], seeded: [], kept: [] }) as Editions;
}
const entryOf = (ahj: string, edition: string) => cp.getCodeProfile(db, { state: "ZZ", ahj })?.adoptedCodes.find((c) => c.code === "NEC" && String(c.edition) === edition);
const rowOf = (ahj: string) => cp.ownCodeProfileRow(db, "ZZ", ahj)!.profile;
const reasonsOf = (e: Editions, edition: string) => (e.seeded.find((s) => s.edition === edition)?.reasons ?? []).join(" | ");
const NEC = (edition: string, sourceUrl: string, quote: string, effectiveDate?: string): CodeEdition =>
  ({ family: "electrical", code: "NEC", edition, sourceUrl, quote, ...(effectiveDate ? { effectiveDate } : {}) });
const Q2023 = "Effective January 1, 2024, the City adopts the 2023 National Electrical Code.";

/** Land NEC 2023 official on `ahj`'s own .gov page `url`, with its effective date (the held entry). */
async function holdOfficial2023(ahj: string, url: string) {
  serve(url, `Building Division. ${Q2023}`);
  const e = await research(ahj, [NEC("2023", url, Q2023, "2024-01-01")]);
  assert.deepEqual(e.official.map((o) => [o.edition, o.effectiveDate]), [["NEC 2023", true]], `setup: ${JSON.stringify(e)}`);
}

// ── (a) a held entry put back brings its official citation back ────────────────────────────────────
await check("(R1) MUST-PASS: a same-host official read of an OLDER edition leaves the held official NEC 2023 official, with its date; 2020 is proposed, not stored", async () => {
  const A = "https://www.oldervillezz.gov/building/codes";
  const B = "https://www.oldervillezz.gov/building/archive";
  await holdOfficial2023("Olderville", A);
  const q = "The City adopted the 2020 National Electrical Code.";
  serve(B, `Electrical permits. ${q}`); // not "Archive.": a label beside the quote that says it is past refuses it (review round 3)
  const e = await research("Olderville", [NEC("2020", B, q)]);
  const held = entryOf("Olderville", "2023");
  assert.equal(held?.officialSource?.host, "www.oldervillezz.gov", `the held NEC 2023 must stay official: ${JSON.stringify(held)}`);
  assert.equal(held?.officialSource?.effectiveDate, true, "its official effective date comes back with it");
  assert.equal(entryOf("Olderville", "2020"), undefined, "an older edition never lands on its own");
  assert.equal(rowOf("Olderville").citations.some((c) => c.kind === "edition_research" && /2020/.test(c.label)), false, "no citation for an entry the row does not hold");
  assert.match(reasonsOf(e, "NEC 2020"), /not stored: the row kept what it holds/);
  assert.deepEqual(e.kept, ["NEC 2023 (from www.oldervillezz.gov)"], JSON.stringify(e));
  const key = cp.codeProfileKey({ state: "ZZ", ahj: "Olderville" });
  assert.ok(cp.listEditionProposals(db, key).some((p) => p.heldBack), "the older official read is proposed to a person");
});
await check("(R2) MUST-PASS: the same edition read official on ANOTHER page of the same host keeps the held entry's page, official citation and date", async () => {
  const A = "https://www.samepagevillezz.gov/codes";
  const B = "https://www.samepagevillezz.gov/electrical";
  await holdOfficial2023("Samepageville", A);
  const q = "The City adopted the 2023 National Electrical Code.";
  serve(B, q);
  const e = await research("Samepageville", [NEC("2023", B, q)]);
  const held = entryOf("Samepageville", "2023");
  assert.equal(held?.sourceUrl, A);
  assert.equal(held?.officialSource?.host, "www.samepagevillezz.gov", JSON.stringify(held));
  assert.equal(held?.officialSource?.effectiveDate, true);
  assert.match(reasonsOf(e, "NEC 2023"), /not stored from this page: the row keeps its own NEC 2023 entry, official from www\.samepagevillezz\.gov/);
  assert.deepEqual(e.kept, ["NEC 2023 (from www.samepagevillezz.gov)"]);
});
await check("(R6) MUST-EXCLUDE (rule 3): a seeded read of the same edition never changes an official entry's date", async () => {
  const A = "https://www.datekeepvillezz.gov/codes";
  await holdOfficial2023("Datekeepville", A);
  const vendor = "https://necadoptions.example.com/datekeepville";
  const q = "Datekeepville enforces the 2023 National Electrical Code effective July 1, 2025.";
  serve(vendor, q);
  await research("Datekeepville", [NEC("2023", vendor, q, "2025-07-01")]);
  const held = entryOf("Datekeepville", "2023");
  assert.equal(held?.effectiveDate, "2024-01-01", `a seeded read moved the official date: ${JSON.stringify(held)}`);
  assert.equal(held?.officialSource?.effectiveDate, true);
});

// ── (b) an official same-host read of a newer edition still lands ──────────────────────────────────
await check("(R3) MUST-PASS: a same-host official read of a NEWER edition lands, even worded in lower case; the held edition becomes its previous edition", async () => {
  const A = "https://www.newervillezz.gov/codes";
  const q2020 = "Effective January 1, 2021, the City adopts the 2020 National Electrical Code.";
  serve(A, q2020);
  const first = await research("Newerville", [NEC("2020", A, q2020, "2021-01-01")]);
  assert.deepEqual(first.official.map((o) => o.edition), ["NEC 2020"], "setup");
  const B = "https://www.newervillezz.gov/codes/electrical";
  const q = "electrical: the 2023 national electrical code applies to all permits issued by the city.";
  serve(B, q);
  const e = await research("Newerville", [NEC("2023", B, q)]);
  assert.deepEqual(e.official.map((o) => [o.edition, o.host]), [["NEC 2023", "www.newervillezz.gov"]], JSON.stringify(e));
  const now = entryOf("Newerville", "2023");
  assert.equal(now?.officialSource?.host, "www.newervillezz.gov");
  assert.equal(now?.previousEdition, "2020");
  assert.equal(entryOf("Newerville", "2020"), undefined);
});

await check("(R7) MUST-EXCLUDE: a same-host read that names only WHEN (\"adopted the NEC in 2026\") never lands NEC 2026 over the held official NEC 2023", async () => {
  // #595's own wording check refuses this quote; an official landing must not be the way around it.
  const A = "https://www.whenvillezz.gov/codes";
  await holdOfficial2023("Whenville", A);
  const B = "https://www.whenvillezz.gov/news";
  const q = "The City adopted the National Electrical Code in 2026.";
  serve(B, q);
  const e = await research("Whenville", [NEC("2026", B, q)]);
  assert.equal(e.official.length, 0, JSON.stringify(e));
  assert.equal(entryOf("Whenville", "2026"), undefined);
  assert.equal(entryOf("Whenville", "2023")?.officialSource?.host, "www.whenvillezz.gov");
});

// ── (c) the landing report says what is on the row ─────────────────────────────────────────────────
await check("(R4) MUST-PASS: the report's official date is the stored entry's backed date, not only what this read stated", async () => {
  const A = "https://www.reportvillezz.gov/codes";
  await holdOfficial2023("Reportville", A);
  const q = "The City adopted the 2023 National Electrical Code.";
  serve(A, `Building Division. ${q}`);
  const e = await research("Reportville", [NEC("2023", A, q)]);
  assert.deepEqual(e.official.map((o) => [o.edition, o.host, o.effectiveDate]), [["NEC 2023", "www.reportvillezz.gov", true]], JSON.stringify(e));
  assert.equal(entryOf("Reportville", "2023")?.officialSource?.effectiveDate, true);
});
await check("(R5) MUST-PASS: a seeded read of an official entry the row keeps is reported as kept", async () => {
  const A = "https://www.keptvillezz.gov/codes";
  await holdOfficial2023("Keptville", A);
  site.delete(A); // the page cannot be read this time: the read is a model's answer
  const e = await research("Keptville", [NEC("2023", A, Q2023, "2024-01-01")]);
  assert.equal(e.official.length, 0, JSON.stringify(e));
  assert.match(reasonsOf(e, "NEC 2023"), /bytes were not retrieved/);
  assert.deepEqual(e.kept, ["NEC 2023 (from www.keptvillezz.gov)"], JSON.stringify(e));
  assert.equal(entryOf("Keptville", "2023")?.officialSource?.host, "www.keptvillezz.gov");
});

finish("edition reconcile held facts");
console.log("edition reconcile held facts tests passed.");
