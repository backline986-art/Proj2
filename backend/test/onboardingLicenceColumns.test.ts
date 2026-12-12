// LICENCES SENT ON THE COMPANY SETUP PAGE FILL THE NAMED LICENCE COLUMNS WHEN STAFF ACCEPT THEM (#730).
//
// A client types its contractor, electrical contractor and supervising electrician licences on the
// setup page; staff press Accept all. Before #730 they landed only in State licences, so the staging
// CCB gate (repository.prepareSubmission → clients.stagingNeedsNamedContractorLicence) still refused
// with needs_ccb and staff retyped what the client had sent.
//
//   MUST PASS    — accepted licences of a state + kind that has a named column (clients.
//                  NAMED_LICENCE_COLUMNS, data) fill that column and its expiry; the supervising
//                  electrician's name has its own setup box; the staging gate then passes.
//   MUST PASS    — a column already holding a DIFFERENT number is never overwritten: a pending
//                  proposal goes to a person, and only their accept writes it.
//   MUST EXCLUDE — a licence of a state with no named column fills nothing (State licences only).
//
//   npx tsx backend/test/onboardingLicenceColumns.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";

process.env.SESSION_ENCRYPTION_KEY = process.env.SESSION_ENCRYPTION_KEY || "onboarding-test-key-not-a-real-secret-0123";
process.env.PUBLIC_BASE_URL = "https://keelix.example.test";
delete process.env.STAFF_ALERT_TO;
delete process.env.STAFF_ALERT_WEBHOOK_URL;

const { openDatabase } = await import("../src/db");
const { createClient, getClient, licenceFor, NAMED_LICENCE_COLUMNS, stagingNeedsNamedContractorLicence } = await import("../src/clients");
const ob = await import("../src/clientOnboarding");

let failures = 0;
let total = 0;
const check = (label: string, fn: () => void): void => {
  total++;
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (e) { failures++; console.error(`  FAIL - ${label}\n         ${(e as Error).message}`); }
};

const db = await openDatabase();
// The state whose contractor licence has a named column comes from the DATA table, not a literal here.
const NAMED = NAMED_LICENCE_COLUMNS.find((c) => c.kind === "contractor")!.state;
const OTHER = "ZZ"; // a state with no named column

const submitAndAcceptAll = (clientId: string, fields: Record<string, unknown>): void => {
  const link = ob.mintOnboardingLink(db, clientId, { createdBy: "Pat Operator" });
  ob.submitOnboarding(db, link.token, { fields });
  ob.decideOnboardingProposals(db, clientId, { accept: ob.pendingOnboardingProposalIds(db, clientId) }, "Pat Operator");
};

check("the setup page asks for the supervising electrician's name, in the licences group", () => {
  const c = createClient(db, { companyName: "Page Check Solar (TEST)" });
  const link = ob.mintOnboardingLink(db, c.id, { createdBy: "Pat Operator" });
  const f = ob.getOnboardingPublic(db, link.token).fields.find((x) => x.key === "electricalSupervisorName");
  assert.ok(f, "no Supervising electrician name box");
  assert.equal(f!.group, "licences");
});

const fresh = createClient(db, { companyName: "Juniper Gap Solar (TEST)", businessState: NAMED });
check("before: a client with only typed licences pending is refused by the staging gate", () => {
  assert.equal(stagingNeedsNamedContractorLicence(getClient(db, fresh.id), NAMED), true);
});

submitAndAcceptAll(fresh.id, {
  stateLicenses: [
    { state: NAMED, kind: "contractor", number: "QX-1001", expires: "2028-03-31" },
    { state: NAMED, kind: "electrical_contractor", number: "QX-1003C" },
    { state: NAMED, kind: "master_electrician", number: "QX-1002S" },
    { state: OTHER, kind: "contractor", number: "ZZ-777" },
  ],
  electricalSupervisorName: "Robin Sparkwell",
});

check("accept all: the contractor, electrical, electrician and supervisor fields are filled from the setup answers", () => {
  const c = getClient(db, fresh.id);
  assert.equal(c.ccbLicenseNumber, "QX-1001");
  assert.equal(c.ccbExpiration, "2028-03-31");
  assert.equal(c.electricalLicenseNumber, "QX-1003C");
  assert.equal(c.electricianLicenseNumber, "QX-1002S");
  assert.equal(c.electricalSupervisorName, "Robin Sparkwell");
  assert.equal(c.stateLicenses!.length, 4, "the licences also stay in State licences");
});

check("after: the staging gate (needs_ccb) no longer fires, and the licence reader answers the column", () => {
  const c = getClient(db, fresh.id);
  assert.equal(stagingNeedsNamedContractorLicence(c, NAMED), false);
  assert.equal(licenceFor(c, NAMED, { track: "building" }).number, "QX-1001");
  assert.equal(licenceFor(c, NAMED, "master_electrician").holder, "Robin Sparkwell");
});

check("a licence of a state with no named column fills no column (it stays in State licences only)", () => {
  const c = createClient(db, { companyName: "Elsewhere Solar (TEST)", businessState: OTHER });
  submitAndAcceptAll(c.id, { stateLicenses: [{ state: OTHER, kind: "contractor", number: "ZZ-888" }, { state: OTHER, kind: "electrical_contractor", number: "ZZ-889" }] });
  const after = getClient(db, c.id);
  assert.equal(after.ccbLicenseNumber, "");
  assert.equal(after.electricalLicenseNumber, "");
  assert.deepEqual(after.stateLicenses!.map((l) => l.number).sort(), ["ZZ-888", "ZZ-889"]);
  assert.equal(stagingNeedsNamedContractorLicence(after, OTHER), false, "another state's job is not asked for a CCB");
});

const held = createClient(db, { companyName: "Held Number Solar (TEST)", businessState: NAMED, ccbLicenseNumber: "QX-5000", ccbExpiration: "2027-01-31" } as never);
check("a different number than the one on file is NOT overwritten: it waits for a person as a proposal", () => {
  submitAndAcceptAll(held.id, { stateLicenses: [{ state: NAMED, kind: "contractor", number: "QX-6000", expires: "2029-06-30" }] });
  const c = getClient(db, held.id);
  assert.equal(c.ccbLicenseNumber, "QX-5000", "the stored number was overwritten");
  assert.equal(c.ccbExpiration, "2027-01-31", "the stored expiry was overwritten");
  const pending = ob.listOnboardingProposals(db, held.id).proposals.filter((p) => p.status === "pending");
  const num = pending.find((p) => p.field === "ccbLicenseNumber");
  assert.ok(num, "no proposal for the differing number");
  assert.equal(num!.proposed, "QX-6000");
  assert.equal(num!.current, "QX-5000");
  assert.ok(pending.find((p) => p.field === "ccbExpiration"), "no proposal for the differing expiry");
});

check("a person's accept of that proposal writes it", () => {
  ob.decideOnboardingProposals(db, held.id, { accept: ob.pendingOnboardingProposalIds(db, held.id) }, "Pat Operator");
  const c = getClient(db, held.id);
  assert.equal(c.ccbLicenseNumber, "QX-6000");
  assert.equal(c.ccbExpiration, "2029-06-30");
});

check("the same number already on file only fills a blank expiry", () => {
  const c0 = createClient(db, { companyName: "Same Number Solar (TEST)", businessState: NAMED, ccbLicenseNumber: "QX-7000" } as never);
  submitAndAcceptAll(c0.id, { stateLicenses: [{ state: NAMED, kind: "contractor", number: "qx 7000", expires: "2028-12-31" }] });
  const c = getClient(db, c0.id);
  assert.equal(c.ccbLicenseNumber, "QX-7000");
  assert.equal(c.ccbExpiration, "2028-12-31");
  assert.equal(ob.pendingOnboardingProposalIds(db, c0.id).length, 0, "a same-number licence raised a conflict");
});

check("two different numbers of one column in one accept fill nothing (a person picks)", () => {
  const c0 = createClient(db, { companyName: "Two Numbers Solar (TEST)", businessState: NAMED });
  submitAndAcceptAll(c0.id, { stateLicenses: [{ state: NAMED, kind: "contractor", number: "QX-8001" }, { state: NAMED, kind: "contractor", number: "QX-8002" }] });
  assert.equal(getClient(db, c0.id).ccbLicenseNumber, "");
});

console.log(failures === 0 ? `\nonboardingLicenceColumns: all ${total} checks passed.` : `\nonboardingLicenceColumns: ${failures}/${total} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
