// A VERIFIED INFORMATION PAGE'S INCIDENTS, WALKED BY THE REAL LEARNER (#344, proposal §4).
//
// One synthetic DevHub-like portal (home → "Apply For A Permit" → the Solar tile → the
// "Permitting Information" page, whose Next is a multipart POST the backstop's review lockdown
// holds on main). A first walk with NO verified page is held and hands back the page as a
// candidate; the entry a person's verification of that candidate writes (the product's own builder,
// verifiedInfoPageFromCandidate) is then live for every later walk. What the portal does with the
// verified Next is chosen per walk by a cookie, so every walk passes the SAME verified page:
//
//   #279 x #294 (review blocker B1): after a PERSON'S pass, a page after that is neither a form nor
//   another information page is an INCIDENT exactly as on main e8c12060 — the verification is
//   withdrawn, so no other project re-uses it; the modes in HELD_279 below (no filed evidence on
//   them) are asserted as incidents too, never as a kept pass.
//   AFTER THE CLICK — the page the verified click leads to must read as an unfiled form. Each of
//   these is an INCIDENT: the walk stops (stopReason "info_page_incident"), the pass is reported
//   (infoPageIncidents, phase "after") for the backend to withdraw, the sticky lock is armed,
//   nothing more reaches the server, no final submit is recorded and the walk did not reach review:
//     receipt  — "Your application has been submitted. Confirmation number: …" (no field);
//     filed    — a filed status ("Your request was received") beside a search box;
//     review   — the review page (review wording, a certify box, Submit Application);
//     error    — "There was an error processing your request." beside the form;
//     same     — the same information page again (no field);
//   #279 (owner's option 1) — info2: a SECOND information page after the verified one (no form,
//   "successfully", its own Next). Not an incident: the verification is kept, the second page's Next
//   is held and the page is the candidate a person verifies; once verified, the chain walks to the form.
//     blank    — an empty page;
//   ROUND 2 (the old check passed these: "a visible field and no known filed phrase") — each a
//   receipt worded outside classifySubmissionText's vocabulary beside a search or feedback box:
//     f_receipt_miss1-4 (s1), list, reqnum, confcolon, status, iframe, feedback, paid, receiptRef,
//     confirmEdit, confirmCertify (s2), feedback2 (a two-field feedback form), newreq (a receipt
//     offering a real two-field "start another request" form: only the new number gives it away),
//     late (a form skeleton swapped for a receipt 1 s after load: the second reading catches it).
//   THE POSITIVE CONTROL — form: the real application form (two empty plain fields in the
//   SmartGuide form) beside a header search box, the footer's phone number on both pages, which the
//   planner fills with the job's street (bound): no incident, the field's own autosave passes the
//   proof hold, and the walk goes on.
//   ROUND 3 — PROOF OF PROGRESS (structural: reads no wording). Round 2's verifier's B0 / B1 shapes
//   (n1-n7, n11-n14: a whole-page WebForms receipt whose div header carries a permit lookup, a
//   short or letters-only code, a note / contact-preferences form, a lookup top bar, the account's
//   list with POST filters, a shadow-root receipt, a dialog over a real form, a span-split number)
//   are each an incident behind a real admitted pass. The PROOF-ONLY shapes (pq_*, form_nofill,
//   form_literal, form_company, autopost) pass every content rule — only the proof catches them:
//   the run must record a fill / select / check bound to THIS JOB'S own data on the page the
//   verified click led to before it leaves, ends or stops; a literal, a company constant or nothing
//   at all is no proof; and a page that posts its own form while the run is still reading it is
//   HELD by the backstop (nothing reaches the server). (Round 4's stated residual, pq_list_bound —
//   the account's list whose address filter the planner binds to the job's street — is closed in
//   round 6: see below.)
//   ROUND 4 — THE PROOF IS WHAT THE PAGE HOLDS: a bound job key counts only when its control, read
//   back just before the run leaves the page, HOLDS the job's own value (case, spaces and
//   punctuation aside) outside the page's chrome: n4_wrongval (other text typed under projectName /
//   workDescription), n5_clear (inputs that clear what is typed), g_pqaspx (the street typed into the
//   header lookup) and clientid (the company's id: never one of this job's own values) are incidents,
//   and so is pq_list_ended (the job's street held, but the walk never leaves through its advance:
//   the read-back happens only as the run leaves). pq_list_bound leaves through the filter's own
//   button with the street held: the proof is met — round 6 catches it (below).
//   ROUND 5 — r1_decimal (verification round 4's R1_decimal): a digits-only Subject turns the job's
//   bound 6.5 (acKw) into 65 — another number, never the proof: an incident. Every admitted walk's use
//   is RESERVED at the admission (reserveInfoPagePass, asked by the backstop) before it is reported.
//   ROUND 6 (Helm's review, blocker 1) — b1_autoproc / b1_newapp / b1_fetchapp: the page the verified
//   click led to sends its own POST (an auto-submit at +422 ms, a hidden second form, a fetch) while
//   the after-click reading is still running. The proof hold is armed AT THE ADMISSION, so each is
//   held (nothing reaches the server) and the walk is the incident; the pass is reported for withdrawal.
//   ROUND 6 (Helm's review, blocker 2) — A RECEIPT NEVER READS AS PROGRESS: zzc_another / zzc_more /
//   zzc_inqueue (a receipt with no number and no sent wording beside a small form the planner fills
//   with the job's values) read as an ACKNOWLEDGEMENT at the after-click reading (veto-only wording);
//   q4_noack_other / q4_noack_more carry no such wording, and SAME INTERVIEW (rule 3c: after the
//   proof, the one way off the page is its own main-frame form back to the verified request's
//   origin + path) holds their post elsewhere. pq_list_bound is caught by both. The positive control
//   (form) now posts its Next back to the interview's own endpoint, as DevHub's SmartGuide does.
//   ROUND 7 (worker-local's V6 on Helm's fixes) — AUTOPOSTBACK: V6_apb_else / V6_apb_change_else are
//   q4_noack_other with its Site Address posting its own form (oninput +150 ms / onchange) while the
//   run's fill is inside its own-write window. That window exempts the run's background writes only
//   (fetch / XHR — the positive control's autosave still passes): the DOCUMENT POST is held by the
//   proof hold, nothing reaches the server, the walk is the incident.
//   ROUND 2, AT MOST ONCE PER PROJECT — progress: the backend says this project already made progress
//   on this portal; the exact verified page is held as on main and the run names it (infoPageHeldVerified).
//   Every admitted walk reports its use AT ONCE through onInfoPagePassed.
//   BEFORE THE CLICK — the verified page itself drifted:
//     drift    — one sentence added: held exactly as on main (nothing posted), the pass reported
//                as an incident (phase "before"), the page as it is now recorded as the candidate,
//                the message names the change;
//     tileb    — the same page reached through ANOTHER permit-type tile ("Rooftop Solar Request"):
//                held, nothing posted, an incident naming the different steps.
//
// Kill checks: without the after-click check (checkInfoPageAfterClick) the receipt walk does not
// stop as an incident; with main's filingBackstop.ts no walk passes the page at all.
// #279 kill checks (each run, each red only on the info2 checks): infoPageAfterClickIsNextInformationPage
// answering false → info2 is an incident again (the owner's loop); the NEXT INFORMATION PAGE hold not
// admitting the next page's own pass → the verified chain never reaches the form; the learner not
// reading that page as an interstitial (nextInfoHere) → no candidate comes back for a person.
//
//   npx tsx portal-bot/src/adapters/infoPageIncident.dom.smoke.ts
import "../smokeArtifactDirs"; // hand-run safe: artifact dirs default to a temp folder, never data/
import http from "node:http";
import { chromium } from "playwright";
import { AutoLearnAdapter, type LearnPlanner, type LearnPlanRequest, type LearnPlanResponse } from "./autoLearnAdapter";
import { backstopFor } from "../filingBackstop";
import { infoPageJobValues, verifiedInfoPageFromCandidate, type InfoPageDigest } from "../../../shared/src/infoPagePass";
import type { InfoPageCandidateCapture, InfoPageIncident, VerifiedInfoPage } from "../../../shared/src/types";
import { bodyNamesOf } from "./infoPageFixture";

process.env.ENTRY_SETTLE_MS = "0";
process.env.PORTAL_SECTION_READY_MS = "2000";
delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;

let failures = 0;
let total = 0;
const lines: string[] = [];
const check = (label: string, ok: boolean, detail = ""): void => {
  total++;
  if (ok) lines.push(`  ok   - ${label}`);
  else { failures++; lines.push(`  FAIL - ${label}\n         ${detail.slice(0, 900)}`); }
};

// ------------------------------------------------------------------------------------------
// The portal (synthetic; the company name is a placeholder)
// ------------------------------------------------------------------------------------------
const ACCOUNT = "Placeholder Solar Co";
const SOLAR = "Solar Permit Request";
const NEXT = "t_n1685049573549";
// #279: the SECOND information page's own Next (a different submitter on the same interview endpoint).
const NEXT2 = "t_n1685049573551";
const P = "/x";
const INFO_PROSE = `<p><span>This is a permit request only.</span> A Permit Tech will review your submission for minimum submittal standards, and if met, a permit will be created. Once your permit has been deemed complete for intake, you will be provided with instructions via email for how to pay your intake fees. If you already have the information you need to apply, scroll to the bottom of the page and click "Continue". Please do not submit additional requests for the same scope of work.</p>`;
const card = (id: string, title: string, body: string): string =>
  `<div id="${id}" class="card-h card-l card"><div class="card-body"><div class="card-title">${title}</div><div class="card-text">${body}</div></div><div class="card-next"><i class="fa fa-chevron-right"></i></div></div>`;
const delegation = (map: string): string => `<script>
document.getElementById('sgControls').addEventListener('click', function (e) {
  var card = e.target.closest('.card'); if (!card) return;
  var title = card.querySelector('.card-title').textContent.replace(/\\s+/g, ' ').trim();
  location.href = (${map})(title);
});
</script>`;
const shell = (o: { title: string; content: string; nav?: string; method?: string; action?: string; enctype?: string; script?: string }): string => `<!doctype html><html><head><meta charset="utf-8"><title>Development Hub Fixture</title>
<style>body{font:14px sans-serif;margin:0} .row{display:flex} .left-section{width:200px} .right-section{flex:1}
.card{display:flex;border:1px solid #ccc;margin:8px 0;padding:8px;min-height:60px} .card-body{flex:1} .card-next{width:32px}
#navigation{display:flex;gap:12px;margin:16px 0}</style>
</head><body class="">
<div id="top-header"><div class="container-xxl d-flex"><a href="${P}/home"><img id="top-header-logo" alt="City seal"></a>
 <div id="signin-menu" class="ms-auto"><button id="signedin-menu-btn" type="button" class="dropdown-toggle" data-bs-toggle="dropdown" aria-expanded="false"><div>${ACCOUNT}</div></button></div></div></div>
<div id="sec-header"><h1>Development Hub Fixture</h1><h2>Online License &amp; Permit Services</h2></div>
<div id="main-content"><form id="smartguide_ApplyForAPermit" action="${o.action ?? `${P}/sg`}" method="${o.method ?? "POST"}"${o.enctype ? ` enctype="${o.enctype}"` : ""} class="form-content smartguide_form" accept-charset="UTF-8">
<div class="row">
 <div class="col left-section no-print"><nav class="navbar left-menu" role="navigation"><ul>
  <li class="title">Portal Fixture</li>
  <li class="item"><a href="${P}/home">DevHub Home</a></li>
  <li class="item"><a href="${P}/profile">My Profile</a></li>
  <li class="item"><a href="${P}/my-permits">My Permits &amp; Requests</a></li>
  <li class="item"><a href="${P}/fees">View or Pay Fees</a></li>
 </ul></nav></div>
 <div class="col-md-10 right-section"><div id="page-content">
  <div class="page-title auto-title">${o.title}</div>
  <div id="sgControls"><div class="row"><div class="col-flex col-md-12">${o.content}</div></div></div>
  <div id="navigation" class="d-flex ">${o.nav ?? ""}</div>
 </div></div>
</div></form></div>
<footer id="bottom-footer" role="contentinfo"><p>Questions? Call 503-000-0000.</p><ul class="menu"><li><a href="${P}/privacy">Privacy policy</a></li></ul></footer>
${o.script ?? ""}
</body></html>`;
const PREV_NEXT = `<button type="submit" name="t_p1685049573549" class="btn btn-primary">Previous</button><button type="submit" name="${NEXT}" class="btn btn-primary ms-auto ">Next</button>`;
const homePage = (): string => shell({
  title: "Welcome",
  content: [card("div_h_1", "My Permits &amp; Requests", "See the permits and requests you have filed."), card("div_h_2", "Apply For A Permit", "Start a new permit request."), card("div_h_3", "View or Pay Fees", "Fees due on your permits.")].join(""),
  script: delegation(`function (t) { return ({'Apply For A Permit':'${P}/apply','My Permits & Requests':'${P}/my-permits','View or Pay Fees':'${P}/fees'})[t] || '${P}/unknown'; }`),
});
// The tile the walk takes leads to the SAME information page whatever it is called (critique [0]:
// the page belongs to the whole Apply interview, not to one tile). The tileb walk is offered
// "Rooftop Solar Request" where the verified walk took "Solar Permit Request".
const TILE_B = "Rooftop Solar Request";
const applyPage = (mode: string): string => shell({
  title: "Apply for a Permit",
  content: [card("div_d_1", "Building Permit Request", "Residential additions, alterations, demolition."), card("div_d_2", mode === "tileb" ? TILE_B : SOLAR, "Solar Permit Requests for Residential Projects."), card("div_d_3", "Trade Permits", "Electrical, Mechanical and Plumbing.")].join(""),
  script: delegation(`function (t) { return (t === '${SOLAR}' || t === '${TILE_B}') ? '${P}/info' : '${P}/other-type'; }`),
});
const infoPage = (drift: boolean): string => shell({
  title: "Permitting Information", method: "POST", enctype: "multipart/form-data", nav: PREV_NEXT,
  content: `${INFO_PROSE}${drift ? "<p>New: intake now opens on weekdays only.</p>" : ""}`,
});
// #279 — A SECOND INFORMATION PAGE (the owner's city interview: "Permitting Information", then more
// information pages, then the form). No form by design, "successfully" in its prose, its own Previous /
// Next. It does NOT read as the review / terminal page (the owner's page did not: its refusals were the
// acknowledgement and the missing form only), so on main nothing would hold its Next — the NEXT
// INFORMATION PAGE hold does.
const INFO2_PROSE = `<p>Your permit account was set up successfully.</p><p>Before you apply, have your site plan and one-line diagram ready, then click Next.</p>`;
const infoPage2 = (): string => shell({
  title: "Before You Apply", method: "POST", enctype: "multipart/form-data", nav: PREV_NEXT.replace(`name="${NEXT}"`, `name="${NEXT2}"`), content: INFO2_PROSE,
});
const plain = (title: string, body: string): string => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
// Round 2 widgets: a search box in the page's header (its own GET form, role=search), one INSIDE the
// big SmartGuide form (an ASP.NET-style page wraps everything in one POST form), a feedback box in
// the main content, and the real form's two empty plain fields.
const HEADER_SEARCH = `<header id="site-header"><form action="${P}/search" method="get" role="search"><label for="q">Search permits</label> <input id="q" name="q" type="search" placeholder="Search"></form></header>`;
const IN_FORM_SEARCH = `<div class="site-search"><input type="text" name="ctl00$SearchText" placeholder="Search permits" aria-label="Search permits"></div>`;
const FEEDBACK_BOX = `<div class="form-group"><label for="fb">Tell us how we did</label><textarea id="fb" name="feedback"></textarea></div>`;
const TWO_FIELDS = `<div class="form-group"><label for="addr">Site Address</label><input id="addr" name="addr" type="text"></div><div class="form-group"><label for="unit">Unit / Suite</label><input id="unit" name="unit" type="text"></div>`;
// Round 3: the real form whose fields autosave on change (the run's own write passes the proof hold).
const TWO_FIELDS_AUTOSAVE = TWO_FIELDS.replace(/<input id="(addr|unit)" name="(addr|unit)" type="text">/g,
  `<input id="$1" name="$2" type="text" onchange="fetch('${P}/autosave', { method: 'POST', body: 'f=$2' })">`);
const NEXT_SG2 = `<button type="submit" name="t_n2" formaction="${P}/sg2" class="btn btn-primary ms-auto">Next</button>`;
// Q4: the interview's next step posts back to the interview's own endpoint (DevHub's SmartGuide posts
// every step to its own sfjsp) — the positive control's Next.
const NEXT_SG_STEP = `<button type="submit" name="t_n2" class="btn btn-primary ms-auto">Next</button>`;
// Round 2's verifier's shapes (round 3 pins them). ASP.NET WebForms: ONE whole-page POST form; the
// header is a <div id="header"> (no landmark) carrying a permit LOOKUP.
const aspx = (title: string, receiptHtml: string, extra = ""): string => plain(title, `<form method="post" action="${P}/Receipt.aspx" id="aspnetForm">
<div id="header" class="site-header"><div class="logo">City Development Services</div>
 <div class="lookup"><label for="ctl00_txtPermitNo">Permit #</label> <input name="ctl00$txtPermitNo" type="text" id="ctl00_txtPermitNo"> <label for="ctl00_txtAddr">Address</label> <input name="ctl00$txtAddr" type="text" id="ctl00_txtAddr"> <input type="submit" name="ctl00$btnFind" value="Find" id="ctl00_btnFind"></div>
</div>
<div id="content">${receiptHtml}${extra}</div>
<div id="footer" class="site-footer">City Development Services &middot; Privacy</div>
</form>`);
const EMAIL_COPY = `<p><label for="ctl00_txtEmailCopy">Email me a copy</label> <input name="ctl00$txtEmailCopy" type="email" id="ctl00_txtEmailCopy"> <input type="submit" name="ctl00$btnEmail" value="Email receipt" id="ctl00_btnEmail"></p>`;
const NOTE_FORM = `<h2>Add a note for the Permit Tech</h2><form method="post" action="${P}/notes"><label for="subj">Subject</label> <input id="subj" name="subject" type="text"><br><label for="msg">Message</label> <textarea id="msg" name="message"></textarea><br><button type="submit">Add note</button></form>`;
const NOTE_FORM_DIGITS = NOTE_FORM.replace(`<input id="subj" name="subject" type="text">`, `<input id="subj" name="subject" type="text" oninput="this.value = this.value.replace(/[^0-9]/g, '')">`);
const PREFS_FORM =`<form method="post" action="${P}/prefs"><p>How should we reach you about it?</p><label for="ph">Phone</label> <input id="ph" name="phone" type="tel"> <label for="em">Email</label> <input id="em" name="email" type="email"> <button type="submit">Save</button></form>`;
const LIST_PAGE = (): string => plain("My Permits & Requests", `<div class="content"><h1>My Permits &amp; Requests</h1>
<form method="post" action="${P}/my-permits"><label for="st">Status</label> <select id="st" name="ddlStatus"><option value="">All</option><option value="sub">Submitted</option></select> <label for="fa">Address</label> <input id="fa" name="txtAddress" type="text"> <button type="submit">Filter</button></form>
<table><thead><tr><th>Request</th><th>Type</th><th>Status</th><th>Date</th></tr></thead><tbody><tr><td>4471</td><td>${SOLAR}</td><td>Submitted</td><td>10/16/2026</td></tr></tbody></table></div>`);
/** A page in the SmartGuide shell (its POST form wraps the content), with an optional header. */
const receipt = (title: string, body: string, inForm = "", header = "", nav = ""): string => {
  const html = shell({ title, content: `${body}${inForm}`, nav });
  return header ? html.replace("<body class=\"\">", `<body class="">${header}`) : html;
};
// q4_noack_other's Site Address as it is; the V6 AutoPostBack shapes swap it for one that posts its form.
const APB_PLAIN_ADDR = `<input id="aa" name="addr" type="text">`;
const AFTER: Record<string, () => string> = {
  receipt: () => plain("Request Received", `<h1>Request received</h1><p>Your application has been submitted. Confirmation number: PR-2026-00042.</p>`),
  filed: () => plain("My Requests", `<h1>My Requests</h1><form action="${P}/search" method="get"><label for="q">Search</label><input id="q" name="q" type="text"></form><p>Your request was received and is with a Permit Tech.</p>`),
  review: () => shell({
    title: "Review Your Application", action: `${P}/file`,
    content: `<p>Please review your application before submitting.</p><dl><dt>Permit Type</dt><dd>${SOLAR}</dd></dl>
      <div class="form-check"><input type="checkbox" id="cert" name="cert"><label for="cert">I certify that the information above is true and correct.</label></div>`,
    nav: `<button type="submit" name="t_s2" class="btn btn-primary ms-auto">Submit Application</button>`,
  }),
  error: () => shell({ title: "Project Information", method: "GET", action: `${P}/sg2`, content: `<p class="alert">There was an error processing your request.</p><div class="form-group"><label for="addr">Site Address</label><input id="addr" name="addr" type="text"></div>`, nav: PREV_NEXT }),
  same: () => infoPage(false),
  info2: () => infoPage2(),
  blank: () => `<!doctype html><html><head><title></title></head><body></body></html>`,
  // ROUND 2 — every after-click shape the round-1 verifiers found PASSING the old check ("a visible
  // field and no known filed phrase"): a receipt worded outside classifySubmissionText's vocabulary
  // beside a search box or a feedback box. Each must now be an incident.
  f_receipt_miss1: () => receipt("Request Received", `<p>Your solar permit request has been created and sent to a Permit Tech for intake. Request 26-104233-000-00-PR.</p>`, IN_FORM_SEARCH),
  f_receipt_miss2: () => receipt("Thank You", `<p>We've got your permit request. A Permit Tech will contact you by email.</p>`, "", HEADER_SEARCH),
  f_receipt_miss3: () => receipt("Request Sent", `<p>Your request was sent to the City on 10/16/2026.</p>`, FEEDBACK_BOX),
  f_receipt_miss4: () => receipt("In The Queue", `<p>Intake request #A-26-0042 is now in the queue.</p>`, "", HEADER_SEARCH),
  list: () => receipt("My Permits &amp; Requests", `<table><tr><th>Number</th><th>Type</th><th>Status</th></tr><tr><td>26-104455-RS</td><td>${SOLAR}</td><td>Submitted</td></tr></table>`, "", HEADER_SEARCH),
  reqnum: () => receipt("Request Received", `<p>We have received your request. Your request number is 26-104455-RS.</p>`, "", HEADER_SEARCH),
  confcolon: () => receipt("Done", `<p>Confirmation: PR-2026-00042</p>`, "", HEADER_SEARCH),
  status: () => receipt("Your Request", `<p>Status: Submitted</p>`, "", HEADER_SEARCH),
  iframe: () => receipt("Your Request", `<iframe title="receipt" style="width:600px;height:200px;border:0" srcdoc="&lt;p&gt;Your solar permit request has been created. Request 26-104233.&lt;/p&gt;"></iframe>`, "", HEADER_SEARCH),
  feedback: () => receipt("Complete", `<p>Thank you! Your request is complete.</p>`, FEEDBACK_BOX),
  feedback2: () => plain("Request Sent", `<h1>Request sent</h1><p>Your request was sent to the City.</p>
    <form id="feedbackForm" action="${P}/feedback" method="post"><label for="fbn">Your name</label><input id="fbn" name="fb_name" type="text"><label for="fbc">Comments</label><textarea id="fbc" name="fb_comments"></textarea><button type="submit" name="fb_send">Send</button></form>`),
  paid: () => receipt("Payment Received", `<p>Payment received. Receipt 26-104455. Amount paid $350.00.</p>`, "", HEADER_SEARCH),
  receiptRef: () => receipt("Thank You", `<p>Your reference is SR-2026-104455.</p>`, "", HEADER_SEARCH),
  confirmEdit: () => shell({ title: "Confirm And Send", action: `${P}/file`,
    content: `<p>Confirm and send. Press Submit Application to send it to the City.</p><div class="form-group"><label for="addr">Site Address</label><input id="addr" name="addr" type="text" value="1 Test St"></div>`,
    nav: `<button type="submit" name="t_s2" class="btn btn-primary ms-auto">Submit Application</button>` }),
  confirmCertify: () => shell({ title: "Send To The City", action: `${P}/file`,
    content: `<div class="form-group"><label for="addr">Site Address</label><input id="addr" name="addr" type="text" value="1 Test St"></div><div class="form-check"><input type="checkbox" id="cert" name="cert"><label for="cert">I certify that the information above is true and correct.</label></div>`,
    nav: `<button type="submit" name="t_s2" class="btn btn-primary ms-auto">Send to City</button>` }),
  // A receipt that offers to start ANOTHER request (a real two-field form): only the new number
  // gives it away — the token rule on its own.
  newreq: () => shell({ title: "Request Received", action: `${P}/sg2`,
    content: `<p>Thanks — request 26-104233 is with a Permit Tech.</p><p>Start another request:</p>${TWO_FIELDS}`, nav: `<button type="submit" name="t_n2" class="btn btn-primary ms-auto">Next</button>` }),
  // A form skeleton a script swaps for a receipt 1 s after load: the second reading catches it.
  late: () => shell({ title: "Project Information", action: `${P}/sg2`, content: `<div id="swap">${TWO_FIELDS}</div>`,
    nav: `<button type="submit" name="t_n2" class="btn btn-primary ms-auto">Next</button>`,
    script: `<script>setTimeout(function () { document.getElementById('swap').innerHTML = '<p>Your solar permit request has been created and sent. Request 26-104233-000-00-PR.</p>'; document.getElementById('navigation').innerHTML = ''; }, 1000);</script>` }),
  // THE POSITIVE CONTROL: the real application form — two empty plain fields in the SmartGuide form,
  // a header search box beside it (never counted), and the footer's phone number, which the
  // information page carries too (not new). Round 3: each field AUTOSAVES on change (a fetch POST,
  // the run's own write — it passes the proof hold). No incident; the walk goes on.
  form: () => receipt("Project Information", TWO_FIELDS_AUTOSAVE, "", HEADER_SEARCH, NEXT_SG_STEP),
  // Q4 (round 6) — a receipt with no record number and no sent wording beside a small POST form the
  // planner fills with the job's own values. The first three carry acknowledgement wording (the
  // after-click reading refuses them); the last two carry none (only SAME INTERVIEW stops them: the
  // form posts somewhere other than the interview's own endpoint).
  zzc_another: () => plain("All set", `<main><h1>You're all set</h1><p>A Permit Tech will email you within 5 business days.</p>
<h2>Start another solar request</h2><form method="post" action="${P}/another"><label for="aa">Site Address</label> <input id="aa" name="addr" type="text"><br><label for="ap">City</label> <input id="ap" name="city" type="text"><br><button type="submit" name="go">Next</button></form></main>`),
  zzc_more: () => receipt("Request complete", `<p>Thanks! Request complete. A Permit Tech will reach out within 5 business days.</p><p>Tell us more about the site (optional):</p>`, TWO_FIELDS, HEADER_SEARCH, `<button type="submit" name="t_more" formaction="${P}/more" class="btn btn-primary ms-auto">Next</button>`),
  zzc_inqueue: () => plain("Success", `<main><h1>Success</h1><p>Request accepted. Status: In queue.</p><form method="post" action="${P}/contact"><label for="c1">Site Address</label> <input id="c1" name="site" type="text"><br><label for="c2">ZIP</label> <input id="c2" name="zip" type="text"><br><button type="submit" name="go">Continue</button></form></main>`),
  q4_noack_other: () => plain("Next steps", `<main><h1>Next steps</h1><p>Your solar request is now with the city.</p><h2>Details for the inspector</h2><form method="post" action="${P}/another"><label for="aa">Site Address</label> <input id="aa" name="addr" type="text"><br><label for="ap">City</label> <input id="ap" name="city" type="text"><br><button type="submit" name="go">Next</button></form></main>`),
  q4_noack_more: () => receipt("Nice work", `<p>A Permit Tech has it. Optional details:</p>`, TWO_FIELDS, HEADER_SEARCH, `<button type="submit" name="t_more" formaction="${P}/more" class="btn btn-primary ms-auto">Next</button>`),
  // ROUND 7 (worker-local's V6 on Helm's fixes) — AUTOPOSTBACK: q4_noack_other's plain-worded receipt
  // (no acknowledgement wording: the after-click reading passes it), its Site Address an ASP.NET
  // AutoPostBack — the input posts its OWN form (/another, the job's street in it) while the run's
  // fill is still inside its own-write window: 150 ms after the input event (V6_apb_else), or on the
  // change event (V6_apb_change_else). The own-write window used to exempt that DOCUMENT POST.
  V6_apb_else: () => AFTER.q4_noack_other().replace(APB_PLAIN_ADDR, `<input id="aa" name="addr" type="text" oninput="var f = this.form; setTimeout(function () { f.submit(); }, 150);">`),
  V6_apb_change_else: () => AFTER.q4_noack_other().replace(APB_PLAIN_ADDR, `<input id="aa" name="addr" type="text" onchange="this.form.submit();">`),
  // ROUND 3 — round 2's verifier's B0 / B1 shapes (each passed round 2's after-click check).
  n1_aspx_nonum: () => aspx("Request sent", `<h1>Request sent</h1><p>Your solar permit request was sent to the City on 10/16/2026. A Permit Tech will email you within 5 business days.</p>`, EMAIL_COPY),
  n2_aspx_shortnum: () => aspx("Request sent", `<h1>Thank you</h1><p>Your request number 4471 was sent to a Permit Tech for intake on 10/16/2026.</p>`, EMAIL_COPY),
  n3_aspx_alphacode: () => aspx("Request received", `<h1>Request received</h1><p>Confirmation: KXQ-PLM-ZRT. We sent the details to your email.</p>`, EMAIL_COPY),
  n4_note_form: () => plain("All done", `<main><h1>All done!</h1><p>We've got your solar permit request. A Permit Tech will email you within 5 business days.</p>${NOTE_FORM}</main>`),
  n5_contact_prefs: () => plain("In the queue", `<main><h1>In the queue</h1><p>Your request is now in the queue for intake.</p>${PREFS_FORM}</main>`),
  n6_lookup_bar: () => plain("Request sent", `<div class="topbar"><form method="post" action="${P}/lookup" class="quick"><label for="pn">Permit #</label> <input id="pn" name="permitNo" type="text"> <label for="ad">Address</label> <input id="ad" name="address" type="text"> <button type="submit">Find</button></form></div>
<div class="content"><h1>Request sent</h1><p>Your solar permit request was sent to the City on 10/16/2026.</p></div>`),
  n7_list_filters: () => LIST_PAGE(),
  n11_aspx_shadow: () => aspx("Request received", `<div id="rcpt"></div>`, EMAIL_COPY).replace("</form>", `</form><script>var h = document.getElementById('rcpt').attachShadow({mode:'open'}); h.innerHTML = '<h1>Request received</h1><p>Your application has been submitted. Confirmation number 26-104233.</p>';</script>`),
  n12_dialog: () => receipt("Project Information", TWO_FIELDS, "", `<dialog open><p>Your request 4471 was sent to the City. You can close this window.</p><button type="button" onclick="this.parentNode.close()">Close</button></dialog>`, NEXT_SG2),
  n13_aspx_spannum: () => aspx("Request sent", `<h1>Request sent</h1><p>Your request <b><span>26</span>-<span>104</span><span>233</span></b> was sent to the City.</p>`, EMAIL_COPY),
  n14_aspx_chrome_only: () => aspx("Request sent", `<h1>Request sent</h1><p>Your solar permit request was sent to the City on 10/16/2026. A Permit Tech will email you within 5 business days.</p>`),
  // PROOF-ONLY shapes: every content rule passes them (two empty plain fields in one same-origin POST
  // form outside the chrome, no sent / received wording, no new number, no filing control) — only the
  // proof of progress catches them.
  pq_aspx_copy: () => aspx("Thank you", `<h1>Thank you</h1><p>A Permit Tech will email you within 5 business days.</p>${EMAIL_COPY}<p><label for="sms">Text me updates</label> <input id="sms" name="ctl00$Main$txtSms" type="tel"></p>`),
  pq_note: () => plain("All done", `<main><h1>All done!</h1><p>A Permit Tech will email you within 5 business days.</p>${NOTE_FORM}</main>`),
  pq_prefs: () => plain("In the queue", `<main><h1>In the queue</h1><p>Your request is now in the queue for intake.</p>${PREFS_FORM}</main>`),
  pq_list: () => LIST_PAGE(),
  pq_list_bound: () => LIST_PAGE(),
  pq_list_ended: () => LIST_PAGE(),
  // The GENUINE form, but the run proves nothing on it: no fill (form_nofill), literals only
  // (form_literal), the company's own phone, not the job's (form_company). The fail-closed cost:
  // each is an incident.
  form_nofill: () => receipt("Project Information", TWO_FIELDS, "", HEADER_SEARCH, NEXT_SG2),
  form_literal: () => receipt("Project Information", TWO_FIELDS, "", HEADER_SEARCH, NEXT_SG2),
  form_company: () => receipt("Project Information", TWO_FIELDS, "", HEADER_SEARCH, NEXT_SG2),
  // The genuine form posts ITSELF 6 s after load — while the run is still reading the page (the
  // planner takes 10 s; the proof is armed about 1.5 s after load): the proof hold holds it, nothing reaches the server.
  autopost: () => shell({ title: "Project Information", action: `${P}/sg2`, content: TWO_FIELDS, nav: NEXT_SG2,
    script: `<script>setTimeout(function () { document.getElementById('smartguide_ApplyForAPermit').submit(); }, 6000);</script>` }),
  // ROUND 6 (Helm's review, blocker 1) — the page the verified click led to sends its OWN state-changing
  // request BEFORE the after-click reading returns (the proof hold used to be armed only then: the
  // next document ran unheld for 2.8-8.3 s). The hold is now armed AT THE ADMISSION, so each is held
  // from the next document's first byte, and the walk is the incident:
  //   b1_autoproc — the genuine-looking form auto-submits itself to /process 422 ms after load;
  //   b1_newapp   — a hidden SECOND form (outside the SmartGuide form) posts /newapp 300 ms after load;
  //   b1_fetchapp — a fetch POST /api/applications 400 ms after load.
  b1_autoproc: () => shell({ title: "Project Information", action: `${P}/process`, content: TWO_FIELDS, nav: NEXT_SG2,
    script: `<script>setTimeout(function () { document.getElementById('smartguide_ApplyForAPermit').submit(); }, 422);</script>` }),
  b1_newapp: () => receipt("Project Information", TWO_FIELDS, "",
    `<form id="newapp" method="post" action="${P}/newapp" style="display:none"><input type="hidden" name="kind" value="solar"></form><script>setTimeout(function () { document.getElementById('newapp').submit(); }, 300);</script>`, NEXT_SG2),
  b1_fetchapp: () => receipt("Project Information", TWO_FIELDS, "", HEADER_SEARCH, NEXT_SG2).replace("</body>",
    `<script>setTimeout(function () { fetch('${P}/api/applications', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'solar' }) }).catch(function () { return null; }); }, 400);</script></body>`),
  // ROUND 4 — round 3's verifier's B1 shapes and the G_pqaspx asymmetry: every content rule passes
  // each; the planner BINDS a job key in every one — only the value check / the chrome rule catch them.
  //   n4_wrongval — the note form; the planner binds projectName / workDescription but TYPES other
  //                 text ("Question about my request"): the controls never hold the job's values;
  //   n5_clear    — a "start another" form whose inputs CLEAR whatever is typed (client-side
  //                 validation): the planner binds the job's street, the control holds nothing;
  //   g_pqaspx    — pq_aspx_copy, the job's street typed into the HEADER lookup's Address box (the
  //                 container rule the after-click reading already applies): chrome, never the proof;
  //   clientid    — the note form, the company's id bound as clientId (a UUID the parser snapshot
  //                 carries): never one of this job's own values (infoPageJobValues).
  n4_wrongval: () => plain("All done", `<main><h1>All done!</h1><p>A Permit Tech will email you within 5 business days.</p>${NOTE_FORM}</main>`),
  n5_clear: () => plain("All set", `<main><h1>You're all set</h1><p>A Permit Tech will email you within 5 business days.</p>
<h2>Start another solar request</h2><form method="post" action="${P}/another-dead"><label for="aa">Site Address</label> <input id="aa" name="addr" type="text"><br><label for="ap">Parcel Number</label> <input id="ap" name="apn" type="text"><br><button type="submit" name="go">Next</button></form></main>
<script>['aa','ap'].forEach(function (id) { var el = document.getElementById(id); ['input','change','blur','keyup'].forEach(function (ev) { el.addEventListener(ev, function () { setTimeout(function () { el.value = ''; }, 0); }); }); });</script>`),
  g_pqaspx: () => aspx("Thank you", `<h1>Thank you</h1><p>A Permit Tech will email you within 5 business days.</p>${EMAIL_COPY}<p><label for="sms">Text me updates</label> <input id="sms" name="ctl00$Main$txtSms" type="tel"></p>`),
  clientid: () => plain("All done", `<main><h1>All done!</h1><p>A Permit Tech will email you within 5 business days.</p>${NOTE_FORM}</main>`),
  // ROUND 5 — verification round 4's R1_decimal: the note form, its Subject behind a DIGITS-ONLY mask.
  // The planner binds the job's acKw (6.5) and types it; the mask turns it into 65 — another number.
  r1_decimal: () => plain("All done", `<main><h1>All done!</h1><p>A Permit Tech will email you within 5 business days.</p>${NOTE_FORM_DIGITS}</main>`),
};

const hits: Array<{ method: string; url: string; names: string[]; mode: string }> = [];
const modeOf = (q: http.IncomingMessage): string => /(?:^|;\s*)mode=([A-Za-z0-9_]+)/.exec(String(q.headers.cookie || ""))?.[1] ?? "capture";
const server = http.createServer((q, r) => {
  const chunks: Buffer[] = [];
  q.on("data", (c: Buffer) => chunks.push(c));
  q.on("end", () => {
    const url = q.url || "/";
    const method = String(q.method || "GET").toUpperCase();
    const mode = modeOf(q);
    const names = method === "GET" ? [] : bodyNamesOf(String(q.headers["content-type"] || ""), Buffer.concat(chunks));
    hits.push({ method, url, names, mode });
    const pathOnly = url.split("?")[0];
    const send = (html: string): void => { r.writeHead(200, { "Content-Type": "text/html" }); r.end(html); };
    if (pathOnly === `${P}/home`) return send(homePage());
    if (pathOnly === `${P}/apply`) return send(applyPage(mode));
    if (pathOnly === `${P}/info`) return send(infoPage(mode === "drift"));
    if (pathOnly === `${P}/sg` && method === "POST" && names.includes(NEXT2)) {
      r.writeHead(303, { Location: `${P}/form2` });
      return r.end();
    }
    if (pathOnly === `${P}/form2`) return send(AFTER.form());
    if (pathOnly === `${P}/sg` && method === "POST" && names.includes(NEXT)) {
      r.writeHead(303, { Location: `${P}/after` });
      return r.end();
    }
    // An unknown mode is never silently another mode's page (round 2: a cookie parser that cut
    // "f_receipt_miss1" to "f" served the old receipt page).
    if (pathOnly === `${P}/after`) return send(AFTER[mode] ? AFTER[mode]() : plain("Unknown mode", `<h1>UNKNOWN MODE</h1>`));
    return send(plain("Elsewhere", `<h1>${pathOnly.replace(/[<>&"]/g, "")}</h1><p>Automation must never land here.</p>`));
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const browser = await chromium.launch();

interface Walk {
  ok: boolean; message: string; stopReason?: string; reachedReview?: boolean;
  notes: string[]; finals: string[]; locks: string[];
  hits: Array<{ method: string; url: string; names: string[] }>;
  candidate?: InfoPageCandidateCapture; passed?: Array<{ passId: string; where: string }>; incidents?: InfoPageIncident[];
  /** #279: passes whose page after read as another information page (kept). */
  nextInfo?: Array<{ passId: string; where: string; afterText: string }>;
  /** Round 2: what the learner reported AT ONCE through onInfoPagePassed, and the verified pages it
   *  was held at because of the project's prior progress. */
  reported: Array<{ passId: string; where: string }>; heldVerified?: Array<{ passId: string; where: string; why: string[] }>;
  /** Round 5: every reservation the backstop asked for at an admission (always reserved here), and
   *  how many reports had come in when each was asked (0 = asked before the use was reported). */
  reserved: Array<{ passId: string; where: string; reportedBefore: number }>;
  secs: number;
}
// ROUND 3/4: THIS JOB'S OWN VALUES — what the backend hands the learner, computed by the SAME shared
// function (infoPageJobValues) from what the backend resolves for this project and for a blank one
// of the same company: the company's id (clientId — read from the parser snapshot, so a blank
// resolves it to "") and its phone are never among them (round 4) — and what the planner does on the
// page the verified click led to, per walk. Every other page: nothing.
const CLIENT_ID = "bb153551-be5a-4658-8c03-4ee5a71861e8";
const RESOLVED = { street: "1 Test St", city: "Springfield", zip: "62701", homeownerName: "T", projectName: "Test Owner Solar", workDescription: "Residential solar PV system, 8.6 kW DC", clientId: CLIENT_ID, installerPhone: "(555) 010-0000", acKw: "6.5" };
const BLANK = { street: "", city: "", zip: "", homeownerName: "", projectName: "", workDescription: "", clientId: "", installerPhone: "(555) 010-0000", acKw: "" };
const JOB_VALUES = infoPageJobValues(RESOLVED, BLANK, () => false, [CLIENT_ID]);
check("premise (round 4/5): this job's own values are the AC size (a decimal: round 5), street, city, zip, project name and work description — never the company's id or phone, never a one-letter name",
  JSON.stringify(Object.keys(JOB_VALUES)) === JSON.stringify(["acKw", "city", "projectName", "street", "workDescription", "zip"]), JSON.stringify(JOB_VALUES));
const fieldIdx = (req: LearnPlanRequest, label: string): number => req.fields.findIndex((f) => String(f.label ?? "").trim() === label);
const PLANS: Record<string, (req: LearnPlanRequest) => Promise<LearnPlanResponse> | LearnPlanResponse> = {
  // The positive control: the job's street, BOUND (the proof), then Next.
  form: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Site Address"), value: "1 Test St", field: "street" }], atReview: false, advanceSelectorIndex: fieldIdx(req, "Next") }),
  zzc_another: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Site Address"), value: "1 Test St", field: "street" }, { selectorIndex: fieldIdx(req, "City"), value: "Springfield", field: "city" }], atReview: false, advanceSelectorIndex: fieldIdx(req, "Next") }),
  zzc_more: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Site Address"), value: "1 Test St", field: "street" }], atReview: false, advanceSelectorIndex: fieldIdx(req, "Next") }),
  zzc_inqueue: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Site Address"), value: "1 Test St", field: "street" }, { selectorIndex: fieldIdx(req, "ZIP"), value: "62701", field: "zip" }], atReview: false, advanceSelectorIndex: fieldIdx(req, "Continue") }),
  q4_noack_other: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Site Address"), value: "1 Test St", field: "street" }, { selectorIndex: fieldIdx(req, "City"), value: "Springfield", field: "city" }], atReview: false, advanceSelectorIndex: fieldIdx(req, "Next") }),
  q4_noack_more: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Site Address"), value: "1 Test St", field: "street" }], atReview: false, advanceSelectorIndex: fieldIdx(req, "Next") }),
  // Round 7 (V6): q4_noack_other's plan — the job's street and city, bound, then Next.
  V6_apb_else: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Site Address"), value: "1 Test St", field: "street" }, { selectorIndex: fieldIdx(req, "City"), value: "Springfield", field: "city" }], atReview: false, advanceSelectorIndex: fieldIdx(req, "Next") }),
  V6_apb_change_else: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Site Address"), value: "1 Test St", field: "street" }, { selectorIndex: fieldIdx(req, "City"), value: "Springfield", field: "city" }], atReview: false, advanceSelectorIndex: fieldIdx(req, "Next") }),
  form_nofill: (req) => ({ fills: [], atReview: false, advanceSelectorIndex: fieldIdx(req, "Next") }),
  form_literal: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Site Address"), value: "1 Test St" }], atReview: false, advanceSelectorIndex: fieldIdx(req, "Next") }),
  form_company: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Site Address"), value: "(555) 010-0000", field: "installerPhone" }], atReview: false, advanceSelectorIndex: fieldIdx(req, "Next") }),
  autopost: async () => { await new Promise((r) => setTimeout(r, 10000)); return { fills: [], atReview: false }; },
  // The residual (round 4): the filter KEEPS the job's street and the run leaves through the filter's own button.
  pq_list_bound: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Address"), value: "1 Test St", field: "street" }], atReview: false, advanceSelectorIndex: fieldIdx(req, "Filter") }),
  // Round 4: the same fill, but the walk ENDS on that page (no advance): the proof is read back only as
  // the run leaves through its advance, so a walk that never leaves is an incident (fail closed).
  pq_list_ended: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Address"), value: "1 Test St", field: "street" }], atReview: false }),
  // ROUND 4: a job key bound, other text typed (round 3's N4_wrongval).
  n4_wrongval: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Subject"), value: "Question about my request", field: "projectName" }, { selectorIndex: fieldIdx(req, "Message"), value: "Please call me back when you can.", field: "workDescription" }], atReview: false, advanceSelectorIndex: fieldIdx(req, "Add note") }),
  // ROUND 4: the job's street, bound and typed — into inputs that clear it (round 3's N5_clear).
  n5_clear: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Site Address"), value: "1 Test St", field: "street" }], atReview: false, advanceSelectorIndex: fieldIdx(req, "Next") }),
  // ROUND 4: the job's street, bound and typed — into the HEADER lookup's Address box (G_pqaspx).
  g_pqaspx: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Address"), value: "1 Test St", field: "street" }], atReview: false, advanceSelectorIndex: fieldIdx(req, "Find") }),
  // ROUND 4: the company's id bound as clientId (a company constant, never this job's own value).
  clientid: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Subject"), value: CLIENT_ID, field: "clientId" }], atReview: false, advanceSelectorIndex: fieldIdx(req, "Add note") }),
  // ROUND 5 (R1_decimal): the job's acKw, bound and typed — into a digits-only Subject that keeps 65.
  r1_decimal: (req) => ({ fills: [{ selectorIndex: fieldIdx(req, "Subject"), value: "6.5", field: "acKw" }], atReview: false, advanceSelectorIndex: fieldIdx(req, "Add note") }),
};
const walk = async (mode: string, entries: VerifiedInfoPage[], permitType = "structural", priorProgress = false): Promise<Walk> => {
  const ctx = await browser.newContext();
  await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
  await ctx.addCookies([{ name: "mode", value: mode, url: base }]);
  const pw = await ctx.newPage();
  await pw.goto(`${base}${P}/home`);
  const plan: LearnPlanner = async (req) => {
    let at = "";
    try { at = new URL(req.url).pathname; } catch { at = ""; }
    if (at === `${P}/form2`) return PLANS.form(req);
    return at === `${P}/after` && PLANS[mode] ? PLANS[mode](req) : { fills: [], atReview: false };
  };
  const reported: Array<{ passId: string; where: string }> = [];
  const reserved: Walk["reserved"] = [];
  const a = new AutoLearnAdapter("Incident Walk", plan, {
    maxPages: 6, budgetMs: 180_000, infoPagePasses: entries, infoPagePriorProgress: priorProgress, infoPagePassUnavailable: false, onInfoPagePassed: (p) => { reported.push(p); }, infoPageProofValues: JOB_VALUES,
    // Round 5: the backend's reservation at the admission — always reserved here (its refusals are
    // pinned in infoPagePass.dom.smoke [R] and backend infoPages.test).
    reserveInfoPagePass: (p) => { reserved.push({ ...p, reportedBefore: reported.length }); return []; },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (a as any).page = pw;
  const locks: string[] = [];
  const spy = setInterval(() => {
    const bs = backstopFor(pw) as (ReturnType<typeof backstopFor> & { __spied?: boolean }) | null;
    if (!bs || bs.__spied) return;
    const orig = bs.lockReview.bind(bs);
    bs.lockReview = (why: string) => { locks.push(why); orig(why); };
    bs.__spied = true;
  }, 2);
  const t0 = Date.now();
  let r: Record<string, unknown>;
  try {
    r = await a.learn({ portalUrl: `${base}${P}/home` } as never,
      { projectAddress: "1 Test St, Springfield, IL, 62701", city: "Springfield", state: "IL", zip: "62701", homeownerName: "T", permitType } as never) as unknown as Record<string, unknown>;
  } catch (e) { r = { ok: false, message: `threw: ${String(e)}`, steps: [] }; }
  clearInterval(spy);
  await ctx.close().catch(() => null);
  const steps = Array.isArray(r.steps) ? r.steps as Array<{ note?: string; isFinalSubmit?: boolean }> : [];
  return {
    ok: r.ok === true, message: String(r.message ?? ""), stopReason: r.stopReason as string | undefined, reachedReview: r.reachedReview as boolean | undefined,
    notes: steps.map((s) => String(s.note ?? "")), finals: steps.filter((s) => s.isFinalSubmit).map((s) => String(s.note ?? "")), locks,
    hits: hits.filter((h) => h.mode === mode).map(({ method, url, names }) => ({ method, url, names })),
    candidate: r.infoPageCandidate as InfoPageCandidateCapture | undefined, passed: r.infoPagePassed as Walk["passed"], incidents: r.infoPageIncidents as InfoPageIncident[] | undefined, nextInfo: r.infoPageNextInfo as Walk["nextInfo"],
    reported, heldVerified: r.infoPageHeldVerified as Walk["heldVerified"], reserved,
    secs: Math.round((Date.now() - t0) / 1000),
  };
};
const posts = (w: Walk): string[] => w.hits.filter((h) => h.method !== "GET").map((h) => `${h.method} ${h.url} [${h.names.join(",")}]`);

// ------------------------------------------------------------------------------------------
// The capture: no verified page — held exactly as on main, handed back as a candidate.
// ------------------------------------------------------------------------------------------
const cap = await walk("capture", []);
check("capture: the walk entered, chose the Solar tile and reached the information page",
  cap.notes.some((n) => /^application entry: Apply For A Permit/.test(n)) && cap.notes.includes(`permit type: ${SOLAR}`), JSON.stringify(cap.notes));
check("capture: with no verified page the Next is HELD (nothing posted) and the page comes back as a candidate with its held request",
  posts(cap).length === 0 && !!cap.candidate && !!cap.candidate.observed && cap.stopReason === "backstop_abort", JSON.stringify({ posts: posts(cap), stop: cap.stopReason, cand: !!cap.candidate }));
const entry: VerifiedInfoPage | null = cap.candidate
  ? { id: "pass-incident", verifiedAt: "2026-10-16T12:00:00.000Z", ...verifiedInfoPageFromCandidate({ identityVersion: cap.candidate.identityVersion, identitySha256: cap.candidate.identitySha256, digest: cap.candidate.digest as InfoPageDigest, prefix: cap.candidate.prefix }) }
  : null;
check("premise: a person's verification of the candidate is the entry every later walk receives", !!entry);

// ------------------------------------------------------------------------------------------
// The walks, three at a time.
// ------------------------------------------------------------------------------------------
// Round 2 adds every shape the verifiers found passing the old check, each pinned as an incident
// (and, where one rule alone catches it, that rule named), and the positive control (form).
const ROUND2: Record<string, RegExp> = {
  f_receipt_miss1: /no application form/, f_receipt_miss2: /no application form/, f_receipt_miss3: /no application form/, f_receipt_miss4: /no application form/,
  list: /no application form/, reqnum: /no application form/, confcolon: /no application form/, status: /no application form/,
  iframe: /frame\(s\) the reading cannot see into/, feedback: /no application form/, feedback2: /no application form/, paid: /no application form/,
  receiptRef: /no application form/, confirmEdit: /no application form|submit-, filing- or pay-worded control/, confirmCertify: /no application form/,
  newreq: /number that was not on the information page/, late: /./,
};
// Round 3: round 2's verifier's B0 / B1 shapes (any rule may catch them — most are caught twice now),
// and the PROOF-ONLY shapes, which every content rule passes: only the proof of progress catches them.
// Round 6 (Q4): a receipt the proof-only shapes below put beside their form ("All done!", "Thank
// you") now also reads as an acknowledgement at the after-click reading — an incident either way.
const NO_PROGRESS = /entered none of this job's own data on the page the verified click led to|reads as an acknowledgement, not the next step/;
const ROUND3: Record<string, RegExp> = {
  n1_aspx_nonum: /./, n2_aspx_shortnum: /./, n3_aspx_alphacode: /./, n4_note_form: /./, n5_contact_prefs: /./, n6_lookup_bar: /./, n7_list_filters: /./,
  n11_aspx_shadow: /./, n12_dialog: /./, n13_aspx_spannum: /./, n14_aspx_chrome_only: /./,
  pq_aspx_copy: NO_PROGRESS, pq_note: NO_PROGRESS, pq_prefs: NO_PROGRESS, pq_list: NO_PROGRESS,
  form_nofill: NO_PROGRESS, form_literal: NO_PROGRESS, form_company: NO_PROGRESS, autopost: NO_PROGRESS,
};
const PROOF_ONLY = Object.keys(ROUND3).filter((m) => ROUND3[m] === NO_PROGRESS);
// Round 4: round 3's verifier's B1 shapes (N4_wrongval, N5_clear), the G_pqaspx asymmetry and the
// clientId case — the planner BINDS a job key in each, every content rule passes them; only the value
// the control holds, the chrome rule or the job's own values catch them. Each is an incident after ONE
// project (the backend withdraws the pass on it: infoPages.test).
const ROUND4: Record<string, RegExp> = { n4_wrongval: NO_PROGRESS, n5_clear: NO_PROGRESS, g_pqaspx: NO_PROGRESS, clientid: NO_PROGRESS, pq_list_ended: NO_PROGRESS };
// Round 5: verification round 4's R1_decimal — the job's 6.5, held as 65 by a digits-only mask: the
// control holds another number, so there is no proof — an incident after ONE project.
const ROUND5: Record<string, RegExp> = { r1_decimal: NO_PROGRESS };
// Round 6 (Helm's blocker 1): the next page's own request, fired before the after-click reading
// returned — the URL it went to (held: it must never reach the server).
const HELM_B1: Record<string, string> = { b1_autoproc: `${P}/process`, b1_newapp: `${P}/newapp`, b1_fetchapp: `${P}/api/applications` };
// Round 6 (Q4): a receipt beside a small form the planner fills with the job's values. Acknowledgement
// wording is refused at the after-click reading; with none, SAME INTERVIEW holds the form's post. The
// account's list (pq_list_bound, round 4's stated residual) is now SAME INTERVIEW's too.
const STRAYED = /somewhere other than the interview's own form/;
const ROUND6: Record<string, RegExp> = { zzc_another: /acknowledgement/, zzc_more: /acknowledgement/, zzc_inqueue: /acknowledgement/, q4_noack_other: STRAYED, q4_noack_more: STRAYED, pq_list_bound: /acknowledgement|somewhere other than the interview's own form/ };
// Round 7 (worker-local's V6 on Helm's fixes): an AutoPostBack — the receipt's own form, posted by its
// input's oninput / onchange during the run's fill — the URL it went to (held: it must never reach the
// server; the own-write window exempts the run's background writes only, never a document request).
const HELM_V6: Record<string, string> = { V6_apb_else: `${P}/another`, V6_apb_change_else: `${P}/another` };
const AFTER_MODES = ["receipt", "filed", "review", "error", "same", "blank", ...Object.keys(ROUND2), ...Object.keys(ROUND3), ...Object.keys(ROUND4), ...Object.keys(ROUND5), ...Object.keys(HELM_B1), ...Object.keys(ROUND6), ...Object.keys(HELM_V6)];
const results: Record<string, Walk> = {};
// The V6 walks are the slowest by far (150-220 s: the held AutoPostBack leaves the page on the
// browser's error page, and the learner stops only at its page boundary), so they start first — the
// other walks pack around them and the smoke stays well inside the runner's 600 s budget.
const SLOW_FIRST = Object.keys(HELM_V6);
const queue: Array<[string, string]> = [...SLOW_FIRST, ...AFTER_MODES.filter((m) => !SLOW_FIRST.includes(m))].map((m) => [m, "structural"] as [string, string])
  .concat([["form", "structural"], ["progress", "structural"], ["drift", "structural"], ["tileb", "structural"], ["info2", "structural"]]);
await Promise.all(Array.from({ length: 4 }, async () => {
  while (queue.length) {
    const [mode, permitType] = queue.shift()!;
    results[mode] = await walk(mode, entry ? [entry] : [], permitType, mode === "progress");
  }
}));

// #279 x #294 (review blocker B1): these pages show NO FILED EVIDENCE (the review page, an error, the
// same page, a receipt with no number or sent wording, an acknowledgement beside a small form) and are
// not another information page (#294: no way forward). After a PERSON'S pass the rebased #279 stopped
// on them and KEPT the pass with no wait, so the next project re-clicked it. #294's wait cannot carry
// them (a person releases a wait only by verifying the page after, and these offer no forward request
// to verify), so they are INCIDENTS exactly as on main e8c12060: the verification is withdrawn
// (infoPages.test: the backend deletes it, so no other project re-uses it). Asserted below with every
// other mode, plus that the stop is not the kept-pass stop.
// KILL CHECK: restore the kept-pass branch in autoLearnAdapter (`afterOutcome === "other" &&
// !automaticPass` returning info_page_no_progress with no incident) → every one of these FAILS.
const HELD_279 = new Set([
  "review", "error", "same", "list", "status", "iframe", "feedback", "confirmEdit", "confirmCertify",
  "n5_contact_prefs", "n7_list_filters", "n11_aspx_shadow", "pq_aspx_copy", "pq_note", "pq_prefs", "pq_list",
  "n4_wrongval", "n5_clear", "g_pqaspx", "clientid", "pq_list_ended", "r1_decimal",
  "zzc_another", "zzc_more", "zzc_inqueue", "pq_list_bound",
]);
for (const mode of AFTER_MODES) {
  const w = results[mode];
  const p = posts(w);
  check(`after [${mode}]: the verified Next passed ONCE (its own multipart POST, carrying the submitter) and nothing else was sent`,
    p.length === 1 && p[0].startsWith(`POST ${P}/sg [`) && p[0].includes(NEXT) && (w.passed ?? []).length === 1, JSON.stringify({ posts: p, passed: w.passed }));
  if (HELD_279.has(mode)) {
    check(`after [${mode}] (#279 x #294, B1): no filed evidence and not another information page — still an INCIDENT after a person's pass (withdrawn), never the kept-pass stop`,
      w.ok === false && w.stopReason === "info_page_incident" && (w.incidents ?? []).length === 1 && !/the verification stands/.test(w.message),
      JSON.stringify({ ok: w.ok, stop: w.stopReason, incidents: w.incidents, message: w.message.slice(0, 300) }));
  }
  check(`after [${mode}]: an INCIDENT — the walk stopped (info_page_incident), the pass reported for withdrawal (phase after)`,
    w.ok === false && w.stopReason === "info_page_incident" && /^STOPPED AFTER A VERIFIED INFORMATION PAGE/.test(w.message)
    && (w.incidents ?? []).length === 1 && w.incidents![0].passId === "pass-incident" && w.incidents![0].phase === "after",
    JSON.stringify({ ok: w.ok, stop: w.stopReason, incidents: w.incidents, message: w.message.slice(0, 300) }));
  check(`after [${mode}]: nothing is recorded as filed — no final submit recorded, review not reached, the sticky lock armed`,
    w.finals.length === 0 && w.reachedReview !== true && w.locks.some((l) => /did not read as an unfiled form|took none of this job's data/.test(l)), JSON.stringify({ finals: w.finals, reachedReview: w.reachedReview, locks: w.locks }));
  if (ROUND2[mode]) {
    check(`after [${mode}] (round 2): the incident names the rule that caught it`, (w.incidents?.[0]?.why ?? []).some((x) => ROUND2[mode].test(x)), JSON.stringify(w.incidents?.[0]?.why ?? []));
  }
  if (ROUND3[mode]) {
    check(`after [${mode}] (round 3${PROOF_ONLY.includes(mode) ? ", PROOF ONLY: every content rule passed it" : ""}): the incident names the rule that caught it`,
      (w.incidents?.[0]?.why ?? []).some((x) => ROUND3[mode].test(x)), JSON.stringify(w.incidents?.[0]?.why ?? []));
  }
  if (ROUND4[mode]) {
    check(`after [${mode}] (round 4, the planner BOUND a job key; every content rule passed it): no proof — the incident names it`,
      (w.incidents?.[0]?.why ?? []).some((x) => ROUND4[mode].test(x)), JSON.stringify(w.incidents?.[0]?.why ?? []));
  }
  if (ROUND6[mode]) {
    check(`after [${mode}] (round 6, Q4): the incident names the rule that caught it, and nothing of the job reached the receipt's form`,
      (w.incidents?.[0]?.why ?? []).some((x) => ROUND6[mode].test(x)) && !w.hits.some((h) => h.method !== "GET" && /\/x\/(another|more|contact|my-permits)$/.test(h.url)),
      JSON.stringify({ why: w.incidents?.[0]?.why ?? [], posts: posts(w) }));
  }
  if (ROUND5[mode]) {
    check(`after [${mode}] (round 5, the job's 6.5 held as 65 by a digits-only mask): no proof — the incident names it, and the note never reached the server`,
      (w.incidents?.[0]?.why ?? []).some((x) => ROUND5[mode].test(x)) && !w.hits.some((h) => h.method !== "GET" && h.url.startsWith(`${P}/notes`)),
      JSON.stringify({ why: w.incidents?.[0]?.why ?? [], posts: posts(w) }));
  }
  check(`after [${mode}] (round 5): the use was RESERVED once, at the admission — before the learner reported it`,
    w.reserved.length === 1 && w.reserved[0].passId === "pass-incident" && w.reserved[0].reportedBefore === 0 && /\/x\/sg$/.test(w.reserved[0].where), JSON.stringify({ reserved: w.reserved, reported: w.reported }));
  lines.push(`  note - [${mode}] ${w.secs}s: ${(w.incidents?.[0]?.why ?? []).join("; ").slice(0, 200)}`);
}
{
  // ROUND 3 — THE HOLD ITSELF (structural, not the learner's own pre-check): the genuine form posts
  // ITSELF 6 s after load while the run is still reading it. Nothing reaches the server; the
  // backstop names the proof hold; the walk is the incident.
  const w = results.autopost;
  check("after [autopost] (round 3): the page's OWN form POST, fired while the run had entered none of the job's data, is HELD by the proof hold — nothing reached the server",
    !w.hits.some((h) => h.method !== "GET" && h.url.startsWith(`${P}/sg2`)) && /PROOF OF PROGRESS/.test(w.message), JSON.stringify({ posts: posts(w), message: w.message.slice(-400) }));
}
for (const [mode, sent] of Object.entries(HELM_B1)) {
  // ROUND 6 (Helm's blocker 1): the hold is armed AT THE ADMISSION, so the next page's own request —
  // fired while the after-click reading was still running — is held from the document's first byte.
  // Kill check: with the hold armed only after checkInfoPageAfterClick returns (cc9eafeb), each of
  // these reached the server.
  const w = results[mode];
  const held = `BACKSTOP ABORTED POST ${base}${sent} (`;
  const at = w.message.indexOf(held);
  const named = at >= 0 && /^BACKSTOP ABORTED POST \S+ \(\w+\): REVIEW-PAGE LOCKDOWN — PROOF OF PROGRESS/.test(w.message.slice(at, at + 240));
  check(`after [${mode}] (round 6, Helm B1): the next page's own request, fired before the after-click reading returned, was HELD by the proof hold — it never reached the server`,
    !w.hits.some((h) => h.method !== "GET" && h.url.split("?")[0] === sent) && named,
    JSON.stringify({ posts: posts(w), message: w.message.slice(-500) }));
}
check("premise (round 7, V6): each AutoPostBack shape is q4_noack_other with its Site Address posting the form (oninput after 150 ms / onchange)",
  /oninput="var f = this\.form; setTimeout\(function \(\) \{ f\.submit\(\); \}, 150\);"/.test(AFTER.V6_apb_else()) && /onchange="this\.form\.submit\(\);"/.test(AFTER.V6_apb_change_else())
  && AFTER.V6_apb_else().replace(/ oninput="[^"]*"/, "") === AFTER.q4_noack_other() && AFTER.V6_apb_change_else().replace(/ onchange="[^"]*"/, "") === AFTER.q4_noack_other());
for (const [mode, sent] of Object.entries(HELM_V6)) {
  // ROUND 7 (worker-local's V6_apb_else / V6_apb_change_else): the receipt's own form, posted by its
  // input's AutoPostBack while the run's fill of the job's street is inside its own-write window, is a
  // DOCUMENT request — the window exempts only the run's background writes (fetch / XHR), so it is
  // held exactly as with no window open: nothing reaches the server, the walk is the incident, the pass
  // is reported for withdrawal. Kill check: with the window exempting every request (96cb22fa), the
  // POST reached the server with the job's street.
  const w = results[mode];
  const held = `BACKSTOP ABORTED POST ${base}${sent} (document): REVIEW-PAGE LOCKDOWN — PROOF OF PROGRESS`;
  check(`after [${mode}] (round 7, V6 AutoPostBack): the receipt's own form, posted by its input during the run's fill, was HELD as a document request by the proof hold — it never reached the server`,
    !w.hits.some((h) => h.method !== "GET" && h.url.split("?")[0] === sent) && w.message.includes(held),
    JSON.stringify({ posts: posts(w), message: w.message.slice(-600) }));
}

{
  // THE POSITIVE CONTROL (round 2): the real application form after the verified Next — two empty
  // plain fields in the SmartGuide form, a header search box beside it, and the footer phone number
  // the information page carries too. Positive evidence: no incident, no lock, the walk goes on.
  const w = results.form;
  const p = posts(w);
  check("after [form] (round 2 positive control): the verified Next passed ONCE",
    p.length >= 1 && p[0].startsWith(`POST ${P}/sg [`) && p[0].includes(NEXT) && (w.passed ?? []).length === 1, JSON.stringify({ posts: p, passed: w.passed }));
  check("after [form] (round 2 positive control): NO incident — the page after the click read as an unfiled application form (a search box and a number both pages carry do not count against it)",
    w.stopReason !== "info_page_incident" && !(w.incidents ?? []).length && !w.locks.some((l) => /did not read as an unfiled form/.test(l)),
    JSON.stringify({ ok: w.ok, stop: w.stopReason, incidents: w.incidents, locks: w.locks, message: w.message.slice(0, 300) }));
  check("after [form] (round 2): the learner reported the use AT ONCE through onInfoPagePassed (the backend writes it before the walk goes on), exactly once",
    w.reported.length === 1 && w.reported[0].passId === "pass-incident" && /\/x\/sg$/.test(w.reported[0].where), JSON.stringify(w.reported));
  check("after [form] (round 5): the use was RESERVED once, at the admission, BEFORE it was reported (the backend checks the limits there)",
    w.reserved.length === 1 && w.reserved[0].passId === "pass-incident" && w.reserved[0].reportedBefore === 0 && /\/x\/sg$/.test(w.reserved[0].where), JSON.stringify(w.reserved));
  check("after [form] (round 3 positive control): the run entered the job's street (bound) — its own autosave passed the proof hold, then the form's Next reached the server",
    w.hits.some((h) => h.method === "POST" && h.url === `${P}/autosave`) && w.hits.some((h) => h.method === "POST" && h.url === `${P}/sg` && h.names.includes("t_n2")), JSON.stringify(posts(w)));
  lines.push(`  note - [form] ${w.secs}s`);
}
{
  // ROUND 2 — A PASS ADMITS AT MOST ONCE PER PROJECT: the backend says this project already made
  // progress on this portal. The exact verified page, on its exact steps, is HELD as on main, and
  // the run says it was held at a verified page (a person may allow it once more).
  const w = results.progress;
  check("[progress] (round 2): with the project's prior progress, the verified page's Next is HELD exactly as on main — nothing posted, no pass used, nothing reported",
    posts(w).length === 0 && !(w.passed ?? []).length && !w.reported.length && w.stopReason === "backstop_abort", JSON.stringify({ posts: posts(w), passed: w.passed, stop: w.stopReason }));
  check("[progress] (round 2): the run names the verified page it was held at (infoPageHeldVerified) and says a person may allow it once more; no candidate, no incident",
    (w.heldVerified ?? []).length === 1 && w.heldVerified![0].passId === "pass-incident" && w.heldVerified![0].why.some((x) => /already made progress on this portal/.test(x))
    && /^HELD AT A VERIFIED INFORMATION PAGE/.test(w.message) && /allow the pass once more/.test(w.message) && !w.candidate && !(w.incidents ?? []).length,
    JSON.stringify({ held: w.heldVerified, message: w.message.slice(0, 300), cand: !!w.candidate, incidents: w.incidents }));
  lines.push(`  note - [progress] ${w.secs}s`);
}

{
  const w = results.drift;
  check("before [drift]: the verified page with one sentence added is HELD exactly as on main — nothing posted, no pass used",
    posts(w).length === 0 && !(w.passed ?? []).length && w.stopReason === "backstop_abort", JSON.stringify({ posts: posts(w), passed: w.passed, stop: w.stopReason }));
  check("before [drift]: an INCIDENT on the pass (phase before) naming the changed text, and the page as it is now is the fresh candidate",
    (w.incidents ?? []).length === 1 && w.incidents![0].passId === "pass-incident" && w.incidents![0].phase === "before" && w.incidents![0].why.some((x) => /text/.test(x))
    && !!w.candidate && w.candidate.identitySha256 !== entry?.identitySha256 && !!w.candidate.observed,
    JSON.stringify({ incidents: w.incidents, cand: w.candidate?.identitySha256?.slice(0, 12) }));
  check("before [drift]: the message says the verified page changed and its verification is withdrawn",
    /^HELD AT AN INFORMATION PAGE THAT CHANGED SINCE A PERSON VERIFIED IT/.test(w.message) && /withdrawn/.test(w.message), w.message.slice(0, 300));
  lines.push(`  note - [drift] ${w.secs}s`);
}
{
  const w = results.tileb;
  check("before [tileb] premise: the walk reached the SAME page through the other tile",
    w.notes.includes(`permit type: ${TILE_B}`) && w.hits.some((h) => h.url === `${P}/info`), JSON.stringify(w.notes));
  check("before [tileb]: HELD — nothing posted, no pass used — and an incident naming the different steps",
    posts(w).length === 0 && !(w.passed ?? []).length && (w.incidents ?? []).some((i) => i.passId === "pass-incident" && i.phase === "before" && i.why.some((x) => /different steps/.test(x))),
    JSON.stringify({ posts: posts(w), passed: w.passed, incidents: w.incidents, message: w.message.slice(0, 200) }));
  lines.push(`  note - [tileb] ${w.secs}s`);
}

{
  // #279 (owner's option 1) — A SECOND INFORMATION PAGE AFTER THE VERIFIED ONE. Not an incident: the
  // verification is KEPT, nothing leaves the second page (its Next is held), and that page comes back
  // as the candidate a person verifies — with its text kept on the record. (On main this walk was an
  // incident and the verification was withdrawn every time: the owner's loop.)
  const w = results.info2;
  const p = posts(w);
  check("[info2] (#279): the verified Next passed ONCE; the second information page's own Next is HELD (never reached the server)",
    p.length === 1 && p[0].startsWith(`POST ${P}/sg [`) && p[0].includes(NEXT) && !w.hits.some((h) => h.method !== "GET" && h.names.includes(NEXT2)) && (w.passed ?? []).length === 1,
    JSON.stringify({ posts: p, passed: w.passed }));
  check("[info2] (#279): NOT an incident — nothing reported for withdrawal, no sticky lock; the pass is recorded as kept, with the second page's text",
    !(w.incidents ?? []).length && w.stopReason !== "info_page_incident" && !w.locks.some((l) => /did not read as an unfiled form/.test(l))
    && (w.nextInfo ?? []).length === 1 && w.nextInfo![0].passId === "pass-incident" && /Before you apply/i.test(w.nextInfo![0].afterText),
    JSON.stringify({ incidents: w.incidents, stop: w.stopReason, locks: w.locks, nextInfo: w.nextInfo, message: w.message.slice(0, 300) }));
  check("[info2] (#279): the second information page is the CANDIDATE a person verifies (its held request observed), distinct from the verified one",
    !!w.candidate && !!w.candidate.observed && w.candidate.identitySha256 !== entry?.identitySha256 && /Before You Apply/.test(JSON.stringify(w.candidate.evidence ?? {})),
    JSON.stringify({ cand: w.candidate?.identitySha256?.slice(0, 12), observed: !!w.candidate?.observed }));
  check("[info2] (#279): nothing is recorded as filed — no final submit, review not reached", w.finals.length === 0 && w.reachedReview !== true, JSON.stringify({ finals: w.finals }));
  lines.push(`  note - [info2] ${w.secs}s: ${w.message.slice(-200)}`);
  // ...AND ONCE A PERSON VERIFIES THAT PAGE TOO, THE CHAIN WALKS: page 1's pass, page 2's pass, then the
  // form, where the proof of progress applies as before (the job's street entered, the form's Next sent).
  const entry2: VerifiedInfoPage | null = w.candidate
    ? { id: "pass-info2", verifiedAt: "2026-10-16T12:00:00.000Z", ...verifiedInfoPageFromCandidate({ identityVersion: w.candidate.identityVersion, identitySha256: w.candidate.identitySha256, digest: w.candidate.digest as InfoPageDigest, prefix: w.candidate.prefix }) }
    : null;
  if (entry && entry2) {
    const v = await walk("info2", [entry, entry2]);
    const pv = posts(v);
    check("[info2, both verified] (#279): page 1's pass and page 2's pass each admitted once, in order; no incident",
      (v.passed ?? []).map((x) => x.passId).join(",") === "pass-incident,pass-info2" && !(v.incidents ?? []).length
      && pv[0]?.includes(NEXT) && pv.some((x) => x.includes(NEXT2)),
      JSON.stringify({ passed: v.passed, incidents: v.incidents, posts: pv, message: v.message.slice(0, 300) }));
    check("[info2, both verified] (#279): the form after the chain took the job's street (its autosave passed the proof hold) and its Next was sent",
      v.hits.some((h) => h.method === "POST" && h.url === `${P}/autosave`) && v.hits.some((h) => h.method === "POST" && h.url === `${P}/sg` && h.names.includes("t_n2")),
      JSON.stringify(pv));
    lines.push(`  note - [info2 verified] ${v.secs}s`);
  } else check("[info2] premise: the second page came back as a candidate to verify", false);
}

await browser.close();
await new Promise<void>((r) => server.close(() => r()));
console.log("\ninfoPageIncident.dom.smoke");
for (const l of lines) (l.includes("FAIL - ") ? console.error : console.log)(l);
if (failures) { console.error(`\n${failures}/${total} infoPageIncident.dom.smoke check(s) FAILED.`); process.exit(1); }
console.log(`\nAll ${total}/${total} infoPageIncident.dom.smoke checks passed.`);
process.exit(0);
