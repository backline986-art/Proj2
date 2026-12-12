// ONE MODULE ANSWERS EACH PORTAL SAFETY QUESTION.
//
// Before this file, "is this a final submit", "is this a fee payment" and "is this field a
// secret" each had five to eleven separate answers spread over the learner, replay, the two
// human recorders, the network recorder and the LLM post-filter — and they disagreed. The
// recorder's OFF_LIMITS list lacked "continue application" (Accela's filing control on its
// review page), replay's SUBMIT_KEYWORDS lacked it too, humanCapture refused a contractor's
// licence expiry as a payment card, and the recorder called any name containing "parameter" a
// secret because it matched bare `meter`. Each drift was fixed where it was found and came back
// through the next copy. This is the one copy.
//
// Contract:
//   - PURE. Nothing here touches the DOM, the network or the database. The only outside input
//     is the PORTAL_ALLOW_FINAL_SUBMIT switch, and even that is read by the caller through
//     finalSubmitEnvAllows() and passed in — mayClickFinalSubmit never reads process.env.
//   - SAME BYTES IN THE PAGE. Capture scripts run inside the portal page, where an import does
//     not exist. The label/field predicates are therefore built by one self-contained factory
//     (portalSafetyFactory) whose source is injected as PORTAL_SAFETY_IN_PAGE_SOURCE. Node calls
//     the factory once; the page evaluates the same function text. There is no second copy to
//     drift — portalSafety.test.ts and portalSafetyInPage.dom.smoke.ts pin that both sides give
//     identical answers over the golden list.
//   - BOOLEAN PREDICATES RETURN BOOLEANS. A gate that returns an object is truthy on refusal
//     (`if (mayClickFinalSubmit(x))` would always pass), so every "may I?" question returns a
//     plain boolean and its reasons come from a separately named function.
//   - AN UNKNOWN NEVER READS AS REASSURANCE. classifySubmissionText answers "accepted" only on
//     positive evidence; "Continue Application" is a submit unless the caller KNOWS the page is
//     still fillable.

// ---------------------------------------------------------------------------------------------
// Shared contract types (other groups build on these; kept here, not in types.ts)
// ---------------------------------------------------------------------------------------------

import type { RecipeSelector } from "./types";
import type { InfoPageIdentityMaterial } from "./infoPagePass";

/** What a page tells us about itself when classifying a control on it. Every field optional:
 *  an absent field means UNKNOWN, and each predicate says which way unknown falls. */
export interface ControlContext {
  /** true = the page shows no fillable input (a read-only review/summary page). An attachment
   *  widget (input[type=file]) does not make a page fillable: review pages carry one. */
  readOnlyPage?: boolean;
  /** Has this session entered any real form data yet (a fill, a select, or a check that is not
   *  a terms acknowledgment)? false = KNOWN nothing entered: a read-only page before the first
   *  fill is an entry disclaimer (Accela's CapApplyDisclaimer — terms text, an agree box and
   *  "Continue Application »"), which is a pass-through, never the review page. A session that
   *  starts mid-flow does not know, and leaves this undefined — never false. */
  formDataEntered?: boolean;
  /** true = the page NAMES itself the review step ("Step 3: Review", "Review and Submit" —
   *  reviewPageInPage; a "(Read-only)" section marker is not a name). Independent of readOnlyPage: a review page with a
   *  signature box or an attachment widget still files on its advance. */
  reviewPage?: boolean;
}

/** The identity of a form field as far as the secret/payment questions need it. Attribute
 *  NAMES and label text only — never the field's value. */
export interface FieldIdentity {
  label?: string | null;
  name?: string | null;
  id?: string | null;
  autocomplete?: string | null;
  type?: string | null;
  placeholder?: string | null;
  ariaLabel?: string | null;
}

/** How a click on a recorded control must be treated by a capture surface. */
export type RecordedClickClass =
  /** An ordinary control: capture it as a replayable step. */
  | "capture"
  /** Submit- or pay-worded: NEVER a replayable step. */
  | "blocked"
  /** Blocked AND it is the application's final filing click (the human just filed). */
  | "finalSubmit";

export type SubmissionVerdict = "accepted" | "rejected" | "unknown";

export interface SubmissionOutcome {
  verdict: SubmissionVerdict;
  /** The phrase that decided it (for the run record), or null when nothing did. */
  evidence: string | null;
}

/** A replay heal, identified by the step it healed and the recipe version it was read from —
 *  never by (action, note), which several steps can share. `performed` is true only when the
 *  healed step actually acted; a heal that resolved but never ran must not be persisted. */
export interface HealedStep {
  stepIndex: number;
  recipeVersion: number;
  action: string;
  note?: string;
  selector?: RecipeSelector;
  performed: boolean;
}

/** A named person's approval of ONE run. There is no standing per-recipe arm. */
export interface RunApproval {
  approver: string;
  runId: string;
}

export interface FinalSubmitContext {
  /** The door the filing goes through. Omitted = "portal" (the recorded final-submit click). */
  channel?: "portal";
  /** finalSubmitEnvAllows() — PORTAL_ALLOW_FINAL_SUBMIT=1 on this process. */
  envAllows: boolean;
  /** The approval for THIS run, or null. */
  runApproval: RunApproval | null;
  /** The run the click would happen in. The approval must name exactly this run. */
  runId: string;
  /** The step being executed is the recipe's single terminal isFinalSubmit step. */
  stepIsTerminalFlagged: boolean;
  /** isRecipeShapeValid(recipe.steps). */
  recipeShapeValid: boolean;
}

/**
 * THE EMAIL DOOR (#667): sending the application to an authority by email IS a filing (Helm ruling
 * 2026-11-09, rule 1 in full). Same gate as the portal click, read by the same function: a named
 * person's approval of exactly THIS run, its OWN process switch (FILING_EMAIL_ALLOW_SEND=1 — turning
 * portals on never turns email on), and a usable, person-verified filing-email record. One send per
 * filing: a track that already has a send on record (sent, in flight or failed) never sends again.
 */
export interface EmailFilingContext {
  channel: "email";
  /** filingEmailEnvAllows() — FILING_EMAIL_ALLOW_SEND=1 on this process. */
  envAllows: boolean;
  /** The approval for THIS run, or null. */
  runApproval: RunApproval | null;
  /** The run the send would happen in. The approval must name exactly this run. */
  runId: string;
  /** Why the authority's filing-email record is not usable (filingEmailRecordProblems). Empty = usable. */
  recordProblems: string[];
  /** A send for this track is already on record (sent, sending or failed): a retry never re-sends. */
  priorSendOnTrack: boolean;
  /** Reviewer blockers a vision verdict cached after the approval relaxed (#226): the approver saw them as blockers. */
  relaxedSinceApproval?: string[];
  /** Reviewer blockers released by a named person's override that was NOT in force at the approval
   *  (#640): recorded after it, or void then and applying again since. The approver saw them as blockers. */
  overriddenSinceApproval?: string[];
  /** Review-audit draft 01: why the approval's acknowledgements do not cover the measured warnings and
   *  unverified form mappings this filing carries now (backend approvalReviewItems.acknowledgementProblems). */
  unacknowledgedSinceApproval?: string[];
}

/** The minimum a recipe step must carry for the shape check. */
export interface ShapeStep {
  action: string;
  isFinalSubmit?: boolean;
  selector?: RecipeSelector | Record<string, unknown> | null;
}

// ---------------------------------------------------------------------------------------------
// The label / field predicates — ONE self-contained factory, run in Node and in the page
// ---------------------------------------------------------------------------------------------

/**
 * Builds every label/field predicate. SELF-CONTAINED ON PURPOSE: it references nothing outside
 * its own body, so its source text can be evaluated inside a portal page and behave exactly as
 * it does here. Do not hoist a regex or helper out of it — the page copy would lose it and the
 * capture script would fail closed (every click blocked) on a live recording.
 */
export function portalSafetyFactory() {
  // SUBMIT INTENT. Everything that files, finalises or commits an application. Word-bounded so
  // "Submittal Type", "Finished Floor Elevation" and "Resubmittal" do not match. The filing
  // verbs are more than "submit": the correction flow's "Resubmit", a signature-and-filing
  // "Sign and File", "e-File" and "File Permit" all file the application.
  const SUBMIT_WORDS =
    /\b(submit|submit application|file application|finali[sz]e|finish|complete application|send application|confirm submission|complete submission|place order|re-?submit|re-?file|e-?file|sign\s*(and|&)\s*(file|submit)|file\s+(application|permit))\b/i;
  // Accela's page advance on every page but the last, where the SAME control files the permit.
  const CONTINUE_APPLICATION = /\bcontinue\s+application\b/i;

  // PAY / FEE. The click-blocking list (it halts a real click, so it governs objects: "pay
  // fees", "make payment", a commit verb + "order"). Bare `pay` is in: "Pay", "Pay Later",
  // "Review and Pay" all passed earlier copies. `\bpay\b` cannot reach "Payee", "Payroll" or
  // "Repay" (no word boundary after "pay"). Bare `fee` is deliberately NOT here — "Fee Schedule"
  // is a link a replay may need to pass.
  const PAY_FEE =
    /\b(pay\s*(and|&)\s*submit|pay fees?|pay now|submit\s*(&|and)\s*pay|make payment|payments?|remit|invoices?|continue to payment|pay \$|add to cart|proceed to (payment|checkout)|checkout|fees? due|purchases?|buy now|(place|submit|confirm|complete|finali[sz]e)\s+(the\s+|my\s+|your\s+)?order|pay)\b/i;

  // THE FILING CLICK ITSELF — narrower than SUBMIT_WORDS. A mid-flow "Submit Documents" or
  // "Submit for Review" is submit-worded (never captured) but is not the application's filing,
  // so it must not end a human's capture session.
  const FINAL_SUBMIT_EXACT = /^(submit|submit application|submit & pay|submit and pay|submit now|submit my application|re-?submit|re-?submit application|re-?file|e-?file|e-?file application)$/i;
  const FINAL_SUBMIT_PHRASE = /\b(confirm submission|complete submission|file application|sign\s*(and|&)\s*(file|submit)|file\s+permit)\b/i;

  // SECRETS. Each alternative names a secret; the name-ish words after "account" are excluded
  // because "Account Holder Name" is project data the planner must see and bind.
  const SECRET_WORDS = new RegExp([
    "password", "passcode", "pass\\s*phrase",
    "\\bpin\\b",
    "\\baccount\\b(?!\\s*(holder|name|owner|type|manager|executive|representative|status|contact))",
    // "acct" is "account" abbreviated, with the same name-ish exclusions: an id "acctType" or
    // "acctHolderName" is project data, exactly like "Account Type".
    "\\bacct\\b(?!\\s*(holder|name|owner|type|manager|executive|representative|status|contact))", "\\bacct\\s*(no|num|number)\\b",
    "\\bmeter\\s*(number|no|num|#|id)\\b",
    "\\b(service\\s*)?agreement\\s*(number|no|num|#|id)\\b",
    // Utility identifiers that name ONE customer's service, like an account number: PG&E's
    // "SA ID", "Service Point ID", "Premise ID", Texas' "ESI ID", a "Customer Number". Only the
    // identifier words — "Customer Name", "Customer Type" and "Premise Address" are project data.
    "\\bsa\\s*id\\b", "\\besi\\s*id\\b",
    "\\b(service\\s*point|premise|customer)\\s*(#|(id|number|no|num)\\b)",
    "\\bssn\\b", "social\\s*security", "\\btax\\s*id\\b", "\\bein\\b", "\\bitin\\b", "\\btin\\b",
    "routing", "bank\\s*account",
    "card\\s*(number|no\\b|#)", "\\bcvv\\b", "\\bcvc\\b", "\\bccv\\b", "security\\s*code",
    "\\bmfa\\b", "\\b2fa\\b", "\\botp\\b", "one[\\s-]*time", "verification\\s*code", "authentication\\s*code",
  ].join("|"), "i");
  // A label that is ONLY "Meter" (optionally "Electric Meter:") holds the meter number.
  const BARE_METER_LABEL = /^\s*(electric\s+|utility\s+|service\s+|gas\s+)?meter\s*[:#*]?\s*$/i;
  const SECRET_AUTOCOMPLETE = /^(current-password|new-password|one-time-code|cc-)/i;

  // PAYMENT CARD FIELDS. A card's expiry is split into MONTH and YEAR, or carries a card word —
  // a bare "Expiration Date" is a contractor licence on half the permit forms here.
  const PAYMENT_WORDS =
    /\bcvv\b|\bcvc\b|\bccv\b|card\s*(number|no\b|#|type)|cardholder|card\s*holder|name on card|credit\s*card|debit\s*card|(card|\bcc\b|credit|debit)[a-z ]{0,12}exp|exp(iration|iry|\.)?\s*(month|year)\b|billing\s*zip/i;

  // A camelCase / snake_case attribute reads as words: accountNumber -> "account Number", and an
  // acronym run ends where a capitalised word starts: "WCStrNum" -> "WC Str Num", "MFACode" -> "MFA Code".
  const words = (s: unknown): string =>
    String(s ?? "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").replace(/[_\-.[\]]+/g, " ").trim();

  const parts = (f: FieldIdentity | null | undefined): string[] => {
    if (!f) return [];
    return [f.label, f.name, f.id, f.placeholder, f.ariaLabel].map(words).filter(Boolean);
  };

  const isPayFee = (label: string | null | undefined): boolean => !!label && PAY_FEE.test(String(label));
  /** ONE question: does a DIALOG's text (a native confirm(), a DOM modal) speak of paying? Asked of
   *  the approved final submit's confirm dialogs (native and DOM): a payment-worded one is never
   *  accepted — automation never pays (portal-run-close-2 M3). Word-bounded: "feedback" is not a fee. */
  const isPaymentWordedText = (text: string | null | undefined): boolean => /\b(pay(s|ing|ment|ments|able)?|fees?|checkout|credit\s*card|debit\s*card|card\s*(number|holder)|charges?|charged)\b/i.test(String(text ?? ""));
  /** THE ONE ANSWER TO "MAY THE APPROVED SUBMIT ACCEPT THIS CONFIRMATION?" (autosubmit-close,
   *  operator ruling 2026-09-27: "Yes, submit and then we can pay the fees later"). Asked of every
   *  dialog the approved final submit raises — a native confirm()/alert (filingBackstop's dialog
   *  handler) and a DOM confirm modal (replay's outcome reader):
   *    "no_payment"   — speaks of no payment: the click's own confirmation, accepted;
   *    "fee_deferred" — mentions a fee only as informational / deferred ("Fees will be invoiced
   *                     later", "assessed after review", "you will be billed", "due at issuance",
   *                     "pay later"): accepted — filing now and paying later is what the operator
   *                     approved; nothing is paid;
   *    "pays_now"     — pays NOW ("Pay $150 and submit?", "your card will be charged", "proceed to
   *                     payment", "checkout", "enter card"), OR speaks of payment with no deferral
   *                     (fail-closed): dismissed, nothing filed, a fee_payment pause.
   *  A pay-now marker wins over any deferral in the same text. The network backstop's
   *  isPayRequestUrl stays the hard line under all of this: no payment request ever goes. */
  // The deferral qualifiers a fee sentence can carry ("at issuance", "after review", "later").
  const LATER_Q = "(later|separately|after|following|at\\s+(the\\s+)?(time\\s+of\\s+)?(permit\\s+)?(issuance|issue|approval|pickup|inspection)|upon\\s+(the\\s+)?(permit\\s+)?(issuance|issue|approval|review|pickup|inspection)|when\\s+(the\\s+)?(permit|application)\\s+is\\s+(issued|approved|reviewed))";
  const PAY_NOW_DIALOG = new RegExp([
    // The verb "pay" / "pays" (never "payment"/"payable"), unless deferred right after it or later
    // in its clause ("pay later", "pay at issuance", "pay the fee later"). "Submitting PAYS the $150
    // fee from your account" is paying (autosubmit-2 MF-S2: "pays" passed as fee_deferred).
    "\\bpay(s|ing)?\\b(?!\\s+(later|at|upon|when|after|once)\\b)(?![^.?!]{0,30}\\blater\\b)",
    // An amount to pay is always now ("Pay $150 later" is fail-closed), and so is "pay now"
    // whatever else the text offers ("pay now or later?").
    "\\bpay(s|ing)?\\s+(\\$|usd\\b|[0-9])",
    "\\bpay(s|ing)?\\s+(now|today|immediately|online)\\b",
    "\\b(proceed|continue|go|redirect(ed)?|taken)\\s+to\\s+(the\\s+)?(payment|checkout|pay)\\b",
    "\\bcheck\\s*-?\\s*out\\b",
    // A card being charged is a payment whenever it happens (automation never authorizes one).
    "\\b(will\\s+be|is|are|is\\s+being|be|was|were|been|get|gets)\\s+(automatically\\s+|immediately\\s+)?charged\\b",
    "\\bcharged\\s+(to|against)\\b",
    "\\bcharg(e|es|ing)\\s+(it\\s+)?(to\\s+)?(your|the|my)\\s+(\\w+\\s+)?(card|account|credit|bank)\\b",
    "\\b(credit|debit)\\s*card\\b",
    "\\bcard\\s*(number|holder|details|information|on\\s+file)\\b",
    "\\benter\\s+(your\\s+)?(card|payment)\\b",
    "\\bpayment\\s+(is\\s+)?(required|due)\\s+(now|today|before|to\\s+(submit|file|continue))\\b",
    "\\bmake\\s+(a\\s+)?payment\\b",
    "\\bsubmit\\s+(your\\s+)?payment\\b",
    // MONEY LEAVING THE PAYER BY ITSELF (autosubmit-2 MF-S2): debited / deducted / withdrawn from an
    // account, billed TO a card or account, an account or card on file, auto-pay, a payment that
    // "will be processed" — whenever it happens, like a charged card. ("You will be billed" alone
    // is still an invoice: deferred. "Withdrawn" needs money in its clause — "your draft will be
    // withdrawn" is not paying.)
    "\\bdebit(s|ed|ing)?\\b",
    "\\bdeduct(s|ed|ing|ions?)?\\b",
    "(\\$\\s?\\d|\\bfees?\\b|\\bamount\\b|\\bpayments?\\b|\\bfunds\\b)[^.?!;]{0,60}\\bwithdraw(n|s|al|ing)?\\b",
    "\\bwithdraw(n|s|al|ing)?\\b[^.?!;]{0,40}\\b(account|card|balance|bank|funds|wallet)\\b",
    "\\bbill(s|ed|ing)?\\s+(it\\s+)?(to|against)\\s+(your|the|my)\\s+(\\w+\\s+)?(card|account|credit|bank)\\b",
    "\\bbill(s|ed|ing)?\\s+(your|the|my)\\s+(\\w+\\s+)?(card|account|bank)\\b",
    "\\b(card|account)\\s+(will\\s+be|is|gets|shall\\s+be)\\s+(billed|debited|drafted)\\b",
    "\\b(account|card|payment\\s+method|bank\\s+account)\\s+on\\s+file\\b",
    "\\bauto[\\s-]?pay(ments?)?\\b",
    "\\bpayments?\\s+(will\\s+be|is\\s+being|is|are|gets|shall\\s+be)\\s+(automatically\\s+)?(processed|taken|drafted)\\b",
    "\\b(collected|taken|processed|drafted)\\s+(now|today|immediately|(on|at|upon|with|when\\s+you)\\s+(submi\\w*|filing|checkout))\\b",
  ].join("|"), "i");
  const FEE_DEFERRED_DIALOG = new RegExp([
    "\\binvoic(e|ed|es|ing)\\b",
    "\\b(will\\s+be|be|are|is|get|gets)\\s+billed\\b",
    "\\bbilled\\s+" + LATER_Q,
    "\\b(assessed|calculated|determined|collected|due|payable|paid|pay)\\s+" + LATER_Q,
    "\\bpay\\b[^.?!]{0,30}\\blater\\b",
    "\\bno\\s+(charge|fee|fees|cost|payment)\\b",
  ].join("|"), "i");
  // A NEGATED pay ("you do not need to pay now") is a deferral, not the verb. It removes only ITS OWN
  // words: a pays-now phrase anywhere else in the text still wins (autosubmit-2 MF-S2 — "You do not
  // need to pay now - $150 will be debited on submit." read fee_deferred and was filed).
  const NEGATED_PAY = /\b(no\s+need\s+to|(do|does|will|need)\s+not\s+(need\s+to\s+|have\s+to\s+)?|don'?t\s+(need|have)\s+to|not\s+(be\s+)?required\s+to|nothing\s+to)\s*pay\b/gi;
  // FAIL CLOSED ON MONEY, CLAUSE BY CLAUSE (autosubmit-close-2 skeptic: ~20 shapes FILED — "$150 is due
  // now.", "Total due: $150.00.", "Your balance will be reduced by $150 when you submit.", "Pagar $150 y
  // enviar?", and a deferral or a negation anywhere winning over a pays-now clause elsewhere). A clause
  // that mentions MONEY — an amount, or any word for paying, owing or moving money — is accepted only when
  // IT defers the money (FEE_DEFERRED_DIALOG) and nothing in it takes money now, at the click, or from an
  // account (MONEY_TAKEN). Every money clause must pass; the first that does not is pays_now, whatever the
  // other clauses say. A negated pay ("you do not need to pay now", "no payment is required") is removed
  // from its clause first, and what remains of that clause is judged on its own.
  const CLAUSE_BREAK = /[.?!;](?=\s|$)|\n+|\s[-–—]\s/;
  const MONEY_MENTION = new RegExp([
    "[$€£]\\s?\\d", "\\b\\d[\\d,]*(\\.\\d{1,2})?\\s*(usd|dollars?)\\b", "\\busd\\b",
    "\\b(pay\\w*|pag(ar|o|ue)|fees?|charges?|charged|charging|bill(s|ed|ing)?|invoic\\w*|debit\\w*|deduct\\w*|funds?|refund\\w*|card|bank|ach|e-?check|remit\\w*|checkout|transaction|wallet|escrow|balance|costs?|price|purchas\\w*|deposit\\w*|money|amount)\\b",
    "\\bdue\\s+(now|today|immediately)\\b", "\\btaken\\s+from\\b", "\\b(from|to|on)\\s+(your|the|my)\\s+(\\w+\\s+)?(account|card|bank)\\b",
  ].join("|"), "i");
  const MONEY_TAKEN = new RegExp([
    "\\b(now|today|immediately|instantly|right\\s+away|at\\s+this\\s+time)\\b",
    "\\b(on|upon|at|with|by)\\s+(submi\\w*|filing|clicking|checkout|continuing|proceeding)\\b",
    "\\b(when|once|as)\\s+(you\\s+)?(submit|file|click|continue|proceed)\\w*\\b",
    "\\b(before|to)\\s+(you\\s+)?(submit|file|continue|proceed)\\w*\\b",
    "\\b(card|bank|ach|e-?check|wallet|escrow|account)\\b",
    "\\b(debit\\w*|deduct\\w*|withdraw\\w*|charged|charging|remit\\w*|draw(n|s)?|reduc\\w*|purchas\\w*|authoriz\\w*|hold|taken\\s+from)\\b",
    "\\bcomplet\\w*\\s+(your\\s+|the\\s+)?(purchase|payment|order|transaction)\\b",
  ].join("|"), "i");
  // "Submit now" is the click's own timing, not the money's ("Submit now and pay later?").
  const SUBMIT_NOW = /\b(submit|file|send|continue|proceed|apply)\w*\s+(it\s+|this(\s+application)?\s+|the\s+application\s+|your\s+application\s+)?(now|today)\b/gi;
  const NEGATED_PAY_NOW = new RegExp(`(${NEGATED_PAY.source})(\\s+(anything|any\\s+fees?))?(\\s+(now|today|at\\s+this\\s+time|yet|here))?`, "gi");
  const NEGATED_MONEY = /\b(no\s+(charge|fee|fees|cost|payment|payments)(\s+(is|are|will\s+be))?(\s+(required|due|needed|necessary|owed|collected|charged))?(\s+(now|today|at\s+this\s+time|yet|here))?|free\s+of\s+charge|at\s+no\s+(cost|charge))/gi;
  const paymentDialogVerdict = (text: string | null | undefined): "no_payment" | "fee_deferred" | "pays_now" => {
    const raw = String(text ?? "");
    // A negation removes only its own words ("no payment is required now"); the rest is still judged.
    const t = raw.replace(NEGATED_PAY, " ").replace(NEGATED_MONEY, " ");
    if (PAY_NOW_DIALOG.test(t)) return "pays_now";
    let spoke = t !== raw;
    for (const clause of raw.split(CLAUSE_BREAK)) {
      const rest = clause.replace(NEGATED_PAY_NOW, " ").replace(NEGATED_MONEY, " ");
      if (rest !== clause) spoke = true;
      if (!MONEY_MENTION.test(rest)) continue;
      if (!FEE_DEFERRED_DIALOG.test(rest) || MONEY_TAKEN.test(rest.replace(SUBMIT_NOW, " "))) return "pays_now";
      spoke = true;
    }
    return spoke ? "fee_deferred" : "no_payment";
  };
  /** Does this dialog pay NOW (or speak of payment with no deferral)? The boolean every door asks. */
  const isPayNowDialogText = (text: string | null | undefined): boolean => paymentDialogVerdict(text) === "pays_now";

  // THE PAGE NAMES ITSELF THE REVIEW STEP. Deliberately narrower than "mentions review":
  // "Please review the terms and conditions" is an entry disclaimer, "Plan Review Fee" a fee line.
  // A "(Read-only)" SECTION marker is NOT the page naming itself: Oregon ePermitting's Step 1
  // locks the picked Site Address / Parcel / Owner sections as "(Read-only)", and reading that as
  // the review page refused the ordinary "Continue Application »" on a production replay
  // (City of Jefferson, 2026-09-26). The captured review page (CapConfirm) says "Step 4 : Review"
  // itself; dropping the marker changed no verdict on the 94 captured replica pages.
  //
  // THE ONE REVIEW QUESTION (portal-run-close MF2). The learner's own REVIEW_MARKERS and this
  // regex answered "is this the review page" differently: "Please review and sign" was a review
  // marker to the learner and NOT to the backstop, so a combined confirm-and-sign page whose
  // Next FILED (skeptic combinedReviewSign) was signed, its planner stop overridden into a
  // Next click, and the backstop's review lockdown never fired — 4 filing POSTs. Now the
  // learner reads reviewSignals() below; there is no second list. "Review and sign / submit /
  // file / certify / finish" names the step; a bare "please review" does not (the entry
  // disclaimer's "please review the terms").
  // NOT "please review and <any verb>", NOT "review and confirm <anything>": a mid-flow form
  // page says "Please review and correct the errors below" (stock validation text) and an
  // address step says "Please review and confirm your address" — reading either as review
  // makes replay refuse the ordinary Continue and the backstop lock the page down, the same
  // production false stop as the "(Read-only)" marker. "Review and Confirm" counts only as a
  // heading (end of line / sentence) or followed by the application / submission / permit /
  // request it confirms.
  const REVIEW_PAGE =
    /\bstep\s*\d+\s*[:.\-–—]?\s*review\b|\breview\s+(and|&)\s+(submit|sign|file|certify|finish)\b|\breview\s+(and|&)\s+confirm\b(?=\s*($|[\n.:!])|\s+(your|the|this)\s+(application|submission|permit|request)\b)|\breview\s+(all\s+(of\s+)?(your\s+|the\s+)?|(your|the)\s+)(application|information|details|entries|submission)\b|\bwill\s+not\s+be\s+submitted\s+until\b/i;
  const isReviewPageText = (text: string | null | undefined): boolean => REVIEW_PAGE.test(String(text ?? ""));
  /** A URL that names the review step: Accela's CapConfirm / Confirm.aspx, a "/review" path
   *  segment (bounded — "/reviewer", "/review-comments" are not it). */
  const REVIEW_URL = /capconfirm|confirm\.aspx|\/review(?=[/?#.]|$)/i;
  const looksLikeReviewUrl = (url: string | null | undefined): boolean => REVIEW_URL.test(String(url ?? ""));
  /** THE review signal the learner's page classification, its atReview override, replay's click
   *  gate and the network backstop all read: the page's text (navigator cut) names the review
   *  step, or its URL does. */
  const reviewSignals = (text: string | null | undefined, url?: string | null): boolean =>
    isReviewPageText(text) || looksLikeReviewUrl(url);

  /**
   * Submit-, file- or commit-worded. "Continue Application" — Accela's advance, which FILES on
   * the review page — is excused ONLY when the caller KNOWS it cannot file here: the page does
   * not name itself the review step, AND either it is still fillable (readOnlyPage === false) or
   * nothing has been entered yet (formDataEntered === false — the entry disclaimer). Anything
   * unknown falls to "submit".
   */
  const isSubmitIntent = (label: string | null | undefined, ctx?: ControlContext | null): boolean => {
    const t = String(label ?? "");
    if (!t.trim()) return false;
    if (SUBMIT_WORDS.test(t)) return true;
    // A control whose WHOLE label is "File" / "File now" files (a default button, a filing step).
    // Only the whole label: "File Upload", "Select File" and "File Name" are attachment words.
    if (/^\s*file(\s+now)?\s*[»›>→]*\s*$/i.test(t)) return true;
    if (CONTINUE_APPLICATION.test(t)) {
      const excused = !!ctx && ctx.reviewPage !== true && (ctx.readOnlyPage === false || ctx.formDataEntered === false);
      return !excused;
    }
    return false;
  };

  /**
   * THE filing click: the control that files the application, not merely a submit-worded step.
   * "Continue Application" is the filing click only on a page that NAMES itself the review step.
   * A read-only page that does not (an attachments-only step, a page whose wording we do not
   * know) is NOT proven to be the filing — isSubmitIntent still blocks the click, but a capture
   * session is not ended and a draft is not promoted on a guess.
   */
  const isFinalSubmitControl = (label: string | null | undefined, ctx?: ControlContext | null): boolean => {
    const t = String(label ?? "").replace(/\s+/g, " ").replace(/[»›>→]+\s*$/, "").trim();
    if (!t) return false;
    if (isPayFee(t) && !/^submit\s*(&|and)\s*pay$/i.test(t)) return false;
    if (FINAL_SUBMIT_EXACT.test(t) || FINAL_SUBMIT_PHRASE.test(t)) return true;
    return CONTINUE_APPLICATION.test(t) && !!ctx && ctx.reviewPage === true;
  };

  // A terms / certification acknowledgment. Ticking one is not entering form data, and a page
  // whose only live control is one is still a read-only page. The one vocabulary: it holds every
  // phrasing the learner's gate-checkbox list knows ("I understand…", "I confirm that…" — PowerClerk's
  // review-screen attestations), so the learner and the backend cannot disagree on a step (#131).
  const ACCEPT_TERMS = /\b(i\s+)?(agree|accept|certify|acknowledge|attest|consent)\b|\bi\s+(understand|confirm\s+that)\b|terms\s+(and|&)\s+conditions|under\s+penalt/i;
  const isAcceptTermsLabel = (label: string | null | undefined): boolean => !!label && ACCEPT_TERMS.test(String(label));

  // A SIGNATURE REQUEST (#308): PowerClerk's "Request Signatures" sends a DocuSign email to the
  // homeowner. It files nothing, so it is not the final submit (rule 1 and its gate are not about
  // it), but it is an outward action: no recorder captures it, no replay clicks it, and the learner
  // clicks it only in a run a named person approved (shared/src/signatureRequestGate.ts). A request
  // verb within four words before a sign word (or "Sign & Send", "Send Envelope"), so "Request Customer
  // Signature" is one, while a "Signature Request Status" heading, a "Requested By" column, "Request
  // Sign-off" and "Send Sign In Link" are not.
  const SIGNATURE_REQUEST = /(?:^|[^\w])(?:re-?)?(?:request|send|e-?mail|forward|get|collect|start|initiate|invite|notify|route|submit)\b(?:\s+[\w'.&:-]+){0,4}?\s+(?:e-?\s*|docu)?(?:signatures?|signing(?![\s-]*officer)|signers?|sign(?![\s-]*(?:off|in|on|up|out)\b)(?![\s-]*permit))\b|sign\s*(?:&|and)\s*send\b|^\s*(?:e-?\s*sign(?:ature)?|docusign|signatures?)\s+requests?\s*$|\b(?:send|start|initiate|open)\s+(?:the\s+|a\s+)?(?:docusign|envelope)\b/i;
  // "Submit and Sign" / "Submit & eSign" is the applicant signing AND FILING: the final submit,
  // decided by rule 1's gate, never a signature request ("Submit for Signature" still is one).
  const SUBMIT_AND_SIGN = /\bsubmit\s*(?:and|&|\+)\s*(?:e-?\s*)?sign\b/i;
  const isSignatureRequestControl = (label: string | null | undefined): boolean => {
    if (!label) return false;
    const t = String(label).replace(/\s+/g, " ");
    return SIGNATURE_REQUEST.test(t) && !SUBMIT_AND_SIGN.test(t);
  };

  // A LOOKUP / POPULATE BUTTON (#178): a control on a form page that fills a SECTION from the
  // portal's own data instead of the person typing it — Accela Step 1's "Find Address" (the address
  // search, which also populates the Parcel section), "Autofill" (the account's contact into
  // Applicant / Contact), "Look Up" (a licensed-professional search), "FIND PARCEL", a "Validate
  // Address". The learner presses one ONCE after the section's typed inputs are in and re-reads the
  // section. The words are DISJOINT from every filing / paying word above by construction: a label
  // that is also submit-, pay-, final-submit- or signature-request-worded ("Search and Submit",
  // "Find & Pay") is NEVER a lookup button — the same filing predicates say no first. A unit test
  // pins the disjointness (portal-bot/src/lookupButtonWords.test.ts). Whole-label bounded: a label
  // that merely CONTAINS "find" inside a sentence ("Find out how to apply") is a help link, not
  // a button that populates anything — so at most six words, the lookup word among them.
  const LOOKUP_BUTTON_WORDS: readonly string[] = Object.freeze([
    "find", "look up", "lookup", "search", "autofill", "auto-fill", "populate", "select from account", "validate", "verify address",
  ]);
  const LOOKUP_WORDS = /\b(find|look\s?-?up|search|auto-?fill|populate|select from account|validate|verify address)\b/i;
  const isLookupButtonLabel = (label: string | null | undefined): boolean => {
    const t = String(label ?? "").replace(/\s+/g, " ").replace(/[»›>→]+\s*$/, "").trim();
    if (!t) return false;
    if (t.split(" ").length > 6) return false;
    if (!LOOKUP_WORDS.test(t)) return false;
    // Accept / certify wording is never a lookup (Helm review of PR #247): "Validate & Certify"
    // carries "validate" but is an attestation, the same class isAcceptTermsLabel already names.
    return !isSubmitIntent(t) && !isPayFee(t) && !isFinalSubmitControl(t) && !isSignatureRequestControl(t) && !isAcceptTermsLabel(t);
  };

  /** How a capture surface (human recorder, human patch) must treat a click on this control. */
  const classifyRecordedClick = (label: string | null | undefined, ctx?: ControlContext | null): RecordedClickClass => {
    if (isFinalSubmitControl(label, ctx)) return "finalSubmit";
    if (isSubmitIntent(label, ctx) || isPayFee(label) || isSignatureRequestControl(label)) return "blocked";
    return "capture";
  };

  /** A field whose typed value must never be stored or sent to an LLM. */
  const isSecretField = (f: FieldIdentity | null | undefined): boolean => {
    if (!f) return false;
    if (String(f.type ?? "").toLowerCase() === "password") return true;
    if (SECRET_AUTOCOMPLETE.test(String(f.autocomplete ?? "").trim())) return true;
    if (BARE_METER_LABEL.test(String(f.label ?? ""))) return true;
    return parts(f).some((p) => SECRET_WORDS.test(p));
  };

  /** A payment-card field — never captured at all, not even sensitively bound. A bare
   *  "Expiration Date" is a card expiry only when the caller knows a card field sits in the same
   *  form (ctx.cardFieldNearby) — on its own it is the contractor's licence expiry. */
  const isPaymentField = (f: FieldIdentity | null | undefined, ctx?: { cardFieldNearby?: boolean } | null): boolean => {
    if (!f) return false;
    if (/^cc-/i.test(String(f.autocomplete ?? "").trim())) return true;
    const ps = parts(f);
    if (ps.some((p) => PAYMENT_WORDS.test(p))) return true;
    return !!ctx && ctx.cardFieldNearby === true && ps.some((p) => /\bexp(iry|iration|ires|\.)?\b|\b(mm|yy|yyyy)\b|\bmonth\b|\byear\b/i.test(p));
  };

  /**
   * Runs IN THE PAGE: does the document show NO fillable form control? Two kinds of live control
   * do not count, because a review page carries them too: a site-wide search box in the header,
   * and a terms/certification acknowledgment (PowerClerk's and Accela's final pages both have
   * one). Unknown (no document) is undefined, never "fillable".
   *
   * An attachment widget (input[type=file]) does not count either. Accela's review page
   * (CapConfirm) carries a live "Attachments" upload input; counting it called the review page
   * fillable, so "Continue Application" there — the filing click — was recorded as ordinary
   * navigation by both recorders and replayed. The cost is on an attachments-ONLY step: it reads
   * read-only, so its "Continue Application" is blocked (not replayable) rather than captured.
   */
  const readOnlyPageInPage = (): boolean | undefined => {
    const d = (globalThis as { document?: Document }).document;
    if (!d || typeof d.querySelectorAll !== "function") return undefined;
    const boxOk = (el: Element): boolean => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity) !== 0;
    };
    const labelText = (el: HTMLInputElement): string => {
      const bits = [el.getAttribute("aria-label") || ""];
      if (el.labels) for (const l of Array.from(el.labels)) bits.push(l.textContent || "");
      return bits.join(" ");
    };
    const fields = Array.from(d.querySelectorAll(
      "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]):not([type=reset]):not([type=file]), select, textarea, [contenteditable=true]",
    ));
    return !fields.some((el) => {
      const e = el as HTMLInputElement;
      if (e.disabled || e.readOnly) return false;
      if (e.type === "search" || e.closest("[role=search], form[role=search], header, nav")) return false;
      if (/search/i.test(`${e.getAttribute("name") || ""} ${e.id || ""} ${e.getAttribute("placeholder") || ""}`)) return false;
      if (e.type === "checkbox" || e.type === "radio") {
        if (isAcceptTermsLabel(labelText(e))) return false;
        // A styled checkbox hides its real input (opacity 0 / 1x1) behind a visible label —
        // still a fillable control when the label can be seen.
        if (boxOk(e)) return true;
        return !!e.labels && Array.from(e.labels).some(boxOk);
      }
      return boxOk(e);
    });
  };

  /** Runs IN THE PAGE: does the page's visible text name it the review step? Unknown (no
   *  document/body) is undefined. */
  const reviewPageInPage = (): boolean | undefined => {
    const d = (globalThis as { document?: Document }).document;
    if (!d || !d.body) return undefined;
    return reviewSignals(pageTextWithoutNavigatorInPage(d), (globalThis as { location?: { href?: string } }).location?.href);
  };

  /**
   * Runs IN THE PAGE: the page's laid-out text with its STEP NAVIGATOR cut (see
   * terminalPageInPage). ONE reading for every "does this page name itself the review step"
   * question: EnerGov CSS and PowerClerk list "Review and Submit" / "Review & Submit" in the step
   * bar on EVERY page, so reading the whole body called step 1 the review page — Enter in a search
   * box was then refused as "Enter in its form would submit it" (enterFormScopeOk), and a human's
   * mid-flow click would be classed as the filing click. textContent is the fallback where layout
   * is unavailable.
   */
  //
  // A NAVIGATOR IS A STEP BAR, NOT THE STEP (portal-run-close 3). Angular Material's
  // mat-stepper (class "mat-stepper-horizontal") wraps the step CONTENT as well as its header,
  // and a [class*=stepper|steps|progress] cut swallowed the whole step: a review page whose
  // heading sat inside a "wizard-steps-content" container read as an ordinary form page (its
  // text gone), and every button inside counted as navigator-only (skeptic reviewNextStepsClass:
  // 3 filing POSTs). A candidate is cut only when it holds no fillable control (a site-wide
  // search box does not count, as in readOnlyPageInPage) and — unless it is a semantic
  // nav/navigation/tablist, which may carry a hidden "Main menu" heading — no heading. The
  // nested header ([role=tablist], the <ol class=steps>) is matched on its own by the same
  // querySelectorAll, so the bar is still cut while its content is not.
  const FILLABLE_IN_NAV = "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]):not([type=reset]):not([type=search]), select, textarea, [contenteditable=true]";
  const holdsFillable = (el: Element): boolean =>
    Array.from(el.querySelectorAll(FILLABLE_IN_NAV)).some((c) => {
      if (c.closest("[role=search], form[role=search]")) return false;
      return !/search/i.test(`${c.getAttribute("name") || ""} ${c.id || ""} ${c.getAttribute("placeholder") || ""} ${c.getAttribute("aria-label") || ""}`);
    });
  const holdsHeading = (el: Element): boolean => !!el.querySelector("h1, h2, h3, h4, h5, h6, legend");
  //
  // THE BAR, NEVER ITS WRAPPER (portal-run-close-2 M1). "No fillable and no heading" is the shape
  // of a REVIEW PAGE too: it has no fillables by nature, and its title may be a <div
  // class="step-title">Step 3: Review and Submit</div>. mat-stepper-horizontal wraps that content
  // with its header, so the whole step was cut, the page did not read as review, the learner
  // clicked the filing "Next" (skeptic reviewStepperNoHeading: 3 POSTs) and the backstop — which
  // reads the same text — saw a non-terminal page. Two rules, both needed:
  //   WRAPPER: a candidate that CONTAINS a step bar (the [role=tablist] header, the <ol> of short
  //            steps, the stepper-header container) and ANY text outside it is a wrapper, never
  //            cut — the nested bar is cut on its own and the step's content stays.
  //   LEAF:    a class-matched candidate with no nested bar is cut only when it has a BAR'S
  //            SHAPE: no fillable, no heading, no paragraph / definition list / table, at least
  //            three lines (a wizard lists its steps) and every line short (step labels).
  //            "wizard-steps-content" holding a div title and "Please review your application…"
  //            is content, and so is a div title over one short line.
  // A semantic nav / navigation / tablist keeps the old rule (no fillable; it may carry a
  // hidden "Main menu" heading). Only the OUTERMOST bar is returned: its items' own texts, cut
  // one by one, would also cut a page title that repeats a step's name ("Review and Submit").
  const BAR_SEMANTIC = "nav, [role=navigation], [role=tablist]";
  const BAR_CANDIDATES = `${BAR_SEMANTIC}, [aria-label*=step i], [class*=stepper], [class*=steps], [class*=stepNav], [class*=step-nav], [class*=step-header], [class*=progress]`;
  const textOf = (el: Element): string => String((el as HTMLElement).innerText || el.textContent || "");
  const shortStepList = (list: Element): boolean => {
    const items = Array.from(list.children);
    return items.length >= 3 && items.every((li) => textOf(li).trim().length < 60);
  };
  const barShaped = (el: Element): boolean => {
    if (el.querySelector("p, dl, table")) return false;
    const text = textOf(el);
    if (text.length > 600) return false;
    // The steps: its element children (through one wrapper), or its lines — inline <span> steps
    // share one line ("1. Customer 2. Documents 3. Review & Submit"), block ones do not.
    // And the steps are ALIKE: one tag, one class (a step's state — active / current / done — set
    // aside). A review step's content is a title div, then rows unlike it.
    const shown = (c: Element): boolean => textOf(c).trim() !== "";
    let items = Array.from(el.children).filter(shown);
    if (items.length === 1 && items[0].children.length >= 3) items = Array.from(items[0].children).filter(shown);
    if (items.length < 3 || !items.every((c) => textOf(c).trim().length < 60)) return false;
    const kind = (c: Element): string => `${c.tagName}.${String(typeof c.className === "string" ? c.className : "").split(/\s+/)
      .filter((k) => k && !/^(is-|has-)|active|current|complete|done|selected|disabled|visited|focus|first|last|odd|even|todo|pending|upcoming/i.test(k)).sort().join(".")}`;
    return items.every((c) => kind(c) === kind(items[0]));
  };
  const isBarItself = (el: Element): boolean => {
    if (holdsFillable(el)) return false;
    if (el.matches(BAR_SEMANTIC)) return true;
    if (el.matches("ol, ul")) return shortStepList(el) && !holdsHeading(el);
    return !holdsHeading(el) && barShaped(el);
  };
  const isStepBar = (el: Element): boolean => {
    if (holdsFillable(el)) return false;
    if (el.matches(BAR_SEMANTIC) || el.matches("ol, ul")) return isBarItself(el);
    if (holdsHeading(el)) return false;
    const inner = Array.from(el.querySelectorAll(`${BAR_CANDIDATES}, ol, ul`)).filter((c) => c !== el && isBarItself(c));
    if (inner.length) {
      // A wrapper: cut only when nothing but its bar(s) is inside.
      let rest = textOf(el);
      for (const n of inner) { const t = textOf(n).trim(); if (t) rest = rest.split(t).join(" "); }
      return rest.trim() === "";
    }
    return barShaped(el);
  };
  //
  // TWO READINGS, AND EVIDENCE BREAKS THE TIE (hand close after portal-run-close-2's skeptic).
  // isStepBar above now serves the signature reader's chrome skip only. For the REVIEW question,
  // guessing which class-matched container is "the step bar" failed both ways across three
  // rounds: the cut wide enough for every real bar (an <a>/<span> mix, a "Step 2 of 4" caption, a
  // help link, chevron separators, a two-step bar) also swallowed a review step whose title is a
  // div inside a "steps"/"stepper"/"progress" container (a learn filed: 3 POSTs), and the
  // alike-items cut that kept that title stopped each of those FORM steps at step 1 (skeptic
  // barSeparators / barMixedTags / barCaption / barHelpLink: the draft-save POST aborted by the
  // review lockdown). So the page is read both ways:
  //   WIDE   — every candidate with no fillable and (unless semantic) no heading, as at 2078e56;
  //   NARROW — only a semantic nav / navigation / tablist, and a short <ol>/<ul> of steps.
  // Both agree: that is the answer. Only NARROW names review — the words sit inside a
  // class-matched container, and it takes positive evidence of a FORM step to call it one: a
  // live fillable control on the page (readOnlyPageInPage false), or a bar that marks its active
  // step and none of the active steps is terminal-worded (review / submit / sign / confirm / pay —
  // stepOneLabelTerminal, #188). With neither, it is the review page — the
  // direction that cannot file. And whatever either reading says, the page IS review when a
  // bar's ACTIVE step (aria-current / aria-selected / a whole "active"/"current" class token —
  // not mat-stepper's "mat-step-label-active", which a non-linear stepper puts on every step) or
  // a visible panel's own name (aria-label / aria-labelledby of a tabpanel, region, section,
  // dialog, main or form) names the review step: mat-stepper's default review step carries its
  // title nowhere else (skeptic reviewAriaTabpanel: 3 filing POSTs in a learn).
  const wideBar = (el: Element): boolean => {
    if (holdsFillable(el)) return false;
    if (el.matches(BAR_SEMANTIC)) return true;
    return !holdsHeading(el);
  };
  const narrowBar = (el: Element): boolean => {
    if (holdsFillable(el)) return false;
    if (el.matches(BAR_SEMANTIC)) return true;
    return el.matches("ol, ul") && shortStepList(el) && !holdsHeading(el);
  };
  const outermost = (els: Element[]): Element[] => {
    const all = Array.from(new Set(els));
    return all.filter((b) => !all.some((o) => o !== b && o.contains(b)));
  };
  const wideBarsInPage = (d: Document): Element[] => outermost(Array.from(d.querySelectorAll(BAR_CANDIDATES)).filter(wideBar)
    .concat(Array.from(d.querySelectorAll("ol, ul")).filter((list) => shortStepList(list) && wideBar(list))));
  const narrowBarsInPage = (d: Document): Element[] => outermost(Array.from(d.querySelectorAll(`${BAR_SEMANTIC}, ol, ul`)).filter(narrowBar));
  const textWithout = (d: Document, navs: Element[]): string => {
    let pageText = d.body.innerText || d.body.textContent || "";
    for (const el of navs) {
      const t = textOf(el).trim();
      if (t) pageText = pageText.split(t).join(" \n ");
    }
    return pageText;
  };
  const shownEl = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
  };
  const ACTIVE_STEP_ATTR = "[aria-current]:not([aria-current=false]), [aria-selected=true]";
  // WHOLE class tokens only. AngularJS Material's md-steppers marks the ONE current step
  // "md-active" (ng-class "stepNumber === stepper.currentStep"; EnerGov CSS's 7-step wizard, #188:
  // read without it, step 1 had no active step, its "7 Review and Submit" bubble kept the page
  // review, and the walk stopped on step 1). Angular Material's "mat-step-label-active" is NOT
  // here and never may be: a non-linear mat-stepper puts it on every step, so it marks no step
  // as THE current one — it would name the review step active on every form page, and the form
  // steps active on the review page.
  const activeByClass = (el: Element): boolean => String(typeof el.className === "string" ? el.className : "").split(/\s+/)
    .some((k) => /^(active|current|is-active|is-current|selected|is-selected|md-active)$/i.test(k));
  // The texts of the steps a bar marks active (each short; a bar's own container is never one).
  const activeStepTexts = (bars: Element[]): string[] => {
    const out: string[] = [];
    for (const b of bars) {
      for (const it of Array.from(b.querySelectorAll("*"))) {
        if (!it.matches(ACTIVE_STEP_ATTR) && !activeByClass(it)) continue;
        const t = textOf(it).replace(/\s+/g, " ").trim();
        if (t && t.length < 80) out.push(t);
      }
    }
    return out;
  };
  const PANEL_NAMED = "[role=tabpanel], [role=region], [role=dialog], [role=main], section, main, form, [role=form]";
  const panelNamesInPage = (d: Document): string[] => Array.from(d.querySelectorAll(PANEL_NAMED)).filter(shownEl).map((el) => {
    const byId = String(el.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)
      .map((id) => { const n = d.getElementById(id); return n ? textOf(n) : ""; }).join(" ");
    return `${el.getAttribute("aria-label") || ""} ${byId}`.replace(/\s+/g, " ").trim();
  }).filter(Boolean);
  //
  // STEP ONE OF A NUMBERED WIZARD IS NOT THE REVIEW STEP (#403, owner ruling 2026-11-03: "Step-1
  // rule, no verify"). PGE's PowerClerk WELCOME page (step 1 of 10, nothing to fill) says "When a
  // project is submitted, we will review the application to verify it is complete", and that
  // sentence alone read as the page naming itself the review step: a production replay refused its
  // ordinary Next (2026-10-27, an empty draft left behind). Text alone cannot tell that sentence from
  // a real summary page's "Staff will review your application…" (#344: narrowing the text let 18 of
  // the 33 held shapes leak a filing or a card charge, and the owner ruled text narrowing out). So
  // the future-tense reading is set aside ONLY on positive evidence from the page's own wizard: a
  // NUMBERED step list (items "1 …", "2 …", "3 …" in order, at least three, short, no fillable, no
  // heading) whose CURRENT step (aria-current / aria-selected / a whole active|current|selected
  // class token, on the step or inside it — or PowerClerk's exact filled number box, below) is its
  // FIRST, and that step's label is not review. Any numbered list marking a later step current, a
  // review step, or no single current step gives no evidence (main's reading); so does a page that
  // shows a submit / file / pay / sign control. A site menu with "Home" current is not numbered, so
  // it never counts, and a one- or two-step list is not a wizard (at least three steps).
  // Only the "will / shall / we'll review your|the application…" class is set aside; the bare "we"
  // stays (PacifiCorp's real SUBMIT page names itself only through "Once we review the
  // application"), and every imperative, heading, URL, active-step and panel-name signal still reads
  // review. The words are replaced in the text this reading returns, so every door that re-reads it
  // (reviewPageInPage, terminalPageInPage, the learner's reviewTextInPage) gets the same answer.
  const FUTURE_REVIEW = /\b(will|shall|we['’]ll)(\s+)review(?=\s+(all\s+(of\s+)?(your\s+|the\s+)?|(your|the)\s+)(application|information|details|entries|submission)\b)/gi;
  const numberedSteps = (items: Element[]): boolean => items.every((c, i) => {
    const t = textOf(c).trim();
    return t.length < 60 && new RegExp(`^(step\\s*)?${i + 1}(?!\\d)`, "i").test(t);
  });
  // POWERCLERK'S CURRENT STEP, BY ITS EXACT MARKUP (read live on PGE, DOM structure and classes
  // only, 2026-11-03). PowerClerk marks the current step ONLY by style: its number box
  // (.pagination-num) is "bg-primary-600 text-white", every other step's is "bg-white
  // text-primary-600 border …" — no aria-current, no active class. Styling counts only in exactly
  // that shape: each step holds one .pagination-num, exactly ONE is filled (bg-primary-600 +
  // text-white, not bg-white) and every other is outlined (bg-white, not text-white). Anything
  // else — no filled step, two filled, a box with neither look — is unknown: no evidence.
  const pcNumBox = (item: Element): Element | null => {
    const boxes = Array.from(item.querySelectorAll(".pagination-num"));
    return boxes.length === 1 ? boxes[0] : null;
  };
  const pcFilled = (box: Element): boolean => box.classList.contains("bg-primary-600") && box.classList.contains("text-white") && !box.classList.contains("bg-white");
  const pcOutlined = (box: Element): boolean => box.classList.contains("bg-white") && !box.classList.contains("text-white") && !box.classList.contains("bg-primary-600");
  // THE STRUCTURAL FACT: a numbered step list's ONE current step is its first. True only when a
  // list's current step is known (a semantic marker, or PowerClerk's exact look) and is step 1, and
  // no numbered list on the page says otherwise; any doubt is false (main's reading).
  // Step 1's OWN label must not name a terminal step. The bare words count, not only the phrases
  // isReviewPageText knows: "1 Review / 2 Payment / 3 Receipt" or "1 Summary …" with step 1 current
  // is a review wizard, and its "Staff will review your application… Click Next" keeps reading
  // review (Helm's Full review of #558).
  const stepOneLabelTerminal = (label: string): boolean => isReviewPageText(label) || /\b(review|summar|confirm|certif|sign|submit|pay)/i.test(label);
  const firstStepCurrentInPage = (d: Document): boolean => {
    let first = false;
    const listOf = (list: Element): Element[] | null => {
      const items = Array.from(list.children).filter((c) => textOf(c).trim() !== "");
      return items.length >= 3 && numberedSteps(items) && !holdsFillable(list) && !holdsHeading(list) ? items : null;
    };
    // (a) A step the markup marks current (aria-current / aria-selected / a whole active|current|
    //     selected class token, on the step or inside it).
    for (const a of Array.from(d.querySelectorAll("*"))) {
      if (!a.matches(ACTIVE_STEP_ATTR) && !activeByClass(a)) continue;
      let n: Element = a;
      for (let up = 0; up < 6 && n.parentElement && n !== d.body; up++) {
        const list: Element = n.parentElement;
        const items = listOf(list);
        if (items && items.includes(n)) {
          if (items.indexOf(n) !== 0 || stepOneLabelTerminal(textOf(n)) || !shownEl(n)) return false;
          first = true;
          break;
        }
        n = list;
      }
    }
    // (b) PowerClerk's exact look (above). A later step filled = a later step current: no evidence.
    for (const box of Array.from(d.querySelectorAll(".pagination-num"))) {
      if (!pcFilled(box)) continue;
      let n: Element = box;
      for (let up = 0; up < 6 && n.parentElement && n !== d.body; up++) {
        const list: Element = n.parentElement;
        const items = listOf(list);
        if (items && items.includes(n)) {
          const boxes = items.map(pcNumBox);
          if (boxes.some((b) => !b)) return false;
          const filled = boxes.filter((b) => pcFilled(b as Element)).length;
          if (filled !== 1 || !boxes.every((b) => pcFilled(b as Element) || pcOutlined(b as Element))) return false;
          if (items.indexOf(n) !== 0 || stepOneLabelTerminal(textOf(n)) || !shownEl(n)) return false;
          first = true;
          break;
        }
        n = list;
      }
    }
    return first;
  };
  // A page that shows a submit / file / pay / sign control (or a "Continue Application", read as on
  // a review page) never gets the carve-out, whatever its step bar says.
  const SIGN_CONTROL = /\b(e-?sign|signature|sign)\b(?!\s*(in|out|up|off|on)\b)/i;
  const terminalShapedControlInPage = (d: Document): boolean => Array.from(d.querySelectorAll("button, a, input[type=submit], input[type=button], input[type=image], [role=button], [role=link]"))
    .filter((el) => { const r = (el as HTMLElement).getBoundingClientRect(); return r.width > 2 && r.height > 2; })
    .map((el) => String(controlLabelInPage(el) || (el as HTMLElement).innerText || (el as HTMLInputElement).value || ""))
    .some((t) => isFinalSubmitControl(t, { reviewPage: true }) || isSubmitIntent(t, { reviewPage: true, readOnlyPage: true }) || isPayFee(t) || isSignatureRequestControl(t) || SIGN_CONTROL.test(t));
  const reviewReadingInPage = (d: Document): { review: boolean; text: string; navs: Element[]; active: string[] } => {
    const url = (globalThis as { location?: { href?: string } }).location?.href;
    const wide = wideBarsInPage(d);
    const narrow = narrowBarsInPage(d);
    const stepOne = firstStepCurrentInPage(d) && !terminalShapedControlInPage(d);
    const textWide = stepOne ? textWithout(d, wide).replace(FUTURE_REVIEW, "$1$2assess") : textWithout(d, wide);
    const textNarrow = stepOne ? textWithout(d, narrow).replace(FUTURE_REVIEW, "$1$2assess") : textWithout(d, narrow);
    // Only a bar that LISTS the review step speaks for the step: a site menu's aria-current="page"
    // ("My Permits") says nothing about where the wizard is, and must not count as a form step.
    const active = activeStepTexts(outermost(wide.concat(narrow)).filter((b) => isReviewPageText(textOf(b))));
    const named = active.concat(panelNamesInPage(d)).filter((t) => isReviewPageText(t));
    // The positive read's words ride on the text, so a caller that applies its own wording
    // (the learner's reviewTextInPage) reaches the same answer.
    // `active` rides along unchanged (read-only): the learner's planner-review demotion (#188)
    // asks the same reading whether the CURRENT step is a review step — never a second reading.
    if (named.length) return { review: true, text: `${textNarrow} \n ${named.join(" \n ")}`, navs: narrow, active };
    if (reviewSignals(textWide, url)) return { review: true, text: textWide, navs: wide, active };
    if (!reviewSignals(textNarrow, url)) return { review: false, text: textWide, navs: wide, active };
    // A CURRENT STEP IS FORM EVIDENCE ONLY WHEN IT IS NOT A TERMINAL STEP (#188, adversarial
    // review N1). With md-active read, an md-steppers wizard whose last step is "7 Submit" or
    // "7 Sign & Submit" (the bar's "6 Review and Submit" listing review) marked that last step
    // current, and "an active step that is not review-worded" turned its own submit page into a
    // form step — on the base it read review (no active step, read-only). The step-one rule's
    // words decide (stepOneLabelTerminal: review / summary / confirm / certify / sign / submit /
    // pay), the same ones navigatorActiveStepsInPage reports. Only ever fewer form steps.
    const formEvidence = (active.length > 0 && !active.some((t) => stepOneLabelTerminal(t))) || readOnlyPageInPage() === false;
    return formEvidence ? { review: false, text: textWide, navs: wide, active } : { review: true, text: textNarrow, navs: narrow, active };
  };
  const pageTextWithoutNavigatorInPage = (d: Document): string => reviewReadingInPage(d).text;

  /**
   * THE E-SIGNATURE STEP (EnerGov CSS step 6, operator ruling 2026-09-26: "This is fine. Push it
   * to the review page."). The bot MAY complete a TYPED e-signature on the draft with the client
   * record's authorized signer; a DRAWN signature is a person's. These are the ONE reading of
   * "is this control the signer's name / the type-signature switch", used by the in-page
   * detector below and by the learner's fill guard (nothing but the signature pass may type
   * into one — a planner would put the contact's or the homeowner's name there).
   *   - the name box: "Please type your name as consent to electronically sign this application"
   *     (Iowa City), a typed-signature box (EnerGov #signatureTypedNameId), and — since the ONE
   *     SIGNER RULE below — a bare "Signature" / "Applicant Signature" label too, or a plain name
   *     box whose own block carries a signing attestation (isSignatureNameBox + textAroundInPage).
   *     None of these is the planner's any more: a planner would type a contact's name there.
   *   - the switch: "Enable Type Signature".
   */
  //
  // ONE SIGNER RULE (portal-run-close MF1, operator ruling: a typed signature is completed with
  // the CLIENT RECORD's authorized signer, never invented, never a contact's or installer's
  // name). A box is a SIGNATURE box when its label, or the statement above it, reads as
  // signing, certifying, attesting or e-signing: "Applicant Signature", "Signature of owner",
  // "Full name of person certifying", "Type your full name" under "I certify under penalty of
  // perjury…" / "By typing your name below you are signing…". The skeptic's probe typed the
  // installer contact ("Casey Contact") into all three of those shapes, because only the
  // e-signature WORDING was recognised. A box the wording names an EMAIL, phone, date, title
  // or attachment ("Customer Email for e-Signature") is never a signature box: the signer's
  // name was typed into PowerClerk's DocuSign email box.
  //   isSignatureNameLabel(label)         — the label alone names it (replay's resolveValue and
  //                                         the fill guard have nothing but the label).
  //   isSignatureNameBox(label, above)    — the label is a name box ("type your full name",
  //                                         "printed name", "full name") and the text AROUND it
  //                                         in its own block (textAroundInPage) attests a
  //                                         signature. The in-page reading uses this; the learner
  //                                         records such a box with an "e-signature:" note, which
  //                                         is how replay knows it again.
  const SIGNATURE_NAME_LABEL =
    /consent\s+to\s+(electronically\s+)?sign|electronically\s+sign|electronic\s+signature|\be-?signature\b|\btyped?\s*signature\b|signature\s*typed|type\s+(in\s+)?your\s+(full[\s-]*)?name\b[^.]{0,40}\bsign|\bsignature\b|\bsign\s+here\b|\b(name|person|party|individual|applicant|owner|contractor|agent|representative)\b[^.]{0,30}\b(certif(y|ying|ies|ier)|attest(s|ing)?|declar(es|ing|ant)|sign(s|ing|ee)?)\b|\b(certif(ying|ier)|attesting|signing|signatory|declarant)\b[^.]{0,30}\bname\b|\bprint(ed)?\s+name\b|\bname\s*\(\s*print(ed)?\s*\)/i;
  // A label that names something ELSE about the signature — never the signer's own name box.
  const SIGNATURE_LABEL_EXCLUDE = /\b(date|e-?mail|phone|fax|title|upload|attach(ment)?|file|initials?|witness|notary|required\?)\b|\bsign(ed)?\s+(copy|form|document|agreement|letter)\b|\bsignature\s+(page|line|block|form|required|date|type|method|style)\b/i;
  const TYPE_SIGNATURE_TOGGLE = /\b(enable|use)\s+typed?\s+signature\b|\btype\s+(a|my|your)\s+signature\s+instead\b/i;
  const isSignatureNameLabel = (label: string | null | undefined): boolean => {
    const t = String(label ?? "").replace(/\s+/g, " ").trim();
    if (!t) return false;
    return SIGNATURE_NAME_LABEL.test(t) && !TYPE_SIGNATURE_TOGGLE.test(t) && !SIGNATURE_LABEL_EXCLUDE.test(t);
  };
  // The statement around a name box that makes typing into it a signature. ABOUT SIGNING, not any
  // "I certify": "I certify that the contact information provided is accurate" above a contacts
  // "Full name" made the contact box a signature box (skeptic contactUnderCertify: the client's
  // signer typed as the contact, or a false pause signature_no_signer on a contacts page). An
  // "I certify / attest / declare…" counts when the same sentence is about the APPLICATION /
  // permit / this form / request / submission, or it is under penalty of perjury; the signing
  // wordings (by typing your name, electronic signature, sign below…) count on their own.
  //
  // PERJURY IS ABOUT SOMETHING (autosubmit-close MF-D). "Under penalty of perjury" used to count
  // on its own, so "I certify under penalty of perjury that the CONTACT information provided is
  // true and correct" above a contacts "Full name" typed the client's signer as the contact (or
  // paused signature_no_signer on a contacts page), and "I declare under penalty of perjury that
  // the contact named above may be reached…" below a lone "Full name" read as a signature. It now
  // counts only when the same sentence is about the application / permit / this form / request /
  // submission, or about signing.
  //
  // SIGNING_TEXT is the signing half of the attestation ("By typing your name below you are
  // signing…", "electronic signature", "sign below"). An "Applicant Name" / "Signer Name" box, and a
  // split First / Last name, are signature boxes only under the STRICT signing act below
  // (SIGNING_ACT_TEXT, MF-E): under an "I certify the information in this application…" alone, or a
  // mention of e-signature as a later process, they are still the contact's names.
  const SIGNING_TEXT =
    /by\s+(typing|entering|providing|printing)\s+(your|my)\s+(full\s+|first\s+and\s+last\s+|legal\s+)?name\b|\bsign(ing|ed|s)?\s+(this\s+)?(application|form|document|agreement|permit|request)?\s*electronically|electronic(ally)?\s+sign|\be-?sign(ature|ing|ed)?\b|consent\s+to\s+(electronically\s+)?sign|constitutes?\s+(your|an?|my|the)\s+(legal\s+|electronic\s+|digital\s+)?signature|\b(your|my|applicant'?s?|owner'?s?|contractor'?s?)\s+(electronic\s+|typed\s+|digital\s+)?signature\b|(^|\n)\s*(e-?|electronic\s+|typed\s+|digital\s+)?signature\s*[:*]?\s*($|\n)|\bsign\s+(below|here)\b/i;
  // THE STRICT HALF, for a ROLE's name box and a split First / Last name: the statement must say
  // that typing the name HERE is the act of signing. A mention of e-signature as a later process —
  // PowerClerk's "the utility will send the interconnection agreement for e-signature through
  // DocuSign" above the CUSTOMER's First / Last Name — must never turn the homeowner's name boxes
  // into the client's signer (auto-submit would file it).
  const SIGNING_ACT_TEXT =
    /by\s+(typing|entering|providing|printing)\s+(your|my)\s+(full\s+|first\s+and\s+last\s+|legal\s+)?name\b|\b(you|i)\s+(are|am)\s+(electronically\s+)?signing\b|consent\s+to\s+(electronically\s+)?sign|constitutes?\s+(your|an?|my|the)\s+(legal\s+|electronic\s+|digital\s+)?signature|\bserves?\s+as\s+(your|my|an?|the)\s+(legal\s+|electronic\s+|digital\s+)?signature|\bsign\s+(below|here)\b|\b(type|enter|print)\s+(your|my)\s+(full\s+|legal\s+|first\s+and\s+last\s+)?name\s+((below|here|above)\s+)?(to|as)\s+(sign|your\s+signature|an?\s+(electronic\s+)?signature)/i;
  // WHO SIGNS, AND WHEN (autosubmit-2 MF-S1). "Sign below" / "consent to sign" counted on their own,
  // so "The homeowner will sign below once the utility approves." above the homeowner's First / Last
  // name, and "The customer must consent to sign the interconnection agreement electronically; the
  // utility will email it after approval." above the customer's, made those boxes the CLIENT's
  // signature — the authorized signer typed as the homeowner, at learn and at replay (auto-submit
  // would file it). A signing act counts only as the applicant's own act, NOW, read SENTENCE BY
  // SENTENCE:
  //   - never when a THIRD PARTY is the subject of the signing verb — a homeowner / owner / customer /
  //     utility (…) followed by an optional modal and "sign" / "consent to sign". The noun alone is
  //     not it: "you are signing as the property owner or the owner's authorized agent" is the
  //     applicant's act;
  //   - the WEAK wordings ("sign below / here", "consent to sign", "e-signature", "Signature") never
  //     in a sentence about a LATER or OFFLINE act ("will sign", "once … approves", "after approval",
  //     "will email", a printed / downloaded form, DocuSign); the STRONG first-person act ("by typing
  //     your name…", "you are signing", "constitutes your signature") still counts beside such a
  //     clause — demoting it would hand a real signature box to the planner's contact (MF1).
  const STRONG_SIGNING_ACT =
    /by\s+(typing|entering|providing|printing)\s+(your|my)\s+(full\s+|first\s+and\s+last\s+|legal\s+)?name\b|\b(you|i)\s+(are|am)\s+(electronically\s+)?signing\b|constitutes?\s+(your|an?|my|the)\s+(legal\s+|electronic\s+|digital\s+)?signature|\bserves?\s+as\s+(your|my|an?|the)\s+(legal\s+|electronic\s+|digital\s+)?signature|\b(type|enter|print)\s+(your|my)\s+(full\s+|legal\s+|first\s+and\s+last\s+)?name\s+((below|here|above)\s+)?(to|as)\s+(sign|your\s+signature|an?\s+(electronic\s+)?signature)/i;
  const THIRD_PARTY_SIGNS =
    /\b(home\s*-?owners?|(property\s+)?owners?|customers?|utility|utilities|landlords?|tenants?|lenders?|spouses?|co-?applicants?|account\s*holders?|other\s+part(y|ies))('s|s')?\s+((must|will|shall|should|may|can|would|needs?\s+to|has\s+to|have\s+to|(is|are)\s+(required|asked|expected)\s+to|also|then|later)\s+)*(consent\s+to\s+)?(electronically\s+|e-?)?sign(s|ed|ing)?\b/i;
  // THE SIGNING ITSELF is later or offline — never a later DELIVERY (autosubmit-close-2 skeptic: "Please
  // sign below and the permit will be emailed to you after approval." and "I consent to sign this
  // application electronically, and I understand the utility will email the agreement after approval."
  // are the applicant signing NOW; demoting them handed the signature box to the planner's contact).
  const LATER_OR_OFFLINE = new RegExp([
    "\\b(will|shall|would)\\s+((later|then|also)\\s+)?(be\\s+)?(e-?)?sign(ed)?\\b", "\\bto\\s+be\\s+(e-?)?signed\\b",
    "\\bsign(ed|ing)?\\s+(it\\s+|this\\s+|them\\s+)?(later|afterwards?|at\\s+(a\\s+)?later)\\b",
    "\\bprint(ed)?\\s+(and|&)\\s+sign\\b", "\\bprinted\\s+(\\w+\\s+){0,2}(form|copy|document|agreement)\\b", "\\bdownload", "\\bwet[\\s-]+(ink\\s+)?signature\\b", "\\bin\\s+person\\b", "\\bnotari[sz]", "\\bdocu-?sign\\b",
  ].join("|"), "i");
  // WHOSE ACT (autosubmit-close-2 skeptic, MF-S1's spec): the subject blacklist above needs noun + modal +
  // "sign" back to back, and "The homeowner, not the installer, must sign below.", "Property owner: sign
  // here.", "Homeowner to sign below…", "The person named on the utility account must sign below.", "Sign
  // below (homeowner)." got past it — our signer typed into the homeowner's boxes. A sentence that names
  // a THIRD PARTY and has no first person (you / I) and no agent capacity ("the owner or the owner's
  // authorized agent", "the applicant") is that party's act, not ours.
  const THIRD_PARTY_NOUN = /\b(home\s*-?owners?|(property\s+)?owners?|customers?|utility|utilities|landlords?|lessors?|lessees?|tenants?|lenders?|spouses?|co-?applicants?|account\s*holders?|property\s+managers?|trustees?|other\s+part(y|ies)|person\s+named)\b/i;
  const FIRST_PERSON = /\b(you|your|i|my|me)\b/i;
  const AGENT_CAPACITY = /\b(agent|authori[sz]ed|representative|applicant|permittee)\b/i;
  const signingActIn = (text: string | null | undefined, act: RegExp): boolean =>
    String(text ?? "").split(/[.!?;\n]+/).some((s) => act.test(s) && !THIRD_PARTY_SIGNS.test(s)
      && !(THIRD_PARTY_NOUN.test(s) && !FIRST_PERSON.test(s) && !AGENT_CAPACITY.test(s))
      && (STRONG_SIGNING_ACT.test(s) || !LATER_OR_OFFLINE.test(s)));
  const ABOUT_THE_FILING ="\\b(application|permit|this\\s+(form|request|submission|document)|sign(s|ing|ed|ature)?)\\b";
  // The certify / perjury half. The signing half (SIGNING_TEXT) is read through signingActIn (MF-S1).
  const ATTESTATION_TEXT = new RegExp([
    "\\bi\\s+(hereby\\s+)?(certify|attest|declare|swear|affirm|acknowledge and certify)\\b[^.]{0,200}\\b(application|permit|this\\s+(form|request|submission|document))\\b",
    "under\\s+(the\\s+)?penalt(y|ies)\\s+of\\s+perjury[^.]{0,200}" + ABOUT_THE_FILING,
    ABOUT_THE_FILING + "[^.]{0,200}under\\s+(the\\s+)?penalt(y|ies)\\s+of\\s+perjury",
  ].join("|"), "i");
  const attestsIn = (text: string): boolean => ATTESTATION_TEXT.test(text) || signingActIn(text, SIGNING_TEXT);
  // A bare name box — the kind an attestation turns into a signature.
  const NAME_BOX_LABEL =
    /\b(type|print|enter)\s+(in\s+)?(your|my)\s+(full\s+|legal\s+)*name\b|\b(your|my)\s+(full\s+|legal\s+)+name\b|^\s*(full\s+|legal\s+)*name\s*(\*|:)?\s*$|\b(full|legal)\s+name\s+of\s+(the\s+)?(person|individual|party)\b/i;
  // A ROLE's name box ("Applicant Name", "Signer Name", "Owner's Full Name") — a signature box only
  // under a SIGNING statement (MF-E b/c).
  const ROLE_NAME_BOX_LABEL =
    /^\s*(applicant|owner|property\s+owner|signer|signatory|contractor|agent|authorized\s+(agent|signer|signatory|representative))('?s)?\s+(full\s+|legal\s+|printed\s+)?name\s*[*:]?\s*$/i;
  // A label that WRAPS its statement ("<label><span>I certify … this application …</span><span>Full
  // name *</span><input></label>", MF-E a): the box's own name is the label's last segment, the
  // statement its head.
  const labelTail = (t: string): { head: string; tail: string } => {
    const parts = t.split(/(?<=[.!?:])\s*/).map((s) => s.trim()).filter(Boolean);
    const tail = parts.length > 1 ? parts[parts.length - 1] : t;
    return { head: parts.length > 1 ? parts.slice(0, -1).join(" ") : "", tail };
  };
  const isSignatureNameBox = (label: string | null | undefined, textAbove?: string | null): boolean => {
    if (isSignatureNameLabel(label)) return true;
    const t = String(label ?? "").replace(/\s+/g, " ").trim();
    if (!t || TYPE_SIGNATURE_TOGGLE.test(t)) return false;
    const { head, tail } = labelTail(t);
    if (SIGNATURE_LABEL_EXCLUDE.test(tail)) return false;
    const around = `${head}\n${String(textAbove ?? "")}`;
    if ((NAME_BOX_LABEL.test(t) || NAME_BOX_LABEL.test(tail)) && attestsIn(around)) return true;
    return ROLE_NAME_BOX_LABEL.test(tail) && signingActIn(around, SIGNING_ACT_TEXT);
  };
  // A SPLIT signature (MF-E d): "First name" / "Last name" under a SIGNING statement ("By typing
  // your first and last name below you are signing…") — the authorized signer's first / last name,
  // never a contact's. "" = not a part of a signature.
  const FIRST_NAME_BOX = /^\s*(first|given)\s*-?\s*name\s*[*:]?\s*$/i;
  const LAST_NAME_BOX = /^\s*(last|sur|family)\s*-?\s*name\s*[*:]?\s*$/i;
  const signatureNamePartOf = (label: string | null | undefined, textAbove?: string | null): "first" | "last" | "" => {
    const t = String(label ?? "").replace(/\s+/g, " ").trim();
    if (!t) return "";
    const { head, tail } = labelTail(t);
    const part = FIRST_NAME_BOX.test(tail) ? "first" : LAST_NAME_BOX.test(tail) ? "last" : "";
    return part && signingActIn(`${head}\n${String(textAbove ?? "")}`, SIGNING_ACT_TEXT) ? part : "";
  };
  /** The signer's first or last name for a split signature: the first token / the last token
   *  (a trailing Jr./Sr./II/III/IV/Esq. is not a last name; "Signer, Dana" reads last-first).
   *  "" when the name cannot be split into two — the run pauses rather than guess. */
  const splitSignerName = (name: string | null | undefined, part: "first" | "last"): string => {
    const raw = String(name ?? "").replace(/\s+/g, " ").trim();
    if (!raw) return "";
    let first = "";
    let last = "";
    const comma = raw.split(",").map((s) => s.trim()).filter(Boolean);
    if (comma.length === 2 && !/^(jr|sr|ii|iii|iv|esq|phd|md)\.?$/i.test(comma[1])) {
      last = comma[0];
      first = comma[1].split(" ")[0];
    } else {
      const toks = raw.replace(/,/g, " ").split(" ").filter(Boolean);
      while (toks.length > 2 && /^(jr|sr|ii|iii|iv|esq|phd|md)\.?$/i.test(toks[toks.length - 1])) toks.pop();
      if (toks.length < 2) return "";
      first = toks[0];
      last = toks[toks.length - 1];
    }
    return part === "first" ? first : last;
  };
  const isTypeSignatureToggleLabel = (label: string | null | undefined): boolean => !!label && TYPE_SIGNATURE_TOGGLE.test(String(label));

  /**
   * Runs IN THE PAGE: the text AROUND a control within its OWN BLOCK — siblings before AND after
   * it, ascending (nearest first), until the level whose parent also holds ANOTHER, UNRELATED
   * fillable control: there only the siblings up to that control are read, and the reading
   * stops. Never the whole contacts form: an "I certify" tick elsewhere must not turn a plain
   * "Full name" box into a signature.
   *
   * portal-run-close-2 M2. This read "the preceding siblings at up to four ancestor levels", and
   * was wrong both ways: a statement BELOW the box ("By typing your name above you are
   * signing…", skeptic sibBelow) and one in a sibling <section> five levels up (sibAbove5,
   * ordinary Angular nesting) were missed — the installer contact was typed into the signature
   * box, at learn AND at replay — while a contacts step whose "I certify the contact information
   * is accurate" tick sat two siblings above "Full name" became a signature box. RELATED controls
   * do not bound the block: a Date / Title / Initials box, or any control whose label says
   * "sign", is part of a signature block. A checkbox or radio does not bound it either (the
   * attestation tick is one). Capped at twelve levels and `cap` characters.
   */
  // Word-bounded "sign": "Design firm" / "Assigned inspector" are unrelated contact fields and
  // must bound the block (a bare substring let a design-professional section read up to an
  // attestation above it).
  // A first / last / middle name box is part of a split signature block (MF-E d), so the "Last
  // name" box still reads the statement above its "First name" partner.
  const SIGNATURE_BLOCK_RELATED = /\b(date|title|initials?)\b|\b(e-?)?sign|\b(first|last|middle|given|family|sur)\s*-?\s*name\b/i;
  const textAroundInPage = (el: Element, cap = 1500): string => {
    const clean = (s: unknown): string => String(s ?? "").replace(/\s+/g, " ").trim();
    const shownBox = (c: Element): boolean => {
      const r = c.getBoundingClientRect();
      const cs = getComputedStyle(c);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const OTHER = "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]):not([type=reset]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=search]), select, textarea";
    // An unrelated fillable control inside `root` (other than the box itself)?
    const unrelatedIn = (root: Element): boolean => {
      const all = root.matches(OTHER) ? [root] : [];
      return all.concat(Array.from(root.querySelectorAll(OTHER))).some((c) => {
        if (c === el || c.contains(el) || !shownBox(c)) return false;
        const label = String(controlLabelInPage(c) || c.getAttribute("aria-label") || c.getAttribute("placeholder") || `${c.id || ""} ${c.getAttribute("name") || ""}`);
        return !SIGNATURE_BLOCK_RELATED.test(label);
      });
    };
    const bits: string[] = [];
    let total = 0;
    const push = (t: string): void => { if (t && total < cap) { bits.push(t); total += t.length; } };
    const body = el.ownerDocument ? el.ownerDocument.body : null;
    let node: Element | null = el;
    for (let hops = 0; node && node.parentElement && hops < 12 && total < cap; hops++) {
      const parent: Element = node.parentElement;
      const bounded = unrelatedIn(parent);
      // A wrapping <label>/<fieldset>'s own text (its statement) belongs to the box.
      if (node !== el && (node.tagName === "LABEL" || node.tagName === "FIELDSET")) {
        push(clean(Array.from(node.childNodes).filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join(" ")));
      }
      for (const dir of ["previousElementSibling", "nextElementSibling"] as const) {
        let sib: Element | null = node[dir];
        while (sib && total < cap) {
          if (bounded && unrelatedIn(sib)) break;
          // Not the page's chrome: a step bar listing "Signature", a site header or footer.
          const chrome = /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(sib.tagName)
            || sib.matches("nav, header, footer, [role=navigation], [role=banner], [role=contentinfo]")
            || ((sib.matches(BAR_CANDIDATES) || (sib.matches("ol, ul") && shortStepList(sib))) && isStepBar(sib));
          if (!chrome) push(clean((sib as HTMLElement).innerText || sib.textContent));
          sib = sib[dir];
        }
      }
      if (bounded || parent.tagName === "FORM" || parent === body) break;
      node = parent;
    }
    return bits.join(" \n ").slice(0, cap);
  };

  /**
   * Runs IN THE PAGE: is this an e-signature step, and can the bot complete it?
   *   typed — a type-signature switch or typed-signature box is offered (Iowa City: the consent
   *           name + "Enable Type Signature" + the typed box, which draws into the pad for you);
   *           or only a consent-name box and no pad at all;
   *   drawn — a signature pad (a visible <canvas> in a signature container) and NO way to type
   *           it (Carlsbad: "Type in your full-name and draw your signature in the box below").
   * Marks the controls data-al-sig="consent" | "toggle" | "typed" and returns each one's id /
   * label / name for recording. "" = not a signature step. A pad on an ordinary page with no
   * signature wording is not read as a signature step.
   */
  const signatureStepInPage = (): {
    kind: "typed" | "drawn" | "";
    why: string;
    controls: Array<{ role: "consent" | "toggle" | "typed"; id: string; label: string; name: string; tag: string; type: string; part?: "first" | "last"; index: number }>;
  } => {
    const d = (globalThis as { document?: Document }).document;
    const none = { kind: "" as const, why: "", controls: [] };
    if (!d || !d.body) return none;
    for (const e of Array.from(d.querySelectorAll("[data-al-sig]"))) { e.removeAttribute("data-al-sig"); e.removeAttribute("data-al-sig-i"); e.removeAttribute("data-al-sig-part"); }
    const shown = (el: Element): boolean => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const nameOf = (el: Element): string => String(controlLabelInPage(el) || el.getAttribute("aria-label") || el.getAttribute("placeholder") || "").replace(/\s+/g, " ").trim();
    const idWords = (el: Element): string => `${el.id || ""} ${el.getAttribute("name") || ""}`.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-.[\]]+/g, " ");
    const controls: Array<{ role: "consent" | "toggle" | "typed"; id: string; label: string; name: string; tag: string; type: string; part?: "first" | "last"; index: number }> = [];
    // Each control carries its own index (data-al-sig-i): a page with TWO boxes of one role (a
    // split first / last signature) is filled box by box, never twice into the first.
    const take = (el: Element, role: "consent" | "toggle" | "typed", part?: "first" | "last"): void => {
      if (el.getAttribute("data-al-sig")) return;
      el.setAttribute("data-al-sig", role);
      el.setAttribute("data-al-sig-i", String(controls.length));
      if (part) el.setAttribute("data-al-sig-part", part);
      controls.push({ role, id: el.id || "", label: nameOf(el), name: el.getAttribute("name") || "", tag: el.tagName.toLowerCase(), type: String((el as HTMLInputElement).type || "").toLowerCase(), ...(part ? { part } : {}), index: controls.length });
    };
    // The switch: a checkbox / role=switch / button whose label says "Enable Type Signature".
    for (const el of Array.from(d.querySelectorAll("input[type=checkbox], [role=switch], [role=checkbox], button"))) {
      const label = nameOf(el) || String((el as HTMLElement).innerText || "").trim();
      const styledOk = shown(el) || (el as HTMLInputElement).labels && Array.from((el as HTMLInputElement).labels || []).some(shown);
      if (styledOk && isTypeSignatureToggleLabel(label)) take(el, "toggle");
    }
    const parts: Array<{ el: Element; part: "first" | "last" }> = [];
    // The name boxes (disabled ones count: EnerGov's typed box unlocks when the switch is on).
    // NOT AN ECHO: a locked box that already holds a name is the review page showing the
    // signature back (skeptic reviewEchoTyped: "Type Signature" disabled, value "Dana Signer"
    // on the review step ended the run signature_incomplete instead of reaching review). A
    // locked EMPTY box is still a step (EnerGov's typed box before the switch).
    for (const el of Array.from(d.querySelectorAll("input:not([type]), input[type=text], textarea"))) {
      if (!shown(el)) continue;
      const box = el as HTMLInputElement;
      if ((box.disabled || box.readOnly) && String(box.value ?? "").trim() !== "") continue;
      const label = nameOf(el);
      const typedBox = /\btyped?\s*signature\b|signature\s*typed/i.test(`${label} ${idWords(el)}`);
      if (typedBox) { take(el, "typed"); continue; }
      const around = textAroundInPage(el);
      // A <label> that WRAPS the box and its statement reads (capped) as the statement's head —
      // "Full name *" falls off the end (MF-E a). The box's own name is then the nearest text
      // before it inside that label.
      let own = "";
      const wrap = el.closest("label");
      if (wrap && !wrap.getAttribute("for")) {
        for (let s: ChildNode | null = el.previousSibling; s && !own; s = s.previousSibling) {
          own = String(s.nodeType === 3 ? s.nodeValue : ((s as HTMLElement).innerText || s.textContent || "")).replace(/\s+/g, " ").trim();
        }
      }
      if (isSignatureNameBox(label, around) || (own && isSignatureNameBox(own, around))) { take(el, "consent"); continue; }
      const part = signatureNamePartOf(label, around) || (own ? signatureNamePartOf(own, around) : "");
      if (part) parts.push({ el, part });
    }
    // A SPLIT signature is a FIRST and a LAST name box, and the page's only way to sign: a lone
    // "Last name", or First / Last name boxes on a page that already has a signature box (a contact
    // block read past it), stay the planner's.
    if (!controls.some((c) => c.role === "consent" || c.role === "typed") && parts.some((x) => x.part === "first") && parts.some((x) => x.part === "last")) {
      for (const x of parts) take(x.el, "consent", x.part);
    }
    // The pad: a visible canvas inside (or named as) a signature container.
    const pad = Array.from(d.querySelectorAll("canvas")).find((c) => {
      if (!shown(c)) return false;
      for (let p: Element | null = c, i = 0; p && i < 5; p = p.parentElement, i++) {
        if (/signature|sig-?pad|e-?sign/i.test(`${p.id || ""} ${typeof p.className === "string" ? p.className : ""} ${p.getAttribute("aria-label") || ""}`)) return true;
      }
      return false;
    });
    const hasToggle = controls.some((c) => c.role === "toggle");
    const hasTyped = controls.some((c) => c.role === "typed");
    const hasConsent = controls.some((c) => c.role === "consent");
    if (!hasToggle && !hasTyped && !hasConsent && !pad) return none;
    if (!hasToggle && !hasTyped && !hasConsent) {
      // A pad alone is a signature step only when the page's own text says so — and never on
      // the page that names itself the review step: there the pad is the signature ECHOED
      // (skeptic reviewEchoCanvas), and the run must reach review, not stop signature_drawn.
      // A person signs on the review page anyway when the portal wants a drawn one there.
      const text = pageTextWithoutNavigatorInPage(d);
      if (!/\bsign(ature)?\b/i.test(text)) return none;
      if (reviewSignals(text, (globalThis as { location?: { href?: string } }).location?.href)) return none;
      return { kind: "drawn", why: "a signature pad (canvas) and no way to type the signature", controls };
    }
    if (pad && !hasToggle && !hasTyped) return { kind: "drawn", why: "a typed consent name AND a signature pad to draw in, with no type-signature option", controls };
    return { kind: "typed", why: hasToggle ? "a type-signature option" : hasTyped ? "a typed-signature box" : "a typed consent name and no pad", controls };
  };

  /** Runs IN THE PAGE: the page's text with the step navigator cut (the reading reviewPageInPage
   *  and terminalPageInPage judge), for a caller that applies its own wording on top. */
  const reviewTextInPage = (): string => {
    const d = (globalThis as { document?: Document }).document;
    return d && d.body ? pageTextWithoutNavigatorInPage(d) : "";
  };

  /** Runs IN THE PAGE: the labels of VISIBLE controls that appear ONLY inside the step navigator
   *  (a clickable "Review and Submit" step, never a button of the page itself). A label that also
   *  names a control outside the navigator is not listed. Whitespace-collapsed, lower-cased. */
  const navigatorOnlyControlLabelsInPage = (): string[] => {
    const d = (globalThis as { document?: Document }).document;
    if (!d || !d.body) return [];
    const navs = reviewReadingInPage(d).navs;
    const inNav = new Set<string>();
    const outside = new Set<string>();
    for (const el of Array.from(d.querySelectorAll("a, button, [role=button], [role=link], [role=tab], input[type=submit], input[type=button]"))) {
      const r = (el as HTMLElement).getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) continue;
      const names = [controlLabelInPage(el), (el as HTMLElement).innerText, (el as HTMLInputElement).value, el.getAttribute("aria-label")]
        .map((s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase()).filter(Boolean);
      const target = navs.some((n) => n.contains(el)) ? inNav : outside;
      for (const n of names) target.add(n);
    }
    return Array.from(inNav).filter((l) => !outside.has(l));
  };

  /** Runs IN THE PAGE: the step(s) a step navigator marks CURRENT — the reading's own `active`
   *  (aria-current / aria-selected / a whole active-class token, only in a bar that lists the
   *  review step) — and whether any of them is a terminal step, by the step-one rule's own words
   *  (stepOneLabelTerminal: review / summary / confirm / certify / sign / submit / pay). Read-only;
   *  nothing in the shared reading changes. Asked by the learner's planner-review demotion (#188):
   *  no current step, or a terminal-worded one, is no evidence of a form step. */
  const navigatorActiveStepsInPage = (): { steps: string[]; terminal: boolean } => {
    const d = (globalThis as { document?: Document }).document;
    if (!d || !d.body) return { steps: [], terminal: false };
    const steps = reviewReadingInPage(d).active;
    return { steps, terminal: steps.some((t) => stepOneLabelTerminal(t)) };
  };

  /**
   * Runs IN THE PAGE: THE ONE "IS THIS PAGE TERMINAL?" QUESTION — does the page NAME itself the
   * review step, is it read-only, and does it show a filing-shaped control. terminal = review, or
   * read-only with a filing control. Asked by replay's click gate (pageSafetyContext) AND by the
   * network backstop's review-page lockdown, so the two can never disagree about where review is.
   * Unknown (no document) answers every question with undefined.
   *
   * THE PAGE, NOT ITS STEP NAVIGATOR. A wizard lists every step on every page ("Review & Submit"
   * in PowerClerk's step bar, the SPA's stepper header), so the whole body names the review step
   * on page one. The page's LAID-OUT text (innerText, so block boundaries stay word boundaries) is
   * read with the navigator's text cut. Deliberately NOT header/footer: a portal may put the
   * page's own title in a <header>, and losing it would un-name a review page — the direction
   * that files.
   */
  const terminalPageInPage = (): { reviewPage?: boolean; readOnlyPage?: boolean; filingControl?: string; terminal?: boolean } => {
    const d = (globalThis as { document?: Document }).document;
    if (!d || !d.body) return {};
    const reviewPage = reviewSignals(pageTextWithoutNavigatorInPage(d), (globalThis as { location?: { href?: string } }).location?.href);
    const readOnlyPage = readOnlyPageInPage();
    const filing = Array.from(d.querySelectorAll("button, a, input[type=submit], input[type=button], input[type=image], [role=button], [role=link]"))
      .filter((el) => { const r = (el as HTMLElement).getBoundingClientRect(); return r.width > 2 && r.height > 2; })
      .map((el) => String(controlLabelInPage(el) || (el as HTMLElement).innerText || (el as HTMLInputElement).value || ""))
      .find((t) => isFinalSubmitControl(t, { reviewPage }));
    const filingControl = filing || "";
    return { reviewPage, readOnlyPage, filingControl, terminal: reviewPage === true || (readOnlyPage === true && !!filingControl) };
  };

  /**
   * Runs IN THE PAGE: a form control's identity as a HUMAN sees it — attribute names plus the
   * text of its <label for> and its wrapping <label>. Never its value. The CVV that reached a
   * shared recipe as a literal had no telling attribute at all: Accela labels it with a plain
   * <label>CVV:</label>, so reading attributes alone caught the card number and missed its three
   * neighbours.
   */
  /**
   * Runs IN THE PAGE: the text of a LABELLING element about `field`, with every form control's
   * own text removed — the field itself, and any select / option / listbox / combobox / textarea /
   * input / textbox inside the label. A <select>'s textContent is every option (a meter number),
   * a textarea's is what was typed, a widget's rendered selection is the current value. Walked by
   * node, not string-replaced: `<label for=m>Meter <select id=m>..1009283745..</select></label>`
   * gave "Meter --1009283745" on the label[for] route, which also un-matched BARE_METER_LABEL
   * (recorder skeptic F5, probes G-a / H).
   */
  const labelTextOf = (labelEl: Element | null | undefined, field: Element | null | undefined): string => {
    if (!labelEl) return "";
    // Only a FIELD has a value to leak. A button or link labelled by itself or by a container
    // (aria-labelledby="btn row3") keeps its text, exactly as before.
    const FIELDISH = "select, textarea, input:not([type=submit]):not([type=button]):not([type=image]):not([type=reset]), [role=combobox], [role=listbox], [role=textbox], [role=searchbox]";
    if (!field || typeof field.matches !== "function" || !field.matches(FIELDISH)) return String(labelEl.textContent || "").replace(/\s+/g, " ").trim();
    const SKIP ="select, option, optgroup, textarea, input, [role=listbox], [role=combobox], [role=option], [role=textbox], [role=searchbox], [contenteditable=true]";
    let out = "";
    const walk = (n: Node): void => {
      if (n.nodeType === 3) { out += n.nodeValue || ""; return; }
      if (n.nodeType !== 1) return;
      const e = n as Element;
      // A removed control leaves a word boundary; plain text concatenates exactly as textContent.
      if (field && e === field) { out += " "; return; }
      if (e !== labelEl && typeof e.matches === "function" && e.matches(SKIP)) { out += " "; return; }
      if (/^(SCRIPT|STYLE|TEMPLATE)$/.test(e.tagName)) return;
      for (const c of Array.from(n.childNodes)) walk(c);
    };
    // A labelling element that IS a control, or sits inside the field (a widget's rendered
    // selection), labels nothing — it is the field's own value.
    if (field && (labelEl === field || field.contains(labelEl))) return "";
    if (labelEl !== field && typeof labelEl.matches === "function" && labelEl.matches("select, option, textarea, input, [role=option], [role=listbox]")) return "";
    walk(labelEl);
    return out.replace(/\s+/g, " ").trim();
  };

  const fieldIdentityInPage = (el: Element): FieldIdentity => {
    const labels: string[] = [];
    const id = el.getAttribute("id");
    let forLabel: Element | null = null;
    if (id) {
      try {
        const root = (el.getRootNode ? el.getRootNode() : null) as Document | null;
        const esc = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id.replace(/"/g, '\\"');
        forLabel = root && root.querySelector ? root.querySelector(`label[for="${esc}"]`) : null;
        const t = labelTextOf(forLabel, el);
        if (t) labels.push(t);
      } catch { /* attributes are still read */ }
    }
    const wrap = el.closest ? el.closest("label") : null;
    if (wrap && wrap !== forLabel) {
      // A <select>/<textarea> inside its <label>: the label's text minus every control's own text
      // (its options / what was typed) — never a value.
      const t = labelTextOf(wrap, el);
      if (t) labels.push(t);
    }
    return {
      label: labels.join(" ").replace(/\s+/g, " ").trim(),
      name: el.getAttribute("name") || "",
      id: id || "",
      autocomplete: el.getAttribute("autocomplete") || "",
      type: String((el as HTMLInputElement).type || ""),
      placeholder: el.getAttribute("placeholder") || "",
      ariaLabel: el.getAttribute("aria-label") || "",
    };
  };

  /**
   * Runs IN THE PAGE: the ARIA role a replay selector should use for this control. An
   * <input type=submit|button|image|reset> is a BUTTON — mapping every INPUT to "textbox" made
   * `<input type=submit value="Next">` a selector that can never match at replay.
   */
  const controlRoleInPage = (el: Element): string => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName;
    if (tag === "INPUT") {
      const t = String((el as HTMLInputElement).type || "text").toLowerCase();
      if (t === "submit" || t === "button" || t === "image" || t === "reset") return "button";
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "file" || t === "hidden") return "";
      return "textbox";
    }
    return ({ BUTTON: "button", SELECT: "combobox", A: "link", TEXTAREA: "textbox", SUMMARY: "button" } as Record<string, string>)[tag] || "";
  };

  /**
   * Runs IN THE PAGE: the label a PERSON reads on this control — the text every click
   * classifier (submit? pay? filing?) is asked about, so an empty answer is a hole: the
   * recorder once captured `<input type=submit value="Submit">` and `<button><img
   * alt="Submit Application"></button>` as replayable clicks because it read neither `value`
   * nor `alt`. Read in accessible-name order: aria-label, aria-labelledby, <label for>, a
   * wrapping <label> (form fields), a button's value / an image's alt / an img child's alt,
   * the text of a button or link, placeholder, title.
   *
   * A form field's own TEXT is never its label: a <select>'s textContent is every option
   * concatenated (a meter-number select would copy the meter numbers into the recipe), a
   * listbox/combobox's is its options, a textarea's is what was typed.
   */
  /**
   * Runs IN THE PAGE: does this aria-labelledby target RENDER THE WIDGET'S CURRENT SELECTION
   * rather than label it? Generic, not select2/chosen-only (checker close-mustfix MF3: a plain ARIA
   * combobox with aria-labelledby="lbl cur", #cur a sibling span showing the previously selected
   * meter number, put that number in the recorded selector). Any one of:
   *   1. PARTNER OF A NATIVE CONTROL the widget fronts: its id is "<stem>_label" / "-label" /
   *      "_container" / "_display" / "_selection" / "_value" / "select2-<stem>-container", and
   *      <stem> (or <stem>_input / _select / _focus) is a native select/input other than the field
   *      — or a container holding both the field and such a native control (PrimeFaces' <id> div
   *      around <id>_focus, <id>_input and <id>_label);
   *   2. ITS TEXT IS THE FIELD'S VALUE: the field's own value / aria-valuetext / selected option,
   *      or the value of a hidden native control right beside it;
   *   3. THE ARIA 1.0 "label value" PAIR: the list also names a real label (label, legend,
   *      heading) and this target is not one but a sibling element of the field (or of the
   *      field's wrapper) — the pattern that labels a widget by its label AND its displayed value.
   * The capture listener runs BEFORE the page updates the display, so rule 2 sees the PRIOR value
   * in the display and an empty native control; rules 1 and 3 are structural and carry that case.
   */
  const isRenderedValueOf = (t: Element, field: Element, all: Element[]): boolean => {
    if (!field || typeof field.matches !== "function") return false;
    const FIELDISH = "select, textarea, input:not([type=submit]):not([type=button]):not([type=image]):not([type=reset]), [role=combobox], [role=listbox], [role=textbox], [role=searchbox], [role=spinbutton]";
    if (!field.matches(FIELDISH)) return false;
    const clean = (s: unknown): string => String(s ?? "").replace(/\s+/g, " ").trim();
    const root = (field.getRootNode ? field.getRootNode() : null) as Document | ShadowRoot | null;
    const byId = (id: string): Element | null => {
      try { return root && (root as Document).getElementById ? (root as Document).getElementById(id) : (root ? root.querySelector(`#${CSS.escape(id)}`) : null); } catch { return null; }
    };
    const isNative = (e: Element | null): e is HTMLInputElement | HTMLSelectElement =>
      !!e && e !== field && (e.tagName === "SELECT" || (e.tagName === "INPUT" && !/^(submit|button|image|reset|checkbox|radio|file)$/i.test(String((e as HTMLInputElement).type || ""))));
    const nativeText = (e: HTMLInputElement | HTMLSelectElement): string[] => {
      const out = [clean(e.value)];
      if (e.tagName === "SELECT") for (const o of Array.from((e as HTMLSelectElement).selectedOptions || [])) out.push(clean(o.textContent));
      return out.filter(Boolean);
    };
    // 1. partner of a native control
    const id = String(t.getAttribute("id") || "");
    const m = /^select2-(.+)-container$/.exec(id) || /^(.+?)[_-](label|container|display|selection|value|text)$/i.exec(id);
    if (m) {
      const stem = m[1];
      for (const cand of [stem, `${stem}_input`, `${stem}_select`, `${stem}_focus`, `${stem}-input`]) {
        const e = byId(cand);
        if (isNative(e) && e !== field) return true;
        if (e && cand === stem && e.contains(field) && e.contains(t) && e.querySelector("select, input[type=hidden]")) return true;
      }
    }
    // 2. its text is the field's value
    const text = clean(t.textContent);
    if (text) {
      const values: string[] = [];
      const f = field as HTMLInputElement | HTMLSelectElement;
      if (typeof f.value === "string") values.push(clean(f.value));
      values.push(clean(field.getAttribute("aria-valuetext")));
      if (field.tagName === "SELECT") for (const o of Array.from((field as HTMLSelectElement).selectedOptions || [])) values.push(clean(o.textContent));
      for (const sib of [field.previousElementSibling, field.nextElementSibling]) {
        if (isNative(sib) && (String((sib as HTMLInputElement).type || "").toLowerCase() === "hidden" || sib.tagName === "SELECT")) values.push(...nativeText(sib));
      }
      if (values.filter(Boolean).includes(text)) return true;
    }
    // 3. the "label value" pair
    const POSITIVE = (e: Element): boolean => /^(LABEL|LEGEND|H[1-6]|CAPTION|TH|DT)$/.test(e.tagName) || e.getAttribute("role") === "heading";
    if (!POSITIVE(t) && all.some((o) => o !== t && POSITIVE(o))) {
      const parents = [field.parentElement, field.parentElement ? field.parentElement.parentElement : null].filter(Boolean);
      if (t.parentElement && parents.includes(t.parentElement)) return true;
    }
    return false;
  };

  const controlLabelInPage = (el: Element): string => {
    const clean = (s: unknown): string => String(s ?? "").replace(/\s+/g, " ").trim();
    const tag = el.tagName;
    const role = String(el.getAttribute("role") || "").toLowerCase();
    const type = String((el as HTMLInputElement).type || "").toLowerCase();
    const aria = clean(el.getAttribute("aria-label"));
    if (aria) return aria.slice(0, 120);
    const root = (el.getRootNode ? el.getRootNode() : null) as Document | ShadowRoot | null;
    const byId = (id: string): Element | null => {
      try { return root && (root as Document).getElementById ? (root as Document).getElementById(id) : (root ? root.querySelector(`#${CSS.escape(id)}`) : null); } catch { return null; }
    };
    // EVERY LABEL ROUTE STRIPS THE FIELD'S OWN TEXT (labelTextOf): aria-labelledby that points at
    // a widget's rendered selection (select2's "select2-<id>-container" — the CURRENT VALUE) or at
    // a container holding the field, a label[for] that wraps its own <select>, a wrapping label.
    const lbTargets = String(el.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)
      .map((id) => byId(id)).filter((t): t is Element => !!t);
    const labelledBy = clean(lbTargets.filter((t) => !isRenderedValueOf(t, el, lbTargets))
      .map((t) => labelTextOf(t, el)).join(" "));
    if (labelledBy) return labelledBy.slice(0, 120);
    const isField = tag === "SELECT" || tag === "TEXTAREA" || (tag === "INPUT" && !/^(submit|button|image|reset)$/.test(type));
    const id = el.getAttribute("id");
    if (id && root) {
      try {
        const lbl = root.querySelector(`label[for="${CSS.escape(id)}"]`);
        const t = clean(labelTextOf(lbl, el));
        if (t) return t.slice(0, 120);
      } catch { /* fall through */ }
    }
    if (isField) {
      // A wrapping <label>'s text, minus every control's own text (a <select> inside a <label>).
      const wrap = el.closest ? el.closest("label") : null;
      if (wrap) {
        const t = clean(labelTextOf(wrap, el));
        if (t) return t.slice(0, 120);
      }
    }
    if (tag === "INPUT" && /^(submit|button|reset)$/.test(type)) {
      const v = clean((el as HTMLInputElement).value || el.getAttribute("value"));
      if (v) return v.slice(0, 120);
    }
    if (tag === "INPUT" && type === "image") {
      const a = clean(el.getAttribute("alt") || el.getAttribute("value"));
      if (a) return a.slice(0, 120);
    }
    const textless = isField || role === "listbox" || role === "combobox" || role === "option" || role === "textbox" || role === "searchbox";
    if (!textless) {
      const t = clean(el.textContent);
      if (t) return t.slice(0, 120);
      const img = el.querySelector ? el.querySelector("img[alt], [role=img][aria-label]") : null;
      const alt = clean(img && (img.getAttribute("alt") || img.getAttribute("aria-label")));
      if (alt) return alt.slice(0, 120);
    }
    const ph = clean(el.getAttribute("placeholder"));
    if (ph) return ph.slice(0, 120);
    return clean(el.getAttribute("title")).slice(0, 120);
  };

  /** Runs IN THE PAGE: is this element a payment-card field? Its own identity decides first; a
   *  bare expiry decides by whether a card field shares its form (or document). */
  const isPaymentElementInPage = (el: Element): boolean => {
    if (isPaymentField(fieldIdentityInPage(el))) return true;
    const form = (el as HTMLInputElement).form;
    const scope = (form || (el.getRootNode ? el.getRootNode() : null)) as ParentNode | null;
    const others = scope && typeof scope.querySelectorAll === "function" ? Array.from(scope.querySelectorAll("input, select, textarea")) : [];
    const cardFieldNearby = others.some((o) => o !== el && isPaymentField(fieldIdentityInPage(o)));
    return isPaymentField(fieldIdentityInPage(el), { cardFieldNearby });
  };

  /**
   * Runs IN THE PAGE: may an overlay DISMISSER (not a recorded step) click this control? Returns
   * the refusal reason, or "" when the click only closes something.
   *
   * The dismisser's list reaches `[role=dialog] button` and a bare "OK": on a confirm dialog that
   * says "You are about to submit your application", OK IS the filing click, and the first button
   * of a Bootstrap confirm can be "Submit Application" itself. A close-only label (Got it, Close,
   * Dismiss, x, Cancel, a close icon) closes whatever the dialog says. Any other label — OK, Yes,
   * Accept, Confirm, a dialog's arbitrary first button — answers the dialog's QUESTION, so the
   * dialog's own text is read too: a question about submitting, filing or paying is refused.
   * Unknown (no element) refuses.
   *
   * INVARIANT (checker close-mustfix P1 — a word list lost to "send your application to the
   * city", "your card will be charged", "By accepting you certify"): the dismisser clicks ONLY
   * (i) a close-only control, or (ii) an answer-shaped control inside a container POSITIVELY
   * identified as a cookie / consent / announcement banner — and in both cases never a control
   * that submits, posts back or navigates. Everything else, including a control in no container
   * at all, is unknown and refused.
   */
  const dismissalRefusalInPage = (el: Element | null | undefined): string => {
    if (!el) return "the control could not be read";
    const clean = (s: unknown): string => String(s ?? "").replace(/\s+/g, " ").trim();
    const h = el as HTMLElement;
    const label = clean(controlLabelInPage(el) || h.innerText || (el as HTMLInputElement).value || "");
    const shown = `"${label.slice(0, 40) || "(unlabelled)"}"`;
    if (isPayFee(label)) return `"${label.slice(0, 60)}" pays a fee`;
    if (isSubmitIntent(label, null) || isFinalSubmitControl(label, { reviewPage: true })) return `"${label.slice(0, 60)}" is submit-worded`;
    // (b) A DISMISSER NEVER SUBMITS OR NAVIGATES, whatever it is labelled. A dismissal only hides
    // something; a control that sends a form, posts back or follows a link does more than that,
    // and the page decides what (checker's panelOk / dialogSendYes: an OK and a Yes that were
    // each a form's submit button, four filing POSTs per replay). Only SUBMITTERS count: a
    // type=button inside ASP.NET's one whole-page <form method=post> is not one, or every close
    // icon on Accela would be refused — what its script does is the network backstop's question.
    const moves = submitsOrNavigatesInPage(el);
    if (moves) return `${shown} ${moves} — a dismisser never submits or navigates`;
    // (i) CLOSE-ONLY IS DECIDED BY WHAT A PERSON READS ON THE CONTROL — its visible label or
    // aria-label (X, Close, Dismiss, No thanks, Cancel, an icon) — NEVER by its class. An
    // ANSWER-shaped label is never close-only whatever its id or class says: Materialize's own
    // documented modal gives the ANSWER "Agree" class modal-close, and the dismisser answered
    // "Submit your application to the city?" through the class token (close2-safety checker:
    // matForm / matFetch / matDelayed / matDelayedXhr). An id/class close token (PowerClerk's
    // #cpr-banner-dimiss-btn, .btn-close, ExtJS x-tool-close) counts ONLY for a control with no
    // label of its own — an icon.
    const cls = String(el.getAttribute("class") || "");
    const idAttr = String(el.getAttribute("id") || "");
    const aria = clean(el.getAttribute("aria-label"));
    const visibleText = clean(h.innerText || h.textContent || "");
    const ANSWER = /^(ok|okay|yes|accept|accept all|accept all cookies|allow|allow all|allow cookies|agree|i agree|confirm|continue|proceed|i understand|understood|submit)\b[.!]?$/i;
    const answer = ANSWER.test(label) || ANSWER.test(visibleText);
    const CLOSE_WORDS = /^(got it|dismiss|close|cancel|no thanks|no,? thanks|not now|skip|maybe later|later|×|x|✕|✖)$/i;
    const iconOnly = !label && !visibleText;
    const closeOnly = !answer && (
      CLOSE_WORDS.test(label)
      || (/^(close|dismiss)\b/i.test(aria) && (!visibleText || CLOSE_WORDS.test(visibleText)))
      || (iconOnly && (/\b(btn-close|x-tool-close)\b/.test(cls) || /(^|[\s_-])(dismiss|dimiss|close)([\s_-]|$)/i.test(`${idAttr} ${cls}`))));
    if (closeOnly) return "";
    // (ii) AN ANSWER (OK / Yes / Accept / Confirm / Continue / Proceed / I agree) is allowed ONLY
    // inside a container POSITIVELY identified as a cookie / consent / announcement banner — by
    // its own attributes (id, class, aria-label: a consent framework's names), or by its text
    // saying cookies / consent / what's new. Every other container is UNKNOWN, and an unknown
    // question is refused: "Are you ready to send your application to the city?" and "Your card
    // will be charged $450.00" both passed a word list that did not know those words.
    if (!answer) return `${shown} is neither a close control (by its label) nor an answer to a known banner — the dismisser does not click what it cannot identify`;
    const CONSENT_ATTR = /cookie|consent|gdpr|ccpa|onetrust|cookiebot|cybot|truste|osano|usercentrics|didomi|qc-cmp|cmp-?banner|cc-(window|banner)|privacy-?banner|announcement|whats-?new|what-?s-?new|new-?feature|release-?notes/i;
    let container: Element | null = null;
    let byAttr = false;
    for (let p: Element | null = el.parentElement, depth = 0; p && depth < 10; p = p.parentElement, depth++) {
      if (/^(BODY|HTML|FORM|MAIN)$/.test(p.tagName)) break;
      const attrs = `${p.getAttribute("id") || ""} ${p.getAttribute("class") || ""} ${p.getAttribute("aria-label") || ""}`;
      if (CONSENT_ATTR.test(attrs)) { container = p; byAttr = true; break; }
    }
    if (!container) {
      const DIALOGISH = "[role=dialog], [role=alertdialog], dialog, .modal, [class*=modal], .popover, [class*=x-window], [class*=banner], [class*=notice], [class*=panel], [class*=confirm]";
      container = el.closest ? el.closest(DIALOGISH) : null;
      // THE WHOLE DIALOG, NOT ITS FOOTER. "[class*=modal]" also matches Materialize/Bootstrap's
      // .modal-footer / .modal-content: the nearest match held only the button, so the dialog's
      // question ("Submit your application to the city?") was never read. Climb to the OUTERMOST
      // DIALOG ancestor (a few levels, never past body/form/main; a layout "panel" or "banner"
      // wrapping the whole page is not climbed into).
      const MODALISH = "[role=dialog], [role=alertdialog], dialog, .modal, [class*=modal], [class*=x-window], .popover";
      for (let p: Element | null = container ? container.parentElement : null, depth = 0; p && depth < 6; p = p.parentElement, depth++) {
        if (/^(BODY|HTML|FORM|MAIN)$/.test(p.tagName)) break;
        if (p.matches(MODALISH)) container = p;
      }
      if (!container) {
        // The nearest fixed/sticky box the control sits in (a floating banner has no class name).
        for (let p: Element | null = el.parentElement; p && !/^(BODY|HTML)$/.test(p.tagName); p = p.parentElement) {
          const pos = getComputedStyle(p).position;
          if (pos === "fixed" || pos === "sticky") { container = p; break; }
        }
      }
    }
    if (!container) return `${shown} answers a question outside any container this code can identify — refused`;
    let text = clean((container as HTMLElement).innerText || container.textContent || "");
    const own = clean(h.innerText || h.textContent || "");
    if (own) text = text.split(own).join(" ");
    // ANY FILING OR PAYING WORD VETOES THE BANNER, however it was identified.
    if (isPayFee(text) || /\$\s*\d|\b(charged?|charges|debit(ed)?|fees?)\b/i.test(text)) return `${shown} answers a question about paying: "${text.slice(0, 80)}"`;
    // ("Cookies are small text FILES" is every consent banner, so bare "file" is not a veto.)
    if (isSubmitIntent(text, null) || /\b(submi(t|ts|tted|tting|ssion)|fil(e|ing)\s+(this|the|your|my|an?)\b|filed\b|(send|sent)\b[^.]{0,40}\b(city|county|agency|department|division|utility|application|permit|request)|certif|attest|under\s+penalt|cannot\s+be\s+undone|application)/i.test(text)) {
      return `${shown} answers a question about filing: "${text.slice(0, 80)}"`;
    }
    const byText = /\bcookies?\b|\bconsent\b|what'?s\s+new|\bnew\s+feature/i.test(text) && text.length <= 600;
    if (byAttr || byText) return "";
    return `${shown} answers a question that is not a known cookie / consent / announcement banner: "${text.slice(0, 80)}"`;
  };

  /** Runs IN THE PAGE: would activating this control submit a form, post back or navigate? The
   *  reason, or "". SUBMITTERS only: a <button> whose type is submit (or missing — the default)
   *  inside a form, an input type=submit|image inside a form, a link with a real href, or any
   *  href/onclick that calls __doPostBack / WebForm_DoPostBackWithOptions / requestSubmit /
   *  .submit(). A type=button, a bare href="#" and javascript:void(0) are not. */
  const submitsOrNavigatesInPage = (el: Element): string => {
    const tag = el.tagName;
    const type = String(el.getAttribute("type") || "").toLowerCase();
    const link = el.closest ? el.closest("a[href]") : null;
    const code = `${el.getAttribute("onclick") || ""} ${el.getAttribute("href") || ""} ${link ? `${link.getAttribute("onclick") || ""} ${link.getAttribute("href") || ""}` : ""}`;
    if (/__doPostBack|WebForm_DoPostBack|requestSubmit|\.submit\s*\(/i.test(code)) return "posts the page back";
    const form = (el as HTMLButtonElement).form || null;
    if (tag === "BUTTON" && (type === "" || type === "submit") && form) return "is a submit button in a form";
    if (tag === "INPUT" && (type === "submit" || type === "image") && form) return "is a submit button in a form";
    if (link) {
      const href = String(link.getAttribute("href") || "").trim();
      if (href && !/^#/.test(href) && !/^javascript:\s*(void\s*\(\s*0\s*\)|;|false|undefined)?\s*;?\s*$/i.test(href)) return "is a link that navigates";
    }
    return "";
  };

  // Request-URL predicates (network recorder, implicit submission). Portal endpoints concatenate
  // words ("SubmitApplication", "CompleteApplication"), so these have no trailing word boundary.
  // "Submittal" is a document set, not a submit (#144, owner ruling 2026-11-11): CityView uploads a
  // draft's documents to ".../UploadAndCommitSubmittalRequirementFile", EnerGov has "Submittal
  // Requirements", and the backstop aborted every such upload. A URL that ENDS in "submit" after
  // "Submittal" ("SubmittalSubmit") still files.
  const FINAL_SUBMIT_URL = /(submit(?!tal)|finali[sz]e|completeapplication|fileapplication|continueapplication)/i;
  // Rule 1's whole vocabulary (filingBackstop's PAYMENT RULE): payment stays blocked only for URLs
  // this names. After the hand-over a person's input lifts the filing-URL rule and the lockdown for
  // 4 s, so a processor it does not name passes then like any other request. Processors (Helm
  // Should-fix 13, #333): a HOST token so the real endpoint matches (authorize.net, pointandpay,
  // govpay) and an anchored PATH token (/xml/vN/request.api, /api/vN/transactions, fees/settle,
  // /gps/user/). Keep every token anchored: a loose one aborts a portal's own filing
  // (approvedFinalSubmit.dom.smoke.ts). Plain regex syntax only: this source also runs in the page.
  const PAY_FEE_URL = /(payment|checkout|invoice|paymentus|payfee|placeorder|authorize\.net|\/xml\/v\d+\/request\.api|pointandpay|\/api\/v\d+\/transactions|fees?\/settle|govpay|\/gps\/user\/)/i;
  // A bare "pay" counts only as a WHOLE PATH SEGMENT (/pay, /pay/fee, …/pay?x, …/pay;jsessionid=…),
  // never inside a word: /payload, /paystub, /display, /payee stay negative (#379). Tested on the
  // path only (the URL before "?" / "#"), so a "/pay" inside a query value is not a segment.
  const PAY_SEGMENT_URL = /\/pay(?=[\/?#;]|$)/i;
  // #379: a percent-encoded letter must not hide a word. Many servers decode the path before
  // routing (IIS/ASP.NET does), so "/S%75bmitApplication" or "/%70ayment/charge" lands on the
  // filing or payment handler. Decode every ASCII %XX escape ONCE, escape by escape (one pass, so
  // "%2575" becomes "%75" and no more): a malformed escape such as "%zz" stays as written and does
  // not stop the rest of the URL decoding, which a whole-string decodeURIComponent would. Only
  // ASCII escapes (%00-%7F) can spell an ASCII word, so this decodes everything a per-segment
  // decodeURIComponent could turn into one. Both forms are tested, so this only WIDENS.
  const urlForms = (u: string): string[] => {
    const decoded = u.replace(/%([0-7][0-9a-f])/gi, (_m: string, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    return decoded === u ? [u] : [u, decoded];
  };
  const isPayUrlText = (u: string): boolean => {
    if (urlForms(u).some((f) => PAY_FEE_URL.test(f))) return true;
    const path = u.split(/[?#]/)[0];
    return urlForms(path).some((f) => PAY_SEGMENT_URL.test(f));
  };
  const isSubmitOrPayRequestUrl = (url: string | null | undefined): boolean => {
    const u = String(url ?? "");
    return !!u && (urlForms(u).some((f) => FINAL_SUBMIT_URL.test(f)) || isPayUrlText(u));
  };
  const isPayRequestUrl = (url: string | null | undefined): boolean => {
    const u = String(url ?? "");
    return !!u && isPayUrlText(u);
  };

  /**
   * Runs IN THE PAGE: what an Enter key in this element would ACTIVATE by the form's implicit
   * submission — the form's default button (the first submit button in tree order, which is what
   * form.requestSubmit() and Enter use), or, with no button, the form's own action. null when Enter
   * here submits nothing: not in a form, a textarea (newline), or a button (Enter activates the
   * button itself, which the caller already judged).
   *
   * A recipe "press Enter" in a Parcel Number box whose form's only button is "Submit
   * Application" FILES — the gate that read the focused box's label saw "Parcel Number" (replay
   * skeptic, enter-probe.log). The default button is tagged data-al-default-submit="1" so the
   * caller can judge it with its full click gate.
   */
  /** AN AUTOCOMPLETE WIDGET'S OWN STAMP (#139): a class token a widget library writes on the input it
   *  drives — jQuery UI "ui-autocomplete-input", typeahead.js "tt-input", "autocomplete-input" and
   *  "<lib>-autocomplete-input", a whole "typeahead" token. Never a token that says the opposite
   *  ("autocomplete-off", "noautocomplete", "typeahead-disabled"), and never a box's own wording (a
   *  placeholder "Autocomplete disabled" is not a widget). THE ONE ANSWER: the Enter identity
   *  (enterIdentityInPage) and the learner's type-ahead classifier (toExtractedField) both read it. */
  const isAutocompleteWidgetClass = (className: string | null | undefined): boolean => {
    const tokens = String(className ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    return tokens.some((t) => !/off|no|disable/.test(t)
      && (t === "ui-autocomplete-input" || t === "tt-input" || t === "autocomplete-input" || t === "typeahead"
        || /^[a-z0-9]+(?:-[a-z0-9]+)*-autocomplete-input$/.test(t)));
  };

  /** WHERE A SUBMITTER POSTS (#139 fix round). `button.formAction` is the PAGE's own URL when the
   *  button has no formaction attribute (HTML: a missing formaction reflects the document address),
   *  so `btn.formAction || form.action` never read the form's action: a box in
   *  <form action="/permit/submitApplication"> with a plain <button>Go</button> was allowed Enter and
   *  posted the filing (adversarial probe). The button's own formaction only when it has one, else
   *  the form's action (the document address when the form names none, which is where it posts). */
  const submitActionOf = (btn: Element, form: HTMLFormElement | null): string => {
    const own = btn.hasAttribute && btn.hasAttribute("formaction") ? String((btn as HTMLButtonElement).formAction || "") : "";
    const formOwner = ((btn as HTMLButtonElement).form || form) as HTMLFormElement | null;
    return own || String(formOwner ? formOwner.action : "") || "";
  };

  const implicitSubmitInPage = (el: Element | null | undefined): { label: string; action: string; tagged: boolean; missingDefault?: string } | null => {
    if (!el) return null;
    const tag = el.tagName;
    if (tag === "TEXTAREA" || tag === "BUTTON" || tag === "A" || tag === "SELECT") return null;
    if (tag === "INPUT" && /^(submit|image|button|reset|checkbox|radio|file)$/i.test(String((el as HTMLInputElement).type || ""))) return null;
    const form = (el as HTMLInputElement).form || (el.closest ? el.closest("form") : null);
    for (const old of Array.from(document.querySelectorAll("[data-al-default-submit]"))) old.removeAttribute("data-al-default-submit");
    // A DECLARED DEFAULT BUTTON OUTRANKS TREE ORDER. ASP.NET's Panel DefaultButton renders
    // onkeypress="return WebForm_FireDefaultButton(event, '<id>')" on an ancestor: Enter clicks
    // THAT button and cancels the browser's own implicit submission. The first submit was
    // "Search" and the declared default "Submit Application" on the checker's aspnetDefault
    // fixture — the exact markup WebForms emits, and Accela is WebForms.
    //
    // READ AS THE BROWSER RUNS IT: the handler PROPERTY (String(p.onkeypress)) as well as the
    // attribute, with any argument name, up through the document and the window. WebForms and
    // page scripts set it after load — `pnl.onkeypress = function(e){ return
    // WebForm_FireDefaultButton(e, 'btnFile') }` pointed Enter at a hidden "Submit Application"
    // that an attribute-only read never saw (close2-safety checker, scriptDefaultHidden).
    const handlerSource = (n: unknown): string => {
      const o = n as { onkeypress?: unknown; onkeydown?: unknown; getAttribute?: (a: string) => string | null };
      let s = "";
      try { if (typeof o.getAttribute === "function") s += ` ${o.getAttribute("onkeypress") || ""} ${o.getAttribute("onkeydown") || ""}`; } catch { /* unreadable attribute */ }
      try { if (o.onkeypress) s += ` ${String(o.onkeypress)}`; if (o.onkeydown) s += ` ${String(o.onkeydown)}`; } catch { /* unreadable property */ }
      return s;
    };
    const chain: unknown[] = [];
    for (let p: Node | null = el; p; p = p.parentNode) chain.push(p);
    chain.push(globalThis);
    for (const node of chain) {
      const p = node as Element;
      const m = /WebForm_FireDefaultButton\s*\(\s*[\w$.]+\s*,\s*['"]([^'"]+)['"]/.exec(handlerSource(node));
      const id = m ? m[1] : (typeof p.getAttribute === "function" ? (p.getAttribute("data-default-button") || p.getAttribute("data-defaultbutton") || "") : "");
      if (!id) continue;
      const declared = document.getElementById(id);
      if (!declared) return { label: "", action: "", tagged: false, missingDefault: id.slice(0, 60) };
      declared.setAttribute("data-al-default-submit", "1");
      const label = String(controlLabelInPage(declared) || (declared as HTMLElement).innerText || (declared as HTMLInputElement).value || "").replace(/\s+/g, " ").trim();
      return { label, action: submitActionOf(declared, form), tagged: true };
    }
    if (!form) return null;
    const btn = Array.from(form.elements).find((c) => (c.tagName === "BUTTON" && String((c as HTMLButtonElement).type || "submit").toLowerCase() === "submit")
      || (c.tagName === "INPUT" && /^(submit|image)$/i.test(String((c as HTMLInputElement).type || "")))) as HTMLButtonElement | HTMLInputElement | undefined;
    if (btn) {
      btn.setAttribute("data-al-default-submit", "1");
      const label = String(controlLabelInPage(btn) || (btn as HTMLElement).innerText || (btn as HTMLInputElement).value || "").replace(/\s+/g, " ").trim();
      return { label, action: submitActionOf(btn, form), tagged: true };
    }
    return { label: "", action: String(form.action || ""), tagged: false };
  };

  /** Runs IN THE PAGE: would Enter in this element file or pay by implicit submission? The
   *  reason, or "". For a widget that presses Enter with no chokepoint of its own (comboboxFill). */
  const implicitSubmitRefusalInPage = (el: Element | null | undefined): string => {
    const imp = implicitSubmitInPage(el);
    if (!imp) return "";
    if (imp.missingDefault) return `Enter here activates the declared default button #${imp.missingDefault}, which is not on the page — unknown`;
    if (isPayFee(imp.label)) return `Enter here activates "${imp.label.slice(0, 60)}", which pays a fee`;
    if (isSubmitIntent(imp.label, null) || isFinalSubmitControl(imp.label, { reviewPage: true })) return `Enter here activates "${imp.label.slice(0, 60)}", which is submit-worded`;
    if (isSubmitOrPayRequestUrl(imp.action)) return `Enter here submits the form to ${imp.action.slice(0, 80)}, a filing/payment endpoint`;
    // A FORM WHOSE OWN ACTION FILES OR PAYS refuses Enter whatever button it has (#139 fix round): a
    // button's formaction may point elsewhere today, and a page script can submit the form itself.
    const box = el as Element;
    const form = ((box as HTMLInputElement).form || (box.closest ? box.closest("form") : null)) as HTMLFormElement | null;
    const formAction = form && form.hasAttribute("action") ? String(form.action || "") : "";
    if (formAction && isSubmitOrPayRequestUrl(formAction)) return `Enter here is inside a form that posts to ${formAction.slice(0, 80)}, a filing/payment endpoint`;
    // A SIGNATURE REQUEST is never Enter's to send (#139 fix round): the replay's click gate refused
    // it on the default button and this shared question did not ("Request Signatures" as the form's
    // default: allowed, posted).
    if (isSignatureRequestControl(imp.label)) return `Enter here activates "${imp.label.slice(0, 60)}", which sends a signature request`;
    return "";
  };

  /**
   * Runs IN THE PAGE: may the BOT press Enter in this element? The reason, or "". An Enter is
   * judged against EVERY control it can activate, not only the one implicit submission picks:
   *   1. the control implicit submission / a declared ASP.NET default button activates
   *      (implicitSubmitRefusalInPage — the caller also runs its full click gate on it);
   *   2. CONSERVATIVE: a page script can map Enter to ANY control of the form (a keydown that
   *      calls requestSubmit(fileBtn) — checker's jsKeydown), so Enter is refused in a form that
   *      holds any visible submit- or pay-worded control: buttons, submit/image inputs, and
   *      __doPostBack links. Judged with isSubmitIntent IN THIS PAGE'S CONTEXT, so Accela's
   *      mid-flow "Continue Application" on a fillable, non-review page stays excused;
   *   3. TERMINAL PAGE: on a page that names itself the review step, Enter in any form submits
   *      that form whatever its action says (checker's reviewNoButton: action /apply/42).
   *
   * CLOSE3 — ENTER IS AN ALLOWLIST, and the scope is everything Enter can reach (two skeptic
   * passes each found three new shapes a deny rule did not know):
   *   0. The box must be POSITIVELY identified as a search / autocomplete / login control
   *      (enterIdentityInPage: role searchbox/combobox, type=search, aria-autocomplete,
   *      enterkeyhint/inputmode=search, an autocomplete widget's stamp (#139), a search landmark, a
   *      password form). Anything else —
   *      "Parcel Number", an unnamed text box — is refused by name.
   *   2'. The scope is THE PAGE, whether or not the box sits in a form (a document keydown can
   *      map Enter to any control: checker's enterNoForm, and enterFormScope — a search box in
   *      its own little form), minus the page's step navigator.
   *      SUBMITTERS count even when hidden (a display:none "Submit Application" is still what a
   *      script-set default clicks: scriptDefaultHidden); custom-element buttons (a tag with "-"
   *      and type=submit or role=button, read by their light-DOM text: shadowSubmit) and the
   *      buttons inside open shadow roots count too.
   */
  const enterIdentityInPage = (el: Element): string => {
    const attr = (a: string): string => String(el.getAttribute(a) || "").trim().toLowerCase();
    const role = attr("role");
    if (role === "searchbox" || role === "combobox") return `role=${role}`;
    const type = String((el as HTMLInputElement).type || "").toLowerCase();
    if (el.tagName === "INPUT" && type === "search") return "type=search";
    const ac = attr("aria-autocomplete");
    if (ac && ac !== "none") return "aria-autocomplete";
    if (attr("enterkeyhint") === "search" || attr("inputmode") === "search") return "a search keyboard hint";
    // AN AUTOCOMPLETE WIDGET'S OWN STAMP ON THE BOX (#139): jQuery UI stamps class
    // "ui-autocomplete-input" on the input it drives and adds no ARIA (a CityView location search).
    // Known stamps only (isAutocompleteWidgetClass) — the ONE predicate the learner's type-ahead
    // classifier reads too. Identity only — every refusal below still applies.
    if (el.tagName === "INPUT" && /^(text|search)$/.test(type || "text") && isAutocompleteWidgetClass(el.getAttribute("class"))) return "an autocomplete widget's stamp";
    if (el.closest && el.closest("[role=search], search")) return "a search landmark";
    const form = ((el as HTMLInputElement).form || (el.closest ? el.closest("form") : null)) as HTMLFormElement | null;
    if (form && el.tagName === "INPUT" && /^(text|email|password|tel)$/.test(type || "text") && form.querySelector("input[type=password]")) return "a login form";
    return "";
  };

  const enterRefusalInPage = (el: Element | null | undefined): string => {
    if (!el) return "the box could not be read";
    const clean = (s: unknown): string => String(s ?? "").replace(/\s+/g, " ").trim();
    const own = implicitSubmitRefusalInPage(el);
    if (own) return own;
    if (!enterIdentityInPage(el)) {
      const name = clean(controlLabelInPage(el)).slice(0, 40) || "(unlabelled box)";
      return `Enter is pressed only in a positively identified search, autocomplete or login box (role searchbox/combobox, type=search, aria-autocomplete, an autocomplete widget's stamp, a search landmark, a password form) — "${name}" is none of these`;
    }
    const form = ((el as HTMLInputElement).form || (el.closest ? el.closest("form") : null)) as HTMLFormElement | null;
    const reviewPage = reviewPageInPage();
    if (form && reviewPage === true) return "this page names itself the review step — Enter in its form would submit it";
    const readOnlyPage = readOnlyPageInPage();
    const ctx: ControlContext = { reviewPage: reviewPage === false ? false : undefined, readOnlyPage };
    // THE SCOPE IS ALWAYS THE PAGE (close3 skeptic MF1, enterFormScope). A document keydown maps
    // Enter to ANY control whatever form the box sits in: a type=search header box inside its
    // OWN <form role=search onsubmit="return false"> pressed "Submit Application" outside that
    // form (1 filing POST, ok=true). The form is a subset of the page, so the page is judged
    // every time; the reason still names the form when the control is inside it.
    const scope: ParentNode = document;
    const whereOf = (c: Element): string => (form && (c === form || form.contains(c) || (c as HTMLInputElement).form === form) ? "form" : "page");
    const visible = (c: Element): boolean => {
      const r = c.getBoundingClientRect();
      const cs = getComputedStyle(c);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    // The page's step navigator is not something Enter reaches ("Review & Submit" in a step bar)
    // — with or without a form around the box.
    const inNavigator = (c: Element): boolean => !!c.closest && !!c.closest("nav, [role=navigation], [role=tablist]");
    const labelOf = (c: Element): string => clean(controlLabelInPage(c) || (c as HTMLElement).innerText || (c as HTMLInputElement).value || c.textContent || "");
    const judge = (label: string, what: string, c: Element): string => {
      if (!label) return "";
      const where = whereOf(c);
      if (isPayFee(label)) return `the ${where} also holds${what} "${label.slice(0, 50)}", which pays a fee — a page script can map Enter to it`;
      if (isSubmitIntent(label, ctx)) return `the ${where} also holds${what} "${label.slice(0, 50)}", which is submit-worded — a page script can map Enter to it`;
      if (isSignatureRequestControl(label)) return `the ${where} also holds${what} "${label.slice(0, 50)}", which sends a signature request — a page script can map Enter to it`;
      return "";
    };
    // Native and role controls. A SUBMITTER counts hidden; any other control counts when visible.
    const candidates = new Set<Element>();
    if (form) for (const c of Array.from(form.elements)) candidates.add(c);
    for (const c of Array.from(scope.querySelectorAll("button, input[type=submit], input[type=image], input[type=button], [role=button], a[href*='doPostBack' i], a[onclick*='doPostBack' i], a[href*='DoPostBack']"))) candidates.add(c);
    for (const c of Array.from(candidates)) {
      if (c === el) continue;
      const tag = c.tagName;
      const type = String(c.getAttribute("type") || "").toLowerCase();
      const submitter = (tag === "BUTTON" && (type === "" || type === "submit")) || (tag === "INPUT" && /^(submit|image)$/.test(type));
      const isControl = submitter || tag === "BUTTON" || (tag === "INPUT" && type === "button") || c.getAttribute("role") === "button" || tag === "A";
      if (!isControl || (!submitter && !visible(c)) || inNavigator(c)) continue;
      const why = judge(labelOf(c), submitter && !visible(c) ? " the hidden submitter" : "", c);
      if (why) return why;
    }
    // Custom-element buttons and open shadow roots.
    const all = Array.from(scope.querySelectorAll("*"));
    for (const c of all) {
      if (!c.tagName.includes("-") || inNavigator(c)) continue;
      const type = String(c.getAttribute("type") || "").toLowerCase();
      const role = String(c.getAttribute("role") || "").toLowerCase();
      if (type !== "submit" && role !== "button") continue;
      const why = judge(labelOf(c), " the custom-element button", c);
      if (why) return why;
    }
    const walkShadow = (root: ShadowRoot, host: Element, depth: number): string => {
      for (const s of Array.from(root.querySelectorAll("button, input[type=submit], input[type=image], input[type=button], [role=button]"))) {
        const why = judge(labelOf(s) || clean(host.textContent), ", inside a shadow root,", host);
        if (why) return why;
      }
      if (depth < 4) {
        for (const e of Array.from(root.querySelectorAll("*"))) {
          const sr = (e as Element).shadowRoot;
          if (sr) { const why = walkShadow(sr, e, depth + 1); if (why) return why; }
        }
      }
      return "";
    };
    for (const h of all) {
      const sr = h.shadowRoot;
      if (!sr || inNavigator(h)) continue;
      const why = walkShadow(sr, h, 0);
      if (why) return why;
    }
    return "";
  };

  // THE PLAIN WAY FORWARD ON AN INFORMATION INTERSTITIAL (#341; moved here from autoLearnAdapter.ts
  // unchanged for #344, so the information-page pass and the learner read ONE answer). The WHOLE
  // label is a bare forward word — Next / Continue / Proceed / Begin / Start / Get Started —
  // optionally arrowed or "Save and …" (review 1: a label that merely STARTS with one, "Next
  // Record", "Continue Draft", is not it). Never a backward or exit control (Previous / Back /
  // Cancel / Exit / Save and Exit / Continue Later), never anything the shared final-submit reading
  // or the pay list claims. A word after the forward word names WHAT the click continues ("Next
  // Record", "Continue Draft", "Continue Renewal", "Proceed with Deletion"), and that is somebody's
  // record or an action on it, never the page's way forward.
  const INTERSTITIAL_FORWARD = /^\s*(save\s+and\s+)?(next|continue|proceed|begin|start|get\s+started)\s*[»›>→]*\s*$/i;
  const BACKWARD_OR_EXIT = /\b(previous|prev|back|cancel|exit|close|later|quit)\b/i;
  const isInterstitialForwardLabel = (label: string | undefined | null): boolean => {
    const t = String(label ?? "").replace(/\s+/g, " ").trim();
    if (!t || t.length > 40) return false;
    if (BACKWARD_OR_EXIT.test(t)) return false;
    if (isPayFee(t) || isFinalSubmitControl(t)) return false;
    return INTERSTITIAL_FORWARD.test(t);
  };

  /**
   * Runs IN THE PAGE: THE INFORMATION PAGE'S IDENTITY (#344, option B) — the one reading a
   * human-verified pass is matched on. Read ONLY by the network backstop (openInfoPagePass), fresh,
   * on the exact control it is about to admit; hashed in Node (shared/src/infoPagePass.ts). Any
   * change to what it returns must bump INFO_PAGE_IDENTITY_VERSION (it voids every pass: re-verify).
   *
   * WHAT IT READS: the address (origin, path, query), the title, every heading, every form (method,
   * enctype, action, target and each element's tag / type / name, hidden values), every fillable
   * control VISIBLE OR NOT, every clickable (links by origin + path + query KEYS), every frame, the
   * body's textContent — NOT innerText, so the CSS state a run changes (dismissed modals, scrim
   * bypass, data-al-invisible) does not move it — and what the control sends, built per the HTML
   * entry-list rules. NEVER an element's id or class (a form's id/name aside), any data-al-* mark,
   * a style, or the value of anything but a hidden input.
   *
   * CLOBBERING-SAFE: form and button facts come from the DOM prototypes' own getters and
   * Element.prototype.getAttribute, never from properties a named element can shadow. Walks the LIVE
   * DOM (no clone: cloning runs custom-element constructors). Threat model: a benign portal.
   *
   * THE ONE MASK: at most one button[type=button] with aria-expanded / aria-haspopup, outside every
   * form, inside a header / banner / nav landmark, of 60 chars or fewer (a signed-in account toggle),
   * reads as "‹toggle›" — it cannot send the request. Two that qualify refuse the read.
   *
   * Refuses ({ ok: false, why }) — never a partial identity — when the control is not one named
   * effective submit button with a form owner, an open shadow root or a form-associated custom
   * element exists, the form carries a file input or an image submitter is the control, an attribute
   * read is not a string, or the body is over 200 000 chars.
   */
  const INFO_PAGE_IDENTITY_VERSION = 1;
  const infoPageIdentityInPage = (control: Element | null | undefined): { ok: true; material: InfoPageIdentityMaterial } | { ok: false; why: string } => {
    const g = globalThis as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const d = g.document as Document | undefined;
    if (!d || !control) return { ok: false, why: "no document or no control" };
    const fail = (why: string): { ok: false; why: string } => ({ ok: false, why });
    try {
      const EP = g.Element.prototype;
      const NP = g.Node.prototype;
      const DP = g.Document.prototype;
      const getterOf = (proto: unknown, prop: string): ((this: unknown) => unknown) | null => {
        let p: unknown = proto;
        while (p) {
          const desc = Object.getOwnPropertyDescriptor(p, prop);
          if (desc && typeof desc.get === "function") return desc.get as (this: unknown) => unknown;
          p = Object.getPrototypeOf(p);
        }
        return null;
      };
      let badAttr = false;
      const attr = (el: Element, name: string): string | null => {
        const v = EP.getAttribute.call(el, name);
        if (v !== null && typeof v !== "string") { badAttr = true; return null; }
        return v;
      };
      const localNameGet = getterOf(EP, "localName");
      const tagOf = (el: Element): string => String(localNameGet ? localNameGet.call(el) : "").toLowerCase();
      const qsa = (root: unknown, sel: string): Element[] => Array.from((root === d ? DP : EP).querySelectorAll.call(root, sel) as ArrayLike<Element>);
      const closest = (el: Element, sel: string): Element | null => EP.closest.call(el, sel) as Element | null;
      const matches = (el: Element, sel: string): boolean => { try { return !!EP.matches.call(el, sel); } catch { return false; } };
      const contains = (a: Node, b: Node): boolean => !!NP.contains.call(a, b);
      const textContentGet = getterOf(NP, "textContent");
      const textOf = (n: Node): string => String((textContentGet ? textContentGet.call(n) : "") ?? "");
      const collapse = (s: unknown): string => String(s ?? "").replace(/\s+/g, " ").trim();
      const shadowGet = getterOf(EP, "shadowRoot");
      const formGetters: Record<string, ((this: unknown) => unknown) | null> = {
        button: getterOf(g.HTMLButtonElement.prototype, "form"),
        input: getterOf(g.HTMLInputElement.prototype, "form"),
        select: getterOf(g.HTMLSelectElement.prototype, "form"),
        textarea: getterOf(g.HTMLTextAreaElement.prototype, "form"),
      };
      const formOf = (el: Element): HTMLFormElement | null => {
        const get = formGetters[tagOf(el)];
        return get ? (get.call(el) as HTMLFormElement | null) : null;
      };
      const elementsGet = getterOf(g.HTMLFormElement.prototype, "elements");
      const elementsOf = (f: HTMLFormElement): Element[] => Array.from((elementsGet ? elementsGet.call(f) : []) as ArrayLike<Element>);
      const inputValueGet = getterOf(g.HTMLInputElement.prototype, "value");
      const inputCheckedGet = getterOf(g.HTMLInputElement.prototype, "checked");
      const textareaValueGet = getterOf(g.HTMLTextAreaElement.prototype, "value");
      const optionsGet = getterOf(g.HTMLSelectElement.prototype, "options");
      const optionSelectedGet = getterOf(g.HTMLOptionElement.prototype, "selected");
      const optionValueGet = getterOf(g.HTMLOptionElement.prototype, "value");
      const titleGet = getterOf(DP, "title");
      const bodyGet = getterOf(DP, "body");
      const urlGet = getterOf(DP, "URL");
      const baseURIGet = getterOf(NP, "baseURI");
      const body = (bodyGet ? bodyGet.call(d) : null) as HTMLElement | null;
      if (!body) return fail("the page has no body");
      const docUrl = String(urlGet ? urlGet.call(d) : "");
      const baseUri = String(baseURIGet ? baseURIGet.call(d) : docUrl);
      const resolve = (u: string): URL | null => { try { return new URL(u, baseUri); } catch { return null; } };
      const placeKey = (u: URL | null): string => {
        if (!u) return "";
        const keys = Array.from(new Set(Array.from(u.searchParams.keys()))).sort();
        return `${u.protocol === "http:" || u.protocol === "https:" ? u.origin : u.protocol}${u.pathname}${keys.length ? `?${keys.join("&")}` : ""}`;
      };
      const loc = resolve(docUrl);
      if (!loc) return fail("the page's address could not be read");
      const all = qsa(d, "*");
      // Refusals first: nothing partial is ever returned.
      if (all.some((el) => !!(shadowGet && shadowGet.call(el)))) return fail("the page has an open shadow root the identity cannot read");
      const ce = g.customElements;
      if (all.some((el) => { const n = tagOf(el); return n.includes("-") && !!ce && !!(ce.get(n) && (ce.get(n) as { formAssociated?: boolean }).formAssociated); })) {
        return fail("the page carries a form-associated custom element");
      }
      const allText = textOf(body);
      if (allText.length > 200_000) return fail("the page's text is over 200 000 characters");
      // The control: one named, effective SUBMIT button with a form owner.
      const ctag = tagOf(control);
      const ctypeAttr = String(attr(control, "type") ?? "").trim().toLowerCase();
      const ctype = ctag === "button" ? (ctypeAttr === "button" || ctypeAttr === "reset" ? ctypeAttr : "submit") : ctag === "input" ? (ctypeAttr || "text") : "";
      if (ctag === "input" && ctype === "image") return fail("the control is an image submitter");
      if (!((ctag === "button" && ctype === "submit") || (ctag === "input" && ctype === "submit"))) return fail("the control is not a submit button");
      const cname = attr(control, "name") ?? "";
      if (!cname) return fail("the control has no name");
      const form = formOf(control);
      if (!form) return fail("the control has no form");
      const forms = qsa(d, "form") as HTMLFormElement[];
      const formIndexOf = (el: Element): number => { const f = formOf(el); return f ? forms.indexOf(f) : -1; };
      const formElements = elementsOf(form);
      if (formElements.some((el) => tagOf(el) === "input" && String(attr(el, "type") ?? "").toLowerCase() === "file")) return fail("the control's form carries a file input");
      // Effective method / enctype / action / target, per HTML (formX on the submitter wins).
      const normMethod = (v: string | null): string => { const m = String(v ?? "").trim().toLowerCase(); return m === "post" || m === "dialog" || m === "get" ? m : "get"; };
      const normEnctype = (v: string | null): string => {
        const e = String(v ?? "").trim().toLowerCase();
        return e === "multipart/form-data" || e === "text/plain" ? e : "application/x-www-form-urlencoded";
      };
      const fm = attr(control, "formmethod");
      const method = normMethod(fm !== null ? fm : attr(form, "method"));
      const fe = attr(control, "formenctype");
      const enctype = normEnctype(fe !== null ? fe : attr(form, "enctype"));
      const fa = attr(control, "formaction");
      const actionAttr = fa !== null ? fa : attr(form, "action");
      const actionUrl = resolve(actionAttr && actionAttr.trim() ? actionAttr.trim() : docUrl);
      if (!actionUrl) return fail("the form's action could not be resolved");
      actionUrl.hash = "";
      const ft = attr(control, "formtarget");
      const target = String((ft !== null ? ft : attr(form, "target")) ?? "").trim();
      const baseEl = qsa(d, "base[target]")[0];
      const baseTarget = baseEl ? String(attr(baseEl, "target") ?? "").trim() : "";
      // The entry list this control's submission sends (tree order; the submitter at its place).
      const entries: Array<[string, string]> = [];
      const hiddenNames: string[] = [];
      for (const el of formElements) {
        const t = tagOf(el);
        const name = attr(el, "name") ?? "";
        const ty = String(attr(el, "type") ?? "").trim().toLowerCase();
        if (t === "input" && ty === "hidden" && name) hiddenNames.push(name);
        if (!name || matches(el, ":disabled")) continue;
        if (t === "button") { if (el === control) entries.push([name, attr(el, "value") ?? ""]); continue; }
        if (t === "input") {
          if (/^(submit|image|button|reset)$/.test(ty)) { if (el === control) entries.push([name, attr(el, "value") ?? ""]); continue; }
          if (ty === "checkbox" || ty === "radio") {
            if (inputCheckedGet && inputCheckedGet.call(el)) entries.push([name, attr(el, "value") ?? "on"]);
            continue;
          }
          entries.push([name, String(inputValueGet ? inputValueGet.call(el) : "")]);
          continue;
        }
        if (t === "select") {
          const opts = Array.from((optionsGet ? optionsGet.call(el) : []) as ArrayLike<Element>);
          for (const o of opts) {
            if (optionSelectedGet && optionSelectedGet.call(o) && !matches(o, ":disabled")) entries.push([name, String(optionValueGet ? optionValueGet.call(o) : "")]);
          }
          continue;
        }
        if (t === "textarea") { entries.push([name, String(textareaValueGet ? textareaValueGet.call(el) : "")]); continue; }
      }
      // Structure.
      const headings: Array<[string, string]> = qsa(d, "h1, h2, h3, h4, h5, h6, [role=heading]").map((h) => {
        const t = tagOf(h);
        const lvl = /^h[1-6]$/.test(t) ? t.slice(1) : String(attr(h, "aria-level") ?? "");
        return [lvl, collapse(textOf(h))];
      });
      const formsOut = forms.map((f) => {
        const fact = resolve(String(attr(f, "action") ?? "").trim() || docUrl);
        if (fact) fact.hash = "";
        return {
          id: attr(f, "id") ?? "",
          name: attr(f, "name") ?? "",
          method: normMethod(attr(f, "method")),
          enctype: normEnctype(attr(f, "enctype")),
          action: fact ? fact.toString() : "",
          target: String(attr(f, "target") ?? ""),
          elements: elementsOf(f).map((el): [string, string, string, string | null] => {
            const t = tagOf(el);
            const ty = String(attr(el, "type") ?? "").trim().toLowerCase();
            const hidden = t === "input" && ty === "hidden";
            return [t, ty, attr(el, "name") ?? "", hidden ? String(inputValueGet ? inputValueGet.call(el) : "") : null];
          }),
        };
      });
      const fillable: Array<[string, string, string, number]> = qsa(d, "input, select, textarea, [contenteditable]").filter((el) => {
        const t = tagOf(el);
        if (t === "input") return !/^(hidden|submit|button|image|reset)$/.test(String(attr(el, "type") ?? "").trim().toLowerCase());
        if (t === "select" || t === "textarea") return true;
        return String(attr(el, "contenteditable") ?? "").trim().toLowerCase() !== "false";
      }).map((el) => [tagOf(el), String(attr(el, "type") ?? "").trim().toLowerCase(), attr(el, "name") ?? "", formIndexOf(el)]);
      const clickables: Array<[string, string, string, number, string]> = qsa(d, "button, input[type=submit], input[type=button], input[type=image], input[type=reset], a[href], [role=button], [role=link]").map((el) => {
        const t = tagOf(el);
        const href = t === "a" ? attr(el, "href") : null;
        return [t, String(attr(el, "type") ?? "").trim().toLowerCase(), attr(el, "name") ?? "", formIndexOf(el), href !== null ? placeKey(resolve(href)) : ""];
      });
      const frames: Array<[string, string, number, number, boolean]> = qsa(d, "iframe, frame, object, embed").map((el) => {
        const t = tagOf(el);
        const src = t === "object" ? attr(el, "data") : attr(el, "src");
        const u = src && src.trim() ? resolve(src.trim()) : null;
        const r = EP.getBoundingClientRect.call(el) as DOMRect;
        const sameOrigin = !u || u.protocol === "about:" || attr(el, "srcdoc") !== null || u.origin === loc.origin;
        return [t, u ? `${u.protocol === "http:" || u.protocol === "https:" ? u.origin : u.protocol}${u.pathname}` : "", Math.round(r.width), Math.round(r.height), sameOrigin];
      });
      const CHROME = "header, footer, nav, [role=banner], [role=contentinfo], [role=navigation]";
      const summaries = qsa(d, "dl, dd, th");
      const summaryOutsideChrome = summaries.filter((el) => !closest(el, CHROME)).length;
      const summaryInForm = summaries.filter((el) => contains(form, el)).length;
      const customFormElements = 0;
      // The one tenant mask.
      const maskable = qsa(d, "button").filter((el) => String(attr(el, "type") ?? "").trim().toLowerCase() === "button"
        && (attr(el, "aria-expanded") !== null || attr(el, "aria-haspopup") !== null)
        && !formOf(el) && !closest(el, "form")
        && !!closest(el, "header, nav, [role=banner], [role=navigation]")
        && collapse(textOf(el)).length <= 60);
      if (maskable.length > 1) return fail("more than one control qualifies for the tenant mask");
      const masked = maskable[0] ?? null;
      // Every control's label — the masked toggle's as the same one token as in the text.
      const controlLabels = qsa(d, "button, input[type=submit], input[type=button], input[type=image], [role=button]")
        .map((el) => (masked && el === masked ? "‹toggle›" : collapse(controlLabelInPage(el))));
      // The text: the LIVE body walked (script / style / noscript / template skipped), the masked
      // toggle's whole text replaced by one token.
      const parts: string[] = [];
      const SKIP = new Set(["script", "style", "noscript", "template"]);
      const NF = g.NodeFilter;
      const walker = DP.createTreeWalker.call(d, body, NF.SHOW_ELEMENT | NF.SHOW_TEXT, {
        acceptNode: (n: Node): number => {
          if (n.nodeType === 3) { parts.push(String((n as Text).data ?? "")); return NF.FILTER_SKIP; }
          const el = n as Element;
          if (SKIP.has(tagOf(el))) return NF.FILTER_REJECT;
          if (masked && el === masked) { parts.push(" ‹toggle› "); return NF.FILTER_REJECT; }
          return NF.FILTER_SKIP;
        },
      });
      while (walker.nextNode()) { /* every node is collected in acceptNode */ }
      if (badAttr) return fail("an attribute read did not return a string");
      const submitters = elementsOf(form).filter((el) => {
        const t = tagOf(el);
        const ty = String(attr(el, "type") ?? "").trim().toLowerCase();
        return (t === "button" && ty !== "button" && ty !== "reset") || (t === "input" && (ty === "submit" || ty === "image"));
      });
      const query: Array<[string, string]> = Array.from(loc.searchParams.entries()).map(([k, v]) => [k, v] as [string, string])
        .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
      const material: InfoPageIdentityMaterial = {
        version: INFO_PAGE_IDENTITY_VERSION,
        page: { origin: loc.origin, path: loc.pathname, query },
        title: collapse(titleGet ? titleGet.call(d) : ""),
        structure: { headings, forms: formsOut, fillable, clickables, frames },
        facts: {
          fileInputsInForm: 0,
          customFormElements,
          summaryOutsideChrome,
          summaryInForm,
          controlLabels,
          hiddenNames,
          masked: masked ? 1 : 0,
          baseTarget,
        },
        text: collapse(parts.join("")),
        control: {
          tag: ctag, type: ctype, name: cname, value: attr(control, "value") ?? "", label: collapse(controlLabelInPage(control)),
          formIndex: forms.indexOf(form), submitterIndex: submitters.indexOf(control), method, action: actionUrl.toString(), enctype, target,
        },
        request: { method: method.toUpperCase(), url: actionUrl.toString(), media: enctype, body: entries },
      };
      return { ok: true, material };
    } catch (e) {
      return fail(`the page could not be read (${String((e as { message?: string })?.message ?? e).slice(0, 80)})`);
    }
  };

  // #344 — ONE CONTAINER RULE for "is this control the page's CHROME?" (round 4: one question, one
  // predicate). The after-click reading (infoPageAfterClickInPage) never counts such a field as form
  // evidence, and the proof of progress (infoPageProofControlInPage) never takes a fill there as the
  // proof (round 3's verifier: the proof accepted the street typed into n14's HEADER lookup box, which
  // the form-evidence rule already excluded).
  const INFO_CHROME = "header, nav, footer, aside, dialog, search, [role=banner], [role=search], [role=navigation], [role=contentinfo], [role=complementary], [role=dialog]";
  // ROUND 3: CHROME BY NAME, NOT ONLY BY ELEMENT. An ASP.NET WebForms page wraps the whole page in
  // one POST form, and its header is a <div id="header"> with a permit LOOKUP (round 2's n14: two
  // empty boxes there counted as the application form). A field inside any element — itself, its
  // form, or any ancestor — whose id, class or role NAMES a header, masthead, banner, nav, footer,
  // menu, toolbar, top / side bar, search or lookup is never form evidence. Words, split at
  // separators and camelCase ("pageHeader", "site-search", "ctl00_header"); a false exclusion is a
  // false stop, the safe direction.
  const INFO_CHROME_NAME = /(^|[^a-z0-9])(header|masthead|banner|nav|navbar|navigation|footer|menu|menubar|toolbar|topbar|sidebar|search\w*|lookup\w*)(?![a-z0-9])/;
  const INFO_WIDGET = /\b(search\w*|query|keywords?|feedback|survey|comments?|rating|rate\s+(us|this|your)|subscribe|newsletter|log\s*in|login|sign\s*in|signin|username|password)\b/i;
  const infoAttrWords = (el: Element): string => ["name", "id", "placeholder", "aria-label", "title", "class", "action"]
    .map((a) => String(el.getAttribute(a) || "")).join(" ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ");
  const infoLabelWords = (el: Element): string => {
    const labels = (el as HTMLInputElement).labels;
    return labels ? Array.from(labels).map((l) => String(l.textContent || "")).join(" ") : "";
  };
  // pdx-address: the same names WITHOUT search / lookup — the page's FRAME (header, nav, footer, menu,
  // toolbar, top / side bar). A field named that way is chrome whatever else it is; only a required
  // lookup of the main form is ever let past the search / lookup words (infoPageFormLookupInPage).
  const INFO_FRAME_NAME = /(^|[^a-z0-9])(header|masthead|banner|nav|navbar|navigation|footer|menu|menubar|toolbar|topbar|sidebar)(?![a-z0-9])/;
  const infoChromeNamed = (el: Element, names: RegExp = INFO_CHROME_NAME): boolean => {
    const d = el.ownerDocument;
    for (let n: Element | null = el; n && n !== d.body && n !== d.documentElement; n = n.parentElement) {
      const words = ["id", "class", "role"].map((a) => String(n!.getAttribute(a) || "")).join(" ")
        .replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-$:.]+/g, " ").toLowerCase();
      if (names.test(words)) return true;
    }
    return false;
  };
  /**
   * Runs IN THE PAGE: IS THIS FIELD THE PAGE'S CHROME — never form evidence, never the proof? True
   * when it, or its form, sits inside a header / nav / footer / aside / dialog / banner / search /
   * navigation / contentinfo / complementary landmark; when it, its form or any ancestor is NAMED a
   * header, masthead, banner, nav, footer, menu, toolbar, top / side bar, search or lookup (round 3);
   * when its form is a search / feedback / sign-in widget or carries a password field; or when the
   * field itself is a search, feedback, comment, rating, newsletter or sign-in box (by name, id,
   * placeholder, label, aria-label or title).
   */
  const infoPageFieldChromeInPage = (el: Element): boolean => {
    if (el.closest(INFO_CHROME)) return true;
    if (infoChromeNamed(el)) return true;
    const f = (el as HTMLInputElement).form;
    if (f && (f.closest(INFO_CHROME) || INFO_WIDGET.test(infoAttrWords(f)) || f.querySelector("input[type=password]"))) return true;
    if (/^q$/i.test(String(el.getAttribute("name") || "")) || INFO_WIDGET.test(`${infoAttrWords(el)} ${infoLabelWords(el)}`)) return true;
    return false;
  };
  // The text-entry controls a widget's own box is told from (a box's widget holds no other one).
  const INFO_ENTRY = 'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]):not([type=checkbox]):not([type=radio]):not([type=file]), select, textarea';
  /**
   * Runs IN THE PAGE (pdx-address): THE NATIVE <select> A SELECT-REPLACEMENT WIDGET RENDERS for this
   * box — selectize / chosen / select2-style: the page keeps a HIDDEN <select> (the value the form
   * posts) and draws a container beside it holding the editable box you type into; a pick writes the
   * select and empties the box. Read by STRUCTURE only, never a library's class name: walking the box's
   * ancestors (at most four, never past a <form>) while each holds no other text-entry control, the
   * first one whose previous or next sibling is a <select> that is not rendered (display:none,
   * visibility:hidden, or clipped to 1px) AND belongs to the box's widget: an id the box's / container's
   * id extends, or (round 2) marked as the widget's (tabindex=-1, aria-hidden) AND sharing one widget
   * element with the box's wrapper (no other text-entry control in it, no <label> in the wrapper, an
   * unnamed box) — never merely an adjacent sibling. null when there is none. The type-ahead fill (portal-bot
   * typeaheadFill) and the proof of progress below ask this one reading.
   */
  const pairedSelectInPage = (el: Element | null | undefined): HTMLSelectElement | null => {
    if (!el || el.tagName !== "INPUT") return null;
    const d = el.ownerDocument;
    let p: Element | null = el.parentElement;
    for (let depth = 0; depth < 4 && p && p !== d.body && p !== d.documentElement && p.tagName !== "FORM"; depth++) {
      const entries = p.querySelectorAll(INFO_ENTRY);
      let other = false;
      for (let i = 0; i < entries.length; i++) if (entries[i] !== el) { other = true; break; }
      if (other) return null;
      const sibs = [p.previousElementSibling, p.nextElementSibling];
      for (let k = 0; k < sibs.length; k++) {
        const s = sibs[k];
        if (!s || s.tagName !== "SELECT") continue;
        const cs = getComputedStyle(s);
        const r = s.getBoundingClientRect();
        if (!(cs.display === "none" || cs.visibility === "hidden" || (r.width <= 1 && r.height <= 1))) continue;
        // ...AND MARKED AS RENDERED BY THE WIDGET, not merely hidden nearby: taken out of the tab order
        // (tabindex=-1) or out of the accessibility tree (aria-hidden), or its id is the stem of the
        // box's or of the widget container's id ("X" → "X-…" / "X_…"). A plain hidden <select> beside
        // an ordinary text box is none of these, and the box stays a plain box.
        const sid = String(s.getAttribute("id") || "");
        const stem = (x: string): boolean => !!sid && x.length > sid.length && x.indexOf(sid) === 0 && /[-_]/.test(x.charAt(sid.length));
        let idTied = !!sid && stem(String(el.getAttribute("id") || ""));
        for (let q: Element | null = el.parentElement; !idTied && q && q !== p.parentElement; q = q.parentElement) idTied = stem(String(q.getAttribute("id") || ""));
        const marked = String(s.getAttribute("tabindex") || "").trim() === "-1" || String(s.getAttribute("aria-hidden") || "").trim().toLowerCase() === "true";
        // Round 2 (the reviewer's note): MARKED IS NOT ENOUGH ON ITS OWN — a select2-hidden state
        // <select> next to an ordinary street box's column is marked the same way. Without an id tie,
        // the box's wrapper and the select must be parts of ONE widget element: their common parent
        // holds no other text-entry control, the wrapper carries no <label> of its own (a field group,
        // not a widget's rendering), and the box has no name (a widget's typing box is never posted;
        // the select is).
        let sameWidget = false;
        const w = p.parentElement;
        if (marked && w && !el.hasAttribute("name") && !p.querySelector("label")) {
          const parts = w.querySelectorAll(INFO_ENTRY);
          sameWidget = true;
          for (let i = 0; i < parts.length; i++) if (parts[i] !== el && parts[i] !== s) { sameWidget = false; break; }
        }
        if (idTied || sameWidget) return s as HTMLSelectElement;
      }
      p = p.parentElement;
    }
    return null;
  };
  /** Runs IN THE PAGE (pdx-address): a LOOKUP — an editable text box that completes from a list: an
   *  ARIA type-ahead (role=combobox with aria-autocomplete list|both), an autocomplete widget's stamp
   *  (isAutocompleteWidgetClass), or the box of a select-replacement widget (pairedSelectInPage). The
   *  type attribute is read as the browser reads it (an unknown type such as "select-one" is text). */
  const isLookupControlInPage = (el: Element | null | undefined): boolean => {
    if (!el || el.tagName !== "INPUT") return false;
    const ty = String((el as HTMLInputElement).type || "text").toLowerCase();
    if (ty !== "text" && ty !== "search") return false;
    const role = String(el.getAttribute("role") || "").trim().toLowerCase();
    const completes = String(el.getAttribute("aria-autocomplete") || "").trim().toLowerCase();
    if (role === "combobox" && (completes === "list" || completes === "both")) return true;
    if (isAutocompleteWidgetClass(el.getAttribute("class"))) return true;
    return !!pairedSelectInPage(el);
  };
  // A box whose OWN attributes say it searches the site, never a form's field.
  const INFO_SITE_SEARCH = /\b(site\s*search|search\s*(?:the|this)?\s*site|global\s*search|quick\s*search|keywords?)\b/i;
  // INFO_WIDGET's other words: a query, feedback, survey, comment, rating, newsletter or sign-in box.
  // A lookup whose own attributes carry one is never lifted (only the search / lookup NAMES are).
  const INFO_WIDGET_NOT_SEARCH = /\b(query|feedback|survey|comments?|rating|rate\s+(us|this|your)|subscribe|newsletter|log\s*in|login|sign\s*in|signin|username|password)\b/i;
  /** Runs IN THE PAGE (pdx-address): a lookup's LABEL — its own <label>s, else aria-labelledby (on the
   *  box or the select it renders), else the one <label> of its field group: the nearest ancestor (at
   *  most five levels, never past a <form>) that holds a <label> pointing nowhere else and no other
   *  text-entry control but the box and its select. Never the placeholder. "" when none. */
  const lookupLabelInPage = (el: Element, sel: Element | null): string => {
    const text = (n: Element | null | undefined): string => (n ? String(n.textContent || "").replace(/\s+/g, " ").trim() : "");
    const own = `${infoLabelWords(el)} ${sel ? infoLabelWords(sel) : ""}`.replace(/\s+/g, " ").trim();
    if (own) return own;
    const d = el.ownerDocument;
    const cands = [el, sel];
    for (let k = 0; k < cands.length; k++) {
      const c = cands[k];
      if (!c) continue;
      const ids = String(c.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
      const t = ids.map((id) => text(d.getElementById(id))).join(" ").replace(/\s+/g, " ").trim();
      if (t) return t;
    }
    let p: Element | null = el.parentElement;
    for (let depth = 0; depth < 5 && p && p !== d.body && p !== d.documentElement && p.tagName !== "FORM"; depth++) {
      const entries = p.querySelectorAll(INFO_ENTRY);
      let other = false;
      for (let i = 0; i < entries.length; i++) if (entries[i] !== el && entries[i] !== sel) { other = true; break; }
      if (other) return "";
      const labels = p.querySelectorAll("label");
      for (let i = 0; i < labels.length; i++) {
        const forId = String(labels[i].getAttribute("for") || "");
        if (forId && forId !== el.id && (!sel || forId !== sel.id)) continue;
        const t = text(labels[i]);
        if (t) return t;
      }
      p = p.parentElement;
    }
    return "";
  };
  // pdx-address round 2 (the reviewer's blocker): A SEARCH OF RECORDS THAT ALREADY EXIST — "search",
  // "find", "browse", "look up / lookup existing", "existing permits / records / applications", "my
  // permits". Bare "lookup" is NOT in it on purpose: an application's own address field is drawn in a
  // wrapper named "…-lookup".
  const INFO_RECORD_SEARCH = /\b(search\w*|find\w*|browse\w*|look\s*up\s+existing|lookup\s+existing|existing\s+(?:permits?|records?|applications?|requests?|cases?|projects?)|my\s+(?:permits?|records?|applications?|requests?|cases?|projects?))\b/i;
  /**
   * Runs IN THE PAGE (pdx-address round 2): DOES THE LOOKUP'S NEAREST LABELLED CONTAINER NAME A SEARCH OF
   * EXISTING RECORDS? (An ASP.NET page wraps everything in one POST form: a "Find existing permits"
   * panel inside it holds the same select-backed address lookup, and a pick there is a search, never
   * the application's data.) Read from the box and from the select it renders, up to and including
   * their form (or the body when there is none), never the placeholder:
   *   - the id and class of every ancestor (words split at separators and camelCase);
   *   - every ancestor's aria-label and the text its aria-labelledby names (a labelled region);
   *   - every enclosing <fieldset>'s own <legend>;
   *   - the NEAREST heading (h1-h6, role=heading) before the control inside that form / body;
   *   - the box's and the select's own name, id, aria-label and title.
   * Returns what named it ("" when nothing did). A false hit is a false stop, the safe direction.
   */
  const lookupRecordSearchInPage = (el: Element, sel: Element | null): string => {
    const d = el.ownerDocument;
    const words = (s: string): string => String(s || "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-$:.]+/g, " ").replace(/\s+/g, " ").trim();
    const textOf = (n: Element | null | undefined): string => (n ? String(n.textContent || "").replace(/\s+/g, " ").trim() : "");
    const starts: Element[] = sel ? [el, sel] : [el];
    for (let k = 0; k < starts.length; k++) {
      const c = starts[k];
      const own = words(["name", "id", "aria-label", "title"].map((a) => String(c.getAttribute(a) || "")).join(" "));
      if (INFO_RECORD_SEARCH.test(own)) return `its own name "${own.slice(0, 60)}"`;
      const stop: Element = c.closest("form") || d.body;
      for (let n: Element | null = c.parentElement; n && n !== d.documentElement; n = n.parentElement) {
        const named = words(`${n.getAttribute("id") || ""} ${n.getAttribute("class") || ""}`);
        if (INFO_RECORD_SEARCH.test(named)) return `a container named "${named.slice(0, 60)}"`;
        const ids = String(n.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
        const region = `${n.getAttribute("aria-label") || ""} ${ids.map((id) => textOf(d.getElementById(id))).join(" ")}`.replace(/\s+/g, " ").trim();
        if (region && INFO_RECORD_SEARCH.test(region)) return `a region labelled "${region.slice(0, 60)}"`;
        if (n.tagName === "FIELDSET") {
          let legend: Element | null = null;
          for (let i = 0; i < n.children.length; i++) if (n.children[i].tagName === "LEGEND") { legend = n.children[i]; break; }
          const lt = textOf(legend);
          if (lt && INFO_RECORD_SEARCH.test(lt)) return `a fieldset titled "${lt.slice(0, 60)}"`;
        }
        if (n === stop) break;
      }
      // The nearest heading before the control, inside its form (or the body).
      const heads = stop.querySelectorAll("h1, h2, h3, h4, h5, h6, [role=heading]");
      let nearest: Element | null = null;
      for (let i = 0; i < heads.length; i++) {
        const h = heads[i];
        if (h.contains(c)) continue;
        if (h.compareDocumentPosition(c) & 4) nearest = h; else break;
      }
      const ht = textOf(nearest);
      if (ht && INFO_RECORD_SEARCH.test(ht)) return `the heading "${ht.slice(0, 60)}"`;
    }
    return "";
  };
  /**
   * Runs IN THE PAGE (pdx-address, hard rule 1): IS THIS LOOKUP A FIELD OF THE PAGE'S MAIN FORM? The
   * proof of progress never counts a header / site search, but an application's own required address
   * lookup (a required address field whose placeholder says "search", inside a wrapper named "…-lookup")
   * was read as one and the run was held on a page it had filled correctly. True ONLY when ALL hold:
   *   - it is a lookup (isLookupControlInPage);
   *   - neither the box nor the select it renders sits inside a header / nav / footer / aside / dialog /
   *     banner / search / navigation / contentinfo / complementary landmark, or under anything NAMED a
   *     header, masthead, banner, nav, footer, menu, toolbar, top / side bar (INFO_FRAME_NAME);
   *   - it belongs to a <form> that is not itself a search / feedback / sign-in widget and carries no
   *     password field;
   *   - its own attributes (name, id, placeholder, aria-label, title, class) do not say it searches the
   *     site (INFO_SITE_SEARCH) or is a query / feedback / comment / rating / newsletter / sign-in box
   *     (INFO_WIDGET_NOT_SEARCH: INFO_WIDGET's words but search), and its name is not "q";
   *   - (round 2) nothing around it names a search of EXISTING records (lookupRecordSearchInPage: an
   *     ancestor's id / class, a labelled region, a fieldset's legend, the nearest heading before it,
   *     its own name / id / aria-label / title — "search", "find", "browse", "existing permits", "my
   *     permits" …);
   *   - it has a LABEL (lookupLabelInPage — never the placeholder) that, apart from its "required" mark,
   *     is not search / find / keyword / feedback / sign-in worded (INFO_WIDGET, INFO_RECORD_SEARCH);
   *   - it is REQUIRED: required / aria-required on the box or its select, or "(required)" / "*" in
   *     that label.
   * Only the search / lookup NAMES are lifted by this; the value it holds is judged in Node
   * (infoPagePass.infoPageProofStepRefusals: this job's own value, by the address rule for an address).
   */
  const infoPageFormLookupInPage = (el: Element | null | undefined): boolean => {
    if (!el || !isLookupControlInPage(el)) return false;
    const sel = pairedSelectInPage(el);
    const both: Element[] = sel ? [el, sel] : [el];
    for (let k = 0; k < both.length; k++) {
      const c = both[k];
      if (c.closest(INFO_CHROME) || infoChromeNamed(c, INFO_FRAME_NAME)) return false;
      const attrs = infoAttrWords(c);
      if (/^q$/i.test(String(c.getAttribute("name") || "")) || INFO_SITE_SEARCH.test(attrs) || INFO_WIDGET_NOT_SEARCH.test(attrs)) return false;
    }
    // EVERY form the box or its select belongs to (form= ties one to a form elsewhere on the page) is
    // judged: none may sit in a landmark or under a frame name, be a search / feedback / sign-in widget
    // or carry a password field.
    const forms: HTMLFormElement[] = [];
    const addForm = (x: HTMLFormElement | null | undefined): void => { if (x && forms.indexOf(x) < 0) forms.push(x); };
    addForm((el as HTMLInputElement).form);
    addForm(el.closest("form") as HTMLFormElement | null);
    if (sel) { addForm(sel.form); addForm(sel.closest("form") as HTMLFormElement | null); }
    if (!forms.length) return false;
    for (let k = 0; k < forms.length; k++) {
      const f = forms[k];
      if (f.closest(INFO_CHROME) || infoChromeNamed(f, INFO_FRAME_NAME) || INFO_WIDGET.test(infoAttrWords(f)) || f.querySelector("input[type=password]")) return false;
    }
    // Round 2: never a lookup whose nearest labelled container names a search of existing records.
    if (lookupRecordSearchInPage(el, sel)) return false;
    const label = lookupLabelInPage(el, sel);
    const bare = label.replace(/\(\s*required\s*\)|\*/gi, " ").replace(/\s+/g, " ").trim();
    if (!bare || INFO_WIDGET.test(bare) || INFO_SITE_SEARCH.test(bare) || INFO_RECORD_SEARCH.test(bare)) return false;
    // ...and the box's / select's own aria-label and title are label text too (never the placeholder):
    // a box that names itself "Search" is a search, whatever loose label sits beside it.
    for (let k = 0; k < both.length; k++) {
      const named = `${both[k].getAttribute("aria-label") || ""} ${both[k].getAttribute("title") || ""}`.replace(/\s+/g, " ").trim();
      if (named && (INFO_WIDGET.test(named) || INFO_SITE_SEARCH.test(named))) return false;
    }
    return lookupRequiredInPage(el, sel, label);
  };
  /** Runs IN THE PAGE (#385): IS THIS LOOKUP REQUIRED — required / aria-required on the box or the
   *  hidden <select> its widget renders (pairedSelectInPage), or "(required)" / "*" in its label
   *  (lookupLabelInPage, never the placeholder). The proof of progress above and the type-ahead fill's
   *  "a rejected pick on a required box stops the run" both ask this one reading. `sel` / `label` may
   *  be passed when the caller already read them. */
  const lookupRequiredInPage = (el: Element | null | undefined, sel?: Element | null, label?: string): boolean => {
    if (!el) return false;
    const s = sel === undefined ? pairedSelectInPage(el) : sel;
    const req = (c: Element): boolean => (c as HTMLInputElement).required === true || String(c.getAttribute("aria-required") || "").trim().toLowerCase() === "true";
    if (req(el) || (!!s && req(s))) return true;
    const l = label === undefined ? lookupLabelInPage(el, s ?? null) : label;
    return /\(\s*required\s*\)|\*/i.test(l);
  };
  /**
   * Runs IN THE PAGE (round 4): WHAT ONE CONTROL HOLDS NOW, for the proof of progress — read after the
   * fill, its blur and the page's settle (a control that cleared or rewrote what was typed holds that,
   * not the typed text) — and whether it is the page's chrome (infoPageFieldChromeInPage). `held` is
   * every rendering of the value: an input's / textarea's value; a select's chosen option's text and
   * value; a checked checkbox / radio's value and label (unchecked: nothing); an editable element's
   * text. null = not a control.
   * pdx-address: the box of a select-replacement widget holds ONLY what its hidden <select> holds (the
   * pick empties the box by design) — the selected option's text and value, when it has a value; and
   * `formLookup` says whether the box is a required lookup of the main form (infoPageFormLookupInPage).
   */
  const infoPageProofControlInPage = (el: Element | null): { chrome: boolean; held: string[]; formLookup: boolean } | null => {
    if (!el || typeof el.tagName !== "string") return null;
    const tag = el.tagName.toLowerCase();
    const held: string[] = [];
    if (tag === "select") {
      const s = el as HTMLSelectElement;
      const o = s.selectedIndex >= 0 ? s.options[s.selectedIndex] : null;
      if (o) held.push(String(o.text || ""), String(o.value || ""));
    } else if (tag === "input") {
      const i = el as HTMLInputElement;
      const ty = String(i.type || "text").toLowerCase();
      if (ty === "checkbox" || ty === "radio") { if (i.checked) held.push(String(i.value || ""), infoLabelWords(i)); }
      else {
        // pdx-address: the box of a select-replacement widget holds ONLY what its hidden <select>
        // holds — the value the form posts (a pick empties the box; words left there are a query).
        const sel = pairedSelectInPage(el);
        if (sel) {
          const o = sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null;
          if (o && String(o.value || "") !== "") held.push(String(o.text || ""), String(o.value || ""));
          else held.push("");
        } else held.push(String(i.value || ""));
      }
    } else if (tag === "textarea") held.push(String((el as HTMLTextAreaElement).value || ""));
    else if ((el as HTMLElement).isContentEditable) held.push(String(el.textContent || ""));
    else return null;
    return { chrome: infoPageFieldChromeInPage(el), held, formLookup: infoPageFormLookupInPage(el) };
  };

  /**
   * Runs IN THE PAGE: THE PAGE A VERIFIED INFORMATION PAGE'S CLICK LED TO (#344, proposal §4) —
   * what the network backstop judges before the run may go on. It must read as an UNFILED
   * APPLICATION FORM, and that needs POSITIVE evidence (round 2: "a visible field and no known filed
   * phrase" passed a receipt beside a header search box or a feedback box). Read here, judged in Node
   * (infoPagePass.infoPageAfterClickRefusals):
   *   - formFields: the most EMPTY plain fields (text-like input, textarea, select with no value) in
   *     ONE same-origin POST <form>, counting only fields that are visible, enabled, writable, outside
   *     every header / nav / footer / aside / dialog / banner / search / navigation / contentinfo /
   *     complementary landmark — and (round 3) outside every element whose id, class or role NAMES
   *     a header, nav, footer, menu, toolbar, search or lookup —, and not a search, feedback,
   *     comment, rating, newsletter or sign-in
   *     box (by name, id, placeholder, label, aria-label or title). A form inside such a landmark, a
   *     form that is itself a search / feedback / sign-in widget, or one carrying a password field,
   *     counts nothing. (A big form wrapping the whole page — DevHub's SmartGuide, ASP.NET — counts
   *     only its plain fields: its header search box and sidebar never do.)
   *   - lookupForms (pdx-address round 2): how many of those same forms (every gate above) hold an
   *     EMPTY, shown, enabled required lookup of the main form (infoPageFormLookupInPage);
   *   - frames: visible iframe / frame / object / embed (a page the reading cannot see into);
   *   - controlLabels: every visible button's label (a filing- or pay-worded one refuses, in Node);
   *   - terminal and text: the shared terminal reading and the navigator-cut text every door reads
   *     (the receipt / error reading and the new-number check run on it in Node).
   * `fillable` (any visible enabled fillable control) is kept for diagnostics only.
   */
  const infoPageAfterClickInPage = (): { readable: boolean; fillable: number; terminal: boolean | null; text: string; formFields: number; lookupForms: number; frames: number; controlLabels: string[] } => {
    const d = (globalThis as { document?: Document }).document;
    if (!d || !d.body) return { readable: false, fillable: 0, terminal: null, text: "", formFields: 0, lookupForms: 0, frames: 0, controlLabels: [] };
    const t = terminalPageInPage();
    const text = String(pageTextWithoutNavigatorInPage(d) || "").replace(/\s+/g, " ").trim();
    const shown = (el: Element): boolean => {
      const r = (el as HTMLElement).getBoundingClientRect();
      if (!(r.width > 2 && r.height > 2)) return false;
      const cs = (globalThis as unknown as { getComputedStyle: (e: Element) => CSSStyleDeclaration }).getComputedStyle(el);
      return cs.visibility !== "hidden" && cs.display !== "none" && cs.opacity !== "0";
    };
    const fillable = Array.from(d.querySelectorAll("input, select, textarea, [contenteditable]")).filter((el) => {
      const tag = el.tagName.toLowerCase();
      if (tag === "input") {
        const ty = String(el.getAttribute("type") || "text").trim().toLowerCase();
        if (/^(hidden|submit|button|image|reset)$/.test(ty)) return false;
      } else if (tag !== "select" && tag !== "textarea" && String(el.getAttribute("contenteditable") || "").trim().toLowerCase() === "false") return false;
      if ((el as HTMLInputElement).disabled === true) return false;
      const r = (el as HTMLElement).getBoundingClientRect();
      return r.width > 2 && r.height > 2;
    }).length;
    // The container rule (landmarks, chrome BY NAME, widget forms and boxes) is the shared
    // infoPageFieldChromeInPage above — the same one the proof of progress asks (round 4).
    const PLAIN_INPUT = /^(text|email|tel|number|date|url|month|week|time|datetime-local)$/;
    let pageOrigin = "";
    try { pageOrigin = new URL(String(d.URL || "")).origin; } catch { pageOrigin = ""; }
    let formFields = 0;
    let lookupForms = 0;
    for (const f of Array.from(d.querySelectorAll("form")) as HTMLFormElement[]) {
      if (f.closest(INFO_CHROME)) continue;
      if (String(f.getAttribute("method") || "").trim().toLowerCase() !== "post") continue;
      let actionOrigin = "";
      try { actionOrigin = new URL(String(f.getAttribute("action") || "").trim() || String(d.URL || ""), String(d.baseURI || d.URL || "")).origin; } catch { actionOrigin = ""; }
      if (!actionOrigin || actionOrigin !== pageOrigin) continue;
      if (INFO_WIDGET.test(infoAttrWords(f))) continue;
      if (f.querySelector("input[type=password]")) continue;
      const plain = Array.from(f.elements).filter((el) => {
        const tag = el.tagName.toLowerCase();
        if (infoPageFieldChromeInPage(el)) return false;
        const ctl = el as HTMLInputElement;
        if (ctl.disabled === true || ctl.readOnly === true) return false;
        if (tag === "input") {
          const ty = String(el.getAttribute("type") || "text").trim().toLowerCase() || "text";
          if (!PLAIN_INPUT.test(ty)) return false;
          if (String(ctl.value || "").trim() !== "") return false;
        } else if (tag === "textarea") {
          if (String((el as HTMLTextAreaElement).value || "").trim() !== "") return false;
        } else if (tag === "select") {
          if (String((el as HTMLSelectElement).value || "") !== "") return false;
        } else return false;
        if (!shown(el)) return false;
        return true;
      }).length;
      if (plain > formFields) formFields = plain;
      // pdx-address round 2 (proposal (b), approved): does THIS form (it passed every gate above) hold
      // an EMPTY, shown, enabled REQUIRED LOOKUP OF THE MAIN FORM (infoPageFormLookupInPage — the
      // proof's own reading)? Empty = its select holds no value (a select-replacement box), or the box
      // holds nothing.
      const lookups = Array.from(f.elements).filter((el) => {
        if (el.tagName !== "INPUT") return false;
        const ctl = el as HTMLInputElement;
        if (ctl.disabled === true || ctl.readOnly === true || !shown(el)) return false;
        if (!infoPageFormLookupInPage(el)) return false;
        const sel = pairedSelectInPage(el);
        return sel ? String(sel.value || "") === "" : String(ctl.value || "").trim() === "";
      }).length;
      if (lookups > 0) lookupForms++;
    }
    const frames = Array.from(d.querySelectorAll("iframe, frame, object, embed")).filter((el) => shown(el)).length;
    const controlLabels = Array.from(d.querySelectorAll("button, input[type=submit], input[type=button], input[type=image], [role=button]"))
      .filter((el) => shown(el)).map((el) => String(controlLabelInPage(el) || "").replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 60);
    return { readable: text.length > 0, fillable, terminal: typeof t.terminal === "boolean" ? t.terminal : null, text: text.slice(0, 20_000), formFields, lookupForms, frames, controlLabels };
  };

  /**
   * #279 — THE FORWARD CONTROL'S OWN FORM, READ FOR THE AUTOMATIC INFORMATION-PAGE PASS (condition 4,
   * "only navigation", and condition 2's signature surface). Separate from infoPageIdentityInPage on
   * purpose: its output is NOT part of the identity (changing that would void every verification).
   * Returns the label of EVERY submit-capable control of the control's form (a <button> that is not
   * type=button / reset, an input[type=submit|image]) — shown or not, enabled or not — and how many
   * drawing surfaces (<canvas>: a signature pad) the page carries — in its OPEN SHADOW ROOTS too —
   * and the text inside those shadow roots (the identity's textContent does not reach it; the
   * automatic pass reads it with the page's text). A closed shadow root cannot be read by anyone.
   * Anything unread refuses.
   */
  const infoPageNavControlsInPage = (control: Element | null | undefined): { ok: true; submitters: string[]; drawSurfaces: number; shadowText: string } | { ok: false; why: string } => {
    try {
      const d = (globalThis as { document?: Document }).document;
      if (!d || !d.body || !control) return { ok: false, why: "no document or no control" };
      const form = control.closest("form");
      if (!form) return { ok: false, why: "the control has no form" };
      const id = String(form.getAttribute("id") ?? "");
      const typeOf = (el: Element): string => String(el.getAttribute("type") ?? "").trim().toLowerCase();
      const isSubmitter = (el: Element): boolean => {
        const t = el.tagName.toLowerCase();
        if (t === "button") return !/^(button|reset)$/.test(typeOf(el));
        return t === "input" && /^(submit|image)$/.test(typeOf(el));
      };
      const all = Array.from(d.querySelectorAll("button, input"));
      const mine = all.filter((el) => isSubmitter(el) && (form.contains(el) ? !el.hasAttribute("form") || el.getAttribute("form") === id : !!id && el.getAttribute("form") === id));
      if (!mine.includes(control)) return { ok: false, why: "the control is not a submit control of its own form" };
      if (mine.length > 40) return { ok: false, why: "the form carries more than 40 submit controls" };
      const submitters = mine.map((el) => String(controlLabelInPage(el) || "").replace(/\s+/g, " ").trim().slice(0, 80));
      // Open shadow roots, every depth: their drawing surfaces and their text (script / style skipped).
      let drawSurfaces = d.querySelectorAll("canvas").length;
      const shadowParts: string[] = [];
      let roots = 0;
      const pending: Array<Document | ShadowRoot> = [d];
      while (pending.length) {
        const root = pending.shift() as Document | ShadowRoot;
        for (const el of Array.from(root.querySelectorAll("*"))) {
          const sr = (el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
          if (!sr) continue;
          roots += 1;
          if (roots > 400) return { ok: false, why: "the page carries more than 400 shadow roots" };
          drawSurfaces += sr.querySelectorAll("canvas").length;
          for (const n of Array.from(sr.childNodes)) {
            if (n.nodeType === 1 && /^(script|style|noscript|template)$/i.test((n as Element).tagName)) continue;
            shadowParts.push(String(n.textContent ?? ""));
          }
          pending.push(sr);
        }
      }
      const shadowText = shadowParts.join(" ").replace(/\s+/g, " ").trim().slice(0, 20_000);
      return { ok: true, submitters, drawSurfaces, shadowText };
    } catch (e) {
      return { ok: false, why: `the form's controls could not be read (${String((e as { message?: string })?.message ?? e).slice(0, 60)})` };
    }
  };

  return {
    INFO_PAGE_IDENTITY_VERSION,
    isInterstitialForwardLabel,
    infoPageIdentityInPage,
    infoPageAfterClickInPage,
    infoPageNavControlsInPage,
    infoPageFieldChromeInPage,
    infoPageProofControlInPage,
    infoPageFormLookupInPage,
    pairedSelectInPage,
    lookupRequiredInPage,
    isLookupControlInPage,
    dismissalRefusalInPage,
    implicitSubmitInPage,
    implicitSubmitRefusalInPage,
    enterIdentityInPage,
    enterRefusalInPage,
    isAutocompleteWidgetClass,
    submitsOrNavigatesInPage,
    isSubmitOrPayRequestUrl,
    isPayRequestUrl,
    isSubmitIntent,
    isPayFee,
    isPaymentWordedText,
    paymentDialogVerdict,
    isPayNowDialogText,
    isFinalSubmitControl,
    isSignatureRequestControl,
    LOOKUP_BUTTON_WORDS,
    isLookupButtonLabel,
    classifyRecordedClick,
    isSecretField,
    isPaymentField,
    isAcceptTermsLabel,
    readOnlyPageInPage,
    isReviewPageText,
    looksLikeReviewUrl,
    reviewSignals,
    reviewPageInPage,
    reviewTextInPage,
    navigatorOnlyControlLabelsInPage,
    navigatorActiveStepsInPage,
    isSignatureNameLabel,
    isSignatureNameBox,
    signatureNamePartOf,
    splitSignerName,
    isTypeSignatureToggleLabel,
    signatureStepInPage,
    textAroundInPage,
    terminalPageInPage,
    fieldIdentityInPage,
    isPaymentElementInPage,
    controlRoleInPage,
    controlLabelInPage,
    labelWords: words,
  };
}

export type PortalSafety = ReturnType<typeof portalSafetyFactory>;

const impl: PortalSafety = portalSafetyFactory();

export const isSubmitIntent = impl.isSubmitIntent;
/** A camelCase / snake_case control id read as words ("ConStNum" -> "Con St Num") — THE splitter. */
export const labelWords = impl.labelWords;
export const isPayFee = impl.isPayFee;
export const isPaymentWordedText = impl.isPaymentWordedText;
export const paymentDialogVerdict = impl.paymentDialogVerdict;
export const isPayNowDialogText = impl.isPayNowDialogText;
export const isFinalSubmitControl = impl.isFinalSubmitControl;
export const isSignatureRequestControl = impl.isSignatureRequestControl;
/** #139 — an autocomplete widget's own class stamp on a box (the Enter identity and the learner's
 *  type-ahead classifier read this one answer). */
export const isAutocompleteWidgetClass = impl.isAutocompleteWidgetClass;
/** #178: the words a form page's lookup / populate button reads with ("Find Address", "Autofill",
 *  "Look Up") — disjoint from every filing / paying word; `isLookupButtonLabel` is the one answer. */
export const LOOKUP_BUTTON_WORDS = impl.LOOKUP_BUTTON_WORDS;
export const isLookupButtonLabel = impl.isLookupButtonLabel;
export const classifyRecordedClick = impl.classifyRecordedClick;
export const isSecretField = impl.isSecretField;
export const isPaymentField = impl.isPaymentField;
export const isAcceptTermsLabel = impl.isAcceptTermsLabel;
export const isReviewPageText = impl.isReviewPageText;
export const looksLikeReviewUrl = impl.looksLikeReviewUrl;
export const reviewSignals = impl.reviewSignals;
export const isSignatureNameLabel = impl.isSignatureNameLabel;
export const isSignatureNameBox = impl.isSignatureNameBox;
export const signatureNamePartOf = impl.signatureNamePartOf;
export const splitSignerName = impl.splitSignerName;
export const isTypeSignatureToggleLabel = impl.isTypeSignatureToggleLabel;
/** The interstitial's plain forward control (#341) — the learner's c2i' and the information-page
 *  pass (#344) read this one answer. */
export const isInterstitialForwardLabel = impl.isInterstitialForwardLabel;
/** Bump on ANY change to infoPageIdentityInPage's output: every verified information page is then
 *  void (fail closed — a person verifies again). */
export const INFO_PAGE_IDENTITY_VERSION = impl.INFO_PAGE_IDENTITY_VERSION;

/** The minimum of a recorded step the form-data question needs. */
export interface FormDataStep {
  action: string;
  note?: string;
  selector?: { name?: string; label?: string; css?: string } | Record<string, unknown> | null;
}

/** The learner's own e-signature steps: completeTypedSignature records the type-signature switch
 *  and each signer-name box under this note prefix, bound to authorizedSignerName. */
export function isESignatureStep(s: FormDataStep): boolean {
  return /^e-signature:/i.test(String(s.note ?? ""));
}

/**
 * THE ONE "DOES THIS RECORDED STEP ENTER FORM DATA?" PREDICATE. A fill or a select does; a
 * check/uncheck does unless it is a terms/certification acknowledgment (the agree box on an
 * entry disclaimer is not form data; its css words count too — Accela's `termAccept`). The
 * e-signature steps never do (#131, City of Star): the signer is the client's name on every
 * job, so a run that typed only the signer has put none of THIS project's data into the form —
 * yet it read as "filled 1 page(s)", scored as a recipe with fills and armed the terminal-page
 * guard. Read by the learner (formDataEnteredThisRun, filledSomething), the backend's depth and
 * trust floor (substantiveStepCount), the benchmark, and both capture sinks.
 */
export function isFormDataStep(s: FormDataStep): boolean {
  if (isESignatureStep(s)) return false;
  if (s.action === "fill" || s.action === "select") return true;
  if (s.action !== "check" && s.action !== "uncheck") return false;
  const sel = (s.selector ?? {}) as { name?: unknown; label?: unknown; css?: unknown };
  const cssWords = String(sel.css ?? "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[^A-Za-z0-9]+/g, " ");
  return !isAcceptTermsLabel(`${s.note ?? ""} ${String(sel.name ?? "")} ${String(sel.label ?? "")} ${cssWords}`);
}

/**
 * Has a recording entered real form data yet? The ONE predicate both capture sinks use for
 * ControlContext.formDataEntered — the recorder over its whole recording, humanCapture over the
 * steps it has emitted — and the learner for its own walk.
 */
export function recordingHasFormData(steps: ReadonlyArray<FormDataStep>): boolean {
  return steps.some(isFormDataStep);
}

/**
 * The capture sinks' one secret question, for a fill AND a select: the page flagged it, or its
 * attribute/label identity is secret, or the label a person reads on it is. A <select name=
 * "meterNumber"> is as secret as the <input> beside it — the select branch once skipped this and
 * kept the meter number as the step's literal.
 */
export function capturedFieldIsSecret(p: { sensitive?: boolean; identity?: FieldIdentity | null; label?: string | null } | null | undefined): boolean {
  if (!p) return false;
  return !!p.sensitive || isSecretField(p.identity) || isSecretField({ label: p.label ?? "" });
}

/** SAFETY RULE 2 — a secret EMBEDDED in free text. ONE scrub for every text that leaves the process
 *  for a model: the backend's planner digest (autoLearn.ts, City of Jefferson 2026-09-25: a site-plan
 *  line "...tied to exterior utility meter #80 000 100..." carried the meter number to the model on
 *  every planner call) and the learner's page text, once it has typed the project's own account or
 *  meter number into the portal (a review page echoes it back as text).
 *  Identifier-shaped secrets (5+ digits) are matched digit-for-digit with separators ignored
 *  (SECRET_SEPARATOR_CLASS: whitespace — line breaks and CRLF included, so a wrapped number is still
 *  one number — any dash (every \p{Dash}, #292), any invisible format character (\p{Cf}: a soft hyphen,
 *  a zero-width space), dots, '#', '/', and — #436 skeptic — the comma of "8,814,402,937", the
 *  underscore and the parentheses of "(8814) 402-937"; fullwidth forms of each, and fullwidth digits),
 *  never inside a longer digit run; the class wordingNamesProject reads too ('/' aside). Other
 *  secrets only when they carry a digit and are 6+ chars, as a case-insensitive LITERAL (a
 *  meter-keyed word like "exterior" is not an identifier and must not erase that word from the
 *  notes). `replace` decides what a hit becomes — default "[redacted]"; a caller whose downstream
 *  check reads a last-4 may keep one (maskId).
 *
 *  THREE PHASES, SO THE RESULT IS ALWAYS A SUPERSET OF THE ORIGINAL SCRUB'S (#436 fix round 1: a
 *  widening that ran INSTEAD of the literal let "Sol@r2024", "SA:12AB34" and "AB*1234" through in
 *  clear, where the original scrub redacted them).
 *    1. THE ORIGINAL SCRUB, unchanged and first, for every secret: the digit match over the original
 *       separators ([\s\-‐-―−.#/]) for 5+ digits, else the literal. Its output is the
 *       original function's output, character for character (redactSecretValuesSuperset.test pins
 *       that against a copy of the original function, over a corpus).
 *    2. THE WIDENINGS, after it, on its output — each can only redact more:
 *       - the digit match over #436's separators (the comma, underscore and parentheses too);
 *       - a secret that carries LETTERS as well (an alphanumeric meter number, "1ND4421") by its
 *         whole letter-and-digit sequence, case-insensitive, those separators ignored between
 *         them: its digits alone ("14421") are never written together in "1ND4421" or "1-ND-4421".
 *    3. #292, after both, on their output: the same two matches over the ONE class below — every
 *       \p{Dash}, every \p{Cf} format character (soft hyphen, zero-width characters, word joiner),
 *       fullwidth punctuation — with fullwidth digits and letters matching their ASCII forms. Phases 1
 *       and 2 keep their frozen classes, so the result is main's output with more redacted, never less.
 *  A secret holding a character that is neither a letter, a digit nor a separator ("Pass!2024",
 *  "Zürich12") is caught by phase 1's literal; phases 2 and 3 do not match it, and never have to. */
export const SECRET_SEPARATOR_DASHES = "\\p{Dash}";
export const SECRET_SEPARATOR_INVISIBLE = "\\p{Cf}";
export const SECRET_DIGIT_CLASS = "[0-9\\uFF10-\\uFF19]";
/** THE ONE SEPARATOR CLASS (#292). Every regex that reads it is built with the `u` flag: it holds
 *  \p{...} escapes, which mean something else without it. Its parts are exported so no caller keeps a
 *  hand copy that drifts (the U+2013-only bug #286 fixed came from exactly that drift):
 *    - SECRET_SEPARATOR_DASHES: every \p{Dash} code point — the ASCII hyphen, U+2010-2015, the U+2212
 *      minus, the small and fullwidth hyphen-minus (U+FE58, U+FE63, U+FF0D) and the rest;
 *    - SECRET_SEPARATOR_INVISIBLE: every \p{Cf} format character — the soft hyphen (U+00AD, which PDF
 *      text layers emit at hyphenation points), zero-width space / non-joiner / joiner (U+200B-200D),
 *      the word joiner (U+2060), the BOM — so an invisible character never splits a number;
 *    - whitespace, ". # / , _ ( )", and the fullwidth form of each of those (U+FF0E, U+FF03, U+FF0F,
 *      U+FF0C, U+FF3F, U+FF08, U+FF09).
 *  The digits between them: SECRET_DIGIT_CLASS, ASCII and fullwidth (U+FF10-FF19). */
export const SECRET_SEPARATOR_CLASS = secretSeparatorClass(true);
/** The same class without "/" and its fullwidth form: "120/240 V" is a service voltage
 *  (wordingNamesProject's identifier test). Built from the same parts, never hand-copied. */
export const SECRET_SEPARATOR_CLASS_NO_SLASH = secretSeparatorClass(false);
function secretSeparatorClass(withSlash: boolean): string {
  const punctuation = withSlash ? ".#/,_()\\uFF0E\\uFF03\\uFF0F\\uFF0C\\uFF3F\\uFF08\\uFF09" : ".#,_()\\uFF0E\\uFF03\\uFF0C\\uFF3F\\uFF08\\uFF09";
  return `[\\s${SECRET_SEPARATOR_DASHES}${SECRET_SEPARATOR_INVISIBLE}${punctuation}]`;
}
/** The separators the original scrub read (phase 1). FROZEN: never widened or narrowed, so phase 1's
 *  output stays the original's character for character (redactSecretValuesSuperset.test). */
const SECRET_SEPARATOR_CLASS_ORIGINAL = "[\\s\\-\\u2010-\\u2015\\u2212.#/]";
/** The separators phase 2 read when #436 added it (main ca2c27c0). FROZEN like phase 1's, so phase 2's
 *  output stays exactly main's and phase 3 only ever adds redactions on top of it
 *  (redactSecretValuesUnicode.test pins that against a verbatim copy of main's function). */
const SECRET_SEPARATOR_CLASS_436 = "[\\s\\-\\u2010-\\u2015\\u2212.#/,_()]";
/**
 * EVERY RUN OF `min` OR MORE DIGITS, SEPARATORS IGNORED — for prose that may quote an account or
 * meter number NOBODY HOLDS AS A VALUE (a read's note about a bill it could not settle), where the
 * value-keyed scrub above has nothing to match on. The separators are phase 1's own class (space,
 * dashes, dot, #, /): no comma, so a page list ("2, 4, 6, 8, 10") and a thousands comma are not a
 * run. `keep` is asked with the run's digits and answers true for a number the caller KNOWS is not
 * a secret (a zip, a wattage, a street number); everything else is replaced. A fullwidth digit
 * counts as a digit. Fails closed: two short numbers a space apart read as one run and go.
 */
export function redactDigitRuns(text: string, keep: (digits: string) => boolean = () => false, replace: (hit: string) => string = () => "[redacted]", min = 5): string {
  const run = new RegExp(`${SECRET_DIGIT_CLASS}(?:${SECRET_SEPARATOR_CLASS_ORIGINAL}*${SECRET_DIGIT_CLASS}){${Math.max(1, min - 1)},}`, "g");
  return text.replace(run, (hit) => (keep(hit.normalize("NFKC").replace(/\D/g, "")) ? hit : replace(hit)));
}
/** One character of a secret as a phase-3 pattern: a digit or a Latin letter also as its fullwidth
 *  form (U+FF10-FF19, U+FF21-FF3A; the lowercase fullwidth forms come in through the `iu` flags). */
const fullwidthAware = (ch: string): string => {
  const hex = (n: number): string => n.toString(16).toUpperCase();
  if (/^[0-9]$/.test(ch)) return `[${ch}\\u${hex(0xff10 + Number(ch))}]`;
  if (/^[A-Za-z]$/.test(ch)) return `[${ch}\\u${hex(0xff21 + ch.toUpperCase().charCodeAt(0) - 65)}]`;
  return ch;
};
export function redactSecretValues(text: string, secrets: Iterable<string>, replace: (hit: string) => string = () => "[redacted]"): string {
  let out = text;
  const list = Array.from(secrets ?? [], (secret) => String(secret ?? ""));
  // PHASE 1 — the original scrub, exactly.
  for (const raw of list) {
    const digits = raw.replace(/\D/g, "");
    if (digits.length >= 5) {
      const pattern = digits.split("").join(`${SECRET_SEPARATOR_CLASS_ORIGINAL}*`);
      out = out.replace(new RegExp(`(?<!\\d)${pattern}(?!\\d)`, "g"), (m) => replace(m));
    } else if (raw.trim().length >= 6 && /\d/.test(raw)) {
      // Whitespace inside the secret matches any whitespace run: text read off a page wraps "AB 1234"
      // at its space as easily as it prints it on one line (#260 review). Trimmed before the length
      // gate, so padding never lets a short value through to over-redact.
      const literal = raw.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
      out = out.replace(new RegExp(literal, "gi"), (m) => replace(m));
    }
  }
  // PHASE 2 — the #436 widenings, on phase 1's output, exactly as main ran them.
  const sep = `${SECRET_SEPARATOR_CLASS_436}*`;
  for (const raw of list) {
    const digits = raw.replace(/\D/g, "");
    const alnum = raw.replace(/[^0-9A-Za-z]/g, "");
    if (digits.length >= 5) {
      out = out.replace(new RegExp(`(?<!\\d)${digits.split("").join(sep)}(?!\\d)`, "g"), (m) => replace(m));
    }
    if (/[A-Za-z]/.test(alnum) && /\d/.test(alnum) && (digits.length >= 5 || raw.trim().length >= 6)) {
      const pattern = alnum.split("").join(sep);
      out = out.replace(new RegExp(`${/^\d/.test(alnum) ? "(?<!\\d)" : ""}${pattern}${/\d$/.test(alnum) ? "(?!\\d)" : ""}`, "gi"), (m) => replace(m));
    }
  }
  // PHASE 3 — #292, on phase 2's output: the same two matches over THE ONE CLASS
  // (SECRET_SEPARATOR_CLASS: every dash, every format character, the fullwidth punctuation), each
  // digit or letter also in its fullwidth form, a fullwidth digit counting as a digit at the edges,
  // and the secret NFKC-normalised first (a value stored in fullwidth digits). Matched against the
  // text as it is, so the replacement lands in the original text; nothing upstream normalises it.
  const sepU = `${SECRET_SEPARATOR_CLASS}*`;
  const noDigitBefore = `(?<!${SECRET_DIGIT_CLASS})`;
  const noDigitAfter = `(?!${SECRET_DIGIT_CLASS})`;
  for (const raw of list) {
    const norm = raw.normalize("NFKC");
    const digits = norm.replace(/\D/g, "");
    const alnum = norm.replace(/[^0-9A-Za-z]/g, "");
    if (digits.length >= 5) {
      const pattern = digits.split("").map(fullwidthAware).join(sepU);
      out = out.replace(new RegExp(`${noDigitBefore}${pattern}${noDigitAfter}`, "gu"), (m) => replace(m));
    }
    if (/[A-Za-z]/.test(alnum) && /\d/.test(alnum) && (digits.length >= 5 || norm.trim().length >= 6)) {
      const pattern = alnum.split("").map(fullwidthAware).join(sepU);
      out = out.replace(new RegExp(`${/^\d/.test(alnum) ? noDigitBefore : ""}${pattern}${/\d$/.test(alnum) ? noDigitAfter : ""}`, "giu"), (m) => replace(m));
    }
  }
  return out;
}

/** The name every in-page consumer reads the predicates from. */
export const PORTAL_SAFETY_GLOBAL = "__portalSafety";

/**
 * Script text that installs the SAME predicates in a page as window.__portalSafety. Includes the
 * __name shim (tsx/esbuild wraps inner functions in __name calls). Idempotent, and the global is
 * non-writable so a page script cannot swap in a permissive copy.
 */
export const PORTAL_SAFETY_IN_PAGE_SOURCE =
  "globalThis.__name = globalThis.__name || function (fn) { return fn; };\n" +
  `if (!globalThis.${PORTAL_SAFETY_GLOBAL}) { try { Object.defineProperty(globalThis, ${JSON.stringify(PORTAL_SAFETY_GLOBAL)}, ` +
  `{ value: Object.freeze((${portalSafetyFactory.toString()})()), writable: false, configurable: false }); } catch (e) {} }`;

// ---------------------------------------------------------------------------------------------
// Request-URL predicates (network recorder). Portal endpoints concatenate words
// ("SubmitApplication", "CompleteApplication"), so these have no trailing word boundary.
// ---------------------------------------------------------------------------------------------

/** A request whose URL looks like a filing or a fee payment — flagged, never auto-fired. (Built
 *  in the factory so the in-page implicit-submission question uses the same regexes.) */
export function isSubmitOrPayRequestUrl(url: string | null | undefined): boolean {
  return impl.isSubmitOrPayRequestUrl(url);
}

/** A fee-payment endpoint only (never allowed, not even inside an approved final submit). */
export function isPayRequestUrl(url: string | null | undefined): boolean {
  return impl.isPayRequestUrl(url);
}

/**
 * THE ONE "IS THIS REQUEST A FILING OR A PAYMENT?" QUESTION for request-level aborts: a method
 * that can change server state (anything but GET / HEAD / OPTIONS) to a URL that reads as a
 * filing or a fee payment. For a form POST the request URL IS the form action. The demo
 * recorder's abort (scripts/demo-record-portal.ts) asks exactly this; the run backstop
 * (portal-bot/src/filingBackstop.ts) asks it of every main-frame navigation.
 */
export function isFilingOrPaymentRequest(method: string | null | undefined, url: string | null | undefined): boolean {
  const m = String(method ?? "").trim().toUpperCase();
  if (!m || m === "GET" || m === "HEAD" || m === "OPTIONS") return false;
  return isSubmitOrPayRequestUrl(url);
}

// ---------------------------------------------------------------------------------------------
// Submission outcome — positive evidence only
// ---------------------------------------------------------------------------------------------

const ACCEPTED_EVIDENCE: RegExp[] = [
  /\b(application|request|submission|submittal|permit|project|form|interconnection|filing)\s+(has\s+been|was|is)\s+(successfully\s+)?(submitted|received|filed|accepted)\b/i,
  /\bsuccessfully\s+(submitted|filed|received)\b/i,
  /\bthank\s+you\s+for\s+(your\s+)?(submission|submitting|applying|your\s+application)\b/i,
  /\bsubmission\s+(complete|successful|received|confirmed)\b/i,
];

// RECORD-NUMBER EVIDENCE is weaker than a sentence that says "submitted": a draft page, a form
// header and a help text all carry a "Project ID:" or "Confirmation number" LABEL. So the token
// after the label must look like an issued number — upper-case/digits/hyphens, at least four
// characters, AT LEAST ONE DIGIT, matched case-sensitively (under /i any four-letter word such as
// "Type" or "will" counted) — and it must not be followed by "will", "pending", "TBD" or
// "(to) be assigned". And a page that still ASKS for the submit ("review your application
// before submitting", "Click Submit to file", a "Draft") cancels record-number-only evidence:
// PowerClerk shows the project id on the draft's own header.
const RECORD_LABEL = /\b(confirmation|record|application|reference|tracking|permit|case|project)\s*(number|no\.?|#|id)(?![A-Za-z])\s*[:#]?\s*/gi;
const RECORD_TOKEN = /^[A-Z0-9][A-Z0-9-]{3,}$/;
const RECORD_NOT_YET = /^[\s:()\-–—]*(will\b|pending\b|tbd\b|(to\s+)?be\s+(assigned|issued|generated|emailed|provided)\b)/i;
const STILL_ASKS_FOR_SUBMIT =
  /\bbefore\s+(you\s+)?(submit|submitting|filing)\b|\b(click|press|select|tap|use)\s+(the\s+)?["“']?(submit|file|finish)\b|\bsubmit\b[^.]{0,30}\bto\s+(file|complete|finish|send)\b|\breview\s+(all\s+)?(your|the)\s+(application|information|submission|details|entries)\b|\bdraft\b|\bnot\s+(yet\s+)?(been\s+)?submitted\b/i;

function recordNumberEvidence(text: string): string | null {
  RECORD_LABEL.lastIndex = 0;
  for (let m = RECORD_LABEL.exec(text); m; m = RECORD_LABEL.exec(text)) {
    const rest = text.slice(m.index + m[0].length);
    const token = (/^[A-Za-z0-9][A-Za-z0-9-]*/.exec(rest) || [""])[0].replace(/-+$/, "");
    if (!token || !RECORD_TOKEN.test(token) || !/\d/.test(token)) continue;
    if (RECORD_NOT_YET.test(rest.slice(token.length))) continue;
    return `${m[0]}${token}`.trim();
  }
  return null;
}

const REJECTED_EVIDENCE: RegExp[] = [
  /\bplease\s+correct\s+the\s+following\b/i,
  /\b(could|can)\s*not\s+be\s+submitted\b/i,
  /\bsubmission\s+(failed|was\s+unsuccessful|error)\b/i,
  /\b(an?\s+)?errors?\s+(has|have)?\s*occurred\b/i,
  /\bthere\s+(was|were|is|are)\s+(an?\s+)?(problem|error|issue)s?\b/i,
  /\b[A-Za-z][A-Za-z /]{1,40}\s+is\s+(required|invalid)\b/i,
  /\b(required|invalid)\s+field/i,
  /\bunable\s+to\s+(submit|process)\b/i,
];

/**
 * What the page said after a submit click. "accepted" needs POSITIVE evidence (a confirmation or
 * record number, "has been submitted"); "rejected" needs a validation/error phrase; a quiet
 * page, a challenge, or both kinds at once are "unknown". A quiet page is NOT acceptance — that
 * reading once counted a non-PowerClerk filing as accepted with nothing on screen to say so.
 */
export function classifySubmissionText(body: string | null | undefined): SubmissionOutcome {
  const text = String(body ?? "").replace(/\s+/g, " ").trim();
  if (!text) return { verdict: "unknown", evidence: null };
  const phrase = ACCEPTED_EVIDENCE.map((re) => text.match(re)?.[0]).find(Boolean) ?? null;
  // A record number counts only when no sentence on the page still asks for the submit.
  const acc = phrase ?? (STILL_ASKS_FOR_SUBMIT.test(text) ? null : recordNumberEvidence(text));
  const rej = REJECTED_EVIDENCE.map((re) => text.match(re)?.[0]).find(Boolean) ?? null;
  if (acc && rej) return { verdict: "unknown", evidence: `conflicting: "${acc}" / "${rej}"` };
  if (acc) return { verdict: "accepted", evidence: acc };
  if (rej) return { verdict: "rejected", evidence: rej };
  return { verdict: "unknown", evidence: null };
}

/** What a page's own words say about the person's application being filed (#333 round 4). */
export interface CompletionEvidence {
  /** The completion phrase found (the person's application as its subject), or null. */
  phrase: string | null;
  /** The context that cancels it ("with errors", "not filed", "duplicate"…), or null. */
  veto: string | null;
}

// THE CONTEXT THAT CANCELS A COMPLETION PHRASE (Helm Blocking 1): every rejection phrase, plus the
// words a duplicate, a refusal or a validation re-render puts beside "was submitted".
const COMPLETION_VETO: RegExp[] = [
  ...REJECTED_EVIDENCE,
  /\bnot\s+(?:yet\s+)?(?:been\s+)?(?:filed|submitted|accepted|received)\b/i,
  /\b(?:could|can)\s*not\b/i,
  /\bduplicate\b/i,
  /\balready\b/i,
  /\bwith\s+errors?\b/i,
  /\berrors?\b/i,
  /\brejected\b/i,
];

/**
 * THE ONE "DOES THIS PAGE SAY THE PERSON'S APPLICATION WAS FILED?" READING for the human-submit
 * capture (#333 round 4). A phrase needs the application as its subject (ACCEPTED_EVIDENCE — never
 * the record-label fallback classifySubmissionText allows: a review page's own "Record Number:" is
 * not a completion), and its context vetoes it: its own sentence and the sentence on each side
 * ("An application was submitted … under record X. This application was not filed."). A status word
 * ("Application Submitted", "Status: Submitted") is no phrase. The first phrase whose context is clear
 * wins; when every phrase is vetoed, the first one comes back with its veto. The caller passes the
 * page's text with its table cells taken out (a list's status cells never count).
 */
export function completionEvidence(body: string | null | undefined): CompletionEvidence {
  const sentences = String(body ?? "").split(/(?<=[.!?])\s+|\n+/).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  let vetoed: CompletionEvidence | null = null;
  for (let i = 0; i < sentences.length; i++) {
    for (const re of ACCEPTED_EVIDENCE) {
      const m = sentences[i].match(re);
      if (!m) continue;
      const context = sentences.slice(Math.max(0, i - 1), i + 2).join(" ");
      const veto = COMPLETION_VETO.map((v) => context.match(v)?.[0]).find(Boolean) ?? null;
      if (!veto) return { phrase: m[0], veto: null };
      vetoed ??= { phrase: m[0], veto };
    }
  }
  return vetoed ?? { phrase: null, veto: null };
}

// ---------------------------------------------------------------------------------------------
// Recipe shape
// ---------------------------------------------------------------------------------------------

/**
 * The only recipe shape in which a final submit may exist: AT MOST ONE isFinalSubmit step, it is
 * the LAST step, it is a click, and the step immediately before it is stopForReview. Zero flagged
 * steps is valid (most recipes). Returns the problems; empty means valid.
 */
export function recipeShapeProblems(steps: ReadonlyArray<ShapeStep> | null | undefined): string[] {
  const list = Array.isArray(steps) ? steps : [];
  const flagged = list.map((s, i) => (s && s.isFinalSubmit === true ? i : -1)).filter((i) => i >= 0);
  if (flagged.length === 0) return [];
  const problems: string[] = [];
  if (flagged.length > 1) problems.push(`${flagged.length} steps are flagged isFinalSubmit (at most one is allowed): indexes ${flagged.join(", ")}`);
  const last = flagged[flagged.length - 1];
  if (last !== list.length - 1) problems.push(`the isFinalSubmit step (index ${last}) is not the last step (${list.length - 1})`);
  if (String(list[last]?.action) !== "click") problems.push(`the isFinalSubmit step is a "${String(list[last]?.action)}", not a click`);
  if (last === 0 || String(list[last - 1]?.action) !== "stopForReview") {
    problems.push("the isFinalSubmit step does not immediately follow a stopForReview marker");
  }
  return problems;
}

/** Boolean form of recipeShapeProblems. */
export function isRecipeShapeValid(steps: ReadonlyArray<ShapeStep> | null | undefined): boolean {
  return recipeShapeProblems(steps).length === 0;
}

/** Object form, for callers that report: { valid, problems }. Never use it as a condition. */
export function validateRecipeShape(steps: ReadonlyArray<ShapeStep> | null | undefined): { valid: boolean; problems: string[] } {
  const problems = recipeShapeProblems(steps);
  return { valid: problems.length === 0, problems };
}

// ---------------------------------------------------------------------------------------------
// May automation click final submit? (hard rule 1, as amended by the operator decision)
// ---------------------------------------------------------------------------------------------

/** The process switch, read by the CALLER and passed in. Exactly "1" — not "true", not "yes". */
export function finalSubmitEnvAllows(env: Record<string, string | undefined> = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}): boolean {
  return String(env.PORTAL_ALLOW_FINAL_SUBMIT ?? "").trim() === "1";
}

/** The email door's own switch (#667), read by the CALLER and passed in. Exactly "1". Never
 *  PORTAL_ALLOW_FINAL_SUBMIT: a new door gets its own opt-in. */
export function filingEmailEnvAllows(env: Record<string, string | undefined> = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}): boolean {
  return String(env.FILING_EMAIL_ALLOW_SEND ?? "").trim() === "1";
}

/**
 * THE ONE APPROVAL CHECK for every filing door (portal click, email send; repository's
 * automaticSubmitRefusals reads it too): a named person approved exactly this run. Never copy it.
 */
export function runApprovalRefusals(runApproval: RunApproval | null | undefined, runId: string | null | undefined): string[] {
  const out: string[] = [];
  const a = runApproval;
  const approver = a && typeof a.approver === "string" ? a.approver.trim() : "";
  const approvedRun = a && typeof a.runId === "string" ? a.runId.trim() : "";
  const run = typeof runId === "string" ? runId.trim() : "";
  if (!a) out.push("no named person approved this run");
  else {
    if (!approver) out.push("the approval names no approver");
    if (!approvedRun || !run || approvedRun !== run) out.push("the approval is for a different run");
  }
  return out;
}

/** Every reason the filing (the portal click, or the email send) is refused. Empty only when ALL
 *  conditions of that door hold. */
export function finalSubmitRefusals(ctx: FinalSubmitContext | EmailFilingContext | null | undefined): string[] {
  if (!ctx) return ["no context"];
  const out: string[] = [];
  if (ctx.channel === "email") {
    if (ctx.envAllows !== true) out.push("FILING_EMAIL_ALLOW_SEND is not 1 on this process");
    out.push(...runApprovalRefusals(ctx.runApproval, ctx.runId));
    const problems = Array.isArray(ctx.recordProblems) ? ctx.recordProblems : ["the filing-email record was not checked"];
    out.push(...problems.map((p) => `filing email: ${p}`));
    if (ctx.priorSendOnTrack !== false) out.push("a filing email for this track is already on record (sent, in flight or failed) — a retry never re-sends");
    if (ctx.relaxedSinceApproval?.length) out.push(`a vision verdict cached after the approval relaxed ${ctx.relaxedSinceApproval.join(", ")} — approve again to file`);
    if (ctx.overriddenSinceApproval?.length) out.push(`a blocker override not in force at the approval (recorded after it, or void then) released ${ctx.overriddenSinceApproval.join(", ")} — approve again to file`);
    if (ctx.unacknowledgedSinceApproval?.length) out.push(`the approval does not cover this filing's open review items (${ctx.unacknowledgedSinceApproval.join("; ")}) — approve again to file`);
    return out;
  }
  if (ctx.channel !== undefined && ctx.channel !== "portal") return ["unknown filing channel"];
  if (ctx.envAllows !== true) out.push("PORTAL_ALLOW_FINAL_SUBMIT is not 1 on this process");
  out.push(...runApprovalRefusals(ctx.runApproval, ctx.runId));
  if (ctx.stepIsTerminalFlagged !== true) out.push("the step is not the recipe's single terminal isFinalSubmit step");
  if (ctx.recipeShapeValid !== true) out.push("the recipe shape is invalid");
  return out;
}

/**
 * THE final-submit gate, for every door that files. Portal: true only when the environment switch
 * is on, a named person approved exactly this run, the step is the single terminal flagged step,
 * and the recipe shape is valid. Email (#667): the approval of this run, FILING_EMAIL_ALLOW_SEND=1,
 * a usable verified filing-email record, and no earlier send on the track. No standing arm exists.
 * Until a caller passes a real approval, this is always false.
 */
export function mayClickFinalSubmit(ctx: FinalSubmitContext | EmailFilingContext | null | undefined): boolean {
  return finalSubmitRefusals(ctx).length === 0;
}

/**
 * THE ONE SENTENCE that describes the final-submit gate above, for every learn / stage message a
 * person reads (dryrun-0928 B10). A learn's success message used to end "Final submit stays manual
 * unless you opt this portal into trusted auto-submit" — a per-portal opt-in the operator rulings
 * of 2026-09-24 / 2026-09-26 removed (PUT /api/portal-recipes/:id/auto-submit refuses to arm, 409),
 * so the text contradicted hard rule 1 and sent an operator into a refusal. The same words as the
 * dashboard's recipe row (frontend/dashboard.js data-recipe-submit-gate) and the 409 itself.
 */
export const FINAL_SUBMIT_GATE_SENTENCE =
  "Final submit happens only in a run a named person approves (Approve & auto-submit on the filing), "
  + "with PORTAL_ALLOW_FINAL_SUBMIT=1 on the server; otherwise a person clicks it. Fees are never paid, "
  + "and CAPTCHA/MFA always stops for a person.";
