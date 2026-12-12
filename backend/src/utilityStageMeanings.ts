// ---------------------------------------------------------------------------
// WHAT A UTILITY'S PORTAL STAGE MEANS AT THAT UTILITY — the writer (owner, 2026-12-04).
//
// permitMonitor.ts reads a PowerClerk stage by its words: "AHJ Inspection & Signatures Needed" is
// "Waiting on inspection and signatures" everywhere (the strict default). At some utilities that
// stage is already the interconnection approval, and the installer is clear to build: the passed
// final inspection is uploaded later, then PTO (which Keelix does not do). That is DATA per utility,
// never code per utility (placeNameGuard): a list of records on the utility's filing row
// (utility_filing_lookups.stage_meanings_json, migration v102), each
//   - the stage as the utility prints it,
//   - what it means ("approved" — the only meaning today),
//   - the NAMED PERSON who recorded it, when, and their note.
//
// RULE 3: the one writer is a person (PUT /api/projects/:id/utility-filing/stage-meanings, tier
// "person"). A lookup never writes the column (its own column; the lookup's upsert names only its
// own columns), and a model never does. permitMonitor.stageMeaningUsable acts only on a person's
// record, so a future import landing as "seeded" is shown, never acted on.
//
// What it changes: the READING of that one stage, on the NEM track, at that utility. It never opens
// a filing door and never sends anything; what a reading may finish is still readingMayFinishTrack's
// call (an email saying the stage reads "Reported, unconfirmed" until the portal check agrees).
// ---------------------------------------------------------------------------

import type { AppDb } from "./db";
import { normalizeUtilityName, resolvedUtilityFilingKey } from "./utilityKey";
import {
  parseStageMeanings,
  stageKey,
  stageMeaningUsable,
  stageRefusesApproval,
  UTILITY_STAGE_MEANINGS,
  type UtilityStageMeaning,
  type UtilityStageMeaningKind,
} from "./permitMonitor";

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim());

/** The records on the utility's filing row, and whether the row exists. A read. */
export function utilityStageMeanings(db: AppDb, state: string, utility: string): { rowExists: boolean; records: UtilityStageMeaning[] } {
  if (!normalizeUtilityName(utility)) return { rowExists: false, records: [] };
  try {
    const row = db.get<{ stage_meanings_json?: string }>("SELECT stage_meanings_json FROM utility_filing_lookups WHERE profile_key = ?", [resolvedUtilityFilingKey(db, state, utility, "stage_meanings_json")]);
    return { rowExists: Boolean(row), records: row ? parseStageMeanings(row.stage_meanings_json) : [] };
  } catch {
    return { rowExists: false, records: [] };
  }
}

/** The stage as stored: trimmed, spaces collapsed, the tenant's program prefix kept as typed. */
function cleanStage(stage: string): string {
  return str(stage).replace(/\s+/g, " ").slice(0, 120);
}

/**
 * A NAMED PERSON records what one stage means at this utility. Replaces any record for the same stage
 * (stageKey), keeps the others. Refused when the record would not be usable, and when the utility has
 * no filing row yet (its lookup runs first; this never invents one).
 */
export function recordUtilityStageMeaning(
  db: AppDb,
  where: { state: string; utility: string },
  input: { stage: string; meaning: UtilityStageMeaningKind; verifiedBy: string; note?: string },
): { saved: boolean; reason: string; record: UtilityStageMeaning | null } {
  const { rowExists, records } = utilityStageMeanings(db, where.state, where.utility);
  if (!rowExists) return { saved: false, reason: "No filing record is on file for this utility yet; its filing lookup runs first.", record: null };
  const record: UtilityStageMeaning = {
    stage: cleanStage(input.stage),
    meaning: input.meaning,
    tier: "person",
    verifiedBy: str(input.verifiedBy).slice(0, 120),
    verifiedAt: new Date().toISOString(),
    ...(str(input.note) ? { note: str(input.note).slice(0, 300) } : {}),
  };
  if (!(UTILITY_STAGE_MEANINGS as readonly string[]).includes(record.meaning) || !stageMeaningUsable(record)) {
    return { saved: false, reason: "Name the stage as the utility prints it, what it means, and the person recording it.", record: null };
  }
  if (record.meaning === "approved" && stageRefusesApproval(record.stage)) {
    return { saved: false, reason: "This stage reads as the utility asking for changes or closing the application; it can never be recorded as approval.", record: null };
  }
  const key = stageKey(record.stage);
  const next = [...records.filter((r) => stageKey(r.stage) !== key), record];
  db.run("UPDATE utility_filing_lookups SET stage_meanings_json = ? WHERE profile_key = ?", [JSON.stringify(next), resolvedUtilityFilingKey(db, where.state, where.utility, "stage_meanings_json")]);
  return { saved: true, reason: "recorded", record };
}

/** A named person withdraws the record for one stage: the platform vocabulary reads it again. */
export function withdrawUtilityStageMeaning(db: AppDb, where: { state: string; utility: string }, stage: string): { withdrawn: boolean } {
  const { rowExists, records } = utilityStageMeanings(db, where.state, where.utility);
  if (!rowExists) return { withdrawn: false };
  const key = stageKey(stage);
  const next = records.filter((r) => stageKey(r.stage) !== key);
  if (next.length === records.length) return { withdrawn: false };
  db.run("UPDATE utility_filing_lookups SET stage_meanings_json = ? WHERE profile_key = ?", [next.length ? JSON.stringify(next) : "", resolvedUtilityFilingKey(db, where.state, where.utility, "stage_meanings_json")]);
  return { withdrawn: true };
}
