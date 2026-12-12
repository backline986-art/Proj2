// A FILED OR HELD TRACK IS NEVER STAGED AGAIN (process review 2026-12-01, "quick wins").
//
// A person's "do not re-stage" hold is data (track_holds, migration v107), set and cleared by a named
// person (both audited), and EVERY staging door refuses a held track — and a filed one — through ONE
// predicate, submittalTracks.trackStagingRefusal. Pinned on the REAL code paths with the browser stubbed
// (repository.setRecipeStageRunnerForTests) and PORTAL_AUTOMATION=off besides, so even a door this test
// fails to close opens no browser. Synthetic data only.
//
//   (p1) the predicate: held first, then filed; null for an un-held, unfiled track. By FAMILY (a hold on
//        combo holds 'permit'); an ORPHAN hold (a track the project no longer requires) still holds its
//        kind and never vanishes.
//   (j1) the job's door (prepareSubmission — every Stage, retry, /api/jobs, Approve & auto-submit run):
//        a held NEM track → 409 naming who held it and why, the runner never called, audited.
//   (j2) a trackless Stage on a project with any hold → 409, the runner never called.
//   (j3) MUST PASS: an un-held, unfiled track stages (the runner IS called).
//   (j4) clearing the hold restores staging (the runner IS called); set and clear are both audited.
//   (j5) a hold set or cleared by a placeholder / no name, or with no reason, is refused and writes nothing.
//   (a1) autopilot Segment A, explicit held track → blocked with code track_held, the runner never called.
//   (a2) Segment A, trackless, NEM held → NEM skipped (track_held), the permit track STILL stages.
//   (a3) Segment A on a FILED track → track_filed, never "use the explicit Stage action".
//   (a4) a resume never relaunches a run that ended on track_held / track_filed.
//   (ap1) Approve (runAutopilotApproval) on a staged draft whose track is held → 409, no approval
//        recorded; getAutopilotState says canApprove false with the hold's words.
//   (b1) PART B ROOT CAUSE: "I submitted it" on the combo card after a TRACKLESS stage (recorded as
//        'permit') closes that draft by family — the project leaves awaiting_human_submit, nothing is
//        awaiting approval, Approve is off, and the card says filed with its number.
//   (b2) a filed track's card: Stage refused, filed {confirmed, number}; an un-filed track has neither.
//   (l1) the learn door (autoLearnPortal): a held, and a filed, NEM track → 409 before any recording row.
//   (l2) MUST PASS: the learn predicate clears an un-held, unfiled track (no browser is opened here).
//   (c1) a correction reopen of a HELD track → 409, nothing run; the filed-track reopen (the correction
//        path) is not refused by the hold half (correctionRestageGate.test pins the rest of it).
//   (i1) #684's one information-page reading (sideFiledOnPortal → infoPageFiledOnPortalReasons): a held
//        track of a side is a reason on THAT side only; MUST PASS the clean project has none; clearing
//        the hold removes it.
//   ROUTES (real server): prepare-submission (per-track and trackless), autopilot/start and auto-learn
//        answer 409 on a held track and mint/enqueue nothing; MUST PASS a clean track is 202; the hold
//        routes refuse a nameless / placeholder setter and set + clear with a name.
//
// Run: npx tsx backend/test/trackHoldDoors.test.ts
import "./_isolate"; // FIRST
import { REPO } from "./_isolate";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("track-hold-doors");
process.env.CLIENT_NOTIFICATIONS = "off"; // never a client message from this test
const { db, repo, recipes } = fx;
const tracksMod = await import("../src/submittalTracks");
const holdMod = await import("../src/trackHold");
const autopilot = await import("../src/autopilot");
const autoLearn = await import("../src/autoLearn");

const NEM_URL = "https://nem.portal.example/Account/Login";
const r = recipes.startPortalRecording(db, { scopeType: "utility", state: "OR", utility: "PGE", portalUrl: NEM_URL, portalPlatform: "powerclerk", createdBy: "test" });
recipes.savePortalRecipeSteps(db, r.id, [...fx.fills(2), fx.REVIEW, fx.FINAL], { status: "complete", notes: "test" });
fx.completeRecipe();

const runnerCalls: string[] = [];
fx.stubRunner((async (...args: unknown[]) => {
  runnerCalls.push(JSON.stringify(args[0] ?? "").slice(0, 40));
  return {
    portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null,
    steps: [{ ok: true, message: "Opened stub portal." }, { ok: true, message: "Human review required. AUTOMATION HAS STOPPED.", data: { finalSubmitClicked: false } }],
  };
}) as never);

type Refusal = { status: number; message: string; details?: Record<string, unknown> };
const refusalOf = async (fn: () => unknown): Promise<Refusal | null> => {
  try { await fn(); return null; } catch (e) { return e as Refusal; }
};
const project = (pid: string) => repo.getProjectDetail(db, pid).project;
const required = (pid: string) => tracksMod.requiredTracks(project(pid));
const PERSON = "Pat Holder";
const REASON = "Filed by hand on the portal; a re-stage would duplicate it.";
const hold = (pid: string, track: string) => holdMod.setTrackHold(db, project(pid), track, { reason: REASON, by: PERSON });
const count = (sql: string, params: unknown[]) => Number(db.get<{ n: number }>(sql, params as never)!.n);
const audits = (pid: string, action: string) => count("SELECT COUNT(*) AS n FROM audit_logs WHERE project_id = ? AND action = ?", [pid, action]);
const HELD_RE = (track: string) => new RegExp(`^The ${track} track is on hold.*do not stage it again\\. Held by ${PERSON} on \\d{4}-\\d{2}-\\d{2}`);

await check("fixture: the project files a utility (nem) track and one permit track (combo)", () => {
  const pid = fx.newProject();
  assert.deepEqual([...required(pid)].sort(), ["combo", "nem"]);
});

await check("(p1) the predicate: held first, then filed; null when neither; by family; an orphan hold never vanishes", () => {
  const pid = fx.newProject();
  assert.equal(tracksMod.trackStagingRefusal(db, pid, "nem", required(pid)), null, "MUST PASS: an un-held, unfiled track was refused");
  hold(pid, "combo");
  const viaPermit = tracksMod.trackStagingRefusal(db, pid, "permit", required(pid));
  assert.equal(viaPermit?.kind, "held", "a hold on combo did not hold 'permit' (the trackless stage's tag)");
  assert.equal(tracksMod.trackStagingRefusal(db, pid, "nem", required(pid)), null, "a permit hold held the utility track");
  // Filed AND held: held is said first.
  tracksMod.markTrackSubmitted(db, project(pid), "combo", { applicationNumber: "SYN-BLD-1001", submittedBy: PERSON });
  assert.equal(tracksMod.trackStagingRefusal(db, pid, "combo", required(pid))?.kind, "held");
  // Orphan: a hold on a track the project no longer requires (written raw: its structure changed after).
  const p2 = fx.newProject();
  db.run("INSERT INTO track_holds (project_id, track, reason, set_by, set_at) VALUES (?, 'building', ?, ?, ?)", [p2, REASON, PERSON, new Date().toISOString()]);
  const orphan = tracksMod.trackStagingRefusal(db, p2, "combo", required(p2));
  assert.equal(orphan?.kind, "held", "an orphan permit hold vanished from the combo track");
  assert.equal(tracksMod.trackStagingRefusal(db, p2, "nem", required(p2)), null, "an orphan PERMIT hold held the utility track");
});

await check("(j1) the job's door: a held NEM track → 409 with who and why, the runner never called, audited", async () => {
  const pid = fx.newProject();
  hold(pid, "nem");
  const before = runnerCalls.length;
  const e = await refusalOf(() => repo.prepareSubmission(db, pid, "nem"));
  assert.ok(e, "MUST-EXCLUDE: a Stage of a held track ran");
  assert.equal(e!.status, 409);
  assert.match(e!.message, HELD_RE("nem"));
  assert.ok(e!.message.includes(REASON), "the refusal does not say why");
  // Never an invitation to stage it again: the only "stage it again" is the hold's own "do not".
  assert.doesNotMatch(e!.message.replace(/do not stage it again/gi, "").replace(REASON, ""), /stage (it )?again|re-stage/i);
  assert.equal(e!.details?.trackHeld, true);
  assert.equal(e!.details?.heldBy, PERSON);
  assert.equal(runnerCalls.length, before, "the runner was called for a held track");
  assert.equal(audits(pid, "portal.stage_refused_track_held"), 1);
  // The same refusal with Approve & auto-submit asked for (the run the approval button enqueues).
  const e2 = await refusalOf(() => repo.prepareSubmission(db, pid, "nem", true, false, null));
  assert.equal(e2?.status, 409, "MUST-EXCLUDE: an auto-submit run of a held track ran");
  assert.equal(runnerCalls.length, before);
});

await check("(j2) a trackless Stage on a project with any hold → 409, the runner never called", async () => {
  const pid = fx.newProject();
  hold(pid, "nem");
  const before = runnerCalls.length;
  const e = await refusalOf(() => repo.prepareSubmission(db, pid));
  assert.ok(e, "MUST-EXCLUDE: a trackless Stage ran over a held track");
  assert.equal(e!.status, 409);
  assert.match(e!.message, HELD_RE("nem"));
  assert.equal(runnerCalls.length, before);
});

await check("(j3) MUST PASS: an un-held, unfiled track stages", async () => {
  const pid = fx.newProject();
  const before = runnerCalls.length;
  await repo.prepareSubmission(db, pid, "nem");
  assert.equal(runnerCalls.length, before + 1, "an un-held track did not stage");
});

await check("(j4) clearing the hold restores staging; set and clear are audited with the person", async () => {
  const pid = fx.newProject();
  hold(pid, "nem");
  assert.ok(await refusalOf(() => repo.prepareSubmission(db, pid, "nem")), "fixture: the hold did not refuse");
  const cleared = holdMod.clearTrackHold(db, project(pid), "nem", { by: "Sam Clearer" });
  assert.equal(cleared.cleared.setBy, PERSON);
  const before = runnerCalls.length;
  await repo.prepareSubmission(db, pid, "nem");
  assert.equal(runnerCalls.length, before + 1, "clearing the hold did not restore staging");
  const set = db.get<{ actor_name: string; details: string }>("SELECT actor_name, details FROM audit_logs WHERE project_id = ? AND action = 'track.hold_set'", [pid])!;
  assert.equal(set.actor_name, PERSON);
  assert.match(set.details, /re-stage would duplicate/);
  const clr = db.get<{ actor_name: string; details: string }>("SELECT actor_name, details FROM audit_logs WHERE project_id = ? AND action = 'track.hold_cleared'", [pid])!;
  assert.equal(clr.actor_name, "Sam Clearer");
  assert.match(clr.details, /"heldBy":"Pat Holder"/);
});

await check("(j5) no name, a placeholder name, or no reason → refused, nothing written", () => {
  const pid = fx.newProject();
  for (const [by, reason] of [["", REASON], ["operator", REASON], ["system", REASON], [PERSON, ""]] as const) {
    assert.throws(() => holdMod.setTrackHold(db, project(pid), "nem", { reason, by }), (e: Refusal) => e.status === 400, `accepted by=${by} reason=${reason}`);
  }
  assert.throws(() => holdMod.setTrackHold(db, project(pid), "electrical", { reason: REASON, by: PERSON }), (e: Refusal) => e.status === 400, "a hold on a track the project does not file was accepted");
  assert.equal(count("SELECT COUNT(*) AS n FROM track_holds WHERE project_id = ?", [pid]), 0);
  hold(pid, "nem");
  assert.throws(() => holdMod.clearTrackHold(db, project(pid), "nem", { by: "operator" }), (e: Refusal) => e.status === 400);
  assert.equal(count("SELECT COUNT(*) AS n FROM track_holds WHERE project_id = ?", [pid]), 1, "a placeholder cleared the hold");
});

await check("(a1) Segment A, explicit held track → blocked track_held, the runner never called", async () => {
  const pid = fx.newProject();
  hold(pid, "nem");
  const before = runnerCalls.length;
  const out = await autopilot.runAutopilotSegmentA(db, pid, "nem");
  assert.equal(out.blocked, true);
  assert.deepEqual(out.blockers.map((b) => b.code), ["track_held"]);
  assert.doesNotMatch(out.message, /explicit Stage action/);
  assert.equal(runnerCalls.length, before, "Segment A staged a held track");
});

await check("(a2) Segment A, trackless, NEM held → NEM skipped (track_held) and the permit track STILL stages", async () => {
  const pid = fx.newProject();
  hold(pid, "nem");
  const before = runnerCalls.length;
  const out = await autopilot.runAutopilotSegmentA(db, pid);
  assert.equal(runnerCalls.length, before + 1, `the permit track did not stage beside the held NEM: ${out.message}`);
  assert.equal(count("SELECT COUNT(*) AS n FROM portal_runs WHERE project_id = ? AND permit_type = 'nem'", [pid]), 0, "a NEM run was recorded");
  // A skip, not a block: the run staged what it could, says what it skipped, and carries no
  // track_held blocker that would veto a later resume of the other tracks.
  assert.equal(out.blocked, false, `a held track beside a staged one read as a block: ${JSON.stringify(out.blockers)}`);
  assert.match(out.message, /Not staged \(held or filed\): The nem track is on hold/);
});

await check("(a2b) Segment A, trackless, NEM FILED by hand → NEM skipped (said), the permit track stages, not a block", async () => {
  const pid = fx.newProject();
  tracksMod.markTrackSubmitted(db, project(pid), "nem", { applicationNumber: "SYN-NEM-2201", submittedBy: PERSON });
  const before = runnerCalls.length;
  const out = await autopilot.runAutopilotSegmentA(db, pid);
  assert.equal(runnerCalls.length, before + 1, `the permit track did not stage beside the filed NEM: ${out.message}`);
  assert.equal(out.blocked, false, JSON.stringify(out.blockers));
  assert.match(out.message, /already filed as SYN-NEM-2201/);
  assert.doesNotMatch(out.message, /explicit Stage action|re-stage is intended/);
});

await check("(a3) Segment A on a FILED track → track_filed, never 'use the explicit Stage action'", async () => {
  const pid = fx.newProject();
  await repo.prepareSubmission(db, pid, "nem");
  tracksMod.markTrackSubmitted(db, project(pid), "nem", { applicationNumber: "SYN-NEM-2002", submittedBy: PERSON });
  const before = runnerCalls.length;
  const out = await autopilot.runAutopilotSegmentA(db, pid, "nem");
  assert.deepEqual(out.blockers.map((b) => b.code), ["track_filed"]);
  assert.match(out.message, /already filed as SYN-NEM-2002/);
  assert.doesNotMatch(out.message, /explicit Stage action|re-stage is intended/);
  assert.equal(runnerCalls.length, before);
});

await check("(a4) a resume never relaunches a run that ended on track_held / track_filed", () => {
  const prevAuto = process.env.AUTOPILOT_AUTO_START;
  delete process.env.AUTOPILOT_AUTO_START; // the resume is off entirely at "0"
  try {
    for (const code of ["track_held", "track_filed"]) {
      const pid = fx.newProject();
      db.run("UPDATE projects SET status = 'qc_passed' WHERE id = ?", [pid]);
      const t = new Date().toISOString();
      db.run(
        `INSERT INTO job_queue (id, job_type, payload, status, priority, project_id, result, created_at, finished_at, max_retries)
         VALUES (?, 'autopilot', ?, 'done', 6, ?, ?, ?, ?, 0)`,
        [`resume-${code}-${pid}`, JSON.stringify({ track: "nem", origin: "operator" }), pid, JSON.stringify({ blocked: true, blockers: [{ code, detail: "held" }] }), t, t],
      );
      autopilot.maybeResumeAutopilot(db, pid, "a test clearing event");
      assert.equal(count("SELECT COUNT(*) AS n FROM job_queue WHERE project_id = ? AND job_type = 'autopilot' AND status IN ('pending','running')", [pid]), 0,
        `a resume relaunched a run that ended on ${code}`);
    }
  } finally {
    if (prevAuto === undefined) delete process.env.AUTOPILOT_AUTO_START; else process.env.AUTOPILOT_AUTO_START = prevAuto;
  }
});

await check("(ap1) Approve on a staged draft whose track is held → 409, nothing approved; canApprove false in the hold's words", async () => {
  const pid = fx.newProject();
  await repo.prepareSubmission(db, pid);  // a trackless draft ('permit'), awaiting a person
  assert.equal(project(pid).status, "awaiting_human_submit", "fixture: not staged");
  assert.equal(autopilot.getAutopilotState(db, pid).canApprove, true, "fixture: the draft was not approvable before the hold");
  hold(pid, "combo");
  const state = autopilot.getAutopilotState(db, pid);
  assert.equal(state.canApprove, false, "MUST-EXCLUDE: Approve stayed enabled on a held track");
  assert.match(String(state.approveDisabledReason), /on hold/);
  const e = await refusalOf(() => autopilot.runAutopilotApproval(db, pid, { approverName: "Pat Approver" }));
  assert.equal(e?.status, 409, "MUST-EXCLUDE: a held track was approved");
  assert.match(e!.message, /on hold/);
  assert.equal(audits(pid, "autopilot.approved"), 0, "an approval was recorded on a held track");
});

await check("(b1) PART B: 'I submitted it' on combo after a TRACKLESS stage closes the 'permit' draft — Approve off, nothing awaiting", async () => {
  const pid = fx.newProject();
  await repo.prepareSubmission(db, pid);
  assert.equal(count("SELECT COUNT(*) AS n FROM portal_runs WHERE project_id = ? AND permit_type = 'permit' AND status = 'awaiting_human_submit'", [pid]), 1, "fixture: no trackless draft");
  tracksMod.markTrackSubmitted(db, project(pid), "combo", { applicationNumber: "SYN-BLD-3003", submittedBy: PERSON });
  assert.equal(count("SELECT COUNT(*) AS n FROM portal_runs WHERE project_id = ? AND status = 'awaiting_human_submit'", [pid]), 0, "the trackless draft is still awaiting a submit after the filing was recorded");
  assert.equal(count("SELECT COUNT(*) AS n FROM submissions WHERE project_id = ? AND status = 'awaiting_human_submit'", [pid]), 0, "a draft submission is still awaiting");
  assert.notEqual(project(pid).status, "awaiting_human_submit", "the project still reads 'awaiting human submit' (the page's 'submit manually')");
  const state = autopilot.getAutopilotState(db, pid);
  assert.equal(state.canApprove, false, "Approve stayed enabled on a filed track");
});

await check("(b2) a filed track's card: Stage refused and filed {confirmed, number}; the unfiled track has neither", async () => {
  const pid = fx.newProject();
  tracksMod.markTrackSubmitted(db, project(pid), "combo", { applicationNumber: "SYN-BLD-4004", submittedBy: PERSON });
  const cards = tracksMod.getSubmittalTracks(db, project(pid));
  const combo = cards.find((t) => t.type === "combo")!;
  assert.deepEqual({ confirmed: combo.filed?.confirmed, number: combo.filed?.number }, { confirmed: true, number: "SYN-BLD-4004" });
  assert.match(String(combo.stageBlocked), /already filed as SYN-BLD-4004/);
  const nem = cards.find((t) => t.type === "nem")!;
  assert.equal(nem.filed, undefined, "MUST PASS: an unfiled track reads filed");
  assert.equal(nem.stageBlocked, undefined);
  assert.equal(nem.hold, undefined);
  hold(pid, "nem");
  const heldNem = tracksMod.getSubmittalTracks(db, project(pid)).find((t) => t.type === "nem")!;
  assert.equal(heldNem.hold?.setBy, PERSON);
  assert.match(String(heldNem.stageBlocked), HELD_RE("nem"));
  // The held card's status and next action are the hold's own words, never a stage step.
  assert.equal(heldNem.statusLabel, "On hold — do not stage again");
  assert.match(heldNem.nextAction, HELD_RE("nem"));
});

process.env.PORTAL_AUTOMATION = "off"; // belt and braces for the learn door: no browser, whatever happens
await check("(l1) the learn door: a held, and a filed, NEM track → 409 before any recording row", async () => {
  const heldPid = fx.newProject();
  hold(heldPid, "nem");
  const filedPid = fx.newProject();
  tracksMod.markTrackSubmitted(db, project(filedPid), "nem", { applicationNumber: "SYN-NEM-5005", submittedBy: PERSON });
  for (const [pid, kind] of [[heldPid, "held"], [filedPid, "filed"]] as const) {
    const recipesBefore = count("SELECT COUNT(*) AS n FROM portal_recipes", []);
    const e = await refusalOf(() => autoLearn.autoLearnPortal(db, pid, { scope: "utility", portalUrl: NEM_URL, createdBy: PERSON }));
    assert.equal(e?.status, 409, `MUST-EXCLUDE: a learn ran on a ${kind} track: ${e?.message ?? "resolved"}`);
    assert.match(e!.message, kind === "held" ? /on hold/ : /already filed as SYN-NEM-5005/);
    assert.equal(count("SELECT COUNT(*) AS n FROM portal_recipes", []), recipesBefore, "a recording row was written");
    assert.equal(audits(pid, `portal.learn_refused_track_${kind}`), 1);
  }
});

await check("(l2) the learn predicate: clear for an un-held, unfiled track; an AHJ learn naming no permit asks every permit track", () => {
  const pid = fx.newProject();
  assert.equal(autoLearn.learnTrackRefusal(db, project(pid), { scope: "utility" }), null, "MUST PASS: a clean track's learn was refused");
  assert.equal(autoLearn.learnTrackRefusal(db, project(pid), { scope: "ahj" }), null);
  assert.deepEqual(autoLearn.learnTracksFor(["nem", "building", "electrical"], { scope: "ahj" }), ["building", "electrical"]);
  assert.deepEqual(autoLearn.learnTracksFor(["nem", "building", "electrical"], { scope: "ahj", permitType: "electrical" }), ["electrical"]);
  assert.deepEqual(autoLearn.learnTracksFor(["nem", "combo"], { scope: "ahj", permitType: "structural" }), ["combo"]);
  hold(pid, "combo");
  assert.equal(autoLearn.learnTrackRefusal(db, project(pid), { scope: "ahj", permitType: "electrical" })?.kind, "held");
});

await check("(c1) a correction reopen of a HELD track → 409, nothing run; a FILED track is not refused by the hold half", async () => {
  const pid = fx.newProject();
  tracksMod.markTrackSubmitted(db, project(pid), "combo", { applicationNumber: "SYN-BLD-6006", submittedBy: PERSON });
  const correctionId = repo.addManualCorrection(db, pid, "Plan review comments on the building permit: add the rafter span table.").corrections[0].id;
  let runs = 0;
  const runner = (async () => { runs++; return { ok: false, needsHuman: true, message: "stub reopen" }; }) as never;
  hold(pid, "combo");
  const e = await refusalOf(() => repo.reopenCorrectionOnPortal(db, correctionId, { runner }));
  assert.equal(e?.status, 409, `MUST-EXCLUDE: a held track was reopened: ${e?.message ?? "resolved"}`);
  assert.match(e!.message, HELD_RE("combo"));
  assert.equal(runs, 0);
  holdMod.clearTrackHold(db, project(pid), "combo", { by: PERSON });
  const after = await refusalOf(() => repo.reopenCorrectionOnPortal(db, correctionId, { runner }));
  assert.ok(!after || !/on hold|already filed/.test(after.message), `the correction path was refused on a filed track: ${after?.message}`);
});

await check("(i1) #684's information-page reading: a held track is a reason on its own side only; cleared, none", async () => {
  const infoPages = await import("../src/infoPages");
  const pid = fx.newProject();
  assert.deepEqual(tracksMod.sideFiledOnPortal(db, pid, "utility"), [], "MUST PASS: a clean project read as filed (utility)");
  assert.deepEqual(tracksMod.sideFiledOnPortal(db, pid, "ahj"), [], "MUST PASS: a clean project read as filed (ahj)");
  hold(pid, "nem");
  const nemReasons = tracksMod.sideFiledOnPortal(db, pid, "utility");
  assert.equal(nemReasons.length, 1, `a held NEM track is no reason on the utility side: ${JSON.stringify(nemReasons)}`);
  assert.match(nemReasons[0], HELD_RE("nem"));
  assert.deepEqual(tracksMod.sideFiledOnPortal(db, pid, "ahj"), [], "a NEM hold leaked onto the permit side");
  assert.ok(infoPages.infoPageFiledOnPortalReasons(db, pid, "utility", [NEM_URL]).some((x) => HELD_RE("nem").test(x)), "the information-page reading misses the hold");
  holdMod.clearTrackHold(db, project(pid), "nem", { by: PERSON });
  assert.deepEqual(tracksMod.sideFiledOnPortal(db, pid, "utility"), [], "a cleared hold still reads as a reason");
  hold(pid, "combo");
  assert.match(tracksMod.sideFiledOnPortal(db, pid, "ahj")[0] ?? "", HELD_RE("combo"));
  assert.deepEqual(tracksMod.sideFiledOnPortal(db, pid, "utility"), [], "a permit hold leaked onto the utility side");
});

// ── the routes, on a real server ─────────────────────────────────────────────────────────────
// Every project posted to is on an OPERATOR HOLD and the server runs with PORTAL_AUTOMATION=off: a
// request the route wrongly lets through enqueues a job that refuses before any browser.
const opBlock = (pid: string): string => { repo.setProjectStatusByOperator(db, pid, "blocked", "route test: never open a portal", "operator"); return pid; };
const routeHeld = fx.newProject();
hold(routeHeld, "nem");
opBlock(routeHeld);
const routeClean = opBlock(fx.newProject());
const routeHoldTarget = fx.newProject();

const dbPath = String(process.env.AUTOPILOT_DB_PATH);
const PORT = 6860 + Math.floor(Math.random() * 15);
const BASE = `http://127.0.0.1:${PORT}`;
const env: Record<string, string | undefined> = {
  ...process.env, AUTOPILOT_DB_PATH: dbPath, PORT: String(PORT), AUTOPILOT_AUTO_START: "0", SEED_TEST_INSTALLER: "false",
  MONITOR_INTERVAL_MINUTES: "0", LOG_LEVEL: "warn", ANTHROPIC_API_KEY: "", CODE_RESEARCH: "off", BACKGROUND_WORKERS: "off",
  SESSION_ENCRYPTION_KEY: process.env.SESSION_ENCRYPTION_KEY || "unit-test-key-not-a-real-secret",
  AUTH_ENABLED: "false", NO_PROXY: "*", no_proxy: "*", AUTOPILOT_TEST_SEAMS: "", PORTAL_AUTOMATION: "off", CLIENT_NOTIFICATIONS: "off",
};
delete env.PORTAL_ALLOW_FINAL_SUBMIT;
for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) delete env[k];
const server = spawn(process.execPath, [path.join(REPO, "node_modules/tsx/dist/cli.mjs"), path.join(REPO, "backend/src/server.ts")], {
  env: env as NodeJS.ProcessEnv, cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout?.on("data", (d) => { serverLog += String(d); });
server.stderr?.on("data", (d) => { serverLog += String(d); });
try {
  for (let i = 0; i < 90; i++) {
    try { if ((await fetch(`${BASE}/health`)).ok) break; } catch { /* not up yet */ }
    if (i === 89) throw new Error(`server never came up:\n${serverLog.slice(-2000)}`);
    await new Promise((res) => setTimeout(res, 1000));
  }
  const send = (method: string, p: string, body: Record<string, unknown>) => fetch(`${BASE}${p}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const read = async <T>(fn: () => T): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      try { return fn(); } catch (err) {
        const code = String((err as { code?: unknown }).code ?? "");
        if (attempt >= 40 || !code.startsWith("SQLITE_BUSY")) throw err;
        await new Promise((res) => setTimeout(res, 50));
      }
    }
  };
  const jobs = (pid: string, type: string) => read(() => count("SELECT COUNT(*) AS n FROM job_queue WHERE project_id = ? AND job_type = ?", [pid, type]));

  await check("(r1) the Stage route (per-track, with autoSubmit + a name, and trackless) answers 409 on a held track and mints/enqueues nothing", async () => {
    for (const body of [{ track: "nem", autoSubmit: true, approverName: "Pat Approver" }, {}]) {
      const res = await send("POST", `/api/projects/${routeHeld}/prepare-submission`, body);
      const text = await res.text();
      assert.equal(res.status, 409, `MUST-EXCLUDE: ${JSON.stringify(body)} → ${res.status} ${text.slice(0, 200)}`);
      assert.match(String((JSON.parse(text) as { error?: string }).error ?? ""), HELD_RE("nem"));
    }
    assert.equal(await read(() => count("SELECT COUNT(*) AS n FROM portal_run_approvals WHERE project_id = ?", [routeHeld])), 0, "an approval was minted");
    assert.equal(await jobs(routeHeld, "prepare_submission"), 0, "a staging job was enqueued");
  });

  await check("(r2) autopilot/start and auto-learn answer 409 on a held track and enqueue nothing", async () => {
    const start = await send("POST", `/api/projects/${routeHeld}/autopilot/start`, { track: "nem" });
    assert.equal(start.status, 409, `autopilot/start: ${start.status} ${(await start.text()).slice(0, 200)}`);
    assert.equal(await jobs(routeHeld, "autopilot"), 0, "an autopilot job was enqueued");
    const learn = await send("POST", `/api/projects/${routeHeld}/auto-learn`, { scope: "utility", portalUrl: NEM_URL });
    assert.equal(learn.status, 409, `auto-learn: ${learn.status} ${(await learn.text()).slice(0, 200)}`);
    assert.equal(await jobs(routeHeld, "auto_learn"), 0, "a learn job was enqueued");
  });

  await check("(r3) MUST PASS: the Stage route lets a clean track through (202)", async () => {
    const res = await send("POST", `/api/projects/${routeClean}/prepare-submission`, { track: "nem" });
    assert.equal(res.status, 202, `${res.status} ${(await res.text()).slice(0, 200)}`);
  });

  await check("(r4) the hold routes: no name / a placeholder → 400 and nothing written; a named person sets (201) and clears (200)", async () => {
    const url = `/api/projects/${routeHoldTarget}/submittal-tracks/nem/hold`;
    for (const body of [{ reason: REASON }, { reason: REASON, decidedBy: "operator" }, { decidedBy: PERSON }]) {
      const res = await send("POST", url, body);
      assert.equal(res.status, 400, `${JSON.stringify(body)} → ${res.status}`);
    }
    assert.equal(await read(() => count("SELECT COUNT(*) AS n FROM track_holds WHERE project_id = ?", [routeHoldTarget])), 0);
    const set = await send("POST", url, { reason: REASON, decidedBy: PERSON });
    assert.equal(set.status, 201, (await set.clone().text()).slice(0, 200));
    const body = await set.json() as { tracks: Array<{ type: string; hold?: { setBy: string } }> };
    assert.equal(body.tracks.find((t) => t.type === "nem")?.hold?.setBy, PERSON);
    const stage = await send("POST", `/api/projects/${routeHoldTarget}/prepare-submission`, { track: "nem" });
    assert.equal(stage.status, 409, "a Stage ran after the route set a hold");
    assert.equal((await send("DELETE", url, { decidedBy: "operator" })).status, 400, "a placeholder cleared the hold");
    const clr = await send("DELETE", url, { decidedBy: "Sam Clearer" });
    assert.equal(clr.status, 200);
    assert.equal(await read(() => count("SELECT COUNT(*) AS n FROM track_holds WHERE project_id = ?", [routeHoldTarget])), 0);
  });
} finally {
  server.kill("SIGTERM");
}

finish("track-hold-doors");
