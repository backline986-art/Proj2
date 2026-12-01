// "THE VISION PASS LOOKED AT THE COVER FOR A DIRECTORY THAT IS ON THE PLACARD SHEET"
//
// #347 (parent #315, finding 6): a label finding's vision check is sent to the top-ranked pages
// from pageImages.selectTopPagesForTopic. Only `sld` had a sheet-NAME rule, so for `labels` the
// cover — whose general notes mention labels and whose sheet index names every sheet — outranked
// the sheet whose title block reads PLACARD, and vision stored present:false for a 705.10
// directory it was never shown. A sheet NAMED for its labels now ranks first, on the same
// whole-run rule as the sld title: an index entry or "SEE PLACARD SHEET" earns nothing.
//
// Two layouts: an E-numbered set with a PLACARD sheet and a "NN: NAME" index, and a PV-numbered
// set with a WARNING LABELS sheet and a "NAME PV-N" index. Every fixture is synthetic.
// Run: npx tsx backend/test/labelSheetVisionTarget.test.ts
import "./_isolate"; // FIRST: temp cwd, nothing lands in the repo's backend/data
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import type { ProjectRecord } from "../../shared/src/types";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "label-sheet-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTO_STAGE_STEPS = "0";
for (const k of ["CLIENT_NOTIFICATIONS", "BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH"]) process.env[k] = "off";
delete process.env.ANTHROPIC_API_KEY;

const { evidenceForTopic } = await import("../src/projectEvidence");
const { selectTopPagesForTopic } = await import("../src/pageImages");
const { extractPdfPages } = await import("../src/batchImport");

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const mk = (planSetExtractedText: string): ProjectRecord => ({
  id: "label-sheet", clientId: "c", homeownerName: "Label Probe", projectAddress: "1 Sheet St",
  city: "Testport", state: "OR", zip: "97000", ahj: "City of Testport", utility: "Test Power",
  systemSizeDcKw: 9, systemSizeAcKw: 7.6, interconnectionMethod: "Load Side Breaker", status: "pending",
  parserSnapshot: { planSetExtractedText },
} as unknown as ProjectRecord);

// The excerpt + hint the reviewer would attach to a labels finding, exactly as verifyOne reads them.
const evidenceOf = (set: string[]): { hint: string; excerpt: string } => {
  const hit = evidenceForTopic(mk(set.join("\n")), "labels").hits[0];
  return { hint: hit?.pageHint || "", excerpt: (hit?.excerpt || "").slice(0, 160) };
};
const rank = (set: string[], ev = { hint: "", excerpt: "" }) => selectTopPagesForTopic(set, "labels", ev.hint, ev.excerpt, 3);

// --- Layout A: E-numbered, "NN: NAME" sheet index, PLACARD sheet -------------------------------
const TB_A = "ACME SOLAR  PHONE: 1-800-555-0100  ACMESOLAR.COM  Initial Design  00 1/1/26";
const COVER_A = `${TB_A}  COVER  SHEET INDEX  E 0.0: COVER  E 1.1: 3-LINE DIAGRAM  E 1.2: NOTES  E 1.3: PLACARD  `
  + "GENERAL NOTES: 1. ALL WARNING LABELS, PLACARDS AND THE 705.10 DIRECTORY SHALL BE PROVIDED PER NEC 690 AND 705. "
  + "2. LABELS SHALL BE REFLECTIVE, WEATHER RESISTANT AND PERMANENTLY AFFIXED. 3. SEE PLACARD SHEET FOR LABEL LOCATIONS.";
const DIAGRAM_A = `${TB_A}  3-LINE DIAGRAM  PV MODULE RATING @ STC  (E) MAIN SERVICE PANEL 200A  20A OCPD`;
const NOTES_A = `${TB_A}  NOTES  ELECTRICAL NOTES: 1. CONDUCTORS COPPER  2. RAPID SHUTDOWN PER 690.12`;
const PLACARD_A = `${TB_A}  PLACARD  CAUTION: MULTIPLE SOURCES OF POWER  POWER TO THIS BUILDING IS ALSO SUPPLIED FROM  `
  + "(E) UTILITY METER  (N) PV AC DISCONNECT  (N) INVERTER";
const SET_A = [COVER_A, DIAGRAM_A, NOTES_A, PLACARD_A];

// --- Layout B: PV-numbered, "NAME PV-N" sheet index, WARNING LABELS sheet ----------------------
const TB_B = "EXAMPLE DRAFTING CO  LIC 000000  REV A  DRAWN BY: XX  SCALE: NTS";
const COVER_B = `${TB_B}  TITLE SHEET  SHEET INDEX  TITLE SHEET PV-1  SITE PLAN PV-2  ELECTRICAL PV-3  WARNING LABELS PV-4  `
  + "SCOPE OF WORK: INSTALL ROOF MOUNTED PV SYSTEM. PROVIDE ALL REQUIRED LABELS AND PLACARDS, INCLUDING A PERMANENT "
  + "DIRECTORY PER 705.10 AT THE SERVICE EQUIPMENT.";
const SITE_B = `${TB_B}  SITE PLAN  PROPERTY LINE  DRIVEWAY  (E) MAIN SERVICE PANEL  ARRAY 1`;
const ELEC_B = `${TB_B}  ELECTRICAL  SINGLE LINE  (E) 200A MSP  (N) 40A PV BREAKER  RAPID SHUTDOWN`;
const LABELS_B = `${TB_B}  WARNING LABELS  WARNING: DUAL POWER SOURCE  SECOND SOURCE IS PHOTOVOLTAIC SYSTEM  `
  + "PHOTOVOLTAIC SYSTEM AC DISCONNECT  RATED AC OUTPUT CURRENT";
const SET_B = [COVER_B, SITE_B, ELEC_B, LABELS_B];

console.log("\n1. THE LABEL SHEET IS THE CROP");
for (const [name, set, labelPage] of [["A (E-numbered PLACARD)", SET_A, 4], ["B (PV-numbered WARNING LABELS)", SET_B, 4]] as const) {
  await check(`MUST PASS: layout ${name}: with no excerpt, the sheet named for its labels ranks first`, () => {
    assert.equal(rank([...set])[0], labelPage, `ranking ${rank([...set])}`);
  });
  await check(`MUST PASS: layout ${name}: with the reviewer's own evidence excerpt, the label sheet ranks first`, () => {
    const ev = evidenceOf([...set]);
    assert.ok(ev.excerpt, "fixture must give the labels topic an excerpt");
    assert.equal(rank([...set], ev)[0], labelPage, `ranking ${rank([...set], ev)} excerpt ${ev.excerpt}`);
  });
  await check(`MUST PASS: layout ${name}: the cover / sheet-index page is not first`, () => {
    assert.notEqual(rank([...set], evidenceOf([...set]))[0], 1);
  });
}
await check("MUST PASS: other label-sheet names count too (LABEL LOCATIONS, DIRECTORY, SIGNAGE, PLACARDS)", () => {
  for (const title of ["LABEL LOCATIONS", "DIRECTORY", "SIGNAGE", "PLACARDS", "LABELS", "PV LABELS & PLACARDS"]) {
    const sheet = `${TB_A}  ${title}  CAUTION: MULTIPLE SOURCES OF POWER`;
    assert.equal(rank([COVER_A, DIAGRAM_A, sheet])[0], 3, `${title}: ranking ${rank([COVER_A, DIAGRAM_A, sheet])}`);
  }
});

console.log("\n2. ONLY THE SHEET'S OWN NAME COUNTS");
await check("MUST EXCLUDE: a cover that lists the label sheet in its index and says SEE PLACARD SHEET gets no title boost", () => {
  // Index entries and cross-references set apart as their own runs — the shapes a looser rule
  // would mistake for a title block. If the cover earned the label title, it would rank first here.
  const cover = `${TB_A}  SHEET INDEX  E 1.3: PLACARD  PLACARD E 1.3  WARNING LABELS PV-4  SEE PLACARD SHEET  `
    + "LABELS PER NEC 690 AND 705.10 DIRECTORY";
  const elec = `${TB_A}  ELECTRICAL  (N) PV BREAKER  PLACARD AT METER  DIRECTORY PER 705.10 AT MSP`;
  const ev = { hint: "", excerpt: "PLACARD AT METER DIRECTORY PER 705.10 AT MSP" };
  assert.equal(rank([cover, elec], ev)[0], 2, `ranking ${rank([cover, elec], ev)}`);
  assert.equal(rank([COVER_A, elec], ev)[0], 2, `ranking ${rank([COVER_A, elec], ev)}`);
});
await check("MUST EXCLUDE: an index entry in 'NAME PV-N' form is not a sheet named that", () => {
  const ranking = rank([COVER_B, SITE_B, ELEC_B]);
  assert.notEqual(ranking[0], 1, `cover ranked first: ${ranking}`);
});
await check("MUST EXCLUDE: a NOTES sheet is not penalised for the labels topic (no label sheet in the set)", () => {
  const labelNotes = `${TB_A}  NOTES  LABEL NOTES: PLACARD AT METER, DIRECTORY PER 705.10, WARNING LABEL AT DISCONNECT`;
  assert.equal(rank([DIAGRAM_A, labelNotes])[0], 2, `ranking ${rank([DIAGRAM_A, labelNotes])}`);
});

// A sheet index laid out as a TABLE (SHEET | DESCRIPTION | REV, cells 2+ spaces apart): each
// entry's name is its own run, so a whole-run test alone took the cover for a label sheet (#365 review).
const tableCover = (tb: string, rows: string[][], notes: string) =>
  `${tb}  COVER  SHEET INDEX  SHEET  DESCRIPTION  REV  ${rows.map((r) => r.join("  ")).join("  ")}  ${notes}`;
const COVER_A_TABLE = tableCover(TB_A, [["E 0.0", "COVER", "0"], ["E 1.1", "3-LINE DIAGRAM", "0"], ["E 1.2", "NOTES", "0"], ["E 1.3", "PLACARD", "0"]],
  "GENERAL NOTES: 1. ALL WARNING LABELS, PLACARDS AND THE 705.10 DIRECTORY SHALL BE PROVIDED PER NEC 690 AND 705.");
const COVER_B_TABLE = tableCover(TB_B, [["PV-1", "TITLE SHEET", "A"], ["PV-2", "SITE PLAN", "A"], ["PV-3", "ELECTRICAL", "A"], ["PV-4", "WARNING LABELS", "A"]],
  "SCOPE OF WORK: PROVIDE ALL REQUIRED LABELS AND PLACARDS, INCLUDING A PERMANENT DIRECTORY PER 705.10.");
for (const [name, cover, rest] of [
  ["A (E 1.3  PLACARD  0)", COVER_A_TABLE, [DIAGRAM_A, NOTES_A, PLACARD_A]],
  ["B (PV-4  WARNING LABELS  A)", COVER_B_TABLE, [SITE_B, ELEC_B, LABELS_B]],
] as const) {
  const set = [cover, ...rest];
  await check(`MUST EXCLUDE: table index ${name}: the label sheet, not the cover, is first with the reviewer's excerpt`, () => {
    const ev = evidenceOf(set);
    assert.equal(rank(set, ev)[0], 4, `ranking ${rank(set, ev)} excerpt ${ev.excerpt}`);
  });
  await check(`MUST EXCLUDE: table index ${name}: with no excerpt the cover is not made a vision candidate`, () => {
    assert.ok(!rank(set).includes(1), `ranking ${rank(set)}`);
  });
  await check(`MUST EXCLUDE: table index ${name}, no label sheet in the set: the cover earns no title`, () => {
    const noLabel = [cover, ...rest.slice(0, 2)];
    assert.ok(!rank(noLabel).includes(1), `ranking ${rank(noLabel)}`);
  });
}

console.log("\n3. A CALLOUT ON A DRAWING IS NOT A SHEET NAME");
// No label sheet in these sets. A callout must not move the ranking: the set ranks exactly as the
// same set with the callout run deleted.
const without = (set: string[], callout: string) => set.map((p) => p.replace(`  ${callout}  `, "  "));
const NOTES_LABELS = `${TB_A}  NOTES  LABEL NOTES: PLACARD AT METER, DIRECTORY PER 705.10, LABEL AT DISCONNECT`;
await check("MUST EXCLUDE: a stray 'WARNING LABEL' callout on an SLD and a site plan lifts neither", () => {
  const sld = `${TB_A}  3-LINE DIAGRAM  (E) MAIN SERVICE PANEL 200A  WARNING LABEL  20A OCPD  INVERTER`;
  const site = `${TB_A}  SITE PLAN  PROPERTY LINE  (E) MSP  WARNING LABEL  DRIVEWAY`;
  const set = [COVER_A, sld, site, NOTES_LABELS];
  assert.deepEqual(rank(set), rank(without(set, "WARNING LABEL")));
  assert.equal(rank(set)[0], 4, `ranking ${rank(set)}`);
});
await check("MUST EXCLUDE: a 'DIRECTORY' callout repeated on two drawings is not a title on either", () => {
  const sld = `${TB_A}  3-LINE DIAGRAM  (E) MAIN SERVICE PANEL 200A  DIRECTORY  20A OCPD`;
  const site = `${TB_A}  SITE PLAN  PROPERTY LINE  (E) MSP  DIRECTORY  DRIVEWAY`;
  const set = [COVER_A, sld, site, NOTES_LABELS];
  assert.deepEqual(rank(set), rank(without(set, "DIRECTORY")));
  assert.equal(rank(set)[0], 4, `ranking ${rank(set)}`);
});

console.log("\n4. THE RUN SPLIT HOLDS ON A REAL PDF (extractPdfPages)");
// The whole-run rule assumes extracted text puts 2+ spaces between title-block cells. Pinned on a
// generated PDF: a table-index cover, a drawing, and a sheet whose title-block row reads
// "SHEET NAME:  PLACARD  E 1.3", each cell drawn at its own x as a CAD title block is.
{
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const sheet = (titleRow: string[], body: string[][]) => {
    const page = pdf.addPage([1224, 792]);
    body.forEach((cells, row) => cells.forEach((t, col) => page.drawText(t, { x: 54 + col * 160, y: 720 - row * 16, size: 9, font })));
    titleRow.forEach((t, col) => page.drawText(t, { x: 760 + col * 150, y: 40, size: 10, font }));
  };
  sheet(["SHEET NAME:", "COVER", "E 0.0"], [
    ["SHEET INDEX"], ["SHEET", "DESCRIPTION", "REV"], ["E 0.0", "COVER", "0"], ["E 1.1", "3-LINE DIAGRAM", "0"], ["E 1.3", "PLACARD", "0"],
    ["GENERAL NOTES: 1. ALL WARNING LABELS, PLACARDS AND THE 705.10 DIRECTORY SHALL BE PROVIDED PER NEC 690."],
  ]);
  sheet(["SHEET NAME:", "3-LINE DIAGRAM", "E 1.1"], [["(E) MAIN SERVICE PANEL 200A", "20A OCPD", "INVERTER OUTPUT"]]);
  sheet(["SHEET NAME:", "PLACARD", "E 1.3"], [["CAUTION: MULTIPLE SOURCES OF POWER"], ["(E) UTILITY METER", "(N) PV AC DISCONNECT"]]);
  const file = path.join(tmp, "label-set.pdf");
  fs.writeFileSync(file, await pdf.save());
  const pages = await extractPdfPages(file);
  await check("MUST PASS: PDF: the PLACARD sheet is first and the table-index cover earns no title", () => {
    assert.equal(pages.length, 3);
    assert.match(pages[2], /SHEET NAME:\s{2,}PLACARD\s{2,}E 1\.3/, `page 3 text: ${pages[2]}`);
    assert.match(pages[0], /E 1\.3\s{2,}PLACARD\s{2,}0/, `page 1 text: ${pages[0]}`);
    const ev = evidenceOf(pages);
    assert.equal(rank(pages, ev)[0], 3, `ranking ${rank(pages, ev)} excerpt ${ev.excerpt}`);
    assert.ok(!rank(pages).includes(1), `no-excerpt ranking ${rank(pages)}`);
  });
}

console.log("\n5. SLD RANKING UNCHANGED");
await check("MUST EXCLUDE: sld still picks the 3-LINE DIAGRAM over NOTES and the label sheet", () => {
  assert.equal(selectTopPagesForTopic(SET_A, "sld", "", "", 1)[0], 2, `ranking ${selectTopPagesForTopic(SET_A, "sld", "", "", 4)}`);
});
await check("MUST EXCLUDE: a label sheet earns no sld title boost", () => {
  const sldRank = selectTopPagesForTopic([PLACARD_A, DIAGRAM_A], "sld", "", "", 2);
  assert.equal(sldRank[0], 2, `ranking ${sldRank}`);
});

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log("\nlabelSheetVisionTarget: all checks passed");
