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
import type { JurisdictionCodeProfile, ProjectRecord, ReviewerFinding, ReviewerVisionVerdict, RoofPlanAttachmentRead } from "../../shared/src/types";
import { loadPolicyTable, resolvePolicyRow } from "../src/checkPolicy";
import { buildCodeContext } from "../src/codeProfiles";
import { evaluateDesignCodeFindings } from "../src/codeReviewRules";
import { classifyAttachmentSpacings, extractAttachmentSpacings, type DesignTextSource } from "../src/designCriteria";
import { visionMayRelax } from "../src/reviewerVision";
import { buildReviewerReport } from "../src/reviewerEngine";
import {
  applyRoofPlanRead,
  attachmentPlanElsewhere,
  ATTACHMENTS_NOT_ON_FRAMING_ID,
  OBSTRUCTION_UNDER_MODULES_ID,
  parseRoofPlanRead,
  ROOF_PLAN_SHAPE_UNDER_MODULES_ID,
  ROOF_PLAN_UNREAD_ID,
} from "../src/roofPlanRead";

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
const PAIRED = "ROOF SCHEDULE PLANE PITCH AZIMUTH RAFTER SIZE RAFTER SPACING (ATTACHMENT SPACING) #2 22° 170° 2\"X6\" 16\" OC (64\") PLANE #2 36\" PATHWAY";
// An approved-style roof plan: 64" field spacing, and an ordinary edge-zone note whose "IN." and "FT."
// must not end the clause before the zone words.
const APPROVED_PLAN = "ROOF PLAN ARRAY ATTACHMENTS AT 5'-4\" O.C. SHEET A NOTE: ATTACHMENTS ARE TO BE SPACED NOT MORE THAN 16 IN. OC EACH WAY WHERE PLACED WITHIN 4FT. OF ANY ROOF EDGE OR RIDGE. SERVICE PANEL";
const LETTER_17_39 = "STRUCTURAL ENGINEERING LETTER. THE EXISTING ROOF FRAMING IS ADEQUATE. MAXIMUM ATTACHMENT SPACING: 17\" TO 39\" FOR ALL ROOF ZONES. FASTEN EACH MOUNT WITH (2) 5/16\" LAGS.";

check("SPACING READER: a paired 'RAFTER SPACING (ATTACHMENT SPACING)' schedule reads the bracketed 64, never the framing's 16", () => {
  assert.deepEqual(extractAttachmentSpacings(PAIRED).map((s) => s.inches), [64]);
});
check("SPACING READER: a paired schedule row with no bracketed value reads nothing (the o.c. value is the framing's)", () => {
  assert.deepEqual(extractAttachmentSpacings("RAFTER SPACING (ATTACHMENT SPACING) #2 22° 170° 2\"X6\" 16\" OC PLANE #2").map((s) => s.inches), []);
});
check("SPACING READER: the edge-zone note is a zoned LIMIT; the 64 design spacing beside it is STATED and unzoned", () => {
  const got = classifyAttachmentSpacings(APPROVED_PLAN).map((s) => [s.inches, s.role, s.zoned]);
  assert.deepEqual(got, [[64, "stated", false], [16, "limit", true]]);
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
check("OVER-MAX MUST-PASS: the paired schedule's 64 against an unzoned 'NO GREATER THAN 32 IN.' note in the same set", () => {
  assert.ok(get(run(project({}), [{ label: "Plan set", text: `${PAIRED} GENERAL NOTES: ATTACHMENTS SHALL BE SPACED NO GREATER THAN 32 IN. O.C.` }]), OVER_MAX));
});
check("OVER-MAX: vision may never relax it (a measured comparison), and its words keep it off the attachment topic", () => {
  const f = get(run(project({}), [{ label: "Plan set", text: "PV ATTACHMENTS AT 48\" O.C." }, { label: "Engineer's letter", text: LETTER_17_39 }]), OVER_MAX)!;
  assert.equal(visionMayRelax(f), false);
});
check("OVER-MAX MUST-EXCLUDE: the approved-style plan (64\" field + 16\" within 4 ft of edges) raises nothing", () => {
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

// ---------------------------------------------------------------------------------------
// E. The roof plan DRAWING, read by vision: obstructions under modules, attachments on framing.
// ---------------------------------------------------------------------------------------
const verdict = (read: Partial<RoofPlanAttachmentRead & { attachmentPlanElsewhere: boolean }> | null, confidence: "high" | "medium" | "low" = "high", checked = true): ReviewerVisionVerdict => ({
  checked, present: true, confidence, page: 3, observed: "synthetic observation", note: "Vision read the roof plan drawing (page 3)",
  ...(read ? { roofPlanRead: { obstructionsUnderModules: [], unlabelledShapesUnderModules: 0, attachmentsDrawn: true, framingDrawn: true, attachmentPlanElsewhere: false, ...read } as RoofPlanAttachmentRead } : {}),
});
const unreadFinding = (): ReviewerFinding => get(run(project({ planSetExtractedText: "PV-2 ROOF PLAN" })), ROOF_PLAN_UNREAD_ID)!;
const ids = (fs: ReviewerFinding[]) => fs.map((f) => `${f.id}:${f.severity}`);
const MISSING_WORDS = /not (?:on|in|shown on) the plans|missing from the plans|plans do not show/i;

check("ROOF PLAN: the text engine raises the 'not yet read' callout on a roof-mounted array, and only there", () => {
  const f = unreadFinding();
  assert.ok(f, "must be raised");
  assert.equal(f.severity, "callout");
  assert.equal(get(run(project({ mounting: "Ground mount" })), ROOF_PLAN_UNREAD_ID), undefined);
});
check("ROOF PLAN: after the full reviewer engine, the 'not yet read' callout never reads as verified evidence", () => {
  const f = buildReviewerReport(project({ planSetExtractedText: "PV-2 ROOF PLAN ATTACHMENT DETAIL FLASHING" }), {}).findings.find((x) => x.id === ROOF_PLAN_UNREAD_ID)!;
  assert.ok(f, "raised through the engine");
  assert.notEqual(f.evidenceStatus, "verified");
});
check("ROOF PLAN MUST-PASS: a vent drawn inside a module outline -> ONE note (callout) naming the vent and the page", () => {
  const out = applyRoofPlanRead(unreadFinding(), verdict({ obstructionsUnderModules: ["PLUMBING VENT"] }));
  const hits = out.filter((f) => f.id === OBSTRUCTION_UNDER_MODULES_ID);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].severity, "callout", "a note until the check is scored on held-out data");
  assert.match(hits[0].message, /PLUMBING VENT/);
  assert.match(hits[0].message, /page 3/);
  assert.ok(!out.some((f) => f.id === ROOF_PLAN_UNREAD_ID), "a full read replaces the callout");
});
check("ROOF PLAN MUST-PASS: attachment dots with no framing lines -> 'attachment points not shown against framing'", () => {
  const out = applyRoofPlanRead(unreadFinding(), verdict({ attachmentsDrawn: true, framingDrawn: false }));
  const f = out.find((x) => x.id === ATTACHMENTS_NOT_ON_FRAMING_ID);
  assert.equal(f?.severity, "warning");
  assert.equal(f?.title, "Attachment points not shown against framing");
});
check("ROOF PLAN MUST-EXCLUDE: a sheet that draws NO attachment points is 'could not be read for attachment points', never a warning on an absence", () => {
  const out = applyRoofPlanRead(unreadFinding(), verdict({ attachmentsDrawn: false, framingDrawn: null }));
  assert.deepEqual(ids(out), [`${ROOF_PLAN_UNREAD_ID}:callout`]);
  assert.match(out[0].title, /could not be read for attachment points/);
  assert.doesNotMatch(out[0].message, MISSING_WORDS);
});
check("ROOF PLAN: an unlabelled shape under the array is a question (callout), never a warning", () => {
  const out = applyRoofPlanRead(unreadFinding(), verdict({ unlabelledShapesUnderModules: 1 }));
  assert.deepEqual(ids(out), [`${ROOF_PLAN_SHAPE_UNDER_MODULES_ID}:callout`]);
});
check("ROOF PLAN MUST-EXCLUDE: obstructions clear of the array and attachments on framing raise nothing above a callout", () => {
  const out = applyRoofPlanRead(unreadFinding(), verdict({}));
  assert.deepEqual(ids(out), [`${ROOF_PLAN_UNREAD_ID}:callout`]);
  assert.match(out[0].title, /read/);
});
check("ROOF PLAN MUST-EXCLUDE: dots without rafters on the roof plan, with an enlarged attachment plan on another sheet", () => {
  const out = applyRoofPlanRead(unreadFinding(), verdict({ attachmentsDrawn: true, framingDrawn: false, attachmentPlanElsewhere: true }));
  assert.ok(!out.some((f) => f.id === ATTACHMENTS_NOT_ON_FRAMING_ID));
  assert.ok(!out.some((f) => f.severity === "warning" || f.severity === "blocker"));
});
check("ROOF PLAN MUST-EXCLUDE: a LOW-confidence read of a vent stays the callout, worded 'could not be read', never 'not on the plans'", () => {
  const out = applyRoofPlanRead(unreadFinding(), verdict({ obstructionsUnderModules: ["VENT"], attachmentsDrawn: true, framingDrawn: false }, "low"));
  assert.deepEqual(ids(out), [`${ROOF_PLAN_UNREAD_ID}:callout`]);
  assert.match(out[0].message, /could not be read/);
  assert.doesNotMatch(out[0].message, MISSING_WORDS);
});
check("ROOF PLAN MUST-EXCLUDE: unread fields (null) are 'could not be read', and a failed call is too", () => {
  const nulls = applyRoofPlanRead(unreadFinding(), verdict({ obstructionsUnderModules: null, attachmentsDrawn: null, framingDrawn: null }));
  assert.deepEqual(ids(nulls), [`${ROOF_PLAN_UNREAD_ID}:callout`]);
  assert.match(nulls[0].title, /could not be read/);
  const failed = applyRoofPlanRead(unreadFinding(), { checked: false, present: false, confidence: "low", page: 3, observed: "", note: "Vision call failed: timeout" });
  assert.deepEqual(ids(failed), [`${ROOF_PLAN_UNREAD_ID}:callout`]);
  assert.match(failed[0].message, /could not be read/);
  for (const f of [...nulls, ...failed]) assert.doesNotMatch(f.message, MISSING_WORDS);
});
check("ROOF PLAN MUST-EXCLUDE: a vent read but attachments unread -> the vent note AND the callout for what was not read", () => {
  const out = applyRoofPlanRead(unreadFinding(), verdict({ obstructionsUnderModules: ["SKYLIGHT"], attachmentsDrawn: null, framingDrawn: null }));
  assert.deepEqual(ids(out).sort(), [`${OBSTRUCTION_UNDER_MODULES_ID}:callout`, `${ROOF_PLAN_UNREAD_ID}:callout`].sort());
  assert.match(out.find((f) => f.id === ROOF_PLAN_UNREAD_ID)!.title, /could not be read for attachment points/);
});
check("ROOF PLAN: the model's JSON is shaped tri-state; a sheet it says is not a roof plan answers nothing", () => {
  const notPlan = parseRoofPlanRead({ isRoofPlan: false, obstructionsUnderModules: ["VENT"], attachmentsDrawn: true, framingDrawn: false }, false);
  assert.deepEqual([notPlan.obstructionsUnderModules, notPlan.attachmentsDrawn, notPlan.framingDrawn], [null, null, null]);
  const junk = parseRoofPlanRead({ obstructionsUnderModules: "vent", attachmentsDrawn: "yes", framingDrawn: false, unlabelledShapesUnderModules: -1 }, false);
  assert.deepEqual([junk.obstructionsUnderModules, junk.attachmentsDrawn, junk.framingDrawn, junk.unlabelledShapesUnderModules], [null, null, null, null]);
});
check("ROOF PLAN: another sheet titled as an attachment / framing plan is found from the page text; the read page itself is not", () => {
  assert.equal(attachmentPlanElsewhere(["PV-1 SITE PLAN", "PV-2 ROOF PLAN", "S-1 ENLARGED ATTACHMENT PLAN"], 2), true);
  assert.equal(attachmentPlanElsewhere(["PV-1 SITE PLAN", "PV-2 ROOF PLAN WITH ATTACHMENT LAYOUT"], 2), false);
  assert.equal(attachmentPlanElsewhere(["PV-1 SITE PLAN", "PV-2 ROOF PLAN", "S-1 ATTACHMENT DETAIL"], 2), true, "an attachment detail sheet shows them at larger scale");
  assert.equal(attachmentPlanElsewhere(["PV-1 SITE PLAN", "PV-2 ROOF PLAN", "S-1 DETAIL 2 ENLARGED VIEW"], 2), true);
  assert.equal(attachmentPlanElsewhere(["PV-1 SITE PLAN", "PV-2 ROOF PLAN", "E-1 SINGLE LINE DIAGRAM"], 2), false);
});
check("ROOF PLAN: the read's warnings are measured (vision's 'is it on the sheet?' never relaxes them)", () => {
  for (const id of [OBSTRUCTION_UNDER_MODULES_ID, ATTACHMENTS_NOT_ON_FRAMING_ID]) assert.equal(visionMayRelax({ id } as ReviewerFinding), false, id);
});

// THE LEVEL IS THE CHECK-POLICY ROW'S. The roof-plan read mints its findings AFTER the live check policy
// runs (repository: withPolicyLive, then the vision verdicts), so the table cannot lower them; the level
// is set in roofPlanRead.ts. These read the REAL reference-check-policy.json, so the table and the code
// cannot drift apart: the obstruction check is a note there until it is scored on held-out data.
{
  const LIVE: Record<string, string> = { hold: "blocker", warn: "warning", note: "callout" };
  const table = loadPolicyTable();
  const emitted = (id: string): string | undefined => applyRoofPlanRead(unreadFinding(), verdict({
    obstructionsUnderModules: ["ROOF VENT"], attachmentsDrawn: true, framingDrawn: false, unlabelledShapesUnderModules: 1,
  })).find((f) => f.id === id)?.severity;
  check("ROOF PLAN POLICY MUST-PASS: the obstruction row is a note in the real table, and the read emits it as a callout", () => {
    assert.equal(resolvePolicyRow(OBSTRUCTION_UNDER_MODULES_ID, table)?.defaultSeverity, "note");
    assert.equal(emitted(OBSTRUCTION_UNDER_MODULES_ID), "callout");
  });
  check("ROOF PLAN POLICY MUST-EXCLUDE: 'attachments not shown against framing' is still a warning, in the table and as emitted", () => {
    assert.equal(resolvePolicyRow(ATTACHMENTS_NOT_ON_FRAMING_ID, table)?.defaultSeverity, "warn");
    assert.equal(emitted(ATTACHMENTS_NOT_ON_FRAMING_ID), "warning");
  });
  check("ROOF PLAN POLICY: every finding the read can mint is emitted at exactly its row's level", () => {
    for (const id of [OBSTRUCTION_UNDER_MODULES_ID, ATTACHMENTS_NOT_ON_FRAMING_ID, ROOF_PLAN_SHAPE_UNDER_MODULES_ID]) {
      const row = resolvePolicyRow(id, table);
      assert.ok(row, `${id} has a row in reference-check-policy.json`);
      assert.equal(emitted(id), LIVE[row.defaultSeverity], `${id}: the table says ${row.defaultSeverity}`);
    }
  });
}

console.log(`\n${passed} passed, ${failures} failed, of ${passed + failures} roof-plan attachment checks`);
if (failures) process.exit(1);
