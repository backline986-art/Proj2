// FAIL-CLOSED ROUTE REGISTRY.
//
// Tenant isolation is only as good as the newest route. The guards in server.ts cover
// whole path prefixes, so most new routes inherit scoping automatically — but a route
// added at a NEW top-level path (say /api/invoices) would be reachable by every tenant
// with no scoping at all, and nothing would say so.
//
// This test enumerates every route registered in server.ts and requires each one to be
// accounted for: either it sits under a path-mounted scope guard, or it is a list/global
// route whose handler is known to take a tenant filter, or it is deliberately unscoped
// and named here WITH A REASON. A new route matching none of those fails this test.
//
// It reads the source rather than booting the app, so it stays fast and has no ports,
// no database, and no ordering dependence on the rest of the suite.
// Run: tsx backend/test/routeScope.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const SERVER = path.resolve(process.cwd(), "backend/src/server.ts");
const source = fs.readFileSync(SERVER, "utf8");

let failures = 0;
const run = (label: string, ok: boolean, detail = "") => {
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};

// Every app.<verb>("<path>" registration, including the multi-line express.raw forms.
const ROUTE_RE = /app\.(get|post|put|delete|patch)\(\s*(?:\[)?\s*"([^"]+)"/g;
const routes: Array<{ verb: string; path: string }> = [];
for (const m of source.matchAll(ROUTE_RE)) routes.push({ verb: m[1], path: m[2] });
const apiRoutes = routes.filter((r) => r.path.startsWith("/api/"));

// ---------------------------------------------------------------------------
// 1. Path prefixes covered by a scope guard registered with app.use(...).
//    Parsed from the source so this test tracks the guards rather than duplicating them.
// ---------------------------------------------------------------------------
const GUARD_RE = /app\.use\("(\/api\/[^"]+)",\s*(?:child)?[sS]copeGuard\(/g;
const guardedPrefixes = [...source.matchAll(GUARD_RE)].map((m) => m[1].replace(/\/:id$/, ""));
run("scope guards are registered", guardedPrefixes.length >= 5, `found ${JSON.stringify(guardedPrefixes)}`);

// ---------------------------------------------------------------------------
// 2. Routes that are NOT under a guard and must therefore be justified.
//
//    Each entry needs a reason. Adding a route here is a deliberate act that shows up
//    in review — which is the point.
// ---------------------------------------------------------------------------
const UNSCOPED_BY_DESIGN: Record<string, string> = {
  // Public, token-authorized. The token IS the capability; scoping by session would
  // break the whole point (a homeowner has no login).
  "/api/public/status/:token": "tokenized public status page",
  "/api/public/review/:token": "tokenized shared review report",
  // The one-time secure credential link (onboarding guide S4). Unscoped BY DESIGN: the
  // customer supplying the logins has no account here. The TOKEN is the authorization and it
  // is stronger than the siblings above - single-use (spent on first successful submit),
  // expiring (72h default), write-only (the GET reveals only which portals we asked about,
  // never anything submitted), and it can only write credentials for the portals the request
  // itself named. An unknown, spent and expired token all return the SAME message so a prober
  // learns nothing. See backend/src/credentialRequests.ts and credentialRequest.test.ts.
  "/api/public/credential-request/:token": "one-time, expiring, write-only credential drop box - the token IS the authorization",
  "/api/intake/:token": "tokenized public client intake link",
  // #731: a document the link asked for (the bill). The token resolves to ONE request and through it
  // ONE project; the file attaches to that project under its own client and org, only in a box the
  // request asked for, read through the portal page's capped background read (intakeMissingBill.test).
  "/api/intake/:token/documents": "tokenized intake link upload - token resolves to one project; only the boxes that request asked for",
  // The per-CLIENT tracker. Unscoped by session for the same reason as its siblings — the solar
  // company has no login here (onboarding guide S8) — but the token resolves to exactly one
  // clients.id and every query below it filters on that id, so the token IS the tenancy
  // boundary rather than merely bypassing one. Asserted in clientPortal.test.ts, which fails if
  // another company's project reaches the payload. Note this token is STABLE and unrotatable by
  // design, so it is a permanent bearer credential for one company's project list.
  "/api/public/portal/:token": "tokenized per-client tracking page - the token resolves to one client_id and filters on it",
  "/api/public/portal/:token/upload": "Send a new job screen info - the token resolves to one client_id; returns only whether uploads are open and that client's name",
  "/api/public/portal/:token/jobs": "Send a new job - token resolves to one client_id; files run through email intake's pipeline under that client and its org, capped per day",
  // Prepaid credits (accountCredits.ts, stripeCredits.ts). The token resolves to ONE client: the page
  // reads only that client's balance and its org's active packages, and checkout starts a purchase for
  // that client only (asserted in accountCredits.test.ts).
  "/api/public/portal/:token/credits": "tokenized Account credits page - token resolves to one client_id; that client's balance and its org's packages",
  "/api/public/portal/:token/credits/checkout": "starts a Stripe Checkout for the token's client only; off unless STRIPE_CHECKOUT=1; no card data reaches Keelix",
  // Stripe has no session: the signature over the raw body (STRIPE_WEBHOOK_SECRET) IS the authorization;
  // a purchase is credited only when the event's session is the one that purchase created.
  "/api/public/billing/stripe/webhook": "Stripe-signed events only (HMAC over the raw body, 5-minute tolerance); unset secret = 404",
  // The client's own Company setup page (clientOnboarding.ts). Unscoped by session for the same reason
  // as its siblings (the company has no login), but the token resolves to exactly ONE clients.id (only
  // its SHA-256 is stored) and every read and write below it touches only that client's rows: so the
  // token IS the tenancy boundary. Revocable, expiring (404 for a bad, expired or revoked token, one
  // message), rate-limited (publicRateLimit.ts), and WRITE-THROUGH-NOTHING: every answer lands as a
  // "client-supplied" proposal that a named staff person must accept before the client record changes.
  // It never takes a password (refused by key and by shape); portal logins go through the one-time
  // credential link above. Asserted in clientOnboarding.test.ts (one client's token can neither read
  // nor write another's; expiry and revoke; the secret refusal; no write before accept).
  "/api/public/onboarding/:token": "tokenized Company setup page - token resolves to one client_id; read-only view of that client",
  "/api/public/onboarding/:token/draft": "Company setup draft save - token-scoped to one client; writes only that link's draft",
  "/api/public/onboarding/:token/submit": "Company setup submit - token-scoped; writes only proposals that wait for a staff accept",
  "/api/public/onboarding/:token/portal-logins": "hands off to the unchanged one-time credential link for the token's client - no login passes through",
  "/api/public/onboarding/:token/files": "Company setup certificate upload - token-scoped, type and size capped, never sent to a model",
  "/api/public/onboarding/:token/files/:fileId": "removes one of that link's own uploads - token-scoped to its link and client",

  // Auth surface — must be reachable before you have an identity.
  "/api/auth/login": "establishes the session",
  "/api/auth/logout": "ends the session",
  "/api/auth/me": "reports the current session",
  // Self-service password change (#431). Under /api/auth/, which the sign-in gate lets through,
  // so the handler itself refuses a request with no session (asserted below) and only ever
  // touches the signed-in user's own row.
  "/api/auth/password": "self-service: the handler requires a session and changes only that user's own password",
  // "Sign out everywhere" (#432). Same shape as /api/auth/password: the handler refuses a request
  // with no session (asserted below) and bumps only the signed-in user's own session version.
  "/api/auth/logout-everywhere": "self-service: the handler requires a session and ends only that user's own sessions",
  // Recorder tokens (#433). Under /api/auth/ like the password change, so each handler is the gate
  // (requireRecorderTokenOwner: a session, never a recorder token) and reads/writes only the
  // caller's OWN tokens; another person's token id is a 404 inside recorderTokens.ts.
  "/api/auth/recorder-tokens": "self-service: requireRecorderTokenOwner requires a session; lists/mints only the caller's own tokens",
  "/api/auth/recorder-tokens/:id": "self-service: requireRecorderTokenOwner requires a session; revokeRecorderToken 404s on another person's token",

  // Staff logins (#431): admin-gated (requireStaffAdmin = sign-in on + requireAdmin) and scoped
  // INSIDE staffLogins.ts to the acting admin's own org, where another org's id is a 404.
  // Each route is asserted below to call requireStaffAdmin; staffLogins.test.ts boots the
  // server and proves the 404.
  "/api/staff/logins": "admin-gated; listStaffLogins reads only the admin's own org",
  "/api/staff/logins/:id/password": "admin-gated; resetStaffPassword 404s on an id outside the admin's org",
  "/api/staff/logins/:id/active": "admin-gated; setStaffLoginActive 404s on an id outside the admin's org",

  // Org/licence administration. Gated by requireAdmin (role + autopilot entitlement),
  // which is a stronger check than org scoping.
  "/api/orgs": "admin-gated org administration",
  "/api/orgs/:id/users": "admin-gated org administration",
  "/api/orgs/:id/api-keys": "admin-gated org administration",
  "/api/orgs/:id/products": "admin-gated licence administration",
  "/api/products": "admin-gated product registry",
  "/api/admin/backup": "admin-gated operations",
  "/api/admin/backups": "admin-gated operations",
  "/api/admin/cec-sync": "admin-gated operations",
  "/api/diagnostics": "admin-gated operations",

  // Deliberately SHARED knowledge. A jurisdiction's code cycle or an AHJ's portal quirk
  // is the product's core asset and is learned once for everyone. Reachable only by
  // autopilot-entitled orgs via the licensing gate. See CLAUDE.md.
  "/api/knowledge-base": "shared knowledge base (see CLAUDE.md shared-knowledge policy)",
  "/api/code-profiles": "shared jurisdiction code profiles",
  "/api/ahj-forms": "shared AHJ form registry",
  "/api/ahj-templates": "shared AHJ form templates",
  "/api/portal-recipes": "shared portal automation recipes",
  "/api/info-page-passes": "shared verified information pages (#344, rule-1 4(b) one-request pass): places, names and dates only — no page text, no hash of a value, no verifier; its may-have-filed warnings (round 3) name only the projects in the caller's own org (reqOrgFilter); verification happens under /api/projects/:id; withdraw is same-origin and superadmin-gated",
  "/api/kb": "shared knowledge base",
  "/api/cec-equipment": "shared CEC equipment listings",

  // Stateless tools — no tenant data at rest, gated by product entitlement.
  "/api/tools": "stateless form-filler tool; holds no tenant data",
  "/api/review": "review gate; rows are org-scoped inside reviewSubject.ts",

  // Health/infra.
  "/health": "liveness probe",
  "/api/events": "SSE stream; per-subscriber org filtering lives in events.ts",

  // Accounted for by other means than a path guard.
  "/api/jobs/:id": "handler asserts job.orgId is in scope",
  "/api/signatures/:id/default": "handler passes requestScope().orgId to setDefaultSignature",
  "/api/signatures/:id": "handler passes requestScope().orgId to deleteSignature",
  "/api/signatures/:id/image": "handler passes reqOrgFilter to getSignatureImage",
  "/api/communications": "subject id arrives in the body; checked with assertRefInScope",
  "/api/learn-runs": "portal debug bundles are operator artifacts; admin-gated",

  // Learns into the SHARED knowledge base, but each scan IS a tenant row: /scan and
  // /upload-zip stamp the caller's org on the folder_scan job (its historical-failure rows
  // land under the job's org), and GET /jobs lists through reqOrgFilter (#276).
  // The bulk job-folder drop (#538) lives here too: its client must be in the caller's org (404
  // otherwise), its folder jobs are stamped with that client's org, and GET /job-drops lists through
  // reqOrgFilter (bulkJobDrop.test).
  "/api/batch-import": "folder_scan and bulk_job_folder jobs stamped with the caller's (client's) org; lists via reqOrgFilter",

  // Operator-level integrations and global background triggers. Reachable only by
  // autopilot-entitled orgs; in the service-bureau model that is the operator alone.
  "/api/gmail": "operator-level mail integration",
  "/api/imap": "operator-level mail integration",
  "/api/email-tracker/sources": "creates a source stamped with the caller's org",
  "/api/email-tracker/run": "takes the org from the session, never the body",
  // Unmatched mail (#474): each row carries its own org (stamped from the source row); attach and
  // not-a-job read through reqOrgFilter and 404 a row outside it (unmatchedRowInScope), and attach
  // 404s a job outside the row's org (emailUnmatched.test boots no server: it calls the same functions).
  "/api/email-tracker/unmatched/:id/attach": "rows carry their own org; reqOrgFilter, 404 outside it; the job must be in the row's org",
  "/api/email-tracker/unmatched/:id/not-a-job": "rows carry their own org; reqOrgFilter, 404 outside it",
  // Email-in intake (#489): each row is stamped with its client's org (else the polling source's)
  // and the handlers 404 a row outside reqOrgFilter (emailIntake.rowInScope; emailIntake.test).
  "/api/email-intake": "rows carry their client's org; handlers read through reqOrgFilter and 404 outside it",
  // A person's "check now" (#160): POST-only, so not in SCOPED_LIST_ROUTES (GET); the handlers'
  // reqOrgFilter is asserted by name below.
  "/api/permit-monitor/run": "check-now click; reads only the caller's org's targets (reqOrgFilter, asserted below)",
  "/api/nem-monitor/run": "check-now click; reads only the caller's org's targets (reqOrgFilter, asserted below)",
  "/api/portal-pauses": "global automation kill-switches",
  "/api/users/:id": "role changes are authorized inside updateUser against the session actor",

  // Stateless: takes a payload, returns a result, stores nothing.
  "/api/parser": "stateless parse/extract; holds no tenant data",
  "/api/billing": "the org's own price list (#187): every handler reads the org from requestScope(db, req).orgId, never the body; setting a price is admin-gated, named and audited",
  "/api/quickbooks": "one QuickBooks company per org (#701): every handler reads the org from requestScope(db, req).orgId, never the body; the OAuth callback binds the org only through a single-use, expiring state minted by a named person of that org; connect/disconnect/settings are admin-gated",
};

// Routes whose handler takes an explicit tenant filter. Checked by name against the
// source so a handler that stops passing one is caught.
const SCOPED_LIST_ROUTES: Record<string, string> = {
  "/api/projects": "reqOrgFilter",
  "/api/clients": "reqOrgFilter",
  "/api/users": "reqOrgFilter",
  "/api/users/workload": "reqOrgFilter",
  "/api/email-tracker": "reqOrgFilter",
  "/api/email-tracker/unmatched": "reqOrgFilter",
  "/api/email-intake": "reqOrgFilter",
  "/api/customers": "reqOrgFilter",
  "/api/kpi": "reqOrgFilter",
  "/api/corrections/overdue": "reqOrgFilter",
  "/api/jobs": "reqOrgFilter",
  "/api/signatures": "reqOrgFilter",
  "/api/ops-actions": "reqOrgFilter",
  "/api/ops-report": "reqOrgFilter",
  "/api/fee-accuracy": "reqOrgFilter",
  // Open portal windows (owner process review 2026-12-01): a read; only windows whose project is in
  // the caller's org (a projectless window only to an unscoped caller) — portalWindows.test.ts.
  "/api/portal-windows": "reqOrgFilter",
  // Destinations to confirm (owner 2026-11-10): the org's open jobs' unverified filing doors; a read.
  "/api/filing-destinations": "reqOrgFilter",
  // Go-live check (owner 2026-11-10): admin-gated; process settings as set/not set, the org's own counts.
  "/api/go-live": "reqOrgFilter",
  // Late invoices (#199): the org's own sent invoices past due; a read.
  "/api/billing/overdue": "reqOrgFilter",
  // Agency follow-ups (owner 2026-12-04): the org's own filings in review and their follow-ups; a read.
  "/api/review-followups": "reqOrgFilter",
};

const topLevel = (p: string): string => {
  const parts = p.split("/").filter(Boolean); // ["api", "projects", ":id", ...]
  return parts.length >= 2 ? `/${parts[0]}/${parts[1]}` : `/${parts.join("/")}`;
};

const unaccounted: string[] = [];
for (const route of apiRoutes) {
  const underGuard = guardedPrefixes.some((g) => route.path.startsWith(`${g}/`));
  if (underGuard) continue;
  if (route.path in UNSCOPED_BY_DESIGN) continue;
  if (route.path in SCOPED_LIST_ROUTES) continue;
  if (topLevel(route.path) in UNSCOPED_BY_DESIGN) continue;
  // Anything under a guarded root that isn't the bare collection is covered above;
  // the bare collection itself must be a declared scoped list.
  unaccounted.push(`${route.verb.toUpperCase()} ${route.path}`);
}

run(
  "every /api route is either guarded, declared scoped, or justified as unscoped",
  unaccounted.length === 0,
  unaccounted.length
    ? `${unaccounted.length} unaccounted route(s):\n           ${unaccounted.join("\n           ")}\n\n` +
      `         Add a scope guard in server.ts, or declare it in this test's\n` +
      `         UNSCOPED_BY_DESIGN map with a one-line reason.`
    : "",
);

// Child guards must stay registered.
for (const expected of ["/api/corrections", "/api/portal-runs"]) {
  run(`${expected}/:id is behind a child scope guard`, guardedPrefixes.includes(expected), `guards: ${guardedPrefixes.join(", ")}`);
}

// #340 — stopping a running stage sits UNDER the portal-runs child guard (another tenant's run
// 404s before the handler runs), never at a new top-level path.
run(
  "POST /api/portal-runs/:id/cancel exists and is under the /api/portal-runs child scope guard",
  apiRoutes.some((r) => r.verb === "post" && r.path === "/api/portal-runs/:id/cancel") && guardedPrefixes.includes("/api/portal-runs"),
  `routes: ${apiRoutes.filter((r) => r.path.includes("portal-runs")).map((r) => r.path).join(", ")}`,
);

// The declared list routes must still actually pass a filter. Matched on the handler
// body between this route and the next app.<verb>( registration, so a long handler
// (the project list is ~12 lines) is still covered.
for (const [routePath, helper] of Object.entries(SCOPED_LIST_ROUTES)) {
  const start = source.indexOf(`app.get("${routePath}"`);
  const body = start < 0 ? "" : source.slice(start, source.indexOf("\napp.", start + 10));
  run(`GET ${routePath} passes a tenant filter`, body.includes(helper), `expected ${helper} in:\n${body.slice(0, 300)}`);
}

// The check-now clicks (#160) read every active target of their kind NOW — only the caller's org's.
for (const routePath of ["/api/permit-monitor/run", "/api/nem-monitor/run"]) {
  const start = source.indexOf(`app.post("${routePath}"`);
  const body = start < 0 ? "" : source.slice(start, source.indexOf("\napp.", start + 10));
  run(`POST ${routePath} checks only the caller's org`, /runPermitChecksNow\(db,[^)]*reqOrgFilter\(db,\s*req\)\)/.test(body), `expected runPermitChecksNow(db, …, reqOrgFilter(db, req)) in:\n${body.slice(0, 300)}`);
}

// The two highest-traffic project routes, asserted explicitly rather than by prefix.
run(
  "GET /api/projects scopes the list by org",
  /getProjectList\(db,\s*\{[^}]*orgId:\s*reqOrgFilter/.test(source),
  "expected getProjectList(db, { ..., orgId: reqOrgFilter(db, req) })",
);
// The org must come from the REQUEST, never from a default. Checked against the handler
// body rather than the whole file so a matching call elsewhere cannot satisfy it, and
// written to accept the scope being hoisted into a local — the create route now also needs
// it for the client gate (POST /api/projects requires a clientId that exists in the
// CALLER'S OWN org), and demanding one exact spelling would have forced the route to
// resolve the same cached scope twice just to keep a regex happy.
{
  const start = source.indexOf('app.post("/api/projects"');
  const handler = start < 0 ? "" : source.slice(start, source.indexOf('app.put("/api/projects/:id"', start));
  const inlineOrg = /createProject\(db,\s*payload,\s*requestScope\(db,\s*req\)\.orgId\)/.test(handler);
  const hoistedOrg = /const\s+scope\s*=\s*requestScope\(db,\s*req\)\s*;/.test(handler)
    && /createProject\(db,\s*payload,\s*scope\.orgId\)/.test(handler);
  run(
    "POST /api/projects stamps the caller's org",
    Boolean(handler) && (inlineOrg || hoistedOrg),
    "expected createProject(db, payload, <the request's own org>) — either requestScope(db, req).orgId inline, or a `const scope = requestScope(db, req)` hoisted in the same handler",
  );
  run(
    "POST /api/projects refuses a client-less create",
    /if \(!clientId\)[\s\S]{0,400}HttpError\(400/.test(handler),
    "the create route no longer refuses a project with no clientId — every filing carries the client's CCB licence, and a client-less project cannot be staged",
  );
  run(
    "POST /api/projects resolves the client WITHIN the caller's org",
    /orgClause\(orgFilter\(scope\)[\s\S]{0,300}FROM clients WHERE id = \?\$\{clause\}/.test(handler),
    "the create route looks up the client unscoped — a tenant could bind its project to another tenant's client",
  );
}

// THE ONE ROUTE THAT WRITES `projects.status` BY HAND, named explicitly.
//
// It is already accounted for above by the /api/projects prefix — which is the rule working as
// designed, and why it needed no exemption. Named here anyway because of what it does: an
// operator override moves a project's lifecycle position with no pipeline event behind it, so
// if it were ever moved to a top-level path of its own (/api/status/:id, say) it would keep
// working, keep passing its own tests, and quietly lose its tenancy scoping. The generic check
// would then pass too, by listing it as unaccounted only until someone added an exemption line.
run(
  "the operator status override lives under /api/projects/:id, where the tenancy guard is mounted",
  apiRoutes.some((r) => r.verb === "post" && r.path === "/api/projects/:id/status"),
  `POST /api/projects/:id/status is not registered at that path: ${JSON.stringify(apiRoutes.filter((r) => r.path.endsWith("/status")))}`,
);

// THE PERMIT-PROCESS LOOKUP'S READ / VERIFY / REFRESH (#560) write SHARED knowledge (one AHJ's row
// serves every tenant) on a person's word, keyed by the project's own AHJ. Each must stay under
// /api/projects/:id, behind its tenancy guard, so a caller can only reach the row of an AHJ one of its
// own projects names (out of scope is the guard's 404); a move to a top-level path such as
// /api/permit-process would lose that silently.
for (const [verb, routePath] of [["get", "/api/projects/:id/permit-process"], ["put", "/api/projects/:id/permit-process/verify"], ["post", "/api/projects/:id/permit-process/refresh"]] as const) {
  run(
    `${verb.toUpperCase()} ${routePath} is registered under the /api/projects/:id tenancy guard`,
    apiRoutes.some((r) => r.verb === verb && r.path === routePath) && guardedPrefixes.includes("/api/projects"),
    `routes: ${JSON.stringify(apiRoutes.filter((r) => r.path.includes("permit-process")))}; guards: ${guardedPrefixes.join(", ")}`,
  );
  const start = source.indexOf(`app.${verb}("${routePath}"`);
  const body = start < 0 ? "" : source.slice(start, source.indexOf("\napp.", start + 10));
  run(`${verb.toUpperCase()} ${routePath} reads the project through getProjectDetail first (404 out of scope)`, /getProjectDetail\(db, /.test(body), body.slice(0, 300));
}

// STAFF LOGINS (#431). Exempted above by name, so assert what the exemption leans on: every
// /api/staff route goes through requireStaffAdmin, and the self-service change refuses a
// request with no session (it sits under /api/auth/, which the sign-in gate waves through).
{
  const staffRoutes = apiRoutes.filter((r) => r.path.startsWith("/api/staff"));
  run("the staff-login routes are registered", staffRoutes.length >= 4, JSON.stringify(staffRoutes));
  for (const route of staffRoutes) {
    const start = source.indexOf(`app.${route.verb}("${route.path}"`);
    const body = start < 0 ? "" : source.slice(start, source.indexOf("\napp.", start + 10));
    run(`${route.verb.toUpperCase()} ${route.path} is admin-gated`, /requireStaffAdmin\(req\)/.test(body), body.slice(0, 300));
  }
  run(
    "requireStaffAdmin runs requireAdmin and refuses when sign-in is off",
    /function requireStaffAdmin\(req: Request\)[\s\S]{0,300}!AUTH_ENABLED[\s\S]{0,200}requireAdmin\(req\)/.test(source),
    "requireStaffAdmin must check AUTH_ENABLED and call requireAdmin",
  );
  for (const selfRoute of ["/api/auth/password", "/api/auth/logout-everywhere"]) {
    const start = source.indexOf(`app.post("${selfRoute}"`);
    const body = start < 0 ? "" : source.slice(start, source.indexOf("\napp.", start + 10));
    run(
      `POST ${selfRoute} refuses without a session`,
      /const user = currentUser\(db, req\);\s*if \(!user\) throw new HttpError\(401/.test(body),
      body.slice(0, 300),
    );
  }
}

// RECORDER TOKENS (#433). Exempted above by name: every /api/auth/recorder-tokens route goes
// through requireRecorderTokenOwner, which refuses with sign-in off and without a session, and
// refuses a request a recorder token authenticated.
{
  const tokenRoutes = apiRoutes.filter((r) => r.path.startsWith("/api/auth/recorder-tokens"));
  run("the recorder-token routes are registered", tokenRoutes.length >= 3, JSON.stringify(tokenRoutes));
  for (const route of tokenRoutes) {
    const start = source.indexOf(`app.${route.verb}("${route.path}"`);
    const body = start < 0 ? "" : source.slice(start, source.indexOf("\napp.", start + 10));
    run(`${route.verb.toUpperCase()} ${route.path} requires the token's owner session`, /requireRecorderTokenOwner\(req\)/.test(body), body.slice(0, 300));
  }
  // The routes a recorder token reaches (recorderTokens.RECORDER_ROUTES) are exactly four, each an
  // existing registration in server.ts under the same verb. A renamed route must take its entry
  // along; a fifth entry is a widening of what a token reaches and shows up here in review.
  const tokenSource = fs.readFileSync(path.resolve(process.cwd(), "backend/src/recorderTokens.ts"), "utf8");
  const reach = [...tokenSource.matchAll(/\{ method: "([A-Z]+)", route: "([^"]+)", pattern:/g)].map((m) => ({ verb: m[1].toLowerCase(), path: m[2] }));
  run(
    "a recorder token reaches exactly the four recorder routes",
    JSON.stringify(reach.map((r) => `${r.verb} ${r.path}`).sort()) === JSON.stringify([
      "get /api/projects/:id/staging-field-values",
      "post /api/portal-recipes/:id/suggest-bindings",
      "post /api/portal-recipes/record",
      "put /api/portal-recipes/:id/steps",
    ]),
    JSON.stringify(reach),
  );
  for (const r of reach) {
    run(`recorder route ${r.verb.toUpperCase()} ${r.path} is registered in server.ts`, apiRoutes.some((a) => a.verb === r.verb && a.path === r.path), "");
  }
  run(
    "requireRecorderTokenOwner refuses with sign-in off, without a session, and for a recorder-token principal",
    /function requireRecorderTokenOwner\(req: Request\)[\s\S]{0,200}!AUTH_ENABLED[\s\S]{0,250}currentUser\(db, req\);\s*if \(!user \|\| recorderPrincipal\(req\)\) throw new HttpError\(401/.test(source),
    "requireRecorderTokenOwner must check AUTH_ENABLED, require currentUser, and refuse a recorderPrincipal",
  );
}

// THE SERVICE-AREA DESTINATION TWINS (filingDestinationProposals.serviceAreaDecisionJob): they write a
// person-verified door from a client's service area, so they must sit under the client scope guard —
// another org's client is a 404 before the handler runs (pinned over HTTP in tenancy.test). Exactly three.
{
  const twins = apiRoutes.filter((r) => r.path.startsWith("/api/clients/:id/service-area/"));
  run(
    "the service-area destination twins are exactly three, all under /api/clients/:id",
    JSON.stringify(twins.map((r) => `${r.verb} ${r.path}`)) === JSON.stringify([
      "put /api/clients/:id/service-area/filing-destinations",
      "post /api/clients/:id/service-area/filing-destinations/reject",
      "delete /api/clients/:id/service-area/filing-destinations/reject",
    ]) && guardedPrefixes.includes("/api/clients"),
    JSON.stringify(twins),
  );
}

// The guards must not have been quietly removed.
for (const expected of ["/api/projects", "/api/clients", "/api/customers"]) {
  run(`${expected}/:id is behind a scope guard`, guardedPrefixes.includes(expected), `guards: ${guardedPrefixes.join(", ")}`);
}

console.log(`\nrouteScope: ${apiRoutes.length} API routes checked`);
console.log(failures === 0 ? "routeScope: all checks passed" : `routeScope: ${failures} FAILURE(S)`);
if (failures > 0) process.exit(1);
