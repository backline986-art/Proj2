// #438: two people answering the same review item. Both used to get "saved" and the later answer
// silently replaced the first one (the field, its history row and the item's status). Now an item
// that was already answered refuses a different answer with a 409 that carries the answer on file,
// and writes nothing.
//   Must pass:   two answers to one item give one success and one 409; the 409 carries the first
//                answer; the field keeps the first value; the route returns the same body.
//   Must exclude: the same NAMED person can change their own answer; the same answer twice (a double
//                click) succeeds and writes nothing; an item QC re-opened to pending takes a new answer.
// humanVerify's check and write run in one synchronous call, so two requests that arrive together
// are served one after the other: calling it twice in a row is the race, and the route section shows
// the 409 reaches the dashboard as written.
//   npx tsx backend/test/reviewAnswerConflict.test.ts
import "./_isolate";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "review-answer-conflict-"));
const dbPath = path.join(tmpDir, "test.sqlite");
process.env.AUTOPILOT_DB_PATH = dbPath;
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.MAKER_SPEC_SHEETS = "off";
delete process.env.ANTHROPIC_API_KEY;

const { openDatabase } = await import("../src/db");
const R = await import("../src/repository");
const db = await openDatabase();

let failed = 0;
const check = (name: string, cond: boolean, detail?: unknown) => {
  if (cond) console.log(`  ok   - ${name}`);
  else { failed++; console.log(`  FAIL - ${name}${detail === undefined ? "" : ` (got ${JSON.stringify(detail)})`}`); }
};
const base = {
  owner: "Test Owner", street: "100 Example St", city: "Testville", state: "OR", zip: "97000",
  ahj: "City of Testville", utility: "Test Utility", dcKw: 8, acKw: 7.6,
  moduleMake: "TestSolar", moduleModel: "TS-400", moduleQty: "20",
};
// A fresh project and its QC-raised busRating item (pending, blank).
const fresh = () => {
  const created = R.createProject(db, base as never);
  const item = created.humanReviewItems.find((i: { fieldName: string }) => i.fieldName === "busRating");
  if (!item) throw new Error("setup: QC raised no busRating item");
  return { pid: created.project.id, itemId: item.id as string };
};
const bus = (pid: string) => String(R.getProjectDetail(db, pid).project.parserSnapshot.busRating ?? "");
const historyRows = (pid: string) => (db.get<{ n: number }>("SELECT COUNT(*) AS n FROM extracted_fields WHERE project_id = ? AND field_name = 'busRating'", [pid])?.n ?? 0);
const audits = (pid: string) => (db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_logs WHERE project_id = ? AND action = 'human_review.updated'", [pid])?.n ?? 0);
const refusal = (fn: () => unknown): { status?: number; message?: string; details?: Record<string, unknown> } | null => {
  try { fn(); return null; } catch (err) { return err as never; }
};

// 1) MUST-PASS: the second person's different answer is refused with the first one, and nothing moves.
{
  const { pid, itemId } = fresh();
  R.humanVerify(db, pid, { reviewItemId: itemId, action: "edit", fieldValue: "200", verifiedBy: "Alex Example" });
  const rows = historyRows(pid); const logged = audits(pid);
  const err = refusal(() => R.humanVerify(db, pid, { reviewItemId: itemId, action: "edit", fieldValue: "225", verifiedBy: "Blair Example" }));
  check("second answer is a 409", err?.status === 409, err?.status);
  check("409 is marked as a review conflict", err?.details?.reviewConflict === true, err?.details);
  check("409 carries the first answer", JSON.stringify(err?.details?.answer) === JSON.stringify({ status: "edited", value: "200", by: "Alex Example" }), err?.details?.answer);
  check("409 message names who answered and what", /Alex Example answered "200"/.test(String(err?.message)), err?.message);
  check("field keeps the first answer", bus(pid) === "200", bus(pid));
  check("no history row for the refused answer", historyRows(pid) === rows, historyRows(pid));
  check("no audit row for the refused answer", audits(pid) === logged, audits(pid));
  // A dismissal over someone's answer is refused too.
  const dismiss = refusal(() => R.humanVerify(db, pid, { reviewItemId: itemId, action: "reject", verifiedBy: "Blair Example" }));
  check("a dismissal over an answer is a 409", dismiss?.status === 409, dismiss?.status);
  const row = db.get<{ status: string; answered_by: string }>("SELECT status, answered_by FROM human_review_items WHERE id = ?", [itemId]);
  check("item still shows the first answer", row?.status === "edited" && row?.answered_by === "Alex Example", row);
}

// 2) MUST-EXCLUDE: the same answer again (a double click, a retry) succeeds and writes nothing.
{
  const { pid, itemId } = fresh();
  R.humanVerify(db, pid, { reviewItemId: itemId, action: "edit", fieldValue: "200", verifiedBy: "Alex Example" });
  const rows = historyRows(pid); const logged = audits(pid);
  const err = refusal(() => R.humanVerify(db, pid, { reviewItemId: itemId, action: "edit", fieldValue: "200", verifiedBy: "Blair Example" }));
  check("the same answer again is not refused", err === null, err?.message);
  check("the same answer again writes nothing", historyRows(pid) === rows && audits(pid) === logged, [historyRows(pid), audits(pid)]);
}

// 3) MUST-EXCLUDE: the same named person may change their own answer; an unnamed click may not.
{
  const { pid, itemId } = fresh();
  R.humanVerify(db, pid, { reviewItemId: itemId, action: "edit", fieldValue: "200", verifiedBy: "Alex Example" });
  const err = refusal(() => R.humanVerify(db, pid, { reviewItemId: itemId, action: "edit", fieldValue: "225", verifiedBy: "Alex Example" }));
  check("the same person can change their own answer", err === null, err?.message);
  check("their changed answer lands", bus(pid) === "225", bus(pid));
  const row = db.get<{ answered_value: string }>("SELECT answered_value FROM human_review_items WHERE id = ?", [itemId]);
  check("the item records the changed answer", row?.answered_value === "225", row);

  const other = fresh();
  R.humanVerify(db, other.pid, { reviewItemId: other.itemId, action: "edit", fieldValue: "200", verifiedBy: "" });
  const unnamed = refusal(() => R.humanVerify(db, other.pid, { reviewItemId: other.itemId, action: "edit", fieldValue: "225", verifiedBy: "" }));
  check("an unnamed click cannot replace an unnamed answer", unnamed?.status === 409, unnamed?.status);
  check("an answer with no name says so plainly", /It was closed earlier\./.test(String(unnamed?.message)), unnamed?.message);
}

// 4) MUST-EXCLUDE: QC re-opening the item (the field was cleared) puts it back to pending, and the
//    next person's answer is taken.
{
  const { pid, itemId } = fresh();
  R.humanVerify(db, pid, { reviewItemId: itemId, action: "edit", fieldValue: "200", verifiedBy: "Alex Example" });
  R.updateProject(db, pid, { busRating: "" } as never);
  const status = db.get<{ status: string }>("SELECT status FROM human_review_items WHERE id = ?", [itemId])?.status;
  check("setup: QC re-opened the same item", status === "pending", status);
  const err = refusal(() => R.humanVerify(db, pid, { reviewItemId: itemId, action: "edit", fieldValue: "225", verifiedBy: "Blair Example" }));
  check("a re-opened item takes another person's answer", err === null, err?.message);
  check("that answer lands", bus(pid) === "225", bus(pid));
}

// 5) THE ROUTE: the 409 and its body reach the dashboard as written. The item is answered by another
//    person before the server starts; the logged-in admin's answer is refused.
const routeIds = fresh();
R.humanVerify(db, routeIds.pid, { reviewItemId: routeIds.itemId, action: "edit", fieldValue: "200", verifiedBy: "Alex Example" });
db.close();
const PORT = 5150 + Math.floor(Math.random() * 40);
const BASE = `http://127.0.0.1:${PORT}`;
const env: Record<string, string | undefined> = {
  ...process.env, AUTOPILOT_DB_PATH: dbPath, BACKUP_DIR: path.join(tmpDir, "backups"), AUTOPILOT_AUTO_START: "0",
  PORT: String(PORT), SEED_TEST_INSTALLER: "false", MONITOR_INTERVAL_MINUTES: "0", LOG_LEVEL: "warn", ANTHROPIC_API_KEY: "",
  CODE_RESEARCH: "off", CLIENT_NOTIFICATIONS: "off", BACKGROUND_WORKERS: "off", DOCUMENT_FETCH: "off", AHJ_FORM_DOWNLOADS: "off", FEE_RESEARCH: "off",
  SESSION_ENCRYPTION_KEY: process.env.SESSION_ENCRYPTION_KEY || "unit-test-key-not-a-real-secret",
  AUTH_ENABLED: "true", ADMIN_EMAIL: "admin@route.test", ADMIN_PASSWORD: "route-test-password-1", NO_PROXY: "*", no_proxy: "*",
};
for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) delete env[k];
const server = spawn(process.execPath, [path.join(repoRoot, "node_modules/tsx/dist/cli.mjs"), path.join(repoRoot, "backend/src/server.ts")], {
  env: env as NodeJS.ProcessEnv, cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout?.on("data", (d) => { serverLog += String(d); });
server.stderr?.on("data", (d) => { serverLog += String(d); });
try {
  for (let i = 0; i < 90; i++) {
    try { if ((await fetch(`${BASE}/health`)).ok) break; } catch { /* not up yet */ }
    if (i === 89) throw new Error(`server never came up. log tail:\n${serverLog.slice(-2000)}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  const login = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "admin@route.test", password: "route-test-password-1" }) });
  check("route: logged in", login.status === 200, login.status);
  const cookie = String(login.headers.get("set-cookie") || "").split(";")[0];
  const res = await fetch(`${BASE}/api/projects/${routeIds.pid}/human-verify`, {
    method: "POST", headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ reviewItemId: routeIds.itemId, action: "edit", fieldValue: "225" }),
  });
  const body = await res.json() as { error?: string; details?: { reviewConflict?: boolean; answer?: { value?: string; by?: string } } };
  check("route: the second answer is a 409", res.status === 409, res.status);
  check("route: the body carries the first answer", body.details?.reviewConflict === true && body.details?.answer?.value === "200" && body.details?.answer?.by === "Alex Example", body.details);
  check("route: the message is the operator's", /already answered/.test(String(body.error)), body.error);
} catch (err) {
  failed++;
  console.log(`  FAIL - route section threw: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  server.kill("SIGTERM");
}

if (failed) { console.log(`\n${failed} check(s) failed`); process.exit(1); }
console.log("\nreviewAnswerConflict: all checks passed");
process.exit(0);
