// EVERY CLIENT LINK A PERSON COPIES CARRIES THE DEAD-LINK WARNING (process review 2026-12-01, "make client links work").
//
// The company setup link (clientOnboarding.ts) told staff "Do not send this yet" when PUBLIC_BASE_URL
// could not carry a client link. The company tracker link (POST /api/clients/:id/portal-link) and the
// one-time login request (POST /api/clients/:id/credential-requests) handed out a link with no check at
// all — so staff copied http://localhost/... links to clients. Pinned here:
//   (a) the one helper (clientLinkForStaff): a problem for an unset / localhost / private base, null for
//       a public one, and the link itself is never changed;
//   (b) THE REAL ROUTES, on a booted server with PUBLIC_BASE_URL unset: both answer linkProblem;
//   (c) the dashboard's status line says "Do not send this yet" when a problem comes back, and the
//       usual copy-and-share line when none does.
// The test never chooses or sets a public address for the product: that is the owner's decision.
//   npx tsx backend/test/clientLinkWarnings.test.ts
import "./_isolate"; // FIRST
import { execFileSync, spawn } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO } from "./_isolate";
import { captureOutput, waitForServer } from "./_serverBoot";
import { removeTempDir } from "./_tmpdir";

const { clientLinkForStaff } = await import("../src/clientLinkGuard");

let failures = 0;
let total = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  total++;
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "client-link-warnings-"));

await check("(a) must-pass: an unset, localhost or private PUBLIC_BASE_URL is a problem, and the link is returned unchanged", () => {
  for (const env of [{}, { PUBLIC_BASE_URL: "http://localhost:4173" }, { PUBLIC_BASE_URL: "http://192.168.1.20:4173" }, { PUBLIC_BASE_URL: "http://keelix-box" }]) {
    const out = clientLinkForStaff("http://localhost:4173/portal?token=abc", env);
    assert.ok(out.linkProblem && /PUBLIC_BASE_URL/.test(out.linkProblem), `no problem for ${JSON.stringify(env)}: ${JSON.stringify(out)}`);
    assert.equal(out.url, "http://localhost:4173/portal?token=abc");
  }
});

await check("(a) must-exclude: a public address carries no warning", () => {
  const out = clientLinkForStaff("https://tracker.example.com/portal?token=abc", { PUBLIC_BASE_URL: "https://tracker.example.com" });
  assert.equal(out.linkProblem, null);
  assert.equal(out.url, "https://tracker.example.com/portal?token=abc");
});

// (c) the dashboard's own words, lifted from the shipped file.
const dash = fs.readFileSync(path.join(REPO, "frontend", "dashboard.js"), "utf8").replace(/\r\n/g, "\n");
function lift(signature: string): string {
  const start = dash.indexOf(signature);
  if (start < 0) throw new Error(`dashboard.js no longer has ${signature}`);
  let depth = 0;
  for (let i = dash.indexOf("{", start); i < dash.length; i++) {
    if (dash[i] === "{") depth++;
    else if (dash[i] === "}" && --depth === 0) return dash.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${signature}`);
}
const statusText = new Function(`${lift("function clientLinkStatusText(")}\nreturn clientLinkStatusText;`)() as (k: string, r: unknown) => string;
await check("(c) the dashboard says 'Do not send this yet' for both link kinds when the server names a problem", () => {
  for (const kind of ["tracking", "credentials"]) {
    const t = statusText(kind, { url: "x", linkProblem: "PUBLIC_BASE_URL is not set" });
    assert.match(t, /^Do not send this yet: PUBLIC_BASE_URL is not set\./, `${kind}: ${t}`);
    assert.doesNotMatch(t, /Copy and share/);
  }
});
await check("(c) must-exclude: with no problem the usual copy-and-share line shows", () => {
  assert.match(statusText("tracking", { url: "x", linkProblem: null }), /Company link: .*Copy and share/);
  assert.match(statusText("credentials", { url: "x", linkProblem: null }), /One-time login request.*Copy and share/);
});

// (b) THE REAL ROUTES. Own band: 6310-6319 (nothing else sits there).
function freePortInBand(start: number, count: number): number {
  for (let i = 0; i < count; i++) {
    const candidate = start + i;
    try {
      execFileSync(process.execPath, ["-e", `require("net").createServer().listen(${candidate},"0.0.0.0",function(){this.close()}).on("error",()=>process.exit(1))`], { stdio: "ignore" });
      return candidate;
    } catch { /* held — try the next */ }
  }
  return start + Math.floor(Math.random() * count);
}
const PORT = freePortInBand(6310, 10);
const BASE = `http://127.0.0.1:${PORT}`;
const env: Record<string, string | undefined> = {
  ...process.env,
  AUTOPILOT_DB_PATH: path.join(tmpDir, "test.sqlite"),
  PROJECT_DOCS_DIR: path.join(tmpDir, "docs"),
  PORTAL_PROFILES_DIR: path.join(tmpDir, "profiles"),
  BACKUP_DIR: path.join(tmpDir, "backups"),
  BATCH_UPLOAD_DIR: path.join(tmpDir, "batch-uploads"),
  BATCH_REPORT_DIR: path.join(tmpDir, "batch-reports"),
  AUTOPILOT_AUTO_START: "0",
  CLIENT_NOTIFICATIONS: "off",
  PORT: String(PORT),
  SEED_TEST_INSTALLER: "false",
  MONITOR_INTERVAL_MINUTES: "0",
  LOG_LEVEL: "warn",
  ANTHROPIC_API_KEY: "",
  SESSION_ENCRYPTION_KEY: process.env.SESSION_ENCRYPTION_KEY || "unit-test-key-not-a-real-secret",
  NO_PROXY: "*",
  no_proxy: "*",
};
delete env.PUBLIC_BASE_URL;
delete env.AUTH_ENABLED;
for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) delete env[k];

const server = spawn(process.execPath, ["node_modules/tsx/dist/cli.mjs", "backend/src/server.ts"], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
const output = captureOutput(server);
const post = (p: string, body: unknown) => fetch(`${BASE}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
try {
  await waitForServer(server, `${BASE}/health`, { output });
  const made = await post("/api/clients", { companyName: "Sample Solar Co" });
  assert.equal(made.status, 201, `client create: ${await made.clone().text()}`);
  const clientId = String(((await made.json()) as { id?: string }).id || "");

  await check("(b) the real tracker-link route answers linkProblem when PUBLIC_BASE_URL is unset", async () => {
    const res = await post(`/api/clients/${clientId}/portal-link`, {});
    assert.equal(res.status, 200, await res.clone().text());
    const body = (await res.json()) as { url?: string; linkProblem?: string | null };
    assert.match(String(body.url), /\/portal\?token=/);
    assert.ok(body.linkProblem && /PUBLIC_BASE_URL/.test(body.linkProblem), `no warning: ${JSON.stringify(body)}`);
  });

  await check("(b) the real login-request route answers linkProblem when PUBLIC_BASE_URL is unset", async () => {
    const res = await post(`/api/clients/${clientId}/credential-requests`, { portals: [{ portalType: "Example utility portal", portalUrl: "https://portal.example.com/login" }] });
    assert.equal(res.status, 200, await res.clone().text());
    const body = (await res.json()) as { url?: string; token?: string; linkProblem?: string | null };
    assert.match(String(body.url), /\/credentials\?token=/);
    assert.ok(body.linkProblem && /PUBLIC_BASE_URL/.test(body.linkProblem), `no warning: ${JSON.stringify({ ...body, token: "[t]", url: "[u]" })}`);
  });
} catch (err) {
  failures++;
  console.error(`  FAIL - server phase: ${err instanceof Error ? err.message : String(err)}\n${output().slice(-1500)}`);
} finally {
  server.kill();
  await new Promise((r) => setTimeout(r, 500));
  removeTempDir(tmpDir);
}

console.log(failures === 0 ? `\nAll ${total} clientLinkWarnings checks passed.` : `\n${failures} of ${total} clientLinkWarnings check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
