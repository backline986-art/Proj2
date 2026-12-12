import fs from "node:fs";
import crypto from "node:crypto";
import type { LLMProvider, ReviewerFinding, ReviewerReport, ReviewerVisionVerdict } from "../../shared/src/types";
import type { AppDb } from "./db";
import { topicForFinding } from "./reviewerEngine";
import { StubLLMProvider } from "./llm";
import { findPlanSetPdf, renderPdfPageForVision, selectTopPagesForTopic } from "./pageImages";
import { hasUsableTextLayer } from "./outlinedTextPages";
import { extractPdfPages } from "./batchImport";
import type { EvidenceTopic } from "./projectEvidence";
import { applyRoofPlanMeasurement, FIRE_PATHWAY_BELOW_ID, FIRE_PATHWAY_UNMEASURED_ID } from "./designCriteria";
import { FIRE_EERO_OBSTRUCTED_ID } from "./fireAccess";
import { AMENDMENT_NOT_MET_ID } from "./amendmentChecks";
import { PRIOR_CORRECTION_ID } from "./ahjReviewRules";
import { PRECEDENT_DEPARTURE_ID } from "./permitPrecedents";
import { WIRE_TABLE_FINDING_IDS } from "./wireTableArithmetic";
import { BRANCH_COUNTS_FINDING_ID } from "./branchCounts";
import { ESS_MEASURED_FINDING_IDS } from "./essReview";
import { applyRoofPlanRead, attachmentPlanElsewhere, parseRoofPlanRead, ROOF_PLAN_READ_FINDING_IDS, ROOF_PLAN_UNREAD_ID, roofPlanReadPrompt, roofPlanReadQuestion } from "./roofPlanRead";
import { LETTER_PLAN_SET_FINDING_IDS } from "./letterPlanSet";
import { nowIso } from "./time";
import { redactSecretValues } from "../../shared/src/portalSafety";
import { DESIGN_NOTE_SOURCES } from "../../shared/src/exportLimiting";
import { printedKindsNotSaved, printedSecretKindsInWords, printedSecretValues, projectSecretValuesById, redactPrintedSecretIds, statedNonSecretNumbers, unheldPrintedSecretKinds } from "./projectSecrets";
import { visionSheetGate, type VisionSheetGate } from "./visionSheetGate";

// ---------------------------------------------------------------------------
// AHJ Reviewer Gate — vision verification pass.
//
// The base reviewer report is built from PARSED TEXT only, so a clearly-drawn
// SLD whose text didn't OCR cleanly gets flagged "weak/missing" (false positive).
// This opt-in pass renders the actual plan-set sheet behind such a finding and
// asks Claude vision whether the required items are present, then upgrades the
// finding's evidence status (and clears a finding it confirms on a cited page,
// #516) when vision confirms it. Verdicts are cached per plan-set
// version to control cost. The pass NEVER turns a non-issue into a blocker — it
// only ADDS evidence and can relax a text-derived finding it confirms on the
// sheet; a human still does the final review at the final-submit preview gate.
// ---------------------------------------------------------------------------

// Topics that live on the plan set (worth a vision look). Utility/account/owner
// topics are not on the plan sheets, so we skip them here.
const PLAN_TOPICS: Set<EvidenceTopic> = new Set<EvidenceTopic>([
  "sld",
  "siteRoofPlan",
  "firePathway",
  "roofFraming",
  "rackingAttachment",
  "structuralLoads",
  "rapidShutdown",
  "labels",
  "inverterSettings",
  "batteryMode",
]);

const MAX_VISION_CHECKS = 8; // hard cap per run to bound cost/latency

function sourceSig(pdfPath: string): string {
  try {
    const stat = fs.statSync(pdfPath);
    return crypto.createHash("sha1").update(`${pdfPath}:${Math.round(stat.mtimeMs)}:${stat.size}`).digest("hex").slice(0, 16);
  } catch {
    return "nofile";
  }
}

/** WHICH PLAN SET THE GATE JUDGES, AS ONE ANSWER: the PDF findPlanSetPdf picks and its signature
 *  (path, mtime, size), the key the vision cache is stored under. A blocker override (#640) is bound
 *  to it too, so "the plan set the person saw" and "the plan set a verdict answered" never disagree.
 *  "none" when no plan-set PDF is on file. */
export function planSetIdentity(db: AppDb, projectId: string): string {
  const pdfPath = findPlanSetPdf(db, projectId);
  return pdfPath ? sourceSig(pdfPath) : "none";
}

function readCache(db: AppDb, projectId: string, findingId: string, sig: string, writtenBefore?: string, secretsOf?: () => string[] | null): ReviewerVisionVerdict | null {
  // writtenBefore: a verdict cached at or after that instant is no verdict (the gate as of an
  // approval, #226). A verdict re-written since then carries the new created_at and is excluded too.
  const row = writtenBefore === undefined
    ? db.get<{ verdict: string }>(
      "SELECT verdict FROM reviewer_vision_cache WHERE project_id = ? AND finding_id = ? AND source_sig = ?",
      [projectId, findingId, sig],
    )
    : db.get<{ verdict: string }>(
      "SELECT verdict FROM reviewer_vision_cache WHERE project_id = ? AND finding_id = ? AND source_sig = ? AND created_at < ?",
      [projectId, findingId, sig, writtenBefore],
    );
  if (!row) return null;
  let verdict: ReviewerVisionVerdict;
  try {
    verdict = JSON.parse(row.verdict) as ReviewerVisionVerdict;
  } catch {
    return null;
  }
  // #622: a row cached before writes were scrubbed (or before an id became known) is scrubbed on the
  // way out too, with what the project holds NOW; nothing is written back (reads write nothing). The
  // project's values unreadable: the verdict still counts, but its words are not shown (fails closed).
  const secrets = (secretsOf ?? lazySecrets(db, projectId))();
  if (secrets === null) return { ...verdict, observed: "", note: CACHE_TEXT_WITHHELD };
  return scrubVisionVerdict(verdict, secrets);
}

const CACHE_TEXT_WITHHELD = "Vision checked this sheet; its words are not shown because the project's account and meter numbers could not be read to keep them out (rule 2).";
/** The project's values, read at most once by whoever holds the getter (one gate read asks the
 *  cache once per finding). */
function lazySecrets(db: AppDb, projectId: string): () => string[] | null {
  let read = false;
  let secrets: string[] | null = null;
  return () => {
    if (!read) { secrets = projectSecretValuesById(db, projectId); read = true; }
    return secrets;
  };
}

/** RULE 2 FOR THE STORED ANSWER (#622): the vision model's own words (observed, note) can quote what
 *  it read off a sheet. Scrubbed with every secret the project holds (projectSecretValuesById: the saved
 *  ones and every id its own text prints) and then by the shared predicate, BEFORE it is cached or
 *  shown — the pass scrubs the verdict it returns the same way, so the first view and the cached one
 *  match. The measured numbers (inches) are not text and stay. */
export function scrubVisionVerdict(verdict: ReviewerVisionVerdict, secrets: readonly string[]): ReviewerVisionVerdict {
  const scrub = (t: string) => (t ? redactPrintedSecretIds(redactSecretValues(t, secrets)) : t);
  const observed = scrub(verdict.observed);
  const note = scrub(verdict.note);
  return observed === verdict.observed && note === verdict.note ? verdict : { ...verdict, observed, note };
}

function writeCache(db: AppDb, projectId: string, findingId: string, sig: string, raw: ReviewerVisionVerdict): void {
  const verdict = scrubVisionVerdict(raw, projectSecretValuesById(db, projectId) ?? []);
  db.run(
    `INSERT INTO reviewer_vision_cache (project_id, finding_id, source_sig, verdict, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(project_id, finding_id, source_sig) DO UPDATE SET verdict = excluded.verdict, created_at = excluded.created_at`,
    [projectId, findingId, sig, JSON.stringify(verdict), nowIso()],
  );
}

// Findings worth a vision look: any warning/blocker on a plan-set topic. We run
// vision even when text evidence is already "verified" — a code rule (e.g. the
// 705.12 load-side calc) raises a warning regardless of whether the SLD was
// found, so "verified text" doesn't mean the SPECIFIC required items are on the
// sheet. Vision confirms the items and can relax the warning. (We never escalate.)
// VISION ANSWERS "IS IT ON THE SHEET?" — THE WRONG QUESTION FOR A MEASURED FAILURE.
//
// Relaxing a finding because vision can see the evidence is sound when the finding says the
// evidence was not FOUND: that is a parser blind spot, and a look at the page settles it.
// It is wrong when the finding reports a COMPUTED result. topicForFinding maps
// city.elec.load-side-over-120 to "sld" — its title contains "load-side" — so a
// high-confidence "the SLD is on the sheet" verdict downgraded a real NEC 705.12 violation
// (200A main + 50A PV on a 200A bus = 250A against a 240A allowance) from blocker to a
// non-blocking callout reading "Vision-verified on the plan set". Vision confirmed the
// calculation is PRESENT; it never said the calculation PASSES. (That rule is retired; its
// busbar arithmetic is city.elec.sizing-busbar-120 now, listed below with the sizing ids, #153.)
//
// Skipping these also saves the vision call, since there was never an answer worth buying.
// The ids are pinned by a test that also asserts each is still produced by the engine — a
// hardcoded set like this otherwise rots silently the first time a rule is renamed.
export const MEASURED_FINDING_IDS: ReadonlySet<string> = new Set([
  "city.elec.dc-size-mismatch",     // module count x wattage vs declared DC size
  "city.elec.ac-size-mismatch",     // inverter count x output vs declared AC size
  "city.elec.interconnection-ambiguous",    // the design names two sides; a photo cannot pick
  "city.elec.interconnection-unclassified", // seeing an SLD does not classify the method
  // Design criteria compared for VALUE (designCriteria.ts): two documents disagree, a stated
  // value is below the jurisdiction's, the jurisdiction's value is not on file, the printed code
  // editions differ. A sheet image showing a wind speed does not make it the right one — and
  // one title word ("wind", "snow") would map these to structuralLoads.
  "city.struct.design-criteria-conflict",
  "city.struct.design-criteria-below-ahj",
  "city.struct.design-criteria-unknown",
  "city.code.basis-mismatch",
  "city.code.basis-unverified",
  // The stated Pg against the state minimum for the permit path (Oregon: 36 / 25 psf) is arithmetic.
  "city.struct.ground-snow-below-state-minimum",
  "city.struct.anchor-spacing-exceeds-ahj", // 48" o.c. > the jurisdiction's 24" is arithmetic
  // The plan's spacing against a maximum the same package states (#493): a comparison of two
  // statements. A sheet showing an attachment layout does not make 48" fit under 39".
  "city.struct.anchor-spacing-over-stated-max",
  // The stated Vult against the prescriptive path's cap for the stated exposure is arithmetic too
  // (issue #111); a sheet showing a wind note cannot say the speed is within the cap.
  "city.struct.wind-exceeds-prescriptive-cap",
  // The plan's weight table against its own numbers and the bound module data sheet (#448,
  // planLoadTable.ts): a sheet showing the table shows it is there, never that its numbers add up.
  "city.struct.module-weight-mismatch",
  "city.struct.load-table-math",
  "city.struct.load-table-ballast-missing",
  // The listings check reads the whole package text (cut sheets included). An image showing a
  // UL mark on one sheet is not the module AND racking listing it asks for.
  "city.plan.ul-listings-missing",
  // Electrical sizing recomputed from the SLD's own values (electricalSizing.ts, #144): busbar,
  // OCPD vs 1.25 x output current and vs the corrected conductor ampacity, 690.7 string voltage,
  // voltage drop. A picture of the SLD shows the calc is there, never that it passes — and the
  // inputs-missing callout is answered by values in the recompute, not by a sheet being visible.
  "city.elec.sizing-busbar-120",
  "city.elec.sizing-ocpd-under-125",
  "city.elec.sizing-ocpd-over-ampacity",
  "city.elec.sizing-string-voc",
  "city.elec.sizing-voltage-drop",
  "city.elec.sizing-inputs-missing",
  // The wire table's own arithmetic, tag by tag (wireTableArithmetic.ts, #334): EGC vs 250.122,
  // the supply-side bonding jumper, ampacity vs OCPD, raceway fill, load center spaces. A picture of
  // the table shows it is there, never that its numbers add up.
  ...WIRE_TABLE_FINDING_IDS,
  // The one-line's branch labels against each other and the equipment total (branchCounts.ts, #486):
  // a picture of the one-line shows the labels are there, never that they add up.
  BRANCH_COUNTS_FINDING_ID,
  // A stated (or vision-measured) pathway width / ridge setback against the required one is
  // arithmetic (issue #142). A sheet showing a pathway does not make it wide enough.
  FIRE_PATHWAY_BELOW_ID,
  // Modules the plan places below an emergency escape and rescue opening (draft 08, fireAccess.ts):
  // a sheet showing the opening does not move the array off the roof below it.
  FIRE_EERO_OBSTRUCTED_ID,
  // A classified local amendment compared with the plan's stated value or wording (#145): a sheet
  // showing a snow note or a placard does not make the value meet the amendment.
  AMENDMENT_NOT_MET_ID,
  // An approved review rule from this AHJ's earlier correction compared with the plan's stated
  // value or wording (#146) — the same measured comparison. (Its "unconfirmed" twin is absence, so
  // vision may relax that one.)
  PRIOR_CORRECTION_ID,
  // The plan's product against what issued permits in this AHJ carried (#147) is a comparison of
  // recorded values; a sheet showing an attachment detail cannot say it is the accepted one (and
  // "attachment" in its title would map it to rackingAttachment).
  PRECEDENT_DEPARTURE_ID,
  // A stated battery fact against an ESS rule (essReview.ts, review-audit draft 05): kWh per unit and
  // by location, a habitable-room location, spacing, distance to doors and windows. A sheet showing
  // the battery does not make it small enough or far enough away. (Its "detail not shown" twin is
  // absence, so vision may relax that one.)
  ...ESS_MEASURED_FINDING_IDS,
  // What the roof plan DRAWS under the modules and the attachment points (roofPlanRead.ts, #493): a
  // reading of the drawing, already made by vision. "Is it on the sheet?" must not relax it.
  ...ROOF_PLAN_READ_FINDING_IDS,
  // The engineer's letter against the plan set (letterPlanSet.ts, #447): plan date / revision, module
  // count, brand, site address. A sheet image cannot reconcile two documents, and "site" / "racking"
  // in their titles would map them to plan topics.
  ...LETTER_PLAN_SET_FINDING_IDS,
]);

/** False when the finding reports a measured result rather than missing evidence. */
export function visionMayRelax(finding: ReviewerFinding): boolean {
  return !MEASURED_FINDING_IDS.has(finding.id);
}

function needsVision(finding: ReviewerFinding): EvidenceTopic | null {
  if (finding.severity !== "warning" && finding.severity !== "blocker") return null;
  if (!visionMayRelax(finding)) return null;
  const topic = topicForFinding(finding);
  if (!topic || !PLAN_TOPICS.has(topic)) return null;
  return topic;
}

// RULE 2 AT THE VISION DOOR. A finding's text quotes the plan set, and a quote can carry the meter
// or account number: a label on the line above its digits ("UTILITY METER NO." / "80 000 1234") puts
// the digits at the head of an evidence excerpt, which lands in evidenceNeeded (#260 review). The
// prompt is scrubbed with the project's own secrets before it is sent. The question hash
// (visionQuestionFor) reads the unscrubbed prompt — it never leaves the process — so a cached
// verdict still answers the same question.
export function visionPrompt(finding: ReviewerFinding, secrets: string[] = []): string {
  const scrub = (text: string) => redactPrintedSecretIds(redactSecretValues(text, secrets));
  const items = (finding.evidenceNeeded || []).slice(0, 8).map((x) => `- ${scrub(x)}`).join("\n");
  return `You are a solar plan reviewer inspecting a single sheet from a residential PV permit plan set (image attached).

The automated text parser could not confirm the following item on this project, so it raised:
"${scrub(finding.title)}" — ${scrub(finding.cityFeedback || finding.message)}

Look at the sheet image and determine whether it actually SHOWS the required information below:
${items || "- The information described in the finding above."}

Read tables, one-line/3-line diagrams, schedules, calc blocks, and notes carefully — the data is often in a small calc box or schedule (e.g. "BUS BAR RATING x 120% = 200 + 70A", "225A x 120%", "MAIN BREAKER 200A", "PV OCPD 70A").

Judge whether the SUBSTANTIVE required information is present:
- Set present=true if the sheet shows the core required values (e.g. the bus rating, main breaker, and PV/OCPD ratings and the interconnection math), EVEN IF one minor sub-item (like an explicit "opposite-end" note) is not separately labeled — list that minor gap in "missing".
- Set present=false only if the core required information is genuinely absent from this sheet.

Return ONLY JSON:
{
  "present": true|false,
  "confidence": "high"|"medium"|"low",
  "observed": "<exactly what you see that satisfies the item, citing the actual values/labels on the sheet>",
  "missing": "<any minor item not separately shown, or empty string if nothing>"
}`;
}

// A VERDICT ANSWERS ONE QUESTION (#214). The cache is keyed by finding id and plan-set signature, but
// one id can ask different questions. city.elec.rapid-shutdown-missing words its title and evidence
// differently for a micro-inverter design (a warning) and for a string design (a blocker), with the
// same PDF on file. Since #214 a cached verdict decides staging and Approve, not only the gate's
// display. So a verdict records the exact prompt it answered, and it relaxes a finding only while that
// finding still asks it. A row written before this (no `question`) answers nothing known: it never
// relaxes, and the full pass asks again (an unknown must not read as reassurance).
export function visionQuestionFor(finding: ReviewerFinding): string {
  return crypto.createHash("sha1").update(visionPrompt(finding)).digest("hex").slice(0, 16);
}

function answersQuestion(verdict: ReviewerVisionVerdict, finding: ReviewerFinding): boolean {
  return Boolean(verdict.question) && verdict.question === visionQuestionFor(finding);
}

// A sheet withheld from vision because its own text carries a project secret that could not be
// painted over (#293). Never cached (checked: false), so a later pass looks at the sheet again.
const NOT_SENT_PREFIX = "Not sent to vision";
const notSentNote = (page: number, reason: string) => `${NOT_SENT_PREFIX} (page ${page}): ${reason}.`;
function isNotSent(verdict: ReviewerVisionVerdict): boolean {
  return !verdict.checked && verdict.note.startsWith(NOT_SENT_PREFIX);
}

// RULE 2 WHEN THE PROJECT HOLDS NO VALUE TO PAINT OVER (#622). The mask (#293/#612) paints the
// project's own account/meter wherever a sheet's text prints it: it is keyed on the VALUE. A job whose
// meter was withheld at intake, or never read, holds none, so every sheet went out as the plain
// render, byte for byte, whatever it printed — and one real answer quoted the number back. Two
// refusals close that; both read only what is stored, so the gate's read path says the same thing:
//   1. The plan set's text, or a narrative intake wrote from it (DESIGN_NOTE_SOURCES), prints an
//      account / meter / utility-id label (projectSecrets.findPrintedSecrets, the one test) whose id
//      cannot be read, of a kind the project saved no value of (unheldPrintedSecretKinds): NO sheet of
//      this project goes to vision. Project-wide, not per sheet: a label says the number exists, and
//      nothing says it is printed only beside that label (a table row, a narrative intake wrote from a
//      scanned sheet, a photo of the meter).
//   2. A sheet has no USABLE text layer — fewer than 40 letters and digits, the repo's one bar
//      (outlinedTextPages.hasUsableTextLayer): a scan, or a picture with a short title on it. Nothing
//      can find what that sheet prints, so it is not sent (per sheet in the pass; project-wide when
//      every page is like that — in the pass's page texts, or on the read path in the stored text,
//      one line per page, or its "[no text layer]" marker). Part A applied this only when no meter was
//      saved; part B applies it always (a saved value cannot be painted where no text layer places it).
// A finding vision would have looked at keeps the text rule's severity and evidence and carries an
// UNCHECKED verdict whose note says why (never cached, never a pass). Saving the value on the project
// lifts refusal 1 at the next pass, and the sheets then go masked.
// PART B (#622): every id the project's own text prints under a label is a KNOWN value of the project
// now (projectSecrets.printedSecretValues), so a label whose id was read no longer refuses: the mask
// paints that id on every sheet that prints it — for a blank, a withheld, or a different saved number.
// Refusal 1 is left for a label whose id cannot be read (METER # TBD, a label row over its value row)
// on a project that saved no value of its kind. Refusal 2 holds WHATEVER is held: the mask finds ids
// in the text layer, and a sheet without one can print the meter in pixels nothing can find.
// Refusal 3 (per sheet, visionSheetGate): a sheet that is MOSTLY PICTURE (scannedPlanSet.imageOnlyPages)
// is not sent while the plan prints a label of a kind the project saved no value of
// (projectSecrets.printedKindsNotSaved) — the text's copy of the id is masked, the picture's is not.
// Refusals 2 and 3 are the one per-sheet answer every vision door asks (visionSheetGate.why).
const NOT_CHECKED_PREFIX = "Not checked by picture";
const NO_TEXT_LAYER_MARK = "[no text layer]";

/** Why no sheet of this project may go to a vision model now — the sentence staff read — or null.
 *  Reads the project row and the plan set's stored text (the gate's read path calls it on every
 *  view; it writes nothing); the pass adds the page texts it extracted from the same PDF. */
export function visionWithheldFor(db: AppDb, projectId: string, pdfPath: string | null, pageTexts: readonly string[] = []): string | null {
  const project = projectSecretsRow(db, projectId);
  // No row (or an unreadable one): the pass already refuses when the project's secrets cannot be read.
  if (!project) return null;
  const stored = storedVisionTexts(db, projectId, pdfPath, project);
  const planText = String(stored[0] ?? "");
  const unheld = unheldPrintedSecretKinds([...stored, ...pageTexts], project);
  if (unheld.length) {
    return `${NOT_CHECKED_PREFIX}: the plan prints a label for ${printedSecretKindsInWords(unheld)} whose value Keelix cannot read from the text and has not saved, so no sheet of this plan set was sent to vision (rule 2). Save it on the project and run the gate again, or check this item on the sheet yourself.`;
  }
  // The stored text is one line per page (extractPdfText), "[no text layer]" when there was none.
  const storedPages = planText.trim() ? planText.split("\n") : [];
  const noTextLayer = (storedPages.length > 0 && storedPages.every((t) => t.trim() === NO_TEXT_LAYER_MARK || !hasUsableTextLayer(t)))
    || (pageTexts.length > 0 && pageTexts.every((t) => !hasUsableTextLayer(t)));
  if (noTextLayer) {
    return `${NOT_CHECKED_PREFIX}: the plan set has no usable text layer (under 40 letters and digits on every sheet), so Keelix cannot find, or paint over, a meter or account number printed on a sheet; no sheet was sent to vision (rule 2). Check this item on the sheet yourself, or upload a plan set with a text layer and run the gate again.`;
  }
  return null;
}

/** The texts the vision refusals read beside a pass's page texts: the plan set's stored text (first,
 *  "" when none) and the narratives intake wrote from it (DESIGN_NOTE_SOURCES). Reads only. */
function storedVisionTexts(db: AppDb, projectId: string, pdfPath: string | null, project: { parserSnapshot: Record<string, unknown> } | null): unknown[] {
  let planText = "";
  try {
    if (pdfPath) {
      planText = String(db.get<{ extracted_text: string }>(
        "SELECT extracted_text FROM project_documents WHERE project_id = ? AND stored_path = ? ORDER BY uploaded_at DESC LIMIT 1",
        [projectId, pdfPath])?.extracted_text ?? "");
    }
  } catch {
    planText = "";
  }
  const snap = project?.parserSnapshot ?? {};
  return [planText, ...DESIGN_NOTE_SOURCES.map((key) => snap[key])];
}

/** The project's account, meter and parser snapshot (what holds its secret values), plus its address
 *  and zip (numbers it states, never read as a printed id), or null. */
function projectSecretsRow(db: AppDb, projectId: string): { accountNumber: string; meterNumber: string; parserSnapshot: Record<string, unknown>; projectAddress: string; zip: string } | null {
  try {
    const row = db.get<{ account_number: string; meter_number: string; parser_json: string; project_address: string; zip: string }>(
      "SELECT account_number, meter_number, parser_json, project_address, zip FROM projects WHERE id = ?", [projectId]);
    if (!row) return null;
    const parserSnapshot = row.parser_json ? JSON.parse(row.parser_json) as Record<string, unknown> : {};
    return { accountNumber: row.account_number, meterNumber: row.meter_number, parserSnapshot, projectAddress: row.project_address, zip: row.zip };
  } catch {
    return null;
  }
}

/** The unchecked verdict a finding carries when vision was withheld from it (never cached). */
function withheldVerdict(note: string): ReviewerVisionVerdict {
  return { checked: false, present: false, confidence: "low", page: 0, observed: "", note };
}

/** True when this verdict says vision was withheld for rule 2 (dashboard and packet show its note). */
export function isVisionWithheld(verdict: ReviewerVisionVerdict | undefined | null): boolean {
  return Boolean(verdict && !verdict.checked && verdict.note.startsWith(NOT_CHECKED_PREFIX));
}

async function verifyOne(
  llm: LLMProvider,
  pdfPath: string,
  pages: string[],
  finding: ReviewerFinding,
  topic: EvidenceTopic,
  secrets: string[] = [],
  gate: VisionSheetGate | null = null,
): Promise<ReviewerVisionVerdict> {
  const ev = finding.evidenceFound?.[0];
  const hint = ev?.pageHint || "";
  const excerpt = ev?.excerpt || "";
  // Try up to 3 candidate pages (best-scored first). Stop as soon as one
  // returns present=true — this handles the common case where keyword scoring
  // picks a notes/general sheet when the actual diagram is a nearby page.
  const candidates = selectTopPagesForTopic(pages, topic, hint, excerpt, 3);
  if (candidates.length === 0) candidates.push(1);

  // When NO candidate confirms, the verdict we keep decides which sheet the
  // operator sees as the crop. Candidates are best-scored first, so keep the
  // FIRST failing verdict — recording the last one showed the WORST-ranked
  // sheet ("no structural information appears on this sheet" — true, and no
  // one should have been looking at it).
  let firstVerdict: ReviewerVisionVerdict | null = null;
  // RULE 2 FOR THE IMAGE (#293): a candidate sheet whose own text carries a project secret goes
  // with that text painted over; one where it cannot be placed is not sent at all, and why is kept.
  const skipped: string[] = [];
  for (const page of candidates) {
    // #622 refusal 2: no meter value held, and this sheet has no usable text to tell what it prints.
    const refusedWhy = gate?.why(page);
    if (refusedWhy) {
      skipped.push(notSentNote(page, refusedWhy));
      continue;
    }
    let base64: string;
    try {
      const image = await renderPdfPageForVision(pdfPath, page, secrets);
      if (!image.ok) {
        skipped.push(notSentNote(page, image.reason));
        continue;
      }
      base64 = image.png.toString("base64");
    } catch {
      continue;
    }
    let raw: Record<string, unknown>;
    try {
      raw = await llm.visionExtract({ imageBase64: base64, mimeType: "image/png", prompt: visionPrompt(finding, secrets) });
    } catch (err) {
      return { checked: false, present: false, confidence: "low", page, observed: "", note: `Vision call failed: ${(err as Error).message || String(err)}` };
    }
    const present = raw.present === true;
    const confidence = raw.confidence === "high" || raw.confidence === "medium" || raw.confidence === "low" ? raw.confidence : "low";
    const observed = typeof raw.observed === "string" ? raw.observed : "";
    const missing = typeof raw.missing === "string" ? raw.missing : "";
    const note = present
      ? `Vision confirmed on the plan sheet (page ${page}, ${confidence} confidence)\n${observed}`.trim()
      : `Vision could not confirm on the plan sheet (page ${page}, ${confidence} confidence)\n${observed}${missing ? ` Missing: ${missing}` : ""}`.trim();
    const verdict: ReviewerVisionVerdict = { checked: true, present, confidence, page, observed, note };
    if (present) return verdict; // found it — stop retrying
    if (!firstVerdict) firstVerdict = verdict;
  }
  if (firstVerdict && skipped.length) return { ...firstVerdict, note: `${firstVerdict.note}\n${skipped.join(" ")}` };
  return firstVerdict ?? { checked: false, present: false, confidence: "low", page: candidates[0], observed: "", note: skipped.length ? skipped.join(" ") : "Could not render any plan-set page for vision." };
}

// THE ONE MEASUREMENT (issue #142). Every other vision call asks "is it on the sheet?"; this one
// asks the roof plan for NUMBERS, and only for city.fire.pathway-unmeasured — the callout the text
// rule raises when no pathway width or ridge setback could be read from the package text. It costs
// one call from the same MAX_VISION_CHECKS budget, on the single best-scored roof/site plan page,
// is cached like any verdict (so cacheOnly reads it back and never calls), and is logged to
// llm_calls by the provider's instrument(). applyRoofPlanMeasurement compares it with the
// requirement the finding carries; a vision number never blocks.
function measurePrompt(finding: ReviewerFinding): string {
  const wants = (finding.roofPlanRequired || []).map((r) => `- ${r.kind === "pathwayWidth" ? "fire access pathway width" : "array setback from the ridge"} (the jurisdiction requires at least ${r.inches} in)`).join("\n");
  return `You are a solar plan reviewer reading a single sheet from a residential PV permit plan set (image attached).

Read the DIMENSIONS this roof/site plan STATES for:
${wants}

Report only dimensions written on the sheet (a dimension string, a callout or a note such as 36" FIRE ACCESS PATHWAY or 18" SETBACK FROM RIDGE). Do not estimate from the drawing's scale. If the sheet states several pathway widths, report the NARROWEST. Hip/valley and eave clearances are not pathway widths. Convert feet to inches (3'-0" = 36).

Tie every label to the roof line it is drawn on BEFORE you report it:
- A ridge setback is a dimension drawn at the RIDGE line (the horizontal peak). A "FIRE SETBACK" label drawn along a hip, valley, rake or eave is NOT the ridge setback, even when its number is 18"; report it only in "observed", naming its line.
- A pathway width is the width of a clear path that runs from the eave (the lowest roof edge) up to the ridge on an array plane. A strip along a rake counts only where it runs from eave to ridge; the distance from the array to a rake or eave is not a pathway width.
- If you cannot tell which roof line a label sits on, report null for it.

Return ONLY JSON:
{
  "pathwayWidthIn": <number or null if no pathway width is stated>,
  "ridgeSetbackIn": <number or null if no ridge setback is stated>,
  "pathwayEaveToRidge": "yes"|"no"|"unclear" (is a clear path from the eave to the ridge shown on EACH array plane?),
  "accessPointShown": "yes"|"no"|"unclear" (is the firefighter access point / ladder location marked?),
  "pathNearServiceEquipment": "<where the path sits relative to the service equipment (meter, main panel), as drawn, or empty>",
  "confidence": "high"|"medium"|"low",
  "observed": "<the exact dimension strings you read, the roof line each sits on, and where on the sheet>"
}`;
}

/** Which question a MEASUREMENT verdict answers (#514): its prompt's hash, stamped when it is cached.
 *  The roof-line rules above were added after verdicts that read a hip label as the ridge setback
 *  were cached; a verdict without this stamp (or for another prompt) answers nothing, and the full
 *  pass measures again — an old wrong-line reading never replays. */
export function measurementQuestionFor(finding: ReviewerFinding): string {
  return `measure:${crypto.createHash("sha1").update(measurePrompt(finding)).digest("hex").slice(0, 16)}`;
}
const answersMeasurement = (verdict: ReviewerVisionVerdict | null, finding: ReviewerFinding): verdict is ReviewerVisionVerdict =>
  Boolean(verdict?.checked) && verdict!.question === measurementQuestionFor(finding);

/** A yes/no/unclear fact the measurement reports in words, never as a number (#514). */
const factOf = (raw: unknown): string => (raw === "yes" || raw === "no" ? raw : "unclear");

function inchesOf(raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 && n <= 240 ? n : null;
}

async function measureOne(llm: LLMProvider, pdfPath: string, pages: string[], finding: ReviewerFinding, secrets: string[] = [], gate: VisionSheetGate | null = null): Promise<ReviewerVisionVerdict> {
  const page = selectTopPagesForTopic(pages, "firePathway", "", "", 1)[0] ?? 1;
  const refusedWhy = gate?.why(page);
  if (refusedWhy) {
    return { checked: false, present: false, confidence: "low", page, observed: "", note: notSentNote(page, refusedWhy) };
  }
  let base64: string;
  try {
    const image = await renderPdfPageForVision(pdfPath, page, secrets);
    if (!image.ok) return { checked: false, present: false, confidence: "low", page, observed: "", note: notSentNote(page, image.reason) };
    base64 = image.png.toString("base64");
  } catch {
    return { checked: false, present: false, confidence: "low", page, observed: "", note: "Could not render the roof plan page for a vision measurement." };
  }
  let raw: Record<string, unknown>;
  try {
    raw = await llm.visionExtract({ imageBase64: base64, mimeType: "image/png", prompt: measurePrompt(finding) });
  } catch (err) {
    return { checked: false, present: false, confidence: "low", page, observed: "", note: `Vision call failed: ${(err as Error).message || String(err)}` };
  }
  const measured = { pathwayWidthIn: inchesOf(raw.pathwayWidthIn), ridgeSetbackIn: inchesOf(raw.ridgeSetbackIn) };
  const confidence = raw.confidence === "high" || raw.confidence === "medium" || raw.confidence === "low" ? raw.confidence : "low";
  const observed = typeof raw.observed === "string" ? raw.observed : "";
  const present = measured.pathwayWidthIn != null || measured.ridgeSetbackIn != null;
  const read = [
    measured.pathwayWidthIn != null ? `pathway ${measured.pathwayWidthIn} in` : "",
    measured.ridgeSetbackIn != null ? `ridge setback ${measured.ridgeSetbackIn} in` : "",
  ].filter(Boolean).join(", ");
  // Facts, reported as facts: whether the path runs eave to ridge, the access point, and where the
  // path sits relative to the service equipment (which side an agency prefers is its own setting).
  const near = typeof raw.pathNearServiceEquipment === "string" ? raw.pathNearServiceEquipment.trim().slice(0, 200) : "";
  const facts = `Eave-to-ridge path on each array plane: ${factOf(raw.pathwayEaveToRidge)}. Access point marked: ${factOf(raw.accessPointShown)}.${near ? ` Path relative to the service equipment: ${near}.` : ""}`;
  const note = present
    ? `Vision measured on the plan sheet (page ${page}, ${confidence} confidence): ${read}\n${facts}\n${observed}`.trim()
    : `Vision read no pathway width or ridge setback on the plan sheet (page ${page}, ${confidence} confidence)\n${facts}\n${observed}`.trim();
  return { checked: true, present, confidence, page, observed, note, measured, question: measurementQuestionFor(finding) };
}

const isMeasurementTarget = (finding: ReviewerFinding): boolean =>
  finding.id === FIRE_PATHWAY_UNMEASURED_ID && !!finding.roofPlanRequired?.length;

// THE ROOF-PLAN READ (#493): what the roof plan DRAWS under the modules and under the attachment
// points (roofPlanRead.ts). One call, on the single best-scored roof/site plan page, from its OWN
// budget of one per pass (ROOF_PLAN_READ_CHECKS), asked after the relax checks. It never takes a slot
// from a relax check (which could turn a relaxed finding back into a hold); sharing the slots starved
// it, since a first pass on an ordinary job spends all MAX_VISION_CHECKS on relax checks. So a pass
// makes at most MAX_VISION_CHECKS + 1 calls, once per plan-set version (the verdict is cached, with
// the question it answered; a cached read of a different prompt is no read).
export const ROOF_PLAN_READ_CHECKS = 1;
const isRoofPlanReadTarget = (finding: ReviewerFinding): boolean => finding.id === ROOF_PLAN_UNREAD_ID;

function roofPlanReadAnswers(verdict: ReviewerVisionVerdict | null): verdict is ReviewerVisionVerdict {
  return !!verdict && verdict.checked && verdict.question === roofPlanReadQuestion();
}

async function readRoofPlanOne(llm: LLMProvider, pdfPath: string, pages: string[], secrets: string[], gate: VisionSheetGate): Promise<ReviewerVisionVerdict> {
  const question = roofPlanReadQuestion();
  const page = selectTopPagesForTopic(pages, "siteRoofPlan", "", "", 1)[0] ?? 1;
  // #622, as every other vision door here: the one per-sheet answer (visionSheetGate).
  const refusedWhy = gate.why(page);
  if (refusedWhy) return { checked: false, present: false, confidence: "low", page, observed: "", note: notSentNote(page, refusedWhy), question };
  let base64: string;
  try {
    const image = await renderPdfPageForVision(pdfPath, page, secrets);
    if (!image.ok) return { checked: false, present: false, confidence: "low", page, observed: "", note: notSentNote(page, image.reason), question };
    base64 = image.png.toString("base64");
  } catch {
    return { checked: false, present: false, confidence: "low", page, observed: "", note: "Could not render the roof plan page for a vision read.", question };
  }
  let raw: Record<string, unknown>;
  try {
    raw = await llm.visionExtract({ imageBase64: base64, mimeType: "image/png", prompt: roofPlanReadPrompt() });
  } catch (err) {
    return { checked: false, present: false, confidence: "low", page, observed: "", note: `Vision call failed: ${(err as Error).message || String(err)}`, question };
  }
  const roofPlanRead = parseRoofPlanRead(raw, attachmentPlanElsewhere(pages, page));
  const confidence = raw.confidence === "high" || raw.confidence === "medium" || raw.confidence === "low" ? raw.confidence : "low";
  const observed = typeof raw.observed === "string" ? raw.observed : "";
  const present = roofPlanRead.obstructionsUnderModules != null || roofPlanRead.attachmentsDrawn != null;
  const note = `Vision read the roof plan drawing (page ${page}, ${confidence} confidence)\n${observed}`.trim();
  return { checked: true, present, confidence, page, observed, note, roofPlanRead, question };
}

// Apply a verdict to a finding: vision confirmation upgrades the evidence status
// and clears the finding (severity "pass", #516) when the required items are
// confirmed present on a cited page — or, with no page cited, relaxes a
// text-derived WARNING or BLOCKER to a non-blocking callout (never the reverse — vision
// only ADDS evidence/relaxes, it can't escalate). The text-only finding fired
// because the parser couldn't confirm the item; once vision sees it on the plan,
// keeping it as a hard blocker traps the submit gate even though the design is fine.
// A human still does the final review at the always-on final-submit preview gate.
export function applyVerdict(finding: ReviewerFinding, verdict: ReviewerVisionVerdict): ReviewerFinding {
  // The verdict is rendered once as the finding's "Vision-verified" banner
  // (visionVerification). Do NOT also push it into evidenceFound — that printed
  // the same observation twice in each finding.
  const out: ReviewerFinding = { ...finding, visionVerification: verdict };
  // Belt and braces: needsVision already withholds these, but a cached verdict written before
  // that gate existed would otherwise still downgrade a measured violation on read.
  if (!visionMayRelax(finding)) return out;
  if (verdict.checked && verdict.present && (verdict.confidence === "high" || verdict.confidence === "medium")) {
    out.evidenceStatus = "verified";
    if (finding.severity === "warning" || finding.severity === "blocker") out.visionRelaxedFrom = finding.severity;
    // #516: A CONFIRMATION THAT CITES ITS PAGE CLEARS THE FINDING. The finding asked "is it on the
    // sheet?" and vision answered yes, on page N: there is nothing left to correct, so it leaves the
    // blocker, warning AND callout lists (severity "pass") and the verdict stays on it as the evidence
    // (visionVerification, rendered as the "Vision-verified" banner). Left as a callout, a confirmed
    // item was listed beside the few real findings on every job (equipment specs found 9 of 9).
    if (visionCitesPage(verdict)) {
      out.severity = "pass";
      out.designTeamAction = `Vision-verified on the plan set (page ${verdict.page}): nothing to correct.`;
      return out;
    }
    // No page cited: the data is on the sheet somewhere, but not where. Relax a purely text-derived
    // warning OR blocker to a visible callout so the human still sees it; it no longer blocks
    // staging/submission. (A low-confidence or negative verdict changes nothing at all.)
    if (out.visionRelaxedFrom) out.severity = "callout";
    out.designTeamAction = `Vision-verified on the plan set (page ${verdict.page}). ${finding.designTeamAction}`;
  }
  return out;
}

/** The verdict names the plan-set page it read (1-based). Without one a "present" cannot clear. */
export function visionCitesPage(verdict: Pick<ReviewerVisionVerdict, "page">): boolean {
  return Number.isInteger(verdict.page) && verdict.page >= 1;
}

// Synchronous, cache-only application of vision verdicts to an already-built
// reviewer report. Reads the vision cache (no LLM, no PDF render) and downgrades
// any finding a prior vision pass confirmed. The reviewer-gate ENDPOINT runs the
// full async pass that POPULATES this cache; this lets the submit gate, installer
// packet, and readiness reports — which build their own text-only report — reflect
// those same vision verdicts so a vision-cleared blocker stops blocking submission.
//
// opts.verdictsWrittenBefore: only verdicts cached before that instant count (the gate as an approver
// saw it, #226).
export function applyCachedVisionVerdicts(db: AppDb, report: ReviewerReport, opts: { verdictsWrittenBefore?: string } = {}): ReviewerReport {
  const pdfPath = findPlanSetPdf(db, report.projectId);
  if (!pdfPath) return report;
  const sig = sourceSig(pdfPath);
  const before = opts.verdictsWrittenBefore;
  const secretsOf = lazySecrets(db, report.projectId);
  let changed = false;
  // #622: a finding no cached verdict answers says why vision will not look, when it will not.
  // Asked once per read, and only when some finding is left unanswered.
  let withheld: string | null | undefined;
  const withheldNote = (finding: ReviewerFinding): ReviewerFinding => {
    if (withheld === undefined) withheld = visionWithheldFor(db, report.projectId, pdfPath);
    if (!withheld) return finding;
    changed = true;
    return { ...finding, visionVerification: withheldVerdict(withheld) };
  };
  const findings = report.findings.flatMap((finding): ReviewerFinding[] => {
    if (isRoofPlanReadTarget(finding)) {
      const read = readCache(db, report.projectId, finding.id, sig, before, secretsOf);
      if (!roofPlanReadAnswers(read)) return [withheldNote(finding)];
      changed = true;
      return applyRoofPlanRead(finding, read);
    }
    if (isMeasurementTarget(finding)) {
      const measured = readCache(db, report.projectId, finding.id, sig, before, secretsOf);
      if (!answersMeasurement(measured, finding)) return [withheldNote(finding)];
      changed = true;
      return [applyRoofPlanMeasurement(finding, measured)];
    }
    if (!needsVision(finding)) return [finding];
    const cached = readCache(db, report.projectId, finding.id, sig, before, secretsOf);
    if (!cached || !cached.checked || !answersQuestion(cached, finding)) return [withheldNote(finding)];
    changed = true;
    return [applyVerdict(finding, cached)];
  });
  if (!changed) return report;
  return { ...report, findings, installerCallouts: findings.filter((item) => item.installerCallout) };
}

/** The findings in a gate report that are no longer blockers only because a cached vision verdict
 *  relaxed them (applyVerdict). What staging and Approve audit when they proceed past one (#226). */
export function visionRelaxedBlockers(report: ReviewerReport): ReviewerFinding[] {
  return report.findings.filter((finding) => finding.visionRelaxedFrom === "blocker");
}

// Opt-in vision pass over an already-built reviewer report. Returns a new report
// with vision-annotated findings (and recomputed installerCallouts). Safe no-op
// when there is no plan set or no LLM configured.
export async function applyVisionToReviewerReport(
  db: AppDb,
  llm: LLMProvider,
  report: ReviewerReport,
  opts: { cacheOnly?: boolean } = {},
): Promise<ReviewerReport> {
  const pdfPath = findPlanSetPdf(db, report.projectId);
  if (!pdfPath) return report;
  // Without a real LLM, the stub returns present:false for everything — that would
  // add misleading "could not confirm" cards. Only apply previously-cached verdicts.
  const stub = llm instanceof StubLLMProvider;
  if (stub && !opts.cacheOnly) opts = { ...opts, cacheOnly: true };
  let pages: string[];
  try {
    pages = await extractPdfPages(pdfPath, 60);
  } catch {
    // Nothing new can be asked, but the verdicts already cached still stand: the same view as every
    // other reader (repository.reviewerGateReportFor), never the bare text report (#214).
    return applyCachedVisionVerdicts(db, report);
  }
  const sig = sourceSig(pdfPath);
  const secretsOf = lazySecrets(db, report.projectId);
  // Secrets unknown → cached verdicts only, never a new prompt.
  const loaded = projectSecretValuesById(db, report.projectId);
  // #622 part B: the ids the sheets' own text prints are known values too (the stored text is read by
  // projectSecretValuesById; these pages are the file the pass renders, read just now).
  const row = projectSecretsRow(db, report.projectId);
  const secrets = [...new Set([...(loaded ?? []), ...printedSecretValues(pages, statedNonSecretNumbers(row)).map((s) => s.value)])];
  // #622: a label whose id cannot be read, of a kind the project saved no value of → no new prompt for
  // any sheet (refusal 1); a sheet without a usable text layer → never sent (refusal 2), whatever is
  // held. See visionWithheldFor.
  const withheld = loaded === null ? null : visionWithheldFor(db, report.projectId, pdfPath, pages);
  // Per sheet (visionSheetGate): no usable text layer → never sent; mostly picture → not sent while
  // the plan prints a label of a kind the project saved no value of (the picture may carry the id).
  const gate = await visionSheetGate(pdfPath, pages, printedKindsNotSaved([...storedVisionTexts(db, report.projectId, pdfPath, row), ...pages], row));

  let budget = opts.cacheOnly || loaded === null || withheld ? 0 : MAX_VISION_CHECKS;
  const findings: ReviewerFinding[] = [];
  // The roof-plan read is asked after the relax checks, from its own budget (see readRoofPlanOne).
  let roofPlanTarget: { at: number; finding: ReviewerFinding } | null = null;
  for (const finding of report.findings) {
    if (isRoofPlanReadTarget(finding)) {
      const read = readCache(db, report.projectId, finding.id, sig, undefined, secretsOf);
      if (roofPlanReadAnswers(read)) findings.push(...applyRoofPlanRead(finding, read));
      else {
        roofPlanTarget = { at: findings.length, finding };
        findings.push(finding);
      }
      continue;
    }
    if (isMeasurementTarget(finding)) {
      const cachedMeasure = readCache(db, report.projectId, finding.id, sig, undefined, secretsOf);
      // A verdict for another question (an older prompt, another requirement) is no verdict.
      let measured = answersMeasurement(cachedMeasure, finding) ? cachedMeasure : null;
      if (!measured && budget > 0) {
        budget -= 1;
        measured = scrubVisionVerdict(await measureOne(llm, pdfPath, pages, finding, secrets, gate), secrets);
        if (measured.checked) writeCache(db, report.projectId, finding.id, sig, measured);
        // Not cached, so the next pass asks again; this pass's finding says why nothing was read.
        else if (isNotSent(measured)) {
          findings.push({ ...finding, visionVerification: measured });
          continue;
        }
      }
      if (measured && measured.checked) findings.push(applyRoofPlanMeasurement(finding, measured));
      else findings.push(withheld ? { ...finding, visionVerification: withheldVerdict(withheld) } : finding);
      continue;
    }
    const topic = needsVision(finding);
    if (!topic) {
      findings.push(finding);
      continue;
    }
    const cached = readCache(db, report.projectId, finding.id, sig, undefined, secretsOf);
    // A cached verdict to a different question (or to none recorded) is no verdict: ask again.
    let verdict = cached && answersQuestion(cached, finding) ? cached : null;
    if (!verdict && budget > 0) {
      budget -= 1;
      verdict = { ...scrubVisionVerdict(await verifyOne(llm, pdfPath, pages, finding, topic, secrets, gate), secrets), question: visionQuestionFor(finding) };
      if (verdict.checked) writeCache(db, report.projectId, finding.id, sig, verdict);
    }
    if (!verdict && withheld) verdict = withheldVerdict(withheld);
    findings.push(verdict ? applyVerdict(finding, verdict) : finding);
  }
  // #622: the roof-plan read is a vision door like the others: no new prompt when the project is
  // withheld (the finding says why), and its answer is scrubbed before it is cached or shown.
  const roofPlanBudget = opts.cacheOnly || loaded === null || withheld ? 0 : ROOF_PLAN_READ_CHECKS;
  if (roofPlanTarget && withheld) {
    findings.splice(roofPlanTarget.at, 1, { ...roofPlanTarget.finding, visionVerification: withheldVerdict(withheld) });
  } else if (roofPlanTarget && roofPlanBudget > 0) {
    const read = scrubVisionVerdict(await readRoofPlanOne(llm, pdfPath, pages, secrets, gate), secrets);
    if (read.checked) writeCache(db, report.projectId, roofPlanTarget.finding.id, sig, read);
    // An unchecked read (not sent, render or call failed) is not cached; the finding says why.
    findings.splice(roofPlanTarget.at, 1, ...applyRoofPlanRead(roofPlanTarget.finding, read));
  }

  return {
    ...report,
    findings,
    installerCallouts: findings.filter((item) => item.installerCallout),
  };
}
