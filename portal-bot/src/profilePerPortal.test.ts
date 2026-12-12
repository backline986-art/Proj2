// ONE BROWSER PROFILE PER PORTAL DOOR: THE WINDOW RULES ON THE NEW LAYOUT (#375). No browser: fake
// windows, temporary directories, and directories taken from the backend's one function
// (backend/src/portalProfileDir.ts), never hand-written.
//
//   P4  two tenants of one shared instance, the same login user name: separate directories now, and
//       the second run still waits on the account lease (#281) and is refused as in accountLease L2.
//   P5  liveReviewSessionUnder(<profiles>/<client>) finds a marker in a per-portal directory;
//       shouldSpareForReview spares a browser whose --user-data-dir is one (quoted and bare).
//   P6  closing is scoped. Two windows of one client open on two portals of one scope, plus another
//       project's window and a correction reopen's: mark-submitted for P closes only P's own windows
//       in the track's scope; recipe finish closes only the window on that recipe's portal; neither
//       closes a correction reopen's window.
//   E8  a stage and a correction reopen share one portal's directory: neither closes the other's
//       window — each waits, then is refused, as in P2.
//
// KILL TESTS (each turns this file red; see the PR):
//   close-for-track by subdirectory prefix (no owner check)          -> P6 fails
//   beginPortalSession without the owner check (always close prior)  -> E8 fails
//
// Run: npx tsx portal-bot/src/profilePerPortal.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AccountLeaseBusy, accountLeaseHolders, accountLeaseKey } from "./accountLease";
import { beginPortalSession, closeStagingBrowsers, endPortalSession, stagingWindowsToClose, trackOpenAdapter } from "./index";
import { hasLiveReviewSession, liveReviewSessionUnder, markReviewOpen, shouldSpareForReview } from "./reviewSession";
import { portalProfileDir } from "../../backend/src/portalProfileDir";
import { markSubmittedCloseRule, recipeFinishCloseRule } from "../../backend/src/reviewBrowserClose";

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "profile-per-portal-"));
const PROFILES = path.join(tmp, "profiles");
const CLIENT = "client-alder";
const USER = "Shared.Login@Alder.example";
// A shared instance naming its tenant in the first path segment (invented tenant codes).
const ACA_T1 = "https://aca-prod.accela.com/ALDERTWP/Default.aspx";
const ACA_T2 = "https://aca-prod.accela.com/BIRCHVLG/Default.aspx";
// Two self-hosted permit portals (synthetic hosts).
const PERMIT_A = "https://permits.cityofalder.example/apply";
const PERMIT_B = "https://permits.birchcounty.example/apply";

function fakeWindow(): { adapter: never; closed: () => boolean; personCloses: () => void } {
  let closed = false;
  const handlers: Array<() => void> = [];
  const ctx = { on: (ev: string, h: () => void) => { if (ev === "close") handlers.push(h); } };
  const adapter = { portalName: "fake", page: { context: () => ctx, on: () => {} }, close: async () => { closed = true; for (const h of handlers) h(); } };
  return { adapter: adapter as never, closed: () => closed, personCloses: () => { closed = true; for (const h of handlers) h(); } };
}
/** Leave a window open on `dir` for `owner`, the way a run does. */
async function leaveOpen(dir: string, url: string, owner: string, username?: string) {
  const win = fakeWindow();
  const rel = await beginPortalSession({ userDataDir: dir, loginUrl: url, username, owner, waitMs: 0 });
  trackOpenAdapter(dir, win.adapter, owner);
  endPortalSession(dir, rel, true);
  return win;
}

await check("P4 two tenants of one shared instance with the same user name: separate directories, and the second run still waits on the account lease and is refused", async () => {
  const d1 = portalProfileDir(PROFILES, CLIENT, "AHJ", ACA_T1);
  const d2 = portalProfileDir(PROFILES, CLIENT, "AHJ", ACA_T2);
  assert.notEqual(d1, d2, "two tenants share a profile");
  assert.equal(accountLeaseKey(undefined, USER, d1), accountLeaseKey(ACA_T1, USER), "the directory's site is the URL's");
  const win = await leaveOpen(d1, ACA_T1, "p-1|ahj:structural", USER);
  const t0 = Date.now();
  const refused = await beginPortalSession({ userDataDir: d2, loginUrl: ACA_T2, username: USER, owner: "p-2|ahj:structural", waitMs: 300 }).then(() => null, (e: unknown) => e);
  assert.ok(refused instanceof AccountLeaseBusy, "the other tenant's run with the same login was not held");
  assert.ok(Date.now() - t0 >= 250, "it waited first");
  assert.match((refused as Error).message, /waiting for the portal login to free up on accela\.com/);
  assert.match((refused as Error).message, /same login on another of this platform's portals/);
  assert.ok(!(refused as Error).message.includes("@"), "never the user name");
  win.personCloses();
  assert.equal(accountLeaseHolders(accountLeaseKey(ACA_T1, USER)), 0);
});

await check("P5 a marker in a per-portal directory is found under the client root, and that browser is spared by the reaper (quoted and bare command lines)", () => {
  const dir = portalProfileDir(PROFILES, "client-marker", "utility", "https://alderpower.interconnect.example/Account/Login");
  const tenantDir = portalProfileDir(PROFILES, "client-marker-2", "AHJ", ACA_T1);
  markReviewOpen(dir);
  markReviewOpen(tenantDir);
  assert.equal(liveReviewSessionUnder(path.join(PROFILES, "client-marker")), dir);
  assert.equal(liveReviewSessionUnder(path.join(PROFILES, "client-marker-2")), tenantDir);
  for (const d of [dir, tenantDir]) {
    assert.ok(hasLiveReviewSession(d));
    assert.ok(shouldSpareForReview(`chrome.exe --type=browser --user-data-dir="${d}" --no-first-run`), `quoted ${d}`);
    if (!/\s/.test(d)) assert.ok(shouldSpareForReview(`chrome --user-data-dir=${d} --no-first-run`), `bare ${d}`);
  }
});

await check("P6 the selection: mark-submitted closes P's own windows in the track's scope only; recipe finish only that portal's window; never a correction reopen's", () => {
  const root = path.join(PROFILES, CLIENT);
  const dA = portalProfileDir(PROFILES, CLIENT, "AHJ", PERMIT_A);
  const dB = portalProfileDir(PROFILES, CLIENT, "AHJ", PERMIT_B);
  const dU = portalProfileDir(PROFILES, CLIENT, "utility", "https://alderpower.interconnect.example/Account/Login");
  const open = [
    { dir: dA, owner: "proj-P|ahj:structural" },
    { dir: dB, owner: "proj-Q|ahj:structural" }, // another project, same scope, another portal
    { dir: dU, owner: "proj-P|utility:" },       // P, the other scope
    { dir: path.join(PROFILES, "client-other", "AHJ", path.basename(dA)), owner: "proj-P|ahj:structural" }, // another client
  ];
  const withReopen = [...open, { dir: dA, owner: "reopen:BLD-0001|ahj" }];
  const mark = markSubmittedCloseRule(PROFILES, CLIENT, "proj-P", "building");
  assert.deepEqual(stagingWindowsToClose(open, mark), [dA]);
  assert.deepEqual(stagingWindowsToClose([{ dir: dA, owner: "reopen:BLD-0001|ahj" }], mark), [], "mark-submitted closed a correction reopen's window");
  assert.deepEqual(stagingWindowsToClose(open, markSubmittedCloseRule(PROFILES, CLIENT, "proj-P", "nem")), [dU]);
  assert.deepEqual(stagingWindowsToClose(open, markSubmittedCloseRule(PROFILES, CLIENT, "proj-Z", "building")), [], "no window of that project");
  const finishB = recipeFinishCloseRule(PROFILES, CLIENT, { scopeType: "ahj", portalUrl: `${PERMIT_B}?step=2` });
  assert.deepEqual(stagingWindowsToClose(withReopen, finishB), [dB]);
  const finishA = recipeFinishCloseRule(PROFILES, CLIENT, { scopeType: "ahj", portalUrl: PERMIT_A });
  assert.deepEqual(stagingWindowsToClose([{ dir: dA, owner: "reopen:BLD-0001|ahj" }], finishA), [], "recipe finish closed a correction reopen's window");
  assert.ok(root);
});

await check("P6 the real close on fake windows: mark-submitted for P leaves Q's window on the other portal and the other scope's window open", async () => {
  const dA = portalProfileDir(PROFILES, "client-close", "AHJ", PERMIT_A);
  const dB = portalProfileDir(PROFILES, "client-close", "AHJ", PERMIT_B);
  const dU = portalProfileDir(PROFILES, "client-close", "utility", "https://alderpower.interconnect.example/Account/Login");
  const wA = await leaveOpen(dA, PERMIT_A, "proj-P|ahj:structural");
  const wB = await leaveOpen(dB, PERMIT_B, "proj-Q|ahj:structural");
  const wU = await leaveOpen(dU, "https://alderpower.interconnect.example/Account/Login", "proj-P|utility:");
  assert.equal(await closeStagingBrowsers(markSubmittedCloseRule(PROFILES, "client-close", "proj-P", "building")), 1);
  assert.equal(wA.closed(), true, "P's own window stayed open");
  assert.equal(wB.closed(), false, "another project's window on another portal was closed");
  assert.equal(wU.closed(), false, "the other scope's window was closed");
  assert.equal(await closeStagingBrowsers(recipeFinishCloseRule(PROFILES, "client-close", { scopeType: "ahj", portalUrl: PERMIT_A })), 0, "nothing left on A");
  assert.equal(await closeStagingBrowsers(recipeFinishCloseRule(PROFILES, "client-close", { scopeType: "ahj", portalUrl: PERMIT_B })), 1);
  assert.equal(wB.closed(), true);
  assert.equal(wU.closed(), false);
  wU.personCloses();
});

await check("E8 a stage and a correction reopen on one portal's directory: neither takes the other's window — each waits, then is refused", async () => {
  const dir = portalProfileDir(PROFILES, "client-e8", "AHJ", PERMIT_A);
  const stageWin = await leaveOpen(dir, PERMIT_A, "proj-P|ahj:structural");
  const reopen = await beginPortalSession({ userDataDir: dir, loginUrl: PERMIT_A, owner: "reopen:BLD-0002|ahj", waitMs: 300 }).then(() => null, (e: unknown) => e);
  assert.ok(reopen instanceof AccountLeaseBusy, "the reopen took the stage's window");
  assert.match((reopen as Error).message, /a window is still open on this portal for a person to review another filing/);
  assert.equal(stageWin.closed(), false);
  stageWin.personCloses();
  const reopenWin = await leaveOpen(dir, PERMIT_A, "reopen:BLD-0002|ahj");
  const stage = await beginPortalSession({ userDataDir: dir, loginUrl: PERMIT_A, owner: "proj-P|ahj:structural", waitMs: 300 }).then(() => null, (e: unknown) => e);
  assert.ok(stage instanceof AccountLeaseBusy, "the stage took the reopen's window");
  assert.equal(reopenWin.closed(), false);
  reopenWin.personCloses();
});

fs.rmSync(tmp, { recursive: true, force: true });
if (failures > 0) {
  console.error(`\n${failures} profile-per-portal test(s) FAILED.`);
  process.exit(1);
}
console.log("\nAll profile-per-portal tests passed.");
process.exit(0);
