// A VISION VERDICT THAT CONFIRMS THE ITEM CLEARS THE FINDING (#516).
//
// The reviewer strictness run found confirmed findings left on the list: vision answered "present,
// page 6: module and microinverter spec tables" and "Equipment schedule incomplete" was still listed,
// lowered to a callout (9 of 9 jobs; the labels finding 3 of 3). A confirming verdict that cites its
// page now clears it (severity "pass"), the verdict kept on it as the evidence.
//
//   MUST-PASS    present + high (or medium) + page cited: the finding leaves the blocker, warning AND
//                callout counts; the verdict stays on it; the relax from blocker is still recorded
//                (visionRelaxedFrom, what staging and Approve audit, #226).
//   MUST-EXCLUDE a low-confidence verdict, a negative verdict, or one with no page cited does not clear
//                it. A measured finding is never touched.
//
// Fixtures are SYNTHETIC findings and verdicts. No database, no LLM, no network.
//
// Run: npx tsx backend/test/visionConfirmClears.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import type { ReviewerFinding, ReviewerVisionVerdict } from "../../shared/src/types";
import { applyVerdict, visionCitesPage, visionRelaxedBlockers } from "../src/reviewerVision";

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const finding = (id: string, severity: ReviewerFinding["severity"], title: string): ReviewerFinding => ({
  id, severity, category: "electrical", title,
  message: `${title}.`, cityFeedback: "Provide it on the plans.", designTeamAction: "Add it to the plan set.",
  evidenceNeeded: ["The item on the sheet"], codeReferences: [], installerCallout: false,
});
const verdict = (over: Partial<ReviewerVisionVerdict> = {}): ReviewerVisionVerdict => ({
  checked: true, present: true, confidence: "high", page: 6,
  observed: "Module and microinverter spec tables on page 6", note: "", question: "q", ...over,
});
const counts = (fs: ReviewerFinding[]) => ({
  blocker: fs.filter((f) => f.severity === "blocker").length,
  warning: fs.filter((f) => f.severity === "warning").length,
  callout: fs.filter((f) => f.severity === "callout").length,
});

const SPECS = finding("city.elec.equipment-specs-incomplete", "blocker", "Equipment schedule/spec package incomplete");
const LABELS = finding("city.elec.labels-missing", "warning", "PV label schedule not shown");

check("MUST-PASS (#516's example): 'present, page 6: spec tables' clears the equipment finding from every count", () => {
  const out = applyVerdict(SPECS, verdict());
  assert.equal(out.severity, "pass");
  assert.deepEqual(counts([out]), { blocker: 0, warning: 0, callout: 0 });
  assert.equal(out.visionVerification?.page, 6, "the confirmation is not kept as evidence");
  assert.match(out.visionVerification!.observed, /spec tables/);
  assert.equal(out.evidenceStatus, "verified");
  assert.match(out.designTeamAction, /page 6\): nothing to correct/);
  assert.equal(out.visionRelaxedFrom, "blocker", "the relax from blocker must stay recorded for the stage/Approve audit");
  assert.deepEqual(visionRelaxedBlockers({ findings: [out] } as never).map((f) => f.id), [SPECS.id]);
});
check("MUST-PASS: a medium-confidence confirmation of a warning (the placard) clears it too", () => {
  const out = applyVerdict(LABELS, verdict({ confidence: "medium", page: 12, observed: "Power-source directory placard, page 12" }));
  assert.equal(out.severity, "pass");
  assert.equal(out.visionRelaxedFrom, "warning");
});
check("MUST-EXCLUDE: a low-confidence 'present' does not clear it", () => {
  const out = applyVerdict(SPECS, verdict({ confidence: "low" }));
  assert.equal(out.severity, "blocker");
  assert.equal(out.visionRelaxedFrom, undefined);
});
check("MUST-EXCLUDE: a 'present' with no page cited does not clear it (relaxed to a visible callout at most)", () => {
  assert.equal(visionCitesPage({ page: 0 }), false);
  assert.equal(visionCitesPage({ page: Number.NaN }), false);
  const out = applyVerdict(SPECS, verdict({ page: 0 }));
  assert.notEqual(out.severity, "pass");
  assert.equal(out.severity, "callout");
});
check("MUST-EXCLUDE: a negative or unchecked verdict changes nothing", () => {
  assert.equal(applyVerdict(LABELS, verdict({ present: false })).severity, "warning");
  assert.equal(applyVerdict(LABELS, verdict({ checked: false })).severity, "warning");
});
check("MUST-EXCLUDE: a measured finding is never cleared by 'it is on the sheet'", () => {
  const dc = finding("city.elec.dc-size-mismatch", "blocker", "DC size does not match the module count");
  const out = applyVerdict(dc, verdict());
  assert.equal(out.severity, "blocker");
  assert.equal(out.visionRelaxedFrom, undefined);
});

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nvisionConfirmClears: all checks passed");
