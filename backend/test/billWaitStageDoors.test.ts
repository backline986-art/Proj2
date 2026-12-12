// #511 — THE BILL WAIT AT THE STAGE DOORS, ON A JOB THAT CLEARS EVERY OTHER GATE.
//
// The shared stage fixture (a Portland prescriptive job proven to clear QC, documents and the reviewer
// gate, with an AHJ recipe) with its account and meter number blanked and no bill on file, so the
// customer's bill is the ONLY thing outstanding:
//   - the gate's Next action is the bill wait (it leads when nothing else holds the job) and its words
//     claim nothing about the permit beyond what is true;
//   - a stage with NO track is still held (gateScope: a null track is held by everything) and its
//     refusal never says the permit is not held — it names the per-track stage that is not;
//   - a permit track (combo) on the same job is not refused for the bill.
// Made-up data only.
//   npx tsx backend/test/billWaitStageDoors.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("bill-wait-stage-doors-511");
const { db, repo } = fx;
fx.completeRecipe();
fx.stubRunner(async () => ({
  portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null,
  steps: [{ ok: true, message: "Opened stub portal." }, { ok: true, message: "Human review required. AUTOMATION HAS STOPPED.", data: { finalSubmitClicked: false } }],
}) as never);

const refusalOf = async (pid: string, track?: "combo" | "nem") => {
  try { await repo.prepareSubmission(db, pid, track as never); return null; }
  catch (e) { return { message: String((e as Error).message), details: ((e as { details?: Record<string, unknown> }).details ?? {}) }; }
};

await check("a  only the bill is outstanding -> the gate's Next action is the wait, scoped to the NEM application", () => {
  const pid = fx.newProject({ account: "", meter: "" });
  const gate = repo.getSubmitGateReport(db, pid);
  const blockers = gate.checks.filter((c) => c.status === "blocker").map((c) => c.id);
  // #510 S1: the wait is a staff to-do (the single-project-record check is a warning); nothing blocks
  // the gate, and the wait is still the job's Next action. The NEM Stage door refuses it (c).
  assert.deepEqual(blockers, [], `fixture: nothing should block the gate: ${JSON.stringify(blockers)}`);
  assert.match(gate.nextAction, /Waiting on the customer's utility bill/);
  assert.match(gate.nextAction, /holds the interconnection \(NEM\) application only/);
});

await check("b  a TRACKLESS stage is still held by the bill, and its refusal never says the permit is not held", async () => {
  const pid = fx.newProject({ account: "", meter: "" });
  const r = await refusalOf(pid);
  assert.ok(r, "a trackless stage went ahead while the utility's fields wait on the bill");
  assert.equal(r.details.waitingOnBill, true, JSON.stringify(r.details));
  assert.doesNotMatch(r.message, /permit side is not held|NEM\) staging is waiting/i, r.message);
  assert.match(r.message, /stage a permit track by name/i, r.message);
});

await check("c  the NEM track keeps its own words (the permit side is not held by the wait)", async () => {
  const pid = fx.newProject({ account: "", meter: "" });
  const r = await refusalOf(pid, "nem");
  assert.ok(r, "NEM staged with no account / meter");
  assert.match(r.message, /Interconnection \(NEM\) staging is waiting on the customer's utility bill/, r.message);
});

await check("d  a permit track on the same job is not refused for the bill", async () => {
  const pid = fx.newProject({ account: "", meter: "" });
  const r = await refusalOf(pid, "combo");
  assert.ok(!r || !/utility bill|account number|meter number/i.test(r.message), `combo refused for the bill: ${r?.message}`);
  assert.notEqual(r?.details.waitingOnBill, true);
});

finish("bill wait stage doors (#511)");
