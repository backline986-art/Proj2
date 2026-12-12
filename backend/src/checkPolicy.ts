import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CodeEdition, CodeFamily, JurisdictionCodeProfile, NecEditionYear, PolicyFindingFacts, PolicyFindingReading, PolicyLane, PolicySeverity, PolicyShadow, PolicyShadowEntry, PolicyVerdict, ReviewerFinding, ReviewerReport } from "../../shared/src/types";
import { NEC_EDITION_REQUIREMENTS } from "./necEditions";
import { codeFamilyOf, editionsInEffect as familyEditionsInEffect } from "./codeFamilies";
import { adoptedEditionTier, policyModelYear, stateCodeSectionsSameAsModel } from "./designCriteria";
import { isPolicyLoweredHold } from "./policyLowered";

// A FINDING HOLDS ONLY WITH A CITE (#510, owner 2026-12-03: "review the plans like the cities do
// against the codes"). One table (backend/data/reference-check-policy.json) says, per check family,
// whether a check may hold at all, what it cites per edition, and which lane it belongs to; one
// function (decideSeverity) turns a finding plus the agency's adopted editions into hold / warn /
// note. The design (rules R0..R10) is the #510 design's section 2.
//
// SLICE S1 MADE ONE RULE LIVE: R2 (a data-gap or knowledge-gap row is a staff to-do, never a plan
// hold) — todoRowFor, read by qc.ts and policyTodos.ts. SLICE S2 MAKES THE WHOLE FUNCTION LIVE on the
// gate's reviewer findings (applyPolicyLive, called by repository.reviewerGateReportFor): each judged
// finding is decided against the agency's adopted editions FAMILY BY FAMILY (policyAgencyFor: each
// family's tier from the layer that supplied it, and its dates), and the rule's own statement of its
// evidence (ReviewerFinding.policyFacts). In S2 the policy only LOWERS: a finding never reads above
// the severity its own rule computed. The hard rules
// (1-6) are outside the table: their modules never import this file (checkPolicy.test pins it), and
// the ids that belong to them are `outside` rows that come back unchanged (R0). An id with no row
// also comes back unchanged (R1): the table can never LOWER a finding it does not know.

export type PolicyKind = "code" | "checklist" | "data-gap" | "knowledge-gap" | "reading-quality" | "advisory" | "by-cause" | "outside";
export type PolicyDefault = PolicySeverity | "n/a";

export interface PolicyCite {
  code?: string;
  family?: string;
  /** Edition year → the section number printed in THAT edition. */
  sections?: Record<string, string>;
  /** Editions whose necEditions cell is null or listed `unconfirmed`: R6 warns on them. */
  unconfirmed?: string[];
  checklist?: string;
  utilityList?: string;
  amendment?: string;
  stateRule?: string;
  adoption?: string;
  prescriptive?: string;
  correction?: string;
  screen?: string;
}

export type PolicyTier = "verified" | "official" | "seeded";

export interface PolicyAgencyRow {
  profileKey: string;
  severity: PolicySeverity;
  tier: PolicyTier;
  requirement?: string;
  pendingVerify?: boolean;
}

export interface PolicyRow {
  id: string;
  aliases: string[];
  idPrefixes: string[];
  kind: PolicyKind;
  lane: PolicyLane;
  defaultSeverity: PolicyDefault;
  cites: PolicyCite[];
  neededBy?: string;
  perAgency?: PolicyAgencyRow[];
  /** The check compares against a local VALUE (pathway width, design criteria, ESS limit, spacing):
   *  R6 needs that value from a verified/official field. An edition name never adopts a value, and a
   *  model-code default never holds. */
  requiresLocalValue?: boolean;
}

export interface PolicyTable {
  rowVersion: string;
  rows: PolicyRow[];
}

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
export function policyTablePath(): string {
  return path.resolve(moduleDir, "..", "data", "reference-check-policy.json");
}

const EMPTY: PolicyTable = { rowVersion: "none", rows: [] };
let cache: { file: string; table: PolicyTable } | null = null;

/** The shipped table, read once per file. A missing or broken file is NO rows: every id is then
 *  unmapped and comes back unchanged (R1), so a bad deploy can never lower a finding. */
export function loadPolicyTable(file = policyTablePath()): PolicyTable {
  if (cache?.file === file) return cache.table;
  let table = EMPTY;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { rowVersion?: unknown; rows?: unknown };
    if (Array.isArray(raw.rows) && typeof raw.rowVersion === "string") table = { rowVersion: raw.rowVersion, rows: raw.rows as PolicyRow[] };
  } catch { /* no table */ }
  cache = { file, table };
  return table;
}

function prefixMatches(prefix: string, id: string): boolean {
  if (!prefix.includes("*")) return id.startsWith(prefix);
  const re = new RegExp(`^${prefix.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\-]/g, "\\$&")).join("[^.]+")}$`);
  return re.test(id);
}

/** The row for a check id: an exact id or alias always wins; then the longest matching prefix.
 *  `policyRow` is the stamp an emitter puts on a finding whose id is data (a screen's ruleId, a
 *  historical cause signature): it names the row directly. null = unmapped. */
export function resolvePolicyRow(checkId: string, table: PolicyTable = loadPolicyTable(), policyRow?: string): PolicyRow | null {
  if (policyRow) {
    const stamped = table.rows.find((r) => r.id === policyRow);
    if (stamped) return stamped;
  }
  const exact = table.rows.find((r) => r.id === checkId || r.aliases.includes(checkId));
  if (exact) return exact;
  let best: { row: PolicyRow; len: number } | null = null;
  for (const row of table.rows) {
    for (const p of row.idPrefixes) {
      if (prefixMatches(p, checkId) && (!best || p.length > best.len)) best = { row, len: p.length };
    }
  }
  return best?.row ?? null;
}

// ── S1: the staff to-do lane (R2 live) ────────────────────────────────────────────────────────────

/** #510 S1, R2 LIVE: the to-do row of a check id — its `data-gap` or `knowledge-gap` row — or null.
 *  Only this lowering is live in S1 (a Keelix data or knowledge gap is never a plan-review hold);
 *  every other row keeps its live severity until S2. */
export function todoRowFor(checkId: string, table: PolicyTable = loadPolicyTable(), policyRow?: string): PolicyRow | null {
  const row = resolvePolicyRow(checkId, table, policyRow);
  return row && (row.kind === "data-gap" || row.kind === "knowledge-gap") ? row : null;
}

/** The one project field a data-gap row is about (its single `hri.<field>` alias), or null. */
export function rowField(row: Pick<PolicyRow, "aliases">): string | null {
  const fields = row.aliases.filter((a) => a.startsWith("hri.")).map((a) => a.slice(4));
  return fields.length === 1 ? fields[0] : null;
}

const NEEDED_BY = new Set(["all", "nem", "permit", "building", "electrical", "electrical+nem"]);
export type PolicyNeededBy = "all" | "nem" | "permit" | "building" | "electrical" | "electrical+nem";

/** The filings whose form needs this row's input (gateScope vocabulary), or undefined when the row is
 *  not a form input. An unknown word is not a form input: listed for staff, never a Stage refusal. */
export function rowNeededBy(row: Pick<PolicyRow, "neededBy" | "kind">): PolicyNeededBy | undefined {
  return row.kind === "data-gap" && row.neededBy && NEEDED_BY.has(row.neededBy) ? row.neededBy as PolicyNeededBy : undefined;
}

// ── Table checks (the design's build assertions, run by checkPolicy.test) ────────────────────────

/** Ids that MUST be outside rows: the owner-held stamped-engineering hold (#640), the hard-rule and
 *  Stage-precondition doors. A table that maps any of them to a lowerable row is refused. */
export const REQUIRED_OUTSIDE_IDS = [
  "city.struct.stamped-engineering-missing", "city.struct.tile-stamped-engineering-missing",
  "project-class", "reviewer.jurisdiction.parcel", "eligibility.limit", "permit-path", "plan-set-absent",
  "go-live.final-submit", "final-submit", "ops.correction_reopen",
] as const;

/** Edition years every hold-capable code cite must print, per code (the design's vocabulary). */
export const REQUIRED_EDITIONS: Readonly<Record<string, readonly string[]>> = {
  NEC: ["2017", "2020", "2023"], IRC: ["2018", "2021", "2024"], IFC: ["2018", "2021", "2024"],
};

/** Rows whose NEC numbers ARE necEditions cells: the table may not drift from the one NEC source. */
export const NEC_CELL_OF_ROW: Readonly<Record<string, (r: (typeof NEC_EDITION_REQUIREMENTS)[NecEditionYear]) => { cell: string | null; path: string }>> = {
  "city.elec.sizing-busbar-120": (r) => ({ cell: r.interconnection.busbar120, path: "interconnection.busbar120" }),
  "city.elec.supply-side-detail-missing": (r) => ({ cell: r.interconnection.supplySide, path: "interconnection.supplySide" }),
  "city.elec.load-side-calc-missing": (r) => ({ cell: r.interconnection.loadSide, path: "interconnection.loadSide" }),
  "city.elec.labels-edition-missing": (r) => ({ cell: r.labels.rapidShutdown, path: "labels.rapidShutdown" }),
};

const HOLD_KINDS = new Set<PolicyKind>(["code", "checklist"]);

/** Everything wrong with a table; [] = it may ship. */
export function policyTableProblems(table: PolicyTable): string[] {
  const problems: string[] = [];
  const seen = new Map<string, string>();
  for (const row of table.rows) {
    for (const id of [row.id, ...row.aliases]) {
      const prior = seen.get(id);
      if (prior) problems.push(`${id}: on both ${prior} and ${row.id}`);
      seen.set(id, row.id);
    }
    const holdCapable = row.defaultSeverity === "hold" || (row.perAgency ?? []).some((p) => p.severity === "hold");
    if (holdCapable) {
      if (!HOLD_KINDS.has(row.kind)) problems.push(`${row.id}: hold-capable but kind ${row.kind}`);
      if (row.cites.length === 0) problems.push(`${row.id}: hold-capable with no cite`);
      for (const c of row.cites) {
        if (!c.code || !c.sections) continue;
        for (const year of REQUIRED_EDITIONS[c.code] ?? []) {
          if (!c.sections[year]) problems.push(`${row.id}: ${c.code} cite has no ${year} entry`);
        }
      }
    }
    if (row.kind === "outside" && (row.perAgency ?? []).length) problems.push(`${row.id}: a per-agency row targets an outside row`);
    for (const p of row.perAgency ?? []) {
      if (!p.profileKey || !String(p.requirement ?? "").trim()) problems.push(`${row.id}: per-agency row without a key or requirement`);
      if (p.tier === "seeded" && !p.pendingVerify) problems.push(`${row.id}: seeded per-agency row not marked pending verify`);
      if (!row.cites.some((c) => c.sections)) problems.push(`${row.id}: per-agency hold on a row with no code cite`);
    }
    const necOf = NEC_CELL_OF_ROW[row.id];
    const nec = row.cites.find((c) => c.code === "NEC");
    if (necOf && nec?.sections) {
      for (const [y, req] of Object.entries(NEC_EDITION_REQUIREMENTS)) {
        const printed = nec.sections[y];
        if (!printed) continue;
        const { cell, path: cellPath } = necOf(req);
        const unconfirmed = cell == null || (req.unconfirmed ?? []).includes(cellPath);
        if (cell != null && printed !== cell) problems.push(`${row.id}: NEC ${y} prints ${printed}, necEditions has ${cell}`);
        if (unconfirmed && !(nec.unconfirmed ?? []).includes(y)) problems.push(`${row.id}: NEC ${y} cell is null or unconfirmed in necEditions but the cite does not mark it`);
        if (!unconfirmed && (nec.unconfirmed ?? []).includes(y)) problems.push(`${row.id}: NEC ${y} marked unconfirmed but necEditions confirms ${cell}`);
      }
    }
  }
  for (const id of REQUIRED_OUTSIDE_IDS) {
    const row = resolvePolicyRow(id, table);
    if (row?.kind !== "outside") problems.push(`${id}: must be an outside row`);
  }
  return problems;
}

// ── decideSeverity ─────────────────────────────────────────────────────────────────────────────

/** One reader's take on the finding. `agrees` = this reader supports the finding as stated. */
export type PolicyReading = PolicyFindingReading;

export interface PolicyFindingInput {
  checkId: string;
  policyRow?: string;
  /** by-cause rows (historical): the check id of the cause the finding was learned from. */
  causeCheckId?: string;
  outcome: "violated" | "absent" | "unclear" | "passed";
  readings: PolicyReading[];
  /** Value checks (#510 S2): each input with its readers. R9 then counts readers PER INPUT: a bus
   *  rating read twice beside a main breaker read once is not two readers for the calculation. */
  inputs?: PolicyFindingFacts["inputs"];
  /** The rule's own certainty bar for this row was met (rows whose bar is one unambiguous document
   *  statement, not two readers: design criteria, ESS, amendments, the code basis). */
  ruleCertain?: boolean;
  /** Pages of the plan set no reader got through; an absence is never certain while any remain. */
  unreadPages?: number;
  /** What the rule computed itself. Returned unchanged by R0 / R1. */
  ownSeverity: PolicySeverity;
}

/** One adopted edition of one family, as the agency's profile records it. */
export interface PolicyEditionInEffect {
  family: string;
  /** The MODEL-code year whose section numbers this edition prints (a state code: its base's year).
   *  "" = not known (a state code with no recorded base): every cite reads "not mapped". */
  year: string;
  tier: PolicyTier;
  effectiveDate?: string | null;
  /** The NEXT edition's mandatory date: once recorded and passed, this edition is no longer in effect. */
  successorMandatoryDate?: string | null;
  /** The code as the agency adopted it ("ORSC", "OESC", "NEC") and its own edition, for wording. */
  code?: string;
  edition?: string;
  /** Known to have taken effect on or before the judging day without a date of its own: the previous
   *  edition still allowed during a recorded phase-in, or the one in effect until a dated successor. */
  dated?: boolean;
  /** The only edition of its family on file (distinct model years). With a person's verify, an
   *  undated only edition may hold (design R6's one exception). */
  onlyEditionOnFile?: boolean;
  /** A state code's sections known to carry the model code's number: "all", or the listed ones
   *  (designCriteria.RESIDENTIAL_SECTIONS_SAME_AS_IRC). Absent on a model code (its own numbers). */
  mappedSections?: "all" | string[];
}

export interface PolicyAgencyInput {
  profileKey: string;
  editions: PolicyEditionInEffect[];
  /** The tier of the agency's own list item this check reads (checklist rows). */
  checklistTier?: PolicyTier | null;
  /** Utility items: requirementMayBlock's answer (an input beside the tier, never alone). */
  requirementMayBlock?: boolean;
  /** Tier of the local VALUE a non-NEC cite needs (pathway width, spacing limit, amendment, state rule). */
  valueTier?: PolicyTier | "model" | null;
  /** ISO date: the earliest permit filedAt, else today (#535). */
  judgingDay: string;
}

export interface PolicyDecision {
  severity: PolicySeverity;
  lane: PolicyLane;
  rule: string;
  reason: string;
  rowId: string | null;
}

const trusted = (t: PolicyTier | "model" | null | undefined): boolean => t === "verified" || t === "official";

/** Editions of a family that are in effect on the judging day: started (or undated) and not yet
 *  displaced by a successor whose mandatory date is recorded and passed (#512: an older edition stays
 *  in effect through a phase-in, and while its cutoff is unknown). */
function editionsInEffect(agency: PolicyAgencyInput, family: string): PolicyEditionInEffect[] {
  return agency.editions.filter((e) => e.family === family
    && !(e.effectiveDate && e.effectiveDate > agency.judgingDay)
    && !(e.successorMandatoryDate && e.successorMandatoryDate <= agency.judgingDay));
}

/** How an edition is named in a reason: the agency's own code where it is a state code
 *  ("ORSC 2023 (IRC 2021)"), else the cite's code and year ("NEC 2020"). */
function editionName(cite: PolicyCite, e: PolicyEditionInEffect): string {
  const own = e.code && e.code.toUpperCase() !== String(cite.code ?? "").toUpperCase() ? `${e.code} ${e.edition ?? ""}`.trim() : "";
  return own ? `${own}${e.year ? ` (${cite.code} ${e.year})` : ""}` : `${cite.code} ${e.year || e.edition || "?"}`;
}

/** R6 for a code cite: null when every edition in effect carries it, else why not. */
function codeCiteGap(cite: PolicyCite, agency: PolicyAgencyInput): string | null {
  const family = cite.family ?? "";
  const inEffect = editionsInEffect(agency, family);
  if (inEffect.length === 0) return `no ${family} edition on file for this agency`;
  const onlyOne = inEffect.some((e) => e.onlyEditionOnFile !== undefined)
    ? inEffect.length === 1 && inEffect[0].onlyEditionOnFile === true
    : agency.editions.filter((e) => e.family === family).length === 1;
  for (const e of inEffect) {
    const name = editionName(cite, e);
    if (!trusted(e.tier)) return `${name} is ${e.tier}, not verified or official`;
    if (!e.effectiveDate && !e.dated && !(onlyOne && e.tier === "verified")) return `${name} has no recorded effective date`;
    const section = e.year ? cite.sections?.[e.year] : undefined;
    if (!section) return `cite not mapped for ${name}`;
    if ((cite.unconfirmed ?? []).includes(e.year)) return `cite not confirmed for ${name} (${section})`;
    // A state code prints the model code's number only where that is known to be its own number.
    const mapped = e.mappedSections === undefined || e.mappedSections === "all" || e.mappedSections.includes(section);
    if (!mapped) return `cite not mapped for ${name}: ${cite.code} ${section} has no known ${e.code} number`;
  }
  return null;
}

/** The cite a hold rests on, edition by edition in effect ("NEC 2020 705.12(B)(3)(2)"); "" when the
 *  row has no section cite or the agency has none of its families on file. */
export function holdCiteFor(row: PolicyRow, agency: PolicyAgencyInput): string {
  const parts: string[] = [];
  for (const cite of row.cites.filter((c) => c.sections)) {
    for (const e of editionsInEffect(agency, cite.family ?? "")) {
      const section = e.year ? cite.sections?.[e.year] : undefined;
      if (section) parts.push(`${editionName(cite, e)} ${section}`);
    }
  }
  return [...new Set(parts)].join("; ");
}

/** R6 over a row's cites. Code cites whose family the agency has on file must all pass, and at least
 *  one must exist; any other cite kind needs a verified/official local value or list item. */
function citeGap(row: PolicyRow, agency: PolicyAgencyInput): string | null {
  if (row.kind === "checklist") {
    if (!trusted(agency.checklistTier ?? null)) return "the agency's list item is not verified or official";
    if (row.cites.some((c) => c.utilityList) && agency.requirementMayBlock !== true) return "the utility item does not pass requirementMayBlock";
    return null;
  }
  const codeCites = row.cites.filter((c) => c.sections);
  const valueCites = row.cites.filter((c) => !c.sections);
  if (codeCites.length === 0 && valueCites.length === 0) return "the row has no cite";
  if ((valueCites.length > 0 || row.requiresLocalValue) && !trusted(agency.valueTier ?? null)) return "the required local value is not from a verified or official source";
  if (codeCites.length === 0) return null;
  const onFile = codeCites.filter((c) => agency.editions.some((e) => e.family === c.family));
  if (onFile.length === 0) return codeCiteGap(codeCites[0], agency);
  for (const c of onFile) {
    const gap = codeCiteGap(c, agency);
    if (gap) return gap;
  }
  return null;
}

const DOCUMENT_READERS = new Set<PolicyReading["reader"]>(["text", "sheet", "vision"]);

/**
 * THE SEVERITY FUNCTION (#510 design, section 2). The first rule that matches decides.
 * Pure: reads only its arguments and the table passed in.
 */
export function decideSeverity(finding: PolicyFindingInput, agency: PolicyAgencyInput, table: PolicyTable = loadPolicyTable()): PolicyDecision {
  const own = finding.ownSeverity;
  let row = resolvePolicyRow(finding.checkId, table, finding.policyRow);
  // R0: hard-rule and owner-held ids sit outside the table and keep their own severity.
  if (row?.kind === "outside") return { severity: own, lane: "outside", rule: "R0", reason: "outside the table", rowId: row.id };
  // R1: no row → unchanged, never lowered.
  if (!row) return { severity: own, lane: "plan", rule: "R1", reason: "unmapped check", rowId: null };
  // R1b: by-cause rows decide with the cause's row; no mapped cause → warn.
  if (row.kind === "by-cause") {
    const cause = finding.causeCheckId ? resolvePolicyRow(finding.causeCheckId, table) : null;
    if (!cause || cause.kind === "by-cause") return { severity: "warn", lane: "plan", rule: "R1b", reason: "no mapped cause", rowId: row.id };
    if (cause.kind === "outside") return { severity: own, lane: "outside", rule: "R0", reason: "cause is outside the table", rowId: cause.id };
    row = cause;
  }
  const dflt: PolicySeverity = row.defaultSeverity === "n/a" ? own : row.defaultSeverity;
  // R2: Keelix's own data and knowledge gaps are staff to-dos, never plan holds.
  if (row.kind === "data-gap" || row.kind === "knowledge-gap") return { severity: "note", lane: "todo", rule: "R2", reason: `${row.kind}: staff to-do`, rowId: row.id };
  // R3: reading-quality and advisory rows keep their default.
  if (row.kind === "reading-quality" || row.kind === "advisory") return { severity: dflt, lane: row.lane, rule: "R3", reason: row.kind, rowId: row.id };
  const override = (row.perAgency ?? []).find((p) => p.profileKey === agency.profileKey && trusted(p.tier) && !p.pendingVerify);
  // R4: an exact-key, verified/official per-agency row that lowers.
  const rank: Record<PolicySeverity, number> = { note: 0, warn: 1, hold: 2 };
  if (override && rank[override.severity] < rank[dflt]) return { severity: override.severity, lane: row.lane, rule: "R4", reason: "per-agency row", rowId: row.id };
  const raised = override?.severity === "hold";
  // R5: not hold-eligible and nothing raises it.
  if (dflt !== "hold" && !raised) return { severity: dflt, lane: row.lane, rule: "R5", reason: "not hold-eligible", rowId: row.id };
  // R6: cite.
  const gap = citeGap(row, agency);
  if (gap) return { severity: "warn", lane: row.lane, rule: "R6", reason: `would hold once settled: ${gap}`, rowId: row.id };
  // R7: evidence from the documents themselves.
  if (finding.outcome !== "violated" && finding.outcome !== "absent") return { severity: "warn", lane: row.lane, rule: "R7", reason: `outcome ${finding.outcome}`, rowId: row.id };
  const docReaders = finding.readings.filter((r) => DOCUMENT_READERS.has(r.reader) && r.agrees);
  if (docReaders.length === 0) return { severity: "warn", lane: row.lane, rule: "R7", reason: "read, please confirm: no document-stated evidence", rowId: row.id };
  // R9: certainty (R8, the phase-in, is inside R6: every edition in effect must carry the cite).
  if (finding.readings.some((r) => !r.agrees)) return { severity: "warn", lane: row.lane, rule: "R9", reason: "a reading contradicts the finding", rowId: row.id };
  if (finding.outcome === "absent") {
    const text = finding.readings.some((r) => r.reader === "text" && r.agrees);
    const vision = finding.readings.some((r) => r.reader === "vision" && r.agrees && r.checked && r.confidence === "high");
    if (!text || !vision || (finding.unreadPages ?? 1) !== 0) return { severity: "warn", lane: row.lane, rule: "R9", reason: "absence not confirmed by text and vision with every page read", rowId: row.id };
  } else if (finding.inputs?.length) {
    // #510 S2: PER INPUT. Every value the arithmetic used needs two independent agreeing readers, and
    // no sheet may state a different value for it.
    for (const input of finding.inputs) {
      if (input.conflict) return { severity: "warn", lane: row.lane, rule: "R9", reason: `a sheet states a different value for ${input.key}`, rowId: row.id };
      const readers = new Set(input.readers.filter((r) => r !== "withheld" && r !== "slot"));
      if (readers.size < 2) return { severity: "warn", lane: row.lane, rule: "R9", reason: `fewer than two independent readers agree on ${input.key}`, rowId: row.id };
    }
  } else if (!finding.ruleCertain) {
    const readers = new Set(finding.readings.filter((r) => r.agrees && r.reader !== "withheld" && r.reader !== "slot").map((r) => r.reader));
    if (readers.size < 2) return { severity: "warn", lane: row.lane, rule: "R9", reason: "fewer than two independent readers agree", rowId: row.id };
  }
  // R10.
  return { severity: "hold", lane: row.lane, rule: "R10", reason: "cited, document-stated and certain", rowId: row.id };
}

// ── S2: the agency's editions, family by family ─────────────────────────────────────────────────

/** An edition's OWN year ("2023" of ORSC 2023), for ordering a family's rows; 0 when none. */
const ownEditionYear = (v: unknown): number => Number(String(v ?? "").match(/\b(?:19|20)\d{2}\b/)?.[0] ?? 0);

/**
 * THE ONE EDITION RESOLVER (#510 S2) the live policy reads: every edition of every family on the
 * agency's code profile that is in effect on the judging day, each with the tier of the LAYER that
 * supplied it (designCriteria.adoptedEditionTier — never the merged row confidence) and its dates.
 * Which editions are in effect is codeFamilies.editionsInEffect's answer, the same one the code-basis
 * check reads (#512 / #535), WIDENED by R8 below: an older edition counts while its successor's
 * mandatory date is not recorded or has not passed (a phase-in, or an end not on file), and a newer
 * edition not yet effective does not count.
 *
 * - An undated edition carries no effectiveDate: R6 warns on it unless it is its family's only
 *   edition on file and person-verified (design R6's one exception; an undated newer edition beside
 *   an older one never holds — critique 11).
 * - An OFFICIAL edition's date counts only when an official citation backs that date too (S6 lands
 *   them): an adoption page read before the edition took effect must not carry a hold.
 * - The section year is the MODEL code's (designCriteria.policyModelYear): a state code prints its
 *   base's numbers only where they are known to be its own (stateCodeSectionsSameAsModel).
 */
export function policyEditionsFor(profile: JurisdictionCodeProfile | null | undefined, judgingDay: string): PolicyEditionInEffect[] {
  if (!profile?.adoptedCodes?.length) return [];
  const out: PolicyEditionInEffect[] = [];
  const byFamily = new Map<CodeFamily, CodeEdition[]>();
  for (const e of profile.adoptedCodes) {
    const fam = codeFamilyOf(e);
    if (fam && String(e.edition || "").trim()) byFamily.set(fam, [...(byFamily.get(fam) ?? []), e]);
  }
  for (const [family, entries] of byFamily) {
    const window = familyEditionsInEffect(entries, family, judgingDay);
    const years = new Set(entries.map((e) => policyModelYear(e) || `${e.code} ${e.edition}`));
    const current = entries.find((e) => window.allowed.some((a) => a.role === "current" && a.code === e.code && a.edition === e.edition));
    for (const a of window.allowed) {
      const own = entries.find((e) => e.code === a.code && String(e.edition).trim() === String(a.edition).trim());
      // A previous edition recorded only as the current entry's previousEdition: the current entry's
      // layer, and its base unknown unless it is a model code.
      // An official read of the current entry never vouches for an edition it does not name.
      const entry: CodeEdition = own ?? { ...(current ?? entries[0]), code: a.code, edition: a.edition, basedOn: undefined, title: undefined, effectiveDate: undefined, mandatoryDate: undefined, officialSource: undefined };
      const tier = adoptedEditionTier(profile, entry, family);
      // S6: an official edition's date counts only when an official citation on its own row names that day.
      const officialDate = tier !== "official" || Boolean(entry.officialSource?.effectiveDate);
      const effective = a.role === "current" && officialDate ? String(entry.effectiveDate ?? "").slice(0, 10) : "";
      const mapped = stateCodeSectionsSameAsModel(entry, family);
      out.push({
        family, year: policyModelYear(entry), tier, code: entry.code, edition: String(entry.edition),
        effectiveDate: /^\d{4}-\d{2}-\d{2}$/.test(effective) && effective <= judgingDay ? effective : null,
        // The previous edition is in effect by the window's own answer (it precedes a dated successor).
        dated: a.role === "previous",
        onlyEditionOnFile: years.size === 1,
        ...(mapped !== undefined ? { mappedSections: mapped } : {}),
      });
    }
    // R8 (#512): AN OLDER EDITION STAYS IN EFFECT UNTIL ITS SUCCESSOR'S MANDATORY DATE IS RECORDED AND
    // HAS PASSED. The window above answers "in_effect" with the current edition alone when the current
    // edition carries no mandatory date (sunset "not_recorded"): the code-basis rule reads that as "end
    // unknown, warn", and so must the policy. Walk back from the current edition: while the newer
    // edition's mandatory date is not recorded-and-passed, the edition it replaces (its own
    // previousEdition, else the next older row of the family by its OWN edition year — never an undated
    // row by its missing date, critique 11) is in effect too, with no date of its own. Each must then
    // carry the cite (R6), so a cite its edition lacks (NEC 2014 has no Art. 706) warns "cite not mapped".
    // A recorded phase-in whose previous edition is not on file at all adds an edition of unknown year:
    // which numbers it prints is unknown, so nothing holds on it.
    if (current) {
      const included = new Set(out.filter((e) => e.family === family).map((e) => `${e.code}|${String(e.edition).trim()}`));
      const visited = new Set<CodeEdition>();
      let link: CodeEdition | undefined = current;
      while (link && !visited.has(link)) {
        visited.add(link);
        const newer: CodeEdition = link;
        const mandatory = /^\d{4}-\d{2}-\d{2}/.test(String(newer.mandatoryDate ?? "")) ? String(newer.mandatoryDate).slice(0, 10) : "";
        if (mandatory && mandatory <= judgingDay) break;
        const newerYear = ownEditionYear(newer.edition);
        const named = String(newer.previousEdition ?? "").trim();
        const older = named
          ? entries.find((o) => o.code === newer.code && String(o.edition).trim() === named)
          : entries.filter((o) => o !== newer && ownEditionYear(o.edition) > 0 && ownEditionYear(o.edition) < newerYear)
            .sort((a, b) => ownEditionYear(b.edition) - ownEditionYear(a.edition))[0];
        if (!older && !named) {
          if (newer === current && mandatory && window.status === "phase_in" && !window.allowed.some((a) => a.role === "previous")) {
            out.push({ family, year: "", tier: adoptedEditionTier(profile, { ...current, officialSource: undefined }, family), code: current.code, edition: "previous edition (not on file)", effectiveDate: null, dated: true, onlyEditionOnFile: false });
          }
          break;
        }
        const prevEntry: CodeEdition = older ?? { ...newer, edition: named, previousEdition: undefined, basedOn: undefined, title: undefined, effectiveDate: undefined, mandatoryDate: undefined, officialSource: undefined };
        const key = `${prevEntry.code}|${String(prevEntry.edition).trim()}`;
        if (!included.has(key)) {
          included.add(key);
          const mapped = stateCodeSectionsSameAsModel(prevEntry, family);
          out.push({
            family, year: policyModelYear(prevEntry), tier: adoptedEditionTier(profile, prevEntry, family), code: prevEntry.code, edition: String(prevEntry.edition),
            effectiveDate: null, dated: true, onlyEditionOnFile: false, ...(mapped !== undefined ? { mappedSections: mapped } : {}),
          });
        }
        link = older;
      }
    }
    // AN UNDATED NEWER EDITION (critique 11): the window above reads the dated entries first, so an
    // undated entry beside a dated older one is ignored there, and a hold would print the older
    // edition's number while the newer one may already be in effect. It counts as in effect here,
    // with no date, so R6 warns ("no recorded effective date") until its date is recorded.
    const inWindow = new Set([...window.allowed.map((a) => `${a.code}|${String(a.edition).trim()}`), ...out.filter((e) => e.family === family).map((e) => `${e.code}|${String(e.edition).trim()}`)]);
    const newest = Math.max(0, ...out.filter((e) => e.family === family).map((e) => Number(e.year) || 0));
    for (const e of entries) {
      if (inWindow.has(`${e.code}|${String(e.edition).trim()}`) || String(e.effectiveDate ?? "").trim()) continue;
      const year = policyModelYear(e);
      if (!year || Number(year) <= newest) continue;
      const mapped = stateCodeSectionsSameAsModel(e, family);
      out.push({
        family, year, tier: adoptedEditionTier(profile, e, family), code: e.code, edition: String(e.edition),
        effectiveDate: null, dated: false, onlyEditionOnFile: false, ...(mapped !== undefined ? { mappedSections: mapped } : {}),
      });
    }
  }
  return out;
}

/** The judging day (#535 / #512): the earliest permit filing date, else today. */
export function policyJudgingDay(filedAt: string | null | undefined): string {
  return /^\d{4}-\d{2}-\d{2}/.test(String(filedAt ?? "")) ? String(filedAt).slice(0, 10) : new Date().toISOString().slice(0, 10);
}

// #510 S2 TEST SEAM (repository re-exports it): a suite that pins a mechanism built ON TOP of a rule
// blocker (the vision relax, an override, a learned historical blocker's evidence) may set the live
// policy aside. Off is the STRICT direction (S2 only ever lowers); it refuses unless the process opted in.
// A suite that pins a REAL server process sets it aside through the environment, under the same opt-in.
let policyLive = !(process.env.AUTOPILOT_TEST_SEAMS === "1" && process.env.CHECK_POLICY_LIVE === "0");
export function setCheckPolicyLiveForTests(on: boolean): void {
  if (process.env.AUTOPILOT_TEST_SEAMS !== "1") throw new Error("setCheckPolicyLiveForTests needs AUTOPILOT_TEST_SEAMS=1 — it is a test seam only.");
  policyLive = on;
}
export function checkPolicyLiveNow(): boolean { return policyLive; }

// ── S2: the function, live on the gate's findings ──────────────────────────────────────────────

const TO_LIVE: Record<PolicySeverity, "blocker" | "warning" | "callout"> = { hold: "blocker", warn: "warning", note: "callout" };
const RANK: Record<PolicySeverity, number> = { note: 0, warn: 1, hold: 2 };

/** The verdict for one finding from its own facts (ReviewerFinding.policyFacts) and the agency. A
 *  finding that states nothing has outcome "unclear" and no readings: it can never hold (R7). */
export function decideFinding(f: ReviewerFinding, own: PolicySeverity, agency: PolicyAgencyInput, table: PolicyTable = loadPolicyTable()): PolicyDecision {
  const facts = f.policyFacts;
  const agencyFor: PolicyAgencyInput = {
    ...agency,
    ...(facts?.checklistTier !== undefined ? { checklistTier: facts.checklistTier } : {}),
    ...(facts?.requirementMayBlock !== undefined ? { requirementMayBlock: facts.requirementMayBlock } : {}),
    ...(facts?.valueTier !== undefined ? { valueTier: facts.valueTier } : {}),
  };
  return decideSeverity({
    checkId: f.id, policyRow: facts?.policyRow, causeCheckId: facts?.causeCheckId,
    outcome: facts?.outcome ?? "unclear", readings: facts?.readings ?? [], inputs: facts?.inputs,
    ruleCertain: facts?.ruleCertain, unreadPages: facts?.unreadPages, ownSeverity: own,
  }, agencyFor, table);
}

/**
 * #510 S2, THE FUNCTION LIVE: every judged finding of the gate report is decided by decideSeverity,
 * and its severity becomes the LOWER of that verdict and its own rule's (S2 never raises: a rule that
 * computed a warning keeps it until it reports outcome and readings the policy can hold on). A
 * lowered finding keeps its own severity in `policyFrom`, stays visible, and carries `policy`: the
 * row, the table version, the rule that decided and why, and the cite it holds (or would hold) under.
 *
 * A row whose certainty work is still pending (`certaintyToday: false`: absence checks, document
 * slots, utility items, the seal reads) warns at most until that work lands (S5), whatever facts its
 * finding states.
 *
 * Findings S1 already moved to the to-do lane (policyFrom set) and check records are left alone.
 * Mutates the findings in place; returns how many it lowered.
 */
export function applyPolicyLive(findings: ReviewerFinding[], agency: PolicyAgencyInput, table: PolicyTable = loadPolicyTable()): number {
  let lowered = 0;
  for (const f of findings) {
    if (f.checkOutcome || f.severity === "pass" || f.policyFrom) continue;
    const own = ownPolicySeverity(f);
    if (!own) continue;
    const d = decideFinding(f, own, agency, table);
    let severity = d.severity;
    const row = d.rowId ? table.rows.find((r) => r.id === d.rowId) as (PolicyRow & { certaintyToday?: boolean }) | undefined : undefined;
    let rule = d.rule;
    let reason = d.reason;
    if (severity === "hold" && row && row.kind !== "outside" && row.certaintyToday === false) {
      severity = "warn"; rule = "R9"; reason = "certainty work pending for this row (warns until it lands)";
    }
    if (RANK[severity] > RANK[own]) { severity = own; reason = `${reason} (S2 never raises above the rule's own severity)`; }
    const holdCite = row ? holdCiteFor(row, agency) : "";
    const verdict: PolicyVerdict = { rowId: d.rowId, rowVersion: table.rowVersion, severity, rule, reason, ...(holdCite && (severity === "hold" || rule === "R6") ? { holdCite } : {}) };
    f.policy = verdict;
    if (RANK[severity] < RANK[own] && f.severity === TO_LIVE[own] && (f.severity === "blocker" || f.severity === "warning")) {
      f.policyFrom = f.severity;
      f.severity = TO_LIVE[severity];
      lowered += 1;
    }
  }
  return lowered;
}

/** The findings the S2 policy lowered from a blocker (a hold the rule computed, read as less). The approval records them; a run whose gate lowers one
 *  the approval did not see lowered stops at review (design 2b). */
export function policyLoweredBlockers(findings: ReviewerFinding[]): ReviewerFinding[] {
  // Only what THIS function lowered (it sets `policy`): an S1 to-do lowering has its own stop, the
  // approval's ticks, and a to-do appearing after the click was never shown to the approver as a blocker.
  return findings.filter(isPolicyLoweredHold);
}

// ── Shadow (S0) ────────────────────────────────────────────────────────────────────────────────

const FROM_LIVE: Record<"blocker" | "warning" | "callout", PolicySeverity> = { blocker: "hold", warning: "warn", callout: "note" };

/** The severity the RULE computed, before a cached vision verdict or a named person's override
 *  relaxed it (both sit on top of the policy, design section 2). null = a pass or check record. */
export function ownPolicySeverity(f: ReviewerFinding): PolicySeverity | null {
  if (f.checkOutcome || f.severity === "pass") return null;
  const before = f.policyFrom ?? f.overriddenFrom ?? f.visionRelaxedFrom ?? f.severity;
  return FROM_LIVE[before as keyof typeof FROM_LIVE] ?? null;
}

/** What the finding's own evidence says, as readings. Conservative: an evidence row with no
 *  document behind it (a parser field, a rule-engine figure) is never a document reading. */
export function readingsOf(f: ReviewerFinding): { outcome: PolicyFindingInput["outcome"]; readings: PolicyReading[] } {
  const ev = f.evidenceFound ?? [];
  const readings: PolicyReading[] = [];
  for (const e of ev) {
    if (e.verifier === "vision") readings.push({ reader: "vision", agrees: true, checked: true, confidence: e.confidence });
    else if (e.kind === "source_excerpt" || e.kind === "absence_check") readings.push({ reader: "text", agrees: true });
    else if (e.kind === "field_value") readings.push({ reader: "parser", agrees: true });
  }
  const v = f.visionVerification;
  if (v?.checked) readings.push({ reader: "vision", agrees: !f.visionRelaxedFrom, checked: true, confidence: v.confidence });
  const outcome = ev.some((e) => e.kind === "absence_check") ? "absent" : ev.length ? "violated" : "unclear";
  return { outcome, readings };
}

/**
 * S0 SHADOW: run every judged finding through decideSeverity and record where it differs from the
 * live gate. Writes nothing and changes nothing on the report's findings. The agency input carries no
 * edition tiers yet (per-family provenance is S2), so every hold-eligible row warns under R6 here:
 * an unknown tier counts as seeded.
 */
export function policyShadowFor(report: Pick<ReviewerReport, "findings">, agency: PolicyAgencyInput, table: PolicyTable = loadPolicyTable()): PolicyShadow {
  const disagreements: PolicyShadowEntry[] = [];
  const unmapped: string[] = [];
  let judged = 0;
  for (const f of report.findings) {
    const live = ownPolicySeverity(f);
    if (!live) continue;
    judged += 1;
    // Since S2: the rule's own facts (policyFacts), the same input the live policy decides on.
    const d = decideFinding(f, live, agency, table);
    if (d.rowId === null) unmapped.push(f.id);
    if (d.severity !== live || d.lane === "todo") {
      disagreements.push({ findingId: f.id, rowId: d.rowId, live, policy: d.severity, lane: d.lane, rule: d.rule, reason: d.reason });
    }
  }
  return { rowVersion: table.rowVersion, judged, disagreements, unmapped: [...new Set(unmapped)] };
}
