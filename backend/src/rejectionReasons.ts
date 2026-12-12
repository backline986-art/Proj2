// ===========================================================================
// WHY A JOB WAS SENT BACK: THE COMMON REJECTION REASONS, AS DATA (owner's list, 2026-12-03).
//
// backend/data/reference-rejection-reasons.json lists the most common permit and interconnection
// rejections in the owner's market, each tied to the review checks that watch for it. A correction is
// tagged with ONE reason (corrections.rejection_reason, migration v99):
//   - at intake the correction's own words SUGGEST one (the first reason, in catalogue order, of the
//     correction's side whose keywords it names), recorded as by "keywords";
//   - a person can set or change it (PATCH /api/corrections/:id/rejection-reason), recorded with
//     their name. "Rejected in error" and "Other" have no keywords: only a person records them.
// Counting reasons over time says which checks earn their keep and which rejections still get
// through. The catalogue names no place; its keywords are words agencies and utilities write.
// Pure apart from reading the shipped file once; no model call.
// ===========================================================================
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type RejectionSide = "permit" | "utility";
export interface RejectionReason {
  id: string;
  side: RejectionSide;
  label: string;
  /** Regular-expression sources, read case-insensitively. Empty = only a person records it. */
  keywords: string[];
  /** The review check ids (finding / QC rule ids) that watch for it. Empty = tracked only. */
  checks: string[];
  trackingOnly?: boolean;
}

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
let cache: RejectionReason[] | null = null;

export function rejectionReasons(): RejectionReason[] {
  if (cache) return cache;
  const file = path.resolve(moduleDir, "../data/reference-rejection-reasons.json");
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { reasons?: unknown[] };
  cache = (raw.reasons ?? []).flatMap((r) => {
    const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const id = String(o.id ?? "");
    const side = o.side === "utility" ? "utility" : o.side === "permit" ? "permit" : null;
    if (!/^(permit|utility)\.[a-z0-9-]+$/.test(id) || !side) return [];
    return [{
      id, side, label: String(o.label ?? id),
      keywords: Array.isArray(o.keywords) ? o.keywords.map(String) : [],
      checks: Array.isArray(o.checks) ? o.checks.map(String) : [],
      ...(o.trackingOnly ? { trackingOnly: true } : {}),
    }];
  });
  return cache;
}

export function rejectionReasonById(id: string | null | undefined): RejectionReason | null {
  return rejectionReasons().find((r) => r.id === String(id ?? "")) ?? null;
}

/** Which side a correction belongs to: the utility filing's ("nem") is the utility's, every other
 *  track (building, electrical, combo, mpu, unknown) the permit's. */
export function sideForTrack(track: string | null | undefined): RejectionSide {
  return String(track ?? "").toLowerCase() === "nem" ? "utility" : "permit";
}

/** The reason the correction's own words suggest on its side, or "" when none of them is named. */
export function suggestRejectionReason(correctionText: string, side: RejectionSide): string {
  const text = String(correctionText ?? "");
  if (!text.trim()) return "";
  for (const r of rejectionReasons()) {
    if (r.side !== side || !r.keywords.length) continue;
    if (r.keywords.some((k) => new RegExp(k, "i").test(text))) return r.id;
  }
  return "";
}
