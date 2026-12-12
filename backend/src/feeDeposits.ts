// ---------------------------------------------------------------------------
// A FEE DEPOSIT UP FRONT, PER CLIENT (owner 2026-12-12: "We can have them pay before too ... Sure, if we
// can keep it all automated billing so it works good").
//
// For a client switched to it (clients.fee_deposit = 'on'), a filing whose city or utility fee WE pay
// (the fee agreement is 'keelix-pays': the login's, else the client's choice) first bills a DEPOSIT: the
// job's fee estimate (the quote ladder, a published or printed schedule ahead of any heuristic) plus a
// cushion (clients.fee_deposit_cushion_pct, default 10). The filing waits at the staging door, before any
// run starts, until that deposit invoice is marked paid. Once a person records the real fee (Paid with its
// receipt), the job's fee invoice carries the actual fee AND the deposit taken off it, so the next bill
// settles the difference by itself: a small charge if the estimate was low, a credit back if it was high.
//
// ALL AUTOMATIC, NOTHING SENT OR CHARGED. The deposit invoice is drafted by the door; sending it to the
// client stays a person's click (like every invoice), and nothing here charges a card. A job with no fee
// estimate asks no deposit and falls back to the fee limit (feeFloat.ts), and says so.
//
// PASS-THROUGH, NEVER REVENUE, NEVER CREDITS. A deposit and its application are 'reimbursement' lines:
// they post to the pass-through Item in QuickBooks, they sit in the pass-through columns of the books
// report, and prepaid credits never touch them (clientInvoices.assertCreditsPayOnlyOurFees). A deposit is
// money a client advances for a fee we pay on its behalf: CPA/attorney to confirm before a client is
// switched on (it is off by default).
//
// One deposit per (project, billing track), fixed when requested. Universal: nothing is keyed to a state,
// utility, portal or AHJ.
// ---------------------------------------------------------------------------
import type { AppDb } from "./db";
import type { ProjectRecord } from "../../shared/src/types";
import { HttpError } from "./httpError";
import { id as newId } from "./ids";
import { text } from "./json";
import { nowIso } from "./time";
import { billingTrack, feeResponsibilityNow, getSubmissionPayment, readPaymentQuote } from "./submissionFees";

type Row = Record<string, unknown>;
const round2 = (n: number): number => Math.round(n * 100) / 100;
export const DEFAULT_DEPOSIT_CUSHION_PCT = 10;
const TRACK_NAME = { permit: "permit", nem: "interconnection" } as const;

export interface FeeDeposit {
  id: string;
  projectId: string;
  track: "permit" | "nem";
  amountUsd: number;
  estimateUsd: number;
  cushionPct: number;
  basis: string;
  requestedBy: string;
  requestedAt: string;
}

/** Is the client on deposits, and with what cushion? */
export function depositSettings(db: AppDb, clientId: string | null | undefined): { on: boolean; cushionPct: number } {
  if (!clientId) return { on: false, cushionPct: DEFAULT_DEPOSIT_CUSHION_PCT };
  const row = db.get<Row>("SELECT fee_deposit, fee_deposit_cushion_pct FROM clients WHERE id = ?", [clientId]);
  const pct = row?.fee_deposit_cushion_pct;
  const cushionPct = pct != null && pct !== "" && Number.isFinite(Number(pct)) && Number(pct) >= 0 && Number(pct) <= 100 ? Number(pct) : DEFAULT_DEPOSIT_CUSHION_PCT;
  return { on: text(row?.fee_deposit).trim().toLowerCase() === "on", cushionPct };
}

/** A deposit is asked on this track: the client is on deposits and the fee is ours to pay. */
export function depositApplies(db: AppDb, project: ProjectRecord, trackInput?: string | null): boolean {
  const clientId = text(project.clientId);
  if (!clientId || !depositSettings(db, clientId).on) return false;
  return feeResponsibilityNow(db, project, billingTrack(trackInput)) === "keelix-pays";
}

function mapDeposit(r: Row): FeeDeposit {
  return {
    id: text(r.id), projectId: text(r.project_id), track: text(r.track) === "nem" ? "nem" : "permit",
    amountUsd: Number(r.amount_usd) || 0, estimateUsd: Number(r.estimate_usd) || 0, cushionPct: Number(r.cushion_pct) || 0,
    basis: text(r.basis), requestedBy: text(r.requested_by), requestedAt: text(r.requested_at),
  };
}

export function getFeeDeposit(db: AppDb, projectId: string, track: "permit" | "nem"): FeeDeposit | null {
  const r = db.get<Row>("SELECT * FROM fee_deposits WHERE project_id = ? AND track = ?", [projectId, track]);
  return r ? mapDeposit(r) : null;
}

export function listClientDeposits(db: AppDb, clientId: string): FeeDeposit[] {
  return db.query<Row>(
    "SELECT d.* FROM fee_deposits d JOIN projects p ON p.id = d.project_id WHERE p.client_id = ? ORDER BY d.requested_at, d.id",
    [clientId],
  ).map(mapDeposit);
}

/** The live invoice line a deposit (or its application) sits on, with that invoice's status. */
export function depositLine(db: AppDb, lineKey: string): { invoiceId: string; number: string; status: string } | null {
  const r = db.get<Row>(
    `SELECT i.id, i.number, i.status FROM client_invoice_lines l JOIN client_invoices i ON i.id = l.invoice_id
      WHERE l.line_key = ? AND l.released_at IS NULL LIMIT 1`,
    [lineKey],
  );
  return r ? { invoiceId: text(r.id), number: text(r.number), status: text(r.status) } : null;
}

export const depositKey = (d: { id: string }): string => `deposit:${d.id}`;
export const depositAppliedKey = (d: { id: string }): string => `deposit-applied:${d.id}`;

/** Record the deposit for this track: the quote's fee + the cushion. null when no fee is known (then no
 *  deposit is asked and the fee limit applies). Idempotent: an existing deposit is returned as it was. */
export function requestFeeDeposit(db: AppDb, project: ProjectRecord, trackInput: string | null | undefined, by: string): FeeDeposit | null {
  const track = billingTrack(trackInput);
  const existing = getFeeDeposit(db, project.id, track);
  if (existing) return existing;
  const quote = readPaymentQuote(db, project, track);
  const estimate = quote.permitFeeUsd;
  if (estimate == null || !Number.isFinite(estimate) || estimate <= 0) return null;
  const { cushionPct } = depositSettings(db, project.clientId);
  const amount = round2(estimate * (1 + cushionPct / 100));
  const ts = nowIso();
  db.run(
    `INSERT INTO fee_deposits (id, project_id, track, amount_usd, estimate_usd, cushion_pct, basis, requested_by, requested_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [newId(), project.id, track, amount, round2(estimate), cushionPct, text(quote.permitFeeBasis).slice(0, 500), text(by).slice(0, 120), ts],
  );
  return getFeeDeposit(db, project.id, track);
}

/** THE STATEMENT'S DEPOSIT LINES for a client (clientInvoices.buildClientStatement): each deposit not yet
 *  on a live invoice, and, once the deposit invoice is PAID and the real fee is recorded, the deposit
 *  taken off that fee. Both 'reimbursement' (pass-through). Lines dated before periodEnd only. */
export interface DepositLedgerLine {
  lineKey: string; projectId: string; track: "permit" | "nem"; role: "charge" | "adjustment"; basis: string;
  amountUsd: number; description: string; eventAt: string; reconciliation: string;
}
export function depositLedgerLines(db: AppDb, clientId: string, periodEnd: string): DepositLedgerLine[] {
  const out: DepositLedgerLine[] = [];
  for (const d of listClientDeposits(db, clientId)) {
    const name = TRACK_NAME[d.track];
    if (!depositLine(db, depositKey(d)) && d.requestedAt.slice(0, 10) < periodEnd) {
      out.push({
        lineKey: depositKey(d), projectId: d.projectId, track: d.track, role: "charge", basis: "fee_deposit",
        amountUsd: d.amountUsd,
        description: `Fee deposit — ${name} fee, estimated $${d.estimateUsd.toFixed(2)} + ${d.cushionPct}%; settled against the real fee once it is paid`,
        eventAt: d.requestedAt, reconciliation: d.basis,
      });
    }
    const paidOn = depositLine(db, depositKey(d));
    if (paidOn?.status !== "paid" || depositLine(db, depositAppliedKey(d))) continue;
    const row = getSubmissionPayment(db, d.projectId, d.track);
    if (row?.permitFeeActualUsd == null) continue;
    const at = text(row.feeRecordedAt) || nowIso();
    if (at.slice(0, 10) >= periodEnd) continue;
    const diff = round2(row.permitFeeActualUsd - d.amountUsd);
    out.push({
      lineKey: depositAppliedKey(d), projectId: d.projectId, track: d.track, role: "adjustment", basis: "fee_deposit_applied",
      amountUsd: -d.amountUsd,
      description: `Fee deposit paid on invoice ${paidOn.number}, taken off the ${name} fee above`
        + (diff > 0 ? ` ($${diff.toFixed(2)} still due)` : diff < 0 ? ` ($${(-diff).toFixed(2)} credited back)` : " (settled exactly)"),
      eventAt: at, reconciliation: `Deposit $${d.amountUsd.toFixed(2)} against the recorded fee $${row.permitFeeActualUsd.toFixed(2)}.`,
    });
  }
  return out;
}

/** THE STAGING DOOR (before any run starts): a filing on deposits waits until its deposit invoice is
 *  paid. The first time, it drafts the deposit invoice (draft = a person sends it). No fee estimate:
 *  no deposit, the fee limit decides. A stop only (402, like the other money doors). */
export async function assertFeeDepositPaid(db: AppDb, project: ProjectRecord, trackInput: string | null | undefined, by = "staging door"): Promise<void> {
  if (!depositApplies(db, project, trackInput)) return;
  const dep = requestFeeDeposit(db, project, trackInput, by);
  if (!dep) return;
  let on = depositLine(db, depositKey(dep));
  if (!on) {
    // Drafted (or re-drafted after a void) on the job's own invoice. Dynamic: clientInvoices imports
    // repository, which calls this door.
    const { draftJobFeeInvoice } = await import("./clientInvoices");
    draftJobFeeInvoice(db, text(project.clientId), project.id, by);
    on = depositLine(db, depositKey(dep));
  }
  if (on?.status === "paid") return;
  const where = on ? `invoice ${on.number} (${on.status === "draft" ? "a draft: send it to the client" : "sent, not paid yet"})` : "the next statement";
  throw new HttpError(402,
    `This filing waits for its fee deposit: $${dep.amountUsd.toFixed(2)} (the ${TRACK_NAME[dep.track]} fee estimate $${dep.estimateUsd.toFixed(2)} + ${dep.cushionPct}%), on ${where}. `
    + "It goes ahead once the invoice is marked paid. Or switch the client off deposits.",
    { feeDeposit: true, depositUsd: dep.amountUsd, invoiceId: on?.invoiceId ?? "", invoiceNumber: on?.number ?? "" });
}
