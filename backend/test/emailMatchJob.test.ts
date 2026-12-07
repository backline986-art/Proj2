// AGENCY AND UTILITY MAIL LANDS ON THE RIGHT JOB AND THE RIGHT TRACK (#475, #476, #477, #478).
//
// A replay of 300 agency and utility notices (2026-12-02, scratch copy, counts only) found: a notice
// that prints only the street line went unmatched, a job at 145 Example St "contained" the notice for
// 2145 Example St (the tie went to the job touched last), a notice carrying the job's own record
// number scored 45 under a bar of 55, a number seen in a matched email was never kept so later
// number-only notices missed, and a utility notice that said "inspection" was filed on the permit track.
//
// Each issue's How-to-test rows, in order: MUST-PASS, MUST-EXCLUDE, and #475's generated corpus.
// ALL DATA IS INVENTED (Example St, Anytown, example domains). Browser-free, no model, no network.
//   npx tsx backend/test/emailMatchJob.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "email-match-job-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTO_STAGE_STEPS = "0";
for (const k of ["BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH"]) process.env[k] = "off";
for (const k of ["SMTP_HOST", "SMTP_FROM", "ANTHROPIC_API_KEY", "STAFF_ALERT_TO", "STAFF_ALERT_WEBHOOK_URL"]) delete process.env[k];

const { openDatabase } = await import("../src/db");
const R = await import("../src/repository");
const { createClient } = await import("../src/clients");
const { readStreetLine, carriesRecordNumber, labelledRecordNumbers, isDistinctiveNumber, senderTrack, mayKeepNumbersFrom } = await import("../src/emailMatch");

let failures = 0;
let passes = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); passes++; console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const db = await openDatabase();
// The filer's own office: every signature block carries it (#475 must-exclude).
createClient(db, { companyName: "Example Solar Co", businessEmail: "ops@example-solar.test", businessAddress: "900 Office Park Dr", businessCity: "Anytown", businessState: "OR", businessZip: "97000" } as never);

const mkProject = (owner: string, street: string, extra: Record<string, string> = {}): string =>
  R.createProject(db, {
    owner, street, city: "Anytown", state: "OR", zip: "97000", dcKw: "8.0",
    ahj: "City of Anytown Building Division", utility: "Example Power", ...extra,
  } as never).project.id;
const mkTarget = (pid: string, input: { track: "permit" | "nem"; app?: string; permit?: string; portalUrl?: string }): string =>
  R.createPermitCheckTarget(db, pid, {
    targetType: input.track, permitType: input.track === "nem" ? "nem" : "building",
    jurisdiction: input.track === "nem" ? "Example Power" : "City of Anytown Building Division",
    portalName: "X", portalUrl: input.portalUrl ?? "", applicationNumber: input.app ?? "", permitNumber: input.permit ?? "",
  } as never).permitCheckTargets[0].id;

let seq = 0;
/** Deliver one email through the real tracker (classifier → matcher → reading). */
const deliver = async (subject: string, body: string, from = "notices@notify.example-vendor.com") => {
  const file = path.join(tmp, `m${++seq}.mbox`);
  fs.writeFileSync(file, `From x@x Mon Jan 1 00:00:00 2026\nFrom: ${from}\nSubject: ${subject}\nDate: Mon, ${String(seq % 28 + 1).padStart(2, "0")} Jun 2026 10:00:00 -0700\n\n${body}\n`);
  return R.runEmailTracker(db, { filePath: file });
};
const matchesOf = (pid: string): number => (db.get<{ n: number }>("SELECT COUNT(*) AS n FROM email_project_matches WHERE project_id = ?", [pid])?.n ?? 0);
const lastCheck = (pid: string) => db.get<{ target_id: string | null; outcome: string }>("SELECT target_id, outcome FROM permit_status_checks WHERE project_id = ? ORDER BY rowid DESC LIMIT 1", [pid]);
const seenOf = (pid: string): string[] => db.query<{ number: string }>("SELECT number FROM email_seen_record_numbers WHERE project_id = ? ORDER BY created_at", [pid]).map((r) => r.number);

// =============================================================================================
// #475 THE STREET LINE
// =============================================================================================
console.log("\n#475 the street line, not the neighbour");
const jobA = mkProject("Avery Example", "145 Example St");
const jobB = mkProject("Blake Sample", "2145 Example St");

await check("must pass: \"Site: 145 EXAMPLE ST\" (no city) matches job A", async () => {
  const run = await deliver("Plan review correction required", "Plan review correction required.\nSite: 145 EXAMPLE ST\nPlease resubmit corrected sheets.");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.equal(matchesOf(jobA), 1);
  assert.equal(matchesOf(jobB), 0);
});
await check("must pass: \"145 Example Street, Anytown\" matches job A", async () => {
  await deliver("Permit inspection scheduled", "Your permit inspection is scheduled for 145 Example Street, Anytown.");
  assert.equal(matchesOf(jobA), 2);
  assert.equal(matchesOf(jobB), 0);
});
await check("must pass / must exclude: the 2145 notice matches job B only, never job A", async () => {
  await deliver("Inspection result", "Permit inspection result for 2145 Example St, Anytown, OR 97000: correction required.");
  assert.equal(matchesOf(jobB), 1);
  assert.equal(matchesOf(jobA), 2);
});
await check("must exclude: \"1450 Example St\" attaches to neither", async () => {
  const run = await deliver("Permit correction notice", "Permit correction required at 1450 Example St, Anytown, OR 97000.");
  assert.equal(run.projectMatches, 0, JSON.stringify(run));
  assert.equal(matchesOf(jobA) + matchesOf(jobB), 3);
});
await check("must exclude: two jobs at the same address (old and new filing) do not auto-attach on address alone, and both are shown the email", async () => {
  const oldJob = mkProject("Casey Repeat", "300 Example Ave");
  const newJob = mkProject("Casey Repeat Two", "300 Example Ave");
  const run = await deliver("Permit correction required", "Permit correction required for 300 Example Ave, Anytown, OR 97000. Please resubmit.");
  assert.equal(run.projectMatches, 0, JSON.stringify(run));
  assert.equal(run.ambiguousMessages, 1, JSON.stringify(run));
  for (const pid of [oldJob, newJob]) {
    assert.equal(matchesOf(pid), 0);
    const items = db.query<{ issue_type: string; llm_suggested_value: string }>("SELECT issue_type, llm_suggested_value FROM human_review_items WHERE project_id = ? AND issue_type = 'Email matches more than one job'", [pid]);
    assert.equal(items.length, 1, `review item on ${pid}`);
    assert.match(items[0].llm_suggested_value, /^Also matches: /);
  }
  // Re-reading the same inbox does not pile up review items.
  await R.runEmailTracker(db, { filePath: path.join(tmp, `m${seq}.mbox`) });
  assert.equal(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM human_review_items WHERE project_id = ? AND issue_type = 'Email matches more than one job'", [oldJob])!.n, 1);
});
await check("must exclude: a notice whose only address is the company's office attaches to nothing (even a job at that office)", async () => {
  const officeJob = mkProject("Office Roof", "900 Office Park Dr");
  const run = await deliver("Permit status update", "Your permit application is in review.\n\nExample Solar Co\n900 Office Park Dr\nAnytown, OR 97000");
  assert.equal(run.projectMatches, 0, JSON.stringify(run));
  assert.equal(matchesOf(officeJob), 0);
});

await check("generated corpus: 200 address pairs (suffix, prefix digit, appended digit, direction, unit) — 0 cross-matches, every own spelling hits", () => {
  const names = ["Example", "Sample", "Placeholder", "Testing", "Fictional", "Madeup", "Imaginary", "Dummy"];
  const suffixes: Array<[string, string, string]> = [["St", "Street", "Ave"], ["Ave", "Avenue", "St"], ["Dr", "Drive", "Ct"], ["Rd", "Road", "Ln"], ["Ln", "Lane", "Rd"], ["Ct", "Court", "Dr"], ["Blvd", "Boulevard", "Way"], ["Way", "WAY", "Pl"]];
  const dirs: Array<[string, string, string]> = [["N", "North", "S"], ["SW", "Southwest", "SE"], ["E", "East", "W"], ["", "", ""]];
  let cross = 0; let ownMiss = 0; let pairs = 0;
  const misses: string[] = [];
  for (let i = 0; i < 25; i++) {
    const house = String(100 + i * 37);
    const name = names[i % names.length];
    const [suf, sufLong, otherSuf] = suffixes[i % suffixes.length];
    const [dir, dirLong, otherDir] = dirs[i % dirs.length];
    const unit = i % 3 === 0 ? String((i % 5) + 1) : "";
    const street = [house, dir, name, suf].filter(Boolean).join(" ") + (unit ? ` Unit ${unit}` : "");
    const own = [
      `Site: ${[house, dirLong, name, sufLong].filter(Boolean).join(" ").toUpperCase()}${unit ? ` APT ${unit}` : ""}, Anytown`,
      `Re: ${[house, dir, name, suf].filter(Boolean).join(" ")}.${unit ? ` #${unit}` : ""}\nAnytown OR 97000`,
    ];
    const neighbours = [
      `Site: ${["2" + house, dir, name, suf].filter(Boolean).join(" ")}, Anytown`,          // prefix digit
      `Site: ${[house + "0", dir, name, suf].filter(Boolean).join(" ")}, Anytown`,          // appended digit
      `Site: ${[house, dir, name, otherSuf].filter(Boolean).join(" ")}, Anytown`,           // another suffix
      `Site: ${[house, dir, name + "wood", suf].filter(Boolean).join(" ")}, Anytown`,       // another street name
      dir ? `Site: ${[house, otherDir, name, suf].join(" ")}, Anytown` : `Site: ${[house, name, suf].join(" ")}, Anytown, OR 97999`, // another direction / another ZIP
      unit ? `Site: ${[house, dir, name, suf].filter(Boolean).join(" ")} Unit ${Number(unit) + 1}, Anytown` : `Site: ${[String(Number(house) + 2), dir, name, suf].filter(Boolean).join(" ")}, Anytown`, // another unit / next door
      `Site: ${[house.slice(1), dir, name, suf].filter(Boolean).join(" ")}, Anytown`,       // dropped digit
      `Site: ${[house, dir, name, suf].filter(Boolean).join(" ").replace(name, names[(i + 1) % names.length])}, Anytown`, // other name
    ];
    for (const text of own) {
      const r = readStreetLine(text, `${street}, Anytown, OR 97000`, "Anytown", "97000");
      if (!r.hit) { ownMiss++; misses.push(`own miss: "${text}" for "${street}"`); }
    }
    for (const text of neighbours) {
      pairs++;
      const r = readStreetLine(text, `${street}, Anytown, OR 97000`, "Anytown", "97000");
      if (r.hit) { cross++; misses.push(`cross: "${text}" for "${street}"`); }
    }
  }
  assert.equal(pairs, 200);
  assert.equal(cross, 0, misses.join("\n"));
  assert.equal(ownMiss, 0, misses.join("\n"));
});

// =============================================================================================
// #476 THE JOB'S OWN RECORD NUMBER
// =============================================================================================
console.log("\n#476 the job's own record number");
const jobN = mkProject("Dana Number", "77 Sample Rd", { ahj: "City of Anytown Building Division" });
mkTarget(jobN, { track: "permit", permit: "B24-001234" });

await check("must pass: the vendor example (\"Record B24-001234 requires resubmittal\", no agency named) matches", async () => {
  const run = await deliver("Action required on your record", "Record B24-001234 requires resubmittal. Log in to view comments.");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.equal(matchesOf(jobN), 1);
});
await check("must pass: \"Permit #B24-001234\" and \"b24001234\" match", async () => {
  await deliver("Permit update", "Permit #B24-001234 corrections required. Please resubmit.");
  await deliver("Permit update b24001234", "Your permit b24001234 needs corrections. Please resubmit.");
  assert.equal(matchesOf(jobN), 3);
});
await check("must pass: a utility notice with only the application number matches", async () => {
  const jobU = mkProject("Ellis Utility", "88 Sample Ln");
  mkTarget(jobU, { track: "nem", app: "INT-0456" });
  const run = await deliver("Interconnection application update", "Interconnection application INT-0456: additional information is required.");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.equal(matchesOf(jobU), 1);
});
await check("must exclude: \"B24-0012345\" does not match B24-001234", async () => {
  assert.equal(carriesRecordNumber("Record B24-0012345 requires resubmittal.", "B24-001234"), false);
  const run = await deliver("Record update", "Record B24-0012345 requires resubmittal. Log in to view comments.");
  assert.equal(run.projectMatches, 0, JSON.stringify(run));
  assert.equal(matchesOf(jobN), 3);
});
await check("must exclude: a 5-digit number alone (\"12345\") does not match without a second fact; with one it does", async () => {
  const jobS = mkProject("Frankie Short", "12 Sample Ct");
  mkTarget(jobS, { track: "permit", permit: "12345" });
  assert.equal(isDistinctiveNumber("12345"), false);
  let run = await deliver("Permit 12345 update", "Permit 12345: corrections required. Please resubmit.");
  assert.equal(run.projectMatches, 0, JSON.stringify(run));
  run = await deliver("Permit 12345 update for Frankie Short", "Permit 12345 for Frankie Short: corrections required. Please resubmit.");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.equal(matchesOf(jobS), 1);
});
await check("must exclude: the same number on two jobs attaches to neither", async () => {
  const j1 = mkProject("Gale Twin", "41 Sample Way");
  const j2 = mkProject("Harper Twin", "42 Sample Way");
  mkTarget(j1, { track: "permit", permit: "DUP-990001" });
  mkTarget(j2, { track: "permit", permit: "DUP-990001" });
  const run = await deliver("Permit DUP-990001", "Permit DUP-990001: corrections required. Please resubmit.");
  assert.equal(run.projectMatches, 0, JSON.stringify(run));
  assert.equal(matchesOf(j1) + matchesOf(j2), 0);
});
await check("must exclude: an invoice or inspection number never counts as the record number", async () => {
  assert.equal(carriesRecordNumber("Invoice #B24-001234 is due.", "B24-001234"), false);
  assert.equal(carriesRecordNumber("Inspection number: B24-001234 scheduled.", "B24-001234"), false);
  const run = await deliver("Invoice due", "Invoice #B24-001234 is due. Pay online to avoid a hold on your permit.");
  assert.equal(run.projectMatches, 0, JSON.stringify(run));
});

await check("must pass (Helm on #539): the job's own number under a utility's own labels — Interconnection Request Number, Application Request #, Confirmation #, Order No.", () => {
  assert.equal(carriesRecordNumber("Interconnection Request Number: NM-12345 is under review.", "NM-12345"), true);
  assert.equal(carriesRecordNumber("Application Request # INT-0456 received.", "INT-0456"), true);
  assert.equal(carriesRecordNumber("Confirmation #: APP-112491", "APP-112491"), true);
  assert.equal(carriesRecordNumber("Order No. PGENM-45406 has been updated.", "PGENM-45406"), true);
  // …while invoice / inspection / receipt / payment / transaction labels still refuse it (#476).
  assert.equal(carriesRecordNumber("Inspection Request #NM-12345 scheduled.", "NM-12345"), false);
  assert.equal(carriesRecordNumber("Receipt No. APP-112491 for your payment.", "APP-112491"), false);
});
await check("must pass (Helm on #539): a number written with spaces, dots or slashes matches as the job holds it or as the email splits it; a longer number still does not", () => {
  assert.equal(carriesRecordNumber("Permit BP 2024 00123 needs corrections.", "BP 2024 00123"), true);
  assert.equal(carriesRecordNumber("Permit BP-2024-00123 needs corrections.", "BP 2024 00123"), true);
  assert.equal(carriesRecordNumber("Case 2025.123.456 is open.", "2025.123.456"), true);
  assert.equal(carriesRecordNumber("Record BLD/2025/123: resubmit.", "BLD/2025/123"), true);
  assert.equal(carriesRecordNumber("Record BLD/2025/1234: resubmit.", "BLD/2025/123"), false);
  assert.equal(carriesRecordNumber("Permit BP 2024 001234 needs corrections.", "BP 2024 00123"), false);
  assert.equal(carriesRecordNumber("Case 12025.123.456 is open.", "2025.123.456"), false);
  assert.equal(carriesRecordNumber("Record B24-0012345 requires resubmittal.", "B24-001234"), false);
});
await check("must exclude (Helm on #539): any platform vendor is not a short number's second fact — only this job's own filing host, agency or utility", async () => {
  const job = { ahj: "City of Anytown Building Division", utility: "Example Power", state: "OR" };
  assert.equal(senderTrack("noreply@iworq.net", job, [], { jobSpecificOnly: true }), null);
  assert.equal(senderTrack("noreply@iworq.net", job, [{ track: "permit", portalUrl: "https://anytown.portal.iworq.net/x" }], { jobSpecificOnly: true }), "permit");
  const jobV = mkProject("Rowan Vendor", "13 Sample Ct");
  mkTarget(jobV, { track: "permit", permit: "54321" });
  let run = await deliver("Permit 54321 update", "Permit 54321: corrections required. Please resubmit.", "Permits <noreply@iworq.net>");
  assert.equal(run.projectMatches, 0, JSON.stringify(run));
  // The same sender when it is the job's OWN filing host agrees with the job.
  const jobV2 = mkProject("Sasha Vendor", "14 Sample Ct");
  mkTarget(jobV2, { track: "permit", permit: "54322", portalUrl: "https://anytown.portal.iworq.net/portalhome/anytown" });
  run = await deliver("Permit 54322 update", "Permit 54322: corrections required. Please resubmit.", "Permits <noreply@iworq.net>");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.equal(matchesOf(jobV2), 1);
});

// =============================================================================================
// #477 A NUMBER SEEN IN A SOLIDLY MATCHED EMAIL IS KEPT — FOR MATCHING MAIL ONLY
// =============================================================================================
console.log("\n#477 a number seen in matched mail is kept for later mail");
const jobK = mkProject("Indy Keep", "100 Example Blvd");
const jobKTarget = mkTarget(jobK, { track: "permit", app: "" });

await check("must pass: the two-notice example attaches notice 2 to the same job; the kept number reads \"seen in mail\"", async () => {
  await deliver("Application received", "100 Example Blvd, Anytown: your solar permit application was received. Record SOL-25-0007.");
  assert.equal(matchesOf(jobK), 1);
  assert.deepEqual(seenOf(jobK), ["SOL-25-0007"]);
  const run = await deliver("SOL-25-0007 update", "SOL-25-0007: permit corrections required. Please resubmit.");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.equal(matchesOf(jobK), 2);
  const reason = db.get<{ match_reason: string }>("SELECT match_reason FROM email_project_matches WHERE project_id = ? ORDER BY rowid DESC LIMIT 1", [jobK])!.match_reason;
  assert.match(reason, /seen in earlier mail/);
  const seen = R.getProjectDetail(db, jobK).emailSeenRecordNumbers ?? [];
  assert.equal(seen.length, 1);
  assert.equal(seen[0].number, "SOL-25-0007");
  assert.equal(seen[0].sender, "notices@notify.example-vendor.com");
  assert.ok(seen[0].seenAt, "dated");
});
await check("must exclude: the kept number is not the filed number and not a lookup key (the filing and submissions are untouched; only the matcher reads it)", () => {
  const t = db.get<{ application_number: string; permit_number: string }>("SELECT application_number, permit_number FROM permit_check_targets WHERE id = ?", [jobKTarget])!;
  assert.deepEqual([t.application_number, t.permit_number], ["", ""]);
  assert.equal(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM submissions WHERE project_id = ?", [jobK])!.n, 0);
  // Source scan: the table is read and written in db.ts (its migration) and repository.ts (the matcher,
  // its keep, the project page and the project delete) — no portal, form, lookup or filing module.
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const hits: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== "node_modules") walk(p); }
      else if (/\.(ts|js)$/.test(e.name) && !/\.test\.ts$/.test(e.name) && fs.readFileSync(p, "utf8").includes("email_seen_record_numbers")) hits.push(path.relative(root, p).replace(/\\/g, "/"));
    }
  };
  for (const d of ["backend/src", "portal-bot/src", "shared/src", "frontend"]) walk(path.join(root, d));
  assert.deepEqual(hits.sort(), ["backend/src/db.ts", "backend/src/repository.ts"]);
  const repo = fs.readFileSync(path.join(root, "backend/src/repository.ts"), "utf8");
  // The matcher's one reader (with its doc comment), the keep, the project page, the delete, and
  // #474's retry gate (it reads only created_at: "did a job gain a number since this unmatched mail
  // was last tried?") — nothing else.
  assert.equal(repo.split("email_seen_record_numbers").length - 1, 6, "a new reader of the kept numbers needs a decision (#477: matching mail only)");
});
await check("must exclude: a person-entered number is not overwritten, and a number the job already holds is not kept twice", async () => {
  const jobP = mkProject("Jules Person", "210 Example Blvd");
  const tid = mkTarget(jobP, { track: "permit", permit: "PRS-11-2233" });
  await deliver("Permit update", "210 Example Blvd, Anytown: corrections required. Permit PRS-11-2233. Also see Record PRS-11-9999.");
  assert.equal(matchesOf(jobP), 1);
  assert.equal(db.get<{ permit_number: string }>("SELECT permit_number FROM permit_check_targets WHERE id = ?", [tid])!.permit_number, "PRS-11-2233");
  assert.deepEqual(seenOf(jobP), ["PRS-11-9999"]);
});
await check("must exclude: an invoice number is not kept", async () => {
  assert.deepEqual(labelledRecordNumbers("Invoice INV-55-0001 for permit fees. Payment record 778899. Inspection permit #INS-12345."), []);
  const jobI = mkProject("Kai Invoice", "220 Example Blvd");
  await deliver("Fees due", "220 Example Blvd, Anytown: Invoice # INV-55-0002 is attached; your permit application is in review.");
  assert.equal(matchesOf(jobI), 1);
  assert.deepEqual(seenOf(jobI), []);
});
await check("must exclude: a number from a tied match is never kept, nor one from a number-only or thin match", async () => {
  const t1 = mkProject("Lee Tie", "400 Example Pl");
  const t2 = mkProject("Lee Tie Again", "400 Example Pl");
  await deliver("Permit update", "400 Example Pl, Anytown: corrections required. Record TIE-25-0001.");
  assert.deepEqual([...seenOf(t1), ...seenOf(t2)], []);
  // Street line alone (no second detail named): placed, but nothing kept.
  const thin = mkProject("Morgan Thin", "500 Example Pl");
  await deliver("Permit update", "Site: 500 EXAMPLE PL\nRecord THN-25-0001 corrections required.");
  assert.equal(matchesOf(thin), 1);
  assert.deepEqual(seenOf(thin), []);
  // A number-only placing (jobK's kept number) keeps nothing new.
  await deliver("SOL-25-0007 second update", "SOL-25-0007: see also Record SOL-25-0099. Corrections required.");
  assert.deepEqual(seenOf(jobK), ["SOL-25-0007"]);
});
await check("must exclude (Helm on #539): an email that lists other sites' records keeps none of them; a later notice about a neighbour's number does not land on the job", async () => {
  const job = { projectAddress: "145 Example St, Anytown, OR 97000", city: "Anytown", zip: "97000" };
  const list = "Permit #B24-001234 at 145 Example St. Also issued this week: Permit #B24-009999 at 200 Other Rd; Permit #B24-008888 at 9 Third Ave";
  assert.equal(mayKeepNumbersFrom(list, job, []), false);
  assert.equal(mayKeepNumbersFrom("145 Example St, Anytown: Record SOL-1-0001 and Permit PRM-1-0002.", job, []), true);
  assert.equal(mayKeepNumbersFrom("145 Example St: Record A-10001, Permit B-10002, Case C-10003.", job, []), false, "more than two numbers");
  assert.equal(mayKeepNumbersFrom("145 Example St: Record A-10001.\nExample Solar Co, 900 Office Park Dr", job, ["900 Office Park Dr"]), true, "the office signature is not another site");
  const jobL = mkProject("Tatum List", "800 Example Ct");
  await deliver("Permits issued this week", "Permit #LST-24-0001 issued for 800 Example Ct, Anytown. Also issued this week: Permit #LST-24-0002 at 200 Other Rd; Permit #LST-24-0003 at 9 Third Ave.");
  assert.equal(matchesOf(jobL), 1);
  assert.deepEqual(seenOf(jobL), []);
  const run = await deliver("LST-24-0002 inspection", "Permit LST-24-0002: final permit inspection correction required.");
  assert.equal(run.projectMatches, 0, JSON.stringify(run));
  assert.equal(matchesOf(jobL), 1);
});
await check("must exclude: a wrong first match cannot seed — a number another job already holds is not kept", async () => {
  const other = mkProject("Noel Other", "600 Example Pl");
  mkTarget(other, { track: "permit", permit: "OTH-25-0001" });
  const jobW = mkProject("Oak Wrong", "610 Example Pl");
  await deliver("Permit update", "610 Example Pl, Anytown: corrections required. Record OTH-25-0001.");
  // Evidence splits (one job's street line, another's distinctive number): held for a person.
  assert.equal(matchesOf(jobW) + matchesOf(other), 0);
  assert.deepEqual(seenOf(jobW), []);
});

// =============================================================================================
// #478 THE TRACK FROM WHO IS SPEAKING
// =============================================================================================
console.log("\n#478 the track from who is speaking");
const jobT = mkProject("Parker Track", "700 Example Dr");
const permitT = mkTarget(jobT, { track: "permit", portalUrl: "https://anytown.portal.iworq.net/portalhome/anytown" });
const nemT = mkTarget(jobT, { track: "nem", app: "INT-0789", portalUrl: "https://exampleutility.powerclerk.com/MvcProjects/Index" });
const permitOutcome = () => db.get<{ latest_outcome: string | null }>("SELECT latest_outcome FROM permit_check_targets WHERE id = ?", [permitT])!.latest_outcome;

await check("premise: the sender reading — a utility platform speaks for the utility track, the permit vendor for the permit track, a city that is both settles nothing", () => {
  const job = { ahj: "City of Anytown Building Division", utility: "Example Power", state: "OR" };
  assert.equal(senderTrack("Example Utility <no-reply@exampleutility.powerclerk.com>", job, []), "nem");
  assert.equal(senderTrack("Permits <noreply@iworq.net>", job, []), "permit");
  assert.equal(senderTrack("someone@mailer.unrelated.test", job, []), null);
  assert.equal(senderTrack("x@shared.vendorhost.test", job, [{ track: "nem", portalUrl: "https://a.shared.vendorhost.test/" }, { track: "permit", portalUrl: "https://b.shared.vendorhost.test/" }]), null);
});
await check("must pass: the utility example (\"…submit your city inspection approval…\") from the utility's portal lands on the utility track", async () => {
  const run = await deliver("Application approved", "Application for 700 Example Dr, Anytown approved. Submit your city inspection approval to receive permission to operate.", "Example Utility <no-reply@exampleutility.powerclerk.com>");
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.equal(lastCheck(jobT)!.target_id, nemT);
  assert.equal(permitOutcome(), null, "the permit track is untouched");
});
await check("must pass: the same example from the utility's OWN domain (the host its filing is on), worded so the classifier reads an inspection notice, lands on the utility track", async () => {
  const jobG = mkProject("Quinn Gridco", "710 Example Dr");
  const gPermit = mkTarget(jobG, { track: "permit" });
  const gNem = mkTarget(jobG, { track: "nem", portalUrl: "https://apply.gridco-util.test/interconnect" });
  const { classifyMboxMessages } = await import("../src/knowledgeBase");
  const subject = "Application approved";
  const body = "Application for 710 Example Dr, Anytown approved. Submit your city inspection approval to receive permission to operate.";
  const from = "Interconnection Desk <notify@gridco-util.test>";
  const { messages: [m] } = await classifyMboxMessages({ mboxText: `From x@x Mon Jan 1 00:00:00 2026\nFrom: ${from}\nSubject: ${subject}\nDate: Mon, 1 Jun 2026 10:00:00 -0700\n\n${body}\n`, sourceLabel: "probe" });
  assert.equal(m.record.workflow, "permit", `premise: the words alone say permit (${m.record.type})`);
  const run = await deliver(subject, body, from);
  assert.equal(run.projectMatches, 1, JSON.stringify(run));
  assert.equal(lastCheck(jobG)!.target_id, gNem);
  assert.equal(db.get<{ latest_outcome: string | null }>("SELECT latest_outcome FROM permit_check_targets WHERE id = ?", [gPermit])!.latest_outcome, null, "must exclude: the permit track is untouched");
});
await check("must pass: an agency notice that mentions \"utility approval required\" lands on the permit track", async () => {
  await deliver("Permit review update", "700 Example Dr, Anytown: plan review corrections required. Utility approval required before final inspection.", "Anytown Permits <noreply@iworq.net>");
  assert.equal(lastCheck(jobT)!.target_id, permitT);
});
await check("must pass: a notice placed by the utility application number lands on the utility track whatever its words", async () => {
  const before = permitOutcome();
  await deliver("Permit inspection update", "INT-0789: your permit inspection result is a correction. Please resubmit.", "alerts@mailer.unrelated.test");
  assert.equal(lastCheck(jobT)!.target_id, nemT);
  assert.equal(permitOutcome(), before, "must exclude: a utility notice never changes the permit track's status");
});
await check("must exclude: a notice with both word families and no known sender is held, not written to a track", async () => {
  const { classifyMboxMessages } = await import("../src/knowledgeBase");
  const subject = "Permit and interconnection status update";
  const body = "700 Example Dr, Anytown: your building permit and your net metering interconnection application are in review.";
  const { messages: [m] } = await classifyMboxMessages({ mboxText: `From x@x Mon Jan 1 00:00:00 2026\nFrom: someone@mailer.unrelated.test\nSubject: ${subject}\nDate: Mon, 1 Jun 2026 10:00:00 -0700\n\n${body}\n`, sourceLabel: "probe" });
  assert.equal(m.record.workflow, "both", `premise: the words name both tracks (${m.record.workflow})`);
  const permitBefore = permitOutcome();
  const before = matchesOf(jobT);
  const run = await deliver(subject, body, "someone@mailer.unrelated.test");
  assert.equal(matchesOf(jobT), before + 1, JSON.stringify(run));
  assert.equal(lastCheck(jobT)!.target_id, null);
  assert.equal(permitOutcome(), permitBefore);
});

console.log(failures ? `\n${failures} of ${passes + failures} email-match check(s) FAILED` : `\nAll ${passes} of ${passes} email-match checks passed`);
process.exit(failures ? 1 : 0);
