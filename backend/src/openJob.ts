// WHAT COUNTS AS OPEN WORK, AND "NOBODY" (#434). One small module with no imports, so the project
// list (repository.ts) and each person's workload (users.ts) read the same rule without importing
// each other: the people's open counts plus the unassigned count add up to the open jobs.

/** The assignee filter's value for "jobs with no person". */
export const UNASSIGNED_FILTER = "unassigned";

/** An OPEN job: not archived and not handed off. The last three statuses are older names that no
 *  current job carries; they stay left out as before. */
export function OPEN_JOB_SQL(alias: string): string {
  return `COALESCE(${alias}.archived_at, '') = '' AND ${alias}.status NOT IN ('handoff_ready','pto_granted','cancelled','archived')`;
}
