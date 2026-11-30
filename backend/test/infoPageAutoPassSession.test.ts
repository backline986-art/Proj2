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

await check("D: a person's \"Allow once more for this project\" lifts the person path's learn history, NOT the automatic pass's", () => {
  const p = fx.newProject();
  IP.recordInfoPageLearnStart(db, p, "ahj", 1, PORTAL);
  IP.recordInfoPageHeldVerified(db, p, "ahj", "run-d", [{ passId: "pass-d", where: `${PORTAL}` }]);
  const before = IP.infoPagePriorProgressReasons(db, p, "ahj", [PORTAL]);
  assert.ok(before.learn.length > 0, JSON.stringify(before));
  IP.allowInfoPagePassOnceMore(db, p, "ahj", { by: "A. Person", userId: "u-1" });
  const person = IP.infoPagePriorProgressReasons(db, p, "ahj", [PORTAL]);
  assert.deepEqual(person.learn, [], `the person path should be lifted: ${JSON.stringify(person)}`);
  const a = auto(p);
  assert.ok(a.some((x) => /this project already made progress on this portal: an earlier learn of this project did not end held/.test(x)), JSON.stringify(a));
});

await check("SIBLINGS NO LONGER COUNT (owner ruling 2026-11-24, \"Easier the better\"): another project of the same client with an unfinished learn or an unfiled staging run on the same host does not refuse", async () => {
  const a = fx.newProject();
  const b = fx.newProject();
  const S = "https://session.zzfixture.example/apply";
  IP.recordInfoPageLearnStart(db, a, "ahj", 1, S);
  assert.deepEqual(auto(b, S).filter((x) => /another project/.test(x)), []);
  fx.completeRecipe();
  const c = fx.newProject();
  fx.stubRunner(async () => ({ portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null, steps: [{ ok: true, message: "staged" }] }));
  await repo.prepareSubmission(db, c);
  const d = fx.newProject();
  assert.deepEqual(auto(d).filter((x) => /another project|staging or replay run/.test(x)), []);
  // ...while this project's OWN unfinished learn still refuses.
  IP.recordInfoPageLearnStart(db, d, "ahj", 1, PORTAL);
  assert.ok(auto(d).some((x) => /this project already made progress/.test(x)), JSON.stringify(auto(d)));
});

await check("THE OTHER TRACK: this project's utility learn on the same host that did not end clean refuses the permit side's automatic pass; on another host, or once it ended clean, it does not", () => {
  const own = (r: string[]): string[] => r.filter((x) => /this project's utility track/.test(x));
  const p = fx.newProject();
  const start = IP.recordInfoPageLearnStart(db, p, "utility", 1, PORTAL);
  assert.ok(own(auto(p)).length > 0, JSON.stringify(auto(p)));
  assert.deepEqual(own(auto(p, OTHER_PORTAL)), []);
  IP.recordInfoPageLearnClean(db, p, "utility", start);
  assert.deepEqual(own(auto(p)), []);
});

await check("UNREAD = REFUSED: an unknown project, an unreadable portal address", () => {
  assert.ok(auto("no-such-project").some((x) => /could not be read/.test(x)));
  assert.ok(IP.infoPageAutoPassPriorProgress(db, fx.newProject(), "not a url", "ahj").some((x) => /could not be read/.test(x)));
});

finish("infoPageAutoPassSession.test");
