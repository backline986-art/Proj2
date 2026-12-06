// ---------------------------------------------------------------------------
// Permit path resolver — prescriptive vs engineered (non-prescriptive).
//
// This is the single most consequential routing decision on an Oregon (and most
// western-state) residential rooftop solar permit. The AHJ publishes TWO solar
// applications and you upload exactly ONE:
//
//   - PRESCRIPTIVE application  → the project meets the prescriptive code, NO plan
//     review, REDUCED permit fee. Upload only when the structural screen passes.
//   - STRUCTURAL (engineered) application → the project does NOT meet prescriptive
//     code, WILL require plan review, FULL structural fees, and a PE-stamped plan
//     set + structural engineering letter/calcs must be attached.
//
//   "Please upload only the application that pertains to your project — DO NOT
//    upload both." (City of Keizer / Marion County guidance.)
//
// We deduce the path from the parsed structural data + stamp recommendation, let
// the operator override it from the UI, and feed the result into doc generation
// (which application to build) and the reviewer (what engineered docs to collect).
// ---------------------------------------------------------------------------

import type { PrescriptiveLimits, ProjectRecord } from "../../shared/src/types";
import { assumedRoofLayersNote, classifyRoofCovering, roofingRowAgainst } from "./roofCovering";
import { engineeredGroundMount, isGroundMount } from "./mountKind";
import { readStructureFields } from "./structureTypeField";
import { readBallastedRacking } from "./ballastRacking";
import { describeSnowLabelIssue, planSheets, readSnowLabels } from "./planAttachmentRead";
import { usStateCode } from "./usState";
import { criteriaDefaultLimits, permitPathRecordFor, splitScreenNames, statewidePathRecords, type JurisdictionPermitPathRecord } from "./jurisdictionPermitPaths";

export type PermitPath = "prescriptive" | "engineered" | "unknown";

export interface PermitPathResolution {
  path: PermitPath;
  /** Where the decision came from — an explicit operator choice always wins. */
  source: "operator" | "parser" | "structural-screen" | "default";
  /** STANDARD STRUCTURAL REVIEW: OUTSIDE Oregon, where the jurisdiction has no prescriptive
   *  rooftop-PV path on file (researched false, or never researched). There is no
   *  prescriptive-vs-engineered CHOICE to confirm there — the one application is the standard
   *  structural (building) review — so the path is "engineered" for routing (which application,
   *  which fee rows) but it does NOT by itself demand a PE stamp: the jurisdiction's own stamp
   *  rule decides that (resolveStampRequirement steps 2-3). A flag beside `source` (which stays
   *  "structural-screen") because the source union is mirrored in shared/src/types.ts. */
  standardReview: boolean;
  /** Human-readable reasons, surfaced in the docs + reviewer so the call is auditable. */
  basis: string[];
  /** True when the path is engineered → stamped plans + structural letter are required. */
  needsEngineeredDocs: boolean;
  /** The documents an engineered submittal must include (client/engineer-provided). */
  requiredEngineeredDocs: string[];
  /** SETTLED DESIGN FACTS that put the roof design outside the prescriptive provisions (#487;
   *  designOffPrescriptiveReasons), when they decided the engineered verdict. ABSENT otherwise, so a
   *  resolution with no design reason is byte-identical to before (jurisdictionPermitPaths pins it). */
  designReasons?: string[];
  /** The engineered verdict rests ONLY on designReasons (no operator / plan-set / numeric-screen
   *  reason beside them). resolveStampRequirement then makes the sealed letter an ADVISORY: the
   *  design needs engineering, but no cited rule of this jurisdiction holds the job for it (#510).
   *  Present only with designReasons. */
  engineeredByDesignOnly?: boolean;
}

/** EVERYTHING resolvePermitPath reads is the parser snapshot — see `snap`/`num`
 *  below, which are its only accessors. Stated as a type rather than left
 *  implicit because callers already rely on it: ahjForms.permitPathForProject
 *  casts a bare `{ parserSnapshot }` through `as ProjectRecord` to call this, and
 *  feeSchedules.ts asks the same question from a Pick that carries no more than
 *  this. Widening the parameter is safe for every existing caller (a full
 *  ProjectRecord still satisfies it) and removes the need for the next one to
 *  lie to the compiler. */
/** STATE IS REQUIRED, NOT OPTIONAL. The screen below is Oregon's, and for most of this
 *  project's life every project was in Oregon, so the resolver never needed to ask. An
 *  audit of multi-state readiness (2026-09-22) found the consequence: a Columbus, Ohio
 *  roof measured against Oregon's ORSC limits came back "prescriptive — meets
 *  prescriptive code, no plan review, reduced fee", and nothing in the chain had ever
 *  consulted Ohio. The fix has to be a WIDER INPUT rather than a conditional, because
 *  state was not reachable from inside this function at all.
 *
 *  Required, never an optional trailing field: CLAUDE.md's rule for the org filter
 *  applies with the same force here — an optional state fails open the moment a caller
 *  forgets it, and failing open here means Oregon's rules quietly judging Florida. */
export type PermitPathInputs = Pick<ProjectRecord, "parserSnapshot" | "state"> & Partial<Pick<ProjectRecord, "ahj">>;

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
}

// The state normaliser (usStateCode) lives in usState.ts; re-exported here for every existing import.
export { usStateCode };

function snap(project: PermitPathInputs, key: string): string {
  return clean((project.parserSnapshot || {})[key]);
}

function num(project: PermitPathInputs, key: string): number | null {
  const raw = snap(project, key).replace(/[^0-9.\-]/g, "");
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * Documents an engineered (non-prescriptive) submittal must carry. These are
 * provided by the installer / engineer (the autopilot does not produce a wet
 * stamp) — the reviewer collects them and flags any that aren't already uploaded.
 */
export const ENGINEERED_REQUIRED_DOCS = [
  "PE-stamped structural plan set (wet/digital stamp on the structural sheets)",
  "Structural engineering letter or stamped calculations (PE-sealed)",
];

// ---------------------------------------------------------------------------
// IS A SEALED STRUCTURAL DOCUMENT ACTUALLY IN HAND?
//
// Twice now, a sentence stating that a sealed document is ABSENT has been counted
// as proof that it is PRESENT:
//
//   Coos Bay 187-26-000309-STR (Emery Placeholder, 5050 Placeholder Blvd) — filed, then sent
//   to plan review for stamps. The parser had already written:
//     "No PE stamp/seal shown (title block 'Signature with Seal' is blank); AHJ
//      may require stamped structural for 2x4 @16" rafters"
//   The old rule matched "stamped" and its negative guard wanted "no stamp"
//   ADJACENT. "PE" sat between them. Fixed in 8c6f6a8 by a DENIES_A_SEAL list.
//
//   Portland 26-012345-000-00-RS (Jane Example, 100 SE Example St) — same defect,
//   different words, straight through that list:
//     "Vector Structural Engineering review block with signature/seal area shown
//      (VSE Project U4703-1659-261) referencing a separate structural letter; the
//      letter itself was not supplied — submit the sealed letter with the permit"
//   DENIES_A_SEAL enumerated "not stamped / not sealed / not signed" and had no
//   pattern for "not supplied". So the packet printed the all-clear on a letter
//   its own parse says nobody ever sent.
//
// A LIST OF WAYS TO SAY "ABSENT" CANNOT BE FINISHED. "not supplied", "not
// provided", "was never included", "we do not have it", "still outstanding" — the
// PREDICATE side of English is open-class and a keyword list will keep losing to
// it. NEGATION ITSELF is closed-class: roughly twenty words carry it, and they are
// listed below in full. So this reads the negators, not the predicates, and binds
// each one to its own CLAUSE — which is the other half of the 8c6f6a8 bug, where
// "no" and "stamp" had to sit within 24 characters of each other to count.
//
// FIVE RULES, all of them defaulting to NOT SATISFIED:
//   1. Clause scope. Split on sentence AND clause punctuation, so a negator is
//      weighed against the artifact in its own clause and nothing else.
//   2. A denial anywhere outranks every affirmative everywhere. A sentence that
//      denies a seal almost always ALSO contains "stamped", because it goes on to
//      say a stamped structural may be required; any rule that weighs the two
//      loses to its own subject matter. This is also the honest answer when text
//      both mentions a seal and disclaims it.
//   3. Hedged, conditional or imperative language is not evidence. "submit the
//      sealed letter with the permit" is an instruction about the future.
//   4. Naming the BOX is not naming the MARK. "signature/seal area shown" says a
//      title-block region exists, which every title block has.
//   5. A MENTION IS NOT AN ASSERTION. The clause must actually say the document is
//      in hand. "referencing a separate structural letter" names one without
//      claiming anyone has it, and so did not survive Portland.
//
// THE SAFETY PROPERTY, and the reason the two lists below are built differently:
// negators are closed-class, so NEGATOR can be exhaustive; presence predicates are
// open-class, so ASSERTS_PRESENCE cannot be. That is fine HERE and only here,
// because a gap in EITHER list now lands on "not satisfied" — an unrecognised
// denial no longer counts as proof, and an unrecognised affirmation blocks. The
// old code had this exactly inverted: a gap in its negative list produced
// "satisfied", which is how two permits went out the door.
//
// REGEX LITERALS, not strings joined into a RegExp: "\b" inside a JS string
// literal is a BACKSPACE character, and this module shipped exactly that bug once.
// ---------------------------------------------------------------------------

/** Sentence and clause boundaries. Commas and colons count, because the parser's
 *  own specified phrasing for a genuine letter (llm.ts) is
 *  "PE-sealed structural letter provided: existing framing adequate, no upgrades
 *  required." — one blob-wide read of that sees "no" and refuses a real seal. */
const CLAUSE_BREAK = /[\n;:,()\[\]|"]|—|–|\.(?=\s|$)|\bbut\b|\bhowever\b|\balthough\b/i;

/** The ARTIFACTS whose presence or absence this question is about. Deliberately
 *  nouns for the document/mark only — never "engineer" or "PE" on their own,
 *  because plan-set boilerplate ("do not scale without written approval of the
 *  engineer") would then read as a denial on every project. */
const SEAL_ARTIFACT = /\b(?:wet[-\s]?stamps?|stamps?|stamped|stamping|seals?|sealed|sealing|signatures?|signed|unstamped|unsealed|unsigned)\b|\b(?:structural|engineering|sealed|stamped|pe|se)[\s-]*letters?\b|\bletter\b|\bengineer\s+of\s+record\b/i;

/** NEGATION IS A CLOSED CLASS — this is the whole list, and it does not grow with
 *  the verbs people choose. "not supplied", "not provided", "never included" and
 *  every future phrasing are all caught by "not"/"never" alone. */
const NEGATOR = /\b(?:no|not|non|never|none|neither|nor|without|lacks?|lacking|lacked|absent|absence|missing|blank|empty|omits?|omitted|omitting|unavailable|illegible|unreadable|pending|tbd|awaits?|awaiting)\b|n't\b|\bun(?:stamped|sealed|signed|executed|certified|available)\b/i;

/** Conditional / prospective / imperative — a statement about what SHOULD happen,
 *  not a report of what is in hand. Past participles are deliberately excluded:
 *  "provide" is a hedge, "provided" is a fact, and \b keeps them apart. */
const HEDGED = /\b(?:may|might|could|should|would|will|shall|if|whether|unless|prior|before|needs?|needed|requires?|required|recommend\w*|pending|tbd|assume\w*)\b|\b(?:submit|provide|supply|obtain|upload|attach|furnish|secure|request)\b/i;

/** The container, not its contents: "signature/seal area", "stamp block". */
const CONTAINER_ONLY = /\b(?:stamps?|seals?|signatures?)[\s\/-]*(?:\w+[\s\/-]*)?(?:areas?|blocks?|box(?:es)?|fields?|spaces?|placeholders?)\b/i;

/** The clause has to CLAIM the document is in hand, not merely name it. Open-class
 *  and therefore incomplete on purpose — every phrasing this misses blocks. */
const ASSERTS_PRESENCE = /\b(?:present|presents|provided|supplied|included|attached|affixed|applied|shown|executed|received|furnished|issued|bears?|carries|carrying|contains?|includes?)\b|\bon\s+file\b|\bin\s+hand\b|\b(?:sealed|stamped|signed)\s+by\b|\b(?:is|are|was|were)\s+(?:\w+\s+){0,3}?(?:stamped|sealed|signed)\b/i;

/** "No. 12345" / "No 4" is the abbreviation for NUMBER — a licence number sits
 *  next to a real seal ("Sealed by Jane Roe, PE, Oregon No. 12345"), so reading it
 *  as a negator would refuse the genuine article. */
function withoutNumberAbbreviation(clause: string): string {
  return clause.replace(/\bno\.?\s*(?=[#\d])/gi, " number ");
}

/**
 * Does the parsed evidence show a stamped structural plan / engineering letter is
 * already in hand?
 *
 * TWO TIERS, and the asymmetry runs in the SAFE direction:
 *
 *   ASSESSED text — the parser's own findings about the documents — may assert
 *   that a seal is present, and may deny it.
 *
 *   RAW EXTRACTED text — the literal characters pulled out of the uploaded plan
 *   set — may only DENY. It cannot assert, because an empty title block prints
 *   the words "SIGNATURE WITH SEAL" exactly like a signed one does. Measured on
 *   the live database: reading raw plan text in the positive direction flipped
 *   two projects (50030 SE Testing Way, 520 Example St NE) to "stamped" on that
 *   boilerplate alone, with no seal anywhere in either set. An extracted string is
 *   not an assessment, and a label is not a signature.
 *
 * A project whose sealed letter is a real FILE does not come through here at all —
 * requiredDocuments satisfies it from stamped_plans / engineering_letter /
 * structural_letter uploads before it ever asks this question.
 */
export function hasStampedStructuralEvidence(project: PermitPathInputs): boolean {
  // structuralCalcText is the key the parser actually emits (the narrative
  // structural blob), and llm.ts asks it for "whether stamped engineering is
  // present". The legacy keys beside it are read for years but written NOWHERE in
  // the codebase — kept only so an older snapshot carrying them still resolves.
  const assessed = ["stampRecommendation", "structuralCalcText", "reviewFlags",
    "structuralText", "structuralNotesText", "uploadedDocumentNames", "documentInventoryText"];
  // planSetExtractedText is the uploaded-document text overlay; splitPagesText is
  // the splitter's sheet map. Both are machine extracts of the sheets themselves.
  const extracted = ["planSetExtractedText", "splitPagesText"];

  let affirmed = false;
  /** Returns TRUE as soon as any clause DENIES a seal — that ends the question
   *  outright (rule 2). Sets `affirmed` for a clause that survives rules 3-5. */
  const deniesASeal = (keys: string[], mayAssert: boolean): boolean => {
    for (const key of keys) {
      for (const piece of snap(project, key).toLowerCase().split(CLAUSE_BREAK)) {
        const clause = (piece || "").trim();
        if (!clause || !SEAL_ARTIFACT.test(clause)) continue;   // RULE 1 — clause scope
        if (NEGATOR.test(withoutNumberAbbreviation(clause))) return true; // RULE 2
        if (!mayAssert) continue;                     // raw extracts never assert
        if (HEDGED.test(clause)) continue;            // RULE 3
        if (CONTAINER_ONLY.test(clause)) continue;    // RULE 4
        if (!ASSERTS_PRESENCE.test(clause)) continue; // RULE 5
        affirmed = true;
      }
    }
    return false;
  };
  if (deniesASeal(assessed, true)) return false;
  if (deniesASeal(extracted, false)) return false;
  return affirmed;
}

/** Upload types that ARE the stamped engineering. `structural` is deliberately absent: that is the
 *  framing sheet cut out of the plan set, which a design HAS while still owing the sealed
 *  calculation (codeReviewRules' Portland note). */
export const STAMPED_ENGINEERING_DOC_TYPES: readonly string[] = ["structural_letter", "stamped_plans", "engineering_letter"];

/**
 * IS STAMPED ENGINEERING IN THE PACKAGE? ONE ANSWER (#419).
 *
 * Two rules used to answer this differently: the code rules looked only at uploaded document types,
 * the permit-path finding and the engineered-documents worksheet only at the parser's reading of the
 * plan set. One report could then hold "no stamped engineering in the package" beside "a stamped
 * letter was detected", and say the letter was "not yet in the uploaded files" while a correctly
 * typed letter sat on the project. Every caller now reads this one function, and the answer says
 * HOW it knows, because the tiers do not carry the same authority:
 *
 *   "document"  a file typed as the sealed letter / stamped plans is attached.
 *   "confirmed" a named person confirmed a `structural` document is the engineer's sealed letter
 *               (#198). Only its seal, an image, is left to verify.
 *   "plan-set"  the parser's assessment of the plan set says a sealed report / stamp is in it
 *               (hasStampedStructuralEvidence). A READING, not a credit: owner ruling 2026-10-08
 *               (structuralLetter.ts) keeps the stamped-engineering hold until a person confirms, so
 *               this tier never releases city.struct.stamped-engineering-missing. It only changes
 *               what the report SAYS (read in the plan set, confirm it) so no two lines disagree.
 *   "none"      nothing above.
 *
 * Precedence runs in that order. A scanned letter typed "other" is not read here (a content look is
 * #412's question); it stays "none" until a person types or confirms it.
 */
export type StampedEngineeringTier = "document" | "confirmed" | "plan-set" | "none";
export interface StampedEngineeringAnswer {
  tier: StampedEngineeringTier;
  /** A file or a person stands behind it: document | confirmed. */
  onFile: boolean;
  /** The parser read a seal in the plan set (independent of the tier that won). */
  readInPlanSet: boolean;
  /** The attached type that answered "document". */
  docType?: string;
}
export function stampedEngineeringInPackage(
  project: PermitPathInputs,
  opts: { uploadedDocTypes?: readonly string[]; confirmation?: { confirmedBy: string; confirmedAt: string } | null } = {},
): StampedEngineeringAnswer {
  const readInPlanSet = hasStampedStructuralEvidence(project);
  const docType = (opts.uploadedDocTypes ?? []).map(String).find((t) => STAMPED_ENGINEERING_DOC_TYPES.includes(t));
  if (docType) return { tier: "document", onFile: true, readInPlanSet, docType };
  if (opts.confirmation) return { tier: "confirmed", onFile: true, readInPlanSet };
  if (readInPlanSet) return { tier: "plan-set", onFile: false, readInPlanSet };
  return { tier: "none", onFile: false, readInPlanSet };
}

// WHICH STRUCTURAL PAGES LOOK LIKE THE ENGINEER'S LETTER — A SUGGESTION, NEVER A CREDIT (#198).
//
// Owner ruling 2026-10-08 (on #218): text matching only SUGGESTS; a named person's one-click
// confirmation (structuralLetter.ts) is the only thing that credits the letter or releases the
// stamped-structural hold. Four review rounds showed the text layer cannot tell an engineer's
// certification from a framing sheet that cites one, a blank signature block, a compass point or a
// pipe grade — pages are joined with spaces, so "same line" is "rest of page", and a seal is an
// image it never sees. So this reads text for one job only: to rank the split `structural`
// documents and their pages, so the gate can put the likeliest letter in front of a person. A false
// positive costs a person a look; it never releases anything.
//
// Every pattern here is linear: no name-shaped token runs (an unbroken capital run at the 150K
// text cap took 24s under the old NAME regex), only bounded gaps between fixed words.
const STRUCTURE_NOUN = String.raw`(?:existing\s+)?(?:roof\s+)?(?:structure|framing|roof|trusses|rafters|members?)`;
const CERTIFYING_CLAUSE = new RegExp(
  String.raw`\b(?:hereby\s+certif(?:y|ies)|do\s+certify|this\s+is\s+to\s+certify)\b[\w\s/-]{0,60}?\b${STRUCTURE_NOUN}\b`
  + String.raw`|\b${STRUCTURE_NOUN}\b[\w\s/-]{0,40}?\b(?:is|are)\s+(?:structurally\s+)?adequate\b`, "i");
/** A clause that points AT another document, or tells someone to check, is not the document speaking. */
const REFERENCE_CLAUSE = /\b(?:refer(?:\s+to)?|see|per|reference[ds]?)\s+(?:the\s+|separate\s+|attached\s+)?(?:structural|engineering|engineer'?s?)\s+(?:letter|calc\w*|report|sheet|analysis)\b|\bby\s+others\b|\b(?:verify|confirm|contact|check)\b/i;
/** Any engineer credential MENTIONED — enough to rank a page, never to credit one. */
const CREDENTIAL_MENTION = /\bP\.?[ \t]?E\.?(?![A-Za-z])|\bS\.[ \t]?E\.(?![A-Za-z])|\bengineer\s+of\s+record\b|\b(?:licensed|professional|registered|structural)\s+engineer/i;
const LETTER_HEADING = /\bstructural\s+(?:certification|calculations?|analysis|report|letter)\b|\bengineering\s+(?:letter|report|certification)\b/i;
const DESIGN_BASIS = /\bASCE\s*7\b|\bIRC\s*20\d\d\b|\bIBC\s*20\d\d\b/i;

/** Does any clause of this text certify the existing structure, in its own (un-negated,
 *  un-hedged, non-pointing) voice? */
function hasCertifyingClause(body: string): boolean {
  // "No. 12345" is a licence number: its period must not cut the clause, nor its "No" negate it.
  const text = body.replace(/\bno\.?\s*(?=[#\d])/gi, (m) => "#".padEnd(m.length, " "));
  return text.split(new RegExp(CLAUSE_BREAK.source, "gi")).some((raw) => {
    const c = (raw ?? "").trim();
    return Boolean(c) && CERTIFYING_CLAUSE.test(c) && !NEGATOR.test(withoutNumberAbbreviation(c)) && !HEDGED.test(c) && !REFERENCE_CLAUSE.test(c);
  });
}

/** How much a page (or document) reads like an engineer's structural letter: 0 = nothing, up to 5.
 *  For RANKING candidates only (structuralLetter.structuralLetterCandidate). */
export function certificationScore(text: string): number {
  const body = String(text || "");
  if (!body.trim() || body === "[no text layer]") return 0;
  return (hasCertifyingClause(body) ? 2 : 0) + (CREDENTIAL_MENTION.test(body) ? 1 : 0)
    + (LETTER_HEADING.test(body) ? 1 : 0) + (DESIGN_BASIS.test(body) ? 1 : 0);
}

// ---------------------------------------------------------------------------
// IS THIS DESIGN PRESCRIPTIVE? THE SETTLED DESIGN FACTS (#487).
//
// The prescriptive screen below measured the jurisdiction's numbers (snow, dead load, spacing, wind,
// roofing, ballast) and nothing about WHAT the structure is. So a job the reviewer itself called
// "a manufactured home on the prescriptive path" still resolved prescriptive: the prescriptive
// checklist was asked for, the sealed-letter requirement stayed off, and the structural application
// was never the one built. The finding, the path and the document list each had their own answer.
//
// This is the one place the path learns from the DESIGN. Only SETTLED facts route it: a statement in
// a structure-type field (the operator's intake answer or the parser's own field; structureTypeField
// is the same reader codeReviewRules.structureType uses). Facts that are only READ from plan text
// (a deck-mount detail, a manufactured home the text suggests, a detail contradicting a note) do NOT
// route: measured on stored first submissions, the deck-mount text reading sat on 21 of 57 sets the
// agencies approved first time, so it stays the reviewer's WARNING, whose words say what follows if a
// person confirms it. A person settles it by answering the intake question (or the path dropdown),
// and then this predicate routes it. Universal: no state, city or product is named here.
export function designOffPrescriptiveReasons(project: PermitPathInputs): string[] {
  const out: string[] = [];
  // A ground array does not sit on the house: the structure under it is not the roof's.
  if (isGroundMount(project)) return out;
  const stated = readStructureFields(project).stated;
  if (stated?.kind === "manufactured_home") {
    out.push(`the structure is recorded as a manufactured home (${stated.excerpt}; ${stated.source}): the prescriptive rooftop-PV provisions assume conventional light-frame construction, so the array needs an engineered design that carries the new load to the foundation`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// SEALED STRUCTURAL STAMP — the single authority.
//
// "Does THIS project need a PE/SE-sealed structural letter?" used to be answered
// independently by four consumers (required-documents, the reviewer gate, the
// application-docs builder, and the dashboard via documentInventory), each with
// its own subset of the triggers. They could disagree — the dashboard nagging for
// a letter the reviewer didn't require, or vice versa. Every consumer now asks
// here and passes in whatever context it has; missing context simply means that
// trigger can't fire, never a guess.
// ---------------------------------------------------------------------------

export interface StampRequirement {
  required: boolean;
  /** Which trigger fired. Ordered strongest-first; the first that fires wins. */
  source: "engineered_path" | "jurisdiction_threshold" | "process_profile" | "none";
  /** Operator-facing sentence naming WHY, so the requirement is actionable. */
  reason: string;
  /**
   * True when the trigger is hearsay (a learned process-profile flag) rather than
   * this project's own path or the jurisdiction's adopted rule. Waivable sources
   * surface as advisories ("confirm before submittal"), never hard blocks.
   */
  waivable: boolean;
  /** A stamp/sealed letter is already evidenced in the parsed documents. */
  satisfiedByEvidence: boolean;
}

export function resolveStampRequirement(
  project: ProjectRecord,
  inputs: {
    /** Jurisdiction threshold (prescriptive.engineerStampOverKwDc): <=0 means a
     *  stamp at ANY size (Chicago); positive means above that DC size (CA/MA 10). */
    stampThresholdKwDc?: number | null;
    /** Is that threshold the JURISDICTION'S OWN, confirmed — a person verified the row that carries
     *  it, or it sits on the AHJ's own row with a cited source (codeProfiles.codeLimitProvenance)?
     *  Absent = NOT confirmed: a bare number with no provenance is a note, and a note is an advisory
     *  ("confirm with the AHJ"), never a hard staging refusal worded "<AHJ> requires". The shipped
     *  state-level "stamp commonly required over ~10 kW" hedges (CA, MA, AZ) were that shape. */
    stampThresholdConfirmed?: boolean;
    /** Where an UNCONFIRMED threshold came from, for its sentence ("the MA state-level reference note"). */
    stampThresholdBasis?: string;
    jurisdictionLabel?: string;
    /** The learned AHJ process profile's requiresStructuralStamp flag. */
    processProfileRequiresStamp?: boolean;
  } = {},
): StampRequirement {
  const satisfiedByEvidence = hasStampedStructuralEvidence(project);
  const done = (
    required: boolean,
    source: StampRequirement["source"],
    reason: string,
    waivable = false,
  ): StampRequirement => ({ required, source, reason, waivable, satisfiedByEvidence });

  // 1. This project's own path. Strongest signal — engineered means engineered. A STANDARD
  //    structural review (outside Oregon, no prescriptive path on file) is not a demand for an
  //    Oregon-style PE package: the jurisdiction's own rule below decides the stamp there.
  const own = resolvePermitPath(project);
  // THE DESIGN NEEDS ENGINEERING; NO CITED RULE HOLDS THE JOB FOR IT (#487, #510). A manufactured home
  // is engineered everywhere, but which document the agency takes (an engineer's letter, the state
  // manufactured-housing program's paperwork) is the state's rule, not on file: on its own it asks for
  // the sealed letter as an advisory, never a staging hold. It never LOWERS a rule that does hold: the
  // jurisdiction's CONFIRMED threshold below still decides first, and only where nothing confirmed
  // fires does the design advisory stand in for the hearsay notes.
  const designOnly = own.needsEngineeredDocs && own.engineeredByDesignOnly === true;
  const designAdvisory = (): StampRequirement => done(true, "engineered_path",
    `The design needs engineering: ${(own.designReasons ?? []).join("; ")}. Collect the engineer's sealed letter / calculations (and confirm what ${inputs.jurisdictionLabel || "the jurisdiction"} accepts) before submittal.`, true);
  if (own.needsEngineeredDocs && !designOnly) {
    return done(true, "engineered_path",
      own.standardReview
        ? "Stamped structural review: the plan set / operator calls for a wet/digital PE stamp on the structural sheets and a sealed engineering letter — file them with the AHJ's building application."
        : "Non-prescriptive path: the AHJ requires a wet/digital PE stamp on the structural sheets and a sealed engineering letter.");
  }

  // 2. The jurisdiction's adopted rule. Unknown system size never fabricates a
  //    requirement from a positive threshold — only <=0 (any-size) fires sizeless.
  const threshold = inputs.stampThresholdKwDc;
  const dcKw = Number(project.systemSizeDcKw ?? 0);
  const where = inputs.jurisdictionLabel || "This jurisdiction";
  if (threshold != null && Number.isFinite(threshold)) {
    // AN UNCONFIRMED THRESHOLD IS A NOTE: the same trigger, stated as what it is — waivable, and never
    // "<AHJ> requires" (that AHJ never said it).
    const confirmed = inputs.stampThresholdConfirmed === true;
    const basis = (inputs.stampThresholdBasis || "a seeded reference note").trim();
    const whereLower = where === "This jurisdiction" ? "this jurisdiction" : where;
    if (threshold <= 0) {
      if (!confirmed && designOnly) return designAdvisory();
      return confirmed
        ? done(true, "jurisdiction_threshold",
          `${where} requires stamped/sealed structural certification on every rooftop PV permit, regardless of system size.`)
        : done(true, "jurisdiction_threshold",
          `A stamped/sealed structural letter may be required at any system size — per ${basis}, not confirmed on ${whereLower}'s own published rules. Confirm with ${whereLower} before submittal.`, true);
    }
    if (dcKw > 0 && dcKw > threshold) {
      if (!confirmed && designOnly) return designAdvisory();
      return confirmed
        ? done(true, "jurisdiction_threshold",
          `${where} requires a stamped structural letter above ${threshold} kW DC (this system is ${dcKw} kW DC).`)
        : done(true, "jurisdiction_threshold",
          `A stamped structural letter may be required above ${threshold} kW DC (this system is ${dcKw} kW DC) — per ${basis}, not confirmed on ${whereLower}'s own published rules. Confirm with ${whereLower} before submittal.`, true);
    }
  }

  // 3. The learned process profile. Hearsay from imports/research, so it is an
  //    advisory the operator confirms — never a hard block on its own.
  if (designOnly) return designAdvisory();
  if (inputs.processProfileRequiresStamp) {
    return done(true, "process_profile",
      `${where} process profile indicates a structural stamp/letter may be required. Confirm before submittal.`, true);
  }

  return done(false, "none", own.standardReview
    ? "Standard structural review with no jurisdiction stamp rule — no sealed structural letter needed."
    : "Prescriptive path with no jurisdiction stamp rule — no sealed structural letter needed.");
}

/**
 * Resolve a project's permit path across all signals:
 *   1. Operator override (snapshot.permitPathOverride) — always wins.
 *   2. Parser hint (snapshot.permitPath) when it explicitly says prescriptive/engineered.
 *   3. Stamp recommendation that calls for a stamp/engineering → engineered.
 *   4. Structural prescriptive screen (snow ≤70, dead load ≤4.5, rafter spacing ≤24,
 *      wind B/C, and ballasted racking where the jurisdiction's cited rule excludes it).
 *      Any failure → engineered; an unclear ballast reading → unknown (a person confirms). Microinverter roof mounts that pass the
 *      screen → prescriptive.
 *   5. Default for a standard residential roof mount → prescriptive.
 */
export interface PermitPathOptions {
  /** This jurisdiction's OWN prescriptive limits, from its code profile. Supplied by
   *  resolvePermitPathForProject (which has the db); absent here means "not researched
   *  yet", never "no limits apply". */
  limits?: PrescriptiveLimits;
  /** The tier of the code-profile row `limits` came from. Where the jurisdiction's permit-path RECORD
   *  supplies the screen (reference-jurisdiction-permit-paths.json), only a PERSON-VERIFIED (or
   *  official) row's stated limits overlay the record's (rule 3); a seeded or untiered one never does,
   *  so the record's screen stands exactly as shipped. */
  limitsTier?: "seeded" | "official" | "verified";
}

/** The screen's limits for a job whose jurisdiction has a permit-path record: the record's, overlaid
 *  field by field by a person-verified / official code profile's stated limits. */
function recordScreenLimits(record: JurisdictionPermitPathRecord, opts: PermitPathOptions): JurisdictionPermitPathRecord["limits"] {
  if (!opts.limits || (opts.limitsTier !== "verified" && opts.limitsTier !== "official")) return record.limits;
  const own = opts.limits;
  return {
    ...record.limits,
    ...(own.maxGroundSnowPsf != null ? { maxGroundSnowPsf: own.maxGroundSnowPsf } : {}),
    ...(own.maxPvDeadLoadPsf != null ? { maxPvDeadLoadPsf: own.maxPvDeadLoadPsf } : {}),
    ...(own.maxRafterSpacingIn != null ? { maxRafterSpacingIn: own.maxRafterSpacingIn } : {}),
    ...(own.allowedWindExposures?.length ? { allowedWindExposures: own.allowedWindExposures } : {}),
    ...(own.maxWindSpeedMphExpC != null ? { maxWindSpeedMphExpC: own.maxWindSpeedMphExpC } : {}),
    ...(own.maxWindSpeedMphExpB != null ? { maxWindSpeedMphExpB: own.maxWindSpeedMphExpB } : {}),
  };
}

/** Where the split exists, in words built from the records ("Oregon's ORSC / BCD 440-5952"). */
const splitRuleWords = (): string => splitScreenNames((r) => `${r.displayName}'s ${r.code} rule`) || "a rule of a jurisdiction that publishes one";
const splitScreenWords = (): string => splitScreenNames((r) => `${r.displayName}'s ${r.code}`) || "none on file";
const splitLimitsWords = (): string => splitScreenNames((r) => `${r.displayName}'s (${r.code} limits)`) || "not on file for any jurisdiction";

/** Does the prescriptive-vs-engineered SPLIT (two applications, the AHJ takes one) exist for this
 *  project's jurisdiction? Oregon's statewide one (ORSC / BCD 440-5952), or a jurisdiction whose OWN
 *  cited research says it publishes a prescriptive rooftop-PV path. Everywhere else there is one
 *  building-side application, and every consumer's Oregon vocabulary stays off the page. */
export function prescriptiveSplitApplies(project: Pick<PermitPathInputs, "state"> & Partial<Pick<PermitPathInputs, "ahj">>, limits: PrescriptiveLimits | undefined): boolean {
  return permitPathRecordFor(project.state, project.ahj)?.split === true || limits?.hasPrescriptivePath === true;
}

export function resolvePermitPath(project: PermitPathInputs, opts: PermitPathOptions = {}): PermitPathResolution {
  const basis: string[] = [];
  // THE STATE IS READ FIRST, BECAUSE EVERY BRANCH BELOW MUST CARRY IT (e2e-gap close, 2026-09-26).
  // Steps 1-3 used to finalize "engineered" with standardReview=false regardless of state, so a
  // PE-stamped plan set in Massachusetts, New Mexico, Pennsylvania, Arizona or Minnesota produced
  // the whole Oregon split on every screen: "STRUCTURAL / ENGINEERED (non-prescriptive)", "Do NOT
  // upload the prescriptive application", "Application to upload (mutually exclusive)", the gate's
  // "prescriptive vs engineered", the reviewer's "upload ONLY the structural application", the
  // form finder's "the PRESCRIPTIVE route". Outside a split jurisdiction an engineered / PE plan set
  // is simply a STAMPED structural review: one building application, with the stamped documents.
  const splitApplies = prescriptiveSplitApplies(project, opts.limits);
  // #487: the settled design facts. Read once; the operator's and the plan set's own verdicts (steps
  // 1-3) still decide first, and a design reason only ever moves a job TOWARD engineering.
  const designReasons = designOffPrescriptiveReasons(project);
  let byDesignOnly = false;
  const finalize = (path: PermitPath, source: PermitPathResolution["source"], explicitStandardReview = false): PermitPathResolution => {
    // Standard review: the explicit no-choice route (step 3.5), or ANY engineered verdict where the
    // split does not exist — the operator's / the plan set's "engineered" then means "stamped", not
    // "the structural one of two applications".
    const standardReview = explicitStandardReview || (path === "engineered" && !splitApplies);
    // The stamped package is demanded by Oregon's engineered path, and by a plan set / operator that
    // SAYS engineered anywhere (a stamped structural review carries its stamp). The no-choice route
    // (structural-screen) asks for what that jurisdiction's own rule asks for — see `standardReview`.
    // A design that needs engineering (#487) owes the engineered package in EVERY jurisdiction: a
    // manufactured home is outside the prescriptive provisions whether or not the state publishes a
    // prescriptive path. Whether that package can HOLD the job is resolveStampRequirement's call.
    const designDriven = path === "engineered" && source === "structural-screen" && designReasons.length > 0;
    const engineeredPackage = path === "engineered" && (!standardReview || source === "parser" || source === "operator" || designDriven);
    return {
      path,
      source,
      standardReview,
      basis,
      needsEngineeredDocs: engineeredPackage,
      requiredEngineeredDocs: engineeredPackage ? ENGINEERED_REQUIRED_DOCS : [],
      ...(designDriven ? { designReasons, engineeredByDesignOnly: byDesignOnly } : {}),
    };
  };

  // 1. Operator override — explicit dropdown choice is authoritative.
  const override = snap(project, "permitPathOverride").toLowerCase();
  if (/engineer|structural|non.?prescriptive/.test(override)) {
    basis.push(splitApplies ? "Operator selected the engineered / non-prescriptive path." : "Operator selected the engineered (stamped structural) review.");
    return finalize("engineered", "operator");
  }
  if (/prescriptive/.test(override)) {
    // THE OVERRIDE CARRIES THE STATE TOO (e2e-gap close verifier MF1): "prescriptive" is a choice
    // only where the split exists. Outside it the control still exists on every project, so an
    // operator who picks it in Massachusetts must not get the Oregon split — the choice is set
    // aside with its reason and the resolution continues as for any other job there.
    if (!splitApplies) {
      // Worded without the split's own phrases ("prescriptive path", "prescriptive application"…): this
      // line is printed on the package cover of a non-Oregon job, which must carry none of them.
      basis.push(`Manual-entry permit path "prescriptive" set aside: ${usStateCode(project.state) || "this jurisdiction"} offers no such choice (that split is ${splitRuleWords()}) — reviewed as a standard structural review.`);
    } else {
      basis.push("Operator selected the prescriptive path.");
      return finalize("prescriptive", "operator");
    }
  }

  // 2. Parser hint when it explicitly states the path.
  const hint = snap(project, "permitPath").toLowerCase();
  if (/engineer|non.?prescriptive/.test(hint)) {
    basis.push(splitApplies ? "Parser identified an engineered / non-prescriptive permit path." : "The plan set identifies an engineered (stamped) structural design.");
    return finalize("engineered", "parser");
  }

  // 3. Stamp recommendation calling for a stamp / engineering review.
  //
  // A HEDGE IS NOT A MANDATE. Riley Sample's parse carried "AHJ *may require* stamped
  // structural documentation for the 2x4 truss roof" — and this rule's `requires?` matched the
  // "require" inside "may require", overriding the parser's own permitPath="prescriptive" and
  // demanding PE-stamped plans the filing never needed. Salem's ISSUED permit for that exact
  // roof (26-108868-DW, 2026-07-06) reads "Solar Photovoltaic System Prescriptive Install?:
  // Yes" with no stamp anywhere — the "may" resolved to NO in the real world, consistent with
  // the standing Salem ruling (stamp not required on prescriptive). The same inversion as the
  // blank-seal lesson (commit 0a70e58), pointing the other way: uncertain language must fall
  // through to the prescriptive SCREEN below, which answers from measured facts, not wording.
  const stampText = `${snap(project, "stampRecommendation")} ${snap(project, "reviewFlags")}`.toLowerCase();
  const callsForStamp = /(requires?|needs?|recommend|must).{0,30}(stamp|engineer|pe seal|sealed|calc)/.test(stampText)
    || /engineered path|non.?prescriptive|structural review required/.test(stampText);
  const hedgedStamp = /\b(may|might|could|can|if|whether|possibly|potentially|in case|consider)\b[^.;]{0,16}\b(requires?|needs?|recommend|must)\b/.test(stampText);
  const explicitlyNoStamp = /(no stamp|stamp not required|prescriptive ok|prescriptive path)/.test(stampText);
  if (callsForStamp && !explicitlyNoStamp && !hedgedStamp) {
    basis.push(`Stamp recommendation indicates engineering is required: "${snap(project, "stampRecommendation") || snap(project, "reviewFlags")}".`);
    return finalize("engineered", "parser");
  }
  if (callsForStamp && hedgedStamp && !explicitlyNoStamp) {
    basis.push(
      `Stamp language is HEDGED ("may/might require") — a question for the AHJ, not a routing fact. `
      + `The prescriptive screen below decides from the measured limits; verify the stamp question with the jurisdiction.`,
    );
  }

  // 3.5 THE SCREEN BELOW IS OREGON'S, AND ONLY OREGON'S.
  //
  // Steps 1-3 above are jurisdiction-neutral and still rule for every state: an operator
  // override, the plan set's own engineered verdict, and affirmative stamp language all
  // decide a Florida project exactly as they decide an Oregon one. What cannot cross a
  // state line is the SCREEN — snow <= 70 psf, dead load <= 4.5, spacing <= 24",
  // exposure B/C, the 120/135 mph caps, the prescriptive-roofing rule. Those are ORSC /
  // BCD 440-5952 values, and Florida (FBC, exposure D, 150 mph as a matter of course),
  // Ohio (RCO) and Iowa answer to their own codes.
  //
  // So outside Oregon the screen is never run from Oregon's numbers. A recognised non-Oregon
  // state routes to the STANDARD structural review (the rule below — there is no
  // prescriptive-vs-engineered choice to confirm there); a state this resolver cannot
  // recognise, or none at all, is UNKNOWN, not a verdict from the wrong book. "unknown" is
  // not a dead end here: staging already refuses to proceed on it until the operator picks
  // a path (repository.ts), and the project screen has the dropdown for exactly that.
  //
  // When a jurisdiction's own limits are loaded (jurisdiction_code_profiles carries
  // `prescriptive`, and evaluatePrescriptiveCriteria already reads them), this gate is
  // where that data gets its say.
  // Intake stores the state as typed: "Oregon", "Ore." or " or " must still be OREGON here, and
  // "Oreg.", "OR 97201" or "Portland, OR" must not read as SOME OTHER STATE (which routes past
  // Oregon's confirmation). One allowlist normaliser (usStateCode), at the one comparison: a
  // spelling it does not recognise is "" and resolves UNKNOWN below, which the gate blocks on.
  const stateCode = usStateCode(project.state);
  const stateUnrecognised = !stateCode && Boolean(clean(project.state));
  // THE JURISDICTION'S PUBLISHED PATH, AS DATA (draft 14): the record that says this state / AHJ
  // publishes the split, its limits and its roofing row. Only a recognised state can have one.
  const record = permitPathRecordFor(project.state, project.ahj);
  const jurisdiction: PrescriptiveLimits = opts.limits ?? {};
  // A STRAY LIMIT IS NOT A PRESCRIPTIVE PATH. Only the explicit hasPrescriptivePath flag —
  // which research sets by asking the question directly — says this jurisdiction publishes
  // one. Loose limit fragments do not: Florida's seeded state profile carries
  // allowedWindExposures ["B","C","D"], which is CORRECT Florida design-criteria data and
  // says nothing about a prescriptive PV path. Counting it as one let a Cape Coral project
  // "clear" a screen consisting of a single check with every other limit absent — an
  // unknown reading as reassurance, caught while measuring how often the gate interrupts
  // an operator (2026-09-22).
  const hasResearchedLimits = jurisdiction.hasPrescriptivePath === true;

  // A jurisdiction that PUBLISHES NO prescriptive PV path has answered the question: every
  // rooftop project there goes to standard/engineered review. That is a fact researched from
  // the jurisdiction, not an Oregon inference, so it routes.
  //
  // AND SO DOES A JURISDICTION WITH NO PRESCRIPTIVE PATH ON FILE. "Prescriptive vs engineered —
  // confirm which" is an OREGON question (ORSC / BCD 440-5952 publishes two applications and the
  // AHJ takes one). Asking it of every other state stopped all 25 IL and WA projects in the
  // 100-project load test at "Permit path confirmed" (2026-09-24): an operator was being asked to
  // choose between two applications that jurisdiction does not publish. Outside Oregon, unless the
  // jurisdiction's own research says it HAS a prescriptive path, there is one route — the standard
  // structural (building) review — and the project asks only for what that review needs: the
  // roof framing + attachment detail (every project's required set) and a sealed letter only when
  // the jurisdiction's own stamp rule says so (resolveStampRequirement). The operator can still
  // pick prescriptive for a jurisdiction that publishes one; its researched limits take over once
  // they land. Never "prescriptive": no Oregon number judges a Florida roof.
  if (stateCode && !record && !hasResearchedLimits) {
    const where = project.ahj || stateCode;
    if (designReasons.length) {
      // The standard review, of a design that needs engineering: the stamped package is owed here too.
      basis.push(`Rooftop PV goes through ${where}'s standard structural (building) review, and the design needs engineering: ${designReasons.join("; ")}. File the engineer's sealed letter / calculations with the building application.`);
      byDesignOnly = true;
      return finalize("engineered", "structural-screen", true);
    }
    basis.push(
      jurisdiction.hasPrescriptivePath === false
        ? `${where} publishes no prescriptive rooftop-PV path${jurisdiction.sourceUrl ? ` (${jurisdiction.sourceUrl})` : ""}, so rooftop PV goes through standard structural review.`
        : `No prescriptive rooftop-PV path is on file for ${where} (the screen encoded here is ${splitScreenWords()}, which does not apply in ${stateCode}), so rooftop PV goes through the standard structural (building) review — one application, no path choice to confirm.`,
      `What that review needs: the roof framing + attachment detail, and a PE-sealed structural letter only if ${where}'s own rule requires one. If ${where} publishes a prescriptive rooftop-PV route, choose it (Manual entry → Permit path).`,
    );
    return finalize("engineered", "structural-screen", true);
  }

  if (!record && !hasResearchedLimits) {
    // No state on file, or a spelling this resolver does not recognise: there is no jurisdiction
    // to route by, so no claim is made — never "some other state, standard review".
    basis.push(
      `The prescriptive screen encoded here is ${splitLimitsWords()}. `
      + (stateUnrecognised
        ? `This project's state ("${clean(project.state).slice(0, 40)}") is not a recognised US state spelling, so no path is inferred from it. `
        : `This project has no state on file, so those limits do not apply and no path is inferred from them. `)
      + `${stateUnrecognised ? "Correct" : "Add"} the project's state (a two-letter code${statewidePathRecords()[0] ? `, e.g. ${statewidePathRecords()[0].state}` : ""}) or confirm the path on Manual entry → Permit path.`,
    );
    return finalize("unknown", "default");
  }

  // 4. Structural prescriptive screen — any breach routes to engineered.
  const snow = num(project, "snow");
  const deadLoad = num(project, "deadLoad");
  const spacing = num(project, "roofRafterSpacing");
  const wind = snap(project, "wind");
  // WHOSE LIMITS ARE THESE? Oregon's when the project is in Oregon; otherwise the ones
  // researched from the jurisdiction itself (we only reach this line outside Oregon when
  // some were found). A limit nobody published stays undefined and its check is SKIPPED —
  // an absent limit is not a limit of zero, and it must never borrow Oregon's number.
  const screen = record ? recordScreenLimits(record, opts) : jurisdiction;
  const L = {
    snow: screen.maxGroundSnowPsf,
    dead: screen.maxPvDeadLoadPsf,
    spacing: screen.maxRafterSpacingIn,
    exposures: screen.allowedWindExposures,
  };
  const whose = record ? "prescriptive" : `${project.ahj || stateCode} prescriptive`;
  const screenFailures: string[] = [];
  if (snow != null && L.snow != null && snow > L.snow) screenFailures.push(`ground snow load ${snow} psf > ${L.snow} psf ${whose} limit`);
  if (deadLoad != null && L.dead != null && deadLoad > L.dead) screenFailures.push(`PV dead load ${deadLoad} psf > ${L.dead} psf ${whose} limit`);
  if (spacing != null && L.spacing != null && spacing > L.spacing) screenFailures.push(`rafter spacing ${spacing} in > ${L.spacing} in ${whose} limit`);
  if (wind && L.exposures?.length && !L.exposures.some((e: string) => new RegExp(`\\b${e}\\b`, "i").test(wind))) {
    screenFailures.push(`wind exposure "${wind}" outside ${whose} ${L.exposures.join("/")}`);
  }
  // ROOFING MATERIAL IS A SCREEN INPUT, NOT JUST A CHECKLIST ROW. The ORSC prescriptive
  // path admits only metal, wood shingle/shake, or <=2-layer composition (the BCD 5952
  // roofing row) — a membrane roof is outside it no matter how clean the numbers are.
  // Operator ruling (2026-09-21): "In Oregon, a PV solar installation on a TPO roof is
  // automatically a non-prescriptive project... we had to get stamps for them." Proven on
  // Finley Mockdata: TPO + ballasted, numerics all inside the limits, screen said
  // prescriptive — his REAL filing is 187-26-000328-STR, a stamped STRUCTURAL permit.
  // An UNKNOWN material stays silent (absence is not failure); only a RECOGNIZED
  // non-qualifying covering fails the screen.
  const roofMaterial = snap(project, "roofMaterial");
  // TILE IS OUTSIDE THE ROW TOO. Concrete / clay / S-tile / flat tile are none of metal, wood
  // shingle/shake or composition, so an Oregon tile roof answers the BCD 5952 roofing row NO and
  // the job is not prescriptive — before this, the screen only knew membranes and a tile roof with
  // clean numbers routed PRESCRIPTIVE (the wrong application, and a 5952 that should never be
  // filed). roofCovering.ts is the one predicate (bcdChecklistFacts asks the same one).
  const covering = classifyRoofCovering(roofMaterial, snap(project, "roofMaterialSubtype"));
  // A roof described only by its material ("Concrete", "Clay", "Terra cotta") is tile; slate is its
  // own recognised family — both outside the row's allowlist (roofCovering.ts decides).
  const nonPrescriptiveRoof = covering.family === "membrane" || covering.family === "tile" || covering.family === "slate";
  // The jurisdiction's own roofing row (its record), or none: a published path with no roofing row on
  // file says nothing about the covering.
  const roofingRow = record?.roofingRow;
  // The roofing rule is Oregon's ORSC row, so it only speaks for Oregon. Another state's
  // published path may admit membranes or tile; until its own rule is researched, this stays
  // quiet rather than asserting Oregon's into a Florida verdict.
  // The same row also refuses a THIRD layer of composition (or a second of wood) — the checklist
  // answers No there, so the path must not say prescriptive while its own form says No.
  const layersFail = !nonPrescriptiveRoof && !!roofingRow
    && roofingRowAgainst(roofingRow.allows, roofMaterial, snap(project, "roofMaterialSubtype"), snap(project, "roofLayers")).qualifies === false;
  if (layersFail && roofingRow) {
    screenFailures.push(`${snap(project, "roofLayers")} existing layer(s) of "${roofMaterial}" — ${roofingRow.name} admits ${roofingRow.layersLimit}`);
  }
  // AN UNSTATED LAYER COUNT PASSES ON THE OPERATOR'S DEFAULT (roofCovering.oregonRoofingRow, operator
  // ruling 2026-09-28) — said in the basis, so the path never rests on an assumption nobody can see.
  const assumedLayers = roofingRow && !nonPrescriptiveRoof
    ? assumedRoofLayersNote(roofMaterial, snap(project, "roofMaterialSubtype"), snap(project, "roofLayers"), roofingRow.allows) : "";
  if (assumedLayers) basis.push(`Roofing: ${assumedLayers}.`);
  if (nonPrescriptiveRoof && roofingRow && record) {
    screenFailures.push(covering.family === "tile"
      ? `roofing material "${roofMaterial}"${covering.subtype && !roofMaterial.toLowerCase().includes(covering.subtype.toLowerCase()) ? ` (${covering.subtype})` : ""} is tile — not a prescriptive-eligible covering (${roofingRow.name} admits ${roofingRow.admits}), so tile-roof PV is non-prescriptive in ${record.displayName}: file the engineered/structural application`
      : `roofing material "${roofMaterial}" is not a prescriptive-eligible covering (${roofingRow.eligible}) — ${covering.family}-roof PV is non-prescriptive in ${record.displayName}`);
  }
  // ULTIMATE WIND SPEED, not just exposure. A COASTAL site routinely parses as exposure C —
  // inside the B/C allowance — while its design wind speed sits in the special wind region
  // above the prescriptive tables' cap (120 mph Vult at exposure C, 135 at B: the same
  // numbers the criterion rows answer from). Without this line, a coastal plan set that
  // happens to carry a stamp recommendation of "none needed" would clear the screen on
  // exposure alone and route prescriptive where the tables do not apply. Both live Coos Bay
  // projects routed engineered only because their title blocks lacked a seal — the screen
  // itself was blind to the coast.
  const windSpeed = num(project, "windSpeed");
  const speedCap = /\bB\b/i.test(wind) ? screen.maxWindSpeedMphExpB : screen.maxWindSpeedMphExpC;
  if (windSpeed != null && speedCap != null && windSpeed > speedCap) {
    screenFailures.push(`ultimate design wind speed ${windSpeed} mph > ${speedCap} mph ${whose} cap${wind ? ` at exposure ${wind.toUpperCase()}` : ""}`);
  }
  // BALLASTED RACKING LEAVES THE PRESCRIPTIVE PATH where the jurisdiction's own cited rule says so
  // (its record's `ballastedRacking`: Oregon's BCD 440-5952 admits only direct attachment, and a city's
  // worksheet may say it in its own words). Before this, the path screen never read the racking: a
  // ballasted job with clean numbers routed PRESCRIPTIVE and only the reviewer's refusal caught it,
  // after the wrong application was built. One reading (ballastRacking.ts): a clear one routes
  // engineered; an unclear one (ballast named in the plan text while the package also shows an
  // attachment to the framing, a pitched roof, or only a conditional / roofing mention) is a person's
  // to settle, so the path asks instead of guessing. A ground mount the field names keeps step 5.
  const ballastRule = record?.ballastedRacking;
  let ballastQuestion = "";
  if (record && ballastRule && !engineeredGroundMount(project)) {
    const reading = readBallastedRacking(project);
    const ahjText = clean(project.ahj).toLowerCase();
    const local = ahjText ? ballastRule.localReadings?.find((l) => l.ahjNames.some((n) => ahjText.includes(n))) : undefined;
    const words = `${ballastRule.source}: "${ballastRule.quote}"${local ? `; ${local.source}: "${local.quote}"` : ""}`;
    if (reading.verdict === "ballasted") {
      screenFailures.push(`ballasted / non-penetrating racking (${reading.evidence}) is not a ${record.displayName} prescriptive attachment (${words})`);
    } else if (reading.verdict === "unclear") {
      ballastQuestion = `Ballasted racking unclear: ${reading.doubt} (${reading.evidence}). Ballasted racking is not a ${record.displayName} prescriptive attachment (${words}), so a person confirms how the array is held down before the path is chosen: Manual entry → Permit path.`;
    }
  }
  // THE OTHER BCD 5952 ROWS DO NOT ROUTE THE PATH — operator ruling pending: a 5952 No row warns, it
  // does not route engineered (dry-run 2026-09-28 B4c). A comp-shingle job at 48 in o.c., 120 mph
  // Exposure C answers the attachment row No, yet a real issued Coos Bay permit for that design was
  // filed prescriptive. So only the roofing row (above) is a screen input; any other No row
  // (bcdChecklistFacts.bcd5952FailedRows) is a permit-path WARNING on the submit gate naming the
  // clause (repository.ts getSubmitGateReport). To route on them instead, push each failed row
  // (except roofing, and framing when the spacing check above already failed) into screenFailures.
  // The settled design facts join the screen (#487): the same verdict, the same document list.
  byDesignOnly = screenFailures.length === 0 && designReasons.length > 0;
  screenFailures.push(...designReasons);
  if (screenFailures.length) {
    basis.push(`Structural prescriptive screen failed: ${screenFailures.join("; ")}.`);
    return finalize("engineered", "structural-screen");
  }
  if (ballastQuestion) {
    basis.push(ballastQuestion);
    return finalize("unknown", "default");
  }

  // 5. Default — a standard residential roof mount that clears the screen is prescriptive.
  // The mounting FIELD only (mountKind.engineeredGroundMount): a ground array, a roof + ground
  // combination, or a carport the field calls ground/pole-mounted. Plan prose never flips a rooftop job.
  if (engineeredGroundMount(project)) {
    basis.push("Ground/pole mount — typically engineered (verify against the AHJ's prescriptive scope).");
    return finalize("engineered", "structural-screen");
  }
  const hasMicro = Boolean(snap(project, "pvMicroModel") || snap(project, "pvMicroMake"));
  if (hasMicro) basis.push("Microinverter roof mount clearing the structural screen — prescriptive path.");
  else basis.push("Roof mount clears the prescriptive structural screen — prescriptive path (verify the structural inputs were parsed).");
  // If we never saw any structural inputs at all, mark it unknown so the UI nudges
  // the operator to confirm rather than silently assuming prescriptive.
  const sawStructuralInputs = snow != null || deadLoad != null || spacing != null || Boolean(wind);
  if (!sawStructuralInputs && !hasMicro) {
    basis.push("No structural inputs were parsed — confirm the path with the dropdown before building docs.");
    return finalize("unknown", "default");
  }
  return finalize("prescriptive", "default");
}

// ---------------------------------------------------------------------------
// Prescriptive structural criteria — the itemized screen the AHJ's prescriptive
// checklist asks. Each row answers Yes / No / [verify] straight from the parsed
// structural data, so the generated checklist stops shipping hardcoded [verify].
// Thresholds default to the Oregon residential prescriptive solar limits (which
// match the seeded jurisdiction code profile) and can be overridden per-AHJ.
// ---------------------------------------------------------------------------

export interface PrescriptiveLimitInputs {
  maxGroundSnowPsf?: number;
  maxPvDeadLoadPsf?: number;
  maxRafterSpacingIn?: number;
  allowedWindExposures?: string[];
  /** Ultimate design wind speed cap (mph) by exposure — prescriptive tables. */
  maxWindSpeedMphExpC?: number;
  maxWindSpeedMphExpB?: number;
  /** Max module height above the roof surface (in.) to stay in the array tables. */
  maxModuleHeightIn?: number;
  /** Max existing roofing layers under the array. */
  maxRoofLayers?: number;
}

export type PrescriptiveAnswer = "Yes" | "No" | "[verify]";

/** Stable identifiers for each criterion row — the PDF form-fill bridge binds
 *  checklist checkboxes to these (computed.presc<Key>Yes / ...No), so they must
 *  never be renamed once templates reference them. */
export type PrescriptiveCriterionKey =
  | "roofMount"
  | "lightFrame"
  | "riskCategory"
  | "snowLoad"
  | "windExposure"
  | "windSpeed"
  | "rafterSpacing"
  | "deadLoad"
  | "moduleHeight"
  | "roofLayers";

export interface PrescriptiveCriterion {
  key: PrescriptiveCriterionKey;
  label: string;
  answer: PrescriptiveAnswer;
  detail: string;
}

/** The criterion keys + labels, for building the mapper's source list. Derived from an empty
 *  evaluation so labels stay in lockstep with the rows — and evaluated with NO limits
 *  (jurisdictionOnly), so the labels carry no numbers: the mapper runs for every state's forms, and
 *  "Ground snow load <= 70 psf" is Oregon's threshold, not the row's meaning. */
export function prescriptiveCriterionCatalog(): Array<{ key: PrescriptiveCriterionKey; label: string }> {
  const empty = { parserSnapshot: {} } as unknown as ProjectRecord;
  return evaluatePrescriptiveCriteria(empty, {}, { jurisdictionOnly: true }).map(({ key, label }) => ({ key, label }));
}

function yesNoFlag(raw: string): PrescriptiveAnswer {
  const v = raw.toLowerCase();
  if (!v) return "[verify]";
  if (/\b(yes|y|true|conventional|light[-\s]?frame)\b/.test(v)) return "Yes";
  if (/\b(no|n|false)\b/.test(v)) return "No";
  return "[verify]";
}

/** Evaluate every prescriptive-screen criterion from parsed data (Yes/No/[verify]). */
export function evaluatePrescriptiveCriteria(
  project: ProjectRecord,
  limits: PrescriptiveLimitInputs = {},
  /** jurisdictionOnly: evaluate against `limits` ALONE — no Oregon defaults underneath. Outside
   *  Oregon (and for an unknown state) a form's prescriptive box must never attest compliance with
   *  Oregon's thresholds (leak sweep wrong-kind-prescriptive-oregon-limits-any-state): a row whose
   *  limit the jurisdiction never published answers [verify] (blank), as resolvePermitPath does. */
  opts: { jurisdictionOnly?: boolean } = {},
): PrescriptiveCriterion[] {
  // The defaults underneath are the criteriaDefault permit-path record's limits (data, draft 14).
  const L: PrescriptiveLimitInputs = opts.jurisdictionOnly ? { ...limits } : { ...criteriaDefaultLimits(), ...limits };
  const rows: PrescriptiveCriterion[] = [];
  const NO_LIMIT = "no prescriptive limit on file for this jurisdiction — verify";

  // Numeric "<= limit" criterion: Yes when parsed and within, No when over, else verify. With no
  // limit on file the row names no number and answers [verify].
  const maxRow = (key: PrescriptiveCriterionKey, what: string, snapKey: string, limit: number | undefined, unit: string, fmt: (n: number) => string): void => {
    const label = limit == null ? `${what} within the prescriptive limit` : `${what} <= ${fmt(limit)}`;
    const n = num(project, snapKey);
    if (limit == null) rows.push({ key, label, answer: "[verify]", detail: n == null ? `${what} not parsed; ${NO_LIMIT}` : `${n} ${unit}; ${NO_LIMIT}` });
    else if (n == null) rows.push({ key, label, answer: "[verify]", detail: `${label} not parsed` });
    else rows.push({ key, label, answer: n <= limit ? "Yes" : "No", detail: `${n} ${unit} (limit ${limit} ${unit})` });
  };

  // Roof-mounted PV.
  const mounting = snap(project, "mounting").toLowerCase();
  rows.push({
    key: "roofMount",
    label: "Roof-mounted PV",
    answer: mounting ? (/roof/.test(mounting) && !/ground|pole/.test(mounting) ? "Yes" : "No") : "[verify]",
    detail: mounting || "mounting not parsed",
  });

  // Conventional light-frame construction.
  const lf = yesNoFlag(snap(project, "lightFrame"));
  rows.push({
    key: "lightFrame",
    label: "Conventional light-frame construction",
    answer: lf,
    detail: snap(project, "lightFrame") || snap(project, "framingType") || "light-frame flag not parsed",
  });

  // Risk category I or II (residential).
  const rc = snap(project, "riskCategory").toUpperCase().replace(/[^IV]/g, "");
  rows.push({
    key: "riskCategory",
    label: "Risk Category I or II",
    answer: rc ? (rc === "I" || rc === "II" ? "Yes" : "No") : "[verify]",
    detail: rc ? `Category ${rc}` : "risk category not parsed",
  });

  maxRow("snowLoad", "Ground snow load", "snow", L.maxGroundSnowPsf, "psf", (n) => `${n} psf`);
  // THE SNOW ROW KEYS ON GROUND SNOW (#336). When the sheets label the parsed value ROOF snow (on one
  // sheet, or on every sheet that states it), the row has not read a ground snow load: it answers
  // [verify], never Yes. A No stays a No (a ground snow load is the larger of the two).
  const snowRow = rows[rows.length - 1];
  const snowIssue = snowRow.answer === "Yes" ? readSnowLabels(planSheets(project), num(project, "snow")) : null;
  if (snowIssue) {
    snowRow.answer = "[verify]";
    snowRow.detail = `${snowRow.detail}; ${describeSnowLabelIssue(snowIssue)}: confirm the ground snow load, or check with an engineer`;
  }

  // Wind exposure.
  const wind = snap(project, "wind").toUpperCase().replace(/[^A-D]/g, "");
  const exposures = L.allowedWindExposures?.length ? L.allowedWindExposures : null;
  rows.push({
    key: "windExposure",
    label: exposures ? `Wind exposure ${exposures.join(" or ")}` : "Wind exposure within the prescriptive limit",
    answer: !exposures ? "[verify]" : wind ? (exposures.includes(wind) ? "Yes" : "No") : "[verify]",
    detail: !exposures ? `${wind ? `Exposure ${wind}` : "wind exposure not parsed"}; ${NO_LIMIT}` : wind ? `Exposure ${wind}` : "wind exposure not parsed",
  });

  // Ultimate design wind speed vs exposure-specific cap.
  const windSpeed = num(project, "windSpeed");
  const speedCap = wind === "B" ? L.maxWindSpeedMphExpB : L.maxWindSpeedMphExpC;
  if (windSpeed == null) rows.push({ key: "windSpeed", label: "Ultimate design wind speed within prescriptive cap", answer: "[verify]", detail: "wind speed not parsed" });
  else if (speedCap == null) rows.push({ key: "windSpeed", label: "Ultimate design wind speed within prescriptive cap", answer: "[verify]", detail: `${windSpeed} mph; ${NO_LIMIT}` });
  else rows.push({
    key: "windSpeed",
    label: "Ultimate design wind speed within prescriptive cap",
    answer: windSpeed <= speedCap ? "Yes" : "No",
    detail: `${windSpeed} mph (limit ${speedCap} mph for Exp ${wind || "C"})`,
  });

  maxRow("rafterSpacing", "Rafter/truss spacing", "roofRafterSpacing", L.maxRafterSpacingIn, "in", (n) => `${n} in. o.c.`);
  maxRow("deadLoad", "PV dead load", "deadLoad", L.maxPvDeadLoadPsf, "psf", (n) => `${n} psf`);
  maxRow("moduleHeight", "Module height above roof", "moduleHeightAboveRoof", L.maxModuleHeightIn, "in", (n) => `${n} in.`);
  maxRow("roofLayers", "Existing roofing layers", "roofLayers", L.maxRoofLayers, "layer(s)", (n) => `${n}`);

  return rows;
}

// ---------------------------------------------------------------------------
// WHAT PATH DOES A PUBLISHED LINE CLAIM TO BE ABOUT?
//
// The AHJ publishes two applications and you file one; it also publishes two
// FEES and you owe one. The document half of that pair has been path-scoped for
// a while (formApplicationKind / formAllowedForPath in ahjForms.ts). The fee
// half was not, and on a live Coos Bay project the two halves said opposite
// things on the same screen: the blocker panel demanded a PE stamp and a sealed
// engineering letter (engineered path) while the fee card quoted $200 off a row
// whose own label reads "Solar Permit (when required) – PRESCRIPTIVE PATH
// System" and whose own notes say engineered installs are charged from a
// different table by valuation. This is that gate, for the fee side.
//
// THE ENGINEERED TEST RUNS FIRST, AND THAT ORDER IS THE WHOLE CORRECTNESS OF
// THIS FUNCTION — the same rule, for the same reason, as formApplicationKind's
// header states: "Non-Prescriptive" CONTAINS "prescriptive". Test /prescriptive/
// first and every line the AHJ titles with its own word for ENGINEERED comes
// back "prescriptive", which is the inverted gate rebuilt on the money side.
//
// WHY THIS IS NOT formApplicationKind, and must not be "deduplicated" into it:
//
//   1. IMPORT CYCLE. ahjForms.ts imports feeSchedules.ts (findFeeScheduleForProject).
//      feeSchedules.ts needing a classifier from ahjForms.ts would close that
//      loop. permitPath.ts imports nothing but the shared types, so it is the
//      side of the edge a shared classifier can live on.
//   2. "STRUCTURAL" MEANS SOMETHING ELSE HERE. formApplicationKind reads
//      /structural/ as the engineered application, which is right for a FORM
//      NAME. On a fee row "structural" is the DISCIPLINE (FeeDiscipline:
//      structural vs electrical vs combo) and says nothing about the path — the
//      City of Coos Bay row IS the structural permit AND is prescriptive-only.
//      A label reading "Solar structural permit, prescriptive path" would
//      classify engineered under formApplicationKind and invert the gate again.
//
// LABELS ONLY — NEVER NOTES. A bracket's label is the jurisdiction's own wording
// for THAT line, at the grain of the claim. Notes are prose ABOUT the row and
// routinely discuss both paths in one breath: the live City of Coos Bay row's
// notes read "Prescriptive path only. NONPRESCRIPTIVE (engineered) installs are
// charged from the Structural Permit Fee table by valuation …" — every
// engineered word in the table sits in the notes of a PRESCRIPTIVE row. Any
// classifier pointed at that blob reports "engineered" and hands the engineered
// project the prescriptive fee it was built to refuse. feePathScope.test.ts
// holds that exact row as a fixture so the rule is enforced, not just written.
// ---------------------------------------------------------------------------

/** "" means the line makes NO claim about the path, which is the ordinary case
 *  and is compatible with either one — the same convention formApplicationKind
 *  uses for null. Never a guess. */
export type PathWordingScope = "prescriptive" | "engineered" | "";

/** Does this published line's own wording scope it to one of the two mutually
 *  exclusive permit paths? Engineered is tested FIRST — see the header. */
export function pathWordingScope(label: string | null | undefined): PathWordingScope {
  const n = String(label ?? "").toLowerCase();
  // REGEX LITERALS, not strings joined into a RegExp — "\b" inside a JS string
  // literal is a BACKSPACE character, and this module has shipped that bug once
  // already (see hasStampedStructuralEvidence above).
  if (/\bnon-?\s*prescriptive\b|\bengineered\b/.test(n)) return "engineered";
  if (/\bprescriptive\b/.test(n)) return "prescriptive";
  return "";
}

/** Does a line scoped THIS way contradict a project resolved to THAT path?
 *
 *  Deliberately the same shape and the same weakness as ahjForms'
 *  formContradictsPath: only an AFFIRMATIVE contradiction counts. An UNKNOWN
 *  path contradicts nothing (we have not decided, so we cannot say the row is
 *  wrong) and a line that claims no path contradicts nothing either. */
export function pathWordingContradicts(scope: PathWordingScope, path: PermitPath): boolean {
  if (!scope) return false;
  if (path !== "prescriptive" && path !== "engineered") return false;
  return scope !== path;
}

/** One-line human callout summarizing the path + its fee/review implications. */
export function permitPathCallout(res: PermitPathResolution): string {
  if (res.standardReview && res.needsEngineeredDocs) {
    return "Stamped structural review — the plan set / operator calls for an engineered (PE-stamped) structural design. File the AHJ's building application with the PE-stamped plan set and the sealed structural engineering letter/calcs attached; this jurisdiction publishes one building application (no simplified rooftop-PV route on file), so there is nothing else to choose.";
  }
  if (res.standardReview) {
    return "Standard structural review — this jurisdiction has no prescriptive rooftop-PV path on file, so there is no prescriptive-vs-engineered choice to make. File its building/structural application with the roof framing + attachment detail; a PE-sealed letter only where its own rule requires one.";
  }
  if (res.path === "prescriptive") {
    return "Prescriptive path — upload ONLY the prescriptive application. Meets prescriptive code, no plan review, reduced permit fee. Do NOT also upload the structural application.";
  }
  if (res.path === "engineered") {
    return "Engineered (non-prescriptive) path — upload ONLY the structural application. Requires plan review, full structural fees, and a PE-stamped plan set + structural engineering letter/calcs. Do NOT also upload the prescriptive application.";
  }
  return "Permit path not yet confirmed — choose prescriptive vs engineered before building the AHJ application. They are mutually exclusive; upload only one.";
}
