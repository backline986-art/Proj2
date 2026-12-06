// A REVISED PLAN SET DROPPED FOR A JOB THAT EXISTS IS READ, AND WHAT IT SAYS IS SAVED (#483).
//
//   MUST PASS
//     (1) rev B dropped after rev A for the same address attaches to the job, and its reading
//         REPLACES the automatic one field by field: the racking changes, the drop lists it as
//         changed, its history row says "revised plan set" and names rev B's document;
//     (2) the plan review follows the plan set: the chain the door queues reviews the job again on
//         rev B, after the split and QC, and the job's review history keeps rev A's review under
//         rev A's file and rev B's under rev B's;
//     (3) a field the job had no value for is filled by a later drop that brings no plan set.
//   MUST EXCLUDE
//     - a field a PERSON changed on rev A keeps the person's value, and the differing reading
//       becomes a conflict on the parse record and a review item (hard rule 3, #421);
//     - who the job is for (the owner) is never re-pointed by a later read: held for a person;
//     - a withheld (low-confidence) reading of rev B is not saved, and the old value stands;
//     - a later drop with NO plan set does not replace a differing value (only blanks);
//     - the SAME file dropped again calls no model and changes nothing (no document, no field,
//       no history row, no audit row, no chain), and the chain owes no second review;
//     - a file for a different address never attaches: it makes its own job;
//     - a job that never had a review recorded is not reviewed by the revised-set rule;
//     - the audit row names fields, never values.
// Synthetic data only: made-up names, example.test domains, generated PDFs. No network; the model
// read is the door's own test seam (placeIntakeJob's `extract`).
//   npx tsx backend/test/revisedPlanSetSaved.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "revised-plan-set-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_TEST_SEAMS = "1";
process.env.CODE_RESEARCH = "off";
delete process.env.EMAIL_INTAKE_ADDRESS;
delete process.env.ANTHROPIC_API_KEY;

const { openDatabase } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { placeIntakeJob, intakeClientInOrg } = await import("../src/emailIntake");
const { DEFAULT_ORG_ID } = await import("../src/db");
const repo = await import("../src/repository");
const { processStageStep } = await import("../src/autoStageSteps");
const { projectFieldHistory } = await import("../src/fieldHistory");
const { ATTACHED_READING_SAVED_ACTION } = await import("../src/attachedReading");
const { PDFDocument, StandardFonts } = await import("pdf-lib");

let failures = 0; let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); passed++; console.log(`  ok   - ${name}`); } catch (e) { failures++; console.error(`  FAIL - ${name}\n         ${(e as Error).stack || (e as Error).message}`); }
};

const db = await openDatabase();
const made = createClient(db, { companyName: "Zzrevised Solar Co", businessEmail: "office@zzrevised.example.test" });
const client = intakeClientInOrg(db, made.id, DEFAULT_ORG_ID)!;
assert.ok(client, "fixture client");

/** A PDF of `pages` pages; page 1 carries `first`. */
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
type Sheet = { street: string; owner: string; racking: string; module: string; bus?: string; roof?: string; breaker?: string; wind?: string };
const sheet = (o: Sheet) => [
  "PV-1 COVER SHEET  SOLAR PHOTOVOLTAIC SYSTEM", `Address: ${o.street}, Testville, OR 97301`, `Owner: ${o.owner}`,
  `Racking: ${o.racking}`, `Module: ${o.module}`, ...(o.bus ? [`Bus: ${o.bus}`] : []), ...(o.roof ? [`Roof: ${o.roof}`] : []),
  ...(o.breaker ? [`PV breaker: ${o.breaker}`] : []), ...(o.wind ? [`Wind: ${o.wind}`] : []),
];
// Rev A leaves one reading open (a LOW wind speed), as real reads do: the job starts with a pending item.
const REV_A = await pdf(8, sheet({ street: "41 Example Loop", owner: "Pat Example", racking: "Acme Rail", module: "ZZ-400", bus: "200", roof: "Comp Shingle", breaker: "40", wind: "96 LOW" }));
const REV_B = await pdf(9, sheet({ street: "41 Example Loop", owner: "Robin Example", racking: "Bolt Rail", module: "ZZ-410", bus: "225 LOW", roof: "Metal Seam", breaker: "50" }));
// A bill's text comes out as one run: the differing racking first, the blank-filling breaker last.
const BILL = await pdf(2, ["Your bill", "Service Address: 41 Example Loop, Testville, OR 97301", "Racking: Zed Rail", "Main breaker: 200"]);
const OTHER = await pdf(8, sheet({ street: "52 Example Loop", owner: "Lee Example", racking: "Acme Rail", module: "ZZ-400" }));
const NEVER_A = await pdf(8, sheet({ street: "63 Example Loop", owner: "Sam Example", racking: "Acme Rail", module: "ZZ-400", wind: "96 LOW" }));
const NEVER_B = await pdf(9, sheet({ street: "63 Example Loop", owner: "Sam Example", racking: "Bolt Rail", module: "ZZ-400" }));

// The model read (a fake): every labelled line of whichever document text carries it. A reading
// printed with "LOW" comes back low confidence, so the door withholds it. It sees only the documents' text.
let modelReads = 0;
const extract = async (t: { planText: string; utilityBillText: string; structuralLetterText: string }) => {
  modelReads++;
  const all = `${t.planText}\n${t.utilityBillText}`;
  const line = (label: string) => new RegExp(`${label}: ([^\\n]+)`).exec(all)?.[1]?.trim();
  const street = /Address: ([^,]+), ([^,]+), ([A-Z]{2}) (\d{5})/.exec(all);
  const fields: Record<string, { value: string; confidence: number; evidence?: { source: string } }> = {};
  const put = (key: string, value: string | undefined) => { if (value) fields[key] = { value, confidence: 0.9 }; };
  if (street) { put("street", street[1]); put("city", street[2]); put("state", street[3]); put("zip", street[4]); }
  put("owner", line("Owner")); put("rackingSystem", line("Racking")); put("moduleModel", line("Module"));
  // The read names the document for the racking (as a real read's evidence does); not for the rest.
  if (fields.rackingSystem && t.planText.includes("Racking:")) fields.rackingSystem.evidence = { source: "plan_set" };
  put("mainBreaker", line("Main breaker")); put("roofMaterial", line("Roof")); put("pvBreaker", line("PV breaker"));
  const low: string[] = [];
  for (const [key, label] of [["busRating", "Bus"], ["windSpeed", "Wind"]] as const) {
    const raw = line(label);
    if (raw) { put(key, raw.replace(/ LOW$/, "")); if (/ LOW$/.test(raw)) low.push(key); }
  }
  return { provider: "claude", fields, lowConfidenceFields: low, uncertainties: low.map((field) => ({ field, kind: "conflict", reason: "two figures printed" })), notes: "" } as never;
};
const place = (files: Array<{ filename: string; content: Buffer; slot?: "plan_set" | "utility_bill" }>) =>
  placeIntakeJob(db, { client, files, extract, uploadedBy: "Sam Dropper", source: "client_portal" });
const snap = (projectId: string) => (repo.getProjectDetail(db, projectId).project.parserSnapshot ?? {}) as Record<string, unknown>;
const docIdOf = (projectId: string, name: string) => String(db.get<{ id: string }>(
  "SELECT id FROM project_documents WHERE project_id = ? AND original_filename = ? ORDER BY uploaded_at DESC, rowid DESC LIMIT 1", [projectId, name])?.id ?? "");
const count = (sql: string, args: unknown[]) => Number(db.get<{ n: number }>(sql, args)?.n ?? 0);

// ── rev A creates the job; a person changes one field; a review is recorded on rev A ────────────
const placedA = await place([{ filename: "plans-rev-A.pdf", content: REV_A, slot: "plan_set" }]);
assert.equal(placedA.outcome, "created", "setup: rev A makes the job");
const jobId = placedA.outcome === "created" ? placedA.projectId : "";
assert.equal(snap(jobId).rackingSystem, "Acme Rail", "setup: rev A's racking");
// A named person corrects the module model through the editor's own save (PUT /api/projects/:id,
// signed in). Staff with sign-in off correct the roof (the same route's save names no one: "dashboard"),
// and the client's form answers the PV breaker (intakeRequests' save: "client form").
repo.updateProject(db, jobId, { moduleModel: "ZZ-400 BLK" }, { editedBy: "Casey Checker" });
repo.updateProject(db, jobId, { roofMaterial: "Concrete Tile" }, { changeSource: "dashboard" });
repo.updateProject(db, jobId, { pvBreaker: "45" }, { changeSource: "client form" });
const parseItemsOf = (projectId: string) => db.query<{ id: string; status: string; notes: string }>(
  "SELECT id, status, notes FROM human_review_items WHERE project_id = ? AND field_name = 'parse_review'", [projectId]);
assert.equal(parseItemsOf(jobId).filter((i) => i.status === "pending").length, 1, "setup: rev A left one reading open");
const statusOf = (projectId: string) => String(db.get<{ status: string }>("SELECT status FROM projects WHERE id = ?", [projectId])?.status);
const revAReview = repo.getReviewerReport(db, jobId);
const revADoc = docIdOf(jobId, "plans-rev-A.pdf");
assert.equal(revAReview.planSet?.documentId, revADoc, "setup: the review on rev A names rev A");
// The designer is revising the set: the job waits on the designer (an operator's own door).
repo.setProjectStatusByOperator(db, jobId, "waiting_on_designer", "corrections back to the designer", "Sam Ops");
const readsBeforeB = modelReads;

// ── (1) rev B attaches and its reading is saved ──────────────────────────────────────────────
const placedB = await place([{ filename: "plans-rev-B.pdf", content: REV_B, slot: "plan_set" }]);
const revBDoc = docIdOf(jobId, "plans-rev-B.pdf");

await check("(1) MUST-PASS: rev B attaches to the same job, read once by the model", () => {
  assert.equal(placedB.outcome, "attached");
  assert.equal(placedB.outcome === "attached" ? placedB.projectId : "", jobId);
  assert.equal(modelReads, readsBeforeB + 1);
  assert.ok(revBDoc, "rev B is on the job");
});

await check("(1) MUST-PASS: rev B's racking replaces rev A's, and the drop lists it as changed", () => {
  assert.equal(snap(jobId).rackingSystem, "Bolt Rail");
  assert.equal(snap(jobId).racking, "Bolt Rail", "the Racking box's second name moves with it");
  const reading = placedB.outcome === "attached" ? placedB.reading : undefined;
  assert.ok(reading, "the placement says what the read did");
  assert.ok(reading!.changed.includes("rackingSystem"), `changed: ${reading!.changed.join(",")}`);
  assert.ok(!reading!.changed.includes("racking"), "one fact, listed once");
});

await check("(1) MUST-PASS: the racking's history row says 'revised plan set' and names rev B's document", () => {
  const h = projectFieldHistory(db, jobId).find((f) => f.field === "rackingSystem");
  assert.ok(h, "a history for the racking");
  const last = h!.changes[h!.changes.length - 1];
  assert.equal(last.to, "Bolt Rail");
  assert.equal(last.from, "Acme Rail");
  assert.equal(last.source, "revised plan set");
  assert.equal(last.documentId, revBDoc);
  assert.equal(h!.changedByPerson, false, "a read is never a person's check");
});

await check("MUST-EXCLUDE: the module model a PERSON changed on rev A keeps the person's value; the differing reading is a conflict and a review item", () => {
  assert.equal(snap(jobId).moduleModel, "ZZ-400 BLK");
  const reading = placedB.outcome === "attached" ? placedB.reading : undefined;
  assert.ok(reading!.kept.some((k) => k.field === "moduleModel" && k.why === "person"));
  const review = snap(jobId).parseReview as { conflicts?: Array<{ field: string; readings: Array<{ value: string }> }> } | undefined;
  const conflict = review?.conflicts?.find((c) => c.field === "moduleModel");
  assert.ok(conflict, "the conflict is on the parse record");
  assert.deepEqual(conflict!.readings.map((r) => r.value).sort(), ["ZZ-400 BLK", "ZZ-410"]);
  assert.equal(count("SELECT COUNT(*) AS n FROM human_review_items WHERE project_id = ? AND field_name = 'parse_review' AND status = 'pending'", [jobId]), 1);
});

await check("MUST-EXCLUDE: values entered on the job without a name (a staff save with sign-in off, a client's form answer) are not automatic readings: kept, and held for a person", () => {
  assert.equal(snap(jobId).roofMaterial, "Concrete Tile");
  assert.equal(String(snap(jobId).pvBreaker), "45");
  const reading = placedB.outcome === "attached" ? placedB.reading : undefined;
  assert.ok(reading!.kept.some((k) => k.field === "roofMaterial" && k.why === "not_a_read"), JSON.stringify(reading!.kept));
  assert.ok(reading!.kept.some((k) => k.field === "pvBreaker" && k.why === "not_a_read"));
  const review = snap(jobId).parseReview as { conflicts?: Array<{ field: string }> } | undefined;
  assert.ok(review?.conflicts?.some((c) => c.field === "roofMaterial"));
});

await check("MUST-PASS: ONE parse-review item, now rev B's (rev A's open reading is gone, rev B's are listed)", () => {
  const items = parseItemsOf(jobId).filter((i) => i.status === "pending");
  assert.equal(items.length, 1);
  assert.match(items[0].notes, /moduleModel|module model/i, items[0].notes);
  const review = snap(jobId).parseReview as { uncertain?: Array<{ field: string }> } | undefined;
  assert.ok(!review?.uncertain?.some((u) => u.field === "windSpeed"), "rev A's open wind reading is not rev B's");
});

await check("MUST-EXCLUDE: the attach does not move the job's status (a designer wait ends only by a person)", () => {
  assert.equal(statusOf(jobId), "waiting_on_designer");
});

await check("MUST-EXCLUDE: the owner (who the job is for) is never re-pointed by a later read: held for a person", () => {
  assert.equal(snap(jobId).owner, "Pat Example");
  assert.equal(repo.getProjectDetail(db, jobId).project.homeownerName, "Pat Example");
  const reading = placedB.outcome === "attached" ? placedB.reading : undefined;
  assert.ok(reading!.kept.some((k) => k.field === "owner" && k.why === "identity"));
});

await check("MUST-EXCLUDE: rev B's withheld (low-confidence) bus reading is not saved; rev A's value stands, and the reading is on the record", () => {
  assert.equal(String(snap(jobId).busRating), "200");
  const review = snap(jobId).parseReview as { uncertain?: Array<{ field: string; saved?: boolean }> } | undefined;
  assert.ok(review?.uncertain?.some((u) => u.field === "busRating" && !u.saved), "listed for a person");
});

await check("MUST-EXCLUDE: the audit row names fields, never values", () => {
  const row = db.get<{ details: string }>("SELECT details FROM audit_logs WHERE project_id = ? AND action = ? ORDER BY rowid DESC LIMIT 1", [jobId, ATTACHED_READING_SAVED_ACTION]);
  assert.ok(row, "an audit row");
  assert.match(row!.details, /rackingSystem/);
  assert.doesNotMatch(row!.details, /Bolt Rail|Acme Rail|Robin|ZZ-41/);
});

// ── (2) the review follows the plan set ──────────────────────────────────────────────────────
await check("(2) MUST-PASS: the chain reviews the job again on rev B, and the history keeps both reviews under their own files", async () => {
  const outcome = await processStageStep(db, jobId);
  assert.ok(outcome.ran.includes("reviewer_gate(revised plan set)"), `ran: ${outcome.ran.join(",")}`);
  assert.equal(statusOf(jobId), "waiting_on_designer", "reviewed at the job's own stage, past the chain's; the status stays");
  const history = repo.reviewerReportHistory(db, jobId);
  assert.equal(history[0].planSetDocumentId, revBDoc);
  assert.equal(history[0].planSetFile, "plans-rev-B.pdf");
  const older = history.find((h) => h.planSetDocumentId === revADoc);
  assert.ok(older, "rev A's review is kept");
  assert.equal(older!.planSetFile, "plans-rev-A.pdf");
  assert.equal(repo.getReviewerReport(db, jobId).planSet?.documentId, revBDoc, "the review on screen is rev B's");
});

await check("MUST-EXCLUDE: once reviewed on rev B, the chain owes no second review", async () => {
  const outcome = await processStageStep(db, jobId);
  assert.ok(!outcome.ran.includes("reviewer_gate(revised plan set)"), `ran: ${outcome.ran.join(",")}`);
});

await check("MUST-EXCLUDE: page views fold into one history entry (same plan set, same counts)", () => {
  const before = repo.reviewerReportHistory(db, jobId).length;
  repo.getReviewerReport(db, jobId); repo.getReviewerReport(db, jobId);
  const after = repo.reviewerReportHistory(db, jobId);
  assert.equal(after.length, before);
  assert.ok(after[0].runs >= 3, `runs: ${after[0].runs}`);
});

// ── the same file again ──────────────────────────────────────────────────────────────────────
await check("MUST-EXCLUDE: the SAME file dropped again calls no model and changes nothing", async () => {
  const reads = modelReads;
  const docs = count("SELECT COUNT(*) AS n FROM project_documents WHERE project_id = ?", [jobId]);
  const fields = count("SELECT COUNT(*) AS n FROM extracted_fields WHERE project_id = ?", [jobId]);
  const audits = count("SELECT COUNT(*) AS n FROM audit_logs WHERE project_id = ? AND action = ?", [jobId, ATTACHED_READING_SAVED_ACTION]);
  const chain = count("SELECT COUNT(*) AS n FROM job_queue WHERE project_id = ? AND job_type = 'stage_step'", [jobId]);
  const json = String(db.get<{ parser_json: string }>("SELECT parser_json FROM projects WHERE id = ?", [jobId])?.parser_json);
  const again = await place([{ filename: "plans-rev-B.pdf", content: REV_B, slot: "plan_set" }]);
  assert.equal(again.outcome, "attached");
  assert.equal(again.outcome === "attached" ? again.projectId : "", jobId);
  assert.equal(again.outcome === "attached" ? again.sameFiles : undefined, true);
  assert.equal(modelReads, reads, "no model call");
  assert.equal(count("SELECT COUNT(*) AS n FROM project_documents WHERE project_id = ?", [jobId]), docs);
  assert.equal(count("SELECT COUNT(*) AS n FROM extracted_fields WHERE project_id = ?", [jobId]), fields);
  assert.equal(count("SELECT COUNT(*) AS n FROM audit_logs WHERE project_id = ? AND action = ?", [jobId, ATTACHED_READING_SAVED_ACTION]), audits);
  assert.equal(count("SELECT COUNT(*) AS n FROM job_queue WHERE project_id = ? AND job_type = 'stage_step'", [jobId]), chain, "no chain queued");
  assert.equal(String(db.get<{ parser_json: string }>("SELECT parser_json FROM projects WHERE id = ?", [jobId])?.parser_json), json);
});

await check("MUST-EXCLUDE: the same bytes in a DIFFERENT slot are a new statement about the file and are read", async () => {
  const reads = modelReads;
  await place([{ filename: "plans-rev-B.pdf", content: REV_B, slot: "utility_bill" }]);
  assert.equal(modelReads, reads + 1);
});

await check("MUST-EXCLUDE: the same bytes under ANOTHER NAME are a new file to the door: read and filed, as before", async () => {
  const reads = modelReads;
  await place([{ filename: "plans-rev-B (1).pdf", content: REV_B, slot: "plan_set" }]);
  assert.equal(modelReads, reads + 1);
  assert.ok(docIdOf(jobId, "plans-rev-B (1).pdf"), "filed on the job");
});

// ── (3) a later drop with no plan set ────────────────────────────────────────────────────────
await check("(3) MUST-PASS + MUST-EXCLUDE: a bill fills the field the job had nothing for, and replaces no differing value", async () => {
  assert.equal(snap(jobId).mainBreaker ?? null, null, "setup: no main breaker yet");
  const placed = await place([{ filename: "bill.pdf", content: BILL, slot: "utility_bill" }]);
  assert.equal(placed.outcome, "attached");
  assert.equal(String(snap(jobId).mainBreaker), "200", "the blank is filled");
  assert.equal(snap(jobId).rackingSystem, "Bolt Rail", "a drop with no plan set never replaces a differing value");
  const reading = placed.outcome === "attached" ? placed.reading : undefined;
  assert.deepEqual(reading?.filled, ["mainBreaker"]);
  assert.deepEqual(reading?.changed, []);
  // The read gave no evidence for it, and the bill was the drop's only text: the history names the bill.
  const h = projectFieldHistory(db, jobId).find((f) => f.field === "mainBreaker");
  assert.equal(h?.changes.at(-1)?.documentId, docIdOf(jobId, "bill.pdf"));
  assert.equal(h?.changes.at(-1)?.source, "attached files");
});

// ── a different address ──────────────────────────────────────────────────────────────────────
await check("MUST-EXCLUDE: a plan set for a different address never attaches: it makes its own job, and the first job is untouched", async () => {
  const json = String(db.get<{ parser_json: string }>("SELECT parser_json FROM projects WHERE id = ?", [jobId])?.parser_json);
  const placed = await place([{ filename: "plans-other.pdf", content: OTHER, slot: "plan_set" }]);
  assert.equal(placed.outcome, "created");
  assert.notEqual(placed.outcome === "created" ? placed.projectId : "", jobId);
  assert.equal(String(db.get<{ parser_json: string }>("SELECT parser_json FROM projects WHERE id = ?", [jobId])?.parser_json), json);
});

// ── a job that never had a review recorded ───────────────────────────────────────────────────
await check("MUST-EXCLUDE: a job that never had a review recorded is not reviewed by the revised-set rule", async () => {
  const first = await place([{ filename: "never-a.pdf", content: NEVER_A, slot: "plan_set" }]);
  const neverId = first.outcome === "created" ? first.projectId : "";
  assert.equal(parseItemsOf(neverId).filter((i) => i.status === "pending").length, 1, "setup: the first set left a reading open");
  repo.setProjectStatusByOperator(db, neverId, "waiting_on_designer", "waiting on the designer", "Sam Ops");
  const second = await place([{ filename: "never-b.pdf", content: NEVER_B, slot: "plan_set" }]);
  assert.equal(second.outcome, "attached");
  assert.equal(snap(neverId).rackingSystem, "Bolt Rail", "its reading is still saved");
  assert.equal(parseItemsOf(neverId).filter((i) => i.status === "pending").length, 0, "the new set left nothing open: the old set's item is closed");
  const outcome = await processStageStep(db, neverId);
  assert.ok(!outcome.ran.includes("reviewer_gate(revised plan set)"), `ran: ${outcome.ran.join(",")}`);
  assert.equal(count("SELECT COUNT(*) AS n FROM audit_logs WHERE project_id = ? AND action = 'reviewer_report.generated'", [neverId]), 0);
});

await check("MUST-PASS (#484): a run that reviewed nothing (no plan set on file) is listed as not reviewed, never as a clean 0 / 0", async () => {
  const noPlan = await place([{ filename: "bill-only.pdf", content: await pdf(2, ["Your bill", "Service Address: 74 Example Loop, Testville, OR 97301", "Main breaker: 200"]), slot: "utility_bill" }]);
  const id = noPlan.outcome === "created" ? noPlan.projectId : "";
  assert.ok(id, "setup: a job with no plan set");
  repo.getReviewerReport(db, id);
  const [entry] = repo.reviewerReportHistory(db, id);
  assert.equal(entry.notReviewed, "no_plan_set");
  assert.equal(entry.planSetDocumentId, null);
  assert.equal(repo.reviewerReportHistory(db, jobId).some((h) => h.notReviewed), false, "a reviewed job's runs carry no such mark");
});

try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* the open database holds the file on Windows */ }
console.log(`\nrevisedPlanSetSaved: ${passed} passed, ${failures} failed (of ${passed + failures})`);
process.exit(failures ? 1 : 0);
