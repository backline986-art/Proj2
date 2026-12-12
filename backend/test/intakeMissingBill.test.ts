// A JOB WITH NO UTILITY BILL IS NOT A DEAD END (#731).
//
// Staging held on the customer's bill said "upload the bill or send an intake request", but the intake
// request asked only for the price, the client portal could only start a NEW job, and the client's
// tracker said "Ready to file". Now:
//
//   MUST PASS    — the intake request of a NEM job waiting on the bill asks for a "Utility bill"
//                  document (required) and the public link shows the box; the chain opens that link
//                  even with the email side switched off; the client's tracker shows "We need: utility
//                  bill" with the link and does not say "Ready to file"; a bill sent through the link
//                  becomes THIS job's utility_bill document through the portal's own read (the model
//                  sees the bill's text), even when the bill reads another address or none; no second
//                  job is made and the tracker never lists it as a new job; once the bill is on file
//                  the link says so and the tracker's ask is gone; a structural letter the inventory
//                  owes is asked for too.
//   MUST NOT     — a box the link did not ask for is taken (400); an unknown or expired link takes a
//                  file (404 / 410); a link with no document asks takes one; the read attaches to
//                  another client's job (rule 6: placeIntakeJob throws for a job that is not the
//                  client's); the attach overwrites who the job is for (the address stays the job's).
//
// Synthetic data only: made-up names, example.test domains, generated PDFs. No network: the model read
// is the test seam (AUTOPILOT_TEST_SEAMS=1).
//   npx tsx backend/test/intakeMissingBill.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "intake-missing-bill-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_TEST_SEAMS = "1";
// The chain itself is not under test: the read runs on the queue, the link is opened by hand.
process.env.AUTO_STAGE_STEPS = "off";
process.env.CLIENT_REQUEST_AUTO_SEND = "off";
delete process.env.CLIENT_PORTAL_UPLOADS;
delete process.env.EMAIL_INTAKE_ADDRESS;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.PUBLIC_BASE_URL;

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { createProject, getProjectDetail } = await import("../src/repository");
const { ensureClientPortalToken, clientPortalPayload, WAITING_ON_YOU_TEXT } = await import("../src/clientPortal");
const { submitIntakeLinkDocuments, setPortalUploadExtractorForTests } = await import("../src/clientPortalUpload");
const { createIntakeRequest, getIntakeRequestPublic, openIntakeAsk, missingIntakeDocuments } = await import("../src/intakeRequests");
const { openClientIntakeLink, intakeEmail, intakeNeedsFor } = await import("../src/clientRequestLinks");
const { placeIntakeJob } = await import("../src/emailIntake");
const { WAITING_ON_BILL_ISSUE_TYPE } = await import("../src/qc");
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
const ORG_B = "org-missing-bill-b";
db.run("INSERT INTO orgs (id, name, edition, created_at) VALUES (?, ?, 'full', ?)", [ORG_B, ORG_B, new Date().toISOString()]);
const acme = createClient(db, { companyName: "Acme Synthetic Solar", businessEmail: "office@acme.example.test" });
const other = createClient(db, { companyName: "Other Synthetic Solar", businessEmail: "office@other.example.test" }, ORG_B);
const acmeToken = ensureClientPortalToken(db, acme.id);

async function pdf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  lines.forEach((line, i) => page.drawText(line, { x: 40, y: 740 - i * 18, size: 11, font }));
  return Buffer.from(await doc.save());
}
// The bill's MAILING address is not the job's: it must still attach to the job the link names.
const BILL = await pdf(["Your electric bill", "Mail to: PO Box 77, Portland, OR 97201", "Billing period Nov 2026", "Amount due $41.20"]);
const BILL_NO_ADDRESS = await pdf(["Your electric bill", "Billing period Oct 2026", "Amount due $38.00"]);

const seen: Array<{ planText: string; utilityBillText: string; orgId: string }> = [];
setPortalUploadExtractorForTests(async (t, orgId) => {
  seen.push({ planText: t.planText, utilityBillText: t.utilityBillText, orgId });
  const mail = /Mail to: ([^,]+), ([^,]+), ([A-Z]{2}) (\d{5})/.exec(t.utilityBillText);
  return {
    provider: "claude",
    fields: mail ? {
      street: { value: mail[1], confidence: 0.95 }, city: { value: mail[2], confidence: 0.95 },
      state: { value: mail[3], confidence: 0.95 }, zip: { value: mail[4], confidence: 0.95 },
    } : {},
    lowConfidenceFields: [],
    notes: "",
  } as never;
});

let seq = 0;
function makeJob(clientId: string, orgId = DEFAULT_ORG_ID, extra: Record<string, unknown> = {}): string {
  seq++;
  const detail = createProject(db, {
    clientId, owner: `Synthetic Owner ${seq}`, street: `${400 + seq} Example Ave`, city: "Salem", state: "OR", zip: "97301",
    ahj: "Salem", utility: "PGE", dcKw: "7", acKw: "5", interconnectionMethod: "Net metering",
    // Every intake field on file, so the only thing owed is the bill.
    jobValue: "31450", homeownerEmail: `owner${seq}@example.test`, homeownerPhone: "555-555-0100", ...extra,
  }, orgId);
  db.run("UPDATE projects SET status = 'ready_to_stage' WHERE id = ?", [detail.project.id]);
  return detail.project.id;
}
function billWait(projectId: string, field = "accountNumber"): void {
  const now = new Date().toISOString();
  db.run(
    "INSERT INTO human_review_items (id, project_id, issue_type, field_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)",
    [`hri-${projectId}-${field}`, projectId, WAITING_ON_BILL_ISSUE_TYPE, field, now, now],
  );
}
const tokenOf = (path: string) => new URLSearchParams(path.split("?")[1] || "").get("token") || "";
const docsOf = (projectId: string) => db.query<{ doc_type: string; original_filename: string; source: string }>(
  "SELECT doc_type, original_filename, source FROM project_documents WHERE project_id = ? ORDER BY original_filename", [projectId]);
const projectCount = (clientId: string) => Number(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM projects WHERE client_id = ?", [clientId])?.n ?? 0);
async function readsSettle(projectId: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const reading = Number(db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM email_intake_messages WHERE status = 'reading' AND (project_id = ? OR project_id IS NULL)", [projectId])?.n ?? 0);
    if (!reading) return;
    void drainPendingJobs(db).catch(() => null);
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("the intake link's read did not settle");
}

const job = makeJob(acme.id);
billWait(job, "accountNumber");
billWait(job, "meterNumber");
let link = "";

await run("the job waits on the bill: missingIntakeDocuments asks for the bill (required) and the meter photo (optional)", async () => {
  const docs = await missingIntakeDocuments(db, getProjectDetail(db, job).project);
  assert.deepEqual(docs, [{ doc: "utility_bill", required: true }, { doc: "meter_photo", required: false }]);
});

await run("the chain opens the link even with the email side off, and it asks for the bill", async () => {
  const needs = await intakeNeedsFor(db, getProjectDetail(db, job).project);
  assert.ok(needs.bill.length > 0, JSON.stringify(needs));
  const id = await openClientIntakeLink(db, job);
  assert.ok(id, "a link was opened");
  const again = await openClientIntakeLink(db, job);
  assert.equal(again, id, "a second run reuses the same link");
  const req = db.get<{ token: string }>("SELECT token FROM project_intake_requests WHERE id = ?", [id])!;
  link = `/intake?token=${req.token}`;
  const view = getIntakeRequestPublic(db, req.token);
  assert.deepEqual(view.documents.map((d) => [d.key, d.label, d.required, d.state]), [
    ["utility_bill", "Utility bill", true, "open"],
    ["meter_photo", "Meter photo", false, "open"],
  ]);
  assert.ok(!JSON.stringify(view).includes("stored"), "no server path on the public view");
});

await run("the tracker says what we need, with the link, and never 'Ready to file' while it is open", () => {
  const card = clientPortalPayload(db, acmeToken)!.projects.find((p) => p.id === job)!;
  assert.equal(card.status, WAITING_ON_YOU_TEXT);
  assert.notEqual(card.status, "Ready to file");
  assert.deepEqual(card.ask, { needs: ["utility bill"], link }, "only the required document; the optional meter photo is not demanded");
});

await run("the intake email offers the link for the bill (and still never asks for the numbers)", () => {
  const mail = intakeEmail(getProjectDetail(db, job).project, "Acme", { bill: ["account number"], questions: [], fields: [] }, "https://app.example.test" + link);
  assert.match(mail.body, /Upload a photo or PDF of the bill on the secure page/);
  assert.match(mail.body, /do not type them into an email/);
});

await run("MUST NOT: a box the link did not ask for, an empty send, an unknown link", async () => {
  const token = tokenOf(link);
  await rejects(() => submitIntakeLinkDocuments(db, token, [{ filename: "plans.pdf", content: BILL, slot: "plan_set" }]), 400, "plan set box");
  await rejects(() => submitIntakeLinkDocuments(db, token, [{ filename: "calcs.pdf", content: BILL, slot: "structural_letter" }]), 400, "structural box not asked");
  await rejects(() => submitIntakeLinkDocuments(db, token, []), 400, "empty");
  await rejects(() => submitIntakeLinkDocuments(db, "no-such-token", [{ filename: "bill.pdf", content: BILL, slot: "utility_bill" }]), 404, "unknown");
  await rejects(() => submitIntakeLinkDocuments(db, "", [{ filename: "bill.pdf", content: BILL, slot: "utility_bill" }]), 404, "blank");
  assert.equal(docsOf(job).length, 0, "nothing landed");
  assert.equal(seen.length, 0, "no model read");
});

await run("MUST NOT: an expired link takes a file", async () => {
  const other = makeJob(acme.id);
  billWait(other);
  const req = await createIntakeRequest(db, other, { createdBy: "test", expiresInDays: 30 });
  db.run("UPDATE project_intake_requests SET expires_at = ? WHERE id = ?", [new Date(Date.now() - 1000).toISOString(), req.id]);
  await rejects(() => submitIntakeLinkDocuments(db, req.token, [{ filename: "bill.pdf", content: BILL, slot: "utility_bill" }]), 410, "expired");
  assert.equal(openIntakeAsk(db, other, "ready_to_stage"), null, "an expired link is not offered on the tracker");
});

await run("the bill sent through the link becomes THIS job's utility bill, through the portal's own read", async () => {
  const before = projectCount(acme.id);
  const answer = submitIntakeLinkDocuments(db, tokenOf(link), [{ filename: "nov-statement.pdf", content: BILL, slot: "utility_bill" }]);
  assert.deepEqual(answer.files.map((f) => [f.slot, f.slotLabel, f.refused ?? ""]), [["utility_bill", "Utility bill", ""]]);
  assert.match(answer.message, /reading it now/);
  assert.ok(!JSON.stringify(answer).includes(job), "the answer carries no project id");
  // Not listed on the tracker as a new job while it is read.
  assert.equal(clientPortalPayload(db, acmeToken)!.uploads.length, 0);
  await readsSettle(job);
  assert.deepEqual(docsOf(job).map((d) => [d.doc_type, d.original_filename, d.source]), [["utility_bill", "nov-statement.pdf", "client_portal"]]);
  assert.equal(projectCount(acme.id), before, "no second job, though the bill reads another address");
  const read = seen.at(-1)!;
  assert.match(read.utilityBillText, /Amount due/, "the bill read ran on the bill's text");
  assert.equal(read.planText, "");
  assert.equal(read.orgId, DEFAULT_ORG_ID);
  const p = getProjectDetail(db, job).project;
  assert.match(p.projectAddress, /Example Ave/, "the job's address is not overwritten by the bill's mailing address");
  const row = db.get<{ status: string; project_id: string; subject: string }>(
    "SELECT status, project_id, subject FROM email_intake_messages WHERE substr(message_key, 1, 21) = 'client-portal:intake:' ORDER BY created_at DESC LIMIT 1")!;
  assert.equal(row.status, "attached");
  assert.equal(row.project_id, job);
  assert.match(row.subject, /intake link/);
});

await run("answered: the link shows the bill on file and the tracker's ask is gone", () => {
  const view = getIntakeRequestPublic(db, tokenOf(link));
  assert.equal(view.documents.find((d) => d.key === "utility_bill")?.state, "on_file");
  const card = clientPortalPayload(db, acmeToken)!.projects.find((p) => p.id === job)!;
  assert.equal(card.ask, null);
  assert.equal(card.status, "Ready to file");
});

await run("a bill with no readable address still attaches to the job the link names", async () => {
  const j = makeJob(acme.id);
  billWait(j);
  const id = await openClientIntakeLink(db, j);
  const token = db.get<{ token: string }>("SELECT token FROM project_intake_requests WHERE id = ?", [id])!.token;
  submitIntakeLinkDocuments(db, token, [{ filename: "bill.pdf", content: BILL_NO_ADDRESS, slot: "utility_bill" }]);
  await readsSettle(j);
  assert.deepEqual(docsOf(j).map((d) => d.doc_type), ["utility_bill"]);
});

await run("MUST NOT (rule 6): the read never attaches to another client's job", async () => {
  const theirs = makeJob(other.id, ORG_B);
  const acmeClient = db.get<Record<string, unknown>>("SELECT * FROM clients WHERE id = ?", [acme.id]) as never;
  await assert.rejects(
    () => placeIntakeJob(db, { client: acmeClient, files: [{ filename: "bill.pdf", content: BILL, slot: "utility_bill" }], uploadedBy: "test", source: "client_portal", intoProjectId: theirs, extract: async () => ({ provider: "claude", fields: {}, lowConfidenceFields: [], notes: "" }) as never }),
    /not this client's/,
  );
  assert.equal(docsOf(theirs).length, 0);
});

await run("a job with no bill wait asks for no document, and its link takes none", async () => {
  // Synthetic account and meter on file: QC files no wait on the bill.
  const j = makeJob(acme.id, DEFAULT_ORG_ID, { account: "5550001111", meter: "77001234" });
  assert.equal(Number(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM human_review_items WHERE project_id = ? AND status = 'pending' AND issue_type = ?", [j, WAITING_ON_BILL_ISSUE_TYPE])?.n ?? 0), 0, "fixture: no bill wait");
  const req = await createIntakeRequest(db, j, { createdBy: "test" });
  assert.deepEqual(req.documents, []);
  assert.deepEqual(getIntakeRequestPublic(db, req.token).documents, []);
  await rejects(() => submitIntakeLinkDocuments(db, req.token, [{ filename: "bill.pdf", content: BILL, slot: "utility_bill" }]), 400, "no document asked");
  assert.equal(openIntakeAsk(db, j, "ready_to_stage"), null, "nothing owed: no ask on the tracker");
});

await run("past filing, the tracker never asks", () => {
  assert.equal(openIntakeAsk(db, job, "submitted"), null);
});

await run("a legacy request row (fields and questions only) still parses, with no documents", async () => {
  const j = makeJob(acme.id);
  const req = await createIntakeRequest(db, j, { createdBy: "test" });
  db.run("UPDATE project_intake_requests SET fields_json = ? WHERE id = ?", [JSON.stringify(["jobValue"]), req.id]);
  const view = getIntakeRequestPublic(db, req.token);
  assert.deepEqual(view.documents, []);
  assert.deepEqual(view.fields.map((f) => f.key), ["jobValue"]);
});

if (failures) { console.error(`\nFAIL - ${failures} test(s) failed`); process.exit(1); }
console.log("\nintakeMissingBill: all passed");
process.exit(0);
