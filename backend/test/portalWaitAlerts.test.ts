// PORTAL WAITS SHOUT, AND STAFF SEE OPEN PORTAL WINDOWS (owner process review 2026-12-01), backend side.
// Through the REAL prepareSubmission with only the browser stubbed (_stageFixture):
//
//   A1 a replay that PARKS at a security code raises ONE staff alert AT the park — while the run is
//      still going, not when it ends — naming the job (address + link), the track, the portal's site,
//      what it waits for and "about 20 minutes". Staff channel only: never the client's address.
//   A2 the same park told again sends nothing (one per run); a CAPTCHA park says CAPTCHA, never a code
//      expiry; an archived job sends nothing.
//   A3 alerts OFF (no channel) is recorded 'off' and nothing is sent — the staff-alert config rules.
//   P1 a paused run's panel message names ITS reason: only mfa_captcha is called a security code /
//      CAPTCHA; a fee or signer pause never is (every pause used to read "MFA/CAPTCHA").
//   P2 a run parked right now reads "Waiting for a security code since HH:MM" on the panel.
//   R1 GET /api/portal-windows rows: an org sees its own job's window only; a window with no job, or
//      for a job this database does not hold, only the unscoped (superadmin) read sees.
//   R2 the dashboard strip (frontend/open-windows.js through node:vm): a failed load says it could
//      not be read (never "nothing open"); only a loaded empty list hides; a waiting run comes first;
//      everything escaped.
//
// KILL TESTS (each must turn this file red):
//   K1 repository stageOptions: drop onPersonWait                    → A1 fails.
//   K2 autopilot: put back the one "paused for MFA/CAPTCHA" message   → P1 fails.
//   K3 portalWindows.ts: drop the org check                          → R1 fails.
//   K4 open-windows.js: hide the strip on a failed load            → R2 fails.
//
// Run: npx tsx backend/test/portalWaitAlerts.test.ts
import "./_isolate"; // FIRST
import { REPO } from "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import vm from "node:vm";
import type { AddressInfo } from "node:net";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("portal-wait-alerts");
const { db, repo } = fx;
const sa = await import("../src/staffAlerts");
const autopilot = await import("../src/autopilot");
const { portalWindowsForOrg, windowWhyWords } = await import("../src/portalWindows");

const hooks: Array<{ path: string; title: string; body: string }> = [];
const hook = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => { hooks.push({ path: String(req.url), title: String(req.headers.title ?? ""), body }); res.writeHead(200); res.end("ok"); });
});
await new Promise<void>((r) => hook.listen(0, "127.0.0.1", r));
const HOOK = `http://127.0.0.1:${(hook.address() as AddressInfo).port}`;
const STAFF_KEYS = ["STAFF_ALERT_TO", "STAFF_ALERT_WEBHOOK_URL", "STAFF_ALERT_WEBHOOK_FORMAT", "SMTP_HOST"];
const setEnv = (vars: Record<string, string>) => { for (const k of STAFF_KEYS) delete process.env[k]; Object.assign(process.env, vars); };
const settle = () => new Promise((r) => setTimeout(r, 300));
type Row = { org_id: string; project_id: string; kind: string; ref: string; state: string; subject: string; body: string; recipient: string; delivery_status: string };
const waitRows = (pid: string) => db.query<Row>("SELECT * FROM staff_notifications WHERE project_id = ? AND kind = 'portal_wait' ORDER BY created_at, rowid", [pid]);
const SITE = "permitsplatform.example";

fx.completeRecipe();
setEnv({ STAFF_ALERT_WEBHOOK_URL: `${HOOK}/staff`, STAFF_ALERT_WEBHOOK_FORMAT: "text" });

let parkedPid = "";
let parkedRun = "";
await check("A1 a replay parked at a security code alerts staff AT the park, while the run is still going", async () => {
  hooks.length = 0;
  parkedPid = fx.newProject();
  let duringRun: Row[] = [];
  fx.stubRunner(async (_recipe, _project, _values, _docs, _files, options) => {
    const since = Date.now();
    options?.onPersonWait?.({ kind: "security_code", since, waitMs: 15 * 60_000, site: SITE });
    await settle();
    duringRun = waitRows(parkedPid);
    return { portalName: "stub", ok: false, finalSubmitClicked: false, pauseReason: "mfa_captcha", steps: [{ ok: false, message: "Login paused", pauseReason: "mfa_captcha" }] };
  });
  await repo.prepareSubmission(db, parkedPid, "building").catch((e) => e);
  await settle();
  parkedRun = String(fx.latestRun(parkedPid)!.id);
  assert.equal(duringRun.length, 1, "the alert is recorded before the run ends");
  const row = duringRun[0];
  assert.equal(row.ref, parkedRun, "ref = the run");
  assert.equal(row.state, "waiting:security_code");
  assert.equal(row.delivery_status, "sent");
  assert.equal(row.recipient, "webhook", "the staff channel; the webhook URL is never stored");
  const h = hooks.find((x) => x.path === "/staff" && /security code/i.test(x.title));
  assert.ok(h, JSON.stringify(hooks.map((x) => x.title)));
  assert.match(h!.title, /^Action needed now: building permit run waiting for a security code /);
  assert.match(h!.body, /Solar Way/, "the job's address");
  assert.match(h!.body, /Track: Building permit/);
  assert.match(h!.body, new RegExp(`Portal: ${SITE.replace(/\./g, "\\.")}`));
  assert.match(h!.body, /about 20 minutes/);
  assert.match(h!.body, new RegExp(`/#/project/${parkedPid}`));
  assert.match(h!.body, /never types, requests or solves it/, "rule 1 is said, not changed");
  // MUST-EXCLUDE: a client never hears it; no account / meter number rides along.
  const all = JSON.stringify(waitRows(parkedPid)) + h!.body + h!.title;
  for (const bad of ["ops@replaytrust.test", fx.FIXTURE_DOOR, "1234567890", "987654321"]) assert.ok(!all.includes(bad), `MUST-EXCLUDE ${bad}`);
});
await check("A2 the same park told again sends nothing; a CAPTCHA says CAPTCHA and no code expiry; an archived job sends nothing", async () => {
  const before = hooks.length;
  await sa.alertStaffOnPortalWait(db, { projectId: parkedPid, ref: parkedRun, track: "building", site: SITE, kind: "security_code", sinceMs: Date.now(), waitMs: 60_000 });
  assert.equal(waitRows(parkedPid).length, 1, "one per run");
  assert.equal(hooks.length, before);
  const captcha = sa.portalWaitAlertEmail({ address: "1 Made Up Way, Portland, OR", projectId: "p-x", track: "nem", site: SITE, kind: "captcha", sinceMs: Date.now(), waitMs: 60_000 });
  assert.match(captcha.subject, /waiting for a person \(CAPTCHA\)/);
  assert.doesNotMatch(captcha.body, /expires|security code/i, captcha.body);
  const both = sa.portalWaitAlertEmail({ address: "1 Made Up Way", projectId: "p-x", track: "nem", site: "", kind: "challenge", sinceMs: Date.now(), waitMs: 0 });
  assert.match(both.body, /security code or CAPTCHA/, "an unknown kind names both");
  const archived = fx.newProject();
  db.run("UPDATE projects SET archived_at = ? WHERE id = ?", [new Date().toISOString(), archived]);
  await sa.alertStaffOnPortalWait(db, { projectId: archived, ref: "run-arch", track: "nem", site: SITE, kind: "captcha", sinceMs: Date.now(), waitMs: 0 });
  assert.equal(waitRows(archived).length, 0);
});
await check("A3 alerts OFF (no channel): recorded 'off', nothing sent", async () => {
  setEnv({});
  const pid = fx.newProject();
  const before = hooks.length;
  await sa.alertStaffOnPortalWait(db, { projectId: pid, ref: "run-off", track: "nem", site: SITE, kind: "security_code", sinceMs: Date.now(), waitMs: 0 });
  const r = waitRows(pid);
  assert.equal(r.length, 1);
  assert.equal(r[0].delivery_status, "off");
  assert.equal(hooks.length, before);
  setEnv({ STAFF_ALERT_WEBHOOK_URL: `${HOOK}/staff`, STAFF_ALERT_WEBHOOK_FORMAT: "text" });
});

await check("P1 a paused run names ITS reason: only mfa_captcha is a security code / CAPTCHA", () => {
  const mfa = autopilot.pausedRunMessage({ pauseReason: "mfa_captcha", errorMessage: "Login paused", startedAt: "2026-12-01T10:42:00.000Z" });
  assert.match(mfa, /security code or CAPTCHA/);
  // Helm 12-02 item 3 (89dade7 / #409): a security-code pause can come after a draft exists.
  assert.match(mfa, /check the portal for a draft before staging this track again/);
  assert.doesNotMatch(mfa, /nothing was staged/i, "mfa_captcha is also raised after a draft exists");
  assert.match(mfa, /Open portal windows/);
  assert.doesNotMatch(mfa, /Retry/, "there is no Retry button");
  for (const [reason, own] of [["fee_payment", "Payment needed on the portal: $120.00"], ["signature_no_signer", "No signer is on file for this client"], ["stopped_before_review", ""]] as const) {
    const msg = autopilot.pausedRunMessage({ pauseReason: reason, errorMessage: own, startedAt: "2026-12-01T10:42:00.000Z" });
    assert.doesNotMatch(msg, /MFA|CAPTCHA|security code/i, `MUST-EXCLUDE (${reason}): ${msg}`);
    assert.match(msg, new RegExp(reason.replace(/_/g, " ")));
    if (own) assert.ok(msg.includes(own), msg);
  }
  // Through the panel itself: a NEM run paused at a signer, and one at a code.
  for (const [reason, must, mustNot] of [["signature_no_signer", /signature no signer/, /MFA|CAPTCHA|security code/i], ["mfa_captcha", /security code or CAPTCHA/, /Retry/]] as const) {
    const pid = fx.newProject();
    db.run(`INSERT INTO portal_runs (id, project_id, portal_profile_id, run_type, status, started_at, finished_at, error_message, human_action_required, screenshots_path, logs_path, result_json, pause_reason, permit_type, recipe_id, recipe_version, runner)
            VALUES (?, ?, NULL, 'prepare_submit', 'paused_for_human', ?, ?, 'No signer is on file for this client', 1, '', '', '{}', ?, 'nem', NULL, NULL, 'test')`,
    [`run-p1-${reason}`, pid, new Date().toISOString(), new Date().toISOString(), reason]);
    const state = autopilot.getAutopilotState(db, pid);
    assert.equal(state.phase, "paused_for_human", `${reason}: ${state.phase} ${state.message}`);
    assert.match(state.message, must, state.message);
    assert.doesNotMatch(state.message, mustNot, `MUST-EXCLUDE (${reason}): ${state.message}`);
  }
});
await check("P2 a run parked right now reads as waiting, with the time since", () => {
  const since = new Date(Date.now() - 4 * 60_000).toISOString();
  const w = { id: "w1", projectId: "p-1", track: "NEM", why: "person_wait" as const, waitKind: "security_code" as const, since, site: SITE, holdsLogin: true, runId: "r1" };
  assert.equal(autopilot.livePersonWaitFor("p-1", [w])?.id, "w1");
  assert.equal(autopilot.livePersonWaitFor("p-2", [w]), null, "MUST-EXCLUDE: another job's wait");
  assert.equal(autopilot.livePersonWaitFor("p-1", [{ ...w, why: "review" }]), null, "MUST-EXCLUDE: a review window is not a wait");
  const msg = autopilot.livePersonWaitMessage(w, Date.now());
  assert.match(msg, /^Waiting for a security code since \d\d:\d\d \(4 min\) on permitsplatform\.example\./, msg);
  assert.doesNotMatch(msg, /Signing in/);
});

await check("R1 GET /api/portal-windows rows: an org sees its own job's window only", () => {
  db.run("INSERT OR IGNORE INTO orgs (id, name, edition, created_at) VALUES ('org-other', 'Other Solar', 'full', ?)", [new Date().toISOString()]);
  const mine = fx.newProject();
  const theirs = fx.newProject();
  db.run("UPDATE projects SET org_id = 'org-other' WHERE id = ?", [theirs]);
  const defaultOrg = String(db.get<{ org_id: string }>("SELECT org_id FROM projects WHERE id = ?", [mine])!.org_id);
  const base = { track: "NEM", since: new Date().toISOString(), site: SITE, holdsLogin: true, runId: null };
  const windows = [
    { ...base, id: "a", projectId: mine, why: "review" as const },
    { ...base, id: "b", projectId: theirs, why: "person_wait" as const, waitKind: "security_code" as const },
    { ...base, id: "c", projectId: null, why: "reopen" as const },
    { ...base, id: "d", projectId: "not-in-this-db", why: "review" as const },
  ];
  const scoped = portalWindowsForOrg(db, defaultOrg, windows).windows;
  assert.deepEqual(scoped.map((w) => w.id), ["a"], JSON.stringify(scoped));
  assert.match(scoped[0].address, /Solar Way/);
  assert.equal(scoped[0].client, "Replay Trust Solar LLC");
  assert.match(scoped[0].login, /Holds Replay Trust Solar LLC's stored login on permitsplatform\.example/);
  assert.match(scoped[0].whyWords, /review page/);
  const other = portalWindowsForOrg(db, "org-other", windows).windows;
  assert.deepEqual(other.map((w) => w.id), ["b"]);
  assert.equal(other[0].waitingForPerson, true);
  assert.match(other[0].whyWords, /^Waiting for a security code/);
  assert.deepEqual(portalWindowsForOrg(db, null, windows).windows.map((w) => w.id).sort(), ["a", "b", "c", "d"], "the superadmin read sees all");
  const unleased = portalWindowsForOrg(db, defaultOrg, [{ ...windows[0], holdsLogin: false }]).windows[0];
  assert.doesNotMatch(unleased.login, /^Holds .*stored login/, "MUST-EXCLUDE: a window with no lease never claims one");
});

await check("R2 the strip: a failed load says unknown (never 'nothing open'); a loaded empty list hides; waiting first; escaped", () => {
  const src = fs.readFileSync(path.join(REPO, "frontend", "open-windows.js"), "utf8");
  const sandbox: { window: Record<string, unknown> } = { window: {} };
  vm.runInNewContext(src, sandbox, { filename: "open-windows.js" });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const PW = sandbox.window.PortalWindows as any;
  const failed = PW.renderPortalWindows(null, Date.now(), "HTTP 500");
  assert.equal(failed.hidden, false, "MUST-EXCLUDE: a failed load is never hidden");
  assert.match(failed.html, /could not be read \(HTTP 500\)/);
  assert.match(failed.html, /unknown/);
  const empty = PW.renderPortalWindows({ windows: [] }, Date.now(), "");
  assert.equal(empty.hidden, true);
  const now = Date.now();
  const html = PW.renderPortalWindows({ windows: [
    { id: "1", projectId: "p1", address: "1 <b>Made</b> Up Way", client: "Example Solar", track: "permit", whyWords: "Staged at the review page", waitingForPerson: false, since: new Date(now - 60 * 60_000).toISOString(), login: "Holds Example Solar's stored login on x.example" },
    { id: "2", projectId: "p2", address: "2 Made Up Way", client: "", track: "NEM", whyWords: "Waiting for a security code (the run resumes once it is done)", waitingForPerson: true, since: new Date(now - 3 * 60_000).toISOString(), login: "Holds the client's stored login" },
  ] }, now, "").html as string;
  assert.ok(html.indexOf("2 Made Up Way") < html.indexOf("1 &lt;b&gt;Made"), "the waiting run comes first");
  assert.ok(!html.includes("<b>Made</b>"), "escaped");
  assert.match(html, /Open portal windows: 2 · 1 waiting for a person now/);
  assert.match(html, /since \d\d:\d\d \(3 min\)/);
  assert.match(html, /data-portal-window-open="p2"/);
});

await check("R3 the run card points at the Open portal windows list, after main's draft check (Helm 12-02 item 3)", () => {
  const dash = fs.readFileSync(path.join(REPO, "frontend", "dashboard.js"), "utf8").replace(/\r\n/g, "\n");
  const m = /^function pausedRunBannerHtml\(/m.exec(dash);
  assert.ok(m, "dashboard.js has pausedRunBannerHtml");
  const end = dash.indexOf("\n}\n", m!.index) + 3;
  const sandbox: Record<string, unknown> = { esc: (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;") };
  vm.runInNewContext(`${dash.slice(m!.index, end)}\nthis.banner = pausedRunBannerHtml;`, sandbox);
  const banner = sandbox.banner as (run: Record<string, unknown>) => string;
  for (const runType of ["prepare_submit", "correction_reopen"]) {
    const html = banner({ status: "paused_for_human", pauseReason: "mfa_captcha", pauseLabel: "Security code or CAPTCHA", runType });
    assert.match(html, /Open portal windows, on the Dashboard/, `${runType}: ${html}`);
    assert.match(html, /check the portal/i, `${runType}: the draft check stays`);
    assert.doesNotMatch(html, /nothing was staged/i);
  }
});

await check("R4 the open-windows list: a window paused at a security code says a draft may exist, never 'nothing was staged' (Helm 12-02 item 3)", () => {
  const words = windowWhyWords({ why: "paused", pauseReason: "mfa_captcha" });
  assert.match(words, /security code or CAPTCHA/);
  assert.match(words, /draft may already exist/);
  assert.match(words, /check the portal before staging again/);
  assert.doesNotMatch(words, /nothing was staged/i, "mfa_captcha is also raised after a draft exists");
});

hook.close();
finish("portalWaitAlerts");
