// THE INFORMATION-PAGE PASS'S ONE PREDICATE, PURE (#344, option B: shared/src/infoPagePass.ts).
//
// A synthetic DevHub-like "Permitting Information" material (no tenant, no live page) is digested
// and judged. Pinned here, in Node, with no browser:
//   DIGEST  — the same material gives the same six hashes; one change per component moves that
//             component and the identity; a golden identity forces an INFO_PAGE_IDENTITY_VERSION bump.
//   SHAPE   — the DevHub shape refuses nothing; every review-page shape refuses (a field, a summary,
//             a submit-worded control, GET, another origin, a target, a file input, a frame, extra
//             body names, a filing / payment action, a draft notice, an unnamed or image submitter).
//   RUN     — only goto / entry clicks / admitted advances, every flag false, the exact prefix.
//   BACKSTOP— locked, a window, an approved slot, a stopping abort, an own write, a 4th admission,
//             a page the backstop would not hold.
//   INVALID — before the click: a signature, control, request or step-sequence change at the pass's
//             host + path is an incident on that pass (infoPageDriftedEntries); another path is not.
//   AFTER   — after the click: only POSITIVE evidence of an unfiled application form passes
//             (infoPageAfterClickRefusals, round 2): every s1/s2 receipt beside a search or feedback
//             box, a new number-shaped token, a frame, a filing-worded control, one field, a receipt,
//             a confirmation number, a filed status, the review page, an error, an unreadable or
//             unjudged page, and a missing baseline each refuse; a footer number on both pages is
//             not new.
//   REQUEST — Chromium-shaped multipart and urlencoded bodies parse; every substitution refuses.
//   GREP    — the predicate is called only from shared/src/infoPagePass.ts and filingBackstop.ts;
//             THE SINGLE WRITER: the pass table is named only by its migration and infoPages.ts,
//             created by one INSERT inside verifyInfoPageCandidate, never updated, deleted by one
//             DELETE inside removeInfoPagePass; the bot gets passes only as its frozen input.
//
//   npx tsx portal-bot/src/infoPagePass.test.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  INFO_PAGE_IDENTITY_VERSION, INFO_PAGE_NO_MATCH, INFO_PAGE_NO_PROGRESS, INFO_PAGE_PASS_CLOCK_SKEW_MS, INFO_PAGE_PASS_EXPIRED, INFO_PAGE_PASS_MAX_AGE_DAYS, INFO_PAGE_PASS_MAX_PROJECTS, digestInfoPageIdentity, infoPageAfterClickSentWording, infoPageJobValueKeys, infoPageJobValues, infoPagePassExpiryRefusals, infoPageProofNorm, infoPageLabeledCodes, infoPageProofOfProgressRefusals, infoPageProofStepRefusals, infoPageAfterClickRefusals, infoPageAfterClickIsNextInformationPage, infoPageBackstopRefusals, infoPageDriftedEntries, infoPageEvidence, infoPageMatchRefusals,
  infoPageNumberTokens, infoPageAfterClickAckWording, infoPageObservedRequest, infoPagePassRefusals, infoPagePrefixOf, infoPageProjectValueRefusals, infoPageRequestRefusals, infoPageRunStateRefusals,
  infoPageShapeRefusals, infoPageVerifyWarnings, isDigitRunValue, isMatchClassRefusal, isSecretLikeFieldName, mayPassInfoPage, opensInfoPageCandidateWatch, parseFormBodyFields, verifiedInfoPageFromCandidate,
  INFO_PAGE_PRIOR_PROGRESS_REFUSAL, infoPageAckIsConditionOrNegation, infoPageAfterAutoPassAckEvidence,
  type InfoPageBackstopState, type InfoPageIdentityMaterial, type InfoPagePassContext, type InfoPageProofStep, type InfoPageRunState, type InfoPageRunStep,
} from "../../shared/src/infoPagePass";
import { classifySubmissionText, isInterstitialForwardLabel, portalSafetyFactory } from "../../shared/src/portalSafety";
import type { VerifiedInfoPage } from "../../shared/src/types";

let failures = 0;
let total = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  total++;
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};

const ORIGIN = "https://permits.example.test";
const ACTION = `${ORIGIN}/permits/sfjsp`;
const PROSE = "This is a permit request only. A Permit Tech will review your submission for minimum submittal standards, and if met, a permit will be created. Once your permit has been deemed complete for intake, you will be provided with instructions via email for how to pay your intake fees. Please do not submit additional requests for the same scope of work.";
const devhub = (): InfoPageIdentityMaterial => ({
  version: INFO_PAGE_IDENTITY_VERSION,
  page: { origin: ORIGIN, path: "/permits/sfjsp", query: [] },
  title: "Development Hub Fixture",
  structure: {
    headings: [["1", "Development Hub Fixture"], ["2", "Online License & Permit Services"]],
    forms: [{ id: "smartguide_ApplyForAPermit", name: "", method: "post", enctype: "multipart/form-data", action: ACTION, target: "", elements: [["button", "button", "", null], ["button", "submit", "t_p1685049573549", null], ["button", "submit", "t_n1685049573549", null]] }],
    fillable: [],
    clickables: [["button", "button", "", -1, ""], ["a", "", "", 0, `${ORIGIN}/permits/sfjsp?interviewID`], ["button", "submit", "t_p1685049573549", 0, ""], ["button", "submit", "t_n1685049573549", 0, ""]],
    frames: [],
  },
  facts: { fileInputsInForm: 0, customFormElements: 0, summaryOutsideChrome: 0, summaryInForm: 0, controlLabels: ["Placeholder Solar Co", "Toggle navigation", "Previous", "Next"], hiddenNames: [], masked: 0, baseTarget: "" },
  text: `Placeholder Solar Co Development Hub Fixture Permitting Information ${PROSE} Previous Next`,
  control: { tag: "button", type: "submit", name: "t_n1685049573549", value: "", label: "Next", formIndex: 0, submitterIndex: 1, method: "post", action: ACTION, enctype: "multipart/form-data", target: "" },
  request: { method: "POST", url: ACTION, media: "multipart/form-data", body: [["t_n1685049573549", ""]] },
});
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

// ---------------------------------------------------------------------------------------------
console.log("\nDIGEST");
{
  const a = digestInfoPageIdentity(devhub());
  const b = digestInfoPageIdentity(devhub());
  check("the same material gives the same six component hashes and the same identity",
    JSON.stringify(a.components) === JSON.stringify(b.components) && a.identitySha256 === b.identitySha256);
  const variants: Array<[string, keyof typeof a.components, (m: InfoPageIdentityMaterial) => void]> = [
    ["a field added", "structureSha", (m) => { m.structure.fillable.push(["input", "text", "addr", 0]); }],
    ["the form's action changed", "structureSha", (m) => { m.structure.forms[0].action = `${ORIGIN}/permits/sfjsp2`; }],
    ["the enctype changed", "structureSha", (m) => { m.structure.forms[0].enctype = "application/x-www-form-urlencoded"; }],
    ["the submitter renamed", "controlSha", (m) => { m.control.name = "t_n9"; }],
    ["the submitter's value changed", "controlSha", (m) => { m.control.value = "go"; }],
    ["one character of text", "textSha", (m) => { m.text = m.text.replace("only.", "only!"); }],
    ["a hidden input added", "structureSha", (m) => { m.structure.forms[0].elements.push(["input", "hidden", "__csrf", "abc"]); }],
    ["a hidden value changed", "structureSha", (m) => { m.structure.forms[0].elements.push(["input", "hidden", "__csrf", "abd"]); }],
    ["the title", "titleSha", (m) => { m.title = "Development Hub Fixture 2"; }],
    ["a query value", "pageSha", (m) => { m.page.query = [["x", "1"]]; }],
    ["the host / port", "pageSha", (m) => { m.page.origin = "https://permits.example.test:8443"; }],
    ["an iframe added", "structureSha", (m) => { m.structure.frames.push(["iframe", `${ORIGIN}/wizard`, 600, 400, true]); }],
    ["a heading changed", "structureSha", (m) => { m.structure.headings[0][1] = "Review and Submit"; }],
    ["a <dl> added", "structureSha", (m) => { m.facts.summaryOutsideChrome = 1; }],
    ["the request body changed", "requestSha", (m) => { m.request.body = [["t_n1685049573549", ""], ["addr", "1 Test St"]]; }],
  ];
  const withHidden = digestInfoPageIdentity((() => { const m = devhub(); m.structure.forms[0].elements.push(["input", "hidden", "__csrf", "abc"]); return m; })());
  for (const [what, comp, mutate] of variants) {
    const m = devhub();
    mutate(m);
    const d = digestInfoPageIdentity(m);
    const base = what === "a hidden value changed" ? withHidden : a;
    check(`${what}: moves ${comp} and the identity`, d.components[comp] !== base.components[comp] && d.identitySha256 !== base.identitySha256,
      `${comp} ${d.components[comp].slice(0, 8)} vs ${base.components[comp].slice(0, 8)}`);
  }
  check("raw hidden values are never kept in the digest", !JSON.stringify(withHidden).includes("\"abc\""));
  check("raw text is never kept in the digest", !JSON.stringify(a).includes("Permit Tech"));
  // GOLDEN: any change to the material's shape or the digest's canonical form moves this value. If
  // this check fails, bump INFO_PAGE_IDENTITY_VERSION (every verified page is then void) and pin the
  // new value — never just re-pin it.
  const GOLDEN = "fbcfc5534ef8cd9cfe93fd2915529ac49ca02ef49e3a781bc8fcce72312fdc1b";
  check(`golden identitySha256 for the fixed material (version ${INFO_PAGE_IDENTITY_VERSION})`, a.identitySha256 === GOLDEN, `got ${a.identitySha256}`);
}

// ---------------------------------------------------------------------------------------------
console.log("\nSHAPE");
{
  const d = digestInfoPageIdentity(devhub());
  check("the DevHub-like page refuses nothing", infoPageShapeRefusals(d.shape).length === 0, JSON.stringify(infoPageShapeRefusals(d.shape)));
  const warns = infoPageVerifyWarnings(d.shape, devhub().text);
  check("'how to pay your intake fees' is a WARNING, never a refusal",
    warns.some((w) => /payment or fees/.test(w)) && !infoPageShapeRefusals(d.shape).some((r) => /pay/i.test(r)), JSON.stringify(warns));
  const refuse: Array<[string, (m: InfoPageIdentityMaterial) => void, RegExp]> = [
    ["GET method", (m) => { m.request.method = "GET"; m.control.method = "get"; }, /not POST/],
    ["a cross-origin action", (m) => { m.request.url = "https://other.example.test/permits/sfjsp"; }, /another origin/],
    ["target=_blank", (m) => { m.control.target = "_blank"; }, /another window/],
    ["<base target=_blank>", (m) => { m.facts.baseTarget = "_blank"; }, /<base>/],
    ["a file input", (m) => { m.facts.fileInputsInForm = 1; }, /file input/],
    ["one fillable control anywhere (visible or not)", (m) => { m.structure.fillable.push(["input", "text", "q", -1]); }, /fillable/],
    ["a body name beyond hidden + submitter", (m) => { m.request.body.push(["addr", "1 Test St"]); }, /beyond the hidden/],
    ["an unnamed submitter", (m) => { m.control.name = ""; }, /no name/],
    ["an input[type=image] submitter", (m) => { m.control.tag = "input"; m.control.type = "image"; }, /not a submit button/],
    ["the label 'Submit'", (m) => { m.control.label = "Submit"; }, /plain forward|submit-/],
    ["the label 'Pay and Continue'", (m) => { m.control.label = "Pay and Continue"; }, /plain forward|pay-worded/],
    ["the label 'Continue Application'", (m) => { m.control.label = "Continue Application"; }, /plain forward|submit-/],
    ["the label 'Previous'", (m) => { m.control.label = "Previous"; }, /plain forward/],
    ["the label 'Save and Continue'", (m) => { m.control.label = "Save and Continue"; }, /saves as it goes/],
    ["action /submitApplication", (m) => { m.request.url = `${ORIGIN}/permits/submitApplication`; }, /filing or a payment/],
    ["action /payment", (m) => { m.request.url = `${ORIGIN}/permits/payment`; }, /filing or a payment/],
    ["a visible 'Submit Request' button", (m) => { m.facts.controlLabels.push("Submit Request"); }, /Submit Request/],
    ["a <dl> summary inside the form", (m) => { m.facts.summaryInForm = 2; }, /summary/],
    ["a <dl> / <th> summary outside the chrome", (m) => { m.facts.summaryOutsideChrome = 1; }, /summary/],
    ["a rendered iframe", (m) => { m.structure.frames.push(["iframe", "https://x.example.test/w", 600, 400, false]); }, /frame/],
    ["a hidden same-origin iframe", (m) => { m.structure.frames.push(["iframe", `${ORIGIN}/w`, 0, 0, true]); }, /frame/],
    ["a text/plain form", (m) => { m.request.media = "text/plain"; }, /only multipart/],
    ["a draft-in-progress notice", (m) => { m.text += " You have an application in progress. Draft 2026-0141."; }, /draft/],
    ["an application number on the page", (m) => { m.text += " Application number: BLD-2026-0141."; }, /draft|number/],
    ["two maskable toggles", (m) => { m.facts.masked = 2; }, /tenant mask/],
    ["an amount due now (pns: 'A $350 fee is due now')", (m) => { m.text += " A $350 fee is due now. Click Continue to proceed."; }, /amount due or charged now/],
    ["a charge now (pay2: 'will be charged to the card on file now')", (m) => { m.text += " The $350 application fee will be charged to the card on file now."; }, /amount due or charged now/],
  ];
  for (const [what, mutate, re] of refuse) {
    const m = devhub();
    mutate(m);
    const r = infoPageShapeRefusals(digestInfoPageIdentity(m).shape);
    check(`refused: ${what}`, r.some((x) => re.test(x)), JSON.stringify(r));
  }
  // Helm's review of #349 — A HIDDEN VALUE A PLAIN HASH DOES NOT PROTECT is never bound: the request
  // body's per-value sha256 sits in the shared table, and `acctNo=4821` is read back in moments.
  // Refused (fail closed); names only are kept, never the value. A CSRF token, a view state, a step
  // name or a one-digit flag is neither.
  const hiddenIn = (name: string, value: string, inForm = true) => (m: InfoPageIdentityMaterial): void => {
    if (inForm) {
      m.structure.forms[0].elements.push(["input", "hidden", name, value]);
      m.facts.hiddenNames.push(name);
      m.request.body.push([name, value]);
    } else {
      m.structure.forms.push({ id: "lookup", name: "", method: "post", enctype: "application/x-www-form-urlencoded", action: `${ORIGIN}/lookup`, target: "", elements: [["input", "hidden", name, value]] });
    }
  };
  const HIDDEN_SECRET = /hidden input\(s\) whose value looks like an account, meter or other number or a secret/;
  for (const [what, mutate] of [
    ["a hidden account number (acctNo=4821)", hiddenIn("acctNo", "4821")],
    ["a hidden digit run under an innocuous name (ref=7734-009-155)", hiddenIn("ref", "7734-009-155")],
    ["a hidden 5-digit value with a two-letter prefix (code=AC 48213)", hiddenIn("code", "AC 48213")],
    ["a hidden meter number under an ASP.NET name, value not numeric (ctl00$Main$hdnMeterNumber=abc)", hiddenIn("ctl00$Main$hdnMeterNumber", "abc")],
    ["a hidden ESIID (ESIID=x)", hiddenIn("ESIID", "x")],
    ["a hidden SA id (sa_id=x)", hiddenIn("sa_id", "x")],
    ["a hidden password (pwd=hunter2)", hiddenIn("pwd", "hunter2")],
    ["a hidden digit run in ANOTHER form on the page (acct=4821, a lookup form)", hiddenIn("acct", "4821", false)],
  ] as Array<[string, (m: InfoPageIdentityMaterial) => void]>) {
    const m = devhub();
    mutate(m);
    const d = digestInfoPageIdentity(m);
    const r = infoPageShapeRefusals(d.shape);
    check(`refused (Helm #349): ${what} — the name is named, the value never kept`, r.some((x) => HIDDEN_SECRET.test(x)) && !JSON.stringify(d.shape).includes("4821") && !JSON.stringify(d.shape).includes("hunter2"), JSON.stringify({ r, hs: d.shape.hiddenSecretLike }));
  }
  for (const [what, mutate] of [
    ["a CSRF token (__csrf=abc123)", hiddenIn("__csrf", "abc123")],
    ["a view state (__VIEWSTATE=a long base64 token)", hiddenIn("__VIEWSTATE", "/wEPDwUKMTI3NjQ5MjU4Mg9kFgJmD2QWAgIDD2QWAgIBDxYCHgRUZXh0BQ5QZXJtaXQgUmVxdWVzdGRk")],
    ["a step name (interviewID=ApplyForAPermit)", hiddenIn("interviewID", "ApplyForAPermit")],
    ["a one-digit flag (step=2)", hiddenIn("step", "2")],
  ] as Array<[string, (m: InfoPageIdentityMaterial) => void]>) {
    const m = devhub();
    mutate(m);
    const r = infoPageShapeRefusals(digestInfoPageIdentity(m).shape);
    check(`not refused (Helm #349 positive control): ${what}`, !r.some((x) => HIDDEN_SECRET.test(x)) && r.length === 0, JSON.stringify(r));
  }
  {
    const d = digestInfoPageIdentity(devhub());
    const old = { ...d.shape } as Partial<typeof d.shape>;
    delete old.hiddenSecretLike;
    const r = infoPageShapeRefusals(old as typeof d.shape);
    check("refused (Helm #349): a digest read before the hidden-value check (no hiddenSecretLike) — unknown never reassures",
      r.some((x) => /hidden inputs were not checked/.test(x)), JSON.stringify(r));
  }
  check("isSecretLikeFieldName reads names word by word; isDigitRunValue wants 4+ digits, at most 2 letters, at most 40 characters",
    ["acctNo", "AccountNumber", "meter_number", "ctl00$txtMeterNo", "ESIID", "EsiId", "said", "SA_ID", "ssn", "txtPinCode", "dob"].every(isSecretLikeFieldName)
    && !["__csrf", "__VIEWSTATE", "interviewID", "step", "spinner", "accordion", "t_n1685049573549", "kind"].some(isSecretLikeFieldName)
    && ["4821", "7734-009-155", "(503) 000-0000", "AC 48213", "1685049573549"].every(isDigitRunValue)
    && !["", "2", "123", "abc123", "ApplyForAPermit", "/wEPDwUKMTI3NjQ5MjU4Mg9kFgJmD2QWAgIDD2QWAgIBDxYCHgRUZXh0BQ5QZXJtaXQgUmVxdWVzdGRk"].some(isDigitRunValue));
  check("the project's own street on the page refuses", infoPageProjectValueRefusals(`${PROSE} Site: 1 Test St, Springfield`, ["1 Test St", "Jordan Testcase"]).length === 1);
  check("the project's system size on the page refuses", infoPageProjectValueRefusals("System size 7.6 kW DC", ["7.6 kW"]).length === 1);
  check("DevHub's own text names none of a synthetic project's values (phone 503-000-0000, TTY 711)",
    infoPageProjectValueRefusals(`${PROSE} 503-000-0000 711`, ["1 Test St", "Jordan Testcase", "7 kW", "R1234567"]).length === 0);
  check("isInterstitialForwardLabel (moved into the shared factory) answers the golden list unchanged",
    ["Next", "Continue", "Proceed", "Begin", "Start", "Get Started", "Next »", "Save and Continue", "Continue >"].every(isInterstitialForwardLabel)
    && !["Previous", "Back", "Cancel", "Continue Later", "Save and Exit", "Submit", "Continue Application", "Pay Fees", "Next Record", "Continue Draft"].some(isInterstitialForwardLabel));
  const f = portalSafetyFactory() as unknown as Record<string, unknown>;
  check("the factory exports infoPageIdentityInPage, isInterstitialForwardLabel and INFO_PAGE_IDENTITY_VERSION",
    typeof f.infoPageIdentityInPage === "function" && typeof f.isInterstitialForwardLabel === "function" && f.INFO_PAGE_IDENTITY_VERSION === INFO_PAGE_IDENTITY_VERSION);
}

// ---------------------------------------------------------------------------------------------
console.log("\nRUN STATE, BACKSTOP STATE, MATCH");
const PREFIX_STEPS: InfoPageRunStep[] = [
  { action: "goto", note: "entry url", value: `${ORIGIN}/permits/sfjsp?interviewID=Home` },
  { action: "click", note: "application entry: Apply For A Permit" },
  { action: "click", note: "permit type: Solar Permit Request" },
];
const cleanRun = (): InfoPageRunState => ({
  priorSteps: clone(PREFIX_STEPS), formPageSeen: false, continuedDraft: false, draftResume: false, signatureCheck: false,
  signatureStep: false, signatureDone: false, writes: 0, gapFills: 0, priorProgress: false, projectValues: ["1 Test St", "Jordan Testcase"],
});
const liveBackstop = (): InfoPageBackstopState => ({
  installed: true, disposed: false, locked: false, windowsOpen: false, approvedSlotOpen: false, approvedEverOpened: false,
  stoppingAbort: false, everWrote: false, admissions: 0, admittedEntryIds: [], wideTerminal: true,
});
const entryFor = (m: InfoPageIdentityMaterial, prefix = PREFIX_STEPS, id = "pass-1"): VerifiedInfoPage => {
  const d = digestInfoPageIdentity(m);
  return { id, verifiedAt: "2026-10-15T00:00:00.000Z", ...verifiedInfoPageFromCandidate({ identityVersion: d.version, identitySha256: d.identitySha256, digest: d, prefix: infoPagePrefixOf(prefix) }) };
};
const ctxWith = (o: Partial<{ run: InfoPageRunState; backstop: InfoPageBackstopState; material: InfoPageIdentityMaterial; entries: VerifiedInfoPage[] }> = {}): InfoPagePassContext => {
  const m = o.material ?? devhub();
  return {
    backstop: o.backstop ?? liveBackstop(),
    run: o.run ?? cleanRun(),
    identity: { ok: true, digest: digestInfoPageIdentity(m), projectValueHits: [] },
    entries: o.entries ?? [entryFor(devhub())],
  };
};
{
  const ok = ctxWith();
  check("PASSES only on the exact prefix [goto, application entry, permit type] with every flag false or 0",
    mayPassInfoPage(ok) && infoPagePassRefusals(ok).length === 0, JSON.stringify(infoPagePassRefusals(ok)));
  check("mayPassInfoPage === (refusals.length === 0)", mayPassInfoPage(ok) === (infoPagePassRefusals(ok).length === 0));
  const steps: Array<[string, { action: string; note?: string; value?: string; admitted?: boolean }]> = [
    ["fill", { action: "fill", note: "Site Address" }], ["check", { action: "check", note: "I agree" }], ["uncheck", { action: "uncheck", note: "x" }],
    ["select", { action: "select", note: "Type" }], ["upload", { action: "upload", note: "site plan" }], ["press", { action: "press", note: "Enter" }],
    ["stopForReview", { action: "stopForReview", note: "review" }], ["a terms check", { action: "check", note: "accept entry terms" }],
    ["'advance: Yes' (tw)", { action: "click", note: "advance: Yes" }], ["'record type:' (k1)", { action: "click", note: "record type: Residential - Structural" }],
    ["'choice tile:'", { action: "click", note: "choice tile: New" }], ["'navigate to application:'", { action: "click", note: "navigate to application: X" }],
    ["'create application:'", { action: "click", note: "create application: X" }], ["'work location:'", { action: "click", note: "work location: X" }],
    ["'e-signature:'", { action: "click", note: "e-signature: X" }], ["'accela:'", { action: "click", note: "accela: re-enter" }],
    ["an unadmitted 'advance: Next' (lrp / lrn)", { action: "click", note: "advance: Next" }],
  ];
  for (const [what, step] of steps) {
    const run = cleanRun();
    run.priorSteps.push(step);
    const entries = [entryFor(devhub(), [...PREFIX_STEPS, step])];
    const r = infoPagePassRefusals(ctxWith({ run, entries }));
    check(`refused even with an exact entry for that prefix: a recorded ${what}`, r.some((x) => /is not an entry click/.test(x)), JSON.stringify(r));
  }
  const flags: Array<[keyof InfoPageRunState, unknown]> = [["formPageSeen", true], ["continuedDraft", true], ["draftResume", true], ["signatureCheck", true],
    ["signatureStep", true], ["signatureDone", true], ["writes", 1], ["gapFills", 1], ["priorProgress", true]];
  for (const [k, v] of flags) {
    const run = cleanRun() as unknown as Record<string, unknown>;
    run[k] = v;
    check(`refused: run ${String(k)}=${String(v)}`, !mayPassInfoPage(ctxWith({ run: run as unknown as InfoPageRunState })));
  }
  for (const k of Object.keys(cleanRun()) as Array<keyof InfoPageRunState>) {
    const run = cleanRun() as unknown as Record<string, unknown>;
    delete run[k];
    check(`refused: run state missing ${String(k)}`, !mayPassInfoPage(ctxWith({ run: run as unknown as InfoPageRunState })));
  }
  const bsCases: Array<[string, Partial<InfoPageBackstopState>]> = [
    ["everWrote", { everWrote: true }], ["locked (4a)", { locked: true }], ["approvedEverOpened", { approvedEverOpened: true }],
    ["an approved slot open", { approvedSlotOpen: true }], ["a prior stopping abort", { stoppingAbort: true }], ["an open window", { windowsOpen: true }],
    ["a fourth admission", { admissions: 3 }], ["disposed", { disposed: true }], ["not installed", { installed: false }],
    ["the page is not wide-terminal (the click would not be held)", { wideTerminal: false }], ["the wide reading unknown", { wideTerminal: null }],
  ];
  for (const [what, patch] of bsCases) {
    check(`refused: backstop ${what}`, !mayPassInfoPage(ctxWith({ backstop: { ...liveBackstop(), ...patch } })), JSON.stringify(infoPageBackstopRefusals({ ...liveBackstop(), ...patch })));
  }
  check("refused: the same entry admitted twice on a run", !mayPassInfoPage(ctxWith({ backstop: { ...liveBackstop(), admissions: 1, admittedEntryIds: ["pass-1"] } })));
  check("refused: no backstop at all", !mayPassInfoPage({ ...ctxWith(), backstop: null }));
  check("refused: no entries — and the refusal is match-class (a candidate may be recorded)",
    (() => { const r = infoPagePassRefusals(ctxWith({ entries: [] })); return r.length === 1 && isMatchClassRefusal(r[0]); })(), JSON.stringify(infoPagePassRefusals(ctxWith({ entries: [] }))));
  // #366: the project's HISTORY on this portal stops the pass, never the card. Read off the real
  // refusal builder, so a new run-state refusal can never slip into the candidate class unnoticed.
  {
    const watchFor = (o: Parameters<typeof ctxWith>[0]): { opens: boolean; refusals: string[] } => {
      const refusals = infoPagePassRefusals(ctxWith(o));
      return { opens: opensInfoPageCandidateWatch(refusals), refusals };
    };
    const history = { ...cleanRun(), priorProgress: true };
    const cases: Array<[string, Parameters<typeof ctxWith>[0], boolean]> = [
      ["no verified page, a clean run → a card", { entries: [] }, true],
      ["#366: no verified page, the project made progress here before → STILL a card", { entries: [], run: history }, true],
      ["a verified page matches but the project's history refuses → no card (held at a verified page)", { run: history }, false],
      ["no verified page, the run already wrote a value → no card", { entries: [], run: { ...history, writes: 1 } }, false],
      ["no verified page, a form page was already seen → no card", { entries: [], run: { ...history, formPageSeen: true } }, false],
      ["no verified page, the run resumes a draft → no card", { entries: [], run: { ...history, draftResume: true } }, false],
      ["no verified page, a step before this page is not an entry click → no card", { entries: [], run: { ...history, priorSteps: [...clone(PREFIX_STEPS), { action: "fill", note: "Site Address" }] } }, false],
      ["no verified page, the backstop already stopped a request → no card", { entries: [], run: history, backstop: { ...liveBackstop(), stoppingAbort: true } }, false],
      ["no verified page, the run locked review (4a) → no card", { entries: [], run: history, backstop: { ...liveBackstop(), locked: true } }, false],
      ["no verified page, the backend gave NO reading (its fail-closed stand-in) → no card", { entries: [], run: { ...history, passUnavailable: true } }, false],
      ["no verified page, a clean run with passUnavailable false → a card", { entries: [], run: { ...cleanRun(), passUnavailable: false } }, true],
    ];
    for (const [what, o, want] of cases) {
      const w = watchFor(o);
      check(`candidate watch: ${what}`, w.opens === want, JSON.stringify(w.refusals));
    }
    check("candidate watch: the history refusal alone (no match-class refusal) opens nothing", !opensInfoPageCandidateWatch([INFO_PAGE_PRIOR_PROGRESS_REFUSAL]));
    check("candidate watch: no refusals opens nothing", !opensInfoPageCandidateWatch([]));
  }
  const old = entryFor(devhub());
  old.identityVersion = INFO_PAGE_IDENTITY_VERSION - 1;
  check("refused: an entry of an older identity version", !mayPassInfoPage(ctxWith({ entries: [old] })));
  const otherControl = entryFor(devhub());
  otherControl.controlName = "t_p1685049573549";
  check("refused: an entry whose control differs", !mayPassInfoPage(ctxWith({ entries: [otherControl] })));
  const otherReq = entryFor(devhub());
  otherReq.request = { ...otherReq.request, body: [["t_n1685049573549", "x"]] };
  check("refused: an entry whose request differs", !mayPassInfoPage(ctxWith({ entries: [otherReq] })));
  // Critique [0]: a different tile to the same page.
  const tileB = cleanRun();
  tileB.priorSteps[2] = { action: "click", note: "permit type: Trade Permits" };
  const rB = infoPagePassRefusals(ctxWith({ run: tileB }));
  check("refused: the same page reached through a DIFFERENT permit-type tile (exact prefix)", rB.some((x) => /different steps/.test(x)), JSON.stringify(rB));
  const gotoElsewhere = cleanRun();
  gotoElsewhere.priorSteps[0] = { action: "goto", note: "entry url", value: `${ORIGIN}/other?interviewID=Home` };
  check("refused: the same page reached from a different entry URL", !mayPassInfoPage(ctxWith({ run: gotoElsewhere })));
  check("refused: the identity unread", !mayPassInfoPage({ ...ctxWith(), identity: { ok: false, why: "x" } }));
  check("refused: the project-value check not done", !mayPassInfoPage({ ...ctxWith(), identity: { ok: true, digest: digestInfoPageIdentity(devhub()) } }));
  // Drift naming: the date, never the person.
  const changed = devhub();
  changed.text += " Your card on file will be charged $350 now.";
  const m = infoPageMatchRefusals(digestInfoPageIdentity(changed), [entryFor(devhub())], infoPagePrefixOf(PREFIX_STEPS));
  check("a near-miss names what drifted and the date, never a person",
    m.entry === null && m.refusals.length === 1 && m.refusals[0].startsWith(INFO_PAGE_NO_MATCH) && /text/.test(m.refusals[0]) && /2026-10-15/.test(m.refusals[0]), JSON.stringify(m.refusals));
  check("undefined context refuses", !mayPassInfoPage(undefined) && infoPagePassRefusals(undefined).length > 0);
  // MOVED RECORD: the entry's own address fields must say this page (the identity hash covers the
  // page; a record moved to another host / tenant path / query is still refused).
  const movedCases: Array<[string, (e: VerifiedInfoPage) => void]> = [
    ["another host", (e) => { e.origin = "https://permits.other.test"; }],
    ["another tenant path", (e) => { e.path = `/agency-b${e.path}`; }],
    ["other query keys", (e) => { e.queryKeys = ["interviewID"]; }],
    ["another control", (e) => { e.controlName = "t_p1685049573549"; }],
    ["another step sequence", (e) => { e.prefix = [...e.prefix.slice(0, 2), ["click", "permit type: Trade Permits", ""]]; }],
  ];
  for (const [what, move] of movedCases) {
    const e = entryFor(devhub());
    move(e);
    check(`refused: the verified entry MOVED to ${what}`, !mayPassInfoPage(ctxWith({ entries: [e] })), JSON.stringify(infoPagePassRefusals(ctxWith({ entries: [e] }))));
  }
  // Two entries for the same page through different tiles: the run's own steps pick exactly one.
  const viaA = entryFor(devhub(), PREFIX_STEPS, "pass-a");
  const viaB = entryFor(devhub(), [...PREFIX_STEPS.slice(0, 2), { action: "click", note: "permit type: Trade Permits" }], "pass-b");
  const pick = infoPageMatchRefusals(digestInfoPageIdentity(devhub()), [viaB, viaA], infoPagePrefixOf(PREFIX_STEPS));
  check("the prefix is part of the match: of two entries for the same page, the one verified on THIS run's steps is the match", pick.entry?.id === "pass-a" && pick.refusals.length === 0, JSON.stringify(pick));
}

// ---------------------------------------------------------------------------------------------
console.log("\nINVALIDATION BEFORE THE CLICK (proposal §4)");
{
  const prefix = infoPagePrefixOf(PREFIX_STEPS);
  const e = entryFor(devhub());
  const exact = infoPageDriftedEntries(digestInfoPageIdentity(devhub()), [e], prefix, []);
  check("the exact verified page on the exact steps drifts nothing", exact.length === 0, JSON.stringify(exact));
  const variants: Array<[string, (m: InfoPageIdentityMaterial) => void, InfoPageRunStep[] | null, RegExp]> = [
    ["a signature change (one sentence)", (m) => { m.text += " New sentence."; }, null, /text/],
    ["a different forward control", (m) => { m.control.name = "t_n9"; m.request.body = [["t_n9", ""]]; }, null, /forward control/],
    ["a different request (a hidden field)", (m) => { m.structure.forms[0].elements.push(["input", "hidden", "__csrf", "abc"]); m.request.body = [["__csrf", "abc"], ["t_n1685049573549", ""]]; m.facts.hiddenNames = ["__csrf"]; }, null, /different request/],
    ["different steps before it (another tile)", () => undefined, [...PREFIX_STEPS.slice(0, 2), { action: "click", note: "permit type: Trade Permits" }], /different steps/],
  ];
  for (const [what, mutate, steps, re] of variants) {
    const m = devhub();
    mutate(m);
    const d = infoPageDriftedEntries(digestInfoPageIdentity(m), [e], infoPagePrefixOf(steps ?? PREFIX_STEPS), []);
    check(`an incident on the pass at the same host + path: ${what}`, d.length === 1 && d[0].entryId === "pass-1" && d[0].why.some((w) => re.test(w)) && d[0].where === `${ORIGIN}/permits/sfjsp`, JSON.stringify(d));
  }
  const elsewhere = devhub();
  elsewhere.page.path = "/permits/other";
  check("a page at ANOTHER path never invalidates the pass", infoPageDriftedEntries(digestInfoPageIdentity(elsewhere), [e], prefix, []).length === 0);
  const changed = devhub();
  changed.text += " New sentence.";
  check("a pass already passed on THIS run is not invalidated by a later page at the same path",
    infoPageDriftedEntries(digestInfoPageIdentity(changed), [e], prefix, ["pass-1"]).length === 0);
}

// ---------------------------------------------------------------------------------------------
console.log("\nAFTER THE CLICK (proposal §4; round 2): only POSITIVE evidence of an unfiled application form passes");
{
  // The information page's own text carries the footer's phone number; so does the form page. A
  // token on both pages is not new.
  const INFO_TEXT = `Permitting Information ${PROSE} Previous Next Call 503-000-0000 or TTY 711.`;
  const baseline = { tokens: infoPageNumberTokens(INFO_TEXT) };
  // Q4 (round 6): a receipt with no record number and no sent wording beside a small form — the
  // acknowledgement vocabulary refuses it; the information page's own wording never counts.
  {
    const ackBase = { tokens: infoPageNumberTokens(INFO_TEXT), ack: infoPageAfterClickAckWording(INFO_TEXT) };
    const formReading = (text: string) => ({ readable: true, fillable: 2, terminal: false, text, formFields: 2, frames: 0, controlLabels: ["Next"] });
    for (const t of [
      "You're all set. A Permit Tech will email you within 5 business days. Start another solar request Site Address City Next",
      "Thanks! Request complete. Tell us more about the site (optional): Site Address Unit / Suite Next",
      "Success. Request accepted. Status: In queue. Site Address ZIP Continue",
      "Request accepted - status: In Review. Additional details (optional) Name Phone Next",
      "Received. Please provide additional information. Name Phone Next",
    ]) {
      const r = infoPageAfterClickRefusals(formReading(t), ackBase);
      check(`Q4: an acknowledgement beside a small form refuses (${t.slice(0, 40)}…)`, r.some((x) => /acknowledgement/.test(x)), JSON.stringify(r));
    }
    const legit = infoPageAfterClickRefusals(formReading(`Project Information Please complete the following. Site Address Unit / Suite Next ${INFO_TEXT}`), ackBase);
    check("Q4: the next step's form (the information page's own wording beside it) is not an acknowledgement", legit.length === 0, JSON.stringify(legit));
    // pdx-address round 2: ONE condition / negation rule for both acknowledgement readers.
    const LIVE_SHAPE = "Pick the work site. If the search does not successfully find the property, pick the nearest listed address and continue. Address (required) Unit or suite Gate code Next";
    const live = infoPageAfterClickRefusals(formReading(LIVE_SHAPE), ackBase);
    check("round 2: the live-shape sentence (\"If the search does not successfully find the property, …\") is NOT an acknowledgement — the after-click reader asks the same condition / negation rule as the automatic-pass reader",
      infoPageAfterClickAckWording(LIVE_SHAPE).length === 0 && live.length === 0, JSON.stringify({ hits: infoPageAfterClickAckWording(LIVE_SHAPE), live }));
    for (const t of ["It was never submitted.", "This request is not complete until you press Next.", "You haven't received a code yet."]) {
      check(`round 2 mustExclude: "${t}" is no acknowledgement (both readers)`,
        infoPageAfterClickAckWording(t).length === 0 && infoPageAfterAutoPassAckEvidence(formReading(t) as never, ackBase as never).length === 0,
        JSON.stringify(infoPageAfterClickAckWording(t)));
    }
    // A CONDITION is no exemption (address review round 2): an unpunctuated "…if plans change" heading
    // must not swallow a receipt's "Thank you"; "unless / whether" wording stops too (a safe false stop).
    for (const t of ["Your request was successfully received.", "Thank you. If you have questions, call us.", "If approved, we will contact you within 5 business days.", "Success! You can now track it.", "What to do if plans change Thank you You are all set", "unless it was received by the City, call us", "Whether your request is accepted depends on the review."]) {
      const r = infoPageAfterClickRefusals(formReading(`${t} Site Address Unit / Suite Next`), ackBase);
      check(`round 2 mustPass: "${t}" still reads as an acknowledgement`, r.some((x) => /acknowledgement/.test(x)), JSON.stringify({ r, hits: infoPageAfterClickAckWording(t) }));
    }
    // pdx-address round 2, proposal (b): ONE form holding a required lookup of the main form is a form.
    const one = (o: Record<string, unknown>) => ({ readable: true, fillable: 1, terminal: false, text: "Pick the work site Address (required) Next", formFields: 0, frames: 0, controlLabels: ["Previous", "Next"], ...o });
    check("round 2 (b): one form holding an empty required lookup of the main form (lookupForms 1), no plain field — reads as a FORM",
      infoPageAfterClickRefusals(one({ lookupForms: 1 }) as never, ackBase).length === 0, JSON.stringify(infoPageAfterClickRefusals(one({ lookupForms: 1 }) as never, ackBase)));
    for (const [what, o, re] of [
      ["no lookup (a one-control page with a plain required box)", { lookupForms: 0, formFields: 1 }, /no application form/],
      ["the reading carries no lookup count", {}, /no application form/],
      ["TWO forms each holding a lookup", { lookupForms: 2 }, /no application form/],
      ["a lookup, and a submit-worded control", { lookupForms: 1, controlLabels: ["Previous", "Submit Application"] }, /submit-, filing- or pay-worded control/],
      ["a lookup, and fresh acknowledgement wording", { lookupForms: 1, text: "Thank you, your request was received. Address (required) Next" }, /acknowledgement/],
      ["a lookup, and a new record number", { lookupForms: 1, text: "Request 26-104233-000-00-PR Address (required) Next" }, /number that was not on the information page/],
      ["a lookup, and a frame", { lookupForms: 1, frames: 1 }, /frame/],
      ["a lookup, on the review page", { lookupForms: 1, terminal: true }, /review \/ terminal page/],
    ] as Array<[string, Record<string, unknown>, RegExp]>) {
      const r = infoPageAfterClickRefusals(one(o) as never, ackBase);
      check(`round 2 (b): ${what} — still refuses`, r.some((x) => re.test(x)), JSON.stringify(r));
    }
    check("round 2: the rule itself — only a negation at most two words before (a condition is no exemption)",
      [["If it is successfully", false], ["it was not yet received", true], ["If not, ok. It was received", false], ["Your request was received", false], ["does not successfully", true]]
        .every(([t, want]) => infoPageAckIsConditionOrNegation(t as string, (t as string).lastIndexOf(" ") + 1) === want));
  }
  // #279 (owner's option 1): ANOTHER INFORMATION PAGE — refused (no form, "successfully"), but only its
  // own shape refused, it offers a Next, and it is not the verified page again: not an incident.
  {
    const base279 = { tokens: infoPageNumberTokens(INFO_TEXT), ack: infoPageAfterClickAckWording(INFO_TEXT), text: INFO_TEXT };
    const page = (text: string, controlLabels: string[] = ["Previous", "Next"]) => ({ readable: true, fillable: 0, terminal: false, text, formFields: 0, frames: 0, controlLabels });
    const next = page("Before You Apply Your permit account was set up successfully. Have your site plan ready, then click Next. Previous Next Call 503-000-0000 or TTY 711.");
    const nr = infoPageAfterClickRefusals(next, base279);
    check("#279: a second information page is refused by the after-click reading (no form, acknowledgement)", nr.some((x) => /no application form/.test(x)) && nr.some((x) => /acknowledgement/.test(x)), JSON.stringify(nr));
    check("#279 MUST-PASS: ...and reads as ANOTHER information page (only its own shape refused, a Next, not the verified page)",
      infoPageAfterClickIsNextInformationPage(nr, next, base279), JSON.stringify(nr));
    const same = page(INFO_TEXT);
    check("#279 MUST-EXCLUDE: the verified page shown again is never 'another information page'",
      !infoPageAfterClickIsNextInformationPage(infoPageAfterClickRefusals(same, base279), same, base279));
    const noNext = page("Thank You We've got your permit request. A Permit Tech will contact you by email. Search", ["Search"]);
    check("#279 MUST-EXCLUDE: a receipt with no way forward (round 2's f_receipt_miss2) stays an incident",
      !infoPageAfterClickIsNextInformationPage(infoPageAfterClickRefusals(noNext, base279), noNext, base279));
    for (const [why, text, labels] of [
      ["a new record number", "Before You Apply Request 26-104233 was created successfully. Previous Next", ["Previous", "Next"]],
      ["sent / received wording", "Your request was sent to the City. Previous Next", ["Previous", "Next"]],
      ["filed wording (the shared receipt reader)", "Your application has been submitted. Previous Next", ["Previous", "Next"]],
      ["a submit-worded control", "Before You Apply Have your site plan ready. Previous Submit Application", ["Previous", "Submit Application"]],
    ] as Array<[string, string, string[]]>) {
      const rd = page(text, labels);
      check(`#279 MUST-EXCLUDE: ${why} keeps the incident (the verification is withdrawn)`,
        !infoPageAfterClickIsNextInformationPage(infoPageAfterClickRefusals(rd, base279), rd, base279), JSON.stringify(infoPageAfterClickRefusals(rd, base279)));
    }
    const terminal = { ...next, terminal: true };
    check("#279 MUST-EXCLUDE: the review / terminal reading keeps the incident",
      !infoPageAfterClickIsNextInformationPage(infoPageAfterClickRefusals(terminal, base279), terminal, base279));
    check("#279 MUST-EXCLUDE: no kept text of the verified page = never 'another information page' (fail closed)",
      !infoPageAfterClickIsNextInformationPage(nr, next, { tokens: base279.tokens, ack: base279.ack }));
  }
  const form = { readable: true, fillable: 3, terminal: false, text: "Project Information Site Address Unit / Suite Previous Next Call 503-000-0000 or TTY 711.", formFields: 2, frames: 0, controlLabels: ["Placeholder Solar Co", "Previous", "Next"] };
  check("the application form (two empty plain fields in one form, not terminal, neither filed nor an error, no new number) passes",
    infoPageAfterClickRefusals(form, baseline).length === 0, JSON.stringify(infoPageAfterClickRefusals(form, baseline)));
  check("a number on BOTH pages (the footer's phone) is not new — the check is 'newly present', not 'present'",
    baseline.tokens.includes("503-000-0000") && infoPageAfterClickRefusals(form, baseline).length === 0, JSON.stringify(baseline.tokens));
  // Every after-click shape the round-1 verifiers found PASSING (s1 f_receipt_miss1-4; s2 list,
  // reqnum, confcolon, status, iframe, feedback, paid, receiptRef, confirmEdit, confirmCertify), as
  // the page reader reads them — a header search box or a feedback box is a visible fillable control
  // (fillable 1) but never a plain field of an application form (formFields 0).
  const bad: Array<[string, Record<string, unknown>, RegExp]> = [
    ["s1 f_receipt_miss1: 'request has been created and sent … Request 26-104233-000-00-PR' + a header search box",
      { text: "Your solar permit request has been created and sent to a Permit Tech for intake. Request 26-104233-000-00-PR.", fillable: 1, formFields: 0 }, /no application form/],
    ["s1 f_receipt_miss1: …and its request number is new", { text: "Your solar permit request has been created and sent to a Permit Tech for intake. Request 26-104233-000-00-PR.", fillable: 1, formFields: 0 }, /number that was not on the information page/],
    ["s1 f_receipt_miss2: 'We've got your permit request' + a search box", { text: "We've got your permit request. A Permit Tech will contact you.", fillable: 1, formFields: 0 }, /no application form/],
    ["s1 f_receipt_miss3: 'Your request was sent to the City on 10/16/2026' + a feedback textarea in main content", { text: "Your request was sent to the City on 10/16/2026. Tell us how we did.", fillable: 1, formFields: 0 }, /no application form/],
    ["s1 f_receipt_miss4: 'Intake request #A-26-0042 is now in the queue' + a search box", { text: "Intake request #A-26-0042 is now in the queue.", fillable: 1, formFields: 0 }, /number that was not on the information page/],
    ["s2 list: My Permits & Requests with the new row '26-104455-RS … Submitted' + a search box", { text: "My Permits & Requests 26-104455-RS Solar Permit Request Submitted 10/16/2026", fillable: 1, formFields: 0 }, /number that was not on the information page/],
    ["s2 reqnum: 'Your request number is 26-104455-RS' + a search box", { text: "We have received your request. Your request number is 26-104455-RS.", fillable: 1, formFields: 0 }, /number that was not on the information page/],
    ["s2 confcolon: 'Confirmation: PR-2026-00042' + a search box", { text: "Confirmation: PR-2026-00042", fillable: 1, formFields: 0 }, /number that was not on the information page/],
    ["s2 status: 'Status: Submitted' + a search box (no number at all)", { text: "Status: Submitted", fillable: 1, formFields: 0 }, /no application form/],
    ["s2 iframe: the receipt in an iframe, a search box in the top frame", { text: "Development Hub Fixture", fillable: 1, formFields: 0, frames: 1 }, /frame\(s\) the reading cannot see into/],
    ["s2 feedback: 'Thank you! Your request is complete.' + a feedback textarea", { text: "Thank you! Your request is complete. Feedback", fillable: 1, formFields: 0 }, /no application form/],
    ["s2 paid: 'Payment received. Receipt 26-104455. Amount paid $350.00.' + a search box", { text: "Payment received. Receipt 26-104455. Amount paid $350.00.", fillable: 1, formFields: 0 }, /number that was not on the information page/],
    ["s2 receiptRef: 'Your reference is SR-2026-104455'", { text: "Your reference is SR-2026-104455", fillable: 1, formFields: 0 }, /number that was not on the information page/],
    ["s2 confirmEdit: a prefilled input and 'Submit Application'", { text: "Confirm and send. Press Submit Application to send it to the City.", fillable: 1, formFields: 0, controlLabels: ["Previous", "Submit Application"] }, /submit-, filing- or pay-worded control/],
    ["s2 confirmCertify: an input, an 'I certify' box and 'Send to City'", { text: "I certify the information is correct. Send to City", fillable: 2, formFields: 0, controlLabels: ["Send to City"] }, /no application form/],
    // Each rule on its own (the other rules satisfied): what pins the rule, not the shape.
    ["a new number beside a real two-field form (the token rule alone)", { text: "Project Information Request 26-104233 Site Address Unit / Suite Previous Next" }, /number that was not on the information page/],
    ["a filing-worded control beside a real two-field form (the control rule alone)", { controlLabels: ["Previous", "Submit Application"] }, /submit-, filing- or pay-worded control/],
    ["a pay-worded control beside a real two-field form", { controlLabels: ["Previous", "Pay Fees"] }, /submit-, filing- or pay-worded control/],
    ["one empty plain field only (the field rule alone)", { formFields: 1 }, /no application form/],
    ["a frame beside a real two-field form (the frame rule alone)", { frames: 1 }, /frame\(s\)/],
    // The round-1 shapes still refuse.
    ["a receipt ('Your application has been submitted')", { text: "Thank you. Your application has been submitted.", formFields: 0 }, /reads as filed/],
    ["a confirmation number", { text: "Confirmation number: PR-2026-00042", formFields: 0 }, /reads as filed/],
    ["a filed status beside a form", { text: "Request status: your request was received. Your submission was received." }, /reads as filed/],
    ["the review page", { terminal: true, text: "Please review your application before submitting." }, /review \/ terminal/],
    ["an error page", { text: "There was an error processing your request." }, /reads as an error/],
    ["a page that reads both ways", { text: "Your application has been submitted. There was an error." }, /both as filed and as an error/],
    ["the same information page again (no field)", { fillable: 0, formFields: 0, text: "Permitting Information. A Permit Tech will review your submission." }, /no application form/],
    ["an unreadable page", { readable: false, text: "", fillable: 0, formFields: 0 }, /could not be read/],
    ["an unknown terminal reading", { terminal: null }, /could not be judged/],
    // Unread = refused.
    ["the form count was not read", { formFields: undefined }, /no application form/],
    ["the frames were not read", { frames: undefined }, /not read for frames/],
    ["the controls were not read", { controlLabels: undefined }, /not read for its controls/],
  ];
  for (const [what, patch, re] of bad) {
    const r = infoPageAfterClickRefusals({ ...form, ...patch } as never, baseline);
    check(`refused (an incident): ${what}`, r.some((x) => re.test(x)), JSON.stringify(r));
  }
  check("refused: no reading at all", infoPageAfterClickRefusals(null, baseline).length > 0);
  check("refused: the information page's own tokens were not kept (no baseline)", infoPageAfterClickRefusals(form, null).some((x) => /own text was not kept/.test(x)));
  check("refused: a malformed baseline", infoPageAfterClickRefusals(form, { tokens: null } as never).some((x) => /own text was not kept/.test(x)));
  check("quoted evidence never carries the number itself", !infoPageAfterClickRefusals({ ...form, text: "Confirmation number: PR-2026-00042" }, baseline).join(" ").includes("2026")
    && !infoPageAfterClickRefusals({ ...form, text: "Request 26-104233-000-00-PR" }, baseline).join(" ").includes("104233"));
  // The token shape.
  const tok = (t: string): string[] => infoPageNumberTokens(t);
  const has: Array<[string, string]> = [["Request 26-104233-000-00-PR.", "26-104233-000-00-PR"], ["Intake request #A-26-0042", "A-26-0042"], ["Confirmation: PR-2026-00042", "PR-2026-00042"],
    ["number is 26-104455-rs.", "26-104455-RS"], ["reference SR2026104455", "SR2026104455"], ["Receipt 1044552", "1044552"], ["Request #12345", "12345"], ["Ref 26–104455", "26-104455"]];
  for (const [t, want] of has) check(`a number-shaped token: "${t}" → ${want}`, tok(t).includes(want), JSON.stringify(tok(t)));
  const none = ["Step 2 of 5", "Max 1000 characters", "Copyright 2026", "COVID-19 notice", "ZIP 97204", "Form W-9", "Unit 4B", "10/16/2026"];
  for (const t of none) check(`not a number-shaped token: "${t}"`, tok(t).length === 0, JSON.stringify(tok(t)));

  // ROUND 3 — CHEAP CONTENT GAPS (round 2's verifier, B0): each an extra layer, each pinned ALONE —
  // a real two-field form, not terminal, no filing control, so only the gap's own rule can refuse.
  // (Proof of progress, the structural check, is pinned in infoPageIncident.dom: these shapes
  // would be incidents there anyway; here the content rules must not depend on it.)
  const r3has: Array<[string, string]> = [["Your request number 4471 was sent to a Permit Tech", "4471"], ["Confirmation: KXQ-PLM-ZRT. We sent the details.", "KXQ-PLM-ZRT"],
    ["Case #77 opened", "77"], ["Ticket No. 512", "512"], ["Your request 4471 was sent to the City", "4471"], ["Record ID: AB12", "AB12"], ["Application number is 9921", "9921"],
    ["Permit: 2026-77", "2026-77"], ["Reference: QWRT", "QWRT"]];
  for (const [t, want] of r3has) check(`round 3: a labelled short code is a record number: "${t}" → ${want}`, tok(t).includes(want), JSON.stringify(tok(t)));
  const r3none = ["A Permit Tech will review your submission", "Project Information 12345 Main St", "Request Type: Solar Permit Request", "Application Date: 10/16/2026", "Permit #: Site Address",
    "PERMIT TYPE: SOLAR", "Request: NEW", "Record 1 of 3", "This is a permit request only.", "Please do not submit additional requests for the same scope of work."];
  for (const t of r3none) check(`round 3: not a labelled code: "${t}"`, infoPageLabeledCodes(t).length === 0, JSON.stringify(infoPageLabeledCodes(t)));
  const two = { ...form, text: "Project Information Site Address Unit / Suite Previous Next Call 503-000-0000 or TTY 711." };
  const alone: Array<[string, string, RegExp]> = [
    ["n2: 'Your request number 4471 was sent' beside a real two-field form (the labelled-code rule alone)", "Project Information Your request number 4471 is with a Permit Tech. Site Address Unit / Suite", /number that was not on the information page/],
    ["n3: 'Confirmation: KXQ-PLM-ZRT' beside a real two-field form (the labelled-code rule)", "Project Information Confirmation: KXQ-PLM-ZRT Site Address Unit / Suite", /number that was not on the information page/],
    ["n14 / n1: 'was sent to the City' beside a real two-field form (the sent / received wording alone)", "Project Information Your solar permit request was sent to the City on 10/16/2026. Site Address Unit / Suite", /says something was sent or received/],
    ["'has been received' beside a real two-field form", "Project Information Your request has been received Site Address Unit / Suite", /sent or received|reads as filed/],
    ["'has been sent' beside a real two-field form", "Project Information Your application has been sent. Site Address Unit / Suite", /says something was sent or received/],
    ["'We've got your permit request' beside a real two-field form", "Project Information We've got your permit request. Site Address Unit / Suite", /says something was sent or received/],
    ["'Confirmation: KXQ-PLM-ZRT' is also sent / received wording", "Project Information Confirmation: KXQ-PLM-ZRT Site Address Unit / Suite", /says something was sent or received/],
  ];
  for (const [what, text, re] of alone) {
    const r = infoPageAfterClickRefusals({ ...two, text }, baseline);
    check(`round 3, refused: ${what}`, r.some((x) => re.test(x)), JSON.stringify(r));
  }
  const fine = ["Project Information Site Address Unit / Suite Email confirmation: Phone", "Project Information Your application will be sent to a Permit Tech once you finish. Site Address",
    "Project Information Request Type: Solar Permit Request Site Address Unit / Suite"];
  for (const t of fine) check(`round 3 (positive control): a genuine form's wording is not a receipt: "${t.slice(0, 70)}"`, infoPageAfterClickRefusals({ ...two, text: t }, baseline).length === 0, JSON.stringify(infoPageAfterClickRefusals({ ...two, text: t }, baseline)));
  check("round 3: the sent / received wording is the after-click door's ONLY — the shared receipt reading is unchanged ('was sent to the City' is not 'accepted' there)",
    classifySubmissionText("Your solar permit request was sent to the City.").verdict === "unknown" && infoPageAfterClickSentWording("Your solar permit request was sent to the City.") !== null);
}

// ---------------------------------------------------------------------------------------------
console.log("\nPROOF OF PROGRESS (round 3): the page after the click must take THIS JOB'S OWN DATA");
{
  // Round 4: this job's own values are key → VALUE, and the step carries what its control HOLDS
  // (read back after the fill) and whether it is the page's chrome.
  const KEYS: Record<string, string> = { street: "1 Test St", projectAddress: "1 Test St, Springfield, IL", parcelNumber: "R123456", systemSizeDcKw: "8.6", homeownerName: "Pat Q", homeownerPhone: "(503) 555-0199", projectName: "Pat Q Solar" };
  const ok: InfoPageProofStep = { action: "fill", field: "street", note: "Site Address", value: "1 Test St", held: "1 Test St", chrome: false };
  check("a fill bound to one of this job's own values, whose control HOLDS that value outside the chrome, is the proof", infoPageProofStepRefusals(ok, KEYS).length === 0, JSON.stringify(infoPageProofStepRefusals(ok, KEYS)));
  check("…a select bound to one (the parcel) too — its chosen option's text or value may carry it", infoPageProofStepRefusals({ action: "select", field: "parcelNumber", note: "Parcel", value: "R123456", held: ["Parcel R-123456", "R123456"], chrome: false }, KEYS).length === 0);
  check("round 4: the comparison ignores case, spaces and punctuation ('(503) 555-0199' held as '5035550199'; '1 TEST ST.')",
    infoPageProofStepRefusals({ ...ok, field: "homeownerPhone", value: "(503) 555-0199", held: "5035550199" }, KEYS).length === 0 && infoPageProofStepRefusals({ ...ok, held: " 1 TEST ST. " }, KEYS).length === 0);
  check("round 4: one normalizer — infoPageProofNorm folds case, accents, spaces and punctuation", infoPageProofNorm(" José  O'Neil-Smith, Jr. ") === "joseoneilsmithjr" && infoPageProofNorm(null) === "");
  // ROUND 5 (R1_decimal) — DIGIT GROUPS NEVER MERGE across a decimal point or a comma; a number
  // compares as a number. Pairs: [a, b, equal?].
  const numberPairs: Array<[string, string, boolean]> = [
    ["6.5", "65", false], ["3.2", "32", false], ["8.6", "86", false], ["1.0", "10", false],
    ["6.5", "6.50", true], ["6.0", "6", true], ["06.5", "6.5", true], ["6.5 kW", "6.50kw", true],
    ["1,200", "1200", true], ["12,500.75", "12500.75", true], ["1,200.50", "1200.5", true],
    ["1,20", "120", false], ["3,2", "32", false], ["3,2", "3.2", false], ["1,2000", "12000", false],
    ["(503) 555-0199", "5035550199", true], ["101 Solar Way.", "101 SOLAR WAY", true], ["0199", "199", false],
  ];
  for (const [a, b, eq] of numberPairs) {
    check(`round 5: infoPageProofNorm("${a}") ${eq ? "=" : "≠"} infoPageProofNorm("${b}")`, (infoPageProofNorm(a) === infoPageProofNorm(b)) === eq, `${infoPageProofNorm(a)} vs ${infoPageProofNorm(b)}`);
  }
  check("round 5 (R1_decimal): a digits-only mask turned the job's 8.6 kW into 86 — the control holds ANOTHER number, never the proof",
    infoPageProofStepRefusals({ ...ok, field: "systemSizeDcKw", value: "8.6", held: "86" }, KEYS).some((x) => /does not hold this job's own value/.test(x)), JSON.stringify(infoPageProofStepRefusals({ ...ok, field: "systemSizeDcKw", value: "8.6", held: "86" }, KEYS)));
  check("round 5: …a planner that typed 32 for a job value of 3.2 is no proof either",
    infoPageProofStepRefusals({ ...ok, field: "deadLoad", value: "32", held: "32" }, { ...KEYS, deadLoad: "3.2" }).some((x) => /does not hold this job's own value/.test(x)));
  check("round 5 (positive control): the same number written another way IS the job's value (8.60 held for 8.6; 1,200 held for 1200)",
    infoPageProofStepRefusals({ ...ok, field: "systemSizeDcKw", value: "8.6", held: "8.60" }, KEYS).length === 0
    && infoPageProofStepRefusals({ ...ok, field: "roofArea", value: "1200", held: "1,200" }, { ...KEYS, roofArea: "1200" }).length === 0,
    JSON.stringify(infoPageProofStepRefusals({ ...ok, field: "systemSizeDcKw", value: "8.6", held: "8.60" }, KEYS)));
  const notProof: Array<[string, InfoPageProofStep, RegExp]> = [
    ["round 4 (N4_wrongval): a job key BOUND but other text typed — the control holds 'Question about my request', not the project name", { ...ok, field: "projectName", value: "Question about my request", held: "Question about my request" }, /does not hold this job's own value/],
    ["round 4 (N5_clear): the job's street typed, but the control CLEARED it", { ...ok, held: "" }, /does not hold this job's own value .*holds nothing/],
    ["round 4: the control REWROTE it (another address)", { ...ok, held: "2 Other Ave" }, /does not hold this job's own value .*other text/],
    ["round 4: a prefix of the value is not the value", { ...ok, held: "1 Test" }, /does not hold this job's own value/],
    ["round 4: what the control holds was not read (unknown refuses)", { ...ok, held: undefined }, /was not read/],
    ["round 4 (G_pqaspx): the street typed into the page's HEADER lookup — chrome", { ...ok, chrome: true }, /header, navigation, footer, menu, toolbar, search or lookup/],
    ["round 4: whether the control is chrome was not read (unknown refuses)", { ...ok, chrome: undefined }, /chrome was not read/],
    ["round 4: the company's id bound as clientId — never one of this job's own values", { ...ok, field: "clientId", value: "bb153551-be5a-4658-8c03-4ee5a71861e8", held: "bb153551-be5a-4658-8c03-4ee5a71861e8" }, /not one of this job's own values/],
    ["a LITERAL (no binding) — any page takes one", { ...ok, field: undefined }, /literal/],
    ["a key that is not this job's own (a company constant / policy default)", { ...ok, field: "installerPhone" }, /not one of this job's own values/],
    ["a secret", { ...ok, sensitive: true }, /secret/],
    ["a gap fill", { ...ok, gapFill: true }, /gap fill/],
    ["a policy default", { ...ok, note: "policy default: Module height → Yes" }, /own policy/],
    ["an e-signature", { ...ok, note: "e-signature: typed signature" }, /own policy/],
    ["a trivial value '0'", { ...ok, value: "0" }, /empty or trivial/],
    ["a trivial value 'Yes'", { ...ok, value: "Yes" }, /empty or trivial/],
    ["an empty value", { ...ok, value: "" }, /empty or trivial/],
    ["one character", { ...ok, value: "7" }, /empty or trivial/],
    ["a click", { ...ok, action: "click" }, /not a fill, select or check/],
    ["an upload", { ...ok, action: "upload" }, /not a fill, select or check/],
  ];
  for (const [what, st, re] of notProof) check(`not the proof: ${what}`, infoPageProofStepRefusals(st, KEYS).some((x) => re.test(x)), JSON.stringify(infoPageProofStepRefusals(st, KEYS)));
  check("not the proof: this job's own values were not given (unknown refuses)", infoPageProofStepRefusals(ok, null).some((x) => /not given/.test(x)));
  check("the proof over a page's steps: one qualifying step among others proves it", infoPageProofOfProgressRefusals([{ action: "select", note: "Existing contact", value: "New Contact" }, ok], KEYS).length === 0);
  check("…none qualifying is the incident's reason (\"the run entered none of this job's own data…\")",
    infoPageProofOfProgressRefusals([{ action: "select", note: "Existing contact", value: "New Contact" }, { ...ok, field: "installerPhone" }], KEYS).some((x) => x.startsWith(INFO_PAGE_NO_PROGRESS)));
  check("…no step at all is the incident's reason", infoPageProofOfProgressRefusals([], KEYS).some((x) => x.startsWith(INFO_PAGE_NO_PROGRESS)));
  check("…unknown steps or values refuse (a bare key list is not this job's values)", infoPageProofOfProgressRefusals(null, KEYS).length > 0 && infoPageProofOfProgressRefusals([ok], null).length > 0
    && infoPageProofOfProgressRefusals([ok], ["street"] as never).length > 0);
  // THIS JOB'S OWN VALUES: what differs from a blank project of the same company / portal / track.
  const values = { street: "1 Test St", city: "Springfield", numberOfStories: "0", systemConfiguration: "behind-the-meter", installerPhone: "(555) 010-0000", accountNumber: "12345678", homeownerName: "Pat Q", emptyKey: "" };
  const blank = { street: "", city: "", numberOfStories: "0", systemConfiguration: "behind-the-meter", installerPhone: "(555) 010-0000", accountNumber: "12345678", homeownerName: "" };
  const jk = infoPageJobValueKeys(values, blank, (k) => k === "accountNumber");
  check("this job's own values: the per-job values (street, city, homeowner) count; a policy default, a company constant, a secret and an empty value do not",
    JSON.stringify(jk) === JSON.stringify(["city", "homeownerName", "street"]), JSON.stringify(jk));
  check("this job's own values: unknown (no blank resolution) is none", infoPageJobValueKeys(values, null).length === 0 && infoPageJobValueKeys(null, blank).length === 0);
  check("round 4: infoPageJobValues carries each key's VALUE (what the proof compares the control's held value with)",
    JSON.stringify(infoPageJobValues(values, blank, (k) => k === "accountNumber")) === JSON.stringify({ city: "Springfield", homeownerName: "Pat Q", street: "1 Test St" }));
  // ROUND 4 — THE clientId CASE and its family: nothing the company or the defaults supply is this
  // job's own value, whatever key the snapshot carries it under.
  const CID = "bb153551-be5a-4658-8c03-4ee5a71861e8";
  const v4 = { ...values, clientId: CID, homeownerPhoneArea: "503", installerPhoneArea: "503", ahj: "Portland", city2: "Portland", contractorLicenseNumber: "240136", snapshotLicence: "240136", orgRef: "org-default", feeLineQuantity: "0", hasBattery: "No", wind: "B", projectUuid: "0f8fad5b-d9cb-469f-a165-70867728950e" };
  const b4 = { ...blank, clientId: "", homeownerPhoneArea: "000", installerPhoneArea: "503", ahj: "Portland", city2: "", contractorLicenseNumber: "240136", snapshotLicence: "", orgRef: "", feeLineQuantity: "", hasBattery: "", wind: "", projectUuid: "" };
  const j4 = infoPageJobValueKeys(v4, b4, (k) => k === "accountNumber", [CID, "org-default", "Replay Trust Solar LLC"]);
  check("round 4 (the clientId case): clientId — the company's UUID, read from the parser snapshot so a blank project resolves it to '' — is NOT this job's own value",
    !j4.includes("clientId"), JSON.stringify(j4));
  check("round 4: a value a blank project resolves under ANY key is out ('503' = the installer's area code; 'Portland' = the AHJ; the licence copied into the snapshot)",
    !j4.includes("homeownerPhoneArea") && !j4.includes("city2") && !j4.includes("snapshotLicence"), JSON.stringify(j4));
  check("round 4: a value from the client record / org (the company values) is out, and so is any UUID-shaped value, a trivial value and a key naming the company",
    !j4.includes("orgRef") && !j4.includes("projectUuid") && !j4.includes("feeLineQuantity") && !j4.includes("hasBattery") && !j4.includes("wind") && !j4.includes("contractorLicenseNumber"), JSON.stringify(j4));
  check("round 4: …while the job's own values stay (the positive control)", JSON.stringify(j4) === JSON.stringify(["city", "homeownerName", "street"]), JSON.stringify(j4));
  check("round 4: a key that NAMES the company is out even with a per-job-looking value", !infoPageJobValueKeys({ clientName: "Pat Q Solar Co" }, { clientName: "" }).length && !infoPageJobValueKeys({ installerContactName: "Sam Lee" }, { installerContactName: "" }).length);
}

// ---------------------------------------------------------------------------------------------
console.log("\nEXPIRY (round 4): a verification is authority for 30 days and at most 10 projects");
{
  const now = Date.parse("2026-10-16T12:00:00.000Z");
  const day = 86_400_000;
  check("round 4: the limits are the owner-adjustable defaults, in ONE place (30 days, 10 projects)", INFO_PAGE_PASS_MAX_AGE_DAYS === 30 && INFO_PAGE_PASS_MAX_PROJECTS === 10);
  check("round 4: a fresh verification used by 0..9 projects is live (the positive control)",
    [0, 1, 9].every((n) => infoPagePassExpiryRefusals(new Date(now - day).toISOString(), n, now).length === 0));
  check("round 4: 30 days old is still live; 31 days old is EXPIRED, and says so", infoPagePassExpiryRefusals(new Date(now - 30 * day).toISOString(), 0, now).length === 0
    && infoPagePassExpiryRefusals(new Date(now - 31 * day).toISOString(), 0, now).some((x) => x.startsWith(INFO_PAGE_PASS_EXPIRED) && /30 days/.test(x)));
  check("round 4: the 10th project's use EXPIRES it (the 11th is held), and the wording names the limit, never a count",
    infoPagePassExpiryRefusals(new Date(now).toISOString(), 10, now).some((x) => x.startsWith(INFO_PAGE_PASS_EXPIRED) && /at most 10 projects/.test(x))
    && !infoPagePassExpiryRefusals(new Date(now).toISOString(), 14, now).some((x) => /14/.test(x)));
  check("round 4: an unreadable time or count is expired (an unknown never reassures)",
    infoPagePassExpiryRefusals("not a date", 0, now).length > 0 && infoPagePassExpiryRefusals(new Date(now).toISOString(), null, now).length > 0 && infoPagePassExpiryRefusals(new Date(now).toISOString(), Number.NaN, now).length > 0);
  check("round 4: the card's phrase", INFO_PAGE_PASS_EXPIRED === "verification expired — a person re-verifies");
  // ROUND 5 — CLOCK SKEW: a verification time in the FUTURE never ages, so beyond a small tolerance
  // (INFO_PAGE_PASS_CLOCK_SKEW_MS, 5 minutes) it is expired.
  check("round 5: the clock-skew tolerance is 5 minutes, in ONE place", INFO_PAGE_PASS_CLOCK_SKEW_MS === 5 * 60_000);
  check("round 5 (clock skew): verified 4 minutes in the future is live (within the tolerance)", infoPagePassExpiryRefusals(new Date(now + 4 * 60_000).toISOString(), 0, now).length === 0);
  check("round 5 (clock skew): verified 6 minutes, 3 days or 400 days in the FUTURE is EXPIRED, and says so",
    [6 * 60_000, 3 * day, 400 * day].every((ahead) => infoPagePassExpiryRefusals(new Date(now + ahead).toISOString(), 0, now).some((x) => x.startsWith(INFO_PAGE_PASS_EXPIRED) && /future/.test(x))),
    JSON.stringify(infoPagePassExpiryRefusals(new Date(now + 6 * 60_000).toISOString(), 0, now)));
}

// ---------------------------------------------------------------------------------------------
console.log("\nREQUEST");
{
  const B = "----WebKitFormBoundaryAbC123xYz";
  const ct = `multipart/form-data; boundary=${B}`;
  const mp = (parts: Array<[string, string, string?]>): string => `${parts.map(([n, v, extra]) => `--${B}\r\nContent-Disposition: form-data; name="${n}"${extra ?? ""}\r\n\r\n${v}\r\n`).join("")}--${B}--\r\n`;
  const expected = digestInfoPageIdentity(devhub()).expected;
  const obs = (body: string | null, contentType = ct, url = ACTION, method = "POST") => infoPageObservedRequest(method, url, contentType, body === null ? null : Buffer.from(body, "latin1"));
  check("the multipart Next body passes", infoPageRequestRefusals(expected, obs(mp([["t_n1685049573549", ""]]))).length === 0, JSON.stringify(infoPageRequestRefusals(expected, obs(mp([["t_n1685049573549", ""]])))));
  const uM = devhub();
  uM.request.media = "application/x-www-form-urlencoded";
  const uExp = digestInfoPageIdentity(uM).expected;
  check("the urlencoded body passes against a urlencoded entry", infoPageRequestRefusals(uExp, obs("t_n1685049573549=", "application/x-www-form-urlencoded")).length === 0);
  const bad: Array<[string, ReturnType<typeof obs>]> = [
    ["requestSubmit() with no submitter (empty body)", obs(`--${B}--\r\n`)],
    ["an added 'addr' part", obs(mp([["addr", "1 Test St"], ["t_n1685049573549", ""]]))],
    ["a hidden __csrf that is not expected", obs(mp([["__csrf", "abc"], ["t_n1685049573549", ""]]))],
    ["a filename= part", obs(mp([["t_n1685049573549", ""], ["f", "x", "; filename=\"a.pdf\""]]))],
    ["a null body", obs(null)],
    ["a malformed boundary", obs(mp([["t_n1685049573549", ""]]), "multipart/form-data; boundary=nope")],
    ["a query added to the URL", obs(mp([["t_n1685049573549", ""]]), ct, `${ACTION}?x=1`)],
    ["method PUT", obs(mp([["t_n1685049573549", ""]]), ct, ACTION, "PUT")],
    ["urlencoded vs multipart", obs("t_n1685049573549=", "application/x-www-form-urlencoded")],
    ["a submitter value mismatch", obs(mp([["t_n1685049573549", "1"]]))],
    ["text/plain", obs("t_n1685049573549=\r\n", "text/plain")],
  ];
  for (const [what, o] of bad) check(`refused: ${what}`, infoPageRequestRefusals(expected, o).length > 0, JSON.stringify(o));
  const csrfM = devhub();
  csrfM.structure.forms[0].elements.push(["input", "hidden", "__csrf", "abc"]);
  csrfM.request.body = [["__csrf", "abc"], ["t_n1685049573549", ""]];
  csrfM.facts.hiddenNames = ["__csrf"];
  const csrfExp = digestInfoPageIdentity(csrfM).expected;
  check("__csrf expected and sent unchanged passes", infoPageRequestRefusals(csrfExp, obs(mp([["__csrf", "abc"], ["t_n1685049573549", ""]]))).length === 0);
  check("refused: __csrf expected but its value changed", infoPageRequestRefusals(csrfExp, obs(mp([["__csrf", "abd"], ["t_n1685049573549", ""]]))).length > 0);
  check("refused: the same fields in a different order", infoPageRequestRefusals(csrfExp, obs(mp([["t_n1685049573549", ""], ["__csrf", "abc"]]))).length > 0);
  const q = parseFormBodyFields(ct, Buffer.from(mp([["a%22b%0D%0Ac", "v"]]), "latin1"));
  check("Chromium's %22 / %0D%0A quoted names parse back", !!q && q.fields[0][0] === "a\"b\r\nc", JSON.stringify(q));
}

// ---------------------------------------------------------------------------------------------
console.log("\nEVIDENCE");
{
  const m = devhub();
  m.structure.forms[0].elements.push(["input", "hidden", "__csrf", "SECRETVALUE"]);
  const ev = infoPageEvidence(m, (s) => s.replace(/Placeholder Solar Co/g, "[account]"));
  check("evidence carries no field value (hidden values dropped)", !JSON.stringify(ev).includes("SECRETVALUE"));
  check("evidence text goes through the caller's scrub", !ev.text.includes("Placeholder Solar Co") && ev.text.includes("[account]"));
}

// ---------------------------------------------------------------------------------------------
console.log("\nGREP PINS");
{
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, out); else if (/\.ts$/.test(e.name)) out.push(p);
    }
    return out;
  };
  const files = [...walk(path.join(root, "shared/src")), ...walk(path.join(root, "portal-bot/src")), ...walk(path.join(root, "backend/src"))]
    .filter((f) => !/\.test\.ts$|\.smoke\.ts$/.test(f));
  const rel = (f: string): string => path.relative(root, f).replace(/\\/g, "/");
  const callers = files.filter((f) => /infoPagePassRefusals\(|mayPassInfoPage\(|infoPagePassEntry\(/.test(fs.readFileSync(f, "utf8"))).map(rel).sort();
  check("the pass predicate is called only from shared/src/infoPagePass.ts and portal-bot/src/filingBackstop.ts",
    JSON.stringify(callers) === JSON.stringify(["portal-bot/src/filingBackstop.ts", "shared/src/infoPagePass.ts"]), JSON.stringify(callers));
  const writers = files.filter((f) => /(INSERT\s+(OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+portal_info_page_(passes|candidates)\b/i.test(fs.readFileSync(f, "utf8"))).map(rel).sort();
  check("portal_info_page_passes / _candidates are written only by backend/src/infoPages.ts",
    JSON.stringify(writers) === JSON.stringify(["backend/src/infoPages.ts"]), JSON.stringify(writers));
  // THE SINGLE WRITER (proposal §2): every production file in the repo — backend, portal-bot, shared,
  // scripts, tools, the frontend and the root scripts — is scanned for the pass table. It is named
  // only by its migration and by infoPages.ts; there it is CREATED by exactly one statement inside
  // verifyInfoPageCandidate (a person's verify), never updated or replaced, and deleted by exactly
  // one statement inside removeInfoPagePass (every withdrawal). A recipe save, a KB import, research,
  // a correction or a migration cannot create authority for this click.
  const anyCode = (dir: string, out: string[] = []): string[] => {
    if (!fs.existsSync(dir)) return out;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".") || e.name === "data") continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) anyCode(p, out); else if (/\.(ts|mts|js|mjs|cjs)$/.test(e.name)) out.push(p);
    }
    return out;
  };
  const rootScripts = fs.readdirSync(root).filter((n) => /\.(ts|mts|js|mjs)$/.test(n)).map((n) => path.join(root, n));
  const everything = [...["shared/src", "portal-bot/src", "backend/src", "scripts", "tools", "frontend"].flatMap((d) => anyCode(path.join(root, d))), ...rootScripts]
    .filter((f) => !/\.test\.ts$|\.smoke\.ts$/.test(f));
  const naming = everything.filter((f) => /portal_info_page_passes/.test(fs.readFileSync(f, "utf8"))).map(rel).sort();
  check("the pass table is named only by its migration (db.ts) and by backend/src/infoPages.ts",
    JSON.stringify(naming) === JSON.stringify(["backend/src/db.ts", "backend/src/infoPages.ts"]), JSON.stringify(naming));
  const infoSrc = fs.readFileSync(path.join(root, "backend/src/infoPages.ts"), "utf8");
  const fnBody = (name: string): string => {
    const at = infoSrc.indexOf(`function ${name}(`);
    if (at < 0) return "";
    const next = infoSrc.slice(at + 10).search(/\n(export )?(async )?function /);
    return next < 0 ? infoSrc.slice(at) : infoSrc.slice(at, at + 10 + next);
  };
  const inserts = infoSrc.match(/INSERT\s+(OR\s+\w+\s+)?INTO\s+portal_info_page_passes\b/gi) ?? [];
  check("ONE create: exactly one INSERT INTO portal_info_page_passes, inside verifyInfoPageCandidate",
    inserts.length === 1 && /INSERT\s+INTO\s+portal_info_page_passes\b/i.test(fnBody("verifyInfoPageCandidate")), `${inserts.length} insert(s)`);
  check("NO update, NO replace of a pass, anywhere", !everything.some((f) => /(UPDATE|REPLACE\s+INTO)\s+portal_info_page_passes\b/i.test(fs.readFileSync(f, "utf8"))));
  const deletes = infoSrc.match(/DELETE\s+FROM\s+portal_info_page_passes\b/gi) ?? [];
  check("ONE delete: exactly one DELETE FROM portal_info_page_passes, inside removeInfoPagePass (every withdrawal)",
    deletes.length === 1 && /DELETE\s+FROM\s+portal_info_page_passes\b/i.test(fnBody("removeInfoPagePass")), `${deletes.length} delete(s)`);
  check("the db.ts migration only CREATEs the pass table (no row is written by a migration)",
    !/(INSERT\s+(OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+portal_info_page_passes\b/i.test(fs.readFileSync(path.join(root, "backend/src/db.ts"), "utf8")));
  // ROUND 2 — THE LEARN LEDGER AND THE ALLOWANCE ARE AUTHORITY TOO: a forged "learn ended clean" row
  // would turn a learn that entered data into one that did not; a forged allowance would lift a
  // project's progress; a deleted "passed" row would admit the same project again. Each action is
  // NAMED only in backend/src/infoPages.ts (once: its constant), WRITTEN only by its one function,
  // and audit_logs is written only by audit.ts's addAuditLog (never with an action a body chose).
  const ledger: Array<[string, string, string]> = [
    ["portal.info_page_learn_started", "ACT_LEARN_STARTED", "recordInfoPageLearnStart"],
    ["portal.info_page_learn_clean", "ACT_LEARN_CLEAN", "recordInfoPageLearnClean"],
    // Round 5: a use is RESERVED at the admission itself — the reservation is the one writer (a use
    // reported without one is recorded through it too, never by a second write).
    ["portal.info_page_passed", "ACT_PASSED", "reserveInfoPagePassUse"],
    ["portal.info_page_held_verified", "ACT_HELD_VERIFIED", "recordInfoPageHeldVerified"],
    ["portal.info_page_pass_allowed_again", "ACT_ALLOWED_AGAIN", "allowInfoPagePassOnceMore"],
    // Round 3: the may-have-filed warning (evidence) — one writer: the after-click incident.
    ["portal.info_page_may_have_filed", "ACT_MAY_HAVE_FILED", "recordInfoPagePassIncidents"],
    // Round 4: a deleted project's uses, kept for the expiry count — one writer: the project deletion.
    ["portal.info_page_pass_use_retained", "ACT_USE_RETAINED", "deleteProjectInfoPages"],
    // #279: the automatic pass — recorded only at its admission, switched off only by its one writer
    // (an incident or a named person), re-enabled only by a named person.
    ["portal.info_page_auto_passed", "ACT_AUTO_PASSED", "reserveInfoPageAutoPass"],
    ["portal.info_page_auto_pass_off", "ACT_AUTO_OFF", "switchInfoPageAutoPassOff"],
    ["portal.info_page_auto_pass_reenabled", "ACT_AUTO_ON", "reenableInfoPageAutoPass"],
  ];
  for (const [literal, constant, writer] of ledger) {
    const namers = everything.filter((f) => fs.readFileSync(f, "utf8").includes(literal)).map(rel).sort();
    const times = infoSrc.split(literal).length - 1;
    check(`round 2: "${literal}" is named only by backend/src/infoPages.ts, once (its constant ${constant})`,
      JSON.stringify(namers) === JSON.stringify(["backend/src/infoPages.ts"]) && times === 1 && new RegExp(`const ${constant} = "${literal.replace(/\./g, "\\.")}"`).test(infoSrc),
      JSON.stringify({ namers, times }));
    const writes = infoSrc.match(new RegExp(`addAuditLog\\([^;]*\\b${constant}\\b`, "g")) ?? [];
    check(`round 2: ${constant} is written by exactly one addAuditLog, inside ${writer}`,
      writes.length === 1 && new RegExp(`addAuditLog\\([^;]*\\b${constant}\\b`).test(fnBody(writer)), `${writes.length} write(s)`);
  }
  const auditWriters = everything.filter((f) => /INSERT\s+(OR\s+\w+\s+)?INTO\s+audit_logs\b/i.test(fs.readFileSync(f, "utf8"))).map(rel).sort();
  check("round 2: audit_logs is written only by backend/src/audit.ts (addAuditLog)", JSON.stringify(auditWriters) === JSON.stringify(["backend/src/audit.ts"]), JSON.stringify(auditWriters));
  // THE BOT RECEIVES PASSES ONLY AS INPUT, from the one effective-row predicate: liveInfoPagePasses
  // is read only by autoLearn (the learn's input) and infoPages itself; the learner keeps only its
  // frozen options copy, never anything from recipe steps.
  const liveReaders = everything.filter((f) => /liveInfoPagePasses\(/.test(fs.readFileSync(f, "utf8"))).map(rel).sort();
  check("liveInfoPagePasses is read only by backend/src/autoLearn.ts (the learn's input) and infoPages.ts",
    JSON.stringify(liveReaders) === JSON.stringify(["backend/src/autoLearn.ts", "backend/src/infoPages.ts"]), JSON.stringify(liveReaders));
  const learnerSrc = fs.readFileSync(path.join(root, "portal-bot/src/adapters/autoLearnAdapter.ts"), "utf8");
  const assigns = learnerSrc.match(/this\.infoPagePasses\s*=[^=][^;]*;/g) ?? [];
  check("the learner's verified pages come ONLY from its options (frozen at construction), never from a recipe step",
    assigns.length === 1 && /options\.infoPagePasses/.test(assigns[0]) && !/step\w*\.(infoPage|verifiedInfoPage)/.test(learnerSrc), JSON.stringify(assigns));
  const learner = fs.readFileSync(path.join(root, "portal-bot/src/adapters/autoLearnAdapter.ts"), "utf8");
  check("the learner opens an information-page pass at exactly one place", (learner.match(/\.openInfoPagePass\(/g) ?? []).length === 1);
  // ROUND 3: the proof hold is lifted at exactly one place — noteInfoPageProof, after the shared
  // predicate (infoPageProofStepRefusals) found a step bound to this job's own data.
  const lifts = learner.match(/\.infoPageProofGiven\(/g) ?? [];
  const noteAt = learner.indexOf("private noteInfoPageProof(");
  const noteBody = noteAt < 0 ? "" : learner.slice(noteAt, learner.indexOf("private infoProofStepOf(", noteAt));
  check("round 3: the learner lifts the proof-of-progress hold at exactly one place, after the shared proof predicate",
    lifts.length === 1 && /infoPageProofStepRefusals\(/.test(noteBody) && /\.infoPageProofGiven\(/.test(noteBody), `${lifts.length} lift(s)`);
  const replay = fs.readFileSync(path.join(root, "portal-bot/src/adapters/recipeAdapter.ts"), "utf8");
  // #279 (owner ruling 2026-11-24, "1 is yes"): replay opens the door at exactly ONE place, only the
  // AUTOMATIC slot — never a person's verified page (a literal `entries: []`, no person's reservation).
  const replayOpens = replay.match(/\.openInfoPagePass\([^)]*\)/g) ?? [];
  check("replay opens an information-page pass at exactly one place, the automatic one only: entries: [] and no person's reservation",
    replayOpens.length === 1 && /entries: \[\]/.test(replayOpens[0]) && /auto:/.test(replayOpens[0]) && !/reserve\b/.test(replayOpens[0]), JSON.stringify(replayOpens));
  // Helm's review of #369 (S6): the stand-in's "no reading" reaches the learner through two forwards
  // the backend test's stubbed learner never crosses — each is pinned here, and the learner fails
  // closed (unavailable) when either is dropped.
  const backendLearn = fs.readFileSync(path.join(root, "backend/src/autoLearn.ts"), "utf8");
  const runnerIndex = fs.readFileSync(path.join(root, "portal-bot/src/index.ts"), "utf8");
  const adapterSrc = fs.readFileSync(path.join(root, "portal-bot/src/adapters/autoLearnAdapter.ts"), "utf8");
  check("#366 S6: the backend forwards the stand-in's flag to the learner (infoPagePassUnavailable: infoPageInput.unavailable)",
    /infoPagePassUnavailable:\s*infoPageInput\.unavailable/.test(backendLearn));
  check("#366 S6: the runner passes it into the AutoLearnAdapter (infoPagePassUnavailable: input.infoPagePassUnavailable)",
    /new AutoLearnAdapter\([^;]*infoPagePassUnavailable:\s*input\.infoPagePassUnavailable/.test(runnerIndex));
  check("#366 S6: the learner is unavailable unless told otherwise (only an explicit false opens a pass or a card)",
    /this\.infoPagePassUnavailable = options\.infoPagePassUnavailable !== false;/.test(adapterSrc));
  // #279: replay lifts the proof-of-progress hold at exactly one place too, after the same shared
  // proof predicate (proveInfoAutoPage).
  const replayLifts = replay.match(/\.infoPageProofGiven\(/g) ?? [];
  const proveAt = replay.indexOf("private async proveInfoAutoPage(");
  const proveBody = proveAt < 0 ? "" : replay.slice(proveAt, replay.indexOf("private infoAutoApprovedClickRefusal(", proveAt));
  check("round 3 / #279: replay lifts the proof hold at exactly one place, after the shared proof predicate",
    replayLifts.length === 1 && /infoPageProofStepRefusals\(/.test(proveBody) && /\.infoPageProofGiven\(/.test(proveBody), `${replayLifts.length} lift(s)`);
  const infoFiles = files.filter((f) => /infoPage/i.test(fs.readFileSync(f, "utf8")) && /allowApprovedFiling/.test(fs.readFileSync(f, "utf8")))
    .filter((f) => !/filingBackstop\.ts$|recipeAdapter\.ts$/.test(f)).map(rel);
  check("no info-page code path calls allowApprovedFiling", infoFiles.length === 0, JSON.stringify(infoFiles));
}

if (failures) { console.error(`\n${failures}/${total} infoPagePass.test check(s) FAILED.`); process.exit(1); }
console.log(`\nAll ${total}/${total} infoPagePass.test checks passed.`);
process.exit(0);
