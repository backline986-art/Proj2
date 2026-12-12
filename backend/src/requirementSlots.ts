// ---------------------------------------------------------------------------
// WHICH DOCUMENT SLOT A REQUIREMENT'S PROSE NAMES — and which permit filing it belongs to.
//
// ONE vocabulary for "a line of a required-documents list -> the slot that would hold it": the
// job's own required list (requiredDocuments.requiredListCheck, docs.complete) maps each item with
// it, and the packet's issuing-agency list (applicationDocsAgency.agencyListReplacesLine) asks it
// which base lines an agency's own applications replace. A LEAF module (no imports) so both
// applicationDocs and requiredDocuments can read it without an import cycle (requiredDocuments
// imports applicationDocs). Moved here from requiredDocuments, which re-exports requirementSlots.
// Its one import is the shared one-line regex (shared/src/sldSlotLabel, itself import-free), so it
// stays a leaf as far as backend import cycles go.
// ---------------------------------------------------------------------------
import { SLD_SLOT_LABEL } from "../../shared/src/sldSlotLabel";

/** A requirement's prose -> the slot(s) that would hold it. Ordered specific-first; "" = none. */
const REQUIREMENT_SLOT_PATTERNS: Array<{ re: RegExp; docTypes: string[] }> = [
  { re: /electrical[\w\s/&()-]{0,40}application|renewable\s*energy[\w\s/&()-]{0,20}electrical|wires\s+(department\s+)?(permit\s+)?application/i, docTypes: ["electrical_application"] },
  { re: /(building|structural)\s*(permit\s*)?application|solar application|building permit application/i, docTypes: ["building_application", "permit_application"] },
  { re: /checklist|worksheet|eligibilit/i, docTypes: ["solar_checklist", "pv_worksheet"] },
  { re: /(permit|completed|signed)\s*application|application\s*(form|packet)|^application\b/i, docTypes: ["permit_application", "building_application"] },
  { re: /stamp|sealed|seal\b|engineer(ing|'s|ed)?\s+letter|structural\s+(letter|calc|analysis|certification|engineering)|pe\s+letter|letter\s+(stamped|from)\s+(by\s+)?an?\s+engineer/i, docTypes: ["structural_letter", "stamped_plans", "engineering_letter"] },
  { re: /site\s*plan|plot\s*plan|roof\s*plan|site\/roof|fire\s*(access\s*)?pathway\s*plan|roof\s*layout/i, docTypes: ["site_plan"] },
  // The one-line: the SAME regex the portal-side UPLOAD_LABEL_PATTERNS sld row uses (shared
  // sldSlotLabel) - electrical wording only, so "Mounting Schematic" is never the one-line.
  { re: SLD_SLOT_LABEL, docTypes: ["sld"] },
  { re: /inverter\s*(spec|data|cut|sheet)|micro-?inverter\s*(spec|data|sheet)/i, docTypes: ["inverter_spec"] },
  { re: /module\s*(spec|data|cut|sheet)|panel\s*(spec|data|cut)\s*sheet|spec(ification)?\s*sheets?|data\s*sheets?|cut\s*sheets?|equipment\s+spec/i, docTypes: ["module_spec"] },
  { re: /label|placard/i, docTypes: ["labels"] },
  { re: /utility\s+bill|electric\s+bill|power\s+bill/i, docTypes: ["utility_bill"] },
  // The installer's bid / proposal for the job (#140: iWorQ's required "Bid" slot). Its own slot —
  // never the generated bid_sheet worksheet, which is a sheet to transcribe FROM, not the bid.
  { re: /\bbids?\b/i, docTypes: ["bid"] },
  { re: /meter\s+photo|photo\s+of\s+(the\s+)?meter/i, docTypes: ["meter_photo"] },
  { re: /plan\s*set|construction\s+(documents|drawings|plans)|\bplans\b|drawings|full\s+set|set\s+of\s+plans|structural\s+plans/i, docTypes: ["plan_set", "combined_plan_set", "full_plan_set"] },
];

/** The slot(s) a requirement's prose would be held in — [] when this product holds no such slot. */
export function requirementSlots(text: string): string[] {
  const t = String(text || "").trim();
  if (!t) return [];
  const hit = REQUIREMENT_SLOT_PATTERNS.find((p) => p.re.test(t));
  return hit ? hit.docTypes : [];
}

// ---------------------------------------------------------------------------
// A REQUIRED UPLOAD THE PORTAL'S OWN FORM DEMANDED (#140). When a learn meets a required file slot
// it holds no document for (City of Star's iWorQ "Bid"), the slot is written into the AHJ's shared
// required-documents list as ONE line in THIS format, so the next job at that AHJ is stopped at
// staging naming the document instead of reaching the portal and failing there. The writer
// (knowledgeBase.learnPortalRequiredUploads) and the reader (requiredDocuments.portalRequiredUploadItems)
// both go through these two functions; nothing else parses the line.
//   "Required upload on the permit portal [structural]: Bid"
// The bracket is the permit discipline the learn filed under (recipeDisciplineForTrack; none = any).
// ---------------------------------------------------------------------------
const PORTAL_REQUIRED_UPLOAD = /^Required upload on the permit portal(?: \[(structural|electrical|combo)\])?: (.+)$/;

export function portalRequiredUploadLine(label: string, discipline: string): string {
  const d = ["structural", "electrical", "combo"].includes(discipline) ? ` [${discipline}]` : "";
  return `Required upload on the permit portal${d}: ${String(label || "").replace(/\s+/g, " ").trim()}`;
}

/** The slot label and discipline of a portal-required-upload line; null for any other line. */
export function parsePortalRequiredUpload(line: string): { label: string; discipline: string } | null {
  const m = PORTAL_REQUIRED_UPLOAD.exec(String(line || "").trim());
  return m && m[2].trim() ? { label: m[2].trim(), discipline: m[1] || "" } : null;
}

export type RequirementTrack = "building" | "electrical" | "checklist";

/** A line that IS a permit's application, entered in the portal instead of attached ("Residential/
 *  Commercial Structural Solar PV portal entry", "PAC Portal Solar Array application fields"). */
const PORTAL_ENTRY_LINE = /portal\s+entry|application\s+fields|entered\s+in\s+the\s+portal/i;

/**
 * Which filing a requirement line belongs to: a permit TRACK's application (building / electrical),
 * the solar checklist / worksheet, or none (the plan set, specs, stamps, a fee receipt). Read off
 * requirementSlots; a portal-entry line is its track's application (electrical when it says so,
 * else the building-side one).
 */
export function requirementTrack(text: string): RequirementTrack | null {
  const slots = requirementSlots(text);
  if (slots.includes("electrical_application")) return "electrical";
  if (slots.includes("building_application") || slots.includes("permit_application")) return "building";
  if (slots.includes("solar_checklist")) return "checklist";
  if (PORTAL_ENTRY_LINE.test(String(text || ""))) return /electric|renewable\s*energy/i.test(String(text)) ? "electrical" : "building";
  return null;
}
