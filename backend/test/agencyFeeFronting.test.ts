// KEELIX FRONTS AGENCY FEES AND BILLS THEM BACK AT COST (owner 2026-12-12: "I would yeah for speed").
//
//   CLIENT CHOICE  a client set to "Keelix fronts" makes a fee with no login agreement ours to re-bill
//                  ('keelix-pays'); "client card" makes it the client's; a login stating an agreement for
//                  the door the track filed through wins; with no login at all (Keelix's own NEM account)
//                  the client's choice answers; unset changes nothing. The statement stops listing
//                  logins without an agreement once the client's choice covers them.
//   CLOSED LOOP    prepaid credits never pay a pass-through line: a statement with only fees we fronted
//                  spends none, a statement with both spends credits on our own fee only, and the
//                  tripwire refuses lines whose credits exceed our own fees.
//   THE BOOKS      the pass-through report keeps fronted fees apart from revenue.
//
// KILL TESTS: drop the clientChoice fallback in feeResponsibilityNow → CLIENT CHOICE fails; make
// the statement offset reimbursement lines with credits → CLOSED LOOP fails (the tripwire throws).
//
//   npx tsx backend/test/agencyFeeFronting.test.ts
import "./_isolate";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agency-fee-fronting-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SESSION_ENCRYPTION_KEY = process.env.SESSION_ENCRYPTION_KEY || "unit-test-key-not-a-real-secret";
for (const k of ["BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH", "CLIENT_NOTIFICATIONS", "CODE_RESEARCH"]) process.env[k] = "off";
for (const k of ["SMTP_HOST", "SMTP_FROM", "ANTHROPIC_API_KEY", "SUBMISSION_SERVICE_FEE_USD", "FEE_FLOAT_LIMIT_USD", "INVOICE_TERMS_DAYS"]) delete process.env[k];

const { openDatabase } = await import("../src/db");
const { createClient, updateClient, getClient } = await import("../src/clients");
const { createPortalCredential } = await import("../src/portalCredentials");
const { createProject } = await import("../src/repository");
const { recordActualPermitFee, feeResponsibilityNow, getSubmissionPayment } = await import("../src/submissionFees");
const { adjustCredits } = await import("../src/accountCredits");
const L = await import("../src/clientInvoices");
const { buildPassThroughReport } = await import("../src/passThroughReport");

const db = await openDatabase();

let failures = 0;
const check = async (label: string, fn: () => unknown | Promise<unknown>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

let n = 0;
const mk = (clientId: string) => createProject(db, {
  clientId, owner: `Sample Owner ${++n}`, street: `${n} Sample St`, city: "Sampleville",
  state: "OR", ahj: "City of Sampleton", utility: "Sample Power", dcKw: "8", acKw: "6.4",
}).project;
const period = L.resolvePeriod({ month: new Date().toISOString().slice(0, 7) });

// ── CLIENT CHOICE ─────────────────────────────────────────────────────────────────────────────
const noLogin = createClient(db, { companyName: "No Login Solar", billingMode: "monthly", businessEmail: "ap@nologin.test" });
const pNo = mk(noLogin.id);
await check("CLIENT CHOICE: no login and no choice: no agreement (unchanged)", () => {
  assert.equal(getClient(db, noLogin.id).agencyFeePayer, "");
  assert.equal(feeResponsibilityNow(db, pNo, "nem"), "");
});
await check("CLIENT CHOICE: no login (Keelix's own NEM account), client set to Keelix fronts: ours to re-bill", () => {
  updateClient(db, noLogin.id, { agencyFeePayer: "keelix-fronts" });
  assert.equal(getClient(db, noLogin.id).agencyFeePayer, "keelix-fronts");
  assert.equal(feeResponsibilityNow(db, pNo, "nem"), "keelix-pays");
  recordActualPermitFee(db, pNo, "nem", 150);
  assert.equal(getSubmissionPayment(db, pNo.id, "nem")?.feeResponsibility, "keelix-pays", "stamped at record time");
  const st = L.buildClientStatement(db, noLogin.id, period);
  const line = st.lines.find((l) => l.projectId === pNo.id && l.kind === "reimbursement");
  assert.equal(line?.amountUsd, 150, "billed back at exact cost");
  assert.equal(st.reimbursementTotalUsd, 150);
});
await check("CLIENT CHOICE: client card: the client's, not billed back; anything else is 'not set'", () => {
  updateClient(db, noLogin.id, { agencyFeePayer: "client-card" });
  assert.equal(feeResponsibilityNow(db, pNo, "permit"), "card-on-file");
  updateClient(db, noLogin.id, { agencyFeePayer: "whatever" });
  assert.equal(getClient(db, noLogin.id).agencyFeePayer, "");
  updateClient(db, noLogin.id, { agencyFeePayer: "keelix-fronts" });
});

const twoLogins = createClient(db, { companyName: "Two Logins Solar", billingMode: "monthly", businessEmail: "ap@two.test" });
createPortalCredential(db, twoLogins.id, { portalUrl: "https://permits.sample.test/", username: "u", password: "p" });
createPortalCredential(db, twoLogins.id, { portalUrl: "https://utility.sample.test/", username: "u", password: "p", feeResponsibility: "card-on-file" });
const pTwo = mk(twoLogins.id);
await check("CLIENT CHOICE: a login stating an agreement for the track's own door wins over the client's choice", () => {
  db.run(
    `INSERT INTO permit_check_targets (id, project_id, target_type, portal_url, active, created_at, updated_at)
     VALUES ('t-two-nem', ?, 'nem', 'https://utility.sample.test/', 1, datetime('now'), datetime('now'))`,
    [pTwo.id],
  );
  updateClient(db, twoLogins.id, { agencyFeePayer: "keelix-fronts" });
  assert.equal(feeResponsibilityNow(db, pTwo, "nem"), "card-on-file", "the utility login's own agreement");
  assert.equal(feeResponsibilityNow(db, pTwo, "permit"), "keelix-pays", "no door recorded for the permit track: the client's choice, not a guess between logins");
});
await check("CLIENT CHOICE: the statement stops listing logins without an agreement once the client's choice covers them", () => {
  updateClient(db, twoLogins.id, { agencyFeePayer: "" });
  assert.equal(L.buildClientStatement(db, twoLogins.id, period).loginsWithoutFeeAgreement.length, 1);
  updateClient(db, twoLogins.id, { agencyFeePayer: "keelix-fronts" });
  assert.equal(L.buildClientStatement(db, twoLogins.id, period).loginsWithoutFeeAgreement.length, 0);
});

// ── CLOSED LOOP ───────────────────────────────────────────────────────────────────────────────
await check("CLOSED LOOP: credits on file, only a fee we fronted on the statement: no credit is spent", () => {
  adjustCredits(db, noLogin.id, 500, "test credits", "Pat Tester");
  const st = L.buildClientStatement(db, noLogin.id, period);
  assert.ok(st.lines.some((l) => l.kind === "reimbursement"), "the fronted fee is there");
  assert.ok(!st.lines.some((l) => l.basis === "account_credit"), "no credit line against a pass-through fee");
  assert.equal(st.reimbursementTotalUsd, 150, "billed in full");
});
await check("CLOSED LOOP: the tripwire refuses credits beyond our own fees, or a credit on a pass-through line", () => {
  const base = { role: "charge", alreadyPaid: false } as const;
  L.assertCreditsPayOnlyOurFees([
    { ...base, kind: "service", basis: "price_list", amountUsd: 99 },
    { ...base, kind: "reimbursement", basis: "recorded", amountUsd: 400 },
    { kind: "service", role: "adjustment", basis: "account_credit", alreadyPaid: false, amountUsd: -99 },
  ]);
  assert.throws(() => L.assertCreditsPayOnlyOurFees([
    { ...base, kind: "service", basis: "price_list", amountUsd: 99 },
    { ...base, kind: "reimbursement", basis: "recorded", amountUsd: 400 },
    { kind: "service", role: "adjustment", basis: "account_credit", alreadyPaid: false, amountUsd: -150 },
  ]), /Credits never pay a city or utility fee/);
  assert.throws(() => L.assertCreditsPayOnlyOurFees([
    { kind: "reimbursement", role: "adjustment", basis: "account_credit", alreadyPaid: false, amountUsd: -10 },
  ]), /Credits never pay/);
});

// ── THE BOOKS ─────────────────────────────────────────────────────────────────────────────────
await check("THE BOOKS: the pass-through report keeps fronted fees apart from revenue", () => {
  const inv = L.createClientInvoice(db, noLogin.id, period, "Pat Tester");
  L.markClientInvoiceSent(db, noLogin.id, inv.id);
  const r = buildPassThroughReport(db, null, {});
  const row = r.clients.find((c) => c.clientId === noLogin.id)!;
  assert.ok(row, JSON.stringify(r.clients));
  assert.equal(row.passThroughBilledUsd, 150);
  assert.equal(row.revenueBilledUsd, round2(inv.serviceTotalUsd));
  assert.equal(row.passThroughCollectedUsd, 0);
  assert.equal(row.stillOwedBackUsd, 150);
  L.markClientInvoicePaid(db, noLogin.id, inv.id, "ach-1");
  const paid = buildPassThroughReport(db, null, {}).clients.find((c) => c.clientId === noLogin.id)!;
  assert.equal(paid.passThroughCollectedUsd, 150);
  assert.equal(paid.stillOwedBackUsd, 0);
  assert.match(r.note, /not income/);
  assert.throws(() => buildPassThroughReport(db, null, { from: "2026-13", to: "x" }), /YYYY-MM-DD/);
});

function round2(x: number): number { return Math.round(x * 100) / 100; }

if (failures) {
  console.error(`\nagencyFeeFronting: ${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nagencyFeeFronting: all checks passed");
