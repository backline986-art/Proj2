// READINGS OF THE INTERCONNECTION METHOD THAT AGREE ARE NOT A CONFLICT (#579).
//
// Accuracy re-score, 2026-12-04: on a stored corrected job the reviewer stopped raising
// city.elec.supply-side-disconnect-service-rating, which had caught the agency's ask on 12-02. The check
// had not changed (it fires at both builds when the job has its method). The read had: its one-line says
// "SUPPLY SIDE CONNECTION" on one callout and "LINE SIDE TAP" on another, the reader listed the two
// wordings as a `conflicting` low-confidence read, intake withheld the field, the job had no
// interconnection method, and every supply-side check went quiet.
//
//   MUST-PASS    supply-side / line-side readings (one with a 2017 "705.12(A)" excerpt) are one method:
//                the field is saved, the job is supply side, and the service-rating callout fires through
//                the real path (extractParserFields -> payloadFromExtraction -> createProject -> gate).
//                The reader's note rides into the resolution.
//   MUST-EXCLUDE supply-side against load-side readings stay withheld; a `conflicting` row with no
//                readings listed stays withheld; a `guessed` (or mixed) row stays withheld whatever its
//                readings; an "ambiguous" reading stays withheld; different load-side methods (tap vs
//                breaker, main breaker vs bus) and feeder taps stay withheld (only supply side is
//                cleared); a confident read is untouched.
//
// Synthetic text only: no real homeowner, address, account, meter or agency wording.
//
//   npx tsx backend/test/intercoAgreeingReadings.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ParserLlmExtraction } from "../../shared/src/types";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "interco-agreeing-"));
// #484: this suite's jobs stand for jobs whose plan set is on file (they upload no document), so the
// review runs on them as it did before the no-plan-set guard. A test seam only (repository.ts).
process.env.AUTOPILOT_TEST_SEAMS = "1"; process.env.REVIEW_PRESUMES_PLAN_SET = "1";
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.RUN_TRIAGE = "off";
process.env.MAKER_SPEC_SHEETS = "off";
delete process.env.ANTHROPIC_API_KEY;

const { extractParserFields } = await import("../src/parserExtraction");
const { payloadFromExtraction } = await import("../src/emailIntake");
const { openDatabase } = await import("../src/db");
const repo = await import("../src/repository");

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.log(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

// The shape of the job's one-line, none of its words beyond the code phrases: a supply-side tap called
// by both names, a fused PV disconnect never called suitable for use as service equipment.
const PLAN = [
  "--- PAGE 1 ---",
  "SHEET: PV-1 COVER SHEET. APPLICABLE CODES: 2017 NEC, 2018 IRC. ROOF MOUNTED PV SYSTEM",
  "--- PAGE 6 ---",
  "SHEET: PV-6 SINGLE LINE DIAGRAM. SUPPLY SIDE CONNECTION VIA INSULATED TAP CONNECTOR REF 2017 NEC 230.82(6)/705.12(A).",
  "LINE SIDE TAP INTERCONNECTION AT MAIN PANEL. (N) 60A FUSED AC DISCONNECT WITH (2) 20A FUSES. (E) 200A MAIN SERVICE PANEL",
  "--- PAGE 8 ---",
  "SHEET: PV-8 ELECTRICAL NOTES. LINE SIDE TAP PER NEC. PV AC DISCONNECT LOCKABLE, VISIBLE BLADE",
].join("\n");

type Reading = { value: string; excerpt?: string };
const extraction = (opts: { value: string; kinds?: string[]; readings?: Reading[][]; low?: boolean }): ParserLlmExtraction => {
  const low = opts.low ?? true;
  return {
    provider: "claude",
    fields: {
      interco: { value: opts.value, confidence: low ? 0.6 : 0.95, evidence: { source: "plan_set", sheet: "PV-6", excerpt: "SUPPLY SIDE CONNECTION VIA INSULATED TAP CONNECTOR REF 2017 NEC 230.82(6)/705.12(A)" } },
      moduleQty: { value: 20, confidence: 0.95 },
    },
    lowConfidenceFields: low ? ["interco"] : [],
    uncertainties: low ? (opts.kinds ?? ["conflicting"]).map((kind) => ({ field: "interco", kind: kind as never, reason: "The one-line labels the tie two ways." })) : [],
    conflicts: (opts.readings ?? []).map((rs) => ({
      field: "interco",
      readings: rs.map((r) => ({ value: r.value, source: "plan_set" as const, sheet: "PV-6", ...(r.excerpt ? { excerpt: r.excerpt } : {}) })),
      note: "The sheets label the interconnection more than one way.",
    })),
    notes: "",
  } as ParserLlmExtraction;
};
const SYNONYMS: Reading[][] = [[
  { value: "Supply-side tap", excerpt: "SUPPLY SIDE CONNECTION VIA INSULATED TAP CONNECTOR REF 2017 NEC 230.82(6)/705.12(A)" },
  { value: "Line-side tap", excerpt: "LINE SIDE TAP INTERCONNECTION AT MAIN PANEL" },
  { value: "Line side tap", excerpt: "LINE SIDE TAP PER NEC" },
]];

const db = await openDatabase();
const fakeLlm = (x: ParserLlmExtraction) => ({ extractProjectFields: async () => structuredClone(x) }) as never;
const intake = async (x: ParserLlmExtraction) => {
  const response = await extractParserFields(db, fakeLlm(x), { planText: PLAN }, null);
  return { response, ...payloadFromExtraction(response) };
};

const BASE = {
  owner: "Rowan Example", street: "12 Sample Row", city: "Testville", state: "NM", zip: "87000", ahj: "City of Testville",
  utility: "Test Power", permitPath: "prescriptive", mounting: "Roof Mount", dcKw: "8", acKw: "6",
  moduleMake: "Example Solar", moduleModel: "XS-400", moduleWattage: "400", moduleQty: "20",
  pvMicroMake: "Example", pvMicroModel: "XM-300", pvMicroQty: "20", busRating: "200A", mainBreaker: "200A",
};
let n = 0;
const gateIds = (payload: Record<string, unknown>): string[] => {
  n += 1;
  const id = repo.createProject(db, { ...BASE, street: `${10 + n} Sample Row`, ...payload } as never, undefined, { learningExcluded: true }).project.id;
  const row = db.get<{ parser_json: string }>("SELECT parser_json FROM projects WHERE id = ?", [id]);
  db.run("UPDATE projects SET parser_json = ? WHERE id = ?", [JSON.stringify({ ...JSON.parse(row!.parser_json), planSetExtractedText: PLAN }), id]);
  const project = repo.getProjectDetail(db, id).project;
  return repo.buildReviewerReportFor(db, project).findings.map((f) => f.id);
};
const SERVICE_RATED = "city.elec.supply-side-disconnect-service-rating";

console.log("A. MUST-PASS: one method in different words");
await check("supply-side / line-side readings (one excerpt citing 2017 705.12(A)): the field is SAVED, not withheld", async () => {
  const { response, payload, unsure, uncertain } = await intake(extraction({ value: "Supply-side tap", readings: SYNONYMS }));
  assert.equal(payload.interco, "Supply-side tap", JSON.stringify({ unsure, uncertain }));
  assert.ok(!unsure.includes("interco"));
  assert.ok(!(response.lowConfidenceFields ?? []).includes("interco"));
  assert.ok(!(response.conflicts ?? []).some((c) => c.field === "interco"), "an agreeing conflict is not listed as a disagreement");
  const r = (response.resolutions ?? []).find((x) => x.field === "interco");
  assert.ok(r, "a resolution records why it was saved");
  assert.match(r!.how, /"Supply-side tap", "Line-side tap", "Line side tap"/);
  assert.match(r!.how, /supply-side/);
});
await check("through the real path the job is supply side and the service-rating callout fires (the 12-02 catch)", async () => {
  const { payload } = await intake(extraction({ value: "Supply-side tap", readings: SYNONYMS }));
  const ids = gateIds(payload);
  assert.ok(ids.includes(SERVICE_RATED), ids.join(","));
  assert.ok(!ids.includes("city.elec.interconnection-unclassified"), ids.join(","));
});
await check("the reader's note on the readings is carried into the resolution", async () => {
  const { response } = await intake(extraction({ value: "Supply-side tap", readings: SYNONYMS }));
  const r = (response.resolutions ?? []).find((x) => x.field === "interco");
  assert.match(r?.how ?? "", /The reader noted: The sheets label the interconnection more than one way\./);
});

console.log("\nB. MUST-EXCLUDE: a real disagreement, or nothing to compare, stays with a person");
await check("supply-side against load-side readings: withheld, the conflict kept, and the gate stays unclassified", async () => {
  const { response, payload, unsure } = await intake(extraction({ value: "Supply-side tap", readings: [[{ value: "Supply-side tap" }, { value: "Load-side breaker" }]] }));
  assert.equal(payload.interco, undefined);
  assert.ok(unsure.includes("interco"));
  assert.ok((response.conflicts ?? []).some((c) => c.field === "interco"));
  const ids = gateIds(payload);
  assert.ok(!ids.includes(SERVICE_RATED), ids.join(","));
});
await check("a `conflicting` row with no readings listed: withheld", async () => {
  const { payload } = await intake(extraction({ value: "Supply-side tap", readings: [] }));
  assert.equal(payload.interco, undefined);
});
await check("a conflict entry with a single reading: withheld", async () => {
  const { payload } = await intake(extraction({ value: "Supply-side tap", readings: [[{ value: "Line-side tap" }]] }));
  assert.equal(payload.interco, undefined);
});
await check("a `guessed` row, or `conflicting` beside `inferred`: withheld whatever the readings say", async () => {
  assert.equal((await intake(extraction({ value: "Supply-side tap", kinds: ["guessed"], readings: SYNONYMS }))).payload.interco, undefined);
  assert.equal((await intake(extraction({ value: "Supply-side tap", kinds: ["conflicting", "inferred"], readings: SYNONYMS }))).payload.interco, undefined);
});
await check("an ambiguous reading (supply side AND load side in one) or an unclassifiable one: withheld", async () => {
  assert.equal((await intake(extraction({ value: "Supply-side tap", readings: [[{ value: "Supply-side tap" }, { value: "Line side tap, load side breaker" }]] }))).payload.interco, undefined);
  assert.equal((await intake(extraction({ value: "Supply-side tap", readings: [[{ value: "Supply-side tap" }, { value: "Net metering" }]] }))).payload.interco, undefined);
  assert.equal((await intake(extraction({ value: "Net metering", readings: [[{ value: "Net metering" }, { value: "Net meter" }]] }))).payload.interco, undefined);
});
await check("different LOAD-SIDE methods (review of PR #592): a tap against a breaker, a main breaker against a bus: withheld", async () => {
  // interconnectionKind puts all of these in one load-side bucket, but a tap against a backfed breaker
  // changes the 120% busbar screen and the PV OCPD: a real disagreement for a person.
  const pairs: Array<[string, string[]]> = [
    ["Load-side breaker", ["Load-side tap", "Load-side breaker"]],
    ["Backfed breaker", ["Backfed breaker", "Load side tap at main lugs"]],
    ["Main breaker", ["Main breaker", "200A bus"]],
    ["Load-side breaker", ["Load side breaker", "Backfed breaker"]],
  ];
  for (const [value, rs] of pairs) {
    const { payload, unsure } = await intake(extraction({ value, readings: [rs.map((v) => ({ value: v }))] }));
    assert.equal(payload.interco, undefined, `${value} vs ${rs.join(" / ")}`);
    assert.ok(unsure.includes("interco"), `${value} vs ${rs.join(" / ")}`);
  }
});
await check("feeder-tap readings are not cleared (not the supply-side case): withheld", async () => {
  const { payload } = await intake(extraction({ value: "Feeder tap", readings: [[{ value: "Feeder tap" }, { value: "Tap on the feeders" }]] }));
  assert.equal(payload.interco, undefined);
});
await check("a confident read is untouched (no resolution added)", async () => {
  const { response, payload } = await intake(extraction({ value: "Supply-side tap", low: false }));
  assert.equal(payload.interco, "Supply-side tap");
  assert.ok(!(response.resolutions ?? []).some((x) => x.field === "interco"));
});

db.close();
console.log(failures ? `\n${failures} failed` : "\nall passed");
if (failures) process.exit(1);
