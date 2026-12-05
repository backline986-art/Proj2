// SEAL COVERAGE, PAGE BY PAGE (#488).
//
// Agencies return sets where some sheets carry the engineer's seal and others do not. The per-page
// reading comes from an image read of each page's seal block, noted in plan_set_image_reads
// (planSetImageReads.recordSealPageReads); sealCoverage.ts judges the notes. A page is unsealed only
// when its box was READ empty; an unread page is "not read", never unsealed; no notes, no finding.
//
// Part 1 is pure. Part 2 writes the note through the real writer, keyed by the bytes of the job's
// own stored plan set, and reads the gate's report (buildReviewerReportFor). Made-up job.
//
// Run: tsx backend/test/sealCoverage.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("seal-coverage");
const { db, repo } = fx;
const { sealCoverageFinding, sealCoverage, pageRanges, SEAL_COVERAGE_ID } = await import("../src/sealCoverage");
const { recordSealPageReads, sealPageReads } = await import("../src/planSetImageReads");
const { loadPolicyTable, resolvePolicyRow } = await import("../src/checkPolicy");
type V = import("../src/planSetImageReads").SealPageValue;

const pages = (from: number, to: number, v: V): Record<string, V> =>
  Object.fromEntries(Array.from({ length: to - from + 1 }, (_, i) => [String(from + i), v]));

// The issue's made-up 30-page set: seal + signature on the 8 structural and site sheets, empty seal
// boxes on the electrical sheets (9-20), data sheets and labels with no seal box (21-30).
const EXAMPLE: Record<string, V> = { ...pages(1, 8, "seal+signature"), ...pages(9, 20, "empty-box"), ...pages(21, 30, "no-box") };

console.log("1. the judgement");
await check("page ranges read as a person writes them", () => {
  assert.equal(pageRanges([9, 10, 11, 14, 20, 19]), "9-11, 14, 19-20");
});
await check("MUST PASS (the issue's example): one warning listing the empty-box pages, spec pages listed apart", () => {
  const f = sealCoverageFinding(EXAMPLE, { stampRequired: true })!;
  assert.ok(f, "a finding");
  assert.equal(f.id, SEAL_COVERAGE_ID);
  assert.equal(f.severity, "warning");
  assert.match(f.message, /Seal read on pages 1-8\./);
  assert.match(f.message, /Seal box read EMPTY on pages 9-20\./);
  assert.match(f.message, /No seal box \(data sheets \/ label pages, listed apart\): 21-30\./);
  assert.match(f.title, /9-20/);
  assert.doesNotMatch(f.title, /21/, "a page with no seal box is not listed as unsealed");
});
await check("the agency's rule is said: not on file today, named when it is data", () => {
  assert.match(sealCoverageFinding(EXAMPLE, { stampRequired: true })!.message, /not on file/);
  assert.match(sealCoverageFinding(EXAMPLE, { stampRequired: true, agencyRule: "every-sheet" })!.message, /every sheet is sealed/);
});
await check("MUST PASS: a digital signature with no visible seal is 'signed, no visible seal', never sealed", () => {
  const c = sealCoverage({ ...pages(1, 4, "seal+signature"), "5": "signature-only" });
  assert.deepEqual(c.sealed, [1, 2, 3, 4]);
  assert.deepEqual(c.signedOnly, [5]);
  const f = sealCoverageFinding({ ...pages(1, 4, "seal+signature"), "5": "signature-only" }, { stampRequired: false })!;
  assert.match(f.message, /Signed, no visible seal on page 5\./);
});
await check("MUST PASS: a set sealed nowhere on a stamp-required path, boxes read empty -> one finding", () => {
  const f = sealCoverageFinding({ ...pages(1, 6, "empty-box"), ...pages(7, 9, "no-box") }, { stampRequired: true })!;
  assert.ok(f);
  assert.match(f.message, /No seal was read on any page\./);
});
await check("MUST-EXCLUDE: a fully sealed set raises nothing (data sheets with no box included)", () => {
  assert.equal(sealCoverageFinding({ ...pages(1, 20, "seal+signature"), ...pages(21, 30, "no-box") }, { stampRequired: true }), null);
});
await check("MUST-EXCLUDE: unread pages are never unsealed — sealed + unread raises nothing", () => {
  assert.equal(sealCoverageFinding({ ...pages(1, 8, "seal+signature"), ...pages(9, 30, "unread") }, { stampRequired: true }), null);
});
await check("unread pages beside a real gap are listed as 'not read', not in the unsealed list", () => {
  const f = sealCoverageFinding({ ...pages(1, 8, "seal"), "9": "empty-box", ...pages(10, 12, "unread") }, { stampRequired: true })!;
  assert.match(f.message, /Not read .*: 10-12\./);
  assert.match(f.title, /page 9$/);
});
await check("MUST-EXCLUDE: no notes at all -> nothing (an unknown is neither reassurance nor a defect)", () => {
  assert.equal(sealCoverageFinding({}, { stampRequired: true }), null);
});
await check("MUST-EXCLUDE: an unsealed set on a path that needs no stamp raises nothing", () => {
  assert.equal(sealCoverageFinding(pages(1, 10, "empty-box"), { stampRequired: false }), null);
});
await check("the policy table has a reading-quality WARN row for the id (it may never hold)", () => {
  const row = resolvePolicyRow(SEAL_COVERAGE_ID, loadPolicyTable());
  assert.ok(row && row.id === SEAL_COVERAGE_ID);
  assert.equal(row!.kind, "reading-quality");
  assert.equal(row!.defaultSeverity, "warn");
});

console.log("2. through the stored note and the gate");
const engineered = fx.newProject({ permitPath: "engineered" } as never);
const planFile = db.get<{ stored_path: string }>("SELECT stored_path FROM project_documents WHERE project_id = ? AND doc_type = 'plan_set'", [engineered])!.stored_path;
const ids = (projectId: string) => repo.buildReviewerReportFor(db, repo.getProjectDetail(db, projectId).project).findings.map((f) => f.id);

await check("MUST-EXCLUDE: before any read is noted, the gate says nothing about seal coverage", () => {
  assert.deepEqual(sealPageReads(db, engineered), {});
  assert.ok(!ids(engineered).includes(SEAL_COVERAGE_ID));
});
recordSealPageReads(db, engineered, fs.readFileSync(planFile), { ...EXAMPLE, "31": "made-up-value", "0": "seal" });
await check("the writer keeps only shaped pages and values; the one reader returns them", () => {
  const r = sealPageReads(db, engineered);
  assert.equal(Object.keys(r).length, 30);
  assert.equal(r["9"], "empty-box");
  assert.equal(r["31"], undefined);
});
await check("MUST PASS: the gate's report carries the seal-coverage warning from the stored note", () => {
  const f = repo.buildReviewerReportFor(db, repo.getProjectDetail(db, engineered).project).findings.find((x) => x.id === SEAL_COVERAGE_ID);
  assert.ok(f, "the finding is in the gate's report");
  assert.match(f!.message, /Seal box read EMPTY on pages 9-20\./);
});
const docs = await import("../src/projectDocuments");
await check("MUST-EXCLUDE: a replaced plan set (new bytes) is not covered by the old set's note", () => {
  const other = fx.newProject({ permitPath: "engineered" } as never);
  db.run("UPDATE project_documents SET uploaded_at = '2000-01-01T00:00:00.000Z' WHERE project_id = ?", [other]);
  docs.saveProjectDocument(db, other, {
    docType: "plan_set", filename: "plan-set-rev1.pdf", contentType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\n% a revised plan set\n", "utf8"), source: "upload",
  });
  assert.deepEqual(sealPageReads(db, other), {});
  assert.ok(!ids(other).includes(SEAL_COVERAGE_ID));
});

finish("seal-coverage");
