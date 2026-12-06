// THE UTILITY FILING ROW'S KEY — one spelling for every reader of utility_filing_lookups.
// A leaf module (no project imports) so a pure reader such as permitMonitor.ts can key the row without
// loading utilityFilingLookup.ts, whose import tree reaches back into permitMonitor (circular).
// utilityFilingLookup.ts re-exports both, so existing callers are unchanged.
//
// ONE UTILITY, SEVERAL NAMES (#647). A plan set or bill may name the same utility by its retail brand
// or by its company name, and an exact key forked every verified filing row, requirement list and
// stage meaning by spelling (16 production jobs split 6/10 between two spellings of one utility).
// The spellings that are ONE utility are DATA (backend/data/reference-utility-aliases.json), each
// group scoped to the states it holds in: a blank or other state merges nothing, and a brand that
// files in a different territory is not listed unless its own record says so. Rows are NOT re-keyed:
// a job reads the row its alias group already has (resolvedUtilityFilingKey) — a person-verified row
// under any spelling first, then its own spelling's row, then a sibling's — and writes onto that same
// row, so a second row is never started beside one that exists. Names only: nothing here reads or
// decides a portal host (hard rule 5 stays with the utility's own verified record).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim());

/** "PGE", "Portland General Electric Co." → normalized words. EXACT key, no fuzzy bridge. */
export function normalizeUtilityName(utility: string): string {
  return str(utility).toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\b(inc|co|corp|company|llc)\b/g, " ").replace(/\s+/g, " ").trim();
}
export function utilityFilingKey(state: string, utility: string): string {
  return `${str(state).toLowerCase()}|${normalizeUtilityName(utility)}`;
}

// ── The alias data ──────────────────────────────────────────────────────────────────────────
export interface UtilityAliasGroup { id: string; names: string[]; states: string[] }
const moduleDir = path.dirname(fileURLToPath(import.meta.url));
function aliasPath(): string {
  const explicit = str(process.env.UTILITY_ALIASES_REFERENCE_PATH);
  return explicit ? path.resolve(explicit) : path.resolve(moduleDir, "..", "data", "reference-utility-aliases.json");
}
let aliasCache: { file: string; groups: UtilityAliasGroup[] } | null = null;
/** The shipped alias groups. Read once per file; a missing or broken file is no groups (every
 *  utility keeps its own exact key — the pre-#647 behaviour). A group needs two names and a state. */
export function utilityAliasGroups(filePath = aliasPath()): UtilityAliasGroup[] {
  if (aliasCache?.file === filePath) return aliasCache.groups;
  let groups: UtilityAliasGroup[] = [];
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as { groups?: unknown };
    groups = (Array.isArray(raw.groups) ? raw.groups : []).flatMap((g): UtilityAliasGroup[] => {
      const r = (g ?? {}) as Record<string, unknown>;
      const names = (Array.isArray(r.names) ? r.names : []).map(str).filter((n) => normalizeUtilityName(n));
      const states = (Array.isArray(r.states) ? r.states : []).map((s) => str(s).toUpperCase()).filter((s) => /^[A-Z]{2}$/.test(s));
      return names.length >= 2 && states.length ? [{ id: str(r.id), names, states }] : [];
    });
  } catch { groups = []; }
  aliasCache = { file: filePath, groups };
  return groups;
}

/** A two-letter state code as written ("or" → "OR"), or "" — an unknown or spelled-out state merges
 *  nothing (an unknown never reads as a match). */
const stateCodeOf = (state: unknown): string => { const s = str(state).toUpperCase(); return /^[A-Z]{2}$/.test(s) ? s : ""; };

/** The names this utility goes by IN THIS STATE: the job's own spelling first, then every other
 *  spelling of its alias group. Just [own] when no group holds this name in this state. */
export function utilityAliasNames(state: unknown, utility: unknown, groups = utilityAliasGroups()): string[] {
  const own = str(utility);
  const n = normalizeUtilityName(own);
  if (!n) return own ? [own] : [];
  const st = stateCodeOf(state);
  if (!st) return [own];
  const group = groups.find((g) => g.states.includes(st) && g.names.some((x) => normalizeUtilityName(x) === n));
  if (!group) return [own];
  const seen = new Set([n]);
  const out = [own];
  for (const x of group.names) {
    const k = normalizeUtilityName(x);
    if (!seen.has(k)) { seen.add(k); out.push(x); }
  }
  return out;
}

/** Every utility filing key this job's utility may be stored under: its own first. */
export function utilityFilingKeys(state: string, utility: string): string[] {
  const keys = utilityAliasNames(state, utility).map((n) => utilityFilingKey(state, n));
  return keys.length ? [...new Set(keys)] : [utilityFilingKey(state, utility)];
}

/**
 * WHICH OF AN ALIAS GROUP'S ROWS A JOB READS — the one rule for every table keyed by utility name.
 * `keys` is the job's own key first, then its siblings'; `rows` the ones that exist. The existing keys
 * in reading order: rows a PERSON verified first (its own spelling's before a sibling's), then the
 * rest (the job's own spelling's first).
 */
export function aliasKeyOrder(keys: readonly string[], rows: ReadonlyArray<{ key: string; verified: boolean }>): string[] {
  const has = (k: string, verifiedOnly: boolean) => rows.some((r) => r.key === k && (!verifiedOnly || r.verified));
  const verified = keys.filter((k) => has(k, true));
  return [...verified, ...keys.filter((k) => !verified.includes(k) && has(k, false))];
}
/** The row a job reads: the first in aliasKeyOrder; with none, the job's own key (where a new row starts). */
export function pickAliasKey(keys: readonly string[], rows: ReadonlyArray<{ key: string; verified: boolean }>): string {
  return aliasKeyOrder(keys, rows)[0] ?? keys[0] ?? "";
}

/** The per-utility records a named person keeps on the filing row, each in its own column. */
export type UtilityFilingRecordColumn = "stage_meanings_json" | "application_requirements_json" | "storage_modes_json";
const RECORD_COLUMNS: ReadonlySet<string> = new Set<UtilityFilingRecordColumn>(["stage_meanings_json", "application_requirements_json", "storage_modes_json"]);

interface RowReader { query<T = Record<string, unknown>>(sql: string, params?: Array<string | number | null>): T[] }
/**
 * The utility_filing_lookups key this job reads and writes (pickAliasKey over its alias group). With a
 * record `column`, the first row in that order whose column holds a record — so a record a person made
 * on a row that is not the group's lookup row (the legacy split: a seeded row under one spelling, a
 * verified one under the other) is still read, and edited where it lives; with none, the lookup row.
 * A read; a table (or column) that cannot be read answers the job's own key.
 */
export function resolvedUtilityFilingKey(db: RowReader, state: string, utility: string, column?: UtilityFilingRecordColumn): string {
  const keys = utilityFilingKeys(state, utility);
  if (keys.length < 2) return keys[0];
  const col = column && RECORD_COLUMNS.has(column) ? column : "";
  try {
    const rows = db.query<{ profile_key: string; verified_at: string | null; record?: string | null }>(
      `SELECT profile_key, verified_at${col ? `, ${col} AS record` : ""} FROM utility_filing_lookups WHERE profile_key IN (${keys.map(() => "?").join(", ")})`, keys,
    );
    const order = aliasKeyOrder(keys, rows.map((r) => ({ key: str(r.profile_key), verified: Boolean(str(r.verified_at)) })));
    const withRecord = col ? order.find((k) => str(rows.find((r) => str(r.profile_key) === k)?.record)) : undefined;
    return withRecord ?? order[0] ?? keys[0];
  } catch {
    return keys[0];
  }
}
