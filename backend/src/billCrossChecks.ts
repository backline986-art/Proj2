// ===========================================================================
// THE INTERCONNECTION APPLICATION, CHECKED AGAINST THE CUSTOMER'S BILL — ON THE REVIEW.
//
// Common utility rejections (owner's list, 2026-12-03): "account or meter number mismatch", "service
// address mismatch" and "lessor / authorized agent info missing (TPO / lease)". The approval sheet
// already compared the account number, meter number and service address with the bill's readings, but
// only at the very end, on the sheet; the reviewer gate (and the correction notice built from it) never
// said a word. These are the same comparisons, made ONCE here and read by both: the sheet's rows and
// the gate's findings cannot disagree about the same bill.
//
// Each finding is MEASURED evidence (two readings of one fact that differ), worded as the utility would
// return it. They WARN: which of the two values is right is a person's call, and no check here has
// earned a hold in the strictness table (#510) yet. A missing value is not a mismatch: the core field
// checks (and #511's "waiting on the bill") already speak to that, so nothing is said twice.
//
// RULE 2: an account or meter number appears here only as its last four (maskLast4). Nothing here
// calls a model or logs a value. Names no utility, state or city (keep it universal).
// ===========================================================================
import type { ProjectRecord, ReviewerFinding } from "../../shared/src/types";
import { parseStreetName, parseStreetNumber } from "../../portal-bot/src/addressParse";
import { compactAlnum } from "./normalize";
import { nemTrackDropFor } from "./utilityStorageModes";

const str = (v: unknown): string => (v == null ? "" : String(v).trim());

/** An account / meter number as a person sees it outside the review queue: the last 4 only. A value of
 *  4 characters or fewer is not shown at all — its "last 4" would be the whole number. */
export function maskLast4(value: string | null | undefined): string {
  const compact = String(value ?? "").replace(/[\s\-–—.#/]/g, "");
  if (!compact) return "";
  if (compact.length <= 4) return "on file (too short to mask)";
  return `•••• ${compact.slice(-4)}`;
}

/** The street NUMBER and CORE NAME of a street line, normalised ("925 N Grant St." → 925 / grant). */
export function streetKey(address: string): { number: string; name: string } {
  // A "number" with no digit is not a house number ("Example St" parses its first word): nothing to compare.
  const number = str(parseStreetNumber(address)).toLowerCase();
  return {
    number: /\d/.test(number) ? number : "",
    name: str(parseStreetName(address)).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(),
  };
}

export type Agreement = "match" | "mismatch" | "unknown";

/** Does the job's service address name the same street number and street as the bill's? "unknown"
 *  when either side has no number or no street name to compare (never a guess). */
export function serviceAddressAgreement(projectAddress: string | null | undefined, billAddress: string | null | undefined): Agreement {
  const a = streetKey(str(projectAddress));
  const b = streetKey(str(billAddress));
  if (!a.number || !a.name || !b.number || !b.name) return "unknown";
  return a.number === b.number && a.name === b.name ? "match" : "mismatch";
}

/** Does the number the filing would carry equal the bill's reading? Account numbers compare by their
 *  digits (bills print separators), meter numbers by letters and digits. "unknown" when either is blank. */
export function billNumberAgreement(field: "accountNumber" | "meterNumber", value: string | null | undefined, billReading: string | null | undefined): Agreement {
  const v = str(value);
  const b = str(billReading);
  if (!v || !b) return "unknown";
  const same = field === "accountNumber" ? v.replace(/\D/g, "") === b.replace(/\D/g, "") : compactAlnum(v) === compactAlnum(b);
  return same ? "match" : "mismatch";
}

/** A third-party-owned system: the answer to the per-job ownership question names a lease, a PPA or a
 *  third-party owner. Customer-owned, cash, loan and an unanswered question are not. */
export function isThirdPartyOwned(ownershipModel: string | null | undefined): boolean {
  const t = str(ownershipModel).toLowerCase().replace(/[-_]+/g, " ");
  if (!t) return false;
  if (/\b(customer|host|homeowner|home owner|self|utility customer) owned\b/.test(t)) return false;
  return /\bthird party\b|\blease[d]?\b|\bppa\b|\bpower purchase\b/.test(t);
}

/** Words in the package that show the system owner / its authorized agent is named: a lease or PPA
 *  agreement, the system owner's or lessor's name, or a letter of authorization for an agent. */
const OWNER_DETAILS = /\b(?:lessor|system\s+owner|third[- ]party\s+owner|power\s+purchase\s+agreement|lease\s+agreement|(?:letter|statement)\s+of\s+(?:agency|authori[sz]ation)|authori[sz]ed\s+agent|agent\s+authori[sz]ation)\b/i;

function warning(id: string, title: string, message: string, action: string, evidenceNeeded: string[], excerpt: string): ReviewerFinding {
  return {
    id,
    severity: "warning",
    category: "utility_nem",
    title,
    message,
    cityFeedback: message,
    designTeamAction: action,
    evidenceNeeded,
    codeReferences: [],
    installerCallout: true,
    evidenceStatus: "weak",
    evidenceFound: [{
      kind: "field_value",
      label: title,
      source: "Project record and the customer's utility bill",
      excerpt,
      confidence: "high",
      pageHint: "",
      screenshotPath: "",
      verifier: "rule_engine",
      note: "Two readings of the same fact differ. A person decides which one is right before the utility application is filed.",
    }],
  };
}

/**
 * The bill cross-checks the reviewer gate shows on a job that files an interconnection application.
 * `packageText` is the package's own words (plan set text and document texts), read only for the
 * third-party-owner details.
 */
export function billCrossCheckFindings(project: ProjectRecord, packageText = ""): ReviewerFinding[] {
  const out: ReviewerFinding[] = [];
  // No interconnection application on this job (no utility named, or a person-recorded storage-mode drop
  // took the utility track off): nothing is filed against the bill, so nothing is said about it.
  if (!str(project.utility) || nemTrackDropFor(project)) return out;
  const snap = (project.parserSnapshot || {}) as Record<string, unknown>;

  const billAccount = str(snap.ubAccountNumber);
  if (billNumberAgreement("accountNumber", project.accountNumber, billAccount) === "mismatch") {
    const line = `The application would carry account ${maskLast4(project.accountNumber)}; the utility bill reads ${maskLast4(billAccount)}.`;
    out.push(warning(
      "reviewer.utility.account-differs-from-bill",
      "Utility account number differs from the bill",
      `${line} The utility rejects an application whose account number is not the customer's account.`,
      "Correct the account number to the one printed on the customer's current bill, or confirm the bill on file is the right account.",
      ["Customer's current utility bill"],
      line,
    ));
  }

  const billMeter = str(snap.ubMeterNumber);
  if (billNumberAgreement("meterNumber", project.meterNumber, billMeter) === "mismatch") {
    const line = `The application would carry meter ${maskLast4(project.meterNumber)}; the utility bill reads ${maskLast4(billMeter)}.`;
    out.push(warning(
      "reviewer.utility.meter-differs-from-bill",
      "Meter number differs from the bill",
      `${line} The utility rejects an application whose meter number is not the meter at the service address.`,
      "Correct the meter number to the one on the bill or a current meter photo.",
      ["Customer's current utility bill", "Meter photo"],
      line,
    ));
  }

  const billAddress = str(snap.ubServiceAddress);
  if (serviceAddressAgreement(project.projectAddress, billAddress) === "mismatch") {
    const line = `The job's address is "${str(project.projectAddress)}"; the utility bill's service address reads "${billAddress}".`;
    out.push(warning(
      "reviewer.utility.service-address-differs-from-bill",
      "Service address differs from the bill",
      `${line} The utility rejects an application whose service address is not the bill's.`,
      "Confirm the bill is for this property. If it is, use the bill's service address on the application; if not, get the right bill.",
      ["Customer's current utility bill for this address"],
      line,
    ));
  }

  if (isThirdPartyOwned(project.ownershipModel) && !OWNER_DETAILS.test(packageText)) {
    const line = `Ownership on file: "${str(project.ownershipModel)}". No lessor / system owner, agreement or agent authorization was found in the package.`;
    out.push(warning(
      "reviewer.utility.third-party-owner-details-missing",
      "Third-party owned system: system owner / authorized agent details not found",
      `${line} On a lease, PPA or other third-party-owned system the utility asks for the system owner (lessor) and who is authorized to act for the customer.`,
      "Add the system owner's (lessor's) name and contact, and the customer's signed authorization for the agent, to the interconnection package.",
      ["System owner / lessor details", "Customer's signed agent authorization"],
      line,
    ));
  }
  return out;
}
