// RULE 2 FOR A CACHED VISION VERDICT READ BACK (#622).
//
// Part B scrubs a verdict BEFORE it is cached, with the values the project holds at that moment. A
// row written earlier (before that fix, or before the number was known — the model quoted an
// unlabelled number off the sheet, and the meter was saved afterwards) was returned as stored, and the
// gate's read path (applyCachedVisionVerdicts → the staff view, the packet) showed the number. readCache
// now scrubs on the way out with what the project holds NOW, and writes nothing back.
// Real write path: createProject, saveProjectDocument, the real vision pass (applyVisionToReviewerReport
// through the real provider to a loopback stub) writes the row, updateProject saves the meter.
// Invented numbers only. Run: tsx backend/test/visionCacheScrubOnRead.test.ts
import "./_isolate";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-cache-scrub-test-"));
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

const TAG = "55512340099"; // invented: what the model quotes off the sheet, later saved as the meter
const ANSWER = { present: true, confidence: "high", observed: `one-line shown; the device tag reads ${TAG} beside the main breaker`, missing: "" };
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(raw); } catch { /* keep {} */ }
    const message = { id: "m", type: "message", role: "assistant", model: "claude-opus-5", content: [{ type: "text", text: JSON.stringify(ANSWER), citations: null }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    if (!body.stream) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(message)); return; }
    const ev = (t: string, d: unknown) => `event: ${t}\ndata: ${JSON.stringify(d)}\n\n`;
    let out = ev("message_start", { type: "message_start", message: { ...message, content: [], stop_reason: null } });
    out += ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "", citations: null } });
    out += ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: JSON.stringify(ANSWER) } });
    out += ev("content_block_stop", { type: "content_block_stop", index: 0 });
    out += ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
    out += ev("message_stop", { type: "message_stop" });
    res.writeHead(200, { "content-type": "text/event-stream" }); res.end(out);
  });
});

async function main() {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { openDatabase } = await import("../src/db");
  const { createProject, updateProject } = await import("../src/repository");
  const { saveProjectDocument } = await import("../src/projectDocuments");
  const { applyVisionToReviewerReport, applyCachedVisionVerdicts } = await import("../src/reviewerVision");
  const { ClaudeLLMProvider } = await import("../src/llm");
  const db = await openDatabase();

  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([1224, 792]);
  ["PV-3 ONE-LINE DIAGRAM  100 TEST ST ANYTOWN OR  ROOF MOUNTED PHOTOVOLTAIC SYSTEM 7.6 KW DC",
    "SINGLE LINE DIAGRAM  MAIN BREAKER 200A  BUS 225A  PV BREAKER 40A  INVERTER OUTPUT 32A",
    "CONDUCTORS COPPER THWN-2  GROUNDING PER NEC 250  RAPID SHUTDOWN PER NEC 690.12"].forEach((l, i) => page.drawText(l, { x: 40, y: 740 - i * 20, size: 12, font }));
  const pdf = Buffer.from(await doc.save());

  const p = createProject(db, { owner: "Cache Owner", street: "1 Cache Way", city: "Anytown", state: "OR", zip: "97401", ahj: "Cache City", utility: "Cache Power", dcKw: "7.6" } as never).project;
  saveProjectDocument(db, p.id, { docType: "plan_set", filename: "cache.pdf", contentType: "application/pdf", buffer: pdf, source: "upload" });
  for (let i = 0; i < 100; i++) {
    const row = db.get<{ extracted_text: string }>("SELECT extracted_text FROM project_documents WHERE project_id = ?", [p.id]);
    if (row?.extracted_text) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const FINDING = { id: "city.plan.sld-weak", severity: "warning", category: "plan_set", title: "One-line diagram detail weak", message: "The SLD could not be confirmed from the text.", cityFeedback: "Provide a one-line diagram.", designTeamAction: "Add the one-line.", evidenceNeeded: ["One-line diagram with the main breaker and PV breaker"], codeReferences: [], installerCallout: false };
  const report = () => ({ projectId: p.id, generatedAt: new Date().toISOString(), matchedProcessProfile: null, findings: [FINDING], installerCallouts: [], finalSubmitGate: { mustShowAhjPreviewWindow: true, finalSubmitButtonAloneIsEnough: false, requirements: [] } });

  await applyVisionToReviewerReport(db, new ClaudeLLMProvider("sk-ant-stub-key-not-real-0000"), report() as never);
  const stored = db.get<{ verdict: string }>("SELECT verdict FROM reviewer_vision_cache WHERE project_id = ?", [p.id])?.verdict ?? "";
  run("setup: the pass cached a verdict quoting the (then unknown) number", stored.includes(TAG), stored.slice(0, 160));
  const before = JSON.stringify(applyCachedVisionVerdicts(db, report() as never).findings);
  run("setup: before the meter is saved, the read path shows it (nothing says it is a secret)", before.includes(TAG));

  // The project's values cannot be read (a table that fails): the verdict counts, its words are not shown.
  db.run("ALTER TABLE corrections RENAME TO corrections_unreadable_for_test");
  try {
    const blind = applyCachedVisionVerdicts(db, report() as never);
    const v = blind.findings[0].visionVerification;
    run("values unreadable: the cached words are not shown (fails closed)", !JSON.stringify(blind.findings).includes(TAG) && v?.observed === "" && /could not be read/.test(String(v?.note)), JSON.stringify(v).slice(0, 300));
    run("…the verdict itself still counts (checked)", v?.checked === true);
  } finally {
    db.run("ALTER TABLE corrections_unreadable_for_test RENAME TO corrections");
  }

  updateProject(db, p.id, { meter: TAG } as never);
  const after = applyCachedVisionVerdicts(db, report() as never);
  const shown = JSON.stringify(after.findings);
  run("the meter saved: the cached verdict read back no longer shows the number", !shown.includes(TAG), shown.slice(0, 300));
  run("…the verdict still applies (checked, the observation kept without the digits)", after.findings[0].visionVerification?.checked === true && /device tag reads/.test(String(after.findings[0].visionVerification?.observed ?? "")), shown.slice(0, 300));
  const still = db.get<{ verdict: string }>("SELECT verdict FROM reviewer_vision_cache WHERE project_id = ?", [p.id])?.verdict ?? "";
  run("the read writes nothing back (the row is as stored)", still === stored);

  server.close();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* the db handle may still hold it on Windows */ }
  console.log(failures ? `\n${failures} FAILED` : "\nvisionCacheScrubOnRead: all passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
