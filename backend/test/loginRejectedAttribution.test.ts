// A REJECTED SIGN-IN IS THE CREDENTIAL'S, ON EVERY SIDE THAT READS IT (#298) — browser-free.
//
// performLogin (shared by learn and replay) now reports a refused password as login_rejected,
// "the portal rejected the stored login for <host> — check the password". Every classifier that
// reads a login failure must read that as the CREDENTIAL's problem, through the one shared
// predicate (loginWasRefused), never a copy of the wording:
//   - replayFailureBlamesRecipe (portalRecipes.ts) → not_recipe, or demoteOnReplayFailure flags the
//     SHARED recipe for review and turns its auto-submit off over a wrong password;
//   - scoreReplayOutcome (replayBenchmark.ts)     → login_failed, owner credential;
//   - scoreLearnOutcome (learnBenchmark.ts)       → login_failed, owner credential.
// And the MUST-EXCLUDE: a submit that never posted (cause never_posted) is the ENGINE's, never
// read as refused, so a stored login is not marked stale over a click that sent nothing.
//
// The texts are performLogin's own (rejectedLogin), with and without the portal's banner, and as
// the replay adapter wraps them ("<portal>: <message>"). Synthetic host and banner only.
//
// Run: npx tsx backend/test/loginRejectedAttribution.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";

const { loginWasRefused, rejectedLogin } = await import("../../portal-bot/src/adapters/loginFlow");
const { replayFailureBlamesRecipe } = await import("../src/portalRecipes");
const { scoreReplayOutcome } = await import("../src/replayBenchmark");
const { scoreLearnOutcome } = await import("../src/learnBenchmark");

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const LOGIN_URL = "https://permits.example.test/account/login";
const withBanner = rejectedLogin(LOGIN_URL, "The account or password you entered is incorrect.", { submittedVia: "button", posted: true });
const noBanner = rejectedLogin(LOGIN_URL, "", { submittedVia: "button", posted: true });
// What the replay adapter returns on a failed login (recipeAdapter.ts: fail(`${portalName}: ${message}`)).
const asReplay = (m: string) => `Example Permit Portal: ${m}`;
const NEVER_POSTED = "The sign-in submit did not post the form: no request left the browser and the sign-in form is still shown on the same page. The stored username/password was never presented to the portal, so nothing is known about it. An engine fault in the submit pick — record this portal's login control manually.";

check("fixture sanity: rejectedLogin is login_rejected and names the host", () => {
  for (const r of [withBanner, noBanner]) {
    assert.equal(r.status, "login_rejected");
    assert.match(r.message, /the portal rejected the stored login for permits\.example\.test — check the password/);
    assert.equal(loginWasRefused(r.message), true);
  }
});

check("MUST-PASS replay attribution: a rejected sign-in (banner / no banner) is not_recipe — the shared recipe is never demoted", () => {
  for (const r of [withBanner, noBanner]) {
    for (const text of [r.message, asReplay(r.message)]) {
      const a = replayFailureBlamesRecipe(text);
      assert.equal(a.attribution, "not_recipe", `"${text.slice(0, 90)}" → ${a.attribution} (${a.reason})`);
      assert.equal(a.blamesRecipe, false);
      assert.match(a.reason, /credential/);
    }
  }
});

check("MUST-PASS replay benchmark: a rejected sign-in scores login_failed, owner credential", () => {
  for (const r of [withBanner, noBanner]) {
    const s = scoreReplayOutcome({ ok: false, executed: 0, recorded: 40, message: asReplay(r.message) });
    assert.equal(s.rung, "login_failed", `got ${s.rung}: ${s.reason}`);
    assert.equal(s.owner, "credential");
  }
});

check("MUST-PASS learn benchmark: a login_rejected event scores login_failed, owner credential (status alone, and message alone)", () => {
  const byStatus = scoreLearnOutcome({ status: "failed", events: [{ type: "login", status: "login_rejected" }] });
  assert.equal(byStatus.rung, "login_failed");
  assert.equal(byStatus.owner, "credential");
  const byMessage = scoreLearnOutcome({ status: "failed", message: asReplay(noBanner.message) });
  assert.equal(byMessage.rung, "login_failed", `got ${byMessage.rung}: ${byMessage.reason}`);
  assert.equal(byMessage.owner, "credential");
});

check("MUST-EXCLUDE: a submit that never posted is the ENGINE's — never read as refused, never the credential", () => {
  assert.equal(loginWasRefused(NEVER_POSTED), false, "a click that sent nothing must not mark a stored login stale");
  const learn = scoreLearnOutcome({
    status: "failed",
    message: asReplay(NEVER_POSTED),
    events: [{ type: "login", status: "still_on_login", detail: { submittedVia: "button", posted: false, cause: "never_posted" } }],
  });
  assert.equal(learn.rung, "login_failed");
  assert.equal(learn.owner, "engine", `got ${learn.owner}: ${learn.reason}`);
  const replay = scoreReplayOutcome({ ok: false, executed: 0, recorded: 40, message: asReplay(NEVER_POSTED) });
  assert.notEqual(replay.owner, "credential", `got ${replay.owner}: ${replay.reason}`);
});

if (failures) { console.error(`\nloginRejectedAttribution.test: ${failures} FAILED`); process.exit(1); }
console.log("\nloginRejectedAttribution.test: all passed");
process.exit(0);
