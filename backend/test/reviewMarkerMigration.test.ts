// THE ONE-TIME REVIEW-MARKER MIGRATION TOUCHES ONLY ONE SHAPE, AND ITS DRY RUN WRITES NOTHING (#242).
//
// scripts/add-review-marker.ts (owner ruling 2026-11-30 on #242): saved recipes with exactly ONE
// terminal isFinalSubmit click and no stopForReview get the marker in front of that click; every
// other shape is listed as untouched with the reason. Dry run by default (readonly at the SQLite
// level); --apply writes with a compare-and-swap; a second run changes nothing. Recipes are SYNTHETIC
// and written through the real writers (the stage fixture's startPortalRecording / savePortalRecipeSteps).
//
//   MUST-ADD      [...fills, flagged click] → [...fills, stopForReview, flagged click]; nothing else in
//                 the row's steps moves; the result passes recipeShapeProblems; one audit row.
//   MUST-EXCLUDE  0 flagged, 2 flagged, a flagged click that is not last, a flagged fill, a marker
//                 elsewhere, a marker AFTER the submit, a marker already in front → untouched, listed with the reason, steps
//                 byte-identical after --apply.
//   IDEMPOTENT    a second plan adds nothing; a second --apply writes nothing.
//   CAS           a row whose steps changed after the plan is not written.
//   CLI           the dry run lists every recipe, exits 0 and leaves the file's every row unchanged;
//                 --apply adds exactly the planned rows; --apply again adds none.
//
// Revert checks (run by hand when this was written): drop the "flagged.length > 1" refusal in
// untouchedReason → the 2-flagged MUST-EXCLUDE fails; drop the "not the last step" refusal → the
// non-terminal MUST-EXCLUDE fails; drop the markers refusal → IDEMPOTENT fails; make the CLI write
// without --apply → CLI fails.
//
// Run: npx tsx backend/test/reviewMarkerMigration.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import Database from "better-sqlite3";
import { REPO } from "./_isolate";
import type { RecipeStep } from "../../shared/src/types";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("review-marker-migration");
const { db, recipes } = fx;
const { planReviewMarkers, applyReviewMarkers } = await import("../../scripts/add-review-marker");
const { recipeShapeProblems } = await import("../../shared/src/portalSafety");

const FINAL = fx.FINAL;
const REVIEW = fx.REVIEW;
let seq = 0;
/** A saved recipe with exactly these steps, each on its own key (so none replaces another). */
function saved(steps: RecipeStep[], status: "complete" | "draft" = "complete") {
  seq += 1;
  const r = recipes.startPortalRecording(db, {
    scopeType: "ahj", state: "OR", ahj: `Synthetic City ${seq}`, utility: "",
    portalUrl: `https://permits.synthetic${seq}.example/apply`, portalPlatform: "auto-learned", createdBy: "test",
  });
  return recipes.savePortalRecipeSteps(db, r.id, steps, { status, notes: "Auto-learned (synthetic)." });
}
const stepsJson = (id: string): string => String(fx.recipeRow(id).steps_json);
const decision = (id: string) => planReviewMarkers(db).find((d) => d.recipeId === id)!;

const learned = saved([...fx.fills(3), FINAL]);
const learnedDraft = saved([...fx.fills(2), FINAL], "draft");
const untouched: Record<string, { id: string; reason: RegExp }> = {
  none: { id: saved([...fx.fills(2), REVIEW]).id, reason: /no flagged final-submit step/ },
  two: { id: saved([...fx.fills(2), FINAL, FINAL]).id, reason: /2 steps are flagged isFinalSubmit/ },
  twoMarked: { id: saved([...fx.fills(2), REVIEW, FINAL, FINAL]).id, reason: /2 steps are flagged isFinalSubmit/ },
  notLast: { id: saved([...fx.fills(1), FINAL, ...fx.fills(1)]).id, reason: /^the flagged final-submit step \(index 1\) is not the last step/ },
  notClick: { id: saved([...fx.fills(2), { ...fx.fills(1)[0], isFinalSubmit: true } as RecipeStep]).id, reason: /^the flagged final-submit step is a "fill", not a click/ },
  markerElsewhere: { id: saved([REVIEW, ...fx.fills(2), FINAL]).id, reason: /not in front of its final submit/ },
  markerAfter: { id: saved([...fx.fills(2), FINAL, REVIEW]).id, reason: /^the flagged final-submit step \(index 2\) is not the last step/ },
  alreadyMarked: { id: saved([...fx.fills(2), REVIEW, FINAL]).id, reason: /already carries the stopForReview marker/ },
};
const beforeUntouched = Object.fromEntries(Object.values(untouched).map(({ id }) => [id, stepsJson(id)]));

await check("plan: the one-terminal-flagged-click recipes (complete and draft) are planned for the marker; every other shape is listed untouched with its reason", () => {
  const plan = planReviewMarkers(db);
  assert.equal(decision(learned.id).add, true, decision(learned.id).reason);
  assert.equal(decision(learnedDraft.id).add, true, decision(learnedDraft.id).reason);
  for (const [name, { id, reason }] of Object.entries(untouched)) {
    const d = plan.find((p) => p.recipeId === id);
    assert.ok(d, `${name}: not listed`);
    assert.equal(d.add, false, `${name}: planned for a marker`);
    assert.match(d.reason, reason, name);
  }
});

await check("CAS: a row whose steps changed after the plan is not written", () => {
  const moving = saved([...fx.fills(2), FINAL]);
  const plan = planReviewMarkers(db).filter((d) => d.recipeId === moving.id);
  recipes.savePortalRecipeSteps(db, moving.id, [...fx.fills(3), FINAL], { status: "complete" });
  const changed = stepsJson(moving.id);
  assert.deepEqual(applyReviewMarkers(db, plan), []);
  assert.equal(stepsJson(moving.id), changed, "a stale plan overwrote a row that changed since");
});

const learnedBefore = JSON.parse(stepsJson(learned.id)) as RecipeStep[];
let firstApply: string[] = [];
await check("MUST-ADD: --apply inserts the marker right before the flagged click and nothing else moves; the shape is now valid; one audit row", () => {
  firstApply = applyReviewMarkers(db, planReviewMarkers(db));
  assert.ok(firstApply.includes(learned.id) && firstApply.includes(learnedDraft.id), "a planned recipe was not written");
  const after = JSON.parse(stepsJson(learned.id)) as RecipeStep[];
  assert.equal(after.length, learnedBefore.length + 1);
  assert.deepEqual(after.slice(0, -2), learnedBefore.slice(0, -1), "a step before the final submit changed");
  assert.equal(after[after.length - 2].action, "stopForReview");
  assert.equal(after[after.length - 2].isFinalSubmit, undefined);
  assert.deepEqual(after[after.length - 1], learnedBefore[learnedBefore.length - 1], "the final-submit step itself changed");
  assert.deepEqual(recipeShapeProblems(after), []);
  const row = fx.recipeRow(learned.id);
  assert.equal(row.status, "complete", "the status moved");
  assert.equal(Number(row.version), learned.version, "the version moved");
  assert.equal(Number(row.auto_submit_enabled), 0, "auto_submit_enabled is never authority and stays 0");
  assert.match(String(row.notes), /\[review marker added .*#242/);
  assert.equal(fx.recipeRow(learnedDraft.id).status, "draft", "a draft's status moved");
  const audited = fx.audits("portal_recipe.review_marker_added").map((a) => JSON.parse(a.details).recipeId);
  assert.equal(audited.filter((id: string) => id === learned.id).length, 1);
});

await check("MUST-EXCLUDE: 0 flagged, 2+ flagged, a non-terminal or non-click flagged step, or a marker already present → untouched (steps byte-identical) and no audit row", () => {
  for (const [name, { id }] of Object.entries(untouched)) {
    assert.equal(stepsJson(id), beforeUntouched[id], `${name}: --apply changed an untouched recipe`);
    assert.ok(!firstApply.includes(id), `${name}: reported as written`);
  }
  const audited = new Set(fx.audits("portal_recipe.review_marker_added").map((a) => JSON.parse(a.details).recipeId));
  for (const [name, { id }] of Object.entries(untouched)) assert.ok(!audited.has(id), `${name}: audited as written`);
});

await check("IDEMPOTENT: a second plan adds nothing, and a second --apply writes nothing", () => {
  const snapshot = db.query<{ id: string; steps_json: string; notes: string; updated_at: string }>("SELECT id, steps_json, notes, updated_at FROM portal_recipes ORDER BY id");
  const plan = planReviewMarkers(db);
  assert.deepEqual(plan.filter((d) => d.add).map((d) => d.recipeId), []);
  assert.match(plan.find((d) => d.recipeId === learned.id)!.reason, /already carries the stopForReview marker/);
  assert.deepEqual(applyReviewMarkers(db, plan), []);
  assert.deepEqual(db.query("SELECT id, steps_json, notes, updated_at FROM portal_recipes ORDER BY id"), snapshot);
});

await check("CLI: the dry run lists every recipe and writes nothing; --apply adds exactly the planned rows; --apply again adds none", () => {
  const fresh = saved([...fx.fills(2), FINAL]);
  const copy = path.join(path.dirname(String(process.env.AUTOPILOT_DB_PATH)), "review-marker-cli-copy.sqlite");
  db.backupTo(copy);
  const run = (...args: string[]) => spawnSync(process.execPath, [path.join(REPO, "node_modules/tsx/dist/cli.mjs"), path.join(REPO, "scripts/add-review-marker.ts"), ...args], {
    env: { ...process.env, AUTOPILOT_DB_PATH: copy, ANTHROPIC_API_KEY: "" }, cwd: REPO, encoding: "utf8",
  });
  const signature = () => {
    const c = new Database(copy, { readonly: true });
    const tables = (c.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
    const out = {
      counts: Object.fromEntries(tables.map((t) => [t, (c.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n])),
      recipes: JSON.stringify(c.prepare("SELECT * FROM portal_recipes ORDER BY id").all()),
    };
    c.close();
    return out;
  };
  const before = signature();
  const dry = run();
  assert.equal(dry.status, 0, `dry run failed:\n${dry.stdout}\n${dry.stderr}`);
  assert.match(dry.stdout, /DRY RUN/);
  assert.match(dry.stdout, new RegExp(`ADD MARKER\\s+${fresh.id.slice(0, 8)}`));
  for (const { id } of Object.values(untouched)) assert.match(dry.stdout, new RegExp(`untouched\\s+${id.slice(0, 8)}`), "an untouched recipe is not listed");
  assert.match(dry.stdout, /1 of \d+ would get the marker/);
  assert.deepEqual(signature(), before, "the DRY RUN wrote to the database");
  const applied = run("--apply");
  assert.equal(applied.status, 0, `--apply failed:\n${applied.stdout}\n${applied.stderr}`);
  assert.match(applied.stdout, new RegExp(`Added the marker to 1: ${fresh.id.slice(0, 8)}`));
  const c = new Database(copy, { readonly: true });
  const steps = JSON.parse((c.prepare("SELECT steps_json FROM portal_recipes WHERE id = ?").get(fresh.id) as { steps_json: string }).steps_json) as RecipeStep[];
  c.close();
  assert.deepEqual(recipeShapeProblems(steps), []);
  const again = run("--apply");
  assert.equal(again.status, 0);
  assert.match(again.stdout, /Added the marker to 0/);
});

finish("reviewMarkerMigration");
