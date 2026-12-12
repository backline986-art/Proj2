// SWITCHING PROJECTS PAINTS THE NEW ONE AT ONCE, AND NEVER PAINTS THE OLD ONE AFTER IT.
//
// Opening a project (frontend/dashboard.js selectProject) fetched the record, then ~20 panel reads,
// and painted only when the SLOWEST read had settled. Until then the page still showed the PREVIOUS
// project's name, address and panels. Two worse things rode along: a switch A → B while A was
// loading let A's late answers land in B's state (the loaders wrote `state.x = await api(...)` for
// whichever project they started on), and A's open then painted that mix over B. The submittal
// tracks also waited for three reads in a row (tracks, then lookups, then milestones).
//
// This lifts the REAL open path out of dashboard.js and runs it with a stubbed api whose answers the
// test releases by hand, so "slow" and "out of order" are exact:
//   1. PAINT FIRST   the open paints the new project as soon as its record arrives, before any panel.
//   2. NEWEST WINS   A's panel answers that land after B was opened never reach state, and A's open
//                    never paints after B's; the same when A's record itself is the late one.
//   3. ONE RAIL READ the open's second paint keeps the rail the first paint asked for.
//   4. TOGETHER      the tracks, their lookups and the milestones are asked before any answers.
// Kill check: restore the old selectProject (await everything, then renderDetail) and case 1 fails.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let failures = 0;
const check = (name: string, ok: boolean, detail = ""): void => {
  if (!ok) { failures++; console.error(`FAIL - ${name}${detail ? ` — ${detail}` : ""}`); }
  else console.log(`ok   - ${name}`);
};

const here = path.dirname(fileURLToPath(import.meta.url));
const dashboard = fs.readFileSync(process.env.DASHBOARD_JS_PATH || path.join(here, "..", "..", "frontend", "dashboard.js"), "utf8").replace(/\r\n/g, "\n");
/** A top-level `[async] function NAME(` by bracket balance (submitSeam's pattern). */
const lift = (name: string): string => {
  const m = new RegExp(`^(?:async )?function ${name}\\(`, "m").exec(dashboard);
  if (!m) throw new Error(`dashboard.js: could not find ${name}`);
  let i = dashboard.indexOf("{", dashboard.indexOf(")", m.index));
  let depth = 0;
  for (; i < dashboard.length; i++) {
    const ch = dashboard[i];
    if (ch === "{") depth++;
    else if (ch === "}") { depth--; if (depth === 0) { i++; break; } }
  }
  return dashboard.slice(m.index, i);
};
const NAMES = [
  "selectProject", "loadProjectResource", "loadLiveReadiness", "loadStaleReadings", "loadProjectTimeline",
  "loadProjectTimelineSynced", "loadProcessMap", "loadSubmitGate", "loadPortalQuestions", "loadBillFieldReadings",
  "loadPaymentQuotes", "loadFeeSheet", "loadSubmittalTracks", "loadTrackLookups", "loadProjectMilestones",
  "loadStageResults", "loadCorrectionNotice", "loadNextStep", "loadProjectDocuments", "loadClientComms",
];
const code = NAMES.map(lift).join("\n\n");

type Call = { path: string; project: string; resolve: (v: unknown) => void; done: boolean };
const harness = () => {
  const calls: Call[] = [];
  const paints: Array<{ project: string; keepAutopilot: boolean; tracks: unknown; gate: unknown }> = [];
  const state: Record<string, unknown> = { selectedProjectId: null, autopilot: null };
  const projectOf = (p: string): string => (/^\/api\/projects\/([^/?]+)/.exec(p)?.[1] ?? "");
  const stubs: Record<string, unknown> = {
    api: (p: string) => new Promise((resolve) => { calls.push({ path: p, project: projectOf(p), resolve, done: false }); }),
    // projectDocsList is null so loadProjectDocuments stands down; every other element is a plain object.
    $: (id: string) => (id === "projectDocsList" ? null : {}),
    window: { location: { hash: "" } },
    resetAutopilotRail: () => {},
    clearMessage: () => {},
    showPage: () => {},
    renderProjects: () => {},
    safeRender: (_n: string, fn: () => void) => fn(),
    renderOpsActions: () => {},
    rememberGateAnswer: () => {},
    updatePortalLoginsSummary: () => {},
    syncRecordPermitType: () => {},
    planSetNameButtonHtml: () => "",
    esc: (v: string) => v,
    renderDetail: (opts: { keepAutopilot?: boolean } = {}) => {
      const d = state.detail as { project: { id: string } } | null;
      paints.push({ project: d?.project.id ?? "", keepAutopilot: Boolean(opts.keepAutopilot), tracks: state.submittalTracks, gate: state.submitGate });
    },
  };
  // eslint-disable-next-line no-new-func
  const lib = new Function("state", ...Object.keys(stubs), `${code}\nreturn { selectProject, loadSubmittalTracks };`)(state, ...Object.values(stubs)) as {
    selectProject: (id: string) => Promise<void>;
    loadSubmittalTracks: () => Promise<void>;
  };
  const answer = (c: Call): unknown => {
    if (/^\/api\/projects\/[^/?]+$/.test(c.path)) return { project: { id: c.project } };
    return { from: c.project, tracks: [{ from: c.project }], milestones: [], feeSheet: { from: c.project }, quote: { from: c.project }, receipts: [], nextStep: null };
  };
  /** Release every pending call that matches, then let the microtasks run. */
  const release = async (match: (c: Call) => boolean): Promise<number> => {
    let n = 0;
    for (let round = 0; round < 20; round++) {
      const ready = calls.filter((c) => !c.done && match(c));
      for (const c of ready) { c.done = true; c.resolve(answer(c)); n++; }
      await new Promise((r) => setTimeout(r, 0));
      if (!ready.length && round > 2) break;
    }
    return n;
  };
  return { lib, state, calls, paints, release };
};
const isRecord = (c: Call) => /^\/api\/projects\/[^/?]+$/.test(c.path);

// 1. PAINT FIRST.
{
  const h = harness();
  const open = h.lib.selectProject("A");
  await h.release((c) => isRecord(c) && c.project === "A");
  const pending = h.calls.filter((c) => !c.done && c.project === "A").length;
  check("1. the record arrived and the panels are still loading", pending >= 10, `pending=${pending}`);
  check("1. project A is painted before any panel answers", h.paints.length >= 1 && h.paints[0].project === "A", JSON.stringify(h.paints));
  check("1. that first paint asks for the rail (keepAutopilot off)", h.paints[0]?.keepAutopilot === false);
  await h.release(() => true);
  await open;
  const last = h.paints[h.paints.length - 1];
  check("1. the open paints again once every panel settled, with the panels' answers", last?.project === "A" && (last?.gate as { from?: string } | null)?.from === "A", JSON.stringify(last));
  check("3. every later paint of the open keeps the rail the first one asked for (one rail read per open)", last?.keepAutopilot === true && h.paints.filter((p) => !p.keepAutopilot).length === 1, JSON.stringify(h.paints.map((p) => p.keepAutopilot)));
}

// 2. NEWEST WINS: A's panels land after B was opened.
{
  const h = harness();
  const openA = h.lib.selectProject("A");
  await h.release((c) => isRecord(c) && c.project === "A");
  const openB = h.lib.selectProject("B");
  await h.release((c) => c.project === "B");
  await openB;
  const paintsAfterB = h.paints.length;
  await h.release((c) => c.project === "A"); // A's slow panels finally answer
  check("2. A's late answers never reach B's state (submit gate)", (h.state.submitGate as { from?: string } | null)?.from === "B", JSON.stringify(h.state.submitGate));
  check("2. A's late answers never reach B's state (fee sheet)", (h.state.feeSheet as { from?: string } | null)?.from === "B", JSON.stringify(h.state.feeSheet));
  check("2. A's late answers never reach B's state (tracks)", JSON.stringify(h.state.submittalTracks) === JSON.stringify([{ from: "B" }]), JSON.stringify(h.state.submittalTracks));
  // (A's timeline read starts after its sync and asks for whichever project is open by then: B.)
  await h.release(() => true);
  await openA;
  check("2. A's open never paints after B's", h.paints.length === paintsAfterB && h.paints[h.paints.length - 1].project === "B", JSON.stringify(h.paints.map((p) => p.project)));
}
// 2b. A's RECORD is the late one.
{
  const h = harness();
  const openA = h.lib.selectProject("A");
  const openB = h.lib.selectProject("B");
  await h.release((c) => c.project === "B");
  await openB;
  await h.release(() => true);
  await openA;
  const shown = (h.state.detail as { project: { id: string } }).project.id;
  check("2b. a late record for A does not replace B's", shown === "B", shown);
  check("2b. nothing is painted for A", !h.paints.some((p) => p.project === "A"), JSON.stringify(h.paints.map((p) => p.project)));
}

// 4. TOGETHER.
{
  const h = harness();
  h.state.selectedProjectId = "C";
  const run = h.lib.loadSubmittalTracks();
  await new Promise((r) => setTimeout(r, 0));
  const asked = h.calls.map((c) => c.path);
  check("4. the tracks, their lookups and the milestones are all asked before any answers",
    asked.some((p) => p.endsWith("/submittal-tracks")) && asked.some((p) => p.endsWith("/milestones")) && asked.some((p) => p.endsWith("/permit-process")),
    JSON.stringify(asked));
  await h.release(() => true);
  await run;
  check("4. the tracks still land", JSON.stringify(h.state.submittalTracks) === JSON.stringify([{ from: "C" }]), JSON.stringify(h.state.submittalTracks));
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log("\nall ok");
