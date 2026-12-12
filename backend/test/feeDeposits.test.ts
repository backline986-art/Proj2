// A FEE DEPOSIT UP FRONT (owner 2026-12-12: "Sure, if we can keep it all automated billing").
//
//   DOOR      a client on deposits whose fee we pay: the staging door drafts a deposit invoice (the
//             fee estimate + the cushion) and the filing waits (402), before any run starts, until that
//             invoice is paid; a second press makes no second deposit; off = no deposit, nothing drafted.
//   SETTLE    once the real fee is recorded, the job's fee invoice carries the fee and the deposit taken
//             off it: a credit back when the estimate was high, a small charge when it was low.
//   MONEY     deposits are pass-through (never revenue), never counted as a fee we carry, and prepaid
//             credits never touch them.
//
// KILL TESTS: drop assertFeeDepositPaid from prepareSubmission → DOOR (staging) fails; drop the
// deposit-applied line in depositLedgerLines → SETTLE fails.
//
//   npx tsx backend/test/feeDeposits.test.ts
import "./_isolate";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fee-deposits-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SESSION_ENCRYPTION_KEY = process.env.SESSION_ENCRYPTION_KEY || "unit-test-key-not-a-real-secret";
for (const k of ["BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH", "CLIENT_NOTIFICATIONS", "CODE_RESEARCH"]) process.env[k] = "off";
for (const k of ["SMTP_HOST", "SMTP_FROM", "ANTHROPIC_API_KEY", "SUBMISSION_SERVICE_FEE_USD", "FEE_FLOAT_LIMIT_USD", "INVOICE_TERMS_DAYS"]) delete process.env[k];

const { openDatabase } = await import("../src/db");
const { createClient, updateClient, getClient } = await import("../src/clients");
const { createProject, prepareSubmission } = await import("../src/repository");
const { recordActualPermitFee } = await import("../src/submissionFees");
const { adjustCredits } = await import("../src/accountCredits");
const L = await import("../src/clientInvoices");
const F = await import("../src/feeFloat");
const D = await import("../src/feeDeposits");
const { buildPassThroughReport } = await import("../src/passThroughReport");

const db = await openDatabase();

let failures = 0;
const check = async (label: string, fn: () => unknown | Promise<unknown>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};
const status = (e: unknown): number | undefined => (e as { status?: number } | null)?.status;

const client = createClient(db, { companyName: "Deposit Sample Solar", billingMode: "monthly", businessEmail: "ap@deposit.test", agencyFeePayer: "keelix-fronts", feeLimitUsd: "5000" });
let n = 0;
const mk = () => createProject(db, {
  clientId: client.id, owner: `Sample Owner ${++n}`, street: `${n} Sample St`, city: "Sampleville",
  state: "OR", ahj: "City of Sampleton", utility: "Sample Power", dcKw: "8", acKw: "6.4",
}).project;

// The fee history the estimate learns from: one earlier job paid $400 here.
const j0 = mk();
recordActualPermitFee(db, j0, "permit", 400);
const j1 = mk();

await check("DOOR: off by default: no deposit is asked and nothing is drafted", async () => {
  assert.equal(getClient(db, client.id).feeDeposit, "");
  await D.assertFeeDepositPaid(db, j1, "permit");
  assert.equal(D.getFeeDeposit(db, j1.id, "permit"), null);
});

let depositInvoice = "";
await check("DOOR: on deposits, the door drafts the deposit (estimate + 10%) on the job's invoice and the filing waits", async () => {
  updateClient(db, client.id, { feeDeposit: "on" });
  await assert.rejects(D.assertFeeDepositPaid(db, j1, "permit"), (e: unknown) =>
    status(e) === 402 && /waits for its fee deposit: \$440\.00 \(the permit fee estimate \$400\.00 \+ 10%\), on invoice .* \(a draft: send it to the client\)/.test(String((e as Error).message)));
  const dep = D.getFeeDeposit(db, j1.id, "permit")!;
  assert.equal(dep.amountUsd, 440);
  const on = D.depositLine(db, D.depositKey(dep))!;
  assert.equal(on.status, "draft");
  depositInvoice = on.invoiceId;
  const inv = L.getClientInvoice(db, client.id, depositInvoice);
  assert.equal(inv.projectId, j1.id, "the job's own invoice");
  assert.equal(inv.reimbursementTotalUsd, 440, "pass-through, not revenue");
  assert.equal(inv.serviceTotalUsd, 0);
});
await check("DOOR: a second press makes no second deposit; sent but unpaid still waits; paid goes ahead", async () => {
  await assert.rejects(D.assertFeeDepositPaid(db, j1, "permit"), (e: unknown) => status(e) === 402);
  assert.equal(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM fee_deposits WHERE project_id = ?", [j1.id])!.n, 1);
  L.markClientInvoiceSent(db, client.id, depositInvoice);
  await assert.rejects(D.assertFeeDepositPaid(db, j1, "permit"), (e: unknown) => status(e) === 402 && /sent, not paid yet/.test(String((e as Error).message)));
  L.markClientInvoicePaid(db, client.id, depositInvoice, "ach-dep-1");
  await D.assertFeeDepositPaid(db, j1, "permit");
});
await check("MONEY: an unpaid deposit is not a fee we carry; the limit check skips the estimate on deposits", () => {
  const j9 = mk();
  const before = F.feeFloat(db, client.id).owedUsd;
  db.run("INSERT INTO fee_deposits (id, project_id, track, amount_usd, estimate_usd, cushion_pct, requested_at) VALUES ('d9', ?, 'permit', 999, 900, 11, datetime('now'))", [j9.id]);
  assert.equal(F.feeFloat(db, client.id).owedUsd, before, "a deposit line does not count as owed");
  db.run("DELETE FROM fee_deposits WHERE id = 'd9'");
});

await check("SETTLE: estimate high: the real fee and the deposit net to a credit back", () => {
  recordActualPermitFee(db, j1, "permit", 420);
  const inv = F.afterFeeRecorded(db, j1, "Pat Tester")!;
  assert.notEqual(inv.id, depositInvoice, "a new job fee invoice (the deposit's is paid)");
  const applied = inv.lines.find((l) => l.basis === "fee_deposit_applied")!;
  assert.equal(applied.amountUsd, -440);
  assert.match(applied.description, /\$20\.00 credited back/);
  assert.equal(inv.dueTotalUsd, -20);
  assert.equal(F.feeFloat(db, client.id).owedUsd, 400 - 20, "j0's fee still owed, j1 nets to a $20 credit");
});

const j2 = mk();
await check("SETTLE (staging door): estimate low: the next bill carries the small difference", async () => {
  await assert.rejects(prepareSubmission(db, j2.id, "building" as never), (e: unknown) => status(e) === 402 && /fee deposit/.test(String((e as Error).message)));
  const dep = D.getFeeDeposit(db, j2.id, "permit")!;
  assert.ok(dep, "the door's deposit was kept");
  const on = D.depositLine(db, D.depositKey(dep))!;
  L.markClientInvoicePaid(db, client.id, on.invoiceId, "ach-dep-2");
  recordActualPermitFee(db, j2, "permit", dep.amountUsd + 35);
  const inv = F.afterFeeRecorded(db, j2, "Pat Tester")!;
  assert.equal(inv.dueTotalUsd, 35);
  assert.match(inv.lines.find((l) => l.basis === "fee_deposit_applied")!.description, /\$35\.00 still due/);
});

await check("MONEY: prepaid credits never touch a deposit; the books show deposits as pass-through", async () => {
  adjustCredits(db, client.id, 300, "test credits", "Pat Tester");
  updateClient(db, client.id, { feeDeposit: "on" });
  const j3 = mk();
  await assert.rejects(D.assertFeeDepositPaid(db, j3, "permit"), (e: unknown) => status(e) === 402);
  const on = D.depositLine(db, D.depositKey(D.getFeeDeposit(db, j3.id, "permit")!))!;
  const inv = L.getClientInvoice(db, client.id, on.invoiceId);
  assert.ok(!inv.lines.some((l) => l.basis === "account_credit"), "no credit line on a deposit invoice");
  L.markClientInvoiceSent(db, client.id, on.invoiceId);
  const row = buildPassThroughReport(db, null, {}).clients.find((c) => c.clientId === client.id)!;
  assert.ok(row.passThroughBilledUsd >= D.getFeeDeposit(db, j3.id, "permit")!.amountUsd);
  assert.equal(row.revenueBilledUsd, 0);
});
await check("CLIENT FIELDS: the cushion is data (0..100), and a client set to their own card asks no deposit", async () => {
  updateClient(db, client.id, { feeDepositCushionPct: "25" });
  assert.equal(D.depositSettings(db, client.id).cushionPct, 25);
  assert.throws(() => updateClient(db, client.id, { feeDepositCushionPct: "150" }), /0 to 100/);
  updateClient(db, client.id, { agencyFeePayer: "client-card" });
  const j4 = mk();
  await D.assertFeeDepositPaid(db, j4, "permit");
  assert.equal(D.getFeeDeposit(db, j4.id, "permit"), null);
});

if (failures) {
  console.error(`\nfeeDeposits: ${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nfeeDeposits: all checks passed");
