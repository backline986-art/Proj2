// SAFETY RULE 2 — which values on a project are secrets. A LEAF module (types and the db handle
// only): the planner (autoLearn), the evidence reader (projectEvidence) and the vision pass
// (reviewerVision) all scrub with these, and reaching them through autoLearn pulled the
// Playwright / llm / portalRecipes graph into every reader and made an import cycle (#260 review).
import type { ProjectRecord } from "../../shared/src/types";
import type { AppDb } from "./db";
import { storedBillFieldReadingValues } from "./billFieldReadings";

// Which parser/field keys hold a secret. ONE predicate for the planner's key filter and for
// collecting the values to redact from free text. Who HOLDS the account (ubAccountHolder*) is
// identity the portal asks for, not a secret (see buildPortalPlanner).
const PLANNER_SECRET_KEY = /acc(oun)?t|meter|ssn|social|passw|agreement\s*num|application\s*num|agreementnumber|applicationnumber|\besi\b|esiid|service\s*agreement/i;
const PLANNER_IDENTITY_KEY = /^ubAccountHolder/i;
export function isPlannerSecretKey(k: string): boolean {
  return PLANNER_SECRET_KEY.test(k) && !PLANNER_IDENTITY_KEY.test(k);
}

/** Every known secret on the project: the canonical account/meter plus any parser-snapshot
 *  value under a secret key (the parser's own aliases: "account", "meter", "ubMeterNumber"...). */
export function projectSecretValues(project: Pick<ProjectRecord, "accountNumber" | "meterNumber" | "parserSnapshot">): string[] {
  const out = new Set<string>();
  const add = (v: unknown) => {
    const s = v == null ? "" : String(v).trim();
    if (s.length >= 4) out.add(s);
  };
  add(project.accountNumber);
  add(project.meterNumber);
  const snap = (project.parserSnapshot || {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(snap)) {
    if ((typeof v === "string" || typeof v === "number") && isPlannerSecretKey(k)) add(v);
  }
  return [...out];
}

/** projectSecretValues PLUS the account / meter readings the documents disagreed on (billFieldReadings,
 *  #423), for a caller that holds the project and the db: the planner's embedded filter, the staging
 *  captures, a shared rule row. A failed read of the readings adds none (the model door's scan reads
 *  them again, modelPayloadScan.contextKnownSecrets). */
export function projectSecretValuesWithReadings(db: AppDb, project: Pick<ProjectRecord, "id" | "accountNumber" | "meterNumber" | "parserSnapshot">): string[] {
  const own = projectSecretValues(project);
  let readings: string[] = [];
  try { readings = storedBillFieldReadingValues(db, project.id); } catch { readings = []; }
  return [...new Set([...own, ...readings])];
}

/** The same values read straight off the project row, for a caller that holds only the id, PLUS every
 *  account / meter reading the documents disagreed on (billFieldReadings, #423): the parse saved
 *  neither, so nothing on the row names them, and a value-keyed scrub needs the value.
 *  null when the row, its parser snapshot or the readings cannot be read — the caller fails closed. */
export function projectSecretValuesById(db: AppDb, projectId: string): string[] | null {
  try {
    const row = db.get<{ account_number: string; meter_number: string; parser_json: string }>(
      "SELECT account_number, meter_number, parser_json FROM projects WHERE id = ?", [projectId]);
    if (!row) return null;
    const parserSnapshot = row.parser_json ? JSON.parse(row.parser_json) : {};
    const own = projectSecretValues({ accountNumber: row.account_number, meterNumber: row.meter_number, parserSnapshot });
    return [...new Set([...own, ...storedBillFieldReadingValues(db, projectId)])];
  } catch {
    return null;
  }
}
