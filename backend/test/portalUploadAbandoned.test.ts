// THE FAST PORTAL UPLOAD'S EDGES (clientPortalUpload.ts, review of 978a8a97): what happens when the
// background read is lost, when a stranger's email dresses up as a portal upload, and when a client
// sends files no slot can take.
//
//   MUST PASS    — a read the queue gives up on (interrupted twice, past its retry budget) settles
//                  the upload as unsorted "failed": staff see it in Unsorted, its file is still kept,
//                  the tracker says "Received: with the Keelix team"; an upload stored but never
//                  queued (the process died between the two) is settled the same way when the
//                  worker starts; a send with no usable file is answered "received" at once, each
//                  file with its reason, with no job queued and no model read, and still counts
//                  against the day's cap; a send with one bad file and one good one answers
//                  "reading" with the bad one's reason beside it.
//   MUST NOT     — the sweep settle an upload whose read is still queued or running; an email whose
//                  From reads "client portal" show on that client's tracker or spend its day cap.
//
// Separate from clientPortalUpload.test.ts on purpose: that suite asserts every portal read ended
// "done", and these scenarios leave failed jobs behind.
// Synthetic data only: made-up names, example.test domains, generated PDFs. No network.
//   npx tsx backend/test/portalUploadAbandoned.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "portal-upload-abandoned-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_TEST_SEAMS = "1";
process.env.CLIENT_PORTAL_MAX_JOBS_PER_DAY = "3";
process.env.AUTO_STAGE_STEPS = "off";
process.env.EMAIL_INTAKE_ADDRESS = "intake@keelix.example.test";
delete process.env.CLIENT_PORTAL_UPLOADS;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.SMTP_HOST;

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { ensureClientPortalToken, clientPortalPayload } = await import("../src/clientPortal");
const { submitPortalJob, setPortalUploadExtractorForTests, portalUploadGate, settleAbandonedPortalUploads } = await import("../src/clientPortalUpload");
const { emailIntakeFile, listEmailIntake, processIntakeMessages, receivePortalUpload, intakeClientInOrg } = await import("../src/emailIntake");
const { clientPortalUploads } = await import("../src/portalUploadRows");
const { drainPendingJobs, recoverOrphanedJobs, startJobWorker } = await import("../src/jobQueue");
const { PDFDocument, StandardFonts } = await import("pdf-lib");

let failures = 0;
const run = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.stack || err.message : String(err)}`); }
};

const db = await openDatabase();
const acme = createClient(db, { companyName: "Acme Synthetic Solar", businessEmail: "office@acme.example.test", intakeTag: "acme" });
const acmeToken = ensureClientPortalToken(db, acme.id);

async function pdf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  lines.forEach((line, i) => page.drawText(line, { x: 40, y: 740 - i * 18, size: 11, font }));
  return Buffer.from(await doc.save());
}
const PLAN = await pdf(["PV-1 COVER SHEET", "Address: 101 Synthetic Way, Salem, OR 97301"]);
const PLAN_SLOW = await pdf(["PV-1 COVER SHEET", "SYNTHETIC-SLOW", "Address: 707 Patience Road, Albany, OR 97321"]);
const PLAN_LOST = await pdf(["PV-1 COVER SHEET", "Address: 404 Vanished Court, Bend, OR 97701"]);

const seen: string[] = [];
setPortalUploadExtractorForTests(async (t) => {
  seen.push(t.planText);
  if (t.planText.includes("SYNTHETIC-SLOW")) await new Promise((r) => setTimeout(r, 1500));
  const street = /Address: ([^,]+), ([^,]+), ([A-Z]{2}) (\d{5})/.exec(t.planText);
  return {
    provider: "claude",
    fields: street ? {
      street: { value: street[1], confidence: 0.95 }, city: { value: street[2], confidence: 0.95 },
      state: { value: street[3], confidence: 0.95 }, zip: { value: street[4], confidence: 0.95 },
      owner: { value: "Pat Example", confidence: 0.9 },
    } : {},
    lowConfidenceFields: [],
    notes: "",
  } as never;
});

type IntakeRow = { id: string; status: string; reason: string; project_id: string | null; client_id: string; org_id: string; files_json: string };
const rowOf = (intakeId: string) => db.get<IntakeRow>("SELECT * FROM email_intake_messages WHERE id = ?", [intakeId])!;
async function waitFor<T>(what: string, fn: () => T | undefined | null | false, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const jobFor = (intakeId: string) => db.query<{ id: string; status: string; retry_count: number; error: string; payload: string }>(
  "SELECT id, status, retry_count, error, payload FROM job_queue WHERE job_type = 'client_portal_upload'",
).find((j) => JSON.parse(j.payload).intakeId === intakeId);
const portalRowsOf = (clientId: string) => Number(db.get<{ n: number }>(
  "SELECT COUNT(*) AS n FROM email_intake_messages WHERE client_id = ? AND substr(message_key, 1, 14) = 'client-portal:'", [clientId])?.n ?? 0);

// THE GATE (the route's own middleware) for the cap checks.
function gateStatus(token: string): number {
  let status = 0;
  const req = { params: { token }, headers: { "content-length": "1000" } };
  const res = { setHeader() { return res; }, status(code: number) { status = code; return res; }, json() { return res; } };
  portalUploadGate(db, () => () => { status = 0; })(req as never, res as never, () => undefined);
  return status;
}

await run("a read interrupted twice (past its retry budget) settles unsorted 'failed': in staff Unsorted, file kept, tracker 'Received'", async () => {
  // All synchronous, as a restart is: the enqueue's kick is a macrotask, so nothing reads this job
  // before both interruptions have happened.
  const { intakeId } = submitPortalJob(db, acmeToken, [{ filename: "lost-plans.pdf", content: PLAN_LOST, slot: "plan_set" }]);
  const job = jobFor(intakeId)!;
  db.run("UPDATE job_queue SET status = 'running', started_at = ? WHERE id = ?", [new Date().toISOString(), job.id]);
  recoverOrphanedJobs(db, { startup: true });
  assert.equal(jobFor(intakeId)!.status, "pending", "the first interruption re-queues it");
  db.run("UPDATE job_queue SET status = 'running', started_at = ? WHERE id = ?", [new Date().toISOString(), job.id]);
  recoverOrphanedJobs(db, { startup: true });
  const failed = jobFor(intakeId)!;
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /exceeded retry budget/);
  const row = await waitFor("the abandoned upload to settle", () => rowOf(intakeId).status !== "reading" && rowOf(intakeId));
  assert.equal(row.status, "unsorted");
  assert.equal(row.reason, "failed");
  assert.equal(row.project_id, null);
  const staff = listEmailIntake(db, DEFAULT_ORG_ID).unsorted.find((r) => r.id === intakeId);
  assert.ok(staff, "staff see it in Unsorted");
  const kept = emailIntakeFile(db, intakeId, 0, DEFAULT_ORG_ID);
  assert.deepEqual(fs.readFileSync(kept.path), PLAN_LOST, "the file is still kept");
  const uploads = clientPortalPayload(db, acmeToken)!.uploads;
  assert.deepEqual(uploads.map((u) => [u.state, u.label]), [["received", "Received: with the Keelix team"]]);
  assert.equal(seen.filter((t) => t.includes("Vanished Court")).length, 0, "it was never read");
});

await run("an upload stored but never queued (died between the two) is settled when the worker starts", async () => {
  const client = intakeClientInOrg(db, acme.id, DEFAULT_ORG_ID)!;
  const row = receivePortalUpload(db, { client, files: [{ filename: "orphan.pdf", content: PLAN_LOST, slot: "plan_set" }] });
  assert.equal(rowOf(row.id).status, "reading");
  process.env.JOB_WORKER_INTERVAL_MS = String(60 * 60_000);
  const timer = startJobWorker(db);
  try {
    const settled = await waitFor("the worker's start to settle it", () => rowOf(row.id).status !== "reading" && rowOf(row.id));
    assert.equal(settled.status, "unsorted");
    assert.equal(settled.reason, "failed");
    assert.ok(listEmailIntake(db, DEFAULT_ORG_ID).unsorted.some((r) => r.id === row.id));
  } finally {
    clearInterval(timer);
  }
});

await run("the sweep never settles an upload whose read is queued or running", async () => {
  // A fresh client: the cap of 3 is per link.
  const slow = createClient(db, { companyName: "Patience Synthetic Solar", businessEmail: "office@patience.example.test" });
  const slowToken = ensureClientPortalToken(db, slow.id);
  const { intakeId } = submitPortalJob(db, slowToken, [{ filename: "slow.pdf", content: PLAN_SLOW, slot: "plan_set" }]);
  assert.deepEqual(settleAbandonedPortalUploads(db), [], "queued: not swept");
  assert.equal(rowOf(intakeId).status, "reading");
  await waitFor("the read to start", () => { void drainPendingJobs(db).catch(() => null); return jobFor(intakeId)!.status === "running"; });
  assert.deepEqual(settleAbandonedPortalUploads(db), [], "running: not swept");
  assert.equal(rowOf(intakeId).status, "reading");
  const done = await waitFor("the read to place it", () => rowOf(intakeId).status !== "reading" && rowOf(intakeId));
  assert.equal(done.status, "created", "the read itself placed it");
});

await run("an email whose From reads 'client portal' is not a portal upload: not on the tracker, not in the day cap", async () => {
  const before = clientPortalUploads(db, acme.id).length;
  const capRows = portalRowsOf(acme.id);
  const b64 = Buffer.from(PLAN).toString("base64").replace(/.{76}/g, "$&\r\n");
  const raw = Buffer.from([
    "From: \"Totally Keelix\" <client portal>",
    "To: intake+acme@keelix.example.test",
    "Subject: Your permit",
    "Message-ID: <spoof-1@elsewhere.example.test>",
    "Date: Wed, 02 Dec 2026 10:00:00 +0000",
    "MIME-Version: 1.0",
    "Content-Type: multipart/mixed; boundary=\"b1\"",
    "",
    "--b1",
    "Content-Type: text/plain",
    "",
    "See attached.",
    "--b1",
    "Content-Type: application/pdf; name=\"CALL 555-0100 TO CONFIRM.pdf\"",
    "Content-Disposition: attachment; filename=\"CALL 555-0100 TO CONFIRM.pdf\"",
    "Content-Transfer-Encoding: base64",
    "",
    b64,
    "--b1--",
    "",
  ].join("\r\n"));
  await processIntakeMessages(db, [raw], { extract: async () => ({ provider: "claude", fields: {}, lowConfidenceFields: [], notes: "" }) as never, send: async () => undefined });
  const spoof = db.get<{ sender: string; client_id: string; status: string; message_key: string }>(
    "SELECT sender, client_id, status, message_key FROM email_intake_messages WHERE message_key LIKE 'mid:%spoof-1%'");
  assert.ok(spoof, "the email was recorded");
  assert.equal(spoof.sender, "client portal", "its sender text is the portal's display name");
  assert.equal(spoof.client_id, acme.id, "and it names the client by its tag");
  const uploads = clientPortalUploads(db, acme.id);
  assert.equal(uploads.length, before, "it is not on the client's tracker");
  assert.ok(!JSON.stringify(clientPortalPayload(db, acmeToken)).includes("555-0100"), "the stranger's file name never reaches the tracker");
  assert.equal(portalRowsOf(acme.id), capRows, "and it is not a portal row");
  // Acme has sent 2 jobs from its page (the cap is 3): the stranger's email must not be the third.
  assert.equal(capRows, 2);
  assert.equal(gateStatus(acmeToken), 0, "the stranger's email spent none of the link's day");
});

await run("a send with no usable file: 'received' at once, each file's reason, no job, no read, the cap counted once", async () => {
  const empty = createClient(db, { companyName: "Hollow Synthetic Solar", businessEmail: "office@hollow.example.test" });
  const emptyToken = ensureClientPortalToken(db, empty.id);
  const reads = seen.length;
  const jobsBefore = Number(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM job_queue WHERE job_type = 'client_portal_upload'")?.n ?? 0);
  const { page, intakeId } = submitPortalJob(db, emptyToken, [
    { filename: "plans.pdf", content: Buffer.alloc(0), slot: "plan_set" },
    { filename: "plans.txt", content: Buffer.from("just some text"), slot: "structural_letter" },
  ]);
  assert.equal(page.outcome, "received");
  assert.match(page.message, /None of these files is a PDF or a photo we can use/);
  assert.match(page.message, /Keelix/);
  assert.deepEqual(page.files.map((f) => [f.name, f.slotLabel, f.refused]), [
    ["plans.pdf", "", "The file is empty."],
    ["plans.txt", "", page.files[1].refused],
  ]);
  assert.match(page.files[1].refused || "", /not a PDF or a photo/);
  const row = rowOf(intakeId);
  assert.equal(row.status, "unsorted", "settled in the same step");
  assert.equal(row.reason, "no_usable_attachments");
  assert.ok(listEmailIntake(db, DEFAULT_ORG_ID).unsorted.some((r) => r.id === intakeId), "staff see it");
  const jobsAfter = Number(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM job_queue WHERE job_type = 'client_portal_upload'")?.n ?? 0);
  assert.equal(jobsAfter, jobsBefore, "no read queued");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(seen.length, reads, "no model read");
  assert.equal(portalRowsOf(empty.id), 1, "counted against the cap, once");
  assert.equal(clientPortalPayload(db, emptyToken)!.uploads[0].state, "received");
  // The cap is 3 here: two more sends spend it, the gate then refuses.
  submitPortalJob(db, emptyToken, [{ filename: "e.pdf", content: Buffer.alloc(0), slot: "plan_set" }]);
  submitPortalJob(db, emptyToken, [{ filename: "e.pdf", content: Buffer.alloc(0), slot: "plan_set" }]);
  assert.equal(gateStatus(emptyToken), 429);
});

await run("one bad file and one good one: 'reading', the bad one's reason beside it, the good one read", async () => {
  const mixed = createClient(db, { companyName: "Mixed Synthetic Solar", businessEmail: "office@mixed.example.test" });
  const mixedToken = ensureClientPortalToken(db, mixed.id);
  const { page, intakeId } = submitPortalJob(db, mixedToken, [
    { filename: "blank.pdf", content: Buffer.alloc(0), slot: "structural_letter" },
    { filename: "plans.pdf", content: PLAN, slot: "plan_set" },
  ]);
  assert.equal(page.outcome, "reading");
  assert.deepEqual(page.files.map((f) => [f.name, f.slotLabel, f.refused ?? ""]), [
    ["blank.pdf", "", "The file is empty."],
    ["plans.pdf", "Plan set", ""],
  ]);
  const row = await waitFor("the read to place it", () => {
    void drainPendingJobs(db).catch(() => null);
    return rowOf(intakeId).status !== "reading" && rowOf(intakeId);
  });
  assert.equal(row.status, "created");
});

setPortalUploadExtractorForTests(null);
console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);
