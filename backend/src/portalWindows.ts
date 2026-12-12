// ---------------------------------------------------------------------------
// GET /api/portal-windows — WHICH PORTAL WINDOWS ARE OPEN ON THIS SERVER (owner process review
// 2026-12-01, "staff see open portal windows").
//
// portal-bot keeps, in this process's memory, every headed window it left open for a person (a staged
// review page, a failed step's fix, a paused run, a reopened correction form, a learn's review) and
// every run parked right now at a security code or CAPTCHA (openWindows.ts). Each of those can hold a
// portal login, and while it does another job on the same login waits and is then refused. This turns
// that list into rows staff can act on: the job (address, client), the track, why it is open, since
// when, and which stored login it holds.
//
// READ-ONLY: nothing here closes, clicks or reaches a window. RULE 6: a caller sees only windows whose
// project is in its org; a window with no project (a correction reopen, an ad-hoc recording) is
// listed only to an unscoped (superadmin) caller. RULE 2: the login is named by its client and its
// site, never its user name.
// ---------------------------------------------------------------------------
import type { AppDb } from "./db";
import { DEFAULT_ORG_ID } from "./db";
import { formatProjectAddress } from "./clientNotifier";
import { listOpenPortalWindows, type OpenPortalWindow } from "../../portal-bot/src/index";
import { personWaitWords } from "../../shared/src/personWait";

export interface PortalWindowRow {
  id: string;
  projectId: string | null;
  address: string;
  client: string;
  track: string;
  why: OpenPortalWindow["why"];
  /** Our own words for why it is open. */
  whyWords: string;
  /** True only for a live run parked at a security code / CAPTCHA right now. */
  waitingForPerson: boolean;
  since: string;
  site: string;
  holdsLogin: boolean;
  /** "Holds Example Solar's stored login on examplepermits.com", or that it holds none. */
  login: string;
  runId: string | null;
}

const PAUSE_WORDS: Record<string, string> = {
  // mfa_captcha is raised at login AND mid-run, even on the review page (89dade7 / #409): a draft may
  // already exist, so never "nothing was staged".
  mfa_captcha: "Stopped at a security code or CAPTCHA: a draft may already exist, so check the portal before staging again",
  fee_payment: "Stopped at a fee page: pay there, then mark it paid",
};

export function windowWhyWords(w: Pick<OpenPortalWindow, "why" | "waitKind" | "pauseReason">): string {
  switch (w.why) {
    case "person_wait": return `${personWaitWords(w.waitKind ?? "challenge")} (the run resumes once it is done)`;
    case "review": return "Staged at the review page: a person checks it and submits there";
    case "fix": return "A recipe step failed: left open for a person to finish the step";
    case "paused": return PAUSE_WORDS[String(w.pauseReason ?? "")] ?? `Paused for a person${w.pauseReason ? ` (${String(w.pauseReason).replace(/_/g, " ")})` : ""}`;
    case "reopen": return "A correction form reopened: a person finishes and resubmits there";
    case "learn": return "A learn stopped at its review or signature page: a person finishes there";
    default: return "Open for a person";
  }
}

/** The open windows this caller may see (`orgId` null = every org, the superadmin read). */
export function portalWindowsForOrg(db: AppDb, orgId: string | null, windows: OpenPortalWindow[] = listOpenPortalWindows()): { windows: PortalWindowRow[]; note: string } {
  const rows: PortalWindowRow[] = [];
  for (const w of windows) {
    let address = "";
    let client = "";
    if (w.projectId) {
      const p = db.get<{ org_id?: string; project_address?: string; city?: string; state?: string; company_name?: string }>(
        `SELECT p.org_id, p.project_address, p.city, p.state, c.company_name
           FROM projects p LEFT JOIN clients c ON c.id = p.client_id WHERE p.id = ?`,
        [w.projectId],
      );
      // A project this database does not hold is nobody's to see but the superadmin's.
      if (!p && orgId !== null) continue;
      if (p && orgId !== null && String(p.org_id || DEFAULT_ORG_ID) !== orgId) continue;
      address = p ? formatProjectAddress({ projectAddress: p.project_address || "", city: p.city || "", state: p.state || "" }) : "";
      client = String(p?.company_name || "");
    } else if (orgId !== null) {
      continue;
    }
    const owner = client ? `${client}'s` : "the client's";
    rows.push({
      id: w.id,
      projectId: w.projectId,
      address,
      client,
      track: w.track,
      why: w.why,
      whyWords: windowWhyWords(w),
      waitingForPerson: w.why === "person_wait",
      since: w.since,
      site: w.site,
      holdsLogin: w.holdsLogin,
      login: w.holdsLogin
        ? `Holds ${owner} stored login${w.site ? ` on ${w.site}` : ""}: another job on that login waits until this window closes`
        : `Holds no portal-login lease${w.site ? ` (${w.site})` : ""}`,
      runId: w.runId,
    });
  }
  return { windows: rows, note: "Windows this server process opened and still holds open; a window opened by another process is not listed." };
}
