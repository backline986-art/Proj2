// AN IMAGE WITH A CAMERA FILE NAME IS NEVER CHECKED FOR BEING A BILL OR A METER PHOTO (#412).
// Owner ruling 2026-12-02: "Yes, look inside." Hard rule 2 unchanged (intakeLookPayload.test pins it).
//
// Through the real per-job pipeline (emailIntake.placeIntakeJob), the real look (intakeLook:
// image preparation, cap, verdict mapping) and the real bill reader (billVision), under a fake
// provider that answers by position (the files reach the look in the order they were dropped):
//
//   MUST PASS    - a bill photo named IMG_0001.jpg is typed utility bill and the account is filled;
//                - a meter photo named IMG_0002.jpg is typed meter photo and the meter is filled;
//                - a text-less scan of a sealed letter named scan.pdf is typed structural letter;
//                - "bill missing" is not said once the look has typed the bill.
//   MUST EXCLUDE - a roof photo, a panel-interior photo and a screenshot of a map stay "photo" and
//                  are NOT sent to the bill reader;
//                - a file already typed by its name or its box, and a PDF with text, never reach
//                  the look and are not re-typed;
//                - "could not look" is never "none of these": no model, a failed call, a file the
//                  answer skipped and a file past the cap are each NOT CHECKED, said on the project,
//                  and the missing-bill line says "could not be checked", not that the bill is missing;
//                - a damaged JPEG, a HEIC, a damaged WebP, a GIF and an over-size photo are NOT
//                  CHECKED without being decoded (the native decoder ends the process on such files);
//                - a bill nobody can open adds no "read" to the chain's result, on any pass;
//                - the look takes kinds only: any other text in its answer is dropped unread;
//                - one look never takes away the job's only plan set: a lone text-less PDF it
//                  reads as a bill or a letter stays the plan set, and the look's word is said;
//                - the same photos dropped again spend no look (#483);
//                - a site photo the look wrongly calls a bill writes no account or meter.
//   KILL CHECK   - turn the look off (placeIntakeJob without it) and the must-pass cases fail.
//
// Synthetic data only: drawn images, made-up numbers, example.test domains. No network, no model.
//   npx tsx backend/test/intakeContentLook.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "intake-look-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
// The chain is run by hand where a case needs it: a queued one would race the assertions.
process.env.AUTO_STAGE_STEPS = "0";
process.env.SEED_TEST_INSTALLER = "false";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.EMAIL_INTAKE_ADDRESS;

const { openDatabase, DEFAULT_ORG_ID } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { placeIntakeJob, intakeClientInOrg, billNotCheckedLabel, sortAttachments } = await import("../src/emailIntake");
const { modelIntakeLook, MAX_LOOK_FILES, isTextlessPdf, photoPixelSize, LOOK_MAX_IMAGE_BYTES } = await import("../src/intakeLook");
const { processStageStep } = await import("../src/autoStageSteps");
const { readAccountFieldsFromDocuments, fillAccountFieldsFromDocuments } = await import("../src/billVision");
const { intakeLookKindsFromResponse, StubLLMProvider } = await import("../src/llm");
const { getProjectDetail } = await import("../src/repository");
const { PARSE_REVIEW_FIELD } = await import("../src/parseReview");
const { PDFDocument, StandardFonts } = await import("pdf-lib");
const { createCanvas, loadImage } = await import("@napi-rs/canvas" as string);

let failures = 0; let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); passed++; console.log(`  ok   - ${name}`); } catch (e) { failures++; console.error(`  FAIL - ${name}\n         ${(e as Error).stack || (e as Error).message}`); }
};

const db = await openDatabase();
const made = createClient(db, { companyName: "Zzlook Solar Co", businessEmail: "office@zzlook.example.test" });
const client = intakeClientInOrg(db, made.id, DEFAULT_ORG_ID)!;
assert.ok(client, "fixture client");

const ACCOUNT = "00-1111-22-0044";
const METER = "70011223";

/** A phone-sized picture with some words drawn on it (what it "is" is the fake look's script). */
function photo(words: string, w = 2400, h = 1800, type: "image/jpeg" | "image/png" = "image/jpeg"): Buffer {
  const cv = createCanvas(w, h);
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#f4f1ea"; ctx.fillRect(0, 0, w, h);
  // Distinct pixels per photo even where the machine has no font (a Linux CI runner draws no text).
  const seed = [...words].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
  ctx.fillStyle = `#${(seed & 0xffffff).toString(16).padStart(6, "0")}`; ctx.fillRect(20 + (seed % Math.max(1, w / 4)), h / 4, w / 3, h / 4);
  ctx.fillStyle = "#222"; ctx.font = "64px sans-serif";
  ctx.fillText(words, 80, 200);
  return type === "image/png" ? cv.toBuffer("image/png") : cv.toBuffer("image/jpeg", 80);
}
/** A PDF of text pages. */
async function pdf(pages: string[][]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = doc.addPage([1224, 792]);
    lines.forEach((line, i) => page.drawText(line, { x: 30, y: 770 - i * 10, size: 8, font }));
  }
  return Buffer.from(await doc.save());
}
/** A scan: a PDF whose pages are pictures, with no text layer at all. */
async function scanPdf(words: string, pages = 1): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const png = await doc.embedPng(photo(words, 1200, 1600, "image/png"));
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]).drawImage(png, { x: 0, y: 0, width: 612, height: 792 });
  return Buffer.from(await doc.save());
}
const planSet = (street: string) => pdf([
  ["PV-0 COVER SHEET", "SOLAR PHOTOVOLTAIC SYSTEM", `Address: ${street}, Testville, ZZ 00001`, "SHEET INDEX", "PV-0 COVER SHEET", "PV-1 SITE PLAN", "E-1 ELECTRICAL DIAGRAM", "E-2 LABELS"],
  ["SITE PLAN", "SHEET NUMBER: PV-1"], ["ELECTRICAL LINE DIAGRAM", "SHEET NUMBER: E-1"], ["WARNING LABELS", "SHEET NUMBER: E-2"],
]);

type Kind = "utility_bill" | "meter_photo" | "structural_letter" | "none";
/** The provider under the REAL look: it answers the files in order from `script`, and records every
 *  image it was shown. `skip` leaves a file out of the answer; `fail` makes the call throw. */
function lookLlm(script: Kind[], opts: { skip?: number[]; fail?: boolean } = {}) {
  const shown: Array<Array<{ base64: string; mimeType: string }>> = [];
  return {
    shown,
    async typeIntakeDocuments(input: { images: Array<{ base64: string; mimeType: string }> }) {
      shown.push(input.images);
      if (opts.fail) throw new Error(`synthetic outage; a response would have said account ${ACCOUNT}`);
      return input.images.map((_, i) => ({ index: i + 1, shows: script[i] ?? "none" })).filter((k) => !(opts.skip ?? []).includes(k.index));
    },
  };
}
/** The provider under the REAL bill reader: what it was shown, and what it "reads". */
function billLlm(fields: Record<string, string> = { account: ACCOUNT, meter: METER }) {
  const shown: Array<Array<{ kind: string }>> = [];
  return {
    shown,
    async extractProjectFieldsFromImages(input: { images: Array<{ kind: string }> }) {
      shown.push(input.images.map((i) => ({ kind: i.kind })));
      return {
        provider: "claude", lowConfidenceFields: [], notes: "",
        fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { value: v, confidence: 0.97, evidence: { source: k === "meter" ? "meter_photo" : "utility_bill", sheet: "header", excerpt: "synthetic" } }])),
      };
    },
  };
}
const reader = async (t: { planText: string }) => {
  const street = /Address: ([^,]+), ([^,]+), ([A-Z]{2}) (\d{5})/.exec(t.planText);
  const f = (value: unknown) => ({ value, confidence: 0.95 });
  return { provider: "claude", lowConfidenceFields: [], notes: "", fields: street ? { street: f(street[1]), city: f(street[2]), state: f(street[3]), zip: f(street[4]) } : {} } as never;
};
type DropFile = { filename: string; content: Buffer; slot?: "plan_set" | "structural_letter" | "utility_bill" | "meter_photo" };
const place = (files: DropFile[], look: unknown, source = "bulk_drop") =>
  placeIntakeJob(db, { client, files, extract: reader as never, look: look as never, uploadedBy: "tester", source });
const typeOf = (placed: Awaited<ReturnType<typeof place>>, name: string) => placed.files.find((f) => f.name === name)?.docType;
const snap = (projectId: string) => getProjectDetail(db, projectId).project.parserSnapshot as Record<string, any>;
const doorNotes = (projectId: string): string[] => snap(projectId).parseReview?.doorNotes ?? [];
const reviewItem = (projectId: string) => String(db.get<{ notes: string }>("SELECT notes FROM human_review_items WHERE project_id = ? AND field_name = ?", [projectId, PARSE_REVIEW_FIELD])?.notes ?? "");
const account = (projectId: string) => db.get<{ account_number: string; meter_number: string }>("SELECT account_number, meter_number FROM projects WHERE id = ?", [projectId])!;

// --- (1) the look types what no name could ---------------------------------------------------------

let job1 = "";
const lookA = lookLlm(["utility_bill", "meter_photo", "none", "none", "none", "structural_letter"]);
await check("(1a) MUST-PASS: IMG_0001.jpg is typed utility bill, IMG_0002.jpg meter photo, the text-less scan.pdf structural letter; a roof, a panel interior and a map stay photos", async () => {
  const placed = await place([
    { filename: "plans.pdf", content: await planSet("201 Test St") },
    { filename: "IMG_0001.jpg", content: photo("a sharp photo of a bill") },
    { filename: "IMG_0002.jpg", content: photo("a meter face") },
    { filename: "IMG_0003.jpg", content: photo("a roof") },
    { filename: "IMG_0004.jpg", content: photo("inside an electrical panel") },
    { filename: "Screenshot 2026-12-01.png", content: photo("a map", 1600, 900, "image/png") },
    { filename: "scan.pdf", content: await scanPdf("a sealed letter, scanned") },
  ], modelIntakeLook(lookA as never));
  assert.equal(placed.outcome, "created");
  if (placed.outcome !== "created") return;
  job1 = placed.projectId;
  assert.equal(typeOf(placed, "plans.pdf"), "plan_set");
  assert.equal(typeOf(placed, "IMG_0001.jpg"), "utility_bill");
  assert.equal(typeOf(placed, "IMG_0002.jpg"), "meter_photo");
  assert.equal(typeOf(placed, "scan.pdf"), "structural_letter");
  for (const name of ["IMG_0003.jpg", "IMG_0004.jpg", "Screenshot 2026-12-01.png"]) assert.equal(typeOf(placed, name), "photo", `MUST-EXCLUDE: ${name} stays a photo`);
  assert.equal(lookA.shown.length, 1, "ONE look for the whole job");
  assert.equal(lookA.shown[0].length, 6, "the six files no name types, and not the plan set (a PDF with text)");
  assert.ok(!placed.missing.some((m) => /utility bill/i.test(m)), `"bill missing" is not said once the look typed the bill: ${JSON.stringify(placed.missing)}`);
  const stored = db.query<{ doc_type: string; original_filename: string }>("SELECT doc_type, original_filename FROM project_documents WHERE project_id = ?", [job1]);
  assert.equal(stored.find((d) => d.original_filename === "IMG_0001.jpg")?.doc_type, "utility_bill", "saved on the project as the bill");
  assert.equal(stored.find((d) => d.original_filename === "IMG_0002.jpg")?.doc_type, "meter_photo");
  assert.equal(stored.find((d) => d.original_filename === "scan.pdf")?.doc_type, "structural_letter");
  assert.deepEqual(doorNotes(job1), [], "everything was looked at: nothing to say");
});

await check("(1b) a photo goes as it came (its own bytes and media type, never decoded on the server); a scan's first page goes as one small JPEG", async () => {
  const shown = lookA.shown[0];
  for (const img of shown.slice(0, 4)) {
    assert.equal(img.mimeType, "image/jpeg");
    assert.deepEqual(photoPixelSize("jpeg", Buffer.from(img.base64, "base64")), { width: 2400, height: 1800 }, "the phone's photo, as it came");
  }
  assert.equal(shown[4].mimeType, "image/png", "a PNG screenshot goes as a PNG");
  assert.deepEqual(photoPixelSize("png", Buffer.from(shown[4].base64, "base64")), { width: 1600, height: 900 });
  assert.equal(shown[5].mimeType, "image/jpeg", "the text-less PDF's first page, drawn");
  const page = await loadImage(Buffer.from(shown[5].base64, "base64")); // the test's own render, not a stranger's file
  assert.ok(Math.max(page.width, page.height) <= 1024, `long edge ${Math.max(page.width, page.height)}`);
});

await check("(1e) MUST-EXCLUDE: a damaged JPEG, a HEIC, a damaged WebP, a GIF and an over-size photo are NOT CHECKED, each with its reason, WITHOUT being decoded (the native decoder ends the process on such files); the good photo beside them is still looked at", async () => {
  const look = lookLlm(["utility_bill"]);
  const damagedJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(4000, 7)]);
  const fakeHeic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.from([0, 0, 0, 0]), Buffer.from("mif1heic"), Buffer.alloc(4000, 7)]);
  const damagedWebp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBPVP8 "), Buffer.alloc(4000, 7)]);
  const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(4000, 7)]);
  const huge = Buffer.concat([photo("a photo padded past the limit", 800, 600), Buffer.alloc(LOOK_MAX_IMAGE_BYTES, 0)]);
  const sorted = await sortAttachments([
    { filename: "plans.pdf", content: await planSet("213 Test St") },
    { filename: "IMG_0090.jpg", content: damagedJpeg },
    { filename: "IMG_0091.heic", content: fakeHeic },
    { filename: "IMG_0092.webp", content: damagedWebp },
    { filename: "IMG_0093.gif", content: gif },
    { filename: "IMG_0094.jpg", content: huge },
    { filename: "IMG_0095.jpg", content: photo("the good photo: a bill") },
  ], modelIntakeLook(look as never));
  const looked = (name: string) => sorted.files.find((f) => f.name === name)?.looked;
  assert.deepEqual(looked("IMG_0090.jpg"), { checked: false, why: "the photo's header could not be read (a damaged or mislabelled file)" });
  assert.deepEqual(looked("IMG_0091.heic"), { checked: false, why: "a HEIC photo, a format the look does not take" });
  assert.deepEqual(looked("IMG_0092.webp"), { checked: false, why: "the photo's header could not be read (a damaged or mislabelled file)" });
  assert.deepEqual(looked("IMG_0093.gif"), { checked: false, why: "a GIF photo, a format the look does not take" });
  assert.deepEqual(looked("IMG_0094.jpg"), { checked: false, why: "over 5 MB, more than the look takes" });
  assert.equal(look.shown.length, 1);
  assert.equal(look.shown[0].length, 1, "only the good photo was sent");
  assert.equal(sorted.files.find((f) => f.name === "IMG_0095.jpg")?.docType, "utility_bill");
  for (const name of ["IMG_0090.jpg", "IMG_0091.heic", "IMG_0092.webp", "IMG_0093.gif", "IMG_0094.jpg"]) assert.equal(sorted.files.find((f) => f.name === name)?.docType, "photo", `${name} stays a photo`);
  assert.match(sorted.notes.join(" "), /NOT CHECKED for being a bill, a meter photo or a letter \(a HEIC photo, a format the look does not take\): "IMG_0091\.heic"/);
  // The header reader itself, on files it must read (MUST-PASS) — made by the test, never decoded here.
  const cv = createCanvas(640, 480); cv.getContext("2d").fillRect(0, 0, 10, 10);
  assert.deepEqual(photoPixelSize("webp", cv.toBuffer("image/webp")), { width: 640, height: 480 });
  assert.deepEqual(photoPixelSize("png", cv.toBuffer("image/png")), { width: 640, height: 480 });
  assert.deepEqual(photoPixelSize("jpeg", cv.toBuffer("image/jpeg", 80)), { width: 640, height: 480 });
});

await check("(1c) MUST-PASS: the bill reader then fills the account and the meter from those two files, and is shown nothing else", async () => {
  const bill = billLlm();
  const read = await readAccountFieldsFromDocuments(db, bill as never, job1);
  assert.deepEqual(read, { ran: true, written: ["accountNumber", "meterNumber"], documents: read.documents, notRead: "" });
  assert.deepEqual([...read.documents].sort(), ["meter_photo", "utility_bill"]);
  assert.deepEqual(account(job1), { account_number: ACCOUNT, meter_number: METER }, "the account and meter are on the project");
  assert.equal(bill.shown.length, 1);
  assert.deepEqual(bill.shown[0].map((i) => i.kind).sort(), ["meter_photo", "utility_bill"], "MUST-EXCLUDE: the roof, the panel interior and the map were not sent to the bill reader");
});

await check("(1d) every read that ran is reported, including \"read, nothing found\"; a bill on file that cannot be opened is said, not skipped in silence", async () => {
  const placed = await place([
    { filename: "plans.pdf", content: await planSet("202 Test St") },
    { filename: "IMG_0010.jpg", content: photo("a bill, too blurred to read") },
  ], modelIntakeLook(lookLlm(["utility_bill"]) as never));
  assert.equal(placed.outcome, "created");
  if (placed.outcome !== "created") return;
  const nothing = await readAccountFieldsFromDocuments(db, billLlm({}) as never, placed.projectId);
  assert.deepEqual(nothing, { ran: true, written: [], documents: ["utility_bill"], notRead: "" }, "it ran, and wrote nothing");
  assert.deepEqual(await fillAccountFieldsFromDocuments(db, billLlm() as never, placed.projectId), [], "the same documents are not read twice");

  const scanned = await place([
    { filename: "plans.pdf", content: await planSet("203 Test St") },
    { filename: "scan-0002.pdf", content: await scanPdf("a scanned bill") },
  ], modelIntakeLook(lookLlm(["utility_bill"]) as never));
  assert.equal(typeOf(scanned, "scan-0002.pdf"), "utility_bill", "a text-less PDF the look calls a bill is typed a bill");
  if (scanned.outcome !== "created") return assert.fail("not created");
  const bill = billLlm();
  const notRead = await readAccountFieldsFromDocuments(db, bill as never, scanned.projectId);
  assert.equal(notRead.ran, false);
  assert.match(notRead.notRead, /is a PDF or a file the photo reader cannot open/, "said: the reader takes photos, and this bill is a scanned PDF");
  assert.equal(bill.shown.length, 0);

  // MUST-EXCLUDE, through the chain itself, twice: a bill nobody can open is not a read, so it adds
  // nothing to the chain's result (each save runs the chain; a line here would repeat on every pass).
  process.env.AUTO_STAGE_STEPS = "1";
  try {
    for (const pass of [1, 2]) {
      const outcome = await processStageStep(db, scanned.projectId);
      assert.ok(!outcome.ran.some((r) => r.startsWith("read_bill")), `pass ${pass}: ${JSON.stringify(outcome.ran)}`);
    }
  } finally { process.env.AUTO_STAGE_STEPS = "0"; }
});

// --- (2) what never reaches the look --------------------------------------------------------------------

await check("(2) MUST-EXCLUDE: a file typed by its name or its box, and a PDF with text, never reach the look and are not re-typed", async () => {
  const look = lookLlm(["meter_photo", "meter_photo", "meter_photo", "meter_photo"]);
  const placed = await place([
    { filename: "plans.pdf", content: await planSet("204 Test St") },
    { filename: "utility bill.jpg", content: photo("named a bill") },
    { filename: "meter.jpg", content: photo("named a meter") },
    { filename: "site survey notes.pdf", content: await pdf([["Site survey notes", "Roof in good condition, composition shingle, one layer, no visible sagging", "Main panel on the north wall, 200 A bus, 200 A main breaker, room for a backfed breaker", "Attic access in the hall closet; rafters 2x6 at 24 inches on center", "Meter on the north wall beside the panel; clear working space in front"]]) },
  ], modelIntakeLook(look as never));
  assert.equal(look.shown.length, 0, "nothing was unnamed: no look, no model call");
  assert.equal(typeOf(placed, "utility bill.jpg"), "utility_bill");
  assert.equal(typeOf(placed, "meter.jpg"), "meter_photo");
  assert.equal(typeOf(placed, "site survey notes.pdf"), "other", "a PDF with a text layer is not looked at");

  const boxed = lookLlm(["utility_bill"]);
  const portal = await place([
    { filename: "plans.pdf", content: await planSet("205 Test St"), slot: "plan_set" },
    { filename: "IMG_0020.jpg", content: photo("put in the meter box by the client"), slot: "meter_photo" },
  ], modelIntakeLook(boxed as never), "client_portal");
  assert.equal(boxed.shown.length, 0, "a boxed file is never looked at");
  assert.equal(typeOf(portal, "IMG_0020.jpg"), "meter_photo", "the person's box stands");
  assert.equal(isTextlessPdf("pdf", "Digitally signed 2026-12-01"), true);
  assert.equal(isTextlessPdf("pdf", "x".repeat(400)), false);
  assert.equal(isTextlessPdf("jpeg", ""), false);
});

// --- (3) "could not look" is never "none of these" ------------------------------------------------------

await check("(3a) no model configured: the photos are NOT CHECKED, the project says so, and the missing line does not say the bill is missing", async () => {
  const placed = await place([
    { filename: "plans.pdf", content: await planSet("206 Test St") },
    { filename: "IMG_0030.jpg", content: photo("a bill nobody could look at") },
    { filename: "IMG_0031.jpg", content: photo("a meter nobody could look at") },
  ], modelIntakeLook(new StubLLMProvider() as never));
  assert.equal(placed.outcome, "created");
  if (placed.outcome !== "created") return;
  assert.equal(typeOf(placed, "IMG_0030.jpg"), "photo", "never guessed");
  assert.ok(placed.files.filter((f) => f.docType === "photo").every((f) => f.looked && !f.looked.checked), "each is marked not checked, with its reason");
  assert.deepEqual(placed.missing.filter((m) => /bill/i.test(m)), [billNotCheckedLabel(2)]);
  assert.ok(!placed.missing.includes("The customer's utility bill (PDF or photo)"), "an unread photo is never worded as a missing bill");
  const notes = doorNotes(placed.projectId).join(" ");
  assert.match(notes, /NOT CHECKED for being a bill, a meter photo or a letter \(no model is configured, so nothing looked inside\): "IMG_0030\.jpg", "IMG_0031\.jpg"/);
  assert.match(reviewItem(placed.projectId), /NOT CHECKED for being a bill/, "and the review-queue item says it");
});

await check("(3b) a failed look, a file the answer skipped and a file past the cap are each NOT CHECKED; the job is still created", async () => {
  const failed = await place([
    { filename: "plans.pdf", content: await planSet("207 Test St") },
    { filename: "IMG_0040.jpg", content: photo("a bill; the model call fails") },
  ], modelIntakeLook(lookLlm([], { fail: true }) as never));
  assert.equal(failed.outcome, "created", "a look that fails never fails the intake");
  assert.equal(typeOf(failed, "IMG_0040.jpg"), "photo");
  assert.deepEqual(failed.outcome === "created" ? failed.missing.filter((m) => /bill/i.test(m)) : [], [billNotCheckedLabel(1)]);

  const skipped = await place([
    { filename: "plans.pdf", content: await planSet("208 Test St") },
    { filename: "IMG_0050.jpg", content: photo("a bill") },
    { filename: "IMG_0051.jpg", content: photo("the answer leaves this one out") },
  ], modelIntakeLook(lookLlm(["utility_bill", "utility_bill"], { skip: [2] }) as never));
  assert.equal(typeOf(skipped, "IMG_0050.jpg"), "utility_bill");
  assert.equal(typeOf(skipped, "IMG_0051.jpg"), "photo");
  const second = skipped.files.find((f) => f.name === "IMG_0051.jpg")?.looked;
  assert.deepEqual(second, { checked: false, why: "the look gave no answer for this file" });

  const many = Array.from({ length: MAX_LOOK_FILES + 2 }, (_, i) => ({ filename: `IMG_01${String(i).padStart(2, "0")}.jpg`, content: photo(`site photo ${i}`, 800, 600) }));
  const capLook = lookLlm([]);
  const capped = await place([{ filename: "plans.pdf", content: await planSet("209 Test St") }, ...many], modelIntakeLook(capLook as never));
  assert.equal(capLook.shown[0].length, MAX_LOOK_FILES, "one call, capped");
  const unchecked = capped.files.filter((f) => f.looked && !f.looked.checked);
  assert.equal(unchecked.length, 2, "the two past the cap are not checked");
  assert.match(String((unchecked[0].looked as { why: string }).why), /more than 12 unnamed files/);
  assert.equal(capped.files.filter((f) => f.looked?.checked && f.looked.shows === "none").length, MAX_LOOK_FILES, "the twelve looked at were answered: none of these");
});

await check("(3c) a photo of a letter stays a photo and is said (a letter must be a PDF); a text-less PDF the look calls none is still the plan set when it is the only PDF", async () => {
  const placed = await place([
    { filename: "plans.pdf", content: await planSet("210 Test St") },
    { filename: "IMG_0060.jpg", content: photo("a photo of a sealed letter") },
  ], modelIntakeLook(lookLlm(["structural_letter"]) as never));
  assert.equal(typeOf(placed, "IMG_0060.jpg"), "photo");
  if (placed.outcome === "created") assert.match(doorNotes(placed.projectId).join(" "), /"IMG_0060\.jpg" looks like an engineer's letter, but a letter must be a PDF: it was kept as a photo/);
  const lone = lookLlm(["none"]);
  const scan = await place([{ filename: "scan-0003.pdf", content: await scanPdf("a scanned plan set", 3) }], modelIntakeLook(lone as never));
  assert.equal(lone.shown.length, 1);
  assert.equal(typeOf(scan, "scan-0003.pdf"), "plan_set", "the door's rule for a lone scan is unchanged");
});

await check("(3d) MUST-EXCLUDE: one look never takes away the job's only plan set — a lone text-less PDF the look reads as a bill or a letter stays the plan set, and the look's word is said", async () => {
  for (const [shows, said] of [["utility_bill", "a utility bill"], ["structural_letter", "an engineer's letter"]] as const) {
    // The door's own sorting (a scan has no text to read an address from, so the job itself is held
    // unsorted for a person either way: the typing and its note are what this pins).
    const look = lookLlm([shows, "meter_photo"]);
    const sorted = await sortAttachments([
      { filename: "scan-0004.pdf", content: await scanPdf("a scanned plan set whose cover reads like a letter", 3) },
      { filename: "IMG_0070.jpg", content: photo("a meter face") },
    ], modelIntakeLook(look as never));
    const typed = (name: string) => sorted.files.find((f) => f.name === name)?.docType;
    assert.equal(look.shown.length, 1, "it was looked at");
    assert.equal(typed("scan-0004.pdf"), "plan_set", `the only plan-set candidate stays the plan set when the look says ${shows}`);
    assert.equal(typed("IMG_0070.jpg"), "meter_photo", "the look's other answers still stand");
    assert.match(sorted.notes.join(" "), new RegExp(`"scan-0004\\.pdf" has no text layer and its first page looks like ${said}, but it is the only file that can be this job's plan set, so it was kept as the plan set`));
  }
  // MUST-PASS beside it: with a plan set on the job, the same scan IS typed what the look said.
  const look = lookLlm(["utility_bill"]);
  const sorted = await sortAttachments([
    { filename: "plans.pdf", content: await planSet("212 Test St") },
    { filename: "scan-0004.pdf", content: await scanPdf("a scanned bill", 1) },
  ], modelIntakeLook(look as never));
  assert.equal(sorted.files.find((f) => f.name === "scan-0004.pdf")?.docType, "utility_bill");
  assert.equal(sorted.files.find((f) => f.name === "plans.pdf")?.docType, "plan_set");
  assert.deepEqual(sorted.notes, []);
});

// --- (4) kinds only -----------------------------------------------------------------------------------------

await check("(4) the look's answer is cut down to the four kinds: anything else in it is dropped unread", () => {
  const raw = `Here you go. {"kinds":[{"index":1,"shows":"utility_bill","account":"${ACCOUNT}","note":"meter ${METER}"},{"index":2,"shows":"plan_set"},{"index":3,"shows":"meter_photo"},{"index":3,"shows":"none"},{"index":9,"shows":"none"},{"index":"x","shows":"none"}],"notes":"The bill shows account ${ACCOUNT}."}`;
  const kinds = intakeLookKindsFromResponse(raw, 4);
  assert.deepEqual(kinds, [{ index: 1, shows: "utility_bill" }, { index: 3, shows: "meter_photo" }]);
  assert.ok(!JSON.stringify(kinds).includes("1111") && !JSON.stringify(kinds).includes(METER), "no value survives the parse");
  assert.deepEqual(intakeLookKindsFromResponse("I cannot help with that.", 2), []);
  assert.deepEqual(intakeLookKindsFromResponse('{"kinds":"utility_bill"}', 2), []);
});

// --- (6) the same files again; a wrong "bill" ------------------------------------------------------------

await check("(6a) MUST-EXCLUDE: the same photos dropped again are recognised before the look (#483): no look is spent and nothing is filed again", async () => {
  const files = [
    { filename: "plans.pdf", content: await planSet("230 Test St") },
    { filename: "IMG_0230.jpg", content: photo("a bill, dropped twice") },
    { filename: "IMG_0231.jpg", content: photo("a roof, dropped twice") },
  ];
  const first = lookLlm(["utility_bill", "none"]);
  const a = await place(files, modelIntakeLook(first as never));
  assert.equal(a.outcome, "created");
  if (a.outcome !== "created") return;
  assert.equal(first.shown.length, 1);
  assert.equal(typeOf(a, "IMG_0230.jpg"), "utility_bill");
  const docs = () => db.query<{ n: number }>("SELECT COUNT(*) AS n FROM project_documents WHERE project_id = ?", [a.projectId])[0].n;
  const before = docs();
  const again = lookLlm(["utility_bill", "none"]);
  const b = await place(files, modelIntakeLook(again as never));
  assert.equal(b.outcome, "attached");
  if (b.outcome !== "attached") return;
  assert.equal(b.projectId, a.projectId);
  assert.equal(b.sameFiles, true);
  assert.equal(again.shown.length, 0, "the look was not asked about files already on the job");
  assert.equal(typeOf(b, "IMG_0230.jpg"), "utility_bill", "reported in the slot the job holds it under");
  assert.equal(typeOf(b, "IMG_0231.jpg"), "photo");
  assert.equal(docs(), before, "nothing filed again");
});

await check("(6b) MUST-EXCLUDE: a site photo the look wrongly calls a bill writes no account or meter: the bill reader's own answer decides what is written, not the look's label", async () => {
  const placed = await place([
    { filename: "plans.pdf", content: await planSet("231 Test St") },
    { filename: "IMG_0240.jpg", content: photo("a roof the look calls a bill") },
  ], modelIntakeLook(lookLlm(["utility_bill"]) as never));
  assert.equal(typeOf(placed, "IMG_0240.jpg"), "utility_bill", "the look's wrong word types the file");
  if (placed.outcome !== "created") return assert.fail("created");
  // What a model reading a roof as a bill finds: no account, no meter.
  const nothingOnARoof = billLlm({});
  const read = await readAccountFieldsFromDocuments(db, nothingOnARoof as never, placed.projectId);
  assert.equal(nothingOnARoof.shown.length, 1, "the bill reader was shown it");
  assert.deepEqual(read.written, [], "and wrote nothing");
  assert.deepEqual(account(placed.projectId), { account_number: "", meter_number: "" });
  // A reader that does return numbers but flags them as doubtful writes none either.
  const second = await place([
    { filename: "plans.pdf", content: await planSet("232 Test St") },
    { filename: "IMG_0241.jpg", content: photo("another roof the look calls a bill") },
  ], modelIntakeLook(lookLlm(["utility_bill"]) as never));
  if (second.outcome !== "created") return assert.fail("created");
  const doubtful = {
    async extractProjectFieldsFromImages() {
      return { provider: "claude", notes: "", lowConfidenceFields: ["account", "meter"],
        fields: { account: { value: ACCOUNT, confidence: 0.2 }, meter: { value: METER, confidence: 0.2 } } };
    },
  };
  assert.deepEqual((await readAccountFieldsFromDocuments(db, doubtful as never, second.projectId)).written, []);
  assert.deepEqual(account(second.projectId), { account_number: "", meter_number: "" });
});

// --- (5) kill check: the look off ---------------------------------------------------------------------------

await check("(5) KILL CHECK: with the look turned off the same drop leaves both photos as photos, says the bill could not be checked, and fills nothing", async () => {
  const placed = await placeIntakeJob(db, {
    client, uploadedBy: "tester", source: "bulk_drop", extract: reader as never,
    // No look at all: what the door did before #412, minus the false "bill missing".
    look: (async (files: unknown[]) => files.map(() => ({ checked: false, why: "the look is turned off" }))) as never,
    files: [
      { filename: "plans.pdf", content: await planSet("211 Test St") },
      { filename: "IMG_0001.jpg", content: photo("a sharp photo of a bill") },
      { filename: "IMG_0002.jpg", content: photo("a meter face") },
    ],
  });
  assert.equal(placed.outcome, "created");
  if (placed.outcome !== "created") return;
  assert.equal(typeOf(placed, "IMG_0001.jpg"), "photo");
  assert.equal(typeOf(placed, "IMG_0002.jpg"), "photo");
  const bill = billLlm();
  assert.deepEqual(await fillAccountFieldsFromDocuments(db, bill as never, placed.projectId), [], "nothing typed, so nothing read");
  assert.equal(bill.shown.length, 0);
  assert.deepEqual(account(placed.projectId), { account_number: "", meter_number: "" });
});

console.log(`\nintakeContentLook: ${passed} passed, ${failures} failed`);
if (failures) process.exit(1);
process.exit(0);
