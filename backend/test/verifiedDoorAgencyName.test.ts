// A DOOR A PERSON VERIFIED UNDER ONE SPELLING OF AN AGENCY COUNTS FOR THE SAME AGENCY'S JOBS (#646).
//
// A person verified the filing door under the AHJ name "Portland"; jobs whose AHJ reads "City of
// Portland" showed no confirmed door, because submittalTracks.verifiedAhjPortalUrl keyed on the exact
// normalized name. It now falls back, only when no exact row gives a usable door, to a verified row
// naming the same agency by another spelling (agencyName.sameAgencyName, the KB's one predicate),
// held to: the same state on both sides (never blank, never another state), the same distinctive
// core (permitProcess.ahjNameCore), no county / township / parish bridged by dropping its type word,
// and one URL across the wider rows. Only verified rows are read: a seeded row gains nothing. The
// answer is the final-submit gate's door (personVerifiedFilingDoor), so every exclusion below is a
// door automation must NOT be handed. All names and URLs are invented except the issue's own
// Portland / Port Orford pair.
//
// KILL TESTS (each mutation of submittalTracks.ts, run, restore):
//   K0 revert the fix (exact name only)                    -> (a1) (a2) (a3) (a4) (b4) (c2) (d1) fail.
//   K1 drop the strict-state test on the wider match                      -> (b2) fails.
//   K2 drop the county / township / parish guard                          -> (d1) (d2) fail.
//   K3 drop the ahjNameCore conjunct                                      -> (e) fails.
//   K4 drop the one-URL rule (take the newest wider row)                  -> (g) fails.
//   K5 read wider rows before exact ones                                  -> (f) (b2) (g) fail.
//   K6 verifiedRowNamesJobAgency always true (any verified row in state)  -> (c1) (c2) (a1-a4) (d1) fail.
//   K7 drop both state filters (SQL and the wider match's)                -> (b1) (b2) (b4) fail.
//
// Run: npx tsx backend/test/verifiedDoorAgencyName.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("verified-door-agency-name");
const { db, repo } = fx;
const kb = await import("../src/knowledgeBase");
const { personVerifiedFilingDoor, getSubmittalTracks } = await import("../src/submittalTracks");

const door = (slug: string) => `https://permits.${slug}.example/apply`;
const jobAt = (ahj: string, state = "OR") => repo.getProjectDetail(db, fx.newProject({ ahj, state })).project;
const doorFor = (ahj: string, state = "OR") => personVerifiedFilingDoor(db, "permit", jobAt(ahj, state));
const verifiedRow = (ahj: string) => db.get<{ ahj: string; state: string; portal_url: string; verified_at: string | null }>(
  "SELECT ahj, state, portal_url, verified_at FROM permit_utility_knowledge WHERE ahj = ? AND verified_at IS NOT NULL AND verified_at != ''", [ahj]);

// ── Port Orford first, before any Portland row exists ─────────────────────────────────────────
await check("(c1) MUST-EXCLUDE: a door verified for Port Orford is never a Portland job's door", () => {
  fx.verifyDoor({ ahj: "Port Orford", portalUrl: door("port-orford") });
  assert.ok(verifiedRow("Port Orford"), "setup: the Port Orford row was not written as verified");
  assert.equal(doorFor("City of Portland"), null, "Port Orford's door was handed to a City of Portland job");
  assert.equal(doorFor("Portland"), null, "Port Orford's door was handed to a Portland job");
});

// ── The issue's case ─────────────────────────────────────────────────────────────────────────
await check("(a1) MUST-PASS: a door verified as 'Portland', OR is found for a job at 'City of Portland', OR (gate and card agree)", () => {
  fx.verifyDoor({ ahj: "Portland", portalUrl: fx.FIXTURE_DOOR });
  const row = verifiedRow("Portland");
  assert.ok(row && row.state.toUpperCase() === "OR", `setup: the Portland row is not a verified OR row (${JSON.stringify(row)})`);
  assert.ok(verifiedRow("City of Portland") == null, "setup: the write merged into a 'City of Portland' row — the test would prove nothing");
  const project = jobAt("City of Portland");
  assert.deepEqual(personVerifiedFilingDoor(db, "permit", project), { url: fx.FIXTURE_DOOR });
  const card = getSubmittalTracks(db, project).find((t) => t.category === "permit");
  assert.ok(card, "setup: no permit track card");
  assert.equal(card!.channelBasis, "verified", `the card does not show the verified door: ${card!.channel}`);
});

await check("(c2) MUST-EXCLUDE (reverse): a 'City of Port Orford' job gets Port Orford's door, never Portland's", () => {
  assert.deepEqual(doorFor("City of Port Orford"), { url: door("port-orford") });
});

await check("(b1) MUST-EXCLUDE: Portland, ME never takes the Oregon door", () => {
  assert.equal(doorFor("City of Portland", "ME"), null, "an Oregon door was handed to a Maine job");
  assert.equal(doorFor("Portland", "ME"), null, "an Oregon door was handed to a Maine job (same spelling)");
});

await check("(a2) MUST-PASS: a verified door wins over a SEEDED row of the job's exact name", () => {
  kb.importSeededAhjKnowledge(db, { state: "OR", ahj: "City of Portland", portalUrl: door("seeded-portland"), sourceLabel: "test reference sheet" });
  assert.deepEqual(doorFor("City of Portland"), { url: fx.FIXTURE_DOOR }, "a seeded exact-name row outranked a person's verified door");
});

await check("(a4) MUST-PASS: a verified door wins over a LEARNED row of the job's exact name (the real learn write path)", () => {
  const job = jobAt("City of Portland");
  kb.learnFromPermitTarget(db, job, { jurisdiction: "City of Portland", portalUrl: door("learned-portland") });
  const learned = db.get<{ portal_url: string; verified_at: string | null }>(
    "SELECT portal_url, verified_at FROM permit_utility_knowledge WHERE ahj = ? AND portal_url = ?", ["City of Portland", door("learned-portland")]);
  assert.ok(learned && !String(learned.verified_at ?? "").trim(), `setup: no unverified learned 'City of Portland' row with the learned URL (${JSON.stringify(learned)})`);
  assert.deepEqual(doorFor("City of Portland"), { url: fx.FIXTURE_DOOR }, "a learned exact-name row outranked a person's verified door");
});

await check("(b4) MUST-EXCLUDE: a door verified for 'Lakemont', ME is never an Oregon 'City of Lakemont' job's door", () => {
  fx.verifyDoor({ ahj: "Lakemont", state: "ME", portalUrl: door("lakemont-me") });
  const row = verifiedRow("Lakemont");
  assert.ok(row && row.state.toUpperCase() === "ME", `setup: the Lakemont row is not a verified ME row (${JSON.stringify(row)})`);
  assert.equal(doorFor("City of Lakemont", "OR"), null, "a Maine door was handed to an Oregon job");
  assert.deepEqual(doorFor("City of Lakemont", "ME"), { url: door("lakemont-me") }, "control: the Maine job must still find its own door");
});

await check("(a3) MUST-PASS: a county spelled two ways is one county ('Fernhollow County' / 'County of Fernhollow')", () => {
  fx.verifyDoor({ ahj: "Fernhollow County", portalUrl: door("fernhollow-county") });
  assert.deepEqual(doorFor("County of Fernhollow"), { url: door("fernhollow-county") });
});

// ── The bounds ──────────────────────────────────────────────────────────────────────────────
await check("(b2) MUST-EXCLUDE: a verified row with NO state never bridges by name (the wider match needs the state)", () => {
  fx.verifyDoor({ ahj: "Bramblewood", state: "", portalUrl: door("bramblewood") });
  const row = verifiedRow("Bramblewood");
  assert.ok(row && !String(row.state ?? "").trim(), `setup: the row is not a blank-state verified row (${JSON.stringify(row)})`);
  assert.equal(doorFor("City of Bramblewood"), null, "a stateless verified row was bridged to an Oregon job by name");
  // The exact-name read is unchanged: a blank-state row still answers its own exact name.
  assert.deepEqual(doorFor("Bramblewood"), { url: door("bramblewood") });
});

await check("(b3) MUST-EXCLUDE: a seeded row gains no authority from the wider match", () => {
  kb.importSeededAhjKnowledge(db, { state: "OR", ahj: "Tamsin", portalUrl: door("tamsin"), sourceLabel: "test reference sheet" });
  assert.equal(doorFor("City of Tamsin"), null);
});

await check("(d1) MUST-EXCLUDE: a bare 'Ashcombe' door is not Ashcombe County's", () => {
  fx.verifyDoor({ ahj: "Ashcombe", portalUrl: door("ashcombe") });
  assert.equal(doorFor("Ashcombe County"), null, "a bare name's door was handed to the county");
  assert.deepEqual(doorFor("City of Ashcombe"), { url: door("ashcombe") }, "control: the city spelling must still match");
});

await check("(d2) MUST-EXCLUDE: a 'Dunmore County' door is not a bare 'Dunmore' job's, nor the Town of Dunmore's", () => {
  fx.verifyDoor({ ahj: "Dunmore County", portalUrl: door("dunmore-county") });
  assert.equal(doorFor("Dunmore"), null, "the county's door was handed to a bare-name job");
  assert.equal(doorFor("Town of Dunmore"), null, "the county's door was handed to the town");
});

await check("(e) MUST-EXCLUDE: 'Quillby Center' is another place from the City of Quillby (a department word is not stripped from a place)", () => {
  fx.verifyDoor({ ahj: "Quillby Center", portalUrl: door("quillby-center") });
  assert.equal(doorFor("City of Quillby"), null);
});

await check("(f) MUST-PASS: an exact-name verified row wins over a newer verified row of another spelling", () => {
  fx.verifyDoor({ ahj: "City of Harrowgate", portalUrl: door("harrowgate-exact") });
  fx.verifyDoor({ ahj: "Harrowgate", portalUrl: door("harrowgate-bare") });
  assert.ok(verifiedRow("City of Harrowgate") && verifiedRow("Harrowgate"), "setup: the two spellings did not stay two rows");
  assert.deepEqual(doorFor("City of Harrowgate"), { url: door("harrowgate-exact") });
});

await check("(g) MUST-EXCLUDE: two other spellings naming different doors answer nothing (a person settles it)", () => {
  fx.verifyDoor({ ahj: "Wexley", portalUrl: door("wexley-a") });
  fx.verifyDoor({ ahj: "Wexley City", portalUrl: door("wexley-b") });
  assert.ok(verifiedRow("Wexley") && verifiedRow("Wexley City"), "setup: the two spellings did not stay two rows");
  assert.equal(doorFor("City of Wexley"), null, "an ambiguous wider match picked a door");
});

// ── Two municipal TYPES are two governments (NY / VT / WI: the Town of X and the Village of X) ──
await check("(h1) MUST-EXCLUDE: a door verified for the City of Ossory is never the Town of Ossory's (same state)", () => {
  fx.verifyDoor({ ahj: "City of Ossory", state: "NY", portalUrl: door("ossory-city") });
  assert.equal(doorFor("Town of Ossory", "NY"), null, "the city's door was handed to the town");
  assert.equal(doorFor("Village of Ossory", "NY"), null, "the city's door was handed to the village");
  assert.deepEqual(doorFor("Ossory City", "NY"), { url: door("ossory-city") }, "control: the city spelled the other way must still match");
});

await check("(h2) MUST-EXCLUDE: a door verified for the Village of Brennock is never the Town of Brennock's, nor the reverse", () => {
  fx.verifyDoor({ ahj: "Village of Brennock", state: "NY", portalUrl: door("brennock-village") });
  assert.equal(doorFor("Town of Brennock", "NY"), null, "the village's door was handed to the town");
  fx.verifyDoor({ ahj: "Town of Kelsall", state: "VT", portalUrl: door("kelsall-town") });
  assert.equal(doorFor("Village of Kelsall", "VT"), null, "the town's door was handed to the village");
});

await check("(h3) MUST-EXCLUDE: a Borough of Tarrow door is never the City of Tarrow's, nor the reverse", () => {
  fx.verifyDoor({ ahj: "Borough of Tarrow", state: "PA", portalUrl: door("tarrow-borough") });
  assert.equal(doorFor("City of Tarrow", "PA"), null, "the borough's door was handed to the city");
  fx.verifyDoor({ ahj: "City of Venlow", state: "PA", portalUrl: door("venlow-city") });
  assert.equal(doorFor("Borough of Venlow", "PA"), null, "the city's door was handed to the borough");
});

await check("(h4) MUST-PASS: a bare name still bridges to its own typed form both ways (Town of Ellery <-> Ellery)", () => {
  fx.verifyDoor({ ahj: "Ellery", state: "WI", portalUrl: door("ellery") });
  assert.deepEqual(doorFor("Town of Ellery", "WI"), { url: door("ellery") });
  fx.verifyDoor({ ahj: "Village of Marnock", state: "WI", portalUrl: door("marnock-village") });
  assert.deepEqual(doorFor("Marnock", "WI"), { url: door("marnock-village") });
});

finish("verified-door-agency-name");
