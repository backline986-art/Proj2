// THE REJECTION WORDING RULE FOR A SIGN-IN (#298) — browser-free.
//
// After a sign-in submit, a banner beside the re-shown form is the portal's rejection only when it
// carries a rejection word (incorrect / invalid / not recognized / failed) TOGETHER WITH what was
// rejected (password / user / account / credentials). Either half alone is not one: "invalid" is
// every form's validation word, and "password" is on every sign-in page. The login_rejected
// message must read as refused (loginWasRefused), so the stored login is marked stale.
//
// Pinned:
//   1 rejection sentences in several shapes            → rejectionWording true
//   2 half a rule, or a second-factor / neutral notice  → false
//   3 the login_rejected message reads as refused, a hand-off / MFA message does not
//
// Run: npx tsx portal-bot/src/adapters/loginRejectedWording.test.ts
import assert from "node:assert/strict";
import { loginWasRefused, rejectionWording } from "./loginFlow";

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

check("1 rejection sentences read as rejections", () => {
  for (const t of [
    "The account or password you entered is incorrect.",
    "Invalid username or password.",
    "Invalid credentials",
    "User name not recognized",
    "Sign-in failed: check your user name and password.",
    "Your email or password is not recognised.",
    "Login failed for this account.",
  ]) assert.equal(rejectionWording(t), true, t);
});

check("2 half the rule, a second factor or a neutral notice is not a rejection", () => {
  for (const t of [
    "Password",
    "Forgot your password?",
    "Invalid date",
    "Upload failed",
    "The code you entered is incorrect.",
    "Enter the verification code we sent to your phone.",
    "Accounts are locked after 5 attempts.",
    "",
  ]) assert.equal(rejectionWording(t), false, JSON.stringify(t));
});

check("3 the login_rejected message reads as refused; a hand-off or MFA message does not", () => {
  assert.equal(loginWasRefused("the portal rejected the stored login for permits.example.test — check the password. One sign-in attempt was made; the password is never retried (an account lockout risk)."), true);
  assert.equal(loginWasRefused("The login submitted and the portal handed off to ANOTHER login page (a login URL). No session was established."), false);
  assert.equal(loginWasRefused("Login paused: a second factor / verification challenge (MFA or CAPTCHA) is waiting for a person — this is NOT a refused credential."), false);
});

if (failures) { console.error(`\nloginRejectedWording.test: ${failures} FAILED`); process.exit(1); }
console.log("\nloginRejectedWording.test: all passed");
