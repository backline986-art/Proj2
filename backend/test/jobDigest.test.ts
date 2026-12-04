// THE "YOUR JOBS" DIGEST (#437, part 2; owner ruling 2026-12-03 "alerts go to the person that owns
// them"). In-process, on a fresh DB, through the real scheduler entry (sendStaffDigestsIfDue) and a
// loopback fake SMTP server.
//
//   MUST PASS     — each person who holds a job gets ONE digest holding only their jobs; the lead
//                   digest (the shared list) lists every job, the ones nobody holds first, each held
//                   job naming its holder; once a day.
//   MUST EXCLUDE  — a person with no job gets nothing; a login whose address a client also carries
//                   gets no personal digest (its jobs stay on the lead); another org's job or login
//                   never appears; with alerts off nothing is sent at all; without SMTP (webhook only)
//                   no personal digest is recorded or sent.
//
// KILL TESTS: drop the personalDigests loop → "each person" fails; drop addressIsClientSide → the
// client-address check fails; drop the unheld-first sort → the lead-order check fails.
//
// Synthetic data only.  npx tsx backend/test/jobDigest.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "job-digest-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
process.env.BACKGROUND_WORKERS = "off";
delete process.env.ANTHROPIC_API_KEY;

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { createUser } = await import("../src/users");
const repo = await import("../src/repository");
const ja = await import("../src/jobAssignee");
const sa = await import("../src/staffAlerts");

let failures = 0;
const run = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.stack || err.message : String(err)}`); }
};

const db = await openDatabase();
const ORG_B = "org-digest-b";
db.run("INSERT INTO orgs (id, name, edition, created_at) VALUES (?, ?, 'full', ?)", [ORG_B, ORG_B, new Date().toISOString()]);
const client = createClient(db, { companyName: "Digest Test Solar (synthetic)", businessEmail: "office@client.example.test" });
const clientB = createClient(db, { companyName: "Org B Solar (synthetic)", businessEmail: "office@orgb.example.test" }, ORG_B);
const dana = createUser(db, { name: "Dana Staff", email: "dana@team.example.test" });
const lee = createUser(db, { name: "Lee Staff", email: "lee@team.example.test" });
createUser(db, { name: "Sam Staff", email: "sam@team.example.test" }); // holds nothing
const sharedBox = createUser(db, { name: "Shared Box", email: "office@client.example.test" }); // = the client's address
// Kim's login is ANOTHER client's address (not the client of Kim's job): the per-job check passes,
// the org-wide check (addressIsClientSide) must still refuse it.
createClient(db, { companyName: "Other Client (synthetic)", businessEmail: "kim@otherclient.example.test" });
const kim = createUser(db, { name: "Kim Staff", email: "kim@otherclient.example.test" });
const bUser = createUser(db, { name: "Org B Staff", email: "b@orgb.example.test", orgId: ORG_B });

let n = 0;
function newProject(orgId = DEFAULT_ORG_ID, clientId = client.id): string {
  n += 1;
  const made = repo.createProject(db, {
    clientId, owner: "Pat Example", street: `${200 + n} Digest Way`, city: "Testville", state: "OR", zip: "97000",
    ahj: "Test City", utility: "Test Power", dcKw: "6", acKw: "5",
  } as never, orgId) as { project?: { id: string }; id?: string };
  return String(made.project?.id ?? made.id);
}
const danaJobs = [newProject(), newProject()];
const leeJob = newProject();
const boxJob = newProject();
const kimJob = newProject();
const nobodyJobs = [newProject(), newProject()];
const orgBJob = newProject(ORG_B, clientB.id);
ja.assignJobs(db, danaJobs, dana.id, DEFAULT_ORG_ID, "Dana Staff", "bulk");
ja.assignJobs(db, [leeJob], lee.id, DEFAULT_ORG_ID, "Lee Staff", "take");
ja.assignJobs(db, [boxJob], sharedBox.id, DEFAULT_ORG_ID, "Dana Staff", "picker");
ja.assignJobs(db, [kimJob], kim.id, DEFAULT_ORG_ID, "Dana Staff", "picker");
ja.assignJobs(db, [orgBJob], bUser.id, ORG_B, "Org B Staff", "take");

const mails: Array<{ rcpt: string[]; data: string }> = [];
const smtp = net.createServer((sock) => {
  sock.write("220 fake.smtp.invalid ESMTP\r\n");
  let buf = ""; let inData = false; let data = ""; let rcpt: string[] = [];
  sock.on("data", (chunk) => {
    buf += chunk.toString("latin1");
    let idx: number;
    while ((idx = buf.indexOf("\r\n")) >= 0) {
      const lineIn = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      if (inData) {
        if (lineIn === ".") {
          inData = false;
          // Quoted-printable, undone (soft breaks, =XX) so a link reads whole.
          const decoded = Buffer.from(data.replace(/=\n/g, "").replace(/=([0-9A-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8");
          mails.push({ rcpt, data: decoded }); data = ""; rcpt = []; sock.write("250 2.0.0 queued\r\n");
        }
        else data += `${lineIn}\n`;
        continue;
      }
      const cmd = lineIn.slice(0, 4).toUpperCase();
      if (cmd === "EHLO" || cmd === "HELO") sock.write("250 fake.smtp.invalid\r\n");
      else if (cmd === "RCPT") { rcpt.push(lineIn.replace(/^RCPT TO:\s*/i, "").replace(/[<>]/g, "")); sock.write("250 OK\r\n"); }
      else if (cmd === "DATA") { inData = true; sock.write("354 go ahead\r\n"); }
      else if (cmd === "QUIT") { sock.write("221 bye\r\n"); sock.end(); }
      else sock.write("250 OK\r\n");
    }
  });
});
await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
const hooks: string[] = [];
const hook = http.createServer((req, res) => { let b = ""; req.on("data", (c) => { b += c; }); req.on("end", () => { hooks.push(b); res.writeHead(200); res.end("ok"); }); });
await new Promise<void>((r) => hook.listen(0, "127.0.0.1", r));
const HOOK = `http://127.0.0.1:${(hook.address() as AddressInfo).port}/team`;
const ENV_KEYS = ["STAFF_ALERT_TO", "STAFF_ALERT_WEBHOOK_URL", "STAFF_DIGEST_HOUR", "SMTP_HOST", "SMTP_PORT", "SMTP_FROM", "SMTP_SECURE", "SMTP_USER", "SMTP_PASS"];
const smtpEnv = { SMTP_HOST: "127.0.0.1", SMTP_PORT: String((smtp.address() as AddressInfo).port), SMTP_SECURE: "false", SMTP_FROM: "alerts@keelix.invalid" };
function setEnv(vars: Record<string, string>): void {
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, vars);
}
const digestRows = () => db.query<{ ref: string; recipient: string; delivery_status: string; org_id: string }>("SELECT ref, recipient, delivery_status, org_id FROM staff_notifications WHERE kind = 'digest' ORDER BY created_at, rowid");
const linksIn = (data: string) => [...new Set([...data.matchAll(/#\/project\/([A-Za-z0-9-]+)/g)].map((m) => m[1]))].sort();
const sorted = (a: string[]) => [...a].sort();
let day = 3;
const at7 = () => new Date(2026, 11, day, 7, 5, 0);

await run("SETUP: every fixture job is on the team's list (next step is ours)", async () => {
  const built = await sa.buildStaffDigest(db, DEFAULT_ORG_ID, at7());
  assert.deepEqual(sorted(built.items.map((i) => i.id)), sorted([...danaJobs, leeJob, boxJob, kimJob, ...nobodyJobs]));
});

await run("ALERTS OFF: no channel configured, so nothing is sent or recorded as sent", async () => {
  setEnv({ ...smtpEnv, STAFF_DIGEST_HOUR: "7" });
  mails.length = 0;
  assert.deepEqual(await sa.sendStaffDigestsIfDue(db, at7()), []);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(mails.length, 0);
  assert.equal(digestRows().length, 0);
});

await run("MUST PASS: each holder gets one digest of only their jobs; Sam (nothing) and the client-address login get none", async () => {
  day = 4;
  setEnv({ ...smtpEnv, STAFF_DIGEST_HOUR: "7", STAFF_ALERT_TO: "team@keelix.invalid" });
  mails.length = 0;
  assert.deepEqual(await sa.sendStaffDigestsIfDue(db, at7()), [DEFAULT_ORG_ID]);
  await new Promise((r) => setTimeout(r, 200));
  const to = (addr: string) => mails.filter((m) => m.rcpt.length === 1 && m.rcpt[0] === addr);
  assert.equal(to("dana@team.example.test").length, 1, "one for Dana");
  assert.equal(to("lee@team.example.test").length, 1, "one for Lee");
  assert.deepEqual(linksIn(to("dana@team.example.test")[0].data), sorted(danaJobs), "Dana's holds only Dana's jobs");
  assert.deepEqual(linksIn(to("lee@team.example.test")[0].data), [leeJob], "Lee's holds only Lee's job");
  assert.match(to("dana@team.example.test")[0].data, /2 of your jobs need you today/);
  assert.equal(mails.length, 3, "the lead + Dana + Lee; nobody else");
  for (const m of mails) {
    assert.ok(!m.rcpt.includes("sam@team.example.test"), "Sam holds nothing");
    assert.ok(!m.rcpt.includes("office@client.example.test"), "never a client address");
    assert.ok(!m.rcpt.includes("kim@otherclient.example.test"), "never another client's address either");
    assert.ok(!m.rcpt.includes("b@orgb.example.test"), "never another org's login");
    assert.ok(!linksIn(m.data).includes(orgBJob), "never another org's job");
  }
  const rows = digestRows();
  assert.deepEqual(sorted(rows.map((r) => r.ref)), sorted(["2026-12-04", `2026-12-04:${dana.id}`, `2026-12-04:${lee.id}`]));
  assert.ok(rows.every((r) => r.delivery_status === "sent" && r.org_id === DEFAULT_ORG_ID));
});

await run("MUST PASS: the lead digest goes to the shared list with every job, nobody's first, holders named", () => {
  const lead = mails.find((m) => m.rcpt.length === 1 && m.rcpt[0] === "team@keelix.invalid");
  assert.ok(lead, "a lead digest to the shared list");
  assert.deepEqual(linksIn(lead!.data), sorted([...danaJobs, leeJob, boxJob, kimJob, ...nobodyJobs]));
  const text = lead!.data.split(/Content-Type: text\/html/i)[0];
  const firstHeld = Math.min(...danaJobs.map((id) => text.indexOf(`#/project/${id}`)));
  for (const id of nobodyJobs) assert.ok(text.indexOf(`#/project/${id}`) < firstHeld, "an unheld job comes before every held one");
  assert.match(text, /Nobody holds these yet/);
  assert.match(text, /\(Dana Staff\)/);
  assert.match(text, /\(Lee Staff\)/);
});

await run("once a day: the same day again sends nothing", async () => {
  mails.length = 0;
  assert.deepEqual(await sa.sendStaffDigestsIfDue(db, new Date(2026, 11, 4, 9, 0, 0)), []);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(mails.length, 0);
});

await run("without SMTP (webhook only): the lead goes by webhook; no personal digest is recorded or sent", async () => {
  day = 5;
  setEnv({ STAFF_DIGEST_HOUR: "7", STAFF_ALERT_WEBHOOK_URL: HOOK });
  mails.length = 0; hooks.length = 0;
  assert.deepEqual(await sa.sendStaffDigestsIfDue(db, at7()), [DEFAULT_ORG_ID]);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(hooks.length, 1, "the lead, once");
  assert.equal(mails.length, 0);
  assert.deepEqual(digestRows().filter((r) => r.ref.startsWith("2026-12-05")).map((r) => r.ref), ["2026-12-05"]);
});

await run("MUST EXCLUDE: a login whose address any client of the org carries is never a digest address", () => {
  assert.equal(ja.addressIsClientSide(db, DEFAULT_ORG_ID, "office@client.example.test"), true);
  assert.equal(ja.addressIsClientSide(db, DEFAULT_ORG_ID, "OFFICE@client.example.test "), true, "case and spaces do not hide it");
  assert.equal(ja.addressIsClientSide(db, DEFAULT_ORG_ID, "dana@team.example.test"), false);
});

smtp.close();
hook.close();
db.close();
fs.rmSync(scratch, { recursive: true, force: true });
if (failures) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\njobDigest: all checks passed.");
process.exit(0); // background chain timers the created projects queued would hold the process open
