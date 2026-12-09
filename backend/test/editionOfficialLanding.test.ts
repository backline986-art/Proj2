// #510 S6 (#591): A RESEARCHED CODE EDITION READ ON THE JURISDICTION'S OWN OFFICIAL PAGE LANDS OFFICIAL.
//
// Driven through the real code_research job body (codeProfiles.runCodeResearch) with a fake researcher
// and a fake page reader (no network, no model), and read back through getCodeProfile and the S2 check
// policy (policyEditionsFor, and the reviewer gate's busbar hold). Never a hand-inserted citation.
//
//   (P1) MUST-PASS: a .gov page of the AHJ whose bytes contain "2020 National Electrical Code" and the
//        effective date lands NEC 2020 official with its date, and the busbar violation then HOLDS.
//   (P2) MUST-PASS: the state's own page whose quote NAMES the AHJ lands official on the AHJ's row.
//   (E1..E8) MUST-EXCLUDE, each stays seeded with its reason: no retrieved bytes, a quote not in the
//        bytes, a non-government host, a year without the code, a year bound to ANOTHER code, an
//        oregon.gov page for a WA AHJ, a federal adoption map for a state row, a state page naming
//        neither the AHJ nor statewide; a future date the edition does not carry; and an official read
//        differing from a person-verified row becomes a proposal with the row unchanged.
//   (M1..M3) the merge: a seeded read never replaces an official entry; an official read from another
//        host does not either; a same-host official read refreshes it (the old citation goes with it).
//   (L1/L2) the read side is per layer and per entry: the state row's official cite never lifts the
//        AHJ's seeded entry of the same family, and the AHJ's never lifts the state's.
//   (S1) a stored stamp is never trusted: an "officialSource" written into a row's payload is dropped.
//   (S2) an edition citation an import carries is dropped: only the research landing writes one.
//
// Invented jurisdictions; government hosts are invented subdomains. Kill-checks (PR body): drop the
// jurisdiction test and (E6) fails; skip the bytes check and (E2) fails.
//
//   npx tsx backend/test/editionOfficialLanding.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";
import type { CodeEdition, CodeFamily, JurisdictionCodeProfile, JurisdictionCodeResearchInput, LLMProvider, ReviewerFinding } from "../../shared/src/types";

const fx = await setupStageFixture("edition-official-landing");
const { db, repo } = fx;
const cp = await import("../src/codeProfiles");
const policy = await import("../src/checkPolicy");
const { createPageReader } = await import("../src/agencyPageReader");
cp.setDesignResearchEnqueuerForTests(() => { /* the design lookup is not under test here */ });

// ── Pages ────────────────────────────────────────────────────────────────────────────────────────
const site = new Map<string, string>();
const html = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p></body></html>`;
const serve = (url: string, body: string) => site.set(url, html("Adopted Codes", body));
const fetched: string[] = [];
const fakeFetch = async (url: string) => {
  fetched.push(url);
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
async function research(state: string, ahj: string, codes: CodeEdition[], families?: CodeFamily[]): Promise<Editions> {
  const out = await cp.runCodeResearch(db, { state, ahj, ...(families ? { families } : {}) }, researcher(codes), reader());
  assert.equal(out.saved, true, `research did not save: ${JSON.stringify(out)}`);
  return (out.editions ?? { official: [], seeded: [], kept: [] }) as Editions;
}
const entryOf = (state: string, ahj: string, code: string, edition: string) =>
  cp.getCodeProfile(db, { state, ahj })?.adoptedCodes.find((c) => c.code === code && String(c.edition) === edition);
const reasonsOf = (e: Editions, edition: string) => (e.seeded.find((s) => s.edition === edition)?.reasons ?? []).join(" | ");

// The busbar fixture (citePolicyS2Live): a load-side job whose own sheets state every input.
const BUSBAR = "city.elec.sizing-busbar-120";
// #645 ships the busbar row as warn only (measured false). This suite pins that an OFFICIAL edition lets
// a hold-eligible row hold and a seeded one never does, so, as citePolicyS2Live does, it raises the
// busbar back to hold in THIS process's loaded table (no production seam).
{
  const row = policy.loadPolicyTable().rows.find((r) => r.id === BUSBAR);
  if (!row) throw new Error(`no policy row ${BUSBAR}`);
  row.defaultSeverity = "hold";
}
const SHEETS = "ELECTRICAL ONE-LINE. BUS RATING: 200A. MAIN BREAKER: 200A. INVERTER MAXIMUM CONTINUOUS OUTPUT CURRENT: 48 A. PV BREAKER 60A.";
function busbarFinding(ahj: string): ReviewerFinding | undefined {
  const id = fx.newProject({ state: "ZZ", ahj, city: ahj, invModel: "AC-7600-ZZ", invQty: "1", invOutputW: "48", pvBreaker: "60", busRating: "200", mainBreaker: "200" } as never);
  db.run("UPDATE project_documents SET extracted_text = ? WHERE project_id = ? AND doc_type = 'plan_set'", [SHEETS, id]);
  return repo.reviewerGateReportFor(db, repo.getProjectDetail(db, id).project).findings.find((f) => f.id === BUSBAR);
}

const OV = "https://www.officialvillezz.gov/building/adopted-codes";
const OV_QUOTE = "Effective January 1, 2021, the City adopts the 2020 National Electrical Code.";
const NEC = (edition: string, sourceUrl: string, quote: string, effectiveDate?: string): CodeEdition =>
  ({ family: "electrical", code: "NEC", edition, sourceUrl, quote, ...(effectiveDate ? { effectiveDate } : {}) });

// ── (P1) the AHJ's own .gov page ─────────────────────────────────────────────────────────────────
await check("(P1) MUST-PASS: the AHJ's own .gov page whose bytes contain the quote lands NEC 2020 official with its date, and the busbar then HOLDS", async () => {
  serve(OV, `Building Division. ${OV_QUOTE} Local amendments follow.`);
  const e = await research("ZZ", "Officialville", [NEC("2020", OV, OV_QUOTE, "2021-01-01")]);
  assert.deepEqual(e.official.map((o) => [o.edition, o.host, o.effectiveDate]), [["NEC 2020", "www.officialvillezz.gov", true]], JSON.stringify(e));
  const entry = entryOf("ZZ", "Officialville", "NEC", "2020");
  assert.equal(entry?.officialSource?.host, "www.officialvillezz.gov");
  assert.equal(entry?.officialSource?.effectiveDate, true);
  const ed = policy.policyEditionsFor(cp.getCodeProfile(db, { state: "ZZ", ahj: "Officialville" }), "2026-12-03").find((x) => x.family === "electrical");
  assert.equal(ed?.tier, "official");
  assert.equal(ed?.effectiveDate, "2021-01-01");
  const f = busbarFinding("Officialville");
  assert.ok(f, "the busbar screen did not fire (setup)");
  assert.equal(f!.severity, "blocker", `policy: ${JSON.stringify(f!.policy)}`);
  assert.equal(f!.policy?.holdCite, "NEC 2020 705.12(B)(3)(2)");
  // The row itself stays seeded: an official edition is never a person's verify.
  assert.equal(cp.ownCodeProfileRow(db, "ZZ", "Officialville")?.profile.confidence, "seeded");
});

await check("(P2) MUST-PASS: the state's own page whose quote names the AHJ lands official on the AHJ's row", async () => {
  const url = "https://sbcc.wa.gov/local-adoptions/electrical";
  const quote = "Lantern Ridge adopted the 2023 National Electrical Code effective July 1, 2024.";
  serve(url, `Local adoptions. ${quote}`);
  const e = await research("WA", "Lantern Ridge", [NEC("2023", url, quote, "2024-07-01")], ["electrical"]);
  assert.deepEqual(e.official.map((o) => o.edition), ["NEC 2023"], JSON.stringify(e));
});

// ── (E1..E8) every edition below stays seeded ─────────────────────────────────────────────────────
await check("(E1) MUST-EXCLUDE: a page this process could not read (a model's answer, no bytes) stays seeded", async () => {
  const url = "https://www.unreadvillezz.gov/codes"; // not served: 404
  const e = await research("ZZ", "Unreadville", [NEC("2020", url, OV_QUOTE, "2021-01-01")]);
  assert.equal(e.official.length, 0);
  assert.match(reasonsOf(e, "NEC 2020"), /bytes were not retrieved/);
  assert.equal(entryOf("ZZ", "Unreadville", "NEC", "2020")?.officialSource, undefined);
  assert.equal(busbarFinding("Unreadville")?.severity, "warning", "a seeded edition never holds");
});
await check("(E2) MUST-EXCLUDE: a quote that is not in the retrieved bytes stays seeded", async () => {
  const url = "https://www.notinbytesvillezz.gov/codes";
  serve(url, "Building Division. The City adopts the 2017 National Electrical Code.");
  const e = await research("ZZ", "Notinbytesville", [NEC("2020", url, OV_QUOTE, "2021-01-01")]);
  assert.equal(e.official.length, 0);
  assert.match(reasonsOf(e, "NEC 2020"), /not in the retrieved page/);
});
await check("(E3) MUST-EXCLUDE: a non-government host (a code publisher) stays seeded, and is never read", async () => {
  const url = "https://codes.iccsafe.org/content/NFPA70-2020";
  serve(url, OV_QUOTE);
  const before = fetched.length;
  const e = await research("ZZ", "Publisherville", [NEC("2020", url, OV_QUOTE, "2021-01-01")]);
  assert.equal(e.official.length, 0);
  assert.match(reasonsOf(e, "NEC 2020"), /not a government host/);
  assert.equal(fetched.slice(before).includes(url), false, "a page that cannot land official is not read");
});
await check("(E4) MUST-EXCLUDE: a quote naming the year but not the code stays seeded", async () => {
  const url = "https://www.yearonlyvillezz.gov/codes";
  const quote = "Effective January 1, 2021, the 2020 edition is adopted.";
  serve(url, quote);
  const e = await research("ZZ", "Yearonlyville", [NEC("2020", url, quote, "2021-01-01")]);
  assert.equal(e.official.length, 0);
  assert.match(reasonsOf(e, "NEC 2020"), /does not name NEC 2020/);
});
await check("(E4b) MUST-EXCLUDE: a year bound to ANOTHER code (\"2024 IBC ... 2023 NEC\") never lands NEC 2024", async () => {
  const url = "https://www.boundvillezz.gov/codes";
  const quote = "2024 International Building Code; 2023 National Electrical Code";
  serve(url, quote);
  const e = await research("ZZ", "Boundville", [NEC("2024", url, quote)]);
  assert.equal(e.official.length, 0);
  assert.match(reasonsOf(e, "NEC 2024"), /does not name NEC 2024/);
});
await check("(E4c) MUST-EXCLUDE: a year inside a stated date never stands in for the edition (\"Effective January 1, 2023, ... the National Electrical Code\")", async () => {
  const url = "https://www.datevillezz.gov/codes";
  const quote = "Effective January 1, 2023, the City enforces the National Electrical Code.";
  serve(url, quote);
  const e = await research("ZZ", "Dateville", [NEC("2023", url, quote, "2023-01-01")]);
  assert.equal(e.official.length, 0, JSON.stringify(e));
  assert.match(reasonsOf(e, "NEC 2023"), /does not name NEC 2023/);
});
await check("(E4d) MUST-EXCLUDE: a year inside a record number never stands in for the edition (\"Ordinance 2020-15 adopts the National Electrical Code\")", async () => {
  const url = "https://www.ordvillezz.gov/codes";
  const quote = "Ordinance 2020-15 adopts the National Electrical Code.";
  serve(url, quote);
  const e = await research("ZZ", "Ordville", [NEC("2020", url, quote)]);
  assert.equal(e.official.length, 0, JSON.stringify(e));
  assert.match(reasonsOf(e, "NEC 2020"), /does not name NEC 2020/);
});
await check("(E5) MUST-EXCLUDE: an oregon.gov page researched for a WA AHJ stays seeded", async () => {
  const url = "https://www.oregon.gov/bcd/codes-stand/Pages/electrical.aspx";
  const quote = "The 2023 National Electrical Code is adopted effective October 1, 2023.";
  serve(url, quote);
  const e = await research("WA", "Cedar Bluff", [NEC("2023", url, quote, "2023-10-01")], ["electrical"]);
  assert.equal(e.official.length, 0, JSON.stringify(e));
  assert.match(reasonsOf(e, "NEC 2023"), /not Cedar Bluff's own domain or washington's/);
});
await check("(E6) MUST-EXCLUDE: a federal adoption map researched for a state row stays seeded", async () => {
  const url = "https://www.energycodes.gov/status/states/washington";
  const quote = "Washington: 2021 International Energy Conservation Code";
  serve(url, quote);
  const e = await research("WA", "", [{ family: "energy", code: "IECC", edition: "2021", sourceUrl: url, quote }]);
  assert.equal(e.official.length, 0, JSON.stringify(e));
  assert.match(reasonsOf(e, "IECC 2021"), /not washington's own domain/);
});
await check("(E7) MUST-EXCLUDE: the state's page whose quote names neither the AHJ nor statewide applicability stays seeded", async () => {
  const url = "https://sbcc.wa.gov/local-adoptions/other";
  const quote = "The 2023 National Electrical Code is adopted.";
  serve(url, quote);
  const e = await research("WA", "Fir Hollow", [NEC("2023", url, quote)], ["electrical"]);
  assert.equal(e.official.length, 0, JSON.stringify(e));
  assert.match(reasonsOf(e, "NEC 2023"), /names neither Fir Hollow nor statewide/);
});
await check("(E7b) MUST-EXCLUDE: a quote naming a FUTURE date the edition does not carry stays seeded", async () => {
  const url = "https://www.futurevillezz.gov/codes";
  const quote = "The City will adopt the 2026 National Electrical Code effective March 1, 2099.";
  serve(url, quote);
  const e = await research("ZZ", "Futureville", [NEC("2026", url, quote)]);
  assert.equal(e.official.length, 0);
  assert.match(reasonsOf(e, "NEC 2026"), /future date \(2099-03-01\)/);
});
await check("(E8) MUST-EXCLUDE: an official read that differs from a person-verified row becomes a proposal; the row is unchanged", async () => {
  cp.saveVerifiedCodeProfile(db, blank("ZZ", "Verifiedville", { adoptedCodes: [NEC("2017", "https://www.verifiedvillezz.gov/codes", "The 2017 National Electrical Code is adopted.", "2018-01-01")] }), "Test Verifier");
  const url = "https://www.verifiedvillezz.gov/codes";
  const quote = "Effective January 1, 2021, the City adopts the 2020 National Electrical Code.";
  serve(url, quote);
  const key = cp.codeProfileKey({ state: "ZZ", ahj: "Verifiedville" });
  const before = cp.listEditionProposals(db, key).length;
  const pages = await cp.editionPagesFor(db, blank("ZZ", "Verifiedville", { adoptedCodes: [NEC("2020", url, quote, "2021-01-01")] }), reader());
  assert.equal(pages.pages.length, 1, "the page was read (setup)");
  cp.saveResearchedCodeProfile(db, blank("ZZ", "Verifiedville", {
    adoptedCodes: [NEC("2020", url, quote, "2021-01-01")],
    researchProvenance: { webGrounded: true, method: "web_search", searches: 1, groundedSearches: 1, resultUrls: [url], at: new Date().toISOString() },
  }), { editionPages: pages.pages });
  const row = cp.ownCodeProfileRow(db, "ZZ", "Verifiedville")!.profile;
  assert.equal(row.confidence, "verified");
  assert.deepEqual(row.adoptedCodes.map((c) => `${c.code} ${c.edition}`), ["NEC 2017"], "the verified row is unchanged");
  assert.equal(row.citations.some((c) => c.kind === "edition_research"), false, "no official citation lands on a verified row");
  assert.equal(cp.listEditionProposals(db, key).length, before + 1, "the differing read is a proposal for a person");
});

// ── (M1..M3) the merge keeps an official entry against a weaker read ────────────────────────────────
await check("(M1) MUST-EXCLUDE: a seeded read (a vendor page) never replaces the official NEC 2020", async () => {
  const url = "https://necadoptions.example.com/officialville";
  const quote = "Officialville uses the 2023 National Electrical Code.";
  serve(url, quote);
  const e = await research("ZZ", "Officialville", [NEC("2023", url, quote, "2024-01-01")]);
  assert.equal(e.official.length, 0);
  assert.deepEqual(e.kept, ["NEC 2020 (from www.officialvillezz.gov)"], JSON.stringify(e));
  assert.equal(entryOf("ZZ", "Officialville", "NEC", "2023"), undefined);
  assert.equal(entryOf("ZZ", "Officialville", "NEC", "2020")?.officialSource?.host, "www.officialvillezz.gov");
});
await check("(M2) MUST-EXCLUDE: an official read from ANOTHER host of the AHJ does not replace it either", async () => {
  const url = "https://permits.officialvillezz.gov/electrical";
  const quote = "Effective January 1, 2024, the City adopts the 2023 National Electrical Code.";
  serve(url, quote);
  const e = await research("ZZ", "Officialville", [NEC("2023", url, quote, "2024-01-01")]);
  assert.equal(e.official.length, 0, "landed official, but the row kept the other host's entry");
  assert.equal(entryOf("ZZ", "Officialville", "NEC", "2020")?.officialSource?.host, "www.officialvillezz.gov");
  assert.equal(entryOf("ZZ", "Officialville", "NEC", "2023"), undefined);
});
await check("(M3) MUST-PASS: an official read from the SAME host refreshes it, and the old citation goes with the old value", async () => {
  const quote = "Effective January 1, 2024, the City adopts the 2023 National Electrical Code.";
  serve(OV, quote);
  const e = await research("ZZ", "Officialville", [NEC("2023", OV, quote, "2024-01-01")]);
  assert.deepEqual(e.official.map((o) => o.edition), ["NEC 2023"]);
  const row = cp.ownCodeProfileRow(db, "ZZ", "Officialville")!.profile;
  assert.deepEqual(row.adoptedCodes.map((c) => `${c.code} ${c.edition}`), ["NEC 2023"]);
  assert.equal(row.citations.filter((c) => c.kind === "edition_research" && /2020/.test(c.label)).length, 0, "the NEC 2020 citation left with its value");
  serve(OV, `Building Division. ${OV_QUOTE}`); // restore for later reads
});

// ── (L1/L2) per layer, per entry ─────────────────────────────────────────────────────────────────
await check("(L1) MUST-EXCLUDE: the state row's official electrical cite never lifts the AHJ's own seeded electrical entry", async () => {
  // Texas: electrical is the state's minimum that cities may amend. The state's row lands NEC 2026
  // official from the state's own page; a city's own (vendor-cited) NEC 2020 must stay seeded.
  const stUrl = "https://www.tdlr.texas.gov/electricians/code-adoption";
  const stQuote = "The 2026 National Electrical Code is adopted as the state electrical code effective September 1, 2026.";
  serve(stUrl, stQuote);
  const st = await research("TX", "", [NEC("2026", stUrl, stQuote, "2026-09-01")]);
  assert.deepEqual(st.official.map((o) => o.edition), ["NEC 2026"], JSON.stringify(st));
  const cityUrl = "https://www.cityofpecanforktx.com/electrical"; // a city's own .com: not a government host
  const cityQuote = "The City of Pecan Fork has adopted the 2020 National Electrical Code.";
  serve(cityUrl, cityQuote);
  await research("TX", "Pecan Fork", [NEC("2020", cityUrl, cityQuote, "2021-03-01")], ["electrical"]);
  const merged = cp.getCodeProfile(db, { state: "TX", ahj: "Pecan Fork" })!;
  const own = merged.adoptedCodes.filter((c) => !c.inheritedFrom && c.code === "NEC");
  assert.ok(own.length, `the city's own NEC is on the read (setup): ${JSON.stringify(merged.adoptedCodes.map((c) => [c.code, c.edition, c.inheritedFrom]))}`);
  for (const c of own) assert.equal(c.officialSource, undefined, `${c.code} ${c.edition} must not read official`);
  const tiers = policy.policyEditionsFor(merged, "2026-12-03").filter((x) => x.family === "electrical" && x.edition === "2020").map((x) => x.tier);
  assert.ok(tiers.length && tiers.every((t) => t === "seeded"), `city NEC 2020 tiers: ${JSON.stringify(tiers)}`);
});
await check("(L2) MUST-EXCLUDE: an AHJ's official cite never lifts the state's inherited entry of the same family", async () => {
  // Officialville (ZZ) has no state row; build one with a seeded NEC 2017 and read the AHJ's layered
  // profile: the inherited state entry is seeded whatever the AHJ's own row holds.
  const p = cp.getCodeProfile(db, { state: "ZZ", ahj: "Officialville" })!;
  const synthetic = { ...p, adoptedCodes: [...p.adoptedCodes, { ...NEC("2017", "https://codes.example.org/zz", "The 2017 National Electrical Code."), inheritedFrom: "state" as const }] };
  const tiers = policy.policyEditionsFor(synthetic, "2026-12-03").filter((x) => x.edition === "2017").map((x) => x.tier);
  assert.ok(tiers.every((t) => t === "seeded"), `state NEC 2017 tiers: ${JSON.stringify(tiers)}`);
});

// ── (S1) a stored stamp is never trusted ─────────────────────────────────────────────────────────
await check("(S1) MUST-EXCLUDE: an officialSource written into a row's payload is dropped at read (only a citation stamps it)", () => {
  const key = cp.codeProfileKey({ state: "ZZ", ahj: "Forgedville" });
  const payload = { adoptedCodes: [{ ...NEC("2020", "https://www.forgedvillezz.gov/codes", OV_QUOTE, "2021-01-01"), officialSource: { host: "www.forgedvillezz.gov", sourceUrl: "https://www.forgedvillezz.gov/codes", fetchedAt: "2026-12-01T00:00:00.000Z", effectiveDate: true, mandatoryDate: false } }], amendments: [], designCriteria: {}, prescriptive: {}, fireSetbacks: [], citations: [] };
  db.run("INSERT INTO jurisdiction_code_profiles (profile_key, state, ahj, confidence, payload_json, researched_at, verified_at, verified_by, updated_at) VALUES (?, ?, ?, 'seeded', ?, NULL, NULL, NULL, ?)", [key, "ZZ", "Forgedville", JSON.stringify(payload), new Date().toISOString()]);
  assert.equal(entryOf("ZZ", "Forgedville", "NEC", "2020")?.officialSource, undefined);
  assert.equal(busbarFinding("Forgedville")?.severity, "warning");
});
await check("(S2) MUST-EXCLUDE: an edition citation an IMPORT carries is dropped (only the research landing writes one), even one vouching for its own host", () => {
  // Review of #594: the read trusts the own host a citation records, so no save path but the landing
  // may write one. This import's citation claims example.com as its own authority.
  const url = "https://example.com/importville";
  const quote = "The City adopted the 2023 National Electrical Code.";
  cp.saveResearchedCodeProfile(db, blank("ZZ", "Importville", {
    adoptedCodes: [NEC("2023", url, quote)],
    citations: [{ label: "Adopted edition: NEC 2023", kind: "edition_research", field: "adoptedCodes.electrical", sourceUrl: url, quote, at: "2026-12-01T00:00:00.000Z", tier: "official", fetchedAt: "2026-12-01T00:00:00.000Z", authorityHost: "example.com" }],
  }));
  const row = cp.ownCodeProfileRow(db, "ZZ", "Importville")!.profile;
  assert.deepEqual(row.adoptedCodes.map((c) => `${c.code} ${c.edition}`), ["NEC 2023"], "the import itself saved (setup)");
  assert.equal(row.citations.some((c) => c.kind === "edition_research"), false, "the import's edition citation was stored");
  assert.equal(entryOf("ZZ", "Importville", "NEC", "2023")?.officialSource, undefined);
});

finish("edition official landing");
console.log("edition official landing tests passed.");
