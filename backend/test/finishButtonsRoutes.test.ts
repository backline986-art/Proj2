// THE FINISH-BUTTON ROUTES OVER HTTP (2026-12-01 process review, "finish buttons").
//
// The function-level suites (correctionCloseByHand, trackPaidAfterFiling, askReminderByHand,
// handoffByHand, parkUntilDate) call the writers directly; the dashboard calls the routes. This runs a
// real server with sign-in off (the install's posture) and checks each route is reached (not a 403
// from the entitlement gate, not a 404 from routing) and names a person:
//   - no name, or a placeholder ("operator"), is a 400 and nothing is written;
//   - a typed name is recorded on the row;
//   - a refusal the writer owns comes back with its own status (409 / 404).
// EVERY FIXTURE IS WRITTEN BEFORE THE SERVER EXISTS (see approveAutoSubmitName.test.ts (c)).
//
// Run: npx tsx backend/test/finishButtonsRoutes.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { REPO } from "./_isolate";
import { setupStageFixture, check, finish } from "./_stageFixture";

process.env.CLIENT_NOTIFICATIONS = "off";
const fx = await setupStageFixture("finish-buttons-routes");
const { db, repo } = fx;
const { markTrackSubmitted } = await import("../src/submittalTracks");
type Row = Record<string, unknown>;

// Fixtures, before the server owns the DB.
const corrP = fx.newProject();
repo.addManualCorrection(db, corrP, "Provide the module datasheet.");
const corrId = String(db.get<Row>("SELECT id FROM corrections WHERE project_id = ?", [corrP])!.id);
const paidP = fx.newProject();
markTrackSubmitted(db, repo.getProjectDetail(db, paidP).project, "combo", { applicationNumber: "BLD-55-0001", submittedBy: "route test" });
const parkP = fx.newProject();
// Baseline: the fixture's own filing above may record a client-update draft; the routes add none.
const commsCount = () => Number(db.get<Row>("SELECT COUNT(*) AS n FROM communications WHERE project_id IN (?, ?, ?)", [corrP, paidP, parkP])!.n);
const commsBefore = commsCount();
const p2 = (n: number) => String(n).padStart(2, "0");
const d = new Date(Date.now() + 4 * 86_400_000);
const UNTIL = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

const dbPath = String(process.env.AUTOPILOT_DB_PATH);
const PORT = 5410 + Math.floor(Math.random() * 15); // never 4173 / 4270
const BASE = `http://127.0.0.1:${PORT}`;
const env: Record<string, string | undefined> = {
  ...process.env, AUTOPILOT_DB_PATH: dbPath, PORT: String(PORT), AUTOPILOT_AUTO_START: "0", SEED_TEST_INSTALLER: "false",
  MONITOR_INTERVAL_MINUTES: "0", LOG_LEVEL: "warn", ANTHROPIC_API_KEY: "", CODE_RESEARCH: "off", BACKGROUND_WORKERS: "off",
  SESSION_ENCRYPTION_KEY: process.env.SESSION_ENCRYPTION_KEY || "unit-test-key-not-a-real-secret",
  AUTH_ENABLED: "false", NO_PROXY: "*", no_proxy: "*", AUTOPILOT_TEST_SEAMS: "", CLIENT_NOTIFICATIONS: "off",
};
delete env.PORTAL_ALLOW_FINAL_SUBMIT;
delete env.SMTP_HOST;
for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) delete env[k];
const server = spawn(process.execPath, [path.join(REPO, "node_modules/tsx/dist/cli.mjs"), path.join(REPO, "backend/src/server.ts")], {
  env: env as NodeJS.ProcessEnv, cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout?.on("data", (c) => { serverLog += String(c); });
server.stderr?.on("data", (c) => { serverLog += String(c); });
try {
  for (let i = 0; i < 90; i++) {
    try { if ((await fetch(`${BASE}/health`)).ok) break; } catch { /* not up yet */ }
    if (i === 89) throw new Error(`server never came up:\n${serverLog.slice(-2000)}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  const post = async (p: string, body: Record<string, unknown>) => {
    const res = await fetch(`${BASE}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, text: await res.text() };
  };
  const read = async <T>(fn: () => T): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      try { return fn(); } catch (err) {
        if (attempt >= 40 || !String((err as { code?: unknown }).code ?? "").startsWith("SQLITE_BUSY")) throw err;
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  };

  await check("CLOSE CORRECTION: no name / a placeholder is a 400 and nothing closes; a named person closes it", async () => {
    for (const by of [undefined, "operator", " "]) {
      const r = await post(`/api/corrections/${corrId}/close-by-hand`, { reason: "handled_by_hand", ...(by !== undefined ? { by } : {}) });
      assert.equal(r.status, 400, `${String(by)}: ${r.text}`);
    }
    assert.equal(await read(() => db.get<Row>("SELECT closed_at FROM corrections WHERE id = ?", [corrId])!.closed_at), null);
    const ok = await post(`/api/corrections/${corrId}/close-by-hand`, { reason: "answered_by_reply", by: "Jo Router" });
    assert.equal(ok.status, 200, ok.text);
    const row = await read(() => db.get<Row>("SELECT closed_at, close_reason, closed_by FROM corrections WHERE id = ?", [corrId])!);
    assert.ok(row.closed_at);
    assert.deepEqual([row.close_reason, row.closed_by], ["answered_by_reply", "Jo Router"]);
  });
  await check("PAID AFTER FILING: the track route records it", async () => {
    const r = await post(`/api/projects/${paidP}/submittal-tracks/combo/paid`, { recordNumber: "BLD-55-0001", amountPaidUsd: "42.00" });
    assert.equal(r.status, 200, r.text);
    assert.equal(Number(await read(() => db.get<Row>("SELECT COUNT(*) AS n FROM track_fee_payments WHERE project_id = ?", [paidP])!.n)), 1);
  });
  await check("PARK / UNPARK: a placeholder is a 400; a named person parks and takes it off park", async () => {
    assert.equal((await post(`/api/projects/${parkP}/park`, { until: UNTIL, reason: "Homeowner travelling", by: "operator" })).status, 400);
    const r = await post(`/api/projects/${parkP}/park`, { until: UNTIL, reason: "Homeowner travelling", by: "Jo Router" });
    assert.equal(r.status, 200, r.text);
    assert.equal((JSON.parse(r.text) as { nextStep: { key: string } }).nextStep.key, "parked");
    assert.equal(await read(() => db.get<Row>("SELECT parked_by FROM projects WHERE id = ?", [parkP])!.parked_by), "Jo Router");
    const u = await post(`/api/projects/${parkP}/unpark`, { by: "Jo Router" });
    assert.equal(u.status, 200, u.text);
    assert.equal(await read(() => db.get<Row>("SELECT parked_until FROM projects WHERE id = ?", [parkP])!.parked_until), "");
  });
  await check("HANDOFF BY HAND: reached; no name is a 400; a project not handed off is the writer's 409", async () => {
    assert.equal((await post(`/api/projects/${parkP}/handoff-packet/by-hand`, {})).status, 400);
    const r = await post(`/api/projects/${parkP}/handoff-packet/by-hand`, { by: "Jo Router" });
    assert.equal(r.status, 409, r.text);
  });
  await check("REMINDER BY HAND: reached; an ask that is not this project's is the writer's 404", async () => {
    const r = await post(`/api/projects/${parkP}/client-asks/not-an-ask/reminder-by-hand`, { by: "Jo Router" });
    assert.equal(r.status, 404, r.text);
    assert.match(r.text, /No open ask/);
  });
  await check("NOTHING SENT: no communications row from any of it", async () => {
    assert.equal(await read(commsCount), commsBefore);
  });
} finally {
  server.kill("SIGTERM");
}

finish("finish-buttons-routes");
