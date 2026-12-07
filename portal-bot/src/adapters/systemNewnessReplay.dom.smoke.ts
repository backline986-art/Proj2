// NEW VS EXISTING SYSTEM IS THIS JOB'S ANSWER AT REPLAY (#379) — real Chromium, two layouts.
//
// A shared recipe replayed its learn job's "Change to an existing system" into an "Application Type"
// select on a NEW-system job, and the portal refused it. Replayed here: the steps a learn now records
// (systemNewnessFixture LEARNED_*, asserted by systemNewnessLearn.dom.smoke.ts) and the literals old
// recipes still hold, through the real replay binder where a stage would bind them:
//   P1 the learned select: EXISTING selects "Change to an existing system", NEW selects "New system";
//      on a page worded so the job's words are no substring of the right option, the option that SPEAKS
//      the side is the one selected.
//   P2 the learned radio, the options listed in the OTHER order: the sibling is ticked by its label.
//   P3 an old select literal (no field, no options), rebound: a NEW job selects "New system" live.
//   P4 an old radio literal ("Addition to existing system"): ticked on an EXISTING job; on a NEW job the
//      run stops AT that step, named, nothing is ticked and the Next after it is never clicked.
//   P6 ambiguous options on an EXISTING job: the run stops, named; nothing selected; Next not clicked.
//   P9 (review) an old literal "a new system at an existing site" on a page with two NEW options (existing
//      site / new construction site): a NEW job selects the recorded one, as that recipe replayed before.
//   DEFENCE an unbound literal that skipped the binder is refused, named.
//   E1 the terms checkbox is ticked as recorded.
// Synthetic pages; loopback; nothing is filed. Run:
//   npx tsx portal-bot/src/adapters/systemNewnessReplay.dom.smoke.ts
import "../smokeArtifactDirs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PortalRecipe, RecipeStep } from "../../../shared/src/types";

delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "system-newness-replay-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");

const { RecipeAdapter } = await import("./recipeAdapter");
const { bindRecipeForReplay } = await import("../../../backend/src/recipeReplayBinding");
const { SYSTEM_NEWNESS_KEY } = await import("../../../shared/src/perJobQuestions");
const { LEARNED_RADIO, LEARNED_SELECT, LEARNED_TERMS, RADIO_QUESTION, SITE_OPTIONS, startNewnessFixture } = await import("./systemNewnessFixture");
const KEY = SYSTEM_NEWNESS_KEY;

let failures = 0;
let total = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  total++;
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};

const fx = await startNewnessFixture();
const recipeOf = (steps: RecipeStep[], p: string): PortalRecipe => ({
  id: "rcp-newness", scopeType: "utility", profileKey: "il|synthetic utility", state: "IL", ahj: "", utility: "Synthetic Utility",
  portalPlatform: "powerclerk", portalUrl: `${fx.base}${p}`, status: "complete", version: 1, steps,
  createdBy: "test", createdAt: "", updatedAt: "", notes: "", discipline: "",
} as unknown as PortalRecipe);
const NEXT: RecipeStep = { action: "click", selector: { css: "#next" }, note: "advance: Next" } as RecipeStep;
async function replay(steps: RecipeStep[], p: string, answer: string, opts: { bind?: boolean } = {}) {
  fx.hits.length = 0;
  const fieldValues: Record<string, string> = { [KEY]: answer };
  let run = steps;
  if (opts.bind) {
    const b = bindRecipeForReplay({ steps, portalUrl: `${fx.base}${p}`, project: { id: "p", state: "IL", city: "Springfield", parserSnapshot: {} } as never, fieldValues, track: "nem", borrowed: null, agency: null });
    run = b.steps;
  }
  const page = await fx.newPage(p);
  const a = new RecipeAdapter(recipeOf(run, p), fieldValues, {}, { autoSubmit: false, stallTimeoutMs: 45_000 } as never);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (a as any).page = page;
  const res = await a.fillApplication({} as never).catch((e: unknown) => ({ ok: false, message: String((e as Error)?.message ?? e) }));
  const onPage = page.url().includes("/review") ? "(review)" : await page.locator("#apptype").inputValue().catch(() => "?");
  const ticked = await page.locator("input[name=installType]:checked").getAttribute("id").catch(() => null);
  await page.context().close();
  return { res: res as { ok: boolean; message?: string }, onPage, ticked, review: fx.reviewHits() };
}
const learnedSelect = [LEARNED_SELECT, LEARNED_TERMS];

console.log("\n[P1] replay of the learned select");
const r1e = await replay([...learnedSelect, NEXT], "/p1", "Existing system");
check("P1 replay: an EXISTING job selects 'Change to an existing system'", r1e.review.some((h) => /apptype=Change\+to\+an\+existing\+system/.test(h)), JSON.stringify(r1e));
check("E1 replay: the terms checkbox is ticked as recorded", r1e.review.some((h) => /terms=on/.test(h)), JSON.stringify(r1e.review));
const r1n = await replay([...learnedSelect, NEXT], "/p1", "New system");
check("P1 replay: a NEW job selects 'New system'", r1n.review.some((h) => /apptype=New\+system/.test(h)), JSON.stringify(r1n));
const r1be = await replay([...learnedSelect, NEXT], "/p1b", "Existing system");
check("P1 replay, the live options worded otherwise: an EXISTING job selects the option that SPEAKS existing",
  r1be.review.some((h) => /apptype=Modify\+an\+existing\+solar\+system/.test(h)), JSON.stringify(r1be));
const r1bn = await replay([...learnedSelect, NEXT], "/p1b", "New system");
check("P1 replay, the live options worded otherwise: a NEW job selects the option that SPEAKS new",
  r1bn.review.some((h) => /apptype=Install\+a\+new\+solar\+system/.test(h)), JSON.stringify(r1bn));

console.log("\n[P2] replay of the learned radio, options in the OTHER order");
const r2e = await replay([LEARNED_RADIO, NEXT], "/p2r", "Existing system");
check("P2 replay: an EXISTING job ticks 'Addition to existing system' by its label", r2e.review.some((h) => /installType=addExist/.test(h)), JSON.stringify(r2e));
const r2n = await replay([LEARNED_RADIO, NEXT], "/p2r", "New system");
check("P2 replay: a NEW job ticks 'New installation' by its label", r2n.review.some((h) => /installType=newInst/.test(h)), JSON.stringify(r2n));

console.log("\n[P3] an old select literal through the binder");
const OLD_SELECT: RecipeStep = { action: "select", phase: "fill", selector: { css: "#apptype", label: "Application Type" }, note: "Application Type", value: "Change to an existing system" } as RecipeStep;
const r3 = await replay([OLD_SELECT, NEXT], "/p1", "New system", { bind: true });
check("P3 replay: the old literal is rebound and a NEW job selects 'New system' from the live options",
  r3.review.some((h) => /apptype=New\+system/.test(h)), JSON.stringify(r3));

console.log("\n[P4] an old radio literal through the binder");
const OLD_RADIO: RecipeStep = { action: "check", phase: "fill", selector: { css: "#addExist", label: "Addition to existing system" }, note: "Addition to existing system",
  fingerprint: { section: RADIO_QUESTION } } as RecipeStep;
const r4e = await replay([OLD_RADIO, NEXT], "/p2", "Existing system", { bind: true });
check("P4 replay: an EXISTING job ticks the recorded 'Addition to existing system'", r4e.review.some((h) => /installType=addExist/.test(h)), JSON.stringify(r4e));
const r4n = await replay([OLD_RADIO, NEXT], "/p2", "New system", { bind: true });
check("P4 replay: a NEW job stops AT that step, named", r4n.res.ok === false && /new installation or an addition/i.test(r4n.res.message ?? ""), String(r4n.res.message));
check("P4 replay: 'New installation' is not ticked, nothing is, and the Next after it is never clicked",
  r4n.ticked === null && r4n.review.length === 0, `ticked=${r4n.ticked} review=${JSON.stringify(r4n.review)}`);

console.log("\n[P6] ambiguous options at replay, EXISTING job");
const r6 = await replay([{ ...OLD_SELECT, field: KEY, value: undefined } as RecipeStep, NEXT], "/p6", "Existing system");
check("P6 replay: stops, named, nothing selected, Next never clicked",
  r6.res.ok === false && /Application Type/.test(r6.res.message ?? "") && r6.onPage === "" && r6.review.length === 0, JSON.stringify(r6));

console.log("\n[P9] two options speak NEW; the old literal's recorded one breaks the tie");
const OLD_SITE: RecipeStep = { ...OLD_SELECT, value: SITE_OPTIONS[0] } as RecipeStep;
const r9 = await replay([OLD_SITE, NEXT], "/p9", "New system", { bind: true });
check("P9 replay: a NEW job selects the recorded 'new system at an existing site', not the new-construction one",
  r9.review.some((h) => decodeURIComponent(h.replace(/\+/g, " ")).includes(`apptype=${SITE_OPTIONS[0]}`)), JSON.stringify(r9));

console.log("\n[DEFENCE] an unbound literal that skipped the binder");
const rd = await replay([OLD_SELECT, NEXT], "/p1", "New system");
check("DEFENCE replay: the adapter refuses the unbound literal, named; nothing selected, Next never clicked",
  rd.res.ok === false && /Application Type/.test(rd.res.message ?? "") && rd.onPage === "" && rd.review.length === 0, JSON.stringify(rd));

await fx.close();
console.log(`\n${total - failures}/${total} new-vs-existing replay DOM checks passed.`);
if (failures) { console.error(`${failures} new-vs-existing replay DOM check(s) FAILED.`); process.exit(1); }
process.exit(0);
