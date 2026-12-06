// KEEP A READING A SECOND SOURCE BACKS; OFFER EVERY WITHHELD ONE FOR ONE CLICK (#413).
//
// Owner ruling 2026-12-02 ("intake as strict as it needs to be"): at an unattended door a reading a
// second place in the documents backs is kept; an uncorroborated or conflicting one is still withheld
// and offered back with its value and its page; who and where (owner, address, AHJ, utility,
// account, meter) stay withheld when uncertain, as before.
//
//   A  THE DECISION (payloadFromExtraction + readingCorroboration), on the documents' own text:
//      A1 must-pass  an equipment name read off its sheet and printed on a second page is saved, with where;
//      A2 stability  the same pages and value give the same answer on every run and under every label;
//      A3 must-excl  a maker worked out from a product family is not saved, however often the word is printed;
//      A4 must-excl  a number printed twice is not saved; "120A" is never found inside "1120A";
//      A5 must-excl  two different values on the documents are not saved (listed, or labelled with none listed);
//      A6 must-excl  the owner printed on every sheet stays withheld (identity), its pages recorded;
//      A7            a difference of format alone (word order, spacing) is not a disagreement;
//      A8 must-excl  an account / meter reading is never searched for or described;
//      A9 must-excl  with no document text nothing is backed.
//   B  THROUGH THE DOOR (placeIntakeJob -> createProject -> QC -> humanVerify / updateProject):
//      B1 must-pass  the backed name is on the project; the record says where it is printed;
//      B2 must-pass  QC's own homeowner item carries the withheld owner; a bare approve by a named
//                    person saves it, closes the item and records that person (#421);
//      B3 must-pass  a field nothing else asks about gets its own advisory item with the value and both
//                    readings; accepting writes the field and closes it;
//      B4 must-pass  an answer lands on the key the reader read it under (the micro's model, not invModel);
//      B5 must-excl  a dismissed item is never raised again;
//      B6 must-excl  a stale card never overwrites a value a person gave the field since (409, nothing written);
//      B7 must-excl  rule 2: no meter digits in any review item, also when another field's excerpt quotes
//                    them and when the meter was never read at all (#622 is the model-payload side);
//      B8            the new item type never holds a gate; QC's own blocker still does.
//   C  THE CARD (renderReview lifted from frontend/dashboard.js): the withheld card's box holds the value
//      and Accept sends it; QC's own card prefills its box from the offer.
//
// Synthetic data only ("110 Test St, Testville, ZZ 00001", made-up makers). No network.
//   npx tsx backend/test/keepBackedReadings.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO } from "./_isolate";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "keep-backed-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.EMAIL_INTAKE_ADDRESS;

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { placeIntakeJob, payloadFromExtraction, intakeClientInOrg } = await import("../src/emailIntake");
const { updateProject, getProjectDetail, humanVerify, isCriticalReviewItem } = await import("../src/repository");
const { PARSE_WITHHELD_ISSUE_TYPE } = await import("../src/parseReview");
const { documentPlaces, placesPrinting, disagreeingReadings } = await import("../src/readingCorroboration");
const { newestFieldWrites } = await import("../src/fieldHistory");
const { PDFDocument, StandardFonts } = await import("pdf-lib");

let failures = 0; let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); passed++; console.log(`  ok   - ${name}`); } catch (e) { failures++; console.error(`  FAIL - ${name}\n         ${(e as Error).stack || (e as Error).message}`); }
};

const db = await openDatabase();
const made = createClient(db, { companyName: "Zzfixture Solar Co", businessEmail: "office@zzfixture.example.test" });
const client = intakeClientInOrg(db, made.id, DEFAULT_ORG_ID)!;
assert.ok(client, "fixture client");

/** A text plan set: each page carries the title block and its own lines. */
async function planSet(street: string, pages: string[][]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  pages.forEach((lines, i) => {
    const p = doc.addPage([1224, 792]);
    p.drawText(`OWNER: PAT ZZEXAMPLE RESIDENCE   ${street}, Testville, ZZ 00001   SHEET ${i + 1} OF ${pages.length}`, { x: 30, y: 20, size: 9, font });
    lines.forEach((line, r) => p.drawText(line, { x: 40, y: 740 - r * 30, size: 14, font }));
  });
  return Buffer.from(await doc.save());
}

/** The same three sheets as text, page-marked the way the door hands them to the reader. */
const PAGES = [
  ["COVER SHEET PV-1", "MODULES: (13) ZZSOLAR ZZ-400M 400W", "MICROINVERTERS: (13) ZM-800", "UTILITY: ZZ POWER CO   METER 5550 1234"],
  ["ROOF PLAN PV-2", "ROOF FRAMING: 2X4 TRUSS @ 24 O.C.", "PV BREAKER 120A/2P"],
  ["ELECTRICAL E-1", "EQUIPMENT SCHEDULE MANUFACTURER ZZSOLAR MODEL ZZ-400M", "PV BREAKER 120A", "RAFTER DETAIL 2X6 RAFTER"],
];
const planText = PAGES.map((lines, i) => `--- PAGE ${i + 1} ---\nOWNER: PAT ZZEXAMPLE RESIDENCE 110 Test St, Testville, ZZ 00001\n${lines.join("\n")}`).join("\n");

const f = (value: unknown, sheet: string, excerpt: string, confidence = 0.4) => ({ value, confidence, evidence: { source: "plan_set", sheet, excerpt } });
const sure = (value: unknown) => ({ value, confidence: 0.95 });
/** One unattended read of the three sheets: identity confident except owner / utility / meter. */
function job1Extraction(over: { moduleMakeKind?: string | null; conflicts?: unknown[] } = {}) {
  const kind = over.moduleMakeKind === undefined ? "inferred" : over.moduleMakeKind;
  return {
    fields: {
      street: sure("110 Test St"), city: sure("Testville"), state: sure("ZZ"), zip: sure("00001"), ahj: sure("City of Testville"),
      moduleModel: sure("ZZ-400M"), moduleWattage: sure(400), moduleQty: sure(13), pvMicroModel: sure("ZM-800"), pvMicroQty: sure(13),
      dcKw: sure(5.2), acKw: sure(4.0),
      owner: f("Pat Zzexample", "PV-1", "OWNER: PAT ZZEXAMPLE RESIDENCE"),
      moduleMake: f("ZZSOLAR", "PV-1", "MODULES: (13) ZZSOLAR ZZ-400M 400W"),
      pvMicroMake: f("ZZSOLAR", "PV-1", "MICROINVERTERS: (13) ZM-800"),
      pvBreaker: f("120A", "PV-2", "PV BREAKER 120A/2P"),
      framingType: f("Truss", "PV-2", "ROOF FRAMING: 2X4 TRUSS @ 24 O.C."),
      roofMaterial: f("Comp shingle", "PV-2", "", 0.3),
      utility: f("ZZ Power Co", "PV-1", "UTILITY: ZZ POWER CO   METER 5550 1234"),
      meter: f("55501234", "PV-1", "METER 5550 1234"),
    },
    lowConfidenceFields: ["owner", "moduleMake", "pvMicroMake", "pvBreaker", "framingType", "roofMaterial", "utility", "meter"],
    uncertainties: [
      { field: "owner", kind: "inferred", reason: "the title block names a residence, not an owner line" },
      ...(kind ? [{ field: "moduleMake", kind, reason: "the module line runs maker and model together" }] : []),
      { field: "pvMicroMake", kind: "inferred", reason: "taken from the product family; the micro line prints no maker" },
      { field: "pvBreaker", kind: "inferred", reason: "no breaker label beside the value" },
      { field: "framingType", kind: "conflicting", reason: "PV-2 says truss, E-1 says rafter" },
      { field: "roofMaterial", kind: "guessed", reason: "no roof material is printed" },
      { field: "utility", kind: "inferred", reason: "read from a meter callout" },
      { field: "meter", kind: "unreadable", reason: "a smudged digit: 5550 1234 or 5550 1284" },
    ],
    conflicts: over.conflicts ?? [{ field: "framingType", readings: [{ value: "Truss", source: "plan_set", sheet: "PV-2" }, { value: "Rafter", source: "plan_set", sheet: "E-1" }], note: "truss or rafter" }],
  };
}
type Decided = ReturnType<typeof payloadFromExtraction>;
const decide = (extraction: unknown, docs: unknown = { planText }): Decided => payloadFromExtraction(extraction as never, docs as never);
const row = (d: Decided, field: string) => d.uncertain.find((u) => u.field === field)!;

// --- A: the decision -----------------------------------------------------------------------------

await check("A1 MUST-PASS: an equipment name read off its sheet and printed on a second page is saved, with where it is printed", () => {
  const d = decide(job1Extraction());
  assert.equal(d.payload.moduleMake, "ZZSOLAR");
  assert.ok(!d.unsure.includes("moduleMake"));
  assert.equal(row(d, "moduleMake").saved, true);
  assert.equal(row(d, "moduleMake").printedOn, "pages 1, 3");
});

await check("A2 STABILITY: the same pages and value give the same answer on three runs and under every label the reader may give it", () => {
  const runs = [1, 2, 3].map(() => JSON.stringify(decide(job1Extraction()).uncertain.map((u) => [u.field, u.saved, u.printedOn ?? ""])));
  assert.equal(new Set(runs).size, 1, "three runs, one answer");
  for (const kind of ["inferred", "guessed", "unreadable", "unconfirmed", null]) {
    const d = decide(job1Extraction({ moduleMakeKind: kind }));
    assert.equal(row(d, "moduleMake").saved, true, `label ${kind ?? "(no uncertainty row)"}: the backing decides, not the label`);
  }
});

await check("A3 MUST-EXCLUDE: a maker worked out from a product family is not saved, though the same word is printed on two pages", () => {
  const d = decide(job1Extraction());
  assert.equal(d.payload.pvMicroMake, undefined);
  assert.equal(row(d, "pvMicroMake").saved, false);
  assert.equal(row(d, "pvMicroMake").printedOn, "pages 1, 3", "where the word stands is still recorded for the person");
});

await check("A4 MUST-EXCLUDE: a number printed twice and in its own excerpt is not saved; a value is never found inside a longer one", () => {
  const d = decide(job1Extraction());
  assert.equal(d.payload.pvBreaker, undefined);
  assert.equal(row(d, "pvBreaker").saved, false);
  const places = documentPlaces({ planText: "--- PAGE 1 ---\nMAIN 1120A\n--- PAGE 2 ---\nMODEL ZM-800\n--- PAGE 3 ---\nZM 80" });
  assert.deepEqual(placesPrinting("pvBreaker", "120A", places).map((p) => p.label), [], "120A is not inside 1120A");
  assert.deepEqual(placesPrinting("pvMicroModel", "ZM-80", places).map((p) => p.label), ["page 3"], "ZM-80 is not inside ZM-800; spacing and punctuation are ignored");
});

await check("A5 MUST-EXCLUDE: two different values on the documents are not saved, however often each is printed", () => {
  const listed = decide(job1Extraction({ conflicts: [{ field: "moduleMake", readings: [{ value: "ZZSOLAR", sheet: "PV-1" }, { value: "Othersun", sheet: "E-1" }] }] }));
  assert.equal(row(listed, "moduleMake").saved, false, "listed readings differ");
  const labelled = decide(job1Extraction({ moduleMakeKind: "conflicting", conflicts: [] }));
  assert.equal(row(labelled, "moduleMake").saved, false, "labelled conflicting with nothing listed to compare");
  const agreeing = decide(job1Extraction({ moduleMakeKind: "conflicting", conflicts: [{ field: "moduleMake", readings: [{ value: "ZZSOLAR", sheet: "PV-1" }, { value: "zzsolar", sheet: "E-1" }] }] }));
  assert.equal(row(agreeing, "moduleMake").saved, true, "labelled conflicting, but every listed reading says the same");
});

await check("A6 MUST-EXCLUDE: the owner printed in the title block of every sheet stays withheld (identity), its pages recorded", () => {
  const d = decide(job1Extraction());
  assert.equal(d.payload.owner, undefined);
  assert.equal(row(d, "owner").saved, false);
  assert.equal(row(d, "owner").printedOn, "pages 1-3");
  assert.equal(row(d, "utility").saved, false);
});

await check("A7: a difference of format alone is not a disagreement; a different value is", () => {
  const two = (field: string, a: string, b: string) => disagreeingReadings([{ field, readings: [{ value: a, sheet: "PV-1" }, { value: b, sheet: "bill" }] } as never], field, a);
  assert.deepEqual(two("street", "12 Sample St W", "12 W Sample St"), []);
  assert.deepEqual(two("pvBreaker", "40A", "40 A"), []);
  assert.equal(two("pvBreaker", "125", "150").length, 2, "both values kept for the person");
});

await check("A8 MUST-EXCLUDE: an account or meter reading is never searched for or described, even printed on every page", () => {
  const d = decide(job1Extraction());
  assert.equal(row(d, "meter").saved, false);
  assert.equal(row(d, "meter").printedOn, undefined);
});

await check("A9 MUST-EXCLUDE: with no document text nothing is backed", () => {
  const d = decide(job1Extraction(), null);
  assert.equal(row(d, "moduleMake").saved, false);
  assert.equal(d.payload.moduleMake, undefined);
});

// --- B: through the door -------------------------------------------------------------------------

const seenPlanText: string[] = [];
const placed = await placeIntakeJob(db, {
  client, files: [{ filename: "planset.pdf", content: await planSet("110 Test St", PAGES) }],
  extract: async (texts: { planText: string }) => { seenPlanText.push(texts.planText); return { provider: "claude", notes: "", ...job1Extraction() } as never; },
  uploadedBy: "tester", source: "bulk_drop",
} as never);
assert.equal(placed.outcome, "created", "job 1 is created");
const pid = (placed as { projectId: string }).projectId;
const snap = (projectId = pid) => getProjectDetail(db, projectId).project.parserSnapshot as Record<string, any>;
type Item = { id: string; issue_type: string; field_name: string; parser_value: string; llm_suggested_value: string; source_excerpt: string; notes: string; status: string };
const items = (projectId = pid) => db.query<Item>("SELECT * FROM human_review_items WHERE project_id = ? ORDER BY created_at, rowid", [projectId]);
const itemOn = (field: string, projectId = pid) => items(projectId).filter((i) => i.field_name === field);
const TESS = "Tess Reviewer";

await check("B1 MUST-PASS: the backed name is on the project and the record says where it is printed", () => {
  assert.match(seenPlanText[0] ?? "", /---\s*PAGE 3\s*---/, "the door reads page-marked text (sanity)");
  const s = snap();
  assert.equal(s.moduleMake, "ZZSOLAR");
  const rec = s.parseReview.uncertain.find((u: { field: string }) => u.field === "moduleMake");
  assert.deepEqual([rec.saved, rec.printedOn], [true, "pages 1, 3"]);
  assert.equal(s.owner, undefined, "the owner is not");
});

await check("B2 MUST-PASS: QC's own homeowner item carries the withheld owner; a bare approve by a named person saves it, closes it and records the person", () => {
  const owned = itemOn("homeownerName");
  assert.equal(owned.length, 1, "one item for the field: QC's, never a second advisory row");
  assert.notEqual(owned[0].issue_type, PARSE_WITHHELD_ISSUE_TYPE);
  assert.equal(owned[0].llm_suggested_value, "Pat Zzexample", "the box holds the reading");
  assert.match(owned[0].source_excerpt, /on PV-1/);
  assert.match(owned[0].source_excerpt, /printed on pages 1-3/);
  humanVerify(db, pid, { reviewItemId: owned[0].id, action: "approve", verifiedBy: TESS });
  const s = snap();
  assert.equal(s.owner, "Pat Zzexample");
  assert.equal(getProjectDetail(db, pid).project.homeownerName, "Pat Zzexample");
  assert.equal(itemOn("homeownerName").filter((i) => i.status === "pending").length, 0);
  assert.equal(newestFieldWrites(db, pid).get("homeownerName")?.byPerson, true, "a named person's check (#421)");
});

await check("B3 MUST-PASS: a field nothing else asks about gets its own advisory item with the value and both readings; accepting writes it and closes it", () => {
  const own = itemOn("framingType");
  assert.equal(own.length, 1);
  assert.equal(own[0].issue_type, PARSE_WITHHELD_ISSUE_TYPE);
  assert.equal(own[0].status, "pending");
  assert.equal(own[0].llm_suggested_value, "Truss");
  assert.match(own[0].source_excerpt, /Truss on PV-2 vs Rafter on E-1/);
  humanVerify(db, pid, { reviewItemId: own[0].id, action: "approve", verifiedBy: TESS });
  assert.equal(snap().framingType, "Truss");
  assert.deepEqual(itemOn("framingType").map((i) => i.status), ["approved"], "closed, and not raised again");
  assert.equal(newestFieldWrites(db, pid).get("framingType")?.byPerson, true);
});

await check("B5 MUST-EXCLUDE: a dismissed item is never raised again", () => {
  const own = itemOn("roofMaterial");
  assert.equal(own.length, 1);
  humanVerify(db, pid, { reviewItemId: own[0].id, action: "reject", verifiedBy: TESS });
  updateProject(db, pid, { tilt: 20 } as never, { editedBy: TESS });
  updateProject(db, pid, { azimuth: 180 } as never, { editedBy: TESS });
  assert.deepEqual(itemOn("roofMaterial").map((i) => i.status), ["rejected"]);
  assert.equal(snap().roofMaterial, undefined, "dismissing leaves the field blank");
});

await check("B6 MUST-EXCLUDE: a stale card never overwrites a value a person gave the field since", () => {
  const own = itemOn("inverterMake");
  assert.equal(own.length, 1, "the micro's maker is offered under the queue's own name");
  assert.equal(own[0].llm_suggested_value, "ZZSOLAR");
  updateProject(db, pid, { pvMicroMake: "Zzmicro" } as never, { editedBy: TESS });
  assert.equal(itemOn("inverterMake")[0].status, "approved", "the offer is over once the field holds a value");
  assert.throws(() => humanVerify(db, pid, { reviewItemId: own[0].id, action: "approve", verifiedBy: "Other Person" }), (e: { status?: number }) => e?.status === 409);
  assert.equal(snap().pvMicroMake, "Zzmicro", "the person's value stands");
});

await check("B8: the new item type never holds a gate; QC's own item on a withheld field keeps its type and its message", () => {
  const mine = items().filter((x) => x.issue_type === PARSE_WITHHELD_ISSUE_TYPE);
  assert.ok(mine.length >= 3, "framingType, roofMaterial and the micro's maker each had one");
  for (const i of mine) assert.equal(isCriticalReviewItem({ status: "pending", fieldName: i.field_name, issueType: i.issue_type }), false);
  // A field a QC row asks about keeps QC's item: the offer fills its box and source line only.
  for (const [field, offered] of [["pvBreaker", "120A"], ["utility", "ZZ Power Co"]] as const) {
    const qc = itemOn(field);
    assert.equal(qc.length, 1, `${field}: one item`);
    assert.notEqual(qc[0].issue_type, PARSE_WITHHELD_ISSUE_TYPE, `${field}: QC's own type`);
    assert.doesNotMatch(qc[0].notes, /did not save it/, `${field}: QC's own message`);
    assert.equal(qc[0].llm_suggested_value, offered, `${field}: the box holds the reading`);
  }
});

// Job 2: the micro's model is withheld and invModel was never read; the AHJ's excerpt quotes a
// meter-like number while no meter reading exists at all.
const PAGES2 = [["COVER SHEET PV-1", "MICROINVERTERS: ZM-800", "JURISDICTION: CITY OF TESTVILLE   METER # 4441 2345"], ["ROOF PLAN PV-2", "ROOF FRAMING: 2X4 RAFTER"]];
const placed2 = await placeIntakeJob(db, {
  client, files: [{ filename: "planset.pdf", content: await planSet("111 Test St", PAGES2) }],
  extract: async () => ({
    provider: "claude", notes: "",
    fields: {
      street: sure("111 Test St"), city: sure("Testville"), state: sure("ZZ"), zip: sure("00001"), owner: sure("Pat Zzexample"), utility: sure("ZZ Power Co"),
      pvMicroModel: f("ZM-800", "PV-1", "MICROINVERTERS: ZM-800"),
      ahj: f("City of Testville", "PV-1", "JURISDICTION: CITY OF TESTVILLE   METER # 4441 2345"),
    },
    lowConfidenceFields: ["pvMicroModel", "ahj"],
    uncertainties: [{ field: "pvMicroModel", kind: "guessed", reason: "printed once" }, { field: "ahj", kind: "inferred", reason: "from the cover line" }],
  }) as never,
  uploadedBy: "tester", source: "bulk_drop",
} as never);
assert.equal(placed2.outcome, "created", "job 2 is created");
const pid2 = (placed2 as { projectId: string }).projectId;

await check("B4 MUST-PASS: an answer lands on the key the reader read it under (the micro's model, not invModel)", () => {
  const inv = itemOn("inverterModel", pid2);
  assert.equal(inv.length, 1);
  assert.equal(inv[0].llm_suggested_value, "ZM-800");
  humanVerify(db, pid2, { reviewItemId: inv[0].id, action: "approve", verifiedBy: TESS });
  const s = snap(pid2);
  assert.equal(s.pvMicroModel, "ZM-800");
  assert.ok(!s.invModel, "invModel was never read and is not written");
});

await check("B7 MUST-EXCLUDE (rule 2): no meter digits in any review item, also when another field's excerpt quotes them", () => {
  const digits = (projectId: string) => items(projectId).map((i) => [i.parser_value, i.llm_suggested_value, i.source_excerpt, i.notes].join(" ").replace(/[\s\-.#]/g, "")).join(" | ");
  assert.doesNotMatch(digits(pid), /55501234|55501284/, "job 1: the meter reading and the utility's excerpt");
  assert.doesNotMatch(digits(pid2), /44412345/, "job 2: no meter read at all, digits only in the AHJ's excerpt");
  const meter = itemOn("meterNumber");
  assert.ok(meter.length >= 1);
  assert.equal(meter[0].llm_suggested_value, "", "a meter reading is never offered");
  const ahj = itemOn("ahj", pid2);
  assert.equal(ahj[0]?.llm_suggested_value, "City of Testville", "the AHJ itself is still offered");
});

// --- C: the card ---------------------------------------------------------------------------------

await check("C1: the withheld card's box holds the value and Accept sends it; QC's own card prefills its box from the offer", () => {
  const dashboard = fs.readFileSync(path.join(REPO, "frontend", "dashboard.js"), "utf8").replace(/\r\n/g, "\n");
  const cut = (kind: "function" | "const", name: string): string => {
    const re = kind === "function" ? new RegExp(`^(?:async )?function ${name}\\(`, "m") : new RegExp(`^const ${name} = `, "m");
    const m = re.exec(dashboard);
    assert.ok(m, `${name} is in dashboard.js`);
    if (kind === "const" && !/^const \w+ = [{[]/.test(dashboard.slice(m.index, m.index + 200))) return dashboard.slice(m.index, dashboard.indexOf(";", m.index) + 1);
    let depth = 0, end = -1;
    for (let j = dashboard.indexOf("{", m.index); j < dashboard.length; j++) {
      if (dashboard[j] === "{") depth++;
      else if (dashboard[j] === "}") { depth--; if (depth === 0) { end = j + 1; break; } }
    }
    return dashboard.slice(m.index, end) + (kind === "const" ? ";" : "");
  };
  const wanted: Array<["function" | "const", string]> = [
    ["function", "esc"], ["function", "plural"], ["function", "humanize"], ["function", "statusBadge"], ["function", "camelToTitle"],
    ["const", "REVIEW_FIELD_LABELS"], ["function", "reviewLabel"], ["function", "reviewHint"], ["const", "REVIEW_WARNING_FIELDS"],
    ["function", "reviewNotesDisplay"], ["const", "ADVISORY_REVIEW_ISSUE_TYPES"], ["const", "REVIEW_NEXT_LINE"], ["const", "REVIEW_ADVISORY_TITLES"],
    ["function", "inverterSpecsFromSnapshot"], ["function", "inverterLookupBasis"], ["function", "inverterOutputBodyHtml"],
    ["function", "portalQuestionBodyHtml"], ["function", "portalQuestionChoice"], ["function", "reviewCardHtml"],
  ];
  const stubs = ["function correctionReviewBodyHtml() { return \"\"; }"];
  const lib = new Function("state", `${stubs.join("\n")}\n${wanted.map(([k, n]) => cut(k, n)).join("\n\n")}\nreturn { reviewCardHtml };`)({ detail: null }) as { reviewCardHtml: (item: unknown, ctx?: unknown) => string };
  const base = { projectId: "p-1", parserValue: "", sourceExcerpt: "Read on PV-2 and not saved.", status: "pending", notes: "", createdAt: "", updatedAt: "" };
  const withheld = lib.reviewCardHtml({ ...base, id: "w1", issueType: PARSE_WITHHELD_ISSUE_TYPE, fieldName: "framingType", llmSuggestedValue: "Truss" }, {});
  assert.match(withheld, /<input id="review-w1" value="Truss"/);
  assert.match(withheld, /data-review-action="edit" data-review-id="w1"[^>]*>.*Accept/s);
  assert.match(withheld, /data-review-action="reject" data-review-id="w1"/);
  const qcCard = lib.reviewCardHtml({ ...base, id: "q1", issueType: "Homeowner name", fieldName: "homeownerName", llmSuggestedValue: "Pat Zzexample" }, {});
  assert.match(qcCard, /<input id="review-q1" value="Pat Zzexample"/);
});

console.log(`\nkeepBackedReadings: ${passed} passed, ${failures} failed`);
if (failures) { console.error(`FAIL - keepBackedReadings (${failures})`); process.exit(1); }
console.log("ok - keepBackedReadings");
process.exit(0);
