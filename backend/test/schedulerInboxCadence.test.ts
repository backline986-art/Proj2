// THE INBOX TIMER (sales demo 2026-12-07: "status checks every 5 minutes"). The tracking inboxes
// (IMAP + Gmail) are read on their own timer, EMAIL_POLL_MINUTES, default 5, never slower than
// the monitor sweep; portal status reads are NOT sped up (still at most daily per open filing).
// Pure-function test: no mailbox, no portal, no server. Run: tsx backend/test/schedulerInboxCadence.test.ts
const { inboxPollMinutes, DEFAULT_EMAIL_POLL_MINUTES } = await import("../src/scheduler");
const { OPEN_FILING_CHECK_DAYS } = await import("../src/permitMonitor");

let failures = 0;
const run = (label: string, ok: boolean, detail = "") => {
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label} ${detail}`); }
};

console.log("[1] default");
run("the default is 5 minutes", DEFAULT_EMAIL_POLL_MINUTES === 5);
run("unset reads the default under a 15-minute sweep", inboxPollMinutes(undefined, 15) === 5);
run("blank reads the default", inboxPollMinutes("  ", 15) === 5);
run("an unreadable value reads the default", inboxPollMinutes("soon", 15) === 5);

console.log("\n[2] an override");
run("2 minutes is honoured", inboxPollMinutes("2", 15) === 2);
run("never slower than the monitor sweep", inboxPollMinutes("60", 15) === 15);
run("the default never exceeds a faster sweep", inboxPollMinutes(undefined, 3) === 3);
run("0 leaves the inboxes on the sweep", inboxPollMinutes("0", 15) === 15);
run("a negative value leaves the inboxes on the sweep", inboxPollMinutes("-5", 15) === 15);
run("a fraction of a minute floors to 1", inboxPollMinutes("0.01", 15) === 1);
run("half a minute floors to 1", inboxPollMinutes("0.5", 15) === 1);

console.log("\n[3] portal reads are not sped up");
run("an open filing is still read at most once a day", OPEN_FILING_CHECK_DAYS === 1);

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall inbox cadence checks passed");
