// ---------------------------------------------------------------------------
// PAYING FOR CREDITS WITH STRIPE CHECKOUT (accountCredits.ts holds the credits).
//
// SAFETY (money): OFF unless STRIPE_CHECKOUT is exactly "1" AND STRIPE_SECRET_KEY is set; anything else
// makes zero network calls and the client page shows a preview only. The first live switch-on is the
// owner's, on the server, never from a cloud or agent session. Keelix never sees a card or bank number:
// the client types them on Stripe's own page. Keelix never refunds or charges by itself: a refund is a
// person's step in the Stripe dashboard, and Keelix only records what Stripe's signed events report.
//
// CREDITS ARE ADDED ONLY ON A SIGNED EVENT (STRIPE_WEBHOOK_SECRET, Stripe-Signature, 5-minute tolerance):
//   checkout.session.completed with payment_status "paid" (card)      -> credits added
//   checkout.session.completed, payment_status "unpaid" (bank debit)  -> "processing", nothing added
//   checkout.session.async_payment_succeeded (bank debit cleared)     -> credits added
//   checkout.session.async_payment_failed / checkout.session.expired  -> failed / cancelled
//   charge.refunded            -> credits taken back at the purchase's price per credit
//   charge.dispute.created / charge.dispute.funds_withdrawn -> the purchase is taken back (used credits
//       become owed; the gate holds). An INQUIRY (status warning_*) moves no money, so nothing is taken
//       back until it escalates and the funds are withdrawn.
//   charge.dispute.closed won or warning_closed / charge.dispute.funds_reinstated -> given back
// Every event id is handled once (stripe_events), every ledger row has its own idempotency key, the
// session must be the one this purchase created, and the amount must be the package price.
// ---------------------------------------------------------------------------
import crypto from "node:crypto";
import type { AppDb } from "./db";
import { HttpError } from "./httpError";
import { text } from "./json";
import { nowIso } from "./time";
import { logger } from "./logger";
import {
  confirmCreditPurchase,
  getCreditPurchase,
  recordCreditDispute,
  recordCreditDisputeWon,
  recordCreditRefund,
  setPurchaseProviderRef,
  setPurchaseStatus,
  startCreditPurchase,
  type CreditPurchase,
} from "./accountCredits";
import { addAuditLog } from "./audit";

type Row = Record<string, unknown>;

export function stripeCheckoutEnabled(): boolean {
  return process.env.STRIPE_CHECKOUT === "1" && Boolean(process.env.STRIPE_SECRET_KEY);
}

function apiBase(): string {
  return (process.env.STRIPE_API_BASE || "https://api.stripe.com").replace(/\/+$/, "");
}

/** The Stripe API version every request is made on, so an account-wide upgrade in the dashboard never
 *  changes the shape Keelix reads. Set the webhook endpoint to the same version in the dashboard. */
export const STRIPE_API_VERSION = "2026-07-29.dahlia";
function apiVersion(): string {
  const v = String(process.env.STRIPE_API_VERSION || "").trim();
  return /^\d{4}-\d{2}-\d{2}(\.[a-z]+)?$/.test(v) ? v : STRIPE_API_VERSION;
}

/** WHICH WAYS TO PAY are set in the Stripe dashboard, not here. Stripe says never to send
 *  payment_method_types: dynamic payment methods show each payer what they are eligible for. Bank debit
 *  first (0.8% capped at $5, against 2.9% + 30c on a card) is a dashboard payment method configuration.
 *  STRIPE_PAYMENT_METHOD_CONFIGURATION names one (pmc_...) when the account's default is not the one to use. */
function paymentMethodConfiguration(): string {
  const v = String(process.env.STRIPE_PAYMENT_METHOD_CONFIGURATION || "").trim();
  return /^pmc_[A-Za-z0-9]+$/.test(v) ? v : "";
}

function form(params: Array<[string, string]>): string {
  return params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
}

/** Start a purchase and its Stripe Checkout Session. Returns the page the client goes to. */
export async function startCreditCheckout(
  db: AppDb,
  clientId: string,
  packageKey: unknown,
  opts: { returnUrl: string; requestedBy: string },
): Promise<{ purchase: CreditPurchase; url: string }> {
  if (!stripeCheckoutEnabled()) throw new HttpError(409, "Card and bank payments are not switched on yet. Nothing was charged.");
  const purchase = startCreditPurchase(db, clientId, packageKey, { provider: "stripe", requestedBy: opts.requestedBy });
  const client = db.get<Row>("SELECT company_name, billing_contact_email FROM clients WHERE id = ?", [clientId]);
  const sep = opts.returnUrl.includes("?") ? "&" : "?";
  const params: Array<[string, string]> = [
    ["mode", "payment"],
    ["client_reference_id", purchase.id],
    ["metadata[purchase_id]", purchase.id],
    ["payment_intent_data[metadata][purchase_id]", purchase.id],
    ["line_items[0][quantity]", "1"],
    ["line_items[0][price_data][currency]", "usd"],
    ["line_items[0][price_data][unit_amount]", String(Math.round(purchase.priceUsd * 100))],
    ["line_items[0][price_data][product_data][name]", `Keelix credits: ${purchase.packageName}`],
    ["line_items[0][price_data][product_data][description]",
      `${(purchase.baseCredits + purchase.bonusCredits).toFixed(0)} credits toward Keelix service fees. Agency and utility fees are separate.`],
    ["success_url", `${opts.returnUrl}${sep}credits=success`],
    ["cancel_url", `${opts.returnUrl}${sep}credits=cancelled`],
  ];
  const pmc = paymentMethodConfiguration();
  if (pmc) params.push(["payment_method_configuration", pmc]);
  const email = text(client?.billing_contact_email).trim();
  if (email) params.push(["customer_email", email]);
  let session: Row;
  try {
    const res = await fetch(`${apiBase()}/v1/checkout/sessions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "Stripe-Version": apiVersion(),
        // One session per purchase, whatever retries happen.
        "Idempotency-Key": `credit-purchase-${purchase.id}`,
      },
      body: form(params),
    });
    session = (await res.json()) as Row;
    if (!res.ok) throw new Error(text((session.error as Row | undefined)?.message) || `Stripe answered ${res.status}`);
  } catch (err) {
    setPurchaseStatus(db, purchase.id, "failed", ["pending"]);
    logger.warn("credits", "Stripe Checkout could not start", { purchaseId: purchase.id, error: err instanceof Error ? err.message : String(err) });
    throw new HttpError(502, "The payment page could not be opened. Nothing was charged. Try again in a minute.");
  }
  const sessionId = text(session.id);
  const url = text(session.url);
  if (!sessionId || !(/^https:\/\//.test(url) || process.env.STRIPE_API_BASE)) {
    setPurchaseStatus(db, purchase.id, "failed", ["pending"]);
    throw new HttpError(502, "The payment page could not be opened. Nothing was charged.");
  }
  setPurchaseProviderRef(db, purchase.id, sessionId);
  return { purchase: getCreditPurchase(db, purchase.id)!, url };
}

/** Stripe-Signature check: t=<unix>,v1=<hex hmac of "t.body">. */
export function verifyStripeSignature(rawBody: Buffer, header: string, secret: string, toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!secret || !header) return false;
  const parts = header.split(",").map((p) => p.trim().split("="));
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!Number.isFinite(t) || !sigs.length || Math.abs(nowSec - t) > toleranceSec) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${t}.`).update(rawBody).digest("hex");
  const want = Buffer.from(expected, "hex");
  return sigs.some((s) => {
    const got = Buffer.from(String(s), "hex");
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  });
}

function purchaseForSession(db: AppDb, session: Row): CreditPurchase | null {
  const pid = text(session.client_reference_id) || text((session.metadata as Row | undefined)?.purchase_id);
  const p = pid ? getCreditPurchase(db, pid) : null;
  // The session must be the one THIS purchase created: an event for another session never credits it.
  if (!p || p.provider !== "stripe" || p.providerRef !== text(session.id)) return null;
  return p;
}

function purchaseForCharge(db: AppDb, charge: Row): CreditPurchase | null {
  const pi = text(charge.payment_intent);
  const viaMeta = text((charge.metadata as Row | undefined)?.purchase_id);
  const row = db.get<Row>("SELECT id FROM credit_purchases WHERE provider = 'stripe' AND ((payment_intent <> '' AND payment_intent = ?) OR id = ?)", [pi, viaMeta]);
  return row ? getCreditPurchase(db, text(row.id)) : null;
}

/** Handle one verified Stripe event. Returns what happened (recorded with the event id). */
export function handleStripeEvent(db: AppDb, event: Row): string {
  const eventId = text(event.id);
  const type = text(event.type);
  if (!eventId || !type) throw new HttpError(400, "Not a Stripe event.");
  if (db.get<Row>("SELECT 1 AS x FROM stripe_events WHERE event_id = ?", [eventId])) return "duplicate";
  const obj = ((event.data as Row | undefined)?.object ?? {}) as Row;
  let outcome = "ignored";
  db.transaction(() => {
    if (type.startsWith("checkout.session.")) {
      const p = purchaseForSession(db, obj);
      if (!p) { outcome = "no matching purchase"; }
      else if (type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded") {
        const paid = text(obj.payment_status) === "paid";
        if (!paid) {
          outcome = setPurchaseStatus(db, p.id, "processing", ["pending"]) ? "processing" : "no change";
        } else if (text(obj.currency).toLowerCase() !== "usd") {
          outcome = "refused: not USD";
        } else {
          try {
            outcome = confirmCreditPurchase(db, p.id, {
              actor: "stripe",
              reference: `Stripe ${text(obj.id)}`,
              paymentIntent: text(obj.payment_intent),
              amountUsd: Number(obj.amount_total) / 100,
            }) ? "credited" : "already credited";
          } catch (err) {
            outcome = `refused: ${err instanceof Error ? err.message : String(err)}`;
          }
        }
      } else if (type === "checkout.session.async_payment_failed") {
        outcome = setPurchaseStatus(db, p.id, "failed", ["pending", "processing"]) ? "failed" : "no change";
      } else if (type === "checkout.session.expired") {
        outcome = setPurchaseStatus(db, p.id, "cancelled", ["pending"]) ? "cancelled" : "no change";
      }
      if (p) addAuditLog(db, null, "system", "stripe", "credits.stripe_event", { eventId, type, purchaseId: p.id, clientId: p.clientId, outcome });
    } else if (type === "charge.refunded") {
      const p = purchaseForCharge(db, obj);
      if (!p) outcome = "no matching purchase";
      else {
        outcome = recordCreditRefund(db, p.id, Number(obj.amount_refunded) / 100, "stripe", eventId) ? "refund recorded" : "no change";
        addAuditLog(db, null, "system", "stripe", "credits.stripe_event", { eventId, type, purchaseId: p.id, clientId: p.clientId, outcome });
      }
    } else if (type.startsWith("charge.dispute.")) {
      const pi = text(obj.payment_intent);
      const p = purchaseForCharge(db, { payment_intent: pi, metadata: {} });
      const status = text(obj.status);
      // An inquiry (warning_needs_response / warning_under_review) withdraws no money from the account.
      const inquiry = status.startsWith("warning_");
      const takeBack = type === "charge.dispute.funds_withdrawn" || (type === "charge.dispute.created" && !inquiry);
      const giveBack = type === "charge.dispute.funds_reinstated"
        || (type === "charge.dispute.closed" && (status === "won" || status === "warning_closed"));
      if (!p) outcome = "no matching purchase";
      else if (takeBack) outcome = recordCreditDispute(db, p.id, text(obj.id), "stripe") ? "dispute recorded" : "no change";
      else if (giveBack) outcome = recordCreditDisputeWon(db, p.id, text(obj.id), "stripe") ? "dispute won" : "no change";
      else if (type === "charge.dispute.created") outcome = "inquiry noted";
      else outcome = "no change";
      if (p) addAuditLog(db, null, "system", "stripe", "credits.stripe_event", { eventId, type, purchaseId: p.id, clientId: p.clientId, outcome });
    }
    db.run("INSERT INTO stripe_events (event_id, type, outcome, received_at) VALUES (?, ?, ?, ?)", [eventId, type, outcome.slice(0, 200), nowIso()]);
  });
  return outcome;
}

/** The webhook door: verify, then handle. Throws 400 on a bad signature (Stripe retries; nothing is written). */
export function receiveStripeWebhook(db: AppDb, rawBody: unknown, signature: unknown): string {
  const secret = process.env.STRIPE_WEBHOOK_SECRET || "";
  if (!secret) throw new HttpError(404, "Not found.");
  if (!Buffer.isBuffer(rawBody)) throw new HttpError(400, "Expected the raw event body.");
  if (!verifyStripeSignature(rawBody, text(signature), secret)) throw new HttpError(400, "Signature check failed.");
  let event: Row;
  try { event = JSON.parse(rawBody.toString("utf8")) as Row; } catch { throw new HttpError(400, "Not JSON."); }
  return handleStripeEvent(db, event);
}
