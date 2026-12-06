// WHAT THE STRUCTURE-TYPE FIELDS SAY — the settled half of "which structure carries the array".
//
// codeReviewRules.structureType is the one predicate the rules read. Its first step is the FIELDS: the
// operator's intake answer (structureTypeOverride, written only by the dashboard) and the parser's own
// structure-type fields. A field that names a manufactured / mobile home, or a site-built house, is a
// STATEMENT and decides the question; only without one does structureType fall back to reading the
// package text, which can only suggest.
//
// It lives here, apart from codeReviewRules, because the permit-path resolver must read the same
// statement (#487: a stated manufactured home takes the job off the prescriptive path, and the path,
// the required documents and the seal check all follow the resolver). permitPath.ts cannot import
// codeReviewRules (which imports it), so the field step is the one piece both import. One reading, two
// readers: they cannot disagree about what the fields say.
import type { ProjectRecord, StructureTypeFact } from "../../shared/src/types";
import { PARSED_FIELDS_SOURCE } from "./designCriteria";

// THE STRUCTURE-TYPE FIELDS, in precedence order. The operator's intake answer always wins; then the
// parser's own structureType; then the other names a structure-type field has carried. A short value
// is the answer itself.
export const INTAKE_STRUCTURE_FIELD = "structureTypeOverride";
export const STRUCTURE_TYPE_FIELDS = [INTAKE_STRUCTURE_FIELD, "structureType", "buildingType", "dwellingType", "homeType"];
const STRUCTURE_FIELD_MANUFACTURED = /^\s*(?:MH|HUD|manufactured|mobile|manufactured\s*[/-]?\s*mobile)(?:[-_\s]*(?:home|dwelling|housing))?\s*$/i;
const STRUCTURE_FIELD_SITE_BUILT = /^\s*(?:site|stick)[-_\s]?built(?:\s+(?:home|house|dwelling))?\s*$/i;
export const INTAKE_STRUCTURE_SOURCE = "Intake: structure type (operator)";

export interface StructureFieldReading {
  /** The first field that states a structure (manufactured or site-built), or null. */
  stated: StructureTypeFact | null;
  /** Field values that name something else ("single-family dwelling, 2 stories"): text for the
   *  package-text reader to weigh, never a statement on their own. */
  otherValues: string[];
}

function field(project: Pick<ProjectRecord, "parserSnapshot">, key: string): string {
  const value = (project.parserSnapshot || {})[key];
  return typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
}

/** What the structure-type fields state, in precedence order. */
export function readStructureFields(project: Pick<ProjectRecord, "parserSnapshot">): StructureFieldReading {
  const otherValues: string[] = [];
  for (const key of STRUCTURE_TYPE_FIELDS) {
    const value = field(project, key);
    if (!value || /^\s*(?:unknown|not\s+sure|n\/a)\s*$/i.test(value)) continue;
    const source = key === INTAKE_STRUCTURE_FIELD ? INTAKE_STRUCTURE_SOURCE : PARSED_FIELDS_SOURCE;
    const excerpt = `${key}: ${value}`.slice(0, 80);
    if (STRUCTURE_FIELD_MANUFACTURED.test(value)) return { stated: { kind: "manufactured_home", basis: "stated", source, excerpt }, otherValues };
    // A STATED site-built answer is the answer: text inference does not override a human's (or the
    // parser's explicit) statement about the house.
    if (STRUCTURE_FIELD_SITE_BUILT.test(value)) return { stated: { kind: "site_built", basis: "stated", source, excerpt }, otherValues };
    otherValues.push(value);
  }
  return { stated: null, otherValues };
}
