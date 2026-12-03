// COMMON UTILITY REJECTIONS ON THE REVIEW (owner's list, 2026-12-03): "account or meter number
// mismatch", "service address mismatch", "lessor / authorized agent info missing (TPO / lease)".
//
// The approval sheet compared the filing's account number, meter number and service address with the
// bill's readings; the reviewer gate said nothing, and nothing checked a lease / PPA job for its system
// owner's details. Now one module (billCrossChecks.ts) makes the comparisons and both read it.
//
// Must pass: each mismatch is a utility_nem WARNING on the gate, masked to the last 4 (rule 2); a TPO
// job with no owner details in the package warns. Must exclude: matching values, a blank on either
// side, customer-owned / unanswered ownership, a TPO package that names the lessor, and the standalone
// gate stay silent. Synthetic data only; scratch DB; no network.
//   npx tsx backend/test/billCrossChecks.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bill-xcheck-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.MOCK_PORTAL = "1";
delete process.env.ANTHROPIC_API_KEY;

const { buildReviewerReport } = await import("../src/reviewerEngine");
const X = await import("../src/billCrossChecks");
const { findingHoldScope } = await import("../src/gateScope");
import type { ProjectRecord, ReviewerFinding } from "../../shared/src/types";

let failures = 0;
let passed = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); passed++; console.log(`  ok   - ${label}`); }
  catch (e) { failures++; console.log(`  FAIL - ${label}\n         ${(e as Error).message}`); }
};

const ACCOUNT = "5550001234";
const METER = "M7788123";
let n = 0;
function job(over: Partial<ProjectRecord> = {}, snap: Record<string, unknown> = {}): ProjectRecord {
  n++;
  return {
    id: `bill-x-${n}`, clientId: "client-x", homeownerName: "Synthetic Owner", projectAddress: "925 N Example St, Testville, OR 97000",
    city: "Testville", state: "OR", zip: "97000", ahj: "City of Testville", utility: "Example Electric",
    accountNumber: ACCOUNT, meterNumber: METER, systemSizeDcKw: 8, systemSizeAcKw: 7.6,
    interconnectionMethod: "Load-side breaker", status: "pending",
    parserSnapshot: { moduleQty: "20", moduleWattage: "400", ...snap },
    ...over,
  } as unknown as ProjectRecord;
}
const find = (p: ProjectRecord, id: string, opts = {}): ReviewerFinding | undefined => buildReviewerReport(p, opts).findings.find((f) => f.id === id);
const ACC = "reviewer.utility.account-differs-from-bill";
const MET = "reviewer.utility.meter-differs-from-bill";
const ADR = "reviewer.utility.service-address-differs-from-bill";
const TPO = "reviewer.utility.third-party-owner-details-missing";

console.log("\nthe comparisons");
check("account numbers compare by digits; meter numbers by letters and digits; a blank is unknown", () => {
  assert.equal(X.billNumberAgreement("accountNumber", "555-000-1234", "5550001234"), "match");
  assert.equal(X.billNumberAgreement("accountNumber", "5550001234", "5550001235"), "mismatch");
  assert.equal(X.billNumberAgreement("meterNumber", "m 7788-123", "M7788123"), "match");
  assert.equal(X.billNumberAgreement("meterNumber", "", "M7788123"), "unknown");
  assert.equal(X.billNumberAgreement("accountNumber", "5550001234", ""), "unknown");
});
check("addresses compare by street number and street name; a missing part is unknown, never a mismatch", () => {
  assert.equal(X.serviceAddressAgreement("925 N Example St, Testville", "925 North Example Street"), "match");
  assert.equal(X.serviceAddressAgreement("925 N Example St", "77 Elsewhere Rd"), "mismatch");
  assert.equal(X.serviceAddressAgreement("925 N Example St", "927 N Example St"), "mismatch");
  assert.equal(X.serviceAddressAgreement("925 N Example St", "Example St"), "unknown");
  assert.equal(X.serviceAddressAgreement("", "925 N Example St"), "unknown");
});
check("third-party ownership: lease, PPA and third-party owned are; customer-owned, cash and blank are not", () => {
  for (const v of ["Lease", "PPA", "Third-Party Owned", "third-party-owned", "Power Purchase Agreement", "leased"]) assert.ok(X.isThirdPartyOwned(v), v);
  for (const v of ["Customer-Owned", "customer-owned", "Cash", "Loan", "", "Homeowner owned"]) assert.ok(!X.isThirdPartyOwned(v), v);
});

console.log("\non the gate");
check("an account number that differs from the bill warns, on the utility filing, masked to the last 4", () => {
  const f = find(job({}, { ubAccountNumber: "5550009999" }), ACC);
  assert.ok(f);
  assert.equal(f!.severity, "warning");
  assert.equal(f!.category, "utility_nem");
  assert.equal(findingHoldScope(f!), "nem");
  assert.match(f!.message, /•••• 1234/);
  assert.match(f!.message, /•••• 9999/);
  const all = JSON.stringify(f);
  assert.ok(!all.includes(ACCOUNT) && !all.includes("5550009999"), "rule 2: the full number is never shown");
});
check("a meter number that differs from the bill warns, masked", () => {
  const f = find(job({}, { ubMeterNumber: "M7788999" }), MET);
  assert.ok(f);
  assert.equal(f!.severity, "warning");
  assert.ok(!JSON.stringify(f).includes(METER));
});
check("a service address that differs from the bill's warns and quotes both", () => {
  const f = find(job({}, { ubServiceAddress: "77 Elsewhere Rd, Testville, OR 97000" }), ADR);
  assert.ok(f);
  assert.equal(f!.severity, "warning");
  assert.match(f!.message, /77 Elsewhere Rd/);
  assert.match(f!.message, /925 N Example St/);
});
check("MUST EXCLUDE: matching bill readings, or no bill reading, say nothing", () => {
  const same = job({}, { ubAccountNumber: "555-000-1234", ubMeterNumber: "M7788123", ubServiceAddress: "925 North Example Street, Testville" });
  for (const id of [ACC, MET, ADR]) assert.equal(find(same, id), undefined, id);
  for (const id of [ACC, MET, ADR]) assert.equal(find(job(), id), undefined, `no bill: ${id}`);
});
check("MUST EXCLUDE: a blank account on the job is the core check's to say, not a mismatch", () => {
  assert.equal(find(job({ accountNumber: "" }, { ubAccountNumber: "5550009999" }), ACC), undefined);
});
check("a lease job with no system owner / agent details in the package warns", () => {
  const f = find(job({ ownershipModel: "Lease" }), TPO);
  assert.ok(f);
  assert.equal(f!.severity, "warning");
  assert.equal(f!.category, "utility_nem");
});
check("MUST EXCLUDE: a lease job whose package names the lessor, a customer-owned job, an unanswered one", () => {
  const named = job({ ownershipModel: "Lease" }, { planSetExtractedText: "SYSTEM OWNER (LESSOR): EXAMPLE SOLAR LEASING LLC" });
  assert.equal(find(named, TPO), undefined);
  const viaDocs = job({ ownershipModel: "PPA" });
  assert.equal(find(viaDocs, TPO, { documentTexts: [{ label: "Authorization letter", text: "Letter of Authorization: the customer authorizes Example Agent to act" }] }), undefined);
  assert.equal(find(job({ ownershipModel: "Customer-Owned" }), TPO), undefined);
  assert.equal(find(job({ ownershipModel: "" }), TPO), undefined);
});
check("MUST EXCLUDE: a job with no utility application (no utility named) says none of these", () => {
  const noUtility = job({ utility: "", ownershipModel: "Lease" }, { ubAccountNumber: "5550009999", ubMeterNumber: "M0000001", ubServiceAddress: "77 Elsewhere Rd" });
  for (const id of [ACC, MET, ADR, TPO]) assert.equal(find(noUtility, id), undefined, id);
});
check("MUST EXCLUDE: the standalone review gate (no application filed) says none of these", () => {
  const standalone = job({ status: "review_only", ownershipModel: "Lease" } as Partial<ProjectRecord>, { ubAccountNumber: "5550009999", ubServiceAddress: "77 Elsewhere Rd" });
  for (const id of [ACC, ADR, TPO]) assert.equal(find(standalone, id), undefined, id);
});

console.log(`\n${passed} passed, ${failures} failed`);
if (failures) process.exit(1);
