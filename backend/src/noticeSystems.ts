// WHICH SYSTEM AN AGENCY'S NOTICES COME FROM, READ FROM IMPORTED MAIL, AND WHEN IT COUNTS AS VERIFIED (#502).
//
// A permitting mailbox shows, for most agencies, which software sends their notices: forty notices
// for an agency from noreply@<vendor> with links to <agency>.<vendor> say the agency runs that
// vendor's system. The knowledge base often holds nothing there ("<Place> Portal", "Other"). This
// module keeps that fact, and only that fact:
//
//   WHAT IS STORED (agency_notice_systems, migration v98): state, agency, the vendor (a recognised
//   platform's name, else the vendor's registrable domain), the vendor HOST (the link host, e.g. the
//   agency's tenant), the MAIL DOMAIN notices come from, counts and first/last seen dates. Never a
//   message's words, never a name or address of anyone, never a path (a record number lives there).
//   Shared on purpose like the other jurisdiction tables: a fact about the agency.
//
//   WHERE IT COMES FROM: the sender domain or the link host of system notices, NEVER wording. A notice
//   that only SAYS "ePlan" or "portal" seeds nothing (noticeEvidenceOf; the kill switch below is for
//   the test that proves it). Excluded outright: a payment processor's domain, a utility's
//   interconnection host (rule 5: never on an agency row), the agency's own government domain (that is
//   the agency, not a vendor), mail and link-tracking services, personal mail.
//
//   IT IS THE NOTICE SYSTEM, NOT WHERE TO FILE. Nothing that resolves, launches, fills or sends a filing
//   reads this table (noticeSystems.test pins that no other module names it). A host here is never a
//   portal URL, never a filing email, and never makes a filing door usable (owner, 11-10 and 12-03):
//   doors stay person-verified.
//
//   TIERS (hard rule 3: seeded < official < human-verified):
//     seeded   — what the mail shows (5 or more system notices on one vendor site);
//     official — owner, 2026-12-03 ("we can verify them automatically if able", and the two-signal
//                proposal: "If its going to be better for keelix production and accuracy ... do it"):
//                BOTH signals agree, re-checked every time the row is read (noticeSystemStanding):
//                  (1) the agency's notices CONSISTENTLY arrive from that portal's mail domain (5 or
//                      more, at least 80% of its notices on that site, the mail domain on the same
//                      registrable domain as the host), and
//                  (2) Keelix itself read the agency's OWN OFFICIAL page (the one shared predicate,
//                      isOfficialSourceHost) within the last 30 days, and that page links the host or
//                      writes it, the quote taken from the bytes it retrieved (landingTierFor).
//                One signal alone leaves it seeded; mail alone never verifies. Shown "Verified from
//                <page host>, <date>" (officialSourceWords), never as verified by a person;
//     verified — a person's mark (verified_by / verified_at). Never changed by an import: a differing
//                read is an item for a person. A person-verified knowledge row for the agency whose
//                portal is on another site is the same: an item, and nothing seeded over it.
//
//   ITEMS FOR A PERSON (audit_logs, action notice_system.attention): "conflict" (a read differs from a
//   person's row) and "may_have_changed" (a new sender domain or link host for an agency whose system is
//   on file, or the stored system unseen for a year while the agency's other mail continues).
import { createHash } from "node:crypto";
import { isGovernmentHost, isOfficialSourceHost, landingTierFor, officialSourceWords, sourceHostOf } from "../../shared/src/officialSource";
import { registrableDomain } from "../../shared/src/registrableDomain";
import type { AgencyNoticeSystem, NoticeSystemItem } from "../../shared/src/types";
import { agencyNameKey, sameAgencyName } from "./agencyName";
import { addAuditLog } from "./audit";
import type { AppDb } from "./db";
import { politeFetch } from "./hostThrottle";
import { isVerifiedKnowledge } from "./knowledgeBase";
import { logger } from "./logger";
import { officialAuthorityHosts } from "./officialAuthorityHosts";
import { pageLinks } from "./parcelServiceLink";
import { inferPlatform, isRecognizedPlatform } from "./portalPlatformRules";
import { isPermitPlatformUrl, isUtilityPlatformUrl } from "./portalChannel";
import { nowIso } from "./time";

type Row = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v)).trim();

/** A vendor site needs this many system notices for an agency before it is seeded. */
export const MIN_NOTICES = 5;
/** Signal (1): this share of the agency's notices on the site come from the site's mail domain. */
export const MAIL_SHARE_MIN = 0.8;
/** Signal (2) is good for 30 days; then the page is read again before the row counts as official. */
export const CONFIRM_TTL_MS = 30 * 24 * 3600_000;
/** A refused page check is not repeated for a day. */
export const REFUSED_RETRY_MS = 24 * 3600_000;
/** A stored system unseen this long while the agency's other mail continues may have changed. */
export const STALE_AFTER_MS = 365 * 24 * 3600_000;

export const ATTENTION_ACTION = "notice_system.attention";

// ── Domains that are never an agency's notice system ───────────────────────────────────────────
/** Payment processors: they send receipts for an agency, they are not its permit system. */
const PAYMENT_SITES = new Set([
  "paymentus.com", "invoicecloud.com", "invoicecloud.net", "paypal.com", "stripe.com", "squareup.com", "square.com",
  "authorize.net", "govpaynet.com", "govpay.net", "govpay.com", "pointandpay.com", "officialpayments.com", "payit.com",
  "xpress-pay.com", "municipalonlinepayments.com", "nicusa.com", "tylerpayments.com", "paystar.io", "bill.com",
  "intuit.com", "elavon.com", "heartland.us", "heartlandpaymentsystems.com", "chasepaymentech.com", "clover.com",
  "paya.com", "nmi.com", "govolution.com", "velocitypayment.com", "certifiedpayments.net", "payments.gov",
]);
const PAYMENT_HOST = /(?:^|[.-])(?:pay|payments?|epay|paynow|checkout|billpay)(?:[.-]|$)/i;
/** Personal mail, mail services and link-tracking/wrapping hosts: they carry mail, they run nothing. */
const CARRIER_SITES = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "aol.com",
  "icloud.com", "me.com", "comcast.net", "proton.me", "protonmail.com",
  "sendgrid.net", "sendgrid.com", "mailgun.org", "mailgun.net", "amazonses.com", "mandrillapp.com", "mailchimp.com",
  "mcsv.net", "list-manage.com", "constantcontact.com", "rs6.net", "sparkpostmail.com", "postmarkapp.com",
  "mimecast.com", "mimecastprotect.com", "urldefense.com", "urldefense.proofpoint.com", "proofpoint.com",
  "safelinks.protection.outlook.com", "office.com", "microsoft.com", "google.com", "goo.gl", "bit.ly",
  "docusign.net", "docusign.com", "adobesign.com", "dropbox.com", "box.com", "w3.org", "schemas.microsoft.com",
  "facebook.com", "twitter.com", "x.com", "instagram.com", "linkedin.com", "youtube.com",
]);
/** A sender's local part that says the mail was sent by a system, not a person. */
const SYSTEM_SENDER = /^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|noreply[-_.\w]*|notifications?|notify|alerts?|system|automated|auto[-_.]?mailer|mailer|postmaster|permits?[-_.]?(?:system|notifications?)|portal)$/i;
const HOST_SHAPE = /^(?=.{3,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Why a host can never be an agency's notice system ("" when it could be). */
export function excludedHostReason(host: string): string {
  const h = str(host).toLowerCase().replace(/\.$/, "");
  if (!HOST_SHAPE.test(h)) return "not a host name";
  const site = registrableDomain(h);
  if (isGovernmentHost(h)) return "a government host is the agency itself, not a vendor's system";
  if (isUtilityPlatformUrl(`https://${h}/`)) return "a utility's interconnection host never lands on an agency row (rule 5)";
  // A payment processor: a known one, a "pay" label anywhere in the host, or "pay" inside the domain's
  // own name (citypay, paystar, govpaynet): a permit system's domain does not carry it.
  if (PAYMENT_SITES.has(site) || PAYMENT_SITES.has(h) || PAYMENT_HOST.test(h) || /pay/i.test(site.split(".")[0])) return "a payment processor is not the agency's permit system";
  if (CARRIER_SITES.has(site) || CARRIER_SITES.has(h)) return "a mail, link-tracking or social service carries mail, it runs no permit system";
  return "";
}

// ── One message's evidence (pure) ──────────────────────────────────────────────────────────────
export interface NoticeEvidence {
  state: string;
  agency: string;
  /** The vendor's registrable domain: what groups the evidence. */
  site: string;
  /** The link host on that site ("" when the notice carried no link there). */
  host: string;
  /** The sender's domain when it is on that site ("" for link-only evidence). */
  mailDomain: string;
  /** The vendor as read from the host alone (wording only when the evidence rule is off, in a test). */
  vendor: string;
  /** The message's own date (ISO). */
  at: string;
}

export interface NoticeMessage {
  state: string;
  agency: string;
  /** The message's recipients (To / Cc / Delivered-To): the imported mailbox's own domain is never a
   *  vendor's (Helm's review of #541, rule 6). */
  to?: string;
  /** The track the classifier read: a NEM notice is a utility's, never an agency system. */
  workflow?: string;
  from: string;
  /** The decoded body (links are read from it; its words never are). */
  body: string;
  date: string;
}

const EMAIL = /([A-Z0-9._%+-]+)@([A-Z0-9-]+(?:\.[A-Z0-9-]+)+)/i;
const URL_RE = /https?:\/\/[^\s"'<>()\]]+/gi;

/** Every distinct http(s) link host in the body, in the order seen. */
export function linkHostsIn(body: string): string[] {
  const out: string[] = [];
  for (const m of String(body ?? "").matchAll(URL_RE)) {
    const host = sourceHostOf(m[0].replace(/[.,;:]+$/, ""));
    if (host && !out.includes(host)) out.push(host);
  }
  return out;
}

/** The vendor a host names: a recognised platform's label, else the vendor's own domain. */
export function vendorOfHost(host: string): string {
  const label = inferPlatform(`https://${host}/`);
  return isRecognizedPlatform(label) ? label : registrableDomain(host);
}

let evidenceRuleOn = true;
/** TEST ONLY (the issue's kill check): with the rule off, a notice's WORDS may name the vendor, as the
 *  old wording-based reading did. Production never calls this. */
export function _setNoticeEvidenceRuleForTests(on: boolean): void { evidenceRuleOn = on; }

const WORDING_VENDOR = /\b(e-?plans?|projectdox|accela|energov|citizenserve|etrakit|viewpoint|opengov|smartgov|portal)\b/i;

// ── The importer's own domains (Helm's review of #541, rule 6) ──────────────────────────────────
// A filer's or client's own system mails the shared inbox too: notifications@<installer> linking
// app.<installer>, a design firm's noreply. Five such notices about one agency would put a solar
// company's domain into the SHARED table, on every tenant's card, as that agency's notice system. So
// evidence whose sender or link site is one of OURS is dropped before it is counted: every user's and
// client's email addresses and web addresses (any org: dropping more is the safe direction; nothing of
// them is stored), the filing service's own mail settings, and each message's own recipients.
const EMAILISH = /[A-Z0-9._%+-]+@([A-Z0-9-]+(?:\.[A-Z0-9-]+)+)/gi;
const AT_DOMAIN = /(?:^|[\s,;])@([A-Z0-9-]+(?:\.[A-Z0-9-]+)+)/gi;
/** The registrable sites named in a text: email domains, "@domain" entries and http(s) hosts. */
export function sitesNamedIn(text: unknown): string[] {
  const t = str(text);
  const out = new Set<string>();
  for (const m of t.matchAll(EMAILISH)) out.add(registrableDomain(m[1].toLowerCase()));
  for (const m of t.matchAll(AT_DOMAIN)) out.add(registrableDomain(m[1].toLowerCase()));
  for (const m of t.matchAll(URL_RE)) { const h = sourceHostOf(m[0]); if (h) out.add(registrableDomain(h)); }
  for (const m of t.matchAll(/\b(?:www\.)([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)) out.add(registrableDomain(m[1].toLowerCase()));
  return [...out].filter((d) => d.includes("."));
}

/** Every site that is the importer's own or a client's (see above). Read once per import. */
export function ownSitesOf(db: AppDb): Set<string> {
  const out = new Set<string>();
  const add = (v: unknown) => { for (const d of sitesNamedIn(v)) out.add(d); };
  try { for (const r of db.query<Row>("SELECT email FROM users")) add(r.email); } catch { /* no users table in a bare test DB */ }
  // Every text column of every client: contact, business and billing emails, intake senders,
  // partner contacts, any web address on file.
  try { for (const r of db.query<Row>("SELECT * FROM clients")) for (const v of Object.values(r)) if (typeof v === "string" && v) add(v); } catch { /* none */ }
  for (const k of ["SMTP_FROM", "FILING_CONTACT_EMAIL", "EMAIL_IMAP_USER", "GMAIL_ADDRESS"]) add(process.env[k]);
  // A recognised permit or interconnection platform is never one of OUR sites, whatever a client's
  // note names (Helm, #541): marking it ours would drop that vendor's evidence for every agency.
  for (const d of [...out]) if (isPermitPlatformUrl(`https://${d}/`) || isUtilityPlatformUrl(`https://${d}/`)) out.delete(d);
  return out;
}

/** What one notice shows about its agency's system, or null. Sender domain and link hosts only.
 *  `ownSites`: the importer's and its clients' own sites (ownSitesOf); evidence on one is dropped. */
export function noticeEvidenceOf(msg: NoticeMessage, ownSites: ReadonlySet<string> = new Set()): NoticeEvidence | null {
  const state = str(msg.state).toUpperCase();
  const agency = cleanAgency(msg.agency);
  if (!/^[A-Z]{2}$/.test(state) || !agency) return null;
  if (str(msg.workflow).toLowerCase() === "nem") return null;
  const atMs = Date.parse(str(msg.date));
  if (!Number.isFinite(atMs)) return null;
  const at = new Date(atMs).toISOString();
  const m = EMAIL.exec(str(msg.from));
  const local = m ? m[1].toLowerCase() : "";
  const senderDomain = m ? m[2].toLowerCase().replace(/\.$/, "") : "";
  // Ours (a user's, a client's, the filing service's, or this mailbox's own recipients'): never a vendor.
  const own = new Set([...ownSites, ...sitesNamedIn(msg.to)]);
  const links = linkHostsIn(msg.body).filter((h) => !excludedHostReason(h) && !own.has(registrableDomain(h)));
  // A system's own sender: the local part says so, or the domain is a known permit platform's.
  if (senderDomain && own.has(registrableDomain(senderDomain))) return null;
  const senderOk = !!senderDomain && !excludedHostReason(senderDomain)
    && (SYSTEM_SENDER.test(local) || isPermitPlatformUrl(`https://${senderDomain}/`));
  if (senderOk) {
    const site = registrableDomain(senderDomain);
    // The most specific link host on the same site (a tenant label beats the bare vendor domain).
    const onSite = links.filter((h) => registrableDomain(h) === site);
    const host = onSite.find((h) => h !== site && h !== `www.${site}`) ?? onSite[0] ?? "";
    return { state, agency, site, host, mailDomain: senderDomain, vendor: vendorOfHost(host || senderDomain), at };
  }
  // Link-only: a person's mail that links a known permit platform's host.
  const platformLink = links.find((h) => isPermitPlatformUrl(`https://${h}/`));
  if (platformLink) return { state, agency, site: registrableDomain(platformLink), host: platformLink, mailDomain: "", vendor: vendorOfHost(platformLink), at };
  if (!evidenceRuleOn) {
    // THE OLD WAY (kill check only): a vendor word anywhere in the body.
    const w = WORDING_VENDOR.exec(str(msg.body));
    if (w) {
      const word = w[1].toLowerCase();
      return { state, agency, site: `wording:${word}`, host: "", mailDomain: "", vendor: word, at };
    }
  }
  return null;
}

/** An agency name fit for a shared row: no long digit runs (a record or street number), no address
 *  or email marks. "" when it is not one. */
export function cleanAgency(name: unknown): string {
  const a = str(name).replace(/\s+/g, " ");
  if (a.length < 3 || a.length > 120) return "";
  if (/\d{3,}/.test(a) || /[@#]/.test(a)) return "";
  return a;
}

// ── The stored row ─────────────────────────────────────────────────────────────────────────────
interface StoredRow {
  state: string;
  agency: string;
  agencyKey: string;
  site: string;
  vendor: string;
  host: string;
  mailDomain: string;
  noticeCount: number;
  mailCount: number;
  hosts: Record<string, number>;
  mailDomains: Record<string, number>;
  firstSeen: string;
  lastSeen: string;
  verifiedBy: string;
  verifiedAt: string;
  check: PageCheck | null;
}

export interface PageCheck {
  status: "confirmed" | "refused";
  pageUrl: string;
  linkUrl: string;
  quote: string;
  pageSha256: string;
  detail: string;
  checkedAt: string;
  /** The host the check confirmed (the row's host at the time). */
  host: string;
}

const counts = (v: unknown): Record<string, number> => {
  try {
    const o = JSON.parse(str(v) || "{}") as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const [k, n] of Object.entries(o ?? {})) if (HOST_SHAPE.test(k) && Number(n) > 0) out[k] = Math.floor(Number(n));
    return out;
  } catch { return {}; }
};
const topOf = (c: Record<string, number>): string => Object.entries(c).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? "";

function mapRow(r: Row): StoredRow {
  const status = str(r.check_status);
  return {
    state: str(r.state), agency: str(r.agency), agencyKey: str(r.agency_key), site: str(r.site), vendor: str(r.vendor),
    host: str(r.host), mailDomain: str(r.mail_domain), noticeCount: Number(r.notice_count) || 0, mailCount: Number(r.mail_count) || 0,
    hosts: counts(r.hosts_json), mailDomains: counts(r.mail_domains_json), firstSeen: str(r.first_seen), lastSeen: str(r.last_seen),
    verifiedBy: str(r.verified_by), verifiedAt: str(r.verified_at),
    check: status === "confirmed" || status === "refused" ? {
      status, pageUrl: str(r.check_page_url), linkUrl: str(r.check_link_url), quote: str(r.check_quote), pageSha256: str(r.check_page_sha256),
      detail: str(r.check_detail), checkedAt: str(r.checked_at), host: str(r.check_host),
    } : null,
  };
}

function rowsFor(db: AppDb, state: string, agencyKey: string): StoredRow[] {
  return db.query<Row>("SELECT * FROM agency_notice_systems WHERE state = ? AND agency_key = ? ORDER BY notice_count DESC, site", [state, agencyKey]).map(mapRow);
}

/** The system on file for an agency: a person's row first, else the seeded site with the most
 *  notices (at least MIN_NOTICES). */
function currentOf(rows: StoredRow[]): StoredRow | null {
  return rows.find((r) => r.verifiedAt) ?? rows.find((r) => r.noticeCount >= MIN_NOTICES) ?? null;
}

// ── Items for a person ─────────────────────────────────────────────────────────────────────────
function raiseItem(db: AppDb, item: Omit<NoticeSystemItem, "createdAt">): boolean {
  const fingerprint = createHash("sha1").update([item.kind, item.state, item.agency.toLowerCase(), item.site, item.host, item.detail].join("|")).digest("hex");
  const seen = db.get<Row>("SELECT id FROM audit_logs WHERE action = ? AND details LIKE ? LIMIT 1", [ATTENTION_ACTION, `%"fingerprint":"${fingerprint}"%`]);
  if (seen) return false;
  addAuditLog(db, null, "system", "notice system import", ATTENTION_ACTION, { ...item, fingerprint });
  logger.info("notice-systems", `${item.kind}: ${item.agency} (${item.state}) — ${item.detail}`);
  return true;
}

/** Open items for a person, newest first. */
export function listNoticeSystemItems(db: AppDb, limit = 200): NoticeSystemItem[] {
  return db.query<Row>("SELECT details, created_at FROM audit_logs WHERE action = ? ORDER BY created_at DESC LIMIT ?", [ATTENTION_ACTION, limit])
    .map((r) => {
      try {
        const d = JSON.parse(str(r.details)) as Record<string, unknown>;
        return { kind: d.kind === "conflict" ? "conflict" : "may_have_changed", state: str(d.state), agency: str(d.agency), site: str(d.site), host: str(d.host), detail: str(d.detail), createdAt: str(r.created_at) } as NoticeSystemItem;
      } catch { return null; }
    })
    .filter((x): x is NoticeSystemItem => !!x);
}

/** A person-verified knowledge row for the agency whose filing portal is on another site, or "". */
function verifiedKnowledgeSiteFor(db: AppDb, state: string, agency: string): string {
  let rows: Row[] = [];
  try {
    rows = db.query<Row>("SELECT ahj, portal_url, verified_at FROM permit_utility_knowledge WHERE state = ? AND utility = '' AND portal_url != ''", [state]);
  } catch { return ""; }
  for (const r of rows) {
    if (!isVerifiedKnowledge({ verifiedAt: r.verified_at }) || !sameAgencyName(r.ahj, agency)) continue;
    const host = sourceHostOf(str(r.portal_url));
    if (host) return registrableDomain(host);
  }
  return "";
}

// ── Recording an import's evidence ─────────────────────────────────────────────────────────────
export interface NoticeEvidenceResult {
  evidence: number;
  rowsWritten: number;
  items: number;
}

/**
 * Fold one import's evidence into agency_notice_systems. Counts add (the import skips messages it has
 * already read, so a re-import adds nothing). A person-verified row is never written; evidence that
 * differs from it, or from a person-verified knowledge row's portal site, is a conflict item instead.
 */
export function recordNoticeEvidence(db: AppDb, evidence: readonly NoticeEvidence[]): NoticeEvidenceResult {
  const out: NoticeEvidenceResult = { evidence: evidence.length, rowsWritten: 0, items: 0 };
  const byAgency = new Map<string, NoticeEvidence[]>();
  for (const e of evidence) {
    const key = `${e.state}|${agencyNameKey(e.agency) || e.agency.toLowerCase()}`;
    byAgency.set(key, [...(byAgency.get(key) ?? []), e]);
  }
  for (const [key, list] of byAgency) {
    const [state, agencyKey] = [key.slice(0, 2), key.slice(3)];
    const agency = list[0].agency;
    const before = rowsFor(db, state, agencyKey);
    const prior = currentOf(before);
    const sites = new Map<string, NoticeEvidence[]>();
    for (const e of list) sites.set(e.site, [...(sites.get(e.site) ?? []), e]);

    // RULE 3: a person's row is never written. Differing evidence is a conflict for a person.
    const personRow = before.find((r) => r.verifiedAt);
    const personKbSite = personRow ? "" : verifiedKnowledgeSiteFor(db, state, agency);
    const personSite = personRow?.site || personKbSite;
    if (personSite) {
      for (const [site, es] of sites) {
        if (site === personSite || es.length < MIN_NOTICES) continue;
        if (raiseItem(db, { kind: "conflict", state, agency, site, host: es.find((e) => e.host)?.host ?? "", detail: `${es.length} notices come from ${site}, but a person verified ${personSite} for this agency${personRow ? "'s notice system" : "'s portal"}; nothing was changed` })) out.items += 1;
      }
      continue;
    }

    const now = nowIso();
    for (const [site, es] of sites) {
      const old = before.find((r) => r.site === site);
      const hosts = { ...(old?.hosts ?? {}) };
      const mails = { ...(old?.mailDomains ?? {}) };
      const newHosts: string[] = [];
      const newMails: string[] = [];
      for (const e of es) {
        if (e.host) { if (!hosts[e.host] && !newHosts.includes(e.host)) newHosts.push(e.host); hosts[e.host] = (hosts[e.host] ?? 0) + 1; }
        if (e.mailDomain) { if (!mails[e.mailDomain] && !newMails.includes(e.mailDomain)) newMails.push(e.mailDomain); mails[e.mailDomain] = (mails[e.mailDomain] ?? 0) + 1; }
      }
      const dates = es.map((e) => e.at).sort();
      const firstSeen = [old?.firstSeen, dates[0]].filter(Boolean).sort()[0] as string;
      const lastSeen = [old?.lastSeen, dates[dates.length - 1]].filter(Boolean).sort().pop() as string;
      const host = topOf(hosts);
      const mailDomain = topOf(mails);
      const noticeCount = (old?.noticeCount ?? 0) + es.length;
      const mailCount = Object.entries(mails).filter(([d]) => registrableDomain(d) === site).reduce((n, [, c]) => n + c, 0);
      const vendor = vendorOfHost(host || mailDomain || site);
      db.run(
        `INSERT INTO agency_notice_systems
           (state, agency, agency_key, site, vendor, host, mail_domain, notice_count, mail_count, hosts_json, mail_domains_json,
            first_seen, last_seen, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'mail', ?, ?)
         ON CONFLICT(state, agency_key, site) DO UPDATE SET
           vendor = excluded.vendor, host = excluded.host, mail_domain = excluded.mail_domain, notice_count = excluded.notice_count,
           mail_count = excluded.mail_count, hosts_json = excluded.hosts_json, mail_domains_json = excluded.mail_domains_json,
           first_seen = excluded.first_seen, last_seen = excluded.last_seen, updated_at = excluded.updated_at`,
        [state, agency, agencyKey, site, vendor, host, mailDomain, noticeCount, mailCount, JSON.stringify(hosts), JSON.stringify(mails), firstSeen, lastSeen, now, now],
      );
      out.rowsWritten += 1;
      // A NEW SENDER DOMAIN OR LINK HOST for an agency whose system was already on file.
      if (prior && prior.noticeCount >= MIN_NOTICES) {
        const what = prior.site !== site
          ? `notices now also come from ${site} (on file: ${prior.vendor} at ${prior.host || prior.site})`
          : [...newHosts.map((h) => `a new link host ${h}`), ...newMails.map((d) => `a new sender domain ${d}`)].join(", ");
        if (what && raiseItem(db, { kind: "may_have_changed", state, agency, site, host: host, detail: `the notice system may have changed: ${what}` })) out.items += 1;
      }
    }
    // THE STORED SYSTEM UNSEEN FOR A YEAR while this agency's mail continues.
    const after = rowsFor(db, state, agencyKey);
    const current = currentOf(after);
    const newest = list.map((e) => e.at).sort().pop() ?? "";
    if (current && newest && Date.parse(newest) - Date.parse(current.lastSeen) >= STALE_AFTER_MS) {
      if (raiseItem(db, { kind: "may_have_changed", state, agency, site: current.site, host: current.host, detail: `the notice system may have changed: ${current.vendor} last seen ${current.lastSeen.slice(0, 10)}, the agency's mail continues to ${newest.slice(0, 10)}` })) out.items += 1;
    }
  }
  return out;
}

/** A PERSON marks an agency's notice system as theirs to vouch for. The only writer of verified_*. */
export function verifyNoticeSystem(db: AppDb, input: { state: string; agency: string; site: string }, person: string): boolean {
  const who = str(person);
  if (!who) return false;
  const key = [str(input.state).toUpperCase(), agencyNameKey(input.agency) || str(input.agency).toLowerCase(), str(input.site)];
  if (!db.get<Row>("SELECT site FROM agency_notice_systems WHERE state = ? AND agency_key = ? AND site = ?", key)) return false;
  db.run("UPDATE agency_notice_systems SET verified_by = ?, verified_at = ?, updated_at = ? WHERE state = ? AND agency_key = ? AND site = ?", [who, nowIso(), nowIso(), ...key]);
  return true;
}

// ── The two signals, judged when the row is read (pure) ────────────────────────────────────────
/** Signal (1): the agency's notices consistently come from the portal's own mail domain. */
export function mailSignalHolds(r: Pick<StoredRow, "site" | "host" | "mailDomain" | "noticeCount" | "mailCount">): boolean {
  if (r.noticeCount < MIN_NOTICES || r.mailCount < MIN_NOTICES) return false;
  if (r.mailCount / r.noticeCount < MAIL_SHARE_MIN) return false;
  if (!r.mailDomain || excludedHostReason(r.mailDomain) || excludedHostReason(r.host || r.site)) return false;
  return registrableDomain(r.mailDomain) === r.site && (!r.host || registrableDomain(r.host) === r.site);
}

/** Signal (2): a fresh confirmation, from an official page, of THIS row's host. */
export function pageSignalHolds(r: Pick<StoredRow, "host" | "check">, verifiedAuthorityHosts: readonly string[] = [], now = Date.now()): boolean {
  const c = r.check;
  if (!c || c.status !== "confirmed" || !r.host || c.host !== r.host) return false;
  const age = now - Date.parse(c.checkedAt);
  if (!Number.isFinite(age) || age < 0 || age >= CONFIRM_TTL_MS) return false;
  if (!isOfficialSourceHost(c.pageUrl, verifiedAuthorityHosts)) return false;
  // The quote names the host, as a link or as written.
  return !!c.quote && c.quote.toLowerCase().includes(r.host.toLowerCase());
}

export interface NoticeSystemStanding {
  tier: "verified" | "official" | "seeded";
  words: string;
  mailSignal: boolean;
  pageSignal: boolean;
}

export function noticeSystemStanding(r: StoredRow, verifiedAuthorityHosts: readonly string[] = [], now = Date.now()): NoticeSystemStanding {
  const mailSignal = mailSignalHolds(r);
  const pageSignal = pageSignalHolds(r, verifiedAuthorityHosts, now);
  if (r.verifiedAt) return { tier: "verified", words: `Verified by ${r.verifiedBy}, ${r.verifiedAt.slice(0, 10)}`, mailSignal, pageSignal };
  if (mailSignal && pageSignal && r.check) {
    return { tier: "official", words: officialSourceWords(sourceHostOf(r.check.pageUrl), r.check.checkedAt), mailSignal, pageSignal };
  }
  const span = r.firstSeen && r.lastSeen ? `, ${r.firstSeen.slice(0, 4)} to ${r.lastSeen.slice(0, 4)}` : "";
  return { tier: "seeded", words: `Seeded from agency mail (${r.noticeCount} notices${span}); not checked`, mailSignal, pageSignal };
}

/** Every agency's notice system on file (a person's, or seeded with enough notices), with its standing. */
export function listNoticeSystems(db: AppDb, now = Date.now()): AgencyNoticeSystem[] {
  let rows: StoredRow[] = [];
  try { rows = db.query<Row>("SELECT * FROM agency_notice_systems ORDER BY state, agency_key, notice_count DESC").map(mapRow); } catch { return []; }
  const out: AgencyNoticeSystem[] = [];
  const seen = new Set<string>();
  const groups = new Map<string, StoredRow[]>();
  for (const r of rows) groups.set(`${r.state}|${r.agencyKey}`, [...(groups.get(`${r.state}|${r.agencyKey}`) ?? []), r]);
  for (const [k, list] of groups) {
    const r = currentOf(list);
    if (!r || seen.has(k)) continue;
    seen.add(k);
    let authority: string[] = [];
    try { authority = officialAuthorityHosts(db, r.state, r.agency); } catch { authority = []; }
    const s = noticeSystemStanding(r, authority, now);
    out.push({
      state: r.state, agency: r.agency, vendor: r.vendor, host: r.host, mailDomain: r.mailDomain, noticeCount: r.noticeCount,
      firstSeen: r.firstSeen, lastSeen: r.lastSeen, source: "mail", tier: s.tier, words: s.words,
      ...(s.tier === "official" && r.check ? { officialPage: r.check.pageUrl, checkedAt: r.check.checkedAt } : {}),
    });
  }
  return out;
}

// ── Signal (2): reading the agency's own official page ─────────────────────────────────────────
export type NoticePageFetch = (url: string) => Promise<{ status: number; text: string; location?: string }>;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_PAGE_BYTES = 3_000_000;
const MAX_REDIRECTS = 3;

const defaultFetch: NoticePageFetch = async (url) => {
  const res = await politeFetch(url, {
    method: "GET", redirect: "manual",
    headers: { Accept: "text/html", "User-Agent": "Mozilla/5.0 (compatible; jurisdiction-check)" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  }, { feature: "notice-system-check" });
  return { status: res.status, text: (await res.text()).slice(0, MAX_PAGE_BYTES), location: res.headers.get("location") ?? undefined };
};
let fetchForTests: NoticePageFetch | null = null;
/** Tests answer with saved pages. null = the real (throttled) fetch. */
export function setNoticePageFetchForTests(fn: NoticePageFetch | null): void { fetchForTests = fn; }

/** THE DOOR for every request this module makes: https, no credentials or odd port, and the page is
 *  the agency's OWN OFFICIAL page under the one shared predicate. Never the vendor's host. */
export function mayFetchNoticePage(url: string, verifiedAuthorityHosts: readonly string[] = []): boolean {
  const u = str(url);
  if (!/^https:\/\//i.test(u)) return false;
  let p: URL;
  try { p = new URL(u); } catch { return false; }
  if (p.username || p.password || (p.port && p.port !== "443")) return false;
  return isOfficialSourceHost(u, verifiedAuthorityHosts);
}

/** Where on the page the host is linked or written: the page's own bytes, verbatim. */
export function findHostOnPage(html: string, pageUrl: string, host: string): { linkUrl: string; quote: string } | null {
  const h = str(host).toLowerCase();
  if (!h) return null;
  for (const l of pageLinks(html, pageUrl)) {
    if (sourceHostOf(l.url) === h && l.quote.toLowerCase().includes(h)) return { linkUrl: l.url, quote: l.quote };
  }
  // Written in the page's text (outside scripts, styles and comments), word-bounded.
  const content = String(html ?? "")
    .replace(/<!--[\s\S]*?-->/g, (m) => " ".repeat(m.length))
    .replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, (m) => " ".repeat(m.length));
  const esc = h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`(?<![A-Za-z0-9.-])${esc}(?![A-Za-z0-9-])`, "i").exec(content);
  if (!m) return null;
  const from = Math.max(0, m.index - 80);
  return { linkUrl: "", quote: String(html).slice(from, Math.min(String(html).length, m.index + h.length + 40)).trim() };
}

function writeCheck(db: AppDb, state: string, agencyKey: string, site: string, c: PageCheck): void {
  db.run(
    `UPDATE agency_notice_systems SET check_status = ?, check_page_url = ?, check_link_url = ?, check_quote = ?, check_page_sha256 = ?,
       check_detail = ?, check_host = ?, checked_at = ? WHERE state = ? AND agency_key = ? AND site = ?`,
    [c.status, c.pageUrl.slice(0, 1000), c.linkUrl.slice(0, 1000), c.quote.slice(0, 600), c.pageSha256, c.detail.slice(0, 400), c.host, c.checkedAt, state, agencyKey, site],
  );
}

/**
 * READ THE AGENCY'S OWN OFFICIAL PAGE AND LOOK FOR THE ROW'S HOST. Records the outcome on the row
 * (confirmed with its evidence, or refused with the reason). Never throws. Carries nothing of any job:
 * only a public page. A person-verified row is never checked (nothing to raise it to).
 */
export async function checkNoticeSystemPage(
  db: AppDb,
  key: { state: string; agency: string; site: string },
  pageUrl: string,
): Promise<PageCheck | null> {
  const state = str(key.state).toUpperCase();
  const agencyKey = agencyNameKey(key.agency) || str(key.agency).toLowerCase();
  const row = rowsFor(db, state, agencyKey).find((r) => r.site === key.site);
  if (!row || row.verifiedAt) return null;
  const authority = (() => { try { return officialAuthorityHosts(db, state, row.agency); } catch { return [] as string[]; } })();
  const base = { pageUrl: "", linkUrl: "", quote: "", pageSha256: "", host: row.host };
  const refuse = (detail: string, extra: Partial<PageCheck> = {}): PageCheck => {
    const c: PageCheck = { ...base, ...extra, status: "refused", detail, checkedAt: nowIso() };
    try { writeCheck(db, state, agencyKey, row.site, c); } catch { /* best effort */ }
    return c;
  };
  if (!row.host) return refuse("no vendor host on file to look for");
  if (!mayFetchNoticePage(pageUrl, authority)) return refuse(`${sourceHostOf(pageUrl) || "the page"} is not the agency's own official https page`);
  const pageHost = sourceHostOf(pageUrl);
  let url = pageUrl;
  let text = "";
  for (let hop = 0; ; hop++) {
    if (hop > MAX_REDIRECTS) return refuse("the page redirects too many times");
    if (!mayFetchNoticePage(url, authority) || sourceHostOf(url) !== pageHost) return refuse(`the page redirects off ${pageHost}`);
    let res: { status: number; text: string; location?: string };
    try { res = await (fetchForTests ?? defaultFetch)(url); } catch (err) {
      return refuse(`the page did not answer (${(err instanceof Error ? err.message : String(err)).slice(0, 120)})`);
    }
    if (res.status >= 300 && res.status < 400 && res.location) {
      try { url = new URL(res.location, url).toString(); } catch { return refuse("the page redirects to an unreadable address"); }
      continue;
    }
    if (res.status < 200 || res.status >= 300) return refuse(`the page answered HTTP ${res.status}`);
    text = res.text;
    break;
  }
  const pageSha256 = createHash("sha256").update(text).digest("hex");
  const fetchedAt = nowIso();
  const found = findHostOnPage(text, url, row.host);
  if (!found) return refuse(`the page does not link or name ${row.host}`, { pageUrl: url, pageSha256 });
  // The one landing function: official host, a quote naming the value, found in the bytes we read.
  const landing = landingTierFor({ sourceUrl: url, quote: found.quote, value: row.host, fetchedAt, retrievedText: text, verifiedAuthorityHosts: authority });
  if (landing.tier !== "official") return refuse(landing.reasons.join("; "), { pageUrl: url, pageSha256 });
  const c: PageCheck = { ...base, pageUrl: url, linkUrl: found.linkUrl, quote: found.quote, pageSha256, status: "confirmed", detail: "", checkedAt: fetchedAt };
  writeCheck(db, state, agencyKey, row.site, c);
  logger.info("notice-systems", `${row.agency} (${state}): ${pageHost} names ${row.host}`);
  return c;
}

/** The agency's own official pages Keelix already read (its permit-process lookup's cited pages). */
export function officialPagesFor(db: AppDb, state: string, agency: string): string[] {
  let rows: Row[] = [];
  try { rows = db.query<Row>("SELECT ahj, payload_json FROM permit_process_lookups WHERE state = ?", [state]); } catch { return []; }
  const authority = (() => { try { return officialAuthorityHosts(db, state, agency); } catch { return [] as string[]; } })();
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") { if (/^https:\/\//i.test(v) && mayFetchNoticePage(v, authority) && !out.includes(v)) out.push(v); return; }
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v && typeof v === "object") Object.values(v as Record<string, unknown>).forEach(walk);
  };
  for (const r of rows) {
    if (!sameAgencyName(r.ahj, agency)) continue;
    try { walk(JSON.parse(str(r.payload_json) || "{}")); } catch { /* unreadable payload */ }
  }
  return out;
}

/**
 * THE SCHEDULED RE-READ: seeded rows whose mail signal holds and whose page check is missing or due
 * (confirmed older than CONFIRM_TTL_MS, refused older than REFUSED_RETRY_MS), up to `limit` rows, up to
 * three of the agency's official pages each. Returns how many rows were checked and confirmed.
 */
export async function recheckNoticeSystems(db: AppDb, opts: { limit?: number; now?: number } = {}): Promise<{ checked: number; confirmed: number }> {
  const now = opts.now ?? Date.now();
  const limit = Math.max(0, opts.limit ?? 2);
  let rows: StoredRow[] = [];
  try { rows = db.query<Row>("SELECT * FROM agency_notice_systems WHERE verified_at IS NULL OR verified_at = '' ORDER BY notice_count DESC").map(mapRow); } catch { return { checked: 0, confirmed: 0 }; }
  let checked = 0;
  let confirmed = 0;
  for (const r of rows) {
    if (checked >= limit) break;
    if (!r.host || !mailSignalHolds(r)) continue;
    const c = r.check;
    const age = c ? now - Date.parse(c.checkedAt) : Infinity;
    if (c && c.host === r.host && Number.isFinite(age) && age < (c.status === "confirmed" ? CONFIRM_TTL_MS : REFUSED_RETRY_MS)) continue;
    const pages = officialPagesFor(db, r.state, r.agency).slice(0, 3);
    if (!pages.length) continue;
    checked += 1;
    for (const p of pages) {
      const res = await checkNoticeSystemPage(db, r, p);
      if (res?.status === "confirmed") { confirmed += 1; break; }
    }
  }
  return { checked, confirmed };
}
