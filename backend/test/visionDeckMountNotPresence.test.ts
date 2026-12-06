// A PICTURE OF THE DETAIL IS NOT A BASIS FOR IT (#487, the Wave 2 score).
//
// city.struct.deck-mount-basis-missing fires only when the attachment detail IS on the sheets and reads
// as fastening into the roof decking with no deck-mount basis (sheathing + listed capacity). The vision
// relax pass asks a picture "is the attachment detail present?" — the answer is yes by construction —
// and a medium/high "present" turned the warning into a non-blocking callout on four stored sets.
//
// These checks run the REAL vision pass (applyVisionToReviewerReport) over a real plan-set PDF saved
// through the document write path, with a model that answers "present" to every question:
//   - MUST PASS: the deck-mount warning stays a warning, and no vision call is spent on it;
//   - MUST EXCLUDE: an absence finding on the same topic (attachment detail missing) still relaxes on
//     the same verdict — that is what the picture check is for.
// Synthetic sheets, no real plan text, names or addresses.
// Run: tsx backend/test/visionDeckMountNotPresence.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LLMProvider, ProjectRecord, ReviewerFinding } from "../../shared/src/types";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-deck-mount-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";

const { PDFDocument, StandardFonts } = await import("pdf-lib");
const { openDatabase } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { createProject } = await import("../src/repository");
const { saveProjectDocument } = await import("../src/projectDocuments");
const { findPlanSetPdf } = await import("../src/pageImages");
const { buildReviewerReport } = await import("../src/reviewerEngine");
const { applyVisionToReviewerReport } = await import("../src/reviewerVision");

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const DECK = "city.struct.deck-mount-basis-missing";
const ABSENT = "city.struct.attachment-detail-missing";
const DETAIL = "SHEET: S 1.1 ATTACHMENT DETAIL. ROOF HOOK, DECK MOUNT. (4) WOOD SCREW, M6.3 x 65. PENETRATE INTO DECKING.";

const db = await openDatabase();
const client = createClient(db, { companyName: "Deck Mount Test Solar", ccbLicenseNumber: "000000" });
const created = createProject(db, { clientId: client.id, owner: "Synthetic Owner", street: "1 Test St", city: "Testport", state: "OR", ahj: "City of Testport", utility: "Test Power", dcKw: "6", acKw: "5" }).project;

const pdf = await PDFDocument.create();
const page = pdf.addPage([612, 792]);
page.drawText(DETAIL.slice(0, 60), { x: 40, y: 740, size: 11, font: await pdf.embedFont(StandardFonts.Helvetica) });
const doc = saveProjectDocument(db, created.id, {
  docType: "plan_set", filename: "plan-set.pdf", contentType: "application/pdf",
  buffer: Buffer.from(await pdf.save()), source: "upload",
});
const stored = db.get<{ stored_path: string }>("SELECT stored_path FROM project_documents WHERE id = ?", [doc.id])!.stored_path;
assert.equal(findPlanSetPdf(db, created.id), stored, "the vision pass would judge another plan set");
// Text extraction lands after the save returns; wait so it never writes after the database closes.
const deadline = Date.now() + 20_000;
while (db.get("SELECT 1 FROM project_documents WHERE project_id = ? AND content_type LIKE '%pdf%' AND extracted_text = ''", [created.id])) {
  if (Date.now() > deadline) throw new Error("plan-set text extraction did not land within 20 s");
  await new Promise((r) => setTimeout(r, 50));
}

const project = (text: string): ProjectRecord => ({
  ...created,
  parserSnapshot: {
    state: "OR", ahj: "City of Testport", mounting: "Roof mount", permitPath: "prescriptive",
    framingType: "rafter", roofRafterSpacing: "24", roofRafterSpan: "10", snow: "20", deadLoad: "3", wind: "C",
    racking: "Roof hook on rail", planSetExtractedText: text,
  },
} as unknown as ProjectRecord);
const deckFinding = buildReviewerReport(project(DETAIL)).findings.find((f) => f.id === DECK);
const absentFinding = buildReviewerReport(project("SHEET: PV 1.1 ROOF PLAN.")).findings.find((f) => f.id === ABSENT);

await check("control: the engine raises both findings as plan-topic warnings/blockers", () => {
  assert.ok(deckFinding, "the deck-mount fixture does not raise the finding; the test proves nothing");
  assert.equal(deckFinding!.severity, "warning");
  assert.ok(absentFinding, "the absence fixture does not raise attachment-detail-missing");
  assert.ok(absentFinding!.severity === "warning" || absentFinding!.severity === "blocker");
});

let asked: string[] = [];
const yesModel = {
  async visionExtract(input: { prompt: string }): Promise<Record<string, unknown>> {
    asked.push(input.prompt);
    return { present: true, confidence: "high", page: 1, observed: "synthetic sheet shows the attachment detail", missing: "" };
  },
} as unknown as LLMProvider;
const report = { ...buildReviewerReport(project(DETAIL)), findings: [deckFinding!, absentFinding!] as ReviewerFinding[] };
const out = await applyVisionToReviewerReport(db, yesModel, report);
const byId = (id: string) => out.findings.find((f) => f.id === id);

await check("MUST PASS: a 'detail present' verdict does not relax the deck-mount warning", () => {
  assert.equal(byId(DECK)?.severity, "warning", `relaxed to ${byId(DECK)?.severity}`);
  assert.equal(byId(DECK)?.visionRelaxedFrom, undefined);
  assert.ok(!/Vision-verified/.test(String(byId(DECK)?.designTeamAction)), "the action reads as vision-verified");
});
await check("MUST PASS: no picture question is bought for it (nothing a picture can answer)", () => {
  assert.equal(asked.length, 1, `${asked.length} vision calls; expected one, for the absence finding only`);
  assert.ok(!asked.some((p) => /decking/i.test(p)), "the deck-mount finding was sent to vision");
});
await check("MUST EXCLUDE: the same verdict still relaxes the absence finding (what vision is for)", () => {
  assert.equal(byId(ABSENT)?.severity, "callout");
  assert.equal(byId(ABSENT)?.visionRelaxedFrom, absentFinding!.severity);
});

db.close?.();
if (failures) {
  console.error(`\n${failures} deck-mount vision check(s) FAILED`);
  process.exit(1);
}
console.log("\nall deck-mount vision checks passed (4 of 4)");
