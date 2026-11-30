// THE AUTOMATIC INFORMATION-PAGE PASS, THE BACKEND (#279, owner ruling 2026-11-23): backend/src/
// infoPages.ts on a scratch DB, through the real write paths (no raw SQL setup).
//
//   RECORD      reserveInfoPageAutoPass writes one project-less row per admission and the list shows
//               it, worded "passed automatically", never "verified by"; it is never a row of the pass
//               table (a person's verification) and never handed to a run as one.
//   OFF         an incident a run reports on an automatic pass switches it OFF for every job (the off
//               list names it; the next reservation refuses); a person's verification is untouched.
//   SURVIVES    deleting the incident's project does not switch the page back on.
//   RE-ENABLE   only a named person re-enables (an agent's / the product's name is refused); a page
//               not switched off cannot be re-enabled; after it the reservation passes again.
//   CLEAN HOLD  a learn that passed a page automatically is never a clean hold.
//   FAIL CLOSED an unreadable off ledger hands no automatic pass and the reservation refuses.
//
//   npx tsx backend/test/infoPageAutoPass.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "info-page-auto-pass-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.PERMIT_PROCESS_LOOKUP = "off";
process.env.ANTHROPIC_API_KEY = "";
process.env.PROJECT_DOCS_DIR = path.join(tmpDir, "docs");
process.env.BACKUP_DIR = path.join(tmpDir, "backups");

const { openDatabase } = await import("../src/db");
const IP = await import("../src/infoPages");


let failures = 0;
let passed = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); passed++; console.log(`  ok   - ${label}`); }
  catch (e) { failures++; console.log(`  FAIL - ${label}\n         ${(e as Error).message.slice(0, 1500)}`); }
};

const db = await openDatabase();
const ID = "a1".repeat(32);
const ID2 = "b2".repeat(32);
const rec = (identity: string) => ({ passId: `auto:${identity}`, identitySha256: identity, origin: "https://permits.zzfixture.gov", path: "/apply/wizard", controlLabel: "Next", where: "https://permits.zzfixture.gov/apply/wizard" });

await check("RECORD: an admission is written project-less and listed, worded \"passed automatically\" (never \"verified by\")", () => {
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, rec(ID)), []);
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, rec(ID)), []);
  const rows = db.query<{ project_id: string | null; details: string }>("SELECT project_id, details FROM audit_logs WHERE action = 'portal.info_page_auto_passed'");
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.project_id === null));
  const list = IP.listInfoPageAutoPasses(db);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, `auto:${ID}`);
  assert.equal(list[0].passCount, 2);
  assert.equal(list[0].status, "on");
  assert.equal(list[0].words, "passed automatically: an information page with nothing to send");
  assert.ok(!/verified by/i.test(JSON.stringify(list[0])));
});

await check("RECORD: it is never a row of the pass table and never handed to a run as a person's verification", () => {
  assert.equal(db.query("SELECT id FROM portal_info_page_passes").length, 0);
  assert.equal(IP.liveInfoPagePasses(db).length, 0);
  assert.equal(IP.listInfoPagePasses(db).length, 0);
});

await check("RECORD: a malformed record (no identity, an id that is not \"auto:\" + the identity) is refused, nothing written", () => {
  const before = db.query("SELECT id FROM audit_logs").length;
  assert.ok(IP.reserveInfoPageAutoPass(db, { ...rec(ID), identitySha256: "nothex" }).length > 0);
  assert.ok(IP.reserveInfoPageAutoPass(db, { ...rec(ID), passId: `auto:${ID2}` }).length > 0);
  assert.equal(db.query("SELECT id FROM audit_logs").length, before);
});

// The incident's project: none here (a benchmark learn has none); the off row never carries one.
const projectId: string | null = null;

await check("OFF: an after-click incident on an automatic pass switches it off for every job; the next reservation refuses", () => {
  const out = IP.recordInfoPagePassIncidents(db, projectId, "run-1", [{ passId: `auto:${ID}`, phase: "after", why: ["the page after the click says something was received (\"number ZZ-###\")"], where: "https://permits.zzfixture.gov/apply/wizard" }]);
  assert.deepEqual(out.withdrawn, []);
  assert.deepEqual(IP.infoPageAutoPassSwitchedOff(db), [ID]);
  const why = IP.reserveInfoPageAutoPass(db, rec(ID));
  assert.ok(why.length === 1 && /switched off/.test(why[0]), JSON.stringify(why));
  const list = IP.listInfoPageAutoPasses(db);
  assert.equal(list[0].status, "off");
  assert.equal(list[0].offBy, "network backstop");
  // The incident is audited (on the project when there is one) and names the automatic pass.
  const inc = db.query<{ details: string }>("SELECT details FROM audit_logs WHERE action = 'portal.info_page_pass_incident'");
  assert.equal(inc.length, 1);
  assert.equal(JSON.parse(inc[0].details).automatic, true);
});

await check("OFF: another page identity is untouched", () => {
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, rec(ID2)), []);
});

await check("SURVIVES: the off switch is project-less (a project's deletion removes only its own audit rows), with no text beyond masked digits", () => {
  const off = db.query<{ project_id: string | null; details: string }>("SELECT project_id, details FROM audit_logs WHERE action = 'portal.info_page_auto_pass_off'");
  assert.equal(off.length, 1);
  assert.equal(off[0].project_id, null);
  assert.ok(!/\d{2}/.test(JSON.stringify(JSON.parse(off[0].details).why)), off[0].details);
});

await check("RE-ENABLE: an agent's or the product's name is refused; a page not switched off cannot be re-enabled", () => {
  assert.throws(() => IP.reenableInfoPageAutoPass(db, ID, { by: "Claude", userId: "" }), /named person/);
  assert.throws(() => IP.reenableInfoPageAutoPass(db, ID2, { by: "Sam Operator", userId: "u1" }), /not switched off/);
  assert.deepEqual(IP.infoPageAutoPassSwitchedOff(db), [ID]);
});

await check("RE-ENABLE: a named person re-enables; the reservation passes again; a person may switch it off again by hand", () => {
  IP.reenableInfoPageAutoPass(db, ID, { by: "Sam Operator", userId: "u1" });
  assert.deepEqual(IP.infoPageAutoPassSwitchedOff(db), []);
  assert.deepEqual(IP.reserveInfoPageAutoPass(db, rec(ID)), []);
  const list = IP.listInfoPageAutoPasses(db).find((e) => e.id === `auto:${ID}`)!;
  assert.equal(list.status, "on");
  assert.equal(list.reenabledBy, "Sam Operator");
  IP.switchInfoPageAutoPassOff(db, ID, { actorType: "human", by: "Sam Operator", reason: "checking the page by hand", userId: "u1" });
  assert.deepEqual(IP.infoPageAutoPassSwitchedOff(db), [ID]);
});

await check("FAIL CLOSED: an unreadable off ledger hands the run no automatic pass (null) and the reservation refuses", () => {
  const broken = { ...db, query: () => { throw new Error("disk"); }, transaction: <T>(fn: () => T) => fn() } as unknown as typeof db;
  assert.equal(IP.infoPageAutoPassSwitchedOff(broken), null);
  assert.ok(IP.reserveInfoPageAutoPass(broken, rec(ID2)).length > 0);
});

await check("FAIL CLOSED: a switch-off whose WRITE fails (an incident a run reports, or a person's) still holds that page off in this process — the off list names it and the next reservation refuses", () => {
  const ID3 = "c3".repeat(32);
  const ID4 = "d4".repeat(32);
  const brokenWrite = { ...db, run: () => { throw new Error("disk full"); } } as unknown as typeof db;
  assert.throws(() => IP.switchInfoPageAutoPassOff(brokenWrite, ID3, { actorType: "human", by: "Pat Example", reason: "test" }));
  assert.throws(() => IP.recordInfoPagePassIncidents(brokenWrite, null, "run-x", [{ passId: `auto:${ID4}`, phase: "after", why: ["the page after the click reads as filed"], where: "https://permits.zzfixture.gov/apply/wizard" }]));
  // Nothing reached the ledger…
  const written = db.query<{ details: string }>("SELECT details FROM audit_logs WHERE action = 'portal.info_page_auto_pass_off'").map((r) => r.details).join(" ");
  assert.ok(!written.includes(ID3) && !written.includes(ID4));
  // …and still: off in this process, and refused at the admission.
  const off = IP.infoPageAutoPassSwitchedOff(db) ?? [];
  assert.ok(off.includes(ID3) && off.includes(ID4), JSON.stringify(off));
  assert.ok(IP.reserveInfoPageAutoPass(db, rec(ID3)).length > 0);
  assert.ok(IP.reserveInfoPageAutoPass(db, rec(ID4)).length > 0);
});

await check("CLEAN HOLD: a learn that passed an information page automatically is never a clean hold", () => {
  const held = { stopReason: "backstop_abort", infoPageCandidate: { observed: { method: "POST" } }, steps: [{ action: "click" }], reachedReview: false };
  assert.equal(IP.isCleanInfoPageHold(held), true);
  assert.equal(IP.isCleanInfoPageHold({ ...held, infoPageAutoPassed: [{ passId: `auto:${ID2}`, where: "x" }] }), false);
});

// #279 review (the learn's half): a learn whose automatic slot opened but whose click admitted nothing
// reports an "after" incident for a pass id that was NEVER reserved (no ledger row) — it is still
// switched off for every job, and that learn is never a clean hold.
await check("NO ADMISSION: an after-click incident for an automatic pass that was never reserved still switches the page off, and the learn is not a clean hold", () => {
  const ID5 = "e5".repeat(32);
  const rowsBefore = db.query<{ details: string }>("SELECT details FROM audit_logs WHERE action = 'portal.info_page_auto_passed'").filter((r) => JSON.parse(r.details).identitySha256 === ID5).length;
  assert.equal(rowsBefore, 0, "never reserved");
  IP.recordInfoPagePassIncidents(db, null, "run-no-admission", [{ passId: `auto:${ID5}`, phase: "after", why: ["the automatic pass opened, the click went, and nothing was admitted through the pass — what the click did is unknown"], where: "https://permits.zzfixture.gov/apply/wizard" }]);
  assert.ok((IP.infoPageAutoPassSwitchedOff(db) ?? []).includes(ID5), "switched off");
  assert.ok(IP.reserveInfoPageAutoPass(db, rec(ID5)).some((x) => /switched off/.test(x)), "the next reservation refuses");
  assert.equal(IP.isCleanInfoPageHold({ stopReason: "info_page_incident", infoPageIncidents: [{ passId: `auto:${ID5}`, phase: "after" }], steps: [{ action: "click" }], reachedReview: false }), false);
});


console.log(`\n${passed} passed, ${failures} failed (infoPageAutoPass backend)`);
if (failures) { console.error(`\n${failures}/${passed + failures} infoPageAutoPass backend check(s) FAILED.`); process.exit(1); }
console.log(`\nAll ${passed}/${passed} infoPageAutoPass backend checks passed.`);
process.exit(0);
