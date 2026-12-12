// PREPAID ACCOUNT CREDITS (accountCredits.ts, stripeCredits.ts). 1 credit = $1 off Keelix's own fees.
//
//   - packages are DATA a named admin sets; a bad price or bonus is refused;
//   - a purchase adds nothing until a payment is confirmed; a confirmation is written once;
//   - credits pay the up-front gate fee (in full = no click, "Prepaid credits", audited; in part = the
//     rest is asked for), bonus first; a quoted row never holds credits; a waived row never spends them;
//   - a monthly client's statement takes credits off our filing lines with one line; a void frees them;
//   - credits never offset a pass-through (agency) fee;
//   - Stripe: off by default (no network); a bad signature is refused; only the session the purchase
//     created credits it; the amount must match; an event id is handled once; a bank debit waits for
//     async_payment_succeeded; a refund takes credits back; a dispute leaves used credits owed and holds
//     the gate until a later purchase pays it back;
//   - bonus credits expire; the 24-hour purchase cap; the report adds up.
//
//   npx tsx backend/test/accountCredits.test.ts
import "./_isolate";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import http from "node:http";
import assert from "node:assert/strict";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "account-credits-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
for (const k of ["BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH", "CLIENT_NOTIFICATIONS", "CODE_RESEARCH"]) process.env[k] = "off";
for (const k of ["SMTP_HOST", "SMTP_FROM", "ANTHROPIC_API_KEY", "SUBMISSION_SERVICE_FEE_USD", "STRIPE_CHECKOUT", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_API_BASE", "CREDIT_BONUS_EXPIRY_DAYS", "CREDIT_DAILY_CAP_USD"]) delete process.env[k];

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { createProject } = await import("../src/repository");
const { markTrackSubmitted } = await import("../src/submittalTracks");
const { buildPaymentQuote, assertSubmissionPaid, waiveSubmissionPayment, getSubmissionPayment } = await import("../src/submissionFees");
const P = await import("../src/servicePrices");
const L = await import("../src/clientInvoices");
const A = await import("../src/accountCredits");
const S = await import("../src/stripeCredits");

const db = await openDatabase();

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.stack || err.message : String(err)}`); }
};
const throwsStatus = (fn: () => unknown, status: number): void => {
  try { fn(); } catch (err) { assert.equal((err as { status?: number }).status, status, (err as Error).message); return; }
  assert.fail(`expected HTTP ${status}`);
};

let n = 0;
const mk = (clientId: string) => createProject(db, {
  clientId, owner: `Sample Owner ${++n}`, street: `${n} Sample St`, city: "Sampleville",
  state: "OR", ahj: "City of Sampleton", utility: "Sample Power", dcKw: "8", acKw: "6.4",
}).project;
const avail = (clientId: string) => A.creditBalance(db, clientId).availableCredits;

P.setServicePrices(db, DEFAULT_ORG_ID, { standard: { permitUsd: 99, nemUsd: 79, capUsd: 230 } }, "Pat Tester");

await check("1. packages are data a named admin sets; bad ones are refused; a dropped one goes inactive", () => {
  throwsStatus(() => A.setCreditPackages(db, DEFAULT_ORG_ID, [{ name: "Big", priceUsd: 20000, bonusCredits: 0 }], "Pat Tester"), 400);
  throwsStatus(() => A.setCreditPackages(db, DEFAULT_ORG_ID, [{ name: "Typo", priceUsd: 100, bonusCredits: 900 }], "Pat Tester"), 400);
  throwsStatus(() => A.setCreditPackages(db, DEFAULT_ORG_ID, [{ name: "A", priceUsd: 100 }, { name: "a", priceUsd: 200 }], "Pat Tester"), 400);
  A.setCreditPackages(db, DEFAULT_ORG_ID, [{ name: "Old", priceUsd: 50 }], "Pat Tester");
  const list = A.setCreditPackages(db, DEFAULT_ORG_ID, [
    { name: "Pay As You Go", priceUsd: 250, bonusCredits: 0 },
    { name: "Starter", priceUsd: 500, bonusCredits: 50 },
    { name: "Growth", priceUsd: 1000, bonusCredits: 125 },
    { name: "Enterprise", priceUsd: 10000, bonusCredits: 2500 },
  ], "Pat Tester");
  assert.deepEqual(list.filter((p) => p.active).map((p) => p.key), ["pay-as-you-go", "starter", "growth", "enterprise"]);
  assert.equal(list.find((p) => p.key === "old")?.active, false);
  assert.equal(list.find((p) => p.key === "growth")?.totalCredits, 1125);
});

const gate = createClient(db, { companyName: "Gate Sample Solar", billingMode: "per_submission", businessEmail: "ap@gate.test" });
const monthly = createClient(db, { companyName: "Monthly Sample Solar", billingMode: "monthly", businessEmail: "ap@monthly.test" });

await check("2. a purchase adds nothing until confirmed; a confirmation is written once; bonus first", () => {
  const p = A.startCreditPurchase(db, gate.id, "starter", { provider: "manual", requestedBy: "Pat Tester" });
  assert.equal(avail(gate.id), 0);
  assert.equal(A.creditBalance(db, gate.id).hasLedger, false);
  throwsStatus(() => A.confirmCreditPurchase(db, p.id, { actor: "Pat Tester", amountUsd: 499 }), 409);
  assert.equal(A.confirmCreditPurchase(db, p.id, { actor: "Pat Tester", reference: "wire 1" }), true);
  assert.equal(A.confirmCreditPurchase(db, p.id, { actor: "Pat Tester", reference: "wire 1" }), false);
  const b = A.creditBalance(db, gate.id);
  assert.equal(b.availableCredits, 550);
  assert.equal(b.paidCredits, 500);
  assert.equal(b.bonusCredits, 50);
  assert.ok(b.nextBonusExpiry, "bonus credits carry an expiry (default 365 days)");
  assert.equal(b.deferredUsd, 500);
});

await check("3. credits pay the up-front fee in full: no click, recorded 'Prepaid credits', bonus used first", () => {
  const job = mk(gate.id);
  const q = buildPaymentQuote(db, job, "permit");
  assert.equal(q.accountCreditUsd, 99);
  assert.equal(q.gateAmountUsd, 0);
  // A quoted row holds nothing.
  assert.equal(avail(gate.id), 550);
  assertSubmissionPaid(db, job, "permit");
  const row = getSubmissionPayment(db, job.id, "permit")!;
  assert.equal(row.status, "paid");
  assert.equal(row.paymentReference, "Prepaid credits");
  assert.equal(row.accountCreditAppliedUsd, 99);
  const b = A.creditBalance(db, gate.id);
  assert.equal(b.availableCredits, 451);
  assert.equal(b.bonusCredits, 0, "the 50 bonus credits went first");
  assert.equal(b.paidCredits, 451);
  // Pooled value: 99 credits at $500/550 each.
  assert.equal(b.usedValueUsd, 90);
  const audit = db.get<Record<string, unknown>>("SELECT 1 AS x FROM audit_logs WHERE action = 'billing.gate_paid_by_account_credits' AND project_id = ?", [job.id]);
  assert.ok(audit);
});

await check("4. a partly covered fee asks only for the rest; a waived row spends nothing", () => {
  // Use the balance down to 40 credits with a hand adjustment, then quote a $99 permit.
  A.adjustCredits(db, gate.id, -(avail(gate.id) - 40), "test: leave 40", "Pat Tester");
  assert.equal(avail(gate.id), 40);
  const job = mk(gate.id);
  const q = buildPaymentQuote(db, job, "permit");
  assert.equal(q.accountCreditUsd, 40);
  assert.equal(q.gateAmountUsd, 59);
  throwsStatus(() => assertSubmissionPaid(db, job, "permit"), 402);
  waiveSubmissionPayment(db, job, "permit");
  assert.equal(avail(gate.id), 40, "a waived filing spends no credits");
});

await check("5. a monthly client's statement takes credits off our filing lines once; a void frees them", () => {
  A.recordManualCreditPayment(db, monthly.id, "pay-as-you-go", "check 1001", "Pat Tester");
  assert.equal(avail(monthly.id), 250);
  const job = mk(monthly.id);
  markTrackSubmitted(db, job, "building", { applicationNumber: "BLD-26-0901" });
  markTrackSubmitted(db, job, "electrical", { applicationNumber: "ELE-26-0901" });
  const period = L.resolvePeriod({ month: new Date().toISOString().slice(0, 7) });
  const st = L.buildClientStatement(db, monthly.id, period);
  const line = st.lines.find((l) => l.basis === "account_credit");
  assert.ok(line, "a credits line");
  assert.equal(line!.amountUsd, -198);
  // Never against a pass-through fee: only our service lines are offset.
  assert.ok(st.lines.filter((l) => l.basis === "account_credit").every((l) => l.kind === "service"));
  const inv = L.createClientInvoice(db, monthly.id, period, "Pat Tester");
  assert.equal(avail(monthly.id), 52);
  const again = L.buildClientStatement(db, monthly.id, period);
  assert.ok(!again.lines.some((l) => l.basis === "account_credit"), "billed once");
  L.voidClientInvoice(db, monthly.id, inv.id, "test");
  assert.equal(avail(monthly.id), 250, "voiding the invoice gives the credits back");
});

// ── Stripe ────────────────────────────────────────────────────────────────────────────────────
const SECRET = "whsec_test_secret";
const sign = (body: string, t = Math.floor(Date.now() / 1000), secret = SECRET) =>
  `t=${t},v1=${crypto.createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
const deliver = (event: Record<string, unknown>) => {
  const body = JSON.stringify(event);
  return S.receiveStripeWebhook(db, Buffer.from(body), sign(body));
};

await check("6. Stripe is off by default: checkout refused, zero network; webhook 404 without a secret", async () => {
  assert.equal(S.stripeCheckoutEnabled(), false);
  await assert.rejects(S.startCreditCheckout(db, gate.id, "growth", { returnUrl: "http://x/portal?token=t", requestedBy: "client" }), (e: { status?: number }) => e.status === 409);
  throwsStatus(() => S.receiveStripeWebhook(db, Buffer.from("{}"), "t=1,v1=00"), 404);
});

// A loopback stand-in for Stripe's API.
let sessionSeq = 0;
const seen: string[] = [];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    seen.push(`${req.headers["idempotency-key"]}|${body}|version=${req.headers["stripe-version"]}`);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ id: `cs_test_${++sessionSeq}`, url: `https://checkout.stripe.test/c/${sessionSeq}` }));
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const port = (server.address() as { port: number }).port;
process.env.STRIPE_CHECKOUT = "1";
process.env.STRIPE_SECRET_KEY = "sk_test_x";
process.env.STRIPE_WEBHOOK_SECRET = SECRET;
process.env.STRIPE_API_BASE = `http://127.0.0.1:${port}`;

const card = createClient(db, { companyName: "Card Sample Solar", billingMode: "per_submission", businessEmail: "ap@card.test" });
let cardSession = "";
let cardPurchase = "";

await check("7. checkout: one session per purchase, amount in cents, pinned API version, payment methods left to the dashboard", async () => {
  const { url, purchase } = await S.startCreditCheckout(db, card.id, "growth", { returnUrl: "http://x/portal?token=t&view=credits", requestedBy: "client" });
  assert.match(url, /^https:\/\/checkout\.stripe\.test\//);
  assert.equal(purchase.status, "pending");
  cardSession = purchase.providerRef;
  cardPurchase = purchase.id;
  const sent = seen[seen.length - 1];
  assert.ok(sent.startsWith(`credit-purchase-${purchase.id}|`));
  assert.ok(sent.includes("unit_amount%5D=100000"));
  // Stripe: never send payment_method_types (dynamic payment methods; bank-first is a dashboard config).
  assert.ok(!sent.includes("payment_method_types"), sent);
  assert.ok(!sent.includes("payment_method_configuration"), "no configuration named unless STRIPE_PAYMENT_METHOD_CONFIGURATION is set");
  assert.ok(sent.endsWith(`|version=${S.STRIPE_API_VERSION}`), sent);
  assert.equal(avail(card.id), 0);
  // A named configuration is passed through; a malformed one is ignored.
  process.env.STRIPE_PAYMENT_METHOD_CONFIGURATION = "pmc_1BankFirst";
  await S.startCreditCheckout(db, card.id, "starter", { returnUrl: "http://x/portal", requestedBy: "client" });
  assert.ok(seen[seen.length - 1].includes("payment_method_configuration=pmc_1BankFirst"));
  process.env.STRIPE_PAYMENT_METHOD_CONFIGURATION = "card,us_bank_account";
  await S.startCreditCheckout(db, card.id, "starter", { returnUrl: "http://x/portal", requestedBy: "client" });
  assert.ok(!seen[seen.length - 1].includes("payment_method"));
  delete process.env.STRIPE_PAYMENT_METHOD_CONFIGURATION;
});

await check("8. webhook: bad signature refused; another session never credits; wrong amount refused", () => {
  const body = JSON.stringify({ id: "evt_x", type: "checkout.session.completed", data: { object: {} } });
  throwsStatus(() => S.receiveStripeWebhook(db, Buffer.from(body), sign(body, undefined, "whsec_wrong")), 400);
  throwsStatus(() => S.receiveStripeWebhook(db, Buffer.from(body), sign(body, Math.floor(Date.now() / 1000) - 3600)), 400);
  assert.equal(deliver({ id: "evt_1", type: "checkout.session.completed", data: { object: { id: "cs_other", client_reference_id: cardPurchase, payment_status: "paid", amount_total: 100000, currency: "usd" } } }), "no matching purchase");
  assert.match(deliver({ id: "evt_2", type: "checkout.session.completed", data: { object: { id: cardSession, client_reference_id: cardPurchase, payment_status: "paid", amount_total: 100, currency: "usd" } } }), /^refused/);
  assert.equal(avail(card.id), 0);
});

await check("9. a paid card session credits once; the same event again is a duplicate", () => {
  const ev = { id: "evt_3", type: "checkout.session.completed", data: { object: { id: cardSession, client_reference_id: cardPurchase, payment_status: "paid", amount_total: 100000, currency: "usd", payment_intent: "pi_card_1" } } };
  assert.equal(deliver(ev), "credited");
  assert.equal(deliver(ev), "duplicate");
  assert.equal(deliver({ ...ev, id: "evt_3b" }), "already credited");
  assert.equal(avail(card.id), 1125);
});

await check("10. a bank debit waits ('processing') until async_payment_succeeded; a failed one adds nothing", async () => {
  const ach = createClient(db, { companyName: "Bank Sample Solar", billingMode: "per_submission", businessEmail: "ap@bank.test" });
  const a = await S.startCreditCheckout(db, ach.id, "starter", { returnUrl: "http://x/portal", requestedBy: "client" });
  const obj = { id: a.purchase.providerRef, client_reference_id: a.purchase.id, amount_total: 50000, currency: "usd", payment_intent: "pi_ach_1" };
  assert.equal(deliver({ id: "evt_10a", type: "checkout.session.completed", data: { object: { ...obj, payment_status: "unpaid" } } }), "processing");
  assert.equal(avail(ach.id), 0);
  assert.equal(deliver({ id: "evt_10b", type: "checkout.session.async_payment_succeeded", data: { object: { ...obj, payment_status: "paid" } } }), "credited");
  assert.equal(avail(ach.id), 550);
  const b2 = await S.startCreditCheckout(db, ach.id, "pay-as-you-go", { returnUrl: "http://x/portal", requestedBy: "client" });
  const obj2 = { id: b2.purchase.providerRef, client_reference_id: b2.purchase.id, amount_total: 25000, currency: "usd" };
  deliver({ id: "evt_10c", type: "checkout.session.completed", data: { object: { ...obj2, payment_status: "unpaid" } } });
  assert.equal(deliver({ id: "evt_10d", type: "checkout.session.async_payment_failed", data: { object: obj2 } }), "failed");
  assert.equal(avail(ach.id), 550);
});

await check("11. a refund takes credits back at the pooled price per credit; a full refund ends the purchase", () => {
  // Half of $1,000 refunded: 562.5 of the 1,125 credits.
  assert.equal(deliver({ id: "evt_11a", type: "charge.refunded", data: { object: { id: "ch_1", payment_intent: "pi_card_1", amount_refunded: 50000 } } }), "refund recorded");
  assert.equal(avail(card.id), 562.5);
  assert.equal(deliver({ id: "evt_11b", type: "charge.refunded", data: { object: { id: "ch_1", payment_intent: "pi_card_1", amount_refunded: 100000 } } }), "refund recorded");
  assert.equal(avail(card.id), 0);
  assert.equal(A.getCreditPurchase(db, cardPurchase)!.status, "refunded");
  assert.equal(A.creditBalance(db, card.id).deferredUsd, 0);
});

await check("12. a dispute leaves used credits owed and holds the gate; the next purchase pays it back", async () => {
  const d = createClient(db, { companyName: "Dispute Sample Solar", billingMode: "per_submission", businessEmail: "ap@dispute.test" });
  const s1 = await S.startCreditCheckout(db, d.id, "pay-as-you-go", { returnUrl: "http://x/portal", requestedBy: "client" });
  deliver({ id: "evt_12a", type: "checkout.session.completed", data: { object: { id: s1.purchase.providerRef, client_reference_id: s1.purchase.id, payment_status: "paid", amount_total: 25000, currency: "usd", payment_intent: "pi_d_1" } } });
  const job = mk(d.id);
  assertSubmissionPaid(db, job, "permit"); // 99 credits used
  assert.equal(avail(d.id), 151);
  assert.equal(deliver({ id: "evt_12b", type: "charge.dispute.created", data: { object: { id: "dp_1", payment_intent: "pi_d_1" } } }), "dispute recorded");
  const b = A.creditBalance(db, d.id);
  assert.equal(b.owedCredits, 99);
  assert.equal(b.availableCredits, 0);
  // #737: the owed line says what took the credits back; the history names the job, and the client's
  // reading of it carries no processor ids.
  assert.equal(b.owedAfter, "a disputed payment");
  assert.match(A.creditSentence(b), /owed back after a disputed payment/);
  const spend = b.activity.find((a) => a.kind === "spend");
  assert.ok(spend && /^Permit filing fee for .+ paid from credits$/.test(spend.description), spend?.description);
  const disputed = b.activity.find((a) => a.kind === "dispute");
  assert.ok(disputed && /dp_1/.test(disputed.description), "staff history keeps the id");
  assert.equal(A.clientActivityText(disputed!.description), "Payment disputed");
  const job2 = mk(d.id);
  throwsStatus(() => assertSubmissionPaid(db, job2, "permit"), 402);
  A.recordManualCreditPayment(db, d.id, "pay-as-you-go", "wire 77", "Pat Tester");
  assert.equal(A.creditBalance(db, d.id).owedCredits, 0);
  assert.equal(avail(d.id), 151);
  // Won: the disputed credits come back.
  assert.equal(deliver({ id: "evt_12c", type: "charge.dispute.closed", data: { object: { id: "dp_1", payment_intent: "pi_d_1", status: "won" } } }), "dispute won");
  assert.equal(avail(d.id), 401);
});

await check("12b. an inquiry takes nothing back; it is taken back only when funds are withdrawn, and given back when reinstated or closed", async () => {
  const q = createClient(db, { companyName: "Inquiry Sample Solar", billingMode: "per_submission", businessEmail: "ap@inquiry.test" });
  const s1 = await S.startCreditCheckout(db, q.id, "pay-as-you-go", { returnUrl: "http://x/portal", requestedBy: "client" });
  deliver({ id: "evt_12q0", type: "checkout.session.completed", data: { object: { id: s1.purchase.providerRef, client_reference_id: s1.purchase.id, payment_status: "paid", amount_total: 25000, currency: "usd", payment_intent: "pi_q_1" } } });
  assert.equal(avail(q.id), 250);
  // An inquiry moves no money: nothing taken back, and its close gives nothing back.
  assert.equal(deliver({ id: "evt_12q1", type: "charge.dispute.created", data: { object: { id: "dp_q", payment_intent: "pi_q_1", status: "warning_needs_response" } } }), "inquiry noted");
  assert.equal(avail(q.id), 250);
  assert.equal(deliver({ id: "evt_12q2", type: "charge.dispute.closed", data: { object: { id: "dp_q", payment_intent: "pi_q_1", status: "warning_closed" } } }), "no change");
  assert.equal(avail(q.id), 250);
  // A second inquiry escalates: funds withdrawn takes the purchase back (once), reinstated gives it back (once).
  deliver({ id: "evt_12q3", type: "charge.dispute.created", data: { object: { id: "dp_q2", payment_intent: "pi_q_1", status: "warning_needs_response" } } });
  assert.equal(deliver({ id: "evt_12q4", type: "charge.dispute.funds_withdrawn", data: { object: { id: "dp_q2", payment_intent: "pi_q_1", status: "needs_response" } } }), "dispute recorded");
  assert.equal(avail(q.id), 0);
  assert.equal(deliver({ id: "evt_12q5", type: "charge.dispute.created", data: { object: { id: "dp_q2", payment_intent: "pi_q_1", status: "needs_response" } } }), "no change");
  assert.equal(avail(q.id), 0);
  assert.equal(deliver({ id: "evt_12q6", type: "charge.dispute.funds_reinstated", data: { object: { id: "dp_q2", payment_intent: "pi_q_1", status: "won" } } }), "dispute won");
  assert.equal(deliver({ id: "evt_12q7", type: "charge.dispute.closed", data: { object: { id: "dp_q2", payment_intent: "pi_q_1", status: "won" } } }), "no change");
  assert.equal(avail(q.id), 250);
  // A lost dispute stays taken back.
  assert.equal(deliver({ id: "evt_12q8", type: "charge.dispute.closed", data: { object: { id: "dp_q3", payment_intent: "pi_q_1", status: "lost" } } }), "no change");
});

await check("13. bonus credits expire; paid credits do not", () => {
  const e = createClient(db, { companyName: "Expiry Sample Solar", billingMode: "per_submission", businessEmail: "ap@expiry.test" });
  A.recordManualCreditPayment(db, e.id, "starter", "check 9", "Pat Tester");
  db.run("UPDATE credit_ledger SET expires_at = '2020-01-01T00:00:00.000Z' WHERE client_id = ? AND lot = 'bonus'", [e.id]);
  const b = A.creditBalance(db, e.id);
  assert.equal(b.availableCredits, 500);
  assert.equal(b.expiredBonusCredits, 50);
  assert.equal(b.expiredValueUsd, round2(50 * 500 / 550));
});

await check("14. at most $10,000 bought in 24 hours", () => {
  const big = createClient(db, { companyName: "Big Sample Solar", billingMode: "per_submission", businessEmail: "ap@big.test" });
  A.recordManualCreditPayment(db, big.id, "enterprise", "wire 1", "Pat Tester");
  throwsStatus(() => A.startCreditPurchase(db, big.id, "pay-as-you-go", { provider: "manual", requestedBy: "Pat Tester" }), 409);
});

await check("#737: the client's credits history drops processor ids and keeps the words", () => {
  assert.equal(A.clientActivityText("Refund, $99.00 in all (evt_1Abc23XyZ)"), "Refund, $99.00 in all");
  assert.equal(A.clientActivityText("Dispute won (dp_1Q2w3E4r5T)"), "Dispute won");
  assert.equal(A.clientActivityText("Pay as you go: $250.00 paid"), "Pay as you go: $250.00 paid");
  assert.equal(A.clientActivityText("Permit filing fee for 12 Example Rd (Unit B) paid from credits"), "Permit filing fee for 12 Example Rd (Unit B) paid from credits");
});

await check("15. report: totals add up (purchased = used + refunded + expired + still owed as service)", () => {
  const r = A.creditsReport(db, DEFAULT_ORG_ID);
  const t = r.totals;
  assert.ok(r.clients.length >= 5);
  assert.ok(Math.abs(t.purchasedUsd - (t.usedValueUsd + t.refundedUsd + t.expiredValueUsd + t.deferredUsd)) < 0.05, JSON.stringify(t));
});

function round2(x: number): number { return Math.round(x * 100) / 100; }

server.close();
if (failures) {
  console.error(`\naccountCredits: ${failures} check(s) failed`);
  process.exit(1);
}
console.log("\naccountCredits: all checks passed");
process.exit(0);
