// A PLAN SET TYPED AS A LETTER OR A BILL LOSES THE WHOLE PLAN READ, SILENTLY (#414).
//
// Through the real per-job pipeline both unattended doors call (emailIntake.placeIntakeJob), with
// generated PDFs and a fake reader under the real extractor:
//
//   MUST PASS    - a 20-page plan set named "Stamped_Plans.pdf" is the plan set (its name says letter);
//                - a plan set whose cover prints "METER NUMBER: 000" is the plan set (one phrase used
//                  to make it a utility bill, whatever its name);
//                - two letters in one folder are BOTH read, each as its own document of the slot;
//                - a 30,000-character letter in the 12,000-character slot leaves a visible "partly
//                  read" note on the saved project, in its review item and on the Parser's response;
//                - a set the door could not tell, typed a letter by its name, is re-typed and the job
//                  read again when the reader says it is a plan set: once, never a boxed file;
//                - a job with no plan set says so; a second plan set is kept and named, not read;
//                - the reviewer's plan-set lookup answers "none" rather than any stored PDF.
//   MUST EXCLUDE - a 3-page sealed calculation named "structural calc.pdf" stays a structural letter,
//                  sheet numbers on every page and all; a 2-page PDF bill stays a bill; a long
//                  calculation package and a data-sheet packet are not plan sets; a slot under its
//                  bound is flagged by nothing and is byte-for-byte what it was.
//
// Synthetic data only: made-up addresses, example.test domains, generated PDFs. No network, no model.
//   npx tsx backend/test/intakeDocumentTyping.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "intake-typing-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.EMAIL_INTAKE_ADDRESS;

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { placeIntakeJob, modelIntakeExtractor, intakeClientInOrg, sortAttachments, NO_PLAN_SET_NOTE } = await import("../src/emailIntake");
const { createProject, getProjectDetail } = await import("../src/repository");
const { saveProjectDocument } = await import("../src/projectDocuments");
const { planSetEvidence } = await import("../src/intakeTyping");
const { SLOT_TEXT_BOUNDS, joinSlotDocuments, slotTextForExtraction, documentsPartlyRead, partlyReadLine } = await import("../src/slotText");
const { extractParserFields } = await import("../src/parserExtraction");
const { misfiledPlanSetsFromAnswer } = await import("../src/llm");
const { findPlanSetPdf } = await import("../src/pageImages");
const { planSetIdentity } = await import("../src/reviewerVision");
const { sanitizeParseReview, parseReviewNotice, parseReviewSummaryLines, PARSE_REVIEW_FIELD } = await import("../src/parseReview");
const { PDFDocument, StandardFonts } = await import("pdf-lib");

let failures = 0; let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); passed++; console.log(`  ok   - ${name}`); } catch (e) { failures++; console.error(`  FAIL - ${name}\n         ${(e as Error).stack || (e as Error).message}`); }
};

const db = await openDatabase();
const made = createClient(db, { companyName: "Zztyping Solar Co", businessEmail: "office@zztyping.example.test" });
const client = intakeClientInOrg(db, made.id, DEFAULT_ORG_ID)!;
assert.ok(client, "fixture client");

/** A PDF of text pages: one array of lines per page. */
async function pdf(pages: string[][]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = doc.addPage([1224, 792]);
    lines.forEach((line, i) => page.drawText(line, { x: 30, y: 770 - i * 8, size: 6, font }));
  }
  return Buffer.from(await doc.save());
}

const SHEETS: Array<[string, string]> = [["SITE PLAN", "PV-1"], ["ELECTRICAL LINE DIAGRAM", "E-1"], ["ATTACHMENT DETAIL", "S-1"], ["WARNING LABELS", "E-2"]];
/** A plan set of `count` pages: a cover with a sheet index, then title-blocked sheets. `cover` adds
 *  lines to the cover after its index. The cover never spells out the one-line's usual name, so the
 *  old bill-or-not scorer saw on it what it saw on the real covers. */
function planSetPages(count: number, street: string, cover: string[] = []): string[][] {
  const pages: string[][] = [[
    "PV-0 COVER SHEET", "SOLAR PHOTOVOLTAIC SYSTEM", `Address: ${street}, Testville, ZZ 00001`, "SHEET INDEX",
    "PV-0 COVER SHEET", "PV-1 SITE PLAN", "E-1 ELECTRICAL DIAGRAM", "S-1 ATTACHMENT DETAIL", "E-2 LABELS", ...cover,
  ]];
  for (let i = 1; i < count; i++) {
    const [title, number] = SHEETS[(i - 1) % SHEETS.length];
    pages.push([title, `SHEET NUMBER: ${number}`, `SHEET ${i} NOTE: CONDUCTORS PER PLAN, SEE DETAIL ${i}`]);
  }
  return pages;
}
/** Cover filler long enough that the old scorer's 4,000-character sample never left the cover. */
const GENERAL_NOTES = Array.from({ length: 60 }, (_, i) => `GENERAL NOTE ${i + 1}: ALL WORK SHALL COMPLY WITH THE ADOPTED CODES AND THE MANUFACTURER INSTRUCTIONS FOR THIS INSTALLATION.`);
/** A drawing set the door cannot tell: no sheet index, no sheet names it knows. */
const untoldSet = (street: string) => Array.from({ length: 6 }, (_, i) => [`DRAWING ${i + 1} OF 6`, `Address: ${street}, Testville, ZZ 00001`, "ARRAY LAYOUT AND CONDUCTOR ROUTING", `ROOF PLANE ${i + 1} MODULES AND STRINGS`]);
/** A sealed three-sheet calculation on the designer's title block: a sheet number on every page. */
const sealedCalc = (tag: string) => [1, 2, 3].map((i) => [`STRUCTURAL CALCULATIONS ${tag}`, `SHEET NUMBER: S-${i}`, "ATTACHMENT DETAIL", "RAFTER 2X6 AT 24 IN O.C.  GROUND SNOW 25 PSF", "SEALED BY THE ENGINEER OF RECORD"]);
const billPages = [["Your bill", "Account number 00-1111-22", "Billing period Oct 2026", "Amount due $12.34"], ["Meter number 000", "kWh used 512", "Current charges $12.34"]];

type Texts = { planText: string; utilityBillText: string; structuralLetterText: string };
/** The reader, recording what text reached it in which slot. `say` adds to its answer per call. */
function reader(say: (call: number, t: Texts) => Record<string, unknown> = () => ({})) {
  const seen: Texts[] = [];
  const extract = async (t: Texts) => {
    seen.push({ ...t });
    const street = /Address: ([^,]+), ([^,]+), ([A-Z]{2}) (\d{5})/.exec(`${t.planText}\n${t.utilityBillText}\n${t.structuralLetterText}`);
    const f = (value: unknown) => ({ value, confidence: 0.95 });
    return {
      provider: "claude", lowConfidenceFields: [], notes: "",
      fields: street ? { street: f(street[1]), city: f(street[2]), state: f(street[3]), zip: f(street[4]) } : {},
      ...say(seen.length, t),
    } as never;
  };
  return { seen, extract };
}
const place = (files: Array<{ filename: string; content: Buffer; slot?: "plan_set" | "structural_letter" | "utility_bill" | "meter_photo" }>, extract: ReturnType<typeof reader>["extract"] | ReturnType<typeof modelIntakeExtractor>, source = "bulk_drop") =>
  placeIntakeJob(db, { client, files, extract: extract as never, uploadedBy: "tester", source });
const typeOf = (placed: Awaited<ReturnType<typeof place>>, name: string) => placed.files.find((f) => f.name === name)?.docType;
const snap = (projectId: string) => getProjectDetail(db, projectId).project.parserSnapshot as Record<string, any>;
const storedTypes = (projectId: string) => db.query<{ doc_type: string; original_filename: string }>("SELECT doc_type, original_filename FROM project_documents WHERE project_id = ?", [projectId]);
const reviewItem = (projectId: string) => String(db.get<{ notes: string }>("SELECT notes FROM human_review_items WHERE project_id = ? AND field_name = ?", [projectId, PARSE_REVIEW_FIELD])?.notes ?? "");

// --- (1) the plan set is known by its pages --------------------------------------------------------

await check("(1a) MUST-PASS: a 20-page plan set named Stamped_Plans.pdf is typed plan set, and its text reaches the reader as the plan set", async () => {
  const r = reader();
  const placed = await place([{ filename: "Stamped_Plans.pdf", content: await pdf(planSetPages(20, "101 Test St")) }], r.extract);
  assert.equal(placed.outcome, "created");
  assert.equal(typeOf(placed, "Stamped_Plans.pdf"), "plan_set", "the name says letter; the pages say plan set");
  assert.equal(r.seen.length, 1);
  assert.ok(r.seen[0].planText.includes("101 Test St") && r.seen[0].planText.includes("--- PAGE 20 ---"), "all 20 pages reached the reader, page-marked, as the plan set");
  assert.equal(r.seen[0].structuralLetterText, "", "nothing went to the letter slot");
  if (placed.outcome === "created") assert.deepEqual(storedTypes(placed.projectId).map((d) => d.doc_type), ["plan_set"], "saved on the project as the plan set");
  assert.ok(!placed.outcome || !("missing" in placed) || !placed.missing.includes("The plan set (PDF)"), "the plan set is not reported missing");
});

await check("(1b) MUST-PASS: a plan set whose cover prints METER NUMBER: 000 is typed plan set, not utility bill", async () => {
  const r = reader();
  const content = await pdf(planSetPages(12, "102 Test St", ["METER NUMBER: 000", "MODULE MODEL ZZ-400", ...GENERAL_NOTES]));
  const placed = await place([{ filename: "job-17.pdf", content }], r.extract);
  assert.equal(typeOf(placed, "job-17.pdf"), "plan_set");
  assert.ok(r.seen[0].planText.includes("102 Test St"), "read as the plan set");
  assert.equal(r.seen[0].utilityBillText, "", "nothing went to the bill slot");
});

await check("(1c) MUST-EXCLUDE: a 3-page sealed calculation named structural calc.pdf stays a structural letter; a 2-page PDF bill stays a bill", async () => {
  const r = reader();
  const placed = await place([
    { filename: "plans.pdf", content: await pdf(planSetPages(8, "103 Test St")) },
    { filename: "structural calc.pdf", content: await pdf(sealedCalc("A")) },
    { filename: "scan0001.pdf", content: await pdf(billPages) },
  ], r.extract);
  assert.equal(typeOf(placed, "plans.pdf"), "plan_set");
  assert.equal(typeOf(placed, "structural calc.pdf"), "structural_letter", "a sheet number on every page does not make three calc sheets a plan set");
  assert.equal(typeOf(placed, "scan0001.pdf"), "utility_bill", "a bill is still told by its text");
  assert.ok(r.seen[0].structuralLetterText.includes("STRUCTURAL CALCULATIONS A") && r.seen[0].utilityBillText.includes("Amount due"), "each reached the reader in its own slot");
  assert.ok(!r.seen[0].structuralLetterText.includes("DOCUMENT 1 of"), "one file in a slot is its own text, unmarked");
});

await check("(1d) MUST-EXCLUDE: page count alone types nothing — a 40-page calculation package and a data-sheet packet are not plan sets", () => {
  const calcs = Array.from({ length: 40 }, (_, i) => `LOAD COMBINATION ${i + 1}  D + 0.75 L + 0.75 S  MEMBER CHECK RATIO 0.${i + 10}  ASCE 7-16 CHAPTER 30`);
  assert.equal(planSetEvidence(calcs).isPlanSet, false, "forty pages of calculations");
  const sheets = Array.from({ length: 13 }, (_, i) => `MODULE SPEC SHEET  SHEET NUMBER: DS-${i + 1}  ZZ-400 DATA`);
  const ev = planSetEvidence(sheets);
  assert.ok(ev.sheetPages >= 13 && !ev.isPlanSet, "thirteen title-blocked data sheets, no index, no one-line, no site plan");
  assert.equal(planSetEvidence(["SITE PLAN SHEET NUMBER: PV-1", "see PV-1", "letter text"]).isPlanSet, false, "one cited sheet");
  assert.equal(planSetEvidence([]).isPlanSet, false, "no text layer is no evidence either way");
  assert.equal(planSetEvidence(["SITE PLAN  SHEET NUMBER: PV-1", "SINGLE LINE DIAGRAM  SHEET NUMBER: E-1", "WARNING LABELS  SHEET NUMBER: E-2"]).isPlanSet, true, "no index: a one-line and a site plan among three sheets");
});

// --- (2) every file of a type is read; a cut is said ------------------------------------------------

await check("(2a) MUST-PASS: two letters in one folder are both read, each as its own document of the slot", async () => {
  const r = reader();
  const placed = await place([
    { filename: "plans.pdf", content: await pdf(planSetPages(8, "104 Test St")) },
    { filename: "engineer letter roof.pdf", content: await pdf(sealedCalc("ROOF-ONE")) },
    { filename: "engineer letter carport.pdf", content: await pdf(sealedCalc("CARPORT-TWO")) },
  ], r.extract);
  assert.equal(placed.files.filter((f) => f.docType === "structural_letter").length, 2);
  const letter = r.seen[0].structuralLetterText;
  assert.ok(letter.includes("ROOF-ONE") && letter.includes("CARPORT-TWO"), "the second letter was read too");
  assert.ok(letter.includes("--- DOCUMENT 1 of 2 ---") && letter.includes("--- DOCUMENT 2 of 2 ---"), "each under its own document line");
});

await check("(2b) the slot bounds: one file is the bytes it always was; several share the bound; under the bound nothing is flagged", () => {
  const short = "A".repeat(500);
  assert.deepEqual(slotTextForExtraction("structural_letter", short), { text: short, charsTotal: 500, charsRead: 500, documents: 1 });
  const long = "B".repeat(30_000);
  assert.equal(slotTextForExtraction("structural_letter", long).text, long.slice(0, 12_000), "exactly the old slice");
  assert.equal(slotTextForExtraction("utility_bill", long).text, long.slice(0, 8_000));
  assert.equal(slotTextForExtraction("meter_photo", long).text, long.slice(0, 2_000));
  assert.deepEqual(SLOT_TEXT_BOUNDS, { utility_bill: 8000, meter_photo: 2000, structural_letter: 12000 });
  // Two letters, the first far over the bound: the second is not crowded out.
  const two = slotTextForExtraction("structural_letter", joinSlotDocuments(["C".repeat(30_000), "D".repeat(3_000)]));
  assert.equal(two.documents, 2);
  assert.ok(two.text.includes("D".repeat(3_000)), "the short second letter is whole");
  assert.equal(two.charsRead, 12_000, "the bound is shared, not exceeded");
  assert.equal(two.charsTotal, 33_000);
  assert.ok(two.text.includes("C".repeat(9_000)) && !two.text.includes("C".repeat(9_001)), "the first took what the second did not use");
  assert.deepEqual(documentsPartlyRead({ utilityBillText: short, structuralLetterText: short, meterText: "" }), [], "MUST-EXCLUDE: nothing cut, nothing flagged");
  assert.deepEqual(documentsPartlyRead({ structuralLetterText: long }), [{ document: "structural_letter", charsRead: 12_000, charsTotal: 30_000 }]);
  assert.equal(joinSlotDocuments(["only"]), "only");
  assert.equal(joinSlotDocuments(["", "  "]), "");
});

await check("(2c) MUST-PASS: a 30,000-character letter in the 12,000-character slot is flagged on the Parser's response", async () => {
  const llm = { async extractProjectFields() { return { provider: "claude", fields: {}, lowConfidenceFields: [], notes: "" }; } };
  const res = await extractParserFields(db, llm as never, { planText: "", structuralLetterText: "E".repeat(30_000), utilityBillText: "short bill" }, DEFAULT_ORG_ID);
  assert.deepEqual(res.documentsPartlyRead, [{ document: "structural_letter", charsRead: 12_000, charsTotal: 30_000 }]);
  const whole = await extractParserFields(db, llm as never, { planText: "", structuralLetterText: "short letter" }, DEFAULT_ORG_ID);
  assert.equal(whole.documentsPartlyRead, undefined, "MUST-EXCLUDE: a letter read whole carries no flag");
});

await check("(2d) MUST-PASS: at the unattended door the cut is kept with the project and shown in its review item", async () => {
  const seenLetter: string[] = [];
  const llm = {
    async extractProjectFields(input: { planText?: string; structuralLetterText?: string }) {
      seenLetter.push(input.structuralLetterText ?? "");
      const f = (value: unknown) => ({ value, confidence: 0.95, evidence: { source: "plan_set", sheet: "PV-0", excerpt: String(value) } });
      return { provider: "claude", fields: { street: f("105 Test St"), city: f("Testville"), state: f("ZZ"), zip: f("00001") }, lowConfidenceFields: [], notes: "clean read" };
    },
  };
  // A long calculation package: 30 pages of about 1,000 characters each.
  const longLetter = Array.from({ length: 30 }, (_, p) => Array.from({ length: 10 }, (_, i) => `PAGE ${p + 1} LINE ${i + 1}: MEMBER CHECK AT GRID ${p}-${i} RATIO 0.${p + 10} OK. ROOF FRAMING 2X6 AT 24 IN O.C. PER FIELD MEASURE.`));
  const placed = await place([
    { filename: "plans.pdf", content: await pdf(planSetPages(8, "105 Test St")) },
    { filename: "structural calc package.pdf", content: await pdf(longLetter) },
  ], modelIntakeExtractor(db, llm as never));
  assert.equal(placed.outcome, "created");
  if (placed.outcome !== "created") return;
  const notes: string[] = snap(placed.projectId).parseReview?.doorNotes ?? [];
  const cut = notes.find((n) => /structural letter was only PARTLY READ/.test(n));
  assert.ok(cut, `no partly-read note on the saved project: ${JSON.stringify(notes)}`);
  assert.match(cut!, /the first 12,000 of \d\d,\d{3} characters \(\d\d%\)/, "it states how much was read, in numbers that survive the record's digit scrub");
  assert.ok(!/withheld/.test(cut!), "the count is not scrubbed as if it were an account number");
  assert.match(reviewItem(placed.projectId), /How the files were typed and read: .*PARTLY READ/, "and the review-queue item says it");
  assert.ok(getProjectDetail(db, placed.projectId).project.parserConfidenceSummary.includes("note(s) on how the files were typed and read"), "and the project's parser summary counts it");
});

// --- (3) the reader's word ---------------------------------------------------------------------------

await check("(3a) MUST-PASS: a set typed a letter by its name is re-typed and the job read again when the reader says it is a plan set, once", async () => {
  const r = reader((call) => (call === 1 ? { misfiledPlanSets: [{ slot: "structural_letter", document: 1 }] } : { misfiledPlanSets: [{ slot: "structural_letter", document: 1 }] }));
  const placed = await place([{ filename: "structural letter.pdf", content: await pdf(untoldSet("106 Test St")) }], r.extract);
  assert.equal(r.seen.length, 2, "read again exactly once, though the second answer repeats the claim");
  assert.ok(r.seen[0].structuralLetterText.includes("106 Test St") && !r.seen[0].planText, "first read: in the letter slot, on its name");
  assert.ok(r.seen[1].planText.includes("106 Test St") && r.seen[1].planText.includes("--- PAGE 6 ---") && !r.seen[1].structuralLetterText, "second read: the plan set, page-marked");
  assert.equal(typeOf(placed, "structural letter.pdf"), "plan_set");
  assert.equal(placed.outcome, "created");
  if (placed.outcome !== "created") return;
  assert.deepEqual(storedTypes(placed.projectId).map((d) => d.doc_type), ["plan_set"]);
  assert.match((snap(placed.projectId).parseReview?.doorNotes ?? []).join(" "), /first typed a structural letter\. The reader said its content is a plan set, so it was re-typed as the plan set and the job was read again/);
});

await check("(3b) MUST-EXCLUDE: a file a person put in a box is never re-typed on the reader's word; with a plan set already there the misfiled one becomes other", async () => {
  const boxed = reader(() => ({ misfiledPlanSets: [{ slot: "structural_letter", document: 1 }] }));
  const a = await place([
    { filename: "plans.pdf", content: await pdf(planSetPages(6, "107 Test St")), slot: "plan_set" },
    { filename: "letter.pdf", content: await pdf(untoldSet("107 Test St")), slot: "structural_letter" },
  ], boxed.extract, "client_portal");
  assert.equal(boxed.seen.length, 1, "no second read");
  assert.equal(typeOf(a, "letter.pdf"), "structural_letter", "the person's box stands");

  const second = reader((call) => (call === 1 ? { misfiledPlanSets: [{ slot: "structural_letter", document: 1 }] } : {}));
  const b = await place([
    { filename: "plans.pdf", content: await pdf(planSetPages(6, "108 Test St")) },
    { filename: "stamped letter.pdf", content: await pdf(untoldSet("108 Test St")) },
  ], second.extract);
  assert.equal(typeOf(b, "plans.pdf"), "plan_set");
  assert.equal(typeOf(b, "stamped letter.pdf"), "other", "the job keeps its plan set; the misfiled one is no longer read as a letter");
  assert.equal(second.seen.length, 2);
  assert.equal(second.seen[1].structuralLetterText, "", "left out of the second read");
});

await check("(3d) a drop re-typed on the reader's word, dropped again: the same files are recognised in the slot the job filed them under, before any read: no read is spent and nothing on the job changes (#483)", async () => {
  const content = await pdf(untoldSet("120 Test St"));
  const first = reader(() => ({ misfiledPlanSets: [{ slot: "structural_letter", document: 1 }] }));
  const a = await place([{ filename: "structural letter.pdf", content }], first.extract);
  assert.equal(a.outcome, "created");
  if (a.outcome !== "created") return;
  assert.deepEqual(storedTypes(a.projectId).map((d) => d.doc_type), ["plan_set"]);
  const again = reader(() => ({ misfiledPlanSets: [{ slot: "structural_letter", document: 1 }] }));
  const b = await place([{ filename: "structural letter.pdf", content }], again.extract);
  assert.equal(b.outcome, "attached");
  if (b.outcome !== "attached") return;
  assert.equal(b.projectId, a.projectId);
  assert.equal(b.sameFiles, true, "recognised as the same files though the door would type it a letter again");
  assert.equal(again.seen.length, 0, "no read is spent on the same files");
  assert.equal(typeOf(b, "structural letter.pdf"), "plan_set", "reported in the slot the job holds it under");
  assert.deepEqual(storedTypes(a.projectId).map((d) => d.doc_type), ["plan_set"], "no document filed again");
});

await check("(3e) \"is this the plan set?\" (#484) is asked AFTER the re-type: a job the reader gave a plan set is not asked, and carries no \"no plan set\" sentence", async () => {
  const r = reader(() => ({ misfiledPlanSets: [{ slot: "structural_letter", document: 1 }] }));
  const placed = await place([{ filename: "structural letter.pdf", content: await pdf(untoldSet("121 Test St")) }], r.extract);
  assert.equal(typeOf(placed, "structural letter.pdf"), "plan_set");
  assert.equal(placed.files.find((f) => f.name === "structural letter.pdf")?.planSetQuestion, undefined, "not asked");
  if (placed.outcome !== "created") return assert.fail("created");
  const review = snap(placed.projectId).parseReview ?? {};
  assert.ok(!(review.flags ?? []).some((f: string) => /No plan set was identified/.test(f)));
  assert.ok(!(review.doorNotes ?? []).includes(NO_PLAN_SET_NOTE));
});

await check("(3f) MUST-EXCLUDE: a file a person put in a box, sent again in ANOTHER box, is read: only a file nobody boxed matches the job in any slot (#483)", async () => {
  const plans = await pdf(planSetPages(6, "123 Test St"));
  const letter = await pdf(sealedCalc("123"));
  const first = reader();
  const a = await place([{ filename: "plans.pdf", content: plans, slot: "plan_set" }, { filename: "calc.pdf", content: letter, slot: "structural_letter" }], first.extract, "client_portal");
  assert.equal(a.outcome, "created");
  const again = reader();
  const b = await place([{ filename: "plans.pdf", content: plans, slot: "plan_set" }, { filename: "calc.pdf", content: letter, slot: "utility_bill" }], again.extract, "client_portal");
  assert.equal(b.outcome === "attached" ? b.sameFiles : undefined, undefined, "not the same files: the box changed");
  assert.equal(again.seen.length, 1, "read");
  const same = reader();
  const c = await place([{ filename: "plans.pdf", content: plans, slot: "plan_set" }, { filename: "calc.pdf", content: letter, slot: "structural_letter" }], same.extract, "client_portal");
  assert.equal(c.outcome === "attached" ? c.sameFiles : undefined, true, "the same boxes again are the same files");
  assert.equal(same.seen.length, 0);
});

await check("(3c) the reader's word is validated, never trusted", () => {
  assert.deepEqual(misfiledPlanSetsFromAnswer([{ slot: "STRUCTURAL_LETTER", document: 2 }, { slot: "utility_bill" }]), [{ slot: "structural_letter", document: 2 }, { slot: "utility_bill", document: 1 }]);
  assert.deepEqual(misfiledPlanSetsFromAnswer([{ slot: "plan_set", document: 1 }, { slot: "meter_photo", document: 1 }, { slot: "structural_letter", document: 0 }, { slot: "structural_letter", document: 1.5 }, "x", null]), []);
  assert.deepEqual(misfiledPlanSetsFromAnswer([{ slot: "utility_bill", document: 1 }, { slot: "utility_bill", document: 1 }]), [{ slot: "utility_bill", document: 1 }], "each once");
  assert.deepEqual(misfiledPlanSetsFromAnswer("structural_letter"), []);
});

// --- (4) no plan set, two plan sets --------------------------------------------------------------------

await check("(4a) MUST-PASS: a job with no plan set among its files says so on the project and in its review item", async () => {
  const r = reader();
  const bill = [["Your bill", "Account number 00-1111-22", "Billing period Oct 2026", "Amount due $12.34", "Service address", "Address: 109 Test St, Testville, ZZ 00001"], ["Meter number 000", "kWh used 512"]];
  const placed = await place([{ filename: "utility bill.pdf", content: await pdf(bill) }], r.extract);
  assert.equal(typeOf(placed, "utility bill.pdf"), "utility_bill");
  assert.equal(placed.outcome, "created");
  if (placed.outcome !== "created") return;
  assert.ok((snap(placed.projectId).parseReview?.doorNotes ?? []).includes(NO_PLAN_SET_NOTE));
  assert.ok(reviewItem(placed.projectId).includes("No plan set is among this job's files"));
  assert.ok(placed.missing.includes("The plan set (PDF)"));
});

await check("(4a2) a job with no plan set whose long PDF is asked about (#484) carries ONE \"no plan set\" sentence: the ask's read-source flag, not the door's note too", async () => {
  const r = reader();
  const placed = await place([{ filename: "structural letter.pdf", content: await pdf(untoldSet("122 Test St")) }], r.extract);
  assert.equal(typeOf(placed, "structural letter.pdf"), "structural_letter");
  assert.match(String(placed.files.find((f) => f.name === "structural letter.pdf")?.planSetQuestion ?? ""), /is this the plan set\?/);
  if (placed.outcome !== "created") return assert.fail("created");
  const review = snap(placed.projectId).parseReview ?? {};
  const said = [...(review.flags ?? []), ...(review.doorNotes ?? [])].filter((l: string) => /No plan set (was identified|is among)/.test(l));
  assert.equal(said.length, 1, said.join(" | "));
  assert.match(said[0], /No plan set was identified among this job's files/);
});

await check("(4b) of two plan sets the one with more plan sheets is read; the other is kept as other and NAMED, never silently dropped", async () => {
  const { files, notes } = await sortAttachments([
    { filename: "Plans_Stamped.pdf", content: await pdf(planSetPages(6, "110 Test St")) },
    { filename: "Plans.pdf", content: await pdf(planSetPages(14, "110 Test St")) },
  ]);
  assert.equal(files.find((f) => f.name === "Plans.pdf")?.docType, "plan_set");
  assert.equal(files.find((f) => f.name === "Plans_Stamped.pdf")?.docType, "other", "not a structural letter on its name");
  assert.equal(notes.length, 1);
  assert.match(notes[0], /A second plan set is among the files \("Plans_Stamped\.pdf"\)\. It was kept on the job but NOT read: the plan set that was read is "Plans\.pdf"/);
  const one = await sortAttachments([{ filename: "Plans.pdf", content: await pdf(planSetPages(6, "110 Test St")) }]);
  assert.deepEqual(one.notes, [], "MUST-EXCLUDE: one plan set leaves no note");
});

await check("(4c) the door's notes survive the record's validator and print in the notice and the summary; an empty list adds nothing", () => {
  const line = partlyReadLine({ document: "structural_letter", charsRead: 12_000, charsTotal: 30_000 });
  const rec = sanitizeParseReview({ door: "bulk_drop", doorNotes: [line, NO_PLAN_SET_NOTE, 'A second plan set is among the files ("bill 8814402937.pdf").'] })!;
  assert.equal(rec.doorNotes?.[0], line, "12,000 of 30,000 is kept as written");
  assert.ok(rec.doorNotes?.[2].includes("[number withheld]") && !JSON.stringify(rec).includes("8814402937"), "a long number in a file name is not kept (rule 2: it may be an account number)");
  assert.match(parseReviewNotice(rec), /^How the files were typed and read: /);
  assert.ok(parseReviewSummaryLines(rec).includes("3 note(s) on how the files were typed and read"));
  assert.equal(sanitizeParseReview({ door: "bulk_drop", doorNotes: [] }), null, "MUST-EXCLUDE: no notes, no record");
});

// --- (5) the reviewer's plan-set lookup -----------------------------------------------------------------

await check("(5) MUST-PASS: with no plan set on the project the lookup answers none, never the newest PDF; a set filed under another name is still found", async () => {
  const save = (projectId: string, docType: string, filename: string, buffer: Buffer) =>
    saveProjectDocument(db, projectId, { filename, docType, contentType: "application/pdf", buffer, source: "bulk_drop", uploadedBy: "tester" });
  const p1 = createProject(db, { owner: "Pat Example", street: "111 Test St", city: "Testville", state: "ZZ", zip: "00001", clientId: client.id }).project.id;
  save(p1, "structural_letter", "letter.pdf", await pdf(sealedCalc("ONLY")));
  save(p1, "other", "contract.pdf", await pdf([["Agreement"]]));
  assert.equal(findPlanSetPdf(db, p1), null, "a letter and a contract are not a plan set");
  assert.equal(planSetIdentity(db, p1), "none");
  const p2 = createProject(db, { owner: "Pat Example", street: "112 Test St", city: "Testville", state: "ZZ", zip: "00001", clientId: client.id }).project.id;
  save(p2, "full_plan_set", "set.pdf", await pdf(planSetPages(4, "112 Test St")));
  save(p2, "other", "newer.pdf", await pdf([["Agreement"]]));
  const found = findPlanSetPdf(db, p2);
  assert.ok(found && fs.readFileSync(found).length > 0 && planSetIdentity(db, p2) !== "none", "the alias-typed plan set is the plan set");
  assert.ok(!String(found).includes("newer"), "not the newer other PDF");
});

console.log(`\nintakeDocumentTyping: ${passed} passed, ${failures} failed`);
if (failures) process.exit(1);
process.exit(0);
