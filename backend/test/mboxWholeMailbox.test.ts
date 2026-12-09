// A WHOLE MAILBOX IS IMPORTED, AND ONLY NOTICE SENDERS ARE CLASSIFIED (#428).
//
//   (W) whole mailbox: a 10,050-message file imports every message (the reader stopped at
//       MBOX_MESSAGE_CAP = 10,000, and an export is newest first, so the OLDEST were the ones lost);
//       the 10,050th (last, oldest) message is learned; memory stays flat while it streams (the
//       file is never held whole, and the result keeps a 100-record sample, not every record).
//   (P) sender prefilter, BEFORE any classification: mail from a domain that cannot send a notice
//       (not a government, permit-vendor, utility, KB-portal or operator-named domain) is never
//       classified, never stored and never handed to the model. A forwarded agency notice passes by
//       its forwarded From line; a KB portal host's domain passes. Positive control: with
//       allSenders the same mail IS classified and reaches the (stubbed) model.
//   (T) a date window drops mail outside it before classification.
//
// KILL (verified red by hand): restore the 10,000 cap → W1/W2 fail; drop the prefilter check in
// runMboxImport → W1 and P1–P5 fail; drop the forwarded-From read → P4 fails. Holding the file whole
// (importMboxKnowledge over readFileSync) → W3 fails (~150 MB peak against ~13 MB streamed).
// REVERT-CHECK: on main (cap 10,000, no prefilter, no window) W1, W2, P1, P3–P5 and T1 fail.
//
// All mail is synthetic (no real sender, person, address or number).
//
// Run: npx tsx backend/test/mboxWholeMailbox.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import v8 from "node:v8";
import vm from "node:vm";

const { openDatabase } = await import("../src/db");
const kb = await import("../src/knowledgeBase");
const db = await openDatabase();

let failed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); console.log(`ok   - ${name}`); }
  catch (err) { failed++; console.log(`FAIL - ${name}: ${err instanceof Error ? err.message : String(err)}`); }
};

v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc") as () => void;

const AGENCY = "Testville Permit Center <noreply@permits.testville.example.gov>";
const OUTSIDER = "Deals Weekly <news@deals-weekly.example.test>";
// ~6 KB of attachment per message: the 10,050-message file is ~70 MB, so holding it whole would show.
const BLOB = Buffer.alloc(4600, 7).toString("base64").replace(/(.{76})/g, "$1\n");

function mail(i: number, from: string, subject: string, body: string, extraHeaders = ""): string {
  // An export is newest first: message 1 is the newest, the last one the oldest.
  const day = new Date(Date.UTC(2026, 5, 30) - i * 3600_000).toUTCString().replace("GMT", "+0000");
  return `From 17${String(i).padStart(8, "0")}@xxx Mon Jun 01 10:00:00 +0000 2026
From: ${from}
To: filings@keelix.example.test
Subject: ${subject}
Date: ${day}
MIME-Version: 1.0
${extraHeaders}Content-Type: multipart/mixed; boundary="mix${i}"

--mix${i}
Content-Type: text/plain; charset="utf-8"

${body}
--mix${i}
Content-Type: application/octet-stream; name="data.bin"
Content-Disposition: attachment; filename="data.bin"
Content-Transfer-Encoding: base64

${BLOB}
--mix${i}--
`;
}

// ── (W) the whole mailbox ───────────────────────────────────────────────────────────────────────
const TOTAL = 10_050;
const OUTSIDERS = new Set([7, 501, 4_000, 9_999, 10_020]);
const LAST_SUBJECT = "Solar electrical permit for the oldest notice has been issued";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mbox-whole-"));
const file = path.join(tmp, "whole.mbox");
{
  const out = fs.openSync(file, "w");
  for (let i = 1; i <= TOTAL; i++) {
    const text = i === TOTAL
      ? mail(i, AGENCY, LAST_SUBJECT, "Your solar electrical permit for the oldest notice has been issued. Permit is approved.")
      : OUTSIDERS.has(i)
        ? mail(i, OUTSIDER, `This week only ${i}`, "Big savings on garden furniture this weekend. Unsubscribe any time.")
        : mail(i, AGENCY, `Solar permit application status ${i}`, `Your solar building permit application ${i} is under review by the plans examiner.`);
    fs.writeSync(out, text);
  }
  fs.closeSync(out);
}
const fileBytes = fs.statSync(file).size;

const modelSaw: string[] = [];
const enrich = async (input: { redactedEmailText: string }) => { modelSaw.push(input.redactedEmailText); return null; };

// Peak memory is the process's maximum resident set (the kernel's high-water mark, so a whole-file
// load is seen even when no timer could run during it), plus the heap retained after the import.
const maxRss = (): number => process.resourceUsage().maxRSS * 1024;
gc();
const rssPeakBefore = maxRss();
const heapBefore = process.memoryUsage().heapUsed;
const started = Date.now();
const whole = await kb.importMboxKnowledgeFromFile(db, { orgId: "default", filePath: file, sourceLabel: "whole.mbox" }, { enrich });
const rssGrowth = maxRss() - rssPeakBefore;
gc();
const heapAfter = process.memoryUsage().heapUsed;
console.log(`#    ${TOTAL} messages, ${(fileBytes / 1e6).toFixed(0)} MB, ${((Date.now() - started) / 1000).toFixed(1)} s; peak RSS +${(rssGrowth / 1e6).toFixed(1)} MB, heap +${((heapAfter - heapBefore) / 1e6).toFixed(1)} MB retained`);

await check("W1 every one of the 10,050 messages is read (no 10,000 cap)", () => {
  assert.equal(whole.messagesScanned, TOTAL);
  assert.equal(whole.prefilteredOut, OUTSIDERS.size);
  assert.equal(whole.learningEvents + whole.duplicateMessages + whole.skippedMessages, TOTAL - OUTSIDERS.size, JSON.stringify(whole.bucketCounts));
});
await check("W2 the last (oldest) message, past the old cap, is learned", () => {
  const row = db.get<{ bucket: string; sample: string }>("SELECT bucket, sample FROM mbox_learning_records WHERE sample LIKE ?", ["%oldest notice has been issued%"]);
  assert.ok(row, "the 10,050th message left no learning record");
  assert.equal(row!.bucket, "permit_approval");
});
await check("W3 flat memory: the file is streamed, never held whole", () => {
  assert.ok(rssGrowth < fileBytes / 2, `peak memory grew ${(rssGrowth / 1e6).toFixed(1)} MB for a ${(fileBytes / 1e6).toFixed(0)} MB file`);
  assert.ok(heapAfter - heapBefore < 16e6, `retained ${(heapAfter - heapBefore) / 1e6} MB after the import`);
  assert.ok(whole.extractedRecords.length <= 100, `result kept ${whole.extractedRecords.length} records`);
});
await check("P1 an outside sender is never classified: no learning record, no bucket count", () => {
  assert.equal(db.get<{ c: number }>("SELECT COUNT(*) c FROM mbox_learning_records WHERE sample LIKE '%garden furniture%' OR sample LIKE '%This week only%'")?.c, 0);
  assert.equal(whole.bucketCounts.spam_irrelevant, 0, JSON.stringify(whole.bucketCounts));
});
await check("P1b the dropped senders are named by domain and count (no address), so a missed agency can be added", () => {
  assert.deepEqual(whole.prefilteredSenderDomains, [{ domain: "deals-weekly.example.test", count: OUTSIDERS.size }]);
  assert.ok(!JSON.stringify(whole.prefilteredSenderDomains).includes("news@"));
});
await check("P2 …and never reaches the model", () => {
  assert.ok(!modelSaw.some((t) => /garden furniture|This week only/.test(t)), "an outside sender's mail reached the model stub");
});
fs.rmSync(tmp, { recursive: true, force: true });

// ── (P) the prefilter's other doors, and its positive control ────────────────────────────────────
const small = (msgs: string[]) => msgs.join("\n");
const outsider = mail(1, OUTSIDER, "Weekend sale", "Big savings on patio chairs this weekend.");
await check("P3 positive control: with allSenders the same mail IS classified and reaches the model", async () => {
  const seen: string[] = [];
  const r = await kb.importMboxKnowledge(db, { orgId: "default", mboxText: small([outsider]), sourceLabel: "control.mbox", senderPrefilter: false },
    { enrich: async (i: { redactedEmailText: string }) => { seen.push(i.redactedEmailText); return null; } });
  assert.equal(r.prefilteredOut, 0);
  assert.equal(r.bucketCounts.spam_irrelevant, 1);
  assert.ok(seen.some((t) => /patio chairs/.test(t)), "control: the stub saw nothing, so P2 proves nothing");
  const filtered: string[] = [];
  const f = await kb.importMboxKnowledge(db, { orgId: "default", mboxText: small([outsider.replace("Weekend sale", "Weekend sale 2")]), sourceLabel: "control.mbox", senderPrefilter: true },
    { enrich: async (i: { redactedEmailText: string }) => { filtered.push(i.redactedEmailText); return null; } });
  assert.equal(f.prefilteredOut, 1);
  assert.equal(filtered.length, 0);
});
await check("P4 a forwarded agency notice passes by its forwarded From line; a plain staff email does not", async () => {
  const fwd = mail(2, "Staff Person <staff@keelix.example.test>", "Fwd: Solar permit corrections required",
    "---------- Forwarded message ---------\nFrom: Testville Permit Center <noreply@permits.testville.example.gov>\nDate: Mon, Jun 1, 2026\nSubject: Solar permit corrections required\n\nCorrections are required on your solar permit. Please revise the site plan and resubmit.");
  const chat = mail(3, "Staff Person <staff@keelix.example.test>", "Lunch on Friday?", "Solar permit team lunch on Friday, who is in?");
  const r = await kb.importMboxKnowledge(db, { orgId: "default", mboxText: small([fwd, chat]), sourceLabel: "fwd.mbox", senderPrefilter: true }, { enrich });
  assert.equal(r.prefilteredOut, 1, JSON.stringify(r));
  assert.equal(r.learningEvents, 1, JSON.stringify(r.bucketCounts));
});
await check("P5 a utility platform, a permit vendor, a KB portal host and an operator-named domain pass", async () => {
  db.run("UPDATE permit_utility_knowledge SET portal_url = ? WHERE profile_key = (SELECT profile_key FROM permit_utility_knowledge LIMIT 1)", ["https://permits.testville-city.test/apply"]);
  const msgs = [
    mail(4, "Customer Generation <donotreply@powerclerk.com>", "Interconnection application received", "Your interconnection application for the solar system has been received and is under review."),
    mail(5, "Citizen Access <noreply@accela.com>", "Permit record received", "Your solar building permit application has been received and is under review."),
    mail(6, "Permits <desk@mail.testville-city.test>", "Permit received", "Your solar building permit application has been received and is under review."),
    mail(7, "Building Office <desk@othertown-building.test>", "Permit received", "Your solar building permit application has been received and is under review."),
  ];
  const r = await kb.importMboxKnowledge(db, { orgId: "default", mboxText: small(msgs), sourceLabel: "doors.mbox", senderPrefilter: true, senderDomains: ["othertown-building.test"] }, { enrich });
  assert.equal(r.prefilteredOut, 0, JSON.stringify(r));
  const without = await kb.importMboxKnowledge(db, { orgId: "default", mboxText: small([mail(8, "Building Office <desk@othertown-building.test>", "Permit received 2", "Your solar building permit application has been received.")]), sourceLabel: "doors.mbox", senderPrefilter: true }, { enrich });
  assert.equal(without.prefilteredOut, 1, "an unnamed .test domain must not pass on its own");
});

// ── (T) the date window ─────────────────────────────────────────────────────────────────────────
await check("T1 a date window drops mail outside it before classification", async () => {
  const msgs = [10, 4_000, 6_000].map((i) => mail(i, AGENCY, `Window check ${i}`, `Your solar permit application ${i} is under review.`));
  const r = await kb.importMboxKnowledge(db, { orgId: "default", mboxText: small(msgs), sourceLabel: "window.mbox", since: "2026-04-01", until: "2026-06-29" }, { enrich });
  assert.equal(r.messagesScanned, 3);
  assert.equal(r.outsideDateWindow, 2, JSON.stringify(r));
  assert.equal(r.learningEvents, 1);
});

if (failed) { console.log(`FAIL - ${failed} check(s) failed`); process.exit(1); }
console.log("ok   - mboxWholeMailbox: all checks passed");
