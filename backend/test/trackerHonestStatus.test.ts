// THE CLIENT TRACKER AND STATUS PAGE SAY ONLY WHAT WE KNOW (process review 2026-12-01, "honest status").
//
// Six fixes, each driven through the real builders (clientPortalPayload / publicProjectStatusPayload /
// clientUpdateFor) and, where the words reach a page, the SHIPPED portal.html / status.html scripts run
// in node:vm against the real payload:
//   (1) a check that READ NOTHING no longer advances last_checked_at, and the pages say the status is
//       being confirmed instead of "last checked <today>"; a real read clears it;
//   (2) a status the map does not know reads "Being confirmed", never "In progress";
//   (3) a new job (parsed / qc_failed / qc_passed) reads "Received — preparing filings", never
//       "Checks found a problem", and is not painted as a warning;
//   (4) the job's badge is green only when EVERY required filing is done; otherwise it says how many;
//   (5) "ready for issue" is one wording on the tracker, the status page, the card, the timeline and
//       the email subject;
//   (6) no client update says "Nothing needed from you" (it cannot know); an empty action is left out.
// Synthetic values only.   npx tsx backend/test/trackerHonestStatus.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tracker-honest-status-test-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.PROJECT_DOCS_DIR = path.join(tmpDir, "docs");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.CLIENT_NOTIFICATIONS = "off";
delete process.env.SMTP_HOST;
delete process.env.PORTAL_AUTOSEED;

const { openDatabase } = await import("../src/db");
const { createClient } = await import("../src/clients");
const repo = await import("../src/repository");
const { createProject, getProjectDetail } = repo;
const portal = await import("../src/clientPortal");
const { ensureClientPortalToken, clientPortalPayload, publicProjectStatusPayload, publicCheckLabel, PUBLIC_STATUS_TEXT } = portal;
const { ensureStatusShareToken } = await import("../src/clientNotifier");
const { buildClientTimeline } = await import("../src/clientTimeline");
const { clientUpdateFor, clientUpdateNoteBody, CLIENT_FACING_OUTCOMES, CLIENT_MILESTONE_EVENTS, CLIENT_FILED_EVENT, READY_FOR_ISSUE_TEXT } = await import("../src/clientUpdates");

const db = await openDatabase();

let failures = 0;
let total = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  total++;
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
/** The shipped page's one inline script, run against a stub document and the REAL payload. */
async function renderPage(file: string, payload: unknown): Promise<string> {
  const html = fs.readFileSync(path.join(REPO, "frontend", file), "utf8");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 1, `${file} has ${scripts.length} inline scripts`);
  const app = { innerHTML: "" };
  const sandbox: Record<string, unknown> = {
    console: { log() {}, warn() {}, error() {} },
    URLSearchParams,
    setTimeout,
    document: { getElementById: (id: string) => (id === "app" ? app : { innerHTML: "" }) },
    location: { search: "?token=harness" },
    fetch: async () => ({ ok: true, status: 200, json: async () => payload }),
  };
  vm.createContext(sandbox);
  vm.runInContext(`${scripts[0]}\n;globalThis.__rendered = load();`, sandbox, { filename: file });
  await (sandbox as { __rendered?: Promise<void> }).__rendered;
  const out = String(app.innerHTML || "");
  // Every error state the pages have: a 404 ("isn't valid"), any other failure ("couldn't load"),
  // a link with no token ("isn't complete").
  assert.ok(!/isn't valid|couldn't load|isn't complete/.test(out), `${file} rendered its error state: ${out.slice(0, 300)}`);
  return out;
}

const client = createClient(db, { companyName: "Honest Solar", ccbLicenseNumber: "120101", businessEmail: "ops@honest.test" });
const mk = (owner: string, street: string) => createProject(db, {
  clientId: client.id, owner, street, city: "Coos Bay", state: "OR", ahj: "City of Coos Bay",
  utility: "Pacific Power", dcKw: "8", acKw: "6.4",
}).project;
const NOW = Date.now();
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
let seq = 0;
const target = (projectId: string, targetType: string, permitType: string, app: string) => {
  const id = `tgt-${++seq}`;
  db.run(
    `INSERT INTO permit_check_targets (id, project_id, target_type, permit_type, application_number, active, check_frequency_days, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, 7, ?, ?)`,
    [id, projectId, targetType, permitType, app, day(30), day(30)],
  );
  return id;
};
const reading = (projectId: string, targetId: string, outcome: string, label: string, at: string) => {
  db.run(
    `INSERT INTO permit_status_checks (id, project_id, target_id, source, raw_status_text, status_label, outcome, created_at)
     VALUES (?, ?, ?, 'portal', 'Record Status: synthetic', ?, ?, ?)`,
    [`chk-${++seq}`, projectId, targetId, label, outcome, at],
  );
  db.run("UPDATE permit_check_targets SET latest_outcome = ?, latest_status_label = ?, last_checked_at = ?, updated_at = ? WHERE id = ?",
    [outcome, label, at, at, targetId]);
};
const setStatus = (projectId: string, status: string) => db.run("UPDATE projects SET status = ? WHERE id = ?", [status, projectId]);
const trackerProject = (projectId: string) => {
  const p = clientPortalPayload(db, ensureClientPortalToken(db, client.id))!.projects.find((x) => x.id === projectId);
  assert.ok(p, `project ${projectId} is not on the tracker`);
  return p!;
};
const statusPayload = (projectId: string) => publicProjectStatusPayload(db, ensureStatusShareToken(db, projectId))!;
const trackerPayload = () => clientPortalPayload(db, ensureClientPortalToken(db, client.id))!;
/** The rendered tracker card for one address — from its heading to the next card. */
const cardFor = (html: string, marker: string): string => {
  const at = html.indexOf(marker);
  assert.notEqual(at, -1, `the tracker never shows ${marker}`);
  const next = html.indexOf('<div class="card">', at);
  return html.slice(Math.max(0, html.lastIndexOf('<div class="card">', at)), next === -1 ? undefined : next);
};

// ── (1) A READ THAT READ NOTHING ───────────────────────────────────────────────────────────────
const gapJob = mk("Gap Owner", "11 Gap St");
setStatus(gapJob.id, "submitted");
const gapTarget = target(gapJob.id, "permit", "building", "GAP-0001");
reading(gapJob.id, gapTarget, "waiting", "In review", day(5));

await check("(1) must-exclude: a check that reads nothing leaves last_checked_at at the last REAL read", async () => {
  const result = await repo.recordPermitStatusCheck(db, gapJob.id, { targetId: gapTarget, source: "mock" });
  assert.match(String(result.unreadable || ""), /no readable status/i, `fixture premise: the check should read nothing: ${JSON.stringify(result.unreadable)}`);
  const row = db.get<{ last_checked_at: string; next_check_at: string }>("SELECT last_checked_at, next_check_at FROM permit_check_targets WHERE id = ?", [gapTarget])!;
  assert.equal(row.last_checked_at, day(5), `a failed read advanced last_checked_at: ${JSON.stringify(row)}`);
  assert.ok(row.next_check_at > new Date(NOW - 60_000).toISOString(), `the failed read was not rescheduled: ${JSON.stringify(row)}`);
});

await check("(1) must-exclude: both pages say the status is being confirmed, never 'last checked' today", async () => {
  const t = trackerProject(gapJob.id).tracks.find((x) => x.applicationNumber === "GAP-0001")!;
  assert.equal(t.readGap, true, JSON.stringify(t));
  assert.equal(t.reading, "unverified", JSON.stringify(t));
  const st = statusPayload(gapJob.id).tracks.find((x) => x.applicationNumber === "GAP-0001")!;
  assert.equal(st.readGap, true, JSON.stringify(st));
  const today = new Date().toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  for (const [file, payload] of [["portal.html", trackerPayload()], ["status.html", statusPayload(gapJob.id)]] as const) {
    const html = await renderPage(file, payload);
    const row = file === "portal.html" ? cardFor(html, "GAP-0001") : html;
    assert.match(row, /status being confirmed — our latest check could not read it/, `${file} does not say the status is being confirmed`);
    assert.ok(!row.includes(`last checked ${today}`), `${file} says "last checked ${today}" after a failed read`);
  }
});

await check("(1) must-pass: a real read clears it — the page says 'last checked' again", async () => {
  await new Promise((r) => setTimeout(r, 5));
  await repo.recordPermitStatusCheck(db, gapJob.id, { targetId: gapTarget, source: "manual", rawStatusText: "Record GAP-0001: Residential Building. Record Status: In Review." });
  const t = trackerProject(gapJob.id).tracks.find((x) => x.applicationNumber === "GAP-0001")!;
  assert.equal(t.readGap, false, JSON.stringify(t));
  assert.ok(String(t.lastCheckedAt) > day(1), `a real read did not advance last_checked_at: ${t.lastCheckedAt}`);
  const row = cardFor(await renderPage("portal.html", trackerPayload()), "GAP-0001");
  assert.match(row, /last checked /);
  assert.doesNotMatch(row, /status being confirmed/);
});

await check("(1) a row written before the fix (the failed read stamped last_checked_at, then its audit row) still reads as being confirmed", () => {
  const legacyJob = mk("Legacy Owner", "12 Gap St");
  const legacyTarget = target(legacyJob.id, "permit", "building", "GAP-0002");
  reading(legacyJob.id, legacyTarget, "waiting", "In review", day(9));
  const stamped = new Date(NOW - 120_000).toISOString();
  db.run("UPDATE permit_check_targets SET last_checked_at = ? WHERE id = ?", [stamped, legacyTarget]);
  db.run(
    "INSERT INTO audit_logs (id, project_id, actor_type, actor_name, action, details, created_at) VALUES (?, ?, 'system', 'permit monitor', 'permit_status.unreadable', ?, ?)",
    [`aud-${++seq}`, legacyJob.id, JSON.stringify({ targetId: legacyTarget, reason: "synthetic" }), stamped],
  );
  assert.equal(trackerProject(legacyJob.id).tracks[0].readGap, true);
});

// ── (2) AN UNRECOGNISED STATUS ─────────────────────────────────────────────────────────────────
const oddJob = mk("Odd Owner", "21 Odd St");
await check("(2) must-exclude: a status the map does not know reads 'Being confirmed' on both pages, never 'In progress'", async () => {
  setStatus(oddJob.id, "mystery_state");
  assert.equal(trackerProject(oddJob.id).status, "Being confirmed");
  assert.equal(statusPayload(oddJob.id).project.statusText, "Being confirmed");
  assert.equal(portal.publicStatusText("constructor"), "Being confirmed", "a prototype key read as a status");
  const statusHtml = await renderPage("status.html", statusPayload(oddJob.id));
  assert.match(statusHtml, /<div class="hero-status">Being confirmed<\/div>/);
  assert.doesNotMatch(statusHtml + cardFor(await renderPage("portal.html", trackerPayload()), "21 Odd St"), /In progress/);
});
await check("(2) must-pass: a known status keeps its own words on both pages", async () => {
  setStatus(oddJob.id, "submitted");
  assert.equal(trackerProject(oddJob.id).status, "Submitted — awaiting agency review");
  assert.match(await renderPage("status.html", statusPayload(oddJob.id)), /<div class="hero-status">Submitted — awaiting agency review<\/div>/);
});

// ── (3) A NEW JOB ──────────────────────────────────────────────────────────────────────────────
const newJob = mk("New Owner", "31 New St");
await check("(3) must-exclude: a new job at parsed / qc_failed / qc_passed reads 'Received — preparing filings', never a problem, and is not amber", async () => {
  for (const s of ["parsed", "qc_failed", "qc_passed"]) {
    setStatus(newJob.id, s);
    assert.equal(trackerProject(newJob.id).status, "Received — preparing filings", s);
    assert.equal(statusPayload(newJob.id).project.statusText, "Received — preparing filings", s);
    const card = cardFor(await renderPage("portal.html", trackerPayload()), "31 New St");
    assert.match(card, /<span class="badge ">Received — preparing filings<\/span>/, `${s}: ${card.slice(0, 400)}`);
    assert.doesNotMatch(card, /Checks found a problem|badge warn/, s);
  }
});
await check("(3) must-pass: a correction still reads as one and is still amber", async () => {
  setStatus(newJob.id, "correction_received");
  const card = cardFor(await renderPage("portal.html", trackerPayload()), "31 New St");
  assert.match(card, /<span class="badge warn">Correction requested — being addressed<\/span>/);
});

// ── (4) GREEN ONLY WHEN EVERY FILING IS DONE ───────────────────────────────────────────────────
const greenJob = mk("Green Owner", "41 Green St");
const bld = target(greenJob.id, "permit", "building", "GRN-STR");
const ele = target(greenJob.id, "permit", "electrical", "GRN-ELEC");
const nem = target(greenJob.id, "nem", "nem", "GRN-NEM");
reading(greenJob.id, bld, "waiting", "In review", day(4));
reading(greenJob.id, ele, "waiting", "In review", day(4));
reading(greenJob.id, nem, "nem_approved", "NEM / interconnection approved", day(2));
setStatus(greenJob.id, "nem_approved");
await check("(4) must-exclude: interconnection approved with the permits in review is NOT green and says how far it has got", async () => {
  const p = trackerProject(greenJob.id);
  assert.equal(p.allTracksDone, false, JSON.stringify(p));
  assert.match(p.status, /^Interconnection approved — 1 of 3 filings done$/, p.status);
  const card = cardFor(await renderPage("portal.html", trackerPayload()), "41 Green St");
  const head = card.slice(0, card.indexOf('<div class="card-body">'));
  assert.doesNotMatch(head, /badge good/, `the job badge is green with filings open: ${head}`);
  assert.match(head, /Interconnection approved — 1 of 3 filings done/);
  assert.match(card, /<span class="badge good">Interconnection approved<\/span>/, "the finished TRACK lost its own green");
});
await check("(4) must-pass: once every filing is done the job is green, with no count", async () => {
  reading(greenJob.id, bld, "issued", "Permit issued", day(1));
  reading(greenJob.id, ele, "issued", "Permit issued", day(1));
  setStatus(greenJob.id, "issued");
  const p = trackerProject(greenJob.id);
  assert.equal(p.allTracksDone, true, JSON.stringify(p));
  assert.equal(p.status, "Permit issued");
  const card = cardFor(await renderPage("portal.html", trackerPayload()), "41 Green St");
  assert.match(card.slice(0, card.indexOf('<div class="card-body">')), /<span class="badge good">Permit issued<\/span>/);
});
await check("(4) an older payload with no allTracksDone is never green (unknown is not done)", async () => {
  const payload = trackerPayload();
  for (const p of payload.projects) delete (p as { allTracksDone?: boolean }).allTracksDone;
  const card = cardFor(await renderPage("portal.html", payload), "41 Green St");
  assert.doesNotMatch(card.slice(0, card.indexOf('<div class="card-body">')), /badge good/);
});

// ── (5) ONE "READY FOR ISSUE" ──────────────────────────────────────────────────────────────────
const rfiJob = mk("Ready Owner", "51 Ready St");
const rfiTarget = target(rfiJob.id, "permit", "building", "RFI-STR");
reading(rfiJob.id, rfiTarget, "ready_for_issue", "Ready for issue", day(1));
setStatus(rfiJob.id, "ready_for_issue");
await check("(5) must-pass: the tracker, the status page, the card, the timeline and the email subject all use the one wording", async () => {
  assert.equal(READY_FOR_ISSUE_TEXT, "Approved — fee or pickup due before issue");
  assert.equal(PUBLIC_STATUS_TEXT.ready_for_issue, READY_FOR_ISSUE_TEXT);
  assert.equal(trackerProject(rfiJob.id).status, READY_FOR_ISSUE_TEXT);
  assert.equal(statusPayload(rfiJob.id).project.statusText, READY_FOR_ISSUE_TEXT);
  assert.equal(publicCheckLabel("ready_for_issue", "Ready for issue", "permit"), READY_FOR_ISSUE_TEXT);
  const steps = buildClientTimeline(db, getProjectDetail(db, rfiJob.id).project).steps;
  assert.ok(steps.some((s) => s.detail === READY_FOR_ISSUE_TEXT), `timeline: ${JSON.stringify(steps.map((s) => s.detail))}`);
  const u = clientUpdateFor(db, getProjectDetail(db, rfiJob.id).project, "ready_for_issue", { targetType: "permit", permitType: "building" })!;
  assert.equal(u.subject, "Permit approved — fee or pickup due before issue");
  assert.match(await renderPage("status.html", statusPayload(rfiJob.id)), new RegExp(`<div class="hero-status">${READY_FOR_ISSUE_TEXT}</div>`));
});
await check("(5) must-exclude: none of the three old wordings survives anywhere a client reads", async () => {
  const blobs = [
    JSON.stringify(trackerProject(rfiJob.id)),
    JSON.stringify(statusPayload(rfiJob.id)),
    JSON.stringify(clientUpdateFor(db, getProjectDetail(db, rfiJob.id).project, "ready_for_issue", { targetType: "permit", permitType: "building" })),
    await renderPage("status.html", statusPayload(rfiJob.id)),
  ];
  for (const b of blobs) assert.doesNotMatch(b, /Permit ready for issue|fees or pickup may be due|Approved — ready for issue/, b.slice(0, 300));
  // the narrower, known fee wording is untouched
  assert.equal(publicCheckLabel("ready_for_issue", "Ready for issue - fee/payment needed", "permit"), "Approved — fee due before issue");
});

// ── (6) NEVER "NOTHING NEEDED FROM YOU" ────────────────────────────────────────────────────────
await check("(6) must-exclude: no client update, on any event and either track state, says nothing is needed", () => {
  const project = getProjectDetail(db, greenJob.id).project;
  const events = [...CLIENT_FACING_OUTCOMES, CLIENT_FILED_EVENT, ...CLIENT_MILESTONE_EVENTS];
  for (const ev of events) {
    for (const targetType of ["permit", "nem"]) {
      const u = clientUpdateFor(db, project, ev, { targetType, permitType: targetType === "nem" ? "nem" : "building" });
      if (!u) continue;
      const body = clientUpdateNoteBody(u);
      assert.doesNotMatch(`${u.action} ${body}`, /nothing (is )?needed|nothing for you to do/i, `${ev}/${targetType}: ${body}`);
      assert.ok(!/\s$/.test(body) && !/ {2}/.test(body), `${ev}/${targetType}: an empty action left stray spaces: ${JSON.stringify(body)}`);
    }
  }
});
await check("(6) must-pass: where something IS known it is still said — the open filing is named, the PTO request is theirs", () => {
  const openJob = mk("Open Owner", "61 Open St");
  const p1 = target(openJob.id, "permit", "building", "OPN-STR");
  const n1 = target(openJob.id, "nem", "nem", "OPN-NEM");
  reading(openJob.id, p1, "waiting", "In review", day(3));
  reading(openJob.id, n1, "waiting", "In review", day(3));
  const project = getProjectDetail(db, openJob.id).project;
  const nemDone = clientUpdateFor(db, project, "nem_approved", { targetType: "nem", permitType: "nem" })!;
  assert.match(nemDone.action, /City of Coos Bay permit is still in review/);
  const final = clientUpdateFor(db, project, "final_passed", { targetType: "permit" })!;
  assert.match(final.action, /^Next for you: send the signed final inspection card/);
});

db.close?.();
try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
console.log(failures === 0 ? `\nAll ${total} trackerHonestStatus checks passed.` : `\n${failures} of ${total} trackerHonestStatus check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
