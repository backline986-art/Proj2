// RULE 2 — A METER / ACCOUNT / UTILITY ID THE PLAN PRINTS IS A KNOWN VALUE, AND ONE PREDICATE ANSWERS
// "IS THIS A PRINTED ID" AT EVERY DOOR (#622 part B).
//
// Before: the image mask and most text scrubs were keyed on the project's SAVED account/meter, so a
// job whose meter was withheld at intake, never read, or saved as a different number than the plan
// prints held nothing to key on; the model door's own pattern passed a letter-prefixed id, a dash
// after the label, "METER NO. <digits>" once the digest split it on ".", MTR #, METER S/N; the
// correction notice kept a grouped id whole; the correction agent forwarded the agency's letter and
// the portal record verbatim; the intake answer sample masked only contiguous runs.
//
// Pins, with invented numbers only:
//   1. THE LAYOUT SET (the #622 trace's L1-L6, its 18-form scan matrix, the corpus shapes, ids with a
//      rating or a small number after them): every id is READ as printed, REDACTED in place (label
//      kept) and ADOPTED as a known value; the model door with no value known redacts it.
//   2. MUST-NOT: a zip, a wattage, a phone number, a permit or record number, an address number, a
//      breaker or bus rating, a date — never read, never redacted, never adopted, alone or beside an id.
//   3. NEVER NARROWER THAN THE OLD DOOR: every character the old door pattern redacted is still
//      redacted, except the named not-an-id cases after a bare word (a phone or zip after ACCOUNT, SAID).
//   4. A BLANK-METER JOB PER SHAPE, made through the real write path (createProject +
//      saveProjectDocument), through each builder: the door's known values, the design digest, the
//      planner/verifier field map, the reviewer evidence, the image mask (by MASK REGION COUNT, against
//      the saved-values-only control), the vision pass and its cache, the correction agent's three
//      carriers (strict door: the builder must leave it nothing to redact), draftResponse, and the
//      door's context lookup. The must-not numbers survive every builder byte for byte.
//   5. INTAKE: the saved narratives carry no reading the door withheld (placeIntakeJob, real door).
//   6. The intake answer sample (a log line) keeps no id in any shape.
//   7. The correction notice's excerpt masks the WHOLE id.
// Run: tsx backend/test/printedSecretKnownValues.test.ts
import "./_isolate"; // FIRST: runs in a temp cwd so docs never land in the repo's backend/data
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "printed-known-test-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
process.env.SKIP_CODE_RESEARCH = "1";
process.env.ANTHROPIC_API_KEY = "sk-ant-stub-key-not-real-0000";
delete process.env.EMAIL_INTAKE_ADDRESS;
const STRICT = process.env.MODEL_PAYLOAD_SCAN_STRICT;
const strict = (on: boolean) => { if (on) process.env.MODEL_PAYLOAD_SCAN_STRICT = "1"; else delete process.env.MODEL_PAYLOAD_SCAN_STRICT; };

let failures = 0;
let passed = 0;
const run = (label: string, ok: boolean, detail = "") => {
  if (ok) { passed++; console.log(`  ok   - ${label}`); }
  else { failures++; console.error(`  FAIL - ${label} ${detail}`); }
};
const json = (v: unknown) => JSON.stringify(v);

// --- the stub Messages API (answers every model call; records every request body) --------------------
interface Captured { images: Buffer[]; text: string; tools: boolean }
const captured: Captured[] = [];
let visionQuote = "";
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(raw); } catch { /* keep {} */ }
    const images: Buffer[] = [];
    let text = JSON.stringify(body.system ?? "");
    let hasToolResult = false;
    for (const m of (body.messages as Array<{ content: unknown }> | undefined) ?? []) {
      if (typeof m.content === "string") { text += m.content; continue; }
      for (const b of (m.content as Array<Record<string, unknown>>) ?? []) {
        const src = b.source as { type?: string; data?: string } | undefined;
        if (b.type === "image" && src?.type === "base64" && src.data) images.push(Buffer.from(src.data, "base64"));
        else text += JSON.stringify(b);
        if (b.type === "tool_result") hasToolResult = true;
      }
    }
    const tools = Array.isArray(body.tools) && body.tools.length > 0;
    captured.push({ images, text, tools });
    // A tool agent's first turn asks for the three carriers; its next turn ends.
    const askTools = tools && !hasToolResult;
    const answerText = images.length
      ? JSON.stringify({ present: false, confidence: "low", observed: visionQuote, missing: "" })
      : JSON.stringify({ draft: "Draft reply.", confidence: 0.5, findings: [], summary: "ok", notes: "" });
    const content = askTools
      ? ["get_correction", "get_portal_record_text", "get_project_summary"].map((name, i) => ({ type: "tool_use", id: `toolu_${i}`, name, input: {} }))
      : [{ type: "text", text: answerText, citations: null }];
    const stop = askTools ? "tool_use" : "end_turn";
    const message = { id: "msg_stub", type: "message", role: "assistant", model: "claude-opus-5", content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 10 } };
    if (!body.stream) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(message)); return; }
    const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    let out = ev("message_start", { type: "message_start", message: { ...message, content: [], stop_reason: null } });
    content.forEach((block, index) => {
      if (block.type === "tool_use") {
        out += ev("content_block_start", { type: "content_block_start", index, content_block: { ...block, input: {} } });
        out += ev("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: "{}" } });
      } else {
        out += ev("content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "", citations: null } });
        out += ev("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: (block as { text: string }).text } });
      }
      out += ev("content_block_stop", { type: "content_block_stop", index });
    });
    out += ev("message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 10 } });
    out += ev("message_stop", { type: "message_stop" });
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(out);
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const PS = await import("../src/projectSecrets");
const { scanText, scanModelRequest } = await import("../src/modelPayloadScan");
const { runWithLlmContext } = await import("../src/llmAccounting");
const { createProject, getProjectDetail, addManualCorrection } = await import("../src/repository");
const { saveProjectDocument } = await import("../src/projectDocuments");
const { findPlanSetPdf, renderPdfPageForVision, renderPdfPageToPng } = await import("../src/pageImages");
const { applyVisionToReviewerReport } = await import("../src/reviewerVision");
const { designNotesDigest, buildPortalPlanner } = await import("../src/autoLearn");
const { allProjectEvidenceText } = await import("../src/projectEvidence");
const { triageCorrection } = await import("../src/correctionAgent");
const { ClaudeLLMProvider, LlmUnreadableResponseError } = await import("../src/llm");
const { placeIntakeJob, intakeClientInOrg } = await import("../src/emailIntake");
const { createClient } = await import("../src/clients");
const { buildCorrectionNotice } = await import("../src/correctionNotice").catch(() => ({ buildCorrectionNotice: null as never }));

const db = await openDatabase();
const llm = new ClaudeLLMProvider("sk-ant-stub-key-not-real-0000");

// An id is "on" a text when its digits are there in order with at most three non-digits between
// them (separators, a letter written inside it) and no digit right before or after.
const digitsOf = (s: string) => s.normalize("NFKC").replace(/\D/g, "");
const carries = (text: string, id: string) => {
  const d = digitsOf(id);
  return new RegExp(`(?<![0-9０-９])${d.split("").map((c) => `[${c}${String.fromCharCode(0xff10 + Number(c))}]`).join("[^0-9０-９]{0,3}")}(?![0-9０-９])`).test(text);
};

// ── 1. THE LAYOUT SET ─────────────────────────────────────────────────────────────────────────────────
type Kind = "meter" | "account" | "utility-id";
const LAYOUTS: Array<{ key: string; text: string; id: string; kind: Kind }> = [
  // The trace's own layouts.
  { key: "L1", text: "(E) UTILITY METER # 55512340099 ON SOUTH WALL", id: "55512340099", kind: "meter" },
  { key: "L5", text: "(E) UTILITY METER #44 512 340 ON SOUTH WALL", id: "44 512 340", kind: "meter" },
  { key: "L2", text: "(E) UTILITY METER #G66612340 ON SOUTH WALL", id: "G66612340", kind: "meter" },
  { key: "L3", text: "(E) UTILITY METER# - 777 123 400 ON SOUTH WALL", id: "777 123 400", kind: "meter" },
  { key: "L4", text: "(E) UTILITY METER #88812XA340 ON SOUTH WALL", id: "88812XA340", kind: "meter" },
  { key: "L6", text: "METER NO. 55512340099. MAIN PANEL 200A", id: "55512340099", kind: "meter" },
  // The scan matrix's other forms (the label-row-over-value-row table is pinned apart: no id is read).
  { key: "M-bare-dash", text: "(E) UTILITY METER - 77712340 ON SOUTH WALL", id: "77712340", kind: "meter" },
  { key: "M-prefix-grouped", text: "METER NUMBER: G 666 123 40 (E) SERVICE", id: "G 666 123 40", kind: "meter" },
  { key: "M-no-qualifier", text: "(E) UTILITY METER 55512340099 ON SOUTH WALL", id: "55512340099", kind: "meter" },
  { key: "M-MTR", text: "(E) MTR # 55512340099 ON SOUTH WALL", id: "55512340099", kind: "meter" },
  { key: "M-line-break", text: "METER NO.\n55512340099\nMAIN PANEL 200A", id: "55512340099", kind: "meter" },
  { key: "M-S/N", text: "METER S/N 55512340099", id: "55512340099", kind: "meter" },
  { key: "M-fullwidth", text: "(E) UTILITY METER #５５５１２３４００９９", id: "５５５１２３４００９９", kind: "meter" },
  { key: "M-account", text: "UTILITY ACCOUNT # 1234567890", id: "1234567890", kind: "account" },
  { key: "M-account-dash", text: "ACCOUNT NUMBER - 1234567890", id: "1234567890", kind: "account" },
  { key: "M-acct-prefix", text: "ACCT: A1234-567890", id: "A1234-567890", kind: "account" },
  { key: "M-customer", text: "CUSTOMER NO. 1234567890", id: "1234567890", kind: "account" },
  { key: "M-premise", text: "PREMISE ID 1234567890", id: "1234567890", kind: "utility-id" },
  // Corpus shapes (digits invented) and what follows an id on a real sheet.
  { key: "C-meter-id-hash", text: "(N) METER ID: # 123 456 789 BI-DIRECTIONAL", id: "123 456 789", kind: "meter" },
  { key: "C-meter-no-dash", text: "UTILITY METER NO: - 12345678", id: "12345678", kind: "meter" },
  { key: "C-comma", text: "UTILITY METER #1234567, SOUTH WALL", id: "1234567", kind: "meter" },
  { key: "C-period", text: "UTILITY METER #123456. NEW AC DISCONNECT", id: "123456", kind: "meter" },
  { key: "C-meter-no-hash", text: "EXISTING METER NO # 7654321", id: "7654321", kind: "meter" },
  { key: "R-rating-after", text: "METER # 55512340099 200A MAIN", id: "55512340099", kind: "meter" },
  { key: "R-voltage-after", text: "METER # 55512340099 240 V SERVICE", id: "55512340099", kind: "meter" },
  { key: "R-small-after", text: "METER #44 512 340 1 PH", id: "44 512 340", kind: "meter" },
  { key: "U-esi", text: "ESI ID 10443720001234567", id: "10443720001234567", kind: "utility-id" },
  { key: "U-esi-hash", text: "ESI # 10443720001234567", id: "10443720001234567", kind: "utility-id" },
  { key: "U-esi-number", text: "ESI NUMBER: 10443720001234567", id: "10443720001234567", kind: "utility-id" },
  { key: "U-sa", text: "SA # 7012345678", id: "7012345678", kind: "utility-id" },
  { key: "U-service-agreement", text: "SERVICE AGREEMENT NO. 7012345678", id: "7012345678", kind: "utility-id" },
  // Helm's probe on PR #657 (2026-12-06): four shapes the predicate still printed in full.
  { key: "H-two-qualifiers-dash-prefix", text: "METER SERIAL NUMBER: AB-1234567", id: "AB-1234567", kind: "meter" },
  { key: "H-bracket-before-hash", text: "Existing utility meter (#77665544) to remain", id: "77665544", kind: "meter" },
  { key: "H-verb-before-id", text: "Electric meter number is 55443322", id: "55443322", kind: "meter" },
  { key: "H-pod-id", text: "POD ID 1100223344", id: "1100223344", kind: "utility-id" },
  { key: "H-service-point-id", text: "Service Point ID: 6677889900", id: "6677889900", kind: "utility-id" },
  { key: "H-service-point-bare", text: "SERVICE POINT 6677889900 AT POLE", id: "6677889900", kind: "utility-id" },
  { key: "H-spid", text: "SPID 6677889900", id: "6677889900", kind: "utility-id" },
  { key: "H-pod-hash", text: "POD # 1100223344", id: "1100223344", kind: "utility-id" },
  { key: "H-point-of-delivery", text: "POINT OF DELIVERY: 1100223344", id: "1100223344", kind: "utility-id" },
  { key: "H-site-id", text: "UTILITY SITE ID 4455667788", id: "4455667788", kind: "utility-id" },
];
for (const L of LAYOUTS) {
  const hits = PS.findPrintedSecrets(L.text).filter((h) => h.id);
  run(`1. ${L.key}: the id is read as printed`, hits.some((h) => h.kind === L.kind && digitsOf(h.id!) === digitsOf(L.id)), json(hits.map((h) => `${h.kind}:${h.id}`)));
  const red = PS.redactPrintedSecretIds(L.text);
  run(`1. ${L.key}: redacted in place, label kept`, !carries(red, L.id) && /\[redacted\]/.test(red), json(red));
  const known = PS.printedSecretValues([L.text]);
  run(`1. ${L.key}: adopted as a known ${L.kind} value`, known.some((k) => k.kind === L.kind && digitsOf(k.value) === digitsOf(L.id)), json(known));
  const hitsAtDoor = new Map();
  const door = scanText(L.text, [], new Set(), hitsAtDoor);
  run(`1. ${L.key}: the model door with NO value known redacts it`, !carries(door, L.id) && hitsAtDoor.has(L.kind), json(door));
}
{
  const table = "METER NUMBER  MAIN PANEL RATING  BUS RATING\n55512340099  200A  225A";
  run("1. the label-row-over-value-row table: the label fires, no id is read or adopted (vision fails closed on it)",
    PS.printedSecretLabelKinds(table).has("meter") && PS.printedSecretValues([table]).length === 0 && PS.unheldPrintedSecretKinds([table], {}).join(",") === "meter");
  const masked = "UTILITY METER # [redacted] ON SOUTH WALL";
  run("1. a label over a value already masked is handled, never unheld", PS.unheldPrintedSecretKinds([masked], {}).length === 0 && PS.printedSecretValues([masked]).length === 0);
}

// ── 2. MUST-NOT ───────────────────────────────────────────────────────────────────────────────────────
const MUST_NOT: Array<[string, string]> = [
  ["zip", "LOCATE UTILITY METER 97401"], ["zip+4", "UTILITY METER 97401-1234"], ["zip in an address", "SITE: 12345 SW EXAMPLE ST, ANYTOWN OR 97401"],
  ["wattage", "METER 240 VAC 12345 W"], ["wattage", "SYSTEM SIZE 10800 W"], ["wattage", "INVERTER 7600 W"],
  ["phone", "UTILITY METER 503-555-0142 (24 HR)"], ["phone", "CALL BEFORE PULLING METER - 503 555 0142"], ["phone", "UTILITY METER 1-800-555-0100"],
  ["permit number", "PERMIT # BLD26-00685"], ["permit number", "PERMIT NO. 2612345"], ["record number", "UTILITY METER 2026-001665"], ["record number", "RECORD NUMBER 12345678"],
  ["address number", "(E) UTILITY METER 12345 SW TEST ST"], ["address number", "UTILITY METER 123456 NORTH EXAMPLE AVE"],
  ["rating", "MAIN BREAKER 200A"], ["rating", "BUS RATING 225A"], ["rating", "(E) UTILITY METER 200A"], ["rating", "METER 120/240V 1PH 3W"],
  ["date", "METER 2026-12-05"], ["date", "DATE 12/05/2026"],
  ["bare word", "TAKE INTO ACCOUNT 12345 SQ FT"], ["SAID", "ALL WORK SHALL COMPLY WITH SAID CODE. SAID 12345"],
  // Beside the four shapes added on PR #657: what those wordings must not take.
  ["kW", "SYSTEM SIZE 7.6 kW DC"], ["notes", "METER NOTES: SEE SHEET E-2"], ["notes", "SERVICE POINT ON SOUTH WALL"],
  ["rating in brackets", "(E) UTILITY METER (200A) TO REMAIN"], ["zip in brackets", "UTILITY METER (97401)"],
  ["zip", "SERVICE POINT 97401"], ["zip", "POD 97401"], ["address number", "SERVICE POINT 12345 SW TEST ST"],
  ["site plan", "SITE PLAN 12345 SW TEST ST"], ["site number", "SITE # 12345 SW TEST ST"], ["no id", "METER SERIAL NUMBER: TBD"],
];
for (const [what, text] of MUST_NOT) {
  run(`2. must-not (${what}): ${json(text)} is never redacted or adopted`,
    PS.redactPrintedSecretIds(text) === text && PS.printedSecretValues([text]).length === 0 && scanText(text, [], new Set(), new Map()) === text,
    json({ red: PS.redactPrintedSecretIds(text), known: PS.printedSecretValues([text]) }));
}
{
  // Beside a real id: the id goes, everything else stays — and the adopted value never matches them.
  const sheet = "(E) UTILITY METER #G66612340 ON SOUTH WALL  SITE 12345 SW EXAMPLE ST ANYTOWN OR 97401  CALL 541-555-0100  PERMIT # BLD26-00685  RECORD 2026-001665  MAIN BREAKER 200A BUS 225A  INVERTER 7600 W  DATED 2026-12-05";
  const values = PS.printedSecretValues([sheet], PS.statedNonSecretNumbers({ projectAddress: "12345 SW Example St", zip: "97401" })).map((k) => k.value);
  const { redactSecretValues } = await import("../../shared/src/portalSafety");
  const out = redactSecretValues(PS.redactPrintedSecretIds(sheet), values);
  const keep = ["12345 SW EXAMPLE ST", "97401", "541-555-0100", "BLD26-00685", "2026-001665", "200A", "225A", "7600 W", "2026-12-05"];
  run("2. beside a real id, the zip, phone, permit and record numbers, address number, ratings, wattage and date survive the value scrub",
    !carries(out, "G66612340") && keep.every((k) => out.includes(k)), json(out));
  const zipJob = PS.statedNonSecretNumbers({ zip: "97401" });
  run("2. a stated zip printed after a meter field name is never adopted (it would be painted out of the address)",
    PS.printedSecretValues(["METER # 97401"], zipJob).length === 0);
}

// ── 3. NEVER NARROWER THAN THE OLD DOOR ──────────────────────────────────────────────────────────────
{
  // The door's patterns as they stood before part B (projectSecrets.DOOR_PRINTED_ID_SOURCES), frozen here.
  const V = "(?<v>[0-9](?:[ .\\-\\u2010-\\u2015\\u2212]?[0-9]){4,}[A-Za-z]?)";
  const T = "\\s*(?:number|num|no\\.?|#|id|serial)?\\s*[:#.]?\\s*";
  const OLD = [
    `(?<p>\\b(?:esi\\s*-?\\s*id|esiid|service\\s+agreement(?:\\s+id)?|sa\\s*(?:id|#|no\\.?|number))\\s*[:#.]?\\s*)${V}`,
    `(?<p>\\b(?:account|acct)\\b${T})${V}`,
    `(?<p>\\bmeter\\s*(?:number|num|no\\.?|#|serial|id)\\s*[:#.]?\\s*|\\bmeter\\s*:\\s*)${V}`,
  ].map((s) => new RegExp(s, "gi"));
  const MARK = "\u0001";
  const oldMarks = (t: string) => {
    let out = t;
    for (const re of OLD) out = out.replace(re, (m: string, ...a: unknown[]) => {
      const g = a[a.length - 1] as { p: string; v: string };
      // The door's only check was 5+ digits (hasDigits(5)); compared with the real scanText at a796fd79
      // on this corpus ("ACCOUNT 503-555-0142" -> "ACCOUNT [redacted]", "#44 512 340" redacted).
      return (g.v.match(/[0-9]/g) ?? []).length < 5 ? m : g.p + MARK.repeat(g.v.length);
    });
    return out;
  };
  const newMarks = (t: string) => PS.redactPrintedSecretIds(t, { replace: (id) => MARK.repeat(id.length) });
  const EXCEPTIONS = new Set(["ACCOUNT 503-555-0142", "AS SAID 12345", "TAKE INTO ACCOUNT 12345 SQ FT", "ALL WORK SHALL COMPLY WITH SAID CODE. SAID 12345"]);
  // The old door's digit run swallowed a rating printed after the id ("… 200A", "… 240 V", "… 1 PH"):
  // the new reading masks the whole id and stops before the rating. Narrower only by the rating, a
  // must-not.
  const RATING_TAIL = new Map([
    ["METER # 55512340099 200A MAIN", `METER # ${MARK.repeat(11)} 200A MAIN`],
    ["METER # 55512340099 240 V SERVICE", `METER # ${MARK.repeat(11)} 240 V SERVICE`],
    ["METER #44 512 340 1 PH", `METER #${MARK.repeat(10)} 1 PH`],
  ]);
  const corpus = [
    ...LAYOUTS.map((l) => l.text), ...MUST_NOT.map(([, t]) => t), ...EXCEPTIONS,
    "meter # 55512340099", "Meter: 55512340099", "account 1234567890", "acct no. 12 345 678", "ESIID 10443720001234567",
    "service agreement id 7012345678", "sa no. 7012345678", "meter serial 12345-67890", "METER ID 1 2 3 4 5",
    "account # 4400-1111-22 and meter # 80 000 1234", "UTILITY METER:\n503-555-0142", "ACCOUNT: 123-456-7890",
  ];
  const narrower: string[] = [];
  for (const t of corpus) {
    const o = oldMarks(t), n = newMarks(t);
    if (o.length !== t.length || n.length !== t.length) continue; // only same-length marking compares by position
    for (let i = 0; i < t.length; i++) if (o[i] === MARK && n[i] !== MARK) { narrower.push(t); break; }
  }
  run("3. every character the old door redacted is still redacted, except the named not-an-id cases",
    narrower.every((t) => EXCEPTIONS.has(t) || RATING_TAIL.has(t)), json(narrower.filter((t) => !EXCEPTIONS.has(t) && !RATING_TAIL.has(t))));
  for (const [t, want] of RATING_TAIL) {
    run(`3. ${json(t)}: the old door swallowed the rating after the id; the new reading masks the whole id and keeps the rating`,
      oldMarks(t) !== newMarks(t) && newMarks(t) === want, json(newMarks(t)));
  }
  run("3. ... and the named exceptions are exactly what the old door over-redacted (a phone or zip after a bare word, SAID)",
    [...EXCEPTIONS].every((t) => oldMarks(t) !== t && newMarks(t) === t));
}

// ── 3b. THE PAGE WITHHOLD (spec-page index) IS NEVER NARROWER THAN ITS OLD LABEL RULE ───────────────────
{
  // The label half of scannedPlanSet's page rule as it stood before part B, frozen here. The page is
  // withheld before rendering, so a page the old rule withheld must still be withheld.
  const OLD_PAGE = /\b(?:ACCOUNT|ACCT|METER|SERVICE\s+AGREEMENT|SA|ESI)\s*(?:NUMBER|NO\b|NO\.|#|ID\b)|\bESI\s*-?\s*ID\b/i;
  const { looksLikeBillOrMeterPage } = await import("../src/scannedPlanSet");
  const labels = ["ACCOUNT", "ACCT", "METER", "SERVICE AGREEMENT", "SA", "ESI", "MTR", "CUSTOMER", "PREMISE"];
  const quals = ["NUMBER", "NO", "NO.", "#", "ID", " NUMBER", " NO", " NO.", " #", " ID", "-ID", " NO:", " NUMBER:"];
  const tails = ["", " ", " SEE BILL", " 12345678", " A1234567", "\nNEXT"];
  let oldFires = 0;
  const missed: string[] = [];
  for (const l of labels) for (const q of quals) for (const t of tails) {
    const page = `MODULE DATASHEET ${l}${q}${t}`;
    if (!OLD_PAGE.test(page)) continue;
    oldFires++;
    if (!looksLikeBillOrMeterPage(page)) missed.push(page);
  }
  run(`3b. every generated page the old page rule withheld is still withheld (${oldFires} pages)`, oldFires > 300 && missed.length === 0, json(missed.slice(0, 8)));
  run("3b. ... and a datasheet with no label is not", !looksLikeBillOrMeterPage("MODULE DATASHEET 400 W 21.3% EFFICIENCY UL 61730"));
}

// ── 4. A BLANK-METER JOB PER SHAPE, THROUGH EACH BUILDER ─────────────────────────────────────────────
const MUST_SURVIVE = ["12345 SW EXAMPLE ST", "97401", "541-555-0100", "BLD26-00685", "2026-001665", "200A", "225A", "7600 W", "2026-12-05"];
const MUST_NOT_LINE = "AC DISCONNECT AT 12345 SW EXAMPLE ST ANYTOWN OR 97401, CALL 541-555-0100, PERMIT # BLD26-00685, RECORD 2026-001665, MAIN BREAKER 200A BUS 225A, INVERTER 7600 W, DATED 2026-12-05";
const SHAPES: Array<{ key: string; id: string; kind: Kind; line: (id: string) => string }> = [
  { key: "L1", id: "55512340099", kind: "meter", line: (id) => `(E) UTILITY METER # ${id} ON SOUTH WALL` },
  { key: "L5", id: "44 512 340", kind: "meter", line: (id) => `(E) UTILITY METER #${id} ON SOUTH WALL` },
  { key: "L2", id: "G66612340", kind: "meter", line: (id) => `(E) UTILITY METER #${id} ON SOUTH WALL` },
  { key: "L3", id: "777 123 400", kind: "meter", line: (id) => `(E) UTILITY METER# - ${id} ON SOUTH WALL` },
  { key: "L4", id: "88812XA340", kind: "meter", line: (id) => `(E) UTILITY METER #${id} ON SOUTH WALL` },
  { key: "L6", id: "53312340077", kind: "meter", line: (id) => `METER NO. ${id} TIED TO THE AC DISCONNECT` },
  { key: "MTR", id: "61712340055", kind: "meter", line: (id) => `(E) MTR # ${id} ON SOUTH WALL` },
  { key: "S/N", id: "62212340066", kind: "meter", line: (id) => `METER S/N ${id} ON SOUTH WALL` },
  { key: "ACCT", id: "A1234-567890", kind: "account", line: (id) => `UTILITY ACCT: ${id}` },
  { key: "PREMISE", id: "7012345678", kind: "utility-id", line: (id) => `PREMISE ID ${id}` },
];
let n = 0;
async function planSetPdf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const sld = doc.addPage([1224, 792]);
  ["PV-3 SINGLE LINE DIAGRAM  ONE-LINE DIAGRAM", ...lines].forEach((t, i) => sld.drawText(t, { x: 40, y: 740 - i * 40, size: 12, font }));
  const site = doc.addPage([1224, 792]);
  ["PV-1 SITE PLAN", "ROOF ACCESS PATHWAY 36 IN", "12345 SW EXAMPLE ST ANYTOWN OR 97401"].forEach((t, i) => site.drawText(t, { x: 40, y: 700 - i * 40, size: 14, font }));
  return Buffer.from(await doc.save());
}
/** Two sheets whose text layers are thin (a scan with a sheet number on it): under 40 letters and digits. */
async function thinPlanSetPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const t of ["E-1", "PV-1"]) doc.addPage([1224, 792]).drawText(t, { x: 40, y: 740, size: 12, font });
  return Buffer.from(await doc.save());
}
async function blankJob(shape: (typeof SHAPES)[number], opts: { meter?: string; account?: string; thin?: boolean } = {}) {
  const line = shape.line(shape.id);
  // Withheld at intake: the meter and account are blank (unless a control row saves one). The
  // narratives quote the line, and a second mention of the same id WITHOUT its label (only a known
  // value can find that one).
  const p = createProject(db, {
    owner: `Known Owner ${++n}`, street: "12345 SW Example St", city: "Anytown", state: "OR", zip: "97401",
    ahj: "Known City", utility: "Known Power", dcKw: "7.6", meter: opts.meter ?? "", account: opts.account ?? "",
    sitePlanNotesText: `${line}, AC DISCONNECT WITHIN 10 FT OF THE METER. ${MUST_NOT_LINE}.`,
    electricalCalcText: `MAIN PANEL FED FROM SERVICE ${shape.id} VIA THE AC DISCONNECT; BACKUP NONE.`,
  } as never).project;
  const buffer = opts.thin ? await thinPlanSetPdf() : await planSetPdf([line, MUST_NOT_LINE]);
  saveProjectDocument(db, p.id, { docType: "plan_set", filename: `plan-${n}.pdf`, contentType: "application/pdf", buffer, source: "upload" });
  for (let i = 0; i < 100; i++) {
    const row = db.get<{ extracted_text: string }>("SELECT extracted_text FROM project_documents WHERE project_id = ?", [p.id]);
    if (row?.extracted_text) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return { id: p.id, line };
}
const FINDING = {
  id: "city.plan.sld-weak", severity: "warning" as const, category: "plan_set" as const,
  title: "One-line diagram detail weak", message: "The SLD could not be confirmed from the text.",
  cityFeedback: "Provide a one-line diagram.", designTeamAction: "Add the one-line.",
  evidenceNeeded: ["One-line diagram with the main breaker and PV breaker"], codeReferences: [], installerCallout: false,
};
const gateReport = (projectId: string) => ({
  projectId, generatedAt: new Date().toISOString(), matchedProcessProfile: null, findings: [FINDING], installerCallouts: [],
  finalSubmitGate: { mustShowAhjPreviewWindow: true, finalSubmitButtonAloneIsEnough: false, requirements: [] },
});

for (const shape of SHAPES) {
  const job = await blankJob(shape);
  const project = getProjectDetail(db, job.id).project;
  run(`4. ${shape.key}: setup — the meter and account are blank (withheld at intake)`, !project.meterNumber && !project.accountNumber);
  const stored = String(db.get<{ extracted_text: string }>("SELECT extracted_text FROM project_documents WHERE project_id = ?", [job.id])?.extracted_text ?? "");
  run(`4. ${shape.key}: setup — the stored plan text prints the id`, carries(stored, shape.id), json(stored.slice(0, 120)));

  // The door's known values (the one list every value-keyed door reads).
  const byId = PS.projectSecretValuesById(db, job.id) ?? [];
  run(`4. ${shape.key}: the project's known values hold the printed id (computed on read)`, byId.some((v) => digitsOf(v) === digitsOf(shape.id)), json(byId));
  run(`4. ${shape.key}: ... and never a must-not number`, byId.every((v) => !["12345", "97401", "5415550100", "2600685", "2026001665", "7600", "20261205"].includes(digitsOf(v))), json(byId));
  run(`4. ${shape.key}: ... and nothing is stored: the row is unchanged`, !JSON.stringify(getProjectDetail(db, job.id).project).includes("knownSecret"));

  // The design digest (planner, fill verifier, correction agent, learn triage).
  const digest = designNotesDigest(project, 2000);
  run(`4. ${shape.key}: the design digest carries no id`, !carries(digest, shape.id), json(digest));
  run(`4. ${shape.key}: ... and the must-not numbers survive it byte for byte`, MUST_SURVIVE.every((k) => digest.includes(k)), json(digest));

  // The planner / fill verifier field map.
  const { projectFields } = buildPortalPlanner(db, project, { portalType: "accela", scopeType: "ahj" });
  run(`4. ${shape.key}: the planner/verifier field map carries no id`, !carries(json(projectFields), shape.id), json(projectFields).slice(0, 300));
  run(`4. ${shape.key}: ... and its design notes keep the must-not numbers`, MUST_SURVIVE.every((k) => String(projectFields.designNotes ?? "").includes(k)), json(projectFields.designNotes));

  // Reviewer evidence (finding excerpts, evidenceNeeded, the vision prompt, the correction notice).
  const evidence = allProjectEvidenceText(project);
  run(`4. ${shape.key}: the reviewer evidence carries no id`, !carries(evidence, shape.id), json(evidence.slice(0, 200)));
  run(`4. ${shape.key}: ... and keeps the must-not numbers`, MUST_SURVIVE.every((k) => evidence.includes(k)));

  // The image door, by mask region count: with the saved values only (what part A had) nothing is
  // painted; with the project's known values the id's text runs are.
  const pdf = findPlanSetPdf(db, job.id)!;
  const savedOnly = PS.savedKnownSecrets(project).map((s) => s.value);
  const before = await renderPdfPageForVision(pdf, 1, savedOnly);
  const after = await renderPdfPageForVision(pdf, 1, byId);
  run(`4. ${shape.key}: image door — saved values only: 0 mask regions (the gap part B closes)`, before.ok && before.masked === 0, json(before.ok ? before.masked : before.reason));
  run(`4. ${shape.key}: image door — known values: the id is painted (mask regions > 0)`, after.ok && after.masked > 0, json(after.ok ? after.masked : after.reason));
  const site = await renderPdfPageForVision(pdf, 2, byId);
  run(`4. ${shape.key}: image door — the site plan (address, zip) is painted nowhere`, site.ok && site.masked === 0, json(site.ok ? site.masked : site.reason));

  // The vision pass: the sheet goes masked, never the plain render; the cached answer and the verdict
  // shown carry no id (the stub's answer quotes the sheet's meter line).
  strict(true);
  visionQuote = `The sheet reads: ${job.line}`;
  const from = captured.length;
  const out = await applyVisionToReviewerReport(db, llm, gateReport(job.id) as never);
  const images = captured.slice(from).flatMap((c) => c.images);
  const plain = await renderPdfPageToPng(pdf, 1, 1.6);
  run(`4. ${shape.key}: the vision pass sends the sheet (no refusal: the id is a known value)`, images.length > 0, json(images.length));
  run(`4. ${shape.key}: ... masked: never the plain render`, images.every((img) => !img.equals(plain)));
  const cached = db.query<{ verdict: string }>("SELECT verdict FROM reviewer_vision_cache WHERE project_id = ?", [job.id]).map((r) => r.verdict).join(" ");
  run(`4. ${shape.key}: the vision cache keeps no id from the model's answer`, cached.length > 0 && !carries(cached, shape.id), json(cached.slice(0, 200)));
  const shown = json(out.findings[0].visionVerification ?? {});
  run(`4. ${shape.key}: ... nor does the verdict shown on this pass`, !carries(shown, shape.id), shown.slice(0, 200));
  visionQuote = "";

  // The door's context lookup: inside the project's model context an UNLABELED mention is redacted.
  strict(false);
  const sent = runWithLlmContext({ projectId: job.id }, () => scanModelRequest({ messages: [{ role: "user", content: `Please verify ${shape.id} on sheet E-1.` }] }));
  run(`4. ${shape.key}: the model door's context knows the printed id (an unlabeled mention is redacted)`, !carries(json(sent), shape.id), json(sent));
  strict(STRICT === "1");
}

// ── 4b. CONTROL S (saved = printed), STATE D (saved ≠ printed), A THIN SHEET ON A METER-HELD JOB ──────
// S must keep working exactly as before part B (the sheets go masked, the planner keeps its fields);
// D must paint the PRINTED id, not only the saved one; the image door is asserted by mask region
// COUNT against the blank job's (a painted 5-digit prefix alone would not match it).
for (const shape of SHAPES.filter((s) => ["L1", "L2", "L5"].includes(s.key))) {
  const blank = await blankJob(shape);
  const blankKnown = PS.projectSecretValuesById(db, blank.id) ?? [];
  const blankPage = await renderPdfPageForVision(findPlanSetPdf(db, blank.id)!, 1, blankKnown);
  const blankRegions = blankPage.ok ? blankPage.masked : -1;
  for (const [state, saved] of [["S", shape.id], ["D", "H99912345"]] as Array<[string, string]>) {
    const job = await blankJob(shape, { meter: saved, account: "1234567890" });
    const project = getProjectDetail(db, job.id).project;
    run(`4b. ${shape.key}-${state}: setup — the meter is saved as ${state === "S" ? "the printed id" : "another number"}`, String(project.meterNumber) === saved);
    const known = PS.projectSecretValuesById(db, job.id) ?? [];
    run(`4b. ${shape.key}-${state}: the known values hold the saved meter AND the printed id`,
      known.includes(saved) && known.some((v) => digitsOf(v) === digitsOf(shape.id)), json(known));
    const pdf = findPlanSetPdf(db, job.id)!;
    const page = await renderPdfPageForVision(pdf, 1, known);
    run(`4b. ${shape.key}-${state}: image door — the same mask region count as the blank job's (${blankRegions})`,
      page.ok && blankRegions > 0 && page.masked === blankRegions, json(page.ok ? page.masked : page.reason));
    const digest = designNotesDigest(project, 2000);
    run(`4b. ${shape.key}-${state}: the digest carries neither id and keeps the must-not numbers`,
      !carries(digest, shape.id) && !carries(digest, saved) && MUST_SURVIVE.every((k) => digest.includes(k)), json(digest));
    const { projectFields } = buildPortalPlanner(db, project, { portalType: "accela", scopeType: "ahj" });
    const fieldsJson = json(projectFields);
    run(`4b. ${shape.key}-${state}: the planner keeps its fields (utility, AHJ, address, size) and no id`,
      /Known Power/.test(fieldsJson) && /Known City/.test(fieldsJson) && /12345 SW Example St/i.test(fieldsJson) && !carries(fieldsJson, shape.id) && !carries(fieldsJson, saved) && !carries(fieldsJson, "1234567890"),
      fieldsJson.slice(0, 300));
    strict(true);
    const from = captured.length;
    await applyVisionToReviewerReport(db, llm, gateReport(job.id) as never);
    const images = captured.slice(from).flatMap((c) => c.images);
    const plain = await renderPdfPageToPng(pdf, 1, 1.6);
    run(`4b. ${shape.key}-${state}: the vision pass still sends the sheets, masked (never the plain render)`,
      images.length > 0 && images.every((img) => !img.equals(plain)), json(images.length));
    strict(STRICT === "1");
  }
  // A scanned set on a job that HOLDS the meter: the mask finds ids only in a text layer, so these
  // sheets are never sent, whatever is saved, and the finding says why.
  const thin = await blankJob(shape, { meter: shape.id, account: "1234567890", thin: true });
  strict(true);
  const from = captured.length;
  const out = await applyVisionToReviewerReport(db, llm, gateReport(thin.id) as never);
  const images = captured.slice(from).flatMap((c) => c.images);
  const note = json(out.findings[0].visionVerification ?? {});
  run(`4b. ${shape.key}: a thin-text plan set on a meter-held job sends no sheet`, images.length === 0, json(images.length));
  run(`4b. ${shape.key}: ... and the finding says why (no usable text layer)`, /no usable text layer/.test(note), note.slice(0, 240));
  strict(STRICT === "1");
}

// ── 4c. A METER-HELD JOB WHOSE SET MIXES A SCANNED SHEET AND A TEXT SHEET ──────────────────────────
// Per sheet: the scanned sheet is never sent, whatever is saved (the mask finds an id only in a text
// layer). Sheet 1 is the scan and no sheet's text names the finding's topic, so sheet 1 is the one
// candidate: the per-sheet rule is the only thing between it and the model (the set as a whole has text).
{
  const shape = SHAPES[0];
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([1224, 792]).drawText("PV-9", { x: 40, y: 740, size: 12, font });
  const cover = doc.addPage([1224, 792]);
  ["PV-0 COVER SHEET GENERAL NOTES FOR THE CONTRACTOR", "ALL WORK TO COMPLY WITH THE ADOPTED CODES"].forEach((t, i) => cover.drawText(t, { x: 40, y: 740 - i * 40, size: 12, font }));
  const job = await blankJob(shape, { meter: shape.id, account: "1234567890" });
  db.run("DELETE FROM project_documents WHERE project_id = ?", [job.id]);
  saveProjectDocument(db, job.id, { docType: "plan_set", filename: `plan-mixed-${n}.pdf`, contentType: "application/pdf", buffer: Buffer.from(await doc.save()), source: "upload" });
  for (let i = 0; i < 100; i++) {
    const row = db.get<{ extracted_text: string }>("SELECT extracted_text FROM project_documents WHERE project_id = ?", [job.id]);
    if (row?.extracted_text) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  strict(true);
  const from = captured.length;
  const out = await applyVisionToReviewerReport(db, llm, gateReport(job.id) as never);
  const images = captured.slice(from).flatMap((c) => c.images);
  const note = json(out.findings[0].visionVerification ?? {});
  run("4c. meter held, a scanned sheet beside a text sheet: the scanned sheet is not sent", images.length === 0, json(images.length));
  run("4c. ... and the finding names the sheet and why", /\(page 1\).*no usable text layer/.test(note), note.slice(0, 300));
  strict(STRICT === "1");
}

// The correction agent's three carriers and draftResponse, on letter-prefixed, dashed and split ids.
for (const shape of SHAPES.filter((s) => ["L2", "L3", "L6", "ACCT"].includes(s.key))) {
  const job = await blankJob(shape);
  // The AGENCY quotes a different id than the plan (state D for the letter) plus the plan's own,
  // unlabeled; the portal record page quotes the plan's id under its label.
  const letterId = shape.kind === "account" ? "B9876-543210" : "H55512340";
  const page = [
    `RECORD 2026-001665  STATUS: CORRECTIONS REQUIRED  PERMIT # BLD26-00685  SITE 12345 SW EXAMPLE ST ANYTOWN OR 97401`,
    `CONDITIONS: 1. ${shape.kind === "account" ? "ACCOUNT #" : "METER #"}${letterId} ON THE APPLICATION DOES NOT MATCH ${job.line}. 2. VERIFY ${shape.id} ON SHEET E-1.`,
  ].join("\n");
  const detail = addManualCorrection(db, job.id, page, "portal");
  const correction = detail.corrections[0];
  strict(true);
  const from = captured.length;
  let threw = "";
  try {
    await runWithLlmContext({ projectId: job.id }, () => triageCorrection(db, { correctionId: correction.id, projectId: job.id, correctionText: correction.correctionText }));
  } catch (err) { threw = err instanceof Error ? err.message : String(err); }
  const wire = captured.slice(from).map((c) => c.text).join("\n");
  run(`4. ${shape.key}: correction agent — the builder leaves the strict door nothing to redact`, !threw, threw);
  run(`4. ${shape.key}: correction agent — all three carriers went out (correction, portal record, digest)`,
    captured.slice(from).length >= 2 && /get_portal_record_text/.test(wire) && /designNotes/.test(wire) && /BLD26-00685/.test(wire), json(captured.slice(from).length));
  run(`4. ${shape.key}: correction agent — no id on the wire: the plan's, nor the agency's letter-prefixed one`,
    !carries(wire, shape.id) && !carries(wire, letterId), "");
  run(`4. ${shape.key}: correction agent — the record and permit numbers and the zip still go`, ["2026-001665", "BLD26-00685", "97401"].every((k) => wire.includes(k)));

  // draftResponse (attended "draft a reply"): the door redacts with the project's and the letter's ids.
  strict(false);
  const from2 = captured.length;
  await llm.draftResponse({ correctionText: correction.correctionText, project: getProjectDetail(db, job.id).project });
  const wire2 = captured.slice(from2).map((c) => c.text).join("\n");
  run(`4. ${shape.key}: draftResponse — no id on the wire (labeled or not, the plan's or the letter's)`, wire2.length > 0 && !carries(wire2, shape.id) && !carries(wire2, letterId), "");
  strict(STRICT === "1");
}

// ── 5. INTAKE: the saved narratives carry no reading the door withheld ─────────────────────────────────
{
  const made = createClient(db, { companyName: "Zzknown Solar Co", businessEmail: "office@zzknown.example.test" });
  const client = intakeClientInOrg(db, made.id, DEFAULT_ORG_ID)!;
  const field = (value: unknown) => ({ value, confidence: 0.9, evidence: { source: "plan_set", sheet: "E-1", excerpt: "" } });
  const WITHHELD = "K31415926";
  const extraction = {
    provider: "claude", notes: "",
    fields: {
      street: field("12345 SW Example St"), city: field("Anytown"), state: field("OR"), zip: field("97401"), dcKw: field(7.6),
      meter: field(WITHHELD),
      // The read's own narratives quote the reading WITHOUT a label (no predicate can see that one).
      sitePlanNotesText: field(`SERVICE ${WITHHELD} ON THE SOUTH WALL, AC DISCONNECT WITHIN 10 FT. ${MUST_NOT_LINE}.`),
      projectDescriptionText: field(`ROOF MOUNT PV, SERVICE DROP ${WITHHELD}.`),
    },
    lowConfidenceFields: ["meter"], uncertainties: [{ field: "meter", kind: "unsure", reason: "a smudged digit" }],
  };
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([1224, 792]).drawText("PV-1 SITE PLAN  12345 SW EXAMPLE ST ANYTOWN OR 97401  ROOF MOUNT PV", { x: 40, y: 700, size: 14, font });
  const placed = await placeIntakeJob(db, { client, files: [{ filename: "planset.pdf", content: Buffer.from(await doc.save()) }], extract: async () => extraction as never, uploadedBy: "tester", source: "bulk_drop" });
  run("5. setup: the job was created through the unattended door", placed.outcome === "created", json(placed.outcome));
  if (placed.outcome === "created") {
    const p = getProjectDetail(db, placed.projectId).project;
    const savedRow = json(db.get("SELECT parser_json FROM projects WHERE id = ?", [placed.projectId]));
    const fieldRows = json(db.query("SELECT field_value FROM extracted_fields WHERE project_id = ?", [placed.projectId]));
    run("5. the meter was withheld (low confidence), as before", !p.meterNumber);
    run("5. RULE 2: the saved narratives carry no withheld reading (parser_json)", !carries(savedRow, WITHHELD), "");
    run("5. ... nor do the extracted_fields rows", !carries(fieldRows, WITHHELD), "");
    run("5. ... and the narrative's must-not numbers are saved as read", MUST_SURVIVE.every((k) => String(p.parserSnapshot.sitePlanNotesText ?? "").includes(k)), json(p.parserSnapshot.sitePlanNotesText));
  }
}

// ── 5b. A LETTER-PREFIXED READING SCRUBBED AT INTAKE IS A MASKED VALUE, NOT AN UNREADABLE LABEL ──────────
// The intake scrub masks a withheld reading's DIGITS, so a narrative that quoted "UTILITY METER
// #G66612340" is saved as "UTILITY METER #G[redacted]". The letter left in front of the mask must read
// as already masked: read as an id nobody can find, it refused the whole plan set at vision (the
// probe's L2-W state), though the plan text prints the id and the mask paints it.
{
  const made = createClient(db, { companyName: "Zzprefix Solar Co", businessEmail: "office@zzprefix.example.test" });
  const client = intakeClientInOrg(db, made.id, DEFAULT_ORG_ID)!;
  const field = (value: unknown) => ({ value, confidence: 0.9, evidence: { source: "plan_set", sheet: "E-1", excerpt: "" } });
  const WITHHELD = "G66612340";
  const line = `(E) UTILITY METER #${WITHHELD} ON SOUTH WALL`;
  const extraction = {
    provider: "claude", notes: "",
    fields: {
      street: field("12345 SW Example St"), city: field("Anytown"), state: field("OR"), zip: field("97401"), dcKw: field(7.6),
      meter: field(WITHHELD),
      sitePlanNotesText: field(`${line}, AC DISCONNECT WITHIN 10 FT OF THE METER. ${MUST_NOT_LINE}.`),
    },
    lowConfidenceFields: ["meter"], uncertainties: [{ field: "meter", kind: "unsure", reason: "a smudged digit" }],
  };
  const placed = await placeIntakeJob(db, { client, files: [{ filename: "planset-prefix.pdf", content: await planSetPdf([line, MUST_NOT_LINE]) }], extract: async () => extraction as never, uploadedBy: "tester", source: "bulk_drop" });
  run("5b. setup: the job was created through the unattended door", placed.outcome === "created", json(placed.outcome));
  if (placed.outcome === "created") {
    for (let i = 0; i < 100; i++) {
      const row = db.get<{ extracted_text: string }>("SELECT extracted_text FROM project_documents WHERE project_id = ?", [placed.projectId]);
      if (row?.extracted_text) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const p = getProjectDetail(db, placed.projectId).project;
    const narrative = String(p.parserSnapshot.sitePlanNotesText ?? "");
    run("5b. setup: the meter was withheld and the saved narrative keeps no digit of it", !p.meterNumber && !carries(narrative, WITHHELD), json(narrative));
    run("5b. the scrubbed label is not an unheld label (no refusal reason)", PS.unheldPrintedSecretKinds([narrative], p).length === 0, json(PS.unheldPrintedSecretKinds([narrative], p)));
    strict(true);
    const from = captured.length;
    const out = await applyVisionToReviewerReport(db, llm, gateReport(placed.projectId) as never);
    const images = captured.slice(from).flatMap((c) => c.images);
    const plain = await renderPdfPageToPng(findPlanSetPdf(db, placed.projectId)!, 1, 1.6);
    run("5b. the vision pass sends the sheets, masked (the plan text prints the id, so the mask paints it)",
      images.length > 0 && images.every((img) => !img.equals(plain)), json({ images: images.length, note: out.findings[0].visionVerification?.note }));
    strict(STRICT === "1");
  }
}

// ── 6. THE INTAKE ANSWER SAMPLE (a log line) keeps no id in any shape ─────────────────────────────────
for (const [what, raw] of [
  // A cut-off answer (no closing brace, so no JSON object can be pulled out of it).
  ["grouped", 'Here are the fields: "meter": {"value": "44 512 340", "confidence": 0.9'],
  ["letter prefix", 'Sorry, I read METER #G66612340 and "account": {"value": "A1234-567890"'],
  ["letters inside", 'The meter is 88812XA340 per sheet E-1'],
  ["dash after label", 'METER# - 777 123 400 then nothing else'],
] as Array<[string, string]>) {
  let message = "";
  try { (llm as unknown as { normalizeExtraction: (r: string, n: string) => unknown }).normalizeExtraction(raw, "Could not parse."); }
  catch (err) { message = err instanceof LlmUnreadableResponseError ? err.message : `other: ${String(err)}`; }
  const ids = raw.match(/[A-Z]?\d[\d A-Z-]{6,}\d/g) ?? [];
  run(`6. answer sample (${what}): the error names the response but no id`, /Response began/.test(message) && ids.every((id) => !carries(message, id) || digitsOf(id).length < 5), json(message));
}

// ── 7. THE CORRECTION NOTICE EXCERPT MASKS THE WHOLE ID ───────────────────────────────────────────────
{
  const { evidenceForTopic, evidenceLines } = await import("../src/projectEvidence");
  for (const shape of SHAPES.filter((s) => ["L5", "L3"].includes(s.key))) {
    const job = await blankJob(shape);
    const project = getProjectDetail(db, job.id).project;
    const lines = (evidenceLines as (e: unknown) => string[])(evidenceForTopic(project, "acDisconnect" as never)).join(" ");
    run(`7. ${shape.key}: evidence excerpts (what the notice quotes) carry no part of the id`, !carries(lines, shape.id) && !digitsOf(lines).includes(digitsOf(shape.id).slice(-4)), json(lines.slice(0, 200)));
  }
}
// ── 8. THE LABEL LAYER WHERE NO KNOWN VALUE CAN HELP ─────────────────────────────────────────────────
// A number the job states under a non-secret field (here its zip) is never adopted as a known value —
// it would be painted out of the address. Printed under a meter FIELD NAME it is still withheld there,
// by the shared predicate alone: in the digest (before its '.' split), in the evidence sources and in the
// notice's excerpts, while the same number stays in the address line.
{
  const p = createProject(db, {
    owner: "Label Layer Owner", street: "12345 SW Example St", city: "Anytown", state: "OR", zip: "97401",
    ahj: "Known City", utility: "Known Power", dcKw: "7.6", meter: "", account: "",
    sitePlanNotesText: `UTILITY METER NO. 97401 AC DISCONNECT WITHIN 10 FT ON THE SOUTH WALL. ${MUST_NOT_LINE}.`,
    electricalCalcText: "AC DISCONNECT FED FROM UTILITY METER NO. 97401; BACKUP NONE.",
  } as never).project;
  const project = getProjectDetail(db, p.id).project;
  const labelled = /METER NO\.?\s*97401/;
  run("8. setup: the zip is never a known value", !(PS.projectSecretValues(project) as string[]).some((v) => digitsOf(v) === "97401"), json(PS.projectSecretValues(project)));
  const digest = designNotesDigest(project, 2000);
  run("8. digest: the id under METER NO. is withheld by the label rule (before the '.' split), the zip stays in the address",
    !labelled.test(digest) && !/97401 AC DISCONNECT|97401;/.test(digest) && /OR 97401/.test(digest), json(digest));
  const evidence = allProjectEvidenceText(project);
  run("8. evidence sources: withheld under the label, the zip stays in the address", !labelled.test(evidence) && /OR 97401/.test(evidence), json(evidence.slice(0, 400)));
  const { evidenceForTopic, evidenceLines } = await import("../src/projectEvidence");
  const lines = (evidenceLines as (e: unknown) => string[])(evidenceForTopic(project, "acDisconnect" as never)).join(" ");
  run("8. notice excerpts: withheld under the label", lines.length > 0 && !labelled.test(lines), json(lines.slice(0, 300)));
}

// ── 9. AN UNLABELED MENTION WHOSE LABEL IS PRINTED ONLY IN THE PLAN DOCUMENT ─────────────────────────
// The narratives quote the id with no label; only the uploaded plan's text prints it under METER #. The
// project's known values come from its stored documents too, so the builders that read the narratives
// (the planner field map and its digest) withhold it.
{
  const ID = "58812340066";
  const p = createProject(db, {
    owner: "Unlabeled Owner", street: "12345 SW Example St", city: "Anytown", state: "OR", zip: "97401",
    ahj: "Known City", utility: "Known Power", dcKw: "7.6", meter: "", account: "",
    sitePlanNotesText: `AC DISCONNECT WITHIN 10 FT OF SERVICE ${ID} ON THE SOUTH WALL. ${MUST_NOT_LINE}.`,
    electricalCalcText: `AC DISCONNECT FED FROM SERVICE ${ID}; BACKUP NONE.`,
  } as never).project;
  saveProjectDocument(db, p.id, { docType: "plan_set", filename: "plan-unlabeled.pdf", contentType: "application/pdf", buffer: await planSetPdf([`(E) UTILITY METER # ${ID} ON SOUTH WALL`, MUST_NOT_LINE]), source: "upload" });
  for (let i = 0; i < 100; i++) {
    const row = db.get<{ extracted_text: string }>("SELECT extracted_text FROM project_documents WHERE project_id = ?", [p.id]);
    if (row?.extracted_text) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const project = getProjectDetail(db, p.id).project;
  run("9. setup: the id is a known value (from the stored plan text)", (PS.projectSecretValuesById(db, p.id) ?? []).some((v: string) => digitsOf(v) === ID), json(PS.projectSecretValuesById(db, p.id)));
  const { projectFields } = buildPortalPlanner(db, project, { portalType: "accela", scopeType: "ahj" });
  run("9. the planner field map carries no id", !carries(json(projectFields), ID), json(projectFields).slice(0, 400));
  const digest = designNotesDigest(project, 2000);
  run("9. the design digest carries no id", !carries(digest, ID), json(digest));
}

// ── 10. AN ID LABELLED ONLY IN A CORRECTION, REPEATED UNLABELLED IN A NARRATIVE ────────────────────────
// The agency's letter prints the meter under its label; the narratives quote the same number with no
// label, and neither the plan nor the parser text prints it. The project's known values read its
// corrections, so every builder that reads the narratives withholds it — at the builder, before the door.
{
  const ID = "H77712340";
  const p = createProject(db, {
    owner: "Letter Only Owner", street: "12345 SW Example St", city: "Anytown", state: "OR", zip: "97401",
    ahj: "Known City", utility: "Known Power", dcKw: "7.6", meter: "", account: "",
    sitePlanNotesText: `AC DISCONNECT WITHIN 10 FT OF SERVICE ${ID} ON THE SOUTH WALL. ${MUST_NOT_LINE}.`,
    electricalCalcText: `AC DISCONNECT FED FROM SERVICE ${ID}; BACKUP NONE.`,
  } as never).project;
  addManualCorrection(db, p.id, `CONDITIONS: 1. UTILITY METER # ${ID} MUST BE SHOWN ON SHEET E-1. 2. PROVIDE THE AC DISCONNECT LOCATION. 3. ${MUST_NOT_LINE}.`, "manual");
  const project = getProjectDetail(db, p.id).project;
  const recordOnly = PS.projectSecretValues({ ...project, id: undefined }) as string[];
  run("10. setup: the id is a known value through the correction alone (not through the record's own texts)",
    (PS.projectSecretValuesById(db, p.id) ?? []).some((v: string) => digitsOf(v) === digitsOf(ID)) && !recordOnly.some((v) => digitsOf(v) === digitsOf(ID)), json(PS.projectSecretValuesById(db, p.id)));
  run("10. the record reader (and a spread copy of the record) reads the stored texts by the record's id",
    (PS.projectSecretValues(project) as string[]).some((v) => digitsOf(v) === digitsOf(ID)) && (PS.projectSecretValues({ ...project }) as string[]).some((v) => digitsOf(v) === digitsOf(ID)));
  run("10. ... and never adopts a must-not number from the correction", !MUST_SURVIVE.some((k) => (PS.projectSecretValues(project) as string[]).some((v) => digitsOf(v) === digitsOf(k) && digitsOf(k).length >= 5)), json(PS.projectSecretValues(project)));
  const { projectFields } = buildPortalPlanner(db, project, { portalType: "accela", scopeType: "ahj" });
  run("10. the planner field map carries no id (builder level)", !carries(json(projectFields), ID), json(projectFields.designNotes ?? "").slice(0, 300));
  run("10. ... and keeps the must-not numbers", MUST_SURVIVE.every((k) => String(projectFields.designNotes ?? "").includes(k)), json(projectFields.designNotes ?? "").slice(0, 300));
  const evidence = allProjectEvidenceText(project);
  run("10. the reviewer evidence carries no id (builder level)", !carries(evidence, ID), "");
  run("10. ... and keeps the must-not numbers", MUST_SURVIVE.every((k) => evidence.includes(k)), "");
  run("10. the design digest (record only, no db argument) carries no id", !carries(designNotesDigest(project, 2000), ID), "");
  strict(false);
  const from = captured.length;
  await runWithLlmContext({ projectId: p.id }, () => triageCorrection(db, { correctionId: getProjectDetail(db, p.id).corrections[0].id, projectId: p.id, correctionText: getProjectDetail(db, p.id).corrections[0].correctionText }));
  const wire = captured.slice(from).map((c) => c.text).join("\n");
  run("10. correction agent: no id on the wire", wire.length > 0 && !carries(wire, ID), "");
  const from2 = captured.length;
  await llm.draftResponse({ correctionText: `${getProjectDetail(db, p.id).corrections[0].correctionText} PLEASE CONFIRM ${ID} WITH THE UTILITY.`, project });
  const wire2 = captured.slice(from2).map((c) => c.text).join("\n");
  run("10. draftResponse outside any job context: no id on the wire (the letter's own label makes it known)", wire2.length > 0 && !carries(wire2, ID), "");
  strict(STRICT === "1");
}

void buildCorrectionNotice;

server.close();
console.log(`\n${passed} passed, ${failures} failed`);
if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log("printedSecretKnownValues: all checks passed");
process.exit(0);
