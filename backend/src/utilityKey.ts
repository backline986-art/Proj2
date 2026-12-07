// THE UTILITY FILING ROW'S KEY — one spelling for every reader of utility_filing_lookups.
// A leaf module (no imports) so a pure reader such as permitMonitor.ts can key the row without
// loading utilityFilingLookup.ts, whose import tree reaches back into permitMonitor (circular).
// utilityFilingLookup.ts re-exports both, so existing callers are unchanged.

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim());

/** "PGE", "Portland General Electric Co." → normalized words. EXACT key, no fuzzy bridge. */
export function normalizeUtilityName(utility: string): string {
  return str(utility).toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\b(inc|co|corp|company|llc)\b/g, " ").replace(/\s+/g, " ").trim();
}
export function utilityFilingKey(state: string, utility: string): string {
  return `${str(state).toLowerCase()}|${normalizeUtilityName(utility)}`;
}
