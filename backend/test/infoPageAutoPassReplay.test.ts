// THE AUTOMATIC INFORMATION-PAGE PASS ON REPLAY — THE BACKEND HALF (#279, owner ruling 2026-11-24,
// "1 is yes"). The REAL prepareSubmission (browser stubbed through repository.setRecipeStageRunnerForTests)
// hands the replay its automatic-pass input, and the hooks write the REAL ledger:
//   - a fresh project's staging replay gets the input with NO prior-progress reason (the door is live
//     at staging time: this run's own rows are not counted against it), the recipe's portal URL as the
//     entry address, this job's own values for the proof, and never a person's verified page;
//   - `reserve` is the only writer of the ledger row (reserveInfoPageAutoPass) — one row per admission;
//   - `reportIncident` audits the incident and switches the page off FOR EVERY JOB: the next project's
//     staging replay is handed that page's switch key as switched off;
//   - a pass admitted (reserved) whose page after was never judged is an incident when the replay ends
//     (fail closed: switched off).
//
//   npx tsx backend/test/infoPageAutoPassReplay.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("info-page-auto-replay");
const { db, repo } = fx;
const IP = await import("../src/infoPages");
type Auto = import("../../portal-bot/src/adapters/recipeAdapter").ReplayInfoPageAuto;

const hex = (c: string): string => c.repeat(64).slice(0, 64);
const rec = (key: string) => ({ passId: `auto:${key}`, identitySha256: key, exactSha256: hex("e"), origin: "https://permits.portland.example", path: "/apply", controlLabel: "Next", where: "https://permits.portland.example/apply" });
const autoPassedRows = (key: string) => fx.audits("portal.info_page_auto_passed").filter((r) => JSON.parse(r.details).identitySha256 === key);
const incidentRows = (key: string) => fx.audits("portal.info_page_pass_incident").filter((r) => JSON.parse(r.details).passId === `auto:${key}`);

/** Run the real prepareSubmission with the browser replaced by `inside`, which gets the replay's input. */
const stage = async (projectId: string, inside: (auto: Auto | null) => void | Promise<void>): Promise<Auto | null> => {
  let seen: Auto | null | undefined;
  fx.stubRunner(async (_recipe, _project, _values, _docs, _files, options) => {
    seen = ((options as { infoPageAuto?: Auto | null }).infoPageAuto) ?? null;
    await inside(seen);
    return { portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null, steps: [{ ok: true, message: "staged" }] };
  });
  await repo.prepareSubmission(db, projectId);
  assert.ok(seen !== undefined, "the staging replay ran");
  return seen ?? null;
};

fx.completeRecipe();

await check("a fresh project's staging replay is handed the automatic-pass input: no prior-progress reason (the door is live at staging), the recipe's portal URL as its entry, this job's own values, every hook", async () => {
  const p = fx.newProject();
  const street = String(repo.getProjectDetail(db, p).project.projectAddress ?? "").split(",")[0].trim();
  const auto = await stage(p, () => undefined);
  assert.ok(auto, "the replay got an automatic-pass input");
  assert.deepEqual(auto!.priorProgress, [], `a fresh project must have no prior-progress reason at its own staging: ${JSON.stringify(auto!.priorProgress)}`);
  assert.deepEqual(auto!.entryUrls, [fx.FIXTURE_DOOR]);
  assert.ok(Array.isArray(auto!.switchedOff) && Array.isArray(auto!.verifiedAuthorityHosts) && auto!.priorInARow === 0 && Array.isArray(auto!.priorPassed));
  assert.ok(street.length > 3 && Object.values(auto!.proofValues).some((v) => String(v).includes(street)), `this job's own values carry its street: ${JSON.stringify(auto!.proofValues)} vs ${street}`);
  assert.equal(typeof auto!.reserve, "function");
  assert.equal(typeof auto!.reportIncident, "function");
  assert.equal(typeof auto!.judged, "function");
  // Never a person's verified page.
  for (const k of Object.keys(auto!)) assert.ok(!/infoPagePasses|entries|verifiedPages/.test(k), `no person's page in the input (${k})`);
});

await check("reserve is the ledger's ONLY writer: one admission → one portal.info_page_auto_passed row (written at the call, not before); the page judged → no incident", async () => {
  const key = hex("a");
  const p = fx.newProject();
  let rowsBefore = -1;
  let why: ReadonlyArray<string> = ["not called"];
  await stage(p, async (auto) => {
    assert.ok(auto);
    rowsBefore = autoPassedRows(key).length;
    why = await auto!.reserve(rec(key));
    auto!.judged(`auto:${key}`);
  });
  assert.equal(rowsBefore, 0, "no ledger row before the admission");
  assert.deepEqual([...why], []);
  assert.equal(autoPassedRows(key).length, 1, "one ledger row after the admission");
  assert.equal(incidentRows(key).length, 0, "a judged pass is no incident");
});

await check("reportIncident audits the incident and switches the page off FOR EVERY JOB: the next project's staging replay is handed it as switched off, and its reservation is refused", async () => {
  const key = hex("b");
  const p = fx.newProject();
  await stage(p, async (auto) => {
    assert.deepEqual([...(await auto!.reserve(rec(key)))], []);
    auto!.reportIncident({ passId: `auto:${key}`, where: rec(key).where, why: ["the page after the click reads as filed (a record number)"] });
    auto!.judged(`auto:${key}`);
  });
  assert.equal(incidentRows(key).length, 1, "the incident is audited");
  assert.ok((IP.infoPageAutoPassSwitchedOff(db) ?? []).includes(key), "the page is switched off in the ledger");
  const other = fx.newProject();
  let refused: ReadonlyArray<string> = [];
  const next = await stage(other, async (auto) => { refused = await auto!.reserve(rec(key)); });
  assert.ok(next && next.switchedOff.includes(key), `another job's replay is handed the switch-off: ${JSON.stringify(next?.switchedOff)}`);
  assert.ok(refused.some((x) => /switched off/.test(x)), `and its reservation is refused: ${JSON.stringify(refused)}`);
});

await check("FAIL CLOSED: a pass admitted (reserved) whose page after was never judged is an incident when the replay ends — switched off", async () => {
  const key = hex("c");
  const p = fx.newProject();
  await stage(p, async (auto) => { assert.deepEqual([...(await auto!.reserve(rec(key)))], []); /* the replay ends without judging the page after */ });
  assert.equal(incidentRows(key).length, 1, "the unjudged admission is an incident");
  assert.ok((IP.infoPageAutoPassSwitchedOff(db) ?? []).includes(key), "and switched off");
});

await check("…and a replay that THREW after an admission is the same incident", async () => {
  const key = hex("d");
  const p = fx.newProject();
  fx.stubRunner(async (_r, _p, _v, _d, _f, options) => {
    const auto = (options as { infoPageAuto?: Auto | null }).infoPageAuto;
    assert.deepEqual([...(await auto!.reserve(rec(key)))], []);
    throw new Error("the browser died after the click");
  });
  await repo.prepareSubmission(db, p).catch(() => null);
  assert.equal(incidentRows(key).length, 1, "the admission whose replay threw is an incident");
  assert.ok((IP.infoPageAutoPassSwitchedOff(db) ?? []).includes(key));
});

await check("#279 review — a NO-ADMISSION incident named only in the replay's RESULT (nothing reserved, the hook never called): the backend records it and switches the page off for the NEXT project", async () => {
  const key = hex("9");
  const p = fx.newProject();
  // The browser stub: the automatic slot opened, the click went, nothing was admitted (no reserve
  // call, so `reserved` stays empty) — and the hook's write never landed (not called). The result
  // names the incident on a step's data, as fillApplication's result does.
  fx.stubRunner(async () => ({
    portalName: "stub", ok: false, finalSubmitClicked: false, pauseReason: null, message: "STOPPED AT AN AUTOMATICALLY PASSED INFORMATION PAGE",
    steps: [{ ok: false, message: "stopped", data: { infoPageIncident: true, infoPageIncidents: [{ passId: `auto:${key}`, where: rec(key).where, why: ["the automatic pass opened, the click went, and nothing was admitted through the pass — what the click did is unknown"] }] } }],
  }));
  await repo.prepareSubmission(db, p).catch(() => null);
  assert.equal(autoPassedRows(key).length, 0, "nothing was reserved (no ledger row)");
  assert.equal(incidentRows(key).length, 1, "the incident named in the result is audited");
  assert.ok((IP.infoPageAutoPassSwitchedOff(db) ?? []).includes(key), "and the page is switched off in the ledger");
  const other = fx.newProject();
  const next = await stage(other, () => undefined);
  assert.ok(next && next.switchedOff.includes(key), `the next project's replay is handed the switch-off: ${JSON.stringify(next?.switchedOff)}`);
});

await check("…and an incident BOTH reported through the hook and named in the result is recorded ONCE", async () => {
  const key = hex("8");
  const p = fx.newProject();
  fx.stubRunner(async (_r, _p, _v, _d, _f, options) => {
    const auto = (options as { infoPageAuto?: Auto | null }).infoPageAuto;
    const inc = { passId: `auto:${key}`, where: rec(key).where, why: ["the click's effect is unknown"] };
    auto!.reportIncident(inc);
    return { portalName: "stub", ok: false, finalSubmitClicked: false, pauseReason: null, message: "stopped", steps: [{ ok: false, message: "stopped", data: { infoPageIncident: true, infoPageIncidents: [inc] } }] };
  });
  await repo.prepareSubmission(db, p).catch(() => null);
  assert.equal(incidentRows(key).length, 1, "one incident row, not two");
});

await check("#682 MUST-PASS: a RE-STAGE of the same project after an earlier staging replay that FAILED having passed an information page (no filing recorded) is handed NO prior-progress reason — the next run passes the page", async () => {
  const key = hex("f");
  const p = fx.newProject();
  fx.stubRunner(async (_r, _p, _v, _d, _f, options) => {
    const auto = (options as { infoPageAutoPass?: Auto | null; infoPageAuto?: Auto | null }).infoPageAuto;
    assert.deepEqual([...(await auto!.reserve(rec(key)))], []);
    auto!.judged(`auto:${key}`);
    return fx.failingStep("the form page's selector drifted");
  });
  await repo.prepareSubmission(db, p).catch(() => null);
  const again = await stage(p, () => undefined);
  assert.ok(again, "the re-stage gets an input");
  assert.deepEqual(again!.priorProgress, [], `the re-stage passes: ${JSON.stringify(again!.priorProgress)}`);
});

await check("#682 MUST-EXCLUDE: once a person records the track submitted, the Stage door refuses a re-stage (409, nothing opened) and the automatic pass's reading names the filing", async () => {
  const p = fx.newProject();
  const project = repo.getProjectDetail(db, p).project;
  const ST = await import("../src/submittalTracks");
  for (const t of ST.requiredTracks(project).filter((x) => x !== "nem")) ST.markTrackSubmitted(db, project, t, { submittedBy: "Pat Filer", permitNumber: "26-000123-RS" });
  let opened = false;
  fx.stubRunner(async () => { opened = true; return { portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null, steps: [] }; });
  await assert.rejects(() => repo.prepareSubmission(db, p), (e: { status?: number }) => e.status === 409);
  assert.equal(opened, false, "nothing opened");
  const why = IP.infoPageAutoPassPriorProgress(db, p, fx.FIXTURE_DOOR, "ahj");
  assert.ok(why.some((x) => /already filed/.test(x)), JSON.stringify(why));
});

finish("infoPageAutoPassReplay.test");
