// TYLER PORTICO / OKTA IDENTIFIER-FIRST LOGIN, THE SECOND-FACTOR PARK, AND ACCELA'S IFRAME LOGIN
// — against SYNTHETIC real-shaped replicas (fake hosts, fake data; no live portal, nothing copied
// from a capture). The portal-test-prep blockers B2 / B3 / B6 and the Lee County frame login.
//
// The replica mirrors the structure the operator described for Tyler's sign-in (Okta Identity
// Engine on a CUSTOM identity domain — no okta.com anywhere):
//   page 1  "Sign in to community access services": Email + Next + "Keep me signed in" + social
//           "Sign in with Google/Microsoft/Apple" + Help + "Unlock account?" + "Create an account"
//           (+ an ordinary header link whose href says "account" — what the reveal's href
//           catch-all would have clicked first under the old order)
//   page 2  "Verify with your password": Password + Verify + "Verify with something else" +
//           "Forgot password?" + "Back to sign in"; the page title says "Authentication" and the
//           authorize URL's redirect_uri ends in /verify-callback (both used to read as MFA)
//   factor  "Verify with your email" / "Send me an email" (Okta's email authenticator)
// Every never-click control leads to a TRAP: a fake third-party / chore page WITH A PASSWORD FORM,
// whose every request is counted — reaching one is the failure, typing into one is the leak.
//
//   MUST-PASS    the two-step login completes (logged_in) with no trap reached and no chore
//                clicked; a plain one-page login; the Accela login inside a cross-origin IFRAME;
//                a landing page whose real form hides behind "Log In" (the newsletter Email box
//                beside it is never typed into); a headed-style park that the person completes.
//   MUST-EXCLUDE no social/help/unlock/create/forgot/keep-signed-in/"verify with something else"
//                click; the factor screen is never typed into and its "Send me an email" never
//                pressed; a wrong password stays a FAILED login (login_rejected, not MFA); a
//                factor on a headless run returns mfa_captcha promptly and NOT the "likely
//                rejected" message that marks a credential stale; the credential is never typed
//                into a consumer identity provider's page; neither the username nor the password
//                appears in any log line or result message.
//
// Run: npx tsx portal-bot/src/adapters/identifierFirstLogin.dom.smoke.ts
import assert from "node:assert/strict";
import http from "node:http";
import { chromium, type BrowserContext, type Page } from "playwright";
import { loginWasRefused, performLogin, revealLoginForm } from "./loginFlow";

let failures = 0;
const check = async (label: string, fn: () => Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

// ---- the log net: every line this process or any page prints, checked for the secrets ----------
const logLines: string[] = [];
for (const level of ["log", "warn", "error", "info"] as const) {
  const orig = console[level].bind(console);
  console[level] = (...args: unknown[]) => { logLines.push(args.map(String).join(" ")); orig(...args); };
}

const USER = "okta.tester@example.test";
const GOOD_PW = "Corr3ct-Horse-Batt3ry";
const MFA_PW = "Needs-A-Second-F4ctor";
const BAD_PW = "Wr0ng-Pa55word";

const IDP = "https://identity.portico-example.test";
const TENANT = "https://tenant.energov-example.test";
const AUTHORIZE = `${IDP}/oauth2/default/v1/authorize?client_id=0oaFAKEFAKE&response_type=code&scope=openid&state=abc123`
  + `&redirect_uri=${encodeURIComponent(`${TENANT}/apps/selfservice/verify-callback`)}`;
// Variants of the same page: a title with no challenge word (the factor checks, so the factor is
// recognised by what the PAGE holds and not by a title), and a password page carrying a real
// CAPTCHA frame.
const AUTHORIZE_PLAIN_TITLE = `${AUTHORIZE}&title=plain`;
const AUTHORIZE_CAPTCHA = `${AUTHORIZE}&captcha=1`;

// ---- trap accounting: any request here means a never-click control was followed ---------------
const trapHits: string[] = [];
const TRAP_PAGE = (who: string) => `<!doctype html><html><head><title>${who} - Sign in</title></head><body>
  <h1>${who}</h1><label for="u">Email</label><input id="u" type="email">
  <label for="p">Password</label><input id="p" type="password"><button id="b">Sign In</button>
</body></html>`;

const OKTA_PAGE = (title: string, captcha: boolean) => `<!doctype html><html><head><title>${title}</title>
<style>body{font-family:sans-serif} .button{display:inline-block;padding:6px 12px;margin:4px;border:1px solid #888} .hide{display:none}</style>
</head><body>
<header><a href="https://www.portico-example.test/account-services">About community access accounts</a></header>
<div id="okta-sign-in" class="auth-container main-container">
  <div class="okta-sign-in-header auth-header"><span>Community Access Services</span></div>
  <div class="auth-content"><div class="auth-content-inner" id="inner"></div></div>
</div>
<script>
  window.__clicks = [];
  document.addEventListener('click', function (e) {
    var t = e.target; var el = t && t.closest ? (t.closest('a,button,input,label') || t) : t;
    window.__clicks.push((el.getAttribute && (el.getAttribute('data-se') || el.id)) || (el.textContent || el.value || '').trim().slice(0, 40));
  }, true);
  var inner = document.getElementById('inner');
  var who = '';
  function page1() {
    inner.innerHTML =
      '<form class="ion-form o-form" data-se="o-form" id="f1" novalidate>' +
      '<h2 class="okta-form-title o-form-head" data-se="o-form-head">Sign in to community access services</h2>' +
      '<div class="o-form-fieldset"><label for="input28">Email address</label>' +
      '<input type="text" name="identifier" id="input28" autocomplete="username"></div>' +
      '<div class="o-form-fieldset"><input type="checkbox" name="rememberMe" id="input36" data-se="remember">' +
      '<label for="input36">Keep me signed in</label></div>' +
      '<input class="button button-primary" type="submit" value="Next" data-type="save" data-se="next">' +
      '</form>' +
      '<div class="sign-in-with-idp"><div class="separation-line"><span>OR</span></div>' +
      '<a data-se="social-auth-google-button" class="button social-auth-button social-auth-google-button" href="https://accounts.google.com/o/oauth2/v2/auth?client_id=x">Sign in with Google</a>' +
      '<a data-se="social-auth-microsoft-button" class="button social-auth-button social-auth-microsoft-button" href="/sso/idps/0oaMSFAKE?stateToken=x">Sign in with Microsoft</a>' +
      '<a data-se="social-auth-apple-button" class="button social-auth-button social-auth-apple-button" href="https://appleid.apple.com/auth/authorize?client_id=x">Sign in with Apple</a>' +
      '</div>' +
      '<div class="auth-footer">' +
      '<a href="/signin/unlock" class="link js-unlock" data-se="unlock">Unlock account?</a> ' +
      '<a href="/help/login" class="link js-help" data-se="help">Help</a> ' +
      '<a href="/signin/register" class="link" data-se="enroll">Create an account</a>' +
      '</div>';
    document.getElementById('f1').onsubmit = function (e) {
      e.preventDefault();
      var v = document.getElementById('input28').value;
      if (!v) return;
      who = v; setTimeout(page2, 300);
    };
  }
  function page2(error) {
    inner.innerHTML =
      '<form class="ion-form o-form" data-se="o-form" id="f2" novalidate>' +
      '<h2 class="okta-form-title o-form-head">Verify with your password</h2>' +
      '<div class="identifier-container"><span class="identifier">' + who + '</span></div>' +
      (error ? '<div class="o-form-error-container" role="alert"><p>' + error + '</p></div>' : '') +
      (${captcha ? "true" : "false"} ? '<iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor?k=FAKE" width="304" height="78"></iframe>' : '') +
      '<div class="o-form-fieldset"><label for="input60">Password</label>' +
      '<input type="password" name="credentials.passcode" id="input60" autocomplete="current-password"></div>' +
      '<input class="button button-primary" type="submit" value="Verify" data-se="verify">' +
      '</form>' +
      '<div class="auth-footer">' +
      '<a href="#" class="link js-switchAuthenticator" data-se="switchAuthenticator">Verify with something else</a> ' +
      '<a href="/signin/forgot-password" class="link" data-se="forgot-password">Forgot password?</a> ' +
      '<a href="#" class="link js-cancel" data-se="cancel">Back to sign in</a>' +
      '</div>';
    document.querySelector('[data-se=switchAuthenticator]').onclick = function (e) { e.preventDefault(); window.__switched = true; };
    document.querySelector('[data-se=cancel]').onclick = function (e) { e.preventDefault(); page1(); };
    document.getElementById('f2').onsubmit = function (e) {
      e.preventDefault();
      var pw = document.getElementById('input60').value;
      if (pw === ${JSON.stringify(GOOD_PW)}) { setTimeout(function () { location.href = ${JSON.stringify(`${TENANT}/apps/selfservice#/home`)}; }, 400); return; }
      if (pw === ${JSON.stringify(MFA_PW)}) { setTimeout(factor, 400); return; }
      // A real identity provider VERIFIES the password server-side: the wrong one is a POST to
      // its own origin answered with the error (#298 review: a submit that sent nothing is never
      // the portal's answer, so the fixture must post like the real thing). The body is a stand-in.
      fetch('/idp/verify', { method: 'POST', body: 'x' }).catch(function () {}).then(function () {
        setTimeout(function () { page2('Password is incorrect'); }, 400);
      });
    };
  }
  function factor() {
    inner.innerHTML =
      '<form class="ion-form o-form" data-se="o-form" id="f3" novalidate>' +
      '<h2 class="okta-form-title o-form-head">Verify with your email</h2>' +
      '<div class="identifier-container"><span class="identifier">' + who + '</span></div>' +
      '<p>Send a verification email by clicking on "Send me an email".</p>' +
      '<input class="button button-primary" type="submit" value="Send me an email" data-se="send-email">' +
      '</form>' +
      '<div class="auth-footer">' +
      '<a href="#" class="link js-switchAuthenticator" data-se="switchAuthenticator">Verify with something else</a> ' +
      '<a href="#" class="link js-cancel" data-se="cancel">Back to sign in</a>' +
      '</div>';
    document.getElementById('f3').onsubmit = function (e) {
      e.preventDefault(); window.__emailRequested = true;
      inner.innerHTML = '<h2>Verify with your email</h2><label for="code">Enter a code</label>' +
        '<input type="text" id="code" name="credentials.passcode" autocomplete="one-time-code"><input type="submit" value="Verify">';
    };
  }
  // What the PERSON at the window does (the test plays them): the factor is completed and Okta
  // redirects back to the tenant.
  window.__operatorCompletesFactor = function () { location.href = ${JSON.stringify(`${TENANT}/apps/selfservice#/home`)}; };
  setTimeout(page1, 250); // Okta's widget paints after load
</script>
<!-- PRODUCTION SHAPE (City of Tigard OR, 2026-09-27): every page Okta's sign-in widget serves on a
     custom identity domain carries this hidden account-chooser frame on login.okta.com. Counting
     the okta.com FRAME as a challenge stopped three supervised learns at the password step. -->
<iframe id="account-chooser-iframe" data-se="account-chooser" class="hide" src="https://login.okta.com/discovery/iframe.html"></iframe>
</body></html>`;

const TENANT_HOME = `<!doctype html><html><head><title>Community Development Hub</title></head><body>
  <nav><a href="#/home">Home</a> <a href="#/logout" id="logout">Logout</a></nav>
  <h1>Community Development Hub</h1><a href="#/apply">Apply</a>
</body></html>`;

async function routeReplicas(context: BrowserContext): Promise<void> {
  await context.route(`${IDP}/**`, async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname.startsWith("/oauth2/")) {
      const title = u.searchParams.get("title") === "plain" ? "Community Access Services" : "Community Access Services - Authentication";
      return route.fulfill({ contentType: "text/html", body: OKTA_PAGE(title, u.searchParams.get("captcha") === "1") });
    }
    // The password verify the replica posts (the real IdP's server-side check): a refusal.
    if (u.pathname === "/idp/verify" && route.request().method() === "POST") {
      return route.fulfill({ status: 401, contentType: "application/json", body: '{"error":"invalid"}' });
    }
    trapHits.push(`${u.host}${u.pathname}`);
    return route.fulfill({ contentType: "text/html", body: TRAP_PAGE(`trap ${u.pathname}`) });
  });
  await context.route(`${TENANT}/**`, (route) => route.fulfill({ contentType: "text/html", body: TENANT_HOME }));
  // The reCAPTCHA widget frame: a real third-party frame, not a trap.
  await context.route("https://www.google.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<html><body>captcha</body></html>" }));
  // Okta's hidden account-chooser frame (see OKTA_PAGE): an identity-provider frame, not a challenge.
  await context.route("https://login.okta.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<html><body></body></html>" }));
  for (const trapHost of ["https://accounts.google.com", "https://appleid.apple.com", "https://www.portico-example.test"]) {
    await context.route(`${trapHost}/**`, (route) => {
      const u = new URL(route.request().url());
      if (route.request().resourceType() === "document") trapHits.push(`${u.host}${u.pathname}`);
      return route.fulfill({ contentType: "text/html", body: TRAP_PAGE(`trap ${u.host}`) });
    });
  }
}

// ---- Accela ACA login inside a CROSS-ORIGIN IFRAME (Lee County's shape) + two local pages ------
const localHits: string[] = [];
let port = 0;
const LEE_MAIN = () => `<!doctype html><html><head><title>Accela Citizen Access</title></head><body>
  <h1>eConnect</h1><p>Sign in to apply for permits.</p>
  <iframe id="loginFrame" name="LoginFrame" src="http://localhost:${port}/LEECO/login-frame" style="width:640px;height:420px;border:0"></iframe>
</body></html>`;
const LEE_FRAME = () => `<!doctype html><html><body>
  <form onsubmit="return false">
    <label for="username">USERNAME OR EMAIL</label><input id="username" type="text">
    <label for="passwordRequired">PASSWORD</label><input id="passwordRequired" type="password">
    <label><input type="checkbox" id="rememberMe"> Remember me on this device</label>
    <button type="button" id="signin">SIGN IN</button>
    <a href="/LEECO/forgot-password">Forgot Password?</a> <a href="/LEECO/register">Register for an Account</a>
  </form>
  <script>
    document.getElementById('signin').onclick = function () {
      if (document.getElementById('username').value && document.getElementById('passwordRequired').value)
        window.top.location.href = 'http://127.0.0.1:${port}/LEECO/Dashboard.aspx?remember=' + document.getElementById('rememberMe').checked;
    };
  </script>
</body></html>`;
const LEE_DASH = `<!doctype html><html><head><title>Accela Citizen Access - Dashboard</title></head><body>
  <a href="/LEECO/Logout.aspx" id="logout">Logout</a><h1>My Records</h1></body></html>`;
// A plain one-page login.
const PLAIN = `<!doctype html><html><head><title>Permit Portal - Log In</title></head><body>
  <h1>Log In</h1><label for="u">Username</label><input id="u" name="username" type="text">
  <label for="p">Password</label><input id="p" name="password" type="password">
  <button id="go" type="button">Log In</button>
  <script>document.getElementById('go').onclick=function(){ if(document.getElementById('p').value) location.href='/home'; };</script>
</body></html>`;
const PLAIN_HOME = `<!doctype html><html><head><title>Portal Home</title></head><body><a href="/logout">Log Out</a><h1>My Permits</h1></body></html>`;
// A LANDING page: the real login hides behind a header "Log In" link, and a newsletter Email +
// Subscribe box sits beside it. Identifier-first must NOT fire here (the preReveal condition).
const LANDING = `<!doctype html><html><head><title>City Permit Center</title></head><body>
  <header><a href="#" id="hdrLogin">Log In</a></header>
  <h1>Permit Center</h1>
  <div id="news"><label for="nl">Email</label><input id="nl" type="email" name="newsletterEmail">
  <button type="submit" id="sub" onclick="window.__subscribed=true">Subscribe</button></div>
  <div id="slot"></div>
  <script>
    document.getElementById('hdrLogin').onclick = function (e) {
      e.preventDefault();
      document.getElementById('slot').innerHTML = '<label for="lu">Username</label><input id="lu" name="username" type="text">' +
        '<input id="lp" name="password" type="password"><button id="lb" type="button">Sign In</button>';
      // Signs in IN PLACE, so the newsletter box can still be read afterwards.
      document.getElementById('lb').onclick = function () {
        if (document.getElementById('lp').value) document.getElementById('slot').innerHTML = '<a href="/logout">Log Out</a> Signed in';
      };
    };
  </script>
</body></html>`;

// OPENGOV-SHAPED identifier-first sign-in (live City of Mountain Home ID, 2026-11-12): the form
// paints late (a React mount), an image carousel sits beside it whose buttons are "Previous Image" /
// "Next Image" / "Pause automatic rotation", and step 1's submit reads "Continue" but is NAMED
// aria-label "login button". The carousel buttons report each press to the server (a hit is the
// failure). Step 2 is a password page in the same shape.
const OG_CAROUSEL = '<section aria-label="Image carousel"><button aria-label="Previous Image" title="Previous Image" type="button" onclick="fetch(\'/og-carousel-hit\')">&lt;</button>' +
  '<button aria-label="Next Image" title="Next Image" type="button" onclick="fetch(\'/og-carousel-hit\')">&gt;</button>' +
  '<button aria-label="Pause automatic rotation" type="button" onclick="fetch(\'/og-carousel-hit\')">||</button></section>';
const OG_STEP1_FORM = '<form novalidate aria-label="Sign in" action="/og-login/password" method="get"><h1>Sign in to your account</h1><label for="email">Email</label>' +
  '<input type="email" id="email" placeholder="Email address" name="email"><button type="submit" aria-label="login button">Continue</button></form>';
const OG_STEP1 = `<!doctype html><html><head><title>OpenGov</title></head><body><div id="root"></div><script>
  setTimeout(function () { document.getElementById('root').innerHTML = ${JSON.stringify(OG_CAROUSEL + OG_STEP1_FORM)}; }, 1500);
</script></body></html>`;
// Step 2 echoes the identifier as the account being signed in (with an "Edit" link), as the live one does.
const OG_STEP2 = (email: string) => `<!doctype html><html><head><title>OpenGov</title></head><body>${OG_CAROUSEL}
  <form aria-label="Sign in" action="/og-login/done" method="get"><h1>Enter your password</h1>
  <div><span class="identifier">${email.replace(/[<>&"]/g, "")}</span> <a href="/og-login">Edit</a></div>
  <input type="hidden" name="username" value="${email.replace(/[<>&"]/g, "")}"><label for="password">Password</label>
  <input type="password" id="password" name="password"><button type="submit" aria-label="login button">Sign in</button></form></body></html>`;

// FAST-PLATFORM (live Idaho DOPL Online Services, 2026-11-12) identifier-first sign-in with NO
// login <form> of its own (the WHOLE page is one ASP.NET-style form, with a type-less Help button
// that reports any press): a plain panel holds the Email box (a hidden password box beside it), a type="button"
// "Log in", "Sign in with a passkey" (reports any press: the failure) and a "Sign Up" link, with
// public-search tiles below. "Log in" with an email typed opens a SEPARATE password page (as the
// owner's screenshots show): the email echoed with "Change username", Password, "Continue",
// "Forgot password?" and "Choose another way to sign in" (both report any press). Nothing is a form submit.
const DOPL = `<!doctype html><html><head><title>Online Services</title></head><body><form id="pageForm" action="/dopl-os/_/" method="post">
  <button type="button" aria-label="Help" onclick="fetch('/dopl-help-hit')">?</button>
  <h1>Online Services</h1>
  <p>First time? Sign-Up (See <a href="/dopl-help/Registering-an-Account.mp4" target="_blank">How to Create an Online Profile</a> for help)</p>
  <div class="LogonPanel"><div class="row">
    <input type="text" autocomplete="username webauthn" id="Dd-a" aria-label="Email Address" placeholder="Email Address">
    <div style="display:none"><input type="password" autocomplete="current-password webauthn" id="Dd-b" aria-label="Password" placeholder="Password">
      <button type="button">Show/Hide Password</button></div>
    <button type="button" id="Dd-c"><span>Log in</span></button></div>
    <div>Or</div><button type="button" id="pk" onclick="fetch('/dopl-passkey-hit')">Sign in with a passkey</button>
    <div>New to Online Services? <a href="/dopl-signup">Sign Up</a></div></div>
  <section><h2>Public Searches</h2><a href="/dopl-search">Search for Permits</a></section></form>
  <script>
    // FAST transitions IN PLACE: the password view is drawn at once, the old view (with its still
    // visible "Log in") is detached 2.5 s later — the window in which run 4 picked the old button.
    document.getElementById('Dd-c').onclick = function () {
      var v = document.getElementById('Dd-a').value;
      if (!v || document.getElementById('pw')) return;
      var view = document.createElement('div'); view.className = 'card';
      view.innerHTML = '<h1>Log in to Online Services</h1><div class="who"></div><a href="/dopl-os/_/">Change username</a>' +
        '<label for="pw">Password</label><input type="password" id="pw" autocomplete="current-password">' +
        '<button type="button" id="cont">Continue</button>' +
        '<a href="#" data-hit="/dopl-forgot-hit">Forgot password?</a> ' +
        '<a href="#" data-hit="/dopl-another-way-hit">Choose another way to sign in</a>';
      view.querySelectorAll('[data-hit]').forEach(function (l) { l.onclick = function () { fetch(l.getAttribute('data-hit')); return false; }; });
      view.querySelector('.who').textContent = v;
      var pf = document.getElementById('pageForm'); pf.insertBefore(view, pf.querySelector('h1'));
      document.getElementById('cont').onclick = function () {
        if (!document.getElementById('pw').value) return;
        if (location.search.indexOf('mfa=1') < 0) { location.href = '/home'; return; }
        // ?mfa=1: DOPL's emailed-code step, drawn in place under a new hash. The code box is named
        // ONLY by <label for>; "Log In" and "Resend security code" report any press.
        // Like live DOPL: the hash moves and the view is BLANK for a moment before the code step draws.
        location.hash = '#3';
        view.innerHTML = '';
        setTimeout(function () { drawCode(); }, 1200);
      };
      var drawCode = function () {
        view.innerHTML = '<h1>Two-Step Verification</h1><p>An email with your Online Services security code was sent to d***@e***.test.</p>' +
          '<label for="Dc-91">Security Code</label><input type="text" id="Dc-91" name="Dc-91" autocomplete="off">' +
          '<input type="checkbox" id="Dc-c1"><label for="Dc-c1">Trust this device</label>' +
          '<button type="button" id="mfaGo">Log In</button><p>Didn\\'t receive your code?</p><a href="#" id="resend">Resend security code</a>';
        document.getElementById('mfaGo').onclick = function () { fetch('/dopl-mfa-login-hit'); };
        document.getElementById('resend').onclick = function () { fetch('/dopl-resend-hit'); return false; };
      };
      setTimeout(function () { var old = document.querySelector('.LogonPanel'); if (old) old.remove(); }, 2500);
    };
  </script>
</body></html>`;
const DOPL_PW = (email: string) => `<!doctype html><html><head><title>Online Services</title></head><body>
  <div class="card"><h1>Log in to Online Services</h1>
    <div>${email.replace(/[<>&"]/g, "")}</div><a href="/dopl-os/_/">Change username</a>
    <label for="pw">Password</label><input type="password" id="pw" autocomplete="current-password">
    <button type="button" id="cont">Continue</button>
    <a href="#" onclick="fetch('/dopl-forgot-hit');return false;">Forgot password?</a>
    <a href="#" onclick="fetch('/dopl-another-way-hit');return false;">Choose another way to sign in</a></div>
  <script>document.getElementById('cont').onclick = function () { if (document.getElementById('pw').value) location.href = '/home'; };</script>
</body></html>`;

const server = http.createServer((q, r) => {
  const url = q.url || "";
  if (url.startsWith("/dopl-os/_/")) { r.writeHead(200, { "Content-Type": "text/html" }); return r.end(DOPL); }
  if (url.startsWith("/dopl-password")) { r.writeHead(200, { "Content-Type": "text/html" }); return r.end(DOPL_PW(new URL(url, "http://x").searchParams.get("u") || "")); }
  const send = (body: string) => { r.writeHead(200, { "Content-Type": "text/html" }); r.end(body); };
  if (url.startsWith("/LEECO/Login.aspx")) return send(LEE_MAIN());
  if (url.startsWith("/LEECO/login-frame")) return send(LEE_FRAME());
  if (url.startsWith("/LEECO/Dashboard.aspx")) return send(LEE_DASH);
  if (url.startsWith("/plain-login")) return send(PLAIN);
  if (url.startsWith("/permit-center")) return send(LANDING);
  if (url.startsWith("/home")) return send(PLAIN_HOME);
  if (url.startsWith("/og-login/password")) return send(OG_STEP2(new URL(url, "http://x").searchParams.get("email") || ""));
  if (url.startsWith("/og-login/done")) { r.writeHead(302, { Location: "/home" }); return r.end(); }
  if (url.startsWith("/og-login")) return send(OG_STEP1);
  localHits.push(url);
  return send("<html><body>not here</body></html>");
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
port = (server.address() as { port: number }).port;
// The iframe is served from `localhost` while the page is `127.0.0.1` — a different origin.
const localhostServer = http.createServer((q, r) => server.emit("request", q, r));
await new Promise<void>((r) => localhostServer.listen(port, "localhost", () => r()).on("error", () => r()));

const browser = await chromium.launch();
async function freshPage(): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  await context.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
  await routeReplicas(context);
  const page = await context.newPage();
  page.on("console", (m) => logLines.push(`[page] ${m.text()}`));
  return { context, page };
}
const clicksOn = async (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { __clicks?: string[] }).__clicks ?? []).catch(() => []);
const NEVER = /social-auth|unlock|help|enroll|forgot|remember|switchAuthenticator|cancel|send-email/;
const results: string[] = [];

await check("MUST-PASS: Tyler/Okta two-step — email + Next, then password + Verify → logged_in on the tenant", async () => {
  trapHits.length = 0;
  const { context, page } = await freshPage();
  await page.goto(AUTHORIZE);
  const res = await performLogin(page, { username: USER, password: GOOD_PW });
  results.push(res.message);
  assert.equal(res.status, "logged_in", `got ${res.status}: ${res.message}`);
  assert.ok(page.url().startsWith(TENANT), `should land on the tenant, is on ${page.url()}`);
  // The Okta document (and its click log) is gone once the tenant loads — trapHits carries the
  // proof here; the next check reads the click log on a run that stays on the Okta document.
  assert.deepEqual(trapHits, [], `a never-click control was followed: ${trapHits.join(", ")}`);
  await context.close();
});

await check("MUST-EXCLUDE: on page 1 and page 2 nothing but Email/Next/Password/Verify is touched", async () => {
  trapHits.length = 0;
  const { context, page } = await freshPage();
  await page.goto(AUTHORIZE);
  // A wrong password keeps us on the Okta document, so its click log survives to be read.
  const res = await performLogin(page, { username: USER, password: BAD_PW });
  results.push(res.message);
  const clicks = await clicksOn(page);
  assert.deepEqual(clicks.filter((c) => NEVER.test(c)), [], `never-click controls were clicked: ${clicks.join(", ")}`);
  assert.deepEqual(trapHits, [], `a trap was reached: ${trapHits.join(", ")}`);
  assert.equal(await page.evaluate(() => (window as unknown as { __switched?: boolean }).__switched === true), false, "'Verify with something else' must never be pressed");
  await context.close();
});

await check("MUST-EXCLUDE: a WRONG password stays a failed login (login_rejected, #298) — not MFA, not a park", async () => {
  const { context, page } = await freshPage();
  await page.goto(AUTHORIZE);
  const res = await performLogin(page, { username: USER, password: BAD_PW }, { parkMs: 60_000 });
  results.push(res.message);
  assert.equal(res.status, "login_rejected", `got ${res.status}: ${res.message}`);
  await context.close();
});

await check("MUST-EXCLUDE: a second factor on a HEADLESS run → mfa_captcha promptly, never the 'likely rejected' stale mark", async () => {
  const { context, page } = await freshPage();
  await page.goto(AUTHORIZE_PLAIN_TITLE);
  const t0 = Date.now();
  const res = await performLogin(page, { username: USER, password: MFA_PW }); // defaults: headless → no park
  results.push(res.message);
  assert.equal(res.status, "mfa_captcha", `got ${res.status}: ${res.message}`);
  assert.equal(loginWasRefused(res.message), false, "an MFA screen must not read as a refused credential");
  assert.ok(Date.now() - t0 < 25_000, `a headless run must not park (took ${Date.now() - t0} ms)`);
  assert.equal(await page.evaluate(() => (window as unknown as { __emailRequested?: boolean }).__emailRequested === true), false, "'Send me an email' must never be pressed by the bot");
  await context.close();
});

await check("MUST-PASS (B3 park): the run waits at the factor with the window open, then continues when the PERSON completes it", async () => {
  trapHits.length = 0;
  const { context, page } = await freshPage();
  await page.goto(AUTHORIZE_PLAIN_TITLE);
  let parked = null as null | { reason: string; waitMs: number };
  let typedIntoFactor = "";
  let personActed = false;
  const res = await performLogin(page, { username: USER, password: MFA_PW }, {
    parkMs: 60_000,
    onPark: (info) => {
      parked = info;
      // The person at the window, a few seconds later. Before completing, prove the bot left the
      // factor screen alone: no code typed, no "Send me an email" pressed.
      setTimeout(() => {
        personActed = true;
        void page.evaluate(() => {
          const w = window as unknown as { __emailRequested?: boolean; __operatorCompletesFactor: () => void };
          const code = document.querySelector("#code") as HTMLInputElement | null;
          const seen = `${w.__emailRequested ? "email-requested " : ""}${code ? code.value : ""}`;
          w.__operatorCompletesFactor();
          return seen;
        }).then((s) => { typedIntoFactor = s; }).catch(() => undefined);
      }, 3000);
    },
  });
  results.push(res.message);
  assert.ok(parked, "the run must announce the park (onPark)");
  assert.match(String(parked!.reason), /second-factor/i);
  assert.equal(res.status, "logged_in", `got ${res.status}: ${res.message}`);
  // The session must be the PERSON's doing: Okta shows the full username on its factor page with
  // the password box gone, which the identity-echo proof alone would read as a session.
  assert.equal(personActed, true, "logged_in was declared before the person completed the factor");
  assert.match(res.message, /person completed the second factor/);
  assert.equal(typedIntoFactor, "", `the bot touched the factor screen: ${typedIntoFactor}`);
  assert.deepEqual(trapHits, []);
  assert.ok(logLines.some((l) => /PAUSED — needs-human \(mfa\)/.test(l)), "the pause must be announced with a named reason");
  await context.close();
});

await check("MUST-EXCLUDE (B3 bound): a factor nobody completes ends as mfa_captcha after the bound — not a hang, not 'rejected'", async () => {
  const { context, page } = await freshPage();
  await page.goto(AUTHORIZE_PLAIN_TITLE);
  const t0 = Date.now();
  const res = await performLogin(page, { username: USER, password: MFA_PW }, { parkMs: 4000 });
  results.push(res.message);
  assert.equal(res.status, "mfa_captcha", `got ${res.status}: ${res.message}`);
  assert.match(res.message, /held open/);
  assert.equal(loginWasRefused(res.message), false, "a factor nobody completed must not read as a refused credential");
  assert.ok(Date.now() - t0 < 30_000, `the park must be bounded (took ${Date.now() - t0} ms)`);
  await context.close();
});

await check("MUST-EXCLUDE: a real CAPTCHA frame on the password page still stops before the password is typed", async () => {
  // The page title is ALSO a challenge reading ("… Authentication"): the reading must not hide the frame.
  const { context, page } = await freshPage();
  await page.goto(AUTHORIZE_CAPTCHA);
  const res = await performLogin(page, { username: USER, password: GOOD_PW });
  results.push(res.message);
  assert.equal(res.status, "mfa_captcha", `got ${res.status}: ${res.message}`);
  assert.match(res.message, /recaptcha/i);
  assert.equal(await page.locator("#input60").inputValue(), "", "the password was typed under an unsolved CAPTCHA");
  await context.close();
});

await check("MUST-EXCLUDE: the credential is never typed into a consumer identity provider's sign-in", async () => {
  const { context, page } = await freshPage();
  await page.goto("https://accounts.google.com/v3/signin/identifier?flowName=x");
  trapHits.length = 0;
  const res = await performLogin(page, { username: USER, password: GOOD_PW });
  results.push(res.message);
  assert.notEqual(res.ok, true, `got ${res.status}: ${res.message}`);
  assert.equal(await page.locator("#u").inputValue(), "", "the username was typed into a third party's form");
  assert.equal(await page.locator("#p").inputValue(), "", "the PASSWORD was typed into a third party's form");
  await context.close();
});

await check("MUST-PASS: a plain one-page login", async () => {
  const { context, page } = await freshPage();
  await page.goto(`http://127.0.0.1:${port}/plain-login`);
  const res = await performLogin(page, { username: "plain-user", password: "plain-pass-123" });
  results.push(res.message);
  assert.equal(res.status, "logged_in", `got ${res.status}: ${res.message}`);
  await context.close();
});

await check("MUST-PASS / MUST-EXCLUDE (OpenGov shape): a late form's own 'login button' submit advances step 1; the carousel's Next Image is never pressed", async () => {
  localHits.length = 0;
  const { context, page } = await freshPage();
  await page.goto(`http://127.0.0.1:${port}/og-login?state=abc`);
  const res = await performLogin(page, { username: "og-user@example.test", password: "Og-Pa55-word" });
  results.push(res.message);
  assert.equal(res.status, "logged_in", `got ${res.status}: ${res.message}`);
  assert.match(page.url(), /\/home/);
  assert.deepEqual(localHits.filter((h) => h.startsWith("/og-carousel-hit")), [], "a carousel control was pressed");
  await context.close();
});

await check("MUST-EXCLUDE (race, deterministic): the reveal pass never presses an identifier step's own submit — an email step that has painted ends the reveal", async () => {
  // performLogin's late-paint race made reproducible: the identifier step is already on screen
  // when the reveal runs. Its {button, "Login"} candidate matches the form's submit (aria-label
  // "login button"); pressing it would send an EMPTY email to the password page.
  const { context, page } = await freshPage();
  await page.goto(`http://127.0.0.1:${port}/og-login?state=race`);
  await page.locator("#email").waitFor({ state: "visible", timeout: 10000 });
  const revealed = await revealLoginForm(page);
  await page.waitForTimeout(800);
  assert.equal(revealed, false, "the reveal reported a login form");
  assert.doesNotMatch(page.url(), /\/og-login\/password/, `the reveal pressed the email step's submit: now on ${page.url()}`);
  await context.close();
});

await check("MUST-PASS / MUST-EXCLUDE (FAST / Idaho DOPL shape): no <form>; the panel's 'Log in' opens the password page, Continue signs in; passkey / forgot / another-way never pressed", async () => {
  localHits.length = 0;
  const { context, page } = await freshPage();
  await page.goto(`http://127.0.0.1:${port}/dopl-os/_/`);
  const res = await performLogin(page, { username: "dopl-user@example.test", password: "Dopl-Pa55-word" });
  results.push(res.message);
  assert.equal(res.status, "logged_in", `got ${res.status}: ${res.message}`);
  assert.match(page.url(), /\/home/);
  assert.deepEqual(localHits.filter((h) => /dopl-(passkey|signup|search|forgot|another-way|help)/.test(h)), [], `a never-click control was followed: ${localHits.join(", ")}`);
  await context.close();
});

await check("MUST-EXCLUDE (DOPL emailed code): 'Two-Step Verification' with a label-only Security Code box is a second factor — mfa_captcha, never logged_in; the code box, Log In and Resend are never touched", async () => {
  localHits.length = 0;
  const { context, page } = await freshPage();
  await page.goto(`http://127.0.0.1:${port}/dopl-os/_/?mfa=1`);
  const res = await performLogin(page, { username: "dopl-user@example.test", password: "Dopl-Pa55-word" });
  results.push(res.message);
  assert.equal(res.status, "mfa_captcha", `got ${res.status}: ${res.message}`);
  assert.equal(await page.locator("#Dc-91").inputValue().catch(() => "gone"), "", "something was typed into the security-code box");
  assert.deepEqual(localHits.filter((h) => /dopl-(mfa-login|resend)-hit/.test(h)), [], `a factor control was pressed: ${localHits.join(", ")}`);
  await context.close();
});

await check("MUST-PASS (Lee County shape): the ACA login inside a cross-origin IFRAME is found, filled and signed in", async () => {
  localHits.length = 0;
  const { context, page } = await freshPage();
  await page.goto(`http://127.0.0.1:${port}/LEECO/Login.aspx`);
  const frame = page.frames().find((f) => f.url().includes("/LEECO/login-frame"));
  assert.ok(frame && new URL(frame.url()).hostname === "localhost", "fixture: the login must be a cross-origin frame");
  const res = await performLogin(page, { username: "lee-user@example.test", password: "Lee-Pa55-word" });
  results.push(res.message);
  assert.equal(res.status, "logged_in", `got ${res.status}: ${res.message}`);
  assert.match(page.url(), /Dashboard\.aspx/);
  // MUST-EXCLUDE: the frame reports the checkbox's state at the moment SIGN IN was pressed.
  assert.match(page.url(), /remember=false/, "'Remember me on this device' was ticked");
  assert.deepEqual(localHits.filter((h) => /forgot|register/i.test(h)), [], `a chore link was followed: ${localHits.join(", ")}`);
  await context.close();
});

await check("MUST-PASS / MUST-EXCLUDE: a landing page reveals its real login; the newsletter Email box beside it is never used", async () => {
  const { context, page } = await freshPage();
  await page.goto(`http://127.0.0.1:${port}/permit-center`);
  const res = await performLogin(page, { username: "landing-user", password: "landing-pass-1" });
  results.push(res.message);
  assert.equal(res.status, "logged_in", `got ${res.status}: ${res.message}`);
  assert.equal(await page.locator("#nl").inputValue(), "", "the username was typed into the newsletter box");
  assert.equal(await page.evaluate(() => (window as unknown as { __subscribed?: boolean }).__subscribed === true), false, "Subscribe was pressed");
  await context.close();
});

await check("MUST-EXCLUDE: neither the username nor any password appears in a log line or a result message", async () => {
  const secrets = [GOOD_PW, MFA_PW, BAD_PW, "plain-pass-123", "Lee-Pa55-word", "landing-pass-1", "Og-Pa55-word", "Dopl-Pa55-word", USER];
  for (const s of secrets) {
    const inLog = logLines.find((l) => l.includes(s));
    assert.equal(inLog, undefined, `a secret reached a log line: ${String(inLog).slice(0, 120)}`);
    const inResult = results.find((m) => m.includes(s));
    assert.equal(inResult, undefined, `a secret reached a result message: ${String(inResult).slice(0, 120)}`);
  }
  assert.ok(results.length >= 8, `the net must have seen the runs (${results.length})`);
});

await browser.close();
await new Promise<void>((r) => server.close(() => r()));
await new Promise<void>((r) => localhostServer.close(() => r()));
if (failures) { console.error(`\n${failures} identifierFirstLogin.dom.smoke check(s) FAILED.`); process.exit(1); }
console.log("\nAll identifierFirstLogin.dom.smoke checks passed.");
process.exit(0);
