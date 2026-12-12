// TWO DIFFERENT METER NUMBERS: STAFF SEE BOTH, A MODEL AND A LOG SEE NEITHER (#423, hard rule 2).
//
// The plan set reads one meter number and the bill another (made-up values below). Before #423 the
// parse saved neither, its review record blanked both, the field was blank and the reviewer said
// "Meter number missing": the person was shown NEITHER number. Now (backend/src/billFieldReadings.ts):
//
//   MUST-PASS (the real intake door, placeIntakeJob, with a fake extraction):
//     P1  both readings are kept in their own store, each with its document and sheet;
//     P2  the staff route's body (billFieldReadingsForStaff) gives both, and the dashboard card shows
//         both with a "Use this one" button each (reviewCardHtml lifted from dashboard.js);
//     P3  QC's item and the reviewer say "two different meter numbers", naming the documents, not
//         "missing" — with the SAME severity as before (words, not gating);
//     P4  a person's pick (the ordinary human-verify edit) saves that number, the question closes,
//         and the reviewer no longer flags the field;
//     P5  the store keys readings the way billCrossChecks.billNumberAgreement compares them, and its
//         bill-field parser keys are normalize.fieldAliases' own.
//   MUST-EXCLUDE (rule 2):
//     X1  neither reading is in ANY table but the store (every row of every other table, swept),
//         nor in the project detail, the reviewer report or QC's rows — before the pick; after it,
//         the reading NOT picked is still nowhere but the store;
//     X2  neither reading is in any log line (every console line and the log file, whole run);
//     X3  neither reading is in any prompt payload: real prompt builders (classifyCorrection,
//         draftResponse, reviewPlanSetGeneral, the portal planner's fields) run against a local stub
//         of the Messages API with the job in context, each handed the readings UNLABELLED in its
//         input ("4041 7733" with no "meter" beside it, which no shape pattern finds): the captured
//         request carries "[redacted]" where they stood, and the audit row names the kind only.
//     X4  a job whose documents agree (or that has no disagreement) is unchanged: no store row, the
//         old words.
//
// Synthetic values only. No network beyond a loopback stub. Run: npx tsx backend/test/billFieldConflictReadings.test.ts
import "./_isolate";
import { REPO } from "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "bill-field-readings-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
process.env.LOG_LEVEL = "debug";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.EMAIL_INTAKE_ADDRESS;
// The runner turns the scan's strict mode on for every suite (a hit throws). X3 hands builders the
// readings ON PURPOSE to prove the scan knows them, so this file reads the redaction, not a throw.
delete process.env.MODEL_PAYLOAD_SCAN_STRICT;

// Made-up meter numbers (look-alikes, nobody's).
const PLAN_METER = "40417733";
const BILL_METER = "40419955";
const SPACED = (v: string) => `${v.slice(0, 4)} ${v.slice(4)}`;

// EVERY CONSOLE LINE, from before the backend loads (logger.ts writes through console).
const logLines: string[] = [];
for (const k of ["log", "info", "warn", "error", "debug"] as const) {
  const orig = console[k].bind(console);
  (console as unknown as Record<string, (...a: unknown[]) => void>)[k] = (...a: unknown[]) => { logLines.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")); orig(...a); };
}
// The test's own verdict lines bypass the capture (they never carry a value either).
let failures = 0; let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); passed++; process.stdout.write(`  ok   - ${name}\n`); }
  catch (e) { failures++; process.stdout.write(`  FAIL - ${name}\n         ${String((e as Error).message).slice(0, 600)}\n`); }
};

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { placeIntakeJob, intakeClientInOrg } = await import("../src/emailIntake");
const { getProjectDetail, humanVerify, buildReviewerReportFor, updateProject } = await import("../src/repository");
const { redactSecretValues } = await import("../../shared/src/portalSafety");
const R = await import("../src/billFieldReadings");
const { billNumberAgreement } = await import("../src/billCrossChecks");
const { fieldAliases } = await import("../src/normalize");
const { runWithLlmContext } = await import("../src/llmAccounting");
const { MODEL_PAYLOAD_AUDIT_ACTION, REDACTED } = await import("../src/modelPayloadScan");
const { PDFDocument, StandardFonts } = await import("pdf-lib");

const db = await openDatabase();
const made = createClient(db, { companyName: "Zzfixture Solar Co", businessEmail: "office@zzfixture.example.test" });
const client = intakeClientInOrg(db, made.id, DEFAULT_ORG_ID)!;

/** Does the text carry either reading (separators ignored, the scrubbers' own matching)? */
const carries = (text: string, values: string[] = [PLAN_METER, BILL_METER]): boolean => redactSecretValues(text, values, () => "@@") !== text;

async function textPdf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  lines.forEach((l, i) => page.drawText(l, { x: 40, y: 740 - i * 18, size: 10, font }));
  return Buffer.from(await doc.save());
}
// Neither document prints a meter number: the readings come from the (fake) read alone, so the sweep
// below can demand them absent from EVERY other table (a document's own text would hold them).
const planPdf = await textPdf(["CONTRACTOR: ZZFIXTURE SOLAR CO  SHEET PV-1", "Address: 100 Test St, Testville, ZZ 00001", "PV SYSTEM 6.40 KW DC  SOLAR PHOTOVOLTAIC"]);
const billPdf = await textPdf(["YOUR BILL  Amount due  Billing period", "Service address 100 Test St, Testville, ZZ 00001", "kWh used this period 812"]);

const field = (value: unknown, source: string, sheet: string, confidence = 0.9) => ({ value, confidence, evidence: { source, sheet, excerpt: "see sheet" } });
/** The read: the plan set and the bill print two different meter numbers. The model's own prose quotes
 *  both (it does: reasons and notes are free text). */
function extraction(conflicting = true) {
  return {
    provider: "claude",
    notes: conflicting ? `Plan set E-1 reads meter ${PLAN_METER}; the bill reads ${BILL_METER}.` : "clean read",
    fields: {
      owner: field("Pat Zzexample", "utility_bill", "page 1"), street: field("100 Test St", "plan_set", "PV-1"), city: field("Testville", "plan_set", "PV-1"),
      state: field("ZZ", "plan_set", "PV-1"), zip: field("00001", "plan_set", "PV-1"), utility: field("Zzexample Power", "utility_bill", "page 1"), dcKw: field(6.4, "plan_set", "PV-1"),
      meter: field(conflicting ? PLAN_METER : BILL_METER, "plan_set", "E-1", conflicting ? 0.4 : 0.95),
    },
    lowConfidenceFields: conflicting ? ["meter"] : [],
    uncertainties: conflicting ? [{ field: "meter", kind: "conflicting", reason: `E-1 prints ${SPACED(PLAN_METER)} but the bill prints ${BILL_METER}` }] : [],
    conflicts: conflicting ? [{ field: "meter", readings: [{ value: PLAN_METER, source: "plan_set", sheet: "E-1" }, { value: BILL_METER, source: "utility_bill", sheet: "page 1" }], note: `plan ${PLAN_METER} vs bill ${BILL_METER}` }] : [],
  };
}

const placed = await placeIntakeJob(db, {
  client, files: [{ filename: "planset.pdf", content: planPdf }, { filename: "utility-bill.pdf", content: billPdf }],
  extract: async () => extraction(true) as never, uploadedBy: "tester", source: "bulk_drop",
});
assert.equal(placed.outcome, "created", "the job is created");
const projectId = placed.outcome === "created" ? placed.projectId : "";
const meterItem = () => db.get<{ id: string; issue_type: string; notes: string; source_excerpt: string; status: string }>(
  "SELECT id, issue_type, notes, source_excerpt, status FROM human_review_items WHERE project_id = ? AND field_name = 'meterNumber'", [projectId]);

// --- must-pass ------------------------------------------------------------------------------------

await check("P1: both readings are kept in their own store, each with its document and sheet", () => {
  const rows = db.query<{ field: string; value: string; source: string; sheet: string }>("SELECT field, value, source, sheet FROM bill_field_readings WHERE project_id = ? ORDER BY value", [projectId]);
  assert.deepEqual(rows, [
    { field: "meterNumber", value: PLAN_METER, source: "plan_set", sheet: "E-1" },
    { field: "meterNumber", value: BILL_METER, source: "utility_bill", sheet: "page 1" },
  ].sort((a, b) => a.value.localeCompare(b.value)));
  assert.equal(String(getProjectDetail(db, projectId).project.meterNumber ?? ""), "", "the field itself is still blank (nothing was picked)");
});

await check("P2: the staff route's body gives both readings; the review card shows both with a pick button each", () => {
  const body = R.billFieldReadingsForStaff(db, projectId);
  assert.equal(body.length, 1);
  assert.equal(body[0].field, "meterNumber");
  assert.deepEqual(body[0].readings.map((r) => r.value).sort(), [PLAN_METER, BILL_METER].sort());
  assert.deepEqual(body[0].readings.map((r) => r.source).sort(), ["plan_set", "utility_bill"]);
  const item = meterItem()!;
  const html = card({ id: item.id, projectId, issueType: item.issue_type, fieldName: "meterNumber", parserValue: "", llmSuggestedValue: "", sourceExcerpt: item.source_excerpt, status: "pending", notes: item.notes }, { meterNumber: body[0].readings });
  for (const v of [PLAN_METER, BILL_METER]) assert.match(html, new RegExp(`<strong>${v}</strong>[\\s\\S]*?data-bill-pick="${item.id}" data-value="${v}"`), `the card shows ${v.slice(-2)} with its own pick`);
  assert.match(html, /\(plan set, E-1\)/);
  assert.match(html, /\(utility bill, page 1\)/);
  assert.match(html, /two different meter numbers/);
});

await check("P3: QC's item and the reviewer say 'two different meter numbers', naming the documents — same severity as before", () => {
  const item = meterItem()!;
  assert.equal(item.status, "pending");
  assert.equal(item.issue_type, "Meter number", "with a bill on file it is QC's own blocker item, as before");
  assert.match(item.notes, /The plan set and the utility bill print two different meter numbers/);
  assert.doesNotMatch(item.notes, /enter the meter number|missing/i);
  assert.match(item.source_excerpt, /two different meter numbers/);
  assert.doesNotMatch(item.source_excerpt, /not kept here/);
  const qc = db.get<{ qc_status: string; severity: string; message: string }>("SELECT qc_status, severity, message FROM qc_results WHERE project_id = ? AND rule_id = 'critical.meter' ORDER BY created_at DESC, rowid DESC LIMIT 1", [projectId])!;
  assert.match(qc.message, /two different meter numbers/);
  const report = buildReviewerReportFor(db, getProjectDetail(db, projectId).project);
  const meter = report.findings.find((f) => f.id === "reviewer.core.meter")!;
  assert.ok(meter, "the reviewer still raises the meter finding");
  assert.equal(meter.title, "Two different meter numbers");
  assert.equal(meter.severity, "blocker", "a bill is on file: the blocker it was");
  assert.match(meter.message, /print two different meter numbers/);
  assert.match(meter.cityFeedback, /Confirm the meter number/);
  assert.ok(!report.findings.some((f) => /Meter number missing/.test(`${f.title} ${f.message}`)), "never 'Meter number missing'");
});

// --- must-exclude, before the pick -----------------------------------------------------------------

/** Every row of every table but the store, as text, with the tables a reading turned up in. */
function sweep(values: string[]): string[] {
  const tables = db.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((t) => t.name);
  assert.ok(tables.includes("bill_field_readings") && tables.length > 40, `swept ${tables.length} tables`);
  const hits: string[] = [];
  for (const t of tables) {
    if (t === "bill_field_readings") continue;
    for (const row of db.query<Record<string, unknown>>(`SELECT * FROM "${t}"`)) {
      if (carries(JSON.stringify(row), values)) { hits.push(t); break; }
    }
  }
  return hits;
}

await check("X1: before the pick neither reading is in any other table, the project detail, the reviewer report or the parse record", () => {
  assert.deepEqual(sweep([PLAN_METER, BILL_METER]), [], "a reading leaked into these tables");
  const detail = getProjectDetail(db, projectId);
  assert.ok(!carries(JSON.stringify(detail)), "the project detail carries a reading");
  assert.ok(!carries(JSON.stringify(buildReviewerReportFor(db, detail.project))), "the reviewer report carries a reading");
  const record = (detail.project.parserSnapshot as Record<string, any>).parseReview;
  const conflict = record.conflicts.find((c: { field: string }) => c.field === "meter");
  assert.deepEqual(conflict.readings.map((r: { value: string }) => r.value), ["", ""], "the record still blanks both");
});

// --- X3: prompt payloads ------------------------------------------------------------------------------

const captured: string[] = [];
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    captured.push(raw);
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(raw); } catch { /* keep {} */ }
    const message = { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5", content: [{ type: "text", text: "{}", citations: null }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    res.writeHead(200, { "content-type": body.stream ? "text/event-stream" : "application/json" });
    if (!body.stream) { res.end(JSON.stringify(message)); return; }
    const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    res.end(
      ev("message_start", { type: "message_start", message: { ...message, content: [], stop_reason: null } })
      + ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "", citations: null } })
      + ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "{}" } })
      + ev("content_block_stop", { type: "content_block_stop", index: 0 })
      + ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } })
      + ev("message_stop", { type: "message_stop" }),
    );
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const { ClaudeLLMProvider } = await import("../src/llm");
const llm = new ClaudeLLMProvider("sk-ant-test-not-real");
const inJob = <T>(fn: () => Promise<T>) => runWithLlmContext({ projectId, orgId: DEFAULT_ORG_ID, jobId: null }, fn);
// Unlabelled, the way a plan note or a correction letter quotes a number: no "meter" beside it.
const planted = `Sheet E-1 callout ${SPACED(PLAN_METER)} and the statement's ${BILL_METER.slice(0, 2)}-${BILL_METER.slice(2)} must agree before resubmittal.`;

await check("X3: real prompt builders handed both readings unlabelled send neither (the scan knows the stored readings)", async () => {
  const project = getProjectDetail(db, projectId).project;
  const before = Number(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_logs WHERE action = ?", [MODEL_PAYLOAD_AUDIT_ACTION])?.n ?? 0);
  const builders: Array<[string, () => Promise<unknown>]> = [
    ["classifyCorrection", () => llm.classifyCorrection({ correctionText: planted, project })],
    ["draftResponse", () => llm.draftResponse({ correctionText: planted, project })],
    ["reviewPlanSetGeneral", () => llm.reviewPlanSetGeneral({ workType: "pv" as never, jurisdictionLabel: "Testville, ZZ", codeSummary: "", verifiedProfile: false, pageImagesBase64: [], extractedText: `GENERAL NOTES\n${planted}`, applicantFacts: { site: planted } })],
  ];
  for (const [name, run] of builders) {
    const at = captured.length;
    try { await inJob(run); } catch { /* the stub's "{}" may not parse as the builder's answer: the request already left */ }
    const sent = captured.slice(at).join("\n");
    assert.ok(sent.length > 0, `${name} sent a request to the stub`);
    assert.ok(!carries(sent), `${name}'s request carried a reading`);
    assert.ok(sent.includes(REDACTED), `${name}'s request was not redacted where the readings stood`);
  }
  const audits = db.query<{ details: string }>("SELECT details FROM audit_logs WHERE action = ? ORDER BY rowid", [MODEL_PAYLOAD_AUDIT_ACTION]);
  assert.ok(audits.length > before, "each redaction is audited");
  for (const a of audits) { assert.match(a.details, /meter/); assert.ok(!carries(a.details), "an audit row carries a reading"); }
});

await check("X3: the portal planner's fields never carry a reading, even one a design note quotes unlabelled", async () => {
  // Its own job with its own two readings, so the note planted below (which a person's edit stores in
  // the job's history) never shows up in the sweeps of the first job's readings.
  const PLAN_B = "40415511", BILL_B = "40416622";
  const x = extraction(true);
  const other = await placeIntakeJob(db, {
    client, files: [{ filename: "planset.pdf", content: await textPdf(["CONTRACTOR: ZZFIXTURE SOLAR CO", "Address: 300 Test St, Testville, ZZ 00001"]) }, { filename: "utility-bill.pdf", content: billPdf }],
    extract: async () => ({ ...x, notes: "two meter numbers", uncertainties: [{ field: "meter", kind: "conflicting", reason: "two meter numbers" }],
      fields: { ...x.fields, street: field("300 Test St", "plan_set", "PV-1"), meter: field(PLAN_B, "plan_set", "E-1", 0.4) },
      conflicts: [{ field: "meter", readings: [{ value: PLAN_B, source: "plan_set", sheet: "E-1" }, { value: BILL_B, source: "utility_bill", sheet: "page 1" }], note: "plan vs bill" }] }) as never,
    uploadedBy: "tester", source: "bulk_drop",
  });
  assert.equal(other.outcome, "created");
  const pid = other.outcome === "created" ? other.projectId : "";
  // A person's note on that job (the real edit door) quoting the plan's number beside a design topic
  // the planner's digest keeps ("battery backup").
  updateProject(db, pid, { projectDescriptionText: `Battery backup gateway beside service ${SPACED(PLAN_B)} on the east wall.` } as never, { changeSource: "test" } as never);
  const { buildPortalPlanner } = await import("../src/autoLearn");
  const { projectFields } = buildPortalPlanner(db, getProjectDetail(db, pid).project, { portalType: "powerclerk", scopeType: "utility" });
  assert.match(String(projectFields.designNotes ?? ""), /Battery backup gateway/, "the digest kept the note (so the filter had something to scrub)");
  assert.ok(!carries(JSON.stringify(projectFields), [PLAN_B, BILL_B]), "the planner's fields carry a reading");
});

server.close();

// --- P4 + after the pick -----------------------------------------------------------------------------

await check("P4: a person's pick saves that number through the ordinary edit; the question closes and the reviewer stops flagging", () => {
  const item = meterItem()!;
  humanVerify(db, projectId, { reviewItemId: item.id, action: "edit", fieldValue: BILL_METER, verifiedBy: "Zz Staffer" });
  assert.equal(String(getProjectDetail(db, projectId).project.meterNumber), BILL_METER);
  assert.equal(meterItem()!.status, "edited");
  assert.deepEqual(R.billFieldReadingsForStaff(db, projectId), [], "no open disagreement once the field holds a value");
  assert.deepEqual(R.openBillFieldConflicts(db, projectId), {});
  const report = buildReviewerReportFor(db, getProjectDetail(db, projectId).project);
  assert.ok(!report.findings.some((f) => f.id === "reviewer.core.meter"), "the field is answered");
  // The readings stay for the scrubbers: the one NOT picked is still a number printed on this job.
  assert.deepEqual(R.storedBillFieldReadingValues(db, projectId).sort(), [PLAN_METER, BILL_METER].sort());
});

await check("P6: ONE known-values list (#622's projectKnownSecrets) carries both readings — every door keyed on it knows the one not picked", async () => {
  const S = await import("../src/projectSecrets");
  const record = getProjectDetail(db, projectId).project;
  // The record no longer names the plan's reading anywhere (the pick saved the bill's): only the store does.
  assert.ok(!JSON.stringify(record).includes(PLAN_METER), "fixture: the record itself carries the unpicked reading");
  const known = S.projectKnownSecrets(record);
  assert.ok(known.some((s) => s.kind === "meter" && s.value === PLAN_METER), "projectKnownSecrets(record) (the image mask, the emails, the evidence reader) lacks the unpicked reading");
  assert.ok(S.projectSecretValues(record).includes(PLAN_METER), "projectSecretValues(record) lacks it");
  assert.ok(S.projectSecretValues(record, { db }).includes(PLAN_METER), "projectSecretValues(record, { db }) (staging captures, a shared rule row) lacks it");
  assert.ok((S.projectSecretValuesById(db, projectId) ?? []).includes(PLAN_METER), "projectSecretValuesById (planner, intake, the door) lacks it");
  assert.ok((S.projectKnownSecretsById(db, projectId) ?? []).some((s) => s.kind === "meter" && s.value === PLAN_METER), "projectKnownSecretsById lacks it");
  // A record with no id (a preview never saved) has no readings to find, and nothing breaks.
  assert.ok(!S.projectSecretValues({ ...record, id: undefined } as never).includes(PLAN_METER));
});

await check("X1: after the pick the reading NOT picked is still in no table but the store", () => {
  assert.deepEqual(sweep([PLAN_METER]), []);
});

await check("X2: no log line of the whole run carries either reading (console and the log file)", () => {
  assert.ok(logLines.length > 5, `captured ${logLines.length} log lines`);
  const bad = logLines.filter((l) => carries(l));
  assert.deepEqual(bad.map((l) => l.slice(0, 80).replace(/\d/g, "#")), [], "these log lines carry a reading");
  const file = process.env.AUTOPILOT_LOG_FILE;
  if (file && fs.existsSync(file)) assert.ok(!carries(fs.readFileSync(file, "utf8")), "the log file carries a reading");
});

// --- X4 + P5: nothing else changes ---------------------------------------------------------------------

await check("X4: documents that agree keep no reading and keep today's words", async () => {
  const other = await placeIntakeJob(db, {
    client, files: [{ filename: "planset.pdf", content: await textPdf(["CONTRACTOR: ZZFIXTURE SOLAR CO", "Address: 200 Test St, Testville, ZZ 00001"]) }, { filename: "utility-bill.pdf", content: billPdf }],
    extract: async () => ({ ...extraction(false), fields: { ...extraction(false).fields, street: field("200 Test St", "plan_set", "PV-1"), meter: field("", "plan_set", "E-1") } }) as never,
    uploadedBy: "tester", source: "bulk_drop",
  });
  assert.equal(other.outcome, "created");
  const pid = other.outcome === "created" ? other.projectId : "";
  assert.equal(Number(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM bill_field_readings WHERE project_id = ?", [pid])?.n), 0);
  const report = buildReviewerReportFor(db, getProjectDetail(db, pid).project);
  const meter = report.findings.find((f) => f.id === "reviewer.core.meter")!;
  assert.equal(meter.title, "Critical project field missing", "a blank meter with a bill on file reads as before");
  assert.equal(meter.severity, "blocker");
});

await check("P5: readings compare the way billNumberAgreement does; agreeing readings are no disagreement", () => {
  const pairs: Array<["accountNumber" | "meterNumber", string, string]> = [
    ["accountNumber", "5550-001-234", "5550001234"], ["accountNumber", "5550001234", "5550001284"],
    ["meterNumber", "ZZ 4041-7733", "zz40417733"], ["meterNumber", "40417733", "40419955"],
  ];
  for (const [f, a, b] of pairs) {
    assert.equal(R.readingKey(f, a) === R.readingKey(f, b), billNumberAgreement(f, a, b) === "match", `${f} ${a.length}/${b.length}`);
  }
  const same = R.billFieldConflictReadings([{ field: "ubMeterNumber", readings: [{ value: "4041-7733", source: "utility_bill" }, { value: "40417733", source: "meter_photo" }] }]);
  assert.deepEqual(same, [], "two printings of one number are not a disagreement");
  const acct = R.billFieldConflictReadings([{ field: "account", readings: [{ value: "5550001234", source: "plan_set" }, { value: "5550001284", source: "utility_bill" }] }, { field: "dcKw", readings: [{ value: "6.4", source: "plan_set" }, { value: "6.8", source: "plan_set" }] }]);
  assert.deepEqual(acct.map((c) => c.field), ["accountNumber"], "only bill fields are kept, an account the same way");
  // A "reading" too short to be a number (a 200 A rating misread as the meter) is never kept: kept, it
  // would be scrubbed from every model text and painted over on every page image like a secret.
  const junk = R.billFieldConflictReadings([{ field: "meter", readings: [{ value: "200A", source: "plan_set" }, { value: PLAN_METER, source: "utility_bill" }] }]);
  assert.deepEqual(junk, [], "one real reading beside a junk one is no disagreement to store");
  const three = R.billFieldConflictReadings([{ field: "meter", readings: [{ value: "2024", source: "plan_set" }, { value: PLAN_METER, source: "plan_set" }, { value: BILL_METER, source: "utility_bill" }] }]);
  assert.deepEqual(three[0]?.readings.map((r) => r.value), [PLAN_METER, BILL_METER], "the short one is left out");
  for (const f of ["accountNumber", "meterNumber"] as const) {
    assert.deepEqual([...R.BILL_FIELD_PARSER_KEYS[f]].sort(), [f, ...fieldAliases[f]].sort(), `${f}'s parser keys are normalize.fieldAliases' own`);
  }
  assert.equal(R.conflictingReadingsTitle("accountNumber"), "Two different account numbers");
});

// --- the card, lifted from the real dashboard.js --------------------------------------------------------

function card(item: Record<string, unknown>, readings: Record<string, unknown>): string {
  const dashboard = fs.readFileSync(path.join(REPO, "frontend", "dashboard.js"), "utf8").replace(/\r\n/g, "\n");
  const cut = (kind: "function" | "const", name: string): string => {
    const re = kind === "function" ? new RegExp(`^(?:async )?function ${name}\\(`, "m") : new RegExp(`^const ${name} = `, "m");
    const m = re.exec(dashboard);
    assert.ok(m, `${name} is in dashboard.js`);
    if (kind === "const" && !/^const \w+ = [{[]/.test(dashboard.slice(m.index, m.index + 200))) return dashboard.slice(m.index, dashboard.indexOf(";", m.index) + 1);
    let depth = 0, end = -1;
    for (let j = dashboard.indexOf("{", m.index); j < dashboard.length; j++) {
      if (dashboard[j] === "{") depth++;
      else if (dashboard[j] === "}") { depth--; if (depth === 0) { end = j + 1; break; } }
    }
    return dashboard.slice(m.index, end) + (kind === "const" ? ";" : "");
  };
  const wanted: Array<["function" | "const", string]> = [
    ["function", "esc"], ["function", "plural"], ["function", "humanize"], ["function", "statusBadge"], ["function", "camelToTitle"],
    ["const", "REVIEW_FIELD_LABELS"], ["function", "reviewLabel"], ["function", "reviewHint"], ["const", "REVIEW_WARNING_FIELDS"],
    ["function", "reviewNotesDisplay"], ["const", "ADVISORY_REVIEW_ISSUE_TYPES"], ["const", "REVIEW_NEXT_LINE"], ["const", "REVIEW_ADVISORY_TITLES"],
    ["function", "inverterSpecsFromSnapshot"], ["function", "inverterLookupBasis"], ["function", "inverterOutputBodyHtml"],
    ["function", "portalQuestionBodyHtml"], ["function", "portalQuestionChoice"], ["const", "BILL_READING_SOURCES"], ["function", "billReadingsPickHtml"], ["function", "reviewCardHtml"],
  ];
  const lib = new Function("state", `function correctionReviewBodyHtml() { return ""; }\n${wanted.map(([k, n]) => cut(k, n)).join("\n\n")}\nreturn { reviewCardHtml };`)({ detail: null }) as { reviewCardHtml: (item: unknown, ctx?: unknown) => string };
  return lib.reviewCardHtml(item, { billFieldReadings: readings });
}

process.stdout.write(`\nbillFieldConflictReadings: ${passed} passed, ${failures} failed\n`);
if (failures) { process.stdout.write(`FAIL - billFieldConflictReadings (${failures})\n`); process.exit(1); }
process.stdout.write("ok - billFieldConflictReadings\n");
process.exit(0);
