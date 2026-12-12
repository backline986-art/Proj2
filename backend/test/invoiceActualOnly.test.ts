// AN INVOICE BILLS ONLY A PERSON-CONFIRMED ACTUAL (owner rule 2026-12-04, #632).
//
// A fee we advanced is re-billed at the figure a person read off the portal's own fee screen.
// The jurisdiction's published schedule is an estimate: it prices quotes and the fee sheet, but
// on its own it never puts a dollar amount on an invoice.
//
//   MUST PASS    — once the actual is recorded, the invoice bills exactly that amount.
//   MUST EXCLUDE — a published schedule with no actual puts no fee line on the invoice; the fee
//                  is listed as pending its actual, with no amount, and the step to record it.
//
//   npx tsx backend/test/invoiceActualOnly.test.ts
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type { ProjectRecord } from "../../shared/src/types";

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "invoice-actual-only-"));
  process.env.AUTOPILOT_DB_PATH = path.join(dir, "test.db");
  process.env.SESSION_ENCRYPTION_KEY = process.env.SESSION_ENCRYPTION_KEY || "unit-test-key-not-a-real-secret";
  const { openDatabase } = await import("../src/db");
  const { createClient } = await import("../src/clients");
  const { createPortalCredential } = await import("../src/portalCredentials");
  const { buildPaymentQuote, recordActualPermitFee } = await import("../src/submissionFees");
  const { saveFeeSchedule } = await import("../src/feeSchedules");
  const { buildProjectInvoice } = await import("../src/invoices");
  const db = await openDatabase();

  let failures = 0;
  const check = (name: string, ok: boolean, detail = ""): void => {
    if (!ok) { failures++; console.error(`  FAIL - ${name}${detail ? ` — ${detail}` : ""}`); }
    else console.log(`  ok   - ${name}`);
  };

  const client = createClient(db, { companyName: "Advance Solar", billingMode: "monthly", serviceFeeUsd: "0" });
  createPortalCredential(db, client.id, {
    portalUrl: "https://aca-oregon.accela.com/oregon/", username: "u", password: "p", feeResponsibility: "keelix-pays",
  });
  saveFeeSchedule(db, { state: "OR", ahj: "City of Coos Bay", track: "permit", discipline: "structural" }, {
    found: true, reason: "", basis: "flat",
    brackets: [{ feeUsd: 200, label: "Prescriptive path system (includes plan review)" }],
    notes: "", sourceUrl: "https://www.coosbayor.gov/fees.pdf",
    sourceQuote: "Solar Permit (when required) – Prescriptive Path System | $200.00",
    sourceKind: "official",
  });

  // A prescriptive-path roof mount, so the published schedule prices it (see projectInvoice.test).
  const snapshot = { mounting: "Roof mount", pvMicroMake: "Enphase", pvMicroModel: "IQ8PLUS-72-2-US" };
  const now = new Date().toISOString();
  let n = 0;
  const mkProject = (): ProjectRecord => {
    const id = `actual-only-${++n}`;
    db.run(
      `INSERT INTO projects (id, client_id, homeowner_name, state, ahj, utility, system_size_dc_kw, system_size_ac_kw, status, parser_json, created_at, updated_at)
       VALUES (?, ?, 'Test Owner', 'OR', 'City of Coos Bay', 'Pacific Power', 11.7, 9, 'ready_to_stage', ?, ?, ?)`,
      [id, client.id, JSON.stringify(snapshot), now, now],
    );
    return {
      id, clientId: client.id, homeownerName: "Test Owner", state: "OR", ahj: "City of Coos Bay",
      utility: "Pacific Power", systemSizeDcKw: 11.7, systemSizeAcKw: 9, status: "ready_to_stage",
      parserSnapshot: snapshot, createdAt: now, updatedAt: now,
    } as unknown as ProjectRecord;
  };
  const keelixPays = (p: ProjectRecord): void => {
    buildPaymentQuote(db, p, "permit");
    db.run("UPDATE submission_payments SET fee_responsibility = 'keelix-pays' WHERE project_id = ?", [p.id]);
  };

  // MUST EXCLUDE: the published schedule is on file and prices this project at $200, but no
  // person has recorded the portal's figure. The quote carries an estimate built from it.
  const estimated = mkProject();
  keelixPays(estimated);
  const quoted = db.query<{ e: number | null }>("SELECT permit_fee_estimate_usd AS e FROM submission_payments WHERE project_id = ?", [estimated.id])[0];
  check("(setup) the quote carries a fee estimate", typeof quoted?.e === "number" && quoted.e > 0, JSON.stringify(quoted));
  const est = buildProjectInvoice(db, estimated);
  check("MUST EXCLUDE: no fee line and nothing to reimburse from the published schedule alone",
    !est.lines.some((l) => l.kind === "reimbursement") && est.reimbursementTotalUsd === 0,
    JSON.stringify(est.lines.map((l) => [l.kind, l.amountUsd, l.basis])));
  const pending = est.notInvoiceable.filter((x) => /person-confirmed actual/.test(x.reason));
  check("  …the fee is listed as pending its actual, with no amount and the step to record it",
    pending.length === 1 && pending[0].amountSeenUsd == null && !/\$\d/.test(pending[0].reason)
    && /Record real fee/.test(pending[0].resolution),
    JSON.stringify(est.notInvoiceable));

  // The same, paid through the OLD per-submission gate (which recorded no amount): still no
  // amount from the schedule.
  const legacy = mkProject();
  keelixPays(legacy);
  db.run("UPDATE submission_payments SET status = 'paid', gate_collected_usd = NULL WHERE project_id = ?", [legacy.id]);
  const leg = buildProjectInvoice(db, legacy);
  check("MUST EXCLUDE: an old-gate payment with only a published schedule bills nothing and shows no amount",
    leg.reimbursementTotalUsd === 0 && leg.notInvoiceable.some((x) => /person-confirmed actual/.test(x.reason))
    && leg.notInvoiceable.every((x) => x.amountSeenUsd == null),
    JSON.stringify(leg.notInvoiceable));

  // MUST PASS: a person records the portal's figure, and exactly that bills.
  const actual = mkProject();
  keelixPays(actual);
  recordActualPermitFee(db, actual, "permit", 187.25);
  const act = buildProjectInvoice(db, actual);
  const line = act.lines.filter((l) => l.kind === "reimbursement");
  check("MUST PASS: the person-confirmed actual bills exactly, as a recorded, non-provisional line",
    line.length === 1 && line[0].amountUsd === 187.25 && line[0].basis === "recorded" && !line[0].provisional
    && act.reimbursementTotalUsd === 187.25,
    JSON.stringify(line.map((l) => [l.amountUsd, l.basis, l.provisional])));
  check("  …and it is no longer listed as pending",
    !act.notInvoiceable.some((x) => /person-confirmed actual/.test(x.reason)), JSON.stringify(act.notInvoiceable));

  db.close?.();
  fs.rmSync(dir, { recursive: true, force: true });
  if (failures) { console.error(`invoiceActualOnly: ${failures} check(s) failed`); process.exit(1); }
  console.log("invoiceActualOnly: all checks passed");
}

main().catch((err) => { console.error(err); process.exit(1); });
