// VISION ANSWERS "IS IT ON THE SHEET?" — AND THAT IS THE WRONG QUESTION FOR A MEASURED FAILURE.
//
// The vision pass exists to relax findings the PARSER missed: the text extraction did not find
// the fire pathway note, vision looks at the page, the note is there, the warning relaxes. That
// is sound. But it applied to every plan-topic finding, and topicForFinding maps
// city.elec.load-side-over-120 to "sld" (its title contains "load-side"), so a high-confidence
// "the SLD is on the sheet" verdict downgraded a MEASURED NEC 705.12 violation — 200A main +
// 50A PV on a 200A bus, 250A against a 240A allowance — from blocker to a non-blocking callout
// reading "Vision-verified on the plan set". (That rule is retired; the busbar arithmetic is
// city.elec.sizing-busbar-120 since #153, and the same protection holds for it.)
//
// Vision confirmed the calculation is PRESENT. It never said the calculation PASSES. Those are
// different claims, and only the first is something a picture can answer.
// Run: tsx backend/test/visionRelaxScope.test.ts
import assert from "node:assert/strict";
import type { ProjectRecord } from "../../shared/src/types";
import { buildReviewerReport } from "../src/reviewerEngine";
import { buildCodeContext } from "../src/codeProfiles";
import { visionMayRelax, MEASURED_FINDING_IDS } from "../src/reviewerVision";
import { applyRoofPlanRead, ROOF_PLAN_UNREAD_ID } from "../src/roofPlanRead";

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const mk = (over: Record<string, string> = {}): ProjectRecord => ({
  id: "vrs", clientId: "c", homeownerName: "Vision Scope", projectAddress: "1 Bus Bar Way",
  city: "Coos Bay", state: "OR", zip: "97420", ahj: "City of Coos Bay",
  utility: "Pacific Power", accountNumber: "1234567890", meterNumber: "987654",
  systemSizeDcKw: 9, systemSizeAcKw: 7.6, interconnectionMethod: "Load-side breaker",
  status: "pending",
  parserSnapshot: {
    state: "OR", ahj: "City of Coos Bay", utility: "Pacific Power",
    mounting: "Roof mount", interco: "Load-side breaker",
    busRating: "200A", mainBreaker: "200A", pvBreaker: "50",
    planSetExtractedText: '36" FIRE ACCESS PATHWAY. 705.12 BUSBAR CALC ON PV-4: BUS RATING 200A, MAIN BREAKER 200A, PV BREAKER 50A. ATTACHMENT DETAIL: LAG SCREW.',
    ...over,
  },
} as unknown as ProjectRecord);

console.log("\n1. A MEASURED FAILURE IS NOT RELAXABLE BY A PICTURE");
for (const id of [...MEASURED_FINDING_IDS]) {
  check(`MUST PASS: vision may not relax ${id}`, () => {
    assert.equal(visionMayRelax({ id, severity: "blocker", title: "" } as never), false,
      `${id} reports a measured result; a photo of the sheet cannot overturn arithmetic`);
  });
}

console.log("\n2. THE PROTECTED SET IS NOT DEAD WEIGHT");
// A hardcoded id set rots silently when a rule is renamed. Every id in it must still be
// producible by the engine, or the protection is decorative.
const allProducibleIds = new Set<string>();
for (const variant of [
  {},                                                                   // the 120% violation
  { moduleQty: "40", moduleWattage: "400" },                            // DC cross-check mismatch
  { interco: "Load-side breaker or supply-side tap" },                  // ambiguous
  { interco: "Net Metering" },                                          // unclassified
  // Electrical sizing (#144): busbar on the 48 A inverter current (no breaker), 690.7 string Voc,
  // inputs missing (no conductor) …
  { pvBreaker: "", invMake: "Synthetic", invModel: "SI-1", invOutputW: "48", moduleVoc: "49.5", siteLowTempC: "-10", modulesPerString: "14" },
  // … OCPD under 1.25 x 24.2 A, over #14's ampacity, and a 150 ft run's voltage drop.
  { pvBreaker: "25", pvMicroMake: "Enphase", pvMicroModel: "IQ8M", pvMicroQty: "20", pvMicroOutputW: "1.21", acConductor: "#14 AWG THWN-2 CU", acRunLengthFt: "150" },
]) {
  const p = mk(variant as Record<string, string>);
  if ("interco" in variant) (p as unknown as { interconnectionMethod: string }).interconnectionMethod = String((variant as Record<string, string>).interco);
  for (const f of buildReviewerReport(p).findings) allProducibleIds.add(f.id);
}
// The design-criteria / code-basis / listings / anchor-spacing findings need the jurisdiction
// context (and, for a two-document conflict, per-document text) — the production path passes both.
{
  const plan = "GROUND SNOW LOAD = 20 PSF WIND SPEED = 110 MPH GOVERNING CODES: 2023 OESC (NEC 2020) NEW PV ATTACHMENTS AT 4'-0\" O.C.";
  const letter = "Design wind speed, Vult: 95 mph Ground snow load, Pg : 28 psf";
  const p = mk({ planSetExtractedText: `${plan}
${letter}` });
  const base = { key: "or|city of coos bay|unknown", state: "OR", ahj: "City of Coos Bay", confidence: "verified" as const, adoptedCodes: [{ code: "OESC", edition: "2023" }, { code: "NEC", edition: "2023" }], amendments: [], fireSetbacks: [], citations: [], updatedAt: "" };
  // The state minimum ground snow load (ORSC 2023 R301.2.3.1: 36 / 25 psf) produces the
  // ground-snow-below-state-minimum finding against the plan's 20 psf.
  for (const over of [{ designCriteria: { windSpeedMph: 120, groundSnowLoadPsf: 36 }, prescriptive: { maxAttachmentSpacingIn: 24, minGroundSnowPsfPrescriptive: 36, minGroundSnowPsfEngineered: 25 } }, { designCriteria: {}, prescriptive: {} }]) {
    const codeContext = buildCodeContext("OR", "City of Coos Bay", { ...base, ...over });
    for (const f of buildReviewerReport(p, { codeContext, documentTexts: [{ label: "Plan set", text: plan }, { label: "Structural letter", text: letter }] }).findings) allProducibleIds.add(f.id);
  }
  // No editions on file (model-code defaults): the plan's code basis gets the unverified callout.
  for (const f of buildReviewerReport(p, { codeContext: buildCodeContext("OR", "City of Coos Bay", null), documentTexts: [{ label: "Plan set", text: plan }] }).findings) allProducibleIds.add(f.id);
  // On the prescriptive path, a stated 110 mph Exposure C over a 100 mph Exposure C cap (issue #111).
  const capped = mk({ permitPath: "Prescriptive", planSetExtractedText: "WIND SPEED = 110 MPH EXPOSURE CATEGORY = C" });
  // An 18" pathway against the jurisdiction's 36" fire access rule (issue #142).
  for (const f of buildReviewerReport(mk({ planSetExtractedText: '18" FIRE ACCESS PATHWAY' }), { codeContext: buildCodeContext("OR", "City of Coos Bay", { ...base, designCriteria: {}, prescriptive: {}, fireSetbacks: [{ id: "fire-1", description: "Minimum 36-inch fire access pathways." }] }), documentTexts: [{ label: "Plan set", text: '18" FIRE ACCESS PATHWAY' }] }).findings) allProducibleIds.add(f.id);
  for (const f of buildReviewerReport(capped, { codeContext: buildCodeContext("OR", "City of Coos Bay", { ...base, designCriteria: {}, prescriptive: { maxWindSpeedMphExpC: 100 } }), documentTexts: [{ label: "Plan set", text: "WIND SPEED = 110 MPH EXPOSURE CATEGORY = C" }] }).findings) allProducibleIds.add(f.id);
  // A local amendment's 30 psf ground snow minimum against the plan's 20 psf (#145).
  const amendments = [{ code: "IRC", summary: "Ground snow minimum 30 psf", sourceUrl: "https://codes.example.gov/a", check: { kind: "min_value" as const, field: "groundSnowPsf" as const, value: 30, unit: "psf" } }];
  for (const f of buildReviewerReport(mk({ planSetExtractedText: "GROUND SNOW LOAD = 20 PSF" }), { codeContext: buildCodeContext("OR", "City of Coos Bay", { ...base, amendments, designCriteria: {}, prescriptive: {} }), documentTexts: [{ label: "Plan set", text: "GROUND SNOW LOAD = 20 PSF" }] }).findings) allProducibleIds.add(f.id);
  // The wire table's own arithmetic on a line-side tap (wireTableArithmetic.ts, #334): a #10 EGC
  // behind 90 A, the tap's #10 bonding jumper on #2, eleven #10 in a 3/4" EMT, six #10 on 40 A,
  // and five 2-pole breakers in an 8-space load center.
  {
    const table = [
      "TAG 2: (10) #10 THWN-2, (1) #10 THWN-2 EGC, 3/4\" EMT, OCPD 20A",
      "TAG 3: (3) #2 THWN-2, (1) #10 THWN-2 EGC, (2) 90A FUSES",
      "TAG 4: LINE SIDE TAP (3) #2 THWN-2, (1) #10 THWN-2 GND, (2) 90A FUSES",
      "TAG 5: (6) #10 THWN-2, (1) #10 THWN-2 EGC, OCPD 40A",
      "8-SPACE LOAD CENTER WITH (5) 20A 2P BREAKERS",
    ].join("\n");
    const p = mk({ interco: "Line-side tap", planSetExtractedText: table });
    (p as unknown as { interconnectionMethod: string }).interconnectionMethod = "Line-side tap";
    for (const f of buildReviewerReport(p).findings) allProducibleIds.add(f.id);
  }
  // An approved review rule from this AHJ's earlier correction: an 18" pathway against its 36" (#146).
  const reviewRules = [{ id: "rule-1", profileKey: "or|city of coos bay|unknown", state: "OR", ahj: "City of Coos Bay", check: { kind: "min_value" as const, field: "pathwayWidthIn" as const, value: 36, unit: "in" }, bucket: "B_designer_fix", rootCause: "", requiredAction: "", status: "approved" as const, createdAt: "" }];
  for (const f of buildReviewerReport(mk({ planSetExtractedText: '18" FIRE ACCESS PATHWAY' }), { codeContext: { ...buildCodeContext("OR", "City of Coos Bay", null), reviewRules }, documentTexts: [{ label: "Plan set", text: '18" FIRE ACCESS PATHWAY' }] }).findings) allProducibleIds.add(f.id);
  // An attachment unlike the one an issued permit here carried, where the AHJ has corrected attachments (#147).
  const precedentCtx = {
    ...buildCodeContext("OR", "City of Coos Bay", null, [{ projectId: "issued-1", recordNumber: "", issuedAt: "2026-05-01", criteria: [], precedents: [{ dimension: "attachment" as const, value: "Footco FlashFoot 2" }] }]),
    ahjCorrections: [{ signature: "s", bucket: "B_designer_fix" as const, rootCause: "Attachment detail not per listing", requiredAction: "", count: 1, lastSeenAt: "2026-06-01" }],
  };
  for (const f of buildReviewerReport(mk({ attachmentHardware: "Otherco Mount Z" }), { codeContext: precedentCtx }).findings) allProducibleIds.add(f.id);
  // The battery (ESS) comparisons (essReview.ts, review-audit draft 05), on invented equipment: a unit
  // over 20 kWh, 3 x 24 kWh in a utility closet and a bedroom, 6 in between units, an exterior-wall
  // unit 12 in from a window.
  for (const sheet of [
    "(3) EXAMPLECELL BATTERY 24 KWH. BATTERY LOCATION: UTILITY CLOSET. BATTERIES 6 IN APART.",
    "(1) EXAMPLECELL BATTERY 13.5 KWH. BATTERY LOCATION: BEDROOM.",
    "(1) EXAMPLECELL BATTERY 13.5 KWH. BATTERY LOCATION: EXTERIOR WALL. BATTERY 12 IN FROM NEAREST WINDOW.",
  ]) for (const f of buildReviewerReport(mk({ hasBattery: "Yes", batteryModel: "EXC-13", planSetExtractedText: sheet })).findings) allProducibleIds.add(f.id);
  // Modules below an emergency escape and rescue opening with no 36 in path (review-audit draft 08).
  const eero = '36" FIRE ACCESS PATHWAY. 36" SETBACK FROM RIDGE. MODULES BELOW EERO ON ROOF PLANE 2.';
  for (const f of buildReviewerReport(mk({ planSetExtractedText: eero }), { codeContext: buildCodeContext("OR", "City of Coos Bay", null), documentTexts: [{ label: "Plan set", text: eero }] }).findings) allProducibleIds.add(f.id);
  // The plan's 48" spacing over the engineering letter's own 39" maximum (#493).
  const spacingDocs = [{ label: "Plan set", text: "PV ATTACHMENTS AT 48\" O.C." }, { label: "Engineer's letter", text: "MAXIMUM ATTACHMENT SPACING: 17\" TO 39\" FOR ALL ROOF ZONES." }];
  const spacingReport = buildReviewerReport(mk({ planSetExtractedText: "PV ATTACHMENTS AT 48\" O.C." }), { codeContext: buildCodeContext("OR", "City of Coos Bay", null), documentTexts: spacingDocs });
  for (const f of spacingReport.findings) allProducibleIds.add(f.id);
  // The roof-plan read (#493): its warnings come from the engine's roof-plan-unread callout and a
  // vision reading of a vent under a module and dots with no framing.
  const unread = spacingReport.findings.find((f) => f.id === ROOF_PLAN_UNREAD_ID)!;
  for (const f of applyRoofPlanRead(unread, { checked: true, present: true, confidence: "high", page: 2, observed: "", note: "", roofPlanRead: { obstructionsUnderModules: ["VENT"], unlabelledShapesUnderModules: 0, attachmentsDrawn: true, framingDrawn: false } })) allProducibleIds.add(f.id);
  // The engineer's letter against the plan set (#447), invented: another plan date, fewer modules,
  // other racking, another site; and a set revised after the letter's plans.
  const letterSet = "PV-1 COVER. 20 MODULES. RACKING: IRONRIDGE XR100. REV 0 INITIAL DESIGN 3/10/26 REV 1 MODULES ADDED 4/02/26.";
  for (const letterText of [
    "Project address: 98 Other Rd\n(16) PV modules on Unirac SolarMount rails, as shown on the plans dated 03/20/2026.",
    "(20) PV modules on IronRidge rails, as shown on the plans dated 3/10/2026.",
  ]) for (const f of buildReviewerReport(mk({ planSetExtractedText: letterSet, moduleQty: "20" }), { documentTexts: [{ label: "Structural letter", text: letterText }] }).findings) allProducibleIds.add(f.id);
}
// The plan's weight table against itself and the bound module data sheet (planLoadTable.ts, #448):
// a kilogram weight used as pounds, a point load that does not follow from the total, and a ballasted
// array whose table has no ballast line. Synthetic sheets.
{
  const datasheet = "SHEET: DS-1 PV MODULE DATA SHEET MECHANICAL DATA CELLS 108 MONOCRYSTALLINE HALF CELLS GLASS 3.2 MM TEMPERED FRAME ANODIZED ALUMINUM JUNCTION BOX IP68 DIMENSIONS 1722 X 1134 X 30 MM WEIGHT 20.0 KG (44.1 LBS)";
  const kgAsLb = "SHEET: S-1 NUMBER OF MODULES 10 MODULE WEIGHT 20.0 LBS TOTAL MODULE WEIGHT 200.0 LBS MOUNTING SYSTEM WEIGHT 30.0 LBS TOTAL SYSTEM WEIGHT 230.0 LBS";
  const slip = "SHEET: S-1 ARRAY WEIGHT AND LOADING CALCULATION NUMBER OF MODULES 10 MODULE WEIGHT 44.0 LBS TOTAL MODULE WEIGHT 440.00 LBS MOUNTING SYSTEM WEIGHT 30.00 LBS TOTAL SYSTEM WEIGHT (MODULE WEIGHT + MOUNTING SYSTEM WEIGHT) 470.00 LBS NUMBER OF ATTACHMENT POINTS 20 WEIGHT AT EACH ATTACHMENT POINT (TOTAL SYSTEM WEIGHT / NUMBER OF ATTACHMENT POINTS) 17.50 LBS TOTAL ARRAY AREA 200.00 SQFT DISTRIBUTED LOAD (TOTAL SYSTEM WEIGHT / TOTAL ARRAY AREA) 2.35 PSF";
  const noBallast = "SHEET: S-1 WEIGHT TABLE NUMBER OF MODULES 10 MODULE WEIGHT 40.0 LBS TOTAL MODULE WEIGHT 400.0 LBS MOUNTING SYSTEM WEIGHT 50.0 LBS TOTAL SYSTEM WEIGHT 450.0 LBS BILL OF MATERIALS: 60 BALLAST BLOCKS, BALLASTED NON-PENETRATING RACKING";
  for (const p of [
    mk({ planSetExtractedText: `${kgAsLb}\n${datasheet}` }),
    mk({ planSetExtractedText: slip }),
    mk({ planSetExtractedText: noBallast, rackingSystem: "Ballasted non-penetrating racking", roofMaterial: "TPO", roofSlope: "1/12" }),
  ]) for (const f of buildReviewerReport(p).findings) allProducibleIds.add(f.id);
}
// The one-line's branch labels adding up to more inverters than the equipment total (branchCounts.ts, #486):
// branches of 4 and 6 microinverters against a printed and parsed total of 9. Synthetic sheets.
{
  const sheets = [
    'SHEET: PV 1.0 SITE PLAN. ROOF #01 CIRCUIT #1 - 08 MODULES WITH 04 MICROINVERTERS CIRCUIT #2 - 10 MODULES WITH 05 MICROINVERTERS',
    "SHEET: E 1.0 ONE-LINE DIAGRAM. (N) 125A COMBINER PANEL. BRANCH 1 - 08 MODULES WITH 04 MICRO INVERTERS BRANCH 2 - 10 MODULES WITH 06 MICRO INVERTERS (18) ACME AB-400 MODULES (09) ACME D2 [240V] INVERTERS",
  ].join("\n");
  for (const f of buildReviewerReport(mk({ moduleQty: "18", pvMicroQty: "9", pvMicroModel: "ACME D2", planSetExtractedText: sheets })).findings) allProducibleIds.add(f.id);
}
for (const id of [...MEASURED_FINDING_IDS]) {
  check(`MUST PASS: ${id} is still a real finding this engine emits`, () => {
    assert.ok(allProducibleIds.has(id),
      `${id} is protected from vision but no longer produced — the id was renamed and the guard now protects nothing`);
  });
}

console.log("\n3. THE ABSENCE FINDINGS STAY RELAXABLE — that is what vision is FOR");
for (const id of [
  "city.fire.pathways-missing",
  "city.struct.framing-missing",
  "city.struct.attachment-detail-missing",
  "city.plan.sld-missing",
  "reviewer.plan.fire-path",
]) {
  check(`MUST EXCLUDE: vision may still relax ${id}`, () => {
    assert.equal(visionMayRelax({ id, severity: "blocker", title: "" } as never), true,
      `${id} says evidence was not FOUND — exactly the claim a look at the page can settle`);
  });
}

console.log("\n4. THE VIOLATION THIS PROTECTS IS REAL");
check("the fixture genuinely breaches the 120% screen", () => {
  const f = buildReviewerReport(mk()).findings.find((x) => x.id === "city.elec.sizing-busbar-120");
  assert.ok(f, "the control fixture does not raise the violation — the test proves nothing");
  assert.equal(f!.severity, "blocker");
  assert.ok(/= 250 A, above 120 % of the 200 A busbar/.test(f!.message), `unexpected message: ${f!.message}`);
});

console.log(failures === 0
  ? "\nAll vision-relaxation scope checks passed."
  : `\n${failures} vision-relaxation scope check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
