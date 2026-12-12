// OPEN JOBS NOBODY HOLDS (#434). Before: a job with no person looked like any other, the assignee
// filter had no "unassigned" choice, `userId=unassigned` (or any unknown value) answered 0 jobs with
// HTTP 200, and the Team panel counted only assigned jobs (8 of 9 seen on a 9-job cross-check).
//
// Pinned, on a temp sqlite with synthetic people and jobs, then on the real server (sign-in on):
//   FILTER        `userId=unassigned` returns exactly the OPEN jobs with no person, the same rule
//                 as the count (handed-off and archived left out, even with archived shown), so
//                 the pill's number is the number of cards it opens; a person's id still returns
//                 only theirs.
//   COUNT         `unassignedOpen` counts open jobs with no person, the whole org whatever the
//                 filters; archived and handed-off jobs are left out; another org's never counts.
//   ADDS UP       each person's open count (Team panel) plus `unassignedOpen` equals the open jobs.
//   400           a filter value that names nobody of this org (made up, or a person of ANOTHER
//                 org) is refused with 400, never an empty 200 list.
//   BOARD         the real boardCardHtml (lifted from dashboard.js) marks an open card with no
//                 person "No one assigned"; never a handed-off or archived one, never a held one,
//                 and never on a board with no team (single operator).
//
// KILL: drop the "unassigned" branch in getProjectList → FILTER fails; drop OPEN_JOB_SQL from it →
// FILTER and MATCHES COUNT fail; drop the route's 400 → 400
// fails; count handoff_ready as open in OPEN_JOB_SQL → COUNT and ADDS UP fail.
//
// Synthetic data only. Run: tsx backend/test/unassignedJobs.test.ts
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { removeTempDir } from "./_tmpdir";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "unassigned-jobs-"));

let failures = 0;
const run = async (label: string, fn: () => Promise<void> | void) => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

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

const OWNER = { email: "owner@operator.test", password: "owner-test-password-1" };
// Own band: 6760-6764.
const PORT = freePortInBand(6760, 5);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_PATH = path.join(tmpDir, "unassigned-jobs.sqlite");
const ORG_B = "org-unassigned-b";

// ── Fixtures (written before boot) ───────────────────────────────────────────────────────────
// Default org: 9 jobs. Anna holds 3 (one handed off), Ben holds 2 (one archived), 4 have nobody:
// 2 open, 1 handed off, 1 archived. Org B: 2 jobs with nobody, and its own person Cara.
const ids: Record<string, string> = {};
let anna = "", ben = "", cara = "";
{
  process.env.AUTOPILOT_DB_PATH = DB_PATH;
  const { openDatabase } = await import("../src/db");
  const { createClient } = await import("../src/clients");
  const { createUser, assignProjectToUser } = await import("../src/users");
  const repo = await import("../src/repository");
  const db = await openDatabase();
  db.run("INSERT INTO orgs (id, name, edition, created_at) VALUES (?, ?, 'full', ?)", [ORG_B, ORG_B, new Date().toISOString()]);
  anna = createUser(db, { name: "Anna Staff", email: "anna@team.test" }).id;
  ben = createUser(db, { name: "Ben Staff", email: "ben@team.test" }).id;
  cara = createUser(db, { name: "Cara Other", email: "cara@other.test", orgId: ORG_B }).id;
  const client = createClient(db, { companyName: "Unassigned Test Co (synthetic)", businessEmail: "test@example.invalid" } as never);
  const clientB = createClient(db, { companyName: "Org B Co (synthetic)", businessEmail: "b@example.invalid" } as never, ORG_B);
  const base = { clientId: client.id, owner: "Test Owner", city: "Testville", state: "ZZ", zip: "00000", ahj: "Test City", utility: "Test Power", dcKw: "6", acKw: "5" };
  const make = (key: string, org?: string) => {
    const made = repo.createProject(db, { ...base, ...(org ? { clientId: clientB.id } : {}), street: `${key} Test St` } as never, org) as { project?: { id: string }; id?: string };
    ids[key] = String(made.project?.id ?? made.id);
  };
  for (const k of ["a1", "a2", "aHand", "b1", "bArch", "n1", "n2", "nHand", "nArch"]) make(k);
  for (const k of ["o1", "o2"]) make(k, ORG_B);
  for (const k of ["a1", "a2", "aHand"]) assignProjectToUser(db, ids[k], anna);
  for (const k of ["b1", "bArch"]) assignProjectToUser(db, ids[k], ben);
  for (const k of ["aHand", "nHand"]) db.run("UPDATE projects SET status = 'handoff_ready' WHERE id = ?", [ids[k]]);
  for (const k of ["bArch", "nArch"]) db.run("UPDATE projects SET archived_at = ? WHERE id = ?", [new Date().toISOString(), ids[k]]);
  // createProject fires background triggers (spec sheets); let them settle before the close.
  await new Promise((r) => setTimeout(r, 500));
  db.close();
}

// ── Data layer ────────────────────────────────────────────────────────────────────────────────
{
  const { openDatabase } = await import("../src/db");
  const repo = await import("../src/repository");
  const { getUserWorkload } = await import("../src/users");
  const { DEFAULT_ORG_ID } = await import("../src/db");
  const db = await openDatabase();
  const listIds = (opts: Record<string, unknown>) => repo.getProjectList(db, { includeArchived: false, ...opts } as never).projects.map((p) => p.id).sort();

  await run("FILTER: unassigned returns exactly the open jobs with no person (handed-off and archived left out)", () => {
    assert.deepEqual(listIds({ userId: "unassigned" }), [ids.n1, ids.n2].sort());
  });
  await run("FILTER: …and with archived shown, still only the open ones; never another org's", () => {
    assert.deepEqual(listIds({ userId: "unassigned", includeArchived: true }), [ids.n1, ids.n2].sort());
  });
  await run("MATCHES COUNT: the filter's total is the unassignedOpen count it was opened from", () => {
    const list = repo.getProjectList(db, { userId: "unassigned" });
    assert.equal(list.total, list.unassignedOpen);
  });
  await run("FILTER: a person's id still returns only theirs", () => {
    assert.deepEqual(listIds({ userId: anna }), [ids.a1, ids.a2, ids.aHand].sort());
  });
  await run("COUNT: unassignedOpen = 2 (handed-off and archived left out), whatever the filters", () => {
    assert.equal(repo.getProjectList(db).unassignedOpen, 2);
    assert.equal(repo.getProjectList(db, { userId: anna, search: "a1" }).unassignedOpen, 2);
  });
  await run("COUNT: another org counts only its own", () => {
    assert.equal(repo.getProjectList(db, { orgId: ORG_B }).unassignedOpen, 2);
    assert.equal(repo.getProjectList(db, { orgId: null }).unassignedOpen, 4);
  });
  await run("ADDS UP: people's open counts + unassigned = open jobs (Anna 2 + Ben 1 + nobody 2 = 5)", () => {
    const wl = getUserWorkload(db);
    const byName = Object.fromEntries(wl.map((w) => [w.user.name, w.openProjects]));
    assert.deepEqual(byName, { "Anna Staff": 2, "Ben Staff": 1 });
    const open = Number(db.get<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM projects WHERE org_id = ? AND COALESCE(archived_at,'') = '' AND status <> 'handoff_ready'", [DEFAULT_ORG_ID])?.cnt);
    assert.equal(open, 5);
    assert.equal(wl.reduce((n, w) => n + w.openProjects, 0) + repo.getProjectList(db).unassignedOpen, open);
  });
  db.close();
}

// ── The route ─────────────────────────────────────────────────────────────────────────────────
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

const { server, log } = boot();
try {
  await waitForServer(log);
  const login = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(OWNER) });
  await login.text();
  assert.equal(login.status, 200, `owner login failed with ${login.status}`);
  const cookie = String(login.headers.get("set-cookie") || "").split(";")[0];
  const get = (q: string) => fetch(`${BASE}/api/projects${q}`, { headers: { cookie } });

  await run("ROUTE: userId=unassigned answers 200 with the 2 open no-person jobs and unassignedOpen 2", async () => {
    const res = await get("?userId=unassigned");
    const body = await res.json() as { projects: Array<{ id: string }>; total: number; unassignedOpen: number };
    assert.equal(res.status, 200);
    assert.deepEqual(body.projects.map((p) => p.id).sort(), [ids.n1, ids.n2].sort());
    assert.equal(body.total, 2);
    assert.equal(body.unassignedOpen, 2);
  });
  await run("400: a made-up filter value is refused, never an empty list", async () => {
    const res = await get("?userId=nobody-by-this-id");
    assert.equal(res.status, 400, await res.text());
  });
  await run("400: a person of ANOTHER org reads exactly like an unknown value", async () => {
    const res = await get(`?userId=${encodeURIComponent(cara)}`);
    assert.equal(res.status, 400, await res.text());
  });
  await run("ROUTE: a person of this org still filters to theirs", async () => {
    const res = await get(`?userId=${encodeURIComponent(ben)}`);
    const body = await res.json() as { projects: Array<{ id: string }> };
    assert.equal(res.status, 200);
    assert.deepEqual(body.projects.map((p) => p.id), [ids.b1]);
  });
} finally {
  server.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 300));
}

// ── The board card (the REAL boardCardHtml, lifted) ───────────────────────────────────────────
{
  const dashboard = fs.readFileSync(process.env.DASHBOARD_JS_PATH || path.join(here, "..", "..", "frontend", "dashboard.js"), "utf8").replace(/\r\n/g, "\n");
  const lift = (name: string): string => {
    const re = new RegExp(`^(?:async )?function ${name}\\(|^const ${name} = `, "m");
    const m = re.exec(dashboard);
    if (!m) throw new Error(`dashboard.js: could not find ${name}`);
    const isConst = m[0].startsWith("const");
    let i = isConst ? m.index + m[0].length : dashboard.indexOf("{", dashboard.indexOf(")", m.index));
    if (isConst && !"{[(".includes(dashboard[i])) { const semi = dashboard.indexOf(";\n", i); return dashboard.slice(m.index, semi + 1); }
    let depth = 0;
    for (; i < dashboard.length; i++) {
      const ch = dashboard[i];
      if (ch === "{" || ch === "[" || ch === "(") depth++;
      else if (ch === "}" || ch === "]" || ch === ")") { depth--; if (depth === 0) { i++; break; } }
    }
    return dashboard.slice(m.index, i) + (isConst ? ";" : "");
  };
  // boardCardHtml leans on the board's chip helpers; they are stubbed to nothing, the card is real.
  const code = `${["esc", "BOARD_TRACK_WORD", "boardFiledHeldChips", "boardCardHtml"].map(lift).join("\n\n")}`;
  const card = (p: Record<string, unknown>, userMap: Record<string, unknown>): string =>
    // eslint-disable-next-line no-new-func
    new Function("state", "boardAttention", "boardWhoHtml", "stepAgeHtml", "boardStepFor", "boardReviewCountChip", "fmtDate",
      `${code}\nreturn boardCardHtml;`)({ authMe: null, selectedProjectId: "" }, () => null, () => "", () => "", () => null, () => "", () => "")(p, userMap);
  const team = { [anna]: { name: "Anna Staff", color: "#123456" } };
  const job = (over: Record<string, unknown>) => ({ id: "j", status: "ready_to_stage", homeownerName: "Owner J", projectAddress: "1 Main St", ...over });

  await run("BOARD: an open card with no person reads 'No one assigned'", () => {
    assert.match(card(job({}), team), /No one assigned/);
  });
  await run("BOARD: never on a held card, a handed-off card, or an archived card", () => {
    assert.doesNotMatch(card(job({ assignedUserId: anna }), team), /No one assigned/);
    assert.doesNotMatch(card(job({ status: "handoff_ready" }), team), /No one assigned/);
    assert.doesNotMatch(card(job({ archivedAt: "2026-12-01T00:00:00.000Z" }), team), /No one assigned/);
  });
  await run("BOARD: never on a board with no team (a single operator has nobody to assign)", () => {
    assert.doesNotMatch(card(job({}), {}), /No one assigned/);
  });
  await run("FILTER BAR: the assignee filter offers Unassigned once the team has people", () => {
    const fn = lift("renderProjectUserOptions");
    const sels: Record<string, { innerHTML: string; value: string }> = { projectUserFilter: { innerHTML: "", value: "" } };
    // eslint-disable-next-line no-new-func
    new Function("$", "state", "esc", "assigneeOptionsHtml", "myUserId", `${fn}\nreturn renderProjectUserOptions;`)(
      (id: string) => sels[id] ?? null, { users: [{ id: anna, name: "Anna Staff" }] }, (s: unknown) => String(s), () => "", () => "",
    )();
    assert.match(sels.projectUserFilter.innerHTML, /<option value="unassigned">Unassigned<\/option>/);
  });
}

removeTempDir(tmpDir);
if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log("\nall unassigned-jobs checks passed");
