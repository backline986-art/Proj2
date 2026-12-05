// ONE ANSWER TO "IS THIS DESIGN PRESCRIPTIVE?" — the path, the document list and the seal check (#487).
//
// A finding that takes a job off the prescriptive path used to change nothing else: the reviewer said
// "manufactured home on the prescriptive path", while the resolver still said prescriptive, the
// document list still asked for the prescriptive checklist, and the sealed-letter requirement stayed
// off. permitPath.designOffPrescriptiveReasons is now the resolver's design input; every consumer reads
// the resolver.
//
// WHAT ROUTES AND WHAT ONLY WARNS (measured before building; the counts are in the PR): only a SETTLED
// design fact routes the path: a structure-type field (the operator's intake answer, or the parser's
// own field) that states a manufactured home. A fact only READ from plan text does not: the deck-mount
// text reading sat on 21 of 57 stored first submissions agencies approved first time, so it stays a
// WARNING whose words say what follows once a person confirms it (and a person confirms it by setting
// the path or the structure type).
//
// Pinned here:
//   must pass    an Oregon roof job whose intake states a manufactured home resolves ENGINEERED; its
//                document list drops the prescriptive checklist and carries the sealed letter (an
//                ADVISORY: no cited rule holds the job for it, #510); the reviewer's manufactured-home
//                finding asks for the engineering's load path, not "you are on the prescriptive path";
//                the parser's own structure-type field routes the same way; outside a split
//                jurisdiction the standard review owes the sealed package too;
//   must exclude a site-built answer, an inferred-only manufactured home, a deck-mount TEXT reading and
//                a ground array do not move the path; a numeric screen breach next to the design
//                reason keeps the sealed letter a hard requirement (unchanged); an operator's explicit
//                "prescriptive" still decides; a deck mount with its listed capacity AND a sealed set
//                raises no deck-mount or seal finding;
//   kill         the issue's kill check: flip the fact back (site-built) and the path, the list and the
//                seal requirement all flip back.
//
// Every fixture is SYNTHETIC. No database, no LLM, no network.
//
// Run: npx tsx backend/test/prescriptiveOneAnswer.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import type { ProjectRecord, ReviewerFinding } from "../../shared/src/types";
import { designOffPrescriptiveReasons, resolvePermitPath, resolveStampRequirement } from "../src/permitPath";
import { requiredDocuments } from "../src/requiredDocuments";
import { evaluateDesignCodeFindings } from "../src/codeReviewRules";
import { buildReviewerReport } from "../src/reviewerEngine";

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

// A comp-shingle roof inside every Oregon prescriptive limit: the screen passes on its numbers.
const CLEAN = {
  mounting: "Roof mount", permitPath: "prescriptive", snow: "25", deadLoad: "3", roofRafterSpacing: "24",
  roofRafterSpan: "10", framingType: "Rafter", roofRafterSize: "2x6", wind: "C", windSpeed: "100",
  roofMaterial: "Composition shingle", roofLayers: "1", pvMicroMake: "Test Micro",
  planSetExtractedText: "SHEET: S-1 ATTACHMENT DETAIL: L-FOOT WITH (1) 5/16\" LAG SCREW INTO RAFTER, 2.5\" MIN EMBEDMENT, FLASHING. ROOF FRAMING: 2X6 RAFTERS @ 24\" O.C., SPAN 10'-0\". GROUND SNOW LOAD 25 PSF. WIND 100 MPH EXPOSURE C. SITE PLAN, ROOF PLAN, 36\" FIRE ACCESS PATHWAY.",
};
const project = (snapshot: Record<string, unknown>, state = "OR"): ProjectRecord => ({
  id: "prescriptive-one-answer", state, ahj: state === "OR" ? "City of Testport" : "Testville", utility: "Test Power",
  homeownerName: "Test Owner", projectAddress: "1 Test St", interconnectionMethod: "Load-side breaker",
  systemSizeDcKw: 6, parserSnapshot: { ...CLEAN, ...snapshot },
} as unknown as ProjectRecord);
// The Oregon application context: a separate building + electrical filing whose prescriptive path
// carries its checklist (the shape the checklist row exists for).
const APP = { permitStructure: "separate" as const, processFlags: { requiresSolarChecklist: true } };
const docs = (p: ProjectRecord) => requiredDocuments(p, { application: APP });
const docTypes = (p: ProjectRecord): string[] => docs(p).map((d) => d.docType);
const letter = (p: ProjectRecord) => docs(p).find((d) => d.docType === "structural_letter");
const ids = (fs: ReviewerFinding[]): string[] => fs.map((f) => f.id);
const MH = { structureTypeOverride: "manufactured" };

console.log("\n1. The baseline: a clean Oregon roof is prescriptive");
check("clean job: path prescriptive, no design reasons, checklist owed (blocking), no sealed letter", () => {
  const p = project({});
  assert.equal(resolvePermitPath(p).path, "prescriptive");
  assert.deepEqual(designOffPrescriptiveReasons(p), []);
  assert.equal(docs(p).find((d) => d.docType === "solar_checklist")?.blocking, true);
  assert.equal(letter(p), undefined);
});

console.log("\n2. A STATED manufactured home takes the job off the prescriptive path: path, list and seal follow");
check("MUST PASS: intake 'manufactured' -> path engineered (structural screen), basis names the manufactured home", () => {
  const r = resolvePermitPath(project(MH));
  assert.equal(r.path, "engineered");
  assert.equal(r.source, "structural-screen");
  assert.equal(r.designReasons?.length, 1);
  assert.equal(r.engineeredByDesignOnly, true);
  assert.match(r.basis.join(" "), /manufactured home/);
  assert.equal(r.needsEngineeredDocs, true);
});
check("MUST PASS: the document list drops the prescriptive checklist and carries the sealed letter as an ADVISORY", () => {
  const p = project(MH);
  assert.ok(!docTypes(p).includes("solar_checklist"), docTypes(p).join(","));
  assert.equal(letter(p)?.blocking, false);
  assert.match(letter(p)!.why, /design needs engineering/);
  const stamp = resolveStampRequirement(p);
  assert.equal(stamp.required, true);
  assert.equal(stamp.waivable, true);
});
check("MUST PASS: the reviewer's manufactured-home finding says the resolved path moved (plan set filed as prescriptive)", () => {
  const f = evaluateDesignCodeFindings(project(MH), null).find((x) => x.id === "city.struct.manufactured-home-prescriptive");
  assert.match(f!.message, /plan set files it as prescriptive/);
  assert.match(f!.message, /resolved permit path is engineered because of it/);
});
check("MUST PASS: with no prescriptive wording, the reviewer asks for the engineering's load path and names the engineered path", () => {
  const fs = evaluateDesignCodeFindings(project({ ...MH, permitPath: "" }), null);
  assert.ok(ids(fs).includes("city.struct.manufactured-home-load-path"), ids(fs).join(","));
  assert.ok(!ids(fs).includes("city.struct.manufactured-home-prescriptive"));
  assert.match(fs.find((f) => f.id === "city.struct.manufactured-home-load-path")!.message, /permit path is engineered because of it/);
});
check("MUST PASS: through buildReviewerReport the path finding is the engineered one and asks for the sealed docs", () => {
  const r = buildReviewerReport(project(MH));
  const f = r.findings.find((x) => x.id === "reviewer.permit-path.engineered");
  assert.equal(f?.severity, "warning");
  assert.match(f!.message, /PE-stamped plan set \+ structural engineering letter/);
});
check("MUST PASS: the parser's own structure-type field routes the same way", () => {
  assert.equal(resolvePermitPath(project({ structureType: "Manufactured home" })).path, "engineered");
});
check("MUST PASS: outside a split jurisdiction the standard review of a manufactured home owes the sealed package (advisory)", () => {
  const r = resolvePermitPath(project(MH, "WA"));
  assert.equal(r.standardReview, true);
  assert.equal(r.needsEngineeredDocs, true);
  assert.equal(r.engineeredByDesignOnly, true);
  assert.equal(resolveStampRequirement(project(MH, "WA")).waivable, true);
  const plain = resolvePermitPath(project({}, "WA"));
  assert.equal(plain.needsEngineeredDocs, false, "a plain WA roof is not asked for a stamp by this change");
});

console.log("\n3. The kill check: flip the fact back and all three flip back");
check("KILL: intake 'site-built' -> prescriptive, checklist back (blocking), no sealed letter, no design reason", () => {
  const p = project({ structureTypeOverride: "site-built" });
  assert.equal(resolvePermitPath(p).path, "prescriptive");
  assert.ok(docTypes(p).includes("solar_checklist"));
  assert.equal(letter(p), undefined);
  assert.equal(resolveStampRequirement(p).required, false);
});

console.log("\n4. What does NOT move the path");
check("MUST EXCLUDE: a manufactured home the TEXT only suggests stays prescriptive; its warning says what follows if confirmed", () => {
  const p = project({ structuralCalcText: "Structure: HUD manufactured home on piers." });
  assert.equal(resolvePermitPath(p).path, "prescriptive");
  const f = evaluateDesignCodeFindings(p, null).find((x) => x.id === "city.struct.manufactured-home-prescriptive");
  assert.equal(f?.severity, "warning");
  assert.match(f!.message, /If confirmed .* the permit path becomes engineered/);
});
const DECK = "SHEET: S-1 ATTACHMENT DETAIL: (2) WOOD SCREWS - PENETRATE INTO DECKING. GENERAL NOTE: ARRAY MOUNTED TO ROOF FRAMING. ROOF FRAMING: 2X6 RAFTERS @ 24\" O.C., SPAN 10'-0\". FLASHING. GROUND SNOW LOAD 25 PSF. WIND 100 MPH EXPOSURE C. SITE PLAN, ROOF PLAN, 36\" FIRE ACCESS PATHWAY.";
check("MUST EXCLUDE: a deck-mount TEXT reading does not move the path; its warning names the path consequence and the sealed engineering", () => {
  const p = project({ planSetExtractedText: DECK });
  assert.equal(resolvePermitPath(p).path, "prescriptive");
  const f = evaluateDesignCodeFindings(p, null).find((x) => x.id === "city.struct.deck-mount-basis-missing");
  assert.equal(f?.severity, "warning");
  assert.match(f!.message, /the design is not prescriptive: the engineered\/structural application and the engineer's sealed letter replace the prescriptive checklist/);
  assert.ok(f!.evidenceNeeded.some((e) => /sealed engineering/.test(e)));
});
check("MUST EXCLUDE: a deck mount with its listed capacity AND a sealed set raises no deck-mount and no seal finding", () => {
  const listed = DECK.replace("PENETRATE INTO DECKING.", "PENETRATE INTO DECKING. 15/32\" PLYWOOD SHEATHING. LISTED PULL-OUT CAPACITY 450 LBS PER MOUNT.");
  const fs = evaluateDesignCodeFindings(project({ planSetExtractedText: listed }), null, undefined, ["plan_set", "structural_letter"]);
  assert.ok(!ids(fs).includes("city.struct.deck-mount-basis-missing"), ids(fs).join(","));
  assert.ok(!ids(fs).some((i) => /stamped-engineering|seal/.test(i)), ids(fs).join(","));
});
check("MUST EXCLUDE: a framing-attached detail on a simple roof stays prescriptive with no structural finding about the path", () => {
  const fs = evaluateDesignCodeFindings(project({}), null);
  assert.equal(resolvePermitPath(project({})).path, "prescriptive");
  assert.ok(!ids(fs).some((i) => /manufactured|deck-mount|stamped-engineering/.test(i)), ids(fs).join(","));
});
check("MUST EXCLUDE: a ground array on a manufactured-home lot is not routed by the house", () => {
  assert.deepEqual(designOffPrescriptiveReasons(project({ ...MH, mounting: "Ground mount" })), []);
});
check("MUST EXCLUDE: an operator's explicit 'prescriptive' still decides (a person's choice), and the reviewer then says why it should not", () => {
  const p = project({ ...MH, permitPathOverride: "prescriptive" });
  assert.equal(resolvePermitPath(p).path, "prescriptive");
  assert.ok(ids(evaluateDesignCodeFindings(p, null)).includes("city.struct.manufactured-home-prescriptive"));
});
check("UNCHANGED: a numeric screen breach beside the design reason keeps the sealed letter a HARD requirement", () => {
  const p = project({ ...MH, snow: "80" });
  const r = resolvePermitPath(p);
  assert.equal(r.path, "engineered");
  assert.equal(r.engineeredByDesignOnly, false);
  assert.equal(resolveStampRequirement(p).waivable, false);
  assert.equal(letter(p)?.blocking, true);
});
check("UNCHANGED: a numeric screen breach alone is engineered with no design reasons", () => {
  const r = resolvePermitPath(project({ snow: "80" }));
  assert.equal(r.path, "engineered");
  assert.equal(r.designReasons, undefined, "absent, so a resolution with no design reason is byte-identical to before");
  assert.equal(r.engineeredByDesignOnly, undefined);
});
check("UNCHANGED: the jurisdiction's CONFIRMED any-size stamp rule still holds a stated manufactured home (never lowered to an advisory)", () => {
  const p = project(MH);
  const confirmed = resolveStampRequirement(p, { stampThresholdKwDc: 0, stampThresholdConfirmed: true, jurisdictionLabel: "City of Testport" });
  assert.equal(confirmed.required, true);
  assert.equal(confirmed.waivable, false);
  assert.equal(confirmed.source, "jurisdiction_threshold");
  const above = resolveStampRequirement(p, { stampThresholdKwDc: 5, stampThresholdConfirmed: true });
  assert.equal(above.waivable, false, "6 kW > a confirmed 5 kW threshold");
  assert.equal(requiredDocuments(p, { application: APP, stampThresholdKwDc: 0, stampThresholdConfirmed: true }).find((d) => d.docType === "structural_letter")?.blocking, true);
  // An UNCONFIRMED note beside it stays an advisory, and says the design reason.
  const note = resolveStampRequirement(p, { stampThresholdKwDc: 0 });
  assert.equal(note.waivable, true);
  assert.match(note.reason, /design needs engineering/);
});
check("MUST EXCLUDE: a stated manufactured home with a tile roof outside a split jurisdiction raises no outside-row stamp HOLD", () => {
  const fs = evaluateDesignCodeFindings(project({ ...MH, roofMaterial: "Concrete tile", tileAttachmentMethod: "tile hook" }, "WA"), null);
  assert.ok(!fs.some((f) => f.id === "city.struct.tile-stamped-engineering-missing"), ids(fs).join(","));
});

console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
