// #682 (owner ruling 2026-12-07): only a FILED track locks a job out — an earlier unfinished learn of
// this project, of its other track, or a sibling's run is no reason any more. What follows is the
// history of this file's cases, each turned to that ruling.
//
// THE AUTOMATIC INFORMATION-PAGE PASS'S PRIOR PROGRESS (#279 round 3, items D and B): backend/src/
// infoPages.ts infoPageAutoPassPriorProgress on a scratch DB, written through the real write paths
// (learn starts / clean ends, a person's hold + "allow once more", a staging run through the real
// prepareSubmission with the browser stubbed).
//
//   D  "Allow once more for this project" lifts the LEARN history for a person's verified page only:
//      the automatic pass still reads it (the person path's reading is lifted, the automatic one is not).
//   B  THE SHARED SESSION: another project of the SAME client that, in the last 24 hours, ran a learn
//      that did not end clean, or a staging / replay run with no recorded filing, on the SAME portal
//      host refuses; another host, another client, a clean learn, a run older than 24 hours, and a
//      run that recorded its filing do not. Unread = refused.
//
//   npx tsx backend/test/infoPageAutoPassSession.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("info-page-auto-session");
const { db, repo } = fx;
const IP = await import("../src/infoPages");
const clients = await import("../src/clients");

const PORTAL = fx.FIXTURE_DOOR; // https://permits.portland.example/apply
const OTHER_PORTAL = "https://apply.zzfixture-other.example/start";
const auto = (projectId: string, url = PORTAL, nowMs = Date.now()): string[] => IP.infoPageAutoPassPriorProgress(db, projectId, url, "ahj", nowMs);

void clients; const _other = clients.createClient(db, { companyName: "ZZ Other Solar LLC", legalBusinessName: "ZZ Other Solar LLC", businessEmail: "ops@zz-other.test", businessPhone: "(503) 555-0199" });

await check("a fresh project with no history and no sibling activity: no reason (the automatic pass may be asked)", () => {
  const b = fx.newProject();
  assert.deepEqual(auto(b), []);
});

await check("D (#682): an earlier learn of this project that did not end clean, and a person's hold at a verified page, are no reason for the automatic pass; a FILED track of this side is, on this side only", async () => {
  const p = fx.newProject();
  IP.recordInfoPageLearnStart(db, p, "ahj", 1, PORTAL);
  IP.recordInfoPageHeldVerified(db, p, "ahj", "run-d", [{ passId: "pass-d", where: `${PORTAL}` }]);
  assert.deepEqual(auto(p), []);
  const project = repo.getProjectDetail(db, p).project;
  const ST = await import("../src/submittalTracks");
  const permitTrack = ST.requiredTracks(project).find((t) => t !== "nem")!;
  ST.markTrackSubmitted(db, project, permitTrack, { submittedBy: "Pat Filer" });
  const a = auto(p);
  assert.ok(a.length > 0 && a.every((x) => x.startsWith(IP.INFO_PAGE_FILED_PREFIX)), JSON.stringify(a));
  assert.deepEqual(IP.infoPageAutoPassPriorProgress(db, p, PORTAL, "utility"), [], "the other side is not filed");
});

await check("SIBLINGS NO LONGER COUNT (owner ruling 2026-11-24, \"Easier the better\"), NOR SINCE #682 DOES THIS PROJECT'S OWN unfinished learn or unfiled staging run", async () => {
  const a = fx.newProject();
  const b = fx.newProject();
  const S = "https://session.zzfixture.example/apply";
  IP.recordInfoPageLearnStart(db, a, "ahj", 1, S);
  assert.deepEqual(auto(b, S), []);
  fx.completeRecipe();
  const c = fx.newProject();
  fx.stubRunner(async () => ({ portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null, steps: [{ ok: true, message: "staged" }] }));
  await repo.prepareSubmission(db, c);
  assert.deepEqual(auto(c), [], "its own staged draft is not a filing");
  const d = fx.newProject();
  assert.deepEqual(auto(d), []);
  IP.recordInfoPageLearnStart(db, d, "ahj", 1, PORTAL);
  assert.deepEqual(auto(d), [], "its own unfinished learn is no reason");
});

await check("THE OTHER TRACK (#682): this project's utility learn on the same host that did not end clean is no reason for the permit side", () => {
  const p = fx.newProject();
  IP.recordInfoPageLearnStart(db, p, "utility", 1, PORTAL);
  assert.deepEqual(auto(p), []);
});

await check("UNREAD = REFUSED: an unknown project, an unreadable portal address", () => {
  assert.ok(auto("no-such-project").some((x) => /could not be read/.test(x)));
  assert.ok(IP.infoPageAutoPassPriorProgress(db, fx.newProject(), "not a url", "ahj").some((x) => /could not be read/.test(x)));
});

finish("infoPageAutoPassSession.test");
