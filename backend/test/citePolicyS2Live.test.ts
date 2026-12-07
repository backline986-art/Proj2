// #510 S2 — THE CHECK-POLICY FUNCTION IS LIVE ON THE GATE'S REVIEWER FINDINGS.
//
// A finding holds only with a cite under an edition THIS agency adopted (each code family read from
// the layer that supplied it: verified or official, with a recorded effective date), plan-stated
// evidence and a certain reading (two agreeing readers per input, no sheet stating another value).
// The design's S2 row, pinned here on invented jobs (the stage fixture's scratch DB, a made-up state
// "ZZ", no portal, no model):
//
// MUST-PASS
//   (P1) busbar over 120% with two agreeing readers under a verified, dated NEC 2020 HOLDS on the gate,
//        citing 705.12(B)(3)(2) (the finding's reference and the policy's hold cite).
//   (P2) the same under a verified, dated NEC 2017 cites 705.12(B)(2)(3)(b).
// MUST-EXCLUDE
//   (E1) the same busbar under a SEEDED NEC 2020 warns, saying it would hold once verified.
//   (E2) the same under an UNDATED newer edition (NEC 2020 undated beside a dated NEC 2017) warns.
//   (E3) the same with a sheet stating a SECOND bus rating warns (the rule itself: no differing stated
//        value; the policy: the bus input has one reader and a conflict).
//   (E3b) per input, not per finding: a bus read twice beside a main breaker read once never holds.
//   (E4) NEC 2014 + Article 706 (an ESS limit) warns "cite not mapped".
//   (E5) a pathway below a MODEL-code default warns (the vision path states "model"; the policy R6).
//   (E6) an Oregon AHJ whose own row is seeded (its design criteria) reads the VERIFIED state edition,
//        family by family: a finding stating its bar holds under it.
//   (E7) a slot-only structural letter warns, while stamped engineering keeps its hold (#640, outside).
//   (E8) a seeded quoted utility item warns under the policy (requirementMayHold is the predicate's
//        answer; the reviewer and interconnection rules weigh requirementMayBlock and the policy lowers
//        them with a record, A1/A5); an official one may hold. QC keeps requirementMayBlock.
//   (E9) a learned historical cause is decided by its cause's row: keyword prose never holds.
//   (E10) S2 never raises: a finding its own rule called a warning stays a warning, and one with no
//        stated facts never holds.
// THE CODE BASIS (the one rule input S2 widens: the compared family's own tier, not ctx.verified)
//   (B1) a verified state edition under a seeded city row, past its recorded mandatory date, holds;
//   (B2) a seeded state edition warns; (B3) no mandatory date on file warns (#512).
// RULE 1 (design 2b)
//   (R1) the approval records the blockers the policy was lowering at the click; a blocker the policy
//        lowers after it is named (the run stops at review), one it was already lowering is not.
//   (R2) the same through the real prepareSubmission (stubbed browser): the run stops at review naming
//        it; a blocker already lowered at the click is no reason to stop.
// R8 FROM A SAVED PROFILE (review of PR #573)
//   (E4b)/(E4c) an older edition whose successor carries no mandatory date stays in effect (a dated older
//        row, or previousEdition only): NEC 2014 + Art. 706 warns; (E4d) a recorded phase-in whose previous
//        edition is not on file never holds; (E4e) a passed mandatory date drops it; (E4f) NEC 2017 + 2020
//        with no mandatory date holds the busbar citing both editions.
// DESIGN 2b ACKNOWLEDGEMENT (review of PR #573)
//   (A1) a seeded quoted utility rule is lowered THROUGH the policy (policyFrom/policy) and is an item to
//        tick; (A2)/(A2b) a lowered hold (measured, and a non-measured absence check) left unticked stops
//        auto-submit; (A3) ticked, it does not; (A4) a learned cause the policy lowered is an item to tick:
//        unticked the run stops, ticked it does not, and the sheet offers it to tick; (A5) a SHIPPED seeded
//        quoted utility item, through the real gate, is lowered with a record and the approve route refuses
//        an approval that does not tick it. (A2 is a control: the busbar is measured, ticked before S2 too.)
//   (E4g) the chain: 2014, 2017 and 2020 with no mandatory dates all stay in effect; a passed cutoff ends it.
// A STANDALONE MODEL-CODE LINE BESIDE A STATE CODE IN ITS PHASE-IN (review of PR #573, C15206 shape)
//   (B4) "2023 NEC" beside an OESC 2023 still in its phase-in, its base not on file, with a separate NEC row
//        past its mandatory date: a warning, never a hold; (B5) judged past every date it holds; (B6) the
//        previous state edition's base on file (NEC 2023) and the plan on NEC 2020: holds; (B7) the recorded
//        base matches: the line is in the phase-in's grace.
// THE POLICY LIVE WITH A NAMED PERSON'S OVERRIDE (Helm's review of PR #573)
//   (O1) the (P1) busbar hold under a verified, dated edition, policy LIVE, is released by a named person's
//        override; the approval's released list names it and that run is allowed; (O2) the same override
//        recorded after the approval stops the run ("overridden since approval"). The vision relax has no
//        live vehicle yet (every absence row is pending), so it has no case here.
// KILLS (O): the override fold dropped from reviewerGateReportFor → (O1); overriddenSinceApproval emptied
// before automaticSubmitRefusals at the portal door → (O2); the released list written as [] → (O1).
// KILLS (review round): the pairing off → B4, B7; the recorded-base exclusion off → B6;
// the R8 walk disabled → E4b/E4c/E4d/E4f; needsAcknowledgement back to measured-only
// → A1, A2b; the learned items dropped from the run's list → A4; the learned items dropped from the
// approval sheet → A4; the interconnection rule back to requirementMayHold → A1; the reviewer's utility
// item back to requirementMayHold → A5. Each run with the source copied aside, reverted, restored, cmp.
// KILLS: (K1) drop R6's tier test in codeCiteGap → (E1) holds; (K2) read the merged row confidence
// instead of the family's own layer (adoptedEditionTier) → (E6) warns; (K3) drop the policyLowered
// comparison → (R1) names nothing; (K4) drop the differing-stated-value test in readInput → (E3);
// (K5) drop policyLoweredLines from the portal door's refusal list → (R2) must-stop; (K6) put ctx.verified
// back in the code-basis blocks → (B1). All six were run (source copied aside, the line reverted, the suite run, the copy restored, cmp).
//
// Run: npx tsx backend/test/citePolicyS2Live.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";
import type { CodeEdition, JurisdictionCodeProfile, ReviewerFinding, UtilityApplicationRequirement } from "../../shared/src/types";

const fx = await setupStageFixture("cite-policy-s2-live");
const { db, repo } = fx;
const cp = await import("../src/codeProfiles");
const policy = await import("../src/checkPolicy");
const dc = await import("../src/designCriteria");
const ur = await import("../src/utilityRequirements");
const { learnedCauseSeverity } = await import("../src/historicalFailures");

const projectOf = (id: string) => repo.getProjectDetail(db, id).project;
const gateFinding = (id: string, findingId: string): ReviewerFinding | undefined =>
  repo.reviewerGateReportFor(db, projectOf(id)).findings.find((f) => f.id === findingId);

function profile(state: string, ahj: string, adoptedCodes: CodeEdition[], over: Partial<JurisdictionCodeProfile> = {}): JurisdictionCodeProfile {
  return {
    key: cp.codeProfileKey({ state, ahj }), state, ahj, confidence: "seeded", adoptedCodes, amendments: [], designCriteria: {},
    prescriptive: {}, fireSetbacks: [], citations: [], updatedAt: new Date().toISOString(), ...over,
  } as JurisdictionCodeProfile;
}
const NEC = (edition: string, effectiveDate?: string): CodeEdition => ({ code: "NEC", edition, ...(effectiveDate ? { effectiveDate } : {}), sourceUrl: "https://codes.example.gov/adoption" });
const saveVerified = (p: JurisdictionCodeProfile) => cp.saveVerifiedCodeProfile(db, p, "Test Verifier");
const saveSeeded = (p: JurisdictionCodeProfile) => cp.saveResearchedCodeProfile(db, p);

// A load-side job whose OWN sheets state every input of a failing busbar screen: 200 A bus, 200 A main,
// one string inverter at 48 A continuous: 1.25 x 48 + 200 = 260 A > 240 A.
const BUSBAR = "city.elec.sizing-busbar-120";
const SHEETS = "ELECTRICAL ONE-LINE. BUS RATING: 200A. MAIN BREAKER: 200A. INVERTER MAXIMUM CONTINUOUS OUTPUT CURRENT: 48 A. PV BREAKER 60A.";
function busbarJob(ahj: string, sheets = SHEETS): string {
  const id = fx.newProject({ state: "ZZ", ahj, city: ahj, invModel: "AC-7600-ZZ", invQty: "1", invOutputW: "48", pvBreaker: "60", busRating: "200", mainBreaker: "200" } as never);
  db.run("UPDATE project_documents SET extracted_text = ? WHERE project_id = ? AND doc_type = 'plan_set'", [sheets, id]);
  return id;
}

// ── #645: the shipped table warns on the busbar, then this suite raises it back ──────────────────────
// #645 ships five measured-false rows (the busbar, both OCPD screens, the code basis, the fire pathway) as
// warn only. (W645) pins that on the real gate first. This suite pins the S2 MECHANISM, built on the
// busbar, the pathway and the code basis, so it then raises those five back to hold in THIS process's
// loaded table (the cached object the gate reads; no production seam): every case below reads as it
// will the day a row is fixed, re-measured and raised again.
const MEASURED_FALSE_645 = ["city.code.basis-mismatch", "city.elec.sizing-ocpd-under-125", BUSBAR, "city.elec.sizing-ocpd-over-ampacity", "city.fire.pathway-below-required"];
await check("(W645) MUST-PASS: on the SHIPPED table the (P1) busbar under a verified, dated NEC 2020 warns (R5), its blocker kept in policyFrom", () => {
  saveVerified(profile("ZZ", "Shipville", [NEC("2020", "2021-01-01")]));
  const f = gateFinding(busbarJob("Shipville"), BUSBAR);
  assert.ok(f, "the busbar screen did not fire on the fixture (setup)");
  assert.deepEqual([f!.severity, f!.policyFrom, f!.policy?.rule], ["warning", "blocker", "R5"], JSON.stringify(f!.policy));
});
for (const id of MEASURED_FALSE_645) {
  const row = policy.loadPolicyTable().rows.find((r) => r.id === id);
  if (!row) throw new Error(`no policy row ${id}`);
  row.defaultSeverity = "hold";
}

// ── (P1)/(P2) the busbar holds under a verified, dated edition, citing that edition's section ──────────
await check("(P1) MUST-PASS: busbar over 120% with two agreeing readers under a verified, dated NEC 2020 holds, citing 705.12(B)(3)(2)", () => {
  saveVerified(profile("ZZ", "Holdville", [NEC("2020", "2021-01-01")]));
  const f = gateFinding(busbarJob("Holdville"), BUSBAR);
  assert.ok(f, "the busbar screen did not fire on the fixture (setup)");
  assert.equal(f!.severity, "blocker", `policy: ${JSON.stringify(f!.policy)}`);
  assert.equal(f!.policy?.rule, "R10");
  assert.equal(f!.policy?.holdCite, "NEC 2020 705.12(B)(3)(2)");
  assert.equal(f!.codeReferences[0]?.section, "705.12(B)(3)(2)");
  assert.deepEqual(f!.policyFacts?.inputs?.map((i) => [i.key, [...i.readers].sort().join("+")]).sort(),
    // The output current's sizing input is named for amps since #424 (the job above still saves it under
    // the old name: read through the alias, by the same two readers).
    [["busRating", "parser+sheet"], ["invOutputA", "parser+sheet"], ["mainBreaker", "parser+sheet"]]);
});
await check("(P2) MUST-PASS: under a verified, dated NEC 2017 the busbar holds citing 705.12(B)(2)(3)(b)", () => {
  saveVerified(profile("ZZ", "Oldville", [NEC("2017", "2018-01-01")]));
  const f = gateFinding(busbarJob("Oldville"), BUSBAR);
  assert.equal(f?.severity, "blocker", `policy: ${JSON.stringify(f?.policy)}`);
  assert.equal(f!.policy?.holdCite, "NEC 2017 705.12(B)(2)(3)(b)");
  assert.equal(f!.codeReferences[0]?.section, "705.12(B)(2)(3)(b)");
});

// ── (E1)..(E3b) the same busbar that must only warn ─────────────────────────────────────────────────
await check("(E1) MUST-EXCLUDE: the same busbar under a SEEDED NEC 2020 warns, saying it would hold once verified", () => {
  saveSeeded(profile("ZZ", "Seedville", [NEC("2020", "2021-01-01")]));
  const f = gateFinding(busbarJob("Seedville"), BUSBAR);
  assert.equal(f?.severity, "warning", `policy: ${JSON.stringify(f?.policy)}`);
  assert.equal(f!.policyFrom, "blocker", "the rule's own blocker is kept in policyFrom");
  assert.equal(f!.policy?.rule, "R6");
  assert.match(f!.policy!.reason, /would hold once settled: NEC 2020 is seeded, not verified or official/);
  assert.equal(f!.policy?.holdCite, "NEC 2020 705.12(B)(3)(2)", "a warn that would hold names the cite");
});
await check("(E2) MUST-EXCLUDE: an UNDATED newer edition (NEC 2020 undated beside a dated NEC 2017) warns", () => {
  saveVerified(profile("ZZ", "Undatedville", [NEC("2017", "2018-01-01"), NEC("2020")]));
  const f = gateFinding(busbarJob("Undatedville"), BUSBAR);
  assert.equal(f?.severity, "warning", `policy: ${JSON.stringify(f?.policy)}`);
  assert.match(f!.policy!.reason, /NEC 2020 has no recorded effective date/);
});
await check("(E3) MUST-EXCLUDE: a sheet stating a SECOND bus rating warns (rule and policy)", () => {
  saveVerified(profile("ZZ", "Twobusville", [NEC("2020", "2021-01-01")]));
  const f = gateFinding(busbarJob("Twobusville", `${SHEETS} SUBPANEL NOTE: BUS RATING: 225A.`), BUSBAR);
  assert.ok(f, "the busbar screen did not fire");
  assert.equal(f!.severity, "warning");
  const bus = f!.policyFacts?.inputs?.find((i) => i.key === "busRating");
  assert.equal(bus?.conflict, true, "the second stated bus rating is not recorded as a conflict");
  // Even if a rule called it a blocker, the policy would not hold it.
  const d = policy.decideFinding(f!, "hold", { profileKey: "", editions: [{ family: "electrical", year: "2020", tier: "verified", effectiveDate: "2021-01-01" }], judgingDay: "2026-12-03" });
  assert.notEqual(d.severity, "hold", JSON.stringify(d));
});
await check("(E3b) MUST-EXCLUDE: per input — a bus read by parser and sheet beside a main breaker read by the parser alone never holds", () => {
  const f = { id: BUSBAR, severity: "blocker", policyFacts: { outcome: "violated", readings: [{ reader: "parser", agrees: true }, { reader: "sheet", agrees: true }],
    inputs: [{ key: "busRating", readers: ["parser", "sheet"] }, { key: "mainBreaker", readers: ["parser"] }] } } as unknown as ReviewerFinding;
  const d = policy.decideFinding(f, "hold", { profileKey: "", editions: [{ family: "electrical", year: "2020", tier: "verified", effectiveDate: "2021-01-01" }], judgingDay: "2026-12-03" });
  assert.deepEqual([d.severity, d.rule], ["warn", "R9"]);
  assert.match(d.reason, /mainBreaker/);
});

// ── (E4) NEC 2014 + Article 706 ─────────────────────────────────────────────────────────────────────
await check("(E4) MUST-EXCLUDE: an ESS limit under NEC 2014 (no Article 706) warns \"cite not mapped\"", () => {
  const f = { id: "city.ess.unit-rating-over", severity: "blocker", policyFacts: dc.ruleBarFacts(true) } as unknown as ReviewerFinding;
  const d = policy.decideFinding(f, "hold", { profileKey: "", editions: [{ family: "electrical", year: "2014", tier: "verified", effectiveDate: "2016-01-01" }], judgingDay: "2026-12-03" });
  assert.deepEqual([d.severity, d.rule], ["warn", "R6"]);
  assert.match(d.reason, /cite not mapped for NEC 2014/);
  const ok = policy.decideFinding(f, "hold", { profileKey: "", editions: [{ family: "electrical", year: "2020", tier: "verified", effectiveDate: "2021-01-01" }], judgingDay: "2026-12-03" });
  assert.equal(ok.severity, "hold", "positive control: NEC 2020 706 holds");
});

// ── (E4b)..(E4f) R8 from a SAVED profile: an older edition whose end is not on file stays in effect ──
const ESS = { id: "city.ess.unit-rating-over", severity: "blocker", policyFacts: dc.ruleBarFacts(true) } as unknown as ReviewerFinding;
function savedEditions(ahj: string, codes: CodeEdition[]) {
  saveVerified(profile("ZZ", ahj, codes));
  return policy.policyEditionsFor(cp.getCodeProfile(db, { state: "ZZ", ahj }), "2026-12-03");
}
await check("(E4b) MUST-EXCLUDE (R8): NEC 2014 dated beside a NEC 2020 with NO mandatory date keeps 2014 in effect: the ESS limit warns \"cite not mapped\"", () => {
  const editions = savedEditions("Endville", [NEC("2014", "2016-01-01"), NEC("2020", "2021-01-01")]);
  assert.deepEqual(editions.filter((e) => e.family === "electrical").map((e) => e.year).sort(), ["2014", "2020"], JSON.stringify(editions));
  const d = policy.decideFinding(ESS, "hold", { profileKey: "", editions, judgingDay: "2026-12-03" });
  assert.deepEqual([d.severity, d.rule], ["warn", "R6"], JSON.stringify(d));
  assert.match(d.reason, /cite not mapped for NEC 2014/);
});
await check("(E4c) MUST-EXCLUDE (R8): the same with the older edition recorded only as previousEdition", () => {
  const editions = savedEditions("Prevville", [{ ...NEC("2020", "2021-01-01"), previousEdition: "2014" }]);
  const d = policy.decideFinding(ESS, "hold", { profileKey: "", editions, judgingDay: "2026-12-03" });
  assert.deepEqual([d.severity, d.rule], ["warn", "R6"], JSON.stringify(editions));
  assert.match(d.reason, /cite not mapped for NEC 2014/);
});
await check("(E4d) MUST-EXCLUDE (R8): a recorded phase-in whose previous edition is not on file never holds", () => {
  const editions = savedEditions("Phaseville", [{ ...NEC("2020", "2026-01-01"), mandatoryDate: "2027-01-01" }]);
  const d = policy.decideFinding(ESS, "hold", { profileKey: "", editions, judgingDay: "2026-12-03" });
  assert.equal(d.severity, "warn", JSON.stringify(editions));
});
await check("(E4e) MUST-PASS (R8): a successor's mandatory date recorded and passed drops the older edition: the ESS limit holds", () => {
  const editions = savedEditions("Cutoffville", [NEC("2014", "2016-01-01"), { ...NEC("2020", "2021-01-01"), mandatoryDate: "2022-01-01" }]);
  assert.deepEqual(editions.map((e) => e.year), ["2020"], JSON.stringify(editions));
  assert.equal(policy.decideFinding(ESS, "hold", { profileKey: "", editions, judgingDay: "2026-12-03" }).severity, "hold");
});
await check("(E4g) MUST-EXCLUDE (R8, the chain): NEC 2014, 2017 and 2020 with no mandatory date anywhere keep all three in effect", () => {
  const editions = savedEditions("Chainville", [NEC("2014", "2016-01-01"), NEC("2017", "2018-01-01"), NEC("2020", "2021-01-01")]);
  assert.deepEqual(editions.map((e) => e.year).sort(), ["2014", "2017", "2020"], JSON.stringify(editions));
  const cut = savedEditions("Chaincut", [NEC("2014", "2016-01-01"), { ...NEC("2017", "2018-01-01"), mandatoryDate: "2018-06-01" }, NEC("2020", "2021-01-01")]);
  assert.deepEqual(cut.map((e) => e.year).sort(), ["2017", "2020"], `a recorded, passed cutoff on 2017 ends 2014: ${JSON.stringify(cut)}`);
});
await check("(E4f) MUST-PASS (R8): the busbar under NEC 2017 + NEC 2020 with no mandatory date holds on the gate, citing BOTH editions' sections", () => {
  saveVerified(profile("ZZ", "Bothville", [NEC("2017", "2018-01-01"), NEC("2020", "2021-01-01")]));
  const f = gateFinding(busbarJob("Bothville"), BUSBAR);
  assert.equal(f?.severity, "blocker", `policy: ${JSON.stringify(f?.policy)}`);
  assert.equal(f!.policy?.holdCite, "NEC 2020 705.12(B)(3)(2); NEC 2017 705.12(B)(2)(3)(b)");
});

// ── (E5) a model-code pathway width ─────────────────────────────────────────────────────────────────
await check("(E5) MUST-EXCLUDE: a pathway below a MODEL-code default warns", () => {
  const unmeasured = {
    id: dc.FIRE_PATHWAY_UNMEASURED_ID, severity: "callout", category: "plan_set", title: "t", message: "m", cityFeedback: "", designTeamAction: "",
    evidenceNeeded: [], codeReferences: [], installerCallout: true,
    roofPlanRequired: [{ kind: "pathwayWidth", inches: 36, basis: "model_code", verified: false, source: "IRC 2021 R324.6.1 model default" }],
  } as unknown as ReviewerFinding;
  const below = dc.applyRoofPlanMeasurement(unmeasured, { checked: true, present: true, confidence: "high", page: 2, observed: "pathway 18 in", note: "", measured: { pathwayWidthIn: 18, ridgeSetbackIn: null } });
  assert.equal(below.id, "city.fire.pathway-below-required");
  assert.equal(below.policyFacts?.valueTier, "model");
  const residential = { profileKey: "", editions: [{ family: "residential", year: "2021", tier: "verified" as const, effectiveDate: "2023-10-01" }], judgingDay: "2026-12-03" };
  const stated = { ...below, policyFacts: { ...dc.ruleBarFacts(true), valueTier: "model" as const } };
  const d = policy.decideFinding(stated, "hold", residential);
  assert.deepEqual([d.severity, d.rule], ["warn", "R6"]);
  assert.match(d.reason, /required local value is not from a verified or official source/);
  assert.equal(policy.decideFinding({ ...stated, policyFacts: dc.ruleBarFacts(true, "verified") }, "hold", residential).severity, "hold", "positive control");
});

// ── (E6) Oregon: a seeded city row reads the verified state edition ─────────────────────────────────
await check("(E6) MUST-EXCLUDE (the merged read): an Oregon AHJ with a seeded design-criteria row reads the VERIFIED state edition", () => {
  saveVerified(profile("OR", "", [
    { code: "ORSC", edition: "2023", basedOn: "2021 IRC", effectiveDate: "2023-10-01", sourceUrl: "https://codes.example.gov/orsc" },
    { code: "OESC", edition: "2023", basedOn: "2023 NEC", effectiveDate: "2023-10-01", sourceUrl: "https://codes.example.gov/oesc" },
  ]));
  saveSeeded(profile("OR", "Testtown", [], { designCriteria: { groundSnowPsf: 30 } as never }));
  const merged = cp.getCodeProfile(db, { state: "OR", ahj: "Testtown" });
  assert.equal(merged?.confidence, "seeded", "setup: the merged row reads seeded (the AHJ row is seeded)");
  const editions = policy.policyEditionsFor(merged, "2026-12-03");
  const res = editions.find((e) => e.family === "residential");
  assert.deepEqual([res?.code, res?.year, res?.tier, res?.mappedSections], ["ORSC", "2021", "verified", "all"], JSON.stringify(editions));
  const f = { id: "city.struct.design-criteria-below-ahj", severity: "blocker", policyFacts: dc.ruleBarFacts(true) } as unknown as ReviewerFinding;
  const d = policy.decideFinding(f, "hold", { profileKey: "or|testtown|unknown", editions, judgingDay: "2026-12-03" });
  assert.equal(d.severity, "hold", JSON.stringify(d));
  assert.equal(policy.holdCiteFor(policy.resolvePolicyRow(f.id)!, { profileKey: "", editions, judgingDay: "2026-12-03" }), "ORSC 2023 (IRC 2021) Table R301.2");
});

// ── (E7) slot-only structural letter vs stamped engineering ─────────────────────────────────────────
await check("(E7) MUST-EXCLUDE: a slot-only structural letter warns; stamped engineering keeps its hold (#640, outside)", () => {
  const mk = (id: string, facts?: ReviewerFinding["policyFacts"]) => ({ id, severity: "blocker", category: "plan_set", title: id, message: id, cityFeedback: "",
    designTeamAction: "", evidenceNeeded: [], codeReferences: [], installerCallout: false, ...(facts ? { policyFacts: facts } : {}) }) as ReviewerFinding;
  const findings = [
    mk("docs.structural_letter", { outcome: "absent", readings: [{ reader: "slot", agrees: true }], unreadPages: 0, checklistTier: "verified" }),
    mk("city.struct.stamped-engineering-missing"),
  ];
  policy.applyPolicyLive(findings, { profileKey: "", editions: [], judgingDay: "2026-12-03" });
  assert.equal(findings[0].severity, "warning", JSON.stringify(findings[0].policy));
  assert.equal(findings[0].policyFrom, "blocker");
  assert.equal(findings[1].severity, "blocker", "stamped engineering lost its hold");
  assert.equal(findings[1].policy?.rule, "R0");
  // And on the gate: an engineered fixture job keeps the stamped-engineering hold.
  const id = fx.newProject({ permitPath: "ENGINEERED" } as never);
  assert.equal(gateFinding(id, "city.struct.stamped-engineering-missing")?.severity, "blocker");
});

// ── (E8) utility items ──────────────────────────────────────────────────────────────────────────────
const item = (tier: UtilityApplicationRequirement["tier"], extra: Partial<UtilityApplicationRequirement> = {}): UtilityApplicationRequirement => ({
  key: "one_line", whenMissing: "blocker", tier, sourceName: "Utility Interconnection Handbook", sourceUrl: "https://utility.example.com/handbook",
  quote: "Include a one-line diagram with the application.", ...extra,
} as UtilityApplicationRequirement);
await check("(E8) MUST-EXCLUDE: a seeded quoted utility item warns; an official one may hold", () => {
  assert.equal(ur.requirementMayBlock(item("seeded")), true, "setup: the seeded quoted item passes requirementMayBlock");
  assert.equal(ur.requirementMayHold(item("seeded")), false);
  assert.match(ur.requirementHoldNote(item("seeded")), /quoted on file but not yet verified/);
  assert.equal(ur.requirementMayHold(item("official")), true);
  assert.equal(ur.requirementMayHold(item("verified", { verifiedBy: "A. Person" })), true);
  const f = { id: "reviewer.utility.one-line", severity: "blocker", policyFacts: { outcome: "absent", readings: [{ reader: "text", agrees: true }], checklistTier: "seeded", requirementMayBlock: true } } as unknown as ReviewerFinding;
  assert.equal(policy.decideFinding(f, "hold", { profileKey: "", editions: [], judgingDay: "2026-12-03" }).rule, "R6");
});

// ── (E9) historical by cause ────────────────────────────────────────────────────────────────────────
await check("(E9) MUST-EXCLUDE: a learned historical cause is decided by its cause's row — keyword prose never holds", () => {
  for (const [root, action, cause] of [
    ["Missing meter number", "Add the meter number.", "reviewer.core.meter"],
    ["One-line missing interconnection note", "Add the SLD note.", "city.plan.sld-missing"],
    ["Fire pathway not shown", "Show the pathway.", "city.fire.pathways-missing"],
  ] as const) {
    const s = learnedCauseSeverity(root, action);
    assert.notEqual(s.severity, "blocker", root);
    assert.deepEqual([s.learnedSeverity, s.causeCheckId], ["blocker", cause], root);
  }
  assert.deepEqual(learnedCauseSeverity("Wrong valuation", "Fix the valuation."), { severity: "warning" });
});

// ── (E10) S2 never raises ───────────────────────────────────────────────────────────────────────────
await check("(E10) MUST-EXCLUDE: S2 never raises a rule's warning, and a finding with no stated facts never holds", () => {
  const editions = [{ family: "electrical", year: "2020", tier: "verified" as const, effectiveDate: "2021-01-01" }];
  const warned = { id: BUSBAR, severity: "warning", category: "electrical", title: "", message: "", cityFeedback: "", designTeamAction: "", evidenceNeeded: [], codeReferences: [], installerCallout: true,
    policyFacts: { outcome: "violated", readings: [{ reader: "parser", agrees: true }, { reader: "sheet", agrees: true }], inputs: [{ key: "busRating", readers: ["parser", "sheet"] }] } } as ReviewerFinding;
  const silent = { ...warned, id: "city.plan.sld-missing", severity: "blocker" as const, policyFacts: undefined };
  const list = [warned, silent];
  policy.applyPolicyLive(list, { profileKey: "", editions, judgingDay: "2026-12-03" });
  assert.equal(list[0].severity, "warning");
  assert.equal(list[1].severity, "warning", JSON.stringify(list[1].policy));
});

// ── (R1) rule 1: a hold the policy lowers after the approval stops the run ──────────────────────────
await check("(R1) RULE 1: a blocker the policy lowers after the approval is named; one it lowered at the click is not", async () => {
  saveVerified(profile("ZZ", "Approveville", [NEC("2020", "2021-01-01")]));
  const id = busbarJob("Approveville");
  assert.equal(gateFinding(id, BUSBAR)?.severity, "blocker", "setup: the busbar holds at the click");
  const approval = repo.createRunApproval(db, { projectId: id, track: "electrical", approver: "A. Person", approverUserId: null, acknowledgements: null });
  const recorded = JSON.parse(String(db.get<{ j: string }>("SELECT policy_lowered_json AS j FROM portal_run_approvals WHERE id = ?", [approval.id])?.j ?? "[]")) as Array<{ findingId: string; fingerprint: string }>;
  assert.equal(recorded.some((r) => r.findingId === BUSBAR), false, "the busbar was a hold at the click, not lowered");
  // After the click a person's re-save drops the edition to seeded: the policy now lowers the busbar.
  saveSeeded(profile("ZZ", "Approveville", [NEC("2020", "2021-01-01")]));
  db.run("UPDATE jurisdiction_code_profiles SET confidence = 'seeded', verified_at = NULL, verified_by = NULL WHERE profile_key = ?", [cp.codeProfileKey({ state: "ZZ", ahj: "Approveville" })]);
  const now = repo.reviewerGateReportFor(db, projectOf(id));
  assert.equal(now.findings.find((f) => f.id === BUSBAR)?.severity, "warning", "setup: the policy lowers it now");
  const lines = repo.policyLoweredSinceApproval(now, recorded, "electrical");
  assert.equal(lines.length, 1, lines.join(" | "));
  assert.match(lines[0], /check policy lowered city\.elec\.sizing-busbar-120 after the approval/);
  // A blocker the policy was ALREADY lowering at the click is not named.
  const { findingFingerprint } = await import("../src/reviewerOverrides");
  const seen = now.findings.filter((f) => f.policyFrom === "blocker" && f.severity !== "blocker").map((f) => ({ findingId: f.id, fingerprint: findingFingerprint(f) }));
  assert.deepEqual(repo.policyLoweredSinceApproval(now, seen, "electrical"), []);
});

// ── (B1)..(B3) the code basis: the compared family's OWN tier (the one rule input S2 widens) ─────────
// A verified state edition under a seeded city row, past its recorded mandatory date, holds; the merged
// row (ctx.verified) would read seeded and only warn. Seeded state, or no mandatory date: a warning.
function basisFinding(state: string, ahj: string, stateConfidence: "verified" | "seeded", nec: CodeEdition): ReviewerFinding | undefined {
  const st = profile(state, "", [nec]);
  if (stateConfidence === "verified") saveVerified(st); else saveSeeded(st);
  saveSeeded(profile(state, ahj, [], { designCriteria: { groundSnowPsf: 30 } as never }));
  const ctx = cp.resolveEffectiveCodeContext(db, state, ahj);
  const project = {
    id: `basis-${ahj}`, state, ahj, utility: "Example Power", interconnectionMethod: "Load-side breaker",
    parserSnapshot: { mounting: "Roof mount", planSetExtractedText: "GOVERNING CODES: 2020 NEC. SYSTEM SIZE: 7.2 kW DC" },
  } as never;
  return dc.evaluateDesignCriteriaFindings(project, ctx, { roofMounted: true }).find((f) => f.id === "city.code.basis-mismatch");
}
const NEC_PAST: CodeEdition = { code: "NEC", edition: "2023", family: "electrical", previousEdition: "2020", effectiveDate: "2025-01-01", mandatoryDate: "2025-06-01", sourceUrl: "https://codes.example.gov/nec" };
await check("(B1) MUST-PASS: the code basis holds on a VERIFIED state edition under a SEEDED city row, past its recorded mandatory date", () => {
  const f = basisFinding("ZY", "Basisville", "verified", NEC_PAST);
  assert.ok(f, "no basis finding (setup)");
  assert.equal(f!.severity, "blocker", f!.message);
  assert.equal(f!.installerCallout, true, "a hold asks the installer to change the plan");
  assert.match(f!.cityFeedback, /Update the plan's governing-codes block/);
  const editions = policy.policyEditionsFor(cp.getCodeProfile(db, { state: "ZY", ahj: "Basisville" }), "2026-12-03");
  assert.equal(policy.decideFinding(f!, "hold", { profileKey: "", editions, judgingDay: "2026-12-03" }).severity, "hold");
});
await check("(B2) MUST-EXCLUDE: the same with a SEEDED state edition warns", () => {
  const f = basisFinding("ZX", "Basisville", "seeded", NEC_PAST);
  assert.equal(f?.severity, "warning", f?.message);
});
await check("(B3) MUST-EXCLUDE: the same with NO mandatory date on file warns (#512)", () => {
  const { mandatoryDate: _m, previousEdition: _p, ...undatedEnd } = NEC_PAST;
  const f = basisFinding("ZW", "Basisville", "verified", undatedEnd as CodeEdition);
  assert.equal(f?.severity, "warning", f?.message);
});

// ── (B4)..(B7) a standalone model-code line beside a state code in its phase-in (review of PR #573) ──
// A verified state row (seeded city row) with a residential and an electrical state code both phased in
// to 2027-04-01, and a separate model-code row whose own mandatory date has passed. Synthetic codes.
const RSC26: CodeEdition = { code: "ORSC", edition: "2026", family: "residential", basedOn: "2024 IRC", effectiveDate: "2026-10-01", mandatoryDate: "2027-04-01", previousEdition: "2023", sourceUrl: "https://codes.example.gov/rsc" };
const ESC26: CodeEdition = { code: "OESC", edition: "2026", family: "electrical", basedOn: "2026 NEC", effectiveDate: "2026-10-01", mandatoryDate: "2027-04-01", previousEdition: "2023", sourceUrl: "https://codes.example.gov/esc" };
const NEC26: CodeEdition = { code: "NEC", edition: "2026", family: "electrical", effectiveDate: "2026-10-01", mandatoryDate: "2026-10-01", sourceUrl: "https://codes.example.gov/nec" };
const ESC23_ON_NEC23: CodeEdition = { code: "OESC", edition: "2023", family: "electrical", basedOn: "2023 NEC", effectiveDate: "2023-10-01", sourceUrl: "https://codes.example.gov/esc" };
let basisSeq = 0;
function phaseBasis(codes: CodeEdition[], text: string, filedAt: string): ReviewerFinding | undefined {
  basisSeq += 1;
  const state = ["YA", "YB", "YC", "YD", "YE", "YF"][basisSeq - 1];
  saveVerified(profile(state, "", codes));
  saveSeeded(profile(state, "Phasetown", [], { designCriteria: { groundSnowPsf: 30 } as never }));
  const ctx = cp.resolveEffectiveCodeContext(db, state, "Phasetown");
  const project = { id: `phase-${state}`, state, ahj: "Phasetown", utility: "Example Power", interconnectionMethod: "Load-side breaker",
    parserSnapshot: { mounting: "Roof mount", planSetExtractedText: text } } as never;
  return dc.evaluateDesignCriteriaFindings(project, ctx, { roofMounted: true, filedAt } as never).find((f) => f.id === "city.code.basis-mismatch");
}
const PLAN_23 = "GOVERNING CODES: 2023 OREGON RESIDENTIAL SPECIALTY CODE (ORSC) BASED ON 2021 IRC. 2023 OREGON ELECTRICAL SPECIALTY CODE (OESC) BASED ON 2023 NEC. SYSTEM SIZE: 7.2 kW DC";
await check("(B4) MUST-EXCLUDE: a standalone '2023 NEC' beside a state code still in its phase-in (its base not on file) never holds, though a separate NEC row is past its mandatory date", () => {
  const f = phaseBasis([RSC26, ESC26, NEC26], PLAN_23, "2026-10-19");
  assert.ok(f, "no basis finding (setup)");
  assert.equal(f!.severity, "warning", f!.message);
  assert.match(f!.message, /plan's OESC 2023 is still allowed during its phase-in, and which NEC edition OESC 2023 is based on is not on file/);
});
await check("(B5) MUST-PASS (positive control): the same plan judged 2027-04-02, past every mandatory date, holds", () => {
  const f = phaseBasis([RSC26, ESC26, NEC26], PLAN_23, "2027-04-02");
  assert.equal(f?.severity, "blocker", f?.message);
});
await check("(B6) MUST-PASS: the previous state edition's base IS on file (NEC 2023) and the plan prints an older NEC 2020: the NEC line holds", () => {
  const f = phaseBasis([RSC26, ESC26, NEC26, ESC23_ON_NEC23], PLAN_23.replace("BASED ON 2023 NEC", "BASED ON 2020 NEC"), "2026-10-19");
  assert.equal(f?.severity, "blocker", f?.message);
  assert.match(f!.message, /plan states NEC 2020 .*mandatory since 2026-10-01/);
});
await check("(B7) MUST-EXCLUDE: the previous state edition's recorded base matches the plan's NEC 2023: the line is in the phase-in's grace (no hold)", () => {
  const f = phaseBasis([RSC26, ESC26, NEC26, ESC23_ON_NEC23], PLAN_23, "2026-10-19");
  assert.notEqual(f?.severity, "blocker", f?.message);
  assert.match(f?.message ?? "", /plan states NEC 2023 [^;]*still allowed during the phase-in: OESC 2026/, f?.message);
});

// ── (R2) rule 1 at the run: the refusal reaches automaticSubmitRefusals ─────────────────────────────
// The fixture's own Portland job (its complete recipe and person-verified door), so the real
// prepareSubmission runs to the final-submit decision (the browser is stubbed). Oregon's state row carries
// the verified, dated NEC 2020 the busbar holds under (these run last: the row is shared in this file).
fx.completeRecipe();
fx.verifyDoor();
function runnableBusbarJob(): string {
  const id = fx.newProject({ invModel: "AC-7600-ZZ", invQty: "1", invOutputW: "48", pvBreaker: "60", busRating: "200", mainBreaker: "200" } as never);
  db.run("UPDATE project_documents SET extracted_text = ? WHERE project_id = ? AND doc_type = 'plan_set'", [SHEETS, id]);
  return id;
}
const OR_STATE_KEY = cp.codeProfileKey({ state: "OR", ahj: "" });
async function approvedRun(projectId: string) {
  const approval = repo.createRunApproval(db, { projectId, track: "permit", approver: "A. Person", approverUserId: null, acknowledgements: fx.acknowledgeAll(projectId, null) });
  return approval.id;
}
async function runWith(projectId: string, approvalId: string) {
  process.env.PORTAL_ALLOW_FINAL_SUBMIT = "1";
  let seen: { autoSubmit?: boolean } = {};
  fx.stubRunner(async (_r, _p, _f, _d, _files, options) => {
    seen = { autoSubmit: options?.autoSubmit };
    return { portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null, steps: [{ ok: true, message: "staged" }] };
  });
  let error = "";
  try { await repo.prepareSubmission(db, projectId, undefined, true, undefined, approvalId); } catch (err) { error = String((err as Error).message ?? err); } finally { delete process.env.PORTAL_ALLOW_FINAL_SUBMIT; }
  const declined = fx.audits("portal.auto_submit_declined").filter((a) => a.project_id === projectId).flatMap((a) => (JSON.parse(a.details).reasons as string[]));
  return { seen, declined, error };
}
await check("(R2) RULE 1 MUST-STOP: a blocker the policy lowers after the click stops the run at review, naming it", async () => {
  saveVerified(profile("OR", "", [NEC("2020", "2021-01-01")]));
  const id = runnableBusbarJob();
  assert.equal(gateFinding(id, BUSBAR)?.severity, "blocker", "setup: the busbar holds at the click");
  const approvalId = await approvedRun(id);
  db.run("UPDATE jurisdiction_code_profiles SET confidence = 'seeded', verified_at = NULL, verified_by = NULL WHERE profile_key = ?", [OR_STATE_KEY]);
  assert.equal(gateFinding(id, BUSBAR)?.severity, "warning", "setup: the policy lowers it after the click");
  const { seen, declined, error } = await runWith(id, approvalId);
  assert.notEqual(seen.autoSubmit, true, `the bot was handed a click (${error})`);
  assert.ok(declined.some((r) => /check policy lowered city\.elec\.sizing-busbar-120 after the approval/.test(r)), `${error} | ${declined.join(" | ")}`);
});
await check("(R2) RULE 1 MUST-PASS: a blocker the policy was ALREADY lowering at the click is not a reason to stop", async () => {
  // The Oregon row is seeded now (the case above): the busbar is lowered at the click.
  const id = runnableBusbarJob();
  assert.equal(gateFinding(id, BUSBAR)?.severity, "warning", "setup: lowered at the click");
  const approvalId = await approvedRun(id);
  const { seen, declined, error } = await runWith(id, approvalId);
  assert.equal(error, "", "the run did not reach the final-submit decision");
  assert.ok(seen.autoSubmit !== undefined, "the bot was never reached");
  assert.ok(!declined.some((r) => /check policy lowered/.test(r)), `${error} | ${declined.join(" | ")}`);
});

// ── (A1)..(A4) design 2b: a hold the policy lowered is an item a named person TICKS before auto-submit ──
const { acknowledgementItems } = await import("../src/approvalReviewItems");
const { interconnectionRuleFindings } = await import("../src/utilityInterconnectionRules");
await check("(A1) MUST-EXCLUDE: a seeded quoted utility rule is lowered THROUGH the policy (policyFrom/policy) and is an item to acknowledge", () => {
  const rule = {
    key: "meter_collar", accepted: false, whenMissing: "blocker", tier: "seeded", sourceName: "Utility Interconnection Handbook",
    sourceUrl: "https://utility.example.com/handbook", quote: "Meter collar adapters are not accepted for interconnection.",
  } as UtilityApplicationRequirement;
  const list = { displayName: "Example Power", requirements: [rule] } as never;
  const job = { state: "ZZ", utility: "Example Power", interconnectionMethod: "Meter collar adapter (meter socket adapter)", parserSnapshot: {} } as never;
  const [f] = interconnectionRuleFindings(job, list, "");
  assert.equal(f?.id, "reviewer.utility.meter-collar-not-accepted", "setup: the rule fired");
  policy.applyPolicyLive([f], { profileKey: "", editions: [], judgingDay: "2026-12-03" });
  assert.deepEqual([f.severity, f.policyFrom], ["warning", "blocker"], JSON.stringify(f.policy));
  const items = acknowledgementItems([f], [], "nem");
  assert.equal(items.length, 1, "the lowered utility rule is not an item to acknowledge");
  assert.equal(items[0].needsAcknowledgement, true);
  // Positive control: a rule's own WARNING (never a blocker) is listed, not ticked.
  const plain = { ...f, policyFrom: undefined, policy: undefined, severity: "warning" as const };
  assert.equal(acknowledgementItems([plain], [], "nem").length, 0);
});
await check("(A2) RULE 1 CONTROL (a measured hold, ticked before S2 too): a policy-lowered busbar LEFT UNTICKED stops Approve & auto-submit at review", async () => {
  // The Oregon row is seeded (the R2 cases above): the busbar is lowered at the click.
  const id = runnableBusbarJob();
  assert.equal(gateFinding(id, BUSBAR)?.policyFrom, "blocker", "setup: lowered by the policy");
  const all = fx.acknowledgeAll(id, null);
  assert.ok(all.items.some((i) => i.id === BUSBAR), "the lowered busbar is not among the items to acknowledge");
  const approval = repo.createRunApproval(db, { projectId: id, track: "permit", approver: "A. Person", approverUserId: null,
    acknowledgements: { ...all, items: all.items.filter((i) => i.id !== BUSBAR) } });
  const { seen, declined, error } = await runWith(id, approval.id);
  assert.notEqual(seen.autoSubmit, true, `the bot was handed a click (${error})`);
  assert.ok(declined.some((r) => /not acknowledged: .*busbar|not acknowledged: .*120/i.test(r)), `${error} | ${declined.join(" | ")}`);
});
await check("(A3) MUST-PASS: the same lowered hold, TICKED by the approver, is no reason to stop", async () => {
  const id = runnableBusbarJob();
  const approvalId = await approvedRun(id);
  const { seen, declined, error } = await runWith(id, approvalId);
  assert.equal(error, "", "the run did not reach the final-submit decision");
  assert.ok(seen.autoSubmit !== undefined, "the bot was never reached");
  assert.ok(!declined.some((r) => /not acknowledged/.test(r)), declined.join(" | "));
});
await check("(A5) MUST-EXCLUDE (through the real gate): a SHIPPED seeded quoted utility item the package misses is a policy-lowered hold the approver must tick", () => {
  const id = fx.newProject({ utility: "Central Electric Cooperative", labelsText: "PV label schedule includes rapid shutdown label and backfed breaker warning." } as never);
  const f = gateFinding(id, "reviewer.utility.ac-disconnect");
  assert.deepEqual([f?.severity, f?.policyFrom, f?.policy?.rule], ["warning", "blocker", "R6"], JSON.stringify(f?.policy));
  const required = repo.requiredAcknowledgementItems(db, projectOf(id), "nem");
  assert.ok(required.some((i) => i.id === "reviewer.utility.ac-disconnect"), required.map((i) => i.id).join(", "));
  // The approve route refuses an approval that does not tick it (the run reads the same list).
  const all = fx.acknowledgeAll(id, "nem");
  const refused = repo.approvalAcknowledgementRefusals(db, projectOf(id), "nem", { ...all, items: all.items.filter((i) => i.id !== "reviewer.utility.ac-disconnect") });
  assert.ok(refused.problems.some((p) => /^not acknowledged: /.test(p)), refused.problems.join(" | "));
  assert.deepEqual(repo.approvalAcknowledgementRefusals(db, projectOf(id), "nem", all).problems, [], "positive control: ticked, nothing is refused");
});
// A job whose package states no fire access pathway (the fixture's pathway words left out).
const pathwayJob = () => fx.newProject({
  sitePlanNotesText: "Roof plan shows array dimensions, service equipment, and PV layout.",
  splitPagesText: "01 Site/Roof Plan and PV layout: pages 1-2\n02 SLD 3-Line Diagram with NEC 705.12 calculation and rapid shutdown: page 3\n03 Roof framing and racking attachment detail: pages 4-5\n04 Module spec UL 61730: pages 6-8\n05 Inverter spec UL 1741 SB: pages 9-11\n06 Label schedule and placards: page 12",
} as never);
await check("(A2b) RULE 1 MUST-STOP: a NON-measured policy-lowered hold (an absence check) left unticked stops auto-submit", async () => {
  const id = pathwayJob();
  const lowered = repo.reviewerGateReportFor(db, projectOf(id)).findings.filter((f) => f.policy && f.policyFrom === "blocker" && f.severity !== "blocker");
  const { MEASURED_FINDING_IDS } = await import("../src/reviewerVision");
  const target = lowered.find((f) => !MEASURED_FINDING_IDS.has(f.id));
  assert.ok(target, `setup: no non-measured lowered hold on the job (${lowered.map((f) => f.id).join(", ")})`);
  const all = fx.acknowledgeAll(id, null);
  assert.ok(all.items.some((i) => i.id === target!.id), `${target!.id} is not among the items to acknowledge`);
  const approval = repo.createRunApproval(db, { projectId: id, track: "permit", approver: "A. Person", approverUserId: null,
    acknowledgements: { ...all, items: all.items.filter((i) => i.id !== target!.id) } });
  const { seen, declined, error } = await runWith(id, approval.id);
  assert.notEqual(seen.autoSubmit, true, `the bot was handed a click (${error})`);
  assert.ok(declined.some((r) => r.includes(`not acknowledged: ${target!.title}`)), `${target!.id}: ${error} | ${declined.join(" | ")}`);
});
await check("(A4) MUST-STOP: a learned historical cause the policy lowered (fire pathway) is an item to acknowledge; unticked, the run stops", async () => {
  const { addManualCorrection } = repo;
  const { persistTriage } = await import("../src/correctionAgent");
  const old = fx.newProject();
  const correction = addManualCorrection(db, old, "Plan review correction: show the fire access pathways on the roof plan.").corrections[0];
  persistTriage(db, { correctionId: correction.id, projectId: old }, {
    bucket: "B_designer_fix", rootCause: "Fire access pathway not shown on the roof plan",
    requiredAction: "Show the 36 inch fire access pathways on the roof plan.", actions: ["Send to the designer"], proposals: [],
  });
  const id = pathwayJob();
  const learned = repo.loweredLearnedCauseItems(db, id, "permit");
  assert.ok(learned.length >= 1, "setup: no lowered learned cause on the new job");
  const all = fx.acknowledgeAll(id, null);
  assert.ok(learned.every((l) => all.items.some((i) => i.id === l.id)), "the approve route's list does not carry the learned item");
  const approval = repo.createRunApproval(db, { projectId: id, track: "permit", approver: "A. Person", approverUserId: null,
    acknowledgements: { ...all, items: all.items.filter((i) => !i.id.startsWith("learned:")) } });
  const { seen, declined, error } = await runWith(id, approval.id);
  assert.notEqual(seen.autoSubmit, true, `the bot was handed a click (${error})`);
  assert.ok(declined.some((r) => /not acknowledged: Learned from past corrections/.test(r)), `${error} | ${declined.join(" | ")}`);
  // Positive control: the same job approved with the learned item ticked is not stopped for it.
  const id2 = pathwayJob();
  assert.ok(repo.loweredLearnedCauseItems(db, id2, "permit").length >= 1, "setup: the control job carries the learned item");
  const ticked = repo.createRunApproval(db, { projectId: id2, track: "permit", approver: "A. Person", approverUserId: null, acknowledgements: fx.acknowledgeAll(id2, null) });
  // The approval sheet lists it as an item to tick (Approve stays off until it is ticked).
  const { buildApprovalSheet } = await import("../src/approvalSheet");
  const sheetItem = buildApprovalSheet(db, projectOf(id2), "permit").openItems.find((i) => i.id.startsWith("learned:"));
  assert.equal(sheetItem?.needsAcknowledgement, true, "the sheet does not offer the learned item to tick");
  const again = await runWith(id2, ticked.id);
  assert.equal(again.error, "", "the control run did not reach the final-submit decision");
  assert.ok(!again.declined.some((r) => /Learned from past corrections/.test(r)), again.declined.join(" | "));
});

// ── (O) THE POLICY LIVE AND A NAMED PERSON'S OVERRIDE, TOGETHER (Helm's review of PR #573) ──────────
// Nine suites that pin the override (#640) and the approval comparisons now run with the policy SET
// ASIDE, so nothing else pins a named person's override on a blocker the LIVE policy keeps. Here the
// policy is live throughout: the (P1) busbar holds under a verified, dated edition (R10), a named
// person's override releases it, the approval records that override on its released list, and an
// override recorded after the click still stops the run ("overridden since approval").
// The VISION RELAX has no live vehicle yet: every absence row is pending in the table, so the live
// policy never leaves an absence blocker for a vision verdict to relax. It gets its case when a later
// slice settles an absence row; a test now would be hollow.
const ov = await import("../src/reviewerOverrides");
const OVERRIDER = "Jane Example";
const tick = async () => { const t = new Date().toISOString(); while (new Date().toISOString() === t) await new Promise((r) => setTimeout(r, 2)); };
// These cases cross awaits (the override writer, the run), so the fixture upload's own background text
// read must have LANDED before the sheets are written, or it would overwrite them mid-case.
const liveHeldBusbarJob = async (): Promise<string> => {
  assert.equal(policy.checkPolicyLiveNow(), true, "setup: the check policy is not live in this suite");
  saveVerified(profile("OR", "", [NEC("2020", "2021-01-01")]));
  const id = fx.newProject({ invModel: "AC-7600-ZZ", invQty: "1", invOutputW: "48", pvBreaker: "60", busRating: "200", mainBreaker: "200" } as never);
  const deadline = Date.now() + 20_000;
  while (db.get("SELECT 1 FROM project_documents WHERE project_id = ? AND doc_type = 'plan_set' AND extracted_text = ''", [id])) {
    if (Date.now() > deadline) throw new Error("the fixture plan set's text read did not land within 20 s");
    await new Promise((r) => setTimeout(r, 25));
  }
  db.run("UPDATE project_documents SET extracted_text = ? WHERE project_id = ? AND doc_type = 'plan_set'", [SHEETS, id]);
  const f = gateFinding(id, BUSBAR);
  assert.deepEqual([f?.severity, f?.policy?.rule], ["blocker", "R10"], `setup: the live policy does not hold the busbar: ${JSON.stringify(f?.policy)}`);
  return id;
};
const overrideBusbar = (id: string) => ov.overrideReviewerBlocker(db, id, BUSBAR, { reason: "Engineer of record confirmed a 225 A bus by letter", by: OVERRIDER, userId: "" });

await check("(O1) POLICY LIVE, MUST-PASS: the busbar the policy HOLDS refuses staging; a named person's override releases it (who and why shown, the policy's record kept), staging proceeds, the approval lists the override as released and its run is allowed", async () => {
  const id = await liveHeldBusbarJob();
  // Held: Stage refuses at the reviewer gate, naming it, before any browser.
  fx.stubRunner(async () => { throw new Error("the run reached the bot: staging should have been refused"); });
  let refused: string[] | null = null;
  try { await repo.prepareSubmission(db, id); } catch (err) { refused = (err as { details?: { reviewerBlockers?: string[] } }).details?.reviewerBlockers ?? []; }
  const title = gateFinding(id, BUSBAR)!.title;
  assert.ok(refused && refused.some((t) => t === title), `staging was not refused on the busbar: ${JSON.stringify(refused)}`);
  // Released by a named person.
  await overrideBusbar(id);
  const f = gateFinding(id, BUSBAR)!;
  assert.equal(f.severity, "callout", "the override did not release the blocker the live policy holds");
  assert.equal(f.override?.by, OVERRIDER);
  assert.equal(f.policy?.rule, "R10", "the policy's own record of the hold was lost under the override");
  assert.equal(repo.reviewerGateReportFor(db, projectOf(id)).findings.some((x) => x.severity === "blocker"), false, "setup: another blocker holds the job");
  await tick();
  // The approval's released list names that override, and the policy-lowered list does not name the busbar.
  const approval = repo.createRunApproval(db, { projectId: id, track: "permit", approver: "A. Person", approverUserId: null, acknowledgements: fx.acknowledgeAll(id, null) });
  const row = db.get<{ released_overrides_json: string; policy_lowered_json: string }>("SELECT released_overrides_json, policy_lowered_json FROM portal_run_approvals WHERE id = ?", [approval.id])!;
  const released = JSON.parse(row.released_overrides_json) as Array<{ findingId: string; overrideId: string }>;
  assert.deepEqual(released.map((r) => r.findingId), [BUSBAR], row.released_overrides_json);
  assert.equal(released[0].overrideId, f.override?.id);
  assert.equal((JSON.parse(row.policy_lowered_json) as Array<{ findingId: string }>).some((l) => l.findingId === BUSBAR), false, "a HELD busbar was recorded as lowered by the policy");
  const { seen, declined, error } = await runWith(id, approval.id);
  assert.equal(error, "", "the run did not reach the final-submit decision");
  assert.equal(seen.autoSubmit, true, `an approval that saw the overridden gate was refused: ${declined.join(" | ")}`);
  assert.deepEqual(declined, []);
});

await check("(O2) POLICY LIVE, MUST-STOP: the same override recorded AFTER the approval does not let that run file: 'overridden since approval' names the busbar and the approval is burned", async () => {
  const id = await liveHeldBusbarJob();
  const approval = repo.createRunApproval(db, { projectId: id, track: "permit", approver: "A. Person", approverUserId: null, acknowledgements: fx.acknowledgeAll(id, null) });
  assert.equal(db.get<{ released_overrides_json: string }>("SELECT released_overrides_json FROM portal_run_approvals WHERE id = ?", [approval.id])!.released_overrides_json, "[]", "setup: nothing was released at the click");
  await tick();
  await overrideBusbar(id);
  assert.equal(gateFinding(id, BUSBAR)?.severity, "callout", "setup: the override releases it now");
  const { seen, declined, error } = await runWith(id, approval.id);
  assert.equal(error, "", "the run did not stage");
  assert.equal(seen.autoSubmit, false, "an override recorded after the approval let the run's final submit through");
  assert.ok(declined.some((r) => /blocker override not in force at the approval \(recorded after it, or void then\) released .*city\.elec\.sizing-busbar-120/.test(r)), declined.join(" | "));
  assert.ok(db.get<{ consumed_at: string | null }>("SELECT consumed_at FROM portal_run_approvals WHERE id = ?", [approval.id])?.consumed_at, "the approval survived its refused run");
});

finish("cite-policy S2");
