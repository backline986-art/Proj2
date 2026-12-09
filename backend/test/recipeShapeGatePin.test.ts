// THE FINAL-SUBMIT GATE IS NOT EDITED BY #242 — PINNED BYTE FOR BYTE, AND BY ITS TRUTH TABLE.
//
// Owner ruling 2026-11-30 on #242: auto-learned recipes become eligible for the EXISTING Approve &
// auto-submit gate by RECORDING the stopForReview marker the gate already requires (the learner,
// autoLearnAdapter.pushFinalSubmitBehindReviewMarker; saved recipes, scripts/add-review-marker.ts).
// "recipeShapeProblems, mayClickFinalSubmit and automaticSubmitRefusals stay byte-for-byte
// unchanged (pinned by a test)." This is that test (hard rule 1).
//
//   PIN        the source text of recipeShapeProblems, finalSubmitEnvAllows, runApprovalRefusals,
//              finalSubmitRefusals, mayClickFinalSubmit (shared/src/portalSafety.ts) and
//              automaticSubmitRefusals (backend/src/repository.ts) hashes to what it was on main
//              when #242 was built. A change to any of them is a change to rule 1's gate: it needs
//              its own safety-critical issue and the owner's approval, and updates the hash THERE.
//   SHAPES     recipeShapeProblems over representative shapes: the exact problems, in order.
//   GATE       mayClickFinalSubmit over every combination of its five portal conditions: true in
//              exactly one row (all hold), and the refusals name each missing condition.
//   LEARNED    the learner's recording helper turns the pre-#242 learned shape (no marker) into the
//              one valid shape, never doubles a marker, and never takes a signature request's
//              outward stop for one.
//
// Revert checks (run by hand when this was written): edit one character inside any pinned
// function → PIN fails; drop the stopForReview line in recipeShapeProblems → PIN and SHAPES fail;
// make pushFinalSubmitBehindReviewMarker a plain steps.push → LEARNED fails.
//
// Run: npx tsx backend/test/recipeShapeGatePin.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { REPO } from "./_isolate";
import { finalSubmitRefusals, mayClickFinalSubmit, recipeShapeProblems, type FinalSubmitContext } from "../../shared/src/portalSafety";
import type { RecipeStep } from "../../shared/src/types";

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); } catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

/** A top-level `export function NAME(` through its closing `\n}\n`, line endings normalised. */
function fnSource(rel: string, name: string): string {
  const src = fs.readFileSync(path.join(REPO, rel), "utf8").replace(/\r\n/g, "\n");
  const start = src.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${name} is no longer an exported function in ${rel}`);
  const end = src.indexOf("\n}\n", start);
  assert.ok(end > start, `${name}: no closing brace found`);
  return src.slice(start, end + 2);
}
const sha = (t: string): string => crypto.createHash("sha256").update(t).digest("hex");

const PINNED: Array<[file: string, fn: string, sha256: string]> = [
  ["shared/src/portalSafety.ts", "recipeShapeProblems", "eee16304c2ec3978007b04f65366efcb8f534e0442b98624e6ba89477454134b"],
  ["shared/src/portalSafety.ts", "finalSubmitEnvAllows", "b00f5a82656a8a447e07ee129a3cba1bb86873ef044f5532d75c556d2596b9e0"],
  ["shared/src/portalSafety.ts", "runApprovalRefusals", "451635e064e7bfc679491a653d577f337442e197ff426bf3e35c47b55dcdb352"],
  ["shared/src/portalSafety.ts", "finalSubmitRefusals", "ab7112e10504dcf26673858cc2f06c3a228e5ffe66ea3d8ae2634d1b5c96930a"],
  ["shared/src/portalSafety.ts", "mayClickFinalSubmit", "317086c1de54fe25470f48f17606f8298b09ced8bc44a25e1336adc1fcf5d96f"],
  ["backend/src/repository.ts", "automaticSubmitRefusals", "962d768a1e6e802212a6dd733e21827b3693138a8ed587a71e12d055250145cf"],
];

await check("PIN: the final-submit gate's functions are byte-for-byte what #242 was built against", () => {
  const changed = PINNED.filter(([file, fn, want]) => sha(fnSource(file, fn)) !== want).map(([file, fn]) => `${file}:${fn}`);
  assert.deepEqual(changed, [], `the final-submit gate changed (hard rule 1): ${changed.join(", ")} — a gate change needs its own safety-critical issue and owner approval; update the pin only there`);
});

const fill = (n: string): RecipeStep => ({ action: "fill", selector: { name: n }, field: "homeownerName" } as RecipeStep);
const MARK = { action: "stopForReview" } as RecipeStep;
const SUBMIT = { action: "click", selector: { text: "Submit Application" }, isFinalSubmit: true } as RecipeStep;
const NOT_LAST = "the isFinalSubmit step (index 1) is not the last step (2)";
const NO_MARK = "the isFinalSubmit step does not immediately follow a stopForReview marker";

await check("SHAPES: recipeShapeProblems answers every representative shape exactly as before", () => {
  const table: Array<[name: string, steps: RecipeStep[] | null, problems: string[]]> = [
    ["null steps", null, []],
    ["no steps", [], []],
    ["no flagged step (the manual recipe)", [fill("a"), MARK], []],
    ["marker then ONE terminal flagged click (the valid shape)", [fill("a"), MARK, SUBMIT], []],
    ["the pre-#242 learned shape: flagged click, no marker", [fill("a"), SUBMIT], [NO_MARK]],
    ["a flagged click alone", [SUBMIT], [NO_MARK]],
    ["two flagged clicks", [fill("a"), MARK, SUBMIT, SUBMIT], ["2 steps are flagged isFinalSubmit (at most one is allowed): indexes 2, 3", NO_MARK]],
    ["a flagged click that is not last", [MARK, SUBMIT, fill("b")], [NOT_LAST]],
    ["a flagged fill", [fill("a"), MARK, { ...fill("b"), isFinalSubmit: true } as RecipeStep], ['the isFinalSubmit step is a "fill", not a click']],
    ["marker not immediately before", [MARK, fill("a"), SUBMIT], [NO_MARK]],
  ];
  for (const [name, steps, want] of table) assert.deepEqual(recipeShapeProblems(steps), want, name);
});

await check("GATE: mayClickFinalSubmit is true in exactly ONE of 32 rows (env, approval, same run, terminal step, valid shape all hold), and each refusal names its condition", () => {
  let trues = 0;
  for (let m = 0; m < 32; m++) {
    const env = !!(m & 1), approved = !!(m & 2), sameRun = !!(m & 4), terminal = !!(m & 8), shape = !!(m & 16);
    const ctx: FinalSubmitContext = {
      envAllows: env, runId: "run-1",
      runApproval: approved ? { approver: "A. Person", runId: sameRun ? "run-1" : "run-2" } : null,
      stepIsTerminalFlagged: terminal, recipeShapeValid: shape,
    };
    const ok = mayClickFinalSubmit(ctx);
    const refusals = finalSubmitRefusals(ctx).join(" | ");
    if (ok) trues++;
    assert.equal(ok, env && approved && sameRun && terminal && shape, `row ${m}`);
    if (!env) assert.match(refusals, /PORTAL_ALLOW_FINAL_SUBMIT is not 1/, `row ${m}`);
    if (!approved) assert.match(refusals, /no named person approved this run/, `row ${m}`);
    if (approved && !sameRun) assert.match(refusals, /approval is for a different run/, `row ${m}`);
    if (!terminal) assert.match(refusals, /not the recipe's single terminal isFinalSubmit step/, `row ${m}`);
    if (!shape) assert.match(refusals, /recipe shape is invalid/, `row ${m}`);
  }
  assert.equal(trues, 1);
  assert.equal(mayClickFinalSubmit(null), false);
  assert.equal(mayClickFinalSubmit({ envAllows: true, runId: "r", runApproval: { approver: " ", runId: "r" }, stepIsTerminalFlagged: true, recipeShapeValid: true }), false, "a blank approver is no approval");
});

const { pushFinalSubmitBehindReviewMarker } = await import("../../portal-bot/src/adapters/autoLearnAdapter");

await check("LEARNED: the learner records the flagged click behind ONE plain marker, and the result passes recipeShapeProblems", () => {
  const steps = [fill("a"), fill("b")];
  pushFinalSubmitBehindReviewMarker(steps, { ...SUBMIT });
  assert.deepEqual(steps.map((st) => st.action), ["fill", "fill", "stopForReview", "click"]);
  assert.equal(steps[2].isFinalSubmit, undefined, "the marker is not a flagged step");
  assert.equal(steps[2].outwardAction, undefined, "the marker is not an outward action");
  assert.deepEqual(recipeShapeProblems(steps), []);
  // A plain marker already in front is not doubled.
  const marked = [fill("a"), { ...MARK }];
  pushFinalSubmitBehindReviewMarker(marked, { ...SUBMIT });
  assert.deepEqual(marked.map((st) => st.action), ["fill", "stopForReview", "click"]);
  // A signature request's outward stop is not the review marker: a plain one goes after it.
  const signed = [fill("a"), { action: "stopForReview", outwardAction: "request_signatures", isFinalSubmit: false } as RecipeStep];
  pushFinalSubmitBehindReviewMarker(signed, { ...SUBMIT });
  assert.deepEqual(signed.map((st) => `${st.action}${st.outwardAction ? `:${st.outwardAction}` : ""}`), ["fill", "stopForReview:request_signatures", "stopForReview", "click"]);
  assert.deepEqual(recipeShapeProblems(signed), []);
});

if (failures) { console.error(`\nrecipeShapeGatePin: ${failures} check(s) FAILED`); process.exit(1); }
console.log("\nrecipeShapeGatePin: all checks passed");
