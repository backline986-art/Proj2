// ---------------------------------------------------------------------------------------------
// PARK UNTIL A DATE, WITH A REASON (2026-12-01 process review, "finish buttons").
//
// A named person sets a job's team step aside until a date ("the homeowner is away until the 15th").
// The job drops out of "needs a person" (staff alerts, the board's to-fix pills) and reads as Parked,
// with the date, the person and the reason, until the START of that date; then the rule table's own
// answer is back by itself. Nothing wakes it: parkInForce reads the date against the clock on every
// read (nextStep.applyPark), so there is no scheduler and nothing to forget to clear.
//
// WHAT IT NEVER DOES: change a gate, a status, a run or automation. It is a view of the step only,
// and it never hides a running clock (nextStep.PARK_NEVER_HIDES). Sends nothing.
// ---------------------------------------------------------------------------------------------
import type { AppDb } from "./db";
import type { NextStep } from "../../shared/src/types";
import { addAuditLog } from "./audit";
import { HttpError } from "./httpError";
import { computeNextStep } from "./nextStep";
import { nowIso } from "./time";

type Row = Record<string, unknown>;
const MAX_PARK_DAYS = 366;

/** Today's date (local), YYYY-MM-DD — what "until" is compared against. */
function localDate(now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** Park the job's team step until `until` (a future date, within a year) for `reason`. Refuses an
 *  archived job and a step a park may not hide (409); a parked job may be parked again (a new date). */
export function parkProject(
  db: AppDb,
  projectId: string,
  input: { until: unknown; reason: unknown; by: string },
  now: Date = new Date(),
): NextStep {
  const by = String(input.by ?? "").trim().slice(0, 120);
  if (!by) throw new HttpError(400, "A park is recorded under a person's name.");
  const until = String(input.until ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || Number.isNaN(new Date(`${until}T00:00:00`).getTime())) {
    throw new HttpError(400, "Pick the date the job comes back (YYYY-MM-DD).");
  }
  if (until <= localDate(now)) throw new HttpError(400, "The date the job comes back must be after today.");
  const latest = new Date(now.getTime() + MAX_PARK_DAYS * 86_400_000);
  if (until > localDate(latest)) throw new HttpError(400, "A job can be parked for a year at most.");
  const reason = String(input.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (reason.length < 3) throw new HttpError(400, "Say why the job is parked.");

  const row = db.get<Row>("SELECT archived_at FROM projects WHERE id = ?", [projectId]);
  if (!row) throw new HttpError(404, "Project not found.");
  if (String(row.archived_at ?? "").trim()) throw new HttpError(409, "An archived job asks nothing of anyone; there is nothing to park.");
  const step = computeNextStep(db, projectId);
  if (step.key !== "parked" && !step.parkable) {
    throw new HttpError(409, `This step cannot be parked: ${step.headline}`);
  }
  db.run("UPDATE projects SET parked_until = ?, parked_reason = ?, parked_by = ?, parked_at = ? WHERE id = ?",
    [until, reason, by, nowIso(), projectId]);
  addAuditLog(db, projectId, "human", by, "project.parked", { until, reason, step: step.key });
  return computeNextStep(db, projectId);
}

/** Take a job off park now (before its date). Refuses (409) a job that is not parked. */
export function unparkProject(db: AppDb, projectId: string, input: { by: string }): NextStep {
  const by = String(input.by ?? "").trim().slice(0, 120);
  if (!by) throw new HttpError(400, "Taking a job off park is recorded under a person's name.");
  const row = db.get<Row>("SELECT parked_until FROM projects WHERE id = ?", [projectId]);
  if (!row) throw new HttpError(404, "Project not found.");
  if (!String(row.parked_until ?? "")) throw new HttpError(409, "This job is not parked.");
  db.run("UPDATE projects SET parked_until = '', parked_reason = '', parked_by = '', parked_at = '' WHERE id = ?", [projectId]);
  addAuditLog(db, projectId, "human", by, "project.unparked", { was: String(row.parked_until) });
  return computeNextStep(db, projectId);
}
