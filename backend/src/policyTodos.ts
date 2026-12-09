// #510 S1: KEELIX'S OWN DATA GAPS LEAVE PLAN REVIEW AND GO ONTO THE APPROVAL SHEET.
//
// The check-policy table (checkPolicy.ts, backend/data/reference-check-policy.json) sorts every check
// into a kind. A `data-gap` (a field Keelix has not got, or read and withheld: the homeowner name, the
// module make, the PV breaker) or a `knowledge-gap` (an agency profile not on file) is never a reason
// a city returns the plans, so it never holds plan review (rule R2). It becomes a STAFF TO-DO:
//   · listed on the approval sheet of every filing it concerns (approvalReviewItems.todoItems);
//   · a FORM INPUT (the row's `neededBy`: the track whose application form asks for it) is held where
//     it is used instead: the Stage of that track refuses while the value is MISSING
//     (repository.missingFormInputsFor), and Approve & auto-submit refuses until a person has entered
//     it or confirmed it (repository.automaticSubmitRefusals, `unconfirmedTodos`). A missing value is
//     never confirmable by a tick: only entering it clears it.
//   · #421 (owner, 2026-12-02): only a field a person CHANGED or CONFIRMED counts as person-checked.
//     A read a person never touched stays "read, please confirm"; Approve does not tick it, and a tick
//     binds to the value shown (contentHash), so a value changed after the tick needs a new one.
//     PERSON-CHECKED = a named person's write is the NEWEST recorded write of the field (any of its
//     alias keys) and still the value on file: a later machine write (a bill reader, a re-parse) takes
//     the check back, and an unnamed click (the route's "dashboard" label) never was one.
//   · a secret field's tick binds to the field's newest write (its row id), not its value (rule 2);
//     a to-do a pending review item raised shows that item's question and binds to it.
//   · #580: a FORM Keelix fills at staging that Stage cannot produce now (the policy row
//     docs.keelix-filled-form; requiredDocuments.owedMissingDocuments' keelixForms) is a MISSING to-do
//     on every filing that carries it, with its reason: never a plan-review hold, never tickable, and
//     not a Stage form input (Stage acquires and fills it, and its own document gate refuses after).
//
// RULE 2: a secret field's VALUE (account, meter and the like) is never in a to-do's text or hash.
// RULE 1: everything here only ADDS stops. Nothing in this module decides a click; the refusal it
// feeds is computed by the caller and passed to automaticSubmitRefusals as a plain list.
import crypto from "node:crypto";
import type { ParserPayload, PolicyTodo, ProjectRecord, ReviewerFinding } from "../../shared/src/types";
import { isCheckRecord } from "./checkRecords";
import { loadPolicyTable, rowField, rowNeededBy, todoRowFor, type PolicyRow, type PolicyTable } from "./checkPolicy";
import { dataGapFieldMissing, isDataGapRule, qcFieldRules } from "./qc";
import { fieldAliases } from "./normalize";
import type { FieldWrite } from "./fieldHistory";

const s = (v: unknown): string => (v == null ? "" : String(v).trim());
const sha = (value: unknown): string => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** A field whose value is a secret under rule 2: never shown, never hashed. */
export function isSecretField(field: string): boolean {
  return /account|meter|esi|said|ssn|password|serviceAgreement/i.test(field);
}

/** The review-item issue types that are not a question about the field (an operator notice, a triage
 *  tip, an offer to accept a withheld reading): they never make a to-do. A withheld reading reaches
 *  this lane through the parse's own record (uncertainFields below), not through its offer item. */
const NOT_A_FIELD_QUESTION = new Set(["Run triage", "Background job failed", "Fee schedule disagrees with paid receipts", "Parser read needs a look", "Read but not saved"]);

export interface PolicyTodoInput {
  project: Pick<ProjectRecord, "parserSnapshot"> & Record<string, unknown>;
  /** The gate report's findings AFTER lowerTodoFindings (a lowered finding carries policyFrom). */
  findings: ReviewerFinding[];
  /** The latest QC run's non-pass rows. */
  qcRows: Array<{ ruleId: string; ruleName: string; qcStatus: string; message: string }>;
  /** Pending human-review items. */
  pendingItems: Array<{ id?: string; fieldName: string; issueType: string; notes?: string }>;
  /** The newest recorded write of each field key (fieldHistory.newestFieldWrites). */
  fieldWrites: ReadonlyMap<string, FieldWrite>;
  /** Why the uploaded plan set cannot be read, or null. */
  planSetUnreadable: string | null;
  /** The QC field rule ids this job's scope runs (qc.checksForScope of the resolved job scope): the
   *  rows whose form inputs are asked of the snapshot itself, with or without a QC row. */
  scopeRuleIds: readonly string[];
  /** #580: the forms Keelix fills that Stage cannot produce now (requiredDocuments.owedMissingDocuments'
   *  keelixForms, the answer QC and the gate read), each with its reason and what a person does. */
  keelixForms?: readonly KeelixFormGap[];
}

/** #580: one application form Keelix fills at staging that Stage cannot produce now. */
export interface KeelixFormGap {
  /** The document slot ("solar_checklist", "building_application", …). */
  docType: string;
  /** The inventory's label ("Solar prescriptive checklist, filled"). */
  label: string;
  /** The filings that carry it (requiredDocuments.keelixFormScope). */
  scope: "permit" | "building" | "electrical";
  /** Why Stage cannot produce it, and what a person does (requiredDocuments.keelixFormGapWords). */
  reason: string;
  action: string;
  /** The to-do's own title, when "<form>: Keelix cannot fill it yet" would not be true (the list of
   *  forms could not be read at all: an unknown is never said as "cannot fill"). */
  title?: string;
}

/** The policy row of a form Keelix fills (backend/data/reference-check-policy.json), named when the
 *  table cannot be read: the to-do is a stop, so it never waits on the table. */
const KEELIX_FORM_ROW = "docs.keelix-filled-form";

/**
 * R2 LIVE ON THE GATE REPORT: a finding whose row is a data or knowledge gap reads as a CALLOUT, with
 * its own severity kept in `policyFrom`. It stays visible, never holds, and is listed as a to-do.
 * Mutates and returns the findings it lowered or kept in the lane (with their rows).
 */
export function lowerTodoFindings(findings: ReviewerFinding[], table: PolicyTable = loadPolicyTable()): Array<{ finding: ReviewerFinding; row: PolicyRow }> {
  const out: Array<{ finding: ReviewerFinding; row: PolicyRow }> = [];
  for (const f of findings) {
    if (f.severity === "pass" || isCheckRecord(f)) continue;
    const row = todoRowFor(f.id, table);
    if (!row) continue;
    if (f.severity === "blocker" || f.severity === "warning") {
      f.policyFrom = f.severity;
      f.severity = "callout";
    }
    out.push({ finding: f, row });
  }
  return out;
}

/** The QC field row a field name (or one of its parser keys) belongs to. */
function qcRuleOfField(field: string): { fieldName: string; ruleId: string; ruleName: string } | null {
  for (const r of qcFieldRules()) {
    if (r.fieldName === field || (fieldAliases[r.fieldName] ?? []).includes(field)) return r;
  }
  return null;
}

function valueOf(payload: ParserPayload, fieldName: string): string {
  const keys = [fieldName, ...(fieldAliases[fieldName] ?? [])];
  return keys.map((k) => s(payload[k])).find(Boolean) ?? "";
}

/** The parse's uncertain readings (withheld or kept unconfirmed), by field name only. */
function uncertainFields(payload: ParserPayload): string[] {
  const review = (payload as Record<string, unknown>).parseReview as { uncertain?: unknown } | undefined;
  const list = Array.isArray(review?.uncertain) ? review!.uncertain as Array<{ field?: unknown }> : [];
  return list.map((u) => s(u?.field)).filter(Boolean);
}

/**
 * THE STAFF TO-DO LIST of one project. Pure: reads only its input and the table.
 */
export function buildPolicyTodos(input: PolicyTodoInput, lowered: Array<{ finding: ReviewerFinding; row: PolicyRow }>, table: PolicyTable = loadPolicyTable()): PolicyTodo[] {
  const payload = (input.project.parserSnapshot ?? {}) as ParserPayload;
  // The newest write across the field's alias keys (a machine write under a sibling key counts).
  const newestWrite = (field: string): (FieldWrite & { key: string }) | null => {
    let best: (FieldWrite & { key: string }) | null = null;
    for (const key of [field, ...(fieldAliases[field] ?? [])]) {
      const w = input.fieldWrites.get(key);
      if (w && (!best || w.order > best.order)) best = { ...w, key };
    }
    return best;
  };
  // #421: a named person's write is the newest, and it is still the value on file (the value the
  // to-do would show; a writer that changes the snapshot without a row takes the check back).
  const personChecked = (field: string): boolean => {
    const w = newestWrite(field);
    return Boolean(w && w.byPerson && valueOf(payload, field) === w.value);
  };
  // field -> why it is on the list
  const fieldReasons = new Map<string, { ruleId: string; ruleName: string; text: string; pending: boolean; read: boolean; questions: Array<{ id: string; issueType: string; notes: string }> }>();
  const note = (rule: { fieldName: string; ruleId: string; ruleName: string }, text: string, why: "qc" | "pending" | "read" | "finding" | "snapshot", question?: { id: string; issueType: string; notes: string }) => {
    if (!isDataGapRule(rule.ruleId)) return;
    const prior = fieldReasons.get(rule.fieldName) ?? { ruleId: rule.ruleId, ruleName: rule.ruleName, text: "", pending: false, read: false, questions: [] };
    if (!prior.text && text) prior.text = text;
    if (question) prior.questions.push(question);
    if (why === "pending") prior.pending = true;
    if (why === "read" || why === "qc") prior.read = prior.read || why === "read";
    fieldReasons.set(rule.fieldName, prior);
  };
  for (const q of input.qcRows) {
    if (q.qcStatus === "pass") continue;
    const rule = qcFieldRules().find((r) => r.ruleId === q.ruleId);
    if (rule) note(rule, q.message, "qc");
  }
  for (const item of input.pendingItems) {
    if (NOT_A_FIELD_QUESTION.has(item.issueType)) continue;
    const rule = qcRuleOfField(item.fieldName);
    if (rule) note(rule, "", "pending", { id: s(item.id), issueType: s(item.issueType), notes: s(item.notes) });
  }
  for (const field of uncertainFields(payload)) {
    const rule = qcRuleOfField(field);
    if (rule && !personChecked(rule.fieldName)) note(rule, "", "read");
  }
  const findingTodos: PolicyTodo[] = [];
  for (const { finding, row } of lowered) {
    const field = rowField(row);
    const rule = field ? qcRuleOfField(field) : null;
    if (rule) { note(rule, s(finding.cityFeedback) || s(finding.message), "finding"); continue; }
    findingTodos.push({
      id: `todo:finding:${finding.id}`, rowId: row.id, kind: row.kind as PolicyTodo["kind"], findingId: finding.id, state: "open",
      title: s(finding.title), text: s(finding.cityFeedback) || s(finding.message), neededBy: rowNeededBy(row),
      contentHash: sha(["todo", finding.id, s(finding.title), s(finding.message), s(finding.cityFeedback)]),
    });
  }
  // THE SNAPSHOT IS ASKED DIRECTLY (Helm's review of PR #571). A form input that is not on file is a
  // MISSING to-do whether or not a QC row, a pending review item or an uncertain read happens to name
  // it: with qc_results absent or stale the Stage refusal would otherwise disappear, and the reviewer
  // blocker that used to be the second line is a callout since S1. Every data-gap field rule QC runs
  // for this job's scope whose row is a form input (`neededBy`) gets QC's own answer
  // (dataGapFieldMissing). QC rows only add the message. This only ADDS to-dos.
  const inScope = new Set(input.scopeRuleIds);
  for (const rule of qcFieldRules()) {
    if (!inScope.has(rule.ruleId)) continue;
    const row = todoRowFor(rule.ruleId, table);
    if (!row || !rowNeededBy(row)) continue;
    if (dataGapFieldMissing(rule.ruleId, payload)) note(rule, "", "snapshot");
  }
  const fieldTodos: PolicyTodo[] = [];
  for (const [field, why] of fieldReasons) {
    const row = todoRowFor(why.ruleId, table);
    if (!row) continue;
    const missing = dataGapFieldMissing(why.ruleId, payload);
    // A value on file that a person changed or confirmed, with no question still pending on it, is
    // person-checked (#421): nothing left to do.
    if (!missing && !why.pending && personChecked(field)) continue;
    const secret = isSecretField(field);
    const value = missing ? "" : valueOf(payload, field);
    const state: PolicyTodo["state"] = missing ? "missing" : "read_unconfirmed";
    const shown = secret ? (value ? " The value is not shown here (it is a secret field): open the project to check it." : "") : !value ? "" : ` On file: "${value.slice(0, 120)}".`;
    // The open review questions on this field, in id order (a stable hash). A secret field's question
    // is named by its type only: its notes may carry the value (rule 2).
    const questions = [...why.questions].sort((a, b) => a.id.localeCompare(b.id))
      .map((q) => ({ id: q.id, issueType: q.issueType, notes: secret ? "" : q.notes.slice(0, 300) }));
    const asked = questions.map((q) => ` Open question (${q.issueType || "review"}): ${q.notes || "see the Human Review queue"}.`).join("");
    // Rule 2: a secret's tick binds to the field's newest recorded write (its row id), never its value.
    const revision = secret ? newestWrite(field)?.rowId ?? "" : "";
    fieldTodos.push({
      id: `todo:field:${field}`, rowId: row.id, kind: row.kind as PolicyTodo["kind"], field, state,
      title: `${why.ruleName}: ${missing ? "not on file — enter it" : "read, please confirm"}`,
      text: `${missing ? why.text || `No ${why.ruleName.toLowerCase()} is on file.` : `A read left this for a person, and no person has confirmed or changed it since.${shown}`}${asked}`.trim(),
      neededBy: rowNeededBy(row),
      // Bound to what the person reads (#421): the value shown (a secret's newest write instead) and
      // each open question. A change to any of them is a new item to confirm.
      contentHash: sha(["todo", field, state, secret ? "" : value, revision, questions]),
    });
  }
  // #580: A FORM KEELIX FILLS BUT CANNOT PRODUCE NOW is a to-do on the sheet of every filing that
  // carries it, never a plan-review hold. Always MISSING: no tick confirms a form that is not there, so
  // the approve route and the run (automaticSubmitRefusals' existing `unacknowledgedSinceApproval`
  // input) refuse while it is open. At staging its hold is Stage's own document gate, after Stage's own
  // acquisition and fill (missingFormInputs leaves it out). Two rows for one slot are one to-do, held
  // by every filing either names.
  const formTodos = new Map<string, PolicyTodo>();
  for (const f of input.keelixForms ?? []) {
    const id = `todo:form:${f.docType}`;
    const prior = formTodos.get(id);
    const scope: NonNullable<PolicyTodo["neededBy"]> = prior && prior.neededBy !== f.scope ? "permit" : f.scope;
    const title = prior?.title ?? (f.title || `${f.label.replace(/, filled$/, "")}: Keelix cannot fill it yet`);
    const text = prior?.text ?? f.reason;
    const action = prior?.action ?? f.action;
    formTodos.set(id, {
      id, rowId: todoRowFor(`docs.${f.docType}`, table)?.id ?? KEELIX_FORM_ROW, kind: "data-gap", state: "missing", docType: f.docType,
      title, text, action, neededBy: scope,
      contentHash: sha(["todo", "form", f.docType, scope, title, text, action]),
    });
  }
  const out = [...fieldTodos, ...findingTodos, ...formTodos.values()];
  if (input.planSetUnreadable) {
    out.push({
      id: "todo:plan-set-unreadable", rowId: "critical.process", kind: "data-gap", state: "open",
      title: "Plan set uploaded, not readable", text: `The plan set is on file, but ${input.planSetUnreadable}. It never holds the job; the reads that need its text say what they could not read.`,
      contentHash: sha(["todo", "plan-set-unreadable", input.planSetUnreadable]),
    });
  }
  return out;
}

/** The to-dos that are form inputs for this track and still MISSING: the Stage refusal's list. A form
 *  Keelix fills (#580, `docType`) is not one: Stage acquires and fills it itself, and its own document
 *  gate refuses afterwards, in words, if it still could not. */
export function missingFormInputs(todos: readonly PolicyTodo[], holds: (scope: NonNullable<PolicyTodo["neededBy"]>) => boolean): PolicyTodo[] {
  return todos.filter((t) => t.state === "missing" && !t.docType && t.neededBy && holds(t.neededBy));
}
