// THE SIZING AND WIRE-TABLE READERS READ THE READING-ORDER TEXT (#351).
//
// On a CAD sheet whose tables were written column by column, pdf.js stream text (extracted_text) puts
// every label first and every value after, so electricalSizing's label-then-value READERS and the
// wire-table row reader found nothing: 690.7, the OCPD / ampacity pair and the wire-table checks read
// "not checked", and a real failure on such a sheet could never be document-stated. #350 stores each
// plan-set document's reading-order text (layout_text); this task hands it to those two readers only.
//
//   MUST PASS    — a synthetic E-sheet written column by column (Voc, Voc temperature coefficient,
//                  record low, modules per string, max DC input, max output current, PV breaker, the
//                  output conductor, a 3-row TAG wire table), as a real PDF in two layouts (rotated
//                  and unrotated), yields document-stated inputs and pass records for 690.7, the
//                  OCPD / ampacity pair and the wire-table EGC row;
//                — with no layout text, the result is exactly what the stream text gives (main);
//                — a layout value that differs from the parser's is a conflict for a person, never a pick;
//                — through buildReviewerReport, only the two readers get the option.
//   MUST EXCLUDE — no other rule reads it (the design-criteria rules still see the stream text only).
//   REVERT CHECK — without the option (main), the column-written fixture is not checked.
// Synthetic data only. No network, no model.
//   npx tsx backend/test/readingOrderSizing.test.ts
import "./_isolate";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts, degrees } from "pdf-lib";
import type { ProjectRecord, ReviewerFinding } from "../../shared/src/types";
import { extractPdfLayoutText, extractPdfText } from "../src/batchImport";
import { evaluateElectricalSizingFindings } from "../src/electricalSizing";
import { evaluateWireTableFindings } from "../src/wireTableArithmetic";
import { buildReviewerReport } from "../src/reviewerEngine";

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

// ---- the sheet ----------------------------------------------------------------------------------
const ROWS: Array<[string, string]> = [
  ["OPEN-CIRCUIT VOLTAGE (VOC)", "45.37 VOLTS"],
  ["TEMPERATURE COEFFICIENT OF VOC", "-0.27 %/C"],
  ["RECORD LOW TEMPERATURE", "-12 °C"],
  ["MODULES PER STRING", "10"],
  ["MAXIMUM DC INPUT VOLTAGE", "600 VOLTS"],
  ["MAX CONTINUOUS OUTPUT CURRENT", "32 AMPS"],
  ["PV BREAKER", "40 A"],
  ["INVERTER OUTPUT CONDUCTOR", "#8 AWG THWN-2 CU"],
];
const TABLE = [
  ["TAG", "CONDUCTOR", "GROUND", "OCPD"],
  ["TAG 1", "(2) #10 AWG THWN-2 CU", "#10 AWG EGC", "20A OCPD"],
  ["TAG 2", "(2) #10 AWG THWN-2 CU", "#10 AWG EGC", "20A OCPD"],
  ["TAG 3", "(3) #8 AWG THWN-2 CU", "#10 AWG EGC", "40A OCPD"],
];
/** Every column drawn top to bottom before the next: the order pdf.js streams it back in. */
async function eSheet(rotated: boolean, rows = ROWS): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(rotated ? StandardFonts.Helvetica : StandardFonts.Courier);
  const page = doc.addPage([612, 792]);
  let put: (t: string, X: number, Y: number) => void;
  if (rotated) {
    // Displayed point (X right, Y down) at /Rotate 90 is user space (Y, X) — pageTextLayout.test's mapping.
    page.setRotation(degrees(90));
    put = (t, X, Y) => page.drawText(t, { x: Y, y: X, size: 8, font, rotate: degrees(90) });
  } else {
    put = (t, X, Y) => page.drawText(t, { x: X, y: 792 - Y, size: 8, font });
  }
  put("E-1.1 ELECTRICAL", 40, 30);
  rows.forEach(([label], r) => put(label, 40, 60 + r * 16));
  rows.forEach(([, value], r) => put(value, 300, 60 + r * 16));
  put("WIRE TABLE", 40, 220);
  const xs = [40, 100, 250, 350];
  for (let c = 0; c < 4; c++) TABLE.forEach((row, r) => put(row[c], xs[c], 240 + r * 16));
  return Buffer.from(await doc.save());
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reading-order-sizing-"));
async function texts(name: string, pdf: Buffer): Promise<{ stream: string; layout: string }> {
  const file = path.join(dir, `${name}.pdf`);
  fs.writeFileSync(file, pdf);
  return { stream: await extractPdfText(file, 5), layout: (await extractPdfLayoutText(file, 5)).text };
}

// A string-inverter job whose parse read the breaker, the output current and the conductor — the
// fields intake usually gets — and none of the 690.7 inputs.
const SNAPSHOT = { invMake: "Example", invModel: "EX-7600", invQty: "1", invOutputW: "32", pvBreaker: "40", acConductor: "#8 AWG THWN-2 CU" };
const mk = (planText: string, extra: Record<string, unknown> = {}): ProjectRecord => ({
  id: "reading-order", clientId: "c", homeownerName: "Synthetic Owner", projectAddress: "1 Test Way",
  city: "Testville", state: "OR", zip: "97000", ahj: "City of Testville", utility: "Test Power",
  interconnectionMethod: "Load-side breaker", status: "pending",
  parserSnapshot: { state: "OR", ahj: "City of Testville", mounting: "Roof mount", interco: "Load-side breaker", planSetExtractedText: planText, ...SNAPSHOT, ...extra },
} as unknown as ProjectRecord);
const byId = (fs: ReviewerFinding[], id: string) => fs.find((f) => f.id === id);
const run = (project: ProjectRecord, stream: string, layout?: string) => {
  const documentTexts = [{ label: "Plan set", text: stream }];
  const layoutTexts = layout == null ? undefined : [{ label: "Plan set", text: layout }];
  return [...evaluateElectricalSizingFindings(project, { documentTexts, layoutTexts, loadSide: false }), ...evaluateWireTableFindings(project, { documentTexts, layoutTexts })];
};

for (const rotated of [false, true]) {
  const name = rotated ? "rotated (/Rotate 90)" : "unrotated";
  const { stream, layout } = await texts(rotated ? "rot" : "flat", await eSheet(rotated));
  console.log(`\n${name.toUpperCase()} E-SHEET, WRITTEN COLUMN BY COLUMN`);
  check(`${name}: premise — the stream text has no label beside its value; the layout text does`, () => {
    assert.ok(!stream.includes("OPEN-CIRCUIT VOLTAGE (VOC) 45.37 VOLTS"), stream);
    assert.ok(layout.split("\n").includes("OPEN-CIRCUIT VOLTAGE (VOC) 45.37 VOLTS"), layout);
  });
  const project = mk(stream);
  const before = run(project, stream);
  const after = run(project, stream, layout);

  check(`${name}: REVERT CHECK — without the layout text, 690.7 and the wire table are not checked`, () => {
    assert.ok(byId(before, "city.elec.sizing-string-voc.not-checked"));
    assert.ok(byId(before, "city.elec.wire-table.not-checked"));
    assert.ok(!byId(before, "city.elec.wire-table-egc-undersized.pass"));
  });
  check(`${name}: 690.7 passes on document-stated inputs (no "(parser)" mark)`, () => {
    const rec = byId(after, "city.elec.sizing-string-voc.pass");
    assert.ok(rec, JSON.stringify(after.map((f) => f.id)));
    assert.match(rec.message, /45\.37 V Voc x \(1 \+ 0\.27 %\/C x \(25 - \(-12\)\) C\) = 1\.0999 x 10 modules in series = 499 V at -12 C, within the 600 V limit/);
    assert.match(rec.message, /Every value above is stated on the plan set's own sheets\./);
    assert.ok(!byId(after, "city.elec.sizing-string-voc.not-checked"));
  });
  check(`${name}: the OCPD / ampacity pair passes, and the stream text left those inputs parser-only`, () => {
    const ocpd = byId(after, "city.elec.sizing-ocpd-under-125.pass");
    const amp = byId(after, "city.elec.sizing-ocpd-over-ampacity.pass");
    assert.ok(ocpd && amp);
    assert.match(ocpd.message, /Every value above is stated on the plan set's own sheets\./);
    assert.match(amp.message, /Every value above is stated on the plan set's own sheets\./);
    assert.match(byId(before, "city.elec.sizing-ocpd-under-125.pass")?.message ?? "", /\(parser\)/);
  });
  check(`${name}: the wire table's EGC rows pass, tag by tag`, () => {
    const rec = byId(after, "city.elec.wire-table-egc-undersized.pass");
    assert.ok(rec, JSON.stringify(after.map((f) => f.id)));
    assert.match(rec.message, /Tag 1 .*#10 CU EGC >= #12 CU behind 20 A; Tag 2 .*; Tag 3 .*#10 CU EGC >= #10 CU behind 40 A/);
    assert.ok(!byId(after, "city.elec.wire-table.not-checked"));
  });
  check(`${name}: MUST PASS — with no layout text, exactly as on main`, () => {
    assert.deepEqual(run(project, stream, ""), before);
    assert.deepEqual(run(project, stream, "--- PAGE 1 ---\n"), before);
  });
}

console.log("\nA LAYOUT VALUE THAT DIFFERS FROM THE PARSER'S");
{
  const rows = ROWS.map(([l, v]): [string, string] => (l === "PV BREAKER" ? [l, "50 A"] : [l, v]));
  const { stream, layout } = await texts("conflict", await eSheet(false, rows));
  const fs = run(mk(stream), stream, layout);
  check("MUST PASS: the parser's 40 A stays the value, not document-stated (a conflict for a person)", () => {
    const rec = byId(fs, "city.elec.sizing-ocpd-under-125.pass");
    assert.ok(rec);
    assert.match(rec.message, /the PV breaker is 40 A \(parser\)/);
  });
}

console.log("\nTHROUGH THE REVIEWER: ONLY THE TWO READERS GET THE OPTION");
{
  const { stream, layout } = await texts("engine", await eSheet(false));
  const project = mk(stream);
  const base = buildReviewerReport(project, { documentTexts: [{ label: "Plan set", text: stream }] }).findings;
  const withLayout = buildReviewerReport(project, { documentTexts: [{ label: "Plan set", text: stream }], layoutDocumentTexts: [{ label: "Plan set", text: layout }] }).findings;
  const sizingOrWire = (id: string) => /^city\.elec\.(sizing-|wire-table|panel-spaces)/.test(id);
  check("MUST PASS: buildReviewerReport hands the layout text to the sizing and wire-table readers", () => {
    assert.ok(byId(withLayout, "city.elec.sizing-string-voc.pass"));
    assert.ok(byId(withLayout, "city.elec.wire-table-egc-undersized.pass"));
  });
  check("MUST EXCLUDE: every other finding is identical with and without the layout text", () => {
    const strip = (fs: ReviewerFinding[]) => JSON.stringify(fs.filter((f) => !sizingOrWire(f.id)).map((f) => [f.id, f.severity, f.message]));
    assert.equal(strip(withLayout), strip(base));
  });
}

fs.rmSync(dir, { recursive: true, force: true });
if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log("\nall reading-order sizing checks passed");
