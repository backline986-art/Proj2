// #277 — A REQUIRED BOX THE REPLAY LEFT EMPTY ON PURPOSE IS NAMED, AND NEVER SITS UNDER "NO MISMATCH".
//
// Scratch replay 2026-11-23 (a freshly learned city permit recipe, final submit off): the learn's
// planner composed "Other parties to have access to the project (Name, Email, Phone)" from the
// filing client's contact and the step was recorded as a literal. On replay the literal was rightly
// not typed (it is the learn job's person, in a recipe shared across tenants), the box the portal
// marks required stayed empty, and the run said "Replayed 24 recorded step(s); stopped at review.
// Review screen checked against the project: 41 field(s) read, 3 project value(s) confirmed present,
// no mismatch." The hand-over line listed the learned answers it DID replay and nothing about the box
// it left empty. The adapter knew (agingNotes, driftWarnings, requiredStillEmpty); a person did not.
//
// Real Chromium, through the REAL runner (stageWithRecipe) and the REAL outcome
// (repository.derivePortalRunOutcome). Synthetic page, names and contact details.
//
//   W  WITHHELD AND REQUIRED
//      MUST-PASS    the fill message names the required box as left EMPTY by the replay, "enter by hand",
//                   and never says "no mismatch"; the hand-over notes ("not answered by the replay:")
//                   name it too; data.requiredLeftEmptyByReplay carries it; the recorded literal (the
//                   learn job's person) appears in no message, note or data field; the run is still
//                   staged (awaiting_human_submit) — a warning, never a new gate. Also handed over.
//      FIXTURE      the left-BLANK aging note is present (looksLikeProjectData fired on this step).
//      MUST-EXCLUDE a required box the recipe has NO step for (the review page's CAPTCHA, "Type the
//                   characters you see") is never named as left by the replay;
//                   a withheld literal on a box the page does NOT mark required is not named either
//                   (its aging note stays the record).
//   B  BOUND AND TYPED
//      MUST-EXCLUDE the same box bound to this job's value is typed, nothing is named, and the read-back
//                   keeps "no mismatch" — with the CAPTCHA box still empty beside it.
//
//   npx tsx portal-bot/src/adapters/replayWithheldRequired.dom.smoke.ts
import "../smokeArtifactDirs";
import http from "node:http";
import type { PortalRecipe, ProjectRecord, RecipeStep } from "../../../shared/src/types";
import { stageWithRecipe } from "../index";
import { derivePortalRunOutcome } from "../../../backend/src/repository";

delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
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
const OPTIONAL_LITERAL = "ZZ Optional Person";
const THIS_JOB_CONTACT = "ZZ Thisjob Contact, zz.thisjob@example.test, (503) 555-0177";

/** One application page: the project's own boxes, the required "Other parties" box, an optional
 *  contact box, and the CAPTCHA box a person types (no recipe step), above the portal's Submit. */
const PAGE = `<!doctype html><html><head><title>Residential Solar Permit Application - Fernhollow</title></head><body>
<h2>Residential Solar Permit Application</h2>
<form id="permit" action="/submit" method="post" style="width:900px">
  <h3>Project</h3>
  <label for="addr">* Property Address:</label> <input id="addr" name="addr" required aria-required="true" style="width:300px">
  <label for="own">* Owner Name:</label> <input id="own" name="own" required aria-required="true" style="width:300px">
  <label for="desc">* Description of Work:</label> <textarea id="desc" name="desc" rows="3" cols="60" required aria-required="true"></textarea>
  <h3>Access</h3>
  <label for="parties">* ${OTHER_PARTIES}</label> <input id="parties" name="parties" required aria-required="true" style="width:400px">
  <label for="alt">Alternate Contact Name</label> <input id="alt" name="alt" style="width:300px">
  <h3>Verification</h3>
  <img alt="security image" width="120" height="40" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">
  <label for="cap">* Type the characters you see in the image above</label> <input id="cap" name="cap" required aria-required="true" style="width:160px">
  <button type="submit" id="go">Submit Application</button>
</form></body></html>`;

const counts = { filing: 0 };
const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const send = (html: string, code = 200): void => { res.writeHead(code, { "content-type": "text/html; charset=utf-8" }); res.end(html); };
  if (req.method === "POST") { counts.filing++; req.resume(); send("<!doctype html><html><body><h1>Application submitted</h1></body></html>"); return; }
  if (url.pathname === "/apply") { send(PAGE); return; }
  send("<!doctype html><html><body>not found</body></html>", 404);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const entry = `http://127.0.0.1:${(server.address() as { port: number }).port}/apply`;

const PROJECT = {
  id: "p-277", projectAddress: "4127 Larkspur Ln, Fernhollow, ID 83600", city: "Fernhollow", state: "ID", zip: "83600",
  homeownerName: "Quillon Testcase", permitType: "building",
} as unknown as ProjectRecord;
const VALUES: Record<string, string> = {
  street: "4127 Larkspur Ln", homeownerName: "Quillon Testcase", workDescription: "Roof-mounted solar PV, 6.4 kW DC, 16 modules", otherPartiesContact: THIS_JOB_CONTACT,
};

/** `bound`: the Other-parties step is bound to this job's value (B); else the learn's literal (W). */
const stepsOf = (bound: boolean): RecipeStep[] => [
  { action: "fill", selector: { label: "* Property Address:" }, field: "street", note: "Property Address" },
  { action: "fill", selector: { label: "* Owner Name:" }, field: "homeownerName", note: "Owner Name" },
  { action: "fill", selector: { label: "* Description of Work:" }, field: "workDescription", note: "Description of Work:" },
  bound
    ? { action: "fill", selector: { label: `* ${OTHER_PARTIES}` }, field: "otherPartiesContact", note: OTHER_PARTIES }
    : { action: "fill", selector: { label: `* ${OTHER_PARTIES}` }, value: LEARN_LITERAL, note: OTHER_PARTIES },
  { action: "fill", selector: { label: "Alternate Contact Name" }, value: OPTIONAL_LITERAL, note: "Alternate Contact Name" },
  { action: "click", selector: { role: "button", name: "Submit Application", exact: true }, isFinalSubmit: true, note: "final submit: Submit Application (recorded, NOT clicked)" },
];
const recipeOf = (steps: RecipeStep[]): PortalRecipe => ({
  id: "replay-withheld-required-smoke", scopeType: "ahj", profileKey: "id|fernhollow|", state: "ID", ahj: "City of Fernhollow", utility: "",
  portalPlatform: "auto-learned", portalUrl: entry, status: "complete", version: 1,
  steps: [{ action: "goto", value: entry, note: "entry url" }, ...steps], createdBy: "smoke", createdAt: "", updatedAt: "", notes: "",
});

type FillData = { requiredLeftEmptyByReplay?: string[]; requiredStillEmpty?: string[]; agingNotes?: string[]; reviewHandoffNotes?: string[] };
async function staged(name: string, bound: boolean, handOver = false) {
  counts.filing = 0;
  const r = await stageWithRecipe(recipeOf(stepsOf(bound)), PROJECT, VALUES, {}, [], {
    headless: true, ...(handOver ? { onSubmitCaptured: () => {} } : {}),
  } as never);
  const outcome = derivePortalRunOutcome(r);
  const steps0 = Array.isArray(r.steps) ? (r.steps as Array<{ message?: unknown; data?: unknown }>) : [];
  const fill = steps0[2] ?? {};
  const fillMsg = String(fill.message ?? "");
  const data = (fill.data ?? {}) as FillData;
  const msg = [String(r.message ?? ""), ...steps0.map((s) => String(s?.message ?? ""))].filter(Boolean).join(" | ");
  const notes = steps0.flatMap((s) => ((s?.data as FillData | undefined)?.reviewHandoffNotes ?? []));
  const everything = JSON.stringify(r);
  console.log(`  [${name}] ok=${String(r.ok)} status=${outcome.status} filing=${counts.filing}\n         ${fillMsg.slice(0, 600)}\n         stillEmpty=${JSON.stringify(data.requiredStillEmpty ?? [])}`);
  return { r, outcome, fillMsg, msg, data, notes, everything };
}

console.log("\nW. a recorded literal the replay withheld, on a box the portal marks required");
for (const handOver of [false, true]) {
  const tag = handOver ? " (handed over)" : "";
  const o = await staged(`withheld${tag}`, false, handOver);
  check(`FIXTURE${tag} the replay refused the learn job's literal (left-BLANK aging note)`,
    (o.data.agingNotes ?? []).some((n) => /looks like the learn project's own data and is bound to nothing — left BLANK/.test(n) && n.includes("Other parties")),
    JSON.stringify(o.data.agingNotes));
  check(`MUST-PASS${tag} the fill message names the required box as left EMPTY by the replay, enter by hand`,
    /1 REQUIRED box\(es\) left EMPTY by the replay: "[^"]*Other parties to have access to the project[^"]*".*enter by hand before submitting/.test(o.fillMsg), o.fillMsg.slice(0, 600));
  check(`MUST-PASS${tag} the read-back found no disagreement (so the pass sentence is the one at stake)`,
    !/VERIFY BEFORE SUBMITTING/.test(o.fillMsg) && /Review screen checked against the project: .* confirmed present/.test(o.fillMsg), o.fillMsg.slice(0, 600));
  check(`MUST-PASS${tag} never "no mismatch" beside it (fill message and every step message)`,
    !/no mismatch/i.test(o.msg), o.msg.slice(0, 800));
  check(`MUST-PASS${tag} the hand-over notes name it ("not answered by the replay: the REQUIRED box …")`,
    o.notes.some((n) => /^not answered by the replay: .*the REQUIRED box "[^"]*Other parties to have access[^"]*".*left EMPTY.*enter it by hand/.test(n))
      && /not answered by the replay: .*Other parties to have access/.test(o.msg),
    JSON.stringify(o.notes));
  check(`MUST-PASS${tag} data.requiredLeftEmptyByReplay carries exactly that box`,
    (o.data.requiredLeftEmptyByReplay ?? []).length === 1 && /Other parties to have access/.test(String(o.data.requiredLeftEmptyByReplay?.[0])),
    JSON.stringify(o.data.requiredLeftEmptyByReplay));
  check(`MUST-PASS${tag} the learn job's person appears nowhere in the result (no message, note or data field)`,
    !o.everything.includes("Learnjob") && !o.everything.includes("555-0142") && !o.everything.includes("zz.learnjob"), "the recorded literal leaked into the result");
  check(`MUST-PASS${tag} still staged — a warning, never a new gate (awaiting_human_submit, stopped at review)`,
    o.outcome.status === "awaiting_human_submit" && /stopped at review/.test(o.fillMsg), `status=${o.outcome.status} pause=${String(o.outcome.pauseReason ?? "-")}`);
  check(`MUST-EXCLUDE${tag} the CAPTCHA box (no recorded step) is never named as left by the replay`,
    !(o.data.requiredLeftEmptyByReplay ?? []).some((n) => /characters you see/i.test(n)) && !o.notes.some((n) => /REQUIRED box "[^"]*characters you see/i.test(n)),
    JSON.stringify({ left: o.data.requiredLeftEmptyByReplay, notes: o.notes }));
  check(`MUST-EXCLUDE${tag} a withheld literal on a box the page does not mark required is not named (its aging note stays)`,
    !(o.data.requiredLeftEmptyByReplay ?? []).some((n) => /Alternate Contact/i.test(n)) && !o.notes.some((n) => /Alternate Contact/i.test(n))
      && (o.data.agingNotes ?? []).some((n) => /Alternate Contact Name/.test(n) && /left BLANK/.test(n)),
    JSON.stringify({ left: o.data.requiredLeftEmptyByReplay, notes: o.notes, aging: o.data.agingNotes }));
  check(`0 filing POSTs${tag}`, counts.filing === 0, `filing=${counts.filing}`);
}

console.log("\nB. the same box bound to this job's value");
{
  const o = await staged("bound", true);
  check("MUST-EXCLUDE the bound box is typed and nothing is named as left by the replay",
    (o.data.requiredLeftEmptyByReplay ?? []).length === 0 && !/left EMPTY by the replay/.test(o.msg) && !o.notes.some((n) => /REQUIRED box/.test(n)),
    JSON.stringify({ left: o.data.requiredLeftEmptyByReplay, notes: o.notes }));
  check("MUST-EXCLUDE the read-back keeps \"no mismatch\" — with the CAPTCHA box still required-empty beside it",
    /stopped at review\. Review screen checked against the project: .* confirmed present, no mismatch\./.test(o.fillMsg)
      && (o.data.requiredStillEmpty ?? []).some((n) => /characters you see/i.test(n)),
    `${o.fillMsg.slice(0, 400)} stillEmpty=${JSON.stringify(o.data.requiredStillEmpty)}`);
  check("0 filing POSTs", counts.filing === 0, `filing=${counts.filing}`);
}

server.close();
console.log(`\nreplayWithheldRequired: ${passes} passed, ${failures} failed (of ${passes + failures} checks)`);
if (failures) { console.error(`replayWithheldRequired: ${failures} check(s) FAILED`); process.exit(1); }
console.log("replayWithheldRequired: all checks passed (real Chromium, synthetic one-page application)");
process.exit(0);
