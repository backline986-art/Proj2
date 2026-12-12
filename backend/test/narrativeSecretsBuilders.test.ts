// RULE 2 — THE PLAN READ'S NARRATIVE TEXTS NEVER CARRY THE JOB'S METER / ACCOUNT DIGITS INTO A PROMPT (#451).
//
// The plan read writes narrative fields (site-plan notes, electrical notes, ...). When the sheets
// print the meter number, those texts hold its digits under ordinary keys. #451 asked whether any
// later prompt (reviewer, vision, triage, correction agent, planner/verifier) carries them.
//
// One job, made through the real write path, whose SAVED meter and account are printed in EVERY
// narrative key (DESIGN_NOTE_SOURCES) three ways: under a label, with separators, and bare with no
// label at all (only a known value can find that one). Every builder that reads the narratives is
// driven against a loopback stub of the Messages API with the strict door on, so the builder must
// leave the door nothing to redact (a door redaction throws):
//   1. the design digest (planner, fill verifier, correction agent, learn triage);
//   2. the planner/verifier field map, and the verifier's request on the wire;
//   3. the learn-triage project summary;
//   4. the reviewer evidence (finding excerpts, the vision prompt);
//   5. the correction agent (all three carriers), classifyCorrection and draftResponse on the wire.
// MUST-EXCLUDE: unrelated numbers in the notes (address, zip, phone, ratings, permit number) survive
// every builder byte for byte, and the meter still binds BY NAME for portal filling (the replay map).
// Kill check: drop the scrub in designNotesDigest's digestLines and checks 1 and 3 go red (the
// planner map and the correction agent scrub a second time on their own, so they stay green).
// Invented numbers only. Run: tsx backend/test/narrativeSecretsBuilders.test.ts
import "./_isolate"; // FIRST: runs in a temp cwd so docs never land in the repo's backend/data
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "narrative-secrets-test-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
process.env.SKIP_CODE_RESEARCH = "1";
process.env.ANTHROPIC_API_KEY = "sk-ant-stub-key-not-real-0000";
process.env.MODEL_PAYLOAD_SCAN_STRICT = "1";

let failures = 0;
let passed = 0;
const run = (label: string, ok: boolean, detail = "") => {
  if (ok) { passed++; console.log(`  ok   - ${label}`); }
  else { failures++; console.error(`  FAIL - ${label} ${detail}`); }
};
const json = (v: unknown) => JSON.stringify(v);

// --- the stub Messages API (answers every call; records every request's text) ----------------------
const captured: string[] = [];
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(raw); } catch { /* keep {} */ }
    let text = JSON.stringify(body.system ?? "");
    let hasToolResult = false;
    for (const m of (body.messages as Array<{ content: unknown }> | undefined) ?? []) {
      if (typeof m.content === "string") { text += m.content; continue; }
      for (const b of (m.content as Array<Record<string, unknown>>) ?? []) {
        text += JSON.stringify(b);
        if (b.type === "tool_result") hasToolResult = true;
      }
    }
    captured.push(text);
    const tools = Array.isArray(body.tools) && body.tools.length > 0;
    const askTools = tools && !hasToolResult;
    const answer = JSON.stringify({ bucket: "permit_correction", draft: "Draft reply.", confidence: 0.5, notes: "", matches: [], overallConfidence: "low", accurate: false, issues: [] });
    const content = askTools
      ? ["get_correction", "get_portal_record_text", "get_project_summary"].map((name, i) => ({ type: "tool_use", id: `toolu_${i}`, name, input: {} }))
      : [{ type: "text", text: answer, citations: null }];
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

const { openDatabase } = await import("../src/db");
const { DESIGN_NOTE_SOURCES } = await import("../../shared/src/exportLimiting");
const { runWithLlmContext } = await import("../src/llmAccounting");
const { createProject, getProjectDetail, addManualCorrection } = await import("../src/repository");
const { resolveRecipeFieldValues } = await import("../src/portalRecipes");
const { designNotesDigest, buildPortalPlanner } = await import("../src/autoLearn");
const { triageProjectSummary } = await import("../src/runTriage");
const { allProjectEvidenceText } = await import("../src/projectEvidence");
const { triageCorrection } = await import("../src/correctionAgent");
const { ClaudeLLMProvider } = await import("../src/llm");

const db = await openDatabase();
const llm = new ClaudeLLMProvider("sk-ant-stub-key-not-real-0000");

// An id is "on" a text when its digits are there in order with at most three non-digits between them
// (separators ignored) and no digit right before or after.
const digitsOf = (s: string) => s.normalize("NFKC").replace(/\D/g, "");
const carries = (text: string, id: string) =>
  new RegExp(`(?<![0-9])${digitsOf(id).split("").join("[^0-9]{0,3}")}(?![0-9])`).test(text.normalize("NFKC"));

// --- the job: invented numbers only ---------------------------------------------------------------
const METER = "00112233";
const ACCOUNT = "7766554433";
const MUST_SURVIVE = ["12345 SW EXAMPLE ST", "97401", "541-555-0100", "BLD26-00685", "200A", "7600 W"];
const MUST_NOT_LINE = "AT 12345 SW EXAMPLE ST ANYTOWN OR 97401, CALL 541-555-0100, PERMIT # BLD26-00685, MAIN BREAKER 200A, INVERTER 7600 W";
// The three ways a narrative prints the numbers: under a label, with separators, bare. Each line also
// names a digest topic (disconnect / meter / main panel) so the digest reads it rather than skips it.
const narrative = (key: string) => [
  `${key.toUpperCase()}: UTILITY METER #${METER} AT NORTH WALL, AC DISCONNECT WITHIN 10 FT OF THE METER ${MUST_NOT_LINE}`,
  `AC DISCONNECT BESIDE METER 0011-2233 ON ACCOUNT 776 655 4433`,
  `MAIN PANEL FED FROM SERVICE 00 11 22 33 / ${ACCOUNT} VIA THE AC DISCONNECT`,
].join(". ");
const payload: Record<string, unknown> = {
  owner: "Jane Example & John Example", street: "12345 SW Example St", city: "Anytown", state: "OR", zip: "97401",
  ahj: "Known City", utility: "Known Power", dcKw: "7.6", meter: METER, account: ACCOUNT,
};
for (const key of DESIGN_NOTE_SOURCES) payload[key] = narrative(key);
const created = createProject(db, payload as never).project;
const project = getProjectDetail(db, created.id).project;
const snap = (project.parserSnapshot || {}) as Record<string, unknown>;

run("setup: the meter and account are saved", project.meterNumber === METER && project.accountNumber === ACCOUNT, json([project.meterNumber, project.accountNumber]));
run("setup: every narrative key holds the meter and account digits",
  DESIGN_NOTE_SOURCES.every((k) => carries(String(snap[k] ?? ""), METER) && carries(String(snap[k] ?? ""), ACCOUNT)),
  json(DESIGN_NOTE_SOURCES.filter((k) => !carries(String(snap[k] ?? ""), METER))));

const clean = (label: string, text: string, survive = true) => {
  run(`${label} carries neither the meter nor the account`, !carries(text, METER) && !carries(text, ACCOUNT), json(text.slice(0, 300)));
  if (survive) run(`${label} keeps the unrelated numbers byte for byte`, MUST_SURVIVE.every((k) => text.includes(k)), json(MUST_SURVIVE.filter((k) => !text.includes(k))));
};

// 1. The design digest.
const digest = designNotesDigest(project, 2000);
run("1. setup: the digest read the narratives (it is not empty)", digest.length > 0, json(digest));
clean("1. the design digest", digest);

// 2. The planner / fill verifier field map, and the verifier's request on the wire.
const { projectFields } = buildPortalPlanner(db, project, { portalType: "accela", scopeType: "ahj" });
clean("2. the planner/verifier field map", json(projectFields), false);
run("2. ... and its design notes keep the unrelated numbers", MUST_SURVIVE.every((k) => String(projectFields.designNotes ?? "").includes(k)), json(projectFields.designNotes));
{
  const from = captured.length;
  let threw = "";
  try {
    await runWithLlmContext({ projectId: project.id }, () => llm.verifyPortalFill({ reviewFields: [{ label: "Site address", value: "12345 SW Example St" }], projectFields, bodyText: "Review your application" } as never));
  } catch (err) { threw = err instanceof Error ? err.message : String(err); }
  const wire = captured.slice(from).join("\n");
  run("2. the fill verifier's request: the builder leaves the strict door nothing to redact", !threw && wire.length > 0, threw);
  clean("2. the fill verifier's request", wire, false);
}
// MUST-EXCLUDE: the meter still binds BY NAME for portal filling (the replay map is not scrubbed).
const replay = resolveRecipeFieldValues(db, project, "accela", "nem");
run("2. the replay map still carries the meter and account by name (portal filling)", digitsOf(String(replay.meterNumber ?? "")) === METER && digitsOf(String(replay.accountNumber ?? "")) === ACCOUNT, json([replay.meterNumber, replay.accountNumber]));

// 3. The learn-triage project summary.
clean("3. the learn-triage project summary", json(triageProjectSummary(db, project.id)), false);

// 4. The reviewer evidence.
clean("4. the reviewer evidence", allProjectEvidenceText(project), false);

// 5. The correction agent, classifyCorrection, draftResponse — on the wire, strict door.
{
  const letter = `CONDITIONS: 1. VERIFY THE METER ON SHEET E-1, PERMIT # BLD26-00685. 2. SHOW THE AC DISCONNECT ${MUST_NOT_LINE}.`;
  const correction = addManualCorrection(db, project.id, letter, "portal").corrections[0];
  for (const [label, call] of [
    ["5. correction agent", () => triageCorrection(db, { correctionId: correction.id, projectId: project.id, correctionText: correction.correctionText })],
    ["5. classifyCorrection", () => llm.classifyCorrection({ correctionText: correction.correctionText, project: getProjectDetail(db, project.id).project })],
    ["5. draftResponse", () => llm.draftResponse({ correctionText: correction.correctionText, project: getProjectDetail(db, project.id).project })],
  ] as Array<[string, () => Promise<unknown>]>) {
    const from = captured.length;
    let threw = "";
    try { await runWithLlmContext({ projectId: project.id }, call); } catch (err) { threw = err instanceof Error ? err.message : String(err); }
    const wire = captured.slice(from).join("\n");
    run(`${label}: the builder leaves the strict door nothing to redact`, !threw && wire.length > 0, threw);
    clean(`${label}: the request`, wire, false);
  }
  const agentWire = captured.join("\n");
  run("5. the correction agent forwarded the design notes (the narrative path was exercised)", /designNotes/.test(agentWire));
}

server.close();
console.log(`\n${passed} passed, ${failures} failed`);
if (failures) { console.error("FAIL - narrativeSecretsBuilders"); process.exit(1); }
process.exit(0);
