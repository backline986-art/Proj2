import type { AppDb } from "./db";
import { BILL_FIELDS, billFieldReadOnPlan, billFieldStanding, customerBillOnFile, isBillField, waitingOnBillMessage, type BillFieldStanding } from "./billFields";
import { conflictingReadingsMessage, openBillFieldConflicts } from "./billFieldReadings";
import { implausibleOutputAmps, PLAUSIBLE_OUTPUT_AMPS } from "../../shared/src/outputAmps";
import { officialSourceWords, sourceHostOf } from "../../shared/src/officialSource";
import { cecListing, cecTableCount, inverterSettingsByStandingAnswer, jobInverterForCec, jobInverterUl1741Sb, type CecUl1741SbAnswer } from "./cecEquipment";
import { evaluateBaselineRules } from "./baselineRules";
import { certificationList } from "./eligibilityLimits";
import { eligibilityRecordsOnFile } from "./eligibilityOfficial";
import { resolveUtilityRequirements } from "./utilityRequirements";
import { resolveJurisdictionQcRecords, type JurisdictionQcRecord } from "./jurisdictionQcRules";
import type { UtilityRequirementList } from "../../shared/src/types";
import { id } from "./ids";
import { parseJson } from "./json";
import { fieldAliases, parserField } from "./normalize";
import { logger } from "./logger";
import { PARSE_WITHHELD_ISSUE_TYPE } from "./parseReview";
import { syncWithheldReadingItems } from "./withheldReadings";
import { documentInventory, keelixFormGapWords, owedMissingDocuments, requiredListCheck, sheetContentGaps } from "./requiredDocuments";
import { formDeadLinks, startedAtLabel } from "./formAcquisitionPlan";
import { planSetTextForProject, shippedPlanSetOutlinedPages } from "./projectDocuments";
import { scorePage } from "./docSplitter";
import { capturedDisconnectPart, planTextNamesAcDisconnect } from "./acDisconnectIntake";
import { interconnectionKind, isTapInterconnection, pvOcpdDescription, readPvOutputOcpd, type InterconnectionKind, type PvOcpdReading } from "./pvOutputOcpd";
import { planSetImageDisconnectRead } from "./planSetImageReads";
import { outlinedPagesMissingSheetNote, outlinedPagesReport } from "./outlinedTextPages";
import { nowIso } from "./time";
import { addAuditLog } from "./audit";
import { QC_STATUS_WRITTEN_ACTION, touchProjectMetrics } from "./kpi";
import type { ParserPayload, ProjectRecord, QcStatus, Severity, StageDetail } from "../../shared/src/types";
import { getCodeProfile, resolveEffectiveCodeContext } from "./codeProfiles";
import { resolvePermitPath } from "./permitPath";
import { findKnowledgeForLearn } from "./knowledgeBase";
import { AHJ_NEAR_MISS_ISSUE_TYPE, ahjNearMissForProject, ahjNearMissMessage, ahjNearMissPending, type AhjNearMiss } from "./ahjNearMiss";
import { ensureFeeSchedulesResearched } from "./feeSchedules";
import { requiredTracks } from "./submittalTracks";
import { qcMayMoveStatus } from "./projectStage";
import { looksLikePlaceholderIdentifier } from "../../shared/src/companyFacts";
import { jobScopeLabel, resolveJobScope, scopeHasNewPv, storageOperatingMode } from "./jobScope";
import { nemTrackStateOf, settleNemTrackDrop } from "./nemTrackDrop";
import { isPlaceholderBatteryModel } from "../../shared/src/batteryControls";
import type { JobScope } from "../../shared/src/types";
import { COMMERCIAL_HOLD_LABEL, PROBABLY_COMMERCIAL_LABEL } from "../../shared/src/projectClass";
import { projectClassStatusFor } from "./projectClassHold";
import { todoRowFor } from "./checkPolicy";

// Look up whether the AHJ for this project uses a portal platform that requires
// individual sheets to be split and uploaded separately (e.g. ProjectDox, EnerGov).
// Uses the same fuzzy, state-aware KB resolver as the learn planner
// (findKnowledgeForLearn) so operator short names / "City of X" variants still
// hit the imported row — an exact AHJ+state string match silently missed them.
function ahjRequiresSplitPages(db: AppDb, ahj: string, state: string): boolean {
  if (!ahj) return false;
  try {
    const match = findKnowledgeForLearn(db, { state, ahj });
    const platform = match.ahj?.portalPlatform || "";
    // ONLY ProjectDox ACTUALLY NEEDS PER-SHEET UPLOADS, and the splitter has said so all
    // along: "ProjectDox requires each sheet uploaded to its own document slot. Standard
    // Accela/EnerGov portals receive the FULL plan set as a single PDF (no splitting
    // needed there)" (docSplitter.ts, and server.ts repeats it). This gate matched
    // energov|etrakit|accela anyway, so it asked a person to hand-confirm a sheet mapping
    // for portals that never wanted split sheets. Measured 2026-09-22 while counting
    // operator interruptions: all three live firings were Salem (accela) and Tigard
    // (EnerGov) — every one of them a question the product's own policy says not to ask.
    return /projectdox/i.test(platform);
  } catch {
    return false; // KB table may not exist yet
  }
}

interface ProjectRow {
  id: string;
  parser_json: string;
  ahj: string | null;
  city: string | null;
  state: string | null;
  utility: string | null;
  client_id?: string | null;
}

interface Check {
  ruleId: string;
  ruleName: string;
  fieldName: string;
  severity: Severity;
  required: boolean;
  aliases?: string[];
  message: string;
  /** The value must read as a number above zero (a quantity, a kWh, a kW). */
  positiveNumber?: boolean;
  /** The value must classify as a storage operating mode (jobScope.classifyStorageMode). */
  storageMode?: boolean;
  /** A placeholder battery model ("N/A", "None") is no model (isPlaceholderBatteryModel). */
  batteryModel?: boolean;
}

const criticalChecks: Check[] = [
  { ruleId: "critical.homeowner", ruleName: "Homeowner name", fieldName: "homeownerName", required: true, severity: "blocker", message: "Enter the homeowner's full legal name as it should appear on the permit. Read it off the plan-set title block or the utility bill account holder." },
  { ruleId: "critical.address", ruleName: "Service address", fieldName: "projectAddress", required: true, severity: "blocker", message: "Enter the install/service address (street, city, ZIP). Confirm it matches both the plan-set title block and the utility bill service address." },
  { ruleId: "critical.utility", ruleName: "Utility", fieldName: "utility", required: true, severity: "blocker", message: "Enter the electric utility company (e.g. PGE, Pacific Power). This sets the NEM/interconnection path, so it must match the bill." },
  { ruleId: "critical.ahj", ruleName: "AHJ", fieldName: "ahj", required: true, severity: "blocker", message: "Enter the permitting authority — the city or county (the AHJ). This decides which permit forms and portal are used." },
  { ruleId: "critical.account", ruleName: "Account number", fieldName: "accountNumber", required: true, severity: "blocker", message: "Enter the utility account number EXACTLY as printed on the bill — never guess it. A wrong number stalls the interconnection application." },
  { ruleId: "critical.meter", ruleName: "Meter number", fieldName: "meterNumber", required: true, severity: "blocker", message: "Enter the meter number and confirm it matches across the plan set, utility bill, and meter photo." },
  { ruleId: "critical.dc_kw", ruleName: "System size DC", fieldName: "systemSizeDcKw", required: true, severity: "blocker", message: "Enter the DC system size in kW (modules × wattage ÷ 1000). Read it off the plan-set system specs / title block." },
  { ruleId: "critical.ac_kw", ruleName: "System size AC", fieldName: "systemSizeAcKw", required: true, severity: "blocker", message: "Enter the AC system size in kW (the inverters' combined continuous AC output). Read it off the plan-set system specs / title block." },
  { ruleId: "critical.module_make", ruleName: "Module make", fieldName: "moduleMake", required: true, severity: "blocker", message: "Enter the PV module manufacturer (e.g. ZNShine, Qcells). Read it off the module spec sheet or the equipment schedule." },
  { ruleId: "critical.module_model", ruleName: "Module model", fieldName: "moduleModel", required: true, severity: "blocker", message: "Enter the PV module model number exactly as on the spec sheet/equipment schedule (it must match the submitted module spec)." },
  { ruleId: "critical.module_wattage", ruleName: "Module wattage", fieldName: "moduleWattage", required: true, severity: "blocker", message: "Enter the per-module wattage in watts (e.g. 440). Read it off the module model/spec sheet." },
  { ruleId: "critical.module_qty", ruleName: "Module quantity", fieldName: "moduleQty", required: true, severity: "blocker", message: "Enter the number of modules. Confirm it matches the equipment schedule and the roof-plane layout count." },
  { ruleId: "critical.inverter_model", ruleName: "Inverter or microinverter model", fieldName: "inverterModel", required: true, severity: "blocker", message: "Enter the inverter or microinverter model number exactly as on the spec sheet (e.g. AP Systems DS3-L). It must match the submitted inverter spec." },
  { ruleId: "critical.inverter_qty", ruleName: "Inverter quantity", fieldName: "inverterQty", required: true, severity: "blocker", message: "Enter the number of inverters/microinverters. For microinverters this is usually one per module (or per pair) — confirm against the SLD." },
  { ruleId: "critical.inverter_output", ruleName: "Inverter output", fieldName: "inverterOutput", required: true, severity: "blocker", message: "Enter the inverter's rated continuous AC output current in amps (per the datasheet). For microinverters, the system total = per-unit × quantity. Used for the PV breaker sizing." },
  { ruleId: "critical.interconnection", ruleName: "Interconnection method", fieldName: "interconnectionMethod", required: true, severity: "blocker", message: "Enter the interconnection method from the SLD/3-line — e.g. 'load-side breaker', 'line-side / supply-side tap', or 'load-side at main panel'. This drives the 120% busbar check." },
  { ruleId: "critical.bus", ruleName: "MSP bus rating", fieldName: "busRating", required: true, severity: "blocker", message: "Enter the main service panel busbar rating in amps (e.g. 200). Read it off the SLD/panel schedule — needed for the 705.12 120% calc." },
  { ruleId: "critical.main_breaker", ruleName: "Main breaker rating", fieldName: "mainBreaker", required: true, severity: "blocker", message: "Enter the main breaker rating in amps (e.g. 200). Read it off the SLD/panel schedule — needed for the 705.12 120% calc." },
  { ruleId: "critical.pv_breaker", ruleName: "PV breaker/OCPD", fieldName: "pvBreaker", required: true, severity: "blocker", message: "Enter the backfed PV breaker / OCPD size in amps (e.g. 40). Read it off the SLD — it must be ≥ 1.25 × the inverter output current and pass the 120% rule." },
  { ruleId: "critical.permit_path", ruleName: "Permit path", fieldName: "permitPath", required: true, severity: "warning", message: "Confirm the permit path: type 'prescriptive' (standard residential solar plan) or 'engineered' (PE-stamped structural/calcs required). This decides which application set the AHJ expects." },
  { ruleId: "critical.locates", ruleName: "Required locates", fieldName: "locates", required: true, severity: "warning", message: "Utility locates: does this system require underground conduit or trenching? If roof-mount with no digging, type 'N/A - roof mount, no excavation'. If trenching is needed, type '811 call required before dig' or note the plan-set callout. This is a warning, not a blocker — it just needs a value so the reviewer can confirm." },
  { ruleId: "critical.required_files", ruleName: "Required files", fieldName: "splitPages", required: true, severity: "warning", message: "Confirm the plan-set sheets are correctly identified for splitting (SLD, site/plot plan, structural, module/inverter specs, labels). Type 'confirmed' once the sheet mapping looks right, or note any missing sheet." },
];

// ---------------------------------------------------------------------------
// QC BY JOB SCOPE (#673). The PV equipment rows below assume new PV. On a job whose scope adds no
// modules (jobScope.ts — reached only when nothing on the job names a new module, from the plan
// set's own SLD + equipment schedule or a named person), they are swapped for battery rows of the
// SAME strictness: a missing battery fact is a blocker, exactly as a missing module fact is. The
// storage rows also carry the storage meaning of AC kW / inverter output (the battery inverter /
// PCS continuous output) and of the PV breaker (the breaker the battery inverter backfeeds).
// pv and pv+storage keep today's rows unchanged.
// ---------------------------------------------------------------------------
const PV_EQUIPMENT_FIELDS = new Set([
  "systemSizeDcKw", "systemSizeAcKw", "moduleMake", "moduleModel", "moduleWattage", "moduleQty",
  "inverterModel", "inverterQty", "inverterOutput", "pvBreaker",
]);

// pcs_model also reads invModel / inverterModel and ess_breaker also reads pvBreaker: the parser puts an
// ESS inverter in inv* (parser.html) and a storage plan set's backfeed breaker in pvBreaker. On an
// ADDITION the existing PV system's inverter / breaker could satisfy these rows only if the parser put
// them in the new-equipment keys; the existing system has its own keys (existingInv*), so this is
// accepted for now (Helm review of #673).
const storageChecks: Check[] = [
  { ruleId: "critical.storage.battery_make", ruleName: "Battery make", fieldName: "batteryMake", aliases: ["batteryMake", "batteryManufacturer"], required: true, severity: "blocker", message: "Enter the battery manufacturer as the ESS spec sheet / equipment schedule names it." },
  { ruleId: "critical.storage.battery_model", ruleName: "Battery model", fieldName: "batteryModel", aliases: ["batteryModel"], batteryModel: true, required: true, severity: "blocker", message: "Enter the battery model exactly as on the ESS spec sheet / equipment schedule (it must match the submitted battery spec)." },
  { ruleId: "critical.storage.battery_qty", ruleName: "Battery quantity", fieldName: "batteryQty", aliases: ["batteryQty", "batteryQuantity"], positiveNumber: true, required: true, severity: "blocker", message: "Enter the number of battery units. Confirm it matches the equipment schedule and the SLD." },
  { ruleId: "critical.storage.usable_kwh", ruleName: "Battery usable energy (kWh)", fieldName: "batteryCapacityKwh", aliases: ["batteryCapacityKwh", "essKwh"], positiveNumber: true, required: true, severity: "blocker", message: "Enter the battery system's usable energy in kWh (all units together). Read it off the ESS spec sheet or the equipment schedule." },
  { ruleId: "critical.storage.power_kw", ruleName: "Battery power (kW)", fieldName: "batteryOutputKw", aliases: ["batteryOutputKw"], positiveNumber: true, required: true, severity: "blocker", message: "Enter the battery inverter / PCS continuous AC output in kW. On a storage job this is the system's AC rating and the output the breaker is sized from." },
  { ruleId: "critical.storage.pcs_model", ruleName: "Battery inverter / PCS model", fieldName: "essInverterModel", aliases: ["essInverterModel", "invModel", "inverterModel"], required: true, severity: "blocker", message: "Enter the battery inverter / power conversion system (PCS) model exactly as on its spec sheet (for an all-in-one battery, its own inverter model). It must match the submitted spec." },
  { ruleId: "critical.storage.operating_mode", ruleName: "Battery operating mode", fieldName: "batteryMode", aliases: ["batteryMode", "exportMode"], storageMode: true, required: true, severity: "blocker", message: "Enter the battery's operating mode as the plan set states it: 'export', 'non-export' (export-limited / PCS-controlled to zero) or 'backup-only'. The utility's application and its requirements depend on it." },
  { ruleId: "critical.storage.ess_breaker", ruleName: "Battery breaker/OCPD", fieldName: "essBreaker", aliases: ["essBreaker", "pvBreaker"], required: true, severity: "blocker", message: "Enter the backfed breaker / OCPD the battery inverter lands on, in amps. Read it off the SLD — it must be ≥ 1.25 × the battery inverter's output current and pass the 120% rule." },
];

/** A battery added to an already-interconnected PV system discloses that system (ExistingSystemInfo). */
const storageAdditionChecks: Check[] = [
  { ruleId: "critical.storage.existing_size", ruleName: "Existing PV system size", fieldName: "existingDcKw", aliases: ["existingDcKw", "existingAcKw"], positiveNumber: true, required: true, severity: "blocker", message: "Enter the existing PV system's size in kW (DC nameplate, or AC). The utility's application for a battery added to an existing system asks for it." },
  { ruleId: "critical.storage.existing_tariff", ruleName: "Existing system tariff", fieldName: "nemTariff", aliases: ["nemTariff", "existingNemTariff"], required: true, severity: "blocker", message: "Enter the net-metering / interconnection tariff the existing PV system is on (as the bill or its interconnection agreement names it). Adding storage can change or keep it, so the utility asks." },
];

/** The rows QC runs for a scope: today's rows on a PV scope; on a storage scope the PV equipment rows
 *  are replaced, in place, by the battery rows (and, for an addition, the existing-system rows). */
export function checksForScope(scope: JobScope): Check[] {
  if (scopeHasNewPv(scope)) return criticalChecks;
  const extra = scope === "storage-added-to-existing-pv" ? [...storageChecks, ...storageAdditionChecks] : storageChecks;
  const out: Check[] = [];
  let inserted = false;
  for (const check of criticalChecks) {
    if (!PV_EQUIPMENT_FIELDS.has(check.fieldName)) { out.push(check); continue; }
    if (!inserted) { out.push(...extra); inserted = true; }
  }
  return out;
}

/** The rows a scope does NOT run (the pending review items THEY filed are closed). */
function checksOutOfScope(scope: JobScope): Check[] {
  const inScope = new Set(checksForScope(scope).map((c) => c.ruleId));
  return [...criticalChecks, ...storageChecks, ...storageAdditionChecks].filter((c) => !inScope.has(c.ruleId));
}

export interface QcRunResult {
  failCount: number;
  warningCount: number;
  /** False when QC recorded its results but left the lifecycle columns alone: the status is one
   *  qcMayMoveStatus refuses (operator `blocked`, or at/after Submit), or the verdict changed
   *  nothing (see runQcForProject). */
  statusWritten: boolean;
}

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
}

interface QcContext {
  db: AppDb;
  projectId: string;
  ahj: string;
  city: string;
  state: string;
  payload: ParserPayload;
  /** Memo: resolvePermitPath's standardReview for this job (see permitPathStandardReview). */
  standardReview?: boolean;
  /** The AHJ name is a near-miss of the address city (ahjNearMiss.ts) — computed ONCE per run;
   *  critical.ahj warns and asks instead of passing. Null on the ordinary project. */
  ahjNearMiss: AhjNearMiss | null;
}

/**
 * OUTSIDE A SPLIT JURISDICTION THERE IS NO PATH TO CONFIRM (permitPath.ts, e2e-gap close
 * 2026-09-26). "Confirm the permit path: prescriptive or engineered" was asked of a Minneapolis job
 * and became its next step — Oregon's question. Resolved from the jurisdiction's own prescriptive
 * limits when it has a code profile (a jurisdiction whose research names a prescriptive path keeps
 * the question); read-only — never resolvePermitPathForProject, which enqueues research from inside
 * QC's transaction.
 */
function permitPathStandardReview(ctx: QcContext): boolean {
  if (ctx.standardReview !== undefined) return ctx.standardReview;
  let standardReview = false;
  try {
    const limits = getCodeProfile(ctx.db, { state: ctx.state, ahj: ctx.ahj })?.prescriptive;
    standardReview = resolvePermitPath({ state: ctx.state, ahj: ctx.ahj, parserSnapshot: ctx.payload } as never, { limits }).standardReview;
  } catch { standardReview = false; }
  ctx.standardReview = standardReview;
  return standardReview;
}

// WAITING ON THE CUSTOMER'S BILL IS A WAIT, NOT A FAILURE.
//
// The account and meter numbers are printed on the customer's utility bill (the meter number
// also on the meter). A plan set does not carry them. New-AHJ e2e test (2026-09-26): QC on a plan
// set alone failed 7 of 7 projects on these two fields, and qc_failed stopped the whole chain —
// the permit side included, which never needs them. With no bill and no meter photo on file,
// the missing value is a NAMED WAIT (warning, advisory review item) and the rest of the chain
// runs. Once a bill or meter photo IS on file and the value is still missing, it is a real
// failure again: something read the document and could not find it.
export const WAITING_ON_BILL_ISSUE_TYPE = "Waiting on the customer's utility bill";
// The fields, the bill-on-file reader and the one standing predicate live in billFields.ts (#511), so
// the reviewer and the submit gate answer the same question QC does.

// AN AHJ NAME ONE LETTER OFF THE ADDRESS CITY IS A QUESTION, NOT A PASS (intake test 2026-09-29:
// "AHJ: CITY OF SMONROE" for an address in Monroe, OR reached ready_to_stage and a lookup was
// queued for a jurisdiction that does not exist). The value stays exactly what the plan set says —
// never auto-corrected — and critical.ahj files a pending review item on the ahj field asking a
// person to confirm or correct it. It is the critical.ahj row ITSELF (not a separate check): the
// pass branch below auto-resolves any pending 'ahj' item once the AHJ is non-blank, and a warning
// never re-opens a resolved one, so a second item on the same field would be silently approved on
// the next run. The item is critical by default (isCriticalReviewItem), so the existing submit
// gate holds — no new gate. The predicate and the KB exclusion live in ahjNearMiss.ts.
export { AHJ_NEAR_MISS_ISSUE_TYPE };

/** A utility bill or a meter photo is on file for this project (billFields.ts, the one reader). */
export { customerBillOnFile };

/** The documents that print two different values for this bill field while it is still blank
 *  (billFieldReadings.openBillFieldConflicts, #423): presence and the documents' names only, never a
 *  reading. null = no open disagreement (or the store could not be read: today's words stand). */
function billConflictSources(ctx: QcContext, field: string): string[] | null {
  if (!isBillField(field)) return null;
  try { return openBillFieldConflicts(ctx.db, ctx.projectId)[field] ?? null; } catch { return null; }
}

/** The bill field's standing through the one predicate (billFields.billFieldStanding). */
function billStanding(check: Check, value: string, ctx: QcContext): BillFieldStanding | null {
  if (!isBillField(check.fieldName)) return null;
  return billFieldStanding({
    value,
    billOnFile: value ? undefined : customerBillOnFile(ctx.db, ctx.projectId),
    readOnPlan: billFieldReadOnPlan(ctx.payload as Record<string, unknown>, check.fieldName),
  });
}

// THE PV OUTPUT OCPD ROW SPEAKS THE INTERCONNECTION'S LANGUAGE (#415). The field is "the PV output
// overcurrent device": a backfed breaker on a load-side connection, the PV disconnect's fuses on a
// supply-side or feeder tap. The 120% busbar rule is a load-side rule, so a tap's message never cites
// it (12-job re-run, 2026-12-02: taps blocked on "Enter the backfed PV breaker", citing 120%). The
// method is the job's own recorded one (pvOutputOcpd.interconnectionKind, the classifier the reviewer
// uses for supply side).
function pvOcpdMessage(kind: InterconnectionKind): string {
  if (isTapInterconnection(kind)) {
    const tap = kind === "feeder-tap" ? "feeder tap" : "supply-side (line-side) tap";
    return `Enter the PV output overcurrent device in amps (e.g. 40). On this ${tap} there is no backfed breaker: it is the fuse rating in the PV disconnect (e.g. 40 A fuses in a 60 A fusible disconnect), read off the SLD. It must be at least 1.25 × the inverter output current. The 120% busbar rule does not apply to a tap.`;
  }
  if (kind === "load-side") return "Enter the backfed PV breaker / OCPD size in amps (e.g. 40). Read it off the SLD — it must be ≥ 1.25 × the inverter output current and pass the 120% rule.";
  return "Enter the PV output overcurrent device in amps (e.g. 40): the backfed PV breaker on a load-side connection, or the fuse rating in the PV disconnect on a supply-side / feeder tap. It must be at least 1.25 × the inverter output current; a load-side breaker must also pass the 120% busbar rule.";
}

/** The sheets state the device but the field is empty: still a blocker, naming the value to enter. */
function pvOcpdStatedMessage(read: PvOcpdReading, kind: InterconnectionKind): string {
  const what = read.device === "fuse" ? `${read.amps} A fuses in the PV disconnect` : `a ${read.amps} A PV breaker`;
  const where = read.page != null ? ` (page ${read.page}: "${read.excerpt}")` : ` ("${read.excerpt}")`;
  const tap = isTapInterconnection(kind) ? ` On a ${kind === "feeder-tap" ? "feeder" : "supply-side"} tap those fuses are the overcurrent device; there is no backfed breaker and the 120% busbar rule does not apply.` : "";
  return `The plan set states the PV output overcurrent device as ${what}${where}.${tap} Enter ${read.amps} in PV breaker/OCPD to confirm it.`;
}

/** The job's recorded interconnection method, classified. */
function interconnectionKindOf(payload: ParserPayload): InterconnectionKind {
  return interconnectionKind(parserField(payload, "interconnectionMethod") || clean(payload.interconnectionMethod));
}

/** A value on file that is still no value: zero where a quantity must be above zero, a storage mode
 *  that classifies as none, a placeholder battery model. */
function valueUnusable(check: Check, value: string, payload: ParserPayload): boolean {
  if (check.positiveNumber && !(Number.parseFloat(value.replace(/[^0-9.-]/g, "")) > 0)) return true;
  if (check.storageMode && !storageOperatingMode(payload)) return true;
  if (check.batteryModel && isPlaceholderBatteryModel(value)) return true;
  return false;
}

// ── #510 S1: KEELIX'S OWN DATA GAPS ARE STAFF TO-DOS, NEVER A QC FAIL ────────────────────────────
// The check-policy table (backend/data/reference-check-policy.json) names the critical field rows
// `data-gap` (rule R2): a missing homeowner name, module make or PV breaker is an input a FORM needs,
// not a reason a city returns the plans. A strictness run on 27 plan sets the agencies approved found
// these rows failing QC — and so holding every filing — on 25 of 27. Now such a row is written as a
// WARNING and files an advisory review item (repository.isCriticalReviewItem); the input is held
// where it is used instead: the Stage of the track whose form needs it refuses while it is missing
// (repository.missingFormInputsFor), and Approve & auto-submit refuses until a person enters or
// confirms it (the approval sheet's to-dos). QC still passes before review (#418): with only data
// gaps open, QC passes and the plan review runs.

/** Every QC field row (PV, storage, existing system), by field name. */
const ALL_FIELD_CHECKS: readonly Check[] = [...criticalChecks, ...storageChecks, ...storageAdditionChecks];

/** Is this QC rule one of Keelix's own data gaps (policy kind data-gap)? */
export function isDataGapRule(ruleId: string): boolean {
  return todoRowFor(ruleId)?.kind === "data-gap";
}

/** A pending review item on this field was filed by a data-gap QC row: advisory, never a gate hold.
 *  Read at call time (repository.isCriticalReviewItem), so no import order can leave it unset. */
export function isDataGapReviewField(fieldName: string): boolean {
  return ALL_FIELD_CHECKS.some((c) => c.fieldName === fieldName && isDataGapRule(c.ruleId));
}

/** The QC field rows, for the to-do list: field, rule id and the row's own name. */
export function qcFieldRules(): Array<{ fieldName: string; ruleId: string; ruleName: string }> {
  return ALL_FIELD_CHECKS.map((c) => ({ fieldName: c.fieldName, ruleId: c.ruleId, ruleName: c.ruleName }));
}

/** THE SAME ANSWER QC GIVES: is this data-gap field still no value on this snapshot (empty, or a value
 *  that is no value — valueUnusable)? A to-do in this state is never confirmable by a tick: a person
 *  enters the value. */
export function dataGapFieldMissing(ruleId: string, payload: ParserPayload): boolean {
  const check = ALL_FIELD_CHECKS.find((c) => c.ruleId === ruleId);
  if (!check) return false;
  const aliases = check.aliases ?? fieldAliases[check.fieldName] ?? [check.fieldName];
  const value = aliases.map((alias) => clean(payload[alias])).find(Boolean) || parserField(payload, check.fieldName);
  return !value || valueUnusable(check, value, payload);
}

/** The value a QC row reads: the first of its aliases that holds one, else the parser field. */
function checkValue(check: Check, payload: ParserPayload): string {
  const aliases = check.aliases ?? fieldAliases[check.fieldName] ?? [check.fieldName];
  return aliases.map((alias) => clean(payload[alias])).find(Boolean) || parserField(payload, check.fieldName);
}

/** AN OUTPUT CURRENT NO RESIDENTIAL INVERTER PUTS OUT IS QUESTIONED (#424, shared/outputAmps): the amps
 *  above PLAUSIBLE_OUTPUT_AMPS, on the PV inverter-output row only. null = plausible (or no value). */
function implausibleInverterOutput(check: Check, payload: ParserPayload): number | null {
  return check.ruleId === "critical.inverter_output" ? implausibleOutputAmps(checkValue(check, payload)) : null;
}

/** The question, in words: never a refusal, and the value is not changed. */
function implausibleOutputMessage(amps: number): string {
  return `The inverter output current on file reads ${amps} A, more than any residential inverter puts out (${PLAUSIBLE_OUTPUT_AMPS} A). It may be the watt rating. Confirm the rated output current in amps from the datasheet, or correct it. Nothing was changed.`;
}

function statusFor(check: Check, ctx: QcContext): QcStatus {
  const { db, ahj, state, payload } = ctx;
  const value = checkValue(check, payload);
  if (!check.required) return "pass";
  if (billStanding(check, value, ctx)?.state === "waiting_on_bill") return "warning";

  if (check.fieldName === "splitPages") {
    // Only require human review when the AHJ's portal platform needs individual
    // sheets uploaded separately (ProjectDox, EnerGov, etc.). For all other AHJs
    // (City of Portland uses a simple online upload), skip this check.
    const needsSplit = ahjRequiresSplitPages(db, ahj, state);
    if (!needsSplit) return "pass";
    if (!value || /not found|missing|upload and parse/i.test(value)) return "warning";
    return "pass";
  }

  // LOCATES ARE DERIVABLE FOR A ROOF MOUNT WITH NOTHING BURIED.
  //
  // The check's own instruction tells the operator what to type: "If roof-mount with no
  // digging, type 'N/A - roof mount, no excavation'." Everything in that sentence is already
  // on the project — the mounting is a parsed field and the plan set says whether anything
  // is trenched — so asking a person to transcribe it is asking them to read our own data
  // back to us. Measured 2026-09-22 across 100 simulated projects drawn at the live book's
  // field rates: this was the ONLY remaining interruption in the whole local pipeline, 13
  // of 13.
  //
  // IT STILL ASKS WHENEVER DIGGING IS POSSIBLE. A ground or pole mount always asks — those
  // genuinely trench. So does any project whose plan text mentions trenching, excavation,
  // boring, or an underground run, even on a roof mount: the design may carry a buried
  // conduit to a detached structure, and an 811 call missed is a real-world hazard, not a
  // paperwork nuisance. Silence about mounting also asks, because an unknown must not read
  // as "nothing is buried".
  if (check.fieldName === "locates" && !value) {
    const mounting = clean(payload.mounting).toLowerCase();
    const roofMounted = /roof/.test(mounting) && !/ground|pole|carport|canopy/.test(mounting);
    const planText = `${clean(payload.planSetExtractedText)} ${clean(payload.splitPagesText)} ${clean(payload.sitePlanNotesText)}`.toLowerCase();
    const mightDig = /trench|excavat|boring|directional bore|underground (?:conduit|run|feeder|service)|buried/.test(planText);
    if (roofMounted && !mightDig) return "pass";
    return "warning";
  }

  if (check.fieldName === "permitPath") {
    // One building application, no prescriptive-or-engineered choice: nothing to confirm.
    if (permitPathStandardReview(ctx)) return "pass";
    // Microinverter systems are always prescriptive path for residential; auto-pass.
    const hasMicro = Boolean(clean(payload.pvMicroModel) || clean(payload.pvMicroMake));
    const engineered = /engineer/i.test(value || "");
    if (hasMicro && !engineered) return "pass";
    if (!value) return "warning";
    if (/review|manual/i.test(value)) return "warning";
    return "pass";
  }

  // The AHJ is present but reads like a typo of the address city: ask, do not pass (or fail).
  if (check.fieldName === "ahj" && value && ctx.ahjNearMiss) return "warning";

  if (!value) return check.severity === "warning" ? "warning" : "fail";
  if (valueUnusable(check, value, payload)) return "fail";
  // On file, but more amps than any residential inverter: asked, never failed (it may be watts, #424).
  if (implausibleInverterOutput(check, payload) != null) return "warning";
  if (check.fieldName === "locates") {
    if (/not run|waiting/i.test(value)) return "warning";
    // Roof mount with no excavation — locates are not applicable.
    if (/no excavation|roof.mount only|n\/a.*roof|roof.*n\/a|no.*trench|no.*dig/i.test(value)) return "pass";
  }
  return "pass";
}

export interface QcRunOptions {
  /**
   * THE DOCUMENT-TRIGGERED RE-JUDGE (autoStageSteps STEP 1, B7 — a project already past QC whose
   * documents changed). It refreshes every row (a stale "Staging will refuse without it" row is
   * cleared) but does NOT demote the project when the only NEW failures are the account / meter
   * number (BILL_FIELDS). Why (converge 2026-09-28, conservative — the operator has not ruled): a
   * bill uploaded after intake flips those rows from "waiting on the bill" to FAIL, and the bill
   * reader (billVision) reads images only, so a PDF bill is never read — the re-judge would drop
   * ready_to_stage -> qc_failed on a document nobody could have read. A new failure of any OTHER
   * check still demotes (real news). The rows themselves are written either way.
   */
  holdStatusOnNewBillOnlyFails?: boolean;
}

// QC'S BACKGROUND TRIGGERS, COUNTED. The research trigger at the end of runQcForProject is
// fire-and-forget on purpose (research must never slow or break QC), but its first step reads the
// process's switches (PERMIT_PROCESS_LOOKUP, the model key) only after an `await import()`, which can
// take tens of milliseconds under load. A caller that changes those switches right after a QC run (a
// test flipping a lookup on for its next part) then raced a trigger still in flight: the late
// trigger read the NEW switches and queued work for the OLD run (qcRejudgedOnLookup check 4 under
// --concurrency 4). Each trigger is held here until it settles, so a caller can wait on the real
// condition instead of a sleep. Nothing in QC waits on it; production behaviour is unchanged.
const qcBackgroundTriggers = new Set<Promise<unknown>>();
function trackQcBackgroundTrigger(p: Promise<unknown>): void {
  qcBackgroundTriggers.add(p);
  void p.finally(() => qcBackgroundTriggers.delete(p));
}
/** Resolves once every QC background trigger started so far (and any started while waiting) has
 *  settled. The triggers swallow their own errors, so this never rejects. */
export async function qcBackgroundTriggersSettled(): Promise<void> {
  while (qcBackgroundTriggers.size) await Promise.allSettled([...qcBackgroundTriggers]);
}

export function runQcForProject(db: AppDb, projectId: string, options: QcRunOptions = {}): QcRunResult {
  const project = db.get<ProjectRow>("SELECT id, parser_json, ahj, city, state, utility, system_size_dc_kw, client_id FROM projects WHERE id = ?", [projectId]);
  if (!project) throw new Error("Project not found.");

  const payload = parseJson<ParserPayload>(project.parser_json, {});
  const identity = {
    ahj: project.ahj || clean(payload.ahj) || "",
    city: project.city || clean(payload.city) || "",
    state: project.state || clean(payload.state) || "",
  };
  const ctx: QcContext = {
    db,
    projectId,
    ...identity,
    payload,
    // Read-only (exact KB key probes, only for an actual near-miss); before the transaction.
    ahjNearMiss: ahjNearMissForProject(db, identity),
  };
  const createdAt = nowIso();
  let failCount = 0;
  let warningCount = 0;
  let statusWritten = false;
  // Failures that were NOT failing on the last run, outside the account / meter pair — read before
  // the DELETE below (QcRunOptions.holdStatusOnNewBillOnlyFails).
  let newFailsOutsideBill = 0;

  db.transaction(() => {
    const priorFails = new Set(db.query<{ rule_id: string }>(
      "SELECT rule_id FROM qc_results WHERE project_id = ? AND qc_status = 'fail'", [projectId]).map((r) => String(r.rule_id)));
    db.run("DELETE FROM qc_results WHERE project_id = ?", [projectId]);

    // WHAT THE JOB INSTALLS decides the equipment rows (#673): said first, as its own row, so the
    // operator sees why a battery job is checked for battery facts (or why it is still checked for
    // modules). A person's storage scope that the job's own fields contradict is a WARNING here and
    // the PV rows stay — the evidence wins.
    const scope = resolveJobScope(db, projectId, payload);
    if (scope.conflict) warningCount += 1;
    db.run(
      `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
       VALUES (?, ?, ?, 'qc.job_scope', 'Job scope', ?, ?, ?)`,
      [id(), projectId, scope.conflict ? "warning" : "pass",
        scope.conflict || `Checked as ${jobScopeLabel(scope.scope)}: ${scope.reason}`,
        scope.conflict ? "warning" : "info", createdAt],
    );
    // A row this scope does not run leaves no stale pending item behind (it would hold the submit
    // gate on a module field a storage-only job does not have). Only the PENDING item that row
    // itself filed (its issue type is the row's name — a parser or reviewer question on the same
    // field is not this row's to close), and the note says why; a scope change back reopens a
    // still-failing blocker (ensureReviewItem).
    for (const check of checksOutOfScope(scope.scope)) {
      db.run(
        "UPDATE human_review_items SET status = 'approved', notes = ?, updated_at = ? WHERE project_id = ? AND field_name = ? AND issue_type = ? AND status = 'pending'",
        [`Auto-resolved: not checked for a job scoped as ${jobScopeLabel(scope.scope)}.`, nowIso(), projectId, check.fieldName, check.ruleName],
      );
    }

    // A STORAGE JOB THE UTILITY TAKES NO APPLICATION FOR (draft 10, nemTrackDrop.ts). Only a PERSON's
    // cited record on the utility's filing row drops the utility track, stamped on the job so
    // requiredTracks() — every door — loses it with the reason. A seeded or official-tier record is
    // said here as information and the track stays (rule 3: the official tier never decides whether
    // a filing is sent). Any other case clears the stamp, so the track comes back at this run.
    try {
      const decision = settleNemTrackDrop(db, { id: projectId, state: ctx.state, utility: clean(project.utility) || clean(payload.utility), parserSnapshot: payload });
      if (decision.message) {
        db.run(
          `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
           VALUES (?, ?, 'pass', 'qc.nem_storage_mode', 'Utility application for storage', ?, 'info', ?)`,
          [id(), projectId, decision.message, createdAt],
        );
      }
    } catch { /* advisory: a missing column on an old schema never breaks QC (and never drops a track) */ }

    for (const check of checksForScope(scope.scope)) {
      // #510 S1: the row's own verdict, and what QC records. A data-gap row that would fail is written
      // as a WARNING (a staff to-do, never a QC fail); `raw` still drives the review item's re-open
      // and the PV OCPD reading, so a still-missing value stays in front of a person.
      const raw = statusFor(check, ctx);
      const qcStatus: QcStatus = raw === "fail" && isDataGapRule(check.ruleId) ? "warning" : raw;
      // THE PV OUTPUT OCPD (#415): the row's words follow the interconnection method. A job parsed
      // before the intake read (pvOutputOcpd.supplementPvOutputOcpd) whose sheets STATE the device stays
      // a BLOCKER — the field prints on application documents and AHJ forms, so an empty one must not
      // pass (Helm's review of #469) — but its message names the stated value, so one entry fills it.
      const pvKind = check.ruleId === "critical.pv_breaker" ? interconnectionKindOf(payload) : null;
      let pvStated: PvOcpdReading | null = null;
      if (pvKind && raw === "fail") {
        let sheets = clean(payload.planSetExtractedText);
        if (!sheets) { try { sheets = planSetTextForProject(db, projectId); } catch { sheets = ""; } }
        pvStated = readPvOutputOcpd(sheets, pvKind);
      }
      if (qcStatus === "fail") failCount += 1;
      if (qcStatus === "fail" && !BILL_FIELDS.has(check.fieldName) && !priorFails.has(check.ruleId)) newFailsOutsideBill += 1;
      if (qcStatus === "warning") warningCount += 1;

      const standing = raw === "warning" && check.severity === "blocker" ? billStanding(check, "", ctx) : null;
      const waitingOnBill = standing?.state === "waiting_on_bill";
      // THE DOCUMENTS PRINT TWO DIFFERENT NUMBERS (#423): the same verdict and severity as before (this
      // changes the words, never the gating), but the item says so and names the documents, instead of
      // "enter the meter number" as if nothing had been read. Both readings are on the item for staff.
      const conflictSources = qcStatus !== "pass" ? billConflictSources(ctx, check.fieldName) : null;
      // critical.ahj warning = the near-miss question (statusFor returns "warning" for ahj on nothing else).
      const ahjNearMiss = check.fieldName === "ahj" && raw === "warning" ? ctx.ahjNearMiss : null;
      // critical.inverter_output warning = the implausible-amps question (#424).
      const ampsQuestion = raw === "warning" ? implausibleInverterOutput(check, payload) : null;
      const message = qcStatus === "pass"
        ? (check.fieldName === "permitPath" && permitPathStandardReview(ctx)
          ? "Permit path: standard structural review — this jurisdiction files one building application, so there is no path choice to confirm."
          : pvKind && isTapInterconnection(pvKind) ? `PV output overcurrent device present (${pvOcpdDescription(pvKind)}).`
            : `${check.ruleName} present.`)
        : conflictSources && isBillField(check.fieldName) ? conflictingReadingsMessage(check.fieldName, conflictSources, waitingOnBill)
        : standing?.state === "waiting_on_bill" && isBillField(check.fieldName) ? waitingOnBillMessage(check.fieldName, standing.readOnPlan)
          : ahjNearMiss ? ahjNearMissMessage(ctx.ahj, ctx.city, ctx.state, ahjNearMiss)
          : ampsQuestion != null ? implausibleOutputMessage(ampsQuestion)
            : pvStated && pvKind ? pvOcpdStatedMessage(pvStated, pvKind)
              : pvKind ? pvOcpdMessage(pvKind)
                : check.message;
      db.run(
        `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id(), projectId, qcStatus, check.ruleId, check.ruleName, message, waitingOnBill || ahjNearMiss || ampsQuestion != null || qcStatus !== raw ? "warning" : check.severity, createdAt],
      );

      if (BILL_FIELDS.has(check.fieldName) && qcStatus !== "pass") {
        // The review item says which it is NOW: a wait (advisory — the gate does not count it as
        // pending critical work) or, once a bill is on file, the ordinary blocker.
        const issueType = waitingOnBill ? WAITING_ON_BILL_ISSUE_TYPE : check.ruleName;
        ensureReviewItem(db, projectId, check.fieldName, issueType, parserField(payload, check.fieldName), message, raw === "fail");
        db.run(
          "UPDATE human_review_items SET issue_type = ?, notes = ?, updated_at = ? WHERE project_id = ? AND field_name = ? AND status = 'pending'",
          [issueType, message, nowIso(), projectId, check.fieldName],
        );
      } else if (ahjNearMiss) {
        // The question rides the ahj field's ONE item (ensureReviewItem dedupes per field against any
        // status): filed pending with its own issue type; a pending row is refreshed so an edit to a
        // second near-miss name shows the new value and message. Never re-opened once a PERSON
        // answered — a Save Edit of the same value IS the confirmation, and a value a person typed
        // into a resolved blank-AHJ item is theirs. But an item the SYSTEM closed (the blank-AHJ
        // blocker auto-resolved the moment a value arrived — through PUT /api/projects/:id or the
        // parser page — and that value is itself a near-miss) never had THIS question answered by
        // anyone: it reopens as the near-miss (verify round 2, 2026-09-29).
        const parserValue = parserField(payload, check.fieldName) || ctx.ahj;
        const prior = db.get<{ id: string; status: string; issue_type: string; notes: string }>(
          "SELECT id, status, issue_type, notes FROM human_review_items WHERE project_id = ? AND field_name = ? LIMIT 1",
          [projectId, check.fieldName],
        );
        const systemClosedOtherQuestion = prior && prior.status !== "pending" && prior.issue_type !== AHJ_NEAR_MISS_ISSUE_TYPE
          && /^Auto-resolved/.test(prior.notes || "");
        if (systemClosedOtherQuestion) {
          db.run(
            "UPDATE human_review_items SET status = 'pending', issue_type = ?, parser_value = ?, notes = ?, updated_at = ? WHERE id = ?",
            [AHJ_NEAR_MISS_ISSUE_TYPE, parserValue, message, nowIso(), prior!.id],
          );
        } else {
          ensureReviewItem(db, projectId, check.fieldName, AHJ_NEAR_MISS_ISSUE_TYPE, parserValue, message, false);
        }
        db.run(
          "UPDATE human_review_items SET issue_type = ?, notes = ?, parser_value = ?, updated_at = ? WHERE project_id = ? AND field_name = ? AND status = 'pending'",
          [AHJ_NEAR_MISS_ISSUE_TYPE, message, parserValue, nowIso(), projectId, check.fieldName],
        );
      } else if (qcStatus !== "pass") {
        // Re-open a still-failing BLOCKER (qcStatus "fail") even if it was previously
        // resolved — otherwise an approval that didn't populate the field leaves QC
        // failing with no item to fix (a silent trap). Warnings are not re-opened.
        ensureReviewItem(db, projectId, check.fieldName, check.ruleName, parserField(payload, check.fieldName), message, raw === "fail");
      } else {
        // A check that now passes (e.g. splitPages/permitPath no longer applicable
        // for this AHJ, or a value got filled) should clear any stale pending item
        // it left behind on a prior run — otherwise it lingers in Human Review.
        resolvePendingReviewItem(db, projectId, check.fieldName);
      }
    }

    // THE DOCUMENTS THIS AHJ WILL WANT, ASKED AT QC INSTEAD OF AT THE PORTAL.
    //
    // documentInventory already knew exactly what a Coos Bay structural filing needs, and the
    // staging gate already refuses without it. It just ran too late: two real permits came back
    // "Intake Requirements Needed" — one wanting a PE-stamped structural, one wanting a plan
    // review fee — and the operator found out from the city rather than from us. By staging time
    // the plan set is weeks old and a sealed letter means going back to the designer; QC runs the
    // day the plan set lands, which is when there is still time to ask.
    //
    // SAME INVENTORY, read earlier — deliberately not a second list. Two lists that can disagree
    // is how the portal ends up being the thing that tells you.
    // Jurisdiction-adopted code context: any state/county with recorded prescriptive
    // limits gets the baseline screens (data-driven); Oregon behavior unchanged. Resolved once,
    // here, because the sheet-content rows below name NEC sections by its adopted edition too.
    const codeCtx = resolveEffectiveCodeContext(db, clean(payload.state), clean(payload.ahj));
    try {
      // THE SAME PROJECT THE STAGING GATE SEES. planSetExtractedText is a non-persistent overlay
      // (getProjectDetail re-derives it from project_documents; updateProject strips it), so
      // parser_json alone never carries the uploaded sheets' text — and the sheet-content check
      // would report "not found" on a PDF that states it. Same overlay as historicalFailures:
      // the parser's own text wins when it already carries the field.
      let planSetText = "";
      if (!clean(payload.planSetExtractedText)) {
        try { planSetText = planSetTextForProject(db, projectId); } catch { planSetText = ""; }
      }
      const qcProject = {
        id: projectId,
        ahj: ctx.ahj,
        state: ctx.state,
        utility: clean((project as unknown as Record<string, unknown>).utility) || clean(payload.utility) || "",
        systemSizeDcKw: (project as unknown as Record<string, unknown>).system_size_dc_kw == null
          ? null : Number((project as unknown as Record<string, unknown>).system_size_dc_kw),
        parserSnapshot: planSetText ? { ...payload, planSetExtractedText: planSetText } : payload,
      } as never;
      const inv = documentInventory(db, qcProject);
      // ONE QUESTION, ONE PREDICATE: what the operator OWES (owedMissingDocuments — the submit
      // gate's, Stage's and the packet screen's answer). A form the staging-time fill produces
      // from a stored template is not "not attached — staging will refuse without it": staging
      // fills it. It is said as a pass row instead of vanishing.
      const gateDocs = owedMissingDocuments(db, qcProject, inv);
      const where = ctx.ahj ? ` for ${ctx.ahj}` : "";
      const say = (status: string, severity: string, docType: string, label: string, why: string) => {
        db.run(
          `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [id(), projectId, status, `docs.${docType}`, "Required document", `${label} is not attached${where}. ${why}`.trim(), severity, createdAt],
        );
      };
      // WARNING, NOT FAIL — surface early, block late. Making a missing document fail QC changes
      // FLOW CONTROL, not just visibility: qc_failed blocks staging and autopilot, so every
      // project would stall at QC the moment it is parsed, before anyone has had a chance to
      // attach anything. The hard refusal already exists at staging and stays there. This exists
      // so an operator SEES, on the day the plan set lands, what this AHJ is going to want.
      // PLAN PAGES NOBODY READ (#696): pages whose text is drawn as outlines — no text layer, no
      // picture — are read by neither the text path nor vision, and nothing on them goes to a model.
      // Said once as its own row, and on every "missing" plan sheet, which may be on one of them.
      const unreadPlanPages = shippedPlanSetOutlinedPages(db, projectId);
      if (unreadPlanPages.length) {
        warningCount += 1;
        db.run(
          `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
           VALUES (?, ?, 'warning', 'docs.plan_set_unread_pages', 'Plan-set pages unread', ?, 'warning', ?)`,
          [id(), projectId, `${outlinedPagesReport(unreadPlanPages)} Read ${unreadPlanPages.length === 1 ? "that sheet" : "those sheets"} and check ${unreadPlanPages.length === 1 ? "its" : "their"} values by hand.`, createdAt],
        );
      }
      // A FORM KEELIX FILLS ITSELF, SAID BY WHAT STAGE LACKS (#513; owner ruling 2026-12-02). A form
      // Stage can produce now is not owed at all (filled/acquired at staging, said as a pass row
      // below). A form still owed is a row someone must act on, said at QC on the day the plan set
      // lands, naming the input: form downloads switched off on this server (Stage cannot fetch it, so
      // staging will stop on it: turn them on or attach it), the permit path, or a blank. It counts
      // in clientOwed like any owed file. The gate's own hold is unchanged (owedMissingDocuments).
      //
      // #580 (Helm triage 2026-12-05): A FORM KEELIX FILLS THAT STAGE CANNOT PRODUCE NOW is a to-do on
      // the approval sheet, never a QC error and never a plan-review hold: missing it is a gap in
      // Keelix's paperwork, not a defect in the plan set (the accuracy re-score found the three forms
      // holding 28 of 36 held plan sets the agencies approved first time). It is still said here, as a
      // warning on the day the plan set lands, naming why and what a person does, in the sheet's own
      // words (keelixFormGapWords). Approve & auto-submit refuses while it is open, and Stage still
      // stops and names it after its own fill. A form type the policy table does not put in the to-do
      // lane is said as before, and a file a person supplies (`owed`) is unchanged.
      const formDeadLinkUrls = gateDocs.keelixForms.length ? formDeadLinks(db, qcProject) : [];
      for (const d of [...gateDocs.owed, ...gateDocs.keelixForms]) {
        const hold = gateDocs.formHolds.get(d);
        warningCount += 1;
        if (hold && todoRowFor(`docs.${d.docType}`)) {
          const words = keelixFormGapWords(d, hold, formDeadLinkUrls);
          db.run(
            `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
             VALUES (?, ?, 'warning', ?, 'Required document', ?, 'warning', ?)`,
            [id(), projectId, `docs.${d.docType}`,
              `${d.label}${where}: a to-do on the approval sheet, not a plan-review hold. ${words.reason} ${String(d.why || "")} ${words.action} Approve & auto-submit refuses until it is resolved, and Stage stops and names it if it still cannot produce it.`.replace(/\s+/g, " ").trim(),
              createdAt],
          );
          continue;
        }
        if (hold?.kind === "downloads_off") {
          say("warning", "error", d.docType, d.label,
            `Keelix fills this at staging, but form downloads are switched off on this server: turn them on or attach it${hold.sourceUrl ? ` (Stage downloads it from ${hold.sourceUrl})` : ""}. ${String(d.why || "")} Staging will refuse without it.`.replace(/\s+/g, " "));
          continue;
        }
        if (hold) {
          say("warning", "error", d.docType, d.label,
            `Keelix fills this form at staging, but cannot yet. Missing: ${hold.input}. ${String(d.why || "")} Staging will refuse without it.`.trim());
          continue;
        }
        const unread = outlinedPagesMissingSheetNote(d.docType, unreadPlanPages);
        say("warning", "error", d.docType, d.label,
          `${String(d.why || "")}${unread ? ` The ${unread}.` : ""} Staging will refuse without it.`.trim());
      }
      for (const d of gateDocs.filledAtStaging) {
        db.run(
          `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
           VALUES (?, ?, 'pass', ?, 'Required document', ?, 'info', ?)`,
          [id(), projectId, `docs.${d.docType}`, `${d.label}: filled at staging${where} — the form's template is on file; staging fills it and offers it to any upload slot that asks for it (check the portal's attachment list before submitting).`, createdAt],
        );
      }
      // Stage downloads (or researches) and fills it before it counts (gates-proper C1) — said as a
      // pass row, never "not attached — staging will refuse without it".
      for (const d of gateDocs.acquiredAtStaging) {
        db.run(
          `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
           VALUES (?, ?, 'pass', ?, 'Required document', ?, 'info', ?)`,
          [id(), projectId, `docs.${d.docType}`, `${d.label}: Stage downloads and fills it${where} (${gateDocs.acquiredVia.get(d)?.inFlight ? `the form research is running now, ${startedAtLabel(gateDocs.acquiredVia.get(d)!.inFlight!.since)}` : gateDocs.acquiredVia.get(d)?.via === "research" ? "form research on the open cooldown" : `from ${gateDocs.acquiredVia.get(d)?.sourceUrl || "its published source"}`}) — if the download fails, Stage stops and names it.`, createdAt],
        );
      }
      for (const d of inv.missingAdvisory) {
        // An application the AHJ takes only as portal answers: the staged run enters it (#513).
        if (d.enteredInPortal) {
          db.run(
            `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
             VALUES (?, ?, 'pass', ?, 'Required document', ?, 'info', ?)`,
            [id(), projectId, `docs.${d.docType}`, `${d.label}${where}: nothing to attach; the staged portal run enters its answers.`, createdAt],
          );
          continue;
        }
        warningCount += 1;
        const unread = outlinedPagesMissingSheetNote(d.docType, unreadPlanPages);
        say("warning", "warning", d.docType, d.label, `${String(d.why || "")}${unread ? ` The ${unread}.` : ""}`.trim());
      }
      // PRESENT IS NOT THE SAME AS SHOWING WHAT IT PROMISES. A sheet counts as present from its
      // title; sheetContentGaps reads the plan-set text for the elements the row's `why` names
      // (705.12 interconnection, R324.6 pathways, UL 1741 …) and says which it could not find.
      // ADVISORY ONLY — an info-severity warning row; the city.* reviewer rules decide blockers.
      for (const g of sheetContentGaps(qcProject, inv.presence, codeCtx.adoptedCodes)) {
        warningCount += 1;
        db.run(
          `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
           VALUES (?, ?, 'warning', ?, 'Required document content', ?, 'info', ?)`,
          [id(), projectId, `docs.${g.docType}.content`,
            `${g.label} present (${g.via || "on file"}); no ${g.missing.join(" or ")} text found in what was read: the uploaded plan-set text where a text layer exists, the parser's summary fields, and for the UL listings the words intake recorded from page images. An image-only page intake did not read is not covered. Advisory — confirm the sheet shows it; the code-review findings decide what blocks.`,
            createdAt],
        );
      }
      // THE JOB'S OWN REQUIRED LIST, NOT THE UNIVERSAL SET (MF6, e2e-gap close 2026-09-26). This
      // row passed with "Every document this filing needs for Waltham City is attached" while the
      // city's cited six had none on file. PASS only when every item the AHJ's list names is
      // attached; a missing item is named; an unknown list is said to be unknown — never
      // "every document ... is attached" on a list nobody has confirmed.
      const list = requiredListCheck(db, qcProject, inv);
      // What is left for a person once staging's own steps are taken out (#513).
      const portalEntered = inv.missingAdvisory.filter((d) => d.enteredInPortal);
      const clientOwed = gateDocs.owed;
      const clientAdvisory = inv.missingAdvisory.filter((d) => !d.enteredInPortal);
      const filledNote = gateDocs.filledAtStaging.length
        ? ` Filled at staging from a stored template: ${gateDocs.filledAtStaging.map((d) => d.label).join("; ")}.`
        : "";
      if (list.source === "unknown") {
        warningCount += 1;
        db.run(
          `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
           VALUES (?, ?, 'warning', 'docs.complete', 'Required documents', ?, 'warning', ?)`,
          [id(), projectId,
            `The list of documents this filing needs${where} is not yet confirmed — no cited per-job process lookup and no shipped profile names it. ${!clientOwed.length && !clientAdvisory.length ? "The universal set (plan set, site plan, SLD, specs) is attached; " : ""}confirm the AHJ's own submittal list before staging.${filledNote}`,
            createdAt],
        );
      }
      // VERIFY FIRST (owner, 2026-11-13: "verify first, then verify prior to warning"). An item on the
      // list that staging itself makes (a form filled from its stored template, or one Stage downloads
      // and fills) is not missing: QC already says so in its own pass row, so it is not counted again
      // here. Everything else stays as it was: an item no document slot can hold is still a warning
      // (a workers' comp affidavit is a real requirement Keelix cannot see, not a verified one).
      const madeAtStaging = new Set([...gateDocs.filledAtStaging, ...gateDocs.acquiredAtStaging, ...portalEntered].map((d) => d.docType));
      const listMissing = list.source === "unknown" ? [] : list.missing;
      const stagingMakes = listMissing.filter((m) => m.docTypes.some((t) => madeAtStaging.has(t)));
      const stillMissing = listMissing.filter((m) => !stagingMakes.includes(m));
      const stagingNote = stagingMakes.length ? ` Made at staging, so not counted missing: ${stagingMakes.map((m) => m.text).join("; ")}.` : "";
      if (list.source === "unknown") {
        // said above
      } else if (stillMissing.length) {
        warningCount += 1;
        db.run(
          `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
           VALUES (?, ?, 'warning', 'docs.complete', 'Required documents', ?, 'warning', ?)`,
          [id(), projectId,
            `Not every document on the required list${where} is attached (${stillMissing.length} of ${list.items.length} missing, list from ${list.sourceLabel}): ${stillMissing.map((m) => m.docTypes.length ? m.text : `${m.text} (could not match to a document type; attach as additional — no document slot holds this, so its absence cannot be proven and it never blocks)`).join("; ")}.${stagingNote}${filledNote}`,
            createdAt],
        );
      } else if (listMissing.length) {
        db.run(
          `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
           VALUES (?, ?, 'pass', 'docs.complete', 'Required documents', ?, 'info', ?)`,
          [id(), projectId,
            `Every document on the required list${where} is attached or made at staging (list from ${list.sourceLabel}).${stagingNote}${filledNote}`,
            createdAt],
        );
      } else if (!listMissing.length && !clientOwed.length && !clientAdvisory.length) {
        const applied = list.items.filter((i) => !i.skipped).length;
        db.run(
          `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
           VALUES (?, ?, 'pass', 'docs.complete', 'Required documents', ?, 'info', ?)`,
          [id(), projectId,
            `Every document on the required list${where} is attached (${applied} item${applied === 1 ? "" : "s"}, list from ${list.sourceLabel}).${filledNote}`,
            createdAt],
        );
      }
    } catch (err) {
      // Never let a document check break QC itself — QC failing closed on an inventory error
      // would stop work for a reason that has nothing to do with the plan set.
      logger.warn("qc", "document inventory check failed", { projectId, err: err instanceof Error ? err.message : String(err) });
    }

    const packetReadiness = clean(payload.packetReadinessText);
    if (/MISSING/i.test(packetReadiness)) {
      warningCount += 1;
      db.run(
        `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id(), projectId, "warning", "packet.readiness", "Packet readiness", "Packet readiness includes missing items from the parser.", "warning", createdAt],
      );
    }

    // THE PROJECT'S OWN CLIENT'S STANDARD DISCONNECT PART, so the plan-set cross-check can fire
    // (leak sweep 2026-09-28: nothing ever put it in this payload, so the check was dead code while
    // the portal filing used the part). Read from the project's own client row — never another's.
    // The project's utility and state stand in only where the parser left them blank, so the one
    // utility identity (utilityIdentity) can answer for a project the parser did not fully read.
    const clientId = clean(project.client_id);
    const std = clientId
      ? db.get<{ standard_disconnect_make?: string | null; standard_disconnect_model?: string | null; installer_certifications?: string | null }>(
        "SELECT standard_disconnect_make, standard_disconnect_model, installer_certifications FROM clients WHERE id = ?", [clientId])
      : undefined;
    // A PLACEHOLDER ON THE CLIENT RECORD IS NAMED HERE, the day the job is parsed (leak sweep
    // 2026-09-28): the portal filing leaves a placeholder licence / docket / registration blank
    // (portalRecipes, clients.clientStagingOverlay — companyFacts.looksLikePlaceholderIdentifier),
    // and this row is where the operator learns why. The ICC docket only matters on an Illinois job.
    // Never prints the value — only which field on the client record to correct.
    if (clientId) {
      const ids = db.get<Record<string, unknown>>(
        "SELECT ccb_license_number, electrical_license_number, electrician_license_number, metro_city_license_number, docket_number FROM clients WHERE id = ?", [clientId]);
      const isIl = clean(project.state || payload.state).toUpperCase() === "IL";
      const fields: Array<[string, string]> = [
        ["ccb_license_number", "contractor licence number"], ["electrical_license_number", "electrical licence number"],
        ["electrician_license_number", "supervising electrician licence number"], ["metro_city_license_number", "metro / city licence number"],
        ...(isIl ? [["docket_number", "ICC docket number"] as [string, string]] : []),
      ];
      for (const [col, what] of fields) {
        if (!looksLikePlaceholderIdentifier(ids?.[col])) continue;
        warningCount += 1;
        db.run(
          `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
           VALUES (?, ?, 'warning', ?, 'Client record placeholder', ?, 'warning', ?)`,
          [id(), projectId, `client.placeholder-identifier.${col}`,
            `The client record's ${what} looks like a test / placeholder value, not a real identifier. Correct it on the client record — the portal filing leaves it blank until then.`,
            createdAt],
        );
      }
    }
    const baselinePayload: ParserPayload = {
      ...payload,
      ...(clean(payload.state) ? {} : project.state ? { state: project.state } : {}),
      ...(clean(payload.utility) ? {} : project.utility ? { utility: project.utility } : {}),
      ...(clean(std?.standard_disconnect_model) ? { standardDisconnectModel: clean(std?.standard_disconnect_model), standardDisconnectMake: clean(std?.standard_disconnect_make) } : {}),
    };
    // PROGRAM / PERMIT-PATH ELIGIBILITY (#679): the cited records on file for the job's state, and the
    // project's OWN client's certifications (null when the project has no client row to read).
    const eligibility = {
      records: eligibilityRecordsOnFile(db, clean(baselinePayload.state)),
      clientCertifications: std ? certificationList(std.installer_certifications) : null,
      reportUnknownProgram: true,
    };
    // WHAT THE JOB'S UTILITY'S APPLICATION ASKS FOR (utilityRequirements.ts): the shipped seed overlaid by
    // the utility's filing row; with nothing on file, the strict default, said as not researched.
    let utilityRequirements: UtilityRequirementList | null;
    try { utilityRequirements = resolveUtilityRequirements(db, clean(baselinePayload.state), clean(baselinePayload.utility)); } catch { utilityRequirements = resolveUtilityRequirements(null, clean(baselinePayload.state), clean(baselinePayload.utility)); }
    // THE JURISDICTION'S OWN SCREENS (jurisdictionQcRules.ts): the shipped seed overlaid by the state's
    // "qc" rows in state_permit_rules (a person's or an official read).
    let jurisdictionRecords: JurisdictionQcRecord[];
    try { jurisdictionRecords = resolveJurisdictionQcRecords(db, clean(baselinePayload.state), clean(baselinePayload.ahj)); } catch { jurisdictionRecords = resolveJurisdictionQcRecords(null, clean(baselinePayload.state), clean(baselinePayload.ahj)); }
    // THE JOB'S AC DISCONNECT PART, ONLY WHEN ITS OWN PLAN SET NAMES IT (acDisconnectIntake, the one
    // reader the reviewer gate uses too), read on the same plan-set text the gate sees: the parser's own
    // text when the job carries it, else the uploaded plan-set documents' (getProjectDetail's overlay).
    // The same text also answers "does the plan set name an AC / utility disconnect" in the gate's own
    // wordings (planTextNamesAcDisconnect, the one list): QC then stops listing it as possibly missing
    // where the gate is clear (#134).
    let disconnectPartOnPlanSet = "";
    let planSetNamesAcDisconnect = false;
    let planSetText = "";
    try { planSetText = clean(payload.planSetExtractedText) || planSetTextForProject(db, projectId); } catch { planSetText = ""; }
    try {
      disconnectPartOnPlanSet = capturedDisconnectPart(payload as Record<string, unknown>, planSetText);
      // An image-only plan set has no text to name it: the server's own image read of the job's
      // stored plan set answers instead (planSetImageReads, the one reader the gate uses too, #135).
      planSetNamesAcDisconnect = planTextNamesAcDisconnect(planSetText) || Boolean(planSetImageDisconnectRead(db, projectId));
    } catch { disconnectPartOnPlanSet = ""; planSetNamesAcDisconnect = false; }
    // VERIFY FIRST (owner, 2026-11-13): the CEC's own inverter list answers "is it UL 1741 SB
    // certified" for the job's inverter (cecEquipment.jobInverterUl1741Sb, the one reader the reviewer
    // gate uses too). Certified on the list = the utility's listing item is met, and QC says where that
    // came from instead of warning. A failed read is no answer: the item reads the package as before.
    let ul1741Sb: CecUl1741SbAnswer | null = null;
    try { ul1741Sb = jobInverterUl1741Sb(db, payload as Record<string, unknown>); } catch { ul1741Sb = null; }
    if (ul1741Sb?.certified) {
      const { model } = jobInverterForCec(payload as Record<string, unknown>);
      const listed = ul1741Sb.listedModels.length === 1 ? `"${ul1741Sb.listedModels[0]}"` : `${ul1741Sb.listedModels.length} listings (${ul1741Sb.listedModels.slice(0, 3).map((m) => `"${m}"`).join(", ")}${ul1741Sb.listedModels.length > 3 ? ", …" : ""}), every one`;
      db.run(
        `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
         VALUES (?, ?, 'pass', 'cec.inverter_ul1741sb', 'Inverter UL 1741 SB listing', ?, 'info', ?)`,
        [id(), projectId,
         `${officialSourceWords(sourceHostOf(ul1741Sb.sourceUrl), ul1741Sb.syncedAt)} (the CEC equipment list): inverter "${model}" is listed as ${listed} UL 1741 SB certified${ul1741Sb.certifiedBy ? ` (${ul1741Sb.certifiedBy})` : ""}.${inverterSettingsByStandingAnswer(ul1741Sb) ? " The utility's required inverter settings are taken as applied at commissioning (the operator's standing answer)." : ""}`,
         createdAt],
      );
    }
    for (const baseline of evaluateBaselineRules(baselinePayload, codeCtx, eligibility, { requirements: utilityRequirements, reportUnresearched: true, scope: scope.scope, disconnectPartOnPlanSet, planSetNamesAcDisconnect, inverterUl1741SbOnCecList: ul1741Sb?.certified === true, inverterSettingsByStandingAnswer: inverterSettingsByStandingAnswer(ul1741Sb) }, { records: jurisdictionRecords }, { planSetText, sheetsOnFile: sheetKindsOnFile(db, projectId, planSetText) })) {
      if (baseline.qcStatus === "fail") failCount += 1;
      if (baseline.qcStatus === "fail" && !priorFails.has(baseline.ruleId)) newFailsOutsideBill += 1;
      if (baseline.qcStatus === "warning") warningCount += 1;
      db.run(
        `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id(),
          projectId,
          baseline.qcStatus,
          baseline.ruleId,
          baseline.ruleName,
          baseline.message,
          baseline.severity,
          createdAt,
        ],
      );

      if (baseline.qcStatus === "fail" || baseline.severity === "blocker") {
        ensureReviewItem(
          db,
          projectId,
          baseline.fieldName || baseline.ruleId,
          baseline.ruleName,
          baseline.fieldName ? parserField(payload, baseline.fieldName) : "",
          baseline.message,
          baseline.qcStatus === "fail",
        );
      }
    }

    // THE CLASS SCREEN (#688; shared/src/projectClass.ts). Rows appear ONLY for a job a person set
    // to commercial or whose own evidence raises an UNCONFIRMED "probably commercial" signal, so a
    // residential job's QC is exactly what it was. A signal crossing a verbatim-cited cap is a
    // blocker (fail); every other signal, the strict 25 kW default included, is a warning. The way
    // out is a person confirming the class (setProjectClass), not a review item.
    const classStatus = projectClassStatusFor(db, projectId);
    if (classStatus?.projectClass === "commercial") {
      warningCount += 1;
      db.run(
        `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
         VALUES (?, ?, 'warning', 'project-class.commercial', ?, ?, 'warning', ?)`,
        [id(), projectId, COMMERCIAL_HOLD_LABEL,
          "A person set this job's class to commercial. Automation does not stage, replay, file or learn from it; a person works it.",
          createdAt],
      );
    } else if (classStatus) {
      for (const sig of classStatus.unconfirmed) {
        const qcStatus = sig.severity === "blocker" ? "fail" : "warning";
        if (qcStatus === "fail") failCount += 1;
        if (qcStatus === "fail" && !priorFails.has(`project-class.${sig.code}`)) newFailsOutsideBill += 1;
        if (qcStatus === "warning") warningCount += 1;
        db.run(
          `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [id(), projectId, qcStatus, `project-class.${sig.code}`, PROBABLY_COMMERCIAL_LABEL,
            `${sig.message} Confirm the job's class on the project page — until a person does, automation holds this job.`,
            sig.severity, createdAt],
        );
      }
    }

    // CEC LISTING CHECK (ADVISORY — warning rows only, never a blocker, never
    // changes qc_failed/qc_passed). Silent when the table has never been synced.
    try {
      if (cecTableCount(db) > 0) {
        // ONE PREDICATE WITH THE PORTAL FILL (cecEquipment.cecListing asks certifiedModelFor first,
        // with the make and wattage the fill passes): a model the fill will file under its listed
        // name is never reported "not found" (dry-run 2026-09-28 B15).
        const firstArray = (Array.isArray(payload.pvArrays) ? payload.pvArrays[0] : null) as Record<string, unknown> | null;
        const moduleMake = clean(payload.moduleMake) || clean(payload.moduleManufacturer) || clean(firstArray?.moduleManufacturer ?? firstArray?.moduleMake ?? firstArray?.manufacturer);
        const moduleWatts = clean(payload.moduleWattage) || clean(firstArray?.moduleWattage ?? firstArray?.wattage ?? firstArray?.watts);
        const inverter = jobInverterForCec(payload as Record<string, unknown>);
        const checks: Array<["module" | "inverter", string, string, string, string]> = [
          ["module", "cec.module_listed", clean(payload.moduleModel), moduleMake, moduleWatts],
          ["inverter", "cec.inverter_listed", inverter.model, inverter.make, ""],
        ];
        for (const [kind, ruleId, model, make, watts] of checks) {
          if (!model) continue;
          const listing = cecListing(db, kind, model, make, watts);
          if (listing.listed) {
            // Listed under ANOTHER spelling: said, as information — the portal files the listed name.
            // A bracketed listing suffix ("IQ8PLUS-72-2-US [240V]") is not another spelling.
            const spelling = (s: string) => s.toLowerCase().replace(/\s*[[({][^\])}]*[\])}]\s*/g, "").replace(/[^a-z0-9]/g, "");
            if (listing.certifiedName && spelling(listing.certifiedName) !== spelling(model)) {
              db.run(
                `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
                 VALUES (?, ?, 'pass', ?, ?, ?, 'info', ?)`,
                [id(), projectId, ruleId, `CEC listing: ${kind}`,
                 `${kind === "module" ? "Module" : "Inverter"} model is on the CEC solar equipment list as "${listing.certifiedName}" (the plan set prints "${model}"). The portal fill uses the listed name.`,
                 createdAt],
              );
            }
            continue;
          }
          warningCount += 1;
          db.run(
            `INSERT INTO qc_results (id, project_id, qc_status, rule_id, rule_name, message, severity, created_at)
             VALUES (?, ?, 'warning', ?, ?, ?, 'warning', ?)`,
            [id(), projectId, ruleId, `CEC listing: ${kind}`,
             `${kind === "module" ? "Module" : "Inverter"} model "${model}" was not found on the CEC solar equipment list. Verify the spec sheet / spelling — portals that load equipment from the CEC listing may reject it. Advisory only, not a blocker.`,
             createdAt],
          );
        }
      }
    } catch { /* CEC table optional — advisory check must never break QC */ }

    // QC MAY JUDGE AT ANY STATUS; IT MAY MOVE ONLY WHAT qcMayMoveStatus ALLOWS, AND ONLY WHEN
    // ITS VERDICT CHANGES SOMETHING.
    //
    // This UPDATE used to run unconditionally, and QC is re-run from doors that do not care
    // where the project is: Run QC, the workflow view, a project edit, humanVerify, a correction
    // apply and Segment A. So a filed project (ready_for_issue, issued, handoff_ready) was
    // rewritten to qc_passed and carried on to ready_to_stage while its tracks still read filed,
    // and an operator's `blocked` hold was silently lifted by the next edit. Which statuses QC
    // may move is ONE predicate in projectStage.ts — not re-derived here.
    //
    // WITHIN that leg, a pass never DEMOTES. `ready_to_stage` means "verified AND the packet is
    // built"; a re-run that still passes (humanVerify, an edit, Segment A's rerunQc) used to
    // write it back to qc_passed and reset stage_detail — the reviewer gate's
    // `reviewer_gate_approved` included — so the chain rebuilt, and a stage run began from a
    // project that read as un-reviewed. So: a FAIL is written from any movable status (the news
    // is real); a PASS is written only from parsed / qc_failed; a verdict that matches the
    // status already held leaves the row — status, stage_detail, prose — exactly as it is.
    // Everything QC recorded above is kept either way.
    const currentStatus = String(db.get<{ status?: string }>("SELECT status FROM projects WHERE id = ?", [projectId])?.status ?? "") as ProjectRecord["status"];
    if (!qcMayMoveStatus(currentStatus)) return;
    const verdict: "qc_failed" | "qc_passed" = failCount > 0 ? "qc_failed" : "qc_passed";
    if (verdict === currentStatus) return;
    if (verdict === "qc_passed" && currentStatus !== "parsed" && currentStatus !== "qc_failed") return;
    // The document-triggered re-judge: the rows above are refreshed, but a verdict whose only NEW
    // failures are the account / meter number leaves a project past QC where it is.
    if (options.holdStatusOnNewBillOnlyFails && verdict === "qc_failed"
      && currentStatus !== "parsed" && currentStatus !== "qc_failed" && newFailsOutsideBill === 0) return;
    statusWritten = true;
    const nextStatus = verdict;
    const currentStage = failCount > 0 ? "QC failed: human review required" : "QC passed: ready to stage";
    db.run("UPDATE projects SET status = ?, current_stage = ?, stage_detail = ?, updated_at = ? WHERE id = ?", [
      nextStatus,
      currentStage,
      // The enum tracks the same verdict as the prose above it and is derived from the same
      // failCount, so the two can never disagree about what QC decided.
      (failCount > 0 ? "qc_failed" : "qc_passed") satisfies StageDetail,
      nowIso(),
      projectId,
    ]);
    // THE VERDICT'S MOMENT, KEPT. projects.status holds only the latest verdict and qc_results is
    // replaced on every run, so "when did QC pass?" had no answer once the moment passed — and QC
    // reaches a status from doors that write no audit row of their own (a parser update, the
    // workflow view, a human-review edit). One fact per status QC actually moved, the from/to only;
    // touchProjectMetrics reads it for package_complete_at (#48).
    addAuditLog(db, projectId, "system", "qc gate", QC_STATUS_WRITTEN_ACTION, { from: currentStatus, to: nextStatus });
  });

  // EVERY WITHHELD READING HAS AN ITEM THAT OFFERS IT (#413): a pending item QC filed above on the
  // field takes the reader's value into its empty box; a withheld reading nothing else asks about gets
  // an advisory item of its own, and one whose field has since been given a value is closed. After the
  // verdict on purpose (these items never count toward it) and best-effort: it must never break QC.
  try { syncWithheldReadingItems(db, projectId, payload); } catch (err) {
    logger.warn("qc", "withheld-reading items not synced", { projectId, err: err instanceof Error ? err.message : String(err) });
  }

  // THE FEE THIS FILING WILL COST, ASKED AT QC — the same day-the-plan-set-lands
  // moment the document demands above moved to. If the fee table cannot answer for
  // a track this project files, queue background research (a JOB, like
  // code_research — never a synchronous LLM call here) so the fee sheet starts
  // quoting the published schedule instead of the labelled estimate. Fire-and-
  // forget and best-effort: the helper owns every dedupe/backoff/eligibility rule,
  // and research must never break or slow QC itself. Outside the transaction
  // above on purpose — the enqueue is its own write, not part of QC's results.
  try {
    const utility = clean(project.utility) || clean(payload.utility) || "";
    // requiredTracks reads exactly these fields (ahj/city/state for the
    // application profile match, utility for the NEM track, parserSnapshot for
    // MPU scope) — the same derivation the tracks panel and autopilot use, so
    // what research is asked for and what later gets filed cannot disagree.
    const projectLike = {
      id: projectId,
      state: ctx.state,
      ahj: ctx.ahj,
      city: clean(payload.city) || "",
      utility,
      parserSnapshot: payload,
      // The drop QC just stamped (draft 10), so a dropped utility track is not priced either.
      nemTrackExemption: nemTrackStateOf(db, projectId),
    } as unknown as ProjectRecord;
    // THE PER-JOB PROCESS LOOKUP FIRST (permitProcessLookup): an AHJ with no process of its own
    // gets agency / structure / portal / record type / documents / fees looked up, cited, seeded.
    // When it is queued, fee research waits for it — the lookup job re-triggers fee research once it
    // knows WHICH agency charges (the fee researcher, asked about City of Jefferson, read Marion
    // County's $67.25, reported found:false and stored nothing).
    // A NEAR-MISS AHJ NAME IS NOT LOOKED UP OR PRICED WHILE THE QUESTION IS PENDING (it may not
    // exist — "City Of Smonroe" got a lookup and a not-found forms search). Only the NEM side, which
    // the utility answers, is researched meanwhile. The skip reads the RESULTING pending item
    // (ahjNearMissPending — the one answer, shared with the chain's acquire_forms step), never
    // ctx.ahjNearMiss: the predicate keeps firing on a name a person CONFIRMED as-is (the value is
    // unchanged), and keying off it withheld the lookup for the project's whole life (fix round
    // 2026-09-29). The item this run filed is committed — this block is outside the transaction — so
    // it is pending on the firing run and answered on the QC the confirm / edit triggers (humanVerify,
    // updateProject), which is the run that queues the lookup.
    const ahjInQuestion = ahjNearMissPending(db, projectId);
    trackQcBackgroundTrigger((async () => {
      const { ensurePermitProcessLookedUp } = await import("./permitProcessLookup");
      const queued = ahjInQuestion ? false : await ensurePermitProcessLookedUp(db, projectLike as never);
      const tracks = requiredTracks(projectLike);
      await ensureFeeSchedulesResearched(db, projectLike, queued || ahjInQuestion ? tracks.filter((t) => t === "nem") : tracks);
      // THE STATE'S OWN FEE RULES (#663): the first permit job in a state with no surcharge on file
      // queues one lookup for its statute (the quote says "not researched" until one lands).
      if (tracks.some((t) => t !== "nem")) {
        const { ensureStateFeeRulesResearched } = await import("./stateFeeResearch");
        await ensureStateFeeRulesResearched(db, { id: projectId, state: String(projectLike.state ?? "") });
        // WHICH JURISDICTION THE PARCEL IS IN (review-audit draft 09): where the county's parcel service
        // is on file and the address has no fresh answer, one background read of it (government hosts
        // only, cached by address hash). QC is a write path; the gate only reads the cache.
        const { ensureParcelJurisdictionChecked } = await import("./parcelJurisdiction");
        await ensureParcelJurisdictionChecked(db, projectId);
        // RAPID SHUTDOWN FROM THE MAKER'S OWN SHEET (#220): a microinverter job whose package does not
        // say its equipment is listed gets the maker's datasheet attached (kept once per model), or
        // one lookup queued for it.
        const { ensureMakerSpecSheetForProject } = await import("./makerSpecSheets");
        await ensureMakerSpecSheetForProject(db, projectId);
      }
    })().catch(() => null));
  } catch (err) {
    logger.warn("qc", "fee-research trigger failed", { projectId, err: err instanceof Error ? err.message : String(err) });
  }

  // A verdict can complete (or re-time) the client's package — package_complete_at (#48). QC is
  // also what runs when a document lands, so this keeps the stamp current between submissions.
  // Best-effort: a metrics snapshot must never break QC.
  try { touchProjectMetrics(db, projectId); } catch (err) {
    logger.warn("qc", "project metrics refresh failed", { projectId, err: err instanceof Error ? err.message : String(err) });
  }

  return { failCount, warningCount, statusWritten };
}

// Auto-resolve a still-pending review item for a check that now passes. Only
// touches 'pending' rows — an explicit human approve/edit/reject is left alone.
function resolvePendingReviewItem(db: AppDb, projectId: string, fieldName: string): void {
  // Never a withheld reading's own item (#413): that one is not this check's question. QC passing on
  // the field (an alias answered it, or the row is optional) does not answer whether the reader's
  // withheld value is right; withheldReadings.syncWithheldReadingItems closes it once the field holds one.
  db.run(
    "UPDATE human_review_items SET status = 'approved', notes = 'Auto-resolved: QC check passed.', updated_at = ? WHERE project_id = ? AND field_name = ? AND status = 'pending' AND issue_type != ?",
    [nowIso(), projectId, fieldName, PARSE_WITHHELD_ISSUE_TYPE],
  );
}

function ensureReviewItem(
  db: AppDb,
  projectId: string,
  fieldName: string,
  issueType: string,
  parserValue: string,
  notes: string,
  reopenIfResolved = false,
): void {
  // Dedupe against ANY existing item for this field — not just pending ones.
  // If the coordinator already approved/edited/rejected this field, re-running
  // QC must NOT resurrect it as a new pending item (that trapped the submit gate).
  // (The reader's withheld reading reaches this item's box after the verdict, from ONE writer:
  // withheldReadings.syncWithheldReadingItems, #413.)
  const existing = db.get<{ id: string; status: string; issue_type: string }>(
    `SELECT id, status, issue_type FROM human_review_items
     WHERE project_id = ? AND field_name = ?
     LIMIT 1`,
    [projectId, fieldName],
  );
  if (existing) {
    // A WITHHELD READING'S OWN ITEM GIVES WAY TO QC'S (#413). It is advisory and was filed because
    // nothing else asked about the field; now this check does, so the row becomes this check's item
    // (its type, its message, and with them its hold on the gate) and keeps the offer it carries.
    // A dismissed one comes back only for a still-failing blocker, like any other resolved item.
    const adopt = existing.issue_type === PARSE_WITHHELD_ISSUE_TYPE && (existing.status === "pending" || reopenIfResolved);
    // Exception: a BLOCKER that is STILL failing after being approved/edited/rejected
    // means the field is still empty — re-open it so it's fixable again instead of
    // silently trapping progress. (A rejected REQUIRED blocker would otherwise wedge
    // the whole project with no way to enter a value.) Re-opening also refreshes the
    // shown value to whatever is currently on file so a saved-but-still-failing entry
    // isn't blanked. Warnings are never churned — rejecting a warning is a valid skip.
    const reopen = reopenIfResolved && existing.status !== "pending";
    if (adopt) {
      db.run("UPDATE human_review_items SET status = 'pending', issue_type = ?, parser_value = ?, notes = ?, updated_at = ? WHERE id = ?", [issueType, parserValue, notes, nowIso(), existing.id]);
    } else if (reopen) {
      db.run("UPDATE human_review_items SET status = 'pending', parser_value = ?, notes = ?, updated_at = ? WHERE id = ?", [parserValue, notes, nowIso(), existing.id]);
    }
    return;
  }

  const ts = nowIso();
  db.run(
    `INSERT INTO human_review_items
       (id, project_id, issue_type, field_name, parser_value, llm_suggested_value, source_excerpt, status, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id(), projectId, issueType, fieldName, parserValue, "", "", "pending", notes, ts, ts],
  );
}

/**
 * The sheet kinds the job's stored documents show (#581), for the QC package checks: the doc types on
 * file (an upload, or a part the splitter already cut), plus every kind the backend splitter's own page
 * classifier (docSplitter.scorePage, the rule that cuts the package) files a page of the plan-set text
 * as. The extracted text is one line per page (batchImport.extractPdfText). Reads only: nothing is cut
 * or written here. A failed read is no evidence.
 */
function sheetKindsOnFile(db: AppDb, projectId: string, planSetText: string): string[] {
  const kinds = new Set<string>();
  try {
    for (const row of db.query<{ doc_type: string }>("SELECT DISTINCT doc_type FROM project_documents WHERE project_id = ?", [projectId])) {
      if (row.doc_type) kinds.add(String(row.doc_type));
    }
  } catch { /* no documents read */ }
  for (const page of planSetText.split(/\n+/)) {
    if (!page.trim()) continue;
    try { for (const t of scorePage(page).docTypes) kinds.add(t); } catch { /* an unreadable page shows nothing */ }
  }
  return [...kinds];
}
