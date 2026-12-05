// RULE 2 AT "SUGGEST BINDINGS" (#622, part A). POST /api/portal-recipes/:id/suggest-bindings — the
// recorder's save-time call — sent the WHOLE replay map to the model as `current value: "..."`,
// the project's SAVED account and meter numbers included, from a route with no project context (so
// the model door knew no value, and its pattern does not read that shape).
//
// Boots the REAL server (the route as the recorder reaches it) with the model client pointed at a
// loopback stub of the Messages API, strict scan on (a door redaction throws). The project is made
// through the real write path before boot (createProject with the intake keys "account"/"meter", and
// a site-plan note that quotes the meter). Invented numbers only. Pins:
//   1. RULE 2: neither the saved account nor the saved meter reaches the model — not as a field value,
//      not inside a note, not as the literal the person typed (reformatted: "8000 7766").
//   2. ... cleaned BEFORE the door: the call did not fail and no model_payload_redacted row exists
//      (with strict on, a door redaction would have thrown and the route returned its warning).
//   3. the call ran in the project's model context: its llm_calls row names the project.
//   4. MUST-PASS: the non-secret fields still go (the homeowner's name), and the route still answers
//      with the steps.
// Run: tsx backend/test/suggestBindingsSecrets.test.ts
import { REPO } from "./_isolate"; // FIRST: runs in a temp cwd so docs never land in the repo's backend/data
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suggest-bindings-secrets-"));
const DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.AUTOPILOT_DB_PATH = DB_PATH;
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";

let failures = 0;
const run = (label: string, ok: boolean, detail = "") => {
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label} ${detail}`); }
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

// --- the stub Messages API ----------------------------------------------------------------------
const bodies: string[] = [];
const stub = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    bodies.push(raw);
    let stream = false;
    try { stream = Boolean(JSON.parse(raw).stream); } catch { /* not JSON */ }
    const answer = JSON.stringify({ bindings: [{ index: 0, field: null }, { index: 1, field: null }, { index: 2, field: null }] });
    const message = { id: "msg_stub", type: "message", role: "assistant", model: "claude-opus-5", content: [{ type: "text", text: answer, citations: null }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 100, output_tokens: 10 } };
    if (!stream) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(message)); return; }
    const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    let out = ev("message_start", { type: "message_start", message: { ...message, content: [], stop_reason: null } });
    out += ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "", citations: null } });
    out += ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: answer } });
    out += ev("content_block_stop", { type: "content_block_stop", index: 0 });
    out += ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
    out += ev("message_stop", { type: "message_stop" });
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(out);
  });
});
await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
const STUB = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;

// --- fixtures, written BEFORE boot (a test-process write beside a spawned server flakes) ----------
const ACCOUNT = "4400111122"; // invented
const METER = "80007766"; // invented
const OWNER = "Bindings Owner";
let projectId = "";
{
  const { openDatabase } = await import("../src/db");
  const { createProject } = await import("../src/repository");
  const db = await openDatabase();
  projectId = createProject(db, {
    owner: OWNER, street: "1 Bindings Way", city: "Anytown", state: "OR", zip: "97401",
    ahj: "Bindings City", utility: "Bindings Power", dcKw: "7.6", account: ACCOUNT, meter: METER,
    sitePlanNotesText: `Existing utility meter #${METER} on the south wall.`,
  } as never).project.id;
  const row = db.get<{ account_number: string; meter_number: string }>("SELECT account_number, meter_number FROM projects WHERE id = ?", [projectId]);
  run("setup: the account and meter are saved on the project", row?.account_number === ACCOUNT && row?.meter_number === METER, JSON.stringify(row));
  db.close();
}

// Own band: 6620-6624.
const PORT = freePortInBand(6620, 5);
const BASE = `http://127.0.0.1:${PORT}`;
function boot(): { server: ChildProcess; log: () => string } {
  const env: Record<string, string | undefined> = {
    ...process.env,
    AUTOPILOT_DB_PATH: DB_PATH,
    PROJECT_DOCS_DIR: path.join(tmpDir, "docs"),
    BACKUP_DIR: path.join(tmpDir, "backups"),
    PORTAL_PROFILES_DIR: path.join(tmpDir, "profiles"),
    AUTOPILOT_AUTO_START: "0",
    PORT: String(PORT),
    SEED_TEST_INSTALLER: "false",
    MONITOR_INTERVAL_MINUTES: "0",
    AUTH_ENABLED: "",
    ANTHROPIC_API_KEY: "sk-ant-stub-key-not-real-0000",
    ANTHROPIC_BASE_URL: STUB,
    MODEL_PAYLOAD_SCAN_STRICT: "1",
    SESSION_ENCRYPTION_KEY: process.env.SESSION_ENCRYPTION_KEY || "unit-test-key-not-a-real-secret",
    NO_PROXY: "*",
    no_proxy: "*",
  };
  for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) delete env[k];
  const server = spawn(process.execPath, [path.join(REPO, "node_modules/tsx/dist/cli.mjs"), path.join(REPO, "backend/src/server.ts")], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  server.stdout?.on("data", (d) => { log += String(d); });
  server.stderr?.on("data", (d) => { log += String(d); });
  return { server, log: () => log };
}

const one = boot();
try {
  let up = false;
  for (let i = 0; i < 90 && !up; i++) {
    try { up = (await fetch(`${BASE}/health`)).ok; } catch { /* not up */ }
    if (!up) await new Promise((r) => setTimeout(r, 1000));
  }
  if (!up) throw new Error(`server never answered ${BASE}/health\n${one.log().slice(-2000)}`);

  const steps = [
    { action: "fill", value: "8000 7766", note: "Utility meter number", selector: { name: "meter" } },
    { action: "fill", value: OWNER, note: "Property owner name", selector: { name: "owner" } },
    { action: "select", value: "Residential", note: "Project type", selector: { name: "type" } },
  ];
  const res = await fetch(`${BASE}/api/portal-recipes/recipe-under-test/suggest-bindings`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ steps, projectId }),
  });
  const body = await res.json() as { steps?: unknown[]; warning?: string };
  run("setup: one request reached the model", bodies.length === 1, String(bodies.length));
  const wire = bodies.join("\n");
  const digits = wire.replace(/\D/g, "");
  run("1. RULE 2: the saved account never reaches the model", !digits.includes(ACCOUNT));
  run("1. RULE 2: the saved meter never reaches the model (field value, note, or the typed literal)", !digits.includes(METER));
  const serverSaid = body.warning ? one.log().split(/\r?\n/).filter((l) => /suggest-bindings|rule 2|LLM/.test(l)).slice(-4).join(" / ") : "";
  run("2. cleaned before the door: the call did not fail (strict scan on)", res.status === 200 && !body.warning, `${JSON.stringify(body.warning ?? null)} ${serverSaid}`);
  run("4. MUST-PASS: the non-secret fields still go (the homeowner's name)", wire.includes(OWNER));
  run("4. MUST-PASS: the route answers with the steps", Array.isArray(body.steps) && body.steps.length === steps.length);
} finally {
  one.server.kill();
  stub.close();
}
await new Promise((r) => setTimeout(r, 1500));
{
  const { openDatabase } = await import("../src/db");
  const db = await openDatabase();
  const redacted = db.get<{ c: number }>("SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'model_payload_redacted'")!.c;
  run("2. ... and the door wrote no model_payload_redacted row", redacted === 0, String(redacted));
  const call = db.get<{ project_id: string | null }>("SELECT project_id FROM llm_calls WHERE label LIKE 'suggestRecipeFieldBindings%' ORDER BY rowid DESC LIMIT 1");
  run("3. the call ran in the project's model context (its llm_calls row names the project)", call?.project_id === projectId, JSON.stringify(call));
  db.close();
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log("\nsuggestBindingsSecrets: all checks passed");
process.exit(0);
