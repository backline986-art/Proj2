// CLOSE A CORRECTION BY HAND (2026-12-01 process review, "finish buttons" item 1).
//
// The server had /resolve but the dashboard had no button, so corrections answered outside Keelix
// stayed open and overdue forever. Now a named person closes an OPEN correction with one of three
// reasons — handled by hand / answered by reply / not really a correction — through
// closeCorrectionByHand (the route /api/corrections/:id/close-by-hand). Checks:
//   - the reason and the person are kept on the row and in the audit; it stops being open/overdue;
//   - closing the last one takes the project out of the correction state (resolveCorrection's own
//     still-filed / re-stage split);
//   - "not really a correction" also retracts what the knowledge base learned from it;
//   MUST EXCLUDE: an unknown reason (400), no name (400), an already-closed correction (409), and
//     nothing is sent (no communications row);
//   - THE CARD: an open correction offers the reason picker + Close; a closed one shows who / why /
//     when and no Close control; every value esc()'d.
//
// Run: npx tsx backend/test/correctionCloseByHand.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "correction-close-by-hand-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.PORTAL_AUTOSEED = "0";
process.env.CLIENT_NOTIFICATIONS = "off";
process.env.BACKGROUND_WORKERS = "off";
process.env.RUN_TRIAGE = "off";
delete process.env.SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const { openDatabase } = await import("../src/db");
const R = await import("../src/repository");
const db = await openDatabase();
type Row = Record<string, unknown>;

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};
const status = (e: unknown): number | undefined => (e as { status?: number } | null)?.status;
const attempt = (fn: () => unknown): unknown => { try { fn(); return null; } catch (e) { return e; } };
const comms = (): number => Number(db.get<Row>("SELECT COUNT(*) AS n FROM communications")?.n ?? 0);

const newProject = (owner: string) => R.createProject(db, {
  owner, street: "12 Sample Way", city: "Exampleton", state: "WA", zip: "98000",
  ahj: "Exampleton", utility: "Pacific Power", dcKw: "5", acKw: "4",
} as never).project.id;

// An open correction that is already OVERDUE (noticed 30 days ago), with the project in the
// correction state — the shape the review found stuck.
const pid = newProject("Close Hand");
const noticed = new Date(Date.now() - 30 * 86_400_000).toISOString();
R.addManualCorrection(db, pid, "Provide the attachment detail for the rail spacing.", "manual", { noticedAt: noticed });
const cid = String(db.get<Row>("SELECT id FROM corrections WHERE project_id = ?", [pid])!.id);
db.run("UPDATE projects SET status = 'correction_received' WHERE id = ?", [pid]);
const before = comms();

check("premise: the correction is open and overdue", () => {
  const c = R.getProjectDetail(db, pid).corrections.find((x) => x.id === cid)!;
  assert.equal(c.closedAt, null);
  assert.equal(c.isOverdue, true);
});
check("MUST EXCLUDE: an unknown or missing reason is a 400 and nothing changes", () => {
  for (const reason of ["", "done", "resolved", undefined]) {
    assert.equal(status(attempt(() => R.closeCorrectionByHand(db, cid, { reason, by: "Robin Closer" }))), 400, String(reason));
  }
  assert.equal(db.get<Row>("SELECT closed_at FROM corrections WHERE id = ?", [cid])!.closed_at, null);
});
check("MUST EXCLUDE: no name is a 400 and nothing changes", () => {
  assert.equal(status(attempt(() => R.closeCorrectionByHand(db, cid, { reason: "handled_by_hand", by: "  " }))), 400);
  assert.equal(db.get<Row>("SELECT closed_at FROM corrections WHERE id = ?", [cid])!.closed_at, null);
});
check("CLOSE: handled by hand — closed, not overdue, who and why kept, audited, project leaves the correction state", () => {
  const c = R.closeCorrectionByHand(db, cid, { reason: "handled_by_hand", by: "Robin Closer" });
  assert.ok(c.closedAt);
  assert.equal(c.isOverdue, false);
  assert.equal(c.closeReason, "handled_by_hand");
  assert.equal(c.closedBy, "Robin Closer");
  const audit = db.get<Row>("SELECT actor_type, actor_name, details FROM audit_logs WHERE project_id = ? AND action = 'correction.resolved' ORDER BY created_at DESC LIMIT 1", [pid])!;
  assert.equal(audit.actor_type, "human");
  assert.equal(audit.actor_name, "Robin Closer");
  assert.match(String(audit.details), /handled_by_hand/);
  // Nothing on file: resolveCorrection's own re-stage leg.
  assert.equal(R.getProjectDetail(db, pid).project.status, "ready_to_resubmit");
  assert.equal(R.listOverdueCorrections(db).some((x: { id: string }) => x.id === cid), false, "off the overdue list");
});
check("MUST EXCLUDE: an already-closed correction is a 409, and its close is not re-stamped", () => {
  const was = String(db.get<Row>("SELECT closed_at FROM corrections WHERE id = ?", [cid])!.closed_at);
  assert.equal(status(attempt(() => R.closeCorrectionByHand(db, cid, { reason: "answered_by_reply", by: "Robin Closer" }))), 409);
  const row = db.get<Row>("SELECT closed_at, close_reason FROM corrections WHERE id = ?", [cid])!;
  assert.equal(String(row.closed_at), was);
  assert.equal(row.close_reason, "handled_by_hand");
});
check("NOT A CORRECTION: also retracts what it taught the knowledge base (sticky)", () => {
  const p2 = newProject("Not Real");
  R.addManualCorrection(db, p2, "Your permit fee receipt is attached for your records.");
  const c2 = String(db.get<Row>("SELECT id FROM corrections WHERE project_id = ?", [p2])!.id);
  const closed = R.closeCorrectionByHand(db, c2, { reason: "not_a_correction", by: "Robin Closer" });
  assert.equal(closed.closeReason, "not_a_correction");
  assert.equal(db.get<Row>("SELECT learning_retracted FROM corrections WHERE id = ?", [c2])!.learning_retracted, 1);
  assert.equal(Number(db.get<Row>("SELECT COUNT(*) AS n FROM historical_failure_examples WHERE correction_id = ?", [c2])!.n), 0);
  assert.ok(db.get<Row>("SELECT id FROM audit_logs WHERE project_id = ? AND action = 'correction.learning_retracted'", [p2]));
});
check("MUST EXCLUDE: answered by reply does NOT retract learning", () => {
  const p3 = newProject("Reply Close");
  R.addManualCorrection(db, p3, "Add the main panel rating to sheet E-1.");
  const c3 = String(db.get<Row>("SELECT id FROM corrections WHERE project_id = ?", [p3])!.id);
  R.closeCorrectionByHand(db, c3, { reason: "answered_by_reply", by: "Robin Closer" });
  assert.equal(Number(db.get<Row>("SELECT learning_retracted FROM corrections WHERE id = ?", [c3])!.learning_retracted ?? 0), 0);
});
check("NOTHING IS SENT: no communications row from any close", () => {
  assert.equal(comms(), before);
});

// ── THE CARD (the shipped function lifted out of dashboard.js) ─────────────────────────────────
const here = path.dirname(fileURLToPath(import.meta.url));
const dashboard = fs.readFileSync(path.join(here, "..", "..", "frontend", "dashboard.js"), "utf8").replace(/\r\n/g, "\n");
const cut = (kind: "function" | "const", name: string): string => {
  const re = kind === "function" ? new RegExp(`^function ${name}\\(`, "m") : new RegExp(`^const ${name} = `, "m");
  const m = re.exec(dashboard);
  if (!m) throw new Error(`dashboard.js: could not find ${kind} ${name}`);
  if (kind === "const" && !/^const \w+ = [{[]/.test(dashboard.slice(m.index, m.index + 200))) {
    return dashboard.slice(m.index, dashboard.indexOf(";", m.index) + 1);
  }
  let depth = 0, end = -1;
  for (let j = dashboard.indexOf("{", m.index); j < dashboard.length; j++) {
    if (dashboard[j] === "{") depth++;
    else if (dashboard[j] === "}") { depth--; if (depth === 0) { end = j + 1; break; } }
  }
  return dashboard.slice(m.index, end) + (kind === "const" ? ";" : "");
};
const bundle = [
  cut("function", "esc"), cut("function", "humanize"), cut("function", "fmtDate"), cut("function", "correctionSlaBadge"),
  cut("const", "JURISDICTION_CRITERION_LABELS"), cut("const", "JURISDICTION_STATUS_LABELS"), cut("function", "jurisdictionProposalsHtml"),
  cut("const", "REVIEW_RULE_FIELD_LABELS"), cut("const", "REVIEW_RULE_STATUS_LABELS"), cut("function", "reviewRuleProposalsHtml"),
  cut("function", "correctionTriageHtml"), cut("const", "CORRECTION_LEAD_CHARS"), cut("function", "correctionReasonHtml"), cut("function", "correctionCardHtml"),
].join("\n\n");
type Card = (correction: Record<string, unknown>, triage: Record<string, unknown> | null, projectStatus: string) => string;
// eslint-disable-next-line no-new-func
const card = (new Function(`${bundle}\nreturn correctionCardHtml;`)() as Card);
const base = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "c-<x>", projectId: "p-1", source: "manual", correctionText: "Add the rail spacing.", sourceText: "", extraction: "not_extracted",
  correctionBucket: "A_we_fix", bucketLabel: "We fix", rootCause: "", requiredAction: "", assignedTo: "", draftResponse: "",
  humanApproved: false, resubmitted: false, newRuleRecommended: false,
  createdAt: "2026-11-01T10:00:00.000Z", closedAt: null, dueAt: "2026-11-06", slaDays: 5, daysOpen: 30, isOverdue: true, ...over,
});

check("CARD: an open correction offers the three reasons and Close correction", () => {
  const html = card(base(), null, "correction_received");
  assert.match(html, /data-close-correction="c-&lt;x&gt;"/);
  for (const v of ["handled_by_hand", "answered_by_reply", "not_a_correction"]) assert.match(html, new RegExp(`<option value="${v}">`));
  assert.doesNotMatch(html, /data-correction-closed-by/);
});
check("CARD MUST EXCLUDE: a closed correction has no Close control; a hand close says who, why and when (escaped)", () => {
  const html = card(base({ closedAt: "2026-12-01T15:00:00.000Z", isOverdue: false, closeReason: "answered_by_reply", closedBy: "<b>Robin</b>" }), null, "submitted");
  assert.doesNotMatch(html, /data-close-correction=/);
  assert.match(html, /data-correction-closed-by/);
  assert.match(html, /answered by reply/);
  assert.match(html, /&lt;b&gt;Robin&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>Robin<\/b>/);
});
check("CARD MUST EXCLUDE: a correction closed some other way (resubmission) gets no 'closed by' line", () => {
  const html = card(base({ closedAt: "2026-12-01T15:00:00.000Z", isOverdue: false, closeReason: "", closedBy: "" }), null, "submitted");
  assert.doesNotMatch(html, /data-close-correction=/);
  assert.doesNotMatch(html, /data-correction-closed-by/);
});

if (failures) { console.error(`\n${failures} correctionCloseByHand test(s) failed.`); process.exit(1); }
console.log("\nAll correctionCloseByHand tests passed.");
process.exit(0);
