// COMMON PERMIT REJECTIONS ON THE REVIEW (owner's list, 2026-12-03): 10 "owner, applicant or address
// mismatch", 11 "owner signature or authorization missing", 16 "revision format (clouding…)".
//
// Must pass: a plan set naming another property's address warns; a resubmittal with no revision mark
// warns; an AHJ that asks for owner authorization, with none in the package, warns. Must exclude: the
// job's address on the plan (with or without a suffix), an image-only plan set, a first filing, a
// clouded resubmittal, an authorization in the package, the standalone gate. Synthetic data only.
//   npx tsx backend/test/planSetConsistencyChecks.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-consistency-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.MOCK_PORTAL = "1";
delete process.env.ANTHROPIC_API_KEY;

const { buildReviewerReport } = await import("../src/reviewerEngine");
const C = await import("../src/planSetConsistencyChecks");
const { allAhjProcessProfiles, findAhjProcessProfile } = await import("../src/processProfiles");
import type { ProjectRecord, ReviewerFinding } from "../../shared/src/types";

let failures = 0;
let passed = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); passed++; console.log(`  ok   - ${label}`); }
  catch (e) { failures++; console.log(`  FAIL - ${label}\n         ${(e as Error).message}`); }
};

const SHEET = "PV-1 SITE PLAN. SCALE 1/8\" = 1'-0\". 200A MAIN SERVICE PANEL. 36 IN FIRE SETBACK. ".repeat(4);
const ENGINEER = "DESIGNED BY EXAMPLE ENGINEERING, 500 OFFICE PARK DR, SAMPLETOWN.";
let n = 0;
function job(over: Partial<ProjectRecord> = {}, planText = ""): ProjectRecord {
  n++;
  return {
    id: `plan-consistency-${n}`, clientId: "client-x", homeownerName: "Synthetic Owner", projectAddress: "925 N Example St, Testville, OR 97000",
    city: "Testville", state: "OR", zip: "97000", ahj: "City of Testville", utility: "Example Electric",
    accountNumber: "5550001234", meterNumber: "M123456", systemSizeDcKw: 8, systemSizeAcKw: 7.6,
    interconnectionMethod: "Load-side breaker", status: "parsed",
    parserSnapshot: { moduleQty: "20", moduleWattage: "400", planSetExtractedText: planText },
    ...over,
  } as unknown as ProjectRecord;
}
const find = (p: ProjectRecord, id: string): ReviewerFinding | undefined => buildReviewerReport(p, {}).findings.find((f) => f.id === id);
const ADDR = "reviewer.plan.address-differs";
const REV = "reviewer.plan.revision-unmarked";

console.log("\nthe plan set's address");
check("a plan set naming another property (and the engineer's office) warns, quoting what it names", () => {
  const f = find(job({}, `${SHEET} PROJECT: 77 ELSEWHERE RD, TESTVILLE OR. ${ENGINEER}`), ADDR);
  assert.equal(f?.severity, "warning");
  assert.match(f!.message, /77 ELSEWHERE RD/);
});
check("MUST EXCLUDE: the job's address on the plan, in full, abbreviated differently or with no suffix", () => {
  assert.equal(find(job({}, `${SHEET} PROJECT: 925 NORTH EXAMPLE STREET. ${ENGINEER}`), ADDR), undefined);
  assert.equal(find(job({}, `${SHEET} PROJECT: 925 N. EXAMPLE ST. ${ENGINEER}`), ADDR), undefined);
  assert.equal(find(job({}, `${SHEET} SITE: 925 N EXAMPLE\nTESTVILLE OR. ${ENGINEER}`), ADDR), undefined);
});
check("MUST EXCLUDE: an image-only plan set (no text), or ratings that look like numbers, say nothing", () => {
  assert.equal(find(job({}, ""), ADDR), undefined);
  assert.equal(C.planAddressAgreement("925 N Example St", "200 A MAIN BREAKER. 36 IN SETBACK").agreement, "unknown");
});

console.log("\na resubmittal's revision marks");
check("a job answering a correction whose plan set shows no revision mark warns", () => {
  const f = find(job({ status: "ready_to_resubmit" } as Partial<ProjectRecord>, `${SHEET} 925 N EXAMPLE ST. REV 0 INITIAL DESIGN`), REV);
  assert.equal(f?.severity, "warning");
  assert.match(f!.designTeamAction, /seal/);
});
check("MUST EXCLUDE: a first filing, a clouded / delta / REV 1 resubmittal, an image-only one", () => {
  assert.equal(find(job({}, `${SHEET} 925 N EXAMPLE ST. REV 0`), REV), undefined);
  for (const mark of ["REV 1 PER CITY COMMENTS", "Δ1 REVISED PER COMMENTS", "REVISION CLOUD AROUND CHANGES", "REV B"]) {
    assert.equal(find(job({ status: "waiting_on_designer" } as Partial<ProjectRecord>, `${SHEET} 925 N EXAMPLE ST. ${mark}`), REV), undefined, mark);
  }
  assert.equal(find(job({ status: "ready_to_resubmit" } as Partial<ProjectRecord>, ""), REV), undefined);
  assert.ok(!C.showsRevisionMark("REV 0 INITIAL"));
});

console.log("\nowner authorization the AHJ asks for");
check("an AHJ whose profile asks for owner authorization, none in the package: a WARNING; one in it: no finding", () => {
  // Any shipped profile that flags it (the check reads the flag, never the place).
  const flagged = allAhjProcessProfiles().find((p) => p.requiresCustomerSignature && /^[A-Za-z .'-]+$/.test(p.ahj));
  assert.ok(flagged, "a shipped profile flags owner authorization");
  const base = { ahj: flagged!.ahj, state: flagged!.state } as Partial<ProjectRecord>;
  assert.ok(findAhjProcessProfile(job(base))?.requiresCustomerSignature, "the synthetic job resolves to the flagged profile");
  assert.equal(find(job(base), "reviewer.profile.customer-signature")?.severity, "warning");
  assert.equal(find(job(base, `${SHEET} OWNER AUTHORIZATION SIGNED BY THE PROPERTY OWNER`), "reviewer.profile.customer-signature"), undefined);
});
check("MUST EXCLUDE: the standalone review gate says none of the plan checks", () => {
  const p = job({ status: "review_only" } as Partial<ProjectRecord>, `${SHEET} PROJECT: 77 ELSEWHERE RD. ${ENGINEER}`);
  assert.equal(find(p, ADDR), undefined);
});

console.log(`\n${passed} passed, ${failures} failed`);
if (failures) process.exit(1);
