// A PORTAL QUESTION'S ANSWER, LOOKED UP IN THE JOB'S OWN PLANS (#661 part 1).
//
// When a per-job question has no answer on the job, Keelix searches that job's stored plan text for
// the one fact, on the sheet the question's hint names (shared/src/planLookupQuestions.ts — the hint
// is data, per question). One generic text search, NO model call (part 2, the picture question on
// the hinted sheet, is separate and goes through the masked vision path only).
//
// THE 10-18 LINE (owner; Helm's triage of #661). An answer found this way counts as project data
// ONLY with the plan line it was read from: its sheet and the verbatim text. Anything else — no line,
// only conditional notes, lines that disagree — is no answer. It becomes a one-click question for
// staff showing what was found, and the stage stops before the portal opens (the stage gate names
// the question; a draft-creating click is never reached). Absence of words is never a "No".
//
// What is kept (plan_question_answers, v105): one row per job and question key.
//   source 'plan'   — the reading: answer, page, sheet kind, printed sheet number, the verbatim line,
//                     the document it came from. A reading, not person-verified; re-read on each
//                     look-up (a new plan revision replaces it).
//   source 'person' — a named staff member's one-click answer. Never overwritten by a reading
//                     (rule 3's spirit: what a person decided is not auto-replaced).
//   answer ''       — looked, nothing settled it: status says why (no_evidence / unclear / conflict
//                     / no_plan_text), evidence_json holds what was found, for the staff card.
//
// Rule 2: nothing here builds a prompt. The quote is staff-facing text and the "Yes"/"No" answer is
// the only thing the replay files. Rule 6: a child of the project (org through projects.org_id); the
// staff routes live under /api/projects/:id, so the project scope guard applies.
import type { AppDb } from "./db";
import { id } from "./ids";
import { nowIso } from "./time";
import { addAuditLog } from "./audit";
import { indexSpecSheets, pageSheetNumber, scorePage } from "./docSplitter";
import { DOC_TYPE_ALIASES, readingOrderTextOfRow } from "./projectDocuments";
import { storedPlanAnswers, fileablePlanAnswer, type StoredPlanAnswer } from "./planAnswers";
import {
  CONDITIONAL_PLAN_LINE, NEGATED_PLAN_LINE, RULE_PLAN_LINE, planLookupHintByKey, planLookupHintFor, planYesNo,
  type PlanLookupHint, type PlanLookupSheet,
} from "../../shared/src/planLookupQuestions";

type Row = Record<string, unknown>;
const s = (v: unknown): string => (v == null ? "" : String(v));

/** One page of the job's plans, with the sheet kinds it reads as. */
export interface PlanPage {
  documentId: string;
  page: number;
  /** The printed sheet number when the page names one ("PV-3"), else "". */
  sheet: string;
  kinds: PlanLookupSheet[];
  text: string;
}

/** One line the look-up found about the question. */
export interface PlanEvidenceLine {
  page: number;
  sheet: string;
  sheetKind: PlanLookupSheet;
  documentId: string;
  /** The plan's own words, verbatim (whitespace collapsed), at most 300 characters. */
  quote: string;
  /** What the line says: Yes, No, or nothing a person can file (a conditional note, both words). */
  says: "Yes" | "No" | "unclear";
}

export type PlanLookupStatus = "answered" | "no_evidence" | "unclear" | "conflict" | "no_plan_text";

export interface PlanLookupResult {
  key: string;
  status: PlanLookupStatus;
  /** "Yes" / "No" only when status is answered — and then `cited` is the line it was read from. */
  answer: "" | "Yes" | "No";
  cited: PlanEvidenceLine | null;
  evidence: PlanEvidenceLine[];
  /** One plain sentence for staff. */
  why: string;
}

// ── PAGES ────────────────────────────────────────────────────────────────────────────────────────
const PAGE_MARKER = /^--- PAGE (\d+) ---$/m;
const ROOF_PLAN_TITLE = /\bROOF\s+PLAN\b|\b(?:ARRAY|MODULE|PANEL|ROOF)\s+LAYOUT\b/i;
const INDEX_PAGE = /SHEET INDEX|GENERAL NOTES AND PROJECT DATA/i;
const KIND_OF_DOC_TYPE: Record<string, PlanLookupSheet> = { sld: "one_line", site_plan: "site_plan" };

/** Split a page-marked reading-order text ("--- PAGE n ---" before each page) into its pages. */
export function pagesOfMarkedText(text: string): Array<{ page: number; text: string }> {
  const out: Array<{ page: number; text: string }> = [];
  const parts = String(text ?? "").split(/^--- PAGE (\d+) ---$/m);
  // parts: [before, n1, text1, n2, text2, …]
  for (let i = 1; i + 1 < parts.length; i += 2) out.push({ page: Number(parts[i]), text: parts[i + 1] });
  return out;
}

/**
 * The sheet kinds of each page of one document, read the way the plan-set splitter reads them
 * (docSplitter.scorePage, with the cover index's sheet names): its SLD pages are one-lines, its site
 * plan pages site plans; a page titled ROOF PLAN / ARRAY LAYOUT is a roof plan. A document filed as an
 * SLD or a site plan is that sheet throughout. The cover's sheet index is never a sheet.
 */
export function classifyPlanPages(documentId: string, docType: string, text: string): PlanPage[] {
  const pages = pagesOfMarkedText(text);
  const index = indexSpecSheets(pages.map((p) => p.text));
  const whole = KIND_OF_DOC_TYPE[docType];
  return pages.map(({ page, text: pageText }) => {
    const kinds = new Set<PlanLookupSheet>();
    if (whole) kinds.add(whole);
    const sheetKey = pageSheetNumber(pageText, index.listed) ?? "";
    if (!INDEX_PAGE.test(pageText)) {
      for (const t of scorePage(pageText, index.names.get(sheetKey) ?? "").docTypes) {
        const k = KIND_OF_DOC_TYPE[t];
        if (k) kinds.add(k);
      }
      if (ROOF_PLAN_TITLE.test(pageText)) kinds.add("roof_plan");
    }
    const printed = /\bSHEET\s*(?:NUMBER|NO\.?|#)\s*:?\s*([A-Z]{1,3}\s?-?\s?\d{1,2}(?:\.\d{1,2})?)\b/i.exec(pageText)?.[1] ?? "";
    return { documentId, page, sheet: (printed || sheetKey).replace(/\s+/g, ""), kinds: [...kinds], text: pageText };
  });
}

// ── READING ONE QUESTION ─────────────────────────────────────────────────────────────────────────
const tidy = (line: string): string => line.replace(/\s+/g, " ").trim();
// AN IDENTIFIER IS NEVER COPIED INTO A QUOTE. A plan line can print the meter or account number beside
// the words that answer the question ("(E) METER #12345678 WITH METER COLLAR"). The words are the
// evidence; the number is not, and it must not spread into another table (billFieldConflictReadings'
// sweep). A run of six or more digits (separators allowed) is replaced, and only that.
const LONG_NUMBER = /\d(?:[\s-]?\d){5,}/g;
export const quoteOf = (line: string): string => line.replace(LONG_NUMBER, "[number withheld]").slice(0, 300);
const AZIMUTH = /\b(?:azimuth|orientation|bearing)\b/i;

/** Every number on the line in the hint's unit. */
export function measuresOnLine(line: string, unit: "rise-in-12" | "sq-ft" | "feet"): number[] {
  const out: number[] = [];
  if (unit === "rise-in-12") {
    for (const m of line.matchAll(/\b(\d{1,2}(?:\.\d+)?)\s*(?::|\/|\s+in\s+)\s*12\b/gi)) out.push(Number(m[1]));
    // Degrees count only on a line that is not also giving an azimuth (whose degrees are a heading).
    if (!AZIMUTH.test(line)) {
      for (const m of line.matchAll(/\b(\d{1,2}(?:\.\d+)?)\s*(?:°|º|deg(?:rees?)?\b)/gi)) {
        const deg = Number(m[1]);
        if (deg > 0 && deg < 70) out.push(Math.round(12 * Math.tan((deg * Math.PI) / 180) * 100) / 100);
      }
    }
  } else if (unit === "sq-ft") {
    for (const m of line.matchAll(/\b(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*(?:sq\.?\s*f(?:ee|oo)?t\.?|sf\b|ft2\b|ft²|square\s+f(?:ee|oo)t)/gi)) {
      out.push(Number(m[1].replace(/,/g, "")));
    }
  } else {
    for (const m of line.matchAll(/\b(\d{1,4}(?:\.\d+)?)\s*(?:'|’|ft\b\.?|feet\b|foot\b)(?:\s*-?\s*(\d{1,2}(?:\.\d+)?)\s*(?:"|”|in\b))?/gi)) {
      out.push(Number(m[1]) + (m[2] ? Number(m[2]) / 12 : 0));
    }
  }
  return out.filter((n) => Number.isFinite(n));
}

/** What one topic line says for the hint, or null when the line is not about it. */
function lineSays(hint: PlanLookupHint, line: string): PlanEvidenceLine["says"] | null {
  if (!hint.topic.test(line)) return null;
  if (CONDITIONAL_PLAN_LINE.test(line) || RULE_PLAN_LINE.test(line)) return "unclear";
  const r = hint.reading;
  if (r.kind === "presence") return NEGATED_PLAN_LINE.test(line) ? "No" : "Yes";
  if (r.kind === "choice") {
    const yes = r.yes.some((re) => re.test(line));
    const no = r.no.some((re) => re.test(line));
    if (yes && no) return "unclear";
    if (yes) return "Yes";
    if (no) return "No";
    return null; // about the topic, but says nothing either way ("(E) UTILITY METER") — not evidence
  }
  const read = measuresOnLine(line, r.unit);
  if (!read.length) return null;
  // A value EQUAL to the hint's own limit is the rule's threshold printed on the sheet ("2:12",
  // "1,000 SQ FT", "150 FT"), not a reading of this job: unclear unless the line carries another value.
  const values = read.filter((v) => v !== r.limit);
  if (!values.length) return "unclear";
  const passes = values.map((v) => (r.yesWhen === "over" ? v > r.limit : v <= r.limit));
  if (passes.every(Boolean)) return "Yes";
  if (passes.every((p) => !p)) return "No";
  return "unclear";
}

/**
 * THE LOOK-UP, pure: the hint's sheets, in the hint's order, line by line. Only the hinted sheets are
 * read (a general-notes page that mentions a meter collar is not the one-line). An answer needs at
 * least one line saying it and no line saying the other; the line cited is the first such line on the
 * most telling sheet. Conditional notes alone are unclear; Yes and No both found is a conflict.
 */
export function lookUpPlanQuestion(hint: PlanLookupHint, pages: PlanPage[]): PlanLookupResult {
  const base = { key: hint.key, cited: null, answer: "" as const };
  if (!pages.length) {
    return { ...base, status: "no_plan_text", evidence: [], why: "The job's plan set has no readable text yet, so nothing was looked up." };
  }
  const evidence: PlanEvidenceLine[] = [];
  const seen = new Set<string>();
  for (const sheetKind of hint.sheets) {
    for (const p of pages) {
      if (!p.kinds.includes(sheetKind)) continue;
      for (const raw of p.text.split("\n")) {
        const line = tidy(raw);
        if (!line || PAGE_MARKER.test(line)) continue;
        const says = lineSays(hint, line);
        if (!says) continue;
        const quote = quoteOf(line);
        const dedupe = `${says}|${quote.toLowerCase()}`;
        if (seen.has(dedupe)) continue;
        seen.add(dedupe);
        evidence.push({ page: p.page, sheet: p.sheet, sheetKind, documentId: p.documentId, quote, says });
      }
    }
  }
  const yes = evidence.filter((e) => e.says === "Yes");
  const no = evidence.filter((e) => e.says === "No");
  const sheetWords = hint.sheets.map((k) => k.replace(/_/g, " ").replace("one line", "one-line")).join(" or ");
  const onSheets = pages.some((p) => hint.sheets.some((k) => p.kinds.includes(k)));
  if (yes.length && no.length) {
    return { ...base, status: "conflict", evidence, why: `The plans say both: ${yes.length} line(s) read as Yes and ${no.length} as No. A person decides.` };
  }
  const winner = yes.length ? yes : no;
  if (winner.length) {
    const cited = winner[0];
    return { ...base, status: "answered", answer: cited.says as "Yes" | "No", cited, evidence, why: `Read from the ${sheetWords} (page ${cited.page}${cited.sheet ? `, sheet ${cited.sheet}` : ""}): "${cited.quote}"` };
  }
  if (evidence.length) {
    return { ...base, status: "unclear", evidence, why: "The plans mention it only in a note that does not settle it for this job. A person decides." };
  }
  return {
    ...base, status: "no_evidence", evidence,
    why: onSheets
      ? `The ${sheetWords} says nothing either way. A person decides; silence is never a No.`
      : `No ${sheetWords} was found in the job's plans. A person decides.`,
  };
}

// ── THE JOB'S PLAN PAGES ─────────────────────────────────────────────────────────────────────────
const PLAN_SET_TYPES = ["plan_set", ...DOC_TYPE_ALIASES.plan_set];
const READ_TYPES = [...PLAN_SET_TYPES, "sld", "site_plan"];

/**
 * The job's plan pages: the newest plan set (its own type or an alias), plus an SLD or site plan
 * uploaded on its own (the newest of each). A split cut is a copy of plan-set pages and is never read
 * twice. Only the stored reading-order text (layout_text, page-marked, #350) is read: a document whose
 * text is not page-marked yet cannot cite a page, so it is not evidence. Reads write nothing.
 */
export function planPagesForProject(db: AppDb, projectId: string): PlanPage[] {
  const rows = db.query<Row>(
    `SELECT id, doc_type, layout_text, extracted_text FROM project_documents
      WHERE project_id = ? AND source != 'split' AND doc_type IN (${READ_TYPES.map(() => "?").join(", ")})
      ORDER BY uploaded_at DESC, rowid DESC`,
    [projectId, ...READ_TYPES],
  );
  const pages: PlanPage[] = [];
  const taken = new Set<string>();
  for (const row of rows) {
    const type = s(row.doc_type);
    const slot = PLAN_SET_TYPES.includes(type) ? "plan_set" : type;
    if (taken.has(slot)) continue;
    const text = readingOrderTextOfRow(row);
    if (!PAGE_MARKER.test(text)) continue;
    taken.add(slot);
    pages.push(...classifyPlanPages(s(row.id), type, text));
  }
  return pages;
}

export const PLAN_QUESTION_ISSUE_TYPE = "Plan question";

/** The plan-lookup keys a recipe's steps ask: a fill/select bound to one, or any fill/select/check
 *  whose wording (label, note, radio section) is a hint's question. */
export function planKeysAskedBySteps(steps: Array<{ action?: string; field?: string; selector?: { label?: string } | null; note?: string | null; fingerprint?: { section?: string } | null; isFinalSubmit?: boolean }>): string[] {
  const keys = new Set<string>();
  for (const st of steps ?? []) {
    if (st.isFinalSubmit || !["fill", "select", "check"].includes(s(st.action))) continue;
    if (planLookupHintByKey(st.field)) { keys.add(s(st.field)); continue; }
    for (const text of [s(st.fingerprint?.section), `${s(st.selector?.label)} ${s(st.note)}`.trim()]) {
      const hint = text ? planLookupHintFor(text) : null;
      if (hint) { keys.add(hint.key); break; }
    }
  }
  return [...keys];
}

function summaryOf(r: PlanLookupResult): string {
  const found = r.evidence.slice(0, 4).map((e) => `p.${e.page}${e.sheet ? ` ${e.sheet}` : ""}: "${e.quote.slice(0, 140)}" (${e.says === "unclear" ? "unclear" : e.says})`);
  return [r.why, ...(found.length && r.status !== "answered" ? [`Found: ${found.join("; ")}`] : [])].join(" ").slice(0, 800);
}

/**
 * LOOK UP THESE QUESTIONS FOR ONE JOB, and keep what was found. The write path (staging calls it
 * before its gate; staff can run it from the card). For each key:
 *   - a person's answer stands: never re-read, never replaced;
 *   - otherwise the plans are read again and the row replaced with what they say now;
 *   - an answer the plans do not settle opens ONE pending staff card (issue type "Plan question")
 *     carrying what was found; a settled answer closes a pending card the job had for it.
 * Returns the results (a person-answered key is reported as answered by that person).
 */
export function lookUpPlanQuestionsForProject(db: AppDb, projectId: string, keys: string[]): PlanLookupResult[] {
  const hints = [...new Set(keys)].map(planLookupHintByKey).filter((h): h is PlanLookupHint => !!h);
  if (!hints.length) return [];
  const stored = new Map(storedPlanAnswers(db, projectId).map((a) => [a.key, a]));
  let pages: PlanPage[] | null = null;
  const out: PlanLookupResult[] = [];
  const ts = nowIso();
  for (const hint of hints) {
    const prior = stored.get(hint.key);
    if (prior?.source === "person" && fileablePlanAnswer(prior)) {
      out.push({ key: hint.key, status: "answered", answer: prior.answer, cited: null, evidence: prior.evidence, why: `Answered by ${prior.answeredBy}.` });
      continue;
    }
    pages ??= planPagesForProject(db, projectId);
    const r = lookUpPlanQuestion(hint, pages);
    out.push(r);
    db.run(
      `INSERT INTO plan_question_answers
         (id, project_id, question_key, answer, source, status, page, sheet, sheet_kind, quote, document_id, answered_by, evidence_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'plan', ?, ?, ?, ?, ?, ?, '', ?, ?, ?)
       ON CONFLICT(project_id, question_key) DO UPDATE SET answer = excluded.answer, source = 'plan', status = excluded.status,
         page = excluded.page, sheet = excluded.sheet, sheet_kind = excluded.sheet_kind, quote = excluded.quote,
         document_id = excluded.document_id, answered_by = '', evidence_json = excluded.evidence_json, updated_at = excluded.updated_at`,
      [id(), projectId, hint.key, r.answer, r.status, r.cited?.page ?? null, r.cited?.sheet ?? "", r.cited?.sheetKind ?? "",
        r.cited?.quote ?? "", r.cited?.documentId ?? "", JSON.stringify(r.evidence.slice(0, 12)), ts, ts],
    );
    const pending = db.get<Row>(
      "SELECT id FROM human_review_items WHERE project_id = ? AND status = 'pending' AND issue_type = ? AND field_name = ? LIMIT 1",
      [projectId, PLAN_QUESTION_ISSUE_TYPE, hint.key],
    );
    if (r.status === "answered") {
      if (pending) db.run("UPDATE human_review_items SET status = 'approved', source_excerpt = ?, updated_at = ? WHERE id = ?", [`Answered from the plans: ${r.answer}. ${r.why}`.slice(0, 800), ts, s(pending.id)]);
    } else if (pending) {
      db.run("UPDATE human_review_items SET source_excerpt = ?, updated_at = ? WHERE id = ?", [summaryOf(r), ts, s(pending.id)]);
    } else {
      db.run(
        `INSERT INTO human_review_items (id, project_id, issue_type, field_name, parser_value, llm_suggested_value, source_excerpt, status, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, '', '', ?, 'pending', ?, ?, ?)`,
        [id(), projectId, PLAN_QUESTION_ISSUE_TYPE, hint.key, summaryOf(r), hint.label, ts, ts],
      );
    }
  }
  return out;
}

/**
 * A NAMED STAFF MEMBER'S ONE-CLICK ANSWER. Yes or No only; the key must be a plan question. Kept as
 * source 'person' with who answered (a reading never replaces it) and the evidence that was on the
 * card; the pending card closes. The caller names the person (the route refuses an unnamed one).
 */
export function answerPlanQuestion(db: AppDb, projectId: string, key: string, answerIn: unknown, answeredBy: string): StoredPlanAnswer {
  const hint = planLookupHintByKey(key);
  if (!hint) throw Object.assign(new Error(`"${key}" is not a plan question.`), { status: 400 });
  const answer = planYesNo(answerIn);
  if (!answer) throw Object.assign(new Error("Answer Yes or No."), { status: 400 });
  const who = String(answeredBy ?? "").trim().slice(0, 120);
  if (!who) throw Object.assign(new Error("Name the person answering."), { status: 400 });
  const ts = nowIso();
  db.run(
    `INSERT INTO plan_question_answers
       (id, project_id, question_key, answer, source, status, page, sheet, sheet_kind, quote, document_id, answered_by, evidence_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'person', 'person', NULL, '', '', '', '', ?, '[]', ?, ?)
     ON CONFLICT(project_id, question_key) DO UPDATE SET answer = excluded.answer, source = 'person', status = 'person',
       answered_by = excluded.answered_by, updated_at = excluded.updated_at`,
    [id(), projectId, key, answer, who, ts, ts],
  );
  db.run(
    "UPDATE human_review_items SET status = 'approved', source_excerpt = ?, updated_at = ? WHERE project_id = ? AND status = 'pending' AND issue_type = ? AND field_name = ?",
    [`Answered ${answer} by ${who}.`, ts, projectId, PLAN_QUESTION_ISSUE_TYPE, key],
  );
  addAuditLog(db, projectId, "human", who, "plan_question.answered", { key, answer });
  return storedPlanAnswers(db, projectId).find((a) => a.key === key)!;
}
