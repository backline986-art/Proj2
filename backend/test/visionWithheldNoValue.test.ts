// RULE 2 AT THE VISION DOORS WHEN THE JOB HOLDS NO VALUE TO PAINT OVER (#622, part A).
//
// The sheet mask (#293/#612) paints the project's own account/meter wherever a sheet's text prints
// it: it is keyed on the VALUE. A job whose meter was withheld at intake (or never read) holds none,
// so the reviewer gate's vision pass — automatic in the stage chain — sent every sheet as the plain
// render, byte for byte, the meter number on it; the standalone review did the same with its sheets
// and sent its plan text with no value scrub at all, outside any model context.
//
// Driven through the REAL provider (ClaudeLLMProvider → createModelClient → the door) against a
// loopback stub of the Messages API, with projects made through the real write path (createProject,
// saveProjectDocument, updateProject with the intake keys "meter" / "account" that set the
// projects.meter_number / account_number columns). Invented numbers only. Pins:
//   REVIEWER VISION
//     1. meter blank, the plan prints "METER #G…" (a shape the door's text pattern passes): NO image
//        reaches the stub; the finding keeps its severity and carries an UNCHECKED verdict whose note
//        says why; nothing is cached; the gate's read path (applyCachedVisionVerdicts) says the same.
//     2. lifecycle: the meter saved through updateProject → the next pass sends the sheet, masked.
//     3. per kind: the account saved, the meter blank → still refused.
//     4. a narrative intake wrote ("Meter #G… on south wall") refuses too, with no label on the sheet.
//     5. MUST-PASS: meter saved (control S) → the sheet goes, masked; meter blank and the plan prints
//        no label (a rating, a zip, a phone, a permit number, an address) → the sheet goes byte for
//        byte as rendered.
//     6. no meter and a sheet with no text layer → that sheet is not sent (project-wide note when the
//        whole plan set has none); with the meter saved it still goes (the scanned-sheet gap for a
//        held value is #622 part B, named, not fixed here).
//    13. the same for a THIN text layer (a picture sheet showing the meter in pixels under an
//        8-character title — under the repo's 40-letters-and-digits bar): not sent, the finding and
//        the gate's read path (from the stored text) say why; per sheet, a text sheet beside it goes.
//    14. MUST-PASS end to end: "(E) UTILITY METER" drawn as one item and an address / phone / zip /
//        record number as the next (one line in the page text), and the word SAID → sent byte for byte.
//   STANDALONE REVIEW (/api/review/upload → runStandaloneReview)
//     7. no meter given, the plan prints one: no request of any kind reaches the stub, and the report
//        says the AI review did not run and why (never an empty, clean-looking AI section).
//     8. the meter given: the plan text the AI pass reads is scrubbed of it BEFORE the door (the
//        door's record shows nothing to redact), and the sheets go masked.
//     9. the call runs in the subject's secrets context: a posted meter in other subject text (the
//        address) is redacted by the door's VALUE scan, a shape its pattern alone lets through.
//    10. MUST-PASS: no meter given, no label printed → the AI pass runs with the sheets.
//    11-12. a scanned set, and a non-id value under a meter key, refuse (no request at all).
//    13s. a thin-text picture sheet, no meter given → no request; the report says why.
//    14s. MUST-PASS: the check-14 plan set, no meter given → the AI pass runs with the sheets.
// Run: tsx backend/test/visionWithheldNoValue.test.ts
import "./_isolate"; // FIRST: runs in a temp cwd so docs never land in the repo's backend/data
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import type { ReviewSubject } from "../../shared/src/types";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-withheld-test-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
process.env.SKIP_CODE_RESEARCH = "1";
process.env.ANTHROPIC_API_KEY = "sk-ant-stub-key-not-real-0000";
// Check 9 shows the door REDACTING (the context gives it the value); strict mode would throw there
// instead. Every other check asserts the door had nothing to redact, through its own records.
delete process.env.MODEL_PAYLOAD_SCAN_STRICT;

let failures = 0;
const run = (label: string, ok: boolean, detail = "") => {
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label} ${detail}`); }
};
const json = (v: unknown) => JSON.stringify(v);

// --- the stub Messages API ----------------------------------------------------------------------
interface Captured { label: string; images: Buffer[]; text: string }
const captured: Captured[] = [];
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(raw); } catch { /* keep {} */ }
    const images: Buffer[] = [];
    let text = JSON.stringify(body.system ?? "");
    for (const m of (body.messages as Array<{ content: unknown }> | undefined) ?? []) {
      if (typeof m.content === "string") { text += m.content; continue; }
      for (const b of (m.content as Array<Record<string, unknown>>) ?? []) {
        const src = b.source as { type?: string; data?: string } | undefined;
        if (b.type === "image" && src?.type === "base64" && src.data) images.push(Buffer.from(src.data, "base64"));
        else text += JSON.stringify(b);
      }
    }
    const isGeneral = /plans examiner/.test(text);
    captured.push({ label: isGeneral ? "reviewPlanSetGeneral" : images.length ? "visionExtract" : "other", images, text });
    const answer = isGeneral
      ? { findings: [], summary: "Synthetic second opinion.", confidence: "low", notes: "" }
      : { present: false, confidence: "low", observed: "", missing: "" };
    const message = { id: "msg_stub", type: "message", role: "assistant", model: "claude-opus-5", content: [{ type: "text", text: JSON.stringify(answer), citations: null }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 100, output_tokens: 10 } };
    if (!body.stream) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(message)); return; }
    const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    let out = ev("message_start", { type: "message_start", message: { ...message, content: [], stop_reason: null } });
    out += ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "", citations: null } });
    out += ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: JSON.stringify(answer) } });
    out += ev("content_block_stop", { type: "content_block_stop", index: 0 });
    out += ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
    out += ev("message_stop", { type: "message_stop" });
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(out);
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const { openDatabase } = await import("../src/db");
const { createProject, updateProject, getProjectDetail } = await import("../src/repository");
const { saveProjectDocument } = await import("../src/projectDocuments");
const { findPlanSetPdf, renderPdfPageToPng } = await import("../src/pageImages");
const { applyVisionToReviewerReport, applyCachedVisionVerdicts, isVisionWithheld } = await import("../src/reviewerVision");
const { runStandaloneReview } = await import("../src/reviewSubject");
const { renderReviewerReportHtml } = await import("../src/reviewerEngine");
const { ClaudeLLMProvider } = await import("../src/llm");
const { recentModelPayloadScans } = await import("../src/modelPayloadScan");
const { projectSecretValuesById } = await import("../src/projectSecrets");
const { createCanvas } = await import("@napi-rs/canvas");

const db = await openDatabase();
const llm = new ClaudeLLMProvider("sk-ant-stub-key-not-real-0000");

const METER = "G66612340"; // invented; a letter-prefixed id the door's text pattern lets through
const METER_DIGITS = "66612340";
const ACCOUNT = "4400111122"; // invented
const hasDigits = (s: string, digits = METER_DIGITS) => s.replace(/\D/g, "").includes(digits);

// --- fixtures -----------------------------------------------------------------------------------
/** A two-sheet plan set: an SLD sheet (with `meterLine` when given) and a site plan. Ratings, a zip,
 *  a phone, a permit number and an address number are printed on every version: none is a meter. */
async function planSet(meterLine: string | string[] | null): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const sld = doc.addPage([1224, 792]);
  const lines = [
    "PV-3 SINGLE LINE DIAGRAM  ONE-LINE DIAGRAM",
    "MAIN BREAKER 200A   BUS RATING 225A   PV BREAKER 40A   (E) UTILITY METER 200A",
    "INTERCONNECTION: LOAD SIDE BREAKER PER NEC 705.12   SYSTEM 7.6 KW AC",
    ...(meterLine == null ? [] : Array.isArray(meterLine) ? meterLine : [meterLine]),
    "SITE: 1234 EXAMPLE WAY, ANYTOWN OR 97401   PHONE (541) 555-0100   PERMIT # BLD26-00685",
  ];
  lines.forEach((t, i) => sld.drawText(t, { x: 40, y: 700 - i * 40, size: 14, font }));
  const site = doc.addPage([1224, 792]);
  ["PV-1 SITE PLAN", "ROOF ACCESS PATHWAY 36 IN", "1234 EXAMPLE WAY"].forEach((t, i) => site.drawText(t, { x: 40, y: 700 - i * 40, size: 14, font }));
  return Buffer.from(await doc.save());
}
/** A one-sheet plan set that is a picture only: no text layer at all. */
async function scannedPlanSet(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const cv = createCanvas(1200, 800);
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, 1200, 800); ctx.fillStyle = "#000"; ctx.font = "30px sans-serif";
  ctx.fillText("ONE-LINE DIAGRAM (SCANNED)", 40, 80);
  const png = await doc.embedPng(cv.toBuffer("image/png"));
  const page = doc.addPage([1224, 792]);
  page.drawImage(png, { x: 0, y: 0, width: 1224, height: 792 });
  return Buffer.from(await doc.save());
}

let n = 0;
async function projectWith(pdf: Buffer, values: { meterNumber?: string; accountNumber?: string; sitePlanNotesText?: string } = {}) {
  const p = createProject(db, {
    owner: `Withheld Owner ${++n}`, street: `${n} Withheld Way`, city: "Anytown", state: "OR", zip: "97401",
    ahj: "Withheld City", utility: "Withheld Power", dcKw: "7.6", meter: values.meterNumber ?? "", account: values.accountNumber ?? "",
    ...(values.sitePlanNotesText ? { sitePlanNotesText: values.sitePlanNotesText } : {}),
  } as never).project;
  saveProjectDocument(db, p.id, { docType: "plan_set", filename: `plan-set-${n}.pdf`, contentType: "application/pdf", buffer: pdf, source: "upload" });
  // The gate's read path reads the STORED text: wait for the upload's own extraction to land.
  for (let i = 0; i < 100; i++) {
    const row = db.get<{ extracted_text: string }>("SELECT extracted_text FROM project_documents WHERE project_id = ?", [p.id]);
    if (row?.extracted_text) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return p;
}

const FINDING = {
  id: "city.plan.sld-weak", severity: "warning" as const, category: "plan_set" as const,
  title: "One-line diagram detail weak", message: "The SLD could not be confirmed from the text.",
  cityFeedback: "Provide a one-line diagram.", designTeamAction: "Add the one-line.",
  evidenceNeeded: ["One-line diagram with the main breaker and PV breaker"], codeReferences: [], installerCallout: false,
};
const report = (projectId: string) => ({
  projectId, generatedAt: new Date().toISOString(), matchedProcessProfile: null, findings: [FINDING], installerCallouts: [],
  finalSubmitGate: { mustShowAhjPreviewWindow: true, finalSubmitButtonAloneIsEnough: false, requirements: [] },
});
// The one MEASUREMENT vision makes (city.fire.pathway-unmeasured): its own path (measureOne) and its
// own cache rule on the read path (answersMeasurement), so it is pinned on its own.
const MEASURE_FINDING = {
  id: "city.fire.pathway-unmeasured", severity: "warning" as const, category: "plan_set" as const,
  title: "Fire access pathway width not stated", message: "No pathway width or ridge setback could be read from the package text.",
  cityFeedback: "State the fire access pathway width.", designTeamAction: "Dimension the pathways.",
  evidenceNeeded: [], codeReferences: [], installerCallout: false,
  roofPlanRequired: [{ kind: "pathwayWidth" as const, inches: 36, basis: "ahj" as const, verified: false }],
};
const measureReport = (projectId: string) => ({ ...report(projectId), findings: [MEASURE_FINDING] });
async function passMeasure(projectId: string) {
  const from = captured.length;
  const out = await applyVisionToReviewerReport(db, llm, measureReport(projectId) as never);
  const sent = captured.slice(from);
  return { finding: out.findings[0], images: sent.flatMap((c) => c.images) };
}
/** Two sheets: page 1 a picture only (no text layer), page 2 electrical notes with no meter label. */
async function mixedPlanSet(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const cv = createCanvas(1200, 800);
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, 1200, 800); ctx.fillStyle = "#000"; ctx.font = "30px sans-serif";
  ctx.fillText("SCANNED SHEET", 40, 80);
  const png = await doc.embedPng(cv.toBuffer("image/png"));
  doc.addPage([1224, 792]).drawImage(png, { x: 0, y: 0, width: 1224, height: 792 });
  const notes = doc.addPage([1224, 792]);
  ["PV-4 ELECTRICAL NOTES", "MAIN BREAKER 200A   BUS RATING 225A", "ALL CONDUCTORS COPPER THWN-2"].forEach((t, i) => notes.drawText(t, { x: 40, y: 700 - i * 40, size: 14, font }));
  return Buffer.from(await doc.save());
}
/** A PICTURE sheet with a THIN text layer: the meter is in the pixels (no text says so), and the
 *  only vector text is an 8-character sheet title (#622 prover, case B). */
async function addThinPictureSheet(doc: PDFDocument): Promise<void> {
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const cv = createCanvas(1200, 800);
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, 1200, 800); ctx.fillStyle = "#000"; ctx.font = "30px sans-serif";
  ctx.fillText("SINGLE LINE DIAGRAM", 60, 120); ctx.fillText(PRINTS_METER, 60, 260); ctx.fillText("MAIN BREAKER 200A  BUS 225A", 60, 400);
  const png = await doc.embedPng(cv.toBuffer("image/png"));
  const page = doc.addPage([1224, 792]);
  page.drawImage(png, { x: 0, y: 0, width: 1224, height: 792 });
  page.drawText("PV-3 SLD", { x: 1100, y: 20, size: 8, font });
}
async function thinPlanSet(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  await addThinPictureSheet(doc);
  return Buffer.from(await doc.save());
}
/** Page 1 the thin picture sheet, page 2 electrical notes with a real text layer and no meter label. */
async function thinMixedPlanSet(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  await addThinPictureSheet(doc);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const notes = doc.addPage([1224, 792]);
  ["PV-4 ELECTRICAL NOTES  SINGLE LINE DIAGRAM NOTES", "MAIN BREAKER 200A   BUS RATING 225A   PV BREAKER 40A", "ALL CONDUCTORS COPPER THWN-2"].forEach((t, i) => notes.drawText(t, { x: 40, y: 700 - i * 40, size: 14, font }));
  return Buffer.from(await doc.save());
}
/** A plan set that prints, after a bare "UTILITY METER" drawn as its own item, an address, a phone, a
 *  zip and a record number (each the next drawn item, so the page's text joins them with a space), and
 *  the word SAID — no meter or account id anywhere (#622 prover E1-E4). */
async function overfirePlanSet(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const sld = doc.addPage([1224, 792]);
  sld.drawText("PV-3 SINGLE LINE DIAGRAM  ONE-LINE DIAGRAM  MAIN BREAKER 200A  BUS RATING 225A", { x: 40, y: 740, size: 14, font });
  const pairs: Array<[string, string]> = [
    ["(E) UTILITY METER", "12345 SW TEST ST, ANYTOWN OR"],
    ["CALL BEFORE PULLING UTILITY METER", "503-555-0142 (24 HR)"],
    ["LOCATE UTILITY METER", "97401"],
    ["UTILITY METER", "2026-001665 (UTILITY WORK ORDER RECORD)"],
  ];
  pairs.forEach(([label, value], i) => {
    sld.drawText(label, { x: 40, y: 680 - i * 50, size: 14, font });
    sld.drawText(value, { x: 420, y: 680 - i * 50, size: 14, font });
  });
  sld.drawText("INSTALL PER SAID MANUFACTURER INSTRUCTIONS", { x: 40, y: 440, size: 14, font });
  const site = doc.addPage([1224, 792]);
  ["PV-1 SITE PLAN", "ROOF ACCESS PATHWAY 36 IN", "12345 SW TEST ST"].forEach((t, i) => site.drawText(t, { x: 40, y: 700 - i * 40, size: 14, font }));
  return Buffer.from(await doc.save());
}
const cacheRows = (projectId: string) => db.get<{ c: number }>("SELECT COUNT(*) AS c FROM reviewer_vision_cache WHERE project_id = ?", [projectId])!.c;
async function pass(projectId: string) {
  const from = captured.length;
  const out = await applyVisionToReviewerReport(db, llm, report(projectId) as never);
  const sent = captured.slice(from);
  return { out, finding: out.findings[0], images: sent.flatMap((c) => c.images), requests: sent.length };
}
const PRINTS_METER = `(E) UTILITY METER #${METER} ON SOUTH WALL`;
// #622 part B: a printed id the text can read becomes a known value (the sheets go, masked). What still
// refuses is a label whose id the text cannot read: here a table, the label row over its value row, so
// the page text reads "METER NUMBER  MAIN PANEL RATING  BUS RATING" and then the values, and no rule can
// tie the id to its label (it would be sent unpainted).
const PRINTS_METER_TABLE = ["METER NUMBER    MAIN PANEL RATING    BUS RATING", `${METER}    200A    225A`];

// --- REVIEWER VISION ------------------------------------------------------------------------------
{
  // 1 + 2: meter withheld at intake (blank), the plan prints it where its text cannot tie it to a label.
  const p = await projectWith(await planSet(PRINTS_METER_TABLE));
  const r = await pass(p.id);
  run("1. RULE 2: meter blank, plan prints a meter label whose id the text cannot read → no sheet reaches the model", r.images.length === 0 && r.requests === 0, json({ images: r.images.length, requests: r.requests }));
  run("1. the finding keeps the text rule's severity (never relaxed)", r.finding.severity === "warning" && !r.finding.visionRelaxedFrom, json(r.finding.severity));
  run("1. the finding says why vision did not look, and it is not a pass",
    isVisionWithheld(r.finding.visionVerification) && /plan prints a label for a meter number whose value Keelix cannot read from the text and has not saved/.test(r.finding.visionVerification?.note ?? "")
      && r.finding.visionVerification?.checked === false && r.finding.visionVerification?.present === false, json(r.finding.visionVerification));
  run("1. nothing is cached (the next pass looks again)", cacheRows(p.id) === 0);
  const gate = applyCachedVisionVerdicts(db, report(p.id) as never);
  run("1. the gate's read path (what staff see) carries the same note", isVisionWithheld(gate.findings[0].visionVerification), json(gate.findings[0].visionVerification));
  run("1. the note is kept out of the fields an override and the question hash read",
    gate.findings[0].title === FINDING.title && gate.findings[0].message === FINDING.message && json(gate.findings[0].evidenceNeeded) === json(FINDING.evidenceNeeded));
  const packet = renderReviewerReportHtml(getProjectDetail(db, p.id).project, gate as never);
  run("1. the printable packet shows the note too, never as a vision pass",
    packet.includes("Not checked by picture") && !packet.includes("Vision-verified on the plan sheet"));
  const m = await passMeasure(p.id);
  run("1. the roof-plan MEASUREMENT is refused too: no image, and the finding says why",
    m.images.length === 0 && isVisionWithheld(m.finding.visionVerification) && m.finding.severity === "warning", json({ images: m.images.length, v: m.finding.visionVerification }));
  run("1. ... and the gate's read path says it for the measurement",
    isVisionWithheld(applyCachedVisionVerdicts(db, measureReport(p.id) as never).findings[0].visionVerification));

  // 2: a person saves the meter through the real update path; the next pass sends the sheet, masked.
  updateProject(db, p.id, { meter: METER } as never);
  run("2. setup: the meter is saved", getProjectDetail(db, p.id).project.meterNumber === METER);
  const r2 = await pass(p.id);
  const plain = await renderPdfPageToPng(findPlanSetPdf(db, p.id)!, 1);
  run("2. lifecycle: once the meter is saved the sheet goes to vision", r2.images.length > 0, json(r2.images.length));
  run("2. ... masked: the SLD sheet is never the plain render", r2.images.every((img) => !img.equals(plain)), json(r2.images.length));
  run("2. ... and the withheld note is gone", !isVisionWithheld(r2.finding.visionVerification) && !isVisionWithheld(applyCachedVisionVerdicts(db, report(p.id) as never).findings[0].visionVerification));
}
{
  // 1r (#622, after main's #493 roof-plan read): that read is a vision door too. A withheld project
  // sends it nothing and the finding says why; a roof plan with no usable text layer is never sent.
  const { ROOF_PLAN_UNREAD_ID } = await import("../src/roofPlanRead");
  const ROOF = { ...FINDING, id: ROOF_PLAN_UNREAD_ID, title: "Roof plan not read", message: "The roof plan drawing has not been read." };
  const roofReport = (projectId: string) => ({ ...report(projectId), findings: [ROOF] });
  const passRoof = async (projectId: string) => {
    const from = captured.length;
    const out = await applyVisionToReviewerReport(db, llm, roofReport(projectId) as never);
    return { finding: out.findings[0], images: captured.slice(from).flatMap((c) => c.images) };
  };
  const refused = await projectWith(await planSet(PRINTS_METER_TABLE));
  const r = await passRoof(refused.id);
  run("1r. RULE 2: the roof-plan read sends nothing on a withheld project, and the finding says why",
    r.images.length === 0 && isVisionWithheld(r.finding.visionVerification), json({ images: r.images.length, v: r.finding.visionVerification }));
  const thin = await projectWith(await thinMixedPlanSet(), { meterNumber: METER });
  const t = await passRoof(thin.id);
  run("1r. RULE 2: a roof plan with no usable text layer is never sent, whatever is saved (the set has a text sheet too)", t.images.length === 0 && /no usable text layer/.test(t.finding.visionVerification?.note ?? ""), json({ images: t.images.length, v: t.finding.visionVerification }));
}
{
  // 1b (#622 part B): meter blank, the sheet prints a READABLE id — it is a known value, so the sheets
  // go with it painted over, and no reading of it is cached.
  const p = await projectWith(await planSet(PRINTS_METER));
  const r = await pass(p.id);
  const plain = await renderPdfPageToPng(findPlanSetPdf(db, p.id)!, 1);
  run("1b. part B: meter blank, the plan prints a readable id → the sheets go, masked, no note",
    r.images.length > 0 && r.images.every((img) => !img.equals(plain)) && !isVisionWithheld(r.finding.visionVerification), json({ images: r.images.length, v: r.finding.visionVerification }));
  const cached = json(db.query("SELECT verdict FROM reviewer_vision_cache WHERE project_id = ?", [p.id]));
  run("1b. ... and the cache keeps no digit of it", !hasDigits(cached), "");
}
{
  // 3: per kind — the account is saved, the meter is not.
  const p = await projectWith(await planSet(PRINTS_METER_TABLE), { accountNumber: ACCOUNT });
  const r = await pass(p.id);
  run("3. RULE 2: the account saved does not cover the meter the plan prints → no sheet sent", r.images.length === 0 && isVisionWithheld(r.finding.visionVerification), json({ images: r.images.length }));
}
{
  // 4: the label is only in a narrative intake wrote; the sheet's own text has none.
  // #622 part B: the label refuses when the narrative cannot say which id it is.
  const p = await projectWith(await planSet(null), { sitePlanNotesText: "Existing utility meter number on the bill; meter on the south wall; PV disconnect within 10 ft." });
  const r = await pass(p.id);
  run("4. RULE 2: a narrative that names a meter number it does not print refuses too (the sheet may print it where text cannot see)", r.images.length === 0 && isVisionWithheld(r.finding.visionVerification), json({ images: r.images.length }));
  // ... and when it does print it, the id is a known value: the sheets go, masked wherever their text prints it.
  const q = await projectWith(await planSet(PRINTS_METER), { sitePlanNotesText: `Existing utility meter #${METER} on the south wall; PV disconnect within 10 ft.` });
  const rq = await pass(q.id);
  const plainQ = await renderPdfPageToPng(findPlanSetPdf(db, q.id)!, 1);
  run("4b. part B: a narrative and a sheet that print a readable meter id → the sheets go, masked, no note",
    rq.images.length > 0 && rq.images.every((img) => !img.equals(plainQ)) && !isVisionWithheld(rq.finding.visionVerification), json({ images: rq.images.length, v: rq.finding.visionVerification }));
}
{
  // 4c (Part A's original row 4, pinned to its part B outcome): the narrative prints a READABLE id and
  // the sheet's text does not print it. The id is a known value; the sheet's text has nothing to paint,
  // so the sheets go as rendered. This is the stated residual: an id drawn only in a sheet's pixels
  // (a photo, a raster title block) cannot be found by text — #622 part B, "Residual risk".
  const p = await projectWith(await planSet(null), { sitePlanNotesText: `Existing utility meter #${METER} on the south wall; PV disconnect within 10 ft.` });
  run("4c. setup: the narrative's id is a known value", (projectSecretValuesById(db, p.id) ?? []).some((v) => v.replace(/\D/g, "") === METER_DIGITS));
  const r = await pass(p.id);
  const pdf = findPlanSetPdf(db, p.id)!;
  const renders = await Promise.all([1, 2].map((pg) => renderPdfPageToPng(pdf, pg)));
  run("4c. part B (residual, pinned): the narrative prints a readable id, the sheet's text does not → sent as rendered, no note",
    r.images.length > 0 && r.images.every((img) => renders.some((x) => x.equals(img))) && !isVisionWithheld(r.finding.visionVerification), json({ images: r.images.length }));
  // ... the same after the intake scrub (the narrative is saved as "#G[redacted]"): masked, not unheld.
  const q = await projectWith(await planSet(null), { sitePlanNotesText: "Existing utility meter #G[redacted] on the south wall; PV disconnect within 10 ft." });
  const rq = await pass(q.id);
  run("4c. ... and a narrative the intake scrub left as \"#G[redacted]\" does not refuse (it reads as masked)", rq.images.length > 0 && !isVisionWithheld(rq.finding.visionVerification), json({ images: rq.images.length }));
}
{
  // 5: MUST-PASS.
  const s = await projectWith(await planSet(PRINTS_METER), { meterNumber: METER, accountNumber: ACCOUNT });
  const rs = await pass(s.id);
  const plainS = await renderPdfPageToPng(findPlanSetPdf(db, s.id)!, 1);
  run("5. MUST-PASS (control S): meter saved → the sheet goes, masked, no note",
    rs.images.length > 0 && rs.images.every((img) => !img.equals(plainS)) && !isVisionWithheld(rs.finding.visionVerification), json(rs.images.length));
  const clean = await projectWith(await planSet(null));
  const rc = await pass(clean.id);
  const pdf = findPlanSetPdf(db, clean.id)!;
  const renders = await Promise.all([1, 2].map((pg) => renderPdfPageToPng(pdf, pg)));
  run("5. MUST-PASS: meter blank, the plan prints only ratings, a zip, a phone, a permit and an address number → sent byte for byte",
    rc.images.length > 0 && rc.images.every((img) => renders.some((r) => r.equals(img))) && !isVisionWithheld(rc.finding.visionVerification), json(rc.images.length));
}
{
  // 6: a sheet with no text layer.
  const blank = await projectWith(await scannedPlanSet());
  const stored = db.get<{ extracted_text: string }>("SELECT extracted_text FROM project_documents WHERE project_id = ?", [blank.id])!.extracted_text;
  run("6. setup: the scanned plan set is stored with no text layer", stored === "[no text layer]", json(stored));
  const r = await pass(blank.id);
  run("6. FAIL CLOSED: no meter held and no text layer → the sheet is not sent", r.images.length === 0, json(r.images.length));
  run("6. ... and staff read why", /no usable text layer/.test(r.finding.visionVerification?.note ?? "") && isVisionWithheld(applyCachedVisionVerdicts(db, report(blank.id) as never).findings[0].visionVerification),
    json(r.finding.visionVerification));
  // The measurement's own text-less arm (measureOne): some sheets have text, the one it picks has none.
  const mixed = await projectWith(await mixedPlanSet());
  const mm = await passMeasure(mixed.id);
  run("6. FAIL CLOSED: the measurement's sheet has no text layer and no meter is held → not sent, and the finding says why",
    mm.images.length === 0 && /Not sent to vision \(page 1\): the page has no usable text layer/.test(mm.finding.visionVerification?.note ?? ""), json({ images: mm.images.length, v: mm.finding.visionVerification }));
  const held = await projectWith(await scannedPlanSet(), { meterNumber: METER });
  const rh = await pass(held.id);
  run("6. part B: meter saved, a scanned sheet is still never sent (the mask finds a value only in a text layer)", rh.images.length === 0 && /no usable text layer/.test(rh.finding.visionVerification?.note ?? ""), json({ images: rh.images.length, v: rh.finding.visionVerification }));
}
{
  // 13: a THIN text layer — a picture sheet that shows the meter in pixels, under an 8-character vector
  // title. Not empty, so an "is it empty?" test sent it; under the repo's bar (40 letters and digits),
  // so its text cannot say what it prints.
  const thin = await projectWith(await thinPlanSet());
  const stored = db.get<{ extracted_text: string }>("SELECT extracted_text FROM project_documents WHERE project_id = ?", [thin.id])!.extracted_text;
  run("13. setup: the stored text is the short title, not the no-text marker", stored.trim() !== "" && stored !== "[no text layer]" && stored.replace(/[^A-Za-z0-9]/g, "").length < 40, json(stored));
  const r = await pass(thin.id);
  run("13. FAIL CLOSED: no meter held and a thin text layer → the sheet is not sent", r.images.length === 0 && r.requests === 0, json({ images: r.images.length, requests: r.requests }));
  run("13. ... and staff read why", /no usable text layer/.test(r.finding.visionVerification?.note ?? "") && r.finding.severity === "warning", json(r.finding.visionVerification));
  const gate = applyCachedVisionVerdicts(db, report(thin.id) as never);
  run("13. ... the gate's read path says it from the STORED text", isVisionWithheld(gate.findings[0].visionVerification) && /no usable text layer/.test(gate.findings[0].visionVerification?.note ?? ""), json(gate.findings[0].visionVerification));
  // Per sheet: the thin picture sheet is refused, a sheet with a real text layer still goes.
  const mixed = await projectWith(await thinMixedPlanSet());
  const rm = await pass(mixed.id);
  const pdf = findPlanSetPdf(db, mixed.id)!;
  const [thinRender, notesRender] = await Promise.all([1, 2].map((pg) => renderPdfPageToPng(pdf, pg)));
  run("13. per sheet: the thin sheet is refused and named in the finding",
    /Not sent to vision \(page 1\): the page has no usable text layer/.test(rm.finding.visionVerification?.note ?? ""), json(rm.finding.visionVerification));
  run("13. per sheet: ... it never reaches the model, and the text sheet still goes as rendered",
    rm.images.length > 0 && rm.images.every((img) => !img.equals(thinRender)) && rm.images.some((img) => img.equals(notesRender)), json(rm.images.length));
}
{
  // 14: MUST-PASS, end to end through a real PDF: the plan DRAWS "(E) UTILITY METER" as one item and
  // an address / a phone / a zip / a record number as the next (the page's text joins them with a
  // space), and says SAID — meter blank. No id is printed, so the sheets go byte for byte.
  const p = await projectWith(await overfirePlanSet());
  const stored = db.get<{ extracted_text: string }>("SELECT extracted_text FROM project_documents WHERE project_id = ?", [p.id])!.extracted_text;
  run("14. setup: the stored page text puts each number right after METER on one line",
    /UTILITY METER[^\S\n]+12345 SW TEST ST/.test(stored) && /UTILITY METER[^\S\n]+503-555-0142/.test(stored) && /UTILITY METER[^\S\n]+97401/.test(stored) && /SAID MANUFACTURER/.test(stored), json(stored.slice(0, 300)));
  const r = await pass(p.id);
  const renders = await Promise.all([1, 2].map((pg) => renderPdfPageToPng(findPlanSetPdf(db, p.id)!, pg)));
  run("14. MUST-PASS: address, phone, zip, record number after a bare METER, and SAID, meter blank → sent byte for byte",
    r.images.length > 0 && r.images.every((img) => renders.some((x) => x.equals(img))) && !isVisionWithheld(r.finding.visionVerification), json({ images: r.images.length, v: r.finding.visionVerification }));
  run("14. ... and the gate's read path carries no withheld note", !isVisionWithheld(applyCachedVisionVerdicts(db, report(p.id) as never).findings[0].visionVerification));
}

// --- STANDALONE REVIEW ----------------------------------------------------------------------------
const subject = (fields: Record<string, string>, address = "1 Example Way"): ReviewSubject => ({
  workType: "solar_pv_residential", state: "OR", ahj: "City of Testport", utility: "Test Power",
  applicant: { name: "Test Owner", address, city: "Anytown", zip: "97401" },
  system: { sizeDcKw: 7.6, sizeAcKw: 7.6, interconnectionMethod: "Load-side breaker" },
  fields: { mounting: "Roof mount", ...fields },
} as unknown as ReviewSubject);
async function review(pdf: Buffer, fields: Record<string, string>, address?: string) {
  const from = captured.length;
  const since = Date.now() - 1;
  const out = await runStandaloneReview(db, "default", subject(fields, address), { buffer: pdf, filename: "set.pdf" }, { llm });
  const sent = captured.slice(from);
  const general = sent.filter((c) => c.label === "reviewPlanSetGeneral");
  const scans = recentModelPayloadScans(since).filter((r) => r.task === "reviewPlanSetGeneral");
  return { ...out, sent, general, scans };
}
{
  // 7: no meter given, the plan prints one.
  const r = await review(await planSet(PRINTS_METER_TABLE), {});
  run("7. RULE 2: no meter given, the plan prints a meter label whose id its text cannot read → no request of any kind reaches the model", r.sent.length === 0, json(r.sent.map((c) => c.label)));
  const said = r.report.findings.find((f) => f.id === "ai.review.incomplete");
  run("7. the report says the AI review did not run and why (not an empty AI section)",
    !!said && /AI review not run \(rule 2\): the plan prints a label for a meter number whose value cannot be read from its text and was not given/.test(said.message) && /not run/.test(r.ai?.summary ?? ""), json({ said: said?.message, summary: r.ai?.summary }));
}
{
  // 8: the meter given and printed in the plan text.
  const pdf = await planSet(PRINTS_METER);
  const r = await review(pdf, { meterNumber: METER });
  run("8. setup: the AI pass ran with the sheets", r.general.length === 1 && r.general[0].images.length > 0, json(r.general.map((c) => c.images.length)));
  run("8. RULE 2: the plan text the AI pass reads carries no meter digits", r.general.every((c) => !hasDigits(c.text)), "");
  run("8. ... scrubbed BEFORE the door: the door found nothing to redact", r.scans.length === 1 && Object.keys(r.scans[0].kinds).length === 0, json(r.scans.map((s) => s.kinds)));
  const tmp = path.join(tmpDir, "standalone-8.pdf");
  fs.writeFileSync(tmp, pdf);
  const plain = await renderPdfPageToPng(tmp, 1, 1.4);
  run("8. the SLD sheet goes masked (never the plain render)", r.general[0].images.length > 0 && !r.general[0].images[0].equals(plain));
}
{
  // 9: the posted meter in other subject text (here the address) — only the door's VALUE scan, which
  // knows the subject's secrets because the call runs in their context, can find it in this shape.
  const r = await review(await planSet(null), { meterNumber: METER }, `1 Example Way (meter #${METER})`);
  run("9. RULE 2: the posted meter in the address never reaches the model", r.general.length === 1 && !hasDigits(r.general[0].text), json(r.general.length));
  run("9. ... because the call runs in the subject's secrets context (the door redacted it as a meter)",
    r.scans.length === 1 && (r.scans[0].kinds.meter ?? 0) > 0, json(r.scans.map((s) => s.kinds)));
}
{
  // 10: MUST-PASS: no meter given, no label printed.
  const r = await review(await planSet(null), {});
  run("10. MUST-PASS: no meter given, no label printed → the AI pass runs with the sheets",
    r.general.length === 1 && r.general[0].images.length > 0 && !r.report.findings.some((f) => f.id === "ai.review.incomplete"), json(r.general.map((c) => c.images.length)));
}
{
  // 11: no meter given and a scanned plan set (no text layer at all): no sheet, and no listing read
  // of a text-less sheet, reaches the model; the report says the AI review did not run.
  const r = await review(await scannedPlanSet(), {});
  run("11. FAIL CLOSED: no meter given, scanned sheets → no request of any kind reaches the model", r.sent.length === 0, json(r.sent.map((c) => c.label)));
  const said = r.report.findings.find((f) => f.id === "ai.review.incomplete");
  run("11. the report says why the AI review did not run", !!said && /AI review not run \(rule 2\)/.test(said.message), json(said?.message ?? null));
}
{
  // 12: a non-id value posted under a meter-ish key ("meterLocation: south wall") holds no meter: the
  // printed meter still refuses (the held test is a gate, and a location paints nothing).
  // (#622 part B: on the table layout, where the id cannot be read off the text.)
  const r = await review(await planSet(PRINTS_METER_TABLE), { meterLocation: "south wall", meterOnPole: "false" });
  run("12. RULE 2: a non-id value under a meter key does not open the door", r.sent.length === 0, json(r.sent.map((c) => c.label)));
}
{
  // 13s: no meter given, a picture sheet that shows the meter in pixels under a THIN text layer (an
  // 8-character vector title): no sheet and no listing read reaches the model.
  const r = await review(await thinPlanSet(), {});
  run("13s. FAIL CLOSED: no meter given, a thin-text picture sheet → no request of any kind reaches the model", r.sent.length === 0, json(r.sent.map((c) => c.label)));
  const said = r.report.findings.find((f) => f.id === "ai.review.incomplete");
  run("13s. the report says why the AI review did not run", !!said && /AI review not run \(rule 2\)/.test(said.message) && /no usable text layer/.test(said.message), json(said?.message ?? null));
}
{
  // 14s: MUST-PASS: an address, a phone, a zip, a record number after a bare METER, and the word SAID,
  // with no meter given → the AI pass runs with the sheets.
  const r = await review(await overfirePlanSet(), {});
  run("14s. MUST-PASS: no meter given, numbers that are not ids after a bare METER, and SAID → the AI pass runs with the sheets",
    r.general.length === 1 && r.general[0].images.length > 0 && !r.report.findings.some((f) => f.id === "ai.review.incomplete"), json({ general: r.general.map((c) => c.images.length), sent: r.sent.map((c) => c.label) }));
}

server.close();
if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log("\nvisionWithheldNoValue: all checks passed");
process.exit(0);
