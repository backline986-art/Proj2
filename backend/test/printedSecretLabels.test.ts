// RULE 2 — "DOES THIS TEXT PRINT AN ACCOUNT / METER / UTILITY ID?" (#622), the ONE test the vision
// doors fail closed on (projectSecrets.printedSecretLabelKinds), and the per-kind "held" answer.
//
// Pins, with invented numbers only:
//   1. MUST FIRE on every printed layout the #622 trace found or invented (its 18-row scan matrix,
//      plus "METER NO. <digits>"), with the right kind — including the shapes the model door's
//      pattern lets through: a letter-prefixed id, a dash after the label, a bare label, MTR #,
//      METER S/N, a label row over a value row, fullwidth digits, ACCT: A1234-…, CUSTOMER NO.,
//      PREMISE ID; and the label variants the prover found (METER-ID, METER/ID, METER_ID, METER S#,
//      MTR-ID, METRE NO., ACCOUNT-NO, ACCT-#).
//   2. MUST NOT FIRE on what is never a meter/account: a breaker or bus rating, a voltage, a zip,
//      a phone number, a permit or record number, an address number, a date, a wattage, and notes
//      that only name the meter (UTILITY METER ON SOUTH WALL, METER NOTES, METER NO CHANGE) — also
//      when an address, phone, zip or record number follows a bare METER on the same line (a page's
//      text is one line) or the next, and on the word SAID. 2b: a number the job itself states under
//      a non-secret field (its phone, its house number) is never read as a bare id.
//   3. NEVER NARROWER THAN THE DOOR: whatever the model door's no-value pattern redacts, this fires on —
//      except a non-id number after a bare-word label (ACCOUNT 503-555-0142), pinned as such; a label
//      with ":" (ACCOUNT: 123-456-7890, METER: 97401) is never excepted.
//   4. HELD IS PER KIND: an account saved does not cover a meter the plan prints.
//   5. The door's own redaction is unchanged by the move (its three utility-id rows still match the
//      same strings, and still pass the letter-prefixed and dashed shapes — widening it is part B).
// Browser-free, no database. Run: tsx backend/test/printedSecretLabels.test.ts
import "./_isolate";

const { printedSecretLabelKinds, unheldPrintedSecretKinds, heldPrintedSecretKinds, DOOR_PRINTED_ID_SOURCES, printedSecretValues, statedNonSecretNumbers } = await import("../src/projectSecrets");
const { scanText } = await import("../src/modelPayloadScan");

let failures = 0;
const run = (label: string, ok: boolean, detail = "") => {
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label} ${detail}`); }
};
const kinds = (t: string) => [...printedSecretLabelKinds(t)].sort().join(",");

// 1. MUST FIRE ---------------------------------------------------------------------------------
const MUST_FIRE: Array<[string, string]> = [
  ["(E) UTILITY METER # 55512340099 ON SOUTH WALL", "meter"],
  ["(E) UTILITY METER #44 512 340 ON SOUTH WALL", "meter"],
  ["(E) UTILITY METER #G66612340 ON SOUTH WALL", "meter"],
  ["(E) UTILITY METER# - 777 123 400 ON SOUTH WALL", "meter"],
  ["(E) UTILITY METER - 77712340 ON SOUTH WALL", "meter"],
  ["(E) UTILITY METER #88812XA340 ON SOUTH WALL", "meter"],
  ["METER NUMBER: G 666 123 40 (E) SERVICE", "meter"],
  ["(E) UTILITY METER 55512340099 ON SOUTH WALL", "meter"],
  ["(E) MTR # 55512340099 ON SOUTH WALL", "meter"],
  ["METER NO.\n55512340099\nMAIN PANEL 200A", "meter"],
  ["METER NUMBER  MAIN PANEL RATING  BUS RATING\n55512340099  200A  225A", "meter"],
  ["METER S/N 55512340099", "meter"],
  ["(E) UTILITY METER #５５５１２３４００９９", "meter"],
  ["UTILITY ACCOUNT # 1234567890", "account"],
  ["ACCOUNT NUMBER - 1234567890", "account"],
  ["ACCT: A1234-567890", "account"],
  ["CUSTOMER NO. 1234567890", "account"],
  ["PREMISE ID 1234567890", "utility-id"],
  ["METER NO. 55512340099 (E) 200A MAIN", "meter"],
  ["ESI ID 10443720001234567", "utility-id"],
  ["SA # 7012345678", "utility-id"],
  ["SERVICE AGREEMENT NO. 7012345678", "utility-id"],
  ["tied to exterior utility meter #80 000 1234, new PV AC disconnect within 10' of the meter", "meter"],
  ["METER SERIAL 55512340099", "meter"],
  // Label variants (#622 prover): a separator between the word and its qualifier, S#, METRE.
  ["METER-ID 55512340099", "meter"],
  ["METER/ID 55512340099", "meter"],
  ["METER_ID 55512340099", "meter"],
  ["METER S# 55512340099", "meter"],
  ["MTR-ID 1234567", "meter"],
  ["METRE NO. 55512340099", "meter"],
  ["ACCOUNT-NO 4400111122", "account"],
  ["ACCT-# 4400111122", "account"],
  ["SA ID 7012345678", "utility-id"],
  ["SA-ID 7012345678", "utility-id"],
  // The bare word still reads an id-shaped number after it.
  ["(E) UTILITY METER 555123 ON SOUTH WALL", "meter"],
  ["UTILITY METER G12345", "meter"],
  ["(E) UTILITY METER 80 000 1234", "meter"],
  ["METER: 55512340099", "meter"],
  ["UTILITY METER:\n55512340099", "meter"],
  // A ":" or "#" after the word labels the value: an id-shaped number counts whatever else it could be
  // (an account printed 3-3-4 is not a phone; a 5-digit meter after "METER:" is not a zip).
  ["METER: 12345", "meter"],
  ["MTR: 12345", "meter"],
  ["UTILITY METER: 97401", "meter"],
  ["UTILITY METER:\n503-555-0142", "meter"],
  ["ACCOUNT: 123-456-7890", "account"],
  ["ACCT: 2012-345678", "account"],
];
for (const [text, want] of MUST_FIRE) run(`fires (${want}): ${JSON.stringify(text.slice(0, 60))}`, kinds(text) === want, `got "${kinds(text)}"`);

// 2. MUST NOT FIRE ------------------------------------------------------------------------------
const MUST_NOT: string[] = [
  "MAIN BREAKER 200A", "BUS RATING 225A", "(E) UTILITY METER 200A", "METER 200A MAIN COMBO",
  "UTILITY METER ON SOUTH WALL", "(E) UTILITY METER, ANYTOWN OR 97401", "METER NOTES: SEE SHEET E-1",
  "UTILITY METER NO CHANGE", "(E) METER 120/240V 1PH 3W", "METER 120 240V", "METER 240 VAC 12345 W",
  "SITE ADDRESS: 12345 SW EXAMPLE ST, ANYTOWN OR 97401", "LOCATE METER AT 12345 SW EXAMPLE ST",
  "PHONE (541) 555-0100", "CONTACT 541-555-0100", "PERMIT # BLD26-00685", "PERMIT NO. 2612345",
  "RECORD NUMBER 12345678", "DATE 2026-12-05", "METER 2026-12-05", "SYSTEM SIZE 7.6 KW AC 10.00 KW DC",
  "MODULE 410 W x 24", "TAKE INTO ACCOUNT 2 LAYERS OF ROOFING", "ACCOUNT FOR 3 STRINGS",
  "ACCOUNT HOLDER: SAM EXAMPLE", "PERIMETER 12345 MM", "DIAMETER 12345", "METER IDENTIFICATION TAG REQUIRED",
  "UTILITY: EXAMPLE POWER CO. METER SOCKET 200A", "CUSTOMER NAME: SAM EXAMPLE",
  // "SAID" is not "SA ID" (#622 prover E4 / L7).
  "INSTALL PER SAID MANUFACTURER INSTRUCTIONS", "SAID", "as said, the conduit runs", "ALL WORK SHALL COMPLY WITH SAID CODE. SAID 12345",
  // A number after a BARE word that is not an id (#622 prover E1-E3), in the form a page's text takes
  // (one line per page: pdf.js items joined by a space) and across a line break (a narrative).
  "(E) UTILITY METER\n12345 SW TEST ST", "(E) UTILITY METER 12345 SW TEST ST",
  "AC DISCONNECT WITHIN 10 FT OF UTILITY METER 12345 SW TEST ST",
  "UTILITY METER\n503-555-0142 (24 HR)", "UTILITY METER 503-555-0142 (24 HR)", "CALL BEFORE PULLING METER - 503 555 0142",
  "UTILITY METER 1-800-555-0100", "ACCOUNT 503-555-0142",
  "LOCATE UTILITY METER\n97401", "LOCATE UTILITY METER 97401", "UTILITY METER 97401-1234",
  "UTILITY METER\n2026-001665", "UTILITY METER 2026-001665", "TAKE INTO ACCOUNT 12345 SQ FT",
  "UTILITY METER 123456 SW EXAMPLE ST", "UTILITY METER 123456 NORTH EXAMPLE AVE",
  // A bare word's number on the NEXT line is the next callout, never read as its id.
  "(E) UTILITY METER\n55512340099",
  // The variants' neighbours: a separator before a word that is not a qualifier.
  "METER-SOCKET 200A", "METER/MAIN COMBO 200A", "METER_MAIN 200A", "METRE RUN 12 M", "ACCOUNT-HOLDER: SAM EXAMPLE",
  "UTILITY METER-NO CHANGE", "SAFETY ID TAG", "SA-IDAHO POWER", "SAN DIEGO NO. 2",
];
for (const text of MUST_NOT) run(`does not fire: ${JSON.stringify(text)}`, kinds(text) === "", `got "${kinds(text)}"`);

// 2b. A NUMBER THE JOB STATES UNDER A NON-SECRET FIELD is never read as a bare id; the same number with
// nothing stating it still is (so the guard, not the shape, decides these rows).
{
  // Part B: an id that is read becomes a KNOWN value (printedSecretValues), so these rows ask the
  // label test itself (with the job's stated numbers) and the value list, not the vision refusal.
  type P = { accountNumber?: string; meterNumber?: string; projectAddress?: string; zip?: string; parserSnapshot?: Record<string, unknown> };
  const fires = (line: string, p: P) => [...printedSecretLabelKinds(line, { stated: statedNonSecretNumbers(p) })].sort().join(",");
  const known = (line: string, p: P) => printedSecretValues([line], statedNonSecretNumbers(p)).map((s) => s.value);
  const blank = { accountNumber: "", meterNumber: "" };
  const phoneLine = "UTILITY METER 5415550100";
  const phoneJob = { ...blank, parserSnapshot: { homeownerPhone: "(541) 555-0100" } };
  run("stated: the job's own phone after a bare METER is not a meter", fires(phoneLine, phoneJob) === "" && known(phoneLine, phoneJob).length === 0 && unheldPrintedSecretKinds([phoneLine], phoneJob).length === 0);
  run("stated: ... and with nothing stating it, the same line fires and the id is a known value", fires(phoneLine, { ...blank, parserSnapshot: {} }) === "meter" && known(phoneLine, { ...blank, parserSnapshot: {} }).includes("5415550100"));
  const houseLine = "(E) UTILITY METER 123456";
  run("stated: the job's own 6-digit house number (projects.project_address) is not a meter", fires(houseLine, { ...blank, projectAddress: "123456 Example Rd", parserSnapshot: {} }) === "" && known(houseLine, { ...blank, projectAddress: "123456 Example Rd", parserSnapshot: {} }).length === 0);
  run("stated: ... the parser's street key states it too", fires(houseLine, { ...blank, parserSnapshot: { street: "123456 Example Rd" } }) === "");
  run("stated: ... and with nothing stating it, the same line fires", fires(houseLine, { ...blank, parserSnapshot: {} }) === "meter" && known(houseLine, { ...blank, parserSnapshot: {} }).includes("123456"));
  // Never a stated number: a narrative (it quotes the sheet), a value of the wrong shape, a field name.
  const idLine = "(E) UTILITY METER 55512340099";
  for (const [label, p] of [
    ["a narrative (…Text) quoting the id never states it", { ...blank, parserSnapshot: { sitePlanNotesText: "55512340099" } }],
    ["a phone key holding an 11-digit id that is not phone-shaped never states it", { ...blank, parserSnapshot: { homeownerPhone: "55512340099" } }],
    ["an address whose leading number is longer than a house number never states it", { ...blank, projectAddress: "55512340099 Example Rd", parserSnapshot: {} }],
  ] as Array<[string, P]>) {
    run(`stated: ${label}`, fires(idLine, p) === "meter" && known(idLine, p).includes("55512340099"), `fires "${fires(idLine, p)}" known ${JSON.stringify(known(idLine, p))}`);
  }
  // A field name is never undone by a stated number: METER # <the job's zip> still fires; the zip is
  // never a known value (it would be painted out of the address), so the label has no value and the
  // vision doors fail closed on it.
  const zipJob = { ...blank, zip: "97401", parserSnapshot: {} };
  run("stated: METER # <the job's zip> fires, is never a known value, and stays unheld (fails closed)",
    fires("METER # 97401", zipJob) === "meter" && known("METER # 97401", zipJob).length === 0 && unheldPrintedSecretKinds(["METER # 97401"], zipJob).join(",") === "meter");
}

// 3. NEVER NARROWER THAN THE DOOR ---------------------------------------------------------------
{
  const doorRedacts = (t: string) => {
    const hits = new Map();
    scanText(t, [], new Set(), hits);
    return [...hits.keys()].filter((k) => k === "meter" || k === "account" || k === "utility-id").sort().join(",");
  };
  const samples = [
    "meter # 55512340099", "Meter: 55512340099", "account 1234567890", "acct no. 12 345 678", "ESIID 10443720001234567",
    "service agreement id 7012345678", "sa no. 7012345678", "meter serial 12345-67890", "METER ID 1 2 3 4 5",
  ];
  for (const s of samples) {
    const door = doorRedacts(s);
    run(`door redacts ${JSON.stringify(s)} → the label test fires on it too`, door !== "" && door.split(",").every((k) => kinds(s).split(",").includes(k)), `door "${door}" label "${kinds(s)}"`);
  }
  // The one exception: a door shape whose label is a bare word (no qualifier, no ":" or "#"), followed
  // by a number that is not an id. Since part B the door asks the same predicate, so it no longer
  // redacts these either (a phone after a bare ACCOUNT, the word SAID): one answer at every door.
  for (const s of ["ACCOUNT 503-555-0142", "AS SAID 12345"]) {
    run(`bare-word door shape with a non-id number ${JSON.stringify(s)}: neither the door nor the label test takes it`,
      doorRedacts(s) === "" && kinds(s) === "", `door "${doorRedacts(s)}" label "${kinds(s)}"`);
  }
  // ... and never a label with ":" (the door's "METER:" shape): it fires whatever the number looks like.
  for (const s of ["UTILITY METER: 97401", "UTILITY METER:\n503-555-0142", "ACCOUNT: 123-456-7890", "ACCT: 2012-345678"]) {
    const door = doorRedacts(s);
    run(`door shape with ":" ${JSON.stringify(s)}: the door redacts and the label test fires on it too`,
      door !== "" && door.split(",").every((k) => kinds(s).split(",").includes(k)), `door "${door}" label "${kinds(s)}"`);
  }
}

// 4. HELD IS PER KIND ---------------------------------------------------------------------------
{
  // Labels whose id cannot be read (part B: a read id is a known value and covers its own printing).
  const planText = "(E) UTILITY METER # TBD ON SOUTH WALL. UTILITY ACCOUNT # SEE BILL";
  const accountOnly = { accountNumber: "1234567890", meterNumber: "", parserSnapshot: {} };
  run("account saved, meter blank: the meter is unheld", unheldPrintedSecretKinds([planText], accountOnly).join(",") === "meter");
  const both = { accountNumber: "1234567890", meterNumber: "G66612340", parserSnapshot: {} };
  run("account and meter saved (control S): nothing unheld", unheldPrintedSecretKinds([planText], both).length === 0);
  const readable = "(E) UTILITY METER #G66612340 ON SOUTH WALL. UTILITY ACCOUNT # 1234567890";
  run("part B: nothing saved, but each label's id is read → each is a known value, nothing unheld",
    unheldPrintedSecretKinds([readable], { accountNumber: "", meterNumber: "", parserSnapshot: {} }).length === 0
    && printedSecretValues([readable]).map((s) => `${s.kind}:${s.value}`).join(",") === "meter:G66612340,account:1234567890",
    JSON.stringify(printedSecretValues([readable])));
  run("part B: a read id covers ITS label only — a second meter label with no readable id stays unheld",
    unheldPrintedSecretKinds([`${readable} METER NUMBER  MAIN PANEL RATING`], { accountNumber: "", meterNumber: "", parserSnapshot: {} }).join(",") === "meter");
  const meterAlias = { accountNumber: "", meterNumber: "", parserSnapshot: { ubMeterNumber: "G66612340", utilityAccountNumber: "1234567890" } };
  run("a parser alias key holds the kind (ubMeterNumber → meter, utilityAccountNumber → account)",
    [...heldPrintedSecretKinds(meterAlias)].sort().join(",") === "account,meter");
  run("nothing saved: both printed kinds unheld", unheldPrintedSecretKinds([planText], { accountNumber: "", meterNumber: "", parserSnapshot: {} }).join(",") === "meter,account");
  run("a plan that prints no label holds nothing back", unheldPrintedSecretKinds(["MAIN BREAKER 200A, BUS 225A, (E) UTILITY METER ON SOUTH WALL"], {}).length === 0);
  run("non-string texts are ignored", unheldPrintedSecretKinds([null, 42, undefined, { a: "METER # 55512340099" }], {}).length === 0);
  // HELD IS A GATE: a non-id value under a meter-ish or account-ish key paints nothing, so it holds nothing.
  const notIds = { accountNumber: "", meterNumber: "", parserSnapshot: { meterLocation: "south wall", meterOnPole: "false", meterMainCombo: "Yes", accountHolderType: "Residential", meterSocketRating: "200A" } };
  run("a non-id value under a meter/account key (location, yes/no, a 200A rating) does not hold the kind",
    heldPrintedSecretKinds(notIds).size === 0, [...heldPrintedSecretKinds(notIds)].join(","));
  run("... so the printed meter stays unheld and the door fails closed", unheldPrintedSecretKinds([planText], notIds).join(",") === "meter,account");
  run("a short id the mask could not find (4 digits) does not hold the kind either", !heldPrintedSecretKinds({ meterNumber: "A1234" }).has("meter"));
}

// 5. THE DOOR, UNCHANGED ------------------------------------------------------------------------
{
  run("the door builds three utility-id rows from the one source", DOOR_PRINTED_ID_SOURCES.map((s) => s.kind).join(",") === "utility-id,account,meter");
  const redacted = (t: string) => scanText(t, [], new Set(), new Map());
  run("door still redacts the canonical print", !redacted("UTILITY METER # 55512340099").includes("55512340099"));
  run("door still leaves a rating alone", redacted("METER 200A, MAIN BREAKER 200A") === "METER 200A, MAIN BREAKER 200A");
  // Part B moved the door onto the one predicate: the letter-prefixed id no longer passes it.
  run("part B: the door redacts a letter-prefixed id (the shape that used to pass it)",
    redacted("METER #G66612340") === "METER #[redacted]" && kinds("METER #G66612340") === "meter", redacted("METER #G66612340"));
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log("\nprintedSecretLabels: all checks passed");
process.exit(0);
