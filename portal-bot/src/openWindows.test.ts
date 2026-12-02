// PORTAL WAITS SHOUT, AND STAFF SEE OPEN PORTAL WINDOWS (owner process review 2026-12-01). No browser:
// a fake left-open window, the lease, and the replay adapter's park notifier.
//
//   W1 personWaitKind reads the DETECTOR's reason: a second-factor screen is a security code, a
//      CAPTCHA frame is a CAPTCHA, and anything else (a title reading, our own "mfa_captcha" /
//      "MFA/CAPTCHA" words) names BOTH, never a reassuring guess.
//   W2 a replay's sign-in that parks says "Waiting for a security code since HH:MM" on its progress
//      line (and on every repeat of it), tells the caller once, and tells the end; the sign-in is
//      wired to the notifier (performLogin gets onPark).
//   W3 a window left open is listed (job, track, why, since, site, lease) and goes when it closes;
//      the list carries no path, user name or application number.
//   W4 a run refused because the login is busy names the job holding it (another profile's lease,
//      and this profile's open window); a holder that did not say is not invented.
//   W5 personWaitReporter: start lists the run as waiting and tells once; end takes it off.
//
// KILL TESTS (each must turn this file red):
//   K1 recipeAdapter login: drop `{ onPark: … }` from performLogin            → W2 (wiring) fails.
//   K2 recipeAdapter withProgress: drop the personWait branch                   → W2 (repeat) fails.
//   K3 accountLease: drop the `It is held by` sentence                          → W4 fails.
//   K4 index.ts trackOpenAdapter: drop noteOpenWindow                           → W3 fails.
//
// Run: npx tsx portal-bot/src/openWindows.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { personWaitKind, personWaitLine, personWaitWords } from "../../shared/src/personWait";
import { acquireAccountLease } from "./accountLease";
import { beginPortalSession, closeStagingBrowsersUnder, endPortalSession, listOpenPortalWindows, personWaitReporter, trackOpenAdapter } from "./index";
import { ownerLabel, projectFromOwner, resetOpenWindowsForTests, trackFromOwner } from "./openWindows";
import { RecipeAdapter, type RecipeProgress } from "./adapters/recipeAdapter";

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "open-windows-"));
const LOGIN = "https://tenant-a.permitsplatform.example/Account/Login";
const USER = "made.up.installer@example.test";

function fakeWindow(): { adapter: never } {
  const handlers: Array<() => void> = [];
  const ctx = { on: (ev: string, h: () => void) => { if (ev === "close") handlers.push(h); } };
  const adapter = { portalName: "fake", page: { context: () => ctx, on: () => {} }, close: async () => { for (const h of handlers) h(); } };
  return { adapter: adapter as never };
}

await check("W1 MUST-PASS: a second-factor screen is a security code; a CAPTCHA frame is a CAPTCHA", () => {
  assert.equal(personWaitKind("mfa_captcha: complete the MFA/CAPTCHA in the open browser window — a second-factor screen (\"Enter the code we sent\") with a code field"), "security_code");
  assert.equal(personWaitKind("a second-factor screen (a one-time-code field and no password field)"), "security_code");
  assert.equal(personWaitKind("mfa_captcha: complete the MFA/CAPTCHA in the open browser window — challenge iframe detected (recaptcha)"), "captcha");
  assert.equal(personWaitKind("challenge text detected on page (captcha) on the login form — solve it and sign in"), "captcha");
  assert.equal(personWaitWords("security_code"), "Waiting for a security code");
  assert.equal(personWaitWords("captcha"), "Waiting for a person (CAPTCHA)");
});
await check("W1 MUST-EXCLUDE: our own code words, a bare title reading, or nothing names BOTH kinds", () => {
  for (const r of ["mfa_captcha", "mfa_captcha: complete the MFA/CAPTCHA in the open browser window — challenge page title detected (\"Sign-in\")", "challenge text detected on page", "", null]) {
    assert.equal(personWaitKind(r as string), "challenge", String(r));
  }
  assert.equal(personWaitWords("challenge"), "Waiting for a person (security code or CAPTCHA)");
  const since = new Date(2026, 0, 5, 10, 42).getTime();
  assert.equal(personWaitLine("security_code", since, since + 3 * 60_000 + 5_000), "Waiting for a security code since 10:42 (3 min)");
});

await check("W2 the sign-in is wired to the park notifier (performLogin gets onPark)", () => {
  const src = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "adapters", "recipeAdapter.ts"), "utf8");
  assert.match(src, /performLogin\(this\.page, context\.credential, \{ onPark: \(info\) => this\.notePersonWait\(info\) \}\)/, "the replay's login must pass onPark");
  assert.doesNotMatch(src, /performLogin\(this\.page, context\.credential\)\)/, "a sign-in with no notifier parks in silence");
});

await check("W2 a parked sign-in says what it waits for, repeats it, tells once, and tells the end", async () => {
  const progress: RecipeProgress[] = [];
  const told: Array<{ kind: string; since: number; waitMs: number }> = [];
  let ended = 0;
  const prevTick = RecipeAdapter.progressTickMs;
  RecipeAdapter.progressTickMs = 20;
  try {
    const adapter = new RecipeAdapter({ id: "r1", steps: [], portalUrl: LOGIN } as never, {}, {}, {
      onProgress: (p) => progress.push(p),
      onPersonWait: (w) => told.push(w),
      onPersonWaitEnd: () => { ended++; },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (adapter as any).withProgress("login", "Signing in to the portal", async () => {
      adapter.notePersonWait({ reason: "mfa_captcha: complete the MFA/CAPTCHA in the open browser window — a second-factor screen (\"Verify it's you\") with a code field", waitMs: 15 * 60_000 });
      await new Promise((r) => setTimeout(r, 90));
    });
    adapter.endPersonWait();
    adapter.endPersonWait();
    const msgs = progress.map((p) => p.message);
    assert.equal(msgs[0], "Signing in to the portal", "before the park it is signing in");
    const after = msgs.slice(1);
    assert.ok(after.length >= 2, `the park and at least one repeat: ${JSON.stringify(msgs)}`);
    for (const m of after) {
      assert.match(m, /^Waiting for a security code since \d\d:\d\d \(/, `every line after the park: ${m}`);
      assert.doesNotMatch(m, /Signing in/, `MUST-EXCLUDE: a park never reads as signing in: ${m}`);
    }
    assert.deepEqual(told, [{ kind: "security_code", since: told[0]?.since, waitMs: 15 * 60_000 }]);
    assert.ok(Number.isFinite(told[0].since));
    assert.equal(ended, 1, "the end is told once, only when there was a wait");
  } finally {
    RecipeAdapter.progressTickMs = prevTick;
  }
});
await check("W2 MUST-EXCLUDE: a sign-in that never parks keeps its own words and tells nothing", async () => {
  const progress: string[] = [];
  let told = 0; let ended = 0;
  const prevTick = RecipeAdapter.progressTickMs;
  RecipeAdapter.progressTickMs = 20;
  try {
    const adapter = new RecipeAdapter({ id: "r2", steps: [], portalUrl: LOGIN } as never, {}, {}, {
      onProgress: (p) => progress.push(p.message), onPersonWait: () => { told++; }, onPersonWaitEnd: () => { ended++; },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (adapter as any).withProgress("login", "Signing in to the portal", () => new Promise((r) => setTimeout(r, 60)));
    adapter.endPersonWait();
    assert.ok(progress.length >= 2 && progress.every((m) => /^Signing in to the portal/.test(m)), JSON.stringify(progress));
    assert.equal(told, 0); assert.equal(ended, 0);
  } finally {
    RecipeAdapter.progressTickMs = prevTick;
  }
});

await check("W3 owner words: job + track; a correction reopen never shows its application number", () => {
  assert.equal(ownerLabel("proj-111|utility:"), "job proj-111 (NEM)");
  assert.equal(ownerLabel("proj-111|ahj:electrical"), "job proj-111 (electrical permit)");
  assert.equal(ownerLabel("proj-111|*"), "job proj-111 (a learn)");
  assert.equal(ownerLabel("reopen:APP-0000777|ahj"), "a correction reopen");
  assert.equal(projectFromOwner("reopen:APP-0000777|ahj"), null);
  assert.equal(trackFromOwner("reopen:APP-0000777|ahj"), "permit");
  assert.equal(ownerLabel(""), "", "MUST-EXCLUDE: an unnamed holder is not invented");
});

await check("W3 a window left open is listed (job, track, why, since, site, lease), carries no path or user name, and goes when it closes", async () => {
  resetOpenWindowsForTests();
  const dir = path.join(tmp, "client-1", "utility", "tenant-a.permitsplatform.example");
  const release = await beginPortalSession({ userDataDir: dir, loginUrl: LOGIN, username: USER, owner: "proj-aaa|utility:" });
  const w = fakeWindow();
  trackOpenAdapter(dir, w.adapter, "proj-aaa|utility:", "review", "run-aaa");
  endPortalSession(dir, release, true);
  try {
  const list = listOpenPortalWindows();
  assert.equal(list.length, 1, JSON.stringify(list));
  const row = list[0];
  assert.equal(row.projectId, "proj-aaa");
  assert.equal(row.track, "NEM");
  assert.equal(row.why, "review");
  assert.equal(row.runId, "run-aaa");
  assert.equal(row.site, "permitsplatform.example");
  assert.equal(row.holdsLogin, true);
  assert.ok(Number.isFinite(Date.parse(row.since)));
  const json = JSON.stringify(list);
  for (const bad of [tmp, "client-1", USER, USER.toLowerCase()]) assert.ok(!json.includes(bad), `MUST-EXCLUDE ${bad}: ${json}`);
  } finally {
    // Always closed, so its login lease never outlives this check (a later check would wait on it).
    await closeStagingBrowsersUnder(dir);
  }
  assert.equal(listOpenPortalWindows().length, 0, "closed → off the list");
});

await check("W4 a run refused on a busy login names the job holding it (another profile's lease)", async () => {
  const dirA = path.join(tmp, "client-2", "utility", "tenant-a.permitsplatform.example");
  const dirB = path.join(tmp, "client-2", "utility", "tenant-b.permitsplatform.example");
  const release = await beginPortalSession({ userDataDir: dirA, loginUrl: LOGIN, username: USER, owner: "proj-bbb|utility:", waitMs: 1000 });
  try {
    const err = await beginPortalSession({ userDataDir: dirB, loginUrl: "https://tenant-b.permitsplatform.example/Account/Login", username: USER, owner: "proj-ccc|utility:", waitMs: 30 }).then(() => null, (e) => e as Error);
    assert.ok(err, "refused");
    assert.match(err!.message, /waiting for the portal login to free up on permitsplatform\.example/, "the vocabulary runAbort keys on is kept");
    assert.match(err!.message, /It is held by job proj-bbb \(NEM\)\./, err!.message);
    assert.ok(!err!.message.includes(USER) && !err!.message.includes(USER.toLowerCase()), "never the user name");
  } finally { release(); }
});
await check("W4 MUST-EXCLUDE: a holder that did not say who it is is not named", async () => {
  const key = "permitsplatform.example\u0000someone";
  const release = await acquireAccountLease(key, path.join(tmp, "p1"), 0, "permitsplatform.example");
  try {
    const err = await acquireAccountLease(key, path.join(tmp, "p2"), 20, "permitsplatform.example").then(() => null, (e) => e as Error);
    assert.ok(err);
    assert.doesNotMatch(err!.message, /held by/, err!.message);
  } finally { release(); }
});
await check("W4 the same profile's open window for another filing: the refusal names that job", async () => {
  resetOpenWindowsForTests();
  const dir = path.join(tmp, "client-3", "AHJ", "permits.city.example");
  const release = await beginPortalSession({ userDataDir: dir, owner: "proj-ddd|ahj:building" });
  const w = fakeWindow();
  trackOpenAdapter(dir, w.adapter, "proj-ddd|ahj:building", "review", null);
  endPortalSession(dir, release, true);
  const err = await beginPortalSession({ userDataDir: dir, owner: "proj-eee|ahj:building", waitMs: 30 }).then(() => null, (e) => e as Error);
  assert.ok(err, "refused");
  assert.match(err!.message, /review another filing in \(job proj-ddd \(building permit\)\)/, err!.message);
  await closeStagingBrowsersUnder(dir);
});

await check("W5 personWaitReporter: start lists the run as waiting and tells once; end takes it off", () => {
  resetOpenWindowsForTests();
  const told: unknown[] = [];
  const r = personWaitReporter("wait:run-fff", { projectId: "proj-fff", track: "NEM", site: "permitsplatform.example", holdsLogin: true, runId: "run-fff" }, (w) => told.push(w));
  r.start({ kind: "captcha", since: Date.now(), waitMs: 60_000 });
  r.start({ kind: "captcha", since: Date.now(), waitMs: 60_000 });
  const list = listOpenPortalWindows();
  assert.equal(list.length, 1);
  assert.equal(list[0].why, "person_wait");
  assert.equal(list[0].waitKind, "captcha");
  assert.equal(told.length, 1, "told once per run");
  assert.deepEqual(Object.keys(told[0] as object).sort(), ["kind", "since", "site", "waitMs"], "nothing else rides along");
  r.end(); r.end();
  assert.equal(listOpenPortalWindows().length, 0);
  const throwing = personWaitReporter("wait:x", { projectId: null, track: "", site: "", holdsLogin: false, runId: null }, () => { throw new Error("notifier broke"); });
  throwing.start({ kind: "security_code", since: Date.now(), waitMs: 0 });
  throwing.end();
});

fs.rmSync(tmp, { recursive: true, force: true });
if (failures) {
  console.error(`\nFAIL - openWindows: ${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nopenWindows: all checks passed");
