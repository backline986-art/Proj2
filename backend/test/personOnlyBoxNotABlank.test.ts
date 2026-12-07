// #277 — A CAPTCHA BOX AT REVIEW IS NOT A BLANK THE REPLAY FORGOT.
//
// The replay's required sweep lists every required box still empty, and on a review page that
// carries a CAPTCHA it lists that box too ("Type the characters you see in the image above").
// Automation never types one (hard rule 1), so it is empty on every filing of that portal. Read as a
// blank it demoted a clean, review-verified replay to "replayed with gaps" (blaming the recipe) and
// put the CAPTCHA at the top of the production KPI's gap list.
//
// This pins the READERS' split (splitRequiredBlanks, one predicate with the #568 click refusal):
//   must-pass:    a CAPTCHA-only "blank" scores as the clean/verified run it is, and the box is still
//                 named in the verdict (never dropped silently); the KPI counts it apart.
//   must-exclude: a CAPTCHA beside an ordinary blank still scores as gaps, the ordinary box named and
//                 counted once; an ordinary blank alone is unchanged; a box whose name merely sits on
//                 a review page ("Contact email [Review]") is still a blank.
// The adapter's own list is not touched: the click refusal still sees the CAPTCHA (asserted below).
//
// Run: tsx backend/test/personOnlyBoxNotABlank.test.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "person-only-box-"));
  process.env.AUTOPILOT_DB_PATH = path.join(dir, "test.db");
  process.env.AUTOPILOT_AUTO_START = "0";
  process.env.ANTHROPIC_API_KEY = "";
  const { scoreReplayOutcome } = await import("../src/replayBenchmark");
  const { requiredEmptyRefusal } = await import("../../portal-bot/src/requiredEmptyAtSubmit");
  const { openDatabase } = await import("../src/db");
  const { getStagingQuality } = await import("../src/kpi");
  const { createProject } = await import("../src/repository");
  const db = await openDatabase();

  let failures = 0;
  let total = 0;
  const check = (name: string, ok: boolean, detail = ""): void => {
    total++;
    if (!ok) { failures++; console.error(`FAIL - ${name}${detail ? ` — ${detail}` : ""}`); }
    else console.log(`ok   - ${name}`);
  };

  // Invented names. The swept name carries its page in brackets, as the adapter writes it.
  const CAPTCHA = "Type the characters you see in the image above [Review and Submit]";
  const PLAIN = "Other parties to have access to the project [Contact Information]";
  const ON_REVIEW = "Contact email [Review and Submit]";
  // A clean, review-verified replay; the message never names a CAPTCHA, so the early
  // challenge-wall branch of the scorer cannot be what decides these cases.
  const base = {
    ok: true, executed: 24, recorded: 24, skipped: [], driftWarnings: [], healedSteps: [],
    reviewFieldsSeen: 41, reviewFieldsConfirmed: 3, reviewMismatches: [],
    message: "Replayed 24 recorded step(s); stopped at review.",
  };

  // ---------------------------------------------------------------- the scorer (benchmark)
  const onlyCaptcha = scoreReplayOutcome({ ...base, requiredStillEmpty: [CAPTCHA] });
  check("MUST-PASS a CAPTCHA-only required-empty list scores verified_accurate, not replayed_with_gaps",
    onlyCaptcha.rung === "verified_accurate", JSON.stringify(onlyCaptcha));
  check("MUST-PASS ...and the CAPTCHA box is still NAMED in the verdict, as one only a person types",
    onlyCaptcha.reason.includes("Type the characters you see") && /only a person types/.test(onlyCaptcha.reason),
    onlyCaptcha.reason);

  const unreadCaptcha = scoreReplayOutcome({ ...base, reviewFieldsSeen: 0, requiredStillEmpty: [CAPTCHA] });
  check("MUST-PASS an unreadable review with only a CAPTCHA empty is replayed_clean (UNVERIFIED), the box named",
    unreadCaptcha.rung === "replayed_clean" && /UNVERIFIED/.test(unreadCaptcha.reason) && /only a person types/.test(unreadCaptcha.reason),
    JSON.stringify(unreadCaptcha));

  const both = scoreReplayOutcome({ ...base, requiredStillEmpty: [CAPTCHA, PLAIN] });
  check("MUST-EXCLUDE a CAPTCHA beside an ordinary required blank still scores replayed_with_gaps",
    both.rung === "replayed_with_gaps", JSON.stringify(both));
  check("MUST-EXCLUDE ...counting ONE blank, the ordinary box named; the CAPTCHA said apart",
    /^1 required field\(s\) left blank \(Other parties/.test(both.reason) && /only a person types/.test(both.reason),
    both.reason);

  const plain = scoreReplayOutcome({ ...base, requiredStillEmpty: [PLAIN] });
  check("MUST-EXCLUDE an ordinary blank alone is unchanged: replayed_with_gaps, no person-only words",
    plain.rung === "replayed_with_gaps" && /^1 required field\(s\) left blank/.test(plain.reason) && !/only a person types/.test(plain.reason),
    JSON.stringify(plain));

  const onReview = scoreReplayOutcome({ ...base, requiredStillEmpty: [ON_REVIEW] });
  check("MUST-EXCLUDE a box that merely sits on the review page is still a blank",
    onReview.rung === "replayed_with_gaps", JSON.stringify(onReview));

  const mismatch = scoreReplayOutcome({ ...base, requiredStillEmpty: [CAPTCHA], reviewMismatches: [{ field: "homeownerName", expected: "A Example", found: "B Example" }] });
  check("MUST-PASS a review mismatch beside a CAPTCHA still says DO NOT SUBMIT, and still names the CAPTCHA box",
    mismatch.rung === "replayed_clean" && /DO NOT SUBMIT/.test(mismatch.reason) && /only a person types/.test(mismatch.reason),
    JSON.stringify(mismatch));

  const none = scoreReplayOutcome({ ...base, requiredStillEmpty: [] });
  check("MUST-PASS nothing empty: verified_accurate with no person-only words (base unchanged)",
    none.rung === "verified_accurate" && !/only a person types/.test(none.reason), JSON.stringify(none));

  // ---------------------------------------------------------------- the click is NOT relaxed
  check("RULE 1 the approved final-submit refusal still refuses on the same CAPTCHA box",
    /only a person types/.test(requiredEmptyRefusal([CAPTCHA], []) ?? ""), String(requiredEmptyRefusal([CAPTCHA], [])));

  // ---------------------------------------------------------------- the production KPI
  const { project } = createProject(db, {
    owner: "Test Owner", street: "1 Example Way", city: "Exampleton", state: "OR", zip: "97000",
    ahj: "Exampleton", utility: "Example Power",
  } as never);
  let n = 0;
  const addRun = (data: Record<string, unknown>): void => {
    n++;
    // The report where the adapter puts it: on the STEP (read through mergeStepReport).
    const result = { portalName: "ExamplePortal", ok: true, steps: [{ ok: true, message: base.message, data }] };
    db.run(
      `INSERT INTO portal_runs (id, project_id, run_type, status, started_at, finished_at, result_json)
       VALUES (?, ?, 'prepare_submit', 'succeeded', ?, ?, ?)`,
      [`run-${n}`, project.id, "2026-06-15T10:00:00.000Z", "2026-06-15T10:05:00.000Z", JSON.stringify(result)],
    );
  };
  const window = { start: "2026-01-01", end: "2026-12-31", orgId: null as string | null };
  const report = { executed: 24, skipped: [], driftWarnings: [], reviewFieldsSeen: 41, reviewFieldsConfirmed: 3, reviewMismatches: [], requiredFieldsSeen: ["A", "B"] };

  addRun({ ...report, requiredStillEmpty: [CAPTCHA] });
  let q = getStagingQuality(db, window);
  check("MUST-PASS KPI: a CAPTCHA-only run is clean AND verified, needs no human for a blank, 0 blanks",
    q.clean === 1 && q.verified === 1 && q.neededHuman === 0 && q.avgBlanksPerRun === 0, JSON.stringify(q));
  check("MUST-PASS KPI: the CAPTCHA is not a top gap, and the run is counted apart (personOnlyRuns 1)",
    !q.topGaps.length && q.personOnlyRuns === 1, JSON.stringify(q));

  addRun({ ...report, requiredStillEmpty: [CAPTCHA, PLAIN] });
  q = getStagingQuality(db, window);
  check("MUST-EXCLUDE KPI: a CAPTCHA beside an ordinary blank is not clean and needs a human",
    q.clean === 1 && q.verified === 1 && q.neededHuman === 1, JSON.stringify(q));
  check("MUST-EXCLUDE KPI: the ordinary box is the one top gap, the CAPTCHA never one",
    q.topGaps.length === 1 && /^Other parties/.test(q.topGaps[0].field) && q.personOnlyRuns === 2, JSON.stringify(q.topGaps));

  addRun({ ...report, requiredStillEmpty: [ON_REVIEW] });
  q = getStagingQuality(db, window);
  check("MUST-EXCLUDE KPI: a box that merely sits on the review page still counts as a blank",
    q.neededHuman === 2 && q.topGaps.some((g) => /^Contact email/.test(g.field)) && q.personOnlyRuns === 2, JSON.stringify(q));

  console.log(`\n${total - failures}/${total} person-only-box check(s) passed.`);
  if (failures) { console.error(`${failures} person-only-box check(s) FAILED.`); process.exit(1); }
  process.exit(0);
}

main().catch((err) => { console.error(err); process.exit(1); });
