// ---------------------------------------------------------------------------
// WHO A JOB BELONGS TO (#432, #435, #437; owner rulings 2026-12-03 06:33Z).
//
// "Yes the company that drops them in owns it": a job a client sends stays under that client, as
// before, and among staff the signed-in person who drops a folder becomes its assignee (a "nobody"
// choice turns that off per drop). A drop with no signed-in person (an API key, sign-in off) is
// assigned to nobody: there is no person to name.
//
// "You can just switch jobs": taking over another person's job is NEVER refused. It is recorded as
// a takeover (project.taken_over) naming both people, so the history shows who held it and who
// took it.
//
// "Yes alerts go to the person that owns them": staffAlerts.ts addresses a job's alert to its
// assignee with the shared list copied (an unassigned job's alert goes to the shared list, as
// before). The address comes from here, and only a STAFF login of the job's own org qualifies
// (rule 6), never an address the job's client or homeowner also carries.
//
// Every write here checks every project against the caller's org BEFORE anything changes: one job
// outside the org makes the whole bulk act a 404 and writes nothing (rule 6, out-of-scope = 404).
// ---------------------------------------------------------------------------
import type { AppDb } from "./db";
import { DEFAULT_ORG_ID } from "./db";
import { addAuditLog } from "./audit";
import { ALL_ROLES } from "./auth";
import { HttpError } from "./httpError";
import { assignProjectToUser } from "./users";

type Row = Record<string, unknown>;

/** The most jobs one bulk act may touch: a page of the list, with room. */
export const MAX_BULK_ASSIGN = 500;

/** How the change was made, for the audit row: the job page's picker, a bulk act, "take this
 *  job", or a folder drop. */
export type AssignVia = "picker" | "bulk" | "take" | "drop";

export interface AssignChange {
  projectId: string;
  previousUserId: string | null;
  userId: string | null;
  /** assigned: nobody → someone; taken_over: someone → someone else; unassigned: someone → nobody;
   *  unchanged: nothing written. */
  kind: "assigned" | "taken_over" | "unassigned" | "unchanged";
  previousName: string;
  name: string;
}

/** A person's display name for a staff row: the name, else the email. "" for nobody. */
export function staffUserLabel(db: AppDb, userId: string | null): string {
  if (!userId) return "";
  const row = db.get<{ name?: string; email?: string }>("SELECT name, email FROM users WHERE id = ?", [userId]);
  return String(row?.name || row?.email || "").trim();
}

/** An active staff login of this org, or a 400. */
function assertAssignableUser(db: AppDb, userId: string, orgId: string): void {
  const row = db.get<Row>("SELECT id FROM users WHERE id = ? AND org_id = ? AND active = 1", [userId, orgId]);
  if (!row) throw new HttpError(400, "That user is not an active member of this organization.");
}

/**
 * Give one or more jobs to `userId` (null = nobody), recording each change. Never refuses a
 * takeover. Every project is checked against `orgId` before anything is written: one outside it
 * is a 404 for the whole call.
 */
export function assignJobs(
  db: AppDb, projectIds: unknown, userId: string | null, orgId: string, actor: string, via: AssignVia,
): AssignChange[] {
  const ids = [...new Set((Array.isArray(projectIds) ? projectIds : []).map((v) => String(v ?? "").trim()).filter(Boolean))];
  if (!ids.length) throw new HttpError(400, "Pick at least one job.");
  if (ids.length > MAX_BULK_ASSIGN) throw new HttpError(400, `At most ${MAX_BULK_ASSIGN} jobs at once.`);
  const org = orgId || DEFAULT_ORG_ID;
  const previous = new Map<string, string | null>();
  for (const pid of ids) {
    const row = db.get<{ assigned_user_id?: string | null }>("SELECT assigned_user_id FROM projects WHERE id = ? AND org_id = ?", [pid, org]);
    if (!row) throw new HttpError(404, "Project not found.");
    previous.set(pid, row.assigned_user_id ? String(row.assigned_user_id) : null);
  }
  if (userId) assertAssignableUser(db, userId, org);
  const name = staffUserLabel(db, userId);
  const changes: AssignChange[] = [];
  db.transaction(() => {
    for (const pid of ids) {
      const prev = previous.get(pid) ?? null;
      const previousName = staffUserLabel(db, prev);
      if (prev === userId) {
        changes.push({ projectId: pid, previousUserId: prev, userId, kind: "unchanged", previousName, name });
        continue;
      }
      assignProjectToUser(db, pid, userId, org);
      const kind: AssignChange["kind"] = !userId ? "unassigned" : prev ? "taken_over" : "assigned";
      // A takeover is its own action so the history reads "taken over", with BOTH people named;
      // `assignee` stays on every row (the field the first assignment has always carried).
      addAuditLog(db, pid, "human", actor, kind === "taken_over" ? "project.taken_over" : "project.assigned", {
        userId, assignee: name, previousUserId: prev, previous: previousName, via,
      });
      changes.push({ projectId: pid, previousUserId: prev, userId, kind, previousName, name });
    }
  });
  return changes;
}

/**
 * The assignee a folder drop gives its jobs. `choice`: unset or "me" = the signed-in person
 * (nobody when nobody is signed in, or the person is not of the drop's org); "nobody" = nobody;
 * anything else is a user id that must be an active login of the drop's org (else 400).
 */
export function resolveDropAssignee(
  db: AppDb, orgId: string, signedIn: { id: string; orgId: string } | null, choice: unknown,
): string | null {
  const org = orgId || DEFAULT_ORG_ID;
  const pick = typeof choice === "string" ? choice.trim() : "";
  if (pick === "nobody") return null;
  if (!pick || pick === "me") {
    if (!signedIn || (signedIn.orgId || DEFAULT_ORG_ID) !== org) return null;
    const row = db.get<Row>("SELECT id FROM users WHERE id = ? AND org_id = ? AND active = 1", [signedIn.id, org]);
    return row ? signedIn.id : null;
  }
  assertAssignableUser(db, pick, org);
  return pick;
}

/** Give a just-created (or attached, still unassigned) job its drop's assignee. Quiet when there
 *  is none, the user has since left the org, or someone already holds the job. */
export function assignDroppedJob(db: AppDb, projectId: string, userId: string | null, orgId: string, actor: string): boolean {
  if (!userId) return false;
  const org = orgId || DEFAULT_ORG_ID;
  const row = db.get<{ assigned_user_id?: string | null }>("SELECT assigned_user_id FROM projects WHERE id = ? AND org_id = ?", [projectId, org]);
  if (!row || row.assigned_user_id) return false;
  if (!db.get<Row>("SELECT id FROM users WHERE id = ? AND org_id = ? AND active = 1", [userId, org])) return false;
  assignJobs(db, [projectId], userId, org, actor, "drop");
  return true;
}

// ── who an alert about a job goes to ─────────────────────────────────────────────────────────

const ONE_ADDRESS = /^[^\s@,;<>"']+@[^\s@,;<>"']+\.[^\s@,;<>"']+$/;

/** Every address the job's client, customer or homeowner carries (any *email* column). An
 *  assignee whose login shares one of these is not used: a staff alert never reaches a client. */
function clientSideAddresses(db: AppDb, project: Row): Set<string> {
  const out = new Set<string>();
  const collect = (row: Row | null | undefined) => {
    if (!row) return;
    for (const [k, v] of Object.entries(row)) {
      if (!/email/i.test(k) || typeof v !== "string") continue;
      for (const part of v.split(/[,;\s]+/)) if (part.includes("@")) out.add(part.trim().toLowerCase());
    }
  };
  collect(project);
  if (project.client_id) collect(db.get<Row>("SELECT * FROM clients WHERE id = ?", [String(project.client_id)]));
  if (project.customer_id) collect(db.get<Row>("SELECT * FROM customers WHERE id = ?", [String(project.customer_id)]));
  return out;
}

/**
 * The address a job's staff alert goes to: its assignee's login email, when the assignee is an
 * active staff login of the job's own org with one plain address that no client-side row of the
 * job also carries. Null otherwise (nobody assigned, or not safely addressable): the shared list
 * alone then gets the alert.
 */
export function jobAlertAssignee(db: AppDb, projectId: string, orgId: string): { userId: string; email: string; name: string } | null {
  const project = db.get<Row>("SELECT * FROM projects WHERE id = ?", [projectId]);
  if (!project || String(project.org_id || DEFAULT_ORG_ID) !== (orgId || DEFAULT_ORG_ID) || !project.assigned_user_id) return null;
  const roles = ALL_ROLES.map(() => "?").join(", ");
  const user = db.get<{ id: string; email?: string; name?: string }>(
    `SELECT id, email, name FROM users WHERE id = ? AND org_id = ? AND active = 1 AND role IN (${roles})`,
    [String(project.assigned_user_id), orgId || DEFAULT_ORG_ID, ...ALL_ROLES],
  );
  const email = String(user?.email || "").trim();
  if (!user || !ONE_ADDRESS.test(email)) return null;
  if (clientSideAddresses(db, project).has(email.toLowerCase())) return null;
  return { userId: String(user.id), email, name: String(user.name || email) };
}

/**
 * Is this address one a client, customer or job of the org also carries (any *email* column)? A
 * person's digest goes to their login address only when it is not: one message that lists several
 * jobs is checked against every client-side address of the org, not one job's. Fails closed: a
 * read error answers true (do not send).
 */
export function addressIsClientSide(db: AppDb, orgId: string, email: string): boolean {
  const addr = email.trim().toLowerCase();
  if (!addr) return true;
  try {
    for (const table of ["clients", "customers", "projects"]) {
      const cols = db.query<{ name: string }>(`PRAGMA table_info(${table})`).map((c) => String(c.name)).filter((c) => /email/i.test(c));
      if (!cols.length) continue;
      const where = cols.map((c) => `INSTR(LOWER(COALESCE(${c}, '')), ?) > 0`).join(" OR ");
      if (db.get(`SELECT 1 FROM ${table} WHERE org_id = ? AND (${where}) LIMIT 1`, [orgId || DEFAULT_ORG_ID, ...cols.map(() => addr)])) return true;
    }
    return false;
  } catch {
    return true;
  }
}
