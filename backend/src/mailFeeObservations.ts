// ---------------------------------------------------------------------------
// MAIL FEE OBSERVATIONS (#505): "paid N times, typically $X", read out of agency mail.
//
// The monitored inbox carries agencies' payment confirmations and invoices. Their amounts are
// evidence of what an agency charges, but not a rule: the mail rarely says WHICH permit the money
// was for, and a resubmittal, a plan-review add-on or a reinspection all look the same in it.
// Owner decision 2026-12-02 on #505: staff may SEE "paid N times, typically $X" where no rule
// exists, as an observation, with the permit type shown as unknown when the mail does not say.
//
// So these rows live in permit_fee_history under their own source prefix,
//   mail_observation:{"amountUsd":168,"times":31,"years":["2025","2026"],"permitType":"unknown","kind":"paid"}
// one row per agency + amount, project_id NULL, track 'permit', and:
//   - NEVER a quote sample. learnedFee (submissionFees.ts) reads permit_fee_history as real fees
//     for a quote rung that ranks ABOVE the published schedule; a mail amount of unknown kind must
//     not become a quote. isQuoteSampleSource below is the one answer, like receipt_component:.
//   - never a receipt, never in the fee accuracy report or receipt reconciliation (those select
//     receipt_component:/fee_summary: by prefix and by project, which these rows never carry).
//   - shown on the fee sheet's permit line as its own sentence (mailObservation), never as the
//     line's amount and never worded as verified.
//
// SHARED KNOWLEDGE ON PURPOSE (owner ruling on #481): an agency's fee is a fact about the agency.
// That is exactly why a row carries ONLY state, agency name, amount, count, years and a permit-type
// word: no record number, no homeowner, no address. The writer refuses anything else.
// ---------------------------------------------------------------------------

import crypto from "node:crypto";
import type { AppDb } from "./db";
import type { MailFeeObservationNote } from "../../shared/src/types";
import { knowledgeNameMatchScore } from "./knowledgeBase";
import { text } from "./json";
import { nowIso } from "./time";

export const MAIL_OBSERVATION_PREFIX = "mail_observation:";
const RECEIPT_COMPONENT_PREFIX = "receipt_component:";

/** May a permit_fee_history row of this source be used as a QUOTE SAMPLE (learnedFee's median)?
 *  The one predicate. No for a receipt component (a line of a receipt, not a whole fee) and no for
 *  a mail observation (an amount of unknown kind). Every other source is a real fee for a filing. */
export function isQuoteSampleSource(source: unknown): boolean {
  const s = text(source);
  return !s.startsWith(RECEIPT_COMPONENT_PREFIX) && !s.startsWith(MAIL_OBSERVATION_PREFIX);
}

export function isMailObservationSource(source: unknown): boolean {
  return text(source).startsWith(MAIL_OBSERVATION_PREFIX);
}

export interface MailFeeObservationInput {
  state: string;
  ahj: string;
  amountUsd: number;
  times: number;
  years: string[];
  /** A short word ("building", "electrical") or "unknown" (the default) when the mail does not say. */
  permitType?: string;
  /** Only "paid" for now; the kind tagging stays open on #505. */
  kind?: "paid";
}

/** What is stored after the prefix. */
export interface MailFeeObservationPayload {
  amountUsd: number;
  times: number;
  years: string[];
  permitType: string;
  kind: "paid";
}

const ALLOWED_KEYS = new Set(["state", "ahj", "amountUsd", "times", "years", "permitType", "kind"]);

/** Validate an observation. Strict on purpose: an unknown key is REFUSED, not dropped, so a record
 *  number, a homeowner name or an address cannot ride along under another field name. */
export function validateMailFeeObservation(
  input: unknown,
): { ok: true; value: { state: string; ahj: string; payload: MailFeeObservationPayload } } | { ok: false; reason: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, reason: "not an object" };
  const o = input as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => !ALLOWED_KEYS.has(k));
  if (extra.length) return { ok: false, reason: `unexpected field(s) ${extra.join(", ")}: only ${[...ALLOWED_KEYS].join(", ")} are kept` };
  const state = text(o.state).trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(state)) return { ok: false, reason: "state must be a two-letter code" };
  const ahj = text(o.ahj).replace(/\s+/g, " ").trim();
  if (ahj.length < 3 || ahj.length > 120) return { ok: false, reason: "agency name must be 3-120 characters" };
  // An agency name has no long digit runs (record/permit numbers, street numbers) and no email.
  if (/\d{3,}/.test(ahj) || /[@#]/.test(ahj)) return { ok: false, reason: "agency name looks like it carries a number or an address" };
  const amountUsd = typeof o.amountUsd === "number" ? o.amountUsd : Number.NaN;
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) return { ok: false, reason: "amountUsd must be a finite number above 0" };
  if (amountUsd >= 100000) return { ok: false, reason: "amountUsd is implausibly large for a residential permit fee" };
  const times = typeof o.times === "number" ? o.times : Number.NaN;
  if (!Number.isInteger(times) || times < 1) return { ok: false, reason: "times must be a whole number of at least 1" };
  if (!Array.isArray(o.years) || !o.years.length) return { ok: false, reason: "years must be a non-empty list" };
  const years = [...new Set(o.years.map((y) => text(y).trim()))].sort();
  if (years.some((y) => !/^(19|20)\d{2}$/.test(y))) return { ok: false, reason: "each year must be four digits" };
  const permitType = o.permitType == null || o.permitType === "" ? "unknown" : text(o.permitType).trim().toLowerCase();
  if (!/^[a-z][a-z /-]{0,29}$/.test(permitType)) return { ok: false, reason: "permitType must be a short word (letters only) or \"unknown\"" };
  if (o.kind != null && o.kind !== "paid") return { ok: false, reason: "kind must be \"paid\"" };
  return { ok: true, value: { state, ahj, payload: { amountUsd: Math.round(amountUsd * 100) / 100, times, years, permitType, kind: "paid" } } };
}

/** One row per state + agency + amount: the id is derived from them, so a re-run lands on the same
 *  row. Years are not part of the key — a new year of the same amount is the same observation. */
export function mailObservationRowId(state: string, ahj: string, amountUsd: number): string {
  const key = `${state.toUpperCase()}|${ahj.replace(/\s+/g, " ").trim().toLowerCase()}|${Math.round(amountUsd * 100)}`;
  return `mailobs_${crypto.createHash("sha1").update(key).digest("hex").slice(0, 24)}`;
}

export type MailFeeObservationWrite =
  | { action: "insert" | "update" | "unchanged"; id: string; state: string; ahj: string; payload: MailFeeObservationPayload }
  | { action: "refused"; reason: string };

/** Record (or, with dryRun, plan) one observation. Idempotent: the same agency + amount lands on
 *  the same row; a re-run with new totals replaces times/years (the loader re-derives totals from
 *  the whole mailbox each time, so they are counts, not increments); identical input is a no-op. */
export function recordMailFeeObservation(db: AppDb, input: unknown, opts: { dryRun?: boolean } = {}): MailFeeObservationWrite {
  const v = validateMailFeeObservation(input);
  if (!v.ok) return { action: "refused", reason: v.reason };
  const { state, ahj, payload } = v.value;
  const rowId = mailObservationRowId(state, ahj, payload.amountUsd);
  const source = `${MAIL_OBSERVATION_PREFIX}${JSON.stringify(payload)}`;
  const prior = db.get<{ source: string }>("SELECT source FROM permit_fee_history WHERE id = ?", [rowId]);
  const action = !prior ? "insert" : text(prior.source) === source ? "unchanged" : "update";
  if (!opts.dryRun) {
    if (action === "insert") {
      db.run(
        `INSERT INTO permit_fee_history (id, state, ahj, utility, track, fee_usd, source, project_id, recorded_at)
         VALUES (?, ?, ?, '', 'permit', ?, ?, NULL, ?)`,
        [rowId, state, ahj, payload.amountUsd, source, nowIso()],
      );
    } else if (action === "update") {
      db.run("UPDATE permit_fee_history SET source = ?, fee_usd = ?, recorded_at = ? WHERE id = ?", [source, payload.amountUsd, nowIso(), rowId]);
    }
  }
  return { action, id: rowId, state, ahj, payload };
}

/** learnedFee's fuzzy-name bar (knowledgeNameMatchScore), so an observation shows for exactly the
 *  agencies a quote sample would have been matched to. */
const NAME_MATCH_MIN = 60;

/** The observations for this state + AHJ, as one staff-facing sentence. null when none match. The
 *  state must be present on both sides and equal: an observation is never borrowed across states. */
export function mailFeeObservationFor(db: AppDb, state: string, ahj: string): MailFeeObservationNote | null {
  const wantState = text(state).trim().toUpperCase();
  const wantAhj = text(ahj).trim();
  if (!wantState || !wantAhj) return null;
  const rows = db.query<{ ahj: string; source: string }>(
    "SELECT ahj, source FROM permit_fee_history WHERE track = 'permit' AND state = ? AND source LIKE 'mail_observation:%' ORDER BY id",
    [wantState],
  );
  const seen: Array<MailFeeObservationPayload & { agency: string; score: number }> = [];
  for (const row of rows) {
    const score = knowledgeNameMatchScore(wantAhj, text(row.ahj));
    if (score < NAME_MATCH_MIN) continue;
    try {
      const p = JSON.parse(text(row.source).slice(MAIL_OBSERVATION_PREFIX.length)) as MailFeeObservationPayload;
      if (!(Number(p.amountUsd) > 0) || !(Number(p.times) >= 1)) continue;
      seen.push({ ...p, agency: text(row.ahj), score });
    } catch { /* an unreadable row is not an observation */ }
  }
  if (!seen.length) return null;
  // The best-matching agency only: two agencies' amounts are never pooled into one "typically".
  const bestScore = Math.max(...seen.map((s) => s.score));
  const agency = seen.find((s) => s.score === bestScore)!.agency;
  const mine = seen.filter((s) => s.agency === agency).sort((a, b) => b.times - a.times || a.amountUsd - b.amountUsd);
  const top = mine[0];
  const years = [...new Set(mine.flatMap((m) => m.years || []))].sort();
  const money = (n: number): string => `$${n.toFixed(2)}`;
  const typeWords = top.permitType && top.permitType !== "unknown" ? `permit type: ${top.permitType}` : "permit type not shown";
  const others = mine.slice(1).map((m) => `${money(m.amountUsd)} ${m.times} time${m.times === 1 ? "" : "s"}`);
  const sentence = `Paid ${top.times} time${top.times === 1 ? "" : "s"}, typically ${money(top.amountUsd)} `
    + `(from agency mail to ${agency}, ${years.join(", ")}; ${typeWords}). An observation, not a rule.`
    + (others.length ? ` Other amounts in the same mail: ${others.join(", ")}.` : "");
  return {
    agency,
    typicalUsd: top.amountUsd,
    times: top.times,
    years,
    permitType: top.permitType || "unknown",
    otherAmounts: mine.slice(1).map((m) => ({ amountUsd: m.amountUsd, times: m.times })),
    text: sentence,
  };
}
