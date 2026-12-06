// WHAT AN AGENCY HAS ASKED FOR BEFORE, LEARNED FROM ITS NOTICES' "Comment:" LINES (#430).
//
// An Accela notice carries the reviewer's ask after "Comment:". The import now keeps each one as a
// CANDIDATE for that agency — seeded, dated by the email, never verified, never official, never a
// check — and the reviewer gate shows them as one callout: "this agency has asked for X before".
//
// The issue's named fixture is in the repo as backend/test/fixtures/notice-emails/
// notice-templates-synthetic.mbox (#427); it carries ONE Comment line (payment-only), read in 5b. The
// five shapes below are invented look-alikes of the shapes the issue names. Every agency, person,
// street, record number and domain is invented.
//
//   MUST PASS
//     - five comment shapes land as two rules, one prerequisite (another office first) and two fee
//       facts, through the real import (importMboxKnowledge), each candidate dated by its email;
//     - an ask with a balance line is still an ask;
//     - an already-imported mailbox learns through the re-read (relearnMboxKnowledge), idempotently;
//     - the next job at that agency gets ONE callout naming the asks, worded as agency mail.
//   MUST EXCLUDE
//     - rule 3: an approved review rule and a verified knowledge row are unchanged; no row can be
//       made verified or official; the learner writes nothing outside its own table;
//     - no candidate changes a QC verdict or blocks a gate (the gate with and without the rows
//       differs by the callout alone); another agency, or the same name in another state, gets none;
//     - the shared row carries the ask only: the invented homeowner, street and record number in the
//       comment reach no shared table, and the raw excerpt stays in the importing org's rows;
//     - "Additional Comments:", a quoted earlier notice, our own outgoing mail and the gate's own
//       pre-submittal notice, a utility's notice, an undated message, an approval and an ask the
//       vocabulary does not name store nothing;
//     - no place name in the new module (placeNameGuard's scanner).
//
//   npx tsx backend/test/agencyReviewAsks.test.ts
import "./_isolate"; // FIRST: temp cwd, nothing lands in the repo's backend/data
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ReviewerFinding } from "../../shared/src/types";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agency-review-asks-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.BACKUP_DIR = path.join(tmpDir, "backups");
process.env.PROJECT_DOCS_DIR = path.join(tmpDir, "docs");
process.env.PORTAL_PROFILES_DIR = path.join(tmpDir, "profiles");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTO_STAGE_STEPS = "0";
process.env.PORTAL_AUTOSEED = "0";
process.env.MOCK_PORTAL = "1";
process.env.SKIP_CODE_RESEARCH = "1";
for (const k of ["CLIENT_NOTIFICATIONS", "BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "AHJ_FORM_RESEARCH", "FEE_RESEARCH", "PORTAL_URL_RESEARCH", "RUN_TRIAGE", "UTILITY_FILING_LOOKUP", "CODE_RESEARCH"]) process.env[k] = "off";
delete process.env.ANTHROPIC_API_KEY;
// Our own outgoing mail domain (noticeSystems.ownSitesOf reads it): mail from it never teaches.
process.env.SMTP_FROM = "notices@review-desk.example";
// The gate reviews these jobs as if a plan set were on file (the existing test seam, #484).
process.env.AUTOPILOT_TEST_SEAMS = "1"; process.env.REVIEW_PRESUMES_PLAN_SET = "1";

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const KB = await import("../src/knowledgeBase");
const R = await import("../src/repository");
const CP = await import("../src/codeProfiles");
const { applyCorrectionApproval, parseCorrectionProposals } = await import("../src/correctionAgent");
// Loaded tolerantly: with the module absent (main before #430) every check still RUNS and fails on
// behaviour rather than the file dying on import.
const AA = (await import("../src/agencyReviewAsks").catch(() => ({}))) as Partial<typeof import("../src/agencyReviewAsks")>;
const ASKED_BEFORE = "city.ahj.agency-asked-before";

const db = await openDatabase();
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
let failures = 0;
let passed = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); passed++; console.log(`  ok   - ${label}`); }
  catch (e) { failures++; console.log(`  FAIL - ${label}\n         ${(e as Error).message}`); }
};

// ── Fixtures (invented) ─────────────────────────────────────────────────────────────────────────
const AGENCY = "City of Quillmoor";
const EXTRA = "City of Tessaby";
const OWNER = "Marguerite Pellston-Vane";
const STREET = "4821 Wrenfield Lane";
const RECORD = "QBR-26-01234";
const notice = (o: { from?: string; subject: string; date?: string | null; body: string }): string => `From MAILER-DAEMON Mon Jan  1 00:00:00 2026
From: ${o.from ?? "Quillmoor Permits <noreply@accela.com>"}
To: permits@installer.example
Subject: ${o.subject}
${o.date === null ? "" : `Date: ${o.date ?? "Tue, 03 Mar 2026 10:15:00 -0700"}\n`}Content-Type: text/plain

${o.body}

`;
const accela = (place: string, status: string, comment: string): string =>
  `${place}, NM - Building Division\n\nRecord Number: ${RECORD}\nRecord Type: Residential Solar PV\nTask: Building Plan Review\nStatus: ${status}\n${comment}\nReviewer: Plans Examiner\n\nLog in to Citizen Access to view the record.`;

// THE FIVE SHAPES: two review asks, one other-office-first, two payment-only comments.
const FIVE = [
  notice({
    subject: "Plan review corrections required - residential solar permit",
    date: "Tue, 03 Mar 2026 10:15:00 -0700",
    body: accela(AGENCY, "Corrections Required",
      `Comment: Rafter spans shown on sheet S-1 exceed the prescriptive span table for 2x6 rafters at 24 in. o.c. Provide engineering for the roof framing. Revised sheets to be signed by owner ${OWNER} at ${STREET}, record ${RECORD}.`),
  }),
  notice({
    subject: "Plan review corrections required - residential solar permit",
    date: "Thu, 09 Apr 2026 09:00:00 -0600",
    body: accela(AGENCY, "Corrections Required",
      "Comment: The design snow load of 20 psf shown on the plans is too low for this location.\nRevise the structural notes to the 30 psf ground snow load required here."),
  }),
  notice({
    subject: "Building permit application on hold - residential solar",
    date: "Mon, 16 Mar 2026 08:30:00 -0600",
    body: accela(AGENCY, "On Hold", "Comment: A zoning permit from the Planning Division is required prior to issuance of this building permit."),
  }),
  notice({
    subject: "Fees due - building permit residential solar",
    date: "Fri, 20 Mar 2026 11:00:00 -0600",
    body: accela(AGENCY, "Fees Due", "Comment: Current balance = $412.50"),
  }),
  notice({
    subject: "Ready for payment - building permit residential solar",
    date: "Wed, 25 Mar 2026 14:45:00 -0600",
    body: accela(AGENCY, "Ready for Payment", "Comment: Ready for payment of the plan review fee. Pay online through Citizen Access."),
  }),
].join("");

const asksOf = (ahj: string) => db.query<Record<string, unknown>>("SELECT * FROM agency_review_asks WHERE ahj = ? ORDER BY kind, topic", [ahj]);
const shape = (ahj: string) => asksOf(ahj).map((r) => `${r.kind}:${r.topic}`);
const snapshot = (sql: string, args: unknown[] = []) => JSON.stringify(db.query(sql, args));

const mkProject = (ahj: string, state = "NM"): string => R.createProject(db, {
  owner: "Synthetic Owner", state, dcKw: "7.2", acKw: "6.0", street: "1 Testmark Way", city: "Quillmoor", zip: "87001",
  ahj, utility: "Test Power Cooperative",
} as never).project.id;

// Rule 3 baseline, through the real write paths, BEFORE any mail is read: a person-approved review
// rule (#146) and a person-verified knowledge row for the same agency.
const ruleSrc = mkProject(AGENCY);
const corrId = R.addManualCorrection(db, ruleSrc, "Revise the roof plan: provide a minimum 36 inch wide fire access pathway.").corrections[0].id;
const itemNotes = db.query<{ notes: string }>("SELECT notes FROM human_review_items WHERE project_id = ? AND field_name = 'correction'", [ruleSrc])
  .map((r) => parseCorrectionProposals(r.notes)).find((p) => p?.correctionId === corrId);
applyCorrectionApproval(db, corrId, (itemNotes?.reviewRuleProposals ?? []).map((x) => x.id), "operator@test");
KB.saveVerifiedAhjProfile(db, { state: "NM", ahj: AGENCY, portalName: "Citizen Access", submissionMethod: "Online portal", verifiedBy: "Synthetic Verifier" });
const approvedRuleBefore = snapshot("SELECT * FROM jurisdiction_review_rules WHERE ahj = ? AND status = 'approved'", [AGENCY]);
const verifiedKbBefore = snapshot("SELECT verified_at, verified_by, portal_name, portal_url, submission_method FROM permit_utility_knowledge WHERE ahj = ? AND verified_at IS NOT NULL AND verified_at != ''", [AGENCY]);

// ── 1. The reader (pure) ─────────────────────────────────────────────────────────────────────────
console.log("reader");
await check("MUST PASS: Comment / Comments / Review Comments label lines, continuation lines joined", () => {
  assert.deepEqual(AA.noticeCommentsOf?.("Status: Corrections Required\nComment: Provide the\nsite plan.\nReviewer: X") ?? [], ["Provide the site plan."]);
  assert.deepEqual(AA.noticeCommentsOf?.("Plan Review Comments:\n\nShow the rapid shutdown device.\n\nThanks") ?? [], ["Show the rapid shutdown device."]);
});
await check("MUST EXCLUDE: Accela's own \"Additional Comments:\" field and an \"Inspector Comments:\" line are not a reviewer's ask", () => {
  assert.deepEqual(AA.noticeCommentsOf?.("Additional Comments: Rafter spans exceed the span table.\nInspector Comments: Provide labels.") ?? ["(module absent)"], []);
});
await check("MUST PASS: the five shapes read as rule / rule / prerequisite / fee / fee", () => {
  const read = (c: string) => AA.readAgencyComment?.(c);
  assert.deepEqual(read("Rafter spans shown on sheet S-1 exceed the prescriptive span table. Provide engineering."), { kind: "asks", asks: [{ kind: "rule", topic: "rafter-span" }] });
  assert.deepEqual(read("The design snow load of 20 psf is too low for this location."), { kind: "asks", asks: [{ kind: "rule", topic: "snow-load" }] });
  assert.deepEqual(read("A zoning permit from the Planning Division is required prior to issuance."), { kind: "asks", asks: [{ kind: "prerequisite", topic: "zoning" }] });
  assert.deepEqual(read("Current balance = $412.50"), { kind: "fee" });
  assert.deepEqual(read("Ready for payment of the plan review fee."), { kind: "fee" });
});
await check("an ask WITH a balance line is still an ask; a missing prescriptive checklist is a rule", () => {
  assert.deepEqual(AA.readAgencyComment?.("Provide the completed prescriptive solar checklist. Current balance = $95.00"), { kind: "asks", asks: [{ kind: "rule", topic: "prescriptive-checklist" }] });
});
await check("MUST EXCLUDE: a payment sentence is never read as a review ask, whatever else it names", () => {
  assert.deepEqual(AA.readAgencyComment?.("Payment of the re-review fee is required before the revised site plan is reviewed."), { kind: "fee" });
});
await check("MUST EXCLUDE: an approval, a statement that a value is fine, and an ask no entry names", () => {
  assert.deepEqual(AA.readAgencyComment?.("Revised site plan approved."), { kind: "nothing" });
  assert.deepEqual(AA.readAgencyComment?.("Snow load meets the 30 psf required."), { kind: "nothing" });
  assert.deepEqual(AA.readAgencyComment?.("Please provide a revised cover sheet with the contractor's license block."), { kind: "unrecognized" });
});

// ── 2. The import: five shapes -> two rules, one prerequisite, two fee facts ─────────────────────
console.log("import");
const first = await KB.importMboxKnowledge(db, { orgId: DEFAULT_ORG_ID, mboxText: FIVE, sourceLabel: "fixture five shapes" }, { enrich: async () => null });

await check("MUST PASS (AC 1): two rules, one prerequisite (another office first), two fee facts", () => {
  const t = first.agencyAsks;
  assert.ok(t, "the import reports no agency asks");
  assert.deepEqual({ rules: t!.rules, prerequisites: t!.prerequisites, feeFacts: t!.feeFacts, unrecognized: t!.unrecognized, skipped: t!.skipped }, { rules: 2, prerequisites: 1, feeFacts: 2, unrecognized: 0, skipped: 0 });
  assert.deepEqual(shape(AGENCY), ["prerequisite:zoning", "rule:rafter-span", "rule:snow-load"]);
  assert.equal(t!.rowsWritten, 3);
});
await check("each candidate is seeded and dated by its own email (never the import time)", () => {
  const byTopic = Object.fromEntries(asksOf(AGENCY).map((r) => [String(r.topic), r]));
  assert.ok(asksOf(AGENCY).every((r) => r.confidence === "seeded" && r.source === "mail" && r.state === "NM"));
  assert.equal(byTopic["rafter-span"]?.first_seen_at, "2026-03-03T17:15:00.000Z");
  assert.equal(byTopic["snow-load"]?.first_seen_at, "2026-04-09T15:00:00.000Z");
  assert.equal(byTopic.zoning?.last_seen_at, "2026-03-16T14:30:00.000Z");
});
await check("the two payment-only notices stay the import's fee_request records (no fee row is written)", () => {
  const buckets = db.query<{ bucket: string }>("SELECT bucket FROM mbox_learning_records WHERE source_label = ? ORDER BY occurred_at", ["fixture five shapes"]).map((r) => r.bucket);
  assert.equal(buckets.filter((b) => b === "fee_request").length, 2, JSON.stringify(buckets));
  assert.equal(db.query("SELECT 1 FROM permit_fee_history").length, 0, "a mail comment's amount must not become a quote sample");
});

await check("MUST EXCLUDE (privacy): the invented homeowner, street and record number reach no shared table", () => {
  for (const table of ["agency_review_asks", "jurisdiction_review_rules", "permit_utility_knowledge", "agency_notice_systems"]) {
    const blob = snapshot(`SELECT * FROM ${table}`);
    // (The street NAME is the needle: a bare house number also occurs inside random ids and timestamps.)
    for (const needle of ["Pellston", "Wrenfield", RECORD]) assert.ok(!blob.includes(needle), `${needle} in ${table}`);
  }
  const cols = db.query<{ name: string }>("PRAGMA table_info(agency_review_asks)").map((c) => c.name);
  for (const forbidden of ["sample", "excerpt", "comment", "text", "ask", "record_number", "project_id", "org_id"]) assert.ok(!cols.includes(forbidden), `column ${forbidden}`);
});
await check("the raw excerpt stays in historical_failure_examples under the importing org only", () => {
  const rows = db.query<{ org_id: string; sample: string }>("SELECT org_id, sample FROM historical_failure_examples WHERE source_type = 'mbox'");
  assert.ok(rows.length >= 1, "no correction example filed for the rafter-span notice");
  assert.ok(rows.every((r) => r.org_id === DEFAULT_ORG_ID), JSON.stringify(rows.map((r) => r.org_id)));
});

await check("MUST EXCLUDE (rule 3): the approved review rule and the verified knowledge row are unchanged", () => {
  assert.notEqual(approvedRuleBefore, "[]", "fixture: no approved rule was set up");
  assert.notEqual(verifiedKbBefore, "[]", "fixture: no verified knowledge row was set up");
  assert.equal(snapshot("SELECT * FROM jurisdiction_review_rules WHERE ahj = ? AND status = 'approved'", [AGENCY]), approvedRuleBefore);
  assert.equal(snapshot("SELECT verified_at, verified_by, portal_name, portal_url, submission_method FROM permit_utility_knowledge WHERE ahj = ? AND verified_at IS NOT NULL AND verified_at != ''", [AGENCY]), verifiedKbBefore);
});
await check("MUST EXCLUDE (rule 3): no write can make a candidate verified or official", () => {
  for (const tier of ["verified", "official"]) {
    assert.throws(() => db.run("UPDATE agency_review_asks SET confidence = ? WHERE ahj = ?", [tier, AGENCY]), /CHECK constraint/i, tier);
  }
  const cols = db.query<{ name: string }>("PRAGMA table_info(agency_review_asks)").map((c) => c.name);
  for (const forbidden of ["verified_at", "verified_by", "status", "approved_at"]) assert.ok(!cols.includes(forbidden), `column ${forbidden}`);
});
await check("MUST EXCLUDE: the learner writes NOTHING outside agency_review_asks", () => {
  const tables = db.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('agency_review_asks') AND name NOT LIKE 'sqlite_%'").map((t) => t.name);
  const dump = () => tables.map((t) => `${t}:${snapshot(`SELECT * FROM "${t}"`)}`).join("\n");
  const before = dump();
  const t = AA.learnAgencyReviewAsks?.(db, {
    state: "NM", ahj: AGENCY, workflow: "permit", date: "Mon, 04 May 2026 09:00:00 -0600",
    body: "Status: Corrections Required\nComment: Provide grounding and bonding details on the one-line.",
  });
  assert.equal(t?.rules, 1);
  assert.equal(dump(), before);
  assert.ok(shape(AGENCY).includes("rule:grounding"));
});

// ── 3. Which mail teaches ────────────────────────────────────────────────────────────────────────
console.log("which mail teaches");
const tessaby = (status: string, comment: string): string => accela(EXTRA, status, comment).replace(RECORD, "TSB-26-00077");
const EXTRAS = [
  // An ask with a balance line: a rule.
  notice({ from: "Tessaby Permits <noreply@accela.com>", subject: "Plan review corrections required - residential solar permit", date: "Mon, 02 Feb 2026 10:00:00 -0700",
    body: tessaby("Corrections Required", "Comment: Provide the completed prescriptive solar checklist. Current balance = $95.00") }),
  // Accela's application field, not a reviewer's comment.
  notice({ from: "Tessaby Permits <noreply@accela.com>", subject: "Plan review corrections required - residential solar permit", date: "Tue, 03 Feb 2026 10:00:00 -0700",
    body: tessaby("Corrections Required", "Additional Comments: Rafter spans exceed the prescriptive span table.") }),
  // A reply quoting an earlier notice (an Outlook-style quote, no ">" markers): the quoted comment is
  // not this message's ask.
  notice({ from: "Tessaby Permits <noreply@accela.com>", subject: "Re: Plan review corrections required - residential solar permit", date: "Wed, 04 Feb 2026 10:00:00 -0700",
    body: `${EXTRA}, NM - Building Division\n\nThank you, the revised permit plans were received and are in review.\n\n-----Original Message-----\nFrom: Tessaby Permits\nSent: Monday, February 2, 2026 10:00 AM\nStatus: Corrections Required\nComment: The design snow load is too low for this location. Revise the plans.` }),
  // Our own outgoing mail (SMTP_FROM's domain), no marker: never an agency's ask.
  notice({ from: "Review Desk <notices@review-desk.example>", subject: "Plan review corrections required - residential solar permit", date: "Thu, 05 Feb 2026 10:00:00 -0700",
    body: tessaby("Corrections Required", "Comment: Provide fire access pathways on the roof plan.") }),
  // The gate's own pre-submittal notice, forwarded from another address: its "Comment:" lines are ours.
  notice({ from: "Installer Desk <desk@installer.example>", subject: "Plan review corrections required - residential solar permit", date: "Fri, 06 Feb 2026 10:00:00 -0700",
    body: `PRE-SUBMITTAL CORRECTION NOTICE — ${EXTRA}, NM\nPrepared by the reviewer gate before submittal. Not issued by the AHJ.\n\nHOLDS\n 1. [Hold] Rapid shutdown\n    Comment: Show the rapid shutdown initiation device.\n\nBuilding permit plan review, ${EXTRA}.` }),
  // A utility's interconnection notice naming the city: a utility never teaches an agency.
  notice({ from: "Interconnection Desk <interconnect@testpower.example>", subject: "Net metering interconnection application - additional information required", date: "Sat, 07 Feb 2026 10:00:00 -0700",
    body: `Test Power Cooperative interconnection application for service in the ${EXTRA}, NM area.\nStatus: Additional Information Required\nComment: Provide a one-line diagram with the production meter.\n\nNet metering interconnection team` }),
  // An undated notice: no date to keep, nothing stored.
  notice({ from: "Tessaby Permits <noreply@accela.com>", subject: "Plan review corrections required - residential solar permit", date: null,
    body: tessaby("Corrections Required", "Comment: Rafter spans exceed the prescriptive span table. Provide engineering.") }),
  // An approval, and an ask the vocabulary does not name.
  notice({ from: "Tessaby Permits <noreply@accela.com>", subject: "Plan review status - residential solar permit", date: "Sun, 08 Feb 2026 10:00:00 -0700",
    body: tessaby("Approved", "Comment: Revised site plan approved.") }),
  notice({ from: "Tessaby Permits <noreply@accela.com>", subject: "Plan review corrections required - residential solar permit", date: "Mon, 09 Feb 2026 10:00:00 -0700",
    body: tessaby("Corrections Required", "Comment: Please provide a revised cover sheet with the contractor's license block.") }),
].join("");
const second = await KB.importMboxKnowledge(db, { orgId: DEFAULT_ORG_ID, mboxText: EXTRAS, sourceLabel: "fixture exclusions" }, { enrich: async () => null });

await check("MUST PASS: the ask with a balance line lands as the agency's prescriptive-checklist rule", () => {
  assert.ok(shape(EXTRA).includes("rule:prescriptive-checklist"), JSON.stringify(shape(EXTRA)));
});
await check("MUST EXCLUDE: additional-comments field, quoted notice, our own mail, the gate's notice, a utility's notice, undated, approval, unnamed ask", () => {
  assert.deepEqual(shape(EXTRA), ["rule:prescriptive-checklist"]);
  // Nothing anywhere was learned from the utility's comment or the quoted / own / undated ones.
  const all = db.query<{ topic: string }>("SELECT topic FROM agency_review_asks").map((r) => r.topic);
  for (const topic of ["one-line", "fire-pathway", "rapid-shutdown"]) assert.ok(!all.includes(topic), `${topic} was learned`);
  assert.ok(!asksOf(EXTRA).some((r) => r.topic === "snow-load" || r.topic === "rafter-span"));
  const t = second.agencyAsks!;
  assert.equal(t.unrecognized, 1, JSON.stringify(t));
  assert.ok(t.skipped >= 3, `own mail, the gate's notice and the undated notice are read and not stored: ${JSON.stringify(t)}`);
});

// ── 4. An already-imported mailbox, read again ───────────────────────────────────────────────────
console.log("re-read");
await check("a plain re-import learns nothing new (every message is a duplicate)", async () => {
  const again = await KB.importMboxKnowledge(db, { orgId: DEFAULT_ORG_ID, mboxText: FIVE, sourceLabel: "fixture five shapes" }, { enrich: async () => null });
  assert.equal(again.agencyAsks?.rowsWritten ?? 0, 0);
});
await check("MUST PASS: the re-read (relearnMboxKnowledge) teaches an already-imported mailbox; a dry run writes nothing; idempotent", async () => {
  db.run("DELETE FROM agency_review_asks WHERE ahj = ?", [AGENCY]);
  const dry = await KB.relearnMboxKnowledge(db, { orgId: DEFAULT_ORG_ID, mboxText: FIVE, dryRun: true });
  assert.deepEqual({ rules: dry.agencyAsks?.rules, prerequisites: dry.agencyAsks?.prerequisites, feeFacts: dry.agencyAsks?.feeFacts, rowsWritten: dry.agencyAsks?.rowsWritten }, { rules: 2, prerequisites: 1, feeFacts: 2, rowsWritten: 0 });
  assert.deepEqual(shape(AGENCY), [], "a dry run wrote rows");
  const real = await KB.relearnMboxKnowledge(db, { orgId: DEFAULT_ORG_ID, mboxText: FIVE });
  assert.equal(real.agencyAsks?.rowsWritten, 3);
  assert.deepEqual(shape(AGENCY), ["prerequisite:zoning", "rule:rafter-span", "rule:snow-load"]);
  const dates = snapshot("SELECT first_seen_at, last_seen_at FROM agency_review_asks WHERE ahj = ? ORDER BY topic", [AGENCY]);
  const twice = await KB.relearnMboxKnowledge(db, { orgId: DEFAULT_ORG_ID, mboxText: FIVE });
  assert.equal(twice.agencyAsks?.rowsWritten, 0);
  assert.equal(snapshot("SELECT first_seen_at, last_seen_at FROM agency_review_asks WHERE ahj = ? ORDER BY topic", [AGENCY]), dates);
});

// ── 5. The reviewer gate ─────────────────────────────────────────────────────────────────────────
console.log("gate");
const gateOf = (projectId: string) => R.reviewerGateReportFor(db, R.getProjectDetail(db, projectId).project);
const judged = (fs: ReviewerFinding[]) => fs.filter((f) => f.id !== ASKED_BEFORE).map((f) => `${f.id}:${f.severity}`).sort();
const qcOf = (projectId: string) => R.rerunQc(db, projectId).qcResults.map((q) => `${q.ruleId}:${q.qcStatus}`).sort();
const next = mkProject(AGENCY);

await check("MUST EXCLUDE: the rule itself emits a callout (not only the check policy's lowering), with no plan evidence", () => {
  const f = AA.evaluateAgencyAskFindings?.(CP.resolveEffectiveCodeContext(db, "NM", AGENCY)) ?? [];
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, "callout");
  assert.equal(f[0].policyFacts, undefined, "a candidate states no reading the policy could hold on");
  // Its own evidence is what is on file about the agency — never a reading (or an absence) on this plan.
  const kinds = (f[0].evidenceFound ?? []).map((e) => e.kind);
  assert.deepEqual(kinds, ["process_profile"]);
});
await check("MUST EXCLUDE: the pre-submittal correction notice lists it as INFO and never as \"Not shown in the submitted package\"", async () => {
  const { readCorrectionNotice, renderCorrectionNoticeText } = await import("../src/correctionNotice");
  const n = readCorrectionNotice(db, next);
  const item = n.items.find((i) => i.findingId === ASKED_BEFORE);
  assert.ok(item, "the callout is not on the notice");
  assert.equal(item!.weight, "info");
  assert.equal(item!.planStates, "", `plan states: ${item!.planStates}`);
  const lines = renderCorrectionNoticeText(n).split("\n");
  const at = lines.findIndex((l) => l.includes(`${item!.number}. [INFO] ${item!.title}`));
  assert.ok(at >= 0, "the item is not printed");
  const own = lines.slice(at + 1, lines.findIndex((l, i) => i > at && !/^\s{4}\S/.test(l)));
  assert.ok(own.every((l) => !/Plan states:|Not shown in the submitted package/.test(l)), own.join("\n"));
});
await check("MUST PASS: the next job at the agency gets ONE callout naming the asks, worded as agency mail", () => {
  const f = gateOf(next).findings.filter((x) => x.id === ASKED_BEFORE);
  assert.equal(f.length, 1, "no asked-before callout");
  assert.equal(f[0].severity, "callout");
  assert.equal(f[0].installerCallout, false);
  assert.match(f[0].message, /rafter spans within the prescriptive span table/);
  assert.match(f[0].message, /design snow load/);
  assert.match(f[0].message, /zoning approval before this agency issues the permit/);
  assert.match(f[0].message, /2026-03-03/);
  assert.match(f[0].message, /agency mail/);
  assert.match(f[0].message, /not a rule/);
  // Never worded as something this plan lacks.
  assert.doesNotMatch(`${f[0].title} ${f[0].message}`, /missing|not on the plans|this plan (?:lacks|does not)/i);
  assert.doesNotMatch(f[0].message, /Pellston|Wrenfield|QBR-/);
});
await check("MUST EXCLUDE: no candidate changes a QC verdict or the gate (with and without the rows: the callout alone differs)", () => {
  const submitOf = () => {
    const g = R.getSubmitGateReport(db, next);
    return { decision: g.decision, canPrepare: g.canPrepareSubmission, canHumanSubmit: g.canHumanSubmit, blockers: g.blockerCount, warnings: g.warningCount, checks: g.checks.map((c) => `${c.id}:${c.status}`).sort() };
  };
  const withAsks = gateOf(next);
  const qcWith = qcOf(next);
  const submitWith = submitOf();
  // Not a vacuous comparison: the job has findings and QC rows of its own.
  assert.ok(judged(withAsks.findings).length > 0 && qcWith.length > 0, "fixture: nothing to compare");
  const saved = db.query<Record<string, unknown>>("SELECT * FROM agency_review_asks");
  db.run("DELETE FROM agency_review_asks");
  try {
    const without = gateOf(next);
    assert.ok(!without.findings.some((f) => f.id === ASKED_BEFORE));
    assert.deepEqual(judged(withAsks.findings), judged(without.findings));
    assert.deepEqual(qcOf(next), qcWith);
    assert.deepEqual(submitOf(), submitWith);
  } finally {
    for (const r of saved) {
      db.run(`INSERT INTO agency_review_asks (${Object.keys(r).join(", ")}) VALUES (${Object.keys(r).map(() => "?").join(", ")})`, Object.values(r));
    }
  }
  assert.ok(gateOf(next).findings.some((f) => f.id === ASKED_BEFORE && f.severity === "callout"));
});
await check("MUST EXCLUDE: another agency in the state, and the same name in another state, get none", () => {
  assert.ok(!gateOf(mkProject("City of Otherby")).findings.some((f) => f.id === ASKED_BEFORE));
  assert.ok(!gateOf(mkProject(AGENCY, "AZ")).findings.some((f) => f.id === ASKED_BEFORE));
  assert.deepEqual(CP.resolveEffectiveCodeContext(db, "AZ", AGENCY).agencyAsks ?? [], []);
});
await check("the same jurisdiction under another label reads the same candidates (never a fuzzy neighbour)", () => {
  assert.equal((CP.resolveEffectiveCodeContext(db, "NM", "Quillmoor").agencyAsks ?? []).length, asksOf(AGENCY).length);
  assert.ok(asksOf(AGENCY).length >= 3);
  assert.equal((CP.resolveEffectiveCodeContext(db, "NM", "City of Quillmoor Heights").agencyAsks ?? []).length, 0);
});

// ── 5b. The repo's own synthetic notice templates (#427's fixture, the issue's named file) ──────────
// 17 invented look-alike notices across the notice families. Exactly one is an Accela notice with a
// "Comment:" line, and it is payment-only: through the real import it must be read (the line starts a
// line once the mail is text, and the agency and state are found: not skipped) as ONE fee fact, and
// nothing in the file may become a candidate (the utility notices, the other cities' notices).
await check("MUST PASS / MUST EXCLUDE: the repo's 17 synthetic notice templates give one fee fact and no candidate", async () => {
  const before = snapshot("SELECT * FROM agency_review_asks");
  const mbox = fs.readFileSync(path.join(REPO, "backend", "test", "fixtures", "notice-emails", "notice-templates-synthetic.mbox"), "utf8");
  const r = await KB.importMboxKnowledge(db, { orgId: DEFAULT_ORG_ID, mboxText: mbox, sourceLabel: "repo notice templates" }, { enrich: async () => null });
  const t = r.agencyAsks;
  assert.ok(t, "the import reports no agency asks");
  assert.deepEqual(
    { comments: t!.comments, rules: t!.rules, prerequisites: t!.prerequisites, feeFacts: t!.feeFacts, unrecognized: t!.unrecognized, skipped: t!.skipped, rowsWritten: t!.rowsWritten },
    { comments: 1, rules: 0, prerequisites: 0, feeFacts: 1, unrecognized: 0, skipped: 0, rowsWritten: 0 },
  );
  assert.equal(snapshot("SELECT * FROM agency_review_asks"), before, "a template notice wrote a candidate");
});

// ── 6. No agency name in the module ────────────────────────────────────────────────────────────
// placeNameGuard.test scans every source file for the markets' place names; this pins that the
// fixture's own invented agencies never became code either.
await check("MUST EXCLUDE: no agency name in agencyReviewAsks.ts (the fixture's agencies stay data)", () => {
  const src = fs.readFileSync(path.join(REPO, "backend", "src", "agencyReviewAsks.ts"), "utf8");
  for (const name of ["Quillmoor", "Tessaby", "Otherby"]) assert.ok(!src.includes(name), name);
  assert.doesNotMatch(src, /\b(?:city|county|town)\s+of\s+[A-Z]/);
});

console.log(`\n${failures ? "FAIL" : "PASS"} agencyReviewAsks: ${passed}/${passed + failures} checks passed`);
try { db.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows may still hold the file */ }
process.exit(failures ? 1 : 0);
