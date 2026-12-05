// RULE 2 — "DOES THIS TEXT PRINT AN ACCOUNT / METER / UTILITY ID?" (#622), the ONE test the vision
// doors fail closed on (projectSecrets.printedSecretLabelKinds), and the per-kind "held" answer.
//
// Pins, with invented numbers only:
//   1. MUST FIRE on every printed layout the #622 trace found or invented (its 18-row scan matrix,
//      plus "METER NO. <digits>"), with the right kind — including the shapes the model door's
//      pattern lets through: a letter-prefixed id, a dash after the label, a bare label, MTR #,
//      METER S/N, a label row over a value row, fullwidth digits, ACCT: A1234-…, CUSTOMER NO.,
//      PREMISE ID.
//   2. MUST NOT FIRE on what is never a meter/account: a breaker or bus rating, a voltage, a zip,
//      a phone number, a permit or record number, an address number, a date, a wattage, and notes
//      that only name the meter (UTILITY METER ON SOUTH WALL, METER NOTES, METER NO CHANGE).
//   3. NEVER NARROWER THAN THE DOOR: whatever the model door's no-value pattern redacts, this fires on.
//   4. HELD IS PER KIND: an account saved does not cover a meter the plan prints.
//   5. The door's own redaction is unchanged by the move (its three utility-id rows still match the
//      same strings, and still pass the letter-prefixed and dashed shapes — widening it is part B).
// Browser-free, no database. Run: tsx backend/test/printedSecretLabels.test.ts
import "./_isolate";

const { printedSecretLabelKinds, unheldPrintedSecretKinds, heldPrintedSecretKinds, DOOR_PRINTED_ID_SOURCES } = await import("../src/projectSecrets");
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
];
for (const text of MUST_NOT) run(`does not fire: ${JSON.stringify(text)}`, kinds(text) === "", `got "${kinds(text)}"`);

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
}

// 4. HELD IS PER KIND ---------------------------------------------------------------------------
{
  const planText = "(E) UTILITY METER #G66612340 ON SOUTH WALL. UTILITY ACCOUNT # 1234567890";
  const accountOnly = { accountNumber: "1234567890", meterNumber: "", parserSnapshot: {} };
  run("account saved, meter blank: the meter is unheld", unheldPrintedSecretKinds([planText], accountOnly).join(",") === "meter");
  const both = { accountNumber: "1234567890", meterNumber: "G66612340", parserSnapshot: {} };
  run("account and meter saved (control S): nothing unheld", unheldPrintedSecretKinds([planText], both).length === 0);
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
  // Part B widens the door; until then these pass it, which is why the vision doors must not rely on it.
  run("door (unchanged in part A) still passes a letter-prefixed id — the label test is what catches it",
    redacted("METER #G66612340").includes("G66612340") && kinds("METER #G66612340") === "meter");
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log("\nprintedSecretLabels: all checks passed");
process.exit(0);
