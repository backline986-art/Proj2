// A REJECTED SIGN-IN IS login_rejected — NEVER logged_in, NEVER retried (#298).
//
// Supervised test run: a learn's sign-in was submitted, the portal came back to its sign-in form
// with an "account or password incorrect" message, and the learn logged `login: logged_in`. The
// walk then met the sign-in form "mid-run" and blamed a missing credential, sending the operator
// looking for a login that existed instead of a password that was wrong.
//
// How the poll got there: the refused sign-in REDIRECTED to a sign-in page at a URL that does not
// say "login" (…/portal/home?e=1) whose username box is named nothing a login candidate knows —
// the engine found it the first time only by its position before the password box. loginPageShape
// could not see a login there, so "moved off the login page to an application page" read as a
// session.
//
// The verdict after a sign-in submit (loginFlow.ts, performLogin) is now login_rejected when the
// sign-in form is back (a password box shown, on the same page or a redirected sign-in page on the
// same origin) with a NEW rejection banner beside it, or — with no banner — the same page still
// shows the password box when the poll runs out. ONE attempt; the password is never typed twice.
//
// Synthetic local fixtures only (no portal text, no real credentials). Each server-side POST
// counter proves exactly one submit reached the "portal".
//   MUST-PASS
//     /sp/login   same-page: the form is re-shown in place with "The account or password you
//                 entered is incorrect."                                → login_rejected, 1 submit
//     /rd/login   redirect: POST → 302 to /rd/home?e=1, a sign-in page (positional username box,
//                 non-login URL) with "Sign-in failed: user name or password not recognized."
//                                                                       → login_rejected, 1 submit
//                 (the issue's own shape — before the fix this read logged_in)
//     /pb/login   a third layout: a table-laid server form that POSTs to its own URL and is
//                 answered with the same page re-rendered (200, no redirect), the refusal in a
//                 span above the table: "Invalid user ID or password."  → login_rejected, 1 submit
//   MUST-EXCLUDE
//     /ok/login   a good sign-in: POST → 302 to /ok/home, no sign-out control, and HELP TEXT that
//                 says "password … incorrect … account" with no password field → logged_in
//     /ok2/login  a good sign-in whose landing page still shows a "Sign in" link in its header
//                 (a shared site header) and an "incorrect password" help line → logged_in
//     /mfa/login  POST → 302 to /mfa/code, a one-time-code page: a second factor, not a
//                 rejection → mfa_captcha (headless: the existing stop-for-a-person rule)
//
// Run: npx tsx portal-bot/src/adapters/loginRejected.dom.smoke.ts
import assert from "node:assert/strict";
import http from "node:http";
import { chromium } from "playwright";
import { loginWasRefused, performLogin } from "./loginFlow";

let failures = 0;
const check = async (label: string, fn: () => Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const cred = { username: "installer@example.test", password: "synthetic-pw-298" };
const posts: Record<string, number> = {};

const signInForm = (action: string, title: string): string => `<!doctype html><html><head><title>${title}</title></head><body>
  <h1>Sign In</h1>
  <form method="post" action="${action}">
    <label for="u">Username</label><input type="text" id="u" name="username">
    <label for="p">Password</label><input type="password" id="p" name="password">
    <button type="submit" id="go">Sign In</button>
  </form>
</body></html>`;

// (1) SAME PAGE. The submit posts by fetch and the portal re-renders the same form in place, with
// its refusal beside it. The URL never moves.
const SAME_PAGE = `<!doctype html><html><head><title>Permit Center - Sign In</title></head><body>
  <h1>Sign In</h1>
  <div id="panel">
    <form id="f">
      <label for="u">Username</label><input type="text" id="u" name="username">
      <label for="p">Password</label><input type="password" id="p" name="password">
      <button type="submit" id="go">Sign In</button>
    </form>
  </div>
  <script>
    document.getElementById("panel").addEventListener("submit", function (e) {
      e.preventDefault();
      fetch("/sp/auth", { method: "POST", body: "x" }).then(function () {
        document.getElementById("panel").innerHTML =
          '<form id="f"><div class="error" role="alert">The account or password you entered is incorrect.</div>' +
          '<label for="u">Username</label><input type="text" id="u" name="username">' +
          '<label for="p">Password</label><input type="password" id="p" name="password">' +
          '<button type="submit" id="go">Sign In</button></form>';
      });
    });
  </script>
</body></html>`;

// (2) THE REDIRECTED SIGN-IN PAGE — the issue's shape. A non-login URL, a title that does not say
// sign in, and a username box with no name a login candidate knows (found only by position).
const REDIRECTED_SIGNIN = `<!doctype html><html><head><title>Permit Center</title></head><body>
  <h2>Welcome back</h2>
  <form method="post" action="/rd/session">
    <div class="msg-err">Sign-in failed: user name or password not recognized.</div>
    <span>Customer</span> <input type="text" id="f1" name="f1">
    <span>Secret</span> <input type="password" id="f2" name="f2">
    <button type="submit" id="go">Continue</button>
  </form>
</body></html>`;

// (2b) A THIRD LAYOUT: a table-laid server form posting to its own URL; the answer is the same
// page re-rendered with the refusal in a span (no redirect, no script).
const tableForm = (err: string): string => `<!doctype html><html><head><title>Online Services</title></head><body>
  <form method="post" action="/pb/login">
    ${err ? `<span class="validation-summary">${err}</span>` : ""}
    <table>
      <tr><td>User ID</td><td><input type="text" name="ctl00$Main$txtUser" id="ctl00_Main_txtUser"></td></tr>
      <tr><td>Password</td><td><input type="password" name="ctl00$Main$txtPass" id="ctl00_Main_txtPass"></td></tr>
      <tr><td></td><td><input type="submit" name="ctl00$Main$btnLogin" value="Log In"></td></tr>
    </table>
  </form>
</body></html>`;

// (3b) A GOOD SIGN-IN landing on a page whose shared header still shows a "Sign in" link, and whose
// footer carries an "incorrect password" help line. Neither is a sign-in form.
const OK2_HOME = `<!doctype html><html><head><title>Online Services - Dashboard</title></head><body>
  <header><nav><a href="/ok2/">Home</a> | <a href="/ok2/login">Sign in</a> | <a href="/ok2/help">Help</a></nav></header>
  <h1>Dashboard</h1>
  <a href="/ok2/apply">New application</a>
  <footer><p>Forgot or incorrect password? Use the reset link on the sign-in page.</p></footer>
</body></html>`;

// (3) A GOOD SIGN-IN, landing on a page with no sign-out control and help text that carries
// every rejection word — but no password field.
const OK_HOME = `<!doctype html><html><head><title>Permit Center - My Applications</title></head><body>
  <h1>My Applications</h1>
  <a href="/ok/apply">Start an application</a>
  <div class="help"><p>Password help: if your password is incorrect or your account is locked, contact the permit desk.</p>
  <p class="error-tips">Invalid account? Failed password resets are handled by the permit desk.</p></div>
</body></html>`;

// (4) A SECOND FACTOR after the password: a one-time-code page. A person's to complete.
const MFA_CODE = `<!doctype html><html><head><title>Permit Center - Verify</title></head><body>
  <h1>Two-step verification</h1>
  <p>Enter the verification code we sent to your phone.</p>
  <label for="otp">Security code</label><input type="text" id="otp" name="otp" autocomplete="one-time-code">
  <button type="button" id="verify">Verify</button>
</body></html>`;

const server = http.createServer((q, r) => {
  const path = (q.url || "").split("?")[0];
  const send = (html: string) => { r.writeHead(200, { "content-type": "text/html" }); r.end(html); };
  const redirect = (to: string) => { r.writeHead(302, { location: to }); r.end(); };
  if (q.method === "POST") {
    posts[path] = (posts[path] ?? 0) + 1;
    q.resume();
    q.on("end", () => {
      if (path === "/pb/login") { r.writeHead(200, { "content-type": "text/html" }); r.end(tableForm("Invalid user ID or password.")); return; }
      if (path === "/ok2/session") return redirect("/ok2/home");
      if (path === "/sp/auth") { r.writeHead(200, { "content-type": "text/plain" }); r.end("no"); return; }
      if (path === "/rd/session") return redirect("/rd/home?e=1");
      if (path === "/ok/session") return redirect("/ok/home");
      if (path === "/mfa/session") return redirect("/mfa/code");
      r.writeHead(404); r.end();
    });
    return;
  }
  if (path === "/sp/login") return send(SAME_PAGE);
  if (path === "/rd/login") return send(signInForm("/rd/session", "Permit Center - Sign In"));
  if (path === "/rd/home") return send(REDIRECTED_SIGNIN);
  if (path === "/pb/login") return send(tableForm(""));
  if (path === "/ok2/login") return send(signInForm("/ok2/session", "Online Services - Sign In"));
  if (path === "/ok2/home") return send(OK2_HOME);
  if (path === "/ok/login") return send(signInForm("/ok/session", "Permit Center - Sign In"));
  if (path === "/ok/home") return send(OK_HOME);
  if (path === "/mfa/login") return send(signInForm("/mfa/session", "Permit Center - Sign In"));
  if (path === "/mfa/code") return send(MFA_CODE);
  r.writeHead(404); r.end();
});
await new Promise<void>((res) => server.listen(0, "127.0.0.1", () => res()));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;

const browser = await chromium.launch();
const context = await browser.newContext();
// The same __name shim every production context gets (browser.ts NAME_SHIM): tsx's keepNames
// wraps the in-page helpers of the banner read, as it does for the other login smokes.
await context.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");

const run = async (path: string) => {
  const page = await context.newPage();
  try {
    await page.goto(`${base}${path}`);
    const res = await performLogin(page, cred); // headless defaults: no park
    return { res, url: page.url() };
  } finally { await page.close(); }
};

await check("MUST-PASS (same page): the form re-shown with an incorrect-credentials message → login_rejected, exactly one submit", async () => {
  const { res } = await run("/sp/login");
  assert.equal(posts["/sp/auth"] ?? 0, 1, `exactly one sign-in attempt must reach the portal (got ${posts["/sp/auth"] ?? 0})`);
  assert.equal(res.status, "login_rejected", `got ${res.status}: ${res.message}`);
  assert.equal(res.ok, false);
  assert.match(res.message, new RegExp(`the portal rejected the stored login for 127\\.0\\.0\\.1 — check the password`), res.message);
  assert.match(res.message, /The account or password you entered is incorrect/, "the portal's own answer reaches the message");
  assert.equal(loginWasRefused(res.message), true, "a rejection must mark the credential stale");
  assert.doesNotMatch(res.message, /no stored credential|missing credential/i, "a rejected password is never reported as a missing credential");
  assert.doesNotMatch(res.message, new RegExp(cred.password), "the password never reaches a message");
});

await check("MUST-PASS (redirect): a redirected sign-in page with a rejection message → login_rejected (not logged_in), exactly one submit", async () => {
  const { res, url } = await run("/rd/login");
  assert.match(url, /\/rd\/home\?e=1$/, "fixture sanity: the refused sign-in redirected");
  assert.equal(posts["/rd/session"] ?? 0, 1, `exactly one sign-in attempt must reach the portal (got ${posts["/rd/session"] ?? 0})`);
  assert.notEqual(res.status, "logged_in", `a sign-in form with a rejection is not a session (got: ${res.message})`);
  assert.equal(res.status, "login_rejected", `got ${res.status}: ${res.message}`);
  assert.equal(res.ok, false);
  assert.match(res.message, /the portal rejected the stored login for 127\.0\.0\.1 — check the password/, res.message);
  assert.equal(loginWasRefused(res.message), true);
  assert.doesNotMatch(res.message, /no stored credential|missing credential/i);
});

await check("MUST-PASS (third layout): a table-laid server form re-rendered at its own URL with a refusal → login_rejected, exactly one submit", async () => {
  const { res } = await run("/pb/login");
  assert.equal(posts["/pb/login"] ?? 0, 1, `exactly one sign-in attempt must reach the portal (got ${posts["/pb/login"] ?? 0})`);
  assert.equal(res.status, "login_rejected", `got ${res.status}: ${res.message}`);
  assert.match(res.message, /the portal rejected the stored login for 127\.0\.0\.1 — check the password/, res.message);
  assert.equal(loginWasRefused(res.message), true);
  assert.doesNotMatch(res.message, /no stored credential|missing credential/i);
});

await check("MUST-EXCLUDE: a good sign-in whose landing page still shows a \"Sign in\" link and an \"incorrect password\" help line → logged_in, one submit", async () => {
  const { res, url } = await run("/ok2/login");
  assert.match(url, /\/ok2\/home$/, "fixture sanity: the good sign-in landed");
  assert.equal(posts["/ok2/session"] ?? 0, 1);
  assert.equal(res.status, "logged_in", `a "Sign in" link and a help line are not a sign-in form — got ${res.status}: ${res.message}`);
  assert.equal(res.ok, true);
});

await check("MUST-EXCLUDE: a good sign-in whose landing page has password help text and no field → logged_in, one submit", async () => {
  const { res, url } = await run("/ok/login");
  assert.match(url, /\/ok\/home$/, "fixture sanity: the good sign-in landed");
  assert.equal(posts["/ok/session"] ?? 0, 1);
  assert.equal(res.status, "logged_in", `help text that says "password … incorrect" with no password field is not a rejection — got ${res.status}: ${res.message}`);
  assert.equal(res.ok, true);
});

await check("MUST-EXCLUDE: an MFA/code page after the password → mfa_captcha (stops for a person), not login_rejected", async () => {
  const { res, url } = await run("/mfa/login");
  assert.match(url, /\/mfa\/code$/, "fixture sanity: the second factor was reached");
  assert.equal(posts["/mfa/session"] ?? 0, 1);
  assert.equal(res.status, "mfa_captcha", `got ${res.status}: ${res.message}`);
  assert.equal(loginWasRefused(res.message), false, "a second factor is not a refused credential");
});

await context.close();
await browser.close();
server.close();
if (failures) { console.error(`\nloginRejected.dom.smoke: ${failures} FAILED`); process.exit(1); }
console.log("\nloginRejected.dom.smoke: all passed");
