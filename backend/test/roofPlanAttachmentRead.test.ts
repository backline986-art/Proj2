// THE ROOF PLAN'S ATTACHMENTS, READ (#493).
//
// Agencies send plan sets back on the attachment layout: "revise the 48-inch attachment spacing on
// the roof plan to match the engineering letter's 17-39 inch limits", "the notes still say 4' o.c.",
// "identify whether the mount is deck-mount or rafter-mount", "modules shall not cover roof vents",
// "show the attachment points". The reviewer read none of these off the package.
//
// Every fixture is a SYNTHETIC string modelled on the general shape of those asks: no names,
// addresses, firms, seals or record numbers. Every MUST-PASS fails with its rule removed; every
// MUST-EXCLUDE is a real way an approved-first-time plan set could be misread.
//
// Run: npx tsx backend/test/roofPlanAttachmentRead.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import type { JurisdictionCodeProfile, ProjectRecord, ReviewerFinding } from "../../shared/src/types";
import { buildCodeContext } from "../src/codeProfiles";
import { evaluateDesignCodeFindings } from "../src/codeReviewRules";
import { classifyAttachmentSpacings, extractAttachmentSpacings, type DesignTextSource } from "../src/designCriteria";
import { visionMayRelax } from "../src/reviewerVision";

let failures = 0;
let passed = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); passed++; console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const project = (snapshot: Record<string, unknown>): ProjectRecord => ({
  id: "roof-plan-attachment-test",
  state: "WA",
  ahj: "City of Testfield",
  utility: "Test Power",
  homeownerName: "Test Owner",
  projectAddress: "1 Test St",
  interconnectionMethod: "Load-side breaker",
  parserSnapshot: { mounting: "Roof mount", ...snapshot },
} as unknown as ProjectRecord);

const profile = (over: Partial<JurisdictionCodeProfile> = {}): JurisdictionCodeProfile => ({
  key: "wa|city of testfield|unknown", state: "WA", ahj: "City of Testfield", confidence: "seeded",
  adoptedCodes: [{ code: "IRC", edition: "2021" }, { code: "NEC", edition: "2023" }],
  amendments: [], designCriteria: {}, prescriptive: {}, fireSetbacks: [], citations: [], updatedAt: "",
  researchedAt: "2026-09-01T00:00:00.000Z",
  ...over,
});
const ctx = buildCodeContext("WA", "City of Testfield", profile());
const run = (p: ProjectRecord, docs: DesignTextSource[] = []): ReviewerFinding[] => evaluateDesignCodeFindings(p, null, ctx, [], docs);
const get = (fs: ReviewerFinding[], id: string): ReviewerFinding | undefined => fs.find((f) => f.id === id);

// ---------------------------------------------------------------------------------------
// A. The plan's attachment spacing against a maximum the SAME package states.
// ---------------------------------------------------------------------------------------
const OVER_MAX = "city.struct.anchor-spacing-over-stated-max";

// A roof-plane schedule that pairs the framing spacing with the attachment spacing in brackets.
const PAIRED = "ROOF DESCRIPTION ROOF MODULE COUNT ARRAY TILT AZIMUTH RAFTERS SIZE RAFTERS SPACING (ATTACHMENT SPACING) #1 12 20° 180° 2\"X4\" 24\" OC (48\") ROOF #1 18\" FIRE SETBACK";
// An approved-style roof plan: 48" field spacing, and the ordinary edge-zone note.
const APPROVED_PLAN = "ROOF PLAN NEW PV ATTACHMENTS AT 4'-0\" O.C. N REV TEST NOTE :- ROOF ATTACHMENTS SHALL BE SPACED NO GREATER THAN 24 IN. OC IN ANY DIRECTION WHERE LOCATED WITHIN 3FT. OF A ROOF EDGE, HIP, EAVE OR RIDGE. VISIBLE LOCKABLE DISCONNECT";
const LETTER_17_39 = "STRUCTURAL ENGINEERING LETTER. THE EXISTING ROOF FRAMING IS ADEQUATE. MAXIMUM ATTACHMENT SPACING: 17\" TO 39\" FOR ALL ROOF ZONES. FASTEN EACH MOUNT WITH (2) 5/16\" LAGS.";

check("SPACING READER: a paired 'RAFTERS SPACING (ATTACHMENT SPACING)' schedule reads the bracketed 48, never the framing's 24", () => {
  assert.deepEqual(extractAttachmentSpacings(PAIRED).map((s) => s.inches), [48]);
});
check("SPACING READER: a paired schedule row with no bracketed value reads nothing (the o.c. value is the framing's)", () => {
  assert.deepEqual(extractAttachmentSpacings("RAFTERS SPACING (ATTACHMENT SPACING) #1 12 20° 180° 2\"X4\" 24\" OC ROOF #1").map((s) => s.inches), []);
});
check("SPACING READER: the edge-zone note is a zoned LIMIT; the 48 design spacing beside it is STATED and unzoned", () => {
  const got = classifyAttachmentSpacings(APPROVED_PLAN).map((s) => [s.inches, s.role, s.zoned]);
  assert.deepEqual(got, [[48, "stated", false], [24, "limit", true]]);
});
check("SPACING READER: an engineering letter's range '17\" TO 39\"' is a 39 limit, and 'for all roof zones' is not a zone qualifier", () => {
  const got = classifyAttachmentSpacings(LETTER_17_39).map((s) => [s.inches, s.role, s.zoned]);
  assert.deepEqual(got, [[39, "limit", false]]);
});
check("SPACING READER: a limit sentence does not make the NEXT sentence's design spacing a limit", () => {
  const got = classifyAttachmentSpacings("THE ALLOWABLE MOUNT SPACING IS 39 IN. PV ATTACHMENTS AT 48\" O.C.").map((s) => [s.inches, s.role]);
  assert.deepEqual(got, [[39, "limit"], [48, "stated"]]);
});

check("OVER-MAX MUST-PASS: roof plan 48\" o.c. vs the engineering letter's 17-39\" -> warning naming both numbers and sources", () => {
  const f = get(run(project({}), [
    { label: "Plan set", text: "ROOF PLAN PV ATTACHMENTS AT 4'-0\" O.C. (E) 2X6 RAFTERS @ 24\" O.C." },
    { label: "Engineer's letter", text: LETTER_17_39 },
  ]), OVER_MAX);
  assert.ok(f, "must fire");
  assert.equal(f!.severity, "warning");
  assert.match(f!.message, /48" o\.c\./);
  assert.match(f!.message, /39"/);
  assert.match(f!.message, /Engineer's letter/);
});
check("OVER-MAX MUST-PASS: the paired schedule's 48 against an unzoned 'NO GREATER THAN 32 IN.' note in the same set", () => {
  assert.ok(get(run(project({}), [{ label: "Plan set", text: `${PAIRED} GENERAL NOTES: ATTACHMENTS SHALL BE SPACED NO GREATER THAN 32 IN. O.C.` }]), OVER_MAX));
});
check("OVER-MAX: vision may never relax it (a measured comparison), and its words keep it off the attachment topic", () => {
  const f = get(run(project({}), [{ label: "Plan set", text: "PV ATTACHMENTS AT 48\" O.C." }, { label: "Engineer's letter", text: LETTER_17_39 }]), OVER_MAX)!;
  assert.equal(visionMayRelax(f), false);
});
check("OVER-MAX MUST-EXCLUDE: the approved-style plan (48\" field + 24\" within 3 ft of edges) raises nothing", () => {
  assert.equal(get(run(project({ planSetExtractedText: APPROVED_PLAN })), OVER_MAX), undefined);
});
check("OVER-MAX MUST-EXCLUDE: the plan's spacing is within the letter's maximum", () => {
  assert.equal(get(run(project({}), [{ label: "Plan set", text: "PV ATTACHMENTS AT 32\" O.C." }, { label: "Engineer's letter", text: LETTER_17_39 }]), OVER_MAX), undefined);
});
check("OVER-MAX MUST-EXCLUDE: a maker's cut sheet span table is not the package's limit", () => {
  assert.equal(get(run(project({}), [
    { label: "Plan set", text: "PV ATTACHMENTS AT 48\" O.C." },
    { label: "Racking spec sheet", text: "MAXIMUM ATTACHMENT SPACING 32 IN. EXPOSURE C 110 MPH 30 PSF SNOW" },
  ]), OVER_MAX), undefined);
});
check("OVER-MAX MUST-EXCLUDE: a lone reading (only a limit, or only a spacing) compares nothing", () => {
  assert.equal(get(run(project({}), [{ label: "Engineer's letter", text: LETTER_17_39 }]), OVER_MAX), undefined);
  assert.equal(get(run(project({}), [{ label: "Plan set", text: "PV ATTACHMENTS AT 72\" O.C." }]), OVER_MAX), undefined);
});
check("OVER-MAX MUST-EXCLUDE: the parser's commentary quoting a limit is not the package's words", () => {
  assert.equal(get(run(project({ planSetExtractedText: "PV ATTACHMENTS AT 48\" O.C.", reviewFlags: "Max attachment spacing 24 in per the AHJ" })), OVER_MAX), undefined);
});
check("OVER-MAX MUST-EXCLUDE: a ground mount has no roof attachments to compare", () => {
  assert.equal(get(run(project({ mounting: "Ground mount" }), [{ label: "Plan set", text: "PV ATTACHMENTS AT 48\" O.C." }, { label: "Engineer's letter", text: LETTER_17_39 }]), OVER_MAX), undefined);
});

console.log(`\n${passed} passed, ${failures} failed, of ${passed + failures} roof-plan attachment checks`);
if (failures) process.exit(1);
