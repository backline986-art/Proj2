// ONE BROWSER PROFILE PER PORTAL DOOR, THROUGH THE REAL prepareSubmission (#375).
//
// Live: a permit replay for one client stopped at review and its window was left open for a person;
// a utility interconnection replay for the same client, on an unrelated portal, then waited 15
// minutes and was refused with "a window is still open on this portal". The stage keyed its browser
// profile on the client (<client>/<portal_profiles type>, "mock" in practice), and every window
// protection is keyed on that directory. Here the real prepareSubmission runs with only the browser
// stubbed (_stageFixture), and portal-bot's real session rules are driven with the directories the
// backend chose.
//
//   P1  a permit replay on portal A and a NEM replay on portal B, one client: two directories,
//       <client>/AHJ/<A> and <client>/utility/<B>; a window left open on A does not hold B (E4: never
//       "a window is still open on this portal").
//   P2  two filings of one client on the same portal + scope: one directory; another filing's open
//       window is waited for and refused, the person's window left open; a re-stage of the same
//       filing closes its own old window.
//   P7  migration: a legacy <client>/mock exists; the first stage on a portal creates its directory
//       EMPTY, leaves the legacy one byte-for-byte (live marker included), writes ONE
//       portal.profile_rekeyed row naming the host (no user name), and the run's message says it
//       signs in again once; a second stage writes no second row. A directory a correction reopen
//       already made is used as it is.
//   E1  two clients on the same portal never share a directory; every stage directory is under
//       <profiles>/<clientId>/.
//   E2  a portal_profiles row (any type, another client's) changes nothing about the directory; a NEM
//       run never lands in AHJ, a permit run never in utility.
//   E6  the mock adapter's run creates no per-portal directory and writes no rekey row.
//   PIN the profile's host is the audited host (auditPortalType's precedence).
//
// KILL TESTS (each turns this file red; see the PR):
//   stage directory back to <client>/<portalType>          -> P1, E4, P2-dir, PIN fail
//   copying the legacy directory into the new one           -> P7 fails
//
//   npx tsx backend/test/stageProfilePerPortal.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { RecipeStep } from "../../shared/src/types";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("stage-profile-per-portal");
const { db, repo, recipes } = fx;
const clients = await import("../src/clients");
const { portalProfileDir, legacyPortalProfileDir, hostOfProfileDirName } = await import("../src/portalProfileDir");
const bot = await import("../../portal-bot/src/index");
const { AccountLeaseBusy } = await import("../../portal-bot/src/accountLease");
const { hasLiveReviewSession, markReviewOpen } = await import("../../portal-bot/src/reviewSession");

const PROFILES = String(process.env.PORTAL_PROFILES_DIR);
const PERMIT_URL = fx.FIXTURE_DOOR; // https://permits.portland.example/apply
const NEM_URL = "https://alderpower.interconnect.example/Account/Login";

/** Every runner call's options, newest last. */
const seen: Array<Record<string, unknown>> = [];
fx.stubRunner(async (_recipe, _project, _values, _docs, _files, opts) => {
  seen.push((opts ?? {}) as Record<string, unknown>);
  return { portalName: "stub", ok: true, finalSubmitClicked: false, pauseReason: null,
    steps: [{ ok: true, message: "Opened stub portal." }, { ok: true, message: "Replayed.", data: { finalSubmitClicked: false } }] } as never;
});
const lastDir = (): string => String(seen[seen.length - 1]?.userDataDir ?? "");
const nemRecipe = (steps: RecipeStep[] = [...fx.fills(2), fx.REVIEW, fx.FINAL]) => {
  const r = recipes.startPortalRecording(db, { scopeType: "utility", state: "OR", utility: "PGE", portalUrl: NEM_URL, portalPlatform: "interconnect", createdBy: "test" });
  return recipes.savePortalRecipeSteps(db, r.id, steps, { status: "complete", notes: "test" });
};
const rekeyRows = (projectId?: string) => db.query<{ details: string; project_id: string | null }>(
  `SELECT details, project_id FROM audit_logs WHERE action = 'portal.profile_rekeyed'${projectId ? " AND project_id = ?" : ""} ORDER BY created_at`,
  projectId ? [projectId] : []);
const stagedLine = (projectId: string): string => String(db.get<{ current_stage: string }>("SELECT current_stage FROM projects WHERE id = ?", [projectId])?.current_stage ?? "");
const snapshot = (dir: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else out[path.relative(dir, p)] = fs.readFileSync(p).toString("base64");
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
};
/** A window left open for a person: close() and the context's close event, nothing else. */
function fakeWindow(): { adapter: never; closed: () => boolean } {
  let closed = false;
  const handlers: Array<() => void> = [];
  const ctx = { on: (ev: string, h: () => void) => { if (ev === "close") handlers.push(h); } };
  const adapter = { portalName: "fake", page: { context: () => ctx, on: () => {} }, close: async () => { closed = true; for (const h of handlers) h(); } };
  return { adapter: adapter as never, closed: () => closed };
}

fx.completeRecipe();
nemRecipe();
fx.verifyDoor();
fx.verifyDoor({ scope: "utility", utility: "PGE", portalUrl: NEM_URL });

let dirA = "";
let dirB = "";
await check("P1 one client: a permit replay on portal A and a NEM replay on portal B get two directories, <client>/AHJ/<A> and <client>/utility/<B>", async () => {
  const pA = fx.newProject();
  await repo.prepareSubmission(db, pA);
  dirA = lastDir();
  const pB = fx.newProject();
  const before = seen.length;
  await repo.prepareSubmission(db, pB, "nem" as never);
  assert.equal(seen.length, before + 1, "the NEM stage never reached the runner");
  dirB = lastDir();
  assert.equal(dirA, path.join(PROFILES, fx.client.id, "AHJ", "permits.portland.example"));
  assert.equal(dirB, path.join(PROFILES, fx.client.id, "utility", "alderpower.interconnect.example"));
  assert.notEqual(dirA, dirB);
  // From the backend's one function, not hand-written strings.
  assert.equal(dirA, portalProfileDir(PROFILES, fx.client.id, "AHJ", PERMIT_URL));
  assert.equal(dirB, portalProfileDir(PROFILES, fx.client.id, "utility", NEM_URL));
});

await check("P1/E4 a window left open on A does not hold B: B's session begins at once — no wait, no AccountLeaseBusy, never 'a window is still open on this portal'", async () => {
  assert.ok(dirA && dirB, "setup: P1 did not run");
  const win = fakeWindow();
  const relA = await bot.beginPortalSession({ userDataDir: dirA, loginUrl: PERMIT_URL, username: "permit.login@alder.example", owner: "p-a|ahj:structural", waitMs: 0 });
  bot.trackOpenAdapter(dirA, win.adapter, "p-a|ahj:structural");
  bot.endPortalSession(dirA, relA, true);
  const t0 = Date.now();
  const got = await bot.beginPortalSession({ userDataDir: dirB, loginUrl: NEM_URL, username: "nem.login@alder.example", owner: "p-b|utility:", waitMs: 2000 }).then((r) => r, (e: unknown) => e);
  assert.ok(!(got instanceof Error), `B was refused: ${got instanceof Error ? got.message : ""}`);
  assert.ok(!(got instanceof AccountLeaseBusy));
  assert.ok(Date.now() - t0 < 500, `B waited ${Date.now() - t0} ms`);
  assert.equal(win.closed(), false, "B closed the person's window on A");
  bot.endPortalSession(dirB, got as () => void, false);
  await (win.adapter as unknown as { close: () => Promise<void> }).close();
});

await check("PIN the profile's host is the host the run is audited under (auditPortalType's precedence)", () => {
  const row = db.get<{ details: string }>("SELECT details FROM audit_logs WHERE action = 'portal.staged_to_review' ORDER BY created_at DESC, rowid DESC LIMIT 1");
  assert.ok(row, "setup: no staged audit");
  const audited = String(JSON.parse(row!.details).portalType);
  assert.equal(hostOfProfileDirName(path.basename(dirB)), audited, `profile ${dirB} vs audited ${audited}`);
});

await check("P2 the same door: two filings of one client on one portal + scope share a directory; another filing's open window is waited for and refused, a re-stage of the same filing closes its own", async () => {
  const p1 = fx.newProject();
  await repo.prepareSubmission(db, p1);
  const d1 = lastDir();
  const p2 = fx.newProject();
  await repo.prepareSubmission(db, p2);
  const d2 = lastDir();
  assert.equal(d1, d2, "one portal, one scope, one client: one directory");
  const win = fakeWindow();
  const rel = await bot.beginPortalSession({ userDataDir: d1, loginUrl: PERMIT_URL, owner: `${p1}|ahj:structural`, waitMs: 0 });
  bot.trackOpenAdapter(d1, win.adapter, `${p1}|ahj:structural`);
  bot.endPortalSession(d1, rel, true);
  const t0 = Date.now();
  const other = await bot.beginPortalSession({ userDataDir: d2, loginUrl: PERMIT_URL, owner: `${p2}|ahj:structural`, waitMs: 300 }).then(() => null, (e: unknown) => e);
  assert.ok(other instanceof AccountLeaseBusy, "another filing took the person's window");
  assert.ok(Date.now() - t0 >= 250, "it waited first");
  assert.match((other as Error).message, /a window is still open on this portal for a person to review another filing/);
  assert.equal(win.closed(), false, "the person's window was left open");
  const again = await bot.beginPortalSession({ userDataDir: d1, loginUrl: PERMIT_URL, owner: `${p1}|ahj:structural`, waitMs: 300 });
  assert.equal(win.closed(), true, "a re-stage of the same filing closes its own old window");
  bot.endPortalSession(d1, again, false);
});

await check("P7 migration: new directory created empty, legacy left byte-for-byte (live marker included), ONE audit row naming the host, the run says it signs in again once; a second stage writes no second row", async () => {
  const c = clients.createClient(db, { companyName: "Migration Solar LLC", legalBusinessName: "Migration Solar LLC", ccbLicenseNumber: "240137", electricalLicenseNumber: "C1236", businessEmail: "ops@migration.test", businessPhone: "(503) 555-0144" });
  const legacy = path.join(PROFILES, c.id, "mock");
  fs.mkdirSync(path.join(legacy, "Default"), { recursive: true });
  fs.writeFileSync(path.join(legacy, "Default", "Cookies"), "legacy-session-cookie-bytes");
  fs.writeFileSync(path.join(legacy, "Local State"), "{\"legacy\":true}");
  markReviewOpen(legacy);
  const before = snapshot(legacy);
  // A fresh project of the new client that clears every gate.
  const pm = fx.newProject({ clientId: c.id } as never);
  await repo.prepareSubmission(db, pm);
  const dir = lastDir();
  assert.equal(dir, path.join(PROFILES, c.id, "AHJ", "permits.portland.example"));
  assert.ok(fs.existsSync(dir), "the new directory was not created");
  assert.deepEqual(fs.readdirSync(dir), [], "the new directory is not empty: something was copied into it");
  assert.deepEqual(snapshot(legacy), before, "the legacy directory changed");
  assert.ok(hasLiveReviewSession(legacy), "the legacy directory's live marker was cleared");
  const rows = rekeyRows(pm);
  assert.equal(rows.length, 1, `rekey rows: ${rows.length}`);
  const det = JSON.parse(rows[0].details) as Record<string, unknown>;
  assert.equal(det.host, "permits.portland.example");
  assert.ok(!JSON.stringify(det).includes("@"), "a user name in the audit row");
  assert.match(stagedLine(pm), /signs in again once/, stagedLine(pm));
  const pm2 = fx.newProject({ clientId: c.id } as never);
  await repo.prepareSubmission(db, pm2);
  assert.equal(lastDir(), dir);
  assert.equal(rekeyRows(pm2).length, 0, "a second stage on the same portal wrote a second row");
  assert.doesNotMatch(stagedLine(pm2), /signs in again once/);
});

await check("P7 a directory a correction reopen already made for the same client, scope and portal is used as it is — nothing copied, no notice", async () => {
  const c = clients.createClient(db, { companyName: "Reopen First Solar LLC", legalBusinessName: "Reopen First Solar LLC", ccbLicenseNumber: "240138", electricalLicenseNumber: "C1237", businessEmail: "ops@reopenfirst.test", businessPhone: "(503) 555-0145" });
  fs.mkdirSync(path.join(PROFILES, c.id, "mock"), { recursive: true });
  const reopenDir = portalProfileDir(PROFILES, c.id, "AHJ", PERMIT_URL);
  fs.mkdirSync(path.join(reopenDir, "Default"), { recursive: true });
  fs.writeFileSync(path.join(reopenDir, "Default", "Cookies"), "this-portal-own-session");
  const before = snapshot(reopenDir);
  const pm = fx.newProject({ clientId: c.id } as never);
  await repo.prepareSubmission(db, pm);
  assert.equal(lastDir(), reopenDir);
  assert.deepEqual(snapshot(reopenDir), before, "the portal's own session was changed");
  assert.equal(rekeyRows(pm).length, 0);
});

await check("E1 two clients on the same portal never share a directory; each is under <profiles>/<clientId>/", async () => {
  const c = clients.createClient(db, { companyName: "Other Tenant Solar LLC", legalBusinessName: "Other Tenant Solar LLC", ccbLicenseNumber: "240139", electricalLicenseNumber: "C1238", businessEmail: "ops@othertenant.test", businessPhone: "(503) 555-0146" });
  const pm = fx.newProject({ clientId: c.id } as never);
  await repo.prepareSubmission(db, pm);
  const theirs = lastDir();
  assert.notEqual(theirs, dirA);
  assert.ok(theirs.startsWith(path.join(PROFILES, c.id) + path.sep), theirs);
  assert.ok(dirA.startsWith(path.join(PROFILES, fx.client.id) + path.sep), dirA);
});

await check("E6 a run the MOCK adapter drives creates no per-portal directory and writes no rekey row", async () => {
  const c = clients.createClient(db, { companyName: "Mock Only Solar LLC", legalBusinessName: "Mock Only Solar LLC", ccbLicenseNumber: "240141", electricalLicenseNumber: "C1240", businessEmail: "ops@mockonly.test", businessPhone: "(503) 555-0148" });
  fs.mkdirSync(path.join(PROFILES, c.id, "mock"), { recursive: true });
  // No recipe for this AHJ: the fixture (MOCK_PORTAL=1, PORTAL_AUTOSEED=0) stages through the mock adapter.
  const pm = fx.newProject({ ahj: "Mockville", city: "Mockville", permitType: "structural", clientId: c.id } as never);
  const calls = seen.length;
  await repo.prepareSubmission(db, pm);
  const staged = db.get<{ details: string }>("SELECT details FROM audit_logs WHERE project_id = ? AND action = 'portal.staged_to_review' ORDER BY created_at DESC LIMIT 1", [pm]);
  assert.ok(staged, "setup: the mock stage did not stage");
  assert.equal(JSON.parse(staged!.details).adapter, "MockPortalAdapter", staged!.details);
  assert.equal(seen.length, calls, "the replay runner ran for a mock stage");
  assert.deepEqual(fs.readdirSync(path.join(PROFILES, c.id)), ["mock"], "a per-portal directory was created for a mock run");
  assert.equal(rekeyRows(pm).length, 0);
});

// THE CORRECTION REOPEN TAKES THE SAME DOOR, through the real reopenCorrectionOnPortal (runner stubbed).
// On a shared instance (an ACA host, invented tenant) its path moves from today's host-only directory:
// the run gets the backend's per-portal directory, the move is audited once and said in the message,
// and nothing is copied.
const ACA_REOPEN = "https://aca-test.accela.com/ALDERTWP/Login.aspx";
await check("REOPEN the correction reopen runs in the per-portal directory; a moved path is audited once, said in its message, nothing copied", async () => {
  const r = recipes.startPortalRecording(db, { scopeType: "ahj", state: "OR", ahj: "Aldertwp", portalUrl: ACA_REOPEN, portalPlatform: "accela", createdBy: "test", discipline: "structural" });
  recipes.savePortalRecipeSteps(db, r.id, [...fx.fills(2), fx.REVIEW] as never, { status: "complete" });
  const pid = fx.newProject({ ahj: "Aldertwp", utility: "Nowhere Power Co" });
  repo.createPermitCheckTarget(db, pid, { targetType: "permit", jurisdiction: "Aldertwp", portalName: "", portalUrl: "", permitType: "building", applicationNumber: "BLD-26-0001" } as never);
  const targetId = db.get<{ id: string }>("SELECT id FROM permit_check_targets WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", [pid])!.id;
  const oldDir = legacyPortalProfileDir(PROFILES, fx.client.id, "AHJ", ACA_REOPEN);
  fs.mkdirSync(path.join(oldDir, "Default"), { recursive: true });
  fs.writeFileSync(path.join(oldDir, "Default", "Cookies"), "host-only-session");
  const seenReopen: string[] = [];
  type ReopenRunner = NonNullable<Parameters<typeof repo.reopenCorrectionOnPortal>[2]>["runner"];
  const runner = (async (_recipe: unknown, _app: unknown, _docs: unknown, opts: { userDataDir?: string }) => {
    seenReopen.push(String(opts?.userDataDir ?? ""));
    return { ok: false, needsHuman: true, message: "stub reopen", offeredForms: [] };
  }) as unknown as ReopenRunner;
  const corr = () => repo.addManualCorrection(db, pid, "Correction: the application was returned for revision — please resubmit the corrected plan set.", "portal").corrections[0].id;
  const first = await repo.reopenCorrectionOnPortal(db, corr(), { targetId, runner }) as { message?: string };
  assert.equal(seenReopen.length, 1, `the reopen did not run: ${JSON.stringify(first).slice(0, 300)}`);
  const want = portalProfileDir(PROFILES, fx.client.id, "AHJ", ACA_REOPEN);
  assert.equal(seenReopen[0], want);
  assert.notEqual(want, oldDir, "setup: the shared-instance path was expected to move");
  assert.deepEqual(fs.readdirSync(want), [], "something was copied into the reopen's new directory");
  assert.equal(fs.readFileSync(path.join(oldDir, "Default", "Cookies"), "utf8"), "host-only-session");
  const rows = rekeyRows(pid);
  assert.equal(rows.length, 1, `rekey rows: ${rows.length}`);
  assert.equal(JSON.parse(rows[0].details).host, "aca-test.accela.com");
  assert.equal(JSON.parse(rows[0].details).door, "correction_reopen");
  assert.match(String(first.message ?? ""), /signs in again once/, String(first.message));
  await repo.reopenCorrectionOnPortal(db, corr(), { targetId, runner });
  assert.equal(seenReopen[1], want);
  assert.equal(rekeyRows(pid).length, 1, "a second reopen wrote a second row");
});

// A STAGE ON A SHARED INSTANCE through the real prepareSubmission: the tenant is part of the directory.
await check("SHARED a stage on a path-tenanted shared instance gets <client>/AHJ/<host>~<tenant>, from the one function, its host the audited host", async () => {
  const url = "https://aca-test.accela.com/BIRCHVLG/Default.aspx";
  const r = recipes.startPortalRecording(db, { scopeType: "ahj", state: "OR", ahj: "Birchvlg", utility: "PGE", portalUrl: url, portalPlatform: "accela", createdBy: "test" });
  recipes.savePortalRecipeSteps(db, r.id, [...fx.fills(4), fx.REVIEW, fx.FINAL] as never, { status: "complete", notes: "test" });
  fx.verifyDoor({ ahj: "Birchvlg", portalUrl: url });
  const pid = fx.newProject({ ahj: "Birchvlg", city: "Birchvlg" });
  const before = seen.length;
  try { await repo.prepareSubmission(db, pid); } catch (err) { throw new Error(`the stage was refused: ${err instanceof Error ? err.message.slice(0, 300) : String(err)}`); }
  assert.equal(seen.length, before + 1, "the shared-instance stage never reached the runner");
  const dir = lastDir();
  assert.equal(dir, portalProfileDir(PROFILES, fx.client.id, "AHJ", url));
  assert.ok(path.basename(dir).startsWith("aca-test.accela.com~"), dir);
  const row = db.get<{ details: string }>("SELECT details FROM audit_logs WHERE project_id = ? AND action = 'portal.staged_to_review' ORDER BY created_at DESC LIMIT 1", [pid]);
  assert.equal(hostOfProfileDirName(path.basename(dir)), String(JSON.parse(row!.details).portalType));
});

// LAST: the portal_profiles rows it writes stay (portal_runs reference them).
await check("E2 a portal_profiles row (any type, another client's) changes nothing; NEM never in AHJ, permit never in utility", async () => {
  const other = clients.createClient(db, { companyName: "Row Owner Solar LLC", legalBusinessName: "Row Owner Solar LLC", ccbLicenseNumber: "240140", electricalLicenseNumber: "C1239", businessEmail: "ops@rowowner.test", businessPhone: "(503) 555-0147" });
  const cols = db.query<{ name: string }>("PRAGMA table_info(portal_profiles)").map((r) => r.name);
  const row: Record<string, unknown> = { id: "pp-375", portal_name: "Some Portal", portal_type: "accela_oregon", created_at: new Date().toISOString() };
  if (cols.includes("client_id")) row.client_id = other.id;
  if (cols.includes("updated_at")) row.updated_at = new Date().toISOString();
  const keys = Object.keys(row).filter((k) => cols.includes(k));
  db.run(`INSERT INTO portal_profiles (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`, keys.map((k) => row[k]));
  const nemRow: Record<string, unknown> = { ...row, id: "pp-375-nem", portal_type: "powerclerk_pge" };
  db.run(`INSERT INTO portal_profiles (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`, keys.map((k) => nemRow[k]));
  await repo.prepareSubmission(db, fx.newProject());
  assert.equal(lastDir(), dirA, "a portal_profiles row moved the permit directory");
  await repo.prepareSubmission(db, fx.newProject(), "nem" as never);
  assert.equal(lastDir(), dirB, "a portal_profiles row moved the NEM directory");
  for (const o of seen) {
    const d = String(o.userDataDir ?? "");
    assert.ok(!d.includes(`${path.sep}accela_oregon`) && !d.includes(`${path.sep}powerclerk_pge`), `directory from a portal_profiles row: ${d}`);
  }
  const nemDirs = seen.filter((o) => String(o.userDataDir ?? "").includes("alderpower.interconnect.example")).map((o) => String(o.userDataDir));
  assert.ok(nemDirs.length >= 2 && nemDirs.every((d) => d.includes(`${path.sep}utility${path.sep}`)), "a NEM run outside utility");
  const permitDirs = seen.filter((o) => String(o.userDataDir ?? "").includes("permits.portland.example")).map((o) => String(o.userDataDir));
  assert.ok(permitDirs.length >= 2 && permitDirs.every((d) => d.includes(`${path.sep}AHJ${path.sep}`)), "a permit run outside AHJ");
});

finish("stage-profile-per-portal");
