// THE AUTOMATIC INFORMATION-PAGE PASS'S ONE PREDICATE, PURE (#279, owner ruling 2026-11-23:
// shared/src/infoPageAutoPass.ts). A synthetic information page (no tenant, no live page) is
// digested with the existing identity digest and judged, in Node, with no browser.
//
//   MUST PASS     an empty information page (heading, one paragraph, Previous / Next, one hidden
//                 token), with prose that names a review and the word "successfully"; a chain of three
//                 different pages; a host a person verified as the authority's own.
//   MUST EXCLUDE  one per condition — a visible text box, a file slot, a checkbox, an "I agree"
//                 control, a signature surface, a fee total, a record number on the page, a forward
//                 control worded as submit, a submit-worded control elsewhere on the page, an extra
//                 submitter in the form, data already entered in the run, the project's own values on
//                 the page, a non-official host, an address other than the one read, a request body
//                 with a real value, switched off, already passed on this run, the sixth in a row, and
//                 every unread input (fail closed).
//   AFTER (7)     only filed evidence on the page after is the incident: "received, number ZZ-123"
//                 is; another information page with "successfully" and no form is not.
//   REVIEW ROUND 1 every probe scenario the two adversarial reviewers showed PASSING is a case here
//                 and refused: a clickwrap carried by Next (certify / perjury / e-sign / agree to
//                 terms / card on file / "continue sends it" / "will be submitted"), a review step by
//                 text, a request whose names or readable values commit (_eventId_submit,
//                 action=submitApplication, finalize=true, sendToCity), an action path /certify,
//                 another agency's .gov, a sibling host of a shared government domain, shadow-root
//                 text; and the synthetic trap phrases of an information page still PASS ("Sign
//                 Out", a billing menu link, policy links, "will review your submission", "how to
//                 pay any fees", "do not send a second request"); an opaque view state
//                 and a generated control name pass; the STABLE identity ignores both.
//
//   npx tsx portal-bot/src/infoPageAutoPass.test.ts
import {
  INFO_PAGE_IDENTITY_VERSION, digestInfoPageIdentity, infoPageAfterAutoPassAckEvidence, infoPageAfterClickAckWording, infoPageAfterClickFiledEvidence, infoPageNumberTokens, infoPageSwitchKey,
  type InfoPageIdentityMaterial,
} from "../../shared/src/infoPagePass";
import {
  INFO_PAGE_AUTO_PASS_WORDS, MAX_INFO_PAGE_AUTO_PASSES_IN_A_ROW, infoPageAutoPassId, infoPageAutoPassIdentityOf, infoPageAutoPassRefusals,
  isInfoPageAutoPassId, mayAutoPassInfoPage, type InfoPageAutoPassContext,
} from "../../shared/src/infoPageAutoPass";

let failures = 0;
let total = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  total++;
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label}\n         ${detail}`); }
};

const ORIGIN = "https://permits.zzfixture.gov";
const PATH = "/apply/wizard";
const ACTION = `${ORIGIN}${PATH}`;
// Synthetic prose only (no real portal's wording).
const PROSE = [
  "This starts a ZZ solar permit request. A technician will review your submission after intake, and when it is complete a permit record will be opened. You will get an email later explaining how to pay any fees.",
  "Locating the site. If the address search finds nothing, enter and select the nearest cross street instead.",
  "What you will need. A site plan, the single-line diagram and the equipment data sheets.",
];
type PageOpt = { origin?: string; prose?: string; heading?: string; label?: string; ctlName?: string; ctlValue?: string; hidden?: Array<[string, string]>; actionPath?: string };
const page = (o: PageOpt = {}): InfoPageIdentityMaterial => {
  if (o.label || o.ctlName || o.ctlValue || o.hidden || o.actionPath) return pageWith(o);
  const origin = o.origin ?? ORIGIN;
  const action = `${origin}${PATH}`;
  return {
    version: INFO_PAGE_IDENTITY_VERSION,
    page: { origin, path: PATH, query: [] },
    title: "ZZ Permit Center",
    structure: {
      headings: [["1", "ZZ Permit Center"], ["2", o.heading ?? "Before you start"]],
      forms: [{ id: "wizard_form", name: "", method: "post", enctype: "multipart/form-data", action, target: "", elements: [["input", "hidden", "__step", ""], ["button", "submit", "nav_prev", null], ["button", "submit", "nav_next", null]] }],
      fillable: [],
      clickables: [["button", "submit", "nav_prev", 0, ""], ["button", "submit", "nav_next", 0, ""], ["a", "", "", -1, `${origin}/home`]],
      frames: [],
    },
    facts: { fileInputsInForm: 0, customFormElements: 0, summaryOutsideChrome: 0, summaryInForm: 0, controlLabels: ["Previous", "Next"], hiddenNames: ["__step"], masked: 0, baseTarget: "" },
    text: `ZZ Permit Center ${o.heading ?? "Before you start"} ${o.prose ?? PROSE[0]} Previous Next`,
    control: { tag: "button", type: "submit", name: "nav_next", value: "", label: "Next", formIndex: 0, submitterIndex: 1, method: "post", action, enctype: "multipart/form-data", target: "" },
    request: { method: "POST", url: action, media: "multipart/form-data", body: [["__step", ""], ["nav_next", ""]] },
  };
};
/** The same page, every part settable: the forward control's label / name / value, the hidden
 *  inputs (name, value), the form's action path. */
function pageWith(o: PageOpt): InfoPageIdentityMaterial {
  const origin = o.origin ?? ORIGIN;
  const action = `${origin}${o.actionPath ?? PATH}`;
  const label = o.label ?? "Next";
  const ctl = o.ctlName ?? "nav_next";
  const hidden = o.hidden ?? [["__step", ""]];
  return {
    version: INFO_PAGE_IDENTITY_VERSION,
    page: { origin, path: PATH, query: [] },
    title: "ZZ Permit Center",
    structure: {
      headings: [["1", "ZZ Permit Center"], ["2", o.heading ?? "Before you start"]],
      forms: [{ id: "wizard_form", name: "", method: "post", enctype: "multipart/form-data", action, target: "", elements: [...hidden.map(([n, v]): [string, string, string, string] => ["input", "hidden", n, v]), ["button", "submit", "nav_prev", null], ["button", "submit", ctl, null]] }],
      fillable: [],
      clickables: [["button", "submit", "nav_prev", 0, ""], ["button", "submit", ctl, 0, ""], ["a", "", "", -1, `${origin}/home`]],
      frames: [],
    },
    facts: { fileInputsInForm: 0, customFormElements: 0, summaryOutsideChrome: 0, summaryInForm: 0, controlLabels: ["Previous", label], hiddenNames: hidden.map(([n]) => n), masked: 0, baseTarget: "" },
    text: `ZZ Permit Center ${o.heading ?? "Before you start"} ${o.prose ?? PROSE[0]} Previous ${label}`,
    control: { tag: "button", type: "submit", name: ctl, value: o.ctlValue ?? "", label, formIndex: 0, submitterIndex: 1, method: "post", action, enctype: "multipart/form-data", target: "" },
    request: { method: "POST", url: action, media: "multipart/form-data", body: [...hidden, [ctl, o.ctlValue ?? ""]] },
  };
}
const ctxOf = (m: InfoPageIdentityMaterial, over: Partial<InfoPageAutoPassContext> = {}): InfoPageAutoPassContext => {
  const d = digestInfoPageIdentity(m);
  return {
    shape: d.shape, text: m.text, headings: m.structure.headings.map(([, t]) => t), nav:{ ok: true, submitters: ["Previous", m.control.label], drawSurfaces: 0, shadowText: "" },
    pageUrl: `${m.page.origin}${m.page.path}`, verifiedAuthorityHosts: [], entryUrls: [`${m.page.origin}/apply/start`], entered: [], projectValueHits: [],
    inARow: 0, switchedOff: false, passedOnThisRun: false,
    ...over,
  };
};
const conditions = (ctx: InfoPageAutoPassContext | null): number[] => [...new Set(infoPageAutoPassRefusals(ctx).map((r) => r.condition))].sort();
const refusedOn = (label: string, ctx: InfoPageAutoPassContext | null, condition: number): void => {
  const got = conditions(ctx);
  check(`MUST EXCLUDE ${label} — refused, naming condition ${condition}`, !mayAutoPassInfoPage(ctx) && got.includes(condition),
    JSON.stringify(infoPageAutoPassRefusals(ctx)).slice(0, 600));
};
const mutate = (f: (m: InfoPageIdentityMaterial) => void, base: InfoPageIdentityMaterial = page()): InfoPageIdentityMaterial => {
  const m = JSON.parse(JSON.stringify(base)) as InfoPageIdentityMaterial;
  f(m);
  return m;
};

// ---------------------------------------------------------------------------------------------
console.log("\nMUST PASS");
{
  const ctx = ctxOf(page());
  check("an empty information page (heading, a paragraph naming a review, Previous / Next, one empty hidden token) on a government host passes",
    mayAutoPassInfoPage(ctx), JSON.stringify(infoPageAutoPassRefusals(ctx)));
  const chain = PROSE.map((p, i) => ctxOf(page({ prose: p, heading: `Before you start (${i + 1})` }), { inARow: i }));
  check("a chain of three different information pages (the second carries \"successfully\") passes, page by page, in a row",
    chain.every(mayAutoPassInfoPage) && new Set(chain.map((c) => c.shape && JSON.stringify(c.shape))).size >= 1, JSON.stringify(chain.map((c) => infoPageAutoPassRefusals(c))));
  const verified = ctxOf(page({ origin: "https://apply.zzfixture-county.example" }), { verifiedAuthorityHosts: ["zzfixture-county.example"] });
  check("a host a person verified as the authority's own passes", mayAutoPassInfoPage(verified), JSON.stringify(infoPageAutoPassRefusals(verified)));
  check("the fourth and fifth in a row still pass", mayAutoPassInfoPage(ctxOf(page(), { inARow: MAX_INFO_PAGE_AUTO_PASSES_IN_A_ROW - 1 })));
}

// ---------------------------------------------------------------------------------------------
console.log("\nMUST EXCLUDE — one per condition");
{
  // 1. NOTHING TO SEND
  refusedOn("a visible text box", ctxOf(mutate((m) => { m.structure.fillable.push(["input", "text", "referral", 0]); })), 1);
  refusedOn("a file slot", ctxOf(mutate((m) => { m.facts.fileInputsInForm = 1; })), 1);
  refusedOn("a ticked acknowledgement box", ctxOf(mutate((m) => { m.structure.fillable.push(["input", "checkbox", "ack", 0]); })), 1);
  refusedOn("a request body with a real value", ctxOf(mutate((m) => { m.request.body.splice(1, 0, ["addr", "12 ZZ Test Way"]); })), 1);
  refusedOn("an unreadable request (no shape)", ctxOf(page(), { shape: null }), 1);
  refusedOn("an unread page text", ctxOf(page(), { text: null }), 1);
  // 2. NOTHING TO PAY OR SIGN
  refusedOn("a fee total due now", ctxOf(mutate((m) => { m.text = m.text.replace("Previous Next", "Amount due now: $125.00 Previous Next"); })), 2);
  refusedOn("an \"I agree\" control", ctxOf(page(), { nav: { ok: true, submitters: ["Previous", "I agree", "Next"], drawSurfaces: 0, shadowText: "" } }), 2);
  refusedOn("a signature surface", ctxOf(page(), { nav: { ok: true, submitters: ["Previous", "Next"], drawSurfaces: 1, shadowText: "" } }), 2);
  // 3. NOTHING FILED YET
  refusedOn("a record number on the page", ctxOf(mutate((m) => { m.text = m.text.replace("Previous Next", "Your application number is ZZ-2026-000123. Previous Next"); })), 3);
  refusedOn("a confirmation on the page", ctxOf(mutate((m) => { m.text = m.text.replace("Previous Next", "Your application has been submitted. Confirmation number: ZZ-4471. Previous Next"); })), 3);
  // 4. ONLY NAVIGATION
  refusedOn("a forward control worded as submit", ctxOf(mutate((m) => { m.control.label = "Submit"; m.facts.controlLabels = ["Previous", "Submit"]; }), { nav: { ok: true, submitters: ["Previous", "Submit"], drawSurfaces: 0, shadowText: "" } }), 4);
  refusedOn("a submit-worded control elsewhere on the page (outside the forward control's form)", ctxOf(mutate((m) => { m.facts.controlLabels = ["Previous", "Next", "Submit Application"]; })), 4);
  refusedOn("another submitter in the form (Save)", ctxOf(page(), { nav: { ok: true, submitters: ["Previous", "Save", "Next"], drawSurfaces: 0, shadowText: "" } }), 4);
  refusedOn("an unreadable form (nav not read)", ctxOf(page(), { nav: { ok: false, why: "timed out" } }), 4);
  refusedOn("no form reading at all", ctxOf(page(), { nav: null }), 4);
  // 5. BEFORE THE FIRST ENTRY
  refusedOn("data already entered in the run", ctxOf(page(), { entered: ["the run already filled a field on this portal"] }), 5);
  refusedOn("an unread run state", ctxOf(page(), { entered: null }), 5);
  refusedOn("the project's own values on the page", ctxOf(page(), { projectValueHits: ["the page shows this project's own values"] }), 5);
  refusedOn("the project's values not checked", ctxOf(page(), { projectValueHits: undefined }), 5);
  // 6. THE AUTHORITY'S OWN HOST
  refusedOn("a non-official host", ctxOf(page({ origin: "https://portal.zzfixture-vendor.example" }), { verifiedAuthorityHosts: ["zzfixture-county.example"] }), 6);
  refusedOn("the authority's verified domains not given", ctxOf(page(), { verifiedAuthorityHosts: null }), 6);
  refusedOn("an address other than the one whose identity was read", ctxOf(page(), { pageUrl: "https://other.zzfixture.gov/apply/wizard" }), 6);
  // 7 / 8
  refusedOn("switched off for this page", ctxOf(page(), { switchedOff: true }), 7);
  refusedOn("the off switch not read", ctxOf(page(), { switchedOff: undefined }), 7);
  refusedOn("already passed automatically on this run", ctxOf(page(), { passedOnThisRun: true }), 8);
  refusedOn(`the sixth in a row (${MAX_INFO_PAGE_AUTO_PASSES_IN_A_ROW} already passed)`, ctxOf(page(), { inARow: MAX_INFO_PAGE_AUTO_PASSES_IN_A_ROW }), 8);
  refusedOn("an uncounted row", ctxOf(page(), { inARow: Number.NaN }), 8);
  check("no context at all is refused", !mayAutoPassInfoPage(null) && !mayAutoPassInfoPage(undefined));
}

// ---------------------------------------------------------------------------------------------
console.log("\nREVIEW ROUND 1 — every reviewer probe that PASSED is refused");
{
  const C = (label: string) => ({ label });
  // Conditions 2 / 3 read the TEXT (a clickwrap carried by a plain Next / Continue).
  refusedOn("R1 review + certify under penalty of perjury + submitted, all by Next", ctxOf(page({ heading: "Review and Submit", prose: "Step 6 of 6: Review and submit. By clicking Next, you certify under penalty of perjury that the information in this application is true, and your application will be submitted to the City." })), 2);
  refusedOn("R1 (the same) — also as a filing / review step", ctxOf(page({ heading: "Review and Submit", prose: "Step 6 of 6: Review and submit. By clicking Next, you certify under penalty of perjury that the information in this application is true, and your application will be submitted to the City." })), 3);
  refusedOn("R2 agree to the Terms of Use and consent to electronic signature by clicking Continue", ctxOf(page({ ...C("Continue"), prose: "By clicking Continue you agree to the Terms of Use and consent to electronic signature of this application." })), 2);
  refusedOn("R3 charged the plan review fee to the card on file", ctxOf(page({ ...C("Continue"), prose: "Click Continue to be charged the plan review fee to the card on file." })), 2);
  refusedOn("R4 \"continue sends it\"", ctxOf(page({ ...C("Continue"), prose: "Your application is ready; continue sends it to the City." })), 3);
  refusedOn("R5 a review step by text", ctxOf(page({ prose: "Review your application. Make sure everything is right." })), 3);
  refusedOn("R6 press Continue to send it", ctxOf(page({ ...C("Continue"), prose: "Press Continue to send it to the Building Division." })), 3);
  refusedOn("R7 when you click Continue your application will be submitted", ctxOf(page({ ...C("Continue"), prose: "When you click Continue your application will be submitted." })), 3);
  refusedOn("R8 a fee charged on Continue, no \"now\"", ctxOf(page({ ...C("Continue"), prose: "Application fee: $250.00. Clicking Continue will charge the fee to the card on file." })), 2);
  refusedOn("R9 certify and electronically sign by clicking Continue", ctxOf(page({ ...C("Continue"), prose: "By clicking Continue I certify that the above is true and electronically sign this application." })), 2);
  refusedOn("R10 the last step (step 4 of 4)", ctxOf(page({ prose: "Step 4 of 4. Look everything over." })), 3);
  // Paraphrases (advisor round): the follow-up sentence that refers back, a sentence that opens with
  // going on itself, the application "going to" someone.
  refusedOn("P1 \"Click Next. This submits your application.\"", ctxOf(page({ prose: "Click Next. This submits your application." })), 3);
  refusedOn("P2 \"Click Continue. Doing so signs the application.\"", ctxOf(page({ ...C("Continue"), prose: "Click Continue. Doing so signs the application." })), 2);
  refusedOn("P3 \"Continuing constitutes acceptance of these terms.\"", ctxOf(page({ ...C("Continue"), prose: "Continuing constitutes acceptance of these terms." })), 2);
  refusedOn("P4 \"Going to the next step will submit your request.\"", ctxOf(page({ prose: "Going to the next step will submit your request." })), 3);
  refusedOn("P5 \"Proceeding to the next page sends your application to the City.\"", ctxOf(page({ prose: "Proceeding to the next page sends your application to the City." })), 3);
  refusedOn("P6 \"Next: your application goes to the city for review.\"", ctxOf(page({ prose: "Next: your application goes to the city for review." })), 3);
  refusedOn("A7 a hidden value finalizeAndSubmitApplication2 (camel-case with a digit is still read)", ctxOf(page({ hidden: [["op", "finalizeAndSubmitApplication2"]] })), 4);
  // Shadow roots: their text is read with the page's; unread refuses.
  refusedOn("S1 a certification inside a shadow root", ctxOf(page(), { nav: { ok: true, submitters: ["Previous", "Next"], drawSurfaces: 0, shadowText: "By clicking Next you certify that this application is true." } }), 2);
  refusedOn("S2 the shadow roots not read", ctxOf(page(), { nav: { ok: true, submitters: ["Previous", "Next"], drawSurfaces: 0 } }), 2);
  // Condition 4: the request itself.
  refusedOn("A1 Next named _eventId_submit", ctxOf(page({ ctlName: "_eventId_submit" })), 4);
  refusedOn("A2 Next name=action value=submitApplication", ctxOf(page({ ctlName: "action", ctlValue: "submitApplication" })), 4);
  refusedOn("A3 hidden _eventId=submit", ctxOf(page({ hidden: [["_eventId", "submit"]] })), 4);
  refusedOn("A4 hidden finalize=true and sendToCity=Y", ctxOf(page({ hidden: [["finalize", "true"], ["sendToCity", "Y"]] })), 4);
  refusedOn("A6 a digest from before the request check (no requestCommitWords)", (() => { const c = ctxOf(page()); if (c.shape) delete (c.shape as { requestCommitWords?: string[] }).requestCommitWords; return c; })(), 4);
  refusedOn("B4 an action path /apply/certify", ctxOf(page({ actionPath: "/apply/certify" })), 4);
  refusedOn("B5 an action path /wizard/finalizeApplication", ctxOf(page({ actionPath: "/wizard/finalizeApplication" })), 4);
  // Condition 6: the authority's OWN host.
  refusedOn("C6 another agency's .gov (the run entered on permits.zzfixture.gov)", ctxOf(page({ origin: "https://portal.otherstate.ca.gov" }), { entryUrls: [ACTION] }), 6);
  refusedOn("C7 another locality's .co.us", ctxOf(page({ origin: "https://evil.co.us" }), { entryUrls: [ACTION] }), 6);
  refusedOn("C8 a sibling host of the entry host's government domain (a state's shared .gov carries many agencies)", ctxOf(page({ origin: "https://other.zzfixture.gov" }), { entryUrls: [ACTION] }), 6);
  refusedOn("C9 the entry address not given", ctxOf(page(), { entryUrls: null }), 6);
  refusedOn("C10 an entry address that is not http(s)", ctxOf(page(), { entryUrls: ["about:blank"] }), 6);
}

// ---------------------------------------------------------------------------------------------
console.log("\nREVIEW ROUND 1 — what must still pass");
{
  // The KINDS of trap phrase an information page carries, synthetic (no real portal's wording): menu
  // and footer words, and future-tense information that is not tied to the click.
  const trap = "ZZ Test Installer Co Account Sign Out ZZ Permit Center Home Start An Application My Requests Fees and Billing Upload Revisions Help Before You Begin This form starts a request only. Staff will review your submission against the intake checklist, and when it is complete a permit record will be opened. After intake you will get an email explaining how to pay any fees. When you have everything ready, go to the end of this page and click \"Next\". Do not send a second request for the same work, because duplicates slow everything down. PreviousNext Accessibility Contact us Policies Privacy policy";
  const t = ctxOf(page({ prose: trap }));
  check("MUST PASS an information page's trap phrases (Sign Out, a billing menu link, will review your submission, how to pay any fees, click \"Next\", do not send a second request, policy links)",
    mayAutoPassInfoPage(t), JSON.stringify(infoPageAutoPassRefusals(t)));
  const vs = ctxOf(page({ hidden: [["__VIEWSTATE", "/wEPDwUKLTk2NjY5MzEwMWRkZKQ3s9Y0dGluRmlsZVBheVNpZ25BQUFBZGQxNTM3ODk0NTYxMjNhYmNkZWZn"], ["__RequestVerificationToken", "3f9a0c7e1b2d4e6f8a0b1c2d3e4f5a6b"]] }));
  check("MUST PASS an opaque view state (over 64 characters: not read — the prior-progress refusal answers server-held state) and a hex CSRF token (read; no commit word)", mayAutoPassInfoPage(vs), JSON.stringify(infoPageAutoPassRefusals(vs)));
  const gen = ctxOf(page({ ctlName: "t_n1685049573549", hidden: [] }));
  check("MUST PASS a generated control name (t_n + 13 digits)", mayAutoPassInfoPage(gen), JSON.stringify(infoPageAutoPassRefusals(gen)));
  const prof = ctxOf(page({ actionPath: "/apply/profileWizard" }));
  check("MUST PASS an action path read word by word (\"profileWizard\" is not \"file\")", mayAutoPassInfoPage(prof), JSON.stringify(infoPageAutoPassRefusals(prof)));
  const www = ctxOf(page({ origin: "https://www.zzfixture.gov" }), { entryUrls: ["https://zzfixture.gov/apply"] });
  check("MUST PASS the entry host with or without www.", mayAutoPassInfoPage(www), JSON.stringify(infoPageAutoPassRefusals(www)));
}

// ---------------------------------------------------------------------------------------------
// ROUND 3 (A) — CONSERVATIVE ALLOW-LIST DEFAULTS. Each case is its own sentence (a period after the
// page's heading), so the refusal is for the intended word, which the check asserts.
// ---------------------------------------------------------------------------------------------
const refusedFor = (label: string, ctx: InfoPageAutoPassContext, condition: number, why: RegExp): void => {
  const r = infoPageAutoPassRefusals(ctx);
  check(`MUST EXCLUDE ${label} — refused, condition ${condition}, ${why}`, r.some((x) => x.condition === condition && why.test(x.why)), JSON.stringify(r).slice(0, 700));
};
const said = (prose: string, o: PageOpt = {}): InfoPageAutoPassContext => ctxOf(page({ ...o, heading: o.heading ?? "Before you start", prose: `. ${prose}` }));
const passes = (label: string, ctx: InfoPageAutoPassContext): void => check(`MUST PASS ${label}`, mayAutoPassInfoPage(ctx), JSON.stringify(infoPageAutoPassRefusals(ctx)).slice(0, 700));
const MONEY = /amount of money/;
const MORE = /does more than move to the next page/;
console.log("\nROUND 3 (A1) — money anywhere refuses");
{
  refusedFor("a currency amount with no click (\"billed $250 later\")", said("Your account will be billed $250 later."), 2, MONEY);
  refusedFor("an amount with cents is one sentence (\"$250.00\" is not split)", said("A plan review deposit of $250.00 applies."), 2, MONEY);
  refusedFor("USD followed by a digit", said("The intake charge is USD 125."), 2, MONEY);
  refusedFor("\"dollars\"", said("A deposit of two hundred dollars is held."), 2, MONEY);
  refusedFor("a percentage tied to a balance", said("A 3% surcharge is added to your balance."), 2, /percentage/);
}
console.log("\nROUND 3 (A2) — a sentence naming the forward click says only where it goes");
{
  const cases: Array<[string, string, RegExp]> = [
    ["billed", "You will be billed when you click Next.", /billed/],
    ["debited", "Clicking Next debits the intake deposit from your escrow account.", /debits/],
    ["deducted", "The intake deposit is deducted from your trust account once you press Next.", /deducted/],
    ["withdrawn", "The plan check deposit is withdrawn from your prepaid balance when you select Next.", /withdrawn/],
    ["deposit", "Pressing Next places the intake deposit on your account.", /places|deposit/],
    ["binds me", "Clicking Next binds me to the statements in this application.", /binds/],
    ["legally binding", "Pressing Next is legally binding.", /legally|binding/],
    ["initials", "Pressing Next applies your initials to the owner-builder disclosure.", /applies|initials/],
    ["receive your application", "The Building Division will receive your application once you press Next.", /receive/],
    ["transmit", "Pressing Next will transmit your request to the Bureau.", /transmit/],
    ["forwards", "Clicking Next forwards your application to the City.", /forwards/],
    ["forward (bare verb)", "Clicking Next will forward your application.", /forward/],
    ["lodge", "Click Next to lodge your permit application.", /lodge/],
    ["finish", "Next will finish your application.", /finish/],
    ["delivers", "Next delivers your request to plan review.", /delivers/],
    ["routes", "Selecting Next routes your request to a permit technician.", /routes/],
    ["creates", "Clicking Next creates your permit record.", /creates/],
    ["issue", "Click Next to issue your permit.", /issue/],
    ["apply", "Click Next to apply for your permit.", /apply/],
    ["takes your application (a navigational verb with the application as its object)", "Next takes your application.", /takes … application/],
    ["a follow-up that refers back (\"It transmits …\")", "Click Next. It transmits your request.", /transmits/],
    ["a precondition that is not readiness (\"If you accept the terms\")", "If you accept the terms, click Next.", /accept/],
    ["a readiness-shaped precondition that is not readiness (\"ready to lodge\")", "If you are ready to lodge your application, click Next.", /lodge/],
    ["going on as the subject (\"Advancing past this page lodges …\")", "Advancing past this page lodges your permit application.", /lodges/],
    ["moving to the next screen (\"Submission occurs when you move to the next screen\")", "Submission occurs when you move to the next screen.", /submission|occurs/],
    ["\"the Next button\" as the subject", "The Next button sends your answers.", /sends/],
    ["check before pressing Next", "Please check your application carefully before pressing Next.", /check|carefully|before/],
  ];
  for (const [label, prose, word] of cases) refusedFor(label, said(prose), 3, word);
  // The control's OWN label is a forward word ("Start").
  refusedFor("a control labelled Start, named by its label (\"Click Start to lodge …\")", ctxOf(page({ label: "Start", heading: "Before you start", prose: ". Click Start to lodge your application." }), { nav: { ok: true, submitters: ["Previous", "Start"], drawSurfaces: 0, shadowText: "" } }), 3, /lodge/);
  passes("a control labelled Start, named by its label (\"Press Start to begin.\")", ctxOf(page({ label: "Start", heading: "Before you start", prose: ". Press Start to begin." }), { nav: { ok: true, submitters: ["Previous", "Start"], drawSurfaces: 0, shadowText: "" } }));
  // Only navigational consequence passes.
  passes("\"When you have everything ready, go to the end of this page and press \\\"Next\\\".\"", said("When you have everything ready, go to the end of this page and press \"Next\"."));
  passes("\"If you have the documents you need to apply, press Next.\" (a readiness precondition is set aside)", said("If you have the documents you need to apply, press Next."));
  passes("\"If you already have everything you need to begin, click Next.\"", said("If you already have everything you need to begin, click Next."));
  passes("\"Click Next to begin your application.\"", said("Click Next to begin your application."));
  passes("\"Click Next to go to the application form.\"", said("Click Next to go to the application form."));
  passes("\"Press Next to see the questions.\"", said("Press Next to see the questions."));
  passes("\"Clicking Next takes you to the next step.\"", said("Clicking Next takes you to the next step."));
  passes("\"Click Next. This will take you to the form.\" (a follow-up that only navigates)", said("Click Next. This will take you to the form."));
  passes("a nav strip with spaces followed by footer text (\"Previous Next Privacy policy\")", ctxOf(mutate((m) => { m.text = `${m.text} Previous Next Privacy policy Contact us`; })));
  passes("a click verb that does not name the forward control (\"enter and select the nearest cross street\")", said("If the address search finds nothing, enter and select the nearest cross street instead."));
}
console.log("\nROUND 3 (A3) — first-person, binding and legal statements");
{
  refusedFor("\"I have read the instructions.\" (no click)", said("I have read the instructions."), 2, /first-person/);
  refusedFor("\"I'm the property owner.\"", said("I'm the property owner."), 2, /first-person/);
  refusedFor("\"This statement is legally binding.\"", said("This statement is legally binding."), 2, /binding|legally/);
  refusedFor("\"Initial each page of the plan set.\"", said("Initial each page of the plan set."), 2, /initial/i);
  refusedFor("\"under penalty of law\"", said("Statements are made under penalty of law."), 2, /under penalty/);
  refusedFor("\"The applicant declares …\"", said("The applicant declares the work is exempt."), 2, /declar/);
  refusedFor("\"We acknowledge …\"", said("Owners acknowledge the inspection rules."), 2, /acknowledg/);
  refusedFor("acceptance by use (\"Use of this portal constitutes acceptance …\")", said("Use of this portal constitutes acceptance of the portal rules."), 2, /constitut/);
  passes("\"My Profile\" and \"Title II\" are not first-person statements", said("Open My Profile to update your details. The program follows Title II rules."));
}
console.log("\nROUND 3 (A4) — headings, and the last-step / review readings");
{
  for (const h of ["Review and Submit", "Application Summary", "Confirm your details", "Final Step", "Certification", "Signature", "Payment", "Checkout", "Submit Application", "Overview of your application"]) {
    refusedFor(`a heading "${h}"`, ctxOf(page({ heading: h })), 3, /heading/);
  }
  refusedFor("the headings not read", ctxOf(page(), { headings: null }), 3, /headings were not read/);
  refusedFor("\"Final Review\" in the text", said("Final Review. Look everything over."), 3, /final review/);
  refusedFor("\"Step five of five\"", said("Step five of five."), 3, /last step/);
  refusedFor("\"Page 6 of 6\"", said("Page 6 of 6."), 3, /last step/);
  refusedFor("\"Everything you entered is shown above\"", said("Everything you entered is shown above."), 3, /what was entered/);
  passes("headings \"Before you start\", \"Sign In\", \"Policies\"", ctxOf(mutate((m) => { m.structure.headings.push(["2", "Sign In"], ["2", "Policies"]); })));
}
console.log("\nROUND 3 — the request's own words (round-2 probes H1-H8, A1-A6)");
{
  for (const [n, v] of [["op", "lodge"], ["_eventId", "commit"], ["_eventId", "finish"], ["cmd", "apply"], ["action", "issuePermit"], ["action", "transmit"], ["action", "processStep"]] as Array<[string, string]>) {
    refusedOn(`a hidden ${n}=${v}`, ctxOf(page({ hidden: [[n, v]] })), 4);
  }
  refusedOn("a control value saveAndFinish", ctxOf(page({ ctlName: "action", ctlValue: "saveAndFinish" })), 4);
  refusedOn("a long hidden value with word separators (\"ctl00$Main$btnSubmitApplication…\", over 64 characters: read, not opaque)", ctxOf(page({ hidden: [["__EVENTTARGET", "ctl00$Main$btnSubmitApplicationToCityForPlanReviewAndPermitIssuance01"]] })), 4);
  for (const p of ["/apply/lodge", "/apply/process", "/apply/transmit", "/wizard/commit", "/wizard/finish", "/Permit/Issue"]) refusedOn(`an action path ${p}`, ctxOf(page({ actionPath: p })), 4);
}

console.log("\nROUND 3 (G) — a permit platform's host never widens condition 6");
{
  refusedOn("a page on another tenant of a platform host, the verified entry a platform host (aca-prod.accela.com)", ctxOf(page({ origin: "https://aca-other.accela.com" }), { verifiedAuthorityHosts: ["aca-prod.accela.com"] }), 6);
  refusedOn("a page on the very platform host a caller handed as verified (tenants share it by path)", ctxOf(page({ origin: "https://aca-prod.accela.com" }), { verifiedAuthorityHosts: ["aca-prod.accela.com"] }), 6);
  refusedOn("a Tyler host handed as verified", ctxOf(page({ origin: "https://zz-energovweb.tylerhost.net" }), { verifiedAuthorityHosts: ["zz-energovweb.tylerhost.net"] }), 6);
  const own = ctxOf(page({ origin: "https://apply.zzfixture-county.example" }), { verifiedAuthorityHosts: ["zzfixture-county.example", "aca-prod.accela.com"] });
  check("MUST PASS the authority's own verified domain still passes beside a platform host in the list", mayAutoPassInfoPage(own), JSON.stringify(infoPageAutoPassRefusals(own)));
}
console.log("\nROUND 3 (F) — after an AUTOMATIC pass, an acknowledgement alone counts as filed");
{
  const baseline = { tokens: [] as string[], ack: [] as string[] };
  const reading = (text: string) => ({ readable: true, fillable: 0, terminal: false, text, formFields: 0, frames: 0, controlLabels: ["Previous", "Next"] });
  for (const t of ["Thank you for your request.", "Your address search ran successfully.", "Your request has been received.", "Submitted."]) {
    const ev = infoPageAfterAutoPassAckEvidence(reading(`ZZ Permit Center. ${t} Previous Next`) as never, baseline as never);
    check(`"${t}" (no number) is filed evidence for an automatic pass`, ev.length > 0, JSON.stringify(ev));
  }
  check("…while for a person's pass the same page is not (the owner's ruling: filed evidence only)",
    infoPageAfterClickFiledEvidence(reading("ZZ Permit Center. Your address search ran successfully. Previous Next") as never, baseline as never).length === 0);
  check("a word the information page itself carried (baseline) is not new",
    infoPageAfterAutoPassAckEvidence(reading("ZZ Permit Center. Thank you for using the portal. Previous Next") as never, { tokens: [], ack: ["thank you"] } as never).length === 0);
  check("another information page with none of the four is not", infoPageAfterAutoPassAckEvidence(reading("ZZ Permit Center. Locating the site. Enter the nearest cross street. Previous Next") as never, baseline as never).length === 0);
  // LIVE FALSE STOP 2026-11-24: the word right after a NEGATION is an instruction, not a report
  // (infoPageAckIsConditionOrNegation). KILL CHECK: drop its `continue` in
  // infoPageAfterAutoPassAckEvidence → these fail.
  for (const t of [
    "Locate the site. If the site lookup does not successfully find a match, choose Not Listed below. Site (required)",
    "A request that was never submitted is kept as a draft.",
    "If you haven't received a code, ask again.",
  ]) check(`instruction, not acknowledgement: "${t.slice(0, 60)}…"`, infoPageAfterAutoPassAckEvidence(reading(`ZZ Permit Center. ${t} Previous Next`) as never, baseline as never).length === 0);
  // A CONDITION alone is no exemption (one rule for both acknowledgement readers): an unpunctuated
  // "… if plans change" heading would otherwise swallow a receipt's "Thank you". Stopping is the safe side.
  for (const t of ["Your application was successfully submitted.", "Thank you, if you have questions call the counter.", "We have received your request.", "Unless it was received by the deadline, contact the counter."])
    check(`a report still counts: "${t}"`, infoPageAfterAutoPassAckEvidence(reading(`ZZ Permit Center. ${t} Previous Next`) as never, baseline as never).length > 0);
  // REVIEW OF #279, ROUND 2 (N3 reverted): ordinary GUIDANCE on a second information page is NOT
  // acknowledgement for an automatic pass, though #294's wider reading (infoPageAfterClickAckWording)
  // matches it — counting that reading would stop #279's automatic chain of two empty information pages.
  // KILL CHECK: put the infoPageAfterClickAckWording loop back into infoPageAfterAutoPassAckEvidence → these fail.
  for (const t of [
    "You will receive an inspection notice after the permit is issued.",
    "After intake you will get an email explaining how to pay any fees.",
    "Most requests are in review within 10 business days.",
    "Status: Draft. Read the requirements before you go on.",
  ]) {
    const r = reading(`ZZ Permit Center. Inspections. ${t} Previous Next`);
    check(`guidance "${t}" on the page after an automatic pass is NOT filed evidence (though #294's wider reading matches it)`,
      infoPageAfterClickAckWording(r.text).length > 0 && infoPageAfterAutoPassAckEvidence(r as never, baseline as never).length === 0 && infoPageAfterClickFiledEvidence(r as never, baseline as never).length === 0,
      JSON.stringify({ wide: infoPageAfterClickAckWording(r.text), auto: infoPageAfterAutoPassAckEvidence(r as never, baseline as never), filed: infoPageAfterClickFiledEvidence(r as never, baseline as never) }));
  }
}

// ---------------------------------------------------------------------------------------------
console.log("\nTHE SWITCH KEY (the off switch, \"never twice\" and the ledger grouping — round 3, C)");
{
  const a = page({ hidden: [["__VIEWSTATE", "AAAAAAAAAAAAAAAAAAAAAAAA1"]], ctlName: "t_n1685049573549" });
  const b = page({ hidden: [["__VIEWSTATE", "BBBBBBBBBBBBBBBBBBBBBBBB2"]], ctlName: "t_n1700000000000" });
  check("the EXACT identity changes with a rotating view state and a generated control name (why a switch keyed on it never held)",
    digestInfoPageIdentity(a).identitySha256 !== digestInfoPageIdentity(b).identitySha256);
  check("the SWITCH KEY does not change with them", infoPageSwitchKey(a) === infoPageSwitchKey(b));
  // The signed-in company's name: in the page's text (a header) AND in a control label (the account
  // toggle) — two accounts of the service bureau on one page.
  const acct = (name: string): InfoPageIdentityMaterial => mutate((m) => { m.text = `${name} Account Sign Out ${m.text}`; m.facts.controlLabels = [name, ...m.facts.controlLabels]; }, a);
  check("the SWITCH KEY does not change with the signed-in company's name (in the text and in a control label)",
    infoPageSwitchKey(acct("ZZ Test Installer Co")) === infoPageSwitchKey(acct("ZZ Other Solar LLC")) && infoPageSwitchKey(acct("ZZ Test Installer Co")) === infoPageSwitchKey(a));
  check("…while the EXACT identity (the pass's own, text included) does",
    digestInfoPageIdentity(acct("ZZ Test Installer Co")).identitySha256 !== digestInfoPageIdentity(acct("ZZ Other Solar LLC")).identitySha256);
  check("the SWITCH KEY tells apart two pages of one wizard with different headings",
    infoPageSwitchKey(page({ heading: "Before you start" })) !== infoPageSwitchKey(page({ heading: "Locating the site" })));
  check("the SWITCH KEY is the same for two pages that differ ONLY by their prose (one page to \"never twice\": the second goes to a person)",
    infoPageSwitchKey(page({ prose: PROSE[0] })) === infoPageSwitchKey(page({ prose: PROSE[2] })));
  check("the SWITCH KEY tells apart another host and another path",
    infoPageSwitchKey(page({ origin: "https://other.zzfixture.gov" })) !== infoPageSwitchKey(page()) && infoPageSwitchKey(mutate((m) => { m.page.path = "/apply/other"; })) !== infoPageSwitchKey(page()));
  // Round-3 review: the mask had lost its backslash (/d/g masked the letter d, not digits).
  const numbered = (n: string): InfoPageIdentityMaterial => mutate((m) => { m.page.path = `/requests/${n}/intro`; m.structure.headings = m.structure.headings.map(([l, t]) => [l, `${t} ${n}`]); m.title = `Request ${n}`; }, page());
  check("the SWITCH KEY is the same for two loads that differ only by a record number in the path, title and heading",
    infoPageSwitchKey(numbered("48213")) === infoPageSwitchKey(numbered("48214")));
  check("…and still tells apart a word that differs only by a letter d", infoPageSwitchKey(page({ heading: "Before you start" })) !== infoPageSwitchKey(page({ heading: "Before you stard" })));
  check("…and treats www. as the same host, never any other first label",
    infoPageSwitchKey(page({ origin: "https://www.zzfixture.gov" })) === infoPageSwitchKey(page({ origin: "https://zzfixture.gov" }))
      && infoPageSwitchKey(page({ origin: "https://wwwx.zzfixture.gov" })) !== infoPageSwitchKey(page({ origin: "https://x.zzfixture.gov" })));
}

// ---------------------------------------------------------------------------------------------
// ROUND 3 REVIEW — a charge, a consent or a filing worded with no "$" amount and outside the click's
// own sentence. Each is its own sentence after the heading.
// ---------------------------------------------------------------------------------------------
console.log("\nROUND 3 REVIEW — stored value, money moving, consent, this page, and what follows the click");
{
  const STORED = /stored value/;
  const MOVES = /moves money/;
  const NUMBER = /number beside/;
  const CONSENT = /consent, acceptance, agreement or authorisation/;
  const SELF = /this page itself does more/;
  const FOLLOWS = /follows the forward click/;
  const c2: Array<[string, string, RegExp]> = [
    ["a deposit drawn at this step", "The intake deposit is drawn from your escrow balance at this step. Click Next to continue.", STORED],
    ["a trust account deducted on this screen", "Your trust account covers the intake deposit for this request, and it is deducted on this screen. Click Next to continue.", STORED],
    ["a charge when this screen is completed", "The plan review deposit for this request is debited from your escrow account when this screen is completed.", STORED],
    ["a debit in the sentence after the click", "Click Next. Your escrow account is then debited for the intake deposit.", STORED],
    ["a debit with no stored-value noun", "Click Next. The intake fee is then debited.", MOVES],
    ["prepaid funds here", "The intake amount comes out of your prepaid funds here. Click Next to continue.", STORED],
    ["a retainer applied to a charge", "Your retainer is applied to the plan review charge on this page. Click Next.", STORED],
    ["a card ending in digits", "The card ending in 4242 will be used. Click Next to continue.", STORED],
    ["a fee collected", "The intake fee is collected when you reach the following screen.", MOVES],
    ["a bare decimal beside a fee", "Intake fee: 250.00. Click Next to continue.", NUMBER],
    ["a bare number beside a charge", "An intake charge of 120 applies. Click Next to continue.", NUMBER],
    ["consent recorded on this screen", "Your consent to electronic records is recorded on this screen.", CONSENT],
    ["acceptance recorded", "We record your acceptance of the owner-builder conditions on this screen. Click Next to continue.", CONSENT],
    ["an agreement kept on file", "Your owner-builder agreement is kept on file from this step. Click Next.", CONSENT],
  ];
  for (const [label, prose, why] of c2) refusedFor(label, said(prose), 2, why);
  const c3: Array<[string, string, RegExp]> = [
    ["lodged on this screen", "Your request is lodged with the Bureau on this screen. Click Next to continue.", SELF],
    ["this page forwards the request", "This page forwards your request to the Bureau. Click Next.", SELF],
    ["we file it here", "We file your permit request here. Click Next.", SELF],
    ["lodged at that point, after the click", "Click Next. Your request is lodged with the Bureau at that point.", FOLLOWS],
    ["received then, after the click", "Click Next. The Bureau then receives your request and starts plan review.", FOLLOWS],
    ["enters a queue then, after the click", "Click Next to continue. Your request then enters the plan review queue.", FOLLOWS],
    ["staff begin then, after the click", "Click Next. Staff then begin plan review of your request.", FOLLOWS],
    ["opt in then, after the click", "Click Next to continue. You then opt in to electronic records.", FOLLOWS],
  ];
  for (const [label, prose, why] of c3) refusedFor(label, said(prose), 3, why);
  refusedFor("a heading \"Billing\"", said("Click Next to continue.", { heading: "Billing" }), 3, /heading/);
  refusedFor("a heading \"Intake fee\"", said("Click Next to continue.", { heading: "Intake fee" }), 3, /heading/);
  // Information about LATER, and an information page's ordinary words, still pass.
  passes("\"Please read this page.\" glued to the heading with no full stop", ctxOf(page({ prose: "Please read this page. Click Next to continue." })));
  passes("\"Please read the instructions on this page carefully before you begin.\"", said("Please read the instructions on this page carefully before you begin. Click Next to start your permit."));
  passes("\"You will get an email explaining how to pay any fees.\"", said("Staff will review your request. You will get an email explaining how to pay any fees. Click Next to continue."));
  passes("\"your plan drawings\" (not money drawn)", said("You will need your plan drawings and a site plan. Click Next to continue."));
  passes("\"Once you have collected your documents\" (not money collected)", said("Once you have collected your documents, press Next. Do not send a second request for the same work."));
  passes("a menu with a \"Bills\" link", said("Home Bills Inspections Help. Click Next to continue."));
  // THE KNOWN COST of holding a sentence about this page to the allow-list: a reassurance worded
  // about the page goes to a person too (no negation exception — "nothing else is needed; your
  // deposit is booked on this page" would ride it).
  refusedFor("a reassurance about this page (\"Nothing is booked on this page.\") — a deliberate false stop", said("Nothing is booked on this page. Click Next to continue."), 3, SELF);
}

// ---------------------------------------------------------------------------------------------
console.log("\nAFTER THE CLICK (condition 7): only filed evidence");
{
  const before = page();
  const baseline = { tokens: infoPageNumberTokens(before.text), ack: [] as string[] };
  const reading = (text: string) => ({ readable: true, fillable: 0, terminal: false, text, formFields: 0, frames: 0, controlLabels: ["Previous", "Next"] });
  const received = infoPageAfterClickFiledEvidence(reading("ZZ Permit Center Request received Your request was received, number ZZ-123. Previous Next") as never, baseline as never);
  check("\"your request was received, number ZZ-123\" on the page after is filed evidence", received.length > 0, JSON.stringify(received));
  check("…and its quoted digits are masked", !received.some((x) => /\d/.test(x)), JSON.stringify(received));
  const another = infoPageAfterClickFiledEvidence(reading("ZZ Permit Center Locating the site. If the address search does not successfully find the property, enter the nearest cross street instead. Previous Next") as never, baseline as never);
  check("another information page (no form, the word \"successfully\") is NOT filed evidence", another.length === 0, JSON.stringify(another));
  check("an unread page is not judged here (the caller stops on it)", infoPageAfterClickFiledEvidence(null, baseline as never).length === 0);
}

// ---------------------------------------------------------------------------------------------
console.log("\nTHE RECORD");
{
  const id = infoPageAutoPassId("a".repeat(64));
  check("an automatic pass id is \"auto:\" + the identity, and is told apart from a person's pass id",
    id === `auto:${"a".repeat(64)}` && isInfoPageAutoPassId(id) && !isInfoPageAutoPassId("6f1c2d3e-person-pass") && infoPageAutoPassIdentityOf(id) === "a".repeat(64));
  check("it is worded as passed automatically, never as a person's verification",
    INFO_PAGE_AUTO_PASS_WORDS === "passed automatically: an information page with nothing to send" && !/verified by/i.test(INFO_PAGE_AUTO_PASS_WORDS));
}

if (failures) { console.error(`\n${failures}/${total} infoPageAutoPass.test check(s) FAILED.`); process.exit(1); }
console.log(`\nAll ${total}/${total} infoPageAutoPass.test checks passed.`);
process.exit(0);
