// #733 — STAGE PORTALS STAGES THE PERMIT TRACKS WHEN ONLY THE NEM TRACK IS HELD BY ITS OWN INPUTS.
//
// Two-client soft run (main f35f850), Boise job with no utility bill: Stage portals stopped with
// "Interconnection (NEM) staging is waiting on the customer's utility bill … the permit side is not
// held by this", and nothing was staged: Segment A returned at the NEM track (listed first) and never
// reached the permits. Helm's ruling on #733: behaviour fix — the whole-job Stage goes on to stage the
// permit tracks to review and leaves NEM held with its reason; each permit track still meets its own
// gates and still stops at review; a block on a permit track still stops that track.
// Scratch DB, mock portal, synthetic data.
//
//   npx tsx backend/test/segmentANemOnlyBlock.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("segment-a-nem-only");
const { db, repo } = fx;
const { runAutopilotSegmentA } = await import("../src/autopilot");
const { requiredTracks } = await import("../src/submittalTracks");

const stagedTracks = (projectId: string): string[] => db.query<{ permit_type: string }>(
  "SELECT DISTINCT permit_type FROM portal_runs WHERE project_id = ? AND status = 'awaiting_human_submit'", [projectId],
).map((r) => String(r.permit_type));

await check("NEM waiting on the utility bill: the permit track(s) are staged to review; NEM stays held with its reason", async () => {
  const projectId = fx.newProject({ account: "", meter: "" });
  const tracks = requiredTracks(repo.getProjectDetail(db, projectId).project);
  assert.equal(tracks[0], "nem", `fixture: NEM must be the first required track (${tracks.join(",")})`);
  const permitTracks = tracks.filter((t) => t !== "nem");
  assert.ok(permitTracks.length >= 1, "fixture: at least one permit track");

  const seg = await runAutopilotSegmentA(db, projectId);
  assert.equal(seg.blocked, true, "the NEM track is still held, so the run reports it");
  const nem = seg.blockers.filter((b) => /^nem: /.test(b.detail));
  assert.equal(nem.length, 1, JSON.stringify(seg.blockers));
  assert.match(nem[0].detail, /waiting on the customer's utility bill/);
  assert.match(seg.message, new RegExp(`^Staged ${permitTracks.join(", ")} to portal review\\.`), seg.message);
  const staged = stagedTracks(projectId);
  for (const t of permitTracks) assert.ok(staged.some((s) => s === t || (t !== "nem" && s !== "nem")), `the ${t} track was not staged: ${staged.join(",")}`);
  assert.equal(staged.includes("nem"), false, "the NEM track must not be staged while its bill is missing");
  // Nothing was clicked past review (rule 1): every staged run waits for a person.
  const finals = db.query<{ n: number }>("SELECT COUNT(*) AS n FROM portal_runs WHERE project_id = ? AND status = 'submitted'", [projectId])[0];
  assert.equal(Number(finals.n), 0);
});

await check("a block on a PERMIT track still stops that track: NEM waiting on the bill + a permit box with no value → nothing staged", async () => {
  const projectId = fx.newProject({ account: "", meter: "" });
  // The AHJ (permit) recipe asks a box this job has no value for (#445): that permit track is held.
  fx.completeRecipe([...fx.fills(2), { action: "fill", selector: { label: "Owner Email" }, field: "homeownerEmail", note: "Owner Email" } as never, fx.REVIEW, fx.FINAL]);
  const launched: string[] = [];
  fx.stubRunner(async (r) => {
    launched.push(String(r.portalUrl ?? ""));
    return { portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null, steps: [{ ok: true, message: "staged" }] };
  });
  try {
    const seg = await runAutopilotSegmentA(db, projectId);
    assert.equal(seg.blocked, true, seg.message);
    assert.ok(seg.blockers.some((b) => /^nem: .*utility bill/.test(b.detail)), JSON.stringify(seg.blockers));
    assert.ok(seg.blockers.some((b) => b.code === "recipe_field_missing" && !/^nem: /.test(b.detail)), JSON.stringify(seg.blockers));
    assert.equal(launched.length, 0, `a browser opened for a held track: ${launched.join(", ")}`);
    assert.deepEqual(stagedTracks(projectId), []);
  } finally {
    fx.stubRunner(null as never);
    db.run("DELETE FROM portal_recipes");
  }
});

await check("a project-wide refusal raised while staging NEM (no plan set) still stops every track", async () => {
  const projectId = fx.newProject();
  db.run("DELETE FROM project_documents WHERE project_id = ?", [projectId]);
  const seg = await runAutopilotSegmentA(db, projectId);
  assert.equal(seg.blocked, true);
  assert.deepEqual(stagedTracks(projectId), [], "nothing is staged without a plan set");
});

finish("segmentANemOnlyBlock");
