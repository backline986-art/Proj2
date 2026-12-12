// THE PORTAL FROM THE AGENCY'S OWN PAGE, AND THE RECORD TYPE FROM THE PORTAL'S OWN CATALOG
// (lookup-recall-2, 2026-09-26). Invariants for an UNKNOWN AHJ — no city is named in this file:
//
//   1. PORTAL RESOLVED FROM A PAGE WE READ. An agency page (official: isOfficialAgencyHost — .gov,
//      a <x>.<st>.us locality, or the agency's own domain) links an application portal. A link counts
//      when its target is on a permit-software VENDOR's host (accela.com, tylerhost.net, …), its words
//      or target path NAME an application portal (never a concern / 311 / parcel-viewer link, a
//      vendor's own site, SolarAPP+), AND its tenant is this agency's (named by the tenant, the only
//      one on the pages, or our read shows it) — or on the agency's OWN domain AND our read of that
//      target shows a permit platform (its markers, or a redirect onto a vendor
//      host). A same-domain page whose words name the portal ("Community Development Hub", "online
//      portal") is followed ONE hop. Every candidate passes rule 5 (hostFitsTrackAndEntity on the
//      permit track: never a utility / interconnection portal, never a help page or a document).
//   2. PLATFORM BY THE PAGE'S OWN MARKERS, not only its host: an Accela Citizen Access tenant on a
//      city's own domain is still ACA ("Accela Citizen Access", Cap/CapHome.aspx, agencyCode).
//   3. THE PORTAL'S OWN CATALOG, logged out, read-only: Tyler EnerGov CSS publishes every apply-able
//      type through its public tenant menu (api/Home/Menu, with the tenant headers its own page
//      sends); Accela ACA lists record types in its public search form (ddlGSPermitType). The solar
//      types are chosen by the PORTAL'S labels; several (SolarAPP+ vs standard, Prescriptive vs Non
//      Prescriptive) are all returned with the condition that selects each — the plan path decides,
//      and when it cannot, the operator is asked. Nothing is kept from a type the catalog did not list.
//   4. PREREQUISITES AND CODES FROM THE WORDS ON A PAGE WE READ — each a sentence quoted verbatim.
import type { PermitFilingRule, PermitFilingRuleKind, PermitProcessDiscipline } from "../../shared/src/types";
import type { PageLink, PageReader, ReadPage } from "./agencyPageReader";
import { pageIsOtherPermitType, prerequisiteRefusal } from "./permitProcessPrerequisites";
import { hostFitsTrackAndEntity, isPathTenantedHost, isPermitPlatformUrl, isUtilityPlatformUrl, isVendorRootOrMarketing, portalHostOf, portalTenantKey, portalTenantOf, registrableDomain } from "./portalChannel";
// registrableDomain and isVendorRootOrMarketing live in portalChannel (lookup-close-6 MF4: the
// lookup's portal door asks "is this the vendor's own site?" too, so the ONE predicate sits beside
// the host lists); re-exported here for the callers that import them from the catalog.
export { isVendorRootOrMarketing, registrableDomain };

export type PermitPlatform = "energov" | "accela" | "other";

const GENERIC_NAME_WORDS = new Set(["city", "county", "town", "village", "the", "of", "and", "department", "division", "building", "services", "community", "development", "public", "works", "inspection", "inspections", "permit", "permits", "office", "unincorporated", "township", "borough", "parish", "state", "government", "planning", "code", "codes", "enforcement", "regional", "agency"]);
/** The distinctive keys of an agency's / AHJ's names: each non-generic word (>= 3 letters) and the
 *  run-together name ("santafe", "northerncambria"). "Lee County" -> ["lee"]. */
export function nameKeys(names: string[]): string[] {
  const out = new Set<string>();
  for (const n of names) {
    const ws = String(n ?? "").toLowerCase().replace(/[^a-z\s-]+/g, " ").split(/[\s-]+/).filter((w) => w && !GENERIC_NAME_WORDS.has(w));
    for (const w of ws) if (w.length >= 3) out.add(w);
    if (ws.length > 1 && ws.join("").length >= 5) out.add(ws.join(""));
  }
  return [...out];
}
/** The initials of a name without its leading "City of" ("Iowa City" -> "ic"). */
function initialsOf(name: string): string {
  const ws = String(name ?? "").toLowerCase().replace(/^\s*(?:the\s+)?(?:city|town|county|village|borough|township)\s+of\s+/, "").split(/[^a-z]+/).filter((w) => w && !["of", "the", "and"].includes(w));
  return ws.length >= 2 ? ws.map((w) => w[0]).join("") : "";
}
const US_STATES = new Set("al ak az ar ca co ct de fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy dc".split(" "));
/**
 * An AGENCY'S OWN page (close F2 — no /city|county|gov/ substring or ^co shortcut: countyoffice.org,
 * codepublishing.com, citybizlist.com, cityfeet.com, govpilot.com and comcast.com all passed those):
 *   - a government TLD (.gov / .mil), or a US locality domain (<x>.<st>.us: city.waltham.ma.us,
 *     co.marion.or.us) — never a bare .us (mygov.us is a vendor);
 *   - or the AGENCY'S OWN DOMAIN: once its official affixes are removed (cityof / townof / countyof /
 *     city / county / town / twp / boro / gov / co / ci, and THIS job's state's two letters), the label
 *     is exactly one of the name's distinctive keys, or its initials after a "gov" / "cityof" affix:
 *     cityofevanston.org, clarkcountynv.gov, leegov.com (lee + gov), icgov.org (Iowa City's initials +
 *     gov), cityofgp.com, tigard-or.gov. A same-named place in another state (leecova.org for Lee
 *     County, FL) is not.
 * A vendor's host, a directory, a news or code-publishing site is not.
 */
export function isOfficialAgencyHost(host: string, names: string[], state?: string): boolean {
  const h = String(host ?? "").toLowerCase().replace(/^www\./, "");
  if (!h || isPermitPlatformUrl(`https://${h}/`)) return false;
  if (/\.(?:gov|mil)$/.test(h)) return true;
  const us = /\.([a-z]{2})\.us$/.exec(h);
  if (us && US_STATES.has(us[1])) return !state || us[1] === String(state).toLowerCase();
  return isAgencyOwnDomain(h, names, state);
}
export const STATE_NAMES: Record<string, string> = { al: "alabama", ak: "alaska", az: "arizona", ar: "arkansas", ca: "california", co: "colorado", ct: "connecticut", de: "delaware", fl: "florida", ga: "georgia", hi: "hawaii", id: "idaho", il: "illinois", in: "indiana", ia: "iowa", ks: "kansas", ky: "kentucky", la: "louisiana", me: "maine", md: "maryland", ma: "massachusetts", mi: "michigan", mn: "minnesota", ms: "mississippi", mo: "missouri", mt: "montana", ne: "nebraska", nv: "nevada", nh: "new hampshire", nj: "new jersey", nm: "new mexico", ny: "new york", nc: "north carolina", nd: "north dakota", oh: "ohio", ok: "oklahoma", or: "oregon", pa: "pennsylvania", ri: "rhode island", sc: "south carolina", sd: "south dakota", tn: "tennessee", tx: "texas", ut: "utah", vt: "vermont", va: "virginia", wa: "washington", wv: "west virginia", wi: "wisconsin", wy: "wyoming", dc: "district of columbia" };
/** A name that IS the state (its agency): "State of Minnesota", "Minnesota Department of Labor and
 *  Industry", "Oregon Building Codes Division" — never a place named after it ("Iowa City", "Kansas
 *  City", "Nevada County", "Washington Township": the state's name followed by a jurisdiction type). */
function namesTheState(names: string[], st2: string): boolean {
  const full = STATE_NAMES[st2];
  if (!full) return false;
  return names.some((n) => {
    const s = String(n ?? "").toLowerCase().replace(/[^a-z\s]+/g, " ").replace(/\s+/g, " ").trim().replace(/^(?:the )?(?:state|commonwealth) of /, "");
    if (s !== full && !s.startsWith(`${full} `)) return false;
    return !/^(?:city|county|town|township|twp|village|borough|boro|parish)\b/.test(s.slice(full.length).trim());
  });
}
/** A domain label that IS a state's own ("oregon", "wa", "newyork") — the state code, or "". */
export function stateCodeOfLabel(label: string): string {
  const l = String(label ?? "").toLowerCase().replace(/-/g, "");
  return Object.keys(STATE_NAMES).find((c) => l === c || l === STATE_NAMES[c].replace(/ /g, "")) ?? "";
}
/** A `.us` locality domain's labels before `.<st>.us` name the STATE itself (bcd.state.or.us). */
const isStateLocalityLabel = (label: string): boolean => label === "state" || label.endsWith("state");

// ── WHICH STATE A HOST / AN AGENCY NAMES (agency-contain C3) ──────────────────────────────────────
// Read ONLY to REMOVE an anchor site (applicationDocsAgency.agencyAnchorSites) — a name never creates one.
const STATE_NAMES_LONGEST_FIRST: Array<[string, string]> = Object.entries(STATE_NAMES)
  .map(([c, n]) => [c, n.replace(/ /g, "")] as [string, string]).sort((a, b) => b[1].length - a[1].length);
/** What may precede a state's name in a label that is a PLACE named for the state, not the state: the
 *  City of Washington (cityofwashington), Port Washington, Fort / Mount / Lake / New / North … */
const PLACE_PREFIX = /(?:of|port|fort|ft|mount|mt|lake|new|north|south|east|west)$/;
/**
 * WHICH STATE A HOST NAMES — read from the host's STRUCTURE, never from a guess about a place — and
 * whether it is that state's OWN site:
 *   - a US locality domain `<…>.<st>.us` (co.jefferson.or.us, douglas.co.us); the state's own site when
 *     the label before the state is "state" (bcd.state.or.us);
 *   - a .gov / .mil whose registrable label IS a state (oregon.gov; lni.wa.gov and dli.mn.gov by their
 *     registrable wa.gov / mn.gov): the state's own site;
 *   - a .gov label ending in a hyphenated state code (tigard-or, elbertcounty-co), a jurisdiction type +
 *     a state code (harriscountytx, washingtoncountyor), or a state's full name after a place name
 *     (bendoregon, polkcountyiowa) — never after "…of" or a place prefix (cityofwashington,
 *     portwashington: places named for a state).
 * null when the host names no state (bouldercounty.gov, pbcgov.org, houstontx.gov, deschutes.org,
 * jeffco.us) — the safe answer, since this only ever removes.
 */
export function hostStateOf(host: string): { state: string; stateSite: boolean } | null {
  const h = String(host ?? "").toLowerCase().replace(/^www\./, "");
  if (!h) return null;
  const us = /\.([a-z]{2})\.us$/.exec(h);
  if (us && US_STATES.has(us[1])) {
    return { state: us[1], stateSite: isStateLocalityLabel(h.slice(0, h.length - us[0].length).split(".").slice(-2).join("")) };
  }
  if (!/\.(?:gov|mil)$/.test(h)) return null;
  const raw = registrableDomain(h).split(".")[0];
  const label = raw.replace(/-/g, "");
  const own = stateCodeOfLabel(label);
  if (own) return { state: own, stateSite: true };
  const hyphen = /-([a-z]{2})$/.exec(raw);
  if (hyphen && US_STATES.has(hyphen[1])) return { state: hyphen[1], stateSite: false };
  const typed = /(?:county|city|parish|township|twp|town|borough|boro|village)([a-z]{2})$/.exec(label);
  if (typed && US_STATES.has(typed[1])) return { state: typed[1], stateSite: false };
  for (const [code, name] of STATE_NAMES_LONGEST_FIRST) {
    if (label.length > name.length && label.endsWith(name) && !PLACE_PREFIX.test(label.slice(0, label.length - name.length))) return { state: code, stateSite: false };
  }
  return null;
}
/** What follows a state's name when the name is a PLACE named for the state (Colorado Springs, Virginia
 *  Beach, Iowa Falls), not the state's agency. */
const PLACE_CONTINUATION = /^(?:springs?|beach|falls|heights|park|hills?|valley|lakes?|junction|center|centre|grove|harbou?r|point|rapids|creek|gap|bluffs?|mills?|landing|ridge|shores?)\b/;
/**
 * The state an agency's name IS — its own agency ("Oregon Building Codes Division", "Washington State
 * Department of Labor & Industries", "State of Minnesota") — as a state code, or "" (namesTheState over
 * every state). Never a jurisdiction (a type word anywhere: "Iowa City", "Nevada County") nor a place
 * named for the state ("Colorado Springs Development Services", "Virginia Beach Permits").
 */
export function stateAgencyOf(name: string): string {
  const n = String(name ?? "");
  if (!n.trim() || jurisdictionTypes([n]).size) return "";
  const s = n.toLowerCase().replace(/[^a-z\s]+/g, " ").replace(/\s+/g, " ").trim().replace(/^the /, "").replace(/^(?:state|commonwealth) of /, "");
  for (const code of Object.keys(STATE_NAMES)) {
    if (!namesTheState([s], code)) continue;
    if (PLACE_CONTINUATION.test(s.slice(STATE_NAMES[code].length).trim())) continue;
    return code;
  }
  return "";
}
/**
 * THE AGENCY'S OWN DOMAIN (lookup-close-7 R1) — whose page it is, never merely "a government page":
 * the organisation's domain label, once its official affixes are removed (cityof / townof / countyof /
 * city / county / town / twp / boro / gov / co / ci, and THIS job's state's two letters or full name),
 * is exactly one of the name's distinctive keys, or its initials after a "gov" / "cityof" affix — on
 * EVERY TLD (.gov too: cityofplainfield.gov is not the City of Denby's). On a .gov host initials of
 * three letters or more stand alone (nyc.gov). A US locality domain (ci.waltham.ma.us,
 * co.marion.or.us) is judged by its name label, in this job's state. A state's own label (in.gov,
 * mn.gov, oregon.gov, maine.gov) belongs only to a name that IS the state, and only on .gov / a
 * state.<st>.us host — never to a city named after it (iowa.gov is not Iowa City's).
 *   cityofevanston.org, clarkcountynv.gov, leegov.com (lee + gov), icgov.org, cityofgp.com,
 *   tigard-or.gov, camdenmaine.gov, austintexas.gov. A same-named place in another state
 *   (leecova.org for Lee County, FL) is not.
 * `keys` narrows the distinctive keys the label may equal (isAhjFormsSite: a place-prefixed name's
 * single words never stand alone); the initials test is unchanged.
 */
export function isAgencyOwnDomain(host: string, names: string[], state?: string, keys: string[] = nameKeys(names)): boolean {
  const h = String(host ?? "").toLowerCase().replace(/^www\./, "");
  if (!h || isPermitPlatformUrl(`https://${h}/`)) return false;
  const st2 = String(state ?? "").toLowerCase();
  const gov = /\.(?:gov|mil)$/.test(h);
  // A LOCALITY UNDER ITS STATE'S .gov (westjordan.utah.gov, permit.westjordan.utah.gov, sjc.utah.gov):
  // the label just before the state's is the locality's own, judged as <label>.gov — in this job's
  // state only. A state body's host (dopl.idaho.gov) still falls through to the state's own label below.
  if (gov) {
    const parts = h.split(".");
    const stateOfReg = parts.length >= 3 ? stateCodeOfLabel(registrableDomain(h).split(".")[0]) : "";
    const sub = parts[parts.length - 3];
    if (stateOfReg && (!st2 || st2 === stateOfReg) && sub && !stateCodeOfLabel(sub) && isAgencyOwnDomain(`${sub}.gov`, names, state, keys)) return true;
  }
  let label: string;
  const us = /\.([a-z]{2})\.us$/.exec(h);
  if (us && US_STATES.has(us[1])) {
    if (st2 && us[1] !== st2) return false;
    // <affix>.<name>.<st>.us: the labels before the state ("ci.waltham" -> "ciwaltham", "state").
    label = h.slice(0, h.length - us[0].length).split(".").slice(-2).join("");
    if (isStateLocalityLabel(label)) return namesTheState(names, us[1]);
  } else {
    label = registrableDomain(h).split(".")[0];
  }
  label = label.replace(/-/g, "");
  // A state's own label: only the state, only on a government host.
  const stateCode = stateCodeOfLabel(label);
  if (stateCode) return gov && (!st2 || st2 === stateCode) && namesTheState(names, stateCode);
  const initials = names.map(initialsOf).filter(Boolean);
  // A state's letters / name are stripped only when they are THIS job's state (leecova.org is Lee
  // County, Virginia — not Lee County, Florida); with no state known, any state's.
  const isStateSuffix = (s: string) => (st2 ? s === st2 : US_STATES.has(s));
  const stateNames = (st2 ? [STATE_NAMES[st2] ?? ""] : Object.values(STATE_NAMES)).filter(Boolean).map((s) => s.replace(/ /g, ""));
  // Strip affixes step by step; every intermediate form is a candidate for "the name itself".
  const forms = new Set<string>([label]);
  const official = new Set<string>(); // forms reached by removing an official affix (cityof / gov …)
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of [...forms]) {
      const next: Array<[string, boolean]> = [];
      const pre = /^(cityof|townof|countyof|villageof|boroughof|townshipof|city|county|town|gov|co|ci)(.+)$/.exec(f);
      if (pre) next.push([pre[2], /of$|gov/.test(pre[1])]);
      const suf = /^(.+?)(city|county|town|township|twp|borough|boro|village|gov|co)$/.exec(f);
      if (suf) next.push([suf[1], suf[2] === "gov"]);
      const st = /^(.+?)([a-z]{2})$/.exec(f);
      if (st && isStateSuffix(st[2]) && st[1].length >= 3) next.push([st[1], false]);
      for (const sn of stateNames) if (f.endsWith(sn) && f.length - sn.length >= 3) next.push([f.slice(0, f.length - sn.length), false]);
      for (const [n, off] of next) {
        if (off || official.has(f)) official.add(n);
        if (n.length >= 2 && !forms.has(n)) { forms.add(n); changed = true; }
      }
    }
  }
  if ([...forms].some((f) => keys.includes(f))) return true;
  // Initials only after an explicit "gov" / "cityof" affix (icgov.org, cityofgp.com) — two letters
  // alone name nobody; on a .gov host three or more stand alone (nyc.gov).
  if ([...official].some((f) => initials.includes(f))) return true;
  return gov && [...forms].some((f) => f.length >= 3 && initials.includes(f));
}

// ── Platform markers ──────────────────────────────────────────────────────────────────────
// Markers of the PAGE ITSELF — never of a page it links: an agency page linking an EnerGov tenant
// (".../energovweb.tylerhost.net/apps/SelfService") or an ACA record search is not that platform, so
// href values are removed before the markers are read, and ACA's own navigation counts only when it
// is on the page's own host.
const ACA_TITLE = /Accela Citizen Access/i;
const ACA_SOURCE = /\bagencyCode\s*[=:]|ACA_Config|\bAccelaCitizenAccess\b/i;
const ENERGOV_SOURCE = /SelfService Public Site|tyler-main-menu/i;
// Click2Gov is CentralSquare's UTILITY-BILLING / payments product (close-2 V5): a city's "Online
// Services" landing on Click2GovCX is where a water bill is paid, never where a permit is filed.
const OTHER_PLATFORM_MARKERS = /eTRAKiT|Citizenserve|ViewPoint Cloud|OpenGov|SmartGov|CityView Portal|MyGovernmentOnline|iWorQ|Cloudpermit|Clariti/i;
/** Which permit platform a page we READ is, by its own markers (never by what it links). */
export function detectPlatform(page: Pick<ReadPage, "ok" | "html" | "text" | "title" | "finalUrl" | "links">): PermitPlatform | null {
  if (!page.ok) return null;
  const source = String(page.html ?? "").replace(/\b(?:href|src|action)\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
  const host = portalHostOf(page.finalUrl);
  if (ACA_TITLE.test(page.title) || ACA_SOURCE.test(source)
    || page.links.some((l) => portalHostOf(l.href) === host && /\/Cap\/Cap(?:Home|ApplyDisclaimer)\.aspx\?(?:[^#]*&)?module=/i.test(l.href))) return "accela";
  if (ENERGOV_SOURCE.test(`${page.title}\n${source}`)) return "energov";
  if (OTHER_PLATFORM_MARKERS.test(page.title)) return "other";
  return null;
}
/** Platform from a vendor URL alone (no read): ACA and EnerGov have unmistakable URL shapes. */
export function platformOfUrl(url: string): PermitPlatform | null {
  const u = String(url ?? "");
  if (/accela\.com/i.test(portalHostOf(u))) return "accela";
  if (/\/selfservice\b/i.test(u) && /energov|tylerhost/i.test(u)) return "energov";
  return isPermitPlatformUrl(u) ? "other" : null;
}

// ── Link words ────────────────────────────────────────────────────────────────────────────
/** Words that NAME an application portal. */
export const PORTAL_LINK_WORDS = /apply online|apply for (?:a |your )?(?:building )?permits?|online (?:permit|portal|application|services|submittal)|customer self[- ]?service|citizen'?s? (?:access|portal|self[- ]?service)|self[- ]?service|permit(?:ting)? (?:portal|system)|e-?permit|e-?connect|development hub|online portal|\bportal\b|citizen ?access|accela|energov|etrakit|citizenserve/i;
/** Words that name something ELSE (a transparency / payment / GIS / records portal, a 311 / request /
 *  concern system, a property viewer, a video, a guide, the vendor's own credit line). */
const NOT_PORTAL_WORDS = /transparen|pay (?:a |your )?(?:bill|utility|invoice)|utility bill|job|employ|career|parks?\b|librar|\bgis\b|\bmaps?\b|open data|records request|public records|agenda|video|youtube|how[- ]to|tutorial|guide|faq|help|creating an account|translate|facebook|twitter|instagram|linkedin|nextdoor|newsletter|concern|complain|\b311\b|request|report (?:a|an)\b|code enforcement|property (?:viewer|search|information|lookup)|parcel|assessor|powered by|business licen|licen[cs]e renewal|dog licen|pet licen/i;
/** Words of a link that does something OTHER than take an application (lookup-permit-filing-channel,
 *  2026-11-10: a city's "Schedule an Inspection" link into its permit vendor's tenant was taken as the
 *  permit portal): scheduling, inspections, payment, status / tracking, contractor registration.
 *  "Permits & Inspections" still names permits, so an inspection word alone refuses only a link whose
 *  words say nothing of applying or permits. */
const NOT_APPLY_LINK_WORDS = /\bschedul\w*|\bpay(?:ments?|ing)?\b|\bstatus\b|\btrack(?:ing)?\b|\bregistration\b/i;
const INSPECTION_WORDS = /\binspections?\b/i;
/** The verb of filing ("Apply & Pay Online" is an application link; "Application status" is not). */
const APPLY_VERB = /\bapply\b|\bsubmit\w*/i;
const APPLY_OR_PERMIT_WORDS = /\bapply\b|\bapplications?\b|\bpermits?\b|\bsubmit\w*|\bsubmittals?\b/i;
/** The one test: these link words are about something other than filing an application. */
export function linkWordsAreNotApplying(text: string): boolean {
  const t = String(text ?? "");
  if (NOT_APPLY_LINK_WORDS.test(t) && !APPLY_VERB.test(t)) return true;
  return INSPECTION_WORDS.test(t) && !APPLY_OR_PERMIT_WORDS.test(t);
}
const PLATFORMISH_PATH = /selfservice|citizenaccess|citizen-access|energov|\/aca\b|etrakit|\/cap\/|permits?portal|epermit/i;
/** A link TARGET whose path (never its host: "<city>.portal.iworq.net/portalhome" is iWorQ's
 *  landing for a concern form) names an application portal. */
const PORTAL_TARGET_PATH = /selfservice|citizen-?access|\/energov|etrakit|\/cap\/|e-?permit|\/permits?(?:[/_.-]|$)|\/apply\b|\/applications?\b/i;
/** A DEEP LINK into another module of the agency's own platform tenant (close-2 V8: "Apply for a
 *  Business License Online" -> the city's ACA tenant, module=Licenses) is not the permit portal. */
const NOT_PORTAL_PATH = /[?&]module=(?:licens\w*|enforcement|complaints?|business\w*|fire\w*|utilit\w*|tax\w*|animal\w*|health\w*|events?)\b/i;
/** ONE predicate for "a deep link into another module of the agency's own tenant" — the resolver
 *  (a page's link, a landing) and the portal door (a model-cited URL) both ask it (lookup-close-4:
 *  a model citing the Licenses module was the door's sibling path without this guard). */
export function linksAnotherModule(href: string): boolean {
  return NOT_PORTAL_PATH.test(String(href ?? ""));
}
/** The path of a link target names an application portal (PORTAL_TARGET_PATH, or an ACA tenant
 *  on the shared host) and no other module. */
function targetPathNamesPortal(href: string): boolean {
  let path = "";
  try { path = new URL(href).pathname; } catch { return false; }
  if (linksAnotherModule(href)) return false;
  return PORTAL_TARGET_PATH.test(path) || (/(?:^|\.)accela\.com$/i.test(portalHostOf(href)) && Boolean(portalTenantOf(href)));
}
/** Hosts on the vendor list that are never an AHJ's APPLICATION portal as a page link: a 311 / CRM
 *  (GovOutreach), a parcel GIS viewer (PeopleGIS MapsOnline, unless the words name permits), and
 *  SolarAPP+ (where an approval is obtained; the permit is then filed in the city's own portal). */
const NEVER_PAGE_PORTAL_HOST = /(?:^|\.)(?:govoutreach\.com|gosolarapp\.org|solarapp\.nrel\.gov)$/i;
// Hosts where ONE instance serves many agencies (the tenant in the path or a query parameter):
// portalChannel.isPathTenantedHost — the ONE definition (lookup-close-5 MF2).
/** Subdomain labels that name the vendor's product, not the tenant. */
const GENERIC_TENANT_LABEL = /^(?:www|portal|portals|aca|aca-?prod|aca-?[a-z]+|energovweb|energov|css|selfservice|permits?|apps?|online|public|citizen|prod|web|secure)$/i;

/** The tenant a vendor URL names, as letters: the path tenant on a shared instance (LEECO), else the
 *  subdomain's own labels ("cityofscottsdaleaz-energovweb" -> "cityofscottsdaleaz"). */
export function vendorTenantToken(href: string): string {
  const host = portalHostOf(href);
  if (!host) return "";
  if (isPathTenantedHost(host)) return portalTenantOf(href).replace(/[^a-z]/g, "");
  const sub = host.slice(0, Math.max(0, host.length - registrableDomain(host).length - 1));
  return sub.split(/[.]/).flatMap((l) => l.split(/-(?=energov|css|portal|selfservice|web|prod)/i)).filter((l) => l && !GENERIC_TENANT_LABEL.test(l)).join("").replace(/[^a-z]/gi, "").toLowerCase();
}
/** The tenant NAMES this agency: it contains one of the name's distinctive keys (a key under 5
 *  letters must BE the tenant, give or take an official affix / a state's letters: "leeco",
 *  "cityoflee" — "san" never names "sandag"). */
export function tenantNamesAgency(href: string, names: string[], typeNames: string[] = names): boolean {
  const t = vendorTenantToken(href);
  if (!t || tenantContradictsAgency(href, names, typeNames)) return false;
  return nameKeys(names).some((k) => (k.length >= 5 ? t.includes(k) : new RegExp(`^(?:cityof|townof|countyof|villageof|co|ci)?${k}(?:co|county|city|town|twp|gov|[a-z]{2})?$`).test(t)));
}
// ── A SAME-NAMED OTHER JURISDICTION (close-2 MF2) ─────────────────────────────────────────
// A city and its county often share a name (City of Marion / Marion County), and a city page
// linking the county's portal "for unincorporated property" is common. The name alone cannot tell
// them apart; the JURISDICTION-TYPE word can: a type word in the link's words or the tenant token
// that contradicts every type the AHJ's own names carry is another jurisdiction. "co" is never read
// as a type (LEECO is Lee County's tenant and would be "City of Lee"'s too).
// WHOSE TYPES (close-3 MF2): `typeNames` is the AHJ's OWN name and the agency that issues ITS
// permits as a whole (the top-level / lifted agency) — never the cited agency of ONE permit. A city
// page saying "electrical permits are issued by Marion County" must not widen the City of Marion to
// {city, county} and admit MARIONCOUNTY as the city's own portal: the county's portal belongs to
// the county's permit alone (issuedByPublisher). `names` (every name, for the distinctive keys)
// and `typeNames` (for the types) are therefore separate inputs; a caller with one set passes it
// for both.
const TYPE_WORD = /\b(township|twp|county|city|town|borough|boro|village|parish)\b/gi;
const canonType = (w: string) => ({ twp: "township", boro: "borough" }[w.toLowerCase()] ?? w.toLowerCase());
/** The jurisdiction types the AHJ's (and its issuing agencies') names carry: {"city"} for
 *  "City of Marion" / "Iowa City", {"county"} for "Marion County" / "County of San Diego". */
export function jurisdictionTypes(names: string[]): Set<string> {
  const out = new Set<string>();
  for (const n of names) for (const m of String(n ?? "").matchAll(TYPE_WORD)) out.add(canonType(m[1]));
  return out;
}
const typesContradict = (found: Iterable<string>, own: Set<string>): boolean => {
  const f = new Set([...found].map(canonType));
  return f.size > 0 && own.size > 0 && ![...f].some((t) => own.has(t));
};
/** The vendor tenant token names another TYPE of jurisdiction than the AHJ ("marioncounty" for
 *  City of Marion, "cityofmarion" for Marion County). The AHJ's own distinctive keys are taken out
 *  of the run-together token first (close-3, the reviewer's E1): "georgetowntx" is Georgetown's
 *  tenant, not a town's; "middletown", "foxborough", "hillsborough" name no type. */
/** The name a portal URL carries: the vendor tenant on a vendor host; on any other host the
 *  organisation's own domain label with its subdomain labels ("elam.cityofmadison.com" ->
 *  "elamcityofmadison", "permits.marioncounty.gov" -> "permitsmarioncounty", "co.marion.or.us" ->
 *  "co") — so a same-named other jurisdiction's OWN domain reads like its vendor tenant
 *  (lookup-close-4 D1c). */
export function portalNameToken(href: string): string {
  const host = portalHostOf(href);
  if (!host) return "";
  if (isPermitPlatformUrl(href) || isPathTenantedHost(host)) return vendorTenantToken(href);
  const dom = registrableDomain(host);
  const sub = host.slice(0, Math.max(0, host.length - dom.length - 1)).split(".").filter((l) => l && !GENERIC_TENANT_LABEL.test(l));
  return [...sub, dom.split(".")[0]].join("").replace(/[^a-z]/gi, "").toLowerCase();
}
/**
 * THE AGENCY'S OWN PAGE OR DOCUMENT — whose URL it is, asked ONE way (agency-apps-close MF1): its
 * host is the agency's own domain by name (isAgencyOwnDomain — any .gov / .<st>.us is not enough)
 * AND its domain / tenant names no other TYPE of jurisdiction (tenantContradictsAgency:
 * cityofmarion.org carries Marion County's name key but is the City of Marion's). Read by the lookup's
 * record-type door (permitProcessLookup.recordTypeBelongsToPortal). NOT by the issuing agency's cited
 * application PDFs: a name cannot tell deschutes.org from pbcgov.org, so those are confirmed only on a
 * site where the lookup cited a page for the agency (applicationDocsAgency.agencyAnchorSites).
 */
export function isAgencyOwnUrl(url: string, names: string[], state?: string, typeNames: string[] = names): boolean {
  const host = portalHostOf(url);
  return Boolean(host) && isAgencyOwnDomain(host, names, state) && !tenantContradictsAgency(url, names, typeNames);
}
export function tenantContradictsAgency(href: string, names: string[], typeNames: string[] = names): boolean {
  let t = portalNameToken(href);
  if (!t) return false;
  for (const k of nameKeys(names).sort((a, b) => b.length - a.length)) t = t.split(k).join(" ");
  const found: string[] = [];
  for (const m of t.matchAll(/(township|twp|county|city|town|borough|boro|village|parish)/g)) found.push(m[1]);
  return typesContradict(found, jurisdictionTypes(typeNames));
}
/** The link's words name ANOTHER jurisdiction ("Other Township online permit portal", "City of
 *  Hampton permits" on a county page listing its cities' portals) — or the same name with another
 *  TYPE ("Marion County Online Permits" on the City of Marion's page). */
export function wordsNameAnotherJurisdiction(text: string, names: string[], typeNames: string[] = names): boolean {
  const own = new Set(names.flatMap((n) => String(n ?? "").toLowerCase().split(/[^a-z]+/)).filter(Boolean));
  const ownTypes = jurisdictionTypes(typeNames);
  const found: Array<{ name: string; type: string }> = [];
  // A NAMED jurisdiction is CAPITALISED, and so is its type when it follows the name (bot-vs-research
  // 2026-11-10: "…Apply Now The city regulates…" read case-insensitively was a place called "Now The
  // City", and the city's own portal was refused as another jurisdiction's). "City of X" may start a
  // sentence or not; lowercase "the city" never names one.
  for (const m of String(text ?? "").matchAll(/\b([Cc]ity|[Tt]own|[Tt]ownship|[Cc]ounty|[Bb]orough|[Vv]illage|[Pp]arish|CITY|TOWN|TOWNSHIP|COUNTY|BOROUGH|VILLAGE|PARISH) (?:of|OF) ((?:[A-Z][a-zA-Z'.-]+)(?: [A-Z][a-zA-Z'.-]+)?)/g)) found.push({ name: m[2], type: m[1].toLowerCase() });
  for (const m of String(text ?? "").matchAll(/\b((?:[A-Z][a-zA-Z'.-]+)(?: [A-Z][a-zA-Z'.-]+)?) (Township|County|City|Borough|Village|Parish|TOWNSHIP|COUNTY|CITY|BOROUGH|VILLAGE|PARISH)\b/g)) found.push({ name: m[1], type: m[2].toLowerCase() });
  const generic = /^(?:the|our|your|this|a|an|apply|online|permit|permits|portal|building|residential|commercial|unincorporated|inside|outside|citizen|public|new|search|for|in|of|with|to|at|and|or|now|here|click|visit|welcome|contact|about)$/i;
  return found.some((f) => {
    const ws = f.name.toLowerCase().split(/[^a-z]+/).filter((w) => w && !generic.test(w));
    if (!ws.length) return false;
    if (!ws.some((w) => own.has(w))) return true;
    return typesContradict([f.type], ownTypes);
  });
}

export interface PortalResolution {
  url: string;
  platform: PermitPlatform;
  /** The agency page that LINKS the portal (our read). */
  sourceUrl: string;
  /** "<the link's words>" -> <its target>, as that page prints it. */
  quote: string;
  via: "vendor link" | "vendor link (tenant read)" | "own-domain portal (markers read)" | "redirect onto a vendor host" | "one hop";
  /** The portal page itself, when we read it (platform markers). */
  portalPage?: ReadPage;
}
interface Candidate { link: PageLink; page: ReadPage; score: number; vendor: boolean }

/**
 * THE LINKS ON A PAGE WE READ THAT MAY BE ITS APPLICATION PORTAL (close MF1/MF2). A link to a
 * permit-software vendor's host is a candidate ONLY when
 *   - its words name an application portal (PORTAL_LINK_WORDS) or its target's PATH does (an EnerGov
 *     /selfservice, an ACA tenant, an iWorQ /permits page — never "portal" in a host name);
 *   - its words do not name something else (a concern / 311 / request form, a parcel viewer, a
 *     "Powered by" credit, GIS, transparency) nor another jurisdiction;
 *   - it is not the vendor's own site (www.accela.com, www.opengov.com, a tenant-less shared host) nor
 *     a host that is never an application portal (GovOutreach 311, SolarAPP+, a MapsOnline viewer).
 * Whether the TENANT is this agency's is decided in resolvePortalFromPages.
 */
function candidatesOn(page: ReadPage, names: string[], typeNames: string[] = names): Candidate[] {
  if (!page.ok || page.kind !== "html") return [];
  const pageDom = registrableDomain(portalHostOf(page.finalUrl));
  const out: Candidate[] = [];
  for (const link of page.links) {
    const host = portalHostOf(link.href);
    if (!host || NOT_PORTAL_WORDS.test(link.text)) continue;
    if (linkWordsAreNotApplying(link.text)) continue; // an inspection scheduler / payment / status / registration link
    if (!hostFitsTrackAndEntity("building", null, link.href, "research").fits) continue; // rule 5 + no help page / document
    const vendor = isPermitPlatformUrl(link.href);
    const ownDomain = !vendor && registrableDomain(host) === pageDom;
    const named = PORTAL_LINK_WORDS.test(link.text);
    if (vendor) {
      if (isVendorRootOrMarketing(link.href) || NEVER_PAGE_PORTAL_HOST.test(host)) continue;
      if (/(?:^|\.)mapsonline\.net$/i.test(host) && !/permit/i.test(`${link.text} ${link.href}`)) continue;
      const targetNamed = targetPathNamesPortal(link.href);
      if (!named && !targetNamed) continue;
      // A deep link into another module of the tenant (module=Licenses) is not the permit portal,
      // whatever its words say.
      if (linksAnotherModule(link.href)) continue;
      if (tenantContradictsAgency(link.href, names, typeNames)) continue;
      if (wordsNameAnotherJurisdiction(link.text, names, typeNames)) continue;
      out.push({ link, page, vendor: true, score: (named ? 2 : 0) + (targetNamed ? 1 : 0) + (/selfservice\/[^/#?]+|accela\.com\/[^/]+\//i.test(link.href) ? 1 : 0) });
    } else if (ownDomain && (named || (host !== portalHostOf(page.finalUrl) && PLATFORMISH_PATH.test(link.href)))) {
      if (wordsNameAnotherJurisdiction(link.text, names, typeNames)) continue;
      out.push({ link, page, vendor: false, score: (named ? 2 : 0) + (host !== portalHostOf(page.finalUrl) ? 1 : 0) + (PLATFORMISH_PATH.test(link.href) ? 1 : 0) });
    }
  }
  return out;
}
const quoteOf = (link: PageLink, landed?: string) => `"${link.text || "(link)"}" -> ${link.href}${landed && landed !== link.href ? ` (opens ${landed})` : ""}`.slice(0, 300);
/** A platform page we read that names this agency in its own title / words. */
function pageNamesAgency(page: ReadPage, names: string[]): boolean {
  const words = ` ${`${page.title} ${page.text}`.toLowerCase().replace(/[^a-z]+/g, " ")} `;
  const run = words.replace(/ /g, "");
  return nameKeys(names).some((k) => (k.length >= 5 ? run.includes(k) : words.includes(` ${k} `)));
}

/**
 * Resolve the application portal from the agency's own pages (already read). Reads (politely) the
 * own-domain candidates to confirm a platform, following one hop. Returns null when no page we
 * read links one — never a guess.
 *
 * A VENDOR-HOSTED TENANT IS THIS AGENCY'S only when (in this order):
 *   1. its tenant / subdomain names the agency (tenantNamesAgency: "cityofscottsdaleaz-energovweb",
 *      aca-prod.accela.com/LEECO for Lee County); or
 *   2. [after the own-domain candidates, whose read attests them] it is the ONLY tenant the pages we
 *      read link as a portal; or
 *   3. we read it and it shows the platform's markers AND this agency's name.
 * Otherwise it is not the portal (a county page listing its cities' tenants resolves nothing).
 * `names`: the AHJ's and the issuing agency's names ([] = only doors 2 and the own-domain read).
 * `typeNames`: the names whose jurisdiction TYPES a tenant / link must not contradict (close-3 MF2:
 * the AHJ and the agency issuing its permits as a whole — never one permit's cited agency); `names`
 * when omitted.
 */
export async function resolvePortalFromPages(reader: PageReader, pages: ReadPage[], opts: { maxVerify?: number; names?: string[]; typeNames?: string[] } = {}): Promise<PortalResolution | null> {
  let verifyLeft = opts.maxVerify ?? 4;
  const names = (opts.names ?? []).filter(Boolean);
  const typeNames = (opts.typeNames ?? names).filter(Boolean);
  const vendorHit = (c: Candidate, hop: boolean, via?: PortalResolution["via"], portalPage?: ReadPage): PortalResolution =>
    ({ url: c.link.href, platform: platformOfUrl(c.link.href) ?? (portalPage ? detectPlatform(portalPage) : null) ?? "other", sourceUrl: c.page.finalUrl, quote: quoteOf(c.link), via: via ?? (hop ? "one hop" : "vendor link"), ...(portalPage ? { portalPage } : {}) });
  const tryCandidates = async (cands: Candidate[], hop: boolean): Promise<PortalResolution | null> => {
    const byScore = (a: Candidate, b: Candidate) => b.score - a.score;
    const vendors = cands.filter((c) => c.vendor).sort(byScore);
    const named = vendors.find((c) => tenantNamesAgency(c.link.href, names, typeNames));
    if (named) return vendorHit(named, hop);
    const own = await tryOwnDomain(cands.filter((c) => !c.vendor).sort(byScore), hop);
    if (own) return own;
    const tenants = new Set(vendors.map((c) => portalTenantKey(c.link.href)));
    if (tenants.size === 1) return vendorHit(vendors[0], hop);
    // Several tenants, none named: read them (budget) — the platform's markers AND this agency's name.
    const tried = new Set<string>();
    for (const c of vendors) {
      const key = portalTenantKey(c.link.href);
      if (tried.has(key) || verifyLeft <= 0 || !names.length) continue;
      tried.add(key);
      verifyLeft--;
      const t = await reader.read(c.link.href);
      if (t.ok && detectPlatform(t) && pageNamesAgency(t, names) && hostFitsTrackAndEntity("building", null, t.finalUrl, "research").fits) return vendorHit(c, hop, "vendor link (tenant read)", t);
    }
    return null;
  };
  const tryOwnDomain = async (sorted: Candidate[], hop: boolean): Promise<PortalResolution | null> => {
    for (const c of sorted) {
      if (verifyLeft <= 0) break;
      verifyLeft--;
      const target = await reader.read(c.link.href);
      if (!target.ok) continue;
      // THE LANDING PAGE IS JUDGED, NOT THE LINK (close-2 item 5): an own-domain link that redirects
      // is judged by where it LANDS, under the same words / path / host rules as a direct vendor
      // link. The agency's own link landing on a vendor host attests that tenant — unless it landed
      // on the vendor's own site, a host that is never an application portal (a 311 CRM, SolarAPP+),
      // a parcel viewer, another module (module=Licenses), a same-named other jurisdiction's tenant,
      // or a landing whose path names no portal (<city>.portal.iworq.net/portalhome is iWorQ's
      // concern-form landing; a title that merely names the vendor is not a portal).
      const landedPlatform = detectPlatform(target);
      if (isPermitPlatformUrl(target.finalUrl)) {
        // A vendor-host landing has this ONE door: the vendor's own root or marketing site (its
        // title says "Accela Citizen Access" too) never falls through to the markers door below.
        const landedHost = portalHostOf(target.finalUrl);
        const landingOk = !isVendorRootOrMarketing(target.finalUrl) && !NEVER_PAGE_PORTAL_HOST.test(landedHost) && hostFitsTrackAndEntity("building", null, target.finalUrl, "research").fits
          && !linksAnotherModule(target.finalUrl)
          && !(/(?:^|\.)mapsonline\.net$/i.test(landedHost) && !/permit/i.test(`${c.link.text} ${target.finalUrl}`))
          && !tenantContradictsAgency(target.finalUrl, names, typeNames)
          && (targetPathNamesPortal(target.finalUrl) || landedPlatform === "accela" || landedPlatform === "energov");
        if (landingOk) return { url: target.finalUrl, platform: platformOfUrl(target.finalUrl) ?? landedPlatform ?? "other", sourceUrl: c.page.finalUrl, quote: quoteOf(c.link, target.finalUrl), via: "redirect onto a vendor host", portalPage: target };
        continue;
      }
      // Markers read on the landing page: ACA / EnerGov by their source; another platform by its
      // title only when the landing PATH names a portal too (a "Click2Gov" or "iWorQ" title on a
      // billing or concern page is that vendor's product, not the permit portal).
      const platform = landedPlatform && (landedPlatform !== "other" || targetPathNamesPortal(target.finalUrl) || PLATFORMISH_PATH.test(target.finalUrl)) ? landedPlatform : null;
      if (platform && !linksAnotherModule(target.finalUrl) && hostFitsTrackAndEntity("building", null, target.finalUrl, "research").fits) {
        return { url: target.finalUrl, platform, sourceUrl: c.page.finalUrl, quote: quoteOf(c.link, target.finalUrl), via: hop ? "one hop" : "own-domain portal (markers read)", portalPage: target };
      }
      // ONE HOP: an own-domain page the link's words name as the portal, which in turn links it.
      if (!hop && PORTAL_LINK_WORDS.test(c.link.text)) {
        const next = await tryCandidates(candidatesOn(target, names, typeNames).filter((n) => n.vendor || portalHostOf(n.link.href) !== portalHostOf(target.finalUrl)), true);
        if (next) return next;
      }
    }
    return null;
  };
  return tryCandidates(pages.flatMap((p) => candidatesOn(p, names, typeNames)), false);
}

// ── Catalogs ──────────────────────────────────────────────────────────────────────────────
export interface CatalogType {
  label: string;
  description: string;
  category: string;
  /** ACA's record-type path ("Permitting/Solar/NA/NA"); EnerGov's per-type wizard flags. */
  value?: string;
  flags?: Record<string, boolean>;
}
export interface PortalCatalog {
  platform: PermitPlatform;
  /** What we read (the public API / the public search page). */
  sourceUrl: string;
  types: CatalogType[];
  problem?: string;
}

/** The EnerGov CSS base (".../selfservice") and the tenant path segment after it, if any. */
export function energovBase(url: string): { base: string; tenantSeg: string } | null {
  const m = /^(https?:\/\/[^/#?]+\/(?:[^#?]*?\/)?selfservice)(?:\/([^/#?]+))?/i.exec(String(url ?? ""));
  return m ? { base: m[1], tenantSeg: m[2] ?? "" } : null;
}
/** EnerGov's public menu JSON -> its apply-able types (entries that open a permit/plan wizard). */
export function parseEnerGovMenu(json: unknown): CatalogType[] {
  const menus = (json as { Result?: { Menus?: unknown[] } } | null)?.Result?.Menus;
  if (!Array.isArray(menus)) return [];
  const out: CatalogType[] = [];
  const walk = (list: unknown[]) => {
    for (const m of list as Array<Record<string, unknown>>) {
      if (!m || typeof m !== "object") continue;
      const info = m.CaseTypeInfo as Record<string, unknown> | undefined;
      if ((info || m.PackageData) && typeof m.Label === "string" && !m.IsHidden) {
        const flags: Record<string, boolean> = {};
        for (const k of ["DescriptionRequired", "ValuationRequired", "SignatureRequired", "AllowOnlyOneLocation", "EReviewsEnabled", "SquareFootageRequired"]) if (typeof info?.[k] === "boolean") flags[k] = info[k] as boolean;
        out.push({ label: m.Label.trim(), description: String(m.Description ?? "").trim(), category: String(m.CategoryName ?? "").trim(), flags });
      }
      if (Array.isArray(m.SubMenus)) walk(m.SubMenus);
    }
  };
  walk(menus);
  return out;
}
export async function readEnerGovCatalog(reader: PageReader, portalUrl: string): Promise<PortalCatalog | null> {
  const b = energovBase(portalUrl);
  if (!b) return null;
  const tenantsUrl = `${b.base}/api/Home/GetTenants`;
  const t = await reader.read(tenantsUrl, { json: true });
  const tenants = ((t.json as { Result?: Array<Record<string, unknown>> } | undefined)?.Result ?? []).filter((x) => x && typeof x === "object");
  if (!t.ok || !tenants.length) return { platform: "energov", sourceUrl: tenantsUrl, types: [], problem: `the portal's public tenant list could not be read (${t.reason})` };
  const tenant = tenants.find((x) => String(x.TenantUrl ?? "").toLowerCase() === b.tenantSeg.toLowerCase()) ?? (tenants.length === 1 ? tenants[0] : tenants.find((x) => String(x.TenantUrl ?? "").toLowerCase() === "home") ?? tenants[0]);
  const menuUrl = `${b.base}/api/Home/Menu`;
  // The headers the portal's own page sends for its public menu (tenant id / name / url) — no
  // credential, no cookie.
  const m = await reader.read(menuUrl, { json: true, headers: { tenantId: String(tenant.TenantID ?? ""), tenantName: String(tenant.TenantName ?? ""), "Tyler-TenantUrl": String(tenant.TenantUrl ?? ""), "Tyler-Tenant-Culture": "en-US" } });
  const types = m.ok ? parseEnerGovMenu(m.json) : [];
  return { platform: "energov", sourceUrl: menuUrl, types, ...(types.length ? {} : { problem: `the portal's public menu listed no types (${m.reason})` }) };
}

/** ACA's public search form: the record-type dropdown's options (label = what the portal shows). */
export function parseAccelaRecordTypes(html: string): CatalogType[] {
  const out: CatalogType[] = [];
  const sel = /<select[^>]*(?:id|name)="[^"]*PermitType[^"]*"[^>]*>([\s\S]*?)<\/select>/i.exec(String(html ?? ""));
  if (!sel) return out;
  const opt = /<option[^>]*value="([^"]*)"[^>]*>([^<]*)<\/option>/gi;
  let m: RegExpExecArray | null;
  const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
  while ((m = opt.exec(sel[1]))) {
    const value = decode(m[1]);
    const label = decode(m[2]);
    if (!value || /^--\s*select/i.test(label)) continue;
    out.push({ label, description: "", category: value.split("/")[0] ?? "", value });
  }
  return out;
}
const ACA_MODULE_PRIORITY = /^(?:building|permitting|permits?|bld|buildingpermits?|construction)$/i;
export async function readAccelaCatalog(reader: PageReader, portalUrl: string, portalPage?: ReadPage): Promise<PortalCatalog | null> {
  const entry = portalPage?.ok ? portalPage : await reader.read(portalUrl);
  if (!entry.ok) return { platform: "accela", sourceUrl: portalUrl, types: [], problem: `the portal page could not be read (${entry.reason})` };
  const modules = new Map<string, string>();
  const addModule = (href: string) => {
    const mm = /\/Cap\/Cap(?:Home|ApplyDisclaimer)\.aspx\?(?:[^#'"]*&)?module=([^&#'"]+)/i.exec(href);
    if (mm && !modules.has(mm[1].toLowerCase())) modules.set(mm[1].toLowerCase(), href.replace(/CapApplyDisclaimer\.aspx/i, "CapHome.aspx"));
  };
  for (const l of entry.links) addModule(l.href);
  // ACA's tab bar is built by script from a data array (['URL','/<AGENCY>/Cap/CapHome.aspx?module=…']),
  // so the module links are in the page source, not in anchors.
  for (const m of String(entry.html ?? "").matchAll(/['"]((?:\/[^'"\s]*)?\/Cap\/Cap(?:Home|ApplyDisclaimer)\.aspx\?[^'"\s]*module=[^'"\s]+)['"]/gi)) {
    try { addModule(new URL(m[1].replace(/&amp;/g, "&"), entry.finalUrl).toString()); } catch { /* not a URL */ }
  }
  const ordered = [...modules.entries()].sort(([a], [b]) => Number(ACA_MODULE_PRIORITY.test(b)) - Number(ACA_MODULE_PRIORITY.test(a)) || Number(/build|permit/i.test(b)) - Number(/build|permit/i.test(a)));
  const picked = ordered.filter(([k]) => ACA_MODULE_PRIORITY.test(k) || /build|permit/i.test(k)).slice(0, 2);
  const types: CatalogType[] = [];
  let sourceUrl = portalUrl;
  let problem = picked.length ? "" : "the portal page names no Building / Permitting module";
  for (const [, href] of picked) {
    const p = await reader.read(href);
    const t = p.ok ? parseAccelaRecordTypes(p.html ?? "") : [];
    if (t.length && types.length === 0) sourceUrl = p.finalUrl;
    types.push(...t);
    if (!t.length) problem = `the public search page listed no record types (${p.reason})`;
  }
  return { platform: "accela", sourceUrl, types, ...(types.length ? {} : { problem }) };
}

export async function readPortalCatalog(reader: PageReader, portal: PortalResolution): Promise<PortalCatalog | null> {
  if (portal.platform === "energov") return readEnerGovCatalog(reader, portal.url);
  if (portal.platform === "accela") return readAccelaCatalog(reader, portal.url, portal.portalPage);
  return null;
}

// ── The solar record types, and which one this job files ─────────────────────────────────
const SOLAR_TYPE = /solar|photo-?voltaic|\bpv\b|renewable energy/i;
// Record-type LOOK-ALIKES (close F3): a solar water heater, a solar screen, taking an array off and
// putting it back, a wind turbine, a pool heater — each carries "solar" / "renewable energy" in its
// label and none is a PV installation. A catalog whose only solar types are these offers none.
const NOT_A_PV_APPLICATION = /pool|water heat|hot water|solar water|thermal|screen|shade|remov|re-?install|detach|re-?set\b|\br ?& ?r\b|wind|turbine|geothermal|revision|renewal|extension|re-?inspection|inspection trip|deferred|violation|complaint|enforcement|plan review only|decommission|lighting|\blights?\b|powered sign|\bsigns?\b|attic fan|solar[- ]ready|\bfarm\b|repair/i;
// THE DESCRIPTION'S SOLAR CLAUSE (close-2 MF3): a type whose LABEL names no solar work is a PV
// candidate on its description only when a clause of it names PV — photovoltaic / PV / solar
// panels, arrays, modules, electric — and that clause is not itself a look-alike ("Furnace, AC,
// heat pumps and solar water heating systems"; "If solar panels must be removed and reinstalled").
const PV_CLAUSE = /photo-?voltaic|\bpv\b|solar (?:panels?|arrays?|modules?|electric\w*|energy systems?|pv)\b|rooftop solar/i;
export function descriptionNamesPv(description: string): boolean {
  return String(description ?? "").split(/[,;.:()]|\s\/\s|\b(?:and|or|if|including|includes|with)\b/i)
    .some((clause) => PV_CLAUSE.test(clause) && !NOT_A_PV_APPLICATION.test(clause));
}
export interface RecordTypeCandidate {
  label: string;
  /** The condition that selects this type ("prescriptive path", "SolarAPP+ approval …"). */
  condition: string;
  path: "solarapp" | "prescriptive" | "engineered" | "standard";
  discipline: PermitProcessDiscipline | null;
  sourceUrl: string;
  quote: string;
}
export function solarRecordTypeCandidates(catalog: PortalCatalog): RecordTypeCandidate[] {
  // A RESIDENTIAL job never files a commercial / multi-family type: a catalog whose only solar type
  // is commercial offers none (the operator is told, never handed the wrong type).
  const hits = catalog.types.filter((t) => (SOLAR_TYPE.test(t.label) || (/residential/i.test(t.label) && descriptionNamesPv(t.description)))
    && !NOT_A_PV_APPLICATION.test(t.label) && !/commercial|multi-?family/i.test(t.label));
  const seen = new Set<string>();
  return hits.filter((t) => !seen.has(t.label.toLowerCase()) && seen.add(t.label.toLowerCase())).map((t) => {
    const path: RecordTypeCandidate["path"] = /solar ?app/i.test(t.label) ? "solarapp"
      : /non[- ]?prescriptive|engineered|non[- ]?standard/i.test(t.label) ? "engineered"
        : /prescriptive|standard plan|expedited/i.test(t.label) ? "prescriptive" : "standard";
    const condition = path === "solarapp" ? "SolarAPP+ path: an eligible system with a SolarAPP+ approval (obtained outside this portal)"
      : path === "engineered" ? "engineered (non-prescriptive) plan path"
        : path === "prescriptive" ? "prescriptive plan path (the structural criteria are met)"
          : "standard application";
    // A type whose label names the electrical trade serves the electrical permit; any other solar
    // type (one record carrying both scopes) serves every permit the job needs.
    const discipline: PermitProcessDiscipline | null = /electric/i.test(t.label) ? "electrical" : null;
    const quote = `${t.label}${t.description ? ` — ${t.description}` : ""}${t.value ? ` (${t.value})` : ""}`.replace(/\s+/g, " ").slice(0, 300);
    return { label: t.label, condition, path, discipline, sourceUrl: catalog.sourceUrl, quote };
  });
}
/** The ONE candidate a cited record type names (close F5): the label equals it, or one contains the
 *  other; the path it names ("SolarAPP+", "prescriptive") when exactly one candidate is on that path.
 *  None or several -> null. */
export function candidateNamedBy(cands: RecordTypeCandidate[], cited: string | null | undefined): RecordTypeCandidate | null {
  const v = String(cited ?? "").trim();
  if (!v || !cands.length) return null;
  const norm = (s: string) => s.toLowerCase().replace(/[–—]/g, "-").replace(/[^a-z0-9+]+/g, " ").trim();
  const m = norm(v);
  const byName = cands.filter((c) => { const l = norm(c.label); return l === m || (l.length >= 6 && m.includes(l)) || (m.length >= 6 && l.includes(m)); });
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) return null;
  const tag = /solar ?app/i.test(v) ? "solarapp" : /non[- ]?prescriptive|engineered/i.test(v) ? "engineered" : /prescriptive/i.test(v) ? "prescriptive" : "";
  const byPath = tag ? cands.filter((c) => c.path === tag) : [];
  return byPath.length === 1 ? byPath[0] : null;
}
/** Which candidate THIS job files: the only one; or the one the plan path selects. Several and the
 *  path cannot decide -> null (the operator is asked, with every candidate and its condition). */
export function chooseRecordType(cands: RecordTypeCandidate[], permitPath: string | undefined): { chosen: RecordTypeCandidate | null; question: string } {
  if (!cands.length) return { chosen: null, question: "" };
  if (cands.length === 1) return { chosen: cands[0], question: "" };
  const p = String(permitPath ?? "").toLowerCase();
  const byPath = /engineer|non[- ]?prescriptive/.test(p) ? cands.filter((c) => c.path === "engineered")
    : /prescriptive/.test(p) ? cands.filter((c) => c.path === "prescriptive") : [];
  if (byPath.length === 1) return { chosen: byPath[0], question: "" };
  return { chosen: null, question: `Which record type does this job file? The portal lists ${cands.map((c) => `"${c.label}" (${c.condition})`).join("; ")} — the plan path${p ? ` (${p})` : ""} does not decide it.` };
}

// ── Prerequisites and codes, from the words on a page we read ────────────────────────────
function sentences(text: string): string[] {
  return String(text ?? "").replace(/\s+/g, " ").split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/).map((s) => s.trim()).filter((s) => s.length >= 20 && s.length <= 400);
}
const PREREQ_KINDS: Array<{ kind: string; re: RegExp }> = [
  { kind: "Portal account approval", re: /\b(?:account|online access|log ?in|credentials)\b[^.]{0,120}\b(?:approv|verif|activat)|\b(?:approv|verif|activat)\w*[^.]{0,80}\b(?:account|online access|log ?in)\b/i },
  // A CONTRACTOR'S licence / registration the filing depends on (never a pet, a business or a
  // daycare licence): the sentence names a contractor / installer / electrician AND a licence or
  // registration, and (below) says it is required.
  { kind: "Contractor licence / registration", re: /\b(?:contractor|installer|electrician)s?\b[^.]{0,140}\b(?:licen[cs]\w*|regist\w*|certificate of competency)|\b(?:licen[cs]\w*|regist\w*)\b[^.]{0,100}\b(?:contractor|installer|electrician)s?\b/i },
  { kind: "Approval before the permit", re: /\b(?:plans? (?:approval|examination|review)|solar ?app\+?[^.]{0,40}approv|approval id)[^.]{0,160}\b(?:before|prior to|first|then|after)\b|\b(?:after|once)\b[^.]{0,80}\b(?:approv\w*|issued)\b[^.]{0,80}\b(?:apply|permit|pull)/i },
];
export interface CitedNote { kind: string; value: string; sourceUrl: string; quote: string }
export function extractPrerequisites(page: Pick<ReadPage, "ok" | "finalUrl" | "text">): CitedNote[] {
  if (!page.ok) return [];
  // A page about ANOTHER permit type (a city's "Obtaining a Basement Permit") states that permit's
  // steps, never this job's (#204).
  if (pageIsOtherPermitType(page.finalUrl, (page as Partial<ReadPage>).title)) return [];
  const out: CitedNote[] = [];
  for (const s of sentences(page.text)) {
    if (!/\b(?:must|required|requires|need|needs|will need|shall|only|before|prior|first|approv|takes)/i.test(s)) continue;
    const k = PREREQ_KINDS.find((x) => x.re.test(s));
    if (k?.kind === "Contractor licence / registration" && (!/\b(?:must|required|requires|shall|will need|only)\b/i.test(s) || !/\b(?:permits?|applications?|apply|portal|account|submit\w*)\b/i.test(s))) continue;
    if (k && out.filter((o) => o.kind === k.kind).length >= 2) continue;
    if (!k || out.some((o) => o.kind === k.kind && o.quote === s)) continue;
    // "After the permit is approved and issued we will provide…" is not a step before filing (#204).
    if (prerequisiteRefusal(s, page.finalUrl, { kind: k.kind })) continue;
    const lead = /\b\d+\s*(?:-|–|to)\s*\d+\s+business days|\b\d+\s+business days/i.exec(s)?.[0];
    out.push({ kind: k.kind, value: `${k.kind}${lead ? ` (${lead})` : ""}: ${s}`.slice(0, 300), sourceUrl: page.finalUrl, quote: s.slice(0, 300) });
  }
  return out.slice(0, 6);
}
const CODE_EDITION = /\b(20\d\d)\s+(?:edition of the\s+)?((?:International (?:Building|Residential|Fire|Energy Conservation|Mechanical|Plumbing|Existing Building|Fuel Gas) Code)|National Electrical Code|NEC|IRC|IBC|IFC|IECC|(?:[A-Z][a-z]+ )?(?:Residential|Structural|Electrical|Building|Fire|Energy) (?:Specialty )?Code)/g;
export function extractCodeEditions(page: Pick<ReadPage, "ok" | "finalUrl" | "text">): { editions: string[]; quote: string; sourceUrl: string } | null {
  if (!page.ok) return null;
  const editions: string[] = [];
  const quotes: string[] = [];
  for (const s of sentences(page.text).concat(String(page.text ?? "").split("\n").map((l) => l.trim()).filter((l) => l.length >= 12 && l.length <= 300))) {
    const found = [...s.matchAll(CODE_EDITION)].map((m) => `${m[1]} ${m[2]}`);
    if (!found.length || !/adopt|code|enforce|effective|current/i.test(s)) continue;
    for (const f of found) if (!editions.includes(f)) editions.push(f);
    if (!quotes.includes(s)) quotes.push(s);
  }
  if (!editions.length) return null;
  return { editions: editions.slice(0, 12), quote: quotes.join(" … ").slice(0, 300), sourceUrl: page.finalUrl };
}

// ── How the agency wants the files (city how-to pages, 2026-12-07) ─────────────────────────
// Most agencies publish a residential "how to apply" page and an electronic-submittal guide: name
// your files this way, upload an unlocked PDF with no digital signature, upload within 48 hours of
// the invite, review starts only once the fee is paid, sign an authorization form when the applicant
// is not the contractor. A filing that misses one comes back at intake. Each rule is the page's own
// sentence, cited; nothing here is a filing door, and no place is named — every rule is data.
const FILING_RULE_KINDS: Array<{ kind: PermitFilingRuleKind; re: RegExp; also?: RegExp; not?: RegExp }> = [
  // A revised / secondary upload's own naming or marking ("named the same as the original with -SEC-01").
  { kind: "resubmittal", re: /\b(?:revised|revisions?|resubmi\w*|re-submi\w*|secondary (?:uploads?|files?)|corrected (?:plans?|sheets?)|corrections)\b/i, also: /\b(?:file ?names?|named|naming|cloud\w*|delta|upload\w*|overwrite\w*|entire)\b/i },
  { kind: "file_naming", re: /\bfile ?names?\b|\bnaming (?:standards?|conventions?|guidelines?|requirements?)\b|\bnamed (?:the same|with|as|according)\b/i },
  // The files are uploaded within the window ("Upload the requested files within 48 hours"): the upload
  // and what is uploaded in the same sentence, never "upload nothing" (Helm, #678).
  { kind: "upload_deadline", re: /\bupload\w*\b[^.]{0,100}\bwithin\s+(?:\d+|one|two|three|five|seven|ten|fourteen|thirty)\s*(?:\(\d+\)\s*)?(?:hours?|business days?|calendar days?|days?|weeks?)\b|\bwithin\s+(?:\d+|one|two|three|five|seven|ten|fourteen|thirty)\s*(?:\(\d+\)\s*)?(?:hours?|business days?|calendar days?|days?)\b[^.]{0,80}\bupload/i, also: /\b(?:files?|plans?|drawings?|documents?|submittals?|plan sets?)\b/i, not: /\bupload\w*\s+nothing\b|\bno (?:need|uploads?)\b/i },
  { kind: "applicant_authorization", re: /\bauthori[sz]ation (?:form|letter)\b|\bletter of authori[sz]ation\b|\bagent authori[sz]ation\b|\bauthori[sz]ed (?:agent|representative)\b|\bapplicant\b[^.]{0,40}\bnot\b[^.]{0,30}\b(?:the )?(?:contractor|owner)\b/i, also: /\b(?:authori[sz]\w*|sign\w*|form|letter)\b/i },
  { kind: "fee_before_review", re: /\breview\w*\b[^.]{0,60}\b(?:not|until|only)\b[^.]{0,60}\bfees?\b[^.]{0,40}\bpaid\b|\bfees?\b[^.]{0,60}\bpaid\b[^.]{0,40}\b(?:before|prior to)\b[^.]{0,30}\breview/i },
  // The format of the FILES being filed: the format word and the files in one sentence; a PDF offered
  // for download or "PDF maps are available" is not a rule about what is filed (Helm, #678).
  { kind: "file_format", re: /\b(?:pdfs?|unlocked|secured|password[- ]protected|digital(?:ly)?[- ]sign\w*|digital signatures?|flatten\w*|bookmark\w*|searchable|rotated|upside down|sheet sizes?|vector|dpi|layers)\b/i, also: /\b(?:files?|plans?|drawings?|documents?|submittals?|uploads?|sheets?|pages?|plan sets?)\b/i, not: /\bdownload\w*\b|\bavailable\b|\bprint(?:ed|able)? (?:copy|copies|forms?)\b/i },
  // The PERMIT is what lapses ("the permit will expire", "permits expire 180 days after issuance"), never
  // another licence beside it (Helm, #678).
  { kind: "permit_expiry", re: /\bpermits?\b[^.;]{0,80}\b(?:expire[sd]?|lapse[sd]?|become[sd]? (?:null|void|invalid)|(?:is|are|will be) (?:void|null|invalid|cancell?ed))\b|\b(?:expiration|expiry) (?:of|date of) (?:the |your |a |this |an issued )?(?:building |electrical |solar |residential )?permits?\b/i, also: /\b\d+\s*(?:days?|months?)\b|\b(?:one|two|three|six|twelve) (?:days?|months?|years?)\b|\b\d+\s*years?\b/i },
];
/** Words that make a sentence a RULE, not a description ("Electronic review improves efficiency" is not one). */
const FILING_RULE_DIRECTIVE = /\b(?:must|should|shall|required?|requires|do not|don't|cannot|can ?not|will not|won't|not be|not accepted|only|limit|within|need|needs|have \d+|has \d+|expire\w*|lapse\w*|until)\b/i;
const MAX_FILING_RULES = 12;
const MAX_FILING_RULES_PER_KIND = 3;
export const FILING_RULE_FIRST = /\bdigital(?:ly)?[- ]sign|\bdigital signatures?|\bunlocked|\bsecured\b|\bpassword|\bcharacters\b|\baddress\b|\bwithin\s+\S+\s*(?:hours?|days?)/i;
/** The rules a page we READ states about filing the files, each its own sentence (or list line). */
export function extractFilingRules(page: Pick<ReadPage, "ok" | "finalUrl" | "text"> & { title?: string }): PermitFilingRule[] {
  if (!page.ok || !page.text) return [];
  if (pageIsOtherPermitType(page.finalUrl, page.title)) return [];
  const lines = String(page.text).split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter((l) => l.length >= 20 && l.length <= 300);
  const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const found: PermitFilingRule[] = [];
  for (const s of [...lines, ...sentences(page.text)]) {
    if (!FILING_RULE_DIRECTIVE.test(s)) continue;
    const k = FILING_RULE_KINDS.find((x) => x.re.test(s) && (!x.also || x.also.test(s)) && !(x.not && x.not.test(s)));
    if (!k) continue;
    const n = norm(s);
    // A sentence already taken as a list line (or the other way round) is one rule.
    if (found.some((o) => { const m = norm(o.quote); return m === n || m.includes(n) || n.includes(m); })) continue;
    const quote = s.slice(0, 300);
    found.push({ kind: k.kind, value: quote, sourceUrl: page.finalUrl, quote, origin: "lookup" });
  }
  // Within a kind, the rules that most often send a filing back first (a digitally signed or locked
  // PDF, a name too long or with special characters), then page order.
  const out: PermitFilingRule[] = [];
  for (const r of [...found].sort((a, b) => Number(FILING_RULE_FIRST.test(b.quote)) - Number(FILING_RULE_FIRST.test(a.quote)))) {
    if (out.length >= MAX_FILING_RULES || out.filter((o) => o.kind === r.kind).length >= MAX_FILING_RULES_PER_KIND) continue;
    out.push(r);
  }
  return found.filter((r) => out.includes(r));
}
/** THE RULES KEPT FOR THE ROW, ranked across every page read (Helm, #678): the rules that most often
 *  send a filing back first (FILING_RULE_FIRST), then by page — the pages are given most specific first
 *  (the submittal guide, then a checklist, then the agency's general pages) — then page order; only
 *  then capped (3 per kind, 12 in all). A general page's weaker lines never crowd out the guide's. */
export function selectFilingRules(byPage: PermitFilingRule[][]): PermitFilingRule[] {
  const all = byPage.flatMap((rules, page) => rules.map((r, i) => ({ r, page, i })));
  all.sort((a, b) => Number(FILING_RULE_FIRST.test(b.r.quote)) - Number(FILING_RULE_FIRST.test(a.r.quote)) || a.page - b.page || a.i - b.i);
  const out: PermitFilingRule[] = [];
  for (const { r } of all) {
    if (out.length >= MAX_FILING_RULES) break;
    if (out.filter((x) => x.kind === r.kind).length >= MAX_FILING_RULES_PER_KIND || out.some((x) => x.quote === r.quote)) continue;
    out.push(r);
  }
  return out;
}
/** The agency's ELECTRONIC SUBMITTAL / FILE-NAMING GUIDE linked from a page we read (on its own
 *  domain or an official host): where most filing rules live. Not a solar checklist, so the
 *  document reader above never picks it. */
const SUBMITTAL_GUIDE_LINK = /\bsubmittal (?:standards|guidelines?|requirements)\b|\b(?:electronic|digital|online) (?:plan )?(?:submittal|submission|plan review)\b|\bfile naming\b|\bnaming (?:standards|conventions|guidelines)\b|\buploading? (?:guide|instructions|requirements|standards)\b|\bplan submittal guide/i;
export function submittalGuideLinks(pages: ReadPage[], names: string[], state?: string): Array<{ href: string; text: string }> {
  const out: Array<{ href: string; text: string }> = [];
  for (const page of pages) {
    if (!page.ok || page.kind !== "html") continue;
    const dom = registrableDomain(portalHostOf(page.finalUrl));
    for (const l of page.links) {
      const host = portalHostOf(l.href);
      if (!host || (registrableDomain(host) !== dom && !isOfficialAgencyHost(host, names, state))) continue;
      if (/translate|facebook|twitter|mailto|[?&]splash=|isexternal/i.test(l.href)) continue;
      if (!SUBMITTAL_GUIDE_LINK.test(l.text) || FEE_LINK.test(l.text) || isPermitPlatformUrl(l.href)) continue;
      if (!out.some((o) => o.href === l.href)) out.push({ href: l.href, text: l.text });
    }
  }
  return out;
}

// ── Documents worth reading for documents / fees ─────────────────────────────────────────
const FEE_LINK = /fee schedule|master fee|fees? (?:and|&) charges|permit fees?|fee resolution|fee table|schedule of fees/i;
const CHECKLIST_LINK = /checklist|submittal|solar|photovoltaic|\bpv\b|application requirements|required documents/i;
// ONE predicate for "this address is a document": it lives in documentFetch (the leaf module the
// browser rung and the page reader both import, so neither renders a document as a page).
import { DOCUMENT_URL } from "./documentFetch";
export { DOCUMENT_URL };
/** The document's OWN file name as words (documentSlugWords), "" when the address is not a document
 *  or its last segment is an id. */
function feeDocumentNameWords(href: string): string {
  if (!DOCUMENT_URL.test(href)) return "";
  const words = documentSlugWords(href);
  return /[a-z]{3}/i.test(words) ? words : "";
}
/** A FEE SCHEDULE NAMED BY ITS LINK'S WORDS OR BY ITS OWN FILE NAME. Measured on saved pages (fee
 *  round, 2026-11): an agency's building page links its fee schedule as "CLICK HERE" / "PDF", so the
 *  words alone never named it and the schedule was never read. The document's own file name is the
 *  agency's naming of it; only a document address has one (a page path is navigation, not a name). */
function namesFeeSchedule(words: string, href: string): boolean {
  return FEE_LINK.test(words) || FEE_LINK.test(feeDocumentNameWords(href));
}
/** A fee schedule, a solar checklist / submittal requirement, or neither — by the words naming it
 *  (a link's text or a search result's title) and, for a checklist, its being a document or naming
 *  a checklist (a "Solar" news page is neither). */
export function classifyDocument(words: string, href: string): "fees" | "checklist" | null {
  if (namesFeeSchedule(words, href)) return staleOrOtherFeeSource(words, href) ? null : "fees";
  // A checklist is a SOLAR one (a deck or fence submittal guide is another job's).
  if (CHECKLIST_LINK.test(words) && /solar|photo-?voltaic|\bpv\b/i.test(words) && (DOCUMENT_URL.test(href) || /checklist|submittal|requirement|guide/i.test(words))) return "checklist";
  return null;
}
// ── Which fee schedule is THIS job's (close F4) ─────────────────────────────────────────
/** The years a fee source names: in its words, and in its URL's path only inside a segment that has
 *  letters ("2019-fee-schedule", "fees-fy25-26" — never a document id like /View/2019/). A fiscal
 *  year counts as the year it ends ("FY25-26" -> 2026). */
export function yearsNamed(words: string, href: string): number[] {
  let path = "";
  try { path = decodeURIComponent(new URL(href).pathname); } catch { path = ""; }
  const segs = [String(words ?? ""), ...path.split("/").filter((s) => /[a-z]/i.test(s))];
  const out: number[] = [];
  for (const s of segs) {
    for (const m of s.matchAll(/\bfy\s*-?\s*'?(\d{4}|\d{2})(?!\d)(?:\s*[-/–]\s*'?(\d{4}|\d{2})(?!\d))?/gi)) {
      const end = m[2] ?? m[1];
      out.push(end.length === 2 ? 2000 + Number(end) : Number(end));
    }
    for (const m of s.replace(/\bfy\s*-?\s*'?(?:\d{4}|\d{2})(?!\d)(?:\s*[-/–]\s*'?(?:\d{4}|\d{2})(?!\d))?/gi, " ").matchAll(/(?<!\d)(20\d\d)(?:\s*[-/–]\s*(20\d\d|\d\d))?(?!\d)/g)) {
      const end = m[2] ? (m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2])) : Number(m[1]);
      out.push(end);
    }
  }
  return out.filter((y) => y >= 2000 && y <= 2100);
}
/** Another permit KIND's schedule (a trench, a right-of-way, a sign …) — not this job's unless its
 *  words also name the building / electrical / solar work. */
const OTHER_FEE_KIND = /trench|right[- ]of[- ]way|\brow\b|encroach|excavat|street|sidewalk|curb|driveway|sewer|water (?:service|meter|main|connection)|stormwater|utility (?:connection|billing)|\bsigns?\b|zoning|subdivision|land use|grading|fire (?:alarm|sprinkler|prevention|marshal|department)|business licen|alarm|animal|dog|parking|special event|food|liquor|tree|park(?:s|ing)?\b|recreation|cemetery|library|police/i;
const JOB_FEE_KIND = /building|electric|solar|photo-?voltaic|\bpv\b|construction|master fee/i;
/** An archived / prior-year / superseded schedule, or one for another permit kind — never the job's
 *  fee source. `now` is the current year (tests pass it). */
export function staleOrOtherFeeSource(words: string, href: string, now = new Date().getFullYear()): string | null {
  const both = `${words ?? ""} ${(() => { try { return decodeURIComponent(new URL(href).pathname).replace(/[-_/]+/g, " "); } catch { return ""; } })()}`;
  if (/archiv|supersed|obsolete|expired|rescinded|historical|previous|prior year|old fee|draft|proposed/i.test(both)) return "an archived / superseded / draft schedule";
  // A year dates a SCHEDULE (a fee / rate schedule); an application form's year does not.
  const years = /fee|schedule|rates?\b/i.test(both) ? yearsNamed(words, href) : [];
  if (years.length && Math.max(...years) < now) return `a prior-year schedule (${Math.max(...years)})`;
  if (OTHER_FEE_KIND.test(both) && !JOB_FEE_KIND.test(both)) return "a schedule for another permit kind";
  return null;
}
const NAMES_NO_OFFICE = /^(?:(?:fy|fees?|schedules?|of|and|the|charges|rates?|resolution|update[ds]?|approved|adopted|amended|revised|current|effective|final|pdf|click|here|view|download|city|county|town|village)\s*)+$/i;
/** THE FEE SCHEDULES AN AGENCY'S PAGES LINK THAT KEELIX WILL NOT RELY ON: archived, superseded or
 *  dated to a prior year (staleOrOtherFeeSource), on the agency's own pages. Never read as this job's
 *  schedule; each is a named item for a PERSON, who can see whether the agency still charges it
 *  (fee round, 2026-11: a city's only solar fee guide is dated years back and still linked). Another
 *  permit kind's schedule is not one. */
export function datedFeeScheduleLinks(pages: ReadPage[], names: string[], state?: string, now = new Date().getFullYear()): Array<{ url: string; reason: string }> {
  const out: Array<{ url: string; reason: string }> = [];
  for (const page of pages) {
    if (!page.ok || page.kind !== "html") continue;
    const dom = registrableDomain(portalHostOf(page.finalUrl));
    for (const l of page.links) {
      const host = portalHostOf(l.href);
      if (!host || (registrableDomain(host) !== dom && !isOfficialAgencyHost(host, names, state))) continue;
      if (!namesFeeSchedule(l.text, l.href)) continue;
      const why = staleOrOtherFeeSource(l.text, l.href, now);
      if (!why || /another permit kind/.test(why)) continue;
      // This job's kind of schedule, or one that names no office at all ("Fee Schedule 2023"): a
      // clerk's, a library's or an impact-fee schedule is another office's, not a lead for this fee.
      const both = `${l.text} ${feeDocumentNameWords(l.href)}`;
      if (!JOB_FEE_KIND.test(both) && !NAMES_NO_OFFICE.test(both.replace(/[^a-z]+/gi, " ").trim())) continue;
      if (!out.some((o) => o.url === l.href)) out.push({ url: l.href, reason: `the agency's page links this fee schedule, but it is ${why}: Keelix does not rely on it` });
    }
  }
  return out.slice(0, 3);
}
/** THE NEWEST SCHEDULE THE AGENCY STILL LINKS IS ITS CURRENT ONE (owner, 2026-11-11, asked whether a
 *  schedule dated last year or older counts when it is still the newest the agency links: "this can
 *  be done the same way as the auto verification thing. If its from an offical source we can use
 *  it"). The prior-year rule (staleOrOtherFeeSource) stands everywhere else. A prior-year schedule
 *  counts as this job's current one only when ALL of these hold:
 *    · a page of the agency's own site that Keelix read in this run links it (never a search result,
 *      never a URL an answer merely cites);
 *    · it is a DOCUMENT of this job's kind, dated to a prior year and nothing else: an archived,
 *      superseded, draft or proposed schedule, and another permit kind's, never count;
 *    · none of those pages links a fee schedule DOCUMENT that is current (undated, or this year's):
 *      where the agency links a current one, that one is its schedule and a dated one beside it is
 *      history. The caller asks only after every current fee page and document it read priced nothing;
 *    · it is the NEWEST dated one those pages link;
 *    · its host is OFFICIAL by the caller's predicate (the one shared official-source predicate).
 *  At most two (a building and an electrical schedule of the same year). */
export function newestLinkedFeeSchedules(
  pages: ReadPage[], names: string[], state: string | undefined, isOfficialHost: (url: string) => boolean, now = new Date().getFullYear(),
): Array<{ url: string; year: number; linkedFrom: string }> {
  const found: Array<{ url: string; year: number | null; linkedFrom: string }> = [];
  for (const page of pages) {
    if (!page.ok || page.kind !== "html") continue;
    const dom = registrableDomain(portalHostOf(page.finalUrl));
    for (const l of page.links) {
      const host = portalHostOf(l.href);
      if (!host || (registrableDomain(host) !== dom && !isOfficialAgencyHost(host, names, state))) continue;
      if (/translate|facebook|twitter|mailto|[?&]splash=|isexternal/i.test(l.href)) continue;
      if (!namesFeeSchedule(l.text, l.href)) continue;
      const both = `${l.text} ${feeDocumentNameWords(l.href)}`;
      const why = staleOrOtherFeeSource(l.text, l.href, now);
      if (why && /another permit kind/.test(why)) continue;
      // The same "this job's kind, or names no office" test the dated list uses: a clerk's or a
      // library's schedule neither counts as current nor stands in the way.
      if (!JOB_FEE_KIND.test(both) && !NAMES_NO_OFFICE.test(both.replace(/[^a-z]+/gi, " ").trim())) continue;
      // A CURRENT schedule DOCUMENT is linked: the agency's schedule is that one. Nothing dated
      // counts. (A current fee PAGE is navigation; the caller reads it first and asks here only
      // when nothing current priced the fee.)
      if (!why) { if (DOCUMENT_URL.test(l.href)) return []; continue; }
      if (!/^a prior-year schedule/.test(why) || !DOCUMENT_URL.test(l.href)) continue;
      const year = Math.max(...yearsNamed(l.text, l.href));
      if (!found.some((f) => f.url === l.href)) found.push({ url: l.href, year: Number.isFinite(year) ? year : null, linkedFrom: page.finalUrl });
    }
  }
  const dated = found.filter((f): f is { url: string; year: number; linkedFrom: string } => f.year != null);
  if (!dated.length) return [];
  const newest = Math.max(...dated.map((f) => f.year));
  return dated.filter((f) => f.year === newest && isOfficialHost(f.url)).slice(0, 2);
}
/** The year a fee source is dated to when that is a PRIOR year, else null (the quote says so). */
export function priorYearOfFeeSource(href: string, now = new Date().getFullYear()): number | null {
  const why = staleOrOtherFeeSource("", href, now);
  const m = why ? /^a prior-year schedule \((\d{4})\)/.exec(why) : null;
  return m ? Number(m[1]) : null;
}
/** Current-year solar / building schedules first, then a master schedule, then the rest. */
function feeRank(words: string, href: string, now = new Date().getFullYear()): number {
  const years = yearsNamed(words, href);
  const both = `${words} ${href}`;
  return (years.some((y) => y >= now) ? 4 : 0) + (/solar|photo-?voltaic|\bpv\b|electric/i.test(both) ? 3 : /building|construction/i.test(both) ? 2 : /master/i.test(both) ? 1 : 0);
}

/** The fee schedule / checklist links on the agency's own pages (own domain or a document host it
 *  links), fee schedules first (the current year's solar / building schedule before the rest); an
 *  archived, prior-year or other-kind schedule is not one (classifyDocument). */
export function documentLinks(pages: ReadPage[], names: string[], state?: string): Array<{ href: string; text: string; kind: "fees" | "checklist" }> {
  const out: Array<{ href: string; text: string; kind: "fees" | "checklist" }> = [];
  for (const page of pages) {
    if (!page.ok || page.kind !== "html") continue;
    const dom = registrableDomain(portalHostOf(page.finalUrl));
    for (const l of page.links) {
      const host = portalHostOf(l.href);
      if (!host || (registrableDomain(host) !== dom && !isOfficialAgencyHost(host, names, state))) continue;
      if (/translate|facebook|twitter|mailto|[?&]splash=|isexternal/i.test(l.href)) continue;
      const kind = classifyDocument(l.text, l.href);
      if (kind && !out.some((o) => o.href === l.href)) out.push({ href: l.href, text: l.text, kind });
    }
  }
  return out.sort((a, b) => Number(b.kind === "fees") - Number(a.kind === "fees") || (a.kind === "fees" ? feeRank(b.text, b.href) - feeRank(a.text, a.href) : 0));
}

// ── The AHJ's own blank PERMIT APPLICATION on a page we read (form acquisition, 2026-09-28) ─────
// The sibling of classifyDocument / documentLinks for one more question: "which document the AHJ's
// own forms page links (or a search result on its own site) is the blank permit APPLICATION?" City
// of Waltham, MA: research named https://www.city.waltham.ma.us/1289/Applications, the page links
// "Residential Application" -> /DocumentCenter/View/4313/Residential-Application (application/pdf),
// and nothing read the page — the model's own list was empty, so Stage reported "no form found".
// The same predicates as the fee / checklist door: DOCUMENT_URL (a document, not a page), FEE_LINK
// (a fee schedule), OTHER_FEE_KIND (another permit kind) — but an application must also NAME this
// job's work (JOB_APP_WORDS), another department's word is never rescued, and "solar" never rescues
// another trade (skeptic F2). Words are the link's (or result title's) words plus the document's own
// slug (its last path segment) — never the folders above it.
const APPLICATION_WORDS = /\bapplications?\b|\bpermit\s+(?:form|request)\b/i;
/** A document ABOUT applying (a checklist, a guide, instructions, a handout) or a publication —
 *  never the blank form itself. A checklist that names an application is still a checklist. */
const NOT_A_FORM = /checklist|guide|handout|brochure|\bfaqs?\b|instruction|how[- ]to|bulletin|newsletter|agenda|minutes|annual report|press release|polic(?:y|ies)|flyer|presentation|\bnotice\b|\bsample\b|\bexample\b/i;
/** An application, but not for a permit to build: tax / assessor forms ("Residential Exemption
 *  Application"), employment, boards and commissions, licences and registrations, rentals, bids. */
const NOT_A_BUILD_PERMIT = /assessor|abatement|exemption|\btax(?:es)?\b|excise|employment|\bjobs?\b|appointment|\bboards?\b|committee|commission|public records|records request|rental|vendor|\bbids?\b|\bgrants?\b|voter|raffle|yard sale|block party|hawker|peddler|\blicen[cs](?:e|es|ing)\b|registration|certificat|scholarship|volunteer/i;
/** A utility's interconnection / net-metering application (rule 5: never on a permit track) — read on
 *  the WHOLE name, scope included: a missed permit form is recoverable, a utility's form on a permit
 *  track is not. */
const UTILITY_APPLICATION = /interconnect|net[- ]?meter|\butility\b/i;
/** A SUBJECT that is not this job's permit (forms-find close, 2026-09-28): an application whose HEAD
 *  names one of these is another permit or program, whatever job word stands beside it — "Solar Rebate
 *  Application", "Right-of-Way Construction Permit Application", "Sewer Building Permit Application",
 *  "Building Demolition / Occupancy Permit Application", "Electric Service Application" (a municipal
 *  utility's), "EV Charging Station Permit Application", a utility's / the town's solar PROGRAM,
 *  enrollment or credit application. Never rescued by solar / residential /
 *  construction / building / electrical. A word that is also a common PLACE name is read only in its
 *  subject sense ("Beach Sticker", never "Palm Beach"; "Parking", never "Oak Park"): the head can carry
 *  the town's own name. "service" is singular (an electric / water service), never a department's
 *  "Inspectional Services". */
const OTHER_SUBJECT = /rebate|incentive|\bprograms?\b|enroll|\bcredits?\b|\bsrecs?\b|\bloans?\b|waiver|subscription|\baccess\b|accessory|easement|sewer|\bwater\b|stormwater|drainage|\bservice\b|\bstations?\b|right[- ]of[- ]way|\brow\b|encroach|\bstreets?\b|sidewalk|\bcurb|driveway|grading|excavat|trench|demolition|\bdemo\b|occupancy|\bsigns?\b|\bfences?\b|\bpools?\b|\btrees?\b|mooring|\bbeach\s+(?:stickers?|pass(?:es)?|permits?|parking|access)|sticker|parking|\btrash\b|recycl|snow ?plow|snow removal|\bplowing\b|low[- ]voltage|\bevents?\b|\bfood\b|liquor|alcohol|\balarms?\b|animal|\bdogs?\b|kennel|cemetery|library|recreation|subdivision|land use|flood|\bdocks?\b|\bpiers?\b|shellfish|\bfilm|noise|parade|solicit/i;
// WHICH PERMIT AN APPLICATION IS FOR — a POSITIVE test first (forms-find skeptic F2, 2026-09-28).
// Rejecting only KNOWN-bad names let ANY "<X> Permit Application" through as the generic blank
// (Burn, HVAC, Roofing, Deck, Well, Blasting, Oil Burner, Fire Protection, Wood Stove, Septic,
// Title 5, Elevator, Hot Work, Tank Removal, Moving, Earth Removal, Home Occupation …), and a
// town's forms page lists dozens. A harvested application must NAME this job's work; an unnamed
// "<X>" is a missed form, never a wrong one.
/** A WIRING permit is the electrical permit (Massachusetts towns' "Wiring Permit Application") — but
 *  "wire" / "wiring" counts ONLY in a permit phrase: "wiring permit", "wiring application", "electrical
 *  wiring". A "Sample Wiring Diagram", a "wire transfer" or a "wire fraud" notice is no application
 *  (forms-find close: a bare \bwir(e|ing)\b stored a wiring DIAGRAM as the AHJ's electrical application). */
export const WIRING_PERMIT_PHRASE = /\bwir(?:e|ing)[\s_-]+(?:permits?|applications?)\b|\belectrical[\s_-]+wiring\b/i;
/** The electrical permit's words — "Wiring Permit Application" is an ELECTRICAL application. */
const ELECTRICAL_APP_WORDS = new RegExp(`electric|\\bele\\b|${WIRING_PERMIT_PHRASE.source}`, "i");
/** The building permit's words. */
const BUILDING_APP_WORDS = /building|structural|\bbld\b/i;
/** THIS job's work — a residential building / electrical / solar permit. Every harvested
 *  application carries one of these words, or it is not taken. */
const JOB_APP_WORDS = new RegExp(`residential|dwelling|construction|solar|photo-?voltaic|\\bpv\\b|${BUILDING_APP_WORDS.source}|${ELECTRICAL_APP_WORDS.source}`, "i");
/** ANOTHER DEPARTMENT's, or one single activity's, permit — never rescued by any other word ("solar"
 *  never overrides it: "Solar Fire Department Permit Application" is the fire department's form,
 *  "Residential Well Permit Application" the board of health's, "Deck Building Permit Application"
 *  a deck's). A WELL is a water well by its neighbour word (the Town of Wells is not one). */
const OTHER_DEPARTMENT = /\bfire\b|\bburn(?:ing)?\b|blasting|explosive|hot work|oil burner|\btanks?\b|propane|\blp ?gas\b|health|septic|title\s*(?:5|v)\b|sewage|\bwells?\s+(?:permit|application|drilling|construction|abandon)|\b(?:water|private|drinking|irrigation|geothermal)\s+wells?\b|wood ?stove|solid fuel|\bchimney|elevator|escalator|\bmov(?:e|ing)\b|earth removal|home occupation|conservation|wetland|historic|\bclerk\b|police|\bdpw\b|public works|highway|curb cut|\bpools?\b|\bspas?\b|hot tub|\bsheds?\b|\bdecks?\b|\bporch|roofing|re-?roof|\bsiding\b|\braz(?:e|ing)\b|\btents?\b|dumpster|\bfences?\b|\bsigns?\b|irrigation|lawn sprinkler|\bsprinklers?\b/i;
/** Another TRADE a combined multi-trade application may carry beside the building / electrical permit
 *  — rescued only by the building / electrical words themselves, NEVER by solar / PV / residential:
 *  "Building, Plumbing & Gas Permit Application" is this job's form; "Plumbing Permit Application",
 *  "Residential HVAC Permit Application" and "Solar Plumbing Permit Application" are not. The fee
 *  door's activities (street, driveway, sewer, grading …) are SUBJECTS, never rescued (OTHER_SUBJECT:
 *  "construction" rescued every "<Street> Construction Permit Application"). */
const OTHER_TRADE = /plumbing|\bgas\b|mechanical|\bhvac\b|heating|air condition|refrigerat|sheet ?metal|variance|special permit|site plan|zoning/i;
const TRADE_RESCUE = new RegExp(`construction|${BUILDING_APP_WORDS.source}|${ELECTRICAL_APP_WORDS.source}`, "i");
export type ApplicationDiscipline = "electrical" | "building" | "combined" | "general";
// ── THE HEAD PHRASE (forms-find close, 2026-09-28) ─────────────────────────────────────────────────
// WHICH PERMIT an application is for is said by its HEAD — the words qualifying "(permit) application"
// — never by the scope text after it. Every exclusion (another department / trade / subject) and the
// positive job-word test read the head, so a real application whose title lists its scope ("Residential
// Building Permit Application (includes solar, roofing, decks)", "Electrical Permit Application for Solar
// and Fire Alarm") is taken, and a subject in the head ("Deck Building", "Solar Rebate", "Sewer
// Building") is refused whatever else the title says. The document-TYPE tests (fee schedule, checklist,
// guide, agenda, instructions — FEE_LINK / NOT_A_FORM) and rule 5's utility words still read the whole
// name: those words come AFTER the anchor.
/** "(permit) application" — the words that end a permit's head phrase (or "permit form / request"). */
const APPLICATION_ANCHOR = /\b(?:permits?\s+)?applications?\b|\bpermits?\s+(?:form|request)\b/i;
/** Where a title's scope text begins: "(", "[", " - " (any dash), ":", "|", " for ", " incl…". */
const SCOPE_CUT = /\(|\[|\s[-–—]\s|:|\||\bfor\b|\bincl/i;
/**
 * The head phrase of ONE name (a link's words, a result's title, a document's slug), WITH its anchor
 * ("Residential Well Permit Application" — the anchor keeps "well permit" readable as a water well's):
 *   - "<head> (Permit) Application <scope>" -> "<head> (Permit) Application": everything before the
 *     anchor (a town's name or a section prefix before it stays in the head — it can only exclude);
 *   - "Application for <head> Permit <scope>" -> "<head> Permit Application", cut at the first scope mark;
 *   - no anchor at all -> null (the name does not say it is an application).
 */
export function applicationHeadPhrase(name: string): string | null {
  const s = String(name ?? "").replace(/\s+/g, " ").trim();
  const m = APPLICATION_ANCHOR.exec(s);
  if (!m) return null;
  const before = s.slice(0, m.index).trim();
  if (before) return `${before} ${m[0]}`;
  const after = s.slice(m.index + m[0].length);
  const f = /^\s*for\s+(?:an?\s+|the\s+)?/i.exec(after);
  if (!f) return m[0];
  let head = after.slice(f[0].length);
  const cut = SCOPE_CUT.exec(head);
  if (cut) head = head.slice(0, cut.index);
  const p = /\bpermits?\b/i.exec(head);
  if (p) head = head.slice(0, p.index + p[0].length);
  return `${head.trim()} ${m[0]}`.trim();
}
/** A name with no anchor (a bare link text beside an anchored slug): the words up to its first scope mark. */
const unanchoredHead = (name: string): string => {
  const s = String(name ?? "").replace(/\s+/g, " ").trim();
  const cut = SCOPE_CUT.exec(s);
  return (cut ? s.slice(0, cut.index) : s).trim();
};
/** The building and the electrical permit JOINED in one head ("Building & Wiring", "Building/Electrical",
 *  "Building, Plumbing & Electrical", "Electrical and Building Permits") — a COMBINED application. Two
 *  discipline words NOT joined ("Building Department Electrical Permit Application") are not a combined
 *  form: the electrical word decides, as classifyFormType always read it. */
const JOIN = String.raw`\s*(?:&|\+|/|,|\band\b)\s*`;
const B_WORD = String.raw`(?:building|bldg|bld|structural)`;
const E_WORD = String.raw`(?:electrical|electric|ele|wiring)`;
const ITEM = String.raw`(?:\s+permits?)?`;
const COMBINED_HEAD = new RegExp(
  String.raw`\b${B_WORD}\b${ITEM}(?:${JOIN}[a-z]+${ITEM})*?${JOIN}${E_WORD}\b|\b${E_WORD}\b${ITEM}(?:${JOIN}[a-z]+${ITEM})*?${JOIN}${B_WORD}\b`, "i");
/** WHICH PERMIT one head phrase is for — the one answer the harvest (classifyApplicationDocument) and the
 *  store's re-type (ahjFormAuto.classifyFormType) both read. A COMBINED building + electrical form is the
 *  BUILDING side's (never the electrical slot's: the building permit is its first claim, and a combined
 *  row filed as electrical replaced the AHJ's real electrical application). */
export function headDiscipline(head: string): ApplicationDiscipline {
  const electrical = ELECTRICAL_APP_WORDS.test(head);
  const building = BUILDING_APP_WORDS.test(head);
  if (electrical && building) return COMBINED_HEAD.test(head) ? "combined" : "electrical";
  return electrical ? "electrical" : building ? "building" : "general";
}
/** Does a free-text NAME (a filename, a formName, "<url> <link words> <slug>") name a COMBINED building +
 *  electrical application — headDiscipline over each of its names: every URL by its document's own slug
 *  (never its folders: "/building/Electrical-Permit-Application.pdf" is an electrical form in a building
 *  folder), and the words around the URLs. */
export function namesCombinedApplication(text: string): boolean {
  const slugs: string[] = [];
  const rest = String(text ?? "").replace(/https?:\/\/\S+/gi, (u) => { slugs.push(documentSlugWords(u)); return " "; });
  // The WHOLE name decides (forms-find converge: the harvest and this re-type must read the same text —
  // a head-only reading took "Residential Permit Application - Electrical" as the building side's).
  return [...slugs, rest].some((n) => {
    const name = n.replace(/_+|(?<=\w)-(?=\w)/g, " ");
    return applicationHeadPhrase(name) != null && headDiscipline(name) === "combined";
  });
}
/** The words a document's own URL carries: its last path segment, extension and separators dropped
 *  ("/DocumentCenter/View/4313/Residential-Application" -> "Residential Application"). */
export function documentSlugWords(href: string): string {
  try {
    const seg = decodeURIComponent(new URL(href).pathname).split("/").filter(Boolean).pop() ?? "";
    return seg.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[-_+.]+/g, " ").trim();
  } catch {
    return "";
  }
}
/**
 * A blank permit APPLICATION document, by the words naming it and its URL — or null. `discipline`
 * says which permit it is for (an electrical-only application — "Wiring" included — is never the
 * building-side blank); `score` ranks a residential / solar / building application above a generic
 * one. Its HEAD phrase (applicationHeadPhrase) must NAME this job's work (JOB_APP_WORDS: a bare
 * "Permit Application" or "<X> Permit Application" is not taken), and names no other department,
 * activity or subject (OTHER_DEPARTMENT / OTHER_SUBJECT, whatever else it says) nor another trade alone;
 * the scope text after the head never decides. Never a fee schedule, a checklist / guide / handout, an
 * agenda / minutes / newsletter, a commercial-only one, a tax / licence application, a utility's
 * application anywhere in the name (rule 5), or a page. A score boost never lifts an excluded head.
 */
export function classifyApplicationDocument(words: string, href: string): { discipline: ApplicationDiscipline; score: number } | null {
  if (!DOCUMENT_URL.test(String(href ?? ""))) return null;
  // Each NAME separately (the link's words, the document's own slug): a head read over the two run
  // together would take the slug for the words' scope.
  const names = [String(words ?? ""), documentSlugWords(href)].map((n) => n.replace(/\s+/g, " ").trim()).filter(Boolean);
  const w = names.join(" ");
  if (!APPLICATION_WORDS.test(w)) return null;
  // A name that says it is an application (its anchor); the others (a bare "Download" link text) may
  // still exclude or name the work below — every test reads WHOLE names.
  const anchoredNames = names.filter((n) => applicationHeadPhrase(n) != null);
  if (!anchoredNames.length) return null;
  // FORMS-FIND CONVERGE (2026-09-28): every test reads the WHOLE name — an excluded department, trade,
  // subject or discipline word ANYWHERE excludes, and the permit is read from the same text the store's
  // re-type (classifyFormType) reads. The head-only reading admitted "Building Permit Application - Sign",
  // "Residential Permit Application - Plumbing" and took "… - Electrical" as the building side's. A
  // real application whose title lists another trade in its scope is MISSED — never a wrong form.
  if (FEE_LINK.test(w) || NOT_A_FORM.test(w) || UTILITY_APPLICATION.test(w)) return null;
  if (!JOB_APP_WORDS.test(w)) return null;
  if (NOT_A_BUILD_PERMIT.test(w) || OTHER_DEPARTMENT.test(w) || OTHER_SUBJECT.test(w)) return null;
  if (OTHER_TRADE.test(w) && !TRADE_RESCUE.test(w)) return null;
  // A COMMERCIAL-only application is not a residential solar job's form (one naming both is).
  if (/commercial/i.test(w) && !/residential|dwelling/i.test(w)) return null;
  // Which permit: the anchored names decide (a bare link text or an opaque slug says nothing of it).
  // (Two names disagreeing, building vs electrical, read as electrical — the store's precedence.)
  const named = anchoredNames.map(headDiscipline);
  const discipline: ApplicationDiscipline = named.includes("combined") ? "combined" : named.includes("electrical") ? "electrical"
    : named.includes("building") ? "building" : headDiscipline(w);
  let score = 1;
  if (/residential|dwelling|single[- ]family|one[- ]?(?:and|&)[- ]?two[- ]family/i.test(w)) score += 3;
  if (/solar|photo-?voltaic|\bpv\b/i.test(w)) score += 3;
  if (/building|construction/i.test(w)) score += 2;
  if (/\bpermit\b/i.test(w)) score += 1;
  return { discipline, score };
}
/**
 * The permit APPLICATION documents an AHJ's OWN page links, best first. Only a page on the AHJ's
 * own site is read for them (isAhjFormsSite — its own domain by name, never merely a .gov, and
 * never a state's own site for a local AHJ), and only a link on THAT page's registrable domain
 * is taken: an off-site link (another town's form, a vendor), and a utility host (rule 5), never.
 */
export function applicationFormLinks(pages: ReadPage[], names: string[], state?: string): Array<{ href: string; text: string; discipline: ApplicationDiscipline; score: number }> {
  const out: Array<{ href: string; text: string; discipline: ApplicationDiscipline; score: number }> = [];
  for (const page of pages) {
    if (!page.ok || page.kind !== "html") continue;
    const pageHost = portalHostOf(page.finalUrl);
    if (!isAhjFormsSite(pageHost, names, state)) continue;
    const dom = registrableDomain(pageHost);
    for (const l of page.links) {
      const host = portalHostOf(l.href);
      if (!host || registrableDomain(host) !== dom || isUtilityPlatformUrl(l.href)) continue;
      if (/translate|facebook|twitter|mailto|[?&]splash=|isexternal/i.test(l.href)) continue;
      const doc = classifyApplicationDocument(l.text, l.href);
      if (doc && !out.some((o) => o.href === l.href)) out.push({ href: l.href, text: l.text, ...doc });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}
/** THE AHJ'S OWN SITE, for its forms — ONE predicate at every door of the form acquisition (the
 *  forms page read, the links taken from it, the search results taken, the "Forms page:" KB note):
 *  the AHJ's OWN DOMAIN by its name (isAgencyOwnDomain), never merely "a government host". What it
 *  finds is stored in the SHARED ahj_form_templates under this AHJ's name and its URL written into
 *  the AHJ's shared KB notes, so "any .gov / any same-state .<st>.us" (isOfficialAgencyHost — the
 *  page-reading door's question) harvested a NEIGHBOURING town's application as this AHJ's
 *  (www.newtonma.gov for the City of Waltham; forms-find skeptic F1, 2026-09-28). A county's or a
 *  regional host whose name is not the AHJ's is a MISSED form, never a wrong one. Never a permit /
 *  utility platform, and never a STATE's own site for a local AHJ (a state's forms are not the city's).
 *  Two more ways a neighbour's site passed for the AHJ's own (forms-find close, 2026-09-28):
 *   - a PLACE-PREFIXED name's single words never stand alone (placeBoundKeys): bedfordma.gov is the
 *     Town of Bedford's, not the City of New Bedford's (newbedford-ma.gov); springfield-ma.gov is not
 *     West Springfield's — the joined key ("newbedford") is required;
 *   - a site whose domain names the OTHER class of jurisdiction (siteNamesAnotherJurisdictionClass):
 *     jeffersoncountyor.gov / co.jefferson.or.us are not the City of Jefferson's, cityofmarion.org is
 *     not Marion County's — while cityofvenus.org stays the Town of Venus's (a city, a town, a village,
 *     a township and a borough are one municipal class). */
export function isAhjFormsSite(host: string, names: string[], state?: string): boolean {
  if (!host || isUtilityPlatformUrl(`https://${host}/`) || !isAgencyOwnDomain(host, names, state, placeBoundKeys(names))) return false;
  if (siteNamesAnotherJurisdictionClass(host, names)) return false;
  const hs = hostStateOf(host);
  if (hs && state && hs.state !== String(state).toLowerCase()) return false;
  return !(hs?.stateSite && !names.some((n) => stateAgencyOf(n)));
}
/** A place name's PREFIX word: "New Bedford", "West Springfield", "North Andover", "Fort Worth", "Lake
 *  Forest", "St. Louis" — the word after it is not the place by itself (Bedford, Springfield, Andover). */
const PLACE_PREFIX_WORDS = new Set(["new", "north", "south", "east", "west", "upper", "lower", "great", "little", "mount", "mt", "fort", "ft", "port", "lake", "saint", "st"]);
/** The AHJ's distinctive keys for its forms SITE: nameKeys, less every single word from a place prefix
 *  on ("City of New Bedford" -> only "newbedford"; "Salt Lake City" keeps "salt" — its "lake" prefixes
 *  nothing). Initials are not keys and are untouched (nyc.gov, fcgov.com). */
export function placeBoundKeys(names: string[]): string[] {
  const bound = new Set<string>();
  for (const n of names) {
    const ws = String(n ?? "").toLowerCase().replace(/[^a-z\s-]+/g, " ").split(/[\s-]+/).filter((w) => w && !GENERIC_NAME_WORDS.has(w));
    const i = ws.findIndex((w, j) => PLACE_PREFIX_WORDS.has(w) && j < ws.length - 1);
    if (i >= 0) for (const w of ws.slice(i)) bound.add(w);
  }
  return nameKeys(names).filter((k) => !bound.has(k));
}
/** The two classes of local jurisdiction: a county (a parish), or a municipality — a city, a town, a
 *  village, a township and a borough are ONE class (the Town of Venus's site is cityofvenus.org). */
const JURISDICTION_CLASS: Record<string, "county" | "municipal"> = { county: "county", parish: "county", city: "municipal", town: "municipal", township: "municipal", twp: "municipal", borough: "municipal", boro: "municipal", village: "municipal" };
/** The type affix of a US locality domain (<affix>.<name>.<st>.us): co.marion.or.us is the county's. */
const LOCALITY_AFFIX_CLASS: Record<string, "county" | "municipal"> = { co: "county", county: "county", ci: "municipal", city: "municipal", town: "municipal", twp: "municipal", vil: "municipal", village: "municipal" };
/** The site's domain names the OTHER class of jurisdiction than every type the AHJ's own name carries:
 *  jeffersoncountyor.gov or co.jefferson.or.us for the City of Jefferson, cityofmarion.org for Marion
 *  County. The AHJ's own keys are taken out of the domain first (georgetowntx.gov names no town); a name
 *  with no type word, or with both ("City and County of Denver"), is never contradicted. (The anchor
 *  door's applicationDocsAgency.hostNamesAnotherType asks a stricter question — it REMOVES an anchor —
 *  and keeps city / town / township apart; the forms site reads one municipal class.) */
function siteNamesAnotherJurisdictionClass(host: string, names: string[]): boolean {
  const own = new Set<string>([...jurisdictionTypes(names)].map((t) => JURISDICTION_CLASS[t]).filter(Boolean));
  if (!own.size) return false;
  let t = portalNameToken(`https://${host}/`);
  for (const k of nameKeys(names).sort((a, b) => b.length - a.length)) t = t.split(k).join(" ");
  const found = new Set<string>();
  for (const m of t.matchAll(/(township|twp|county|city|town|borough|boro|village|parish)/g)) found.add(JURISDICTION_CLASS[m[1]]);
  const locality = /^([a-z]+)\.[a-z0-9-]+\.[a-z]{2}\.us$/.exec(registrableDomain(String(host ?? "").toLowerCase().replace(/^www\./, "")));
  if (locality && LOCALITY_AFFIX_CLASS[locality[1]]) found.add(LOCALITY_AFFIX_CLASS[locality[1]]);
  return found.size > 0 && ![...found].some((c) => own.has(c));
}
const FEE_LINE = /solar|photo-?voltaic|\bpv\b|renewable|\bkva\b|\bkw\b|surcharge|electrical permit|minor work/i;
const DOC_LINE = /required|submit|plan|site|diagram|spec|checklist|form|application|upload|attach|stamp|seal|engineer|calculation|drawing/i;
/** A compact excerpt of a page we read for the documents/fees question: the lines that price solar
 *  (± one line) for a fee document; the requirement lines for a checklist. */
export function excerptFor(page: ReadPage, kind: "fees" | "checklist", cap = 3500): string {
  const lines = String(page.text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  const keep = new Set<number>();
  const re = kind === "fees" ? FEE_LINE : DOC_LINE;
  lines.forEach((l, i) => { if (re.test(l)) { keep.add(i); if (kind === "fees") { keep.add(i - 1); keep.add(i + 1); } } });
  let out = "";
  let last = -2;
  for (const i of [...keep].filter((i) => i >= 0 && i < lines.length).sort((a, b) => a - b)) {
    const piece = (i === last + 1 ? "" : "\n…\n") + lines[i] + "\n";
    if (out.length + piece.length > cap) break;
    out += piece;
    last = i;
  }
  return out.trim();
}
