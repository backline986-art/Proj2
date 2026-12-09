// #568 — AN APPROVED AUTO-SUBMIT NEVER FILES WITH A REQUIRED BOX EMPTY, AND THE READ-BACK NEVER SAYS
// "NO MISMATCH" BESIDE ONE.
//
// PR #566 (#277) made a replay NAME a required box it left empty on purpose (a withheld learn literal),
// on the fill message and the hand-over only. The approved final-submit click never asked: with a
// named approval of the run and PORTAL_ALLOW_FINAL_SUBMIT=1, a run whose own sweep listed a required box
// still empty clicked Submit anyway. And a required box NO recorded step touched printed
// "… confirmed present, no mismatch." beside it.
//
// Real Chromium, through the REAL runner (stageWithRecipe). A local fixture on 127.0.0.1; every POST it
// receives is counted, so "0 filing POSTs" is what the SERVER saw. Synthetic names throughout.
//
//   MUST-PASS     filled:    every required box filled -> EXACTLY ONE filing POST, finalSubmitClicked
//                            (auto-submit proceeds exactly as today).
//   MUST-EXCLUDE  noStep:    a required box no recorded step touches is empty -> 0 POSTs, not clicked,
//                            the refusal names the box; the read-back says NOT complete and names it,
//                            never "no mismatch" (approved run AND an ordinary staging run).
//   MUST-EXCLUDE  withheld:  the recorded answer of a required box was withheld (the learn job's own
//                            literal) -> 0 POSTs, not clicked, the refusal names the box.
//   MUST-EXCLUDE  captcha:   a text CAPTCHA box ("type the characters you see"), which the challenge
//                            detector does not read as one, is empty -> 0 POSTs, not clicked, named as a
//                            box only a person types (it never becomes a click).
//   MUST-EXCLUDE  readback:  an ordinary staging run whose only empty box is the CAPTCHA keeps
//                            "no mismatch" (a person types it on every filing; not a gap in this one).
//
// Kill: drop the requiredEmptyRefusal line in recipeAdapter.finalSubmitRefusalsNow -> noStep, withheld
// and captcha file (1 POST); drop requiredEmptyTell/requiredEmptyForSummary -> noStep's read-back says
// "no mismatch" again.
//
//   npx tsx portal-bot/src/adapters/requiredEmptyAutoSubmit.dom.smoke.ts
import "../smokeArtifactDirs";
import http from "node:http";
import type { PortalRecipe, ProjectRecord, RecipeStep } from "../../../shared/src/types";
import { stageWithRecipe } from "../index";

process.env.AUTOLEARN_SAVE_SETTLE_MS = "1";
process.env.PORTAL_HEADLESS = "true";

let failures = 0;
let passes = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  if (ok) { passes++; console.log(`  ok   - ${label}`); }
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};

const OTHER_PARTIES = "Other parties to have access to the project (Name, Email, Phone)";
const LEARN_LITERAL = "ZZ Learnjob Person, zz.learnjob@example.test, (503) 555-0142";
const THIS_JOB_CONTACT = "ZZ Thisjob Contact, zz.thisjob@example.test, (503) 555-0177";

/** The application page: the project's boxes, the Other-parties box, and per mode one more required box
 *  (a parcel box no step fills; a text CAPTCHA), above the portal's Submit. `novalidate`: the browser's
 *  own required-check must not be what stops the POST (many portals validate in script, or not at all),
 *  so a click past an empty box reaches the server and is counted. */
const pageFor = (mode: string): string => `<!doctype html><html><head><title>Residential Solar Permit Application - Fernhollow</title></head><body>
<h2>Residential Solar Permit Application</h2>
<form id="permit" action="/m/${mode}/submit" method="post" novalidate style="width:900px">
  <label for="addr">* Property Address:</label> <input id="addr" name="addr" required aria-required="true" style="width:300px">
  <label for="own">* Owner Name:</label> <input id="own" name="own" required aria-required="true" style="width:300px">
  <label for="desc">* Description of Work:</label> <textarea id="desc" name="desc" rows="3" cols="60" required aria-required="true"></textarea>
  <label for="parties">* ${OTHER_PARTIES}</label> <input id="parties" name="parties" required aria-required="true" style="width:400px">
  ${mode === "noStep" ? `<label for="parcel">* Parcel Number:</label> <input id="parcel" name="parcel" required aria-required="true" style="width:200px">` : ""}
  ${mode === "captcha" ? `<img alt="security image" width="120" height="40" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">
  <label for="cap">* Type the characters you see in the image above</label> <input id="cap" name="cap" required aria-required="true" style="width:160px">` : ""}
  <button type="submit" id="go">Submit Application</button>
</form></body></html>`;

const posts: Array<{ mode: string; path: string }> = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const parts = url.pathname.split("/").filter(Boolean);
  const mode = parts[0] === "m" ? parts[1] || "" : "";
  const send = (html: string, code = 200): void => { res.writeHead(code, { "content-type": "text/html; charset=utf-8" }); res.end(html); };
  if (req.method === "POST") {
    posts.push({ mode, path: url.pathname });
    req.resume();
    send("<!doctype html><html><head><title>Application Received</title></head><body><h1>Application Received</h1><p>Thank you. Your application has been submitted.</p><p>Record Number: BLD-26-00999</p></body></html>");
    return;
  }
  if (parts[2] === "apply") { send(pageFor(mode)); return; }
  send("<!doctype html><html><body>not found</body></html>", 404);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const PROJECT = {
  id: "p-568", projectAddress: "4127 Larkspur Ln, Fernhollow, ID 83600", city: "Fernhollow", state: "ID", zip: "83600",
  homeownerName: "Quillon Testcase", permitType: "building",
} as unknown as ProjectRecord;
const VALUES: Record<string, string> = {
  street: "4127 Larkspur Ln", homeownerName: "Quillon Testcase", workDescription: "Roof-mounted solar PV, 6.4 kW DC, 16 modules", otherPartiesContact: THIS_JOB_CONTACT,
};

const recipeFor = (mode: string): PortalRecipe => {
  const entry = `${base}/m/${mode}/apply`;
  const steps: RecipeStep[] = [
    { action: "goto", value: entry, note: "entry url" },
    { action: "fill", selector: { label: "* Property Address:" }, field: "street", note: "Property Address" },
    { action: "fill", selector: { label: "* Owner Name:" }, field: "homeownerName", note: "Owner Name" },
    { action: "fill", selector: { label: "* Description of Work:" }, field: "workDescription", note: "Description of Work:" },
    mode === "withheld"
      ? { action: "fill", selector: { label: `* ${OTHER_PARTIES}` }, value: LEARN_LITERAL, note: OTHER_PARTIES }
      : { action: "fill", selector: { label: `* ${OTHER_PARTIES}` }, field: "otherPartiesContact", note: OTHER_PARTIES },
    { action: "stopForReview", note: "review" },
    { action: "click", selector: { css: "#go" }, isFinalSubmit: true, note: "final submit: Submit Application" },
  ] as RecipeStep[];
  return {
    id: `required-empty-auto-submit-${mode}`, scopeType: "ahj", profileKey: "id|fernhollow|", state: "ID", ahj: "City of Fernhollow", utility: "",
    portalPlatform: "fixture", portalUrl: entry, status: "complete", version: 1, steps, createdBy: "smoke", createdAt: "", updatedAt: "", notes: "",
  } as PortalRecipe;
};

let seq = 0;
async function run(mode: string, approved: boolean) {
  const prev = process.env.PORTAL_ALLOW_FINAL_SUBMIT;
  if (approved) process.env.PORTAL_ALLOW_FINAL_SUBMIT = "1"; else delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
  const before = posts.length;
  try {
    const runId = `run-568-${mode}-${++seq}`;
    const r = await stageWithRecipe(recipeFor(mode), PROJECT, VALUES, {}, [], approved
      ? { autoSubmit: true, runApproval: { approver: "A. Operator", runId }, runId, headless: true }
      : { headless: true } as never) as unknown as Record<string, unknown>;
    await new Promise((res) => setTimeout(res, 300));
    const steps = Array.isArray(r.steps) ? (r.steps as Array<{ message?: unknown; data?: unknown }>) : [];
    const msg = [String(r.message ?? ""), ...steps.map((s) => String(s?.message ?? ""))].filter(Boolean).join(" | ");
    const data = steps.map((s) => (s?.data ?? {}) as { driftWarnings?: string[]; requiredStillEmpty?: string[] });
    const warnings = data.flatMap((d) => d.driftWarnings ?? []).join(" | ");
    const stillEmpty = data.flatMap((d) => d.requiredStillEmpty ?? []);
    const filing = posts.slice(before).filter((p) => p.mode === mode).length;
    const brief = `filing=${filing} clicked=${String(r.finalSubmitClicked)} ok=${String(r.ok)} pause=${String(r.pauseReason)} stillEmpty=${JSON.stringify(stillEmpty)}\n         warnings=${warnings.slice(0, 500)}\n         msg=${msg.slice(0, 700)}`;
    console.log(`  [${mode}${approved ? " approved" : " staging"}] ${brief}`);
    return { r, msg, warnings, stillEmpty, filing, brief };
  } finally {
    if (prev === undefined) delete process.env.PORTAL_ALLOW_FINAL_SUBMIT; else process.env.PORTAL_ALLOW_FINAL_SUBMIT = prev;
  }
}

console.log("\n1. MUST-PASS: every required box filled -> the approved run files, once");
{
  const o = await run("filled", true);
  check("filled: EXACTLY ONE filing POST", o.filing === 1, o.brief);
  check("filled: finalSubmitClicked true", o.r.finalSubmitClicked === true, o.brief);
  check("filled: no required-empty refusal", !/required box\(es\) still empty|only a person types/.test(o.warnings), o.brief);
}

console.log("\n2. MUST-EXCLUDE: a required box NO recorded step touches is empty");
{
  const o = await run("noStep", true);
  check("noStep approved: 0 filing POSTs", o.filing === 0, o.brief);
  check("noStep approved: not clicked", o.r.finalSubmitClicked !== true, o.brief);
  check("noStep approved: the refusal names the empty box", /final submit NOT clicked — .*required box\(es\) still empty: .*Parcel Number/.test(o.warnings), o.brief);
  check("noStep approved: never \"no mismatch\" beside it", !/no mismatch/i.test(o.msg), o.brief);
  const s = await run("noStep", false);
  check("noStep staging: 0 filing POSTs", s.filing === 0, s.brief);
  check("noStep staging: the read-back says NOT complete and names the box",
    /Review screen checked against the project: .* — NOT complete: .*REQUIRED box\(es\) still EMPTY on the portal: "[^"]*Parcel Number/.test(s.msg), s.brief);
  check("noStep staging: never \"no mismatch\" beside it", !/no mismatch/i.test(s.msg), s.brief);
  check("noStep staging (#277 must-exclude): the still-blank-after-two-passes warning still names an ordinary box",
    /still blank on this page after two passes \([^)]*Parcel Number/.test(s.warnings), s.brief);
}

console.log("\n3. MUST-EXCLUDE: a required box whose recorded answer was withheld");
{
  const o = await run("withheld", true);
  check("withheld approved: 0 filing POSTs", o.filing === 0, o.brief);
  check("withheld approved: not clicked", o.r.finalSubmitClicked !== true, o.brief);
  check("withheld approved: the refusal names the box", /final submit NOT clicked — .*required box\(es\) still empty: .*Other parties to have access/.test(o.warnings), o.brief);
  check("withheld approved: the learn job's literal appears nowhere", !JSON.stringify(o.r).includes("Learnjob") && !JSON.stringify(o.r).includes("555-0142"), "the recorded literal leaked");
}

console.log("\n4. MUST-EXCLUDE: an empty text CAPTCHA box never becomes a click");
{
  const o = await run("captcha", true);
  check("captcha approved: 0 filing POSTs", o.filing === 0, o.brief);
  check("captcha approved: not clicked", o.r.finalSubmitClicked !== true, o.brief);
  check("captcha approved: named as a box only a person types", /only a person types is empty \(.*characters you see/.test(o.warnings), o.brief);
  const s = await run("captcha", false);
  check("captcha staging (readback): only the CAPTCHA is empty -> \"no mismatch\" kept, nothing named as still empty",
    /confirmed present, no mismatch\./.test(s.msg) && !/still EMPTY on the portal/.test(s.msg) && s.stillEmpty.some((n) => /characters you see/i.test(n)), s.brief);
  // #277 — the CAPTCHA is not a re-assert that failed: no "still blank after two passes" drift warning
  // names it (that warning kept every replay of such a portal from scoring clean), while it stays in
  // requiredStillEmpty (asserted just above) and the approved click above still refused on it.
  check("captcha staging (#277): no still-blank-after-two-passes drift warning names the CAPTCHA box",
    !/still blank on this page after two passes/.test(s.warnings) && !/characters you see/i.test(s.warnings), s.brief);
  check("captcha approved (#277): the refusal is unchanged while the drift line is gone",
    /only a person types is empty/.test(o.warnings) && !/still blank on this page after two passes/.test(o.warnings), o.brief);
}

server.close();
console.log(`\nrequiredEmptyAutoSubmit: ${passes} passed, ${failures} failed (of ${passes + failures} checks)`);
if (failures) { console.error(`requiredEmptyAutoSubmit: ${failures} check(s) FAILED`); process.exit(1); }
console.log("requiredEmptyAutoSubmit: all checks passed (real Chromium, synthetic one-page application)");
process.exit(0);
