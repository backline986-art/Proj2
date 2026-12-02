// PAID ON ANY FILED TRACK (2026-12-01 process review, "finish buttons" item 2).
//
// Paid used to be refused (409) after the fee stop: a fee paid on a filed track with no fee due
// (plan review, re-inspection) had nowhere to go. Now a FILED track takes a person's Paid any time.
// It only RECORDS the payment — automation never pays (rule 1) — and changes nothing about the
// filing. Checks:
//   - a filed track with no fee stop and no fee due: the card offers the Paid form (paidAfterFiling),
//     and Paid records an "issuance" row, the actual fee, and leaves the submission, its run and the
//     tracking target exactly as they were; no communications row;
//   MUST EXCLUDE: an unfiled track is still a 409 and its card offers no Paid form; a track with a fee
//     due keeps its own Fee due form (paidAfterFiling absent, one form per track).
//   - THE CARD (trackFeeDueHtml lifted out of dashboard.js): the folded "Record a fee we paid" form
//     shows for paidAfterFiling only.
//
// Run: npx tsx backend/test/trackPaidAfterFiling.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setupStageFixture, check, finish } from "./_stageFixture";

process.env.SESSION_ENCRYPTION_KEY = process.env.SESSION_ENCRYPTION_KEY || "track-paid-after-filing-key-not-a-secret";
process.env.CLIENT_NOTIFICATIONS = "off";
const fx = await setupStageFixture("track-paid-after-filing");
const { db, repo } = fx;
const { getSubmittalTracks, markTrackSubmitted } = await import("../src/submittalTracks");
const { markTrackPaid } = await import("../src/trackPaid");
const { getSubmissionPayment } = await import("../src/submissionFees");

type Row = Record<string, unknown>;
const project = (pid: string) => repo.getProjectDetail(db, pid).project;
const combo = (pid: string) => getSubmittalTracks(db, project(pid)).find((t) => t.type === "combo")!;
const status = (e: unknown): number | undefined => (e as { status?: number } | null)?.status;
const attempt = (fn: () => unknown): unknown => { try { fn(); return null; } catch (e) { return e; } };
const comms = (pid: string): number => Number(db.get<Row>("SELECT COUNT(*) AS n FROM communications WHERE project_id = ?", [pid])!.n);

// ── An UNFILED track ────────────────────────────────────────────────────────────────────────────
const unfiled = fx.newProject();
await check("MUST EXCLUDE: an unfiled track offers no Paid form and a Paid is a 409 with nothing written", () => {
  assert.equal(combo(unfiled).paidAfterFiling, undefined);
  const err = attempt(() => markTrackPaid(db, project(unfiled), "combo", { recordNumber: "BLD-00-1", amountPaidUsd: "10", paidBy: "Sam Payer" }));
  assert.equal(status(err), 409, String(err));
  assert.equal(Number(db.get<Row>("SELECT COUNT(*) AS n FROM track_fee_payments WHERE project_id = ?", [unfiled])!.n), 0);
});

// ── A FILED track, no fee stop, no fee due ──────────────────────────────────────────────────────
const filed = fx.newProject();
markTrackSubmitted(db, project(filed), "combo", { applicationNumber: "BLD-77-0001", submittedBy: "filing test" });
const subBefore = db.get<Row>("SELECT id, status, application_number FROM submissions WHERE project_id = ? AND permit_type = 'combo' ORDER BY created_at DESC LIMIT 1", [filed])!;
const targetsBefore = Number(db.get<Row>("SELECT COUNT(*) AS n FROM permit_check_targets WHERE project_id = ?", [filed])!.n);
const commsBefore = comms(filed);

await check("premise: the filed track has no fee stop and no fee due; the card offers Paid after filing", () => {
  const t = combo(filed);
  assert.equal(t.payment, undefined);
  assert.equal(t.feeDue, undefined);
  assert.equal(t.paidAfterFiling, true);
});
await check("PAID AFTER FILING: recorded as a fee with who and the actual fee, and the filing is untouched", () => {
  const r = markTrackPaid(db, project(filed), "combo", { recordNumber: "BLD-77-0001", amountPaidUsd: "$88.00", paidBy: "Sam Payer" });
  assert.equal(r.paid.kind, "issuance");
  assert.equal(r.paid.paidBy, "Sam Payer");
  assert.match(r.message, /a fee on the filed combo track is recorded against BLD-77-0001\. Nothing about the filing changed\./);
  const sub = db.get<Row>("SELECT id, status, application_number FROM submissions WHERE project_id = ? AND permit_type = 'combo' ORDER BY created_at DESC LIMIT 1", [filed])!;
  assert.deepEqual(sub, subBefore, "the filing is exactly as it was");
  assert.equal(Number(db.get<Row>("SELECT COUNT(*) AS n FROM permit_check_targets WHERE project_id = ?", [filed])!.n), targetsBefore);
  assert.equal(getSubmissionPayment(db, filed, "permit")?.permitFeeActualUsd, 88);
  assert.deepEqual(combo(filed).paid?.map((p) => [p.amountUsd, p.paidBy]), [[88, "Sam Payer"]]);
  assert.equal(comms(filed), commsBefore, "nothing was sent");
});

// ── A fee DUE keeps its own form ────────────────────────────────────────────────────────────────
const due = fx.newProject();
markTrackSubmitted(db, project(due), "combo", { applicationNumber: "BLD-77-0002", submittedBy: "filing test" });
const dueTarget = String(db.get<Row>("SELECT id FROM permit_check_targets WHERE project_id = ? AND application_number = 'BLD-77-0002'", [due])!.id);
await repo.recordPermitStatusCheck(db, due, { targetId: dueTarget, source: "manual", rawStatusText: "Approved pending payment. Permit is ready to issue; issuance fees are due." });
await check("MUST EXCLUDE: a track with a fee due shows the Fee due form, not a second after-filing one", () => {
  const t = combo(due);
  assert.ok(t.feeDue);
  assert.equal(t.paidAfterFiling, undefined);
});

// ── THE CARD ────────────────────────────────────────────────────────────────────────────────────
const here = path.dirname(fileURLToPath(import.meta.url));
const dashboard = fs.readFileSync(path.join(here, "..", "..", "frontend", "dashboard.js"), "utf8").replace(/\r\n/g, "\n");
const cutFn = (name: string): string => {
  const m = new RegExp(`^function ${name}\\(`, "m").exec(dashboard);
  if (!m) throw new Error(`dashboard.js: could not find ${name}`);
  let depth = 0, end = -1;
  for (let j = dashboard.indexOf("{", m.index); j < dashboard.length; j++) {
    if (dashboard[j] === "{") depth++;
    else if (dashboard[j] === "}") { depth--; if (depth === 0) { end = j + 1; break; } }
  }
  return dashboard.slice(m.index, end);
};
// eslint-disable-next-line no-new-func
const feeHtml = new Function(`${cutFn("esc")}\n${cutFn("trackPaidFormHtml")}\n${cutFn("trackFeeDueHtml")}\nreturn trackFeeDueHtml;`)() as (t: unknown) => string;
await check("CARD: a filed track (paidAfterFiling) shows one folded Paid form", () => {
  const html = feeHtml({ type: "combo", paidAfterFiling: true });
  assert.match(html, /data-track-paid-after-filing="combo"/);
  assert.equal((html.match(/data-track-paid="combo"/g) ?? []).length, 1);
});
await check("CARD MUST EXCLUDE: no flag, no form; a fee due shows its own form once, never the after-filing one", () => {
  assert.doesNotMatch(feeHtml({ type: "combo" }), /data-track-paid=/);
  const dueHtml = feeHtml({ type: "combo", feeDue: { label: "", sentence: "Pay it.", approved: true } });
  assert.doesNotMatch(dueHtml, /data-track-paid-after-filing/);
  assert.equal((dueHtml.match(/data-track-paid="combo"/g) ?? []).length, 1);
});

finish("track paid after filing");
