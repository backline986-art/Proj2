// ---------------------------------------------------------------------------
// WHICH PORTAL WINDOWS ARE OPEN, AND WHOSE LOGIN EACH HOLDS (owner process review 2026-12-01).
//
// index.ts leaves a headed window open for a person (the review page, a failed step's fix, a
// correction reopen, a learn's review) and keeps that run's portal-login lease with the window until
// it closes (#281). A run parked at a security code or CAPTCHA holds its window and its login too.
// None of that was visible: staff could not tell which window on the server was which job, and a job
// refused because "the portal login is busy" did not say which job held it.
//
// This is the read side: an in-memory list for THIS process (the windows it opened), written by
// index.ts at the same moments it tracks a window or a park, read by the backend's
// GET /api/portal-windows (scoped to the caller's org there, rule 6). It holds no adapter, no page,
// no path, no user name and no credential: a project id, a track, why, since when, the login's SITE
// (registrable domain) and whether the account lease is held. Read-only for every reader.
// ---------------------------------------------------------------------------
import crypto from "node:crypto";
import type { PersonWaitKind } from "../../shared/src/personWait";

/** review: staged, the person submits there · fix: a failed step for the person to finish ·
 *  paused: a run stopped at a step for a person (pauseReason says which) · reopen: a correction
 *  form reopened · learn: a learn's review / signature window · person_wait: a LIVE run parked at a
 *  security code or CAPTCHA (it resumes when the person completes it). */
export type OpenWindowWhy = "review" | "fix" | "paused" | "reopen" | "learn" | "person_wait";

export interface OpenPortalWindow {
  /** Opaque, stable for the window's life; never the profile path. */
  id: string;
  /** The job, when the run had one (a correction reopen and an ad-hoc recording may not). */
  projectId: string | null;
  /** "permit", "electrical permit", "NEM"…; "" when the run did not say. */
  track: string;
  why: OpenWindowWhy;
  /** Only on a person_wait: what it is waiting for. */
  waitKind?: PersonWaitKind;
  /** Only on paused: the run's own pause code (mfa_captcha, fee_payment, signature_no_signer…). */
  pauseReason?: string;
  /** ISO time the window was left open / the park began. */
  since: string;
  /** The login's site (registrable domain), "" when unknown. */
  site: string;
  /** This window / run holds the portal-login lease (another job on the same login waits for it). */
  holdsLogin: boolean;
  /** The run, when known. */
  runId: string | null;
}

const windows = new Map<string, OpenPortalWindow>();

function opaqueId(key: string): string {
  return crypto.createHash("sha1").update(key).digest("hex").slice(0, 12);
}

/** A window was left open, or a run parked for a person. Replaces any entry under the same key. */
export function noteOpenWindow(key: string, info: Omit<OpenPortalWindow, "id" | "since"> & { since?: string }): void {
  if (!key) return;
  windows.set(key, { ...info, id: opaqueId(key), since: info.since ?? new Date().toISOString() });
}

/** The window closed / the park ended. */
export function dropOpenWindow(key: string): void {
  windows.delete(key);
}

/** Every window this process holds open for a person, oldest first. Copies: a reader cannot write. */
export function listOpenPortalWindows(): OpenPortalWindow[] {
  return [...windows.values()].map((w) => ({ ...w })).sort((a, b) => a.since.localeCompare(b.since));
}

/** Test seam: forget everything. */
export function resetOpenWindowsForTests(): void {
  windows.clear();
}

/** A run's track, from index.ts's window owner ("<project>|<scopeType>:<discipline>", "<project>|*",
 *  "reopen:<application>|<scope>"), in our own words. */
export function trackFromOwner(owner: string): string {
  const s = String(owner ?? "");
  const bar = s.indexOf("|");
  if (bar < 0) return "";
  const t = s.slice(bar + 1);
  if (t === "*") return "learn";
  const [scope, discipline] = t.split(":");
  if (/^utility$/i.test(scope ?? "")) return "NEM";
  if (/^ahj$/i.test(scope ?? "")) return discipline ? `${discipline} permit` : "permit";
  return "";
}

/** The project in a window owner, or null (a correction reopen's owner names an application, which
 *  is never shown). */
export function projectFromOwner(owner: string): string | null {
  const s = String(owner ?? "");
  if (!s || s.startsWith("reopen:")) return null;
  const bar = s.indexOf("|");
  const pid = bar < 0 ? s : s.slice(0, bar);
  return pid || null;
}

/**
 * WHO HOLDS THE LOGIN, for a "login busy" refusal: "job <project> (<track>)", "a correction reopen",
 * or "" when the holder did not say. Never an application number, a user name or a path.
 */
export function ownerLabel(owner: string): string {
  const s = String(owner ?? "");
  if (!s) return "";
  if (s.startsWith("reopen:")) return "a correction reopen";
  const pid = projectFromOwner(s);
  if (!pid) return "";
  const track = trackFromOwner(s);
  return `job ${pid}${track ? ` (${track === "learn" ? "a learn" : track})` : ""}`;
}
