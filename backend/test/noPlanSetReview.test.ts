// A JOB WITH NO PLAN SET IS NOT REVIEWED, AND SAYS SO; THE DOOR ASKS; A PERSON'S ANSWER WINS (#484).
//
//   MUST PASS
//     (1) a job with no plan-set document gets the ONE-LINE review and zero findings — at the
//         button, on the recorded audit row, on the page-load read and in the correction notice;
//         it is never recorded as an approved gate, Stage still refuses, every reader that counts
//         blockers holds on the one line, and the vision pass asks the model nothing;
//     (2) a job whose only PDF has many pages and was not filed as the plan set raises the door
//         flag ("One PDF, 30 pages, filed as the utility bill: is this the plan set?"), and its
//         saved fields are marked with that file and slot;
//     (3) naming the file at the door types it plan set: the SAME row, no second copy, it becomes
//         the set the package ships, the review then runs, and a re-drop of the same file is not
//         filed again under the door's guess; at the bulk drop's own door both ways (a folder
//         whose job exists: retyped; a folder nobody could place: read again with that file in
//         the plan-set slot, shown once in the list).
//   MUST EXCLUDE
//     - a real 2-page bill dropped with a plan set raises no flag, and neither does a 2-page bill
//       alone; a job whose plan set is present is reviewed as before (findings, no one-line);
//       the rule engine called without the answer (the standalone gate, a rule test) still reviews;
//     - a sheet the splitter cut, a photo, or another job's document cannot be named the plan set;
//       another org cannot name a drop's plan set (404, rule 6); a folder still being read is 409.
//
// The wrong slot is produced through the pipeline's own door for a person's choice (the box a file
// was put in, IntakeJobFile.slot), never through the typing rules: this suite holds whichever way
// those rules type an unlabelled file.
// Synthetic data only: made-up names, example.test domains, generated PDFs. No network; the model
// read is each door's own test seam.
//   npx tsx backend/test/noPlanSetReview.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "no-plan-set-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_TEST_SEAMS = "1";
process.env.BATCH_UPLOAD_DIR = path.join(scratch, "uploads");
process.env.AUTH_ENABLED = "true";
delete process.env.EMAIL_INTAKE_ADDRESS;
delete process.env.ANTHROPIC_API_KEY;

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { placeIntakeJob, intakeClientInOrg } = await import("../src/emailIntake");
const repo = await import("../src/repository");
const { buildReviewerReport, NO_PLAN_SET_LINE, reviewerBlockerFindings } = await import("../src/reviewerEngine");
const { applyVisionToReviewerReport } = await import("../src/reviewerVision");
const { reviewerGateRead } = await import("../src/nextStep");
const { readCorrectionNotice, renderCorrectionNoticeText } = await import("../src/correctionNotice");
const { saveProjectDocument, planDocumentUploaded, shippedPlanSetDocumentId } = await import("../src/projectDocuments");
const { askAboutPlanSet, namePlanSetDocument, PLAN_SET_QUESTION_MIN_PAGES } = await import("../src/planSetChoice");
const { startDrop, listBulkDrops, nameDropPlanSet, setBulkDropExtractorForTests } = await import("../src/bulkJobDrop");
const { drainPendingJobs } = await import("../src/jobQueue");
const { batchUploadRoot } = await import("../src/batchZip");
const { PDFDocument, StandardFonts } = await import("pdf-lib");

let failures = 0; let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); passed++; console.log(`  ok   - ${name}`); } catch (e) { failures++; console.error(`  FAIL - ${name}\n         ${(e as Error).stack || (e as Error).message}`); }
};
const httpStatus = async (fn: () => unknown): Promise<number | undefined> => {
  try { await fn(); } catch (e) { return (e as { status?: number }).status ?? -1; }
  return undefined;
};

const db = await openDatabase();
const ORG_B = "org-no-plan-b";
db.run("INSERT INTO orgs (id, name, edition, created_at) VALUES (?, ?, 'full', ?)", [ORG_B, ORG_B, new Date().toISOString()]);
const made = createClient(db, { companyName: "Zzfixture Solar Co", businessEmail: "office@zzfixture.example.test" });
const client = intakeClientInOrg(db, made.id, DEFAULT_ORG_ID)!;
assert.ok(client, "fixture client");

/** A PDF of `pages` pages; page 1 carries `first`, every page a sheet line. */
async function pdf(pages: number, first: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let p = 1; p <= pages; p++) {
    const page = doc.addPage([612, 792]);
    const lines = p === 1 ? first : [`SHEET PV-${p} OF ${pages}`, "SOLAR PHOTOVOLTAIC SYSTEM"];
    lines.forEach((line, i) => page.drawText(line, { x: 40, y: 740 - i * 18, size: 11, font }));
  }
  return Buffer.from(await doc.save());
}

const SET_30 = await pdf(30, ["SHEET INDEX  PV-1 COVER  PV-2 SITE PLAN  PV-3 ONE-LINE", "SOLAR PHOTOVOLTAIC SYSTEM", "Address: 41 Example Loop, Testville, OR 97301", "Module model ZZ-400"]);
const SET_12 = await pdf(12, ["PV-1 COVER SHEET", "SOLAR PHOTOVOLTAIC SYSTEM", "Address: 52 Example Loop, Testville, OR 97301", "Module model ZZ-400"]);
const BILL_2 = await pdf(2, ["Your bill", "Billing period Oct 2026", "Service address: 52 Example Loop, Testville, OR 97301", "Amount due $12.34"]);
const BILL_ALONE = await pdf(2, ["Your bill", "Billing period Oct 2026", "Service address: 63 Example Loop, Testville, OR 97301", "Amount due $56.78"]);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

// The model read (a fake): the address from whichever text carries one, and a handful of fields a
// plan review would judge. It never sees anything but the documents' text (rule 2).
let modelReads = 0;
const extract = async (t: { planText: string; utilityBillText: string; structuralLetterText: string }) => {
  modelReads++;
  const street = /ddress: ([^,]+), ([^,]+), ([A-Z]{2}) (\d{5})/.exec(`${t.planText}\n${t.utilityBillText}`);
  return {
    provider: "claude",
    fields: {
      ...(street ? {
        street: { value: street[1], confidence: 0.95 }, city: { value: street[2], confidence: 0.95 },
        state: { value: street[3], confidence: 0.95 }, zip: { value: street[4], confidence: 0.95 },
      } : {}),
      owner: { value: "Pat Example", confidence: 0.9 }, utility: { value: "PGE", confidence: 0.9 }, ahj: { value: "Testville", confidence: 0.9 },
      dcKw: { value: "8.0", confidence: 0.9 }, moduleModel: { value: "ZZ-400", confidence: 0.9 }, moduleQty: { value: "20", confidence: 0.9 },
      busRating: { value: "200", confidence: 0.9 }, mainBreaker: { value: "200", confidence: 0.9 },
    },
    lowConfidenceFields: [],
    notes: "",
  } as never;
};
const place = (files: Array<{ filename: string; content: Buffer; slot?: "plan_set" | "utility_bill" }>) =>
  placeIntakeJob(db, { client, files, extract, uploadedBy: "Sam Dropper", source: "client_portal" });
const docsOf = (projectId: string) => db.query<{ id: string; doc_type: string; original_filename: string; source: string }>(
  "SELECT id, doc_type, original_filename, source FROM project_documents WHERE project_id = ? ORDER BY uploaded_at, rowid", [projectId]);
const projectOf = (projectId: string) => repo.getProjectDetail(db, projectId).project;

// ── (2) the door flag ────────────────────────────────────────────────────────────────────────
let wrongSlotId = "";
let wrongSlotDocId = "";
await check("(2) MUST-PASS: one PDF, 30 pages, filed as the utility bill raises the door flag, and the job is still created", async () => {
  const placed = await place([{ filename: "set.pdf", content: SET_30, slot: "utility_bill" }]);
  assert.equal(placed.outcome, "created");
  if (placed.outcome !== "created") return;
  wrongSlotId = placed.projectId;
  const flagged = placed.files.find((f) => f.name === "set.pdf")!;
  assert.equal(flagged.docType, "utility_bill", "setup: the box the file was put in is its slot");
  assert.equal(flagged.planSetQuestion, "One PDF, 30 pages, filed as the utility bill: is this the plan set?");
  const docs = docsOf(wrongSlotId);
  assert.deepEqual(docs.map((d) => d.doc_type), ["utility_bill"], "the flag does not move the file: a person decides");
  wrongSlotDocId = docs[0].id;
  assert.equal(planDocumentUploaded(db, wrongSlotId), false);
});

await check("(2) MUST-PASS: its saved fields are marked with the file and slot they were read from", () => {
  const review = projectOf(wrongSlotId).parserSnapshot?.parseReview as { flags?: string[] } | undefined;
  const flag = review?.flags?.[0] ?? "";
  assert.match(flag, /No plan set was identified/, JSON.stringify(review));
  assert.match(flag, /"set\.pdf" \(30 pages\) filed as the utility bill/, flag);
  assert.match(flag, /none of its saved fields is a plan reading/, flag);
});

// ── (1) nothing was reviewed ─────────────────────────────────────────────────────────────────
await check("(1) MUST-PASS: no plan-set document = the one-line review and zero findings (button, audit row, page load, notice)", async () => {
  const report = repo.getReviewerReport(db, wrongSlotId);
  assert.equal(report.findings.length, 0, `findings came back: ${report.findings.slice(0, 5).map((f) => f.id).join(", ")}`);
  assert.equal(report.installerCallouts.length, 0);
  assert.deepEqual(report.notReviewed, { reason: "no_plan_set", message: NO_PLAN_SET_LINE });
  assert.equal(NO_PLAN_SET_LINE, "No plan set on file: nothing was reviewed.");
  const audit = db.get<{ details: string }>("SELECT details FROM audit_logs WHERE project_id = ? AND action = 'reviewer_report.generated' ORDER BY created_at DESC, rowid DESC LIMIT 1", [wrongSlotId])!;
  assert.equal(JSON.parse(audit.details).notReviewed, "no_plan_set", audit.details);
  const loaded = await repo.readStageResults(db, wrongSlotId);
  assert.equal(loaded.reviewerReport?.notReviewed?.message, NO_PLAN_SET_LINE);
  assert.equal(loaded.reviewerReport?.findings.length, 0);
  const html = await repo.getReviewerReportHtml(db, wrongSlotId);
  assert.ok(html.includes(NO_PLAN_SET_LINE) && !html.includes("City-Style Correction Comments"), "the printable packet says the one line and lists no comments");
  const notice = readCorrectionNotice(db, wrongSlotId);
  assert.equal(notice.items.length, 0);
  assert.equal(notice.notReviewed, NO_PLAN_SET_LINE);
  const letter = renderCorrectionNoticeText(notice);
  assert.ok(letter.includes(NO_PLAN_SET_LINE) && !/No corrections/.test(letter), "an empty letter is not 'no corrections'");
});

await check("(1) MUST-PASS: nothing reviewed is never recorded as an approved gate", () => {
  // A pre-stage status, through the operator's own override door (the recorder acts only there).
  repo.setProjectStatusByOperator(db, wrongSlotId, "ready_to_stage", "test: the verdict recorder acts on a pre-stage job", "Sam Dropper");
  repo.getReviewerReport(db, wrongSlotId);
  const row = db.get<{ status: string; stage_detail: string }>("SELECT status, stage_detail FROM projects WHERE id = ?", [wrongSlotId])!;
  assert.equal(row.status, "ready_to_stage", "setup");
  assert.notEqual(row.stage_detail, "reviewer_gate_approved", "an unreviewed job was recorded as an approved gate");
});

await check("(1) MUST-PASS: every reader that counts blockers holds on the one line, and Stage refuses", async () => {
  const project = projectOf(wrongSlotId);
  const read = reviewerGateRead(db, project);
  assert.deepEqual(read.blockers.map((b) => b.code), ["plan-set-absent"]);
  assert.equal(read.blockers[0].detail, NO_PLAN_SET_LINE);
  const gate = repo.getSubmitGateReport(db, wrongSlotId);
  const requirements = gate.checks.find((c) => c.id === "permit-requirements")!;
  assert.equal(requirements.status, "blocker", JSON.stringify(requirements));
  assert.ok((requirements.holds ?? []).some((h) => h.label === NO_PLAN_SET_LINE), JSON.stringify(requirements.holds));
  assert.equal(gate.checks.find((c) => c.id === "plan-set-absent")?.status, "blocker");
  const packet = repo.getInstallerActionPacket(db, wrongSlotId);
  assert.ok(packet.items.some((i) => i.title === NO_PLAN_SET_LINE && i.severity === "blocker"), "the installer packet read an unreviewed job as having no reviewer action");
  let err: { status?: number; details?: { planSetAbsent?: boolean } } | undefined;
  try { await repo.prepareSubmission(db, wrongSlotId, "building"); } catch (e) { err = e as typeof err; }
  assert.equal(err?.status, 409);
  assert.equal(err?.details?.planSetAbsent, true);
});

await check("(1) MUST-PASS: the vision pass asks the model nothing on the one-line path", async () => {
  let calls = 0;
  // Any method the pass could reach counts: a real provider is never built here.
  const counting = new Proxy({}, { get: (_t, prop) => (prop === "then" ? undefined : (..._args: unknown[]) => { calls++; return Promise.resolve({ present: false, confidence: "low", checked: false, evidence: "" }); }) });
  const text = repo.buildReviewerReportFor(db, projectOf(wrongSlotId));
  assert.equal(text.findings.length, 0);
  const after = await applyVisionToReviewerReport(db, counting as never, text);
  assert.equal(calls, 0, "the vision pass called the model for a job with nothing to review");
  assert.equal(after.findings.length, 0);
  assert.equal(after.notReviewed?.message, NO_PLAN_SET_LINE);
});

// ── (3) a person's answer ────────────────────────────────────────────────────────────────────
await check("(3) MUST-PASS: naming the file types it plan set: the same row, no second copy, shipped, and the review now runs", async () => {
  const before = docsOf(wrongSlotId).length;
  const out = namePlanSetDocument(db, wrongSlotId, wrongSlotDocId, "Pat Reviewer");
  assert.deepEqual(out, { documentId: wrongSlotDocId, changed: true, was: "utility_bill" });
  const docs = docsOf(wrongSlotId);
  assert.equal(docs.length, before, "the bytes were filed a second time");
  assert.deepEqual(docs.filter((d) => d.id === wrongSlotDocId).map((d) => d.doc_type), ["plan_set"]);
  assert.equal(shippedPlanSetDocumentId(db, wrongSlotId), wrongSlotDocId);
  assert.equal(planDocumentUploaded(db, wrongSlotId), true);
  const audit = db.get<{ actor_name: string; details: string }>("SELECT actor_name, details FROM audit_logs WHERE project_id = ? AND action = 'project.plan_set_named'", [wrongSlotId])!;
  assert.equal(audit.actor_name, "Pat Reviewer");
  assert.ok(!audit.details.includes("set.pdf"), "the audit row names the document by id, never by file name");
  const report = repo.getReviewerReport(db, wrongSlotId);
  assert.equal(report.notReviewed, undefined, "a plan set is on file: the review runs");
  assert.ok(report.findings.length > 0, "the review ran and produced nothing at all");
  assert.deepEqual(namePlanSetDocument(db, wrongSlotId, wrongSlotDocId, "Pat Reviewer"), { documentId: wrongSlotDocId, changed: false, was: "plan_set" }, "naming it again changes nothing");
});

await check("(3) MUST-PASS: the choice wins at the door too: the same file dropped again is not filed under the door's guess", async () => {
  const before = docsOf(wrongSlotId).length;
  const again = await place([{ filename: "set.pdf", content: SET_30, slot: "utility_bill" }]);
  assert.equal(again.outcome, "attached");
  if (again.outcome !== "attached") return;
  assert.equal(again.projectId, wrongSlotId);
  assert.equal(docsOf(wrongSlotId).length, before, "the plan set a person named came back as a second 'utility bill'");
});

await check("(3) MUST-EXCLUDE: a split sheet, a photo and another job's document cannot be named the plan set", async () => {
  const sheet = saveProjectDocument(db, wrongSlotId, { docType: "sld", filename: "sld.pdf", contentType: "application/pdf", buffer: BILL_2, source: "split" });
  assert.equal(await httpStatus(() => namePlanSetDocument(db, wrongSlotId, sheet.id, "Pat Reviewer")), 400);
  const photo = saveProjectDocument(db, wrongSlotId, { docType: "photo", filename: "roof.png", contentType: "image/png", buffer: PNG, source: "upload" });
  assert.equal(await httpStatus(() => namePlanSetDocument(db, wrongSlotId, photo.id, "Pat Reviewer")), 415);
  const other = await place([{ filename: "plans.pdf", content: SET_12, slot: "plan_set" }]);
  assert.equal(other.outcome, "created");
  if (other.outcome !== "created") return;
  assert.equal(await httpStatus(() => namePlanSetDocument(db, other.projectId, wrongSlotDocId, "Pat Reviewer")), 404, "a document of another job");
  assert.equal(shippedPlanSetDocumentId(db, wrongSlotId), wrongSlotDocId, "the refusals changed nothing");
});

// ── must exclude ─────────────────────────────────────────────────────────────────────────────
await check("MUST-EXCLUDE: a real 2-page bill dropped with a plan set raises no flag, and that job is reviewed as before", async () => {
  // 52 Example Loop: the job the previous check created; the bill arrives beside its plan set.
  const placed = await place([{ filename: "plans.pdf", content: SET_12, slot: "plan_set" }, { filename: "bill.pdf", content: BILL_2, slot: "utility_bill" }]);
  assert.notEqual(placed.outcome, "unsorted");
  if (placed.outcome === "unsorted") return;
  assert.ok(placed.files.every((f) => !f.planSetQuestion), JSON.stringify(placed.files.map((f) => f.planSetQuestion)));
  const review = projectOf(placed.projectId).parserSnapshot?.parseReview as { flags?: string[] } | undefined;
  assert.ok(!(review?.flags ?? []).some((f) => /No plan set was identified/.test(f)));
  const report = repo.getReviewerReport(db, placed.projectId);
  assert.equal(report.notReviewed, undefined);
  assert.ok(report.findings.length > 0);
  assert.deepEqual(reviewerBlockerFindings(report).map((f) => f.id), report.findings.filter((f) => f.severity === "blocker").map((f) => f.id), "a reviewed report holds on its own blockers, nothing added");
});

await check("MUST-EXCLUDE: a 2-page bill alone raises no flag (and its job, with no plan set, still gets the one line)", async () => {
  const placed = await place([{ filename: "bill.pdf", content: BILL_ALONE, slot: "utility_bill" }]);
  assert.equal(placed.outcome, "created");
  if (placed.outcome !== "created") return;
  assert.ok(placed.files.every((f) => !f.planSetQuestion));
  assert.equal(repo.getReviewerReport(db, placed.projectId).notReviewed?.message, NO_PLAN_SET_LINE);
});

await check("MUST-EXCLUDE: the rule engine without the answer (standalone gate, rule tests) reviews as before; the flag's own bounds", async () => {
  const project = projectOf(wrongSlotId);
  const unknown = buildReviewerReport(project);
  assert.equal(unknown.notReviewed, undefined, "an unknown skipped the review");
  assert.ok(unknown.findings.length > 0);
  assert.equal(buildReviewerReport(project, { planSetOnFile: false }).findings.length, 0);
  const file = (name: string, docType: string, extra: Record<string, unknown> = {}) => ({ name, kind: "pdf", content: Buffer.from(name), docType, ...extra });
  const pages = (n: Record<string, number>) => async (content: Buffer) => n[content.toString()] ?? 0;
  assert.equal(await askAboutPlanSet([file("a.pdf", "plan_set"), file("b.pdf", "utility_bill")], pages({ "a.pdf": 30, "b.pdf": 30 })), null, "a plan set was typed");
  assert.equal(await askAboutPlanSet([file("b.pdf", "utility_bill")], pages({ "b.pdf": PLAN_SET_QUESTION_MIN_PAGES - 1 })), null, "under the page bound");
  assert.equal(await askAboutPlanSet([file("b.pdf", "utility_bill", { refused: "The file is empty." })], pages({ "b.pdf": 30 })), null, "a refused file");
  assert.equal(await askAboutPlanSet([file("b.pdf", "utility_bill")], pages({})), null, "a PDF that cannot be opened");
  const two = [file("b.pdf", "utility_bill"), file("c.pdf", "structural_letter")];
  const asked = await askAboutPlanSet(two, pages({ "b.pdf": 8, "c.pdf": 22 }));
  assert.equal(asked?.file, "c.pdf", "the longest PDF is the one asked about");
  assert.match(asked?.text ?? "", /"c\.pdf" has 22 pages and was filed as the structural letter: is this the plan set\?/);
  assert.equal((two[0] as { planSetQuestion?: string }).planSetQuestion, undefined);
});

// ── (3) the bulk drop's own door ─────────────────────────────────────────────────────────────
// Folder "01 Typed": the door types plans.pdf the plan set; a person says site-notes.pdf is.
// Folder "02 Unplaced": the address is only in b.pdf, which the door files as another document.
const PLAN_01 = await pdf(9, ["PV-1 COVER SHEET", "SOLAR PHOTOVOLTAIC SYSTEM", "Address: 74 Example Loop, Testville, OR 97301", "Module model ZZ-400", "General notes: all work per adopted codes. ".repeat(3)]);
const NOTES_01 = await pdf(7, ["SITE NOTES", "Access from the east gate."]);
const LONG_02 = await pdf(9, ["GENERAL NOTES", "All work per adopted codes. ".repeat(4), "Conductors sized per table. ".repeat(4)]);
const SHORT_02 = await pdf(6, ["PV-1", "Address: 85 Example Loop, Testville, OR 97301"]);
const dropRoot = path.join(batchUploadRoot(DEFAULT_ORG_ID), "jobs-noplan");
for (const [folder, name, bytes] of [["01 Typed", "plans.pdf", PLAN_01], ["01 Typed", "site-notes.pdf", NOTES_01], ["02 Unplaced", "a.pdf", LONG_02], ["02 Unplaced", "b.pdf", SHORT_02]] as const) {
  fs.mkdirSync(path.join(dropRoot, folder), { recursive: true });
  fs.writeFileSync(path.join(dropRoot, folder, name), bytes);
}
setBulkDropExtractorForTests(async (t) => {
  // The address is read from the PLAN SET's text only: a job whose plan set is filed elsewhere has none.
  const street = /Address: ([^,]+), ([^,]+), ([A-Z]{2}) (\d{5})/.exec(t.planText);
  return {
    provider: "claude",
    fields: {
      ...(street ? { street: { value: street[1], confidence: 0.95 }, city: { value: street[2], confidence: 0.95 }, state: { value: street[3], confidence: 0.95 }, zip: { value: street[4], confidence: 0.95 } } : {}),
      owner: { value: "Pat Example", confidence: 0.9 }, utility: { value: "PGE", confidence: 0.9 },
    },
    lowConfidenceFields: [], notes: "",
  } as never;
});
const scopeA = { orgId: DEFAULT_ORG_ID, crossOrg: false };
// Until no folder job is waiting or running. The queue also holds each new job's local chain, and a
// drain that finds the worker busy returns at once: wait on the folder jobs themselves, by the clock.
const drain = async () => {
  const until = Date.now() + 180_000;
  while (Date.now() < until) {
    await drainPendingJobs(db);
    const due = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM job_queue WHERE job_type = 'bulk_job_folder' AND status IN ('pending', 'running')")!;
    if (!Number(due.n)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the folder jobs did not finish in time");
};
const folderOf = (batchId: string, folder: string) => listBulkDrops(db, DEFAULT_ORG_ID).find((d) => d.batchId === batchId)!.folders.filter((f) => f.folder === folder);

let batchId = "";
await check("(3) setup: the drop lands one job and one folder nobody could place", async () => {
  batchId = startDrop(db, scopeA, { clientId: made.id, uploadId: "jobs-noplan" }, "sam@zzfixture.example.test").batchId;
  assert.equal(await httpStatus(() => nameDropPlanSet(db, scopeA, { batchId, folder: "01 Typed", file: "site-notes.pdf" }, "Pat Reviewer")), 409, "a folder still waiting to be read");
  await drain();
  assert.equal(folderOf(batchId, "01 Typed")[0].status, "created");
  assert.equal(folderOf(batchId, "02 Unplaced")[0].status, "unsorted");
  assert.equal(folderOf(batchId, "02 Unplaced")[0].reason, "address_unreadable");
});

await check("(3) MUST-PASS: at the drop's door, a folder whose job exists: the named file is retyped on that job and the chain is queued", async () => {
  const projectId = String(folderOf(batchId, "01 Typed")[0].projectId);
  const before = docsOf(projectId).filter((d) => d.source === "bulk_drop");
  assert.deepEqual(before.map((d) => `${d.doc_type}:${d.original_filename}`).sort(), ["other:site-notes.pdf", "plan_set:plans.pdf"], "setup: how the door typed the two files");
  db.run("DELETE FROM job_queue WHERE job_type = 'stage_step' AND project_id = ?", [projectId]);
  const out = nameDropPlanSet(db, scopeA, { batchId, folder: "01 Typed", file: "site-notes.pdf" }, "Pat Reviewer");
  assert.deepEqual(out, { status: "retyped", projectId });
  const named = docsOf(projectId).find((d) => d.original_filename === "site-notes.pdf")!;
  assert.equal(named.doc_type, "plan_set");
  assert.equal(named.id, before.find((d) => d.original_filename === "site-notes.pdf")!.id, "the same row");
  assert.equal(docsOf(projectId).filter((d) => d.source === "bulk_drop").length, 2, "no second copy");
  assert.equal(shippedPlanSetDocumentId(db, projectId), named.id, "the person's choice is the plan set that ships, over the door's own");
  assert.ok(db.get("SELECT id FROM job_queue WHERE job_type = 'stage_step' AND project_id = ? AND status = 'pending'", [projectId]), "the local chain is queued");
});

await check("(3) MUST-PASS: a folder nobody could place is read again with the named file in the plan-set slot, and shows once", async () => {
  const out = nameDropPlanSet(db, scopeA, { batchId, folder: "02 Unplaced", file: "b.pdf" }, "Pat Reviewer");
  assert.deepEqual(out, { status: "requeued", projectId: null });
  await drain();
  const rows = folderOf(batchId, "02 Unplaced");
  assert.equal(rows.length, 1, "the folder is listed once, by its newest read");
  assert.equal(rows[0].status, "created");
  const docs = docsOf(String(rows[0].projectId));
  assert.deepEqual(docs.map((d) => `${d.doc_type}:${d.original_filename}`).sort(), ["other:a.pdf", "plan_set:b.pdf"]);
  assert.equal(listBulkDrops(db, DEFAULT_ORG_ID).find((d) => d.batchId === batchId)!.total, 2);
});

await check("(3) MUST-EXCLUDE: rule 6 and unknown names: another org, an unknown folder or file is a 404", async () => {
  const other = { orgId: ORG_B, crossOrg: false };
  assert.equal(await httpStatus(() => nameDropPlanSet(db, other, { batchId, folder: "01 Typed", file: "plans.pdf" }, "Org B Person")), 404, "another org's drop");
  assert.equal(await httpStatus(() => nameDropPlanSet(db, scopeA, { batchId, folder: "09 Nowhere", file: "plans.pdf" }, "Pat Reviewer")), 404);
  assert.equal(await httpStatus(() => nameDropPlanSet(db, scopeA, { batchId, folder: "01 Typed", file: "not-there.pdf" }, "Pat Reviewer")), 404);
  assert.equal(await httpStatus(() => nameDropPlanSet(db, scopeA, { batchId, folder: "01 Typed" }, "Pat Reviewer")), 400);
});

await check("(3) MUST-EXCLUDE: rule 6: a tenant cannot make a folder outside its upload root be read again (an operator-queued drop)", async () => {
  // An operator drops a server folder that is NOT under the org's upload root; its one folder lands unplaced.
  const outside = path.join(scratch, "server-drop");
  fs.mkdirSync(path.join(outside, "Job X"), { recursive: true });
  fs.writeFileSync(path.join(outside, "Job X", "a.pdf"), LONG_02);
  fs.writeFileSync(path.join(outside, "Job X", "b.pdf"), await pdf(6, ["PV-1", "Address: 96 Example Loop, Testville, OR 97301"]));
  const operator = { orgId: DEFAULT_ORG_ID, crossOrg: true };
  const opBatch = startDrop(db, operator, { clientId: made.id, folderPath: outside }, "admin@keelix.example.test").batchId;
  await drain();
  assert.equal(folderOf(opBatch, "Job X")[0].status, "unsorted", "setup");
  const jobs = () => Number(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM job_queue WHERE job_type = 'bulk_job_folder' AND json_extract(payload, '$.batchId') = ?", [opBatch])!.n);
  const before = jobs();
  assert.equal(await httpStatus(() => nameDropPlanSet(db, scopeA, { batchId: opBatch, folder: "Job X", file: "b.pdf" }, "Tenant Person")), 404, "a tenant re-triggered a read outside its own upload root");
  assert.equal(jobs(), before, "a refused request queued a read");
  assert.deepEqual(nameDropPlanSet(db, operator, { batchId: opBatch, folder: "Job X", file: "b.pdf" }, "Keelix Operator"), { status: "requeued", projectId: null });
  await drain();
  assert.equal(folderOf(opBatch, "Job X")[0].status, "created");
});

setBulkDropExtractorForTests(null);
void os;
console.log(`\nnoPlanSetReview: ${passed} passed, ${failures} failed (of ${passed + failures})`);
process.exit(failures ? 1 : 0);
