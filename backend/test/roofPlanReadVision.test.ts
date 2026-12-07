// THE ROOF-PLAN READ THROUGH THE REAL VISION PASS AND CACHE (#493).
//
// roofPlanAttachmentRead.test.ts pins what a reading turns into. This pins the wiring: the vision pass
// asks the roof plan ONE question (from its own one-call budget, never a relax check's slot), writes the verdict to the real
// reviewer_vision_cache, and every later reader (cacheOnly, the submit gate's synchronous read) applies
// the cached reading with no call. A fake (non-Stub) provider proves the wiring only; what a real model
// reads off a real sheet is not measured here.
//
// Synthetic data only: a one-page generated PDF, a synthetic client and project.
//
// Run: npx tsx backend/test/roofPlanReadVision.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LLMProvider, ProjectRecord } from "../../shared/src/types";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "roof-plan-read-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";

const { PDFDocument, StandardFonts } = await import("pdf-lib");
const { openDatabase } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { createProject } = await import("../src/repository");
const { buildReviewerReport } = await import("../src/reviewerEngine");
const { applyVisionToReviewerReport, applyCachedVisionVerdicts, ROOF_PLAN_READ_CHECKS } = await import("../src/reviewerVision");
const { StubLLMProvider } = await import("../src/llm");
const { OBSTRUCTION_UNDER_MODULES_ID, ROOF_PLAN_UNREAD_ID } = await import("../src/roofPlanRead");

let failures = 0;
let passed = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); passed++; console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const db = await openDatabase();
const client = createClient(db, { companyName: "Roof Plan Read Test Solar", ccbLicenseNumber: "000000" });
const created = createProject(db, { clientId: client.id, owner: "Synthetic Owner", street: "1 Test St", city: "Testfield", state: "WA", ahj: "City of Testfield", utility: "Test Power", dcKw: "6", acKw: "5" }).project;
const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
// Each sheet carries a title block like a real one: #622 never sends a sheet with no usable text layer
// (under 40 letters and digits), and these two titles alone are under that bar.
for (const [i, title] of ["PV-1 SITE PLAN", "PV-2 ROOF PLAN - ARRAY LAYOUT"].entries()) {
  const page = pdf.addPage([612, 792]);
  page.drawText(title, { x: 40, y: 740, size: 14, font });
  page.drawText(`ROOF PLAN READ TEST SOLAR - SYNTHETIC OWNER RESIDENCE - SHEET ${i + 1} OF 2`, { x: 40, y: 40, size: 8, font });
}
const pdfPath = path.join(tmpDir, "plan-set.pdf");
fs.writeFileSync(pdfPath, await pdf.save());
db.run(
  `INSERT INTO project_documents (id, project_id, doc_type, original_filename, stored_path, content_type, source, uploaded_at)
   VALUES (?, ?, 'plan_set', 'plan-set.pdf', ?, 'application/pdf', 'upload', ?)`,
  [`${created.id}-plan`, created.id, pdfPath, new Date().toISOString()],
);

let roofCalls = 0;
let allCalls = 0;
const fakeLlm = {
  async visionExtract(input: { prompt: string }): Promise<Record<string, unknown>> {
    allCalls++;
    if (!/Roof obstructions INSIDE a module outline/.test(input.prompt)) return { present: false, confidence: "low", observed: "", missing: "" };
    roofCalls++;
    return { isRoofPlan: true, obstructionsUnderModules: ["PLUMBING VENT"], unlabelledShapesUnderModules: 0, attachmentsDrawn: true, framingDrawn: true, confidence: "high", observed: "Legend VENT symbol inside the lower module row" };
  },
} as unknown as LLMProvider;

const report = buildReviewerReport(
  { id: created.id, state: "WA", ahj: "City of Testfield", utility: "Test Power", homeownerName: "Synthetic Owner", projectAddress: "1 Test St", interconnectionMethod: "Load-side breaker", parserSnapshot: { mounting: "Roof mount", planSetExtractedText: "PV-2 ROOF PLAN - ARRAY LAYOUT" } } as unknown as ProjectRecord,
  {},
);

await check("control: the text-only report carries the 'not yet read' callout and no obstruction finding", () => {
  assert.ok(report.findings.some((f) => f.id === ROOF_PLAN_UNREAD_ID));
  assert.ok(!report.findings.some((f) => f.id === OBSTRUCTION_UNDER_MODULES_ID));
});
await check("MUST PASS: cacheOnly with an empty cache makes no call and leaves the callout", async () => {
  const out = await applyVisionToReviewerReport(db, fakeLlm, report, { cacheOnly: true });
  assert.equal(allCalls, 0);
  assert.ok(out.findings.some((f) => f.id === ROOF_PLAN_UNREAD_ID));
});
await check("MUST PASS: the Stub provider never asks (no misleading reads without a model)", async () => {
  await applyVisionToReviewerReport(db, new StubLLMProvider(), report);
  assert.equal(allCalls, 0);
});
await check("MUST PASS: the vision pass reads the roof plan ONCE and reports the vent as a note (callout), within the per-pass cap", async () => {
  const out = await applyVisionToReviewerReport(db, fakeLlm, report);
  assert.equal(roofCalls, 1);
  assert.equal(allCalls - roofCalls, 8, "the relax checks still get every one of their 8 slots");
  assert.ok(allCalls <= 8 + ROOF_PLAN_READ_CHECKS, `${allCalls} vision calls in one pass, over MAX_VISION_CHECKS (8) + the roof-plan read`);
  const f = out.findings.find((x) => x.id === OBSTRUCTION_UNDER_MODULES_ID);
  assert.equal(f?.severity, "callout");
  assert.deepEqual(f?.visionVerification?.roofPlanRead?.obstructionsUnderModules, ["PLUMBING VENT"]);
  assert.ok(!out.findings.some((x) => x.id === ROOF_PLAN_UNREAD_ID));
});
await check("MUST PASS: cached, the next pass, cacheOnly and the submit gate's synchronous read all apply it with no new call", async () => {
  const again = await applyVisionToReviewerReport(db, fakeLlm, report);
  assert.equal(again.findings.find((x) => x.id === OBSTRUCTION_UNDER_MODULES_ID)?.severity, "callout");
  const cachedOnly = await applyVisionToReviewerReport(db, fakeLlm, report, { cacheOnly: true });
  assert.equal(cachedOnly.findings.find((x) => x.id === OBSTRUCTION_UNDER_MODULES_ID)?.severity, "callout");
  assert.equal(applyCachedVisionVerdicts(db, report).findings.find((x) => x.id === OBSTRUCTION_UNDER_MODULES_ID)?.severity, "callout");
  assert.equal(roofCalls, 1);
});
await check("MUST EXCLUDE: a cached read of a DIFFERENT prompt is no read (stale question)", () => {
  db.run("UPDATE reviewer_vision_cache SET verdict = json_set(verdict, '$.question', 'stale') WHERE project_id = ? AND finding_id = ?", [created.id, ROOF_PLAN_UNREAD_ID]);
  const out = applyCachedVisionVerdicts(db, report);
  assert.ok(!out.findings.some((x) => x.id === OBSTRUCTION_UNDER_MODULES_ID));
  assert.ok(out.findings.some((x) => x.id === ROOF_PLAN_UNREAD_ID));
});

console.log(`\n${passed} passed, ${failures} failed, of ${passed + failures} roof-plan vision wiring checks`);
if (failures) process.exit(1);
