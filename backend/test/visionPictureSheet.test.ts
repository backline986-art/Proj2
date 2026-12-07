// RULE 2: A MOSTLY-PICTURE SHEET ON A JOB THAT SAVED NO VALUE OF A KIND ITS PLAN PRINTS (#622).
//
// Part B made every id the plan's TEXT prints a known value, so the mask paints it wherever a sheet's
// text layer prints it, and lifted Part A's project-wide refusal for a label whose id is readable. A
// copy of that id DRAWN IN THE PIXELS of a raster sheet (a one-line pasted in as a picture, under a
// vector title of 40+ characters) is out of the mask's reach, and that sheet went as the plain render
// (the prover's case E). visionSheetGate is the one per-sheet answer now: a mostly-picture sheet
// (scannedPlanSet.imageOnlyPages) is not sent while the plan prints a label of a kind the project
// saved no value of (projectSecrets.printedKindsNotSaved).
//
// Through the REAL provider against a loopback stub of the Messages API, projects through the real
// write path (createProject, saveProjectDocument). Invented numbers only. Pins:
//   E. meter blank, page 1's text prints "UTILITY METER #G…", page 2 is a picture showing it again
//      under a long vector title: the reviewer pass sends NO image of page 2 and says why; the
//      standalone review sends page 1 (masked) and never page 2.
//   F. MUST-PASS: the same plan, the meter SAVED → page 2 goes as before (unchanged by this arm).
//   G. named residual: no label in any text (the id only in pixels) → page 2 goes as before.
//   T. MUST-PASS: meter blank, the label printed, page 2 a TEXT sheet (150+ letters of its own) with
//      a raster inset → page 2 still goes.
//   H. a 4-page set with a repeated title block: the title-block-only picture sheet is refused, the
//      text sheets are not.
//   U. units: printedKindsNotSaved (read, masked, held, none); the raster count failing fails closed;
//      the listing read withholds a picture page through the same gate.
// Run: tsx backend/test/visionPictureSheet.test.ts
import "./_isolate";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { createCanvas } from "@napi-rs/canvas";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-picture-sheet-test-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
process.env.SKIP_CODE_RESEARCH = "1";
process.env.CLIENT_NOTIFICATIONS = "off";
process.env.ANTHROPIC_API_KEY = "sk-ant-stub-key-not-real-0000";
delete process.env.MODEL_PAYLOAD_SCAN_STRICT;

let failures = 0;
const run = (label: string, ok: boolean, detail = "") => {
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label} ${detail}`); }
};

const captured: Array<{ images: Buffer[]; text: string }> = [];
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
        const src = b.source as { data?: string } | undefined;
        if (b.type === "image" && src?.data) images.push(Buffer.from(src.data, "base64"));
        else text += JSON.stringify(b);
      }
    }
    captured.push({ images, text });
    const general = /plans examiner|PRE-REVIEW/.test(text);
    const answer = general ? { findings: [], summary: "stub", confidence: "low", notes: "" } : { present: false, confidence: "low", observed: "", missing: "" };
    const message = { id: "m", type: "message", role: "assistant", model: "claude-opus-5", content: [{ type: "text", text: JSON.stringify(answer), citations: null }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    if (!body.stream) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(message)); return; }
    const ev = (t: string, d: unknown) => `event: ${t}\ndata: ${JSON.stringify(d)}\n\n`;
    let out = ev("message_start", { type: "message_start", message: { ...message, content: [], stop_reason: null } });
    out += ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "", citations: null } });
    out += ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: JSON.stringify(answer) } });
    out += ev("content_block_stop", { type: "content_block_stop", index: 0 });
    out += ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
    out += ev("message_stop", { type: "message_stop" });
    res.writeHead(200, { "content-type": "text/event-stream" }); res.end(out);
  });
});

const METER = "G66612340"; // invented

function picturePng(lines: string[]): Buffer {
  const cv = createCanvas(1600, 1040);
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, 1600, 1040); ctx.fillStyle = "#000"; ctx.font = "44px sans-serif";
  lines.forEach((l, i) => ctx.fillText(l, 60, 120 + i * 140));
  return cv.toBuffer("image/png");
}

/** Page 1: a text sheet (its text prints the meter label + id when `label`). Page 2: a picture that
 *  draws the id, under a long vector title; `textRich` adds 150+ letters of its own text. */
async function twoPageSet(label: boolean, textRich = false): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([1224, 792]);
  p1.drawText("PV-1 SITE PLAN  100 TEST ST ANYTOWN OR  ROOF MOUNTED PHOTOVOLTAIC SYSTEM 7.6 KW DC", { x: 40, y: 740, size: 12, font });
  p1.drawText(label ? `(E) UTILITY METER #${METER} ON SOUTH WALL, AC DISCONNECT WITHIN 10 FT` : "(E) UTILITY METER ON SOUTH WALL, AC DISCONNECT WITHIN 10 FT", { x: 40, y: 700, size: 12, font });
  const png = await doc.embedPng(picturePng(["SINGLE LINE DIAGRAM", `(E) UTILITY METER #${METER}`, "MAIN BREAKER 200A  BUS 225A  PV BREAKER 40A"]));
  const p2 = doc.addPage([1224, 792]);
  p2.drawImage(png, textRich ? { x: 700, y: 400, width: 500, height: 330 } : { x: 0, y: 40, width: 1224, height: 752 });
  p2.drawText("PV-3 ONE-LINE DIAGRAM  100 TEST ST ANYTOWN OR  SHEET 3 OF 5  ONE LINE DIAGRAM MAIN BREAKER PV BREAKER", { x: 40, y: 14, size: 10, font });
  if (textRich) {
    const notes = [
      "GENERAL ELECTRICAL NOTES: ALL CONDUCTORS COPPER THWN-2 RATED 90 DEGREES C WET LOCATIONS",
      "INVERTER OUTPUT CIRCUIT CONDUCTORS SIZED AT 125 PERCENT OF CONTINUOUS OUTPUT CURRENT",
      "GROUNDING ELECTRODE CONDUCTOR CONTINUOUS AND IRREVERSIBLY SPLICED PER NEC 250.64",
      "RAPID SHUTDOWN INITIATOR LOCATED ADJACENT TO THE SERVICE DISCONNECTING MEANS",
    ];
    notes.forEach((n, i) => p2.drawText(n, { x: 40, y: 360 - i * 20, size: 10, font }));
  }
  return Buffer.from(await doc.save());
}

/** Four sheets sharing a title block; sheet 3 is title block + a full-page picture of the meter. */
async function fourPageSet(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const title = "ACME SOLAR DESIGN  100 TEST ST ANYTOWN OR  PROJECT 7.6 KW DC ROOF MOUNT  DRAWN BY JD";
  const bodies = [
    `PV-1 SITE PLAN  (E) UTILITY METER #${METER} ON SOUTH WALL  ARRAY ON SOUTH ROOF  FIRE SETBACK 36 IN FROM RIDGE  AC DISCONNECT WITHIN 10 FT OF METER  DRIVEWAY ACCESS`,
    "PV-2 ROOF PLAN  RAFTERS 2X6 AT 24 IN OC  ATTACHMENTS AT 48 IN OC MAX  RIDGE SETBACK 18 IN  PATHWAYS 36 IN EAVE TO RIDGE  MODULE LAYOUT PER STRING TABLE",
    "",
    "PV-4 ELECTRICAL NOTES  CONDUCTORS COPPER THWN-2  GROUNDING PER NEC 250  RAPID SHUTDOWN PER NEC 690.12  LABELS PER NEC 690.54  INVERTER LISTED UL 1741",
  ];
  const png = await doc.embedPng(picturePng(["SINGLE LINE DIAGRAM", `(E) UTILITY METER #${METER}`]));
  bodies.forEach((b, i) => {
    const p = doc.addPage([1224, 792]);
    p.drawText(title, { x: 40, y: 14, size: 10, font });
    if (i === 2) p.drawImage(png, { x: 0, y: 40, width: 1224, height: 752 });
    else p.drawText(b, { x: 40, y: 700, size: 10, font });
  });
  return Buffer.from(await doc.save());
}

async function main() {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
  const { createProject } = await import("../src/repository");
  const { saveProjectDocument } = await import("../src/projectDocuments");
  const { findPlanSetPdf, renderPdfPageToPng, renderPdfPageForVision } = await import("../src/pageImages");
  const { applyVisionToReviewerReport } = await import("../src/reviewerVision");
  const { runStandaloneReview } = await import("../src/reviewSubject");
  const { ClaudeLLMProvider } = await import("../src/llm");
  const { printedKindsNotSaved } = await import("../src/projectSecrets");
  const { visionSheetGate, TEXTLESS_PAGE_WHY } = await import("../src/visionSheetGate");
  const { readImageSheetListings } = await import("../src/imageSheetListings");
  const { extractPdfPages } = await import("../src/batchImport");
  const db = await openDatabase();
  const llm = new ClaudeLLMProvider("sk-ant-stub-key-not-real-0000");

  let n = 0;
  const projectWith = async (pdf: Buffer, meter = "") => {
    n++;
    const p = createProject(db, { owner: `Picture Owner ${n}`, street: `${n} Picture Way`, city: "Anytown", state: "OR", zip: "97401", ahj: "Picture City", utility: "Picture Power", dcKw: "7.6", meter } as never).project;
    saveProjectDocument(db, p.id, { docType: "plan_set", filename: `picture-${n}.pdf`, contentType: "application/pdf", buffer: pdf, source: "upload" });
    for (let i = 0; i < 100; i++) {
      const row = db.get<{ extracted_text: string }>("SELECT extracted_text FROM project_documents WHERE project_id = ?", [p.id]);
      if (row?.extracted_text) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    return p;
  };
  const FINDING = { id: "city.plan.sld-weak", severity: "warning", category: "plan_set", title: "One-line diagram detail weak", message: "The SLD could not be confirmed from the text.", cityFeedback: "Provide a one-line diagram.", designTeamAction: "Add the one-line.", evidenceNeeded: ["One-line diagram with the main breaker and PV breaker"], codeReferences: [], installerCallout: false };
  const report = (projectId: string) => ({ projectId, generatedAt: new Date().toISOString(), matchedProcessProfile: null, findings: [FINDING], installerCallouts: [], finalSubmitGate: { mustShowAhjPreviewWindow: true, finalSubmitButtonAloneIsEnough: false, requirements: [] } });
  const reviewerPass = async (pdf: Buffer, meter: string, page: number) => {
    const p = await projectWith(pdf, meter);
    const plain = await renderPdfPageToPng(findPlanSetPdf(db, p.id)!, page);
    const from = captured.length;
    const res = await applyVisionToReviewerReport(db, llm, report(p.id) as never);
    const imgs = captured.slice(from).flatMap((c) => c.images);
    return { sentPlain: imgs.filter((i) => i.equals(plain)).length, images: imgs.length, note: String(res.findings[0].visionVerification?.note ?? ""), severity: res.findings[0].severity };
  };
  const standalone = async (pdf: Buffer, meter: string) => {
    const file = path.join(tmpDir, `standalone-${++n}.pdf`);
    fs.writeFileSync(file, pdf);
    const p2 = await renderPdfPageForVision(file, 2, [METER], 1.4);
    const p1 = await renderPdfPageForVision(file, 1, [METER], 1.4);
    const from = captured.length;
    await runStandaloneReview(db, DEFAULT_ORG_ID, { workType: "solar_pv_residential", state: "OR", ahj: "Picture City", utility: "Picture Power", applicant: { name: "Picture Applicant", address: "1 Picture Way", city: "Anytown", zip: "97401" }, system: { sizeDcKw: 7.6 }, fields: meter ? { meterNumber: meter } : {} } as never, { buffer: pdf, filename: "picture.pdf" } as never, { llm } as never);
    const imgs = captured.slice(from).flatMap((c) => c.images);
    return { page2: p2.ok ? imgs.filter((i) => i.equals(p2.png)).length : -1, page1: p1.ok ? imgs.filter((i) => i.equals(p1.png)).length : -1, images: imgs.length };
  };

  console.log("E. meter blank, label + id in page 1's text, the id drawn again on picture page 2");
  const withLabel = await twoPageSet(true);
  const e = await reviewerPass(withLabel, "", 2);
  run("reviewer pass: page 2's plain render is never sent", e.sentPlain === 0, JSON.stringify(e));
  run("reviewer pass: the finding says page 2 is mostly a picture and the meter is not saved", /Not sent to vision \(page 2\): the page is mostly a picture and the plan prints a meter number that is not saved/.test(e.note), e.note);
  run("reviewer pass: the finding keeps its severity", e.severity === "warning", e.severity);
  const es = await standalone(withLabel, "");
  run("standalone review: page 2 is never sent", es.page2 === 0, JSON.stringify(es));
  run("standalone review: page 1 still goes, masked (the AI pass runs)", es.page1 === 1, JSON.stringify(es));

  console.log("F. MUST-PASS: the same plan with the meter SAVED");
  const f = await reviewerPass(withLabel, METER, 2);
  run("reviewer pass: page 2 goes as before", f.sentPlain === 1, JSON.stringify(f));
  const fs2 = await standalone(withLabel, METER);
  run("standalone review: page 2 goes as before", fs2.page2 === 1, JSON.stringify(fs2));

  console.log("G. named residual: no label in any text, the id only in pixels");
  const g = await reviewerPass(await twoPageSet(false), "", 2);
  run("reviewer pass: page 2 goes as before (no text says a number exists; OCR is #696 part 2)", g.sentPlain === 1, JSON.stringify(g));

  console.log("T. MUST-PASS: meter blank, label printed, page 2 a text sheet with a raster inset");
  const t = await reviewerPass(await twoPageSet(true, true), "", 2);
  run("reviewer pass: the text sheet still goes", t.images >= 1 && !/mostly a picture/.test(t.note), JSON.stringify(t));

  console.log("H. four sheets with a shared title block");
  const four = await fourPageSet();
  const fourFile = path.join(tmpDir, "four.pdf");
  fs.writeFileSync(fourFile, four);
  const fourPages = await extractPdfPages(fourFile, 10);
  const hGate = await visionSheetGate(four, fourPages, printedKindsNotSaved(fourPages, { meterNumber: "" }));
  run("the title-block-only picture sheet (3) is refused", /mostly a picture/.test(hGate.why(3) ?? ""), String(hGate.why(3)));
  run("the text sheets (1, 2, 4) are not", [1, 2, 4].every((p) => hGate.why(p) === null), JSON.stringify([1, 2, 4].map((p) => hGate.why(p))));
  const hSaved = await visionSheetGate(four, fourPages, printedKindsNotSaved(fourPages, { meterNumber: METER }));
  run("with the meter saved, sheet 3 is not refused by this arm", hSaved.why(3) === null, String(hSaved.why(3)));

  console.log("U. units");
  run("a read id counts", printedKindsNotSaved([`UTILITY METER #${METER}`], {}).join() === "meter");
  run("an already-masked value counts (an id exists)", printedKindsNotSaved(["UTILITY METER #[number withheld]"], {}).join() === "meter");
  run("a saved value of the kind answers no", printedKindsNotSaved([`UTILITY METER #${METER}`], { meterNumber: "55512340099" }).length === 0);
  run("per kind: a saved account does not cover a printed meter", printedKindsNotSaved([`UTILITY METER #${METER}`], { accountNumber: "7777123456" }).join() === "meter");
  run("no label printed → none (a zip, a phone, a rating)", printedKindsNotSaved(["100 TEST ST ANYTOWN OR 97401  PHONE 503-555-0142  MAIN BREAKER 200A"], {}).length === 0);
  const brokenGate = await visionSheetGate(Buffer.from("%PDF-1.7 truncated"), ["PV-3 ONE-LINE DIAGRAM 100 TEST ST ANYTOWN OR SHEET 3 OF 5"], ["meter"]);
  run("the raster cannot be counted → a low-body page is refused (fails closed)", /mostly a picture/.test(brokenGate.why(1) ?? ""), String(brokenGate.why(1)));
  const noKindGate = await visionSheetGate(Buffer.from("%PDF-1.7 truncated"), ["PV-3 ONE-LINE DIAGRAM 100 TEST ST ANYTOWN OR SHEET 3 OF 5"], []);
  run("no unsaved kind → only the textless arm applies", noKindGate.why(1) === null && noKindGate.why(2) === TEXTLESS_PAGE_WHY);
  const fakeLlm = { visionExtract: async () => ({ listings: [] }) };
  const listing = await readImageSheetListings(fakeLlm as never, four, fourPages, { want: { module: true, racking: true }, secrets: [METER], sheetGate: hGate });
  run("the listing read withholds the picture sheet through the same gate", !listing.read.includes(3) && listing.skipped.some((s) => s.page === 3 && /mostly a picture/.test(s.reason)), JSON.stringify(listing.skipped));
  run("the listing coverage note says page 3 was not read and why", /Not read: .*3 \(withheld: the page is mostly a picture/.test(listing.coverage), listing.coverage);

  console.log("S. the spec-page index (buildUtilityPackage → readUndecidedSpecPages), reached at staging");
  const { buildUtilityPackage } = await import("../src/docSplitter");
  const { readUndecidedSpecPages } = await import("../src/scannedPlanSet");
  const specSet = async (thinTitle: boolean): Promise<Buffer> => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const company = thinTitle ? "PV-6 EQUIPMENT SPECS" : "SYNTH SOLAR CO  123 FIXTURE RD  LOS LUNAS NEW MEXICO";
    const sheets: Array<{ lines: string[]; image?: boolean }> = [
      { lines: ["COVER SHEET", "SHEET INDEX", "CS-1 COVER SHEET", "E-1 ELECTRICAL LINE DIAGRAM", "S-1 SPEC SHEET", "S-2 SPEC SHEET", "S-3 SPEC SHEET", "SHEET NUMBER: CS-1"] },
      { lines: [company, "SHEET NAME: ELECTRICAL LINE DIAGRAM", "SHEET NUMBER: E-1", "MICROINVERTER BRANCH CIRCUIT", `(E) UTILITY METER #${METER}`] },
      { lines: [company, "S-1"], image: true }, { lines: [company, "S-2"], image: true }, { lines: [company, "S-3"], image: true },
    ];
    const png = await doc.embedPng(picturePng(["MODULE DATASHEET", `(E) UTILITY METER #${METER}`]));
    for (const s of sheets) {
      const page = doc.addPage([1224, 792]);
      if (s.image) page.drawImage(png, { x: 40, y: 120, width: 760, height: 620 });
      s.lines.forEach((line, i) => page.drawText(line, { x: 820, y: 740 - i * 20, size: 8, font }));
    }
    return Buffer.from(await doc.save());
  };
  const specLlm = () => {
    const shown: number[][] = [];
    return { shown, async classifyPlanPages(input: { pageImages: Array<{ page: number }> }) {
      shown.push(input.pageImages.map((p) => p.page));
      return { pages: input.pageImages.map((p) => ({ page: p.page, sheet: "", title: "", kind: "module_spec" })) };
    } };
  };
  const specProject = async (pdf: Buffer, meter: string) => {
    n++;
    const p = createProject(db, { owner: `Spec Owner ${n}`, street: `${n} Spec Way`, city: "Los Lunas", state: "NM", zip: "87031", ahj: "Village of Fixture", utility: "PNM", dcKw: "7.2", meter } as never).project;
    saveProjectDocument(db, p.id, { docType: "plan_set", filename: `spec-${n}.pdf`, contentType: "application/pdf", buffer: pdf, source: "upload" });
    return p.id;
  };
  const realSpecSet = await specSet(false);
  const blankLlm = specLlm();
  const blankPkg = await buildUtilityPackage(db, await specProject(realSpecSet, ""), "permit", { llm: blankLlm });
  run("meter blank, the plan prints it: no picture spec page is shown to the index", blankLlm.shown.flat().length === 0, JSON.stringify(blankLlm.shown));
  run("…the pages are listed as withheld, and stay undecided for a person", JSON.stringify(blankPkg.specPagesWithheld) === JSON.stringify([3, 4, 5]) && blankPkg.undecidedSpecPages.length === 3, JSON.stringify({ w: blankPkg.specPagesWithheld, u: blankPkg.undecidedSpecPages }));
  const savedLlm = specLlm();
  await buildUtilityPackage(db, await specProject(realSpecSet, METER), "permit", { llm: savedLlm });
  run("MUST-PASS: the meter saved → the index reads the spec pages as before", JSON.stringify(savedLlm.shown) === JSON.stringify([[3, 4, 5]]), JSON.stringify(savedLlm.shown));
  const thin = await specSet(true);
  const thinFile = path.join(tmpDir, "thin-spec.pdf");
  fs.writeFileSync(thinFile, thin);
  const thinPages = await extractPdfPages(thinFile, 10);
  for (const [label, meter] of [["blank", ""], ["saved", METER]] as const) {
    const l = specLlm();
    const r = await readUndecidedSpecPages(l, thin, [3, 4, 5], thinPages, { secrets: meter ? [meter] : [] });
    run(`a spec page whose only text is "PV-6 EQUIPMENT SPECS S-1" (under 40) is never shown, meter ${label}`, l.shown.flat().length === 0 && JSON.stringify(r.withheld) === JSON.stringify([3, 4, 5]), JSON.stringify({ shown: l.shown, r }));
  }

  server.close();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* the db handle may still hold it on Windows */ }
  console.log(failures ? `\n${failures} FAILED` : "\nvisionPictureSheet: all passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
