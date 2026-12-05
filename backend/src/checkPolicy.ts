import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NecEditionYear, PolicyLane, PolicySeverity, PolicyShadow, PolicyShadowEntry, ReviewerFinding, ReviewerReport } from "../../shared/src/types";
import { NEC_EDITION_REQUIREMENTS } from "./necEditions";

// A FINDING HOLDS ONLY WITH A CITE (#510, owner 2026-12-03: "review the plans like the cities do
// against the codes"). One table (backend/data/reference-check-policy.json) says, per check family,
// whether a check may hold at all, what it cites per edition, and which lane it belongs to; one
// function (decideSeverity) turns a finding plus the agency's adopted editions into hold / warn /
// note. The design (rules R0..R10) is the #510 design's section 2.
//
// SLICE S1 MAKES ONE RULE LIVE: R2 (a data-gap or knowledge-gap row is a staff to-do, never a plan
// hold) — todoRowFor, read by qc.ts and policyTodos.ts. Every other rule is still shadow: reviewerGateReportFor attaches
// `policyShadow` (where the table and the live gate disagree) and nothing reads it. The hard rules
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
export interface PolicyReading {
  reader: "text" | "parser" | "sheet" | "vision" | "withheld" | "slot";
  agrees: boolean;
  /** Vision only: the pass looked at the sheet, and how sure it is. */
  checked?: boolean;
  confidence?: "high" | "medium" | "low";
}

export interface PolicyFindingInput {
  checkId: string;
  policyRow?: string;
  /** by-cause rows (historical): the check id of the cause the finding was learned from. */
  causeCheckId?: string;
  outcome: "violated" | "absent" | "unclear" | "passed";
  readings: PolicyReading[];
  /** Pages of the plan set no reader got through; an absence is never certain while any remain. */
  unreadPages?: number;
  /** What the rule computed itself. Returned unchanged by R0 / R1. */
  ownSeverity: PolicySeverity;
}

/** One adopted edition of one family, as the agency's profile records it. */
export interface PolicyEditionInEffect {
  family: string;
  year: string;
  tier: PolicyTier;
  effectiveDate?: string | null;
  /** The NEXT edition's mandatory date: once recorded and passed, this edition is no longer in effect. */
  successorMandatoryDate?: string | null;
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

/** R6 for a code cite: null when every edition in effect carries it, else why not. */
function codeCiteGap(cite: PolicyCite, agency: PolicyAgencyInput): string | null {
  const family = cite.family ?? "";
  const inEffect = editionsInEffect(agency, family);
  if (inEffect.length === 0) return `no ${family} edition on file for this agency`;
  const onlyOne = agency.editions.filter((e) => e.family === family).length === 1;
  for (const e of inEffect) {
    if (!trusted(e.tier)) return `${cite.code} ${e.year} is ${e.tier}, not verified or official`;
    if (!e.effectiveDate && !(onlyOne && e.tier === "verified")) return `${cite.code} ${e.year} has no recorded effective date`;
    const section = cite.sections?.[e.year];
    if (!section) return `cite not mapped for ${cite.code} ${e.year}`;
    if ((cite.unconfirmed ?? []).includes(e.year)) return `cite not confirmed for ${cite.code} ${e.year} (${section})`;
  }
  return null;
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
  } else {
    const readers = new Set(finding.readings.filter((r) => r.agrees && r.reader !== "withheld" && r.reader !== "slot").map((r) => r.reader));
    if (readers.size < 2) return { severity: "warn", lane: row.lane, rule: "R9", reason: "fewer than two independent readers agree", rowId: row.id };
  }
  // R10.
  return { severity: "hold", lane: row.lane, rule: "R10", reason: "cited, document-stated and certain", rowId: row.id };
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
    const { outcome, readings } = readingsOf(f);
    const d = decideSeverity({ checkId: f.id, outcome, readings, ownSeverity: live }, agency, table);
    if (d.rowId === null) unmapped.push(f.id);
    if (d.severity !== live || d.lane === "todo") {
      disagreements.push({ findingId: f.id, rowId: d.rowId, live, policy: d.severity, lane: d.lane, rule: d.rule, reason: d.reason });
    }
  }
  return { rowVersion: table.rowVersion, judged, disagreements, unmapped: [...new Set(unmapped)] };
}
