// RULE 2 AT "VERIFY FILL WITH VISION": a filled VALUE that prints an account / meter label (#622).
//
// verifyFilledForm withheld a page whose printed CAPTION names a secret field, but read the captions
// before the AcroForm values were flattened in, and rendered with no secrets. A free-text value such
// as "(E) UTILITY METER #G…" in a description field went to the vision call (the prover's
// adv\formfill F1). Now the screen reads the page as it will show (captions, flattened values, each
// intended value with its label) through the shared predicate, the render paints the project's own
// values, and an unreadable secrets list sends nothing. Invented numbers only; a capturing fake model.
// Run: tsx backend/test/formFillVisionValues.test.ts
import "./_isolate";
import { PDFDocument, StandardFonts } from "pdf-lib";

let failures = 0;
const run = (label: string, ok: boolean, detail = "") => {
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label} ${detail}`); }
};

async function form(caption: string, value: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText("BUILDING PERMIT APPLICATION - ANYTOWN", { x: 40, y: 740, size: 14, font });
  page.drawText(caption, { x: 40, y: 700, size: 10, font });
  page.drawText("Applicant name", { x: 40, y: 640, size: 10, font });
  const f = doc.getForm();
  const t = f.createTextField("description"); t.setText(value); t.addToPage(page, { x: 40, y: 670, width: 520, height: 22 });
  const n = f.createTextField("applicant"); n.setText("Test Applicant"); n.addToPage(page, { x: 40, y: 610, width: 300, height: 22 });
  return await doc.save();
}

async function main() {
  const { verifyFilledForm, intendedFromAcroForm } = await import("../src/formFillVision");
  const go = async (caption: string, value: string, secrets?: readonly string[] | null) => {
    const pdf = await form(caption, value);
    const intended = await intendedFromAcroForm(pdf);
    let calls = 0;
    let imageBytes = 0;
    const llm = { visionExtract: async (i: { imageBase64: string }) => { calls++; imageBytes += i.imageBase64.length; return { provider: "claude", entries: [] }; } };
    const rep = await verifyFilledForm(llm as never, pdf, intended, { provider: "claude", ...(secrets === undefined ? {} : { secrets }) });
    return { calls, imageBytes, skipped: rep.skippedPages.map((s) => s.reason), rows: rep.rows.length };
  };

  const f1 = await go("Description of work", "ROOF PV 7.6 KW; (E) UTILITY METER #G66612340 ON SOUTH WALL");
  run("a description VALUE printing \"UTILITY METER #G…\" withholds its page (no vision call)", f1.calls === 0 && f1.skipped.length === 1, JSON.stringify(f1));
  run("…the reason names the kind, never the number", f1.skipped.every((r) => !/66612340/.test(r)), JSON.stringify(f1.skipped));
  const f1b = await go("Description of work", "SERVICE ACCOUNT NO. 7777-123-456 ON FILE");
  run("an account label inside a value withholds its page", f1b.calls === 0, JSON.stringify(f1b));
  const f2 = await go("Utility meter number", "G66612340");
  run("a field captioned \"Utility meter number\" is withheld as before", f2.calls === 0, JSON.stringify(f2));
  const f3 = await go("Description of work", "ROOF PV 7.6 KW, 200A MAIN, 225A BUS, ZIP 97401, CALL 503-555-0142, PERMIT BLD-2026-00123");
  run("MUST-PASS: no label in any value (ratings, zip, phone, permit no.) → the page is checked", f3.calls === 1 && f3.skipped.length === 0, JSON.stringify(f3));
  const f3b = await go("Description of work", "RELOCATE (E) UTILITY METER, 200A METER MAIN, NEW ACCOUNT HOLDER SIGNAGE");
  run("MUST-PASS: a value that names a meter or account with no number in it does not withhold the page", f3b.calls === 1 && f3b.skipped.length === 0, JSON.stringify(f3b));
  const f4 = await go("Description of work", "ROOF PV 7.6 KW, 200A MAIN, 225A BUS", null);
  run("the project's secrets unreadable → nothing is sent, every value listed not checked", f4.calls === 0 && f4.skipped.length === 1 && f4.rows === 2, JSON.stringify(f4));
  const plainSize = (await go("Description of work", "ROOF PV 7.6 KW NOTE 55512340099")).imageBytes;
  const maskedSize = (await go("Description of work", "ROOF PV 7.6 KW NOTE 55512340099", ["55512340099"])).imageBytes;
  run("the project's own value in a field is painted over on the image (the render takes the secrets)", plainSize > 0 && maskedSize > 0 && plainSize !== maskedSize, JSON.stringify({ plainSize, maskedSize }));

  console.log(failures ? `\n${failures} FAILED` : "\nformFillVisionValues: all passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
