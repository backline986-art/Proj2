// THE BOARD SAYS HOW LONG EACH STEP HAS WAITED, AND "OVERDUE FIRST" SORTS (process review 2026-12-01).
//
// Evidence: the list answer (compactNextStep) dropped the step's `since`, so 32 of 33 cards read
// "today" while the oldest waiting item was 98 days old; and the board's "Overdue first" sort option
// was never applied (the fetch skipped it and nothing sorted on the client).
//
// The fix:
//   - compactNextStep keeps `since`; the dashboard's compactGateAnswer keeps it too (a card whose gate
//     answer arrived must not lose its age);
//   - each board card and projects-table row prints "N days" from it;
//   - "Overdue first" puts overdue answers first, then the oldest step, then unknown ages.
//   MUST-PASS    a step since 98 days ago reads "98 days"; overdue/oldest sort to the top.
//   MUST-EXCLUDE a missing, unparseable or future since prints NOTHING (never "today" / "0 days");
//                any other sort keeps the server's order.
import "./_isolate";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let failures = 0;
const check = (name: string, ok: boolean, detail = ""): void => {
  if (!ok) { failures++; console.error(`FAIL ${name}${detail ? ` — ${detail}` : ""}`); }
  else console.log(`ok   ${name}`);
};

const here = path.dirname(fileURLToPath(import.meta.url));
// DASHBOARD_JS_PATH points a kill run at a pre-fix copy (the live file is never edited to test).
const dashboard = fs.readFileSync(process.env.DASHBOARD_JS_PATH || path.join(here, "..", "..", "frontend", "dashboard.js"), "utf8").replace(/\r\n/g, "\n");
const html = fs.readFileSync(path.join(here, "..", "..", "frontend", "dashboard.html"), "utf8");
const { compactNextStep } = await import("../src/nextStep");

const lift = (name: string): string => {
  const re = new RegExp(`^(?:async )?function ${name}\\(|^const ${name} = `, "m");
  const m = re.exec(dashboard);
  if (!m) return `const ${name} = undefined;`;
  const isConst = m[0].startsWith("const");
  let i = isConst ? m.index + m[0].length : dashboard.indexOf("{", dashboard.indexOf(")", m.index));
  if (isConst && !"{[(".includes(dashboard[i])) { const semi = dashboard.indexOf(";\n", i); return dashboard.slice(m.index, semi + 1); }
  let depth = 0;
  for (; i < dashboard.length; i++) {
    const ch = dashboard[i];
    if (ch === "{" || ch === "[" || ch === "(") depth++;
    else if (ch === "}" || ch === "]" || ch === ")") { depth--; if (depth === 0) { i++; break; } }
  }
  return dashboard.slice(m.index, i) + (isConst ? ";" : "");
};
const NAMES = ["esc", "GATE_ANSWER_TTL_MS", "gateStampFor", "boardStepFor", "compactGateAnswer", "stepAgeDays", "stepAgeHtml", "sortRowsForView"];
const code = NAMES.map(lift).join("\n\n");
// eslint-disable-next-line no-new-func
const lib = new Function("state", `${code}\nreturn { ${NAMES.join(", ")} };`)({ gateAnswers: {} }) as Record<string, any>;

const DAY = 86400000;
const now = Date.parse("2026-12-01T12:00:00Z");
const ago = (d: number) => new Date(now - d * DAY).toISOString();

// ── 1. The server keeps `since` on the compact answer ─────────────────────────────────────────
const base = { key: "staged_awaiting_submit", who: "me", urgency: "today", headline: "h", why: [], button: null, stageIndex: 2, gateChecked: false, allFiled: false, gateCanOverrule: false, hasStagedDraft: true } as const;
check("compactNextStep keeps since", compactNextStep({ ...base, since: ago(98) } as any).since === ago(98), JSON.stringify(compactNextStep({ ...base, since: ago(98) } as any)));
check("compactNextStep adds no since when the step has none", !("since" in compactNextStep({ ...base } as any)));

// ── 2. The dashboard keeps it on the gate's answer too ────────────────────────────────────────
check("compactGateAnswer keeps since", lib.compactGateAnswer({ ...base, since: ago(5) }).since === ago(5));
check("compactGateAnswer adds no since when absent", !("since" in lib.compactGateAnswer({ ...base })));

// ── 3. Age text ─────────────────────────────────────────────────────────────────────────────
check("stepAgeHtml exists", typeof lib.stepAgeHtml === "function");
if (typeof lib.stepAgeHtml === "function") {
  const h98 = lib.stepAgeHtml({ since: ago(98) }, now);
  check("98 days ago reads '98 days'", />98 days</.test(h98), h98);
  check("one day reads '1 day'", />1 day</.test(lib.stepAgeHtml({ since: ago(1) }, now)));
  check("a date-only since (a correction's due date) parses", lib.stepAgeDays("2026-11-21", now) === 10, String(lib.stepAgeDays("2026-11-21", now)));
  // MUST-EXCLUDE: an unknown age is silent — never "today", never "0 days".
  for (const [label, since] of [["missing", undefined], ["empty", ""], ["unparseable", "not a date"], ["future", ago(-3)]] as const) {
    const out = lib.stepAgeHtml({ since }, now);
    check(`${label} since prints nothing`, out === "", out);
  }
  check("no step prints nothing", lib.stepAgeHtml(null, now) === "");
  const esc = lib.stepAgeHtml({ since: `${ago(2)}"><b>x</b>` }, now);
  check("an odd since is escaped or ignored, never markup", !/<b>/.test(esc), esc);
}

// ── 4. "Overdue first" sorts ────────────────────────────────────────────────────────────────
check("dashboard.html still offers 'Overdue first'", /<option value="overdue">Overdue first<\/option>/.test(html));
const row = (id: string, urgency: string, since?: string) => ({ id, updatedAt: "u", nextStep: { key: "ready_to_stage", urgency, gateChecked: true, ...(since ? { since } : {}) } });
const rows = [
  row("fresh", "today", ago(1)),
  row("undated", "today"),
  row("old", "today", ago(98)),
  row("overdueRecent", "overdue", ago(2)),
  row("mid", "waiting", ago(20)),
  row("overdueOld", "overdue", ago(9)),
];
if (typeof lib.sortRowsForView === "function") {
  const order = lib.sortRowsForView(rows, "overdue", now).map((p: { id: string }) => p.id).join(",");
  check("overdue first (oldest overdue on top), then oldest step, unknown ages last",
    order === "overdueOld,overdueRecent,old,mid,fresh,undated", order);
  // MUST-EXCLUDE: another sort is the server's order, untouched.
  const kept = lib.sortRowsForView(rows, "updated_desc", now).map((p: { id: string }) => p.id).join(",");
  check("any other sort keeps the server's order", kept === rows.map((r) => r.id).join(","), kept);
  check("the input array is not mutated", rows[0].id === "fresh");
} else {
  check("sortRowsForView exists", false);
}
// The board and the table both apply it.
check("renderBoard sorts through sortRowsForView", /function renderBoard\(\)[\s\S]*?sortRowsForView\(state\.projects, projectFilterState\.sort\)/.test(dashboard));
check("renderProjectTable sorts through sortRowsForView", /function renderProjectTable\(\)[\s\S]{0,200}sortRowsForView\(state\.projects, projectFilterState\.sort\)/.test(dashboard));
check("board card and table row print the age", (dashboard.match(/stepAgeHtml\(boardStepFor\(/g) || []).length >= 2);

if (failures) { console.error(`\nboardAges: ${failures} FAILED`); process.exit(1); }
console.log("\nboardAges: all checks passed");
process.exit(0);
