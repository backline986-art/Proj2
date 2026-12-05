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

console.log("\nC. review of PR #595: a year counts only beside a code's name; an older stated edition is proposed");
const SRC = "https://zd.example.gov/codes";
const IRC21: CodeEdition = { family: "residential", code: "IRC", edition: "2021", effectiveDate: "2023-01-01", origin: "reference", sourceUrl: SRC, quote: "The 2021 IRC is adopted." };
await check("MUST-EXCLUDE: a year in a month-year, m/yyyy, a year range or \"adopted in\" is not a newer edition", async () => {
  hold("ZD", "", { adoptedCodes: [IRC21] });
  for (const quote of [
    "The 2021 IRC is in effect from January 2024.",
    "The 2021 IRC, effective 1/2024.",
    "The 2021 IRC applies during the 2024-2025 cycle.",
    "The 2021 IRC was adopted in 2024.",
    "The 2021 IRC took effect Jan. 2024 statewide.",
  ]) {
    await CP.runCodeResearch(db, { state: "ZD", ahj: "" }, researcher({ adoptedCodes: [{ family: "residential", code: "IRC", edition: "2024", sourceUrl: SRC, quote }] }));
    assert.equal(current(row("ZD"), "residential").edition, "2021", quote);
  }
});
await check("MUST-PASS: a year beside the code's name in other wordings still lands a newer edition", async () => {
  const cases: Array<[string, CodeEdition]> = [
    ["ZF", { family: "residential", code: "IRC", edition: "2024", title: "International Residential Code", sourceUrl: SRC, quote: "The state adopts the 2024 edition of the International Residential Code." }],
    ["ZG", { family: "residential", code: "IRC", edition: "2024", title: "International Residential Code", sourceUrl: SRC, quote: "International Residential Code, 2024 Edition, as amended." }],
    ["ZH", { family: "residential", code: "IRC", edition: "2024", sourceUrl: SRC, quote: "Residential construction follows IRC 2024 with state amendments." }],
    ["ZJ", { family: "electrical", code: "NEC", edition: "2023", basedOn: "2023 NEC (NFPA 70)", sourceUrl: SRC, quote: "Electrical work shall comply with NFPA 70-2023." }],
  ];
  for (const [state, found] of cases) {
    const heldEntry: CodeEdition = found.family === "electrical"
      ? { family: "electrical", code: "NEC", edition: "2020", origin: "reference", sourceUrl: SRC, quote: "The 2020 NEC is adopted." }
      : IRC21;
    hold(state, "", { adoptedCodes: [heldEntry] });
    await CP.runCodeResearch(db, { state, ahj: "" }, researcher({ adoptedCodes: [found] }));
    assert.equal(current(row(state), found.family!).edition, found.edition, `${state}: ${found.quote}`);
  }
});
await check("an OLDER edition its cited quote states is not landed but PROPOSED to a person; approving records it without verifying the row", async () => {
  hold("ZK", "", { adoptedCodes: [IRC21] });
  await CP.runCodeResearch(db, { state: "ZK", ahj: "" }, researcher({ adoptedCodes: [{ family: "residential", code: "IRC", edition: "2018", sourceUrl: SRC, quote: "The state residential code is the 2018 IRC." }] }));
  assert.equal(current(row("ZK"), "residential").edition, "2021", "research moved the family backwards on its own");
  const key = CP.codeProfileKey({ state: "ZK", ahj: "" });
  const pending = CP.listEditionProposals(db, key);
  assert.equal(pending.length, 1, JSON.stringify(pending));
  assert.equal(pending[0].heldBack, true);
  assert.ok(pending[0].changes.some((c) => c.family === "residential" && /2018/.test(String(c.proposed))), JSON.stringify(pending[0].changes));
  assert.ok((CP.listCodeProfiles(db).find((p) => p.key === key)?.editionProposals ?? []).length, "the proposal is not shown on the row");
  const res = CP.applyEditionProposal(db, pending[0].fingerprint, "Test Reviewer");
  assert.equal(res.status, "applied", res.note);
  const r = current(row("ZK"), "residential");
  assert.equal(r.edition, "2018");
  assert.equal(r.origin, "operator");
  const conf = db.get<{ confidence: string }>("SELECT confidence FROM jurisdiction_code_profiles WHERE profile_key = ?", [key]);
  assert.equal(conf?.confidence, "seeded", "approving one edition marked the whole row verified");
  assert.equal(CP.listEditionProposals(db, key).length, 0, "the applied proposal is still pending");
});
await check("MUST-EXCLUDE: an older edition its quote does not state (or with no source) proposes nothing", async () => {
  hold("ZL", "", { adoptedCodes: [IRC21] });
  await CP.runCodeResearch(db, { state: "ZL", ahj: "" }, researcher({ adoptedCodes: [{ family: "residential", code: "IRC", edition: "2018", sourceUrl: SRC, quote: "Residential codes are listed on this page." }] }));
  await CP.runCodeResearch(db, { state: "ZL", ahj: "" }, researcher({ adoptedCodes: [{ family: "residential", code: "IRC", edition: "2018", quote: "The state residential code is the 2018 IRC." }] }));
  assert.equal(current(row("ZL"), "residential").edition, "2021");
  assert.equal(CP.listEditionProposals(db, CP.codeProfileKey({ state: "ZL", ahj: "" })).length, 0);
});
await check("on the fixture: the older electrical edition one state's research returned (its quote names it) is proposed, the row unchanged", () => {
  const pending = CP.listEditionProposals(db, CP.codeProfileKey({ state: "MA", ahj: "" }));
  assert.ok(pending.some((p) => p.heldBack && p.changes.some((c) => c.family === "electrical")), JSON.stringify(pending.map((p) => p.changes)));
  assert.equal(current(row("MA"), "electrical").edition, "2026");
});

db.close();
console.log(failures ? `\n${failures} failed` : "\nall passed");
if (failures) process.exit(1);
