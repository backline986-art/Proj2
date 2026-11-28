// THE ADDRESS ROW IS CHOSEN BY THIS JOB'S OWN ADDRESS — the pure half (shared/src/addressMatch
// streetLineVerdict + letteredStreet; addressVersion.rankAddressVersions / chooseAddressVersion).
//
// Production replay, 2026-11-27 (a one-letter avenue; a small city whose permits its COUNTY issues on
// a statewide Accela portal; a recipe borrowed from another city of that county). The job's street
// was written "<number> D Ave"; the portal's own record `<number> AVE "D"` under COUNTY APPLICATIONS,
// beside `<number> AVE "E"`; and the only row a search by the letter listed in the job's city was
// another agency's version (DEQ Applications). The run picked that version, read the portal's "No
// Building services were returned for this address." about it, and wrote down that the county does
// not file on that portal. Every string here is synthetic (Testville, ZZ).
//
// MUST-PASS    a lettered street matches its row in either order, quotes and case ignored;
//              the row is picked under the issuing agency; the recorded description never filters.
// MUST-EXCLUDE another letter, a bare type, another type, a longer name, another direction — never
//              the job's line; another agency's version, a tie and "no row" are stops with the rows
//              named (never owner or parcel), each saying whether another search may still help.
//
// Browser-free. Run: npx tsx portal-bot/src/addressRowByJobAddress.test.ts
import assert from "node:assert/strict";
import { letteredStreet, streetLineVerdict } from "../../shared/src/addressMatch";
import { addressRowLabel, agencyGroupFit, chooseAddressVersion, rankAddressVersions, rowVersionLabels, rowVersionUnconfirmed } from "./addressVersion";
import { streetNameSearchTerms } from "./addressParse";

let passed = 0;
let failed = 0;
const check = (name: string, fn: () => void): void => {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL - ${name}\n       ${e instanceof Error ? e.message.split("\n").slice(0, 6).join("\n       ") : String(e)}`); }
};

const CITY = "Testville";
const ZIP = "00001";
const AGENCY = "Zzcounty County";
// The grid's row text as the replay reads it: the whole <tr>, cells joined by spaces.
const row = (address: string, desc: string, city = "TESTVILLE", zip = ZIP, parcel = "00S0000AA00100", owner = "FIXTURE, ALEX"): string =>
  `Select ${address}, ${desc}, ${city} ZZCOUNTY ZZ ${zip} ${desc} ${city} ZZ ${zip} ${parcel} ${owner}`;
const COUNTY_D = row(`100 AVE "D"`, "COUNTY APPLICATIONS");
const COUNTY_E = row(`100 AVE "E"`, "COUNTY APPLICATIONS", "TESTVILLE", ZIP, "00S0000AA00101", "SAMPLE, JORDAN W");
const DEQ_D = row("100 D AVE", "DEQ Applications");
const CITY_D = row("100 D AVE", "City Applications");
const ELSEWHERE = Array.from({ length: 9 }, (_, i) => row("100 D ST", "City Applications", `OTHERTOWN${i}`, `0010${i}`, `11S${i}`, "PERSON, OTHER"));
const job = (street: string, extra: Record<string, unknown> = {}) => ({ city: CITY, zip: ZIP, isElectrical: false, issuingAgency: AGENCY, street, ...extra });

// ── the street line ─────────────────────────────────────────────────────────────────────────────
check("MUST-PASS: a lettered street is read in either order — \"100 D Ave\", \"100 AVE D\", `100 AVE \"D\"`, \"100 Avenue D\"", () => {
  for (const t of ["100 D Ave", "100 AVE D", `100 AVE "D"`, "100 Avenue D", "100 d avenue"]) {
    assert.deepEqual(letteredStreet(t), { house: "100", letter: "d", suffix: "ave", dirs: [] }, t);
  }
  assert.deepEqual(letteredStreet("100 N D Ave"), { house: "100", letter: "d", suffix: "ave", dirs: ["n"] });
  assert.deepEqual(letteredStreet("100 N AVE D"), { house: "100", letter: "d", suffix: "ave", dirs: ["n"] });
  assert.deepEqual(letteredStreet("100 E St NE"), { house: "100", letter: "e", suffix: "st", dirs: ["ne"] });
});
check("MUST-PASS: a one-letter name is the NAME when the type follows it, never the direction (\"100 E Ave\")", () => {
  assert.deepEqual(letteredStreet("100 E Ave"), { house: "100", letter: "e", suffix: "ave", dirs: [] });
});
check("MUST-EXCLUDE: an ordinary street is not a lettered one", () => {
  for (const t of ["100 E Main St", "100 Dave St", "100 D St Louis Rd", "100 Court St", "100 Main St", "D Ave", "100 D"]) assert.equal(letteredStreet(t), null, t);
});
check("MUST-PASS: the job's \"100 D Ave\" IS the portal's `100 AVE \"D\"` row (and \"100 D AVE\", \"100 AVENUE D\")", () => {
  assert.equal(streetLineVerdict(COUNTY_D, "100 D Ave", CITY), "same");
  assert.equal(streetLineVerdict(DEQ_D, "100 D Ave", CITY), "same");
  assert.equal(streetLineVerdict("100 AVENUE D TESTVILLE ZZ 00001", "100 D Ave", CITY), "same");
  assert.equal(streetLineVerdict(COUNTY_D, "100 D Ave, Testville, ZZ, 00001", CITY), "same", "the stored project address (with its city) reads the same");
});
check("MUST-EXCLUDE: another letter is another street — never a near miss, never the job's line", () => {
  assert.equal(streetLineVerdict(COUNTY_E, "100 D Ave", CITY), "other");
  assert.equal(streetLineVerdict(COUNTY_D, "100 E Ave", CITY), "other");
  assert.equal(rankAddressVersions([COUNTY_E], job("100 D Ave")).nearDirection.length, 0);
});
check("MUST-EXCLUDE: another type, a longer name, another house — not the job's line", () => {
  for (const t of ["100 D ST, City Applications, TESTVILLE ZZ 00001", "100 D AVE EXTENSION, TESTVILLE ZZ 00001", "100 DAVE AVE, TESTVILLE ZZ 00001", `1000 AVE "D", TESTVILLE ZZ 00001`, `10 AVE "D", TESTVILLE ZZ 00001`]) {
    assert.equal(streetLineVerdict(t, "100 D Ave", CITY), "other", t);
  }
});
check("MUST-PASS: \"100 E Ave\" — its `AVE \"E\"` row, its \"E AVE\" row, and the spelled-out \"EAST AVE\"", () => {
  assert.equal(streetLineVerdict(COUNTY_E, "100 E Ave", CITY), "same");
  assert.equal(streetLineVerdict("100 E AVE, City Applications, TESTVILLE ZZ 00001", "100 E Ave", CITY), "same");
  assert.equal(streetLineVerdict("100 EAST AVE, City Applications, TESTVILLE ZZ 00001", "100 E Ave", CITY), "same");
});
check("MUST-EXCLUDE: \"100 E Ave\" is never a bare \"100 AVE\" row, nor \"100 W AVE\" / \"100 WEST AVE\"", () => {
  assert.equal(streetLineVerdict("100 AVE, City Applications, TESTVILLE ZZ 00001", "100 E Ave", CITY), "other");
  assert.equal(streetLineVerdict("100 W AVE, City Applications, TESTVILLE ZZ 00001", "100 E Ave", CITY), "other");
  assert.equal(streetLineVerdict("100 WEST AVE, City Applications, TESTVILLE ZZ 00001", "100 E Ave", CITY), "other");
});
check("MUST-EXCLUDE: the same lettered line under another written directional is the named near miss", () => {
  const near = `Select 100 S AVE "D", COUNTY APPLICATIONS, TESTVILLE ZZCOUNTY ZZ 00001`;
  assert.equal(streetLineVerdict(near, "100 N D Ave", CITY), "dirs");
  assert.equal(streetLineVerdict(COUNTY_D, "100 N D Ave", CITY), "same", "a row that writes no directional is not a conflict");
  const c = chooseAddressVersion([near], job("100 N D Ave"));
  assert.equal(c.kind, "stop");
  assert.equal(c.kind === "stop" && c.reason, "near-direction");
});
check("MUST KEEP: an ordinary street is judged exactly as before", () => {
  assert.equal(streetLineVerdict("4821 W QUILLFEATHER DR MARROWVALE UT 84999", "4821 W Quillfeather Dr", "Marrowvale"), "same");
  assert.equal(streetLineVerdict("4821 S QUILLFEATHER DR MARROWVALE UT 84999", "4821 W Quillfeather Dr", "Marrowvale"), "dirs");
  assert.equal(streetLineVerdict("4821 W QUILLFEATHER RIDGE DR MARROWVALE UT 84999", "4821 W Quillfeather Dr", "Marrowvale"), "other");
  assert.equal(streetLineVerdict("Select 33 BROADWAY AVE MERIDIAN ID 83642 CITY APPLICATIONS", "33 N Broadway Ave", "Meridian"), "same");
});

// ── the pick ────────────────────────────────────────────────────────────────────────────────────
check("MUST-PASS: two rows that differ only in the quoted letter, both COUNTY APPLICATIONS → the job's letter", () => {
  const d = chooseAddressVersion([COUNTY_D, COUNTY_E], job("100 D Ave"));
  assert.equal(d.kind, "pick");
  assert.equal(d.kind === "pick" && d.index, 0);
  assert.equal(d.kind === "pick" && d.agencyNamed, true);
  assert.deepEqual(d.kind === "pick" && d.otherVersions, []);
  const e = chooseAddressVersion([COUNTY_D, COUNTY_E], job("100 E Ave"));
  assert.equal(e.kind === "pick" && e.index, 1);
});
check("MUST-PASS: the recorded description (\"City Applications\", the discipline convention) never rejects the job's own row", () => {
  // No agency known, a STRUCTURAL filing: the convention prefers CITY rows, and the grid has none.
  for (const agency of [null, "", "State Building Codes Division"]) {
    const c = chooseAddressVersion([COUNTY_D, COUNTY_E], job("100 D Ave", { issuingAgency: agency }));
    assert.equal(c.kind === "pick" && c.index, 0, JSON.stringify(agency));
  }
});
check("MUST-PASS: several versions of the SAME address → the issuing agency's kind; the others are named", () => {
  const c = chooseAddressVersion([DEQ_D, CITY_D, COUNTY_D], job("100 D Ave"));
  assert.equal(c.kind === "pick" && c.index, 2);
  assert.equal(c.kind === "pick" && c.otherVersions.length, 2);
  const city = chooseAddressVersion([DEQ_D, CITY_D, COUNTY_D], job("100 D Ave", { issuingAgency: "City of Testville" }));
  assert.equal(city.kind === "pick" && city.index, 1);
});
check("MUST-EXCLUDE: only ANOTHER agency's version of the address is listed (DEQ) → a stop, never that row; another search may help", () => {
  const c = chooseAddressVersion([DEQ_D, ...ELSEWHERE], job("100 D Ave"));
  assert.equal(c.kind, "stop");
  if (c.kind !== "stop") return;
  assert.equal(c.reason, "other-agency");
  assert.equal(c.searchAgain, true);
  assert.match(c.message, /is not offered here/);
  assert.match(c.message, /DEQ APPLICATIONS/i);
  assert.match(c.message, /Zzcounty County/);
  assert.equal(c.rejected, 9);
});
check("MUST-EXCLUDE: a version of the OTHER kind (CITY for a county agency) is still a stop", () => {
  const c = chooseAddressVersion([CITY_D, DEQ_D], job("100 D Ave"));
  assert.equal(c.kind === "stop" && c.reason, "other-agency");
});
check("MUST KEEP: a row with NO version label contradicts nothing (a plain address list is picked)", () => {
  const rows = ["100 D AVE, Testville ZZ 00001", "100 D ST, Testville ZZ 00001"];
  const c = chooseAddressVersion(rows, job("100 D Ave", { issuingAgency: "City of Testville" }));
  assert.equal(c.kind === "pick" && c.index, 0);
  assert.deepEqual(rowVersionLabels(rows[0]), []);
  assert.deepEqual(rowVersionLabels(COUNTY_D), ["COUNTY"]);
  assert.deepEqual(rowVersionLabels(DEQ_D), ["DEQ"]);
});
check("MUST-EXCLUDE: no row is the job's address → a stop with the rows named, and no owner or parcel in it", () => {
  const c = chooseAddressVersion([COUNTY_D, COUNTY_E], job("100 F Ave"));
  assert.equal(c.kind, "stop");
  if (c.kind !== "stop") return;
  assert.equal(c.reason, "no-row");
  assert.equal(c.searchAgain, true);
  assert.match(c.message, /100 AVE "D", COUNTY APPLICATIONS/);
  assert.match(c.message, /100 AVE "E", COUNTY APPLICATIONS/);
  assert.match(c.message, /is not offered here/);
  assert.doesNotMatch(c.message, /FIXTURE|SAMPLE|00S0000/);
});
check("MUST-EXCLUDE: two rows that read as the job's address equally → a stop naming both, no new search", () => {
  const twin = row(`100 AVE "D"`, "COUNTY APPLICATIONS", "TESTVILLE", ZIP, "00S0000AA00199", "PERSON, OTHER");
  const c = chooseAddressVersion([COUNTY_D, twin, COUNTY_E], job("100 D Ave"));
  assert.equal(c.kind, "stop");
  if (c.kind !== "stop") return;
  assert.equal(c.reason, "tie");
  assert.equal(c.searchAgain, false);
  assert.match(c.message, /2 rows read as this job's address/);
  assert.match(c.message, /is not offered here/);
  assert.doesNotMatch(c.message, /FIXTURE|PERSON|00S0000/);
});
check("MUST KEEP: the owner of record still decides between two such rows; the plain row still beats its qualified twin (#178)", () => {
  const twin = row(`100 AVE "D"`, "COUNTY APPLICATIONS", "TESTVILLE", ZIP, "00S0000AA00199", "PERSON, OTHER");
  const c = chooseAddressVersion([twin, COUNTY_D], job("100 D Ave", { homeownerName: "Alex Fixture" }));
  assert.equal(c.kind === "pick" && c.index, 1);
  const boise = ["150 N CAPITOL BLVD, B C O T, Boise City Hall, Boise ID 83702", "150 N CAPITOL BLVD, Boise ID 83702"];
  const b = chooseAddressVersion(boise, { city: "Boise", zip: "83702", isElectrical: false, issuingAgency: null, street: "150 N Capitol Blvd" });
  assert.equal(b.kind === "pick" && b.index, 1);
});
check("the row named for a person ends at its ZIP — the address and the description only", () => {
  assert.equal(addressRowLabel(COUNTY_D), `100 AVE "D", COUNTY APPLICATIONS, TESTVILLE ZZCOUNTY ZZ 00001`);
  assert.equal(addressRowLabel("Select 12345 MAIN ST, City Applications, TESTVILLE ZZ 00001 City Applications 77S1 OWNER, AN"), "12345 MAIN ST, City Applications, TESTVILLE ZZ 00001");
});

// ── several versions of the same address, by the issuing agency ─────────────────────────────────
const COUNTY_PLAIN_D = "Select 100 D AVE, COUNTY APPLICATIONS, TESTVILLE ZZ 00001 COUNTY APPLICATIONS TESTVILLE ZZ 00001 00S0000AA00100 FIXTURE, ALEX";
check("several versions, an agency whose place NO row names: the convention's pick is taken only when it is the agency's KIND — a row of the other kind is a stop", () => {
  // Structural: the convention's pick is the CITY row; the agency is a county → a stop, never CITY.
  const structural = chooseAddressVersion([CITY_D, COUNTY_PLAIN_D], job("100 D Ave"));
  assert.equal(structural.kind === "stop" && structural.reason, "other-agency");
  // Electrical: the convention's pick is the COUNTY row — the agency's kind → that row.
  const electrical = chooseAddressVersion([CITY_D, COUNTY_PLAIN_D], job("100 D Ave", { isElectrical: true }));
  assert.equal(electrical.kind === "pick" && electrical.index, 1);
  assert.equal(electrical.kind === "pick" && electrical.agencyNamed, false);
});
check("MUST KEEP (flagged for review): several versions and NO issuing agency known → the discipline convention still decides between them", () => {
  const structural = chooseAddressVersion([COUNTY_PLAIN_D, CITY_D], job("100 D Ave", { issuingAgency: null }));
  assert.equal(structural.kind === "pick" && structural.index, 1);
  const electrical = chooseAddressVersion([COUNTY_PLAIN_D, CITY_D], job("100 D Ave", { issuingAgency: null, isElectrical: true }));
  assert.equal(electrical.kind === "pick" && electrical.index, 0);
});

// ── the "not served" reading's row question, the record-type group, the search terms ────────────
check("a labelled agency version the run cannot tie to the issuing agency is UNCONFIRMED; the agency's own row and a plain row are not", () => {
  assert.equal(rowVersionUnconfirmed(DEQ_D, AGENCY, CITY), true);
  assert.equal(rowVersionUnconfirmed(CITY_D, AGENCY, CITY), true);
  assert.equal(rowVersionUnconfirmed(COUNTY_D, null, CITY), true, "no agency known");
  assert.equal(rowVersionUnconfirmed(COUNTY_PLAIN_D, AGENCY, CITY), true, "the kind without the place is not the agency named");
  assert.equal(rowVersionUnconfirmed(COUNTY_D, AGENCY, CITY), false);
  assert.equal(rowVersionUnconfirmed("100 D AVE, Testville ZZ 00001", null, CITY), false);
});
check("a record-type group heading: the issuing agency's, ANOTHER agency's, or not a jurisdiction at all (never decides, never blocks)", () => {
  assert.equal(agencyGroupFit("Zzcounty County", AGENCY, CITY), "names");
  assert.equal(agencyGroupFit("▼ Zzcounty County", AGENCY, CITY), "names");
  assert.equal(agencyGroupFit("Zzother County", AGENCY, CITY), "other");
  assert.equal(agencyGroupFit("City of Testville", AGENCY, CITY), "other");
  assert.equal(agencyGroupFit("City of Testville", "City of Testville", CITY), "names");
  for (const h of ["Residential Electrical", "Building", "", "Select one or more record types for the county permit you are applying for today"]) assert.equal(agencyGroupFit(h, AGENCY, CITY), "unknown", h);
  assert.equal(agencyGroupFit("Zzother County", null, CITY), "unknown", "no agency known");
});
check("the street-name search terms: the 3-character portion, then the full name; a lettered street adds its letter and its type word", () => {
  assert.deepEqual(streetNameSearchTerms("925 N Grant St, Testville, ZZ, 00001"), ["Gra", "Grant"]);
  assert.deepEqual(streetNameSearchTerms("100 D Ave, Testville, ZZ, 00001"), ["D", "Ave"]);
  assert.deepEqual(streetNameSearchTerms("100 E Ave"), ["E", "Ave"]);
  assert.deepEqual(streetNameSearchTerms("100 Oak St"), ["Oak"]);
});

if (failed) { console.log(`\n${failed} address-row-by-job-address check(s) FAILED (${passed} passed).`); process.exit(1); }
console.log(`\nAll ${passed} address-row-by-job-address checks passed.`);
