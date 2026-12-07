// #581: UNATTENDED INTAKE LEFT splitPagesText EMPTY, SO TWO PACKAGE CHECKS WARNED ON EVERY SUCH JOB.
//
// The fire-pathway screen and "{utility}'s application may be missing" read the parser page's
// split-page map (splitPagesText), which only frontend/parser.html writes. A job that arrives by
// client-portal upload, email intake or bulk drop is created without it, with the plan set stored
// as a document. Every one of those jobs was told its pathway evidence and its application's sheets
// may be missing while the plan set on file showed them ("flagged for missing docs").
//
// The fix reads what the job's own stored documents show, whatever path brought them in: the
// plan set's extracted text, and the sheet kinds the backend splitter's classifier finds in it.
//
//   MUST PASS    — a job with no split map whose stored plan set shows the pathway and the
//                  application's sheets raises neither warning.
//   MUST EXCLUDE — the same job with no site plan and no pathway wording on the plan still gets the
//                  fire warning; without the sheets, still gets the application warning. Plan prose
//                  that merely says "fire-rated" is not pathway evidence.
//   OWNER RULING (2026-12-04, "Plans show pathways tho, we can trust them on what is shown"): a site
//                  plan on file counts as showing the pathways.
//   KILL-CHECK   — with the document evidence withheld, the passing job warns again (the old bug).
//
//   npx tsx backend/test/unattendedPackageEvidence.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "unattended-pkg-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.PROJECT_DOCS_DIR = path.join(tmpDir, "docs");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
for (const k of ["CLIENT_NOTIFICATIONS", "BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "AHJ_FORM_RESEARCH", "FEE_RESEARCH", "PORTAL_URL_RESEARCH", "RUN_TRIAGE", "UTILITY_FILING_LOOKUP"]) process.env[k] = "off";
delete process.env.ANTHROPIC_API_KEY;

const { openDatabase } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { createProject } = await import("../src/repository");
const { runQcForProject } = await import("../src/qc");
const { evaluateBaselineRules, planTextShowsFirePathway, sheetsOnFileText } = await import("../src/baselineRules");

const db = await openDatabase();

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

// One line per page, as batchImport.extractPdfText stores it. Synthetic sheets.
const PAGE = {
  cover: "COVER SHEET SHEET INDEX PV-0 COVER PV-1.0 SITE PLAN E-1.1 SINGLE LINE DIAGRAM DS-1 PV MODULE SPEC DS-2 INVERTER SPECIFICATIONS GENERAL NOTES ALL WORK PER NEC 2023",
  sitePlanWithPathway: "SITE PLAN SHEET NUMBER PV-1.0 ROOF 1 ARRAY 36\" FIRE PATHWAY RIDGE SETBACK 18\" MAIN SERVICE PANEL",
  sitePlanBare: "SITE PLAN SHEET NUMBER PV-1.0 ROOF 1 ARRAY MAIN SERVICE PANEL FIRE-RATED CONDUIT",
  sld: "SINGLE LINE DIAGRAM SHEET NUMBER E-1.1 (N) AC DISCONNECT 60A NON-FUSED UTILITY METER MAIN BREAKER 200A",
  moduleSpec: "PV MODULE SPEC SHEET NUMBER DS-1 400W MONOCRYSTALLINE",
  inverterSpec: "INVERTER SPECIFICATIONS SHEET NUMBER DS-2 UL 1741 SB LISTED MICROINVERTER",
};

const client = createClient(db, { companyName: "Unattended Intake Solar", ccbLicenseNumber: "959596" });
let n = 0;
// The fields an unattended intake writes: NO splitPagesText, no utilityDownloadChecklistText.
// A utility with no researched list gets the strict default (SLD, site plan, module + inverter spec…),
// the widest set of sheet items QC asks; a researched one (UL 1741 SB below) reads the same evidence.
const UNRESEARCHED = "Example Rural Electric Cooperative";
const mk = (utility = UNRESEARCHED) => createProject(db, {
  clientId: client.id, owner: `Intake Owner ${++n}`, street: `${n} Intake St`, city: "Coos Bay",
  state: "OR", ahj: "City of Coos Bay", utility, dcKw: "8", acKw: "6.4",
}).project;

const attachPlanSet = (pid: string, pages: string[]) => {
  const file = path.join(tmpDir, `${pid}-plan_set.pdf`);
  fs.writeFileSync(file, "%PDF-1.4 test fixture");
  db.run(
    `INSERT INTO project_documents (id, project_id, doc_type, original_filename, stored_path, source, uploaded_at, extracted_text)
     VALUES (?, ?, 'plan_set', 'plan_set.pdf', ?, 'upload', ?, ?)`,
    [`${pid}-plan_set`, pid, file, new Date().toISOString(), pages.join("\n")],
  );
};

type QcRow = { rule_id: string; rule_name: string; qc_status: string; message: string };
const qcRows = (pid: string): QcRow[] => {
  runQcForProject(db, pid);
  return db.query<QcRow>("SELECT rule_id, rule_name, qc_status, message FROM qc_results WHERE project_id = ?", [pid]);
};
const fireWarning = (rows: QcRow[]) => rows.find((r) => /firefighter pathways/i.test(r.rule_name) && r.qc_status !== "pass");
const appMissing = (rows: QcRow[]) => rows.filter((r) => /may be missing/i.test(r.message) && r.qc_status !== "pass").map((r) => r.message).join(" ");

// Baseline: the screens this fixture relies on are live for it (else the MUST-PASS proves nothing).
const bare = mk();
const bareRows = qcRows(bare.id);
check("FIXTURE: a job with no documents at all gets both warnings (the screens are live here)", () => {
  assert.ok(fireWarning(bareRows), `no fire-pathway warning on an empty job: ${JSON.stringify(bareRows.map((r) => r.rule_name))}`);
  assert.match(appMissing(bareRows), /SLD|one-line|inverter spec/i, `no application warning on an empty job: ${appMissing(bareRows)}`);
});

check("MUST PASS: no split map, stored plan set shows the pathway and the sheets → neither warning", () => {
  const p = mk();
  attachPlanSet(p.id, [PAGE.cover, PAGE.sitePlanWithPathway, PAGE.sld, PAGE.moduleSpec, PAGE.inverterSpec]);
  const rows = qcRows(p.id);
  assert.equal(fireWarning(rows), undefined, `fire pathway still warned: ${fireWarning(rows)?.message}`);
  assert.doesNotMatch(appMissing(rows), /SLD|site\/plot plan|module spec|inverter spec/i,
    `the application still reads sheets on file as missing: ${appMissing(rows)}`);
});

check("OWNER RULING: a site plan on file counts as showing the pathways (no pathway wording needed)", () => {
  const p = mk();
  attachPlanSet(p.id, [PAGE.cover, PAGE.sitePlanBare, PAGE.sld, PAGE.moduleSpec, PAGE.inverterSpec]);
  assert.equal(fireWarning(qcRows(p.id)), undefined, "the site plan on file was not trusted for the pathways");
});

check("MUST EXCLUDE: same job, no site plan and no pathway wording (prose says 'fire-rated') → fire warning stays", () => {
  const p = mk();
  attachPlanSet(p.id, [PAGE.sld + " FIRE-RATED CONDUIT", PAGE.moduleSpec, PAGE.inverterSpec]);
  assert.ok(fireWarning(qcRows(p.id)), "a plan set with no site plan and no pathway passed the pathway screen");
});

check("MUST EXCLUDE: same job, plan set without the SLD and spec sheets → application warning names them", () => {
  const p = mk();
  attachPlanSet(p.id, [PAGE.sitePlanWithPathway]);
  const rows = qcRows(p.id);
  assert.equal(fireWarning(rows), undefined);
  const missing = appMissing(rows);
  assert.match(missing, /SLD|one-line|3-line/i, `missing SLD not reported: ${missing}`);
  assert.match(missing, /inverter spec/i, `missing inverter spec not reported: ${missing}`);
});

check("MUST EXCLUDE: the cover's sheet index alone does not count as the sheets it lists", () => {
  const p = mk();
  attachPlanSet(p.id, [PAGE.cover, PAGE.sitePlanWithPathway]);
  assert.match(appMissing(qcRows(p.id)), /inverter spec/i);
});

check("MUST PASS / EXCLUDE: a researched utility's UL 1741 SB item reads the stored inverter spec", () => {
  const sb = (rows: QcRow[]) => rows.find((r) => /UL 1741 SB/i.test(r.message) && r.qc_status !== "pass");
  const withSpec = mk("Pacific Power");
  attachPlanSet(withSpec.id, [PAGE.sitePlanWithPathway, PAGE.sld, PAGE.moduleSpec, PAGE.inverterSpec]);
  assert.equal(sb(qcRows(withSpec.id)), undefined, "the stored inverter spec says UL 1741 SB, still warned");
  const withoutSpec = mk("Pacific Power");
  attachPlanSet(withoutSpec.id, [PAGE.sitePlanWithPathway, PAGE.sld]);
  assert.ok(sb(qcRows(withoutSpec.id)), "no UL 1741 SB anywhere on file, yet no warning");
});

// KILL-CHECKS at the rule: the same evidence withheld, the old warnings come back; a parser-path job
// (split map present) is unchanged.
const payload = { state: "OR", ahj: "City of Coos Bay", utility: UNRESEARCHED, dcKw: "8", acKw: "6.4" } as Record<string, unknown>;
const planSetText = [PAGE.sitePlanWithPathway, PAGE.sld, PAGE.moduleSpec, PAGE.inverterSpec].join("\n");
const sheetsOnFile = ["plan_set", "site_plan", "sld", "module_spec", "inverter_spec"];
const rule = (docs?: { planSetText?: string; sheetsOnFile?: string[] }) =>
  evaluateBaselineRules(payload as never, undefined, undefined, { reportUnresearched: true }, {}, docs);
const fireOf = (rs: ReturnType<typeof rule>) => rs.find((r) => /firefighter pathways/i.test(r.ruleName));
const appOf = (rs: ReturnType<typeof rule>) => rs.filter((r) => /may be missing/i.test(r.message)).map((r) => r.message).join(" ");

check("KILL-CHECK: evidence withheld → both warnings return; given → both clear", () => {
  const without = rule();
  assert.ok(fireOf(without), "the fire screen is not live for this payload, the check below proves nothing");
  assert.match(appOf(without), /SLD|site\/plot plan|module spec|inverter spec/i);
  const withDocs = rule({ planSetText, sheetsOnFile });
  assert.equal(fireOf(withDocs), undefined);
  assert.doesNotMatch(appOf(withDocs), /SLD|site\/plot plan|module spec|inverter spec/i, appOf(withDocs));
});

check("KILL-CHECK: sheets on file without a site plan or pathway text → fire still warns", () => {
  assert.ok(fireOf(rule({ planSetText: PAGE.sld, sheetsOnFile: ["plan_set", "sld", "module_spec", "inverter_spec"] })));
  assert.equal(fireOf(rule({ planSetText: PAGE.sld, sheetsOnFile: ["plan_set", "site_plan"] })), undefined, "site plan on file not trusted");
});

check("the sheet lines never carry pathway words, and the pathway reader is strict", () => {
  assert.doesNotMatch(sheetsOnFileText(sheetsOnFile.concat("structural")), /fire|pathway|access/i);
  assert.equal(planTextShowsFirePathway("FIRE-RATED CONDUIT; FIRE ALARM NOT IN SCOPE"), false);
  assert.equal(planTextShowsFirePathway("3' FIRE SETBACK FROM RIDGE"), true);
  assert.equal(planTextShowsFirePathway("36\" ACCESS PATHWAY PER R324.6"), true);
  assert.equal(planTextShowsFirePathway(""), false);
});

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nunattendedPackageEvidence: all checks passed");
process.exit(0);
