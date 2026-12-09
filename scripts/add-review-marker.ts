// ADD THE stopForReview MARKER IN FRONT OF A SAVED RECIPE'S ONE TERMINAL FINAL SUBMIT (#242).
//
// Owner ruling 2026-11-30 on #242 ("Yes for when the auto submit is pressed"): auto-learned recipes
// become eligible for the EXISTING Approve & auto-submit gate. The one shape a final submit may live
// in (shared/src/portalSafety.recipeShapeProblems) is ONE terminal isFinalSubmit click right after a
// stopForReview marker. The recorder always wrote that (recordRecipe.finalizeRecordedSteps); the
// learner pushed the flagged click with no marker, so every auto-learned recipe was refused on
// "recipe shape". The learner now writes the marker (autoLearnAdapter.pushFinalSubmitBehindReviewMarker);
// this one-time script brings the recipes ALREADY SAVED to the same shape.
//
// IT CHANGES ONE THING, ON ONE SHAPE. A recipe gets the marker only when its steps have exactly ONE
// isFinalSubmit step, that step is the LAST step and a click, and the recipe carries NO stopForReview
// anywhere. The marker goes immediately before that click; nothing else in the row moves (status,
// version, every other step, prev_steps_json stay as they are) except structure_sig, recomputed from
// the new steps, a note, and auto_submit_enabled, forced to 0 (never authority; the script never
// arms anything). It NEVER marks a recipe approved or complete. Every other recipe is listed as
// untouched with the reason: no flagged step, two or more, a flagged step that is not last or not a
// click, a marker already present (so a second run changes nothing), unreadable steps.
//
// IT GRANTS NOTHING. The gate is not edited and reads the same things it read before: a named
// person's approval of exactly that run AND PORTAL_ALLOW_FINAL_SUBMIT=1 AND a valid shape AND the
// rest of automaticSubmitRefusals (complete status, a person-verified filing door the recipe drives,
// …). The marker is also where every ordinary replay stops at review.
//
// DRY RUN BY DEFAULT, READONLY AT THE SQLITE LEVEL (openForScript, the restore script's opener: never
// openDatabase, which migrates and seeds). --apply writes each row with a compare-and-swap on the
// steps it planned from (a row that changed since is skipped), stamps a note and writes one
// `portal_recipe.review_marker_added` audit row per recipe. --apply refuses a database whose schema
// is older than this code's. A live WAL database may refuse a readonly open; dry-run on a .backup copy.
//   AUTOPILOT_DB_PATH=<copy> npx tsx scripts/add-review-marker.ts            # report only (readonly)
//   AUTOPILOT_DB_PATH=<db>   npx tsx scripts/add-review-marker.ts --apply    # write
//   add --json for a machine-readable report.
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AppDb } from "../backend/src/db";
import { recipeStructureSignature, upsertRecipeNote } from "../backend/src/portalRecipes";
import { addAuditLog } from "../backend/src/audit";
import { nowIso } from "../backend/src/time";
import { recipeShapeProblems } from "../shared/src/portalSafety";
import type { RecipeStep } from "../shared/src/types";
import { openForScript } from "./restore-demoted-recipes";

type Row = Record<string, unknown>;
const s = (v: unknown): string => (v === null || v === undefined ? "" : String(v));

/** The marker the recorder writes (recordRecipe.finalizeRecordedSteps) and the learner now writes. */
export const REVIEW_MARKER: RecipeStep = { action: "stopForReview", phase: "review", note: "Stop at review — human submits manually." };

export interface MarkerDecision {
  recipeId: string;
  label: string;
  status: string;
  version: number;
  stepCount: number;
  add: boolean;
  reason: string;
  /** The steps_json the decision was made from: --apply writes only while the row still holds it. */
  fromStepsJson: string;
}

/** The decision for one recipe's steps: null = add the marker; else why it stays untouched. */
export function untouchedReason(stepsJson: string): string | null {
  let steps: unknown;
  try { steps = JSON.parse(stepsJson || "[]"); } catch { return "its steps are not readable JSON"; }
  if (!Array.isArray(steps)) return "its steps are not a list";
  const list = steps as Array<Partial<RecipeStep> | null>;
  const flagged = list.map((st, i) => (st && st.isFinalSubmit === true ? i : -1)).filter((i) => i >= 0);
  const markers = list.map((st, i) => (st && st.action === "stopForReview" ? i : -1)).filter((i) => i >= 0);
  if (flagged.length === 0) return "no flagged final-submit step (nothing to mark; replay already stops at review)";
  if (flagged.length > 1) return `${flagged.length} steps are flagged isFinalSubmit (indexes ${flagged.join(", ")}) — exactly one is required; a person decides which`;
  const at = flagged[0];
  if (at !== list.length - 1) return `the flagged final-submit step (index ${at}) is not the last step (${list.length - 1})`;
  if (s(list[at]?.action) !== "click") return `the flagged final-submit step is a "${s(list[at]?.action)}", not a click`;
  if (markers.length) {
    return markers.includes(at - 1)
      ? "already carries the stopForReview marker in front of its final submit"
      : `already carries a stopForReview marker (index ${markers.join(", ")}) that is not in front of its final submit — a person decides`;
  }
  return null;
}

/** The recipe's steps with the marker in front of its one terminal flagged click. Only for a recipe
 *  untouchedReason passed (null). */
export function withReviewMarker(stepsJson: string): RecipeStep[] {
  const steps = JSON.parse(stepsJson) as RecipeStep[];
  return [...steps.slice(0, -1), { ...REVIEW_MARKER }, steps[steps.length - 1]];
}

/** Decide, for EVERY saved recipe, whether the marker is added — and why not when it is not. Reads only. */
export function planReviewMarkers(db: AppDb): MarkerDecision[] {
  const out: MarkerDecision[] = [];
  for (const r of db.query<Row>("SELECT id, scope_type, ahj, utility, state, status, version, steps_json FROM portal_recipes ORDER BY updated_at DESC, id")) {
    const stepsJson = s(r.steps_json);
    let stepCount = 0;
    try { const p = JSON.parse(stepsJson || "[]"); stepCount = Array.isArray(p) ? p.length : 0; } catch { /* counted 0 */ }
    let reason = untouchedReason(stepsJson);
    // The added marker must produce the one valid shape, or nothing is written (it always does for a
    // recipe that passed above; this is the gate's own reading, so the script can never disagree with it).
    if (reason === null) {
      const problems = recipeShapeProblems(withReviewMarker(stepsJson));
      if (problems.length) reason = `with the marker the shape would still be invalid: ${problems.join("; ")}`;
    }
    out.push({
      recipeId: s(r.id),
      label: `${s(r.scope_type)} ${s(r.scope_type) === "utility" ? s(r.utility) : s(r.ahj)} (${s(r.state)})`,
      status: s(r.status),
      version: Number(r.version ?? 1),
      stepCount,
      add: reason === null,
      reason: reason ?? "one terminal flagged final-submit click and no stopForReview marker — the marker is added in front of it",
      fromStepsJson: stepsJson,
    });
  }
  return out;
}

/** Apply the planned additions. A row whose steps changed since the plan is skipped (compare-and-swap). */
export function applyReviewMarkers(db: AppDb, plan: MarkerDecision[], actor = "add-review-marker script"): string[] {
  const added: string[] = [];
  for (const d of plan.filter((p) => p.add)) {
    const row = db.get<Row>("SELECT notes FROM portal_recipes WHERE id = ? AND steps_json = ?", [d.recipeId, d.fromStepsJson]);
    if (!row) continue;
    const steps = withReviewMarker(d.fromStepsJson);
    if (recipeShapeProblems(steps).length) continue; // never write a shape the gate would refuse
    const now = nowIso();
    const note = `[review marker added ${now.slice(0, 10)} (#242): stopForReview inserted before the final-submit step, now step ${steps.length}; the final submit still needs a named person's approval of the run]`;
    db.transaction(() => {
      db.run(
        `UPDATE portal_recipes SET steps_json = ?, structure_sig = ?, auto_submit_enabled = 0, notes = ?, updated_at = ?
          WHERE id = ? AND steps_json = ?`,
        [JSON.stringify(steps), recipeStructureSignature(steps), upsertRecipeNote(row.notes, "review marker added", note), now, d.recipeId, d.fromStepsJson],
      );
      if (Number(db.get<{ n: number }>("SELECT changes() AS n")?.n ?? 0) === 0) return;
      addAuditLog(db, null, "system", actor, "portal_recipe.review_marker_added", {
        recipeId: d.recipeId, version: d.version, status: d.status, markerIndex: steps.length - 2, stepCount: steps.length, issue: 242,
      });
      added.push(d.recipeId);
    });
  }
  return added;
}

// ---------------------------------------------------------------------------------------------
// CLI — only when invoked directly (the test imports the functions without side effects).
// ---------------------------------------------------------------------------------------------
const invokedDirectly = ((): boolean => {
  try {
    return !!process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  } catch { return false; }
})();

if (invokedDirectly) {
  const apply = process.argv.includes("--apply");
  const asJson = process.argv.includes("--json");
  if (!process.env.AUTOPILOT_DB_PATH) {
    console.error("Set AUTOPILOT_DB_PATH to the database to read (for production: a .backup copy first).");
    process.exit(2);
  }
  const db = openForScript(path.resolve(process.env.AUTOPILOT_DB_PATH), apply);
  const plan = planReviewMarkers(db);
  const n = plan.filter((d) => d.add).length;
  if (asJson) {
    console.log(JSON.stringify({ apply, db: process.env.AUTOPILOT_DB_PATH, plan: plan.map(({ fromStepsJson: _f, ...d }) => d) }, null, 2));
  } else {
    console.log(`${apply ? "APPLYING" : "DRY RUN (no writes; add --apply)"} — ${plan.length} saved recipe(s) in ${process.env.AUTOPILOT_DB_PATH}`);
    for (const d of plan) {
      console.log(`\n${d.add ? "ADD MARKER" : "untouched "}  ${d.recipeId.slice(0, 8)}  ${d.label}  ${d.status} v${d.version}  ${d.stepCount} step(s)\n  reason: ${d.reason}`);
    }
    console.log(`\n${n} of ${plan.length} would get the marker; ${plan.length - n} untouched.`);
  }
  if (apply) {
    const added = applyReviewMarkers(db, plan);
    console.log(`Added the marker to ${added.length}: ${added.map((r) => r.slice(0, 8)).join(", ") || "(none)"}`);
  }
  process.exit(0);
}
