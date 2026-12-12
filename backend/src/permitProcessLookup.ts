// THE PER-JOB PERMIT-PROCESS LOOKUP (B11; operator steer 2026-09-25: "It needs to look up the right
// stuff per job"). One lookup, run when a project names an AHJ with no process of its own — at
// project creation (the QC trigger), not at stage time — answering, for ANY AHJ in any state:
//   who issues the permits (the agency), how the work is permitted (combo vs separate), which portal
//   and which record type each permit files under, which documents/forms each permit needs, and
//   what each permit costs.
//
// It survives the failure modes seen on 2026-09-25:
//   - a 180 s abort: TWO calls (process; documents + fees), each with its own timeout, so an abort
//     loses one part, never both, and the part that returned is kept;
//   - max_tokens truncation: compact JSON with short quotes and a generous budget; a cut-off answer
//     whose JSON does not parse is NOT FOUND, never a partial guess;
//   - a help page taken for a portal: every portal answer goes through the same information-page
//     predicate the stage uses (portalChannel.isInformationalPageUrl) and is refused if it is one.
// Recall round (2026-09-26, the Jefferson shape: a city whose permits its COUNTY issues):
//   - ASK THE AGENCY THAT ISSUES EACH PERMIT: documents/fees and the portal are asked of the top-level
//     agency, else of each per-permit cited agency (≤ 2 groups), else the AHJ; an agency every permit
//     cites is lifted to the top level (liftAgreedAgency). A PREREQUISITE office ("City Hall first,
//     then the County") is never the agency (namesOnlyAsPrerequisite) — it lands as a cited note.
//   - THE PORTAL IS ITS OWN GROUNDED STEP, reading the agency's pages, through ONE door
//     (acceptPortal: cited + portalChannel.hostFitsTrackAndEntity on the permit track — never a
//     utility portal, never a help page); a form's title is never a record type (acceptRecordType).
//   - documents/fees read pages too (fee schedules are PDFs); a page the lookup OPENED counts as seen.
// And it says NOT FOUND instead of guessing: every answer needs a source URL the search returned
// and the words on that page that state it — the quote must itself carry the answer (the agency's
// name, the fee's amount, the structure's words). Nothing from model memory is ever kept.
//
// Output lands 'seeded' through permitProcess.savePermitProcessLookup (a person's verified row is
// never overwritten), and its fees land through feeSchedules.saveFeeSchedule — including the
// DELEGATION (City of Jefferson's fees are collected by Marion County) the fee researcher had read
// and then discarded.
import type { BatteryPermittingAnswer, BatteryPermittingKind, CitedFact, LLMProvider, PermitFeeAnswer, PermitFilingChannel, PermitFilingChannelKind, PermitFilingRule, PermitProcessDiscipline, PermitProcessLookup, PermitProcessPermitAnswer, PermitSecondStageAnswer, PermitSubmissionChannel, WebLookupResult } from "../../shared/src/types";
import type { AppDb } from "./db";
import { quoteNamesSystem } from "./secondStage";
import { hostFitsTrackAndEntity, isInformationalPageUrl, isPathTenantedHost, portalUrlsInText, isPermitPlatformUrl, isVendorDomain, isVendorRootOrMarketing, portalHostOf, portalTenantKey, portalTenantOf, salesforceTenantKind, trackSafeUrl, type PortalEntity } from "./portalChannel";
import { ahjNameCore, channelPhrase, getPermitProcessLookup, normalizeAhjName, savePermitProcessLookup, servingIssuerNamed, stateRulesFor, trackIssuer, unknownStateAuthorityName, ZONING_SIGNOFF } from "./permitProcess";
import { CONNECTOR_WORDS, DEPARTMENT_WORDS, GENERIC_ORG_WORDS, agencyNameKey, sameAgencyName, stripDepartmentPhrase } from "./agencyName";
// Re-exported: the agency-name identity helpers moved to agencyName.ts (pure, no lookup stack) so
// permitProcess can ask the same question without importing this module back (a cycle).
export { agencyNameKey, sameAgencyName };
import { logger } from "./logger";
import { isOfficialSourceHost } from "../../shared/src/officialSource";
import { officialAuthorityHosts, vouchNamesFor } from "./officialAuthorityHosts";
import { findSiteVouches, mergeVouches, type SiteVouch } from "./governmentVouches";
import { stampOfficialLookupFacts } from "./lookupFactTiers";
import { bracketDescribesPercentOfCost, feeLedgerFromPages, feeScheduleProfileKey, saveFeeSchedule } from "./feeSchedules";
import { stateSurchargeRuleFor } from "./stateFeeRules";
import { parseBracketRow } from "./pdfTables";
import { candidateNamedBy, chooseRecordType, classifyDocument, datedFeeScheduleLinks, newestLinkedFeeSchedules, priorYearOfFeeSource, DOCUMENT_URL, staleOrOtherFeeSource, detectPlatform, documentLinks, excerptFor, extractCodeEditions, extractFilingRules, extractPrerequisites, selectFilingRules, submittalGuideLinks, isAgencyOwnDomain, isAgencyOwnUrl, isOfficialAgencyHost, linksAnotherModule, platformOfUrl, readPortalCatalog, registrableDomain, resolvePortalFromPages, solarRecordTypeCandidates, tenantContradictsAgency, wordsNameAnotherJurisdiction, type PortalCatalog, type PortalResolution, type RecordTypeCandidate } from "./permitPlatformCatalog";
import { createPageReader, feeLinePrintedTogether, isRefusal, quoteOnPage, type PageReader, type ReadPage } from "./agencyPageReader";
import { documentFetchDisabled } from "./documentFetch";
import { extractSubmissionChannel, submissionSummary, submittalFollowUps } from "./submissionChannel";
import { classifyPrerequisites } from "./permitProcessPrerequisites";
import { quoteStatesReviewTime } from "./citedReviewTime";
export { registrableDomain };

export const PROCESS_LOOKUP_SYSTEM = `You look up how RESIDENTIAL ROOFTOP SOLAR PV permits are issued for ONE jurisdiction in the United States.
Answer for the NAMED jurisdiction only (a same-named place in another county or state is a different place).

Find, with web search (search several times with different queries: the city, its county building inspection, the state ePermitting pages, the portal's public records):
1. issuingAgency — the agency that issues this jurisdiction's residential building/structural and electrical permits. A city without its own building program is often served by its COUNTY's building-inspection division or by the state; say which, exactly as the source names it (e.g. "Marion County").
2. permitStructure — "separate" when a PV system needs a structural/building permit AND a separate electrical permit; "combo" when one permit covers both.
3. permits — one entry per permit the job needs (discipline "structural", "electrical", or "combo"), each with:
   - portalUrl: the ONLINE PORTAL where that permit is APPLIED FOR (a citizen-access / permitting-system entry page). NEVER an information, help, FAQ or guide page, and NEVER a PDF.
   - recordType: the RECORD TYPE selected when applying ONLINE on that portal (e.g. Accela's "Residential Structural"), as the portal or a public record on it shows it. A paper application FORM's title is NOT a record type — if you only find form titles, set recordType to null.
   - issuingAgency: the agency that issues THIS permit, when it differs by permit.
   - channel: HOW this permit is filed, as the page says it: "portal" (applied for online), "email" (value: the address the page gives), "in_person" (value: the office or counter, e.g. "City Hall"), "mail" (value: the address or office, if given), or "with_other_permit" (value: the permit it is filed with, e.g. "Building"). A page that says the permit is bought or brought in at an office is "in_person" even when the city also has a portal for OTHER permits.
   - alternateChannels: other ways the SAME page says this permit may be filed ("you may also fax, email, mail or bring it in"), each cited the same way; [] when none.

Where answers may come from: the jurisdiction's own site; its county's building-inspection site; the state building agency; the permitting portal's public pages and public permit records.

4. prerequisites — a step at ANOTHER office that must happen BEFORE the application is filed or the permit is issued ("submit to City Hall first, then to the County", a zoning sign-off). A prerequisite office is NOT the issuing agency: the issuing agency is the one that issues the permit. What happens AFTER the permit is approved or issued (copies of approved plans, inspections, final, occupancy) is NEVER a prerequisite. Take prerequisites only from pages about THIS permit (residential solar / electrical / building) — never from another permit type's page (basement, deck, fence, pool…). List each step once, however many pages repeat it.
   groundMountZoning — how this jurisdiction permits a residential GROUND-MOUNTED array (not on a roof): "required" when a page says it needs a zoning / land-use approval (a zoning permit, setback or accessory-structure review, planning sign-off) beside the building permit; "not_required" when a page says it does not. null when no page says so — never inferred from the rooftop answer.

5. batteryPermitting — how this jurisdiction permits a residential BATTERY / energy storage system (ESS) added to a PV system, as its pages say it: each of "sameReview" (reviewed in the same PV permit / plan review), "separatePermit" (its own storage / battery permit or packet), "fireReview" (a fire department / district review or permit), "fireApprovalLetter" (a fire approval letter submitted with the application) that a page states, with the agency and the documents it names. [] when no page says.
   reviewTime — the review / processing time a page states for this permit ("Allow 10 business days for review"), in its words. null when none does.

EVERY value carries "sourceUrl" (a page your search returned or you opened) and "quote" (the exact words on that page that state it, under 250 characters, containing the answer itself). If you cannot find a page that states it, set "value": null and say what you searched in "notFound". Never answer from memory. Never guess.

Return ONLY JSON (no prose):
{"issuingAgency": {"value": "<agency>"|null, "sourceUrl": "", "quote": "", "notFound": ""},
 "batteryPermitting": [{"value": {"kind": "sameReview"|"separatePermit"|"fireReview"|"fireApprovalLetter", "agency": "", "documents": []}, "sourceUrl": "", "quote": ""}],
 "reviewTime": {"value": "<as the page says it>"|null, "sourceUrl": "", "quote": "", "notFound": ""},
 "permitStructure": {"value": "separate"|"combo"|null, "sourceUrl": "", "quote": "", "notFound": ""},
 "prerequisites": [{"value": "<the step, naming the office>", "sourceUrl": "", "quote": ""}],
 "groundMountZoning": {"value": "required"|"not_required"|null, "sourceUrl": "", "quote": "", "notFound": ""},
 "permits": [{"discipline": "structural"|"electrical"|"combo", "label": "<permit name>",
   "issuingAgency": {"value": ..., "sourceUrl": "", "quote": ""},
   "portalUrl": {"value": "<url>"|null, "sourceUrl": "", "quote": "", "notFound": ""},
   "recordType": {"value": "<type>"|null, "sourceUrl": "", "quote": "", "notFound": ""},
   "channel": {"value": {"kind": "portal"|"email"|"in_person"|"mail"|"with_other_permit", "value": "<url | address | office | permit>"}|null, "sourceUrl": "", "quote": "", "notFound": ""},
   "alternateChannels": [{"value": {"kind": "...", "value": "..."}, "sourceUrl": "", "quote": ""}]}]}`;

/** PROCESS_LOOKUP_SYSTEM, plus — where a state rule names a state issuer (New Mexico CID, issue #44)
 *  — whether THIS jurisdiction runs its own building program or is served by that agency, and where
 *  an unincorporated address's zoning goes. This is how a state-served AHJ the seeded list does not
 *  name gets found (permitProcess.stateTradeIssuerFor reads the cited answer). */
export function processLookupSystemFor(state: string): string {
  const rules = stateRulesFor(state);
  const st = rules.stateTradeIssuer;
  // A STATE WITH NO SINGLE STATE ISSUER, whose rule names who issues for a city without its own program
  // (Oregon: the county or BCD, issue #171) — the same cited question, so a served city's form is not
  // searched for under its name (permitProcess.servedByStateIssuer). No zoning / unincorporated-county
  // questions: those are the state-issuer flow's (New Mexico).
  if (!st && rules.defaultIssuer) {
    return `${PROCESS_LOOKUP_SYSTEM}

IN THIS STATE A CITY MAY NOT RUN A BUILDING PROGRAM OF ITS OWN: where it does not, ${rules.defaultIssuer.value} issues its permits. Also answer, cited the same way (sourceUrl + quote), in the same JSON object:
5. buildingProgram — "own" when this jurisdiction runs its OWN building program (its own building official / building department issues building permits); "state" when it does not and ${rules.defaultIssuer.value} issues its building and electrical permits. The quote must say which and, for "state", name that issuing office (the county's or the state agency's list of the jurisdictions it serves, or the jurisdiction's own permit page).
Add to the JSON:
 "buildingProgram": {"value": "own"|"state"|null, "sourceUrl": "", "quote": "", "notFound": ""}`;
  }
  if (!st) return PROCESS_LOOKUP_SYSTEM;
  return `${PROCESS_LOOKUP_SYSTEM}

THIS STATE HAS A STATE BUILDING AGENCY, ${st.value}: it is the building official wherever a jurisdiction has not taken on its own building program. Also answer, cited the same way (sourceUrl + quote), in the same JSON object:
5. buildingProgram — "own" when this jurisdiction runs its OWN building program (its own building official issues building permits); "state" when ${st.value} issues its building and electrical permits and the jurisdiction only reviews zoning / the site plan. The quote must say which (the state agency's jurisdiction list, or the jurisdiction's own permit page).
6. When "state": record the jurisdiction's zoning compliance / site-development review as a prerequisites entry naming its office. The state agency's information pages are sources, never a portalUrl.
7. unincorporatedZoning — for a city, town or village: the COUNTY office that reviews zoning for an address in the unincorporated county outside its limits, as a page names it; null when none does.
Add to the JSON:
 "buildingProgram": {"value": "own"|"state"|null, "sourceUrl": "", "quote": "", "notFound": ""},
 "unincorporatedZoning": {"value": "<county office>"|null, "sourceUrl": "", "quote": "", "notFound": ""}`;
}

export const DOCS_FEES_LOOKUP_SYSTEM = `You look up, for ONE issuing agency, what a RESIDENTIAL ROOFTOP SOLAR PV permit application must include and what each permit costs.

For each permit named in the request (structural and/or electrical, or one combo permit):
- documents: the documents and NAMED forms the agency requires for that permit (e.g. "plan set", "prescriptive solar checklist (BCD 440-5952)", a named application form). Only what a source says the agency requires.
- fee: the agency's fee for THIS job (the request gives the system's DC kW, AC kVA and permit path). Give the total for the permit when the schedule prices it ("amountUsd"), the "basis" in words (e.g. "flat fee for prescriptive-path PV", "tier 5.01-15 kVA"), and "lines" (each printed line with its amount, including any state surcharge the same source states). For a tiered electrical fee also give "tiers": [{"maxKva": <number>, "amountUsd": <number>, "label": "<printed tier>"}].

You may OPEN (web_fetch) a few result pages — the agency's own fee schedule (often a PDF), its solar or permit checklist, its application page. Open only the agency's (or its state building agency's) own pages.

EVERY value carries "sourceUrl" (a page your search returned or you opened — the agency's own fee schedule or form is best) and "quote" (the exact printed words, under 250 characters; for a fee the quote must contain the amount). If a source does not state it, "value": null with "notFound". Never answer from memory. Never guess.

prerequisites: only a step at another office that must happen BEFORE filing or issuance, from a page about THIS permit — never what happens after the permit is approved / issued, never another permit type's (basement, deck, fence…) page.

Return ONLY JSON:
{"permits": [{"discipline": "structural"|"electrical"|"combo",
  "documents": {"value": ["..."]|null, "sourceUrl": "", "quote": "", "notFound": ""},
  "fee": {"value": {"amountUsd": <number>|null, "basis": "", "lines": [{"label": "", "amountUsd": <number>}], "tiers": [{"maxKva": <number>, "amountUsd": <number>, "label": ""}]}|null, "sourceUrl": "", "quote": "", "notFound": ""}}]}`;

export const PORTAL_LOOKUP_SYSTEM = `You find WHERE ONE issuing agency takes RESIDENTIAL ROOFTOP SOLAR PV permit applications online, and the record type chosen there.

Start from the agency's own building/permit pages (they usually say "apply online at <portal>"); OPEN (web_fetch) them to read the link. A state-run or shared portal (a state ePermitting system, a county's citizen-access portal used by the cities it serves) is the right answer when the agency's own page says applications go there.

For each permit named in the request:
- portalUrl: the ONLINE PORTAL's entry page where that permit is APPLIED FOR (a citizen-access / self-service / permitting-system page). NEVER an information, help, FAQ or guide page, NEVER a PDF, and NEVER a utility's interconnection / net-metering portal.
- recordType: the record / permit type selected when applying ONLINE on that portal, in the portal's or the agency's own words (e.g. "Residential Electrical - Solar"). A paper application FORM's title is NOT a record type — if you only find form titles, set it to null.
- channel: HOW the agency's page says this permit is filed — "portal", "email" (value: the address), "in_person" (value: the office), "mail", or "with_other_permit" (value: the permit it rides in). When the page says it is emailed or bought / brought in at an office, say so here and set portalUrl to null: a link on that page to an inspection scheduler, a payment page or another permit's portal is NOT this permit's portal.
- alternateChannels: other ways the same page lists ("may also be faxed, emailed, mailed or brought in"), each cited; [] when none.
- secondStage: ONLY when the agency's page says the application is made (and its fee paid) FIRST and the plans / documents are then uploaded in ANOTHER, separately named system that the agency opens for the applicant (for example by an emailed invitation): value {"system": the system's name as the page names it, "trigger": what opens it, in the page's words, e.g. "an invitation email after the fee is paid"}; the quote must name that system. Plans uploaded in the same portal as the application are NOT a second stage: null.

EVERY value carries "sourceUrl" (a page your search returned or you opened) and "quote" (the exact words on that page that state it, under 250 characters: for a portal, the words naming or linking it; for a record type, the words naming it). If no page states it, "value": null with "notFound". Never answer from memory. Never guess.

prerequisites: only a step at another office that must happen BEFORE filing or issuance, from a page about THIS permit — never what happens after the permit is approved / issued, never another permit type's (basement, deck, fence…) page.

Return ONLY JSON:
{"permits": [{"discipline": "structural"|"electrical"|"combo",
  "portalUrl": {"value": "<url>"|null, "sourceUrl": "", "quote": "", "notFound": ""},
  "recordType": {"value": "<type>"|null, "sourceUrl": "", "quote": "", "notFound": ""},
  "channel": {"value": {"kind": "portal"|"email"|"in_person"|"mail"|"with_other_permit", "value": "<url | address | office | permit>"}|null, "sourceUrl": "", "quote": "", "notFound": ""},
  "alternateChannels": [{"value": {"kind": "...", "value": "..."}, "sourceUrl": "", "quote": ""}],
  "secondStage": {"value": {"system": "<name>", "trigger": "<what opens it>"}|null, "sourceUrl": "", "quote": "", "notFound": ""}}],
 "prerequisites": [{"value": "<a step at another office>", "sourceUrl": "", "quote": ""}]}`;

type RawFact = { value?: unknown; sourceUrl?: unknown; quote?: unknown; notFound?: unknown } | null | undefined;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim());
const words = (s: string) => str(s).toLowerCase().replace(/[^a-z0-9.]+/g, " ").split(" ").filter((w) => w.length > 2 && !["the", "and", "for", "city", "county", "of"].includes(w));

function parseJsonLoose(text: string): Record<string, unknown> | null {
  const t = str(text);
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(t.slice(start, end + 1)) as Record<string, unknown>; } catch { return null; }
}

/** A cited answer is kept only when it has a real source, a quote, the source is one the search
 *  returned (when we know them), and the quote itself supports the value. */
export function acceptCited<T>(
  raw: RawFact,
  opts: { seenUrls: string[]; supports: (value: T, quote: string) => boolean; coerce: (v: unknown) => T | null; what: string },
): CitedFact<T> {
  const notFound = (why: string): CitedFact<T> => ({ value: null, sourceUrl: str(raw?.sourceUrl), quote: str(raw?.quote).slice(0, 300), origin: "lookup", notFound: why });
  if (!raw || raw.value == null || raw.value === "") return notFound(str(raw?.notFound) || `no source stated the ${opts.what}`);
  const value = opts.coerce(raw.value);
  if (value == null) return notFound(`the ${opts.what} returned was not usable`);
  const sourceUrl = str(raw.sourceUrl);
  const quote = str(raw.quote).slice(0, 300);
  if (!/^https?:\/\//i.test(sourceUrl) || quote.length < 8) return notFound(`the ${opts.what} came without a source page and its words — not kept`);
  const host = portalHostOf(sourceUrl);
  // EVERY source — a portal citing its own entry page included — must be a page the search returned
  // or the lookup opened (seenUrls carries both). The old exemption let a known-platform URL cite
  // itself unseen, which is a door for a remembered URL ("aca.accela.com/<tenant>"); and an empty
  // seen list is not a pass.
  if (!opts.seenUrls.some((u) => portalHostOf(u) === host)) {
    return notFound(`the ${opts.what}'s source (${host}) is not a page the search returned — not kept`);
  }
  if (!opts.supports(value, quote)) return notFound(`the quoted words do not state the ${opts.what} ("${quote.slice(0, 80)}")`);
  return { value, sourceUrl, quote, origin: "lookup" };
}

// A CALL TO APPLY on the page that links the (already attested) portal: "Apply for a Permit", "Building
// Permits Apply Now", "Here you will be able to submit permits" (bot-vs-research 2026-11-10: three city
// portals were refused for these words). The host must still be attested and rule 5 still holds; this
// only answers "do the words say this link is where you apply".
const APPLY_CALL = /\bapply (?:now|here|for (?:a |an |your )?(?:[a-z]+ )?permits?)\b|\bsubmit (?:your |a |an )?(?:[a-z]+ )?(?:permits?|permit applications?|plans)\b/i;
// The DISTINCTIVE words of a name must be in the quote ("Marion" of "Marion County Public Works –
// Building Inspection Division"); the generic organisational words need not be.
const supportsName = (value: string, quote: string) => {
  const w = words(value).filter((x) => !GENERIC_ORG_WORDS.has(x));
  const q = quote.toLowerCase();
  const need = w.length ? w : words(value);
  return need.length > 0 && need.every((x) => q.includes(x));
};
// A PREREQUISITE IS NEVER THE ISSUING AGENCY (Jefferson, OR: "Structural permits must be submitted
// to City Hall first before going to the County"). A quote whose every mention of the value sits in
// a prerequisite clause — named BEFORE a "first"/"before going to" marker, or as a zoning/land-use
// sign-off — does not state that the value ISSUES the permit. A name AFTER the marker (the county it
// then goes to) is the destination and still counts.
const PREREQ_MARKER = /\bfirst\b[^.;]{0,40}?\b(?:before|then|prior to)\b|\bbefore (?:going|submitting|applying|being (?:sent|submitted)|it goes|they go) to\b|\bprior to (?:submitting|applying|going|(?:the )?submittal|(?:the )?submission|filing)\b|\bmust be (?:paid|submitted|approved|obtained|completed) (?:prior to|before)\b/i;
export function namesOnlyAsPrerequisite(value: string, quote: string): boolean {
  const need = words(value).filter((x) => !GENERIC_ORG_WORDS.has(x));
  const w = need.length ? need : words(value);
  if (!w.length) return false;
  const mentions = str(quote).split(/(?<=[.;!?])\s+/).filter((s) => w.every((x) => s.toLowerCase().includes(x)));
  if (!mentions.length) return false;
  return mentions.every((s) => {
    const low = s.toLowerCase();
    const at = Math.min(...w.map((x) => low.indexOf(x)));
    const m = PREREQ_MARKER.exec(s);
    if (m && at < m.index) return true;
    return ZONING_SIGNOFF.test(s) && !/\bissu/i.test(s);
  });
}
const supportsAgency = (value: string, quote: string) => supportsName(value, quote) && !namesOnlyAsPrerequisite(value, quote);
// THE AGENCY'S OWN PAGE STATES IT (bot-vs-research 2026-11-10): a city's page that says "Trade permits,
// such as electrical, are obtained separately" or "The Building Safety Division utilizes an online permit
// portal" does not repeat the city's name; the page's own host carries it. Kept only when the source
// host is the value's OWN domain (isAgencyOwnDomain, every TLD, never merely .gov), the words are about
// obtaining / applying for / submitting a permit there, they name no other jurisdiction and no state
// body (unless the value is one), and every distinctive word the host does not carry is in the words.
const ISSUED_HERE = /\bpermits?\b[^.;]{0,80}?\b(?:obtain\w*|issu\w*|appl(?:y|ied|ies|ication)|submi\w*|purchas\w*|portal)\b|\b(?:obtain\w*|issu\w*|apply|submi\w*|purchas\w*)\b[^.;]{0,80}?\bpermits?\b/i;
export function agencyStatedOnOwnPage(value: string, quote: string, sourceUrl: string, state?: string): boolean {
  if (supportsAgency(value, quote)) return true;
  const host = portalHostOf(sourceUrl);
  if (!host || !isAgencyOwnDomain(host, [value], state)) return false;
  const q = str(quote);
  if (!ISSUED_HERE.test(q) || namesOnlyAsPrerequisite(value, q)) return false;
  if (/\bstate\b/i.test(q) && !/\bstate\b/i.test(value)) return false;
  if (wordsNameAnotherJurisdiction(q, [value])) return false;
  const label = host.replace(/^www\./, "").replace(/[^a-z0-9]/g, "");
  return words(value).filter((x) => !GENERIC_ORG_WORDS.has(x) && !label.includes(x)).every((x) => q.toLowerCase().includes(x));
}
const supportsPrerequisite = (value: string, quote: string) =>
  (PREREQ_MARKER.test(quote) || ZONING_SIGNOFF.test(quote) || /\b(?:approv|sign[- ]?off|clearance)/i.test(quote)) && words(value).some((w) => quote.toLowerCase().includes(w));

// "A host where one instance serves many agencies" and "a vendor's domain" are portalChannel's
// isPathTenantedHost / isVendorDomain — ONE definition each (lookup-close-5 MF2: this door kept its
// own two lists beside the catalog's and the platform list's, and mygov.us / mygovernmentonline.org /
// geocivix / bsaonline fell between them).
/** ONE door for a portal URL, used by the process part and the portal step alike: cited (acceptCited:
 *  a real source the search/fetch returned, words that name it), SOMEWHERE AN APPLICATION IS FILED,
 *  and on the PERMIT track (rule 5, portalChannel.hostFitsTrackAndEntity: never a utility /
 *  interconnection portal, never a help/guide page or document). */
// A PLATFORM PAGE CITING ITSELF (lookup-recall-2, R3): a portal URL whose own page WE READ and whose
// markers name a permit platform (ACA / EnerGov / …) — e.g. an Accela Citizen Access tenant on the
// city's own domain, cited by itself with its menu words ("Building Application Engineering
// Application …") — supports itself: our read attests what it is, not the model's quote. It still
// passes the attestation above and rule 5 below (a utility portal or a help page never passes).
// `platformPages` holds the URLs we read and found a platform on (host, and tenant on a shared host).
// ── THE ONE PORTAL DOOR (lookup-close-4, D1) ───────────────────────────────────────────────
// Four rounds patched the portal doors one path at a time (the process part, the portal step, the
// page-read resolver, the model-cited catalog) and each time a sibling path lacked the last guard.
// Now ONE function judges EVERY candidate at the ONE place a permit's portalUrl is assigned
// (finalPortal in runPermitProcessLookup), whatever its source, and the parse-time doors are the
// same function with what they know at parse time. It asks, in order:
//   (a) RULE 5 — hostFitsTrackAndEntity on the permit track: never a utility / interconnection
//       portal, never a help page or a document; a Salesforce site only on the government
//       allowlist or a human-VERIFIED KB row for this AHJ (ctx.entity).
//   (b) ATTESTATION — the portal's own host (its tenant, on a shared host) is a search result or a
//       page the model fetched or we read; or the agency's own seen page, on the same organisation's
//       domain, quotes a link on that domain (eba6fa0); or a page WE READ links exactly this URL
//       (0b5c967: the resolver's evidence, now an explicit kind, ctx.agencyLinks). A citing page
//       that merely says "apply online" never vouches for a URL the model wrote itself.
//   (c) JURISDICTION TYPE — a tenant, an own-domain label or the quote's words whose type word
//       contradicts the type of the jurisdiction that ISSUES THIS PERMIT is another jurisdiction's
//       portal: for a permit the AHJ / its top-level agency issues, ctx.typeNames = [AHJ, top agency]
//       (MARIONCOUNTY is never the City of Marion's own portal, whoever cites it); for a permit
//       another cited agency issues, that agency alone (its portal serves only its permit).
//   (d) THE SOURCE IS NAMED: the decision carries where the portal came from and what attested it,
//       and the caller writes it into the saved notes.
export type PortalCandidateSource = "process part" | "portal step" | "agency page (our read)";
export interface PortalDoorContext {
  /** Search results, pages the model fetched, pages we read. */
  seenUrls: string[];
  /** URLs we read whose own markers name a permit platform (the R3 self-citation door). */
  platformPages?: string[];
  /** Links on pages WE read (page -> href): a page we read linking exactly the URL attests it. */
  /** Links on the pages we read; `printed`: an address PRINTED in the words of a page or document we
   *  read on the agency's own official domain (a checklist PDF that prints the portal's address). */
  agencyLinks?: Array<{ page: string; href: string; printed?: boolean }>;
  /** Every name in play (the AHJ, the top agency, this permit's agency) — their distinctive keys. */
  names?: string[];
  /** The names whose jurisdiction TYPE the portal must not contradict (see (c)); no type check when empty. */
  typeNames?: string[];
  /** This AHJ's KB evidence (verified rows) for rule 5's Salesforce carve-out and the verified-portal rule. */
  entity?: PortalEntity | null;
}
/** Why the door refused: OUTRIGHT — rule 5, the vendor's own site, a deep link into another module,
 *  the issuer's jurisdiction type — no further evidence changes it, so the caller neither reads that
 *  tenant's pages nor its catalog (lookup-close-5 MF1); or for want of evidence (unattested / uncited),
 *  which a later search result or a page we read may supply; or "none" (nothing claimed). */
export type PortalRefusal = "rule5" | "vendor" | "module" | "type" | "unattested" | "uncited" | "none";
export const OUTRIGHT_REFUSALS: ReadonlySet<PortalRefusal | "ok"> = new Set<PortalRefusal | "ok">(["rule5", "vendor", "module", "type"]);
export interface PortalDecision {
  fact: CitedFact<string>;
  source: PortalCandidateSource;
  /** How the accepted portal's host was attested (null when refused). */
  attestedBy: string | null;
  /** "ok", or why it was refused (PortalRefusal). */
  code: PortalRefusal | "ok";
}
export function acceptPortalForPermit(raw: RawFact, source: PortalCandidateSource, ctx: PortalDoorContext): PortalDecision {
  const claimed = str(raw?.value);
  const url = /^https?:\/\//i.test(claimed) ? claimed : "";
  // A portal refused for want of EVIDENCE (unattested / uncited) was still NAMED by a source: the
  // fact keeps the claim (CitedFact.claimed), so "named, not kept" is never read as "nothing named"
  // (permitProcess.statewidePortalFor — portal-truth D1).
  const refused = (code: PortalRefusal, notFound: string): PortalDecision => ({
    fact: { value: null, sourceUrl: str(raw?.sourceUrl), quote: str(raw?.quote).slice(0, 300), origin: "lookup", notFound, ...(url && (code === "unattested" || code === "uncited") ? { claimed: url } : {}) },
    source, attestedBy: null, code,
  });
  const host = portalHostOf(url);
  const quote = str(raw?.quote).slice(0, 300);
  const platformPages = ctx.platformPages ?? [];
  let attestedBy: string | null = null;
  if (host) {
    // THE OUTRIGHT QUESTIONS FIRST — no search result or page read changes their answer, and the
    // caller reads a refused tenant's pages for nothing (close-5 MF1).
    // (a) RULE 5, with this AHJ's verified evidence when the caller has it.
    const fit = hostFitsTrackAndEntity("building", ctx.entity ?? null, url, "research");
    // A vendor's marketing page ("…/solutions/…", #165) is also an information page; the refusal is
    // the same, and the reason names the more specific answer (a'') below.
    const vendorSite = isVendorDomain(host) && isVendorRootOrMarketing(url);
    if (!fit.fits && !(fit.code === "not_a_portal" && vendorSite)) {
      return refused("rule5", fit.code === "not_a_portal" ? `${url} is an information page, not an application portal — not kept` : `${fit.reason} — not kept`);
    }
    // (a'') THE VENDOR'S OWN SITE (lookup-close-6 MF4): a permit-software vendor's marketing page
    // (www.tylertech.com/products/…, www.cityview.com/solutions/permitting — its words say "online
    // permit portal") or a shared instance naming no tenant is nobody's application portal, whoever
    // cites it — the same predicate the page-read resolver asks (isVendorRootOrMarketing). A platform
    // host was exempt from the information-page rule, so nothing else asked this at the door.
    if (vendorSite) {
      return refused("vendor", `${url} is the permit-software vendor's own site (its marketing / root page, or a shared instance naming no tenant), not an agency's application portal — not kept`);
    }
    // (a') A DEEP LINK INTO ANOTHER MODULE of the tenant (module=Licenses / Enforcement …, close-2
    // V8b) is not the permit portal, whoever cites it — the same predicate the page-read resolver asks.
    if (linksAnotherModule(url)) {
      return refused("module", `${url} is a deep link into another module of the portal (licences / enforcement / business …), not where a permit is filed — not kept`);
    }
    // (c) JURISDICTION TYPE against the issuer of THIS permit.
    const typeNames = (ctx.typeNames ?? []).filter(Boolean);
    if (typeNames.length) {
      const names = [...new Set([...typeNames, ...(ctx.names ?? [])].filter(Boolean))];
      const byTenant = tenantContradictsAgency(url, names, typeNames);
      const byWords = wordsNameAnotherJurisdiction(quote, names, typeNames);
      if (byTenant || byWords) {
        return refused("type", `${url} is another jurisdiction's portal (${byTenant ? "its tenant / domain" : "the words citing it"} name a different jurisdiction type than ${typeNames.join(" / ")}, which issues this permit) — not kept`);
      }
    }
    // (b) THE PORTAL'S OWN HOST MUST BE ATTESTED (close MF2): a search result or a page the lookup
    // opened on that host — on a path-tenanted host (one Accela / citizenserve / MyGov instance
    // serving many agencies) that same TENANT. The one other page-quoted attestation: the AGENCY'S
    // OWN page (a seen source on the same organisation's domain, never a vendor's) quotes a link on
    // that organisation's domain — a county page linking citizenaccess.<county>.gov. A vendor-hosted
    // URL (aca-prod.accela.com/<tenant>, *.tylerhost.net, <tenant>.geocivix.com) written into a page's
    // quote is the model's word, not the page's — unless a page WE read links it (agencyLinks).
    const shared = isPathTenantedHost(host);
    const sourceHost = portalHostOf(str(raw?.sourceUrl));
    const seenSelf = ctx.seenUrls.some((u) => portalHostOf(u) === host && (!shared || portalTenantKey(u) === portalTenantKey(url)));
    const ownDomainLink = !shared && !isVendorDomain(host) && registrableDomain(host) === registrableDomain(sourceHost)
      && quote.toLowerCase().includes(host) && ctx.seenUrls.some((u) => portalHostOf(u) === sourceHost);
    const linkedFrom = (ctx.agencyLinks ?? []).find((l) => (l.printed ? printedKey(l.href) === printedKey(url) : pageKey(l.href) === pageKey(url)));
    attestedBy = seenSelf ? (shared ? "its tenant on the shared host was a search result / a page opened or read" : "its host was a search result / a page opened or read")
      : ownDomainLink ? `the agency's own seen page (${sourceHost}) quotes this link on its own domain`
        : linkedFrom ? (linkedFrom.printed ? `a page or document we read on the agency's own domain prints it (${linkedFrom.page})` : `a page we read links it (${linkedFrom.page})`) : null;
    if (!attestedBy) {
      return refused("unattested", `the portal ${url} was never returned by the search, opened by the lookup, or linked by a page we read${shared ? " (that tenant on the shared host)" : ""} — not kept`);
    }
  }
  const portal = acceptCited<string>(raw, {
    seenUrls: ctx.seenUrls, what: "portal", coerce: (v) => (/^https?:\/\//i.test(str(v)) ? str(v) : null),
    // A portal's own page, or a page that names the portal's host.
    supports: (v, q) => {
      const h = portalHostOf(v);
      if (!h) return false;
      const selfCited = portalHostOf(str(raw?.sourceUrl)) === h
        && platformPages.some((u) => portalHostOf(u) === h && (!isPathTenantedHost(h) || portalTenantKey(u) === portalTenantKey(v)));
      return selfCited || q.toLowerCase().includes(h) || /portal|apply online|e-?permitting|citizen access|self[- ]?service|online permit|accela/i.test(q) || APPLY_CALL.test(q);
    },
  });
  if (!portal.value) {
    const none = raw?.value == null || raw.value === "";
    return { fact: none || !url ? portal : { ...portal, claimed: url }, source, attestedBy: null, code: none ? "none" : "uncited" };
  }
  return { fact: portal, source, attestedBy, code: "ok" };
}
/** DOES A REDIRECT'S LANDING NAME THIS JURISDICTION (portal-truth D3)? Its tenant on a shared
 *  instance ("aca-prod.accela.com/CORVALLIS"), an official agency host of it, or the landing page's
 *  own title / opening words ("City of Corvallis - Permit System"). Another city's tenant or a
 *  vendor's site names none of them — a named URL landing there is not this AHJ's portal. */
export function landingNamesJurisdiction(url: string, page: Pick<ReadPage, "title" | "text">, names: string[], state?: string): boolean {
  const cores = [...new Set(names.map(ahjNameCore).filter((c) => c.length >= 4))];
  if (!cores.length) return false;
  const tenant = portalTenantOf(url).replace(/[^a-z0-9]/g, "");
  if (tenant && cores.some((c) => tenant.includes(c))) return true;
  const host = portalHostOf(url);
  if (host && !isVendorDomain(host) && isOfficialAgencyHost(host, names, state)) return true;
  const words = `${str(page.title)} ${str(page.text).slice(0, 3000)}`.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return cores.some((c) => words.includes(c));
}
/** The parse-time door (the process part, the portal step): the same function with what parse time
 *  knows — attestation and rule 5; the issuer's jurisdiction type is judged at finalPortal. */
export function acceptPortal(raw: RawFact, seenUrls: string[], platformPages: string[] = [], entity: PortalEntity | null = null): CitedFact<string> {
  return acceptPortalForPermit(raw, "process part", { seenUrls, platformPages, entity }).fact;
}
/** THE ONE RECORD-TYPE PREDICATE (lookup-close-6 MF1): a record type is what is selected ON a
 *  portal, so it belongs to the SAVED portal's tenant — and every source of one is judged by this,
 *  whether the portal's own catalog, part one's cited type, the portal step's, the earlier row's
 *  (mergeWithEarlier) or the "is a record type still needed" question. It holds only when a portal is
 *  saved for the permit AND the type's source page is
 *    - that portal's own tenant (the same host; on a path-tenanted host the same tenant): the
 *      catalog's module page, a public record on it; or
 *    - the ISSUING AGENCY'S OWN page — its own domain by name (isAgencyOwnUrl: isAgencyOwnDomain on every TLD, any
 *      .gov is not enough, lookup-close-7 R1) — naming no other jurisdiction (its words about its
 *      portal: "select Residential Solar") — never a vendor's host (another tenant's module page, the
 *      vendor's site) and never a page whose domain or words name another jurisdiction.
 *  Nothing holds with no saved portal: a county tenant's type beside a refused county portal
 *  (the close-5 skeptic's S1a / S1b), or an earlier row's type beside this run's other portal (S1d),
 *  is not the permit's record type. */
export function recordTypeBelongsToPortal(
  rt: Pick<CitedFact<string>, "value" | "sourceUrl" | "quote"> | null | undefined,
  portalUrl: string | null | undefined,
  ctx: { names?: string[]; typeNames?: string[]; state?: string } = {},
): boolean {
  if (!rt?.value) return false;
  const portal = str(portalUrl);
  const portalHost = portalHostOf(portal);
  const source = str(rt.sourceUrl);
  const sourceHost = portalHostOf(source);
  if (!portalHost || !sourceHost) return false;
  if (sourceHost === portalHost) return !isPathTenantedHost(portalHost) || portalTenantKey(source) === portalTenantKey(portal);
  if (isVendorDomain(sourceHost) || isPathTenantedHost(sourceHost)) return false;
  const names = (ctx.names ?? []).filter(Boolean);
  const typeNames = (ctx.typeNames ?? names).filter(Boolean);
  // THIS agency's own domain (lookup-close-7 R1) — never merely any .gov: another town's .gov page, or the
  // state's page for a permit the city issues, is not where this portal's record type is named.
  return isAgencyOwnUrl(source, names, ctx.state, typeNames) && !wordsNameAnotherJurisdiction(str(rt.quote), names, typeNames);
}
/** The same, as the not-found a refused record type is saved with. */
export function recordTypeForPortal(rt: CitedFact<string> | null, portalUrl: string | null | undefined, ctx: { names?: string[]; typeNames?: string[]; state?: string } = {}): CitedFact<string> | null {
  if (!rt?.value || recordTypeBelongsToPortal(rt, portalUrl, ctx)) return rt;
  const why = portalHostOf(str(portalUrl))
    ? `the record type "${rt.value}" is cited to ${portalHostOf(rt.sourceUrl) || "no page"} — neither the saved portal's own tenant (${portalHostOf(str(portalUrl))}) nor the issuing agency's own page — not kept`
    : `the record type "${rt.value}" is what is selected on a portal, and no portal was kept for this permit — not kept`;
  // The refused citation's page is not the record type's source: the reason names it; the fact does not.
  return { ...rt, value: null, sourceUrl: "", quote: "", notFound: why };
}
/** A record type in the portal's or agency's words; a paper FORM's title is not one. */
const FORM_TITLE = /\b(?:form|application|checklist|worksheet|packet|affidavit)\b|\.pdf\b/i;
export function acceptRecordType(raw: RawFact, seenUrls: string[]): CitedFact<string> {
  const rt = acceptCited<string>(raw, { seenUrls, what: "record type", coerce: (v) => str(v) || null, supports: supportsName });
  if (rt.value && FORM_TITLE.test(rt.value)) return { ...rt, value: null, notFound: `"${rt.value}" is a form's title, not an online record type — not kept` };
  return rt;
}
// ── BATTERY (ESS) PERMITTING AND REVIEW TIME (lookup-battery-and-fees, 2026-11-10) ─────────────
// Four of nine cities in the comparison published how a battery job is permitted, and the lookup
// never asked. Each answer is cited and kept only when the quote itself names the storage and states
// the kind; it is read on a storage job only, as a warning (essRequirements.essPermitStep).
const STORAGE_WORDS = /\bbatter(?:y|ies)\b|\benergy[\s-]+storage\b|\bstorage[\s-]+(?:battery|system)s?\b|\bess\b/i;
const BATTERY_KIND_WORDS: Record<BatteryPermittingKind, RegExp> = {
  sameReview: /\b(?:same|together|included|along with|as part of|combined|with the)\b[^.;]{0,60}?\b(?:pv|solar|photovoltaic|plan review|review|permit)\b|\b(?:pv|solar)\b[^.;]{0,40}?\b(?:review|permit)\b[^.;]{0,40}?\b(?:includ\w*|covers?)\b/i,
  separatePermit: /\b(?:separate|own|additional|its own)\b[^.;]{0,40}?\b(?:permit|packet|application)s?\b|\b(?:battery|storage)[\w\s-]{0,30}?\b(?:permit|packet)s?\b/i,
  fireReview: /\bfire\b[^.;]{0,60}?\b(?:review\w*|permits?|inspect\w*|approv\w*|plan check)\b|\b(?:review\w*|permits?|approv\w*)\b[^.;]{0,60}?\bfire\b/i,
  fireApprovalLetter: /\bfire\b[^.;]{0,60}?\b(?:letter|sign[\s-]?off|approval)\b|\b(?:letter|sign[\s-]?off|approval)\b[^.;]{0,60}?\bfire\b/i,
};
const BATTERY_KINDS = Object.keys(BATTERY_KIND_WORDS) as BatteryPermittingKind[];
function coerceBattery(v: unknown): BatteryPermittingAnswer | null {
  const o = (v && typeof v === "object" ? v : { kind: v }) as Record<string, unknown>;
  const k = str(o.kind);
  const kind = BATTERY_KINDS.find((x) => x.toLowerCase() === k.toLowerCase().replace(/[\s_-]+/g, ""));
  if (!kind) return null;
  const agency = str(o.agency).slice(0, 120);
  const documents = (Array.isArray(o.documents) ? o.documents : []).map(str).filter(Boolean).slice(0, 8);
  return { kind, ...(agency ? { agency } : {}), ...(documents.length ? { documents } : {}) };
}
/** The quote must name the storage, unless the cited page's own address is about storage (a battery
 *  packet's line "FIRE AGENCY: Approval Letter" is about the battery job it is printed in). */
export function quoteStatesBatteryPermitting(v: BatteryPermittingAnswer, quote: string, sourceUrl = ""): boolean {
  const q = str(quote);
  let onStoragePage = false;
  try { onStoragePage = STORAGE_WORDS.test(decodeURIComponent(new URL(sourceUrl).pathname).replace(/[-_/+.]+/g, " ")); } catch { /* no URL */ }
  if (!(STORAGE_WORDS.test(q) || onStoragePage) || !BATTERY_KIND_WORDS[v.kind].test(q)) return false;
  return !v.agency || supportsName(v.agency, q);
}
export function acceptBatteryPermitting(raw: unknown, seenUrls: string[]): Array<CitedFact<BatteryPermittingAnswer>> {
  const out: Array<CitedFact<BatteryPermittingAnswer>> = [];
  for (const r of (Array.isArray(raw) ? raw : []).slice(0, 6)) {
    const src = str((r as RawFact)?.sourceUrl);
    const c = acceptCited<BatteryPermittingAnswer>(r as RawFact, { seenUrls, what: "battery permitting answer", coerce: coerceBattery, supports: (v, q) => quoteStatesBatteryPermitting(v, q, src) });
    if (c.value && !out.some((x) => x.value?.kind === c.value!.kind)) out.push(c);
  }
  return out;
}
export function acceptReviewTime(raw: unknown): (seenUrls: string[]) => CitedFact<string> {
  return (seenUrls) => acceptCited<string>(raw as RawFact, { seenUrls, what: "review time", coerce: (v) => str(v).slice(0, 120) || null, supports: quoteStatesReviewTime });
}

// ── HOW A PERMIT IS FILED (lookup-permit-filing-channel, 2026-11-10) ─────────────────────────────
// The lookup used to have one slot for where a permit is filed: a portal URL. A city that takes
// permits by EMAIL or at the COUNTER had nowhere to land, and the vendor-link resolver filled the hole
// with whatever vendor link its page carried (an inspection scheduler; the city portal for a permit
// the same page says is bought at City Hall). The channel is a cited answer like every other: kept
// only when the quote itself states it. It is never a door: an email address becomes a pre-filled
// proposal a person confirms (filingDestinationProposals), in person / by mail only words on the card.
const EMAIL_ADDRESS = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/i;
/** The quote says the permit is filed in person: "in person", "at the counter", "walk-in", or a
 *  verb of handing over / buying followed by WHERE ("purchased separately at City Hall", "bring the
 *  application into the Building Department"). "Available at <office>" alone is not one. */
const IN_PERSON_WORDS = /\bin[- ]person\b|\bover[- ]the[- ]counter\b|\b(?:at|to) the (?:\w+ )?(?:counter|front desk|permit desk)\b|\bwalk[- ]ins?\b|\b(?:bring\w*|brought|drop(?:ped|ping)? off|hand[- ]deliver\w*|purchas\w*|bought|buy|pick(?:ed)? up)\b[^.;]{0,60}?\b(?:at|to|into|in to)\b/i;
/** By (postal) mail. Read with every e-mail word taken out first ("emailed" is not "mailed"). */
const MAIL_WORDS = /\b(?:by|via|through the) (?:u\.?s\.? |postal )?mail\b|\bmail(?:ed|ing)?\b/i;
const EMAIL_WORDS = /\be-?mail\w*/gi;
/** Online: the page speaks of a portal / applying online / uploading. */
const PORTAL_CHANNEL_WORDS = /\bon-?line\b|\bportal\b|\belectronic\w*|\be-?permit\w*|\bupload\w*/i;
/** Rides in another permit: "with / included in / part of / covered by the building permit". */
const WITH_OTHER_PERMIT_WORDS = /\b(?:with|included? (?:with|in)|part of|under|covered by)\b[^.;]{0,40}?\bpermit\b/i;

function channelKind(v: unknown): PermitFilingChannelKind | null {
  const k = str(v).toLowerCase().replace(/[\s-]+/g, "_");
  if (k === "portal" || k === "online") return "portal";
  if (k === "email" || k === "e_mail") return "email";
  if (k === "in_person" || k === "counter" || k === "walk_in") return "in_person";
  if (k === "mail" || k === "postal_mail" || k === "by_mail") return "mail";
  if (k === "with_other_permit" || k === "with_another_permit") return "with_other_permit";
  return null;
}
function coerceChannel(v: unknown): PermitFilingChannel | null {
  const o = (v && typeof v === "object" ? v : { kind: v }) as Record<string, unknown>;
  const kind = channelKind(o.kind);
  if (!kind) return null;
  const value = str(o.value ?? o.address ?? o.office ?? o.url).slice(0, 200);
  if (kind === "email") {
    // An email channel's value is ONE address or nothing ("may also be emailed": no address stated).
    if (!value) return { kind, value: "" };
    const m = value.match(EMAIL_ADDRESS);
    return m && m[0].length === value.replace(/^mailto:/i, "").length ? { kind, value: m[0] } : null;
  }
  if (kind === "portal") return { kind, value: /^https?:\/\//i.test(value) ? value : "" };
  // In person / by mail / with another permit: WHERE (or which permit), or nothing.
  return { kind, value };
}
/** THE ONE TEST of "the quote states this channel". Exported for the tests. */
export function quoteStatesChannel(c: PermitFilingChannel, quote: string): boolean {
  const q = str(quote);
  switch (c.kind) {
    case "email":
      return c.value ? q.toLowerCase().includes(c.value.toLowerCase()) : /\be-?mail(?:ed|ing|s)?\b/i.test(q);
    case "in_person":
      return IN_PERSON_WORDS.test(q) && (!c.value || supportsName(c.value, q));
    case "mail":
      return MAIL_WORDS.test(q.replace(EMAIL_WORDS, " ")) && (!c.value || supportsName(c.value, q));
    case "portal":
      return PORTAL_CHANNEL_WORDS.test(q);
    case "with_other_permit":
      return Boolean(c.value) && WITH_OTHER_PERMIT_WORDS.test(q) && supportsName(c.value, q);
  }
}
export function acceptChannel(raw: RawFact, seenUrls: string[]): CitedFact<PermitFilingChannel> {
  return acceptCited<PermitFilingChannel>(raw, { seenUrls, what: "filing channel", coerce: coerceChannel, supports: quoteStatesChannel });
}
/** Other ways the page lists ("faxing, emailing, mailing or bringing it in"): each cited, one per
 *  kind, never the primary's kind. */
export function acceptAlternateChannels(raw: unknown, seenUrls: string[], primary: CitedFact<PermitFilingChannel> | null): CitedFact<PermitFilingChannel>[] {
  const out: CitedFact<PermitFilingChannel>[] = [];
  for (const r of (Array.isArray(raw) ? raw : []).slice(0, 5)) {
    const c = acceptChannel(r as RawFact, seenUrls);
    if (!c.value || c.value.kind === primary?.value?.kind || out.some((x) => x.value?.kind === c.value!.kind)) continue;
    out.push(c);
  }
  return out;
}
/** A permit whose CITED channel is something other than a portal (email, in person, mail, with
 *  another permit): the vendor-link resolver gives it no portal and the lookup launches nothing. */
export function citedNonPortalChannel(p: Pick<PermitProcessPermitAnswer, "channel"> | null | undefined): PermitFilingChannel | null {
  const c = p?.channel?.value;
  return c && c.kind !== "portal" ? c : null;
}
/** The channel fields of a raw permit answer, for the permit entry (absent when the answer gave none,
 *  so an older-shaped answer keeps its older-shaped row). */
function channelFields(p: Record<string, unknown>, seenUrls: string[]): Pick<PermitProcessPermitAnswer, "channel" | "alternateChannels"> {
  if (p.channel == null && p.alternateChannels == null) return {};
  const channel = acceptChannel(p.channel as RawFact, seenUrls);
  const alternateChannels = acceptAlternateChannels(p.alternateChannels, seenUrls, channel);
  return { channel, ...(alternateChannels.length ? { alternateChannels } : {}) };
}

/** A SECOND STAGE OF THE FILING (#28), cited: the plans go into another system the agency opens
 *  after the application (and its fee). Kept only when the quote NAMES that system
 *  (secondStage.quoteNamesSystem) on a page the lookup saw; a name that is an address is not a system.
 *  A description for a person to confirm: it changes no track and is never a filing door. */
export function acceptSecondStage(raw: RawFact, seenUrls: string[]): CitedFact<PermitSecondStageAnswer> {
  return acceptCited<PermitSecondStageAnswer>(raw, {
    seenUrls, what: "second stage",
    coerce: (v) => {
      const o = v && typeof v === "object" ? v as Record<string, unknown> : null;
      const system = str(o?.system).replace(/\s+/g, " ").slice(0, 120);
      if (!system || /https?:\/\/|www\.|@/i.test(system)) return null;
      return { system, trigger: str(o?.trigger).replace(/\s+/g, " ").slice(0, 200) };
    },
    supports: (v, quote) => quoteNamesSystem(v.system, quote),
  });
}
/** The second-stage field of a raw permit answer (absent when the answer gave none or none was kept,
 *  so an older-shaped answer keeps its older-shaped row). */
function secondStageField(p: Record<string, unknown>, seenUrls: string[]): Pick<PermitProcessPermitAnswer, "secondStage"> {
  if (p.secondStage == null) return {};
  const fact = acceptSecondStage(p.secondStage as RawFact, seenUrls);
  return fact.value ? { secondStage: fact } : {};
}

function parsePrerequisites(raw: unknown, seenUrls: string[]): CitedFact<string>[] {
  return (Array.isArray(raw) ? raw : []).slice(0, 5)
    .map((r) => acceptCited<string>(r as RawFact, { seenUrls, what: "prerequisite", coerce: (v) => str(v).slice(0, 200) || null, supports: supportsPrerequisite }))
    .filter((r) => r.value);
}

const supportsStructure = (value: string, quote: string) =>
  value === "separate"
    ? /separate|electrical (?:\w+ ){0,3}permits?|also (?:need|require)|in addition|two permits|each (?:require|need)|both (?:a )?(?:structural|building)/i.test(quote)
    : /combin|combo|single permit|one permit|includes? (?:the )?electrical/i.test(quote);
/** Every number the quote PRINTS (commas dropped), whole tokens only — "$5,001" is 5001, never 50;
 *  a percentage is not an amount. */
export function printedAmounts(quote: string): number[] {
  return [...quote.replace(/,/g, "").matchAll(/(?<![\d.])(\d+(?:\.\d+)?)(?![\d%]|\.\d|\s*%)/g)].map((m) => Number(m[1]));
}
/** EVERY AMOUNT KEPT IS PRINTED (close MF1): each line and each tier must be in the quote, and the
 *  total must be printed too or be exactly the sum of its printed lines ($67.25 + $8.07). One printed
 *  number never vouches for an invented one beside it (a job-computed $216 "per kW" line, a $50 the
 *  quote does not carry). */
export const supportsAmount = (fee: PermitFeeAnswer, quote: string) => {
  const printed = printedAmounts(quote);
  const has = (n: number) => printed.some((p) => Math.abs(p - n) < 0.005);
  const lines = fee.lines.map((l) => l.amountUsd).filter((n): n is number => typeof n === "number" && Number.isFinite(n));
  const tiers = ((fee as PermitFeeAnswer & { tiers?: Array<{ amountUsd: number }> }).tiers ?? []).map((t) => t.amountUsd);
  const total = typeof fee.amountUsd === "number" && Number.isFinite(fee.amountUsd) ? fee.amountUsd : null;
  if (total == null && !lines.length && !tiers.length) return false;
  if (![...lines, ...tiers].every(has)) return false;
  if (total != null && !has(total) && !(lines.length > 1 && Math.abs(lines.reduce((s, n) => s + n, 0) - total) < 0.01)) return false;
  return true;
};
/** A fee priced by valuation or by a rate (per kW, per $1,000, per sq ft, "each additional") has no
 *  flat amount — one printed row of it is never the job's fee. */
const RATED_FEE = /valuation|project cost|construction cost|each additional|for the first \$|per\s+(?:kw|kilowatt|watt|sq|square|\$?1,?000|thousand|hour)|\/\s*kw\b|square\s*f(?:ee|oo)t|sq\.?\s*ft/i;
/** "Marion County (Marion County Public Works Building Inspection Division)" → "Marion County": the
 *  agency's NAME, which is what an address grid, a fee key and a person read. */
const agencyName = (v: unknown): string | null => {
  let s = str(v).replace(/\s*\([^)]*\)\s*$/, "").replace(/\s+[–—\-/|]\s+.*$/, "").replace(/,.*$/, "").replace(/[\s/|:;.,\-–—]+$/, "").trim();
  // "Marion County Building" / "Marion County Public Works Building Inspection" / "City of
  // Charleston Permit Center" → the name (DEPARTMENT_WORDS, the set agencyNameKey reads); never
  // through a connector ("Idaho Division of Building Safety" stays whole — MF6).
  s = stripDepartmentPhrase(s.split(/\s+/), false).join(" ");
  // A name made only of generic words ("Building Inspections Division" → "Building", "Department of
  // Building and Safety") names NO agency: asking it for documents/fees asks nobody. Not usable →
  // NOT FOUND.
  if (!words(s).some((w) => !DEPARTMENT_WORDS.has(w) && !CONNECTOR_WORDS.has(w))) return null;
  return s || null;
};
const asDiscipline = (v: unknown): PermitProcessDiscipline | null => {
  const s = str(v).toLowerCase();
  if (/elec/.test(s)) return "electrical";
  if (/struct|build/.test(s)) return "structural";
  if (/combo|combin/.test(s)) return "combo";
  return s ? "other" : null;
};

/** DOES THE QUOTE SAY WHICH? (#44, #103 review) "state": it names the state agency (CID /
 *  Construction Industries) AND no clause claims the jurisdiction's own building office; "own": a
 *  clause claims one AND the quote names no CID. Every CID-served quote also says "building official"
 *  ("CID is the building official for the Village"), and "the Town's own Building Department … under
 *  state law" says "state", so neither word alone decides. A negated clause ("has no building program",
 *  "does not have its own building department") claims nothing. */
const STATE_AGENCY = /\bcid\b|construction industries/i;
const OWN_BUILDING_OFFICE = /\bown\b[^.;]{0,30}\bbuilding\b|\bbuilding (?:official|department|division|program)\b/i;
const GROUND_ZONING_WORDS = /\b(?:zoning|land[- ]use|planning|setbacks?|accessory structure|conditional use|special use)\b/i;
// POLARITY IS THE REQUIREMENT PHRASE'S, not the quote's (#247 review): "arrays shall not exceed 15
// feet" says nothing about whether zoning is required, and "systems not exceeding 6 feet ... require
// zoning approval" is a requirement. So size limits ("not exceed(ing) 15 feet", "no more than 6 ft")
// are cut out first; then a negation counts only within a few words BEFORE require / need, or as an
// exemption. A negated exemption ("are not exempt", "aren't exempt", "is not considered exempt") is a
// requirement (#269) — only through a copula or "considered"/"deemed", so "arrays not visible from
// the street are exempt" stays an exemption. No requirement phrase and no negation -> null (not kept).
const SIZE_LIMIT = /\b(?:not|no)\s+(?:to\s+)?(?:exceed(?:ing|s)?|more|greater|higher|taller|larger|over|less|closer)\b[^,;.]*?\d[\d.,]*\s*(?:feet|foot|ft|inch(?:es)?|in|square\s+feet|sq\.?\s*ft|%|percent)?/gi;
const NEGATED_REQUIREMENT = /\b(?:no|not|never|without)\b(?:\W+\w+){0,3}?\W+(?:requires?|required|need(?:s|ed)?)\b|\b\w+n't\s+(?:\w+\s+){0,2}?(?:require|need)|(?<!\b(?:not|never|\w+n['’]t)\s+(?:(?:be|been|considered|deemed|automatically|necessarily)\s+){0,2})\bexempt\b|\bnot\s+subject\s+to\b|\b(?:needs?|requires?)\s+no\b/i;
const REQUIREMENT = /\b(?:requires?|required|need(?:s|ed)?|must\s+(?:obtain|apply|have|receive|get))\b|\b(?:not|never|\w+n['’]t)\s+(?:(?:be|been|considered|deemed|automatically|necessarily)\s+){0,2}exempt\b/i;
export function groundZoningPolarity(quote: string): "required" | "not_required" | null {
  const q = quote.replace(SIZE_LIMIT, " ");
  if (NEGATED_REQUIREMENT.test(q)) return "not_required";
  return REQUIREMENT.test(q) ? "required" : null;
}
const NEGATED = /\b(?:no|not|never|without|lacks?|none)\b|n't\b/i;
/** The serving office's words (permitProcess.servingIssuerNamed): CID in New Mexico, a county or BCD
 *  in Oregon (#171) — with the AHJ's own name taken out, so a county's own division is its own. */
type NamesIssuer = (quote: string) => boolean;
const claimsOwnBuildingOffice = (q: string, names: NamesIssuer) => q.split(/[.;]/).some((c) => OWN_BUILDING_OFFICE.test(c) && !NEGATED.test(c) && !names(c));
const supportsBuildingProgram = (value: "own" | "state", quote: string, names: NamesIssuer = (q) => STATE_AGENCY.test(q)): boolean =>
  value === "state" ? names(quote) && !claimsOwnBuildingOffice(quote, names) : claimsOwnBuildingOffice(quote, names) && !names(quote);

export function parseProcessPart(text: string, seenUrls: string[], stopReason: string | null, platformPages: string[] = [], entity: PortalEntity | null = null, where: { state: string; ahj: string } | null = null): {
  issuingAgency: CitedFact<string>; permitStructure: CitedFact<"separate" | "combo">; permits: PermitProcessPermitAnswer[]; prerequisites: CitedFact<string>[]; problem: string;
  buildingProgram?: CitedFact<"own" | "state">; unincorporatedZoning?: CitedFact<string>; groundMountZoning?: CitedFact<"required" | "not_required">;
  batteryPermitting?: Array<CitedFact<BatteryPermittingAnswer>>; reviewTime?: CitedFact<string>;
} {
  const truncated = stopReason === "max_tokens" || stopReason === "pause_turn";
  const json = parseJsonLoose(text);
  const nf = (why: string) => ({ value: null, sourceUrl: "", quote: "", origin: "lookup" as const, notFound: why });
  if (!json) {
    const why = truncated ? "the lookup's answer was cut off before it finished — not kept" : "the lookup returned no readable answer";
    return { issuingAgency: nf(why), permitStructure: nf(why), permits: [], prerequisites: [], problem: why };
  }
  const agencySupports = (raw: unknown) => (v: string, q: string) => agencyStatedOnOwnPage(v, q, str((raw as RawFact)?.sourceUrl), where?.state);
  const issuingAgency = acceptCited<string>(json.issuingAgency as RawFact, { seenUrls, what: "issuing agency", coerce: agencyName, supports: agencySupports(json.issuingAgency) });
  const permitStructure = acceptCited<"separate" | "combo">(json.permitStructure as RawFact, {
    seenUrls, what: "permit structure", coerce: (v) => (/separ/i.test(str(v)) ? "separate" : /combo|combin/i.test(str(v)) ? "combo" : null), supports: supportsStructure,
  });
  const permits: PermitProcessPermitAnswer[] = [];
  for (const p of (Array.isArray(json.permits) ? json.permits : []) as Array<Record<string, unknown>>) {
    const discipline = asDiscipline(p?.discipline);
    if (!discipline) continue;
    permits.push({
      discipline,
      label: str(p.label) || discipline,
      issuingAgency: acceptCited<string>(p.issuingAgency as RawFact, { seenUrls, what: "issuing agency", coerce: agencyName, supports: agencySupports(p.issuingAgency) }),
      portalUrl: acceptPortal(p.portalUrl as RawFact, seenUrls, platformPages, entity),
      recordType: acceptRecordType(p.recordType as RawFact, seenUrls),
      ...channelFields(p, seenUrls),
      documents: { value: null, sourceUrl: "", quote: "", origin: "lookup", notFound: "not looked up yet" },
      fee: { value: null, sourceUrl: "", quote: "", origin: "lookup", notFound: "not looked up yet" },
    });
  }
  // The state-issuer questions (processLookupSystemFor): kept only cited, and only when the quote says
  // WHICH (supportsBuildingProgram) — the value flips the issuer both ways.
  const names = (where ? servingIssuerNamed(where.state, where.ahj) : null) ?? ((q: string) => STATE_AGENCY.test(q));
  const buildingProgram = acceptCited<"own" | "state">(json.buildingProgram as RawFact, {
    seenUrls, what: "building program", coerce: (v) => (/^state\b/i.test(str(v)) ? "state" : /^own\b/i.test(str(v)) ? "own" : null),
    supports: (v, q) => supportsBuildingProgram(v, q, names),
  });
  const unincorporatedZoning = acceptCited<string>(json.unincorporatedZoning as RawFact, {
    seenUrls, what: "unincorporated zoning office", coerce: (v) => (/\bcounty\b/i.test(str(v)) ? str(v) : null), supports: supportsName,
  });
  // The ground-mount question (#247): one bounded enum, kept only when the quote is about zoning /
  // land use and points the same way (groundZoningPolarity). Anything else reads as not found — the
  // gate then says "verify".
  const groundMountZoning = acceptCited<"required" | "not_required">(json.groundMountZoning as RawFact, {
    seenUrls, what: "ground-mount zoning answer", coerce: (v) => (/^not[_\s-]?required\b/i.test(str(v)) ? "not_required" : /^required\b/i.test(str(v)) ? "required" : null),
    supports: (v, q) => GROUND_ZONING_WORDS.test(q) && groundZoningPolarity(q) === v,
  });
  const batteryPermitting = acceptBatteryPermitting(json.batteryPermitting, seenUrls);
  const reviewTime = json.reviewTime != null ? acceptReviewTime(json.reviewTime)(seenUrls) : undefined;
  return { issuingAgency, permitStructure, permits, buildingProgram, unincorporatedZoning, groundMountZoning, batteryPermitting, ...(reviewTime ? { reviewTime } : {}), prerequisites: parsePrerequisites(json.prerequisites, seenUrls), problem: truncated ? "answer was cut off (kept only fully parsed, cited values)" : "" };
}

type PortalStepAnswer = { portalUrl: CitedFact<string>; recordType: CitedFact<string> } & Pick<PermitProcessPermitAnswer, "channel" | "alternateChannels" | "secondStage">;
/** The portal step's answer: per discipline, the cited portal and record type (the same doors as
 *  the process part), its cited filing channel, plus any cited prerequisite the agency's pages state. */
export function parsePortalPart(text: string, seenUrls: string[], stopReason: string | null, platformPages: string[] = [], entity: PortalEntity | null = null): {
  byDiscipline: Map<PermitProcessDiscipline, PortalStepAnswer>; prerequisites: CitedFact<string>[]; problem: string;
} {
  const out = new Map<PermitProcessDiscipline, PortalStepAnswer>();
  const json = parseJsonLoose(text);
  if (!json) return { byDiscipline: out, prerequisites: [], problem: stopReason === "max_tokens" || stopReason === "pause_turn" ? "portal answer was cut off — not kept" : "portal lookup returned no readable answer" };
  for (const p of (Array.isArray(json.permits) ? json.permits : []) as Array<Record<string, unknown>>) {
    const discipline = asDiscipline(p?.discipline);
    if (!discipline) continue;
    out.set(discipline, { portalUrl: acceptPortal(p.portalUrl as RawFact, seenUrls, platformPages, entity), recordType: acceptRecordType(p.recordType as RawFact, seenUrls), ...channelFields(p, seenUrls), ...secondStageField(p, seenUrls) });
  }
  return { byDiscipline: out, prerequisites: parsePrerequisites(json.prerequisites, seenUrls), problem: "" };
}

/** WHEN EVERY PERMIT'S CITED AGENCY AGREES and the top level found none, the top level is that
 *  agency, with the first permit's citation (Jefferson: both permits cited "Marion County", the
 *  top level came back null, and part two then asked the city). */
export function liftAgreedAgency(top: CitedFact<string>, permits: PermitProcessPermitAnswer[]): CitedFact<string> {
  if (top.value || !permits.length) return top;
  if (!permits.every((p) => p.issuingAgency.value)) return top;
  // "Agree" is the ONE identity predicate (lookup-close-6 MF7: a key-equality copy here split
  // "City of Venus" from "Town of Venus" and blocked the lift).
  const first = permits[0].issuingAgency.value as string;
  if (!permits.every((p) => sameAgencyName(p.issuingAgency.value, first))) return top;
  const { notFound: _nf, ...cited } = permits[0].issuingAgency;
  return { ...cited, origin: "lookup" };
}

/** WHO TO ASK for documents, fees and the portal: the top-level agency; else the per-permit cited
 *  agencies (one group per distinct agency — sameAgencyName — at most MAX_AGENCY_GROUPS; a permit
 *  with no cited agency, or beyond the cap, joins the largest group); else the AHJ itself. */
export const MAX_AGENCY_GROUPS = 2;
export function agenciesToAsk(ahj: string, top: CitedFact<string>, permits: Array<Pick<PermitProcessPermitAnswer, "discipline" | "issuingAgency">>, disciplines: PermitProcessDiscipline[]): Array<{ agency: string; disciplines: PermitProcessDiscipline[] }> {
  if (top.value) return [{ agency: top.value, disciplines }];
  const groups: Array<{ agency: string; disciplines: PermitProcessDiscipline[] }> = [];
  for (const p of permits) {
    if (!p.issuingAgency.value) continue;
    let g = groups.find((x) => sameAgencyName(x.agency, p.issuingAgency.value));
    if (!g) { g = { agency: p.issuingAgency.value, disciplines: [] }; groups.push(g); }
    g.disciplines.push(p.discipline);
  }
  if (!groups.length) return [{ agency: ahj, disciplines }];
  const ordered = [...groups].sort((a, b) => b.disciplines.length - a.disciplines.length);
  const kept = ordered.slice(0, MAX_AGENCY_GROUPS);
  const placed = new Set(kept.flatMap((g) => g.disciplines));
  for (const d of disciplines) if (!placed.has(d)) kept[0].disciplines.push(d);
  return kept;
}

/** A cited answer whose source is a page WE READ must quote words that are on that page
 *  (quoteOnPage: every ellipsis-separated segment, normalised). Otherwise it is the model's word. */
function onOurPage<T>(fact: CitedFact<T>, pageTexts: Map<string, string>, what: string): CitedFact<T> {
  if (!fact.value) return fact;
  const text = pageTexts.get(pageKey(fact.sourceUrl));
  if (text == null || quoteOnPage(fact.quote, text)) return fact;
  return { ...fact, value: null, notFound: `the quoted words are not on the ${what}'s source page as we read it ("${fact.quote.slice(0, 80)}") — not kept` };
}
/** One key per page: no fragment, no trailing slash, host lower-cased. */
/** A printed address carries no scheme and may drop "www.": compared host (no www) + path + query. */
function printedKey(url: string): string {
  return pageKey(url).toLowerCase().replace(/^https?:\/\/(?:www\.)?/, "");
}
export function pageKey(url: string): string {
  try { const u = new URL(str(url)); u.hash = ""; return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, "")}${u.search}`; } catch { return str(url); }
}

/** A FEE'S SOURCE MUST BE THIS JOB'S CURRENT SCHEDULE (close F4): not a page the server now says is
 *  gone (404 / 410 — the schedule was replaced), not an archived / prior-year schedule, not another
 *  permit kind's (a trench / right-of-way schedule). */
function currentFeeSource(fee: CitedFact<PermitFeeAnswer>, gone: string[], datedCurrent: readonly string[] = []): CitedFact<PermitFeeAnswer> {
  if (!fee.value) return fee;
  if (gone.includes(pageKey(fee.sourceUrl))) return { ...fee, value: null, notFound: `the cited schedule is no longer there (HTTP 404 when read) — a replaced schedule, not kept (${fee.sourceUrl})` };
  const why = staleOrOtherFeeSource("", fee.sourceUrl);
  // THE ONE WAY PAST THE PRIOR-YEAR DOOR (owner, 2026-11-11): the schedule is the newest the agency's
  // own pages link, on an official host, and Keelix read it in this run (AgencyEvidence.datedCurrent).
  // Only the prior-year reason is waived: an archived / superseded / other-kind source never is.
  if (why && /^a prior-year schedule/.test(why) && datedCurrent.includes(pageKey(fee.sourceUrl))) return fee;
  return why ? { ...fee, value: null, notFound: `the cited source is ${why} — not this job's fee (${fee.sourceUrl})` } : fee;
}

/** A FORMULA IS NOT AN AMOUNT (Proj2 #150). Measured on a state's saved rule: its electrical permit
 *  fee is "sixty dollars ($60) plus two percent (2%) of total wiring cost", and an answer giving that
 *  sentence with a total of $60 was kept and landed as a flat $60 schedule, several times too low for
 *  any real job. ONE predicate says what a share-of-cost formula is: the fee evaluator's own
 *  (feeSchedules.bracketDescribesPercentOfCost, #692), so the lookup and the schedule cannot disagree
 *  about the same sentence. Such a fee is not kept as a number at all: the citation stays on the
 *  answer's notFound for a person to price (feeReadsForAPerson lists it), and nothing lands.
 *  NOT YET (the second half of #150): landing it as a formula bracket. The evaluator can price a
 *  percentage-of-cost bracket from its printed label, but a lookup answer quotes ONE clause, and one
 *  band of a banded table landed alone would price every job on that band. A surcharge taken of the
 *  PERMIT FEE is not a formula on cost; tiers by system size are not formulas. */
export function formulaFeeNotANumber(fee: CitedFact<PermitFeeAnswer>): CitedFact<PermitFeeAnswer> {
  if (!fee.value) return fee;
  const words = `${fee.value.basis ?? ""} ${fee.quote ?? ""} ${fee.value.lines.map((l) => l.label ?? "").join(" ")}`;
  if (!bracketDescribesPercentOfCost(words)) return fee;
  return { ...fee, value: null, notFound: `the cited fee is a formula (a base plus a share of the job's cost), not an amount — not kept as a number; a person prices it from the job's cost: "${str(fee.quote).slice(0, 200)}" (${fee.sourceUrl})` };
}

/** A CITATION THE SERVER SAYS IS GONE IS NOT EVIDENCE (#560). Saratoga Springs, UT's documents list
 *  ("2 plan sets, a disk, 2014 NEC / 2015 I-codes") was cited to the city's retired solar PDF, a
 *  404 — and nothing ever looked. A documents list or a fee whose source page we read and found gone
 *  (404 / 410) is refused (currentFeeSource words the fee's as a replaced schedule). The agency, the
 *  record type and the portal keep their own doors (supportsName, recordTypeBelongsToPortal,
 *  acceptPortalForPermit): those are read off the agency's pages and the portal itself, not off a
 *  document that can be retired. */
export function refuseGoneCitation<T>(fact: CitedFact<T>, gone: readonly string[], what: string): CitedFact<T> {
  if (fact.value == null || !gone.length || !gone.includes(pageKey(fact.sourceUrl))) return fact;
  return { ...fact, value: null, notFound: `the cited page is no longer there (HTTP 404 / 410 when read) — not kept as the ${what} (${fact.sourceUrl})` };
}
/** Every permit's documents list and fee through refuseGoneCitation (#560): the last door before the
 *  write, so a list carried from an earlier row (mergeWithEarlier) meets it too. */
export function withoutGoneCitations<L extends { permits: PermitProcessPermitAnswer[] }>(lookup: L, gone: readonly string[]): L {
  if (!gone.length) return lookup;
  return {
    ...lookup,
    permits: lookup.permits.map((p) => ({
      ...p,
      documents: refuseGoneCitation(p.documents, gone, "required documents"),
      fee: refuseGoneCitation(p.fee, gone, "fee"),
    })),
  };
}

export function parseDocsFeesPart(text: string, seenUrls: string[], stopReason: string | null, pageTexts: Map<string, string> = new Map(), gone: string[] = [], datedCurrent: readonly string[] = []): {
  byDiscipline: Map<PermitProcessDiscipline, { documents: CitedFact<string[]>; fee: CitedFact<PermitFeeAnswer> }>; problem: string;
} {
  const out = new Map<PermitProcessDiscipline, { documents: CitedFact<string[]>; fee: CitedFact<PermitFeeAnswer> }>();
  const json = parseJsonLoose(text);
  if (!json) return { byDiscipline: out, problem: stopReason === "max_tokens" || stopReason === "pause_turn" ? "documents/fees answer was cut off — not kept" : "documents/fees lookup returned no readable answer" };
  for (const p of (Array.isArray(json.permits) ? json.permits : []) as Array<Record<string, unknown>>) {
    const discipline = asDiscipline(p?.discipline);
    if (!discipline) continue;
    const documents = acceptCited<string[]>(p.documents as RawFact, {
      seenUrls, what: "required documents",
      coerce: (v) => (Array.isArray(v) ? v.map(str).filter(Boolean).slice(0, 20) : null),
      supports: (v, q) => v.some((d) => words(d).some((w) => q.toLowerCase().includes(w))),
    });
    const fee = acceptCited<PermitFeeAnswer>(p.fee as RawFact, {
      seenUrls, what: "fee",
      coerce: (v) => {
        const o = v as Record<string, unknown>;
        if (!o || typeof o !== "object") return null;
        const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : Number.isFinite(Number(x)) && str(x) !== "" ? Number(x) : null);
        const lines = (Array.isArray(o.lines) ? o.lines : []).map((l: Record<string, unknown>) => ({ label: str(l?.label), amountUsd: num(l?.amountUsd) as number })).filter((l) => l.label && l.amountUsd != null);
        const tiers = (Array.isArray(o.tiers) ? o.tiers : []).map((t: Record<string, unknown>) => ({ maxKva: num(t?.maxKva), amountUsd: num(t?.amountUsd), label: str(t?.label) }))
          .filter((t) => t.maxKva != null && t.amountUsd != null) as Array<{ maxKva: number; amountUsd: number; label: string }>;
        const answer: PermitFeeAnswer & { tiers?: typeof tiers } = { amountUsd: num(o.amountUsd), basis: str(o.basis), lines };
        if (tiers.length) answer.tiers = tiers;
        return answer.amountUsd == null && !lines.length && !tiers.length ? null : answer;
      },
      // A PRINTED FEE TABLE (several lines + TOTAL) is quoted by its TOTAL row: the lines are on the
      // page, not in a 250-character quote (bot-vs-research 2026-11-10: "TOTAL $1,033.00" over five
      // lines). Supported when the quote states it (every line + the total, whitespace normalised), or
      // when the quote is ON the page we read and that page prints every line and the total — the fee
      // tie below then holds each amount to its own label on that page.
      supports: (v, q) => supportsAmount(v, q.replace(/\s+/g, " ")) || feeTableOnOurPage(v, q, pageTexts.get(pageKey(str((p.fee as RawFact)?.sourceUrl)))),
    });
    out.set(discipline, { documents: onOurPage(refuseGoneCitation(documents, gone, "required documents"), pageTexts, "required documents"), fee: tiedFee(onOurPage(formulaFeeNotANumber(currentFeeSource(fee, gone, datedCurrent)), pageTexts, "fee"), pageTexts) });
  }
  return { byDiscipline: out, problem: "" };
}
/** The reads a PERSON must make: refused (401 / 403 / 429, a challenge or wall) or skipped because
 *  the host refused an earlier read. A missing page (404 / 410), a spent budget, a sign-in page or
 *  downloads switched off are not refusals. One entry per page. */
export function readsNeedingAPerson(log: ReadonlyArray<{ url: string; ok: boolean; reason: string }>): Array<{ url: string; reason: string }> {
  const out: Array<{ url: string; reason: string }> = [];
  for (const l of log) {
    if (l.ok) continue;
    const reason = str(l.reason);
    const status = Number(/HTTP (\d{3})\b/.exec(reason)?.[1] ?? 0);
    // "a person must check": a window that saw only a PDF viewer / an empty page, or a walled page the
    // pass's one window was not spent on — an unknown, never a clean miss. Said first: the reason is cut.
    const mustCheck = /a person must check[^.;)]*/i.exec(reason)?.[0];
    if (!isRefusal(status, reason) && !/backed off/i.test(reason) && !mustCheck) continue;
    if (out.some((o) => pageKey(o.url) === pageKey(l.url))) continue;
    out.push({ url: l.url, reason: (mustCheck && !reason.toLowerCase().startsWith(mustCheck.toLowerCase()) ? `${mustCheck} — ${reason}` : reason).slice(0, 120) });
  }
  return out.slice(0, 10);
}
/** THE FEE PAGES A PERSON READS (fee round, 2026-11), beside the refused reads: a fee the answer
 *  cited that the source door did not keep because its schedule is dated, archived or gone
 *  (currentFeeSource words those), and the fee documents the agency's pages link that are dated or
 *  came back unreadable (AgencyEvidence.feeLeads). A document whose fee WAS kept is never listed.
 *  Never a number: the fee stays unknown until a person reads it or a current schedule is found. */
export function feeReadsForAPerson(
  permits: ReadonlyArray<{ discipline: string; fee: CitedFact<PermitFeeAnswer> }>,
  leads: ReadonlyArray<{ url: string; reason: string }>,
): Array<{ url: string; reason: string }> {
  const kept = new Set(permits.filter((p) => p.fee?.value != null).map((p) => pageKey(p.fee.sourceUrl)));
  const out: Array<{ url: string; reason: string }> = [];
  const add = (url: string, reason: string) => {
    if (!/^https?:\/\//i.test(url) || kept.has(pageKey(url)) || out.some((o) => pageKey(o.url) === pageKey(url))) return;
    out.push({ url, reason: reason.slice(0, 200) });
  };
  for (const p of permits) {
    const f = p.fee;
    if (!f || f.value != null) continue;
    const why = /the cited source is (.+?) — not this job's fee/.exec(str(f.notFound))?.[1]
      ?? (/the cited schedule is no longer there/.test(str(f.notFound)) ? "no longer at its address" : "");
    if (why && !/another permit kind/.test(why)) add(str(f.sourceUrl), `the ${p.discipline} fee was cited to this schedule, which is ${why}: Keelix does not rely on it`);
    // A formula fee (formulaFeeNotANumber): the page is readable, the price is a person's to work out.
    if (/^the cited fee is a formula/.test(str(f.notFound))) add(str(f.sourceUrl), `the ${p.discipline} fee is a formula on the job's cost, not an amount: a person prices it. Printed: "${str(f.quote).slice(0, 110)}"`);
  }
  for (const l of leads) add(l.url, l.reason);
  return out.slice(0, 6);
}
/** The quote is on the page we read, and that page prints every line amount and the total. */
export function feeTableOnOurPage(fee: PermitFeeAnswer, quote: string, pageText: string | undefined): boolean {
  if (!pageText || !fee.lines.length) return false;
  if (!quoteOnPage(quote, pageText)) return false;
  return supportsAmount(fee, pageText);
}
/** THE FEE TIE (lookup-close-4, D3): every (label, amount) pair the answer carries — each line, each
 *  tier — is printed together (agencyPageReader.feeLinePrintedTogether) on the page we read when we
 *  hold it, else within the quote (the model's "..." as a line break); and the total is one of those
 *  tied amounts or the sum of the tied lines — never a number borrowed from the next row. A TOTAL
 *  WITH NO LINE AND NO TIER HAS NO PAIR TO TIE and is not kept (lookup-close-5 MF3: the quote door
 *  no longer holds an amount to its line, so this is the ONE place the question is asked; no stored
 *  held-out fee is line-less — the prompt asks for each printed line). */
export function tiedFee(fee: CitedFact<PermitFeeAnswer>, pageTexts: Map<string, string>): CitedFact<PermitFeeAnswer> {
  if (!fee.value) return fee;
  const page = pageTexts.get(pageKey(fee.sourceUrl));
  const text = page ?? str(fee.quote).replace(/\.{3}|…/g, "\n");
  const where = page ? "on the fee's source page as we read it" : "in the quoted words";
  const tiers = ((fee.value as PermitFeeAnswer & { tiers?: Array<{ amountUsd: number; label: string }> }).tiers ?? []);
  const pairs = [...fee.value.lines.map((l) => ({ label: l.label, amountUsd: l.amountUsd })), ...tiers.map((t) => ({ label: t.label, amountUsd: t.amountUsd }))]
    .filter((p) => typeof p.amountUsd === "number" && Number.isFinite(p.amountUsd));
  if (!pairs.length) return { ...fee, value: null, notFound: `the total $${fee.value.amountUsd} comes with no printed line (label and amount) to tie it to ${where} — not kept` };
  const loose = pairs.find((p) => !feeLinePrintedTogether(p.label, p.amountUsd, text));
  if (loose) return { ...fee, value: null, notFound: `the amount $${loose.amountUsd} is not printed beside its label ("${str(loose.label).slice(0, 60)}") ${where} — another row's amount, not kept` };
  const total = fee.value.amountUsd;
  if (typeof total === "number" && Number.isFinite(total)) {
    const lineAmounts = fee.value.lines.map((l) => l.amountUsd).filter((n): n is number => typeof n === "number" && Number.isFinite(n));
    const tied = pairs.some((p) => Math.abs(p.amountUsd - total) < 0.005) || (lineAmounts.length > 1 && Math.abs(lineAmounts.reduce((s, n) => s + n, 0) - total) < 0.01);
    if (!tied) return { ...fee, value: null, notFound: `the total $${total} is neither a printed line of this fee nor the sum of its lines — not kept` };
  }
  return fee;
}

export interface PermitProcessLookupRun {
  saved: boolean;
  reason: string;
  lookup: PermitProcessLookup | null;
  /** One entry per model call: searches used of its cap, how many returned results (grounded), its
   *  wall time — the same facts the per-step log line prints (#206). */
  calls: Array<{ part: string; grounded: number; searches?: number; searchCap?: number; ms?: number; stopReason: string | null; error?: string; pagesRead: number; readPages?: boolean; agency?: string }>;
  /** The model's raw answers and the URLs its searches returned — for offline re-scoring only
   *  (never stored by the job). */
  raw?: { process: string; documentsFees: string; processUrls: string[]; documentsFeesUrls: string[]; portal?: string; portalUrls?: string[] };
  /** Every page the lookup read itself (agencyPageReader), in order, with what came of it. */
  reads?: Array<{ url: string; ok: boolean; reason: string; kind: string }>;
}

/**
 * THE BOUND (per lookup, worst case). Calls: process 1 (+1 retry on an abort) + portal ≤ 2 + documents/
 * fees ≤ 2 (+1 retry each on an abort, WITHOUT page reading) = 8. Searches: 5 (+5) + 2×4 + 2×5 (+2×5)
 * = 38 — no step may search more than LOOKUP_SEARCH_CAP. Page fetches (readPages): 2×3 + 2×3 = 12, each
 * capped at DESIGN_LOOKUP_MAX_PAGE_TOKENS. Time: the portal and documents/fees calls run CONCURRENTLY
 * after the process part (documents/fees starts before the portal catalog reads), so wall time ≤ 4 part
 * budgets (process + retry, documents/fees + retry) = 20 min at the 300 s default. Every call carries
 * its own abort; an aborted/ungrounded call keeps NOTHING (no search results → no value), so a
 * timeout never saves a guess.
 * OUR OWN READS (lookup-recall-2): at most 18 GETs per lookup (agencyPageReader budget) — ≤ 3 agency
 * pages, ≤ 4 portal verifications incl. one hop, ≤ 2 + 2 proposed-portal checks, ≤ 3 catalog reads,
 * ≤ 3 documents — each one try, ≥ 10 s apart per host, 20 s timeout, 15 MB cap; no model tokens except
 * the documents/fees excerpts (≤ 3 × 3,500 chars). They run between part one and parts two/three, so
 * they add ≈ (reads on the busiest host) × 10 s of wall time (≈ 1-2 min), and a portal resolved with
 * its catalog SKIPS the portal model call.
 */
const ABORTED = /abort|timeout|timed out|overloaded|5\d\d/i;
/** THE PER-STEP SEARCH CAP (#206), passed to the server as web_search max_uses: at the cap the model
 *  is refused further searches and answers from what it has. Live (Saratoga Springs UT, 2026-10-06)
 *  the process step was allowed 8 and spent its whole 300 s budget searching (8 × ~37 s), was aborted
 *  with no answer and retried — a 5-minute loss before any other step could start; the retry needed
 *  ONE search. 5 searches fit inside the part budget at that pace (5 × ~37 s ≈ 190 s), so the first
 *  attempt lands. Every step's allowance is at most this. */
export const LOOKUP_SEARCH_CAP = 5;
const PROCESS_SEARCHES = LOOKUP_SEARCH_CAP;
const PORTAL_SEARCHES = Math.min(4, LOOKUP_SEARCH_CAP);
const PORTAL_FETCHES = 3;
const DOCS_SEARCHES = LOOKUP_SEARCH_CAP;
const DOCS_FETCHES = 3;
const partBudgetMs = () => Math.max(300000, Number(process.env.PERMIT_PROCESS_LOOKUP_TIMEOUT_MS) || 0);
const seenOf = (r: WebLookupResult) => [...r.resultUrls, ...(r.fetchedUrls ?? [])];

// ── OUR OWN READ OF THE AGENCY'S PAGES (lookup-recall-2) ─────────────────────────────────
/** What the lookup read ITSELF: the agency's pages (links included), the portal and its public
 *  catalog, the fee schedule / checklist, and the prerequisites / code editions quoted from them. */
export interface AgencyEvidence {
  agencyDomain: string;
  pages: ReadPage[];
  /** The digital-submittal pages the agency's pages link, read before the channel is named
   *  (submissionChannel.submittalFollowUps, at most 3). */
  followUps?: ReadPage[];
  /** How the authority takes submissions, step by step, from its own official pages
   *  (submissionChannel.extractSubmissionChannel). Never a door. */
  submission?: PermitSubmissionChannel | null;
  portal: PortalResolution | null;
  /** URLs we read whose own markers name a permit platform (the R3 self-citation door). */
  platformPages: string[];
  /** Those pages as read, by tenant key (a catalog read needs the entry page's module links). */
  platformReads: Map<string, ReadPage>;
  docs: Array<{ page: ReadPage; kind: "fees" | "checklist"; excerpt: string }>;
  prerequisites: CitedFact<string>[];
  codes: CitedFact<string[]> | null;
  /** HOW THE AGENCY WANTS THE FILES (city how-to pages, 2026-12-07): rules its pages and its linked
   *  electronic-submittal guide state (file names, format, upload window, authorization form…), each
   *  its own sentence, cited. Display only. */
  filingRules?: PermitFilingRule[];
  /** Every URL we read successfully (a page the lookup read counts as seen). */
  seen: string[];
  /** pageKey(url) -> the text we read (for the quote-on-page door). */
  pageTexts: Map<string, string>;
  /** pageKey of every page we asked for that the server says is not there (404 / 410). */
  gone: string[];
  /** Every link on a page we read (page -> href), the resolved portal's included: a page we read
   *  linking exactly a URL attests it (the one portal door, kind (b)). */
  agencyLinks: Array<{ page: string; href: string; printed?: boolean }>;
  /** FEE DOCUMENTS FOUND AND NOT USABLE AS READ (fee round, 2026-11): a schedule the agency's page
   *  links that is dated or archived, and a fee document that came back with nothing readable (a
   *  spreadsheet, a scan, a failed read that was not a refusal). A person reads them; never a guess.
   *  A REFUSED read is not here (readsNeedingAPerson lists those), nor a page that is gone. */
  feeLeads?: Array<{ url: string; reason: string }>;
  /** PRIOR-YEAR FEE SCHEDULES THAT COUNT AS CURRENT in this run (owner, 2026-11-11): the newest
   *  schedule the agency's own pages link, on an official host, read here because nothing current
   *  priced the fee (permitPlatformCatalog.newestLinkedFeeSchedules). pageKey + the year. A fee
   *  cited to one passes the prior-year door (currentFeeSource); every other door still judges it. */
  datedCurrent?: Array<{ url: string; year: number }>;
}
// A document URL (a PDF, a DocumentCenter / WebLink / eDoc view) is permitPlatformCatalog.DOCUMENT_URL —
// ONE pattern (lookup-close-5: this file kept a narrower copy, DOC_URL).
/** Every sourceUrl the answer cites, the issuing agency's first. */
function citedSourceUrls(json: Record<string, unknown> | null): { all: string[]; agency: string } {
  const all: string[] = [];
  let agency = "";
  const walk = (v: unknown, key: string) => {
    if (Array.isArray(v)) { v.forEach((x) => walk(x, key)); return; }
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if (typeof o.sourceUrl === "string" && /^https?:\/\//i.test(o.sourceUrl.trim())) {
      all.push(o.sourceUrl.trim());
      if (key === "issuingAgency" && !agency) agency = o.sourceUrl.trim();
    }
    for (const [k, x] of Object.entries(o)) if (k !== "sourceUrl") walk(x, k);
  };
  walk(json, "");
  return { all: [...new Set(all)], agency };
}
function proposedPortals(json: Record<string, unknown> | null): string[] {
  return [...new Set(((Array.isArray(json?.permits) ? json!.permits : []) as Array<Record<string, unknown>>)
    .map((p) => str((p?.portalUrl as Record<string, unknown> | undefined)?.value)).filter((u) => /^https?:\/\//i.test(u)))];
}
/** The same, per permit and with the raw fact (its quote's words are judged by the door too). */
function proposedPortalsByPermit(json: Record<string, unknown> | null): Array<{ discipline: PermitProcessDiscipline; raw: RawFact }> {
  const out: Array<{ discipline: PermitProcessDiscipline; raw: RawFact }> = [];
  for (const p of (Array.isArray(json?.permits) ? json!.permits : []) as Array<Record<string, unknown>>) {
    const discipline = asDiscipline(p?.discipline);
    const raw = p?.portalUrl as RawFact;
    if (discipline && /^https?:\/\//i.test(str(raw?.value))) out.push({ discipline, raw });
  }
  return out;
}
const MAX_AGENCY_PAGES = 3;
const MAX_DOCS = 3;

/**
 * Read the agency's own pages and what they link. POLITE (agencyPageReader: one try, >= 10 s per
 * host, back off on a refusal, never a login) and BOUNDED (the reader's budget; ≤ 3 agency pages,
 * ≤ 4 portal verifications incl. one hop, ≤ 2 proposed-portal checks, ≤ 3 catalog reads, ≤ 3 documents).
 */
export async function readAgencyEvidence(reader: PageReader, input: {
  ahj: string; state?: string; agencyNames: string[]; citedUrls: string[]; agencyCitation?: string; resultUrls: string[]; resultTitles?: Record<string, string>; proposedPortals: string[];
  /** The names whose jurisdiction TYPE a linked tenant must not contradict (close-3 MF2): the AHJ
   *  and the agency that issues its permits as a whole (top-level or lifted) — never one permit's
   *  cited agency. The AHJ alone when omitted. */
  typeNames?: string[];
  /** The ONE shared official-source predicate for this agency (a government domain, or a domain a
   *  person verified as its own). Only a schedule on such a host may count as current while dated
   *  (newestLinkedFeeSchedules). Omitted: no dated schedule ever counts. */
  officialFeeHost?: (url: string) => boolean;
}): Promise<AgencyEvidence> {
  const names = [input.ahj, ...input.agencyNames].filter(Boolean);
  const typeNames = [...new Set([input.ahj, ...(input.typeNames ?? [])].filter(Boolean))];
  const official = (u: string) => { const h = portalHostOf(u); return Boolean(h) && isOfficialAgencyHost(h, names, input.state); };
  const domOf = (u: string) => registrableDomain(portalHostOf(u));
  // THE AGENCY'S DOMAIN: where its cited agency answer lives; else the official domain the answer
  // cites most, preferring one that carries the AHJ's own name (a state agency's page is read only
  // when it IS the agency's domain — a state portal link must not stand in for a city's).
  let agencyDomain = input.agencyCitation && official(input.agencyCitation) ? domOf(input.agencyCitation) : "";
  const own = names.flatMap((n) => n.toLowerCase().split(/[^a-z]+/)).filter((w) => w.length >= 4 && !["city", "county", "town", "village", "unincorporated"].includes(w));
  if (!agencyDomain) {
    const counts = new Map<string, number>();
    for (const u of input.citedUrls.filter(official)) {
      const d = domOf(u);
      counts.set(d, (counts.get(d) ?? 0) + 1 + (own.some((w) => d.includes(w)) ? 10 : 0));
    }
    agencyDomain = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  }
  // NOTHING CITED (bot-vs-research round 2, a city whose whole site refuses automated reads): the
  // search's own results on the agency's official domain that carries its name are read, so a refusal
  // is recorded for a person's browser (needsPersonRead) instead of the lookup silently finding nothing.
  if (!agencyDomain) agencyDomain = input.resultUrls.filter(official).map(domOf).find((d) => own.some((w) => d.includes(w))) ?? "";
  const onAgency = (u: string) => Boolean(agencyDomain) && domOf(u) === agencyDomain && official(u);
  const pageUrls: string[] = [];
  const addPage = (u: string) => { if (pageUrls.length < MAX_AGENCY_PAGES && !pageUrls.some((x) => pageKey(x) === pageKey(u))) pageUrls.push(u); };
  for (const u of input.citedUrls) if (onAgency(u) && !DOCUMENT_URL.test(u)) addPage(u);
  if (pageUrls.length < 2) for (const u of input.resultUrls) if (onAgency(u) && !DOCUMENT_URL.test(u) && /build|permit|solar|inspect|develop/i.test(u)) addPage(u);
  // THE AUTHORITY'S OWN WALLED PAGE (2026-11-29): a page on its official host (the one shared
  // official-source predicate: a government domain, or a domain recorded as its own) whose plain
  // read is refused takes documentFetch's one-window rung; every other host stays plain-only.
  const ownOfficial = input.officialFeeHost;
  const climb = ownOfficial ? { allowBrowserOn: ownOfficial } : {};
  // ONE WINDOW PER WALLED HOST PER PASS (PR #308 review): the reads queue per host in the order they
  // are asked, so the permit / submittal page is asked FIRST and is the one a walled host's window
  // reads; the pass's other walled pages there stay plain and are listed for a person.
  const priority = (u: string) => (/submi|e-?plan|permit|apply|application|solar/i.test(u) ? 1 : 0);
  const asked = new Map([...pageUrls].sort((a, b) => priority(b) - priority(a)).map((u) => [u, reader.read(u, climb)] as const));
  const pages = await Promise.all(pageUrls.map((u) => asked.get(u)!));
  const okPages = pages.filter((p) => p.ok && p.kind === "html");

  const portal = okPages.length ? await resolvePortalFromPages(reader, okPages, { names, typeNames }) : null;
  const platformPages: string[] = [];
  const platformReads = new Map<string, ReadPage>();
  const notePlatform = (pg: ReadPage) => { platformPages.push(pg.url, pg.finalUrl); platformReads.set(portalTenantKey(pg.url), pg); platformReads.set(portalTenantKey(pg.finalUrl), pg); };
  if (portal?.portalPage) notePlatform(portal.portalPage);
  // THE MODEL'S OWN PORTAL PROPOSALS: read (≤ 2) the ones on a vendor host or the agency's own
  // domain, so a platform page citing itself is attested by what we read (R3).
  for (const u of input.proposedPortals.filter((x) => (isPermitPlatformUrl(x) || onAgency(x) || official(x)) && !DOCUMENT_URL.test(x)).slice(0, 2)) {
    const pg = await reader.read(u);
    if (detectPlatform(pg)) notePlatform(pg);
  }

  // Documents: the fee schedule / checklist the agency's pages link, then the documents the answer
  // cites on official hosts; fee schedules first.
  const docLinks = documentLinks(okPages, names, input.state);
  // A search result on the agency's domain whose TITLE names its fee schedule / solar checklist (the
  // model saw it but its own fetch was refused — url_not_allowed / url_not_accessible).
  for (const [u, t] of Object.entries(input.resultTitles ?? {})) {
    const kind = onAgency(u) ? classifyDocument(t, u) : null;
    if (kind && !docLinks.some((d) => pageKey(d.href) === pageKey(u))) docLinks.push({ href: u, text: t, kind });
  }
  for (const u of input.citedUrls) {
    if (!DOCUMENT_URL.test(u) || !official(u) || docLinks.some((d) => pageKey(d.href) === pageKey(u))) continue;
    const kind = /fee/i.test(u) ? "fees" : "checklist";
    // A cited fee document that is archived / a prior year's / another permit kind's is not read as
    // this job's schedule (close F4).
    if (kind === "fees" && staleOrOtherFeeSource("", u)) continue;
    docLinks.push({ href: u, text: "", kind });
  }
  const picked = [...docLinks.filter((d) => d.kind === "fees").slice(0, 2), ...docLinks.filter((d) => d.kind === "checklist")].slice(0, MAX_DOCS);
  const docPages = await Promise.all(picked.map(async (d) => {
    let page = await reader.read(d.href, climb);
    // A fee PAGE that prices nothing itself links its schedule: one hop to the linked document.
    if (d.kind === "fees" && page.ok && page.kind === "html" && !excerptFor(page, "fees")) {
      const next = page.links.find((l) => classifyDocument(l.text, l.href) === "fees" && DOCUMENT_URL.test(l.href));
      if (next) { const pdf = await reader.read(next.href, climb); if (pdf.ok) page = pdf; }
    }
    return { page, kind: d.kind };
  }));
  const docs = docPages.filter((d) => d.page.ok && d.page.text).map((d) => ({ ...d, excerpt: excerptFor(d.page, d.kind) })).filter((d) => d.excerpt);
  // CHANNEL DISCOVERY (2026-11-29): a page the agency's pages link whose words or address say digital
  // submittal / e-plan / online submittal / upload plans / online permit center / apply online is read
  // too (same reader, same politeness, at most 3), BEFORE the channel is named — a city's solar packet
  // can list only a counter address while its digital-submittal page describes the real steps.
  // ON THE AUTHORITY'S OWN SITE ONLY (PR #308 full review, item 7): official (the shared predicate)
  // AND the agency's own registrable domain or a domain carrying its own name — never any .gov (another
  // agency's page, a utility's interconnection page). Platform, utility-platform, sign-in and password
  // pages are refused inside submissionChannel (isNotAStepsPage).
  const stepsOfficial = (u: string) => (ownOfficial ? ownOfficial(u) : official(u))
    && ((Boolean(agencyDomain) && domOf(u) === agencyDomain) || isAgencyOwnUrl(u, names, input.state));
  const followUpUrls = submittalFollowUps([...okPages, ...docPages.map((d) => d.page).filter((p) => p.ok && p.kind === "html")], stepsOfficial, [...pageUrls, ...docPages.map((d) => d.page.url)]);
  const followUps: ReadPage[] = [];
  for (const u of followUpUrls) followUps.push(await reader.read(u, climb));
  const refusedOwn = [...pages, ...followUps, ...docPages.map((d) => d.page)]
    .filter((pg) => !pg.ok && stepsOfficial(pg.url) && (isRefusal(pg.status, pg.reason) || /backed off/i.test(pg.reason)))
    .map((pg) => ({ url: pg.url, reason: `site refused automated read: ${pg.url} — a person must check it (${str(pg.reason).slice(0, 100)})` }))
    .filter((r, i, all) => all.findIndex((x) => pageKey(x.url) === pageKey(r.url)) === i);
  const submission = extractSubmissionChannel([...okPages, ...followUps, ...docPages.map((d) => d.page)], stepsOfficial, { unread: refusedOwn });
  // THE NEWEST SCHEDULE THE AGENCY STILL LINKS (owner, 2026-11-11). Asked only when no current fee
  // page or document read above priced anything, and only inside the document budget: the newest
  // prior-year schedule the agency's own pages (and the fee pages just read) link, on an official
  // host, is read as this job's schedule. newestLinkedFeeSchedules holds every condition.
  const datedCurrent: Array<{ url: string; year: number }> = [];
  if (input.officialFeeHost && !docs.some((d) => d.kind === "fees")) {
    const feePages = docPages.filter((d) => d.kind === "fees" && d.page.ok && d.page.kind === "html").map((d) => d.page);
    const room = Math.max(0, MAX_DOCS - docPages.length);
    for (const c of newestLinkedFeeSchedules([...okPages, ...feePages], names, input.state, input.officialFeeHost).slice(0, room)) {
      if (docPages.some((d) => pageKey(d.page.url) === pageKey(c.url))) continue;
      const page = await reader.read(c.url);
      docPages.push({ page, kind: "fees" });
      const excerpt = page.ok && page.text ? excerptFor(page, "fees") : "";
      if (!excerpt) continue;
      docs.push({ page, kind: "fees", excerpt });
      datedCurrent.push({ url: pageKey(page.url), year: c.year }, ...(pageKey(page.finalUrl) !== pageKey(page.url) ? [{ url: pageKey(page.finalUrl), year: c.year }] : []));
    }
  }
  // A dated schedule Keelix now relies on is not a "does not rely on it" lead; one it read and
  // could not price stays a person's read, worded as what happened.
  const feeLeads: Array<{ url: string; reason: string }> = datedFeeScheduleLinks(okPages, names, input.state)
    .filter((l) => !datedCurrent.some((d) => d.url === pageKey(l.url)));
  for (const d of docPages) {
    if (d.kind !== "fees") continue;
    const pg = d.page;
    const reason = !pg.ok
      ? (pg.status === 404 || pg.status === 410 || isRefusal(pg.status, pg.reason) || /backed off/i.test(pg.reason) ? "" : `the fee schedule could not be read (${str(pg.reason).slice(0, 80)})`)
      : !str(pg.text) || pg.kind === "other" ? "the fee schedule came back with no readable text (a scan or a spreadsheet)" : "";
    if (reason && !feeLeads.some((l) => pageKey(l.url) === pageKey(pg.url))) feeLeads.push({ url: pg.url, reason });
  }

  const prerequisites: CitedFact<string>[] = [];
  // A fee schedule prices steps; its "plan review" / "registration" rows are not steps to take — the
  // agency pages and the solar checklist are where a prerequisite is stated.
  for (const pg of [...okPages, ...docs.filter((d) => d.kind === "checklist").map((d) => d.page)]) {
    for (const n of extractPrerequisites(pg)) if (!prerequisites.some((x) => x.quote === n.quote)) prerequisites.push({ value: n.value, sourceUrl: n.sourceUrl, quote: n.quote, origin: "lookup" });
  }
  let codes: CitedFact<string[]> | null = null;
  // The adopted editions are quoted from the agency's pages, then from the documents we read (a
  // town's solar-requirements PDF prints "Current Codes 2020 NEC" — close-2 item 4).
  for (const pg of [...okPages, ...docPages.map((d) => d.page).filter((p) => p.ok && p.text)]) {
    const c = extractCodeEditions(pg);
    if (c) { codes = { value: c.editions, sourceUrl: c.sourceUrl, quote: c.quote, origin: "lookup" }; break; }
  }
  // HOW THE AGENCY WANTS THE FILES (city how-to pages, 2026-12-07): the rules its own pages state,
  // and ONE more read — the electronic-submittal / file-naming guide those pages link on the agency's
  // own domain, where most of the rules live (a general guide, so the solar-checklist reader above
  // never picks it). Same polite reader, same budget rules.
  const guideReads: ReadPage[] = [];
  const guide = submittalGuideLinks(okPages, names, input.state)
    .find((l) => onAgency(l.href) && !pages.some((p) => pageKey(p.url) === pageKey(l.href)) && !followUps.some((p) => pageKey(p.url) === pageKey(l.href)) && !docPages.some((d) => pageKey(d.page.url) === pageKey(l.href)));
  if (guide) guideReads.push(await reader.read(guide.href));
  // Ranked across every page before the cap (selectFilingRules): the guide first, then the checklist,
  // then the agency's general pages.
  const filingRules: PermitFilingRule[] = selectFilingRules(
    [...guideReads.filter((p) => p.ok && p.text), ...docs.filter((d) => d.kind === "checklist").map((d) => d.page), ...okPages].map((pg) => extractFilingRules(pg)));
  const seen: string[] = [];
  const pageTexts = new Map<string, string>();
  // Every read the reader made (agency pages, hops, portal checks, documents, channel follow-ups, the submittal guide) —
  // the catalog reads come later and are cited by their own URL.
  const allReads = [...pages, ...docPages.map((d) => d.page), ...followUps, ...guideReads];
  if (portal?.portalPage) allReads.push(portal.portalPage);
  const gone: string[] = [];
  for (const pg of allReads) {
    // A page the server says is NOT THERE (404 / 410) now: a fee cited to it is stale (close F4).
    if (!pg.ok && (pg.status === 404 || pg.status === 410)) gone.push(pageKey(pg.url));
    if (!pg.ok) continue;
    seen.push(pg.url, pg.finalUrl);
    pageTexts.set(pageKey(pg.url), pg.text);
    pageTexts.set(pageKey(pg.finalUrl), pg.text);
  }
  for (const u of platformPages) seen.push(u);
  const agencyLinks: AgencyEvidence["agencyLinks"] = okPages.flatMap((pg) => pg.links.map((l) => ({ page: pg.finalUrl, href: l.href })));
  // A PORTAL ADDRESS PRINTED on a page or document WE READ on the agency's own official domain
  // attests that address as a link on it would (bot-vs-research 2026-11-10: a city's solar checklist
  // PDF prints its portal's address; a PDF has no anchors) — a permit platform's address or one on the
  // agency's own domain, never a vanity host (read for its redirect instead). The door still judges it whole:
  // rule 5, the information-page refusal, the issuer's jurisdiction type, another module.
  for (const pg of [...okPages, ...docPages.map((d) => d.page)]) {
    if (!pg.ok || !pg.text || !onAgency(pg.finalUrl || pg.url)) continue;
    for (const u of portalUrlsInText(pg.text).slice(0, 40)) {
      // Only a permit platform's address or one on the agency's own domain: a vanity host printed in
      // words ("Apply online at www.<city>permits.com") may redirect anywhere, so it stays unattested
      // and the door READS it (portal-truth D3) before anything is kept.
      if (!isPermitPlatformUrl(u) && domOf(u) !== agencyDomain) continue;
      if (!agencyLinks.some((l) => printedKey(l.href) === printedKey(u))) agencyLinks.push({ page: pg.finalUrl || pg.url, href: u, printed: true });
    }
  }
  // The resolver read the page that links the portal it resolved (a hop page is not in okPages).
  if (portal) agencyLinks.push({ page: portal.sourceUrl, href: portal.url });
  return { agencyDomain, pages, ...(followUps.length ? { followUps } : {}), submission, portal, platformPages: [...new Set(platformPages)], platformReads, docs, prerequisites: prerequisites.slice(0, 6), codes, ...(filingRules.length ? { filingRules } : {}), seen: [...new Set(seen)], pageTexts, gone, agencyLinks, ...(feeLeads.length ? { feeLeads } : {}), ...(datedCurrent.length ? { datedCurrent } : {}) };
}

/** THIS AHJ'S OWN KB EVIDENCE for the portal door: the portals its permit_utility_knowledge rows
 *  name (own), and among them the ones a PERSON verified (isVerifiedKnowledge — never confidence
 *  "mixed"). A Salesforce host is kept whatever its tenant (the D2b carve-out reads it); a utility
 *  host or an information page is nobody's portal. No other-entity claims: whose portal a host is
 *  by the KB's other rows is judged at the KB write door, not here. */
export async function lookupPortalEntity(db: AppDb, state: string, ahj: string): Promise<PortalEntity | null> {
  const name = str(ahj);
  if (!name) return null;
  const { isVerifiedKnowledge } = await import("./knowledgeBase");
  const key = normalizeAhjName(name);
  const rows = db.query<{ ahj: string; portal_url: string | null; portal_name: string | null; verified_at: string | null }>(
    "SELECT ahj, portal_url, portal_name, verified_at FROM permit_utility_knowledge WHERE ahj IS NOT NULL AND ahj != '' AND lower(state) = lower(?)", [str(state)],
  ).filter((r) => normalizeAhjName(str(r.ahj)) === key);
  const own: string[] = [];
  const verified: string[] = [];
  for (const r of rows) {
    for (const u of [str(r.portal_url), str(r.portal_name)]) {
      if (!portalHostOf(u) || isInformationalPageUrl(u)) continue;
      if (!trackSafeUrl("permit", u) && !salesforceTenantKind(u)) continue;
      own.push(u);
      if (isVerifiedKnowledge(r)) verified.push(u);
    }
  }
  return { scope: "ahj", state: str(state), name, ownPortals: [...new Set(own)], verifiedPortals: [...new Set(verified)], otherClaims: [] };
}

/** The portal's public catalog -> the record type for each permit of this job (chooseRecordType),
 *  every solar candidate kept with its condition. */
export function recordTypeFromCatalog(catalog: PortalCatalog | null, discipline: PermitProcessDiscipline, permitPath: string | undefined, modelValue: string | null): {
  recordType: CitedFact<string> | null; candidates: RecordTypeCandidate[]; question: string;
} {
  if (!catalog || !catalog.types.length) return { recordType: null, candidates: [], question: "" };
  const all = solarRecordTypeCandidates(catalog);
  const pool = all.filter((c) => c.discipline === null || c.discipline === discipline || discipline === "combo");
  if (!pool.length) return { recordType: null, candidates: [], question: "" };
  let { chosen, question } = chooseRecordType(pool, permitPath);
  // A CITED record type (the agency's own words) that names ONE candidate — by its label, or by the
  // path it names ("SolarAPP+", "prescriptive") — decides it (close F5).
  if (!chosen && modelValue) {
    const hit = candidateNamedBy(pool, modelValue);
    if (hit) { chosen = hit; question = ""; }
  }
  return {
    recordType: chosen ? { value: chosen.label, sourceUrl: chosen.sourceUrl, quote: chosen.quote, origin: "lookup" } : { value: null, sourceUrl: catalog.sourceUrl, quote: "", origin: "lookup", notFound: question },
    candidates: pool,
    question,
  };
}

/** The production reader: on when a model key is set (the lookup runs at all), page reading is not
 *  switched off (PERMIT_LOOKUP_PAGE_READ=off) and document downloads are allowed. A stubbed-model
 *  test (no key) never touches the network unless it passes its own reader. `maxReads`: the read
 *  budget (the form acquisition reads ONE forms page through the same switches). */
export function defaultLookupReader(maxReads = 18): PageReader | null {
  if (!process.env.ANTHROPIC_API_KEY || /^(off|0|false)$/i.test(str(process.env.PERMIT_LOOKUP_PAGE_READ)) || documentFetchDisabled()) return null;
  return createPageReader({ maxReads });
}

/**
 * Run the lookup for one AHJ and land it. `force` re-runs over a seeded row (never over a verified
 * one — the write path refuses). System facts (DC kW / AC kVA / path) only shape the fee question.
 * `reader`: the page reader (tests pass one over saved pages; null = no page reading).
 */
export async function runPermitProcessLookup(
  db: AppDb,
  llm: Pick<LLMProvider, "webLookup">,
  input: {
    state: string; ahj: string; utility?: string; dcKw?: string | number; acKw?: string | number; permitPath?: string; force?: boolean; reader?: PageReader | null;
    /** Called ONCE, as soon as a grounded process part has named who issues each permit (and the
     *  delegation rows saying so are written) — before the portal and documents/fees steps run. The
     *  job queues the permit-track fee research here instead of after the whole lookup (#206).
     *  Best effort: a throw here never changes the lookup. */
    onIssuerKnown?: (issuer: { issuingAgency: string | null; disciplines: PermitProcessDiscipline[] }) => void;
  },
): Promise<PermitProcessLookupRun> {
  const calls: PermitProcessLookupRun["calls"] = [];
  const existing = getPermitProcessLookup(db, input.state, input.ahj);
  if (existing?.confidence === "verified") return { saved: false, reason: "a person verified this AHJ's process", lookup: existing, calls };
  // A seeded row whose part was NEVER ASKED (F-b: an aborted portal / documents-fees call) is
  // re-asked without `force` — the trigger's 24 h dedupe bounds how often.
  if (existing && !input.force && !lookupHasUnaskedPart(existing)) return { saved: false, reason: "already looked up (seeded)", lookup: existing, calls };
  if (!llm.webLookup) return { saved: false, reason: "no web lookup available (no model key)", lookup: existing, calls };
  const webLookup = llm.webLookup.bind(llm);
  // Every call timed, and its cap remembered, for the per-step line below.
  const timing = new WeakMap<WebLookupResult, { ms: number; cap: number }>();
  const ask = async (q: Parameters<typeof webLookup>[0]): Promise<WebLookupResult> => {
    const t0 = Date.now();
    const r = await webLookup(q);
    timing.set(r, { ms: Date.now() - t0, cap: q.maxSearches ?? 0 });
    return r;
  };
  const reader = input.reader === undefined ? defaultLookupReader() : input.reader;
  const entity = await lookupPortalEntity(db, input.state, input.ahj);
  // ONE LINE PER STEP (#206): searches used of the cap, how many returned results, and whether the
  // answer counts as grounded — so the next slow lookup is diagnosable from the log without a re-run.
  const logCall = (part: string, r: WebLookupResult, extra: { readPages?: boolean; agency?: string; grounded?: boolean } = {}) => {
    const { grounded: groundedAnswer, ...rest } = extra;
    const t = timing.get(r);
    calls.push({ part, grounded: r.groundedSearches, searches: r.searches, ...(t ? { searchCap: t.cap, ms: t.ms } : {}), stopReason: r.stopReason, error: r.error, pagesRead: r.pagesRead, ...rest });
    logger.info("permit-process", `permitProcessLookup.${part} ${input.ahj} (${input.state}): ${r.error ? "failed" : "answered"} ms=${t?.ms ?? "?"} searches=${r.searches ?? 0}/${t?.cap ?? "?"} withResults=${r.groundedSearches} grounded=${groundedAnswer ?? r.groundedSearches > 0} pagesRead=${r.pagesRead} stop=${r.stopReason ?? "-"}${rest.agency ? ` agency=${rest.agency}` : ""}${r.error ? ` err=${str(r.error).slice(0, 160)}` : ""}`);
  };

  const where = `Jurisdiction: ${input.ahj}\nState: ${input.state}`;
  // Part one decides WHICH agency the later parts ask about, so an abort here is retried ONCE (an
  // abort is transient; an answer that ran and found nothing is not retried).
  const askProcess = () => ask({ label: "permitProcessLookup.process", system: processLookupSystemFor(input.state), user: where, maxTokens: 8000, maxSearches: PROCESS_SEARCHES, readPages: false, timeoutMs: partBudgetMs() });
  let p1 = await askProcess();
  logCall("process", p1, { readPages: false });
  if (p1.error && ABORTED.test(p1.error)) {
    p1 = await askProcess();
    logCall("process (retry)", p1, { readPages: false });
  }
  const ungrounded = (why: string) => ({ value: null, sourceUrl: "", quote: "", origin: "lookup" as const, notFound: why });
  const grounded1 = p1.groundedSearches > 0;
  const first = grounded1 ? parseProcessPart(p1.text, seenOf(p1), p1.stopReason, [], entity, input) : null;

  // WHO ISSUES EACH PERMIT, decided ONCE from a parsed part one and read by every door below.
  //   publisherName — the agency whose pages our read reads: the top-level (or lifted) agency, else
  //   the AHJ itself. A permit is ISSUED BY THE PUBLISHER when it cites no agency or cites that one —
  //   sameAgencyName (close-5 MF4), which sees through a department suffix and a stray "/": "City of
  //   Charleston Permit Center /" is the City of Charleston. Only such a permit takes the portal the
  //   publisher's own page links (close F6, close-2 MF1: Santa Fe County's page vs the State's
  //   electrical permit — never assumed, WHATEVER DOMAIN the citation sits on: with no top agency a
  //   permit's cited OTHER agency is never the publisher, even when the county's own FAQ is where
  //   "electrical permits are issued by the State CID" is printed; the portal step asks that agency).
  //   THE TYPE SET IS THE ISSUER'S (close-3 MF2, close-4 D1c): for a publisher-issued permit the AHJ
  //   and the top agency — never one permit's cited agency, which would widen "City of Marion" to
  //   {city, county} the moment the electrical permit cites Marion County; for a permit another cited
  //   agency issues, that agency alone (its portal serves only its permit).
  const issuerOf = (permits: PermitProcessPermitAnswer[], top: CitedFact<string>) => {
    const lifted = liftAgreedAgency(top, permits);
    const publisherName = lifted.value ?? input.ahj;
    const cited = (d: PermitProcessDiscipline) => permits.find((p) => p.discipline === d)?.issuingAgency.value ?? null;
    const publisher = (d: PermitProcessDiscipline) => { const c = cited(d); return !c || sameAgencyName(c, publisherName); };
    const typeNamesFor = (d: PermitProcessDiscipline) => [...new Set(publisher(d) ? [input.ahj, lifted.value ?? ""] : [cited(d) ?? ""])].filter(Boolean);
    const namesFor = (d: PermitProcessDiscipline) => [...new Set([input.ahj, lifted.value ?? "", cited(d) ?? ""])].filter(Boolean);
    return { lifted, publisherName, cited, publisher, typeNamesFor, namesFor };
  };

  // OUR OWN READ of the agency's pages, the portal they link and its public catalog (grounded
  // answers only: an ungrounded part one names no page worth reading).
  let ev: AgencyEvidence | null = null;
  let siteVouchRun: { vouches: SiteVouch[]; read: string[] } = { vouches: [], read: [] };
  if (reader && first) {
    const p1json = parseJsonLoose(p1.text);
    const cited = citedSourceUrls(p1json);
    const agencyNames = [first.issuingAgency.value, ...first.permits.map((p) => p.issuingAgency.value)].filter((x): x is string => Boolean(x));
    const agencyCitation = first.issuingAgency.value ? first.issuingAgency.sourceUrl : first.permits.find((p) => p.issuingAgency.value)?.issuingAgency.sourceUrl;
    const pre = issuerOf(first.permits, first.issuingAgency);
    // THE MODEL'S PORTAL PROPOSALS WORTH READING (close-5 MF1): each raw part-one portal goes through
    // the ONE door now, with what is known before any read — a candidate refused OUTRIGHT (rule 5,
    // another module, the issuer's jurisdiction type: DENBYCOUNTY for the City of Denby's own
    // permit) by every permit citing it is not read at all; one merely unattested so far is read,
    // so a platform page citing itself is attested by what we read (R3).
    const worthReading = new Map<string, boolean>();
    for (const { discipline, raw: rawPortal } of proposedPortalsByPermit(p1json)) {
      const u = str(rawPortal?.value);
      const dec = acceptPortalForPermit(rawPortal, "process part", { seenUrls: seenOf(p1), names: pre.namesFor(discipline), typeNames: pre.typeNamesFor(discipline), entity });
      worthReading.set(u, (worthReading.get(u) ?? false) || !OUTRIGHT_REFUSALS.has(dec.code));
    }
    // A GOVERNMENT PAGE VOUCHES (owner, 2026-11-13; governmentVouches.ts): when the answer's own pages
    // sit on a non-government site that could be this AHJ's and is not yet recorded as its own, the
    // government pages among its citations and search results (≤ 2) are read for a link to that site
    // in the AHJ's name. Before the agency read, so this run's official checks already see it.
    const recordedHosts = (() => { try { return officialAuthorityHosts(db, input.state, input.ahj); } catch { return []; } })();
    try {
      siteVouchRun = await findSiteVouches(reader, { kind: "ahj", state: input.state, names: vouchNamesFor(input.ahj, first) },
        { candidateUrls: [...cited.all, ...p1.resultUrls], officialHosts: recordedHosts });
    } catch (err) {
      logger.warn("permit-process", `site vouch read failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    // The one shared official-source predicate for THIS authority: a government domain, or a domain
    // recorded as its own (a person's, or a government page's vouch). Only a schedule there may count
    // as current while dated.
    const verifiedHosts = [...new Set([...recordedHosts, ...siteVouchRun.vouches.map((v) => v.host)])];
    const officialFeeHost = (u: string) => isOfficialSourceHost(u, verifiedHosts);
    try {
      ev = await readAgencyEvidence(reader, { ahj: input.ahj, state: input.state, agencyNames, citedUrls: cited.all, agencyCitation, resultUrls: p1.resultUrls, resultTitles: p1.resultTitles, proposedPortals: [...worthReading.entries()].filter(([, ok]) => ok).map(([u]) => u), typeNames: [...new Set([input.ahj, pre.lifted.value ?? ""])].filter(Boolean), officialFeeHost });
    } catch (err) {
      logger.warn("permit-process", `agency page read failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const catalogs = new Map<string, Promise<PortalCatalog | null>>();
  const catalogFor = (url: string, portalPage?: ReadPage): Promise<PortalCatalog | null> => {
    if (!reader) return Promise.resolve(null);
    const key = portalTenantKey(url);
    if (!catalogs.has(key)) {
      const platform = platformOfUrl(url) ?? (portalPage ? detectPlatform(portalPage) : null);
      catalogs.set(key, platform === "energov" || platform === "accela"
        ? readPortalCatalog(reader, { url, platform, sourceUrl: url, quote: "", via: "vendor link", portalPage }).catch(() => null)
        : Promise.resolve(null));
    }
    return catalogs.get(key)!;
  };
  const platformPages = ev?.platformPages ?? [];
  const part1 = first
    ? (ev ? parseProcessPart(p1.text, [...seenOf(p1), ...ev.seen], p1.stopReason, platformPages, entity, input) : first)
    : { issuingAgency: ungrounded(p1.error ? `lookup failed: ${p1.error.slice(0, 120)}` : "no web search returned results — nothing kept from memory"), permitStructure: ungrounded("no grounded search"), permits: [] as PermitProcessPermitAnswer[], prerequisites: [] as CitedFact<string>[], problem: p1.error ?? "ungrounded", buildingProgram: undefined, unincorporatedZoning: undefined, groundMountZoning: undefined, batteryPermitting: undefined, reviewTime: undefined };

  // ASK THE AGENCY THAT ISSUES EACH PERMIT. Lift an agency every permit agrees on; then group.
  const issuer = issuerOf(part1.permits, part1.issuingAgency);
  const issuingAgency = issuer.lifted;
  const disciplines: PermitProcessDiscipline[] = part1.permits.length ? part1.permits.map((p) => p.discipline) : (part1.permitStructure.value === "combo" ? ["combo"] : ["structural", "electrical"]);
  const groups = agenciesToAsk(input.ahj, issuingAgency, part1.permits, disciplines);
  const byDiscipline = new Map(part1.permits.map((p) => [p.discipline, p] as const));
  const system = `System: ${str(input.dcKw) || "?"} kW DC, ${str(input.acKw) || "?"} kVA AC, permit path: ${str(input.permitPath) || "unknown"}`;

  // THE ISSUER IS KNOWN NOW (#206). A grounded, unerrored part one decides who issues each permit, and
  // nothing after it changes that, so the delegation rows it implies are written here (the same rows
  // applyLookupFees writes on landing — saving one twice changes nothing) and the caller is told: the
  // permit-track fee research then starts beside the portal and documents/fees steps instead of
  // waiting minutes for them. An errored or ungrounded part one tells nobody (the run throws).
  if (first && !p1.error) {
    const issuerPermits: Array<Pick<PermitProcessPermitAnswer, "discipline" | "issuingAgency">> = part1.permits.length
      ? part1.permits : disciplines.map((d) => ({ discipline: d, issuingAgency: ungrounded("not found") }));
    for (const permit of issuerPermits) {
      try { saveLookupDelegation(db, { state: input.state, ahj: input.ahj, issuingAgency }, permit); } catch (err) { logger.warn("permit-process", `delegation landing failed: ${err instanceof Error ? err.message : String(err)}`); }
    }
    try { input.onIssuerKnown?.({ issuingAgency: issuingAgency.value ?? null, disciplines }); } catch { /* best effort */ }
  }

  // THE PORTAL RESOLVED FROM THE AGENCY'S OWN PAGE (our read attests it) outranks a model-cited one;
  // its public catalog names the record type in the PORTAL'S words. ONLY FOR THE PERMITS ITS
  // PUBLISHER ISSUES (issuerOf above).
  const detPortal: CitedFact<string> | null = ev?.portal ? { value: ev.portal.url, sourceUrl: ev.portal.sourceUrl, quote: ev.portal.quote, origin: "lookup" } : null;
  const issuedByPublisher = issuer.publisher;
  const resolverWithheld = new Map<PermitProcessDiscipline, PermitFilingChannel>();
  // The portal step's answers (filled below), declared here because the channel is read from it.
  const portalFor = new Map<PermitProcessDiscipline, PortalStepAnswer>();
  const platformReads = ev?.platformReads ?? new Map<string, ReadPage>();
  const ourSeen = ev?.seen ?? [];
  // THE ONE DOOR, TWICE: every candidate — ours from the agency's page, part one's cited, (later) the
  // portal step's — judged by acceptPortalForPermit against the jurisdiction that issues THIS permit;
  // the first accepted wins, else the most informative refusal. `portalOf` is the judgement BEFORE
  // the portal step (close-5 MF1: the catalog read and the "is a portal still needed" question used
  // to see part one's RAW cited portal, which had only passed the parse-time door — so a refused
  // county tenant's catalog was saved as the city's record type and its permit never re-asked);
  // `finalPortal` is the same judgement with the step's candidate and search results added.
  const doorContextFor = (d: PermitProcessDiscipline, extra: { seen: string[]; platformPages: string[] }): PortalDoorContext => ({
    seenUrls: [...seenOf(p1), ...ourSeen, ...extra.seen],
    platformPages: [...new Set([...platformPages, ...extra.platformPages])],
    agencyLinks: ev?.agencyLinks ?? [], names: issuer.namesFor(d), typeNames: issuer.typeNamesFor(d), entity,
  });
  const notDecided: PortalDecision = { fact: ungrounded("not found"), source: "process part", attestedBy: null, code: "none" };
  const judgePortal = (candidates: Array<{ raw: RawFact; source: PortalCandidateSource }>, ctx: PortalDoorContext) => {
    const decisions = candidates.map((c) => ({ ...acceptPortalForPermit(c.raw, c.source, ctx), claimed: str(c.raw?.value) }));
    const accepted = decisions.find((x) => x.fact.value);
    // Else: a refusal with a value (its reason names the door) > the portal step's not-found /
    // not-asked (it was asked last, of the issuing agency) > part one's not-found.
    const chosen = accepted ?? decisions.find((x) => x.claimed) ?? decisions.find((x) => x.source === "portal step") ?? decisions.find((x) => x.source === "process part") ?? decisions[0] ?? notDecided;
    return { decisions, accepted, chosen };
  };
  // THE CITED FILING CHANNEL of each permit: part one's, else the portal step's (asked of the issuer).
  const channelOf = (d: PermitProcessDiscipline): Pick<PermitProcessPermitAnswer, "channel" | "alternateChannels"> => {
    const one = byDiscipline.get(d);
    const step = portalFor.get(d);
    const pick = one?.channel?.value ? one : step?.channel?.value ? step : one?.channel ? one : step;
    return pick?.channel ? { channel: pick.channel, ...(pick.alternateChannels?.length ? { alternateChannels: pick.alternateChannels } : {}) } : {};
  };
  const baseCandidates = (d: PermitProcessDiscipline, partOne: CitedFact<string> | undefined): Array<{ raw: RawFact; source: PortalCandidateSource }> => {
    const out: Array<{ raw: RawFact; source: PortalCandidateSource }> = [];
    // A PERMIT FILED BY EMAIL / IN PERSON / BY MAIL / WITH ANOTHER PERMIT, as a cited page says, takes
    // no portal from the vendor-link resolver (the vendor link on that page is something else: an
    // inspection scheduler, the portal for the OTHER permit). A model-cited portal is still judged.
    const nonPortal = citedNonPortalChannel(channelOf(d));
    if (detPortal && issuedByPublisher(d) && nonPortal) resolverWithheld.set(d, nonPortal);
    if (detPortal && issuedByPublisher(d) && !nonPortal) out.push({ raw: { value: detPortal.value, sourceUrl: detPortal.sourceUrl, quote: detPortal.quote }, source: "agency page (our read)" });
    // A claim the PARSE-TIME door refused for want of evidence stays a candidate (its `claimed`), so
    // the final door can judge it with everything read since (portal-truth D3: a redirect we read).
    if (partOne) out.push({ raw: { value: partOne.value ?? (partOne.claimed || null), sourceUrl: partOne.sourceUrl, quote: partOne.quote, notFound: partOne.notFound }, source: "process part" });
    return out;
  };
  const preDecided = new Map<PermitProcessDiscipline, PortalDecision>();
  const portalOf = (d: PermitProcessDiscipline): CitedFact<string> => {
    if (!preDecided.has(d)) preDecided.set(d, judgePortal(baseCandidates(d, byDiscipline.get(d)?.portalUrl), doorContextFor(d, { seen: [], platformPages: [] })).chosen);
    return preDecided.get(d)!.fact;
  };
  const pageFor = (url: string) => platformReads.get(portalTenantKey(url)) ?? (ev?.portal && portalTenantKey(ev.portal.url) === portalTenantKey(url) ? ev.portal.portalPage : undefined);
  const recordFor = new Map<PermitProcessDiscipline, ReturnType<typeof recordTypeFromCatalog>>();
  const fillRecordTypes = async (ds: PermitProcessDiscipline[], portalUrlOf: (d: PermitProcessDiscipline) => string | null, modelRt: (d: PermitProcessDiscipline) => string | null) => {
    for (const d of ds) {
      const url = portalUrlOf(d);
      if (!url || recordFor.has(d)) continue;
      const cat = await catalogFor(url, pageFor(url));
      const r = recordTypeFromCatalog(cat, d, input.permitPath, modelRt(d));
      if (r.candidates.length) recordFor.set(d, r);
    }
  };
  // A CITED RECORD TYPE COUNTS ONLY BESIDE THE PORTAL IT BELONGS TO (close-6 MF1): the one predicate,
  // asked of part one's and the step's types wherever they steer a choice or answer "is a record type
  // still needed" — a type read off another tenant's page never names a candidate of the saved portal.
  const rtCtx = (d: PermitProcessDiscipline) => ({ names: issuer.namesFor(d), typeNames: issuer.typeNamesFor(d), state: input.state });
  const citedRt = (d: PermitProcessDiscipline, portalUrl: string | null, ...facts: Array<CitedFact<string> | undefined>): string | null => {
    for (const f of facts) if (f?.value && recordTypeBelongsToPortal(f, portalUrl, rtCtx(d))) return f.value;
    return null;
  };
  // Pages we read for documents / fees, handed to that question verbatim (compact excerpts) — the
  // model may cite them, and a quote cited to one must be ON it (parseDocsFeesPart's page door).
  const pageBlock = ev?.docs.length
    ? `\n\nPages already read for you (quote them exactly; cite the URL exactly as given). They may not cover everything — search for anything they do not state:\n${ev.docs.map((d, i) => `[${i + 1}] ${d.page.finalUrl} (${d.kind === "fees" ? "fee schedule" : "checklist / requirements"})\n${d.excerpt}`).join("\n\n")}`
    : "";

  // DOCUMENTS/FEES STARTS NOW (#206), before the portal catalog reads below: its question needs only
  // the agency and the pages already read, never a record type, so it no longer waits out the
  // catalog's polite per-host gaps. Reading fee-schedule PDFs can outrun the part budget (the recall
  // eval: 3 of 7 aborted at 300 s); an ABORTED page-reading call is retried once without page reading
  // — the lighter question that finished before — so reading pages never costs the answer the lookup
  // used to get.
  type Answer = { kind: "portal" | "docs"; agency: string; disciplines: PermitProcessDiscipline[]; r: WebLookupResult; first?: WebLookupResult };
  const docsTasks = groups.map((g): Promise<Answer> => {
    const head = `Issuing agency: ${g.agency}\nFor permits in: ${input.ahj}, ${input.state}`;
    const askDocs = (readPages: boolean) => ask({ label: "permitProcessLookup.documentsFees", system: DOCS_FEES_LOOKUP_SYSTEM, user: `${head}\nPermits: ${g.disciplines.join(", ")}\n${system}${pageBlock}`, maxTokens: 8000, maxSearches: DOCS_SEARCHES, readPages, ...(readPages ? { maxFetches: DOCS_FETCHES } : {}), timeoutMs: partBudgetMs() });
    return askDocs(true).then(async (firstTry) => {
      if (!(firstTry.error && ABORTED.test(firstTry.error))) return { kind: "docs" as const, agency: g.agency, disciplines: g.disciplines, r: firstTry };
      return { kind: "docs" as const, agency: g.agency, disciplines: g.disciplines, r: await askDocs(false), first: firstTry };
    });
  });
  // Settled before any await below, so a step that fails while the catalog is read is never an
  // unhandled rejection; Promise.all still sees the original promises.
  for (const t of docsTasks) t.catch(() => undefined);

  // THE CATALOG OF A PORTAL THE DOOR ACCEPTED (close-5 MF1): a refused tenant contributes nothing.
  await fillRecordTypes(disciplines, (d) => portalOf(d).value ?? null, (d) => citedRt(d, portalOf(d).value, byDiscipline.get(d)?.recordType));

  // THE PORTAL IS ITS OWN GROUNDED STEP (reading the agency's pages), for the permits still without a
  // portal or a record type (none when our read resolved the portal and its catalog named the solar
  // types). It runs concurrently with documents/fees. Answers are consumed per group in the old order
  // (portal, then documents/fees): the portal step's page reads widen what documents/fees may cite.
  const tasks: Array<Promise<Answer>> = [];
  groups.forEach((g, gi) => {
    // "IS A PORTAL STILL NEEDED" IS THE ONE RECORD-TYPE QUESTION (close-6 MF1): a permit whose JUDGED
    // portal has a record type — from that portal's catalog, or a cited type that belongs to it — needs
    // no step; with no judged portal neither can hold, so the permit is asked (the old separate
    // "portal known?" half was redundant, and the close-5 skeptic's V1 showed it could drift alone).
    const needPortal = g.disciplines.filter((d) => !(recordFor.has(d) || citedRt(d, portalOf(d).value, byDiscipline.get(d)?.recordType)));
    const head = `Issuing agency: ${g.agency}\nFor permits in: ${input.ahj}, ${input.state}`;
    if (needPortal.length) {
      tasks.push(ask({ label: "permitProcessLookup.portal", system: PORTAL_LOOKUP_SYSTEM, user: `${head}\nPermits: ${needPortal.join(", ")}`, maxTokens: 6000, maxSearches: PORTAL_SEARCHES, readPages: true, maxFetches: PORTAL_FETCHES, timeoutMs: partBudgetMs() })
        .then((r) => ({ kind: "portal" as const, agency: g.agency, disciplines: needPortal, r })));
    }
    tasks.push(docsTasks[gi]);
  });
  const answers = await Promise.all(tasks);

  // Keyed by (agency, discipline): each group's answer fills only the permits asked of that agency.
  const docsFor = new Map<PermitProcessDiscipline, { documents: CitedFact<string[]>; fee: CitedFact<PermitFeeAnswer> }>();
  const problems: string[] = [part1.problem];
  const prerequisites = [...part1.prerequisites];
  const raw = { process: p1.text, documentsFees: "", processUrls: p1.resultUrls, documentsFeesUrls: [] as string[], portal: "", portalUrls: [] as string[] };
  const pageTexts = ev?.pageTexts ?? new Map<string, string>();
  const gone = [...(ev?.gone ?? [])];
  let groundedParts = grounded1 ? 1 : 0;
  for (const a of answers) {
    if (a.first) logCall("documentsFees", a.first, { readPages: true, agency: a.agency, grounded: false });
    // GROUNDED = the web search returned results, OR (documents/fees) the pages WE read were handed to
    // the question: an answer may rest on them alone (measured: with the fee schedule in hand the model
    // ran no search, and "no search" read as model memory and discarded the whole answer). Every value
    // is still cited to a page the search returned or we read, and a quote cited to our page must be ON it.
    const grounded = a.r.groundedSearches > 0 || (a.kind === "docs" && Boolean(pageBlock) && !a.r.error && Boolean(a.r.text));
    logCall(a.kind === "portal" ? "portal" : a.first ? "documentsFees (retry, no page reading)" : "documentsFees", a.r, { readPages: !a.first, agency: a.agency, grounded });
    if (grounded && !a.r.error) groundedParts++;
    if (a.kind === "portal") {
      raw.portal += (raw.portal ? "\n" : "") + a.r.text;
      raw.portalUrls.push(...seenOf(a.r));
      // The portal step's proposals: read (≤ 2) so a platform page citing itself is attested (R3).
      const pagesNow = [...platformPages];
      if (reader && grounded) {
        for (const u of proposedPortals(parseJsonLoose(a.r.text)).filter((x) => !pagesNow.includes(x) && (isPermitPlatformUrl(x) || isOfficialAgencyHost(portalHostOf(x), [input.ahj, g0(groups)], input.state))).slice(0, 2)) {
          const pg = await reader.read(u);
          if (detectPlatform(pg)) { pagesNow.push(pg.url, pg.finalUrl); ourSeen.push(pg.url, pg.finalUrl); platformReads.set(portalTenantKey(pg.url), pg); platformReads.set(portalTenantKey(pg.finalUrl), pg); }
        }
      }
      const pp = grounded ? parsePortalPart(a.r.text, [...seenOf(a.r), ...ourSeen], a.r.stopReason, pagesNow, entity) : { byDiscipline: new Map(), prerequisites: [], problem: a.r.error ?? "portal lookup ungrounded" };
      if (pp.problem) problems.push(pp.problem);
      prerequisites.push(...pp.prerequisites);
      for (const d of a.disciplines) {
        // A single combo answer covers each asked discipline only when that is all it answered.
        const hit = pp.byDiscipline.get(d) ?? (pp.byDiscipline.size === 1 && pp.byDiscipline.has("combo") ? pp.byDiscipline.get("combo") : undefined);
        if (hit) portalFor.set(d, hit);
        // AN ABORTED STEP WAS NOT ASKED (F-b): the row says so, and is re-asked (never "not found").
        else if (a.r.error) portalFor.set(d, { portalUrl: notAsked("portal", a.r.error), recordType: notAsked("record type", a.r.error) });
      }
    } else {
      raw.documentsFees += (raw.documentsFees ? "\n" : "") + a.r.text;
      raw.documentsFeesUrls.push(...seenOf(a.r));
      // A CITED FEE SCHEDULE WE HAVE NOT READ: one polite read (≤ 2 per answer) to learn whether it is
      // still there — a schedule that 404s now was replaced (close F4: a FY25-26 PDF cited in FY26-27).
      if (reader && grounded) {
        const feeUrls = [...new Set(((parseJsonLoose(a.r.text)?.permits ?? []) as Array<Record<string, unknown>>)
          .map((p) => p?.fee as Record<string, unknown> | undefined).filter((f) => f?.value != null)
          .map((f) => str(f?.sourceUrl)).filter((u) => /^https?:\/\//i.test(u)))]
          .filter((u) => !pageTexts.has(pageKey(u)) && !gone.includes(pageKey(u))).slice(0, 2);
        for (const u of feeUrls) {
          const pg = await reader.read(u);
          if (!pg.ok && (pg.status === 404 || pg.status === 410)) gone.push(pageKey(u));
        }
        // THE SAME ONE READ FOR A CITED DOCUMENTS LIST (#560: a retired solar PDF, a 404, was kept
        // as Saratoga Springs' list) — its own bound (≤ 2), so the fee reads above keep theirs.
        const docUrls = [...new Set(((parseJsonLoose(a.r.text)?.permits ?? []) as Array<Record<string, unknown>>)
          .map((p) => p?.documents as Record<string, unknown> | undefined).filter((d) => d?.value != null)
          .map((d) => str(d?.sourceUrl)).filter((u) => /^https?:\/\//i.test(u)))]
          .filter((u) => !pageTexts.has(pageKey(u)) && !gone.includes(pageKey(u)) && !feeUrls.includes(u)).slice(0, 2);
        for (const u of docUrls) {
          const pg = await reader.read(u);
          if (!pg.ok && (pg.status === 404 || pg.status === 410)) gone.push(pageKey(u));
        }
      }
      const df = grounded ? parseDocsFeesPart(a.r.text, [...seenOf(a.r), ...ourSeen], a.r.stopReason, pageTexts, gone, (ev?.datedCurrent ?? []).map((d) => d.url)) : { byDiscipline: new Map(), problem: a.r.error ?? "ungrounded" };
      if (df.problem) problems.push(df.problem);
      for (const d of a.disciplines) {
        const hit = df.byDiscipline.get(d);
        if (hit) docsFor.set(d, hit);
        // AN ABORTED PART WAS NOT ASKED (F-b): never an all-not-found answer that reads "looked up,
        // nothing found" and blocks the re-queue — the row says "not asked" and is re-asked.
        else if (a.r.error) docsFor.set(d, { documents: notAsked("documents", a.r.error), fee: notAsked("fee", a.r.error) });
        else if (!docsFor.has(d)) docsFor.set(d, { documents: ungrounded(df.problem || "not found"), fee: ungrounded(df.problem || "not found") });
      }
    }
  }

  const basePermits: PermitProcessPermitAnswer[] = part1.permits.length ? part1.permits : disciplines.map((d) => ({
    discipline: d, label: d as string,
    issuingAgency: ungrounded("not found"), portalUrl: ungrounded("not found"), recordType: ungrounded("not found"),
    documents: ungrounded("not found"), fee: ungrounded("not found"),
  }));
  // THE PORTAL, THROUGH THE ONE DOOR (D1): every candidate — ours from the agency's page, part one's
  // cited, the portal step's — in that precedence, each judged by acceptPortalForPermit against the
  // jurisdiction that issues THIS permit; the first accepted wins, else the most informative refusal.
  const portalNotes: string[] = [];
  const decided = new Map<PermitProcessDiscipline, PortalDecision>();
  const finalCtx = (d: PermitProcessDiscipline) => doorContextFor(d, { seen: raw.portalUrls, platformPages: [...platformReads.values()].flatMap((pg) => [pg.url, pg.finalUrl]) });
  const finalCandidates = (p: PermitProcessPermitAnswer) => {
    const candidates = baseCandidates(p.discipline, p.portalUrl);
    const step = portalFor.get(p.discipline)?.portalUrl;
    if (step) candidates.push({ raw: { value: step.value ?? (step.claimed || null), sourceUrl: step.sourceUrl, quote: step.quote, notFound: step.notFound }, source: "portal step" });
    return candidates;
  };
  // A NAMED PORTAL THAT REDIRECTS TO ITS OFFICIAL HOST (portal-truth D3). Corvallis's own page said
  // "Apply online at www.corvallispermits.com"; that host lands on the city's own Accela tenant
  // (aca-prod.accela.com/CORVALLIS) and was never a search result, so the door dropped it as "never
  // returned by the search" — and staging fell to the statewide portal. Each candidate the door
  // refused for want of attestation alone is now READ ONCE, politely, through the page reader (its
  // one try, its per-host gap, its budget, never a login). When the read lands on ANOTHER host that
  // names this jurisdiction (its tenant, its official domain, or the landing page's own title /
  // opening words), the candidate is judged AS THE LANDING URL — which must pass the whole door on
  // its own (rule 5, the vendor's root, another module, the issuer's jurisdiction type) — and is
  // kept WITH that evidence: the URL the source named, the landing, and the hops (CitedFact.redirect).
  // A landing that names neither the AHJ nor its agency (another city's tenant, a vendor's site) is
  // not kept, and the reason is added to the refusal.
  const redirectFor = new Map<string, { finalUrl: string; chain: string[]; status: number }>();
  const redirectRefusal = new Map<string, string>();
  if (reader) {
    for (const p of basePermits) {
      const d = p.discipline;
      const ctx = finalCtx(d);
      for (const c of finalCandidates(p)) {
        const claimed = str(c.raw?.value);
        if (!/^https?:\/\//i.test(claimed) || redirectFor.has(claimed) || redirectRefusal.has(claimed)) continue;
        if (acceptPortalForPermit(c.raw, c.source, ctx).code !== "unattested") continue;
        const pg = await reader.read(claimed);
        const landing = str(pg.finalUrl) || claimed;
        const hops = pg.redirects?.length ? pg.redirects : landing !== claimed ? [claimed, landing] : [claimed];
        if (portalHostOf(landing) === portalHostOf(claimed)) {
          // No redirect: a page WE opened attests its host only as a platform page (R3's door).
          if (pg.ok && detectPlatform(pg)) { ourSeen.push(pg.url, pg.finalUrl); platformReads.set(portalTenantKey(pg.finalUrl), pg); }
          else redirectRefusal.set(claimed, pg.ok ? `our one read of ${claimed} found no permit portal there` : `our one read of ${claimed} did not succeed (${str(pg.reason).slice(0, 100)})`);
          continue;
        }
        if (!pg.ok) {
          redirectRefusal.set(claimed, `${claimed} redirects to ${landing}, which our one read could not read (${str(pg.reason).slice(0, 100)})`);
          continue;
        }
        const names = issuer.namesFor(d);
        if (!landingNamesJurisdiction(landing, pg, names, input.state)) {
          redirectRefusal.set(claimed, `${claimed} redirects to ${landing}, which names neither ${names.join(" nor ")} (its tenant, domain or page) — not kept`);
          continue;
        }
        // The LANDING is what our read attests — never the named host itself (it only redirects).
        ourSeen.push(landing);
        if (detectPlatform(pg)) platformReads.set(portalTenantKey(landing), pg);
        redirectFor.set(claimed, { finalUrl: landing, chain: hops, status: pg.status });
      }
    }
  }
  const finalPortal = (p: PermitProcessPermitAnswer): CitedFact<string> => {
    const d = p.discipline;
    if (!decided.has(d)) {
      const ctx = finalCtx(d);
      // A redirected claim is judged as its landing URL (the citing page's words stay its quote).
      const candidates = finalCandidates(p).map((c) => {
        const r = redirectFor.get(str(c.raw?.value));
        return r ? { ...c, raw: { ...(c.raw as Record<string, unknown>), value: r.finalUrl } } : c;
      });
      const { decisions, accepted, chosen } = judgePortal(candidates, ctx);
      const redirectedFrom = (x: { claimed: string }) => [...redirectFor.entries()].find(([, r]) => r.finalUrl === x.claimed)?.[0] ?? "";
      let final: PortalDecision = chosen;
      if (accepted && redirectedFrom(accepted)) {
        const from = redirectedFrom(accepted);
        const r = redirectFor.get(from)!;
        final = { ...accepted, fact: { ...accepted.fact, redirect: { from, finalUrl: r.finalUrl, chain: r.chain, status: r.status } } };
      } else if (!final.fact.value) {
        const claim = str(final.fact.claimed) || str((final as { claimed?: string }).claimed);
        const why = redirectRefusal.get(claim);
        if (why) final = { ...final, fact: { ...final.fact, notFound: `${str(final.fact.notFound)}; ${why}`.replace(/^; /, "") } };
      }
      decided.set(d, final);
      for (const x of decisions) {
        const from = redirectedFrom(x);
        if (x === accepted) portalNotes.push(`Portal (${d}): ${x.fact.value} — from the ${x.source}${from ? `, named as ${from}, which redirects there (${(redirectFor.get(from)?.chain ?? []).join(" → ")})` : ""}; attested by ${x.attestedBy}; jurisdiction type judged against ${(ctx.typeNames ?? []).join(" / ") || "(none)"}`);
        else if (x.claimed && !x.fact.value) portalNotes.push(`Portal refused (${d}): ${from ? `${from} → ${x.claimed}` : x.claimed} — from the ${x.source}: ${x.fact.notFound}${redirectRefusal.has(x.claimed) ? `; ${redirectRefusal.get(x.claimed)}` : ""}`);
      }
    }
    return decided.get(d)!.fact;
  };
  // A portal that came from the model: its catalog too (when its platform is readable).
  const finalPortalOf = (d: PermitProcessDiscipline) => finalPortal(basePermits.find((x) => x.discipline === d)!).value ?? null;
  await fillRecordTypes(basePermits.map((p) => p.discipline), finalPortalOf, (d) => citedRt(d, finalPortalOf(d), byDiscipline.get(d)?.recordType, portalFor.get(d)?.recordType));
  const questions: string[] = [];
  const permits: PermitProcessPermitAnswer[] = basePermits.map((p) => {
    const pf = portalFor.get(p.discipline);
    const df = docsFor.get(p.discipline);
    const portalUrl = finalPortal(p);
    const rc = recordFor.get(p.discipline);
    // EVERY RECORD-TYPE SOURCE THROUGH THE ONE PREDICATE (close-6 MF1): the model's cited type (part
    // one's, else the step's) and the catalog's answer are each kept only beside the portal they
    // belong to — with no portal saved there is no record type; a county tenant's type beside the
    // city's portal (or beside a refused county portal) is not the city's.
    const belongs = (rt: CitedFact<string> | null) => recordTypeForPortal(rt, portalUrl.value, rtCtx(p.discipline));
    const modelRecordType = belongs(p.recordType.value || !pf ? p.recordType : pf.recordType) as CitedFact<string>;
    // THE ?? FALLTHROUGH (close F5): the catalog's answer is an object even when it chose nothing, so
    // a CITED record type (from whichever step) that names one candidate decides it here too.
    const namedByModel = rc && !rc.recordType?.value ? candidateNamedBy(rc.candidates, modelRecordType.value) : null;
    const catalogRecordType: CitedFact<string> | null = belongs(namedByModel ? { value: namedByModel.label, sourceUrl: namedByModel.sourceUrl, quote: namedByModel.quote, origin: "lookup" } : rc?.recordType ?? null);
    if (rc?.question && !namedByModel && !catalogRecordType?.value && !questions.includes(rc.question)) questions.push(rc.question);
    return {
      ...p,
      portalUrl,
      // The PORTAL'S OWN label (its public catalog) outranks the agency page's words; with several
      // solar types and no deciding plan path or cited type, recordType is null and the candidates
      // carry the choice.
      recordType: catalogRecordType ?? modelRecordType,
      ...(rc?.candidates.length ? { recordTypeCandidates: rc.candidates.map((c) => ({ label: c.label, condition: c.condition, sourceUrl: c.sourceUrl, quote: c.quote })) } : {}),
      ...(portalUrl.value ? { portalPlatform: (ev?.portal && decided.get(p.discipline)?.source === "agency page (our read)" ? ev.portal.platform : platformOfUrl(portalUrl.value)) ?? undefined } : {}),
      documents: df?.documents ?? ungrounded("not found"),
      fee: df?.fee ?? ungrounded("not found"),
      ...channelOf(p.discipline),
      // #28: the portal step's cited second stage (a description for a person to confirm).
      ...(portalFor.get(p.discipline)?.secondStage ? { secondStage: portalFor.get(p.discipline)!.secondStage } : {}),
    };
  });
  prerequisites.push(...(ev?.prerequisites ?? []));
  // Only real before-filing steps of THIS permit, near-duplicates from several pages collapsed into
  // one that keeps every source (#204) — the model's and our own page read alike.
  const uniquePrereqs = classifyPrerequisites(prerequisites);
  const notes = [
    ...problems.filter(Boolean),
    ...(issuingAgency !== part1.issuingAgency ? [`Issuing agency lifted from the permits' agreeing cited agencies (${issuingAgency.value}).`] : []),
    ...(ev?.portal ? [`Portal resolved from the agency's own page (${ev.portal.via}): ${ev.portal.quote} — ${ev.portal.sourceUrl}`] : []),
    ...portalNotes,
    ...[...resolverWithheld.entries()].map(([d, c]) => `Portal (${d}): the agency page's vendor link was not taken — the cited page says this permit is filed ${channelPhrase(c)}.`),
    ...questions.map((q) => `Operator question: ${q}`),
    ...uniquePrereqs.map((x) => `Prerequisite: ${x.value} — ${x.sourceUrl}`),
  ];
  // A LOOKUP THAT NEVER RAN IS NOT A RESULT (close-2 item 6): when EVERY call errored (an abort, a
  // timeout, a credit/billing refusal, a 5xx), nothing is written — an all-not-found row would read
  // as "looked up, nothing found" and block the re-queue for 24 h — and the job fails with the named
  // error, so the queue retries it and ensurePermitProcessLookedUp re-queues on the next trigger. A
  // lookup that RAN and found nothing (calls that returned, however empty) is still saved.
  if (calls.length && calls.every((c) => c.error)) {
    throw new Error(`permit-process lookup for ${input.ahj} (${input.state}) did not run: every call errored — ${str(calls[0].error).slice(0, 200)}`);
  }
  // NOT SAVED WITHOUT A GROUNDED PART (close-3 F1). Part one decides which agency the later parts
  // ask about; when it errored (twice, on an abort — or once, on a refusal) the other parts were
  // asked blind, of the AHJ, with no page read, and their "{}" is not a lookup that ran: an errored
  // run, thrown and re-queued, never an all-not-found row that would block the re-queue. Likewise a
  // run in which NO part was grounded (no web search returned results and no page we read backed
  // an answer) never ran in any sense that could be saved. A run that RAN and found nothing (a
  // grounded part, however empty its answer) is still saved.
  if (p1.error) {
    throw new Error(`permit-process lookup for ${input.ahj} (${input.state}) did not run: the process part errored — ${str(p1.error).slice(0, 200)}`);
  }
  if (groundedParts === 0) {
    throw new Error(`permit-process lookup for ${input.ahj} (${input.state}) did not run: no part was grounded (no web search returned results, no page was read) — nothing kept from memory`);
  }
  // THE EARLIER ROW'S CITATIONS, CHECKED (#560). "Never forgets" carried Saratoga Springs' list cited
  // to a retired PDF through every re-run that found nothing better. Before a re-run carries an
  // earlier documents list or fee, the page it was cited to gets the same one polite read (≤ 3, not a
  // permit platform's page — the portal door judges portals): one that is gone now is not carried.
  if (reader && existing) {
    const earlierUrls = [...new Set(existing.permits.flatMap((p) => [p.documents, p.fee])
      .filter((f) => f && f.value != null).map((f) => str(f.sourceUrl)).filter((u) => /^https?:\/\//i.test(u)))]
      .filter((u) => !pageTexts.has(pageKey(u)) && !gone.includes(pageKey(u)) && !isPermitPlatformUrl(u)).slice(0, 3);
    for (const u of earlierUrls) {
      const pg = await reader.read(u);
      if (!pg.ok && (pg.status === 404 || pg.status === 410)) gone.push(pageKey(u));
    }
  }
  // A RE-RUN NEVER FORGETS A CITED ANSWER. Over an existing seeded row, a value this run could not
  // establish (an aborted part, a search that came up empty) keeps the earlier cited answer — unless
  // its cited page is gone now (withoutGoneCitations, the last door before the write).
  // The earlier row's portal goes through the ONE door with THIS run's issuer (mergeWithEarlier).
  // A REFUSED READ IS NOT SILENT (lookup-door-fixes): every page the reader was refused is listed for
  // a person to read, on the row and in its notes. The reader's one try and host back-off are unchanged.
  const needsPersonRead = reader ? readsNeedingAPerson(reader.log) : [];
  for (const r of needsPersonRead) notes.push(`Needs a person to read: ${r.url} (${r.reason})`);
  if (ev?.submission?.kind) notes.push(`Submission steps read from the authority's own pages (not confirmed by a person): ${submissionSummary(ev.submission)}`.slice(0, 600));
  const merged = withoutGoneCitations(mergeWithEarlier(existing, { issuingAgency, permitStructure: part1.permitStructure, permits },
    (d, earlierPortal) => acceptPortalForPermit({ value: earlierPortal.value, sourceUrl: earlierPortal.sourceUrl, quote: earlierPortal.quote }, "process part", doorContextFor(d, { seen: [], platformPages: [] })),
    (d, earlierRecordType, portalUrl) => recordTypeBelongsToPortal(earlierRecordType, portalUrl, rtCtx(d))), gone);
  const feeReadsForPerson = feeReadsForAPerson(merged.permits, ev?.feeLeads ?? []);
  for (const r of feeReadsForPerson) notes.push(`Fee needs a person to read: ${r.url} (${r.reason})`);
  // OFFICIAL FACTS (lookupFactTiers.ts): a non-door fact whose quote, naming its value, is in the bytes
  // this run retrieved from the authority's own official page lands tier "official"; every other fact,
  // and every door, fee and category, lands without a tier (seeded).
  // The authority's recorded hosts (a person's, or a government page's vouch, this run's included).
  const factHosts = [...new Set([...(() => { try { return officialAuthorityHosts(db, input.state, input.ahj); } catch { return []; } })(), ...siteVouchRun.vouches.map((v) => v.host)])];
  const stampCtx = { pageText: (u: string) => pageTexts.get(pageKey(u)), hosts: factHosts, now: new Date().toISOString(), earlier: existing };
  const res = savePermitProcessLookup(db, stampOfficialLookupFacts({
    state: input.state, ahj: input.ahj, lookedUpAt: new Date().toISOString(),
    issuingAgency: merged.issuingAgency, permitStructure: merged.permitStructure, permits: merged.permits, notes,
    prerequisites: uniquePrereqs.length ? uniquePrereqs : existing?.prerequisites,
    // A re-run that could not establish an answer keeps the earlier cited one (as mergeWithEarlier does).
    ...(stateRulesFor(input.state).stateTradeIssuer ? {
      buildingProgram: part1.buildingProgram?.value ? part1.buildingProgram : existing?.buildingProgram ?? part1.buildingProgram,
      unincorporatedZoning: part1.unincorporatedZoning?.value ? part1.unincorporatedZoning : existing?.unincorporatedZoning ?? part1.unincorporatedZoning,
    } : stateRulesFor(input.state).defaultIssuer ? {
      // Oregon (#171): only the buildingProgram question is asked there.
      buildingProgram: part1.buildingProgram?.value ? part1.buildingProgram : existing?.buildingProgram ?? part1.buildingProgram,
    } : {}),
    // Asked everywhere (#247), kept the same way: a re-run that could not establish it keeps the earlier answer.
    groundMountZoning: part1.groundMountZoning?.value ? part1.groundMountZoning : existing?.groundMountZoning?.value ? existing.groundMountZoning : part1.groundMountZoning,
    ...(ev?.codes ? { codes: ev.codes } : existing?.codes ? { codes: existing.codes } : {}),
    // How the agency wants the files (city how-to pages): this run's rules, else the earlier row's.
    ...(ev?.filingRules?.length ? { filingRules: ev.filingRules } : existing?.filingRules?.length ? { filingRules: existing.filingRules } : {}),
    // Battery permitting and review time (lookup-battery-and-fees): this run's cited answers, else the
    // earlier row's (a re-run that found none forgets nothing).
    ...(part1.batteryPermitting?.length ? { batteryPermitting: part1.batteryPermitting } : existing?.batteryPermitting?.length ? { batteryPermitting: existing.batteryPermitting } : {}),
    ...(part1.reviewTime?.value ? { reviewTime: part1.reviewTime } : existing?.reviewTime?.value ? { reviewTime: existing.reviewTime } : {}),
    ...(reader ? { pagesRead: reader.log.map((l) => ({ url: l.url, ok: l.ok, reason: l.reason.slice(0, 160), ...(l.browserMode ? { browserMode: l.browserMode } : {}) })) } : {}),
    // HOW IT IS SUBMITTED, STEP BY STEP (submissionChannel.ts): this run's reading of the authority's
    // own pages, else the earlier row's (a re-run that read nothing forgets nothing). Never a door.
    ...(ev?.submission?.kind ? { submission: ev.submission } : existing?.submission?.kind ? { submission: existing.submission } : ev?.submission ? { submission: ev.submission } : {}),
    ...(needsPersonRead.length ? { needsPersonRead } : {}),
    ...(feeReadsForPerson.length ? { feeReadsForPerson } : {}),
    // This run's government vouches beside the earlier row's (an earlier one is dropped only when its
    // government page was read again and no longer links the site).
    ...(() => { const v = mergeVouches(existing?.siteVouches, siteVouchRun.vouches, siteVouchRun.read); return v.length ? { siteVouches: v } : {}; })(),
  }, stampCtx));
  if (res.saved && res.lookup) {
    // The pages this run read itself travel with the landing, so a landed fee's printed line is
    // checked against bytes Keelix retrieved (and can earn the official grade, feeOfficial).
    try { applyLookupFees(db, res.lookup, [...pageTexts].map(([url, text]) => ({ url, text }))); } catch (err) { logger.warn("permit-process", `fee landing failed: ${err instanceof Error ? err.message : String(err)}`); }
  }
  return { saved: res.saved, reason: res.reason, lookup: res.lookup, calls, raw, ...(reader ? { reads: [...reader.log] } : {}) };
}
const g0 = (groups: Array<{ agency: string }>) => groups[0]?.agency ?? "";

// ── NOT ASKED is not NOT FOUND (F-b) ───────────────────────────────────────────────────────
/** The fixed prefix a part that ABORTED leaves on every answer it never gave; a lookup row carrying
 *  one is re-asked (ensurePermitProcessLookedUp / runPermitProcessLookup over a seeded row). */
export const NOT_ASKED = "not asked";
const notAsked = (what: string, error: string): CitedFact<never> => ({ value: null, sourceUrl: "", quote: "", origin: "lookup", notFound: `${NOT_ASKED} — the ${what} lookup did not run (${str(error).slice(0, 120)})` });
export const isUnaskedFact = (f: Pick<CitedFact<unknown>, "value" | "notFound"> | null | undefined): boolean => Boolean(f && f.value == null && new RegExp(`^${NOT_ASKED}\\b`).test(str(f.notFound)));
export function lookupHasUnaskedPart(lookup: Pick<PermitProcessLookup, "permits"> | null | undefined): boolean {
  return Boolean(lookup?.permits.some((p) => isUnaskedFact(p.documents) || isUnaskedFact(p.fee) || isUnaskedFact(p.portalUrl)));
}

function keep<T>(now: CitedFact<T>, before: CitedFact<T> | undefined): CitedFact<T> {
  return now.value == null && before && before.value != null ? before : now;
}
/** What a re-run carries from the earlier row (lookup-close-5, the merge sibling of MF1). "Never
 *  forgets" means a value THIS run could not establish; it never means a value this run's door
 *  refuses, nor one another issuer's permit held:
 *   - ANOTHER ISSUER: this run names the permit's agency and the earlier row named a different one
 *     (sameAgencyName) — the earlier permit's portal, record type, documents and fee were that other
 *     agency's, so nothing of it is carried (a city portal never sits beside the county's name).
 *   - THE DOOR, ONCE MORE: the earlier portal is judged by acceptPortalForPermit with THIS run's
 *     issuer (`judgePortal`); an OUTRIGHT refusal (rule 5, another module, the issuer's jurisdiction
 *     type — a row an older door saved) is not carried and its reason is the saved notFound. Attestation
 *     is not re-asked (it was earned when the value was saved; this run's search may simply not
 *     return that host again).
 *   - A RECORD TYPE IS ITS PORTAL'S: the earlier record type is carried only when it belongs to the
 *     portal the merged row saves (`belongs`: the ONE record-type predicate, recordTypeBelongsToPortal
 *     — lookup-close-6 MF1: "or the earlier row had none" carried a type cited to another tenant's
 *     page beside this run's own portal) — never beside another portal, never with none. */
export function mergeWithEarlier(
  earlier: PermitProcessLookup | null,
  now: { issuingAgency: CitedFact<string>; permitStructure: CitedFact<"separate" | "combo">; permits: PermitProcessPermitAnswer[] },
  judgePortal: (d: PermitProcessDiscipline, earlierPortal: CitedFact<string>) => PortalDecision,
  belongs: (d: PermitProcessDiscipline, earlierRecordType: CitedFact<string>, portalUrl: string | null) => boolean,
): typeof now {
  if (!earlier) return now;
  const noType = (why: string): CitedFact<string> => ({ value: null, sourceUrl: "", quote: "", origin: "lookup", notFound: why });
  const permits = now.permits.map((p) => {
    const b = earlier.permits.find((e) => e.discipline === p.discipline);
    if (!b) return p;
    if (p.issuingAgency.value && b.issuingAgency.value && !sameAgencyName(p.issuingAgency.value, b.issuingAgency.value)) return p;
    // A permit THIS run reads as filed some other way (a cited non-portal channel) does not get the
    // earlier row's portal back (it was the resolver's vendor link, typically).
    const channelNow = p.channel?.value ? p : b.channel?.value ? b : p;
    let portalUrl = citedNonPortalChannel(p) ? p.portalUrl : keep(p.portalUrl, b.portalUrl);
    if (portalUrl === b.portalUrl && b.portalUrl.value) {
      const dec = judgePortal(p.discipline, b.portalUrl);
      if (OUTRIGHT_REFUSALS.has(dec.code)) portalUrl = { ...p.portalUrl, notFound: `the earlier row's ${dec.fact.notFound ?? "portal is refused"}` };
    }
    const carryType = !p.recordType.value && Boolean(b.recordType.value) && belongs(p.discipline, b.recordType, portalUrl.value);
    return {
      ...p, issuingAgency: keep(p.issuingAgency, b.issuingAgency), portalUrl,
      recordType: carryType ? b.recordType : p.recordType, documents: keep(p.documents, b.documents), fee: keep(p.fee, formulaFeeNotANumber(b.fee)),
      ...(channelNow.channel ? { channel: channelNow.channel } : {}),
      ...(channelNow.alternateChannels?.length ? { alternateChannels: channelNow.alternateChannels } : {}),
      // A second stage this run did not establish is kept from the earlier row (same issuer).
      ...((p.secondStage?.value ? p.secondStage : b.secondStage) ? { secondStage: p.secondStage?.value ? p.secondStage : b.secondStage } : {}),
    };
  });
  // A permit only the earlier row lists is carried too — through the same doors (its portal and the
  // record type in that portal's words are dropped on an outright refusal with this run's issuer; a
  // record type that does not belong to its portal is dropped alone).
  for (const b of earlier.permits) {
    if (permits.some((p) => p.discipline === b.discipline)) continue;
    const dec = b.portalUrl.value ? judgePortal(b.discipline, b.portalUrl) : null;
    if (dec && OUTRIGHT_REFUSALS.has(dec.code)) {
      const gone = noType(`the earlier row's ${dec.fact.notFound ?? "portal is refused"}`);
      const { recordTypeCandidates: _dropped, ...rest } = b;
      permits.push({ ...rest, portalUrl: gone, recordType: { ...gone, notFound: "the earlier row's record type was its refused portal's" } });
    } else if (b.recordType.value && !belongs(b.discipline, b.recordType, b.portalUrl.value ?? null)) {
      const { recordTypeCandidates: _dropped, ...rest } = b;
      permits.push({ ...rest, recordType: noType(b.portalUrl.value ? "the earlier row's record type is not its portal's tenant's — not carried" : "the earlier row's record type had no portal — not carried") });
    } else permits.push(b);
  }
  return { issuingAgency: keep(now.issuingAgency, earlier.issuingAgency), permitStructure: keep(now.permitStructure, earlier.permitStructure), permits };
}

/** The lower bound a printed tier label states ("5.01 to 15 kva" → 5.01), through the same bounds
 *  grammar the fee-table reader and the portal-label binder use (pdfTables.parseBracketRow). */
export function printedMinKva(label: string | undefined): number | null {
  const text = str(label);
  if (!text) return null;
  try {
    const parsed = parseBracketRow({ row: { page: 1, y: 0, cells: [text], xs: [0], height: 10 }, matched: [], label: text, money: [], continuations: [], section: "" } as never);
    return typeof parsed.minKw === "number" && Number.isFinite(parsed.minKw) ? parsed.minKw : null;
  } catch {
    return null;
  }
}

const SURCHARGE_WORDS = /\bsurcharge/i;
/**
 * A STATE SURCHARGE THE AGENCY'S OWN SOURCE STATES (close M3: Marion County's E-01 prints "State
 * surcharge (12% of permit fee)"; the answer held $94 + $11.28, the schedule dropped it, and the
 * cited state surcharge was read nowhere). Applied only when ALL hold:
 *   - the state has a cited surcharge rule (state_permit_rules "fee" family, stateFeeRules — #663),
 *     and the percentage is within its maximum;
 *   - the fee's QUOTE (the words that passed acceptCited) itself prints a state surcharge AND its
 *     percentage — the basis prose and the line labels alone never apply one;
 *   - a surcharge line the answer itemised, if any, is that percentage of the base (±$0.02).
 * Anything short of that is left to the quote's "state surcharge not included" note.
 */
export function citedStateSurcharge(db: AppDb, state: string, fee: CitedFact<PermitFeeAnswer>): { percent: number; quote: string; sourceUrl: string } | null {
  const rule = stateSurchargeRuleFor(db, state);
  const max = rule.status === "rule" ? rule.percent : null;
  if (max == null || !fee.value) return null;
  const quote = str(fee.quote);
  const m = /state\s+surcharge[^.;$]{0,40}?(\d+(?:\.\d+)?)\s*%|(\d+(?:\.\d+)?)\s*%[^.;$]{0,20}?state\s+surcharge/i.exec(quote);
  if (!m) return null;
  const percent = Number(m[1] ?? m[2]);
  if (!Number.isFinite(percent) || percent <= 0 || percent > max + 1e-9) return null;
  const lines = fee.value.lines ?? [];
  const sLine = lines.find((l) => SURCHARGE_WORDS.test(l.label ?? ""));
  if (sLine && typeof sLine.amountUsd === "number") {
    const base = lines.filter((l) => l !== sLine && !SURCHARGE_WORDS.test(l.label ?? "")).reduce((sum, l) => sum + (typeof l.amountUsd === "number" ? l.amountUsd : 0), 0);
    if (!(base > 0) || Math.abs(base * percent / 100 - sLine.amountUsd) > 0.02) return null;
  }
  return { percent, quote: m[0].trim(), sourceUrl: fee.sourceUrl };
}

/** WHO CHARGES THIS PERMIT'S FEE: the permit's cited agency, else the lookup's. When that is another
 *  authority than the AHJ, the AHJ's row for the discipline is written as a delegation to it (the
 *  fee is read from the issuer's own row). Called on landing (applyLookupFees) and, earlier, as soon
 *  as part one names the issuer (#206) — saving the same delegation twice changes nothing. */
export function saveLookupDelegation(
  db: AppDb,
  lookup: { state: string; ahj: string; issuingAgency: CitedFact<string> },
  permit: Pick<PermitProcessPermitAnswer, "discipline" | "issuingAgency">,
): { owner: string; saved: { saved: boolean; reason: string } | null } {
  if (permit.discipline === "other") return { owner: lookup.ahj, saved: null };
  const agency = permit.issuingAgency.value ? permit.issuingAgency : lookup.issuingAgency;
  const agencyName = str(agency.value);
  // THE AHJ ITSELF, under a department suffix or a stray "/" (close-5 MF4: "City of Charleston
  // Permit Center /"), is not another authority: no delegation row, its own fee.
  const delegates = Boolean(agencyName) && !sameAgencyName(agencyName, lookup.ahj);
  if (!delegates) return { owner: lookup.ahj, saved: null };
  const r = saveFeeSchedule(db, { state: lookup.state, ahj: lookup.ahj, track: "permit", discipline: permit.discipline }, {
    found: true, reason: "", basis: "other", brackets: [], sourceUrl: agency.sourceUrl, sourceQuote: agency.quote, sourceKind: "official",
    collectedByProfileKey: feeScheduleProfileKey({ state: lookup.state, ahj: agencyName }, "permit"),
    notes: `Per-job lookup: ${agencyName} issues ${lookup.ahj}'s ${permit.discipline} permits.`,
  });
  return { owner: agencyName, saved: { saved: r.saved, reason: r.reason ?? "" } };
}

/**
 * THE LOOKUP'S FEES LAND THROUGH THE FEE WRITE PATH. When a DIFFERENT agency issues the permits
 * (a county for a city), the AHJ's rows DELEGATE to that agency (collectedByProfileKey, sourced
 * by the agency answer's citation); the agency's per-discipline fees are saved under ITS key.
 * saveFeeSchedule keeps every refusal it owns (verified rows, open conflicts, unsourced fees).
 */
export function applyLookupFees(
  db: AppDb,
  lookup: PermitProcessLookup,
  /** The pages THIS RUN read itself (address and text). With them, each landed bracket is
   *  corroborated against those bytes exactly as a researched one is (feeLedgerFromPages); without
   *  them the fee lands as before, uncorroborated. Never a claim: saveFeeSchedule re-derives it. */
  pagesRead: ReadonlyArray<{ url: string; text: string }> = [],
): Array<{ discipline: string; saved: boolean; reason: string }> {
  const out: Array<{ discipline: string; saved: boolean; reason: string }> = [];
  const ledger = feeLedgerFromPages(pagesRead);
  for (const permit of lookup.permits) {
    if (permit.discipline === "other") continue;
    const delegation = saveLookupDelegation(db, lookup, permit);
    const owner = delegation.owner;
    if (delegation.saved) out.push({ discipline: `${permit.discipline} (delegation)`, saved: delegation.saved.saved, reason: delegation.saved.reason });
    const fee = permit.fee;
    if (!fee.value) continue;
    const tiers = (fee.value as PermitFeeAnswer & { tiers?: Array<{ maxKva: number; amountUsd: number; label: string }> }).tiers ?? [];
    // THE PRINTED LOWER BOUND, NOT THE PREVIOUS ROW'S UPPER ONE (close M1). "5.01 to 15 kva" is the
    // row the agency's fee table and its portal's quantity box both print; writing its lower bound
    // as 5 made this project's bracket keys (feeBracketQuantity:5-15) differ from the SAME row as a
    // recorded recipe names it (5.01-15), so a borrowed recipe's recorded quantity replayed
    // unbound. The previous row's upper bound is only the fallback for a label that prints none.
    const surcharge = citedStateSurcharge(db, lookup.state, fee);
    // With a surcharge applied by the evaluator, a flat fee's bracket is the BASE line (the
    // surcharge's own line and a total that already includes it would count it twice).
    const baseLines = fee.value.lines.filter((l) => !SURCHARGE_WORDS.test(l.label ?? "") && typeof l.amountUsd === "number");
    const baseLine = baseLines.length === 1 ? baseLines[0] : undefined;
    // A FLAT bracket needs a stated total (supportsAmount: printed, or the sum of printed lines) and a
    // fee that is not priced by valuation or a rate — never the first row of a table (close MF1).
    // With a cited surcharge the evaluator adds it, so the bracket is the ONE printed base line; a
    // total (which may already include the surcharge) would count it twice.
    const flatUsd = surcharge ? (baseLine?.amountUsd ?? null) : fee.value.amountUsd;
    if (!tiers.length && (flatUsd == null || RATED_FEE.test(`${fee.value.basis} ${fee.quote}`) || bracketDescribesPercentOfCost(`${fee.value.basis} ${fee.quote}`))) {
      out.push({ discipline: permit.discipline, saved: false, reason: flatUsd == null ? "no stated total for this permit — not landed as a flat fee" : "priced by valuation or a rate — not a flat fee" });
      continue;
    }
    const brackets = tiers.length
      ? tiers.map((t, i) => ({ minKw: printedMinKva(t.label) ?? (i === 0 ? 0 : tiers[i - 1].maxKva), maxKw: t.maxKva, feeUsd: t.amountUsd, label: t.label || `up to ${t.maxKva} kVA` }))
      : [{
        feeUsd: flatUsd as number,
        label: (surcharge && baseLine ? baseLine.label : "") || fee.value.lines.find((l) => l.amountUsd === flatUsd)?.label || fee.value.basis || `${permit.label} fee`,
      }];
    const r = saveFeeSchedule(db, { state: lookup.state, ahj: owner, track: "permit", discipline: permit.discipline }, {
      found: true, reason: "", basis: tiers.length ? "system_kw" : "flat", brackets, sourceUrl: fee.sourceUrl, sourceQuote: fee.quote, sourceKind: "official",
      // A kept fee whose schedule is dated to a prior year got here only as the newest schedule the
      // agency still links on an official host (currentFeeSource): the row says so in words.
      notes: `Per-job lookup (seeded): ${fee.value.basis}${priorYearOfFeeSource(fee.sourceUrl) ? `. Schedule dated ${priorYearOfFeeSource(fee.sourceUrl)}: the newest the agency's own page links, used as current` : ""}`.slice(0, 400),
      // The read date the fee quote shows beside the source: the lookup's own run time.
    }, { ...(surcharge ? { citedStateSurcharge: surcharge } : {}), fetchedAt: lookup.lookedUpAt, ...(ledger ? { corroborateAgainst: ledger } : {}) });
    out.push({ discipline: permit.discipline, saved: r.saved, reason: r.reason ?? "" });
  }
  return out;
}

/**
 * THE TRIGGER (project creation / first QC): enqueue the lookup for an AHJ that has no process of its
 * own — no lookup row, and no AUTHORITATIVE shipped profile (applicationDocs.shippedProfileIsAuthoritative:
 * a hand-written profile, or a seeded row whose words settle the structure) — when a model key and the
 * job worker are available. Returns true when a lookup was queued (the caller then leaves fee
 * research to the lookup job, which knows WHICH agency to research).
 *
 * AND FOR THE STATE ISSUER OF ITS PERMIT TRACKS (#59): where a cited state rule names the agency that
 * issues this AHJ's building / electrical permits (permitProcess.trackIssuer → source "state_rule":
 * New Mexico CID for Valencia County), the lookup keyed on the AHJ never asks how THAT agency takes
 * applications, and the track card — which reads the issuer's view (projectForTrack) — stayed
 * "Unknown". The issuer gets its own lookup, keyed on its own name, through the same gates (an
 * existing row, a person-verified row — rule 3 —, an authoritative shipped profile, the 24 h dedupe):
 * one lookup per issuer serves every project it issues for (shared knowledge, landing seeded).
 */
export async function ensurePermitProcessLookedUp(
  db: AppDb,
  project: { id: string; state: string; ahj: string; utility?: string; parserSnapshot?: Record<string, unknown>; trackIssuers?: Record<string, string> },
): Promise<boolean> {
  if (process.env.PERMIT_PROCESS_LOOKUP === "off" || !process.env.ANTHROPIC_API_KEY) return false;
  const ahj = str(project.ahj);
  if (!ahj || !str(project.state)) return false;
  // EVERY AGENCY'S GATES FIRST (all the awaits), THEN ONE SYNCHRONOUS ENQUEUE PASS: enqueueJob kicks
  // the drain on setTimeout(0), so an await after the first enqueue would let a job start before the
  // trigger returns (permitProcessLookupTrigger.test pins "retired before the kick").
  const plans: Array<LookupPlan | "pending" | null> = [await planProcessLookup(db, project, ahj)];
  for (const issuer of stateIssuersToLookUp(project)) plans.push(await planProcessLookup(db, { ...project, ahj: issuer }, issuer));
  const jobQueue = plans.some((p) => p && p !== "pending") ? await import("./jobQueue") : null;
  let queued = false;
  for (const plan of plans) {
    if (plan === "pending") queued = true;
    if (!plan || plan === "pending" || !jobQueue) continue;
    // TWO TRIGGERS THAT OVERLAP (#708): a Find pass and a Stage pass fire this without awaiting each
    // other, and both can pass the dedupe above before either enqueues (the gates await). Asked again
    // here, synchronously, with no await before enqueueJob, only the first of them queues.
    if (lookupRecentlyQueued(db, plan.payload.lookupKey)) { queued = true; continue; }
    try {
      jobQueue.enqueueJob(db, "permit_process_lookup", plan.payload, { priority: 3, maxRetries: 2, projectId: plan.projectId });
      logger.info("permit-process", `per-job permit-process lookup queued for ${plan.payload.ahj} (${plan.payload.state})`);
      queued = true;
    } catch { /* this agency's lookup is not queued; the others still are */ }
  }
  return queued;
}

/**
 * A PERSON'S REFRESH (#560). The trigger above never re-runs a complete seeded row, so a stale one
 * (Saratoga Springs, UT: a documents list cited to a retired PDF) had no way back. This queues the
 * same permit_process_lookup job with `force`, for the project's own AHJ, on a person's request:
 *   - a row a person VERIFIED is refused (rule 3: research never overwrites it — verify or replace
 *     it through the verify route instead);
 *   - no model key / lookups off is said, not queued (the job could only fail);
 *   - a refresh already pending or running for this AHJ is that one, not a second;
 *   - the 24 h dedupe does NOT apply: a person asked, and the job's own reads are bounded.
 * `status` is the HTTP status the route answers with.
 */
export async function queueProcessLookupRefresh(
  db: AppDb,
  project: { id: string; state: string; ahj: string; utility?: string; parserSnapshot?: Record<string, unknown> },
  requestedBy: string,
): Promise<{ queued: boolean; status: number; reason: string; jobId?: string; lookupKey: string }> {
  const ahj = str(project.ahj);
  const state = str(project.state);
  const lookupKey = `${state.toLowerCase()}|${normalizeAhjName(ahj)}`;
  if (!ahj || !state) return { queued: false, status: 409, reason: "this project names no AHJ and state to look up", lookupKey };
  const existing = getPermitProcessLookup(db, state, ahj);
  if (existing?.confidence === "verified") {
    return { queued: false, status: 409, reason: `a person verified ${ahj}'s permit process (${existing.verifiedBy || "named person"}, ${existing.verifiedAt || "date not recorded"}); research never overwrites it — verify or replace it instead`, lookupKey };
  }
  if (process.env.PERMIT_PROCESS_LOOKUP === "off" || !process.env.ANTHROPIC_API_KEY) {
    return { queued: false, status: 503, reason: "permit-process lookups are not available here (no model key, or PERMIT_PROCESS_LOOKUP=off)", lookupKey };
  }
  const running = db.get<{ id: string }>(
    "SELECT id FROM job_queue WHERE job_type = 'permit_process_lookup' AND payload LIKE ? AND status IN ('pending','running') LIMIT 1",
    [`%"lookupKey":${JSON.stringify(lookupKey)}%`],
  );
  if (running) return { queued: true, status: 202, reason: "a lookup for this AHJ is already pending or running", jobId: running.id, lookupKey };
  const snap = project.parserSnapshot ?? {};
  const jobQueue = await import("./jobQueue");
  const job = jobQueue.enqueueJob(db, "permit_process_lookup", {
    state, ahj, utility: str(project.utility), lookupKey,
    dcKw: str(snap.dcKw ?? snap.systemSizeDcKw), acKw: str(snap.acKw ?? snap.systemSizeAcKw), permitPath: str(snap.permitPath),
    force: "1", requestedBy: str(requestedBy).slice(0, 120),
  }, { priority: 2, maxRetries: 2, projectId: project.id });
  logger.info("permit-process", `permit-process lookup REFRESH queued for ${ahj} (${state}) by ${str(requestedBy) || "a person"}`);
  return { queued: true, status: 202, reason: existing ? "refresh queued: the seeded row is re-run" : "lookup queued", jobId: job.id, lookupKey };
}

/** A lookup the gates let through: the job payload, enqueued later in one synchronous pass. */
type LookupPlan = { projectId: string; payload: Record<string, string> };

/** The STATE agencies (a cited state rule's issuer — trackIssuer's "state_rule" layer) that issue
 *  this project's permit tracks, other than the AHJ itself. An operator's or a lookup's issuer is
 *  not one: those are answered by the project's own lookup (permitAnswerForTrack). */
function stateIssuersToLookUp(project: { state: string; ahj: string; parserSnapshot?: Record<string, unknown>; trackIssuers?: Record<string, string> }): string[] {
  const out: string[] = [];
  try {
    for (const track of ["building", "electrical"]) {
      const issuer = trackIssuer(project as never, track);
      const name = str(issuer.name);
      if ((issuer.source !== "state_rule" && issuer.source !== "reference") || !name || sameAgencyName(name, project.ahj)) continue;
      // A placeholder for a state authority not on file is not an agency to research.
      if (name === unknownStateAuthorityName(project.state)) continue;
      if (!out.some((n) => normalizeAhjName(n) === normalizeAhjName(name))) out.push(name);
    }
  } catch { /* an unreadable issuer is simply not looked up */ }
  return out;
}

/** The trigger's 24 h dedupe: a lookup for this key is pending / running, or one RAN (done) in the
 *  last 24 h. A job that FAILED (every call errored — close-2 item 6) is re-queued on the next trigger.
 *  Synchronous on purpose: the enqueue pass re-asks it with no await in between (#708). */
function lookupRecentlyQueued(db: AppDb, key: string): boolean {
  return Boolean(db.get<{ id: string }>(
    "SELECT id FROM job_queue WHERE job_type = 'permit_process_lookup' AND payload LIKE ? AND (status IN ('pending','running') OR (status = 'done' AND created_at > ?)) LIMIT 1",
    [`%"lookupKey":${JSON.stringify(key)}%`, new Date(Date.now() - 24 * 3600 * 1000).toISOString()],
  ));
}

/** One agency's lookup through the trigger's gates — enqueues NOTHING: a plan to enqueue, "pending"
 *  when one is already pending / ran within 24 h, null when a gate refuses. */
async function planProcessLookup(
  db: AppDb,
  project: { id: string; state: string; ahj: string; utility?: string; parserSnapshot?: Record<string, unknown> },
  ahj: string,
): Promise<LookupPlan | "pending" | null> {
  // A row whose portal / documents-fees part was NEVER ASKED (an aborted call, F-b) is re-asked —
  // bounded by the 24 h dedupe below, which counts the run that wrote it.
  const existing = getPermitProcessLookup(db, project.state, ahj);
  if (existing && !(existing.confidence === "seeded" && lookupHasUnaskedPart(existing))) return null;
  try {
    // THE ONE PREDICATE (#70): skip only when a shipped profile ANSWERS the process — a hand-written
    // profile, or a seeded row whose words settle the structure. A seeded row that does not (a bare
    // row, a hedged note, a state issuer like New Mexico CID) is no reason to skip: the cited lookup
    // outranks it, and it lands seeded. Dynamic: applicationDocs sits in this module's import cycle.
    const { shippedProfileIsAuthoritative } = await import("./applicationDocs");
    if (shippedProfileIsAuthoritative({ ...project, ahj } as never)) return null;
    const jobQueue = await import("./jobQueue");
    if (!jobQueue.jobWorkerRunning()) return null;
    const key = `${str(project.state).toLowerCase()}|${normalizeAhjName(ahj)}`;
    // The 24 h dedupe applies to a lookup that is pending / running or one that RAN (done); a job
    // that FAILED (every call errored — close-2 item 6) is re-queued on the next trigger.
    if (lookupRecentlyQueued(db, key)) return "pending";
    const snap = project.parserSnapshot ?? {};
    return {
      projectId: project.id,
      payload: {
        state: str(project.state), ahj, utility: str(project.utility), lookupKey: key,
        dcKw: str(snap.dcKw ?? snap.systemSizeDcKw), acKw: str(snap.acKw ?? snap.systemSizeAcKw), permitPath: str(snap.permitPath),
      },
    };
  } catch {
    return null;
  }
}
