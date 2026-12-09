// #510 S2 — THE "blocker" LITERAL PIN (design section 2, "What happens to every severity door").
//
// Since S2 a reviewer rule's own "blocker" is only its OWN severity: the check policy
// (checkPolicy.applyPolicyLive, in the gate fold) decides what holds. The design's end state is a
// grep that allows the literal only in checkPolicy.ts and an enumerated list for outside rows. S2
// pins where the literal stands TODAY, file by file, as a ratchet: a file may not gain one, and a
// file that has none may not start. Lowering a count is always allowed (and should lower its pin).
// A new hold door therefore needs a deliberate edit here, reviewed in its PR — the place a reviewer
// asks "is this an outside row, or should the policy decide it?".
//
// KILL: add a "blocker" literal to any backend/src file (or raise a pin by one less than its count)
// and this test fails.
//
// Run: npx tsx backend/test/checkPolicyBlockerLiterals.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");

/** Occurrences of the string literal "blocker" per backend/src file, as of #510 S2. historicalFailures: its
 *  4th is the keywords' own severity when a test sets the policy aside (the strict direction).
 *  Review of PR #573: policyLowered.ts (2) is the policy's own "was a blocker, lowered" predicate moved out of
 *  checkPolicy.ts (6 -> 4); repository.ts +2 READ a learned cause's lowering (loweredLearnedCauseItems) to
 *  make it an item to tick. None is a new hold door.
 *  #484: reviewerEngine.ts +2 is reviewerBlockerFindings, the one "which findings hold" filter that replaced
 *  nine copies (repository.ts 80 -> 72, nextStep.ts 2 -> 1), and the `plan-set-absent` OUTSIDE row a report
 *  that reviewed nothing (no plan set on file) holds under: the Stage precondition already listed in
 *  checkPolicy.ts as an outside row, not a new hold door. */
const PINNED: Readonly<Record<string, number>> = {
  "ahjReviewRules.ts": 1, "amendmentChecks.ts": 1, "baselineRules.ts": 4, "checkPolicy.ts": 4, "codeReviewRules.ts": 17,
  "designCriteria.ts": 5, "electricalSizing.ts": 1, "eligibilityLimits.ts": 1, "essReview.ts": 1, "historicalFailures.ts": 4,
  "jurisdictionQcRules.ts": 4, "nextStep.ts": 1, "policyLowered.ts": 2, "policyTodos.ts": 1, "pvWorksheetGate.ts": 8, "qc.ts": 32, "repository.ts": 72,
  "reviewSubject.ts": 1, "reviewerEngine.ts": 18, "reviewerOverrides.ts": 10, "reviewerVision.ts": 3, "runTriage.ts": 4,
  "server.ts": 1, "smoke.ts": 2, "stateRules.ts": 1, "utilityInterconnectionRules.ts": 1, "utilityRequirements.ts": 7,
  "utilityRequirementsResearch.ts": 1, "validation.ts": 2,
};

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); } catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

function counts(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of fs.readdirSync(SRC).filter((x) => x.endsWith(".ts")).sort()) {
    const n = (fs.readFileSync(path.join(SRC, f), "utf8").match(/"blocker"/g) ?? []).length;
    if (n) out[f] = n;
  }
  return out;
}

const now = counts();
check("no backend/src file gains a \"blocker\" literal, and no new file starts one", () => {
  const over = Object.entries(now).filter(([f, n]) => n > (PINNED[f] ?? 0)).map(([f, n]) => `${f}: ${n} (pinned ${PINNED[f] ?? 0})`);
  assert.deepEqual(over, [], "a new \"blocker\" literal: is this an outside row, or should the check policy decide it? Update the pin only with that answer in the PR.");
});
check("the pin is not stale: every pinned file still exists", () => {
  const gone = Object.keys(PINNED).filter((f) => !fs.existsSync(path.join(SRC, f)));
  assert.deepEqual(gone, []);
});
check("the scan reads real files (it finds the policy module's own literals)", () => {
  assert.ok((now["checkPolicy.ts"] ?? 0) > 0);
});

if (failures) { console.error(`\n${failures} blocker-literal test(s) failed.`); process.exit(1); }
console.log("\nAll blocker-literal tests passed.");
process.exit(0);
