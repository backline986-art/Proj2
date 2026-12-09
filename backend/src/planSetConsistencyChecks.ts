// ===========================================================================
// TWO COMMON PERMIT REJECTIONS THE REVIEW DID NOT CATCH (owner's list, 2026-12-03):
//
//   10. "Owner, applicant or address mismatch": the plan set's sheets name a different address than
//       the application. Read here as: the plan text names street addresses, and none of them is the
//       job's (street number + street name, the one comparison billCrossChecks / the approval sheet use).
//       A plan set with no readable address (image-only) says nothing: no reading, no claim.
//   16. "Revision format (clouding, only affected sheets)": a resubmittal whose plan set shows no
//       revision mark at all (no revision number above 0, no delta, no cloud note). Asked only while
//       the job is answering a correction; the first filing has no revision to mark.
//
// Both WARN (owner ruling #510: no cited rule or measured evidence holds a job here; the agency's own
// reviewer would send it back with a comment). Names no place; reads only the job's own fields and the
// package's own words; no model call, nothing logged.
// ===========================================================================
import type { ProjectRecord, ReviewerFinding } from "../../shared/src/types";
import { parseStreetName, parseStreetNumber } from "../../portal-bot/src/addressParse";

const str = (v: unknown): string => (v == null ? "" : String(v).trim());

/** Street suffixes a title block prints. A street line is "<number> [dir] <name…> <suffix>". */
const SUFFIX = "(?:ST|STREET|AVE|AVENUE|RD|ROAD|DR|DRIVE|LN|LANE|CT|COURT|WAY|BLVD|BOULEVARD|PL|PLACE|CIR|CIRCLE|TER|TERRACE|PKWY|PARKWAY|HWY|HIGHWAY|LOOP|TRL|TRAIL)";
const STREET_LINE = new RegExp(`\\b(\\d{1,6}\\s+(?:[NSEW]\\.?\\s+|(?:NORTH|SOUTH|EAST|WEST)\\s+)?(?:[A-Z0-9][A-Za-z0-9'-]*\\s+){1,3}${SUFFIX})\\b\\.?`, "gi");
/** A number that is a measurement or a rating, not a house number ("200 A MAIN", "36 IN"). */
const NOT_A_HOUSE = /^\d+\s+(?:A|AMP|AMPS|V|VOLT|W|KW|IN|INCH|FT|FEET|MM|PSF|MPH|LBS?)\b/i;

function key(address: string): { number: string; name: string } {
  const number = str(parseStreetNumber(address)).toLowerCase();
  return {
    number: /\d/.test(number) ? number : "",
    name: str(parseStreetName(address)).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(),
  };
}

/** The street lines the plan text names, as printed (de-duplicated, at most 6). */
export function planStreetLines(text: string): string[] {
  const out: string[] = [];
  for (const m of str(text).matchAll(STREET_LINE)) {
    const line = m[1].replace(/\s+/g, " ").trim();
    if (NOT_A_HOUSE.test(line)) continue;
    if (!out.some((x) => x.toLowerCase() === line.toLowerCase())) out.push(line);
    if (out.length >= 6) break;
  }
  return out;
}

/** "match" when one of the plan's street lines is the job's; "mismatch" when the plan names street lines
 *  and none is; "unknown" when the plan names none or the job's address has no number and street. */
export function planAddressAgreement(projectAddress: string, planText: string): { agreement: "match" | "mismatch" | "unknown"; lines: string[] } {
  const job = key(str(projectAddress));
  const lines = planStreetLines(planText);
  if (!job.number || !job.name || !lines.length) return { agreement: "unknown", lines };
  const first = job.name.split(" ")[0];
  const same = lines.some((l) => {
    const k = key(l);
    return k.number === job.number && (k.name === job.name || k.name.split(" ").includes(first));
  })
    // A title block that prints the job's street with no suffix ("925 N EXAMPLE") still names it: the
    // job's number followed closely by its street word anywhere in the text is the job's address.
    || new RegExp(`\\b${job.number.replace(/[^0-9a-z]/g, "")}\\b[^\\n]{0,12}?\\b${first.replace(/[^0-9a-z]/g, "")}\\b`, "i").test(str(planText));
  return { agreement: same ? "match" : "mismatch", lines };
}

/** The job is answering a correction (its revised package is what goes back). */
const ANSWERING_CORRECTION = new Set(["correction_received", "correction_triaged", "waiting_on_designer", "ready_to_resubmit", "awaiting_human_resubmit"]);
export function isAnsweringCorrection(project: Pick<ProjectRecord, "status">): boolean {
  return ANSWERING_CORRECTION.has(str(project.status));
}

/** A revision mark: a revision number above 0, a delta, a cloud note, "revised per comments". */
const REVISION_MARK = /\bREV(?:ISION)?\.?\s*(?:#|NO\.?)?\s*(?:[1-9]\d?|[B-Z])\b|[Δ△]\s*\d|\bDELTA\s*\d|\bclouded?\b|\brevision\s+cloud|\brevised\s+(?:per|to\s+address|for)\b|\bresponse\s+to\s+(?:plan\s+review\s+)?comments\b/i;

export function showsRevisionMark(text: string): boolean {
  return REVISION_MARK.test(str(text));
}

function warning(id: string, title: string, message: string, action: string, excerpt: string): ReviewerFinding {
  return {
    id, severity: "warning", category: "plan_set", title, message,
    cityFeedback: message, designTeamAction: action, evidenceNeeded: [], codeReferences: [], installerCallout: true,
    evidenceStatus: "weak",
    evidenceFound: [{
      kind: "field_value", label: title, source: "Plan set text", excerpt, confidence: "medium",
      pageHint: "Plan set", screenshotPath: "", verifier: "rule_engine",
      note: "Read from the plan set's own words. A person checks the sheet.",
    }],
  };
}

/** The gate's findings for both checks. `planText` = the plan set's text (the documents' texts with it). */
export function planSetConsistencyFindings(project: ProjectRecord, planText: string): ReviewerFinding[] {
  const out: ReviewerFinding[] = [];
  const address = planAddressAgreement(project.projectAddress, planText);
  if (address.agreement === "mismatch") {
    const shown = address.lines.slice(0, 3).map((l) => `"${l}"`).join(", ");
    out.push(warning(
      "reviewer.plan.address-differs",
      "Plan set's address differs from the application",
      `The plan set names ${shown}, and none of them is the job's address "${str(project.projectAddress)}". Agencies reject a plan set whose title block names another property.`,
      "Correct the address on the plan set's title block (every sheet), or correct the job's address if the plan set is right.",
      `Plan set street lines: ${shown}`,
    ));
  }
  if (isAnsweringCorrection(project) && str(planText).length >= 200 && !showsRevisionMark(planText)) {
    out.push(warning(
      "reviewer.plan.revision-unmarked",
      "Revised plan set shows no revision marks",
      "This job is answering a correction, and the plan set shows no revision mark (no revision number above 0, no delta, no cloud). Agencies return resubmittals whose changes are not clouded and listed in the revision block.",
      "Cloud each change, add a delta and a revision-block entry on every revised sheet, and resubmit only the affected sheets where the agency asks for that. A revised structural sheet needs the engineer's seal again.",
      "No revision mark found in the plan set's text.",
    ));
  }
  return out;
}
