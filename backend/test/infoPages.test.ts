// HUMAN-VERIFIED INFORMATION PAGES, THE BACKEND (#344, option B): backend/src/infoPages.ts, migration
// v50, autoLearn's finalize, repository.deleteProject and the six routes — on a scratch DB, through
// the real write paths.
//
//   MIGRATION — v50 creates both tables and all four indexes, and replays after its schema_meta row is
//               deleted; listing on a fresh DB writes nothing.
//   CAPTURE   — a learn the backstop held at an unverified page (the learner stubbed through
//               setAutoLearnSeamsForTests) records ONE open candidate with its screenshot through
//               autoLearn's finalize, audits it, and says so in the message; the learn is handed
//               the live passes and the prior-progress answer. A second sighting bumps it; a
//               dismissed one stays dismissed (and the message names who); a verified one is never
//               touched; after a withdrawal a re-capture is a NEW open row.
//   VERIFY    — refuses (409) a stale card, a non-open row, no screenshot, an older identity version,
//               a page with a field / a GET form / a filing action, a missing / unreadable / file-
//               carrying / different held request, the project's own values on the page, a prefix
//               that is not entry clicks, and a duplicate live identity. Success writes the shared
//               row FROM THE ROW, audits it, stamps the candidate.
//   RULE 3    — a re-capture with another identity leaves the pass byte-identical; a person's
//               withdraw DELETES the row (the audit keeps its history) and the bot stops receiving it.
//   FORGED    — a pass row written by any path but the verify action (a direct insert, a copy of a
//               real row) is never handed to a run; a pass "moved" to another host, path, control,
//               request or step sequence, or whose candidate no longer records the verification,
//               neither; pass-shaped fields saved onto recipe steps through the real save change
//               nothing. (Kill: drop the provenance check in liveInfoPagePasses and these go red.)
//   INCIDENTS — before the click (the page drifted) and after it (the page read as filed): audited
//               on the project, the pass DELETED, the fresh candidate recorded, the learn "failed"
//               with nothing recorded as filed; an unknown pass id is audited all the same.
//   DELETE    — deleting the project a page was verified on deletes its candidates and withdraws
//               that pass (audited with no project, so the history survives the project).
//   SHARED    — GET /api/info-page-passes carries no text, no hash of a value, no verifier, no project.
//   PROGRESS  — (round 2, fail closed) a tracking number of this project WHATEVER its URL (P5), a
//               staged / paused (P6) / interrupted (P4) / numbered run or submission on the same side,
//               an interrupted staging job, a recorded draft, and this project's earlier LEARNS
//               refuse: a use of a pass (at most once per project: B1a/P1, B1b/P2), and any learn that
//               did not end held, untouched, at an information page. The positive control: capture →
//               verify → the SAME project's next learn is handed false. THE HEADED RETRY is asked
//               afresh (P3/B2): attempt 1's use is on record and attempt 2 gets no pass. A learn that
//               throws after a use withdraws the pass. ALLOW ONCE MORE: a named person lifts the
//               learn history once; a hard reason, nothing to allow or a bad side refuses.
//   ROUND 3   — the learn is handed THIS JOB'S OWN VALUES (per-job keys; never a secret, a company
//               constant or a policy default); V9: a held result that recorded a write, or whose
//               steps are unknown, is never a clean hold; an AFTER-click incident (the run entered
//               none of the job's data on the page the verified click led to) withdraws the pass
//               after ONE project and warns EVERY project in its use ledger "may have filed" (the
//               card; the KB entry names them only inside the caller's org); a before-click incident
//               warns nobody; a learn that threw after a use warns its project.
//   ROUND 4   — the learn is handed key → VALUE, never the company's id (clientId) or any value of the
//               client record; RULE 6 (X1_xorg): an incident on another org's project leaves only a
//               GENERIC row on ours (no text, names, codes, counts or time — in the card, the raw audit
//               rows and the KB entry, both directions, and through the real routes with auth on), and
//               the run message counts only its own org; EXPIRY: a verification admits at most 10
//               distinct projects (the 11th is held; a deleted project's use still counts) and lasts 30
//               days (31 is held), the card says "verification expired — a person re-verifies", and the
//               existing verify on the fresh candidate restores it.
//   ROUTES    — auth OFF: JSON only (415); cross-origin and a rebinding Host are 403 and write
//               nothing; no name / "operator" is 400; a typed name verifies. Auth ON: 401 signed
//               out; an org ADMIN is 403 on verify (superadmin only) and the superadmin's verify
//               ignores a body name; another org's admin gets 404; withdraw needs a reason. Allow
//               once more: the same guards, superadmin when signed in, another org 404.
//
//   npx tsx backend/test/infoPages.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import http from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { REPO } from "./_isolate";
import { setupStageFixture, check, finish } from "./_stageFixture";
import {
  INFO_PAGE_IDENTITY_VERSION, digestInfoPageIdentity, infoPageEvidence, infoPagePrefixOf, sha256Hex,
  type InfoPageIdentityMaterial,
} from "../../shared/src/infoPagePass";
import type { InfoPageCandidateCapture, InfoPageIncident, InfoPageNextInformation } from "../../shared/src/types";

const fx = await setupStageFixture("info-pages");
const { db } = fx;
const IP = await import("../src/infoPages");
const autoLearn = await import("../src/autoLearn");

const ORIGIN = "https://permits.example.test";
const PROSE = "This is a permit request only. A Permit Tech will review your submission for minimum submittal standards. Please do not submit additional requests.";
const material = (patch: (m: InfoPageIdentityMaterial) => void = () => undefined): InfoPageIdentityMaterial => {
  const m: InfoPageIdentityMaterial = {
    version: INFO_PAGE_IDENTITY_VERSION,
    page: { origin: ORIGIN, path: "/permits/sfjsp", query: [] },
    title: "Development Hub Fixture",
    structure: {
      headings: [["1", "Development Hub Fixture"]],
      forms: [{ id: "smartguide_ApplyForAPermit", name: "", method: "post", enctype: "multipart/form-data", action: `${ORIGIN}/permits/sfjsp`, target: "", elements: [["button", "submit", "t_p1", null], ["button", "submit", "t_n1", null]] }],
      fillable: [], clickables: [["button", "submit", "t_p1", 0, ""], ["button", "submit", "t_n1", 0, ""]], frames: [],
    },
    facts: { fileInputsInForm: 0, customFormElements: 0, summaryOutsideChrome: 0, summaryInForm: 0, controlLabels: ["Previous", "Next"], hiddenNames: [], masked: 0, baseTarget: "" },
    text: `Development Hub Fixture Permitting Information ${PROSE} Previous Next`,
    control: { tag: "button", type: "submit", name: "t_n1", value: "", label: "Next", formIndex: 0, submitterIndex: 1, method: "post", action: `${ORIGIN}/permits/sfjsp`, enctype: "multipart/form-data", target: "" },
    request: { method: "POST", url: `${ORIGIN}/permits/sfjsp`, media: "multipart/form-data", body: [["t_n1", ""]] },
  };
  patch(m);
  return m;
};
const PREFIX = infoPagePrefixOf([
  { action: "goto", note: "entry url", value: `${ORIGIN}/permits/sfjsp?interviewID=Home` },
  { action: "click", note: "application entry: Apply For A Permit" },
  { action: "click", note: "permit type: Solar Permit Request" },
]);
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex").toString("base64");
const capture = (m: InfoPageIdentityMaterial = material(), o: Partial<InfoPageCandidateCapture> = {}): InfoPageCandidateCapture => {
  const d = digestInfoPageIdentity(m);
  return {
    identityVersion: d.version, identitySha256: d.identitySha256, origin: d.origin, path: d.path, controlLabel: d.control.label,
    digest: d, prefix: PREFIX,
    observed: { method: "POST", where: d.expected.where, actionUrlSha: d.expected.actionUrlSha, media: d.expected.media, body: d.expected.body, hasFilenamePart: false },
    evidence: infoPageEvidence(m), screenshotBase64: PNG, ...o,
  };
};
const cand = (projectId: string) => db.query<Record<string, unknown>>("SELECT * FROM portal_info_page_candidates WHERE project_id = ? ORDER BY first_seen_at, rowid", [projectId]);
const passRows = () => db.query<Record<string, unknown>>("SELECT * FROM portal_info_page_passes ORDER BY verified_at, rowid");
const verifyFn = (projectId: string, cid: string, identitySha256: string) => IP.verifyInfoPageCandidate(db, projectId, cid, { identitySha256, verifiedBy: "Pat Verifier", userId: "" });
const expect409 = (fn: () => unknown, re: RegExp): void => {
  try { fn(); } catch (e) {
    const err = e as { status?: number; message?: string };
    assert.equal(err.status, 409, `status ${err.status}: ${err.message}`);
    assert.match(String(err.message), re);
    return;
  }
  assert.fail("expected a 409");
};

// ── MIGRATION ─────────────────────────────────────────────────────────────────────────────────
await check("v50 creates both tables and all four indexes (and the pass table has no update-only columns)", () => {
  const names = db.query<{ name: string }>("SELECT name FROM sqlite_master WHERE name LIKE '%info_page%' AND name NOT LIKE 'sqlite_%'").map((r) => r.name).sort();
  assert.deepEqual(names, ["idx_info_page_cand_project", "idx_info_page_pass_origin", "portal_info_page_candidates", "portal_info_page_passes", "ux_info_page_cand_live", "ux_info_page_pass_identity"]);
  const cols = db.query<{ name: string }>("PRAGMA table_info(portal_info_page_passes)").map((r) => r.name);
  assert.ok(!cols.some((c) => /withdrawn/.test(c)), JSON.stringify(cols));
  // v50 is recorded as run. A later migration (v51, #440) may sit above it, as the replay check below already allows.
  assert.ok(db.get("SELECT version FROM schema_meta WHERE version = 50"), "schema_meta has no v50 row");
  assert.equal(Number(db.get<{ v: number }>("SELECT MAX(version) AS v FROM schema_meta")!.v) >= 50, true);
});
await check("listing on a fresh DB writes nothing (reads write nothing)", () => {
  const before = Number(db.get<{ n: number }>("SELECT total_changes() AS n")!.n);
  IP.liveInfoPagePasses(db); IP.listInfoPagePasses(db); IP.listInfoPageCandidates(db, "no-such-project");
  assert.equal(Number(db.get<{ n: number }>("SELECT total_changes() AS n")!.n), before);
});

// ── CAPTURE through autoLearn's finalize ──────────────────────────────────────────────────────
let handed: { infoPagePasses?: unknown[]; infoPagePriorProgress?: boolean } | null = null;
let nextCapture: InfoPageCandidateCapture | undefined;
let nextPassed: Array<{ passId: string; where: string }> | undefined;
let nextIncidents: InfoPageIncident[] | undefined;
let nextNextInfo: InfoPageNextInformation[] | undefined;
const stubLearn = () => ({
  ok: false, portalName: "stub", steps: [], reviewScreen: { fields: [], bodyTextSnippet: "" }, finalSubmitRecorded: false, pageCount: 2, pauseReason: null,
  message: nextIncidents?.some((i) => i.phase === "after") ? "STOPPED AFTER A VERIFIED INFORMATION PAGE: the page it led to reads as filed." : "HELD AT AN INFORMATION PAGE NO PERSON HAS VERIFIED: the network backstop held \"Next\".",
  stopReason: nextIncidents?.some((i) => i.phase === "after") ? "info_page_incident" : "backstop_abort",
  ...(nextCapture ? { infoPageCandidate: nextCapture } : {}), ...(nextPassed ? { infoPagePassed: nextPassed } : {}), ...(nextIncidents ? { infoPageIncidents: nextIncidents } : {}), ...(nextNextInfo ? { infoPageNextInfo: nextNextInfo } : {}),
});
// Round 2: every attempt's input is kept (the headed retry is a second call), and a test may script
// the attempts itself (report a use through the learner's own callback, throw, look bot-blocked…).
type LearnInput = {
  infoPagePasses?: Array<{ id: string }>; infoPagePriorProgress?: boolean; onInfoPagePassed?: (p: { passId: string; where: string }) => void; infoPageProofValues?: Record<string, string>;
  reserveInfoPagePass?: (p: { passId: string; where: string; switchKey?: string }) => ReadonlyArray<string> | Promise<ReadonlyArray<string>>;
  infoPagePassUnavailable?: boolean;
};
let handedAll: LearnInput[] = [];
let scripted: Array<(input: LearnInput) => unknown> = [];
autoLearn.setAutoLearnSeamsForTests({ learnPortal: (async (input: LearnInput) => {
  handed = input; handedAll.push(input);
  const next = scripted.shift();
  return next ? next(input) : stubLearn();
}) as never });
const runLearn = async (projectId: string, c?: InfoPageCandidateCapture, passed?: Array<{ passId: string; where: string }>, incidents?: InfoPageIncident[], nextInfo?: InfoPageNextInformation[]) => {
  nextCapture = c; nextPassed = passed; nextIncidents = incidents; nextNextInfo = nextInfo; handed = null; handedAll = [];
  return autoLearn.autoLearnPortal(db, projectId, { scope: "ahj", portalUrl: `${ORIGIN}/permits/sfjsp?interviewID=Home`, createdBy: "operator", permitType: "structural" });
};

const P1 = fx.newProject();
let cid1 = "";
await check("a held learn records ONE open candidate through autoLearn's finalize, with its screenshot, audited and named in the message", async () => {
  const r = await runLearn(P1, capture());
  const rows = cand(P1);
  assert.equal(rows.length, 1);
  cid1 = String(rows[0].id);
  assert.equal(rows[0].status, "open");
  assert.ok(Buffer.isBuffer(rows[0].screenshot_png) && (rows[0].screenshot_png as Buffer).length > 0, "no screenshot stored");
  assert.equal(fx.audits("portal.info_page_candidate_recorded").length, 1);
  assert.match(String(r.message), /Recorded for a person to verify/);
});
await check("the learn was handed the live passes (none yet) and the prior-progress answer (false: a fresh project)", () => {
  assert.ok(handed, "the stub learn was reached");
  assert.deepEqual(handed!.infoPagePasses, []);
  assert.equal(handed!.infoPagePriorProgress, false);
});
await check("a learn whose candidate was never held (no observed request) records nothing", async () => {
  const P = fx.newProject();
  await runLearn(P, capture(material(), { observed: null as never }));
  assert.equal(cand(P).length, 0);
});
await check("a second sighting bumps the open row (seen_count 2), never a second row", async () => {
  await runLearn(P1, capture());
  const rows = cand(P1);
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].seen_count), 2);
});
await check("the card lists it with no refusal (DevHub's shape) and the fee / review WARNINGS", () => {
  const list = IP.listInfoPageCandidates(db, P1);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].refusals, []);
  assert.ok(list[0].warnings.some((w) => /review wording/.test(w)), JSON.stringify(list[0].warnings));
  assert.equal(list[0].hasScreenshot, true);
  assert.ok(!("screenshot_png" in (list[0] as unknown as Record<string, unknown>)));
  assert.deepEqual(list[0].steps, [`go to ${ORIGIN}/permits/sfjsp?interviewID`, "application entry: Apply For A Permit", "permit type: Solar Permit Request"]);
});

// ── VERIFY: every refusal is a 409 that writes nothing ────────────────────────────────────────
const refusalCase = async (what: string, m: InfoPageIdentityMaterial, o: Partial<InfoPageCandidateCapture>, re: RegExp, after?: (cid: string) => void) => {
  await check(`verify refuses (409, nothing written): ${what}`, async () => {
    const P = fx.newProject();
    const c = capture(m, o);
    await runLearn(P, c);
    const cid = String(cand(P)[0].id);
    after?.(cid);
    const before = passRows().length;
    expect409(() => verifyFn(P, cid, c.identitySha256), re);
    assert.equal(passRows().length, before);
    assert.equal(String(cand(P)[0].status) === "verified", false);
  });
};
await check("verify refuses a STALE card (the identity on the card is not the row's)", () => {
  expect409(() => verifyFn(P1, cid1, sha256Hex("another page")), /changed/);
});
await refusalCase("no screenshot", material(), { screenshotBase64: undefined }, /no screenshot/);
await refusalCase("an older identity version", material(), {}, /identity version/, (cid) => db.run("UPDATE portal_info_page_candidates SET identity_version = ? WHERE id = ?", [INFO_PAGE_IDENTITY_VERSION - 1, cid]));
await refusalCase("a page with a field", material((m) => { m.structure.fillable.push(["input", "text", "addr", 0]); }), {}, /fillable/);
await refusalCase("a GET form", material((m) => { m.request.method = "GET"; }), {}, /not POST/);
await refusalCase("a filing-shaped action", material((m) => { m.request.url = `${ORIGIN}/permits/submitApplication`; }), {}, /filing/);
await refusalCase("the held request missing", material(), {}, /./, (cid) => db.run("UPDATE portal_info_page_candidates SET observed_json = 'null' WHERE id = ?", [cid]));
await refusalCase("the held request's body unreadable", material(), {}, /could not be read/, (cid) => {
  const o = JSON.parse(String(cand(db.get<{ project_id: string }>("SELECT project_id FROM portal_info_page_candidates WHERE id = ?", [cid])!.project_id)[0].observed_json));
  db.run("UPDATE portal_info_page_candidates SET observed_json = ? WHERE id = ?", [JSON.stringify({ ...o, body: null }), cid]);
});
await refusalCase("the held request carried a file part", material(), {}, /file/, (cid) => {
  const row = db.get<{ observed_json: string }>("SELECT observed_json FROM portal_info_page_candidates WHERE id = ?", [cid])!;
  db.run("UPDATE portal_info_page_candidates SET observed_json = ? WHERE id = ?", [JSON.stringify({ ...JSON.parse(row.observed_json), hasFilenamePart: true }), cid]);
});
await refusalCase("the held request differs from what the control sends", material(), {}, /not what the page's control sends/, (cid) => {
  const row = db.get<{ observed_json: string }>("SELECT observed_json FROM portal_info_page_candidates WHERE id = ?", [cid])!;
  db.run("UPDATE portal_info_page_candidates SET observed_json = ? WHERE id = ?", [JSON.stringify({ ...JSON.parse(row.observed_json), body: [["t_n1", sha256Hex("")], ["addr", sha256Hex("1 Main")]] }), cid]);
});
await refusalCase("a prefix that is not entry clicks", material(), { prefix: [...PREFIX, ["click", "advance: Yes", ""]] }, /not an entry click/);
await check("verify refuses (409): the project's own street on the page", async () => {
  const P = fx.newProject({ street: "4421 Unique Lane" });
  const c = capture(material((m) => { m.text += " Site: 4421 Unique Lane"; }));
  await runLearn(P, c);
  expect409(() => verifyFn(P, String(cand(P)[0].id), c.identitySha256), /own values/);
});

let pass1 = "";
await check("a person's verify writes the shared row FROM THE ROW, audits it and stamps the candidate", () => {
  const out = verifyFn(P1, cid1, capture().identitySha256);
  pass1 = out.passId;
  const p = passRows();
  assert.equal(p.length, 1);
  const c = capture();
  assert.equal(p[0].identity_sha256, c.identitySha256);
  assert.equal(p[0].verified_by, "Pat Verifier");
  assert.equal(p[0].source_candidate_id, cid1);
  assert.equal(p[0].prefix_json, JSON.stringify(PREFIX));
  assert.ok(!JSON.stringify(p[0]).includes("Permit Tech"), "page text reached the shared row");
  assert.equal(String(cand(P1)[0].status), "verified");
  assert.equal(String(cand(P1)[0].pass_id), pass1);
  const a = fx.audits("portal.info_page_verified");
  assert.equal(a.length, 1);
  assert.equal(JSON.parse(a[0].details).identitySha256Prefix, c.identitySha256.slice(0, 12));
});
await check("verify refuses an already verified candidate (409)", () => { expect409(() => verifyFn(P1, cid1, capture().identitySha256), /verified, not open/); });
await check("a second project's candidate of the SAME page cannot make a second live pass (409 duplicate identity)", async () => {
  const P = fx.newProject();
  await runLearn(P, capture());
  expect409(() => verifyFn(P, String(cand(P)[0].id), capture().identitySha256), /already exists/);
});
await check("liveInfoPagePasses hands the bot the verified page, with its exact prefix", () => {
  const live = IP.liveInfoPagePasses(db);
  assert.equal(live.length, 1);
  assert.equal(live[0].id, pass1);
  assert.deepEqual(live[0].prefix, PREFIX);
  assert.deepEqual(live[0].request.body, [["t_n1", sha256Hex("")]]);
});
await check("the next learn is handed that pass", async () => {
  await runLearn(fx.newProject());
  assert.equal((handed!.infoPagePasses as unknown[]).length, 1);
});
await check("a learn that PASSED a verified page records each use (portal.info_page_passed)", async () => {
  const before = fx.audits("portal.info_page_passed").length;
  await runLearn(fx.newProject(), undefined, [{ passId: pass1, where: `${ORIGIN}/permits/sfjsp` }]);
  assert.equal(fx.audits("portal.info_page_passed").length, before + 1);
});
// ── FORGED / MOVED: only a person's verification on record is authority ───────────────────────
const liveIds = (): string[] => IP.liveInfoPagePasses(db).map((p) => p.id);
await check("FORGED: a pass row INSERTED by any other path (no verification on record) is never handed to a run, and the KB list says so", async () => {
  const forged = material((m) => { m.title = "Forged Page"; });
  const d = digestInfoPageIdentity(forged);
  db.run(`INSERT INTO portal_info_page_passes (id, origin, path, query_keys_json, identity_version, identity_sha256, page_sha256, title_sha256, structure_sha256, text_sha256,
    control_sha256, request_sha256, control_label, control_name, control_tag, control_type, request_method, request_where, request_action_sha256, request_media,
    request_body_json, prefix_json, summary_json, verified_at, verified_by, verified_by_user_id, source_candidate_id)
    VALUES ('forged-1', ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, 'Next', 't_n1', 'button', 'submit', 'POST', ?, ?, 'multipart/form-data', ?, ?, '{}', '2026-10-15T00:00:00.000Z', 'Mallory Forger', '', 'no-such-candidate')`,
  [d.origin, d.path, d.version, d.identitySha256, d.components.pageSha, d.components.titleSha, d.components.structureSha, d.components.textSha, d.components.controlSha, d.components.requestSha,
    d.expected.where, d.expected.actionUrlSha, JSON.stringify(d.expected.body), JSON.stringify(PREFIX)]);
  assert.deepEqual(liveIds(), [pass1]);
  const listed = IP.listInfoPagePasses(db).find((p) => p.id === "forged-1");
  assert.equal(listed?.live, false);
  await runLearn(fx.newProject());
  assert.deepEqual((handed!.infoPagePasses as Array<{ id: string }>).map((p) => p.id), [pass1]);
  db.run("DELETE FROM portal_info_page_passes WHERE id = 'forged-1'");
});
await check("FORGED: a COPY of a real pass row under another id (pointing at the real candidate) is never handed to a run", () => {
  const forged = material((m) => { m.title = "Copied Page"; });
  const d = digestInfoPageIdentity(forged);
  db.run(`INSERT INTO portal_info_page_passes SELECT 'copied-1', origin, path, query_keys_json, identity_version, ?, page_sha256, title_sha256, structure_sha256, text_sha256,
    control_sha256, request_sha256, control_label, control_name, control_tag, control_type, request_method, request_where, request_action_sha256, request_media,
    request_body_json, prefix_json, summary_json, verified_at, verified_by, verified_by_user_id, source_candidate_id FROM portal_info_page_passes WHERE id = ?`, [d.identitySha256, pass1]);
  assert.deepEqual(liveIds(), [pass1]);
  db.run("DELETE FROM portal_info_page_passes WHERE id = 'copied-1'");
});
const moves: Array<[string, string, string]> = [
  ["another host", "origin", "https://permits.other.test"],
  ["another path (tenant)", "path", "/agency-b/permits/sfjsp"],
  ["another control", "control_name", "t_n9"],
  ["another request", "request_where", "https://permits.example.test/permits/file"],
  ["another step sequence", "prefix_json", JSON.stringify([...PREFIX.slice(0, 2), ["click", "permit type: Trade Permits", ""]])],
  ["another verifier", "verified_by", "Somebody Else"],
];
for (const [what, col, value] of moves) {
  await check(`MOVED RECORD: the pass row moved to ${what} is not authority until it is exactly what the person verified`, () => {
    const before = db.get<Record<string, unknown>>(`SELECT ${col} AS v FROM portal_info_page_passes WHERE id = ?`, [pass1])!.v;
    db.run(`UPDATE portal_info_page_passes SET ${col} = ? WHERE id = ?`, [value, pass1]);
    try { assert.deepEqual(liveIds(), []); } finally { db.run(`UPDATE portal_info_page_passes SET ${col} = ? WHERE id = ?`, [before, pass1]); }
    assert.deepEqual(liveIds(), [pass1]);
  });
}
await check("MOVED RECORD: a pass whose candidate no longer records the verification (status / pass id) is not authority", () => {
  db.run("UPDATE portal_info_page_candidates SET status = 'open' WHERE id = ?", [cid1]);
  try { assert.deepEqual(liveIds(), []); } finally { db.run("UPDATE portal_info_page_candidates SET status = 'verified' WHERE id = ?", [cid1]); }
  db.run("UPDATE portal_info_page_candidates SET pass_id = 'other' WHERE id = ?", [cid1]);
  try { assert.deepEqual(liveIds(), []); } finally { db.run("UPDATE portal_info_page_candidates SET pass_id = ? WHERE id = ?", [pass1, cid1]); }
  assert.deepEqual(liveIds(), [pass1]);
});
await check("FORGED: pass-shaped fields saved onto RECIPE STEPS through the real save are ignored (the run is handed the record, nothing else)", async () => {
  const forgedFields = { infoPagePass: { identitySha256: sha256Hex("x"), verifiedBy: "Mallory" }, verifiedInfoPage: { id: "forged", prefix: [] }, infoPagePasses: [{ id: "forged" }] };
  // Its own AHJ, so no later learn here meets a complete recipe.
  const r = fx.recipes.startPortalRecording(db, { scopeType: "ahj", state: "OR", ahj: "Forgedville", utility: "PGE", portalUrl: `${ORIGIN}/permits/sfjsp`, portalPlatform: "other", createdBy: "test" });
  fx.recipes.savePortalRecipeSteps(db, r.id, [{ ...(fx.fills(1)[0]), ...forgedFields } as never, { action: "click", selector: { text: "Next" }, note: "advance: Next", ...forgedFields } as never, fx.REVIEW, fx.FINAL], { status: "complete" });
  assert.deepEqual(liveIds(), [pass1]);
  await runLearn(fx.newProject());
  assert.deepEqual((handed!.infoPagePasses as Array<{ id: string }>).map((p) => p.id), [pass1]);
  assert.equal(db.query("SELECT id FROM portal_info_page_passes").length, 1);
});

await check("RULE 3: a re-capture with ANOTHER identity is a new candidate; the pass row stays byte-identical", async () => {
  const before = JSON.stringify(passRows());
  await runLearn(P1, capture(material((m) => { m.text += " New paragraph."; })));
  assert.equal(JSON.stringify(passRows()), before);
  assert.equal(cand(P1).filter((r) => r.status === "open").length, 1);
});
await check("RULE 3: a re-capture of the VERIFIED identity never touches the verified row", async () => {
  const verifiedBefore = JSON.stringify(cand(P1).filter((r) => r.status === "verified").map((r) => ({ ...r, screenshot_png: null })));
  await runLearn(P1, capture());
  assert.equal(JSON.stringify(cand(P1).filter((r) => r.status === "verified").map((r) => ({ ...r, screenshot_png: null }))), verifiedBefore);
});

// ── DISMISS ──────────────────────────────────────────────────────────────────────────────────────
await check("a dismissed page stays dismissed on a re-capture, and the run says who dismissed it", async () => {
  const P = fx.newProject();
  const c = capture(material((m) => { m.title = "Another Info Page"; }));
  await runLearn(P, c);
  IP.dismissInfoPageCandidate(db, P, String(cand(P)[0].id), { dismissedBy: "Dana Dismisser", userId: "" });
  const r = await runLearn(P, c);
  const rows = cand(P);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "dismissed");
  assert.equal(Number(rows[0].seen_count), 2);
  assert.match(String(r.message), /not an information page.*Dana Dismisser/);
  assert.equal(fx.audits("portal.info_page_candidate_dismissed").length, 1);
});

// ── WITHDRAW ─────────────────────────────────────────────────────────────────────────────────────
await check("a person's withdraw DELETES the row, audits its history (no verifier, no project), and the bot no longer receives it", () => {
  IP.withdrawInfoPagePass(db, pass1, { by: "Wren Withdrawer", userId: "", reason: "the page changed" });
  assert.equal(passRows().length, 0);
  assert.equal(IP.liveInfoPagePasses(db).length, 0);
  const a = fx.audits("portal.info_page_pass_withdrawn");
  assert.equal(a.length, 1);
  assert.equal(a[0].project_id, null);
  assert.equal(a[0].actor_name, "Wren Withdrawer");
  const d = JSON.parse(a[0].details);
  assert.equal(d.passId, pass1);
  assert.equal(d.reason, "the page changed");
  assert.equal(d.pass.origin, ORIGIN);
  assert.ok(!a[0].details.includes("Pat Verifier"), "the withdrawal row carries the verifier");
  assert.throws(() => IP.withdrawInfoPagePass(db, pass1, { by: "Wren Withdrawer", userId: "", reason: "again" }), /not found/);
});
let pass2 = "";
await check("after a withdrawal a re-capture of that page is a NEW open row (the verified one untouched), and a person can verify it again", async () => {
  await runLearn(P1, capture());
  const open = cand(P1).filter((r) => r.status === "open" && r.identity_sha256 === capture().identitySha256);
  assert.equal(open.length, 1);
  assert.equal(cand(P1).filter((r) => r.status === "verified").length, 1);
  pass2 = verifyFn(P1, String(open[0].id), capture().identitySha256).passId;
  assert.deepEqual(IP.liveInfoPagePasses(db).map((p) => p.id), [pass2]);
  const records = IP.listInfoPageCandidates(db, P1).filter((c) => c.status === "verified");
  assert.deepEqual(records.map((c) => c.passLive).sort(), [false, true]);
});
await check("the shared list carries places, names and dates only — no text, no hash of a value, no verifier, no project", () => {
  const l = IP.listInfoPagePasses(db);
  const s = JSON.stringify(l);
  for (const banned of ["Permit Tech", "Pat Verifier", "Wren Withdrawer", P1, capture().digest && (capture().digest as { components: { textSha: string } }).components.textSha, sha256Hex("")]) {
    assert.ok(!s.includes(String(banned)), `the shared list carries ${banned}`);
  }
  assert.equal(l[0].identityPrefix.length, 12);
  assert.deepEqual(l[0].request.fieldNames, ["t_n1"]);
});

// ── INCIDENTS (proposal §4) ──────────────────────────────────────────────────────────────────────
const verifiedPage = async (title: string): Promise<{ P: string; passId: string; c: InfoPageCandidateCapture }> => {
  const P = fx.newProject();
  const c = capture(material((m) => { m.title = title; }));
  await runLearn(P, c);
  const passId = verifyFn(P, String(cand(P)[0].id), c.identitySha256).passId;
  assert.ok(IP.liveInfoPagePasses(db).some((p) => p.id === passId));
  return { P, passId, c };
};
await check("INCIDENT BEFORE THE CLICK: the pass is DELETED and audited on the project; the page as it is now is the fresh candidate", async () => {
  const { P, passId } = await verifiedPage("Incident Before Page");
  const now = capture(material((m) => { m.title = "Incident Before Page"; m.text += " A new sentence."; }));
  const r = await runLearn(P, now, undefined, [{ passId, phase: "before", why: ["the page's text changed"], where: `${ORIGIN}/permits/sfjsp` }]);
  assert.equal(db.query("SELECT id FROM portal_info_page_passes WHERE id = ?", [passId]).length, 0);
  assert.ok(!IP.liveInfoPagePasses(db).some((p) => p.id === passId));
  const a = fx.audits("portal.info_page_pass_incident").filter((x) => JSON.parse(x.details).passId === passId);
  assert.equal(a.length, 1);
  assert.equal(a[0].project_id, P);
  const d = JSON.parse(a[0].details);
  assert.equal(d.phase, "before");
  assert.equal(d.withdrawn, true);
  assert.deepEqual(d.why, ["the page's text changed"]);
  assert.equal(d.pass.origin, ORIGIN);
  assert.ok(cand(P).some((x) => x.status === "open" && x.identity_sha256 === now.identitySha256), "the page as it is now was not recorded as a candidate");
  assert.match(String(r.message), /verified information page changed; that verification was withdrawn/);
});
await check("INCIDENT AFTER THE CLICK: the pass is DELETED and audited; the learn is 'failed' and NOTHING is recorded as filed", async () => {
  const { P, passId } = await verifiedPage("Incident After Page");
  const r = await runLearn(P, undefined, [{ passId, where: `${ORIGIN}/permits/sfjsp` }],
    [{ passId, phase: "after", why: ["the page after the click reads as filed (\"Confirmation number: PR-####-####\")"], where: `${ORIGIN}/permits/sfjsp` }]);
  assert.equal(db.query("SELECT id FROM portal_info_page_passes WHERE id = ?", [passId]).length, 0);
  const a = fx.audits("portal.info_page_pass_incident").filter((x) => JSON.parse(x.details).passId === passId);
  assert.equal(a.length, 1);
  assert.equal(JSON.parse(a[0].details).phase, "after");
  assert.equal(fx.audits("portal.info_page_passed").filter((x) => JSON.parse(x.details).passId === passId).length, 1, "the use itself is on record too");
  assert.equal(r.status, "failed");
  assert.match(String(r.message), /did not read as an unfiled application form; that verification was withdrawn/);
  assert.equal(db.query("SELECT id FROM submissions WHERE project_id = ? AND status IN ('submitted', 'submitted_unconfirmed', 'awaiting_human_submit', 'staged')", [P]).length, 0);
  assert.equal(db.query("SELECT id FROM portal_runs WHERE project_id = ? AND (confirmation_number <> '' OR status = 'submitted')", [P]).length, 0);
  assert.equal(db.query("SELECT id FROM permit_check_targets WHERE project_id = ? AND (application_number <> '' OR permit_number <> '')", [P]).length, 0);
});
await check("#279: an after-click incident keeps the page after's text on its audit row", async () => {
  const { P, passId } = await verifiedPage("Incident After Text Page");
  await runLearn(P, undefined, [{ passId, where: `${ORIGIN}/permits/sfjsp` }],
    [{ passId, phase: "after", why: ["the page after the click reads as filed"], where: `${ORIGIN}/permits/sfjsp`, afterText: "Request received. Confirmation number: PR-####-####" }]);
  const a = fx.audits("portal.info_page_pass_incident").filter((x) => JSON.parse(x.details).passId === passId);
  assert.equal(a.length, 1);
  assert.equal(JSON.parse(a[0].details).afterText, "Request received. Confirmation number: PR-####-####");
});
await check("#279 (option 1): a verified page that led to ANOTHER information page — the pass is KEPT, the evidence audited, and the second page recorded as a candidate", async () => {
  const { P, passId } = await verifiedPage("Chain First Page");
  const second = capture(material((m) => { m.title = "Before You Apply"; m.text = "Before You Apply Your account was set up successfully. Previous Next"; }));
  await runLearn(P, second, [{ passId, where: `${ORIGIN}/permits/sfjsp` }], undefined, [{ passId, where: `${ORIGIN}/permits/sfjsp`, afterText: "Before You Apply Your account was set up successfully. Previous Next" }]);
  assert.ok(IP.liveInfoPagePasses(db).some((p) => p.id === passId), "the first verification was withdrawn");
  assert.equal(fx.audits("portal.info_page_pass_incident").filter((x) => JSON.parse(x.details).passId === passId).length, 0);
  const ev = fx.audits("portal.info_page_next_information").filter((x) => JSON.parse(x.details).passId === passId);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].project_id, P);
  assert.equal(JSON.parse(ev[0].details).withdrawn, false);
  assert.match(JSON.parse(ev[0].details).afterText, /Before You Apply/);
  assert.ok(cand(P).some((x) => x.status === "open" && x.identity_sha256 === second.identitySha256), "the second page was not recorded for a person to verify");
});
// #279 — THE WAIT (Helm's review of #294). A receipt with only acknowledgement wording and a
// "Continue" reads as another information page, so a kept pass must not be usable again until a
// person has ruled on the page it led to.
// KILL CHECK: delete `if (waiting) return [waiting.reason];` in reserveInfoPagePassUse → W1 fails.
const SFJSP = `${ORIGIN}/permits/sfjsp`;
const chainTo = async (first: string, second: string, secondText: string) => {
  const { P, passId } = await verifiedPage(first);
  const next = capture(material((m) => { m.title = second; m.text = secondText; }));
  await runLearn(P, next, [{ passId, where: SFJSP }], undefined, [{ passId, where: SFJSP, afterText: secondText }]);
  const nextCid = String(cand(P).find((x) => x.identity_sha256 === next.identitySha256)?.id ?? "");
  assert.ok(nextCid, "the page it led to was not recorded as a candidate");
  return { P, passId, next, nextCid };
};
await check("#279 W1 WAIT: a pass whose page led to another information page is refused at every admission (another project too), shown on hold, and its card names the page with its acknowledgement wording", async () => {
  const { P, passId, nextCid } = await chainTo("Wait First Page", "Wait Second Page", "Wait Second Page Thank you! Your request was sent successfully. Continue");
  const Q = fx.newProject();
  assert.deepEqual(IP.reserveInfoPagePassUse(db, Q, "", "ahj", { passId, where: SFJSP }), [IP.INFO_PAGE_WAITING_REFUSAL]);
  assert.equal(fx.audits("portal.info_page_passed").filter((x) => JSON.parse(x.details).passId === passId && x.project_id === Q).length, 0, "a refused admission wrote a use");
  const listed = IP.listInfoPagePasses(db).find((x) => x.id === passId)!;
  assert.equal(listed.live, false);
  assert.match(String(listed.waiting), /led to another information page/);
  const card = IP.listInfoPageCandidates(db, P).find((x) => x.id === nextCid)!;
  assert.equal(card.ledFromVerified?.length, 1);
  assert.equal(card.ledFromVerified![0].passId, passId);
  assert.match(card.ledFromVerified![0].afterText, /Thank you!/);
  assert.ok(card.ledFromVerified![0].acknowledgement.includes("successfully") && card.ledFromVerified![0].acknowledgement.some((a) => /thank/.test(a)), JSON.stringify(card.ledFromVerified![0].acknowledgement));
});
await check("#279 W2 RELEASE: a named person verifying the page it led to ends the wait (audited), and the admission takes the pass again", async () => {
  const { P, passId, next, nextCid } = await chainTo("Release First Page", "Release Second Page", "Release Second Page Your account was set up successfully. Previous Next");
  const Q = fx.newProject();
  assert.deepEqual(IP.reserveInfoPagePassUse(db, Q, "", "ahj", { passId, where: SFJSP }), [IP.INFO_PAGE_WAITING_REFUSAL]);
  const second = verifyFn(P, nextCid, next.identitySha256).passId;
  const ruled = fx.audits("portal.info_page_next_information_ruled").filter((x) => JSON.parse(x.details).passId === passId);
  assert.equal(ruled.length, 1);
  assert.equal(JSON.parse(ruled[0].details).ruling, "released");
  assert.equal(JSON.parse(ruled[0].details).nextPassId, second);
  assert.equal(ruled[0].actor_name, "Pat Verifier");
  assert.equal(IP.infoPagePassWaiting(db, passId), null);
  assert.deepEqual(IP.reserveInfoPagePassUse(db, Q, "", "ahj", { passId, where: SFJSP }), []);
  assert.equal(IP.listInfoPagePasses(db).find((x) => x.id === passId)!.live, true);
});
await check("#279 W3 DECLINE: \"Not an information page\" on the page it led to withdraws the waiting pass as an AFTER-CLICK incident, with the may-have-filed warning", async () => {
  const { P, passId, nextCid } = await chainTo("Decline First Page", "Decline Second Page", "Decline Second Page We received your request. Thank you. Continue");
  IP.dismissInfoPageCandidate(db, P, nextCid, { dismissedBy: "Dana Dismisser", userId: "" });
  assert.equal(db.query("SELECT id FROM portal_info_page_passes WHERE id = ?", [passId]).length, 0, "the pass is still there");
  const inc = fx.audits("portal.info_page_pass_incident").filter((x) => JSON.parse(x.details).passId === passId);
  assert.equal(inc.length, 1);
  assert.equal(JSON.parse(inc[0].details).phase, "after");
  assert.equal(JSON.parse(inc[0].details).withdrawn, true);
  assert.match(JSON.parse(inc[0].details).why[0], /Dana Dismisser marked the page this verified page led to "not an information page"/);
  assert.ok(IP.listInfoPageFilingWarnings(db, P).some((w) => w.passId === passId), "no may-have-filed warning on the project that used it");
  const ruled = fx.audits("portal.info_page_next_information_ruled").filter((x) => JSON.parse(x.details).passId === passId);
  assert.equal(ruled.length, 1);
  assert.equal(JSON.parse(ruled[0].details).ruling, "declined");
});
await check("#279 W4 A PAGE ALREADY MARKED \"not an information page\" declines the wait at once (withdrawn as an incident)", async () => {
  const text = "Known Receipt Page Thanks for applying. Continue";
  const P0 = fx.newProject();
  const receipt = capture(material((m) => { m.title = "Known Receipt Page"; m.text = text; }));
  await runLearn(P0, receipt);
  IP.dismissInfoPageCandidate(db, P0, String(cand(P0)[0].id), { dismissedBy: "Dana Dismisser", userId: "" });
  const { P, passId } = await verifiedPage("Known Receipt First Page");
  // The same page reached from P: recordInfoPageCandidate answers with P's own row (a new open one or,
  // when P itself had dismissed it, that row). Dismiss it on P first, then run the chain.
  await runLearn(P, receipt);
  IP.dismissInfoPageCandidate(db, P, String(cand(P).find((x) => x.identity_sha256 === receipt.identitySha256)!.id), { dismissedBy: "Dana Dismisser", userId: "" });
  await runLearn(P, receipt, [{ passId, where: SFJSP }], undefined, [{ passId, where: SFJSP, afterText: text }]);
  assert.equal(db.query("SELECT id FROM portal_info_page_passes WHERE id = ?", [passId]).length, 0, "the pass is still there");
  assert.equal(fx.audits("portal.info_page_pass_incident").filter((x) => JSON.parse(x.details).passId === passId && JSON.parse(x.details).phase === "after").length, 1);
});
await check("#279 W5 SAME ATTEMPT: the page it led to is itself verified and its own pass was admitted right after: the ruling is on record, no wait", async () => {
  const first = await verifiedPage("Both Verified First Page");
  const second = await verifiedPage("Both Verified Second Page");
  const R = fx.newProject();
  await runLearn(R, undefined, [{ passId: first.passId, where: SFJSP }, { passId: second.passId, where: SFJSP }], undefined, [{ passId: first.passId, where: SFJSP, afterText: "Both Verified Second Page Previous Next" }]);
  assert.equal(IP.infoPagePassWaiting(db, first.passId), null);
  const ruled = fx.audits("portal.info_page_next_information_ruled").filter((x) => JSON.parse(x.details).passId === first.passId);
  assert.equal(ruled.length, 1);
  assert.equal(JSON.parse(ruled[0].details).nextPassId, second.passId);
  assert.deepEqual(IP.reserveInfoPagePassUse(db, fx.newProject(), "", "ahj", { passId: first.passId, where: SFJSP }), []);
});
await check("#279 W6 SAME ATTEMPT, no verified page after: a use admitted BEFORE it, or none after it, releases nothing", async () => {
  const first = await verifiedPage("Order First Page");
  const other = await verifiedPage("Order Other Page");
  const R = fx.newProject();
  await runLearn(R, undefined, [{ passId: other.passId, where: SFJSP }, { passId: first.passId, where: SFJSP }], undefined, [{ passId: first.passId, where: SFJSP, afterText: "Order Second Page Previous Next" }]);
  assert.ok(IP.infoPagePassWaiting(db, first.passId), "a use admitted before it released the wait");
});

await check("#279 W7 A WAIT NEVER LAPSES WITH ITS PROJECT: deleting the project whose run put a pass on hold withdraws that pass (audited with no project); a pass with no wait there is untouched", async () => {
  // KILL CHECK: delete the waitedHere loop in deleteProjectInfoPages → this check fails (the pass goes live again).
  const { passId: waitingPass } = await verifiedPage("Wait Deleted Verified Page");
  const R = fx.newProject();
  const nextPage = capture(material((m) => { m.title = "Wait Deleted Second Page"; m.text = "Wait Deleted Second Page Thank you. Continue"; }));
  await runLearn(R, nextPage, [{ passId: waitingPass, where: SFJSP }], undefined, [{ passId: waitingPass, where: SFJSP, afterText: "Wait Deleted Second Page Thank you. Continue" }]);
  const { passId: untouched } = await verifiedPage("Wait Deleted Untouched Page");
  assert.ok(IP.infoPagePassWaiting(db, waitingPass), "the pass was not on hold");
  fx.repo.deleteProject(db, R);
  assert.equal(db.query("SELECT id FROM portal_info_page_passes WHERE id = ?", [waitingPass]).length, 0, "the waiting pass outlived its project's wait");
  assert.ok(!IP.liveInfoPagePasses(db).some((p) => p.id === waitingPass));
  const a = fx.audits("portal.info_page_pass_withdrawn").filter((x) => JSON.parse(x.details).passId === waitingPass);
  assert.equal(a.length, 1);
  assert.equal(a[0].project_id, null);
  assert.match(JSON.parse(a[0].details).reason, /waited for a person's ruling/);
  assert.ok(IP.liveInfoPagePasses(db).some((p) => p.id === untouched), "a pass with no wait on that project was withdrawn");
});

// #279 x #294, B2 — A PERSON'S WAIT OR WITHDRAWAL HOLDS THE AUTOMATIC PASS FOR THE SAME PAGE. Through
// the real write paths: the learn's own reservation hook (carrying the page's switch key, as the
// backstop reads it at the admission), #294's next-information report, the card's dismiss, a run's
// after-click incident. Each case uses its own keys (the in-process off set is shared by the file).
const hexOf = (seed: string): string => sha256Hex(seed);
// (At a path of its own: W1's wait above came from a use that carried no switch key, so it holds its
// whole PLACE — /permits/sfjsp — by the legacy rule, asserted in the WAIT case.)
const autoRec = (key: string, exact: string, path = "/zz/b2-auto") => ({ passId: `auto:${key}`, identitySha256: key, exactSha256: exact, origin: ORIGIN, path, controlLabel: "Next", where: `${ORIGIN}${path}` });
/** A learn that RESERVES the person's pass through the real hook (with the page's switch key), then
 *  reports what the page after it read as. */
const reservedThen = (passId: string, switchKey: string, then: Record<string, unknown>) => async (input: LearnInput) => {
  const why = [...(await input.reserveInfoPagePass!({ passId, where: SFJSP, switchKey }))];
  assert.deepEqual(why, [], `the person's use was not reserved: ${why.join("; ")}`);
  return { ...stubLearn(), ...then };
};
await check("#279 B2 WAIT: while a person's pass waits, the automatic pass is refused (named) for its exact page AND for its switch key; another page is not; the release lifts it", async () => {
  // KILL CHECK: delete the `held` refusal in reserveInfoPageAutoPass → the two refusals below fail.
  const KEY = hexOf("b2-wait-switch-key");
  const { P, passId } = await verifiedPage("B2 Wait First Page");
  const exact = String(passRows().find((r) => r.id === passId)!.identity_sha256);
  const nextText = "B2 Wait Second Page Your request is pending review. Continue";
  const next = capture(material((m) => { m.title = "B2 Wait Second Page"; m.text = nextText; }));
  scripted = [reservedThen(passId, KEY, { infoPageCandidate: next, infoPageNextInfo: [{ passId, where: SFJSP, afterText: nextText }] })];
  await runLearn(fx.newProject());
  assert.ok(IP.infoPagePassWaiting(db, passId), "the person's pass is not waiting");
  assert.equal(fx.audits("portal.info_page_passed").filter((x) => JSON.parse(x.details).passId === passId && JSON.parse(x.details).switchKey === KEY).length, 1, "the use row does not carry the page's switch key");
  // The exact page (same identity), seen under another switch key, and the same switch key with
  // another exact identity (a rotating token): both refused, by name, nothing recorded.
  const before = fx.audits("portal.info_page_auto_passed").length;
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, autoRec(hexOf("b2-wait-other-key"), exact)), [IP.INFO_PAGE_AUTO_PERSON_WAITING_REFUSAL]);
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, autoRec(KEY, hexOf("b2-wait-rotated-exact"))), [IP.INFO_PAGE_AUTO_PERSON_WAITING_REFUSAL]);
  assert.equal(fx.audits("portal.info_page_auto_passed").length, before, "a refused automatic pass was recorded");
  // The precheck's list carries both keys (the run's automatic option).
  const held = IP.infoPageAutoPassHeldKeys(db)!;
  assert.ok(held.includes(KEY) && held.includes(exact), JSON.stringify(held));
  // …and the next learn is HANDED them (its automatic option's switchedOff list, the backstop's precheck).
  // KILL CHECK: hand infoPageAutoPassSwitchedOff in autoLearn's infoPageAutoFor again → this fails.
  await runLearn(fx.newProject());
  const handedOff = ((handed as { infoPageAuto?: { switchedOff?: string[] } } | null)?.infoPageAuto?.switchedOff) ?? [];
  assert.ok(handedOff.includes(KEY) && handedOff.includes(exact), `handed: ${JSON.stringify(handedOff)}`);
  // Another page entirely: not held.
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, autoRec(hexOf("b2-wait-unrelated-key"), hexOf("b2-wait-unrelated-exact"))), []);
  // LEGACY: W1's pass still waits, and its use carried no switch key — its whole place is held.
  assert.ok(IP.infoPagePassWaiting(db, String(fx.audits("portal.info_page_next_information").map((x) => JSON.parse(x.details).passId)[0])), "W1's wait is gone (this case's setup changed)");
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, autoRec(hexOf("b2-wait-legacy-key"), hexOf("b2-wait-legacy-exact"), "/permits/sfjsp")), [IP.INFO_PAGE_AUTO_PERSON_WAITING_REFUSAL]);
  // A named person verifies the page it led to (the release): the automatic pass is no longer held.
  void P;
  const R = String(db.get<{ project_id: string }>("SELECT project_id FROM portal_info_page_candidates WHERE identity_sha256 = ? AND status = 'open'", [next.identitySha256])!.project_id);
  verifyFn(R, String(cand(R).find((x) => x.identity_sha256 === next.identitySha256)!.id), next.identitySha256);
  assert.equal(IP.infoPagePassWaiting(db, passId), null);
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, autoRec(KEY, hexOf("b2-wait-rotated-exact"))), []);
});
await check("#279 B2 DECLINE: \"Not an information page\" on the page a person's pass led to also switches the AUTOMATIC pass off for that page (exact identity and switch key; generic reason; listed with its place; a named person re-enables)", async () => {
  // KILL CHECK: delete the B2 switch-off in recordInfoPagePassIncidents → this check fails.
  const KEY = hexOf("b2-decline-switch-key");
  const { passId } = await verifiedPage("B2 Decline First Page");
  const exact = String(passRows().find((r) => r.id === passId)!.identity_sha256);
  const nextText = "B2 Decline Second Page We will contact you within 5 business days. Continue";
  const next = capture(material((m) => { m.title = "B2 Decline Second Page"; m.text = nextText; }));
  const R = fx.newProject();
  scripted = [reservedThen(passId, KEY, { infoPageCandidate: next, infoPageNextInfo: [{ passId, where: SFJSP, afterText: nextText }] })];
  await runLearn(R);
  const nextCid = String(cand(R).find((x) => x.identity_sha256 === next.identitySha256)!.id);
  IP.dismissInfoPageCandidate(db, R, nextCid, { dismissedBy: "Dana Dismisser", userId: "" });
  assert.equal(db.query("SELECT id FROM portal_info_page_passes WHERE id = ?", [passId]).length, 0, "the person's pass was not withdrawn");
  const off = IP.infoPageAutoPassSwitchedOff(db)!;
  assert.ok(off.includes(KEY) && off.includes(exact), JSON.stringify(off));
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, autoRec(KEY, hexOf("b2-decline-rotated"))), ["automatic passing is switched off for this page until a named person re-enables it"]);
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, autoRec(hexOf("b2-decline-other-key"), exact)), ["automatic passing is switched off for this page until a named person re-enables it"]);
  const rows = fx.audits("portal.info_page_auto_pass_off").filter((x) => [KEY, exact].includes(JSON.parse(x.details).identitySha256));
  assert.equal(rows.length, 2);
  assert.ok(rows.every((x) => x.project_id === null && JSON.parse(x.details).reason === IP.INFO_PAGE_AUTO_OFF_PERSON_WITHDRAWN && !x.details.includes("Dana") && !x.details.includes("Decline Second Page")), JSON.stringify(rows.map((x) => x.details)));
  const listed = IP.listInfoPageAutoPasses(db).find((x) => x.id === `auto:${KEY}`)!;
  assert.equal(listed.status, "off");
  assert.equal(listed.origin, ORIGIN);
  IP.reenableInfoPageAutoPass(db, KEY, { by: "Rhea Reenabler", userId: "" });
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, autoRec(KEY, hexOf("b2-decline-rotated"))), []);
});
await check("#279 B2 INCIDENT: an after-click incident on a person's pass also switches the automatic pass off for that page; a before-click incident does not", async () => {
  // KILL CHECK: delete the B2 switch-off in recordInfoPagePassIncidents → this check fails.
  const KEY = hexOf("b2-incident-switch-key");
  const { passId } = await verifiedPage("B2 Incident First Page");
  const exact = String(passRows().find((r) => r.id === passId)!.identity_sha256);
  scripted = [reservedThen(passId, KEY, { stopReason: "info_page_incident", infoPageIncidents: [{ passId, phase: "after", why: ["the page after the click reads as the review / terminal page"], where: SFJSP }] })];
  await runLearn(fx.newProject());
  assert.equal(db.query("SELECT id FROM portal_info_page_passes WHERE id = ?", [passId]).length, 0, "the person's pass was not withdrawn");
  const off = IP.infoPageAutoPassSwitchedOff(db)!;
  assert.ok(off.includes(KEY) && off.includes(exact), JSON.stringify(off));
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, autoRec(KEY, hexOf("b2-incident-rotated"))), ["automatic passing is switched off for this page until a named person re-enables it"]);
  // Control: a BEFORE-click incident (the page drifted; nothing was sent) switches nothing off.
  const b = await verifiedPage("B2 Before Incident Page");
  const exactB = String(passRows().find((r) => r.id === b.passId)!.identity_sha256);
  await runLearn(b.P, undefined, undefined, [{ passId: b.passId, phase: "before", why: ["the page's text changed"], where: SFJSP }]);
  assert.ok(!IP.infoPageAutoPassSwitchedOff(db)!.includes(exactB), "a before-click incident switched the automatic pass off");
});
await check("#279 N4 (c): an AUTOMATIC id reported as leading to another information page is not trusted — it is an incident that switches that page off, and no wait is written", () => {
  // KILL CHECK: delete the isInfoPageAutoPassId branch in recordInfoPageNextInformation → this check fails.
  const K = hexOf("n4c-auto-next-info");
  const P = fx.newProject();
  IP.recordInfoPageNextInformation(db, P, "run-n4c", [{ passId: `auto:${K}`, where: SFJSP, afterText: "Second page. Continue" }]);
  assert.ok(IP.infoPageAutoPassSwitchedOff(db)!.includes(K), "the automatic pass was not switched off");
  assert.equal(fx.audits("portal.info_page_auto_pass_off").filter((x) => JSON.parse(x.details).identitySha256 === K).length, 1, "no off row on the ledger");
  assert.equal(fx.audits("portal.info_page_next_information").filter((x) => JSON.parse(x.details).passId === `auto:${K}`).length, 0, "a wait was written for an automatic id");
  const inc = fx.audits("portal.info_page_pass_incident").filter((x) => JSON.parse(x.details).passId === `auto:${K}`);
  assert.equal(inc.length, 1);
  assert.equal(JSON.parse(inc[0].details).automatic, true);
});

// #279 B2, review round 2 — A WAITING PASS REMOVED (a person's withdraw, or a project's deletion) and an
// after-incident on a pass ALREADY GONE: the automatic pass's hold becomes an off switch ON THE LEDGER.
// Asserted on the ledger rows only — infoPageAutoPassSwitchedOff also merges this process's in-memory set.
const offRows = (keys: string[]) => fx.audits("portal.info_page_auto_pass_off").filter((x) => keys.includes(JSON.parse(x.details).identitySha256));
/** A person's pass used with switch key KEY on a project whose run led to another information page: it waits. */
const waitingPass = async (title: string, KEY: string) => {
  const { P, passId } = await verifiedPage(title);
  const exact = String(passRows().find((r) => r.id === passId)!.identity_sha256);
  const nextText = `${title} Second Page Please read the steps below. Continue`;
  const next = capture(material((m) => { m.title = `${title} Second Page`; m.text = nextText; }));
  const R = fx.newProject();
  scripted = [reservedThen(passId, KEY, { infoPageCandidate: next, infoPageNextInfo: [{ passId, where: SFJSP, afterText: nextText }] })];
  await runLearn(R);
  assert.ok(IP.infoPagePassWaiting(db, passId), "the person's pass is not waiting");
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, autoRec(KEY, hexOf(`${title} rotated`))), [IP.INFO_PAGE_AUTO_PERSON_WAITING_REFUSAL], "the wait does not hold the automatic pass (setup)");
  return { P, R, passId, exact };
};
const assertHeldOff = (KEY: string, exact: string, title: string, mustNotCarry: string[]) => {
  const rows = offRows([KEY, exact]);
  assert.equal(rows.length, 2, `off rows on the ledger: ${JSON.stringify(rows.map((x) => x.details))}`);
  assert.ok(rows.every((x) => x.project_id === null && JSON.parse(x.details).reason === IP.INFO_PAGE_AUTO_OFF_PERSON_WAIT_REMOVED && JSON.parse(x.details).origin === ORIGIN
    && mustNotCarry.every((t) => !x.details.includes(t))), JSON.stringify(rows.map((x) => x.details)));
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, autoRec(KEY, hexOf(`${title} rotated`))), ["automatic passing is switched off for this page until a named person re-enables it"]);
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, autoRec(hexOf(`${title} other key`), exact)), ["automatic passing is switched off for this page until a named person re-enables it"]);
  const listed = IP.listInfoPageAutoPasses(db).find((x) => x.id === `auto:${KEY}`)!;
  assert.equal(listed.status, "off");
  assert.equal(listed.origin, ORIGIN);
  IP.reenableInfoPageAutoPass(db, KEY, { by: "Rhea Reenabler", userId: "" });
  IP.reenableInfoPageAutoPass(db, exact, { by: "Rhea Reenabler", userId: "" });
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, autoRec(KEY, hexOf(`${title} rotated`))), []);
};
await check("#279 B2 r2 WITHDRAW: a person withdrawing a WAITING pass switches the automatic pass off for its page on the ledger (exact identity + switch key, generic reason, listed, re-enabled by a named person); withdrawing a pass that does not wait switches nothing off", async () => {
  // KILL CHECK: drop the holdAutoPassForRemovedWaitingPass call in withdrawInfoPagePass → this check fails.
  const KEY = hexOf("b2r2-withdraw-switch-key");
  const { passId, exact } = await waitingPass("B2r2 Withdraw Page", KEY);
  IP.withdrawInfoPagePass(db, passId, { by: "Wren Withdrawer", userId: "", reason: "zz private reason text" });
  assertHeldOff(KEY, exact, "B2r2 Withdraw Page", ["zz private reason text", "Second Page"]);
  // MUST-EXCLUDE: a pass used under a switch key but NOT waiting, withdrawn — no off row.
  const KEY2 = hexOf("b2r2-withdraw-not-waiting-key");
  const nw = await verifiedPage("B2r2 Not Waiting Page");
  const exact2 = String(passRows().find((r) => r.id === nw.passId)!.identity_sha256);
  scripted = [reservedThen(nw.passId, KEY2, {})];
  await runLearn(fx.newProject());
  assert.equal(IP.infoPagePassWaiting(db, nw.passId), null);
  IP.withdrawInfoPagePass(db, nw.passId, { by: "Wren Withdrawer", userId: "", reason: "the page changed" });
  assert.equal(offRows([KEY2, exact2]).length, 0, "withdrawing a pass that did not wait switched the automatic pass off");
});
await check("#279 B2 r2 DELETE: deleting the project a WAITING pass's wait was recorded on, or the project it was verified on, switches the automatic pass off for its page on the ledger", async () => {
  // KILL CHECK: drop the holdAutoPassForRemovedWaitingPass calls in deleteProjectInfoPages → this check fails.
  const KEY = hexOf("b2r2-delete-waited-key");
  const a = await waitingPass("B2r2 Delete Waited Page", KEY);
  fx.repo.deleteProject(db, a.R);
  assert.equal(db.query("SELECT id FROM portal_info_page_passes WHERE id = ?", [a.passId]).length, 0, "the waiting pass outlived its project");
  assertHeldOff(KEY, a.exact, "B2r2 Delete Waited Page", ["Second Page"]);
  // The pass's OWN project (where it was verified) deleted while its wait sits on another project.
  const KEYV = hexOf("b2r2-delete-verified-key");
  const b = await waitingPass("B2r2 Delete Verified Page", KEYV);
  fx.repo.deleteProject(db, b.P);
  assert.equal(db.query("SELECT id FROM portal_info_page_passes WHERE id = ?", [b.passId]).length, 0, "the pass outlived the project it was verified on");
  assertHeldOff(KEYV, b.exact, "B2r2 Delete Verified Page", ["Second Page"]);
});
await check("#279 B2 r2 GONE: an AFTER-click incident on a person's pass whose row is already gone switches the automatic pass off ON THE LEDGER by the switch keys its uses carried; a before-click one does not", async () => {
  // KILL CHECK: drop the else-branch switch-off in recordInfoPagePassIncidents → this check fails
  // (the page is off only in this process: no ledger row, lost at a restart).
  const KEY = hexOf("b2r2-gone-switch-key");
  const { passId } = await verifiedPage("B2r2 Gone Page");
  scripted = [reservedThen(passId, KEY, {})];
  await runLearn(fx.newProject());
  IP.withdrawInfoPagePass(db, passId, { by: "Wren Withdrawer", userId: "", reason: "the page changed" });
  assert.equal(offRows([KEY]).length, 0, "setup: a pass that did not wait was switched off at its withdraw");
  await runLearn(fx.newProject(), undefined, undefined, [{ passId, phase: "after", why: ["the page after the click shows a confirmation number"], where: SFJSP }]);
  const rows = offRows([KEY]);
  assert.equal(rows.length, 1, "no off row on the ledger for the gone pass's switch key");
  assert.equal(rows[0].project_id, null);
  assert.equal(JSON.parse(rows[0].details).reason, IP.INFO_PAGE_AUTO_OFF_PERSON_WITHDRAWN);
  assert.equal(JSON.parse(rows[0].details).origin, ORIGIN);
  assert.equal(JSON.parse(rows[0].details).path, "/permits/sfjsp");
  // Control: a BEFORE-click incident on a gone pass writes nothing.
  const KEYB = hexOf("b2r2-gone-before-key");
  const b = await verifiedPage("B2r2 Gone Before Page");
  scripted = [reservedThen(b.passId, KEYB, {})];
  await runLearn(fx.newProject());
  IP.withdrawInfoPagePass(db, b.passId, { by: "Wren Withdrawer", userId: "", reason: "the page changed" });
  await runLearn(fx.newProject(), undefined, undefined, [{ passId: b.passId, phase: "before", why: ["the page's text changed"], where: SFJSP }]);
  assert.equal(offRows([KEYB]).length, 0, "a before-click incident on a gone pass switched the automatic pass off");
});
await check("an incident on a pass that is already gone is audited all the same (withdrawn: false)", async () => {
  const P = fx.newProject();
  await runLearn(P, undefined, undefined, [{ passId: "gone-pass", phase: "before", why: ["x"], where: `${ORIGIN}/permits/sfjsp` }]);
  const a = fx.audits("portal.info_page_pass_incident").filter((x) => JSON.parse(x.details).passId === "gone-pass");
  assert.equal(a.length, 1);
  assert.equal(JSON.parse(a[0].details).withdrawn, false);
});

// ── DELETE PROJECT ───────────────────────────────────────────────────────────────────────────────
await check("deleting the project a page was verified on deletes its candidates and withdraws that pass (audited with no project)", async () => {
  const { P, passId } = await verifiedPage("Deleted Project Page");
  fx.repo.deleteProject(db, P);
  assert.equal(db.query("SELECT id FROM portal_info_page_candidates WHERE project_id = ?", [P]).length, 0);
  assert.equal(db.query("SELECT id FROM portal_info_page_passes WHERE id = ?", [passId]).length, 0);
  const a = fx.audits("portal.info_page_pass_withdrawn").filter((x) => JSON.parse(x.details).passId === passId);
  assert.equal(a.length, 1);
  assert.equal(a[0].project_id, null);
  assert.match(JSON.parse(a[0].details).reason, /project it was verified on was deleted/);
  assert.ok(IP.liveInfoPagePasses(db).some((p) => p.id === pass2), "another project's pass was touched");
});

// ── PRIOR PROGRESS ───────────────────────────────────────────────────────────────────────────────
await check("prior progress (#682: only a filing): a portal run on the same side that recorded a number or was submitted refuses; the other side does not; a staged draft awaiting a person's submit does not", () => {
  const P = fx.newProject();
  const url = `${ORIGIN}/permits/sfjsp`;
  db.run("INSERT INTO portal_runs (id, project_id, run_type, status, started_at, permit_type, confirmation_number) VALUES (?, ?, 'stage', 'failed', '2026-10-15', 'nem', 'NEM-1234')", [`r1-${P}`, P]);
  assert.equal(IP.infoPagePriorProgress(db, P, url, "ahj"), false);
  assert.equal(IP.infoPagePriorProgress(db, P, url, "utility"), true);
  db.run("INSERT INTO portal_runs (id, project_id, run_type, status, started_at, permit_type) VALUES (?, ?, 'stage', 'awaiting_human_submit', '2026-10-15', 'permit')", [`r2-${P}`, P]);
  assert.equal(IP.infoPagePriorProgress(db, P, url, "ahj"), false, "#682: a staged draft is not a filing");
  db.run("INSERT INTO portal_runs (id, project_id, run_type, status, started_at, permit_type) VALUES (?, ?, 'stage', 'submitted', '2026-10-15', 'permit')", [`r3-${P}`, P]);
  assert.equal(IP.infoPagePriorProgress(db, P, url, "ahj"), true, "a submitted run is a filing");
});
await check("prior progress (round 2, P5): a tracking number of this project refuses WHATEVER its portal URL — another host, a blank one or this one; unknown refuses", () => {
  const url = `${ORIGIN}/permits/sfjsp?interviewID=Home`;
  for (const [what, portalUrl] of [["another host", "https://other.example.test/x"], ["a BLANK portal URL (P5)", ""], ["this host", `${ORIGIN}/records/1`]] as const) {
    const P = fx.newProject();
    assert.equal(IP.infoPagePriorProgress(db, P, url, "ahj"), false, `${what}: fresh`);
    db.run("INSERT INTO permit_check_targets (id, project_id, portal_url, application_number, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", [`t-${P}`, P, portalUrl, "26-104455-RS", "2026-10-15", "2026-10-15"]);
    assert.equal(IP.infoPagePriorProgress(db, P, url, "ahj"), true, what);
    assert.equal(IP.infoPagePriorProgress(db, P, url, "utility"), true, `${what}: the table has no side, so both`);
    assert.ok(!JSON.stringify(IP.infoPagePriorProgressReasons(db, P, "ahj", [url])).includes("104455"), "the number is masked in the reasons");
  }
  assert.equal(IP.infoPagePriorProgress(db, fx.newProject(), "not a url", "ahj"), true);
});
await check("#365: a tracked number of the OTHER side is skipped only on POSITIVE evidence it was filed elsewhere — a NEM number when the utility's own records name only its interconnection platform (PowerClerk, or no URL kept), a permit number on an interconnection platform; a carve-out or unknown utility, contradictory/default rows, this-host rows and no portal still count; asked again at the admission on the real page", async () => {
  const { getProjectDetail } = await import("../src/repository");
  const { ensureCheckTarget } = await import("../src/submittalTracks");
  const permitUrl = "https://aca-oregon.accela.com/oregon/Default.aspx";
  const nemUrl = "https://pacificorpnetmetering.powerclerk.com/MvcAccount/Login"; // a utility interconnection platform
  const nemTarget = (P: string, portalUrl: string, number = "APP-900417") => ensureCheckTarget(db, getProjectDetail(db, P).project, {
    targetType: "nem", permitType: "nem", applicationNumber: number, portalName: "Utility NEM portal", portalUrl,
  });
  const kbUtilityRow = (id: string, utility: string, url: string, verified: boolean) => {
    const at = new Date().toISOString();
    db.run(
      `INSERT INTO permit_utility_knowledge (id, profile_key, state, ahj, utility, portal_url, confidence, first_seen_at, last_learned_at, updated_at, verified_at, verified_by)
       VALUES (?, ?, 'OR', '', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, `or||${utility.toLowerCase()}|${id}`, utility, url, verified ? "verified" : "seeded", at, at, at, verified ? at : null, verified ? "synthetic.reviewer@example.com" : ""]);
  };
  // The fixture's utility (PGE): its own records name only its PowerClerk tenant.
  kbUtilityRow("kb-365-pge", "PGE", "https://pgenm.powerclerk.com/MvcAccount/Login", false);

  // The NEM application of a platform-only utility: not progress on the permit side, on ANY permit
  // host (the learn's entry URL or the page it reaches) — and still progress on the utility side.
  const N = fx.newProject();
  nemTarget(N, nemUrl);
  assert.deepEqual(IP.infoPagePriorProgressReasons(db, N, "ahj", [permitUrl]).hard, [], "the NEM filing is NOT progress on the permit side");
  assert.equal(IP.infoPagePriorProgress(db, N, permitUrl, "ahj"), false);
  assert.equal(IP.infoPagePriorProgress(db, N, "https://www.examplecity.gov/permits/apply-online", "ahj"), false, "…on whichever permit host the learn enters by");
  assert.equal(IP.infoPagePriorProgress(db, N, nemUrl, "utility"), true, "…and must stay progress on the utility side");
  // THE LIVE SHAPE: the confirmation was captured with no URL kept (captureConfirmation writes blanks).
  const Nb = fx.newProject();
  nemTarget(Nb, "");
  assert.equal(IP.infoPagePriorProgress(db, Nb, permitUrl, "ahj"), false, "a platform-only utility's NEM number with no URL kept is not progress on a permit portal");
  assert.equal(IP.infoPagePriorProgress(db, Nb, nemUrl, "utility"), true);
  // A permit number: progress on the permit side; on the utility side only on an interconnection platform.
  const B = fx.newProject();
  ensureCheckTarget(db, getProjectDetail(db, B).project, {
    targetType: "permit", permitType: "building", applicationNumber: "26-104455-RS", portalName: "Oregon ePermitting", portalUrl: permitUrl,
  });
  assert.equal(IP.infoPagePriorProgress(db, B, permitUrl, "ahj"), true, "a permit number is progress on the permit side");
  assert.equal(IP.infoPagePriorProgress(db, B, nemUrl, "utility"), false, "…and not on an interconnection platform, where permits are never filed");
  assert.equal(IP.infoPagePriorProgress(db, B, "https://www.examplecity.gov/utilities/interconnection", "utility"), true, "…but it counts on any other utility-side portal (a carve-out city portal)");
  // The legacy split shape (target_type on the column default, permit_type 'nem') reads as the utility's.
  const L = fx.newProject();
  db.run("INSERT INTO permit_check_targets (id, project_id, portal_url, application_number, target_type, permit_type, created_at, updated_at) VALUES (?, ?, '', 'APP-1', 'permit', 'nem', '2026-10-15', '2026-10-15')", [`tl-${L}`, L]);
  assert.equal(IP.infoPagePriorProgress(db, L, permitUrl, "ahj"), false);
  assert.equal(IP.infoPagePriorProgress(db, L, nemUrl, "utility"), true);
  // Contradictory columns ('nem' + a permit discipline, which a body field can write): both sides.
  const X = fx.newProject();
  db.run("INSERT INTO permit_check_targets (id, project_id, portal_url, application_number, target_type, permit_type, created_at, updated_at) VALUES (?, ?, '', 'BLD-1', 'nem', 'building', '2026-10-15', '2026-10-15')", [`tx-${X}`, X]);
  assert.equal(IP.infoPagePriorProgress(db, X, permitUrl, "ahj"), true, "contradictory row: counts on the permit side");
  assert.equal(IP.infoPagePriorProgress(db, X, nemUrl, "utility"), true, "…and on the utility side");
  // A NEM number recorded on THIS very host counts (www-insensitive), whatever the utility's records say.
  const H = fx.newProject();
  nemTarget(H, "https://www.aca-oregon.accela.com/oregon/status");
  assert.equal(IP.infoPagePriorProgress(db, H, permitUrl, "ahj"), true, "a NEM number recorded on this very host is progress here");
  // RULE 5'S CARVE-OUT: a utility whose own records name a city's permit portal — verified OR only
  // seeded (the operator may have filed it there by hand) — has its NEM number counted on the permit
  // side, on every host (the learn may enter by a city landing page on another host).
  const MUNI = "Example Muni Power";
  kbUtilityRow("kb-365-muni", MUNI, "https://aca-prod.accela.com/EXAMPLEOR/Default.aspx", true);
  const M = fx.newProject({ utility: MUNI });
  nemTarget(M, "");
  assert.equal(IP.infoPagePriorProgress(db, M, "https://aca-prod.accela.com/EXAMPLEOR/Default.aspx", "ahj"), true, "verified carve-out: counts on the portal it names");
  assert.equal(IP.infoPagePriorProgress(db, M, "https://www.examplemuni-city.gov/permits/apply-online", "ahj"), true, "…and on a landing host the learn enters by");
  const SEEDED = "Example Seeded Muni";
  kbUtilityRow("kb-365-seeded", SEEDED, "https://aca-prod.accela.com/SEEDEDOR/Default.aspx", false);
  const S = fx.newProject({ utility: SEEDED });
  nemTarget(S, "");
  assert.equal(IP.infoPagePriorProgress(db, S, permitUrl, "ahj"), true, "seeded carve-out: a hand-filed NEM in the city's portal still counts");
  const BOTH = "Example Platform And City Power";
  kbUtilityRow("kb-365-both-a", BOTH, "https://bothpower.powerclerk.com/MvcAccount/Login", false);
  kbUtilityRow("kb-365-both-b", BOTH, "https://permits.bothcity.gov/apply", false);
  const PB = fx.newProject({ utility: BOTH });
  nemTarget(PB, "");
  assert.equal(IP.infoPagePriorProgress(db, PB, permitUrl, "ahj"), true, "a utility naming its platform AND another portal: counts");
  // A synthetic platform-only utility (the same name on its rows): positive evidence, skipped.
  const PLAT = "Example Platform Power";
  kbUtilityRow("kb-365-plat", PLAT, "https://exampleplatform.powerclerk.com/MvcAccount/Login", false);
  const PP = fx.newProject({ utility: PLAT });
  nemTarget(PP, "");
  assert.equal(IP.infoPagePriorProgress(db, PP, permitUrl, "ahj"), false, "a utility whose own rows name only its platform: its NEM number is not progress on a permit portal");
  // A row that matches only by the fuzzy entity score adds caution (its city portal counts the
  // number) but never vouches for a platform.
  const { sameEntity } = await import("../src/portalRecipes");
  const FUZ = "Example Fuzzy Power";
  kbUtilityRow("kb-365-fuz-a", FUZ, "https://examplefuzzy.powerclerk.com/MvcAccount/Login", false);
  kbUtilityRow("kb-365-fuz-b", `${FUZ} Cooperative`, "https://permits.fuzzycity.gov/apply", false);
  assert.ok(sameEntity("OR", FUZ, "OR", `${FUZ} Cooperative`), "precondition: the fuzzy entity score matches the two spellings");
  const PF = fx.newProject({ utility: FUZ });
  nemTarget(PF, "");
  assert.equal(IP.infoPagePriorProgress(db, PF, permitUrl, "ahj"), true, "a fuzzily matched row naming a city portal adds caution: counts");
  const FUZP = "Example Fuzzy Platform Power";
  kbUtilityRow("kb-365-fuzp-b", `${FUZP} Cooperative`, "https://examplefuzzyp.powerclerk.com/MvcAccount/Login", false);
  const PFP = fx.newProject({ utility: FUZP });
  nemTarget(PFP, "");
  assert.equal(IP.infoPagePriorProgress(db, PFP, permitUrl, "ahj"), true, "a platform named only by a fuzzily matched row never vouches: counts");
  // A utility with no records at all: no evidence where it files, so the number counts.
  const U = fx.newProject({ utility: "Example Unknown Power" });
  nemTarget(U, "");
  assert.equal(IP.infoPagePriorProgress(db, U, permitUrl, "ahj"), true, "an unknown utility never hides the number");
  // No portal given at all: every number counts.
  assert.ok(IP.infoPagePriorProgressReasons(db, N, "ahj", []).hard.length > 0, "no portal: the number counts");
  assert.ok(IP.infoPagePriorProgressReasons(db, N, "ahj", ["not a url", ""]).hard.length > 0, "unreadable portals: the number counts");
  // THE CARD reads every portal it knows (each verified page held/passed here, each learn's own portal
  // URL): with a permit number on the utility side, one non-platform portal among them counts it.
  const K = fx.newProject();
  ensureCheckTarget(db, getProjectDetail(db, K).project, { targetType: "permit", permitType: "electrical", applicationNumber: "26-104466-EL", portalName: "Oregon ePermitting", portalUrl: permitUrl });
  IP.recordInfoPageHeldVerified(db, K, "utility", "run-k", [{ passId: "pass-k", where: nemUrl }]);
  IP.recordInfoPageLearnStart(db, K, "utility", 1, nemUrl);
  assert.deepEqual(IP.listInfoPageProjectState(db, K)[0].hard, [], "every portal it knows is an interconnection platform: no hard reason on the card");
  IP.recordInfoPageLearnStart(db, K, "utility", 1, "https://www.examplecity.gov/utilities/interconnection");
  assert.ok(IP.listInfoPageProjectState(db, K)[0].hard.length > 0, "a learn's own portal that is not a platform: the card counts the number too");
});
await check("#365, HELM'S REVIEW OF #369: a city's own Salesforce tenant is never a platform (both sides); the utility filing lookup and a utility's portal on a host in question count; the project's own NEM row URL counts; KB portal_url read raw; free-text permit types, default-columns rows, a city URL in portal_name, a utility recipe on a city portal, stateless and out-of-state rows all count", async () => {
  const { getProjectDetail, createPermitCheckTarget } = await import("../src/repository");
  const { ensureCheckTarget } = await import("../src/submittalTracks");
  const { saveUtilityFilingLookup } = await import("../src/utilityFilingLookup");
  const { isUtilityPlatformUrl } = await import("../src/portalChannel");
  const permitUrl = "https://aca-oregon.accela.com/oregon/Default.aspx";
  const nemUrl = "https://pacificorpnetmetering.powerclerk.com/MvcAccount/Login";
  const at = new Date().toISOString();
  const kbRow = (id: string, utility: string, url: string, name = "", state = "OR", verified = false) => db.run(
    `INSERT INTO permit_utility_knowledge (id, profile_key, state, ahj, utility, portal_url, portal_name, confidence, first_seen_at, last_learned_at, updated_at, verified_at, verified_by)
     VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, `${state.toLowerCase()}||${utility.toLowerCase()}|${id}`, state, utility, url, name, verified ? "verified" : "seeded", at, at, at, verified ? at : null, verified ? "synthetic.reviewer@example.com" : ""]);
  const nemTarget = (P: string, portalUrl: string) => ensureCheckTarget(db, getProjectDetail(db, P).project, {
    targetType: "nem", permitType: "nem", applicationNumber: "APP-900418", portalName: "Utility NEM portal", portalUrl,
  });
  const cityForce = "https://cedarvale.my.site.com/s/permits";
  assert.equal(isUtilityPlatformUrl(cityForce), true, "precondition: the launch predicate reads a city's unknown Salesforce tenant as a utility's");

  // BLOCKER 1, utility side: a permit number with the NEM learn on the city's own Salesforce site.
  const S1 = fx.newProject();
  ensureCheckTarget(db, getProjectDetail(db, S1).project, { targetType: "permit", permitType: "building", applicationNumber: "BLD-2026-501", portalName: "City permits", portalUrl: "" });
  assert.equal(IP.infoPagePriorProgress(db, S1, cityForce, "utility"), true, "a permit number counts on a city's Salesforce tenant (never a platform)");
  assert.equal(IP.infoPagePriorProgress(db, S1, nemUrl, "utility"), false, "…and is still skipped on a real interconnection platform");
  // BLOCKER 1, permit side: a carve-out muni whose verified row names the city's Salesforce site.
  const SFM = "Example Salesforce Muni";
  kbRow("kb-369-sfm-a", SFM, "https://sfmuni.powerclerk.com/MvcAccount/Login");
  kbRow("kb-369-sfm-b", SFM, "https://cedarvale.my.site.com/s/apply", "", "OR", true);
  const S2 = fx.newProject({ utility: SFM });
  nemTarget(S2, "");
  assert.equal(IP.infoPagePriorProgress(db, S2, cityForce, "ahj"), true, "a utility naming the city's Salesforce site: its NEM number counts there");
  assert.equal(IP.infoPagePriorProgress(db, S2, permitUrl, "ahj"), true, "…and on any permit host (its own records name a non-platform portal)");

  // BLOCKER 2: the utility filing lookup names a city host; a seeded PowerClerk KB row beside it.
  const LK = "Example Lookup Power";
  kbRow("kb-369-lk", LK, "https://lookuppower.powerclerk.com/MvcAccount/Login");
  const cited = <T,>(value: T, quote = "Apply through the city portal.") => ({ value, sourceUrl: "https://lookuppower.example.test/interconnection", quote, origin: "lookup" as const });
  saveUtilityFilingLookup(db, { state: "OR", utility: LK, filing: cited({ name: "City permit portal", url: "https://permits.lookupcity.gov/apply" }), program: cited("net_metering" as const), lookedUpAt: at });
  const L1 = fx.newProject({ utility: LK });
  nemTarget(L1, "");
  assert.equal(IP.infoPagePriorProgress(db, L1, permitUrl, "ahj"), true, "a lookup naming a city portal makes the NEM number count");
  assert.equal(IP.infoPagePriorProgress(db, L1, "https://permits.lookupcity.gov/apply", "ahj"), true, "…and on the very host the lookup names");
  const LP = "Example Lookup Platform Power";
  kbRow("kb-369-lp", LP, "https://lookupplatform.powerclerk.com/MvcAccount/Login");
  // The round-2 fixture as it was (the 10-18 re-check, a nit: it was edited in place in round 4): the lookup
  // names the utility's own platform, but its quote ("Apply through the city portal.") names a city's
  // portal — words that count the number on their own since round 4.
  saveUtilityFilingLookup(db, { state: "OR", utility: LP, filing: cited({ name: "PowerClerk", url: "https://lookupplatform.powerclerk.com/MvcAccount/Login" }), program: cited("net_metering" as const), lookedUpAt: at });
  const L2 = fx.newProject({ utility: LP });
  nemTarget(L2, "");
  assert.equal(IP.infoPagePriorProgress(db, L2, permitUrl, "ahj"), true, "a lookup naming the platform, quoting the city's portal: counts");
  // …and the quote that states its own platform, as its own case: skipped.
  const LS = "Example Stated Platform Power";
  kbRow("kb-369-ls", LS, "https://statedplatform.powerclerk.com/MvcAccount/Login");
  saveUtilityFilingLookup(db, { state: "OR", utility: LS, filing: cited({ name: "PowerClerk", url: "https://statedplatform.powerclerk.com/MvcAccount/Login" }, "Apply through PowerClerk."), program: cited("net_metering" as const), lookedUpAt: at });
  const L3 = fx.newProject({ utility: LS });
  nemTarget(L3, "");
  assert.equal(IP.infoPagePriorProgress(db, L3, permitUrl, "ahj"), false, "a lookup naming the utility's own platform agrees: skipped");

  // A portal the utility names ON a portal in question (any kind, any match strength): counts.
  const HQ = "Example Here Power";
  kbRow("kb-369-hq-a", HQ, "https://herepower.powerclerk.com/MvcAccount/Login");
  kbRow("kb-369-hq-b", HQ, "https://aca-oregon.accela.com/oregon/HerePower");
  const H1 = fx.newProject({ utility: HQ });
  nemTarget(H1, "");
  assert.equal(IP.infoPagePriorProgress(db, H1, permitUrl, "ahj"), true, "a utility naming a portal on the host in question: counts");

  // S3: the project's own NEM row kept a city status URL on a sibling host — its own evidence.
  const O1 = fx.newProject();
  nemTarget(O1, "https://status.examplecity.gov/interconnection/123");
  assert.equal(IP.infoPagePriorProgress(db, O1, permitUrl, "ahj"), true, "the project's own NEM row URL off any platform: counts");
  const O2 = fx.newProject();
  nemTarget(O2, nemUrl);
  assert.equal(IP.infoPagePriorProgress(db, O2, permitUrl, "ahj"), false, "…while a NEM row kept on the platform is still skipped");

  // S4: a verified carve-out row on a TLD portalUrlsInText does not know (.online).
  const ON = "Example Online Muni";
  kbRow("kb-369-on-a", ON, "https://onlinemuni.powerclerk.com/MvcAccount/Login");
  kbRow("kb-369-on-b", ON, "https://permits.examplemuni.online/apply", "", "OR", true);
  const N1 = fx.newProject({ utility: ON });
  nemTarget(N1, "");
  assert.equal(IP.infoPagePriorProgress(db, N1, permitUrl, "ahj"), true, "a carve-out row on a .online host is read: counts");

  // S5: a free-text permit_type a body field stored ('interconnection') cannot say its side.
  const F1 = fx.newProject();
  createPermitCheckTarget(db, F1, { targetType: "permit", permitType: "interconnection", applicationNumber: "INT-2026-7", portalName: "Utility portal" });
  assert.equal(IP.infoPagePriorProgress(db, F1, nemUrl, "utility"), true, "a free-text permit type counts on the utility side");
  // S7a: the dashboard's add-target form writes the defaults shape (only a number).
  const D1 = fx.newProject();
  createPermitCheckTarget(db, D1, { applicationNumber: "26-104477-RS", portalName: "City permits" });
  assert.equal(IP.infoPagePriorProgress(db, D1, nemUrl, "utility"), true, "a default-columns row counts on the utility side");
  assert.equal(IP.infoPagePriorProgress(db, D1, permitUrl, "ahj"), true, "…and on the permit side");
  // S7b: a city URL only in a KB row's portal_name, beside a PowerClerk portal_url.
  const PN = "Example Name Power";
  kbRow("kb-369-pn", PN, "https://namepower.powerclerk.com/MvcAccount/Login", "Online application; municipal customers apply at https://permits.namecity.gov/apply");
  const P1n = fx.newProject({ utility: PN });
  nemTarget(P1n, "");
  assert.equal(IP.infoPagePriorProgress(db, P1n, permitUrl, "ahj"), true, "a city URL in portal_name counts");
  // S7c: a utility recipe on a city portal beside a PowerClerk-only KB row.
  const RC = "Example Recipe Power";
  kbRow("kb-369-rc", RC, "https://recipepower.powerclerk.com/MvcAccount/Login");
  db.run("INSERT INTO portal_recipes (id, scope_type, profile_key, state, ahj, utility, portal_url, status, version, steps_json, created_at, updated_at) VALUES (?, 'utility', ?, 'OR', '', ?, 'https://permits.recipecity.gov/interconnection', 'complete', 1, '[]', ?, ?)",
    ["rc-369", `or||${RC.toLowerCase()}`, RC, at, at]);
  const R1 = fx.newProject({ utility: RC });
  nemTarget(R1, "");
  assert.equal(IP.infoPagePriorProgress(db, R1, permitUrl, "ahj"), true, "a utility recipe on a city portal counts");
  // Optional: a row with no state, or another state's row, never vouches for the platform.
  const NS = "Example Stateless Power";
  kbRow("kb-369-ns", NS, "https://statelesspower.powerclerk.com/MvcAccount/Login", "", "");
  const T1 = fx.newProject({ utility: NS });
  nemTarget(T1, "");
  assert.equal(IP.infoPagePriorProgress(db, T1, permitUrl, "ahj"), true, "a stateless row never vouches");
  const XS = "Example Elsewhere Power";
  kbRow("kb-369-xs", XS, "https://elsewherepower.powerclerk.com/MvcAccount/Login", "", "WA");
  const T2 = fx.newProject({ utility: XS });
  nemTarget(T2, "");
  assert.equal(IP.infoPagePriorProgress(db, T2, permitUrl, "ahj"), true, "another state's row never vouches");
});

// ── PRIOR PROGRESS, ROUND 2: through the real autoLearnPortal (the learner stubbed) ──────────────
const sfjsp = `${ORIGIN}/permits/sfjsp`;
const handedOf = (i: LearnInput | null | undefined) => ({ passes: Array.isArray(i?.infoPagePasses) ? i!.infoPagePasses!.length : -1, priorProgress: i?.infoPagePriorProgress });
const passedResult = (o: Record<string, unknown> = {}) => ({
  ok: false, portalName: "stub", steps: [{ action: "goto", value: `${ORIGIN}/permits/sfjsp?interviewID=Home` }, { action: "fill", note: "Site Address", value: "{{street}}" }],
  reviewScreen: { fields: [], bodyTextSnippet: "" }, finalSubmitRecorded: false, pageCount: 4, pauseReason: null,
  message: "Auto-learn could not finish the wizard.", stopReason: "no_progress", ...o,
});
await check("THE DISCRIMINATOR FLOW (positive control): capture → a person verifies → the SAME project's next learn is handed the pass and priorProgress FALSE (a clean hold is not progress)", async () => {
  const { P, passId } = await verifiedPage("Discriminator Flow Page");
  assert.equal(fx.audits("portal.info_page_learn_started").filter((a) => a.project_id === P).length, 1, "the capture learn's start is on record");
  assert.equal(fx.audits("portal.info_page_learn_clean").filter((a) => a.project_id === P).length, 1, "…and it ended clean (held, untouched)");
  await runLearn(P);
  assert.deepEqual(handedOf(handed as LearnInput), { passes: IP.liveInfoPagePasses(db).length, priorProgress: false });
  assert.ok((handed as LearnInput).infoPagePasses!.some((e) => e.id === passId));
});
await check("B1a / P1 / 'twice' (#682): a learn PASSED the verified page, filled fields and failed mid-wizard → the next learn of that project is handed priorProgress FALSE (nothing was filed: an unfinished run never locks the job out)", async () => {
  const { P, passId } = await verifiedPage("B1a Page");
  scripted = [(input) => { input.onInfoPagePassed?.({ passId, where: sfjsp }); return passedResult({ infoPagePassed: [{ passId, where: sfjsp }] }); }];
  await runLearn(P);
  assert.equal(handedOf(handedAll[0]).priorProgress, false, "the first use was admitted");
  assert.equal(fx.audits("portal.info_page_passed").filter((a) => a.project_id === P).length, 1, "the use is on record ONCE (the callback; settle wrote no duplicate)");
  assert.equal(JSON.parse(fx.audits("portal.info_page_passed").filter((a) => a.project_id === P)[0].details).scope, "ahj");
  await runLearn(P);
  assert.equal(handedOf(handed as LearnInput).priorProgress, false, "the SAME project's next learn passes again (#682)");
  assert.ok((handed as LearnInput).infoPagePasses!.some((e) => e.id === passId), "…and is handed the verified page");
  assert.deepEqual(IP.infoPagePriorProgressReasons(db, P, "ahj", [sfjsp]), { hard: [], learn: [] });
  assert.equal(IP.infoPagePriorProgress(db, P, sfjsp, "utility"), false, "the other side is untouched");
});
await check("B1b / P2 (#682): a learn PASSED the page and REACHED REVIEW (the real outcome path), nothing filed → the next learn is handed priorProgress FALSE", async () => {
  const { P, passId } = await verifiedPage("B1b Page");
  scripted = [(input) => { input.onInfoPagePassed?.({ passId, where: sfjsp }); return passedResult({
    ok: true, reachedReview: true, filledSomething: true, stopReason: undefined, message: "Human review required. Auto-learn reached the review screen after 4 page(s).",
    steps: [{ action: "goto", value: `${ORIGIN}/permits/sfjsp?interviewID=Home` }, { action: "fill", note: "Site Address", value: "{{street}}", selector: { css: "#addr" } }, { action: "stopForReview", note: "review" }],
    reviewScreen: { fields: [{ label: "Site Address", value: "1 Test St" }], bodyTextSnippet: "Review your application" }, infoPagePassed: [{ passId, where: sfjsp }] }); }];
  await runLearn(P);
  const outcomes = db.query<{ action: string }>("SELECT action FROM audit_logs WHERE project_id = ? AND action LIKE 'portal.auto_learn%'", [P]).map((r) => r.action);
  await runLearn(P);
  assert.equal(handedOf(handed as LearnInput).priorProgress, false, JSON.stringify(outcomes));
});
await check("#682: a learn that never passed a page and did NOT end clean (it entered data, then failed) does not lock the next learn out", async () => {
  const { P } = await verifiedPage("Unclean Page");
  scripted = [() => passedResult()];
  await runLearn(P);
  assert.equal(handedOf(handedAll[0]).priorProgress, false);
  await runLearn(P);
  assert.equal(handedOf(handed as LearnInput).priorProgress, false);
});
await check("P3 / B2 — THE HEADED RETRY IS ASKED AFRESH: attempt 1 passed the page (reported through the callback) and hit a bot wall → attempt 2 is handed NO pass and priorProgress TRUE, and attempt 1's use is on record", async () => {
  const { P, passId } = await verifiedPage("B2 Page");
  const wall = "403 Forbidden. Attention Required — checking your browser.";
  scripted = [
    (input) => { input.onInfoPagePassed?.({ passId, where: sfjsp }); return passedResult({ message: wall, pageCount: 1, infoPagePassed: [{ passId, where: sfjsp }] }); },
    () => passedResult({ message: "headed: still nothing", pageCount: 0 }),
  ];
  await runLearn(P);
  assert.equal(handedAll.length, 2, "the bot wall triggered the headed retry");
  assert.deepEqual(handedOf(handedAll[0]), { passes: IP.liveInfoPagePasses(db).length, priorProgress: false });
  assert.deepEqual(handedOf(handedAll[1]), { passes: 0, priorProgress: true });
  assert.equal(fx.audits("portal.info_page_passed").filter((a) => a.project_id === P && JSON.parse(a.details).passId === passId).length, 1, "attempt 1's use is on record");
  assert.equal(fx.audits("portal.info_page_learn_started").filter((a) => a.project_id === P).length, 3, "capture + both attempts started on record");
});
await check("P3 / B2 — the same when attempt 1's use reaches the backend only in its RESULT (no callback): attempt 2 is still refused, and the use is recorded once", async () => {
  const { P, passId } = await verifiedPage("B2 Result Page");
  scripted = [
    () => passedResult({ message: "403 Forbidden — access denied", pageCount: 1, infoPagePassed: [{ passId, where: sfjsp }] }),
    () => passedResult({ message: "headed: still nothing", pageCount: 0 }),
  ];
  await runLearn(P);
  assert.equal(handedAll.length, 2);
  assert.deepEqual(handedOf(handedAll[1]), { passes: 0, priorProgress: true });
  assert.equal(fx.audits("portal.info_page_passed").filter((a) => a.project_id === P && JSON.parse(a.details).passId === passId).length, 1);
});
await check("P3 (#682) — a bot-blocked attempt 1 that passed NOTHING leaves attempt 2 free to pass (only a filing, or an admission in THIS learn, refuses)", async () => {
  const { P } = await verifiedPage("B2 Nothing Page");
  scripted = [() => passedResult({ message: "403 Forbidden — access denied", pageCount: 0, steps: [] }), () => passedResult({ message: "headed: still nothing", pageCount: 0 })];
  await runLearn(P);
  assert.equal(handedAll.length, 2);
  assert.equal(handedOf(handedAll[0]).priorProgress, false);
  assert.equal(handedOf(handedAll[1]).priorProgress, false);
  assert.ok(handedOf(handedAll[1]).passes > 0, "the pass is still handed");
});
await check("a learn that THROWS after the pass was used: the use is on record, the pass is WITHDRAWN as an after-click incident (the page after it was never judged)", async () => {
  const { P, passId } = await verifiedPage("Throw Page");
  scripted = [(input) => { input.onInfoPagePassed?.({ passId, where: sfjsp }); throw new Error("browser crashed"); }];
  await assert.rejects(() => runLearn(P), /Portal learn failed/);
  assert.equal(fx.audits("portal.info_page_passed").filter((a) => a.project_id === P && JSON.parse(a.details).passId === passId).length, 1);
  assert.ok(!IP.liveInfoPagePasses(db).some((p) => p.id === passId), "withdrawn");
  const inc = fx.audits("portal.info_page_pass_incident").filter((a) => JSON.parse(a.details).passId === passId);
  assert.equal(inc.length, 1);
  assert.equal(JSON.parse(inc[0].details).phase, "after");
  assert.equal(IP.infoPagePriorProgress(db, P, sfjsp, "ahj"), false, "#682: the withdrawal holds the page for everyone; the project itself filed nothing");
});
await check("P4 (#682): a stage run INTERRUPTED (recoverInterruptedPortalRuns) filed nothing on record, so it no longer locks the job out", async () => {
  const { recoverInterruptedPortalRuns } = await import("../src/repository");
  const P = fx.newProject();
  db.run("INSERT INTO portal_runs (id, project_id, run_type, status, started_at, permit_type, runner) VALUES (?, ?, 'prepare_submit', 'running', '2026-10-15', 'structural', 'gone-runner')", [`ri-${P}`, P]);
  assert.equal(IP.infoPagePriorProgress(db, P, sfjsp, "ahj"), false, "a RUNNING row is this stage's own: not progress");
  recoverInterruptedPortalRuns(db, { projectId: P, isAlive: () => false });
  assert.equal(String(db.get<{ status: string }>("SELECT status FROM portal_runs WHERE id = ?", [`ri-${P}`])!.status), "interrupted");
  assert.equal(IP.infoPagePriorProgress(db, P, sfjsp, "ahj"), false);
  assert.equal(IP.infoPagePriorProgress(db, P, sfjsp, "utility"), false);
});
await check("#682 IN FLIGHT: a staging run left 'running' by a DEAD process does not lock a learn out (the learn door recovers it, the admission reserves); a LIVE one of the same project refuses; the staging's OWN self-seed learn (its run id) reserves beside its own live row", async () => {
  const os = await import("node:os");
  const live = `${os.hostname()}|${process.ppid}|live`; // the parent process: alive
  const dead = `${os.hostname()}|999999|dead`;         // no such process
  const runRow = (id: string, P: string, runner: string) => db.run("INSERT INTO portal_runs (id, project_id, run_type, status, started_at, permit_type, runner) VALUES (?, ?, 'prepare_submit', 'running', ?, 'structural', ?)", [id, P, new Date().toISOString(), runner]);
  const reserving = (passId: string, out: { why?: ReadonlyArray<string> }) => { scripted = [async (input) => { out.why = await input.reserveInfoPagePass!({ passId, where: sfjsp }); return passedResult(); }]; };
  const { P, passId } = await verifiedPage("In Flight Page");
  runRow(`dead-${P}`, P, dead);
  const a: { why?: ReadonlyArray<string> } = {};
  reserving(passId, a);
  await runLearn(P);
  assert.deepEqual(a.why, [], `a dead staging run must not refuse: ${JSON.stringify(a.why)}`);
  assert.equal(String(db.get<{ status: string }>("SELECT status FROM portal_runs WHERE id = ?", [`dead-${P}`])!.status), "interrupted", "the learn door recovered it");
  runRow(`live-${P}`, P, live);
  const b: { why?: ReadonlyArray<string> } = {};
  reserving(passId, b);
  await runLearn(P);
  assert.deepEqual(b.why, [IP.INFO_PAGE_CONCURRENT_RUN_REFUSAL], JSON.stringify(b.why));
  const c: { why?: ReadonlyArray<string> } = {};
  reserving(passId, c);
  handed = null; handedAll = [];
  await autoLearn.autoLearnPortal(db, P, { scope: "ahj", portalUrl: `${ORIGIN}/permits/sfjsp?interviewID=Home`, createdBy: "auto-seed (staging)", permitType: "structural", runId: `live-${P}` });
  assert.deepEqual(c.why, [], `the staging's own self-seed learn reserves: ${JSON.stringify(c.why)}`);
  db.run("UPDATE portal_runs SET status = 'failed' WHERE id = ?", [`live-${P}`]);
});
await check("P6 (#682): a submission and a portal run PAUSED FOR A PERSON, a failed stage and a status not known here do not lock the job out; a SUBMITTED submission on the side does", async () => {
  const P = fx.newProject();
  db.run("INSERT INTO portal_runs (id, project_id, run_type, status, started_at, permit_type) VALUES (?, ?, 'prepare_submit', 'failed', '2026-10-15', 'structural')", [`rf-${P}`, P]);
  db.run("INSERT INTO submissions (id, project_id, submission_type, permit_type, status, created_at) VALUES (?, ?, 'portal', 'structural', 'failed', '2026-10-15')", [`sf-${P}`, P]);
  assert.equal(IP.infoPagePriorProgress(db, P, sfjsp, "ahj"), false, "a failed stage is not progress (the capture's stage fails)");
  db.run("INSERT INTO submissions (id, project_id, submission_type, permit_type, status, created_at) VALUES (?, ?, 'portal', 'structural', 'paused_for_human', '2026-10-15')", [`sp-${P}`, P]);
  assert.equal(IP.infoPagePriorProgress(db, P, sfjsp, "ahj"), false, "submission paused_for_human");
  const Q = fx.newProject();
  db.run("INSERT INTO portal_runs (id, project_id, run_type, status, started_at, permit_type) VALUES (?, ?, 'prepare_submit', 'paused_for_human', '2026-10-15', 'structural')", [`rp-${Q}`, Q]);
  assert.equal(IP.infoPagePriorProgress(db, Q, sfjsp, "ahj"), false, "portal run paused_for_human");
  const R = fx.newProject();
  db.run("INSERT INTO portal_runs (id, project_id, run_type, status, started_at, permit_type) VALUES (?, ?, 'prepare_submit', 'some_future_status', '2026-10-15', 'structural')", [`ru-${R}`, R]);
  assert.equal(IP.infoPagePriorProgress(db, R, sfjsp, "ahj"), false, "a status not known here is not a filing");
  db.run("INSERT INTO submissions (id, project_id, submission_type, permit_type, status, created_at, submitted_at) VALUES (?, ?, 'portal', 'structural', 'submitted', '2026-10-15', '2026-10-15')", [`ss-${R}`, R]);
  assert.equal(IP.infoPagePriorProgress(db, R, sfjsp, "ahj"), true, "a submitted submission is a filing");
  assert.equal(IP.infoPagePriorProgress(db, R, sfjsp, "utility"), false, "on its own side only");
});
await check("#682: an interrupted staging JOB of this project filed nothing on record and no longer locks either side out", async () => {
  const P = fx.newProject();
  db.run("INSERT INTO job_queue (id, job_type, payload, status, project_id, created_at, error) VALUES (?, 'prepare_submission', '{}', 'failed', ?, '2026-10-15', ?)",
    [`jq-${P}`, P, "portal run was interrupted — not auto-rerun (staging is not idempotent portal-side); a human must check the portal and re-stage"]);
  assert.equal(IP.infoPagePriorProgress(db, P, sfjsp, "ahj"), false);
  assert.equal(IP.infoPagePriorProgress(db, P, sfjsp, "utility"), false);
});

// ── ALLOW ONCE MORE (round 2) ─────────────────────────────────────────────────────────────────────
await check("ALLOW ONCE MORE (#682: inert): after a use the card shows it, but nothing stands in the way (canAllow false, the allowance is refused, nothing written); the next learns pass again with no allowance", async () => {
  const { P, passId } = await verifiedPage("Allow Page");
  const use = () => { scripted = [(input) => { input.onInfoPagePassed?.({ passId, where: sfjsp }); return passedResult({ infoPagePassed: [{ passId, where: sfjsp }] }); }]; };
  use();
  await runLearn(P);
  const st = IP.listInfoPageProjectState(db, P);
  assert.equal(st.length, 1);
  assert.equal(st[0].scope, "ahj");
  assert.equal(st[0].passed.length, 1);
  assert.equal(st[0].canAllow, false, JSON.stringify(st[0]));
  assert.deepEqual([st[0].hard, st[0].learn], [[], []], JSON.stringify(st[0]));
  expect409(() => IP.allowInfoPagePassOnceMore(db, P, "ahj", { by: "Pat Allower", userId: "" }), /Nothing stands in the way/);
  use();
  await runLearn(P);
  assert.equal(handedOf(handedAll[0]).priorProgress, false, "the next learn passes");
  await runLearn(P);
  assert.equal(handedOf(handed as LearnInput).priorProgress, false, "…and the one after");
  assert.equal(fx.audits("portal.info_page_pass_allowed_again").filter((x) => x.project_id === P).length, 0);
});
await check("ALLOW ONCE MORE is refused (409, nothing written) with a HARD reason (a filed track), with nothing to allow, or a bad side (400)", async () => {
  const { P, passId } = await verifiedPage("Allow Hard Page");
  scripted = [(input) => { input.onInfoPagePassed?.({ passId, where: sfjsp }); return passedResult({ infoPagePassed: [{ passId, where: sfjsp }] }); }];
  await runLearn(P);
  db.run("INSERT INTO submissions (id, project_id, submission_type, permit_type, status, created_at, submitted_at) VALUES (?, ?, 'portal', 'structural', 'submitted', '2026-10-15', '2026-10-15')", [`sh-${P}`, P]);
  assert.equal(IP.listInfoPageProjectState(db, P)[0].canAllow, false);
  expect409(() => IP.allowInfoPagePassOnceMore(db, P, "ahj", { by: "Pat Allower", userId: "" }), /cannot be allowed again here/);
  expect409(() => IP.allowInfoPagePassOnceMore(db, fx.newProject(), "ahj", { by: "Pat Allower", userId: "" }), /No verified information page was passed or held/);
  assert.throws(() => IP.allowInfoPagePassOnceMore(db, P, "nem", { by: "Pat Allower", userId: "" }), (e: { status?: number }) => e.status === 400);
  assert.equal(fx.audits("portal.info_page_pass_allowed_again").filter((x) => x.project_id === P).length, 0);
});
await check("HELD AT A VERIFIED PAGE because the track is FILED (#682): the learn is handed priorProgress TRUE, reports the hold, the backend records it, and the card offers no allowance", async () => {
  const { P, passId } = await verifiedPage("Held Verified Page");
  db.run("INSERT INTO submissions (id, project_id, submission_type, permit_type, status, created_at, submitted_at) VALUES (?, ?, 'portal', 'structural', 'submitted', '2026-10-15', '2026-10-15')", [`hv-${P}`, P]);
  scripted = [() => passedResult({ stopReason: "backstop_abort", message: "HELD AT A VERIFIED INFORMATION PAGE: …", infoPageHeldVerified: [{ passId, where: sfjsp, why: ["this project's track on this portal is already filed"] }] })];
  const r = await runLearn(P);
  assert.equal(handedOf(handed as LearnInput).priorProgress, true);
  assert.match(String(r.message), /already filed/);
  const st = IP.listInfoPageProjectState(db, P);
  assert.equal(st.length, 1);
  assert.equal(st[0].held.length, 1);
  assert.equal(st[0].passed.length, 0);
  assert.equal(st[0].canAllow, false);
  assert.ok(st[0].hard.some((h) => /already filed/.test(h)), JSON.stringify(st[0].hard));
});
await check("#365 + #366 + #682, THE LIVE PORTLAND SHAPE end to end: NEM filed first on its platform + an earlier unfinished learn → the card is recorded → verified → the next learn is handed the verified page and may pass it, and so may the one after (no allowance needed: the permit track is not filed)", async () => {
  const { getProjectDetail } = await import("../src/repository");
  const { ensureCheckTarget } = await import("../src/submittalTracks");
  const P = fx.newProject();
  ensureCheckTarget(db, getProjectDetail(db, P).project, {
    targetType: "nem", permitType: "nem", applicationNumber: "APP-900417",
    portalName: "Pacific Power NEM portal (PowerClerk)", portalUrl: "https://pacificorpnetmetering.powerclerk.com/MvcAccount/Login",
  });
  scripted = [() => passedResult()];
  await runLearn(P); // an earlier learn that filled a field and failed
  assert.deepEqual(IP.infoPagePriorProgressReasons(db, P, "ahj", [sfjsp]), { hard: [], learn: [] }, "the NEM filing on its platform and the earlier learn are no reason on the permit side");
  assert.equal(IP.infoPagePriorProgress(db, P, sfjsp, "utility"), true, "…while the NEM side itself is filed");
  const c = capture(material((m) => { m.title = "Live Portland Shape Page"; }));
  await runLearn(P, c);
  assert.equal(handedOf(handed as LearnInput).priorProgress, false, "the capture learn is not held by the history");
  const open = cand(P).filter((r) => r.status === "open" && r.identity_sha256 === c.identitySha256);
  assert.equal(open.length, 1, "the card was recorded");
  const passId = verifyFn(P, String(open[0].id), c.identitySha256).passId;
  scripted = [(input) => { input.onInfoPagePassed?.({ passId, where: sfjsp }); return passedResult({ infoPagePassed: [{ passId, where: sfjsp }] }); }];
  await runLearn(P);
  assert.equal(handedOf(handedAll[0]).priorProgress, false, "the next learn may pass");
  assert.ok((handedAll[0] as LearnInput).infoPagePasses!.some((e) => e.id === passId), "…and is handed the verified page");
  await runLearn(P);
  assert.equal(handedOf(handed as LearnInput).priorProgress, false, "…and so may the one after");
});
await check("#365, ASKED AGAIN AT THE ADMISSION: the use is judged on the page the verified request leaves from — a carve-out utility's NEM number refuses the reservation there; a platform-only utility's does not", async () => {
  const { getProjectDetail } = await import("../src/repository");
  const { ensureCheckTarget } = await import("../src/submittalTracks");
  const { P, passId } = await verifiedPage("Admission Recheck Page");
  // The same project's utility switched to a carve-out utility (its records name a city portal).
  const MUNI2 = "Example Admission Muni";
  const at = new Date().toISOString();
  db.run(
    `INSERT INTO permit_utility_knowledge (id, profile_key, state, ahj, utility, portal_url, confidence, first_seen_at, last_learned_at, updated_at, verified_at, verified_by)
     VALUES ('kb-365-adm', ?, 'OR', '', ?, 'https://permits.admissioncity.gov/apply', 'seeded', ?, ?, ?, NULL, '')`,
    [`or||${MUNI2.toLowerCase()}|kb-365-adm`, MUNI2, at, at, at]);
  db.run("UPDATE projects SET utility = ? WHERE id = ?", [MUNI2, P]);
  ensureCheckTarget(db, getProjectDetail(db, P).project, { targetType: "nem", permitType: "nem", applicationNumber: "IC-2026-88", portalName: "City portal", portalUrl: "" });
  const refused = IP.reserveInfoPagePassUse(db, P, "", "ahj", { passId, where: sfjsp });
  assert.ok(refused.some((r) => /tracked by number/.test(r)), JSON.stringify(refused));
  assert.equal(fx.audits("portal.info_page_passed").filter((a) => a.project_id === P).length, 0, "nothing was reserved");
  // Back to the fixture's platform-only utility: the same NEM number no longer refuses the use.
  db.run("UPDATE projects SET utility = 'PGE' WHERE id = ?", [P]);
  assert.deepEqual(IP.reserveInfoPagePassUse(db, P, "", "ahj", { passId, where: sfjsp }), [], "a platform-only utility's NEM number does not refuse the use");
});
await check("#366: a card captured on a project with history WARNS the person verifying it (it may be that project's resumed application); a clean capture does not; a later history capture stamps an open card", () => {
  const P = fx.newProject();
  const c = capture(material((m) => { m.title = "History Stamp Page"; }), { capturedWithHistory: true });
  IP.recordInfoPageCandidate(db, P, "run-h", c);
  const card = IP.listInfoPageCandidates(db, P).find((x) => x.identitySha256 === c.identitySha256);
  assert.ok(card && card.warnings.includes(IP.INFO_PAGE_HISTORY_CAPTURE_WARNING), JSON.stringify(card?.warnings));
  const Q = fx.newProject();
  const c2 = capture(material((m) => { m.title = "Clean Stamp Page"; }));
  IP.recordInfoPageCandidate(db, Q, "run-c", c2);
  const clean = () => IP.listInfoPageCandidates(db, Q).find((x) => x.identitySha256 === c2.identitySha256);
  assert.ok(clean() && !clean()!.warnings.includes(IP.INFO_PAGE_HISTORY_CAPTURE_WARNING), "a clean capture carries no history warning");
  IP.recordInfoPageCandidate(db, Q, "run-c2", { ...c2, capturedWithHistory: true });
  assert.ok(clean()!.warnings.includes(IP.INFO_PAGE_HISTORY_CAPTURE_WARNING), "a later capture of the same page on a history run stamps the open card");
});
await check("#366 S6 (Helm): the stand-in reaches the learner as passUnavailable — true on the retry after an admission, a failed learn-start record and a passes read that throws; false on a real reading; a tracked-filings read error throws instead of reading as history", async () => {
  const P0 = fx.newProject();
  scripted = [() => passedResult()];
  await runLearn(P0);
  assert.equal(handedAll[0]?.infoPagePassUnavailable, false, "a real reading is handed passUnavailable false");
  // The retry after an admission (the headed bot-wall retry).
  const { P, passId } = await verifiedPage("S6 Retry Page");
  const wall = "403 Forbidden. Attention Required — checking your browser.";
  scripted = [
    (input) => { input.onInfoPagePassed?.({ passId, where: sfjsp }); return passedResult({ message: wall, pageCount: 1, infoPagePassed: [{ passId, where: sfjsp }] }); },
    () => passedResult({ message: "headed: still nothing", pageCount: 0 }),
  ];
  await runLearn(P);
  assert.equal(handedAll.length, 2, "the bot wall triggered the headed retry");
  assert.equal(handedAll[0]?.infoPagePassUnavailable, false);
  assert.equal(handedAll[1]?.infoPagePassUnavailable, true, "the retry after an admission is handed the stand-in");
  // A learn-start record that cannot be written.
  db.run("CREATE TEMP TRIGGER s6_no_learn_start BEFORE INSERT ON audit_logs WHEN NEW.action = 'portal.info_page_learn_started' BEGIN SELECT RAISE(ABORT, 's6 no learn start'); END");
  try {
    scripted = [() => passedResult()];
    await runLearn(fx.newProject()).catch(() => null);
    assert.equal(handedAll[0]?.infoPagePassUnavailable, true, "a failed learn-start record hands the stand-in");
  } finally { db.run("DROP TRIGGER IF EXISTS s6_no_learn_start"); }
  // A passes read that throws.
  db.run("ALTER TABLE portal_info_page_passes RENAME TO s6_passes_away");
  try {
    scripted = [() => passedResult()];
    await runLearn(fx.newProject()).catch(() => null);
    assert.equal(handedAll[0]?.infoPagePassUnavailable, true, "a passes read that throws hands the stand-in");
  } finally { db.run("ALTER TABLE s6_passes_away RENAME TO portal_info_page_passes"); }
  // A tracked-filings read error is not a reading: it throws, so the caller hands the stand-in.
  const T = fx.newProject();
  db.run("ALTER TABLE permit_check_targets RENAME TO s6_targets_away");
  try {
    assert.throws(() => IP.infoPagePriorProgress(db, T, sfjsp, "ahj"), /could not be read/);
  } finally { db.run("ALTER TABLE s6_targets_away RENAME TO permit_check_targets"); }
});
await check("#365, HELM'S RE-CHECK OF #369 (round 3): no Salesforce site is ever a positive platform, whatever its label or path (both sides); a lookup naming a permit vendor's portal counts, and its quote and source page are read; a lookup never vouches alone; a scheme-less or two-URL KB portal_url is read; the own-host guard, the progress read-error throw and the NEM row's own URL each decide alone — at the hand-out AND at the admission", async () => {
  const { getProjectDetail } = await import("../src/repository");
  const { ensureCheckTarget } = await import("../src/submittalTracks");
  const ufl = await import("../src/utilityFilingLookup");
  const { saveVerifiedUtilityProfile } = await import("../src/knowledgeBase");
  const { salesforceTenantKind } = await import("../src/portalChannel");
  const permitUrl = "https://aca-oregon.accela.com/oregon/Default.aspx";
  const nemUrl = "https://pacificorpnetmetering.powerclerk.com/MvcAccount/Login";
  const cityLanding = "https://www.cedarvale.gov/permits/apply-online";
  const at = new Date().toISOString();
  const kbRow = (id: string, utility: string, url: string, verified = false) => db.run(
    `INSERT INTO permit_utility_knowledge (id, profile_key, state, ahj, utility, portal_url, confidence, first_seen_at, last_learned_at, updated_at, verified_at, verified_by)
     VALUES (?, ?, 'OR', '', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, `or||${utility.toLowerCase()}|${id}`, utility, url, verified ? "verified" : "seeded", at, at, at, verified ? at : null, verified ? "synthetic.reviewer@example.com" : ""]);
  const nemTarget = (P: string, portalUrl = "") => ensureCheckTarget(db, getProjectDetail(db, P).project, {
    targetType: "nem", permitType: "nem", applicationNumber: "APP-900419", portalName: "Utility NEM portal", portalUrl,
  });
  // A fresh verified page: every admission below reserves against it (a refusal writes nothing; each
  // positive control writes one use — well under the 10-project cap).
  const { passId } = await verifiedPage("Round 3 Admission Page");
  const handOut = (P: string, url: string, side: "ahj" | "utility") => IP.infoPagePriorProgress(db, P, url, side);
  const admit = (P: string, url: string, side: "ahj" | "utility") => IP.reserveInfoPagePassUse(db, P, "", side, { passId, where: url });
  /** The number counts at the hand-out AND at the admission (nothing reserved). */
  const counts = (P: string, url: string, side: "ahj" | "utility", what: string) => {
    assert.equal(handOut(P, url, side), true, `${what}: the hand-out counts the number`);
    const r = admit(P, url, side);
    assert.ok(r.some((x) => /tracked by number/.test(x)), `${what}: the admission counts it too — ${JSON.stringify(r)}`);
  };
  /** The positive control: skipped at both (the admission then RESERVES a use — call it last for a
   *  project and side). */
  const skipped = (P: string, url: string, side: "ahj" | "utility", what: string) => {
    assert.equal(handOut(P, url, side), false, `${what}: the hand-out skips the number`);
    assert.deepEqual(admit(P, url, side), [], `${what}: the admission skips it too`);
  };
  const stub = (filing: unknown, resultUrls: string[]) => ({
    webLookup: async () => ({ text: JSON.stringify({ filing, program: { value: null, notFound: "n/a" } }), groundedSearches: 2, stopReason: "end_turn", resultUrls, pagesRead: 0, fetchedUrls: [] }),
  }) as never;
  const lookupThrough = (utility: string, filing: unknown, seen: string[]) => ufl.runUtilityFilingLookup(db, stub(filing, seen), { state: "OR", utility });

  // ── B1, UTILITY SIDE: a permit number with the NEM learn (or the request) on a city's Salesforce
  // site the classifier calls "utility" — by an interconnection PATH, by a utility WORD in the label,
  // or an allowlisted tenant at an interconnection path. Never a platform: it counts.
  const sfCity = [
    "https://cedarvale.my.site.com/s/interconnection-application",   // a city tenant at an interconnection path
    "https://cedarvale.force.com/apex/InterconnectionApplication",
    "https://cedarvale.my.salesforce-sites.com/nem/apply",
    "https://cedarvaleutilities.my.site.com/s/permits/new",          // a city label holding a utility word
    "https://cityofelectriccity.my.site.com/s/permits",
    "https://coopercity.my.site.com/s/permits",
    "https://edisonnj.my.site.com/s/permits",
    "https://cedarvalepermits.my.site.com/s/net-metering",           // an allowlisted tenant at an interconnection path
  ];
  for (const u of sfCity) assert.equal(salesforceTenantKind(u), "utility", `precondition: the classifier calls ${u} a utility's`);
  assert.equal(salesforceTenantKind("https://cedarvalepermits.my.site.com/s/permits"), "agency", "precondition: the same tenant off the interconnection path is allowlisted");
  const S = fx.newProject();
  ensureCheckTarget(db, getProjectDetail(db, S).project, { targetType: "permit", permitType: "building", applicationNumber: "BLD-2026-777", portalName: "City permits", portalUrl: "" });
  for (const u of sfCity) counts(S, u, "utility", `B1 utility side, ${u}`);
  skipped(S, nemUrl, "utility", "B1 utility side, the positive control: a real interconnection platform");

  // ── B1, PERMIT SIDE: a carve-out utility whose ONLY record names a city Salesforce site the
  // classifier calls "utility"; the AHJ learn on another host (so only the predicate decides).
  const sfMunis: Array<[string, string]> = [
    ["Halvorsen Municipal Light", "https://cedarvale.my.site.com/s/interconnection-application"],
    ["Ostrander Town Board", "https://cityofelectriccity.my.site.com/s/permits"],
    ["Pemberton Board Of Works", "https://cedarvalepermits.my.site.com/s/net-metering"],
  ];
  for (const [i, [utility, url]] of sfMunis.entries()) {
    kbRow(`kb-r3-sfm-${i}`, utility, url);
    const P = fx.newProject({ utility });
    nemTarget(P);
    counts(P, permitUrl, "ahj", `B1 permit side, ${utility} names ${url}`);
    counts(P, cityLanding, "ahj", `B1 permit side, ${utility}, on a city landing host`);
  }

  // ── B2 (a): a lookup, written through runUtilityFilingLookup, naming the city's PERMIT-VENDOR portal —
  // the door drops the URL as an AHJ permit portal and keeps the name; a seeded PowerClerk KB row
  // vouches beside it. It counts, on the vendor portal and on any other permit host (the quote names
  // no URL and the source page is the utility's own, so only the filing's name decides off the vendor).
  const vendors: Array<[string, string, string, RegExp]> = [
    ["Quillby Electric", "City of Cedarvale Accela Citizen Access", "https://aca-prod.accela.com/CEDARVALE/Default.aspx", /accela/],
    ["Rookwood Power", "Cedarvale EnerGov Citizen Self Service", "https://cedarvaleor-energovweb.tylerhost.net/apps/selfservice", /tylerhost/],
    ["Saltmarsh Electric", "Cedarvale Citizenserve Portal", "https://www.citizenserve.com/Portal/PortalController?Action=showHomePage&ctzPagePrefix=Portal_&installationID=999", /citizenserve/],
  ];
  for (const [i, [utility, name, url, re]] of vendors.entries()) {
    const slug = utility.toLowerCase().replace(/[^a-z]+/g, "");
    kbRow(`kb-r3-vendor-${i}`, utility, `https://${slug}.powerclerk.com/MvcAccount/Login`);
    const src = `https://www.${slug}.example.com/solar/interconnection`;
    const run = await lookupThrough(utility, { value: { name, url }, sourceUrl: src, quote: `Submit your interconnection application through the ${name}.` }, [src, url]);
    assert.equal(run.saved, true, run.reason);
    assert.equal(run.lookup?.filing.value?.name, name, `precondition: the lookup kept the name (${JSON.stringify(run.lookup?.filing)})`);
    assert.equal(run.lookup?.filing.value?.url ?? null, null, "precondition: the door dropped the vendor URL");
    assert.ok(run.dropped.some((d) => re.test(d)), run.dropped.join("; "));
    const P = fx.newProject({ utility });
    nemTarget(P);
    counts(P, url, "ahj", `B2 ${name}: on the vendor portal the lookup names`);
    counts(P, cityLanding, "ahj", `B2 ${name}: on a city landing host`);
  }

  // ── B2 (b): the lookup's QUOTE names a vendor URL beside "PowerClerk" (the filing names a platform,
  // so (a) does not decide): its URL is in the strong set — counts on any permit host.
  const TQ = "Thistledown Electric";
  kbRow("kb-r3-tq", TQ, "https://thistledown.powerclerk.com/MvcAccount/Login");
  const tqSrc = "https://www.thistledown-electric.example.com/solar";
  const tq = await lookupThrough(TQ, { value: { name: "PowerClerk", url: null }, sourceUrl: tqSrc,
    quote: "Customers inside city limits apply at aca-prod.accela.com/THISTLE; everyone else uses PowerClerk." }, [tqSrc]);
  assert.equal(tq.lookup?.filing.value?.name, "PowerClerk", JSON.stringify(tq.lookup?.filing));
  const PTQ = fx.newProject({ utility: TQ });
  nemTarget(PTQ);
  counts(PTQ, cityLanding, "ahj", "B2 a vendor URL in the lookup's quote");
  // …its SOURCE PAGE on the city's own host (where the answer was read, not where it is filed): the
  // own-host guard counts the number there; on another permit host it is not a portal claim.
  const UF = "Umberfield Light";
  kbRow("kb-r3-uf", UF, "https://umberfield.powerclerk.com/MvcAccount/Login");
  const ufSrc = "https://www.umberfield.gov/utilities/solar-interconnection";
  await lookupThrough(UF, { value: { name: "PowerClerk", url: null }, sourceUrl: ufSrc, quote: "Umberfield Light interconnection applications are submitted on PowerClerk." }, [ufSrc]);
  const PUF = fx.newProject({ utility: UF });
  nemTarget(PUF);
  counts(PUF, "https://www.umberfield.gov/permits/apply-online", "ahj", "B2 the lookup's source page on the host in question");
  skipped(PUF, permitUrl, "ahj", "B2 the lookup's source page (the utility's own interconnection page) is no portal claim elsewhere");
  // …its SOURCE PAGE on a permit vendor's host (the city's Accela tenant): in the strong set — counts
  // on any permit host.
  const VB = "Verbena Electric";
  kbRow("kb-r3-vb", VB, "https://verbena.powerclerk.com/MvcAccount/Login");
  const vbSrc = "https://aca-prod.accela.com/VERBENA/Welcome.aspx";
  await lookupThrough(VB, { value: { name: "PowerClerk", url: null }, sourceUrl: vbSrc, quote: "Verbena Electric interconnection applications are submitted on PowerClerk." }, [vbSrc]);
  const PVB = fx.newProject({ utility: VB });
  nemTarget(PVB);
  counts(PVB, cityLanding, "ahj", "B2 the lookup read off a permit vendor's host");

  // ── ITEM 4: a seeded lookup naming a PowerClerk tenant, with NO KB row or recipe of the utility,
  // never vouches alone; once a KB row names the same platform, it is skipped.
  const WX = "Wexcombe Electric";
  const wxPc = "https://wexcombe.powerclerk.com/MvcAccount/Login";
  const wxSrc = "https://www.wexcombe-electric.example.com/solar/contractors";
  const wx = await lookupThrough(WX, { value: { name: "Wexcombe PowerClerk", url: wxPc }, sourceUrl: wxSrc, quote: "Contractors submit the interconnection application through Wexcombe PowerClerk." }, [wxSrc, wxPc]);
  assert.equal(wx.lookup?.filing.value?.url, wxPc, `precondition: the lookup kept the tenant URL (${JSON.stringify(wx.lookup?.filing)})`);
  const PWX = fx.newProject({ utility: WX });
  nemTarget(PWX);
  counts(PWX, permitUrl, "ahj", "item 4: the lookup alone");
  kbRow("kb-r3-wx", WX, wxPc);
  skipped(PWX, permitUrl, "ahj", "item 4: a KB row naming the same platform beside the lookup");

  // ── S4: a VERIFIED row stored scheme-less through the real write path (the KB route's
  // saveVerifiedUtilityProfile), beside a seeded PowerClerk row; and one portal_url holding two URLs,
  // the platform first.
  const YB = "Yarrowby Electric";
  saveVerifiedUtilityProfile(db, { state: "OR", utility: YB, portalUrl: "permits.yarrowby.gov/apply", verifiedBy: "synthetic.reviewer@example.com" });
  assert.ok(db.query<{ portal_url: string }>("SELECT portal_url FROM permit_utility_knowledge WHERE utility = ? AND verified_at IS NOT NULL", [YB]).some((r) => r.portal_url === "permits.yarrowby.gov/apply"),
    "precondition: the verified row stores the scheme-less value verbatim");
  kbRow("kb-r3-yb", YB, "https://yarrowby.powerclerk.com/MvcAccount/Login");
  const PYB = fx.newProject({ utility: YB });
  nemTarget(PYB);
  counts(PYB, permitUrl, "ahj", "S4 a scheme-less verified portal_url");
  counts(PYB, "https://permits.yarrowby.gov/start", "ahj", "S4 …and on its own host");
  const ZF = "Zinnford Electric";
  kbRow("kb-r3-zf", ZF, "https://zinnford.powerclerk.com/MvcAccount/Login https://permits.zinnford.gov/apply");
  const PZF = fx.newProject({ utility: ZF });
  nemTarget(PZF);
  counts(PZF, permitUrl, "ahj", "S4 a portal_url holding a platform URL then a city URL");

  // ── S5a, THE OWN-HOST GUARD ALONE: a muni whose verified row names a POSITIVE platform host (a
  // utility domain on the list) that is also the permit learn's host. Off that host it is skipped.
  const AM = "Aldermoor Water And Light";
  kbRow("kb-r3-am", AM, "https://apply.eweb.org/interconnection", true);
  const PAM = fx.newProject({ utility: AM });
  nemTarget(PAM);
  assert.equal(handOut(PAM, permitUrl, "ahj"), false, "precondition: the row names only a positive platform (off its host, skipped)");
  counts(PAM, "https://apply.eweb.org/permits/new", "ahj", "S5a the utility's platform host is the permit learn's host");
  skipped(PAM, permitUrl, "ahj", "S5a the positive control off that host");

  // ── S5c: the project's own NEM row kept a city Salesforce status page (the fixture's PGE names only
  // its PowerClerk tenant): its own evidence the filing was not on the platform — counts.
  const PSC = fx.newProject();
  nemTarget(PSC, "https://cedarvale.my.site.com/s/status/IC-7");
  counts(PSC, permitUrl, "ahj", "S5c a NEM row kept on a city Salesforce site");
  // …and on a tenant the classifier calls a UTILITY's (the 10-18 re-check, a nit: the fixture above is
  // "unknown", which round 2's predicate also counted — this one only the host-only rule counts).
  const sfUtilStatus = "https://cedarvaleutilities.my.site.com/s/status";
  assert.equal(salesforceTenantKind(sfUtilStatus), "utility", "precondition: the classifier calls this tenant a utility's");
  const PSC2 = fx.newProject();
  nemTarget(PSC2, sfUtilStatus);
  counts(PSC2, permitUrl, "ahj", "S5c a NEM row kept on a Salesforce site the classifier calls a utility's");

  // ── N2: a lookup that cannot be parsed counts; so does a filing value of a shape this code does not
  // know (written raw: no real write path produces either).
  const BX = "Bexleigh Electric";
  kbRow("kb-r3-bx", BX, "https://bexleigh.powerclerk.com/MvcAccount/Login");
  const PBX = fx.newProject({ utility: BX });
  nemTarget(PBX);
  assert.equal(handOut(PBX, permitUrl, "ahj"), false, "precondition: the KB row alone is skipped");
  db.run("INSERT INTO utility_filing_lookups (profile_key, state, utility, confidence, payload_json, looked_up_at, updated_at) VALUES (?, 'OR', ?, 'seeded', '{not json', ?, ?)",
    [ufl.utilityFilingKey("OR", BX), BX, at, at]);
  counts(PBX, permitUrl, "ahj", "N2 a malformed lookup payload");
  const CD = "Caddington Electric";
  kbRow("kb-r3-cd", CD, "https://caddington.powerclerk.com/MvcAccount/Login");
  db.run("INSERT INTO utility_filing_lookups (profile_key, state, utility, confidence, payload_json, looked_up_at, updated_at) VALUES (?, 'OR', ?, 'seeded', ?, ?, ?)",
    [ufl.utilityFilingKey("OR", CD), CD, JSON.stringify({ filing: { value: "City permit portal", sourceUrl: "", quote: "" } }), at, at]);
  const PCD = fx.newProject({ utility: CD });
  nemTarget(PCD);
  counts(PCD, permitUrl, "ahj", "N2 a filing value of an unknown shape");

  // ── S5b, THE PROGRESS HALF OF THE READ-ERROR THROW: a submissions read that fails throws (never a
  // history reading); end to end, a job_queue read that fails reaches the learner as the stand-in.
  const T = fx.newProject();
  db.run("ALTER TABLE submissions RENAME TO r3_submissions_away");
  try {
    assert.throws(() => IP.infoPagePriorProgress(db, T, sfjsp, "ahj"), /could not be read/);
  } finally { db.run("ALTER TABLE r3_submissions_away RENAME TO submissions"); }
  db.run("ALTER TABLE portal_runs RENAME TO r3_portal_runs_away");
  try {
    assert.throws(() => IP.infoPagePriorProgress(db, T, sfjsp, "ahj"), /could not be read/, "#682: a portal-runs read that fails throws too");
    assert.ok(IP.infoPageAutoPassPriorProgress(db, T, sfjsp, "ahj").some((x) => /could not be read/.test(x)), "…and refuses the automatic pass");
  } finally { db.run("ALTER TABLE r3_portal_runs_away RENAME TO portal_runs"); }
});
await check("#365, THE ROUND-3 SKEPTICS ON #369 (round 4): Portland's pass survives a Pacific Power lookup that names its portal its own way with no tenant URL kept (the known tenant keeps it alone; the 10-18 re-check: a KB row's own portal name, a quote naming the platform and a dropped platform URL no longer do — each counts); a URL the door dropped is stored and read by host; a KB row's words (portal name / platform / submission method) naming a permit vendor, or a verified row naming another portal, count; every URL in a portal_url is read; a lookup naming a permit vendor beside a platform counts; the own-host guard sees a utility's information page — at the hand-out AND at the admission", async () => {
  const { getProjectDetail } = await import("../src/repository");
  const { ensureCheckTarget } = await import("../src/submittalTracks");
  const ufl = await import("../src/utilityFilingLookup");
  const { saveVerifiedUtilityProfile, knowledgeProfileKey } = await import("../src/knowledgeBase");
  const { namedPermitPlatforms, isInformationalPageUrl } = await import("../src/portalChannel");
  const permitUrl = "https://aca-oregon.accela.com/oregon/Default.aspx";
  const devhub = "https://devhub.portlandoregon.gov/permits/sfjsp";
  const acaCedar = "https://aca-prod.accela.com/CEDARVALE/Default.aspx";
  const cityLanding = "https://www.cedarvale.gov/permits/apply-online";
  const pacificTenant = "https://pacificorpnetmetering.powerclerk.com/MvcAccount/Login";
  const pacificSrc = "https://www.pacificpower.net/savings-energy-choices/customer-generation.html";
  const at = new Date().toISOString();
  const kbRow = (id: string, utility: string, url: string, o: { name?: string; platform?: string; method?: string; verified?: boolean; key?: string } = {}) => db.run(
    `INSERT INTO permit_utility_knowledge (id, profile_key, state, ahj, utility, portal_url, portal_name, portal_platform, submission_method, confidence, first_seen_at, last_learned_at, updated_at, verified_at, verified_by)
     VALUES (?, ?, 'OR', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, o.key ?? `or||${utility.toLowerCase()}|${id}`, utility, url, o.name ?? "", o.platform ?? "", o.method ?? "", o.verified ? "verified" : "seeded", at, at, at, o.verified ? at : null, o.verified ? "synthetic.reviewer@example.com" : ""]);
  const nemTarget = (P: string, portalUrl = "") => ensureCheckTarget(db, getProjectDetail(db, P).project, {
    targetType: "nem", permitType: "nem", applicationNumber: "APP-112418", portalName: "Utility NEM portal", portalUrl,
  });
  // THE ADMISSION'S PAGES: a positive control reserves one use (refusals write nothing); a fresh
  // verified page after eight, well under the 10-project cap (an expiry refusal would read as a bug).
  let page: { passId: string; uses: number } | null = null;
  let pages = 0;
  const currentPage = async () => {
    if (!page || page.uses >= 8) page = { passId: (await verifiedPage(`Round 4 Admission Page ${++pages}`)).passId, uses: 0 };
    return page;
  };
  const handOut = (P: string, url: string) => IP.infoPagePriorProgress(db, P, url, "ahj");
  /** The number counts at the hand-out AND at the admission (nothing reserved). */
  const counts = async (P: string, url: string, what: string) => {
    assert.equal(handOut(P, url), true, `${what}: the hand-out counts the number`);
    const r = IP.reserveInfoPagePassUse(db, P, "", "ahj", { passId: (await currentPage()).passId, where: url });
    assert.ok(r.some((x) => /tracked by number/.test(x)), `${what}: the admission counts it too — ${JSON.stringify(r)}`);
  };
  /** Skipped at both (the admission then RESERVES a use — one call per project). */
  const skipped = async (P: string, url: string, what: string) => {
    assert.equal(handOut(P, url), false, `${what}: the hand-out skips the number`);
    const pg = await currentPage();
    assert.deepEqual(IP.reserveInfoPagePassUse(db, P, "", "ahj", { passId: pg.passId, where: url }), [], `${what}: the admission skips it too`);
    pg.uses++;
  };
  const stub = (filing: unknown, resultUrls: string[]) => ({
    webLookup: async () => ({ text: JSON.stringify({ filing, program: { value: null, notFound: "n/a" } }), groundedSearches: 2, stopReason: "end_turn", resultUrls, pagesRead: 0, fetchedUrls: [] }),
  }) as never;
  const lookupThrough = (utility: string, filing: unknown, seen: string[]) => ufl.runUtilityFilingLookup(db, stub(filing, seen), { state: "OR", utility, force: true });
  const project = (utility: string, nemUrl = "") => { const P = fx.newProject({ utility }); nemTarget(P, nemUrl); return P; };

  // ── THE WORDS PREDICATE FAILS BOTH WAYS: what it must name, and what it must never name (each
  // false positive loses Portland's pass).
  for (const w of ["City of Cedarvale Accela Citizen Access", "Cedarvale EnerGov Citizen Self Service", "Cedarvale Citizenserve Portal", "SolarAPP+", "City permit portal",
    "Apply on the City's portal.", "Customers inside Cedarvale city limits submit through the City of Cedarvale Accela Citizen Access portal; all other customers use PowerClerk.",
    "Accela", "Cedarvale ePermits", "eTRAKiT",
    "Apply through the city portal.",
    // a permit OFFICE in plain words (round 4)
    "City of Portland Development Services", "Customers inside Portland city limits apply through City of Portland Development Services online.",
    "the Bureau of Development Services", "Apply through the Building Division.", "the city's Building and Safety Department", "the county permit office"])
    assert.ok(namedPermitPlatforms(w).length, `names a permit platform: ${w}`); // ("Apply through the city portal." is the round-2 lookup fixture's shared quote)
  for (const w of ["Pacific Power Customer Generation Portal", "PowerClerk (utility interconnection)", "Customer Generation Online Application",
    "Submit your solar application through PowerClerk", "Attach the approved city building permit", "City of Portland customers use the PowerClerk portal",
    "Apply through the Pacific Power Customer Generation Portal.", "Apply online through PowerClerk, the Pacific Power Customer Generation Portal.",
    "Applications are submitted through the Customer Generation Portal on PowerClerk.", "Obtain an electrical permit from your city before you apply.", "Net metering applies."])
    assert.deepEqual(namedPermitPlatforms(w), [], `names no permit platform: ${w}`);

  // ── PORTLAND (blockers 1 and 2): the fixture's real seeded Pacific Power row — its PowerClerk tenant,
  // named "Pacific Power Customer Generation Portal", no platform label. Each lookup written through
  // runUtilityFilingLookup; the NEM number checked on DevHub.
  const seed = db.query<Record<string, unknown>>("SELECT portal_url, portal_name, portal_platform FROM permit_utility_knowledge WHERE state = 'OR' AND utility = 'Pacific Power' AND (ahj IS NULL OR ahj = '')");
  assert.deepEqual(seed.map((r) => [r.portal_url, r.portal_name, r.portal_platform]), [[pacificTenant, "Pacific Power Customer Generation Portal", ""]], "precondition: the seeded Pacific Power row, with no platform label");
  const PP = "Pacific Power";
  const portland: Array<[string, unknown, string[], string]> = [
    // A1: the tenant URL is not among the search results — dropped; the quote names the portal, not PowerClerk.
    ["A1", { value: { name: "Pacific Power Customer Generation Portal", url: pacificTenant }, sourceUrl: pacificSrc, quote: "Apply through the Pacific Power Customer Generation Portal." }, [pacificSrc], ""],
    // A2: a utility-worded name; the quote names PowerClerk; the tenant URL dropped.
    ["A2", { value: { name: "Customer Generation Online Application", url: pacificTenant }, sourceUrl: pacificSrc, quote: "Submit the Customer Generation Online Application on PowerClerk." }, [pacificSrc], ""],
    // A4: the URL is the marketing page, dropped BECAUSE the quote names PowerClerk.
    ["A4", { value: { name: "Pacific Power Customer Generation Portal", url: pacificSrc }, sourceUrl: pacificSrc, quote: "Apply online through PowerClerk, the Pacific Power Customer Generation Portal." }, [pacificSrc], ""],
    // PDX1: no URL at all; the NEM row kept on the tenant (the other live shape).
    ["PDX1", { value: { name: "Pacific Power Customer Generation Portal", url: null }, sourceUrl: pacificSrc, quote: "Applications are submitted through the Customer Generation Portal on PowerClerk." }, [pacificSrc], pacificTenant],
    // A3, the control: the tenant URL attested and kept.
    ["A3", { value: { name: "Pacific Power Customer Generation Portal", url: pacificTenant }, sourceUrl: pacificSrc, quote: "Apply through the Pacific Power Customer Generation Portal." }, [pacificSrc, pacificTenant], ""],
  ];
  for (const [label, filing, seen, nemUrl] of portland) {
    const run = await lookupThrough(PP, filing, seen);
    assert.equal(run.saved, true, `${label}: ${run.reason}`);
    assert.equal(run.lookup?.filing.value?.url ?? null, label === "A3" ? pacificTenant : null, `${label} precondition: ${JSON.stringify(run.lookup?.filing)}`);
    await skipped(project(PP, nemUrl), devhub, `Portland ${label}`);
  }

  // ── EACH PROTECTION ALONE (the Portland shapes rest on several at once). THE 10-18 RE-CHECK (Helm's
  // re-check, blocker 1): only the known tenant (ii), a kept platform URL and a platform in the
  // filing's NAME keep it. The three shapes below were exemptions in round 4 and COUNT now, as main
  // counts them.
  // (i) is gone — THE UTILITY'S OWN PLATFORM PORTAL NAME: a strong KB row on PowerClerk names it so;
  // the lookup names it with no URL and a quote that names no platform. A stale seeded row keeps the
  // old portal's name ("Larkspur Solar Portal" after the muni moved to the city's portal), so the
  // name equality is no evidence for the platform.
  kbRow("kb-r4-dun", "Dunmore Electric", "https://dunmore.powerclerk.com/MvcAccount/Login", { name: "Dunmore Customer Generation Portal" });
  const dunSrc = "https://www.dunmore-electric.example.com/solar";
  const dun = await lookupThrough("Dunmore Electric", { value: { name: "Dunmore Customer Generation Portal", url: null }, sourceUrl: dunSrc, quote: "Apply through the Dunmore Customer Generation Portal." }, [dunSrc]);
  assert.equal(dun.lookup?.filing.value?.name, "Dunmore Customer Generation Portal", `precondition: ${JSON.stringify(dun.lookup?.filing)}`);
  await counts(project("Dunmore Electric"), permitUrl, "10-18 re-check: a lookup naming a KB row's own portal name, with no URL kept, counts");
  // THE QUOTE is no exemption: the name is the utility's own words, the quote says PowerClerk.
  kbRow("kb-r4-esk", "Eskdale Electric", "https://eskdale.powerclerk.com/MvcAccount/Login");
  const eskSrc = "https://www.eskdale-electric.example.com/solar";
  const esk = await lookupThrough("Eskdale Electric", { value: { name: "Eskdale Customer Generation Portal", url: null }, sourceUrl: eskSrc, quote: "Applications go through the Eskdale Customer Generation Portal on PowerClerk." }, [eskSrc]);
  assert.equal(esk.lookup?.filing.value?.name, "Eskdale Customer Generation Portal", `precondition: ${JSON.stringify(esk.lookup?.filing)}`);
  await counts(project("Eskdale Electric"), permitUrl, "10-18 re-check: a lookup whose QUOTE (not its name) names the platform counts");
  // A DROPPED PLATFORM URL only adds caution: the tenant URL the answer named, not among the search
  // results (model memory never relaxes the guard).
  kbRow("kb-r4-fer", "Fernhill Electric", "https://fernhill.powerclerk.com/MvcAccount/Login");
  const ferSrc = "https://www.fernhill-electric.example.com/solar";
  const fer = await lookupThrough("Fernhill Electric", { value: { name: "Fernhill Interconnection Portal", url: "https://fernhill.powerclerk.com/MvcAccount/Login" }, sourceUrl: ferSrc, quote: "Apply through the Fernhill Interconnection Portal." }, [ferSrc]);
  assert.deepEqual([fer.lookup?.filing.value?.url ?? null, fer.lookup?.filing.droppedUrls], [null, ["https://fernhill.powerclerk.com/MvcAccount/Login"]], `precondition: the door dropped the tenant URL and the lookup stored it (${JSON.stringify(fer.lookup?.filing)})`);
  await counts(project("Fernhill Electric"), permitUrl, "10-18 re-check: a DROPPED URL on the platform is no exemption: counts");
  // (ii) THE KNOWN TENANT: Pacific Power, a name that matches nothing on file, a quote naming no platform.
  await lookupThrough(PP, { value: { name: "Customer Generation Online Application", url: null }, sourceUrl: pacificSrc, quote: "Apply through the Customer Generation Online Application." }, [pacificSrc]);
  await skipped(project(PP), devhub, "(ii) the utility whose tenant is known by heart");
  // …but words naming a permit vendor beat it: counts.
  await lookupThrough(PP, { value: { name: "PowerClerk", url: null }, sourceUrl: pacificSrc, quote: "Customers inside Cedarvale city limits apply on the City of Cedarvale Accela Citizen Access; all others use PowerClerk." }, [pacificSrc]);
  await counts(project(PP), devhub, "the known tenant's lookup naming a permit vendor");
  // …and so do plain words naming the city's permit OFFICE (round 4, the round-3 re-check's X1): the
  // lookup says Portland customers file with the city, not on the tenant — counts on DevHub and on
  // another permit host. Main counts here.
  await lookupThrough(PP, { value: { name: "City of Portland Development Services", url: null }, sourceUrl: pacificSrc, quote: "Customers inside Portland city limits apply through City of Portland Development Services online." }, [pacificSrc]);
  await counts(project(PP), devhub, "X1 the known tenant's lookup naming the city's permit office in plain words, on DevHub");
  await counts(project(PP), permitUrl, "X1 …and on another permit host");
  db.run("DELETE FROM utility_filing_lookups WHERE profile_key = ?", [ufl.utilityFilingKey("OR", PP)]);

  // ── A URL THE DOOR DROPPED IS STORED AND READ BY HOST (MAJOR 3).
  // B1: the lookup names the city's Accela tenant beside "PowerClerk": dropped as an AHJ permit portal.
  kbRow("kb-r4-quo", "Quorn Electric", "https://quorn.powerclerk.com/MvcAccount/Login");
  const quoSrc = "https://www.quorn-electric.example.com/solar/interconnection";
  const quo = await lookupThrough("Quorn Electric", { value: { name: "PowerClerk", url: acaCedar }, sourceUrl: quoSrc, quote: "Quorn Electric interconnection applications are submitted on PowerClerk." }, [quoSrc, acaCedar]);
  assert.deepEqual([quo.lookup?.filing.value?.url ?? null, quo.lookup?.filing.droppedUrls], [null, [acaCedar]], `precondition: ${JSON.stringify(quo.lookup?.filing)}`);
  const PQ = project("Quorn Electric");
  await counts(PQ, acaCedar, "B1 on the vendor portal the lookup named");
  await counts(PQ, permitUrl, "B1 on another permit host");
  // B2: a URL on the city's own site, dropped by the PowerClerk-name refusal.
  kbRow("kb-r4-ras", "Rasmussen Light", "https://rasmussen.powerclerk.com/MvcAccount/Login");
  const rasSrc = "https://www.rasmussen-light.example.com/solar";
  const rasUrl = "https://www.cedarvale.gov/utilities/net-metering/apply";
  const ras = await lookupThrough("Rasmussen Light", { value: { name: "PowerClerk", url: rasUrl }, sourceUrl: rasSrc, quote: "Rasmussen Light applications are submitted on PowerClerk." }, [rasSrc, rasUrl]);
  assert.deepEqual(ras.lookup?.filing.droppedUrls, [rasUrl], `precondition: ${JSON.stringify(ras.lookup?.filing)}`);
  await counts(project("Rasmussen Light"), cityLanding, "B2 on the city's own site");

  // ── A LOOKUP NAMING A PERMIT VENDOR BESIDE A PLATFORM (MAJOR 7): the name, the quote, or a not-found's quote.
  const P2s: Array<[string, unknown]> = [
    ["Pellow Electric", { value: { name: "PowerClerk", url: null }, sourceUrl: "https://www.pellow.example.com/solar", quote: "Customers inside Cedarvale city limits submit through the City of Cedarvale Accela Citizen Access portal; all other customers use PowerClerk." }],
    ["Pinkney Electric", { value: { name: "PowerClerk or the City of Cedarvale Accela Citizen Access", url: null }, sourceUrl: "https://www.pinkney.example.com/solar", quote: "Apply through PowerClerk or the City of Cedarvale Accela Citizen Access." }],
    ["Pargeter Electric", { value: null, sourceUrl: "https://www.pargeter.example.com/solar", quote: "Solar customers in Cedarvale apply on the City's Accela Citizen Access.", notFound: "no page named the utility's own portal" }],
  ];
  for (const [i, [utility, filing]] of P2s.entries()) {
    kbRow(`kb-r4-p2-${i}`, utility, `https://${utility.split(" ")[0].toLowerCase()}.powerclerk.com/MvcAccount/Login`);
    const run = await lookupThrough(utility, filing, [String((filing as { sourceUrl: string }).sourceUrl)]);
    assert.equal(run.saved, true, `${utility}: ${run.reason}`);
    const P = project(utility);
    await counts(P, acaCedar, `${utility}: on the vendor portal its lookup names`);
    await counts(P, permitUrl, `${utility}: on another permit host`);
  }

  // ── KB ROWS' WORDS (MAJOR 4). C1, THE REAL MERGE: a seeded PowerClerk row, then a person's verify
  // naming the city's Accela with the URL left blank — the stale URL stays on the verified row.
  const TM = "Tamsin Municipal Power";
  kbRow("kb-r4-tm", TM, "https://tamsin.powerclerk.com/MvcAccount/Login", { key: knowledgeProfileKey({ state: "OR", utility: TM }) });
  saveVerifiedUtilityProfile(db, { state: "OR", utility: TM, portalName: "City of Cedarvale Accela Citizen Access", portalPlatform: "Accela", portalUrl: "", submissionMethod: "City permit portal", verifiedBy: "synthetic.reviewer@example.com" });
  const tm = db.query<Record<string, unknown>>("SELECT portal_url, portal_platform, verified_at FROM permit_utility_knowledge WHERE utility = ?", [TM]);
  assert.equal(tm.length, 1, "precondition: the verify merged onto the seeded row");
  assert.deepEqual([tm[0].portal_url, tm[0].portal_platform, !!tm[0].verified_at], ["https://tamsin.powerclerk.com/MvcAccount/Login", "Accela", true], "precondition: verified, platform Accela, the stale PowerClerk URL kept");
  const PTM = project(TM);
  await counts(PTM, acaCedar, "C1 on the Accela portal the verify names");
  await counts(PTM, permitUrl, "C1 on another permit host");
  // A PERMIT VENDOR IN ANY ONE FIELD, on a SEEDED row (no verify involved): the name, the platform, the method.
  kbRow("kb-r4-ws-n", "Wickham Electric", "https://wickham.powerclerk.com/MvcAccount/Login", { name: "PowerClerk; customers in Cedarvale use the City's Accela Citizen Access" });
  await counts(project("Wickham Electric"), permitUrl, "a seeded row's portal name names a permit vendor");
  kbRow("kb-r4-ws-a", "Wexford Electric", "https://wexford.powerclerk.com/MvcAccount/Login", { platform: "Accela Citizen Access" });
  await counts(project("Wexford Electric"), permitUrl, "a seeded row's platform names a permit vendor");
  kbRow("kb-r4-ws-b", "Wolverton Electric", "https://wolverton.powerclerk.com/MvcAccount/Login", { method: "Through the city's permit portal" });
  await counts(project("Wolverton Electric"), permitUrl, "a seeded row's submission method names a city permit portal");
  // A PERSON'S VERIFIED PLATFORM THAT IS NO INTERCONNECTION PLATFORM, merged onto a stale PowerClerk URL.
  const VP = "Vaughan Municipal Power";
  kbRow("kb-r4-vp", VP, "https://vaughan.powerclerk.com/MvcAccount/Login", { key: knowledgeProfileKey({ state: "OR", utility: VP }) });
  saveVerifiedUtilityProfile(db, { state: "OR", utility: VP, portalPlatform: "Cedarvale Online Services", portalUrl: "", verifiedBy: "synthetic.reviewer@example.com" });
  await counts(project(VP), permitUrl, "a verified platform that is no interconnection platform");
  // C2: a verified row naming a portal with NO URL, beside a seeded PowerClerk row — a vendor name, and plain words.
  for (const [utility, name] of [["Carrow Electric", "City of Cedarvale Accela Citizen Access"], ["Corbin Electric", "Cedarvale Online Services"]] as const) {
    kbRow(`kb-r4-c2-${utility}`, utility, `https://${utility.split(" ")[0].toLowerCase()}.powerclerk.com/MvcAccount/Login`);
    saveVerifiedUtilityProfile(db, { state: "OR", utility, portalName: name, portalUrl: "", verifiedBy: "synthetic.reviewer@example.com" });
    assert.ok(db.query<Record<string, unknown>>("SELECT portal_url, verified_at FROM permit_utility_knowledge WHERE utility = ?", [utility]).some((r) => r.portal_url === "" && r.verified_at), "precondition: a verified row with no URL");
    await counts(project(utility), permitUrl, `C2 a verified row naming "${name}" with no URL`);
  }
  // …C2's TWIN ON THE PRODUCTION KEY (the 10-18 re-check, should-fix 1): the seeded row under knowledgeProfileKey,
  // so the verify MERGES onto it and the stale PowerClerk URL stays (upsertKnowledge's scalar()). The
  // round-4 C2 above passed only because its seeded row sat under another key.
  for (const [utility, name] of [["Carlow Electric", "City of Cedarvale Accela Citizen Access"], ["Corley Electric", "Cedarvale Online Services"]] as const) {
    const tenant = `https://${utility.split(" ")[0].toLowerCase()}.powerclerk.com/MvcAccount/Login`;
    kbRow(`kb-r5-c2-${utility}`, utility, tenant, { key: knowledgeProfileKey({ state: "OR", utility }) });
    saveVerifiedUtilityProfile(db, { state: "OR", utility, portalName: name, portalUrl: "", verifiedBy: "synthetic.reviewer@example.com" });
    const merged = db.query<Record<string, unknown>>("SELECT portal_url, portal_name, verified_at FROM permit_utility_knowledge WHERE utility = ?", [utility]);
    assert.deepEqual(merged.map((r) => [r.portal_url, r.portal_name, !!r.verified_at]), [[tenant, name, true]], "precondition: ONE verified row, the stale tenant URL kept");
    await counts(project(utility), permitUrl, `C2 on the production key: a verified row naming "${name}" with the stale tenant URL kept`);
  }
  // THE NARROWING, pinned: a SEEDED row's free-text platform that names no platform (research writes
  // labels this code cannot read) is not evidence against it — hand-out only (no reservation).
  kbRow("kb-r4-nar", "Norbury Electric", "https://norbury.powerclerk.com/MvcAccount/Login", { platform: "Custom" });
  assert.equal(handOut(project("Norbury Electric"), permitUrl), false, "a seeded row's unreadable platform label does not count the number");

  // ── EVERY URL IN A portal_url (MAJOR 5): scheme-less on a TLD portalUrlsInText does not list, through
  // the KB route's verify (stored verbatim), beside a seeded PowerClerk row; and two URLs, the platform first.
  for (const [utility, url] of [["Selsey Electric", "permits.cedarvale.online/apply"], ["Sutton Electric", "permits.cedarvale.city/apply"], ["Sowerby Electric", "epermits.cedarvale.co/apply"]] as const) {
    kbRow(`kb-r4-s4-${utility}`, utility, `https://${utility.split(" ")[0].toLowerCase()}.powerclerk.com/MvcAccount/Login`);
    saveVerifiedUtilityProfile(db, { state: "OR", utility, portalUrl: url, verifiedBy: "synthetic.reviewer@example.com" });
    assert.ok(db.query<{ portal_url: string }>("SELECT portal_url FROM permit_utility_knowledge WHERE utility = ?", [utility]).some((r) => r.portal_url === url), `precondition: stored verbatim (${url})`);
    await counts(project(utility), permitUrl, `S4 a scheme-less verified portal_url ${url}`);
  }
  kbRow("kb-r4-wol", "Wolsey Electric", "https://wolsey.powerclerk.com/MvcAccount/Login https://permits.wolsey.online/apply");
  await counts(project("Wolsey Electric"), permitUrl, "S4 two URLs in one portal_url, the platform first, the second on .online");

  // ── THE OWN-HOST GUARD SEES A UTILITY'S INFORMATION PAGE (MAJOR 8): a KB row's net-metering guide on
  // the city's own host; off that host the guide is no portal claim.
  const guide = "https://www.cedarvale.gov/utilities/net-metering-resources";
  assert.equal(isInformationalPageUrl(guide), true, "precondition: the guide is an information page");
  kbRow("kb-r4-clp", "Cedarvale Light And Power", "https://cedarvalelp.powerclerk.com/MvcAccount/Login", { name: "Net metering guide: www.cedarvale.gov/utilities/net-metering-resources" });
  await counts(project("Cedarvale Light And Power"), cityLanding, "the utility's information page on the host in question");
  await skipped(project("Cedarvale Light And Power"), permitUrl, "the information page is no portal claim elsewhere");
});
await check("#365, HELM'S 10-18 RE-CHECK OF #369: a lookup that names no platform in its NAME counts, whatever a KB row calls its portal, the quote says or the door dropped (B1); failed, paused and refused learns never vouch (B2); a person's verify counts on the real merge (S1); a row's submission notes are read (S2); a scheme-less NEM URL is read by its parsed host (S3); the four unpinned lines, the odd URL spellings, the lookup's unknown shapes and the non-platform URLs a lookup names — at the hand-out AND at the admission", async () => {
  const { getProjectDetail } = await import("../src/repository");
  const { ensureCheckTarget, markTrackSubmitted } = await import("../src/submittalTracks");
  const ufl = await import("../src/utilityFilingLookup");
  const kb = await import("../src/knowledgeBase");
  const { recordPortalNotServed, isNotServedRecipe, sameEntity } = await import("../src/portalRecipes");
  const { isUtilityPlatformUrl, namedPermitPlatforms, isInformationalPageUrl } = await import("../src/portalChannel");
  const permitUrl = "https://aca-oregon.accela.com/oregon/Default.aspx";
  const devhub = "https://devhub.portlandoregon.gov/permits/sfjsp";
  const acaCedar = "https://aca-prod.accela.com/CEDARVALE/Default.aspx";
  const cityLanding = "https://www.cedarvale.gov/permits/apply-online";
  const at = new Date().toISOString();
  const tenantOf = (utility: string) => `https://${utility.split(" ")[0].toLowerCase()}.powerclerk.com/MvcAccount/Login`;
  const kbRow = (id: string, utility: string, url: string, o: { name?: string; platform?: string; method?: string; notes?: string; verified?: boolean; key?: string } = {}) => db.run(
    `INSERT INTO permit_utility_knowledge (id, profile_key, state, ahj, utility, portal_url, portal_name, portal_platform, submission_method, notes, confidence, first_seen_at, last_learned_at, updated_at, verified_at, verified_by)
     VALUES (?, ?, 'OR', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, o.key ?? `or||${utility.toLowerCase()}|${id}`, utility, url, o.name ?? "", o.platform ?? "", o.method ?? "", o.notes ?? "", o.verified ? "verified" : "seeded", at, at, at, o.verified ? at : null, o.verified ? "synthetic.reviewer@example.com" : ""]);
  const nemTarget = (P: string, portalUrl = "") => ensureCheckTarget(db, getProjectDetail(db, P).project, {
    targetType: "nem", permitType: "nem", applicationNumber: "APP-552041", portalName: "Utility NEM portal", portalUrl,
  });
  let page: { passId: string; uses: number } | null = null;
  let pages = 0;
  const currentPage = async () => {
    if (!page || page.uses >= 8) page = { passId: (await verifiedPage(`10-18 Re-check Admission Page ${++pages}`)).passId, uses: 0 };
    return page;
  };
  const handOut = (P: string, url: string) => IP.infoPagePriorProgress(db, P, url, "ahj");
  /** The number counts at the hand-out AND at the admission (nothing reserved). */
  const counts = async (P: string, url: string, what: string) => {
    assert.equal(handOut(P, url), true, `${what}: the hand-out counts the number`);
    const r = IP.reserveInfoPagePassUse(db, P, "", "ahj", { passId: (await currentPage()).passId, where: url });
    assert.ok(r.some((x) => /tracked by number/.test(x)), `${what}: the admission counts it too — ${JSON.stringify(r)}`);
  };
  /** Skipped at both (the admission then RESERVES a use — one call per project). */
  const skipped = async (P: string, url: string, what: string) => {
    assert.equal(handOut(P, url), false, `${what}: the hand-out skips the number`);
    const pg = await currentPage();
    assert.deepEqual(IP.reserveInfoPagePassUse(db, P, "", "ahj", { passId: pg.passId, where: url }), [], `${what}: the admission skips it too`);
    pg.uses++;
  };
  const stub = (filing: unknown, resultUrls: string[]) => ({
    webLookup: async () => ({ text: JSON.stringify({ filing, program: { value: null, notFound: "n/a" } }), groundedSearches: 2, stopReason: "end_turn", resultUrls, pagesRead: 0, fetchedUrls: [] }),
  }) as never;
  const lookupThrough = (utility: string, filing: unknown, seen: string[]) => ufl.runUtilityFilingLookup(db, stub(filing, seen), { state: "OR", utility, force: true });
  /** A lookup written through the real door, its stored filing checked (a quote that does not name the
   *  filing is silently "not found" — every case below would then count for the wrong reason). */
  const lookupNaming = async (utility: string, filing: { value: { name: string; url: string | null }; sourceUrl: string; quote: string }, seen: string[], expect: { url?: string | null; droppedUrls?: string[] } = {}) => {
    const run = await lookupThrough(utility, filing, seen);
    assert.equal(run.saved, true, `${utility}: ${run.reason}`);
    assert.equal(run.lookup?.filing.value?.name, filing.value.name, `precondition (${utility}): the lookup kept the name — ${JSON.stringify(run.lookup?.filing)}`);
    assert.equal(run.lookup?.filing.value?.url ?? null, expect.url ?? null, `precondition (${utility}): the kept URL — ${JSON.stringify(run.lookup?.filing)}`);
    assert.deepEqual(run.lookup?.filing.droppedUrls, expect.droppedUrls, `precondition (${utility}): the dropped URLs — ${JSON.stringify(run.lookup?.filing)}`);
    return run;
  };
  const project = (utility: string, nemUrl = "") => { const P = fx.newProject({ utility }); nemTarget(P, nemUrl); return P; };
  const research = (o: { portalName?: string; portalPlatform?: string; portalUrl?: string; submissionMethod?: string }) => ({
    provider: "stub" as const, portalName: o.portalName ?? "", portalPlatform: o.portalPlatform ?? "", portalUrl: o.portalUrl ?? "", submissionMethod: o.submissionMethod ?? "",
    requiredDocuments: [], smartInverterSettings: "", meterAggregation: "", acDisconnectRule: "", exportLimitNote: "",
    commonCorrections: [], tips: [], submissionSteps: [], confidence: "medium" as const, needsHumanVerification: true, notes: "", webGrounded: true,
  });
  const rowOf = (utility: string) => {
    const rows = db.query<Record<string, unknown>>("SELECT portal_url, portal_name, portal_platform, submission_method, notes, verified_at FROM permit_utility_knowledge WHERE utility = ? AND (ahj IS NULL OR ahj = '')", [utility]);
    assert.equal(rows.length, 1, `precondition (${utility}): one KB row — ${JSON.stringify(rows)}`);
    return rows[0];
  };
  const verifiedBy = "synthetic.reviewer@example.com";

  // ══ BLOCKER 1: (3b) READS THE FILING'S NAME ONLY; NO EXEMPTION FOR A KB ROW'S PORTAL NAME, THE QUOTE
  // OR A DROPPED URL. Each lookup through runUtilityFilingLookup, beside a KB row on PowerClerk.
  // (3b) ITSELF: a plain-name lookup, url null.
  kbRow("kb-r5-cv", "Cuthbert Electric", tenantOf("Cuthbert Electric"));
  const cvSrc = "https://www.cuthbert-electric.example.com/solar";
  await lookupNaming("Cuthbert Electric", { value: { name: "Cedarvale Online Services", url: null }, sourceUrl: cvSrc, quote: "Apply through Cedarvale Online Services." }, [cvSrc]);
  await counts(project("Cuthbert Electric"), permitUrl, "B1 (3b) a plain-name lookup with no URL");
  // THE MOVED-PORTAL MUNI: a stale row still calls the old tenant "Larkspur Solar Portal"; the lookup
  // names it, url null, quoting that it is now part of the city's online services. Seeded, from AI
  // research, and a name equal only after normalising.
  const larkCity = "https://onlineservices.larkspur.gov/portal";
  const larkLanding = "https://www.larkspur.gov/permits/apply-online";
  kbRow("kb-r5-lark", "Larkspur Municipal Utilities", tenantOf("Larkspur Municipal Utilities"), { name: "Larkspur Solar Portal" });
  const larkSrc = "https://www.larkspur-utilities.example.com/solar"; // off the city hosts: only (3b) decides there
  await lookupNaming("Larkspur Municipal Utilities", { value: { name: "Larkspur Solar Portal", url: null }, sourceUrl: larkSrc, quote: "The Larkspur Solar Portal is now part of the City of Larkspur Online Services." }, [larkSrc]);
  await counts(project("Larkspur Municipal Utilities"), larkCity, "B1 the moved-portal muni (seeded row), on the city portal");
  await counts(project("Larkspur Municipal Utilities"), larkLanding, "B1 the moved-portal muni (seeded row), on its landing host");
  kb.saveResearchedUtilityProfile(db, { state: "OR", utility: "Lindley Municipal Utilities" }, research({ portalName: "Lindley Solar Portal", portalPlatform: "PowerClerk", portalUrl: tenantOf("Lindley Municipal Utilities"), submissionMethod: "Online portal" }));
  assert.equal(rowOf("Lindley Municipal Utilities").portal_url, tenantOf("Lindley Municipal Utilities"), "precondition: the researched row kept its tenant URL");
  const lindSrc = "https://www.lindley-utilities.example.com/solar";
  await lookupNaming("Lindley Municipal Utilities", { value: { name: "Lindley Solar Portal", url: null }, sourceUrl: lindSrc, quote: "The Lindley Solar Portal is now part of the City of Lindley Online Services." }, [lindSrc]);
  await counts(project("Lindley Municipal Utilities"), permitUrl, "B1 the moved-portal muni (a researched row)");
  kbRow("kb-r5-lock", "Lockwood Municipal Utilities", tenantOf("Lockwood Municipal Utilities"), { name: "Lockwood Solar Portal" });
  const lockSrc = "https://www.lockwood-utilities.example.com/solar";
  await lookupNaming("Lockwood Municipal Utilities", { value: { name: "LOCKWOOD SOLAR-PORTAL", url: null }, sourceUrl: lockSrc, quote: "The Lockwood Solar-Portal moved to the City of Lockwood Online Services." }, [lockSrc]);
  await counts(project("Lockwood Municipal Utilities"), permitUrl, "B1 the moved-portal muni (a name equal only after normalising)");
  // THE QUOTE IS NOT READ FOR THE EXEMPTION: a migration quote, and a quote naming PowerClerk for
  // something else — the pass OFF the lookup's source host.
  kbRow("kb-r5-mar", "Marrow Electric", tenantOf("Marrow Electric"));
  const marSrc = "https://www.marrow-electric.example.com/solar";
  await lookupNaming("Marrow Electric", { value: { name: "Marrow Build + Connect", url: null }, sourceUrl: marSrc, quote: "Apply through Marrow Build + Connect; Marrow no longer accepts applications on PowerClerk." }, [marSrc]);
  await counts(project("Marrow Electric"), permitUrl, "B1 a migration quote naming PowerClerk");
  kbRow("kb-r5-kes", "Kestrel Electric", tenantOf("Kestrel Electric"));
  const kesSrc = "https://www.kestrel-electric.example.com/solar";
  await lookupNaming("Kestrel Electric", { value: { name: "City of Kestrel Online Services", url: null }, sourceUrl: kesSrc, quote: "Apply through the City of Kestrel Online Services. Rebates are applied for on PowerClerk." }, [kesSrc]);
  await counts(project("Kestrel Electric"), permitUrl, "B1 a quote naming PowerClerk for rebates");
  // A DROPPED URL ONLY ADDS CAUTION: another tenant's PowerClerk URL the search never returned, and an
  // attested PDF on a utility domain (eweb.org) the door dropped as an information page.
  kbRow("kb-r5-ot", "Ottery Electric", tenantOf("Ottery Electric"));
  const otSrc = "https://www.ottery-electric.example.com/solar";
  const otherTenant = "https://otherborough.powerclerk.com/MvcAccount/Login";
  await lookupNaming("Ottery Electric", { value: { name: "Cedarvale Online Services", url: otherTenant }, sourceUrl: otSrc, quote: "Apply through Cedarvale Online Services." }, [otSrc], { droppedUrls: [otherTenant] });
  await counts(project("Ottery Electric"), permitUrl, "B1 a dropped other-tenant PowerClerk URL");
  kbRow("kb-r5-ew", "Ewell Water And Electric", tenantOf("Ewell Water And Electric"));
  const ewSrc = "https://www.ewell-water.example.com/solar";
  const ewPdf = "https://www.eweb.org/documents/interconnection-application.pdf";
  assert.ok(isUtilityPlatformUrl(ewPdf) && isInformationalPageUrl(ewPdf), "precondition: the PDF is on a utility domain and is an information page");
  await lookupNaming("Ewell Water And Electric", { value: { name: "Ewell Customer Generation Application", url: ewPdf }, sourceUrl: ewSrc, quote: "Download the Ewell Customer Generation Application." }, [ewSrc, ewPdf], { droppedUrls: [ewPdf] });
  await counts(project("Ewell Water And Electric"), permitUrl, "B1 a dropped attested eweb.org PDF");
  // STAY SKIPPED: the tenant attested and kept; a filing name that says PowerClerk.
  kbRow("kb-r5-tk", "Tamworth Electric", tenantOf("Tamworth Electric"));
  const tkSrc = "https://www.tamworth-electric.example.com/solar";
  await lookupNaming("Tamworth Electric", { value: { name: "Tamworth Customer Generation Portal", url: tenantOf("Tamworth Electric") }, sourceUrl: tkSrc, quote: "Apply through the Tamworth Customer Generation Portal." }, [tkSrc, tenantOf("Tamworth Electric")], { url: tenantOf("Tamworth Electric") });
  await skipped(project("Tamworth Electric"), permitUrl, "B1 the tenant attested and kept");
  kbRow("kb-r5-np", "Nettleton Electric", tenantOf("Nettleton Electric"));
  const npSrc = "https://www.nettleton-electric.example.com/solar";
  await lookupNaming("Nettleton Electric", { value: { name: "Nettleton PowerClerk Portal", url: null }, sourceUrl: npSrc, quote: "Apply through the Nettleton PowerClerk Portal." }, [npSrc]);
  await skipped(project("Nettleton Electric"), permitUrl, "B1 a filing name that says PowerClerk");
  // A NON-PLATFORM URL THE LOOKUP NAMES COUNTS OFF ITS HOST (the nit): one in the quote beside
  // PowerClerk (the pass on another host), and one the door dropped (the pass on the city's Accela).
  const cityApply = "https://www.cedarvale.gov/utilities/interconnection/apply";
  assert.equal(isInformationalPageUrl(cityApply), false, "precondition: the city page is no information page");
  kbRow("kb-r5-qc", "Quenby Electric", tenantOf("Quenby Electric"));
  const qcSrc = "https://www.quenby-electric.example.com/solar";
  await lookupNaming("Quenby Electric", { value: { name: "PowerClerk", url: null }, sourceUrl: qcSrc, quote: "Apply on PowerClerk; customers inside city limits start at www.cedarvale.gov/utilities/interconnection/apply." }, [qcSrc]);
  await counts(project("Quenby Electric"), permitUrl, "a city page in the lookup's quote, the pass on another host");
  kbRow("kb-r5-dc", "Dorrington Electric", tenantOf("Dorrington Electric"));
  const dcSrc = "https://www.dorrington-electric.example.com/solar";
  await lookupNaming("Dorrington Electric", { value: { name: "PowerClerk", url: cityApply }, sourceUrl: dcSrc, quote: "Dorrington Electric applications are submitted on PowerClerk." }, [dcSrc, cityApply], { droppedUrls: [cityApply] });
  await counts(project("Dorrington Electric"), acaCedar, "a dropped city URL, the pass on the city's Accela tenant");

  // ══ BLOCKER 2: FAILED, PAUSED AND REFUSED LEARNS NEVER VOUCH. Each learn through the real
  // autoLearnPortal (the learner stubbed) on project A; the NEM number judged on project B.
  const learnOn = async (utility: string, portalUrl: string, result: Record<string, unknown>) => {
    const A = fx.newProject({ utility });
    scripted = [() => ({ ok: false, portalName: "stub", steps: [], reviewScreen: { fields: [], bodyTextSnippet: "" }, finalSubmitRecorded: false, pageCount: 2, pauseReason: null, message: "stub learn", ...result })];
    await autoLearn.autoLearnPortal(db, A, { scope: "utility", portalUrl, createdBy: "operator" }).catch(() => null);
    const rows = db.query<Record<string, unknown>>("SELECT id, status, flag_reason, portal_url FROM portal_recipes WHERE scope_type = 'utility' AND utility = ?", [utility]);
    assert.equal(rows.length, 1, `precondition (${utility}): the learn wrote one utility recipe — ${JSON.stringify(rows)}`);
    assert.equal(rows[0].portal_url, portalUrl, `precondition (${utility}): on the tenant`);
    return rows[0];
  };
  const cityEnergov = "https://cedarvaleor-energovweb.tylerhost.net/apps/selfservice";
  const refused = await learnOn("Dixon Municipal Power", tenantOf("Dixon Municipal Power"), { notServed: "This address is not in our service territory.", notServedBasis: "no-address-list" });
  assert.ok(isNotServedRecipe(refused) && refused.status === "needs_rerecord", `precondition: a refused stub — ${JSON.stringify(refused)}`);
  await counts(project("Dixon Municipal Power"), acaCedar, "B2 a refused stub (not served) on the city's Accela");
  await counts(project("Dixon Municipal Power"), cityLanding, "B2 a refused stub, on the city landing page");
  const failed = await learnOn("Garfield Municipal Light", tenantOf("Garfield Municipal Light"), { message: "The portal did not load." });
  assert.equal(failed.status, "needs_rerecord", `precondition: a failed stub — ${JSON.stringify(failed)}`);
  await counts(project("Garfield Municipal Light"), cityEnergov, "B2 a failed stub, on the city's EnerGov");
  const paused = await learnOn("Pickering Municipal Power", tenantOf("Pickering Municipal Power"), { pauseReason: "mfa_captcha", message: "A challenge appeared.", steps: [{ action: "goto", value: tenantOf("Pickering Municipal Power") }] });
  assert.equal(paused.status, "recording", `precondition: a paused stub — ${JSON.stringify(paused)}`);
  await counts(project("Pickering Municipal Power"), acaCedar, "B2 a paused stub");
  // THE LOOKUP PLUS A FAILED STUB (it undid round 3's item 4): a PowerClerk-only lookup counts alone,
  // and still counts once a learn on that tenant failed.
  const hdSrc = "https://www.halden-electric.example.com/solar/contractors";
  await lookupNaming("Halden Electric", { value: { name: "Halden PowerClerk", url: tenantOf("Halden Electric") }, sourceUrl: hdSrc, quote: "Contractors submit the interconnection application through Halden PowerClerk." }, [hdSrc, tenantOf("Halden Electric")], { url: tenantOf("Halden Electric") });
  await counts(project("Halden Electric"), permitUrl, "B2 the lookup alone");
  await learnOn("Halden Electric", tenantOf("Halden Electric"), { message: "The portal did not load." });
  await counts(project("Halden Electric"), permitUrl, "B2 the lookup plus a failed stub on its tenant");
  // A VERIFIED ROW NAMING THE CITY'S INTERCONNECTION PDF, plus a refused stub.
  const ivPdf = "https://www.ivybridge.gov/files/interconnection-application.pdf";
  assert.equal(isInformationalPageUrl(ivPdf), true, "precondition: the PDF is an information page");
  kbRow("kb-r5-iv", "Ivybridge Light", ivPdf, { verified: true });
  await learnOn("Ivybridge Light", tenantOf("Ivybridge Light"), { notServed: "No service at this address.", notServedBasis: "no-address-list" });
  await counts(project("Ivybridge Light"), acaCedar, "B2 a verified row naming the city's PDF plus a refused stub");
  // A COMPLETE RECIPE vouches (skipped), with a NEM row kept on the tenant too; refused, it no longer
  // does — and a refused row re-promoted WITH ITS FLAG (savePortalRecipeSteps keeps flag_reason) still
  // does not (both checks are kept).
  const JS = "Jessop Electric";
  const jsRec = fx.recipes.startPortalRecording(db, { scopeType: "utility", state: "OR", utility: JS, portalUrl: tenantOf(JS), portalPlatform: "powerclerk", createdBy: "test" });
  fx.recipes.savePortalRecipeSteps(db, jsRec.id, [...fx.fills(3), fx.REVIEW], { status: "complete", notes: "Auto-learned and verified (high confidence)." });
  await skipped(project(JS), acaCedar, "B2 a complete recipe vouches");
  await skipped(project(JS, tenantOf(JS)), acaCedar, "B2 a complete recipe, the NEM row kept on the tenant");
  recordPortalNotServed(db, { scopeType: "utility", state: "OR", utility: JS, portalUrl: tenantOf(JS), quote: "This address is not served.", recipeId: jsRec.id });
  assert.equal(fx.recipeRow(jsRec.id).status, "needs_rerecord", "precondition: the refusal demoted it");
  await counts(project(JS), acaCedar, "B2 a refused (demoted) recipe");
  fx.recipes.savePortalRecipeSteps(db, jsRec.id, [...fx.fills(3), fx.REVIEW], { status: "complete" });
  assert.ok(fx.recipeRow(jsRec.id).status === "complete" && isNotServedRecipe(fx.recipeRow(jsRec.id)), "precondition: complete again, the refusal flag kept");
  await counts(project(JS), acaCedar, "B2 a recipe re-promoted with its refusal flag");
  // …and a recipe that does NOT vouch still adds caution: a failed stub on the city's own portal
  // beside a PowerClerk-only KB row counts, off that host (every portal the utility names must be a
  // platform, vouching or not).
  const KS = "Kingston Electric";
  kbRow("kb-r5-ks", KS, tenantOf(KS));
  const ksRec = fx.recipes.startPortalRecording(db, { scopeType: "utility", state: "OR", utility: KS, portalUrl: "https://permits.kingstoncity.gov/interconnection", portalPlatform: "", createdBy: "test" });
  fx.recipes.savePortalRecipeSteps(db, ksRec.id, [], { status: "needs_rerecord", notes: "Auto-learn could not complete: synthetic." });
  assert.equal(fx.recipeRow(ksRec.id).status, "needs_rerecord", "precondition: a failed stub on the city portal");
  await counts(project(KS), acaCedar, "B2 a failed stub on a city portal still counts the number");

  // ══ SHOULD-FIX 1: A PERSON'S VERIFY ON THE REAL MERGE. Each row seeded under knowledgeProfileKey by
  // research (or the reference import), then saveVerifiedUtilityProfile with the URL left blank: the
  // stale tenant URL, research's platform and method stay on the row.
  const seedResearched = (utility: string, o: { portalName?: string; portalPlatform?: string; submissionMethod?: string } = {}) => {
    kb.saveResearchedUtilityProfile(db, { state: "OR", utility }, research({ portalName: "Garnet Interconnection Portal", portalPlatform: "PowerClerk", submissionMethod: "online portal", ...o, portalUrl: tenantOf(utility) }));
    return rowOf(utility);
  };
  // THE NAME ONLY.
  seedResearched("Abbotsley Electric");
  kb.saveVerifiedUtilityProfile(db, { state: "OR", utility: "Abbotsley Electric", portalName: "Cedarvale Build + Connect", portalUrl: "", verifiedBy });
  const ab = rowOf("Abbotsley Electric");
  assert.deepEqual([ab.portal_url, ab.portal_name, ab.portal_platform, ab.submission_method, !!ab.verified_at], [tenantOf("Abbotsley Electric"), "Cedarvale Build + Connect", "PowerClerk", "online portal", true], "precondition: the real merge");
  await counts(project("Abbotsley Electric"), permitUrl, "S1 a verify naming the city's portal, the URL left blank");
  await counts(project("Abbotsley Electric"), cityLanding, "S1 …on a city landing host");
  // …the same over a REFERENCE-IMPORT seed.
  kb.importSeededUtilityKnowledge(db, { state: "OR", utility: "Ashwell Electric", portalName: "Ashwell PowerClerk", portalUrl: tenantOf("Ashwell Electric"), notes: "Contact: interconnection desk", sourceLabel: "synthetic reference list" });
  kb.saveVerifiedUtilityProfile(db, { state: "OR", utility: "Ashwell Electric", portalName: "Cedarvale Build + Connect", portalUrl: "", verifiedBy });
  assert.equal(rowOf("Ashwell Electric").portal_url, tenantOf("Ashwell Electric"), "precondition: the imported tenant URL kept");
  await counts(project("Ashwell Electric"), permitUrl, "S1 a verify naming the city's portal over an imported row");
  // A METHOD ONLY, IN PLAIN WORDS.
  seedResearched("Barnack Electric", { portalName: "PowerClerk" });
  kb.saveVerifiedUtilityProfile(db, { state: "OR", utility: "Barnack Electric", submissionMethod: "Through Cedarvale Build + Connect", portalUrl: "", verifiedBy });
  assert.equal(rowOf("Barnack Electric").portal_name, "PowerClerk", "precondition: research's name (a platform) stays");
  await counts(project("Barnack Electric"), permitUrl, "S1 a verify typing only a method in plain words");
  // THE NAME PLUS A LOOKUP NAMING THE SAME PORTAL, url null — the lookup first (it counts alone: the
  // no-verify control), then the verify; and the verify first.
  seedResearched("Cottenham Electric");
  const ctSrc = "https://www.cottenham-electric.example.com/solar";
  await lookupNaming("Cottenham Electric", { value: { name: "Cedarvale Build + Connect", url: null }, sourceUrl: ctSrc, quote: "Apply through Cedarvale Build + Connect." }, [ctSrc]);
  await counts(project("Cottenham Electric"), permitUrl, "S1 control: the lookup alone, no verify");
  kb.saveVerifiedUtilityProfile(db, { state: "OR", utility: "Cottenham Electric", portalName: "Cedarvale Build + Connect", portalUrl: "", verifiedBy });
  await counts(project("Cottenham Electric"), permitUrl, "S1 the lookup, then a verify naming the same portal");
  seedResearched("Dullingham Electric");
  kb.saveVerifiedUtilityProfile(db, { state: "OR", utility: "Dullingham Electric", portalName: "Cedarvale Build + Connect", portalUrl: "", verifiedBy });
  const dlSrc = "https://www.dullingham-electric.example.com/solar";
  await lookupNaming("Dullingham Electric", { value: { name: "Cedarvale Build + Connect", url: null }, sourceUrl: dlSrc, quote: "Apply through Cedarvale Build + Connect." }, [dlSrc]);
  await counts(project("Dullingham Electric"), permitUrl, "S1 a verify naming the portal, then the lookup");
  // STAY SKIPPED: a verify that names the platform itself (it stands rule 2 down — research's
  // "Garnet Interconnection Portal" name stays on the row); a genuine verify of a non-registry
  // PowerClerk utility; a verify that leaves research's method on the row (only the verify's own
  // method is the person's), in research's plain "online portal" and in words that would count.
  seedResearched("Elsworth Electric", { portalPlatform: "" });
  kb.saveVerifiedUtilityProfile(db, { state: "OR", utility: "Elsworth Electric", portalPlatform: "PowerClerk", portalUrl: "", verifiedBy });
  assert.deepEqual([rowOf("Elsworth Electric").portal_name, rowOf("Elsworth Electric").portal_platform], ["Garnet Interconnection Portal", "PowerClerk"], "precondition");
  await skipped(project("Elsworth Electric"), permitUrl, "S1 a verify naming PowerClerk stands rule 2 down");
  seedResearched("Fulbourn Electric");
  kb.saveVerifiedUtilityProfile(db, { state: "OR", utility: "Fulbourn Electric", portalName: "Fulbourn PowerClerk", submissionMethod: "Online portal", portalUrl: "", verifiedBy });
  await skipped(project("Fulbourn Electric"), permitUrl, "S1 a genuine verify of a non-registry PowerClerk utility");
  seedResearched("Grantchester Electric", { portalName: "PowerClerk" });
  kb.saveVerifiedUtilityProfile(db, { state: "OR", utility: "Grantchester Electric", smartInverterSettings: "Yes for UL 1741-SB inverters", portalUrl: "", verifiedBy });
  assert.equal(rowOf("Grantchester Electric").submission_method, "online portal", "precondition: research's method stays on the row");
  await skipped(project("Grantchester Electric"), permitUrl, "S1 a verify that leaves research's \"online portal\" method");
  seedResearched("Haslingfield Electric", { portalName: "PowerClerk", submissionMethod: "Online application on the utility's interconnection portal" });
  kb.saveVerifiedUtilityProfile(db, { state: "OR", utility: "Haslingfield Electric", smartInverterSettings: "Yes for UL 1741-SB inverters", portalUrl: "", verifiedBy });
  assert.equal(rowOf("Haslingfield Electric").submission_method, "Online application on the utility's interconnection portal", "precondition: research's method stays on the row");
  await skipped(project("Haslingfield Electric"), permitUrl, "S1 a verify that leaves research's method in words that name no platform");
  // A BARE CHANNEL WORD the verify typed is no evidence against the platform.
  seedResearched("Histon Electric", { portalName: "PowerClerk" });
  kb.saveVerifiedUtilityProfile(db, { state: "OR", utility: "Histon Electric", submissionMethod: "Email", portalUrl: "", verifiedBy });
  await skipped(project("Histon Electric"), permitUrl, "S1 a verify typing a bare channel word");

  // ══ SHOULD-FIX 2: RULE (1) READS THE ROW'S SUBMISSION NOTES. A researched PowerClerk row, then the
  // reference import adds its "Submit instructions:" (to the end of its segment, whatever labels its
  // value holds); research's own "Submission:" sentence read up to the label research writes next.
  const instructions: Array<[string, string]> = [
    ["Impington Light", "Submit through the City of Impington Accela Citizen Access portal"],
    ["Mallow Light", "Two paths. Inside Mallow city limits: apply through the City of Mallow Accela Citizen Access; elsewhere use PowerClerk."],
    ["Melbourn Light", "Step 1: obtain the electrical permit. Step 2: submit the interconnection application on the city's Accela portal."],
  ];
  for (const [utility, text] of instructions) {
    seedResearched(utility, { portalName: "PowerClerk" });
    kb.importSeededUtilityKnowledge(db, { state: "OR", utility, notes: `Submit instructions: ${text} | Contact: interconnection desk`, sourceLabel: "synthetic reference list" });
    assert.ok(String(rowOf(utility).notes).includes(`Submit instructions: ${text}`), `precondition: the import merged its segment (${utility})`);
    await counts(project(utility), permitUrl, `S2 submit instructions: ${text.slice(0, 40)}`);
  }
  seedResearched("Orwell Light", { portalName: "PowerClerk", submissionMethod: "Inside Orwell city limits: apply through the City of Orwell Accela Citizen Access" });
  kb.saveVerifiedUtilityProfile(db, { state: "OR", utility: "Orwell Light", submissionMethod: "Online portal", portalUrl: "", verifiedBy });
  assert.equal(rowOf("Orwell Light").submission_method, "Online portal", "precondition: the verify replaced the method column; research's sentence is only in the notes");
  await counts(project("Orwell Light"), permitUrl, "S2 research's Submission sentence, read past a label inside it");
  // NOT FOR A TENANT KNOWN BY HEART: Pacific Power's instructions name the permit office as a
  // prerequisite — Portland's pass stays (and stays for every later check in this file).
  const ppText = "Once the local permit office issues the electrical permit, submit the application on the Pacific Power Customer Generation Portal.";
  assert.ok(namedPermitPlatforms(ppText).length, "precondition: the prerequisite wording names a permit office");
  kb.importSeededUtilityKnowledge(db, { state: "OR", utility: "Pacific Power", notes: `Submit instructions: ${ppText}`, sourceLabel: "synthetic reference list" });
  assert.ok(String(rowOf("Pacific Power").notes).includes(ppText), "precondition: the instructions are on Pacific Power's row");
  await skipped(project("Pacific Power"), devhub, "S2 Pacific Power's instructions are not read (known tenant)");

  // ══ SHOULD-FIX 3: A SCHEME-LESS NEM URL IS READ BY ITS PARSED HOST (markTrackSubmitted stores the
  // tracking URL verbatim). The fixture's PGE names only its PowerClerk tenant.
  const rawTrack = "status.cedarvale.gov/track?src=exampleplatformm.powerclerk.com";
  assert.equal(isUtilityPlatformUrl(rawTrack), true, "precondition: the launch predicate reads the raw string as a platform");
  const PT = fx.newProject();
  markTrackSubmitted(db, getProjectDetail(db, PT).project, "nem", { applicationNumber: "APP-552090", trackingUrl: rawTrack });
  assert.ok(db.query<Record<string, unknown>>("SELECT tracking_url FROM permit_check_targets WHERE project_id = ?", [PT]).some((r) => r.tracking_url === rawTrack), "precondition: stored verbatim");
  await counts(PT, permitUrl, "S3 a scheme-less city tracking URL that mentions a PowerClerk host");
  const PT2 = fx.newProject();
  markTrackSubmitted(db, getProjectDetail(db, PT2).project, "nem", { applicationNumber: "APP-552091", trackingUrl: "pgenm.powerclerk.com/MvcAccount/Login" });
  await skipped(PT2, permitUrl, "S3 a scheme-less bare tenant, skipped like its https form");

  // ══ SHOULD-FIX 4: THE FOUR UNPINNED LINES. A verified portal_url through the KB route's verify (on
  // its own key) beside a seeded PowerClerk row; and a SEEDED twin (the verified-row fallback below
  // would hide a revert on a verified row).
  const beside = (utility: string) => kbRow(`kb-r5-pc-${utility}`, utility, tenantOf(utility));
  for (const [utility, url] of [
    ["Kelshall Electric", "[City portal](https://permits.cedarvale.gov/apply)"], // portalUrlsInText of the URL itself
    ["Kneesworth Electric", "nem@cedarvale.gov"],
    ["Litlington Electric", "(permits.cedarvale.online/apply),"],                // the wrapper strip
    ["Longstowe Electric", "<permits.cedarvale.online>"],
  ] as const) {
    beside(utility);
    kb.saveVerifiedUtilityProfile(db, { state: "OR", utility, portalUrl: url, verifiedBy });
    await counts(project(utility), permitUrl, `S4 a verified portal_url ${url}`);
    const twin = `${utility.split(" ")[0]}by Power`;
    beside(twin);
    kbRow(`kb-r5-twin-${twin}`, twin, url);
    await counts(project(twin), permitUrl, `S4 a seeded portal_url ${url}`);
  }
  // A FUZZY ROW'S INFORMATION PAGE on the host in question (the guard reads every URL, unfiltered).
  const FW = "Fenstanton Electric";
  beside(FW);
  kbRow("kb-r5-fw-kin", `${FW} Cooperative`, "https://www.cedarvale.gov/utilities/net-metering-resources");
  assert.ok(sameEntity("OR", FW, "OR", `${FW} Cooperative`), "precondition: a fuzzy match");
  await counts(project(FW), cityLanding, "S4 a fuzzy row's information page on the host in question");
  await skipped(project(FW), permitUrl, "S4 …off that host it is no portal claim");
  // A RAW PAYLOAD WHOSE droppedUrls IS A STRING — and the lookup's other unknown shapes (the nit): a
  // string or list filing, no filing at all, a list value, a number where a string goes, a list payload.
  // The writer's own not-found shape stays what it was (no evidence either way: skipped).
  const shapes: Array<[string, unknown]> = [
    ["droppedUrls a string", { filing: { value: { name: "PowerClerk", url: null }, sourceUrl: "", quote: "", droppedUrls: "https://permits.cedarvale.gov/apply" } }],
    ["droppedUrls holding a number", { filing: { value: { name: "PowerClerk", url: null }, sourceUrl: "", quote: "", droppedUrls: [42] } }],
    ["a string filing", { filing: "PowerClerk" }],
    ["a list filing", { filing: [{ value: { name: "PowerClerk", url: null } }] }],
    ["no filing at all", {}],
    ["a list value", { filing: { value: [{ name: "PowerClerk" }], sourceUrl: "", quote: "" } }],
    ["a number for the url", { filing: { value: { name: "PowerClerk", url: 7 }, sourceUrl: "", quote: "" } }],
    ["a list payload", [{ filing: { value: null } }]],
  ];
  for (const [i, [what, payload]] of shapes.entries()) {
    const utility = `Shape ${String.fromCharCode(65 + i)} Electric`;
    beside(utility);
    db.run("INSERT INTO utility_filing_lookups (profile_key, state, utility, confidence, payload_json, looked_up_at, updated_at) VALUES (?, 'OR', ?, 'seeded', ?, ?, ?)",
      [ufl.utilityFilingKey("OR", utility), utility, JSON.stringify(payload), at, at]);
    await counts(project(utility), permitUrl, `nit: a lookup of an unknown shape — ${what}`);
  }
  const nf = "Shape Notfound Electric";
  beside(nf);
  db.run("INSERT INTO utility_filing_lookups (profile_key, state, utility, confidence, payload_json, looked_up_at, updated_at) VALUES (?, 'OR', ?, 'seeded', ?, ?, ?)",
    [ufl.utilityFilingKey("OR", nf), nf, JSON.stringify({ filing: { value: null, sourceUrl: "", quote: "", origin: "lookup", notFound: "no source stated the filing location" } }), at, at]);
  await skipped(project(nf), permitUrl, "nit: the writer's own not-found shape is no evidence either way");

  // ══ THE NIT: ODD URL SPELLINGS ARE READ (seeded, so only the parse decides) — a scheme-less IPv4,
  // smart quotes, a trailing-dot host; and a person's verified portal_url that yields no URL counts.
  // Each on a host portalUrlsInText cannot find (it reads only its listed top-level domains), so the
  // parse alone decides: a smart-quoted .gov value was found by it anyway, and its pin stayed green
  // with the smart-quote strip gone (kill N-smart).
  for (const [utility, url] of [
    ["Quy Electric", "10.20.30.40/apply"],
    ["Rampton Electric", "“https://permits.cedarvale.online/apply”"],
    ["Sawston Electric", "permits.cedarvale.online./apply"],
  ] as const) {
    beside(utility);
    kbRow(`kb-r5-odd-${utility}`, utility, url);
    await counts(project(utility), permitUrl, `nit: a seeded portal_url ${url}`);
  }
  beside("Toft Electric");
  kb.saveVerifiedUtilityProfile(db, { state: "OR", utility: "Toft Electric", portalUrl: "see the city's own site", verifiedBy });
  await counts(project("Toft Electric"), permitUrl, "nit: a verified portal_url that yields no URL");

  // ══ ROUND 1'S THIS-HOST EXCEPTION, ALONE. Its kill (K-c) went green once round 2's S3 let a NEM
  // row's own off-platform URL decide, so every earlier pin of it was decided twice. Here only the
  // exception decides: a permit number on a LEGACY row recorded on the very platform host the
  // utility-side pass is on (the door refuses that URL today, refuseUtilityUrlOnPermitTarget; an
  // older row or a raw write holds it). Every portal in question is a platform.
  const pgeHost = "https://pgenm.powerclerk.com/MvcAccount/Login";
  const LH = fx.newProject();
  db.run("INSERT INTO permit_check_targets (id, project_id, portal_url, application_number, target_type, permit_type, created_at, updated_at) VALUES (?, ?, ?, 'BLD-2026-881', 'permit', 'building', ?, ?)",
    [`r5-lh-${LH}`, LH, "https://pgenm.powerclerk.com/Projects/881", at, at]);
  assert.equal(IP.infoPagePriorProgress(db, LH, pgeHost, "utility"), true, "K-c: a permit number recorded on this very platform host counts there (the hand-out)");
  const lhAdmit = IP.reserveInfoPagePassUse(db, LH, "", "utility", { passId: (await currentPage()).passId, where: pgeHost });
  assert.ok(lhAdmit.some((x) => /tracked by number/.test(x)), `K-c: …and at the admission — ${JSON.stringify(lhAdmit)}`);
  assert.equal(IP.infoPagePriorProgress(db, LH, "https://pacificorpnetmetering.powerclerk.com/MvcAccount/Login", "utility"), false, "K-c: …and is skipped on another platform host");

  // ══ THE NIT: ONE HUGE VALUE ON ANOTHER UTILITY'S ROW no longer slows every hand-out and admission
  // (round 4 read every row's URLs; 35 s for one hand-out plus one admission on a 120k-character value).
  // (A bare run of letters is the slow shape: portalUrlsInText retries its host pattern at every
  // position. A value that starts with a URL is consumed in one match.)
  kbRow("kb-r5-huge", "Zzyzx Unrelated Power", "a".repeat(120_000));
  const PH = project("Wendy Electric");
  beside("Wendy Electric");
  const t0 = Date.now();
  await skipped(PH, permitUrl, "nit: the hand-out and admission beside a huge unrelated row");
  const ms = Date.now() - t0;
  assert.ok(ms < 5000, `a hand-out plus an admission took ${ms} ms beside a 120k-character value on another utility's row`);
  db.run("DELETE FROM permit_utility_knowledge WHERE id = 'kb-r5-huge'");
});
await check("prior progress (#682): a staged submission (a draft awaiting a person) refuses on neither side; a submitted one refuses on its own side", () => {
  const P = fx.newProject();
  const url = `${ORIGIN}/permits/sfjsp`;
  db.run("INSERT INTO submissions (id, project_id, submission_type, permit_type, status, created_at) VALUES (?, ?, 'portal', 'nem', 'awaiting_human_submit', '2026-10-15')", [`s1-${P}`, P]);
  assert.equal(IP.infoPagePriorProgress(db, P, url, "ahj"), false);
  assert.equal(IP.infoPagePriorProgress(db, P, url, "utility"), false, "#682: a draft is not a filing");
  db.run("INSERT INTO submissions (id, project_id, submission_type, permit_type, status, created_at) VALUES (?, ?, 'portal', 'structural', 'submitted', '2026-10-15')", [`s2-${P}`, P]);
  assert.equal(IP.infoPagePriorProgress(db, P, url, "ahj"), true);
  assert.equal(IP.infoPagePriorProgress(db, P, url, "utility"), false);
});

// ── ROUND 3: PROOF OF PROGRESS, MAY HAVE FILED, V9 ──────────────────────────────────────────────
await check("round 3/4: the learn is handed THIS JOB'S OWN VALUES (key → value) — the homeowner, the street — never a secret, a company constant, a policy default or the company's id (clientId)", async () => {
  const P = fx.newProject();
  await runLearn(P);
  const vals = (handed as LearnInput).infoPageProofValues;
  assert.ok(vals && typeof vals === "object" && !Array.isArray(vals), JSON.stringify(vals));
  const keys = Object.keys(vals!);
  assert.ok(keys.length > 0, JSON.stringify(keys));
  assert.ok(keys.includes("homeownerName"), JSON.stringify(keys));
  assert.ok(keys.some((k) => /street/i.test(k)), JSON.stringify(keys));
  const row = db.get<{ homeowner_name: string; project_address: string; client_id: string }>("SELECT homeowner_name, project_address, client_id FROM projects WHERE id = ?", [P])!;
  assert.equal(vals!.homeownerName, row.homeowner_name, "the value is THIS project's own");
  assert.equal(vals!.street, row.project_address.split(",")[0].trim(), "the street is THIS project's own");
  for (const banned of ["accountNumber", "meterNumber", "numberOfStories", "existingBuildingArea", "systemConfiguration"]) assert.ok(!keys.includes(banned), `${banned} is not this job's own value: ${JSON.stringify(keys)}`);
  assert.ok(!keys.some((k) => /^(installer|company|contractor|license|licence|client)/i.test(k)), `a company constant: ${JSON.stringify(keys)}`);
  // ROUND 4 — THE clientId CASE: the company's id rides in the parser snapshot (a blank project
  // resolves it to ""), so round 3 counted it as one of this job's own values. Nothing the company
  // supplies is: no value handed equals the client's id or any field of its record.
  assert.ok(!keys.includes("clientId"), `clientId is a company constant: ${JSON.stringify(keys)}`);
  const client = db.get<Record<string, unknown>>("SELECT * FROM clients WHERE id = ?", [row.client_id])!;
  const companyValues = new Set(Object.values(client).filter((v) => typeof v === "string" && v.replace(/[^A-Za-z0-9]/g, "").length >= 2).map((v) => String(v).toLowerCase().replace(/[^a-z0-9]/g, "")));
  const leaked = Object.entries(vals!).filter(([, v]) => companyValues.has(v.toLowerCase().replace(/[^a-z0-9]/g, "")));
  assert.deepEqual(leaked, [], `a value of the client record is handed as this job's own: ${JSON.stringify(leaked)}`);
  assert.ok(!Object.values(vals!).some((v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)), "an id is never this job's own value");
});
await check("round 3 (V9): a held result that RECORDED a fill is never a clean hold; neither is one whose steps are unknown — and since #682 the next learn is still handed priorProgress FALSE (nothing was filed)", async () => {
  const clean = { stopReason: "backstop_abort", infoPageCandidate: { observed: { method: "POST" } }, steps: [{ action: "goto" }, { action: "click", note: "application entry: Apply" }, { action: "click", note: "advance: Next" }] };
  assert.equal(IP.isCleanInfoPageHold(clean), true, "the positive control: a held, untouched learn is clean");
  for (const action of ["fill", "select", "check", "uncheck", "upload", "press"]) {
    assert.equal(IP.isCleanInfoPageHold({ ...clean, steps: [...clean.steps.slice(0, 2), { action, note: "Site Address" }, clean.steps[2]] }), false, `a ${action} step`);
  }
  assert.equal(IP.isCleanInfoPageHold({ ...clean, steps: undefined }), false, "unknown steps");
  assert.equal(IP.isCleanInfoPageHold({ ...clean, filledSomething: true }), false, "filledSomething");
  const P = fx.newProject();
  scripted = [() => ({ ...stubLearn(), ...clean, infoPageCandidate: capture(material((m) => { m.title = "V9 Page"; })), steps: [{ action: "goto", value: sfjsp }, { action: "fill", note: "Site Address", value: "x" }] })];
  await runLearn(P);
  await runLearn(P);
  assert.equal(handedOf(handed as LearnInput).priorProgress, false);
});
await check("round 3: an AFTER-CLICK incident (the run entered none of the job's data on the page the verified click led to) WITHDRAWS the pass after ONE project, and EVERY project that used it is warned 'may have filed'", async () => {
  const { P: verifiedOn, passId } = await verifiedPage("May Have Filed Page");
  // Project A passed the page earlier (its run looked fine).
  const A = fx.newProject();
  scripted = [(input) => { input.onInfoPagePassed?.({ passId, where: sfjsp }); return passedResult({ infoPagePassed: [{ passId, where: sfjsp }] }); }];
  await runLearn(A);
  // Project B passes it and the walk reports the proof-of-progress incident.
  const B = fx.newProject();
  const why = ["the run entered none of this job's own data on the page the verified click led to (no fill, select or check bound to a project value) — the run ended first"];
  scripted = [(input) => {
    assert.ok((input.infoPagePasses ?? []).some((e) => e.id === passId), "B was handed the pass");
    input.onInfoPagePassed?.({ passId, where: sfjsp });
    return passedResult({ stopReason: "info_page_incident", message: "STOPPED AFTER A VERIFIED INFORMATION PAGE: …", infoPagePassed: [{ passId, where: sfjsp }], infoPageIncidents: [{ passId, phase: "after", why, where: sfjsp }] });
  }];
  const r = await runLearn(B);
  assert.equal(db.query("SELECT id FROM portal_info_page_passes WHERE id = ?", [passId]).length, 0, "the pass is withdrawn");
  assert.equal(r.status, "failed");
  assert.match(String(r.message), /The verified page may have filed — check the portal for this project \(and 1 other project\(s\) that used this verified page/);
  for (const p of [A, B]) {
    const w = IP.listInfoPageFilingWarnings(db, p);
    assert.equal(w.length, 1, `project ${p === A ? "A" : "B"} is warned`);
    assert.equal(w[0].passId, passId);
    assert.equal(w[0].where, sfjsp);
  }
  assert.equal(IP.listInfoPageFilingWarnings(db, verifiedOn).length, 0, "the project the page was verified on never used it");
  // Project C: the pass is gone — at most ONE project met the changed page.
  const C = fx.newProject();
  await runLearn(C);
  assert.ok(!((handed as LearnInput).infoPagePasses ?? []).some((e) => e.id === passId), "C was handed the withdrawn pass");
  // The pass's knowledge-base entry names both projects — inside their own org only.
  const all = IP.listInfoPagePassFilingWarnings(db, null).find((x) => x.passId === passId);
  assert.deepEqual(all?.projects.map((p) => p.id).sort(), [A, B].sort());
  assert.deepEqual(IP.listInfoPagePassFilingWarnings(db, "org-default").find((x) => x.passId === passId)?.projects.map((p) => p.id).sort(), [A, B].sort());
  // Round 4 (rule 6): another org sees ONLY ITS OWN ROWS — it has none here, so no entry at all.
  const elsewhere = IP.listInfoPagePassFilingWarnings(db, "org-elsewhere").find((x) => x.passId === passId);
  assert.equal(elsewhere, undefined, "another org sees no entry built from our rows");
  assert.ok(!JSON.stringify(IP.listInfoPagePassFilingWarnings(db, "org-elsewhere")).includes(A) && !JSON.stringify(IP.listInfoPagePassFilingWarnings(db, "org-elsewhere")).includes(B));
});
await check("round 3: a BEFORE-click incident (nothing was sent) warns no project", async () => {
  const { P, passId } = await verifiedPage("Before Only Page");
  await runLearn(P, undefined, undefined, [{ passId, phase: "before", why: ["the page's text changed"], where: sfjsp }]);
  assert.equal(fx.audits("portal.info_page_may_have_filed").filter((x) => JSON.parse(x.details).passId === passId).length, 0);
});
await check("round 3: the WITHDRAWAL never depends on the warning — a malformed ledger row, or a warning write that fails, still leaves the pass withdrawn (the failure is named)", async () => {
  // A malformed "passed" row (not JSON) in the ledger: the incident still withdraws, and still warns.
  const one = await verifiedPage("Malformed Ledger Page");
  db.run("INSERT INTO audit_logs (id, project_id, actor_type, actor_name, action, details, created_at) VALUES (?, ?, 'portal_bot', 'x', 'portal.info_page_passed', 'not json {', '2026-10-16')", [`bad-${one.passId}`, one.P]);
  const M = fx.newProject();
  await runLearn(M, undefined, [{ passId: one.passId, where: sfjsp }], [{ passId: one.passId, phase: "after", why: ["x"], where: sfjsp }]);
  assert.equal(db.query("SELECT id FROM portal_info_page_passes WHERE id = ?", [one.passId]).length, 0, "a malformed ledger row kept the pass live");
  assert.equal(IP.listInfoPageFilingWarnings(db, M).length, 1);
  // The warning write itself fails: the pass is withdrawn all the same, and the run says why.
  const two = await verifiedPage("Warn Fails Page");
  db.run("CREATE TEMP TRIGGER r3_warn_fails BEFORE INSERT ON audit_logs WHEN NEW.action = 'portal.info_page_may_have_filed' BEGIN SELECT RAISE(ABORT, 'forced warning failure'); END");
  try {
    const W = fx.newProject();
    const r = await runLearn(W, undefined, [{ passId: two.passId, where: sfjsp }], [{ passId: two.passId, phase: "after", why: ["x"], where: sfjsp }]);
    assert.equal(db.query("SELECT id FROM portal_info_page_passes WHERE id = ?", [two.passId]).length, 0, "a failing warning kept the pass live");
    assert.equal(fx.audits("portal.info_page_pass_incident").filter((x) => JSON.parse(x.details).passId === two.passId && JSON.parse(x.details).withdrawn === true).length, 1);
    assert.match(String(r.message), /may-have-filed warning could not be written/);
  } finally { db.run("DROP TRIGGER IF EXISTS r3_warn_fails"); }
});
await check("round 3: a learn that THREW after using the pass warns the project too (the page after it was never judged)", async () => {
  const { passId } = await verifiedPage("Threw Page");
  const T = fx.newProject();
  scripted = [(input) => { input.onInfoPagePassed?.({ passId, where: sfjsp }); throw new Error("browser crashed"); }];
  await runLearn(T).catch(() => null);
  assert.equal(IP.listInfoPageFilingWarnings(db, T).length, 1);
});

// ── ROUND 4: RULE 6 (X1_xorg) AND THE EXPIRY CAP ─────────────────────────────────────────────────
db.run("INSERT OR IGNORE INTO orgs (id, name, edition, created_at) VALUES ('org-b', 'Org B', 'full', '2026-10-15')");
// An org-b project through the real write path (repository.createProject with its org), from the same
// intake payload the fixture's projects carry (read back from one of them), with its own owner/street.
const orgBProject = (owner: string, street: string): string => {
  const template = fx.newProject();
  const payload = JSON.parse(String(db.get<{ parser_json: string }>("SELECT parser_json FROM projects WHERE id = ?", [template])!.parser_json));
  fx.repo.deleteProject(db, template);
  const id = fx.repo.createProject(db, { ...payload, owner, street } as never, "org-b").project.id;
  assert.equal(db.get<{ org_id: string }>("SELECT org_id FROM projects WHERE id = ?", [id])?.org_id, "org-b");
  return id;
};
const usesThePass = (passId: string) => (input: LearnInput) => { input.onInfoPagePassed?.({ passId, where: sfjsp }); return passedResult({ infoPagePassed: [{ passId, where: sfjsp }] }); };
const incidentOn = (passId: string, why: string[]) => (input: LearnInput) => {
  input.onInfoPagePassed?.({ passId, where: sfjsp });
  return passedResult({ stopReason: "info_page_incident", message: "STOPPED AFTER A VERIFIED INFORMATION PAGE: …", infoPagePassed: [{ passId, where: sfjsp }], infoPageIncidents: [{ passId, phase: "after", why, where: sfjsp }] });
};
// Kept for the auth-on route checks below.
let x1 = { A: "", B: "", A2: "", B2: "", passId: "", passId2: "" };
await check("round 4 (rule 6, X1_xorg): an incident on ANOTHER ORG's project puts only a GENERIC row on ours — no text, no names, no codes, no counts, no time — and each org's KB entry is built from its own rows only (both directions)", async () => {
  // A (org-default) passes the verified page genuinely; B (org-b, homeowner "Jordan Rivera") then
  // meets a receipt quoting B's own data: the incident, whose text names B's homeowner and code.
  const { passId } = await verifiedPage("X1 Xorg Page");
  const A = fx.newProject();
  scripted = [usesThePass(passId)];
  await runLearn(A);
  const B = orgBProject("Jordan Rivera", "777 Orgb Lane");
  const whyB = ["the page after the click says something was sent or received (\"Confirmation: KXQ-PLM-ZRT\")", "the page after the click offers \"Pay intake fee for Jordan Rivera\", a submit-, filing- or pay-worded control"];
  scripted = [incidentOn(passId, whyB)];
  const rB = await runLearn(B);
  assert.equal(db.query("SELECT id FROM portal_info_page_passes WHERE id = ?", [passId]).length, 0, "the pass is withdrawn");
  // A's card: ONE GENERIC row — and nothing of org-b's in A's card or in A's raw audit rows (the
  // project detail returns them).
  const wa = IP.listInfoPageFilingWarnings(db, A);
  assert.equal(wa.length, 1);
  assert.deepEqual({ generic: wa[0].generic, why: wa[0].why, at: wa[0].at, controlLabel: wa[0].controlLabel, passId: wa[0].passId }, { generic: true, why: [], at: "", controlLabel: "", passId });
  const aRaw = JSON.stringify(db.query("SELECT details FROM audit_logs WHERE project_id = ?", [A]));
  for (const leak of ["Jordan Rivera", "KXQ-PLM-ZRT", "777 Orgb", B]) {
    assert.ok(!JSON.stringify(wa).includes(leak), `A's card carries org-b's ${leak}`);
    assert.ok(!aRaw.includes(leak), `A's audit rows carry org-b's ${leak}`);
  }
  // B's own card carries its own incident text; B's run message counts no other org's project.
  const wb = IP.listInfoPageFilingWarnings(db, B);
  assert.equal(wb[0].generic, false);
  assert.ok(wb[0].why.some((w) => /KXQ-PLM-ZRT/.test(w)), JSON.stringify(wb));
  assert.match(String(rB.message), /The verified page may have filed — check the portal for this project\./);
  assert.ok(!/other project/.test(String(rB.message)), `B's message counts another org's project: ${rB.message}`);
  // The KB entry: org-default sees A only, with no time / label from org-b's rows; org-b sees B only.
  const kd = IP.listInfoPagePassFilingWarnings(db, "org-default").find((x) => x.passId === passId);
  assert.deepEqual(kd?.projects.map((p) => p.id), [A]);
  assert.deepEqual({ at: kd?.at, controlLabel: kd?.controlLabel }, { at: "", controlLabel: "" }, "org-default's entry took org-b's incident time / label");
  assert.ok(!JSON.stringify(kd).includes("Jordan Rivera") && !JSON.stringify(kd).includes(B));
  const kb = IP.listInfoPagePassFilingWarnings(db, "org-b").find((x) => x.passId === passId);
  assert.deepEqual(kb?.projects.map((p) => p.id), [B]);
  assert.ok(kb?.at, "org-b's own row dates its own entry");
  assert.ok(!JSON.stringify(kb).includes(A));
  // VICE VERSA: the incident on org-default's project (homeowner "Casey Default"), the use on org-b's.
  const { passId: passId2 } = await verifiedPage("X1 Reverse Page");
  const A2 = orgBProject("Robin Orgb", "888 Orgb Court");
  scripted = [usesThePass(passId2)];
  await runLearn(A2);
  const B2 = fx.newProject();
  scripted = [incidentOn(passId2, ["the page after the click says something was sent or received (\"Confirmation: QQQ-DEF-AAA\")", "the page after the click offers \"Pay intake fee for Casey Default\", a submit-, filing- or pay-worded control"])];
  await runLearn(B2);
  const wa2 = IP.listInfoPageFilingWarnings(db, A2);
  assert.equal(wa2.length, 1);
  assert.equal(wa2[0].generic, true);
  const a2Raw = JSON.stringify(db.query("SELECT details FROM audit_logs WHERE project_id = ?", [A2]));
  for (const leak of ["Casey Default", "QQQ-DEF-AAA", B2]) assert.ok(!JSON.stringify(wa2).includes(leak) && !a2Raw.includes(leak), `org-b's card or rows carry org-default's ${leak}`);
  const kb2 = IP.listInfoPagePassFilingWarnings(db, "org-b").find((x) => x.passId === passId2);
  assert.deepEqual(kb2?.projects.map((p) => p.id), [A2]);
  assert.ok(!JSON.stringify(IP.listInfoPagePassFilingWarnings(db, "org-b")).includes(B2));
  // The superadmin sees every project of both.
  assert.deepEqual(IP.listInfoPagePassFilingWarnings(db, null).find((x) => x.passId === passId)?.projects.map((p) => p.id).sort(), [A, B].sort());
  x1 = { A, B, A2, B2, passId, passId2 };
});
await check("Helm's review of #349 (rule 6): a withdrawal's audit row keeps WHICH candidate and WHEN a person verified only on a project of the verifying project's org — never on another org's project, never on a project-less row", async () => {
  // Verified on org-default; the incident is reported on org-b's project.
  const { passId } = await verifiedPage("Xorg History Page");
  const B = orgBProject("Sam Orgb", "999 Orgb Way");
  scripted = [incidentOn(passId, ["the page after the click shows no application form"])];
  await runLearn(B);
  const row = fx.audits("portal.info_page_pass_incident").find((x) => JSON.parse(x.details).passId === passId);
  assert.ok(row, "the incident row");
  assert.equal(row!.project_id, B);
  const pass = JSON.parse(row!.details).pass;
  assert.equal(pass.origin, ORIGIN, "the shared place is kept");
  assert.ok(!("sourceCandidateId" in pass) && !("verifiedAt" in pass), `org-b's row carries org-default's candidate / verification time: ${JSON.stringify(pass)}`);
  // The positive control: the same incident on another project of the verifying org keeps both.
  const { P: P2, passId: passId2 } = await verifiedPage("Same Org History Page");
  const C = fx.newProject();
  scripted = [incidentOn(passId2, ["the page after the click shows no application form"])];
  await runLearn(C);
  const row2 = fx.audits("portal.info_page_pass_incident").find((x) => JSON.parse(x.details).passId === passId2);
  const pass2 = JSON.parse(row2!.details).pass;
  assert.equal(pass2.sourceCandidateId, String(cand(P2)[0].id), JSON.stringify(pass2));
  assert.ok(String(pass2.verifiedAt).length > 0, JSON.stringify(pass2));
  // A person's withdrawal (no project): neither.
  const { passId: passId3 } = await verifiedPage("Projectless History Page");
  IP.withdrawInfoPagePass(db, passId3, { by: "Wren Withdrawer", userId: "", reason: "the page changed" });
  const row3 = fx.audits("portal.info_page_pass_withdrawn").find((x) => JSON.parse(x.details).passId === passId3);
  assert.equal(row3!.project_id, null);
  const pass3 = JSON.parse(row3!.details).pass;
  assert.ok(!("sourceCandidateId" in pass3) && !("verifiedAt" in pass3), JSON.stringify(pass3));
});
await check("round 4 (rule 6, defense in depth): a may-have-filed row that carries incident text but no stamp of THIS project's org (a round-3 row, or one stamped for another org) is read back GENERIC — on the card and in the KB entry's time and label", async () => {
  const P = fx.newProject();
  for (const [i, org] of [[1, ""], [2, "org-b"]] as const) {
    db.run("INSERT INTO audit_logs (id, project_id, actor_type, actor_name, action, details, created_at) VALUES (?, ?, 'portal_bot', 'network backstop', 'portal.info_page_may_have_filed', ?, '2026-10-16T12:00:00.000Z')",
      [`dd-${i}-${P}`, P, JSON.stringify({ passId: `pass-dd-${i}`, where: sfjsp, controlLabel: "Pay for Jordan Rivera", why: ["Confirmation: KXQ-PLM-ZRT for Jordan Rivera"], ...(org ? { org } : {}) })]);
  }
  const w = IP.listInfoPageFilingWarnings(db, P);
  assert.equal(w.length, 2);
  assert.ok(w.every((x) => x.generic === true && x.why.length === 0 && x.at === "" && x.controlLabel === ""), JSON.stringify(w));
  assert.ok(!JSON.stringify(w).includes("Jordan Rivera") && !JSON.stringify(w).includes("KXQ-PLM-ZRT"));
  const kb = IP.listInfoPagePassFilingWarnings(db, "org-default").filter((x) => /^pass-dd-/.test(x.passId));
  assert.equal(kb.length, 2);
  assert.ok(kb.every((x) => x.at === "" && x.controlLabel === "" && x.projects.some((p) => p.id === P)), JSON.stringify(kb));
});

await check("round 4 (expiry, projects): a verification admits at most 10 DISTINCT projects — the 11th is HELD (handed no pass), its card says 'verification expired — a person re-verifies', a deleted project's use still counts, and re-verifying restores it", async () => {
  const { P: verifiedOn, passId, c } = await verifiedPage("Expiry Count Page");
  const users: string[] = [];
  for (let i = 0; i < 10; i++) {
    const X = i === 0 ? verifiedOn : fx.newProject();
    scripted = [usesThePass(passId)];
    await runLearn(X);
    assert.ok(((handedAll[0]?.infoPagePasses ?? []) as Array<{ id: string }>).some((e) => e.id === passId), `project ${i + 1} was handed the pass`);
    users.push(X);
  }
  assert.ok(!IP.liveInfoPagePasses(db).some((p) => p.id === passId), "after 10 projects the pass is no longer live");
  // Deleting one of them never hands the pass a use back (the use is kept project-less).
  fx.repo.deleteProject(db, users[5]);
  assert.ok(!IP.liveInfoPagePasses(db).some((p) => p.id === passId), "a deleted project's use was dropped from the count");
  // The 11th project: HELD — no pass handed; the page is a fresh candidate; the card and the run say why.
  const P11 = fx.newProject();
  const r11 = await runLearn(P11, c);
  assert.ok(!((handed as LearnInput).infoPagePasses ?? []).some((e) => e.id === passId), "the 11th project was handed the expired pass");
  const card = IP.listInfoPageCandidates(db, P11)[0];
  assert.ok(card && card.status === "open", "the page is offered to a person again");
  assert.ok(card.expiredPass && card.expiredPass.passId === passId && card.expiredPass.why.some((w) => /^verification expired — a person re-verifies/.test(w) && /at most 10 projects/.test(w)), JSON.stringify(card.expiredPass));
  assert.deepEqual(card.refusals, [], "an expired pass never blocks its re-verification");
  assert.match(String(r11.message), /verification expired — a person re-verifies/);
  const listed = IP.listInfoPagePasses(db).find((p) => p.id === passId);
  assert.ok(listed && listed.live === false && listed.expired.length > 0 && !listed.expired.some((x) => /\b1[0-9]\b projects have/.test(x)), JSON.stringify(listed));
  // RE-VERIFY (the existing verify action, its one INSERT): the expired row is withdrawn through the
  // one delete and replaced; the next project is handed the NEW pass.
  const out = verifyFn(P11, card.id, c.identitySha256);
  assert.equal(db.query("SELECT id FROM portal_info_page_passes WHERE id = ?", [passId]).length, 0, "the expired row is gone");
  assert.ok(IP.liveInfoPagePasses(db).some((p) => p.id === out.passId), "the re-verified pass is live");
  const P12 = fx.newProject();
  await runLearn(P12);
  assert.ok(((handed as LearnInput).infoPagePasses ?? []).some((e) => e.id === out.passId), "re-verify restores: the next project is handed it");
});

await check("round 4 (expiry, age): a verification is authority for 30 days — at 30 days it is live, at 31 days a run is HELD and the card says 'verification expired — a person re-verifies'; re-verifying restores it", async () => {
  const { passId, c } = await verifiedPage("Expiry Age Page");
  const realNow = Date.now;
  let reverified = "";
  try {
    Date.now = () => realNow() + 30 * 86_400_000 - 60_000;
    assert.ok(IP.liveInfoPagePasses(db).some((p) => p.id === passId), "30 days old: still live");
    Date.now = () => realNow() + 31 * 86_400_000;
    assert.ok(!IP.liveInfoPagePasses(db).some((p) => p.id === passId), "31 days old: not live");
    const Q = fx.newProject();
    const r = await runLearn(Q, c);
    assert.ok(!((handed as LearnInput).infoPagePasses ?? []).some((e) => e.id === passId), "a run 31 days later was handed the expired pass");
    const card = IP.listInfoPageCandidates(db, Q)[0];
    assert.ok(card.expiredPass && card.expiredPass.why.some((w) => /30 days/.test(w)), JSON.stringify(card.expiredPass));
    assert.deepEqual(card.refusals, []);
    assert.match(String(r.message), /verification expired — a person re-verifies/);
    reverified = verifyFn(Q, card.id, c.identitySha256).passId;
  } finally { Date.now = realNow; }
  assert.ok(IP.liveInfoPagePasses(db).some((p) => p.id === reverified), "the re-verified pass is live");
  assert.equal(db.query("SELECT id FROM portal_info_page_passes WHERE id = ?", [passId]).length, 0);
});

// ── ROUND 5: THE USE IS RESERVED AT ADMISSION (verification round 4's B1) ───────────────────────
// The pass is handed out at each attempt's start; the limits are checked again — and the use written
// — at the moment the backstop would let the request through (the learner's reserveInfoPagePass →
// infoPages.reserveInfoPagePassUse, one transaction). Kill: make the reservation always succeed and
// the race admits three, day 30 admits.
// (An earlier check plants a malformed ledger row on purpose: read each row defensively.)
const usesOf = (passId: string) => fx.audits("portal.info_page_passed").filter((a) => { try { return JSON.parse(a.details).passId === passId; } catch { return false; } });
const heldAtClick = () => passedResult({ stopReason: "backstop_abort", message: "Stopped by the network backstop.", steps: [], pageCount: 3 });
await check("round 5 (B1, the race): three learns IN FLIGHT at once on three projects (different utilities: no lease separates them), each HANDED the pass while the ledger read 9 — exactly ONE is admitted at the admission, the other two are HELD ('verification expired — a person re-verifies'), the ledger stops at 10, and the admitted use is on record ONCE", async () => {
  const { passId } = await verifiedPage("Round5 Race Page");
  for (let i = 0; i < 9; i++) IP.recordInfoPagePassUses(db, fx.newProject(), "", "ahj", [{ passId, where: sfjsp }]);
  assert.equal(new Set(usesOf(passId).map((a) => a.project_id)).size, 9, "premise: the ledger reads 9");
  assert.ok(IP.liveInfoPagePasses(db).some((p) => p.id === passId), "premise: at 9 the pass is live");
  const Q = [fx.newProject({ utility: "PGE" }), fx.newProject({ utility: "Pacific Power" }), fx.newProject({ utility: "Portland General Electric" })];
  // ALL THREE HANDED OUT FIRST: each call computes its passes and then records its learn start
  // (armInfoPageAttempt) BEFORE the browser queue (MAX_CONCURRENT_PORTAL_RUNS, 2 by default — the third
  // learn waits there holding the pass it was handed, as a run waiting on a portal profile does). No
  // learn reaches its click until all three starts are on record.
  const allHanded = async (): Promise<void> => {
    for (let i = 0; i < 1000; i++) {
      if (Q.every((q) => fx.audits("portal.info_page_learn_started").some((a) => a.project_id === q))) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("the three learns were not all handed out");
  };
  const seen: Array<{ handed: boolean; why: string[] }> = [];
  const racer = async (input: LearnInput) => {
    const handedIt = (input.infoPagePasses ?? []).some((e) => e.id === passId);
    await allHanded(); // all three were handed the pass before any one reaches its click
    const why = [...(await input.reserveInfoPagePass!({ passId, where: sfjsp }))];
    seen.push({ handed: handedIt, why });
    if (why.length) return heldAtClick();
    input.onInfoPagePassed?.({ passId, where: sfjsp });
    return passedResult({ infoPagePassed: [{ passId, where: sfjsp }] });
  };
  scripted = [racer, racer, racer];
  const rs = await Promise.all(Q.map((q) => runLearn(q)));
  assert.equal(seen.length, 3, "all three learns reached their click");
  assert.ok(seen.every((x) => x.handed), `every learn was handed the pass: ${JSON.stringify(seen)}`);
  const admitted = seen.filter((x) => x.why.length === 0);
  assert.equal(admitted.length, 1, `exactly ONE admitted: ${JSON.stringify(seen)}`);
  assert.ok(seen.filter((x) => x.why.length).every((x) => x.why.some((w) => /^verification expired — a person re-verifies/.test(w) && /at most 10 projects/.test(w))), JSON.stringify(seen));
  const ledger = usesOf(passId);
  assert.equal(new Set(ledger.map((a) => a.project_id)).size, 10, "the ledger stops at 10 distinct projects");
  const won = Q.filter((q) => ledger.some((a) => a.project_id === q));
  assert.equal(won.length, 1);
  assert.equal(ledger.filter((a) => a.project_id === won[0]).length, 1, "the reserved use is on record ONCE (the report wrote no second row)");
  for (const [i, q] of Q.entries()) {
    if (q === won[0]) continue;
    assert.equal(ledger.filter((a) => a.project_id === q).length, 0, "a held run wrote no use");
    assert.match(String(rs[i].message), /verification expired — a person re-verifies/);
  }
  assert.ok(!IP.liveInfoPagePasses(db).some((p) => p.id === passId), "after 10 the pass is no longer live");
});
await check("round 5 (B1, day 30): a pass HANDED OUT one minute before day 30 and reaching its click one minute after it is HELD at the admission (the clock is read there); the same run reaching its click before day 30 is admitted (the positive control)", async () => {
  const { passId } = await verifiedPage("Round5 Day30 Page");
  const realNow = Date.now;
  const day30 = 30 * 86_400_000;
  const run = async (clickAt: number): Promise<{ handed: boolean; why: string[]; message: string; project: string }> => {
    const project = fx.newProject();
    let handedIt = false;
    let why: string[] = [];
    scripted = [async (input: LearnInput) => {
      handedIt = (input.infoPagePasses ?? []).some((e) => e.id === passId);
      Date.now = () => realNow() + clickAt; // the walk (and any profile wait) took this long
      why = [...(await input.reserveInfoPagePass!({ passId, where: sfjsp }))];
      if (why.length) return heldAtClick();
      input.onInfoPagePassed?.({ passId, where: sfjsp });
      return passedResult({ infoPagePassed: [{ passId, where: sfjsp }] });
    }];
    try {
      Date.now = () => realNow() + day30 - 60_000; // handed out one minute before day 30
      const r = await runLearn(project);
      return { handed: handedIt, why, message: String(r.message), project };
    } finally { Date.now = realNow; }
  };
  const late = await run(day30 + 60_000);
  assert.ok(late.handed, "premise: handed the pass before day 30");
  assert.ok(late.why.some((w) => /^verification expired — a person re-verifies/.test(w) && /30 days/.test(w)), JSON.stringify(late.why));
  assert.equal(usesOf(passId).filter((a) => a.project_id === late.project).length, 0, "nothing admitted, nothing written");
  assert.match(late.message, /verification expired — a person re-verifies/);
  const early = await run(day30 - 30_000);
  assert.ok(early.handed && early.why.length === 0, `admitted before day 30: ${JSON.stringify(early.why)}`);
  assert.equal(usesOf(passId).filter((a) => a.project_id === early.project).length, 1);
});
await check("round 5: a pass withdrawn (or never on record) while a run was in flight cannot be reserved — held", () => {
  const why = IP.reserveInfoPagePassUse(db, fx.newProject(), "", "ahj", { passId: "no-such-pass", where: sfjsp });
  assert.ok(why.some((w) => /no longer on record/.test(w)), JSON.stringify(why));
  assert.equal(usesOf("no-such-pass").length, 0);
});
await check("round 5 (clock skew): a verification whose time reads 10 minutes in the FUTURE is not handed out and cannot be reserved; 4 minutes ahead is within the tolerance", async () => {
  const { passId } = await verifiedPage("Round5 Skew Page");
  const realNow = Date.now;
  try {
    Date.now = () => realNow() - 10 * 60_000;
    assert.ok(!IP.liveInfoPagePasses(db).some((p) => p.id === passId), "a future verification time was handed out");
    const why = IP.reserveInfoPagePassUse(db, fx.newProject(), "", "ahj", { passId, where: sfjsp });
    assert.ok(why.some((w) => /^verification expired — a person re-verifies/.test(w) && /future/.test(w)), JSON.stringify(why));
    assert.equal(usesOf(passId).length, 0);
    Date.now = () => realNow() - 4 * 60_000;
    assert.ok(IP.liveInfoPagePasses(db).some((p) => p.id === passId), "4 minutes ahead: within the tolerance");
  } finally { Date.now = realNow; }
});
await check("Helm's review of #349, as #682 has it: an EARLIER use of the project no longer refuses the reservation, but a run of the SAME project on the same side IN FLIGHT does (not the caller's own run, not the other side); a filed track refuses", async () => {
  const { passId } = await verifiedPage("Once Per Project Page");
  const Q = fx.newProject();
  assert.deepEqual(IP.reserveInfoPagePassUse(db, Q, "", "ahj", { passId, where: sfjsp }), [], "the first run of the project reserves");
  assert.deepEqual(IP.reserveInfoPagePassUse(db, Q, "", "ahj", { passId, where: sfjsp }), [], "#682: a later run of the project reserves too");
  assert.equal(usesOf(passId).filter((a) => a.project_id === Q).length, 2);
  // A staging run of Q on the permit side is in flight.
  db.run("INSERT INTO portal_runs (id, project_id, run_type, status, started_at, permit_type) VALUES (?, ?, 'prepare_submit', 'running', ?, 'structural')", [`live-${Q}`, Q, new Date().toISOString()]);
  assert.deepEqual(IP.reserveInfoPagePassUse(db, Q, "", "ahj", { passId, where: sfjsp }), [IP.INFO_PAGE_CONCURRENT_RUN_REFUSAL], "a run of the project in flight refuses");
  assert.deepEqual(IP.reserveInfoPagePassUse(db, Q, "", "ahj", { passId, where: sfjsp }, { ownRunId: `live-${Q}` }), [], "the in-flight run is the caller's own (a staging self-seed learn)");
  assert.deepEqual(IP.reserveInfoPagePassUse(db, Q, "", "utility", { passId, where: sfjsp }), [], "the utility side is its own");
  assert.deepEqual(IP.reserveInfoPagePassUse(db, fx.newProject(), "", "ahj", { passId, where: sfjsp }), [], "another project reserves");
  db.run("UPDATE portal_runs SET status = 'failed' WHERE id = ?", [`live-${Q}`]);
  // A use the learner reported without a reservation (admitted: the request already went) is still written.
  const before = usesOf(passId).filter((a) => a.project_id === Q && JSON.parse(a.details).scope === "ahj").length;
  IP.recordInfoPagePassUses(db, Q, "", "ahj", [{ passId, where: sfjsp }]);
  assert.equal(usesOf(passId).filter((a) => a.project_id === Q && JSON.parse(a.details).scope === "ahj").length, before + 1, "an admitted report is never dropped");
  // A FILED track refuses at the admission.
  db.run("INSERT INTO submissions (id, project_id, submission_type, permit_type, status, created_at, submitted_at) VALUES (?, ?, 'portal', 'structural', 'submitted', '2026-10-15', '2026-10-15')", [`sf-${Q}`, Q]);
  const filed = IP.reserveInfoPagePassUse(db, Q, "", "ahj", { passId, where: sfjsp });
  assert.ok(filed.length === 1 && /already filed/.test(filed[0]), JSON.stringify(filed));
});
await check("Helm's review of #349: a decision's name is a PERSON's — three letters or more, never an agent's or the product's own name; a real name that merely contains one passes", () => {
  for (const n of ["Pat Synthetic", "Joe", "Claude Dupont", "Al Smith", "María José", "jo@solar.example", "Botha Nkosi"]) assert.ok(IP.isInfoPageDeciderName(n), `refused a person: ${n}`);
  for (const n of ["ab", "Al", "J. K.", "Claude", "claude-code", "Claude Opus", "auto-learn", "AutoLearn", "auto learner", "bot", "Robot", "SYSTEM", "operator", "assistant", "agent", "AI", "LLM", "helm", "worker-local", "network backstop", "admin"]) {
    assert.ok(!IP.isInfoPageDeciderName(n), `accepted an agent / too short a name: ${n}`);
  }
});

// ── ROUTES ───────────────────────────────────────────────────────────────────────────────────────
// Everything the routes need is written now; the in-process handle closes before a server opens it.
const routeP = fx.newProject();
await runLearn(routeP, capture(material((m) => { m.title = "Route Info Page"; })));
const routeCid = String(cand(routeP)[0].id);
const routeIdentity = String(cand(routeP)[0].identity_sha256);
const authP = fx.newProject();
await runLearn(authP, capture(material((m) => { m.title = "Auth Info Page"; })));
const authCid = String(cand(authP)[0].id);
const authIdentity = String(cand(authP)[0].identity_sha256);
// Round 2: two projects that PASSED a verified page once. Since #682 the card offers no "Allow once
// more" for them (nothing stands in the way: the next run passes again); the routes stay guarded.
const usedOnce = async (title: string): Promise<string> => {
  const { P, passId } = await verifiedPage(title);
  scripted = [(input) => { input.onInfoPagePassed?.({ passId, where: sfjsp }); return passedResult({ infoPagePassed: [{ passId, where: sfjsp }] }); }];
  await runLearn(P);
  assert.equal(IP.listInfoPageProjectState(db, P)[0]?.canAllow, false);
  return P;
};
const allowRouteP = await usedOnce("Allow Route Page");
const allowAuthP = await usedOnce("Allow Auth Page");
// Round 3: a project warned "may have filed" (the default org), for the card and the KB routes.
const warnedRow = fx.audits("portal.info_page_may_have_filed").find((x) => !!x.project_id);
const warnedP = String(warnedRow?.project_id ?? "");
const warnedPass = String(warnedRow ? JSON.parse(warnedRow.details).passId : "");
const { setUserPassword } = await import("../src/auth");
const { grantProduct } = await import("../src/entitlements");
db.run("INSERT OR IGNORE INTO orgs (id, name, edition, created_at) VALUES ('org-b', 'Org B', 'full', '2026-10-15')");
grantProduct(db, "org-b", "autopilot");
db.run("INSERT INTO users (id, name, email, role, color, active, created_at, org_id) VALUES ('u-super', 'Sam Superadmin', 'super@info.test', 'superadmin', '#000', 1, '2026-10-15', 'org-default')");
setUserPassword(db, "u-super", "info-test-password-1");
db.run("INSERT INTO users (id, name, email, role, color, active, created_at, org_id) VALUES ('u-admin', 'Ada Orgadmin', 'admin@info.test', 'admin', '#000', 1, '2026-10-15', 'org-default')");
setUserPassword(db, "u-admin", "info-test-password-1");
db.run("INSERT INTO users (id, name, email, role, color, active, created_at, org_id) VALUES ('u-other', 'Otto Otherorg', 'other@info.test', 'admin', '#000', 1, '2026-10-15', 'org-b')");
setUserPassword(db, "u-other", "info-test-password-1");
const dbPath = String(process.env.AUTOPILOT_DB_PATH);
db.close();

await check("v50 replays after its schema_meta row is deleted (CREATE … IF NOT EXISTS; nothing lost)", async () => {
  const dbMod = await import("../src/db");
  const before = await (async () => { const d = await dbMod.openDatabase(); try { const n = d.query("SELECT id FROM portal_info_page_candidates").length; d.run("DELETE FROM schema_meta WHERE version >= 50"); return n; } finally { d.close(); } })();
  const d = await dbMod.openDatabase();
  try {
    assert.equal(Number(d.get<{ v: number }>("SELECT MAX(version) AS v FROM schema_meta")!.v) >= 50, true);
    assert.equal(d.query("SELECT id FROM portal_info_page_candidates").length, before);
    assert.equal(d.query("SELECT name FROM sqlite_master WHERE name LIKE '%info_page%' AND name NOT LIKE 'sqlite_%'").length, 6);
  } finally { d.close(); }
});

const stop = (server: ChildProcess): void => { try { process.kill(-server.pid!, "SIGKILL"); } catch { try { server.kill("SIGKILL"); } catch { /* gone */ } } };
async function boot(port: number, auth: boolean): Promise<ChildProcess> {
  const env: Record<string, string | undefined> = {
    ...process.env, AUTOPILOT_DB_PATH: dbPath, PORT: String(port), AUTOPILOT_AUTO_START: "0", SEED_TEST_INSTALLER: "false", MONITOR_INTERVAL_MINUTES: "0",
    LOG_LEVEL: "warn", ANTHROPIC_API_KEY: "", CODE_RESEARCH: "off", SESSION_ENCRYPTION_KEY: "unit-test-key-not-a-real-secret",
    AUTH_ENABLED: auth ? "true" : "false", ADMIN_EMAIL: "seed@info.test", ADMIN_PASSWORD: "info-test-password-1", NO_PROXY: "*", no_proxy: "*",
  };
  for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) delete env[k];
  const server = spawn(process.execPath, [path.join(REPO, "node_modules/tsx/dist/cli.mjs"), path.join(REPO, "backend/src/server.ts")], {
    env: env as NodeJS.ProcessEnv, cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"], detached: true,
  });
  let log = "";
  server.stdout?.on("data", (d) => { log += String(d); });
  server.stderr?.on("data", (d) => { log += String(d); });
  for (let i = 0; i < 90; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return server; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  stop(server);
  throw new Error(`server never came up:\n${log.slice(-1500)}`);
}
/** One request with full control of Host / Origin / Sec-Fetch-Site (fetch forbids setting Host). */
const call = (port: number, method: string, p: string, o: { body?: unknown; headers?: Record<string, string>; json?: boolean } = {}): Promise<{ status: number; text: string; headers: http.IncomingHttpHeaders }> =>
  new Promise((resolve, reject) => {
    const body = o.body === undefined ? undefined : (o.json === false ? String(o.body) : JSON.stringify(o.body));
    const req = http.request({ host: "127.0.0.1", port, method, path: p, headers: {
      ...(body !== undefined ? { "content-type": o.json === false ? "application/x-www-form-urlencoded" : "application/json", "content-length": Buffer.byteLength(body) } : {}),
      ...(o.headers ?? {}),
    } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8"), headers: res.headers }));
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
const readDb = async <T>(fn: (d: typeof db) => T): Promise<T> => {
  const dbMod = await import("../src/db");
  const d = await dbMod.openDatabase();
  try { return fn(d); } finally { d.close(); }
};

{
  const PORT = 5340 + Math.floor(Math.random() * 15);
  const server = await boot(PORT, false);
  const same = { "sec-fetch-site": "same-origin", origin: `http://127.0.0.1:${PORT}` };
  const verifyUrl = `/api/projects/${routeP}/info-page-candidates/${routeCid}/verify`;
  try {
    await check("auth off: GET candidates lists the card (no screenshot bytes) and the screenshot route serves the PNG", async () => {
      const r = await call(PORT, "GET", `/api/projects/${routeP}/info-page-candidates`);
      assert.equal(r.status, 200, r.text.slice(0, 200));
      const j = JSON.parse(r.text);
      assert.equal(j.candidates[0].id, routeCid);
      assert.ok(!r.text.includes("screenshot_png"));
      const s = await call(PORT, "GET", `/api/projects/${routeP}/info-page-candidates/${routeCid}/screenshot`);
      assert.equal(s.status, 200);
      assert.equal(s.headers["content-type"], "image/png");
    });
    await check("auth off (round 3): the warned project's card carries 'may have filed' (filingWarnings); the KB list names it in the default org", async () => {
      assert.ok(warnedP && warnedPass, "premise: a project was warned above");
      const r = await call(PORT, "GET", `/api/projects/${warnedP}/info-page-candidates`);
      assert.equal(r.status, 200, r.text.slice(0, 200));
      assert.ok(JSON.parse(r.text).filingWarnings.some((w: { passId: string }) => w.passId === warnedPass), r.text.slice(0, 400));
      const k = await call(PORT, "GET", "/api/info-page-passes");
      assert.equal(k.status, 200, k.text.slice(0, 200));
      const entry = JSON.parse(k.text).filingWarnings.find((w: { passId: string }) => w.passId === warnedPass);
      assert.ok(entry && entry.projects.some((p: { id: string }) => p.id === warnedP), k.text.slice(0, 600));
    });
    await check("auth off: a CROSS-ORIGIN verify is 403 and writes nothing", async () => {
      const r = await call(PORT, "POST", verifyUrl, { body: { identitySha256: routeIdentity, verifiedBy: "Pat Synthetic" }, headers: { origin: "http://evil.example", "sec-fetch-site": "cross-site" } });
      assert.equal(r.status, 403, r.text);
      assert.equal(await readDb((d) => d.query("SELECT id FROM portal_info_page_passes WHERE identity_sha256 = ?", [routeIdentity]).length), 0);
    });
    await check("auth off: a form-encoded (non-JSON) verify is 415", async () => {
      const r = await call(PORT, "POST", verifyUrl, { body: `identitySha256=${routeIdentity}&verifiedBy=Pat`, json: false, headers: same });
      assert.equal(r.status, 415, r.text);
    });
    await check("auth off: a DNS-rebinding Host (same-origin to itself, but not 127.0.0.1 / localhost) is 403", async () => {
      const r = await call(PORT, "POST", verifyUrl, { body: { identitySha256: routeIdentity, verifiedBy: "Pat Synthetic" }, headers: { host: `rebind.example:${PORT}`, origin: `http://rebind.example:${PORT}`, "sec-fetch-site": "same-origin" } });
      assert.equal(r.status, 403, r.text);
    });
    await check("auth off: no name, a blank one, 'operator', 'admin' or 'bot' is a 400 — and (Helm's review of #349) a name under three letters or an agent's name", async () => {
      for (const n of [undefined, "  ", "operator", "admin", "bot", "ab", "J.", "Claude", "claude code", "CLAUDE (AI)", "auto-learn", "Auto Learn", "autolearn", "System", "assistant", "worker-local", "helm"]) {
        const r = await call(PORT, "POST", verifyUrl, { body: { identitySha256: routeIdentity, verifiedBy: n }, headers: same });
        assert.equal(r.status, 400, `${n}: ${r.text}`);
      }
    });
    await check("auth off: a stale identity is a 409", async () => {
      const r = await call(PORT, "POST", verifyUrl, { body: { identitySha256: sha256Hex("x"), verifiedBy: "Pat Synthetic" }, headers: same });
      assert.equal(r.status, 409, r.text);
    });
    let routePass = "";
    await check("auth off: a named person's same-origin verify writes the pass (extra body fields ignored)", async () => {
      const r = await call(PORT, "POST", verifyUrl, { body: { identitySha256: routeIdentity, verifiedBy: "Pat Synthetic", origin: "https://evil.example", controlName: "x" }, headers: { origin: `http://localhost:${PORT}`, host: `localhost:${PORT}` } });
      assert.equal(r.status, 200, r.text);
      routePass = JSON.parse(r.text).passId;
      const row = await readDb((d) => d.get<Record<string, unknown>>("SELECT * FROM portal_info_page_passes WHERE id = ?", [routePass]));
      assert.equal(row?.verified_by, "Pat Synthetic");
      assert.equal(row?.origin, ORIGIN);
    });
    await check("auth off: the shared list (GET /api/info-page-passes) shows it — names and places only", async () => {
      const r = await call(PORT, "GET", "/api/info-page-passes");
      assert.equal(r.status, 200);
      assert.ok(r.text.includes(routePass));
      assert.ok(!r.text.includes("Pat Synthetic") && !r.text.includes(routeP) && !r.text.includes("Permit Tech"), r.text.slice(0, 400));
    });
    await check("auth off: withdraw needs a reason (400), then stamps it (same origin)", async () => {
      const u = `/api/info-page-passes/${routePass}/withdraw`;
      const none = await call(PORT, "POST", u, { body: { withdrawnBy: "Pat Synthetic" }, headers: same });
      assert.equal(none.status, 400, none.text);
      const cross = await call(PORT, "POST", u, { body: { withdrawnBy: "Pat Synthetic", reason: "x" }, headers: { origin: "http://evil.example" } });
      assert.equal(cross.status, 403, cross.text);
      const ok = await call(PORT, "POST", u, { body: { withdrawnBy: "Pat Synthetic", reason: "the page changed" }, headers: same });
      assert.equal(ok.status, 200, ok.text);
      assert.ok(JSON.parse(ok.text).passes.every((p: { id: string; status: string }) => p.id !== routePass));
    });
    await check("auth off (round 2, #682): GET candidates carries the project's state — the page it passed once, and canAllow FALSE (nothing to lift)", async () => {
      const r = await call(PORT, "GET", `/api/projects/${allowRouteP}/info-page-candidates`);
      assert.equal(r.status, 200, r.text.slice(0, 200));
      const st = JSON.parse(r.text).projectState;
      assert.equal(st.length, 1);
      assert.equal(st[0].scope, "ahj");
      assert.equal(st[0].canAllow, false);
    });
    await check("auth off (round 2): ALLOW ONCE MORE is guarded like verify — cross-origin 403, form-encoded 415, a rebinding Host 403, no name / 'operator' 400 — and since #682 a named person's same-origin JSON is 409 (nothing stands in the way) and writes nothing", async () => {
      const u = `/api/projects/${allowRouteP}/info-page-allow-once-more`;
      const allowed = () => readDb((d) => d.query("SELECT id FROM audit_logs WHERE project_id = ? AND action = 'portal.info_page_pass_allowed_again'", [allowRouteP]).length);
      assert.equal((await call(PORT, "POST", u, { body: { scope: "ahj", allowedBy: "Pat Synthetic" }, headers: { origin: "http://evil.example", "sec-fetch-site": "cross-site" } })).status, 403);
      assert.equal((await call(PORT, "POST", u, { body: "scope=ahj&allowedBy=Pat", json: false, headers: same })).status, 415);
      assert.equal((await call(PORT, "POST", u, { body: { scope: "ahj", allowedBy: "Pat Synthetic" }, headers: { host: `rebind.example:${PORT}`, origin: `http://rebind.example:${PORT}`, "sec-fetch-site": "same-origin" } })).status, 403);
      for (const n of [undefined, "operator"]) assert.equal((await call(PORT, "POST", u, { body: { scope: "ahj", allowedBy: n }, headers: same })).status, 400, String(n));
      assert.equal(await allowed(), 0);
      const named = await call(PORT, "POST", u, { body: { scope: "ahj", allowedBy: "Pat Synthetic" }, headers: same });
      assert.equal(named.status, 409, named.text);
      assert.match(named.text, /Nothing stands in the way/);
      assert.equal(await allowed(), 0);
    });
  } finally { stop(server); }
}

{
  const PORT = 5360 + Math.floor(Math.random() * 15);
  const server = await boot(PORT, true);
  const login = async (email: string): Promise<string> => {
    const r = await call(PORT, "POST", "/api/auth/login", { body: { email, password: "info-test-password-1" } });
    assert.equal(r.status, 200, r.text);
    return String((r.headers["set-cookie"] ?? [])[0] ?? "").split(";")[0];
  };
  const same = { "sec-fetch-site": "same-origin", origin: `http://127.0.0.1:${PORT}` };
  const verifyUrl = `/api/projects/${authP}/info-page-candidates/${authCid}/verify`;
  try {
    await check("auth on: signed out, verify is 401 and writes nothing", async () => {
      const r = await call(PORT, "POST", verifyUrl, { body: { identitySha256: authIdentity, verifiedBy: "Forged Name" }, headers: same });
      assert.equal(r.status, 401, r.text);
    });
    await check("auth on: an ORG ADMIN (not superadmin) is 403 on verify — one verification relaxes rule 1 for every tenant", async () => {
      const cookie = await login("admin@info.test");
      const r = await call(PORT, "POST", verifyUrl, { body: { identitySha256: authIdentity }, headers: { ...same, cookie } });
      assert.equal(r.status, 403, r.text);
      assert.equal(await readDb((d) => d.query("SELECT id FROM portal_info_page_passes WHERE identity_sha256 = ?", [authIdentity]).length), 0);
    });
    await check("auth on (round 3/4, rule 6): ANOTHER ORG's admin sees NO may-have-filed entry built from our rows (round 4: own rows only) and no project of ours; the superadmin sees them named", async () => {
      const other = await login("other@info.test");
      const o = await call(PORT, "GET", "/api/info-page-passes", { headers: { cookie: other } });
      assert.equal(o.status, 200, o.text.slice(0, 200));
      const oe = JSON.parse(o.text).filingWarnings.find((w: { passId: string }) => w.passId === warnedPass);
      assert.equal(oe, undefined, o.text.slice(0, 600));
      assert.ok(!o.text.includes(warnedP), "another org's caller saw our project id");
      const sup = await login("super@info.test");
      const s = await call(PORT, "GET", "/api/info-page-passes", { headers: { cookie: sup } });
      assert.ok(JSON.parse(s.text).filingWarnings.find((w: { passId: string }) => w.passId === warnedPass)?.projects.some((p: { id: string }) => p.id === warnedP), s.text.slice(0, 600));
      const g = await call(PORT, "GET", `/api/projects/${warnedP}/info-page-candidates`, { headers: { cookie: other } });
      assert.equal(g.status, 404, "another org reads our project's card");
    });
    await check("auth on (round 4, rule 6, X1_xorg): org-b's data never reaches an org-default card or KB response, and org-default's never reaches org-b's — through the real routes", async () => {
      assert.ok(x1.A && x1.B && x1.A2 && x1.B2, "premise: the X1 projects were written above");
      const admin = await login("admin@info.test");
      const other = await login("other@info.test");
      const cardA = await call(PORT, "GET", `/api/projects/${x1.A}/info-page-candidates`, { headers: { cookie: admin } });
      assert.equal(cardA.status, 200, cardA.text.slice(0, 200));
      const wA = JSON.parse(cardA.text).filingWarnings;
      assert.ok(wA.length === 1 && wA[0].generic === true, cardA.text.slice(0, 400));
      const kbDefault = await call(PORT, "GET", "/api/info-page-passes", { headers: { cookie: admin } });
      for (const [what, text] of [["org-default's card for A", cardA.text], ["org-default's KB list", kbDefault.text]] as const) {
        for (const leak of ["Jordan Rivera", "KXQ-PLM-ZRT", "777 Orgb", "Robin Orgb", x1.B, x1.A2]) assert.ok(!text.includes(leak), `${what} carries org-b's ${leak}`);
      }
      const cardA2 = await call(PORT, "GET", `/api/projects/${x1.A2}/info-page-candidates`, { headers: { cookie: other } });
      assert.equal(cardA2.status, 200, cardA2.text.slice(0, 200));
      assert.ok(JSON.parse(cardA2.text).filingWarnings[0]?.generic === true, cardA2.text.slice(0, 400));
      const kbB = await call(PORT, "GET", "/api/info-page-passes", { headers: { cookie: other } });
      for (const [what, text] of [["org-b's card for A2", cardA2.text], ["org-b's KB list", kbB.text]] as const) {
        for (const leak of ["Casey Default", "QQQ-DEF-AAA", x1.A, x1.B2]) assert.ok(!text.includes(leak), `${what} carries org-default's ${leak}`);
      }
      // Each org still sees its OWN incident in full on its own card.
      const cardB = await call(PORT, "GET", `/api/projects/${x1.B}/info-page-candidates`, { headers: { cookie: other } });
      assert.ok(cardB.status === 200 && cardB.text.includes("KXQ-PLM-ZRT"), cardB.text.slice(0, 300));
      assert.equal((await call(PORT, "GET", `/api/projects/${x1.B}/info-page-candidates`, { headers: { cookie: admin } })).status, 404, "org-default read org-b's card");
    });
    await check("auth on: ANOTHER ORG's admin gets 404 for this project's candidates (rule 6), never 403", async () => {
      const cookie = await login("other@info.test");
      const g = await call(PORT, "GET", `/api/projects/${authP}/info-page-candidates`, { headers: { cookie } });
      assert.equal(g.status, 404, g.text);
      const d = await call(PORT, "POST", `/api/projects/${authP}/info-page-candidates/${authCid}/dismiss`, { body: {}, headers: { ...same, cookie } });
      assert.equal(d.status, 404, d.text);
    });
    await check("auth on: the SUPERADMIN verifies; a body verifiedBy is ignored (the session's name is recorded)", async () => {
      const cookie = await login("super@info.test");
      const r = await call(PORT, "POST", verifyUrl, { body: { identitySha256: authIdentity, verifiedBy: "Forged Name" }, headers: { ...same, cookie } });
      assert.equal(r.status, 200, r.text);
      const row = await readDb((d) => d.get<Record<string, unknown>>("SELECT verified_by, verified_by_user_id FROM portal_info_page_passes WHERE identity_sha256 = ?", [authIdentity]));
      assert.equal(row?.verified_by, "Sam Superadmin");
      assert.equal(row?.verified_by_user_id, "u-super");
    });
    await check("auth on (round 2): ALLOW ONCE MORE — signed out 401, an ORG ADMIN 403, ANOTHER ORG's admin 404 (rule 6); the SUPERADMIN reaches the door, which since #682 answers 409 (nothing to lift) and writes nothing", async () => {
      const u = `/api/projects/${allowAuthP}/info-page-allow-once-more`;
      assert.equal((await call(PORT, "POST", u, { body: { scope: "ahj", allowedBy: "Forged Name" }, headers: same })).status, 401);
      const admin = await login("admin@info.test");
      assert.equal((await call(PORT, "POST", u, { body: { scope: "ahj" }, headers: { ...same, cookie: admin } })).status, 403);
      const other = await login("other@info.test");
      assert.equal((await call(PORT, "POST", u, { body: { scope: "ahj" }, headers: { ...same, cookie: other } })).status, 404);
      const zero = await readDb((d) => d.query("SELECT id FROM audit_logs WHERE project_id = ? AND action = 'portal.info_page_pass_allowed_again'", [allowAuthP]).length);
      assert.equal(zero, 0);
      const sup = await login("super@info.test");
      const ok = await call(PORT, "POST", u, { body: { scope: "ahj", allowedBy: "Forged Name" }, headers: { ...same, cookie: sup } });
      assert.equal(ok.status, 409, ok.text);
      const none = await readDb((d) => d.query("SELECT id FROM audit_logs WHERE project_id = ? AND action = 'portal.info_page_pass_allowed_again'", [allowAuthP]).length);
      assert.equal(none, 0);
    });
  } finally { stop(server); }
}

finish("infoPages");
