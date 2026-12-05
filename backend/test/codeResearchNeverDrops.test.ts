// A CODE-RESEARCH REFRESH NEVER MAKES A ROW WORSE (#578).
//
// Accuracy re-score, 2026-12-04: re-running code research on state rows that held the shipped,
// source-verified reference made 6 of 7 worse. One state's electrical code went back from its 2026
// rules to a 2023 edition and its building codes were written as ordinals ("10th"); one lost its
// mechanical and plumbing families; one lost its effective dates and its energy family; one lost its
// phase-in end (mandatory) dates. The six row pairs are the fixture (fixtures/codeResearchRefreshRows
// .json: public code-adoption facts, the row as held and the research as returned).
//
//   MUST-PASS    every held family, effective date, mandatory (phase-in end) date and previous edition
//                survives a refresh that does not state a change; a NEWER edition whose quote names it
//                lands (and records the held edition as its previous one); a family the row does not
//                hold lands (an AHJ's local edition is added); a date the research's quote states
//                replaces the held one.
//   MUST-EXCLUDE an older edition, an ordinal edition over a year, a newer edition its own quote does
//                not name, a dropped family, an omitted date: the held value stays.
//
// The same landing every research uses (runCodeResearch -> saveResearchedCodeProfile), a fake researcher
// (no network). The held rows are written through the import save, the operator spreadsheets' path.
//   npx tsx backend/test/codeResearchNeverDrops.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CodeEdition, JurisdictionAdoptionModel, JurisdictionCodeProfile, LLMProvider } from "../../shared/src/types";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "code-research-never-drops-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
for (const k of ["CLIENT_NOTIFICATIONS", "BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH"]) process.env[k] = "off";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.CODE_RESEARCH;
delete process.env.SKIP_CODE_RESEARCH;

const { openDatabase } = await import("../src/db");
const CP = await import("../src/codeProfiles");
const F = await import("../src/codeFamilies");
const db = await openDatabase();
CP.setCodeResearchEnqueuerForTests(() => { /* never reach the worker */ });
CP.setDesignResearchEnqueuerForTests(() => { /* the design lookup is not under test here */ });

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>) => {
  try { await fn(); console.log(`  ok   - ${label}`); } catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

type Side = { adoptedCodes: CodeEdition[]; adoptionModel?: JurisdictionAdoptionModel };
const FIXTURE = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "codeResearchRefreshRows.json"), "utf8")) as { rows: Array<{ state: string; held: Side; research: Side }> };

const blank = (state: string, ahj: string, over: Partial<JurisdictionCodeProfile> = {}): JurisdictionCodeProfile => ({
  key: "", state, ahj, confidence: "seeded", adoptedCodes: [], amendments: [], designCriteria: {}, prescriptive: {},
  fireSetbacks: [], citations: [], updatedAt: "", ...over,
});
const researcher = (side: Side): LLMProvider => ({
  async researchJurisdictionCodes(input: { state: string; ahj: string }) {
    return {
      provider: "claude" as const,
      profile: blank(input.state, input.ahj, {
        adoptedCodes: structuredClone(side.adoptedCodes),
        ...(side.adoptionModel ? { adoptionModel: structuredClone(side.adoptionModel) } : {}),
        researchProvenance: { webGrounded: true, method: "web_search" as const, searches: 4, groundedSearches: 3, resultUrls: ["https://codes.example.gov/adopted"], model: "claude-test", outputTokens: 4000, at: new Date().toISOString() },
      }),
      webGrounded: true, needsHumanVerification: true as const, notes: "",
    };
  },
} as unknown as LLMProvider);
/** The row as held: written through the import save (no research provenance), entries and model as given. */
const hold = (state: string, ahj: string, side: Side) => CP.saveResearchedCodeProfile(db, blank(state, ahj, { adoptedCodes: structuredClone(side.adoptedCodes), ...(side.adoptionModel ? { adoptionModel: structuredClone(side.adoptionModel) } : {}) }));
const row = (state: string, ahj = ""): CodeEdition[] => {
  const r = db.get<{ payload_json: string }>("SELECT payload_json FROM jurisdiction_code_profiles WHERE profile_key = ?", [CP.codeProfileKey({ state, ahj })]);
  return r ? (JSON.parse(r.payload_json).adoptedCodes as CodeEdition[]) : [];
};
const yearOf = (e: unknown) => { const m = /\b(19|20)\d{2}\b/.exec(String(e ?? "")); return m ? Number(m[0]) : NaN; };
const current = (codes: CodeEdition[], family: string) => codes.filter((c) => F.codeFamilyOf(c) === family).sort((a, b) => (yearOf(b.edition) || 0) - (yearOf(a.edition) || 0))[0];

console.log("A. the six refreshed state rows: nothing held is lost unless the research states the change");
const after: Record<string, CodeEdition[]> = {};
for (const { state, held, research } of FIXTURE.rows) {
  hold(state, "", held);
  await CP.runCodeResearch(db, { state, ahj: "" }, researcher(research));
  after[state] = row(state);
  await check(`${state}: every held family, date, phase-in end and previous edition survives (or is replaced by a change the research's quote states)`, () => {
    for (const family of new Set(held.adoptedCodes.map((c) => F.codeFamilyOf(c)).filter(Boolean) as string[])) {
      const h = current(held.adoptedCodes, family);
      const a = current(after[state], family);
      assert.ok(a, `${family} was dropped`);
      const r = current(research.adoptedCodes, family);
      const statedNewer = !!r && yearOf(r.edition) > yearOf(h.edition) && new RegExp(`\\b${yearOf(r.edition)}\\b`).test(String(r.quote ?? ""));
      if (statedNewer) {
        assert.equal(a.edition, r!.edition, `${family}: the stated newer edition did not land`);
        assert.ok(a.previousEdition, `${family}: the newer edition records no previous edition`);
        continue;
      }
      assert.equal(a.edition, h.edition, `${family}: edition ${h.edition} became ${a.edition}`);
      assert.equal(a.code, h.code, `${family}: the held code "${h.code}" was re-spelled "${a.code}"`);
      for (const k of ["effectiveDate", "mandatoryDate", "previousEdition"] as const) {
        if (!h[k]) continue;
        assert.ok(a[k], `${family}: ${k} ${h[k]} was dropped`);
      }
    }
  });
}
await check("a stated NEWER edition lands: the plumbing code whose quote names its 2024 edition and dates replaces the held 2021 one", () => {
  const p = current(after.NM, "plumbing");
  assert.equal(p.edition, "2024");
  assert.equal(p.previousEdition, "2021");
  assert.equal(p.mandatoryDate, "2027-01-01");
});
await check("MUST-EXCLUDE: an OLDER electrical edition (2023 under a held 2026) never replaces it; ordinal \"10th\" never re-spells a held 2021", () => {
  assert.equal(current(after.MA, "electrical").edition, "2026");
  for (const f of ["building", "residential"]) assert.equal(current(after.MA, f).edition, "2021", f);
  assert.ok(!after.MA.some((c) => /\d(st|nd|rd|th)\b/.test(String(c.edition))), JSON.stringify(after.MA.map((c) => c.edition)));
});
await check("MUST-EXCLUDE: families the research left out stay (mechanical and plumbing on one row, energy on another)", () => {
  assert.equal(current(after.MD, "mechanical")?.edition, "2021", JSON.stringify(after.MD.map((c) => `${c.family} ${c.code} ${c.edition}`)));
  assert.equal(current(after.MD, "plumbing")?.edition, "2021");
  assert.equal(current(after.TX, "energy")?.edition, "2015", JSON.stringify(after.TX.map((c) => `${c.family} ${c.code} ${c.edition}`)));
});
await check("a family the row did not hold lands as the research found it (the state's fire and mechanical codes)", () => {
  assert.ok(current(after.TX, "fire"), JSON.stringify(after.TX.map((c) => `${c.family} ${c.code} ${c.edition}`)));
  assert.ok(current(after.TX, "mechanical"));
});

console.log("\nB. the same rule anywhere (synthetic state ZQ and its city)");
const iso = (y: number) => `${y}-01-01`;
await check("MUST-EXCLUDE: a NEWER edition whose own quote does not name it leaves the held edition", async () => {
  hold("ZQ", "", { adoptedCodes: [{ family: "residential", code: "IRC", edition: "2021", effectiveDate: iso(2023), origin: "reference", sourceUrl: "https://zq.example.gov/codes", quote: "The 2021 IRC is adopted." }] });
  await CP.runCodeResearch(db, { state: "ZQ", ahj: "" }, researcher({ adoptedCodes: [{ family: "residential", code: "IRC", edition: "2024", sourceUrl: "https://blog.example.com/x", quote: "Codes are updated on a regular cycle." }] }));
  const r = current(row("ZQ"), "residential");
  assert.equal(r.edition, "2021");
  assert.equal(r.effectiveDate, iso(2023));
});
await check("MUST-EXCLUDE: a date's year is not an edition (\"2021 IRC effective January 1, 2024\" does not state a 2024 edition)", async () => {
  await CP.runCodeResearch(db, { state: "ZQ", ahj: "" }, researcher({ adoptedCodes: [{ family: "residential", code: "IRC", edition: "2024", sourceUrl: "https://zq.example.gov/codes", quote: "The 2021 IRC is in effect from January 1, 2024." }] }));
  assert.equal(current(row("ZQ"), "residential").edition, "2021");
});
await check("MUST-PASS: a NEWER edition its quote names lands, the held edition recorded as its previous one", async () => {
  await CP.runCodeResearch(db, { state: "ZQ", ahj: "" }, researcher({ adoptedCodes: [{ family: "residential", code: "IRC", edition: "2024", effectiveDate: "2026-07-01", sourceUrl: "https://zq.example.gov/codes", quote: "The 2024 IRC takes effect July 1, 2026." }] }));
  const r = current(row("ZQ"), "residential");
  assert.equal(r.edition, "2024");
  assert.equal(r.previousEdition, "2021");
  assert.equal(r.effectiveDate, "2026-07-01");
});
await check("same edition: an omitted date stays; a different date lands only where the research's quote states it", async () => {
  hold("ZP", "", { adoptedCodes: [
    { family: "residential", code: "IRC", edition: "2021", effectiveDate: "2023-03-01", mandatoryDate: "2023-09-01", previousEdition: "2018", origin: "reference", sourceUrl: "https://zp.example.gov", quote: "2021 IRC effective March 1, 2023." },
    { family: "building", code: "IBC", edition: "2021", effectiveDate: "2023-03-01", origin: "reference", sourceUrl: "https://zp.example.gov", quote: "2021 IBC effective March 1, 2023." },
  ] });
  await CP.runCodeResearch(db, { state: "ZP", ahj: "" }, researcher({ adoptedCodes: [
    { family: "residential", code: "IRC", edition: "2021", effectiveDate: "2023-04-01", sourceUrl: "https://zp.example.gov/r", quote: "The 2021 IRC is the state residential code." },
    { family: "building", code: "IBC", edition: "2021", effectiveDate: "2023-04-01", sourceUrl: "https://zp.example.gov/b", quote: "The 2021 IBC took effect April 1, 2023." },
  ] }));
  const r = current(row("ZP"), "residential");
  assert.equal(r.effectiveDate, "2023-03-01", "an unstated date replaced the held one");
  assert.equal(r.mandatoryDate, "2023-09-01", "the phase-in end was dropped");
  assert.equal(r.previousEdition, "2018", "the previous edition was dropped");
  assert.equal(current(row("ZP"), "building").effectiveDate, "2023-04-01", "a date the research's quote states did not land");
});
await check("MUST-PASS: a memory-era entry (no origin, no source) is still replaced by grounded research, even by an older cited edition", async () => {
  hold("ZM", "", { adoptedCodes: [
    { family: "residential", code: "IRC", edition: "2024" },
    { family: "building", code: "IBC", edition: "2021" },
  ] });
  await CP.runCodeResearch(db, { state: "ZM", ahj: "" }, researcher({ adoptedCodes: [
    { family: "residential", code: "IRC", edition: "2018", effectiveDate: "2020-01-01", sourceUrl: "https://zm.example.gov/codes", quote: "The state residential code is the 2018 IRC." },
    { family: "building", code: "IBC", edition: "2021", effectiveDate: "2023-01-01", sourceUrl: "https://zm.example.gov/codes", quote: "The state building code is the 2021 IBC." },
  ] }));
  const codes = row("ZM");
  assert.equal(current(codes, "residential").edition, "2018", JSON.stringify(codes));
  const b = current(codes, "building");
  assert.equal(b.origin, "research", "the memory-era entry stayed as the base");
  assert.equal(b.sourceUrl, "https://zm.example.gov/codes");
  // Replaced again later, the grounded research entry is now held: a refresh that omits its date keeps it.
  await CP.runCodeResearch(db, { state: "ZM", ahj: "" }, researcher({ adoptedCodes: [{ family: "building", code: "IBC", edition: "2021", sourceUrl: "https://zm.example.gov/b", quote: "The 2021 IBC." }] }));
  assert.equal(current(row("ZM"), "building").effectiveDate, "2023-01-01");
});
await check("MUST-PASS: research adds an AHJ's local edition beside the one the row holds", async () => {
  const AHJ = "City of Sampleton";
  await CP.runCodeResearch(db, { state: "TX", ahj: AHJ, families: ["electrical", "residential"] }, researcher({ adoptedCodes: [{ family: "electrical", code: "NEC", edition: "2023", effectiveDate: "2024-01-01", sourceUrl: "https://sampleton.example.gov/codes", quote: "The city adopts the 2023 NEC effective January 1, 2024." }] }));
  assert.equal(current(row("TX", AHJ), "electrical")?.edition, "2023", "fixture: the first research did not land");
  await CP.runCodeResearch(db, { state: "TX", ahj: AHJ, families: ["electrical", "residential"] }, researcher({ adoptedCodes: [{ family: "residential", code: "IRC", edition: "2021", sourceUrl: "https://sampleton.example.gov/codes", quote: "The city adopts the 2021 IRC." }] }));
  const codes = row("TX", AHJ);
  assert.equal(current(codes, "residential")?.edition, "2021", JSON.stringify(codes));
  assert.equal(current(codes, "electrical")?.effectiveDate, "2024-01-01", "the AHJ's held electrical edition was dropped");
});

db.close();
console.log(failures ? `\n${failures} failed` : "\nall passed");
if (failures) process.exit(1);
