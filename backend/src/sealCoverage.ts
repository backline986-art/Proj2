// ---------------------------------------------------------------------------
// SEAL COVERAGE, PAGE BY PAGE (#488).
//
// Agencies return sets where some sheets carry the engineer's seal and others do not: "the engineer's
// stamp is missing from PV0.0-S1.1", "the revised pages are missing the engineer's stamp", "all
// electrical sheets need an engineer stamp", "each page of the calculations shall carry the seal,
// signature and date". About 11 of the 85 stamp/engineer train asks are of this shape.
//
// The reading is per page and comes from an IMAGE read of each page's seal block (a seal is an image:
// the text layer showed seal wording on 2 of 2,084 stored plan-set pages), noted by
// planSetImageReads.recordSealPageReads. This module only judges those notes:
//
//   - a page counts as UNSEALED only when its seal box was READ as empty ("empty-box");
//   - a (digital) signature with no visible seal is "signed, no visible seal", never "sealed";
//   - pages with no seal box at all (data sheets, label pages) are listed apart from drawing sheets
//     with an empty box;
//   - an unread page is listed as "not read", never as unsealed, and a set with no notes raises
//     nothing (an unknown must not read as reassurance, and must not read as a defect either).
//
// One finding, city.struct.seal-coverage, a WARNING (reading-quality row in the #510 policy table):
//   - on a set that IS sealed somewhere: the pages whose box was read empty or only signed;
//   - on a set sealed nowhere where the job's path needs stamped engineering: the boxes read empty.
// It says whether the agency's own rule (every sheet, or the engineer's own sheets) is on file. No
// such rule is recorded per agency today, so it says "not on file"; the input is there for when it is
// data. UNIVERSAL: no agency, state or engineer is named here.
// ---------------------------------------------------------------------------
import type { CodeReference, ReviewerFinding } from "../../shared/src/types";
import type { SealPageValue } from "./planSetImageReads";

export const SEAL_COVERAGE_ID = "city.struct.seal-coverage";

/** Which sheets the agency wants sealed, when that is recorded as data. null / undefined = not on file. */
export type AgencySealRule = "every-sheet" | "engineer-sheets";

export interface SealCoverage {
  sealed: number[];
  signedOnly: number[];
  emptyBox: number[];
  noBox: number[];
  unread: number[];
}

/** Sort the per-page notes into what the finding says. Pages 1..pageCount with no note are unread. */
export function sealCoverage(reads: Record<string, SealPageValue>, pageCount?: number): SealCoverage {
  const out: SealCoverage = { sealed: [], signedOnly: [], emptyBox: [], noBox: [], unread: [] };
  const pages = new Set<number>(Object.keys(reads).map(Number).filter((n) => Number.isInteger(n) && n > 0));
  if (pageCount && pageCount > 0) for (let p = 1; p <= pageCount; p++) pages.add(p);
  for (const p of [...pages].sort((a, b) => a - b)) {
    const v = reads[String(p)];
    if (v === "seal+signature" || v === "seal") out.sealed.push(p);
    else if (v === "signature-only") out.signedOnly.push(p);
    else if (v === "empty-box") out.emptyBox.push(p);
    else if (v === "no-box") out.noBox.push(p);
    else out.unread.push(p);
  }
  return out;
}

/** "1-4, 7, 9-11" */
export function pageRanges(pages: number[]): string {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(j > i ? `${sorted[i]}-${sorted[j]}` : String(sorted[i]));
    i = j;
  }
  return parts.join(", ");
}

const sealRef: CodeReference = {
  code: "IRC",
  section: "R106.1",
  title: "Construction documents — prepared by a registered design professional where required",
  adoptionScope: "Residential construction documents; verify the locally adopted edition and the state's engineering board rule on sealing.",
  sourceUrl: "https://codes.iccsafe.org/content/IRC2021P1/chapter-1-scope-and-administration",
  note: "Where the jurisdiction requires a registered design professional, the documents they prepared carry their seal and signature under the state's registration law.",
};

/**
 * The seal-coverage finding, or null. `reads`: planSetImageReads.sealPageReads. `stampRequired`: the
 * job's path needs stamped engineering (permitPath.resolvePermitPath().needsEngineeredDocs).
 */
export function sealCoverageFinding(
  reads: Record<string, SealPageValue>,
  opts: { stampRequired: boolean; pageCount?: number; agencyRule?: AgencySealRule | null } = { stampRequired: false },
): ReviewerFinding | null {
  if (!Object.keys(reads).length) return null;
  const c = sealCoverage(reads, opts.pageCount);
  const sealedSomewhere = c.sealed.length > 0;
  const gaps = c.emptyBox.length + c.signedOnly.length;
  if (!gaps) return null;
  // A set sealed nowhere: only where the path needs the stamp, and only on boxes READ empty or only
  // signed. (The stamped-engineering hold already speaks for a missing sealed letter.)
  if (!sealedSomewhere && !opts.stampRequired) return null;

  const rule = opts.agencyRule === "every-sheet"
    ? "The agency's rule on file: every sheet is sealed."
    : opts.agencyRule === "engineer-sheets"
      ? "The agency's rule on file: the engineer's own sheets are sealed. Confirm whether the pages listed are the engineer's."
      : "Whether this agency wants every sheet sealed or only the engineer's own sheets is not on file; confirm before relying on a partial seal.";
  const lines = [
    sealedSomewhere ? `Seal read on page${c.sealed.length > 1 ? "s" : ""} ${pageRanges(c.sealed)}.` : "No seal was read on any page.",
    c.emptyBox.length ? `Seal box read EMPTY on page${c.emptyBox.length > 1 ? "s" : ""} ${pageRanges(c.emptyBox)}.` : "",
    c.signedOnly.length ? `Signed, no visible seal on page${c.signedOnly.length > 1 ? "s" : ""} ${pageRanges(c.signedOnly)}.` : "",
    c.noBox.length ? `No seal box (data sheets / label pages, listed apart): ${pageRanges(c.noBox)}.` : "",
    c.unread.length ? `Not read (no answer for these pages, so nothing is said about them): ${pageRanges(c.unread)}.` : "",
    rule,
  ].filter(Boolean);
  const listed = pageRanges([...c.emptyBox, ...c.signedOnly]);
  return {
    id: SEAL_COVERAGE_ID,
    severity: "warning",
    category: "structural",
    title: sealedSomewhere
      ? `Engineer's seal read on some sheets, not on page${c.emptyBox.length + c.signedOnly.length > 1 ? "s" : ""} ${listed}`
      : `Engineered path, and the seal boxes read empty or only signed (page${c.emptyBox.length + c.signedOnly.length > 1 ? "s" : ""} ${listed})`,
    message: lines.join(" "),
    cityFeedback: "Documents prepared by the engineer of record shall bear the engineer's seal and signature on each sheet the agency requires; revised sheets are sealed again.",
    designTeamAction: `Have the engineer seal and sign page${c.emptyBox.length + c.signedOnly.length > 1 ? "s" : ""} ${listed} (or confirm the agency accepts the set as sealed), and re-seal any revised sheet.`,
    evidenceNeeded: [`Engineer's seal and signature on page${c.emptyBox.length + c.signedOnly.length > 1 ? "s" : ""} ${listed}`],
    codeReferences: [sealRef],
    installerCallout: true,
  };
}
