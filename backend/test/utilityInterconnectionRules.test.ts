// A UTILITY'S OWN INTERCONNECTION RULES, AS DATA, CHECKED ON THE REVIEW (owner's list of common
// rejections, 2026-12-03: meter collar / tap not accepted, disconnect distance from the meter, ringless
// meter base, transformer upgrade, meter clearance, site photos, homeowner email verification).
//
// Must pass: a rule's value is kept only when its quote states it (a person's word needs no quote); a
// plan that does what a cited rule refuses BLOCKS, an uncited one WARNS; an unmeasurable distance is a
// callout; transformer / clearance / email never hold; the rules are the reviewer's only (QC never asks
// them); the lookup drops a rule whose value is not in its words. Must exclude: no rule on file, an
// accepted method, a distance within the limit. Synthetic utility, pages and quotes only; no network.
//   npx tsx backend/test/utilityInterconnectionRules.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { REPO } from "./_isolate";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "util-rules-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.MOCK_PORTAL = "1";
delete process.env.ANTHROPIC_API_KEY;

const { buildReviewerReport } = await import("../src/reviewerEngine");
const UR = await import("../src/utilityRequirements");
const { utilityRequirementReadsOf } = await import("../src/utilityRequirementsResearch");
const { evaluateBaselineRules } = await import("../src/baselineRules");
const { statedDisconnectDistanceFt } = await import("../src/utilityInterconnectionRules");
const policyLive = await import("../src/checkPolicy");
const { UTILITY_REQUIREMENT_KEYS } = await import("../../shared/src/types");
import type { ProjectRecord, ReviewerFinding, UtilityApplicationRequirement, UtilityRequirementList } from "../../shared/src/types";

let failures = 0;
let passed = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); passed++; console.log(`  ok   - ${label}`); }
  catch (e) { failures++; console.log(`  FAIL - ${label}\n         ${(e as Error).message}`); }
};

const PAGE = "https://www.example-electric.example/interconnection";
// #510 S2: a rule holds only when it may block AND is verified or official (requirementMayHold); a seeded
// quoted rule warns (pinned below). The helper defaults to official so the rule checks keep their blockers.
function rule(raw: Record<string, unknown>, tier: "seeded" | "official" | "verified" = "official"): UtilityApplicationRequirement {
  const item = UR.sanitizeRequirement({ sourceName: "Example Electric interconnection page", sourceUrl: PAGE, whenMissing: "blocker", ...raw }, tier);
  assert.ok(item, `sanitized ${JSON.stringify(raw)}`);
  return item!;
}
const list = (...requirements: UtilityApplicationRequirement[]): UtilityRequirementList => ({ displayName: "Example Electric", requirements });

let n = 0;
function job(over: Partial<ProjectRecord> = {}, snap: Record<string, unknown> = {}): ProjectRecord {
  n++;
  return {
    id: `util-rules-${n}`, clientId: "client-x", homeownerName: "Synthetic Owner", projectAddress: "12 Example Ave",
    city: "Testville", state: "NV", zip: "89000", ahj: "City of Testville", utility: "Example Electric",
    accountNumber: "5550001234", meterNumber: "M123456", systemSizeDcKw: 8, systemSizeAcKw: 7.6,
    interconnectionMethod: "Load-side breaker", status: "pending",
    parserSnapshot: { moduleQty: "20", moduleWattage: "400", ...snap },
    ...over,
  } as unknown as ProjectRecord;
}
const find = (p: ProjectRecord, l: UtilityRequirementList, id: string, opts: Record<string, unknown> = {}): ReviewerFinding | undefined =>
  buildReviewerReport(p, { utilityRequirements: l, ...opts }).findings.find((f) => f.id === id);

const COLLAR_NO = "Meter collar adapters are not accepted for interconnection.";
const TAP_NO = "Line-side taps shall not be used on residential services.";
const DIST = "The AC disconnect must be located within 10 feet of the meter.";

console.log("\nthe rule's value is data the quote must state");
check("a limit is kept when the quote states the number, dropped when it does not", () => {
  assert.equal(rule({ key: "disconnect_distance_ft", limit: 10, quote: DIST }).limit, 10);
  assert.equal(rule({ key: "disconnect_distance_ft", limit: 25, quote: DIST }).limit, undefined);
});
check("'not accepted' is kept only when the quote negates it; a person's word needs no quote", () => {
  assert.equal(rule({ key: "meter_collar", accepted: false, quote: COLLAR_NO }).accepted, false);
  assert.equal(rule({ key: "meter_collar", accepted: false, quote: "Meter collar adapters are reviewed case by case." }).accepted, undefined);
  assert.equal(rule({ key: "meter_collar", accepted: false, quote: "", verifiedBy: "Synthetic Person" }, "verified").accepted, false);
});
check("a rule is the reviewer's only (gates reviewer), whatever the row says", () => {
  assert.deepEqual(rule({ key: "meter_collar", accepted: false, quote: COLLAR_NO, gates: ["qc"] }).gates, ["reviewer"]);
});
check("a cited 'not accepted' rule may block; its quote names the rule", () => {
  assert.equal(UR.requirementMayBlock(rule({ key: "meter_collar", accepted: false, quote: COLLAR_NO })), true);
  assert.equal(UR.requirementMayBlock(rule({ key: "meter_collar", accepted: false, quote: COLLAR_NO, whenMissing: "warning" })), false);
});

console.log("\non the gate");
check("a meter collar the utility's cited rule refuses BLOCKS; uncited, it warns", () => {
  const collarJob = job({ interconnectionMethod: "Meter collar adapter (meter socket adapter)" });
  const cited = find(collarJob, list(rule({ key: "meter_collar", accepted: false, quote: COLLAR_NO })), "reviewer.utility.meter-collar-not-accepted");
  assert.equal(cited?.severity, "blocker");
  assert.equal(cited?.category, "utility_nem");
  assert.match(cited?.codeReferences[0]?.note ?? "", /not accepted/);
  const uncited = find(collarJob, list(rule({ key: "meter_collar", accepted: false, quote: COLLAR_NO, whenMissing: "warning" })), "reviewer.utility.meter-collar-not-accepted");
  assert.equal(uncited?.severity, "warning");
});
check("#510 S2 MUST EXCLUDE: the same cited refusal on a SEEDED row warns (verified or official only) — through the check policy", () => {
  const collarJob = job({ interconnectionMethod: "Meter collar adapter (meter socket adapter)" });
  const seeded = find(collarJob, list(rule({ key: "meter_collar", accepted: false, quote: COLLAR_NO }, "seeded")), "reviewer.utility.meter-collar-not-accepted");
  // The rule weighs requirementMayBlock and states the item's tier; the policy lowers it, with a record
  // (policyFrom / policy) the approval sheet ticks and the 2b comparison reads.
  assert.equal(seeded?.severity, "blocker", "the rule's own weight (requirementMayBlock)");
  assert.equal(seeded?.policyFacts?.checklistTier, "seeded");
  assert.match(seeded?.message ?? "", /not yet verified by a person or read from the utility's official page/);
  policyLive.applyPolicyLive([seeded!], { profileKey: "", editions: [], judgingDay: "2026-12-03" });
  assert.equal(seeded!.severity, "warning", JSON.stringify(seeded!.policy));
  assert.equal(seeded!.policyFrom, "blocker");
});
check("MUST EXCLUDE: a load-side job, or a utility that accepts collars, says nothing about collars", () => {
  assert.equal(find(job(), list(rule({ key: "meter_collar", accepted: false, quote: COLLAR_NO })), "reviewer.utility.meter-collar-not-accepted"), undefined);
  const accepts = rule({ key: "meter_collar", accepted: true, quote: "Meter collar adapters are accepted." });
  assert.equal(find(job({ interconnectionMethod: "Meter collar adapter" }), list(accepts), "reviewer.utility.meter-collar-not-accepted"), undefined);
});
check("a line-side tap the utility refuses is flagged; a load-side job is not", () => {
  const l = list(rule({ key: "line_side_tap", accepted: false, quote: TAP_NO }));
  assert.equal(find(job({ interconnectionMethod: "Supply-side tap (line side)" }), l, "reviewer.utility.line-side-tap-not-accepted")?.severity, "blocker");
  assert.equal(find(job(), l, "reviewer.utility.line-side-tap-not-accepted"), undefined);
});
check("the disconnect distance: beyond the limit is flagged, within is silent, unstated is a callout", () => {
  const l = list(rule({ key: "disconnect_distance_ft", limit: 10, quote: DIST }));
  const far = find(job({}, { planSetExtractedText: "AC DISCONNECT LOCATED 25 FT FROM UTILITY METER" }), l, "reviewer.utility.disconnect-too-far-from-meter");
  assert.equal(far?.severity, "blocker");
  assert.match(far!.message, /25 ft/);
  assert.equal(find(job({ disconnectWithin10ft: "no" } as Partial<ProjectRecord>), l, "reviewer.utility.disconnect-too-far-from-meter")?.severity, "blocker");
  const near = job({}, { planSetExtractedText: "AC DISCONNECT WITHIN 5' OF METER" });
  assert.equal(find(near, l, "reviewer.utility.disconnect-too-far-from-meter"), undefined);
  assert.equal(find(near, l, "reviewer.utility.disconnect-distance-unknown"), undefined);
  assert.equal(find(job(), l, "reviewer.utility.disconnect-distance-unknown")?.severity, "callout");
});
check("the distance reader takes the number between the disconnect and the meter", () => {
  assert.equal(statedDisconnectDistanceFt("AC DISCONNECT LOCATED 25 FT FROM UTILITY METER"), 25);
  assert.equal(statedDisconnectDistanceFt("UTILITY METER, 8' TO AC DISCONNECT"), 8);
  assert.equal(statedDisconnectDistanceFt("36\" FIRE SETBACK FROM RIDGE"), null);
});
check("a ringless meter base the utility refuses is flagged when the package shows one", () => {
  const l = list(rule({ key: "ringless_meter_base", accepted: false, quote: "Ringless meter bases are not permitted and must be replaced." }));
  assert.ok(find(job({}, { planSetExtractedText: "EXISTING 200A RINGLESS METER BASE" }), l, "reviewer.utility.ringless-meter-base"));
  assert.equal(find(job(), l, "reviewer.utility.ringless-meter-base"), undefined);
});
check("over the transformer review size: a WARNING, never a blocker; under it, silent", () => {
  const l = list(rule({ key: "transformer_review_kw", limit: 25, quote: "Systems over 25 kW AC require a transformer review." }));
  assert.equal(find(job({ systemSizeAcKw: 30 } as Partial<ProjectRecord>), l, "reviewer.utility.transformer-review")?.severity, "warning");
  assert.equal(find(job(), l, "reviewer.utility.transformer-review"), undefined);
});
check("meter clearance and homeowner email verification are callouts only", () => {
  const l = list(
    rule({ key: "meter_clearance_in", limit: 36, quote: "Maintain 36 inches of clearance in front of the meter." }),
    rule({ key: "homeowner_email_verification", quote: "The customer will receive an email to verify the application." }),
  );
  const ids = buildReviewerReport(job(), { utilityRequirements: l }).findings;
  assert.equal(ids.find((f) => f.id === "reviewer.utility.meter-clearance")?.severity, "callout");
  assert.equal(ids.find((f) => f.id === "reviewer.utility.homeowner-email-verification")?.severity, "callout");
});
check("site photos: missing warns or blocks per the rule; an uploaded site photo answers it", () => {
  const l = list(rule({ key: "site_photos", quote: "Include photos of the site and existing equipment." }));
  assert.equal(find(job(), l, "reviewer.utility.site-photos")?.severity, "blocker");
  assert.equal(find(job(), l, "reviewer.utility.site-photos", { uploadedDocTypes: ["site_photo"] }), undefined);
});
check("MUST EXCLUDE: the standalone review gate and a utility with no rules say none of this", () => {
  const l = list(rule({ key: "meter_collar", accepted: false, quote: COLLAR_NO }));
  assert.equal(find(job({ status: "review_only", interconnectionMethod: "Meter collar adapter" } as Partial<ProjectRecord>), l, "reviewer.utility.meter-collar-not-accepted"), undefined);
  assert.equal(find(job({ interconnectionMethod: "Meter collar adapter" }), list(), "reviewer.utility.meter-collar-not-accepted"), undefined);
});
check("QC never asks an interconnection rule or site photos (gates reviewer: uploads are the reviewer's to read)", () => {
  const l = list(rule({ key: "meter_collar", accepted: false, quote: COLLAR_NO }), rule({ key: "disconnect_distance_ft", limit: 10, quote: DIST }), rule({ key: "site_photos", quote: "Include photos of the site and existing equipment." }), rule({ key: "one_line", quote: "Include a single-line diagram." }));
  assert.deepEqual(l.requirements.find((r) => r.key === "site_photos")?.gates, ["reviewer"]);
  const results = evaluateBaselineRules({ utility: "Example Electric", state: "NV" } as never, undefined, undefined, { requirements: l } as never);
  const text = JSON.stringify(results);
  assert.match(text, /SLD\/3-line/, "control: QC does read this list (a one-line is a package item)");
  assert.ok(!text.match(/meter collar|disconnect distance|site \/ equipment photos/i), text.slice(0, 300));
});

console.log("\nthe lookup finds rules itself, only with their value in the words");
check("a rule read keeps its value when the quote states it; one whose value is not in its words is dropped", () => {
  const { reads, dropped } = utilityRequirementReadsOf([
    { key: "disconnect_distance_ft", limit: 10, sourceUrl: PAGE, quote: DIST },
    { key: "transformer_review_kw", limit: 50, sourceUrl: PAGE, quote: "Systems over 25 kW AC require a transformer review." },
    { key: "meter_collar", accepted: false, sourceUrl: PAGE, quote: COLLAR_NO },
  ], [PAGE], true);
  assert.deepEqual(reads.map((r) => [r.key, r.limit ?? r.accepted]), [["disconnect_distance_ft", 10], ["meter_collar", false]]);
  assert.ok(dropped.some((d) => /transformer_review_kw: its value/.test(d)), dropped.join("; "));
});

console.log("\nthe panel");
check("the panel names every kind and sends a rule's value", () => {
  const sandbox: Record<string, unknown> = { URL };
  sandbox.window = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(REPO, "frontend/utility-requirements.js"), "utf8"), sandbox);
  const P = sandbox.UtilityRequirements as { KEYS: string[]; formPayload: (v: Record<string, string>) => { ok: boolean; reason?: string; body?: { requirements: Array<Record<string, unknown>> } } };
  assert.deepEqual([...P.KEYS].sort(), [...UTILITY_REQUIREMENT_KEYS].sort());
  const ok = P.formPayload({ key: "disconnect_distance_ft", whenMissing: "blocker", sourceUrl: PAGE, quote: DIST, value: "10" });
  assert.equal(ok.body?.requirements[0].limit, 10);
  assert.equal(P.formPayload({ key: "meter_collar", whenMissing: "blocker", sourceUrl: PAGE, quote: COLLAR_NO, value: "no" }).body?.requirements[0].accepted, false);
  assert.equal(P.formPayload({ key: "disconnect_distance_ft", whenMissing: "blocker", sourceUrl: PAGE, quote: DIST, value: "" }).ok, false);
});

console.log(`\n${passed} passed, ${failures} failed`);
if (failures) process.exit(1);
