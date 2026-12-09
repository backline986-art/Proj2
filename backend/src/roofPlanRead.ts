import crypto from "node:crypto";
import type { ReviewerFinding, ReviewerFindingEvidence, ReviewerVisionVerdict, RoofPlanAttachmentRead } from "../../shared/src/types";

// THE ROOF PLAN DRAWING, READ FOR WHAT SITS UNDER THE MODULES AND WHAT THE ATTACHMENTS LAND ON (#493).
//
// Agencies send plan sets back for "modules shall not cover roof vents" and "show the attachment
// points" / "attachment points must be shown against the framing". Both are DRAWN facts: a vent symbol
// inside a module outline, dots with no rafter lines under them. The text rules only see words (a
// boilerplate "array will not obstruct vents" note, an "attachment detail" title), so a drawing that
// contradicts its own notes passed.
//
// This is the second roof-plan vision read (the first measures fire pathways, designCriteria
// applyRoofPlanMeasurement). The text engine raises one callout, city.struct.roof-plan-unread, on a
// roof-mounted array; reviewerVision reads ONE roof plan sheet for it (its own budget, so it never
// takes a slot from a relax check), caches the verdict, and applyRoofPlanRead turns the reading into
// findings. What a reading may and may not do:
//   - it only ever ADDS a question; it never relaxes anything and never blocks. A positive drawing
//     read at medium or high confidence is a WARNING at most (rule 3: a picture is not a document's
//     statement; the policy table, checkPolicy.ts, holds the cap);
//   - every field is tri-state. null ("the sheet does not let me say") and a low-confidence read stay
//     the callout, worded "could not be read on page N" — never "not on the plans";
//   - an unlabelled shape under the array is a question for a person (a callout), not a finding;
//   - "attachments not drawn against framing" is raised only when THIS sheet draws attachment points
//     and positively draws no framing under them, and no other sheet is titled as an attachment /
//     framing plan (an enlarged attachment plan elsewhere answers it).
// Nothing here is keyed to a state, utility or city.

export const ROOF_PLAN_UNREAD_ID = "city.struct.roof-plan-unread";
export const OBSTRUCTION_UNDER_MODULES_ID = "city.struct.obstruction-under-modules";
export const ATTACHMENTS_NOT_ON_FRAMING_ID = "city.struct.attachments-not-on-framing";
export const ROOF_PLAN_SHAPE_UNDER_MODULES_ID = "city.struct.roof-plan-shape-under-modules";

/** The findings a roof-plan read can produce: readings of a drawing, never relaxable by the
 *  "is it on the sheet?" vision pass (reviewerVision MEASURED_FINDING_IDS). */
export const ROOF_PLAN_READ_FINDING_IDS: readonly string[] = [OBSTRUCTION_UNDER_MODULES_ID, ATTACHMENTS_NOT_ON_FRAMING_ID];

const ROOF_REF = {
  code: "IRC",
  section: "R324.4 / R324.6",
  title: "Roof-mounted PV: structural attachment and roof access",
  adoptionScope: "Residential rooftop PV; verify the locally adopted edition.",
  sourceUrl: "https://codes.iccsafe.org/content/IRC2021P1/chapter-3-building-planning",
  note: "Rooftop PV is attached to the roof structure as the design shows; roof penetrations and equipment under an array stay accessible and are shown on the roof plan.",
};

/** The callout the text engine raises on every roof-mounted array: the drawing is not read yet. */
export function roofPlanUnreadFinding(): ReviewerFinding {
  return {
    id: ROOF_PLAN_UNREAD_ID,
    severity: "callout",
    category: "structural",
    title: "Roof plan drawing not yet read for obstructions under modules and attachment points",
    message: "The roof plan drawing has not been read for roof obstructions (vents, pipes, skylights) inside a module outline, or for attachment points drawn against the framing. The text of the package cannot answer either.",
    cityFeedback: "Show every roof obstruction on the roof plan clear of the module outlines, and the attachment points drawn on the rafters / trusses (or seams) at a readable scale.",
    designTeamAction: "Check the roof plan: no vent, pipe or skylight inside a module outline, and the attachment points drawn on the framing members.",
    evidenceNeeded: ["Roof obstructions drawn on the roof plan, clear of the module outlines", "Attachment points drawn on the framing members (or an enlarged attachment plan)"],
    codeReferences: [ROOF_REF],
    installerCallout: false,
  };
}

/** Another sheet shows the attachments at a larger scale (an attachment / framing plan or layout, an
 *  attachment detail, an enlarged view): the attachments may be drawn against the framing there, so
 *  dots without rafters on the roof plan are not a finding. Text only. Measured on stored tuned plan
 *  sets: nearly every one carries an attachment-detail or enlarged-view sheet, so this keeps the warning
 *  to sets that show the attachments nowhere but the roof plan, which is the issue's own case. */
const ATTACHMENT_PLAN_TITLE = /\b(?:attachment|framing|rafter|truss|mounting|racking)\s+(?:plan|layout|details?)\b|\benlarged\s+(?:attachment|roof|framing|view|plan)\b/i;
export function attachmentPlanElsewhere(pages: string[], readPage: number): boolean {
  return pages.some((text, i) => i + 1 !== readPage && ATTACHMENT_PLAN_TITLE.test(String(text || "")));
}

export function roofPlanReadPrompt(): string {
  return `You are a solar plan reviewer reading a single sheet from a residential PV permit plan set (image attached). It should be the roof plan with the PV modules drawn on it.

Answer ONLY from what is DRAWN or written on this sheet. Use the sheet's own legend to identify symbols. Do not guess; when the sheet does not let you say, answer null.

1. Roof obstructions INSIDE a module outline: list each labelled obstruction (vent, plumbing vent, pipe, skylight, chimney, attic fan, hatch, roof drain...) whose symbol or outline is drawn inside the outline of a PV module. Name each as the legend or callout names it. Obstructions drawn clear of every module do not count. Return [] if every drawn obstruction is clear of the modules, or null if no module outlines are drawn or you cannot tell.
2. Unlabelled shapes INSIDE a module outline: the count of drawn shapes inside a module outline that neither the legend nor a callout identifies (not module cell lines, rails, attachment dots or dimension lines). null if you cannot tell.
3. Are attachment points (roof attachments / mounts / standoffs, usually dots or small squares along the rails) drawn on this sheet? true / false / null.
4. If attachment points are drawn: are framing members (rafters or trusses, usually dashed lines) or metal-roof seams drawn under them on this sheet? true / false; null if no attachment points are drawn or you cannot tell.

Return ONLY JSON:
{
  "isRoofPlan": true|false,
  "obstructionsUnderModules": ["<name>", ...] | [] | null,
  "unlabelledShapesUnderModules": <number> | null,
  "attachmentsDrawn": true|false|null,
  "framingDrawn": true|false|null,
  "confidence": "high"|"medium"|"low",
  "observed": "<what you see that supports each answer, naming the legend symbols and where on the sheet>"
}`;
}

/** The question a cached roof-plan verdict answers: a new prompt is a new question. */
export function roofPlanReadQuestion(): string {
  return crypto.createHash("sha1").update(roofPlanReadPrompt()).digest("hex").slice(0, 16);
}

const tri = (v: unknown): boolean | null => (v === true ? true : v === false ? false : null);

/** The model's JSON, shaped. Anything malformed is null (unread), never "no". A sheet the model says
 *  is not a roof plan answers nothing. */
export function parseRoofPlanRead(raw: Record<string, unknown>, otherAttachmentPlan: boolean): RoofPlanAttachmentRead & { attachmentPlanElsewhere: boolean } {
  const notRoofPlan = raw.isRoofPlan === false;
  const list = Array.isArray(raw.obstructionsUnderModules)
    ? raw.obstructionsUnderModules.map((x) => String(x ?? "").replace(/\s+/g, " ").trim().slice(0, 40)).filter(Boolean).slice(0, 8)
    : null;
  const shapes = typeof raw.unlabelledShapesUnderModules === "number" && Number.isFinite(raw.unlabelledShapesUnderModules) && raw.unlabelledShapesUnderModules >= 0
    ? Math.min(50, Math.round(raw.unlabelledShapesUnderModules))
    : null;
  const attachmentsDrawn = tri(raw.attachmentsDrawn);
  return {
    obstructionsUnderModules: notRoofPlan ? null : list,
    unlabelledShapesUnderModules: notRoofPlan ? null : shapes,
    attachmentsDrawn: notRoofPlan ? null : attachmentsDrawn,
    // Framing under attachments is a question only when attachments are drawn.
    framingDrawn: notRoofPlan || attachmentsDrawn !== true ? null : tri(raw.framingDrawn),
    attachmentPlanElsewhere: otherAttachmentPlan,
  };
}

function visionEvidence(verdict: ReviewerVisionVerdict, label: string): ReviewerFindingEvidence {
  return {
    kind: "source_excerpt",
    label,
    source: `Plan-set sheet image (vision), page ${verdict.page}`,
    excerpt: verdict.observed.slice(0, 200),
    confidence: verdict.confidence,
    pageHint: `page ${verdict.page}`,
    screenshotPath: "",
    verifier: "vision",
    note: "A reading of the drawing, not a document's statement: a person confirms it on the sheet.",
  };
}

/**
 * THE ROOF-PLAN READ, APPLIED. Returns the findings that replace city.struct.roof-plan-unread:
 * one finding per positive drawn fact read at medium/high confidence (attachments off the framing a
 * warning, an obstruction under the modules a note, see below), a callout question for unlabelled
 * shapes, and the callout itself (with the verdict attached, worded "could not be read") whenever the
 * read answers nothing. Never a blocker, never a relaxation.
 *
 * THE LEVEL IS THE CHECK-POLICY ROW'S. These findings are minted by the vision read, which runs AFTER
 * the live check policy (repository: withPolicyLive, then the vision verdicts), so the table cannot
 * lower them; the level is set here and roofPlanAttachmentRead.test pins it to the row in
 * reference-check-policy.json. Change both together.
 */
export function applyRoofPlanRead(finding: ReviewerFinding, verdict: ReviewerVisionVerdict): ReviewerFinding[] {
  const read = verdict.roofPlanRead as (RoofPlanAttachmentRead & { attachmentPlanElsewhere?: boolean }) | undefined;
  const unread = (why: string): ReviewerFinding[] => [{
    ...finding,
    visionVerification: verdict,
    title: "Roof plan drawing could not be read for obstructions under modules and attachment points",
    message: `The roof plan drawing could not be read for roof obstructions inside a module outline or for attachment points drawn against the framing (${why}). This is not a finding that they are missing; a person checks the sheet.`,
  }];
  if (finding.id !== ROOF_PLAN_UNREAD_ID) return [finding];
  if (!verdict.checked || !read) return unread(verdict.note ? verdict.note.split("\n")[0] : "no read was made");
  if (verdict.confidence === "low") return unread(`page ${verdict.page}, low-confidence read`);

  const out: ReviewerFinding[] = [];
  const obstructions = read.obstructionsUnderModules ?? null;
  if (obstructions && obstructions.length) {
    // A NOTE until it is scored on held-out data: measured on 103 stored plan sets it fired on 15 of
    // 65 approved first time and 3 of 38 corrected, more often on the sets agencies passed.
    out.push({
      id: OBSTRUCTION_UNDER_MODULES_ID,
      severity: "callout",
      category: "structural",
      title: "Roof obstruction drawn inside a module outline",
      message: `The roof plan (page ${verdict.page}) draws ${obstructions.join(", ")} inside a module outline. A vent, pipe or skylight under a module is either covered by the array or mis-drawn; the agency will ask which.`,
      cityFeedback: "Relocate the modules clear of the roof penetrations (vents, pipes, skylights), or show on the roof plan how each penetration under the array is relocated or kept accessible.",
      designTeamAction: `Check the roof plan on page ${verdict.page}: move the modules off ${obstructions.join(", ")}, or correct the drawing if the obstruction is actually clear of the array.`,
      evidenceNeeded: ["Roof plan with every obstruction clear of the module outlines, or the relocation shown"],
      codeReferences: [ROOF_REF],
      installerCallout: true,
      evidenceStatus: "weak",
      evidenceFound: [visionEvidence(verdict, `Obstruction inside a module outline: ${obstructions.join(", ")}`)],
      visionVerification: verdict,
    });
  }
  // Only a POSITIVE drawing counts: dots drawn, and no framing drawn under them. A sheet that draws no
  // dots at all says nothing (the page read may be the site plan, and the attachments live on another
  // sheet): it stays "could not be read for attachment points" below, never a warning on an absence.
  if (read.attachmentsDrawn === true && read.framingDrawn === false && !read.attachmentPlanElsewhere) {
    out.push({
      id: ATTACHMENTS_NOT_ON_FRAMING_ID,
      severity: "warning",
      category: "structural",
      title: "Attachment points not shown against framing",
      message: `The roof plan (page ${verdict.page}) draws attachment points but no rafters, trusses or seams under them, and no other sheet is titled as an attachment plan, attachment detail or enlarged view. The agency cannot see that each attachment lands on a framing member.`,
      cityFeedback: "Show the attachment points drawn on the rafters / trusses (or metal-roof seams) at a readable scale, with the framing spacing and the attachment spacing dimensioned; an enlarged attachment plan is acceptable.",
      designTeamAction: `Add the framing members under the attachment points on the roof plan (page ${verdict.page}), or add an enlarged attachment plan showing them.`,
      evidenceNeeded: ["Roof plan or enlarged attachment plan with attachment points drawn on the framing members"],
      codeReferences: [ROOF_REF],
      installerCallout: true,
      evidenceStatus: "weak",
      evidenceFound: [visionEvidence(verdict, "Attachment points drawn with no framing under them")],
      visionVerification: verdict,
    });
  }
  const shapes = read.unlabelledShapesUnderModules ?? 0;
  if (shapes > 0) {
    out.push({
      id: ROOF_PLAN_SHAPE_UNDER_MODULES_ID,
      severity: "callout",
      category: "structural",
      title: "Unlabelled shape drawn under the array",
      message: `The roof plan (page ${verdict.page}) draws ${shapes === 1 ? "a shape" : `${shapes} shapes`} inside a module outline that the legend does not identify. It may be a roof obstruction under the array; a person checks the sheet.`,
      cityFeedback: "Label every shape drawn under the array on the roof plan, or remove it if it is not on the roof.",
      designTeamAction: `Identify the unlabelled shape(s) under the modules on page ${verdict.page}; if one is a vent, pipe or skylight, move the modules or show it relocated.`,
      evidenceNeeded: ["Roof plan legend identifying every shape under the array"],
      codeReferences: [ROOF_REF],
      installerCallout: false,
      evidenceStatus: "weak",
      evidenceFound: [visionEvidence(verdict, "Unlabelled shape inside a module outline")],
      visionVerification: verdict,
    });
  }
  // What the read could NOT answer stays the callout, so "unread" is never silently a pass.
  const unanswered = [
    obstructions == null ? "obstructions under the modules" : "",
    read.attachmentsDrawn !== true || read.framingDrawn == null ? "attachment points against the framing" : "",
  ].filter(Boolean);
  if (unanswered.length) {
    out.push({
      ...finding,
      visionVerification: verdict,
      title: `Roof plan drawing could not be read for ${unanswered.join(" or ")}`,
      message: `The roof plan drawing (page ${verdict.page}) could not be read for ${unanswered.join(" or ")}. This is not a finding that they are missing; a person checks the sheet.`,
    });
  } else if (!out.length) {
    out.push({
      ...finding,
      visionVerification: verdict,
      title: read.framingDrawn
        ? "Roof plan drawing read: obstructions clear of the modules, attachments drawn on framing"
        : "Roof plan drawing read: obstructions clear of the modules; attachments shown at larger scale on another sheet",
      message: `The roof plan drawing (page ${verdict.page}, ${verdict.confidence} confidence) shows every drawn obstruction clear of the module outlines${read.framingDrawn ? ", and the attachment points drawn on the framing" : "; it draws no framing under the attachment points, and another sheet is titled as an attachment plan, detail or enlarged view (not read here)"}. A reading of the drawing, for a person to confirm.`,
    });
  }
  return out;
}
