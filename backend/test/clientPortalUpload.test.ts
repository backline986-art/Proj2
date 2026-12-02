// "SEND A NEW JOB" ON THE CLIENT'S PORTAL PAGE (clientPortalUpload.ts): four labelled boxes, run
// through email intake's own per-job pipeline (emailIntake.placeIntakeJob).
//
//   MUST PASS    — a job sent with the tracking token becomes a project of THAT client in ITS org;
//                  a file in a box lands in that box's slot whatever its name says; the same address
//                  sent again attaches; every job is an intake row staff see; a job whose address
//                  cannot be read, or whose read throws, is kept unsorted with its files on disk.
//   MUST NOT     — an unknown or blank token reaches any client (404); another client's token
//                  attaches to this client's job (rule 6); a photo is taken as the plan set; the
//                  page's answer carries a project id; the model sees another org; the link sends
//                  past its daily cap (429), even with sends in flight in parallel, or while the door
//                  is switched off (404); an unknown link, a closed door, a spent cap or an oversized
//                  declared body reaches the body parser at all (the gate answers first).
//
// Synthetic data only: made-up names, example.test domains, generated PDFs. No network: the model
// read is the test seam (AUTOPILOT_TEST_SEAMS=1).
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
delete process.env.CLIENT_PORTAL_UPLOADS;
delete process.env.EMAIL_INTAKE_ADDRESS;
delete process.env.ANTHROPIC_API_KEY;

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { ensureClientPortalToken } = await import("../src/clientPortal");
const { submitPortalJob, portalUploadInfo, setPortalUploadExtractorForTests, portalUploadGate } = await import("../src/clientPortalUpload");
const { emailIntakeFile, listEmailIntake } = await import("../src/emailIntake");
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
const PLAN_NO_ADDRESS = await pdf(["PV-1 COVER SHEET", "SOLAR PHOTOVOLTAIC SYSTEM", "Scale 1/8 inch"]);
const PLAN_THROW = await pdf(["PV-1 COVER SHEET", "SYNTHETIC-THROW", "Address: 303 Fixture Lane, Eugene, OR 97401"]);
const CALCS = await pdf(["STRUCTURAL CALCULATIONS", "Rafters adequate for 3 psf added dead load"]);
const BILL = await pdf(["Your bill", "Billing period Oct 2026", "Amount due $12.34"]);
// A real JPEG header is all the sniffer reads.
const PHOTO = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);

const seen: Array<{ input: Record<string, string>; orgId: string }> = [];
setPortalUploadExtractorForTests(async (t, orgId) => {
  seen.push({ input: { ...t }, orgId });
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

const docsOf = (projectId: string) => db.query<{ doc_type: string; original_filename: string; source: string }>(
  "SELECT doc_type, original_filename, source FROM project_documents WHERE project_id = ? ORDER BY original_filename", [projectId]);
const projectsOf = (clientId: string) => db.query<{ id: string; org_id: string }>("SELECT id, org_id FROM projects WHERE client_id = ?", [clientId]);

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
});

await run("an empty job is refused before any read", async () => {
  await rejects(() => submitPortalJob(db, acmeToken, []), 400, "empty");
});

let firstProject = "";
await run("four boxes -> one project of the token's client in ITS org, each file in its box's slot whatever its name", async () => {
  const { page, projectId } = await submitPortalJob(db, acmeToken, [
    { filename: "PLANSET.pdf", content: PLAN, slot: "plan_set" },
    // Named like a bill: the box says structural, and the box wins.
    { filename: "bill-scan.pdf", content: CALCS, slot: "structural_letter" },
    { filename: "statement.pdf", content: BILL, slot: "utility_bill" },
    { filename: "IMG_0042.jpg", content: PHOTO, slot: "meter_photo" },
  ]);
  assert.equal(page.outcome, "created");
  assert.equal(page.address, "101 Synthetic Way, Salem, OR 97301");
  assert.ok(projectId);
  firstProject = projectId!;
  assert.ok(!("projectId" in page), "the page's answer carries no project id");
  assert.deepEqual(page.files.map((f) => f.slot), ["plan_set", "structural_letter", "utility_bill", "meter_photo"]);
  assert.deepEqual(page.files.map((f) => f.slotLabel), ["Plan set", "Structural calculations", "Utility bill", "Meter photo"]);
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
  // Staff see it in the Email intake list, sent from the portal page.
  const recent = listEmailIntake(db, DEFAULT_ORG_ID).recent;
  assert.equal(recent[0].sender, "client portal");
  assert.equal(recent[0].projectId, firstProject);
  assert.equal(recent[0].clientId, acme.id);
});

await run("a photo in the plan set box is refused, not taken as the plan set", async () => {
  const { page } = await submitPortalJob(db, acmeToken, [
    { filename: "plan.jpg", content: PHOTO, slot: "plan_set" },
    { filename: "plan-for-real.pdf", content: PLAN, slot: "plan_set" },
  ]);
  const photo = page.files.find((f) => f.name === "plan.jpg")!;
  assert.match(photo.refused || "", /plan set must be a PDF/);
  assert.equal(photo.slot, "");
  // The same address for the same client: attached to the first job.
  assert.equal(page.outcome, "attached");
  assert.equal(projectsOf(acme.id).length, 1);
});

await run("another client's token at the same address opens ITS OWN job (rule 6)", async () => {
  const { page, projectId } = await submitPortalJob(db, otherToken, [{ filename: "plan.pdf", content: PLAN, slot: "plan_set" }]);
  assert.equal(page.outcome, "created");
  assert.notEqual(projectId, firstProject);
  const theirs = projectsOf(other.id);
  assert.equal(theirs.length, 1);
  assert.equal(theirs[0].org_id, ORG_B);
  assert.equal(seen.at(-1)!.orgId, ORG_B);
  assert.equal(docsOf(firstProject).filter((d) => d.original_filename === "plan.pdf").length, 0, "nothing attached to Acme's job");
});

await run("no readable address -> received, kept unsorted with its files on disk for a person", async () => {
  const { page, projectId } = await submitPortalJob(db, acmeToken, [
    { filename: "scan.pdf", content: PLAN_NO_ADDRESS, slot: "plan_set" },
    { filename: "meter.jpg", content: PHOTO, slot: "meter_photo" },
  ]);
  assert.equal(page.outcome, "received");
  assert.equal(projectId, null);
  assert.match(page.message, /could not read the job's address/);
  const row = listEmailIntake(db, DEFAULT_ORG_ID).unsorted.find((r) => r.reason === "address_unreadable" && r.clientId === acme.id)!;
  assert.ok(row, "an unsorted intake row for staff");
  assert.equal(row.files.length, 2);
  const kept = emailIntakeFile(db, row.id, 0, DEFAULT_ORG_ID);
  assert.ok(fs.existsSync(kept.path), "the file is kept");
  assert.deepEqual(fs.readFileSync(kept.path), PLAN_NO_ADDRESS);
  // Outside its org it is a 404, never a 403 (rule 6).
  await rejects(() => emailIntakeFile(db, row.id, 0, ORG_B), 404, "cross-org kept file");
});

await run("a read that throws -> received, kept unsorted as failed; the page never 500s", async () => {
  const { page } = await submitPortalJob(db, acmeToken, [{ filename: "plan.pdf", content: PLAN_THROW, slot: "plan_set" }]);
  assert.equal(page.outcome, "received");
  assert.match(page.message, /safely with us/);
  const row = listEmailIntake(db, DEFAULT_ORG_ID).unsorted.find((r) => r.reason === "failed" && r.clientId === acme.id);
  assert.ok(row && row.files.length === 1);
});

await run("the link stops at its daily cap (429) and nothing past it is read", async () => {
  // Acme has sent 4 so far; the cap is 6.
  await submitPortalJob(db, acmeToken, [{ filename: "plan.pdf", content: PLAN, slot: "plan_set" }]);
  await submitPortalJob(db, acmeToken, [{ filename: "plan.pdf", content: PLAN, slot: "plan_set" }]);
  const reads = seen.length;
  await rejects(() => submitPortalJob(db, acmeToken, [{ filename: "plan.pdf", content: PLAN, slot: "plan_set" }]), 429, "over the cap");
  assert.equal(seen.length, reads, "no model read past the cap");
  // The cap is per link: the other client still sends.
  const { page } = await submitPortalJob(db, otherToken, [{ filename: "plan.pdf", content: PLAN, slot: "plan_set" }]);
  assert.equal(page.outcome, "attached");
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

await run("the gate answers an unknown link, a spent cap and an oversized body WITHOUT reading the body", async () => {
  for (const token of ["", "no-such-token"]) {
    const r = gateCall(token, 150 * 1024 * 1024);
    assert.deepEqual([r.status, r.parsed, r.closed], [404, false, true], `unknown link ${JSON.stringify(token)}`);
  }
  // Acme spent its day above.
  const capped = gateCall(acmeToken, 1000);
  assert.deepEqual([capped.status, capped.parsed], [429, false]);
  // Over the 100 MB default, declared.
  const big = gateCall(otherToken, 101 * 1024 * 1024);
  assert.deepEqual([big.status, big.parsed], [413, false]);
  // A good link under the cap reaches the parser, and only then.
  const ok = gateCall(otherToken, 5 * 1024 * 1024);
  assert.deepEqual([ok.status, ok.parsed], [0, true]);
});

await run("two sends in parallel at cap minus one: exactly one is placed, the other is 429 with no model read", async () => {
  const racer = createClient(db, { companyName: "Racer Synthetic Solar", businessEmail: "office@racer.example.test" });
  const racerToken = ensureClientPortalToken(db, racer.id);
  for (let i = 0; i < 5; i++) await submitPortalJob(db, racerToken, [{ filename: "plan.pdf", content: PLAN, slot: "plan_set" }]);
  const reads = seen.length;
  const both = await Promise.allSettled([
    submitPortalJob(db, racerToken, [{ filename: "a.pdf", content: PLAN, slot: "plan_set" }]),
    submitPortalJob(db, racerToken, [{ filename: "b.pdf", content: PLAN, slot: "plan_set" }]),
  ]);
  assert.equal(both.filter((r) => r.status === "fulfilled").length, 1, "exactly one placed");
  const refused = both.find((r) => r.status === "rejected") as PromiseRejectedResult;
  assert.equal((refused.reason as { status?: number }).status, 429);
  assert.equal(seen.length, reads + 1, "one model read, not two");
  // Once the in-flight send is written it counts as a row: the gate now refuses before any body.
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

setPortalUploadExtractorForTests(null);
console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);
