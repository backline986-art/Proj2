// NEW VS EXISTING SYSTEM IS THIS JOB'S ANSWER AT LEARN AND AT REPLAY (#379) — real Chromium, two layouts.
//
// A shared recipe replayed its learn job's "Change to an existing system" into an "Application Type"
// select on a NEW-system job, and the portal refused it. The label says nothing; only the options do.
//   P1 a utility-form select ("-- Select --" / "New system" / "Change to an existing system"): the learn
//      on a NEW job selects "New system" (over the planner's pick) and records the step BOUND, options
//      kept, no value; its replay selects "Change…" on an EXISTING job and "New…" on a NEW one.
//   P2 a permit-portal fieldset radio group ("Is this a new installation or an addition to an existing
//      system?"): the same, the question read from the group, the sibling ticked by its label — the
//      replay page lists the options in the OTHER order, so position cannot pass it.
//   P3 an old select literal (no field, no options), through the real replay binder: a NEW job selects
//      "New system" from the live options.
//   P4 an old radio literal ("Addition to existing system"): ticked on an EXISTING job; on a NEW job the
//      run stops AT that step, named, "New installation" stays unticked and the Next after it is never
//      clicked.
//   P5 an unknown job at learn: nothing picked, Next not pressed, the learn stops naming the question
//      and its options, and no step with a literal is saved.
//   P6 ambiguous options on an EXISTING job: the learn and the replay both stop, named; nothing picked.
//   DEFENCE an unbound literal that skipped the binder is refused by the replay adapter, named.
//   E1 a terms checkbox on the same page is learned and replayed as a literal check, as today.
// Synthetic pages and values only; loopback; nothing is filed. Run:
//   npx tsx portal-bot/src/adapters/systemNewness.dom.smoke.ts
import "../smokeArtifactDirs";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import type { PortalRecipe, RecipeStep } from "../../../shared/src/types";

delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "system-newness-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");

const { AutoLearnAdapter } = await import("./autoLearnAdapter");
type LearnPlanner = import("./autoLearnAdapter").LearnPlanner;
const { RecipeAdapter } = await import("./recipeAdapter");
const { bindRecipeForReplay } = await import("../../../backend/src/recipeReplayBinding");
const { SYSTEM_NEWNESS_KEY } = await import("../../../shared/src/perJobQuestions");
const KEY = SYSTEM_NEWNESS_KEY;

let failures = 0;
let total = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  total++;
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};

const SELECT_PAGE = (options: string[]) => `<!doctype html><html><body>
  <h2>Interconnection Application</h2>
  <form action="/review" method="get">
    <label for="apptype">Application Type</label>
    <select id="apptype" name="apptype"><option value="">-- Select --</option>${options.map((o) => `<option>${o}</option>`).join("")}</select>
    <label><input type="checkbox" id="terms" name="terms"> I agree to the terms and conditions</label>
    <button type="submit" id="next">Next</button>
  </form>
</body></html>`;
const RADIO_PAGE = (order: Array<["newInst" | "addExist", string]>) => `<!doctype html><html><body>
  <h2>Project Information</h2>
  <form action="/review" method="get">
    <fieldset><legend>Is this a new installation or an addition to an existing system?</legend>
      ${order.map(([id, text]) => `<label><input type="radio" name="installType" id="${id}" value="${id}"> ${text}</label>`).join("\n      ")}
    </fieldset>
    <button type="submit" id="next">Next</button>
  </form>
</body></html>`;
const P1_OPTIONS = ["New system", "Change to an existing system"];
const P6_OPTIONS = ["New system", "Addition to existing system", "Addition of storage only to an existing system"];
const PAGES: Record<string, string> = {
  "/p1": SELECT_PAGE(P1_OPTIONS),
  "/p6": SELECT_PAGE(P6_OPTIONS),
  // The same control worded so the job's own words are no substring of the right option: only the
  // mapping (an option that SPEAKS the side) can find it — a contains-match cannot.
  "/p1b": SELECT_PAGE(["Modify an existing solar system", "Install a new solar system"]),
  "/p2": RADIO_PAGE([["newInst", "New installation"], ["addExist", "Addition to existing system"]]),
  "/p2r": RADIO_PAGE([["addExist", "Addition to existing system"], ["newInst", "New installation"]]),
  // One fillable control on the review page: the replay's after-advance wait for interactive controls
  // ends at once instead of running out its 12 s on every replay (the smoke stays inside the runner's budget).
  "/review": "<!doctype html><html><body><h1>Review your application</h1><p>Please review before submitting.</p><label for=\"notes\">Notes to reviewer</label><input id=\"notes\" name=\"notes\"><button id=\"submit\">Submit Application</button></body></html>",
};
const hits: string[] = [];
const server = http.createServer((q, r) => {
  const url = String(q.url || "/");
  hits.push(url);
  r.writeHead(200, { "Content-Type": "text/html" });
  r.end(PAGES[url.split("?")[0]] ?? "<p>not found</p>");
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const reviewHits = (): string[] => hits.filter((h) => h.startsWith("/review"));

const browser = await chromium.launch();
const newPage = async (p: string) => {
  const ctx = await browser.newContext();
  await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
  const page = await ctx.newPage();
  await page.goto(`${base}${p}`);
  return page;
};

// ── LEARN ───────────────────────────────────────────────────────────────────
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
  if (/review/i.test(req.pageTitle ?? "") || /Review your application/.test(req.bodyText ?? "")) return { fills: [], atReview: true };
  return { fills, advanceSelectorIndex: advance, atReview: false };
};
async function learn(p: string, systemNewness: string) {
  hits.length = 0;
  const page = await newPage(p);
  const a = new AutoLearnAdapter("Synthetic Utility", wrongPlanner, { maxPages: 2, systemNewness, policyProfile: "none" });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (a as any).page = page;
  const r = await a.learn({ portalUrl: `${base}${p}` } as never,
    { projectAddress: "1 Test St, Springfield, IL, 62701", city: "Springfield", state: "IL", zip: "62701", homeownerName: "T" } as never);
  const at = page.url();
  const select = await page.locator("#apptype").inputValue().catch(() => "(gone)");
  const ticked = await page.locator("input[name=installType]:checked").getAttribute("id").catch(() => null);
  await page.context().close();
  return { r, at, select, ticked, review: reviewHits() };
}

console.log("\n[P1] select layout, learn on a NEW job");
const l1 = await learn("/p1", "New system");
const s1 = l1.r.steps.find((s) => s.selector?.css === "#apptype" || /application type/i.test(String(s.note ?? "")));
check("P1 learn: the NEW job's 'New system' is what went to the portal (not the planner's pick)",
  l1.review.some((h) => /apptype=New\+system/.test(h)), `review hits=${JSON.stringify(l1.review)}`);
check("P1 learn: the step is saved BOUND — field = the key, options recorded, no value",
  !!s1 && s1.field === KEY && s1.value === undefined && JSON.stringify(s1.options) === JSON.stringify(P1_OPTIONS),
  JSON.stringify(s1));
const t1 = l1.r.steps.find((s) => /terms and conditions/i.test(String(s.note ?? "")));
check("E1 learn: the terms checkbox stays a literal check", !!t1 && t1.action === "check" && !t1.field, JSON.stringify(t1));

console.log("\n[P2] radio layout, learn on a NEW job");
const l2 = await learn("/p2", "New system");
const s2 = l2.r.steps.find((s) => s.action === "check" && s.field === KEY);
check("P2 learn: 'New installation' was ticked and submitted (not the planner's 'Addition')",
  l2.review.some((h) => /installType=newInst/.test(h)), `review hits=${JSON.stringify(l2.review)}`);
check("P2 learn: the radio step is saved BOUND with the group's options, read from the fieldset",
  !!s2 && /New installation/.test(String(s2.selector?.label ?? s2.note ?? "")) && JSON.stringify(s2.options) === JSON.stringify(["New installation", "Addition to existing system"])
  && /new installation or an addition/i.test(String(s2.fingerprint?.section ?? "")),
  JSON.stringify(l2.r.steps.filter((s) => s.action === "check")));
check("P2 learn: no step carries the planner's 'Addition' tick",
  !l2.r.steps.some((s) => s.action === "check" && /Addition to existing/.test(String(s.note ?? "")) && s.field !== KEY), JSON.stringify(l2.r.steps.map((s) => s.note)));

console.log("\n[P5] unknown job at learn");
const l5 = await learn("/p1", "");
check("P5 learn: stops for a person, naming the question and its options",
  l5.r.ok === false && (l5.r as { stopReason?: string }).stopReason === "per_job_question"
  && /Application Type/.test(l5.r.message ?? "") && /"New system"/.test(l5.r.message ?? "") && /"Change to an existing system"/.test(l5.r.message ?? ""),
  `${(l5.r as { stopReason?: string }).stopReason} :: ${l5.r.message}`);
check("P5 learn: nothing picked and Next not pressed", l5.select === "" && l5.review.length === 0, `select=${JSON.stringify(l5.select)} review=${JSON.stringify(l5.review)}`);
check("P5 learn: no step with a literal answer to the question is saved",
  !l5.r.steps.some((s) => /application type/i.test(String(s.note ?? "")) && (s.value || s.field)), JSON.stringify(l5.r.steps));
const l5r = await learn("/p2", "");
check("P5 learn (radio): stops, nothing ticked, Next not pressed",
  (l5r.r as { stopReason?: string }).stopReason === "per_job_question" && l5r.ticked === null && l5r.review.length === 0,
  `${l5r.r.message} ticked=${l5r.ticked} review=${JSON.stringify(l5r.review)}`);

console.log("\n[P6] ambiguous options at learn, EXISTING job");
const l6 = await learn("/p6", "Existing system");
check("P6 learn: stops, named, never picks by position",
  (l6.r as { stopReason?: string }).stopReason === "per_job_question" && l6.select === "" && l6.review.length === 0,
  `${l6.r.message} select=${JSON.stringify(l6.select)}`);

// ── REPLAY ──────────────────────────────────────────────────────────────────
const recipeOf = (steps: RecipeStep[], p: string): PortalRecipe => ({
  id: "rcp-newness", scopeType: "utility", profileKey: "il|synthetic utility", state: "IL", ahj: "", utility: "Synthetic Utility",
  portalPlatform: "powerclerk", portalUrl: `${base}${p}`, status: "complete", version: 1, steps,
  createdBy: "test", createdAt: "", updatedAt: "", notes: "", discipline: "",
} as unknown as PortalRecipe);
const NEXT: RecipeStep = { action: "click", selector: { css: "#next" }, note: "advance: Next" } as RecipeStep;
async function replay(steps: RecipeStep[], p: string, answer: string, opts: { bind?: boolean } = {}) {
  hits.length = 0;
  const fieldValues: Record<string, string> = { [KEY]: answer };
  let run = steps;
  if (opts.bind) {
    const b = bindRecipeForReplay({ steps, portalUrl: `${base}${p}`, project: { id: "p", state: "IL", city: "Springfield", parserSnapshot: {} } as never, fieldValues, track: "nem", borrowed: null, agency: null });
    run = b.steps;
  }
  const page = await newPage(p);
  const a = new RecipeAdapter(recipeOf(run, p), fieldValues, {}, { autoSubmit: false, stallTimeoutMs: 45_000 } as never);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (a as any).page = page;
  const res = await a.fillApplication({} as never).catch((e: unknown) => ({ ok: false, message: String((e as Error)?.message ?? e) }));
  const onPage = page.url().includes("/review") ? "(review)" : await page.locator("#apptype").inputValue().catch(() => "?");
  const ticked = await page.locator("input[name=installType]:checked").getAttribute("id").catch(() => null);
  await page.context().close();
  return { res: res as { ok: boolean; message?: string }, onPage, ticked, review: reviewHits() };
}
const learnedSelect = l1.r.steps.filter((s) => s.selector?.css === "#apptype" || s.field === KEY || /terms/i.test(String(s.note ?? "")));
const learnedRadio = l2.r.steps.filter((s) => s.field === KEY);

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
const r2e = await replay([...learnedRadio, NEXT], "/p2r", "Existing system");
check("P2 replay: an EXISTING job ticks 'Addition to existing system' by its label", r2e.review.some((h) => /installType=addExist/.test(h)), JSON.stringify(r2e));
const r2n = await replay([...learnedRadio, NEXT], "/p2r", "New system");
check("P2 replay: a NEW job ticks 'New installation' by its label", r2n.review.some((h) => /installType=newInst/.test(h)), JSON.stringify(r2n));

console.log("\n[P3] an old select literal through the binder");
const OLD_SELECT: RecipeStep = { action: "select", phase: "fill", selector: { css: "#apptype", label: "Application Type" }, note: "Application Type", value: "Change to an existing system" } as RecipeStep;
const r3 = await replay([OLD_SELECT, NEXT], "/p1", "New system", { bind: true });
check("P3 replay: the old literal is rebound and a NEW job selects 'New system' from the live options",
  r3.review.some((h) => /apptype=New\+system/.test(h)), JSON.stringify(r3));

console.log("\n[P4] an old radio literal through the binder");
const OLD_RADIO: RecipeStep = { action: "check", phase: "fill", selector: { css: "#addExist", label: "Addition to existing system" }, note: "Addition to existing system",
  fingerprint: { section: "Is this a new installation or an addition to an existing system?" } } as RecipeStep;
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

console.log("\n[DEFENCE] an unbound literal that skipped the binder");
const rd = await replay([OLD_SELECT, NEXT], "/p1", "New system");
check("DEFENCE replay: the adapter refuses the unbound literal, named; nothing selected, Next never clicked",
  rd.res.ok === false && /Application Type/.test(rd.res.message ?? "") && rd.onPage === "" && rd.review.length === 0, JSON.stringify(rd));

await browser.close();
server.close();
console.log(`\n${total - failures}/${total} new-vs-existing DOM checks passed.`);
if (failures) { console.error(`${failures} new-vs-existing DOM check(s) FAILED.`); process.exit(1); }
process.exit(0);
