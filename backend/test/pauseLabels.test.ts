// HONEST LABELS ON THE STAFF SCREENS (process review 2026-12-01, staff "honest labels").
//
//   (a) A paused portal run names its OWN reason (shared/src/pauseReason.ts): a fee page, a signature,
//       a security code / CAPTCHA, or "Paused - needs a person" when the reason is unknown. Every pause
//       used to read "MFA/CAPTCHA".
//   (b) No text sends a person to a Retry / Resume button that does not exist; only a security-code /
//       CAPTCHA pause (nothing staged) points at Stage in portal, every other pause left a draft.
//   (c) "Stop staging" only where the server can stop the run: PortalRun.canStop is the cancel route's
//       own predicate (stageCancelOpen) — a running learn (no replay registered) gets no button.
//   (d) A done NEM track reads "Interconnection approved", never "PTO granted" (PTO is a separate
//       closeout milestone a person records).
//   (e) "Permit checks" / "NEM checks" (a live sweep of every filing) ask first.
//
//   MUST-PASS    the reasons above, the Stop button on a running replay, the confirm.
//   MUST-EXCLUDE "MFA" on a fee / unknown pause, "stage again" on a pause that left a draft, a Stop
//                button on a learn, "PTO" on the track label.
//
// Synthetic data only. Run: npx tsx backend/test/pauseLabels.test.ts
import "./_isolate"; // FIRST
import { REPO } from "./_isolate";
import fs from "node:fs";
import path from "node:path";
import { setupStageFixture, check, finish } from "./_stageFixture";
import assert from "node:assert/strict";

const fx = await setupStageFixture("pause-labels");
const { db, repo } = fx;
const { pauseReasonLabel, UNKNOWN_PAUSE_LABEL } = await import("../../shared/src/pauseReason");
const { decideNextStep } = await import("../src/nextStep");
const { stageCancelOpen } = await import("../src/stageCancel");
const { statusLabelFor } = await import("../src/submittalTracks");

const dashboard = fs.readFileSync(process.env.DASHBOARD_JS_PATH || path.join(REPO, "frontend", "dashboard.js"), "utf8").replace(/\r\n/g, "\n");
const liftFn = (name: string): ((...a: unknown[]) => unknown) | null => {
  const start = dashboard.search(new RegExp(`^function ${name}\\(`, "m"));
  if (start < 0) return null;
  let i = dashboard.indexOf("{", dashboard.indexOf(")", start)); let depth = 0;
  for (; i < dashboard.length; i++) { const ch = dashboard[i]; if (ch === "{") depth++; else if (ch === "}") { depth--; if (depth === 0) { i++; break; } } }
  const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  // eslint-disable-next-line no-new-func
  return new Function("esc", `${dashboard.slice(start, i)}\nreturn ${name};`)(esc) as (...a: unknown[]) => unknown;
};
const fnBody = (name: string): string => {
  const start = dashboard.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  if (start < 0) return "";
  const end = dashboard.indexOf("\n}\n", start);
  return dashboard.slice(start, end);
};

// ── (a) the labels ─────────────────────────────────────────────────────────────────────────────
await check("(a) each known pause reason has its own words; unknown / empty / absent -> Paused - needs a person", () => {
  assert.match(pauseReasonLabel("mfa_captcha"), /security code or CAPTCHA/i);
  assert.match(pauseReasonLabel("fee_payment"), /fee/i);
  assert.match(pauseReasonLabel("signature_no_signer"), /signature/i);
  assert.match(pauseReasonLabel("stopped_before_review"), /review page/i);
  for (const r of ["fee_payment", "fee_tier_undecided", "signature_no_signer", "signature_drawn", "stopped_before_review", "required_value_missing"]) {
    assert.doesNotMatch(pauseReasonLabel(r), /MFA|CAPTCHA|security code/i, `${r} must not read as a challenge`);
  }
  for (const r of [null, undefined, "", "something_new", "constructor", "toString"]) {
    assert.equal(pauseReasonLabel(r as string), UNKNOWN_PAUSE_LABEL, String(r));
  }
  assert.equal(UNKNOWN_PAUSE_LABEL, "Paused - needs a person");
});

const run = (over: Record<string, unknown>) => ({ id: "r1", status: "paused_for_human", permitType: "nem", startedAt: "2026-11-20T10:00:00.000Z", errorMessage: "", pauseReason: null, ...over });
const facts = (latestRun: Record<string, unknown>) => ({
  projectId: "p", status: "ready_to_stage", stageDetail: "", archived: false, ahj: "City of Example", utility: "Example Power",
  operatorHold: null, openCorrections: [], jobInFlight: null, reopenPause: null, qcRan: true, qcFails: [], qcReview: [], portalReadings: 0, approvedRunIds: [],
  tracks: [{ track: "nem", filed: false, filedAt: null, done: false, latestRun, onPortal: true, stagedRun: null, gapFillMissing: [], feeDue: false, paymentDue: false }],
});

await check("(a)(b) the next-step headline names the reason; no pause is told to stage again without checking for a draft", () => {
  const mfa = decideNextStep(facts(run({ pauseReason: "mfa_captcha" })) as never);
  assert.equal(mfa.key, "portal_paused");
  assert.match(mfa.headline, /security code or CAPTCHA/i);
  assert.match(mfa.headline, /check the portal for a draft before staging again/);
  assert.doesNotMatch(mfa.headline, /nothing was staged/i, "mfa_captcha is also raised after a draft exists");
  const tier = decideNextStep(facts(run({ pauseReason: "fee_tier_undecided" })) as never);
  assert.match(tier.headline, /Fee choice needs a person/);
  assert.doesNotMatch(tier.headline, /MFA|CAPTCHA|then stage again/i);
  const unknown = decideNextStep(facts(run({ pauseReason: null })) as never);
  assert.match(unknown.headline, /Paused - needs a person/);
  assert.doesNotMatch(unknown.headline, /MFA|CAPTCHA|human input/i);
});

await check("(a)(b) the autopilot panel message names the reason, never a blanket MFA/CAPTCHA", () => {
  const src = fs.readFileSync(path.join(REPO, "backend", "src", "autopilot.ts"), "utf8");
  assert.doesNotMatch(src, /Portal run paused for MFA\/CAPTCHA/);
  assert.match(src, /message: `Portal run paused: \$\{pauseReasonLabel\(pausedRun\.pauseReason\)\}/);
  const server = fs.readFileSync(path.join(REPO, "backend", "src", "server.ts"), "utf8");
  assert.doesNotMatch(server, /MFA or CAPTCHA detected\. Complete it in the browser, then resume/, "no Resume button exists");
});

await check("(a)(b) the run card: the run's own words; points at the real Stage in portal control after a draft check; no Retry", () => {
  const banner = liftFn("pausedRunBannerHtml");
  assert.ok(banner, "dashboard.js has pausedRunBannerHtml");
  const mfa = String(banner!({ status: "paused_for_human", pauseReason: "mfa_captcha", pauseLabel: "Security code or CAPTCHA", runType: "prepare_submit" }));
  assert.match(mfa, /Security code or CAPTCHA/);
  assert.match(mfa, /Check the portal for a draft before pressing Stage in portal/);
  assert.doesNotMatch(mfa, /Nothing was staged/i);
  const fee = String(banner!({ status: "paused_for_human", pauseReason: "fee_tier_undecided", pauseLabel: "Fee choice needs a person", runType: "prepare_submit" }));
  assert.match(fee, /Fee choice needs a person/);
  assert.doesNotMatch(fee, /MFA|CAPTCHA/);
  const reopen = String(banner!({ status: "paused_for_human", pauseReason: "mfa_captcha", pauseLabel: "Security code or CAPTCHA", runType: "correction_reopen" }));
  assert.match(reopen, /Reopen correction form in portal/);
  const unknown = String(banner!({ status: "paused_for_human", runType: "prepare_submit" }));
  assert.match(unknown, /Paused - needs a person/);
  assert.equal(banner!({ status: "running", runType: "prepare_submit" }), "", "a running run carries no pause banner");
  for (const b of [mfa, fee, unknown]) assert.doesNotMatch(b, /Retry|Resume/);
  assert.doesNotMatch(dashboard, /then click Retry to continue/);
});

// ── (c) Stop staging only where the server can stop it ──────────────────────────────────────────
await check("(c) a running replay this server drives carries canStop; a running learn (nothing registered) does not", async () => {
  fx.completeRecipe();
  const projectId = fx.newProject();
  let release: () => void = () => {};
  fx.stubRunner(async (_recipe, _project, _values, _docs, _files, options) => {
    const signal = (options as { abortSignal?: AbortSignal | null }).abortSignal;
    await new Promise<void>((resolve) => { release = resolve; signal?.addEventListener("abort", () => resolve(), { once: true }); });
    return fx.failingStep("stub stopped");
  });
  const staging = repo.prepareSubmission(db, projectId);
  const end = Date.now() + 5000;
  while (!(fx.latestRun(projectId)?.status === "running" && stageCancelOpen(String(fx.latestRun(projectId)!.id)))) {
    if (Date.now() > end) throw new Error("timed out waiting for the replay to register");
    await new Promise((r) => setTimeout(r, 10));
  }
  const replayId = String(fx.latestRun(projectId)!.id);
  // A learn is a prepare_submit 'running' row with no replay registered to stop (insertRunningPortalRun
  // writes the same shape; the learn path never calls openStageCancel).
  const learnId = `learn-${Math.random().toString(36).slice(2, 8)}`;
  db.run(
    `INSERT INTO portal_runs (id, project_id, portal_profile_id, run_type, status, started_at, finished_at, error_message,
       human_action_required, screenshots_path, logs_path, result_json, permit_type)
     VALUES (?, ?, NULL, 'prepare_submit', 'running', ?, NULL, '', 0, '', '', '{"actor":"AutoLearnAdapter"}', 'permit')`,
    [learnId, projectId, new Date(Date.now() - 1000).toISOString()],
  );
  const runs = repo.getProjectDetail(db, projectId).portalRuns as Array<{ id: string; canStop?: boolean }>;
  assert.equal(runs.find((r) => r.id === replayId)?.canStop, true, "the replay can be stopped");
  assert.equal(runs.find((r) => r.id === learnId)?.canStop, false, "the learn cannot");
  release();
  await staging.catch(() => undefined);
  const after = repo.getProjectDetail(db, projectId).portalRuns as Array<{ id: string; canStop?: boolean }>;
  assert.equal(after.find((r) => r.id === replayId)?.canStop, false, "a finished run cannot be stopped");
});

await check("(c) the dashboard offers Stop staging only when the server says canStop", () => {
  assert.match(dashboard, /const stopAction = run\.status === "running" && run\.runType === "prepare_submit" && run\.canStop === true/);
});

// ── (d) the NEM track's done label ────────────────────────────────────────────────────────────────
await check("(d) a done NEM track reads Interconnection approved, never PTO granted", () => {
  assert.equal(statusLabelFor("issued", "utility"), "Interconnection approved");
  assert.doesNotMatch(statusLabelFor("issued", "utility"), /PTO/);
  assert.equal(statusLabelFor("issued", "permit"), "Permit issued", "the permit label is unchanged");
});

// ── (e) the sweep asks first ──────────────────────────────────────────────────────────────────────
await check("(e) Permit checks and NEM checks confirm before the sweep starts", () => {
  for (const name of ["runPermitMonitor", "runNemMonitor"]) {
    const body = fnBody(name);
    assert.ok(body, `${name} found`);
    const ask = body.indexOf("if (!confirm(monitorSweepConfirmText(");
    const call = body.indexOf("await api(");
    assert.ok(ask >= 0 && ask < call, `${name} asks before it calls the server`);
  }
  const text = liftFn("monitorSweepConfirmText");
  assert.ok(text);
  assert.match(String(text!("Permit checks")), /every active permit filing/i);
  assert.match(String(text!("NEM checks")), /every active interconnection filing/i);
});

finish("pauseLabels");
