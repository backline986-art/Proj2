// A WITHHELD READING IS NEVER REPLACED BY A FALLBACK FROM A DIFFERENT FIELD (#445).
//
// The alias table (normalize.ts CANONICAL_ALIAS_SOURCES) fills a canonical key from another field:
// main service rating from the bus rating, then the main breaker. At an unattended door a
// low-confidence reading is withheld and listed for a person; the table then filled the empty key
// from the other field and the row read as an ordinary intake read.
//
//   (A) THROUGH THE REAL DOOR (placeIntakeJob -> createProject):
//       MUST-PASS  the reading of the key itself was withheld: the key stays blank, the review item
//                  still offers the reader's value, and no history row says intake read it.
//       MUST-PASS  a source above the one that would fill it was read and withheld: blank too.
//       MUST-EXCLUDE the field was never read at all: the fallback applies and is marked
//                  "derived from <field>" on its history row; a field's own read carries no mark.
//       MUST-EXCLUDE a reading the record lists as SAVED (a person saw it on the Parser page) stops
//                  nothing.
//   (B) A PERSON'S ANSWER IS KEPT. A value a person gives the blank key survives every later edit,
//       even when it equals a source's value; it is not reported as a diverged alias.
//   (C) VERIFYING THE SOURCE IS NOT AN ANSWER TO THE KEY'S OWN WITHHELD READING (review queue).
//   (D) ONE ANSWER: over a generated set of snapshots, dropping what staleDerivedKeys calls an echo
//       and canonicalizing again gives back the same values (nothing a person gave is lost).
//
// KILL CHECKS: restore the old alias loop (`set(key, pick([key, ...sources]))`) -> (A) must-pass and
// (B) fail; drop the note from recordIntakeRead -> the "derived from" checks fail; drop the guard in
// canonicalAliasForVerifiedField -> (C) fails.
//
// Synthetic data only (a generated PDF, "1xx Test St, Testville, ZZ 00001"). No network.
//   npx tsx backend/test/aliasFallbackWithheld.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "alias-withheld-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.EMAIL_INTAKE_ADDRESS;

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { placeIntakeJob, intakeClientInOrg } = await import("../src/emailIntake");
const { createProject, updateProject, getProjectDetail, humanVerify } = await import("../src/repository");
const { projectFieldHistory } = await import("../src/fieldHistory");
const { CANONICAL_ALIAS_SOURCES, canonicalizeSnapshot, derivedAliasSources, divergedAliases, staleDerivedKeys, withheldReadingFields } = await import("../src/normalize");
const { PARSE_REVIEW_FIELD } = await import("../src/parseReview");
const { PDFDocument, StandardFonts } = await import("pdf-lib");

let failures = 0; let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); passed++; console.log(`  ok   - ${name}`); } catch (e) { failures++; console.error(`  FAIL - ${name}\n         ${(e as Error).stack || (e as Error).message}`); }
};

const db = await openDatabase();
const made = createClient(db, { companyName: "Zzfixture Solar Co", businessEmail: "office@zzfixture.example.test" });
const client = intakeClientInOrg(db, made.id, DEFAULT_ORG_ID)!;
assert.ok(client, "fixture client");

async function planSet(street: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 2; i++) {
    const p = doc.addPage([1224, 792]);
    for (let r = 0; r < 12; r++) p.drawText(`SHEET E-${i} NOTE ${r}: Address: ${street}, Testville, ZZ 00001  NEW 150A PANEL WITH 125A MAIN BREAKER`, { x: 40, y: 740 - r * 36, size: 14, font });
  }
  return Buffer.from(await doc.save());
}

const field = (value: unknown, excerpt = "") => ({ value, confidence: 0.9, evidence: { source: "plan_set", sheet: "E-1", excerpt } });
type Low = Record<string, { value: unknown; kind: string; reason: string }>;
let streetNo = 100;
/** One job through the unattended door. `read`: confident fields. `low`: low-confidence ones with their kind. */
async function drop(read: Record<string, unknown>, low: Low = {}): Promise<string> {
  const street = `${++streetNo} Test St`;
  const fields: Record<string, unknown> = {
    street: field(street), city: field("Testville"), state: field("ZZ"), zip: field("00001"), dcKw: field(6.4),
    moduleMake: field("TestSolar"),
  };
  for (const [k, v] of Object.entries(read)) fields[k] = field(v);
  for (const [k, v] of Object.entries(low)) fields[k] = field(v.value, "NEW 150A PANEL WITH 125A MAIN BREAKER");
  const extraction = {
    provider: "claude", notes: "", fields, lowConfidenceFields: Object.keys(low),
    uncertainties: Object.entries(low).map(([k, v]) => ({ field: k, kind: v.kind, reason: v.reason })),
  };
  const placed = await placeIntakeJob(db, { client, files: [{ filename: "planset.pdf", content: await planSet(street) }], extract: async () => extraction as never, uploadedBy: "tester", source: "bulk_drop" });
  assert.equal(placed.outcome, "created");
  if (placed.outcome !== "created") throw new Error("not created");
  return placed.projectId;
}
const snap = (projectId: string) => getProjectDetail(db, projectId).project.parserSnapshot as Record<string, any>;
type Row = { field_name: string; field_value: string; source_method: string; notes: string };
const rows = (projectId: string, fieldName: string): Row[] =>
  db.query<Row>("SELECT field_name, field_value, source_method, notes FROM extracted_fields WHERE project_id = ? AND field_name = ? ORDER BY created_at, rowid", [projectId, fieldName]);
const history = (projectId: string, fieldName: string) => projectFieldHistory(db, projectId).find((h) => h.field === fieldName);
const reviewNotes = (projectId: string) => String(db.get<{ notes: string }>("SELECT notes FROM human_review_items WHERE project_id = ? AND field_name = ?", [projectId, PARSE_REVIEW_FIELD])?.notes ?? "");

// --- (A) through the real door --------------------------------------------------------------------

let ownWithheld = "";
await check("(A1) MUST-PASS: the service rating's own reading is withheld -> the field stays blank and the review item offers 125 A", async () => {
  ownWithheld = await drop({ busRating: "150", mainBreaker: "125" }, { mainServiceRating: { value: "125", kind: "inferred", reason: "taken from the main breaker callout" } });
  const s = snap(ownWithheld);
  assert.equal(s.mainServiceRating, undefined, "not the bus rating, not the main breaker: blank");
  assert.equal(String(s.busRating), "150", "the bus rating itself is saved as read");
  assert.match(reviewNotes(ownWithheld), /mainServiceRating = 125 \[inferred/, "the reader's own value is offered");
  assert.equal(rows(ownWithheld, "mainServiceRating").length, 0, "no history row says intake read a service rating");
  assert.equal(derivedAliasSources(s).has("mainServiceRating"), false);
});

await check("(A2) MUST-PASS: the bus rating was read and withheld -> the main breaker does not stand in for it", async () => {
  const id = await drop({ mainBreaker: "125" }, { busRating: { value: "150", kind: "inferred", reason: "read off a 120% calculation" } });
  const s = snap(id);
  assert.equal(s.busRating, undefined);
  assert.equal(s.mainServiceRating, undefined, "the lower source is not the answer while the higher one waits for a person");
  assert.equal(String(s.mainBreaker), "125");
});

await check("(A3) MUST-EXCLUDE: never read at all -> the fallback applies and is marked derived from busRating", async () => {
  const id = await drop({ busRating: "150", mainBreaker: "125" });
  const s = snap(id);
  assert.equal(String(s.mainServiceRating), "150");
  const row = rows(id, "mainServiceRating");
  assert.equal(row.length, 1);
  assert.deepEqual([row[0].field_value, row[0].notes], ["150", "derived from busRating"]);
  assert.equal(history(id, "mainServiceRating")?.derivedFrom, "busRating");
  assert.equal(rows(id, "busRating")[0].notes, "", "the bus rating is its own read: no mark");
  assert.equal(history(id, "busRating")?.derivedFrom, null);
  assert.equal(rows(id, "moduleManufacturer")[0].notes, "derived from moduleMake", "every row of the table is marked the same way");
});

await check("(A4) MUST-EXCLUDE: no bus rating read at all -> the main breaker still fills it, marked derived from mainBreaker", async () => {
  const id = await drop({ mainBreaker: "125" });
  assert.equal(String(snap(id).mainServiceRating), "125");
  assert.equal(rows(id, "mainServiceRating")[0].notes, "derived from mainBreaker");
});

await check("(A5) MUST-EXCLUDE: a service rating the reader read with confidence is saved as read, unmarked", async () => {
  const id = await drop({ busRating: "150", mainBreaker: "125", mainServiceRating: "125" });
  assert.equal(String(snap(id).mainServiceRating), "125");
  assert.equal(rows(id, "mainServiceRating")[0].notes, "");
  assert.equal(history(id, "mainServiceRating")?.derivedFrom, null);
});

await check("(A6) MUST-EXCLUDE: a reading the record lists as SAVED (Parser page) stops no fallback", () => {
  const created = createProject(db, {
    street: "190 Test St", city: "Testville", state: "ZZ", zip: "00001", busRating: "150", mainBreaker: "125",
    parseReview: { door: "parser_page", recordedAt: "2026-12-05T00:00:00.000Z", flags: [], uncertain: [{ field: "mainServiceRating", value: "125", kind: "inferred", reason: "a person saw this", sheet: "E-1", excerpt: "", saved: true }], missing: [], conflicts: [], visionPages: [], visionFields: [], pagesNotRead: [] },
  } as never);
  assert.equal(String((created.project.parserSnapshot as Record<string, unknown>).mainServiceRating), "150");
});

// --- (B) a person's answer is kept ----------------------------------------------------------------

await check("(B1) MUST-PASS: a person's value for the blank key survives later edits, even when it equals a source", () => {
  updateProject(db, ownWithheld, { mainServiceRating: "150" }, { editedBy: "Dana Staff", changeSource: "dashboard" });
  assert.equal(String(snap(ownWithheld).mainServiceRating), "150");
  updateProject(db, ownWithheld, { roofMaterial: "Comp shingle" }, { changeSource: "dashboard" });
  assert.equal(String(snap(ownWithheld).mainServiceRating), "150", "an unrelated edit must not drop it as an echo of the bus rating");
  updateProject(db, ownWithheld, { busRating: "200" }, { changeSource: "dashboard" });
  assert.equal(String(snap(ownWithheld).mainServiceRating), "150", "an edit to the source must not move a person's answer");
  assert.equal(history(ownWithheld, "mainServiceRating")?.derivedFrom, null, "a person's entry is not a derivation");
  assert.deepEqual(divergedAliases(snap(ownWithheld)).filter((a) => a.key === "mainServiceRating"), [], "not reported as a diverged alias");
});

await check("(B2) MUST-EXCLUDE: a derived value still follows an edit to its source (and the new row is marked)", async () => {
  const id = await drop({ busRating: "150", mainBreaker: "125" });
  updateProject(db, id, { busRating: "200" }, { changeSource: "dashboard" });
  assert.equal(String(snap(id).mainServiceRating), "200");
  const all = rows(id, "mainServiceRating");
  assert.deepEqual([all[all.length - 1].field_value, all[all.length - 1].notes], ["200", "derived from busRating"]);
});

// --- (C) the review queue -------------------------------------------------------------------------

const busItem = (projectId: string) => db.get<{ id: string }>("SELECT id FROM human_review_items WHERE project_id = ? AND field_name = 'busRating' AND status = 'pending'", [projectId]);

await check("(C1) MUST-PASS: verifying the bus rating does not answer the service rating's own withheld reading", async () => {
  const id = await drop({ mainBreaker: "125" }, { mainServiceRating: { value: "125", kind: "inferred", reason: "taken from the main breaker callout" } });
  const item = busItem(id);
  assert.ok(item, "QC asks for the bus rating");
  humanVerify(db, id, { reviewItemId: item!.id, action: "edit", fieldValue: "150", verifiedBy: "Dana Staff" });
  const s = snap(id);
  assert.equal(String(s.busRating), "150");
  assert.equal(s.mainServiceRating, undefined, "still waiting for its own answer");
});

await check("(C2) MUST-EXCLUDE: with no withheld reading of its own, the verified bus rating fills the service rating as before", async () => {
  const id = await drop({ mainBreaker: "125", roofMaterial: "Comp shingle" });
  assert.equal(String(snap(id).mainServiceRating), "125", "derived from the main breaker until a bus rating arrives");
  const item = busItem(id);
  assert.ok(item, "QC asks for the bus rating");
  humanVerify(db, id, { reviewItemId: item!.id, action: "edit", fieldValue: "150", verifiedBy: "Dana Staff" });
  assert.equal(String(snap(id).mainServiceRating), "150");
});

// --- (D) one answer -------------------------------------------------------------------------------

await check("(D1) dropping what staleDerivedKeys calls an echo never loses a value (generated snapshots)", () => {
  let cases = 0; let dropped = 0; let blocked = 0;
  const options = <T,>(values: T[]) => values;
  for (const [key, sources] of CANONICAL_ALIAS_SOURCES) {
    const chain = [key, ...sources];
    const valueSets = chain.map((_, i) => options([undefined, "A", i === 0 ? "B" : "A", "C"]));
    const combos: Array<Array<string | undefined>> = valueSets.reduce<Array<Array<string | undefined>>>((acc, set) => acc.flatMap((c) => set.map((v) => [...c, v])), [[]]);
    for (const combo of combos) {
      for (let mask = 0; mask < 1 << chain.length; mask++) {
        const withheld = chain.filter((_, i) => mask & (1 << i));
        const snapshot: Record<string, unknown> = {};
        chain.forEach((k, i) => { if (combo[i] !== undefined) snapshot[k] = combo[i]; });
        if (withheld.length) snapshot.parseReview = { uncertain: withheld.map((f) => ({ field: f, value: "x", kind: "inferred", saved: false })) };
        const stored = canonicalizeSnapshot(snapshot as never) as Record<string, unknown>;
        const stale = staleDerivedKeys(stored as never);
        const kept: Record<string, unknown> = { ...stored };
        for (const k of stale) delete kept[k];
        const again = canonicalizeSnapshot(kept as never) as Record<string, unknown>;
        cases++;
        if (stale.includes(key)) dropped++;
        if (withheld.length && stored[key] === undefined && chain.slice(1).some((s) => snapshot[s] !== undefined)) blocked++;
        assert.equal(again[key], stored[key], `${key} lost: ${JSON.stringify({ snapshot, stale })}`);
        // The mark and the echo test agree: marked derived <=> an edit door would re-derive it.
        assert.equal(derivedAliasSources(stored as never).has(key), stale.includes(key) && String(stored[key] ?? "") !== "", `${key} mark: ${JSON.stringify(snapshot)}`);
      }
    }
  }
  assert.ok(cases > 1000 && dropped > 0 && blocked > 0, `generated ${cases}, dropped ${dropped}, blocked ${blocked}`);
  console.log(`         ${cases} generated snapshots: ${dropped} echoes dropped and re-derived, ${blocked} fallbacks stopped by a withheld reading, 0 values lost`);
});

await check("(D2) withheldReadingFields ignores a malformed record", () => {
  assert.deepEqual([...withheldReadingFields({ parseReview: "nope" } as never)], []);
  assert.deepEqual([...withheldReadingFields({ parseReview: { uncertain: [null, 5, { field: 7 }, { field: "busRating", saved: true }, { field: "pvBreaker" }] } } as never)], ["pvBreaker"]);
  assert.deepEqual([...withheldReadingFields(null)], []);
});

db.close?.();
console.log(`\n${failures ? "FAILED" : "PASSED"}: ${passed} passed, ${failures} failed (of ${passed + failures})`);
process.exit(failures ? 1 : 0);
