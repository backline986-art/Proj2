// THE UPLOAD WINDOW AFTER THE INVITE (follow-up to #677): read from the agency's saved
// "upload_deadline" sentence; the due time counted from the invite. The track-card wiring is pinned in
// secondStageFiling.test.ts ("INVITE + UPLOAD WINDOW").
//
// Kill tests: K1 uploadDueBy counts business days as calendar days → (B2). K2 uploadWindowFrom takes
// an uncited row → (A2). K3 count days on the UTC calendar → (B3). K4 rank windows by nominal length
// instead of their real due times → (C1).
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { uploadDueBy, uploadDueFrom, uploadWindowFrom } from "../src/uploadWindow";

const SRC = "https://www.quillhavenzz.gov/building/residential";
const rule = (quote: string, kind = "upload_deadline", sourceUrl = SRC) => ({ kind, value: quote, quote, sourceUrl });
let failures = 0;
const check = (name: string, fn: () => void) => {
  try { fn(); console.log(`  ok   - ${name}`); } catch (e) { failures++; console.error(`  FAIL - ${name}\n         ${(e as Error).message}`); }
};
console.log("upload window");
check("(A1) the window the saved sentence states, in its words; the shortest when several do", () => {
  const w = uploadWindowFrom([rule("Upload the requested files within 48 hours."), rule("Plans must be uploaded within five (5) business days of the invitation.")])!;
  assert.deepEqual([w.amount, w.unit, w.phrase, w.sourceUrl], [48, "hours", "within 48 hours", SRC]);
  const b = uploadWindowFrom([rule("Plans must be uploaded within five (5) business days of the invitation.")])!;
  assert.deepEqual([b.amount, b.unit], [5, "business_days"]);
  assert.deepEqual([uploadWindowFrom([rule("Upload your documents within 2 weeks.")])!.amount, uploadWindowFrom([rule("Upload your documents within 2 weeks.")])!.unit], [14, "days"]);
});
check("(A2) another kind, an uncited row, or a window that is not about the upload gives none", () => {
  assert.equal(uploadWindowFrom([rule("Upload the requested files within 48 hours.", "file_format")]), null);
  assert.equal(uploadWindowFrom([rule("Upload the requested files within 48 hours.", "upload_deadline", "")]), null);
  assert.equal(uploadWindowFrom([rule("Staff will review your files for completeness within 48 hours.")]), null);
  assert.equal(uploadWindowFrom(undefined), null);
});
check("(B1) hours and calendar days are counted from the invite", () => {
  assert.equal(uploadDueBy("2026-12-04T15:00:00.000Z", { amount: 48, unit: "hours", phrase: "", sourceUrl: SRC, quote: "" }), "2026-12-06T15:00:00.000Z");
  assert.equal(uploadDueBy("2026-12-04T15:00:00.000Z", { amount: 3, unit: "days", phrase: "", sourceUrl: SRC, quote: "" }, "UTC"), "2026-12-07T15:00:00.000Z");
  assert.equal(uploadDueBy("not a date", { amount: 3, unit: "days", phrase: "", sourceUrl: SRC, quote: "" }), null);
});
check("(B2) business days skip the weekend (Friday + 2 business days = Tuesday)", () => {
  assert.equal(uploadDueBy("2026-12-04T15:00:00.000Z", { amount: 2, unit: "business_days", phrase: "", sourceUrl: SRC, quote: "" }, "UTC"), "2026-12-08T15:00:00.000Z");
});
const BD2 = { amount: 2, unit: "business_days" as const, phrase: "", sourceUrl: SRC, quote: "" };
const PACIFIC = "America/Los_Angeles";
check("(B3) days count on the agency-side calendar: a Friday-evening Pacific invite (already Saturday in UTC) is a Friday invite", () => {
  // Fri 2026-12-04 18:00 PST = Sat 02:00Z. Two business days on the Pacific calendar = Tue 18:00 PST.
  assert.equal(uploadDueBy("2026-12-05T02:00:00.000Z", BD2, PACIFIC), "2026-12-09T02:00:00.000Z");
  // Counted on the UTC calendar it would be Monday evening Pacific, a day early.
  assert.equal(uploadDueBy("2026-12-05T02:00:00.000Z", BD2, "UTC"), "2026-12-08T02:00:00.000Z");
  // Near midnight: Mon 23:30 PST (Tue 07:30Z) + 1 business day = Tue 23:30 PST.
  assert.equal(uploadDueBy("2026-12-08T07:30:00.000Z", { ...BD2, amount: 1 }, PACIFIC), "2026-12-09T07:30:00.000Z");
  // Across the spring DST change the wall-clock time is kept: Fri 18:00 PST → Tue 18:00 PDT.
  assert.equal(uploadDueBy("2026-03-07T02:00:00.000Z", BD2, PACIFIC), "2026-03-11T01:00:00.000Z");
  // Hours are hours in every zone; an unknown zone falls back to UTC rather than throwing.
  assert.equal(uploadDueBy("2026-12-05T02:00:00.000Z", { ...BD2, amount: 48, unit: "hours" }, PACIFIC), "2026-12-07T02:00:00.000Z");
  assert.equal(uploadDueBy("2026-12-05T02:00:00.000Z", BD2, "Not/AZone"), "2026-12-08T02:00:00.000Z");
});
check("(C1) once the invite is on file, the EARLIEST real due time wins, not the shortest nominal window", () => {
  // Friday invite: 72 hours = Monday; 2 business days = Tuesday. Ranking by length would pick Tuesday.
  const due = uploadDueFrom([rule("Upload the plans within 2 business days."), rule("Upload all files within 72 hours of the invitation.")], "2026-12-04T15:00:00.000Z", "UTC")!;
  assert.deepEqual([due.by, due.window.phrase], ["2026-12-07T15:00:00.000Z", "within 72 hours"]);
  assert.equal(uploadDueFrom([], "2026-12-04T15:00:00.000Z"), null);
  assert.equal(uploadDueFrom([rule("Upload the plans within 2 business days.")], "not a date"), null);
});
if (failures) { console.error(`FAIL - ${failures} upload window check(s) failed`); process.exit(1); }
console.log("upload window: all passed");
