// MAIL FEE OBSERVATIONS (#505): amounts read from agency mail are kept as evidence, shown to staff
// as "Paid N times, typically $X ... An observation, not a rule.", and NEVER become a quote.
//
// Made-up agencies only (public repo).
//
// Must pass:
//  - an agency with mail observations and no schedule still gets its quote from the existing
//    ladder (valuation estimate), NOT from the observation; with a schedule, from the schedule.
//  - the observation sentence appears on the fee sheet's permit line (and nowhere as the amount).
//  - re-running the writer does not duplicate; new totals update the one row.
// Must exclude:
//  - learnedFee ignores mail_observation rows (while a real operator row still teaches it).
//  - the fee accuracy report and receipt reconciliation do not change when observations land.
//  - a zero / negative / non-finite amount, an unknown field, a blank state are refused.
//  - another state's or another agency's observation is never shown.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import Database from "better-sqlite3";
import type { ProjectRecord, PublishedFeeResult } from "../../shared/src/types";

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mail-fee-obs-test-"));
  process.env.AUTOPILOT_DB_PATH = path.join(dir, "test.db");
  process.env.SUBMISSION_SERVICE_FEE_USD = "100";
  delete process.env.NEM_FEE_ESTIMATE_USD;
  const { openDatabase, AppDb } = await import("../src/db");
  const { createClient } = await import("../src/clients");
  const { buildPaymentQuote, buildProjectFeeSheet, registerFeeScheduleLookup } = await import("../src/submissionFees");
  const { recordMailFeeObservation, isQuoteSampleSource, mailFeeObservationFor } = await import("../src/mailFeeObservations");
  const { buildFeeAccuracyReport } = await import("../src/feeAccuracy");
  const { checkReceiptLinesAgainstSchedules } = await import("../src/feeSchedules");
  const { planMailFeeObservations, applyMailFeeObservations } = await import("../../scripts/load-mail-fee-observations");
  const db = await openDatabase();

  let failures = 0;
  let passes = 0;
  const check = (name: string, ok: boolean, detail = ""): void => {
    if (!ok) { failures++; console.error(`FAIL - ${name}${detail ? ` — ${detail}` : ""}`); }
    else { passes++; console.log(`ok   ${name}`); }
  };

  const client = createClient(db, { companyName: "Obs Solar", billingMode: "per_submission", serviceFeeUsd: "175" });
  const now = new Date().toISOString();
  const mkProject = (pid: string, state: string, ahj: string, dcKw: number): ProjectRecord => {
    db.run(
      `INSERT INTO projects (id, client_id, homeowner_name, state, ahj, utility, system_size_dc_kw, system_size_ac_kw, status, parser_json, created_at, updated_at)
       VALUES (?, ?, 'Test Owner', ?, ?, 'Example Power', ?, ?, 'ready_to_stage', '{}', ?, ?)`,
      [pid, client.id, state, ahj, dcKw, dcKw, now, now],
    );
    return {
      id: pid, clientId: client.id, state, ahj, utility: "Example Power",
      systemSizeDcKw: dcKw, systemSizeAcKw: dcKw, totalExportKw: null, parserSnapshot: {},
    } as unknown as ProjectRecord;
  };

  // No schedule module for the first half: the ladder below learned is the valuation estimate.
  let permitAnswer: ((p: ProjectRecord) => PublishedFeeResult | null) | null = null;
  registerFeeScheduleLookup((_db, proj, track) => (track === "permit" && permitAnswer ? permitAnswer(proj) : null));

  // Snapshots of the reports BEFORE any observation lands.
  const strip = (o: unknown): string => JSON.stringify(o, (k, v) => (k === "generatedAt" ? undefined : v));
  const accuracyBefore = strip(buildFeeAccuracyReport(db, null));
  const reconcileBefore = strip(checkReceiptLinesAgainstSchedules(db));

  // --- the writer ----------------------------------------------------------------------------
  const obs = { state: "ZZ", ahj: "City of Brindlewick", amountUsd: 168, times: 31, years: ["2025", "2026"], permitType: "unknown" };
  const w1 = recordMailFeeObservation(db, obs);
  check("writer inserts a new observation", w1.action === "insert", w1.action);
  const w2 = recordMailFeeObservation(db, obs);
  check("re-running the same observation is unchanged", w2.action === "unchanged", w2.action);
  const w3 = recordMailFeeObservation(db, { ...obs, times: 33 });
  check("new totals update the same row", w3.action === "update" && w3.action !== "refused" && w1.action !== "refused" && w3.id === w1.id, w3.action);
  recordMailFeeObservation(db, { state: "ZZ", ahj: "City of Brindlewick", amountUsd: 412.5, times: 4, years: ["2026"] });
  const rows = db.query<{ id: string; source: string; project_id: string | null; track: string; fee_usd: number }>(
    "SELECT id, source, project_id, track, fee_usd FROM permit_fee_history WHERE source LIKE 'mail_observation:%'",
  );
  check("one row per agency + amount (2 amounts, 2 rows, after 4 writes)", rows.length === 2, String(rows.length));
  const r168 = rows.find((r) => r.fee_usd === 168);
  check("row shape: project_id NULL, track permit, compact JSON source",
    !!r168 && r168.project_id == null && r168.track === "permit"
      && r168.source === 'mail_observation:{"amountUsd":168,"times":33,"years":["2025","2026"],"permitType":"unknown","kind":"paid"}',
    r168?.source);

  // Refusals.
  const refusedOf = (input: unknown): boolean => recordMailFeeObservation(db, input).action === "refused";
  check("zero amount refused", refusedOf({ ...obs, amountUsd: 0 }));
  check("negative amount refused", refusedOf({ ...obs, amountUsd: -5 }));
  check("non-finite amount refused", refusedOf({ ...obs, amountUsd: Number.POSITIVE_INFINITY }));
  check("string amount refused", refusedOf({ ...obs, amountUsd: "168" }));
  check("an extra field (record number) refused", refusedOf({ ...obs, recordNumber: "BLD-0001" }));
  check("an extra field (homeowner) refused", refusedOf({ ...obs, homeowner: "Pat Example" }));
  check("a digit run in the agency name refused", refusedOf({ ...obs, ahj: "1234 Example St" }));
  check("blank state refused", refusedOf({ ...obs, state: "" }));
  check("a non-year in years refused", refusedOf({ ...obs, years: ["25"] }));
  check("fractional times refused", refusedOf({ ...obs, times: 2.5 }));
  check("a permitType carrying digits refused", refusedOf({ ...obs, permitType: "BLD26-00001" }));
  check("refusals wrote nothing", db.query("SELECT id FROM permit_fee_history WHERE source LIKE 'mail_observation:%'").length === 2);

  // --- the one predicate ---------------------------------------------------------------------
  check("isQuoteSampleSource: operator yes", isQuoteSampleSource("operator"));
  check("isQuoteSampleSource: fee_summary yes", isQuoteSampleSource("fee_summary:abc"));
  check("isQuoteSampleSource: receipt_component no", !isQuoteSampleSource("receipt_component:{}"));
  check("isQuoteSampleSource: mail_observation no", !isQuoteSampleSource(r168?.source));

  // --- THE QUOTE IS NEVER THE OBSERVATION ----------------------------------------------------
  // 12 kW DC: the valuation estimate is $216 (1.5% of 40% of 12 kW x $3/W) — far from $168/$412.50.
  const p1 = mkProject("p-brindle", "ZZ", "Brindlewick", 12);
  const q1 = buildPaymentQuote(db, p1, "permit");
  check("no schedule: quote comes from the ladder (valuation estimate), not the observation",
    q1.permitFeeSource === "valuation_estimate" && q1.permitFeeUsd === 216,
    `${q1.permitFeeSource} ${q1.permitFeeUsd}`);
  check("no schedule: quote is not learned history", q1.permitFeeSource !== "learned_history", q1.permitFeeSource);
  check("the quote's basis does not carry the observation", !/agency mail/i.test(q1.permitFeeBasis));

  // With a published schedule, the schedule wins (never the observation).
  permitAnswer = (proj) => (/brindle/i.test(proj.ahj || "")
    ? { feeUsd: 275, bracketLabel: "flat residential PV", sourceUrl: "https://example.invalid/fees.pdf", sourceQuote: "Residential PV $275", confidence: "seeded", reason: null } as unknown as PublishedFeeResult
    : null);
  const q2 = buildPaymentQuote(db, p1, "permit");
  check("with a schedule: quote is the schedule's figure", q2.permitFeeSource === "published_schedule" && q2.permitFeeUsd === 275,
    `${q2.permitFeeSource} ${q2.permitFeeUsd}`);
  permitAnswer = null;

  // --- THE SHEET SHOWS IT, BESIDE THE AMOUNT -------------------------------------------------
  const sheet = buildProjectFeeSheet(db, p1);
  const permitLine = sheet.lines.find((l) => l.track === "permit");
  const note = permitLine?.mailObservation;
  check("the permit line carries the observation", !!note, JSON.stringify(permitLine?.mailObservation));
  check("observation text: count, typical amount, source, years, unknown type, not a rule",
    !!note && note.text.startsWith("Paid 33 times, typically $168.00 (from agency mail to City of Brindlewick, 2025, 2026; permit type not shown). An observation, not a rule."),
    note?.text);
  check("observation names the other amount", !!note && /\$412\.50 4 times/.test(note.text), note?.text);
  check("the sheet's amount is still the ladder's", permitLine?.feeUsd === 216 && permitLine?.source === "valuation_estimate");
  check("observation never says verified", !!note && !/verified/i.test(note.text));
  check("the NEM line carries no observation", !sheet.lines.find((l) => l.track === "nem")?.mailObservation);

  // Other state / other agency: nothing shown.
  const pOtherState = mkProject("p-otherstate", "ZY", "Brindlewick", 12);
  check("another state's observation is never shown", !buildProjectFeeSheet(db, pOtherState).lines.find((l) => l.track === "permit")?.mailObservation);
  const pOtherAhj = mkProject("p-otherahj", "ZZ", "Quellmoor", 12);
  check("another agency's observation is never shown", !buildProjectFeeSheet(db, pOtherAhj).lines.find((l) => l.track === "permit")?.mailObservation);
  check("reader: blank project state shows nothing", mailFeeObservationFor(db, "", "Brindlewick") === null);

  // --- learnedFee still learns from a REAL row (the exclusion is not a blanket off-switch) ----
  db.run(
    `INSERT INTO permit_fee_history (id, state, ahj, utility, track, fee_usd, source, project_id, recorded_at)
     VALUES ('real-1', 'ZZ', 'Town of Fennick', '', 'permit', 333, 'operator', 'some-other-project', ?)`,
    [now],
  );
  recordMailFeeObservation(db, { state: "ZZ", ahj: "Town of Fennick", amountUsd: 99, times: 50, years: ["2026"] });
  const q3 = buildPaymentQuote(db, mkProject("p-fennick", "ZZ", "Fennick", 12), "permit");
  check("learned history uses the real row only (median of [333], not [99, 333])",
    q3.permitFeeSource === "learned_history" && q3.permitFeeUsd === 333, `${q3.permitFeeSource} ${q3.permitFeeUsd}`);

  // --- reports unchanged ---------------------------------------------------------------------
  check("fee accuracy report unchanged by observations", strip(buildFeeAccuracyReport(db, null)) === accuracyBefore);
  check("receipt reconciliation unchanged by observations", strip(checkReceiptLinesAgainstSchedules(db)) === reconcileBefore);

  // --- the load script's plan/apply ----------------------------------------------------------
  const dbPath = process.env.AUTOPILOT_DB_PATH!;
  const entries = [
    { state: "ZZ", ahj: "Village of Ostery", amountUsd: 85, times: 6, years: ["2025"] },
    { state: "ZZ", ahj: "City of Brindlewick", amountUsd: 168, times: 33, years: ["2025", "2026"], permitType: "unknown" },
  ];
  const ro = new Database(dbPath, { readonly: true, fileMustExist: true });
  const plan = planMailFeeObservations(new AppDb(ro), entries);
  ro.close();
  check("dry-run plan: insert + unchanged", plan.map((p) => p.action).join(",") === "insert,unchanged", plan.map((p) => p.action).join(","));
  check("dry-run wrote nothing", db.query("SELECT id FROM permit_fee_history WHERE ahj = 'Village of Ostery'").length === 0);
  let threw = false;
  try { applyMailFeeObservations(db, [...entries, { ...entries[0], amountUsd: 0 }]); } catch { threw = true; }
  check("apply with a refused entry throws and writes nothing",
    threw && db.query("SELECT id FROM permit_fee_history WHERE ahj = 'Village of Ostery'").length === 0);
  applyMailFeeObservations(db, entries);
  applyMailFeeObservations(db, entries);
  check("apply twice: one Ostery row", db.query("SELECT id FROM permit_fee_history WHERE ahj = 'Village of Ostery'").length === 1);

  // --- the dashboard renders it escaped ------------------------------------------------------
  const dash = fs.readFileSync(new URL("../../frontend/dashboard.js", import.meta.url), "utf8");
  check("dashboard renders line.mailObservation.text through esc()", dash.includes("${esc(line.mailObservation.text)}"));

  registerFeeScheduleLookup(null);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nmailFeeObservations: ${passes} passed, ${failures} failed of ${passes + failures}`);
  if (failures) { console.error(`FAIL - mailFeeObservations: ${failures} check(s) failed`); process.exit(1); }
  console.log("PASS mailFeeObservations");
}

main().catch((err) => { console.error("FAIL - mailFeeObservations crashed:", err); process.exit(1); });
