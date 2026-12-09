import type { AhjProcessProfile, CodeReference, NecEditionRequirements, ProjectRecord, ReviewerFinding, ReviewerFindingEvidence, StructureTypeFact } from "../../shared/src/types";
import { batteryStatus, isPlaceholderBatteryModel } from "../../shared/src/batteryControls";
import { acSizesDisagree, inverterAcFromPlan, inverterAcMissingInputs, threePhaseService } from "./sizesAgree";
import { notCheckedRecord, passRecord, withheldReading } from "./checkRecords";
import type { EffectiveCodeContext } from "./codeProfiles";
import { FIRE_PATHWAY_PATTERNS, packageShowsSld } from "./projectEvidence";
import { evaluateElectricalSizingFindings } from "./electricalSizing";
import { FEEDER_TAP_WORDS, SUPPLY_SIDE_WORDS } from "./pvOutputOcpd";
import { evaluateEeroFindings, evaluatePolicyFindings, readFireAccessFacts } from "./fireAccess";
import { evaluateWireTableFindings } from "./wireTableArithmetic";
import { evaluateAmendmentFindings } from "./amendmentChecks";
import { evaluateEssFindings } from "./essReview";
import { evaluatePriorCorrectionFindings } from "./ahjReviewRules";
import { pathWordingScope, resolvePermitPath, stampedEngineeringInPackage, usStateCode } from "./permitPath";
import { classifyRoofCovering, statedRoofDeadLoads, tileAttachmentFromText, tileAttachmentMethodOf, TILE_MIN_ROOF_DEAD_LOAD_PSF } from "./roofCovering";
import {
  evaluateDesignCriteriaFindings,
  evaluateFirePathwayFindings,
  classifyAttachmentSpacings,
  extractAttachmentSpacings,
  fieldRuleBasis,
  packageTextSources,
  PARSED_FIELDS_SOURCE,
  residentialCodeRef,
  sheetTextSources,
  type DesignTextSource,
} from "./designCriteria";
import { adoptedNecEdition, necEditionRequirements, NEC_EDITION_REQUIREMENTS } from "./necEditions";
import { moduleLevelElectronicsEquipment, type ModuleLevelElectronicsEvidence } from "./moduleLevelElectronics";
import { designText, mountKind, type MountKind } from "./mountKind";
import { readBallastedRacking } from "./ballastRacking";
import { INTAKE_STRUCTURE_SOURCE, readStructureFields } from "./structureTypeField";
import { microEvidenceSupersededIn } from "./normalize";
import { engineerSealStates, stateName } from "./engineerSeal";
import { readPlanFraming } from "./planFraming";
import { roofPlanUnreadFinding } from "./roofPlanRead";
import { describeQuotes, describeSnowLabelIssue, planSheets, readDeckMount, readSnowLabels, type PlanSheet, type SheetQuote } from "./planAttachmentRead";
import { loadTableMathIssues, moduleWeightIssues, readDatasheetModuleWeight, readLoadTables, type LoadTableIssue } from "./planLoadTable";
import { readNecEditionCitations, readOtherMethodItems, readRapidShutdownStatements, readServiceLocationConflicts, readSupplySideDisconnectRating } from "./planConsistency";
import { BRANCH_COUNTS_FINDING_ID, branchCountIssues, type BranchCountIssue, type BranchLabel } from "./branchCounts";
import type { JobScope } from "../../shared/src/types";
import { scopeHasNewPv } from "./jobScope";
export { designText, engineeredGroundMount, groundMountFromField, isGroundMount, mountAdjective, mountKind, mountKindForProject, type MountKind } from "./mountKind";

const oregonElectrical2023: CodeReference = {
  code: "2023 OESC / 2023 NEC",
  section: "Articles 690 and 705",
  title: "Solar PV and interconnected power production sources",
  adoptionScope: "Oregon electrical submittals; verify local adopted NEC cycle outside Oregon.",
  sourceUrl: "https://www.oregon.gov/bcd/codes-stand/pages/electrical.aspx",
  note: "Oregon BCD lists the 2023 Oregon Electrical Specialty Code as effective Oct. 1, 2023 and based on the 2023 NEC.",
};

const rapidShutdown: CodeReference = {
  code: "NEC",
  section: "690.12",
  title: "Rapid shutdown of PV systems on buildings",
  adoptionScope: "Rooftop/building-mounted PV where the AHJ has adopted NEC rapid shutdown provisions.",
  sourceUrl: "https://www.oregon.gov/bcd/codes-stand/pages/electrical.aspx",
  note: "Use the locally adopted NEC edition and amendments for exact label/control wording.",
};

const powerSourceDirectory: CodeReference = {
  code: "NEC",
  section: "705.10",
  title: "Identification of power sources",
  adoptionScope: "Interconnected PV systems.",
  sourceUrl: "https://www.oregon.gov/bcd/codes-stand/pages/electrical.aspx",
  note: "Plan sets should include a permanent directory/placard concept where required by the adopted NEC.",
};

const loadSideInterconnection: CodeReference = {
  code: "NEC",
  section: "705.12",
  title: "Load-side source connections",
  adoptionScope: "PV connected on the load side of service equipment.",
  sourceUrl: "https://codes.iccsafe.org/s/ISEP2021P1/national-electrical-code-nec-solar-provisions/ISEP2021P1-NEC-Sec705.12",
  note: "Verify against the adopted NEC edition; plan reviewers commonly expect bus/main/PV breaker math to be explicit.",
};

const supplySideInterconnection: CodeReference = {
  code: "NEC",
  section: "705.11",
  title: "Supply-side source connections",
  adoptionScope: "PV connected ahead of the service disconnect or by line-side tap.",
  sourceUrl: "https://www.oregon.gov/bcd/codes-stand/pages/electrical.aspx",
  note: "Show the tap point, disconnect/OCPD, conductor routing, utility coordination, and service equipment details.",
};

const roofLoads: CodeReference = {
  code: "IRC / ORSC",
  section: "R324.4.1",
  title: "Rooftop-mounted photovoltaic systems and roof loads",
  adoptionScope: "One- and two-family residential rooftop PV, subject to local amendments.",
  sourceUrl: "https://codes.iccsafe.org/content/IRC2021P1/chapter-3-building-planning",
  note: "Roof structure, dead load, live load, and attachment assumptions must be shown clearly enough for review.",
};

const roofAccess: CodeReference = {
  code: "IRC",
  section: "R324.6",
  title: "Roof access and pathways for PV systems",
  adoptionScope: "Residential rooftop PV where adopted by the AHJ.",
  sourceUrl: "https://codes.iccsafe.org/s/IRC2021P2/chapter-3-building-planning/IRC2021P2-Pt03-Ch03-SecR324.6.1",
  note: "Use the local code cycle and fire official amendments for pathway/setback dimensions and exceptions.",
};

const fireAccess: CodeReference = {
  code: "IFC",
  section: "1205.2",
  title: "Access and pathways for PV systems",
  adoptionScope: "Fire-code review for rooftop PV.",
  sourceUrl: "https://codes.iccsafe.org/s/IFC2021P1/chapter-12-energy-systems/IFC2021P1-Pt03-Ch12-Sec1205.2",
  note: "Pathways should be placed over structurally capable roof areas with minimal obstructions.",
};

const oregonPrescriptive: CodeReference = {
  code: "ORSC / OSSC",
  section: "Oregon Prescriptive Rooftop-Mounted Solar PV Checklist",
  title: "Oregon prescriptive rooftop PV installation screening",
  adoptionScope: "Oregon residential and commercial prescriptive rooftop PV path.",
  sourceUrl: "https://www.washingtoncountyor.gov/lut/building-services/documents/solar-checklist/download?inline=",
  note: "Common screens include PV dead load, ground snow load, wind exposure, roof slope, and framing spacing/span evidence.",
};

// AN ENGINEER'S SEAL IS VALID ONLY IN THE STATE THAT REGISTERED THE ENGINEER (#595). Every state
// licenses engineers to practise within its own borders (Oregon: OSBEELS under ORS chapter 672), so
// the seal on a job's engineering must be that job's state's. The per-state cited record of this rule
// is #595's second PR (seeded state data); until then this reference states the rule itself.
const engineerSealJurisdiction: CodeReference = {
  code: "State engineering registration law",
  section: "Seal of the state of registration",
  title: "An engineer's seal is valid only in the state that registered the engineer",
  adoptionScope: "Every US state (Oregon: OSBEELS, ORS chapter 672).",
  sourceUrl: "",
  note: "The per-state citation lands with #595's state record (seeded, cited data).",
};

const portlandRafterSpan: CodeReference = {
  code: "OSSC",
  section: "Table 2308.7.2(1)",
  title: "Rafter span tables used by Portland solar worksheet",
  adoptionScope: "Portland-style prescriptive rafter span review; useful baseline for Oregon AHJ review.",
  sourceUrl: "https://www.portland.gov/ppd/documents/solar-worksheet/download",
  note: "Show rafter size, spacing, species/grade, span, roof slope, and support conditions when using a prescriptive path.",
};

const essReference: CodeReference = {
  code: "NEC / IRC / IFC",
  section: "NEC 706; IRC R328; IFC 1207",
  title: "Energy storage system installation and location",
  adoptionScope: "Battery/ESS projects; verify adopted editions and local fire amendments.",
  sourceUrl: "https://codes.iccsafe.org/content/IFC2021P1/chapter-12-energy-systems",
  note: "ESS comments are conservative because exact adopted section numbering varies by state and code cycle.",
};

function str(project: ProjectRecord, key: string): string {
  const value = project.parserSnapshot[key];
  return typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
}

// A FIELD WITH TWO NUMBERS IN IT IS NOT A NUMBER.
//
// This used to delete every non-digit and parseFloat whatever was left, so a rating that
// carried a note became the CONCATENATION of its numbers. The live book holds a real example:
// pvBreaker "50A (fuses in 60A AC disconnect at line-side tap)" read as 5060 amps. It fails in
// both directions, which is what makes it dangerous rather than merely wrong:
//   - busRating "200A (Note 3)" -> 2003, so a genuine 200A/200A/60A violation (260A against a
//     240A allowance) sits far below 120% of 2003 and the blocker goes SILENT;
//   - mainBreaker "175A (2 of 2)" -> 17522, so a COMPLIANT design is blocked, with the report
//     printing "17522A main" to the operator.
//
// So: one number means one number. Several numbers with exactly one carrying an amp unit means
// that one — "50A (fuses in 60A AC disconnect)" is unambiguous to a human and should be to us.
// Anything still ambiguous returns null, which routes to city.elec.load-side-calc-missing
// ("ratings not readable") instead of a confident calculation on a fabricated figure. An
// unknown must not read as a number.
export function parseRating(raw: string): number | null {
  const numbers = raw.match(/-?\d+(?:\.\d+)?/g);
  if (!numbers || numbers.length === 0) return null;
  if (numbers.length === 1) {
    const only = Number.parseFloat(numbers[0]);
    return Number.isFinite(only) ? only : null;
  }
  // Several numbers: let the UNITS disambiguate, but only when they point at exactly one.
  // "50A (fuses in 60A AC disconnect)" names two currents and stays ambiguous; "200A, 120/240V"
  // names one current and a voltage, so the current wins. Volts are deliberately absent from
  // this list — a service voltage is never the rating any of these rules is asking for, and
  // admitting it would re-ambiguate every field that states one.
  const united = [...raw.matchAll(/(-?\d+(?:\.\d+)?)\s*(?:A\b|AMPS?\b|PSF\b|PCF\b|MPH\b|FT\b|FEET\b|IN\b|INCH(?:ES)?\b)/gi)].map((m) => m[1]);
  const distinct = [...new Set(united)];
  if (distinct.length === 1) {
    const value = Number.parseFloat(distinct[0]);
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

function num(project: ProjectRecord, keys: string[]): number | null {
  for (const key of keys) {
    const raw = str(project, key);
    if (!raw) continue;
    const value = parseRating(raw);
    if (value != null) return value;
  }
  return null;
}

// WHAT A BALLAST PLAN CONTAINS (#689 3d): the layout or schedule of the ballast, its weights, the
// manufacturer's ballast calculation, or the anchorage/seismic restraint. The bare word "ballast" is the
// TRIGGER, never the evidence: a set that only says "ballasted racking" has said nothing about it.
const BALLAST_PLAN_PATTERNS: RegExp[] = [
  /ballast\w*\s*(?:layout|plan|schedule|map|calc\w*|design|weight|block\s*(?:count|weight|layout)|tray|bay)/i,
  /\bblock\s*(?:count|weight|layout|schedule)/i,
  /ballast\w*[^.\n]{0,60}?\b\d+(?:\.\d+)?\s*(?:lbs?|pounds|psf)\b/i,
  /\b\d+(?:\.\d+)?\s*(?:lbs?|pounds)\s+(?:of\s+)?ballast/i,
  /\banchorage\b/i,
  /\bseismic\s*(?:anchor\w*|restraint|attachment|tie.?down)/i,
];

// THE DECLARED DC SIZE IS A ROUNDED FIGURE (#689 3c). A flat 0.15 kW tolerance blocked a set whose
// 455 x 550 W modules make 250.25 kW against a declared "250 kW" (0.1%): the designer wrote the size to
// the kilowatt, and 250.25 kW written to the kilowatt IS 250. The tolerance is now what the declared
// figure can round away, at the precision it is written in — half a unit of its last digit ("250" ->
// 0.5 kW, "8.36" -> 0.005 kW) — or the 0.15 kW it has always allowed, whichever is looser. It stays
// strict for a COUNT error: a gap of a whole module or more is never rounding, so a figure written
// coarser than one module ("8" for 20 x 400 W) cannot absorb a miscounted module (21 x 400 W = 8.4 kW
// still blocks). Nothing here is keyed to a place: it is arithmetic on the set's own numbers.
const DC_SIZE_FLOOR_KW = 0.15;

/** The declared DC size as it is WRITTEN, so its precision can be read: the snapshot's own dcKw text
 *  when it states the same figure, else the number itself (a parser number loses trailing zeros:
 *  "8.00" arrives as 8 — read as written to the kilowatt, and the one-module bound still holds). */
function declaredDcText(project: ProjectRecord, dcKw: number): string {
  const raw = str(project, "dcKw");
  return raw && parseRating(raw) === dcKw ? raw : String(dcKw);
}

/** Decimal places the figure is written to: "250" -> 0, "8.36 kW" -> 2, "8.000" -> 3. */
function writtenDecimals(text: string): number {
  const m = text.replace(/,/g, "").match(/\d+(?:\.(\d+))?/);
  return m?.[1]?.length ?? 0;
}

/** Does the modules' DC agree with the declared figure? Within the 0.15 kW floor, or within the
 *  declared figure's own rounding AND short of one whole module. */
export function dcSizeAgrees(calculatedKw: number, declaredKw: number, declaredText: string, moduleKw: number): boolean {
  const gap = Math.abs(calculatedKw - declaredKw);
  const EPS = 1e-9; // binary fractions: 455 * 550 / 1000 is not exactly 250.25
  if (gap <= DC_SIZE_FLOOR_KW + EPS) return true;
  const halfUnit = 0.5 * 10 ** -writtenDecimals(declaredText);
  // A tie rounds away from the declared figure (250.5 written to the kilowatt is 251), so strictly less.
  return gap < halfUnit - EPS && gap < moduleKw - EPS;
}

function hasAny(text: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

// "IS THIS OREGON" IS THE PROJECT'S STATE, NOTHING ELSE (leak-fix-forms F4, forms skeptic note 3):
// usStateCode(state) === "OR". A blank state is UNKNOWN — never Oregon guessed from a place name
// ("Salem", "Portland", "Washington County" exist in many states) or from a profile row.
function isOregon(project: ProjectRecord, _profile: AhjProcessProfile | null): boolean {
  return usStateCode(project.state) === "OR";
}

// IS THIS ON A ROOF? — the one mount predicate (mountKind / mountKindForProject) and the adjective it
// is written with (mountAdjective) live in mountKind.ts, so permitPath, requiredDocuments and
// applicationDocs ask the same question without importing this module (which imports permitPath).
// Re-exported here for the callers that always read it from here.


/** True when the array sits on a roof and the roof rule family applies. */
export function isRoofMounted(project: ProjectRecord, allText: string): boolean {
  const kind = mountKind(project, allText);
  return kind === "roof" || kind === "unknown";
}

/** NEC 690.12 governs PV on BUILDINGS — a ground/pole array is not on one; a carport may be. */
export function rapidShutdownApplies(project: ProjectRecord, allText: string): boolean {
  return mountKind(project, allText) !== "ground";
}

// Same reasoning, same shape: the engine's plan-set pass raises its own rapid-shutdown finding
// and had no idea what MLPE is, so a microinverter design collected a BLOCKER there while this
// module correctly softened its own finding to a warning. The two are paired on
// topic:rapid-shutdown, and once dedupe started ranking by severity the blocker won — a design
// that satisfies NEC 690.12 inherently was hard-blocked for a labelling gap.
export function isMlpeDesignForProject(project: ProjectRecord): boolean {
  return mlpeDesign(project, designText(project), packageTextSources(project)).mlpe;
}

// Module-level power electronics (microinverters / RSD-integrated optimizers) provide
// inherent module-level rapid shutdown under NEC 690.12. When the design is MLPE-based,
// a missing RSD plan callout is a labeling/documentation gap — not a missing-equipment
// blocker that should stop staging.
// A BRAND NAME IS NOT AN INVERTER TOPOLOGY. MLPE satisfies NEC 690.12 inherently, so an MLPE
// design has its rapid-shutdown finding softened from blocker to warning — which means getting
// this wrong DOWNGRADES a safety blocker. The old test scanned the whole plan text for brands,
// and Enphase makes batteries: measured, a SolarEdge string-inverter system carrying an Enphase
// IQ Battery was reclassified as MLPE and had its blocker softened.
//
// So the INVERTER FIELDS decide when they exist — brand names are meaningful there, because
// that field names the inverter. The plan text is only a fallback for a parse that captured no
// inverter at all, and the fallback asks for topology words rather than brands, since every one
// of those brands also sells storage.
const MLPE_TOPOLOGY = [
  /micro.?inverter/i,
  /\bmlpe\b/i,
  /module.level (power electronics|shutdown|rapid shutdown)/i,
];
// An Enphase micro is named by its model family as often as by the make: "IQ8M-72-2-US", "IQ8A",
// "IQ7PLUS". `\biq\s?[678]\b` never matched those — the digit and the suffix letter are both word
// characters — so a field holding just the model read as a string design and was hard-blocked
// (#213). The suffix is letters only, so "IQ Battery 5P" (no digit after IQ) stays out.
const ENPHASE_MICRO = /enphase|\biq\s?[678](?:[a-z]+)?\b/i;
// A MICRO IS NAMED BY ITS MODEL FAMILY TOO (#270, Helm re-review on PR #274). A person correcting the
// micro to a different micro ("the micros are HMS-2000-4T") records a supersession, and from then on
// only the inverter fields answer — so a model with no make in it (Hoymiles HM/HMS/HMT, APsystems
// DS3/QS1/EZ1/YC, Enphase M215/M250) must still read as a micro, or a correct human statement fires
// the rapid-shutdown blocker. Read from the inverter fields only, never the sheets (the fallback below
// asks for topology words).
const MICRO_MODEL_FAMILIES = [
  /\bhm[st]?-?\d/i,
  /\bds3/i,
  /\bqs1\b/i,
  /\bez1\b/i,
  /\byc\d{3,4}\b/i,
  /\bm2(?:15|50)\b/i,
];
const MLPE_INVERTER_BRANDS = [
  ENPHASE_MICRO,
  /ap\s?systems|apsystems/i,
  ...MICRO_MODEL_FAMILIES,
  /hoymiles/i,
  /tigo\s?(ts4|rsd)/i,
];

// RSD-INTEGRATED OPTIMIZERS ARE MLPE TOO (#213). The policy above always said so, but nothing here
// read optimizers: a SolarEdge string inverter with an S440 on every module came out a plain string
// design and its edition-evidence finding went to a blocker once the profile was verified. The
// optimizer EQUIPMENT (a model field, or a schedule line with a quantity and an optimizer model) is
// read by moduleLevelElectronicsEquipment — the same predicate the Iowa worksheet asks — never the
// brand (SolarEdge sells string inverters and batteries) or the bare word (rail datasheets and city
// handouts say "optimizers"). `equipment` is that line, so the finding can cite it.
function mlpeDesign(project: ProjectRecord, allText: string, texts: DesignTextSource[]): { mlpe: boolean; equipment: ModuleLevelElectronicsEvidence } {
  const equipment = moduleLevelElectronicsEquipment(project.parserSnapshot ?? {}, texts);
  return { mlpe: equipment.present || isMicroOrMlpeInverter(project, allText), equipment };
}

// A PERSON'S "THAT IS NOT THE MICRO" OUTRANKS THE RAW MICRO EVIDENCE (#270). Both human edit doors
// write inverterModel but keep the parser's pvMicro* fields — evidence is never deleted — so joined
// here, a micro-parsed design verified to "Sunny Boy …" kept its rapid-shutdown blocker softened.
// The supersession is a recorded human statement (normalize.recordMicroSupersession), NEVER string
// inequality: the parser itself writes a Powerwall into invModel next to a micro, and a verify that
// only fixes the micro's spelling is no change of inverter (Helm rulings on PR #274). Can only turn
// MLPE off, and only on a person's word.
function microEvidenceSuperseded(project: ProjectRecord): boolean {
  return microEvidenceSupersededIn(project.parserSnapshot ?? {});
}

function isMicroOrMlpeInverter(project: ProjectRecord, allText: string): boolean {
  const superseded = microEvidenceSuperseded(project);
  const inverterText = [
    superseded ? "" : str(project, "pvMicroModel"),
    !superseded && str(project, "pvMicroQty") ? "microinverter" : "",
    str(project, "invModel"),
    str(project, "inverterModel"),
  ].filter(Boolean).join("\n");

  // An inverter is on file: it answers the question, brands included.
  if (inverterText.trim()) return hasAny(inverterText, [...MLPE_TOPOLOGY, ...MLPE_INVERTER_BRANDS]);

  // Nothing recorded — fall back to the sheets, but only on topology language.
  return hasAny(allText, MLPE_TOPOLOGY);
}

// ---------------------------------------------------------------------------
// A STATEMENT, NOT A MENTION. The three questions below (is this a manufactured home? does
// the engineering carry the load to the foundation? is the listing shown?) are each answered
// by a phrase in the package — and each phrase can appear NEGATED ("not a manufactured home",
// "no UL 2703 listing provided", "load path to the foundation not evaluated"). A negated
// phrase must not answer yes. One reader, so the three cannot disagree about what "stated"
// means.
// The negation must sit IMMEDIATELY before the phrase (at most two short words between:
// "not a manufactured home", "not listed to UL 2703") — a wider window read "engineered, not
// prescriptive, for a manufactured home" as a denial.
const NEGATION_BEFORE = /(?:\b(?:not|no|never|without|missing|lacks?|lacking|other\s+than|excluding|except|isn'?t)\s+(?:[a-z]+\s+){0,2}|\bnon[-\s]?)$/i;
// "NOT USED" denies only DIRECTLY after the mention (#242: "690.12(B)(2)(3) - NOT USED",
// "… (NOT USED)", "… IS NOT USED"), like "N/A" and "NONE". Never in the 30-character window:
// affirmedIn joins whitespace, so the next schedule row ("EV CHARGER: N/A", "HOA: N/A") would
// deny a real mention before it. A dash before a bare "NO" denies only when the NO stands alone:
// "MOBILE HOME - NO BASEMENT" and "RSD INITIATOR - NO ACCESS RESTRICTIONS" affirm the mention, and
// so does the number abbreviation "NO. 1" ("RAPID SHUTDOWN INITIATOR - NO. 1 AT MAIN SERVICE").
// "NOT APPLICABLE", "MISSING", "EXCLUDED" and "BY OTHERS" read only the mention's own cell (#271):
// see CELL_DENIAL_AFTER.
const NEGATION_AFTER = /^[^.;]{0,30}?\b(?:not\s+(?:provided|shown|found|included|listed|evaluated|verified|checked|analy[sz]ed|addressed))\b|^\s*[?:]?\s*(?:no|n\/a|none|not\s+used)\b|^\s*[?:\u2013\u2014-]?\s*\(?\s*(?:is\s+)?(?:n\/a|none|not\s+used)\b|^\s*[\u2013\u2014-]\s*no(?=\s*(?:$|[;,)]|\.(?!\s*\d)))/i;
// THE MENTION'S OWN CELL (#271). These four words used to deny anywhere in the 30-character
// window, and affirmedIn joins whitespace — so "LISTED RSD EQUIPMENT" followed by the next row,
// "EV CHARGER: NOT APPLICABLE", read as one denied cell. The line break is gone by then (the
// package texts arrive flattened), so the cell is read from the words themselves. The denial counts:
//   - with no separator crossed: "UL 2703 LISTING MISSING", "RSD EQUIPMENT BY OTHERS" — a colon,
//     an en/em dash or a spaced hyphen starts another label's value; or
//   - after ONE separator, when everything before it is the mention's own label running on
//     ("LISTED RSD EQUIPMENT: NOT APPLICABLE", "UL 2703 LISTING - MISSING", "(… ): EXCLUDED").
//     Another row's label ("EV CHARGER:", "TRENCHING:") is not one of those words. The label also
//     runs on through its own joiners (Helm on #284): a parenthetical ("LISTED RSD EQUIPMENT (SEE
//     NOTE 4): BY OTHERS", "MANUFACTURED HOME (HUD): NOT APPLICABLE") and a slash naming an
//     alternative ("EQUIPMENT/DEVICES", "MANUFACTURED HOME / MOBILE HOME"). A slash never starts
//     another row, so up to three words after it belong to this label.
//     Missing a joiner here is the unsafe direction: the denied mention reads as affirmed and the
//     gap it should raise (690.12(B)(2)) is missed.
//     After the separator, the value cell may carry words before the denial word ("PROVIDED BY
//     OTHERS", "TO BE VERIFIED BY OTHERS", "CURRENTLY MISSING"), up to 25 characters that do not
//     cross another separator (CELL_VALUE_LEAD; Helm re-review on #284). Only "is"/"are" used to be
//     allowed, so "LISTED RSD EQUIPMENT: PROVIDED BY OTHERS" read as affirmed. The lead does not
//     enter a parenthetical unless the denial opens it: "INSTALLED (BATTERY BY OTHERS)" is about
//     the battery, "SUPPLIED (BY OTHERS)" is this cell's own denial.
//     A second label joined with "&", "AND"/"OR", a comma or "+" ("LISTED RSD EQUIPMENT & LABELS:
//     BY OTHERS") is the same label running on — the joiners STORAGE_RUN_THEN_DENIAL already takes.
const CELL_LABEL_WORD = String.raw`(?:equipment|system|systems|device|devices|switch|initiator|listing|listings|listed|label|labels|hardware|components?|units?|certificat(?:e|ion)|documentation|details|specs?|sheets?|letter|calcs?|calculations?|modules?|racking|mounting|placards?|location|analysis|gateway|anchoring|package|installation|scope|supply)(?:-[a-z]+)?`;
const CELL_LABEL_RUN = String.raw`(?:(?:\s*(?:&|,|\+)\s*|\s+(?:and|or)\s+|\s+)${CELL_LABEL_WORD}\b|\s*\([^()]{0,30}\)|\s*\/\s*[a-z0-9][\w-]*(?:\s+[a-z0-9][\w-]*){0,2})*`;
const CELL_DENIAL_WORD = String.raw`(?:not\s+applicable|missing|excluded|by\s+others)`;
const CELL_VALUE_LEAD = String.raw`(?:(?!\s-\s)[^.;:\u2013\u2014(]|\((?=\s*${CELL_DENIAL_WORD})){0,25}?`;
const CELL_DENIAL_AFTER = new RegExp(
  String.raw`^(?:(?!\s-\s)[^.;:\u2013\u2014]){0,30}?\b${CELL_DENIAL_WORD}\b`
  + String.raw`|^${CELL_LABEL_RUN}\s*\)?\s*[?:\u2013\u2014-]\s*\(?${CELL_VALUE_LEAD}\b${CELL_DENIAL_WORD}\b`,
  "i",
);

export interface Affirmed {
  source: string;
  excerpt: string;
}

/** An extra, question-specific "this mention is not a statement" test (see notAboutThisStructure). */
type MentionGuard = (text: string, index: number, matched: string) => boolean;

function affirmedIn(sources: DesignTextSource[], patterns: RegExp[], notAStatement?: MentionGuard): Affirmed | null {
  for (const s of sources) {
    const text = String(s.text || "").replace(/\s+/g, " ");
    for (const pattern of patterns) {
      const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
      let m: RegExpExecArray | null;
      while ((m = re.exec(text))) {
        if (m[0].length === 0) { re.lastIndex++; continue; }
        const before = text.slice(Math.max(0, m.index - 40), m.index);
        const after = text.slice(m.index + m[0].length, m.index + m[0].length + 40);
        if (NEGATION_BEFORE.test(before) || NEGATION_AFTER.test(after) || CELL_DENIAL_AFTER.test(after) || /\b(?:not|no|without)\b/i.test(m[0])) continue;
        if (notAStatement?.(text, m.index, m[0])) continue;
        // The matched phrase itself, not a window: the sentence around it on a cover sheet is
        // the title block (homeowner name, address).
        return { source: s.label, excerpt: m[0].slice(0, 120) };
      }
    }
  }
  return null;
}

function affirmedEvidence(hit: Affirmed, label: string, note: string): ReviewerFindingEvidence {
  return {
    kind: hit.source === PARSED_FIELDS_SOURCE ? "field_value" : "source_excerpt",
    label,
    source: hit.source,
    excerpt: hit.excerpt,
    confidence: hit.source === PARSED_FIELDS_SOURCE ? "medium" : "high",
    pageHint: "",
    screenshotPath: "",
    verifier: hit.source === PARSED_FIELDS_SOURCE ? "parser" : "rule_engine",
    note,
  };
}

// IS THE ARRAY GOING ON A MANUFACTURED HOME?
//
// A coastal Oregon city bounced a roof-mounted design (2026-05-05): "The proposed installation
// is being placed on a manufactured home. Prescriptive code does not allow this as these
// structures are not conventionally designed to support any additional loads... revise the
// structural design to show how the new loads will be adequately transferred through the
// existing walls ... to the ground below (Cont. load path). R301.1.3 ORSC". Nothing in the
// package said so — the approved engineer letter later did ("HUD manufactured home", "2x2
// manufactured trusses @ 24\" o.c.") — and no intake field asks.
//
// "manufactur" is also the most common word on a plan set that is NOT about the house:
// "AS SHOWN IN MANUFACTURER DOCUMENTATION", "manufactured by", and "manufactured trusses" on
// an ordinary site-built roof. Those must never count. 2x2 trusses are the manufactured-home
// tell, so "2x2 manufactured trusses" does; "2x4 manufactured trusses" does not.
//
// SINGULAR NOUNS ONLY. A project is one house; "manufactured homes" / "mobile homes" is the
// generic plural of a disclaimer or a rule ("does not apply to mobile/manufactured homes",
// "NOT FOR INSTALLATION ON MOBILE HOMES", "excludes manufactured homes", "Manufactured homes
// require a separate evaluation") — each of which read as a BLOCKER before. "HUD standards" and
// "HUD-certified" are income-program words too, so HUD counts only with a housing word.
const MANUFACTURED_HOME_PATTERNS: RegExp[] = [
  /\bmanufactured\s+(?:home|dwelling|residence|house|housing\s+unit)\b/i,
  /\bmobile\s+(?:home|dwelling|residence)\b/i,
  /\b(?:single|double|triple)[-\s]?wide\s+(?:(?:manufactured|mobile)\s+)?(?:home|unit|trailer|dwelling)\b/i,
  /\bHUD[-\s]*(?:code\b|label|tag|data\s*plate|manufactured)/i,
  /\b24\s*CFR\s*(?:part\s*)?3280\b/i,
  /\b(?:home|HUD|dwelling)\s+data\s*plate\b/i,
  /\bdata\s*plate\s+(?:of|on|for)\s+(?:the\s+)?(?:home|dwelling|manufactured|mobile)\b/i,
  // "MH" is case-sensitive (a bare "MH" is also a manhole on a site plan); the dwelling word is
  // not — plan text is capitals, so "MH UNIT" / "MH HOME" must read like "MH unit".
  /\bMH\s+(?:[Hh][Oo][Mm][Ee]|[Uu][Nn][Ii][Tt]|[Dd][Ww][Ee][Ll][Ll][Ii][Nn][Gg]|[Pp][Aa][Rr][Kk])\b/,
  /\b2\s*["”]?\s*x\s*2\s*["”]?\s+(?:pre-?)?manufactured\s+truss/i,
];

// A MENTION IS NOT A STATEMENT ABOUT THIS HOUSE. Beyond the adjacent-negation reader shared with
// the other questions (affirmedIn), a manufactured-home phrase is skipped when its SENTENCE:
//   - denies applicability to it: "This letter does not apply to a manufactured home", "not for
//     installation on a mobile home", "not valid/approved/intended for ...", "excludes ..."
//     (unless the phrase is pinned to this house: "does not apply to THIS manufactured home");
//   - is a code or standard's TITLE: "2022 OREGON MANUFACTURED DWELLING AND PARK SPECIALTY CODE"
//     in a GOVERNING CODES block, "... CONSTRUCTION AND SAFETY STANDARDS";
//   - is a form: an unchecked box ("[ ] MANUFACTURED HOME [X] SITE BUILT"), or a question with
//     no answer or answered no ("... MANUFACTURED HOME OR MOBILE HOME (Y/N): N").
// The window is the sentence, not two words: that was how the disclaimers got through.
const SENTENCE_BREAK = /[.;!?]/;
// "not" + an applicability word, or "not for / not on / not to be". A bare "for" after a "not"
// is not enough: "engineered, not prescriptive, for a manufactured home" is a statement.
const APPLICABILITY_DENIED = /\b(?:not|never|nor)\b[^.;!?]{0,60}?\b(?:appl(?:y|ies|icable)|valid|approved|intended|use[ds]?|install(?:ed|ation)?|permitted|allowed|suitable|designed|rated)\b[^.;!?]*$|\bnot\s+(?:for|on|to\s+be)\b[^.;!?]*$|\bexclud\w*\b[^.;!?]*$|\bexcept(?:ing)?\b[^.;!?]*$/i;
const THIS_STRUCTURE = /(?:\b(?:this|the\s+subject|subject|the\s+existing|existing)|\(E\))\s*$/i;
// A title runs straight into its "CODE"/"STANDARDS" — "per" / "to" / "under" in between make it
// a sentence citing a code ("EXISTING MANUFACTURED HOME PER OREGON CODE"), which still counts.
const TITLE_AFTER = /^\s+(?:(?!(?:per|to|under|by|with|in|of|on)\b)[A-Za-z]+\s+){0,3}(?:specialty\s+)?(?:code|standards?|act|regulations?|program)\b/i;
// A form's box sits on one side of its label. A box BEFORE the phrase is this label's box
// ("[X] MANUFACTURED HOME [ ] SITE BUILT": the "[ ]" after belongs to SITE BUILT); only a label
// with no box before it takes the one after it ("MANUFACTURED HOME [ ]").
const BOX_BEFORE = /(\[\s*[xX✓✔]?\s*\]|[☐□☒☑■]|\(\s*[xX]?\s*\))\s*$/;
const UNCHECKED_BOX = /^(?:\[\s*\]|☐|□|\(\s*\))$/;
const UNCHECKED_AFTER = /^\s*(?:\[\s*\]|☐|□)/;
const QUESTION_AFTER = /^[^.;!]{0,60}?(\?|\(\s*y\s*\/\s*n\s*\))\s*:?\s*(?:(yes|y|no|n\/a|n)(?![a-z/]))?/i;

function notAboutThisStructure(text: string, index: number, matched: string): boolean {
  const lookback = text.slice(Math.max(0, index - 160), index);
  const breaks = [...lookback.matchAll(new RegExp(SENTENCE_BREAK.source, "g"))];
  const sentenceBefore = breaks.length ? lookback.slice(breaks[breaks.length - 1].index! + 1) : lookback;
  const after = text.slice(index + matched.length, index + matched.length + 120);
  if (APPLICABILITY_DENIED.test(sentenceBefore) && !THIS_STRUCTURE.test(sentenceBefore)) return true;
  if (TITLE_AFTER.test(after)) return true;
  const boxBefore = BOX_BEFORE.exec(sentenceBefore);
  if (boxBefore ? UNCHECKED_BOX.test(boxBefore[1].replace(/\s+/g, "")) : UNCHECKED_AFTER.test(after)) return true;
  const question = QUESTION_AFTER.exec(after);
  if (question) return !/^y(?:es)?$/i.test(question[2] || ""); // a question counts only when answered yes
  return false;
}

// THE STRUCTURE-TYPE FIELDS (structureTypeField.ts): the operator's intake answer, then the parser's
// structure-type fields. A field that states a manufactured or site-built house decides; the permit-path
// resolver reads the same statement (#487), so the two can never disagree about it.
export { INTAKE_STRUCTURE_SOURCE };

/** The one predicate: which structure carries the array, and how that is known. Rules read
 *  this, nothing else. */
export function structureType(project: ProjectRecord, extraTexts: DesignTextSource[] = []): StructureTypeFact {
  const fieldReading = readStructureFields(project);
  if (fieldReading.stated) return fieldReading.stated;
  const fields: DesignTextSource[] = fieldReading.otherValues.map((text) => ({ label: PARSED_FIELDS_SOURCE, text }));
  // Parser fields that carry the parser's own reading of the house.
  for (const key of ["description", "framingType", "roofRafterSize"]) {
    const value = str(project, key);
    if (value) fields.push({ label: PARSED_FIELDS_SOURCE, text: value });
  }
  const hit = affirmedIn([...fields, ...packageTextSources(project, extraTexts)], MANUFACTURED_HOME_PATTERNS, notAboutThisStructure);
  return hit
    ? { kind: "manufactured_home", basis: "inferred", source: hit.source, excerpt: hit.excerpt }
    : { kind: "unknown", basis: "none", source: "", excerpt: "" };
}

export function structureTypeForProject(project: ProjectRecord): StructureTypeFact {
  return structureType(project);
}

// DOES THE ENGINEERING CARRY THE NEW LOAD TO THE GROUND? A load path must END somewhere: "load
// path to the rafters" is an attachment check, not a load path through the walls. And "ground"
// is not "ground snow" or "ground mount".
const FOUNDATION = String.raw`(?:foundations?|footings?|piers?|chassis|soil|ground(?!\s*(?:snow|-?\s*mount|fault)))`;
const LOAD_PATH_TO_FOUNDATION: RegExp[] = [
  new RegExp(String.raw`\bload\s+path\b[^.;]{0,100}?\b${FOUNDATION}\b`, "i"),
  new RegExp(String.raw`\b${FOUNDATION}\b[^.;]{0,60}?\bcontinuous\s+load\s+path\b`, "i"),
  new RegExp(String.raw`\b(?:roof\s+)?framing\b[^.;]{0,60}?\bthrough\b[^.;]{0,80}?\b${FOUNDATION}\b`, "i"),
  new RegExp(String.raw`\bloads?\b[^.;]{0,40}?\btransferr?(?:ed|ing|s)?\b[^.;]{0,80}?\bwalls?\b[^.;]{0,60}?\b${FOUNDATION}\b`, "i"),
];

// WHAT THE LISTING IS. The module listing is UL 61730 (or the legacy UL 1703); racking and
// mounting is UL 2703. UL 1741 (inverters) and UL 1699B (arc-fault) are listings too, and are
// on every plan set — which is exactly why a bare /UL\s*\d+/ would clear this for a package
// that shows neither.
export const MODULE_LISTING_PATTERNS: RegExp[] = [
  /\bUL\s*[-/]?\s*(?:IEC\s*)?61730\b/i,
  /\bIEC\s*\/\s*UL\s*61730\b/i,
  /\bUL\s*-?\s*1703\b/i,
];
// THE ROOF ATTACHMENT'S LISTING (#532): UL Subject 2703A, the Outline of Investigation for flashing
// devices ("UL 2703A", "UL 2703-A", "UL SUBJECT 2703A:2022"). It lists the attachment/flashing, NOT
// the racking, so it is shown as evidence and never clears the UL 2703 half. ONE suffix test splits
// the two: "2703A" / "2703-A" in any case, or a SPACED capital "2703 A", is the attachment's; a
// spaced lower-case "a" is the article ("UL 2703 a listed system") and stays the racking's. The
// patterns are case-insensitive by spelled classes, not /i, so that capital A can be told apart.
const UL_2703_A_SUFFIX = String.raw`(?:-?[Aa]|\s+-?\s*A)\b`;
export const RACKING_LISTING_PATTERNS: RegExp[] = [new RegExp(String.raw`\b[Uu][Ll]\s*-?\s*2703\b(?!${UL_2703_A_SUFFIX})`)];
export const ATTACHMENT_LISTING_PATTERNS: RegExp[] = [new RegExp(String.raw`\b[Uu][Ll]\s*(?:[Ss][Uu][Bb][Jj][Ee][Cc][Tt]\s*)?-?\s*2703${UL_2703_A_SUFFIX}`)];
// "UL 1741SB" / "UL1741SA" / "UL-1741": the supplement letters and a hyphen are how datasheets print
// it, and a trailing \b refused all three when no bare "UL 1741" stood beside them.
export const INVERTER_LISTING_PATTERNS: RegExp[] = [/\bUL\s*-?\s*1741(?![0-9])/i];

// WHAT INTAKE READ OFF A PAGE IMAGE IS PACKAGE EVIDENCE TOO (audit 2026-11-28). The parser page's
// read of an image-only data sheet keeps the printed words it read, per field, in parserEvidenceText
// ("field = value  [plan set page 11 (DS 01), 85%] "printed words""). Nothing read that key, so the
// reviewer said "UL listing not shown" and QC said "no UL 1741 / no module listing text found" on
// jobs whose intake had read exactly those words. THE ONE READER of it: only a plan-set line, only
// the quoted words (a field's value alone is a reading, never the sheet's words), labelled with
// where intake read them. The words then go through the same affirmedIn as any other text.
const INTAKE_EVIDENCE_LINE = /^(\w+) = .*\s\[(plan set[^\]]*?)(?:,\s*\d+%)?\]\s+"(.+)"$/i;
export function intakeEvidenceFor(project: ProjectRecord, field: (name: string) => boolean): DesignTextSource[] {
  const out: DesignTextSource[] = [];
  for (const line of str(project, "parserEvidenceText").split(/\r?\n/)) {
    const m = INTAKE_EVIDENCE_LINE.exec(line.trim());
    if (m && field(m[1]) && m[3].trim()) out.push({ label: `Intake's read of the ${m[2].trim()}`, text: m[3].trim() });
  }
  return out;
}

/** Where the package shows the inverter's UL 1741 listing: its text, or the words intake read off
 *  an inverter field's page. THE ONE READER for the sheet-content check (requiredDocuments). */
export function inverterListingShown(project: ProjectRecord, extraTexts: DesignTextSource[] = []): Affirmed | null {
  return affirmedIn(packageTextSources(project, extraTexts), INVERTER_LISTING_PATTERNS)
    ?? affirmedIn(intakeEvidenceFor(project, (f) => /^(?:inv|inverter|pvMicro)/.test(f)), INVERTER_LISTING_PATTERNS);
}

/** The products whose listing the UL LISTINGS rule reads, and the printed words that name each. */
export type ListingProduct = "module" | "racking" | "attachment";
export const LISTING_PATTERNS_BY_PRODUCT: Record<ListingProduct, RegExp[]> = {
  module: MODULE_LISTING_PATTERNS,
  racking: RACKING_LISTING_PATTERNS,
  attachment: ATTACHMENT_LISTING_PATTERNS,
};

// LISTING MARKS READ FROM TITLE-BLOCK-ONLY SHEETS (#532). A certificate or cut sheet pasted into
// the plan set as a picture (or drawn as outlines) carries only its title block in the text layer,
// so its UL mark never reached the text read. imageSheetListings.ts reads those sheets by vision
// and the caller keeps the printed words here, on the snapshot, with a plain statement of which
// sheets were and were not read. The words are package evidence like any other text and go through
// the same reader (affirmedIn — negations included).
export const IMAGE_SHEET_LISTING_READINGS_KEY = "imageSheetListingReadings";
export const IMAGE_SHEET_LISTING_COVERAGE_KEY = "imageSheetListingCoverage";
export interface ImageSheetListingReading { page: number; product: ListingProduct; quote: string }
export const imageSheetSourceLabel = (page: number): string => `Plan page ${page} (title-block-only sheet, read by vision)`;

/** Do these printed words AFFIRM the product's listing — the rule's own reader, negations refused
 *  ("not listed to UL 2703")? What a vision quote must pass to be kept at all. */
export function listingAffirmed(product: ListingProduct, text: string): boolean {
  return affirmedIn([{ label: "", text }], LISTING_PATTERNS_BY_PRODUCT[product]) != null;
}

/** The readings kept on the snapshot, validated (a malformed value reads as none). */
export function imageSheetListingReadings(project: ProjectRecord): ImageSheetListingReading[] {
  const raw = project.parserSnapshot?.[IMAGE_SHEET_LISTING_READINGS_KEY];
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try { parsed = JSON.parse(raw); } catch { return []; }
  }
  if (!Array.isArray(parsed)) return [];
  const out: ImageSheetListingReading[] = [];
  for (const r of parsed) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const page = Number(o.page);
    const product = String(o.product ?? "");
    const quote = typeof o.quote === "string" ? o.quote.trim() : "";
    if (!Number.isInteger(page) || page < 1 || !quote || !(product in LISTING_PATTERNS_BY_PRODUCT)) continue;
    out.push({ page, product: product as ListingProduct, quote });
  }
  return out;
}

/** Where the package shows each listing: its text, the module datasheet's vision read, and the
 *  title-block-only sheets' vision read. THE ONE READER for city.plan.ul-listings-missing and for
 *  the gate deciding whether such a sheet is worth a vision read at all — so the two cannot
 *  disagree about what "shown" means. */
export function packageListings(project: ProjectRecord, extraTexts: DesignTextSource[] = []): Record<ListingProduct, Affirmed | null> {
  const packageTexts = packageTextSources(project, extraTexts);
  // The module datasheet's listing, when its page was an IMAGE, is read once by vision
  // (moduleListing.ensureModuleListingAgency) and kept with the printed words — those words are
  // package evidence too ("UL listing not shown" was FALSE on City of Jefferson: the marks were on
  // an image page).
  const datasheetWords = str(project, "moduleListingAgencyEvidence");
  const readings = imageSheetListingReadings(project);
  // A reading counts only for the product it was read for: a racking sheet's "for use with UL 61730
  // modules" is not the module's listing.
  const fromImages = (product: ListingProduct) => affirmedIn(
    readings.filter((r) => r.product === product).map((r) => ({ label: imageSheetSourceLabel(r.page), text: r.quote })),
    LISTING_PATTERNS_BY_PRODUCT[product],
  );
  return {
    module: affirmedIn(packageTexts, MODULE_LISTING_PATTERNS)
      ?? (datasheetWords ? affirmedIn([{ label: "Module datasheet (read from the page image)", text: datasheetWords }], MODULE_LISTING_PATTERNS) : null)
      // The same words when the PARSER PAGE's image read is what found them: it fills the agency and
      // keeps its excerpt in parserEvidenceText, never in moduleListingAgencyEvidence.
      ?? affirmedIn(intakeEvidenceFor(project, (f) => f === "moduleListingAgency"), MODULE_LISTING_PATTERNS)
      ?? fromImages("module"),
    racking: affirmedIn(packageTexts, RACKING_LISTING_PATTERNS) ?? fromImages("racking"),
    attachment: affirmedIn(packageTexts, ATTACHMENT_LISTING_PATTERNS) ?? fromImages("attachment"),
  };
}

// THE TEXT EACH ELECTRICAL RULE READS AS "SHOWN". Exported so requiredDocuments' sheet-content
// layer (SHEET_CONTENT_ELEMENTS) reads the same words these rules do — a second copy of any of
// them is how the advisory and the reviewer finding end up disagreeing about the same plan set.
/** city.elec.rapid-shutdown-missing: a rapid shutdown callout or equipment evidence. */
export const RAPID_SHUTDOWN_PATTERNS: RegExp[] = [/rapid shutdown/i, /\bRSD\b/i, /690\.12/i];
// THE DIRECTORY BY WHAT IT SAYS (#335). The placard rarely says "directory" or cites 705.10: the
// installers' and label vendors' wording is "POWER TO THIS BUILDING IS ALSO SUPPLIED FROM THE
// FOLLOWING SOURCES WITH DISCONNECT(S) LOCATED AS SHOWN". A label sheet carrying exactly that read
// as "Power-source directory (705.10)" missing and blocked a permit until vision looked. The
// wording counts only as a PAIR, in one sentence: power from other/multiple sources AND where the
// disconnects are. Either half alone is another label: "DUAL POWER SOURCE" is the 705.12 backfed
// breaker warning, "FED BY MULTIPLE SOURCES" the busbar-sum label, "AC DISCONNECT LOCATED …" a
// disconnect marking — none of them is the directory. Nor is "ALL POWER SOURCES" (a de-energize
// instruction).
const DIRECTORY_SOURCES = String.raw`(?:also\s+(?:supplied|served|fed|powered)\s+(?:by|from)|multiple\s+(?:sources\s+of\s+power|power\s+sources)|(?:other|additional|following)\s+(?:power\s+|energy\s+)?sources|(?<!\ball\s)(?:power|energy)\s+sources)`;
const DIRECTORY_DISCONNECTS = String.raw`disconnect(?:s|\s*\(\s*s\s*\)|ing\s+means(?:es)?)?\s+(?:(?:are|is)\s+)?located`;
/** The NEC 705.10 power-source directory, by itself — the word, the section, or the placard's own
 *  wording. One predicate: the reviewer rule (necLabelRequirements) and requiredDocuments' labels
 *  sheet-content layer both read it. */
export const POWER_SOURCE_DIRECTORY_PATTERNS: RegExp[] = [
  /directory/i,
  /705\.10/i,
  new RegExp(String.raw`\b${DIRECTORY_SOURCES}\b[^.;]{0,160}?\b${DIRECTORY_DISCONNECTS}\b`, "i"),
  new RegExp(String.raw`\b${DIRECTORY_DISCONNECTS}\b[^.;]{0,160}?\b${DIRECTORY_SOURCES}\b`, "i"),
];
/** city.elec.labels-missing: a PV label / placard schedule. The directory's word and section only,
 *  as before #335 — the placard wording above answers the directory, not "is there a schedule". */
export const LABEL_SCHEDULE_PATTERNS: RegExp[] = [/label/i, /placard/i, /directory/i, /705\.10/i, /690\.12/i];
/** A dedicated label sheet, by its sheet name — the names the splitter files a labels part by
 *  (docSplitter.ts, labels category). A "LABEL SCHEDULE" note on an E-1 is not one. */
const LABEL_SHEET_NAMES: RegExp[] = [/\bWARNING\s+LABELS\b/i, /\bLABEL\s+LOCATIONS?\b/i];
/** The uploaded labels document's source label (repository DESIGN_DOC_LABELS). */
const LABELS_DOCUMENT_SOURCE = "Labels sheet";
/** city.elec.load-side-calc-missing: the 705.12 busbar screen. */
export const LOAD_SIDE_CALC_PATTERNS: RegExp[] = [/705\.12/i, /120%|120 percent/i, /busbar/i, /bus bar/i];
/** city.elec.supply-side-detail-missing: what a tap detail actually contains. */
export const SUPPLY_SIDE_DETAIL_PATTERNS: RegExp[] = [
  /705\.11/i,
  /tap\s*(?:point|detail|conductor)/i,
  /service\s*(?:entrance\s*)?conductor/i,
  /fused\s*disconnect/i,
  /line.?side\s*(?:tap|connection)\s*detail/i,
  /supply.?side\s*(?:tap|connection)\s*detail/i,
];

// --- Edition-keyed evidence (issue #143; the table is necEditions.ts) ---------------------------

const rapidShutdownLabel: CodeReference = {
  code: "NEC",
  section: "690.56(C)",
  title: "Rapid shutdown identification",
  adoptionScope: "Buildings with PV rapid shutdown, per the adopted NEC edition.",
  sourceUrl: "",
  note: "The label wording and the switch marking follow the adopted edition.",
};

/** 690.12(B)(2) (2017+): HOW the inside-the-array-boundary requirement is met — a listed PV hazard
 *  control system, or rapid shutdown equipment stated as listed. A bare "rapid shutdown" is not it. */
export const RSD_LISTED_EQUIPMENT_PATTERNS: RegExp[] = [
  /\bPV\s*hazard\s*control/i,
  /\bPVHCS\b/i,
  /\bUL\s*3741\b/i,
  /\bPVRS[ES]\b/i,
  // Not "(B)(2)(3)": that is the no-exposed-wiring option, not listed equipment (#242). It answers
  // the gap only where the edition still has it (RSD_NO_EXPOSED_WIRING_CITATION below).
  /690\.12\s*\(\s*B\s*\)\s*\(\s*2\s*\)(?!\s*\(\s*3\s*\))/i,
  /\blisted\b[^.;\n]{0,40}\b(?:rapid\s*shutdown|RSD)\b/i,
  /\b(?:rapid\s*shutdown|RSD)\b[^.;\n]{0,40}\blisted\b/i,
];
/** The 2017/2020 690.12(B)(2)(3) citation — the "no exposed wiring methods or conductive parts"
 *  option the 2023 NEC deleted (necEditions' `noExposedWiringOption`). Only the citation itself: a
 *  general "no exposed wiring" note (attic, EMT, a city handout) is not the option (Helm review). */
const RSD_NO_EXPOSED_WIRING_CITATION = /690\.12\s*\(\s*B\s*\)\s*\(\s*2\s*\)\s*\(\s*3\s*\)/i;
/** The option's own title after its citation ("690.12(B)(2)(3) NO EXPOSED WIRING METHODS") is part
 *  of the citation — dropped before the negation read, or its "NO" would read as rejecting it. What
 *  follows the title ("- NOT USED", "N/A") still decides (#242). */
const RSD_OPTION_TITLE = /(690\.12\s*\(\s*B\s*\)\s*\(\s*2\s*\)\s*\(\s*3\s*\))\s*[-\u2013\u2014:]?\s*no\s+exposed\s+(?:wiring(?:\s+methods)?|conductive\s+parts)(?:\s+(?:or|and|,)\s*(?:wiring(?:\s+methods)?|conductive\s+parts))?/gi;
function withoutRsdOptionTitle(sources: DesignTextSource[]): DesignTextSource[] {
  return sources.map((s) => ({ ...s, text: String(s.text || "").replace(RSD_OPTION_TITLE, "$1") }));
}
/** DOES THE PACKAGE SAY ITS RAPID-SHUTDOWN EQUIPMENT IS LISTED (690.12(B)(2))? The one answer: the
 *  edition rule below asks it, and the maker's spec-sheet fetch (makerSpecSheets.ts) asks it of a
 *  maker's sheet before attaching one, so a sheet is attached only when it would answer the rule. */
export function rsdListedEquipmentAffirmed(sources: DesignTextSource[]): Affirmed | null {
  return affirmedIn(withoutRsdOptionTitle(sources), RSD_LISTED_EQUIPMENT_PATTERNS);
}
/** city.ess.details-missing's trigger: a mention of storage scope. */
const ESS_TRIGGER_PATTERNS: RegExp[] = [/battery/i, /\bESS\b/i, /powerwall/i, /encharge/i, /backup/i];
const STORAGE_WORD = String.raw`(?:batter(?:y|ies)|ESS|backup|powerwall|encharge|energy\s+storage(?:\s+system)?|storage)`;
const STORAGE_RUN_THEN_DENIAL = new RegExp(String.raw`^(?:\s*(?:\/|&|,|\+|and|or)?\s*${STORAGE_WORD}\b)*\s*\)?\s*(?:[?:]?\s*(?:no|none|n\/a|not\s+(?:used|applicable|included|proposed|provided)|excluded|by\s+others)\b|[\u2013\u2014-]\s*(?:(?:none|n\/a|not\s+(?:used|applicable|included|proposed|provided)|excluded|by\s+others)\b|no(?=\s*(?:$|[;,)]|\.(?!\s*\d))))|[?:\u2013\u2014-]\s*\(?${CELL_VALUE_LEAD}\b${CELL_DENIAL_WORD}\b)`, "i");
const DENIAL_THEN_STORAGE_RUN = new RegExp(String.raw`\b(?:no|without)\s+(?:${STORAGE_WORD}\s*(?:\/|&|,|\+|and|or)\s*)+$`, "i");
/** "BATTERY / ESS: NONE", "(BATTERY BACKUP): NOT USED": the denial sits after the next storage
 *  word (or its closing parenthesis), past NEGATION_AFTER's reach. After an explicit separator the
 *  cell's own words may lead up to the cell denial ("BATTERY STORAGE - FURNISHED BY OTHERS"), as in
 *  CELL_DENIAL_AFTER. */
const essMentionDenied: MentionGuard = (text, index, matched) =>
  STORAGE_RUN_THEN_DENIAL.test(text.slice(index + matched.length, index + matched.length + 60))
  || DENIAL_THEN_STORAGE_RUN.test(text.slice(Math.max(0, index - 60), index));
/** 690.12(C) (2017+): where the initiation device is. */
export const RSD_INITIATION_PATTERNS: RegExp[] = [
  /\binitiat(?:ion|ing|or)\b/i,
  /\b(?:rapid\s*shutdown|RSD)\s*(?:switch|initiator|button)\b/i,
  /690\.12\s*\(\s*C\s*\)/i,
];
/** The plan's attachment spacing over a maximum the same package states (#493). */
export const ANCHOR_SPACING_OVER_STATED_MAX_ID = "city.struct.anchor-spacing-over-stated-max";

export const SPEC_SHEET_SOURCE = /\bspec(?:ification)?s?\s*sheet|\bdata\s*sheet|\bcut\s*sheet/i;
const STAND_ALONE = /\boff.?grid\b|\bstand.?alone\s+(?:system|PV|solar)/i;

/** The marker projectDocuments stores for a PDF with no text layer — nothing was read from it. */
function readableDocumentText(text: unknown): boolean {
  const t = String(text ?? "").trim();
  return t !== "" && t !== "[no text layer]";
}

/** A microinverter design has no DC PV source circuits to label beyond the module leads. */
export function isMicroinverterDesign(project: ProjectRecord, allText: string): boolean {
  // Same supersession rule as isMicroOrMlpeInverter (#270), so the two readers agree on a row
  // verified away from its micro parse: its DC-circuit labels come back.
  if (!microEvidenceSuperseded(project) && (str(project, "pvMicroModel") || str(project, "pvMicroQty"))) return true;
  const inverter = [str(project, "invModel"), str(project, "inverterModel")].filter(Boolean).join("\n");
  if (inverter.trim()) return /micro.?inverter|hoymiles|apsystems/i.test(inverter) || ENPHASE_MICRO.test(inverter) || hasAny(inverter, MICRO_MODEL_FAMILIES);
  return /micro.?inverter/i.test(allText);
}

/** A table cell taken from secondary sources and not yet checked against the edition's text. */
function isUnconfirmed(nec: NecEditionRequirements, cell: string): boolean {
  return Boolean(nec.unconfirmed?.includes(cell));
}
/** Said in the finding wherever it rests on such a cell, so a reader knows to check the code. */
function unconfirmedNote(nec: NecEditionRequirements, cells: string[]): string {
  return cells.some((c) => isUnconfirmed(nec, c)) ? ` (per secondary sources; not yet confirmed against the NFPA 70-${nec.edition} text)` : "";
}

function necRapidShutdownEvidence(nec: NecEditionRequirements, mlpe: boolean): string[] {
  const rs = nec.rapidShutdown;
  return [
    mlpe ? `${rs.article} module-level shutdown note (MLPE listing)` : `RSD device or inverter listing basis (${rs.article})`,
    ...(rs.insideBoundaryArticle ? [`Inside-array-boundary basis: listed PV hazard control system or listed RSD equipment (${rs.insideBoundaryArticle})`] : []),
    ...(rs.initiationDeviceArticle ? [`Initiation device location (${rs.initiationDeviceArticle})`] : [`RSD initiation/control location`]),
    // A null wording cell (2026, #334) names the label by its section only — never a guessed text.
    nec.labels.rapidShutdownWording
      ? `Rapid shutdown label "${nec.labels.rapidShutdownWording}" (${nec.labels.rapidShutdown})`
      : `Rapid shutdown label (${nec.labels.rapidShutdown})`,
    `NEC ${nec.edition} code-cycle note`,
  ];
}

interface NecLabelRequirement {
  label: string;
  section: string;
  wording?: string;
  /** The table cell the section comes from ("labels.disconnect"), so an unconfirmed one is said. */
  cell?: string;
  /** The edition's cell is null (#334): the label is still owed, cited generically (this ref). */
  generic?: CodeReference;
  patterns: RegExp[];
}

/** A cited section as written on a sheet: "690.12(D)" also matches "690.12 (D)". */
function sectionPattern(section: string): RegExp {
  return new RegExp(section.replace(/\./g, "\\.").replace(/\(/g, "\\s*\\(\\s*").replace(/\)/g, "\\s*\\)"), "i");
}

/** The labels the edition names that apply to this design. A null cell is skipped, not guessed. */
function necLabelRequirements(nec: NecEditionRequirements, opts: { rsdApplies: boolean; standAlone: boolean; dcCircuits: boolean }): NecLabelRequirement[] {
  const l = nec.labels;
  const out: NecLabelRequirement[] = [];
  if (opts.rsdApplies) {
    out.push({
      label: "Rapid shutdown label", section: l.rapidShutdown, cell: "labels.rapidShutdown", ...(l.rapidShutdownWording ? { wording: l.rapidShutdownWording } : {}),
      // The 690.56(C) PLACARD, not the device: "rapid shutdown switch" names the initiation
      // device (690.12(C)) and must not satisfy the label.
      // The edition's own label section counts too (2023 moved it to 690.12(D), #215).
      patterns: [/equipped\s+with\s+rapid\s+shutdown/i, /690\.56\s*\(\s*C\s*\)/i, /\b(?:rapid\s*shutdown|RSD)\s*(?:label|placard|sign)\b/i,
        ...(l.rapidShutdown !== "690.56(C)" ? [sectionPattern(l.rapidShutdown)] : [])],
    });
  }
  // Every edition asks for the directory. Where the table does not state the edition's number
  // (2026, #334) it is asked under the generic citation, exactly as an untabled edition is.
  out.push(l.powerSourceDirectory
    ? { label: "Power-source directory", section: l.powerSourceDirectory, patterns: POWER_SOURCE_DIRECTORY_PATTERNS }
    : { label: "Power-source directory", section: powerSourceDirectory.section, generic: powerSourceDirectory, patterns: POWER_SOURCE_DIRECTORY_PATTERNS });
  if (l.disconnect) out.push({ label: "PV system disconnect marking", section: l.disconnect, cell: "labels.disconnect", wording: "PV SYSTEM DISCONNECT", patterns: [/PV\s+system\s+disconnect/i, /690\.13/i] });
  if (l.pointOfInterconnection) {
    out.push({
      label: "Point-of-interconnection label (rated AC output current, nominal AC voltage)", section: l.pointOfInterconnection,
      patterns: [/690\.54/i, /\bAC\s+output\s+current\b/i, /\bnominal\s+(?:operating\s+)?AC\s+voltage\b/i],
    });
  }
  if (l.dcSource && opts.dcCircuits) {
    out.push({
      label: "DC PV circuit label (maximum DC voltage)", section: l.dcSource,
      patterns: [/690\.53/i, /\bmax(?:imum|\.)?\s+(?:DC\s+)?(?:system\s+)?voltage\b/i, /\bDC\s+PV\s+(?:source|circuit)/i],
    });
  }
  if (l.standAloneDirectory && opts.standAlone) {
    out.push({ label: "Stand-alone system power-source plaque", section: l.standAloneDirectory, patterns: [/710\.10/i, /\bstand.?alone\b[^.;]{0,40}\b(?:plaque|directory)\b/i] });
  }
  return out;
}

const engineeredDesign: CodeReference = {
  code: "IRC / ORSC",
  section: "R301.1.3",
  title: "Engineered design",
  adoptionScope: "One- and two-family residential; verify the locally adopted edition.",
  sourceUrl: "https://codes.iccsafe.org/content/IRC2021P1/chapter-3-building-planning",
  note: "Construction outside the prescriptive provisions is designed by accepted engineering practice. A manufactured home is not conventional light-frame construction.",
};

const equipmentListings: CodeReference = {
  code: "IRC / ORSC",
  section: "R324.3.1",
  title: "Equipment listings",
  adoptionScope: "Residential rooftop PV; verify the locally adopted edition.",
  sourceUrl: "https://codes.iccsafe.org/content/IRC2021P1/chapter-3-building-planning",
  note: "PV modules are listed and labeled to UL 61730 (or UL 1703); rack mounting systems are listed to UL 2703 where the adopted code or the AHJ requires it.",
};

function finding(input: {
  id: string;
  severity: ReviewerFinding["severity"];
  category: ReviewerFinding["category"];
  title: string;
  message: string;
  cityFeedback: string;
  designTeamAction: string;
  evidenceNeeded: string[];
  codeReferences: CodeReference[];
  installerCallout?: boolean;
  /** The tier of the jurisdiction data the finding measured against (review-audit draft 07). */
  ruleBasis?: ReviewerFinding["ruleBasis"];
}): ReviewerFinding {
  return {
    ...(input.ruleBasis ? { ruleBasis: input.ruleBasis } : {}),
    id: input.id,
    severity: input.severity,
    category: input.category,
    title: input.title,
    message: input.message,
    cityFeedback: input.cityFeedback,
    designTeamAction: input.designTeamAction,
    evidenceNeeded: input.evidenceNeeded,
    codeReferences: input.codeReferences,
    installerCallout: input.installerCallout ?? true,
  };
}

/*
 * Documents that ARE the stamped engineering (permitPath.STAMPED_ENGINEERING_DOC_TYPES, read through
 * stampedEngineeringInPackage, the one answer #419). `structural` is deliberately absent: that is
 * the framing sheet out of the plan set, which is what a design HAS while still owing the
 * jurisdiction a sealed calculation. Jane Example's Portland package carried `structural` and
 * a plan set naming a Vector Structural Engineering review block, and Portland still
 * demanded calculations — because none had been attached.
 */

export function evaluateDesignCodeFindings(
  project: ProjectRecord,
  profile: AhjProcessProfile | null,
  ctx?: EffectiveCodeContext,
  uploadedDocTypes: string[] = [],
  /** Per-document text (one source per uploaded document), so a design-criteria conflict
   *  can name "plan set vs engineer's letter" rather than one merged text blob. */
  documentTexts: DesignTextSource[] = [],
  /** A named person confirmed a `structural` document is the engineer's sealed letter (#198; owner
   *  ruling 2026-10-08): the letter is in the package and only its seal — an image the text layer
   *  cannot read — is left to verify. Never set from text. */
  structuralCertification: { confirmedBy: string; confirmedAt: string } | null = null,
  /** What the job installs (#673; draft 06). Default pv: today's findings, exactly. A storage scope
   *  installs no array, so the roof / fire-pathway / framing / attachment / rapid-shutdown / module
   *  rules below do not run; the storage facts are required by the reviewer engine instead. */
  scope: JobScope = "pv",
  /** When the job's permit was filed (the earliest sent permit submission): the code basis is judged
   *  on that day (#512). Absent = not filed: today. */
  filedAt?: string,
  /** Each document's stored READING-ORDER text (#351, repository.designDocumentLayoutTexts). Read
   *  ONLY by the electrical sizing and wire-table readers below; every other rule keeps reading
   *  `documentTexts`, and no prompt builder ever sees it. */
  layoutTexts: DesignTextSource[] = [],
): ReviewerFinding[] {
  const out: ReviewerFinding[] = [];
  const all = designText(project);
  const newArray = scopeHasNewPv(scope);
  // A STAMP IS A DOCUMENT, NOT A SENTENCE ABOUT ONE. One answer for every rule (#419): only an
  // attached file credits it here; a person's confirmation turns the hold into "verify the seal"
  // below, and the parser's reading of a seal in the plan set only changes the wording (it never
  // releases the hold: owner ruling 2026-10-08, structuralLetter.ts).
  const stamped = stampedEngineeringInPackage(project, { uploadedDocTypes, confirmation: structuralCertification });
  const hasStampedEngineering = stamped.tier === "document";
  // No new array, no roof array and no PV rapid shutdown (NEC 690.12 governs PV): every rule gated on
  // these two is an array rule.
  const roofMounted = newArray && isRoofMounted(project, all);
  const rsdApplies = newArray && rapidShutdownApplies(project, all);
  const oregon = isOregon(project, profile);
  // "NON-PRESCRIPTIVE" CONTAINS "PRESCRIPTIVE". A bare substring test therefore read an
  // explicitly engineered project as a prescriptive one and inverted the structural gate:
  // measured, permitPath "Non-prescriptive" produced the prescriptive blockers (span table,
  // loads) and — the dangerous half — did NOT raise city.struct.stamped-engineering-missing,
  // while "Engineered" correctly did. So a project flagged non-prescriptive was never asked
  // for the stamped engineering it needs.
  //
  // That is not a hypothetical wording: the operator's standing ruling is that a PV install on
  // a TPO roof in Oregon is automatically non-prescriptive, and those are exactly the jobs that
  // had to get stamps. permitPath.ts already classifies this correctly — it tests the
  // non-/engineered wording BEFORE the prescriptive substring — so use it rather than keeping a
  // second, wrong opinion here.
  const prescriptive = pathWordingScope(str(project, "permitPath")) === "prescriptive";

  // JURISDICTION CONTEXT (data-driven rules). With a context, prescriptive structural
  // screening applies wherever the jurisdiction records prescriptive limits — not just
  // Oregon — and citations render the jurisdiction's ADOPTED code editions. Without a
  // context the legacy behavior is preserved exactly (Oregon regex + the hardcoded
  // constants), which is what the Oregon golden test pins.
  const prescriptiveScreening = ctx
    // A minimum ground snow load is a floor for every design, not a prescriptive screening limit.
    ? Object.entries(ctx.prescriptive).some(([k, v]) => !/^minGroundSnow/.test(k) && v != null && (!Array.isArray(v) || v.length > 0))
    : oregon;
  // Threshold-style findings from a SEEDED (unverified) profile must not hard-block —
  // the data hasn't been human-confirmed against official sources yet.
  const screeningSeverity: ReviewerFinding["severity"] = prescriptive && (ctx ? ctx.verified : true) ? "blocker" : "warning";
  // Citation resolver: jurisdiction-adopted edition when a context is present, the
  // legacy constant otherwise (or when the family isn't in the adopted list).
  const cite = (code: string, fallback: CodeReference): CodeReference =>
    ctx ? ctx.citationFor(code, fallback.section, fallback.title, fallback) : fallback;
  // THE ADOPTED NEC EDITION (issue #143). Read only from a profile that records editions: the model
  // defaults buildCodeContext falls back to (NEC 2023) are placeholders, not the jurisdiction's
  // adoption, so a default context is "edition unknown" exactly like no context. Known → the RSD,
  // label and interconnection rules cite that edition's article and ask for its evidence; unknown
  // → the generic rules below, unchanged, plus one callout naming the gap (context present only).
  const necAdopted = ctx?.profile?.adoptedCodes?.length ? adoptedNecEdition(ctx.adoptedCodes) : null;
  const nec = necEditionRequirements(necAdopted);
  // The edition's own section where the table states one; a null cell keeps the generic citation.
  const necRef = (section: string | null | undefined, fallback: CodeReference): CodeReference =>
    ctx && nec && section ? ctx.citationFor("NEC", section, fallback.title, { ...fallback, section }) : cite("NEC", fallback);
  // A label the edition names cites its own section; one whose cell is null, the generic reference.
  const labelRef = (l: NecLabelRequirement): CodeReference =>
    l.generic ? cite("NEC", l.generic) : necRef(l.section, { ...rapidShutdownLabel, section: l.section, title: l.label });
  const electricalRef = cite("NEC", oregonElectrical2023);
  const rapidShutdownRef = necRef(nec?.rapidShutdown.article, rapidShutdown);
  const powerSourceDirectoryRef = necRef(nec?.labels.powerSourceDirectory, powerSourceDirectory);
  const loadSideRef = necRef(nec?.interconnection.loadSide, loadSideInterconnection);
  const supplySideRef = necRef(nec?.interconnection.supplySide, supplySideInterconnection);
  // The section numbers the interconnection messages print. Unknown edition: today's wording.
  const supplyArt = nec?.interconnection.supplySide ?? "705.11";
  const busbarArt = nec ? (nec.interconnection.busbar120 ?? nec.interconnection.loadSide) : "705.12(B)(3)(2)";
  const loadArt = nec?.interconnection.loadSide ?? "705.12";
  // The roof-loads section is a RESIDENTIAL-code section: cite it under the jurisdiction's own
  // residential code (ORSC / CRC / FBC-R …) where the numbering is known to match, else the IRC's
  // number with an "unmapped" note — never "2023 IRC" for an ORSC row filed under the IRC token, and
  // never the legacy "IRC / ORSC" label in California or Florida. No context: the legacy constant.
  const roofLoadsRef = ctx ? residentialCodeRef(ctx, roofLoads.section, roofLoads.title, roofLoads.note) : roofLoads;
  const roofAccessRef = cite("IRC", roofAccess);
  const fireAccessRef = cite("IFC", fireAccess);
  const essRef = cite("NEC", essReference);
  // Oregon-specific prescriptive worksheet refs only make sense where the ORSC/OSSC
  // (or legacy Oregon detection) applies — never cite them at an Idaho county.
  const oregonWorksheetRefs: CodeReference[] = (ctx ? ctx.adoptedCodes.some((c) => /^(ORSC|OSSC|OESC)$/i.test(c.code)) : oregon)
    ? [oregonPrescriptive, portlandRafterSpan]
    : [];

  // The evidence topic's own predicate (projectEvidence.packageShowsSld): this rule's private
  // list lacked "one-line" and fired a blocker on a package the evidence called SLD-present/high.
  if (!packageShowsSld(project)) {
    out.push(finding({
      id: "city.plan.sld-missing",
      severity: "blocker",
      category: "electrical",
      title: "Electrical one-line not reviewable",
      message: "The package does not clearly map an SLD/one-line/three-line diagram.",
      cityFeedback: "Provide a complete electrical one-line diagram showing modules, inverter(s), rapid shutdown equipment, disconnects, point of interconnection, service equipment ratings, grounding/bonding path, and utility meter/service relationship.",
      designTeamAction: "Add or remap the SLD sheet and verify it matches the equipment schedule and interconnection method.",
      evidenceNeeded: ["SLD/one-line sheet number", "Point of interconnection detail", "Disconnect/OCPD schedule", "Grounding/bonding callouts"],
      codeReferences: [electricalRef, loadSideRef, supplySideRef],
    }));
  }

  if (roofMounted && !hasAny(all, [/site.plan/i, /plot.plan/i, /roof.plan/i, /\bPV layout\b/i])) {
    out.push(finding({
      id: "city.plan.site-roof-missing",
      severity: "blocker",
      category: "plan_set",
      title: "Site/roof plan not reviewable",
      message: "The package does not clearly map a site plan, plot plan, roof plan, or PV layout sheet.",
      cityFeedback: "Provide a site/roof plan showing array location, roof planes, ridge/eave/valley/hip locations, roof obstructions, access pathway dimensions, service equipment location, and equipment layout.",
      designTeamAction: "Add a roof/site plan sheet or correct the split-page mapping so the reviewer can verify layout and fire access.",
      evidenceNeeded: ["Roof/site plan sheet number", "Array dimensions and roof plane labels", "Service equipment and disconnect locations", "Obstructions and access path dimensions"],
      codeReferences: [roofAccessRef, fireAccessRef],
    }));
  }

  // Same vocabulary as projectEvidence's firePathway topic, imported rather than restated.
  // The old list here accepted a bare "setback" or "ridge" — ordinary zoning and roof-geometry
  // words — so this rule cleared on any plan set too, in step with the evidence topic. Letting
  // the two drift apart is how the gate ends up contradicting itself about the same project.
  //
  // MEASURED FIRST (issue #142): the plan's stated pathway widths and ridge setback against the
  // jurisdiction's fireSetbacks, else the adopted edition's model-code default. The word list
  // below is now only the fallback, for a plan with no pathway text AND no readable dimension.
  //
  // WHAT THE REQUIREMENT READS (review-audit draft 08, fireAccess.ts): the roof coverage (33% / 66%
  // sprinklered → 18 or 36 in from the ridge; not stated → 36 in, said), a stated sprinkler system,
  // and the jurisdiction's alternative pathway policy where it is applied (verified with its page, or
  // official). Then the emergency escape and rescue openings (R324.6), and a policy on file that is
  // not applied, shown for a person to verify.
  const fireFacts = ctx && roofMounted ? readFireAccessFacts(project, ctx, documentTexts) : null;
  const fire = ctx ? evaluateFirePathwayFindings(project, ctx, { roofMounted, extraTexts: documentTexts, facts: fireFacts }) : { findings: [], measured: false };
  out.push(...fire.findings);
  if (ctx && roofMounted && fireFacts) {
    out.push(...evaluateEeroFindings(project, ctx, documentTexts));
    out.push(...evaluatePolicyFindings(ctx, fireFacts));
  }
  if (roofMounted && !fire.measured && !hasAny(all, FIRE_PATHWAY_PATTERNS)) {
    out.push(finding({
      id: "city.fire.pathways-missing",
      severity: "blocker",
      category: "plan_set",
      title: "Fire access pathway evidence missing",
      message: "No fire access pathway/setback evidence was detected in the mapped plan package.",
      cityFeedback: "Revise the roof plan to show firefighter access pathways, ridge/eave setbacks, smoke ventilation areas where required, and any applicable exception basis. Dimensions must be shown on the plan, not only stated in notes.",
      designTeamAction: "Add pathway dimensions and exception notes to the roof plan; confirm local fire-code amendments for the AHJ.",
      evidenceNeeded: ["Dimensioned pathway/setback callouts", "Ridge/eave/valley/hip labels", "Applicable fire-code exception, if used"],
      codeReferences: [roofAccessRef, fireAccessRef],
    }));
  }

  // /structural/i and /engineer/i cleared this, and title blocks carry both — so "STRUCTURAL
  // ENGINEER OF RECORD: SMITH PE" was accepted as framing evidence. Worse, the sentence "NO
  // STRUCTURAL FRAMING INFORMATION WAS AVAILABLE" also contains "structural", so the report
  // cleared itself on a statement of its own ignorance. Ask for MEMBERS.
  if (roofMounted && !hasAny(all, [
    /\brafter/i, /\btruss/i, /\bjoist/i,
    /span\s*table/i,
    /\d+\s*x\s*\d+\s*(?:@|at\b|o\.?c\.?)/i,
    /o\.?c\.?\s*spacing/i,
    /framing\s*(?:member|type|plan|detail|size)/i,
  ])) {
    out.push(finding({
      id: "city.struct.framing-missing",
      severity: "blocker",
      category: "structural",
      title: "Roof framing information missing",
      message: "The plan package does not show enough roof framing information for structural review.",
      cityFeedback: "Provide roof framing type and member information: rafter/truss type, member size, spacing, span, species/grade when applicable, roof slope, sheathing, array attachment locations, and whether the design uses a prescriptive or engineered path.",
      designTeamAction: "Add structural/framing notes or a stamped structural letter/calculation package.",
      evidenceNeeded: ["Rafter/truss size and spacing", "Clear span/support condition", "Roof slope", "Prescriptive worksheet or stamped structural calculation"],
      codeReferences: prescriptiveScreening ? [roofLoadsRef, ...oregonWorksheetRefs] : [roofLoadsRef],
    }));
  }

  const rafterSpacing = num(project, ["roofRafterSpacing", "rafterSpacing"]);
  const rafterSpan = num(project, ["roofRafterSpan", "rafterSpan"]);

  // THE DESIGN LEANS ON ENGINEERING IT HAS NOT ATTACHED.
  //
  // Portland bounced Jane Example (26-012345-000-00-RS) on the roof: "Roof is overspanned. In
  // the prescriptive span tables, 2x4 rafters can span roughly half the distance that is
  // shown in the drawings... Unsupported intermediate brace or collar tie do not alter span
  // length of rafter. Please provide engineering calculations to show that roof structure is
  // adequate to support proposed system."
  //
  // Everything needed to see that coming was on file. permitPath was "engineered", the plan
  // set named a Vector Structural Engineering review block, the framing sheets showed 2x4
  // rafters at 24" o.c. — and no sealed calculation was ever attached. A design that
  // declares itself engineered owes the jurisdiction the stamp; strict AHJs (Portland
  // emphatically, and it is not alone) will not approve on the reference alone.
  //
  // Worse, that same reference used to SILENCE the span warning below, because the old
  // suppression matched the word "engineer" anywhere in the design text. A plan set that
  // merely mentioned engineering muted the one check that would have caught the overspan.
  // Same classifier as the prescriptive flag above, so the two cannot disagree about one
  // project. /engineer/i alone missed "Non-prescriptive" — the operator's own wording for a
  // TPO-roof job — which is exactly the case that needs a stamp. pathWordingScope reads that
  // as engineered; the plan-text signals below stay as the independent second route in.
  // B8(a): ONE PREDICATE WITH permitPath. On City of Jefferson this fired "Engineered design with no
  // stamped calculation" while the path had RESOLVED prescriptive — the text signals matched the
  // parser's own NEGATIVE sentences ("No PE stamp or sealed structural letter present"). A path the
  // shared resolver decided is the answer; the text signals speak only while it is undecided.
  const resolvedPath = resolvePermitPath(project).path;
  // The resolver only SUPPRESSES here (a resolved-prescriptive path owes no stamp); what raises the
  // finding is unchanged — the path wording or the plan's own engineering signals.
  const claimsEngineered = resolvedPath !== "prescriptive" && (
    pathWordingScope(str(project, "permitPath")) === "engineered"
    || hasAny(all, [/stamped structural/i, /structural letter/i, /sealed by/i, /\bP\.?E\.?\b/, /engineering (calc|letter|review|analysis)/i]));
  if (roofMounted && claimsEngineered && !hasStampedEngineering && structuralCertification) {
    // A PERSON CONFIRMED THE LETTER; ONLY ITS SEAL IS UNSEEN (#198). A named person confirmed that
    // the engineer's letter bound into the plan set (split as `structural`) is the sealed letter for
    // this job, so the engineering this design leans on IS attached. The seal is an image the text
    // layer never sees, so a person verifies it: a warning, never a hold. Same id, so the tile rule
    // below does not raise it again.
    const by = `${structuralCertification.confirmedBy} ${structuralCertification.confirmedAt.slice(0, 10)}`;
    out.push(finding({
      id: "city.struct.stamped-engineering-missing",
      severity: "warning",
      category: "structural",
      title: "Engineer's structural letter on file (confirmed) — verify the seal on the structural pages",
      message: `The engineer's structural letter is on file as the structural document, confirmed by ${by}. The text layer cannot see a PE seal, so whether it is sealed is for a person to verify, not missing.`,
      cityFeedback: "The structural calculations or engineer's letter must carry the engineer's wet or digital seal.",
      designTeamAction: `Open the structural pages and confirm the engineer's seal and signature are on the letter${usStateCode(project.state) ? `, and that the seal is ${stateName(usStateCode(project.state))}'s (a seal is valid only in the state that registered the engineer)` : ""}, before submittal.`,
      evidenceNeeded: [`PE seal and signature on the engineer's structural letter${usStateCode(project.state) ? ` (a ${stateName(usStateCode(project.state))} seal)` : ""}`],
      codeReferences: [...oregonWorksheetRefs, roofLoadsRef],
    }));
  } else if (roofMounted && claimsEngineered && !hasStampedEngineering) {
    out.push(finding({
      id: "city.struct.stamped-engineering-missing",
      // The design DEPENDS on it when it declares the engineered path — that is a blocker,
      // not a note. A passing reference in an otherwise prescriptive package is a warning.
      // Read the PATH through the shared classifier: /engineer/i was a third independent
      // opinion about the same question and it did not recognise "Non-prescriptive", so the
      // operator's own wording for a TPO job produced a warning where it owed a blocker.
      severity: pathWordingScope(str(project, "permitPath")) === "engineered" ? "blocker" : "warning",
      category: "structural",
      // ONE ANSWER, TWO WORDINGS (#419). The plan set READS as carrying the sealed report (the
      // parser's assessment): the hold stands — only a person's confirmation releases it (owner
      // ruling 2026-10-08) — but the report no longer says "no stamped engineering in the package"
      // beside a line that says one was detected. It names what is left: a person's look.
      title: stamped.tier === "plan-set"
        ? "Sealed engineering reads as bound in the plan set — a person confirms it"
        : "Engineered design with no stamped calculation attached",
      message: stamped.tier === "plan-set"
        ? "The design relies on structural engineering. No sealed letter or stamped plans are attached as their own document, but the plan set reads as carrying them. That reading is text, not a seal: a person opens the structural pages and confirms the engineer's letter (Confirm structural letter), or attaches it as its own document."
        : "The design relies on structural engineering, but no stamped/sealed engineering document is in the package.",
      cityFeedback: "Provide the wet- or digitally-stamped structural calculations or engineer's letter covering rafter size, spacing, clear span, and the PV attachment/point loads for this roof.",
      designTeamAction: stamped.tier === "plan-set"
        ? "Open the plan set's structural pages: if the engineer's sealed letter / calculation is there, confirm it (or attach it as its own document); if it is not, obtain it from the engineer of record before submittal."
        : "Obtain the sealed calculation package from the engineer of record before submittal — a review-block reference on the plan set is not the stamp, and strict jurisdictions (Portland among them) will issue a correction for it.",
      evidenceNeeded: ["Stamped/sealed structural calculation or engineer's letter", "Rafter size, spacing and clear span used in the calculation", "PV dead load and attachment point loads"],
      codeReferences: [...oregonWorksheetRefs, roofLoadsRef],
    }));
  }

  // THE SEAL MUST BE THIS STATE'S (#595). A sealed letter in the package silences "stamped
  // engineering missing" above, and a real Oregon job was returned because its letter carried another
  // state's seal. Read the state each seal / licence line names from the sheets' own words (the plan
  // set's text and each uploaded document; never the parser's narrative or its review flags), and
  // block when the seals name states and none of them is the job's. A seal that is only an image names
  // no state, so it raises nothing here: that is the person's check below. Tightens only.
  const jobState = usStateCode(project.state) || usStateCode(str(project, "state"));
  const sealSources = [
    { label: "Plan set", text: str(project, "planSetExtractedText") },
    ...documentTexts,
  ];
  const seals = jobState ? engineerSealStates(sealSources) : [];
  if (seals.length && !seals.some((s) => s.state === jobState)) {
    const named = [...new Set(seals.map((s) => s.state))].map(stateName);
    const where = [...new Set(seals.map((s) => s.source))].join(", ");
    out.push(finding({
      id: "city.struct.seal-out-of-state",
      severity: "blocker",
      category: "structural",
      title: `Engineer's seal is from ${named.join(" / ")}, not ${stateName(jobState)}`,
      message: `The engineering in this package is sealed for ${named.join(" / ")} (read from: ${where}), but the job is in ${stateName(jobState)}. An engineer's seal is valid only in the state that registered the engineer, so ${stateName(jobState)} will not accept it.`,
      cityFeedback: `Structural calculations and letters must be sealed by an engineer registered in ${stateName(jobState)}.`,
      designTeamAction: `Get the structural letter / calculations sealed by an engineer registered in ${stateName(jobState)} before submittal.`,
      evidenceNeeded: [`Structural letter / calculations sealed by a ${stateName(jobState)}-registered engineer`],
      codeReferences: [engineerSealJurisdiction],
    }));
  }

  // TRUSSES HAVE NO SPAN-TABLE DEMAND. The state's own prescriptive screen (BCD 5952,
  // encoded in bcdChecklistFacts) splits framing into two arms: the TRUSS arm asks for
  // framing type + spacing <= 24" — trusses are pre-engineered components — while clear
  // span (+ the rafter exception) belongs only to the RAFTER arm. This rule used to
  // demand span for both, which blocked Riley Sample's 2x4 truss @ 24" o.c. roof —
  // the exact roof Salem issued 26-108868-DW for, prescriptive, no span table anywhere.
  // Rafters keep the full demand: Portland bounced Jane Example for precisely that overspan.
  // ONLY AN UNAMBIGUOUS TRUSS EARNS THE EXEMPTION. A bare /truss/i opened it for
  // "rafter/truss", "truss or rafter (unverified)" and even "not truss" — dropping the very
  // clear-span demand that caught the overspan Portland bounced Jane Example for. Ambiguity keeps the
  // full demand, because the stricter arm is the safe one to land on when the framing is
  // genuinely unclear.
  const framingTypeText = str(project, "framingType");
  const trussFraming = /\btruss(?:es)?\b/i.test(framingTypeText)
    && !/\brafter/i.test(framingTypeText)
    && !/\bno[nt]?[-\s]?truss|not\s+a?\s*truss/i.test(framingTypeText);
  const spanEvidenceIncomplete = trussFraming
    ? rafterSpacing == null
    : rafterSpacing == null || rafterSpan == null;

  // Suppression now requires the DOCUMENT, not a mention of one — see above.
  if (roofMounted && prescriptiveScreening && !hasStampedEngineering && spanEvidenceIncomplete) {
    // SAY WHAT THE PLANS LACK (#595). The parser reads the framing off the plans (planFraming.ts),
    // so a fact still missing here is one the plans did not state: name it, and name what WAS read,
    // so the caution reads as the plans' gap rather than a guess.
    const notStated = [
      rafterSpacing == null ? (trussFraming ? "truss spacing" : "rafter spacing") : "",
      !trussFraming && rafterSpan == null ? "rafter span" : "",
    ].filter(Boolean);
    const size = str(project, "roofRafterSize");
    const grade = str(project, "woodGrade");
    const read = [
      size ? `${size}${grade ? ` ${grade}` : ""}${framingTypeText ? ` ${framingTypeText}` : ""}` : "",
      rafterSpacing != null ? `${rafterSpacing} in o.c.` : "",
      rafterSpan != null ? `span ${rafterSpan} ft` : "",
    ].filter(Boolean);
    const gap = ` Not stated on the plans: ${notStated.join(", ")}.${read.length ? ` Read from the plans: ${read.join(", ").replace(/\.?$/, ".")}` : ""}`;
    out.push(finding({
      id: "city.struct.span-table-incomplete",
      severity: screeningSeverity,
      category: "structural",
      title: "Prescriptive rafter span evidence incomplete",
      message: (ctx && !oregon
        ? `${ctx.ahj || ctx.state} prescriptive review needs rafter/truss spacing and span evidence or an engineered alternate path.`
        : "Oregon-style prescriptive review needs rafter/truss spacing and span evidence or an engineered alternate path.") + gap,
      cityFeedback: "Provide the prescriptive rooftop PV checklist/worksheet information, including framing member size, spacing, span, species/grade, roof slope, dead load, snow load, and wind exposure. If this cannot be documented, provide stamped engineering.",
      designTeamAction: "Complete the structural worksheet inputs or route the design to engineered review.",
      evidenceNeeded: ["Framing spacing", "Framing clear span", "Species/grade or engineered truss evidence", "Dead load, snow load, wind exposure"],
      codeReferences: [...oregonWorksheetRefs, roofLoadsRef],
    }));
  }

  // /mount/i CLEARED THIS, and every plan set says "roof mount". Measured on the live book:
  // projects carrying no extracted plan text at all passed this screen, because their
  // `mounting` FIELD reads "Roof mount". /rail/i was satisfied by a guardrail and /lag/i by
  // any word containing those three letters. Ask instead for what an attachment detail
  // actually contains.
  //
  // A BALLASTED ROOF HAS NO PENETRATIONS TO DETAIL (#689 3d). The screen asked every rooftop for lag
  // screws and flashing, so a ballasted, non-penetrating array (the one predicate,
  // ballastedRackingEvidence) was blocked for a detail it cannot have. On that positive evidence only,
  // the question becomes what holds a ballasted array down: the ballast layout and weights, the roof's
  // capacity for them, and the wind/seismic basis or anchorage. Asked as a warning when the package
  // does not show it (Helm ruling on #689); without ballast evidence today's blocker stands unchanged.
  const ballastReading = roofMounted ? readBallastedRacking(project) : null;
  const ballast = ballastReading?.verdict === "ballasted" ? ballastReading.evidence : "";
  // BALLASTED OR ATTACHED, WHEN THE PACKAGE DOES NOT SAY CLEARLY. A jurisdiction may take a ballasted
  // array off its prescriptive path, so this is never guessed: the reading names what points each way
  // and a person settles it (the attachment-detail check below still runs as for any attached array).
  if (ballastReading?.verdict === "unclear") {
    out.push(finding({
      id: "city.struct.ballast-unclear",
      severity: "warning",
      category: "structural",
      title: "Ballasted or attached? The package is not clear",
      message: `Ballast is mentioned (${ballastReading.evidence}), but ${ballastReading.doubt}. Whether the array is ballasted decides the permit path where a jurisdiction keeps ballasted racking off its prescriptive path.`,
      cityFeedback: "State how the array is held down: ballasted (with the ballast layout and calculation) or attached to the roof framing (with the attachment detail).",
      designTeamAction: "Confirm with the designer whether the racking is ballasted or attached, then correct the racking / attachment fields (and the permit path if it changes).",
      evidenceNeeded: ["Racking product and how it is held down (ballast or attachment to framing)"],
      codeReferences: [roofLoadsRef],
    }));
  }
  if (roofMounted && ballast && !hasAny(all, BALLAST_PLAN_PATTERNS)) {
    out.push(finding({
      id: "city.struct.ballast-plan-missing",
      severity: "warning",
      category: "structural",
      title: "Ballast / anchorage plan not shown",
      message: `The racking is ballasted / non-penetrating (${ballast}), so a roof attachment detail does not apply, but the package does not show the ballast layout or what holds the array in place.`,
      cityFeedback: "Provide the ballast layout and schedule (ballast count and weight per bay), the racking manufacturer's ballast calculation for wind uplift and sliding, the roof structure's capacity for the added ballast dead load, and the seismic basis for an unattached array or the anchorage that restrains it.",
      designTeamAction: "Add the racking manufacturer's ballast layout/calculation and the roof capacity check, or the anchorage detail where the array is attached.",
      evidenceNeeded: ["Ballast layout and schedule (count and weight per bay)", "Manufacturer ballast calculation (wind uplift, sliding)", "Roof capacity for the ballast dead load", "Seismic basis or anchorage detail"],
      codeReferences: [roofLoadsRef],
    }));
  }
  if (roofMounted && !ballast && !hasAny(all, [
    /attachment\s*(?:detail|schedule|spacing|point)/i,
    /standoff/i, /flashing/i, /flashfoot/i, /l.?foot/i,
    /lag\s*(?:screw|bolt)/i, /fastener/i, /embedment/i, /pull.?out/i,
    /racking\s*(?:detail|spec|schedule|plan)/i,
    /mount(?:ing)?\s*(?:detail|hardware|spacing|schedule)/i,
  ])) {
    out.push(finding({
      id: "city.struct.attachment-detail-missing",
      severity: "blocker",
      category: "structural",
      title: "Racking/attachment detail missing",
      message: "The package does not show enough racking attachment and waterproofing detail.",
      cityFeedback: "Provide racking manufacturer, attachment type, attachment spacing, fastener embedment, flashing/waterproofing method, uplift/downforce basis, and roof attachment detail tied to the framing members.",
      designTeamAction: "Add the racking attachment detail and manufacturer spec sheet or engineering table used for spacing.",
      evidenceNeeded: ["Racking/attachment detail", "Attachment spacing table", "Fastener/embedment callout", "Flashing/waterproofing note"],
      codeReferences: [roofLoadsRef],
    }));
  }

  // THE ROOF PLAN DRAWING (#493): obstructions under the modules and attachment points against the
  // framing are drawn facts the text cannot answer. One callout, for the vision pass to read the sheet
  // (reviewerVision, roofPlanRead.applyRoofPlanRead); unread, it stays a callout that says so.
  if (roofMounted) out.push(roofPlanUnreadFinding());

  // A DETAIL THAT EXISTS IS NOT A DETAIL THAT WAS READ (#336). The prescriptive screen passed a real
  // set on "attachment/racking details included" while its only attachment detail fastened into the
  // DECKING, its roof-plane schedules said TRUSS where the parse said rafter, and one sheet called the
  // design snow load ROOF snow where another called it GROUND snow. Each reading below is the sheets'
  // own words (planAttachmentRead.ts, planFraming.ts), on the jurisdiction's prescriptive screen only,
  // and each is a WARNING: it tightens a pass into a question, and an unread detail is "check with an
  // engineer", never a pass. No state, city or utility is named here; the screen is the profile's.
  if (roofMounted && prescriptiveScreening) {
    const sheets = planSheets(project, documentTexts);
    // (1) FASTENERS INTO THE DECKING with no stated deck-mount basis.
    const deck = readDeckMount(sheets);
    if (!hasStampedEngineering && deck.basisMissing) {
      const contradiction = deck.toFraming.length
        ? ` It also contradicts the set's own statement that the attachments go to the framing members (${describeQuotes(deck.toFraming)}).`
        : "";
      const half = deck.sheathing.length ? "the listed deck-mount capacity" : deck.capacity.length ? "the sheathing type and thickness" : "the sheathing type and thickness, or the listed deck-mount capacity";
      out.push(finding({
        id: "city.struct.deck-mount-basis-missing",
        severity: "warning",
        category: "structural",
        title: "Attachment detail fastens into the roof decking, with no deck-mount basis",
        message: `The attachment detail fastens into the decking / sheathing, not the framing (${describeQuotes(deck.deckMount)}), and the set does not state ${half}.${contradiction} The prescriptive attachment method assumes attachment to the roof framing; a deck mount needs its own basis, or check it with an engineer. If the deck mount is what gets built and its basis cannot be stated, the design is not prescriptive: the engineered/structural application and the engineer's sealed letter replace the prescriptive checklist (set it on Manual entry → Permit path).`,
        cityFeedback: "Provide the basis for the deck-mounted attachment: the roof sheathing type and thickness, and the listed capacity of the deck mount in that sheathing (manufacturer listing or evaluation report). Otherwise attach to the roof framing members, or provide a non-prescriptive design sealed by an engineer.",
        designTeamAction: "Either revise the attachment detail to fasten into the framing members (and match the framing note), or add the sheathing type/thickness and the deck mount's listed capacity to the attachment sheet; if neither can be stated, route the structure to an engineer.",
        evidenceNeeded: ["Attachment detail showing the fastener target (framing member or decking)", "Roof sheathing type and thickness", "Deck-mount listed capacity (manufacturer listing / evaluation report)", "Otherwise: sealed engineering for the deck-mounted attachment (non-prescriptive design)"],
        codeReferences: [...oregonWorksheetRefs, roofLoadsRef],
      }));
    }
    // (2) FRAMING TYPE: the parse against every schedule / callout on the sheets.
    const planFrame = readPlanFraming(sheets.map((s) => s.text).join("\n")).framingType;
    const parsedFrame = trussFraming ? "truss" : /\brafter/i.test(framingTypeText) && !/\btruss/i.test(framingTypeText) ? "rafter" : "";
    if (planFrame && parsedFrame && planFrame.value !== parsedFrame) {
      out.push(finding({
        id: "city.struct.framing-type-conflict",
        severity: "warning",
        category: "structural",
        title: `Framing type: the plans say ${planFrame.value}, the parse says ${parsedFrame}`,
        message: `Every framing schedule / callout the plans state reads ${planFrame.value === "truss" ? "TRUSS" : "RAFTER"} ("${planFrame.excerpt}"), but the project records "${framingTypeText}". The prescriptive checklist asks truss vs rafter, and the two arms ask different things (a truss: spacing; a rafter: spacing, span table and the rafter exception), so the framing row cannot be answered until the framing type is confirmed.`,
        cityFeedback: "Confirm the roof framing type (rafters or trusses) and make the framing schedule, the structural notes and the prescriptive checklist agree.",
        designTeamAction: `Confirm the framing type on site or with the designer and correct the project's framing type (Manual entry) to match the plans${planFrame.value === "truss" ? "" : "; a rafter roof also needs the span and the rafter exception answered"}.`,
        evidenceNeeded: ["Framing type (rafter or truss) per roof plane", "Framing schedule matching the structural notes"],
        codeReferences: [...oregonWorksheetRefs, roofLoadsRef],
      }));
    }
    // (3) ROOF vs GROUND SNOW labels across sheets — the screen keys on GROUND snow.
    const snowIssue = readSnowLabels(sheets, num(project, ["snow", "groundSnowLoad"]));
    if (snowIssue) {
      out.push(finding({
        id: "city.struct.snow-load-label-conflict",
        severity: "warning",
        category: "structural",
        title: snowIssue.kind === "conflict" ? "Snow load labelled ground snow on one sheet and roof snow on another" : "Ground snow load not stated; the plans give only a roof snow load",
        message: `${describeSnowLabelIssue(snowIssue).replace(/^./, (c) => c.toUpperCase())}. The prescriptive screen compares the GROUND snow load (Pg) with its limit; a roof snow load is a different, smaller quantity, so the screen's snow input is not read until the labels agree. Check it with an engineer.`,
        cityFeedback: "State the ground snow load (Pg) and, if shown, the roof snow load (pf) with their own labels, consistently on every sheet.",
        designTeamAction: "Correct the design-criteria labels so the ground snow load and the roof snow load are each stated once and agree across the cover sheet and the structural sheets.",
        evidenceNeeded: ["Ground snow load (Pg), labelled", "Roof snow load (pf), labelled, if stated", "Same values on every sheet"],
        codeReferences: [...oregonWorksheetRefs, roofLoadsRef],
      }));
    }
  }

  // TILE ROOFS (roofCovering.ts is the one predicate). A tile roof is attached differently
  // (tile hook / tile-replacement mount / comp-out), leaks differently (the flashing detail is the
  // tile's, not a comp flashing), and weighs 9-12 psf where composition weighs 2-4 — so a calc
  // carrying a shingle roof's dead load under-reads the framing. Each finding quotes what the
  // package says; none fires on a composition, metal or membrane roof.
  const covering = classifyRoofCovering(str(project, "roofMaterial"), str(project, "roofMaterialSubtype"));
  if (roofMounted && covering.family === "tile") {
    const roofLabel = `${str(project, "roofMaterial")}${covering.subtype && !str(project, "roofMaterial").toLowerCase().includes(covering.subtype.toLowerCase()) ? ` (${covering.subtype})` : ""}`;
    const parsedMethod = tileAttachmentMethodOf(str(project, "tileAttachmentMethod"));
    const textMethods = tileAttachmentFromText(all);
    const distinctText = [...new Set(textMethods.map((m) => m.method))];
    if (!parsedMethod && distinctText.length !== 1) {
      out.push(finding({
        id: "city.struct.tile-attachment-missing",
        severity: distinctText.length === 0 ? "blocker" : "warning",
        category: "structural",
        title: distinctText.length === 0 ? "Tile roof with no tile attachment method" : "Tile attachment method ambiguous",
        message: distinctText.length === 0
          ? `The roof is ${roofLabel}, but no tile attachment method (tile hook, tile-replacement mount, or comp-out) is named anywhere in the package.`
          : `The roof is ${roofLabel}, and the package names more than one tile attachment method: ${textMethods.map((m) => `${m.method} ("${m.quote}")`).join("; ")}.`,
        cityFeedback: "Identify the attachment listed for tile roofs (tile hook, tile-replacement mount/flashing, or comp-out), with the manufacturer detail showing how the tile is cut/replaced and flashed.",
        designTeamAction: "Add the tile attachment detail and its manufacturer spec sheet; name one method per roof plane.",
        evidenceNeeded: ["Tile attachment detail (hook / replacement mount / comp-out)", "Attachment manufacturer spec sheet listing tile roofs", "Flashing detail for the tile attachment"],
        codeReferences: [roofLoadsRef],
      }));
    }
    const method = parsedMethod || (distinctText.length === 1 ? distinctText[0] : "");
    if (method && !/\bflash(?:ing|ings|ed|foot)?\b/i.test(all)) {
      out.push(finding({
        id: "city.struct.tile-flashing-missing",
        severity: "warning",
        category: "structural",
        title: "Tile attachment flashing detail not shown",
        message: `The roof is ${roofLabel} with a ${method} attachment, but the package shows no flashing/waterproofing detail for it.`,
        cityFeedback: `Provide the flashing/waterproofing detail for the ${method} on the ${roofLabel} roof (under-tile flashing, replacement-tile flashing, or the comp-out patch flashing).`,
        designTeamAction: "Add the manufacturer's flashing detail for the tile attachment to the attachment sheet.",
        evidenceNeeded: ["Tile attachment flashing detail"],
        codeReferences: [roofLoadsRef],
      }));
    }
    const statedDl = statedRoofDeadLoads(all);
    const light = statedDl.filter((d) => d.psf < TILE_MIN_ROOF_DEAD_LOAD_PSF);
    if (statedDl.length === 0 || light.length === statedDl.length) {
      out.push(finding({
        id: "city.struct.tile-dead-load",
        severity: "warning",
        category: "structural",
        title: statedDl.length === 0 ? "Roof dead load for the tile not stated" : "Roof dead load reads like a shingle roof",
        message: statedDl.length === 0
          ? `The roof is ${roofLabel} (tile weighs roughly ${TILE_MIN_ROOF_DEAD_LOAD_PSF}-12 psf), and no roof dead load including the tile is stated in the package.`
          : `The roof is ${roofLabel}, but the stated roof dead load ${light.map((d) => `${d.psf} psf ("${d.quote}")`).join("; ")} is below the roughly ${TILE_MIN_ROOF_DEAD_LOAD_PSF}-12 psf a tile covering alone weighs.`,
        cityFeedback: "State the existing roof dead load including the tile covering in the structural calculation, and show the framing carries it plus the PV dead load.",
        designTeamAction: "Update the structural calculation / letter to include the tile weight in the roof dead load.",
        evidenceNeeded: ["Roof dead load including tile (psf)", "PV dead load (psf)", "Framing check with both"],
        codeReferences: [roofLoadsRef],
      }));
    }
    // A path engineered ONLY by a design fact (#487: a stated manufactured home) asks for the sealed
    // letter as an advisory (resolveStampRequirement); this outside-row hold never comes from it.
    const tilePath = resolvePermitPath(project);
    const needsStamp = tilePath.needsEngineeredDocs && tilePath.engineeredByDesignOnly !== true;
    if (needsStamp && !hasStampedEngineering && !out.some((f) => f.id === "city.struct.stamped-engineering-missing")) {
      out.push(finding({
        id: "city.struct.tile-stamped-engineering-missing",
        // A person confirmed the engineer's letter (#198): only its seal is left to verify.
        severity: structuralCertification ? "warning" : "blocker",
        category: "structural",
        title: structuralCertification
          ? "Tile roof on the engineered path — verify the seal on the structural pages"
          : "Tile roof on the engineered path with no stamped engineering",
        message: `The roof is ${roofLabel}; ${project.state.toUpperCase() === "OR" ? "Oregon's prescriptive roofing row does not admit tile, so" : "the resolved permit path is engineered, so"} the job files the engineered/structural application and needs a stamped structural calculation — ${structuralCertification
          ? `the engineer's structural letter is on file, confirmed by ${structuralCertification.confirmedBy} ${structuralCertification.confirmedAt.slice(0, 10)}; the text layer cannot see a seal, so a person verifies it.`
          : stamped.tier === "plan-set"
            ? "none is attached as its own document. The plan set reads as carrying one; that reading is text, not a seal, so a person confirms it (Confirm structural letter) or attaches it."
            : "none is in the package."}`,
        cityFeedback: "Provide the stamped/sealed structural calculation or engineer's letter covering the tile roof's dead load, the framing, and the tile attachment point loads.",
        designTeamAction: structuralCertification
          ? "Verify the seal on the structural pages: confirm the engineer's seal and signature are on the letter, and that it covers the tile roof's dead load and attachment point loads."
          : "Obtain the sealed engineering from the engineer of record and file the engineered/structural application (not the prescriptive checklist).",
        evidenceNeeded: [structuralCertification ? "PE seal and signature on the engineer's structural letter" : "Stamped/sealed structural calculation or letter", "Roof dead load including tile", "Tile attachment point loads"],
        codeReferences: [...oregonWorksheetRefs, roofLoadsRef],
      }));
    }
  }

  // THE PLAN'S WEIGHT TABLE, CHECKED AGAINST ITSELF AND THE BOUND DATA SHEET (#448; planLoadTable.ts).
  // The dead load and point loads the screen and the engineer's letter lean on are the table's bottom
  // lines, and the parse saves them as printed. Each finding is arithmetic on the sheet's own numbers
  // (every input read cleanly on one sheet), so each is a WARNING naming the numbers; a table the text
  // layer printed apart, or a value read two ways, is unread and raises nothing. Any jurisdiction.
  if (roofMounted) {
    const sheets = planSheets(project, documentTexts);
    const tables = readLoadTables(sheets);
    if (tables.length) {
      const evidence = (issues: LoadTableIssue[], label: string): ReviewerFindingEvidence[] => issues.flatMap((i) => i.excerpts.slice(0, 3).map((excerpt) => ({
        kind: "source_excerpt" as const, label, source: i.sheet, excerpt, confidence: "high" as const,
        pageHint: i.sheet, screenshotPath: "", verifier: "rule_engine" as const, note: i.detail,
      })));
      const weightIssues = moduleWeightIssues(tables, readDatasheetModuleWeight(sheets));
      if (weightIssues.length) {
        const kgAsLb = weightIssues.some((i) => i.kind === "module-weight-kg-as-lb");
        out.push({
          ...finding({
            id: "city.struct.module-weight-mismatch",
            severity: "warning",
            category: "structural",
            title: kgAsLb ? "Weight table uses the module's kilogram weight as pounds" : "Module weight on the weight table does not match the module",
            message: `${weightIssues.map((i) => i.detail).join(" ")} The PV dead load (psf) and the point load at each attachment are computed from this weight, so they are off by the same ratio.`,
            cityFeedback: "Correct the module weight in the array weight / loading calculation to the listed module's weight (per its data sheet), and update the dead load (psf) and point loads that follow from it, including in the structural letter if one relies on them.",
            designTeamAction: "Take the module weight from the module data sheet (in pounds), recompute the module total, total weight, dead load psf and point load per attachment, and correct the weight table (and the engineer's letter where it quotes them).",
            evidenceNeeded: ["Module weight in pounds from the module data sheet", "Recomputed dead load (psf) and point load per attachment"],
            codeReferences: [roofLoadsRef],
          }),
          evidenceStatus: "verified",
          evidenceFound: evidence(weightIssues, "Module weight stated"),
        });
      }
      const mathIssues = loadTableMathIssues(tables, { ballasted: Boolean(ballast) });
      const ballastMissing = mathIssues.filter((i) => i.kind === "ballast-line-missing");
      const arithmetic = mathIssues.filter((i) => i.kind !== "ballast-line-missing");
      if (arithmetic.length) {
        out.push({
          ...finding({
            id: "city.struct.load-table-math",
            severity: "warning",
            category: "structural",
            title: "The weight table's numbers do not add up",
            message: `${arithmetic.slice(0, 4).map((i) => i.detail).join(" ")} The dead load (psf) and the point load per attachment the design relies on come from these lines.`,
            cityFeedback: "Correct the array weight / loading calculation so its lines agree: module count x module weight, modules + racking (+ ballast) = total weight on the roof, total weight / number of attachments = point load, total weight / array area = distributed load (psf).",
            designTeamAction: "Recompute the weight table from the module count, the module and racking weights and the attachment count on the plans, and correct the totals, point load and psf (and the engineer's letter where it quotes them).",
            evidenceNeeded: ["Weight table with module count, module weight, racking (and ballast) weight, total weight, attachment count, point load and psf that agree"],
            codeReferences: [roofLoadsRef],
          }),
          evidenceStatus: "verified",
          evidenceFound: evidence(arithmetic.slice(0, 4), "Weight table line"),
        });
      }
      if (ballastMissing.length) {
        out.push({
          ...finding({
            id: "city.struct.load-table-ballast-missing",
            severity: "warning",
            category: "structural",
            title: "Ballasted array: the weight table leaves out the ballast",
            message: `${ballastMissing[0].detail} The racking is ballasted (${ballast}), so the dead load on the roof and the loads the framing must carry include the ballast blocks; the stated dead load is not settled until they are added.`,
            cityFeedback: "Add the ballast (block count and weight) to the array weight / loading calculation and show the total dead load on the roof including ballast, with the roof structure's capacity for it.",
            designTeamAction: "Add a ballast line (count x block weight, from the ballast layout / racking manufacturer's calculation) to the weight table, recompute the total weight and dead load psf, and have the roof capacity checked for that load.",
            evidenceNeeded: ["Ballast block count and weight in the weight table", "Total dead load including ballast", "Roof capacity for the ballasted dead load"],
            codeReferences: [roofLoadsRef],
          }),
          evidenceStatus: "verified",
          evidenceFound: evidence(ballastMissing, "Weight table without ballast"),
        });
      }
    }
  }

  const snow = num(project, ["snow", "groundSnowLoad"]);
  const deadLoad = num(project, ["deadLoad", "pvDeadLoad"]);
  const wind = str(project, "wind") || str(project, "windExposure");
  if (roofMounted && prescriptiveScreening && (snow == null || deadLoad == null || !wind)) {
    out.push(finding({
      id: "city.struct.loads-missing",
      severity: screeningSeverity,
      category: "structural",
      title: "Structural load criteria missing",
      message: "Ground snow load, PV dead load, and/or wind exposure were not captured for prescriptive structural screening.",
      cityFeedback: "Provide design load criteria on the plans: ground snow load, roof/PV dead load, wind exposure, roof slope, and whether the project remains within the prescriptive checklist limits.",
      designTeamAction: "Add load criteria to the structural notes or provide stamped engineering.",
      evidenceNeeded: ["Ground snow load", "PV dead load psf", "Wind exposure", "Roof slope"],
      codeReferences: [...oregonWorksheetRefs, roofLoadsRef],
    }));
  }

  // PRESENT IS NOT ENOUGH — the stated VALUES are compared with each other and with the
  // jurisdiction's recorded criteria (designCriteria.ts). Needs the jurisdiction context:
  // without one there is nothing to compare against and no citation to render, so the
  // legacy no-context path (pinned by the Oregon golden) is untouched.
  // The permit path picks the state minimum ground snow load (prescriptive vs engineered). The
  // operator override decides first, as it does for the path itself (permitPath.resolvePermitPath).
  const designPath = pathWordingScope(str(project, "permitPathOverride")) || pathWordingScope(str(project, "permitPath"));
  if (ctx) out.push(...evaluateDesignCriteriaFindings(project, ctx, { roofMounted, extraTexts: documentTexts, permitPath: designPath, ...(filedAt ? { filedAt } : {}) }));
  // The jurisdiction's LOCAL AMENDMENTS, compared with the plan where research classified them, and
  // listed for a person where it could not (amendmentChecks.ts, #145).
  if (ctx) out.push(...evaluateAmendmentFindings(project, ctx, { extraTexts: documentTexts }));
  // What this AHJ corrected on EARLIER plans, once a person approved it as a review rule
  // (ahjReviewRules.ts, #146). A proposed rule runs nothing.
  if (ctx) out.push(...evaluatePriorCorrectionFindings(project, ctx, { extraTexts: documentTexts }));

  // What the package itself states (parser commentary excluded — see packageTextSources).
  const packageTexts = packageTextSources(project, documentTexts);

  // MANUFACTURED HOME — the prescriptive path does not apply, and an engineered design must
  // carry the new load through the walls to the ground. Not gated on a jurisdiction context:
  // this is what the structure IS, not a threshold from a profile (see structureType).
  //
  // TWO CONFIDENCE LEVELS, ONE PREDICATE. A STATED structure type (the operator's intake answer
  // or the parser's structureType field) is a BLOCKER. A structure only the package TEXT
  // suggests is a WARNING asking for the structure type to be confirmed: text can be a
  // disclaimer the reader misjudged, and a blocker from a misread sentence stops a real job.
  const structure = structureType(project, documentTexts);
  if (roofMounted && structure.kind === "manufactured_home") {
    const stated = structure.basis === "stated";
    const fromIntake = structure.source === INTAKE_STRUCTURE_SOURCE;
    const detected: ReviewerFindingEvidence = {
      kind: stated ? "field_value" : "source_excerpt",
      label: "Manufactured home",
      source: structure.source,
      excerpt: structure.excerpt,
      confidence: fromIntake ? "high" : "medium",
      pageHint: "",
      screenshotPath: "",
      verifier: fromIntake ? "normalized_field" : stated ? "parser" : "rule_engine",
      note: stated
        ? "The structure type is recorded as a manufactured (HUD / mobile) home."
        : "Inferred from the package text only — confirm the structure type in the project's intake (Structure type).",
    };
    const identified = stated
      ? `The structure is recorded as a manufactured home ("${structure.excerpt}", ${structure.source})`
      : `The package text suggests a manufactured home ("${structure.excerpt}", ${structure.source}) — inferred from text, not confirmed`;
    const confirmStep = stated ? "" : " First confirm the structure type in the project's intake (Structure type: site-built / manufactured); a site-built answer clears this.";
    const severity: ReviewerFinding["severity"] = stated ? "blocker" : "warning";
    const loadPathRef = ctx
      ? residentialCodeRef(ctx, "R301.1.3", "Engineered design", engineeredDesign.note)
      : engineeredDesign;
    const cityFeedback = "The proposed installation is being placed on a manufactured home. Prescriptive code does not allow this, as these structures are not conventionally designed to support additional loads. Revise the structural design to show how the new loads will be adequately transferred through the existing roof framing and walls to the foundation / ground below (continuous load path).";
    // ONE ANSWER WITH THE PATH (#487). A STATED manufactured home is one of the resolver's settled design
    // facts (permitPath.designOffPrescriptiveReasons): the resolved path is already engineered, the
    // checklist is off the document list and the sealed letter is on it. When the plan set still files
    // it as prescriptive, the finding below says the path has moved and why; a manufactured home the TEXT
    // only suggests does not route the path, so its finding says what follows once a person confirms it.
    const pathDesignReasons = resolvePermitPath(project).designReasons ?? [];
    const ifConfirmed = pathDesignReasons.length
      ? " The resolved permit path is engineered because of it: the engineered/structural application with the engineer's sealed letter replaces the prescriptive checklist."
      : stated ? "" : " If confirmed (intake: Structure type = manufactured), the permit path becomes engineered: the engineered/structural application with the engineer's sealed letter replaces the prescriptive checklist.";
    if (prescriptive) {
      out.push({
        ...finding({
          id: "city.struct.manufactured-home-prescriptive",
          severity,
          category: "structural",
          title: "Manufactured home on the prescriptive path",
          message: `${identified}, and the plan set files it as prescriptive. The prescriptive rooftop-PV provisions assume conventional light-frame construction; a manufactured home needs an engineered design.${ifConfirmed}`,
          cityFeedback,
          designTeamAction: `Route the design to a structural engineer: an engineered design (not the prescriptive checklist) that shows the continuous load path from the PV attachments through the roof framing and walls to the foundation/piers.${confirmStep}`,
          evidenceNeeded: ["Stamped engineered design for the manufactured home", "Continuous load path: attachments -> roof framing -> walls -> foundation/piers", "Framing members as built (manufactured trusses, size and spacing)"],
          codeReferences: [loadPathRef],
        }),
        evidenceStatus: stated ? "verified" : "weak",
        evidenceFound: [detected],
      });
    } else {
      const loadPath = affirmedIn(packageTexts, LOAD_PATH_TO_FOUNDATION);
      if (!loadPath) {
        out.push({
          ...finding({
            id: "city.struct.manufactured-home-load-path",
            severity,
            category: "structural",
            title: "Manufactured home — engineering does not show a load path to the foundation",
            message: `${identified}, and no engineering text in the package shows how the new PV load reaches the foundation (a continuous load path through the walls). An attachment/rafter check alone does not answer it.${pathDesignReasons.length ? " The permit path is engineered because of it: the engineered/structural application and the engineer's sealed letter are owed, not the prescriptive checklist." : ""}`,
            cityFeedback,
            designTeamAction: `Have the engineer of record extend the design from the attachments through the roof framing, walls and floor system to the foundation/piers, and state the continuous load path in the sealed letter.${confirmStep}`,
            evidenceNeeded: ["Sealed engineering showing the continuous load path to the foundation/piers", "Wall and foundation/pier capacity for the added load"],
            codeReferences: [loadPathRef],
          }),
          evidenceStatus: "missing",
          evidenceFound: [detected],
        });
      }
    }
  }

  // UL LISTINGS — module (UL 61730 / UL 1703) and racking/mounting (UL 2703), stated in the
  // package. An attached module_spec DOCUMENT is not the answer by itself: a coastal Oregon city
  // asked for exactly these listings on a package that carried one. Its text is read (it is in
  // the plan-set text), its presence is not. Gated on a jurisdiction context like the criteria
  // rules above — the legacy no-context path is pinned by the Oregon golden.
  // ANY MOUNT (#533). A ground or carport array carries UL 61730 / 1703 modules on UL 2703 racking
  // exactly as a roof array does; the gate used to be `ctx && roofMounted`, so a job read as ground
  // or carport never had the listings checked at all. Only the racking's words follow the mount —
  // the roof wording is unchanged, and so is the severity (listingEvidenceRequired).
  if (ctx && newArray) {
    const listingMount = roofMounted ? "roof" : mountKind(project, all);
    const racking = listingMount === "ground" ? "ground-mount racking" : listingMount === "carport" ? "carport racking/mounting" : "racking/mounting";
    const mountNote = listingMount === "ground"
      ? " A ground-mounted array needs listed modules and UL 2703 racking as much as a roof array does."
      : listingMount === "carport"
        ? " A carport array needs listed modules and UL 2703 racking as much as a roof array does."
        : "";
    const cityFeedback = listingMount === "ground"
      ? "Provide UL listing for the panels and the ground-mount racking and mounting hardware."
      : listingMount === "carport"
        ? "Provide UL listing for the panels and the carport's racking and mounting hardware."
        : "Provide UL listing for the panels, mounting and racking hardware.";
    // The package text, the module datasheet's vision read and the title-block-only sheets' vision
    // read (#532) — one reader, packageListings, which the review gate also asks before paying for a read.
    const listings = packageListings(project, documentTexts);
    const moduleListing = listings.module;
    const rackingListing = listings.racking;
    if (!moduleListing || !rackingListing) {
      const missing = [!moduleListing ? "module listing (UL 61730 or UL 1703)" : "", !rackingListing ? `${racking} listing (UL 2703)` : ""].filter(Boolean);
      const found = [moduleListing, rackingListing].filter((x): x is Affirmed => x != null);
      // WHAT WAS READ. Where the title-block-only sheets were tested for a listing read, the
      // statement of which sheets were and were not read (or, with none, the test that found none
      // and what it leaves unread) replaces "cut sheets whose pages are images are not read" —
      // which is then no longer the whole truth. Without it (no read was run) the sentence stands.
      const coverage = str(project, IMAGE_SHEET_LISTING_COVERAGE_KEY);
      const whereLooked = coverage
        ? `in the package text or on any title-block-only sheet read by vision. ${coverage}`
        : "in the package text that could be read (cut sheets whose pages are images are not read).";
      // A roof-attachment listing (UL 2703A) is the flashing's, not the racking's: shown, never a pass.
      const attachmentNote = !rackingListing && listings.attachment
        ? ` A roof-attachment listing (UL 2703A, ${listings.attachment.source}) was found; it lists the attachment/flashing, not the ${racking}.`
        : "";
      // A CALLOUT BY DEFAULT, A WARNING WHERE THE JURISDICTION HAS ASKED. It fired as a warning on
      // every roof job on production (19 of 19): most plan sets name the listings only on the
      // attached cut sheets, whose text is often image-only and never read — so "not found" is
      // an absence we could not fully check. Where the jurisdiction's profile records that it
      // asks for listing evidence (prescriptive.listingEvidenceRequired — learned from an AHJ
      // correction through a human, or researched), the same absence is a warning there.
      const listingAsked = ctx.prescriptive.listingEvidenceRequired === true;
      out.push({
        ...finding({
          id: "city.plan.ul-listings-missing",
          severity: listingAsked ? "warning" : "callout",
          category: "plan_set",
          title: "UL listing for modules / racking not shown",
          message: `No ${missing.join(" or ")} was found ${whereLooked} UL 1741 (inverters) and UL 1699B (arc-fault) are different listings and do not answer this.`
            + attachmentNote
            + mountNote
            + (listingAsked ? ` ${ctx.ahj || "This jurisdiction"} has asked for this listing evidence before.` : ""),
          cityFeedback,
          designTeamAction: `Add the module UL 61730 (or UL 1703) listing and the ${racking} UL 2703 listing to the plan set — equipment notes or the attached cut sheets/certificates.`,
          evidenceNeeded: missing.map((m) => `${m[0].toUpperCase()}${m.slice(1)} on the plan set or an attached cut sheet/certificate`),
          codeReferences: [residentialCodeRef(ctx, equipmentListings.section, equipmentListings.title, equipmentListings.note)],
        }),
        evidenceStatus: found.length ? "weak" : "missing",
        // NEVER EMPTY. reviewerEngine.attachEvidence fills an empty list from the finding's topic
        // — "racking" in the title maps it to rackingAttachment — and overwrites the status with
        // that topic's: "verified" on any plan set with a flashing detail, i.e. "UL listing not
        // shown — evidence: verified". The absence is the evidence.
        evidenceFound: [
          ...(found.length
            ? found.map((f) => affirmedEvidence(f, "Listing stated", "Listing found in the package."))
            : [{
              kind: "absence_check" as const,
              label: "UL 61730 / UL 1703 / UL 2703 not stated",
              source: coverage ? "Package text and title-block-only sheets read by vision" : "Package text",
              excerpt: "No module (UL 61730 / UL 1703) or racking (UL 2703) listing in the package text.",
              confidence: "low" as const,
              pageHint: "",
              screenshotPath: "",
              verifier: "rule_engine" as const,
              note: coverage ? `Absence check over the package text (parser commentary excluded). ${coverage}` : "Absence check over the package text (parser commentary excluded).",
            }]),
          ...(listings.attachment
            ? [affirmedEvidence(listings.attachment, "Attachment listing (UL 2703A)", "Lists the roof attachment/flashing; the racking itself is listed to UL 2703.")]
            : []),
        ],
      });
    }
  }

  // ATTACHMENT SPACING vs THE JURISDICTION'S LIMIT. The profile's prescriptive
  // maxAttachmentSpacingIn is data (learned from an AHJ comment through a human, or
  // researched) — no number lives here. The plan's FIELD spacing is the larger of what it
  // states: "4'-0\" O.C. (24\" O.C. within 3 ft of edges)" is 48" in the field.
  //
  // "ANCHOR", NOT "ATTACHMENT", IN THE ID AND TITLE — ON PURPOSE. This finding is a MEASURED
  // result (48 > 24), and reviewerVision relaxes any warning/blocker whose id/title maps to a
  // plan topic (topicForFinding: /attachment|racking|mount/ -> rackingAttachment) once a sheet
  // image merely SHOWS a spacing — the same trap that softened a real 705.12 violation. It is
  // listed in reviewerVision's MEASURED_FINDING_IDS (visionMeasuredCriteria.test.ts pins that);
  // the wording is a second guard, and structureListingsSpacing.test.ts fails if a rename makes
  // it relaxable.
  const ahjMaxSpacing = ctx && typeof ctx.prescriptive.maxAttachmentSpacingIn === "number" && ctx.prescriptive.maxAttachmentSpacingIn > 0
    ? ctx.prescriptive.maxAttachmentSpacingIn
    : null;
  if (ctx && roofMounted && ahjMaxSpacing != null) {
    const who = ctx.ahj || ctx.state || "the jurisdiction";
    const stated: Array<{ inches: number; source: string; excerpt: string }> = [];
    for (const key of ["attachmentSpacingIn", "attachmentEdgeSpacingIn"]) {
      const v = num(project, [key]);
      if (v != null && v >= 6 && v <= 96) stated.push({ inches: v, source: PARSED_FIELDS_SOURCE, excerpt: `${key}: ${str(project, key)}`.slice(0, 80) });
    }
    for (const source of packageTexts) {
      for (const s of extractAttachmentSpacings(source.text)) stated.push({ inches: s.inches, source: source.label, excerpt: s.excerpt });
    }
    const profileNote = ctx.verified ? "human-verified code profile" : "seeded code profile (not yet human-verified)";
    const ref = residentialCodeRef(ctx, roofLoads.section, roofLoads.title, roofLoads.note);
    // The tier of the limit this rule measures against, in words (review-audit draft 07).
    const spacingBasis = fieldRuleBasis(ctx, "prescriptive.maxAttachmentSpacingIn");
    if (!stated.length) {
      out.push(finding({
        ruleBasis: spacingBasis,
        id: "city.struct.anchor-spacing-unchecked",
        severity: "callout",
        category: "structural",
        title: "Roof anchor spacing not readable — not checked against the jurisdiction's limit",
        message: `${who} accepts roof attachments at no more than ${ahjMaxSpacing}" o.c. (${profileNote}), and no attachment spacing could be read from the package, so it has NOT been checked.`,
        cityFeedback: `Show the roof-attachment spacing on the plans; ${who} limits it to ${ahjMaxSpacing}" o.c.`,
        designTeamAction: `Confirm the attachment spacing on the roof plan / attachment detail is no more than ${ahjMaxSpacing}" o.c.`,
        evidenceNeeded: ["Attachment spacing (field and edge zones) on the roof plan or attachment detail"],
        codeReferences: [ref],
        installerCallout: false,
      }));
    } else {
      const fieldSpacing = Math.max(...stated.map((s) => s.inches));
      if (fieldSpacing <= ahjMaxSpacing) {
        out.push(passRecord({
          ruleId: "city.struct.anchor-spacing-exceeds-ahj", category: "structural", title: "Roof anchor spacing against the jurisdiction's limit",
          codeReferences: [ref], ruleBasis: spacingBasis,
          arithmetic: `The plan's widest attachment spacing is ${fieldSpacing}" o.c. (${[...new Set(stated.filter((x) => x.inches === fieldSpacing).map((x) => x.source))].join(", ")}) <= ${who}'s ${ahjMaxSpacing}" o.c. limit.`,
        }));
      }
      if (fieldSpacing > ahjMaxSpacing) {
        const over = stated.filter((s) => s.inches > ahjMaxSpacing);
        out.push({
          ...finding({
            ruleBasis: spacingBasis,
            id: "city.struct.anchor-spacing-exceeds-ahj",
            severity: screeningSeverity,
            category: "structural",
            title: "Roof anchor spacing exceeds the jurisdiction's limit",
            message: `The plan's field attachment spacing is ${fieldSpacing}" o.c. (${[...new Set(over.map((s) => s.source))].join(", ")}); ${who} accepts at most ${ahjMaxSpacing}" o.c. (${profileNote}).`,
            cityFeedback: `Provide updated mounting spacing. The mounting spacing should be ${ahjMaxSpacing}" o.c. or less.`,
            designTeamAction: `Revise the attachment layout and detail to ${ahjMaxSpacing}" o.c. maximum (field and edge zones), or provide engineering that justifies the wider spacing where the jurisdiction accepts it.`,
            evidenceNeeded: [`Attachment spacing at or below ${ahjMaxSpacing}" o.c. on the roof plan and attachment detail`, ...over.slice(0, 3).map((s) => `${s.inches}" o.c. stated (${s.source})`)],
            codeReferences: [ref],
          }),
          evidenceStatus: "verified",
          evidenceFound: over.slice(0, 6).map((s) => affirmedEvidence({ source: s.source, excerpt: s.excerpt }, `Attachment spacing ${s.inches}" o.c.`, `Compared against ${who}'s ${ahjMaxSpacing}" o.c. limit.`)),
        });
      }
    }
  }

  // THE PACKAGE AGAINST ITS OWN LIMIT (#493). Agencies send back "revise PV 1.1's 48-inch attachment
  // spacing to match the engineering letter's 17-39 inch limits" and "the notes still say 4' o.c.":
  // the design states one spacing, and a sheet or letter in the SAME package sets a smaller maximum.
  // No jurisdiction value is involved (that is anchor-spacing-exceeds-ahj, which runs only on a
  // profile's limit), so this runs on every roof-mounted array. Only the documents' own words count
  // (sheetTextSources: never the parser's commentary, never a parsed field that may echo the limit),
  // and never a maker's cut sheet: its span tables list a maximum per wind and snow case. A limit or a
  // spacing tied to a roof zone or an edge distance ("24 IN. O.C. WITHIN 3 FT OF A ROOF EDGE") is the
  // ordinary edge-zone design and is compared with nothing. Measured, so vision never relaxes it
  // (reviewerVision MEASURED_FINDING_IDS); "anchor" in the id and title keeps it off the
  // rackingAttachment topic as a second guard. A warning: the agency, or the engineer, decides which
  // number stands.
  if (roofMounted) {
    const readings = sheetTextSources(project, documentTexts)
      .filter((s) => !SPEC_SHEET_SOURCE.test(s.label))
      .flatMap((s) => classifyAttachmentSpacings(s.text).filter((r) => !r.zoned).map((r) => ({ ...r, source: s.label })));
    const limits = readings.filter((r) => r.role === "limit");
    const used = readings.filter((r) => r.role === "stated");
    if (limits.length && used.length) {
      const tightest = limits.reduce((a, b) => (b.inches < a.inches ? b : a));
      const over = used.filter((u) => u.inches > tightest.inches);
      if (over.length) {
        const widest = over.reduce((a, b) => (b.inches > a.inches ? b : a));
        out.push({
          ...finding({
            id: ANCHOR_SPACING_OVER_STATED_MAX_ID,
            severity: "warning",
            category: "structural",
            title: "Roof anchor spacing exceeds the maximum the package itself states",
            message: `The design states attachments at ${widest.inches}" o.c. (${widest.source}: "${widest.excerpt}"), but the package also sets a maximum of ${tightest.inches}" (${tightest.source}: "${tightest.excerpt}"). Neither is tied to a roof zone, so the two cannot both stand.`,
            cityFeedback: `Make the attachment spacing on the roof plan, the attachment detail and the structural notes or engineering letter agree; the package states ${widest.inches}" o.c. and a ${tightest.inches}" maximum. Show the field and edge/corner zone spacings and where each zone applies.`,
            designTeamAction: `Revise the attachment layout and notes to ${tightest.inches}" o.c. or less, or have the engineer confirm the ${widest.inches}" spacing and correct the stated maximum; then make every sheet say the same.`,
            evidenceNeeded: [`Attachment spacing (field and edge/corner zones) agreeing across the roof plan, attachment detail and engineering letter`, `${widest.inches}" o.c. stated (${widest.source})`, `${tightest.inches}" maximum stated (${tightest.source})`],
            codeReferences: [ctx ? residentialCodeRef(ctx, roofLoads.section, roofLoads.title, roofLoads.note) : roofLoads],
          }),
          evidenceStatus: "verified",
          evidenceFound: [
            affirmedEvidence({ source: widest.source, excerpt: widest.excerpt }, `Attachment spacing ${widest.inches}" o.c.`, "The spacing the design states."),
            affirmedEvidence({ source: tightest.source, excerpt: tightest.excerpt }, `Maximum ${tightest.inches}"`, "A maximum stated in the same package, tied to no roof zone."),
          ],
        });
      }
    }
  }

  if (rsdApplies && !hasAny(all, RAPID_SHUTDOWN_PATTERNS)) {
    const { mlpe } = mlpeDesign(project, all, packageTexts);
    out.push(finding({
      id: "city.elec.rapid-shutdown-missing",
      // MLPE designs (microinverters / RSD optimizers) satisfy module-level rapid
      // shutdown inherently — the remaining gap is the plan callout/label, which is
      // a warning, not a staging blocker.
      severity: mlpe ? "warning" : "blocker",
      category: "electrical",
      title: mlpe ? "Rapid shutdown callout missing (MLPE design)" : "Rapid shutdown not shown",
      message: (mlpe
        ? "The design uses microinverters/module-level power electronics, which provide inherent module-level rapid shutdown, but the plans do not call out NEC 690.12 compliance or the RSD label."
        : "No rapid shutdown callout or equipment evidence was detected.")
        + (nec ? ` The adopted NEC ${nec.edition} ${nec.rapidShutdown.article} requires ${nec.rapidShutdown.limits}${unconfirmedNote(nec, ["rapidShutdown.limits"])}.` : "")
        + (nec && isUnconfirmed(nec, "labels.rapidShutdown") ? ` The rapid shutdown label section ${nec.labels.rapidShutdown} is${unconfirmedNote(nec, ["labels.rapidShutdown"])}.` : ""),
      cityFeedback: mlpe
        ? "Add a rapid shutdown note to the electrical plans stating the module-level shutdown basis (microinverter/MLPE listing) and show the required rapid shutdown label/placard for the adopted NEC cycle."
        : "Revise the electrical plans to identify rapid shutdown equipment, initiation/control location, controlled conductors or array boundary basis, and required field marking for the adopted NEC cycle.",
      designTeamAction: mlpe
        ? "Add a 690.12 module-level shutdown note and RSD label callout to the SLD/label schedule (equipment already complies)."
        : "Add RSD equipment and label callouts to the SLD/site/equipment schedule.",
      evidenceNeeded: nec
        ? necRapidShutdownEvidence(nec, mlpe)
        : mlpe
          ? ["690.12 module-level shutdown note", "RSD label/placard callout", "Microinverter/MLPE listing reference"]
          : ["RSD device or inverter listing basis", "RSD initiation/control location", "RSD label/placard callout", "Code-cycle note"],
      codeReferences: nec ? [rapidShutdownRef, necRef(nec.labels.rapidShutdown, rapidShutdownLabel), electricalRef] : [rapidShutdownRef, electricalRef],
    }));
  }

  // THE EDITION'S OWN EVIDENCE (issue #143). A plan set that says "rapid shutdown" has cleared the
  // presence rule above; a 2017+ checker then asks HOW the inside-the-array-boundary requirement is
  // met (a listed PV hazard control system / listed RSD equipment, 690.12(B)(2)), and where the
  // initiation device is (690.12(C): outside, readily accessible, on a dwelling). Rule-3
  // shape: a human-VERIFIED edition and a package whose documents were actually read → blocker;
  // a seeded edition, or nothing but parser fields to read → warning. An MLPE design meets
  // 690.12 inherently, so its gap is documentation: never more than a warning.
  const documentsRead = documentTexts.some((d) => readableDocumentText(d.text)) || readableDocumentText(str(project, "planSetExtractedText"));
  const ruleThreeSeverity: ReviewerFinding["severity"] = ctx?.verified && documentsRead ? "blocker" : "warning";
  if (nec && rsdApplies && hasAny(all, RAPID_SHUTDOWN_PATTERNS)) {
    const { mlpe, equipment } = mlpeDesign(project, all, packageTexts);
    const rs = nec.rapidShutdown;
    const gaps: Array<{ item: string; section: string }> = [];
    // THE EDITION'S OWN OPTIONS (#215). 2017/2020 690.12(B)(2) had a third inside-boundary option,
    // (3) no exposed wiring methods or conductive parts, which the 2023 NEC deleted. Under 2017/2020
    // a "690.12(B)(2)(3)" citation answers the gap as it always has; under 2023 it no longer does.
    // Only that citation counts as relying on the option — never a general "no exposed wiring"
    // note — and a citation that rejects it ("… – NOT USED", #242) answers nothing under either.
    const deletedOption = !rs.noExposedWiringOption && rs.insideBoundaryArticle;
    const listed = affirmedIn(
      withoutRsdOptionTitle(packageTexts),
      rs.noExposedWiringOption ? [...RSD_LISTED_EQUIPMENT_PATTERNS, RSD_NO_EXPOSED_WIRING_CITATION] : RSD_LISTED_EQUIPMENT_PATTERNS,
    );
    const planSheets = sheetTextSources(project, documentTexts).filter((src) => !SPEC_SHEET_SOURCE.test(src.label) && !/handout/i.test(src.label));
    const deletedOptionCited = deletedOption && !listed ? affirmedIn(withoutRsdOptionTitle(planSheets), [RSD_NO_EXPOSED_WIRING_CITATION]) : null;
    if (rs.requiresListedEquipment && rs.insideBoundaryArticle && !listed) {
      gaps.push({ item: "Listed PV hazard control system or listed rapid shutdown equipment for inside the array boundary", section: rs.insideBoundaryArticle });
    }
    if (rs.initiationDeviceArticle && !affirmedIn(packageTexts, RSD_INITIATION_PATTERNS)) {
      gaps.push({ item: "Rapid shutdown initiation device location (readily accessible, outside a dwelling)", section: rs.initiationDeviceArticle });
    }
    if (gaps.length) {
      const sectionList = gaps.map((g) => g.section).join(" / ");
      const editionNote = deletedOptionCited
        ? ` The plans cite ${deletedOptionCited.excerpt} ("no exposed wiring"), an option the NEC ${nec.edition} removed from ${rs.insideBoundaryArticle}${unconfirmedNote(nec, ["rapidShutdown.noExposedWiringOption"])}.`
        : "";
      out.push({
        ...finding({
          id: "city.elec.rapid-shutdown-edition-evidence",
          // A blocker only when no inside-boundary method is identifiable at all: no module-level
          // electronics (microinverters, or optimizer EQUIPMENT), no listed PVHCS / RSD device — on
          // top of a verified edition and documents read (ruleThreeSeverity).
          // A finding that rests ONLY on the deleted option is at most a warning while that table
          // cell is unconfirmed against the code text; another gap beside it keeps its severity.
          severity: mlpe || (deletedOptionCited && isUnconfirmed(nec, "rapidShutdown.noExposedWiringOption") && gaps.every((g) => g.section === rs.insideBoundaryArticle))
            ? "warning"
            : ruleThreeSeverity,
          category: "electrical",
          // The adopted edition is named as the one applied, not as a change from the last cycle —
          // unless the check actually tested a difference (deletedOptionCited).
          title: deletedOptionCited
            ? `Rapid shutdown relies on an option the NEC ${nec.edition} removed`
            : `Rapid shutdown basis not shown for the adopted NEC ${nec.edition}`,
          message: `The plans mention rapid shutdown, but the adopted NEC ${nec.edition} also needs: ${gaps.map((g) => `${g.item} (${g.section})`).join("; ")}.${editionNote}`
            + (equipment.present ? ` Module-level electronics are shown (${equipment.excerpt}); state the ${sectionList} basis and listing for them.` : ""),
          cityFeedback: `Revise the electrical plans to show the NEC ${nec.edition} rapid shutdown basis: ${gaps.map((g) => `${g.section} — ${g.item.toLowerCase()}`).join("; ")}.`,
          designTeamAction: equipment.present
            ? `State the ${sectionList} basis and listing for the named MLPE (${equipment.excerpt}) on the SLD and label schedule (equipment already complies).`
            : mlpe
              ? `Add the MLPE listing as the ${sectionList} basis on the SLD and label schedule (equipment already complies).`
              : `Add the ${sectionList} evidence to the SLD/equipment schedule.`,
          evidenceNeeded: gaps.map((g) => g.item),
          codeReferences: gaps.map((g) => necRef(g.section, rapidShutdown)),
        }),
        ...(equipment.present
          ? { evidenceFound: [affirmedEvidence({ source: equipment.fromField ? PARSED_FIELDS_SOURCE : equipment.source, excerpt: equipment.excerpt }, "Module-level electronics (equipment)", "Optimizer/MLPE equipment on the design: module-level rapid shutdown is present; the listing basis is what is missing.")] }
          : {}),
      });
    }
  }

  if (!hasAny(all, LABEL_SCHEDULE_PATTERNS)) {
    out.push(finding({
      id: "city.elec.labels-missing",
      severity: "warning",
      category: "electrical",
      title: "PV label schedule not obvious",
      message: "The package does not clearly show required PV placards/labels.",
      cityFeedback: "Provide a PV label schedule showing service equipment directory, rapid shutdown label, disconnect labels, backfed breaker warning where applicable, and any AHJ/utility-specific placards.",
      designTeamAction: "Add label sheet or label callouts to the electrical plan.",
      evidenceNeeded: nec
        ? ["Label schedule", "Placard locations", "Backfed breaker warning where applicable", ...necLabelRequirements(nec, { rsdApplies, standAlone: STAND_ALONE.test(all), dcCircuits: !isMicroinverterDesign(project, all) }).map((l) => `${l.label} (${l.section})`)]
        : ["Label schedule", "Placard locations", "Backfed breaker warning where applicable", "Power source directory"],
      codeReferences: nec
        ? necLabelRequirements(nec, { rsdApplies, standAlone: STAND_ALONE.test(all), dcCircuits: !isMicroinverterDesign(project, all) }).map(labelRef)
        : [rapidShutdownRef, powerSourceDirectoryRef],
    }));
  } else if (nec) {
    // A CUT SHEET IS NOT A LABEL. An inverter datasheet prints "rated AC output current" and
    // "maximum DC voltage" as specifications, which would otherwise answer 690.54 / 690.53. Where a
    // source is known to be a spec sheet it is not read for labels; the merged plan-set text, whose
    // sheet types are not known, still is.
    const labelTexts = packageTexts.filter((s) => !SPEC_SHEET_SOURCE.test(s.label));
    // The schedule exists; does it carry the labels THIS edition names? Same rule-3 severity as the
    // rapid-shutdown evidence above. Each missing label is cited by the edition's own section.
    const missingLabels = necLabelRequirements(nec, { rsdApplies, standAlone: STAND_ALONE.test(all), dcCircuits: !isMicroinverterDesign(project, all) })
      .filter((l) => !affirmedIn(labelTexts, l.patterns));
    // AN UNCERTAIN READING MUST NOT BLOCK (#335). With a dedicated label sheet in the package, a
    // label the text did not find is far more often wording the patterns do not know (the directory
    // above) or a placard drawn as an image than a label that is not there. From text alone that is
    // at most a warning: the vision pass still looks at the sheet (needsVision takes warnings) and
    // can relax it, and a human sees it either way. Without a label sheet the rule-3 severity stands.
    const labelSheet = sheetTextSources(project, documentTexts)
      .some((s) => s.label === LABELS_DOCUMENT_SOURCE || hasAny(s.text, LABEL_SHEET_NAMES));
    if (missingLabels.length) {
      out.push(finding({
        id: "city.elec.labels-edition-missing",
        severity: labelSheet ? "warning" : ruleThreeSeverity,
        category: "electrical",
        title: `PV label schedule is missing labels NEC ${nec.edition} requires`,
        message: `The package shows a label schedule, but not: ${missingLabels.map((l) => `${l.label} (${l.section})`).join("; ")}.`
          + (missingLabels.some((l) => l.section === nec.labels.rapidShutdown) && isUnconfirmed(nec, "labels.rapidShutdown") ? ` The rapid shutdown label section ${nec.labels.rapidShutdown} is${unconfirmedNote(nec, ["labels.rapidShutdown"])}.` : "")
          // Any other label section resting on a secondary source says so too (2026's 690.13(C), #334).
          + missingLabels.filter((l) => l.cell && l.cell !== "labels.rapidShutdown" && isUnconfirmed(nec, l.cell))
            .map((l) => ` The ${l.label} section ${l.section} is${unconfirmedNote(nec, [l.cell!])}.`).join(""),
        cityFeedback: `Add the NEC ${nec.edition} labels to the label schedule: ${missingLabels.map((l) => `${l.section} ${l.label}${l.wording ? ` ("${l.wording}")` : ""}`).join("; ")}.`,
        designTeamAction: "Add the missing labels and their locations to the label sheet.",
        evidenceNeeded: missingLabels.map((l) => `${l.label} (${l.section})`),
        codeReferences: missingLabels.map(labelRef),
      }));
    }
  }

  // EDITION UNKNOWN: the generic rules above ran, and the report says why they were generic. Only
  // with a jurisdiction context — the no-context path stays exactly as the Oregon golden pins it.
  if (ctx && !nec) {
    out.push(finding({
      id: "city.code.nec-edition-unknown",
      severity: "callout",
      category: "electrical",
      title: "Adopted NEC edition not known — rapid shutdown, labels and interconnection checked generically",
      message: necAdopted == null
        ? `No adopted electrical code edition is on file for ${ctx.ahj || ctx.state || "this jurisdiction"}, so rapid shutdown (690.12), labels (690.56(C), 705.10) and the interconnection sections were checked for presence only, not against an edition's articles.`
        : `${ctx.ahj || ctx.state || "This jurisdiction"} is on NEC ${necAdopted}, which the edition table does not cover (${Object.keys(NEC_EDITION_REQUIREMENTS).join(", ")}), so rapid shutdown, labels and the interconnection sections were checked for presence only.`,
      cityFeedback: "Confirm the locally adopted NEC edition so rapid shutdown, labeling and interconnection can be checked against its articles.",
      designTeamAction: "Record the jurisdiction's adopted NEC edition on its code profile.",
      evidenceNeeded: ["Adopted NEC edition for the jurisdiction"],
      codeReferences: [rapidShutdownRef],
      installerCallout: false,
    }));
  }

  const intercoText = `${project.interconnectionMethod}\n${str(project, "interco")}`;
  const bus = num(project, ["busRating"]);
  const mainBreaker = num(project, ["mainBreaker"]);
  // On a storage scope the backfed breaker is the battery inverter's (#673: essBreaker, else pvBreaker).
  const pvBreaker = num(project, newArray ? ["pvBreaker"] : ["essBreaker", "pvBreaker"]);

  // WHICH SIDE OF THE SERVICE IS THIS? The 120% busbar screen is NEC 705.12(B)(3)(2) — a
  // LOAD-SIDE rule. A SUPPLY-SIDE (line-side) tap is 705.11 and is not governed by it at all:
  // the question there is whether the tap conductors and their OCPD are sized to the service.
  //
  // The old gate matched the bare word "breaker", so Harper Fakename's parsed interconnection
  // "Supply Breaker" — corroborated by his own plan set, "POINT OF INTERCONNECT, SUPPLY
  // BREAKER FEED THRU LUG" — was measured against the load-side rule and produced a BLOCKER
  // that the code it cites does not support. 200A main + 50A PV on a 200A bus exceeds 240A
  // and would be a real finding on a load-side design; on a supply-side tap it is not the
  // test. Found 2026-09-22 while stress-testing the gate.
  //
  // THREE ANSWERS, NOT TWO, and the third is the honest one. Silence would be worse than the
  // false blocker: a supply-side design still has to be checked, just against a different
  // rule. So supply side gets its own callout naming 705.11, an interconnection naming BOTH
  // is reported as ambiguous rather than guessed, and only a genuine load-side design is
  // measured against 120%.
  const saysSupplySide = SUPPLY_SIDE_WORDS.test(intercoText);
  const saysLoadSide = /load.?side|back.?fed|back.?feed|705\.12/i.test(intercoText);
  // A FEEDER TAP (#415) lands on feeder conductors, not on a busbar: it is a tap, never busbar
  // backfeed, so it is not the load-side branch (no 120 % screen, no busbar calc demanded) even
  // when it is worded "load-side feeder tap". It gets its own callout below.
  const feederTap = !saysSupplySide && FEEDER_TAP_WORDS.test(intercoText);
  // The chain's third branch: reached only when nothing says supply side. Named once so the
  // electrical sizing recompute below asks the same question rather than a copy that can drift.
  const loadSideBranch = !saysSupplySide && !feederTap && /load.side|breaker|back.?feed|bus/i.test(intercoText);

  // RECOMPUTE THE SIZING (#144): the busbar screen with the inverter's real output current, the
  // output circuit's OCPD and conductor, the cold-weather string voltage, and voltage drop. The
  // busbar part runs only on a LOAD-side classification (the chain below). It is the ONE 120 %
  // rule (#153): the adopted NEC edition decides whether it reads the inverter current (2017+)
  // or the PV breaker (older editions). The edition is necAdopted (a defaults context reads
  // unknown), and the citation is that edition's own busbar section (2014: 705.12(D)(2)(3)(b)).
  const sizingFindings = evaluateElectricalSizingFindings(project, {
    documentTexts,
    layoutTexts,
    loadSide: loadSideBranch,
    adoptedNecEdition: necAdopted,
    busbarSection: busbarArt,
    cite,
  });
  // THE WIRE TABLE, TAG BY TAG (#334): EGC vs Table 250.122, the tap's supply-side bonding jumper
  // (250.102(C)(1), only on a supply-side-only classification), ampacity vs OCPD, 40 % fill, and
  // load center spaces vs breaker poles — read from the sheets, an unclear row read as nothing.
  const wireTableFindings = evaluateWireTableFindings(project, {
    documentTexts,
    layoutTexts,
    supplySide: saysSupplySide && !saysLoadSide,
    cite,
  });

  if (saysSupplySide && !saysLoadSide) {
    out.push(finding({
      id: "city.elec.supply-side-tap",
      severity: "callout",
      category: "electrical",
      title: "Supply-side tap — the 120% busbar screen does not apply",
      message: `The interconnection is recorded as "${str(project, "interco") || project.interconnectionMethod}", a supply-side (line-side) connection. NEC ${busbarArt}'s 120% busbar calculation governs LOAD-side connections and is not the applicable test here.`,
      cityFeedback: "Show the supply-side tap detail: tap conductor size and ampacity relative to the service, the PV disconnect/OCPD ahead of the service disconnect, and the labelling required at the service equipment.",
      designTeamAction: `Confirm the tap conductors and overcurrent protection are sized to the service per NEC ${supplyArt}, and that the busbar calculation is correctly omitted rather than missing.`,
      evidenceNeeded: ["Supply-side tap detail on the one-line", "Tap conductor size/ampacity vs service rating", "PV disconnect and OCPD location", "Service-equipment labelling"],
      // 705.11, not 705.12. This finding EXISTS to say the load-side busbar screen does not
      // govern here, so citing the load-side section as its basis contradicted its own text.
      codeReferences: [supplySideRef],
    }));
  } else if (saysSupplySide && saysLoadSide) {
    out.push(finding({
      id: "city.elec.interconnection-ambiguous",
      severity: "warning",
      category: "electrical",
      title: "Interconnection method names both supply side and load side",
      message: `The recorded interconnection ("${str(project, "interco") || project.interconnectionMethod}") carries both supply-side and load-side language, and the two answer to different code sections — ${supplyArt} versus the ${busbarArt} busbar screen.`,
      cityFeedback: "State the interconnection method unambiguously on the one-line, with the calculation that matches it.",
      designTeamAction: "Settle which connection the design actually makes before filing; the reviewer cannot apply the right screen until it is stated once.",
      evidenceNeeded: ["Interconnection method stated once on the one-line", `The matching calculation (${supplyArt} tap sizing OR the ${loadArt} busbar screen)`],
      // The whole content of this finding is that the design has not said WHICH of the two
      // governs, so both are cited — matching the message's own "705.11 versus 705.12".
      codeReferences: [supplySideRef, loadSideRef],
    }));
  } else if (feederTap) {
    out.push(finding({
      id: "city.elec.feeder-tap",
      severity: "callout",
      category: "electrical",
      title: "Feeder tap interconnection — the 120% busbar screen does not apply",
      message: `The interconnection is recorded as "${str(project, "interco") || project.interconnectionMethod}", a tap on feeder conductors. The NEC ${busbarArt} 120% busbar calculation governs a backfed breaker on a busbar and is not the applicable test here.`,
      cityFeedback: "Show the feeder tap detail: the feeder conductor ampacity with the PV source added, the tap conductors and their overcurrent protection (the PV disconnect's fuses), and the labelling at the tap.",
      designTeamAction: `Confirm the feeder and tap conductors and the PV output overcurrent device are sized per NEC ${loadArt} for a feeder connection, and that the busbar calculation is correctly omitted rather than missing.`,
      evidenceNeeded: ["Feeder tap detail on the one-line", "Feeder conductor ampacity", "Tap conductor size and the PV disconnect's fuse rating"],
      codeReferences: [loadSideRef],
    }));
  } else if (loadSideBranch) {
    // THE 120 % ARITHMETIC LIVES IN ONE RULE (#153): city.elec.sizing-busbar-120, evaluated above
    // in electricalSizing.ts. This branch used to carry its own breaker-rating copy
    // (city.elec.load-side-over-120); two copies disagreed — the 2017+ NEC measures 125 % of the
    // inverter output current, not the breaker, and only the recompute follows where each value
    // came from. Here only the "calculation not shown / ratings not readable" door remains. The
    // warning for an unshown calc is dropped when the busbar rule already reports the violation
    // with every rating readable — the old over-120 blocker suppressed it the same way.
    const ratingMissing = bus == null || mainBreaker == null || pvBreaker == null;
    const busbarReported = sizingFindings.some((f) => f.id === "city.elec.sizing-busbar-120");
    if (ratingMissing || (!hasAny(all, LOAD_SIDE_CALC_PATTERNS) && !busbarReported)) {
      out.push(finding({
        id: "city.elec.load-side-calc-missing",
        severity: ratingMissing ? "blocker" : "warning",
        category: "electrical",
        title: "Load-side interconnection calculation incomplete",
        message: "The package does not clearly show the load-side interconnection ratings/calculation.",
        cityFeedback: "Provide the NEC load-side interconnection calculation on the SLD, including bus rating, main breaker rating, PV breaker/OCPD rating, inverter output current basis, breaker location, and any required warning label.",
        designTeamAction: `Add the ${loadArt} calculation and verify it matches the MSP schedule.`,
        evidenceNeeded: ["MSP bus rating", "Main breaker rating", "PV breaker/OCPD rating", "Breaker location/opposite-end note", "Inverter output current basis"],
        codeReferences: [loadSideRef, powerSourceDirectoryRef],
      }));
    }
  } else {
    // THE MISSING DOOR. This chain had no final else, so an interconnection matching none of
    // the three vocabularies above fell off the end and produced NOTHING — not a blocker, not
    // a warning, not a callout. The 120% busbar arithmetic runs only for the load-side
    // branch above and nothing downstream repeats it: QC checks that the rating FIELDS ARE
    // PRESENT, never that the math passes. So an unrecognised wording did not merely skip a
    // label, it skipped the only NEC 705.12 calculation in the product.
    //
    // The trigger is not exotic. "Net Metering" is the FIRST example value in the parser's own
    // prompt (llm.ts), and Blake Fixture's live row carries exactly that string — measured, his
    // filing has never had its busbar screen run. Six of eight realistic wordings were silent.
    //
    // An unknown method is NOT routed into the load-side branch: demanding a 705.12 busbar calc
    // from what may be a supply-side tap would just trade a silent hole for a false demand.
    // It gets its own finding that asks the one question that resolves it.
    out.push(finding({
      id: "city.elec.interconnection-unclassified",
      severity: "warning",
      category: "electrical",
      title: "Interconnection method not classifiable — the busbar screen did not run",
      message: `The recorded interconnection ("${str(project, "interco") || project.interconnectionMethod}") does not say whether the connection is supply side or load side, and the two answer to different code sections. No interconnection calculation has been checked for this project.`,
      cityFeedback: "State the interconnection method explicitly on the one-line — supply-side/line-side tap, or load-side breaker connection — with the calculation that matches it.",
      designTeamAction: `Record the method as supply side or load side. A load-side connection needs the ${loadArt} busbar screen (bus rating, main breaker, PV breaker); a supply-side tap needs the ${supplyArt} tap detail and conductor sizing.`,
      evidenceNeeded: ["Interconnection method stated as supply side or load side", "MSP bus rating", "Main breaker rating", "PV breaker/OCPD rating"],
      codeReferences: [supplySideRef, loadSideRef],
    }));
  }

  // GATED ON THE CLASSIFIER, not on a second, narrower vocabulary of its own. This rule used
  // to test /line.side|supply.side|tap/ — so the phrasings the supply-side classifier learned
  // ("Supply Breaker", "ahead of the main", "feed-thru lug") were called supply-side by one
  // rule and not by this one, and never had to show a tap detail at all.
  //
  // The suppression list is tightened at the same time. /tap/i was satisfied by the word
  // "tape", and /supply.side/i was very nearly circular: a plan set that says "supply side"
  // once counted as having SHOWN the detail. What a tap detail actually contains is the tap
  // point, the service conductor sizing, and the disconnect — so ask for those.
  if (saysSupplySide && !hasAny(all, SUPPLY_SIDE_DETAIL_PATTERNS)) {
    out.push(finding({
      id: "city.elec.supply-side-detail-missing",
      severity: "blocker",
      category: "electrical",
      title: "Supply-side connection detail missing",
      message: "The project appears to use a supply-side/line-side connection but the service tap detail was not found.",
      cityFeedback: "Provide a supply-side connection detail showing exact tap location, service conductor sizes, disconnect/OCPD, conductor lengths/routing, service equipment listing implications, grounding/bonding, and utility approval requirements.",
      designTeamAction: "Add a supply-side connection detail and utility coordination note.",
      evidenceNeeded: ["Tap point detail", "Service conductor/OCPD sizing", "PV disconnect location", "Utility approval note"],
      codeReferences: [supplySideRef, electricalRef],
    }));
  }

  // RECOMPUTE THE SIZING (#144), evaluated above so the load-side branch can see the busbar
  // result; pushed here so the report's finding order is unchanged.
  out.push(...sizingFindings);
  out.push(...wireTableFindings);

  // DOES THE SET AGREE WITH ITSELF? (#338) A reviewer reads the sheets against each other: the other
  // interconnection method's boilerplate, the POI called interior on one sheet and exterior on another,
  // labels citing an older NEC than the adopted one, rapid shutdown claimed and denied, a supply-side
  // disconnect never called suitable for service equipment. Every one is a CALLOUT naming each sheet:
  // it tells the designer what to make agree, and a fact a reader did not find yields nothing. The
  // interconnection method is the classifier's above (saysSupplySide / loadSideBranch), never a second
  // reading of it. Cut sheets are not read: a datasheet is not the designer's sheet.
  out.push(...planConsistencyFindings({
    sheets: planSheets(project, documentTexts.filter((d) => !SPEC_SHEET_SOURCE.test(d.label))),
    method: saysSupplySide && !saysLoadSide ? "supply" : loadSideBranch ? "load" : null,
    necAdopted,
    rsdApplies,
    editionRowKnown: nec != null,
    supplySideRef,
    loadSideRef,
    rapidShutdownRef,
    electricalRef,
    cite,
  }));

  // DO THE ONE-LINE'S COUNTS ADD UP? (#486) The branch labels against each other and against the
  // equipment total. The total is the parser's, never a withheld reading, and counts only where a sheet
  // prints the same number (branchCounts.ts). Cut sheets are not read, as above.
  // A total and its mirror keys (moduleQty / moduleQuantity, pvMicroQty / inverterQuantity / invQty) are
  // one reading: when ANY of them is withheld, the total is unread, never taken from a mirror.
  const totalOf = (keys: string[]): number | null => {
    if (keys.some((k) => withheldReading(project.parserSnapshot as Record<string, unknown> | undefined, k) != null)) return null;
    const key = keys.find((k) => str(project, k));
    if (!key) return null;
    const value = num(project, [key]);
    return value != null && Number.isInteger(value) && value > 0 ? value : null;
  };
  if (newArray) {
    out.push(...branchCountFindings(
      branchCountIssues({
        sheets: planSheets(project, documentTexts.filter((d) => !SPEC_SHEET_SOURCE.test(d.label))),
        moduleTotal: totalOf(["moduleQty", "moduleQuantity"]),
        inverterTotal: totalOf(microEvidenceSuperseded(project) ? ["inverterQuantity", "invQty"] : ["pvMicroQty", "inverterQuantity", "invQty"]),
      }),
      electricalRef,
    ));
  }

  const moduleFields = [str(project, "moduleMake"), str(project, "moduleModel"), str(project, "moduleWattage"), str(project, "moduleQty")].filter(Boolean);
  const inverterFields = [str(project, "invModel"), str(project, "pvMicroModel"), str(project, "inverterModel"), str(project, "invQty"), str(project, "pvMicroQty")].filter(Boolean);
  const hasModuleSpec = hasAny(all, [/module spec/i, /module data/i, ...MODULE_LISTING_PATTERNS]);
  const hasInverterSpec = hasAny(all, [/inverter spec/i, /microinverter spec/i, ...INVERTER_LISTING_PATTERNS, /PCS/i]);
  // Core equipment data present = the schedule IS there (make/model/wattage/qty for
  // modules and at least model+qty for the inverter). When that's the case, only a
  // separate SPEC-SHEET is unverified, which is a non-blocking callout the human
  // confirms — not a warning that the equipment is "missing". The warning/blocker
  // is reserved for genuinely missing core fields.
  const coreEquipmentPresent = moduleFields.length >= 4 && inverterFields.length >= 2;
  // The module / inverter schedule is an array question; a storage scope's equipment facts are asked by
  // reviewer.storage.facts-missing, and the ESS spec sheet by the required documents (battery_spec).
  if (newArray && (moduleFields.length < 4 || inverterFields.length < 2 || !hasModuleSpec || !hasInverterSpec)) {
    const severity = !coreEquipmentPresent ? "blocker" : "callout";
    out.push(finding({
      id: "city.elec.equipment-specs-incomplete",
      severity,
      category: "electrical",
      title: coreEquipmentPresent ? "Equipment spec sheets — confirm attached" : "Equipment schedule/spec package incomplete",
      message: coreEquipmentPresent
        ? "Module/inverter schedule is present; confirm the matching spec sheets are attached."
        : "Module/inverter schedule or spec-sheet evidence is incomplete.",
      cityFeedback: "Provide a complete equipment schedule and matching specification sheets for modules, inverter(s)/microinverters, racking, rapid shutdown devices, ESS equipment if applicable, and disconnect/OCPD equipment. Equipment names on specs must match the SLD and application.",
      designTeamAction: coreEquipmentPresent
        ? "Confirm module/inverter/racking/RSD spec sheets are included and model numbers match the schedule."
        : "Add missing equipment fields/spec sheets and reconcile model numbers across the plan set.",
      evidenceNeeded: ["Module make/model/wattage/quantity", "Inverter or microinverter make/model/quantity/output", "Module and inverter spec sheets", "Racking and RSD spec sheets"],
      codeReferences: [electricalRef, rapidShutdownRef],
    }));
  }

  const dcKw = project.systemSizeDcKw ?? num(project, ["dcKw"]);
  const moduleQty = num(project, ["moduleQty"]);
  const moduleWattage = num(project, ["moduleWattage"]);
  // CHECK RECORDS (review-audit draft 07, checkRecords.ts): the DC and AC cross-checks say when they
  // ran and agreed, or what they lacked. Display only. A storage-only scope installs no array.
  const dcCheck = { ruleId: "city.elec.dc-size-mismatch", category: "electrical" as const, title: "DC size against the modules", codeReferences: [electricalRef] };
  // A value the parse read and withheld for a person says so (#416), not "not on the plans".
  const gapsOf = (gaps: Array<[missing: boolean, words: string, field: string]>) => {
    const snapshot = project.parserSnapshot as Record<string, unknown> | undefined;
    const missing = gaps.filter(([m, words]) => m && words);
    return {
      inputs: missing.filter(([, , field]) => withheldReading(snapshot, field) == null).map(([, words]) => words),
      unconfirmed: missing.filter(([, , field]) => withheldReading(snapshot, field) != null).map(([, words]) => words),
    };
  };
  if (newArray && (dcKw == null || moduleQty == null || moduleWattage == null)) {
    out.push(notCheckedRecord({ ...dcCheck, ...gapsOf([[dcKw == null, "the DC system size", "dcKw"], [moduleQty == null, "the module count", "moduleQty"], [moduleWattage == null, "the module wattage", "moduleWattage"]]) }));
  }
  if (dcKw != null && moduleQty != null && moduleWattage != null) {
    const calculatedDc = (moduleQty * moduleWattage) / 1000;
    if (dcSizeAgrees(calculatedDc, dcKw, declaredDcText(project, dcKw), moduleWattage / 1000)) {
      out.push(passRecord({ ...dcCheck, arithmetic: `${moduleQty} x ${moduleWattage} W = ${calculatedDc.toFixed(2)} kW DC, matching the project's ${dcKw.toFixed(2)} kW DC.` }));
    } else {
      out.push(finding({
        id: "city.elec.dc-size-mismatch",
        severity: "blocker",
        category: "electrical",
        title: "DC size mismatch",
        message: `Captured module count/wattage calculates ${calculatedDc.toFixed(2)} kW DC but project DC size is ${dcKw.toFixed(2)} kW.`,
        cityFeedback: "Revise the equipment schedule/application so module quantity, module wattage, and DC system size match across all sheets and portal fields.",
        designTeamAction: "Correct either module quantity, module wattage, or DC kW and regenerate affected application fields.",
        evidenceNeeded: ["Corrected equipment schedule", "Corrected application DC size", "Matching SLD/module sheet"],
        codeReferences: [electricalRef],
      }));
    }
  }

  // THE AC SIZE AGAINST THE INVERTERS (review-audit draft 04): the AC nameplate is what the utility
  // application carries and what its reviewer checks, and the gate only cross-checked DC. The inverters'
  // AC comes from sizesAgree.inverterAcFromPlan, the ONE reader the approval sheet's AC row uses too
  // (draft 11): per-unit output in amps x the service's single-phase voltage (or watts above 100),
  // skipped on a battery, an existing system or a three-phase service. Same tolerance as the sheet.
  // A WARNING, not a blocker: the voltage is the plan's or a single-phase assumption, so the derived
  // figure is an estimate, unlike the DC product of module count and wattage.
  const acKw = project.systemSizeAcKw ?? num(project, ["acKw"]);
  const acReading = acKw != null && acKw > 0
    ? inverterAcFromPlan(
      { num: (key) => num(project, [key]), text: (key) => str(project, key) },
      { battery: batteryStatus(project.parserSnapshot as Record<string, unknown> | undefined) === "yes", existingSystem: Boolean(project.existingSystem?.hasExistingSystem) },
    )
    : null;
  const acCheck = { ruleId: "city.elec.ac-size-mismatch", category: "electrical" as const, title: "AC size against the inverters", codeReferences: [electricalRef] };
  const acRead = { num: (key: string) => num(project, [key]), text: (key: string) => str(project, key) };
  if (newArray && !acReading && batteryStatus(project.parserSnapshot as Record<string, unknown> | undefined) !== "yes"
      && !project.existingSystem?.hasExistingSystem && !threePhaseService(acRead)) {
    const missingAc = [acKw == null || !(acKw > 0) ? "the AC system size" : "", ...inverterAcMissingInputs(acRead)].filter(Boolean);
    if (missingAc.length) {
      const acGaps = gapsOf([[acKw == null || !(acKw > 0), "the AC system size", "acKw"]]);
      out.push(notCheckedRecord({ ...acCheck, inputs: [...acGaps.inputs, ...missingAc.filter((w) => w !== "the AC system size")], unconfirmed: acGaps.unconfirmed }));
    }
  }
  if (acKw != null && acReading && !acSizesDisagree(acKw, acReading)) {
    out.push(passRecord({ ...acCheck, arithmetic: `The inverters add up to about ${acReading.kw.toFixed(2)} kW AC (${acReading.how}), matching the project's ${acKw.toFixed(2)} kW AC.` }));
  }
  if (acKw != null && acReading) {
    const derivedAc = acReading.kw;
    if (acSizesDisagree(acKw, acReading)) {
      const how = acReading.how;
      out.push(finding({
        id: "city.elec.ac-size-mismatch",
        severity: "warning",
        category: "electrical",
        title: "AC size mismatch",
        message: `The inverters add up to about ${derivedAc.toFixed(2)} kW AC (${how}) but the project AC size is ${acKw.toFixed(2)} kW.`,
        cityFeedback: "Revise the equipment schedule/application so inverter quantity, inverter output and the AC system size match across all sheets and the utility application.",
        designTeamAction: "Correct the inverter quantity, the inverter output or the AC kW and regenerate the affected application fields.",
        evidenceNeeded: ["Corrected equipment schedule", "Corrected application AC size", "Matching SLD/inverter sheet"],
        codeReferences: [electricalRef],
      }));
    }
  }

  // The designer's sheets, not the parser's own labels (#257): the split map, the download
  // checklist and the packet-readiness list always print "07 Battery / ESS specs: not detected" /
  // "OPTIONAL/MISSING - 07 Battery / ESS Spec Sheet" / "READY - Battery / ESS", so a no-battery
  // project posted with that JSON raised this review.
  const batterySources: DesignTextSource[] = [
    // A placeholder model ("No ESS", "No battery", "N/A") is not storage scope (#246).
    { label: "batteryModel", text: isPlaceholderBatteryModel(str(project, "batteryModel")) ? "" : str(project, "batteryModel") },
    { label: "batteryQty", text: str(project, "batteryQty") },
    { label: "design text", text: designText(project, ["splitPagesText", "utilityDownloadChecklistText", "packetReadinessText"]) },
  ];
  // History: the keyword check this replaced was cleared by a bare /fire/i (every set carries "FIRE
  // ACCESS PATHWAY"), by an unbounded /ESS/i ("addrESS"), and by the acronym that raised it (#245).
  // The acronym stays a TRIGGER only; nothing clears the review but the facts themselves.
  // A NEGATED mention is not storage scope (#257): "ESS: N/A", "NO ESS PROPOSED",
  // "BATTERY / ESS: NONE" — affirmedIn's negation read, plus a run of storage words before the
  // denial ("BATTERY / ESS: NONE", "NO BATTERY / ESS").
  //
  // A JOB WITH STORAGE GETS THE ESS REVIEW (review-audit draft 05, essReview.ts): the facts an AHJ
  // checks — listing, kWh per unit and by location, location, spacing, distance to openings,
  // protection, alarm, the disconnecting means — read and compared with the jurisdiction's rules
  // over the model-code baseline. Storage = the one battery predicate (batteryStatus, #673's too) or
  // an affirmed storage mention on the sheets. Citation words alone no longer clear the review: a
  // "706" or "R328" note is not the facts it asks for. A job with neither (PV-only) gets nothing
  // here, exactly as before (essReviewPvOnlyGolden pins it).
  const storagePresent = batteryStatus(project.parserSnapshot as Record<string, unknown> | undefined) === "yes"
    || !!affirmedIn(batterySources, ESS_TRIGGER_PATTERNS, essMentionDenied);
  if (storagePresent) {
    // A storage scope's quantity and usable kWh are already required by reviewer.storage.facts-missing
    // (draft 06, a blocker); the ESS review does not ask for them a second time.
    out.push(...evaluateEssFindings(project, ctx, documentTexts, { quantityAskedByScope: !newArray }).map((f) => (f.id === "city.ess.details-missing"
      // The generic ESS reference the keyword check cited stays, under the adopted edition.
      ? { ...f, codeReferences: [...f.codeReferences, essRef] }
      : f)));
  }

  return out;
}

// ---------------------------------------------------------------------------------------------
// THE PLAN-SET CONSISTENCY PASS (#338). The readers are planConsistency.ts (sheets' own words, one
// quote per sheet and phrase); this is only the wording and the citations. All callouts: each names the
// sheets so the designer can fix the set in one pass, and none can hold a filing.
// ---------------------------------------------------------------------------------------------

const NEC_SOURCE_URL = "https://www.nfpa.org/codes-and-standards/nfpa-70-standard-development/70";
const serviceDisconnectLocation: CodeReference = {
  code: "NEC",
  section: "230.70(A)(1)",
  title: "Service disconnecting means location",
  adoptionScope: "Every service; verify the locally adopted NEC edition.",
  sourceUrl: NEC_SOURCE_URL,
  note: "The service disconnecting means is outside the building or inside nearest the point of entrance of the service conductors, so the plans must say which.",
};
const supplySideServiceEquipment: CodeReference = {
  code: "NEC",
  section: "230.82(6)",
  title: "Equipment connected to the supply side of the service disconnect",
  adoptionScope: "PV connected on the supply side of the service disconnecting means.",
  sourceUrl: NEC_SOURCE_URL,
  note: "PV ahead of the service disconnect is permitted with a disconnecting means suitable for use as service equipment and overcurrent protection per Article 230.",
};
const rapidShutdownInitiation: CodeReference = {
  code: "NEC",
  section: "690.12(C)",
  title: "Rapid shutdown initiation device",
  adoptionScope: "NEC 2017 and later; the strictest edition's requirement where the adopted edition is not on file.",
  sourceUrl: NEC_SOURCE_URL,
  note: "For one- and two-family dwellings the initiation device is at a readily accessible location outside the building.",
};

function sheetEvidence(q: SheetQuote, label: string, note: string): ReviewerFindingEvidence {
  return { kind: "source_excerpt", label, source: q.sheet, excerpt: q.excerpt, confidence: "high", pageHint: q.sheet, screenshotPath: "", verifier: "rule_engine", note };
}
const sheetsOf = (qs: SheetQuote[]): string => [...new Set(qs.map((q) => q.sheet))].join(", ");
const quoted = (qs: SheetQuote[], max = 4): string =>
  `${qs.slice(0, max).map((q) => `${q.sheet}: "${q.excerpt}"`).join("; ")}${qs.length > max ? ` (+${qs.length - max} more)` : ""}`;

function planConsistencyFindings(input: {
  sheets: PlanSheet[];
  /** The gate's own classification: supply side only, its load-side branch, or neither (no reading). */
  method: "supply" | "load" | null;
  necAdopted: number | null;
  rsdApplies: boolean;
  /** The adopted edition has a row in the edition table, so the edition-evidence rule owns 690.12(C). */
  editionRowKnown: boolean;
  supplySideRef: CodeReference;
  loadSideRef: CodeReference;
  rapidShutdownRef: CodeReference;
  electricalRef: CodeReference;
  cite: (code: string, fallback: CodeReference) => CodeReference;
}): ReviewerFinding[] {
  const { sheets, method, cite } = input;
  if (!sheets.length) return [];
  const out: ReviewerFinding[] = [];

  // (1) THE OTHER METHOD'S BOILERPLATE.
  if (method) {
    const items = readOtherMethodItems(sheets, method);
    if (items.length) {
      const supply = method === "supply";
      const listed = items.slice(0, 8).map((i) => `${i.item} (${i.quote.sheet}: "${i.quote.excerpt}")`).join("; ") + (items.length > 8 ? ` (+${items.length - 8} more)` : "");
      out.push({
        ...finding({
          id: "city.elec.interconnection-boilerplate-mismatch",
          severity: "callout",
          category: "electrical",
          title: supply ? "Load-side notes and labels on a supply-side (line-side) connection" : "Supply-side notes on a load-side connection",
          message: `The interconnection is ${supply ? "a supply-side (line-side) connection" : "a load-side connection"}, but the sheets also carry ${supply ? "load-side" : "supply-side"} items: ${listed}. A reviewer reads these as the set describing the other method.`,
          cityFeedback: supply
            ? "Remove the load-side (busbar / back-fed breaker) notes and labels from the supply-side design, or state the interconnection method once and show the calculation and labels that match it."
            : "Remove the supply-side (line-side tap) notes from the load-side design, or state the interconnection method once and show the calculation and labels that match it.",
          designTeamAction: `Delete or correct each listed note and label (${sheetsOf(items.map((i) => i.quote))}) so every sheet describes the same interconnection method.`,
          evidenceNeeded: items.slice(0, 8).map((i) => `${i.quote.sheet}: ${i.item}`),
          codeReferences: supply ? [input.supplySideRef, input.loadSideRef] : [input.loadSideRef, input.supplySideRef],
        }),
        evidenceStatus: "verified",
        evidenceFound: items.slice(0, 8).map((i) => sheetEvidence(i.quote, `Other-method item: ${i.item}`, `Read on ${i.quote.sheet}; the job is classified ${method} side.`)),
      });
    }
  }

  // (2) INTERIOR vs EXTERIOR, per fact.
  const locations = readServiceLocationConflicts(sheets);
  if (locations.length) {
    out.push({
      ...finding({
        id: "city.elec.service-location-conflict",
        severity: "callout",
        category: "electrical",
        title: `The sheets disagree on whether the ${locations.map((c) => c.fact).join(" / ")} is interior or exterior`,
        message: locations.map((c) => `The ${c.fact} is INTERIOR on ${sheetsOf(c.interior)} (${quoted(c.interior, 2)}) and EXTERIOR on ${sheetsOf(c.exterior)} (${quoted(c.exterior, 2)})`).join(". ")
          + ". The location decides where the service disconnect and the PV overcurrent device sit, so the reviewer cannot check either until the sheets agree.",
        cityFeedback: "Show the point of interconnection and the service equipment at one location (interior or exterior), the same on every sheet.",
        designTeamAction: `Confirm the actual location on site and correct the sheets that disagree (${sheetsOf(locations.flatMap((c) => [...c.interior, ...c.exterior]))}).`,
        evidenceNeeded: locations.map((c) => `${c.fact}: one location on every sheet`),
        codeReferences: [cite("NEC", serviceDisconnectLocation), method === "supply" ? input.supplySideRef : method === "load" ? input.loadSideRef : input.electricalRef],
      }),
      evidenceStatus: "verified",
      evidenceFound: locations.flatMap((c) => [
        ...c.interior.slice(0, 2).map((q) => sheetEvidence(q, `${c.fact}: interior`, `Read on ${q.sheet}.`)),
        ...c.exterior.slice(0, 2).map((q) => sheetEvidence(q, `${c.fact}: exterior`, `Read on ${q.sheet}.`)),
      ]),
    });
  }

  // (3) NEC EDITION CITED ON THE SHEETS. Against the adopted edition when one is on file; otherwise
  // only the set against itself (two editions cited), since an unknown adoption is not a finding here.
  const cited = readNecEditionCitations(sheets);
  const adopted = input.necAdopted;
  const flagged = adopted != null ? cited.filter((c) => c.edition < adopted) : cited.length > 1 ? cited : [];
  if (flagged.length) {
    const describe = (c: EditionCitationsLike): string => `NEC ${c.edition} on ${sheetsOf(c.quotes)} (${c.count} citation${c.count === 1 ? "" : "s"}, e.g. "${c.quotes[0].excerpt}")`;
    out.push({
      ...finding({
        id: "city.elec.nec-edition-cited-outdated",
        severity: "callout",
        category: "electrical",
        title: adopted != null ? `Labels and notes cite an older NEC than the adopted NEC ${adopted}` : "The sheets cite more than one NEC edition",
        message: adopted != null
          ? `The sheets cite ${flagged.map(describe).join("; ")}, but the jurisdiction has adopted NEC ${adopted}. A reviewer reads an older edition on the labels and notes as the design having been checked against the wrong code.`
          : `The sheets cite ${flagged.map(describe).join("; ")}. Only one can be the design basis; the labels and notes should all cite the edition the jurisdiction has adopted.`,
        cityFeedback: adopted != null
          ? `Update the code references on the labels and notes to NEC ${adopted} (the adopted edition), and confirm the label wording matches that edition.`
          : "Cite one NEC edition, the locally adopted one, on every label and note.",
        designTeamAction: `Correct the edition on every label and note (${sheetsOf(flagged.flatMap((c) => c.quotes))}) in one pass, and check each label's wording against that edition.`,
        evidenceNeeded: ["Code edition on labels and notes matching the adopted NEC"],
        codeReferences: [input.electricalRef],
      }),
      evidenceStatus: "verified",
      evidenceFound: flagged.flatMap((c) => c.quotes.slice(0, 2).map((q) => sheetEvidence(q, `NEC ${c.edition} cited`, `${c.count} citation(s) of NEC ${c.edition} on the sheets.`))),
    });
  }

  // (4) RAPID SHUTDOWN CLAIMED AND DENIED, or claimed with no initiation device named. The initiation
  // gap is read here only where the adopted edition is not in the table: a known edition's 690.12(C)
  // belongs to city.elec.rapid-shutdown-edition-evidence, which must not be asked twice.
  if (input.rsdApplies) {
    const rsd = readRapidShutdownStatements(sheets, RSD_INITIATION_PATTERNS);
    const denied = rsd.claimed.length > 0 && rsd.denied.length > 0;
    const noInitiation = rsd.claimed.length > 0 && rsd.initiation.length === 0 && !input.editionRowKnown;
    if (denied || noInitiation) {
      const parts = [
        denied ? `Rapid shutdown is claimed on ${sheetsOf(rsd.claimed)} (${quoted(rsd.claimed, 2)}) and denied on ${sheetsOf(rsd.denied)} (${quoted(rsd.denied, 3)})` : "",
        noInitiation ? `The sheets claim rapid shutdown (${quoted(rsd.claimed, 2)}) but no sheet names the initiation device or where it is (690.12(C), NEC 2017 and later)` : "",
      ].filter(Boolean);
      out.push({
        ...finding({
          id: "city.elec.rapid-shutdown-contradiction",
          severity: "callout",
          category: "electrical",
          title: denied ? "Rapid shutdown is claimed on one sheet and denied on another" : "Rapid shutdown claimed with no initiation device named",
          message: `${parts.join(". ")}.`,
          cityFeedback: "State the rapid shutdown method once and consistently on every sheet, and show the initiation device and its location on the one-line and the site plan.",
          designTeamAction: denied
            ? `Correct the notes that deny rapid shutdown (${sheetsOf(rsd.denied)}) or the RSD note and placard, so the set says one thing; name the initiation device on the one-line.`
            : "Name the rapid shutdown initiation device (switch / service disconnect) and its readily accessible outdoor location on the one-line and site plan.",
          evidenceNeeded: [...(denied ? ["One rapid shutdown statement on every sheet"] : []), "Rapid shutdown initiation device and location"],
          codeReferences: [input.rapidShutdownRef, ...(noInitiation ? [cite("NEC", rapidShutdownInitiation)] : [])],
        }),
        evidenceStatus: "verified",
        evidenceFound: [
          ...rsd.claimed.slice(0, 2).map((q) => sheetEvidence(q, "Rapid shutdown claimed", `Read on ${q.sheet}.`)),
          ...(denied ? rsd.denied.slice(0, 3).map((q) => sheetEvidence(q, "Rapid shutdown denied", `Read on ${q.sheet}.`)) : []),
        ],
      });
    }
  }

  // (5) A SUPPLY-SIDE DISCONNECT NOT CALLED SUITABLE FOR USE AS SERVICE EQUIPMENT.
  if (method === "supply") {
    const rating = readSupplySideDisconnectRating(sheets);
    if (rating.disconnect.length && !rating.serviceRated.length) {
      out.push({
        ...finding({
          id: "city.elec.supply-side-disconnect-service-rating",
          severity: "callout",
          category: "electrical",
          title: "Supply-side disconnect not called out as suitable for use as service equipment",
          message: `The supply-side disconnect is named (${quoted(rating.disconnect, 3)}), but no sheet describes it as suitable for use as service equipment (service rated). A disconnect ahead of the service disconnect is permitted only when it is.`,
          cityFeedback: "Identify the PV disconnect on the supply side of the service as suitable for use as service equipment (service-entrance rated), on the one-line and the equipment schedule.",
          designTeamAction: "Add \"SUITABLE FOR USE AS SERVICE EQUIPMENT\" (or the listed service-entrance rating) to the disconnect callout on the one-line and the equipment schedule; confirm the specified disconnect carries that listing.",
          evidenceNeeded: ["Supply-side disconnect described as suitable for use as service equipment"],
          codeReferences: [cite("NEC", supplySideServiceEquipment), input.supplySideRef],
        }),
        evidenceStatus: "verified",
        evidenceFound: rating.disconnect.slice(0, 3).map((q) => sheetEvidence(q, "Supply-side disconnect named", `Read on ${q.sheet}; no service-equipment rating stated on any sheet.`)),
      });
    }
  }

  return out;
}
type EditionCitationsLike = ReturnType<typeof readNecEditionCitations>[number];

// ---------------------------------------------------------------------------------------------
// THE ONE-LINE'S COUNTS (#486). The reader is branchCounts.ts; this is only the wording. ONE finding
// (the reviewer keeps one finding per id) listing every disagreement on its own line, each naming the
// sheet and the branch, addressed to the designer. A WARNING: the set states two different numbers for
// the same thing, which a reviewer sends back, but a count is fixed on the sheet, never a filing hold
// of its own (the #510 policy row decides; it never raises). It is a measured comparison, so vision
// never relaxes it (reviewerVision MEASURED_FINDING_IDS): a picture of the one-line shows the labels
// are there, never that they add up.
// ---------------------------------------------------------------------------------------------

const deviceWord = (device: "modules" | "inverters", n: number): string =>
  device === "modules" ? `${n} module${n === 1 ? "" : "s"}` : `${n} inverter${n === 1 ? "" : "s"}`;
const labelList = (labels: BranchLabel[], device: "modules" | "inverters"): string =>
  labels.map((l) => `${l.kind.toLowerCase()} ${l.n}: ${device === "modules" ? l.modules : l.inverters}`).join(", ");

function describeBranchIssue(issue: BranchCountIssue): string {
  switch (issue.kind) {
    case "more-inverters-than-modules":
      return `${issue.label.sheet}: the ${issue.label.kind.toLowerCase()} ${issue.label.n} label says ${issue.label.modules} module${issue.label.modules === 1 ? "" : "s"} with ${issue.label.inverters} microinverters ("${issue.label.excerpt}"); every microinverter needs a module, so one of the two numbers is wrong.`;
    case "sheets-disagree":
      return `${issue.readings[0].kind.charAt(0)}${issue.readings[0].kind.slice(1).toLowerCase()} ${issue.n} carries different ${issue.device === "modules" ? "module" : "inverter"} counts on different sheets: ${issue.readings.map((r) => `${r.sheet} says ${deviceWord(issue.device, (issue.device === "modules" ? r.modules : r.inverters) ?? 0)} ("${r.excerpt}")`).join("; ")}.`;
    case "sum-over-total":
    case "sum-under-total":
      return `${issue.sheet}: the branch labels add up to ${deviceWord(issue.device, issue.sum)} (${labelList(issue.labels, issue.device)}), but the equipment total is ${issue.total} ("${issue.totalQuote.excerpt}", ${issue.totalQuote.sheet}).`
        + (issue.kind === "sum-under-total" ? ` The sheet's ${issue.device === "modules" ? "inverter" : "module"} counts add up to their own total, so every branch is shown and ${issue.total - issue.sum} ${issue.device === "modules" ? "module(s)" : "inverter(s)"} are on no branch.` : "");
  }
}

function branchIssueEvidence(issue: BranchCountIssue): ReviewerFindingEvidence[] {
  const ev = (sheet: string, excerpt: string, label: string, note: string): ReviewerFindingEvidence =>
    ({ kind: "source_excerpt", label, source: sheet, excerpt, confidence: "high", pageHint: sheet, screenshotPath: "", verifier: "rule_engine", note });
  switch (issue.kind) {
    case "more-inverters-than-modules":
      return [ev(issue.label.sheet, issue.label.excerpt, `${issue.label.kind} ${issue.label.n} label`, "More microinverters than modules on one branch label.")];
    case "sheets-disagree":
      return issue.readings.slice(0, 4).map((r) => ev(r.sheet, r.excerpt, `${r.kind} ${r.n} label`, `Read on ${r.sheet}.`));
    default:
      return [
        ...issue.labels.slice(0, 6).map((l) => ev(l.sheet, l.excerpt, `${l.kind} ${l.n} label`, `Read on ${l.sheet}.`)),
        ev(issue.totalQuote.sheet, issue.totalQuote.excerpt, "Equipment total", `The parser's total and this printed total agree: ${issue.total}.`),
      ];
  }
}

function branchCountFindings(issues: BranchCountIssue[], electricalRef: CodeReference): ReviewerFinding[] {
  if (!issues.length) return [];
  const lines = issues.map(describeBranchIssue);
  const sheets = [...new Set(issues.flatMap((i) => i.kind === "more-inverters-than-modules" ? [i.label.sheet] : i.kind === "sheets-disagree" ? i.readings.map((r) => r.sheet) : [i.sheet, i.totalQuote.sheet]))];
  return [{
    ...finding({
      id: BRANCH_COUNTS_FINDING_ID,
      severity: "warning",
      category: "electrical",
      title: "The one-line's branch counts do not add up",
      message: `${lines.length === 1 ? lines[0] : lines.map((l, i) => `(${i + 1}) ${l}`).join(" ")} A reviewer cannot tell how many modules and inverters are on each circuit until the labels, the other sheets and the equipment total agree.`,
      cityFeedback: "Correct the branch / string labels so the module and inverter counts on each circuit match the drawing, the site plan and the equipment schedule, and so the branches add up to the system total.",
      designTeamAction: `Count what is actually on each branch, then correct every label and total that disagrees (${sheets.join(", ")}) in one pass; the wire table's per-circuit device counts and the conductor sizing follow from the same numbers.`,
      evidenceNeeded: ["Branch / string labels that match the drawing and the site plan", "Branch counts adding up to the equipment total"],
      codeReferences: [electricalRef],
    }),
    evidenceStatus: "verified",
    // NEVER EMPTY: reviewerEngine.attachEvidence would otherwise borrow a topic's evidence and status.
    evidenceFound: issues.flatMap(branchIssueEvidence).slice(0, 12),
  }];
}
