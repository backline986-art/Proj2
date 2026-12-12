// AN AGENCY'S NOTICE SYSTEM, SEEDED FROM IMPORTED MAIL AND VERIFIED ONLY WHEN TWO SIGNALS AGREE (#502).
// SAFETY-CRITICAL: hard rule 3 (what counts as verified from an official source; a person's row is never
// overwritten) and the owner's doors ruling (11-10: filing doors stay person-verified).
//
// The issue's How-to-test rows, plus the two-signal rule (owner, 2026-12-03 07:09Z):
//   MUST PASS
//     - an agency with 5+ system notices from one vendor host gets vendor, host and dates, seeded, source mail;
//     - an agency whose notices move to a new host gets a "may have changed" item;
//     - mail AND the agency's own official page naming the host => "Verified from <page host>, <date>".
//   MUST EXCLUDE
//     - wording-only evidence ("ePlan", "portal") seeds nothing;
//     - a verified row is unchanged and gets a conflict item instead (a person's notice row, and a
//       person-verified knowledge row whose portal is on another site);
//     - a payment processor's domain is not stored as the portal;
//     - the importer's own, a client's, or the mailbox's own domain is never an agency's system;
//     - a utility's interconnection host never lands on an agency row;
//     - the seeded host is refused as a launch target by the existing channel predicate, and no filing
//       code reads the notice-system table at all;
//     - one signal alone stays seeded (mail alone; a page alone); a stale, foreign-host, vendor-host,
//       http, redirected-off-host, script-only or wording-only page never confirms;
//     - official is never worded as a person's check.
//   KILL CHECK: the same wording-only fixture, with the evidence rule off, would have seeded.
//
// Synthetic data only (every agency, host and domain invented, .example / invented .gov); scratch DB;
// NO NETWORK: the page fetch is a fake that fails the test if asked for anything unexpected.
//   npx tsx backend/test/noticeSystems.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "notice-systems-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.BACKUP_DIR = path.join(tmpDir, "backups");
process.env.PROJECT_DOCS_DIR = path.join(tmpDir, "docs");
process.env.PORTAL_PROFILES_DIR = path.join(tmpDir, "profiles");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.PORTAL_AUTOSEED = "0";
process.env.MOCK_PORTAL = "1";
process.env.SKIP_CODE_RESEARCH = "1";
for (const k of ["CLIENT_NOTIFICATIONS", "BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "AHJ_FORM_RESEARCH", "FEE_RESEARCH", "PORTAL_URL_RESEARCH", "RUN_TRIAGE", "UTILITY_FILING_LOOKUP"]) process.env[k] = "off";
delete process.env.ANTHROPIC_API_KEY;

const { openDatabase } = await import("../src/db");
const KB = await import("../src/knowledgeBase");
const NS = await import("../src/noticeSystems");
const repo = await import("../src/repository");
const { hostFitsTrackAndEntity } = await import("../src/portalChannel");
const { createClient } = await import("../src/clients");

const db = await openDatabase();
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

let failures = 0;
let passed = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); passed++; console.log(`  ok   - ${label}`); }
  catch (e) { failures++; console.log(`  FAIL - ${label}\n         ${(e as Error).message}`); }
};

// ── Fixtures ──────────────────────────────────────────────────────────────────────────────────
const message = (i: number, from: string, body: string, year: number): string => `From MAILER-DAEMON Mon Jan  1 00:00:00 ${year}
From: ${from}
To: permits@installer.example
Subject: Building permit application received - rooftop solar PV ${i}
Date: Mon, ${String(1 + (i % 27)).padStart(2, "0")} Mar ${year} 10:00:00 -0700
Content-Type: text/plain

Your building permit application for the rooftop solar photovoltaic system has been received (notice ${i}). ${body}

`;
const mboxOf = (n: number, from: string, body: (i: number) => string, years: number[], offset = 0): string =>
  Array.from({ length: n }, (_, i) => message(offset + i, from, body(i), years[i % years.length])).join("");
const importMail = (mboxText: string, ahj: string, state = "OR") =>
  KB.importMboxKnowledge(db, { orgId: "default", mboxText, defaultState: state, defaultAhj: ahj, sourceLabel: `fixture ${ahj}` }, { enrich: async () => null });
const rowsOf = (agency: string): Array<Record<string, unknown>> =>
  db.query<Record<string, unknown>>("SELECT * FROM agency_notice_systems WHERE agency = ? ORDER BY site", [agency]);
const listed = (agency: string, now?: number) => NS.listNoticeSystems(db, now).find((n) => n.agency === agency);
const items = (agency: string) => NS.listNoticeSystemItems(db).filter((i) => i.agency === agency);

// The page fetch: saved pages only. Anything else asked fails the test.
const PAGES = new Map<string, { status: number; text: string; location?: string }>();
const asked: string[] = [];
NS.setNoticePageFetchForTests(async (url) => {
  asked.push(url);
  const p = PAGES.get(url);
  if (!p) throw new Error(`unexpected fetch ${url}`);
  return p;
});
const page = (body: string) => `<!doctype html><html><head><title>Permits</title></head><body>${body}</body></html>`;

// ── MUST PASS: 5+ system notices from one vendor host seed vendor, host and dates ───────────────────
const anytown = mboxOf(40, "Permit System <noreply@vendorportal.example>", () => "View it at https://anytown.vendorportal.example/records/view?id=REC-1 or pay at https://ipn.paymentus.com/cp/anytown", [2023, 2024, 2025, 2026]);
const firstImport = await importMail(anytown, "City of Anytown");

await check("PASS: 40 system notices from one vendor host seed vendor, host, mail domain and first/last seen, as seeded from mail", () => {
  assert.equal(firstImport.noticeSystems?.evidence, 40, JSON.stringify(firstImport.noticeSystems));
  const rows = rowsOf("City of Anytown");
  assert.equal(rows.length, 1, JSON.stringify(rows));
  const r = rows[0];
  assert.equal(r.vendor, "vendorportal.example");
  assert.equal(r.host, "anytown.vendorportal.example");
  assert.equal(r.mail_domain, "vendorportal.example");
  assert.equal(r.notice_count, 40);
  assert.equal(r.source, "mail");
  assert.equal(String(r.first_seen).slice(0, 4), "2023");
  assert.equal(String(r.last_seen).slice(0, 4), "2026");
  const l = listed("City of Anytown");
  assert.equal(l?.tier, "seeded");
  assert.match(l?.words ?? "", /^Seeded from agency mail \(40 notices, 2023 to 2026\); not checked$/);
});

await check("EXCLUDE: the payment processor linked in the same notices is not stored (no row, no host, no mail domain on it)", () => {
  const all = JSON.stringify(rowsOf("City of Anytown"));
  assert.doesNotMatch(all, /paymentus/);
  assert.ok(NS.excludedHostReason("ipn.paymentus.com"));
  assert.ok(NS.excludedHostReason("epay.vendorportal.example"), "a pay host on any domain");
});

await check("EXCLUDE: no raw message text, record number, path, name or address enters the shared row", () => {
  const all = JSON.stringify(rowsOf("City of Anytown"));
  assert.doesNotMatch(all, /REC-1|records\/view|rooftop|installer\.example|notice \d/);
  assert.equal(NS.cleanAgency("1234 Main St"), "", "a street number is not an agency");
  assert.equal(NS.cleanAgency("permits@anytown.example"), "", "an address is not an agency");
});

await check("PASS: re-importing the same mailbox adds nothing (duplicates are skipped before evidence is read)", async () => {
  const again = await importMail(anytown, "City of Anytown");
  assert.equal(again.noticeSystems?.evidence ?? 0, 0);
  assert.equal(rowsOf("City of Anytown")[0].notice_count, 40);
});

// ── MUST EXCLUDE: wording only, and the kill check ───────────────────────────────────────────────
const wordingBody = () => "Please upload your corrections in ePlan through the city portal.";
const wordingMbox = mboxOf(8, "Plans Examiner <examiner@wordtown.gov>", wordingBody, [2025, 2026]);
await check("EXCLUDE: wording-only evidence (\"ePlan\", \"portal\", from the agency's own .gov staff) seeds nothing", async () => {
  const r = await importMail(wordingMbox, "City of Wordtown");
  assert.equal(r.noticeSystems?.evidence ?? 0, 0, JSON.stringify(r.noticeSystems));
  assert.equal(rowsOf("City of Wordtown").length, 0);
});

await check("KILL CHECK: the same wording-only fixture with the evidence rule OFF would have seeded", () => {
  const msgs = Array.from({ length: 8 }, (_, i) => ({ state: "OR", agency: "City of Wordtown Kill", workflow: "permit", from: "Plans Examiner <examiner@wordtown.gov>", body: wordingBody(), date: `2026-03-${String(1 + i).padStart(2, "0")}T10:00:00Z` }));
  assert.equal(msgs.map((m) => NS.noticeEvidenceOf(m)).filter(Boolean).length, 0, "rule on: nothing");
  NS._setNoticeEvidenceRuleForTests(false);
  try {
    const ev = msgs.map((m) => NS.noticeEvidenceOf(m)).filter((e): e is NonNullable<typeof e> => !!e);
    assert.equal(ev.length, 8, "rule off: every wording-only notice becomes evidence");
    NS.recordNoticeEvidence(db, ev);
    assert.equal(rowsOf("City of Wordtown Kill").length, 1, "rule off: it would have seeded");
  } finally {
    NS._setNoticeEvidenceRuleForTests(true);
    db.run("DELETE FROM agency_notice_systems WHERE agency = 'City of Wordtown Kill'");
  }
});

// ── MUST EXCLUDE: payment processor and utility hosts as the sender ────────────────────────────────
await check("EXCLUDE: notices sent by a payment processor seed nothing", async () => {
  await importMail(mboxOf(8, "Payments <noreply@paymentus.com>", () => "Receipt for your permit fee. https://ipn.paymentus.com/receipt", [2026]), "City of Paytown");
  await importMail(mboxOf(8, "City Payments <noreply@citypay.example>", () => "Fee paid. https://citypay.example/r", [2026]), "City of Paytown");
  assert.equal(rowsOf("City of Paytown").length, 0, JSON.stringify(rowsOf("City of Paytown")));
});

await check("EXCLUDE: a utility's interconnection host never lands on an agency row", async () => {
  await importMail(mboxOf(8, "Interconnection <noreply@powerclerk.com>", () => "Status update https://examplepower.powerclerk.com/MvcProjectSummary", [2026]), "City of Gridtown");
  assert.equal(rowsOf("City of Gridtown").length, 0);
  const ev = NS.noticeEvidenceOf({ state: "OR", agency: "City of Gridtown", workflow: "permit", from: "noreply@powerclerk.com", body: "https://examplepower.powerclerk.com/x", date: "2026-01-01T00:00:00Z" });
  assert.equal(ev, null);
  assert.match(NS.excludedHostReason("examplepower.powerclerk.com"), /rule 5/);
});

// ── MUST EXCLUDE: the importer's or a client's own system is never an agency's (Helm's review, rule 6) ──
await check("EXCLUDE: a client's own system (notifications@ + app. link), a client's design firm, and the mailbox's own domain never seed an agency row", async () => {
  createClient(db, { companyName: "Acme Solar Test Co", contactEmail: "office@acmesolar.example" });
  createClient(db, { companyName: "Design Partner Test Co", contactEmail: "plans@designfirm.example" });
  createClient(db, { companyName: "Platform Note Test Co", contactEmail: "ops@notetown.example", notes: "We file at https://aca-prod.accela.com/NOTETOWN and https://examplepower.powerclerk.com" });
  assert.ok(!NS.ownSitesOf(db).has("accela.com") && !NS.ownSitesOf(db).has("powerclerk.com"), "a recognised platform named in a client's note is never one of our sites");
  assert.ok(NS.ownSitesOf(db).has("acmesolar.example") && NS.ownSitesOf(db).has("designfirm.example"));
  await importMail(mboxOf(8, "Acme Updates <notifications@acmesolar.example>", () => "Job board: https://app.acmesolar.example/jobs/77", [2026]), "City of Owntown");
  await importMail(mboxOf(8, "Design Firm <noreply@designfirm.example>", () => "Plans ready https://portal.designfirm.example/p/1", [2026], 50), "City of Owntown");
  // The imported mailbox's own domain (To: permits@installer.example): its own system's mail.
  await importMail(mboxOf(8, "Installer CRM <noreply@installer.example>", () => "https://crm.installer.example/x", [2026], 80), "City of Owntown");
  assert.equal(rowsOf("City of Owntown").length, 0, JSON.stringify(rowsOf("City of Owntown")));
  // A client's link inside an agency vendor's notice is dropped; the vendor still seeds.
  const ev = NS.noticeEvidenceOf({ state: "OR", agency: "City of Owntown", workflow: "permit", from: "noreply@vendorportal.example", to: "permits@installer.example", body: "https://app.acmesolar.example/x https://owntown.vendorportal.example/r", date: "2026-01-01T00:00:00Z" }, NS.ownSitesOf(db));
  assert.equal(ev?.host, "owntown.vendorportal.example");
  // Without the own-site rule the client's system WOULD have been evidence (the guard bites).
  assert.ok(NS.noticeEvidenceOf({ state: "OR", agency: "City of Owntown", workflow: "permit", from: "notifications@acmesolar.example", body: "https://app.acmesolar.example/jobs", date: "2026-01-01T00:00:00Z" }));
  assert.equal(NS.noticeEvidenceOf({ state: "OR", agency: "City of Owntown", workflow: "permit", from: "notifications@acmesolar.example", body: "https://app.acmesolar.example/jobs", date: "2026-01-01T00:00:00Z" }, NS.ownSitesOf(db)), null);
});

// ── MUST EXCLUDE: a person's row is never written; a differing read is a conflict ───────────────────
const nowIso = new Date().toISOString();
db.run(
  `INSERT INTO permit_utility_knowledge (id, profile_key, state, ahj, utility, portal_name, portal_url, confidence, first_seen_at, last_learned_at, updated_at, verified_at)
   VALUES ('kb-bigtown', 'or|city of bigtown|', 'OR', 'City of Bigtown', '', 'Bigtown Permits', 'https://bigtown.othervendor.example/apply', 'verified', ?, ?, ?, ?)`,
  [nowIso, nowIso, nowIso, nowIso],
);
await check("EXCLUDE: a person-verified knowledge row whose portal is on another site is untouched; the mail read becomes a conflict item, nothing seeded", async () => {
  const before = JSON.stringify(db.get("SELECT * FROM permit_utility_knowledge WHERE id = 'kb-bigtown'"));
  await importMail(mboxOf(6, "noreply@vendorportal.example", () => "https://bigtown.vendorportal.example/r", [2026]), "City of Bigtown");
  assert.equal(rowsOf("City of Bigtown").length, 0);
  const it = items("City of Bigtown");
  assert.equal(it.length, 1, JSON.stringify(it));
  assert.equal(it[0].kind, "conflict");
  assert.match(it[0].detail, /a person verified othervendor\.example/);
  const after = db.get<Record<string, unknown>>("SELECT * FROM permit_utility_knowledge WHERE id = 'kb-bigtown'");
  assert.equal(String(after?.portal_url), "https://bigtown.othervendor.example/apply");
  assert.equal(String(after?.verified_at), nowIso);
  assert.ok(before.includes("othervendor"));
});

await check("EXCLUDE: a person-verified notice-system row is unchanged by a later import; a differing site is a conflict item", async () => {
  await importMail(mboxOf(6, "noreply@vendorportal.example", () => "https://keeptown.vendorportal.example/r", [2025]), "City of Keeptown");
  assert.equal(NS.verifyNoticeSystem(db, { state: "OR", agency: "City of Keeptown", site: "vendorportal.example" }, "Staff Person"), true);
  const before = JSON.stringify(rowsOf("City of Keeptown"));
  await importMail(mboxOf(6, "noreply@newvendor.example", () => "https://keeptown.newvendor.example/r", [2026], 100), "City of Keeptown");
  await importMail(mboxOf(6, "noreply@vendorportal.example", () => "https://keeptown2.vendorportal.example/r", [2026], 200), "City of Keeptown");
  assert.equal(JSON.stringify(rowsOf("City of Keeptown")), before, "no row added or changed");
  const it = items("City of Keeptown");
  assert.ok(it.some((i) => i.kind === "conflict" && i.site === "newvendor.example"), JSON.stringify(it));
  const l = listed("City of Keeptown");
  assert.equal(l?.tier, "verified");
  assert.match(l?.words ?? "", /^Verified by Staff Person, \d{4}-\d{2}-\d{2}$/);
  assert.equal(await NS.checkNoticeSystemPage(db, { state: "OR", agency: "City of Keeptown", site: "vendorportal.example" }, "https://www.keeptownor.gov/permits"), null, "a person's row is never checked");
});

// ── MUST PASS: a move to a new host is a "may have changed" item ────────────────────────────────────
await check("PASS: an agency whose notices move to a new host gets a \"may have changed\" item", async () => {
  await importMail(mboxOf(10, "noreply@vendorportal.example", () => "https://movetown.vendorportal.example/r", [2022, 2023]), "City of Movetown");
  assert.equal(items("City of Movetown").length, 0, "nothing on the first read");
  await importMail(mboxOf(6, "noreply@newvendor.example", () => "https://movetown.newvendor.example/r", [2026], 300), "City of Movetown");
  const it = items("City of Movetown");
  assert.ok(it.some((i) => i.kind === "may_have_changed" && /newvendor\.example/.test(i.detail)), JSON.stringify(it));
  assert.ok(it.some((i) => i.kind === "may_have_changed" && /last seen 2023/.test(i.detail)), "unseen for a year while the agency's mail continues");
});

await check("PASS: a new link host on the same vendor is also a \"may have changed\" item", async () => {
  await importMail(mboxOf(3, "noreply@vendorportal.example", () => "https://anytown-new.vendorportal.example/r", [2026], 500), "City of Anytown");
  assert.ok(items("City of Anytown").some((i) => i.kind === "may_have_changed" && /anytown-new\.vendorportal\.example/.test(i.detail)));
  assert.equal(rowsOf("City of Anytown")[0].host, "anytown.vendorportal.example", "the most-seen host stays the host");
});

// ── The doors: never a launch target, never read by filing code ────────────────────────────────────
await check("EXCLUDE: the seeded host is refused as a launch target by the existing channel predicate (a person verified another portal; a permit vendor on the NEM track)", () => {
  const seeded = `https://${String(rowsOf("City of Anytown")[0].host)}/`;
  const entity = { scope: "ahj" as const, state: "OR", name: "City of Anytown", ownPortals: [], verifiedPortals: ["https://anytown.gov-filing.example/"], otherClaims: [] };
  const fit = hostFitsTrackAndEntity("permit", entity, seeded, "kb");
  assert.equal(fit.fits, false, fit.reason);
  assert.equal(fit.code, "platform_conflict");
  const ev = NS.noticeEvidenceOf({ state: "OR", agency: "City of Acceltown", workflow: "permit", from: "noreply@accela.com", body: "https://aca-prod.accela.com/ACCELTOWN/Cap/CapDetail.aspx", date: "2026-01-01T00:00:00Z" });
  assert.ok(ev?.host, JSON.stringify(ev));
  const nem = hostFitsTrackAndEntity("nem", null, `https://${ev!.host}/`, "kb");
  assert.equal(nem.fits, false, nem.reason);
});

await check("EXCLUDE: no filing, portal or send code reads the notice-system table or module (it is the notice system, never where to file)", () => {
  const src = path.join(REPO, "backend", "src");
  const files = fs.readdirSync(src).filter((f) => f.endsWith(".ts"));
  const tableUsers = files.filter((f) => fs.readFileSync(path.join(src, f), "utf8").includes("agency_notice_systems")).sort();
  assert.deepEqual(tableUsers, ["db.ts", "noticeSystems.ts"]);
  const importers = files.filter((f) => /["']\.\/noticeSystems["']/.test(fs.readFileSync(path.join(src, f), "utf8"))).sort();
  assert.deepEqual(importers, ["knowledgeBase.ts", "repository.ts", "scheduler.ts"], "only the import, the read-only knowledge listing and the page re-read");
  const repoSrc = fs.readFileSync(path.join(src, "repository.ts"), "utf8");
  const uses = repoSrc.split("\n").filter((l) => /listNoticeSystems|listNoticeSystemItems/.test(l) && !/^import /.test(l));
  assert.ok(uses.every((l) => /getKnowledgeBase|noticeSystems: listNoticeSystems/.test(l) || /return \{ profiles/.test(l)), uses.join("\n"));
  for (const f of ["portalChannel.ts", "filingDestinationProposals.ts", "filingEmail.ts", "portalDraft.ts"]) {
    const p = path.join(src, f);
    if (fs.existsSync(p)) assert.doesNotMatch(fs.readFileSync(p, "utf8"), /noticeSystems|agency_notice_systems/, f);
  }
  const ui = fs.readFileSync(path.join(REPO, "frontend", "dashboard.js"), "utf8");
  const fn = ui.slice(ui.indexOf("function kbNoticeSystemHtml"), ui.indexOf("function renderKnowledgeProfile"));
  assert.doesNotMatch(fn, /<a\s|href=/, "the notice host is shown as text, never as a link to open");
});

// ── The two signals ───────────────────────────────────────────────────────────────────────────────
const PAGE_URL = "https://www.anytownor.gov/building/permits";
await check("PASS: mail AND the agency's own official page linking the host => official, \"Verified from <page host>, <date>\", never a person", async () => {
  PAGES.set(PAGE_URL, { status: 200, text: page(`<p>Apply and track permits online:</p><a href="https://anytown.vendorportal.example/">Online permit center</a>`) });
  const c = await NS.checkNoticeSystemPage(db, { state: "OR", agency: "City of Anytown", site: "vendorportal.example" }, PAGE_URL);
  assert.equal(c?.status, "confirmed", c?.detail);
  assert.match(c!.quote, /anytown\.vendorportal\.example/);
  const l = listed("City of Anytown");
  assert.equal(l?.tier, "official", JSON.stringify(l));
  assert.equal(l?.words, `Verified from www.anytownor.gov, ${c!.checkedAt.slice(0, 10)}`);
  assert.doesNotMatch(l!.words, /Verified by/);
  const kb = repo.getKnowledgeBase(db);
  assert.ok(kb.noticeSystems.some((n) => n.agency === "City of Anytown" && n.tier === "official"));
});

await check("PASS: the host WRITTEN in the official page's text (not linked) also names it", async () => {
  PAGES.set("https://www.anytownor.gov/written", { status: 200, text: page(`<p>Our permit system is at anytown.vendorportal.example.</p>`) });
  const c = await NS.checkNoticeSystemPage(db, { state: "OR", agency: "City of Anytown", site: "vendorportal.example" }, "https://www.anytownor.gov/written");
  assert.equal(c?.status, "confirmed", c?.detail);
});

await check("EXCLUDE: the page signal goes stale after 30 days (seeded again until re-read)", () => {
  assert.equal(listed("City of Anytown", Date.now() + NS.CONFIRM_TTL_MS + 60_000)?.tier, "seeded");
});

await check("EXCLUDE: mail alone never verifies (a strong mail signal with no page read stays seeded)", () => {
  const r = rowsOf("City of Movetown").find((x) => x.site === "vendorportal.example")!;
  assert.equal(NS.mailSignalHolds({ site: String(r.site), host: String(r.host), mailDomain: String(r.mail_domain), noticeCount: Number(r.notice_count), mailCount: Number(r.mail_count) }), true);
  assert.equal(listed("City of Movetown")?.tier, "seeded");
});

await check("EXCLUDE: a page alone never verifies (link-only mail evidence, no sender on the vendor's mail domain)", async () => {
  const ev = Array.from({ length: 6 }, (_, i) => NS.noticeEvidenceOf({ state: "OR", agency: "City of Linktown", workflow: "permit", from: "Clerk <clerk@linktown.gov>", body: "Apply at https://linktown.viewpointcloud.com/ today", date: `2026-02-0${1 + i}T10:00:00Z` }));
  assert.ok(ev.every((e) => e && e.mailDomain === "" && e.host === "linktown.viewpointcloud.com"), JSON.stringify(ev));
  NS.recordNoticeEvidence(db, ev.filter((e): e is NonNullable<typeof e> => !!e));
  PAGES.set("https://www.linktownor.gov/permits", { status: 200, text: page(`<a href="https://linktown.viewpointcloud.com/">Permits</a>`) });
  const c = await NS.checkNoticeSystemPage(db, { state: "OR", agency: "City of Linktown", site: "viewpointcloud.com" }, "https://www.linktownor.gov/permits");
  assert.equal(c?.status, "confirmed");
  assert.equal(listed("City of Linktown")?.tier, "seeded", "page confirmed, mail signal absent: still seeded");
});

await check("EXCLUDE: mail that is not consistent (under 80% from the vendor's mail domain) stays seeded even with a page", () => {
  assert.equal(NS.mailSignalHolds({ site: "vendorportal.example", host: "x.vendorportal.example", mailDomain: "vendorportal.example", noticeCount: 10, mailCount: 7 }), false);
  assert.equal(NS.mailSignalHolds({ site: "vendorportal.example", host: "x.vendorportal.example", mailDomain: "vendorportal.example", noticeCount: 4, mailCount: 4 }), false, "under 5 notices");
  assert.equal(NS.mailSignalHolds({ site: "vendorportal.example", host: "x.vendorportal.example", mailDomain: "mailer.other.example", noticeCount: 10, mailCount: 10 }), false, "mail domain off the portal's site");
});

await check("EXCLUDE: pages that never confirm — the vendor's own host, http, a redirect off the agency's host, script-only, wording-only — and the door asks nothing it refuses", async () => {
  const key = { state: "OR", agency: "City of Movetown", site: "newvendor.example" };
  // newvendor row has mail signal? 6 notices from newvendor.example: yes. Each page below must refuse.
  const n0 = asked.length;
  const vendorPage = await NS.checkNoticeSystemPage(db, key, "https://movetown.newvendor.example/about");
  assert.equal(vendorPage?.status, "refused");
  const httpPage = await NS.checkNoticeSystemPage(db, key, "http://www.movetownor.gov/permits");
  assert.equal(httpPage?.status, "refused");
  assert.equal(asked.length, n0, "the door refused both without a fetch");
  PAGES.set("https://www.movetownor.gov/redirect", { status: 302, text: "", location: "https://movetown.newvendor.example/" });
  assert.equal((await NS.checkNoticeSystemPage(db, key, "https://www.movetownor.gov/redirect"))?.status, "refused");
  PAGES.set("https://www.movetownor.gov/script", { status: 200, text: page(`<script>var p = "https://movetown.newvendor.example/";</script><!-- movetown.newvendor.example -->`) });
  assert.equal((await NS.checkNoticeSystemPage(db, key, "https://www.movetownor.gov/script"))?.status, "refused");
  PAGES.set("https://www.movetownor.gov/words", { status: 200, text: page(`<p>Submit through our ePlan portal.</p>`) });
  assert.equal((await NS.checkNoticeSystemPage(db, key, "https://www.movetownor.gov/words"))?.status, "refused");
  assert.ok(!asked.some((u) => /newvendor\.example/.test(u)), "the vendor's host is never fetched");
  assert.notEqual(listed("City of Movetown")?.tier, "official");
});

await check("EXCLUDE: a confirmation for an older host does not vouch for a changed host", () => {
  const r = { host: "new.vendorportal.example", check: { status: "confirmed" as const, pageUrl: PAGE_URL, linkUrl: "https://old.vendorportal.example/", quote: "<a href=\"https://old.vendorportal.example/\">", pageSha256: "", detail: "", checkedAt: new Date().toISOString(), host: "old.vendorportal.example" } };
  assert.equal(NS.pageSignalHolds(r), false);
});

await check("PASS: the scheduled re-read checks a due row against the agency's own cited official pages, through the door only", async () => {
  db.run(
    `INSERT INTO permit_process_lookups (profile_key, state, ahj, confidence, payload_json, looked_up_at, updated_at)
     VALUES ('or|city of movetown', 'OR', 'City of Movetown', 'seeded', ?, ?, ?)`,
    [JSON.stringify({ filing: { sourceUrl: "https://www.movetownor.gov/apply", quote: "Apply online" }, vendorPage: { sourceUrl: "https://movetown.newvendor.example/help" } }), nowIso, nowIso],
  );
  PAGES.set("https://www.movetownor.gov/apply", { status: 200, text: page(`<a href="https://movetown.newvendor.example/">Apply online</a>`) });
  assert.deepEqual(NS.officialPagesFor(db, "OR", "City of Movetown"), ["https://www.movetownor.gov/apply"], "the vendor's page is never a candidate");
  const r = await NS.recheckNoticeSystems(db, { limit: 5, now: Date.now() + 2 * NS.REFUSED_RETRY_MS });
  assert.ok(r.confirmed >= 1, JSON.stringify(r));
  const mv = rowsOf("City of Movetown").find((x) => x.site === "newvendor.example");
  assert.equal(mv?.check_status, "confirmed");
});

console.log(failures === 0 ? `\nAll ${passed}/${passed} noticeSystems checks passed.` : `\n${failures}/${passed + failures} noticeSystems check(s) FAILED.`);
NS.setNoticePageFetchForTests(null);
process.exit(failures === 0 ? 0 : 1);
