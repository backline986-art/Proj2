// ---------------------------------------------------------------------------------------------
// MAY AN INFORMATION PAGE BE PASSED WITH NO PERSON? (#279, owner ruling 2026-11-23: "can we just
// auto verify somehow, only when it is not able to verify it comes to us?" — "Yes, adjust as
// needed".)
//
// The network backstop holds the forward request of a page that reads as review until a named
// person has verified that exact page (#344, shared/src/infoPagePass.ts). A wizard that opens with
// a run of plain information pages — a heading, a paragraph, Previous / Next, nothing to fill — put
// a person in a loop. This file is THE ONE PREDICATE for the approved answer: such a page is passed
// automatically, with no person, only when ALL of conditions 1-6 hold, read from the live page and
// from the request its forward control would send, and the cap (8) is not reached:
//
//   1. NOTHING TO SEND      no fillable control anywhere on the page (so no visible input, no ticked
//                           box, no chosen option), no file slot, a request body that carries only
//                           the form's own hidden inputs and the control; nothing entered by the run.
//   2. NOTHING TO PAY/SIGN  no amount due now, no drawing surface (a signature pad, shadow roots
//                           included), no accept / agree / certify-worded control, no signature-
//                           request control — and the page's TEXT (shadow roots included) never says
//                           that the forward click or the page itself certifies, signs, consents to
//                           terms or charges / pays (infoPageCommitTextRefusals).
//   3. NOTHING FILED YET    the shared confirmation reader (portalSafety classifySubmissionText) and
//                           the draft / record-number notice (infoPageTextHasDraftNotice) find nothing;
//                           the text never says the click or the page submits / sends / files the
//                           application, and never reads as a review / summary / final step.
//   4. ONLY NAVIGATION      every submit-capable control of the forward control's own form is a
//                           forward, back or cancel control; no control on the page is submit-,
//                           filing- or pay-worded (the existing commit-word predicates, unchanged); the
//                           request itself carries no commit wording (control name / value, hidden
//                           names, readable hidden values — infoPagePass infoPageRequestCommitWords)
//                           and its action path does not read as certify / consent / sign / submit /
//                           finalize / pay.
//   5. BEFORE THE FIRST     nothing was entered earlier in THIS run on this portal — the learner's
//      ENTRY                existing run-state reading (infoPageRunStateRefusals) — and the backend's
//                           prior progress read FOR THE AUTOMATIC PASS (round 3): the project's own
//                           (a draft, a filing, a number, an interrupted stage, an earlier learn that
//                           may have entered data) WITHOUT a person's "allow once more", and the
//                           SHARED SESSION (another project of the same client that, in the last 24
//                           hours, got past the entry on the same portal host without a recorded
//                           filing).
//   6. THE AUTHORITY'S OWN  the page's host is the authority's own: a host a person verified for the
//      HOST                 authority (its registrable domain; never a permit platform's shared host,
//                           whose sibling hosts / paths are other tenants), or a government host that IS the host
//                           the run entered the authority's portal on (another agency's .gov, or a
//                           sibling host of a state's shared .gov, refuses).
//   8. THE CAP              at most MAX_INFO_PAGE_AUTO_PASSES_IN_A_ROW in a row per JOB (a headed retry
//                           carries the count and the pages already passed).
//
// (7 is the AFTER-check — infoPagePass.infoPageAfterClickFiledEvidence: a page after that shows a
// record / confirmation number or the portal's own sent / received wording — and, after an AUTOMATIC
// pass, an acknowledgement alone ("thank you", "successfully", "received", "submitted":
// infoPageAfterAutoPassAckEvidence) — stops the run and switches automatic passing OFF for that page's
// switch key until a named person re-enables it.)
//
// FAIL CLOSED: anything unread, missing or uncertain is a refusal, and a refusal changes NOTHING —
// the request is held exactly as before and the page goes to a person, with the failed condition
// named. The predicate only ever asks whether the hold a person could lift may be lifted without
// one; it never touches the backstop's other rules (payment, the filing-URL rule, the windows, the
// sticky lock), any submit / pay / final control, CAPTCHA / MFA or secrets.
//
// PURE: no DOM, no network, no database. ONE caller: the network backstop's openInfoPagePass — for the
// learner, and (owner ruling 2026-11-24, "1 is yes") for replay's recorded forward click, which opens
// the same one-time automatic slot with no person's verified page (recipeAdapter askInfoAutoPass).
// Neither ever reads this predicate itself.
// ---------------------------------------------------------------------------------------------

import { infoPageLabeledCodes, infoPageShapeRefusals, infoPageTextHasDraftNotice, type InfoPageShape } from "./infoPagePass";
import { isGovernmentHost, sourceHostOf } from "./officialSource";
import { registrableDomain } from "./registrableDomain";
import { isPermitPlatformHost } from "./permitPlatformHosts";
export { infoPageSwitchKey } from "./infoPagePass";
import {
  classifySubmissionText, isAcceptTermsLabel, isFinalSubmitControl, isInterstitialForwardLabel, isPayFee, isSignatureRequestControl, isSubmitIntent,
} from "./portalSafety";

/** How an automatic pass is worded wherever passes are shown: never "verified by <name>". */
export const INFO_PAGE_AUTO_PASS_WORDS = "passed automatically: an information page with nothing to send";
/** The id of an automatic pass: this prefix + the page's SWITCH KEY (infoPagePass infoPageSwitchKey —
 *  host, path, title, headings and form shape; no body text, labels, names or values; digits masked).
 *  Never a person's pass id. */
export const INFO_PAGE_AUTO_PASS_ID_PREFIX = "auto:";
export const infoPageAutoPassId = (identitySha256: string): string => `${INFO_PAGE_AUTO_PASS_ID_PREFIX}${identitySha256}`;
export const isInfoPageAutoPassId = (id: string | null | undefined): boolean => String(id ?? "").startsWith(INFO_PAGE_AUTO_PASS_ID_PREFIX);
export const infoPageAutoPassIdentityOf = (id: string): string => (isInfoPageAutoPassId(id) ? String(id).slice(INFO_PAGE_AUTO_PASS_ID_PREFIX.length) : "");

/** Condition 8: a sixth consecutive automatic pass on one run stops for a person. */
export const MAX_INFO_PAGE_AUTO_PASSES_IN_A_ROW = 5;

/** What portalSafety's infoPageNavControlsInPage read of the forward control's own form. */
export type InfoPageNavReading = { ok: true; submitters: string[]; drawSurfaces: number; shadowText?: string } | { ok: false; why: string };

export interface InfoPageAutoPassContext {
  /** The page's shape, from the backstop's own fresh identity read (null / undefined = unread). */
  shape: InfoPageShape | null | undefined;
  /** The page's whole text, from the same read. */
  text: string | null | undefined;
  /** The page's headings (h1-h6 text), from the same read (round 3, A4). null / undefined = unread
   *  (refused). */
  headings: ReadonlyArray<string> | null | undefined;
  /** The forward control's own form (infoPageNavControlsInPage). */
  nav: InfoPageNavReading | null | undefined;
  /** The page's address. */
  pageUrl: string | null | undefined;
  /** Domains recorded PERSON-VERIFIED as the authority's own (never a seeded row). null = not given. */
  verifiedAuthorityHosts: ReadonlyArray<string> | null | undefined;
  /** Condition 6: the address(es) this learn ENTERED the authority's portal on (the learn's
   *  portal URL, the recipe's portal URL). null / undefined = not given (refused). */
  entryUrls: ReadonlyArray<string> | null | undefined;
  /** Condition 5: every reason the run is NOT before its first entry, by the door's existing
   *  reading. Empty = nothing entered. null / undefined = not read (refused). */
  entered: ReadonlyArray<string> | null | undefined;
  /** The project's own values found on the page (infoPageProjectValueRefusals). null = not checked. */
  projectValueHits: ReadonlyArray<string> | null | undefined;
  /** Automatic passes already made in a row on this run. */
  inARow: number | null | undefined;
  /** A named person (or an incident) switched automatic passing off for this page identity. Only
   *  `false` — a real "no" — passes. */
  switchedOff: boolean | null | undefined;
  /** This page identity was already passed automatically on this run (a page that posts back to
   *  itself is a loop, never a chain). Only `false` passes. */
  passedOnThisRun: boolean | null | undefined;
}

export interface InfoPageAutoPassRefusal {
  /** Which approved condition failed (7 = switched off after an incident; 8 = the cap). */
  condition: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  why: string;
}

const collapse = (s: unknown): string => String(s ?? "").replace(/\s+/g, " ").trim();

/** A back / cancel control, exactly: the only non-forward controls condition 4 allows in the form.
 *  (No existing predicate names these: portalSafety keeps its backward list private and uses it only
 *  to say what a forward label is NOT. This is the narrowest list — a whole-label match.) */
const BACK_OR_CANCEL = /^(?:[«‹<←]\s*)?(?:previous|prev|back|go\s+back|cancel)(?:\s*[»›>→])?$/i;
export const isInfoPageBackOrCancelLabel = (label: string | null | undefined): boolean => BACK_OR_CANCEL.test(collapse(label));

const isCommitWorded = (l: string): boolean => isFinalSubmitControl(l) || isSubmitIntent(l) || isPayFee(l);

// ---------------------------------------------------------------------------------------------
// WHAT THE PAGE SAYS (conditions 2 and 3 read the TEXT, not only the labels — reviewer finding 1).
// A plainly labelled Next can carry a clickwrap: "By clicking Next you certify under penalty of
// perjury … and your application will be submitted", "Click Continue to be charged the plan review
// fee to the card on file". A person verifying a page reads that; the automatic pass has no person,
// so it reads it itself. Wording FAMILIES, judged per sentence of the page's whole text (shadow
// roots included), never a portal's phrase:
//   PERFORMATIVE   the sentence itself certifies, attests, signs, consents or charges, whoever it
//                  names ("under penalty of perjury", "I hereby certify", "you agree to",
//                  "electronic signature", "card on file", "will be charged", "your application
//                  will be submitted", "this page sends …");
//   TIED TO THE    a sentence that names the forward action (click / press / select …, "by
//   CLICK          continuing", "when you continue", "the Next button", "Continue sends …") AND a
//                  commit word (submit, send, file, certify, attest, sign, agree, consent, accept,
//                  acknowledge, terms of use, charge, pay, fee, finalize, authorize);
//   REVIEW STEP    "review and submit", "review your application" said TO the applicant (not "a
//                  technician will review your submission"), "summary of your application",
//                  "final / last step", "step N of N".
// A commit word that is NOT tied to the click and not performative is information about LATER
// ("you will get an email explaining how to pay any fees", "do not send a second request", a
// footer's policy links, a menu's billing link, "Sign Out") and passes —
// nothing is excluded as chrome: the whole text is judged. Unread text refuses.
// ---------------------------------------------------------------------------------------------

const PERFORMATIVE: Array<[RegExp, string, 2 | 3]> = [
  [/\bperjury\b/i, "an oath under penalty of perjury", 2],
  [/\b(?:i|we|you|applicant|owner|contractor)\s+(?:hereby\s+|also\s+|further\s+)?(?:certif(?:y|ies)|attests?|declares?|swears?|affirms?|agrees?|consents?|acknowledges?|authori[sz]es?)\b/i, "a certification, consent or authorization", 2],
  [/\bhereby\b/i, "a declaration (\"hereby\")", 2],
  [/\b(?:certif(?:y|ies|ication)|attest(?:s|ation)?)\b/i, "a certification or attestation", 2],
  [/\belectronic(?:ally)?\s+sign\w*|\be-?\s?sign(?:ature|ed|ing)?\b|\bdigital(?:ly)?\s+sign\w*|\bsignature\b/i, "a signature", 2],
  [/\b(?:agree|consent)s?\s+to\s+(?:the|these|our|all|its)?\s*(?:terms|conditions|policies|agreement)\b/i, "consent to terms", 2],
  [/\bcard\s+on\s+file\b|\b(?:will|to|be|being|been)\s+(?:be\s+)?charged\b|\bcharged?\s+(?:to\s+)?(?:your|the)\s+(?:card|account)\b/i, "a charge", 2],
  [/\b(?:application|request|form|submission|permit\s+request|it)\s+(?:will\s+(?:then\s+|now\s+)?be|is\s+(?:now\s+|then\s+)?(?:being\s+)?|gets?)\s*(?:submitted|sent|filed|finali[sz]ed|transmitted)\b/i, "the application being submitted / sent / filed", 3],
  [/\bthis\s+(?:page|step|form|button)\s+(?:will\s+)?(?:submits?|sends?|files?|finali[sz]es?|signs?|pays?|charges?)\b/i, "the page itself submitting, sending, signing or paying", 3],
  [/\b(?:application|request|submission|permit\s+request)\s+(?:goes|will\s+(?:then\s+|now\s+)?go|is\s+(?:now\s+)?going|gets\s+(?:sent|passed))\s+(?:on\s+)?to\b/i, "the application going to someone", 3],
];
// The forward action named in the sentence — a verb of clicking, "by continuing", "when you
// continue", "the Next button", "Next will …", or a sentence that OPENS with going on itself
// ("Continuing constitutes acceptance", "Going to the next step will submit your request").
const CLICK_REF_VERB = /\b(?:click(?:s|ed|ing)?|press(?:es|ed|ing)?|tap(?:s|ped|ping)?|select(?:s|ed|ing)?|hit(?:s|ting)?|choos(?:e|es|ing)|by\s+(?:continuing|proceeding|moving\s+(?:on|forward)|going\s+(?:on|forward))|(?:when|once|if|after|upon|as\s+soon\s+as)\s+you\s+(?:continue|proceed|move\s+(?:on|forward)|go\s+(?:on|forward))|upon\s+(?:continuing|proceeding)|(?:next|continue|proceed|forward)\s+button|(?:next|continue|proceed)\s+(?:will|to|then|sends?|submits?|files?|signs?|charges?|pays?|certif\w*|completes?|finali[sz]es?|confirms?|accepts?|agrees?))\b/i;
// Going on as the sentence's (or a block's) subject: at the start, or capitalised mid-run (a heading
// joined to its paragraph with no full stop).
const CLICK_REF_LEAD_START = /^(?:continuing|proceeding|going\s+(?:on|forward|ahead|to\s+the\s+next\s+(?:step|page|screen))|moving\s+(?:on|forward|ahead|to\s+the\s+next\s+(?:step|page|screen)))\b/i;
const CLICK_REF_LEAD_BLOCK = /\b(?:Continuing|Proceeding|Going\s+(?:on|forward|ahead|to\s+the\s+next\s+(?:step|page|screen))|Moving\s+(?:on|forward|ahead|to\s+the\s+next\s+(?:step|page|screen)))\b/;
const CLICK_REF = { exec: (s: string): RegExpExecArray | null => CLICK_REF_VERB.exec(s) ?? CLICK_REF_LEAD_START.exec(s) ?? CLICK_REF_LEAD_BLOCK.exec(s), test: (s: string): boolean => CLICK_REF_VERB.test(s) || CLICK_REF_LEAD_START.test(s) || CLICK_REF_LEAD_BLOCK.test(s) };
// A commit word, in the same sentence as the forward action.
const COMMIT_WORD = /\b(?:submit\w*|send(?:s|ing)?|sent|fil(?:e|es|ed|ing)|certif\w*|attest\w*|declar\w*|sign(?:s|ed|ing|ature\w*)?(?!\s*(?:in|out|up|on)\b)|e-?sign\w*|agree\w*|consent\w*|accept\w*|acknowledg\w*|terms\s+(?:of|and)\s+(?:use|service|conditions)|charg\w*|pay(?:s|ing|ment\w*)?|paid|fees?|finali[sz]\w*|authori[sz]\w*|(?:complete|confirm)s?\s+(?:your|the|this)\s+(?:application|request|submission))\b/i;
const REVIEW_STEP: Array<[RegExp, string]> = [
  [/\breview\s*(?:and|&|\+)\s*(?:submit|sign|file|send|confirm|certify|pay|finish|complete)\b/i, "a review-and-submit step"],
  [/(?<!\b(?:will|would|shall|may|might|can|could|to|staff|tech|technician|reviewer|we|they|who|then)\s)\breview\s+(?:your|the|this)\s+(?:application|submission|answers|entries|responses|information|details|summary|request)\b/i, "a review step"],
  [/\bsummary\s+of\s+(?:your|the|this)\s+(?:application|request|submission|answers|entries)\b/i, "a summary of the application"],
  [/\b(?:final|last)\s+step\b/i, "the final step"],
  [/\b(?:you(?:'ve|\s+have)?\s+entered|(?:entered|provided|shown)\s+above)\b/i, "a page that shows what was entered"],
  [/\bconfirm\s+(?:and|&)\s+submit\b|\bready\s+to\s+(?:be\s+)?(?:submit|submitted|file|filed|send|sent)\b/i, "a ready-to-submit step"],
];
// "Step 6 of 6", "Page five of five", "Part 3/3": the last step, digits or words.
const STEP_N_OF_N = /\b(?:step|page|part|screen|section)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*(?:of|\/)\s*(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/gi;
const NUMBER_WORD: Record<string, string> = { one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12" };
const numberOf = (w: string): string => NUMBER_WORD[String(w).toLowerCase()] ?? String(w);

/** The page's text as sentences: split on . ! ? ; and line breaks — never on a "." between two digits
 *  ("$250.00" stays whole). */
export const infoPageSentences = (text: string): string[] =>
  String(text ?? "").split(/(?<!\d)\.|\.(?!\d)|[!?;\n\r]+|\s{3,}/).map(collapse).filter(Boolean);

/** A sentence that refers back to the one before it ("This …", "Doing so …", "It …"): the pair is
 *  judged as one. Only a follow-up that opens with a word pointing back is coupled — "click Next. Do
 *  not submit a second request" is two sentences. */
const REFERS_BACK = /^(?:this|that|doing\s+so|it|which|these|clicking\s+(?:it|this|there)|pressing\s+(?:it|this))\b/i;

// ---------------------------------------------------------------------------------------------
// ROUND 3 — CONSERVATIVE ALLOW-LIST DEFAULTS (the synonym class closes rather than growing a list).
//
// A1 MONEY       any currency amount anywhere in the page's text ("$" or "USD" followed by a digit,
//                "dollars"), or a percentage in a sentence about a fee / charge / deposit / balance /
//                account, refuses (condition 2). Read on the WHOLE text before it is split.
// A2 THE CLICK   every sentence that names the forward action — a click verb with the forward label
//                (or "next" / "continue" / "button" / "arrow" / "below") within five words of it, "by
//                continuing", "when you continue", "the Next button", the forward control as the
//                sentence's subject ("Next will …", "Continue sends …", "Next: …"), going-on as the
//                subject, or a follow-up sentence that refers back to one — may say ONLY where the
//                click takes the applicant: EVERY word of it must be on the navigational allow-list
//                below (begin, start, continue, proceed, go, move, advance, open, see, view, read,
//                return, get started, "to the form / next page / next step / questions", or nothing:
//                "scroll down and click Next"). Anything else — transmit, forward, lodge, finish,
//                deliver, route, create, issue, receive, bind, accept, apply, file, send, submit, sign,
//                pay, bill, debit, a body or person it goes to — refuses (condition 3) BY
//                CONSTRUCTION, not by a list of bad words. "your application" (or request / permit /
//                form) may only follow begin / start / continue / open / view / see / read / to / of /
//                on / with: "Next takes your application" refuses. One leading precondition is set
//                aside when it only says the applicant is READY ("If you have the documents you
//                need to apply," / "When you have everything ready,"); any other precondition is
//                held to the same allow-list ("If you accept the terms, click Next" refuses).
// A3 STATEMENTS  any sentence with a first-person subject ("I", "I'm", "I have"), or that says
//                binding / bound by / legally / initial(s) / under penalty / declare / affirm / attest
//                / swear / acknowledge, refuses (condition 2).
// A4 HEADINGS    a heading that reads as review / summary / confirm / final / certification /
//                signature / payment / checkout / submit refuses (condition 3); unread headings refuse.
// The round-1/2 refusals (performative wording, commit words tied to the click, review steps, the
// last step "N of N" in digits or words, "final review") are kept as extra.
// ---------------------------------------------------------------------------------------------

const CURRENCY = /(?:\$|\bUSD)\s?\d|\b\d[\d,]*(?:\.\d+)?\s?(?:USD|dollars?)\b|\bdollars?\b/i;
const PERCENT = /\d\s?%|\bper\s?cent\b/i;
const MONEY_NOUN = /\b(?:fees?|charges?|charged|deposits?|balances?|accounts?|costs?|payments?|prices?|tax(?:es)?|surcharges?|escrow|billed|billing|invoice\w*)\b/i;
// A1b (round-3 review: a charge with no "$" amount). Stored value, anywhere in the page's text:
// an information page with nothing to send has no business naming a balance, a deposit, an escrow
// or prepaid account, funds or a card. A menu's "Bills" link and "you will be told how to pay any
// fees" (information about LATER) are not matched.
const STORED_VALUE = /\b(?:escrow\w*|trust\s+accounts?|deposit(?:s|ed|ing)?|balances?|pre-?paid|pre-?pay(?:ment)?s?|funds?|funded|funding|wallet|stored\s+value|retainer|cards?|account\s+credits?|(?:ending|ends)\s+(?:in|with))\b/i;
// Money moving, anywhere in the page's text, whatever it moves.
const MONEY_MOVES = /\b(?:debit(?:s|ed|ing)?|deduct\w*|withdraw\w*|withdrew|billed|bills?\s+(?:you|your|the\s+account)|invoiced|refund\w*|remit\w*|reimburs\w*)\b/i;
// Words that move money only when the sentence also names money or stored value ("drawn from",
// "collected", "reduced", "taken from", "comes out of", "applied to", "covers") — so "plan
// drawings", "once you have collected your documents" and "information taken from your plans" pass.
const MONEY_MOVES_NEAR = /\b(?:(?:draws?|drawn|drew|drawing)\s+(?:from|on|down|against)|collect\w*|reduc\w*|tak(?:e|es|en|ing)\s+(?:out\s+)?(?:of|from)|took\s+(?:out\s+)?(?:of|from)|comes?\s+out\s+of|came\s+out\s+of|appl(?:y|ies|ied)\s+(?:to|against)|cover(?:s|ed|ing)?|charg\w*|pa(?:y|ys|id|ying)\s+(?:for|from|out)|settle\w*|transfer\w*|hold(?:s|ing)?|held|lock(?:s|ed)?|reserv\w*|captur\w*|authori[sz]\w*)\b/i;
// A consent, acceptance, agreement or authorisation, anywhere in the page's text: recorded on a page
// or not, an information page with nothing to send asks for none.
const CONSENT_WORD = /\b(?:consent\w*|accept(?:s|ed|ing|ance|ances)?|agree(?:s|d|ing|ment|ments)?|authori[sz](?:e|es|ed|ing|ation|ations))\b/i;
// A sentence about THIS page itself ("at this step", "on this screen", "here", "when this screen is
// completed"): held to the same navigational allow-list as the click's own sentence.
const PAGE_SELF = /\b(?:(?:this|the\s+current|the\s+present)\s+(?:step|screen|page|point|stage)|here)\b/i;
// A sentence right after the click's sentence that carries on from it ("Click Next. Your account is
// THEN debited …"): held to the allow-list too.
const FOLLOW_ON = /\b(?:then|now|immediately|afterwards?|thereafter|thereupon|subsequently|automatically|at\s+(?:that|this|which)\s+(?:point|time|moment|stage)|at\s+the\s+same\s+time|when\s+you\s+do|once\s+you\s+do|as\s+a\s+result|after\s+(?:that|this|which))\b/i;

const CLICK_VERB = /^(?:click|clicks|clicked|clicking|press|presses|pressed|pressing|tap|taps|tapped|tapping|select|selects|selected|selecting|hit|hits|hitting|choose|chooses|choosing|chose|push|pushes|pushed|pushing)$/;
/** Words a click verb points at when it names the forward control (besides the control's own label). */
const FORWARD_WORD = /^(?:next|continue|proceed|forward|button|arrow|below)$/;
/** Going on named without a click verb ("by continuing", "when you continue", "upon proceeding"). */
const CONTINUE_REF = /\b(?:by\s+(?:continuing|proceeding|advancing|moving\s+(?:on|forward)|going\s+(?:on|forward))|(?:when|once|if|after|upon|as\s+soon\s+as)\s+you\s+(?:continue|proceed|advance|move|go\s+(?:on|forward|to\s+the\s+next)|leave|navigate)|upon\s+(?:continuing|proceeding|advancing)|(?:advancing|leaving|navigating)\s+(?:past|from|beyond|this)|(?:past|leave|leaving|beyond)\s+this\s+(?:page|step|screen)|(?:next|following)\s+(?:page|step|screen|section))\b/i;
/** THE NAVIGATIONAL ALLOW-LIST: every word a sentence naming the forward action may carry. */
const NAV_ALLOWED = new Set<string>([
  // the click itself
  "click", "clicks", "clicked", "clicking", "press", "presses", "pressed", "pressing", "tap", "taps", "tapped", "tapping", "select", "selects", "selected", "selecting",
  "hit", "hits", "hitting", "choose", "chooses", "choosing", "chose", "push", "pushes", "pushed", "pushing", "scroll", "scrolls", "scrolled", "scrolling",
  "next", "continue", "proceed", "previous", "back", "button", "buttons", "arrow", "link", "tab", "key", "icon", "below", "above", "down", "up",
  // where it takes the applicant (navigational consequence only)
  "begin", "begins", "beginning", "began", "start", "starts", "starting", "started", "continues", "continued", "continuing", "proceeds", "proceeded", "proceeding",
  "go", "goes", "going", "gone", "went", "move", "moves", "moved", "moving", "advance", "advances", "advanced", "advancing", "open", "opens", "opened", "opening",
  "see", "sees", "seeing", "view", "views", "viewing", "viewed", "read", "reads", "reading", "return", "returns", "returned", "returning", "get", "gets", "getting",
  "take", "takes", "taking", "taken", "took", "bring", "brings", "bringing", "brought", "lead", "leads", "leading", "led", "show", "shows", "shown", "display", "displays", "displayed",
  "navigate", "navigates", "navigated",
  // the places it goes to
  "page", "pages", "form", "forms", "step", "steps", "screen", "screens", "section", "sections", "question", "questions", "application", "applications", "request", "requests",
  "permit", "wizard", "bottom", "top", "end", "rest", "part", "first", "following", "remaining", "information", "more", "all", "online",
  // reading this page ("please read the instructions on this page carefully before you begin")
  "carefully", "before", "instructions", "contents", "content", "details", "listed", "described", "explained", "entire", "whole",
  // function words
  "a", "an", "the", "to", "of", "on", "in", "into", "onto", "at", "for", "from", "with", "by", "upon", "as", "soon", "this", "that", "these", "those", "it", "its",
  "you", "your", "you'll", "will", "would", "can", "may", "be", "is", "are", "then", "now", "please", "just", "simply", "here", "there", "and", "or", "when", "once", "after", "if", "ready",
]);
/** The objects only a navigational verb may take ("begin your application"; never "takes your application"). */
const NAV_OBJECT = /^(?:application|applications|request|requests|permit|form|forms)$/;
const NAV_OBJECT_LEAD = /^(?:begin|begins|beginning|start|starts|starting|started|continue|continues|continuing|open|opens|opening|view|views|viewing|see|read|to|of|on|with|into)$/;
const DETERMINER = /^(?:your|the|this|a|an|permit)$/;
/** A leading precondition that only says the applicant is READY — set aside (never the click's effect). */
const READINESS = /^(?:if|when|once)\s+you(?:\s+already|\s+now)?\s+(?:have\s+(?:gathered|collected|prepared|read\s+(?:this|the\s+above|everything))|have|know|are\s+ready)(?:\s+(?:all\s+(?:of\s+)?)?(?:the\s+|your\s+)?(?:information|documents?|details|materials|everything|what|this)(?:\s+(?:that\s+)?you(?:\s+will)?\s+need|\s+needed|\s+required)?)?(?:\s+(?:to\s+(?:apply|start|begin|get\s+started|continue|proceed)|for\s+(?:your|this|the)\s+(?:application|request|permit)))?(?:\s+ready)?$/i;
/** A first-person statement (A3): "I", "I'm", "I've" — a word of its own ("I-5" is a road). */
const FIRST_PERSON = /(?:^|[^\w'’-])I(?:['’](?:m|ve|ll|d))?(?![\w'’-])/;
/** A binding, legal or acknowledging statement (A3). */
const BINDING = /\b(?:binding|binds?|bound\s+by|legally|initials?|initial(?:l)?ed|initialing|under\s+penalty|declar\w*|affirm\w*|attest\w*|swear\w*|sworn|acknowledg\w*|constitut\w*\s+(?:your\s+|an?\s+)?(?:acceptance|agreement|consent|acknowledg\w*|signature))\b/i;
/** A heading that reads as review / summary / confirm / final / certification / signature / payment /
 *  checkout / submit (A4). "Sign in / out / up" and "Terms, policies" are not. */
const HEADING_COMMIT = /\b(?:overview\s+of|your\s+(?:application|request|submission|answers|entries|responses)|review\w*|summar\w*|confirm\w*|final\w*|certif\w*|attest\w*|signature\w*|sign(?!\s*(?:in|out|up|on)\b)|signing|e-?sign\w*|pay|pays|paying|payment\w*|checkout|check\s*out|submit\w*|submission\w*|declaration\w*|acknowledg\w*|consent\w*|agreement\w*|perjury|fees?|charges?|deposit\w*|billing|invoice\w*|escrow\w*|balance\w*|funds?)\b/i;

const wordsOf = (s: string): string[] => collapse(s).toLowerCase().replace(/’/g, "'").split(/[^a-z0-9']+/).map((w) => w.replace(/^'+|'+$/g, "")).filter(Boolean);
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Does this sentence name the forward action? (A2.) `labels`: the forward control's own label(s). */
export function infoPageNamesForwardAction(sentence: string, labels: ReadonlyArray<string>): boolean {
  const s = collapse(sentence);
  const words = wordsOf(s);
  const labelWords = labels.map((l) => wordsOf(l)).filter((w) => w.length);
  const isForwardAt = (i: number): boolean => FORWARD_WORD.test(words[i] ?? "") || labelWords.some((lw) => lw.every((w, k) => words[i + k] === w));
  // A click verb with the forward control within five words of it ("click \"Next\"", "press the
  // Continue button", "hit the button below") — "select the nearest cross street" is not one.
  for (let i = 0; i < words.length; i++) {
    if (CLICK_VERB.test(words[i])) for (let k = i + 1; k <= i + 5 && k < words.length; k++) if (isForwardAt(k)) return true;
  }
  if (CONTINUE_REF.test(s) || CLICK_REF_LEAD_START.test(s) || CLICK_REF_LEAD_BLOCK.test(s)) return true;
  const fwdWords = ["next", "continue", "proceed", "forward", ...labels.map((l) => collapse(l).toLowerCase()).filter(Boolean)];
  const fwd = fwdWords.map(escapeRe).join("|");
  const q = `["“”'‘’]?`;
  // "the Next button" / "a Continue link".
  if (new RegExp(`\\b(?:the|a)\\s+${q}(?:${fwd})${q}\\s+(?:button|link|arrow|control|key|tab)\\b`, "i").test(s)) return true;
  // The forward control as the subject: "Next will …", "\"Continue\" then …", "next sends …".
  if (new RegExp(`(?:^|[^\\w])${q}(?:${fwd})${q}\\s+(?:will|would|shall|can|may|then|also|automatically|immediately|now)\\b`, "i").test(s)) return true;
  if (new RegExp(`\\b(?:next|continue|proceed)\\s+(?:sends?|submits?|files?|signs?|charges?|pays?|certif\\w*|completes?|finali[sz]es?|confirms?|accepts?|agrees?)\\b`, "i").test(s)) return true;
  // …at the start, followed by a colon or a lower-case word ("Next debits …", "continue sends it",
  // "Next: your application …") — never a capitalised one (a nav strip "Previous Next Privacy policy").
  const first = /^["“”'‘’]?([A-Za-z]+)["“”'‘’]?(\s*:|\s+([A-Za-z]))?/.exec(s);
  if (first && fwdWords.includes(first[1].toLowerCase()) && first[2] && (/:/.test(first[2]) || (first[3] && first[3] === first[3].toLowerCase()))) return true;
  // …or mid-run, CAPITALISED as the control is, then a lower-case word: a heading glued to its
  // paragraph ("Before you start Next delivers your request …"). "the next page" is lower-case.
  const capital = ["Next", "Continue", "Proceed", ...labels.map((l) => collapse(l)).filter((l) => /^[A-Z]/.test(l))].map(escapeRe).join("|");
  if (new RegExp(`(?:^|[^\\w])${q}(?:${capital})${q}\\s+[a-z]`).test(s)) return true;
  return false;
}

/** The words of a sentence naming the forward action that are NOT navigational (A2): empty = it only
 *  says where the click takes the applicant. A leading READINESS precondition is set aside. */
export function infoPageForwardSentenceExtraWords(sentence: string): string[] {
  let s = collapse(sentence);
  const lead = /^((?:if|when|once)\s+you\b[^,]*),\s*/i.exec(s);
  if (lead && READINESS.test(collapse(lead[1]))) s = s.slice(lead[0].length);
  const words = wordsOf(s);
  const extra: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^\d+$/.test(w)) continue;
    if (!NAV_ALLOWED.has(w)) { extra.push(w); continue; }
    if (NAV_OBJECT.test(w)) {
      // Back over determiners / modifiers to the word that governs this object.
      let j = i - 1;
      while (j >= 0 && DETERMINER.test(words[j])) j--;
      if (j >= 0 && j < i - 1 && !NAV_OBJECT_LEAD.test(words[j])) extra.push(`${words[j]} … ${w}`);
    }
  }
  return Array.from(new Set(extra));
}

/** A1-A4: the round-3 allow-list defaults over the page's text and headings. `forwardLabels`: the
 *  forward control's own label(s). Pure. */
export function infoPageConservativeTextRefusals(text: string, headings: ReadonlyArray<string>, forwardLabels: ReadonlyArray<string>): InfoPageAutoPassRefusal[] {
  const out: InfoPageAutoPassRefusal[] = [];
  const seen = new Set<string>();
  const add = (condition: 2 | 3, why: string): void => { if (!seen.has(why)) { seen.add(why); out.push({ condition, why }); } };
  const quote = (s: string): string => collapse(s).replace(/\d/g, "#").slice(0, 70);
  const whole = String(text ?? "");
  // A1 — money, on the whole text first.
  const cur = CURRENCY.exec(whole);
  if (cur) add(2, `the page's text names an amount of money ("${quote(cur[0])}") — an information page with nothing to send names none`);
  const sentences = infoPageSentences(whole);
  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    if (PERCENT.test(s) && MONEY_NOUN.test(s)) add(2, `the page's text ties a percentage to a fee, charge, deposit, balance or account ("${quote(s)}")`);
    // A1b — stored value, money moving, a bare number beside money, a consent — anywhere.
    const stored = STORED_VALUE.exec(s);
    if (stored) add(2, `the page's text names stored value ("${quote(stored[0])}" in "${quote(s)}")`);
    const moves = MONEY_MOVES.exec(s);
    if (moves) add(2, `the page's text moves money ("${quote(moves[0])}" in "${quote(s)}")`);
    const moneyHere = MONEY_NOUN.test(s) || !!stored;
    const near = moneyHere ? MONEY_MOVES_NEAR.exec(s) : null;
    if (near) add(2, `the page's text moves money ("${quote(near[0])}" beside a fee, charge, deposit or balance in "${quote(s)}")`);
    if (moneyHere && /\d/.test(s)) add(2, `the page's text puts a number beside a fee, charge, deposit or balance ("${quote(s)}")`);
    const consent = CONSENT_WORD.exec(s);
    if (consent) add(2, `the page's text names a consent, acceptance, agreement or authorisation ("${quote(consent[0])}" in "${quote(s)}")`);
    // A3 — statements.
    if (FIRST_PERSON.test(s)) add(2, `the page's text has a first-person statement ("${quote(s)}")`);
    const bind = BINDING.exec(s);
    if (bind) add(2, `the page's text reads as binding, legal or an acknowledgement ("${quote(bind[0])}" in "${quote(s)}")`);
    // A2 — the forward action's sentence, and a follow-up that refers back to one.
    const forward = infoPageNamesForwardAction(s, forwardLabels);
    const afterForward = !forward && i > 0 && infoPageNamesForwardAction(sentences[i - 1], forwardLabels);
    const followUp = afterForward && REFERS_BACK.test(s);
    // A sentence right after the click's that carries on from it, or one about this page itself, is
    // held to the same allow-list (round-3 review: "Click Next. Your escrow account is then debited",
    // "… is deducted on this screen").
    const carriesOn = afterForward && !followUp && FOLLOW_ON.test(s);
    // About this page: only the glued block that names it is judged — a heading or menu run into the
    // sentence with no full stop ("ZZ Permit Center Before you start Please read this page") starts a
    // new block at a capital after a lower-case word, and the block's own first word is judged with it
    // (so "… with the Bureau on this screen" still refuses on "bureau").
    const selfBlocks = !forward && !followUp && !carriesOn && PAGE_SELF.test(s)
      ? s.split(/(?<=[a-z0-9'’")\]])\s+(?=[A-Z])/).filter((b) => PAGE_SELF.test(b)) : [];
    const pageSelf = selfBlocks.length > 0;
    if (forward || followUp || carriesOn || pageSelf) {
      const extra = pageSelf ? Array.from(new Set(selfBlocks.flatMap((b) => infoPageForwardSentenceExtraWords(b))))
        : infoPageForwardSentenceExtraWords(followUp ? s.replace(REFERS_BACK, "") : s);
      if (extra.length) {
        const what = forward || followUp ? "says the forward click does more than move to the next page"
          : carriesOn ? "says something follows the forward click besides the next page"
          : "says this page itself does more than show information";
        add(3, `the page's text ${what} ("${quote(extra.slice(0, 4).join(", "))}" in "${quote(s)}")`);
      }
    }
  }
  // A4 — headings.
  for (const h of headings) {
    if (HEADING_COMMIT.test(collapse(h))) add(3, `a heading reads as review, summary, confirmation, final step, certification, signature, payment or submission ("${quote(h)}")`);
  }
  return out;
}

/** Every reason the page's own words make it more than an information page, each with its
 *  condition (2: certify / sign / consent / charge; 3: submit / send / file, review step). Pure. */
export function infoPageCommitTextRefusals(text: string): InfoPageAutoPassRefusal[] {
  const out: InfoPageAutoPassRefusal[] = [];
  const seen = new Set<string>();
  const add = (condition: 2 | 3, why: string): void => { if (!seen.has(why)) { seen.add(why); out.push({ condition, why }); } };
  const quote = (s: string): string => collapse(s).replace(/\d/g, "#").slice(0, 70);
  const sentences = infoPageSentences(text);
  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    if (i > 0 && REFERS_BACK.test(s) && CLICK_REF.test(sentences[i - 1])) {
      const commit = COMMIT_WORD.exec(s);
      if (commit) {
        const w = commit[0].toLowerCase();
        add(/^(?:submit|send|sent|fil|finali|complete|confirm)/.test(w) ? 3 : 2, `the page's text ties the forward click to "${quote(commit[0])}" ("${quote(`${sentences[i - 1]}. ${s}`)}")`);
      }
    }
    for (const [re, what, condition] of PERFORMATIVE) {
      const m = re.exec(s);
      if (m) add(condition, `the page's text reads as ${what} ("${quote(m[0])}" in "${quote(s)}")`);
    }
    const click = CLICK_REF.exec(s);
    const commit = click ? COMMIT_WORD.exec(s) : null;
    if (click && commit) {
      const w = commit[0].toLowerCase();
      const cond: 2 | 3 = /^(?:submit|send|sent|fil|finali|complete|confirm)/.test(w) ? 3 : 2;
      add(cond, `the page's text ties the forward click to "${quote(commit[0])}" ("${quote(s)}")`);
    }
    for (const [re, what] of REVIEW_STEP) {
      const m = re.exec(s);
      if (m) add(3, `the page's text reads as ${what} ("${quote(m[0])}")`);
    }
    for (const m of s.matchAll(STEP_N_OF_N)) {
      if (numberOf(m[1]) === numberOf(m[2])) add(3, `the page's text says it is the last step ("${quote(m[0])}")`);
    }
    if (/\bfinal\s+(?:review|check|page|screen)\b/i.test(s)) add(3, `the page's text reads as a final review ("${quote(s)}")`);
  }
  return out;
}

/** The form's action PATH reads as certifying, consenting, signing, submitting, finalizing or paying
 *  (word by word: "/apply/certify", "/wizard/finalizeApplication"; never "/profile"). */
const ACTION_COMMIT_WORD = /^(?:lodge\w*|commit\w*|finish\w*|issue|issues|issued|issuance|transmit\w*|process|processing|processed|deliver\w*|submit\w*|finali[sz]\w*|certif\w*|attest\w*|consent\w*|agree\w*|accept\w*|sign|signs|signed|signing|signature\w*|esign\w*|confirm\w*|complete|completion|file|filing|send|pay|payment\w*|checkout|charge\w*|perjury|authori[sz]\w*)$/;
export function infoPageActionPathCommitWord(actionWhere: string | null | undefined): string {
  let path = "";
  try { path = new URL(String(actionWhere ?? "")).pathname; } catch { path = String(actionWhere ?? ""); }
  const words = path.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/).filter(Boolean);
  return words.find((w) => ACTION_COMMIT_WORD.test(w)) ?? "";
}

/** Condition 6: is the page's host the AUTHORITY'S OWN? A host on a domain a person verified for the
 *  authority, or a GOVERNMENT host on the same registrable domain as an address the run entered the
 *  authority's portal on. Any other government host (another agency's) is not. */
export function infoPageAuthorityHostRefusal(pageUrl: string, verifiedAuthorityHosts: ReadonlyArray<string>, entryUrls: ReadonlyArray<string>): string {
  const host = sourceHostOf(pageUrl);
  if (!host) return "the page's address is not an http(s) address";
  const site = registrableDomain(host);
  if (!site || !site.includes(".")) return "the page's host has no registrable domain";
  // ROUND 3 (G), AT THE PREDICATE: a permit platform's host (Accela, Tyler, …: isPermitPlatformHost,
  // the one list) is shared by many tenants — on sibling hosts AND on one host by path — so a verified
  // entry that is a platform host satisfies nothing, and a page on a platform host is never the
  // authority's own by a verified domain (whatever the caller hands; personVerifiedAuthorityHosts
  // already drops them, this does not rely on it).
  const verified = !isPermitPlatformHost(host) && verifiedAuthorityHosts.some((h) => {
    const vh = String(h ?? "").replace(/^https?:\/\//i, "").split("/")[0].toLowerCase();
    if (!vh || isPermitPlatformHost(vh)) return false;
    const v = registrableDomain(vh);
    return !!v && v.includes(".") && v === site;
  });
  if (verified) return "";
  if (!isGovernmentHost(host)) return "the page's host is not a government domain or a domain a person verified as the authority's own";
  // The HOST the run entered on, not only its registrable domain: a state's shared government domain
  // (ca.gov, oregon.gov, ny.gov …) carries many agencies on sibling hosts, so the same registrable
  // domain is not the same authority. A sibling host of the authority's own passes only when a person
  // verified that domain for the authority (above).
  const bare = (h: string): string => h.replace(/^www\./, "");
  const entered = entryUrls.map((u) => sourceHostOf(String(u ?? ""))).filter(Boolean).map(bare);
  if (!entered.length) return "the run did not say which address it entered the authority's portal on";
  if (!entered.includes(bare(host))) {
    return entered.some((e) => registrableDomain(e) === site)
      ? `the page is on ${host}, not on the host the run entered the authority's portal on (a sibling host of a government domain may be another agency's)`
      : `the page is on ${site}, not on the domain the run entered the authority's portal on (another agency's government host is not the authority's own)`;
  }
  return "";
}

/** Which condition a shape refusal (infoPageShapeRefusals — the existing reading, unchanged) names. */
const conditionOfShapeRefusal = (why: string): 1 | 2 | 3 | 4 => {
  if (/amount due|never pays/.test(why)) return 2;
  if (/names a draft|record number/.test(why)) return 3;
  if (/fillable control|file input|custom element|frame\(s\)|field\(s\) beyond|hidden input|summary|tenant mask|encoded as/.test(why)) return 1;
  return 4;
};

/** EVERY reason this page may NOT be passed automatically, each with its condition. Empty only when
 *  conditions 1-6 and the cap all hold. */
export function infoPageAutoPassRefusals(ctx: InfoPageAutoPassContext | null | undefined): InfoPageAutoPassRefusal[] {
  if (!ctx) return [{ condition: 1, why: "no context" }];
  const out: InfoPageAutoPassRefusal[] = [];
  const add = (condition: InfoPageAutoPassRefusal["condition"], why: string): void => { out.push({ condition, why }); };

  // 1 + 4 (and the shape halves of 2 and 3): the existing structural reading of an information page.
  const shape = ctx.shape;
  if (!shape) add(1, "the page and the request its forward control would send could not be read");
  else for (const why of infoPageShapeRefusals(shape)) add(conditionOfShapeRefusal(why), why);
  const nav = ctx.nav;
  // The page's whole text: the document's, and the text inside its open shadow roots, which the
  // identity's textContent does not reach (portalSafety infoPageNavControlsInPage reads them). Either
  // unread = refused.
  const shadowText = nav && nav.ok === true ? (typeof nav.shadowText === "string" ? nav.shadowText : null) : "";
  const text = typeof ctx.text === "string" ? ctx.text : null;
  if (text === null) add(1, "the page's text was not read");
  if (shadowText === null) add(2, "the text inside the page's shadow roots was not read");
  const wholeText = text === null ? null : `${text}${shadowText ? ` ${shadowText}` : ""}`;

  // 2. NOTHING TO PAY OR SIGN.
  const labels = shape && Array.isArray(shape.controlLabels) ? shape.controlLabels.map(collapse) : [];
  const submitters = nav && nav.ok === true && Array.isArray(nav.submitters) ? nav.submitters.map(collapse) : [];
  if (nav && nav.ok === true) {
    if (!(typeof nav.drawSurfaces === "number" && Number.isFinite(nav.drawSurfaces))) add(2, "the page was not read for a signature surface");
    else if (nav.drawSurfaces > 0) add(2, "the page carries a drawing surface (a signature pad)");
  }
  const consent = [...labels, ...submitters].find((l) => isAcceptTermsLabel(l) || isSignatureRequestControl(l));
  if (consent) add(2, `the page offers "${consent.slice(0, 40)}", an accept-, agree-, certify- or signature-worded control`);
  // 2 + 3: WHAT THE PAGE SAYS the click (or the page) does — certify, sign, consent, charge, submit,
  // send, file — and whether it reads as a review / summary / last step.
  if (wholeText !== null) for (const r of infoPageCommitTextRefusals(wholeText)) out.push(r);
  // 2 + 3, ROUND 3: the conservative allow-list defaults (A1 money, A2 the forward sentence, A3
  // statements, A4 headings). The forward control's own label counts as a forward word ("Start").
  const headings = Array.isArray(ctx.headings) ? ctx.headings.map((h) => collapse(h)) : null;
  if (headings === null) add(3, "the page's headings were not read");
  const forwardLabels = Array.from(new Set([shape ? collapse(shape.controlLabel) : "", ...submitters.filter((l) => isInterstitialForwardLabel(l))].filter(Boolean)));
  if (shape && !collapse(shape.controlLabel)) add(3, "the forward control's label was not read");
  if (wholeText !== null) for (const r of infoPageConservativeTextRefusals(wholeText, headings ?? [], forwardLabels)) out.push(r);

  // 3. NOTHING FILED YET — the existing confirmation reader.
  if (wholeText !== null) {
    const outcome = classifySubmissionText(wholeText);
    if (outcome.verdict === "accepted" || (outcome.verdict === "unknown" && outcome.evidence)) add(3, "the page reads as a confirmation (a record / confirmation number or filed wording)");
    if (infoPageTextHasDraftNotice(wholeText) && !(shape && shape.draftNotice)) add(3, "the page names a draft, an application in progress or an application / record number");
    // The existing record-number reader (a code after a record word: "Request number 4471",
    // "Confirmation: KXQ-PLM-ZRT") — the one the after-check uses — asked of the page itself.
    if (infoPageLabeledCodes(wholeText).length) add(3, "the page shows a record, request or confirmation number");
  }

  // 4. ONLY NAVIGATION — the form's own submit-capable controls.
  if (!nav) add(4, "the forward control's form was not read");
  else if (nav.ok !== true) add(4, `the forward control's form could not be read${nav.why ? `: ${String(nav.why).slice(0, 80)}` : ""}`);
  else if (!Array.isArray(nav.submitters) || !nav.submitters.length) add(4, "the forward control's form names no submit control");
  else {
    const other = submitters.find((l) => !l || isCommitWorded(l) || !(isInterstitialForwardLabel(l) || isInfoPageBackOrCancelLabel(l)));
    if (other !== undefined) add(4, `the form offers "${other.slice(0, 40) || "(an unlabelled control)"}", which is not a forward, back or cancel control`);
  }
  // 4. …and the REQUEST itself: no commit wording in the control's name or value, a hidden input's
  // name or a READABLE hidden value (an opaque token — a view state — is not read: infoPagePass
  // infoPageRequestCommitWords; what it may carry is server-held state, which condition 5's prior-
  // progress refusal answers), and an action path that does not read as certify / consent / sign /
  // submit / finalize / pay.
  if (shape) {
    if (!Array.isArray(shape.requestCommitWords)) add(4, "the request was not read for commit wording (a digest from before this check)");
    else for (const w of shape.requestCommitWords.slice(0, 4)) add(4, `the request reads as committing something (${String(w).slice(0, 80)})`);
    const pathWord = infoPageActionPathCommitWord(shape.actionWhere);
    if (pathWord) add(4, `the form's action path reads as "${pathWord}"`);
  }

  // 5. BEFORE THE FIRST ENTRY.
  if (!Array.isArray(ctx.entered)) add(5, "whether the run entered anything before this page was not read");
  else for (const why of ctx.entered) add(5, String(why));
  if (!Array.isArray(ctx.projectValueHits)) add(5, "the page was not checked for the project's own values");
  else for (const why of ctx.projectValueHits) add(5, String(why));

  // 6. THE AUTHORITY'S OWN HOST.
  const url = String(ctx.pageUrl ?? "");
  if (!Array.isArray(ctx.verifiedAuthorityHosts)) add(6, "the authority's verified domains were not given");
  else if (!Array.isArray(ctx.entryUrls)) add(6, "the address the run entered the authority's portal on was not given");
  else {
    const why = infoPageAuthorityHostRefusal(url, ctx.verifiedAuthorityHosts, ctx.entryUrls);
    if (why) add(6, why);
  }
  if (shape && url) {
    let origin = "";
    try { origin = new URL(url).origin; } catch { origin = ""; }
    if (!origin || origin !== shape.pageOrigin) add(6, "the page's address is not the one whose identity was read");
  }

  // 7. Switched off (an incident, or a person) — only a real "no" passes.
  if (ctx.switchedOff !== false) add(7, ctx.switchedOff === true ? "automatic passing is switched off for this page until a named person re-enables it" : "whether automatic passing is switched off for this page was not read");

  // 8. THE CAP — and never the same page twice on one run (per JOB: a retry carries both).
  if (ctx.passedOnThisRun !== false) add(8, ctx.passedOnThisRun === true ? "this page was already passed automatically once on this run" : "whether this page was already passed on this run was not read");
  if (!(typeof ctx.inARow === "number" && Number.isFinite(ctx.inARow) && ctx.inARow >= 0)) add(8, "the run did not count its automatic passes");
  else if (ctx.inARow >= MAX_INFO_PAGE_AUTO_PASSES_IN_A_ROW) add(8, `the run already passed ${ctx.inARow} information pages in a row automatically — a person looks at the next one`);
  return out;
}

/** THE decision: may this information page be passed with no person? */
export function mayAutoPassInfoPage(ctx: InfoPageAutoPassContext | null | undefined): boolean {
  return infoPageAutoPassRefusals(ctx).length === 0;
}

/** The refusals as one line per condition, for a person ("which condition failed"). */
export function infoPageAutoPassRefusalLines(refusals: ReadonlyArray<InfoPageAutoPassRefusal>): string[] {
  return refusals.map((r) => `condition ${r.condition}: ${r.why}`);
}
