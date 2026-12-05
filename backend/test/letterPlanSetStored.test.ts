// THE LETTER CHECK THROUGH THE REAL WRITE PATH (#447).
//
// letterPlanSet.test.ts injects the letter's label and the plan-set text by hand. This one stores a
// real plan-set PDF as `plan_set` and a real engineer's letter PDF as `structural_letter` with
// saveProjectDocument (the upload path), waits for their text extraction, and reads the gate's own
// report (buildReviewerReportFor). Both sides are real: the label the repository gives the letter must
// be one the module reads as a letter, and the plan side must not be the overlay that already holds
// the letter (planSetTextForProject joins every plan-family document, the letter included).
// Made-up project.
//
// Scratch DB. Run: tsx backend/test/letterPlanSetStored.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("letter-plan-set-stored");
const { db, repo } = fx;
const { PDFDocument, StandardFonts } = await import("pdf-lib");
const docs = await import("../src/projectDocuments");

async function textPdf(lines: string[]): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  lines.forEach((line, i) => page.drawText(line, { x: 40, y: 740 - i * 18, size: 11, font }));
  return Buffer.from(await pdf.save());
}

const PLAN = ["PV-1 COVER SHEET. 20 MODULES.", "RACKING: IRONRIDGE XR100 RAIL.", "REV 0 INITIAL DESIGN 3/10/26.", "PV-2 ROOF PLAN."];

async function projectWithLetter(letterLines: string[]): Promise<string> {
  const id = fx.newProject({ moduleQty: "20" } as never);
  // The fixture's placeholder plan set is older; the real one below is the job's plan set.
  db.run("UPDATE project_documents SET uploaded_at = '2000-01-01T00:00:00.000Z' WHERE project_id = ?", [id]);
  docs.saveProjectDocument(db, id, {
    docType: "plan_set", filename: "plan-set.pdf", contentType: "application/pdf", buffer: await textPdf(PLAN), source: "upload",
  });
  docs.saveProjectDocument(db, id, {
    docType: "structural_letter", filename: "engineer-letter.pdf", contentType: "application/pdf", buffer: await textPdf(letterLines), source: "upload",
  });
  const deadline = Date.now() + 20_000;
  while (db.get("SELECT 1 FROM project_documents WHERE project_id = ? AND content_type LIKE '%pdf%' AND extracted_text = ''", [id])) {
    if (Date.now() > deadline) throw new Error("letter text extraction did not land within 20 s");
    await new Promise((r) => setTimeout(r, 50));
  }
  const snap = repo.getProjectDetail(db, id).project.parserSnapshot as Record<string, unknown>;
  assert.match(String(snap.planSetExtractedText ?? ""), /INITIAL DESIGN/, "setup: the gate reads the stored plan set's text");
  assert.match(String(snap.planSetExtractedText ?? ""), /structure is adequate/, "setup: the overlay holds the letter too — the trap this test pins");
  return id;
}
const ids = (projectId: string) => repo.buildReviewerReportFor(db, repo.getProjectDetail(db, projectId).project).findings.map((f) => f.id);

const stale = await projectWithLetter([
  "We reviewed the roof framing for (16) PV modules on IronRidge XR100 rails,",
  "as shown on the plans dated 03/20/2026. The structure is adequate.",
]);
const clean = await projectWithLetter([
  "We reviewed the roof framing for (20) PV modules on IronRidge XR100 rails,",
  "as shown on the plans dated March 10, 2026. The structure is adequate.",
]);

await check("MUST PASS: a stored letter for 16 modules and other plans -> the gate's report names both drifts", () => {
  const out = ids(stale);
  assert.ok(out.includes("city.struct.letter-module-count-mismatch"), out.filter((x) => x.includes("letter")).join() || "no letter finding");
  assert.ok(out.includes("city.struct.letter-plan-date-mismatch"));
});
await check("MUST-EXCLUDE: a stored letter matching the plan set raises no letter finding", () => {
  assert.deepEqual(ids(clean).filter((x) => x.startsWith("city.struct.letter-")), []);
});

finish("letter-plan-set-stored");
