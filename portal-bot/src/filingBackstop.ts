// THE NETWORK BACKSTOP (hard rule 1): a click or key the bot makes WITHOUT a named human
// approval may never be the one that files, submits or pays.
//
// Every gate before this one reads WORDS — a control's label, a dialog's text, a form's buttons —
// and a word list loses to the next wording (the close-mustfix checker filed through four dialog
// shapes and three Enter shapes that each gate's list did not know). This layer does not care
// which control fired or what it said. It watches the requests themselves, for the whole of a
// learn or replay run — EVERY request that is not GET/HEAD/OPTIONS, from EVERY frame (the main
// frame, an iframe, a popup the context owns) and of EVERY resource type (a document navigation,
// a form posted into an iframe, XHR, fetch, a beacon) — and aborts:
//
//   1. PAYMENT RULE: a request whose URL reads as a fee payment (isPayRequestUrl). Always, in any
//      frame, of any type, even under a named approval: automation never pays. It is only as wide
//      as isPayRequestUrl (PAY_FEE_URL): payment stays blocked only for URLs rule 1 knows; a processor
//      it does not name passes inside a person's HUMAN_INPUT_MS window like any other request.
//   2. FILING-URL RULE: a request whose URL — for a form POST, the form's action — reads as a
//      filing (isFilingOrPaymentRequest, the same predicate the demo recorder's abort asks). A
//      named approval admits ONE state-changing request in a short window after THE approved
//      final-submit click (each approved click — the submit, its confirm dialog's OK — one).
//      (close2-safety checker: this rule once held for main-frame navigations only, and an
//      iframe's "Continue", a form targeted at an iframe and a fetch POST each reached the server
//      — iframePay, iframeSubmit, targetFramePay, xhrFile, xhrPay.) KNOWN COST, fail-closed: a
//      legitimate mid-flow XHR whose URL happens to contain "submit" or "invoice" is aborted too,
//      and the run stops NAMED — never silently.
//   3. WINDOW RULE (the invariant part): ANY state-changing request fired while a bot action with
//      no legitimate reason to change server state is in flight: an overlay DISMISSER click, and a
//      bot Enter press on a page classified review/terminal. The window opens before the action
//      and closes a short grace after it, BEFORE the caller's next action (so a following recipe
//      click's ASP.NET postback is never caught in it).
//   4. REVIEW-PAGE LOCKDOWN: at review nothing legitimate needs to post, so EVERY state-changing
//      request is aborted (a) once the run has locked the page (replay's stopForReview step, the
//      learner's atReview), and (b) whenever the page the request comes from is classified
//      terminal by the SHARED in-page predicate (terminalPageInPage — the same one replay's click
//      gate asks), read at the moment of the request (a navigation request — a form POST — by
//      the page's reading at its last load, since a navigating page cannot be asked), so a page
//      script that posts a second after the review page loads is caught however fast the run
//      is. Lifted only by the approved
//      final submit's window (non-payment URLs), by dispose(), and — for a PERSON'S OWN click only —
//      by the hand-over (#333, owner ruling 2026-10-14 "we'll have to allow that in the future").
//      HAND-OVER (handOverToHuman): a guided-manual replay stopped at review hands the page to a
//      person BEFORE it drains its own pending save and before its read-only housekeeping (the
//      review read-back, screenshots), not after them.
//      From that moment a state-changing request whose page saw a TRUSTED pointer / Enter / Space
//      input within HUMAN_INPUT_MS passes rules 2 and 4 (the filing-URL rule and this lockdown):
//      the person's own submit. How a person's request is told apart from automation's — a
//      Playwright click or key press is a TRUSTED event in the page too:
//        (1) ORDERING — THE GUARANTEE: the input watch (watchHumanInput) is armed only after the
//            run's LAST input on the page, the replay refuses any input of its own from that moment
//            (recipeAdapter inputsClosed), and everything after it is reads (a source scan pins it);
//        (2) THE FENCE — A SECOND LINE for the replay's own input doors: its guarded clicks, presses,
//            typing and checkbox writes run inside withAutomationInput, and input the watch sees
//            while one is in flight is never recorded as a person's — only while in flight, no grace
//            after it (Helm's measurement: 150 of 150 fenced reports arrived in flight, even at 20x
//            CPU throttle; a 1.5 s grace ate a person's click 432 ms after the run's last tick and
//            failed the run, #333 again; A13 pins it, A2 the in-flight half). Helper modules'
//            input (combobox fill, gap fill, login, signature) is not fenced: the ordering covers it (all of it is awaited before the run's input closes).
//      THE TRADE-OFF, STATED (#333 skeptic round 1): for HUMAN_INPUT_MS after a person's input, ANY
//      state-changing request from that page passes rules 2 and 4 — the page's own scripts included.
//      It cannot be narrowed to "the click's own request" or "a click on a control" without holding
//      back a person's submit whose click first fires an analytics fetch, or whose control is a
//      styled div (DevHub's tiles). It lasts only until dispose() — seconds — after which main lets
//      everything through anyway. Automation's own input never opens it (the ordering).
//      Only input that arrives AFTER the hand-over counts (an input just before it is not carried
//      over), and only for the page that saw it — and only for the DOCUMENT that saw it (Helm
//      Should-fix 2): each main-frame navigation request is stamped, and a request is judged against
//      the stamp BEFORE it, so the person's own form POST (itself a navigation) still counts their
//      click while the next document's posts do not. The cost: an interstitial that auto-posts the
//      filing after the person's click is held, as on main. A page script posting with no PERSON'S
//      input meets the lockdown exactly as before, and it cannot forge that input (Helm Should-fix 1):
//      the watch runs in a CDP ISOLATED WORLD — its binding is exposed only to that world, its
//      listener is registered through that world's own addEventListener, and "armed" is read back
//      from that world — so no page script can find the binding by its name, read it off Playwright's
//      binding controller, call it from a cross-origin iframe, or drive the watch's listener through
//      an addEventListener it wrapped before the arm (smoke A18-A21). RESIDUAL, stated: Chromium only
//      (no DevTools session = not armed: the hand-over fails closed); a popup, or a cross-site iframe
//      that appears or goes out of process after the arm, sees no input until its own session is
//      attached (its requests are held meanwhile); an in-process child frame whose world takes longer
//      than the 1.5 s read budget is unarmed at the hand-over (the root's world is made first and the
//      children concurrently, A25/A25c) and its input is held until its world is made — fail closed;
//      a half-failed arm cannot retry; out-of-process iframes are exercised headless under
//      --site-per-process (A19o, A22o, A22b — a headed window, production's, puts a cross-site iframe
//      out of process too: a headed probe, not a pin); and the click detector (humanCapture's
//      __alPatchStep) stays in the main world, so a page can still forge a "submit seen" — which is
//      why a sighting stays provisional until a request of the person's is seen. Payment (rule 1) and
//      an open dismisser / Enter window (rule 3, the run's own action in flight) are never lifted —
//      but payment stays blocked only for URLs rule 1 knows (PAY_FEE_URL; Helm Should-fix 13 added
//      Authorize.net, Point & Pay, fees/settle, GovPayNet). An abort that follows such an input is
//      flagged humanInput, so the run can say "your click was held back — click again".
//      (b) exempts the RUN'S OWN recorded write on that page while it is in flight
//      (withOwnWriteWindow: a fill / select / check whose per-field autosave posts — PowerClerk's
//      Terms checkbox at review); (a), the filing-URL rule and payment never exempt anything.
//      (b) ALSO exempts ONE request off a HUMAN-VERIFIED INFORMATION PAGE (#344, owner ruling
//      2026-10-15, option B): openInfoPagePass takes the backstop's own fresh identity read of the
//      page and its forward control, and the one predicate (shared/src/infoPagePass.ts
//      infoPagePassRefusals) must find that exact page verified by a named person, reached by the
//      exact verified steps with NOTHING entered on the run. Then one slot opens for 20 s: the
//      page's own main-frame document POST whose URL, media type and ordered [name, sha256(value)]
//      body equal the verified control's passes 4(b) — after payment, the filing-URL rule, the
//      windows and the sticky lock (4a) have all been applied, unchanged. The first request that
//      could take the slot consumes it, matched or not. With no verified page (every benchmark,
//      every test that does not opt in) no slot can open and every request meets main's rules.
//      An unverified page is held exactly as before; the held request is OBSERVED (method, URL
//      hash, media, body hashes) so the learner can record the page as a candidate for a person.
//      A page at a verified page's origin + path that reads differently is held the same way and
//      names that pass as drifted (an incident: the backend withdraws it). After an admitted click,
//      checkInfoPageAfterClick judges the page it led to: anything but POSITIVE evidence of an
//      unfiled application form (infoPageAfterClickRefusals) arms the sticky lock (4a) and is the
//      run's incident — it stops, the pass is withdrawn.
//      PROOF OF PROGRESS (round 3, structural: it reads no wording). A page that passed that
//      reading is then HELD: no state-changing request from any page passes — but the run's own
//      background writes (a non-document request such as a fetch / XHR in an open own-write window,
//      or a drain's same-origin fetch / XHR, on the requesting page; a document request in that
//      window — an AutoPostBack — is held like any other) — until the learner has recorded a fill / select / check bound to THIS JOB'S own data there and says so
//      (infoPageProofGiven). Leaving that page's document by a GET navigation first makes the proof
//      impossible (state "left": the hold stays). A held document request or filing URL stops the
//      run (as 4b's do); the learner then reports the incident (the run never entered the job's data
//      on the page the verified click led to), the pass is withdrawn, nothing is recorded as filed.
//
// Every abort is recorded (origin + path only — never a query string, which can carry a
// customer's data) so the run reports it; a filing, payment or lockdown abort also stops the run,
// named (replay: backstopStop; learner: at the next page boundary and in its result).
//
// Installed at the CONTEXT level when the page has one, so a filing that opens in a popup is
// covered too, and handed on with route.fallback() — never continue() — so a smoke's own
// context.route fixture server still answers what this layer lets through. A 307 / 308 of a request
// it let through is judged again, at the response stage, before Chromium follows it (#358,
// joinRedirectGuard).
//
// Known cost: Playwright disables the browser's HTTP cache while any route is installed.
import { randomBytes } from "node:crypto";
import { isFilingOrPaymentRequest, isPayRequestUrl, paymentDialogVerdict, PORTAL_SAFETY_GLOBAL, PORTAL_SAFETY_IN_PAGE_SOURCE } from "../../shared/src/portalSafety";
import {
  digestInfoPageIdentity, infoPageAfterClickAckWording, infoPageAfterClickIsNextInformationPage, infoPageAfterClickRefusals, infoPageDriftedEntries, infoPageNumberTokens, infoPageMatchRefusals, infoPageObservedRequest, infoPagePassEntry, infoPagePassRefusals,
  infoPagePrefixOf, infoPageProjectValueRefusals, infoPageRequestRefusals, isMatchClassRefusal, opensInfoPageCandidateWatch,
  type InfoPageAfterClickBaseline, type InfoPageAfterClickReading, type InfoPageDigest, type InfoPageExpectedRequest, type InfoPageIdentityMaterial, type InfoPageIdentityReading,
  type InfoPageObservedRequest, type InfoPagePrefixStep, type InfoPageRunState,
  infoPageAfterClickFiledEvidence, infoPageAfterAutoPassAckEvidence, infoPageBackstopRefusals, infoPageRunStateRefusals, infoPageSwitchKey,
} from "../../shared/src/infoPagePass";
import {
  infoPageAutoPassId, infoPageAutoPassRefusalLines, infoPageAutoPassRefusals, isInfoPageAutoPassId, type InfoPageNavReading,
} from "../../shared/src/infoPageAutoPass";
import type { VerifiedInfoPage } from "../../shared/src/types";
import { dialogsLeftToPerson, leaveDialogsToPerson, readUnlessDialog } from "./personDialogs";

export type BackstopRule = "filing-url" | "dismisser-window" | "enter-window" | "review-lockdown";

/** #344 round 5 — THE USE IS RESERVED AT ADMISSION: asked (and awaited) the moment the backstop would
 *  let a verified page's ONE request through 4(b) — the backend re-reads the verification's limits
 *  and writes the use in one transaction (backend infoPages.reserveInfoPagePassUse). Returns the
 *  refusals; empty = reserved. A refusal, a throw, or no reservation at all holds the request exactly
 *  as on main. */
export type InfoPageReserve = (entryId: string, where: string, meta?: InfoPageReserveMeta) => ReadonlyArray<string> | Promise<ReadonlyArray<string>>;
/** What the backstop read of a PERSON'S verified page at its admission, carried with the reservation
 *  (#279 x #294, B2): the page's SWITCH KEY (infoPageSwitchKey — the automatic pass's off-switch
 *  key), so a wait or a withdrawal of that pass also holds / switches off the automatic pass for the
 *  same page. Evidence for a hold only, never authority. */
export interface InfoPageReserveMeta { switchKey?: string }
/** The refusal when the run has no way to reserve a use (fail closed: held as on main). */
export const INFO_PAGE_NO_RESERVATION = "a use of this verified page cannot be reserved on this run (no reservation given)";
/** #279 x #294: the automatic pass's refusal on the page a person's verified page led to. */
export const INFO_PAGE_AUTO_NOT_ON_NEXT_INFO = "the page a person's verified information page led to: only a person's verification of this page passes it, never the automatic pass";

/** #279 — one AUTOMATIC pass, as handed to the backend at the admission (hashes and names only). */
export interface InfoPageAutoPassRecord {
  /** "auto:" + the page's SWITCH KEY (infoPageSwitchKey). */
  passId: string;
  /** The page's SWITCH KEY (place + shape, no body text, no labels, no names, no values): what the
   *  off switch, "never twice" and the ledger grouping are keyed on. */
  identitySha256: string;
  /** The page's EXACT identity at this load, text included (what the admitted request was checked
   *  against). */
  exactSha256: string;
  origin: string;
  path: string;
  controlLabel: string;
  /** origin + path the admitted request went to. */
  where: string;
}

/** #279 — what a caller hands openInfoPagePass so an information page with NOTHING TO SEND may be
 *  passed with no person (shared/src/infoPageAutoPass.ts — the one predicate; conditions 1-6 and the
 *  cap are read by the backstop itself, fresh, at the click). Absent = no automatic pass, ever. */
export interface InfoPageAutoOptions {
  /** Domains recorded PERSON-VERIFIED as the authority's own (condition 6). */
  verifiedAuthorityHosts: ReadonlyArray<string>;
  /** Condition 6: the address(es) this learn entered the authority's portal on (its portal URL). */
  entryUrls: ReadonlyArray<string>;
  /** Page SWITCH KEYS whose automatic pass is switched off (also asked server-side at
   *  `reserve`). */
  switchedOff: ReadonlyArray<string>;
  /** Condition 8, PER JOB: automatic passes earlier attempts of this job already made (a headed retry
   *  carries them — it never gets a fresh allowance). Not a finite number = refused. */
  priorInARow: number;
  /** …and the SWITCH KEYS of the pages they passed (never passed twice in one job). Not an array = refused. */
  priorPassed: ReadonlyArray<string>;
  /** Condition 5, read by the backend FOR THE AUTOMATIC PASS ONLY (round 3, D + B): this project's
   *  prior progress on this portal WITHOUT a person's "allow once more", and the SHARED SESSION
   *  (another project of the same client that got past the entry on the same portal host in the last
   *  24 hours without a recorded filing). Every reason refuses; not an array = refused. */
  priorProgress: ReadonlyArray<string>;
  /** Asked (and awaited) at the admission: the backend checks the off switch again and records the
   *  pass. Returns the refusals; empty = recorded. A refusal, a throw or a malformed answer holds
   *  the request exactly as before. */
  reserve: (p: InfoPageAutoPassRecord) => ReadonlyArray<string> | Promise<ReadonlyArray<string>>;
}

/** #279 — what the page after an information page's click read as:
 *  "form"   positive evidence of an unfiled application form (as before: the proof hold is armed);
 *  "filed"  FILED EVIDENCE (infoPageAfterClickFiledEvidence) — the run stops, the incident is
 *           audited, a person's verification is withdrawn / the automatic pass is switched off;
 *  "other"  simply another page (no form, no filed evidence): after an AUTOMATIC pass nothing is
 *           switched off, the proof hold stays armed and that page's own forward click is judged
 *           afresh; after a PERSON'S pass it is #294's next-information page (`nextInfoPage`: the pass
 *           waits for a person) or, otherwise, a stop the learner reports as an incident (withdrawn);
 *  "unread" the page could not be read: the run stops (sticky lock) and the learner reports an
 *           incident (fail closed). */
export type InfoPageAfterClickOutcome = "form" | "filed" | "other" | "unread";

/** What openInfoPagePass answered (#344). `candidateWatch`: no verified page matched, and nothing
 *  else refused but (#366) at most the project's history on this portal — the backstop watches this
 *  page's held forward request so the run can record it for a person to verify. */
export interface InfoPagePassOpen {
  opened: boolean;
  entryId?: string;
  refusals: string[];
  candidateWatch: boolean;
  /** With a candidate watch only (the page is held exactly as on main): the verified pages at this
   *  page's origin + path it did not match — each an INCIDENT (proposal §4, before the click) the
   *  run reports and the backend acts on (audited, withdrawn). */
  drifted?: Array<{ entryId: string; why: string[]; where: string }>;
  /** Refused, but the page IS a verified page reached by its verified steps (not yet passed on this
   *  run): which one. The learner reports it when only the project's prior progress refused (round
   *  2: a person may allow the pass once more for that project). Never authority for anything. */
  heldVerifiedEntryId?: string;
  /** #279: conditions 1-6 and the cap all held, so the page is passed (or needs no pass) with no
   *  person. With `opened`: the slot is the automatic one. Without: the backstop would not have
   *  held this page's forward request anyway (nothing opened, nothing recorded). */
  automatic?: boolean;
  /** #279: an automatic pass was asked for and refused — each failed condition, for a person. */
  autoRefusals?: string[];
}

/** An unverified information page, captured when the watch opened — BEFORE the click (#344,
 *  amendment pin 2) — and, once the backstop held its forward request, what that request carried
 *  (`observed`; null when nothing was held: the person cannot verify such a candidate). The
 *  material is in memory only: the caller builds its scrubbed evidence and drops it. */
export interface InfoPageCandidateTake {
  digest: InfoPageDigest;
  prefix: InfoPagePrefixStep[];
  observed: InfoPageObservedRequest | null;
  material: InfoPageIdentityMaterial;
}

export interface BackstopAbort {
  rule: BackstopRule;
  method: string;
  /** origin + pathname only. */
  where: string;
  /** What was in flight (the window's reason), or the filing-URL rule's reason. */
  why: string;
  resourceType: string;
  /** #333: the requesting page saw a person's own input (watchHumanInput) within HUMAN_INPUT_MS —
   *  the held request was most likely their click, not the page acting by itself. */
  humanInput?: boolean;
  /** #333: …and that input came BEFORE the hand-over (or there was none): "your click was held back,
   *  click again" is true of it — of a click the ARMED watch saw. A click before the watch listened
   *  leaves an abort with no humanInput at all, and the run refuses the hand-over and fails by name
   *  (Helm Should-fix 3). A flagged abort after the hand-over is the person's own payment. */
  beforeHandOver?: boolean;
  /** #358: a REDIRECT the backstop refused to follow. `where` is the Location; the request to `from`
   *  (origin + path) REACHED the portal, which answered `status`; `hop` counts the redirects. */
  redirect?: { from: string; status: number; hop: number };
  /** #333 round 4: when it was held (Date.now()) — "a stopping abort AFTER the person's click" is read
   *  against it. Set on every abort the backstop records; optional so a record built elsewhere (a
   *  test's literal) still types. */
  at?: number;
}

/** #333 — a request a person's own input let through after the hand-over (FilingBackstop.humanRequests).
 *  The stamps (round 4) are optional so a record built elsewhere still types; the backstop sets every
 *  one. */
export interface BackstopHumanRequest {
  /** origin + pathname only. */
  where: string;
  /** A main-frame document request (a form submission or a navigation) of the requesting page. */
  document: boolean;
  /** How many aborts had been recorded before it (aborts after it are the page the click led to). */
  abortsBefore: number;
  /** When it went (Date.now(), as the backstop let it through). */
  at?: number;
  /** Its HTTP method (upper case; "?" when unreadable). A GET navigation is never evidence of a filing. */
  method?: string;
  /** Chromium's resource type ("document", "fetch", "xhr", "ping" for a beacon…). */
  resourceType?: string;
  /** The page that sent it (a Playwright Page; null when unreadable) — compared by identity only,
   *  never serialised (it is circular). */
  page?: unknown;
}

/** A redirect hop being judged (#358): which hop, what answered it, and the own-write / drain
 *  exemption and the person's verdict its first leg had (a hop is judged after that window may have
 *  closed). */
interface RedirectHop {
  hop: number; from: string; status: number; ownWrite: boolean; drain: boolean;
  /** #333 × #370: the FIRST leg's person verdict, carried — never recomputed at the hop. A person's
   *  submit answered 307 five seconds later is still theirs; the portal's own save that hops to a
   *  filing URL just after a touch is still not. Payment (rule 1) is checked before it is read. */
  human: boolean;
}

export interface FilingBackstop {
  readonly aborts: BackstopAbort[];
  /** Open a window in which every state-changing request is aborted. Returns its closer. */
  openWindow(rule: "dismisser-window" | "enter-window", why: string): () => void;
  /** THE approved final submit only: open ONE slot, bound to the clicked page, that lets ONE
   *  state-changing request through — a FILING url, and past the review lockdown — within `ms`.
   *  Payment never, and never telemetry: only the clicked page's main-frame navigation (its form
   *  submission) or a fetch/XHR to the clicked page's own origin takes the slot — a beacon (ping)
   *  or a request to another origin meets the ordinary rules. The slot closes when that request goes, when the clicked page's main frame
   *  starts a navigation of its own (a GET: the click's own request was not state-changing, so
   *  there is nothing to admit) or loads a new document, or when `ms` runs out. Every later
   *  state-changing request (a page script's second POST, the completion page's on-load POST)
   *  meets the ordinary rules. While the slot is open a native confirm()/alert/beforeunload on the
   *  clicked page whose text speaks of no payment is ACCEPTED; a prompt, or a payment-worded
   *  dialog, is dismissed and recorded. Outside a slot there is no dialog handler at all
   *  (Playwright dismisses every dialog, as before). */
  allowApprovedFiling(ms: number, opts?: { page?: unknown }): void;
  /** Is an approved slot open and unused right now? */
  approvedSlotOpen(): boolean;
  /** Close the approved slot now (the filing request has gone, or a caller is done with it). */
  closeApprovedSlot(): void;
  /** Where (origin + path) each request the approved window admitted went, in order. */
  readonly approvedRequests: string[];
  /** Each admitted request: was it a NAVIGATION of the clicked page (a form submission — the
   *  click's own request) or another state-changing request fired inside the approved window?
   *  `filing` (autosubmit-2 MF-S4): is it THE FILING — the clicked page's MAIN-frame navigation (its
   *  form submission), or a fetch / XHR to a filing-shaped endpoint (isFilingOrPaymentRequest)? A
   *  subframe navigation, or a fetch to any other URL, took the window but is not the filing. */
  readonly approvedAdmissions: Array<{ where: string; navigation: boolean; mainFrame: boolean; resourceType: string; filing: boolean }>;
  /** The clicked page navigated (a GET document request) while the slot was open: a request DID
   *  reach the server even though nothing state-changing was admitted. origin + path. */
  readonly approvedNavigations: string[];
  /** Every native dialog seen while a slot's dialog handler was installed, and what was done. */
  readonly approvedDialogs: Array<{ type: string; message: string; action: "accepted" | "dismissed"; why: string }>;
  /** THE RUN'S OWN WRITE is in flight on `page` (a recorded fill / select / check / upload of a
   *  value the run decided). Until the returned closer runs, a state-changing request from that
   *  page is that write's commit — a portal's per-field autosave — and is exempt from the review
   *  lockdown's LIVE reading only (rule 4b). Payment, the filing-URL rule, the dismisser/Enter
   *  windows and the run's sticky lock (4a) all still apply. */
  openOwnWrite(page: unknown, why: string): () => void;
  /** Where (origin + path) each request the own-write exemption let through on a terminal-reading
   *  page went, in order — reported by the run. */
  readonly ownWriteRequests: string[];
  /** Did the run write (openOwnWrite) on this page's CURRENT document — since its last load? */
  ownWriteSinceLoad(page: unknown): boolean;
  /** THE RUN'S OWN SAVE DRAIN (dryrun-0928 B3) on `page`: until the closer runs, a fetch / XHR from
   *  that page to its OWN origin passes the review lockdown's live reading (rule 4b) — the portal
   *  committing the answers the run wrote (PowerClerk batches them into one SaveChanges XHR ~5 s
   *  after the first change, long after a per-write window closed). A document request (a form
   *  submit — the shape of a page that files by itself), another origin, payment, the filing-URL
   *  rule, the dismisser/Enter windows and the sticky lock (4a) all still apply. drainOwnWrites
   *  opens it; nothing else should. */
  openDrain(page: unknown, why: string): () => void;
  /** Where (origin + path) each request the drain let through went, in order. */
  readonly drainRequests: string[];
  /** The run is at review: abort every state-changing request until dispose() hands the page to
   *  a person. Sticky. */
  lockReview(why: string): void;
  /** #333 — WATCH FOR A PERSON'S OWN INPUT: from now on a trusted pointerdown / mousedown /
   *  touchstart, or an Enter / Space keydown, in any frame of any page of the run's context is
   *  recorded against its page — by a watch in a CDP isolated world that the page's own scripts
   *  cannot reach or drive (Helm Should-fix 1; Chromium only). A page or frame that appears later is
   *  watched once its session is attached. Call it only once the run has made its LAST input on the
   *  page (the run's own clicks are trusted input too). false = no DevTools session (a double, a
   *  browser that gives none), or the run's page's world did not read back as listening: the
   *  hand-over then lets nothing through (fail closed). */
  watchHumanInput(): Promise<boolean>;
  /** #333 — THE HAND-OVER: the run is done acting on the page and gives it to a person. From here a
   *  request that follows that person's own input (watchHumanInput) passes the filing-URL rule and
   *  the review lockdown; nothing else changes. Payment (rule 1) is never lifted, and it stays blocked
   *  only for URLs rule 1 knows (PAY_FEE_URL): a processor it does not name passes in that window.
   *  false = disposed, or the input watch is not armed.
   *  #381: from here a native dialog on the window waits for the person (personDialogs
   *  leaveDialogsToPerson) — automation never answers one — and the person's own Yes / OK on it
   *  counts as their input, as their click does. */
  handOverToHuman(why: string): boolean;
  /** Has the run handed the page over (and not been disposed)? */
  handedOver(): boolean;
  /** #333 round 2 — did a person's own input reach `pg` (default: the run's page) at any time after
   *  the hand-over? Not time-limited (unlike the exemption): it tells "the person acted here" for
   *  the run's report, never lets anything through. `withinMs` (#333 round 4) asks instead whether
   *  that input was in the last `withinMs` ms: the replay stamps a submit sighting with it (a page
   *  script's el.click() on the submit comes with no input of the person's). */
  personActedSinceHandOver(pg?: unknown, withinMs?: number): boolean;
  /** #333 — THE FENCE: run `fn` (an input the run itself makes on `pg`: a click, a key press,
   *  typing) so the input watch never records it as a person's — while it is in flight, and only
   *  then: no grace after it (the trusted event and its binding report arrive before the Playwright
   *  call returns). Nested calls are counted. */
  withAutomationInput<T>(pg: unknown, fn: () => Promise<T>): Promise<T>;
  /** Each request a person's own input let through after the hand-over: where it went (origin +
   *  path), whether it was a main-frame document request (a form submission), how many aborts had
   *  been recorded before it (aborts after it are the page the person's click led to), and (round 4)
   *  when it went, its method, its resource type and the page that sent it. */
  readonly humanRequests: BackstopHumanRequest[];
  /** Aborts that stop the run: filing, payment, review lockdown. */
  stoppingAborts(): BackstopAbort[];
  /** #358: a 307 / 308 of a request this run let through is judged before Chromium follows it (the
   *  response pause joined, and covers the document the install page holds — #394). false when the
   *  page has no Chromium browser to pause (a double), or its already-loaded document could not be
   *  re-bound: its redirects are followed unjudged until it loads a new document. */
  readonly redirectsJudged: boolean;
  /** The same, for one page of the run's context (default: the install page). */
  redirectsJudgedOn(page?: unknown): boolean;
  /** #394: "" — or, when the response pause joined but a page open at install could not have its
   *  loaded document re-bound, the sentence a run puts in its warnings (never silent). */
  readonly redirectGuardNote: string;
  /** A HUMAN-VERIFIED INFORMATION PAGE (#344): read `page`'s identity fresh on `control` (a
   *  Playwright locator resolving to ONE element in the main frame) and ask infoPagePassRefusals.
   *  Passing, ONE slot opens: that page's main-frame document POST equal to the verified control's
   *  request passes rule 4(b) only, once, within 20 s. Refused only because no verified page
   *  matches, a WATCH opens instead: the held request is observed for takeInfoPageCandidate. Any
   *  other refusal opens nothing. Opening closes any earlier slot or watch. Round 5: the slot's
   *  request is let through only after `reserve` (awaited at that admission) reserved the use; with
   *  no `reserve` nothing opens. */
  openInfoPagePass(page: unknown, control: unknown, opts: { entries: ReadonlyArray<VerifiedInfoPage>; run: InfoPageRunState; reserve?: InfoPageReserve; auto?: InfoPageAutoOptions }): Promise<InfoPagePassOpen>;
  /** Close the info-page slot and watch now (the caller's click is over). */
  closeInfoPagePass(): void;
  /** AFTER A VERIFIED INFORMATION PAGE'S CLICK (proposal §4): read the page it led to (main frame)
   *  and ask infoPageAfterClickRefusals — it must show POSITIVE evidence of an unfiled application
   *  form (two empty plain fields in one form outside the page's chrome; not the review / terminal
   *  page; neither filed nor an error; no frame, no filing-worded control, no number the information
   *  page did not carry), twice, 1.2 s apart. Any refusal arms the sticky
   *  review lock (nothing more posts from here) and is the run's incident: it stops, the backend
   *  withdraws the pass, nothing is recorded as filed. */
  checkInfoPageAfterClick(page?: unknown): Promise<{ ok: boolean; refusals: string[]; outcome?: InfoPageAfterClickOutcome; filed?: string[]; nextInfoPage?: boolean; text?: string }>;
  /** PROOF OF PROGRESS (round 3): the learner recorded a fill / select / check bound to this job's
   *  own data on the page a verified click led to (infoPagePass.infoPageProofStepRefusals). Lifts the
   *  hold checkInfoPageAfterClick armed — only while the run is still on that page's document (state
   *  "pending"). true = proved (now or before); false = nothing to lift, or the run already left. */
  infoPageProofGiven(): boolean;
  /** "none" (no verified click passed), "pending" (held, on the page), "proved", or "left" (the page's
   *  document was left before the proof: the hold stays for the rest of the run). */
  infoPageProofState(): "none" | "pending" | "proved" | "left" | "continued" | "strayed" | "next_info";
  /** The unverified page whose forward request was held, once (then forgotten), or null. */
  takeInfoPageCandidate(): InfoPageCandidateTake | null;
  /** Each request the info-page slot admitted: exempted = it passed 4(b) only because of the
   *  pass (false: 4(b) would not have held it anyway). */
  readonly infoPageAdmissions: Array<{ entryId: string; where: string; exempted: boolean; automatic?: boolean }>;
  /** Each request that took the info-page slot and did NOT match (origin + path, why). */
  readonly infoPageRefusedRequests: Array<{ where: string; refusals: string[] }>;
  /** Let go: from its first line on, the handler lets every request that arrives through unjudged
   *  (none reaching it between `disposed` and the route coming off is aborted), then the route is
   *  removed. */
  dispose(): Promise<void>;
}

/** F3 (Helm's review of #349): why a slot's request is held when the run met a stopping abort after
 *  the slot opened. */
export const INFO_PAGE_STOPPING_ABORT_REFUSAL = "the run met a stopping abort (a filing, payment or form post was held) after the pass opened";

/** How long an opened information-page slot stays open, at most (#344). */
const INFO_PAGE_SLOT_MS = 20_000;
/** The fresh identity read must answer within this, or the pass is refused. */
const INFO_PAGE_IDENTITY_TIMEOUT_MS = 3_000;

/** The rules whose abort stops the run by name (a window abort is reported, and the run goes on:
 *  nothing was sent, and the dismissal / Enter was not a step of the recipe). */
//
// A REVIEW-LOCKDOWN ABORT STOPS THE RUN ONLY WHEN IT COULD HAVE BEEN A FILING: a document request (the
// review page submitting a form — the shape of a page that files by itself) or a filing- / payment-
// shaped URL. A background call the page's scripts make at review — a third-party tracker (live,
// Oregon ePermitting's CapConfirm: ec.walkme.com/event/tell, postEvent), the portal's own read-only
// page method (CapConfirm.aspx/DisplayRequiredLicenseProfessionalType), a keepalive — is STILL ABORTED
// (nothing reaches the server) and reported, but it does not fail a run that reached review: live run
// 3eaa1231 (Jules Testperson's building permit) was marked failed at the review page for exactly those.
// Operator ruling 2026-09-26: false stops on legitimate steps are bugs; the network block is the line.
export const isStoppingAbort = (a: BackstopAbort): boolean => a.rule === "filing-url"
  || (a.rule === "review-lockdown" && (/^document$/i.test(String(a.resourceType || "")) || isFilingOrPaymentRequest(a.method, a.where)));

const REGISTRY = new WeakMap<object, FilingBackstop>();

/** #333: how long after a person's own input a state-changing request is theirs. A click's form
 *  POST follows its pointerdown by well under a second; a confirm() answered first takes longer. */
const HUMAN_INPUT_MS = 4_000;
/** The binding the input watch reports through. It exists ONLY in the CDP isolated world
 *  HUMAN_INPUT_WORLD (Runtime.addBinding with executionContextName — Helm Should-fix 1), never on any
 *  frame's main-world global: a page script cannot find it by its prefix, read its name off
 *  Playwright's binding controller (the watch exposes nothing through Playwright), or call it from a
 *  cross-origin iframe; and a main world that wrapped addEventListener / patched
 *  getOwnPropertyDescriptor before the arm never sees the world's listener (the world registers
 *  through its own). No keys, no retry: there is nothing page-side to harvest. Still named per
 *  process (hardening only now: no page can reach it whatever its name). A SECOND BACKSTOP ON THE
 *  SAME PAGE (a later run in the same window) also hears an earlier run's world, whose listener
 *  outlives that run's detached session: the binding call reaches every session with that name
 *  active. It is still a trusted input on that page, so it is stamped, not filtered by context id. */
const HUMAN_INPUT_BINDING = `__solarBackstopHumanInput_${randomBytes(6).toString("hex")}`;
/** The isolated world the watch runs in (its name is the DevTools' own; no page can enter it). */
const HUMAN_INPUT_WORLD = "__solarBackstopHumanInput";
/** The watch, run in that world. A string, not a function: tsx's __name wrapper does not exist in
 *  the page. The binding takes exactly ONE string (a raw CDP binding throws on none, and this catch
 *  would swallow every click while the read-back still said armed). THE MARKER IS THE BOOLEAN true,
 *  TESTED AS SUCH (`=== true`, here and in the read-back; #333 step 19.1). A world shares no expando
 *  with the main world, so no page script can set it; but a Window's NAMED properties (an element
 *  with that id or name, a child frame with that name) are seen from every world, and a named
 *  property is an element or a window, never the boolean true. Tested by truthiness, a review page
 *  carrying `<div id="__solarBackstopHumanInputArmed">` made this script return before it added a
 *  listener while the read-back said armed: the person's own click was held (smoke A24). The
 *  assignment below makes an own property of this world's window, which shadows the named one. */
const HUMAN_INPUT_SCRIPT = `(() => { const w = window; if (w.__solarBackstopHumanInputArmed === true) return; w.__solarBackstopHumanInputArmed = true;
  const note = (e) => { if (!e || !e.isTrusted) return; if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    try { if (typeof w.${HUMAN_INPUT_BINDING} === "function") w.${HUMAN_INPUT_BINDING}(e.type); } catch (_) { /* the watch never breaks the page */ } };
  for (const t of ["pointerdown", "mousedown", "touchstart", "keydown"]) w.addEventListener(t, note, true); })();`;

/** `p`, or null once `ms` pass first (the timer is cleared either way). */
async function settleWithin<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([p, new Promise<null>((r) => { timer = setTimeout(() => r(null), ms); })]);
  } finally { if (timer) clearTimeout(timer); }
}

/** #333 — run one of the run's own inputs on `page` inside its backstop's fence (no backstop: as is). */
export async function withAutomationInput<T>(page: unknown, fn: () => Promise<T>): Promise<T> {
  const bs = backstopFor(page);
  return bs ? bs.withAutomationInput(page, fn) : fn();
}

/** The backstop installed on this page's run, or null (a page no run owns: human capture). */
export function backstopFor(page: unknown): FilingBackstop | null {
  if (!page || typeof page !== "object") return null;
  const own = REGISTRY.get(page as object);
  if (own) return own;
  // A TAB THE RUN ADOPTED (a popup the learner switches this.page to) shares the context the
  // backstop was installed on — its windows must still open, or the window rule is silently off.
  try {
    const ctx = typeof (page as { context?: unknown }).context === "function" ? (page as { context: () => unknown }).context() : null;
    return ctx && typeof ctx === "object" ? REGISTRY.get(ctx as object) ?? null : null;
  } catch { return null; }
}

const whereOf = (url: string): string => {
  try { const u = new URL(url); return `${u.origin}${u.pathname}`; } catch { return String(url || "").split(/[?#]/)[0].slice(0, 200); }
};

/** scheme://host:port of a URL; "" when it has none (unparseable, about:, data:). */
const originOf = (url: string): string => {
  try { const o = new URL(url).origin; return o && o !== "null" ? o : ""; } catch { return ""; }
};

/** Run `fn` inside a window on this page's backstop (if one is installed), closing it `graceMs`
 *  after `fn` settles — before the caller's next action. */
export async function withBackstopWindow<T>(page: unknown, rule: "dismisser-window" | "enter-window", why: string, fn: () => Promise<T>, graceMs = 600): Promise<T> {
  const bs = backstopFor(page);
  if (!bs) return fn();
  const close = bs.openWindow(rule, why);
  try {
    return await fn();
  } finally {
    await new Promise((r) => setTimeout(r, graceMs));
    close();
  }
}

/** Run the run's OWN recorded write `fn` with an own-write window open on this page's backstop (if
 *  one is installed). The window stays open `graceMs` after `fn` settles — a portal's autosave can
 *  be debounced past the write — but the caller is NOT held for it (a closer on a timer): a replay
 *  of forty fills pays nothing. The sticky lock (lockReview) is unaffected by an open window. */
export async function withOwnWriteWindow<T>(page: unknown, why: string, fn: () => Promise<T>, graceMs = 1500): Promise<T> {
  const bs = backstopFor(page);
  if (!bs) return fn();
  const close = bs.openOwnWrite(page, why);
  try {
    return await fn();
  } finally {
    const t = setTimeout(close, Math.max(0, graceMs));
    (t as { unref?: () => void }).unref?.();
  }
}

/**
 * IS THE PORTAL STILL SAVING WHAT THE RUN WROTE? — the one reading both adapters' drains ask
 * (dryrun-0928 B3). PowerClerk's own indicator ([data-test-role='project-save-state']) says
 * "Saving…" from the first unsaved change until its batched SaveChanges XHR returns; without it, a
 * visible element whose whole text is "Saving…". Deliberately NOT a spinner class: a persistent
 * spinner would hold every review page for the full budget and report answers "not saved" that
 * were. An unreadable page reads false (not saving) — the drain then ends; it never blocks a run.
 * The in-page callback is fully inline: tsx's __name wrapper does not exist in the browser.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function autosavePending(page: any): Promise<boolean> {
  if (!page || typeof page.evaluate !== "function") return false;
  try {
    return Boolean(await page.evaluate(() => {
      const state = document.querySelector("[data-test-role='project-save-state']");
      if (state) {
        // Saved (its own marker, or the word) = not pending; an EMPTY indicator says nothing either
        // way = not pending; any other state it prints ("Saving…", "Unsaved changes") = pending.
        if (state.querySelector("[data-test-role='save-state-saved']")) return false;
        const text = ((state as HTMLElement).innerText || state.textContent || "").trim();
        if (!text) return false;
        return /saving|unsaved|pending/i.test(text) || !/\bsaved\b/i.test(text);
      }
      const els = Array.from(document.querySelectorAll("span, div, small, p, label"));
      for (const el of els) {
        const t = (el.textContent || "").trim();
        if (!/^saving(\.{0,3}|…)?$/i.test(t)) continue;
        const r = (el as HTMLElement).getBoundingClientRect();
        const s = window.getComputedStyle(el as HTMLElement);
        if (r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none") return true;
      }
      return false;
    }));
  } catch { return false; }
}

export interface DrainOutcome {
  /** A drain window was opened (the run wrote on this page's current document). */
  drained: boolean;
  /** The portal still read as saving when the budget ran out — its save was NOT seen to finish. */
  stillSaving: boolean;
  waitedMs: number;
}

/**
 * NEVER LOCK OR HAND OVER A REVIEW PAGE WHILE THE RUN'S OWN SAVE IS PENDING (dryrun-0928 B3).
 *
 * On PowerClerk's last page the learn chose "No Aggregation", "No" and ticked the certification at
 * 16:13:11; PowerClerk batched them into ONE SaveChanges3 XHR at 16:13:16 — 5 s after the first
 * change — and the review lockdown aborted it: each write's own-write window had closed 1.5 s after
 * the write. The page was handed over reading "Saving…", and closing it lost the answers.
 *
 * So before the run locks the page (lockReview) or hands it to a person, it waits — while the
 * portal reads as saving (autosavePending), up to `budgetMs` — with a DRAIN open on the backstop:
 * a same-origin fetch / XHR from the page passes rule 4b; a document request (a form submit), any
 * other origin, a payment or a filing URL is still aborted (hard rule 1 unchanged). Only a page the
 * run WROTE on since its last load is drained. It ends after ~750 ms of "not saving". Returns what
 * it saw; stillSaving=true is the run's cue to say, by name, that the answers may not be saved.
 */
export async function drainOwnWrites(
  page: unknown,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  opts: { isSaving?: (page: any) => Promise<boolean>; budgetMs?: number; why?: string } = {},
): Promise<DrainOutcome> {
  const bs = backstopFor(page);
  if (!bs || !bs.ownWriteSinceLoad(page)) return { drained: false, stillSaving: false, waitedMs: 0 };
  const isSaving = opts.isSaving ?? autosavePending;
  // 12 s by default — above the ~5 s PowerClerk batch delay measured live. REVIEW_SAVE_DRAIN_MS
  // overrides it (a smoke's short budget; an operator with a slower portal).
  const envBudget = Number(process.env.REVIEW_SAVE_DRAIN_MS);
  const budget = Math.max(0, opts.budgetMs ?? (Number.isFinite(envBudget) && envBudget > 0 ? envBudget : 12_000));
  const close = bs.openDrain(page, opts.why ?? "the run's own answers still saving");
  const t0 = Date.now();
  let quiet = 0;
  try {
    while (Date.now() - t0 < budget) {
      // #381: after the hand-over an open dialog stalls the page read — the drain then reads "not
      // saving" and ends, never answering the dialog.
      const saving = await readUnlessDialog(page, () => isSaving(page), false).catch(() => false);
      quiet = saving ? 0 : quiet + 1;
      if (quiet >= 3) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    const stillSaving = await readUnlessDialog(page, () => isSaving(page), false).catch(() => false);
    return { drained: true, stillSaving, waitedMs: Date.now() - t0 };
  } finally {
    close();
  }
}

/** The one sentence a run adds when its drain ran out with the portal still saving (B3). */
export function unsavedAtReviewWarning(where: string): string {
  return `ANSWERS ON THE REVIEW PAGE MAY NOT BE SAVED: the portal still read "Saving…" when automation handed ${where} over — make sure the page shows it saved (touch a field again if it does not) before you verify and submit.`;
}

/**
 * THE PORTAL'S OWN CALLS THE REVIEW LOCKDOWN HELD BACK (dryrun-0928 B14). Both Accela runs aborted
 * CapConfirm.aspx/DisplayRequiredLicenseProfessionalType — the review page's own load-time
 * PageMethod (ASP.NET PageMethods always POST) — and the person got the page with no hint a
 * section may render incomplete. The abort is right (a word list exempting "Display*" calls is what
 * the backstop exists not to be); saying so is the fix. Only non-stopping review-lockdown aborts
 * (stopping ones already fail the run, named) whose ORIGIN is the review page's: a third-party
 * tracker (WalkMe) is not the portal's own and stays in the warnings only. origin + path only.
 */
export function portalOwnCallsBlockedAtReview(aborts: BackstopAbort[], reviewPageUrl: string): string[] {
  const home = originOf(reviewPageUrl);
  if (!home) return [];
  const out: string[] = [];
  for (const a of aborts) {
    if (a.rule !== "review-lockdown" || isStoppingAbort(a)) continue;
    if (originOf(a.where) !== home) continue;
    if (!out.includes(a.where)) out.push(a.where);
  }
  return out;
}

/** The hand-off line for those calls. `lastDocumentMethod` decides the advice: a page reached by
 *  GET can be reloaded; one rendered from a POST (or unknown) must not be — a reload re-sends the
 *  previous form — so the person goes back through the portal's own navigation instead. */
export function reviewBlockedCallsLine(paths: string[], lastDocumentMethod: string | null): string {
  if (!paths.length) return "";
  const shown = paths.slice(0, 3).map((p) => p.replace(/^https?:\/\/[^/]+/i, "")).join(", ");
  const advice = String(lastDocumentMethod ?? "").toUpperCase() === "GET"
    ? "reload the review page before you verify and submit"
    : "use the portal's own navigation back to the review step before you verify and submit (a reload could re-send the previous form)";
  return `While automation held this review page, the portal's own background request(s) ${shown}${paths.length > 3 ? `, +${paths.length - 3} more` : ""} were blocked — nothing was sent. A section that depends on them may render incomplete: ${advice}.`;
}

/** How long the lockdown waits for the requesting page to answer "are you terminal?". A page
 *  blocked in a SYNCHRONOUS XHR cannot answer until this handler lets that XHR go — the timeout
 *  breaks that wait. Unknown then falls back to the sticky lock (and the filing/payment rules,
 *  which need no page read). */
const TERMINAL_READ_TIMEOUT_MS = 1500;

/** Read the shared terminal-page predicate in a page's main frame: true / false, or null when it
 *  cannot be read (a navigating or blocked page). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function mainFrameIsTerminal(main: any): Promise<boolean | null> {
  if (!main || typeof main.evaluate !== "function") return null;
  const read = (async (): Promise<boolean | null> => {
    await main.evaluate(PORTAL_SAFETY_IN_PAGE_SOURCE).catch(() => null);
    const r = await main.evaluate((g: string) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const ps = (globalThis as any)[g];
      if (!ps || typeof ps.terminalPageInPage !== "function") return null;
      const t = ps.terminalPageInPage();
      return typeof t.terminal === "boolean" ? t.terminal : null;
    }, PORTAL_SAFETY_GLOBAL).catch(() => null);
    return typeof r === "boolean" ? r : null;
  })();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<null>((r) => { timer = setTimeout(() => r(null), TERMINAL_READ_TIMEOUT_MS); });
  try { return await Promise.race([read, timeout]); } finally { if (timer) clearTimeout(timer); }
}

/** THE BACKSTOP'S OWN FRESH IDENTITY READ (#344): the page's identity on exactly one control, in
 *  the main frame, within 3 s — never a caller's or a load-time reading. Any doubt refuses. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function readInfoPageIdentity(page: any, control: any): Promise<InfoPageIdentityReading> {
  const notOne: InfoPageIdentityReading = { ok: false, why: "the control is not one element in the main frame" };
  const read = (async (): Promise<InfoPageIdentityReading> => {
    if (!page || typeof page.mainFrame !== "function") return { ok: false, why: "the page cannot be read" };
    if (!control || typeof control.count !== "function" || typeof control.elementHandle !== "function") return notOne;
    const n = await control.count().catch(() => -1);
    if (n !== 1) return notOne;
    const handle = await control.elementHandle({ timeout: INFO_PAGE_IDENTITY_TIMEOUT_MS }).catch(() => null);
    if (!handle) return notOne;
    try {
      const frame = await handle.ownerFrame().catch(() => null);
      if (!frame || frame !== page.mainFrame()) return notOne;
      await frame.evaluate(PORTAL_SAFETY_IN_PAGE_SOURCE).catch(() => null);
      const r = await handle.evaluate((el: unknown, g: string) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ps = (globalThis as any)[g];
        return ps && typeof ps.infoPageIdentityInPage === "function" ? ps.infoPageIdentityInPage(el) : { ok: false, why: "the page has no identity reader" };
      }, PORTAL_SAFETY_GLOBAL).catch((e: unknown) => ({ ok: false, why: `the identity read failed (${String((e as { message?: string })?.message ?? e).slice(0, 80)})` }));
      return r && typeof r === "object" && typeof (r as { ok?: unknown }).ok === "boolean" ? r as InfoPageIdentityReading : { ok: false, why: "the identity read returned nothing" };
    } finally {
      await handle.dispose().catch(() => null);
    }
  })();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<InfoPageIdentityReading>((r) => { timer = setTimeout(() => r({ ok: false, why: "the identity read timed out" }), INFO_PAGE_IDENTITY_TIMEOUT_MS); });
  try { return await Promise.race([read, timeout]); } finally { if (timer) clearTimeout(timer); }
}

/** #279 — the forward control's own form, read fresh for the automatic pass (condition 4). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function readInfoPageNav(page: any, control: any): Promise<InfoPageNavReading> {
  const read = (async (): Promise<InfoPageNavReading> => {
    if (!page || typeof page.mainFrame !== "function" || !control || typeof control.evaluate !== "function") return { ok: false, why: "the control cannot be read" };
    await page.mainFrame().evaluate(PORTAL_SAFETY_IN_PAGE_SOURCE).catch(() => null);
    const r = await control.evaluate((el: unknown, g: string) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const ps = (globalThis as any)[g];
      return ps && typeof ps.infoPageNavControlsInPage === "function" ? ps.infoPageNavControlsInPage(el) : { ok: false, why: "the page has no form reader" };
    }, PORTAL_SAFETY_GLOBAL, { timeout: INFO_PAGE_IDENTITY_TIMEOUT_MS }).catch((e: unknown) => ({ ok: false, why: `the form read failed (${String((e as { message?: string })?.message ?? e).slice(0, 80)})` }));
    return r && typeof r === "object" && typeof (r as { ok?: unknown }).ok === "boolean" ? r as InfoPageNavReading : { ok: false, why: "the form read returned nothing" };
  })();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<InfoPageNavReading>((r) => { timer = setTimeout(() => r({ ok: false, why: "the form read timed out" }), INFO_PAGE_IDENTITY_TIMEOUT_MS + 500); });
  try { return await Promise.race([read, timeout]); } finally { if (timer) clearTimeout(timer); }
}

/** How long the page after a verified click may take to show its form (a SmartGuide step renders
 *  server-side; a few hundred ms of script is normal). Only "no form yet" / "no text yet" waits:
 *  a page that reads as filed, review, an error or carries a new number refuses at once. */
const INFO_PAGE_AFTER_CLICK_MS = 6_000;
/** A clean reading of the page after the click is confirmed by a second one this much later. */
const INFO_PAGE_AFTER_CLICK_CONFIRM_MS = 1_200;

/** One reading of the page a verified click led to, in its main frame, within 3 s (null = unread). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function readAfterClick(page: any): Promise<InfoPageAfterClickReading | null> {
  if (!page || typeof page.mainFrame !== "function") return null;
  const read = (async (): Promise<InfoPageAfterClickReading | null> => {
    const frame = page.mainFrame();
    await frame.evaluate(PORTAL_SAFETY_IN_PAGE_SOURCE).catch(() => null);
    const r = await frame.evaluate((g: string) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const ps = (globalThis as any)[g];
      return ps && typeof ps.infoPageAfterClickInPage === "function" ? ps.infoPageAfterClickInPage() : null;
    }, PORTAL_SAFETY_GLOBAL).catch(() => null);
    return r && typeof r === "object" ? r as InfoPageAfterClickReading : null;
  })();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<null>((r) => { timer = setTimeout(() => r(null), INFO_PAGE_IDENTITY_TIMEOUT_MS); });
  try { return await Promise.race([read, timeout]); } finally { if (timer) clearTimeout(timer); }
}

/** origin + path + every query [key, value] sorted: the page's exact address, for R5. */
const pageKeyOf = (url: string): string => {
  try {
    const u = new URL(url);
    const q = Array.from(u.searchParams.entries()).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    return JSON.stringify([u.origin, u.pathname, q]);
  } catch { return ""; }
};

/** The page a request came from (its frame's page), or null (a service-worker request). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function pageOfRequest(request: any): any {
  try {
    const frame = request.frame();
    return frame && typeof frame.page === "function" ? frame.page() : null;
  } catch { return null; }
}

// A REDIRECT IS A FRESH REQUEST (#358). An allowed POST handed on to the network and answered 307 /
// 308 is re-sent, body and all, to the Location by Chromium's network stack, and Playwright never
// routes that second leg ("the handler will only be called for the first url"), so payment, the
// filing-URL rule and the lockdown never saw where the data went. So one browser-level DevTools
// session (joinRedirectGuard) pauses every RESPONSE before Chromium acts on it. A paused 3xx that
// re-sends a state-changing request of a run (redirectKeepsMethod) is judged by that run's WHOLE
// handler as a fresh request to the Location, from the same page, frame and resource type — then
// Chromium follows it (Fetch.continueResponse) or the leg fails, named and stopping. Chromium keeps
// doing the follow, so cookies, HSTS, CSP, redirect modes, the body and the committed URL stay its
// own. A hop never takes the approved or the information-page slot, and keeps only the own-write or
// drain exemption its first leg had, and the person's verdict its first leg had (#333) — both for
// letting it through and for flagging its refusal; payment (rule 1) is still checked before either.
/** Method-keeping hops followed after the first request; one more is refused (stopping, named). */
export const MAX_REDIRECT_HOPS = 3;
/** Does a redirect with this status re-send `method` (and its body) to the Location? The Fetch
 *  standard: 307 / 308 always; 301 / 302 for anything but POST (a PUT / DELETE keeps its method);
 *  303 never (it becomes a GET, which the browser follows as an ordinary GET). */
export function redirectKeepsMethod(status: number, method: string): boolean {
  const m = String(method || "").toUpperCase();
  if (status === 307 || status === 308) return true;
  if (status === 301 || status === 302) return m !== "POST";
  return false;
}

/** The same request, as the hop to `url` the redirect asks for: same method, body, page, frame,
 *  navigation and resource type — only its URL is the Location's. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function asRedirectedTo(request: any, url: string): any {
  return new Proxy(request, {
    get(t, p) {
      if (p === "url") return () => url;
      const v = Reflect.get(t, p, t);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}

/** One paused response, as Fetch.requestPaused gives it at the response stage. */
interface PausedResponse {
  requestId: string;
  networkId?: string;
  request?: { url?: string; method?: string };
  responseStatusCode?: number;
  responseHeaders?: Array<{ name: string; value: string }>;
}
/** A run's answer for a paused response: null = not this run's request. */
type PausedJudge = (e: PausedResponse) => Promise<"continue" | "fail" | null>;
// ONE SESSION PER BROWSER, SHARED BY EVERY RUN ON IT (production opens a browser per run; the smokes
// share one across contexts). Each paused response is offered to each run's judge; a response no
// run owns continues untouched, at once.
//
// A DOCUMENT LOADED BEFORE THE GUARD JOINED (#394). The browser-level Fetch.enable binds the loaders
// of documents created AFTER it; it never re-binds a document that had already committed, so the
// fetch / XHR of a page the run was handed already loaded (the post-login page the learner walks
// without navigating, the correction reopen's landing page) was followed unjudged. A PAGE-target
// session's Fetch.enable does re-bind its frames' existing loaders (as page.route does for the
// first leg), so every page open when a run installs — and each of its out-of-process frames — gets
// one too. A response a document created after both sessions joined is paused TWICE (once per
// session, one after the other): it is judged once, and the other pause gets the same verdict
// (dedupe below). Never a reload or a re-navigation: a reload of a POST result can re-send it.
type Verdict = "continue" | "fail";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Cover = { session: any | null; outcome: "on" | "shared" | "failed" };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type GuardState = { ready: Promise<any | null>; judges: Set<PausedJudge>; closed: boolean; covers: Map<object | string, Promise<Cover>>; seen: Map<string, { verdicts: Promise<Verdict>[]; counts: Map<object, number>; at: number }> };
const GUARDS = new WeakMap<object, GuardState>();
const FETCH_RESPONSE_STAGE = { patterns: [{ urlPattern: "*", requestStage: "Response" }] };
/** One verdict for a paused response, from the first judge that owns it. */
async function judgeAll(judges: Set<PausedJudge>, e: PausedResponse): Promise<Verdict> {
  for (const j of [...judges]) {
    let verdict: Verdict | null = null;
    try { verdict = await j(e); } catch { verdict = "fail"; }
    if (verdict) return verdict;
  }
  return "continue";
}
/** The verdict for `session`'s pause of `e`. EVERY response is judged ONCE however many sessions
 *  pause it: the n-th pause of the same response (same network request, URL, status and
 *  Location) by one session takes the n-th verdict, so a 307 to itself still counts every hop.
 *  Not only redirects: judging a response consumes its request's leg, and a second judging of a
 *  200 took the leg of a CONCURRENT request with the same method and URL — whose 307 then found
 *  no leg and was followed unjudged (two quick autosaves to one endpoint; #394 skeptic). */
function verdictFor(g: GuardState, session: object, e: PausedResponse): Promise<Verdict> {
  const status = Number(e.responseStatusCode || 0);
  const location = String((e.responseHeaders || []).find((h) => /^location$/i.test(String(h?.name || "")))?.value || "");
  const net = String(e.networkId || "");
  if (!net) return judgeAll(g.judges, e);
  // Records are kept in creation order: drop the expired head (a second pause follows the first
  // by milliseconds; two minutes is far past any redirect chain).
  const now = Date.now();
  for (const [k, r] of g.seen) { if (now - r.at <= 120_000) break; g.seen.delete(k); }
  const key = `${net}\n${status}\n${String(e.request?.url || "")}\n${location}`;
  let rec = g.seen.get(key);
  if (!rec) { rec = { verdicts: [], counts: new Map(), at: now }; g.seen.set(key, rec); }
  const n = (rec.counts.get(session) ?? 0) + 1;
  rec.counts.set(session, n);
  if (n > rec.verdicts.length) rec.verdicts.push(judgeAll(g.judges, e));
  return rec.verdicts[n - 1];
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function pauseResponses(g: GuardState, session: any): void {
  session.on("Fetch.requestPaused", (e: PausedResponse) => {
    void (async () => {
      const verdict = await verdictFor(g, session, e).catch((): Verdict => "fail");
      if (verdict === "fail") await session.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => null);
      else await session.send("Fetch.continueResponse", { requestId: e.requestId }).catch(() => null);
    })();
  });
}
/** Re-bind `target`'s already-loaded documents (a page, or an out-of-process frame): "on" when its
 *  own response pause is on; "shared" for a frame that shares its parent's process (Playwright
 *  gives it no session of its own — its page's covers it); "failed" otherwise. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function coverTarget(g: GuardState, ctx: any, target: object): Promise<Cover["outcome"]> {
  let p = g.covers.get(target);
  if (!p) {
    p = (async (): Promise<Cover> => {
      const session = await ctx.newCDPSession(target);
      pauseResponses(g, session);
      await session.send("Fetch.enable", FETCH_RESPONSE_STAGE);
      return { session, outcome: "on" };
    })().catch((e: unknown): Cover => ({ session: null, outcome: /does not have a separate CDP session/i.test(String((e as Error)?.message ?? e)) ? "shared" : "failed" }));
    g.covers.set(target, p);
  }
  const { outcome } = await p;
  // A cover that did not take is tried again by the next run that joins (never inherited).
  if (outcome !== "on" && g.covers.get(target) === p) g.covers.delete(target);
  return outcome;
}
// A SERVICE WORKER ALREADY RUNNING AT JOIN (#405). Its own fetch (made on a page's behalf) is not a
// page's: it has no page target to re-bind, and the browser-level pause does not re-bind it either
// (#394 skeptic sw-pre: its 307 → /payment/charge was followed). Playwright gives a worker no CDP
// session of its own (newCDPSession takes a page or a frame), so the guard's browser-level session
// attaches to the worker's target itself — CDP's own session-in-session messaging
// (Target.attachToTarget, flatten false; Target.sendMessageToTarget / receivedMessageFromTarget) —
// and turns the same response pause on there. Its pauses go through the same verdictFor dedupe as
// every other session's, so a response the browser session pauses too is judged once. Never a
// reload, a restart or an unregistering of the portal's worker. A worker whose pause does not come
// on in time stays NAMED (the run's note), never silent. One started after the join is created
// under the browser-level pause and is judged.
const WORKER_REPLY_MS = 5000;
/** A CDP session to `targetId`, carried inside the browser-level `parent` session: the same
 *  on / off / send / detach surface pauseResponses and leave use on a Playwright CDPSession. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function attachThrough(parent: any, targetId: string): Promise<any> {
  const { sessionId } = (await parent.send("Target.attachToTarget", { targetId, flatten: false })) ?? {};
  if (!sessionId) throw new Error("no session id for the worker target");
  let nextId = 1;
  let gone = false;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const listeners = new Map<string, Set<(params: unknown) => void>>();
  const settleAll = (why: string): void => {
    gone = true;
    for (const [, p] of pending) { clearTimeout(p.timer); p.reject(new Error(why)); }
    pending.clear();
  };
  const onMessage = (e: { sessionId?: string; message?: string }): void => {
    if (e?.sessionId !== sessionId) return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let m: any;
    try { m = JSON.parse(String(e.message)); } catch { return; }
    if (typeof m?.id === "number") {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject(new Error(String(m.error.message || "protocol error")));
      else p.resolve(m.result ?? {});
      return;
    }
    if (typeof m?.method === "string") for (const fn of [...(listeners.get(m.method) ?? [])]) fn(m.params);
  };
  const onDetached = (e: { sessionId?: string }): void => { if (e?.sessionId === sessionId) unhook("the worker target is gone"); };
  const unhook = (why: string): void => {
    settleAll(why);
    try { parent.off?.("Target.receivedMessageFromTarget", onMessage); parent.off?.("Target.detachedFromTarget", onDetached); } catch { /* parent gone */ }
  };
  parent.on("Target.receivedMessageFromTarget", onMessage);
  parent.on("Target.detachedFromTarget", onDetached);
  return {
    on(method: string, fn: (params: unknown) => void) { const s = listeners.get(method) ?? new Set(); s.add(fn); listeners.set(method, s); },
    send(method: string, params: unknown = {}): Promise<unknown> {
      if (gone) return Promise.reject(new Error("the worker session is detached"));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`no answer to ${method} from the worker`)); }, WORKER_REPLY_MS);
        pending.set(id, { resolve, reject, timer });
        Promise.resolve(parent.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id, method, params }) })).catch((err: unknown) => {
          const p = pending.get(id);
          if (!p) return;
          pending.delete(id);
          clearTimeout(p.timer);
          p.reject(err instanceof Error ? err : new Error(String(err)));
        });
      });
    },
    async detach() {
      if (gone) return;
      unhook("detached");
      await Promise.resolve(parent.send("Target.detachFromTarget", { sessionId })).catch(() => null);
    },
  };
}
/** Turn the response pause on in an already-running service worker's target: "on" or "failed". */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function coverWorker(g: GuardState, parent: any, targetId: string): Promise<Cover["outcome"]> {
  const key = `service_worker:${targetId}`;
  let p = g.covers.get(key);
  if (!p) {
    p = (async (): Promise<Cover> => {
      const session = await attachThrough(parent, targetId);
      try {
        pauseResponses(g, session);
        await session.send("Fetch.enable", FETCH_RESPONSE_STAGE);
      } catch (e) { await session.detach().catch(() => null); throw e; }
      return { session, outcome: "on" };
    })().catch((): Cover => ({ session: null, outcome: "failed" }));
    g.covers.set(key, p);
  }
  const { outcome } = await p;
  if (outcome !== "on" && g.covers.get(key) === p) g.covers.delete(key);
  return outcome;
}
/** The service workers already running in `ctx` whose response pause could not be turned on (0
 *  when every one is covered). A worker is matched to its target by its script URL, within the
 *  run's browser context when a page's session can say which one that is. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function coverRunningWorkers(g: GuardState, parent: any, ctx: any, pages: any[]): Promise<number> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let workers: any[] = [];
  try { workers = ctx && typeof ctx.serviceWorkers === "function" ? ctx.serviceWorkers() : []; } catch { workers = []; }
  if (!workers.length) return 0;
  const urlOf = (w: unknown): string => { try { return String((w as { url: () => string }).url() || ""); } catch { return ""; } };
  // The run's browser context, read through a page's own (covered) session.
  let contextId = "";
  for (const pg of pages) {
    const c = await g.covers.get(pg);
    if (!c?.session) continue;
    try { contextId = String((await c.session.send("Target.getTargetInfo"))?.targetInfo?.browserContextId || ""); } catch { contextId = ""; }
    if (contextId) break;
  }
  const urls = new Set(workers.map(urlOf).filter(Boolean));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let infos: any[] = [];
  try { infos = (await parent.send("Target.getTargets"))?.targetInfos ?? []; } catch { infos = []; }
  const targets = (Array.isArray(infos) ? infos : []).filter((t) => t && t.type === "service_worker" && typeof t.targetId === "string"
    && (contextId ? t.browserContextId === contextId : urls.has(String(t.url || ""))));
  const on = new Set<string>();
  await Promise.all(targets.map(async (t) => { if ((await coverWorker(g, parent, t.targetId)) === "on") on.add(String(t.url || "")); }));
  return workers.filter((w) => { const u = urlOf(w); return !u || !on.has(u); }).length;
}
/** A joined run: `leave` when it is done; `uncovered` = the pages open at join whose documents
 *  could not be re-bound (their redirects are followed unjudged until they load a new document);
 *  `workers` = service workers already running at join whose own response pause could not be
 *  turned on (#405, above) — named, never silent. */
type GuardMembership = { leave: (settle?: <T>(p: Promise<T>) => Promise<T | null>) => Promise<void>; uncovered: Set<object>; workers: number };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function joinRedirectGuard(browser: any, judge: PausedJudge, ctx?: any): Promise<GuardMembership | null> {
  if (!browser || typeof browser !== "object" || typeof browser.newBrowserCDPSession !== "function") return null;
  let g = GUARDS.get(browser);
  if (!g) {
    const state: GuardState = { ready: Promise.resolve(null), judges: new Set(), closed: false, covers: new Map(), seen: new Map() };
    state.ready = (async () => {
      const session = await browser.newBrowserCDPSession();
      pauseResponses(state, session);
      await session.send("Fetch.enable", FETCH_RESPONSE_STAGE);
      return session;
    })().catch(() => null);
    g = state;
    GUARDS.set(browser, g);
  }
  const guard = g;
  const session = await guard.ready;
  if (!session) {
    if (GUARDS.get(browser) === guard) GUARDS.delete(browser);
    return null;
  }
  if (guard.closed) return joinRedirectGuard(browser, judge, ctx);
  guard.judges.add(judge);
  // Every page already open in the run's context, and every out-of-process frame of it.
  const uncovered = new Set<object>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pages: any[] = [];
  try { pages = ctx && typeof ctx.pages === "function" && typeof ctx.newCDPSession === "function" ? ctx.pages() : []; } catch { pages = []; }
  await Promise.all(pages.map(async (pg) => {
    if ((await coverTarget(guard, ctx, pg)) !== "on") { uncovered.add(pg); return; }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let frames: any[] = [];
    try { frames = pg.frames().filter((f: unknown) => f !== pg.mainFrame()); } catch { frames = []; }
    const outcomes = await Promise.all(frames.map((f) => coverTarget(guard, ctx, f)));
    if (outcomes.includes("failed")) uncovered.add(pg);
  }));
  if (ctx && typeof ctx.pages === "function" && typeof ctx.newCDPSession !== "function") {
    try { for (const pg of ctx.pages()) uncovered.add(pg); } catch { /* no pages */ }
  }
  const workers = await coverRunningWorkers(guard, session, ctx, pages).catch(() => {
    try { return ctx && typeof ctx.serviceWorkers === "function" ? ctx.serviceWorkers().length : 0; } catch { return 0; }
  });
  return {
    uncovered,
    workers,
    // `settle` (#381): how long each teardown command is waited for — by default to its end, as before.
    leave: async (settle = <T>(p: Promise<T>): Promise<T | null> => p) => {
      guard.judges.delete(judge);
      if (guard.judges.size || guard.closed) return;
      guard.closed = true;
      if (GUARDS.get(browser) === guard) GUARDS.delete(browser);
      const covers = [...guard.covers.values()];
      guard.covers.clear();
      // The browser session last: a worker's cover is carried inside it.
      for (const s of [...(await Promise.all(covers)).map((c) => c.session), session]) {
        if (!s) continue;
        await settle(Promise.resolve(s.send("Fetch.disable")).catch(() => null));
        await settle(Promise.resolve(s.detach()).catch(() => null));
      }
    },
  };
}

/** Install the backstop for one learn/replay run. null when the page cannot route (a unit-test
 *  double) — the word gates still run; nothing claims a backstop that is not there. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function installFilingBackstop(page: any, label = "run"): Promise<FilingBackstop | null> {
  if (!page || typeof page !== "object") return null;
  const existing = REGISTRY.get(page);
  if (existing) return existing;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let ctx: any = null;
  try { ctx = typeof page.context === "function" ? page.context() : null; } catch { ctx = null; }
  const target = ctx && typeof ctx.route === "function" && typeof ctx.unroute === "function" ? ctx
    : typeof page.route === "function" && typeof page.unroute === "function" ? page : null;
  if (!target) return null;

  const aborts: BackstopAbort[] = [];
  const windows = new Map<number, { rule: "dismisser-window" | "enter-window"; why: string }>();
  let nextWindow = 1;
  // ONE REQUEST PER APPROVED CLICK. The window used to admit EVERY non-payment state-changing
  // request for 20 s, so a page script's second POST fired in the approved click's window reached
  // the server as if a person had approved it too (portal-run-close 8, approvedFinalSubmit smoke
  // 'extraPost'). A named approval covers the click's own request and nothing else. KNOWN COST,
  // fail-closed: a script POST that fires BEFORE the click's own request takes the slot and the
  // filing itself is aborted (named, nothing filed).
  //
  // THE SLOT IS BOUND TO THE CLICK (portal-run-close-2 M4). It was consumed by ANY first
  // state-changing request, so when the click's own request was NOT state-changing (a form
  // method=GET to the completion page; a button setting location.href) the completion page's
  // on-load fetch(POST …/track/completed) took the slot, reached the server, and was reported as
  // "the approved click's request" (skeptic getSubmit / jsNav). Now the slot admits a request
  // only from the CLICKED page (any of its frames), and closes as soon as that page's main frame
  // starts a GET navigation or loads a new document — the click's navigation is over, and
  // whatever the next document posts is not what the person approved. Deliberately NOT
  // framenavigated: Playwright fires it on pushState, and an SPA that pushes state and then
  // posts the filing would lose its slot (a new false stop on a legitimate filing).
  type Slot = { page: unknown; until: number; open: boolean; timer: ReturnType<typeof setTimeout> | null; detach: () => void };
  let slot: Slot | null = null;
  const approvedRequests: string[] = [];
  const approvedAdmissions: Array<{ where: string; navigation: boolean; mainFrame: boolean; resourceType: string; filing: boolean }> = [];
  const approvedNavigations: string[] = [];
  const approvedDialogs: Array<{ type: string; message: string; action: "accepted" | "dismissed"; why: string }> = [];
  const slotLive = (): boolean => !!slot && slot.open && Date.now() < slot.until;
  const closeSlot = (): void => {
    const s = slot;
    if (!s) return;
    s.open = false;
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    s.detach();
  };
  // TELEMETRY NEVER TAKES THE SLOT (autosubmit-close MF-B). The slot went to the FIRST
  // state-changing request from the clicked page, and a GA4-style navigator.sendBeacon in the
  // form's onsubmit, a cross-origin beacon, or a fetch(keepalive) to an analytics host in the
  // Submit's onclick all fire BEFORE the form's own POST: the beacon took the approval, the filing
  // was then aborted, nothing filed — and the run said the approved request went
  // (finalSubmitRequestSent true, the backend would have recorded the filing). The slot now admits
  // only what can be the click's filing:
  //   - the clicked page's own MAIN-FRAME NAVIGATION (its form submission), whatever the host — a
  //     form's action may live on another host, and a beacon or fetch is never a navigation;
  //   - a fetch / XHR (or a subframe navigation) to the clicked page's OWN ORIGIN — an SPA's
  //     filing call (extraSpa, confirmThenSpa);
  //   - never a ping (sendBeacon, <a ping>), whatever its origin.
  // Anything else meets the ordinary rules as if no slot were open — at review that is the sticky
  // lock, so a beacon is ABORTED (reported after the approved click as "aborted N other
  // state-changing request(s)", never a stop, never "the approved request").
  // RESIDUAL, named: a SAME-origin fetch({keepalive}) / fetch({mode:'no-cors'}) is not visible to
  // a route handler (Chromium sends no sec-fetch-mode to it and the resource type is "fetch"),
  // so one fired before the filing would still take the slot — fail-closed: the filing is then
  // aborted by the filing-URL rule / lockdown and the run reports the admitted URL, not a filing.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const slotAdmits = (request: any, pg: any, url: string, resourceType: string, navigation: boolean): boolean => {
    if (resourceType === "ping") return false;
    let mainFrame = false;
    try { mainFrame = !!pg && typeof pg.mainFrame === "function" && request.frame() === pg.mainFrame(); } catch { mainFrame = false; }
    if (navigation && mainFrame) return true;
    // The clicked page's origin, read now (a pushState keeps it; a navigation away closed the slot).
    // Unreadable -> not admitted (fail-closed: the filing is aborted, named, nothing claims it went).
    let pageUrl = "";
    try { pageUrl = pg && typeof pg.url === "function" ? String(pg.url() || "") : ""; } catch { pageUrl = ""; }
    const origin = originOf(url);
    return origin !== "" && origin === originOf(pageUrl);
  };
  // THE RUN'S OWN WRITES in flight (openOwnWrite), each bound to the page it writes on.
  const ownWrites = new Map<number, { page: unknown; why: string }>();
  let nextOwnWrite = 1;
  const ownWriteRequests: string[] = [];
  // WHEN the run last wrote on a page, and when that page last loaded a document: "the run wrote on
  // this document" is lastOwnWriteAt > lastLoadAt (a write on an earlier page is not this page's save).
  const lastOwnWriteAt = new WeakMap<object, number>();
  const lastLoadAt = new WeakMap<object, number>();
  // THE OWN-SAVE DRAINS (openDrain), each bound to the page whose save it lets finish.
  const drains = new Map<number, { page: unknown; why: string }>();
  let nextDrain = 1;
  const drainRequests: string[] = [];
  let locked = "";
  let disposed = false;
  // #333 — THE HAND-OVER. When each page last saw a person's own input (watchHumanInput), and when
  // the run handed the page over (0 = not yet).
  const humanInputAt = new WeakMap<object, number>();
  let humanWatchArmed = false;
  let handedOverAt = 0;
  const humanRequests: BackstopHumanRequest[] = [];
  // AN INPUT COVERS ONLY THE DOCUMENT THAT SAW IT (Helm Should-fix 2): when each page's main frame
  // last asked for a new document (request time, stamped at the handler's top; never on a hop).
  // `navBefore` is the stamp BEFORE the request being judged — strict `t > navBefore`, so an input
  // and a navigation in the same millisecond read as not covered (held, the safe side).
  const mainFrameNavAt = new WeakMap<object, number>();
  const recentHumanInput = (pg: unknown, navBefore = 0): boolean => {
    if (!pg || typeof pg !== "object") return false;
    const t = humanInputAt.get(pg as object) ?? 0;
    return t > 0 && t > navBefore && Date.now() - t <= HUMAN_INPUT_MS;
  };
  // A PERSON'S INPUT THAT COUNTS for the hand-over: on this page and this document, AFTER the
  // hand-over (an input just before it is never carried over), and recent.
  const humanInputSinceHandOver = (pg: unknown, navBefore = 0): boolean => {
    if (!pg || typeof pg !== "object" || !handedOverAt) return false;
    const t = humanInputAt.get(pg as object) ?? 0;
    return t > handedOverAt && t > navBefore && Date.now() - t <= HUMAN_INPUT_MS;
  };
  // THE FENCE (#333): per page, how many of the run's own inputs are in flight. Fenced only while one
  // is in flight — no grace after it (Helm Should-fix 6: a grace ate a person's click 432 ms after
  // the run's last tick, and every fenced report measured arrived in flight).
  const automationDepth = new WeakMap<object, number>();
  const automationFenced = (pg: object): boolean => (automationDepth.get(pg) ?? 0) > 0;
  // #333 Helm Should-fix 1 — THE INPUT WATCH LIVES IN A CDP ISOLATED WORLD. Its own DevTools session
  // per page of the context, and per OUT-OF-PROCESS frame (a cross-site iframe in a headed window),
  // carries the binding (exposed only to HUMAN_INPUT_WORLD), the watch for every new document, and
  // the watch in an isolated world of each frame already loaded. Never the redirect guard's sessions
  // (#404): no domain is enabled or disabled on those here, and none of them is detached here.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type HumanWorld = { session: any; rootWorld: number; frames: Promise<void> };
  /** Per page / out-of-process frame: its session, the context id of its ROOT frame's world, and its
   *  in-process child frames' worlds (settled when every one is made or has failed). */
  const humanWorlds = new Map<object, Promise<HumanWorld | null>>();
  /** Every session the watch opened (dispose detaches them, after the route comes off). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const humanSessions = new Set<any>();
  /** Per page: its out-of-process frames' arms, as first asked (watchHumanInput waits on them, bounded). */
  const humanFramesArmed = new WeakMap<object, Promise<void>>();
  /** Per frame: the re-ask in flight (one at a time, so a burst of navigations opens one session). */
  const humanFrameAsks = new WeakMap<object, Promise<void>>();
  /** An arm was asked for: from now on a page that opens (a popup) is armed too. */
  let humanArming = false;
  /** A person's own input reached `pg` — never one the run itself is making (the fence). */
  const noteHumanInput = (pg: unknown): void => {
    if (!disposed && pg && typeof pg === "object" && !automationFenced(pg as object)) humanInputAt.set(pg as object, Date.now());
  };
  /** Open the watch's world on `target` — a page, or an out-of-process frame of the page `owner` —
   *  and report its input against `owner`. null = not armed: no session (newCDPSession throws for a
   *  frame that shares its page's process, or a closed target), or the ROOT frame's world could not
   *  be made. Returned as soon as the ROOT frame's world is made; the target's in-process child frames
   *  are armed concurrently after it (`frames`). A child frame's world failing never fails the target
   *  (a navigating frame; a third-party tracker's, as Oregon ePermitting's walkme frame at review). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const openHumanWorld = async (target: any, owner: unknown): Promise<HumanWorld | null> => {
    const session = await ctx.newCDPSession(target);
    if (disposed) { await session.detach().catch(() => null); return null; }
    humanSessions.add(session);
    try {
      session.on("Runtime.bindingCalled", (e: { name?: string }) => { if (e && e.name === HUMAN_INPUT_BINDING) noteHumanInput(owner); });
      // #381 — THE PERSON'S ANSWER TO A NATIVE DIALOG IS THEIR INPUT. A confirm() the portal asks after
      // the person's Submit is answered in the browser's own dialog, which no page script — and no
      // isolated-world listener — sees; the form posts only after that answer, often more than
      // HUMAN_INPUT_MS after the click. Only an ACCEPTED dialog (result true: Yes / OK), only after
      // the hand-over, and only on a window whose dialogs are left to the person — there nothing else
      // can accept one (automation never answers a dialog, and Playwright's own auto-answer, which
      // accepts a beforeunload, is off while that window's listener is on). A page script cannot open
      // and accept a dialog itself. A Cancel (result false) sends nothing and is not counted.
      session.on("Page.javascriptDialogClosed", (e: { result?: boolean }) => {
        if (e && e.result === true && handedOverAt > 0 && dialogsLeftToPerson(owner)) noteHumanInput(owner);
      });
      // Playwright's own order for a binding with a script: Runtime first (a context created after
      // addBinding gets the binding only while Runtime is enabled on the session), and Page enabled
      // before the script for new documents (no new document runs it otherwise).
      await session.send("Runtime.enable");
      await session.send("Runtime.addBinding", { name: HUMAN_INPUT_BINDING, executionContextName: HUMAN_INPUT_WORLD });
      await session.send("Page.enable");
      await session.send("Page.addScriptToEvaluateOnNewDocument", { source: HUMAN_INPUT_SCRIPT, worldName: HUMAN_INPUT_WORLD });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const tree: any = (await session.send("Page.getFrameTree"))?.frameTree;
      const inWorld = async (frameId: string): Promise<number> => {
        const made = await session.send("Page.createIsolatedWorld", { frameId, worldName: HUMAN_INPUT_WORLD });
        const contextId = Number(made?.executionContextId);
        await session.send("Runtime.evaluate", { expression: HUMAN_INPUT_SCRIPT, contextId });
        return contextId;
      };
      const rootWorld = await inWorld(String(tree?.frame?.id ?? ""));
      if (disposed) throw new Error("disposed while arming");
      // The target's other frames in its own process (a frame out of process is not in this tree):
      // AFTER the root's world is made, and all at once (#333 step 19.2) — one after another, a page
      // with many iframes spent the read budget before its root's world was returned, and the
      // hand-over refused the person's own submit. Each in its own catch, so a child never fails the
      // target; the caller waits for `frames` within the budget, never for "armed".
      const children: string[] = [];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const walk = (n: any): void => { for (const c of Array.isArray(n?.childFrames) ? n.childFrames : []) { children.push(String(c?.frame?.id ?? "")); walk(c); } };
      walk(tree);
      const frames = Promise.allSettled(children.map((id) => inWorld(id).catch(() => null))).then(() => undefined);
      return { session, rootWorld, frames };
    } catch {
      humanSessions.delete(session);
      await session.detach().catch(() => null);
      return null;
    }
  };
  /** A non-main frame of `pg`: give it a session of its own if it is out of process. Asked when the
   *  page is armed and again each time the frame commits a navigation: a frame that went out of
   *  process gets its session; one whose session still answers keeps it (its script for new
   *  documents covers the frame's next document — a cross-site hop within out-of-process frames
   *  keeps its target); one whose session died (it came back into its page's process) is covered by
   *  the page's session again. newCDPSession's "does not have a separate CDP session" throw is the
   *  branch selector, as for the redirect guard's covers (#404). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const armFrameWorld = (f: any, pg: unknown): Promise<void> => {
    const ask = async (): Promise<void> => {
      if (disposed) return;
      const held = humanWorlds.get(f);
      if (held) {
        const w = await held;
        if (w && await w.session.send("Page.getFrameTree").then(() => true, () => false)) return;
        if (humanWorlds.get(f) === held) humanWorlds.delete(f);
        if (w) { humanSessions.delete(w.session); await w.session.detach().catch(() => null); }
      }
      if (disposed) return;
      const p = openHumanWorld(f, pg).catch(() => null);
      humanWorlds.set(f, p);
      const w = await p;
      if (!w) { if (humanWorlds.get(f) === p) humanWorlds.delete(f); return; }
      // The frame's own in-process children, armed concurrently after its root (openHumanWorld).
      await w.frames;
    };
    const next = (humanFrameAsks.get(f) ?? Promise.resolve()).then(ask, ask).catch(() => undefined);
    humanFrameAsks.set(f, next);
    return next;
  };
  /** Arm `pg` (a page of the run's context), once: its own session and root frame's world first (all
   *  that "armed" waits on), then — concurrently — its in-process child frames' worlds and each
   *  out-of-process frame of it, and from then on each frame navigation re-asks. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const armPageWorld = (pg: any): Promise<HumanWorld | null> => {
    const held = humanWorlds.get(pg);
    if (held) return held;
    const p = openHumanWorld(pg, pg).catch(() => null);
    humanWorlds.set(pg, p);
    humanFramesArmed.set(pg, p.then(async (w) => {
      if (!w) { if (humanWorlds.get(pg) === p) humanWorlds.delete(pg); return; }
      if (disposed) return;
      if (typeof pg.on === "function" && typeof pg.off === "function") {
        const onFrame = (f: unknown): void => { try { if (f !== pg.mainFrame()) void armFrameWorld(f, pg); } catch { /* page gone */ } };
        pg.on("framenavigated", onFrame);
        unwatch.push(() => { try { pg.off("framenavigated", onFrame); } catch { /* page gone */ } });
      }
      let frames: unknown[] = [];
      try { frames = pg.frames().filter((f: unknown) => f !== pg.mainFrame()); } catch { frames = []; }
      await Promise.all([w.frames, ...frames.map((f) => armFrameWorld(f, pg))]);
    }).catch(() => undefined));
    return p;
  };
  // #344 — THE INFORMATION-PAGE PASS. Run-wide facts its predicate asks (the run wrote through an
  // own-write window; an approved final-submit slot was ever opened), its ONE slot, its candidate
  // watch, and what each admitted. Every closer below also closes these.
  let everWrote = false;
  let approvedEverOpened = false;
  type InfoAuto = { record: Omit<InfoPageAutoPassRecord, "where">; reserve: InfoPageAutoOptions["reserve"]; entryUrls: string[] };
  type InfoSlot = { page: unknown; entryId: string; expected: InfoPageExpectedRequest; pageKey: string; beforeTokens: string[]; beforeAck: string[]; beforeText: string; reserve: InfoPageReserve; auto: InfoAuto | null; switchKey: string; until: number; open: boolean; timer: ReturnType<typeof setTimeout> | null; detach: () => void };
  let infoSlot: InfoSlot | null = null;
  // #279 — ONE REQUEST ONLY WHILE A PASS IS IN FLIGHT: from the moment a slot opens until its admission
  // has armed the proof hold (bounded in time), no OTHER state-changing request from that page passes
  // on a live reading. A page script's fetch fired with the form submit raced the navigation: judged
  // live while the next document was loading, it read as "not terminal" and reached the server (a
  // real-Chromium replay smoke caught it). Cleared on the page leaving by GET, on an unconsumed slot
  // closing, at the admission (the proof hold then holds everything), or when `until` passes.
  let infoInFlight: { page: unknown; until: number; consumed: boolean } | null = null;
  type InfoWatch = { page: unknown; capture: InfoPageCandidateTake; until: number; open: boolean; timer: ReturnType<typeof setTimeout> | null; detach: () => void };
  let infoWatch: InfoWatch | null = null;
  let infoCandidate: InfoPageCandidateTake | null = null;
  // The information page whose ONE request was admitted last, with its own number-shaped tokens: what
  // checkInfoPageAfterClick compares the next page against (a token only the next page has is new).
  let infoAfterBaseline: (InfoPageAfterClickBaseline & { entryId: string }) | null = null;
  const infoPageAdmissions: Array<{ entryId: string; where: string; exempted: boolean; automatic?: boolean }> = [];
  // #279: automatic passes made in a row on this run (condition 8; the learner adds what earlier
  // attempts of the same job made). Only the job's own data entered on a form page (the proof) ends the
  // row — a person's pass does not.
  let autoInARow = 0;
  const infoPageRefusedRequests: Array<{ where: string; refusals: string[] }> = [];
  const admittedEntryIds: string[] = [];
  // PROOF OF PROGRESS (round 3): armed when the page a verified click led to passed the after-click
  // reading; until the learner proves it entered this job's own data there, nothing state-changing
  // but the run's own writes passes (the hold in the handler, rule 3b).
  // #279 "next_info": the page after read as ANOTHER information page (infoPageAfterClickIsNextInformationPage):
  // nothing state-changing leaves it but that page's OWN verified pass (4b); its held forward request
  // is observed for a person to verify. The verification just used is kept (not an incident).
  let infoProof: { page: unknown; entryId: string; state: "pending" | "proved" | "left" | "continued" | "strayed" | "next_info"; checked: boolean } | null = null;
  // Q4 — SAME INTERVIEW: the origin + path the admitted verified request went to (whereOf). Once the
  // proof is given, the one way off the page it led to is that interview's own form posting back there.
  let infoProofEndpoint = "";
  // #279: the proof hold is pending on a page an AUTOMATIC pass led to that never read as a form (the
  // after-check's "other": another information page). Only then may the chain go on — a person's
  // verified pass is never chained, and a page that read as a form must take the job's data first.
  const autoProofPending = (): boolean => !!infoProof && infoProof.state === "pending" && isInfoPageAutoPassId(infoProof.entryId) && !infoProof.checked;
  const ownWriteOn =(pg: unknown): boolean => !!pg && [...ownWrites.values()].some((w) => w.page === pg);
  const infoSlotLive = (): boolean => !!infoSlot && infoSlot.open && Date.now() < infoSlot.until;
  const infoWatchLive = (): boolean => !!infoWatch && infoWatch.open && Date.now() < infoWatch.until;
  const closeInfoSlot = (): void => {
    const s = infoSlot;
    if (!s) return;
    s.open = false;
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    s.detach();
    infoSlot = null;
  };
  const closeInfoWatch = (): void => {
    const w = infoWatch;
    if (!w) return;
    w.open = false;
    if (w.timer) clearTimeout(w.timer);
    w.timer = null;
    w.detach();
    infoWatch = null;
  };
  const closeInfo = (): void => { closeInfoSlot(); closeInfoWatch(); };
  /** Close on the page's next document, and on a timer. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const bindInfoClosers = (pg: any, onClose: () => void): { detach: () => void; timer: ReturnType<typeof setTimeout> } => {
    const detachers: Array<() => void> = [];
    if (pg && typeof pg.on === "function" && typeof pg.off === "function") {
      const onLoad = (): void => onClose();
      pg.on("domcontentloaded", onLoad);
      detachers.push(() => { try { pg.off("domcontentloaded", onLoad); } catch { /* page gone */ } });
    }
    const timer = setTimeout(onClose, INFO_PAGE_SLOT_MS);
    (timer as { unref?: () => void }).unref?.();
    return { detach: () => { for (const d of detachers.splice(0)) d(); }, timer };
  };
  // A NAVIGATION REQUEST (a form POST) CANNOT BE ASKED LIVE: evaluating the page it is navigating
  // waits for that navigation, which waits for this handler — every Accela postback stalled the
  // full read timeout (measured: 9 postbacks x 1.5 s on the Accela replica). So each page's
  // classification is also read on every load and on every live read, and a navigation request
  // is judged by the page's last reading. A server-rendered page's review text is there at load;
  // an SPA's posts are fetch/XHR, which are read live.
  const lastReading = new WeakMap<object, boolean>();
  // #394: the pages open at install whose loaded document the redirect guard could not re-bind,
  // and the service workers already running then whose own response pause could not be turned on
  // (#405; sticky for the run: the worker that was running is not known to be gone when a new one
  // starts).
  const uncoveredPages = new Set<object>();
  let preInstallWorkers = 0;
  const unwatch: Array<() => void> = [];
  const watched = new WeakSet<object>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const refresh = (pg: any): void => {
    if (disposed || !pg || typeof pg.mainFrame !== "function") return;
    void mainFrameIsTerminal(pg.mainFrame()).then((v) => { if (typeof v === "boolean") lastReading.set(pg, v); }).catch(() => null);
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const watch = (pg: any): void => {
    if (!pg || typeof pg !== "object" || watched.has(pg) || typeof pg.on !== "function") return;
    watched.add(pg);
    const onLoad = (): void => refresh(pg);
    // A new document on this page: the run's writes on the previous one are not this one's to save;
    // and it was created under the browser-level response pause, so its redirects are judged (#394).
    const onDocument = (): void => { lastLoadAt.set(pg, Date.now()); uncoveredPages.delete(pg); };
    pg.on("domcontentloaded", onDocument);
    pg.on("domcontentloaded", onLoad);
    pg.on("load", onLoad);
    unwatch.push(() => { try { pg.off("domcontentloaded", onDocument); pg.off("domcontentloaded", onLoad); pg.off("load", onLoad); } catch { /* page gone */ } });
    refresh(pg);
    // #333: a page that opens once the input watch was asked for (a popup) is watched too — none of
    // its input counts until its session is attached (the residual, stated in the header).
    if (humanArming && !disposed) void armPageWorld(pg);
  };
  try {
    if (ctx && typeof ctx.pages === "function" && typeof ctx.on === "function") {
      for (const p of ctx.pages()) watch(p);
      const onPage = (p: unknown): void => watch(p);
      ctx.on("page", onPage);
      unwatch.push(() => { try { ctx.off("page", onPage); } catch { /* context gone */ } });
    } else watch(page);
  } catch { /* no events (a double): live reads only */ }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  // THE RUN'S OWN REQUESTS THAT WENT (#358): each state-changing request the handler let through,
  // keyed by method + URL, until its response pauses at the response stage (judgePaused) — with the
  // own-write / drain exemption it had when it was judged.
  const sentLegs: Array<{ key: string; request: any; hop: number; from: string; ownWrite: boolean; drain: boolean; human: boolean; at: number }> = [];
  const legKey = (method: string, url: string): string => `${String(method || "").toUpperCase()} ${String(url || "").split("#")[0]}`;
  const drainOn = (pg: unknown): boolean => !!pg && [...drains.values()].some((d) => d.page === pg);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  // `human`: the handler's verdict on THIS pass (#333) — recorded with the first leg so a hop inherits it.
  // Only the handler's final pass passes it; a leg let through by an exemption (own write, drain,
  // information page) went by that exemption, never by the person's verdict.
  const letThrough = async (route: any, request: any, via: RedirectHop | null, human = false): Promise<void> => {
    if (!via) {
      try {
        const pg = pageOfRequest(request);
        const now = Date.now();
        for (let i = sentLegs.length - 1; i >= 0; i--) if (now - sentLegs[i].at > 600_000) sentLegs.splice(i, 1);
        sentLegs.push({ key: legKey(request.method(), request.url()), request, hop: 0, from: "", ownWrite: ownWriteOn(pg), drain: drainOn(pg), human, at: now });
      } catch { /* unreadable: its redirect cannot be judged as this run's (it continues, as on main) */ }
    }
    await route.fallback().catch(() => null);
  };
  // `via`: a redirect's Location, judged as a fresh request (#358, judgePaused). A hop never takes the
  // approved or the information-page slot, and its own-write / drain exemption and the person's
  // verdict (#333) are its first leg's.
  const handler = async (route: any, request: any, via: RedirectHop | null = null): Promise<void> => {
    // A DISPOSED BACKSTOP JUDGES NOTHING (#333, Helm Blocking 1): dispose sets `disposed` first and
    // takes the route off last, and in that gap the person's verdict already reads false: their
    // filing to a filing URL was aborted by the run that had just let go of the page. Now a request
    // arriving between `disposed` and the route coming off is let through UNJUDGED — a payment URL
    // included — exactly as every request is once the route is off: the moment main lets everything
    // through starts a few ms sooner (dispose's first line, not its last). The other shape Helm named
    // (keep judging until unroute, lifting nothing) would keep rule 1 on in that gap. A hop in the gap
    // is followed (judgePaused returns null).
    if (disposed) { await route.fallback().catch(() => null); return; }
    let method = "";
    let url = "";
    try { method = String(request.method() || "").toUpperCase(); url = String(request.url() || ""); } catch { /* unreadable: fall through as not-GET */ }
    // THE DOCUMENT BOUNDARY (Helm Should-fix 2): read the stamp BEFORE this request, THEN stamp if it
    // is the page's main-frame navigation — in that order, or the person's own form POST (itself a
    // navigation) would be judged against its own stamp and refused. Synchronous, ahead of any await,
    // so concurrent requests read the stamps in arrival order. A hop is never stamped (asRedirectedTo
    // keeps isNavigationRequest()); its verdict and abort flag are its first leg's (`via`).
    let navBefore = 0;
    if (!via) {
      try {
        const pg = pageOfRequest(request);
        if (pg && typeof pg === "object") {
          navBefore = mainFrameNavAt.get(pg) ?? 0;
          if (request.isNavigationRequest() && request.frame() === pg.mainFrame()) mainFrameNavAt.set(pg, Date.now());
        }
      } catch { /* unreadable: judged against the stamp read so far */ }
    }
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
      // #279 — AN AUTOMATIC INFORMATION-PAGE SLOT ADMITS ONE POST (the predicate refuses any page whose
      // form is not sent by POST), so a MAIN-FRAME GET of the slot's own page while that slot is open
      // is never its request: a page script that turned the forward click into `location.href = …`
      // (a receipt, a finalize URL). Held — the only GET this backstop ever holds — unless it goes to
      // the address the run entered the portal on. The slot closes (the click's effect was that
      // navigation); the run reports the incident (infoPageClickWatch). Only adds a hold.
      if (method === "GET" && !via && infoSlot && infoSlot.auto && infoSlotLive()) {
        let hold = false;
        try {
          const pg = pageOfRequest(request);
          const bare = String(url || "").split("#")[0];
          hold = !!request.isNavigationRequest() && !!pg && pg === infoSlot.page && request.frame() === pg.mainFrame()
            && !infoSlot.auto.entryUrls.includes(bare);
        } catch { hold = false; }
        if (hold) {
          const heldPage = infoSlot.page;
          closeInfoSlot();
          if (infoInFlight && infoInFlight.page === heldPage) infoInFlight = null;
          const why = `an information page's automatic pass is open, and its page navigated by GET to ${whereOf(url)} — not the one POST the pass admits (${label})`;
          infoPageRefusedRequests.push({ where: whereOf(url), refusals: [why] });
          let rt = "";
          try { rt = String(request.resourceType() || ""); } catch { rt = "document"; }
          aborts.push({ rule: "review-lockdown", method, where: whereOf(url), why, resourceType: rt || "document", at: Date.now() });
          await route.abort("blockedbyclient").catch(() => null);
          return;
        }
      }
      // The clicked page's main frame navigating by GET ends the approved click's slot: its own
      // request was that navigation (nothing state-changing to admit), and the next document's
      // posts are not the click's. The navigation itself reached the server — recorded.
      if (method === "GET" && slotLive()) {
        try {
          const pg = pageOfRequest(request);
          if (request.isNavigationRequest() && pg && pg === slot!.page && request.frame() === pg.mainFrame()) {
            approvedNavigations.push(whereOf(url));
            closeSlot();
          }
        } catch { /* unreadable: the slot keeps its other closers */ }
      }
      // ...and the information-page slot / watch (#344): the page is leaving by GET, so its one
      // state-changing request can no longer be the verified control's.
      if (method === "GET" && (infoSlot || infoWatch)) {
        try {
          const pg = pageOfRequest(request);
          if (request.isNavigationRequest() && pg && request.frame() === pg.mainFrame()) {
            if (infoSlot && pg === infoSlot.page) closeInfoSlot();
            if (infoWatch && pg === infoWatch.page) closeInfoWatch();
            if (infoInFlight && pg === infoInFlight.page) infoInFlight = null;
          }
        } catch { /* unreadable: the slot keeps its other closers */ }
      }
      // PROOF OF PROGRESS (round 3): the page a verified click led to navigating AWAY by GET before
      // the run proved it entered this job's data there — the proof can no longer be given on that
      // page (state "left"; the hold stays). The run's own write in flight on it (a cascading select
      // that reloads) is not leaving.
      if (method === "GET" && infoProof && infoProof.state === "pending" && infoProof.checked) {
        try {
          const pg = pageOfRequest(request);
          if (request.isNavigationRequest() && pg && pg === infoProof.page && request.frame() === pg.mainFrame() && !ownWriteOn(pg)) infoProof.state = "left";
        } catch { /* unreadable: the hold stays as it is */ }
      }
      await route.fallback().catch(() => null);
      return;
    }
    let resourceType = "";
    try { resourceType = String(request.resourceType() || ""); } catch { /* keep "" */ }
    const requestPage = pageOfRequest(request);
    const abort = async (rule: BackstopRule, why: string): Promise<void> => {
      // A refused hop's flag is its first leg's verdict too, never the input clock read when the 307
      // arrives: the person's own submit answered 307 → a payment URL after HUMAN_INPUT_MS is still
      // theirs (held, not the recipe's failure), and the run's own save refused at its hop just after
      // a touch is still the run's (it fails by name, as on main). A carried-true verdict's input came
      // after the hand-over by construction, so `beforeHandOver` falls out false for it.
      const heldInput = via ? via.human : recentHumanInput(requestPage, navBefore);
      const beforeHandOver = heldInput && (!handedOverAt || (humanInputAt.get(requestPage as object) ?? 0) <= handedOverAt);
      aborts.push({
        rule, method: method || "?", where: whereOf(url), why, resourceType,
        ...(heldInput ? { humanInput: true, ...(beforeHandOver ? { beforeHandOver: true } : {}) } : {}),
        ...(via ? { redirect: { from: via.from, status: via.status, hop: via.hop } } : {}),
        at: Date.now(),
      });
      await route.abort("blockedbyclient").catch(() => null);
    };
    // #333 — A PERSON'S OWN REQUEST AFTER THE HAND-OVER: the requesting page saw their input (the
    // watch is armed only after the run's last input, and the run makes none after the hand-over)
    // and no run action is in flight (a dismisser / Enter window). It passes the filing-URL rule and
    // the review lockdown below; payment and the windows still apply.
    // A REDIRECT HOP CARRIES ITS FIRST LEG'S VERDICT (#370 merge order): judged live, a person's submit
    // answered 307 more than HUMAN_INPUT_MS later would read as not theirs (their filing cut off),
    // and the portal's own save hopping to a filing URL just after a touch would read as theirs.
    const human = handedOverAt > 0 && !disposed && windows.size === 0 && (via ? via.human : humanInputSinceHandOver(requestPage, navBefore));
    // R0 — THE INFORMATION-PAGE SLOT IS CONSUMED by the FIRST request that could be the verified
    // control's (#344): the bound page's own main-frame document navigation. Matched or not, the
    // slot is gone, and consuming it changes no rule's outcome: the request meets payment, the
    // filing-URL rule, the windows and the sticky lock (4a) below exactly as on main, and only 4(b)
    // can be lifted — only when R2-R5 all hold (URL, media, ordered body, the page's address).
    let infoAdmit: { entryId: string; refusals: string[]; tokens: string[]; ack: string[]; text: string; reserve: InfoPageReserve; auto: InfoAuto | null; switchKey: string } | null = null;
    if (!via && infoSlotLive()) {
      const s = infoSlot!;
      const pg = pageOfRequest(request);
      let navigation = false;
      let mainFrame = false;
      try { navigation = !!request.isNavigationRequest(); } catch { navigation = false; }
      try { mainFrame = !!pg && typeof pg.mainFrame === "function" && request.frame() === pg.mainFrame(); } catch { mainFrame = false; }
      if (pg && pg === s.page && navigation && mainFrame && /^document$/i.test(resourceType)) {
        closeInfoSlot();
        // Until this request's admission arms the proof hold, the page's other requests stay held.
        infoInFlight = { page: pg, until: Date.now() + 10_000, consumed: true };
        let contentType = "";
        try {
          const h = typeof request.allHeaders === "function" ? await request.allHeaders() : request.headers();
          contentType = String((h && (h["content-type"] ?? h["Content-Type"])) || "");
        } catch { contentType = ""; }
        let buf: Buffer | null = null;
        try { buf = request.postDataBuffer(); } catch { buf = null; }
        const observed = infoPageObservedRequest(method || "?", url, contentType, buf);
        const refusals = infoPageRequestRefusals(s.expected, observed);
        let pageUrl = "";
        try { pageUrl = String(pg.url() || ""); } catch { pageUrl = ""; }
        if (!pageUrl || pageKeyOf(pageUrl) !== s.pageKey) refusals.push("the page's address is not the one whose identity was read");
        // F3 (Helm's review of #349): a STOPPING abort since the slot opened — a page script tried to
        // file, pay or post a form while the run was between the open and the click — means the run is
        // stopping: the slot it opened is no longer good for anything (asked here, at consumption).
        if (aborts.some(isStoppingAbort)) refusals.push(INFO_PAGE_STOPPING_ABORT_REFUSAL);
        infoAdmit ={ entryId: s.entryId, refusals, tokens: s.beforeTokens, ack: s.beforeAck, text: s.beforeText, reserve: s.reserve, auto: s.auto, switchKey: s.switchKey };
        if (refusals.length) infoPageRefusedRequests.push({ where: whereOf(url), refusals });
      }
    }
    // THE ADMISSION of an information page's ONE request (a person's verified page, #344; or a page
    // with nothing to send, #279) — asked only where a hold would otherwise abort it (4b, and the
    // proof hold 3b for the next page of a chain). ROUND 5 — RESERVED HERE: the verification's limits
    // (30 days, 10 projects, a skewed clock, still on record) — or, for an automatic pass, the off
    // switch — are checked again and the use written in one backend transaction before anything is
    // let through. A refusal, a throw or a malformed answer returns false: the caller aborts exactly
    // as on main, its reason named.
    const admitInfo = async (): Promise<boolean> => {
      const a = infoAdmit;
      if (!a || a.refusals.length) return false;
      let reserved: string[];
      try {
        const answer = a.auto ? await a.auto.reserve({ ...a.auto.record, where: whereOf(url) }) : await a.reserve(a.entryId, whereOf(url), a.switchKey ? { switchKey: a.switchKey } : {});
        reserved = Array.isArray(answer) ? answer.map((x) => String(x)) : ["the use could not be reserved (no answer)"];
      } catch (e) {
        reserved = [`the use could not be reserved (${String((e as { message?: string })?.message ?? e).slice(0, 80)})`];
      }
      // The await is the one place this handler yields with a slot's request in hand: a run that
      // locked or was disposed meanwhile is never let through (the use stays counted).
      if (!reserved.length && (locked || disposed)) reserved = ["the run locked while the use was being reserved"];
      // F3: …and one that met a stopping abort meanwhile (the use stays counted).
      if (!reserved.length && aborts.some(isStoppingAbort)) reserved = [INFO_PAGE_STOPPING_ABORT_REFUSAL];
      if (reserved.length) {
        a.refusals.push(...reserved);
        infoPageRefusedRequests.push({ where: whereOf(url), refusals: reserved });
        return false;
      }
      infoPageAdmissions.push({ entryId: a.entryId, where: whereOf(url), exempted: true, ...(a.auto ? { automatic: true } : {}) });
      admittedEntryIds.push(a.entryId);
      // A person's pass does not reset the automatic row (reviewer note): only the job's own data,
      // entered on a form page (the proof), ends it.
      if (a.auto) autoInARow += 1;
      infoAfterBaseline = { entryId: a.entryId, tokens: [...a.tokens], ack: [...a.ack], text: a.text };
      // F1 FIX: the proof hold (3b) is ARMED AT THE ADMISSION — the next document's own requests
      // are held from its first byte, not only after checkInfoPageAfterClick returns. (#279: armed
      // AGAIN by each page of a chain.)
      infoProof = { page: pageOfRequest(request), entryId: a.entryId, state: "pending", checked: false };
      infoProofEndpoint = whereOf(url);
      // The proof hold (3b) now holds every other request: the in-flight rule is no longer needed.
      infoInFlight = null;
      return true;
    };
    // AN UNVERIFIED INFORMATION PAGE'S HELD REQUEST, OBSERVED (#344): the watch the click opened
    // records what the page's forward control sent — method, URL hash, media, body hashes — so
    // the run can offer the page to a person. The caller's abort is unchanged.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const observeHeldForWatch = async (pg: any, navigation: boolean): Promise<void> => {
      if (!(infoWatchLive() && pg && pg === infoWatch!.page && navigation && /^document$/i.test(resourceType))) return;
      let mainFrame = false;
      try { mainFrame = typeof pg.mainFrame === "function" && request.frame() === pg.mainFrame(); } catch { mainFrame = false; }
      if (!mainFrame) return;
      const w = infoWatch!;
      let contentType = "";
      try {
        const h = typeof request.allHeaders === "function" ? await request.allHeaders() : request.headers();
        contentType = String((h && (h["content-type"] ?? h["Content-Type"])) || "");
      } catch { contentType = ""; }
      let buf: Buffer | null = null;
      try { buf = request.postDataBuffer(); } catch { buf = null; }
      if (!w.capture.observed) w.capture.observed = infoPageObservedRequest(method || "?", url, contentType, buf);
      closeInfoWatch();
    };
    // 1. PAYMENT: never, in any frame, any type, whatever was approved.
    if (isPayRequestUrl(url)) { await abort("filing-url", "a fee-payment endpoint — automation never pays"); return; }
    // The approved click's ONE request takes the slot (checked after the payment rule: a payment
    // never uses it) — and only a request from the clicked page that can BE the click's filing.
    let approved = false;
    if (!via && slotLive()) {
      const pg = pageOfRequest(request);
      let navigation = false;
      try { navigation = !!request.isNavigationRequest(); } catch { /* unknown: not a navigation */ }
      if ((!slot!.page || pg === slot!.page) && slotAdmits(request, pg, url, resourceType, navigation)) {
        approved = true;
        approvedRequests.push(whereOf(url));
        // WHAT TOOK THE SLOT IS NOT ALWAYS THE FILING (autosubmit-2 MF-S4). Admission is unchanged
        // (slotAdmits); the RECORD says whether the admitted request can be the filing: the clicked
        // page's main-frame navigation, or a fetch / XHR to a filing-shaped URL. A same-origin
        // fetch('/analytics') in the Submit's onclick, or a tracking form posted into a hidden
        // iframe, took the window, the form's filing POST was then aborted — and the run reported
        // "the approved click's request went" (finalSubmitRequestSent true).
        let mainFrame = false;
        try { mainFrame = !!pg && typeof pg.mainFrame === "function" && request.frame() === pg.mainFrame(); } catch { mainFrame = false; }
        // The URL's PATH decides (autosubmit-close-2 skeptic s4TrackQuery): server-side GTM's
        // "/gtm/collect?en=form_submit" is analytics whose query merely names the event.
        const filing = navigation ? mainFrame : isFilingOrPaymentRequest(method || "POST", url.split(/[?#]/)[0]);
        approvedAdmissions.push({ where: whereOf(url), navigation, mainFrame, resourceType, filing });
        closeSlot();
      }
    }
    // 2. FILING URL: only inside THE approved final submit's window.
    if (isFilingOrPaymentRequest(method || "POST", url) && !approved && !human) {
      await abort("filing-url", `a filing endpoint, and no named approval covers this request (${label})`);
      return;
    }
    // 3. WINDOW RULE: any state-changing request while a dismisser click / terminal Enter is in flight.
    const open = [...windows.values()];
    if (open.length) {
      const w = open[open.length - 1];
      await abort(w.rule, w.why);
      return;
    }
    // 3a. ONE REQUEST ONLY (#279): an information page's pass is in flight on the requesting page —
    // only its forward control's own request (the one that took the slot, `infoAdmit`) may go on to
    // the rules below; any other state-changing request from that page is held, never judged live
    // against a document that may already be the next one. Only adds a hold.
    if (!via && !approved && !infoAdmit && infoInFlight && requestPage && requestPage === infoInFlight.page) {
      if (Date.now() < infoInFlight.until) {
        await abort("review-lockdown", `ONE REQUEST ONLY — an information page's pass is in flight on this page: nothing but its forward control's own request leaves it until that request is admitted (${label})`);
        return;
      }
      infoInFlight = null;
    }
    // 3b. PROOF OF PROGRESS (#344 round 3): after a verified information page's click led to a page
    // that read as an unfiled form, NOTHING state-changing passes until the run has entered this
    // job's own data on that page (infoPageProofGiven) — but the run's own writes there: a background
    // (non-document) request such as a fetch / XHR in an open own-write window on the requesting page
    // (a fill's autosave), or a drain's same-origin fetch / XHR. A document request (a form submit: the
    // run or the page leaving it) or a filing URL held here stops the run (isStoppingAbort, as 4b's do); a background call is held and reported.
    // Never lifted by anything but the proof; the approved final-submit slot is never open on such a
    // run (it never opens after an information-page pass, and vice versa).
    // AUTOPOSTBACK (worker-local's V6_apb_else / V6_apb_change_else): the own-write window covers the
    // run's own BACKGROUND writes only (fetch / XHR — a field's autosave). A DOCUMENT request (resource
    // type document, or any navigation) in the window is the page posting a form — an ASP.NET
    // AutoPostBack's oninput / onchange "this.form.submit()" sends the receipt's form with the job's
    // street — never the write's own commit: it is judged exactly as with no window open (held here).
    // #279 NEXT INFORMATION PAGE: the page after read as another information page. Its OWN verified
    // pass (a slot that matched this request exactly) goes on to 4(b), which admits it and arms that
    // pass's own proof; an unverified page's forward request is OBSERVED for a person to verify (the
    // candidate watch) and held, as 3b holds everything else.
    // ONLY A PERSON'S VERIFICATION LEAVES IT (#279 auto pass x #294): this state is armed only after a
    // person's pass, and an automatic pass never extends a person's verification — openInfoPagePass
    // opens no automatic slot here, and an automatic slot that took this request anyway is held.
    if (!approved && infoProof && infoProof.state === "next_info") {
      const pg = pageOfRequest(request);
      let navigation = true;
      try { navigation = !!request.isNavigationRequest(); } catch { /* unknown: a navigation */ }
      // That page's OWN verified pass (its slot matched this exact request): admitted here, whatever
      // the page's terminal reading — the hold, not 4(b), is what held it.
      if (!via && infoAdmit && !infoAdmit.auto && await admitInfo()) {
        await letThrough(route, request, via);
        return;
      }
      if (!via) await observeHeldForWatch(pg, navigation);
      await abort("review-lockdown", `NEXT INFORMATION PAGE — the page a verified information page led to reads as another information page; nothing leaves it until a person verifies that page too (${label})`);
      return;
    }
    if (!approved && infoProof && infoProof.state !== "proved" && infoProof.state !== "continued" && infoProof.state !== "next_info") {
      const pg = pageOfRequest(request);
      let navigation = true;
      try { navigation = !!request.isNavigationRequest(); } catch { /* unknown: a navigation */ }
      const documentRequest = navigation || /^document$/i.test(resourceType);
      let ownWrite = !documentRequest && (via ? via.ownWrite : ownWriteOn(pg));
      if (!ownWrite && pg && !navigation && /^(xhr|fetch)$/i.test(resourceType) && (via ? via.drain : drainOn(pg))) {
        let pageUrl = "";
        try { pageUrl = typeof pg.url === "function" ? String(pg.url() || "") : ""; } catch { pageUrl = ""; }
        const origin = originOf(url);
        ownWrite = origin !== "" && origin === originOf(pageUrl);
      }
      if (!ownWrite) {
        // #279 — THE NEXT PAGE OF A CHAIN: the page the last pass led to is itself an information
        // page whose ONE forward request the slot took (a person verified it, or it has nothing to
        // send: conditions 1-6, read fresh at this click). It is admitted exactly as 4(b) would
        // admit it, and the proof hold is armed again on the page it leads to — the obligation to
        // enter this job's own data is CARRIED to the first form page, never dropped.
        // Only for a hold an AUTOMATIC pass armed, on a page that never read as a form (a person's
        // pass is never chained: after it, "another page" stops the run as on main), and only for an
        // automatic slot (conditions 1-6 read fresh at this page's click).
        if (!via && autoProofPending() && infoAdmit && infoAdmit.auto && infoAdmit.refusals.length === 0 && await admitInfo()) {
          await letThrough(route, request, via);
          return;
        }
        if (!via) await observeHeldForWatch(pg, navigation);
        await abort("review-lockdown", via
          ? `PROOF OF PROGRESS — the portal answered a request sent after ${isInfoPageAutoPassId(infoProof.entryId) ? "an automatically passed" : "a verified"} information page's click with a ${via.status} redirect (that request reached the portal); nothing follows it before this job's own data is entered on the page the click led to (${label})`
          : `PROOF OF PROGRESS — the page ${isInfoPageAutoPassId(infoProof.entryId) ? "an automatically passed" : "a verified"} information page led to has not taken this job's own data yet (${infoProof.state === "strayed" ? "it already tried to send it somewhere other than the interview's own form" : infoProof.state === "left" ? "the run left it first" : "nothing bound to the job was entered there"}), so nothing leaves it (${label})`);
        return;
      }
    }
    // 3c. SAME INTERVIEW (Q4, a POSITIVE rule — it reads no wording): once the proof is given, the ONE
    // state-changing way off the page the verified click led to (but the run's own writes, as in 3b)
    // is that page's own main-frame DOCUMENT request back to the endpoint the verified request went to
    // (origin + path): the interview continuing. A receipt's "start another request", "tell us more",
    // contact or list-filter form posts elsewhere — that is not the next step of THIS application, so
    // it stops the run (state "strayed": the learner reports the pass's incident). After the interview
    // continued, main's rules apply unchanged. As in 3b, the own-write window exempts only the run's
    // background writes: a document request in it is judged as with no window (only the main-frame
    // submit back to the verified origin + path continues; anything else is the stray).
    if (!approved && infoProof && infoProof.state === "proved") {
      const pg = pageOfRequest(request);
      let navigation = true;
      try { navigation = !!request.isNavigationRequest(); } catch { /* unknown: a navigation */ }
      const documentRequest = navigation || /^document$/i.test(resourceType);
      let ownWrite = !documentRequest && (via ? via.ownWrite : ownWriteOn(pg));
      if (!ownWrite && pg && !navigation && /^(xhr|fetch)$/i.test(resourceType) && (via ? via.drain : drainOn(pg))) {
        let pageUrl = "";
        try { pageUrl = typeof pg.url === "function" ? String(pg.url() || "") : ""; } catch { pageUrl = ""; }
        const origin = originOf(url);
        ownWrite = origin !== "" && origin === originOf(pageUrl);
      }
      if (!ownWrite) {
        let mainFrame = false;
        try { mainFrame = !!pg && pg === infoProof.page && request.frame() === pg.mainFrame(); } catch { mainFrame = false; }
        if (navigation && mainFrame && /^document$/i.test(resourceType) && infoProofEndpoint !== "" && whereOf(url) === infoProofEndpoint) infoProof.state = "continued";
        else {
          // A document request (a form leaving the page) or a filing URL is the stray that stops the
          // run; a background call is only held and reported, as in 3b.
          if (/^document$/i.test(resourceType) || isFilingOrPaymentRequest(method, url)) infoProof.state = "strayed";
          await abort("review-lockdown", `SAME INTERVIEW — the page ${isInfoPageAutoPassId(infoProof.entryId) ? "an automatically passed" : "a verified"} information page led to sent this request somewhere other than the interview's own form (${whereOf(url) === infoProofEndpoint ? "not the page's own document submit" : "another endpoint"}); it may be a receipt's form, so nothing leaves it (${label})`);
          return;
        }
      }
    }
    // 4. REVIEW-PAGE LOCKDOWN: the run locked it, or the requesting page reads as terminal now.
    if (!approved && !human) {
      if (locked) { await abort("review-lockdown", locked); return; }
      const pg = pageOfRequest(request);
      let navigation = true;
      try { navigation = !!request.isNavigationRequest(); } catch { /* unknown: treat as navigation (no live read) */ }
      let terminal: boolean | null = null;
      if (navigation) terminal = pg ? lastReading.get(pg) ?? null : null;
      else if (pg) {
        terminal = await mainFrameIsTerminal(pg.mainFrame());
        if (typeof terminal === "boolean") lastReading.set(pg, terminal);
      }
      if (terminal === true && !disposed) {
        // THE RUN'S OWN WRITE (autosubmit-close item 7): a recorded value written on a
        // terminal-reading page — PowerClerk's Terms checkbox at review, its per-field Autosave
        // POST — is that write's commit, not the page acting on its own. It passes; everything
        // else a terminal page posts is still aborted.
        const own = via ? via.ownWrite : !!pg && ownWriteOn(pg);
        if (own) {
          ownWriteRequests.push(whereOf(url));
          await letThrough(route, request, via);
          return;
        }
        // THE RUN'S OWN SAVE, STILL IN FLIGHT (dryrun-0928 B3): while drainOwnWrites holds the page, a
        // fetch / XHR to the page's OWN origin is the portal committing what the run wrote — never a
        // document request (a form submit), never another origin (a tracker), never a navigation.
        const drain = via ? via.drain : drainOn(pg);
        if (drain && !navigation && /^(xhr|fetch)$/i.test(resourceType)) {
          let pageUrl = "";
          try { pageUrl = typeof pg.url === "function" ? String(pg.url() || "") : ""; } catch { pageUrl = ""; }
          const origin = originOf(url);
          if (origin !== "" && origin === originOf(pageUrl)) {
            drainRequests.push(whereOf(url));
            await letThrough(route, request, via);
            return;
          }
        }
        // A HUMAN-VERIFIED INFORMATION PAGE'S ONE REQUEST (#344): the slot openInfoPagePass opened
        // (identity, prefix, run state and shape all held at the click) took this request and it
        // is exactly the verified control's. 4(b) only: everything above already applied.
        // ROUND 5 — RESERVED HERE, AT THE ADMISSION: the verification's limits (30 days, 10
        // projects, a skewed clock, still on record) are checked again and the use written in one
        // backend transaction before anything is let through. A refusal, a throw or a malformed
        // answer falls through to the abort below — the hold exactly as on main, its reason named.
        // (admitInfo, above — the same admission the proof hold 3b asks for a chain's next page.)
        if (await admitInfo()) {
          await letThrough(route, request, via);
          return;
        }
        // AN UNVERIFIED INFORMATION PAGE'S HELD REQUEST, OBSERVED (#344; observeHeldForWatch). The
        // abort below is unchanged.
        await observeHeldForWatch(pg, navigation);
        const passWhy = infoAdmit ? ` — the information-page pass did not cover it: ${infoAdmit.refusals.join("; ").slice(0, 200)}` : "";
        await abort("review-lockdown", `the page this request came from is the review/terminal page (${label})${passWhy}`);
        return;
      }
    }
    // The slot's request was not one 4(b) would have held: it passes as on main (recorded).
    if (infoAdmit && infoAdmit.refusals.length === 0) infoPageAdmissions.push({ entryId: infoAdmit.entryId, where: whereOf(url), exempted: false, ...(infoAdmit.auto ? { automatic: true } : {}) });
    // The person's request is recorded once, on its first leg: a hop is the same request going on.
    // Round 4: stamped with when it went, its method and resource type, and the page that sent it —
    // recorded on a request whose verdict is already decided (the stamps change no rule's outcome).
    if (human && !via) {
      let mainFrame = false;
      try { mainFrame = !!requestPage && typeof requestPage.mainFrame === "function" && request.frame() === requestPage.mainFrame(); } catch { mainFrame = false; }
      humanRequests.push({
        where: whereOf(url), document: mainFrame && /^document$/i.test(resourceType), abortsBefore: aborts.length,
        at: Date.now(), method: method || "?", resourceType, page: requestPage ?? null,
      });
    }
    await letThrough(route, request, via, human);
  };

  await target.route("**/*", handler);
  // THE RESPONSE STAGE (#358): a paused response of a request this run let through. A 3xx that
  // re-sends a state-changing request is judged by the handler as a fresh request to its Location
  // (asRedirectedTo, `via`): it passes (Chromium follows it) only where the handler would let that
  // request through. Every other response of the chain ends it and continues at once. A response
  // this run did not send is not its to judge (null). Matched by method + URL on the first pause,
  // then by the chain's network id (the same for every leg of one redirect chain).
  const chains = new Map<string, { request: any; hop: number; ownWrite: boolean; drain: boolean; human: boolean; at: number }>();
  const judgePaused: PausedJudge = async (e) => {
    if (disposed) return null;
    const method = String(e.request?.method || "").toUpperCase();
    const url = String(e.request?.url || "");
    const net = String(e.networkId || "");
    let chain = net ? chains.get(net) : undefined;
    if (!chain) {
      const i = sentLegs.findIndex((l) => l.key === legKey(method, url));
      if (i < 0) return null;
      const leg = sentLegs.splice(i, 1)[0];
      chain = { request: leg.request, hop: leg.hop, ownWrite: leg.ownWrite, drain: leg.drain, human: leg.human, at: leg.at };
    }
    if (net) chains.delete(net);
    const status = Number(e.responseStatusCode || 0);
    const location = String((e.responseHeaders || []).find((h) => /^location$/i.test(String(h?.name || "")))?.value || "");
    if (/^(GET|HEAD|OPTIONS)$/.test(method) || !redirectKeepsMethod(status, method) || !location) return "continue";
    const hop = chain.hop + 1;
    const from = whereOf(url);
    let resourceType = "";
    try { resourceType = String(chain.request.resourceType() || ""); } catch { resourceType = ""; }
    let next = "";
    try { next = new URL(location, url).href.split("#")[0]; } catch { next = ""; }
    const refuse = (where: string, why: string): "fail" => {
      aborts.push({ rule: "filing-url", method: method || "?", where, why, resourceType, redirect: { from, status, hop }, at: Date.now() });
      return "fail";
    };
    if (!/^https?:\/\//i.test(next)) {
      const scheme = /^([a-z][a-z0-9+.-]*:)/i.exec(next || location.trim());
      return refuse(next && scheme ? scheme[1].toLowerCase() : "(an unreadable Location)", `the Location cannot be judged (not an http(s) address) — not followed (${label})`);
    }
    if (hop > MAX_REDIRECT_HOPS) return refuse(whereOf(next), `more than ${MAX_REDIRECT_HOPS} redirects in a row — not followed (${label})`);
    // The handler answers with fallback() (let through) or abort(); anything else is a refusal.
    const outcome = { verdict: "fail" as "continue" | "fail" };
    const hopRoute = {
      fallback: async () => { outcome.verdict = "continue"; },
      abort: async () => { outcome.verdict = "fail"; },
    };
    await handler(hopRoute, asRedirectedTo(chain.request, next), { hop, from, status, ownWrite: chain.ownWrite, drain: chain.drain, human: chain.human });
    const verdict = outcome.verdict;
    if (verdict === "continue") {
      const now = Date.now();
      for (const [k, c] of chains) if (now - c.at > 600_000) chains.delete(k);
      if (net) chains.set(net, { ...chain, hop, at: now });
      else sentLegs.push({ key: legKey(method, next), request: chain.request, hop, from, ownWrite: chain.ownWrite, drain: chain.drain, human: chain.human, at: now });
    }
    return verdict;
  };
  // A request a route below this one answered, or that failed before any response, never pauses.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const forgetLeg = (r: any): void => { const i = sentLegs.findIndex((l) => l.request === r); if (i >= 0) sentLegs.splice(i, 1); };
  try {
    if (ctx && typeof ctx.on === "function") {
      ctx.on("requestfailed", forgetLeg);
      unwatch.push(() => { try { ctx.off("requestfailed", forgetLeg); } catch { /* context gone */ } });
    }
  } catch { /* no events (a double) */ }
  let leaveGuard: GuardMembership["leave"] | null = null;
  try {
    const browser = ctx && typeof ctx.browser === "function" ? ctx.browser() : null;
    const joined = await joinRedirectGuard(browser, judgePaused, ctx);
    if (joined) {
      leaveGuard = joined.leave;
      for (const p of joined.uncovered) uncoveredPages.add(p);
      preInstallWorkers = joined.workers;
    }
  } catch { leaveGuard = null; }
  const bs: FilingBackstop = {
    aborts,
    openWindow(rule, why) {
      closeInfo();
      const id = nextWindow++;
      windows.set(id, { rule, why: String(why || "").slice(0, 120) });
      return () => { windows.delete(id); };
    },
    approvedRequests,
    approvedAdmissions,
    approvedNavigations,
    approvedDialogs,
    allowApprovedFiling(ms: number, opts?: { page?: unknown }) {
      // Reset, never added: each approved click (the submit, a confirm dialog's OK) covers one.
      closeSlot();
      // A run that ever opened the approved final-submit door never passes an information page.
      approvedEverOpened = true;
      closeInfo();
      // #381: never after the hand-over — the slot's dialog handler is the one place automation answers
      // a dialog, and a handed-over window's dialogs are the person's (an approved run is never handed
      // over, so nothing that ran before changes).
      if (disposed || handedOverAt > 0) return;
      // Bound to the page the caller clicked on — by default the page this backstop was installed
      // for, never "any page" (an unbound slot is how a completion page's POST took it).
      const clicked = opts && opts.page && typeof opts.page === "object" ? opts.page : page;
      const span = Math.max(0, Math.min(ms, 60_000));
      const detachers: Array<() => void> = [];
      const s: Slot = { page: clicked, until: Date.now() + span, open: true, timer: null, detach: () => { for (const d of detachers.splice(0)) d(); } };
      slot = s;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pg: any = clicked;
      if (pg && typeof pg.on === "function" && typeof pg.off === "function") {
        // A NEW DOCUMENT on the clicked page ends the click's slot (the belt to the GET-navigation
        // braces above: a navigation the route never saw, e.g. a bfcache restore).
        const onLoad = (): void => { if (slot === s) closeSlot(); };
        pg.on("domcontentloaded", onLoad);
        detachers.push(() => { try { pg.off("domcontentloaded", onLoad); } catch { /* page gone */ } });
        // NATIVE DIALOGS DURING THE APPROVED CLICK (portal-run-close-2 M3). With no listener,
        // Playwright DISMISSES every dialog: a Submit whose onclick is `return confirm('File this
        // application now?')` cancelled its own form and the approved run never filed (skeptic
        // confirmNative). While a listener is registered Playwright no longer auto-answers, so
        // this handler answers EVERY dialog it sees: accept a confirm / alert / beforeunload whose
        // text pays nothing NOW, while the slot is open and unused; dismiss a prompt (it asks for
        // input nobody approved) and any dialog that pays now — the adapter reads approvedDialogs
        // and pauses fee_payment. FEE WORDING IS NOT PAYING (autosubmit-close, operator ruling
        // 2026-09-27 "Yes, submit and then we can pay the fees later"): "Submit application? Fees
        // will be invoiced later." is accepted; "Pay $150 and submit?" is not. ONE predicate,
        // portalSafety paymentDialogVerdict — the DOM-modal reader in replay asks the same one.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const onDialog = async (dialog: any): Promise<void> => {
          let type = "";
          let message = "";
          try { type = String(dialog.type() || ""); message = String(dialog.message() || ""); } catch { /* unreadable: dismissed below */ }
          const fee = paymentDialogVerdict(message);
          // A PAYS-NOW DIALOG CLOSES THE SLOT, WHATEVER ITS TYPE (autosubmit-2 MF-S3). Dismissing a
          // confirm() cancels its form, but an alert() cannot: "Your card on file will be charged
          // $150 when you submit." on a submit button was "dismissed", its form posted anyway, and the
          // still-open slot admitted the filing. Closed BEFORE the dialog is answered, so the form's
          // POST meets the filing-URL rule / review lock (aborted, nothing filed) and the adapter
          // pauses fee_payment off approvedDialogs.
          if (fee === "pays_now") closeSlot();
          let why = "";
          if (type === "prompt") why = "a prompt asks for input nobody approved";
          else if (fee === "pays_now") why = "it asks for a payment now — automation never pays";
          else if (!(slot === s && slotLive())) why = "outside the approved click's slot";
          else if (!/^(confirm|alert|beforeunload)$/.test(type)) why = `an unknown dialog type "${type}"`;
          const accept = !why;
          approvedDialogs.push({ type, message: message.slice(0, 200), action: accept ? "accepted" : "dismissed",
            why: accept ? (fee === "fee_deferred" ? "the approved click's own confirmation (a fee is mentioned as deferred / invoiced later — nothing is paid)" : "the approved click's own confirmation") : why });
          try { if (accept) await dialog.accept(); else await dialog.dismiss(); } catch { /* already answered / page gone */ }
        };
        pg.on("dialog", onDialog);
        detachers.push(() => { try { pg.off("dialog", onDialog); } catch { /* page gone */ } });
      }
      s.timer = setTimeout(() => { if (slot === s) closeSlot(); }, span);
    },
    openOwnWrite(pg: unknown, why: string) {
      // The run wrote a value: no information page passes on this run any more (#344).
      everWrote = true;
      closeInfo();
      const id = nextOwnWrite++;
      // Bound to the page written on — by default the backstop's own page, never "any page".
      const bound = pg && typeof pg === "object" ? pg : page;
      ownWrites.set(id, { page: bound, why: String(why || "").slice(0, 120) });
      lastOwnWriteAt.set(bound as object, Date.now());
      return () => { ownWrites.delete(id); };
    },
    ownWriteRequests,
    ownWriteSinceLoad(pg: unknown) {
      const p = (pg && typeof pg === "object" ? pg : page) as object;
      const wrote = lastOwnWriteAt.get(p);
      return typeof wrote === "number" && wrote >= (lastLoadAt.get(p) ?? 0);
    },
    openDrain(pg: unknown, why: string) {
      const id = nextDrain++;
      drains.set(id, { page: pg && typeof pg === "object" ? pg : page, why: String(why || "").slice(0, 120) });
      return () => { drains.delete(id); };
    },
    drainRequests,
    approvedSlotOpen() { return slotLive(); },
    closeApprovedSlot() { closeSlot(); },
    lockReview(why: string) {
      closeInfo();
      if (!locked) locked = `the run is at review (${String(why || label).slice(0, 100)}) — nothing legitimate posts from here until a person takes the page`;
    },
    async watchHumanInput() {
      if (disposed) return false;
      if (humanWatchArmed) return true;
      // FAIL CLOSED WITH NO DEVTOOLS SESSION (Chromium only): a double, or a browser that has none,
      // is never armed — the hand-over then lets nothing through.
      if (!ctx || typeof ctx.newCDPSession !== "function") return false;
      humanArming = true;
      // The run's own page first: its root frame's world is what "armed" reads back from.
      const own = armPageWorld(page);
      let ownWorld: HumanWorld | null | undefined;
      void own.then((w) => { ownWorld = w; });
      // Then every other page of the context (a popup already open) and every page's child frames, in
      // its process and out of it — waited for within the read budget, never needed for "armed" (a
      // navigating frame cannot answer; the script for new documents covers what it is loading).
      const everyPage = (async (): Promise<void> => {
        let pages: unknown[] = [];
        try { pages = typeof ctx.pages === "function" ? ctx.pages() : []; } catch { pages = []; }
        await Promise.all([page, ...pages.filter((p) => p !== page)].map(async (p) => {
          await armPageWorld(p);
          await humanFramesArmed.get(p as object);
        }));
      })().catch(() => undefined);
      await settleWithin(everyPage, TERMINAL_READ_TIMEOUT_MS);
      // ARMED MEANS THE RUN'S OWN PAGE IS LISTENING (#333 skeptic rounds 1 and 2): the marker is read
      // back from the ISOLATED WORLD of its root frame — never its main world, where a page script
      // could have set it. A page whose world is not made in time (navigating, hung) is NOT armed —
      // the hand-over then fails closed and says so (NOT_HANDED_OVER_NOTE), never "the page is
      // yours" over a document that cannot see the person's click. `=== true`, never truthiness: an
      // element named like the marker is visible from this world too (HUMAN_INPUT_SCRIPT's comment).
      let listening = false;
      try {
        const w = ownWorld;
        if (w) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const read: any = await settleWithin(Promise.resolve(w.session.send("Runtime.evaluate", { expression: "window.__solarBackstopHumanInputArmed === true", contextId: w.rootWorld, returnByValue: true })).catch(() => null), TERMINAL_READ_TIMEOUT_MS);
          listening = read?.result?.value === true;
        }
      } catch { listening = false; }
      humanWatchArmed = !disposed && listening;
      return humanWatchArmed;
    },
    handOverToHuman(_why: string) {
      if (disposed || !humanWatchArmed) return false;
      closeSlot();
      closeInfo();
      if (!handedOverAt) handedOverAt = Date.now();
      // #381 — FROM HERE A NATIVE DIALOG WAITS FOR THE PERSON: a listener that never answers keeps
      // Playwright from dismissing it (before this line dialogs behave exactly as before).
      leaveDialogsToPerson(page);
      return true;
    },
    handedOver() { return handedOverAt > 0 && !disposed; },
    personActedSinceHandOver(pg?: unknown, withinMs?: number) {
      const p = (pg && typeof pg === "object" ? pg : page) as object;
      const t = humanInputAt.get(p) ?? 0;
      return handedOverAt > 0 && !disposed && t > handedOverAt && (withinMs === undefined || Date.now() - t <= withinMs);
    },
    async withAutomationInput<T>(pg: unknown, fn: () => Promise<T>): Promise<T> {
      const p = (pg && typeof pg === "object" ? pg : page) as object;
      automationDepth.set(p, (automationDepth.get(p) ?? 0) + 1);
      try {
        return await fn();
      } finally {
        automationDepth.set(p, Math.max(0, (automationDepth.get(p) ?? 1) - 1));
      }
    },
    humanRequests,
    stoppingAborts() { return aborts.filter(isStoppingAbort); },
    get redirectsJudged() { return !!leaveGuard && !preInstallWorkers && !uncoveredPages.has(page); },
    redirectsJudgedOn(pg?: unknown) { return !!leaveGuard && !preInstallWorkers && !uncoveredPages.has((pg && typeof pg === "object" ? pg : page) as object); },
    get redirectGuardNote() {
      if (!leaveGuard || (!uncoveredPages.size && !preInstallWorkers)) return "";
      const parts: string[] = [];
      const n = uncoveredPages.size;
      if (n) parts.push(`${n === 1 ? "a page" : `${n} pages`} already open when the ${label} began could not be covered — a 307/308 of ${n === 1 ? "its" : "their"} fetch/XHR traffic is followed unjudged until ${n === 1 ? "it loads" : "each loads"} a new document`);
      const w = preInstallWorkers;
      if (w) parts.push(`${w === 1 ? "a service worker was" : `${w} service workers were`} already running when the ${label} began — a 307/308 of a request ${w === 1 ? "it makes" : "they make"} on a page's behalf is followed unjudged`);
      return `Redirect guard (#394): ${parts.join("; and ")} (form posts and every first-leg rule still apply).`;
    },
    async openInfoPagePass(pg: unknown, control: unknown, opts: { entries: ReadonlyArray<VerifiedInfoPage>; run: InfoPageRunState; reserve?: InfoPageReserve; auto?: InfoPageAutoOptions }): Promise<InfoPagePassOpen> {
      // A new open closes any earlier slot or watch (a candidate already observed is kept).
      closeInfo();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const p: any = pg && typeof pg === "object" ? pg : page;
      const reading = await readInfoPageIdentity(p, control);
      const run = opts && opts.run ? opts.run : undefined;
      const entries = opts && Array.isArray(opts.entries) ? opts.entries : [];
      // The reading 4(b) consults for this page's NAVIGATION: its last load's (a navigation request
      // cannot be asked live). Only a page whose click 4(b) would hold asks for a pass or a candidate.
      let wideTerminal: boolean | null = lastReading.has(p) ? lastReading.get(p) ?? null : null;
      if (wideTerminal === null && p && typeof p.mainFrame === "function") wideTerminal = await mainFrameIsTerminal(p.mainFrame()).catch(() => null);
      // #279: on the NEXT information page every forward request is held (the 3b hold) whatever its
      // terminal reading — so it asks for its own pass, or opens the candidate watch, as a held page does.
      if (infoProof && infoProof.state === "next_info" && infoProof.page === p) wideTerminal = true;
      // The backstop's own state, read AFTER the identity read (a page script may have tripped a
      // stopping abort, or the run locked, while it ran).
      const state = {
        installed: true,
        disposed,
        locked: !!locked,
        windowsOpen: windows.size > 0,
        approvedSlotOpen: slotLive(),
        approvedEverOpened,
        stoppingAbort: aborts.some(isStoppingAbort),
        everWrote,
        // A person's verified passes only: automatic passes have their own cap (condition 8).
        admissions: infoPageAdmissions.filter((a) => a.exempted && !a.automatic).length,
        admittedEntryIds: [...admittedEntryIds],
        wideTerminal,
      };
      const digest = reading.ok ? digestInfoPageIdentity(reading.material) : null;
      const identity = reading.ok && digest
        ? { ok: true, digest, projectValueHits: run && Array.isArray(run.projectValues) ? infoPageProjectValueRefusals(reading.material.text, run.projectValues) : undefined }
        : { ok: false, why: reading.ok ? "the page could not be digested" : reading.why };
      const ctx = { backstop: state, run, identity, entries };
      const refusals = infoPagePassRefusals(ctx);
      if (!refusals.length && reading.ok && digest) {
        const entry = infoPagePassEntry(ctx);
        if (!entry) return { opened: false, refusals: ["no verified information page matches"], candidateWatch: false };
        // Round 5: no way to reserve the use at the admission = nothing opens (held as on main).
        const reserve = opts && typeof opts.reserve === "function" ? opts.reserve : null;
        if (!reserve) return { opened: false, refusals: [INFO_PAGE_NO_RESERVATION], candidateWatch: false };
        const m = reading.material;
        const q = m.page.query.map(([k, v]) => [k, v]);
        // B2: the page's SWITCH KEY rides with the reservation (a hold's evidence: a wait or a
        // withdrawal of this pass also holds the automatic pass for this page). Unread = none.
        let personKey = "";
        try { personKey = infoPageSwitchKey(m); } catch { personKey = ""; }
        const s: InfoSlot = {
          page: p, entryId: entry.id, expected: digest.expected, beforeTokens: infoPageNumberTokens(m.text), beforeAck: infoPageAfterClickAckWording(m.text), beforeText: String(m.text ?? ""), reserve, auto: null, switchKey: personKey,
          pageKey: JSON.stringify([m.page.origin, m.page.path, q]), until: Date.now() + INFO_PAGE_SLOT_MS, open: true, timer: null, detach: () => undefined,
        };
        const c = bindInfoClosers(p, () => { if (infoSlot === s) { closeInfoSlot(); if (infoInFlight && infoInFlight.page === p) infoInFlight = null; } });
        s.timer = c.timer;
        s.detach = c.detach;
        infoSlot = s;
        infoInFlight = { page: p, until: s.until, consumed: false };
        return { opened: true, entryId: entry.id, refusals: [], candidateWatch: false };
      }
      // #279 — NO PERSON'S VERIFICATION COVERS THIS PAGE (a person's pass always wins, above): MAY IT
      // BE PASSED AUTOMATICALLY? Only when the caller handed the automatic option, and the ONE
      // predicate (shared/src/infoPageAutoPass.ts: conditions 1-6 and the cap) passes on what the
      // backstop itself just read — the identity, the form's own controls, its own state. Condition
      // 5 is the run's existing "nothing entered" reading: the backstop's state and the learner's run
      // state, the project's prior progress on this portal included (review round 1: never forced off
      // here), plus what earlier attempts of the same job passed. The learner and (owner ruling
      // 2026-11-24) replay's recorded forward click open this door — replay with no person's entries,
      // its run state being the recipe prefix and every value it entered so far.
      // Anything unread refuses, and a refusal changes nothing: the code below runs exactly as before.
      let autoRefusals: string[] | undefined;
      const auto = opts && opts.auto && typeof opts.auto === "object" && typeof opts.auto.reserve === "function" ? opts.auto : null;
      // NEVER ON THE NEXT INFORMATION PAGE (#294): a person's verified pass led here and the page read
      // as another information page — only a person's verification of THIS page leaves it (the 3b
      // NEXT INFORMATION PAGE hold), so an automatic pass never extends a person's verification. The
      // page goes to a person as a candidate, exactly as with no automatic option.
      if (auto && infoProof && infoProof.state === "next_info") {
        autoRefusals = [INFO_PAGE_AUTO_NOT_ON_NEXT_INFO];
      } else if (auto) {
        // Held by 4(b) (the page reads as terminal), or by the proof hold an AUTOMATIC pass armed on
        // a page that never read as a form (the next page of a chain).
        const held = state.wideTerminal === true || autoProofPending();
        // KEYED ON THE SWITCH KEY (round 3, C: host + path + title + headings + form shape; no body
        // text, no labels, no names, no values, digits masked): a page whose view state, generated
        // control names or signed-in company name change per load or per account is the same page to
        // the off switch, to "never twice" and to the ledger. The request is still checked against the
        // EXACT one (text included).
        let key = "";
        try { key = reading.ok ? infoPageSwitchKey(reading.material) : ""; } catch { key = ""; }
        const autoId = key ? infoPageAutoPassId(key) : "";
        const stateWhy = infoPageBackstopRefusals({ ...state, wideTerminal: true });
        // Condition 5 — the run's existing state reading, AS IS: the backend's prior progress of the
        // project (a draft, a filing, a number, an interrupted stage, an earlier learn that may have
        // entered data), an opened draft, a draft resume — every one refuses (nothing is forced).
        const entered = [
          ...stateWhy, ...infoPageRunStateRefusals(run),
          ...(Array.isArray(auto.priorProgress) ? auto.priorProgress.map((x) => String(x)) : ["the backend's prior progress for the automatic pass was not read"]),
        ];
        const priorInARow = typeof auto.priorInARow === "number" && Number.isFinite(auto.priorInARow) && auto.priorInARow >= 0 ? auto.priorInARow : null;
        const priorPassed = Array.isArray(auto.priorPassed) ? auto.priorPassed.map((x) => String(x)) : null;
        const nav = reading.ok && digest ? await readInfoPageNav(p, control) : null;
        let pageUrl = "";
        try { pageUrl = String(p.url() || ""); } catch { pageUrl = ""; }
        const why = infoPageAutoPassRefusals({
          shape: digest ? digest.shape : null,
          text: reading.ok ? reading.material.text : null,
          headings: reading.ok && Array.isArray(reading.material.structure.headings) ? reading.material.structure.headings.map((h) => String(h[1] ?? "")) : null,
          nav,
          pageUrl,
          verifiedAuthorityHosts: Array.isArray(auto.verifiedAuthorityHosts) ? auto.verifiedAuthorityHosts : null,
          entryUrls: Array.isArray(auto.entryUrls) ? auto.entryUrls : null,
          entered,
          projectValueHits: identity.ok ? identity.projectValueHits : null,
          inARow: priorInARow === null ? null : autoInARow + priorInARow,
          // B2: the handed list also carries the pages a PERSON'S pass holds (a wait for a person's ruling)
          // — by their switch key, and by their exact identity (the backend's reservation asks both).
          switchedOff: key && Array.isArray(auto.switchedOff) ? auto.switchedOff.includes(key) || (!!digest && auto.switchedOff.includes(digest.identitySha256)) : null,
          passedOnThisRun: autoId && priorPassed ? admittedEntryIds.includes(autoId) || priorPassed.includes(key) : null,
        });
        if (!why.length && reading.ok && digest && key) {
          // Not held by anything: the click passes on its own, as on main — nothing opens, nothing
          // is recorded. The caller learns only that the page read as an empty information page.
          if (!held) return { opened: false, refusals, candidateWatch: false, automatic: true };
          const m = reading.material;
          const q = m.page.query.map(([k, v]) => [k, v]);
          const s: InfoSlot = {
            page: p, entryId: autoId, expected: digest.expected, beforeTokens: infoPageNumberTokens(m.text), beforeAck: infoPageAfterClickAckWording(m.text), beforeText: String(m.text ?? ""),
            reserve: () => ["an automatic pass is reserved by its own hook"],
            switchKey: key,
            auto: {
              record: { passId: autoId, identitySha256: key, exactSha256: digest.identitySha256, origin: digest.origin, path: digest.path, controlLabel: String(digest.control.label ?? "").slice(0, 80) },
              reserve: auto.reserve,
              entryUrls: Array.isArray(auto.entryUrls) ? auto.entryUrls.map((u) => String(u ?? "").split("#")[0]).filter(Boolean) : [],
            },
            pageKey: JSON.stringify([m.page.origin, m.page.path, q]), until: Date.now() + INFO_PAGE_SLOT_MS, open: true, timer: null, detach: () => undefined,
          };
          const c = bindInfoClosers(p, () => { if (infoSlot === s) { closeInfoSlot(); if (infoInFlight && infoInFlight.page === p) infoInFlight = null; } });
          s.timer = c.timer;
          s.detach = c.detach;
          infoSlot = s;
          infoInFlight = { page: p, until: s.until, consumed: false };
          return { opened: true, entryId: autoId, refusals: [], candidateWatch: false, automatic: true };
        }
        autoRefusals = infoPageAutoPassRefusalLines(why).slice(0, 12);
      }
      // #366: the project's history on this portal does not stop the CARD (only the pass) — a
      // project that tried this portal before could otherwise never have its page verified.
      if (reading.ok && digest && opensInfoPageCandidateWatch(refusals)) {
        // CAPTURED NOW, before the click (amendment pin 2): a BackstopAbort carries no page identity.
        const prefix = infoPagePrefixOf(run && Array.isArray(run.priorSteps) ? run.priorSteps : []);
        const capture: InfoPageCandidateTake = { digest, prefix, material: reading.material, observed: null };
        infoCandidate = capture;
        const w: InfoWatch = { page: p, capture, until: Date.now() + INFO_PAGE_SLOT_MS, open: true, timer: null, detach: () => undefined };
        const c = bindInfoClosers(p, () => { if (infoWatch === w) closeInfoWatch(); });
        w.timer = c.timer;
        w.detach = c.detach;
        infoWatch = w;
        // INVALIDATION BEFORE THE CLICK (proposal §4): a verified page at this origin + path that
        // this read did not match exactly (signature, control, request, the steps before it). The
        // click is held exactly as on main; the run reports each as an incident. ONLY on a clean read
        // (#366): a project with history may sit at a later position of the same interview, so its
        // read is weak evidence that a shared verified page changed — it records the card, it never
        // withdraws another tenant's pass (a non-matching page is never admitted either way).
        const drifted = refusals.every(isMatchClassRefusal) ? infoPageDriftedEntries(digest, entries, prefix, admittedEntryIds) : [];
        return { opened: false, refusals, candidateWatch: true, ...(drifted.length ? { drifted } : {}), ...(autoRefusals ? { autoRefusals } : {}) };
      }
      // HELD AT A VERIFIED PAGE: the page and its steps match a verified entry, but something else
      // refused (round 2: the project's prior progress, for one). Named so the run can say so.
      let heldVerifiedEntryId: string | undefined;
      if (reading.ok && digest) {
        const m = infoPageMatchRefusals(digest, entries, infoPagePrefixOf(run && Array.isArray(run.priorSteps) ? run.priorSteps : []));
        if (m.entry && !admittedEntryIds.includes(m.entry.id)) heldVerifiedEntryId = m.entry.id;
      }
      return { opened: false, refusals, candidateWatch: false, ...(heldVerifiedEntryId ? { heldVerifiedEntryId } : {}), ...(autoRefusals ? { autoRefusals } : {}) };
    },
    closeInfoPagePass() {
      closeInfo();
      // An UNCONSUMED slot closed by its caller (the click is over and took nothing): nothing is in flight.
      if (infoInFlight && !infoInFlight.consumed) infoInFlight = null;
    },
    async checkInfoPageAfterClick(pg?: unknown) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const p: any = pg && typeof pg === "object" ? pg : page;
      const deadline = Date.now() + INFO_PAGE_AFTER_CLICK_MS;
      // The information page whose request this run admitted, and its own tokens (none = refused).
      const baseline = infoAfterBaseline;
      let refusals: string[] = ["the page after the click could not be read"];
      let clean = 0;
      let last: InfoPageAfterClickReading | null = null;
      for (;;) {
        last = await readAfterClick(p).catch(() => null);
        refusals = infoPageAfterClickRefusals(last, baseline);
        // TWO clean readings, INFO_PAGE_AFTER_CLICK_CONFIRM_MS apart: a form skeleton that a script
        // swaps for a receipt after the first reading is caught by the second (round 2).
        if (!refusals.length) {
          clean++;
          if (clean >= 2) break;
          await new Promise((r) => setTimeout(r, INFO_PAGE_AFTER_CLICK_CONFIRM_MS));
          continue;
        }
        // Only an empty page (no text / no form YET) is waited for, and only before a clean reading;
        // anything that reads as filed, review, an error, a new number or a filing control is final.
        const waitable = clean === 0 && refusals.every((r) => /could not be read|shows no application form/.test(r));
        if (!waitable || Date.now() >= deadline) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      // #279 (owner ruling 2026-11-23) — THREE OUTCOMES, not two. FILED EVIDENCE (a record /
      // confirmation number, the portal's own sent / received wording: infoPageAfterClickFiledEvidence)
      // is the incident that withdraws a verification or switches an automatic pass off. After an
      // AUTOMATIC pass a page that is simply ANOTHER PAGE — no form, no filed evidence — is not: nothing
      // is locked, the proof hold armed at the admission STAYS armed on it, and its own forward click is
      // judged afresh. After a PERSON'S pass such a page is #294's next information page (the pass
      // waits for a person) or, otherwise, a stop the learner reports as an incident (withdrawn, as on
      // main — review blocker B1). A page that could not be read stops the run (the sticky lock).
      // Round 3 (F): after an AUTOMATIC pass, an acknowledgement alone on the page after ("thank you",
      // "successfully", "received", "submitted", no number: infoPageAfterAutoPassAckEvidence) is filed
      // evidence too — that pass sent a page that should have sent nothing. #294's wider acknowledgement
      // reading ("you will receive", "status:", "in review" …) is NOT counted here: on an information
      // page that is ordinary guidance, and the next page's own click is judged afresh (conditions 1-6).
      const autoBaseline = !!baseline && isInfoPageAutoPassId(baseline.entryId);
      const filed = refusals.length ? [...infoPageAfterClickFiledEvidence(last, baseline), ...(autoBaseline ? infoPageAfterAutoPassAckEvidence(last, baseline) : [])] : [];
      const unread = !last || last.readable !== true;
      const outcome: InfoPageAfterClickOutcome = !refusals.length ? "form" : filed.length ? "filed" : unread ? "unread" : "other";
      const kind = baseline && isInfoPageAutoPassId(baseline.entryId) ? "an automatically passed" : "a verified";
      const afterText = String(last?.text ?? "");
      // #294 — ANOTHER INFORMATION PAGE after a PERSON'S pass (only its own shape refused: no form, at
      // most acknowledgement wording, a way forward, and not the verified page again), with no filed
      // evidence and read: not a stop. No lock; the NEXT INFORMATION PAGE hold (3b) lets nothing leave
      // it but a person's verification of that page (never an automatic pass), and the backend makes
      // the pass just used WAIT for a person's ruling on it. Never after an automatic pass: that pass's
      // "other" page is the automatic chain's, judged afresh below, and an acknowledgement after it is
      // already filed evidence (above).
      if (outcome === "other" && !autoBaseline && infoPageAfterClickIsNextInformationPage(refusals, last, baseline)) {
        infoProof = { page: p, entryId: baseline ? baseline.entryId : "", state: "next_info", checked: true };
        return { ok: false, refusals, outcome, filed, nextInfoPage: true, text: afterText };
      }
      if (outcome === "filed") bs.lockReview(`the page after ${kind} information page did not read as an unfiled form: it reads as filed (${filed[0].slice(0, 60)})`);
      else if (outcome === "unread") bs.lockReview(`the page after ${kind} information page did not read as an unfiled form: it could not be read`);
      // A PERSON'S pass: the page after that is neither a form nor another information page STOPS the
      // run behind the sticky lock, and the learner reports it as an incident (the verification is
      // withdrawn), exactly as on main e8c12060 — #294's wait cannot carry it: nobody could rule on
      // that page. Only an AUTOMATIC pass's "other" page goes on to be judged afresh (the chain).
      else if (outcome === "other" && kind === "a verified") bs.lockReview(`the page after a verified information page did not read as an unfiled form (${refusals[0].slice(0, 60)})`);
      else if (outcome === "form") {
        // PROOF OF PROGRESS (round 3): a page that reads as an unfiled form must now TAKE this job's
        // data before anything leaves it — the hold (rule 3b) is armed on it until the learner proves it.
        if (infoProof && infoProof.page === p && !infoProof.checked) infoProof.checked = true;
        else infoProof = { page: p, entryId: baseline ? baseline.entryId : "", state: "pending", checked: true };
      }
      return { ok: outcome === "form", refusals, outcome, filed, text: afterText };
    },
    infoPageProofGiven() {
      if (!infoProof) return false;
      // #279: ONLY ON A PAGE READ AS AN UNFILED APPLICATION FORM (checkInfoPageAfterClick's "form"
      // marks it checked). A page after an information page that is simply another page (no form) is
      // never left by a proof — a receipt's small form filled with the job's values is not progress
      // (Helm's round-6 blocker 2): its only way on is its own admission (a person's verification, or
      // the automatic pass's conditions 1-6), or the run stops there.
      if (!infoProof.checked) return false;
      if (infoProof.state === "pending") { infoProof.state = "proved"; autoInARow = 0; }
      return infoProof.state === "proved" || infoProof.state === "continued";
    },
    infoPageProofState() { return infoProof ? infoProof.state : "none"; },
    takeInfoPageCandidate() {
      const c = infoCandidate;
      infoCandidate = null;
      return c;
    },
    infoPageAdmissions,
    infoPageRefusedRequests,
    async dispose() {
      disposed = true;
      closeSlot();
      closeInfo();
      infoProof = null;
      if (REGISTRY.get(page) === bs) REGISTRY.delete(page);
      if (target !== page && REGISTRY.get(target) === bs) REGISTRY.delete(target);
      windows.clear();
      ownWrites.clear();
      drains.clear();
      locked = "";
      for (const u of unwatch.splice(0)) u();
      // #381 — A DIALOG LEFT TO THE PERSON STALLS DEVTOOLS COMMANDS ON ITS PAGE (measured: Fetch.disable,
      // a session's detach and the context's unroute never return while a native dialog is open, and
      // a run left waiting on them saw the dialog dismissed ~60-100 s later). After the hand-over each
      // teardown command is waited for at most TERMINAL_READ_TIMEOUT_MS and left to finish when the
      // person answers; `disposed` is already set, so the handler lets every request through as it does
      // after the route comes off (the dispose gap, C9). Before the hand-over: waited to its end, as before.
      const settle = dialogsLeftToPerson(page)
        ? <T>(p: Promise<T>): Promise<T | null> => settleWithin(p, TERMINAL_READ_TIMEOUT_MS)
        : <T>(p: Promise<T>): Promise<T | null> => p;
      if (leaveGuard) await leaveGuard(settle);
      sentLegs.length = 0;
      chains.clear();
      await settle(Promise.resolve(target.unroute("**/*", handler)).catch(() => null));
      // THE INPUT WATCH'S SESSIONS COME OFF LAST, after the route (Helm Blocking 1: a watch torn down
      // while the route still judged once held a person's filing in that gap). Detaching a session
      // removes its binding and its script for new documents; a world already made keeps its listener,
      // which now reports to no session of this run. An arm still in flight detaches itself
      // (openHumanWorld reads `disposed`).
      for (const s of [...humanSessions]) await settle(Promise.resolve(s.detach()).catch(() => null));
      humanSessions.clear();
      humanWorlds.clear();
    },
  };
  REGISTRY.set(page, bs);
  if (target !== page) REGISTRY.set(target, bs);
  return bs;
}

/** What reached the portal, for a run's stop message: a refused REDIRECT (#358) followed a request
 *  that did reach it — never "Nothing was sent" after a first leg went. */
export function backstopSentLine(a: BackstopAbort): string {
  return a.redirect
    ? `The request to ${a.redirect.from} reached the portal, which answered with a ${a.redirect.status} redirect; the backstop did not let it go on to ${a.where}.`
    : "Nothing was sent.";
}

/** One line per abort, for a run's warnings. */
export function describeBackstopAbort(a: BackstopAbort): string {
  if (a.redirect) {
    const r = a.redirect;
    const why = a.rule === "review-lockdown" ? `REVIEW-PAGE LOCKDOWN — ${a.why}` : a.rule === "filing-url" ? a.why : `fired while ${a.rule === "dismisser-window" ? "an overlay dismisser click" : "a bot Enter on a review/terminal page"} was in flight (${a.why})`;
    return `BACKSTOP REFUSED A ${r.status} REDIRECT of ${a.method} ${r.from} (that request reached the portal) to ${a.where} (${a.resourceType || "request"}${r.hop > 1 ? `, redirect ${r.hop} in a row` : ""}): ${why}; not followed`;
  }
  const what = a.rule === "filing-url" ? a.why
    : a.rule === "review-lockdown" ? `REVIEW-PAGE LOCKDOWN — ${a.why}`
      : `fired while ${a.rule === "dismisser-window" ? "an overlay dismisser click" : "a bot Enter on a review/terminal page"} was in flight (${a.why})`;
  return `BACKSTOP ABORTED ${a.method} ${a.where} (${a.resourceType || "request"}): ${what}`;
}
