// A CHECKLIST THAT ANSWERS 1 OF ITS 9 ROWS IS NOT A GREEN "FILLED" FORM (process review 2026-12-01).
//
// Evidence: a BCD 5952 prescriptive checklist filled on a job whose plan set stated almost nothing
// came back status "filled" with no blank labels, so the forms panel showed a green "filled PDF",
// while only the assumed module-height row carried a mark.
//
// The fix: the fill result carries checklistRows { answered, total } for a recognized checklist
// (ahjForms.checklistRowsAnswered, from the same sources and context as the marks it draws; a No is
// an answer), and the dashboard shows an amber "N of M rows answered" when answered < total.
//   MUST-PASS    the unknown job reads 1 of 9, amber, never the green badge.
//   MUST-EXCLUDE the complete job reads 9 of 9 and keeps its normal badge; a job answering No on
//                rows counts them as answered; a non-checklist form carries no count.
//
// Synthetic data only. Run: npx tsx backend/test/checklistUnderfill.test.ts
import "./_isolate"; // FIRST
import { REPO } from "./_isolate";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let failures = 0;
const check = (name: string, ok: boolean, detail = ""): void => {
  if (!ok) { failures++; console.error(`FAIL ${name}${detail ? ` — ${detail}` : ""}`); }
  else console.log(`ok   ${name}`);
};

const { fillLoadedForm } = await import("../src/ahjForms");
type Def = Parameters<typeof fillLoadedForm>[0];
type Ctx = Parameters<typeof fillLoadedForm>[2];

const bytes = fs.readFileSync(path.join(REPO, "backend", "test", "fixtures", "bcd-5952-2024.pdf"));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "checklist-underfill-"));
const def = {
  id: "bcd-underfill-test", formName: "BCD 5952", matchJurisdictions: [], sourceUrl: "", version: "stored",
  status: "verified", fillMode: "acroform", recoverPrescriptiveCheckboxes: true,
  textFields: { "Installation address": "project.projectAddress" },
} as unknown as Def;
const ctx = (snapshot: Record<string, unknown>): Ctx => ({
  project: { parserSnapshot: snapshot, city: "Exampleton", state: "OR", zip: "97000", projectAddress: "1 Example Way, Exampleton, OR, 97000" } as never,
  client: {}, snapshot,
} as unknown as Ctx);

// The same snapshots prescriptiveChecklist.test.ts proves render nine / one mark(s).
const complete = {
  snow: 20, wind: "C", lightFrame: "yes", deadLoad: 2.42, roofRafterSpacing: 24, framingType: "truss",
  attachmentSpacingIn: 48, attachmentEdgeSpacingIn: 24, moduleHeightAboveRoof: 12, attachmentToFraming: "yes",
  windSpeed: 110, gravityWindDesign: "yes", manufacturerInstallation: "yes", roofMaterial: "composition shingles",
  roofLayers: 2, moduleFiguresCompliant: "yes",
};
const fill = async (name: string, snapshot: Record<string, unknown>, d: Def = def) =>
  fillLoadedForm(d, bytes, ctx(snapshot), path.join(dir, `${name}.pdf`));

const unknown = await fill("unknown", {});
check("an unknown job's checklist is still 'filled' (the PDF exists)", unknown.status === "filled", unknown.status);
check("an unknown job's checklist reads 1 of 9 rows answered (only the assumed height row)",
  unknown.checklistRows?.answered === 1 && unknown.checklistRows?.total === 9, JSON.stringify(unknown.checklistRows));

const full = await fill("complete", complete);
check("a complete job's checklist reads 9 of 9", full.checklistRows?.answered === 9 && full.checklistRows?.total === 9, JSON.stringify(full.checklistRows));

const noRows = await fill("no", { snow: 80, wind: "D", lightFrame: "no", deadLoad: 6 });
check("a row that answers No counts as answered (4 simple No rows + the assumed height row)",
  noRows.checklistRows?.answered === 5, JSON.stringify(noRows.checklistRows));

const flat = await fill("not-a-checklist", complete, { ...def, recoverPrescriptiveCheckboxes: false } as Def);
check("a form that is not a recognized checklist carries no row count", flat.checklistRows === undefined, JSON.stringify(flat.checklistRows));

// ── The dashboard's verdict (lifted from frontend/dashboard.js) ──────────────────────────────
const dashboard = fs.readFileSync(process.env.DASHBOARD_JS_PATH || path.join(REPO, "frontend", "dashboard.js"), "utf8").replace(/\r\n/g, "\n");
const start = dashboard.search(/^function checklistUnderfill\(/m);
check("dashboard.js has checklistUnderfill", start >= 0);
if (start >= 0) {
  let i = dashboard.indexOf("{", dashboard.indexOf(")", start)); let depth = 0;
  for (; i < dashboard.length; i++) { const ch = dashboard[i]; if (ch === "{") depth++; else if (ch === "}") { depth--; if (depth === 0) { i++; break; } } }
  // eslint-disable-next-line no-new-func
  const underfill = new Function(`${dashboard.slice(start, i)}\nreturn checklistUnderfill;`)() as (f: unknown) => string;
  check("1 of 9 reads '1 of 9 rows answered'", underfill(unknown) === "1 of 9 rows answered", underfill(unknown));
  check("9 of 9 reads nothing (normal badge)", underfill(full) === "", underfill(full));
  check("a form with no count and no evidence note reads nothing", underfill({ status: "filled", message: "Review the PDF." }) === "");
  check("an older result with no count but 'Still needs evidence' is under-filled by its own words",
    underfill({ status: "filled", message: "BCD 5952: filled. Still needs evidence: roof material." }) !== "");
}
// The render uses it: under-filled -> amber (warning), and the badge is never statusBadge's green.
check("renderFilledForms counts an under-filled checklist as missing details (amber)",
  /const underfill = checklistUnderfill\(f\);\s*const missingDetails = [^;]*!!underfill;/.test(dashboard));
check("renderFilledForms shows the under-fill text in a warning badge",
  /ok && underfill \? `<span class="badge badge-warning">\$\{esc\(underfill\)\}<\/span>`/.test(dashboard));

if (failures) { console.error(`\nchecklistUnderfill: ${failures} FAILED`); process.exit(1); }
console.log("\nchecklistUnderfill: all checks passed");
process.exit(0);
