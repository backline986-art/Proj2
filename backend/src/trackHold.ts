// ---------------------------------------------------------------------------
// "DO NOT STAGE THIS TRACK AGAIN" — a person's hold on one filing (process review 2026-12-01).
//
// These holds used to live only in an operator's notes; Keelix did not know about them, and on one
// such job the screen suggested "stage it again". A hold is now data (track_holds, migration v104):
// one row per project + track with the reason, who set it and when. A NAMED person sets and clears it
// from the project page (the route names them: signed in, or the name the dashboard sends — a
// placeholder or automation name is refused), and both acts are audited (track.hold_set /
// track.hold_cleared).
//
// What a hold DOES is not decided here: every staging door asks the one predicate,
// submittalTracks.trackStagingRefusal, which reads this table (by track family; an orphan hold on a
// track the project no longer requires still holds its kind).
// ---------------------------------------------------------------------------

import type { AppDb } from "./db";
import type { ProjectRecord, SubmittalTrackType } from "../../shared/src/types";
import { HttpError } from "./httpError";
import { addAuditLog } from "./audit";
import { nowIso } from "./time";
import { isConfirmingPerson } from "./feeConfirm";
import { requiredTracks, SUBMITTAL_TRACK_TYPES, trackHoldOn, type TrackHold } from "./submittalTracks";

const MAX_REASON = 500;

/** A named person holds one track of a project: nothing stages, approves, learns or replays it until
 *  a named person clears it. Re-setting an existing hold rewords it (audited again). */
export function setTrackHold(
  db: AppDb,
  project: ProjectRecord,
  track: string,
  input: { reason: string; by: string },
): TrackHold {
  if (!(SUBMITTAL_TRACK_TYPES as string[]).includes(track)) throw new HttpError(400, `Unknown track "${track}".`);
  if (!requiredTracks(project).includes(track as SubmittalTrackType)) {
    throw new HttpError(400, `This project does not require a "${track}" filing, so there is nothing to hold.`);
  }
  const by = String(input.by ?? "").trim();
  if (!isConfirmingPerson(by)) throw new HttpError(400, "Name the person setting the hold: it is recorded against them, and \"operator\" is not a person.");
  const reason = String(input.reason ?? "").replace(/\s+/g, " ").trim();
  if (reason.length < 3) throw new HttpError(400, "Say why this track must not be staged again (for example: \"filed by hand on the portal; a re-stage would duplicate it\").");
  const hold: TrackHold = { track, reason: reason.slice(0, MAX_REASON), setBy: by.slice(0, 120), setAt: nowIso() };
  const prior = db.get<{ reason: string; set_by: string }>("SELECT reason, set_by FROM track_holds WHERE project_id = ? AND track = ?", [project.id, track]);
  db.run(
    `INSERT INTO track_holds (project_id, track, reason, set_by, set_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(project_id, track) DO UPDATE SET reason = excluded.reason, set_by = excluded.set_by, set_at = excluded.set_at`,
    [project.id, track, hold.reason, hold.setBy, hold.setAt],
  );
  addAuditLog(db, project.id, "human", hold.setBy, "track.hold_set", {
    track, reason: hold.reason, ...(prior ? { replaced: { reason: prior.reason, setBy: prior.set_by } } : {}),
  });
  return hold;
}

/** A named person clears the hold on one track (the exact track a hold was set on, or any track the
 *  hold covers by family). Staging is open again; the audit trail keeps who held and who cleared. */
export function clearTrackHold(
  db: AppDb,
  project: ProjectRecord,
  track: string,
  input: { by: string; note?: string },
): { cleared: TrackHold } {
  if (!(SUBMITTAL_TRACK_TYPES as string[]).includes(track)) throw new HttpError(400, `Unknown track "${track}".`);
  const by = String(input.by ?? "").trim();
  if (!isConfirmingPerson(by)) throw new HttpError(400, "Name the person clearing the hold: it is recorded against them, and \"operator\" is not a person.");
  // The hold the card shows for this track (its own, a family sibling's, or an orphan of its kind).
  const hold = trackHoldOn(db, project.id, track, requiredTracks(project));
  if (!hold) throw new HttpError(404, `The ${track} track has no hold to clear.`);
  db.run("DELETE FROM track_holds WHERE project_id = ? AND track = ?", [project.id, hold.track]);
  addAuditLog(db, project.id, "human", by.slice(0, 120), "track.hold_cleared", {
    track, heldTrack: hold.track, heldBy: hold.setBy, heldAt: hold.setAt, reason: hold.reason,
    ...(input.note ? { note: String(input.note).slice(0, MAX_REASON) } : {}),
  });
  return { cleared: hold };
}
