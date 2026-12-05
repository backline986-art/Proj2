// WHERE THE DISCONNECTS SIT, THE UTILITY'S DISCONNECT AND PLACARD WORDS, AND EVERY SOURCE AT THE SITE
// (#491, #492). Every case runs through the reviewer report builder AND the live check policy, so the
// severity asserted is the one the gate shows.
//
// Must pass: the issue's examples (the caption names the main panel while the site plan puts the tap at
// an outside disconnect; two generation meter/disconnect sets behind one billing meter; a generator with
// no transfer means), the one-line's disconnect missing from a site plan that labels equipment, the
// utility's own disconnect words and placard wording (from its record's quote) missing from the sheets.
// Must exclude: a load-side job, one tap point on every sheet, a first system, an existing system
// combined behind one disconnect, a site plan that locates the disconnect, an image-only site plan, a
// cover-sheet index, a sheet that states the utility's words, a utility quote that asks for no word, a
// directory that lists every source, a gateway's "generator input". Synthetic sheets only.
//   npx tsx backend/test/disconnectSiting.test.ts
import "./_isolate"; // FIRST
import { REPO } from "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "disconnect-siting-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.MOCK_PORTAL = "1";
delete process.env.ANTHROPIC_API_KEY;

const { buildReviewerReport } = await import("../src/reviewerEngine");
const UR = await import("../src/utilityRequirements");
const { utilityRequirementReadsOf } = await import("../src/utilityRequirementsResearch");
const policyLive = await import("../src/checkPolicy");
const { disconnectAttributesAsked } = await import("../src/disconnectSiting");
const { resolvePolicyRow, loadPolicyTable } = policyLive;
import type { ProjectRecord, ReviewerFinding, UtilityApplicationRequirement, UtilityRequirementList } from "../../shared/src/types";

let failures = 0;
let passed = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); passed++; console.log(`  ok   - ${label}`); }
  catch (e) { failures++; console.log(`  FAIL - ${label}\n         ${(e as Error).message}`); }
};

const PAGE = "https://www.example-electric.example/interconnection";
function rule(raw: Record<string, unknown>, tier: "seeded" | "official" | "verified" = "official"): UtilityApplicationRequirement {
  const item = UR.sanitizeRequirement({ sourceName: "Example Electric interconnection page", sourceUrl: PAGE, whenMissing: "warning", ...raw }, tier);
  assert.ok(item, `sanitized ${JSON.stringify(raw)}`);
  return item!;
}
const list = (...requirements: UtilityApplicationRequirement[]): UtilityRequirementList => ({ displayName: "Example Electric", requirements });

let n = 0;
/** A job whose plan set is these pages (one line per page, as pdf.js gives it). */
function job(pages: string[], over: Partial<ProjectRecord> = {}, snap: Record<string, unknown> = {}): ProjectRecord {
  n++;
  return {
    id: `disc-siting-${n}`, clientId: "client-x", homeownerName: "Synthetic Owner", projectAddress: "12 Example Ave",
    city: "Testville", state: "NV", zip: "89000", ahj: "City of Testville", utility: "Example Electric",
    accountNumber: "5550001234", meterNumber: "M123456", systemSizeDcKw: 8, systemSizeAcKw: 7.6,
    interconnectionMethod: "Load-side breaker", status: "pending",
    parserSnapshot: { moduleQty: "20", moduleWattage: "400", planSetExtractedText: pages.join("\n"), ...snap },
    ...over,
  } as unknown as ProjectRecord;
}
/** The gate's findings after the live check policy, as the gate shows them. */
function gate(p: ProjectRecord, l: UtilityRequirementList | null = list()): ReviewerFinding[] {
  const findings = buildReviewerReport(p, { utilityRequirements: l }).findings;
  policyLive.applyPolicyLive(findings, { profileKey: "", editions: [], judgingDay: "2026-12-05" });
  return findings;
}
const pick = (fs_: ReviewerFinding[], id: string): ReviewerFinding | undefined => fs_.find((f) => f.id === id);

// ── Sheets (synthetic) ──────────────────────────────────────────────────────────────────────────
// A cover sheet: its index names every title, and its notes name the meter (so only the index rule keeps
// it from reading as a labelled site plan with no disconnect).
const COVER = "SHEET: PV-0 COVER SHEET SHEET INDEX: PV-1 SITE PLAN PV-2 ROOF PLAN PV-3 THREE LINE DIAGRAM PV-4 LABELS PV-5 ATTACHMENT DETAIL. GENERAL NOTES: VERIFY UTILITY METER LOCATION.";
const SITE_LABELLED_WITH_DISCO = "SHEET: PV-1 SITE PLAN (E) UTILITY METER ON NORTH WALL. (E) MAIN SERVICE PANEL. (N) PV AC DISCONNECT WITHIN 5 FT OF METER. PROPERTY LINE. DRIVEWAY.";
const SITE_LABELLED_NO_DISCO = "SHEET: PV-1 SITE PLAN (E) UTILITY METER ON NORTH WALL. (E) MAIN SERVICE PANEL. (N) ROOF ARRAY 20 MODULES. PROPERTY LINE. DRIVEWAY.";
const SITE_IMAGE_ONLY = "SHEET: PV-1 SITE PLAN SCALE 1/16 = 1'-0\"";
const ONE_LINE_LOAD = "SHEET: PV-3 THREE LINE DIAGRAM (N) 40A PV BREAKER IN (E) MAIN SERVICE PANEL. (N) 60A NON-FUSED AC DISCONNECT. (E) UTILITY METER.";

// #491's made-up example: the caption says the main panel, the site plan the outside disconnect.
const ONE_LINE_TAP_PANEL = "SHEET: PV-3 THREE LINE DIAGRAM SUPPLY-SIDE CONNECTION AT MAIN PANEL. (N) 60A FUSED AC DISCONNECT. (E) UTILITY METER.";
const SITE_TAP_DISCO = "SHEET: PV-1 SITE PLAN (E) UTILITY METER ON NORTH WALL. (E) MAIN SERVICE PANEL (INSIDE GARAGE). LINE SIDE TAP AT (E) EXTERIOR SERVICE DISCONNECT. (N) PV AC DISCONNECT WITHIN 5 FT OF METER.";
// Both disconnects drawn and labelled side by side, the tap at one place on every sheet.
const ONE_LINE_TAP_DISCO = "SHEET: PV-3 THREE LINE DIAGRAM LINE SIDE TAP AT (E) MAIN SERVICE DISCONNECT. (N) 60A FUSED AC DISCONNECT. (E) UTILITY METER.";
const SITE_SIDE_BY_SIDE = "SHEET: PV-1 SITE PLAN (E) UTILITY METER ON NORTH WALL. LINE SIDE TAP AT (E) MAIN SERVICE DISCONNECT. (N) PV AC DISCONNECT NEXT TO (E) SERVICE DISCONNECT. (E) MAIN SERVICE PANEL (INSIDE GARAGE).";

// #492's made-up example: an existing and a new generation meter and disconnect, one billing meter.
const ONE_LINE_TWO_PATHS = "SHEET: PV-3 THREE LINE DIAGRAM (E) PV SYSTEM 5 KW. (E) PRODUCTION METER A. (E) PV AC DISCONNECT. (N) PRODUCTION METER B. (N) PV AC DISCONNECT. (E) BILLING METER.";
const ONE_LINE_FIRST_SYSTEM = "SHEET: PV-3 THREE LINE DIAGRAM (N) PRODUCTION METER. (N) PV AC DISCONNECT. (E) UTILITY METER.";
// Combined: both disconnects stay, and the sheet says the new one isolates all generation.
const ONE_LINE_COMBINED = "SHEET: PV-3 THREE LINE DIAGRAM (E) PV SYSTEM 5 KW. (E) PV AC DISCONNECT. (N) PV AC DISCONNECT ISOLATES ALL GENERATION. (N) PRODUCTION METER.";
// The existing disconnect goes away: one path remains.
const ONE_LINE_REMOVED = "SHEET: PV-3 THREE LINE DIAGRAM (E) PV SYSTEM 5 KW. (E) PV AC DISCONNECT TO BE REMOVED. (N) PV AC DISCONNECT. (N) PRODUCTION METER.";

const GEN_NO_TRANSFER = "SHEET: PV-3 THREE LINE DIAGRAM (N) 60A NON-FUSED AC DISCONNECT. (E) 22 KW STANDBY GENERATOR. (E) UTILITY METER.";
const GEN_WITH_TRANSFER = "SHEET: PV-3 THREE LINE DIAGRAM (N) 60A NON-FUSED AC DISCONNECT. (E) 22 KW STANDBY GENERATOR. (E) 200A AUTOMATIC TRANSFER SWITCH. (E) UTILITY METER.";
const GATEWAY_ONLY = "SHEET: PV-3 THREE LINE DIAGRAM (N) 60A NON-FUSED AC DISCONNECT. (N) SYSTEM CONTROLLER WITH BACKUP GENERATOR INPUT. (E) UTILITY METER.";
const DIRECTORY_PV_ONLY = "SHEET: PV-4 LABELS CAUTION: POWER TO THIS BUILDING IS ALSO SUPPLIED FROM THE FOLLOWING SOURCES WITH DISCONNECTS LOCATED AS SHOWN: UTILITY GRID, PV SYSTEM.";
const DIRECTORY_ALL = "SHEET: PV-4 LABELS CAUTION: POWER TO THIS BUILDING IS ALSO SUPPLIED FROM THE FOLLOWING SOURCES WITH DISCONNECTS LOCATED AS SHOWN: UTILITY GRID, PV SYSTEM, STANDBY GENERATOR.";

const supply = { interconnectionMethod: "Supply-side (line side) tap" };
const VISIBLE_RULE = "The customer must install a visible, lockable, manual disconnect switch between the inverter and the meter.";
const PLAIN_RULE = "The utility also requires an AC disconnect switch on the customer's side of the meter.";
const PLACARD_RULE = "An engraved label on the AC disconnect switch stating \"MANUAL DISCONNECT FOR PARALLEL GENERATION\" is required.";

console.log("\n#491 where the tap is made");
check("MUST PASS: caption 'at main panel' vs site plan 'tap at the outside disconnect' (panel inside) WARNS, naming both", () => {
  const f = pick(gate(job([ONE_LINE_TAP_PANEL, SITE_TAP_DISCO], supply)), "reviewer.plan.tap-location-conflict");
  assert.equal(f?.severity, "warning", JSON.stringify(f?.policy));
  assert.match(f!.message, /main service panel/);
  assert.match(f!.message, /service disconnect/);
  assert.match(f!.message, /inside/);
  assert.match(f!.message, /outside/);
});
check("MUST EXCLUDE: a load-side breaker job raises nothing", () => {
  assert.equal(pick(gate(job([ONE_LINE_LOAD, SITE_LABELLED_WITH_DISCO])), "reviewer.plan.tap-location-conflict"), undefined);
});
check("MUST EXCLUDE: both disconnects drawn side by side, the tap at one place on every sheet, raises nothing", () => {
  const fs_ = gate(job([ONE_LINE_TAP_DISCO, SITE_SIDE_BY_SIDE], supply));
  assert.equal(pick(fs_, "reviewer.plan.tap-location-conflict"), undefined);
  assert.equal(pick(fs_, "reviewer.plan.disconnect-not-on-site-plan"), undefined);
});

console.log("\n#491 the one-line's disconnect on the site plan");
check("MUST PASS: a site plan that labels the meter and panel but no disconnect WARNS", () => {
  const f = pick(gate(job([ONE_LINE_LOAD, SITE_LABELLED_NO_DISCO])), "reviewer.plan.disconnect-not-on-site-plan");
  assert.equal(f?.severity, "warning", JSON.stringify(f?.policy));
  assert.match(f!.message, /NON-FUSED AC DISCONNECT/);
});
check("MUST EXCLUDE: a site plan that locates the disconnect; an image-only site plan; a cover sheet's index", () => {
  assert.equal(pick(gate(job([ONE_LINE_LOAD, SITE_LABELLED_WITH_DISCO])), "reviewer.plan.disconnect-not-on-site-plan"), undefined);
  assert.equal(pick(gate(job([ONE_LINE_LOAD, SITE_IMAGE_ONLY])), "reviewer.plan.disconnect-not-on-site-plan"), undefined, "unread is never 'not shown'");
  assert.equal(pick(gate(job([COVER, ONE_LINE_LOAD])), "reviewer.plan.disconnect-not-on-site-plan"), undefined, "an index names titles, it is not the site plan");
});

console.log("\n#491 the utility's own disconnect words, from its record");
check("MUST PASS: the utility's quote asks for visible, lockable, manual; the sheets say none -> WARNS listing them, citing the quote", () => {
  const f = pick(gate(job([ONE_LINE_LOAD, SITE_LABELLED_WITH_DISCO]), list(rule({ key: "ac_disconnect", quote: VISIBLE_RULE }))), "reviewer.utility.disconnect-attributes-not-shown");
  assert.equal(f?.severity, "warning", JSON.stringify(f?.policy));
  assert.match(f!.message, /visible open \(blade\), lockable, manual/);
  assert.match(f!.codeReferences[0]?.note ?? "", /visible, lockable, manual/);
});
check("MUST EXCLUDE: sheets that state the words; a quote that asks for no word; no record on file", () => {
  const stated = "SHEET: PV-3 THREE LINE DIAGRAM (N) 60A VISIBLE, LOCKABLE, MANUAL KNIFE BLADE AC DISCONNECT. (E) UTILITY METER.";
  assert.equal(pick(gate(job([stated, SITE_LABELLED_WITH_DISCO]), list(rule({ key: "ac_disconnect", quote: VISIBLE_RULE }))), "reviewer.utility.disconnect-attributes-not-shown"), undefined);
  assert.equal(pick(gate(job([ONE_LINE_LOAD, SITE_LABELLED_WITH_DISCO]), list(rule({ key: "ac_disconnect", quote: PLAIN_RULE }))), "reviewer.utility.disconnect-attributes-not-shown"), undefined);
  assert.equal(pick(gate(job([ONE_LINE_LOAD, SITE_LABELLED_WITH_DISCO]), null), "reviewer.utility.disconnect-attributes-not-shown"), undefined);
});
check("MUST EXCLUDE: a document named 'Manual', 'visible from the meter', and 'accessible' said of the meter ask nothing of the disconnect", () => {
  const noWords = "See the Interconnection Manual for the disconnect switch requirements; the disconnect must be visible from the meter. The meter must be accessible at all times.";
  assert.deepEqual(disconnectAttributesAsked([rule({ key: "ac_disconnect", quote: noWords })]).attributes, []);
  assert.equal(pick(gate(job([ONE_LINE_LOAD, SITE_LABELLED_WITH_DISCO]), list(rule({ key: "ac_disconnect", quote: noWords }))), "reviewer.utility.disconnect-attributes-not-shown"), undefined);
});
check("what the shipped utility records ask today (printed for the PR)", () => {
  const seeds = JSON.parse(fs.readFileSync(path.join(REPO, "backend/data/reference-utility-application-requirements.json"), "utf8")) as { records: Array<{ displayName: string; requirements: Array<Record<string, unknown>> }> };
  for (const r of seeds.records) {
    const items = r.requirements.map((x) => UR.sanitizeRequirement(x, "seeded")).filter(Boolean) as UtilityApplicationRequirement[];
    const asked = disconnectAttributesAsked(items).attributes;
    if (asked.length) console.log(`         shipped record ${r.displayName}: ${asked.join(", ")}`);
  }
});

console.log("\n#491 the utility's placard wording (placard_wording, data)");
check("the kind is kept only when its sentence names a placard and quotes the wording; the lookup keeps it with no number", () => {
  assert.deepEqual(UR.placardWordingsOf(PLACARD_RULE), ["MANUAL DISCONNECT FOR PARALLEL GENERATION"]);
  assert.ok(UR.QUOTE_NAMES_REQUIREMENT.placard_wording(PLACARD_RULE));
  assert.ok(!UR.QUOTE_NAMES_REQUIREMENT.placard_wording("An engraved label is required on the AC disconnect."), "no quoted wording");
  const { reads } = utilityRequirementReadsOf([{ key: "placard_wording", sourceUrl: PAGE, quote: PLACARD_RULE }], [PAGE], true);
  assert.deepEqual(reads.map((r) => r.key), ["placard_wording"]);
});
// The racking sheet's ALUMINUM rail and STAINLESS hardware are not placard materials.
const RACKING = "SHEET: PV-5 ATTACHMENT DETAIL ALUMINUM RAIL. STAINLESS STEEL HARDWARE. METAL FLASHING.";
check("MUST PASS: the wording and the engraved material missing from a readable label sheet WARNS, naming both (racking metals do not count)", () => {
  const f = pick(gate(job([ONE_LINE_LOAD, SITE_LABELLED_WITH_DISCO, DIRECTORY_PV_ONLY, RACKING]), list(rule({ key: "placard_wording", quote: PLACARD_RULE }))), "reviewer.utility.placard-wording-missing");
  assert.equal(f?.severity, "warning", JSON.stringify(f?.policy));
  assert.match(f!.message, /"MANUAL DISCONNECT FOR PARALLEL GENERATION"/);
  assert.match(f!.message, /no sheet says the placards are engraved/);
});
check("UNREAD IS NOT ABSENT: no label sheet with readable text -> a note that the wording could not be checked, never 'missing'", () => {
  const f = pick(gate(job([ONE_LINE_LOAD, SITE_LABELLED_WITH_DISCO, RACKING]), list(rule({ key: "placard_wording", quote: PLACARD_RULE }))), "reviewer.utility.placard-wording-missing");
  assert.equal(f?.severity, "callout");
  assert.match(f!.message, /could not be read/);
  assert.doesNotMatch(f!.message, /no sheet carries/);
});
check("MUST EXCLUDE: a label sheet carrying the wording (split by punctuation) and an engraved note; a package with no words", () => {
  const labels = "SHEET: PV-4 LABELS WARNING: ENGRAVED PHENOLIC PLACARD AT AC DISCONNECT: MANUAL DISCONNECT FOR / PARALLEL - GENERATION.";
  assert.equal(pick(gate(job([ONE_LINE_LOAD, labels, RACKING]), list(rule({ key: "placard_wording", quote: PLACARD_RULE }))), "reviewer.utility.placard-wording-missing"), undefined);
  assert.equal(pick(gate(job([]), list(rule({ key: "placard_wording", quote: PLACARD_RULE }))), "reviewer.utility.placard-wording-missing")?.severity ?? "callout", "callout", "an empty package never warns");
});

console.log("\n#492 more than one generation path");
check("MUST PASS: existing and new generation meter/disconnect sets behind one billing meter WARN, saying the utility's rule is not on file", () => {
  const f = pick(gate(job([ONE_LINE_TWO_PATHS])), "reviewer.plan.multiple-generation-paths");
  assert.equal(f?.severity, "warning", JSON.stringify(f?.policy));
  assert.match(f!.message, /existing generation meter/);
  assert.match(f!.message, /existing generation disconnect/);
  assert.match(f!.message, /No rule from Example Electric on one disconnect for all generation is on file/);
});
check("MUST PASS: with the utility's rule on file, the finding quotes it", () => {
  const isolate = rule({ key: "ac_disconnect", quote: "One AC disconnect switch must isolate all generation on the premises." });
  const f = pick(gate(job([ONE_LINE_TWO_PATHS]), list(isolate)), "reviewer.plan.multiple-generation-paths");
  assert.match(f?.message ?? "", /rule on file: "One AC disconnect switch must isolate all generation/);
});
check("MUST EXCLUDE: a first system with one generation meter; an existing system combined behind one disconnect", () => {
  assert.equal(pick(gate(job([ONE_LINE_FIRST_SYSTEM])), "reviewer.plan.multiple-generation-paths"), undefined);
  assert.equal(pick(gate(job([ONE_LINE_COMBINED])), "reviewer.plan.multiple-generation-paths"), undefined, "stated as one disconnect for all");
  assert.equal(pick(gate(job([ONE_LINE_REMOVED])), "reviewer.plan.multiple-generation-paths"), undefined, "the existing disconnect is removed");
});

console.log("\n#492 a generator at the site, and the directory");
check("MUST PASS: a generator with no transfer means WARNS; the PV-only directory gets a note to list it", () => {
  const fs_ = gate(job([GEN_NO_TRANSFER, DIRECTORY_PV_ONLY]));
  assert.equal(pick(fs_, "reviewer.plan.generator-not-isolated")?.severity, "warning");
  const d = pick(fs_, "reviewer.plan.directory-source-missing");
  assert.equal(d?.severity, "callout");
  assert.match(d!.message, /generator/);
});
check("MUST EXCLUDE: a transfer switch drawn; a directory listing every source (no section number printed); a gateway's 'generator input'", () => {
  const fs_ = gate(job([GEN_WITH_TRANSFER, DIRECTORY_ALL]));
  assert.equal(pick(fs_, "reviewer.plan.generator-not-isolated"), undefined);
  assert.equal(pick(fs_, "reviewer.plan.directory-source-missing"), undefined);
  const g = gate(job([GATEWAY_ONLY, DIRECTORY_PV_ONLY]));
  assert.equal(pick(g, "reviewer.plan.generator-not-isolated"), undefined);
  assert.equal(pick(g, "reviewer.plan.directory-source-missing"), undefined);
});
check("MUST EXCLUDE: utility wording that calls the PV system the generator ('(N) GENERATOR DISCONNECT', 'GENERATOR METER')", () => {
  const pvAsGenerator = "SHEET: PV-3 THREE LINE DIAGRAM (N) GENERATOR DISCONNECT. (N) GENERATOR METER. (E) UTILITY METER.";
  assert.equal(pick(gate(job([pvAsGenerator])), "reviewer.plan.generator-not-isolated"), undefined);
});

console.log("\n#491 where the supply-side disconnect sits");
check("MUST PASS: a supply-side disconnect with no grouping or distance stated -> a NOTE saying the utility's rule is unknown, or naming it", () => {
  const onlyTap = "SHEET: PV-3 THREE LINE DIAGRAM LINE SIDE TAP AT (E) MAIN SERVICE DISCONNECT. (N) 60A FUSED AC DISCONNECT. (E) UTILITY METER.";
  const f = pick(gate(job([onlyTap], supply)), "reviewer.plan.supply-side-disconnect-grouping-unstated");
  assert.equal(f?.severity, "callout");
  assert.match(f!.message, /distance rule for the disconnect is not on file, so it is unknown/);
  const dist = rule({ key: "disconnect_distance_ft", limit: 10, quote: "The AC disconnect must be located within 10 feet of the meter." });
  assert.match(pick(gate(job([onlyTap], supply), list(dist)), "reviewer.plan.supply-side-disconnect-grouping-unstated")?.message ?? "", /rule on file: within 10 ft/);
});
check("MUST EXCLUDE: disconnects drawn side by side ('NEXT TO'), a stated distance, a load-side job", () => {
  assert.equal(pick(gate(job([ONE_LINE_TAP_DISCO, SITE_SIDE_BY_SIDE], supply)), "reviewer.plan.supply-side-disconnect-grouping-unstated"), undefined);
  assert.equal(pick(gate(job([ONE_LINE_TAP_PANEL, SITE_TAP_DISCO], supply)), "reviewer.plan.supply-side-disconnect-grouping-unstated"), undefined);
  assert.equal(pick(gate(job([ONE_LINE_LOAD, SITE_LABELLED_NO_DISCO])), "reviewer.plan.supply-side-disconnect-grouping-unstated"), undefined);
});

console.log("\nthe check policy");
check("every new id has a row, and none can hold", () => {
  const table = loadPolicyTable();
  for (const id of ["reviewer.plan.tap-location-conflict", "reviewer.plan.disconnect-not-on-site-plan", "reviewer.plan.multiple-generation-paths",
    "reviewer.plan.generator-not-isolated", "reviewer.plan.directory-source-missing", "reviewer.plan.supply-side-disconnect-grouping-unstated", "reviewer.utility.disconnect-attributes-not-shown", "reviewer.utility.placard-wording-missing"]) {
    const row = resolvePolicyRow(id, table);
    assert.ok(row, `row for ${id}`);
    assert.notEqual(row!.defaultSeverity, "hold", id);
  }
});

console.log(`\n${passed} passed, ${failures} failed`);
if (failures) process.exit(1);
