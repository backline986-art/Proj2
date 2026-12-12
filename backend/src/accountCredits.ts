// ---------------------------------------------------------------------------
// PREPAID ACCOUNT CREDITS (owner 2026-12-12: "the payment for tokens ... track it all right").
//
// A client buys a PACKAGE (price + bonus credits, the org's data in credit_packages). 1 credit = $1 off
// KEELIX'S OWN service fees. Credits NEVER pay a permit, portal or utility fee: those stay the client's
// card at the portal, or ours re-billed at cost. Keeping credits closed-loop (our own services only) is
// what keeps them outside money-transmission rules, so nothing here may ever offset a pass-through line.
//
// WHERE THE BALANCE COMES FROM. Nothing stores a balance:
//   + credit_ledger (append-only): a confirmed purchase writes a 'grant' (paid lot) and a 'bonus' (bonus
//     lot, may expire); refunds, disputes and a named person's adjustments are further rows. Every row
//     carries an idempotency key naming the one event it records, UNIQUE, so a retried webhook, a double
//     click or a replay writes nothing twice.
//   - spends, DERIVED like the onboarding credit (#208): each PAID gate row's account_credit_applied_usd,
//     and each account-credit line on a live (not void) invoice. A void or a re-quoted row moves the
//     balance with no hook, and a quoted row never holds credit another row could use.
//
// LOTS. The balance is walked in time order: bonus credits are used first (soonest to expire), then paid
// credits oldest first. Bonus credits expire CREDIT_BONUS_EXPIRY_DAYS after purchase (default 365; 0 =
// never); paid credits never expire. A refund gives back unused PAID credits only and forfeits that
// purchase's unused bonus. A dispute takes the whole purchase back; credits already used become a
// negative balance, and a negative balance holds new filings at the gate until it is settled.
//
// MONEY. This file never moves money. A purchase is confirmed only by a signed Stripe event
// (stripeCredits.ts) or by a NAMED person recording a payment received by invoice / wire / check. A
// refund is made by a person in Stripe (or by hand); Keelix only records what Stripe reports.
// Universal: nothing is keyed to a state, utility, portal or AHJ.
// ---------------------------------------------------------------------------
import type { AppDb } from "./db";
import { HttpError } from "./httpError";
import { id as newId } from "./ids";
import { text } from "./json";
import { nowIso } from "./time";

type Row = Record<string, unknown>;
const round2 = (n: number): number => Math.round(n * 100) / 100;

export interface CreditPackage {
  key: string;
  name: string;
  priceUsd: number;
  bonusCredits: number;
  totalCredits: number;
  sortOrder: number;
  active: boolean;
  setBy: string;
  updatedAt: string;
}

export type PurchaseStatus = "pending" | "processing" | "paid" | "failed" | "cancelled" | "refunded" | "disputed";

export interface CreditPurchase {
  id: string;
  clientId: string;
  packageKey: string;
  packageName: string;
  priceUsd: number;
  baseCredits: number;
  bonusCredits: number;
  status: PurchaseStatus;
  provider: string;
  providerRef: string;
  reference: string;
  requestedBy: string;
  createdAt: string;
  paidAt: string | null;
  bonusExpiresAt: string | null;
}

export interface CreditActivity {
  at: string;
  kind: string;
  credits: number;
  description: string;
}

export interface CreditBalance {
  /** Spendable credits now (paid + unexpired bonus), never below 0. */
  availableCredits: number;
  paidCredits: number;
  bonusCredits: number;
  /** Credits owed back (a disputed purchase whose credits were already used). Holds new filings. */
  owedCredits: number;
  /** Purchases confirmed, in dollars, and the share of them already earned by filings (pooled per purchase). */
  purchasedUsd: number;
  usedValueUsd: number;
  refundedUsd: number;
  /** Bonus credits that ran out unused, and their value at the purchase's pooled rate (breakage). */
  expiredBonusCredits: number;
  expiredValueUsd: number;
  /** Cash still owed back as service (deferred revenue): purchased - used value - refunded - expired value. */
  deferredUsd: number;
  nextBonusExpiry: string | null;
  hasLedger: boolean;
  activity: CreditActivity[];
  /** What took the credits back when some are owed, in words (#737): "a disputed payment", "a refund",
   *  or "a refund and a disputed payment". Empty when nothing is owed. */
  owedAfter: string;
}

// ── Settings ─────────────────────────────────────────────────────────────────────────────────────

export function bonusExpiryDays(): number {
  const raw = process.env.CREDIT_BONUS_EXPIRY_DAYS;
  const n = raw == null || raw === "" ? 365 : Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 365;
}

/** Most a client may buy in 24 hours. FinCEN's prepaid-access rules look at more than $10,000 to one
 *  person in one day, so the default stops there. */
export function dailyPurchaseCapUsd(): number {
  const n = Number(process.env.CREDIT_DAILY_CAP_USD || 10000);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 10000) : 10000;
}

// ── Packages ─────────────────────────────────────────────────────────────────────────────────────

function mapPackage(r: Row): CreditPackage {
  const price = Number(r.price_usd) || 0;
  const bonus = Number(r.bonus_credits) || 0;
  return {
    key: text(r.package_key),
    name: text(r.name),
    priceUsd: price,
    bonusCredits: bonus,
    totalCredits: round2(price + bonus),
    sortOrder: Number(r.sort_order) || 0,
    active: Number(r.active) === 1,
    setBy: text(r.set_by),
    updatedAt: text(r.updated_at),
  };
}

export function listCreditPackages(db: AppDb, orgId: string, opts: { activeOnly?: boolean } = {}): CreditPackage[] {
  return db.query<Row>(
    `SELECT * FROM credit_packages WHERE org_id = ? ${opts.activeOnly ? "AND active = 1" : ""} ORDER BY sort_order, price_usd`,
    [orgId],
  ).map(mapPackage);
}

const keyOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

/** Replace the org's package list (a named admin). Each entry: { name, priceUsd, bonusCredits, active? }.
 *  A package left out is set inactive, never deleted: purchases keep their key. */
export function setCreditPackages(db: AppDb, orgId: string, input: unknown, by: string): CreditPackage[] {
  if (!Array.isArray(input)) throw new HttpError(400, "Send packages as a list.");
  if (input.length > 20) throw new HttpError(400, "At most 20 packages.");
  const seen = new Set<string>();
  const clean = input.map((raw, i) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    const name = text(r.name).trim().slice(0, 60);
    if (!name) throw new HttpError(400, `Package ${i + 1} needs a name.`);
    const key = keyOf(text(r.key) || name);
    if (!key || seen.has(key)) throw new HttpError(400, `Two packages are called "${name}".`);
    seen.add(key);
    const price = Number(r.priceUsd);
    if (!Number.isFinite(price) || price <= 0 || price > dailyPurchaseCapUsd()) {
      throw new HttpError(400, `${name}: the price must be above $0 and at most $${dailyPurchaseCapUsd().toFixed(0)}.`);
    }
    const bonus = r.bonusCredits == null || r.bonusCredits === "" ? 0 : Number(r.bonusCredits);
    if (!Number.isFinite(bonus) || bonus < 0) throw new HttpError(400, `${name}: bonus credits must be 0 or more.`);
    // A bonus larger than half the price is almost certainly a typo (the proposal tops out at 25%).
    if (bonus > price * 0.5) throw new HttpError(400, `${name}: a bonus above 50% of the price is refused. Check the number.`);
    return { key, name, price: round2(price), bonus: round2(bonus), active: r.active === false ? 0 : 1, sort: i };
  });
  const ts = nowIso();
  db.transaction(() => {
    db.run("UPDATE credit_packages SET active = 0, updated_at = ? WHERE org_id = ?", [ts, orgId]);
    for (const p of clean) {
      db.run(
        `INSERT INTO credit_packages (org_id, package_key, name, price_usd, bonus_credits, sort_order, active, set_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(org_id, package_key) DO UPDATE SET name = excluded.name, price_usd = excluded.price_usd,
           bonus_credits = excluded.bonus_credits, sort_order = excluded.sort_order, active = excluded.active,
           set_by = excluded.set_by, updated_at = excluded.updated_at`,
        [orgId, p.key, p.name, p.price, p.bonus, p.sort, p.active, by, ts],
      );
    }
  });
  return listCreditPackages(db, orgId);
}

// ── Purchases ────────────────────────────────────────────────────────────────────────────────────

function mapPurchase(r: Row): CreditPurchase {
  return {
    id: text(r.id),
    clientId: text(r.client_id),
    packageKey: text(r.package_key),
    packageName: text(r.package_name),
    priceUsd: Number(r.price_usd) || 0,
    baseCredits: Number(r.base_credits) || 0,
    bonusCredits: Number(r.bonus_credits) || 0,
    status: text(r.status) as PurchaseStatus,
    provider: text(r.provider),
    providerRef: text(r.provider_ref),
    reference: text(r.reference),
    requestedBy: text(r.requested_by),
    createdAt: text(r.created_at),
    paidAt: r.paid_at ? text(r.paid_at) : null,
    bonusExpiresAt: r.bonus_expires_at ? text(r.bonus_expires_at) : null,
  };
}

export function getCreditPurchase(db: AppDb, purchaseId: string): CreditPurchase | null {
  const r = db.get<Row>("SELECT * FROM credit_purchases WHERE id = ?", [purchaseId]);
  return r ? mapPurchase(r) : null;
}

export function listCreditPurchases(db: AppDb, clientId: string): CreditPurchase[] {
  return db.query<Row>("SELECT * FROM credit_purchases WHERE client_id = ? ORDER BY created_at DESC", [clientId]).map(mapPurchase);
}

function clientOrg(db: AppDb, clientId: string): string {
  const c = db.get<Row>("SELECT org_id FROM clients WHERE id = ?", [clientId]);
  if (!c) throw new HttpError(404, "Client not found.");
  return text(c.org_id);
}

/** Dollars this client has bought or started buying in the last 24 hours (failed / cancelled left out). */
function boughtLastDay(db: AppDb, clientId: string): number {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  return Number(db.get<Row>(
    `SELECT COALESCE(SUM(price_usd), 0) AS n FROM credit_purchases
      WHERE client_id = ? AND created_at >= ? AND status IN ('pending', 'processing', 'paid')`,
    [clientId, since],
  )?.n ?? 0);
}

/** Start a purchase of one active package. Pending until a payment is confirmed. */
export function startCreditPurchase(
  db: AppDb,
  clientId: string,
  packageKey: unknown,
  opts: { provider: "stripe" | "manual"; requestedBy: string },
): CreditPurchase {
  const orgId = clientOrg(db, clientId);
  const pkg = listCreditPackages(db, orgId, { activeOnly: true }).find((p) => p.key === text(packageKey));
  if (!pkg) throw new HttpError(404, "That package is not offered.");
  if (boughtLastDay(db, clientId) + pkg.priceUsd > dailyPurchaseCapUsd()) {
    throw new HttpError(409, `At most $${dailyPurchaseCapUsd().toFixed(0)} of credits can be bought in 24 hours. Try a smaller package or wait a day.`);
  }
  const ts = nowIso();
  const purchaseId = newId();
  db.run(
    `INSERT INTO credit_purchases (id, org_id, client_id, package_key, package_name, price_usd, base_credits, bonus_credits, status,
       provider, requested_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
    [purchaseId, orgId, clientId, pkg.key, pkg.name, pkg.priceUsd, pkg.priceUsd, pkg.bonusCredits, opts.provider, opts.requestedBy.slice(0, 120), ts, ts],
  );
  return getCreditPurchase(db, purchaseId)!;
}

export function setPurchaseProviderRef(db: AppDb, purchaseId: string, providerRef: string): void {
  db.run("UPDATE credit_purchases SET provider_ref = ?, updated_at = ? WHERE id = ? AND provider_ref = ''", [providerRef, nowIso(), purchaseId]);
}

export function setPurchaseStatus(db: AppDb, purchaseId: string, status: PurchaseStatus, from: PurchaseStatus[]): boolean {
  const now = text(db.get<Row>("SELECT status FROM credit_purchases WHERE id = ?", [purchaseId])?.status);
  if (!from.includes(now as PurchaseStatus)) return false;
  db.run("UPDATE credit_purchases SET status = ?, updated_at = ? WHERE id = ? AND status = ?", [status, nowIso(), purchaseId, now]);
  return true;
}

function insertLedger(
  db: AppDb,
  e: { orgId: string; clientId: string; kind: string; lot: "paid" | "bonus"; credits: number; purchaseId?: string; expiresAt?: string | null; key: string; actor: string; note: string; at?: string },
): boolean {
  const exists = db.get<Row>("SELECT 1 AS x FROM credit_ledger WHERE idempotency_key = ?", [e.key]);
  if (exists) return false;
  db.run(
    `INSERT INTO credit_ledger (id, org_id, client_id, kind, lot, credits, purchase_id, expires_at, idempotency_key, actor, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [newId(), e.orgId, e.clientId, e.kind, e.lot, round2(e.credits), e.purchaseId ?? "", e.expiresAt ?? null, e.key, e.actor.slice(0, 120), e.note.slice(0, 300), e.at ?? nowIso()],
  );
  return true;
}

/** A CONFIRMED payment: grant the purchase's credits once. Returns false when it was already granted. */
export function confirmCreditPurchase(
  db: AppDb,
  purchaseId: string,
  confirm: { actor: string; reference?: string; paymentIntent?: string; amountUsd?: number },
): boolean {
  return db.transaction(() => {
    const p = getCreditPurchase(db, purchaseId);
    if (!p) throw new HttpError(404, "Purchase not found.");
    if (p.status === "paid" || p.status === "refunded" || p.status === "disputed") return false;
    if (confirm.amountUsd != null && Math.abs(confirm.amountUsd - p.priceUsd) > 0.005) {
      throw new HttpError(409, `The payment ($${confirm.amountUsd.toFixed(2)}) is not the package price ($${p.priceUsd.toFixed(2)}). Nothing was credited.`);
    }
    const ts = nowIso();
    const days = bonusExpiryDays();
    const expires = p.bonusCredits > 0 && days > 0 ? new Date(Date.now() + days * 86400_000).toISOString() : null;
    db.run(
      `UPDATE credit_purchases SET status = 'paid', paid_at = ?, bonus_expires_at = ?, reference = CASE WHEN ? <> '' THEN ? ELSE reference END,
         payment_intent = CASE WHEN ? <> '' THEN ? ELSE payment_intent END, updated_at = ? WHERE id = ?`,
      [ts, expires, text(confirm.reference), text(confirm.reference).slice(0, 200), text(confirm.paymentIntent), text(confirm.paymentIntent), ts, p.id],
    );
    const orgId = clientOrg(db, p.clientId);
    insertLedger(db, { orgId, clientId: p.clientId, kind: "grant", lot: "paid", credits: p.baseCredits, purchaseId: p.id, key: `grant:${p.id}`, actor: confirm.actor, note: `${p.packageName}: $${p.priceUsd.toFixed(2)} paid`, at: ts });
    if (p.bonusCredits > 0) {
      insertLedger(db, { orgId, clientId: p.clientId, kind: "bonus", lot: "bonus", credits: p.bonusCredits, purchaseId: p.id, expiresAt: expires, key: `bonus:${p.id}`, actor: confirm.actor, note: `${p.packageName}: bonus credits`, at: ts });
    }
    return true;
  });
}

/** A named person records a payment received outside Stripe (Mercury invoice, wire, check). */
export function recordManualCreditPayment(db: AppDb, clientId: string, packageKey: unknown, reference: unknown, by: string): CreditPurchase {
  const ref = text(reference).trim();
  if (!ref) throw new HttpError(400, "Give the payment's reference (the bank transaction, invoice or check number).");
  const p = startCreditPurchase(db, clientId, packageKey, { provider: "manual", requestedBy: by });
  confirmCreditPurchase(db, p.id, { actor: by, reference: ref });
  return getCreditPurchase(db, p.id)!;
}

/** Price per credit of one purchase: what was paid over every credit it gave, bonus included (pooled). */
function unitUsd(p: CreditPurchase): number {
  const total = p.baseCredits + p.bonusCredits;
  return total > 0 ? p.priceUsd / total : 0;
}

/** Stripe reported a refund (cumulative amountRefundedUsd). The refunded dollars take back credits at the
 *  purchase's pooled price per credit (bonus credits are not cash, so a full refund ends them too).
 *  Credits already used that a refund takes back become owed. Idempotent per cumulative amount. */
export function recordCreditRefund(db: AppDb, purchaseId: string, amountRefundedUsd: number, actor: string, eventRef: string): boolean {
  return db.transaction(() => {
    const p = getCreditPurchase(db, purchaseId);
    if (!p || (p.status !== "paid" && p.status !== "refunded")) return false;
    const orgId = clientOrg(db, p.clientId);
    const already = -Number(db.get<Row>("SELECT COALESCE(SUM(credits), 0) AS n FROM credit_ledger WHERE purchase_id = ? AND kind = 'refund'", [p.id])?.n ?? 0);
    const unit = unitUsd(p);
    const total = p.baseCredits + p.bonusCredits;
    const refunded = Math.min(p.priceUsd, Math.max(0, amountRefundedUsd));
    const target = round2(refunded >= p.priceUsd - 0.005 ? total : Math.min(total, unit > 0 ? refunded / unit : 0));
    const delta = round2(target - already);
    let wrote = false;
    if (delta > 0) wrote = insertLedger(db, { orgId, clientId: p.clientId, kind: "refund", lot: "paid", credits: -delta, purchaseId: p.id, key: `refund:${p.id}:${target}`, actor, note: `Refund, $${refunded.toFixed(2)} in all (${eventRef})` });
    if (target >= total) setPurchaseStatus(db, p.id, "refunded", ["paid"]);
    return wrote;
  });
}

/** Stripe reported a dispute (chargeback): the whole purchase is taken back. Used credits become owed. */
export function recordCreditDispute(db: AppDb, purchaseId: string, disputeId: string, actor: string): boolean {
  return db.transaction(() => {
    const p = getCreditPurchase(db, purchaseId);
    if (!p || p.status === "pending" || p.status === "processing") return false;
    const orgId = clientOrg(db, p.clientId);
    // What earlier refunds already took back is not taken twice.
    const refunded = -Number(db.get<Row>("SELECT COALESCE(SUM(credits), 0) AS n FROM credit_ledger WHERE purchase_id = ? AND kind = 'refund'", [p.id])?.n ?? 0);
    const credits = round2(p.baseCredits + p.bonusCredits - refunded);
    const wrote = credits > 0 && insertLedger(db, { orgId, clientId: p.clientId, kind: "dispute", lot: "paid", credits: -credits, purchaseId: p.id, key: `dispute:${disputeId}`, actor, note: `Payment disputed (${disputeId})` });
    setPurchaseStatus(db, p.id, "disputed", ["paid", "refunded"]);
    return wrote;
  });
}

/** The dispute was decided in our favour: what it took comes back, as paid credits. */
export function recordCreditDisputeWon(db: AppDb, purchaseId: string, disputeId: string, actor: string): boolean {
  return db.transaction(() => {
    const p = getCreditPurchase(db, purchaseId);
    if (!p) return false;
    const taken = db.get<Row>("SELECT credits FROM credit_ledger WHERE idempotency_key = ?", [`dispute:${disputeId}`]);
    if (!taken) return false;
    const orgId = clientOrg(db, p.clientId);
    const wrote = insertLedger(db, { orgId, clientId: p.clientId, kind: "dispute_won", lot: "paid", credits: -Number(taken.credits), purchaseId: p.id, key: `dispute-won:${disputeId}`, actor, note: `Dispute won (${disputeId})` });
    setPurchaseStatus(db, p.id, "paid", ["disputed"]);
    return wrote;
  });
}

/** A named admin's goodwill or correction entry (bonus lot when adding, so it is never refundable cash). */
export function adjustCredits(db: AppDb, clientId: string, credits: unknown, reason: unknown, by: string): void {
  const n = Number(credits);
  if (!Number.isFinite(n) || n === 0 || Math.abs(n) > 10000) throw new HttpError(400, "Give a number of credits between -10,000 and 10,000, not 0.");
  const why = text(reason).trim();
  if (!why) throw new HttpError(400, "Say why the credits are adjusted: it is recorded.");
  const orgId = clientOrg(db, clientId);
  insertLedger(db, { orgId, clientId, kind: "adjust", lot: n > 0 ? "bonus" : "paid", credits: n, key: `adjust:${newId()}`, actor: by, note: why });
}

// ── The balance: one time-ordered walk over grants, reversals and spends ───────────────────────

interface Lot { purchaseId: string; lot: "paid" | "bonus"; remaining: number; expiresAt: string | null; unitUsd: number; createdAt: string }

interface WalkEvent { at: string; order: number; apply: (s: WalkState) => void; activity?: CreditActivity }
interface WalkState { lots: Lot[]; owed: number; usedValue: number; expiredCredits: number; expiredValue: number }

function spendFromLots(s: WalkState, credits: number, at: string): void {
  let left = credits;
  // Bonus first (soonest expiry first), then paid oldest first. Expired lots are already gone.
  const order = [...s.lots].filter((l) => l.remaining > 0)
    .sort((a, b) => (a.lot === b.lot ? (a.lot === "bonus" ? (a.expiresAt || "9").localeCompare(b.expiresAt || "9") : a.createdAt.localeCompare(b.createdAt)) : a.lot === "bonus" ? -1 : 1));
  for (const l of order) {
    if (left <= 0) break;
    if (l.expiresAt && l.expiresAt <= at) continue;
    const take = Math.min(l.remaining, left);
    l.remaining = round2(l.remaining - take);
    s.usedValue += take * l.unitUsd;
    left = round2(left - take);
  }
  if (left > 0) s.owed = round2(s.owed + left);
}

function walk(db: AppDb, clientId: string, exceptPaymentId = ""): { state: WalkState; events: WalkEvent[]; hasLedger: boolean; purchasedUsd: number; refundedUsd: number } {
  const ledger = db.query<Row>("SELECT * FROM credit_ledger WHERE client_id = ? ORDER BY created_at, rowid", [clientId]);
  const purchases = new Map(db.query<Row>("SELECT * FROM credit_purchases WHERE client_id = ?", [clientId]).map((r) => [text(r.id), mapPurchase(r)]));
  const unit = (pid: string): number => {
    const p = purchases.get(pid);
    return p && p.baseCredits + p.bonusCredits > 0 ? p.priceUsd / (p.baseCredits + p.bonusCredits) : 0;
  };
  const events: WalkEvent[] = [];
  let purchasedUsd = 0;
  let refundedUsd = 0;
  for (const r of ledger) {
    const credits = Number(r.credits) || 0;
    const pid = text(r.purchase_id);
    const lot = text(r.lot) === "bonus" ? "bonus" : "paid";
    const kind = text(r.kind);
    const at = text(r.created_at);
    if (kind === "grant") purchasedUsd += purchases.get(pid)?.priceUsd ?? 0;
    // Money handed back (refund) or pulled back (dispute), at the purchase's pooled price per credit.
    if (kind === "refund" || kind === "dispute") refundedUsd += -credits * unit(pid);
    if (kind === "dispute_won") refundedUsd -= credits * unit(pid);
    events.push({
      at, order: 0,
      activity: { at, kind, credits, description: text(r.note) },
      apply: (s) => {
        if (credits > 0) {
          // A grant first pays back anything owed.
          let add = credits;
          if (s.owed > 0) { const pay = Math.min(s.owed, add); s.owed = round2(s.owed - pay); add = round2(add - pay); }
          if (add > 0) s.lots.push({ purchaseId: pid, lot, remaining: add, expiresAt: r.expires_at ? text(r.expires_at) : null, unitUsd: kind === "adjust" ? 0 : unit(pid), createdAt: at });
          return;
        }
        // A refund / dispute takes from its own purchase's lots (bonus first); credits of it already
        // used become owed. A negative adjustment is spent like a filing.
        let left = -credits;
        if (!pid) { spendFromLots(s, left, at); return; }
        for (const l of [...s.lots].filter((x) => x.purchaseId === pid).sort((a, b) => (a.lot === b.lot ? 0 : a.lot === "bonus" ? -1 : 1))) {
          if (left <= 0) break;
          const take = Math.min(l.remaining, left);
          l.remaining = round2(l.remaining - take);
          left = round2(left - take);
        }
        if (left > 0) s.owed = round2(s.owed + left);
      },
    });
    const exp = r.expires_at ? text(r.expires_at) : "";
    if (credits > 0 && lot === "bonus" && exp) {
      events.push({
        // Never before its own grant (a back-dated expiry still expires, right after the grant).
        at: exp < at ? at : exp, order: 1,
        apply: (s) => {
          for (const l of s.lots) {
            if (l.purchaseId === pid && l.lot === "bonus" && l.expiresAt === exp && l.remaining > 0) {
              s.expiredCredits = round2(s.expiredCredits + l.remaining);
              s.expiredValue += l.remaining * l.unitUsd;
              l.remaining = 0;
            }
          }
        },
      });
    }
  }
  // Spends: paid gate rows, and account-credit lines on live invoices.
  const gate = db.query<Row>(
    `SELECT sp.id, sp.account_credit_applied_usd AS c, COALESCE(sp.paid_at, sp.updated_at) AS at, sp.track, p.id AS pid,
            p.homeowner_name AS homeowner, p.project_address AS address
       FROM submission_payments sp JOIN projects p ON p.id = sp.project_id
      WHERE p.client_id = ? AND sp.status = 'paid' AND sp.account_credit_applied_usd > 0 AND sp.id <> ?`,
    [clientId, exceptPaymentId],
  );
  for (const g of gate) {
    const c = Number(g.c) || 0;
    const at = text(g.at);
    // Name the job (#737): a bare "Filing fee (permit)" does not tell the client which of their jobs it was.
    const job = text(g.address) || text(g.homeowner);
    const filing = text(g.track) === "nem" ? "Interconnection filing" : text(g.track) === "permit" ? "Permit filing" : "Filing";
    events.push({ at, order: 2, activity: { at, kind: "spend", credits: -c, description: `${filing} fee${job ? ` for ${job}` : ""} paid from credits` }, apply: (s) => spendFromLots(s, c, at) });
  }
  const lines = db.query<Row>(
    `SELECT l.amount_usd AS a, i.created_at AS at, i.number AS num FROM client_invoice_lines l JOIN client_invoices i ON i.id = l.invoice_id
      WHERE i.client_id = ? AND i.status <> 'void' AND l.basis = 'account_credit' AND l.amount_usd < 0 AND l.released_at IS NULL`,
    [clientId],
  );
  for (const l of lines) {
    const c = -Number(l.a) || 0;
    const at = text(l.at);
    events.push({ at, order: 2, activity: { at, kind: "spend", credits: -c, description: `Credits applied on invoice ${text(l.num)}` }, apply: (s) => spendFromLots(s, c, at) });
  }
  const now = nowIso();
  const state: WalkState = { lots: [], owed: 0, usedValue: 0, expiredCredits: 0, expiredValue: 0 };
  events.filter((e) => e.at <= now || e.order !== 1)
    .sort((a, b) => a.at.localeCompare(b.at) || a.order - b.order)
    .forEach((e) => e.apply(state));
  return { state, events, hasLedger: ledger.length > 0, purchasedUsd, refundedUsd };
}

/** The client's credits now. `exceptPaymentId` leaves one gate row's spend out (the row being re-quoted). Reads only. */
export function creditBalance(db: AppDb, clientId: string | null | undefined, exceptPaymentId = ""): CreditBalance {
  const empty: CreditBalance = {
    availableCredits: 0, paidCredits: 0, bonusCredits: 0, owedCredits: 0, purchasedUsd: 0, usedValueUsd: 0, refundedUsd: 0,
    expiredBonusCredits: 0, expiredValueUsd: 0, deferredUsd: 0, nextBonusExpiry: null, hasLedger: false, activity: [], owedAfter: "",
  };
  if (!clientId) return empty;
  const { state, events, hasLedger, purchasedUsd, refundedUsd } = walk(db, clientId, exceptPaymentId);
  if (!hasLedger) return empty;
  const now = nowIso();
  const live = state.lots.filter((l) => l.remaining > 0 && !(l.expiresAt && l.expiresAt <= now));
  const paid = round2(live.filter((l) => l.lot === "paid").reduce((t, l) => t + l.remaining, 0));
  const bonus = round2(live.filter((l) => l.lot === "bonus").reduce((t, l) => t + l.remaining, 0));
  const expiries = live.filter((l) => l.lot === "bonus" && l.expiresAt).map((l) => l.expiresAt!).sort();
  const usedValueUsd = round2(state.usedValue);
  const expiredValueUsd = round2(state.expiredValue);
  return {
    availableCredits: state.owed > 0 ? 0 : round2(paid + bonus),
    paidCredits: paid,
    bonusCredits: bonus,
    owedCredits: round2(state.owed),
    purchasedUsd: round2(purchasedUsd),
    usedValueUsd,
    refundedUsd: round2(refundedUsd),
    expiredBonusCredits: round2(state.expiredCredits),
    expiredValueUsd,
    deferredUsd: round2(Math.max(0, purchasedUsd - usedValueUsd - refundedUsd - expiredValueUsd)),
    nextBonusExpiry: expiries[0] ?? null,
    hasLedger,
    activity: events.filter((e) => e.activity).map((e) => e.activity!).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 100),
    owedAfter: state.owed > 0 ? owedAfterWords(events) : "",
  };
}

/** "a refund and a disputed payment": what the ledger shows took credits back (#737). */
function owedAfterWords(events: WalkEvent[]): string {
  const kinds = new Set(events.map((e) => e.activity?.kind).filter(Boolean));
  const parts = [kinds.has("refund") ? "a refund" : "", kinds.has("dispute") ? "a disputed payment" : ""].filter(Boolean);
  return parts.length ? parts.join(" and ") : "a disputed payment";
}

/** A credits-history line as the CLIENT reads it (#737): the payment processor's event, refund and
 *  dispute ids ("(evt_…)", "(dp_…)", "(re_…)") are ours to trace, not theirs to read. */
export function clientActivityText(description: string): string {
  return String(description ?? "").replace(/\s*\([^()]*\b(?:evt|dp|du|re|pi|ch|cs|py|in|pm|src)_[A-Za-z0-9]+[^()]*\)/g, "").trim();
}

export function creditSentence(b: CreditBalance): string {
  if (b.owedCredits > 0) return `Account credits: ${b.owedCredits.toFixed(2)} credits owed back after ${b.owedAfter || "a disputed payment"}. New filings wait until it is settled.`;
  return `Account credits: ${b.availableCredits.toFixed(2)} available (${b.paidCredits.toFixed(2)} paid, ${b.bonusCredits.toFixed(2)} bonus).`;
}

/** Org-wide finance view: every client with a ledger, and the totals a bookkeeper posts (deferred revenue). */
export function creditsReport(db: AppDb, orgId: string): {
  clients: Array<{ clientId: string; clientName: string; balance: Omit<CreditBalance, "activity"> }>;
  totals: { purchasedUsd: number; usedValueUsd: number; refundedUsd: number; expiredValueUsd: number; deferredUsd: number; availableCredits: number; owedCredits: number };
} {
  const ids = db.query<Row>(
    `SELECT DISTINCT l.client_id AS id, COALESCE(NULLIF(c.company_name, ''), c.legal_business_name, '') AS name
       FROM credit_ledger l JOIN clients c ON c.id = l.client_id WHERE l.org_id = ? ORDER BY name`,
    [orgId],
  );
  const clients = ids.map((r) => {
    const { activity: _a, ...balance } = creditBalance(db, text(r.id));
    return { clientId: text(r.id), clientName: text(r.name), balance };
  });
  const sum = (f: (b: Omit<CreditBalance, "activity">) => number): number => round2(clients.reduce((t, c) => t + f(c.balance), 0));
  return {
    clients,
    totals: {
      purchasedUsd: sum((b) => b.purchasedUsd), usedValueUsd: sum((b) => b.usedValueUsd), refundedUsd: sum((b) => b.refundedUsd),
      expiredValueUsd: sum((b) => b.expiredValueUsd), deferredUsd: sum((b) => b.deferredUsd),
      availableCredits: sum((b) => b.availableCredits), owedCredits: sum((b) => b.owedCredits),
    },
  };
}
