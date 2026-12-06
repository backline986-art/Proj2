// #513 — FORMS KEELIX FILLS ITSELF ARE A STAGING STEP, NOT "MISSING DOCUMENTS" ON THE PLAN REVIEW.
//
// A strictness run (first-time-approved plan sets, plan set only) found the state prescriptive
// checklist and the building / electrical applications raised as QC errors ("not attached — staging
// will refuse without it") although Keelix acquires and fills them at staging. Two shapes:
//   - a form with a free, known source (the Oregon BCD 5952, an AHJ's curated seed) read as owed only
//     because THIS server's download switch was off — a property of the process, not of the plan set;
//   - an application the AHJ takes only as portal answers, said as "not attached".
// Owner ruling 2026-12-02: never hold a job for something an agency would not hold it for. Must-pass:
// an application the portal run enters, and a form Stage can fetch now (downloads on), are pass rows.
// Must-exclude (Helm review on PR #534): with form downloads switched OFF on the server Stage cannot
// fetch the form and staging will stop on it, so QC still says it on the day the plan set lands (turn
// downloads on or attach it); a form Stage cannot produce (the permit path unknown, no blank anywhere)
// still asks a person and names the input; a file the client supplies still shows as missing; the
// submit gate's own hold is unchanged.
// #580 (Helm triage 2026-12-05) SUPERSEDES the "error row" half of that, deliberately: such a form is
// said as a WARNING row, a to-do on the approval sheet, never severity error (a plan-review hold); it
// still names the switch, the source, the blank or the permit path. Approve & auto-submit refuses while
// it is open (keelixFormTodos.test.ts); the client's own file is still an error row.
//
//   npx tsx backend/test/stagingFilledFormsNotMissing.test.ts
import "./_isolate"; // FIRST: temp cwd so filled/ docs/ never land in the repo's backend/data
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "staging-filled-forms-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.BACKUP_DIR = path.join(tmpDir, "backups");
process.env.PROJECT_DOCS_DIR = path.join(tmpDir, "docs");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.PORTAL_AUTOSEED = "0";
process.env.MOCK_PORTAL = "1";
process.env.SKIP_CODE_RESEARCH = "1";
delete process.env.SMTP_HOST;
delete process.env.CLIENT_NOTIFICATIONS;
delete process.env.ANTHROPIC_API_KEY; // no paid research: only free sources may count
delete process.env.AHJ_FORM_RESEARCH;
delete process.env.AHJ_FORM_DOWNLOADS;
delete process.env.DOCUMENT_FETCH;

const { openDatabase } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { saveProjectDocument } = await import("../src/projectDocuments");
const repo = await import("../src/repository");
const { runQcForProject } = await import("../src/qc");
const rd = await import("../src/requiredDocuments");
const { resolvePermitPath } = await import("../src/permitPath");

const db = await openDatabase();
let failures = 0;
let passes = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); passes++; console.log(`  ok   - ${label}`); } catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const client = createClient(db, {
  companyName: "Sample Rooftop Solar LLC", legalBusinessName: "Sample Rooftop Solar LLC", ccbLicenseNumber: "240135",
  electricalLicenseNumber: "C1234", businessEmail: "ops@samplerooftop.test", businessPhone: "(503) 555-0142",
});
// Made-up job data. Enough design facts that the structural screen resolves the prescriptive path.
const DESIGN: Record<string, string> = {
  street: "742 Example Lane", zip: "97000", utility: "PGE", account: "1234567890", meter: "987654321",
  dcKw: "8.6", acKw: "6.5", exportKw: "6.5", moduleMake: "Qcells", moduleModel: "Q.TRON BLK M-G2.C1+/AC", moduleWattage: "430",
  moduleQty: "20", invModel: "IQ8M", invQty: "20", invOutputW: "325", interco: "Load-side breaker", busRating: "200",
  mainBreaker: "200", pvBreaker: "40", roofRafterSpacing: "24", roofRafterSpan: "10", snow: "25", deadLoad: "3.2", wind: "B",
  roofPlanNotesText: "Roof framing: 2x6 rafters at 24 inches on center, 10 ft clear span. Racking attachment detail.",
};
let seq = 0;
async function planSetOnlyJob(ahj: string, design: boolean): Promise<string> {
  const d = repo.createProject(db, {
    clientId: client.id, owner: `Sample Owner ${++seq}`, city: ahj, state: "OR", ahj,
    ...(design ? DESIGN : { street: "742 Example Lane", zip: "97000", utility: "PGE" }),
  } as never);
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([792, 612]).drawText("PV-1 SITE PLAN  PV-2 ROOF PLAN  PV-3 SINGLE LINE DIAGRAM", { x: 30, y: 580, size: 9, font });
  saveProjectDocument(db, d.project.id, { docType: "plan_set", filename: "plan_set.pdf", contentType: "application/pdf", buffer: Buffer.from(await doc.save()), source: "upload" });
  for (let i = 0; i < 100; i++) {
    const row = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM project_documents WHERE project_id = ? AND COALESCE(extracted_text, '') != ''", [d.project.id]);
    if (Number(row?.n) > 0) break;
    await new Promise((res) => setTimeout(res, 50));
  }
  return d.project.id;
}
type QcRow = { qc_status: string; severity: string; rule_id: string; message: string };
function qcDocRows(pid: string): QcRow[] {
  runQcForProject(db, pid);
  return db.query<QcRow>("SELECT qc_status, severity, rule_id, message FROM qc_results WHERE project_id = ? AND rule_id LIKE 'docs.%'", [pid]);
}
const rowOf = (rows: QcRow[], ruleId: string): QcRow => {
  const r = rows.filter((x) => x.rule_id === ruleId);
  assert.equal(r.length, 1, `exactly one ${ruleId} row: ${JSON.stringify(rows.map((x) => x.rule_id))}`);
  return r[0];
};
const gateOf = (pid: string) => {
  const p = repo.getProjectDetail(db, pid).project;
  return { p, g: rd.owedMissingDocuments(db, p, rd.documentInventory(db, p)) };
};

// A city that uses the Oregon state checklist and no shipped profile (made-up name).
const CITY = "Brookfield";

console.log("MUST-EXCLUDE — downloads switched off: a form with a known free source is still a row someone acts on (#580: a to-do, never an error)");
process.env.DOCUMENT_FETCH = "off";
const pidChecklist = await planSetOnlyJob(CITY, true);
await check("the job resolved the PRESCRIPTIVE path (the checklist is that path's form)", () => {
  assert.equal(resolvePermitPath(repo.getProjectDetail(db, pidChecklist).project).path, "prescriptive");
});
await check("plan set only, downloads off: the state checklist is a warning row (#580: an approval-sheet to-do) naming the switch and its source", () => {
  const r = rowOf(qcDocRows(pidChecklist), "docs.solar_checklist");
  assert.equal(r.qc_status, "warning", r.message);
  assert.equal(r.severity, "warning");
  assert.match(r.message, /a to-do on the approval sheet, not a plan-review hold/);
  assert.match(r.message, /form downloads are switched off on this server/);
  assert.match(r.message, /Turn form downloads on for this server .* or attach the filled form/);
  assert.match(r.message, /oregon\.gov\/bcd\/Formslibrary\/5952\.pdf/);
  assert.match(r.message, /Stage stops and names it if it still cannot produce it/);
  assert.doesNotMatch(r.message, /filled at staging/);
});
await check("downloads off: the checklist still counts as owed (no 'every document is attached' pass row)", () => {
  const rows = qcDocRows(pidChecklist);
  assert.equal(rows.filter((x) => x.rule_id === "docs.complete" && x.qc_status === "pass").length, 0, JSON.stringify(rows));
});
// #510 S1 (supersedes this file's earlier "the gate still holds it" check, deliberately): a form
// Keelix fills is a staff to-do, never owed by the operator and never a gate hold — the design's
// docs.keelix-filled-form row. Stage stays the hard line (its post-fill count refuses without it).
await check("#510 S1 MUST-EXCLUDE: downloads off, the Keelix-filled checklist is a to-do (keelixForms, hold = downloads_off), never owed", () => {
  const { g } = gateOf(pidChecklist);
  assert.equal(g.owed.some((d) => d.docType === "solar_checklist"), false, "a form Keelix fills is still owed by the operator");
  const row = g.keelixForms.find((d) => d.docType === "solar_checklist");
  assert.ok(row, "the checklist is not on the to-do bucket");
  assert.equal(g.formHolds.get(row!)?.kind, "downloads_off");
});
await check("#510 S1 MUST-EXCLUDE: the submit gate never holds a filing on the Keelix-filled checklist (a to-do line instead)", () => {
  const gate = repo.getSubmitGateReport(db, pidChecklist);
  const inv = gate.checks.find((c) => c.id === "document-inventory")!;
  assert.ok(inv, "no document-inventory check");
  assert.equal((inv.holds ?? []).some((h) => /checklist/i.test(h.label)), false, JSON.stringify(inv.holds));
  assert.ok(inv.evidence.some((e) => /^To-do: Keelix fills .*checklist/i.test(e)), JSON.stringify(inv.evidence));
  assert.equal(inv.evidence.some((e) => /^MISSING \(required\): .*checklist/i.test(e)), false, "the checklist is still said as MISSING");
});
await check("downloads on (the default): the checklist is still 'Stage downloads and fills it'", () => {
  delete process.env.DOCUMENT_FETCH;
  const r = rowOf(qcDocRows(pidChecklist), "docs.solar_checklist");
  assert.equal(r.qc_status, "pass");
  assert.match(r.message, /Stage downloads and fills it/);
  process.env.DOCUMENT_FETCH = "off";
});

console.log("MUST-PASS — an application the AHJ takes only as portal answers is entered at staging, never 'not attached'");
const pidPortal = await planSetOnlyJob(CITY, false);
await check("building and electrical applications: pass rows, nothing to attach", () => {
  const rows = qcDocRows(pidPortal);
  for (const id of ["docs.building_application", "docs.electrical_application"]) {
    const r = rowOf(rows, id);
    assert.equal(r.qc_status, "pass", `${id}: ${r.message}`);
    assert.match(r.message, /nothing to attach; the staged portal run enters its answers/);
    assert.doesNotMatch(r.message, /not attached/);
  }
});

console.log("MUST-EXCLUDE — an AHJ's own curated application with downloads off (Coos Bay electrical seed)");
const pidCoos = await planSetOnlyJob("Coos Bay", true);
await check("electrical application: a warning row (#580: an approval-sheet to-do) naming the switch and its source", () => {
  const r = rowOf(qcDocRows(pidCoos), "docs.electrical_application");
  assert.equal(r.qc_status, "warning", r.message);
  assert.equal(r.severity, "warning");
  assert.match(r.message, /switched off on this server \(Stage downloads it from https:\/\/.*Turn form downloads on for this server/);
});
await check("downloads on: the same electrical application is a pass row, not an error", () => {
  delete process.env.DOCUMENT_FETCH;
  try {
    const r = rowOf(qcDocRows(pidCoos), "docs.electrical_application");
    assert.equal(r.qc_status, "pass", r.message);
  } finally { process.env.DOCUMENT_FETCH = "off"; }
});

console.log("MUST-EXCLUDE — a form Stage cannot produce still asks a person, naming the input");
await check("Coos Bay, no free building-application source and no research: a warning (#580: a to-do) naming the missing blank and how to get it", () => {
  const r = rowOf(qcDocRows(pidCoos), "docs.building_application");
  assert.equal(r.qc_status, "warning");
  assert.equal(r.severity, "warning");
  assert.match(r.message, /cannot yet\. Missing: a fillable blank/);
  assert.match(r.message, /Find the official form \(App Docs → Find missing official forms\) or upload the blank\./);
});
const pidUnknown = await planSetOnlyJob("Coos Bay", false);
await check("the permit path unknown (needed to pick the forms): the electrical application still asks, naming the permit path", () => {
  assert.equal(resolvePermitPath(repo.getProjectDetail(db, pidUnknown).project).path, "unknown");
  const r = rowOf(qcDocRows(pidUnknown), "docs.electrical_application");
  assert.equal(r.qc_status, "warning");
  assert.equal(r.severity, "warning");
  assert.match(r.message, /Missing: the permit path/);
  assert.match(r.message, /Set the permit path \(Manual entry → Permit path\)/);
  const { g } = gateOf(pidUnknown);
  // #510 S1: a to-do (keelixForms), not owed; the hold still names the input.
  assert.equal(g.formHolds.get(g.keelixForms.find((d) => d.docType === "electrical_application")!)?.kind, "path_unknown");
});
await check("a file the client supplies (structural detail) still shows as missing, unchanged", () => {
  const r = rowOf(qcDocRows(pidChecklist), "docs.structural");
  assert.equal(r.qc_status, "warning");
  assert.equal(r.severity, "error");
  assert.match(r.message, /is not attached for Brookfield.*Staging will refuse without it\./);
  assert.doesNotMatch(r.message, /Keelix fills/);
  const { g } = gateOf(pidChecklist);
  assert.equal(g.formHolds.has(g.owed.find((d) => d.docType === "structural")!), false);
});

delete process.env.DOCUMENT_FETCH;
console.log(`\n${failures ? "FAIL" : "PASS"} stagingFilledFormsNotMissing: ${passes}/${passes + failures} checks passed`);
db.close?.();
process.exit(failures ? 1 : 0);
