// ---------------------------------------------------------------------------
// A CLIENT'S OWN PORTAL UPLOADS, AS THEIR TRACKER SHOWS THEM (fast client upload, owner 2026-12-02).
//
// A job sent from the portal page is stored and answered at once; the read of its plan set runs in
// the background (clientPortalUpload.runPortalUploadJob). Until it is placed there is no project to
// show, so the tracker lists the upload itself: "Reading your plan set" while the read runs, then
// either the job appears as a project (and the upload drops off this list) or the upload stays as
// "Received: with the Keelix team" (unsorted: a person places it).
//
// WHAT THIS CARRIES: when it came in, which of the two states it is in, and the client's OWN file
// names with the box each was put in. NEVER the intake row's id, its reason (an unsorted reason can
// name another company's licence), its reason text, a project id, the subject, or another client's
// rows: every read filters on the token's client_id AND the server-minted portal key (an email whose
// From merely reads "client portal" is not a portal upload).
//
// A leaf (no imports beyond types and json): clientPortal.ts reads it without pulling email intake
// (and through it the job queue) into the tracker's module graph.
// ---------------------------------------------------------------------------
import type { AppDb } from "./db";
import { text } from "./json";

/** What the intake lists name as the "sender" of a job a client sent from their portal page. A
 *  DISPLAY name only: an email's From can read "client portal" too, so it never identifies a row. */
export const PORTAL_UPLOAD_SENDER = "client portal";

/** WHAT MAKES A ROW A PORTAL UPLOAD: its message_key, minted by the server (emailIntake
 *  receivePortalUpload) as this prefix plus the row id. An email's key is only ever "mid:" or
 *  "sha256:" (emailIntake messageKey), so no message from outside can wear it. Every reader that
 *  asks "is this the client's own portal upload?" (the tracker, the day cap, the background read,
 *  the abandoned-read sweep) asks it with PORTAL_UPLOAD_ROW_SQL, never with the sender text. */
export const PORTAL_UPLOAD_KEY_PREFIX = "client-portal:";
export const PORTAL_UPLOAD_ROW_SQL = "substr(message_key, 1, 14) = 'client-portal:'";

/** A DOCUMENT A JOB'S INTAKE LINK ASKED FOR (#731): a portal upload in every other way (it wears the
 *  portal prefix, so the cap, the background read and the sweep count it), but it belongs to a job
 *  that already exists, so the tracker never lists it as a new job. Minted by the server only. */
export const INTAKE_LINK_UPLOAD_KEY_PREFIX = "client-portal:intake:";
export const INTAKE_LINK_UPLOAD_ROW_SQL = "substr(message_key, 1, 21) = 'client-portal:intake:'";

/** Each box's name in words, as the page labels it. */
export const PORTAL_BOX_LABEL: Record<string, string> = {
  plan_set: "Plan set",
  structural_letter: "Structural calculations",
  utility_bill: "Utility bill",
  meter_photo: "Meter photo",
  other: "Other document",
  photo: "Photo",
};

/** How long an upload stays on the tracker while unplaced. A person places or dismisses it well
 *  inside this; after it the list does not grow forever. */
const SHOWN_DAYS = 14;
/** A read that has not finished in this long is not "being read" any more as far as the client is
 *  concerned (a crashed worker, a queue that gave up): it is with a person. Never a promise we
 *  cannot keep on the page. */
const READING_STALE_MS = 30 * 60 * 1000;

export const PORTAL_UPLOAD_READING_LABEL = "Reading your plan set";
export const PORTAL_UPLOAD_RECEIVED_LABEL = "Received: with the Keelix team";

export interface ClientPortalUpload {
  receivedAt: string;
  /** reading: the background read is running. received: kept for a person at Keelix to place. */
  state: "reading" | "received";
  label: string;
  /** The client's own file names, each with the box it was put in ("" when it came without one). */
  files: Array<{ name: string; box: string }>;
}

/** The token's client's portal uploads not yet placed on a project, newest first. */
export function clientPortalUploads(db: AppDb, clientId: string, now = Date.now()): ClientPortalUpload[] {
  if (!clientId) return [];
  const since = new Date(now - SHOWN_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const rows = db.query<Record<string, unknown>>(
    `SELECT status, files_json, received_at, created_at FROM email_intake_messages
      WHERE client_id = ? AND ${PORTAL_UPLOAD_ROW_SQL} AND NOT ${INTAKE_LINK_UPLOAD_ROW_SQL}
        AND status IN ('reading', 'unsorted') AND created_at >= ?
      ORDER BY created_at DESC LIMIT 20`,
    [clientId, since],
  );
  return rows.map((row) => {
    let files: Array<Record<string, unknown>> = [];
    try { files = JSON.parse(text(row.files_json) || "[]"); } catch { files = []; }
    const createdAt = Date.parse(text(row.created_at));
    const reading = text(row.status) === "reading" && !(Number.isFinite(createdAt) && now - createdAt > READING_STALE_MS);
    return {
      receivedAt: text(row.received_at) || text(row.created_at),
      state: reading ? "reading" as const : "received" as const,
      label: reading ? PORTAL_UPLOAD_READING_LABEL : PORTAL_UPLOAD_RECEIVED_LABEL,
      // Name and box only: never `stored` (a server path), `refused` or `docType` guesses.
      files: (Array.isArray(files) ? files : []).map((f) => {
        const box = text(f.slot);
        return { name: text(f.name), box: box ? PORTAL_BOX_LABEL[box] ?? "" : "" };
      }),
    };
  });
}
