import { randomUUID } from "node:crypto";
import { isPlanAnswerKey } from "../../shared/src/planLookupQuestions";
import { DEFAULT_ORG_ID, type AppDb } from "./db";
import type { ProjectRecord } from "../../shared/src/types";
import { firstEmail, looksLikeEmail } from "../../shared/src/emailAddress";
import { HttpError } from "./httpError";
import { getProjectDetail, updateProject } from "./repository";
import { resolveValuation } from "./valuation";
import { nowIso } from "./time";
import { logger } from "./logger";
import { formFactQuestions } from "./bcdChecklistFacts";
import { issuingAgencyFor } from "./permitProcess";
import { resolvePermitPath } from "./permitPath";
import { iowaPvWorksheetValues } from "./iowaPvWorksheet";
import { pvWorksheetRequirement } from "./requiredDocuments";
import { SYSTEM_NEWNESS_CANONICAL_OPTIONS, SYSTEM_NEWNESS_KEY, jobSystemNewness, operatorPolicyAnswer, parsePerJobPortalQuestion, textNamesPortalQuestion } from "../../shared/src/perJobQuestions";
import { addAuditLog } from "./audit";

// Per-project client intake requests.
//
// When a submittal needs data that isn't on the uploaded documents — project
// valuation (contract cost), homeowner email, homeowner phone — we generate a
// tokenized, no-login link. The installer opens it, sees only the missing fields
// pre-filled with whatever we know, and submits. Answers write straight to the
// project snapshot via updateProject().
//
// PORTAL QUESTIONS: on top of the fixed field list, each request carries the
// portal's own per-job questions this project cannot answer yet (financing/
// ownership, community-solar participation, …) sourced from the shared portal
// question bank. The portal detected for the project decides which questions are
// asked — "if PGE detected, ask PGE questions". The installer answers with
// EXACTLY the portal's options (no free text; classified questions are rigid),
// and the answer lands in the project column the binding names. Only the
// question TEXT/classification is shared knowledge; every answer is project
// data, org-scoped through the project.
//
// SECURITY: the public form exposes ONLY the requested submittal fields plus the
// homeowner name + address (so the client knows which project it is). It never
// exposes utility account/meter numbers, portal credentials, or internal status.
// Portal questions bound to portal-identity keys (state/ahj/utility — they
// decide WHICH portal a filing goes to) or secret-shaped keys are refused at
// append time AND at read time, so a no-login token can never repoint a filing
// or echo a secret.

export type IntakeField = "jobValue" | "homeownerEmail" | "homeownerPhone";

export const INTAKE_FIELD_LABELS: Record<IntakeField, string> = {
  jobValue: "Project contract / installed cost (USD)",
  homeownerEmail: "Homeowner email",
  homeownerPhone: "Homeowner phone",
};

const ALL_FIELDS: IntakeField[] = ["jobValue", "homeownerEmail", "homeownerPhone"];

// ---------------------------------------------------------------------------
// DOCUMENTS THE JOB IS MISSING (#731).
//
// A job sent with a plan set only stopped at "Interconnection (NEM) staging is waiting on the
// customer's utility bill … upload the bill or send an intake request", and the intake request asked
// only for the installed price: the client had no way to answer, and the tracker said "Ready to file".
// The request now also asks for the documents only the client can send, each with its own box on the
// link (the upload is clientPortalUpload.submitIntakeLinkDocuments, attached to THIS job):
//   · utility_bill — the NEM application waits on it (QC's own named wait, a pending review item of
//     WAITING_ON_BILL_ISSUE_TYPE, on a job whose NEM filing is still to be made) and none is on file.
//   · meter_photo — offered beside the bill, not required, when the wait names the meter number.
//   · structural_letter — the document inventory lists the sealed structural letter as a BLOCKING
//     missing row, judged only once a plan set is on file (the letter is often bound into it).
// A document is never a required answer to the form's Submit: the price can be sent without the bill.
// ---------------------------------------------------------------------------

export type IntakeDocument = "utility_bill" | "meter_photo" | "structural_letter";

export const INTAKE_DOCUMENT_LABELS: Record<IntakeDocument, string> = {
  utility_bill: "Utility bill",
  meter_photo: "Meter photo",
  structural_letter: "Structural calculations",
};

const ALL_DOCUMENTS: IntakeDocument[] = ["utility_bill", "meter_photo", "structural_letter"];

/** The doc types on the job that answer an asked document (the engineer's letter goes by three names). */
const DOCUMENT_ON_FILE_TYPES: Record<IntakeDocument, string[]> = {
  utility_bill: ["utility_bill"],
  meter_photo: ["meter_photo"],
  structural_letter: ["structural_letter", "stamped_plans", "engineering_letter"],
};

export interface IntakeDocumentAsk { doc: IntakeDocument; required: boolean }

function isIntakeDocument(v: unknown): v is IntakeDocument {
  return typeof v === "string" && (ALL_DOCUMENTS as string[]).includes(v);
}

function documentOnFile(db: AppDb, projectId: string, doc: IntakeDocument): boolean {
  const types = DOCUMENT_ON_FILE_TYPES[doc];
  return Boolean(db.get(
    `SELECT 1 AS x FROM project_documents WHERE project_id = ? AND doc_type IN (${types.map(() => "?").join(",")}) LIMIT 1`,
    [projectId, ...types],
  ));
}

/** A read of this document the client sent through the link is still running (a background read,
 *  started under 30 minutes ago): the page says "received", the tracker stops asking. A read that
 *  fails goes to a person (the row turns unsorted) and the ask comes back. */
const LINK_READ_FRESH_MS = 30 * 60 * 1000;
function documentBeingRead(db: AppDb, projectId: string, doc: IntakeDocument): boolean {
  try {
    const since = new Date(Date.now() - LINK_READ_FRESH_MS).toISOString();
    const rows = db.query<{ files_json: string }>(
      `SELECT files_json FROM email_intake_messages
        WHERE project_id = ? AND status = 'reading' AND substr(message_key, 1, 21) = 'client-portal:intake:' AND created_at >= ?`,
      [projectId, since],
    );
    return rows.some((r) => {
      try { return (JSON.parse(r.files_json || "[]") as Array<{ slot?: string; refused?: string }>).some((f) => f.slot === doc && !f.refused); } catch { return false; }
    });
  } catch { return false; }
}

/** Where an asked document stands: on the job, being read, or still owed. */
export function intakeDocumentState(db: AppDb, projectId: string, doc: IntakeDocument): "on_file" | "reading" | "open" {
  if (documentOnFile(db, projectId, doc)) return "on_file";
  return documentBeingRead(db, projectId, doc) ? "reading" : "open";
}

/** The documents this job is missing that only the client can send (see the block above). */
export async function missingIntakeDocuments(db: AppDb, project: ProjectRecord): Promise<IntakeDocumentAsk[]> {
  const out: IntakeDocumentAsk[] = [];
  try {
    const { WAITING_ON_BILL_ISSUE_TYPE } = await import("./qc");
    const { requiredTracks, trackHasFiling } = await import("./submittalTracks");
    const required = requiredTracks(project);
    const nemOpen = required.includes("nem") && !trackHasFiling(db, project.id, "nem", required);
    const waits = nemOpen
      ? db.query<{ field_name: string }>(
          "SELECT DISTINCT field_name FROM human_review_items WHERE project_id = ? AND status = 'pending' AND issue_type = ?",
          [project.id, WAITING_ON_BILL_ISSUE_TYPE],
        ).map((r) => String(r.field_name || ""))
      : [];
    if (waits.length && !documentOnFile(db, project.id, "utility_bill")) {
      out.push({ doc: "utility_bill", required: true });
      if (waits.includes("meterNumber") && !documentOnFile(db, project.id, "meter_photo")) out.push({ doc: "meter_photo", required: false });
    }
  } catch (err) {
    logger.warn("intake", `could not tell whether the job waits on the bill: ${err instanceof Error ? err.message : String(err)}`, { projectId: project.id });
  }
  try {
    const planOnFile = Boolean(db.get("SELECT 1 AS x FROM project_documents WHERE project_id = ? AND doc_type = 'plan_set' LIMIT 1", [project.id]));
    if (planOnFile && !documentOnFile(db, project.id, "structural_letter")) {
      const { documentInventory } = await import("./requiredDocuments");
      if (documentInventory(db, project).missingBlocking.some((d) => d.docType === "structural_letter")) out.push({ doc: "structural_letter", required: true });
    }
  } catch (err) {
    logger.warn("intake", `could not read the job's document inventory: ${err instanceof Error ? err.message : String(err)}`, { projectId: project.id });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Portal per-job questions (build on the shared question bank).
// ---------------------------------------------------------------------------

/** One per-job question a portal asks that the project record cannot answer.
 *  `key` is the binding the answer lands in (a project snapshot key); `label` is
 *  the portal's own wording; `options` are exactly the portal's choices. */
export interface PortalIntakeQuestion {
  key: string;
  label: string;
  options: string[];
  portalType?: string;
  /** The bank's PortalQuestionKind for this question, when it came from the bank.
   *  Only "bound-empty" is load-bearing here — see OPERATOR_POLICY_ANSWERS
   *  (shared/src/perJobQuestions.ts) and policySettles below. */
  kind?: string;
  /** Set when the installer explicitly answered "I'm not sure" — the operator
   *  resolves it instead of the automation guessing. */
  unsure?: boolean;
}

/** Sentinel answer value: "I'm not sure — ask my coordinator". Never written to
 *  the project; marks the question for the operator instead of guessing. */
export const INTAKE_UNSURE = "__unsure__";

// Keys a public token-holder must never write or see echoed. state/ahj/utility
// decide WHICH PORTAL a filing goes to (updateProject honors them when given —
// see the identity guard there); account/meter numbers are exactly what the
// SECURITY note above promises never to expose on this form.
const PUBLIC_KEY_DENYLIST = new Set(["state", "ahj", "utility", "accountNumber", "meterNumber", "clientId", "client_id"]);
const SECRET_KEY_PATTERN = /password|secret|token|ssn|social|credential|account|meter/i;
// Binding names are code identifiers, not prose — reject anything else so a
// corrupt/malicious shared-bank row can never smuggle SQL or markup via a key.
const BINDING_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

function publicSafeQuestionKey(key: string): boolean {
  return BINDING_KEY_PATTERN.test(key) && !PUBLIC_KEY_DENYLIST.has(key) && !SECRET_KEY_PATTERN.test(key);
}

// The per-job answer COLUMNS (migration v17). resolveRecipeFieldValues reads the
// column directly ("an answer the intake link wrote five minutes ago must reach
// replay either way" — portalRecipes.ts), so an intake answer bound to one of
// these lands in the column as well as the snapshot. Column names are literals
// from this allowlist — never derived from bank data.
const PER_JOB_ANSWER_COLUMNS: Record<string, string> = {
  ownershipModel: "ownership_model",
  systemConfiguration: "system_configuration",
  disconnectWithin10ft: "disconnect_within_10ft",
};

/** Current per-job-answer column values for a project ({} on a pre-v17 DB). */
function perJobColumnAnswers(db: AppDb, projectId: string): Record<string, string> {
  try {
    const row = db.get<Record<string, unknown>>(
      "SELECT ownership_model, system_configuration, disconnect_within_10ft FROM projects WHERE id = ?",
      [projectId],
    );
    return {
      ownershipModel: str(row?.ownership_model),
      systemConfiguration: str(row?.system_configuration),
      disconnectWithin10ft: str(row?.disconnect_within_10ft),
    };
  } catch { return {}; }
}

// Returns either flat question rows or the live bank's track-grouped shape —
// both are normalized the same way the module lookup's result is.
type PortalQuestionSource = (db: AppDb, project: ProjectRecord) => unknown;

// Explicit wiring wins over the module lookup — the question bank can register
// itself here, and tests inject a deterministic bank without a live module.
let questionSource: PortalQuestionSource | null = null;
export function setPortalQuestionSource(fn: PortalQuestionSource | null): void {
  questionSource = fn;
}

/** The shared portal question bank for this project, normalized and filtered to
 *  publicly safe, rigidly answerable (has options) questions. Empty when the
 *  bank module isn't built yet — intake links keep working without it. */
function formFactIntakeQuestions(project: ProjectRecord): PortalIntakeQuestion[] {
  try {
    const checklistApplies = String(project.state ?? "").trim().toUpperCase() === "OR" && resolvePermitPath(project).path !== "engineered";
    const agency = issuingAgencyFor(project, "building")?.value ?? issuingAgencyFor(project, "electrical")?.value ?? null;
    // A state PV worksheet owed (Iowa SFM): its multiple-choice questions (line vs load side, the
    // feeder row, dwelling units) ride the same mechanism. Free-text unknowns (module Voc, the
    // site low, the service conductor) cannot be rigidly answered here and are listed as missing
    // on the filled worksheet instead.
    const worksheet = pvWorksheetRequirement(project) ? iowaPvWorksheetValues(project).questions.filter((q) => q.options.length >= 2) : [];
    return [...formFactQuestions(project, { checklistApplies, issuingAgency: agency }), ...worksheet]
      .map((q) => ({ key: q.key, label: q.label, options: q.options, kind: q.kind }));
  } catch {
    return [];
  }
}

async function bankQuestionsForProject(db: AppDb, project: ProjectRecord): Promise<PortalIntakeQuestion[]> {
  try {
    if (questionSource) return normalizeQuestions(flattenBankTracks(await questionSource(db, project)));
    // Variable specifier on purpose: the bank module may not exist yet in this
    // checkout, and a literal import would fail typecheck/boot without it.
    const bankModule = "./portalQuestionBank";
    const mod = (await import(bankModule)) as {
      questionsForProject?: (db: AppDb, project: ProjectRecord) => unknown;
    };
    if (typeof mod?.questionsForProject !== "function") return [];
    return normalizeQuestions(flattenBankTracks(await mod.questionsForProject(db, project)));
  } catch (err) {
    // Bank not built yet → expected, quiet. A PRESENT but broken bank must be
    // seen: silently producing zero questions is the failure class this whole
    // feature exists to kill (a portal question nobody was asked).
    const code = (err as { code?: string } | null)?.code ?? "";
    if (code !== "ERR_MODULE_NOT_FOUND" && !/Cannot find (module|package)/i.test(String((err as Error)?.message ?? ""))) {
      logger.warn("intake", "portal question bank failed — intake link created without portal questions", {
        error: String((err as Error)?.message ?? err),
      });
    }
    return [];
  }
}

// Canonical answer vocabularies for the v17 per-job bindings, used when the
// recipe's recorded step did not capture the portal's dropdown options. These
// exact strings pass renderPerJobAnswer (portalRecipes.ts) unchanged — they ARE
// the portal-worded canon replay files — so a rigid select stays possible even
// for a recipe whose recorder saw only the chosen value.
const CANONICAL_BINDING_OPTIONS: Record<string, string[]> = {
  ownershipModel: ["Customer-Owned", "Third-Party Owned", "Lease", "PPA"],
  systemConfiguration: ["Behind the Meter", "Community Solar"],
  disconnectWithin10ft: ["Yes", "No"],
  // New vs existing system (#379): stored in the snapshot under its own key (no v17 column), and asked
  // in words the one mapping reads; a recipe that recorded the portal's own options asks those.
  [SYSTEM_NEWNESS_KEY]: [...SYSTEM_NEWNESS_CANONICAL_OPTIONS],
};

// ---------------------------------------------------------------------------
// OPERATOR POLICY ANSWERS — a standing answer for a per-job binding.
//
// The table is DATA in shared/src/perJobQuestions.ts (OPERATOR_POLICY_ANSWERS, with
// its reasons), so the intake here and the replay's answer to a required control its
// recipe never recorded (portal-bot unrecordedControls) read the SAME standing answer,
// by the same key. It is the LOWEST-ranked answer source: projectAnswer() consults
// the parser snapshot, the project record, and the v17 per-job column FIRST, so
// anything recorded for a specific project still wins.
export { operatorPolicyAnswer };

/** True when the operator's standing answer settles this question, so nobody
 *  should be asked it.
 *
 *  THE "bound-empty" CARVE-OUT IS LOAD-BEARING. A bank question of kind
 *  "bound-empty" means the RECIPE has a step bound to this field: replay fills
 *  that control from resolveRecipeFieldValues (portalRecipes.ts), which has no
 *  policy default of its own and resolves "" — so suppressing the question there
 *  would file a BLANK into a required portal control with nothing surfacing it,
 *  strictly worse than asking. Those keep being asked, the answer lands in the
 *  v17 column, and the resolver then resolves it. Drop this clause only once
 *  portalRecipes.ts applies the same policy default.
 *
 *  AN ABSENT KIND IS NOT "NOT bound-empty" — it is "we do not know", and the two
 *  must not be spelled the same way. `kind` only began being persisted by
 *  storedJson in the commit that introduced this function, so every intake
 *  request that was already PENDING carries questions with no kind at all. Read
 *  as `q.kind !== "bound-empty"` those legacy rows suppress, and a legacy
 *  recipe-bound disconnect question then vanishes from the public form while
 *  resolveRecipeFieldValues goes on resolving "" into the required control —
 *  exactly the blank filing the carve-out above exists to prevent, arrived at by
 *  the back door. So an unknown kind degrades to ASKING. The cost of being wrong
 *  in that direction is one needless question on a link already in flight; the
 *  cost in the other is a blank in a live portal application that nothing
 *  surfaces. Live bank questions are unaffected: extractPortalQuestions builds
 *  every PortalQuestion with an explicit kind, and storedJson now persists it. */
function policySettles(q: PortalIntakeQuestion): boolean {
  if (!operatorPolicyAnswer(q.key)) return false;
  return !!q.kind && q.kind !== "bound-empty";
}

// A RECIPE NOTE IS NOT A QUESTION.
//
// autoLearnAdapter records a policy-answered radio as a step whose NOTE is
// `policy default: <the portal's question> → <the answer>` and whose selector is
// css-only; the bank's stepLabel() then falls back to that note, and the whole
// internal string was rendered to a homeowner on a public no-login page.
//
// The note is also a MATCHING KEY — recipeAdapter's conditional-question replay
// skip tests /^policy default:/ on it, and portal_question_overrides is
// PRIMARY-KEYED on its normalized form (a live row reads
// "…:: policy default: do you propose to limit the export capacity? → no").
// So it is cleaned HERE, at the one boundary where it is shown to a person, and
// nowhere upstream: changing stepLabel/normalizeQuestionLabel would silently
// orphan that override row.
const POLICY_NOTE_PREFIX = /^\s*policy default:\s*/i;

function publicQuestionLabel(label: string): string {
  // ANCHORED ON THE PREFIX. A legitimate portal label may contain an arrow
  // ("Line → Load side of the main panel?") and must survive byte-identical.
  if (!POLICY_NOTE_PREFIX.test(label)) return label;
  const body = label.replace(POLICY_NOTE_PREFIX, "");
  // Drop the recorded ANSWER the note carries after the arrow — the LAST arrow,
  // so a question that itself contains one keeps its own wording.
  const cleaned = body.replace(/^([\s\S]*)(?:→|->)\s*\S[\s\S]*$/, "$1").trim();
  return cleaned || body.trim() || label;
}

/** The live question bank returns TRACK-GROUPED results ({track, unanswered:
 *  PortalQuestion[]}, portalQuestionBank.ts). Flatten to question rows tagged
 *  with the track's portal identity; a flat array passes through untouched. */
function flattenBankTracks(raw: unknown): unknown {
  if (!Array.isArray(raw) || !raw.length) return raw;
  if (!raw.every((t) => t && typeof t === "object" && Array.isArray((t as { unanswered?: unknown }).unanswered))) return raw;
  const out: unknown[] = [];
  for (const t of raw as Array<Record<string, unknown>>) {
    for (const q of t.unanswered as Array<Record<string, unknown>>) {
      out.push({ ...q, portalType: str(t.profileKey ?? t.portalHost) || undefined });
    }
  }
  return out;
}

/** Defensive normalization of bank rows: tolerate near-miss field names, keep
 *  only rigid (option-carrying), publicly safe questions, dedupe by binding. */
function normalizeQuestions(raw: unknown): PortalIntakeQuestion[] {
  if (!Array.isArray(raw)) return [];
  const out: PortalIntakeQuestion[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const q = item as Record<string, unknown>;
    const key = str(q.key ?? q.field ?? q.bindsTo ?? q.suggestedBinding);
    const label = publicQuestionLabel(str(q.label ?? q.question ?? q.prompt ?? q.portalLabel));
    const rawOptions = Array.isArray(q.options) ? q.options : Array.isArray(q.choices) ? q.choices : [];
    let options = [...new Set(rawOptions.map((o) => str(o)).filter(Boolean))];
    if (options.length < 2 && CANONICAL_BINDING_OPTIONS[key]) options = CANONICAL_BINDING_OPTIONS[key];
    if (!key || !label || options.length < 2) continue; // not rigidly answerable
    if (!publicSafeQuestionKey(key)) continue;
    // A PLAN QUESTION (#661) is answered from the job's own plans, and what they do not settle goes to
    // STAFF as a one-click card (planQuestionLookup.ts) — never to the client's intake form.
    if (isPlanAnswerKey(key)) continue;
    // DEFENCE IN DEPTH. questionsForProject already keeps only per-job questions,
    // but an injected source, a future bank shape or a stored legacy row could
    // hand us a portal-constant — a question with a FIXED answer, which asking a
    // client for is the whole defect. Checked only when a classification is
    // actually supplied: storedJson does not persist one, so a pending row
    // written before this change must still parse.
    const classification = str(q.classification);
    if (classification && classification !== "per-job") continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      key, label, options,
      portalType: str(q.portalType) || undefined,
      kind: str(q.kind) || undefined,
      unsure: q.unsure === true || undefined,
    });
  }
  return out.slice(0, 20);
}

/** The project's current answer for a question binding: snapshot, then the
 *  normalized top-level record, then the per-job answer column (an answer may
 *  have been written column-only by another tool). Empty string = unanswered. */
function projectAnswer(project: ProjectRecord, key: string, columns: Record<string, string> = {}): string {
  const snap = (project.parserSnapshot || {}) as Record<string, unknown>;
  // NEW VS EXISTING (#379) is answered the way the replay map answers it (jobSystemNewness): a person's
  // own answer, or affirmative existing-system evidence; a person's NEW against that evidence is a
  // conflict, so the question stays open.
  if (key === SYSTEM_NEWNESS_KEY) {
    const evidence = str(snap.hasExistingSystem) || (project.existingSystem?.hasExistingSystem ? "Yes" : "");
    return jobSystemNewness({ personAnswer: str(snap[key]), hasExistingSystem: evidence }).value;
  }
  return str(snap[key]) || str((project as unknown as Record<string, unknown>)[key]) || str(columns[key]);
}

/** THE ONE DEFINITION OF "still needs an answer", shared by every surface: the
 *  bank filter, the public GET, and the required check in the POST.
 *
 *  They MUST agree. If the GET hides a question the POST still requires, a
 *  client is rejected for a question the form never showed them — so this is a
 *  single function rather than three lookalike conditions. */
function questionIsOpen(project: ProjectRecord, q: PortalIntakeQuestion, columns: Record<string, string>): boolean {
  if (projectAnswer(project, q.key, columns)) return false; // parser / record / v17 column already answered it
  if (policySettles(q)) return false;                       // the operator's standing answer settles it
  return true;
}

/** The project's answer on file for a question key ("" = unanswered): the parser snapshot, the
 *  record, then the v17 per-job column — the same lookup questionIsOpen reads. */
export function portalAnswerOnFile(db: AppDb, project: ProjectRecord, key: string): string {
  return projectAnswer(project, key, perJobColumnAnswers(db, project.id));
}

/** THE QUESTIONS A RUN LEFT BLANK FOR A PERSON (#544): every PENDING review item that carries one
 *  (human_review_items.portal_question_json, written by runTriage from the run's own page plan),
 *  in the portal's own words and options. Before the column exists (an old DB) there are none. */
function reviewItemPortalQuestions(db: AppDb, projectId: string): PortalIntakeQuestion[] {
  let rows: Array<{ portal_question_json: string }> = [];
  try {
    rows = db.query<{ portal_question_json: string }>(
      "SELECT portal_question_json FROM human_review_items WHERE project_id = ? AND status = 'pending' AND portal_question_json != '' ORDER BY created_at DESC",
      [projectId],
    );
  } catch { return []; }
  return normalizeQuestions(rows.map((r) => parsePerJobPortalQuestion(r.portal_question_json)).filter(Boolean));
}

/** Questions this project has NOT answered yet — the run's own blanks, the bank's, and the form facts.
 *
 *  ONE QUESTION PER KEY, AND THE RUN'S WINS. The same key can come from a pending review item (the
 *  options the portal offered on the latest run) and from the bank (a recipe's recorded options, or
 *  the canonical vocabulary when the recorder saw none). The answer route validates against THIS
 *  list, so the options the person was shown on the item are the options the route accepts. */
export async function unansweredPortalQuestions(db: AppDb, project: ProjectRecord): Promise<PortalIntakeQuestion[]> {
  // FORM FACTS NO DOCUMENT STATES (bcdChecklistFacts.formFactQuestions — roof layer count, module
  // height per the figures, structure description, a city's zoning sign-off when a county issues):
  // asked through the SAME intake mechanism, answered into the project, read by every form.
  const all = [...reviewItemPortalQuestions(db, project.id), ...await bankQuestionsForProject(db, project), ...formFactIntakeQuestions(project)];
  if (!all.length) return [];
  const seen = new Set<string>();
  const bank = all.filter((q) => (seen.has(q.key) ? false : (seen.add(q.key), true)));
  const columns = perJobColumnAnswers(db, project.id);
  return bank.filter((q) => questionIsOpen(project, q, columns));
}

/** A PORTAL QUESTION ON A REVIEW ITEM CLOSES WHEN IT IS ANSWERED (#544) — by the item itself, the
 *  parser page's panel or the intake link: every pending item whose key now has an answer on file
 *  is marked edited (a person supplied the value), and an older triage note about the same question
 *  is closed with it. Called by the answer doors and by run triage, never a read.
 *
 *  `how` "superseded" (the default for `actor` "run triage"): the answer reached the job through some
 *  OTHER door (a re-parse, a project save) since the item was asked. Triage, and the answer route
 *  before it writes, close it as superseded by the system — not as an edit a person made on the item.
 *
 *  `answered`: the questions the calling door just took an answer for, in the words the person saw
 *  (the parser page's panel and the intake link ask the bank's questions, not an item's). A note is
 *  closed only when it names one of those questions, or a question item closed here, by its LABEL
 *  (textNamesPortalQuestion). With no label for a key, no note is closed. */
export function closeAnsweredPortalQuestionItems(
  db: AppDb,
  projectId: string,
  actor: string,
  answered: ReadonlyArray<{ key: string; label: string }> = [],
  how: "superseded" | "edited" = actor === "run triage" ? "superseded" : "edited",
): number {
  let rows: Array<{ id: string; portal_question_json: string }> = [];
  try {
    rows = db.query<{ id: string; portal_question_json: string }>(
      "SELECT id, portal_question_json FROM human_review_items WHERE project_id = ? AND status = 'pending' AND issue_type = 'Run triage' AND portal_question_json != ''",
      [projectId],
    );
  } catch { return 0; }
  if (!rows.length && !answered.length) return 0;
  const project = getProjectDetail(db, projectId).project;
  const columns = perJobColumnAnswers(db, projectId);
  const named: Array<{ key: string; label: string }> = answered.filter((q) => q.label && projectAnswer(project, q.key, columns));
  let closed = 0;
  for (const row of rows) {
    const q = parsePerJobPortalQuestion(row.portal_question_json);
    if (!q || !projectAnswer(project, q.key, columns)) continue;
    if (how === "superseded") {
      db.run("UPDATE human_review_items SET status = 'approved', updated_at = ? WHERE id = ? AND status = 'pending'", [nowIso(), row.id]);
      addAuditLog(db, projectId, "system", actor, "human_review.superseded", { reviewItemId: row.id, fieldName: q.key, why: "answered on file" });
    } else {
      db.run("UPDATE human_review_items SET status = 'edited', updated_at = ? WHERE id = ? AND status = 'pending'", [nowIso(), row.id]);
      addAuditLog(db, projectId, "human", actor, "human_review.updated", { reviewItemId: row.id, action: "edit", fieldName: q.key, via: "portal-questions" });
    }
    named.push(q);
    closed++;
  }
  for (const q of named) closed += closeLegacyTriageNotesFor(db, projectId, q, "answered");
  return closed;
}

/** THE QUESTION ITEMS THE JOB HAS ALREADY ANSWERED, still pending (#544): asked by a run, then answered
 *  through a door that does not close items (a project save, a re-parse, a column write) — so the key is
 *  no longer an open question, and the answer route would refuse it. Read only: the answer route closes
 *  them, the next triage closes them, and GET /portal-questions reports them so the card reads as
 *  answered. Same predicate as questionIsOpen (projectAnswer), so the two can never disagree. */
export function answeredPortalQuestionItems(db: AppDb, project: ProjectRecord): Array<{ itemId: string; key: string; label: string; answer: string }> {
  let rows: Array<{ id: string; portal_question_json: string }> = [];
  try {
    rows = db.query<{ id: string; portal_question_json: string }>(
      "SELECT id, portal_question_json FROM human_review_items WHERE project_id = ? AND status = 'pending' AND issue_type = 'Run triage' AND portal_question_json != '' ORDER BY created_at DESC",
      [project.id],
    );
  } catch { return []; }
  if (!rows.length) return [];
  const columns = perJobColumnAnswers(db, project.id);
  const out: Array<{ itemId: string; key: string; label: string; answer: string }> = [];
  for (const row of rows) {
    const q = parsePerJobPortalQuestion(row.portal_question_json);
    const answer = q ? projectAnswer(project, q.key, columns) : "";
    if (q && answer) out.push({ itemId: row.id, key: q.key, label: q.label, answer });
  }
  return out;
}

/** The pending triage notes (a 'Run triage' item with no portal_question_json: the agent's finding,
 *  every one written before #544 included) that name this question by its label. */
export function triageNotesNaming(db: AppDb, projectId: string, label: string): string[] {
  let rows: Array<{ id: string; field_name: string; source_excerpt: string }> = [];
  try {
    rows = db.query<{ id: string; field_name: string; source_excerpt: string }>(
      "SELECT id, field_name, source_excerpt FROM human_review_items WHERE project_id = ? AND status = 'pending' AND issue_type = 'Run triage' AND portal_question_json = ''",
      [projectId],
    );
  } catch { return []; }
  return rows
    .filter((row) => textNamesPortalQuestion(row.source_excerpt, label) || textNamesPortalQuestion(row.field_name, label))
    .map((row) => row.id);
}

/**
 * AN OLDER TRIAGE NOTE ABOUT THE SAME QUESTION IS NOT A SECOND ITEM (#544). Once a question is asked as
 * a question, or answered, a triage note that names THAT question (by its label — triageNotesNaming) is
 * closed, so the person meets the question once. Every other note stays: one that only mentions a
 * lease, a third party or ownership is a different finding.
 */
export function closeLegacyTriageNotesFor(db: AppDb, projectId: string, q: { key: string; label: string }, why: "asked" | "answered"): number {
  let closed = 0;
  for (const noteId of triageNotesNaming(db, projectId, q.label)) {
    db.run("UPDATE human_review_items SET status = 'approved', updated_at = ? WHERE id = ? AND status = 'pending'", [nowIso(), noteId]);
    addAuditLog(db, projectId, "system", "portal questions", "human_review.superseded", { reviewItemId: noteId, fieldName: q.key, why });
    closed++;
  }
  return closed;
}

// ---------------------------------------------------------------------------
// Stored request shape.
// ---------------------------------------------------------------------------

interface IntakeRow {
  id: string;
  project_id: string;
  token: string;
  fields_json: string;
  status: string;
  created_at: string;
  completed_at: string | null;
  expires_at: string | null;
}

/** ONE answer to "has this intake link expired", for the public read AND the reuse door. */
function intakeRequestExpired(row: Pick<IntakeRow, "expires_at">, now = Date.now()): boolean {
  return Boolean(row.expires_at) && Date.parse(String(row.expires_at)) < now;
}

// fields_json is a MIXED array: strings are the fixed submittal fields
// (legacy rows are all-strings and keep working), objects are portal questions
// snapshotted at request-creation time.
function parseStored(row: IntakeRow): { fields: IntakeField[]; questions: PortalIntakeQuestion[]; documents: IntakeDocumentAsk[] } {
  let parsed: unknown = [];
  try { parsed = JSON.parse(row.fields_json); } catch { parsed = []; }
  const arr = Array.isArray(parsed) ? parsed : [];
  const fields = arr.filter((f): f is IntakeField => typeof f === "string" && (ALL_FIELDS as string[]).includes(f));
  // A DOCUMENT ASK is an object with `doc` (#731). It carries no key/label/options, so
  // normalizeQuestions drops it from the questions on its own; it is told apart here explicitly too.
  const objects = arr.filter((f) => f && typeof f === "object") as Array<Record<string, unknown>>;
  const documents: IntakeDocumentAsk[] = [];
  for (const o of objects) {
    if (!isIntakeDocument(o.doc) || documents.some((d) => d.doc === o.doc)) continue;
    documents.push({ doc: o.doc, required: o.required === true });
  }
  const questions = normalizeQuestions(objects.filter((o) => !("doc" in o)));
  return { fields, questions, documents };
}

function storedJson(fields: IntakeField[], questions: PortalIntakeQuestion[], documents: IntakeDocumentAsk[] = []): string {
  const qs = questions.map((q) => ({
    key: q.key, label: q.label, options: q.options,
    ...(q.portalType ? { portalType: q.portalType } : {}),
    // Persisted because it decides whether an operator policy answer may settle
    // the question without asking (see policySettles).
    ...(q.kind ? { kind: q.kind } : {}),
    ...(q.unsure ? { unsure: true } : {}),
  }));
  const docs = documents.map((d) => ({ doc: d.doc, required: d.required }));
  return JSON.stringify([...fields, ...qs, ...docs]);
}

/** Which submittal fields are still missing for a project (default request set). */
export function missingIntakeFields(db: AppDb, projectId: string): IntakeField[] {
  const snap = getProjectDetail(db, projectId).project.parserSnapshot || {};
  const missing: IntakeField[] = [];
  const valuation = resolveValuation(snap, getProjectDetail(db, projectId).project.systemSizeDcKw);
  if (valuation.method !== "contract") missing.push("jobValue");
  if (!onFile(snap, "homeownerEmail")) missing.push("homeownerEmail");
  if (!str(snap.homeownerPhone)) missing.push("homeownerPhone");
  return missing;
}

/** Create (or reuse a pending) intake request for a project. Returns token + URL path.
 *  The request also carries the portal's unanswered per-job questions for this
 *  project — recomputed fresh on every create/reuse so newly-answered ones drop off. */
export async function createIntakeRequest(
  db: AppDb,
  projectId: string,
  opts: { fields?: IntakeField[]; createdBy?: string; expiresInDays?: number } = {},
): Promise<{ id: string; token: string; path: string; fields: IntakeField[]; questions: PortalIntakeQuestion[]; documents: IntakeDocumentAsk[] }> {
  const project = getProjectDetail(db, projectId).project; // throws 404 if missing

  const fields = (opts.fields && opts.fields.length ? opts.fields : missingIntakeFields(db, projectId))
    .filter((f): f is IntakeField => ALL_FIELDS.includes(f));
  const requestFields = fields.length ? fields : ALL_FIELDS;
  const questions = await unansweredPortalQuestions(db, project);
  // The documents the job is missing that only the client can send (#731), fresh on every create/reuse.
  const documents = await missingIntakeDocuments(db, project);

  // Reuse an existing pending request so re-clicking doesn't spawn duplicates — but never an
  // EXPIRED one. Its link already answers 410 "This intake link has expired"; handing it out again
  // sends the client a link that cannot open (process review 2026-12-01). An expired request gets a
  // fresh link below instead.
  const existing = db.get<IntakeRow>(
    "SELECT * FROM project_intake_requests WHERE project_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1",
    [projectId],
  );
  if (existing && !intakeRequestExpired(existing)) {
    // REPLACE the stored list (never merge): answered questions drop off and the
    // link always asks exactly what is still unanswered today.
    db.run("UPDATE project_intake_requests SET fields_json = ? WHERE id = ?", [
      storedJson(requestFields, questions, documents),
      existing.id,
    ]);
    return { id: existing.id, token: existing.token, path: `/intake?token=${existing.token}`, fields: requestFields, questions, documents };
  }

  const id = randomUUID();
  const token = randomUUID();
  const now = nowIso();
  const expiresAt = opts.expiresInDays
    ? new Date(Date.now() + opts.expiresInDays * 86400_000).toISOString()
    : null;
  db.run(
    `INSERT INTO project_intake_requests (id, project_id, token, fields_json, status, created_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
    [id, projectId, token, storedJson(requestFields, questions, documents), opts.createdBy ?? "", now, expiresAt],
  );
  return { id, token, path: `/intake?token=${token}`, fields: requestFields, questions, documents };
}

/** Public view of an intake request (no sensitive data). Throws if invalid/expired. */
export function getIntakeRequestPublic(db: AppDb, token: string): {
  status: string;
  projectLabel: string;
  fields: Array<{ key: IntakeField; label: string; value: string; required: boolean }>;
  questions: Array<{ key: string; label: string; options: string[]; value: string; required: boolean }>;
  /** The documents the link asks for (#731), each with where it stands. Never a file name or a reading. */
  documents: Array<{ key: IntakeDocument; label: string; required: boolean; state: "on_file" | "reading" | "open" }>;
} {
  const row = db.get<IntakeRow>("SELECT * FROM project_intake_requests WHERE token = ?", [token]);
  if (!row) throw new HttpError(404, "This link isn't recognised. Ask your permit coordinator for a new one.");
  if (intakeRequestExpired(row)) {
    throw new HttpError(410, "This intake link has expired. Ask your permit coordinator for a new one.");
  }

  const project = getProjectDetail(db, row.project_id).project;
  const snap = project.parserSnapshot || {};
  const { fields, questions, documents } = parseStored(row);

  const columns = perJobColumnAnswers(db, project.id);
  return {
    status: row.status,
    // The same address format as every other client page (clientNotifier.formatProjectAddress):
    // "Albany, OR 97321", not "Albany, OR, 97321".
    projectLabel: [project.homeownerName, String(project.projectAddress || "").replace(/, ([A-Z]{2}), (\d{5}(?:-\d{4})?)$/, ", $1 $2")].filter(Boolean).join(" — ") || "Solar project",
    // Required = there is nothing on file yet. A prefilled field is shown but not
    // demanded, which is exactly what submitIntakeRequest enforces — the two must
    // not diverge or a client is blocked on a box that already has a value.
    fields: fields.map((key) => ({ key, label: INTAKE_FIELD_LABELS[key], value: onFile(snap, key), required: !onFile(snap, key) })),
    // normalizeQuestions (inside parseStored) re-applies the public-key denylist
    // and strips internal recipe vocabulary from the label, so a row written
    // before either tightening still can't leak.
    questions: questions.filter((q) => questionIsOpen(project, q, columns)).map((q) => ({
      key: q.key, label: q.label, options: q.options,
      // An "I'm not sure" answer is never written to the project, so without this
      // it round-trips as blank and a client reopening the link to correct an
      // email would be blocked by a question they already answered.
      value: q.unsure ? INTAKE_UNSURE : "",
      required: true,
    })),
    documents: documents.map((d) => ({ key: d.doc, label: INTAKE_DOCUMENT_LABELS[d.doc], required: d.required, state: intakeDocumentState(db, project.id, d.doc) })),
  };
}

/** The job an intake link's document upload attaches to (#731): its project, that project's client and
 *  org, a label for the staff list, and the boxes the link asked for. The same 404 / 410 as the form. */
export function intakeDocumentTarget(db: AppDb, token: string): { projectId: string; clientId: string; orgId: string; label: string; asked: IntakeDocument[] } {
  const row = db.get<IntakeRow>("SELECT * FROM project_intake_requests WHERE token = ?", [String(token || "")]);
  if (!row || !String(token || "").trim()) throw new HttpError(404, "This link isn't recognised. Ask your permit coordinator for a new one.");
  if (intakeRequestExpired(row)) throw new HttpError(410, "This intake link has expired. Ask your permit coordinator for a new one.");
  const p = db.get<{ client_id?: string; org_id?: string; project_address?: string; city?: string }>(
    "SELECT client_id, org_id, project_address, city FROM projects WHERE id = ?", [row.project_id],
  );
  if (!p) throw new HttpError(404, "This link isn't recognised. Ask your permit coordinator for a new one.");
  const { documents } = parseStored(row);
  if (!documents.length) throw new HttpError(400, "This link does not ask for any documents.");
  return {
    projectId: row.project_id,
    clientId: str(p.client_id),
    orgId: str(p.org_id) || DEFAULT_ORG_ID,
    label: [str(p.project_address), str(p.city)].filter(Boolean).join(", "),
    asked: documents.map((d) => d.doc),
  };
}

// The tracker's words for what is still owed (the reader is the installer, as on the link).
const TRACKER_FIELD_WORDS: Record<IntakeField, string> = {
  jobValue: "installed price",
  homeownerEmail: "homeowner's email",
  homeownerPhone: "homeowner's phone",
};
const TRACKER_DOCUMENT_WORDS: Record<IntakeDocument, string> = {
  utility_bill: "utility bill",
  meter_photo: "meter photo",
  structural_letter: "structural calculations",
};
/** Before anything is filed: the only stages where the job can be held on the client's answers. */
const ASK_STATUSES: ReadonlySet<string> = new Set(["pending", "parsed", "qc_failed", "qc_passed", "ready_to_stage", "blocked"]);

/**
 * WHAT THE CLIENT'S TRACKER SAYS WE NEED (#731): the job's latest unexpired intake link, and of what it
 * asks only what is still open, read live (the same predicates the link itself renders with), so the
 * line drops the moment the bill lands or the answer is in. Required documents not on file and not
 * being read, required fields with nothing on file, questions still open and not marked "I'm not sure"
 * (that one is ours to chase). Null when nothing is owed, the job is past filing, or there is no link.
 * READ-ONLY: never mints a link (the chain does, clientRequestLinks.openClientIntakeLink).
 */
export function openIntakeAsk(db: AppDb, projectId: string, statusKey: string): { needs: string[]; path: string } | null {
  if (!ASK_STATUSES.has(statusKey)) return null;
  let row: IntakeRow | null | undefined;
  try {
    row = db.get<IntakeRow>(
      "SELECT * FROM project_intake_requests WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
      [projectId],
    );
  } catch { return null; }
  if (!row || intakeRequestExpired(row)) return null;
  try {
    const project = getProjectDetail(db, projectId).project;
    const snap = (project.parserSnapshot || {}) as Record<string, unknown>;
    const columns = perJobColumnAnswers(db, projectId);
    const { fields, questions, documents } = parseStored(row);
    const needs: string[] = [
      ...documents.filter((d) => d.required && intakeDocumentState(db, projectId, d.doc) === "open").map((d) => TRACKER_DOCUMENT_WORDS[d.doc]),
      ...fields.filter((f) => !onFile(snap, f)).map((f) => TRACKER_FIELD_WORDS[f]),
    ];
    const openQuestions = questions.filter((q) => !q.unsure && questionIsOpen(project, q, columns)).length;
    if (openQuestions) needs.push(openQuestions === 1 ? "an answer to one question about the job" : `answers to ${openQuestions} questions about the job`);
    return needs.length ? { needs, path: `/intake?token=${row.token}` } : null;
  } catch (err) {
    logger.warn("intake", `could not read the job's open intake ask: ${err instanceof Error ? err.message : String(err)}`, { projectId });
    return null;
  }
}

/** Submit answers to a public intake request — writes to the project snapshot.
 *  Portal-question answers are RIGID: only one of the portal's own options (or
 *  the "I'm not sure" sentinel, which marks the question for the operator and
 *  never touches the project). Every field/question the request still ASKS is
 *  REQUIRED: a short post is a 400 naming what is missing, thrown before any
 *  write, so a half-filled intake can never report itself complete. */
export function submitIntakeRequest(
  db: AppDb,
  token: string,
  answers: Record<string, unknown>,
): { ok: true; projectId: string } {
  const row = db.get<IntakeRow>("SELECT * FROM project_intake_requests WHERE token = ?", [token]);
  if (!row) throw new HttpError(404, "This link isn't recognised. Ask your permit coordinator for a new one.");
  if (intakeRequestExpired(row)) {
    throw new HttpError(410, "This intake link has expired. Ask your permit coordinator for a new one.");
  }

  const project = getProjectDetail(db, row.project_id).project;
  const snap = (project.parserSnapshot || {}) as Record<string, unknown>;
  const columns = perJobColumnAnswers(db, row.project_id);
  const { fields, questions, documents } = parseStored(row);
  const payload: Record<string, unknown> = {};
  for (const key of fields) {
    const raw = answers[key];
    if (raw == null || String(raw).trim() === "") continue;
    // An email box answered with something that is not an address is refused, before any write;
    // the message names the field and never repeats the answer.
    if (key === "homeownerEmail" && !looksLikeEmail(String(raw))) {
      throw new HttpError(400, "Enter the homeowner’s email address, for example name@example.com.");
    }
    // The installed price feeds the permit fee, so "about 30k" is refused: a plain number, with an
    // optional $ and thousands commas.
    if (key === "jobValue" && !/^\$?\s*\d{1,3}(?:,?\d{3})*(?:\.\d{1,2})?$/.test(String(raw).trim())) {
      throw new HttpError(400, "Enter the installed price as a number, for example 31,450.");
    }
    payload[key] = String(raw).trim();
  }

  let unsureMarked = false;
  for (const q of questions) {
    const raw = answers[q.key];
    if (raw == null || String(raw).trim() === "") continue;
    const value = String(raw).trim();
    if (value === INTAKE_UNSURE) {
      if (!q.unsure) { q.unsure = true; unsureMarked = true; }
      continue; // never written to the project — the operator resolves it
    }
    if (!q.options.includes(value)) {
      // No free text for classified questions — the portal accepts exactly its
      // own vocabulary, so anything else would file a wrong answer silently.
      throw new HttpError(400, `"${q.label}" must be one of the portal's own options.`);
    }
    delete q.unsure;
    payload[q.key] = value;
  }

  // REQUIRED, ENFORCED HERE — against the STORED request, and BEFORE any write.
  //
  // A control the client left empty is simply absent from the body, so "skipped"
  // and "never asked" were indistinguishable on the wire, and ONE answer out of
  // five satisfied this endpoint: the row flipped to 'completed' and
  // maybeResumeAutopilot re-drove a half-answered project toward the approval
  // gate. Throwing before updateProject is what stops that.
  //
  // REQUIRED MEANS ANSWERED, NOT CERTAIN: INTAKE_UNSURE is a real answer (it
  // escalates to the operator), so it satisfies the check — either in this post
  // (q.unsure was just set above) or from a previous one that is not resent.
  //
  // questionIsOpen is the SAME predicate getIntakeRequestPublic renders with, so
  // a client is never rejected for a question the form did not show them.
  const missing: string[] = [];
  for (const key of fields) {
    if (payload[key] == null && !onFile(snap, key)) missing.push(INTAKE_FIELD_LABELS[key]);
  }
  for (const q of questions) {
    if (!questionIsOpen(project, q, columns)) continue;
    if (payload[q.key] != null || q.unsure) continue;
    missing.push(q.label);
  }
  if (missing.length) {
    // Read by a homeowner/installer, not an operator — name what is missing.
    throw new HttpError(400, `Please answer: ${missing.join("; ")}.`);
  }
  if (!fields.length && !questions.length && Object.keys(payload).length === 0 && !unsureMarked) {
    throw new HttpError(400, "No values provided.");
  }

  const firstCompletion = row.status !== "completed";
  if (Object.keys(payload).length > 0) {
    updateProject(db, row.project_id, payload, { changeSource: "client form" });
    // Answers bound to a per-job answer COLUMN (migration v17) land there too:
    // resolveRecipeFieldValues reads the column directly, so replay sees the
    // installer's answer either way. Column names come only from the allowlist
    // above; try/catch keeps a pre-migration DB working (snapshot still has it).
    for (const [key, column] of Object.entries(PER_JOB_ANSWER_COLUMNS)) {
      const value = payload[key];
      if (value == null || String(value) === "") continue;
      try {
        db.run(`UPDATE projects SET ${column} = ?, updated_at = ? WHERE id = ?`, [String(value), nowIso(), row.project_id]);
      } catch { /* pre-v17 DB — the snapshot write above already carries the answer */ }
    }
    closeAnsweredPortalQuestionItems(db, row.project_id, "intake link", questions.filter((q) => payload[q.key] != null));
  }
  db.run("UPDATE project_intake_requests SET fields_json = ?, status = 'completed', completed_at = ? WHERE id = ?", [
    storedJson(fields, questions, documents),
    nowIso(),
    row.id,
  ]);
  // The installer just supplied missing data — re-drive the project toward the
  // approval gate without waiting for an operator click. Only on the FIRST
  // completion: this endpoint is public (token-auth only), so repeat posts to
  // the same link must not keep triggering automation runs.
  if (firstCompletion) {
    void import("./autopilot").then(({ maybeResumeAutopilot }) => maybeResumeAutopilot(db, row.project_id, "an intake request was submitted")).catch(() => null);
  }
  return { ok: true, projectId: row.project_id };
}

/** Operator view: which portal per-job questions are still unanswered for a
 *  project, and which ones the installer explicitly wasn't sure about. Drives
 *  the dashboard's "N portal questions unanswered" blocker chip. */
/**
 * THE PARSER PAGE IS THE INTAKE SURFACE (operator's words), so the same rigid answers the
 * public token accepts must also be writable from the authenticated parser flow, the moment
 * the project is saved. Same discipline as submitIntakeRequest, revalidated against the
 * LIVE question list rather than a stored request: only a currently-unanswered question's
 * key is accepted, only the portal's own options are valid (no free text - anything else
 * files a wrong answer silently), and answers land in the parser snapshot AND the v17
 * column so resolveRecipeFieldValues sees them from either side.
 *
 * A QUESTION THE JOB ANSWERED SINCE IT WAS ASKED IS NOT A REFUSAL (#544). A run asks a question as a
 * review item; a project save then writes the key, so it is no longer open, while the card still
 * offers the options. Saving it there answers nothing new: the answer on file stands (this route takes
 * only open questions — it never overwrites), the item closes as superseded, and the answer on file is
 * returned in `alreadyAnswered` so the person is told what the job holds. Any other key that is not
 * open is refused in plain words: a person reads this message, and it never names an internal key.
 */
export async function answerPortalQuestions(
  db: AppDb,
  projectId: string,
  answers: Record<string, string>,
  /** The signed-in person answering on the parser page, when there is one: named on the field history. */
  answeredBy?: string,
): Promise<{ written: string[]; alreadyAnswered: Array<{ key: string; label: string; answer: string }>; remaining: number }> {
  const project = getProjectDetail(db, projectId).project;
  const unanswered = await unansweredPortalQuestions(db, project);
  const byKey = new Map(unanswered.map((q) => [q.key, q]));
  const answeredItems = new Map(answeredPortalQuestionItems(db, project).map((a) => [a.key, a]));
  const payload: Record<string, string> = {};
  const written: string[] = [];
  const alreadyAnswered: Array<{ key: string; label: string; answer: string }> = [];
  for (const [key, raw] of Object.entries(answers ?? {})) {
    const value = String(raw ?? "").trim();
    if (!value) continue;
    const q = byKey.get(key);
    if (!q) {
      const onFile = answeredItems.get(key);
      if (onFile) { alreadyAnswered.push({ key, label: onFile.label, answer: onFile.answer }); continue; }
      throw new HttpError(400, "That question is no longer open for this job. Reload the page to see the questions still open.");
    }
    if (!q.options.includes(value)) {
      throw new HttpError(400, `"${q.label}" must be one of the portal's own options.`);
    }
    payload[key] = value;
    written.push(key);
  }
  if (written.length === 0 && alreadyAnswered.length === 0) throw new HttpError(400, "No values provided.");
  // Every check passed, nothing is written yet: the items another door answered close first, as
  // superseded (with the notes naming them), so the operator close below counts only this post's.
  if (alreadyAnswered.length) {
    closeAnsweredPortalQuestionItems(db, projectId, "portal questions", alreadyAnswered, "superseded");
  }
  if (written.length === 0) {
    const stillOpen = await unansweredPortalQuestions(db, getProjectDetail(db, projectId).project);
    return { written, alreadyAnswered, remaining: stillOpen.length };
  }
  updateProject(db, projectId, payload, { changeSource: "portal questions", ...(answeredBy?.trim() ? { editedBy: answeredBy.trim() } : {}) });
  for (const [key, column] of Object.entries(PER_JOB_ANSWER_COLUMNS)) {
    const value = payload[key];
    if (value == null || String(value) === "") continue;
    try {
      db.run(`UPDATE projects SET ${column} = ?, updated_at = ? WHERE id = ?`, [String(value), nowIso(), projectId]);
    } catch { /* pre-v17 DB - the snapshot write above already carries the answer */ }
  }
  closeAnsweredPortalQuestionItems(db, projectId, "operator", written.map((key) => byKey.get(key)!).filter(Boolean));
  const stillOpen = await unansweredPortalQuestions(db, getProjectDetail(db, projectId).project);
  return { written, alreadyAnswered, remaining: stillOpen.length };
}

export async function portalQuestionStatus(db: AppDb, projectId: string): Promise<{
  questions: Array<{ key: string; label: string; options: string[]; portalType?: string; unsure: boolean; noteItemIds: string[] }>;
  answeredItems: Array<{ itemId: string; key: string; answer: string }>;
  unansweredCount: number;
  unsureCount: number;
}> {
  const project = getProjectDetail(db, projectId).project;
  const unanswered = await unansweredPortalQuestions(db, project);
  // "I'm not sure" marks live on the latest request row for this project.
  const latest = db.get<IntakeRow>(
    "SELECT * FROM project_intake_requests WHERE project_id = ? ORDER BY created_at DESC LIMIT 1",
    [projectId],
  );
  const unsureKeys = new Set(
    latest ? parseStored(latest).questions.filter((q) => q.unsure).map((q) => q.key) : [],
  );
  // A TRIAGE NOTE THAT NAMES AN OPEN QUESTION IS THAT QUESTION (#544). Notes written before #544 carry
  // no question of their own ("Required question '…' left blank"), and nothing re-triages them; read as
  // a note, a required question looked settled ("nothing to enter"). The dashboard asks the question in
  // the note's place, with these options; answering it closes the note (closeAnsweredPortalQuestionItems).
  const questions = unanswered.map((q) => ({
    key: q.key, label: q.label, options: q.options,
    ...(q.portalType ? { portalType: q.portalType } : {}),
    unsure: unsureKeys.has(q.key),
    noteItemIds: triageNotesNaming(db, projectId, q.label),
  }));
  return {
    questions,
    // A pending question item whose key the job has answered since (a project save, a re-parse): the
    // card reads "Already answered" instead of offering options the answer route would refuse. This
    // read closes nothing; the answer route and the next triage do.
    answeredItems: answeredPortalQuestionItems(db, project).map(({ itemId, key, answer }) => ({ itemId, key, answer })),
    unansweredCount: questions.length,
    unsureCount: questions.filter((q) => q.unsure).length,
  };
}

/** The value on file for an intake field — "" when there is none. An email that is not an email
 *  address is none (looksLikeEmail, #71): the link asks for it, prefills nothing, and a post that
 *  skips it is short. The same answer in missingIntakeFields, the public form and the submit. */
function onFile(snap: Record<string, unknown>, key: IntakeField): string {
  return key === "homeownerEmail" ? firstEmail(snap[key]) : str(snap[key]);
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : v == null ? "" : String(v);
}
