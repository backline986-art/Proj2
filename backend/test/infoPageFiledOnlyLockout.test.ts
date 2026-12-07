// #682 — ONLY A FILED TRACK LOCKS A JOB OUT OF A PORTAL (owner ruling 2026-12-07: "We need to be able to
// click submit for another job if it wasn't finished. We should only have this issue if it's
// submitted so it doesn't do it again"; "drafts don't matter").
//
// The ONE reading (backend infoPages.infoPageFiledOnPortalReasons over submittalTracks.sideFiledOnPortal)
// is what the learn's hand-out (infoPagePriorProgress), the automatic pass of a learn and of a staging
// replay (infoPageAutoPassPriorProgress) and the admission (reserveInfoPagePassUse) all ask. Every
// history below is written through the REAL write paths: the learn-start ledger, the use ledger, the
// real prepareSubmission with the browser stubbed, the track card's markTrackSubmitted.
//
//   MUST-PASS   a project whose earlier runs on the portal stopped UNFILED (an unclean learn, a passed
//               verified page, a failed replay that passed a page automatically, a staged draft
//               awaiting a person, a run paused for a person) is NOT locked out: no reason on either
//               reading, on the learn and on the replay.
//   MUST-EXCLUDE a FILED track (a person's recorded submit, a confirmation number, automation's
//               final-submit click, a person's submit the replay saw from its review window) or a
//               HELD one (an application waiting on payment; a run cleared to click the final submit
//               that was interrupted before its outcome was written) is refused on
//               its own side, at the hand-out, the automatic pass and the card; the Stage door
//               still refuses re-staging it; an unreadable reading refuses.
//
//   npx tsx backend/test/infoPageFiledOnlyLockout.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("info-page-filed-only");
const { db, repo } = fx;
const IP = await import("../src/infoPages");
const ST = await import("../src/submittalTracks");
type Auto = import("../../portal-bot/src/adapters/recipeAdapter").ReplayInfoPageAuto;

const PORTAL = fx.FIXTURE_DOOR;
const hex = (c: string): string => c.repeat(64).slice(0, 64);
const rec = (key: string) => ({ passId: `auto:${key}`, identitySha256: key, exactSha256: hex("e"), origin: "https://permits.portland.example", path: "/apply", controlLabel: "Next", where: PORTAL });
const project = (id: string) => repo.getProjectDetail(db, id).project;
const permitTrack = (id: string) => ST.requiredTracks(project(id)).find((t) => t !== "nem")!;
/** Every reading a run of this project on this side is handed, in one place. */
const readings = (id: string, side: "ahj" | "utility") => ({
  handOut: IP.infoPagePriorProgress(db, id, PORTAL, side),
  auto: IP.infoPageAutoPassPriorProgress(db, id, PORTAL, side),
  card: IP.infoPagePriorProgressReasons(db, id, side, [PORTAL]),
});
const free = { handOut: false, auto: [] as string[], card: { hard: [] as string[], learn: [] as string[] } };

/** The automatic-pass input the REAL prepareSubmission hands its replay (the browser replaced). */
const stageAuto = async (id: string, result: (auto: Auto | null) => unknown | Promise<unknown>): Promise<Auto | null> => {
  let seen: Auto | null | undefined;
  fx.stubRunner(async (_r, _p, _v, _d, _f, options) => {
    seen = ((options as { infoPageAuto?: Auto | null }).infoPageAuto) ?? null;
    return (await result(seen)) as never;
  });
  await repo.prepareSubmission(db, id).catch(() => null);
  assert.ok(seen !== undefined, "the staging replay ran");
  return seen ?? null;
};

fx.completeRecipe();

await check("MUST-PASS (learn): an earlier learn that did not end clean and an earlier admitted pass of a verified page leave the project free on that portal — the hand-out, the automatic pass and the card", () => {
  const p = fx.newProject();
  IP.recordInfoPageLearnStart(db, p, "ahj", 1, PORTAL);
  IP.recordInfoPagePassUses(db, p, "", "ahj", [{ passId: "pass-earlier", where: PORTAL }]);
  assert.equal(fx.audits("portal.info_page_passed").filter((a) => a.project_id === p).length, 1, "the earlier use is on record");
  assert.deepEqual(readings(p, "ahj"), free);
});

await check("MUST-PASS (replay): a staging replay that passed an information page automatically and then FAILED, a re-stage that STAGED a draft for a person, and a run PAUSED for a person: each next replay is handed no reason", async () => {
  const p = fx.newProject();
  const key = hex("1");
  const first = await stageAuto(p, async (auto) => {
    assert.deepEqual([...(await auto!.reserve(rec(key)))], []);
    auto!.judged(`auto:${key}`);
    return fx.failingStep("the form page's selector drifted");
  });
  assert.deepEqual(first!.priorProgress, []);
  const second = await stageAuto(p, () => ({ portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null, steps: [{ ok: true, message: "staged" }] }));
  assert.deepEqual(second!.priorProgress, [], `after an unfiled failed replay: ${JSON.stringify(second!.priorProgress)}`);
  assert.ok(db.get("SELECT id FROM submissions WHERE project_id = ? AND status = 'awaiting_human_submit'", [p]), "a draft is staged, awaiting a person");
  assert.deepEqual(readings(p, "ahj"), free, "a staged draft is not a filing (drafts don't matter)");
  const q = fx.newProject();
  await stageAuto(q, () => ({ portalName: "stub", ok: false, finalSubmitClicked: false, pauseReason: "mfa", steps: [{ ok: false, pauseReason: "mfa", message: "A code was asked for." }] }));
  assert.ok(db.get("SELECT id FROM portal_runs WHERE project_id = ? AND status <> 'failed'", [q]), "the paused run is on record");
  assert.deepEqual(readings(q, "ahj"), free, "a paused run is not a filing");
});

await check("MUST-EXCLUDE: a person's recorded submit locks the project out on THAT side only — the hand-out, the automatic pass and the card (hard, no allowance) all refuse; the other side stays free (the admission's refusal: infoPages.test, Helm's review of #349 as #682 has it)", () => {
  const p = fx.newProject();
  IP.recordInfoPageLearnStart(db, p, "ahj", 1, PORTAL);
  ST.markTrackSubmitted(db, project(p), permitTrack(p), { submittedBy: "Pat Filer" });
  const r = readings(p, "ahj");
  assert.equal(r.handOut, true);
  assert.ok(r.auto.length > 0 && r.auto.every((x) => x.startsWith(IP.INFO_PAGE_FILED_PREFIX)) && r.auto.some((x) => /already filed/.test(x)), JSON.stringify(r.auto));
  assert.ok(r.card.hard.some((x) => /already filed/.test(x)) && r.card.learn.length === 0, JSON.stringify(r.card));
  assert.deepEqual(ST.sideFiledOnPortal(db, p, "utility"), [], "the NEM side is not filed");
  assert.deepEqual(readings(p, "utility"), free);
});

await check("MUST-EXCLUDE: a confirmation number recorded on the NEM track locks the utility side out", () => {
  const p = fx.newProject();
  ST.markTrackSubmitted(db, project(p), "nem", { submittedBy: "Pat Filer", confirmationNumber: "CONF-55120" });
  assert.equal(IP.infoPagePriorProgress(db, p, PORTAL, "utility"), true);
  assert.ok(IP.infoPageFiledOnPortalReasons(db, p, "utility", [PORTAL]).length > 0);
});

await check("MUST-EXCLUDE: automation's final-submit click on record (whatever the run row ended up saying) locks the side out", async () => {
  const p = fx.newProject();
  await stageAuto(p, () => ({ portalName: "stub", ok: false, finalSubmitClicked: true, finalSubmitClickedByAutomation: true, pauseReason: null, steps: [{ ok: false, message: "the confirmation page did not load", data: { finalSubmitClicked: true } }] }));
  assert.ok(ST.trackFilingOnRecord(db, p, permitTrack(p)), "the click is a filing on record");
  assert.equal(IP.infoPagePriorProgress(db, p, PORTAL, "ahj"), true);
  assert.ok(IP.infoPageAutoPassPriorProgress(db, p, PORTAL, "ahj").length > 0);
});

await check("MUST-EXCLUDE (held): an application waiting on payment — a fee page before any click — locks the side out, and the Stage door refuses a re-stage", async () => {
  const p = fx.newProject();
  await stageAuto(p, () => ({
    portalName: "stub", ok: false, finalSubmitClicked: false, finalSubmitClickedByAutomation: false, pauseReason: "fee_payment",
    feeStop: { read: false, totalUsd: null, lines: [], unreadReason: "The review screen prints no fee.", where: "pay_to_file", shotPath: "", pageLink: PORTAL, pageRef: "" },
    steps: [{ ok: false, pauseReason: "fee_payment", message: "The portal asks for payment to file — automation never pays.", data: { finalSubmitClicked: false } }],
  }));
  assert.ok(db.get("SELECT id FROM portal_runs WHERE project_id = ? AND status = 'awaiting_payment'", [p]), "the run waits on payment");
  assert.equal(ST.trackFilingOnRecord(db, p, permitTrack(p)), null, "not a filing on record");
  assert.ok(ST.sideFiledOnPortal(db, p, "ahj").some((x) => /waiting on payment/.test(x)), JSON.stringify(ST.sideFiledOnPortal(db, p, "ahj")));
  assert.equal(IP.infoPagePriorProgress(db, p, PORTAL, "ahj"), true);
  await assert.rejects(() => repo.prepareSubmission(db, p, permitTrack(p)), (e: { status?: number }) => e.status === 409);
});

/** A replay that ended at review with the person's click seen from the driven review window (#378). */
const reviewWindowReplay = (verdict: "filed" | "draft") => () => ({
  portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null,
  steps: [{ ok: true, message: "stub: the recipe staged the review screen and handed it to you; AUTOMATION HAS STOPPED.",
    data: { finalSubmitClicked: false, humanSubmittedInReviewWindow: verdict === "filed", humanClick: { label: "Submit Application", verdict }, humanSubmitPersonInput: true } }],
});

await check("MUST-EXCLUDE (#682 review): a person's submit the replay SAW from its review window (#378 'filed', no number read) is a filing on record — the information pages refuse on that side and the Stage door refuses a re-stage; MUST-PASS: the person's click that only made a draft leaves the project free", async () => {
  const p = fx.newProject();
  await stageAuto(p, reviewWindowReplay("filed"));
  assert.ok(db.get("SELECT id FROM portal_runs WHERE project_id = ? AND status = 'awaiting_human_submit'", [p]), "the run itself reads awaiting a person (derivePortalRunOutcome)");
  const filed = ST.trackFilingOnRecord(db, p, permitTrack(p));
  assert.equal(filed?.via, ST.HUMAN_REVIEW_WINDOW_VIA, JSON.stringify(filed));
  assert.equal(IP.infoPagePriorProgress(db, p, PORTAL, "ahj"), true);
  const auto = IP.infoPageAutoPassPriorProgress(db, p, PORTAL, "ahj");
  assert.ok(auto.some((x) => /a person submitted from the review window/.test(x)), JSON.stringify(auto));
  assert.deepEqual(readings(p, "utility"), free, "the NEM side is not filed");
  await assert.rejects(() => repo.prepareSubmission(db, p, permitTrack(p)), (e: { status?: number }) => e.status === 409);
  // The sentence's way out still works: the capture form records the person's number on the track.
  ST.markTrackSubmitted(db, project(p), permitTrack(p), { submittedBy: "Pat Filer", applicationNumber: "BLD-2026-77001" });
  const captured = ST.trackSubmittedAndTracked(db, p, permitTrack(p));
  assert.ok(captured?.via === "submitted" && captured.number === "BLD-2026-77001", JSON.stringify(captured));
  const q = fx.newProject();
  await stageAuto(q, reviewWindowReplay("draft"));
  assert.equal(ST.trackFilingOnRecord(db, q, permitTrack(q)), null, "a draft-created click is no filing");
  assert.deepEqual(readings(q, "ahj"), free);
});

/** A staging run row left 'running' by a process that died 7h ago (the row the real prepareSubmission inserts). */
const deadRun = (projectId: string, runId: string, track: string): void => {
  db.run(`INSERT INTO portal_runs (id, project_id, portal_profile_id, run_type, status, started_at, finished_at, error_message, human_action_required, screenshots_path, logs_path, result_json, pause_reason, permit_type, recipe_id, recipe_version, runner)
          VALUES (?, ?, NULL, 'prepare_submit', 'running', ?, NULL, '', 0, '', '', '{}', NULL, ?, NULL, NULL, 'gonehost|1|x')`,
    [runId, projectId, new Date(Date.now() - 7 * 3600_000).toISOString(), track]);
};

await check("MUST-EXCLUDE (#682 review): a run the submit gate CLEARED to click the final submit, whose process died before its outcome was written (recovered 'interrupted'), locks its side out — it may have filed; MUST-PASS: an interrupted run with no clearance, or a clearance for another run, leaves the project free", async () => {
  const { addAuditLog } = await import("../src/audit");
  const p = fx.newProject();
  const track = permitTrack(p);
  deadRun(p, `dead-approved-${p}`, track);
  addAuditLog(db, p, "system", "submit gate", "portal.auto_submit_allowed", { track, runId: `dead-approved-${p}`, approvedBy: "Pat Approver" });
  repo.recoverInterruptedPortalRuns(db, { projectId: p, isAlive: () => false });
  assert.ok(db.get("SELECT id FROM portal_runs WHERE id = ? AND status = 'interrupted'", [`dead-approved-${p}`]), "recovered as interrupted");
  assert.equal(IP.infoPagePriorProgress(db, p, PORTAL, "ahj"), true);
  const auto = IP.infoPageAutoPassPriorProgress(db, p, PORTAL, "ahj");
  assert.ok(auto.some((x) => /cleared to click the final submit was interrupted/.test(x)), JSON.stringify(auto));
  assert.deepEqual(readings(p, "utility"), free, "the NEM side is not touched");
  const q = fx.newProject();
  deadRun(q, `dead-plain-${q}`, permitTrack(q));
  deadRun(q, `dead-other-${q}`, permitTrack(q));
  addAuditLog(db, q, "system", "submit gate", "portal.auto_submit_allowed", { track: permitTrack(q), runId: `some-later-run-${q}`, approvedBy: "Pat Approver" });
  repo.recoverInterruptedPortalRuns(db, { projectId: q, isAlive: () => false });
  assert.equal((db.get<{ n: number }>("SELECT COUNT(*) AS n FROM portal_runs WHERE project_id = ? AND status = 'interrupted'", [q]))?.n, 2);
  assert.deepEqual(readings(q, "ahj"), free, "an interrupted run nobody cleared to submit is not a filing");
});

await check("MUST-EXCLUDE: an unreadable reading refuses (the hand-out throws for the caller's stand-in, the automatic pass names it)", () => {
  const p = fx.newProject();
  db.run("ALTER TABLE submissions RENAME TO lockout_submissions_away");
  try {
    assert.throws(() => IP.infoPagePriorProgress(db, p, PORTAL, "ahj"), /could not be read/);
    assert.ok(IP.infoPageAutoPassPriorProgress(db, p, PORTAL, "ahj").some((x) => /could not be read/.test(x)));
  } finally { db.run("ALTER TABLE lockout_submissions_away RENAME TO submissions"); }
  assert.ok(IP.infoPageAutoPassPriorProgress(db, p, "not a url", "ahj").length > 0, "an unreadable portal address refuses");
  assert.ok(IP.infoPageAutoPassPriorProgress(db, "no-such-project", PORTAL, "ahj").length > 0, "an unknown project refuses");
});

finish("infoPageFiledOnlyLockout.test");
