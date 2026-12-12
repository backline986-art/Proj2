// ---------------------------------------------------------------------------
// WHAT THE SOLAR COMPANY OWES US FOR ONE PROJECT.
//
// Two kinds of money, and they are never added together:
//
//   REIMBURSEMENT — a jurisdiction or utility fee WE advanced and re-bill. Pass-through, not
//                   revenue. Only a fee whose recorded agreement is 'keelix-pays' ("we pay it
//                   and re-bill") belongs here; card-on-file, customer-pays and mailed-check
//                   were all settled on the customer's side and are not ours to recover.
//   SERVICE       — our own per-submission fee. Revenue. Charged only to a client on
//                   per_submission billing; a monthly client's service fee is not a line here.
//
// A bookkeeper treats those differently, so a single blended total would be wrong even when
// the arithmetic is right. There is deliberately NO grand total on this object.
//
// MONEY ALREADY RECEIVED IS NEVER BILLED AGAIN (#699). A per-submission client pays our service
// fee at the gate before staging ("Client paid us"). That payment is shown under
// paymentsReceived and its line is marked alreadyPaid, out of the amounts due; the jurisdiction
// fee is billed once, here, after it is paid. A row paid at the gate BEFORE the gate recorded what
// it took (gateCollectedUsd null) went through the old gate, which also asked for a permit-fee
// estimate, so its jurisdiction fee is held back for a person rather than risk billing it twice.
//
// AN ESTIMATE IS NOT AN INVOICE, and that is the load-bearing rule. submission_payments carries
// permit_fee_estimate_usd (a quote — the published schedule, a learned median, the fee table
// printed on the agency's form, or 1.5% of valuation) alongside permit_fee_actual_usd (the number a person read off the portal's own fee
// screen and typed in). Only the ACTUAL is invoiceable. Billing an estimate charges a company
// for a number nobody paid, and it would look exactly like a real invoice.
//
// THIS MODULE NEVER WRITES. buildPaymentQuote persists quote rows as a side effect of being
// asked — fee-sheet.ts wraps it in a rolled-back transaction for that reason. An invoice reads
// getSubmissionPayment only, so a project with no payment row simply has nothing to invoice,
// which is the honest answer rather than a row conjured by the act of looking.
//
// BUILT AS A LINE-BUILDER OVER PAYMENT ROWS so the monthly statement, when it comes, is the
// same function over a different set of rows plus a WHERE on fee_recorded_at. Nothing here
// knows it is looking at exactly one project.
// ---------------------------------------------------------------------------
import type { AppDb } from "./db";
import type { ClientRecord, ProjectRecord, SubmissionPaymentRecord } from "../../shared/src/types";
import { getSubmissionPayment, defaultServiceFeeUsd, billingTrack } from "./submissionFees";
import { feeForProject } from "./feeSchedules";
import { officialSourceOfFeeLine } from "./feeOfficial";
import { PRINTED_FORM_BASIS_PREFIX } from "./printedFormFees";
import { officialSourceWords } from "../../shared/src/officialSource";
import { getClient } from "./clients";
import { text } from "./json";
import { nowIso } from "./time";

const TRACKS = ["permit", "nem"] as const;
export type InvoiceTrack = (typeof TRACKS)[number];

/** The one agreement that makes a jurisdiction fee ours to recover. */
export const REIMBURSABLE_RESPONSIBILITY = "keelix-pays";

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** One authority's share of a re-billed fee, as the published schedule breaks it down. */
export interface InvoiceComposition {
  authority: string;
  discipline: string;
  amountUsd: number | null;
  sourceUrl: string;
  /** Non-empty when this share is collected by an authority other than the project's AHJ. */
  collectedVia: string;
  /** WHO VOUCHES FOR THIS SHARE (fee round, 2026-11): "verified" only when a person confirmed it
   *  (hard rule 3); "official" when the printed line was read on the authority's own official page
   *  (feeOfficial, rule 3's official tier: worded "from <host>", never as verified); everything
   *  else research or a lookup read is "seeded". */
  tier: "seeded" | "official" | "verified";
  /** tier "official" only: the host the line was read on. */
  officialHost?: string;
  /** The printed line this share was read from, verbatim ("" when the schedule holds none). */
  sourceQuote: string;
  /** When Keelix read the source (ISO), "" when the fee row cannot say. */
  sourceReadAt: string;
}

/** HOW A PUBLISHED FEE IS VOUCHED FOR, in the words an invoice line may carry: every share
 *  person-verified, or seeded (with the oldest read date when every share states one). */
export function publishedFeeProvenance(composition: InvoiceComposition[]): string {
  if (!composition.length) return "";
  if (composition.every((c) => c.tier === "verified")) return "person-verified schedule";
  // Every share person-verified or official, at least one official: the authority's own page.
  if (composition.every((c) => c.tier === "verified" || c.tier === "official")) {
    const hosts = [...new Set(composition.filter((c) => c.tier === "official").map((c) => c.officialHost || "").filter(Boolean))];
    const read = composition.filter((c) => c.tier === "official").map((c) => c.sourceReadAt.slice(0, 10)).filter(Boolean).sort()[0];
    return officialSourceWords(hosts.join(" and "), read);
  }
  const dates = composition.map((c) => c.sourceReadAt.slice(0, 10)).filter(Boolean).sort();
  return `seeded schedule, not person-verified${dates.length === composition.length ? `; source read ${dates[0]}` : ""}`;
}

/** WHERE THE NUMBER CAME FROM, and the invoice always says.
 *
 *  'recorded'  — the figure a person read off the portal's own fee screen. The best answer.
 *  'published' — the jurisdiction's own published schedule. NO LONGER BILLED (owner rule
 *                2026-12-04, #632: an invoice carries only a person-confirmed actual). The value
 *                stays so invoices issued before that rule still read, and their provisional
 *                lines are still trued up when the actual is recorded (clientInvoices).
 *  'service'   — our own fee, which is not an estimate of anything.
 *
 *  Deliberately no fourth value. submissionFees' ladder has a valuation heuristic below the
 *  schedule (1.5% of contract value, clamped) and it must never reach an invoice: it knows
 *  nothing about the jurisdiction, and its whole job was to be better than a blank on a QUOTE.
 *  The gate that enforces that is structural rather than a check — feeForProject can only
 *  answer from a stored schedule, so asking it is the same as refusing the heuristic. */
export type InvoiceBasis = "recorded" | "published" | "service";

export interface InvoiceLine {
  track: InvoiceTrack;
  kind: "reimbursement" | "service";
  basis: InvoiceBasis;
  /** True when this amount is an estimate that a recorded figure should later supersede. */
  provisional: boolean;
  description: string;
  amountUsd: number;
  /** Empty for a service line. For a reimbursement, the split the schedule publishes — one
   *  rooftop can owe a city and a county separately, and an invoice that shows only the sum
   *  shows a number no published schedule contains. */
  composition: InvoiceComposition[];
  /** Set when the composition does not add up to the invoiced amount. Not an error: a portal
   *  may charge a surcharge the schedule does not list, or the typed figure may be wrong. It
   *  is a question for a person, which is why it travels with the line. */
  reconciliation: string;
  paymentReference: string;
  recordedAt: string;
  /** Already collected from the client (the per-submission gate, #699). Shown so the invoice
   *  states the whole charge, and left out of the amounts due so it is never billed twice. */
  alreadyPaid: boolean;
}

/** Money the client has ALREADY paid us against this project: a payment received, never a
 *  charge. Today that is the per-submission gate's service fee. */
export interface InvoicePaymentReceived {
  track: InvoiceTrack;
  /** null when the gate took a payment before it recorded the amount (see the header). */
  amountUsd: number | null;
  description: string;
  paymentReference: string;
  receivedAt: string;
}

/** Something real that is NOT on the invoice, and what would put it there. Never silently
 *  dropped and never summed as zero — a missing line that nobody mentions reads as "this
 *  project cost nothing". */
export interface InvoiceExclusion {
  track: InvoiceTrack;
  reason: string;
  resolution: string;
  /** The amount we can see but are not charging, so a person can judge the size of the gap. */
  amountSeenUsd: number | null;
}

export interface ProjectInvoice {
  projectId: string;
  homeownerName: string;
  jurisdiction: string;
  clientId: string;
  clientName: string;
  /** WHERE THIS GOES. The guide's §3.7 asks for it by name — "Billing contact: who receives
   *  Keelix invoices" — and migration v18 stores it. An invoice with no addressee is a document
   *  somebody has to look a person up for, every time. Falls back to the general business email
   *  and then the primary contact, and says which it used. */
  billTo: string;
  billToSource: "billing_contact" | "business_email" | "primary_contact" | "none";
  billingMode: string;
  lines: InvoiceLine[];
  /** Fees we advanced and are recovering, still DUE (lines marked alreadyPaid are left out).
   *  Pass-through. */
  reimbursementTotalUsd: number;
  /** Our own service fees still DUE (a fee paid at the gate is left out). Revenue. */
  serviceTotalUsd: number;
  /** What the client already paid us against this project, never a charge (#699). */
  paymentsReceived: InvoicePaymentReceived[];
  notInvoiceable: InvoiceExclusion[];
  generatedAt: string;
}

const TRACK_LABEL: Record<InvoiceTrack, string> = {
  permit: "Building/electrical permit fee",
  nem: "Interconnection (NEM) application fee",
};

const RESPONSIBILITY_PROSE: Record<string, string> = {
  "card-on-file": "settled on the customer's own payment method in their portal account",
  "customer-pays": "settled by a person on the customer's side",
  "mailed-check": "settled by a paper cheque the customer mailed",
};

/** The published schedule's own breakdown of a track's fee, for the invoice to show beneath
 *  the amount. Read-only, and a schedule that cannot be evaluated simply contributes nothing. */
function compositionFor(db: AppDb, project: ProjectRecord, track: InvoiceTrack): InvoiceComposition[] {
  try {
    const resolved = feeForProject(db, project, track);
    if (!resolved || !resolved.lines.length) return [];
    return resolved.lines.map((l) => {
      // The official grade, line by line (feeOfficial): a person's verified line outranks it.
      const official = l.confidence === "verified" ? null : officialSourceOfFeeLine(db, text(project.state), track, l);
      return {
        authority: text(l.authority),
        discipline: text(l.discipline),
        amountUsd: l.feeUsd,
        sourceUrl: text(l.sourceUrl),
        collectedVia: text(l.hoppedFrom),
        tier: l.confidence === "verified" ? "verified" as const : official ? "official" as const : "seeded" as const,
        ...(official ? { officialHost: official.host } : {}),
        sourceQuote: text(l.bracketQuote).slice(0, 300),
        sourceReadAt: official ? official.fetchedAt : text(l.sourceReadAt),
      };
    });
  } catch {
    return [];
  }
}

/** Does the composition account for the invoiced amount? */
function reconcile(amountUsd: number, composition: InvoiceComposition[]): string {
  if (!composition.length) return "";
  if (composition.some((c) => c.amountUsd == null)) {
    return "The published schedule could not price every part of this fee, so the breakdown below is incomplete — the amount invoiced is the figure recorded from the portal.";
  }
  const sum = round2(composition.reduce((t, c) => t + (c.amountUsd ?? 0), 0));
  if (sum === round2(amountUsd)) return "";
  const diff = round2(amountUsd - sum);
  return `The portal charged $${amountUsd.toFixed(2)} and the published schedule adds up to $${sum.toFixed(2)}`
    + ` (${diff > 0 ? "+" : "-"}$${Math.abs(diff).toFixed(2)}). A surcharge the schedule does not list, or a`
    + ` mistyped figure — worth a look before this goes out. The amount invoiced is what the portal charged.`;
}

/** THE RECEIPTS BEHIND A FEE WE FRONTED (owner 2026-12-12): each Paid a person pressed on this billing
 *  track with the receipt they keyed in (trackPaid.ts). Reads only; [] on a database without the column. */
export function frontedFeeReceipts(db: AppDb, projectId: string, track: "permit" | "nem"): Array<{ amountUsd: number; receiptRef: string; paidAt: string; paidBy: string }> {
  try {
    return db.query<Record<string, unknown>>(
      "SELECT track, amount_usd, receipt_ref, paid_at, paid_by FROM track_fee_payments WHERE project_id = ? ORDER BY paid_at, rowid",
      [projectId],
    ).filter((r) => billingTrack(text(r.track)) === track)
      .map((r) => ({ amountUsd: round2(Number(r.amount_usd) || 0), receiptRef: text(r.receipt_ref), paidAt: text(r.paid_at), paidBy: text(r.paid_by) }));
  } catch {
    return [];
  }
}

/** One sentence for the line: the receipts that add up to it, or that none is on file. */
function receiptSentence(receipts: ReturnType<typeof frontedFeeReceipts>, billedUsd: number): string {
  const withRef = receipts.filter((r) => r.receiptRef);
  if (!withRef.length) return "No receipt is on file for this fee yet: press Paid on the track with the card charge or the portal's receipt number.";
  const sum = round2(withRef.reduce((t, r) => t + r.amountUsd, 0));
  const list = withRef.map((r) => `$${r.amountUsd.toFixed(2)} on ${r.paidAt.slice(0, 10)}, receipt ${r.receiptRef}${r.paidBy ? ` (${r.paidBy})` : ""}`).join("; ");
  return `Paid by us: ${list}.` + (Math.abs(sum - billedUsd) > 0.005 ? ` The receipts add up to $${sum.toFixed(2)}, not the $${billedUsd.toFixed(2)} billed: check before sending.` : "");
}

/** THE PRIMITIVE. One payment row in, at most two invoice lines out, plus whatever it could
 *  not charge and why. The monthly statement will call exactly this, once per row. */
export function invoiceLinesForPayment(
  db: AppDb,
  project: ProjectRecord,
  client: ClientRecord | null,
  row: SubmissionPaymentRecord,
): { lines: InvoiceLine[]; excluded: InvoiceExclusion[]; received: InvoicePaymentReceived[] } {
  const track = (row.track === "nem" ? "nem" : "permit") as InvoiceTrack;
  const lines: InvoiceLine[] = [];
  const excluded: InvoiceExclusion[] = [];
  const received: InvoicePaymentReceived[] = [];
  const actual = row.permitFeeActualUsd;
  const responsibility = text(row.feeResponsibility);

  if (row.status === "waived") {
    excluded.push({
      track,
      reason: "This submission's fees were WAIVED.",
      resolution: "Nothing to do — a waiver is a decision, not a gap.",
      amountSeenUsd: actual ?? row.permitFeeEstimateUsd,
    });
    return { lines, excluded, received };
  }

  // ── what the client already paid us at the gate (#699) ─────────────────────────────────
  const paidAtGate = row.status === "paid";
  // Paid through the OLD gate, which asked for the permit fee (often an estimate) as well as the
  // service fee and recorded neither amount. Whether the jurisdiction fee is already settled is
  // unknowable from the row, so it is held for a person: an unbilled fee is a question, a fee
  // billed twice is a wrong invoice in front of a customer.
  const legacyGatePayment = paidAtGate && row.gateCollectedUsd == null;
  if (paidAtGate) {
    received.push({
      track,
      amountUsd: legacyGatePayment ? null : round2(row.gateCollectedUsd ?? 0),
      description: legacyGatePayment
        ? `Paid at the per-submission gate before it recorded what it collected — the gate then asked for the ${track === "nem" ? "interconnection" : "permit"} fee as well as the service fee, so the amount is not on file`
        : `Service fee paid at the per-submission gate (${track === "nem" ? "interconnection" : "permit"} filing)`,
      paymentReference: text(row.paymentReference),
      receivedAt: text(row.paidAt),
    });
  }

  // ── the jurisdiction fee ────────────────────────────────────────────────────────────
  //
  // TESTED IN THE ORDER THE BLOCKERS ACTUALLY APPLY, because the reason is half the value of a
  // refusal. The first version asked "is there an amount?" before "is there an agreement?", so a
  // Coos Bay project with a perfectly good published schedule was told "no published schedule is
  // on file" when the real blocker was that nobody had recorded who pays. A refusal that names
  // the wrong cause sends somebody to fix the wrong thing.
  //
  // ONLY A PERSON-CONFIRMED ACTUAL IS BILLED (owner rule 2026-12-04, #632). The published
  // schedule still prices quotes and the fee sheet, and it still answers "is this a $0 fee?" and
  // supplies the breakdown beneath a recorded line, but it no longer carries an invoice line on
  // its own: until a person records the portal's figure the fee is listed as pending, with no
  // amount.
  //
  // The rung below the schedule in submissionFees' quote ladder stays out too: 1.5% of
  // contract value, clamped. On the first live project this ran against it said $435.99 where the
  // county's schedule says $360 — a 21% error on money being re-billed, from a percentage that
  // has never read a fee table. The gate is structural rather than a check: feeForProject can only
  // answer from a stored schedule, so asking IT is the refusal.
  const published = compositionFor(db, project, track);
  const publishedTotal = published.length && published.every((c) => c.amountUsd != null)
    ? round2(published.reduce((t, c) => t + (c.amountUsd ?? 0), 0))
    : null;
  const billable = actual ?? publishedTotal;

  // NOTHING TO BILL BEATS EVERY OTHER REASON, INCLUDING A MISSING AGREEMENT.
  //
  // A SOURCED ZERO IS INFORMATION, NOT A CHARGE. Pacific Power's Tier 1 interconnection is $0 by
  // Oregon rule (OAR 860-039-0045), PGE's likewise, and that is worth knowing — but a "$0.00"
  // line on an invoice is clutter a bookkeeper reads past, and it would print on every Oregon NEM
  // filing. It belongs in the notes, with its source.
  //
  // This test USED to sit below the agreement branches, so it only fired when fee responsibility
  // happened to be on file — and on the live database no credential has it set yet, so it never
  // fired at all. Every Oregon NEM track instead reported "A fee of $0.00 is published ... but no
  // fee responsibility was on file", whose resolution sends an operator to the credential to
  // record who pays and then RE-ENTER the fee: two motions to stamp an agreement on nothing. The
  // comment below is explicit that a refusal naming the wrong cause sends somebody to fix the
  // wrong thing, and this was that.
  //
  // Tested on `billable` rather than `publishedTotal` so a RECORDED zero is answered the same way
  // as a published one. `null` stays distinct — an unknown fee is a gap, a zero fee is an answer.
  if (billable === 0) {
    excluded.push({
      track,
      reason: `No fee is charged for this track — ${actual == null ? "the published schedule says" : "the recorded figure is"} $0.00, which is a sourced answer rather than a gap.`,
      resolution: "Nothing to do. Shown here rather than as a $0.00 invoice line.",
      amountSeenUsd: 0,
    });
  } else if (!responsibility) {
    excluded.push({
      track,
      reason: billable == null
        ? "No fee responsibility is on file for this track, and no fee is known either."
        : `A fee of $${billable.toFixed(2)} is ${actual == null ? "published for this jurisdiction" : "recorded"}, but no fee responsibility was on file when it was entered — so there is no agreement saying whose money it was.`,
      resolution: "Record fee responsibility on the portal credential (guide S3.7), then re-enter the fee so the agreement is stamped on it. Historic rows are deliberately not back-filled: reading today's credential would rewrite what was agreed then.",
      amountSeenUsd: billable,
    });
  } else if (responsibility !== REIMBURSABLE_RESPONSIBILITY) {
    excluded.push({
      track,
      reason: `${billable == null ? "This track's fee" : `A fee of $${billable.toFixed(2)}`} was ${RESPONSIBILITY_PROSE[responsibility] || responsibility} — not advanced by us, so not ours to recover.`,
      resolution: "Nothing to do. This is recorded for the project's history, not for billing.",
      amountSeenUsd: billable,
    });
  } else if (legacyGatePayment && actual != null) {
    excluded.push({
      track,
      reason: `A fee of $${billable!.toFixed(2)} was advanced by us, but this track was paid at the per-submission gate before the gate recorded what it took — and that gate also asked for the ${track === "nem" ? "interconnection" : "permit"} fee. It may already be paid.`,
      resolution: `Check the gate payment${row.paymentReference ? ` (ref ${text(row.paymentReference)})` : ""} against the fee. If it did not cover the fee, bill it by hand; the invoice will not risk billing it twice.`,
      amountSeenUsd: billable,
    });
  } else if (actual != null) {
    const receipts = frontedFeeReceipts(db, project.id, track);
    const refs = receipts.map((r) => r.receiptRef).filter(Boolean);
    const reconciled = reconcile(actual, published);
    lines.push({
      track,
      kind: "reimbursement",
      basis: "recorded",
      provisional: false,
      description: `${TRACK_LABEL[track]} — advanced by us, re-billed at cost${refs.length ? ` (receipt ${refs.join(", ")})` : ""}`,
      amountUsd: round2(actual),
      composition: published,
      reconciliation: [receiptSentence(receipts, round2(actual)), reconciled].filter(Boolean).join(" "),
      paymentReference: text(row.paymentReference),
      recordedAt: text(row.feeRecordedAt) || text(row.updatedAt),
      alreadyPaid: false,
    });
  } else if (publishedTotal != null) {
    // AN INVOICE BILLS ONLY THE PERSON-CONFIRMED ACTUAL (owner, 2026-12-04; #632). The published
    // schedule's figure is an estimate: it stays on the fee sheet and on quotes, and the invoice
    // carries the fee as pending its actual, with no amount, until a person records the figure.
    excluded.push({
      track,
      reason: `The ${track === "nem" ? "interconnection" : "permit"} fee was advanced by us, but no person-confirmed actual is on file yet. Invoices bill only the actual; the published-schedule estimate stays on the fee sheet.`,
      resolution: "Enter the portal-calculated fee from its own fee/review screen (\"Record real fee\"); the next invoice then carries it.",
      amountSeenUsd: null,
    });
  } else {
    excluded.push({
      track,
      reason: row.permitFeeEstimateUsd == null
        ? "No jurisdiction fee is known for this track: nothing recorded from the portal, and no published schedule on file."
        // The printed form's table (#586) ranks above the guess on a quote, but it is an estimate all
        // the same: dated, possibly years stale, and never something the portal charged.
        : text(row.feeBasis).startsWith(PRINTED_FORM_BASIS_PREFIX)
        ? `The only figure available is the FEE TABLE PRINTED ON THE AGENCY'S OWN FORM ($${row.permitFeeEstimateUsd.toFixed(2)}). `
          + "A printed table is a dated estimate that can be years out of date, not a fee anyone was charged, so it does not carry an invoice. "
          + `Only a person-confirmed actual from the portal carries an invoice. ${row.feeBasis}`
        : `The only figure available is a VALUATION HEURISTIC ($${row.permitFeeEstimateUsd.toFixed(2)}) — ${row.feeBasis || "basis not recorded"}`.replace(/\.?$/, ".")
          + " That is a guess about the jurisdiction rather than something read from it, so it does not carry an invoice. Only a person-confirmed actual from the portal does.",
      resolution: "Enter the portal-calculated fee from its own fee/review screen (\"Record real fee\"); the next invoice then carries it.",
      amountSeenUsd: row.permitFeeEstimateUsd,
    });
  }

  // ── our own service fee ─────────────────────────────────────────────────────────────
  const billingMode = text(client?.billingMode).toLowerCase();
  const serviceFee = round2(row.serviceFeeUsd);
  if (billingMode === "per_submission" && serviceFee > 0) {
    lines.push({
      track,
      kind: "service",
      basis: "service",
      provisional: false,
      description: `Submission service fee — ${track === "nem" ? "interconnection" : "permit"} filing prepared and staged${paidAtGate ? " (paid at the gate)" : ""}`,
      amountUsd: serviceFee,
      composition: [],
      reconciliation: "",
      paymentReference: text(row.paymentReference),
      recordedAt: text(row.feeRecordedAt) || text(row.quotedAt),
      // The gate collects exactly this fee before staging; a paid row has it, old gate or new.
      alreadyPaid: paidAtGate,
    });
  } else if (paidAtGate && serviceFee > 0) {
    // Billing mode changed after the gate was paid. The payment is under paymentsReceived; the
    // fee is not charged a second time on a monthly arrangement either.
    excluded.push({
      track,
      reason: `The service fee of $${serviceFee.toFixed(2)} was paid at the per-submission gate; this client is now billed ${billingMode || "monthly/none"}.`,
      resolution: "Nothing to do — it is already paid, and is shown under payments received.",
      amountSeenUsd: serviceFee,
    });
  } else if (serviceFee > 0) {
    excluded.push({
      track,
      reason: `A service fee of $${serviceFee.toFixed(2)} is quoted, but this client is billed ${billingMode || "monthly/none"} rather than per submission.`,
      resolution: "Nothing to do here — each filing is billed on the client's statement at the price saved when it was filed (#187).",
      amountSeenUsd: serviceFee,
    });
  }

  return { lines, excluded, received };
}

/** A per-project invoice. Reads only; writes nothing. */
export function buildProjectInvoice(db: AppDb, project: ProjectRecord): ProjectInvoice {
  let client: ClientRecord | null = null;
  if (text(project.clientId)) {
    try { client = getClient(db, text(project.clientId)); } catch { client = null; }
  }
  const billingContact = text(client?.billingContactEmail);
  const billTo = billingContact || text(client?.businessEmail) || text(client?.contactEmail);
  const billToSource: ProjectInvoice["billToSource"] = billingContact
    ? "billing_contact"
    : text(client?.businessEmail) ? "business_email"
      : text(client?.contactEmail) ? "primary_contact" : "none";

  const lines: InvoiceLine[] = [];
  const notInvoiceable: InvoiceExclusion[] = [];
  const paymentsReceived: InvoicePaymentReceived[] = [];
  let sawAnyRow = false;

  for (const track of TRACKS) {
    const row = getSubmissionPayment(db, project.id, track);
    if (!row) continue;               // never conjured — see the header
    sawAnyRow = true;
    const out = invoiceLinesForPayment(db, project, client, row);
    lines.push(...out.lines);
    notInvoiceable.push(...out.excluded);
    paymentsReceived.push(...out.received);
  }

  if (!sawAnyRow) {
    notInvoiceable.push({
      track: "permit",
      reason: "No submission payment has been quoted for this project yet, on either track.",
      resolution: "The quote row is created when the project reaches the payment screen. Nothing is invoiceable before a fee exists.",
      amountSeenUsd: null,
    });
  }
  if (!client) {
    notInvoiceable.push({
      track: "permit",
      reason: "This project is not assigned to a client, so there is nobody to invoice.",
      resolution: "Assign the project to a client.",
      amountSeenUsd: null,
    });
  }

  // What is still DUE: a line the client already paid (the gate) is on the invoice, not in the sum.
  const sum = (kind: InvoiceLine["kind"]): number =>
    round2(lines.filter((l) => l.kind === kind && !l.alreadyPaid).reduce((t, l) => t + l.amountUsd, 0));

  return {
    projectId: project.id,
    homeownerName: text(project.homeownerName),
    jurisdiction: [text(project.ahj), text(project.utility)].filter(Boolean).join(" | "),
    clientId: text(project.clientId),
    clientName: text(client?.companyName) || text(client?.legalBusinessName),
    billTo,
    billToSource,
    billingMode: text(client?.billingMode).toLowerCase() || "monthly/none",
    lines,
    reimbursementTotalUsd: sum("reimbursement"),
    serviceTotalUsd: sum("service"),
    paymentsReceived,
    notInvoiceable,
    generatedAt: nowIso(),
  };
}

/** The default service fee, exposed so a renderer can explain a zero. */
export { defaultServiceFeeUsd };
