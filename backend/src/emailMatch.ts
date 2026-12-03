// WHICH JOB AN AGENCY OR UTILITY EMAIL IS ABOUT, AND WHICH OF ITS TRACKS (#475, #476, #477, #478).
//
// A replay of 300 agency and utility notices through the email path (2026-12-02, scratch copy,
// counts only) found the matcher's four weak spots, each fixed here as one reading the tracker asks:
//
//   #475 THE STREET LINE. The job's address used to be matched as ONE string ("street, city, ST
//        zip") found anywhere inside the email. A notice that prints only "Site: 145 EXAMPLE ST"
//        scored nothing, and a job at 145 Example St also "contained" the notice about 2145 Example
//        St — the tie went to whichever job was touched last (4 of 8 address-only matches with a
//        neighbour landed on the neighbour). Now the street line is read as TOKENS through the one
//        shared address reading (shared/src/addressMatch.ts — the type-ahead's rule): the house
//        number exactly (145 is never 2145 or 1450), the street words in order, St/Street and
//        N/North read as one, a suffix or a unit or a ZIP that disagrees is another house. City and
//        ZIP add weight and are not required. The filer's own office is never a site.
//   #476 THE JOB'S OWN RECORD NUMBER, as a whole token ("B24-001234" is not inside
//        "B24-0012345"; "b24001234" is the same number), is enough on its own when it is at least 6
//        characters with a letter and a digit. A shorter or digit-only number could be another
//        agency's: it needs one more agreeing fact. A number two jobs hold proves neither.
//   #477 A number seen in a SOLIDLY matched email (the street line plus a second detail) is kept on
//        the job for matching later mail — nothing else (owner ruling 2026-12-03 15:51Z, #477).
//   #478 THE TRACK FROM WHO IS SPEAKING: the track that holds the matched record number, else the
//        sender (the filing's own portal host, a utility platform, the utility's or the agency's own
//        domain), and only then the classifier's words.
//
// Pure except the sender reading's predicates (all pure) — no database, no network, no model.

import { keyable, rowFit, siteKey, streetLineOf, streetLineVerdict } from "../../shared/src/addressMatch";
import { registrableDomain } from "../../shared/src/registrableDomain";
import { isPermitPlatformHost } from "../../shared/src/permitPlatformHosts";
import { addressDomains } from "./mboxNotice";
import { compactAlnum, normalizeTokens } from "./normalize";
import { isAgencyOwnDomain } from "./permitPlatformCatalog";
import { isUtilityPlatformUrl, portalHostOf } from "./portalChannel";
import type { TrackKind } from "./permitMonitor";

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ── #475: the street line ──────────────────────────────────────────────────────────────────────

/** How the email names the job's street line. `hit`: somewhere the email writes the job's house
 *  number and street (shared addressMatch rule) with no unit or ZIP that disagrees. `zip`: the job's
 *  ZIP sits on that line. */
export interface StreetLineRead { hit: boolean; zip: boolean }

/**
 * DOES THIS EMAIL WRITE THE JOB'S STREET LINE? Every place the job's house number stands as a whole
 * token (never inside 2145 or 1450) is read from there to the end of its line, through the shared
 * street-line verdict: the same house number, the same street words in order, the same suffix where
 * both write one, the same directional where both write one (St / Street, N / North, case and
 * punctuation ignored). A unit or a ZIP on that line that is not the job's makes it another door.
 * A job address with no house number and street name never hits (nothing to compare).
 */
export function readStreetLine(text: string, projectAddress: string, city: string, zip: string): StreetLineRead {
  const street = streetLineOf(projectAddress);
  const key = siteKey({ street: keyable(street), city, zip });
  if (!street || !key) return { hit: false, zip: false };
  const raw = String(text ?? "");
  const at = new RegExp(`(^|[^0-9a-z])(${escapeRe(key.house)})(?=[^0-9a-z]|$)`, "gi");
  let read: StreetLineRead = { hit: false, zip: false };
  for (const m of raw.matchAll(at)) {
    const start = (m.index ?? 0) + m[1].length;
    const end = raw.indexOf("\n", start);
    const line = raw.slice(start, end < 0 ? start + 200 : Math.min(end, start + 200));
    if (streetLineVerdict(line, street, city) !== "same") continue;
    // A unit, a suffix or a ZIP on the line that is not the job's: another door, not this site.
    if (rowFit(line, key).fit === "other") continue;
    const zipHere = Boolean(key.zip) && new RegExp(`(^|[^0-9])${key.zip}([^0-9]|$)`).test(line);
    read = { hit: true, zip: read.zip || zipHere };
    if (read.zip) break;
  }
  return read;
}

/** Is `officeStreet` (the filer's own office) the same street line as the job's? Then the job's
 *  address proves nothing in mail: every signature block carries it. */
export function isOfficeStreetLine(projectAddress: string, officeAddress: string, city: string): boolean {
  const office = streetLineOf(officeAddress);
  if (!office || !siteKey({ street: keyable(streetLineOf(projectAddress)) })) return false;
  return streetLineVerdict(office, streetLineOf(projectAddress), city) === "same";
}

// ── #476: the record number as a whole token ───────────────────────────────────────────────────

/** A number the email labels as something other than the filing's record: an invoice, an
 *  inspection, a receipt, a payment, a request (#476 / #477: those are never the record number). */
const NOT_A_RECORD_LABEL = /\b(?:invoice|inv|inspection|insp|receipt|payment|transaction|confirmation|order|request|ticket)\s*(?:number|num|no\.?|#|id)?\s*[:#.]?\s*$/i;

/** Is the job's number strong enough to place an email alone? At least 6 characters (compared
 *  without separators) holding a digit AND a letter: a digit-only or short number collides across
 *  agencies. */
export function isDistinctiveNumber(value: string): boolean {
  const c = compactAlnum(value);
  return c.length >= 6 && /\d/.test(c) && /[a-z]/.test(c);
}

/** Does the email carry `number` as a WHOLE token (separators ignored: "b24001234" is "B24-001234";
 *  "B24-0012345" is not), never right after an invoice / inspection / receipt / request label? */
export function carriesRecordNumber(raw: string, number: string): boolean {
  const want = compactAlnum(number);
  if (want.length < 4) return false;
  const text = String(raw ?? "");
  for (const m of text.matchAll(/[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?/g)) {
    if (compactAlnum(m[0]) !== want) continue;
    if (NOT_A_RECORD_LABEL.test(text.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0))) continue;
    return true;
  }
  return false;
}

// ── #477: the record numbers an email names ────────────────────────────────────────────────────

/** A record number the email labels as one: "Permit #B24-001234", "Record SOL-25-0007", "Application
 *  INT-0456", "Case No. 12-345". The value must hold a digit (so "application received" names none). */
const RECORD_LABELLED = /\b(permit|application|app|record|case)\s*(?:number|num|no\.?|#|id)?\s*[:#]?\s*((?=[A-Z0-9-]*\d)[A-Z0-9](?:[A-Z0-9-]{2,38})[A-Z0-9])\b/gi;

/** The record numbers an email names under a record label, in order, de-duplicated by their
 *  compact form; never one an invoice / inspection / receipt / payment / request word labels. */
export function labelledRecordNumbers(raw: string): string[] {
  const text = String(raw ?? "");
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(RECORD_LABELLED)) {
    const value = m[2].replace(/-+$/, "");
    const c = compactAlnum(value);
    if (c.length < 5 || !/\d/.test(c) || seen.has(c)) continue;
    // "Inspection permit #…", "Payment record 12345": a label word before the record word.
    const before = text.slice(Math.max(0, (m.index ?? 0) - 30), m.index ?? 0);
    if (/\b(?:invoice|inspection|receipt|payment|transaction|fee)\s*$/i.test(before)) continue;
    seen.add(c);
    out.push(value.toUpperCase());
  }
  return out;
}

// ── #478: who is speaking ──────────────────────────────────────────────────────────────────────

/** The sender's display name ("Permit Center <noreply@x.gov>" → "Permit Center"). */
function displayNameOf(from: string): string {
  return String(from ?? "").replace(/<[^>]*>/g, " ").replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+/gi, " ").replace(/["']/g, " ").trim();
}

/**
 * WHICH TRACK THE SENDER SPEAKS FOR, or null when the sender does not settle it. A signal for the
 * utility track: the sender's organisation domain is the host of one of the job's NEM filings, a
 * utility interconnection platform, or the job's utility's own domain; or its display name is the
 * job's utility. For the permit track the same with the job's permit filings, a permit-software
 * vendor and the job's agency. Signals for BOTH tracks (a city that is also the utility, one vendor
 * for both filings) settle nothing: the caller falls back to the words.
 */
export function senderTrack(
  from: string,
  job: { ahj: string; utility: string; state: string },
  filings: Array<{ track: TrackKind; portalUrl: string }>,
): TrackKind | null {
  const signals = new Set<TrackKind>();
  for (const domain of addressDomains(from)) {
    const site = registrableDomain(domain);
    for (const f of filings) {
      const host = portalHostOf(f.portalUrl);
      if (host && registrableDomain(host) === site) signals.add(f.track);
    }
    if (isUtilityPlatformUrl(`https://${domain}/`)) signals.add("nem");
    if (isPermitPlatformHost(domain)) signals.add("permit");
    if (job.utility && isAgencyOwnDomain(domain, [job.utility], job.state)) signals.add("nem");
    if (job.ahj && isAgencyOwnDomain(domain, [job.ahj], job.state)) signals.add("permit");
  }
  const name = normalizeTokens(displayNameOf(from));
  const names = (value: string): boolean => {
    const v = normalizeTokens(value);
    return v.length >= 4 && ` ${name} `.includes(` ${v} `);
  };
  if (name && job.utility && names(job.utility)) signals.add("nem");
  if (name && job.ahj && names(job.ahj)) signals.add("permit");
  return signals.size === 1 ? [...signals][0] : null;
}
