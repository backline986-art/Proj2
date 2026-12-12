// NEW VS EXISTING SYSTEM IS THIS JOB'S ANSWER AT LEARN (#379) — real Chromium, two layouts.
//
// A shared recipe replayed its learn job's "Change to an existing system" into an "Application Type"
// select on a NEW-system job, and the portal refused it. The label says nothing; only the options do.
// The planner below picks the WRONG side every time (the learn job's guess), so a pass here is the
// learner answering from the job:
//   P1 a utility-form select ("-- Select --" / "New system" / "Change to an existing system"): a learn on
//      a NEW job files "New system" and records the step BOUND (field = the key), options kept, no value.
//   P2 a permit-portal fieldset radio group ("Is this a new installation or an addition to an existing
//      system?"): "New installation" is ticked, the step recorded bound with the group's options and its
//      question read from the fieldset.
//   P5 an unknown job: nothing picked, Next not pressed, the learn stops naming the question and its
//      options (select and radio), and no step with a literal is saved.
//   P6 ambiguous options on an EXISTING job: the learn stops, named; nothing picked.
//   E1 a terms checkbox on the same page is learned as a literal check, as today.
// The recorded shapes asserted here are the ones systemNewnessReplay.dom.smoke.ts replays
// (systemNewnessFixture LEARNED_*). Synthetic pages; loopback; nothing is filed. Run:
//   npx tsx portal-bot/src/adapters/systemNewnessLearn.dom.smoke.ts
import "../smokeArtifactDirs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "system-newness-learn-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");

const { AutoLearnAdapter } = await import("./autoLearnAdapter");
type LearnPlanner = import("./autoLearnAdapter").LearnPlanner;
const { SYSTEM_NEWNESS_KEY } = await import("../../../shared/src/perJobQuestions");
const { LEARNED_RADIO, LEARNED_SELECT, P1_OPTIONS, P2_OPTIONS, RADIO_QUESTION, startNewnessFixture } = await import("./systemNewnessFixture");
const KEY = SYSTEM_NEWNESS_KEY;

let failures = 0;
let total = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  total++;
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};

const fx = await startNewnessFixture();

/** The planner a learn meets: it picks the WRONG side of the question (the learn job's guess) on the
 *  select / the radio group, ticks the terms box, and presses Next. */
const wrongPlanner: LearnPlanner = async (req) => {
  const fills: Array<{ selectorIndex: number; value: string }> = [];
  let advance: number | undefined;
  req.fields.forEach((f, i) => {
    if (/application type/i.test(f.label)) fills.push({ selectorIndex: i, value: "Change to an existing system" });
    if (/^addition to existing system$/i.test(f.label)) fills.push({ selectorIndex: i, value: "true" });
    if (/terms and conditions/i.test(f.label)) fills.push({ selectorIndex: i, value: "true" });
    if (/^next$/i.test(f.label)) advance = i;
  });
  if (/Review your application/.test(req.bodyText ?? "")) return { fills: [], atReview: true };
  return { fills, advanceSelectorIndex: advance, atReview: false };
};
async function learn(p: string, systemNewness: string) {
  fx.hits.length = 0;
  const page = await fx.newPage(p);
  const a = new AutoLearnAdapter("Synthetic Utility", wrongPlanner, { maxPages: 2, systemNewness, policyProfile: "none" });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (a as any).page = page;
  const r = await a.learn({ portalUrl: `${fx.base}${p}` } as never,
    { projectAddress: "1 Test St, Springfield, IL, 62701", city: "Springfield", state: "IL", zip: "62701", homeownerName: "T" } as never);
  const select = await page.locator("#apptype").inputValue().catch(() => "(gone)");
  const ticked = await page.locator("input[name=installType]:checked").getAttribute("id").catch(() => null);
  await page.context().close();
  return { r, select, ticked, review: fx.reviewHits() };
}
const stopReason = (r: unknown): string => String((r as { stopReason?: string }).stopReason ?? "");

console.log("\n[P1] select layout, learn on a NEW job");
const l1 = await learn("/p1", "New system");
const s1 = l1.r.steps.find((s) => /application type/i.test(String(s.note ?? "")));
check("P1 learn: the NEW job's 'New system' is what went to the portal (not the planner's pick)",
  l1.review.some((h) => /apptype=New\+system/.test(h)), `review hits=${JSON.stringify(l1.review)}`);
check("P1 learn: the step is saved BOUND — field = the key, options recorded, no value (the shape the replay smoke replays)",
  !!s1 && s1.action === LEARNED_SELECT.action && s1.field === KEY && s1.value === undefined && JSON.stringify(s1.options) === JSON.stringify(P1_OPTIONS),
  JSON.stringify(s1));
const t1 = l1.r.steps.find((s) => /terms and conditions/i.test(String(s.note ?? "")));
check("E1 learn: the terms checkbox stays a literal check", !!t1 && t1.action === "check" && !t1.field, JSON.stringify(t1));

console.log("\n[P2] radio layout, learn on a NEW job");
const l2 = await learn("/p2", "New system");
const s2 = l2.r.steps.find((s) => s.action === "check" && s.field === KEY);
check("P2 learn: 'New installation' was ticked and submitted (not the planner's 'Addition')",
  l2.review.some((h) => /installType=newInst/.test(h)), `review hits=${JSON.stringify(l2.review)}`);
check("P2 learn: the radio step is saved BOUND with the group's options, its question read from the fieldset",
  !!s2 && String(s2.selector?.label ?? s2.note ?? "") === String(LEARNED_RADIO.selector?.label) && JSON.stringify(s2.options) === JSON.stringify(P2_OPTIONS)
  && String(s2.fingerprint?.section ?? "") === RADIO_QUESTION,
  JSON.stringify(l2.r.steps.filter((s) => s.action === "check")));
check("P2 learn: no step carries the planner's 'Addition' tick",
  !l2.r.steps.some((s) => s.action === "check" && /Addition to existing/.test(String(s.note ?? "")) && s.field !== KEY), JSON.stringify(l2.r.steps.map((s) => s.note)));

console.log("\n[P5] unknown job at learn");
const l5 = await learn("/p1", "");
check("P5 learn: stops for a person, naming the question and its options",
  l5.r.ok === false && stopReason(l5.r) === "per_job_question"
  && /Application Type/.test(l5.r.message ?? "") && /"New system"/.test(l5.r.message ?? "") && /"Change to an existing system"/.test(l5.r.message ?? ""),
  `${stopReason(l5.r)} :: ${l5.r.message}`);
check("P5 learn: nothing picked and Next not pressed", l5.select === "" && l5.review.length === 0, `select=${JSON.stringify(l5.select)} review=${JSON.stringify(l5.review)}`);
check("P5 learn: no step with a literal answer to the question is saved",
  !l5.r.steps.some((s) => /application type/i.test(String(s.note ?? "")) && (s.value || s.field)), JSON.stringify(l5.r.steps));
const l5r = await learn("/p2", "");
check("P5 learn (radio): stops, nothing ticked, Next not pressed",
  stopReason(l5r.r) === "per_job_question" && l5r.ticked === null && l5r.review.length === 0,
  `${l5r.r.message} ticked=${l5r.ticked} review=${JSON.stringify(l5r.review)}`);

console.log("\n[P6] ambiguous options at learn, EXISTING job");
const l6 = await learn("/p6", "Existing system");
check("P6 learn: stops, named, never picks by position",
  stopReason(l6.r) === "per_job_question" && l6.select === "" && l6.review.length === 0,
  `${l6.r.message} select=${JSON.stringify(l6.select)}`);

await fx.close();
console.log(`\n${total - failures}/${total} new-vs-existing learn DOM checks passed.`);
if (failures) { console.error(`${failures} new-vs-existing learn DOM check(s) FAILED.`); process.exit(1); }
process.exit(0);
