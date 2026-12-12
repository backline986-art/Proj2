// ---------------------------------------------------------------------------
// PASS-THROUGH FEES APART FROM REVENUE, FOR THE BOOKS (owner 2026-12-12).
//
// Keelix fronts city and utility fees on its card and bills the exact amount back. That money is
// never revenue: it goes out on the card and comes back from the client at cost. This report keeps
// it in its own columns beside Keelix's own fees, per client, for a period:
//
//   fronted on our card   each Paid a person recorded with a receipt in the period (trackPaid.ts)
//   billed / collected    the pass-through lines (kind 'reimbursement') on invoices sent or paid in the
//                         period, beside our own fee lines (service + onboarding, net of credits)
//   still owed back       what the client owes us for fees we fronted, now (feeFloat.ts)
//
// Reads only. Universal: nothing is keyed to a state, utility, portal or AHJ. Org-scoped by the
// caller's filter (null = every org, superadmin), the data-layer convention.
// ---------------------------------------------------------------------------
import type { AppDb } from "./db";
import { HttpError } from "./httpError";
import { text } from "./json";
import { feeFloat } from "./feeFloat";

type Row = Record<string, unknown>;
const round2 = (n: number): number => Math.round(n * 100) / 100;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface PassThroughClientRow {
  clientId: string;
  clientName: string;
  /** Fees we paid on our card in the period (Paid with a receipt). Cash out, not an expense. */
  frontedOnCardUsd: number;
  /** Pass-through lines on invoices issued in the period. Not revenue. */
  passThroughBilledUsd: number;
  /** Pass-through lines on invoices marked paid in the period. Not revenue. */
  passThroughCollectedUsd: number;
  /** Our own fees (service + onboarding, credits applied) on invoices issued in the period. Revenue. */
  revenueBilledUsd: number;
  /** Our own fees on invoices marked paid in the period. Revenue. */
  revenueCollectedUsd: number;
  /** Fees we fronted that the client has not paid back yet, today, and its limit. */
  stillOwedBackUsd: number;
  limitUsd: number;
}

export interface PassThroughReport {
  from: string;
  to: string;
  clients: PassThroughClientRow[];
  totals: Omit<PassThroughClientRow, "clientId" | "clientName" | "limitUsd">;
  note: string;
}

/** The period [from, to): ISO dates. Defaults to this month so far. */
export function resolveReportPeriod(input: { from?: unknown; to?: unknown }, now = new Date()): { from: string; to: string } {
  const from = text(input.from).trim() || `${now.toISOString().slice(0, 7)}-01`;
  const to = text(input.to).trim() || new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);
  if (!DAY.test(from) || !DAY.test(to)) throw new HttpError(400, "Give from and to as dates (YYYY-MM-DD).");
  if (to <= from) throw new HttpError(400, "The end date must be after the start date.");
  return { from, to };
}

export function buildPassThroughReport(db: AppDb, orgId: string | null, input: { from?: unknown; to?: unknown } = {}): PassThroughReport {
  const { from, to } = resolveReportPeriod(input);
  const clients = db.query<Row>(
    `SELECT id, company_name, legal_business_name FROM clients ${orgId == null ? "" : "WHERE org_id = ?"} ORDER BY company_name`,
    orgId == null ? [] : [orgId],
  );
  const lineSums = (clientId: string, dateCol: "issued_at" | "paid_at", statuses: string[]): { pass: number; ours: number } => {
    const rows = db.query<Row>(
      `SELECT l.kind AS kind, COALESCE(SUM(l.amount_usd), 0) AS n
         FROM client_invoice_lines l JOIN client_invoices i ON i.id = l.invoice_id
        WHERE i.client_id = ? AND i.status IN (${statuses.map(() => "?").join(",")})
          AND substr(i.${dateCol}, 1, 10) >= ? AND substr(i.${dateCol}, 1, 10) < ?
          AND l.released_at IS NULL AND l.already_paid = 0
        GROUP BY l.kind`,
      [clientId, ...statuses, from, to],
    );
    const by = new Map(rows.map((r) => [text(r.kind), Number(r.n) || 0] as const));
    return { pass: round2(by.get("reimbursement") ?? 0), ours: round2((by.get("service") ?? 0) + (by.get("onboarding") ?? 0)) };
  };
  const out: PassThroughClientRow[] = [];
  for (const c of clients) {
    const clientId = text(c.id);
    const fronted = Number(db.get<Row>(
      `SELECT COALESCE(SUM(t.amount_usd), 0) AS n FROM track_fee_payments t JOIN projects p ON p.id = t.project_id
        WHERE p.client_id = ? AND TRIM(COALESCE(t.receipt_ref, '')) <> '' AND substr(t.paid_at, 1, 10) >= ? AND substr(t.paid_at, 1, 10) < ?`,
      [clientId, from, to],
    )?.n ?? 0);
    const billed = lineSums(clientId, "issued_at", ["sent", "paid"]);
    const collected = lineSums(clientId, "paid_at", ["paid"]);
    const float = feeFloat(db, clientId);
    const row: PassThroughClientRow = {
      clientId,
      clientName: text(c.company_name) || text(c.legal_business_name),
      frontedOnCardUsd: round2(fronted),
      passThroughBilledUsd: billed.pass,
      passThroughCollectedUsd: collected.pass,
      revenueBilledUsd: billed.ours,
      revenueCollectedUsd: collected.ours,
      stillOwedBackUsd: float.owedUsd,
      limitUsd: float.limitUsd,
    };
    if (row.frontedOnCardUsd || row.passThroughBilledUsd || row.passThroughCollectedUsd || row.revenueBilledUsd
      || row.revenueCollectedUsd || row.stillOwedBackUsd) out.push(row);
  }
  const sum = (k: keyof PassThroughReport["totals"]): number => round2(out.reduce((t, r) => t + r[k], 0));
  return {
    from,
    to,
    clients: out,
    totals: {
      frontedOnCardUsd: sum("frontedOnCardUsd"),
      passThroughBilledUsd: sum("passThroughBilledUsd"),
      passThroughCollectedUsd: sum("passThroughCollectedUsd"),
      revenueBilledUsd: sum("revenueBilledUsd"),
      revenueCollectedUsd: sum("revenueCollectedUsd"),
      stillOwedBackUsd: sum("stillOwedBackUsd"),
    },
    note: "Pass-through fees are city and utility fees we paid for clients and bill back at cost: book them to a clearing account, not income. Only our own fees are revenue. Prepaid credits never pay a pass-through fee.",
  };
}
