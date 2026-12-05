// AGENCY FOLLOW-UPS (owner ask 2026-12-04: "if the AHJ isn't approved within their SLA it sends out an
// email to them to follow up"; card: fully automatic from day one; "Don't send emails for any
// Infinity projects" → a per-client switch).
//
//   MUST PASS    — a filing past its expected time + grace gets ONE polite status-check email, to the
//                  person-verified status address, quoting the record number and our Ref tag; the next
//                  goes only after the interval, and none past the cap; the agency's reply is placed
//                  back on the job by our Message-ID; a person's button sends a due follow-up when
//                  automatic sending is off; clients on file when v100 runs start switched off.
//   MUST NOT     — a follow-up before it is due; any email with no person-verified address (a verified
//                  FILING address is only a pre-fill); any email with no expected time on record; any
//                  email (button included) for a client switched off; an account number in the email;
//                  a follow-up while a correction round is open.
//
// Synthetic data only. No network: delivery goes through the injected sender.
//   npx tsx backend/test/reviewFollowups.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "review-followups-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
process.env.SESSION_ENCRYPTION_KEY = process.env.SESSION_ENCRYPTION_KEY || "review-followups-test-key-not-a-real-secret";
for (const k of ["SMTP_HOST", "SMTP_FROM", "REVIEW_FOLLOWUP_ALLOW_SEND", "REVIEW_FOLLOWUP_GRACE_DAYS", "REVIEW_FOLLOWUP_INTERVAL_DAYS", "REVIEW_FOLLOWUP_MAX", "ANTHROPIC_API_KEY", "CLIENT_NOTIFICATIONS"]) delete process.env[k];

const { openDatabase } = await import("../src/db");
const { createClient, updateClient, getClient } = await import("../src/clients");
const { createProject, getProjectDetail } = await import("../src/repository");
const tracks = await import("../src/submittalTracks");
const { agencySampleKey } = await import("../src/agencyEstimate");
const { utilityFilingKey } = await import("../src/utilityFilingLookup");
const { filingEmailReplyProject } = await import("../src/filingEmail");
const rf = await import("../src/reviewFollowups");

let failures = 0;
const run = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.stack || err.message : String(err)}`); }
};

const db = await openDatabase();
const DAY = 86_400_000;
const ACCOUNT = "7700112233";
const RECORD = "NEM-445566";
const UTILITY = "PGE";
const STATE = "OR";
const STATUS_ADDRESS = "interconnection@example-utility.test";
const STATUS_PAGE = "https://www.example-utility.test/solar/contact";
const authority = { kind: "utility" as const, state: STATE, name: UTILITY, table: "utility_filing_lookups" as const, profileKey: utilityFilingKey(STATE, UTILITY) };

const outbox: Array<{ to: string; subject: string; body: string; messageId: string }> = [];
const send = async (to: string, subject: string, body: string, o: { messageId: string }): Promise<void> => { outbox.push({ to, subject, body, messageId: o.messageId }); };

let seq = 0;
function makeProject(clientId: string): string {
  seq++;
  const detail = createProject(db, {
    clientId, owner: `Synthetic Owner ${seq}`, street: `${100 + seq} Test Ln`, city: "Salem", state: STATE,
    ahj: "Salem", utility: UTILITY, dcKw: "7", acKw: "5", interconnectionMethod: "Net metering",
  } as never);
  db.run("UPDATE projects SET account_number = ? WHERE id = ?", [ACCOUNT, detail.project.id]);
  return detail.project.id;
}
function fileNem(projectId: string, submittedAt: Date): void {
  const { project } = getProjectDetail(db, projectId);
  assert.ok(tracks.requiredTracks(project).includes("nem"), "fixture has no NEM track");
  tracks.markTrackSubmitted(db, project, "nem", { applicationNumber: RECORD, submittedAt: submittedAt.toISOString() });
}
const itemOf = (projectId: string, now: Date) => rf.reviewFollowupQueue(db, null, { now, projectId, smtp: true, autoSend: true }).find((i) => i.track === "nem");

// FIVE OF OUR OWN timed NEM filings with this utility: 10..20 days, 9 in 10 within 20.
const client = createClient(db, { companyName: "Followup Solar LLC", ccbLicenseNumber: "999001", businessEmail: "office@followup.test" });
{
  const key = agencySampleKey({ nem: true, state: STATE, agency: "", utility: UTILITY })!;
  [10, 12, 14, 16, 20].forEach((days, i) => {
    const pid = makeProject(client.id);
    db.run("INSERT INTO permit_timeline_samples (id, project_id, profile_key, track, milestone, start_at, end_at, days, created_at) VALUES (?, ?, ?, 'nem', 'issued', ?, ?, ?, ?)",
      [`s${i}`, pid, key, "2026-01-01T00:00:00Z", "2026-01-20T00:00:00Z", days, "2026-01-20T00:00:00Z"]);
  });
}

const T0 = new Date("2026-11-01T16:00:00Z");
const at = (d: number) => new Date(T0.getTime() + d * DAY);

await run("a stated review time reads as calendar days (the longer end of a range)", () => {
  assert.equal(rf.statedReviewDays("10 business days"), 14);
  assert.equal(rf.statedReviewDays("2-3 weeks"), 21);
  assert.equal(rf.statedReviewDays("up to 30 days"), 30);
  assert.equal(rf.statedReviewDays("Allow 5 working days for review"), 7);
  assert.equal(rf.statedReviewDays("varies"), null);
});

await run("a utility's stated time counts when a person verified it, or OFFICIAL (quote found in Keelix's own read); never a model's quote alone", () => {
  const key = utilityFilingKey(STATE, "Sample Municipal Power");
  const payload = { reviewTime: { value: "10 business days", sourceUrl: "https://www.samplecity-zz.gov/power/solar", quote: "Allow 10 business days for review of your application.", origin: "lookup" } };
  db.run("INSERT INTO utility_filing_lookups (profile_key, state, utility, confidence, payload_json, looked_up_at, updated_at) VALUES (?, ?, ?, 'seeded', ?, ?, ?)",
    [key, STATE, "Sample Municipal Power", JSON.stringify(payload), T0.toISOString(), T0.toISOString()]);
  const input = { nem: true, state: STATE, agency: "", utility: "Sample Municipal Power" };
  assert.equal(rf.expectedReviewTime(db, input), null, "an unverified (model-quoted) utility time started the clock");
  // Stamped official by the lookup's own read (fetchedAt), on a government host: counts without a person.
  const stampedPayload = { reviewTime: { ...payload.reviewTime, tier: "official", fetchedAt: new Date(Date.now() - 5 * DAY).toISOString(), boundBy: "names_utility" } };
  db.run("UPDATE utility_filing_lookups SET payload_json = ? WHERE profile_key = ?", [JSON.stringify(stampedPayload), key]);
  assert.equal(rf.expectedReviewTime(db, input)?.days, 14, "an official utility time did not count");
  // A tier on a host that is not official today counts for nothing.
  const offHost = { reviewTime: { ...stampedPayload.reviewTime, sourceUrl: "https://www.sample-power-co.test/solar" } };
  db.run("UPDATE utility_filing_lookups SET payload_json = ? WHERE profile_key = ?", [JSON.stringify(offHost), key]);
  assert.equal(rf.expectedReviewTime(db, input), null, "a tier on a non-official host counted");
  db.run("UPDATE utility_filing_lookups SET payload_json = ? WHERE profile_key = ?", [JSON.stringify(payload), key]);
  db.run("UPDATE utility_filing_lookups SET confidence = 'verified', verified_at = ?, verified_by = 'Pat Example' WHERE profile_key = ?", [T0.toISOString(), key]);
  const v = rf.expectedReviewTime(db, input);
  assert.equal(v?.days, 14);
  assert.equal(v?.basis, "agency_stated");
});

await run("the utility lookup stamps its review time official only when its own read holds the quote AND the page is bound to THIS utility", async () => {
  const { stampOfficialReviewTime } = await import("../src/utilityFilingLookup");
  const ctx = { utility: "Sample Municipal Power", state: STATE, ownHosts: [] as string[] };
  const rt = { value: "10 business days", sourceUrl: "https://www.samplecity-zz.gov/power/solar", quote: "Allow 10 business days for review of your application.", origin: "lookup" as const };
  const readerWith = (text: string) => ({ read: async (url: string) => ({ ok: true, url, finalUrl: url, text, links: [] }) }) as never;
  const ours = "Sample Municipal Power net metering. Allow 10 business days for review of your application. Thanks.";
  const yes = await stampOfficialReviewTime(rt, ctx, readerWith(ours));
  assert.equal(yes.tier, "official");
  assert.equal(yes.boundBy, "names_utility");
  assert.ok(yes.fetchedAt);
  assert.equal((await stampOfficialReviewTime(rt, ctx, readerWith("Sample Municipal Power. Call us."))).tier, undefined, "stamped with the quote missing from the page");
  // MUST EXCLUDE (Helm's probe): another utility's .gov page with the same words.
  const elsewhere = await stampOfficialReviewTime({ ...rt, value: "20 business days", quote: "Applications are reviewed within 20 business days." }, ctx,
    readerWith("City of Elsewhere Light and Power. Applications are reviewed within 20 business days."));
  assert.equal(elsewhere.tier, undefined, "another city's utility page landed official");
  // MUST EXCLUDE: a state regulator page naming a DIFFERENT utility beside the quote.
  const regulator = await stampOfficialReviewTime({ ...rt, sourceUrl: "https://puc.state.zz.gov/solar" }, ctx,
    readerWith("Brightwater Valley Electric: Allow 10 business days for review of your application."));
  assert.equal(regulator.tier, undefined, "a regulator page about another utility landed official");
  // MUST EXCLUDE: a state's .us host for another state.
  const otherState = await stampOfficialReviewTime({ ...rt, sourceUrl: "https://www.ci.sampleton.wa.us/power" }, ctx, readerWith(ours));
  assert.equal(otherState.tier, undefined, "another state's .us page landed official");
  // MUST EXCLUDE: a quote that denies the time.
  const denied = await stampOfficialReviewTime({ ...rt, quote: "Applications are no longer reviewed within 10 business days." }, ctx,
    readerWith("Sample Municipal Power. Applications are no longer reviewed within 10 business days."));
  assert.equal(denied.tier, undefined, "a denied time landed official");
  // Not a government host and not the utility's own: never.
  assert.equal((await stampOfficialReviewTime({ ...rt, sourceUrl: "https://www.sample-power-co.test/solar" }, ctx, readerWith(ours))).tier, undefined);
  // The utility's own recorded host: bound by the host.
  const own = await stampOfficialReviewTime({ ...rt, sourceUrl: "https://www.sample-power-co.test/solar" }, { ...ctx, ownHosts: ["www.sample-power-co.test"] }, readerWith("Allow 10 business days for review of your application."));
  assert.equal(own.boundBy, "own_host");
  const smuggled = await stampOfficialReviewTime({ ...rt, tier: "official", boundBy: "own_host" } as never, ctx, null);
  assert.equal(smuggled.tier, undefined, "a tier arriving without a read survived");
});

await run("on read: a stamp holds only while bound, fresh and not denied", async () => {
  const { officialReviewTimeHolds, OFFICIAL_REVIEW_TIME_MAX_AGE_DAYS } = await import("../src/utilityFilingLookup");
  const now = new Date("2026-12-05T00:00:00Z");
  const base = { value: "10 business days", sourceUrl: "https://www.samplecity-zz.gov/power/solar", quote: "Allow 10 business days for review.", origin: "lookup" as const, tier: "official" as const, fetchedAt: "2026-11-01T00:00:00Z" };
  const input = { utility: "Sample Municipal Power", state: STATE, ownHosts: [] as string[], now };
  assert.equal(officialReviewTimeHolds({ ...base, boundBy: "names_utility" }, input), true);
  assert.equal(officialReviewTimeHolds(base, input), false, "a government page with no binding held");
  assert.equal(officialReviewTimeHolds({ ...base, boundBy: "own_host" }, input), false, "an own-host binding held on a host that is not the utility's own today");
  const old = new Date(now.getTime() - (OFFICIAL_REVIEW_TIME_MAX_AGE_DAYS + 1) * DAY).toISOString();
  assert.equal(officialReviewTimeHolds({ ...base, boundBy: "names_utility", fetchedAt: old }, input), false, "a stale stamp held");
  assert.equal(officialReviewTimeHolds({ ...base, boundBy: "names_utility", quote: "Not reviewed within 10 business days any more." }, input), false, "a denied quote held");
});

const pid = makeProject(client.id);
fileNem(pid, T0);

await run("the expected time is the agency's own 9-in-10 figure, never a prior", () => {
  const item = itemOf(pid, at(5))!;
  assert.ok(item, "no item for a filed NEM track");
  assert.equal(item.expected?.days, 20);
  assert.equal(item.expected?.basis, "own");
  assert.equal(item.recordNumber, RECORD);
  assert.equal(item.state, "waiting");
  assert.equal(item.dueAt?.slice(0, 10), at(23).toISOString().slice(0, 10), "due at expected + 3 days' grace");
});

await run("MUST NOT: no person-verified status address → nothing sends, even when due", async () => {
  const r = await rf.sendReviewFollowup(db, pid, "nem", { by: { kind: "automatic" }, now: at(24), send });
  assert.equal(r.status, "refused");
  assert.match(r.reason, /No person has verified/);
  assert.equal(outbox.length, 0);
});

await run("MUST NOT: a verified FILING address is only a pre-fill, never used on its own", async () => {
  db.run(
    `INSERT INTO utility_filing_lookups (profile_key, state, utility, payload_json, looked_up_at, updated_at, filing_email_json)
     VALUES (?, ?, ?, '{}', ?, ?, ?)`,
    [authority.profileKey, STATE, UTILITY, T0.toISOString(), T0.toISOString(), JSON.stringify({ address: "apps@example-utility.test", sourceUrl: STATUS_PAGE, quote: "Email applications to apps@example-utility.test", verifiedBy: "Pat Example", verifiedAt: T0.toISOString() })],
  );
  const item = itemOf(pid, at(24))!;
  assert.equal(item.suggestedContact?.address, "apps@example-utility.test");
  assert.equal(item.contact, null);
  const r = await rf.sendReviewFollowup(db, pid, "nem", { by: { kind: "automatic" }, now: at(24), send });
  assert.equal(r.status, "refused");
  assert.equal(outbox.length, 0);
});

await run("a status address needs a named person and its words on the agency's own page", () => {
  assert.equal(rf.setFollowupContact(db, authority, { address: STATUS_ADDRESS, sourceUrl: STATUS_PAGE, quote: `Status questions: ${STATUS_ADDRESS}` }, "").saved, false);
  assert.equal(rf.setFollowupContact(db, authority, { address: "someone@gmail.com", sourceUrl: STATUS_PAGE, quote: "Status questions: someone@gmail.com" }, "Pat Example").saved, false);
  assert.equal(rf.setFollowupContact(db, authority, { address: STATUS_ADDRESS, sourceUrl: STATUS_PAGE, quote: "Call us for status." }, "Pat Example").saved, false);
  const ok = rf.setFollowupContact(db, authority, { address: STATUS_ADDRESS, sourceUrl: STATUS_PAGE, quote: `For application status questions email ${STATUS_ADDRESS}.` }, "Pat Example");
  assert.equal(ok.saved, true, ok.reason);
});

await run("MUST NOT: nothing before expected time + grace", async () => {
  const r = await rf.sendReviewFollowup(db, pid, "nem", { by: { kind: "automatic" }, now: at(22), send });
  assert.equal(r.status, "refused");
  assert.match(r.reason, /Not due until/);
  assert.equal(outbox.length, 0);
});

await run("automatic switch off: the sweep sends nothing", async () => {
  const r = await rf.runReviewFollowups(db, { now: at(24), send });
  assert.equal(r.sent, 0);
  assert.equal(outbox.length, 0);
});

process.env.REVIEW_FOLLOWUP_ALLOW_SEND = "1";
await run("MUST PASS: due → ONE polite email to the verified address, with the record number and Ref, no account number", async () => {
  const r = await rf.runReviewFollowups(db, { now: at(24), send });
  assert.equal(r.sent, 1, JSON.stringify(r));
  assert.equal(outbox.length, 1);
  const m = outbox[0];
  assert.equal(m.to, STATUS_ADDRESS);
  assert.match(m.subject, /^Status check: .*NEM-445566.*\[Ref [0-9A-F]{8}-NEM\]$/);
  assert.match(m.body, /in review for 24 days/);
  assert.match(m.body, /about 20 days/);
  assert.match(m.body, /on behalf of Followup Solar LLC/);
  assert.ok(!m.body.includes(ACCOUNT) && !m.subject.includes(ACCOUNT), "an account number reached the email");
  const comm = db.get<{ delivery_status: string; recipient: string }>("SELECT delivery_status, recipient FROM communications WHERE project_id = ? AND subject LIKE 'Status check%'", [pid]);
  assert.equal(comm?.delivery_status, "sent");
});

await run("MUST NOT: a second sweep (or a click) inside the interval sends again", async () => {
  const r = await rf.runReviewFollowups(db, { now: at(25), send });
  assert.equal(r.sent, 0);
  const p = await rf.sendReviewFollowup(db, pid, "nem", { by: { kind: "person", name: "Pat Example" }, now: at(25), send });
  assert.equal(p.status, "refused");
  assert.equal(outbox.length, 1);
});

await run("the agency's reply is placed back on this job by our Message-ID", () => {
  const placed = filingEmailReplyProject(db, { threadRefs: outbox[0].messageId, subject: "Re: hello" }, { orgId: String(db.get<{ org_id: string }>("SELECT org_id FROM projects WHERE id = ?", [pid])?.org_id) });
  assert.equal(placed?.projectId, pid);
  assert.equal(placed?.track, "nem");
});

await run("after the interval, follow-up 2; then 3; then the cap: call them", async () => {
  await rf.runReviewFollowups(db, { now: at(31), send });
  assert.equal(outbox.length, 2);
  assert.match(outbox[1].body, /follow-up to our earlier note/);
  await rf.runReviewFollowups(db, { now: at(38), send });
  await rf.runReviewFollowups(db, { now: at(45), send });
  assert.equal(outbox.length, 3, "past the cap");
  assert.equal(itemOf(pid, at(45))?.state, "max_reached");
});

await run("MUST NOT: no follow-up while a correction round is open; its close restarts the clock", async () => {
  const p2 = makeProject(client.id);
  fileNem(p2, T0);
  db.run("INSERT INTO corrections (id, project_id, source, correction_text, correction_bucket, created_at, track) VALUES ('c1', ?, 'email', 'x', 'other', ?, 'nem')", [p2, at(5).toISOString()]);
  assert.equal(itemOf(p2, at(30)), undefined, "listed while the correction is open");
  db.run("UPDATE corrections SET closed_at = ? WHERE id = 'c1'", [at(10).toISOString()]);
  const item = itemOf(p2, at(30))!;
  assert.equal(item.clockStart, at(10).toISOString());
  assert.equal(item.state, "waiting");
});

await run("MUST NOT: no expected time on record → listed, never emailed", async () => {
  const c = createClient(db, { companyName: "Elsewhere Solar", ccbLicenseNumber: "999002", businessEmail: "o@elsewhere.test" });
  const d = createProject(db, { clientId: c.id, owner: "Owner X", street: "9 Far Rd", city: "Bend", state: STATE, ahj: "Bend", utility: "Pacific Power", dcKw: "7", acKw: "5", interconnectionMethod: "Net metering" } as never);
  tracks.markTrackSubmitted(db, d.project, "nem", { applicationNumber: "APP-1", submittedAt: T0.toISOString() });
  const item = itemOf(d.project.id, at(200))!;
  assert.equal(item.expected, null);
  assert.equal(item.state, "not_followed");
  await rf.runReviewFollowups(db, { now: at(200), send });
  assert.equal(outbox.filter((m) => /APP-1/.test(m.subject)).length, 0, "emailed with no expected time");
});

await run("MUST NOT: a client switched off gets no follow-up, not even from the button", async () => {
  const off = createClient(db, { companyName: "Quiet Solar", ccbLicenseNumber: "999003", businessEmail: "o@quiet.test" });
  updateClient(db, off.id, { agencyFollowups: "off" } as never);
  const p3 = makeProject(off.id);
  fileNem(p3, T0);
  const before = outbox.length;
  await rf.runReviewFollowups(db, { now: at(24), send });
  const p = await rf.sendReviewFollowup(db, p3, "nem", { by: { kind: "person", name: "Pat Example" }, now: at(24), send });
  assert.equal(p.status, "refused");
  assert.match(p.reason, /switched off for Quiet Solar/);
  assert.equal(outbox.length, before);
});

await run("a person's button sends a due follow-up when automatic sending is off", async () => {
  delete process.env.REVIEW_FOLLOWUP_ALLOW_SEND;
  const p4 = makeProject(client.id);
  fileNem(p4, T0);
  const before = outbox.length;
  assert.equal((await rf.runReviewFollowups(db, { now: at(24), send })).sent, 0);
  const r = await rf.sendReviewFollowup(db, p4, "nem", { by: { kind: "person", name: "Pat Example" }, now: at(24), send });
  assert.equal(r.status, "sent", r.reason);
  assert.equal(outbox.length, before + 1);
  const row = db.get<{ sent_by: string }>("SELECT sent_by FROM review_followup_sends WHERE id = ?", [r.sendId!]);
  assert.equal(row?.sent_by, "Pat Example");
});

// THE AGENCY ANSWERED (owner Q 2026-12-05: "What if they respond with corrections"): a reply on the job
// since our last follow-up HOLDS the next one for a person; an unconfirmed approval holds the first.
let mailSeq = 0;
const placeEmail = (projectId: string, when: Date, bucket: string, subject: string) => {
  mailSeq++;
  db.run(
    `INSERT INTO email_project_matches (id, project_id, source_signature, email_bucket, workflow, subject, occurred_at, created_at)
     VALUES (?, ?, ?, ?, 'nem', ?, ?, ?)`,
    [`epm-${mailSeq}`, projectId, `sig-${mailSeq}`, bucket, subject, when.toISOString(), when.toISOString()],
  );
};

await run("MUST NOT: the agency wrote since our last follow-up → the next is held, listed for staff", async () => {
  process.env.REVIEW_FOLLOWUP_ALLOW_SEND = "1";
  const p5 = makeProject(client.id);
  fileNem(p5, T0);
  const sentFor = (projectId: string) => Number(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM review_followup_sends WHERE project_id = ? AND status = 'sent'", [projectId])?.n ?? 0);
  await rf.runReviewFollowups(db, { now: at(24), send });
  assert.equal(sentFor(p5), 1, "first follow-up did not go");
  placeEmail(p5, at(26), "status_update", "RE: Status check — still in review, about a week");
  await rf.runReviewFollowups(db, { now: at(31), send });
  assert.equal(sentFor(p5), 1, "a follow-up went on top of the agency's reply");
  const item = itemOf(p5, at(31))!;
  assert.equal(item.state, "due");
  assert.equal(item.agencyWrote?.at.slice(0, 10), at(26).toISOString().slice(0, 10));
  assert.ok(item.blockers.some((b) => b.startsWith(rf.AGENCY_WROTE_PREFIX)), JSON.stringify(item.blockers));
  // A person read it and still wants to follow up: the button lifts the hold, nothing else.
  const r = await rf.sendReviewFollowup(db, p5, "nem", { by: { kind: "person", name: "Pat Example" }, now: at(31), send });
  assert.equal(r.status, "sent", r.reason);
  assert.equal(sentFor(p5), 2);
  // Their next email after OUR newest follow-up is what holds again; the old one no longer does.
  assert.equal(itemOf(p5, at(39))?.agencyWrote, null);
});

await run("MUST NOT: an approval the tracker could not confirm holds even the first follow-up; a plain receipt does not", async () => {
  const p6 = makeProject(client.id);
  fileNem(p6, T0);
  placeEmail(p6, at(1), "status_update", "Application received");
  assert.equal(itemOf(p6, at(24))?.agencyWrote, null, "a receipt held the first follow-up");
  placeEmail(p6, at(20), "nem_approval", "Your interconnection application is approved");
  await rf.runReviewFollowups(db, { now: at(24), send });
  assert.equal(Number(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM review_followup_sends WHERE project_id = ?", [p6])?.n), 0, "a follow-up went to an agency that wrote it was approved");
  const item = itemOf(p6, at(24))!;
  assert.equal(item.agencyWrote?.approval, true);
  assert.ok(item.blockers.some((b) => /reads as an approval/.test(b)), JSON.stringify(item.blockers));
  delete process.env.REVIEW_FOLLOWUP_ALLOW_SEND;
});

await run("the list view escapes and offers Send only on a due, unblocked follow-up", () => {
  const ctx: Record<string, unknown> = { module: { exports: {} } };
  vm.runInNewContext(fs.readFileSync(path.resolve(process.cwd(), "frontend/review-followups.js"), "utf8"), ctx);
  const RF = (ctx.module as { exports: { render: (d: unknown) => string } }).exports;
  const items = rf.reviewFollowupQueue(db, null, { now: at(24), smtp: true, autoSend: false });
  const base = items.find((i) => i.clientName === "Followup Solar LLC")!;
  // A due follow-up whose only blocker is automatic-sending-off: the person's button lifts that one.
  items.push({ ...base, state: "due", jobLabel: "<img src=x onerror=alert(1)>", blockers: base.blockers.filter((b) => /^Automatic sending is off/.test(b)) });
  const html = RF.render({ items, settings: { autoSend: false, smtp: true, graceDays: 3, intervalDays: 7, maxPerFiling: 3 } });
  assert.ok(!html.includes("<img"), "an unescaped job label");
  assert.match(html, /Automatic sending is off/);
  assert.match(html, /data-rf-send="1"/);
  // A held follow-up says the agency wrote, and still offers the person's Send.
  const held = { ...base, state: "due", agencyWrote: { at: "2026-11-27T00:00:00Z", subject: "<b>RE: status</b>", approval: false }, blockers: [`${rf.AGENCY_WROTE_PREFIX} about this job on 2026-11-27: a person reads it before another follow-up goes.`] };
  const heldHtml = RF.render({ items: [held], settings: {} });
  assert.match(heldHtml, /Agency replied/);
  assert.match(heldHtml, /data-rf-agency-wrote="1"/);
  assert.ok(!heldHtml.includes("<b>"), "an unescaped reply subject");
  assert.match(heldHtml, /data-rf-send="1"/);
  const quiet = items.filter((i) => i.clientName === "Quiet Solar");
  assert.ok(quiet.length > 0);
  assert.ok(!RF.render({ items: quiet, settings: {} }).includes("data-rf-send"), "Send offered for a switched-off client");
});

await run("v100 starts every client ALREADY on file switched off; a client added later starts on", async () => {
  const existing = createClient(db, { companyName: "On File Today Co", ccbLicenseNumber: "999004", businessEmail: "o@onfile.test" });
  assert.equal(getClient(db, existing.id)?.agencyFollowups, "");
  db.run("DELETE FROM schema_meta WHERE version >= 100");
  const db2 = await openDatabase();
  assert.equal(String(db2.get<{ v: string }>("SELECT agency_followups AS v FROM clients WHERE id = ?", [existing.id])?.v), "off");
  const later = createClient(db2, { companyName: "Signed Later Co", ccbLicenseNumber: "999005", businessEmail: "o@later.test" });
  assert.equal(getClient(db2, later.id)?.agencyFollowups, "");
});

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log("\nreviewFollowups: all passed");
