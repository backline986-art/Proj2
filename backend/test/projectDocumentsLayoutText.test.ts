// A PLAN-SET DOCUMENT'S READING-ORDER TEXT, STORED NEXT TO extracted_text (#350, layout_text v95).
//
// Two synthetic layouts, each a table the drawing tool wrote COLUMN BY COLUMN (every label, then
// every value), read with the real pdf.js through the real upload → background extraction:
//   A. a landscape CAD sheet stored at /Rotate 90 (a module electrical-characteristics table);
//   B. an unrotated portrait sheet (a conductor schedule), filed as a different plan-set doc type.
//   MUST PASS    — layout_text has each label and its value on ONE line, page-marked;
//                — extracted_text is byte-identical to extractPdfText under the same caps (and,
//                  the premise, does NOT have them together);
//                — designDocumentLayoutTexts (newest per doc type, the designDocumentTexts rule) and
//                  planSetLayoutTextForProject return it; a newer upload of the type wins;
//                — a row extracted before v95 (layout_text '') reads as its extracted_text, writes
//                  nothing while being read, and is filled once by the lazy trigger, extracted_text
//                  untouched;
//                — v95 replays: the column comes back and the version is stamped once.
//   MUST EXCLUDE — a document outside the plan-set family gets no layout_text;
//                — layout_text never reaches a prompt input: the parser snapshot, the plan-set text
//                  overlay, designDocumentTexts, the design digest, the reviewer report the vision
//                  prompt is built from, or what the portal planner sends the model.
//                — an image-only set stores the no-text marker (never marker-only text), and a mixed
//                  set's image-only page carries only its marker;
//   MUST PASS    — an older upload the layout accessor picks behind a newer split page is filled by
//                  that accessor's background trigger.
//   REVERT CHECK — with the writer in extractDocumentText removed, the MUST-PASS upload checks fail;
//                  without the hasText guard the scanned-set checks fail; without the accessor's
//                  trigger the older-row fill fails.
// Synthetic data only. No network, no model.
//   npx tsx backend/test/projectDocumentsLayoutText.test.ts
import "./_isolate"; // FIRST: temp cwd + temp DB
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PDFDocument, StandardFonts, degrees } from "pdf-lib";

process.env.SEED_TEST_INSTALLER = "false";
process.env.ANTHROPIC_API_KEY = "";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTOPILOT_TEST_SEAMS = "1";
process.env.CODE_RESEARCH = "off";
process.env.SKIP_CODE_RESEARCH = "1";
process.env.DOCUMENT_FETCH = "off";
process.env.AHJ_FORM_DOWNLOADS = "off";
process.env.PORTAL_AUTOMATION = "off";
process.env.PORTAL_AUTOSEED = "0";

let failures = 0;
const check = (name: string, ok: boolean, detail = ""): void => {
  if (!ok) { failures++; console.error(`  FAIL - ${name}${detail ? ` — ${detail}` : ""}`); }
  else console.log(`  ok   - ${name}`);
};

const { openDatabase } = await import("../src/db");
type Db = Awaited<ReturnType<typeof openDatabase>>;
const { createClient } = await import("../src/clients");
const { createProject, getProjectDetail, designDocumentTexts, designDocumentLayoutTexts, buildReviewerReportFor } = await import("../src/repository");
const PD = await import("../src/projectDocuments");
const { extractPdfText } = await import("../src/batchImport");
const { designNotesDigest, buildPortalPlanner, setAutoLearnSeamsForTests } = await import("../src/autoLearn");
const { plannerUserMessage } = await import("../src/llm");
const { visionQuestionFor } = await import("../src/reviewerVision");

let db: Db = await openDatabase();
const client = createClient(db, {
  companyName: "Layout Solar LLC", legalBusinessName: "Layout Solar LLC", ccbLicenseNumber: "240150",
  electricalLicenseNumber: "C1250", businessEmail: "ops@layout.test", businessPhone: "(503) 555-0150",
});
const newProject = (n: number) => createProject(db, {
  clientId: client.id, owner: `Layout Owner ${n}`, street: `${n} Example St`, zip: "00001", city: "Testville", state: "ZZ",
  ahj: "City of Testville", utility: "Example Power",
}).project.id;

// ---- fixtures ---------------------------------------------------------------------------------
const MODULE_ROWS: Array<[string, string]> = [
  ["OPEN-CIRCUIT VOLTAGE (VOC)", "45.37 VOLTS"],
  ["SHORT-CIRCUIT CURRENT (ISC)", "10.89 AMPS"],
  ["MAXIMUM POWER VOLTAGE (VMP)", "37.64 VOLTS"],
];
const CONDUCTOR_ROWS: Array<[string, string]> = [
  ["BRANCH CIRCUIT CONDUCTOR", "#10 AWG THWN-2 CU"],
  ["COMBINED OUTPUT CONDUCTOR", "#8 AWG THWN-2 CU"],
  ["EQUIPMENT GROUND", "#10 AWG BARE CU"],
];
const lineOf = (r: [string, string]) => r.join(" ");

/** A: a landscape sheet stored portrait with /Rotate 90 (displayed 792 x 612), the table written
 *  label column first, then value column. Displayed point (X right, Y down) → user space at /Rotate
 *  90 is (Y, X) — the mapping pageTextLayout.test uses. */
async function rotatedSheet(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.setRotation(degrees(90));
  const put = (text: string, X: number, Y: number) => page.drawText(text, { x: Y, y: X, size: 10, font, rotate: degrees(90) });
  put("PV MODULE ELECTRICAL CHARACTERISTICS", 60, 50);
  MODULE_ROWS.forEach(([label], r) => put(label, 60, 100 + r * 24));
  MODULE_ROWS.forEach(([, value], r) => put(value, 320, 100 + r * 24));
  return Buffer.from(await doc.save());
}
/** B: an unrotated portrait sheet in another font, the schedule written value column first. */
async function columnTableSheet(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Courier);
  const page = doc.addPage([612, 792]);
  const put = (text: string, x: number, yDown: number) => page.drawText(text, { x, y: 792 - yDown, size: 9, font });
  put("CONDUCTOR SCHEDULE", 50, 60);
  CONDUCTOR_ROWS.forEach(([, value], r) => put(value, 330, 110 + r * 20));
  CONDUCTOR_ROWS.forEach(([label], r) => put(label, 50, 110 + r * 20));
  return Buffer.from(await doc.save());
}
async function plainLetter(text: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([612, 792]).drawText(text, { x: 50, y: 700, size: 11, font });
  return Buffer.from(await doc.save());
}

type DocRow = { id: string; stored_path: string; extracted_text: string; layout_text: string; doc_type: string };
const rowOf = (id: string): DocRow => db.get<DocRow>("SELECT id, stored_path, extracted_text, layout_text, doc_type FROM project_documents WHERE id = ?", [id]) as DocRow;
/** Wait for the background extraction; returns the row as it stands when `done` holds or time runs out. */
async function waitFor(id: string, done: (r: DocRow) => boolean, ms = 20_000): Promise<DocRow> {
  const until = Date.now() + ms;
  for (;;) {
    const r = rowOf(id);
    if (done(r) || Date.now() > until) return r;
    await new Promise((res) => setTimeout(res, 50));
  }
}
const upload = async (projectId: string, docType: string, filename: string, buffer: Buffer): Promise<string> =>
  PD.saveProjectDocument(db, projectId, { docType, filename, contentType: "application/pdf", buffer, source: "upload" }).id;
const lines = (t: string) => t.split("\n").map((l) => l.trim());

// ---- MUST PASS: the extraction pass writes it ------------------------------------------------
// The writer itself (extractDocumentText, what an upload fires), on a row inserted and extracted in
// the same tick. A new project's background QC reads the plan-set text, and that read's lazy trigger
// would fill layout_text too — but not here: until extractDocumentText has written extracted_text its
// in-flight guard turns the lazy path away, and the moment it has, it starts the layout read itself.
// So when the awaited call returns, only the writer can have filled layout_text (the revert check).
// The upload path end to end is covered by the accessor checks below.
const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "layout-text-"));
for (const [label, docType, make, rows, n] of [
  ["A: /Rotate 90 landscape sheet (plan_set)", "plan_set", rotatedSheet, MODULE_ROWS, 11],
  ["B: unrotated column-written schedule (sld)", "sld", columnTableSheet, CONDUCTOR_ROWS, 12],
] as const) {
  const projectId = newProject(n);
  const stored = path.join(fixtureDir, `${docType}.pdf`);
  fs.writeFileSync(stored, await make());
  const id = `layout-${docType}`;
  db.run("INSERT INTO project_documents (id, project_id, doc_type, original_filename, stored_path, content_type, uploaded_at) VALUES (?, ?, ?, ?, ?, 'application/pdf', ?)",
    [id, projectId, docType, `${docType}.pdf`, stored, new Date().toISOString()]);
  await PD.extractDocumentText(db, id, stored);
  const row = rowOf(id);
  check(`${label}: layout_text is written by the extraction pass`, !!row.layout_text && row.layout_text !== "[no text layer]", JSON.stringify(row.layout_text));
  check(`${label}: layout_text is page-marked`, /^--- PAGE 1 ---\n/.test(row.layout_text), row.layout_text.slice(0, 60));
  const got = lines(row.layout_text);
  for (const r of rows) check(`${label}: "${lineOf(r)}" is one line in layout_text`, got.includes(lineOf(r)), row.layout_text);
  const before = (await extractPdfText(row.stored_path, 40)).slice(0, 150_000);
  check(`${label}: extracted_text is byte-identical to extractPdfText under the same caps`, row.extracted_text === before, `${JSON.stringify(row.extracted_text)} vs ${JSON.stringify(before)}`);
  check(`${label}: premise — extracted_text does NOT have a label next to its value`, rows.every((r) => !row.extracted_text.includes(lineOf(r))), row.extracted_text);
}

// ---- accessors --------------------------------------------------------------------------------
const pid = newProject(1);
const planId = await upload(pid, "plan_set", "plans.pdf", await rotatedSheet());
const sldId = await upload(pid, "sld", "sld.pdf", await columnTableSheet());
const letterId = await upload(pid, "utility_bill", "bill.pdf", await plainLetter("SYNTHETIC BILL PAGE FOR LAYOUT TEST"));
for (const id of [planId, sldId]) await waitFor(id, (r) => !!r.extracted_text && !!r.layout_text);
{
  const docs = designDocumentLayoutTexts(db, pid);
  const plan = docs.find((d) => d.docType === "plan_set");
  const sld = docs.find((d) => d.docType === "sld");
  check("designDocumentLayoutTexts: one entry per plan-set-family document, the same documents as designDocumentTexts",
    docs.map((d) => d.label).join("|") === designDocumentTexts(db, pid).map((d) => d.label).join("|") && docs.length === 2, JSON.stringify(docs.map((d) => d.label)));
  check("designDocumentLayoutTexts: the plan set's entry is its layout_text", !!plan && plan.documentId === planId && plan.text === rowOf(planId).layout_text);
  check("designDocumentLayoutTexts: the SLD's entry is its layout_text", !!sld && sld.documentId === sldId && lines(sld.text).includes(lineOf(CONDUCTOR_ROWS[0])));
  const merged = PD.planSetLayoutTextForProject(db, pid);
  check("planSetLayoutTextForProject: both plan-set-family documents, each row on one line",
    [...MODULE_ROWS, ...CONDUCTOR_ROWS].every((r) => lines(merged).includes(lineOf(r))), merged);
  check("planSetLayoutTextForProject: a document outside the plan-set family is not in it", !merged.includes("SYNTHETIC BILL PAGE"));
}

// Newest per doc type: a newer plan set replaces the older one in both accessors.
{
  const newerId = await upload(pid, "plan_set", "plans-rev1.pdf", await columnTableSheet());
  await waitFor(newerId, (r) => !!r.layout_text);
  const plan = designDocumentLayoutTexts(db, pid).find((d) => d.docType === "plan_set");
  check("newest per doc type: the newer plan set's text, not the older one's", !!plan && plan.documentId === newerId && !plan.text.includes(lineOf(MODULE_ROWS[0])), plan?.documentId);
  check("newest per doc type: planSetLayoutTextForProject drops the superseded plan set", !lines(PD.planSetLayoutTextForProject(db, pid)).includes(lineOf(MODULE_ROWS[0])));
}

// ---- MUST EXCLUDE: outside the plan-set family ------------------------------------------------
{
  const bill = await waitFor(letterId, (r) => !!r.extracted_text);
  await new Promise((res) => setTimeout(res, 300));
  check("MUST-EXCLUDE: a document outside the plan-set family gets no layout_text", rowOf(letterId).layout_text === "" && !!bill.extracted_text, JSON.stringify(rowOf(letterId)));
}

// ---- a row extracted before v95: fallback, then the lazy trigger fills it once ------------------
{
  const pid2 = newProject(2);
  const id = await upload(pid2, "plan_set", "plans.pdf", await rotatedSheet());
  const filled = await waitFor(id, (r) => !!r.extracted_text && !!r.layout_text);
  const extractedBefore = filled.extracted_text;
  db.run("UPDATE project_documents SET layout_text = '' WHERE id = ?", [id]);
  // Reads write nothing synchronously (the nextStep pin's write trap).
  const writes: string[] = [];
  const [run, exec] = [db.run, db.exec];
  db.run = ((sql: string) => { writes.push(sql.trim().slice(0, 60)); }) as typeof db.run;
  db.exec = ((sql: string) => { writes.push(sql.trim().slice(0, 60)); }) as typeof db.exec;
  let fallback = "";
  let perDoc = "";
  try {
    fallback = PD.planSetLayoutTextForProject(db, pid2);
    perDoc = designDocumentLayoutTexts(db, pid2)[0]?.text ?? "";
  } finally { db.run = run; db.exec = exec; }
  check("pre-v95 row: the accessors fall back to extracted_text", fallback === extractedBefore && perDoc === extractedBefore, fallback.slice(0, 80));
  check("pre-v95 row: reading writes nothing synchronously", writes.length === 0, writes.join(" | "));
  const after = await waitFor(id, (r) => !!r.layout_text);
  check("pre-v95 row: the lazy trigger fills layout_text once", lines(after.layout_text).includes(lineOf(MODULE_ROWS[0])), JSON.stringify(after.layout_text));
  check("pre-v95 row: the backfill leaves extracted_text untouched", after.extracted_text === extractedBefore);
  // planSetTextForProject (the existing trigger) fills it too, and still returns extracted_text.
  db.run("UPDATE project_documents SET layout_text = '' WHERE id = ?", [id]);
  check("planSetTextForProject still returns extracted_text", PD.planSetTextForProject(db, pid2) === extractedBefore);
  const again = await waitFor(id, (r) => !!r.layout_text);
  check("the existing lazy extraction trigger (planSetTextForProject) fills an empty layout_text", lines(again.layout_text).includes(lineOf(MODULE_ROWS[0])), JSON.stringify(again.layout_text));
}

// ---- MUST EXCLUDE: layout_text never reaches a prompt input -----------------------------------
{
  const pid3 = newProject(3);
  const id = await upload(pid3, "plan_set", "plans.pdf", await rotatedSheet());
  await waitFor(id, (r) => !!r.extracted_text && !!r.layout_text);
  const SENTINEL = "LAYOUTONLY-SENTINEL-Q7Z";
  // The sentinel line also carries a readable wire table (#351): the reviewer's wire-table reader must
  // READ the layout text (a pass record built from it) while no sentinel reaches the report.
  db.run("UPDATE project_documents SET layout_text = ? WHERE id = ?", [`--- PAGE 1 ---\n${SENTINEL} OPEN-CIRCUIT VOLTAGE (VOC) 45.37 VOLTS\nTAG CONDUCTOR GROUND OCPD\nTAG 1 (2) #10 AWG THWN-2 CU #10 AWG EGC 20A OCPD\nTAG 2 (2) #10 AWG THWN-2 CU #10 AWG EGC 20A OCPD`, id]);
  check("premise: the sentinel is what the layout accessor returns", designDocumentLayoutTexts(db, pid3)[0]?.text.includes(SENTINEL) === true);
  const detail = getProjectDetail(db, pid3);
  const has = (v: unknown) => JSON.stringify(v ?? "").includes(SENTINEL);
  check("MUST-EXCLUDE: not in the parser snapshot (with the plan-set text overlay)", !has(detail.project.parserSnapshot) && !!detail.project.parserSnapshot.planSetExtractedText);
  check("MUST-EXCLUDE: not in planSetTextForProject", !has(PD.planSetTextForProject(db, pid3)));
  check("MUST-EXCLUDE: not in designDocumentTexts", !has(designDocumentTexts(db, pid3)));
  check("MUST-EXCLUDE: not in the design digest", !has(designNotesDigest(detail.project, 100_000)));
  const report = buildReviewerReportFor(db, detail.project);
  check("premise (#351): the reviewer's wire-table reader read the layout text", report.findings.some((f) => f.id === "city.elec.wire-table-egc-undersized.pass"), JSON.stringify(report.findings.map((f) => f.id)));
  check("MUST-EXCLUDE: not in the reviewer report (what the reviewer's vision prompt is built from)", !has(report));
  check("MUST-EXCLUDE (#351): not in any vision question the reviewer would ask", !report.findings.some((f) => visionQuestionFor(f).includes(SENTINEL)));
  let sent: Record<string, unknown> | null = null;
  setAutoLearnSeamsForTests({
    llm: () => ({
      planPortalFields: async (input: Record<string, unknown>) => {
        sent = input;
        return { fills: [], navigateIndex: null, advanceIndex: null, finalSubmitIndex: null, atReview: false, confidence: "low", notes: "" };
      },
    }) as never,
  });
  const { planner, projectFields } = buildPortalPlanner(db, detail.project, { portalType: "ahj", scopeType: "ahj", permitType: "electrical" });
  await planner({ url: "https://permits.example.test/apply", pageTitle: "Apply", fields: [{ label: "Project Description", fieldType: "text" }] as never, bodyText: "Apply for a permit.", alreadyFilledLabels: [] } as never);
  check("premise: the planner was called", sent !== null);
  check("MUST-EXCLUDE: not in the planner's field map", !has(projectFields));
  check("MUST-EXCLUDE: not in what the planner sends the model", sent !== null && !has(sent) && !plannerUserMessage(sent as never).includes(SENTINEL));
}

// ---- MUST EXCLUDE: a scanned page is not text (Helm's review of #371, Medium 1) ------------------
// An image-only page yields its "--- PAGE n ---" marker and nothing else. A set of such pages must
// store the no-text marker, never marker-only text a reader would hand on as if it were the sheet.
async function imagePage(doc: PDFDocument): Promise<void> {
  const page = doc.addPage([612, 792]);
  page.drawRectangle({ x: 60, y: 60, width: 480, height: 660, borderWidth: 2 });
  page.drawRectangle({ x: 100, y: 400, width: 200, height: 120 });
}
async function imageOnlySet(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  await imagePage(doc); await imagePage(doc);
  return Buffer.from(await doc.save());
}
async function mixedSet(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText(lineOf(MODULE_ROWS[0]), { x: 60, y: 700, size: 10, font });
  await imagePage(doc);
  return Buffer.from(await doc.save());
}
async function extractInserted(docType: string, name: string, bytes: Buffer, n: number): Promise<{ projectId: string; row: DocRow }> {
  const projectId = newProject(n);
  const stored = path.join(fixtureDir, name);
  fs.writeFileSync(stored, bytes);
  const id = `layout-${name}`;
  db.run("INSERT INTO project_documents (id, project_id, doc_type, original_filename, stored_path, content_type, uploaded_at) VALUES (?, ?, ?, ?, ?, 'application/pdf', ?)",
    [id, projectId, docType, name, stored, new Date().toISOString()]);
  await PD.extractDocumentText(db, id, stored);
  return { projectId, row: rowOf(id) };
}
{
  const { projectId, row } = await extractInserted("plan_set", "scanned.pdf", await imageOnlySet(), 21);
  check("MUST-EXCLUDE: an image-only plan set stores the no-text marker, not page markers", row.layout_text === "[no text layer]", JSON.stringify(row.layout_text));
  check("MUST-EXCLUDE: readingOrderTextOfRow gives nothing for it", PD.readingOrderTextOfRow(row) === "", JSON.stringify(PD.readingOrderTextOfRow(row)));
  check("MUST-EXCLUDE: planSetLayoutTextForProject omits it", PD.planSetLayoutTextForProject(db, projectId) === "", JSON.stringify(PD.planSetLayoutTextForProject(db, projectId)));
  check("MUST-EXCLUDE: designDocumentLayoutTexts omits it", designDocumentLayoutTexts(db, projectId).length === 0);
}
{
  const { row } = await extractInserted("plan_set", "mixed.pdf", await mixedSet(), 22);
  const pages = row.layout_text.split(/^--- PAGE \d+ ---$/m).slice(1).map((p) => p.trim());
  check("mixed set: the text page is read", lines(row.layout_text).includes(lineOf(MODULE_ROWS[0])), JSON.stringify(row.layout_text));
  check("mixed set: the image-only page carries only its marker", /^--- PAGE 2 ---$/m.test(row.layout_text) && pages.length === 2 && pages[1] === "", JSON.stringify(row.layout_text));
}

// ---- an older row behind a newer split page is filled too (Helm's review of #371, Medium 2) -----
// designDocumentLayoutTexts skips a split page (and a text-less row), so it can pick an OLDER upload
// of a type than the newest row — which planSetTextForProject's trigger never visits. Reading it
// through the layout accessor starts the fill, in the background.
{
  const projectId = newProject(23);
  const stored = path.join(fixtureDir, "older-spec.pdf");
  fs.writeFileSync(stored, await rotatedSheet());
  const extracted = (await extractPdfText(stored, 40)).slice(0, 150_000);
  const older = "layout-older-spec";
  db.run("INSERT INTO project_documents (id, project_id, doc_type, original_filename, stored_path, content_type, source, uploaded_at, extracted_text, layout_text) VALUES (?, ?, 'module_spec', 'spec.pdf', ?, 'application/pdf', 'upload', '2026-01-01T00:00:00.000Z', ?, '')",
    [older, projectId, stored, extracted]);
  db.run("INSERT INTO project_documents (id, project_id, doc_type, original_filename, stored_path, content_type, source, uploaded_at, extracted_text, layout_text) VALUES (?, ?, 'module_spec', 'cut.pdf', ?, 'application/pdf', 'split', '2026-06-01T00:00:00.000Z', 'SPLIT PAGE TEXT', '--- PAGE 1 ---\nSPLIT PAGE TEXT')",
    ["layout-newer-split", projectId, stored]);
  const writes: string[] = [];
  const [run, exec] = [db.run, db.exec];
  db.run = ((sql: string) => { writes.push(sql.trim().slice(0, 60)); }) as typeof db.run;
  db.exec = ((sql: string) => { writes.push(sql.trim().slice(0, 60)); }) as typeof db.exec;
  let picked: ReturnType<typeof designDocumentLayoutTexts> = [];
  try { picked = designDocumentLayoutTexts(db, projectId); } finally { db.run = run; db.exec = exec; }
  check("premise: the layout accessor picks the older upload, not the newer split page", picked.length === 1 && picked[0].documentId === older, JSON.stringify(picked.map((p) => p.documentId)));
  check("older row: read through the accessor, it falls back to extracted_text and writes nothing synchronously", picked[0]?.text === extracted && writes.length === 0, writes.join(" | "));
  const after = await waitFor(older, (r) => !!r.layout_text, 8_000);
  check("older row: the accessor's background fill writes its layout_text", lines(after.layout_text).includes(lineOf(MODULE_ROWS[0])), JSON.stringify(after.layout_text));
  check("older row: extracted_text is unchanged", after.extracted_text === extracted);
}

// ---- migration v95 replays --------------------------------------------------------------------
{
  const cols = () => db.query<{ name: string }>("PRAGMA table_info(project_documents)").map((c) => c.name);
  check("v95: project_documents has layout_text", cols().includes("layout_text"));
  db.exec("ALTER TABLE project_documents DROP COLUMN layout_text");
  db.run("DELETE FROM schema_meta WHERE version >= 95");
  check("replay fixture: the column is gone", !cols().includes("layout_text"));
  db = await openDatabase();
  check("v95 replay: the column comes back", cols().includes("layout_text"));
  check("v95 replay: stamped once", (db.get<{ n: number }>("SELECT COUNT(*) AS n FROM schema_meta WHERE version = 95")?.n ?? 0) === 1);
  check("v95 replay: existing rows default to '' (filled lazily)", (db.get<{ n: number }>("SELECT COUNT(*) AS n FROM project_documents WHERE layout_text <> ''")?.n ?? -1) === 0);
}

if (failures) {
  console.error(`projectDocumentsLayoutText: ${failures} FAILED`);
  process.exit(1);
}
console.log("projectDocumentsLayoutText: all checks passed");
process.exit(0);
