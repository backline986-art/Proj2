// RULE 2 AT THE RUN-TRIAGE AGENT'S get_project_summary TOOL (#622 part B).
//
// The triage agent's summary carries a design-notes digest from the parser narratives. Part B scrubs it
// with every value the project holds, its stored texts included (projectSecretValuesById), and leaves
// it out when those cannot be read. Nothing tested that (the prover's weak-test finding). This drives
// the tool's own function (runTriage.triageProjectSummary, what the handler returns) on a project made
// through the real write path. Invented numbers only.
// Run: tsx backend/test/runTriageSummarySecrets.test.ts
import "./_isolate";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "run-triage-summary-test-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
process.env.CLIENT_NOTIFICATIONS = "off";
delete process.env.ANTHROPIC_API_KEY;

let failures = 0;
const run = (label: string, ok: boolean, detail = "") => {
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label} ${detail}`); }
};

async function main() {
  const { openDatabase } = await import("../src/db");
  const { createProject } = await import("../src/repository");
  const { saveProjectDocument } = await import("../src/projectDocuments");
  const { triageProjectSummary } = await import("../src/runTriage");
  const { getProjectDetail } = await import("../src/repository");
  const db = await openDatabase();

  const ID = "58812340077";
  const p = createProject(db, {
    owner: "Triage Owner", street: "12345 SW Example St", city: "Anytown", state: "OR", zip: "97401",
    ahj: "Triage City", utility: "Triage Power", dcKw: "7.6", meter: "", account: "",
    sitePlanNotesText: `AC DISCONNECT WITHIN 10 FT OF SERVICE ${ID} ON THE SOUTH WALL. MAIN PANEL 200A BUS 225A.`,
    electricalCalcText: `AC DISCONNECT FED FROM SERVICE ${ID}; BACKUP NONE.`,
  } as never).project;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([1224, 792]).drawText(`PV-1 SITE PLAN  (E) UTILITY METER # ${ID} ON SOUTH WALL  ARRAY ON SOUTH ROOF`, { x: 40, y: 740, size: 12, font });
  saveProjectDocument(db, p.id, { docType: "plan_set", filename: "triage.pdf", contentType: "application/pdf", buffer: Buffer.from(await doc.save()), source: "upload" });
  for (let i = 0; i < 100; i++) {
    const row = db.get<{ extracted_text: string }>("SELECT extracted_text FROM project_documents WHERE project_id = ?", [p.id]);
    if (row?.extracted_text) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  const summary = triageProjectSummary(db, p.id);
  const notes = String(summary.designNotes ?? "");
  run("the digest still reads the narrative (MUST-PASS: disconnect, panel)", /AC DISCONNECT/i.test(notes), JSON.stringify(notes));
  run("the id labelled only in the stored plan text is not in the summary", !JSON.stringify(summary).includes(ID), JSON.stringify(notes));
  run("MUST-NOT-MASK: the address and ratings stay", /12345 SW Example St/.test(String(summary.address ?? "")) && /200A/.test(notes), JSON.stringify(summary).slice(0, 300));

  // The project's stored texts cannot be read (a table that fails): the digest is left out, the rest stays.
  // The tool holds the record it read when the run began (triageLearnRun), as here.
  const record = getProjectDetail(db, p.id).project;
  db.run("ALTER TABLE corrections RENAME TO corrections_unreadable_for_test");
  try {
    const blind = triageProjectSummary(db, p.id, record);
    run("stored texts unreadable → the design digest is left out (fails closed)", blind.designNotes === "", JSON.stringify(blind.designNotes));
    run("…the rest of the summary still goes", blind.homeowner === "Triage Owner" && blind.ahj === "Triage City", JSON.stringify(blind).slice(0, 200));
  } finally {
    db.run("ALTER TABLE corrections_unreadable_for_test RENAME TO corrections");
  }

  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* the db handle may still hold it on Windows */ }
  console.log(failures ? `\n${failures} FAILED` : "\nrunTriageSummarySecrets: all passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
