// AN IMPLAUSIBLE OUTPUT CURRENT HOLDS APPROVE & AUTO-SUBMIT UNTIL A PERSON TICKS IT (#424).
//
// QC's inverter-output row asks about a stored output current above the 100 A bound (it may be the
// watt rating; shared/outputAmps). Like every data-gap to-do (#510 S1, #421) that question is an item
// the approval must acknowledge: an approval that did not tick it stops at review, one that ticked it
// files, and a job with a plausible per-unit current asks nothing. This pins the hold ON PURPOSE, so a
// later change cannot turn it into a dead end (nothing files) or drop it silently (a watt rating files
// as amps without a person looking).
//
//   (H0) the item: a 325 job lists "Inverter output" to acknowledge; a 1.35 A job does not
//   (H1) MUST-EXCLUDE: an approval without the tick on the 325 job stops at review, saying why
//   (H2) MUST-PASS: the same job with every item ticked is allowed
//   (H3) MUST-PASS: a plausible-amps job files on a plain approval with every OTHER item ticked, and
//        nothing about the inverter output is asked
//
// KILL TEST: drop QC's implausible-amps warning (qc.ts statusFor) → (H0) and (H1) fail.
//
// Run: npx tsx backend/test/outputAmpsApprovalHold.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("output-amps-hold");
const { db, repo } = fx;
fx.verifyDoor();
fx.completeRecipe();

const INVERTER = /inverter output/i;
// The old key on purpose: a job saved before the rename still reads through the alias.
const wattsJob = () => fx.newProject({ invOutputW: "325" } as never);
const ampsJob = () => fx.newProject({ invOutputW: "1.35" } as never);
const ackItems = (id: string) => repo.requiredAcknowledgementItems(db, repo.getProjectDetail(db, id).project, null);

async function approvedRun(projectId: string, acknowledgements: ReturnType<typeof fx.acknowledgeAll> | null) {
  const approval = repo.createRunApproval(db, { projectId, track: "permit", approver: "A. Person", approverUserId: null, acknowledgements });
  process.env.PORTAL_ALLOW_FINAL_SUBMIT = "1";
  let autoSubmit: boolean | undefined;
  fx.stubRunner(async (_r, _p, _f, _d, _files, options) => {
    autoSubmit = options?.autoSubmit;
    return { portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null, steps: [{ ok: true, message: "staged" }] };
  });
  try {
    await repo.prepareSubmission(db, projectId, undefined, true, undefined, approval.id);
  } finally {
    delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
  }
  const declined = fx.audits("portal.auto_submit_declined").filter((a) => a.project_id === projectId)
    .flatMap((a) => (JSON.parse(a.details).reasons as string[]));
  return { autoSubmit, declined };
}

await check("(H0) a 325 job lists the inverter output to acknowledge; a 1.35 A job does not", () => {
  const w = ackItems(wattsJob());
  assert.ok(w.some((i) => INVERTER.test(`${i.id} ${i.title ?? ""}`) || /inverterOutput/.test(i.id)), `no inverter-output item: ${JSON.stringify(w.map((i) => i.id))}`);
  const a = ackItems(ampsJob());
  assert.ok(!a.some((i) => INVERTER.test(`${i.id} ${i.title ?? ""}`) || /inverterOutput/.test(i.id)), `a plausible current was asked about: ${JSON.stringify(a.map((i) => i.id))}`);
});

await check("(H1) MUST-EXCLUDE: an approval that did not tick the implausible current stops at review, saying why", async () => {
  const id = wattsJob();
  const { autoSubmit, declined } = await approvedRun(id, null);
  assert.equal(autoSubmit, false, "a watt rating stored as amps was handed to the bot for a click");
  assert.ok(declined.some((r) => /does not cover this filing's open review items/.test(r) && INVERTER.test(r)), JSON.stringify(declined));
});

await check("(H2) MUST-PASS: the same job with every item ticked files (the hold is not a dead end)", async () => {
  const id = wattsJob();
  const { autoSubmit, declined } = await approvedRun(id, fx.acknowledgeAll(id, null));
  assert.equal(autoSubmit, true, `the acknowledged run was refused: ${JSON.stringify(declined)}`);
});

await check("(H3) MUST-PASS: a plausible-amps job files, and no refusal names the inverter output", async () => {
  const id = ampsJob();
  const { autoSubmit, declined } = await approvedRun(id, fx.acknowledgeAll(id, null));
  assert.equal(autoSubmit, true, `the plausible job was refused: ${JSON.stringify(declined)}`);
  assert.ok(!declined.some((r) => INVERTER.test(r)), JSON.stringify(declined));
});

finish("outputAmpsApprovalHold");
