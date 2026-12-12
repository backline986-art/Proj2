// NAME UPLOADED FILES THE WAY THE AGENCY SAYS (#679). SAFETY-CRITICAL: it changes what a portal is handed.
//
// What these checks pin:
//   A. uploadNameRulesFrom reads only the constraints an OFFICIAL saved file-naming sentence (or one on a
//      person-verified row) states; a seeded sentence changes nothing; a negation binds to its own object
//      in its own clause, and a sentence that asks FOR the address never forbids it; "less than N" = N-1.
//   B. applyUploadNameRules: no rules = unchanged; each constraint applied, the extension kept and
//      counted; shortening keeps the distinguishing tail ("E-01").
//   C. ONE RUN'S NAMES: two different files never share a name (two of one type under "no project
//      information"; two long labels differing only at the end), both within the limit; the same file
//      keeps its name across calls; each rename is reported once with the agency sentence.
//   D. The payload builder applies all of it; the backend hands permit-track staging only the official /
//      person-verified rules and records every rename (wiring pinned by source).
//
// Kill tests (mutation → checks that fail), run by hand:
//   K1 uploadNameRulesFrom: drop the official / verified gate        → A1b.
//   K2 forbids: let the negation reach across a clause               → A2.
//   K3 claimUploadName: return the name unchanged                    → C1, C2.
//   K4 uploadPayloadFor: drop the rules                               → D1.
//   K5 repository: drop onUploadRenamed / the honoured tiers         → D2.
//   K6 claimUploadName: return the first claimed name whole          → C3, D1.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyUploadNameRules, claimUploadName, documentTypeWords, uploadNameRulesFrom } from "../../../shared/src/uploadNaming";
import { INLINE_UPLOAD_LIMIT, removeUploadStaging, uploadPayloadFor } from "./uploadPayload";

const SRC = "https://www.quillhavenzz.gov/building/submittal-guide";
const rule = (quote: string, extra: Record<string, unknown> = {}) => ({ kind: "file_naming", value: quote, quote, sourceUrl: SRC, origin: "lookup", tier: "official", ...extra });
const SAVED = [
  rule("Limit the number of characters in the file name to 35 characters or less– abbreviations are acceptable."),
  rule("Do not include special characters (&, %, #, etc.) in the file name."),
  rule("Do not add address or project information in the file name."),
  { ...rule("Files should not contain digital signatures."), kind: "file_format" },
];

let failures = 0;
const check = (name: string, fn: () => void) => {
  try { fn(); console.log(`  ok   - ${name}`); } catch (e) { failures++; console.error(`  FAIL - ${name}\n         ${(e as Error).message}`); }
};
const one = (quote: string) => uploadNameRulesFrom([rule(quote)]);

console.log("upload naming");
check("(A1) official saved sentences give their constraints, each with its source", () => {
  const r = uploadNameRulesFrom(SAVED)!;
  assert.equal(r.maxChars, 35);
  assert.equal(r.noSpecialChars, true);
  assert.equal(r.noProjectInfo, true);
  assert.equal(r.noSpaces, undefined, "no sentence forbids spaces");
  assert.equal(r.sources.length, 3);
  assert.ok(r.sources.every((x) => x.sourceUrl === SRC));
});
check("(A1b) a seeded sentence changes nothing; the same sentence on a person-verified row does", () => {
  const seeded = SAVED.map((x) => ({ ...x, tier: undefined }));
  assert.equal(uploadNameRulesFrom(seeded), null);
  assert.equal(uploadNameRulesFrom(seeded, { rowVerified: true })?.maxChars, 35);
  assert.equal(uploadNameRulesFrom([rule("Limit file names to 20 characters.", { tier: "official", sourceUrl: "" })]), null, "no page, no rule");
});
check("(A2) a sentence that asks FOR the address, or negates something else, forbids nothing", () => {
  for (const q of [
    "Do not abbreviate; include the project address in the file name.",
    "Do not abbreviate, but include the address in each file name.",
    "File names must include the project address and sheet number.",
    "Do not use the permit number alone; add the site address to the file name.",
    "File names should be a short description of the type of document.",
  ]) {
    const r = one(q);
    assert.ok(!r?.noProjectInfo, `${q} -> ${JSON.stringify(r)}`);
  }
  assert.ok(!one("Do not abbreviate; use spaces between words in the file name.")?.noSpaces);
  assert.ok(!one("Do not rename files after upload; special characters are fine.")?.noSpecialChars);
});
check("(A3) the forms each constraint takes; 'less than N' allows N-1", () => {
  assert.equal(one("File names must not contain spaces.")?.noSpaces, true);
  assert.equal(one("No spaces or special characters in file names.")?.noSpecialChars, true);
  assert.equal(one("No spaces or special characters in file names.")?.noSpaces, true);
  assert.equal(one("File names may be no more than 50 characters long.")?.maxChars, 50);
  assert.equal(one("File names must be less than 35 characters.")?.maxChars, 34);
  const under = one("Never use the owner name in a file name, and keep it under 40 characters.");
  assert.equal(under?.maxChars, 39, JSON.stringify(under));
  assert.equal(under?.noProjectInfo, true);
  assert.equal(one("Keep file names below 30 characters.")?.maxChars, 29);
  assert.equal(one("Do not include the homeowner's name in the file name.")?.noProjectInfo, true);
  assert.equal(uploadNameRulesFrom(undefined), null);
});
check("(B1) no rules: the name is unchanged", () => {
  assert.equal(applyUploadNameRules("Terrence Boyd 12 Elm St - Plan Set.pdf", null, "plan_set"), "Terrence Boyd 12 Elm St - Plan Set.pdf");
});
check("(B2) each constraint is applied, the extension kept and counted; shortening keeps the distinguishing tail", () => {
  const r = uploadNameRulesFrom(SAVED)!;
  assert.equal(applyUploadNameRules("terrence-boyd-12-elm-st-plan-set.pdf", r, "plan_set"), "Plan Set.pdf", "named by what it is");
  assert.equal(applyUploadNameRules("x.pdf", r, "sld"), "SLD.pdf");
  const cut = { maxChars: 35, sources: [] };
  const a = applyUploadNameRules("Example County Electrical Permit Application E-01.pdf", cut);
  const b = applyUploadNameRules("Example County Electrical Permit Application E-02.pdf", cut);
  assert.ok(a.length <= 35 && b.length <= 35, `${a} | ${b}`);
  assert.notEqual(a, b);
  assert.ok(a.endsWith("E-01.pdf") && b.endsWith("E-02.pdf"), `${a} | ${b}`);
  assert.equal(applyUploadNameRules("Plan Set.pdf", { noSpaces: true, sources: [] }), "Plan_Set.pdf");
  assert.equal(documentTypeWords("utility_bill"), "Utility Bill");
  assert.equal(documentTypeWords("pv_worksheet"), "PV Worksheet");
});
check("(C1) two files of one type under 'no project information' get two names, both within the limit", () => {
  const r = uploadNameRulesFrom(SAVED)!;
  const claims = new Map<string, string>();
  const n1 = claimUploadName(claims, "/f/inverter.pdf", applyUploadNameRules("Spec sheet inverter.pdf", r, "spec_sheet"), r);
  const n2 = claimUploadName(claims, "/f/module.pdf", applyUploadNameRules("Spec sheet module.pdf", r, "spec_sheet"), r);
  assert.equal(n1, "Spec Sheet.pdf");
  assert.equal(n2, "Spec Sheet 2.pdf");
  assert.equal(claimUploadName(claims, "/f/inverter.pdf", "anything.pdf", r), "Spec Sheet.pdf", "the same file keeps its name");
  const tight = { maxChars: 14, sources: [] };
  const c = new Map<string, string>();
  const t1 = claimUploadName(c, "a", applyUploadNameRules("Spec Sheet.pdf", tight), tight);
  const t2 = claimUploadName(c, "b", applyUploadNameRules("Spec Sheet.pdf", tight), tight);
  assert.ok(t1.length <= 14 && t2.length <= 14 && t1 !== t2, `${t1} | ${t2}`);
});
check("(C3) one image claimed as itself and then wrapped as a PDF keeps its base with the form's own extension; a second file stays distinct in both forms", () => {
  const r = uploadNameRulesFrom(SAVED)!;
  const claims = new Map<string, string>();
  assert.equal(claimUploadName(claims, "/f/meter.jpg", applyUploadNameRules("boyd-meter.jpg", r, "meter_photo"), r), "Meter Photo.jpg");
  assert.equal(claimUploadName(claims, "/f/meter.jpg", applyUploadNameRules("boyd-meter.pdf", r, "meter_photo"), r), "Meter Photo.pdf");
  assert.equal(claimUploadName(claims, "/f/meter2.jpg", applyUploadNameRules("boyd-meter-2.jpg", r, "meter_photo"), r), "Meter Photo 2.jpg");
  assert.equal(claimUploadName(claims, "/f/meter2.jpg", applyUploadNameRules("boyd-meter-2.pdf", r, "meter_photo"), r), "Meter Photo 2.pdf");
});
check("(C2) two long labels that differ only at the end never collide, even when the tail cannot be kept", () => {
  const r = { maxChars: 20, sources: [] };
  const claims = new Map<string, string>();
  const a = claimUploadName(claims, "a", applyUploadNameRules("Example County Electrical Permit Application Ex.pdf", r), r);
  const b = claimUploadName(claims, "b", applyUploadNameRules("Example County Electrical Permit Application Ey.pdf", r), r);
  assert.ok(a.length <= 20 && b.length <= 20 && a !== b, `${a} | ${b}`);
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "upload-naming-"));
const staged: string[] = [];
try {
  const uuid = "cf33f760-1b2c-4d5e-8f90-123456789abc";
  const small = path.join(dir, `${uuid}-terrence-boyd-plan-set.pdf`);
  fs.writeFileSync(small, "%PDF-1.4 test");
  const r = uploadNameRulesFrom(SAVED)!;
  check("(D1) the payload builder applies the rules, claims the name and reports the rename; without rules the stored name stands", () => {
    const claims = new Map<string, string>();
    const renamed: string[] = [];
    const naming = (docType: string, file: string) => ({ rules: r, docType, claim: (n: string) => claimUploadName(claims, file, n, r), onRenamed: (f: string, t: string) => renamed.push(`${f} -> ${t}`) });
    const p = uploadPayloadFor(small, null, undefined, naming("plan_set", small));
    assert.equal((p.file as { name: string }).name, "Plan Set.pdf");
    assert.deepEqual(renamed, ["terrence-boyd-plan-set.pdf -> Plan Set.pdf"]);
    assert.equal((uploadPayloadFor(small, null).file as { name: string }).name, "terrence-boyd-plan-set.pdf");
    const photo = path.join(dir, `${uuid}-boyd-meter.jpg`);
    fs.writeFileSync(photo, "jpg");
    const asImage = uploadPayloadFor(photo, null, undefined, naming("meter_photo", photo)).file as { name: string; mimeType: string };
    assert.deepEqual([asImage.name, asImage.mimeType], ["Meter Photo.jpg", "image/jpeg"]);
    const w = uploadPayloadFor(photo, Buffer.from("%PDF"), undefined, naming("meter_photo", photo)).file as { name: string; mimeType: string };
    assert.deepEqual([w.name, w.mimeType], ["Meter Photo.pdf", "application/pdf"], "the wrapped PDF carries .pdf, never the image's name");
    const big = path.join(dir, `${uuid}-boyd-plan-set-big.pdf`);
    fs.writeFileSync(big, Buffer.alloc(INLINE_UPLOAD_LIMIT, 0x25));
    const b = uploadPayloadFor(big, null, undefined, naming("plan_set", big));
    if (b.tempDir) staged.push(b.tempDir);
    assert.equal(path.basename(b.file as string), "Plan Set 2.pdf", "a second plan set file in the same run gets its own name");
  });
  check("(D2) permit-track staging gets only official / person-verified rules and records every rename; NEM never", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const repo = fs.readFileSync(path.join(here, "../../../backend/src/repository.ts"), "utf8");
    assert.ok(/uploadNameRules: track === "nem" \? null :/.test(repo));
    assert.ok(/withHonouredFactTiers\(row, officialAuthorityHosts\(/.test(repo), "tiers re-checked against today's hosts");
    assert.ok(/uploadNameRulesFrom\(honoured\?\.filingRules, \{ rowVerified: isVerifiedPermitProcess\(row\) \}\)/.test(repo));
    assert.ok(/"portal\.upload_renamed"/.test(repo), "each rename is on the job's record");
    const idx = fs.readFileSync(path.join(here, "../index.ts"), "utf8");
    assert.ok(/uploadNameRules: options\.uploadNameRules \?\? null/.test(idx) && /onUploadRenamed: options\.onUploadRenamed/.test(idx));
    const adapter = fs.readFileSync(path.join(here, "recipeAdapter.ts"), "utf8");
    assert.equal(adapter.split("\n").filter((l) => /uploadPayloadFor\(/.test(l) && /this\.uploadNamingFor\(/.test(l)).length, 3, "all three attach paths claim through the run");
    assert.ok(/this\.sentUploadNames\.set\(filePath,/.test(adapter), "the name really sent is kept");
    assert.ok(/fileName = this\.sentUploadNames\.get\(filePath\) \?\? fileName;/.test(adapter), "the owed path checks the list for the name really sent");
    assert.ok(/const pdfFormName = nameOf\(true\);/.test(adapter), "before the attach, either form already listed counts");
  });
} finally {
  for (const d of staged) removeUploadStaging(d);
  fs.rmSync(dir, { recursive: true, force: true });
}
if (failures) { console.error(`FAIL - ${failures} upload naming check(s) failed`); process.exit(1); }
console.log("upload naming: all passed");
