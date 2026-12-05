// WHY A JOB WAS SENT BACK (owner's list of common rejections, 2026-12-03).
//
// Must pass: every reason in the catalogue that is not tracked-only names review checks that EXIST
// (a finding / QC rule id the code or shipped data writes), so the catalogue cannot point at a check
// that was renamed away; a correction's own words suggest the right reason on its own side at intake;
// a person sets, changes and clears it, recorded with their name and audited. Must exclude: a
// utility reason on a permit correction (and the reverse), a suggestion from words that name nothing,
// an id the catalogue does not know. Synthetic data only.
//   npx tsx backend/test/rejectionReasons.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rejection-reasons-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTO_STAGE_STEPS = "0";
for (const k of ["CLIENT_NOTIFICATIONS", "BACKGROUND_WORKERS", "DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "FEE_RESEARCH"]) process.env[k] = "off";
delete process.env.ANTHROPIC_API_KEY;

const RR = await import("../src/rejectionReasons");
const { openDatabase } = await import("../src/db");
const R = await import("../src/repository");
const { UTILITY_REQUIREMENT_KEYS } = await import("../../shared/src/types");

let failures = 0;
let passed = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); passed++; console.log(`  ok   - ${label}`); }
  catch (e) { failures++; console.log(`  FAIL - ${label}\n         ${(e as Error).message}`); }
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CATALOGUE = path.join(root, "backend/data/reference-rejection-reasons.json");
function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(ts|json)$/.test(e.name) && !/\.test\.ts$/.test(e.name) && p !== CATALOGUE ? [p] : [];
  });
}
const corpus = ["backend/src", "backend/data", "shared/src"].flatMap((d) => sources(path.join(root, d))).map((p) => fs.readFileSync(p, "utf8")).join("\n");
const dynamicUtility = new Set((UTILITY_REQUIREMENT_KEYS as readonly string[]).map((k) => `reviewer.utility.${k.replace(/_/g, "-")}`));

console.log("\nthe catalogue");
await check("both lists are there: 20 permit reasons, 22 interconnection reasons, ids unique", () => {
  const all = RR.rejectionReasons();
  assert.equal(all.filter((r) => r.side === "permit").length, 20);
  assert.equal(all.filter((r) => r.side === "utility").length, 22);
  assert.equal(new Set(all.map((r) => r.id)).size, all.length);
});
await check("every reason with checks names checks that exist (no check renamed away); the rest are tracked only", () => {
  const missing: string[] = [];
  for (const r of RR.rejectionReasons()) {
    if (!r.checks.length) { assert.ok(r.trackingOnly, `${r.id} has no checks and is not marked tracked-only`); continue; }
    for (const c of r.checks) {
      if (corpus.includes(`"${c}"`) || corpus.includes(`\`${c}`) || corpus.includes(`'${c}'`) || dynamicUtility.has(c)) continue;
      missing.push(`${r.id}: ${c}`);
    }
  }
  assert.deepEqual(missing, []);
});
await check("every keyword is a valid expression; 'rejected in error' and 'other' have none (a person records them)", () => {
  for (const r of RR.rejectionReasons()) for (const k of r.keywords) new RegExp(k, "i");
  for (const id of ["permit.rejected-in-error", "permit.other", "utility.rejected-in-error", "utility.other"]) {
    assert.deepEqual(RR.rejectionReasonById(id)?.keywords, [], id);
  }
});

console.log("\nthe suggestion from the correction's own words");
await check("permit words suggest permit reasons", () => {
  assert.equal(RR.suggestRejectionReason("Provide a 36 inch fire access pathway from eave to ridge.", "permit"), "permit.fire-access");
  assert.equal(RR.suggestRejectionReason("Provide manufacturer spec sheets and UL listing for the inverter.", "permit"), "permit.equipment-listing");
  assert.equal(RR.suggestRejectionReason("Revisions shall be clouded with a delta in the title block.", "permit"), "permit.revision-format");
});
await check("interconnection words suggest utility reasons", () => {
  assert.equal(RR.suggestRejectionReason("The utility bill provided is illegible; upload a complete copy.", "utility"), "utility.bill");
  assert.equal(RR.suggestRejectionReason("Meter collar adapters are not accepted.", "utility"), "utility.interconnection-method");
});
await check("MUST EXCLUDE: words naming nothing, an empty text, and the other side's reasons", () => {
  assert.equal(RR.suggestRejectionReason("Thank you, see attached.", "permit"), "");
  assert.equal(RR.suggestRejectionReason("", "utility"), "");
  assert.ok(!RR.suggestRejectionReason("Provide a 36 inch fire access pathway.", "utility").startsWith("permit."));
  assert.equal(RR.sideForTrack("nem"), "utility");
  assert.equal(RR.sideForTrack("building"), "permit");
  assert.equal(RR.sideForTrack(""), "permit");
});

console.log("\nrecorded on the correction");
const db = await openDatabase();
const projectId = R.createProject(db, {
  owner: "Synthetic Owner", address: "925 N Example St", city: "Testville", state: "OR", zip: "97000",
  ahj: "City of Testville", utility: "Example Electric", dcKw: "6.0",
} as never).project.id;
await check("the migration added both columns", () => {
  const cols = db.query<{ name: string }>("PRAGMA table_info(corrections)").map((c) => c.name);
  assert.ok(cols.includes("rejection_reason") && cols.includes("rejection_reason_by"));
});
const added = R.addManualCorrection(db, projectId, "Provide a 36 inch fire access pathway from eave to ridge on the north array.").corrections[0];
await check("intake suggests a reason from the correction's words, recorded as by keywords", () => {
  assert.equal(added.rejectionReason, "permit.fire-access");
  assert.equal(added.rejectionReasonBy, "keywords");
  assert.match(added.rejectionReasonLabel, /fire/i);
});
await check("a person changes it (recorded with their name, audited), then clears it", () => {
  const set = R.setCorrectionRejectionReason(db, added.id, "permit.structural-detail", "reviewer@example.test");
  assert.equal(set.rejectionReason, "permit.structural-detail");
  assert.equal(set.rejectionReasonBy, "reviewer@example.test");
  const audit = db.query<{ action: string }>("SELECT action FROM audit_logs WHERE project_id = ? AND action = 'correction.rejection_reason_set'", [projectId]);
  assert.equal(audit.length, 1);
  const cleared = R.setCorrectionRejectionReason(db, added.id, "", "reviewer@example.test");
  assert.equal(cleared.rejectionReason, "");
  assert.equal(cleared.rejectionReasonBy, "");
});
await check("MUST EXCLUDE: an unknown reason is refused (400) and a missing correction is 404", () => {
  assert.throws(() => R.setCorrectionRejectionReason(db, added.id, "permit.made-up", "x"), (e: { status?: number }) => e.status === 400);
  assert.throws(() => R.setCorrectionRejectionReason(db, "no-such-correction", "permit.other", "x"), (e: { status?: number }) => e.status === 404);
});

console.log(`\n${passed} passed, ${failures} failed`);
if (failures) process.exit(1);
