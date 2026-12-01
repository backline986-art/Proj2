// THE 2026 NEC ROW (issue #334).
//
// A jurisdiction on the 2026 NEC used to fall out of the edition table (necEditionRequirements(2026)
// was null), so rapid shutdown, labels and the 705 interconnection sections were checked for
// presence only. The 2026 row fills a cell only from the edition's own text or a cited summary of
// it, and leaves every other cell null (generic citation). Each cell pinned below quotes its source:
//
//   [P]  NFPA, TIA 26-2 to NFPA 70, 2026 Edition (TIA Log #1835), issued 2025-08-20, "approved for
//        incorporation into the document prior to printing" — the printed edition's own text:
//        "(C) Initiation Devices. Where circuits identified in 690.12(A) are required to meet the
//        requirements in 690.12(B), initiation devices ... shall be provided to initiate the rapid
//        shutdown function." / "(b) For one- and two-family dwellings, initiation devices, where
//        required, shall be located at an outdoor location."
//   [S1] SurgePV, "NEC 2026 Rapid Shutdown Requirements for Solar: What Changed" (2026-05-05):
//        "conductors outside the 1-foot array boundary must drop to 30V or less within 30 seconds";
//        inside, "80V or less or use a listed PV hazard control system"; "NEC 2026 retains this
//        location" (the 690.12(D) placard).
//   [S2] 2026 code language for 690.13 as reproduced by an electrical CE provider: "(C) Marking.
//        Each PV system disconnecting means shall be permanently marked "PV SYSTEM DISCONNECT" or
//        equivalent."
//   [S3] Mayfield Renewables, "2026 NEC Updates for Solar and Energy Storage Systems" (2026-01-26):
//        "section 705.11 Source Connections to a Service".
//   [S4] SparkShift, "NEC 2026 Solar and Battery Changes": "The 120% busbar rule in 705.12(B)
//        carries over."
// [S*] cells rest on secondary sources, so they are listed in `unconfirmed`.
//
// Every fixture is SYNTHETIC (state "ZZ" / "YY", City of Testville). No database, no LLM, no network.
//
// Run: npx tsx backend/test/necEdition2026.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CodeEdition, JurisdictionCodeProfile, NecEditionYear, ProjectRecord, ReviewerFinding } from "../../shared/src/types";
import { buildCodeContext } from "../src/codeProfiles";
import { evaluateDesignCodeFindings } from "../src/codeReviewRules";
import { adoptedNecEdition, NEC_EDITION_REQUIREMENTS, necEditionRequirements } from "../src/necEditions";

const NEC_EDITIONS_SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "necEditions.ts");

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const AHJ = "City of Testville";
// Two synthetic states on the 2026 NEC: one records the NEC directly, the other its own state
// electrical code based on the 2026 NEC (the shape a state specialty code takes on a profile).
const DIRECT: { state: string; codes: CodeEdition[] } = { state: "ZZ", codes: [{ code: "NEC", edition: "2026", title: "National Electrical Code" }] };
const STATE_CODE: { state: string; codes: CodeEdition[] } = {
  state: "YY", codes: [{ code: "YYEC", edition: "2026", basedOn: "2026 NEC", title: "Synthetic State Electrical Specialty Code" }],
};
const JURISDICTIONS = [{ name: "NEC 2026 recorded directly", ...DIRECT }, { name: "state code basedOn \"2026 NEC\"", ...STATE_CODE }];

const plan = (state: string, interconnectionMethod: string): ProjectRecord => ({
  id: "nec-2026-plan", state, ahj: AHJ, utility: "Test Power", homeownerName: "Test Owner", projectAddress: "1 Test St",
  interconnectionMethod, parserSnapshot: { mounting: "Roof mount", invModel: "Test 7600 string inverter" },
} as unknown as ProjectRecord);
const profile = (state: string, adoptedCodes: CodeEdition[]): JurisdictionCodeProfile => ({
  key: `${state.toLowerCase()}|${AHJ.toLowerCase()}|unknown`, state, ahj: AHJ, confidence: "verified",
  adoptedCodes, amendments: [], designCriteria: {}, prescriptive: {}, fireSetbacks: [], citations: [], updatedAt: "",
  researchedAt: "2026-11-01T00:00:00.000Z",
});
const run = (j: { state: string; codes: CodeEdition[] }, text: string, interconnectionMethod = "Supply-side tap"): ReviewerFinding[] => {
  const base = plan(j.state, interconnectionMethod);
  const project = { ...base, parserSnapshot: { ...(base.parserSnapshot || {}), planSetExtractedText: text } } as ProjectRecord;
  return evaluateDesignCodeFindings(project, null, buildCodeContext(j.state, AHJ, profile(j.state, j.codes)), [], [{ label: "Plan set", text }]);
};
const get = (fs: ReviewerFinding[], id: string): ReviewerFinding | undefined => fs.find((f) => f.id === id);
const sections = (f: ReviewerFinding | undefined): string[] => (f?.codeReferences ?? []).map((r) => r.section);
const codes = (f: ReviewerFinding | undefined): string[] => (f?.codeReferences ?? []).map((r) => r.code);

// A plan that mentions rapid shutdown and has a label schedule, but nothing edition-specific.
const GENERIC = "E-1 ONE-LINE DIAGRAM. RAPID SHUTDOWN PER NEC 690.12. LABEL SCHEDULE: SERVICE EQUIPMENT DIRECTORY. ROOF PLAN: 36 IN FIRE ACCESS PATHWAY.";
const COMPLETE = `${GENERIC} PV HAZARD CONTROL SYSTEM LISTED TO UL 3741. RAPID SHUTDOWN SWITCH AT EXTERIOR OF DWELLING NEXT TO METER. `
  + `LABEL: "SOLAR PV SYSTEM IS EQUIPPED WITH RAPID SHUTDOWN". LABEL: "PV SYSTEM DISCONNECT".`;

const RSD_EDITION = "city.elec.rapid-shutdown-edition-evidence";
const LABELS_EDITION = "city.elec.labels-edition-missing";
const UNKNOWN = "city.code.nec-edition-unknown";

console.log("A. MUST-PASS: the 2026 row");

check("NecEditionYear includes 2026 and NEC_EDITION_REQUIREMENTS[2026] exists", () => {
  const y: NecEditionYear = 2026;
  const row = NEC_EDITION_REQUIREMENTS[y];
  assert.ok(row, "no 2026 row");
  assert.equal(row.edition, 2026);
  assert.equal(necEditionRequirements(2026), row);
});
check("the [P] cells: 690.12 and 690.12(C) — NFPA TIA 26-2's text of the printed 2026 edition", () => {
  const rs = NEC_EDITION_REQUIREMENTS[2026].rapidShutdown;
  assert.equal(rs.article, "690.12");
  assert.equal(rs.initiationDeviceArticle, "690.12(C)");
});
check("the [S*] cells hold what the cited summaries say, and every one is listed in `unconfirmed`", () => {
  const row = NEC_EDITION_REQUIREMENTS[2026];
  assert.match(row.rapidShutdown.limits, /1 ft.*30 V within 30 seconds.*listed PV hazard control system or 80 V within 30 seconds/);
  assert.equal(row.rapidShutdown.requiresListedEquipment, true);
  assert.equal(row.rapidShutdown.noExposedWiringOption, false);
  assert.equal(row.labels.rapidShutdown, "690.12(D)");
  assert.equal(row.labels.disconnect, "690.13(C)");
  assert.equal(row.interconnection.supplySide, "705.11");
  assert.equal(row.interconnection.loadSide, "705.12");
  assert.deepEqual([...(row.unconfirmed ?? [])].sort(), [
    "interconnection.loadSide", "interconnection.supplySide", "labels.disconnect", "labels.rapidShutdown",
    "rapidShutdown.limits", "rapidShutdown.noExposedWiringOption", "rapidShutdown.requiresListedEquipment",
  ]);
});
check("a cell no source states stays null (never carried forward from 2023 by assumption)", () => {
  const row = NEC_EDITION_REQUIREMENTS[2026];
  assert.equal(row.rapidShutdown.insideBoundaryArticle, null);
  assert.equal(row.labels.rapidShutdownWording, null);
  assert.equal(row.labels.dcSource, null);
  assert.equal(row.labels.pointOfInterconnection, null);
  assert.equal(row.labels.powerSourceDirectory, null);
  assert.equal(row.labels.standAloneDirectory, null);
  assert.equal(row.labels.dcConductorMarking, null);
  assert.equal(row.interconnection.busbar120, null);
});
check("every non-null 2026 cell names its source in a comment on its line", () => {
  const src = readFileSync(NEC_EDITIONS_SRC, "utf8");
  const block = src.slice(src.indexOf("  2026: {"), src.indexOf("unconfirmed: [", src.indexOf("  2026: {")));
  assert.ok(block.length > 100, "2026 block not found");
  const cellLines = block.split("\n").filter((l) => /^\s+\w+: (?:"|true|false|\{ supplySide)/.test(l) && !/^\s+edition:/.test(l));
  assert.ok(cellLines.length >= 8, `expected the cell lines, got ${cellLines.length}`);
  for (const line of cellLines) assert.match(line, /\[(?:P|S\d)\]/, `no source tag: ${line.trim()}`);
  for (const tag of ["[P]", "[S1]", "[S2]", "[S3]", "[S4]"]) assert.ok(src.includes(`//   ${tag}`), `source ${tag} not described`);
});

console.log("\nB. MUST-PASS: a synthetic jurisdiction on NEC 2026 gets the 2026 findings");

for (const j of JURISDICTIONS) {
  check(`${j.name}: the adopted edition reads as 2026`, () => {
    assert.equal(adoptedNecEdition(j.codes), 2026);
  });
  check(`${j.name}: rapid-shutdown evidence cites 2026 690.12(C), no edition-unknown callout`, () => {
    const fs = run(j, GENERIC);
    const rsd = get(fs, RSD_EDITION);
    assert.ok(rsd, "rapid-shutdown-edition-evidence expected");
    assert.match(rsd.message, /adopted NEC 2026/);
    assert.deepEqual(sections(rsd), ["690.12(C)"]);
    assert.ok(codes(rsd).every((c) => c.startsWith("2026 ")), codes(rsd).join(", "));
    assert.equal(rsd.severity, "blocker");
    assert.equal(get(fs, UNKNOWN), undefined, get(fs, UNKNOWN)?.message);
  });
  check(`${j.name}: labels cite 2026 690.12(D) and 690.13(C), and say they rest on secondary sources`, () => {
    const labels = get(run(j, GENERIC), LABELS_EDITION);
    assert.ok(labels, "labels-edition-missing expected");
    assert.match(labels.title, /NEC 2026/);
    assert.deepEqual(sections(labels), ["690.12(D)", "690.13(C)"]);
    assert.ok(codes(labels).every((c) => c.startsWith("2026 ")), codes(labels).join(", "));
    assert.match(labels.message, /690\.12\(D\) is \(per secondary sources; not yet confirmed against the NFPA 70-2026 text\)/);
    assert.match(labels.message, /690\.13\(C\) is \(per secondary sources/);
    // No guessed wording for the 2026 placard: the label is named by its section only.
    assert.doesNotMatch(labels.cityFeedback, /690\.12\(D\) Rapid shutdown label \("/);
    assert.match(labels.cityFeedback, /690\.13\(C\) PV system disconnect marking \("PV SYSTEM DISCONNECT"\)/);
  });
  check(`${j.name}: supply-side interconnection cites 2026 705.11`, () => {
    const tap = get(run(j, GENERIC), "city.elec.supply-side-tap");
    assert.deepEqual(sections(tap), ["705.11"]);
    assert.ok(codes(tap).every((c) => c.startsWith("2026 ")));
    // 120% busbar subsection unknown for 2026: the message names 705.12, never 2020's (B)(3)(2).
    assert.match(tap!.message, /NEC 705\.12's 120% busbar/);
  });
  check(`${j.name}: load-side interconnection cites 2026 705.12; the directory keeps the generic citation`, () => {
    const calc = get(run(j, "E-1 ONE-LINE DIAGRAM. RAPID SHUTDOWN PER NEC 690.12.", "Load-side breaker"), "city.elec.load-side-calc-missing");
    assert.ok(calc, "load-side-calc-missing expected");
    assert.deepEqual(sections(calc), ["705.12", "705.10"]);
    assert.equal(calc.codeReferences[1].title, "Identification of power sources", "the generic directory reference");
  });
  check(`${j.name}: a missing directory is still owed under 2026, cited generically`, () => {
    const labels = get(run(j, "E-1 ONE-LINE DIAGRAM. RAPID SHUTDOWN PER NEC 690.12. LABEL SCHEDULE: RAPID SHUTDOWN LABEL. PV SYSTEM DISCONNECT."), LABELS_EDITION);
    assert.ok(labels, "labels-edition-missing expected");
    assert.deepEqual(sections(labels), ["705.10"]);
    assert.equal(labels.codeReferences[0].title, "Identification of power sources", "the generic directory reference, not an edition cell");
  });
  check(`${j.name}: no rapid shutdown at all → the presence rule states the 2026 limits, marked unconfirmed`, () => {
    const missing = get(run(j, "E-1 ONE-LINE DIAGRAM. LABEL SCHEDULE: DIRECTORY."), "city.elec.rapid-shutdown-missing");
    assert.ok(missing);
    assert.match(missing.message, /NEC 2026 690\.12 requires .*1 ft.*\(per secondary sources; not yet confirmed against the NFPA 70-2026 text\)/);
    assert.deepEqual(sections(missing).slice(0, 2), ["690.12", "690.12(D)"]);
    assert.ok(missing.evidenceNeeded.includes("Rapid shutdown label (690.12(D))"), missing.evidenceNeeded.join(" | "));
  });
  check(`${j.name}: a plan showing every 2026 element → no edition findings`, () => {
    const fs = run(j, COMPLETE);
    assert.equal(get(fs, RSD_EDITION), undefined, get(fs, RSD_EDITION)?.message);
    assert.equal(get(fs, LABELS_EDITION), undefined, get(fs, LABELS_EDITION)?.message);
  });
}

console.log("\nC. MUST-EXCLUDE");

check("the 2014-2023 rows are byte-for-byte what main had (sha256 of their JSON)", () => {
  const t = NEC_EDITION_REQUIREMENTS;
  const digest = createHash("sha256").update(JSON.stringify([t[2014], t[2017], t[2020], t[2023]])).digest("hex");
  assert.equal(digest, "c10330446d8c54a0b63b9aaf18a94afaa2fd8edd2ed55933b85e34660043a72c");
});
check("2023 findings are unchanged by the 2026 row (label schedule, RSD evidence, supply side)", () => {
  const j = { state: "ZZ", codes: [{ code: "NEC", edition: "2023" }] as CodeEdition[] };
  const fs = run(j, GENERIC);
  assert.deepEqual(sections(get(fs, RSD_EDITION)), ["690.12(B)(2)", "690.12(C)"]);
  assert.deepEqual(sections(get(fs, LABELS_EDITION)), ["690.12(D)", "690.13(B)", "690.53"]);
  assert.deepEqual(sections(get(fs, "city.elec.supply-side-tap")), ["705.11"]);
});
check("an edition not in the table (2029) still gets city.code.nec-edition-unknown and no edition findings", () => {
  for (const j of [{ state: "ZZ", codes: [{ code: "NEC", edition: "2029" }] }, { state: "YY", codes: [{ code: "YYEC", edition: "2029", basedOn: "2029 NEC" }] }] as Array<{ state: string; codes: CodeEdition[] }>) {
    const fs = run(j, GENERIC);
    assert.match(get(fs, UNKNOWN)?.message ?? "", /NEC 2029, which the edition table does not cover \(2014, 2017, 2020, 2023, 2026\)/);
    assert.equal(get(fs, RSD_EDITION), undefined);
    assert.equal(get(fs, LABELS_EDITION), undefined);
  }
  assert.equal(necEditionRequirements(2029), null);
});
check("no state amendment in the edition table: the 2026 row carries only edition cells", () => {
  const row = NEC_EDITION_REQUIREMENTS[2026] as unknown as Record<string, unknown>;
  assert.deepEqual(Object.keys(row).sort(), ["edition", "interconnection", "labels", "rapidShutdown", "unconfirmed"]);
  assert.deepEqual(Object.keys(row.rapidShutdown as object).sort(), ["article", "initiationDeviceArticle", "insideBoundaryArticle", "limits", "noExposedWiringOption", "requiresListedEquipment"]);
});
check("universal: necEditions.ts names no state, and no state's adoption or amendment", () => {
  const src = readFileSync(NEC_EDITIONS_SRC, "utf8");
  const STATES = ["Alabama", "Alaska", "Arizona", "Arkansas", "California", "Colorado", "Connecticut", "Delaware", "Florida", "Georgia", "Hawaii", "Idaho",
    "Illinois", "Indiana", "Iowa", "Kansas", "Kentucky", "Louisiana", "Maine", "Maryland", "Massachusetts", "Michigan", "Minnesota", "Mississippi",
    "Missouri", "Montana", "Nebraska", "Nevada", "New Hampshire", "New Jersey", "New Mexico", "New York", "North Carolina", "North Dakota", "Ohio",
    "Oklahoma", "Oregon", "Pennsylvania", "Rhode Island", "South Carolina", "South Dakota", "Tennessee", "Texas", "Utah", "Vermont", "Virginia",
    "Washington", "West Virginia", "Wisconsin", "Wyoming"];
  for (const s of STATES) assert.doesNotMatch(src, new RegExp(`\\b${s}\\b`), `necEditions.ts names ${s}`);
  assert.doesNotMatch(src, /\bWAC\b|\.gov\b|state\.\w\w\.us/i, "a state code or government URL in the edition table");
});

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall NEC 2026 edition checks passed");
