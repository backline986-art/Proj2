// WHO HOLDS A JOB, AT THE ROUTE EDGE (#432, #435). Boots the real server on a temp sqlite with
// sign-in on (staffActorAttribution.test.ts shape): the owner adds two staff logins, Anna and Ben.
//
// Pinned:
//   TAKE       "take this job" gives a job to the signed-in person; Ben taking Anna's job is NEVER
//              refused (owner 2026-12-03: "You can just switch jobs"), the reply names whose it was,
//              and the audit row (project.taken_over) names the actor and both people.
//   BULK       one POST assigns 5 jobs: 5 audit rows naming the signed-in actor.
//   RULE 6     a bulk assign holding a job of another org is a 404 and assigns NOTHING; the
//              single-job route answers 404 for it too.
//   PARSER     a job a signed-in person saves is theirs; assignTo "nobody" leaves it unassigned.
//
// KILL: drop `take` from the assign route → TAKE fails; check the org inside the write loop → RULE 6
// "assigns nothing" fails; drop the Parser's assignDroppedJob → PARSER fails.
//
// Synthetic people and jobs only. Run: tsx backend/test/jobAssigneeRoutes.test.ts
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { removeTempDir } from "./_tmpdir";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "job-assignee-routes-"));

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

let failures = 0;
const run = async (label: string, fn: () => Promise<void> | void) => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

// Synthetic people only.
const OWNER = { email: "owner@operator.test", password: "owner-test-password-1" };
const ANNA = { name: "Anna Staff", email: "anna@team.test", password: "anna-test-password-1" };
const BEN = { name: "Ben Staff", email: "ben@team.test", password: "ben-test-password-1" };

// Own band: 6450-6459.
const PORT = freePortInBand(6450, 5);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_PATH = path.join(tmpDir, "job-assignee-routes.sqlite");

// Fixtures written BEFORE boot (a test-process write beside a spawned server flakes with SQLITE_BUSY).
const ORG_B = "org-routes-b";
let clientId = "";
const jobs: string[] = [];
let orgBJob = "";
{
  process.env.AUTOPILOT_DB_PATH = DB_PATH;
  const { openDatabase } = await import("../src/db");
  const { createClient } = await import("../src/clients");
  const repo = await import("../src/repository");
  const db = await openDatabase();
  db.run("INSERT INTO orgs (id, name, edition, created_at) VALUES (?, ?, 'full', ?)", [ORG_B, ORG_B, new Date().toISOString()]);
  const client = createClient(db, { companyName: "Routes Test Co (synthetic)", legalName: "Routes Test Co (synthetic)", businessEmail: "test@example.invalid" } as never);
  clientId = client.id;
  const clientB = createClient(db, { companyName: "Org B Co (synthetic)", businessEmail: "b@example.invalid" } as never, ORG_B);
  const base = { clientId: client.id, owner: "Test Owner", city: "Testville", state: "ZZ", zip: "00000", ahj: "Test City", utility: "Test Power", dcKw: "6", acKw: "5" };
  for (let i = 1; i <= 7; i++) {
    const made = repo.createProject(db, { ...base, street: `${i} Test St` } as never) as { project?: { id: string }; id?: string };
    jobs.push(String(made.project?.id ?? made.id));
  }
  const b = repo.createProject(db, { ...base, clientId: clientB.id, street: "9 Other Org Rd" } as never, ORG_B) as { project?: { id: string }; id?: string };
  orgBJob = String(b.project?.id ?? b.id);
  db.close();
}

function boot(): { server: ChildProcess; log: () => string } {
  const env: Record<string, string | undefined> = {
    ...process.env,
    AUTOPILOT_DB_PATH: DB_PATH,
    PROJECT_DOCS_DIR: path.join(tmpDir, "docs"),
    BACKUP_DIR: path.join(tmpDir, "backups"),
    AUTOPILOT_AUTO_START: "0",
    BACKGROUND_WORKERS: "off",
    PORT: String(PORT),
    SEED_TEST_INSTALLER: "false",
    MONITOR_INTERVAL_MINUTES: "0",
    LOG_LEVEL: "info",
    ANTHROPIC_API_KEY: "",
    SESSION_ENCRYPTION_KEY: process.env.SESSION_ENCRYPTION_KEY || "unit-test-key-not-a-real-secret",
    AUTH_ENABLED: "true",
    ADMIN_EMAIL: OWNER.email,
    ADMIN_PASSWORD: OWNER.password,
    NO_PROXY: "*",
    no_proxy: "*",
  };
  for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) delete env[k];
  const server = spawn(process.execPath, ["node_modules/tsx/dist/cli.mjs", "backend/src/server.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  server.stdout?.on("data", (d) => { log += String(d); });
  server.stderr?.on("data", (d) => { log += String(d); });
  return { server, log: () => log };
}

async function waitForServer(log: () => string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/health`)).ok) return; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`server never answered ${BASE}/health within 60s\nlog tail:\n${log().slice(-2000)}`);
}

type Call = (p: string, init?: RequestInit) => Promise<Response>;
const withCookie = (cookie: string): Call => (p, init = {}) => {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  return fetch(`${BASE}${p}`, { ...init, headers });
};
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
const tryLogin = async (email: string, password: string): Promise<{ status: number; cookie: string }> => {
  const res = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
  await res.text();
  return { status: res.status, cookie: String(res.headers.get("set-cookie") || "").split(";")[0] };
};
const loginAs = async (email: string, password: string): Promise<Call> => {
  const { status, cookie } = await tryLogin(email, password);
  assert.equal(status, 200, `login ${email} failed with ${status}`);
  return withCookie(cookie);
};
const ok = async (res: Response, what: string): Promise<any> => {
  const body = await res.text();
  assert.ok(res.ok, `${what}: HTTP ${res.status} ${body.slice(0, 300)}`);
  return body ? JSON.parse(body) : null;
};
const readDb = async <T>(fn: (db: import("../src/db").AppDb) => T): Promise<T> => {
  process.env.AUTOPILOT_DB_PATH = DB_PATH;
  const { openDatabase } = await import("../src/db");
  const db = await openDatabase();
  try { return fn(db); } finally { db.close(); }
};
const auditRows = (action: string) => readDb((db) => db.query<{ actor_name: string; actor_type: string; project_id: string | null; details: string }>(
  "SELECT actor_name, actor_type, project_id, details FROM audit_logs WHERE action = ? ORDER BY created_at ASC, rowid ASC", [action],
));

const one = boot();
try {
  await waitForServer(one.log);
  const owner = await loginAs(OWNER.email, OWNER.password);
  for (const p of [ANNA, BEN]) {
    await ok(await owner("/api/staff/logins", json("POST", { ...p, role: "operator" })), `create ${p.email}`);
  }
  const anna = await loginAs(ANNA.email, ANNA.password);
  const ben = await loginAs(BEN.email, BEN.password);
  const assigneeOf = (pid: string) => readDb((db) => db.get<{ assigned_user_id: string | null }>("SELECT assigned_user_id FROM projects WHERE id = ?", [pid])?.assigned_user_id ?? null);
  const idOf = (email: string) => readDb((db) => String(db.get<{ id: string }>("SELECT id FROM users WHERE email = ?", [email])?.id ?? ""));
  const annaId = await idOf(ANNA.email);
  const benId = await idOf(BEN.email);

  await run("TAKE: one click gives the job to the signed-in person", async () => {
    const out = await ok(await anna(`/api/projects/${jobs[0]}/assign`, json("POST", { take: true })), "take");
    assert.equal(out.change.kind, "assigned");
    assert.equal(await assigneeOf(jobs[0]), annaId);
  });

  await run("TAKE: Ben takes Anna's job — never refused; the reply and the audit row name both people", async () => {
    const out = await ok(await ben(`/api/projects/${jobs[0]}/assign`, json("POST", { take: true })), "takeover");
    assert.equal(out.change.kind, "taken_over");
    assert.equal(out.change.previousName, ANNA.name);
    assert.equal(await assigneeOf(jobs[0]), benId);
    const rows = (await auditRows("project.taken_over")).filter((r) => r.project_id === jobs[0]);
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.equal(rows[0].actor_name, BEN.name);
    assert.match(rows[0].details, /"assignee":"Ben Staff"/);
    assert.match(rows[0].details, /"previous":"Anna Staff"/);
  });

  await run("BULK: one POST assigns 5 jobs; 5 audit rows naming the signed-in actor", async () => {
    const five = jobs.slice(1, 6);
    const out = await ok(await anna("/api/projects/bulk-assign", json("POST", { projectIds: five, userId: benId })), "bulk");
    assert.equal(out.changed, 5);
    for (const pid of five) assert.equal(await assigneeOf(pid), benId);
    const rows = (await auditRows("project.assigned")).filter((r) => five.includes(String(r.project_id)));
    assert.equal(rows.length, 5);
    for (const r of rows) {
      assert.equal(r.actor_name, ANNA.name);
      assert.match(r.details, /"via":"bulk"/);
    }
  });

  await run("RULE 6: a bulk assign holding another org's job is a 404 and assigns nothing; so is the single route", async () => {
    const res = await anna("/api/projects/bulk-assign", json("POST", { projectIds: [jobs[6], orgBJob], userId: annaId }));
    await res.text();
    assert.equal(res.status, 404);
    assert.equal(await assigneeOf(jobs[6]), null, "the in-org job was not assigned either");
    assert.equal(await assigneeOf(orgBJob), null);
    const single = await anna(`/api/projects/${orgBJob}/assign`, json("POST", { take: true }));
    await single.text();
    assert.equal(single.status, 404);
  });

  await run("PARSER: a job a signed-in person saves is theirs; assignTo 'nobody' leaves it unassigned", async () => {
    const payload = { clientId, owner: "Parser Owner", street: "50 Parser Ln", city: "Testville", state: "ZZ", zip: "00000", ahj: "Test City", utility: "Test Power", dcKw: "6", acKw: "5" };
    const mine = await ok(await anna("/api/projects", json("POST", payload)), "parser save");
    assert.equal(await assigneeOf(String(mine.project.id)), annaId);
    const none = await ok(await anna("/api/projects", json("POST", { parserPayload: { ...payload, street: "51 Parser Ln" }, assignTo: "nobody" })), "parser save, nobody");
    assert.equal(await assigneeOf(String(none.project.id)), null);
  });
} finally {
  one.server.kill();
  await new Promise((r) => setTimeout(r, 500));
  removeTempDir(tmpDir);
}

if (failures) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\njobAssigneeRoutes: all checks passed.");
