// ONE ANSWER TO "IS STAMPED ENGINEERING IN THE PACKAGE?" (#419).
//
// Two rules answered it differently: the code rules looked only at uploaded document TYPES, the
// permit-path line and the engineered-documents worksheet only at the parser's reading of the plan
// set. So one report could hold "no stamped engineering in the package" beside "a stamped letter was
// detected", and say the letter was "NOT yet in the uploaded files" while a correctly typed letter was
// attached. Every rule now reads permitPath.stampedEngineeringInPackage.
//
// What this does NOT do (owner ruling 2026-10-08, structuralLetter.ts): the parser's reading of a
// sealed report bound inside the plan PDF never RELEASES the stamped-engineering hold — only a named
// person's confirmation does. It only stops the report contradicting itself.
//
// Made-up projects only. Browser-free. Run: tsx backend/test/stampedEngineeringOneAnswer.test.ts
import assert from "node:assert/strict";
import { stampedEngineeringInPackage } from "../src/permitPath";
import { buildReviewerReport } from "../src/reviewerEngine";
import { buildApplicationDocumentPackage } from "../src/applicationDocs";
import type { ProjectRecord } from "../../shared/src/types";

let failures = 0;
let total = 0;
const check = (label: string, fn: () => void): void => {
  total++;
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

// An engineered rooftop job: the design leans on engineering (the path says so).
const ENGINEERED: Record<string, unknown> = {
  permitPath: "engineered",
  framingType: "rafter",
  roofRafterSpacing: 24,
  snow: 25,
  deadLoad: 3,
  wind: "C",
  windSpeed: 100,
  structuralCalcText: "Roof sections show 2x6 rafters @ 24 in o.c.",
  planSetExtractedText: "PV-1 roof plan, PV-2 attachment detail with flashing and standoff, PV-3 single line diagram, racking rail layout",
};
// The parser's ASSESSMENT that a sealed report is bound inside the plan PDF.
const SEALED_IN_PDF: Record<string, unknown> = {
  ...ENGINEERED,
  stampRecommendation: "A 9-page structural report sealed by a licensed engineer (PE No. 12345) is included in the plan set.",
};

const project = (snapshot: Record<string, unknown>): ProjectRecord => ({
  id: "t419",
  state: "WA",
  ahj: "Example City",
  utility: "Example Power",
  homeownerName: "Pat Sample",
  projectAddress: "1 Example Way",
  parserSnapshot: snapshot,
} as unknown as ProjectRecord);

const PLAN_DOCS = ["plan_set", "sld", "site_plan", "structural", "module_spec", "inverter_spec"];
const CONFIRMED = { confirmedBy: "Staff Person", confirmedAt: "2026-12-01T10:00:00Z" };

// ── The predicate ─────────────────────────────────────────────────────────────────────────────
check("predicate: a typed sealed letter is 'document' (on file)", () => {
  const a = stampedEngineeringInPackage(project(ENGINEERED), { uploadedDocTypes: [...PLAN_DOCS, "engineering_letter"] });
  assert.equal(a.tier, "document");
  assert.equal(a.onFile, true);
  assert.equal(a.docType, "engineering_letter");
});
check("predicate: a sealed report read inside the plan PDF is 'plan-set' — a reading, not on file", () => {
  const a = stampedEngineeringInPackage(project(SEALED_IN_PDF), { uploadedDocTypes: PLAN_DOCS });
  assert.equal(a.tier, "plan-set");
  assert.equal(a.onFile, false);
  assert.equal(a.readInPlanSet, true);
});
check("predicate: a person's confirmation is 'confirmed' (on file)", () => {
  const a = stampedEngineeringInPackage(project(ENGINEERED), { uploadedDocTypes: PLAN_DOCS, confirmation: CONFIRMED });
  assert.equal(a.tier, "confirmed");
  assert.equal(a.onFile, true);
});
check("predicate: a typed file wins over the plan-set reading", () => {
  assert.equal(stampedEngineeringInPackage(project(SEALED_IN_PDF), { uploadedDocTypes: ["stamped_plans"] }).tier, "document");
});
check("MUST-EXCLUDE: `structural` (the framing sheet) is not the stamp", () => {
  assert.equal(stampedEngineeringInPackage(project(ENGINEERED), { uploadedDocTypes: PLAN_DOCS }).tier, "none");
});
check("MUST-EXCLUDE: a general note 'engineering by others' does not count", () => {
  const s = { ...ENGINEERED, stampRecommendation: "Structural engineering by others.", reviewFlags: "Racking engineering by others; see manufacturer." };
  assert.equal(stampedEngineeringInPackage(project(s), { uploadedDocTypes: PLAN_DOCS }).tier, "none");
});
check("MUST-EXCLUDE: an unsealed manufacturer span table does not count", () => {
  const s = { ...ENGINEERED, structuralCalcText: "Racking manufacturer span table included; unsealed, no PE stamp." };
  assert.equal(stampedEngineeringInPackage(project(s), { uploadedDocTypes: PLAN_DOCS }).tier, "none");
});

// ── The reviewer: no two lines disagree ───────────────────────────────────────────────────────
const report = (snapshot: Record<string, unknown>, docs: string[], cert: typeof CONFIRMED | null = null) =>
  buildReviewerReport(project(snapshot), { uploadedDocTypes: docs, structuralCertification: cert });
const pathLine = (r: ReturnType<typeof report>) =>
  r.findings.find((f) => f.id === "reviewer.permit-path.engineered" || f.id === "reviewer.permit-path.stamped-review");
const hold = (r: ReturnType<typeof report>) => r.findings.find((f) => f.id === "city.struct.stamped-engineering-missing");

check("MUST PASS: a typed letter clears the 'NOT yet in the uploaded files' line (callout, says attached)", () => {
  const r = report(ENGINEERED, [...PLAN_DOCS, "structural_letter"]);
  const p = pathLine(r);
  assert.ok(p, "the permit-path line is present");
  assert.equal(p!.severity, "callout");
  assert.doesNotMatch(p!.message, /NOT yet in the uploaded files/i);
  assert.match(p!.message, /attached/i);
  assert.equal(hold(r), undefined, "the typed letter releases the hold, as before");
});
check("MUST PASS: a sealed report read in the plan PDF — the hold is NOT released (owner ruling), and the report does not contradict itself", () => {
  const r = report(SEALED_IN_PDF, PLAN_DOCS);
  const h = hold(r);
  assert.ok(h, "the hold stands until a person confirms");
  assert.equal(h!.severity, "blocker");
  assert.doesNotMatch(h!.message, /no stamped\/sealed engineering document is in the package/i, "the plan set reads as carrying it");
  assert.match(h!.message, /reads as carrying/i);
  const p = pathLine(r)!;
  assert.doesNotMatch(p.title, /detected/i, "no 'detected' beside a standing hold");
  assert.match(p.title, /not yet confirmed/i);
});
check("a confirmed letter: the hold is the 'verify the seal' warning and the path line says on file", () => {
  const r = report(ENGINEERED, PLAN_DOCS, CONFIRMED);
  assert.equal(hold(r)?.severity, "warning");
  assert.match(pathLine(r)!.title, /on file/i);
});
check("MUST-EXCLUDE: nothing at all — the hold and the path warning read exactly as before", () => {
  const r = report(ENGINEERED, PLAN_DOCS);
  assert.equal(hold(r)?.severity, "blocker");
  assert.match(hold(r)!.message, /no stamped\/sealed engineering document is in the package/i);
  const p = pathLine(r)!;
  assert.equal(p.severity, "warning");
  assert.match(p.message, /NOT yet in the uploaded files/i);
});
// ── The engineered-documents worksheet ────────────────────────────────────────────────────────
const worksheet = (snapshot: Record<string, unknown>, docs: string[], cert: typeof CONFIRMED | null = null) =>
  buildApplicationDocumentPackage(project(snapshot), null, { uploadedDocTypes: docs, structuralConfirmation: cert }).docs.find((d) => d.id === "engineered-docs");
check("MUST PASS: a confirmed letter — the worksheet says CONFIRMED with the boxes ticked, never 'NOT detected'", () => {
  const w = worksheet(ENGINEERED, PLAN_DOCS, CONFIRMED)!;
  assert.doesNotMatch(w.markdown, /NOT detected in the uploaded files/);
  assert.match(w.markdown, /CONFIRMED by Staff Person/);
  assert.match(w.markdown, /- \[x\]/);
});
check("MUST PASS: the plan-set reading — the worksheet says READ, not confirmed, with the boxes unticked (the hold stands)", () => {
  const w = worksheet(SEALED_IN_PDF, PLAN_DOCS)!;
  assert.doesNotMatch(w.markdown, /DETECTED/);
  assert.match(w.markdown, /READ in the plan set, not yet confirmed/);
  assert.doesNotMatch(w.markdown, /- \[x\]/);
});
check("MUST PASS: the worksheet says ATTACHED for a typed letter, never 'NOT detected in the uploaded files'", () => {
  const w = worksheet(ENGINEERED, [...PLAN_DOCS, "engineering_letter"]);
  assert.ok(w, "the engineered worksheet is built on the engineered path");
  assert.doesNotMatch(w!.markdown, /NOT detected in the uploaded files/);
  assert.match(w!.markdown, /ATTACHED/);
});
check("MUST-EXCLUDE: the worksheet still asks for the documents when none is on file", () => {
  assert.match(worksheet(ENGINEERED, PLAN_DOCS)!.markdown, /NOT detected in the uploaded files/);
});

console.log(`\n${total - failures}/${total} one-answer checks passed.`);
if (failures) { console.error(`${failures} FAILED.`); process.exit(1); }
process.exit(0);
