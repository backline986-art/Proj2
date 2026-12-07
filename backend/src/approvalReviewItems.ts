// THE OPEN REVIEW ITEMS OF ONE FILING, AND WHO ACKNOWLEDGED THE MEASURED ONES (review-audit draft 01).
//
// Only reviewer BLOCKERS held Stage or Approve. A plan whose own one-line breaks the 705.12 busbar
// allowance (200 A bus, 200 A main, 60 A PV = 260 A > 240 A) reads city.elec.sizing-busbar-120 as a
// WARNING when its inputs came from the parser — by design, a parser read never blocks — and the
// approval sheet, the one screen a person reads before Approve & auto-submit, showed no warning at
// all. An automatic filing could carry a violation the AHJ will correct, and nobody saw it. With
// auto-submit the approval IS the human final-submit gate the form-mapping check names.
//
// So, per filing:
//   · EVERY open item is listed on the sheet: each reviewer warning and each submit-gate warning
//     check whose scope holds THIS track (gateScope.scopeHoldsTrack — the one predicate the gate,
//     Stage and Approve read; a finding's scope is findingHoldScope, a check's gateWarningScope),
//     and each unverified AHJ form mapping on a form this track files.
//   · A MEASURED item — a finding in reviewerVision.MEASURED_FINDING_IDS (arithmetic against the
//     plan's own numbers) — and an unverified form mapping must be ACKNOWLEDGED, one tick each,
//     before Approve enables. The acknowledgement is bound like the structural-letter confirmation
//     (#198): the approver (from the approval), each item's id and content hash, and the shipped plan
//     set's document id + sha256.
//   · At the run, the items needing one are read again: an item that is new, changed (another hash)
//     or not acknowledged, or a plan set replaced since the approval, makes the run stop at review
//     (repository.automaticSubmitRefusals / the email door's finalSubmitRefusals). Never a click on
//     an unacknowledged measured violation.
//
// IT ONLY ADDS A STOP. Nothing here relaxes a blocker or a gate: the reviewer gate, the submit gate
// and the final-submit gate decide exactly what they decided before. Plain Stage (no approval) is
// unchanged — it stops at the portal's review screen anyway.
//
// A LEAF MODULE: repository (the run, the gate's form check), approvalSheet (the sheet) and the
// approve route import it; it imports none of them (repository's reviewer report is passed in).
import crypto from "node:crypto";
import type {
  ApprovalAcknowledgements, ApprovalPlanSetBinding, ApprovalSheetCheck, ApprovalSheetOpenItem, PolicyTodo, ProjectRecord, ReviewerFinding,
  SubmitGateCheck, SubmittalTrackType,
} from "../../shared/src/types";
import type { AppDb } from "./db";
import { formAllowedForPath, loadStoredTemplates, type StoredTemplate } from "./ahjForms";
import { formTrackForSubmittalTrack } from "./applicationDocsAgency";
import { resolvePermitPathForProject } from "./codeProfiles";
import { findingHoldScope, gateWarningScope, scopeHoldsTrack } from "./gateScope";
import { checkRuleId, isCheckRecord } from "./checkRecords";
import { shippedPlanSet } from "./projectDocuments";
import { MEASURED_FINDING_IDS } from "./reviewerVision";
import { isPolicyLoweredHold } from "./policyLowered";
import { fileSha256 } from "./structuralLetterVoid";

const s = (v: unknown): string => (v == null ? "" : String(v).trim());
const sha = (value: unknown): string => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * THE AHJ FORMS WHOSE MAPPING NO PERSON HAS VERIFIED — the submit gate's own list (its
 * `ahj-form-mapping-verified` check reads this function), so the sheet and the gate cannot disagree.
 * Only forms filled for this project's permit path (the other application is skipped), and never a
 * form filled from a built-in map written for its exact blank (it was never derived automatically).
 * The STORED kind is read, exactly as the fill gate reads it.
 */
export function unverifiedFormMappings(db: AppDb, project: ProjectRecord): StoredTemplate[] {
  const path = resolvePermitPathForProject(db, project).path;
  return loadStoredTemplates(db, project.ahj, project.state)
    .filter((t) => !t.verified && !t.builtInMap && formAllowedForPath(t.def.formName, path, t.applicationKind));
}

/** Does a filing of `track` carry this form? Never the utility filing (AHJ forms are the permit's).
 *  A form of the OTHER discipline is not this permit's (the electrical permit does not file the
 *  building application); a combination permit files both; a form with no discipline (a state
 *  checklist, the generic application) rides every permit. Unknown → carried (an unknown never
 *  clears); a null track (a trackless stage) files everything. */
export function formFiledOnTrack(t: Pick<StoredTemplate, "def">, track: SubmittalTrackType | null): boolean {
  if (track === null) return true;
  if (track === "nem") return false;
  if (track === "combo" || track === "permit") return true;
  const formTrack = s(t.def.formTrack);
  if (formTrack !== "building" && formTrack !== "electrical") return true;
  return formTrack === formTrackForSubmittalTrack(track);
}

/** A finding's content hash: what the approver read. A changed number in the title or the AHJ's
 *  sentence is a different finding to acknowledge. */
export function findingContentHash(f: Pick<ReviewerFinding, "id" | "severity" | "title" | "message" | "cityFeedback">): string {
  return sha(["finding", s(f.id), s(f.severity), s(f.title), s(f.message), s(f.cityFeedback)]);
}

/** A form mapping's content hash: the stored row, its blank and every placement the fill uses. A
 *  re-derived map is a different mapping to acknowledge. */
export function formMappingContentHash(t: StoredTemplate): string {
  const d = t.def;
  return sha(["form", t.templateId, t.sourceHash || crypto.createHash("sha256").update(t.bytes).digest("hex"),
    d.formName, d.textFields ?? {}, d.checkboxes ?? {}, d.radioGroups ?? null, d.overlayFields ?? [], d.signatureFields ?? []]);
}

/** THE PLAN SET THE PACKAGE SHIPS (projectDocuments.shippedPlanSet — the #198 "newest" rule) and the
 *  sha256 of its stored bytes, or null when there is none. What an acknowledgement is bound to. */
export function planSetBinding(db: AppDb, projectId: string): ApprovalPlanSetBinding | null {
  const p = shippedPlanSet(db, projectId);
  if (!p) return null;
  return { documentId: p.id, sha256: fileSha256(p.storedPath) ?? "" };
}

/**
 * THE ITEMS A PERSON MUST ACKNOWLEDGE before approving THIS filing: the reviewer warnings that are
 * measured and hold this track, and the unverified form mappings on a form this track files.
 * `reviewer` is the gate's own report (repository.reviewerGateReportFor).
 */
export function acknowledgementItems(
  reviewerFindings: ReviewerFinding[], unverifiedForms: StoredTemplate[], track: SubmittalTrackType | null,
): ApprovalSheetOpenItem[] {
  return [
    ...reviewerItems(reviewerFindings, track).filter((i) => i.needsAcknowledgement),
    ...formItems(unverifiedForms, track),
  ];
}

// #510 S2 (design 2b): a rule's BLOCKER the check policy lowered ("would hold once ... verified", a
// seeded utility item, an absence check or document slot whose certainty work is pending) is an item to
// acknowledge too. Before S2 each of these refused staging until a named person recorded an override;
// lowered, it must not ride an automatic filing with no person's tick. One predicate with the policy's
// own list (policyLowered.isPolicyLoweredHold); a hold lowered to a callout is listed and ticked as well.
function reviewerItems(findings: ReviewerFinding[], track: SubmittalTrackType | null): ApprovalSheetOpenItem[] {
  return findings
    .filter((f) => (f.severity === "warning" || isPolicyLoweredHold(f)) && scopeHoldsTrack(findingHoldScope(f), track))
    .map((f) => {
      const measured = MEASURED_FINDING_IDS.has(f.id);
      const lowered = isPolicyLoweredHold(f);
      return {
        key: `finding:${f.id}`, kind: "reviewer_warning", id: f.id, title: s(f.title),
        text: s(f.cityFeedback) || s(f.message), action: s(f.designTeamAction),
        measured, needsAcknowledgement: measured || lowered, contentHash: findingContentHash(f),
      };
    });
}

/**
 * #510 S2: A LEARNED HISTORICAL CAUSE THE CHECK POLICY LOWERED (historicalFailures.learnedCauseSeverity:
 * the keywords made it a blocker, its cause's row warns). Before S2 a missing item of such a cause refused
 * staging; now it is an item to acknowledge before Approve & auto-submit. Built by the caller (repository:
 * the cause, its checklist item and its hold scope) and passed in as data; this module only shapes it.
 */
export function learnedCauseItem(input: { itemId: string; signature: string; title: string; why: string; action: string; rootCause: string }): ApprovalSheetOpenItem {
  return {
    key: `learned:${input.itemId}`, kind: "reviewer_warning", id: `learned:${input.itemId}`,
    title: `Learned from past corrections: ${s(input.title)}`, text: s(input.why) || s(input.rootCause), action: s(input.action),
    measured: false, needsAcknowledgement: true,
    contentHash: sha(["learned", s(input.itemId), s(input.signature), s(input.title), s(input.why), s(input.action), s(input.rootCause)]),
  };
}

function formItems(forms: StoredTemplate[], track: SubmittalTrackType | null): ApprovalSheetOpenItem[] {
  return forms.filter((t) => formFiledOnTrack(t, track)).map((t) => ({
    key: `form:${t.templateId}`, kind: "form_mapping", id: `form:${t.templateId}`,
    title: `Unverified form mapping: ${t.def.formName}`,
    text: "Where this form's fields and signature are placed was derived automatically (read from the PDF or mapped by AI), and no person has checked the filled form.",
    action: "Open Build → App Docs, download the filled form and check every field and the signature, then Mark verified — or acknowledge here that you checked it.",
    measured: false, needsAcknowledgement: true, contentHash: formMappingContentHash(t),
  }));
}

// ── #510 S1: THE STAFF TO-DOS (the gate report's `todos`, passed in as data) ──────────────────────
// A to-do is a Keelix data or knowledge gap: never a plan-review hold, always on the sheet of a filing
// it concerns. A FORM INPUT (neededBy holds this track) is an item to acknowledge — one tick each,
// bound to the value shown (#421: a tick counts for that one field; Approve ticks nothing) — unless
// no value is on file: then no tick can confirm it (`missing`), a person enters it. A knowledge gap,
// or a data gap no form of this filing asks for, is listed and never ticked. This module computes
// nothing about the policy: the to-dos arrive already built (it never imports checkPolicy).

/** The to-dos on this filing's sheet: a form input only when its form is this track's; anything
 *  that is not a form input on every sheet. null track = a trackless stage: everything. */
export function todoItems(todos: readonly PolicyTodo[] | undefined, track: SubmittalTrackType | null): ApprovalSheetOpenItem[] {
  return (todos ?? [])
    .filter((t) => !t.neededBy || scopeHoldsTrack(t.neededBy, track))
    .map((t) => {
      const formInput = Boolean(t.neededBy);
      const missing = formInput && t.state === "missing";
      // #580: a form Keelix fills that Stage cannot produce now: its own action (turn downloads on, set
      // the permit path, find or upload the blank), never "enter the value".
      const keelixForm = missing && Boolean(t.docType);
      return {
        key: t.id, kind: "todo" as const, id: t.id, title: s(t.title), text: s(t.text),
        action: keelixForm
          ? `${s(t.action) || "Find the official form (App Docs → Find missing official forms) or upload the blank."} ${t.id === FORMS_UNCHECKED_TODO ? "A tick cannot stand in for a check that could not be made." : "A tick cannot confirm a form that is not there."}`
          : missing
          ? "Enter the value on the project (Manual entry or the Human Review queue). A tick cannot confirm a value that is not on file."
          : formInput ? "Check the value against the documents, then tick it — or correct it on the project, which confirms it." : "Staff to-do: it does not hold this filing.",
        measured: false, needsAcknowledgement: formInput && !missing, ...(missing ? { missing: true } : {}), ...(keelixForm ? { keelixForm: true } : {}), contentHash: s(t.contentHash),
      };
    });
}

/** #580: the to-do repository raises when the required-document list could not be read at all
 *  (repository.keelixFormGapsFor): an unknown, never said as "not on file". */
const FORMS_UNCHECKED_TODO = "todo:form:unreadable";

/** THE REFUSAL LINE OF A MISSING TO-DO — the approve route's and the run's, one wording. A value is
 *  entered; a form Keelix fills (#580) is produced or attached, as its action says; a list of forms
 *  that could not be read is said as not checked. */
export function missingTodoProblem(i: Pick<ApprovalSheetOpenItem, "id" | "title" | "keelixForm">): string {
  if (i.keelixForm && i.id === FORMS_UNCHECKED_TODO) return `not checked: ${i.title} (the required-document list could not be read; a tick cannot stand in for that check)`;
  return i.keelixForm
    ? `not on file: ${i.title} (a tick cannot confirm a form that is not there; Stage must be able to produce it, or it is attached)`
    : `not on file: ${i.title} (a tick cannot confirm it; enter the value)`;
}

/**
 * WHY AN APPROVAL DOES NOT COVER THIS FILING'S FORM-INPUT TO-DOS NOW: each one still missing (never
 * confirmable by a tick), and each one to confirm that the approval's acknowledgements did not tick
 * with the content shown now, against the plan set on file. Empty = every form input this filing
 * needs is on file and confirmed. Read by the approve route (before an approval is minted) and by the
 * run (repository passes the list to automaticSubmitRefusals as `unconfirmedTodos`).
 */
export function todoProblems(
  todos: readonly PolicyTodo[] | undefined, given: ApprovalAcknowledgements | null, planSetNow: ApprovalPlanSetBinding | null,
  track: SubmittalTrackType | null,
): string[] {
  const items = todoItems(todos, track);
  return [
    ...items.filter((i) => i.missing).map(missingTodoProblem),
    ...acknowledgementProblems(items.filter((i) => i.needsAcknowledgement), given, planSetNow),
  ];
}

/** The gate checks whose items the sheet lists one by one elsewhere: the reviewer findings and the
 *  form mappings. Every other warning check is listed as it stands. */
const LISTED_ITEM_BY_ITEM = new Set(["permit-requirements", "ahj-form-mapping-verified"]);

/**
 * EVERY OPEN ITEM OF THIS FILING, for the approval sheet: the items to acknowledge first, then the
 * other reviewer warnings and the submit gate's other warning checks whose scope holds this track.
 */
export function openReviewItems(
  reviewerFindings: ReviewerFinding[], unverifiedForms: StoredTemplate[], gateChecks: SubmitGateCheck[], track: SubmittalTrackType | null,
  todos: readonly PolicyTodo[] = [], learned: readonly ApprovalSheetOpenItem[] = [],
): ApprovalSheetOpenItem[] {
  const findings = reviewerItems(reviewerFindings, track);
  const checks: ApprovalSheetOpenItem[] = gateChecks
    .filter((c) => c.status === "warning" && !LISTED_ITEM_BY_ITEM.has(c.id) && scopeHoldsTrack(gateWarningScope(c), track))
    .map((c) => ({
      key: `gate:${c.id}`, kind: "gate_warning", id: c.id, title: s(c.title),
      text: (c.evidence ?? []).slice(0, 3).map(s).filter(Boolean).join("; ") || s(c.requirement),
      action: s(c.nextAction), measured: false, needsAcknowledgement: false,
      contentHash: sha(["gate", c.id, c.status, c.title, c.evidence ?? []]),
    }));
  const todo = todoItems(todos, track);
  return [
    ...todo.filter((i) => i.missing),
    ...findings.filter((i) => i.needsAcknowledgement),
    ...learned,
    ...formItems(unverifiedForms, track),
    ...todo.filter((i) => i.needsAcknowledgement),
    ...findings.filter((i) => !i.needsAcknowledgement),
    ...checks,
    ...todo.filter((i) => !i.needsAcknowledgement && !i.missing),
  ];
}

/** An approve request's acknowledgements, read defensively from a request body: anything malformed
 *  is dropped (an item not acknowledged is never invented). */
export function readAcknowledgements(raw: unknown): ApprovalAcknowledgements {
  const o = (raw && typeof raw === "object" ? raw : {}) as { planSet?: unknown; items?: unknown };
  const ps = (o.planSet && typeof o.planSet === "object" ? o.planSet : null) as { documentId?: unknown; sha256?: unknown } | null;
  const items = Array.isArray(o.items) ? o.items : [];
  return {
    planSet: ps && s(ps.documentId) ? { documentId: s(ps.documentId), sha256: s(ps.sha256) } : null,
    items: items
      .map((i) => (i && typeof i === "object" ? i as { id?: unknown; contentHash?: unknown } : {}))
      .map((i) => ({ id: s(i.id), contentHash: s(i.contentHash) }))
      .filter((i) => i.id && i.contentHash)
      .slice(0, 200),
  };
}

const samePlanSet = (a: ApprovalPlanSetBinding | null, b: ApprovalPlanSetBinding | null): boolean =>
  (a?.documentId ?? "") === (b?.documentId ?? "") && (a?.sha256 ?? "") === (b?.sha256 ?? "");

/**
 * WHY THESE ACKNOWLEDGEMENTS DO NOT COVER WHAT NEEDS ONE NOW. Empty only when every item needing an
 * acknowledgement was acknowledged with the same content hash against the same plan set. Nothing
 * needing one → empty (there is nothing to acknowledge, whatever was recorded). Used twice: by the
 * approve route against the sheet the person ticked (refused before an approval is minted), and by
 * the run against the approval's recorded acknowledgements (the run stops at review).
 */
export function acknowledgementProblems(
  required: ApprovalSheetOpenItem[], given: ApprovalAcknowledgements | null, planSetNow: ApprovalPlanSetBinding | null,
): string[] {
  if (!required.length) return [];
  const out: string[] = [];
  if (!given || !samePlanSet(given.planSet, planSetNow)) {
    out.push(given
      ? "the plan set was replaced after the acknowledgements were given — acknowledge again against the plan set on file"
      : "no acknowledgement was recorded with the approval");
    if (!given) out.push(...required.map((i) => `not acknowledged: ${i.title}`));
    return out;
  }
  const byId = new Map(given.items.map((i) => [i.id, i.contentHash]));
  for (const item of required) {
    const hash = byId.get(item.id);
    if (!hash) out.push(`not acknowledged: ${item.title}`);
    else if (hash !== item.contentHash) out.push(`changed since it was acknowledged: ${item.title}`);
  }
  return out;
}

/** THE CHECK RECORDS OF ONE FILING (review-audit draft 07): every passed / not-checked record whose
 *  RULE's scope holds this track (findingHoldScope on the rule's own id, the predicate every open
 *  item uses), passes last. Display only: never acknowledged, never a stop. */
export function checkRecordsForTrack(findings: ReviewerFinding[], track: SubmittalTrackType): ApprovalSheetCheck[] {
  return findings
    .filter((f) => isCheckRecord(f) && scopeHoldsTrack(findingHoldScope({ id: checkRuleId(f), category: f.category }), track))
    .map((f) => ({
      id: f.id,
      outcome: f.checkOutcome as ApprovalSheetCheck["outcome"],
      category: f.category,
      title: f.title,
      text: f.message,
      basis: f.ruleBasis?.label ?? "",
    }))
    .sort((a, b) => (a.outcome === b.outcome ? 0 : a.outcome === "not_checked" ? -1 : 1));
}
