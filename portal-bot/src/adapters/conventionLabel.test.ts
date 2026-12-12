// A LABEL TIED TO ITS CONTROL BY ITS OWN ID (#717), READ FROM REAL MARKUP.
//
// A form generator renders <label id="lbl_<id>" class="control-label"><span>Words</span> <i …>
// <span class="zzl-req">(required)</span></label> beside <input id="<id>">, with no for= and no
// aria-labelledby. The extractor read every such box as its raw id ("d_1653969620299"), so the
// planner, fieldsSeen and the recipe had no words for it. It must read the label's words (without
// the "(required)" marker), take the marker as required, keep the control's own address as its
// selector (getByLabel cannot find it by an untied label), and leave every other shape alone.
//
// Real Chromium, page.setContent, no server, no portal.
//   npx tsx portal-bot/src/adapters/conventionLabel.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { EXTRACT_SEL, extractFieldsInPage, toExtractedField, type RawField } from "./autoLearnAdapter";

let failures = 0;
const check = async (label: string, fn: () => Promise<void> | void): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (e) { failures++; console.error(`  FAIL - ${label}\n         ${(e as Error).message}`); }
};

const devhub = (id: string, words: string, control: string): string => `<div id="div_${id}" class="form-group">
  <div class="d-flex label-group"><label id="lbl_${id}" class="control-label" data-toggle="tooltip" title=""><span>${words}</span> <i class="tip" aria-label="More about this"></i> <span class="zzl-req">(required)</span></label></div>
  ${control}</div>`;

const HTML = `<!doctype html><html><body><form>
  ${devhub("d_1650402443788", "Contractor Business Name", `<input type="text" id="d_1650402443788" name="d_1650402443788">`)}
  ${devhub("d_1640899319010", "Who is performing the work?", `<select id="d_1640899319010" name="d_1640899319010"><option value="">Select…</option><option>A contractor</option></select>`)}
  <div><label id="permitNo_label">Permit Number</label><input type="text" id="permitNo" name="permitNo"></div>
  <!-- MUST NOT CHANGE: a label tied by for= wins over the convention. -->
  <label id="lbl_cityBox">Wrong words</label><label for="cityBox">Job City</label><input type="text" id="cityBox" name="cityBox">
  <!-- MUST NOT CHANGE: a lbl_ label that is for= ANOTHER control is that control's. -->
  <label id="lbl_zipBox" for="otherBox">Other Box</label><input type="text" id="zipBox" name="zipBox"><input type="text" id="otherBox" name="otherBox">
  <!-- MUST NOT CHANGE: a non-label element named lbl_<id> is not a label. -->
  <div id="lbl_noteBox">Not a label</div><input type="text" id="noteBox" name="noteBox">
</form></body></html>`;

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext();
  await ctx.addInitScript({ content: "globalThis.__name = globalThis.__name || ((f) => f);" });
  const page = await ctx.newPage();
  await page.setContent(HTML);
  const raws = (await page.$$eval(EXTRACT_SEL, extractFieldsInPage as never)) as RawField[];
  const byId = (id: string): RawField => {
    const r = raws.find((f) => f.id === id);
    assert.ok(r, `no field extracted for #${id}: ${JSON.stringify(raws.map((f) => f.id))}`);
    return r;
  };

  await check("a lbl_<id> label names its text box, without the (required) marker", () => {
    assert.equal(byId("d_1650402443788").label, "Contractor Business Name");
  });
  await check("...and its select", () => {
    assert.equal(byId("d_1640899319010").label, "Who is performing the work?");
  });
  await check("the (required) marker makes the control required", () => {
    assert.equal(toExtractedField(byId("d_1650402443788")).required, true);
  });
  await check("the selector keeps the control's own address, never getByLabel on the untied label", () => {
    const sel = toExtractedField(byId("d_1650402443788")).selector;
    assert.equal(sel.label, undefined, JSON.stringify(sel));
    assert.ok(JSON.stringify(sel).includes("d_1650402443788"), JSON.stringify(sel));
  });
  await check("the <id>_label convention reads too", () => {
    assert.equal(byId("permitNo").label, "Permit Number");
  });
  await check("MUST-EXCLUDE: a label tied by for= wins (and keeps its getByLabel selector)", () => {
    assert.equal(byId("cityBox").label, "Job City");
    assert.equal(toExtractedField(byId("cityBox")).selector.label, "Job City");
  });
  await check("MUST-EXCLUDE: a lbl_ label that is for= another control is not this one's", () => {
    assert.notEqual(byId("zipBox").label, "Other Box");
  });
  await check("MUST-EXCLUDE: a non-label element named lbl_<id> is not a label", () => {
    assert.notEqual(byId("noteBox").label, "Not a label");
  });
} finally {
  await browser.close().catch(() => null);
}
if (failures) { console.error(`\n${failures} convention-label check(s) FAILED.`); process.exit(1); }
console.log("\nAll convention-label checks passed.");
