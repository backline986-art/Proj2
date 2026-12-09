// THE PLAN ANSWERS A JOB HAS ON FILE (#661 part 1) — the read half of planQuestionLookup.ts, kept
// apart so the recipe resolver (portalRecipes.resolveRecipeFieldValues) reads them without loading the
// plan-set splitter. Reads only: the table is created by migration v105, never lazily.
import type { AppDb } from "./db";
import { PLAN_LOOKUP_HINTS, planLookupHintByKey, planYesNo } from "../../shared/src/planLookupQuestions";
import type { PlanEvidenceLine, PlanLookupStatus } from "./planQuestionLookup";

type Row = Record<string, unknown>;
const s = (v: unknown): string => (v == null ? "" : String(v));

export interface StoredPlanAnswer {
  key: string;
  label: string;
  answer: "" | "Yes" | "No";
  source: "plan" | "person";
  status: PlanLookupStatus | "person";
  page: number | null;
  sheet: string;
  sheetKind: string;
  quote: string;
  documentId: string;
  answeredBy: string;
  evidence: PlanEvidenceLine[];
  updatedAt: string;
}

function mapRow(row: Row): StoredPlanAnswer {
  let evidence: PlanEvidenceLine[] = [];
  try { const v = JSON.parse(s(row.evidence_json) || "[]"); if (Array.isArray(v)) evidence = v; } catch { evidence = []; }
  const key = s(row.question_key);
  const yn = planYesNo(row.answer);
  return {
    key, label: planLookupHintByKey(key)?.label ?? key, answer: yn ?? "",
    source: s(row.source) === "person" ? "person" : "plan",
    status: s(row.status) as StoredPlanAnswer["status"],
    page: row.page == null || row.page === "" ? null : Number(row.page),
    sheet: s(row.sheet), sheetKind: s(row.sheet_kind), quote: s(row.quote), documentId: s(row.document_id),
    answeredBy: s(row.answered_by), evidence, updatedAt: s(row.updated_at),
  };
}

export function storedPlanAnswers(db: AppDb, projectId: string): StoredPlanAnswer[] {
  return db.query<Row>("SELECT * FROM plan_question_answers WHERE project_id = ? ORDER BY question_key", [projectId]).map(mapRow);
}

/**
 * THE ANSWER A JOB FILES FOR A PLAN QUESTION — the one predicate the resolver reads. A person's
 * answer; else a plan reading that carries its line (a quote, a page and a sheet kind). Anything else
 * is "" — not project data, so the step replays blank and the stage gate asks first.
 */
export function fileablePlanAnswer(a: StoredPlanAnswer): "" | "Yes" | "No" {
  if (!a.answer) return "";
  if (a.source === "person") return a.answeredBy.trim() ? a.answer : "";
  return a.status === "answered" && a.quote.trim() && a.page != null && a.sheetKind ? a.answer : "";
}

/** key → "Yes" / "No" / "" for every hint (always present, so a bound step never falls back to a
 *  recorded literal). Reads only. */
export function planAnswerFieldValues(stored: StoredPlanAnswer[]): Record<string, string> {
  const out: Record<string, string> = Object.fromEntries(PLAN_LOOKUP_HINTS.map((h) => [h.key, ""]));
  for (const a of stored) if (Object.prototype.hasOwnProperty.call(out, a.key)) out[a.key] = fileablePlanAnswer(a);
  return out;
}

