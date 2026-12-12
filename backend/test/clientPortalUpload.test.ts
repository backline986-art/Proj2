// "SEND A NEW JOB" ON THE CLIENT'S PORTAL PAGE (clientPortalUpload.ts): five labelled boxes, stored
// and answered at once, then read in a background job (client_portal_upload) through email intake's
// own per-job pipeline (emailIntake.placeIntakeJob).
//
//   MUST PASS    — the send answers "reading" with each file in its box BEFORE the model read
//                  finishes (a 3 s read, an answer well under 1 s); the tracker shows the upload as
//                  "Reading your plan set" until the read settles, then the job as a project; a job
//                  sent with the tracking token becomes a project of THAT client in ITS org; a file in
//                  a box lands in that box's slot whatever its name says; the same address sent again
//                  attaches (in the background); every job is an intake row staff see; a job whose
//                  address cannot be read, or whose read throws, is kept unsorted with its files on
//                  disk and the tracker says "Received: with the Keelix team" (never the reason); the
//                  read counts against the day's cap exactly once; a re-run of a settled job does nothing.
//   MUST NOT     — an unknown or blank token reaches any client (404); another client's token
//                  attaches to this client's job, or sees it on its tracker (rule 6); a job payload
//                  pointing at another client's upload is read; a photo is taken as the plan set; the
//                  page's answer carries a project id; the model sees another org; the link sends
//                  past its daily cap (429), even with sends in parallel, or while the door is
//                  switched off (404); an unknown link, a closed door, a spent cap or an oversized
//                  declared body reaches the body parser at all (the gate answers first).
//
// Synthetic data only: made-up names, example.test domains, generated PDFs. No network: the model
// read is the test seam (AUTOPILOT_TEST_SEAMS=1). The reads run on the real job queue (enqueueJob
// kicks a drain in this process).
//   npx tsx backend/test/clientPortalUpload.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "portal-upload-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_TEST_SEAMS = "1";
process.env.CLIENT_PORTAL_MAX_JOBS_PER_DAY = "6";
// Only the portal reads run on the queue here: a created project's local chain is not under test.
process.env.AUTO_STAGE_STEPS = "off";
delete process.env.CLIENT_PORTAL_UPLOADS;
delete process.env.EMAIL_INTAKE_ADDRESS;
delete process.env.ANTHROPIC_API_KEY;

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { ensureClientPortalToken, clientPortalPayload } = await import("../src/clientPortal");
const { submitPortalJob, portalUploadInfo, setPortalUploadExtractorForTests, portalUploadGate, runPortalUploadJob } = await import("../src/clientPortalUpload");
const { emailIntakeFile, listEmailIntake } = await import("../src/emailIntake");
const { drainPendingJobs } = await import("../src/jobQueue");
const { PDFDocument, StandardFonts } = await import("pdf-lib");

let failures = 0;
const run = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.stack || err.message : String(err)}`); }
};
const rejects = async (fn: () => unknown, status: number, label: string): Promise<void> => {
  try { await fn(); } catch (err) { assert.equal((err as { status?: number }).status, status, `${label}: ${(err as Error).message}`); return; }
  assert.fail(`${label}: expected HTTP ${status}, nothing was thrown`);
};

const db = await openDatabase();
const ORG_B = "org-portal-upload-b";
db.run("INSERT INTO orgs (id, name, edition, created_at) VALUES (?, ?, 'full', ?)", [ORG_B, ORG_B, new Date().toISOString()]);
const acme = createClient(db, { companyName: "Acme Synthetic Solar", businessEmail: "office@acme.example.test" });
const other = createClient(db, { companyName: "Other Synthetic Solar", businessEmail: "office@other.example.test" }, ORG_B);
const acmeToken = ensureClientPortalToken(db, acme.id);
const otherToken = ensureClientPortalToken(db, other.id);

async function pdf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  lines.forEach((line, i) => page.drawText(line, { x: 40, y: 740 - i * 18, size: 11, font }));
  return Buffer.from(await doc.save());
}
const PLAN = await pdf(["PV-1 COVER SHEET", "SOLAR PHOTOVOLTAIC SYSTEM", "Address: 101 Synthetic Way, Salem, OR 97301", "Module model Q.PEAK 400"]);
const PLAN_SLOW = await pdf(["PV-1 COVER SHEET", "SYNTHETIC-SLOW", "Address: 707 Patience Road, Albany, OR 97321"]);
const PLAN_NO_ADDRESS = await pdf(["PV-1 COVER SHEET", "SOLAR PHOTOVOLTAIC SYSTEM", "Scale 1/8 inch"]);
const PLAN_THROW = await pdf(["PV-1 COVER SHEET", "SYNTHETIC-THROW", "Address: 303 Fixture Lane, Eugene, OR 97401"]);
const CALCS = await pdf(["STRUCTURAL CALCULATIONS", "Rafters adequate for 3 psf added dead load"]);
const BILL = await pdf(["Your bill", "Billing period Oct 2026", "Amount due $12.34"]);
// A real JPEG header is all the sniffer reads.
const PHOTO = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);

const SLOW_MS = 3000;
const seen: Array<{ input: Record<string, string>; orgId: string }> = [];
setPortalUploadExtractorForTests(async (t, orgId) => {
  seen.push({ input: { ...t }, orgId });
  if (t.planText.includes("SYNTHETIC-SLOW")) await new Promise((r) => setTimeout(r, SLOW_MS));
  if (t.planText.includes("SYNTHETIC-THROW")) throw new Error("synthetic: model unavailable");
  const street = /Address: ([^,]+), ([^,]+), ([A-Z]{2}) (\d{5})/.exec(t.planText);
  return {
    provider: "claude",
    fields: {
      ...(street ? {
        street: { value: street[1], confidence: 0.95 }, city: { value: street[2], confidence: 0.95 },
        state: { value: street[3], confidence: 0.95 }, zip: { value: street[4], confidence: 0.95 },
      } : {}),
      owner: { value: "Pat Example", confidence: 0.9 },
      // A key the parser page never saves: must not steer the client (rule 6).
      client_id: { value: other.id, confidence: 1 },
    },
    lowConfidenceFields: [],
    notes: "",
  } as never;
});

type IntakeRow = { id: string; status: string; reason: string; project_id: string | null; client_id: string; org_id: string; files_json: string };
const rowOf = (intakeId: string) => db.get<IntakeRow>("SELECT * FROM email_intake_messages WHERE id = ?", [intakeId])!;
/** Wait for the background read of one send to settle (the queue runs it; a drain is nudged in case
 *  the kick landed while another drain was finishing). */
async function settled(intakeId: string, timeoutMs = 30_000): Promise<IntakeRow> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const row = rowOf(intakeId);
    if (row.status !== "reading") return row;
    void drainPendingJobs(db).catch(() => null);
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`the read of ${intakeId} did not settle in ${timeoutMs} ms`);
}
/** Send, then wait for the read: the page's answer and the settled row. */
async function send(token: string, files: Parameters<typeof submitPortalJob>[2]) {
  const { page, intakeId } = await submitPortalJob(db, token, files);
  return { page, intakeId, row: await settled(intakeId) };
}

const docsOf = (projectId: string) => db.query<{ doc_type: string; original_filename: string; source: string }>(
  "SELECT doc_type, original_filename, source FROM project_documents WHERE project_id = ? ORDER BY original_filename", [projectId]);
const projectsOf = (clientId: string) => db.query<{ id: string; org_id: string }>("SELECT id, org_id FROM projects WHERE client_id = ?", [clientId]);
const rowsOf = (clientId: string) => Number(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM email_intake_messages WHERE client_id = ?", [clientId])?.n ?? 0);

await run("an unknown or blank token reaches no client: 404 for the screen and for a send", async () => {
  await rejects(() => portalUploadInfo(db, ""), 404, "blank info");
  await rejects(() => portalUploadInfo(db, "no-such-token"), 404, "unknown info");
  await rejects(() => submitPortalJob(db, "", [{ filename: "plan.pdf", content: PLAN, slot: "plan_set" }]), 404, "blank send");
  await rejects(() => submitPortalJob(db, "no-such-token", [{ filename: "plan.pdf", content: PLAN, slot: "plan_set" }]), 404, "unknown send");
  assert.equal(seen.length, 0, "no model read for an unknown link");
  const info = portalUploadInfo(db, acmeToken);
  assert.equal(info.company, "Acme Synthetic Solar");
  assert.equal(info.enabled, true);
  assert.match(info.accept.plan_set, /application\/pdf/);
  assert.doesNotMatch(info.accept.plan_set, /image\//, "the plan set box offers PDFs only");
  assert.match(info.accept.meter_photo, /image\/jpeg/);
  assert.match(info.accept.other, /application\/pdf/);
  assert.match(info.accept.other, /image\/jpeg/, "the Other box takes PDFs and photos");
});

await run("an empty job is refused before any read", async () => {
  await rejects(() => submitPortalJob(db, acmeToken, []), 400, "empty");
});

let firstProject = "";
await run("four boxes -> 'reading' at once, then one project of the token's client in ITS org, each file in its box's slot", async () => {
  const { page, row } = await send(acmeToken, [
    { filename: "PLANSET.pdf", content: PLAN, slot: "plan_set" },
    // Named like a bill: the box says structural, and the box wins.
    { filename: "bill-scan.pdf", content: CALCS, slot: "structural_letter" },
    { filename: "statement.pdf", content: BILL, slot: "utility_bill" },
    { filename: "IMG_0042.jpg", content: PHOTO, slot: "meter_photo" },
  ]);
  assert.equal(page.outcome, "reading");
  assert.equal(page.address, "", "no address yet: the plan set is still being read");
  assert.match(page.message, /^Keelix is reading your plan set now; it will show on your projects page/);
  assert.ok(!("projectId" in page), "the page's answer carries no project id");
  assert.deepEqual(page.files.map((f) => f.slot), ["plan_set", "structural_letter", "utility_bill", "meter_photo"]);
  assert.deepEqual(page.files.map((f) => f.slotLabel), ["Plan set", "Structural calculations", "Utility bill", "Meter photo"]);
  assert.equal(row.status, "created");
  firstProject = row.project_id!;
  assert.ok(firstProject);
  const projects = projectsOf(acme.id);
  assert.equal(projects.length, 1);
  assert.equal(projects[0].org_id, DEFAULT_ORG_ID, "the client's org, never the model's client_id");
  assert.equal(projectsOf(other.id).length, 0, "the model's client_id steered nothing");
  assert.deepEqual(docsOf(firstProject).map((d) => [d.original_filename, d.doc_type, d.source]), [
    ["IMG_0042.jpg", "meter_photo", "client_portal"],
    ["PLANSET.pdf", "plan_set", "client_portal"],
    ["bill-scan.pdf", "structural_letter", "client_portal"],
    ["statement.pdf", "utility_bill", "client_portal"],
  ]);
  // The model read only the documents' text, for the client's own org.
  const last = seen.at(-1)!;
  assert.equal(last.orgId, DEFAULT_ORG_ID);
  assert.match(last.input.planText, /101 Synthetic Way/);
  assert.match(last.input.utilityBillText, /Amount due/);
  assert.match(last.input.structuralLetterText, /STRUCTURAL CALCULATIONS/);
  // Staff see it in the Email intake list, sent from the portal page; no server path leaks.
  const recent = listEmailIntake(db, DEFAULT_ORG_ID).recent;
  assert.equal(recent[0].sender, "client portal");
  assert.equal(recent[0].projectId, firstProject);
  assert.equal(recent[0].clientId, acme.id);
  assert.ok(!JSON.stringify(recent[0]).includes("stored"), "no kept-file path in the staff view");
  // Placed: the tracker shows the project and no pending upload.
  const tracker = clientPortalPayload(db, acmeToken)!;
  assert.equal(tracker.projects.length, 1);
  assert.equal(tracker.uploads.length, 0);
});

await run("a SLOW read (3 s): the send answers in < 1 s; the tracker shows 'Reading your plan set' until the job is placed", async () => {
  const t0 = performance.now();
  const { page, intakeId } = await submitPortalJob(db, acmeToken, [
    { filename: "patience-plans.pdf", content: PLAN_SLOW, slot: "plan_set" },
    { filename: "meter.jpg", content: PHOTO, slot: "meter_photo" },
  ]);
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `the send took ${Math.round(ms)} ms with a ${SLOW_MS} ms read behind it`);
  assert.equal(page.outcome, "reading");
  assert.deepEqual(page.files.map((f) => [f.name, f.slotLabel]), [["patience-plans.pdf", "Plan set"], ["meter.jpg", "Meter photo"]]);
  // Before the read finishes: the upload, reading, with the client's own files by box.
  const before = clientPortalPayload(db, acmeToken)!;
  assert.equal(before.uploads.length, 1);
  assert.equal(before.uploads[0].state, "reading");
  assert.equal(before.uploads[0].label, "Reading your plan set");
  assert.deepEqual(before.uploads[0].files, [{ name: "patience-plans.pdf", box: "Plan set" }, { name: "meter.jpg", box: "Meter photo" }]);
  assert.equal(before.projects.length, 1, "only the first job so far");
  // The other client's tracker never shows it (rule 6).
  assert.equal(clientPortalPayload(db, otherToken)!.uploads.length, 0);
  const row = await settled(intakeId);
  assert.equal(row.status, "created");
  assert.equal(row.client_id, acme.id);
  assert.equal(row.org_id, DEFAULT_ORG_ID);
  const after = clientPortalPayload(db, acmeToken)!;
  assert.equal(after.uploads.length, 0, "placed: the upload gives way to the job");
  assert.ok(after.projects.some((p) => p.id === row.project_id && /707 Patience Road/.test(p.address)), "the job is on the tracker");
  assert.equal(projectsOf(acme.id).find((p) => p.id === row.project_id)?.org_id, DEFAULT_ORG_ID);
});

await run("a photo in the plan set box is refused, not taken as the plan set; the same address attaches in the background", async () => {
  const { page, row, intakeId } = await send(acmeToken, [
    { filename: "plan.jpg", content: PHOTO, slot: "plan_set" },
    { filename: "plan-for-real.pdf", content: PLAN, slot: "plan_set" },
  ]);
  assert.equal(page.outcome, "reading");
  assert.equal(row.status, "attached");
  assert.equal(row.project_id, firstProject);
  const view = listEmailIntake(db, DEFAULT_ORG_ID).recent.find((r) => r.id === intakeId)!;
  const photo = view.files.find((f) => f.name === "plan.jpg")!;
  assert.match(photo.refused || "", /plan set must be a PDF/);
  assert.equal(projectsOf(acme.id).length, 2, "attached, not a third job");
  assert.ok(docsOf(firstProject).some((d) => d.original_filename === "plan-for-real.pdf"));
});

await run("the Other box names no slot: its files are sorted as an emailed job's are (plan set found, spec sheet kept as other, photo as photo)", async () => {
  const SPEC = await pdf(["Datasheet", "Q.PEAK 400"]);
  const sorter = createClient(db, { companyName: "Sorter Synthetic Solar", businessEmail: "office@sorter.example.test" });
  const sorterToken = ensureClientPortalToken(db, sorter.id);
  const PLAN_OTHER = await pdf(["PV-1 COVER SHEET", "SOLAR PHOTOVOLTAIC SYSTEM", "Address: 55 Elsewhere Court, Bend, OR 97701", "Module model Q.PEAK 400", "Inverter IQ8M"]);
  const { page, row } = await send(sorterToken, [
    { filename: "spec.pdf", content: SPEC, slot: "other" },
    { filename: "everything.pdf", content: PLAN_OTHER, slot: "other" },
    { filename: "roof.jpg", content: PHOTO, slot: "other" },
  ]);
  assert.equal(page.outcome, "reading");
  assert.deepEqual(page.files.map((f) => [f.slot, f.slotLabel]), [["other", "Other document"], ["other", "Other document"], ["other", "Other document"]]);
  assert.ok(page.files.every((f) => !f.refused));
  assert.equal(row.status, "created");
  assert.deepEqual(docsOf(row.project_id!).map((d) => [d.original_filename, d.doc_type]), [
    ["everything.pdf", "plan_set"],
    ["roof.jpg", "photo"],
    ["spec.pdf", "other"],
  ]);
});

await run("with the plan set box filled, a PDF in the Other box never becomes the plan set", async () => {
  const BIG_OTHER = await pdf(["Homeowners association approval letter", "The board approves the rooftop solar array", "at 909 Quiet Lane, Salem, OR 97301", "Signed", "HOA secretary", "Dated October 2026"]);
  const hoaClient = createClient(db, { companyName: "Hoa Synthetic Solar", businessEmail: "office@hoa.example.test" });
  const { row } = await send(ensureClientPortalToken(db, hoaClient.id), [
    { filename: "hoa.pdf", content: BIG_OTHER, slot: "other" },
    { filename: "plan.pdf", content: await pdf(["PV-1 COVER SHEET", "Address: 12 Short St, Salem, OR 97301"]), slot: "plan_set" },
  ]);
  assert.ok(["created", "attached"].includes(row.status), row.status);
  const docs = docsOf(row.project_id!);
  assert.equal(docs.find((d) => d.original_filename === "hoa.pdf")?.doc_type, "other");
  assert.equal(docs.find((d) => d.original_filename === "plan.pdf")?.doc_type, "plan_set");
});

await run("another client's token at the same address opens ITS OWN job (rule 6)", async () => {
  const { row } = await send(otherToken, [{ filename: "plan.pdf", content: PLAN, slot: "plan_set" }]);
  assert.equal(row.status, "created");
  assert.notEqual(row.project_id, firstProject);
  const theirs = projectsOf(other.id);
  assert.equal(theirs.length, 1);
  assert.equal(theirs[0].org_id, ORG_B);
  assert.equal(row.org_id, ORG_B);
  assert.equal(seen.at(-1)!.orgId, ORG_B);
  assert.equal(docsOf(firstProject).filter((d) => d.original_filename === "plan.pdf").length, 0, "nothing attached to Acme's job");
  // Each tracker carries its own jobs only.
  assert.ok(!clientPortalPayload(db, acmeToken)!.projects.some((p) => p.id === row.project_id));
  assert.ok(!clientPortalPayload(db, otherToken)!.projects.some((p) => p.id === firstProject));
});

await run("a job payload pointing at another client's upload reads nothing (rule 6)", async () => {
  const { intakeId } = submitPortalJob(db, otherToken, [{ filename: "plan.pdf", content: PLAN_SLOW, slot: "plan_set" }]);
  const reads = seen.length;
  // Acme's client id, Acme's org, the other client's upload.
  await assert.rejects(() => runPortalUploadJob(db, { id: "forged", orgId: DEFAULT_ORG_ID, payload: { intakeId, clientId: acme.id } }), /not this client's/);
  // The right client but the wrong org.
  await assert.rejects(() => runPortalUploadJob(db, { id: "forged-2", orgId: DEFAULT_ORG_ID, payload: { intakeId, clientId: other.id } }), /not this client's/);
  assert.equal(seen.length, reads, "no model read for a forged job");
  const row = await settled(intakeId);
  assert.equal(row.client_id, other.id);
  assert.equal(projectsOf(acme.id).length, 2, "nothing of Acme's was created or attached");
});

await run("no readable address -> kept unsorted with its files on disk; the tracker says 'Received: with the Keelix team', never why", async () => {
  const { row, intakeId } = await send(acmeToken, [
    { filename: "scan.pdf", content: PLAN_NO_ADDRESS, slot: "plan_set" },
    { filename: "meter.jpg", content: PHOTO, slot: "meter_photo" },
  ]);
  assert.equal(row.status, "unsorted");
  assert.equal(row.reason, "address_unreadable");
  assert.equal(row.project_id, null);
  const staff = listEmailIntake(db, DEFAULT_ORG_ID).unsorted.find((r) => r.id === intakeId)!;
  assert.ok(staff, "an unsorted intake row for staff");
  assert.equal(staff.files.length, 2);
  const kept = emailIntakeFile(db, staff.id, 0, DEFAULT_ORG_ID);
  assert.ok(fs.existsSync(kept.path), "the file is kept");
  assert.deepEqual(fs.readFileSync(kept.path), PLAN_NO_ADDRESS);
  // Outside its org it is a 404, never a 403 (rule 6).
  await rejects(() => emailIntakeFile(db, staff.id, 0, ORG_B), 404, "cross-org kept file");
  const uploads = clientPortalPayload(db, acmeToken)!.uploads;
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].state, "received");
  assert.equal(uploads[0].label, "Received: with the Keelix team");
  const json = JSON.stringify(uploads);
  for (const leak of ["address_unreadable", "reason", intakeId, "stored", "email-intake", "projectId"]) {
    assert.ok(!json.includes(leak), `the tracker carries no ${leak}`);
  }
});

await run("a read that throws -> unsorted 'failed', counted against the cap exactly once, nothing left in flight", async () => {
  const rowsBefore = rowsOf(acme.id);
  const { page, row, intakeId } = await send(acmeToken, [{ filename: "plan.pdf", content: PLAN_THROW, slot: "plan_set" }]);
  assert.equal(page.outcome, "reading", "the page never 500s");
  assert.equal(row.status, "unsorted");
  assert.equal(row.reason, "failed");
  assert.equal(rowsOf(acme.id), rowsBefore + 1, "one row: the reservation became the outcome");
  const staff = listEmailIntake(db, DEFAULT_ORG_ID).unsorted.find((r) => r.id === intakeId);
  assert.ok(staff && staff.files.length === 1);
  // A re-run (the queue after a restart) of a settled job does nothing and reads nothing.
  const reads = seen.length;
  const again = await runPortalUploadJob(db, { id: "rerun", orgId: DEFAULT_ORG_ID, payload: { intakeId, clientId: acme.id } });
  assert.equal(again.alreadySettled, true);
  assert.equal(seen.length, reads);
  assert.equal(rowOf(intakeId).reason, "failed");
});

// THE GATE BEFORE THE BODY: the route's own middleware, with a body parser that fails the test if reached.
function gateCall(token: string, contentLength?: number): { status: number; parsed: boolean; closed: boolean } {
  let status = 0; let parsed = false; let closed = false;
  const req = { params: { token }, headers: contentLength === undefined ? {} : { "content-length": String(contentLength) } };
  const res = {
    setHeader(name: string, value: string) { if (name.toLowerCase() === "connection" && value === "close") closed = true; return res; },
    status(code: number) { status = code; return res; },
    json() { return res; },
  };
  portalUploadGate(db, () => () => { parsed = true; })(req as never, res as never, () => { throw new Error("next() without the body parser"); });
  return { status, parsed, closed };
}

await run("the link stops at its daily cap (429) and nothing past it is read; a job still being read counts, once", async () => {
  const capper = createClient(db, { companyName: "Capper Synthetic Solar", businessEmail: "office@capper.example.test" });
  const capperToken = ensureClientPortalToken(db, capper.id);
  // Five placed, the sixth still being read (the slow plan set): the cap is 6.
  for (let i = 0; i < 5; i++) await send(capperToken, [{ filename: "plan.pdf", content: PLAN, slot: "plan_set" }]);
  const sixth = submitPortalJob(db, capperToken, [{ filename: "slow.pdf", content: PLAN_SLOW, slot: "plan_set" }]);
  assert.equal(rowOf(sixth.intakeId).status, "reading");
  await rejects(() => submitPortalJob(db, capperToken, [{ filename: "plan.pdf", content: PLAN, slot: "plan_set" }]), 429, "over the cap while one is being read");
  assert.equal(gateCall(capperToken, 1000).status, 429, "the gate counts the job being read too");
  await settled(sixth.intakeId);
  assert.equal(gateCall(capperToken, 1000).status, 429, "and still counts it once it settles");
  assert.equal(rowsOf(capper.id), 6, "six rows for six jobs: none counted twice, none refused past the cap written");
  // The cap is per link: the other client still sends.
  const { row } = await send(otherToken, [{ filename: "plan.pdf", content: PLAN, slot: "plan_set" }]);
  assert.equal(row.status, "attached");
});

await run("the gate answers an unknown link, a spent cap and an oversized body WITHOUT reading the body", async () => {
  for (const token of ["", "no-such-token"]) {
    const r = gateCall(token, 150 * 1024 * 1024);
    assert.deepEqual([r.status, r.parsed, r.closed], [404, false, true], `unknown link ${JSON.stringify(token)}`);
  }
  // Over the 100 MB default, declared.
  const big = gateCall(otherToken, 101 * 1024 * 1024);
  assert.deepEqual([big.status, big.parsed], [413, false]);
  // A good link under the cap reaches the parser, and only then.
  const ok = gateCall(otherToken, 5 * 1024 * 1024);
  assert.deepEqual([ok.status, ok.parsed], [0, true]);
});

await run("two sends in parallel at cap minus one: exactly one is taken, the other is 429 with no model read", async () => {
  const racer = createClient(db, { companyName: "Racer Synthetic Solar", businessEmail: "office@racer.example.test" });
  const racerToken = ensureClientPortalToken(db, racer.id);
  for (let i = 0; i < 5; i++) await send(racerToken, [{ filename: "plan.pdf", content: PLAN, slot: "plan_set" }]);
  const reads = seen.length;
  const both = await Promise.allSettled([
    (async () => submitPortalJob(db, racerToken, [{ filename: "a.pdf", content: PLAN, slot: "plan_set" }]))(),
    (async () => submitPortalJob(db, racerToken, [{ filename: "b.pdf", content: PLAN, slot: "plan_set" }]))(),
  ]);
  const taken = both.filter((r) => r.status === "fulfilled") as Array<PromiseFulfilledResult<ReturnType<typeof submitPortalJob>>>;
  assert.equal(taken.length, 1, "exactly one taken");
  const refused = both.find((r) => r.status === "rejected") as PromiseRejectedResult;
  assert.equal((refused.reason as { status?: number }).status, 429);
  await settled((await taken[0].value).intakeId);
  assert.equal(seen.length, reads + 1, "one model read, not two");
  assert.equal(gateCall(racerToken, 1000).status, 429);
});

await run("CLIENT_PORTAL_UPLOADS=off closes the door (404) and the screen says so", async () => {
  process.env.CLIENT_PORTAL_UPLOADS = "off";
  try {
    assert.equal(portalUploadInfo(db, otherToken).enabled, false);
    const gated = gateCall(otherToken, 1000);
    assert.deepEqual([gated.status, gated.parsed], [404, false], "the gate refuses before the body while switched off");
    await rejects(() => submitPortalJob(db, otherToken, [{ filename: "plan.pdf", content: PLAN, slot: "plan_set" }]), 404, "switched off");
  } finally {
    delete process.env.CLIENT_PORTAL_UPLOADS;
  }
});

// ── #736: AN UPLOAD THAT COULD NOT BECOME A JOB TELLS THE CLIENT WHY, AND STAFF CAN ASK FOR A NEW PLAN SET ──
const { askClientForPlanSet } = await import("../src/emailIntake");
const told = createClient(db, { companyName: "Told Synthetic Solar", businessEmail: "office@told.example.test" });
const toldToken = ensureClientPortalToken(db, told.id);
const age = (intakeId: string, minutes: number) => db.run("UPDATE email_intake_messages SET created_at = ? WHERE id = ?", [new Date(Date.now() - minutes * 60_000).toISOString(), intakeId]);
const toldUpload = () => clientPortalPayload(db, toldToken)!.uploads;
const LEAKS = ["address_unreadable", "no_usable_attachments", "plan_set_names_another_client", "reason", "stored", "email-intake", "projectId"];

await run("#736 unreadable plan set: quiet at first; after the set time the card says why and what to do, in fixed words", async () => {
  const { row, intakeId } = await send(toldToken, [{ filename: "scan.pdf", content: PLAN_NO_ADDRESS, slot: "plan_set" }]);
  assert.equal(row.reason, "address_unreadable");
  assert.equal(toldUpload()[0].notice, undefined, "a person may still place it: no notice yet");
  age(intakeId, 45);
  const u = toldUpload().find((x) => x.files.some((f) => f.name === "scan.pdf"))!;
  assert.match(String(u.notice), /could not read an address on the plan set/);
  assert.equal(u.label, "We need a new plan set");
  const json = JSON.stringify(toldUpload());
  for (const leak of [...LEAKS, intakeId]) assert.ok(!json.includes(leak), `the tracker carries no ${leak}`);
  // Placed or dismissed by a person: the card goes.
  db.run("UPDATE email_intake_messages SET status = 'dismissed' WHERE id = ?", [intakeId]);
  assert.equal(toldUpload().some((x) => x.files.some((f) => f.name === "scan.pdf")), false);
});

await run("#736 a utility bill in the Plan set box is flagged for staff and named on the client's card", async () => {
  const BILL_IN_PLAN_BOX = await pdf(["Synthetic Power Co", "Statement date 11/02/2026", "Account number 0000-0000", "Billing period Oct 2026", "Usage 612 kWh", "Amount due $88.10"]);
  const { row, intakeId } = await send(toldToken, [{ filename: "October.pdf", content: BILL_IN_PLAN_BOX, slot: "plan_set" }]);
  assert.equal(row.status, "unsorted");
  const staff = listEmailIntake(db, DEFAULT_ORG_ID).unsorted.find((r) => r.id === intakeId)!;
  assert.equal(staff.files[0].boxMismatch, "bill");
  assert.equal(staff.portalUpload, true);
  age(intakeId, 45);
  const u = toldUpload().find((x) => x.files.some((f) => f.name === "October.pdf"))!;
  assert.match(String(u.notice), /reads as a utility bill, not a plan set/);
  db.run("UPDATE email_intake_messages SET status = 'dismissed' WHERE id = ?", [intakeId]);
});

await run("#736 one click 'Ask the client for a new plan set': on the tracker at once, recorded once, portal uploads only, 404 outside the org", async () => {
  const { intakeId } = await send(toldToken, [{ filename: "blurry.pdf", content: PLAN_NO_ADDRESS, slot: "plan_set" }]);
  assert.equal(toldUpload().find((x) => x.files.some((f) => f.name === "blurry.pdf"))!.notice, undefined);
  const view = askClientForPlanSet(db, intakeId, DEFAULT_ORG_ID, "pat@keelix.test");
  assert.ok(view.planSetAskedAt, "staff see when it was asked");
  askClientForPlanSet(db, intakeId, DEFAULT_ORG_ID, "pat@keelix.test");
  const asks = db.query<{ details: string }>("SELECT details FROM audit_logs WHERE action = 'email_intake.plan_set_asked'").filter((r) => r.details.includes(intakeId));
  assert.equal(asks.length, 1, "a second press records nothing more");
  const u = toldUpload().find((x) => x.files.some((f) => f.name === "blurry.pdf"))!;
  assert.match(String(u.notice), /^Keelix asks for a new plan set\. We could not read an address/);
  await rejects(() => askClientForPlanSet(db, intakeId, ORG_B, "x"), 404, "another org's row");
  // An emailed job is not on any tracker: refused.
  db.run(`INSERT INTO email_intake_messages (id, message_key, org_id, client_id, status, reason, created_at) VALUES ('mail-736', 'mid:736@example.test', ?, ?, 'unsorted', 'address_unreadable', ?)`,
    [DEFAULT_ORG_ID, told.id, new Date().toISOString()]);
  await rejects(() => askClientForPlanSet(db, "mail-736", DEFAULT_ORG_ID, "x"), 409, "an emailed job");
  db.run("UPDATE email_intake_messages SET status = 'dismissed' WHERE id = ?", [intakeId]);
  await rejects(() => askClientForPlanSet(db, intakeId, DEFAULT_ORG_ID, "x"), 409, "no longer unsorted");
});

await run("nothing is left 'reading' and every portal read finished on the queue", async () => {
  const left = db.query<{ id: string }>("SELECT id FROM email_intake_messages WHERE status = 'reading'");
  for (const r of left) await settled(r.id);
  const jobs = db.query<{ status: string; n: number }>("SELECT status, COUNT(*) AS n FROM job_queue WHERE job_type = 'client_portal_upload' GROUP BY status");
  assert.deepEqual(jobs.map((j) => j.status), ["done"], JSON.stringify(jobs));
});

setPortalUploadExtractorForTests(null);
console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);
