// THE PV OUTPUT OCPD FOLLOWS THE INTERCONNECTION METHOD (#415).
//
// 12-job intake re-run, 2026-12-02: on a supply-side (line-side) tap or a feeder tap there is no
// backfed breaker — the overcurrent device is the fuse in the PV disconnect. The reader saw the fuse,
// called it "inferred", it was withheld, and QC blocked on "Enter the backfed PV breaker", citing the
// 120% busbar rule (which does not apply to a tap). PV-breaker blocker on 8 of 12; 5 of 6 withheld
// were taps.
//
//   MUST-PASS    a tap with 40 A fuses gives a 40 A overcurrent device, saved (not withheld), and QC
//                passes it with no 120% wording; a load-side job printing "30A/2P PV BREAKER" gives
//                30 A; a feeder tap is a tap (no busbar screen, no busbar calc demanded).
//   MUST-EXCLUDE a load-side job with no breaker printed still blocks; a combiner's branch breaker is
//                never the PV breaker; a module's series fuse is never the output OCPD; two different
//                stated values read nothing.
//
// Synthetic text only: no real homeowner, address, account or meter number.
//
//   npx tsx backend/test/pvOutputOcpd.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ProjectRecord } from "../../shared/src/types";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pv-output-ocpd-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.RUN_TRIAGE = "off";
process.env.MAKER_SPEC_SHEETS = "off";
delete process.env.ANTHROPIC_API_KEY;

const { interconnectionKind, readPvOutputOcpd, supplementPvOutputOcpd } = await import("../src/pvOutputOcpd");
const { payloadFromExtraction } = await import("../src/emailIntake");
const { evaluateElectricalSizingFindings } = await import("../src/electricalSizing");
const { evaluateDesignCodeFindings } = await import("../src/codeReviewRules");
const { openDatabase } = await import("../src/db");
const repo = await import("../src/repository");
const { runQcForProject } = await import("../src/qc");

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.log(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

// The issue's made-up example: a line-side tap, a 60 A fusible disconnect with 40 A fuses.
const TAP_SLD = [
  "--- PAGE 4 ---",
  "PV-4 SINGLE LINE DIAGRAM",
  "(E) 200A MAIN SERVICE PANEL, MAIN BREAKER 200A, BUS RATING 200A",
  "POINT OF INTERCONNECTION: LINE SIDE TAP AHEAD OF MAIN DISCONNECT",
  "(N) 60A FUSIBLE AC DISCONNECT, 240V, NEMA 3R, WITH (2) 40A FUSES",
  "(20) EXAMPLE MICRO XM-300 MICROINVERTERS, MAX CONTINUOUS OUTPUT CURRENT 1.21 A",
  "--- PAGE 6 ---",
  "MODULE DATASHEET: MAXIMUM SERIES FUSE RATING 20A. OPEN-CIRCUIT VOLTAGE (VOC) 49.5 V",
].join("\n");
// A load-side job with a micro combiner: the 20 A branch breakers are inside the combiner.
const LOAD_SLD = [
  "--- PAGE 3 ---",
  "PV-3 ELECTRICAL ONE-LINE",
  "(N) EXAMPLE COMBINER 4 WITH (2) 20A/2P PV BREAKERS (BRANCH CIRCUITS)",
  "(E) 200A MSP, BUS RATING 200A, MAIN BREAKER 200A",
  "(N) 30A/2P PV BREAKER AT OPPOSITE END OF BUSBAR",
].join("\n");
// The same job with no PV breaker printed anywhere (only the combiner's branches).
const LOAD_SLD_NO_BREAKER = [
  "--- PAGE 3 ---",
  "PV-3 ELECTRICAL ONE-LINE",
  "(N) EXAMPLE COMBINER 4 WITH (2) 20A/2P PV BREAKERS (BRANCH CIRCUITS)",
  "(E) 200A MSP, BUS RATING 200A, MAIN BREAKER 200A",
].join("\n");

const extraction = (fields: Record<string, unknown>, low: string[] = [], uncertainties: Array<{ field: string; kind: string; reason: string }> = []) => ({
  provider: "stub",
  fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { value: v, confidence: low.includes(k) ? 0.4 : 0.9, evidence: { source: "plan_set", sheet: "PV-4", excerpt: String(v) } }])),
  lowConfidenceFields: low,
  uncertainties,
  notes: "",
}) as never;

console.log("\nthe interconnection method");
check("line-side / supply-side wording is supply side; a feeder tap is a feeder tap even worded load side; both sides is ambiguous", () => {
  assert.equal(interconnectionKind("Line side tap"), "supply-side");
  assert.equal(interconnectionKind("Supply-side tap"), "supply-side");
  assert.equal(interconnectionKind("Feeder tap"), "feeder-tap");
  assert.equal(interconnectionKind("Load-side feeder tap"), "feeder-tap");
  assert.equal(interconnectionKind("Tap on the (E) feeder"), "feeder-tap");
  assert.equal(interconnectionKind("Load-side breaker"), "load-side");
  assert.equal(interconnectionKind("Supply side tap, load side breaker"), "ambiguous");
  assert.equal(interconnectionKind("Net Metering"), "unknown");
  assert.equal(interconnectionKind(""), "unknown");
});

console.log("\nreading the device off the sheets");
check("MUST-PASS: a line-side tap with 40 A fuses in a 60 A fusible disconnect reads 40 A (the fuse, never the 60 A switch)", () => {
  const r = readPvOutputOcpd(TAP_SLD, "supply-side");
  assert.ok(r);
  assert.equal(r!.amps, 40);
  assert.equal(r!.device, "fuse");
  assert.equal(r!.page, 4);
  assert.match(r!.excerpt, /40A FUSES/);
});
check("MUST-PASS: a load-side job printing \"30A/2P PV BREAKER\" reads 30 A", () => {
  const r = readPvOutputOcpd(LOAD_SLD, "load-side");
  assert.ok(r);
  assert.equal(r!.amps, 30);
  assert.equal(r!.device, "breaker");
});
check("MUST-PASS: other pole / label spellings read too", () => {
  assert.equal(readPvOutputOcpd("(N) 40 AMP 2 POLE BACKFEED BREAKER", "load-side")?.amps, 40);
  assert.equal(readPvOutputOcpd("MAIN BREAKER 200A PV BREAKER 35A", "load-side")?.amps, 35);
  assert.equal(readPvOutputOcpd("SOLAR BACKFED BREAKER: 50A", "unknown")?.amps, 50);
  assert.equal(readPvOutputOcpd("FEEDER TAP TO (N) 60A FUSED DISCONNECT, FUSED AT 45A", "feeder-tap")?.amps, 45);
});
check("MUST-EXCLUDE: a combiner's branch breaker is never the PV breaker", () => {
  assert.equal(readPvOutputOcpd(LOAD_SLD_NO_BREAKER, "load-side"), null);
});
check("MUST-EXCLUDE: a module's series fuse rating is not the output OCPD; a fuse is never a load-side backfed breaker", () => {
  assert.equal(readPvOutputOcpd("MODULE DATASHEET: MAXIMUM SERIES FUSE RATING 20A", "supply-side"), null);
  assert.equal(readPvOutputOcpd("(N) 60A FUSIBLE AC DISCONNECT WITH (2) 40A FUSES", "load-side"), null);
});
check("MUST-EXCLUDE: two different stated values read nothing (a question for a person, not a pick)", () => {
  assert.equal(readPvOutputOcpd("(N) 60A FUSIBLE DISCONNECT WITH 40A FUSES\n(N) 60A FUSIBLE DISCONNECT WITH 50A FUSES", "supply-side"), null);
});

// Helm's review of #469, each row measured on 4bbaac70.
check("MUST-EXCLUDE: on a tap, a fused disconnect that names another owner (main / service / utility / generator) is never the PV device", () => {
  const main = "MAIN SERVICE DISCONNECT WITH 200A FUSES\n(N) 60A NON-FUSIBLE AC DISCONNECT\n(N) 40A/2P PV BREAKER IN (N) BREAKER ENCLOSURE";
  assert.equal(readPvOutputOcpd(main, "supply-side")?.amps, 40, "the labelled PV breaker is the device, not the service's fuses");
  assert.equal(readPvOutputOcpd("UTILITY DISCONNECT 100A FUSES\n(N) PV AC DISCONNECT 60A, NON-FUSED", "supply-side"), null);
  assert.equal(readPvOutputOcpd("(E) GENERATOR DISCONNECT 100A FUSES", "supply-side"), null);
});
check("MUST-EXCLUDE: on a tap, a fuse and a labelled PV breaker that differ disagree (nothing read), never \"fuse wins\"", () => {
  assert.equal(readPvOutputOcpd("(N) 60A FUSIBLE AC DISCONNECT WITH (2) 40A FUSES\n(N) 30A/2P PV BREAKER", "supply-side"), null);
  assert.equal(readPvOutputOcpd("(N) 60A FUSIBLE AC DISCONNECT WITH (2) 40A FUSES\n(N) 40A/2P PV BREAKER", "supply-side")?.amps, 40);
});
check("MUST-EXCLUDE: a counted run of breakers is not one breaker (branch circuits, or two inverters' 60 A on the bus)", () => {
  assert.equal(readPvOutputOcpd("(3) 20A/2P PV BREAKERS FOR MICROINVERTER CIRCUITS 1-3", "load-side"), null);
  assert.equal(readPvOutputOcpd("(2) 30A/2P PV BREAKERS", "load-side"), null);
  assert.equal(readPvOutputOcpd("(1) 30A/2P PV BREAKER", "load-side")?.amps, 30);
});
check("MUST-EXCLUDE: the existing system's breaker is not the new system's", () => {
  assert.equal(readPvOutputOcpd("(E) 20A/2P PV BREAKER TO REMAIN (EXISTING SYSTEM)", "load-side"), null);
  assert.equal(readPvOutputOcpd("(E) 200A MSP WITH (N) 40A/2P PV BREAKER", "load-side")?.amps, 40);
});
check("FLATTENED sheet text (a page as one line, as the reviewer's sheet text arrives) reads the same", () => {
  const flat = (x: string) => x.replace(/\s+/g, " ");
  assert.equal(readPvOutputOcpd(flat(TAP_SLD), "supply-side")?.amps, 40);
  assert.equal(readPvOutputOcpd(flat(LOAD_SLD), "load-side")?.amps, 30);
  assert.equal(readPvOutputOcpd(flat(LOAD_SLD_NO_BREAKER), "load-side"), null);
  assert.equal(readPvOutputOcpd("MAIN SERVICE DISCONNECT WITH 200A FUSES (N) 60A NON-FUSIBLE AC DISCONNECT (N) 40A/2P PV BREAKER IN (N) BREAKER ENCLOSURE", "supply-side")?.amps, 40);
  assert.equal(readPvOutputOcpd("UTILITY DISCONNECT 100A FUSES (N) PV AC DISCONNECT 60A, NON-FUSED", "supply-side"), null);
});
check("MUST-PASS: a property or location word is not an owner (Helm's re-review rows read 40 A); real owners still read nothing", () => {
  for (const line of [
    "(N) 60A FUSED AC DISCONNECT, SERVICE RATED, WITH (2) 40A FUSES",
    "(N) 60A FUSIBLE AC DISCONNECT WITH (2) 40A FUSES, SERVICE-RATED, NEMA 3R",
    "(N) 60A FUSIBLE AC DISCONNECT WITH (2) 40A FUSES, LINE SIDE TAP AHEAD OF MAIN BREAKER",
    "(N) UTILITY-REQUIRED PV AC DISCONNECT, 60A FUSIBLE, (2) 40A FUSES, LOCKABLE",
    "(N) 60A FUSIBLE AC DISCONNECT SUITABLE FOR USE AS SERVICE EQUIPMENT WITH (2) 40A FUSES",
  ]) assert.equal(readPvOutputOcpd(line, "supply-side")?.amps, 40, line);
  assert.equal(readPvOutputOcpd("MAIN SERVICE DISCONNECT WITH 200A FUSES", "supply-side"), null);
  assert.equal(readPvOutputOcpd("UTILITY DISCONNECT 100A FUSES", "supply-side"), null);
  assert.equal(readPvOutputOcpd("UTILITY DISCONNECT 100A FUSES (N) PV AC DISCONNECT 60A, NON-FUSED", "supply-side"), null);
  assert.equal(readPvOutputOcpd("(E) GENERATOR DISCONNECT 100A FUSES", "supply-side"), null);
});
check("MUST-EXCLUDE: a PV-named disconnect earlier on the callout does not claim another owner's fuses (or a non-fused switch's)", () => {
  assert.equal(readPvOutputOcpd("(N) SOLAR AC DISCONNECT 60A NON-FUSIBLE, MAIN SERVICE DISCONNECT 200A FUSES", "supply-side"), null);
  assert.equal(readPvOutputOcpd("PV AC DISCONNECT 60A NON-FUSED MAIN SERVICE DISCONNECT WITH 200A FUSES", "supply-side"), null);
  assert.equal(readPvOutputOcpd("PV SYSTEM DISCONNECT LOCATED NEXT TO UTILITY DISCONNECT 100A FUSES", "supply-side"), null);
});
check("tap + 40 A fuses + the service's 200 A fuses reads the 40 A (the service's are its own)", () => {
  assert.equal(readPvOutputOcpd(`${TAP_SLD}\nSERVICE DISCONNECT WITH 200A FUSES`, "supply-side")?.amps, 40);
});

console.log("\nat intake (the model's read, then the sheets)");
check("MUST-PASS: the tap's fuse the model called \"inferred\" is resolved as stated and SAVED, not withheld", () => {
  const ex = extraction({ interco: "Line side tap", pvBreaker: "40A" }, ["pvBreaker"], [{ field: "pvBreaker", kind: "inferred", reason: "No backfed breaker; read from the disconnect fuses." }]);
  const before = payloadFromExtraction(ex);
  assert.equal(before.payload.pvBreaker, undefined, "today the inferred read is withheld");
  const out = supplementPvOutputOcpd(ex, TAP_SLD);
  assert.ok(!out.lowConfidenceFields.includes("pvBreaker"));
  assert.ok(!(out.uncertainties ?? []).some((u) => u.field === "pvBreaker"));
  assert.match(String(out.resolutions?.[0]?.how), /fuses in the PV disconnect/);
  const after = payloadFromExtraction(out);
  assert.equal(after.payload.pvBreaker, "40A");
  assert.ok(!after.unsure.includes("pvBreaker"));
});
check("MUST-PASS: a tap the model left blank is filled from the fuse, cited by page", () => {
  const out = supplementPvOutputOcpd(extraction({ interco: "Supply-side tap" }), TAP_SLD);
  assert.equal(out.fields.pvBreaker?.value, "40A");
  assert.match(String(out.fields.pvBreaker?.evidence?.sheet), /Page 4/);
});
check("a different low-confidence value is kept beside the stated one as a conflict, never swapped in", () => {
  const ex = extraction({ interco: "Line side tap", pvBreaker: "60A" }, ["pvBreaker"], [{ field: "pvBreaker", kind: "inferred", reason: "switch rating" }]);
  const out = supplementPvOutputOcpd(ex, TAP_SLD);
  assert.equal(out.fields.pvBreaker?.value, "60A");
  assert.ok(out.lowConfidenceFields.includes("pvBreaker"));
  assert.equal(out.conflicts?.[0]?.field, "pvBreaker");
});
check("a confident model read is never touched", () => {
  const ex = extraction({ interco: "Load-side breaker", pvBreaker: "35A" });
  assert.equal(supplementPvOutputOcpd(ex, LOAD_SLD), ex);
});
check("MUST-EXCLUDE: a load-side job with no breaker printed fills nothing (the combiner's 20 A is not taken)", () => {
  const out = supplementPvOutputOcpd(extraction({ interco: "Load-side breaker" }), LOAD_SLD_NO_BREAKER);
  assert.equal(out.fields.pvBreaker, undefined);
});

console.log("\nthe reviewer: a feeder tap is a tap");
const mk = (interco: string, snapshot: Record<string, unknown> = {}): ProjectRecord => ({
  id: "pv-ocpd", clientId: "c", homeownerName: "Synthetic Owner", projectAddress: "1 Test Way", city: "Testville", state: "ZZ",
  zip: "00000", ahj: "City of Testville", utility: "Test Power", interconnectionMethod: interco, status: "pending",
  parserSnapshot: { state: "ZZ", ahj: "City of Testville", mounting: "Roof mount", interco, pvMicroMake: "Example", pvMicroModel: "XM-300", pvMicroQty: "20", pvMicroOutputW: "1.21", busRating: "200A", mainBreaker: "225A", ...snapshot },
} as unknown as ProjectRecord);
// 1.25 x 24.2 + 225 = 255.25 A > 240 A: a load-side busbar finding on a breaker job, never on a tap.
const FEEDER_SLD = "PV-4 ONE-LINE. (N) FEEDER TAP ON (E) 200A FEEDER TO SUBPANEL. (N) 60A FUSIBLE AC DISCONNECT WITH (2) 40A FUSES. MAX CONTINUOUS OUTPUT CURRENT 1.21 A. BUS RATING 200A. MAIN BREAKER 225A.";
check("MUST-PASS: a feeder tap gets no 120% busbar finding and no busbar calc demanded; it gets the tap callout", () => {
  const fs = evaluateDesignCodeFindings(mk("Load-side feeder tap", { pvBreaker: "40A", planSetExtractedText: FEEDER_SLD }), null, undefined, [], [{ label: "Plan set", text: FEEDER_SLD }]);
  const ids = fs.map((f) => f.id);
  assert.ok(!ids.some((id) => id.startsWith("city.elec.sizing-busbar-120")), ids.join(","));
  assert.ok(!ids.includes("city.elec.load-side-calc-missing"), ids.join(","));
  assert.ok(ids.includes("city.elec.feeder-tap"), ids.join(","));
});
check("the same numbers on a load-side breaker job still fail the busbar screen (the guard is the method, not the numbers)", () => {
  const text = FEEDER_SLD.replace("(N) FEEDER TAP ON (E) 200A FEEDER TO SUBPANEL.", "LOAD SIDE BREAKER.").replace("(N) 60A FUSIBLE AC DISCONNECT WITH (2) 40A FUSES.", "(N) 40A/2P PV BREAKER.");
  const fs = evaluateDesignCodeFindings(mk("Load-side breaker", { pvBreaker: "40A", planSetExtractedText: text }), null, undefined, [], [{ label: "Plan set", text }]);
  assert.ok(fs.some((f) => f.id === "city.elec.sizing-busbar-120"), fs.map((f) => f.id).join(","));
});
check("MUST-PASS: on a tap the disconnect's fuse is the stated output OCPD for the 690.9(B) check (blocker-grade, not parser-only)", () => {
  const fs = evaluateElectricalSizingFindings(mk("Line side tap", { pvBreaker: "25A", planSetExtractedText: TAP_SLD.replace("40A FUSES", "25A FUSES") }), { loadSide: false });
  const under = fs.find((f) => f.id === "city.elec.sizing-ocpd-under-125");
  assert.ok(under, fs.map((f) => f.id).join(","));
  assert.equal(under!.severity, "blocker");
});

console.log("\nQC (runQcForProject)");
const db = await openDatabase();
const BASE = {
  owner: "Rowan Example", street: "12 Sample Row", city: "Testville", state: "OR", zip: "97000", ahj: "City of Testville",
  utility: "Test Power", account: "11122233", meter: "M445566", permitPath: "prescriptive", mounting: "Roof Mount",
  dcKw: "8", acKw: "6", moduleMake: "Example Solar", moduleModel: "XS-400", moduleWattage: "400", moduleQty: "20",
  pvMicroMake: "Example", pvMicroModel: "XM-300", pvMicroQty: "20", pvMicroOutputW: "1.21",
  busRating: "200A", mainBreaker: "200A",
};
let n = 0;
const project = (payload: Record<string, unknown>, planText?: string): string => {
  n += 1;
  const id = repo.createProject(db, { ...BASE, street: `${10 + n} Sample Row`, ...payload } as never, undefined, { learningExcluded: true }).project.id;
  if (planText != null) {
    // The sheets' text as QC reads it (parser_json's overlay; a stored document gives the same text).
    const row = db.get<{ parser_json: string }>("SELECT parser_json FROM projects WHERE id = ?", [id]);
    db.run("UPDATE projects SET parser_json = ? WHERE id = ?", [JSON.stringify({ ...JSON.parse(row!.parser_json), planSetExtractedText: planText }), id]);
  }
  return id;
};
const row = (id: string) => db.get<{ qc_status: string; message: string; severity: string }>(
  "SELECT qc_status, message, severity FROM qc_results WHERE project_id = ? AND rule_id = 'critical.pv_breaker' ORDER BY created_at DESC LIMIT 1", [id]);

check("MUST-PASS: tap + 40 A fuses (as saved at intake): overcurrent device present, no blocker, no 120% wording", () => {
  const id = project({ interco: "Line side tap", pvBreaker: "40A" });
  runQcForProject(db, id);
  const r = row(id)!;
  assert.equal(r.qc_status, "pass");
  assert.doesNotMatch(r.message, /120/);
  assert.match(r.message, /fuses in the PV disconnect/);
});
check("a tap parsed before this fix (field empty, sheets state the fuse) stays a BLOCKER (the field prints on forms) whose message names 40 A to enter", () => {
  const id = project({ interco: "Line side tap" }, TAP_SLD);
  runQcForProject(db, id);
  const r = row(id)!;
  assert.equal(r.qc_status, "warning"); // #510 S1: an empty PV OCPD is a data gap (a missing to-do; Stage refuses), not a QC fail
  assert.equal(r.severity, "warning"); // #510 S1
  assert.match(r.message, /40 A fuses in the PV disconnect/);
  assert.match(r.message, /Enter 40/);
});
check("a tap with no fuse stated still blocks, in the tap's words (no \"backfed\" demand, the 120% rule named as not applying)", () => {
  const id = project({ interco: "Supply-side tap" }, "PV-4 ONE-LINE. SUPPLY SIDE TAP. (N) 60A FUSIBLE AC DISCONNECT.");
  runQcForProject(db, id);
  const r = row(id)!;
  assert.equal(r.qc_status, "warning"); // #510 S1: an empty PV OCPD is a data gap (a missing to-do; Stage refuses), not a QC fail
  assert.equal(r.severity, "warning"); // #510 S1
  assert.doesNotMatch(r.message, /Enter the backfed/i);
  assert.match(r.message, /fuse rating in the PV disconnect/);
  assert.match(r.message, /does not apply to a tap/);
});
check("MUST-EXCLUDE: a load-side job with no breaker printed still blocks (and the combiner's branch breaker does not clear it)", () => {
  const id = project({ interco: "Load-side breaker" }, LOAD_SLD_NO_BREAKER);
  runQcForProject(db, id);
  const r = row(id)!;
  assert.equal(r.qc_status, "warning"); // #510 S1: an empty PV OCPD is a data gap (a missing to-do; Stage refuses), not a QC fail
  assert.equal(r.severity, "warning"); // #510 S1
  assert.match(r.message, /backfed PV breaker/);
  assert.match(r.message, /120% rule/);
});
check("a load-side job whose field is empty but whose SLD prints \"30A/2P PV BREAKER\" still blocks, naming 30 A to enter", () => {
  const id = project({ interco: "Load-side breaker" }, LOAD_SLD);
  runQcForProject(db, id);
  const r = row(id)!;
  assert.equal(r.qc_status, "warning"); // #510 S1: an empty PV OCPD is a data gap (a missing to-do; Stage refuses), not a QC fail
  assert.match(r.message, /30 A PV breaker/);
});
db.close();

console.log(failures ? `\n${failures} failed` : "\nall passed");
if (failures) process.exit(1);
