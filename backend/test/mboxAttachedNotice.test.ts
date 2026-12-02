// A NOTICE WHOSE REASON IS ONLY IN ITS ATTACHED PDF IS READ FROM THAT PDF (#428).
//
// Some agencies send every notice as "Please see attached document."; the reason is only in the PDF.
// When the newest message is only such a pointer, the attached PDFs' text stands in for the body.
//
//   (N) a one-line pointer email whose PDF says "Missing elements from your application are as
//       follows: ..." becomes a correction carrying that text (on main: nothing is learned).
//   (R) rule 2: account and meter digits in the PDF's text are redacted EXACTLY as in a body before
//       the model sees them (the stubbed model's payload equals the payload of the same text sent as
//       a body), and never reach a stored sample.
//   (O) the raw excerpt written to historical_failure_examples carries the importing org (the
//       session's / job's, an argument, never a body field); the shared rollup carries no sample.
//   (V) what mail teaches stays unverified (confidence "learned", no verified_at) and never blocks a
//       filing on its own: its document lines only advise, and a line in the one shape that blocks
//       (a portal-required upload) is never written from mail, even when the model returns one.
//   (U) a PDF with no text layer (a scan) is counted unreadable and the email is read as written; a
//       long email that only mentions an attachment is read as written.
//   (L) a relearn reads the notice from its PDF too, so it never reads it back down to the pointer.
//
// KILL (verified red by hand): skip the attachment read → N1/N2/R1/L1 fail; drop the
// parsePortalRequiredUpload filter → V2 fails; read the PDF for a long body → U2 fails.
// REVERT-CHECK: on main (no attachment read) N1, N2, R1, O1, V2, U1 and L1 fail.
//
// All mail and PDFs are synthetic (no real agency notice, person, address or number).
//
// Run: npx tsx backend/test/mboxAttachedNotice.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";

const { openDatabase } = await import("../src/db");
const kb = await import("../src/knowledgeBase");
const { kbApplicationDocItems, portalRequiredUploadItems } = await import("../src/requiredDocuments");
const db = await openDatabase();

let failed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); console.log(`ok   - ${name}`); }
  catch (err) { failed++; console.log(`FAIL - ${name}: ${err instanceof Error ? err.message : String(err)}`); }
};

async function pdfOf(lines: string[]): Promise<string> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  if (lines.length) {
    const font = await doc.embedFont(StandardFonts.Helvetica);
    lines.forEach((line, i) => page.drawText(line, { x: 54, y: 720 - i * 18, size: 10, font }));
  }
  return Buffer.from(await doc.save()).toString("base64").replace(/(.{76})/g, "$1\n");
}

const FROM = "Testville Online Permit Center <noreply_permits@testville.example.gov>";
const POINTER = "Please see attached document.\nThis email was sent from Testville PROD.\nPUBLIC RECORDS LAW DISCLOSURE: Emails are generally public records and therefore subject to public disclosure unless exempt from disclosure under the state's public records law.";

function notice(n: number, subject: string, body: string, pdfBase64: string | null, from = FROM): string {
  const attachment = pdfBase64 === null ? "" : `--nb${n}
Content-Type: application/pdf; name="Notice.pdf"
Content-Disposition: attachment; filename="Notice.pdf"
Content-Transfer-Encoding: base64

${pdfBase64}
`;
  return `From 1800000000${n}@xxx Mon Jun 01 10:00:00 +0000 2026
From: ${from}
To: permits@installer.example.test
Subject: ${subject}
Date: Mon, 1 Jun 2026 10:0${n}:00 -0700
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="nb${n}"

--nb${n}
Content-Type: text/plain; charset="utf-8"

${body}
${attachment}--nb${n}--
`;
}

const ASK = "Missing elements from your application are as follows:";
const correctionPdf = await pdfOf([
  "City of Testville Permit Center",
  "Notice of Incomplete Application",
  "Applicant: Example Solar LLC",
  ASK,
  "1. The site plan does not show the solar array location and the fire access pathways.",
  "2. Account 4455 6677 88 on the application does not match the bill; meter 99887766.",
]);
const correction = notice(1, "Correspondence from Testville - Notice of Incomplete Application - Permitting (PRE0001)", POINTER, correctionPdf);

// A pointer notice with no solar words: low confidence, so it goes to the (stubbed) model.
const MODEL_LINES = ["Notice regarding account 4455 6677 88 and meter 99887766.", "Contact the office with questions."];
const toModel = notice(2, "Correspondence from Testville - Notice", POINTER, await pdfOf(MODEL_LINES));
// The same words as a plain body (the control for "exactly as a body").
const asBody = notice(3, "Correspondence from Testville - Notice", MODEL_LINES.join("\n"), null);

const scanned = notice(4, "Correspondence from Testville - Notice of Required Revisions - Permitting (PRE0004)", POINTER, await pdfOf([]));
const longBody = notice(5, "Solar permit corrections required (PRE0005)",
  `${"Thank you for your solar permit application. ".repeat(20)}Please revise the site plan and resubmit; please see the attached document for details.`,
  await pdfOf(["Unrelated attachment: please upload the meter photo."]));

const ORG = "org-428";
const LABEL = "attached-notices.mbox";
const modelSaw: string[] = [];
const enrich = async (input: { redactedEmailText: string }) => { modelSaw.push(input.redactedEmailText); return null; };
const result = await kb.importMboxKnowledge(db, {
  orgId: ORG, mboxText: [correction, toModel, scanned, longBody].join("\n"), sourceLabel: LABEL,
  defaultState: "OR", defaultAhj: "City of Testville", senderPrefilter: true,
}, { enrich });

type Hfe = { org_id: string; root_cause: string; sample: string; source_type: string };
const hfe = (): Hfe[] => db.query<Hfe>("SELECT org_id, root_cause, sample, source_type FROM historical_failure_examples WHERE source_type = 'mbox'");

await check("N1 the pointer notice becomes a correction carrying the PDF's text", () => {
  const row = hfe().find((r) => r.sample.includes(ASK));
  assert.ok(row, `no correction carries the PDF text: ${JSON.stringify(hfe())}`);
  assert.match(row!.root_cause, /Site\/Roof Plan/);
  assert.match(row!.sample, /site plan does not show the solar array location/);
});
await check("N2 the import says it read notices from their PDFs", () => {
  assert.equal(result.attachmentNoticesRead, 2, JSON.stringify(result));
  const rec = db.get<{ bucket: string; sample: string }>("SELECT bucket, sample FROM mbox_learning_records WHERE sample LIKE ?", [`%${ASK}%`]);
  assert.ok(rec, "no learning record from the PDF");
  assert.ok(["missing_info_request", "permit_correction"].includes(rec!.bucket), rec!.bucket);
  // The sample starts at the ask, not at the letterhead and the addressee.
  assert.ok(!rec!.sample.includes("Example Solar LLC"), rec!.sample);
});
await check("R1 rule 2: the model gets the PDF's text redacted exactly as the same text in a body", async () => {
  const fromPdf = modelSaw.find((t) => /Contact the office/.test(t));
  assert.ok(fromPdf, `the PDF text never reached the model stub: ${JSON.stringify(modelSaw)}`);
  assert.ok(!/4455|6677|99887766|4455 6677 88/.test(fromPdf!), fromPdf);
  const bodySaw: string[] = [];
  await kb.importMboxKnowledge(db, { orgId: ORG, mboxText: asBody, sourceLabel: "control.mbox" },
    { enrich: async (i: { redactedEmailText: string }) => { bodySaw.push(i.redactedEmailText); return null; } });
  assert.equal(bodySaw.length, 1);
  assert.equal(fromPdf, bodySaw[0]);
});
await check("R2 no account or meter digits in any stored sample", () => {
  const samples = [...hfe().map((r) => r.sample), ...db.query<{ sample: string }>("SELECT sample FROM mbox_learning_records").map((r) => r.sample)];
  assert.ok(samples.every((s) => !/4455|6677|99887766/.test(s)), samples.join(" || "));
});
await check("O1 the raw excerpt carries the importing org", () => {
  const rows = hfe().filter((r) => r.sample.includes(ASK));
  assert.ok(rows.length >= 1);
  assert.ok(rows.every((r) => r.org_id === ORG), JSON.stringify(rows.map((r) => r.org_id)));
});
type Kb = { confidence: string; verified_at: string | null; required_documents_json: string; common_corrections_json: string };
const profile = (): Kb | undefined => db.get<Kb>("SELECT confidence, verified_at, required_documents_json, common_corrections_json FROM permit_utility_knowledge WHERE ahj = 'City of Testville'");
await check("O2 the shared rollup carries no sample and none of the PDF's words", () => {
  const p = profile();
  assert.ok(p, "SETUP: the AHJ profile was not written");
  assert.ok(p!.common_corrections_json.includes("rootCause"), p!.common_corrections_json);
  assert.ok(!p!.common_corrections_json.includes('"sample"') && !p!.common_corrections_json.includes("site plan does not show"), p!.common_corrections_json);
});
await check("V1 what mail teaches is unverified (learned, no verified_at)", () => {
  const p = profile()!;
  assert.equal(p.confidence, "learned");
  assert.ok(!p.verified_at, String(p.verified_at));
  assert.equal(kb.isVerifiedKnowledge({ verified_at: p.verified_at }), false);
});
await check("V2 …and never blocks a filing: a portal-required line from the model is not written; the rest only advises", async () => {
  const blocking = "Required upload on the permit portal: Bid";
  await kb.importMboxKnowledge(db, {
    // No solar or permit words: low confidence, so the (stubbed) model is asked and its answer merged.
    orgId: ORG, mboxText: notice(6, "Testville notice (PRE0006)", "Please see attached document.", await pdfOf(["Details are listed in the portal."]), "Testville Office <noreply@testville.example.gov>"),
    sourceLabel: LABEL, defaultState: "OR", defaultAhj: "City of Testville",
  }, { enrich: async () => ({ type: "missing_info_request" as const, requiredDocuments: [blocking, "Revision narrative"], confidence: 0.9 }) });
  const docs = JSON.parse(profile()!.required_documents_json || "[]") as string[];
  assert.ok(docs.includes("Revision narrative"), `SETUP: the model's other line was not kept: ${JSON.stringify(docs)}`);
  assert.ok(!docs.includes(blocking), JSON.stringify(docs));
  assert.equal(portalRequiredUploadItems(docs).length, 0);
  assert.ok(kbApplicationDocItems(docs).every((i) => i.blocking === false));
});
await check("U1 a scanned PDF (no text layer) is counted unreadable; the email is read as written", () => {
  assert.equal(result.attachmentNoticesUnreadable, 1, JSON.stringify(result));
});
await check("U2 a long email that mentions its attachment is read as written, not from the PDF", () => {
  const rec = db.get<{ sample: string }>("SELECT sample FROM mbox_learning_records WHERE sample LIKE '%PRE0005%'");
  assert.ok(rec, "SETUP: the long email left no record");
  assert.ok(!/meter photo/.test(rec!.sample), rec!.sample);
});
await check("L1 a relearn reads the notice from its PDF and keeps the correction", async () => {
  const r = await kb.relearnMboxKnowledge(db, { orgId: ORG, mboxText: correction });
  assert.equal(r.matched, 1, JSON.stringify(r));
  assert.equal(r.failureExamplesAfter, 1, JSON.stringify(r));
  assert.ok(hfe().some((row) => row.sample.includes(ASK) && row.org_id === ORG), JSON.stringify(hfe()));
});

if (failed) { console.log(`FAIL - ${failed} check(s) failed`); process.exit(1); }
console.log("ok   - mboxAttachedNotice: all checks passed");
