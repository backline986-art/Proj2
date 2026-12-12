// HOW AN AUTHORITY TAKES A SUBMISSION, STEP BY STEP (owner, 2026-11-29: "if it's on the server, or
// on my pc for now. We'll just need to fix them to be dependable").
//
// Found live on two city sites: (a) the lookup was refused its plain read of a city's permit-services
// page (the page states online submittal with an upload link, a file-naming rule, and that the state
// issues electrical permits), and fell back on search snippets; (b) the lookup read a city's solar
// packet (a counter address) and recorded "in person" while the city's codes pages link a digital-
// submittal page describing: email the codes inbox, staff open the record in the online permit
// center and email an access code, upload one flattened, unlocked PDF per document, no paper.
//
// This module reads those steps out of pages Keelix READ ITSELF on the authority's own official host,
// deterministically (no model): every fact is a sentence of the page with its source URL, and every
// quote is confirmed in the retrieved page text by the one quote door (quoteOnPage) before it is kept.
// A page that describes online or digital submittal OUTRANKS a page that only lists a counter
// address; the counter fact is kept beside it (`outranked`) for a person to compare.
//
// NEVER A DOOR (rules 1 and 3): the result is never person-verified and never decides where a filing
// goes or whether one is sent. It is shown on the card as found-from-source, for a person to confirm.
import type { PermitSubmissionChannel, SubmissionStepFact } from "../../shared/src/types";
import { quoteOnPage, isLoginUrl, type ReadPage } from "./agencyPageReader";
import { isPermitPlatformUrl, isUtilityPlatformUrl } from "./portalChannel";

/** NOT THE AUTHORITY'S OWN PAGE OF STEPS (PR #308 full review, item 7): a permit platform's or a
 *  utility platform's page, a sign-in step, or a page that is a password form. Such a page is never
 *  followed and never read for steps, whatever host it is on. */
export function isNotAStepsPage(url: string, text?: string): boolean {
  if (isPermitPlatformUrl(url) || isUtilityPlatformUrl(url) || isLoginUrl(url)) return true;
  const t = String(text ?? "");
  return /\bpassword\b/i.test(t) && /\b(?:sign|log) ?in\b/i.test(t) && t.length < 4000;
}

/** A link worth following before the channel is named: its words or its address say digital
 *  submittal / e-plan / electronic plan review / online submittal / upload plans / online permit
 *  center / apply online. */
const DIGITAL_LINK = /\bdigital (?:plan )?submi(?:ttal|ssion)s?\b|\be-?plans?\b|\belectronic (?:plan|permit|submi)\w*|\bonline (?:submi\w*|permit\w*|applications?)\b|\bupload(?:ing)? (?:your )?(?:plans?|documents?|files?)\b|\bplan upload\b|\bpermit (?:center|centre)\b|\bapply(?:ing)? online\b|\bsubmit(?:ting)? online\b|\be-?permit(?:ting|s)?\b/i;
/** The address's own words ("/digital-plan-submittal/" -> "digital plan submittal"). */
function slugWords(href: string): string {
  try { return decodeURIComponent(new URL(href).pathname).replace(/[-_/+.]+/g, " "); } catch { return ""; }
}
/** Not a permit submittal: an application to sit on a board, a job, a business licence, a picture.
 *  (First live read, 2026-11-29: a city's "apply online" link to a board/commission application.) */
const NOT_PERMIT_SUBJECT = /\b(?:boards?|commissions?|committees?|councils?|advisory|jobs?|employment|careers?|volunteer\w*|business licen[cs]e\w*|utility billing|recreation|parks?)\b/i;
const IMAGE_ASSET = /\.(?:png|jpe?g|gif|svg|webp|ico|bmp)(?:$|[?#])/i;
export function isDigitalSubmittalLink(link: { text: string; href: string }): boolean {
  const text = String(link.text ?? "");
  const slug = slugWords(link.href);
  if (IMAGE_ASSET.test(link.href) || NOT_PERMIT_SUBJECT.test(text) || NOT_PERMIT_SUBJECT.test(slug)) return false;
  return DIGITAL_LINK.test(text) || DIGITAL_LINK.test(slug);
}
/** AT MOST THIS MANY follow-up pages per lookup. */
export const MAX_SUBMITTAL_FOLLOW_UPS = 3;
const pageKey = (u: string) => String(u ?? "").replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();

/** The follow-up pages to read: links on the pages read whose words or address name a digital /
 *  online submittal, on an official host (`official`), not a sign-in step, not already read — at most
 *  MAX_SUBMITTAL_FOLLOW_UPS, in page order. */
export function submittalFollowUps(pages: ReadonlyArray<Pick<ReadPage, "ok" | "links" | "url" | "finalUrl">>, official: (url: string) => boolean, alreadyRead: ReadonlyArray<string> = []): string[] {
  const seen = new Set([...alreadyRead, ...pages.flatMap((p) => [p.url, p.finalUrl])].map(pageKey));
  const out: string[] = [];
  for (const pg of pages) {
    if (!pg.ok) continue;
    for (const l of pg.links ?? []) {
      if (out.length >= MAX_SUBMITTAL_FOLLOW_UPS) return out;
      const k = pageKey(l.href);
      if (seen.has(k) || !/^https?:\/\//i.test(l.href) || isNotAStepsPage(l.href) || !isDigitalSubmittalLink(l) || !official(l.href)) continue;
      seen.add(k);
      out.push(l.href);
    }
  }
  return out;
}

// ── The page's sentences ─────────────────────────────────────────────────────────────────────
const SENTENCE_MAX = 400;
function sentencesOf(text: string): string[] {
  const out: string[] = [];
  for (const line of String(text ?? "").split("\n")) {
    const l = line.replace(/\s+/g, " ").trim();
    if (l.length < 12) continue;
    for (const s of l.split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/)) {
      const t = s.trim();
      if (t.length >= 12 && t.length <= SENTENCE_MAX) out.push(t);
    }
  }
  return out;
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/i;
const DIGITAL_WORDS = /\b(?:digital(?:ly)?|electronic(?:ally)?|on-?line)\b/i;
const SUBMIT_WORDS = /\b(?:submi\w*|appl(?:y|ies|ied|ication)s?|upload\w*|plan review)\b/i;
const UPLOAD_WORDS = /\bupload\w*/i;
/** The online system the page names. */
const SYSTEM_WORDS = /\b(?:permit (?:center|centre|portal)|online permit\w*|portal|citizen ?access|customer self[- ]service|e-?permit\w*|plan upload)\b/i;
/** Staff open the record and send access: the email-then-portal shape. */
/** Staff open the RECORD (a verb with its object): "we are open Monday-Friday" is opening hours. */
const STAFF_OPENS = /\b(?:staff|we|permit technicians?|the (?:city|county|town|department|division|office))\b[^.]{0,60}?\b(?:will |then |shall )?(?:creat(?:e|es|ed|ing)|set(?:s|ting)? up|open(?:s|ed|ing)?|establish(?:es|ed|ing)?)\s+(?:a|an|the|your)\s+(?:new\s+)?(?:[a-z-]+\s+)?(?:record|project|application|account|case|permit)\b/i;
/** The sentence is about a permit / plans (a "digital" line must be; "pay utility bills online" is not). */
const PERMIT_SUBJECT = /\bpermit\w*|\bplans?\b|\bplan review\b|\bbuilding\b|\bconstruction\b|\bsubmittals?\b|\bsolar\b|\bphotovoltaic\b/i;
/** A fee / payment line: never names how the application is submitted. */
const FEE_SENTENCE = /\bfees?\b|\bpay(?:ment|ments|ing|able)?\b|\$\s?\d/i;
/** A help / questions inbox: not where the application goes. */
const HELP_INBOX = /\bquestions?\b|\binquir\w*|\bhelp\b|\bassistance\b|\bcontact us\b|\bmore information\b|\bfeedback\b/i;
/** The sentence sends the application (or the plans) to the inbox. */
const INBOX_SUBMIT = /\b(?:submit\w*|send\w*|e-?mail\w*|forward\w*)\b[^.]{0,80}?\b(?:applications?|plans?|submittals?|documents?|permit requests?|requests? for (?:a )?permit|packets?)\b|\b(?:applications?|plans?|submittals?|documents?|packets?)\b[^.]{0,80}?\b(?:submitted|sent|e-?mailed|accepted)\b[^.]{0,20}?\b(?:to|by|via|at)\b/i;
const ACCESS_CODE = /\b(?:access|activation|invitation|invite|registration) (?:code|key|link|e-?mail)\b|\binvit(?:e|ation)\b/i;
const SELF_REGISTER = /\b(?:register|registration|create (?:an|your|a free) account|sign up|set up (?:an|your) account)\b/i;
const ACCOUNT_WORDS = /\baccount\b|\baccess code\b/i;
const FILE_RULE = /\bflatten\w*|\bunlock\w*|\bnot (?:be )?(?:password[- ]protected|locked|secured|encrypted)\b|\bone (?:pdf|file|document)s? (?:per|for each)\b|\b(?:separate|single|individual) (?:pdf|file)s?\b|\bfile ?names?\b|\bnam(?:e|ed|ing) (?:each|the|your|all) (?:files?|pdfs?|documents?)\b|\b(?:begin|start)s?(?: with)? (?:with )?the (?:project |site |property |job )?address\b|\bno paper\b|\bpaper (?:copies|plans|submittals?) (?:are|will) not\b/i;
const ELECTRICAL = /\belectrical (?:permits?|inspections?|work)\b/i;
const ISSUED_WORDS = /\b(?:issu\w*|obtain\w*|purchas\w*|applied for|apply for|handled|administer\w*|sold|through|by)\b/i;
const STATE_ISSUER = /\b(?:state|department of labor|labor (?:and|&) industries|l\s?&\s?i|state electrical (?:board|division))\b/i;
/** THE AGENT of "issued by / through / from X" (or "X issues electrical permits"): the issuer is
 *  whoever that names — never any "state" token elsewhere in the sentence ("issued by the City under
 *  the State Electrical Code" names the city; PR #308 full review, item 5). */
const ISSUED_AGENT = /\b(?:issu(?:ed|es)|sold|handled|administered|processed|obtained|purchased|applied for)\s+(?:only\s+|directly\s+)?(?:by|through|from|with|at)\s+(?:the\s+)?([^.;:()]{2,90})/i;
const SUBJECT_ISSUES = /(?:^|[.;]\s*)(?:the\s+)?([A-Z][^.;:()]{1,80}?)\s+(?:issues|sells|handles|processes|administers)\s+(?:all\s+)?electrical (?:permits?|inspections?)/;
/** Words that end the agent ("… in accordance with the State Electrical Code"). */
const AGENT_END = /\s+(?:in accordance|according to|under|per|pursuant|following|using|consistent with|as required|as part|when|if|after|before|for (?:all|any|the|each|residential|solar)|and (?:must|are|is|will|inspections?))\b|,/i;
function issuerOfAgent(agent: string): "state" | "county" | "city" | null {
  const a = agent.split(AGENT_END)[0] ?? "";
  // The FIRST issuing body the agent names wins.
  const hits: Array<{ at: number; by: "state" | "county" | "city" }> = [];
  const st = STATE_ISSUER.exec(a); if (st) hits.push({ at: st.index, by: "state" });
  const co = /\bcounty\b/i.exec(a); if (co) hits.push({ at: co.index, by: "county" });
  const ci = /\b(?:city|town|village)\b/i.exec(a); if (ci) hits.push({ at: ci.index, by: "city" });
  return hits.sort((x, y) => x.at - y.at)[0]?.by ?? null;
}
/** Who the sentence says issues electrical permits, from its agent only; null when it names none. */
export function electricalIssuerOf(sentence: string): "state" | "county" | "city" | null {
  const m = ISSUED_AGENT.exec(sentence);
  if (m?.[1]) { const by = issuerOfAgent(m[1]); if (by) return by; }
  const subj = SUBJECT_ISSUES.exec(sentence);
  if (subj?.[1]) return issuerOfAgent(subj[1]);
  return null;
}
const NOT_ISSUED = /\b(?:does not|doesn't|do not|don't|no longer|cannot|can't)\s+(?:issue|sell|handle|process)\b|\bnot (?:issued|sold|handled|processed) by the (?:city|town|village|county)\b/i;
const COUNTER =/\bin[- ]person\b|\bover[- ]the[- ]counter\b|\bat the (?:\w+ )?(?:counter|front desk|permit desk)\b|\bwalk[- ]ins?\b|\b(?:mail|deliver|drop(?:ped)? off|bring|brought|hand[- ]deliver)\w*\b[^.]{0,60}?\b(?:to|at)\b[^.]{0,40}?\b(?:city hall|street|st\.?|avenue|ave\.?|suite|floor|office|counter|building)\b/i;

/** THE ONE DOOR every submission fact passes: the quote is on the page as Keelix read it, and it
 *  carries the value it is cited for when the value is an inbox or an address. Exported for tests. */
export function acceptSubmissionFact(f: SubmissionStepFact | null | undefined, pageText: string | undefined, opts: { mustContainValue?: boolean } = {}): f is SubmissionStepFact {
  if (!f || !f.quote || !f.sourceUrl || !pageText) return false;
  if (!quoteOnPage(f.quote, pageText)) return false;
  if (opts.mustContainValue && !f.quote.toLowerCase().includes(String(f.value ?? "").toLowerCase())) return false;
  return true;
}

type PageIn = Pick<ReadPage, "ok" | "url" | "finalUrl" | "text" | "links" | "reason" | "status">;

/**
 * Read the submission steps out of the official pages Keelix read. `official`: the one official-
 * source predicate for this authority (pages elsewhere are never read for steps). `unread`: the
 * official pages it was refused, worded for a person. Returns null when nothing was read or refused.
 */
export function extractSubmissionChannel(pages: ReadonlyArray<PageIn>, official: (url: string) => boolean, opts: { now?: string; unread?: Array<{ url: string; reason: string }> } = {}): PermitSubmissionChannel | null {
  const fetchedAt = opts.now ?? new Date().toISOString();
  const own = pages.filter((p) => p.ok && p.text && official(p.finalUrl || p.url) && !isNotAStepsPage(p.finalUrl || p.url, p.text) && !isNotAStepsPage(p.url));
  const unread = (opts.unread ?? []).slice(0, 6);
  if (!own.length) return unread.length ? { kind: null, unread, personVerified: false } : null;

  let inbox: SubmissionStepFact | undefined;
  let digital: SubmissionStepFact | undefined;
  let portalHost: SubmissionStepFact | undefined;
  let account: PermitSubmissionChannel["account"];
  let counter: SubmissionStepFact | undefined;
  let electricalIssuer: PermitSubmissionChannel["electricalIssuer"];
  let staffOpens = false;
  let uploads = false;
  const fileRules: SubmissionStepFact[] = [];
  // Pages that describe a digital submittal are read first, so their facts win ties.
  const ordered = [...own].sort((a, b) => Number(DIGITAL_WORDS.test(b.text)) - Number(DIGITAL_WORDS.test(a.text)));
  for (const pg of ordered) {
    const src = pg.finalUrl || pg.url;
    const fact = (value: string, quote: string): SubmissionStepFact => ({ value: value.slice(0, 200), sourceUrl: src, quote: quote.slice(0, SENTENCE_MAX), fetchedAt });
    const keep = (f: SubmissionStepFact, mustContainValue = false) => (acceptSubmissionFact(f, pg.text, { mustContainValue }) ? f : undefined);
    const all = sentencesOf(pg.text);
    // A BARE LINK LABEL ("Apply Online" in the menu) is a link, not the page saying how it takes
    // submissions: it never sets the kind (PR #308 full review, item 7).
    const labels = new Set((pg.links ?? []).map((l) => String(l.text ?? "").replace(/\s+/g, " ").trim().toLowerCase()).filter(Boolean));
    for (let i = 0; i < all.length; i++) {
      const s = all[i];
      const bareLabel = labels.has(s.toLowerCase()) || s.split(/\s+/).length < 5;
      // Another subject (a business licence, a board, utility billing) or a fee line never names how
      // a permit application is submitted (item 6).
      const offSubject = NOT_PERMIT_SUBJECT.test(s) || FEE_SENTENCE.test(s);
      const channelLine = !bareLabel && !offSubject;
      const isDigital = channelLine && DIGITAL_WORDS.test(s) && SUBMIT_WORDS.test(s) && PERMIT_SUBJECT.test(s);
      const mail = EMAIL.exec(s)?.[0];
      if (mail && !inbox && channelLine && !HELP_INBOX.test(s) && INBOX_SUBMIT.test(s)) inbox = keep(fact(mail, s), true);
      if (isDigital && !digital) digital = keep(fact("digital / online submittal", s));
      if (channelLine && UPLOAD_WORDS.test(s) && SUBMIT_WORDS.test(s)) uploads = true;
      if (channelLine && (STAFF_OPENS.test(s) || (ACCESS_CODE.test(s) && ACCOUNT_WORDS.test(s)))) staffOpens = true;
      if (!account && (ACCOUNT_WORDS.test(s) || ACCESS_CODE.test(s)) && (ACCESS_CODE.test(s) || SELF_REGISTER.test(s))) {
        const how = ACCESS_CODE.test(s) && !/\bself[- ]register/i.test(s) ? "access_code_from_staff" as const : SELF_REGISTER.test(s) ? "self_register" as const : "stated" as const;
        const f = keep(fact(how === "access_code_from_staff" ? "an access code / invitation from staff" : how === "self_register" ? "the applicant registers an account" : "an account", s));
        if (f) account = { ...f, how };
      }
      if (!portalHost && channelLine && SYSTEM_WORDS.test(s)) {
        // The system's host: a link on this page whose words are in the sentence, or an address the
        // sentence prints. A sentence that names a system with neither leaves the host unstated.
        const printed = /\bhttps?:\/\/[^\s"'<>)]+|\bwww\.[a-z0-9.-]+\.[a-z]{2,}[^\s"'<>)]*/i.exec(s)?.[0];
        const linked = (pg.links ?? []).find((l) => l.text && l.text.length >= 4 && s.toLowerCase().includes(l.text.toLowerCase()) && /^https?:\/\//i.test(l.href) && (SYSTEM_WORDS.test(l.text) || UPLOAD_WORDS.test(l.text) || DIGITAL_LINK.test(l.text)));
        let host = "";
        try { host = new URL(printed ? (/^https?:/i.test(printed) ? printed : `https://${printed}`) : linked?.href ?? "").hostname.toLowerCase(); } catch { host = ""; }
        // A utility's interconnection platform is never this permit's online system (rule 5).
        if (host && !isUtilityPlatformUrl(`https://${host}/`)) portalHost = keep(fact(host, s));
      }
      if (FILE_RULE.test(s) && fileRules.length < 6 && !fileRules.some((r) => r.quote === s)) {
        const f = keep(fact(s, s));
        if (f) fileRules.push(f);
      }
      if (!electricalIssuer && ELECTRICAL.test(s) && ISSUED_WORDS.test(s)) {
        // "The City does not issue electrical permits." names who does NOT; the issuer is a state
        // agency only when this sentence or the next one names one (first live read, 2026-11-29: the
        // negation alone read as "issued by the city"). A negation with no issuer named records none.
        // The issuer is the AGENT the sentence names (electricalIssuerOf), never a stray token.
        const negated = NOT_ISSUED.test(s);
        const next = all[i + 1] ?? "";
        // "… are not issued by the City" names who does NOT issue them: that phrase is no agent.
        const own = electricalIssuerOf(s.replace(/\bnot (?:issued|sold|handled|processed) by the (?:city|town|village|county)\b/gi, " "));
        // "The City does not issue electrical permits. Contact the State Electrical Division." — the
        // next sentence names the issuer when it says so, or sends the applicant to one body.
        const nextBy = negated && !own ? electricalIssuerOf(next) ?? (/^(?:please\s+)?(?:contact|apply (?:with|to|through)|obtain\w* (?:them |it |permits? )?(?:from|through)|visit)\b/i.test(next) ? issuerOfAgent(next) : null) : null;
        const quote = negated && !own && nextBy ? `${s} ${next}` : s;
        const by = own ?? nextBy;
        const f = by ? keep(fact(by === "state" ? "a state agency" : `the ${by}`, quote)) : undefined;
        if (f && by) electricalIssuer = { ...f, by };
      }
      if (!counter && channelLine && COUNTER.test(s) && !EMAIL.test(s) && !DIGITAL_WORDS.test(s)) counter = keep(fact("at the counter / by mail", s));
    }
  }

  const portalShape = Boolean(portalHost) || staffOpens || uploads;
  let kind: PermitSubmissionChannel["kind"] = null;
  let basis: SubmissionStepFact | undefined;
  // An inbox the application is sent to is a channel by itself: "submit by email to X" is email.
  if (digital || inbox) {
    if (inbox && portalShape) { kind = "email_then_portal"; basis = inbox; }
    else if (inbox) { kind = "email"; basis = inbox; }
    else { kind = "portal"; basis = digital; }
  } else if (counter) {
    kind = "counter_mail"; basis = counter;
  }
  if (!kind && !unread.length) return null;
  const digitalKind = kind === "portal" || kind === "email" || kind === "email_then_portal";
  return {
    kind,
    ...(basis ? { basis } : {}),
    ...(inbox && kind !== "portal" ? { inbox } : {}),
    ...(portalHost && kind !== "email" && kind !== "counter_mail" ? { portalHost } : {}),
    ...(account && kind !== "counter_mail" ? { account } : {}),
    ...(fileRules.length ? { fileRules } : {}),
    ...(electricalIssuer ? { electricalIssuer } : {}),
    // Outranked only when ANOTHER page lists the counter: a digital page's own "some projects are
    // permitted over-the-counter" is not a competing channel (first live read, 2026-11-29).
    ...(digitalKind && counter && basis && counter.sourceUrl !== basis.sourceUrl ? { outranked: { ...counter, kind: "counter_mail" as const } } : {}),
    ...(unread.length ? { unread } : {}),
    personVerified: false,
  };
}

const KIND_WORDS: Record<NonNullable<PermitSubmissionChannel["kind"]>, string> = {
  portal: "online (the city's own system)",
  email_then_portal: "email first, then the online system the staff open",
  email: "by email",
  counter_mail: "at the counter or by mail",
};
/** The owner-facing summary: what was read, what was refused, and what a person must confirm. */
export function submissionSummary(s: PermitSubmissionChannel | null | undefined): string {
  if (!s) return "";
  const parts: string[] = [];
  if (s.kind && s.basis) parts.push(`Read on ${hostOf(s.basis.sourceUrl)}: submitted ${KIND_WORDS[s.kind]}.`);
  if (s.inbox) parts.push(`Inbox: ${s.inbox.value}.`);
  if (s.portalHost) parts.push(`Online system: ${s.portalHost.value}.`);
  if (s.account) parts.push(`Account: ${s.account.value}.`);
  if (s.fileRules?.length) parts.push(`${s.fileRules.length} file rule${s.fileRules.length === 1 ? "" : "s"} stated.`);
  if (s.electricalIssuer) parts.push(`Electrical permit: issued by ${s.electricalIssuer.value}.`);
  if (s.outranked) parts.push(`Another page lists a counter / mail address; the page describing online submittal outranks it.`);
  for (const u of s.unread ?? []) parts.push(`Site refused automated read: ${u.url} — a person must check it.`);
  parts.push("Found from the source, not confirmed by a person: a person confirms where the filing goes before anything is filed.");
  return parts.join(" ");
}
function hostOf(u: string): string { try { return new URL(u).hostname; } catch { return u; } }
