// WHICH MAILBOX MESSAGES ARE NOTICES, AND WHERE A NOTICE'S WORDS ARE (#428).
//
// The 2026-12 mailbox re-review found two gaps in the mailbox file import:
//   1. A whole mailbox is mostly not notices (the permit@ box: ~129,000 emails, ~17,500 of them from
//      agencies, permit-software vendors and utilities). Every message used to go to the classifier,
//      and a low-confidence one to the model when enrichment is switched on. The SENDER PREFILTER
//      decides, from the sender's domain alone and before any classification, whether a message can
//      be a notice at all: a government domain, a permit-software vendor's domain, a utility's or an
//      interconnection platform's domain (the ONE host lists rule 5 already keeps), a domain a
//      knowledge row files at, or a domain the operator names. Nothing is named by place here
//      (placeNameGuard): the lists are the shared host predicates, and the rest is data.
//   2. Some agencies send every notice as "Please see attached document."; the reason is only in
//      the PDF. When the newest message is ONLY such a pointer, the attached PDFs' TEXT is read
//      (pdf.js text layer, no OCR, no model) and stands in for the body, so it is classified and
//      redacted exactly as a body is (knowledgeBase.redactEmailText / redactSample).
//
// Pure except pdfAttachmentText (pdf.js over bytes already in memory). No network, no model.

import { isGovernmentHost } from "../../shared/src/officialSource";
import { registrableDomain } from "../../shared/src/registrableDomain";
import { isPermitPlatformHost } from "../../shared/src/permitPlatformHosts";
import { isUtilityPlatformUrl } from "./portalChannel";
import { decodeEncodedWords, mimeAttachments, type MimeHeaders } from "./mimeText";

const EMAIL_DOMAIN = /[A-Z0-9._%+-]+@([A-Z0-9-]+(?:\.[A-Z0-9-]+)+)/gi;

/** The domains of every address in a header value ("Desk <a@x.gov>, b@y.com" -> [x.gov, y.com]). */
export function addressDomains(value: string): string[] {
  const out = new Set<string>();
  for (const m of decodeEncodedWords(String(value || "")).matchAll(EMAIL_DOMAIN)) out.add(m[1].toLowerCase().replace(/\.$/, ""));
  return [...out];
}

export type SenderPrefilter = {
  /** Organisations' domains (registrableDomain) known to take filings or send notices: KB portal hosts + the operator's. */
  knownSites: ReadonlySet<string>;
};

/** Build the prefilter's data: the operator's extra domains and the hosts knowledge rows file at. */
export function buildSenderPrefilter(input: { extraDomains?: readonly string[]; knownHosts?: readonly string[] }): SenderPrefilter {
  const knownSites = new Set<string>();
  for (const raw of [...(input.extraDomains ?? []), ...(input.knownHosts ?? [])]) {
    const host = String(raw || "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^[^@]*@/, "").split(/[/:?#]/)[0].replace(/\.$/, "");
    const site = registrableDomain(host);
    if (site.includes(".")) knownSites.add(site);
  }
  return { knownSites };
}

/** Can mail from this domain be a permit or interconnection notice? (Relevance, not trust: passing
 *  here only lets the message be classified; nothing it says is verified by its sender.) */
export function senderDomainPasses(domain: string, prefilter: SenderPrefilter): boolean {
  const d = String(domain || "").trim().toLowerCase().replace(/\.$/, "");
  if (!d || !d.includes(".")) return false;
  if (isGovernmentHost(d) || isPermitPlatformHost(d) || isUtilityPlatformUrl(`https://${d}/`)) return true;
  return prefilter.knownSites.has(registrableDomain(d));
}

const FORWARDED_SUBJECT = /^\s*(?:\[[^\]]*\]\s*)?(?:fwd?|fw)\s*:/i;
const FORWARDED_FROM_LINE = /^[\s>*]*From:\s*\*?([^\n]{0,200})$/gim;

/**
 * DOES THIS MESSAGE PASS THE SENDER PREFILTER? Its From / Sender / Reply-To / X-Original-From domains, and for a
 * forwarded message ("Fwd: ...") the "From:" lines of the forwarded part (a person forwarding an
 * agency's notice into the shared box). `forwardedBody` is read only when the headers did not pass,
 * so most messages are decided from their headers alone.
 */
export function messagePassesSenderPrefilter(headers: MimeHeaders, prefilter: SenderPrefilter, forwardedBody?: () => string): boolean {
  // A mailing list or group that rewrites From ("'Permit Center' via permits <permits@installer>")
  // keeps the agency's address in Reply-To or X-Original-From.
  const domains = [headers.from, headers.sender, headers["reply-to"], headers["x-original-from"], headers["x-original-sender"]].flatMap((v) => addressDomains(v || ""));
  if (domains.some((d) => senderDomainPasses(d, prefilter))) return true;
  if (!forwardedBody || !FORWARDED_SUBJECT.test(decodeEncodedWords(headers.subject || ""))) return false;
  const text = forwardedBody().slice(0, 8000);
  for (const m of text.matchAll(FORWARDED_FROM_LINE)) {
    if (addressDomains(m[1]).some((d) => senderDomainPasses(d, prefilter))) return true;
  }
  return false;
}

// ── The date window ──────────────────────────────────────────────────────────────────────────────

/** A date-window bound ("2024-01-01", an ISO timestamp) as epoch ms; null when absent or unreadable. */
export function windowBound(value: unknown, endOfDay = false): number | null {
  const s = String(value ?? "").trim();
  if (!s) return null;
  const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(s);
  const ms = Date.parse(dayOnly ? `${s}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z` : s);
  return Number.isFinite(ms) ? ms : null;
}

/** Is a message's Date header inside [since, until]? With no window, always. With a window, a
 *  message whose date cannot be read is outside it (it cannot be shown to be in). */
export function dateInWindow(dateHeader: string, since: number | null, until: number | null): boolean {
  if (since === null && until === null) return true;
  const ms = Date.parse(String(dateHeader || ""));
  if (!Number.isFinite(ms)) return false;
  return (since === null || ms >= since) && (until === null || ms <= until);
}

// ── "Please see attached document." ─────────────────────────────────────────────────────────────

// A sentence that sends the reader to the attachment. Meaning words only.
const ATTACHMENT_POINTER = /\b(?:please\s+)?(?:see|find|refer\s+to|review|view|open|read)\s+(?:the\s+)?(?:attached|enclosed|attachments?)\b|\b(?:is|are)\s+attached\b|\battached\s+(?:is|are|please\s+find|you\s+will\s+find)\b|\bsee\s+(?:the\s+)?attachment/i;
/** Longer than this, the email says something itself and is classified as written. A pointer plus a
 *  system footer ("This email was sent from ...", a public-records disclosure) stays well under it. */
const POINTER_BODY_MAX_WORDS = 120;

/** Is the newest message only a pointer to its attachment (or empty)? */
export function bodyOnlyPointsToAttachment(newestMessage: string): boolean {
  const text = String(newestMessage || "").trim();
  const words = text ? text.split(/\s+/).length : 0;
  if (words === 0) return true;
  return words <= POINTER_BODY_MAX_WORDS && ATTACHMENT_POINTER.test(text);
}

const isPdf = (a: { filename: string; contentType: string }): boolean =>
  a.contentType === "application/pdf" || a.contentType === "application/x-pdf"
  || ((a.contentType === "application/octet-stream" || a.contentType === "binary/octet-stream" || !a.contentType) && /\.pdf$/i.test(a.filename));

/** Limits on what one notice's attachments may cost to read. A notice is a short letter: a PDF
 *  longer than maxPages (a plan set, an application package) is SKIPPED and counted, never cut to
 *  its first pages — a title block or a form's printed words must not be read as the notice. */
export const NOTICE_PDF_LIMITS = { maxCount: 3, maxBytes: 10 * 1024 * 1024, maxPages: 6, maxChars: 12000 } as const;

/**
 * THE TEXT OF A MESSAGE'S ATTACHED PDFs: each PDF's text layer, page by page, line by line (items
 * grouped by baseline, left to right: pdfTables.groupItemsIntoRows). A scan with no text layer reads
 * as "" (no OCR here). Never throws: an unreadable PDF counts as unreadable.
 */
export async function pdfAttachmentText(headers: MimeHeaders, rawBody: string): Promise<{ text: string; pdfs: number; read: number }> {
  let oversize = 0;
  const pdfs = mimeAttachments(headers, rawBody, isPdf, { maxCount: NOTICE_PDF_LIMITS.maxCount, maxBytes: NOTICE_PDF_LIMITS.maxBytes, onSkip: () => { oversize += 1; } });
  if (!pdfs.length) return { text: "", pdfs: oversize, read: 0 };
  // pdf.js is loaded only when a pointer notice actually carries a PDF.
  const { extractPdfTextItems, groupItemsIntoRows } = await import("./pdfTables");
  const texts: string[] = [];
  for (const pdf of pdfs) {
    try {
      const meta = { pageCount: 0 };
      const items = await extractPdfTextItems(new Uint8Array(pdf.bytes), { maxPages: NOTICE_PDF_LIMITS.maxPages, meta });
      if (meta.pageCount > NOTICE_PDF_LIMITS.maxPages) continue; // too long to be a notice: skipped, counted
      const rows = groupItemsIntoRows(items);
      const text = rows.map((r) => r.cells.join(" ")).join("\n").replace(/[ \t]+/g, " ").trim();
      if (text) texts.push(text);
    } catch {
      /* not a readable PDF: left out */
    }
  }
  return { text: texts.join("\n\n").slice(0, NOTICE_PDF_LIMITS.maxChars), pdfs: pdfs.length + oversize, read: texts.length };
}
