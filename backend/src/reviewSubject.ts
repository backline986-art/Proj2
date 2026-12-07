// ---------------------------------------------------------------------------
// Standalone review-gate submissions — the sellable surface of the reviewer.
//
// reviewSubjectToProject adapts the small ReviewSubject DTO onto the
// ProjectRecord shape the (pure) engine already consumes, so the internal
// all-in-one product and the AHJ-facing API run the IDENTICAL engine —
// there is one reviewer, packaged twice.
//
// runStandaloneReview is the whole flow: resolve the jurisdiction's adopted-
// codes context → optional plan-set PDF (page renders for the AI pass + text
// extraction) → runReviewPack (deterministic solar / AI general hybrid) →
// persist a review_submissions row (org-scoped for multi-tenant sale).
// ---------------------------------------------------------------------------
import fs from "node:fs";
import path from "node:path";
import { backendDataDir } from "./statePaths";
import type { AppDb } from "./db";
import type { AiPlanReviewResult, LLMProvider, ProjectRecord, ReviewerFinding, ReviewerReport, ReviewSubject, ReviewWorkType } from "../../shared/src/types";
import { resolveEffectiveCodeContext, ensureCodeProfilesResearched } from "./codeProfiles";
import { runReviewPack, reviewPackFor } from "./reviewPacks";
import { createLLMProvider, StubLLMProvider } from "./llm";
import { extractPdfPagesCounted } from "./batchImport";
import { renderPdfPageForVision } from "./pageImages";
import { TEXTLESS_PAGE_WHY, visionSheetGate, type VisionSheetGate } from "./visionSheetGate";
import { printedKindsNotSaved, printedSecretKindsInWords, printedSecretValues, projectKnownSecrets, redactPrintedSecretIds, statedNonSecretNumbers, unheldPrintedSecretKinds, type KnownSecret } from "./projectSecrets";
import { withModelSecrets } from "./modelPayloadScan";
import { redactSecretValues } from "../../shared/src/portalSafety";
import { DESIGN_NOTE_SOURCES } from "../../shared/src/exportLimiting";
import { readImageSheetListings } from "./imageSheetListings";
import { IMAGE_SHEET_LISTING_COVERAGE_KEY, IMAGE_SHEET_LISTING_READINGS_KEY, packageListings } from "./codeReviewRules";
import { addAuditLog } from "./audit";
import { logger } from "./logger";
import { id } from "./ids";
import { asJson, parseJson, text as s } from "./json";
import { nowIso } from "./time";

interface Row { [key: string]: unknown }

/** Adapt the DTO onto the engine's ProjectRecord contract. Synthetic id; every
 *  field the engine reads is populated; `fields` land in parserSnapshot verbatim
 *  (the engine's fieldValue() reads that bag defensively). */
export function reviewSubjectToProject(subject: ReviewSubject, submissionId: string): ProjectRecord {
  const fields: Record<string, string> = {};
  for (const [k, v] of Object.entries(subject.fields ?? {})) {
    if (v == null) continue;
    fields[k] = String(v);
  }
  // Jurisdiction keys are read from the payload too (baseline rules).
  fields.state = fields.state || subject.state;
  fields.ahj = fields.ahj || subject.ahj;
  if (subject.utility) fields.utility = fields.utility || subject.utility;
  if (subject.system?.sizeDcKw != null) fields.dcKw = fields.dcKw || String(subject.system.sizeDcKw);
  if (subject.system?.sizeAcKw != null) fields.acKw = fields.acKw || String(subject.system.sizeAcKw);

  return {
    id: submissionId,
    clientId: null,
    homeownerName: subject.applicant?.name || "",
    projectAddress: subject.applicant?.address || "",
    city: subject.applicant?.city || "",
    state: subject.state,
    zip: subject.applicant?.zip || "",
    ahj: subject.ahj,
    utility: subject.utility || "",
    accountNumber: "",
    meterNumber: "",
    systemSizeDcKw: subject.system?.sizeDcKw ?? null,
    systemSizeAcKw: subject.system?.sizeAcKw ?? null,
    interconnectionMethod: subject.system?.interconnectionMethod || "",
    status: "review_only",
    parserSnapshot: fields,
  } as unknown as ProjectRecord;
}

export interface ReviewSubmissionRecord {
  id: string;
  orgId: string;
  workType: ReviewWorkType;
  state: string;
  ahj: string;
  status: "complete" | "failed";
  report: ReviewerReport | null;
  aiSummary: string;
  /** Whether a plan-set PDF was uploaded with this submission. The server-side file path stays in
   *  `review_submissions.planset_path` and never leaves the server (#392): this record is what the
   *  review API serializes to every tenant, and an absolute path there teaches a client the
   *  server's disk layout while giving it nothing it can use (no route serves the file). */
  hasPlanset: boolean;
  createdAt: string;
}

function mapSubmission(row: Row): ReviewSubmissionRecord {
  return {
    id: s(row.id),
    orgId: s(row.org_id),
    workType: (s(row.work_type) || "general") as ReviewWorkType,
    state: s(row.state),
    ahj: s(row.ahj),
    status: s(row.status) === "failed" ? "failed" : "complete",
    report: parseJson<ReviewerReport | null>(s(row.report_json), null),
    aiSummary: s(row.ai_summary),
    hasPlanset: s(row.planset_path) !== "",
    createdAt: s(row.created_at),
  };
}

export function getReviewSubmission(db: AppDb, orgId: string, submissionId: string): ReviewSubmissionRecord | null {
  const row = db.get<Row>("SELECT * FROM review_submissions WHERE id = ? AND org_id = ?", [submissionId, orgId]);
  return row ? mapSubmission(row) : null;
}

export function listReviewSubmissions(db: AppDb, orgId: string, limit = 50): ReviewSubmissionRecord[] {
  return db
    .query<Row>("SELECT * FROM review_submissions WHERE org_id = ? ORDER BY created_at DESC LIMIT ?", [orgId, Math.max(1, Math.min(200, limit))])
    .map(mapSubmission);
}

const REVIEW_FILES_DIR = () => path.join(backendDataDir(), "review-submissions");

// WHAT AN UPLOADED PLAN SET'S TEXT FEEDS (#532). The deterministic checks used to read the first
// 20,000 characters of the first 40 pages: a real ~25-page set ran to ~36,000 characters, so the
// back half — where the cut sheets and certificates sit — was never read. They now read every page
// (up to REVIEW_TEXT_MAX_PAGES; a longer set's unread pages are named on the report). The AI second
// opinion's text is a PROMPT and keeps its old size: nothing new is sent to the model.
/** Pages of an uploaded plan set whose text the deterministic checks read. */
export const REVIEW_TEXT_MAX_PAGES = 200;
/** Characters of plan text handed to the AI second opinion (reviewPlanSetGeneral) — unchanged. */
export const REVIEW_AI_TEXT_CHARS = 20000;
/** First sheets rendered for the AI second opinion (intake triage) — unchanged. */
const REVIEW_AI_PAGE_IMAGES = 6;

/** The text checks did not read the whole plan set: say which pages they did not read. `total`
 *  null = the text could not be extracted at all, so no page was read (and the count is unknown). */
export function unreadPagesFinding(read: number, total: number | null): ReviewerFinding {
  const failed = total == null;
  const unread = failed ? "" : total - read === 1 ? `Page ${total} was` : `Pages ${read + 1}–${total} were`;
  return {
    id: "reviewer.plan.text-pages-not-read",
    severity: "callout",
    category: "plan_set",
    title: failed ? "Plan set text not read" : "Plan set only partly read",
    message: failed
      ? "The plan set's text could not be extracted, so the text checks read none of its pages; nothing stated only in the plan set is reflected in this report."
      : `The plan set has ${total} pages; the text checks read pages 1–${read}. ${unread} not read, so nothing stated only there is reflected in this report.`,
    cityFeedback: "",
    designTeamAction: failed
      ? "Review the plan set by hand, or re-export it as a standard PDF and submit it again."
      : `Review page${total - read === 1 ? ` ${total}` : `s ${read + 1}–${total}`} by hand, or submit the plan set in parts.`,
    evidenceNeeded: [],
    codeReferences: [],
    installerCallout: false,
    evidenceStatus: "missing",
    evidenceFound: [{
      kind: "absence_check",
      label: "Pages not read",
      source: "Plan-set text extraction",
      excerpt: failed ? "Text extraction failed: 0 pages read." : `Read ${read} of ${total} pages (cap ${REVIEW_TEXT_MAX_PAGES}).`,
      confidence: "high",
      pageHint: "",
      screenshotPath: "",
      verifier: "rule_engine",
      note: failed ? "The plan set could not be parsed for text." : "The text checks read at most the first pages of an uploaded plan set.",
    }],
  };
}

/** The full standalone review flow. Never leaks internals: a failure records a
 *  failed submission with the reason instead of a 500 with a stack.
 *  `opts.llm` replaces the configured provider (tests; no spend). */
export async function runStandaloneReview(
  db: AppDb,
  orgId: string,
  subject: ReviewSubject,
  planset?: { buffer: Buffer; filename: string },
  opts: { llm?: LLMProvider } = {},
): Promise<{ submission: ReviewSubmissionRecord; report: ReviewerReport; ai: AiPlanReviewResult | null }> {
  const submissionId = id();
  const ts = nowIso();
  const ctx = resolveEffectiveCodeContext(db, subject.state, subject.ahj);
  // AUTONOMY: first contact with an un-profiled jurisdiction auto-queues web
  // research for its missing layers (state default + this county/city) so the
  // next review runs against seeded adopted-code data without anyone asking.
  if (!ctx.verified) ensureCodeProfilesResearched(db, subject.state, subject.ahj);
  const project = reviewSubjectToProject(subject, submissionId);
  // The subject's own account/meter (and any parser alias), and every id its own text prints under a
  // label (#622 part B; the plan set's text is added once it is read below): what no page image may
  // show and no text may carry (rule 2). Every model call below runs with them in scope, so the door's
  // value scan (modelPayloadScan) knows them on this route too — it has no project context.
  const knownSecrets: KnownSecret[] = projectKnownSecrets(project);
  const secrets: string[] = [...new Set(knownSecrets.map((k) => k.value))];
  const addPrintedIds = (texts: readonly unknown[]) => {
    for (const k of printedSecretValues(texts, statedNonSecretNumbers(project))) {
      if (!knownSecrets.some((x) => x.kind === k.kind && x.value === k.value)) knownSecrets.push(k);
      if (!secrets.includes(k.value)) secrets.push(k.value);
    }
  };
  const snapshot = project.parserSnapshot as Record<string, string>;
  // What the title-block-only-sheet read found is written by that read alone, never by the caller.
  delete snapshot[IMAGE_SHEET_LISTING_READINGS_KEY];
  delete snapshot[IMAGE_SHEET_LISTING_COVERAGE_KEY];
  const llm = opts.llm ?? createLLMProvider();
  const pack = reviewPackFor(subject.workType);

  // RULE 2 WHEN THE SUBJECT HOLDS NO VALUE TO MASK WITH (#622). The sheet mask and the text scrub are
  // keyed on values: the account/meter the subject posts, and (part B) every id the plan prints under
  // a label, which is read off its text. A plan set that prints a meter, account or utility-id label
  // whose id cannot be read, of a kind the subject did NOT post (projectSecrets.unheldPrintedSecretKinds,
  // the one test), sends nothing to the AI pass: no sheet and no text, because neither can be cleaned of
  // a number nobody can find. The report says the AI review did not run and why (runReviewPack).
  const withheldWhy = (texts: readonly unknown[]): string | undefined => {
    const unheld = unheldPrintedSecretKinds(texts, project);
    return unheld.length
      ? `AI review not run (rule 2): the plan prints a label for ${printedSecretKindsInWords(unheld)} whose value cannot be read from its text and was not given with this review, so none of its sheets or text were sent to the AI pass. Give it with the review (it is used only to mask it), or have a person read the sheets.`
      : undefined;
  };
  // A sheet with no usable text layer (under 40 letters and digits: outlinedTextPages.hasUsableTextLayer)
  // is never sent (#622 part B): the mask finds a number in the text layer, and that sheet has none to
  // find it in, whatever the subject gave.

  // Persist the plan set (if provided) so the report's evidence can be revisited.
  let plansetPath = "";
  let pageImagesBase64: string[] = [];
  let extractedText = subject.fields?.splitPagesText ? String(subject.fields.splitPagesText) : "";
  let unreadPages: { read: number; total: number | null } | null = null;
  addPrintedIds([extractedText]);
  let aiWithheld = withheldWhy([extractedText, ...DESIGN_NOTE_SOURCES.map((key) => snapshot[key])]);
  let sheetsNotSent = 0;
  let sheetGate: VisionSheetGate | null = null;
  if (planset && planset.buffer.length > 0) {
    fs.mkdirSync(REVIEW_FILES_DIR(), { recursive: true });
    plansetPath = path.join(REVIEW_FILES_DIR(), `${submissionId}.pdf`);
    fs.writeFileSync(plansetPath, planset.buffer);
    let pages: string[] = [];
    try {
      // The page count comes from the SAME pdf.js parse as the text: a second parser's count (the
      // pdf-lib raster count) could fail alone and silently drop what the cap left unread.
      const extracted = await extractPdfPagesCounted(plansetPath, REVIEW_TEXT_MAX_PAGES);
      pages = extracted.pages;
      if (extracted.pageCount > pages.length) unreadPages = { read: pages.length, total: extracted.pageCount };
      const fullText = pages.join("\n");
      if (!extractedText) extractedText = fullText.slice(0, REVIEW_AI_TEXT_CHARS);
      // The solar pack's plan-text checks read splitPagesText — every page of it.
      if (fullText && !snapshot.splitPagesText) snapshot.splitPagesText = fullText;
      addPrintedIds([fullText, ...pages]);
      aiWithheld = aiWithheld ?? withheldWhy([fullText]);
      // Render the first sheets for the AI vision pass (intake triage).
      const renderCount = aiWithheld ? 0 : Math.min(pages.length || 1, REVIEW_AI_PAGE_IMAGES);
      // RULE 2 (#612): each sheet through the reviewer's mask; a sheet carrying a secret it cannot
      // paint over is not sent (the AI pass then sees fewer sheets, never the number).
      // #622: the one per-sheet answer (visionSheetGate): no usable text layer, or mostly picture while
      // the plan prints a label of a kind the subject gave no value of → that sheet is not sent.
      sheetGate = await visionSheetGate(planset.buffer, pages, printedKindsNotSaved([extractedText, fullText, ...DESIGN_NOTE_SOURCES.map((key) => snapshot[key])], project));
      for (let p = 1; p <= renderCount; p++) {
        const refusedWhy = sheetGate.why(p);
        if (refusedWhy) {
          sheetsNotSent++;
          logger.warn("review", `plan sheet ${p} not sent to the AI review: ${refusedWhy === TEXTLESS_PAGE_WHY ? "it has no usable text layer, so an account or meter number on it could not be found or painted over" : "it is mostly a picture and the plan prints an account or meter number that was not given, which the picture may carry"}`);
          continue;
        }
        try {
          const image = await renderPdfPageForVision(plansetPath, p, secrets, 1.4);
          if (image.ok) pageImagesBase64.push(image.png.toString("base64"));
          else {
            sheetsNotSent++;
            logger.warn("review", `plan sheet ${p} not sent to the AI review: ${image.reason}`);
          }
        } catch { /* skip unrenderable page */ }
      }
    } catch (err) {
      logger.warn("review", `plan-set extraction failed: ${err instanceof Error ? err.message : String(err)}`);
      // No page's text was read: the report says so rather than reading as a clean plan set.
      pages = [];
      unreadPages = { read: 0, total: null };
    }
    // LISTING MARKS ON TITLE-BLOCK-ONLY SHEETS (#532): only for the solar pack (the only one with
    // the UL LISTINGS rule), and only for the listings the text left unshown — the rule's own
    // reader decides, so a set whose text shows both pays for nothing.
    if (pack.deterministic && pages.length) {
      const shown = packageListings(project);
      const want = { module: !shown.module, racking: !shown.racking };
      if ((want.module || want.racking) && aiWithheld) {
        // The same refusal (#622): no sheet of this plan set goes to any vision read.
        snapshot[IMAGE_SHEET_LISTING_COVERAGE_KEY] = "The plan set's sheets were not checked for listing marks by vision: the plan prints an account or meter number that was not given with this review (rule 2).";
      } else if (want.module || want.racking) {
        try {
          // The gate is set beside the page texts above; were it missing, every kind counts as unsaved.
          const gate = sheetGate ?? await visionSheetGate(null, pages, ["meter", "account", "utility-id"]);
          const read = await withModelSecrets(knownSecrets, () => readImageSheetListings(llm instanceof StubLLMProvider ? null : llm, planset.buffer, pages, { want, secrets, sheetGate: gate }));
          snapshot[IMAGE_SHEET_LISTING_READINGS_KEY] = JSON.stringify(read.readings);
          if (read.coverage) snapshot[IMAGE_SHEET_LISTING_COVERAGE_KEY] = read.coverage;
        } catch (err) {
          // Never the response: only that the read failed.
          logger.warn("review", `image-sheet listing read failed: ${err instanceof Error ? err.message : String(err)}`);
          // An unknown, said as one: not even which sheets would have qualified is known.
          snapshot[IMAGE_SHEET_LISTING_COVERAGE_KEY] = "The plan set's sheets could not be checked for listing marks: the read failed, so no sheet was read by vision.";
        }
      }
    }
  }

  // Every sheet the solar pack would have shown the AI pass was refused for rule 2: say so, rather
  // than leave an AI section that reads as if the review ran and found nothing.
  if (!aiWithheld && pack.deterministic && sheetsNotSent > 0 && pageImagesBase64.length === 0) {
    aiWithheld = "AI review not run (rule 2): none of the plan set's first sheets could be sent without risking an account or meter number (a sheet with no usable text layer, or a number that could not be painted over). Have a person read the sheets.";
  }
  if (aiWithheld) {
    pageImagesBase64 = [];
    extractedText = "";
  }
  // The plan text the AI pass reads, scrubbed of the subject's own account/meter (#622): the mask
  // covered the sheets and nothing covered the text. The call runs with the same values in scope.
  // Then every id still printed under a label (the shared predicate, part B).
  extractedText = redactPrintedSecretIds(redactSecretValues(extractedText, secrets), { stated: statedNonSecretNumbers(project) });

  const { report, ai } = await withModelSecrets(knownSecrets, () => runReviewPack({
    workType: subject.workType,
    project,
    ctx,
    llm,
    pageImagesBase64,
    extractedText,
    // AI second opinion beside the deterministic solar pack only when there is
    // something visual/textual for it to read.
    includeAiSecondOpinion: pack.deterministic && (pageImagesBase64.length > 0),
    aiWithheld,
  }));
  // A set longer than the text cap: the report names what the text checks never read.
  if (unreadPages) report.findings.push(unreadPagesFinding(unreadPages.read, unreadPages.total));

  db.run(
    `INSERT INTO review_submissions
      (id, org_id, work_type, state, ahj, status, subject_json, report_json, ai_summary, planset_path, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [submissionId, orgId, subject.workType, subject.state, subject.ahj, "complete", asJson(subject), asJson(report), ai?.summary || "", plansetPath, ts],
  );
  addAuditLog(db, null, "system", "review-gate", "review.submitted", {
    submissionId, orgId, workType: subject.workType, state: subject.state, ahj: subject.ahj,
    blockers: report.findings.filter((f) => f.severity === "blocker").length,
    codeProfileSource: ctx.source,
  });
  return { submission: getReviewSubmission(db, orgId, submissionId)!, report, ai };
}
