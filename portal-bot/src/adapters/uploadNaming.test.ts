// NAME UPLOADED FILES THE WAY THE AGENCY SAYS (follow-up to #677).
//
// What these checks pin:
//   A. uploadNameRulesFrom reads only the constraints a saved file-naming sentence states (length,
//      special characters, no address / project information, no spaces), with its source; other kinds,
//      uncited rows and plain descriptions give none.
//   B. applyUploadNameRules: no rules = unchanged; each constraint applied, the extension kept, the
//      length counting it; "no project information" names the document by what it is.
//   C. The replay's ONE payload builder applies them (buffer, wrapped PDF, large staged file); the
//      backend hands the issuing agency's rules to permit-track staging (wiring pinned by source).
//
// Kill tests (mutation → checks that fail), run by hand:
//   K1 uploadPayloadFor: drop applyUploadNameRules                → C1.
//   K2 applyUploadNameRules: count the length without the ext     → B2.
//   K3 repository: drop uploadNameRules from stageOptions         → C2.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyUploadNameRules, documentTypeWords, uploadNameRulesFrom } from "../../../shared/src/uploadNaming";
import { INLINE_UPLOAD_LIMIT, removeUploadStaging, uploadPayloadFor } from "./uploadPayload";

const SRC = "https://www.quillhavenzz.gov/building/submittal-guide";
const rule = (quote: string, kind = "file_naming", sourceUrl = SRC) => ({ kind, value: quote, quote, sourceUrl, origin: "lookup" });
const SAVED = [
  rule("Limit the number of characters in the file name to 35 characters or less– abbreviations are acceptable."),
  rule("Do not include special characters (&, %, #, etc.) in the file name."),
  rule("Do not add address or project information in the file name."),
  rule("Files should not contain digital signatures.", "file_format"),
];

let failures = 0;
const check = (name: string, fn: () => void) => {
  try { fn(); console.log(`  ok   - ${name}`); } catch (e) { failures++; console.error(`  FAIL - ${name}\n         ${(e as Error).message}`); }
};

console.log("upload naming");
check("(A1) the saved sentences give their constraints, each with its source", () => {
  const r = uploadNameRulesFrom(SAVED)!;
  assert.equal(r.maxChars, 35);
  assert.equal(r.noSpecialChars, true);
  assert.equal(r.noProjectInfo, true);
  assert.equal(r.noSpaces, undefined, "no sentence forbids spaces");
  assert.equal(r.sources.length, 3);
  assert.ok(r.sources.every((x) => x.sourceUrl === SRC));
});
check("(A2) other kinds, uncited rows and descriptions give none", () => {
  assert.equal(uploadNameRulesFrom([SAVED[3]]), null);
  assert.equal(uploadNameRulesFrom([rule("Limit file names to 20 characters.", "file_naming", "")]), null, "no page, no rule");
  assert.equal(uploadNameRulesFrom([rule("File names should be a short description of the type of document.")]), null);
  assert.equal(uploadNameRulesFrom(undefined), null);
  assert.equal(uploadNameRulesFrom([rule("File names must not contain spaces.")])?.noSpaces, true);
  assert.equal(uploadNameRulesFrom([rule("File names may be no more than 50 characters long.")])?.maxChars, 50);
});
check("(B1) no rules: the name is unchanged", () => {
  assert.equal(applyUploadNameRules("Terrence Boyd 12 Elm St - Plan Set.pdf", null, "plan_set"), "Terrence Boyd 12 Elm St - Plan Set.pdf");
});
check("(B2) each constraint is applied, the extension kept and counted", () => {
  const r = uploadNameRulesFrom(SAVED)!;
  assert.equal(applyUploadNameRules("terrence-boyd-12-elm-st-plan-set.pdf", r, "plan_set"), "Plan Set.pdf", "named by what it is");
  assert.equal(applyUploadNameRules("x.pdf", r, "sld"), "SLD.pdf");
  const long = applyUploadNameRules("A very long structural engineering letter & calcs.pdf", { maxChars: 20, noSpecialChars: true, sources: [] });
  assert.ok(long.length <= 20 && long.endsWith(".pdf") && !/&/.test(long), long);
  assert.equal(applyUploadNameRules("Plan Set.pdf", { noSpaces: true, sources: [] }), "Plan_Set.pdf");
  assert.equal(documentTypeWords("utility_bill"), "Utility Bill");
  assert.equal(documentTypeWords("pv_worksheet"), "PV Worksheet");
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "upload-naming-"));
const staged: string[] = [];
try {
  const uuid = "cf33f760-1b2c-4d5e-8f90-123456789abc";
  const small = path.join(dir, `${uuid}-terrence-boyd-plan-set.pdf`);
  fs.writeFileSync(small, "%PDF-1.4 test");
  const r = uploadNameRulesFrom(SAVED)!;
  check("(C1) the payload builder applies the agency's rules; without them the stored name stands", () => {
    const p = uploadPayloadFor(small, null, undefined, { rules: r, docType: "plan_set" });
    assert.equal((p.file as { name: string }).name, "Plan Set.pdf");
    const q = uploadPayloadFor(small, null);
    assert.equal((q.file as { name: string }).name, "terrence-boyd-plan-set.pdf");
    const photo = path.join(dir, `${uuid}-boyd-meter.jpg`);
    fs.writeFileSync(photo, "jpg");
    const w = uploadPayloadFor(photo, Buffer.from("%PDF"), undefined, { rules: r, docType: "meter_photo" });
    assert.equal((w.file as { name: string }).name, "Meter Photo.pdf");
    const big = path.join(dir, `${uuid}-boyd-plan-set-big.pdf`);
    fs.writeFileSync(big, Buffer.alloc(INLINE_UPLOAD_LIMIT, 0x25));
    const b = uploadPayloadFor(big, null, undefined, { rules: r, docType: "plan_set" });
    if (b.tempDir) staged.push(b.tempDir);
    assert.equal(path.basename(b.file as string), "Plan Set.pdf");
  });
  check("(C2) permit-track staging hands the issuing agency's saved rules to the replay; NEM never", () => {
    const repo = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../backend/src/repository.ts"), "utf8");
    assert.ok(/uploadNameRules: track === "nem" \? null : uploadNameRulesFrom\(permitProcessFor\(projectForTrack\(detail\.project, track \?\? undefined\)\)\?\.filingRules\)/.test(repo));
    const idx = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../index.ts"), "utf8");
    assert.ok(/uploadNameRules: options\.uploadNameRules \?\? null/.test(idx), "stageWithRecipe passes them to the adapter");
  });
} finally {
  for (const d of staged) removeUploadStaging(d);
  fs.rmSync(dir, { recursive: true, force: true });
}
if (failures) { console.error(`FAIL - ${failures} upload naming check(s) failed`); process.exit(1); }
console.log("upload naming: all passed");
