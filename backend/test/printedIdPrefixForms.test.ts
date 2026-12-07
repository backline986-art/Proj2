// A SHORT LEAD OF A GROUPED ID IS NOT A KNOWN VALUE (#622 part B, the prover's adv\collide).
//
// Part B adopts every id the project's text prints under a label as a known value, plus each shorter
// run of its groups with 5+ digits. "UTILITY METER #44 512 340" then adopted "44 512", and a value is
// painted wherever its digits run: a valuation $44,512, a permit BLD-44512, a parcel 44512-0001, an
// output "44 512 W" or a zip 44512 the job does not state were masked on every model door. A shorter
// run is now adopted only at 7+ digits; the whole id still at 5+. Invented numbers only.
// Run: tsx backend/test/printedIdPrefixForms.test.ts
import "./_isolate";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "printed-id-prefix-test-"));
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
  const { printedSecretValues, projectSecretValuesById } = await import("../src/projectSecrets");
  const { redactSecretValues } = await import("../../shared/src/portalSafety");
  const { openDatabase } = await import("../src/db");
  const { createProject } = await import("../src/repository");
  const { saveProjectDocument } = await import("../src/projectDocuments");
  const values = (t: string) => printedSecretValues([t]).map((s) => s.value);

  const grouped = values("SLD: (E) UTILITY METER #44 512 340 BI-DIRECTIONAL");
  run("the whole grouped id is a known value", grouped.includes("44 512 340"), JSON.stringify(grouped.map((v) => v.replace(/\d/g, "N"))));
  run("its 5-digit lead is not", !grouped.includes("44 512"), JSON.stringify(grouped.map((v) => v.replace(/\d/g, "N"))));
  for (const t of ["PROJECT VALUATION $44,512", "VALUATION: 44512.00", "INVERTER OUTPUT 44 512 W", "PERMIT BLD-44512", "PARCEL 44512-0001", "ZIP 44512"]) {
    run(`MUST-NOT-MASK with the adopted values: "${t.replace(/\d/g, "N")}"`, redactSecretValues(t, grouped) === t);
  }
  run("the id itself is still masked where it is printed again", redactSecretValues("METER 44-512-340 ON SOUTH WALL", grouped) !== "METER 44-512-340 ON SOUTH WALL");

  const trailing = values("UTILITY METER #55512340099 4 PANELS ON SOUTH ROOF");
  run("a 7+ digit lead stays a known value (the id before a stray trailing group)", trailing.includes("55512340099"), JSON.stringify(trailing.map((v) => v.replace(/\d/g, "N"))));
  run("…so the id printed alone elsewhere is masked", redactSecretValues("REPLACE METER 55512340099", trailing) !== "REPLACE METER 55512340099");
  const short = values("METER #12345");
  run("a whole 5-digit id is still adopted (it is what the label prints)", short.includes("12345"), JSON.stringify(short));

  // Through the real write path: the project's known values, read from its stored plan text.
  const db = await openDatabase();
  const p = createProject(db, { owner: "Prefix Owner", street: "1 Prefix Way", city: "Anytown", state: "OR", zip: "97401", ahj: "Prefix City", utility: "Prefix Power", dcKw: "7.6" } as never).project;
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([1224, 792]);
  page.drawText("PV-3 ONE-LINE DIAGRAM  (E) UTILITY METER #44 512 340 BI-DIRECTIONAL  MAIN BREAKER 200A", { x: 40, y: 740, size: 12, font });
  page.drawText("PROJECT VALUATION $44,512  PERMIT BLD-44512", { x: 40, y: 700, size: 12, font });
  saveProjectDocument(db, p.id, { docType: "plan_set", filename: "prefix.pdf", contentType: "application/pdf", buffer: Buffer.from(await doc.save()), source: "upload" });
  for (let i = 0; i < 100; i++) {
    const row = db.get<{ extracted_text: string }>("SELECT extracted_text FROM project_documents WHERE project_id = ?", [p.id]);
    if (row?.extracted_text) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const known = projectSecretValuesById(db, p.id) ?? [];
  run("setup: the stored plan text makes the meter a known value", known.some((v) => v.replace(/\D/g, "") === "44512340"), String(known.length));
  run("the project's known values hold no 5-digit lead of it", !known.some((v) => v.replace(/\D/g, "") === "44512"));
  run("MUST-NOT-MASK: the valuation and permit on the same job survive the project's values", redactSecretValues("PROJECT VALUATION $44,512  PERMIT BLD-44512", known) === "PROJECT VALUATION $44,512  PERMIT BLD-44512");

  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* the db handle may still hold it on Windows */ }
  console.log(failures ? `\n${failures} FAILED` : "\nprintedIdPrefixForms: all passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
