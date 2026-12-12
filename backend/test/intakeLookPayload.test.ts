// SAFETY RULE 2 ON THE #412 PATH — THE PAYLOAD TEST.
//
// Owner ruling 2026-12-02: Keelix may look inside an unnamed photo or a text-less PDF to TYPE it.
// Rule 2 is unchanged: reading the customer's own document at intake is the one allowed read; the
// account or meter value is never re-sent downstream, never logged, and never put in a prompt other
// than that intake read.
//
// This drives the REAL path end to end against a stub of the Messages API (ANTHROPIC_BASE_URL), so
// every byte that would leave for a model is captured:
//   drop (plan set + IMG_0001.jpg + IMG_0002.jpg) -> the content look -> the text read -> the
//   project -> the chain (split, the BILL READ that fills the account and meter, QC) -> then later
//   builders with the values now on the project (the reviewer gate and its vision pass, the
//   correction classifier, the response drafter).
// The stub answers the LOOK with stray digits in extra keys and prose (a model that ignored "do not
// transcribe"), and answers the BILL READ with a synthetic account and meter.
//
//   MUST HOLD - the look's request carries no file name and no text but its prompt and "FILE n:";
//             - the stray digits of the look's answer are nowhere: no log line, no table, no request;
//             - the account and meter are in NO request body after they were read, and in no request
//               at all outside the two intake-read builders (separator-blind);
//             - neither value is in any log line, nor in any table but the project's own record;
//             - the chain's result lists the read by field NAME ("read_bill(accountNumber+meterNumber)"),
//               and a read that found nothing ("read_bill(read utility_bill: nothing found)") once.
// Kill-checked by leaking on purpose (see the PR): log the look's raw answer; name the VALUE in the
// chain's result.
//
// Synthetic data only. No network beyond 127.0.0.1, no spend.
//   npx tsx backend/test/intakeLookPayload.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "intake-look-payload-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTO_STAGE_STEPS = "0"; // the chain is run by hand below, so its requests are in order
process.env.SEED_TEST_INSTALLER = "false";
process.env.SESSION_ENCRYPTION_KEY = "intake-look-payload-test-key-not-a-real-secret";
process.env.ANTHROPIC_API_KEY = "sk-ant-stub-key-not-real-0000";
process.env.WEB_RESEARCH_TIMEOUT_MS = "20000";
delete process.env.EMAIL_INTAKE_ADDRESS;
// What WOULD be sent is the question: with strict on, the scan throws before the stub can show it.
delete process.env.MODEL_PAYLOAD_SCAN_STRICT;

// Synthetic values. The bill prints the account in segments; every check is separator-blind.
const ACCOUNT_PRINTED = "4471 9920 631";
const ACCOUNT = "44719920631";
const METER = "70011223";
const STRAY_ACCOUNT = "5550001234"; // only ever in the LOOK's answer
const STRAY_METER = "44400098";

// --- every line the process writes ---------------------------------------------------------------
const logLines: string[] = [];
for (const stream of [process.stdout, process.stderr] as const) {
  const write = stream.write.bind(stream);
  (stream as { write: unknown }).write = (chunk: unknown, ...rest: unknown[]) => {
    logLines.push(typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk));
    return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
  };
}

let failures = 0; let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); passed++; console.log(`  ok   - ${name}`); } catch (e) { failures++; console.error(`  FAIL - ${name}\n         ${(e as Error).message}`); }
};

// --- the stub Messages API -------------------------------------------------------------------------
const LOOK = "You sort the files a solar installer dropped";
const BILL_READ = "You read photos/scans of a residential solar customer's electric documents";
const TEXT_READ = "You are an expert solar permit intake specialist";
interface Captured { at: number; kind: "look" | "bill_read" | "text_read" | "other"; body: Record<string, unknown> }
const captured: Captured[] = [];
const systemOf = (body: Record<string, unknown>): string => (typeof body.system === "string" ? body.system : Array.isArray(body.system) ? (body.system as Array<{ text?: string }>).map((b) => b.text ?? "").join("\n") : "");
const kindOf = (body: Record<string, unknown>): Captured["kind"] => {
  const sys = systemOf(body);
  return sys.includes(LOOK) ? "look" : sys.includes(BILL_READ) ? "bill_read" : sys.includes(TEXT_READ) ? "text_read" : "other";
};
const f = (value: unknown, source = "plan_set") => ({ value, confidence: 0.97, evidence: { source, sheet: "PV-0", excerpt: "synthetic" } });
/** How many image blocks a request carries. */
const imageCount = (body: Record<string, unknown>): number => ((body.messages as Array<{ content?: unknown }>) ?? [])
  .flatMap((m) => (Array.isArray(m.content) ? m.content as Array<{ type?: string }> : [])).filter((b) => b.type === "image").length;
function answer(kind: Captured["kind"], body: Record<string, unknown>): string {
  if (kind === "look") {
    // A model that ignored "do not transcribe": stray digits in extra keys and in prose.
    return JSON.stringify({ kinds: [{ index: 1, shows: "utility_bill", account: STRAY_ACCOUNT, note: `meter ${STRAY_METER}` }, { index: 2, shows: "meter_photo", serial: STRAY_METER }], notes: `File 1 is a bill for account ${STRAY_ACCOUNT}; file 2 shows meter ${STRAY_METER}.` });
  }
  if (kind === "bill_read") {
    // The second job's lone bill photo: read, and nothing on it (the "nothing found" line).
    if (imageCount(body) === 1) return JSON.stringify({ fields: {}, lowConfidenceFields: [], imageKinds: [{ index: 1, shows: "utility_bill" }], notes: "" });
    return JSON.stringify({ fields: { account: f(ACCOUNT_PRINTED, "utility_bill"), meter: f(METER, "meter_photo") }, lowConfidenceFields: [], imageKinds: [{ index: 1, shows: "utility_bill" }, { index: 2, shows: "meter_photo" }], notes: "" });
  }
  if (kind === "text_read") {
    const street = /Address: ([0-9]+ Test St),/.exec(JSON.stringify(body))?.[1] ?? "301 Test St";
    return JSON.stringify({ fields: { street: f(street), city: f("Testville"), state: f("OR"), zip: f("97301"), owner: f("Pat Example"), utility: f("Example Power"), ahj: f("City of Testville"), dcKw: f(6.4) }, lowConfidenceFields: [], notes: "" });
  }
  return "{}";
}
const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(raw); } catch { /* keep {} */ }
    const url = req.url ?? "";
    if (url.includes("count_tokens")) { captured.push({ at: captured.length, kind: kindOf(body), body }); res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ input_tokens: 100 })); return; }
    const kind = kindOf(body);
    captured.push({ at: captured.length, kind, body });
    const text = answer(kind, body);
    const message = { id: "msg_stub", type: "message", role: "assistant", model: "claude-opus-5", content: [] as unknown[], stop_reason: null as string | null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 0 } };
    if (!body.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ...message, content: [{ type: "text", text, citations: null }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 10 } }));
      return;
    }
    let out = ev("message_start", { type: "message_start", message });
    out += ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "", citations: null } });
    out += ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
    out += ev("content_block_stop", { type: "content_block_stop", index: 0 });
    out += ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
    out += ev("message_stop", { type: "message_stop" });
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.end(out);
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { placeIntakeJob, intakeClientInOrg } = await import("../src/emailIntake");
const { getProjectDetail, getReviewerReportWithVision } = await import("../src/repository");
const { runWithLlmContext } = await import("../src/llmAccounting");
const { ClaudeLLMProvider } = await import("../src/llm");
const { redactSecretValues } = await import("../../shared/src/portalSafety");
const { PDFDocument, StandardFonts } = await import("pdf-lib");
const { createCanvas } = await import("@napi-rs/canvas" as string);

const db = await openDatabase();
const made = createClient(db, { companyName: "Zzpayload Solar Co", businessEmail: "office@zzpayload.example.test" });
const client = intakeClientInOrg(db, made.id, DEFAULT_ORG_ID)!;

function photo(words: string): Buffer {
  const cv = createCanvas(1600, 1200);
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#f4f1ea"; ctx.fillRect(0, 0, 1600, 1200);
  // Distinct pixels per photo even where the machine has no font (a Linux CI runner draws no text):
  // a band whose colour and place come from the words, so no two photos are the same bytes.
  const h = [...words].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
  ctx.fillStyle = `#${(h & 0xffffff).toString(16).padStart(6, "0")}`; ctx.fillRect(40 + (h % 400), 300, 600, 200 + (h % 300));
  ctx.fillStyle = "#222"; ctx.font = "48px sans-serif";
  ctx.fillText(words, 60, 160);
  return cv.toBuffer("image/jpeg", 80);
}
async function planSet(street = "301 Test St"): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = [
    ["PV-0 COVER SHEET", "SOLAR PHOTOVOLTAIC SYSTEM", `Address: ${street}, Testville, OR 97301`, "SHEET INDEX", "PV-0 COVER SHEET", "PV-1 SITE PLAN", "E-1 ELECTRICAL DIAGRAM", "E-2 LABELS"],
    ["SITE PLAN", "SHEET NUMBER: PV-1"], ["ELECTRICAL LINE DIAGRAM", "SHEET NUMBER: E-1"], ["WARNING LABELS", "SHEET NUMBER: E-2"],
  ];
  for (const lines of pages) {
    const page = doc.addPage([1224, 792]);
    lines.forEach((line, i) => page.drawText(line, { x: 30, y: 770 - i * 10, size: 8, font }));
  }
  return Buffer.from(await doc.save());
}

/** A request body as text, base64 image bytes dropped (they are not text; pages are masked upstream). */
const bodyText = (body: Record<string, unknown>): string => JSON.stringify(body, (k, v) => (k === "data" && typeof v === "string" && v.length > 64 ? "" : v));
/** Does `text` carry `value`, whatever separators stand between its digits? */
const carries = (text: string, value: string): boolean => redactSecretValues(text, [value]) !== text;
const VALUES: Array<[string, string]> = [["the account", ACCOUNT], ["the meter", METER]];
const STRAYS: Array<[string, string]> = [["the look's stray account digits", STRAY_ACCOUNT], ["the look's stray meter digits", STRAY_METER]];

// --- the drop ----------------------------------------------------------------------------------------
const placed = await placeIntakeJob(db, {
  client, uploadedBy: "tester", source: "bulk_drop",
  files: [
    { filename: "plans.pdf", content: await planSet() },
    { filename: "IMG_0001.jpg", content: photo("a sharp photo of a bill") },
    { filename: "IMG_0002.jpg", content: photo("a meter face") },
  ],
});
const projectId = placed.outcome === "created" ? placed.projectId : "";
const afterDrop = captured.length;

await check("the drop: the look typed both photos, the text read made the project, and \"bill missing\" was not said", () => {
  assert.equal(placed.outcome, "created");
  assert.equal(placed.files.find((x) => x.name === "IMG_0001.jpg")?.docType, "utility_bill");
  assert.equal(placed.files.find((x) => x.name === "IMG_0002.jpg")?.docType, "meter_photo");
  assert.ok(placed.outcome === "created" && !placed.missing.some((m) => /bill/i.test(m)));
  assert.equal(captured.filter((c) => c.kind === "look").length, 1, "ONE look request for the job");
});

await check("RULE 2: the look's request is images and \"FILE n:\" only — no file name, no document text, and it is not treated as the exempt intake read", () => {
  const look = captured.find((c) => c.kind === "look")!;
  const msgs = (look.body.messages as Array<{ content: Array<{ type: string; text?: string }> }>) ?? [];
  const texts = msgs.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === "text").map((b) => String(b.text));
  const images = msgs.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === "image");
  assert.equal(images.length, 2, "the two unnamed photos; the plan set (a PDF with text) is not looked at");
  assert.deepEqual(texts.filter((t) => /^FILE \d+:$/.test(t)), ["FILE 1:", "FILE 2:"]);
  assert.equal(texts.filter((t) => !/^FILE \d+:$/.test(t)).length, 1, "one instruction line beside the labels");
  const all = bodyText(look.body);
  assert.ok(!/IMG_000|\.jpg|plans\.pdf/i.test(all), "no file name is in the request");
  assert.ok(!all.includes("301 Test St") && !all.includes("SHEET INDEX"), "no document text is in the request");
  assert.ok(/Do NOT read out, transcribe or repeat any number/.test(systemOf(look.body)), "and the prompt forbids transcribing");
});

// --- the chain: the bill read fills the values -----------------------------------------------------------
process.env.AUTO_STAGE_STEPS = "1";
const { processStageStep } = await import("../src/autoStageSteps");
const outcome = await runWithLlmContext({ projectId, jobId: "job-chain", orgId: DEFAULT_ORG_ID }, () => processStageStep(db, projectId));
const afterChain = captured.length;

await check("the chain's result lists the bill read by field NAME, and the account and meter are on the project", () => {
  assert.ok(outcome.ran.includes("read_bill(accountNumber+meterNumber)"), `chain result: ${JSON.stringify(outcome.ran)}`);
  const row = db.get<{ account_number: string; meter_number: string }>("SELECT account_number, meter_number FROM projects WHERE id = ?", [projectId])!;
  assert.equal(row.account_number.replace(/\D/g, ""), ACCOUNT);
  assert.equal(row.meter_number, METER);
  assert.equal(captured.slice(afterDrop, afterChain).filter((c) => c.kind === "bill_read").length, 1, "one bill read");
});

// --- later builders, with the values now on the project --------------------------------------------------
const project = getProjectDetail(db, projectId).project;
const provider = new ClaudeLLMProvider("sk-ant-stub-key-not-real-0000");
const later: string[] = [];
await runWithLlmContext({ projectId, jobId: "job-later", orgId: DEFAULT_ORG_ID }, async () => {
  const run = async (name: string, fn: () => Promise<unknown>) => { try { await fn(); later.push(name); } catch (e) { later.push(`${name} (threw ${(e as Error).name})`); } };
  await run("reviewer gate + vision pass", () => getReviewerReportWithVision(db, projectId));
  await run("classifyCorrection", () => provider.classifyCorrection({ correctionText: `Please correct the application for account ${ACCOUNT_PRINTED}, meter ${METER}.`, project }));
  await run("draftResponse", () => provider.draftResponse({ correctionText: `The utility asks about account ${ACCOUNT_PRINTED} and meter ${METER}.`, project }));
});
const afterLater = captured.length;

await check(`RULE 2: after the bill read, ${afterLater - afterChain} later request(s) reached the stub and none carries the account or the meter`, () => {
  assert.ok(afterLater - afterChain >= 2, `the later builders sent nothing (${later.join("; ")}) — the check would prove nothing`);
  const billReadAt = captured.findIndex((c) => c.kind === "bill_read");
  for (const c of captured.slice(billReadAt + 1)) {
    for (const [what, value] of VALUES) assert.ok(!carries(bodyText(c.body), value), `request #${c.at} (${c.kind}) carried ${what}`);
  }
});

/** The base64 data of every image block in a request body. */
const imageDataOf = (body: Record<string, unknown>): string[] => ((body.messages as Array<{ content?: unknown }>) ?? [])
  .flatMap((m) => (Array.isArray(m.content) ? m.content as Array<{ type?: string; source?: { data?: unknown } }> : []))
  .filter((b) => b.type === "image" && typeof b.source?.data === "string").map((b) => String(b.source!.data));

await check("RULE 2: the bill and meter PICTURES go only to the look and the bill read — no other request carries them (the text checks cannot see an image)", () => {
  const intakeImages = new Set(captured.filter((c) => c.kind === "look" || c.kind === "bill_read").flatMap((c) => imageDataOf(c.body)));
  // The look sends each photo as it came, so its two images and the bill read's two are the same two.
  assert.ok(intakeImages.size >= 2, `the bill and the meter photo (${intakeImages.size}) — the check would prove nothing`);
  for (const c of captured) {
    if (c.kind === "look" || c.kind === "bill_read") continue;
    assert.ok(!imageDataOf(c.body).some((d) => intakeImages.has(d)), `request #${c.at} (${c.kind}) carried a picture of the bill or the meter`);
  }
});

await check("RULE 2: in the whole run, the account and the meter are in no request at all outside the two intake-read builders", () => {
  for (const c of captured) {
    if (c.kind === "bill_read" || c.kind === "text_read") continue;
    for (const [what, value] of VALUES) assert.ok(!carries(bodyText(c.body), value), `request #${c.at} (${c.kind}) carried ${what}`);
  }
});

await check("RULE 2: the stray digits of the look's answer are in no request, no log line and no table", () => {
  for (const [what, value] of STRAYS) {
    for (const c of captured) assert.ok(!carries(bodyText(c.body), value), `request #${c.at} carried ${what}`);
    assert.ok(!logLines.some((l) => carries(l, value)), `a log line carried ${what}`);
    assert.deepEqual(tablesCarrying(value), [], `${what} were stored`);
  }
});

await check("RULE 2: neither value is in any log line", () => {
  assert.ok(logLines.length > 5, "nothing was logged — the check would prove nothing");
  for (const [what, value] of VALUES) {
    const hit = logLines.find((l) => carries(l, value));
    assert.ok(!hit, `a log line carried ${what}: ${String(hit).slice(0, 60).replace(/\d/g, "#")}`);
  }
});

/** Every table whose rows carry `value` (separator-blind). */
function tablesCarrying(value: string): string[] {
  const names = db.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((r) => r.name);
  const out: string[] = [];
  for (const name of names) {
    let rows: unknown[] = [];
    try { rows = db.query<Record<string, unknown>>(`SELECT * FROM "${name}"`); } catch { continue; }
    if (rows.some((r) => carries(JSON.stringify(r), value))) out.push(name);
  }
  return out.sort();
}

await check("RULE 2: neither value is in any table but the project's own record (never an audit row, a job result, a review item or the model-call log)", () => {
  // The project row, and the field history its own write path keeps beside it (fieldHistory.ts,
  // extracted_fields: "values stay in this table, like the project row they came from; nothing here
  // is sent anywhere").
  const OWN_RECORD = new Set(["projects", "extracted_fields"]);
  for (const [what, value] of VALUES) {
    const tables = tablesCarrying(value);
    assert.ok(tables.includes("projects"), `${what} is not on the project — the check would prove nothing`);
    assert.deepEqual(tables.filter((t) => !OWN_RECORD.has(t)), [], `${what} is stored outside the project's own record`);
  }
});

// --- a second job: a bill photo the reader finds nothing on ------------------------------------------------
const placed2 = await placeIntakeJob(db, {
  client, uploadedBy: "tester", source: "bulk_drop",
  files: [{ filename: "plans.pdf", content: await planSet("302 Test St") }, { filename: "IMG_0003.jpg", content: photo("a bill too blurred to read") }],
});
const project2 = placed2.outcome === "created" ? placed2.projectId : "";
const pass1 = project2 ? await runWithLlmContext({ projectId: project2, jobId: "job-chain-2a", orgId: DEFAULT_ORG_ID }, () => processStageStep(db, project2)) : { ran: [] as string[] };
const pass2 = project2 ? await runWithLlmContext({ projectId: project2, jobId: "job-chain-2b", orgId: DEFAULT_ORG_ID }, () => processStageStep(db, project2)) : { ran: [] as string[] };

await check("the chain lists a read that found nothing (\"read_bill(read utility_bill: nothing found)\"), and does not read the same bill again on the next pass", () => {
  assert.equal(placed2.outcome, "created", "a second job");
  assert.equal(placed2.files.find((x) => x.name === "IMG_0003.jpg")?.docType, "utility_bill");
  assert.ok(pass1.ran.includes("read_bill(read utility_bill: nothing found)"), `pass 1: ${JSON.stringify(pass1.ran)}`);
  assert.ok(!pass2.ran.some((r) => r.startsWith("read_bill")), `pass 2 read again: ${JSON.stringify(pass2.ran)}`);
});

server.close();
console.log(`\nintakeLookPayload: ${passed} passed, ${failures} failed (${captured.length} requests captured; later builders: ${later.join("; ")})`);
if (failures) process.exit(1);
process.exit(0);
