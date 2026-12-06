// ONE UTILITY, SEVERAL NAMES (#647). A plan set or bill names the same utility by its retail brand
// ("Pacific Power") or by its company name ("PacifiCorp"); an exact key forked every verified filing
// row, requirement list, stage meaning and KB row by spelling. The spellings that are one utility are
// DATA (backend/data/reference-utility-aliases.json), scoped to the states the group holds in.
//
// MUST-PASS: a filing lookup a person verified under "PacifiCorp" is found for a job whose utility
// reads "Pacific Power" (and the reverse), WITH a seeded row under the job's own spelling present;
// a seeded lookup under one spelling never writes past (or beside) a verified row under the other;
// the stage meanings / with-permit batch / dropped-track readers follow the same row; a verified KB
// row under one spelling beats a seeded row under the other.
// MUST-EXCLUDE: Rocky Mountain Power is not merged (in its own states or anywhere else); "PacifiCorp"
// on a Utah job keeps its own key; a blank or spelled-out state merges nothing; a different utility
// with a similar name ("Pacific Gas and Electric", "Pacific County PUD") is not in the group; no
// cross-state read.
//
// The names are the utilities' own public names (the alias data under test); every person, URL and
// quote below is invented.
//   npx tsx backend/test/utilityAliasKey.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "utility-alias-key-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTO_STAGE_STEPS = "0";
for (const k of ["CLIENT_NOTIFICATIONS", "BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH"]) process.env[k] = "off";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.UTILITY_ALIASES_REFERENCE_PATH;

const { openDatabase } = await import("../src/db");
const UK = await import("../src/utilityKey");
const UFL = await import("../src/utilityFilingLookup");
const KB = await import("../src/knowledgeBase");
const { utilityStageMeanings, recordUtilityStageMeaning, withdrawUtilityStageMeaning } = await import("../src/utilityStageMeanings");
const UR = await import("../src/utilityRequirements");
const { projectsDroppedFor } = await import("../src/nemTrackDrop");

const db = await openDatabase();
let failures = 0;
let passed = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); passed++; console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const BRAND = "Pacific Power";
const COMPANY = "PacifiCorp";
const RMP = "Rocky Mountain Power";
const PERSON = "Avery Example"; // invented
const fact = (name: string, url: string | null) => ({
  value: { name, url }, sourceUrl: "https://utility.example.gov/solar", quote: `Apply online through ${name}.`, origin: "lookup" as const,
});
const program = { value: "net_metering" as const, sourceUrl: "https://utility.example.gov/solar", quote: "Net metering is available.", origin: "lookup" as const };
const save = (state: string, utility: string, name: string, verifiedBy?: string) => UFL.saveUtilityFilingLookup(db, {
  state, utility, filing: fact(name, null), program, lookedUpAt: new Date().toISOString(),
  ...(verifiedBy ? { confidence: "verified" as const } : {}),
}, verifiedBy ? { verifiedBy } : {});
const rowCount = (state: string, utility: string) => (db.get<{ n: number }>("SELECT COUNT(*) AS n FROM utility_filing_lookups WHERE profile_key = ?", [UK.utilityFilingKey(state, utility)])?.n ?? 0);

console.log("utility alias key (#647)");

// ── the data ──────────────────────────────────────────────────────────────────────────────────
await check("the shipped group: brand and company are one utility in OR/WA/CA; Rocky Mountain Power is in no group", () => {
  const groups = UK.utilityAliasGroups();
  const g = groups.find((x) => x.names.includes(BRAND));
  assert.ok(g, "a group holds the brand");
  assert.ok(g!.names.includes(COMPANY));
  assert.deepEqual([...g!.states].sort(), ["CA", "OR", "WA"]);
  for (const x of groups) assert.ok(!x.names.some((n) => /rocky/i.test(n)), `group ${x.id} lists Rocky Mountain Power`);
});

await check("utilityAliasNames: own spelling first, then the group's other spellings, in a group state", () => {
  assert.deepEqual(UK.utilityAliasNames("OR", BRAND).slice(0, 2), [BRAND, COMPANY]);
  assert.equal(UK.utilityAliasNames("wa", "PACIFICORP")[0], "PACIFICORP");
  assert.ok(UK.utilityAliasNames("wa", "PACIFICORP").includes(BRAND));
  assert.ok(UK.utilityAliasNames("OR", "Pacific Power Co.").includes(COMPANY), "a suffix the key strips still matches");
});

await check("MUST-EXCLUDE utilityAliasNames: RMP, a Utah 'PacifiCorp', a blank or spelled-out state, look-alike names", () => {
  assert.deepEqual(UK.utilityAliasNames("UT", RMP), [RMP]);
  assert.deepEqual(UK.utilityAliasNames("OR", RMP), [RMP]);
  assert.deepEqual(UK.utilityAliasNames("UT", COMPANY), [COMPANY]);
  assert.deepEqual(UK.utilityAliasNames("ID", BRAND), [BRAND]);
  assert.deepEqual(UK.utilityAliasNames("", COMPANY), [COMPANY]);
  assert.deepEqual(UK.utilityAliasNames("Oregon", COMPANY), [COMPANY]);
  assert.deepEqual(UK.utilityAliasNames("CA", "Pacific Gas and Electric"), ["Pacific Gas and Electric"]);
  assert.deepEqual(UK.utilityAliasNames("WA", "Pacific County PUD"), ["Pacific County PUD"]);
  assert.deepEqual(UK.utilityAliasNames("OR", "Pacific Power Cooperative Example"), ["Pacific Power Cooperative Example"]);
});

// ── filing lookups (both rows present: the production case) ───────────────────────────────────
// THE LEGACY SPLIT, through the real writer: before #647 the two spellings were two keys. With no
// alias data (the pre-#647 behaviour) a seeded row lands under the job's spelling and a person's
// verified row under the other — exactly the two rows production holds.
const noAliases = path.join(tmp, "no-aliases.json");
fs.writeFileSync(noAliases, JSON.stringify({ groups: [] }));
process.env.UTILITY_ALIASES_REFERENCE_PATH = noAliases;
assert.ok(save("OR", BRAND, "Seeded Guess Portal").saved);
assert.ok(save("OR", COMPANY, "Verified Customer Generation Portal", PERSON).saved);
assert.equal(rowCount("OR", BRAND) + rowCount("OR", COMPANY), 2, "the split fixture holds two rows");
// A person's records made on the SEEDED row (the one that is not the group's lookup row), through the
// real writers, while the two spellings were still two keys.
const STAGE = "Example Stage Awaiting Signatures";
assert.ok(recordUtilityStageMeaning(db, { state: "OR", utility: BRAND }, { stage: STAGE, meaning: "approved", verifiedBy: PERSON }).saved);
assert.ok(UR.recordUtilityApplicationRequirements(db, { state: "OR", utility: BRAND }, {
  verifiedBy: PERSON, requirements: [{ key: "ac_disconnect", whenMissing: "blocker", sourceUrl: "https://utility.example.gov/solar", quote: "An AC disconnect is required." }],
} as never).saved);
delete process.env.UTILITY_ALIASES_REFERENCE_PATH;

await check("MUST-PASS: a lookup verified under 'PacifiCorp' is found for a job reading 'Pacific Power' (seeded own-spelling row present)", () => {
  const got = UFL.getUtilityFilingLookup(db, "OR", BRAND);
  assert.equal(got?.confidence, "verified");
  assert.equal(got?.filing.value?.name, "Verified Customer Generation Portal");
  assert.equal(got?.verifiedBy, PERSON);
  assert.equal(UFL.getUtilityFilingLookup(db, "OR", COMPANY)?.verifiedBy, PERSON, "and under its own spelling");
});

await check("MUST-PASS (reverse): verified under the brand, found under the company name", () => {
  assert.ok(save("WA", BRAND, "Verified WA Portal", PERSON).saved);
  assert.equal(UFL.getUtilityFilingLookup(db, "WA", COMPANY)?.filing.value?.name, "Verified WA Portal");
});

await check("a seeded lookup under one spelling never writes past a verified row under the other, nor starts a row beside it", () => {
  const r = save("WA", COMPANY, "Lookup Under The Other Name");
  assert.equal(r.saved, false);
  assert.match(r.reason, /verified/);
  assert.equal(rowCount("WA", COMPANY), 0, "no second row under the other spelling");
  assert.equal(UFL.getUtilityFilingLookup(db, "WA", COMPANY)?.filing.value?.name, "Verified WA Portal");
});

await check("a seeded lookup lands on the row its group already has (one row per utility, the row keeps its own name)", () => {
  assert.ok(save("CA", BRAND, "First Seeded").saved);
  const r = save("CA", COMPANY, "Second Seeded");
  assert.ok(r.saved);
  assert.equal(rowCount("CA", COMPANY), 0);
  assert.equal(rowCount("CA", BRAND), 1);
  assert.equal(UFL.getUtilityFilingLookup(db, "CA", COMPANY)?.filing.value?.name, "Second Seeded");
  assert.equal(UFL.getUtilityFilingLookup(db, "CA", COMPANY)?.utility, BRAND);
});

await check("a person's records on the other row of a legacy split are still read under BOTH spellings, and edited where they live", () => {
  for (const u of [BRAND, COMPANY]) {
    assert.deepEqual(utilityStageMeanings(db, "OR", u).records.map((r) => r.stage), [STAGE], `stage meaning under ${u}`);
    assert.deepEqual(UR.filingRowRequirements(db, "OR", u).requirements.map((r) => r.key), ["ac_disconnect"], `requirement under ${u}`);
  }
  assert.equal(withdrawUtilityStageMeaning(db, { state: "OR", utility: COMPANY }, STAGE).withdrawn, true);
  assert.deepEqual(utilityStageMeanings(db, "OR", BRAND).records, [], "withdrawn under one spelling, gone under the other");
  assert.ok(recordUtilityStageMeaning(db, { state: "OR", utility: COMPANY }, { stage: STAGE, meaning: "approved", verifiedBy: PERSON }).saved);
  assert.deepEqual(utilityStageMeanings(db, "OR", BRAND).records.map((r) => r.stage), [STAGE]);
});

await check("readers keyed on the row follow it: stage meanings and the with-permit batch", () => {
  assert.equal(utilityStageMeanings(db, "OR", BRAND).rowExists, true);
  const verified = UFL.verifiedFilingKeys(db);
  db.run("UPDATE utility_filing_lookups SET payload_json = ? WHERE profile_key = ?", [JSON.stringify({
    state: "OR", utility: COMPANY, lookedUpAt: new Date().toISOString(), program,
    filing: { value: { name: "City building permit application", url: null, method: "with_ahj_permit" }, sourceUrl: "https://utility.example.gov/solar", quote: "Apply with the city building permit.", origin: "operator" },
  }), UK.utilityFilingKey("OR", COMPANY)]);
  const after = UFL.verifiedFilingKeys(db);
  assert.equal(verified.get(UK.utilityFilingKey("OR", COMPANY)), false);
  assert.equal(UFL.filedWithPermitFromKeys(after, "OR", BRAND), true, "the brand-named job follows the verified company-named row");
  assert.equal(UFL.nemFiledWithPermit(db, { state: "OR", utility: BRAND })?.verifiedBy, PERSON, "the per-job reader agrees with the batch");
  assert.equal(UFL.filedWithPermitFromKeys(after, "UT", RMP), false);
  assert.equal(UFL.filedWithPermitFromKeys(after, "OR", RMP), false);
});

await check("MUST-EXCLUDE: Rocky Mountain Power and a Utah 'PacifiCorp' never read the Oregon / each other's rows", () => {
  assert.ok(save("UT", COMPANY, "Utah Company-Named Row", PERSON).saved);
  assert.equal(UFL.getUtilityFilingLookup(db, "UT", RMP), null, "RMP is not merged with PacifiCorp's Utah row");
  assert.equal(UFL.getUtilityFilingLookup(db, "OR", RMP), null, "RMP in Oregon reads nothing of the Oregon group");
  assert.equal(UFL.getUtilityFilingLookup(db, "UT", BRAND), null, "the brand in Utah is not the group (no group state)");
  assert.equal(UFL.getUtilityFilingLookup(db, "ID", COMPANY), null, "no cross-state read");
  assert.equal(UFL.getUtilityFilingLookup(db, "", BRAND), null, "a blank state merges nothing");
  assert.equal(UFL.getUtilityFilingLookup(db, "OR", "Pacific Gas and Electric"), null);
});

await check("dropped-track jobs: withdrawing the record finds the jobs stamped under either spelling, not RMP's", () => {
  const ins = (id: string, state: string, utility: string) => db.run(
    // The stamps are this reader's input (settleNemTrackDrop writes them from a storage record).
    `INSERT INTO projects (id, project_address, city, state, utility, status, parser_json, created_at, updated_at, nem_track_exemption_json)
       VALUES (?, '1 Example Way', 'Exampleton', ?, ?, 'intake', '{}', ?, ?, ?)`,
    [id, state, utility, new Date().toISOString(), new Date().toISOString(), JSON.stringify({ drop: { utility, reason: "storage only" } })],
  );
  try {
    ins("alias-a", "OR", BRAND); ins("alias-b", "OR", COMPANY); ins("alias-c", "UT", RMP);
  } catch (e) { throw new Error(`fixture insert: ${(e as Error).message}`); }
  assert.deepEqual(projectsDroppedFor(db, "OR", COMPANY).sort(), ["alias-a", "alias-b"]);
  assert.deepEqual(projectsDroppedFor(db, "UT", COMPANY), []);
});

// ── knowledge (permit_utility_knowledge) ─────────────────────────────────────────────────────
await check("MUST-PASS KB: a verified utility row under one spelling beats a seeded row under the job's own spelling", () => {
  assert.equal(KB.importSeededUtilityKnowledge(db, { state: "OR", utility: BRAND, portalName: "Seeded Name", sourceLabel: "invented sheet" }), "imported");
  KB.saveVerifiedUtilityProfile(db, { state: "OR", utility: COMPANY, portalName: "Verified Name", verifiedBy: PERSON });
  const hit = KB.findKnowledgeForLearn(db, { state: "OR", utility: BRAND }).utility;
  assert.ok(hit && KB.isVerifiedKnowledge(hit), `expected the verified row, got ${hit?.utility} (${hit?.verifiedAt ?? "unverified"})`);
  assert.equal(hit?.portalName, "Verified Name");
  assert.equal(KB.utilityKnowledgeRow(db, "OR", BRAND)?.portal_name, "Verified Name");
});

await check("MUST-EXCLUDE KB: RMP keeps its own row in Utah; no group state reads only its own key", () => {
  assert.equal(KB.importSeededUtilityKnowledge(db, { state: "UT", utility: RMP, portalName: "RMP Seeded", sourceLabel: "invented sheet" }), "imported");
  KB.saveVerifiedUtilityProfile(db, { state: "UT", utility: COMPANY, portalName: "UT Company Verified", verifiedBy: PERSON });
  assert.equal(KB.utilityKnowledgeRow(db, "UT", RMP)?.portal_name, "RMP Seeded");
  assert.equal(KB.findKnowledgeForLearn(db, { state: "UT", utility: RMP }).utility?.portalName, "RMP Seeded");
  assert.equal(KB.utilityKnowledgeRow(db, "OR", RMP), null);
});

await check("MUST-PASS KB channel: the NEM track's portal comes from the verified row under the other spelling (rule 5 still judges it)", () => {
  // CA: the lookup row is seeded with no URL, so the track consults the utility's own KB row.
  const tenant = "https://pacificorpnetmetering.powerclerk.com/MvcAccount/Login";
  process.env.UTILITY_ALIASES_REFERENCE_PATH = noAliases;
  KB.importSeededUtilityKnowledge(db, { state: "CA", utility: BRAND, portalName: "Seeded CA Door", portalUrl: "https://pacificorpnetmetering.powerclerk.com/", sourceLabel: "invented sheet" });
  KB.saveVerifiedUtilityProfile(db, { state: "CA", utility: COMPANY, portalName: "Verified CA Door", portalUrl: tenant, verifiedBy: PERSON });
  delete process.env.UTILITY_ALIASES_REFERENCE_PATH;
  const p = UFL.utilityTrackPresentation(db, { state: "CA", utility: BRAND });
  assert.equal(p.basis, "verified", p.channel);
  assert.equal(p.portalUrl, tenant);
  const other = UFL.utilityTrackPresentation(db, { state: "ID", utility: COMPANY });
  assert.notEqual(other.basis, "verified", "an Idaho job reads nothing of the California rows");
});

// BASE BEHAVIOUR, REPORTED (not changed here): the KB's fuzzy step and the recipe alias fallback ask
// utilityIdentity.sameUtilityEntity, whose one identity includes Rocky Mountain Power.
{
  const orRmp = KB.findKnowledgeForLearn(db, { state: "OR", utility: RMP }).utility;
  KB.saveVerifiedUtilityProfile(db, { state: "WY", utility: COMPANY, portalName: "WY Company Verified", verifiedBy: PERSON });
  const wyRmp = KB.findKnowledgeForLearn(db, { state: "WY", utility: RMP }).utility;
  console.log(`  info - KB fuzzy step (base): RMP/OR -> ${orRmp ? `${orRmp.utility}/${orRmp.state}` : "none"}; RMP/WY with no own row -> ${wyRmp ? `${wyRmp.utility}/${wyRmp.state}` : "none"}`);
}

console.log(`\n${passed}/${passed + failures} passed`);
if (failures) {
  console.error(`utilityAliasKey: ${failures} FAILED`);
  process.exit(1);
}
console.log("utilityAliasKey: all passed");
process.exit(0);
