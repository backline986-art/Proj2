// ---------------------------------------------------------------------------
// Jurisdiction code profiles — the data layer that makes the review gate work
// for ANY jurisdiction (Elmore County ID, City of Boise, …), not just the
// hardcoded Oregon constants it grew up with.
//
// A profile records what a jurisdiction has ADOPTED (code families + editions +
// local amendments), its site design criteria (ground snow, wind, seismic,
// frost), and the solar prescriptive-path limits. Rules never read this table
// directly — they receive an EffectiveCodeContext resolved here, so the rule
// modules stay pure (same style as buildReviewerReport).
//
// Confidence model mirrors the knowledge base: "seeded" (LLM-researched or
// bulk-imported — findings must phrase as "verify locally") vs "verified"
// (a human confirmed the values against official sources; citations become
// authoritative). The reference seeder NEVER overwrites a verified row.
// ---------------------------------------------------------------------------
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AppDb } from "./db";
import type { PageReader } from "./agencyPageReader";
import type {
  AgencyReviewAsk,
  ApprovedDesignObservation,
  CommonCorrectionPattern,
  CodeEdition,
  CodeFamily,
  CodeReference,
  CodeResearchProvenance,
  DesignCriteriaChecklistItem,
  DesignCriteriaLookupProgress,
  DesignCriteriaLookupRecord,
  DesignCriteriaResearchResult,
  JurisdictionAdoptionModel,
  JurisdictionCodeProfile,
  JurisdictionCriteriaProposal,
  JurisdictionDesignCriteria,
  JurisdictionEditionProposal,
  EditionProposalState,
  JurisdictionReviewRule,
  LLMProvider,
  PermitPrecedentItem,
  OfficialConflict,
  JurisdictionEssRules,
  JurisdictionFieldSource,
  PrescriptiveLimits,
  FireSetbackRule,
  ProjectRecord,
  UpcomingCodeEdition,
} from "../../shared/src/types";
import { knowledgeProfileKey, knowledgeNameMatchScore, isLearningExcluded } from "./knowledgeBase";
import { extractPermitPrecedents, listAhjCorrectionPatterns } from "./permitPrecedents";
import { addAuditLog } from "./audit";
import { exposureValue, extractStatedDesignCriteria, normCodeToken } from "./designCriteria";
import { amendmentSourceKey } from "./amendmentChecks";
import { reviewRuleFromRow } from "./ahjReviewRules";
import { listAgencyReviewAsks } from "./agencyReviewAsks";
import {
  CODE_FAMILIES, codeFamilyOf, editionLabel, editionsInEffect, familyAdoptionModel, isAdoptionModel,
  isCodeFamily, isFamilyAdoptionModel, locallyAdoptedFamilies, modelBaseOf, upcomingDue,
} from "./codeFamilies";
import { isAutoSeedDisabled } from "./portalChannel";
import { firePathwayPolicyOf } from "../../shared/src/firePathwayPolicy";
import { id as newId } from "./ids";
import { logger } from "./logger";
import { resolvePermitPath } from "./permitPath";
import { nowIso } from "./time";
import { isOfficialSourceHost, landingTierFor, officialCitationFor, sourceHostOf } from "../../shared/src/officialSource";
import { essRuleReadsOf, essRulesOf, type EssRuleKey, type EssRuleRead } from "../../shared/src/essRules";
import { officialAuthorityHosts, urlsIn as issuerUrlsIn } from "./officialAuthorityHosts";
import { editionCitationsFor, editionSourceFitsJurisdiction, landEdition, officialEditionSourceOf, type EditionLanding } from "./editionLanding";

interface Row { [key: string]: unknown }
const text = (v: unknown): string => (v == null ? "" : String(v));

/** HOW A SEEDED PROFILE WAS RESEARCHED — stored in payload_json, because "seeded" alone
 *  cannot tell an operator (or a cleanup) a web-grounded answer from model memory, and both
 *  are shared with every tenant. researchJurisdictionCodes attaches it to the profile it
 *  returns; absent means the row came from a path that does not say (imports, seeds).
 *  The type lives in shared/src/types.ts; re-exported for the modules that import it here. */
export type { CodeResearchProvenance };

const PROVENANCE_METHODS = ["web_search", "model_memory", "reference_truth"] as const;
const MAX_RESULT_URLS = 20;

function provenanceOf(value: unknown): CodeResearchProvenance | undefined {
  const p = (value as { researchProvenance?: unknown } | null)?.researchProvenance as Partial<CodeResearchProvenance> | undefined;
  if (!p || typeof p !== "object" || typeof p.webGrounded !== "boolean") return undefined;
  const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined);
  // The stored method is kept when it is one we know ("reference_truth" is grounded but not a web
  // search); an unknown/missing one is derived from webGrounded, as before.
  const method = (PROVENANCE_METHODS as readonly string[]).includes(String(p.method)) && (p.method !== "model_memory" || !p.webGrounded)
    ? p.method as CodeResearchProvenance["method"]
    : p.webGrounded ? "web_search" : "model_memory";
  const out: CodeResearchProvenance = { webGrounded: p.webGrounded, method };
  if (p.notes) out.notes = String(p.notes).slice(0, 1000);
  if (typeof p.at === "string" && p.at) out.at = p.at.slice(0, 40);
  for (const k of ["searches", "groundedSearches", "inputTokens", "outputTokens"] as const) {
    const n = num(p[k]);
    if (n !== undefined) out[k] = n;
  }
  if (Array.isArray(p.resultUrls)) {
    const urls = p.resultUrls.map((u) => String(u || "").slice(0, 300)).filter((u) => /^https?:\/\//i.test(u));
    if (urls.length) out.resultUrls = [...new Set(urls)].slice(0, MAX_RESULT_URLS);
  }
  if (typeof p.model === "string" && p.model) out.model = p.model.slice(0, 60);
  return out;
}

/** A stored adoption model, validated (unknown values dropped rather than trusted). */
function adoptionModelOf(value: unknown): JurisdictionAdoptionModel | undefined {
  const m = value as Partial<JurisdictionAdoptionModel> | null | undefined;
  if (!m || typeof m !== "object" || !isAdoptionModel(m.model)) return undefined;
  const byFamily: JurisdictionAdoptionModel["byFamily"] = {};
  for (const [fam, v] of Object.entries(m.byFamily ?? {})) if (isCodeFamily(fam) && isFamilyAdoptionModel(v)) byFamily[fam] = v;
  return {
    model: m.model,
    ...(Object.keys(byFamily).length ? { byFamily } : {}),
    ...(m.sourceUrl ? { sourceUrl: String(m.sourceUrl).slice(0, 500) } : {}),
    ...(m.quote ? { quote: String(m.quote).slice(0, 400) } : {}),
    ...(m.note ? { note: String(m.note).slice(0, 600) } : {}),
  };
}

function upcomingOf(value: unknown): UpcomingCodeEdition[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value
    .filter((u): u is Record<string, unknown> => !!u && typeof u === "object")
    .map((u) => ({
      family: isCodeFamily(u.family) ? u.family : codeFamilyOf({ code: String(u.code || ""), basedOn: String(u.basedOn || "") }),
      code: String(u.code || "").slice(0, 40),
      edition: String(u.edition || "").slice(0, 16),
      ...(u.basedOn ? { basedOn: String(u.basedOn).slice(0, 120) } : {}),
      ...(/^\d{4}-\d{2}-\d{2}/.test(String(u.anticipatedDate || "")) ? { anticipatedDate: String(u.anticipatedDate).slice(0, 10) } : {}),
      ...(u.status ? { status: String(u.status).slice(0, 40) } : {}),
      ...(u.sourceUrl ? { sourceUrl: String(u.sourceUrl).slice(0, 500) } : {}),
      ...(u.quote ? { quote: String(u.quote).slice(0, 300) } : {}),
    }))
    .filter((u): u is UpcomingCodeEdition => !!u.family && !!u.code && !!u.edition)
    .slice(0, 12);
  return out;
}

// Model-code fallbacks used when a jurisdiction has no profile: current ICC/NFPA
// cycles, clearly labeled so findings say "verify the locally adopted edition".
export const MODEL_CODE_DEFAULTS: CodeEdition[] = [
  { code: "NEC", edition: "2023", title: "National Electrical Code (NFPA 70)", notes: "Model code default — verify the locally adopted edition and amendments." },
  { code: "IRC", edition: "2021", title: "International Residential Code", notes: "Model code default — verify the locally adopted edition and amendments." },
  { code: "IBC", edition: "2021", title: "International Building Code", notes: "Model code default — verify the locally adopted edition and amendments." },
  { code: "IFC", edition: "2021", title: "International Fire Code", notes: "Model code default — verify the locally adopted edition and amendments." },
];

/** What the rule engines consume. `verified` gates authoritative phrasing:
 *  seeded/default contexts must produce "verify locally with {ahj}" findings. */
export interface EffectiveCodeContext {
  state: string;
  ahj: string;
  /** Which layer supplied the values. */
  source: "verified" | "seeded" | "defaults";
  verified: boolean;
  profile: JurisdictionCodeProfile | null;
  adoptedCodes: CodeEdition[];
  amendments: JurisdictionCodeProfile["amendments"];
  designCriteria: JurisdictionDesignCriteria;
  prescriptive: PrescriptiveLimits;
  fireSetbacks: FireSetbackRule[];
  /** What ISSUED projects in this AHJ stated (corroboration only — never the AHJ's value).
   *  Loaded by resolveEffectiveCodeContext; absent/empty from the pure builder. */
  approvedDesigns?: ApprovedDesignObservation[];
  /** This AHJ's correction patterns from the shared knowledge rollup (no raw sample), so the
   *  issued-permit precedent check knows which dimensions the office has corrected (#147).
   *  Loaded by resolveEffectiveCodeContext; absent from the pure builder. */
  ahjCorrections?: CommonCorrectionPattern[];
  /** Where this AHJ's design-criteria lookup stands (readDesignLookupProgress — a job_queue READ).
   *  Loaded by resolveEffectiveCodeContext; absent from the pure builder and when no lookup exists. */
  designLookup?: DesignCriteriaLookupProgress;
  /** This AHJ's APPROVED review rules, taught by its earlier corrections (#146, ahjReviewRules.ts).
   *  Loaded by resolveEffectiveCodeContext; absent from the pure builder. */
  reviewRules?: JurisdictionReviewRule[];
  /** What this agency has ASKED FOR BEFORE in its notices' review comments (#430,
   *  agencyReviewAsks.ts): seeded candidates, shown as one callout, never a check. Loaded by
   *  resolveEffectiveCodeContext; absent from the pure builder and when the agency has none. */
  agencyAsks?: AgencyReviewAsk[];
  /** Resolve a citation for a code family ("NEC", "IRC", …) from the adopted
   *  editions; returns a CodeReference shell the rule fills with section/title. */
  citationFor(code: string, section: string, title: string, fallback?: CodeReference): CodeReference;
}

/** The citation an applied AHJ correction leaves on the SHARED profile: which field, what value,
 *  when, and a generic source label — never the AHJ's sentence, the correction id or the record
 *  number (those are one org's project data; they stay in its review item and audit log). */
export function sharedCorrectionCitation(field: string, value: unknown, at: string | undefined): JurisdictionCodeProfile["citations"][number] {
  const day = String(at || "").slice(0, 10);
  const criterion = String(field || "").split(".").pop() || field;
  return {
    label: `AHJ plan-review correction${day ? ` (${day})` : ""}: ${criterion} = ${value === undefined || value === null ? "" : String(value)}`,
    sourceUrl: "",
    kind: "ahj_correction",
    field,
    ...(at ? { at } : {}),
  };
}

/** Rows written before the shared citation was narrowed carried the quote / correction id / record:
 *  every read (and so every later re-save, and GET /api/code-profiles) gets the narrow form. */
function sanitizeCitations(payload: Partial<JurisdictionCodeProfile>): JurisdictionCodeProfile["citations"] {
  const list = Array.isArray(payload.citations) ? payload.citations : [];
  return list.map((c) => {
    if (c?.kind !== "ahj_correction") return c;
    const [block, key] = String(c.field || "").split(".");
    const v = block === "designCriteria" || block === "prescriptive" ? (payload[block] as Record<string, unknown> | undefined)?.[key] : undefined;
    return sharedCorrectionCitation(String(c.field || ""), v, c.at);
  });
}

function mapRow(row: Row): JurisdictionCodeProfile {
  let payload: Partial<JurisdictionCodeProfile> = {};
  try { payload = JSON.parse(text(row.payload_json) || "{}") as Partial<JurisdictionCodeProfile>; } catch { payload = {}; }
  return {
    key: text(row.profile_key),
    state: text(row.state),
    ahj: text(row.ahj),
    confidence: text(row.confidence) === "verified" ? "verified" : "seeded",
    adoptedCodes: withOfficialEditionSources(Array.isArray(payload.adoptedCodes) ? payload.adoptedCodes : [], sanitizeCitations(payload)),
    amendments: Array.isArray(payload.amendments) ? payload.amendments : [],
    designCriteria: payload.designCriteria ?? {},
    prescriptive: payload.prescriptive ?? {},
    fireSetbacks: Array.isArray(payload.fireSetbacks) ? payload.fireSetbacks : [],
    ...essRulesField(payload.essRules),
    citations: sanitizeCitations(payload),
    researchedAt: text(row.researched_at) || undefined,
    verifiedAt: text(row.verified_at) || undefined,
    verifiedBy: text(row.verified_by) || undefined,
    updatedAt: text(row.updated_at),
    ...optionalLayerFields(payload),
    // The alternative roof-access policy (review-audit draft 08), shape-checked; absent when none.
    ...firePathwayPolicyField((payload as { firePathwayPolicy?: unknown }).firePathwayPolicy),
  };
}

/** THE OFFICIAL STAMP OF EACH ADOPTED EDITION, from ITS OWN ROW's citations (#510 S6): read time
 *  only. A stored stamp is never trusted (it is dropped and recomputed), so a row cannot carry an
 *  "official" edition except through an edition-research citation that still names it. */
function withOfficialEditionSources(codes: CodeEdition[], citations: JurisdictionCodeProfile["citations"]): CodeEdition[] {
  return codes.map((c) => {
    const { officialSource: _stored, ...entry } = (c ?? {}) as CodeEdition;
    const official = officialEditionSourceOf(citations, entry);
    return official ? { ...entry, officialSource: official } : entry;
  });
}

/** The battery (ESS) rules block (review-audit draft 05), shape-checked; absent when none. */
function essRulesField(raw: unknown): Pick<JurisdictionCodeProfile, "essRules"> {
  const essRules = essRulesOf(raw);
  return essRules ? { essRules } : {};
}

function firePathwayPolicyField(raw: unknown): Pick<JurisdictionCodeProfile, "firePathwayPolicy"> {
  const firePathwayPolicy = firePathwayPolicyOf(raw);
  return firePathwayPolicy ? { firePathwayPolicy } : {};
}

function optionalLayerFields(payload: unknown): Pick<JurisdictionCodeProfile, "adoptionModel" | "upcoming" | "researchProvenance" | "designCriteriaLookup"> {
  const p = (payload ?? {}) as { adoptionModel?: unknown; upcoming?: unknown; designCriteriaLookup?: unknown };
  const adoptionModel = adoptionModelOf(p.adoptionModel);
  const upcoming = upcomingOf(p.upcoming);
  const researchProvenance = provenanceOf(payload);
  const designCriteriaLookup = designCriteriaLookupOf(p.designCriteriaLookup);
  return {
    ...(adoptionModel ? { adoptionModel } : {}),
    ...(upcoming && upcoming.length ? { upcoming } : {}),
    ...(researchProvenance ? { researchProvenance } : {}),
    ...(designCriteriaLookup ? { designCriteriaLookup } : {}),
  };
}

/** A stored lookup checklist, shape-checked on read (rows are shared data; older rows have none). */
function designCriteriaLookupOf(v: unknown): DesignCriteriaLookupRecord | undefined {
  const r = v as { at?: unknown; items?: unknown } | null | undefined;
  if (!r || typeof r !== "object" || typeof r.at !== "string" || !Array.isArray(r.items)) return undefined;
  const items = (r.items as Array<Record<string, unknown> | null>)
    .filter((i): i is Record<string, unknown> => !!i && (DESIGN_CRITERIA_CHECKLIST as readonly string[]).includes(String(i.item))
      && ["found", "weak_source", "not_found", "not_researched", "site_specific", "candidate_unparsed"].includes(String(i.status)))
    .map((i) => ({
      item: i.item as DesignCriteriaChecklistItem,
      status: i.status as DesignCriteriaLookupRecord["items"][number]["status"],
      ...(typeof i.sourceUrl === "string" && i.sourceUrl ? { sourceUrl: i.sourceUrl.slice(0, 500) } : {}),
      ...(typeof i.note === "string" && i.note ? { note: i.note.slice(0, 300) } : {}),
    }));
  return items.length ? { at: r.at, items } : undefined;
}

// --- The state's adoption model --------------------------------------------------------------
//
// WHICH LAYER OWNS A FAMILY'S EDITION is a structural fact about the state (ORS 455.040 makes
// Oregon's building code uniform in every municipality; Texas leaves the IRC to each city). It is
// read from the state row (research / the reference seed), else from the shipped reference data —
// a state whose row is human-verified (Oregon) cannot carry a seeded adoption model on that row,
// and must not lose the fact for it.

let referenceCache: { path: string; data: ReferenceFile | null } | null = null;
interface ReferenceStateAdoption {
  state: string;
  asOf: string;
  adoptionModel: JurisdictionAdoptionModel;
  adoptedCodes: CodeEdition[];
  upcoming?: UpcomingCodeEdition[];
  citations?: JurisdictionCodeProfile["citations"];
}
/** A shipped city / county profile. `asOf` (YYYY-MM-DD): the day every value was confirmed on its
 *  cited official page. A profile that carries it is also landed on an EXISTING row (#561). */
type ReferenceProfile = JurisdictionCodeProfile & { confidence?: string; asOf?: string };
interface ReferenceFile {
  profiles?: ReferenceProfile[];
  stateAdoptions?: ReferenceStateAdoption[];
}

// MODULE-RELATIVE, NOT CWD-RELATIVE (e2e-gap close, 2026-09-26). The reference file was resolved
// against process.cwd(); the e2e scorer's scratch server ran from a private cwd, so the file was
// unreadable, every state's adoption model came back undefined, and `inheritAdoptedCodes` fell to
// its "unknown model → the state's" branch: Scottsdale read Arizona's 2024 IFC as its fire code and
// Venus read Texas's 2012 IRC floor as its residential code (P15 ifcSetback, P11 ircIbc). Same
// resolution processProfiles.ts already uses for its own reference file. The env override stays
// exclusive; the cwd form is a last resort for a checkout that moved the file.
const codeProfilesModuleDir = path.dirname(fileURLToPath(import.meta.url));
function referencePath(): string {
  const explicit = (process.env.CODE_PROFILE_REFERENCE_PATH || "").trim();
  if (explicit) return path.resolve(explicit);
  const moduleRelative = path.resolve(codeProfilesModuleDir, "..", "data", "reference-code-profiles.json");
  if (fs.existsSync(moduleRelative)) return moduleRelative;
  return path.resolve(process.cwd(), "backend/data/reference-code-profiles.json");
}

function loadReference(): ReferenceFile | null {
  const p = referencePath();
  if (referenceCache && referenceCache.path === p) return referenceCache.data;
  let data: ReferenceFile | null = null;
  try { data = fs.existsSync(p) ? (JSON.parse(fs.readFileSync(p, "utf8")) as ReferenceFile) : null; } catch { data = null; }
  referenceCache = { path: p, data };
  return data;
}

/** Test seam: forget the cached reference file (a test that swaps CODE_PROFILE_REFERENCE_PATH). */
export function resetReferenceCacheForTests(): void {
  referenceCache = null;
}

function referenceStateAdoption(state: string): ReferenceStateAdoption | undefined {
  const st = String(state || "").trim().toUpperCase();
  return (loadReference()?.stateAdoptions ?? []).find((s) => String(s.state || "").toUpperCase() === st);
}

/** How this state adopts its codes: the state row's own (research / reference seed), else the shipped
 *  reference data. Undefined = not known (every family is then treated as the AHJ's own). */
export function stateAdoptionModel(db: AppDb, state: string): JurisdictionAdoptionModel | undefined {
  const st = String(state || "").trim();
  if (!st) return undefined;
  try {
    const row = db.get<Row>("SELECT payload_json FROM jurisdiction_code_profiles WHERE profile_key = ?", [codeProfileKey({ state: st, ahj: "" })]);
    if (row) {
      const own = adoptionModelOf((JSON.parse(text(row.payload_json) || "{}") as { adoptionModel?: unknown }).adoptionModel);
      if (own) return own;
    }
  } catch { /* fall through to the reference */ }
  const ref = referenceStateAdoption(st);
  return ref ? adoptionModelOf(ref.adoptionModel) : undefined;
}

/** THE FAMILIES AN AHJ-LAYER CODE RESEARCH ASKS FOR. The state's local-adoption families; and
 *  when there is at least one (so the AHJ is researched anyway, no new call), also the families the
 *  state sets only as a MINIMUM that cities may amend — Texas's NEC is TDLR's floor, and Venus
 *  adopted 2020 (new-AHJ e2e, 2026-09-26): never asked, the city read the state's 2026. A state
 *  whose every family is uniform or minimum (PA, NM, MA) still skips the AHJ layer. */
export function ahjResearchFamilies(model: JurisdictionAdoptionModel | null | undefined): CodeFamily[] {
  const local = locallyAdoptedFamilies(model);
  if (!local.length) return local;
  const amendable = CODE_FAMILIES.filter((f) => familyAdoptionModel(model, f) === "statewide_minimum_local_amend");
  return [...local, ...amendable.filter((f) => !local.includes(f))];
}

/** A code entry an AHJ row holds on its own authority: research, an operator import or edit, the
 *  reference data — not a legacy entry with no origin (model-memory research, or state codes an
 *  older import copied down), which an explicit state edition outranks. */
function attributedEntry(c: CodeEdition): boolean {
  if (c.origin) return true;
  return /^Imported from operator reference list/i.test(String(c.notes || ""));
}

/**
 * PER-FAMILY INHERITANCE. An AHJ row's own entries and its state's entries, merged FAMILY BY FAMILY
 * by the state's adoption model (it used to be the whole list: one AHJ entry dropped every state
 * code). Order: the AHJ's kept entries in its order, then the state's in its order.
 *   statewide_uniform            — the state's edition only; an AHJ entry for it is ignored (a city
 *                                  in Oregon cannot adopt its own ORSC — a stored one is wrong) —
 *                                  UNLESS a person stated it (the AHJ row is human-verified, or the
 *                                  entry's origin is "operator"): hard rule 3, a seeded / reference
 *                                  fact never hides a human's statement. That entry is read, in
 *                                  place of the state's for its family.
 *   statewide_minimum_local_amend— the AHJ's own OPERATOR/IMPORT entry (a person's statement), else
 *                                  the state's. A machine-owned AHJ entry (research, the reference,
 *                                  a memory-era entry with no origin) never displaces the state's
 *                                  edition: the edition is the state's; locals only amend it.
 *   local_adoption               — the AHJ's own only: a state floor is not the city's edition, and
 *                                  showing it would read an unknown as an answer.
 *   unknown model                — the AHJ's own, else the state's.
 * Entries with no decidable family stay with their row (state ones only when the AHJ has none).
 * An AHJ with NO row reads through this too (ownCodes []): a local-adoption family then reads as
 * no data, never as the state's floor.
 */
/** READ-TIME ONLY: which layer an inherited entry is, said on the entry so no consumer can present
 *  a state default as the city's adopted code (e2e-gap close, 2026-09-26 — MF2/MF3). Declared here:
 *  shared/src/types.ts is not this module's to widen. Stripped by every write (upsert, proposals). */
export type CodeEditionLayer = "state_uniform" | "state_minimum" | "state_default";
export type PresentedCodeEdition = CodeEdition & { layer?: CodeEditionLayer; layerLabel?: string };

function stateLayerLabel(layer: CodeEditionLayer, state: string, ahj: string): string {
  const st = state || "the state";
  const who = ahj || "this jurisdiction";
  if (layer === "state_uniform") return `${st} statewide edition (adopted uniformly — ${who} cannot adopt its own)`;
  if (layer === "state_minimum") return `State default (${st} statewide minimum) — ${who}'s own adoption not confirmed`;
  return `State default — ${who} not confirmed`;
}

/** The hosts the state layer itself cites (its statute, its adopting agency). An AHJ entry sourced
 *  from one of them states the STATE's rule, not a local adoption (Venus: the Texas statute's
 *  "IRC as it existed May 1, 2012" stored as the city's residential code). */
function stateLayerHosts(stateCodes: CodeEdition[]): Set<string> {
  return new Set(stateCodes.map((s) => hostOf(s.sourceUrl)).filter(Boolean));
}

export function inheritAdoptedCodes(
  stateCodes: CodeEdition[],
  ownCodes: CodeEdition[],
  model: JurisdictionAdoptionModel | undefined,
  opts: { ownVerified?: boolean; state?: string; ahj?: string } = {},
): PresentedCodeEdition[] {
  const fam = (c: CodeEdition) => codeFamilyOf(c);
  const personStated = (c: CodeEdition) => !!opts.ownVerified || c.origin === "operator";
  const stateHosts = stateLayerHosts(stateCodes);
  // A CITED LOCAL EDITION WINS ITS FAMILY (MF2/MF3 b): beside a cited 2021 IBC, an uncited or
  // state-sourced research entry for the same family is not shown as the city's code.
  const citedFamilies = new Set<CodeFamily>();
  for (const c of ownCodes) { const f = fam(c); if (f && citedLocalAdoption(c, stateCodes)) citedFamilies.add(f); }
  const keptOwnFamilies = new Set<CodeFamily>();
  const out: PresentedCodeEdition[] = [];
  const asState = (s: CodeEdition, layer: CodeEditionLayer): PresentedCodeEdition =>
    ({ ...s, inheritedFrom: "state", layer, ...(opts.ahj ? { layerLabel: stateLayerLabel(layer, opts.state || "", opts.ahj) } : {}) });
  for (const c of ownCodes) {
    const f = fam(c);
    if (!f) { out.push(c); continue; }
    const m = familyAdoptionModel(model, f);
    if (m === "statewide_uniform" && !personStated(c)) continue;
    // A STATE RULE NEVER OVERRIDES A CITED LOCAL RULE. Venus TX (new-AHJ e2e, 2026-09-26): the
    // city's own page says "The City of Venus has Adopted the 2020 NEC", and the code panel showed
    // Texas's 2026 NEC — then told the installer to "update" a plan that was right. A machine-owned
    // entry still yields to the state's edition when it is NOT a cited local adoption (no quote,
    // a quote that does not state the edition, or the state's own source).
    if (m === "statewide_minimum_local_amend" && researchOwnedEntry(c) && !personStated(c) && stateCodes.some((s) => fam(s) === f)
      && !citedLocalAdoption(c, stateCodes)) continue;
    if (researchOwnedEntry(c) && !personStated(c)) {
      // THE STATE'S OWN SOURCE IS THE STATE'S RULE. A machine-owned AHJ entry cited to a state-layer
      // host is the floor / the statute read as the city's code — never the city's edition. In a
      // local-adoption family it is dropped (the floor is not the city's edition; showing it reads an
      // unknown as an answer); elsewhere the state's own entry stands in, labelled as the state's.
      const host = hostOf(c.sourceUrl);
      if (host && stateHosts.has(host)) continue;
      // Beside a cited local edition, an uncited research entry of the same family is not shown.
      if (citedFamilies.has(f) && !citedLocalAdoption(c, stateCodes)) continue;
    }
    out.push(c);
    keptOwnFamilies.add(f);
  }
  for (const s of stateCodes) {
    const f = fam(s);
    if (!f) { if (!ownCodes.length) out.push(asState(s, "state_default")); continue; }
    const m = familyAdoptionModel(model, f);
    if (m === "local_adoption") continue;
    if (keptOwnFamilies.has(f)) continue;
    out.push(asState(s, m === "statewide_uniform" ? "state_uniform" : m === "statewide_minimum_local_amend" ? "state_minimum" : "state_default"));
  }
  return out;
}

const FAMILY_QUOTE_WORDS: Record<CodeFamily, RegExp> = {
  residential: /\bIRC\b|residential/i,
  building: /\bIBC\b|building\s+code/i,
  electrical: /\bNEC\b|electrical\s+code|NFPA\s*70\b/i,
  fire: /\bIFC\b|fire\s+code/i,
  energy: /\bIECC\b|energy/i,
  mechanical: /\bIMC\b|mechanical/i,
  plumbing: /\b[IU]PC\b|plumbing/i,
};

function hostOf(url: string | undefined): string {
  try { return new URL(String(url || "")).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; }
}

/**
 * IS THIS AN AHJ ENTRY A LOCAL PAGE STATES, WITH ITS OWN WORDS? All of:
 *   · machine-owned research / reference evidence (a quote is only stored from a web-grounded
 *     answer, so a model-memory entry can never qualify);
 *   · a source URL and a quote that names BOTH the edition year and the code (by token or name);
 *   · the source is not one the state layer itself cites (the state's statute or TDLR page is the
 *     state's rule, not a local adoption).
 */
export function citedLocalAdoption(c: CodeEdition, stateCodes: CodeEdition[]): boolean {
  if (c.origin !== "research" && c.origin !== "reference") return false;
  const quote = String(c.quote || "");
  const host = hostOf(c.sourceUrl);
  if (!host || !quote.trim()) return false;
  const edition = String(c.edition || "").match(/\d{4}/)?.[0];
  if (!edition || !quote.includes(edition)) return false;
  const f = codeFamilyOf(c);
  const token = normCodeToken(c.code);
  const namesCode = (token && new RegExp(`\\b${token.replace(/[^A-Za-z0-9]/g, "")}\\b`, "i").test(quote)) || (f ? FAMILY_QUOTE_WORDS[f].test(quote) : false);
  if (!namesCode) return false;
  const stateHosts = new Set(stateCodes.map((s) => hostOf(s.sourceUrl)).filter(Boolean));
  return !stateHosts.has(host);
}

export function codeProfileKey(input: { state?: string; ahj?: string }): string {
  return knowledgeProfileKey({ state: input.state, ahj: input.ahj, utility: "" });
}

/** Resolve the effective profile for a state+AHJ, LAYERED: the county/city row
 *  overrides the state-level default (ahj "") field-by-field — a county that only
 *  records its local design criteria still inherits the state's adopted codes
 *  (Elmore County ID builds on the Idaho DOPL state codes). Confidence of the
 *  merged result is the WEAKEST layer used, so a seeded county over a verified
 *  state still phrases as "verify locally". Null when neither row exists. */
// Fuzzy AHJ fallback: imported reference rows are keyed by spreadsheet names
// ("Woodburn", "Elmore County") while projects say "City of Woodburn" /
// "Elmore County, ID". Same scorer as the KB resolver; STATE MATCH IS REQUIRED
// (a fuzzy "Springfield" must never cross state lines into the wrong code cycle).
function fuzzyCodeRow(db: AppDb, input: { state?: string; ahj?: string }): Row | null {
  const state = text(input.state).trim().toUpperCase();
  const wanted = text(input.ahj).trim();
  if (!state || !wanted) return null;
  let best: { row: Row; score: number } | null = null;
  for (const row of db.query<Row>("SELECT * FROM jurisdiction_code_profiles WHERE ahj != '' AND UPPER(state) = ?", [state])) {
    let score = knowledgeNameMatchScore(wanted, text(row.ahj));
    if (!score) continue;
    if (text(row.confidence) === "verified") score += 4;
    if (!best || score > best.score) best = { row, score };
  }
  return best && best.score >= 60 ? best.row : null;
}

/**
 * WHOSE IS THIS PRESCRIPTIVE LIMIT, AND IS IT CONFIRMED? (leak sweep, 2026-09-28: the shipped
 * state-level "PE stamp commonly required over ~10 kW" notes for CA, MA and AZ were stored as hard
 * engineerStampOverKwDc numbers and refused staging in every AHJ of those states, worded
 * "<AHJ> requires".) A limit is CONFIRMED when a person verified the layer that supplied it, or it
 * sits on the AHJ's OWN row and that row cites a public source (the prescriptive sourceUrl, a
 * citation URL, or a field-specific citation such as an applied AHJ correction). A state-layer seeded
 * value, or an AHJ value with no source, is a note.
 */
export function codeLimitProvenance(
  db: AppDb,
  input: { state?: string; ahj?: string },
  field: keyof PrescriptiveLimits,
): { value: PrescriptiveLimits[keyof PrescriptiveLimits] | undefined; confirmed: boolean; layer: "ahj" | "state" | "none"; state: string } {
  const merged = getCodeProfile(db, input);
  const value = merged?.prescriptive?.[field];
  if (!merged || value === undefined) return { value: undefined, confirmed: false, layer: "none", state: text(input.state) };
  const src = merged.fieldSources?.[`prescriptive.${field}`] ?? { ahj: merged.ahj, state: merged.state, confidence: merged.confidence };
  const layer: "ahj" | "state" = text(src.ahj) ? "ahj" : "state";
  if (src.confidence === "verified") return { value, confirmed: true, layer, state: merged.state };
  if (layer !== "ahj") return { value, confirmed: false, layer, state: merged.state };
  // The AHJ's OWN row (ownCodeProfileRow — exact key, then the same fuzzy match), not the merge:
  // merged citations carry the state row's too.
  const own = ownCodeProfileRow(db, text(input.state), text(input.ahj))?.profile ?? null;
  const isUrl = (u: unknown) => /^https?:\/\//i.test(text(u));
  const cited = Boolean(own && (isUrl(own.prescriptive?.sourceUrl)
    || own.citations.some((c) => isUrl(c.sourceUrl) || text(c.field).includes(String(field)))));
  return { value, confirmed: cited, layer, state: merged.state };
}

export function getCodeProfile(db: AppDb, input: { state?: string; ahj?: string }): JurisdictionCodeProfile | null {
  const exactRow = input.ahj
    ? db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [codeProfileKey({ state: input.state, ahj: input.ahj })]) ??
      fuzzyCodeRow(db, input)
    : null;
  const stateRow = db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [codeProfileKey({ state: input.state, ahj: "" })]);
  const exact = exactRow ? mapRow(exactRow) : null;
  const base = stateRow ? mapRow(stateRow) : null;
  // The state's adoption model decides, family by family, whose edition the AHJ reads — also when
  // the state has NO row yet (the reference data still knows Oregon is uniform), and also when the
  // AHJ has NO row: a Texas city nobody has researched must not read Texas's IRC 2012 floor as its
  // own edition (it reads "no adopted-code data" for its local families, exactly as it would with
  // a stamp-only row). Only the state-level read (no AHJ asked) returns the state row whole.
  const model = base?.adoptionModel ?? stateAdoptionModel(db, exact?.state || text(input.state));
  const layerOpts = { state: (exact?.state || base?.state || text(input.state)).toUpperCase(), ahj: String(input.ahj || "").trim() };
  if (!exact) {
    if (!base || !String(input.ahj || "").trim()) return base;
    return { ...base, ...(model ? { adoptionModel: model } : {}), adoptedCodes: inheritAdoptedCodes(base.adoptedCodes, [], model, layerOpts) };
  }
  const ownVerified = exact.confidence === "verified";
  if (!base) {
    // The reference's state layer still says whose source is the state's, even before a state row exists.
    const refCodes = referenceStateAdoption(exact.state)?.adoptedCodes ?? [];
    const own = inheritAdoptedCodes(refCodes, exact.adoptedCodes, model, { ownVerified, ...layerOpts }).filter((c) => !c.inheritedFrom);
    return own.length === exact.adoptedCodes.length ? exact : { ...exact, adoptedCodes: own };
  }
  // Which layer supplied each criteria / limit field (the merged confidence below is the weaker of
  // the two, so a verified state value under a seeded city row would otherwise read as seeded).
  const fieldSources: NonNullable<JurisdictionCodeProfile["fieldSources"]> = {};
  const sourceOf = (p: JurisdictionCodeProfile) => ({
    ahj: p.ahj, state: p.state, confidence: p.confidence,
    ...(p.verifiedBy ? { verifiedBy: p.verifiedBy } : {}), ...(p.verifiedAt ? { verifiedAt: p.verifiedAt } : {}),
  });
  // A battery (ESS) rule also says WHO put it on its row (ESS data follow-up): a person, a research
  // read, or the shipped reference.
  const essOrigin = (p: JurisdictionCodeProfile, field: string): Pick<JurisdictionFieldSource, "origin"> => {
    const origin = essRuleOrigin(p, field);
    return origin ? { origin } : {};
  };
  for (const block of ["designCriteria", "prescriptive", "essRules"] as const) {
    for (const layer of [base, exact]) {
      for (const [field, value] of Object.entries(layer[block] ?? {})) {
        if (value === undefined) continue;
        // A field read on the authority's own official page (#683) answers as "official" when its
        // row is not person-verified: used, and worded "from <host>". The battery rules (draft 05)
        // take the same tier the same way.
        const official = block !== "prescriptive" && layer.confidence !== "verified" ? officialCitationFor(layer.citations, `${block}.${field}`) : null;
        const origin = block === "essRules" ? essOrigin(layer, `${block}.${field}`) : {};
        fieldSources[`${block}.${field}`] = official ? { ...sourceOf(layer), confidence: "official", officialSource: official, ...origin } : { ...sourceOf(layer), ...origin };
      }
    }
  }
  // fireSetbacks are taken whole from one layer (below), so that layer answers whether they are
  // verified: a seeded city row's rules must not read as verified under a verified state row.
  // Adopted editions are presented per entry (inheritedFrom "state" marks the state row's), so each
  // layer records its own row: a code-basis finding names whose edition it compared with (#559).
  fieldSources["adoptedCodes.state"] = sourceOf(base);
  fieldSources["adoptedCodes.ahj"] = sourceOf(exact);
  const setbackLayer = exact.fireSetbacks.length ? exact : base.fireSetbacks.length ? base : null;
  if (setbackLayer) fieldSources.fireSetbacks = sourceOf(setbackLayer);
  // The alternative roof-access policy (draft 08) likewise, whole from one layer: the AHJ's own, else the
  // state's. Its row answers whether it is verified; an official read of it (#683) answers "official".
  const policyLayer = exact.firePathwayPolicy ? exact : base.firePathwayPolicy ? base : null;
  if (policyLayer) {
    const official = policyLayer.confidence !== "verified" ? officialCitationFor(policyLayer.citations, "firePathwayPolicy") : null;
    fieldSources.firePathwayPolicy = official ? { ...sourceOf(policyLayer), confidence: "official", officialSource: official } : sourceOf(policyLayer);
  }
  // Amendments are concatenated state-then-AHJ: each records its own row, so the amendment check
  // (amendmentChecks.ts, #145) blocks only on an amendment a person verified.
  // Keyed by the amendment itself (amendmentSourceKey), not its position: the AHJ's row wins a tie.
  for (const layer of [base, exact]) for (const a of layer.amendments) fieldSources[amendmentSourceKey(a)] = sourceOf(layer);
  return {
    ...exact,
    fieldSources,
    confidence: exact.confidence === "verified" && base.confidence === "verified" ? "verified" : "seeded",
    adoptedCodes: inheritAdoptedCodes(base.adoptedCodes, exact.adoptedCodes, model, { ownVerified, ...layerOpts }),
    // State-level facts: the state row's (the AHJ row never carries them).
    ...(model ? { adoptionModel: model } : {}),
    ...(base.upcoming?.length ? { upcoming: base.upcoming } : {}),
    amendments: [...base.amendments, ...exact.amendments],
    designCriteria: { ...base.designCriteria, ...exact.designCriteria },
    prescriptive: { ...base.prescriptive, ...exact.prescriptive },
    // Field by field, the AHJ's over the state's (fieldSources["essRules.<key>"] says whose).
    ...essRulesField({ ...(base.essRules ?? {}), ...(exact.essRules ?? {}) }),
    fireSetbacks: exact.fireSetbacks.length ? exact.fireSetbacks : base.fireSetbacks,
    citations: [...base.citations, ...exact.citations],
    ...(policyLayer?.firePathwayPolicy ? { firePathwayPolicy: policyLayer.firePathwayPolicy } : {}),
  };
}

/** Who put a battery (ESS) rule on its row: "person" (the row is person-verified, or a person applied it
 *  from an AHJ correction), "research" (a code research read), "reference" (the shipped reference file,
 *  or a row the reference created); undefined when the row does not say. */
export function essRuleOrigin(row: JurisdictionCodeProfile, field: string): JurisdictionFieldSource["origin"] {
  if (row.confidence === "verified") return "person";
  const kind = row.citations.filter((c) => c.field === field).pop()?.kind;
  if (kind === "ahj_correction") return "person";
  if (kind === "ess_rules_research") return "research";
  if (kind === "reference") return "reference";
  return undefined;
}

export function listCodeProfiles(db: AppDb): JurisdictionCodeProfile[] {
  let proposals = new Map<string, JurisdictionEditionProposal[]>();
  try {
    for (const p of listEditionProposals(db)) proposals.set(p.profileKey, [...(proposals.get(p.profileKey) ?? []), p]);
  } catch { proposals = new Map(); }
  let conflicts = new Map<string, OfficialConflict[]>();
  try {
    for (const c of listOfficialConflicts(db)) conflicts.set(c.profileKey, [...(conflicts.get(c.profileKey) ?? []), c]);
  } catch { conflicts = new Map(); }
  return db.query<Row>("SELECT * FROM jurisdiction_code_profiles ORDER BY state, ahj").map((row) => {
    const mapped = mapRow(row);
    const pending = proposals.get(mapped.key);
    const disagree = conflicts.get(mapped.key);
    const withProposals = pending?.length ? { ...mapped, editionProposals: pending } : mapped;
    const profile = disagree?.length ? { ...withProposals, officialConflicts: disagree } : withProposals;
    if (!profile.ahj) return profile;
    let summary: JurisdictionCodeProfile["approvedDesignSummary"] = [];
    try { summary = summarizeApprovedDesigns(listApprovedDesignObservations(db, profile.state, profile.ahj)); } catch { summary = []; }
    return summary.length ? { ...profile, approvedDesignSummary: summary } : profile;
  });
}

/** Approved designs as a SHARED-SAFE aggregate: each (criterion, value) with a count and the latest
 *  issue date. The per-observation project id and record number stay behind — this list reaches
 *  every tenant through /api/code-profiles. */
export function summarizeApprovedDesigns(observations: ApprovedDesignObservation[]): NonNullable<JurisdictionCodeProfile["approvedDesignSummary"]> {
  const byKey = new Map<string, { criterion: ApprovedDesignObservation["criteria"][number]["criterion"]; value: number | string; count: number; lastIssuedAt: string }>();
  for (const o of observations) {
    const seen = new Set<string>();
    for (const c of o.criteria) {
      const k = `${c.criterion}|${String(c.value).toUpperCase()}`;
      if (seen.has(k)) continue; // one issued permit counts once per value
      seen.add(k);
      const cur = byKey.get(k) ?? { criterion: c.criterion, value: c.value, count: 0, lastIssuedAt: "" };
      cur.count++;
      const day = String(o.issuedAt || "").slice(0, 10);
      if (day > cur.lastIssuedAt) cur.lastIssuedAt = day;
      byKey.set(k, cur);
    }
  }
  return [...byKey.values()].sort((a, b) => a.criterion.localeCompare(b.criterion) || b.count - a.count);
}

function upsert(db: AppDb, profile: JurisdictionCodeProfile, opts: { confidence: "seeded" | "verified"; verifiedBy?: string }): JurisdictionCodeProfile {
  const key = codeProfileKey(profile);
  const ts = nowIso();
  const existing = db.get<Row>("SELECT confidence, researched_at, verified_at, verified_by, payload_json FROM jurisdiction_code_profiles WHERE profile_key = ?", [key]);
  // Provenance: the incoming research's own, else — for a seeded re-save that does not carry
  // one (a reference import merging onto a researched row) — the row's existing one, so a
  // merge cannot launder model memory into an unmarked row. A human verification drops it:
  // "verified" is the stronger statement.
  let priorProvenance: CodeResearchProvenance | undefined;
  let priorPayload: Record<string, unknown> = {};
  if (existing) {
    try { priorPayload = JSON.parse(text(existing.payload_json) || "{}") as Record<string, unknown>; } catch { priorPayload = {}; }
  }
  if (existing && opts.confidence === "seeded") priorProvenance = provenanceOf(priorPayload);
  const researchProvenance = provenanceOf(profile) ?? priorProvenance;
  // State-level facts are kept across a re-save that does not carry them (an operator verify
  // through the PUT route edits codes/criteria and says nothing about the adoption model).
  const adoptionModel = adoptionModelOf(profile.adoptionModel) ?? adoptionModelOf(priorPayload.adoptionModel);
  const upcoming = upcomingOf(profile.upcoming) ?? upcomingOf(priorPayload.upcoming);
  // The alternative roof-access policy (review-audit draft 08). A SEEDED re-save that does not carry one
  // keeps the row's; a VERIFIED save stores exactly what the person sent (rule 3: a policy they were not
  // shown is never locked as person-verified under their name).
  const firePathwayPolicy = opts.confidence === "verified"
    ? firePathwayPolicyOf(profile.firePathwayPolicy)
    : firePathwayPolicyOf(profile.firePathwayPolicy) ?? firePathwayPolicyOf(priorPayload.firePathwayPolicy);
  // The last lookup's checklist rides every re-save that does not carry its own.
  const designCriteriaLookup = designCriteriaLookupOf(profile.designCriteriaLookup) ?? designCriteriaLookupOf(priorPayload.designCriteriaLookup);
  // The battery (ESS) rules (review-audit draft 05). A SEEDED re-save that does not carry them (research,
  // an import of other fields) keeps the row's. A VERIFIED save stores exactly what the person sent:
  // rules they were not shown are never locked as person-verified under their name (rule 3).
  const essRules = opts.confidence === "verified" ? essRulesOf(profile.essRules) : essRulesOf(profile.essRules) ?? essRulesOf(priorPayload.essRules);
  const payload = JSON.stringify({
    // Read-time presentation (inheritedFrom, layer, layerLabel) never lands in a row: a verify
    // through the PUT route sends the read back, and "not confirmed" must not be stored as a fact.
    adoptedCodes: (profile.adoptedCodes ?? []).map(({ inheritedFrom: _read, layer: _l, layerLabel: _ll, officialSource: _o, ...c }: PresentedCodeEdition) => c),
    amendments: profile.amendments ?? [],
    designCriteria: profile.designCriteria ?? {},
    prescriptive: profile.prescriptive ?? {},
    fireSetbacks: profile.fireSetbacks ?? [],
    ...(essRules ? { essRules } : {}),
    citations: profile.citations ?? [],
    ...(adoptionModel ? { adoptionModel } : {}),
    ...(upcoming && upcoming.length ? { upcoming } : {}),
    ...(designCriteriaLookup ? { designCriteriaLookup } : {}),
    ...(firePathwayPolicy ? { firePathwayPolicy } : {}),
    ...(researchProvenance && opts.confidence === "seeded" ? { researchProvenance } : {}),
  });
  if (existing) {
    db.run(
      `UPDATE jurisdiction_code_profiles
         SET state = ?, ahj = ?, confidence = ?, payload_json = ?,
             researched_at = COALESCE(?, researched_at),
             verified_at = ?, verified_by = ?, updated_at = ?
       WHERE profile_key = ?`,
      [
        profile.state, profile.ahj, opts.confidence, payload,
        opts.confidence === "seeded" ? ts : null,
        opts.confidence === "verified" ? ts : text(existing.verified_at) || null,
        opts.confidence === "verified" ? (opts.verifiedBy || "operator") : text(existing.verified_by) || null,
        ts, key,
      ],
    );
  } else {
    db.run(
      `INSERT INTO jurisdiction_code_profiles
        (profile_key, state, ahj, confidence, payload_json, researched_at, verified_at, verified_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        key, profile.state, profile.ahj, opts.confidence, payload,
        opts.confidence === "seeded" ? ts : null,
        opts.confidence === "verified" ? ts : null,
        opts.confidence === "verified" ? (opts.verifiedBy || "operator") : null,
        ts,
      ],
    );
  }
  return getCodeProfile(db, profile)!;
}

/**
 * Persist an LLM-researched (or bulk-imported) profile. NEVER downgrades a human-verified row back
 * to seeded — research onto a verified row is recorded as an edition PROPOSAL for a person instead
 * (never written).
 *
 * A RESEARCH save (the profile carries researchProvenance — the researcher and the reference seed
 * attach it) is gated and MERGED:
 *   · not web-grounded -> nothing is stored. Model memory is not an edition: stored, the review
 *     would cite it, and the row would read "researched" and block the grounded attempt behind it.
 *   · onto an existing row -> mergeResearchIntoRow: research-owned codes are replaced family by
 *     family, operator imports / corrections / stamp notes / amendments / citations are kept, and
 *     design criteria and prescriptive limits fill BLANKS only.
 *   · an AHJ-level save drops editions for families its state adopts uniformly (the AHJ reads the
 *     state's; a local "edition" there is a conflict, not a finding).
 * An IMPORT save (no researchProvenance: the operator spreadsheets, which pre-merge the row
 * themselves) replaces the payload as before, keeping AHJ-correction and lookup-cited values.
 */
export function saveResearchedCodeProfile(
  db: AppDb,
  profile: JurisdictionCodeProfile,
  /** AHJ research: the families it was ASKED for (the job payload). Absent -> the state's
   *  local-adoption families when its model is known. Editions outside the scope are dropped.
   *  `editionPages`: the editions' source pages THIS process read (readEditionSourcePages); an edition
   *  lands official only on one of them (#510 S6). `onEditionLanding` hears what landed and why not. */
  opts: { families?: CodeFamily[]; editionPages?: RetrievedSourcePage[]; onEditionLanding?: (report: EditionLandingReport) => void } = {},
): JurisdictionCodeProfile {
  const incomingProvenance = provenanceOf(profile);
  const isResearch = !!incomingProvenance;
  if (incomingProvenance && !incomingProvenance.webGrounded) {
    logger.info("code-profiles", `research not saved — ${profile.state}/${profile.ahj || "(state default)"} was not web-grounded (model memory is never stored as an edition)`);
    return getCodeProfile(db, profile) ?? { ...profile, adoptedCodes: [], amendments: [], citations: [] };
  }
  if (String(profile.ahj || "").trim()) {
    const target = resolveCriteriaWriteRow(db, profile.state, profile.ahj);
    // Never CREATE a row that would shadow the human-verified row this AHJ's reads resolve to by
    // name (research or an import for "City of Portland" creating or|city of portland over the
    // verified or|portland).
    if (target?.kind === "blocked_verified" && target.key !== codeProfileKey(profile)) {
      logger.info("code-profiles", `research/import not saved — ${profile.state}/${profile.ahj} reads the human-verified ${target.key}`);
      return getCodeProfile(db, profile)!;
    }
    // A research save lands on the same jurisdiction's row under its own label ("Coos Bay" for
    // "City of Coos Bay") instead of forking it; imports resolve their row themselves.
    if (isResearch && target?.kind === "same_jurisdiction") profile = { ...profile, state: target.profile.state, ahj: target.profile.ahj };
  }
  const key = codeProfileKey(profile);
  const existing = db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [key]);
  // ONE RESEARCH DOES NOT FLIP HOW A WHOLE STATE ADOPTS ITS CODES. A state research whose adoption
  // model disagrees (for any family) with the model already known for the state — the row's own,
  // else the shipped source-verified reference — keeps the known model and records a proposal a
  // person resolves (GET /api/code-profiles shows it on the state row). A state with no known model
  // takes the research's; one that agrees stores it. The reference seed is not a research here.
  const incomingModel = adoptionModelOf(profile.adoptionModel);
  if (isResearch && incomingModel && !String(profile.ahj || "").trim() && incomingProvenance?.method !== "reference_truth") {
    const known = stateAdoptionModel(db, profile.state);
    const conflicts = adoptionModelConflicts(known, incomingModel);
    if (known && conflicts.length) {
      proposeAdoptionModelChange(db, { key, state: profile.state, ahj: "" }, incomingModel, conflicts, "research");
      profile = { ...profile, adoptionModel: known };
    }
  }
  if (existing && text(existing.confidence) === "verified") {
    // Every outcome is logged as what it is (issue #164): a research answer is never reported as
    // "skipped" — the paid call ran, and the log says whether a person now has something to review.
    const where = `${profile.state}/${profile.ahj || "(state default)"}`;
    if (isResearch && profile.adoptedCodes?.length) {
      const proposal = proposeEditionUpdate(db, mapRow(existing), profile, incomingProvenance?.method === "reference_truth" ? "reference" : "research");
      logger.info("code-profiles", `research not saved — ${where} is human-verified${!proposal ? " and agrees with it" : proposal.isNew ? `; ${proposal.changes.length} edition change(s) stored as proposal ${proposal.fingerprint} for a person` : `; the same finding is already pending as proposal ${proposal.fingerprint}`}`);
    } else if (isResearch) {
      logger.info("code-profiles", `research not saved — ${where} is human-verified and the answer named no edition to compare, so nothing is proposed`);
    } else {
      logger.info("code-profiles", `import skipped — ${where} is human-verified`);
    }
    return getCodeProfile(db, profile)!;
  }
  if (!isResearch) {
    // #510 S6: an edition-research citation is written only by landEdition on the research path; one an
    // import carries is dropped, so no stored citation vouches for its own host or tier.
    const imported = { ...profile, citations: (profile.citations ?? []).filter((c) => c.kind !== "edition_research") };
    return upsert(db, existing ? keepCorrectionCitedValues(mapRow({ ...existing, profile_key: key }), imported) : imported, { confidence: "seeded" });
  }
  // #510 S6: each edition that survived the scope lands official or seeded (landEdition), before the
  // merge decides whether it may replace what the row holds.
  const landed = landResearchedEditions(db, scopeResearchToLayer(db, profile, opts.families), opts.editionPages ?? []);
  const incoming = landed.profile;
  const store = (row: JurisdictionCodeProfile): JurisdictionCodeProfile => {
    const saved = upsert(db, row, { confidence: "seeded" });
    // Judged on the row as stored (a layered read may show the state's edition in place of a stored one).
    const ownRow = db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [codeProfileKey(row)]);
    const report = editionLandingReport(ownRow ? mapRow(ownRow) : saved, landed);
    if (report.official.length || report.kept.length) {
      addAuditLog(db, null, "system", "code research", "code_profile.editions_landed", { profileKey: saved.key, official: report.official, kept: report.kept });
    }
    opts.onEditionLanding?.(report);
    return saved;
  };
  if (!existing) return store(incoming);
  const held = mapRow(existing);
  const merged = mergeResearchIntoRow(held, incoming);
  // The shipped reference is source-verified truth and replaces machine-owned entries as before; a
  // web research never takes away what the row already holds unless it states the change (#578).
  if (incomingProvenance?.method === "reference_truth") return store(merged);
  // An older edition the research's own source states is proposed to a person, not dropped silently.
  const proposeOlder = (found: CodeEdition[]): void => {
    try {
      const fams = new Set(found.map((c) => codeFamilyOf(c)));
      const proposed = { ...held, adoptedCodes: [...held.adoptedCodes.filter((c) => !fams.has(codeFamilyOf(c))), ...found] };
      const p = proposeEditionUpdate(db, { ...held, key }, proposed, "research", { heldBack: true });
      if (p) logger.info("code-profiles", `${held.state}/${held.ahj || "(state default)"}: an older edition its source states is ${p.isNew ? "stored as" : "already pending as"} proposal ${p.fingerprint} for a person`);
    } catch (err) {
      logger.warn("code-profiles", `older-edition proposal not recorded: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  // #510 S6 with #578: an entry keepHeldEditionFacts puts back brings its official citation back with
  // it (edition citations follow the entries on the final row), so a held official entry is never
  // silently demoted to seeded.
  return store(keepHeldEditionFacts(held, merged, incoming, proposeOlder));
}

/** What a research's editions landed as (#510 S6), judged on the row AS STORED: each edition this read
 *  landed official AND that the stored row holds official (its host and backed dates are the row's),
 *  each one that did not (with every reason), and the row's official entries this read did not land. */
export interface EditionLandingReport {
  profileKey: string;
  official: Array<{ edition: string; host: string; effectiveDate: boolean; mandatoryDate: boolean }>;
  seeded: Array<{ edition: string; reasons: string[] }>;
  /** Official entries on the stored row this read did not land official (a seeded, other-host or older
   *  read did not replace them, or #578 kept them). */
  kept: string[];
}

function editionLandingReport(row: JurisdictionCodeProfile, landed: { profile: JurisdictionCodeProfile; landings: Map<CodeEdition, EditionLanding> }): EditionLandingReport {
  const official: EditionLandingReport["official"] = [];
  const seeded: EditionLandingReport["seeded"] = [];
  const label = (c: CodeEdition) => `${c.code} ${c.edition}`.trim();
  const keyOf = (c: CodeEdition) => `${label(c)}|${c.sourceUrl ?? ""}`;
  const sameEdition = (s: CodeEdition, c: CodeEdition) => s.code === c.code && String(s.edition) === String(c.edition);
  const dedupe = (rs: string[]) => rs.filter((r, i, a) => a.indexOf(r) === i);
  const landedOfficial = new Set<string>();
  for (const [c, l] of landed.landings) {
    const stored = row.adoptedCodes.find((s) => sameEdition(s, c) && String(s.sourceUrl ?? "") === String(c.sourceUrl ?? ""));
    if (!stored) {
      // The same edition from ANOTHER source is still on the row: say which, not "kept what it holds".
      const other = row.adoptedCodes.find((s) => sameEdition(s, c));
      const otherFrom = other ? (other.officialSource ? `, official from ${other.officialSource.host}` : other.sourceUrl ? `, cited to ${sourceHostOf(String(other.sourceUrl)) || "another source"}` : "") : "";
      seeded.push({ edition: label(c), reasons: dedupe([...l.reasons, other ? `not stored from this page: the row keeps its own ${label(other)} entry${otherFrom}` : "not stored: the row kept what it holds for this family"]) });
      continue;
    }
    if (l.tier === "official" && stored.officialSource) {
      landedOfficial.add(keyOf(stored));
      official.push({ edition: label(c), host: stored.officialSource.host, effectiveDate: stored.officialSource.effectiveDate, mandatoryDate: stored.officialSource.mandatoryDate });
    } else if (l.tier === "official") {
      seeded.push({ edition: label(c), reasons: ["landed official, but no official citation on the stored row backs the stored entry"] });
    } else {
      seeded.push({ edition: label(c), reasons: l.reasons });
    }
  }
  const kept = row.adoptedCodes.filter((c) => c.officialSource && !landedOfficial.has(keyOf(c))).map((c) => `${label(c)} (from ${c.officialSource!.host})`);
  return { profileKey: row.key, official, seeded, kept };
}

/**
 * LAND EACH RESEARCHED EDITION (#510 S6) through editionLanding.landEdition: official only on a page
 * this process read (`pages`), on the jurisdiction's own official host, with a quote in those bytes that
 * names the edition's year bound to its code. Any edition citation the research itself carried is
 * dropped first: a tier arriving any other way than this landing is never kept.
 */
function landResearchedEditions(db: AppDb, profile: JurisdictionCodeProfile, pages: RetrievedSourcePage[]): { profile: JurisdictionCodeProfile; landings: Map<CodeEdition, EditionLanding> } {
  const byPage = new Map(pages.map((p) => [pageKey(p.url), p]));
  const state = text(profile.state);
  const ahj = text(profile.ahj);
  const hosts = ahj ? personVerifiedAuthorityHostsSync(db, state, ahj) : [];
  const model = stateAdoptionModel(db, state) ?? adoptionModelOf(profile.adoptionModel);
  const citations = (profile.citations ?? []).filter((c) => c.kind !== "edition_research" && !String(c.field ?? "").startsWith("adoptedCodes."));
  const landings = new Map<CodeEdition, EditionLanding>();
  const adoptedCodes = (profile.adoptedCodes ?? []).map((raw) => {
    const { officialSource: _o, ...c } = raw;
    const fam = codeFamilyOf(c);
    const page = c.sourceUrl ? byPage.get(pageKey(c.sourceUrl)) : undefined;
    const land = landEdition(c, page ? { text: page.text, fetchedAt: page.fetchedAt } : undefined, {
      state, ahj, ...(fam ? { familyModel: familyAdoptionModel(model, fam) } : {}), ownHosts: hosts, verifiedAuthorityHosts: hosts,
    });
    landings.set(c, land);
    citations.push(...land.citations);
    return c;
  });
  return { profile: { ...profile, adoptedCodes, citations }, landings };
}

/** Pages read to confirm official editions, per research (each on the reader's politeness and budget). */
export const EDITION_OFFICIAL_CONFIRM_MAX_READS = 6;

/**
 * READ EACH EDITION'S SOURCE PAGE ONCE (#510 S6) when it could land official there: an official host
 * that is the jurisdiction's own (editionSourceFitsJurisdiction), with a quote to find. One try per
 * page; a failed read is logged and the edition lands seeded. Never throws.
 */
export async function readEditionSourcePages(
  db: AppDb, profile: Pick<JurisdictionCodeProfile, "state" | "ahj" | "adoptedCodes">, reader: PageReader | null,
): Promise<{ pages: RetrievedSourcePage[]; log: Array<{ url: string; ok: boolean; reason: string }> }> {
  const pages: RetrievedSourcePage[] = [];
  const log: Array<{ url: string; ok: boolean; reason: string }> = [];
  if (!reader) return { pages, log };
  const state = text(profile.state);
  const ahj = text(profile.ahj);
  const hosts = ahj ? personVerifiedAuthorityHostsSync(db, state, ahj) : [];
  const urls = [...new Set((profile.adoptedCodes ?? [])
    .filter((c) => text(c.quote) && c.sourceUrl && isOfficialSourceHost(c.sourceUrl, hosts)
      && editionSourceFitsJurisdiction(c.sourceUrl, text(c.quote), { state, ahj, ownHosts: hosts, familyModel: "statewide_uniform" }, c).fits)
    .map((c) => String(c.sourceUrl)))];
  for (const url of urls.slice(0, EDITION_OFFICIAL_CONFIRM_MAX_READS)) {
    try {
      const page = await reader.read(url);
      const fetchedAt = nowIso();
      log.push({ url, ok: page.ok, reason: String(page.reason || "").slice(0, 160) });
      if (page.ok && page.text) pages.push({ url, text: page.text, fetchedAt });
    } catch (err) {
      log.push({ url, ok: false, reason: (err instanceof Error ? err.message : String(err)).slice(0, 160) });
    }
  }
  return { pages, log };
}

// --- A REFRESH NEVER MAKES A ROW WORSE (#578) ---------------------------------------------------
//
// Accuracy re-score, 2026-12-04: re-running code research on 7 state rows that held the shipped,
// source-verified reference made 6 of them worse. One state's electrical code went back from its 2026
// rules to a 2023 edition and its building codes were written as ordinals ("10th"); one lost its
// mechanical and plumbing families; one lost its effective dates and its energy family; one lost its
// phase-in end (mandatory) dates. mergeResearchIntoRow replaces a machine-owned family wholesale, so a
// narrower or less-dated answer SUBSTITUTED for a fuller one.
//
// A research result never drops a family, a date, a previous edition or a phase-in end the row holds
// unless the result cites a source that STATES the change (its own quote names the new edition or
// date). Per family the row holds (sourced machine-owned entries: the reference or a grounded research
// with its source URL; an import or a person's entry is already kept; a memory-era entry with no origin
// or source is still replaced as before):
//   · the research is silent on the family, or retires it as "local" when the row's own adoption
//     model already said local -> the held entries stay (the research said nothing new about it);
//   · the same edition -> the held entry stays the base: a field it lacks is filled from the
//     research; a date or previous edition the research states differently replaces the held one only
//     when the research's quote states that value;
//   · an OLDER edition, or one not comparable (an ordinal where the row holds a year) -> the held
//     entries stay: research never moves a family backwards or re-spells it;
//   · a NEWER edition -> lands only when its quote names that edition, and then records the held
//     edition as its previous edition when it states none; otherwise the held entries stay.
// A family the row does not hold lands as research found it (an AHJ's local edition is added).

const yearOf = (e: unknown): number => { const m = /\b(19|20)\d{2}\b/.exec(String(e ?? "")); return m ? Number(m[0]) : NaN; };
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** Does the quote state this ISO date ("2026-08-01", "August 1, 2026", "Aug. 1, 2026", "1 August 2026", "8/1/2026")? */
export function quoteStatesDate(quote: unknown, iso: unknown): boolean {
  const q = String(quote ?? "").toLowerCase().replace(/\s+/g, " ");
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? "").trim());
  if (!q || !m) return false;
  const [y, mo, d] = [m[1], Number(m[2]), Number(m[3])];
  if (q.includes(m[0])) return true;
  const month = MONTHS[mo - 1];
  if (!month) return false;
  const mon = `(?:${month}|${month.slice(0, 3)}\\.?)`;
  const pats = [
    `\\b${mon}\\s+0?${d}(?:st|nd|rd|th)?,?\\s+${y}\\b`,
    `\\b0?${d}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${mon},?\\s+${y}\\b`,
    `\\b0?${mo}[/.-]0?${d}[/.-](?:${y}|${y.slice(2)})\\b`,
  ];
  return pats.some((p) => new RegExp(p, "i").test(q));
}
/** A date's year is not an edition: "2021 IRC effective January 1, 2024" does not state a 2024 edition. */
const MONTH_WORD = `(?:${MONTHS.map((m) => `${m}|${m.slice(0, 3)}\.?`).join("|")})`;
const DATE_SPANS = new RegExp([
  String.raw`\b\d{4}-\d{2}-\d{2}\b`,
  String.raw`\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b`,
  String.raw`\b${MONTH_WORD}\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}\b`,
  String.raw`\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH_WORD},?\s+\d{4}\b`,
  // A month and year ("January 2024", "Jan. 2024"), a month/year ("1/2024") and a year range ("the
  // 2024-2025 cycle") are dates too (review of PR #595).
  String.raw`\b${MONTH_WORD},?\s+\d{4}\b`,
  // (a slash only, and a month number: "NFPA 70-2023" is a code and its edition, not a date)
  String.raw`\b(?:0?[1-9]|1[0-2])/\d{4}\b`,
  String.raw`\b\d{4}\s*(?:-|–|—|to|through)\s*\d{2,4}\b`,
].join("|"), "gi");
/** The model codes' own abbreviations: a year beside one names an edition. A state's own code
 *  (ORSC, "780 CMR") is named by the entry itself (its code, title, basedOn). */
const MODEL_CODE_WORDS = ["IRC", "IBC", "IFC", "IECC", "IEBC", "IMC", "IPC", "IFGC", "IPMC", "ISPSC", "IWUIC", "IgCC", "IZC", "IPSDC", "NEC", "NFPA", "UPC", "UMC", "USBC", "CMR", "ASHRAE", "ASCE", "NESC"];
const reEscape = (v: string): string => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The names a quote may call this entry by: its code, its title, the model code it is built on
 *  (years stripped), and the model codes' abbreviations. */
function editionNames(entry?: Partial<CodeEdition>): string[] {
  const out = new Set<string>(MODEL_CODE_WORDS);
  for (const v of [entry?.code, entry?.title, entry?.basedOn]) {
    const t = String(v ?? "").replace(/\((?:[^()]*)\)/g, " ").replace(/\b(?:19|20)\d{2}\b/g, " ").replace(/\s+/g, " ").trim();
    if (t.length >= 2) out.add(t);
  }
  return [...out].sort((a, b) => b.length - a.length);
}
/** Does the quote state this edition? A year counts only OUTSIDE any date and NEXT TO a code's name
 *  ("the 2024 IRC", "IRC 2024", "NFPA 70-2023", "the 2021 edition of the IBC", "the 2024 New Mexico
 *  Plumbing Code", "NFPA 1, 2021 edition"). A year that sits elsewhere in the sentence ("the 2021 IRC
 *  was adopted in 2024", "applies during the 2024-2025 cycle") is not an edition (review of PR #595).
 *  An edition that is not a year (an ordinal) must appear literally. */
function quoteStatesEdition(quote: unknown, edition: unknown, entry?: Partial<CodeEdition>): boolean {
  const q = String(quote ?? "").replace(DATE_SPANS, " ").replace(/\s+/g, " ");
  const y = yearOf(edition);
  if (Number.isNaN(y)) {
    const e = String(edition ?? "").trim();
    return !!e && q.toLowerCase().includes(e.toLowerCase());
  }
  const names = editionNames(entry).map(reEscape).join("|");
  // Case-sensitive on purpose: "IRC" is a code, and in an all-caps quote a spelled-out name still
  // ends in "CODE". A capitalized run ending in "Code" ("the 2024 New Mexico Plumbing Code") is a name.
  const named = String.raw`(?:${names}|(?:[A-Z][\w.&'-]*\s+){0,6}(?:Codes?|CODES?))`;
  const after = new RegExp(String.raw`\b${y}\s*(?:editions?\b\s*(?:of\s+(?:the\s+)?)?)?(?:${named})(?!\w)`);
  const editionWord = new RegExp(String.raw`\b${y}\s+editions?\b`, "i");
  const before = new RegExp(String.raw`(?:${named})\s*(?:\d+\s*)?[,(:-]?\s*(?:editions?\s+)?${y}\b`);
  return after.test(q) || editionWord.test(q) || before.test(q);
}
const blankValue = (v: unknown): boolean => v === undefined || v === null || String(v).trim() === "";
const HELD_FIELDS = ["effectiveDate", "mandatoryDate", "previousEdition"] as const;

/** The held entry, its blanks filled from the research's same-edition entry, its stated dates taken
 *  only where the research's quote states them. */
function mergeSameEdition(have: CodeEdition, found: CodeEdition): CodeEdition {
  const out: CodeEdition = { ...have };
  for (const k of ["title", "basedOn", "sourceUrl", "quote"] as const) if (blankValue(out[k]) && !blankValue(found[k])) out[k] = found[k];
  for (const k of HELD_FIELDS) {
    const theirs = found[k];
    if (blankValue(theirs)) continue;
    if (blankValue(out[k])) { out[k] = theirs; continue; }
    if (String(out[k]).trim() === String(theirs).trim()) continue;
    const stated = k === "previousEdition" ? quoteStatesEdition(found.quote, theirs, found) : quoteStatesDate(found.quote, theirs);
    if (stated) out[k] = theirs;
  }
  return out;
}

/** mergeResearchIntoRow's result, with every held family / date / previous edition / phase-in end the
 *  research did not state a change to put back (see above).
 *  AN OLDER EDITION ITS OWN SOURCE STATES (review of PR #595) still never lands on its own, but it is
 *  not dropped in silence either: the held row may be the wrong one (a bad reference, an earlier
 *  research). `onOlderStated` receives every such cited, quote-stated entry (one call, per family the
 *  research's entries) so the caller records a proposal a person decides. */
export function keepHeldEditionFacts(existing: JurisdictionCodeProfile, merged: JurisdictionCodeProfile, incoming: JurisdictionCodeProfile, onOlderStated?: (found: CodeEdition[]) => void): JurisdictionCodeProfile {
  const olderStated: CodeEdition[] = [];
  // Only a SOURCED machine-owned entry is held this way (the reference, or a grounded research with its
  // source). A memory-era entry with no origin or no source is replaced by grounded research as before.
  const held = existing.adoptedCodes.filter((c) => researchOwnedEntry(c) && !!c.origin && !blankValue(c.sourceUrl));
  const families = [...new Set(held.map((c) => codeFamilyOf(c)).filter((f): f is CodeFamily => !!f))];
  if (!families.length) return merged;
  let codes = [...merged.adoptedCodes];
  const kept: string[] = [];
  for (const f of families) {
    const have = held.filter((c) => codeFamilyOf(c) === f);
    const now = codes.filter((c) => codeFamilyOf(c) === f);
    // An import or a person's entry already holds the family: mergeResearchIntoRow kept it; nothing to do.
    if (now.some((c) => !researchOwnedEntry(c))) continue;
    // AN OFFICIAL ENTRY THE MERGE KEPT (#510 S6, rule 3) is refreshed only from its own host:
    // mergeResearchIntoRow kept it whole against a seeded or other-host read, and nothing of that read
    // (not even a date) is merged into it here.
    if (now.some((c) => existing.adoptedCodes.includes(c) && officialEditionSourceOf(existing.citations, c))) continue;
    const others = codes.filter((c) => codeFamilyOf(c) !== f);
    const found = incoming.adoptedCodes.filter((c) => codeFamilyOf(c) === f);
    if (!now.length) {
      // Dropped. Only a research that STATES the family is local where the row did not say so retires it.
      const saysLocalNow = !incoming.ahj && familyAdoptionModel(incoming.adoptionModel, f) === "local_adoption";
      const saidLocal = familyAdoptionModel(existing.adoptionModel, f) === "local_adoption";
      if (saysLocalNow && !saidLocal && !found.length) continue;
      codes = [...others, ...have];
      kept.push(`${f} (dropped)`);
      continue;
    }
    if (!found.length) continue;
    const base = have.reduce((a, b) => ((yearOf(b.edition) || 0) > (yearOf(a.edition) || 0) ? b : a));
    const next = found.reduce((a, b) => ((yearOf(b.edition) || 0) > (yearOf(a.edition) || 0) ? b : a));
    const hy = yearOf(base.edition);
    const ny = yearOf(next.edition);
    const sameEdition = (!Number.isNaN(hy) && hy === ny) || (Number.isNaN(hy) && Number.isNaN(ny) && String(base.edition).trim().toLowerCase() === String(next.edition).trim().toLowerCase());
    // #510 S6: an edition this research LANDED OFFICIAL (its quote affirms that very edition, read in
    // the bytes of the jurisdiction's own page) states it; its page and quote are what back it.
    const nextOfficial = !!officialEditionSourceOf(incoming.citations ?? [], next);
    let landed: CodeEdition[];
    if (sameEdition) {
      // The held entry stays the base (its dates and previous edition kept, #578). An official read of
      // the same edition over a held entry that is NOT official brings its own page and quote, so its
      // official citation backs the entry (rule 3: an official read replaces a seeded one); a held
      // official entry keeps its own page, whose citations still back it and its dates.
      const same = mergeSameEdition(base, next);
      const officialRead = nextOfficial && !officialEditionSourceOf(existing.citations, base);
      landed = [...have.filter((c) => c !== base), officialRead ? { ...same, sourceUrl: next.sourceUrl, quote: next.quote } : same];
      if (HELD_FIELDS.some((k) => !blankValue(base[k]) && blankValue(next[k]))) kept.push(`${f} (dates)`);
    } else if (!Number.isNaN(hy) && (Number.isNaN(ny) || ny < hy)) {
      // Research never moves a family backwards on its own, even on an official read: an older edition
      // its source states (or that landed official) goes to a person as a proposal.
      landed = have;
      const stated = !Number.isNaN(ny) && !blankValue(next.sourceUrl) && (nextOfficial || quoteStatesEdition(next.quote, next.edition, next));
      if (stated) olderStated.push(...found);
      kept.push(`${f} (${editionLabel(base)} over ${editionLabel(next)}${stated ? ", proposed to a person" : ""})`);
    } else if (nextOfficial || quoteStatesEdition(next.quote, next.edition, next)) {
      landed = now.map((c) => (c === next || (c.code === next.code && c.edition === next.edition)) && blankValue(c.previousEdition) ? { ...c, previousEdition: base.edition } : c);
    } else {
      landed = have;
      kept.push(`${f} (${editionLabel(next)} not stated by its source)`);
    }
    codes = [...others, ...landed];
  }
  if (kept.length) logger.info("code-profiles", `${existing.state}/${existing.ahj || "(state default)"}: research kept the row's ${kept.join(", ")} — a refresh never drops what the row holds unless its source states the change`);
  if (olderStated.length && onOlderStated) onOlderStated(olderStated);
  // #510 S6: edition citations follow the entries on the final row (editionCitationsFor), so an entry put
  // back here brings its official citation back with it, and one taken out leaves with its own.
  const editionPool = [...existing.citations, ...(incoming.citations ?? [])];
  return { ...merged, adoptedCodes: codes, citations: [...merged.citations.filter((c) => c.kind !== "edition_research"), ...editionCitationsFor(editionPool, codes)] };
}

/** Research codes are machine-owned: every entry is marked (a research result can never carry an
 *  "operator" origin — that is a person's statement, and reads outrank the state with it). An
 *  AHJ-level result keeps only the families it was ASKED for — the job's families, else the state's
 *  local-adoption families when its model is known — never a uniform family, and no state-level
 *  facts. An entry whose family cannot be decided is kept (it claims no family's edition). */
function scopeResearchToLayer(db: AppDb, profile: JurisdictionCodeProfile, askedFamilies?: CodeFamily[]): JurisdictionCodeProfile {
  const origin: CodeEdition["origin"] = provenanceOf(profile)?.method === "reference_truth" ? "reference" : "research";
  let adoptedCodes: CodeEdition[] = (profile.adoptedCodes ?? []).map((c) => ({ ...c, origin, ...(c.family || !codeFamilyOf(c) ? {} : { family: codeFamilyOf(c) }) }));
  if (!String(profile.ahj || "").trim()) return { ...profile, adoptedCodes };
  const model = stateAdoptionModel(db, profile.state);
  const scope = askedFamilies?.length ? askedFamilies : model ? ahjResearchFamilies(model) : undefined;
  // THE STATE'S OWN SOURCE IS NOT A LOCAL ADOPTION (MF2/MF3 b). An AHJ research that read the state
  // statute / the state agency's page and returned the state's floor as the city's edition (Venus:
  // the Texas statute's "IRC as it existed May 1, 2012") is the state layer restated — never stored
  // on the city's row, where it would sit beside the city's cited 2021 IBC as its residential code.
  let stateHosts = new Set<string>();
  try {
    const stateRow = db.get<Row>("SELECT payload_json FROM jurisdiction_code_profiles WHERE profile_key = ?", [codeProfileKey({ state: profile.state, ahj: "" })]);
    const stateCodes = stateRow ? mapRow({ ...stateRow, profile_key: "" }).adoptedCodes : [];
    stateHosts = stateLayerHosts([...stateCodes, ...(referenceStateAdoption(profile.state)?.adoptedCodes ?? [])]);
  } catch { stateHosts = new Set<string>(); }
  const uniform: string[] = [];
  const unasked: string[] = [];
  const stateSourced: string[] = [];
  adoptedCodes = adoptedCodes.filter((c) => {
    const f = codeFamilyOf(c);
    if (!f) return true;
    if (familyAdoptionModel(model, f) === "statewide_uniform") { uniform.push(editionLabel(c)); return false; }
    if (scope && !scope.includes(f)) { unasked.push(editionLabel(c)); return false; }
    const host = hostOf(c.sourceUrl);
    if (host && stateHosts.has(host)) { stateSourced.push(`${editionLabel(c)} (${host})`); return false; }
    return true;
  });
  if (uniform.length) logger.info("code-profiles", `${profile.state}/${profile.ahj}: dropped ${uniform.join(", ")} — the state adopts ${uniform.length === 1 ? "that family" : "those families"} uniformly; the AHJ reads the state's edition`);
  if (unasked.length) logger.info("code-profiles", `${profile.state}/${profile.ahj}: dropped ${unasked.join(", ")} — outside the families this research was asked for (${scope!.join(", ") || "none"}); the AHJ reads the state's edition there`);
  if (stateSourced.length) logger.info("code-profiles", `${profile.state}/${profile.ahj}: dropped ${stateSourced.join(", ")} — cited to the STATE layer's own source, so it states the state's rule, not a local adoption`);
  const { adoptionModel: _a, upcoming: _u, ...rest } = profile;
  return { ...rest, adoptedCodes };
}

/** Is this stored code entry machine-owned (a later grounded research may replace it)? Research,
 *  the reference seed, and legacy entries with no origin (memory-era research). Operator imports
 *  and edits are not. */
function researchOwnedEntry(c: CodeEdition): boolean {
  if (c.origin) return c.origin === "research" || c.origin === "reference";
  return !attributedEntry(c);
}

/**
 * MERGE, NOT REPLACE. What a grounded research adds to an existing seeded row:
 *   adoptedCodes    — for each family the research found, the row's machine-owned entries of that
 *                     family are replaced; operator-imported entries are kept and win their family.
 *   designCriteria, prescriptive — BLANK fields only (an AHJ correction, the lookup, an operator
 *                     import put the others there).
 *   amendments, fireSetbacks, citations — the row's kept; research amendments/citations appended
 *                     (deduped); research fireSetbacks only when the row has none.
 *   adoptionModel, upcoming, researchProvenance — research-owned: the research's.
 */
export function mergeResearchIntoRow(existing: JurisdictionCodeProfile, incoming: JurisdictionCodeProfile): JurisdictionCodeProfile {
  const fam = (c: CodeEdition) => codeFamilyOf(c);
  const incomingFamilies = new Set(incoming.adoptedCodes.map(fam).filter((f): f is CodeFamily => !!f));
  const keptImports = existing.adoptedCodes.filter((c) => !researchOwnedEntry(c));
  const importFamilies = new Set(keptImports.map(fam).filter((f): f is CodeFamily => !!f));
  // A state layer that says a family is LOCAL (no state edition — Arizona's residential code) also
  // retires a machine-owned state entry for it: the memory-era "IRC 2018" on Arizona's row said the
  // state adopts one, which is exactly what the research found it does not.
  const localAtState = (f: CodeFamily) => !incoming.ahj && familyAdoptionModel(incoming.adoptionModel, f) === "local_adoption";
  // AN OFFICIAL EDITION IS REFRESHED ONLY FROM ITS OWN HOST (#510 S6, rule 3). A family whose
  // machine-owned entry on the row was read official keeps it unless EVERY incoming entry of that
  // family landed official from the same host: a seeded read never replaces it, and neither does an
  // official read from another host (a person sorts that out). An official read replaces a seeded entry.
  const officialOn = (row: JurisdictionCodeProfile, c: CodeEdition) => officialEditionSourceOf(row.citations, c);
  const keepOfficial = new Set<CodeFamily>();
  for (const f of CODE_FAMILIES) {
    const onRow = existing.adoptedCodes.filter((c) => researchOwnedEntry(c) && fam(c) === f).map((c) => officialOn(existing, c)).filter((o): o is NonNullable<typeof o> => !!o);
    if (!onRow.length) continue;
    const found = incoming.adoptedCodes.filter((c) => fam(c) === f).map((c) => officialOn(incoming, c));
    const sameHostRefresh = found.length > 0 && found.every((o) => !!o && onRow.some((r) => r.host === o.host));
    if (!sameHostRefresh && (incomingFamilies.has(f) || localAtState(f))) keepOfficial.add(f);
  }
  const keptResearch = existing.adoptedCodes.filter((c) => researchOwnedEntry(c) && (() => {
    const f = fam(c);
    if (f && keepOfficial.has(f)) return true;
    return f ? !incomingFamilies.has(f) && !localAtState(f) : !incoming.adoptedCodes.some((n) => normCodeToken(n.code) === normCodeToken(c.code));
  })());
  const added = incoming.adoptedCodes.filter((c) => {
    const f = fam(c);
    return !(f && (importFamilies.has(f) || keepOfficial.has(f)));
  });
  const adoptedCodes = [...keptImports, ...keptResearch, ...added];
  const fillBlanks = <T extends object>(have: T, add: T): T => {
    const out: Record<string, unknown> = { ...(have as Record<string, unknown>) };
    for (const [k, v] of Object.entries(add as Record<string, unknown>)) {
      const cur = out[k];
      if ((cur === undefined || cur === null || cur === "") && v !== undefined && v !== null && v !== "") out[k] = v;
    }
    return out as T;
  };
  const amendKey = (a: { code: string; section?: string; summary: string }) => `${a.code}|${a.section ?? ""}|${a.summary}`.toLowerCase();
  const haveAmend = new Set(existing.amendments.map(amendKey));
  const citeKey = (c: JurisdictionCodeProfile["citations"][number]) => `${c.kind ?? ""}|${c.field ?? ""}|${c.label}|${c.sourceUrl}`.toLowerCase();
  const haveCite = new Set(existing.citations.map(citeKey));
  return {
    ...existing,
    adoptedCodes,
    // An amendment already on the row keeps its check; one recorded before classification existed
    // takes the research's (a blank filled, like designCriteria below). Verified rows never get here.
    amendments: [
      ...existing.amendments.map((a) => {
        const found = a.check ? undefined : (incoming.amendments ?? []).find((n) => n.check && amendKey(n) === amendKey(a));
        return found ? { ...a, check: found.check, ...(a.sourceUrl ? {} : found.sourceUrl ? { sourceUrl: found.sourceUrl } : {}) } : a;
      }),
      ...(incoming.amendments ?? []).filter((a) => !haveAmend.has(amendKey(a))),
    ],
    designCriteria: fillBlanks(existing.designCriteria ?? {}, incoming.designCriteria ?? {}),
    prescriptive: fillBlanks(existing.prescriptive ?? {}, incoming.prescriptive ?? {}),
    fireSetbacks: existing.fireSetbacks.length ? existing.fireSetbacks : incoming.fireSetbacks ?? [],
    // A battery (ESS) rule's citation travels with its value, field by field (landResearchedEssRules,
    // mergeReferenceEssRules): appended here without its value it would back a value it never stated.
    // An edition's citations travel with the entries they back (editionCitationsFor): a replaced
    // entry's go, an added one's come, a kept one's stay.
    citations: [
      ...existing.citations.filter((c) => c.kind !== "edition_research"),
      ...(incoming.citations ?? []).filter((c) => !haveCite.has(citeKey(c)) && !String(c.field ?? "").startsWith("essRules.") && c.kind !== "edition_research"),
      ...editionCitationsFor([...existing.citations, ...(incoming.citations ?? [])], adoptedCodes),
    ],
    ...(incoming.adoptionModel ? { adoptionModel: incoming.adoptionModel } : {}),
    ...(incoming.upcoming ? { upcoming: incoming.upcoming } : {}),
    ...(incoming.researchProvenance ? { researchProvenance: incoming.researchProvenance } : {}),
  };
}

/** WHAT THE AHJ ITSELF SAID OUTRANKS RESEARCH. A value a human applied from the AHJ's own
 *  correction (citation kind "ahj_correction") survives a later research/import re-save of
 *  the row: research replaces the whole payload, and "the city told us 36 psf" must not be
 *  silently swapped for whatever a web search or a spreadsheet says next. */
function keepCorrectionCitedValues(existing: JurisdictionCodeProfile, incoming: JurisdictionCodeProfile): JurisdictionCodeProfile {
  const cited = existing.citations.filter((c) => c.kind === "ahj_correction" && typeof c.field === "string");
  // A value the narrow design-criteria LOOKUP filled (cited, web-grounded) survives a later full
  // research that says nothing about that field — research fills its blanks, never erases them.
  // Unlike an AHJ-stated value, a value the new research DOES carry replaces it — unless the lookup
  // read it on the jurisdiction's own OFFICIAL page (#683): a seeded research never replaces an
  // official value (only an official read from the same host does, mergeResearchedDesignCriteria).
  const looked = existing.citations.filter((c) => c.kind === "design_criteria_research" && typeof c.field === "string");
  if (looked.length) {
    const dc: Record<string, unknown> = { ...(incoming.designCriteria ?? {}) };
    const cites = [...(incoming.citations ?? [])];
    for (const c of looked) {
      const [block, field] = String(c.field).split(".");
      if (block !== "designCriteria") continue;
      const had = (existing.designCriteria as Record<string, unknown>)[field];
      const now = dc[field];
      const official = !!officialCitationFor(existing.citations, String(c.field));
      if (had === undefined || had === null || had === "" || (!official && now !== undefined && now !== null && now !== "")) continue;
      dc[field] = had;
      if (official) {
        // The official citation is the one that backs the field: the research's own for it goes.
        if (!officialCitationFor([c], String(c.field))) continue;
        for (let i = cites.length - 1; i >= 0; i--) if (cites[i].field === c.field) cites.splice(i, 1);
        cites.push(c);
      } else if (!cites.some((x) => x.kind === c.kind && x.field === c.field)) cites.push(c);
    }
    incoming = { ...incoming, designCriteria: dc as JurisdictionDesignCriteria, citations: cites };
  }
  if (!cited.length) return incoming;
  const out: JurisdictionCodeProfile = {
    ...incoming,
    designCriteria: { ...(incoming.designCriteria ?? {}) },
    prescriptive: { ...(incoming.prescriptive ?? {}) },
    citations: [...(incoming.citations ?? [])],
  };
  for (const c of cited) {
    const [block, field] = String(c.field).split(".");
    if (block !== "designCriteria" && block !== "prescriptive") continue;
    const had = (existing[block] as Record<string, unknown>)[field];
    if (had === undefined || had === null || had === "") continue;
    (out[block] as Record<string, unknown>)[field] = had;
    if (!out.citations.some((x) => x.kind === "ahj_correction" && x.field === c.field)) out.citations.push(c);
  }
  return out;
}

/** Human verification: the operator confirmed the values against official sources. */
export function saveVerifiedCodeProfile(db: AppDb, profile: JurisdictionCodeProfile, verifiedBy: string): JurisdictionCodeProfile {
  const saved = upsert(db, profile, { confidence: "verified", verifiedBy });
  addAuditLog(db, null, "human", verifiedBy || "operator", "code_profile.verified", {
    key: saved.key, state: saved.state, ahj: saved.ahj,
  });
  return saved;
}

/** Merge the jurisdiction's profile over model-code defaults into the context
 *  the rule engines consume. Never throws; missing table → defaults. */
export function resolveEffectiveCodeContext(db: AppDb, state: string, ahj: string): EffectiveCodeContext {
  let profile: JurisdictionCodeProfile | null = null;
  try { profile = getCodeProfile(db, { state, ahj }); } catch { profile = null; }
  let approvedDesigns: ApprovedDesignObservation[] = [];
  try { approvedDesigns = listApprovedDesignObservations(db, state, ahj); } catch { approvedDesigns = []; }
  const built = buildCodeContext(state, ahj, profile, approvedDesigns);
  let ahjCorrections: CommonCorrectionPattern[] = [];
  try { ahjCorrections = listAhjCorrectionPatterns(db, state, ahj); } catch { ahjCorrections = []; }
  const ctx = ahjCorrections.length ? { ...built, ahjCorrections } : built;
  // The gate words "criteria not on file" from where the lookup stands (queued, running, ran and
  // found nothing). A READ of job_queue — this runs on page-load read paths that write nothing.
  let designLookup: DesignCriteriaLookupProgress | undefined;
  try { designLookup = readDesignLookupProgress(db, state, ahj); } catch { designLookup = undefined; }
  const withLookup = designLookup ? { ...ctx, designLookup } : ctx;
  let reviewRules: JurisdictionReviewRule[] = [];
  try { reviewRules = listApprovedReviewRules(db, state, ahj); } catch { reviewRules = []; }
  const withRules = reviewRules.length ? { ...withLookup, reviewRules } : withLookup;
  // A READ like the rest: a database without the table (an old file opened read-only) has none.
  let agencyAsks: AgencyReviewAsk[] = [];
  try { agencyAsks = listAgencyReviewAsks(db, state, ahj); } catch { agencyAsks = []; }
  return agencyAsks.length ? { ...withRules, agencyAsks } : withRules;
}

/**
 * The APPROVED review rules of ONE jurisdiction (#146). Never fuzzy: the exact profile key, or the
 * SAME jurisdiction under another label (sameJurisdictionName: "City of Plano" / "Plano") — never a
 * neighbour whose name merely resembles it. A proposed rule is never returned. Read-only.
 */
export function listApprovedReviewRules(db: AppDb, state: string, ahj: string): JurisdictionReviewRule[] {
  const st = String(state || "").trim();
  const name = String(ahj || "").trim();
  if (!st || !name) return [];
  const key = codeProfileKey({ state: st, ahj: name });
  return db
    .query<Record<string, unknown>>("SELECT * FROM jurisdiction_review_rules WHERE LOWER(state) = ? AND status = 'approved' ORDER BY created_at", [st.toLowerCase()])
    .filter((row) => String(row.profile_key) === key || sameJurisdictionName(name, String(row.ahj ?? ""), st))
    .map(reviewRuleFromRow)
    .filter((r): r is JurisdictionReviewRule => r !== null && r.status === "approved");
}

/**
 * THE PERMIT PATH, DECIDED WITH THIS JURISDICTION'S OWN RULES.
 *
 * resolvePermitPath is pure and has no database, so on its own it can only offer Oregon's
 * screen (for Oregon) or an honest "unknown". This is the seam that hands it the
 * jurisdiction's researched prescriptive limits, so a Florida or Ohio project can be
 * routed by FLORIDA's or OHIO's published rule instead of waiting on a human forever.
 *
 * It also closes the loop the operator asked for — "ensuring the LLM can look up as needed
 * when it encounters a new one": touching an un-profiled jurisdiction queues the research
 * that fills these limits in, so the second project in Cape Coral is answered even though
 * the first one had to be confirmed by hand.
 *
 * Every db-holding caller should prefer this over the bare resolver.
 */
export function resolvePermitPathForProject(
  db: AppDb,
  project: ProjectRecord,
): ReturnType<typeof resolvePermitPath> {
  let limits: PrescriptiveLimits | undefined;
  let limitsTier: "seeded" | "verified" | undefined;
  try {
    const profile = getCodeProfile(db, { state: project.state, ahj: project.ahj });
    limits = profile?.prescriptive;
    // A person-verified profile's limits overlay the jurisdiction's permit-path record (draft 14).
    limitsTier = profile ? profile.confidence : undefined;
    // No profile at all for a jurisdiction we are actually filing in → go find out.
    // ensureCodeProfilesResearched owns its own dedupe and 6-hour backoff.
    if (!profile) ensureCodeProfilesResearched(db, project.state, project.ahj);
  } catch { /* research is best-effort; never break a path resolution */ }
  return resolvePermitPath(project, { limits, limitsTier });
}

/** Pure context builder (also used by tests and the Oregon-constants fallback). */
export function buildCodeContext(state: string, ahj: string, profile: JurisdictionCodeProfile | null, approvedDesigns: ApprovedDesignObservation[] = []): EffectiveCodeContext {
  const verified = profile?.confidence === "verified";
  const adopted = profile?.adoptedCodes?.length ? profile.adoptedCodes : MODEL_CODE_DEFAULTS;
  const source: EffectiveCodeContext["source"] = !profile ? "defaults" : verified ? "verified" : "seeded";
  return {
    state, ahj, source, verified, profile, approvedDesigns,
    adoptedCodes: adopted,
    amendments: profile?.amendments ?? [],
    designCriteria: profile?.designCriteria ?? {},
    prescriptive: profile?.prescriptive ?? {},
    fireSetbacks: profile?.fireSetbacks ?? [],
    citationFor(code: string, section: string, title: string, fallback?: CodeReference): CodeReference {
      // The entry filed under the asked code, else — for a model code — the state code BUILT ON it
      // (Oregon's fire code is the OFC, built on the IFC: an "IFC" citation there is the OFC's).
      // Never the IRC: a state residential code may renumber, and residentialCodeRef owns that map.
      const asked = normCodeToken(code);
      const edition = adopted.find((e) => e.code.toUpperCase() === code.toUpperCase())
        ?? (asked !== "IRC" ? adopted.find((e) => normCodeToken(e.code) !== asked && modelBaseOf(e) === asked) : undefined);
      // ONE STATE'S CODE IS NOT ANOTHER'S AUTHORITY.
      //
      // The rules pass Oregon fallbacks (ORSC/OSSC sections, oregon.gov/bcd worksheet
      // links) because they were written for Oregon. Two paths carried those into other
      // states' documents, both confirmed by audit on 2026-09-22:
      //   · a family with no adopted edition returns the fallback VERBATIM, so a Cape
      //     Coral finding cited the Oregon Residential Specialty Code as its authority;
      //   · a MODEL-CODE default (NEC/IRC/IBC/IFC, which always match, which is why the
      //     honest "no adopted-code data" branch below was unreachable) carries no URL of
      //     its own, so `edition.sourceUrl || fallback?.sourceUrl` reached past it and
      //     hyperlinked Oregon BCD as the source for a Florida NEC citation.
      // Outside Oregon an Oregon source is dropped rather than shown, and the citation
      // says it is unconfirmed. Losing a link is a smaller harm than a wrong authority
      // on a document a Florida plans examiner reads.
      const foreignOregonSource = (value: string): boolean =>
        state.trim().toUpperCase() !== "OR" && /oregon|\bor\.gov\b|\bbcd\b|orsc|ossc|oar\s*918/i.test(value || "");
      const safeUrl = (value: string | undefined): string => (value && !foreignOregonSource(value) ? value : "");

      if (!edition) {
        if (fallback && !foreignOregonSource(`${fallback.code} ${fallback.sourceUrl} ${fallback.adoptionScope}`)) return fallback;
        return {
          code, section, title,
          adoptionScope: `Verify the adopted edition with ${ahj || state || "the jurisdiction"}.`,
          sourceUrl: "",
          note: fallback
            ? `No adopted-code data for ${ahj || state || "this jurisdiction"} — and the reference this rule carries is Oregon's, which is not authority here. Confirm the local code cycle and amendments.`
            : "No adopted-code data for this jurisdiction — confirm the local code cycle and amendments.",
        };
      }
      // Did this edition come from the jurisdiction, or is it the model-code default
      // standing in? The difference is the whole claim being made.
      const isModelDefault = !profile?.adoptedCodes?.length;
      const basis = edition.basedOn ? `, built on the ${edition.basedOn}` : "";
      // An inherited entry says WHICH layer it is (state_uniform = the city's code by law;
      // state_minimum / state_default = a state default the city has not confirmed).
      const presented = edition as PresentedCodeEdition;
      const inherited = edition.inheritedFrom === "state" && ahj
        ? (presented.layerLabel ? ` — ${presented.layerLabel}` : ` — ${state}'s statewide edition`)
        : "";
      if (!isModelDefault && (basis || inherited)) {
        return {
          code: `${edition.edition} ${edition.code}`.trim(),
          section,
          title,
          adoptionScope: verified
            ? `${ahj || state}: adopted ${edition.code} ${edition.edition}${basis}${inherited}.`
            : `${ahj || state}: ${edition.code} ${edition.edition}${basis}${inherited} (seeded — verify locally before citing as authoritative).`,
          sourceUrl: safeUrl(edition.sourceUrl) || safeUrl(fallback?.sourceUrl) || "",
          note: edition.notes || fallback?.note || "",
        };
      }
      return {
        code: `${edition.edition} ${edition.code}`.trim(),
        section,
        title,
        adoptionScope: isModelDefault
          ? `No adopted-code record for ${ahj || state || "this jurisdiction"} — showing the ${edition.code} model cycle as a placeholder. Confirm what is adopted locally before citing it.`
          : verified
            ? `${ahj || state}: adopted ${edition.code} ${edition.edition}${edition.title ? ` (${edition.title})` : ""}.`
            : `${ahj || state}: ${edition.code} ${edition.edition} (seeded — verify locally before citing as authoritative).`,
        sourceUrl: safeUrl(edition.sourceUrl) || safeUrl(fallback?.sourceUrl) || "",
        note: edition.notes || fallback?.note || "",
      };
    },
  };
}

// --- Reference seeding -------------------------------------------------------
// backend/data/reference-code-profiles.json ships known-good profiles (Oregon
// verified from the previously hardcoded constants; example counties seeded).
// Idempotent; NEVER overwrites a verified row; seeds only missing/seeded keys.
export function seedReferenceCodeProfiles(db: AppDb): void {
  try {
    const filePath = referencePath();
    if (!fs.existsSync(filePath)) return;
    const data = JSON.parse(fs.readFileSync(filePath, "utf8")) as ReferenceFile;
    referenceCache = { path: filePath, data };
    let seeded = 0;
    const ahjLayers = { merged: 0, proposed: 0 };
    for (const p of data.profiles ?? []) {
      const key = codeProfileKey(p);
      const existing = db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [key]);
      if (!existing) {
        // A dated city profile lands research-shaped (provenance + origin "reference"), so the next
        // boot sees it already carries this reference.
        upsert(db, p.asOf && String(p.ahj || "").trim() ? referenceAhjProfile(p) : p, { confidence: p.confidence === "verified" ? "verified" : "seeded", verifiedBy: p.confidence === "verified" ? "reference-seed" : undefined });
        seeded++;
        continue;
      }
      // A ROW ALREADY THERE (#561): a city's reference used to be skipped whenever any row existed
      // for it, and never reached a person. A state row is the state layer's (stateAdoptions below).
      if (!String(p.ahj || "").trim()) continue;
      const landed = seedReferenceAhjProfile(db, mapRow(existing), p);
      if (landed === "merged") ahjLayers.merged++;
      if (landed === "proposed") ahjLayers.proposed++;
    }
    if (seeded > 0) logger.info("code-profiles", `seeded ${seeded} jurisdiction code profile(s) from reference data`);
    if (ahjLayers.merged || ahjLayers.proposed) {
      logger.info("code-profiles", `reference city/county profiles: ${ahjLayers.merged} merged onto seeded rows, ${ahjLayers.proposed} proposal(s) for human-verified rows`);
    }
    const layers = seedReferenceStateAdoptions(db, data.stateAdoptions ?? []);
    if (layers.created || layers.merged || layers.proposed) {
      logger.info("code-profiles", `reference state layers: ${layers.created} created, ${layers.merged} merged onto seeded rows, ${layers.proposed} proposal(s) for human-verified rows`);
    }
  } catch (err) {
    logger.warn("code-profiles", `reference seed failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** A shipped city / county profile as a research-shaped one: provenance "reference_truth" as of its
 *  `asOf`, every edition marked origin "reference" (machine-owned: a later grounded research replaces
 *  it family by family; an operator's or an import's entry is kept). Seeded — the shipped data has no
 *  page bytes read by this process, so it never lands official (#683). */
export function referenceAhjProfile(p: ReferenceProfile): JurisdictionCodeProfile {
  const asOf = String(p.asOf || "").slice(0, 10);
  const { asOf: _a, ...rest } = p;
  return {
    ...rest, key: "", confidence: "seeded", updatedAt: "",
    adoptedCodes: (p.adoptedCodes ?? []).map((c) => ({ ...c, origin: "reference" as const })),
    amendments: p.amendments ?? [], designCriteria: p.designCriteria ?? {}, prescriptive: p.prescriptive ?? {},
    fireSetbacks: p.fireSetbacks ?? [],
    // A battery (ESS) rule's citation says the reference put it there (fieldSources origin).
    citations: (p.citations ?? []).map((c) => (String(c.field ?? "").startsWith("essRules.") && !c.kind ? { ...c, kind: "reference" as const } : c)),
    researchProvenance: { webGrounded: true, method: "reference_truth", at: asOf, notes: `Shipped reference data: each value confirmed on the cited official page as of ${asOf}.` },
  };
}

const editionYear = (e: string): number => { const m = /\b(19|20)\d{2}\b/.exec(String(e)); return m ? Number(m[0]) : NaN; };

/**
 * A SHIPPED CITY / COUNTY PROFILE ONTO THE ROW ALREADY THERE (#561), as the state layers land:
 *   a seeded row          -> merged through the research merge (machine-owned editions replaced per
 *                            family, an operator's or an import's kept, blank criteria filled) —
 *                            unless it already carries this reference or a grounded research newer
 *                            than it; the row stays seeded, so it waits on a person's Review / verify;
 *   a human-verified row  -> NEVER written (rule 3): editions (and effective dates) that differ become
 *                            a proposal a person approves or dismisses. A family the row states with a
 *                            NEWER edition than the reference is not proposed backwards.
 * A profile with no `asOf` says nothing about how current it is: left alone, as before.
 */
export function seedReferenceAhjProfile(db: AppDb, existing: JurisdictionCodeProfile, p: ReferenceProfile): "merged" | "proposed" | "skipped" {
  const asOf = String(p.asOf || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return "skipped";
  const ref = referenceAhjProfile(p);
  if (existing.confidence === "verified") {
    const newer = (c: CodeEdition): boolean => {
      const f = codeFamilyOf(c);
      const y = editionYear(c.edition);
      return !!f && existing.adoptedCodes.some((h) => codeFamilyOf(h) === f && editionYear(h.edition) > y);
    };
    const proposal = proposeEditionUpdate(db, existing, { ...ref, adoptedCodes: ref.adoptedCodes.filter((c) => !newer(c)) }, "reference");
    return proposal?.isNew ? "proposed" : "skipped";
  }
  const prov = existing.researchProvenance;
  const rowAt = String(prov?.at || "").slice(0, 10);
  if (prov?.webGrounded && rowAt && rowAt >= asOf) return "skipped";
  // The battery (ESS) rules ride the same merge, field by field (ESS data follow-up).
  upsert(db, mergeReferenceEssRules(db, mergeResearchIntoRow(existing, ref), ref), { confidence: "seeded" });
  return "merged";
}

/** The state layer a reference entry describes, as a research-shaped profile (provenance
 *  "reference_truth": every value was confirmed on the cited official page as of `asOf`). */
export function referenceStateProfile(sa: ReferenceStateAdoption): JurisdictionCodeProfile {
  const asOf = String(sa.asOf || "").slice(0, 10);
  return {
    key: "", state: String(sa.state || "").toUpperCase(), ahj: "", confidence: "seeded",
    adoptedCodes: (sa.adoptedCodes ?? []).map((c) => ({ ...c, origin: "reference" as const })),
    amendments: [], designCriteria: {}, prescriptive: {}, fireSetbacks: [],
    citations: sa.citations ?? [],
    updatedAt: "",
    adoptionModel: sa.adoptionModel,
    ...(sa.upcoming?.length ? { upcoming: sa.upcoming } : {}),
    researchProvenance: { webGrounded: true, method: "reference_truth", at: asOf, notes: `Shipped reference data: each edition confirmed on the cited official page as of ${asOf}.` },
  };
}

/**
 * THE SHIPPED STATE LAYERS (reference-code-profiles.json "stateAdoptions", generated from the
 * source-verified truth files). Runs on every open; idempotent:
 *   no state row            -> created, seeded;
 *   a seeded row            -> merged through the research merge (machine-owned codes replaced per
 *                              family, everything else kept) — unless the row already carries this
 *                              reference or a grounded research newer than it;
 *   a human-verified row    -> NEVER written (hard rule 3): a disagreement becomes an edition
 *                              proposal a person resolves by re-verifying.
 */
export function seedReferenceStateAdoptions(db: AppDb, adoptions: ReferenceStateAdoption[]): { created: number; merged: number; proposed: number; skipped: number } {
  const out = { created: 0, merged: 0, proposed: 0, skipped: 0 };
  for (const sa of adoptions) {
    try {
      if (!sa?.state || !sa.adoptionModel) { out.skipped++; continue; }
      const profile = referenceStateProfile(sa);
      const key = codeProfileKey(profile);
      const row = db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [key]);
      if (!row) { upsert(db, profile, { confidence: "seeded" }); out.created++; continue; }
      const existing = mapRow(row);
      if (existing.confidence === "verified") {
        if (proposeEditionUpdate(db, existing, profile, "reference")?.isNew) out.proposed++;
        else out.skipped++;
        continue;
      }
      const prov = existing.researchProvenance;
      const asOf = profile.researchProvenance!.at!;
      const rowAt = String(prov?.at || "").slice(0, 10);
      if (prov?.webGrounded && rowAt && rowAt >= asOf) { out.skipped++; continue; }
      // A model the row already carries (a person approved it, or an earlier reference said it) is
      // not silently replaced either: a disagreement becomes a proposal.
      const modelConflicts = adoptionModelConflicts(existing.adoptionModel, profile.adoptionModel);
      if (existing.adoptionModel && modelConflicts.length) {
        if (proposeAdoptionModelChange(db, { key, state: existing.state, ahj: "" }, profile.adoptionModel!, modelConflicts, "reference")?.isNew) out.proposed++;
        upsert(db, mergeResearchIntoRow(existing, { ...profile, adoptionModel: existing.adoptionModel }), { confidence: "seeded" });
        out.merged++;
        continue;
      }
      upsert(db, mergeResearchIntoRow(existing, profile), { confidence: "seeded" });
      out.merged++;
    } catch (err) {
      logger.warn("code-profiles", `reference state layer ${sa?.state} not seeded: ${err instanceof Error ? err.message : String(err)}`);
      out.skipped++;
    }
  }
  return out;
}

// --- Newer editions for a HUMAN-VERIFIED row: a proposal, never a write ---------------------------
//
// Hard rule 3: research and the reference seed never write a verified row. When either finds that
// row stale (Oregon's verified IFC 2021 while the 2025 OFC is in effect; no OSSC at all), the
// finding is recorded as a JurisdictionEditionProposal in the audit log (append-only, no project;
// one per distinct finding) and surfaced on GET /api/code-profiles (listCodeProfiles). A person
// resolves it by re-verifying the row — applyEditionProposal is that re-verification.

const PROPOSAL_ACTION = "code_profile.edition_proposal";
const PROPOSAL_DISMISSED = "code_profile.edition_proposal_dismissed";

function entryAgrees(have: CodeEdition, want: CodeEdition): boolean {
  if (normCodeToken(have.code) === normCodeToken(want.code) && String(have.edition).trim() === String(want.edition).trim()) return true;
  // A verified "IRC 2021" beside "ORSC 2023 (2021 IRC)": the same statement about the basis.
  const basis = String(want.basedOn || "");
  const model = modelBaseOf(want);
  return !!model && normCodeToken(have.code) === model && new RegExp(`\\b${String(have.edition).trim()}\\b`).test(basis);
}

/** Per family: the edition the proposal carries that the verified row does not state. */
export function editionChanges(current: CodeEdition[], proposed: CodeEdition[], asOf = nowIso()): JurisdictionEditionProposal["changes"] {
  const changes: JurisdictionEditionProposal["changes"] = [];
  for (const family of CODE_FAMILIES) {
    const inEffect = editionsInEffect(proposed, family, asOf);
    const want = proposed.find((p) => codeFamilyOf(p) === family && inEffect.allowed.some((a) => a.role === "current" && a.edition === p.edition && a.code === p.code))
      ?? proposed.find((p) => codeFamilyOf(p) === family);
    if (!want) continue;
    const have = current.filter((c) => codeFamilyOf(c) === family);
    const agreeing = have.find((h) => entryAgrees(h, want));
    if (agreeing) {
      // THE SAME EDITION, DATED DIFFERENTLY (#561): an effective / mandatory date or a replaced
      // edition the finding states and the row does not is a change too — without them the
      // phase-in (editionsInEffect) can never apply to the row.
      if (!editionDatesDiffer(agreeing, want)) continue;
      changes.push({
        family,
        current: datedEditionLabel(agreeing),
        proposed: datedEditionLabel(want),
        datesOnly: true,
        ...(want.sourceUrl ? { sourceUrl: want.sourceUrl } : {}),
        ...(want.quote ? { quote: String(want.quote).slice(0, 300) } : {}),
      });
      continue;
    }
    changes.push({
      family,
      current: have.length ? have.map((h) => `${h.code} ${h.edition}`).join(", ") : null,
      proposed: editionLabel(want),
      ...(want.sourceUrl ? { sourceUrl: want.sourceUrl } : {}),
      ...(want.quote ? { quote: String(want.quote).slice(0, 300) } : {}),
    });
  }
  return changes;
}

/** The dates an edition entry carries, compared as days ("2024-01-18T00:00Z" is 2024-01-18). */
const EDITION_DATE_FIELDS = ["effectiveDate", "mandatoryDate", "previousEdition"] as const;
const editionDateValue = (e: CodeEdition, f: (typeof EDITION_DATE_FIELDS)[number]): string => {
  const v = String(e[f] ?? "").trim();
  return f === "previousEdition" ? v : (/^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : "");
};
/** The finding states a date (or replaced edition) the row's entry does not state, or states
 *  differently. A date only the ROW states is not a change: a finding that is silent on it says
 *  nothing against it. */
export function editionDatesDiffer(have: CodeEdition, want: CodeEdition): boolean {
  return EDITION_DATE_FIELDS.some((f) => { const w = editionDateValue(want, f); return !!w && w !== editionDateValue(have, f); });
}
/** "IRC 2021, effective 2024-01-18, mandatory 2025-01-18, replaces 2018" — the label a dates-only
 *  change shows a person. */
export function datedEditionLabel(e: CodeEdition): string {
  const eff = editionDateValue(e, "effectiveDate");
  const mand = editionDateValue(e, "mandatoryDate");
  const prev = editionDateValue(e, "previousEdition");
  return [editionLabel(e), eff ? `effective ${eff}` : "", mand ? `mandatory ${mand}` : "", prev ? `replaces ${prev}` : ""].filter(Boolean).join(", ");
}

function fingerprintOf(key: string, changes: JurisdictionEditionProposal["changes"]): string {
  const s = `${key}|${changes.map((c) => `${c.family}:${c.proposed}`).sort().join(";")}`;
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `${key}#${(h >>> 0).toString(16)}`;
}

/** Record (once) that a verified row disagrees with grounded research / the reference data.
 *  Returns the proposal, or null when the row already states every proposed edition. */
export function proposeEditionUpdate(db: AppDb, verifiedRow: JurisdictionCodeProfile, found: JurisdictionCodeProfile, source: "reference" | "research", opts: { heldBack?: boolean } = {}): (JurisdictionEditionProposal & { isNew: boolean }) | null {
  const changes = editionChanges(verifiedRow.adoptedCodes, found.adoptedCodes ?? []);
  if (!changes.length) return null;
  const key = verifiedRow.key || codeProfileKey(verifiedRow);
  const fingerprint = fingerprintOf(key, changes);
  const proposal: JurisdictionEditionProposal = {
    profileKey: key, state: verifiedRow.state, ahj: verifiedRow.ahj, fingerprint, source, createdAt: nowIso(), changes,
    proposedCodes: (found.adoptedCodes ?? []).map(({ inheritedFrom: _r, layer: _l, layerLabel: _ll, ...c }: PresentedCodeEdition) => c),
    ...(found.adoptionModel ? { adoptionModel: found.adoptionModel } : {}),
    ...(found.upcoming?.length ? { upcoming: found.upcoming } : {}),
    ...(opts.heldBack ? { heldBack: true } : {}),
  };
  const seen = db.get<Row>("SELECT id FROM audit_logs WHERE action = ? AND details LIKE ? ESCAPE '\\' LIMIT 1", [PROPOSAL_ACTION, `%"fingerprint":"${likeLiteral(fingerprint)}"%`]);
  if (seen) return { ...proposal, isNew: false };
  addAuditLog(db, null, "system", source === "reference" ? "reference code data" : "code research", PROPOSAL_ACTION, proposal as unknown as Record<string, unknown>);
  logger.warn("code-profiles", `${opts.heldBack ? "sourced" : "human-verified"} ${key} ${opts.heldBack ? "may be too new" : "looks stale"}: ${changes.map((c) => `${c.family} ${c.current ?? "(none)"} -> ${c.proposed}`).join("; ")} — proposal ${fingerprint} awaits a person`);
  return { ...proposal, isNew: true };
}

/** Per family: where two adoption models BOTH say something and say different things. A family
 *  only one of them decides is not a conflict. */
export function adoptionModelConflicts(known: JurisdictionAdoptionModel | undefined, incoming: JurisdictionAdoptionModel | undefined): JurisdictionEditionProposal["changes"] {
  const out: JurisdictionEditionProposal["changes"] = [];
  if (!known || !incoming) return out;
  for (const family of CODE_FAMILIES) {
    const a = familyAdoptionModel(known, family);
    const b = familyAdoptionModel(incoming, family);
    if (a && b && a !== b) {
      out.push({ family, current: a, proposed: b, ...(incoming.sourceUrl ? { sourceUrl: incoming.sourceUrl } : {}), ...(incoming.quote ? { quote: String(incoming.quote).slice(0, 300) } : {}) });
    }
  }
  return out;
}

/** Record (once per distinct finding) that a grounded research disagrees with the state's known
 *  adoption model. The row keeps its model; a person decides (applyEditionProposal / dismiss). */
export function proposeAdoptionModelChange(
  db: AppDb,
  row: { key: string; state: string; ahj: string },
  proposedModel: JurisdictionAdoptionModel,
  changes: JurisdictionEditionProposal["changes"],
  source: "reference" | "research",
): (JurisdictionEditionProposal & { isNew: boolean }) | null {
  if (!changes.length) return null;
  const fingerprint = fingerprintOf(row.key, changes.map((c) => ({ ...c, proposed: `adoption-model:${c.proposed}` })));
  const proposal: JurisdictionEditionProposal = {
    profileKey: row.key, state: row.state, ahj: row.ahj, kind: "adoption_model", fingerprint, source, createdAt: nowIso(), changes,
    proposedCodes: [], adoptionModel: proposedModel,
  };
  const seen = db.get<Row>("SELECT id FROM audit_logs WHERE action = ? AND details LIKE ? ESCAPE '\\' LIMIT 1", [PROPOSAL_ACTION, `%"fingerprint":"${likeLiteral(fingerprint)}"%`]);
  if (seen) return { ...proposal, isNew: false };
  addAuditLog(db, null, "system", source === "reference" ? "reference code data" : "code research", PROPOSAL_ACTION, proposal as unknown as Record<string, unknown>);
  logger.warn("code-profiles", `${row.key}: research says ${changes.map((c) => `${c.family} ${c.proposed}`).join(", ")} — the state's known model says ${changes.map((c) => `${c.family} ${c.current}`).join(", ")}; the known model is kept and proposal ${fingerprint} awaits a person`);
  return { ...proposal, isNew: true };
}

/** A value matched LITERALLY inside a LIKE pattern (with ESCAPE '\'): "%" and "_" are wildcards. */
function likeLiteral(value: string): string {
  return String(value).replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Proposals still awaiting a person: the newest per row and kind, not dismissed, and still true —
 *    editions:       the row still verified and still not stating them;
 *    adoption_model: the row still there and the state's known model still disagreeing (a seeded
 *                    state row counts: that is where a research's disagreement lands). */
export function listEditionProposals(db: AppDb, profileKey?: string): JurisdictionEditionProposal[] {
  const rows = db.query<Row>(
    `SELECT details, created_at FROM audit_logs WHERE action = ? ${profileKey ? "AND details LIKE ? ESCAPE '\\'" : ""} ORDER BY created_at DESC LIMIT 500`,
    profileKey ? [PROPOSAL_ACTION, `%"profileKey":"${likeLiteral(profileKey)}"%`] : [PROPOSAL_ACTION],
  );
  const dismissed = new Set(db.query<Row>("SELECT details FROM audit_logs WHERE action = ?", [PROPOSAL_DISMISSED]).map((r) => {
    try { return String((JSON.parse(text(r.details)) as { fingerprint?: string }).fingerprint || ""); } catch { return ""; }
  }));
  const newest = new Map<string, JurisdictionEditionProposal>();
  for (const r of rows) {
    let p: JurisdictionEditionProposal;
    try { p = JSON.parse(text(r.details)) as JurisdictionEditionProposal; } catch { continue; }
    if (!p?.profileKey || (profileKey && p.profileKey !== profileKey)) continue;
    const slot = `${p.profileKey}|${p.kind ?? "editions"}`;
    if (newest.has(slot)) continue;
    newest.set(slot, p);
  }
  const out: JurisdictionEditionProposal[] = [];
  for (const p of newest.values()) {
    if (dismissed.has(p.fingerprint)) continue;
    const row = db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [p.profileKey]);
    if (!row) continue;
    if (p.kind === "adoption_model") {
      const current = mapRow(row);
      if (!adoptionModelConflicts(stateAdoptionModel(db, current.state), p.adoptionModel).length) continue; // resolved since
      out.push(p);
      continue;
    }
    // An editions proposal waits on a verified row; a held-back one (an older edition its source
    // states, #578) waits on the sourced row research will not move backwards on its own.
    if (text(row.confidence) !== "verified" && !p.heldBack) continue;
    if (!editionChanges(mapRow(row).adoptedCodes, p.proposedCodes).length) continue; // re-verified since
    out.push(p);
  }
  return out;
}

/** A PERSON approved the proposal: re-verify the row with the proposed editions. Codes of the
 *  families the proposal covers are replaced; the row's other codes, amendments, design criteria,
 *  prescriptive limits, setbacks and citations are kept; the proposal's sources are cited. */
export function applyEditionProposal(db: AppDb, fingerprint: string, actor: string): { status: "applied" | "refused"; note: string; profile?: JurisdictionCodeProfile } {
  const p = listEditionProposals(db).find((x) => x.fingerprint === fingerprint);
  if (!p) return { status: "refused", note: "No pending proposal with that id (applied, dismissed, superseded, or the row is no longer verified)." };
  const row = db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [p.profileKey]);
  if (!row) return { status: "refused", note: "The profile row no longer exists." };
  const current = mapRow(row);
  if (p.kind === "adoption_model") {
    // A person accepted the research's adoption model. Only the model changes: the row's codes and
    // its confidence are untouched (approving a model is not a verification of the editions).
    if (!p.adoptionModel) return { status: "refused", note: "The proposal carries no adoption model." };
    let payload: Record<string, unknown> = {};
    try { payload = JSON.parse(text(row.payload_json) || "{}") as Record<string, unknown>; } catch { payload = {}; }
    payload.adoptionModel = { ...p.adoptionModel, note: `${p.adoptionModel.note ? `${p.adoptionModel.note} ` : ""}Approved by ${actor || "operator"} ${nowIso().slice(0, 10)}.`.slice(0, 600) };
    db.run("UPDATE jurisdiction_code_profiles SET payload_json = ?, updated_at = ? WHERE profile_key = ?", [JSON.stringify(payload), nowIso(), p.profileKey]);
    addAuditLog(db, null, "human", actor || "operator", "code_profile.edition_proposal_applied", { fingerprint, profileKey: p.profileKey, kind: p.kind, changes: p.changes });
    return { status: "applied", note: `Adoption model of ${p.profileKey} set by ${actor || "operator"} (${p.changes.map((c) => `${c.family}: ${c.proposed}`).join(", ")}).`, profile: getCodeProfile(db, current) ?? current };
  }
  // Only the families the proposal CHANGES: a family the row already states correctly keeps the
  // person's own entries (Oregon's verified "IRC 2021" beside "ORSC 2023" is not touched). A
  // DATES-ONLY change (#561) keeps them too: the dates land on the person's own entry of that
  // edition, and its siblings in the family stay.
  const families = new Set(p.changes.filter((c) => !c.datesOnly).map((c) => c.family));
  const datedFamilies = new Set(p.changes.filter((c) => c.datesOnly).map((c) => c.family));
  const adding = p.proposedCodes.filter((c) => { const f = codeFamilyOf(c); return !!f && families.has(f); });
  const keep = current.adoptedCodes.filter((c) => { const f = codeFamilyOf(c); return !f || !families.has(f); }).map((c) => {
    const f = codeFamilyOf(c);
    if (!f || !datedFamilies.has(f)) return c;
    const want = p.proposedCodes.find((x) => codeFamilyOf(x) === f && entryAgrees(c, x) && editionDatesDiffer(c, x));
    if (!want) return c;
    const dated: CodeEdition = { ...c };
    for (const k of EDITION_DATE_FIELDS) { if (editionDateValue(want, k)) dated[k] = editionDateValue(want, k); }
    return dated;
  });
  const cites = [...current.citations];
  for (const c of adding) {
    if (c.sourceUrl && !cites.some((x) => x.sourceUrl === c.sourceUrl)) cites.push({ label: `${editionLabel(c)} — adopted edition source`, sourceUrl: c.sourceUrl, ...(c.quote ? { quote: String(c.quote).slice(0, 240) } : {}) });
  }
  const nextRow: JurisdictionCodeProfile = {
    ...current,
    adoptedCodes: [...keep, ...adding.map((c) => ({ ...c, origin: "operator" as const }))],
    citations: cites,
    ...(p.adoptionModel ? { adoptionModel: p.adoptionModel } : {}),
    ...(p.upcoming ? { upcoming: p.upcoming } : {}),
  };
  // A held-back proposal on a row no person verified (#578): the person approved THESE editions, not
  // the whole row, so the row is not marked verified; the approved entries carry the operator origin
  // (a person's statement, which research never replaces).
  if (text(row.confidence) !== "verified") {
    const saved = upsert(db, nextRow, { confidence: "seeded" });
    addAuditLog(db, null, "human", actor || "operator", "code_profile.edition_proposal_applied", { fingerprint, profileKey: p.profileKey, changes: p.changes, heldBack: true });
    return { status: "applied", note: `Recorded ${p.changes.length} edition change(s) on ${p.profileKey} as approved by ${actor || "operator"}; the row is not marked verified.`, profile: saved };
  }
  const saved = saveVerifiedCodeProfile(db, nextRow, actor || "operator");
  addAuditLog(db, null, "human", actor || "operator", "code_profile.edition_proposal_applied", { fingerprint, profileKey: p.profileKey, changes: p.changes });
  return { status: "applied", note: `Re-verified ${p.profileKey} with ${p.changes.length} edition change(s).`, profile: saved };
}

/** A PERSON dismissed the proposal: it leaves the pending list and the same finding is never
 *  proposed again (a later verify check reports it as already_proposed + "dismissed"). Only a
 *  pending proposal can be dismissed — a stale click on one already applied, dismissed or
 *  superseded records nothing. */
export function dismissEditionProposal(db: AppDb, fingerprint: string, actor: string, reason = ""): { status: "dismissed" | "refused"; note: string } {
  const p = listEditionProposals(db).find((x) => x.fingerprint === fingerprint);
  if (!p) return { status: "refused", note: "No pending proposal with that id (applied, dismissed, superseded, or the row is no longer verified)." };
  addAuditLog(db, null, "human", actor || "operator", PROPOSAL_DISMISSED, { fingerprint, profileKey: p.profileKey, reason: String(reason).slice(0, 400) });
  return { status: "dismissed", note: `Dismissed proposal for ${p.profileKey} (${p.changes.map((c) => `${c.family}: ${c.proposed ?? "(none)"}`).join(", ")}); the row is unchanged.` };
}

/** Where a RECORDED edition finding for this row stands (#172): the proposal that carries it is
 *  "dismissed" when a person dismissed it, else "pending". Null when no editions proposal was ever
 *  recorded for the row. The finding is matched by fingerprint ONLY: when it matches none of the
 *  row's recorded proposals (the save narrowed the answer before proposing, or the row holds
 *  another finding), the state is "unknown" and no proposal is named (#182) — guessing the row's
 *  newest proposal would report ANOTHER finding's pending/dismissed state as this one's. */
export function editionProposalState(db: AppDb, key: string, rowCodes: CodeEdition[], foundCodes: CodeEdition[]): { state: EditionProposalState; fingerprint?: string; dismissedBy?: string; dismissedAt?: string } | null {
  const recorded = db.query<Row>(
    "SELECT details FROM audit_logs WHERE action = ? AND details LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 200",
    [PROPOSAL_ACTION, `%"profileKey":"${likeLiteral(key)}"%`],
  ).flatMap((r) => {
    try { const p = JSON.parse(text(r.details)) as JurisdictionEditionProposal; return p.profileKey === key && (p.kind ?? "editions") === "editions" ? [p.fingerprint] : []; } catch { return []; }
  });
  if (!recorded.length) return null;
  const fingerprint = fingerprintOf(key, editionChanges(rowCodes, foundCodes));
  if (!recorded.includes(fingerprint)) return { state: "unknown" };
  const d = db.get<Row>("SELECT actor_name, created_at FROM audit_logs WHERE action = ? AND details LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 1", [PROPOSAL_DISMISSED, `%"fingerprint":"${likeLiteral(fingerprint)}"%`]);
  return d ? { state: "dismissed", fingerprint, dismissedBy: text(d.actor_name), dismissedAt: text(d.created_at) } : { state: "pending", fingerprint };
}

/** Is this "AHJ" really a hostname / portal address? The learn benchmark created projects
 *  whose AHJ was the portal host ("Benchmark bsaonline.com"), and each one became a shared
 *  seeded code profile for a jurisdiction that does not exist. A dot followed by a TLD at a
 *  word boundary, a scheme or "www.", or a known portal-vendor host token. Deliberately
 *  narrow on the dot rule so "St. Johns County" / "Ft. Myers" / "Washington D.C." pass. */
const PORTAL_HOST_TOKEN = /bsaonline|accela\.com|citizenaccess|energov|tylerhost|etrakit|smartgovcommunity|citizenserve|viewpointcloud|projectdox|powerclerk|opengov\.com/i;
export function ahjLooksLikeHostname(ahj: string): boolean {
  const s = (ahj || "").trim();
  if (!s) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /(^|\s)www\./i.test(s)) return true;
  if (/[a-z0-9-]\.(?:com|net|org|gov|us|edu|info|io|biz)(?![a-z0-9])/i.test(s)) return true;
  return PORTAL_HOST_TOKEN.test(s);
}

/** Research this process has already asked for, keyed by profile key → when. The DB check
 *  below cannot see an enqueue that has not happened yet: the enqueue sits behind a lazy
 *  import, so five synchronous callers all passed the check before the first job row landed
 *  (production: 24 code_research jobs for 8 keys, 4-5 identical rows in the same ms). This is
 *  set SYNCHRONOUSLY before the import, cleared if the enqueue fails so a retry is possible,
 *  and expires with the DB window; the DB check stays for dedupe across restarts. */
const CODE_RESEARCH_WINDOW_MS = 6 * 3600_000;
const inFlightCodeResearch = new Map<string, number>();

// --- Autonomous onboarding ----------------------------------------------------
// "Search all the codes needed — city/county AND state — and store them." The
// moment any review (internal gate or standalone API) touches a jurisdiction
// whose code profile isn't verified, background research jobs are enqueued for
// every missing LAYER: the state default (which counties/cities inherit) and the
// specific AHJ (the city or county itself — its row records local amendments +
// design criteria over the state layer). Fire-and-forget: the current review
// proceeds on defaults/"verify locally"; the next one picks up the seeded data,
// and a human verifies when convenient. Dedupe: never enqueue when the layer's
// row already exists or a research job for it is already pending/running.
export function ensureCodeProfilesResearched(db: AppDb, state: string, ahj: string): number {
  // The learn benchmark creates a throwaway project per portal, each in a different city, so
  // every run would enqueue jurisdiction research for jurisdictions nobody is filing in —
  // minutes of web-search LLM calls that say nothing about whether the PORTAL can be learned.
  // The benchmark is meant to be run often, so it opts out.
  if (process.env.SKIP_CODE_RESEARCH === "1" || codeResearchSwitchedOff()) return 0;
  const st = (state || "").trim();
  if (!st) return 0;
  const layers: Array<{ state: string; ahj: string }> = [{ state: st, ahj: "" }];
  // A hostname is not a jurisdiction: skip the AHJ layer, still research the state default.
  if ((ahj || "").trim() && !ahjLooksLikeHostname(ahj)) layers.push({ state: st, ahj: ahj.trim() });
  else if ((ahj || "").trim()) logger.info("code-profiles", `auto-research skipped for AHJ "${ahj.trim()}" — it looks like a hostname, not a jurisdiction`);
  let enqueued = 0;
  for (const layer of layers) {
    try {
      const d = codeResearchDecision(db, layer.state, layer.ahj);
      if (d.action === "skip") continue;
      const key = d.key;
      const askedAt = inFlightCodeResearch.get(key);
      const window = d.action === "verify_check" ? VERIFY_CHECK_WINDOW_MS : CODE_RESEARCH_WINDOW_MS;
      if (askedAt != null && Date.now() - askedAt < window) continue;
      // Dedupe: a pending/running job for this layer, OR any attempt inside the window (a stub or
      // ungrounded research stores nothing — without the window, every review of the jurisdiction
      // would re-queue it forever). A verified row's staleness check backs off 30 days: it never
      // changes the row, so nothing else would stop it repeating.
      const recent = db.get<Row>(
        `SELECT id FROM job_queue
          WHERE job_type = 'code_research' AND payload LIKE ? ESCAPE '\\'
            AND (status IN ('pending','running') OR created_at > ?)`,
        [`%"profileKey":"${likeLiteral(key)}"%`, new Date(Date.now() - window).toISOString()],
      );
      if (recent) continue;
      inFlightCodeResearch.set(key, Date.now());
      const payload: CodeResearchJobPayload = {
        state: d.state, ahj: d.ahj, profileKey: key, reason: d.reason,
        ...(d.action === "verify_check" ? { mode: "verify_check" as const } : {}),
        ...(d.families?.length ? { families: d.families } : {}),
      };
      if (codeResearchEnqueuerForTests) codeResearchEnqueuerForTests(db, payload);
      // Lazy import avoids a static cycle (jobQueue -> ... -> codeProfiles).
      else void import("./jobQueue").then(({ enqueueJob, processNextJob }) => {
        // maxRetries 2: the worker's retry math (`retryCount+1 < maxRetries`)
        // means 1 yields ZERO retries — 2 gives the intended single retry.
        enqueueJob(db, "code_research", payload as unknown as Record<string, unknown>, { priority: 3, maxRetries: 2 });
        void processNextJob(db).catch(() => null);
      }).catch(() => { inFlightCodeResearch.delete(key); });
      enqueued++;
      logger.info("code-profiles", `auto-research queued for ${d.state}/${d.ahj || "(state default)"} (${d.reason})`);
    } catch { /* autonomy is best-effort — never break a review */ }
  }
  // A row can EXIST and still say nothing about the site: Coos Bay's researched profile had
  // adopted codes and designCriteria {} — so the check above ("a row exists, done") never
  // asked again, and every project there reviewed against an unknown ground snow load. This runs
  // for every AHJ, including one whose codes it inherits from a uniform state.
  const ahjLayer = layers.find((l) => l.ahj);
  if (ahjLayer) {
    try { enqueued += ensureDesignCriteriaResearched(db, ahjLayer.state, ahjLayer.ahj); } catch { /* best-effort */ }
  }
  return enqueued;
}

/** A verified row's staleness check (research whose only output is a proposal) backs off longer. */
const VERIFY_CHECK_WINDOW_MS = 30 * 24 * 3600_000;
/** A grounded row older than this is re-researched (codes change on a ~3-year cycle, with phase-ins). */
export const CODE_RESEARCH_MAX_AGE_DAYS = 180;

export interface CodeResearchJobPayload {
  state: string;
  ahj: string;
  profileKey: string;
  /** "verify_check": the target is human-verified — the research may only produce a proposal. */
  mode?: "verify_check";
  /** AHJ layer: only these families (the state leaves them to local adoption). */
  families?: CodeFamily[];
  reason?: string;
}

export type CodeResearchDecision = {
  state: string;
  ahj: string;
  key: string;
} & (
  | { action: "research"; reason: "no_row" | "no_grounded_codes" | "memory_provenance" | "upcoming_due" | "older_than_180d"; families?: CodeFamily[] }
  | { action: "verify_check"; reason: "upcoming_due" | "older_than_180d"; families?: undefined }
  | { action: "skip"; reason: "verified_fresh" | "blocked_verified" | "inherits_state" | "pending_state" | "fresh" | "no_jurisdiction"; families?: undefined }
);

function daysSince(iso: string | undefined, now: number): number {
  const t = Date.parse(String(iso || ""));
  return Number.isFinite(t) ? (now - t) / 86_400_000 : Infinity;
}

/** Codes on this row that a grounded source put there (research, the reference data, an operator)
 *  for the given families (all when none are named). */
function hasGroundedCodes(profile: JurisdictionCodeProfile, families?: CodeFamily[]): boolean {
  const inScope = (c: CodeEdition) => !families?.length || families.includes(codeFamilyOf(c) as CodeFamily);
  const codes = profile.adoptedCodes.filter(inScope);
  if (!codes.length) return false;
  if (codes.some((c) => c.origin === "research" || c.origin === "reference" || c.origin === "operator")) return true;
  // Rows researched before entries carried an origin: the row's provenance speaks for them.
  return profile.researchProvenance?.webGrounded === true;
}

/**
 * WHETHER (AND WHY) ONE LAYER'S CODES SHOULD BE RESEARCHED NOW — the one rule the automatic trigger
 * and the backfill share.
 *   AHJ layer:  a verified row is never researched; in a state whose every family is adopted
 *               uniformly (or as a statewide minimum) the AHJ inherits and only its design criteria
 *               are looked up; otherwise the local families are researched when the row has no
 *               grounded code for them, holds model memory, or is stale.
 *   State layer: a verified row gets a staleness CHECK (proposal only) when it is older than 180
 *               days or an announced edition's date has passed since it was verified; a seeded row
 *               is researched when it has no grounded codes, holds model memory, an upcoming date
 *               passed after its research, or it is older than 180 days.
 * Rows that hold only stamp notes / imports / corrections are researched too: the save MERGES.
 */
export function codeResearchDecision(db: AppDb, state: string, ahj: string, asOf: string = nowIso()): CodeResearchDecision {
  const now = Date.parse(asOf) || Date.now();
  let st = String(state || "").trim();
  let name = String(ahj || "").trim();
  if (!st) return { state: st, ahj: name, key: "", action: "skip", reason: "no_jurisdiction" };
  let row: JurisdictionCodeProfile | null = null;
  const model = stateAdoptionModel(db, st);
  if (name) {
    // The row a research save would land on (resolveCriteriaWriteRow): a verified row the reads use
    // is left alone, and the same jurisdiction under another label ("Plano" for "City of Plano") is
    // researched under ITS name — a save under the project's spelling would fork it.
    const target = resolveCriteriaWriteRow(db, st, name);
    if (!target) return { state: st, ahj: name, key: "", action: "skip", reason: "no_jurisdiction" };
    if (target.kind === "blocked_verified") return { state: st, ahj: name, key: target.key, action: "skip", reason: "blocked_verified" };
    if (target.kind === "same_jurisdiction") { st = target.profile.state; name = target.profile.ahj; }
    row = target.kind === "create" ? null : target.profile;
    const key = codeProfileKey({ state: st, ahj: name });
    // STATE FIRST, ALSO ON THE LIVE TRIGGER: with no adoption model known, the AHJ waits while its
    // state layer is still to be researched — researched in parallel, an AHJ copy of the state's
    // editions could land first and then read as the AHJ's own (and, the state having said
    // "inherits", never be looked at again). Once the state layer has been researched (fresh, or
    // verified) the AHJ proceeds with or without a model: a state answer that omits the model
    // must not strand every AHJ in it.
    if (!model && codeResearchDecision(db, st, "", asOf).action === "research") {
      return { state: st, ahj: name, key, action: "skip", reason: "pending_state" };
    }
    // What the state adopts uniformly (or as the minimum every AHJ enforces) is not looked up city
    // by city. Only local-adoption families are the AHJ's to research.
    const local = model ? ahjResearchFamilies(model) : undefined;
    if (local && !local.length) return { state: st, ahj: name, key, action: "skip", reason: "inherits_state" };
    const base = { state: st, ahj: name, key, ...(local ? { families: local } : {}) };
    if (!row) return { ...base, action: "research", reason: "no_row" };
    return seededRowDecision(base, row, local, now);
  }
  const key = codeProfileKey({ state: st, ahj: "" });
  const stateRowRaw = db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [key]);
  row = stateRowRaw ? mapRow(stateRowRaw) : null;
  if (!row) return { state: st, ahj: "", key, action: "research", reason: "no_row" };
  if (row.confidence === "verified") {
    const upcoming = row.upcoming?.length ? row.upcoming : referenceStateAdoption(st)?.upcoming;
    if (upcomingDue(upcoming, row.verifiedAt, new Date(now).toISOString()).length) return { state: st, ahj: "", key, action: "verify_check", reason: "upcoming_due" };
    if (daysSince(row.verifiedAt, now) > CODE_RESEARCH_MAX_AGE_DAYS) return { state: st, ahj: "", key, action: "verify_check", reason: "older_than_180d" };
    return { state: st, ahj: "", key, action: "skip", reason: "verified_fresh" };
  }
  return seededRowDecision({ state: st, ahj: "", key }, row, undefined, now);
}

function seededRowDecision(
  base: { state: string; ahj: string; key: string; families?: CodeFamily[] },
  row: JurisdictionCodeProfile,
  families: CodeFamily[] | undefined,
  now: number,
): CodeResearchDecision {
  if (row.confidence === "verified") return { ...base, action: "skip", reason: "blocked_verified", families: undefined };
  const prov = row.researchProvenance;
  if (prov && !prov.webGrounded && row.adoptedCodes.length) return { ...base, action: "research", reason: "memory_provenance" };
  if (!hasGroundedCodes(row, families)) return { ...base, action: "research", reason: prov && !prov.webGrounded ? "memory_provenance" : "no_grounded_codes" };
  const researchedAt = prov?.at || row.researchedAt;
  if (upcomingDue(row.upcoming, researchedAt, new Date(now).toISOString()).length) return { ...base, action: "research", reason: "upcoming_due" };
  if (daysSince(researchedAt, now) > CODE_RESEARCH_MAX_AGE_DAYS) return { ...base, action: "research", reason: "older_than_180d" };
  return { ...base, action: "skip", reason: "fresh", families: undefined };
}

/** Test seam: enqueue WITHOUT kicking the worker. null restores the real path. */
let codeResearchEnqueuerForTests: ((db: AppDb, payload: CodeResearchJobPayload) => void) | null = null;
export function setCodeResearchEnqueuerForTests(fn: ((db: AppDb, payload: CodeResearchJobPayload) => void) | null): void {
  codeResearchEnqueuerForTests = fn;
}

/**
 * THE code_research JOB BODY (jobQueue's handler and the backfill's --apply both call this, so the
 * backfill runs the real save path). `provider` is a test seam.
 *   stub / not web-grounded / no codes -> nothing stored (the job row is the backoff marker), and the
 *   grounding evidence is reported;
 *   a verified target -> saveResearchedCodeProfile records a proposal, never a write;
 *   otherwise -> the research MERGE onto the row.
 */
export async function runCodeResearch(
  db: AppDb, payload: Partial<CodeResearchJobPayload> & Record<string, unknown>, provider?: LLMProvider,
  /** Reads an official page to confirm an ESS rule's quote (tests pass one over saved pages; null = no
   *  page reads). Undefined = the installation's default reader, created only when a read needs it. */
  reader?: PageReader | null,
): Promise<Record<string, unknown>> {
  const state = String(payload.state || "");
  const ahj = String(payload.ahj || "");
  const families = Array.isArray(payload.families) ? payload.families.filter(isCodeFamily) : undefined;
  // The row the save would land on: the exact key, or — for an AHJ — the human-verified row its
  // name resolves to by fuzzy match ("City of Portland" -> or|portland), which the save refuses to
  // shadow. Either way the result is "not saved", never a saved:true over an unchanged row.
  const writeTarget = ahj.trim() ? resolveCriteriaWriteRow(db, state, ahj) : null;
  const key = writeTarget?.kind === "blocked_verified" ? writeTarget.key : codeProfileKey({ state, ahj });
  const targetRow = () => db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [key]);
  const targetVerified = text(targetRow()?.confidence) === "verified";
  // A HUMAN-VERIFIED TARGET IS ONLY EVER LOOKED UP AS A DUE STALENESS CHECK (issue #164). Nothing
  // can be written to it, so the paid call runs only when the shared rule says the check is due
  // NOW — not for a job queued before a person (re-)verified the row, an AHJ row (never
  // researched), or a backfill/replayed payload. Asked at run time: the queue can lag the row.
  if (targetVerified) {
    const due = codeResearchDecision(db, state, ahj);
    if (due.action !== "verify_check") {
      logger.info("code-profiles", `code research not run — ${state}/${ahj || "(state default)"} is human-verified and no staleness check is due (${due.reason}); no model call`);
      return { saved: false, verified: true, modelCalled: false, reason: `human-verified, no check due (${due.reason})` };
    }
  }
  const llm = provider ?? (await import("./llm")).createLLMProvider();
  const research = await llm.researchJurisdictionCodes({ state, ahj, ...(families?.length ? { families } : {}) });
  const prov = provenanceOf(research.profile);
  const evidence = {
    webGrounded: research.webGrounded,
    searches: prov?.searches ?? 0,
    groundedSearches: prov?.groundedSearches ?? 0,
    resultUrls: prov?.resultUrls?.length ?? 0,
    outputTokens: prov?.outputTokens,
  };
  if (research.provider === "stub") return { saved: false, reason: "stub LLM (no API key)", notes: research.notes };
  if (!research.webGrounded) {
    // A TIMEOUT MUST NOT LEAVE THE AHJ WITH NO CODES. New-AHJ e2e (2026-09-26): Iowa City's full
    // research died at the 180-300 s budget and nothing was stored — every code field read
    // "not found". A transient failure (a timeout, an overloaded API, a cut-off answer) gets ONE
    // lighter pass: editions only, the asked families, fewer searches, no page reads — and still
    // only grounded, cited, quoted editions land (lightCodeResearch).
    const failureNotes = String(research.notes || "");
    if (TRANSIENT_RESEARCH_FAILURE.test(failureNotes) && llm.webLookup) {
      const light = await lightCodeResearch(llm, { state, ahj, families });
      if (light.profile) {
        if (targetVerified) return { ...verifyCheckOutcome(db, key, targetRow(), light.profile, families), light: true, fullFailure: failureNotes.slice(0, 300) };
        const lightEditions = await editionPagesFor(db, light.profile, reader);
        let lightLanding: EditionLandingReport | undefined;
        const saved = saveResearchedCodeProfile(db, light.profile, { ...(families?.length ? { families } : {}), editionPages: lightEditions.pages, onEditionLanding: (r) => { lightLanding = r; } });
        return { saved: true, key: saved.key, confidence: saved.confidence, adoptedCodes: saved.adoptedCodes.length, light: true, lightKept: light.kept, lightDropped: light.dropped.slice(0, 6), fullFailure: failureNotes.slice(0, 300), ...editionOutcome(lightLanding, lightEditions.log) };
      }
      return { saved: false, reason: `full research failed (${failureNotes.slice(0, 200)}); the lighter retry stored nothing: ${light.reason}`, ...evidence, lightDropped: light.dropped.slice(0, 6) };
    }
    return { saved: false, reason: "not web-grounded — model memory is never stored as an edition", ...evidence, notes: failureNotes.slice(0, 600) };
  }
  if (targetVerified) {
    const outcome = verifyCheckOutcome(db, key, targetRow(), research.profile, families);
    return { ...outcome, ...evidence, ...(await essRulesOutcome(db, { state, ahj }, research, reader)) };
  }
  if (!research.profile.adoptedCodes.length && !research.profile.adoptionModel) return { saved: false, reason: "research found no adopted codes", ...evidence };
  const editionPages = await editionPagesFor(db, research.profile, reader);
  let landing: EditionLandingReport | undefined;
  const saved = saveResearchedCodeProfile(db, research.profile, { ...(families?.length ? { families } : {}), editionPages: editionPages.pages, onEditionLanding: (r) => { landing = r; } });
  return { saved: true, key: saved.key, confidence: saved.confidence, adoptedCodes: saved.adoptedCodes.length, ...evidence, ...editionOutcome(landing, editionPages.log), ...(await essRulesOutcome(db, { state, ahj }, research, reader)) };
}

/** The editions' source pages for the landing (#510 S6), read with the caller's reader (null = none;
 *  undefined = the installation's default reader, created only when a page could land official). */
export async function editionPagesFor(db: AppDb, profile: JurisdictionCodeProfile, reader: PageReader | null | undefined): Promise<{ pages: RetrievedSourcePage[]; log: Array<{ url: string; ok: boolean; reason: string }> }> {
  try {
    if (reader === null || !(profile.adoptedCodes ?? []).some((c) => c.sourceUrl && c.quote)) return { pages: [], log: [] };
    const pageReader = reader ?? (await import("./permitProcessLookup")).defaultLookupReader(EDITION_OFFICIAL_CONFIRM_MAX_READS);
    return await readEditionSourcePages(db, profile, pageReader);
  } catch (err) {
    logger.warn("code-profiles", `edition page reads failed for ${profile.state}/${profile.ahj || "(state default)"}`, { err: err instanceof Error ? err.message : String(err) });
    return { pages: [], log: [] };
  }
}

/** The job result's `editions`: what landed official, what stayed seeded and why, the pages read. */
function editionOutcome(report: EditionLandingReport | undefined, log: Array<{ url: string; ok: boolean; reason: string }>): { editions?: EditionLandingReport & { pagesRead?: typeof log } } {
  if (!report && !log.length) return {};
  return { editions: { ...(report ?? { profileKey: "", official: [], seeded: [], kept: [] }), ...(log.length ? { pagesRead: log } : {}) } };
}

/** The research's ESS rule reads, landed (landResearchedEssRules): the job result's (and the manual
 *  research route's) `essRules`, or nothing at all when the research read none (the result is then
 *  exactly what it was before). */
export async function essRulesOutcome(db: AppDb, target: { state: string; ahj: string }, research: { essRules?: EssRuleRead[]; profile: JurisdictionCodeProfile }, reader: PageReader | null | undefined): Promise<{ essRules?: EssRulesLanding }> {
  if (!research.essRules?.length) return {};
  try {
    const pageReader = reader !== undefined ? reader : (await import("./permitProcessLookup")).defaultLookupReader(ESS_OFFICIAL_CONFIRM_MAX_READS);
    return { essRules: await landResearchedEssRules(db, target, research.essRules, { reader: pageReader, at: provenanceOf(research.profile)?.at }) };
  } catch (err) {
    logger.warn("code-profiles", `ESS rules landing failed for ${target.state}/${target.ahj || "(state default)"}`, { err: err instanceof Error ? err.message : String(err) });
    return { essRules: { saved: false, profileKey: "", filled: [], skipped: [], official: [], reason: `landing failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}` } };
  }
}

/**
 * A DUE STALENESS CHECK ON A HUMAN-VERIFIED ROW: its answer goes through the save (which never
 * writes a verified row — hard rule 3 — and records a disagreement as ONE edition proposal, listed on
 * GET /api/code-profiles), and the job result says what a person now has:
 *   "proposed"           a new proposal (its fingerprint) awaits a person;
 *   "already_proposed"   the same finding was already recorded (pending, or dismissed by a
 *                        person) — no second row;
 *   "agrees"             the verified row already states every edition found;
 *   "nothing_to_compare" the answer named no edition, so there is nothing to propose.
 */
interface VerifyCheckOutcome {
  saved: false;
  verified: true;
  modelCalled: true;
  outcome: "proposed" | "already_proposed" | "agrees" | "nothing_to_compare";
  proposals: number;
  newProposal: boolean;
  /** The proposal this check stored, or (already_proposed) the recorded one it repeated — absent
   *  when that one is not known (proposalState "unknown"). */
  proposal?: string;
  proposalState?: EditionProposalState;
  dismissedBy?: string;
  dismissedAt?: string;
}
function verifyCheckOutcome(db: AppDb, key: string, row: Row | null | undefined, found: JurisdictionCodeProfile, families?: CodeFamily[]): VerifyCheckOutcome {
  const before = new Set(listEditionProposals(db, key).map((p) => p.fingerprint));
  saveResearchedCodeProfile(db, found, { ...(families?.length ? { families } : {}) });
  const after = listEditionProposals(db, key);
  const added = after.filter((p) => !before.has(p.fingerprint));
  const outcome: VerifyCheckOutcome["outcome"] = added.length ? "proposed"
    : !found.adoptedCodes.length ? "nothing_to_compare"
    : row && editionChanges(mapRow(row).adoptedCodes, found.adoptedCodes).length ? "already_proposed"
    : "agrees";
  // already_proposed: say WHICH — still awaiting a person, or a person already dismissed this very
  // finding (it is never proposed again, so the check's answer stops here on purpose).
  const prior = outcome === "already_proposed" && row ? editionProposalState(db, key, mapRow(row).adoptedCodes, found.adoptedCodes) : null;
  return {
    saved: false, verified: true, modelCalled: true, outcome, proposals: after.length, newProposal: added.length > 0,
    ...(added.length ? { proposal: added[0].fingerprint } : {}),
    ...(prior ? { ...(prior.fingerprint ? { proposal: prior.fingerprint } : {}), proposalState: prior.state, ...(prior.dismissedBy ? { dismissedBy: prior.dismissedBy, dismissedAt: prior.dismissedAt } : {}) } : {}),
  };
}

/** A full research that failed for a reason a lighter pass can survive (the budget, the API, a cut-off
 *  answer) — not one that searched and found nothing, which a lighter pass would only repeat. */
export const TRANSIENT_RESEARCH_FAILURE = /web search failed|timed?\s*out|timeout|aborted|overloaded|rate.?limit|\b(?:429|500|502|503|529)\b|ECONNRESET|socket hang up|truncated|max_tokens|did not parse/i;

export const LIGHT_CODE_RESEARCH_SYSTEM = `You find which building-code EDITIONS one jurisdiction enforces TODAY for residential work. Nothing else: no design criteria, no amendments, no process.

SEARCH the jurisdiction's own site (or, for a state, the state agency that adopts the codes) for its adopted-codes page or ordinance. Every entry must be backed by a page your searches returned, and you must quote the sentence on it that names the edition.

Return ONLY JSON:
{"adoptedCodes":[{"family":"residential|building|electrical|fire|energy|mechanical|plumbing","code":"<IRC|IBC|NEC|IFC|IECC|IMC|IPC|UPC or the state code's own name>","edition":"<year>","sourceUrl":"<page>","quote":"<the sentence naming the edition, verbatim>"}]}

Omit a family rather than guess. An empty list is a correct answer when nothing citable is found.`;

function normResultUrl(u: string): string {
  return String(u || "").trim().replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();
}

/**
 * THE LIGHTER PASS. One webLookup (3 searches, no page reads, a small answer); an edition is kept only
 * when its URL is one the searches returned, its quote names the edition year, and its family is one
 * that was asked (all, for the state layer). The profile it returns carries web-grounded provenance
 * marked as the light pass, and goes through the same save (scope, merge, verified refusal).
 */
export async function lightCodeResearch(
  llm: Pick<LLMProvider, "webLookup">,
  input: { state: string; ahj: string; families?: CodeFamily[] },
): Promise<{ profile: JurisdictionCodeProfile | null; kept: number; dropped: string[]; reason: string }> {
  if (!llm.webLookup) return { profile: null, kept: 0, dropped: [], reason: "no web lookup available" };
  const who = input.ahj.trim() ? `${input.ahj}, ${input.state}` : `the state of ${input.state} (the statewide codes)`;
  const res = await llm.webLookup({
    label: "researchJurisdictionCodes.light",
    system: LIGHT_CODE_RESEARCH_SYSTEM,
    user: `Jurisdiction: ${who}${input.families?.length ? `\nFamilies to answer: ${input.families.join(", ")}` : ""}`,
    maxTokens: 2500,
    maxSearches: 3,
    readPages: false,
    timeoutMs: 120_000,
  });
  if (res.error) return { profile: null, kept: 0, dropped: [], reason: `lookup failed: ${res.error.slice(0, 200)}` };
  if (!res.groundedSearches) return { profile: null, kept: 0, dropped: [], reason: "no web search returned results" };
  let parsed: { adoptedCodes?: unknown };
  try {
    const m = String(res.text || "").match(/```(?:json)?\s*([\s\S]*?)```/) ?? String(res.text || "").match(/(\{[\s\S]*\})/);
    parsed = JSON.parse(m ? m[1] : String(res.text || "")) as { adoptedCodes?: unknown };
  } catch {
    return { profile: null, kept: 0, dropped: [], reason: "the answer did not parse" };
  }
  const seen = new Set((res.resultUrls ?? []).map(normResultUrl));
  const dropped: string[] = [];
  const codes: CodeEdition[] = [];
  for (const raw of Array.isArray(parsed.adoptedCodes) ? parsed.adoptedCodes : []) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const family = isCodeFamily(String(o.family || "").trim().toLowerCase()) ? (String(o.family).trim().toLowerCase() as CodeFamily) : undefined;
    const code = String(o.code || "").trim().slice(0, 24);
    const edition = String(o.edition || "").match(/\d{4}/)?.[0] ?? "";
    const sourceUrl = String(o.sourceUrl || "").trim().slice(0, 500);
    const quote = String(o.quote || "").replace(/\s+/g, " ").trim().slice(0, 300);
    const label = `${code} ${edition}`.trim() || "(unnamed)";
    if (!family || !code || !edition) { dropped.push(`${label}: missing family/code/edition`); continue; }
    if (input.families?.length && !input.families.includes(family)) { dropped.push(`${label}: ${family} was not asked`); continue; }
    if (!sourceUrl || !seen.has(normResultUrl(sourceUrl))) { dropped.push(`${label}: its URL was not a page the searches returned`); continue; }
    if (!quote.includes(edition)) { dropped.push(`${label}: the quote does not name ${edition}`); continue; }
    codes.push({ family, code, edition, sourceUrl, quote });
  }
  if (!codes.length) return { profile: null, kept: 0, dropped, reason: dropped.length ? "every edition was dropped (uncited or unquoted)" : "no edition found" };
  const profile: JurisdictionCodeProfile = {
    key: "", state: input.state, ahj: input.ahj, confidence: "seeded",
    adoptedCodes: codes, amendments: [], designCriteria: {}, prescriptive: {}, fireSetbacks: [],
    citations: codes.map((c) => ({ label: `${c.code} ${c.edition} (light research)`, sourceUrl: c.sourceUrl! })),
    updatedAt: "",
    researchProvenance: {
      webGrounded: true, method: "web_search",
      notes: "Light retry after the full research failed (editions only, cited and quoted).",
      at: nowIso(), searches: res.searches ?? res.groundedSearches, groundedSearches: res.groundedSearches,
      ...(res.resultUrls?.length ? { resultUrls: res.resultUrls.slice(0, 20) } : {}),
    },
  };
  return { profile, kept: codes.length, dropped, reason: "" };
}

/** CODE_RESEARCH=off stops every automatic jurisdiction lookup (full code research and the
 *  narrow design-criteria lookup) — for tests, demos and CI that must never call out. */
function codeResearchSwitchedOff(): boolean {
  return /^(off|0|false|no)$/i.test(String(process.env.CODE_RESEARCH ?? "").trim());
}

// --- The AHJ's OWN row -----------------------------------------------------------
//
// getCodeProfile MERGES the AHJ row over the state default, so "what does Coos Bay have on
// file" read through it answers with the state's values. Anything that writes one AHJ's
// criteria, or asks whether that AHJ has them, must read the AHJ's own row — exact key first,
// then the same fuzzy name match (state required) — or it would write under the project's
// spelling and fork the jurisdiction into two rows.
export function ownCodeProfileRow(db: AppDb, state: string, ahj: string): { key: string; profile: JurisdictionCodeProfile } | null {
  if (!String(ahj || "").trim() || !String(state || "").trim()) return null;
  const row = db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [codeProfileKey({ state, ahj })]) ?? fuzzyCodeRow(db, { state, ahj });
  return row ? { key: text(row.profile_key), profile: mapRow(row) } : null;
}

/**
 * THE WRITE PATH'S ROW: the AHJ's row by EXACT profile key, or null (the writer creates it). Never
 * a fuzzy name match — reads may bridge "Woodburn" / "City of Woodburn", but a write that fuzzy-
 * matched put a correction from "City of Lincoln City" into "Lincoln County"'s shared row (score
 * 65, over the 60 threshold). Every writer of one AHJ's criteria (a correction apply, the
 * design-criteria lookup and its merge) resolves its row here.
 */
export function exactCodeProfileRow(db: AppDb, state: string, ahj: string): { key: string; profile: JurisdictionCodeProfile } | null {
  if (!String(ahj || "").trim() || !String(state || "").trim()) return null;
  const row = db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [codeProfileKey({ state, ahj })]);
  return row ? { key: text(row.profile_key), profile: mapRow(row) } : null;
}

/** For display only: the DIFFERENT jurisdiction's row a fuzzy name match would pick for this AHJ
 *  (the row a write does NOT touch). Null when the match is this same jurisdiction under another
 *  label ("Plano" for "City of Plano") — that row IS the one written. */
export function nearestOtherCodeProfileRow(db: AppDb, state: string, ahj: string): { key: string; ahj: string } | null {
  const target = resolveCriteriaWriteRow(db, state, ahj);
  return target?.kind === "create" && target.differentRow ? target.differentRow : null;
}

// --- WHICH ROW A WRITE LANDS ON --------------------------------------------------------
//
// Reads resolve an AHJ to its exact-key row, else to the fuzzy name match (getCodeProfile). A write
// that ignores that and creates a row under the project's own spelling SHADOWS the row reads used:
// "City of Portland" created or|city of portland, and every later read of City of Portland lost the
// human-verified or|portland row (verified -> seeded, its amendment gone) — and the new seeded row
// then unlocked automatic full research. Imported rows are keyed by bare names ("Plano", "Seattle")
// while projects say "City of X", so the same fork dropped imported amendments in TX, WA and FL.
//
// One rule for every writer of one AHJ's criteria (a correction apply, the design-criteria lookup
// and its merge, full code research):
//   exact key exists          -> that row (refused when human-verified);
//   else a fuzzy match exists -> human-verified: REFUSED (a person verifies instead; nothing is
//                                created that would outrank it);
//                                same jurisdiction under another label: that row;
//                                a different jurisdiction (Lincoln County for City of Lincoln
//                                City): a new row under the exact key;
//   else                      -> a new row under the exact key.

/** "City of Plano" -> {type:"city", core:"plano"}; "Elmore County, ID" -> {type:"county", core:"elmore"}.
 *  The ONE prefix/suffix stripper; the AHJ-vs-city near-miss predicate (ahjNearMiss.ts) builds on it. */
export function jurisdictionIdentity(name: string, state: string): { type: string; core: string } {
  let s = String(name || "").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  const st = String(state || "").trim().toLowerCase();
  if (st && s.endsWith(` ${st}`) && s.length > st.length + 1) s = s.slice(0, -(st.length + 1)).trim();
  s = s.replace(/^the\s+/, "");
  let type = "";
  const pre = s.match(/^(city|town|village|township|borough|county|parish|municipality)\s+of\s+/);
  if (pre) { type = pre[1]; s = s.slice(pre[0].length).replace(/^the\s+/, ""); } // "City of The Dalles" = "The Dalles"
  else {
    // "Yamhill Co" / "Jackson Co." is a county too — the reference file's own spelling for twelve
    // counties (Polk Co, Wasco Co, Yamhill Co, Clark Co, King Co…). Without it "Jackson Co." read as
    // a bare municipality "jackson co", two edits from the city "Jackson" (fix round 2026-09-29).
    const suf = s.match(/\s+(county|co|parish|township|borough)$/);
    if (suf && s.length > suf[0].length) { type = suf[1] === "co" ? "county" : suf[1]; s = s.slice(0, -suf[0].length); }
  }
  return { type, core: s.trim() };
}

/** A bare name is a municipality ("Plano" = "City of Plano"); a county, parish, township or borough
 *  must say so on both sides ("Lincoln" is not "Lincoln County"); two different named types differ. */
const MUNICIPAL_TYPES = new Set(["", "city", "town", "village", "municipality"]);
export function sameJurisdictionName(a: string, b: string, state: string): boolean {
  const x = jurisdictionIdentity(a, state);
  const y = jurisdictionIdentity(b, state);
  if (!x.core || x.core !== y.core) return false;
  if (x.type === y.type) return true;
  return (!x.type || !y.type) && MUNICIPAL_TYPES.has(x.type) && MUNICIPAL_TYPES.has(y.type);
}

/**
 * IS THIS NAME A JURISDICTION THIS TABLE KNOWS ON SOMEONE'S AUTHORITY — a human-verified row, or one
 * the shipped reference file carries. EXACT key only (never fuzzyCodeRow: the containment scorer
 * calls "City Of Smonroe" a match for "Monroe"). A seeded row proves nothing: code research, a
 * correction's criterion (applyJurisdictionCriteriaProposal) and the design-criteria lookup all
 * create seeded rows under whatever name the project carried — a typo included — so the product's
 * own writes can never make a typo "known". Read-only.
 */
export function knownCodeProfileName(db: AppDb, state: string, name: string): boolean {
  if (!String(name || "").trim() || !String(state || "").trim()) return false;
  const key = codeProfileKey({ state, ahj: name });
  try {
    const row = db.get<{ confidence?: string }>("SELECT confidence FROM jurisdiction_code_profiles WHERE profile_key = ?", [key]);
    if (row && text(row.confidence) === "verified") return true;
  } catch { /* table not there yet: not known */ }
  return (loadReference()?.profiles ?? []).some((p) => String(p.ahj || "").trim() && codeProfileKey(p) === key);
}

export type CriteriaWriteRow =
  | { kind: "exact" | "same_jurisdiction"; key: string; profile: JurisdictionCodeProfile }
  | { kind: "create"; key: string; profile: null; differentRow?: { key: string; ahj: string } }
  | { kind: "blocked_verified"; key: string; profile: JurisdictionCodeProfile; message: string };

export function resolveCriteriaWriteRow(db: AppDb, state: string, ahj: string): CriteriaWriteRow | null {
  const st = String(state || "").trim();
  const name = String(ahj || "").trim();
  if (!st || !name) return null;
  const exactKey = codeProfileKey({ state: st, ahj: name });
  const exact = db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [exactKey]);
  if (exact) {
    const profile = mapRow(exact);
    return profile.confidence === "verified"
      ? { kind: "blocked_verified", key: exactKey, profile, message: `${profile.ahj || name}'s profile is human-verified — it is not changed automatically. A person verifies the value on that profile instead.` }
      : { kind: "exact", key: exactKey, profile };
  }
  const fuzzy = fuzzyCodeRow(db, { state: st, ahj: name });
  if (fuzzy) {
    const profile = mapRow(fuzzy);
    const key = text(fuzzy.profile_key);
    if (profile.confidence === "verified") {
      return { kind: "blocked_verified", key, profile, message: `Reviews for ${name} read the human-verified profile "${profile.ahj}" (${key}). Nothing is written: a new row would replace that verified profile for every later review. A person verifies the value on "${profile.ahj}" instead.` };
    }
    if (sameJurisdictionName(name, profile.ahj, st)) return { kind: "same_jurisdiction", key, profile };
    return { kind: "create", key: exactKey, profile: null, differentRow: { key, ahj: profile.ahj } };
  }
  return { kind: "create", key: exactKey, profile: null };
}

/** A seeded AHJ value never overrides a field the VERIFIED state layer supplies (the AHJ row is
 *  merged over the state row on every read). The state layer's note, or "" when the write is free. */
function verifiedStateLayerNote(db: AppDb, state: string, block: CriterionBlock, criterion: string): string {
  const row = db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [codeProfileKey({ state, ahj: "" })]);
  if (!row || text(row.confidence) !== "verified") return "";
  const v = blockValue(mapRow(row), block, criterion);
  // A DECISION, not the layering default: an AHJ row normally overrides the state default field by
  // field, but a SEEDED value (a correction apply, a lookup) does not override a VERIFIED state value.
  return v === null ? "" : `The state's human-verified profile sets ${criterion} = ${String(v)} for every AHJ in ${state}; a seeded local value would override it on every read. If this AHJ differs, a person verifies the local value on its own profile.`;
}

type CriterionBlock = JurisdictionCriteriaProposal["block"];
type CriterionValue = JurisdictionCriteriaProposal["value"];

function blockValue(profile: JurisdictionCodeProfile | null, block: CriterionBlock, criterion: string): CriterionValue | null {
  if (!profile) return null;
  const v = (profile[block] as Record<string, unknown> | undefined)?.[criterion];
  return typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.trim()) ? (v as CriterionValue) : null;
}

export function sameCriterionValue(a: CriterionValue | null, b: CriterionValue | null): boolean {
  if (a === null || b === null) return a === b;
  if (typeof a === "number" || typeof b === "number") return Number(a) === Number(b);
  return String(a).trim().toUpperCase() === String(b).trim().toUpperCase();
}

/** What the AHJ's own row holds for one criterion right now (for a proposal's old -> new). */
export function currentCriterionOnFile(db: AppDb, state: string, ahj: string, block: CriterionBlock, criterion: string): {
  profileKey: string; targetProfileKey: string; value: CriterionValue | null; confidence: "seeded" | "verified" | null;
  /** Set when the write is refused before anyone clicks: a verified row (or verified state field) governs. */
  blockedNote?: string;
} {
  // The row the apply will WRITE — or the verified row that refuses it (resolveCriteriaWriteRow).
  const target = resolveCriteriaWriteRow(db, state, ahj);
  const own = target && target.kind !== "create" ? target.profile : null;
  const stateNote = target && target.kind !== "blocked_verified" ? verifiedStateLayerNote(db, state, block, criterion) : "";
  return {
    profileKey: own ? target!.key : "",
    targetProfileKey: target?.key ?? codeProfileKey({ state, ahj }),
    value: blockValue(own, block, criterion),
    confidence: stateNote ? "verified" : own?.confidence ?? null,
    ...(target?.kind === "blocked_verified" ? { blockedNote: target.message } : stateNote ? { blockedNote: stateNote } : {}),
  };
}

/**
 * APPLY ONE AHJ-STATED CRITERION — only ever after a human approved it (the corrections apply
 * route). Writes the AHJ's own row as "seeded" with a citation to the comment. Refuses:
 *  - a human-verified row (hard rule 3) — never touched, whatever the AHJ comment says;
 *  - a row whose value CHANGED since the proposal was made — the human approved "old -> new"
 *    for a specific old; replacing a value they never saw is the silent overwrite this avoids.
 */
export function applyCorrectionCriterionToProfile(
  db: AppDb,
  proposal: JurisdictionCriteriaProposal,
  opts: { actor: string; projectId: string | null },
): { status: "applied" | "refused"; note: string; profileKey: string } {
  const target = resolveCriteriaWriteRow(db, proposal.state, proposal.ahj);
  if (!target) return { status: "refused", note: "No state / jurisdiction on the proposal.", profileKey: "" };
  // Hard rule 3: a verified row the reads resolve to is never written, and never shadowed.
  if (target.kind === "blocked_verified") return { status: "refused", note: target.message, profileKey: target.key };
  const stateNote = verifiedStateLayerNote(db, proposal.state, proposal.block, proposal.criterion);
  if (stateNote) return { status: "refused", note: stateNote, profileKey: target.key };
  // The row must be the one the human saw on the card. A proposal made earlier may name another
  // jurisdiction's row ("Lincoln County" for "City of Lincoln City") or a row that has since
  // changed identity: never write through it.
  const shownKey = proposal.profileKey || proposal.targetProfileKey || "";
  if (shownKey && shownKey !== target.key) {
    return { status: "refused", note: `This proposal named profile row ${shownKey}, but ${proposal.ahj} now resolves to ${target.key} — re-triage the correction.`, profileKey: target.key };
  }
  const own = target.kind === "create" ? null : { key: target.key, profile: target.profile };
  const now = blockValue(own?.profile ?? null, proposal.block, proposal.criterion);
  if (!sameCriterionValue(now, proposal.currentValue)) {
    return { status: "refused", note: `The profile's ${proposal.criterion} changed since this was proposed (now ${now ?? "blank"}, proposal assumed ${proposal.currentValue ?? "blank"}) — re-triage the correction to see the current value.`, profileKey: own?.key ?? "" };
  }
  const base: JurisdictionCodeProfile = own?.profile ?? {
    key: "", state: proposal.state, ahj: proposal.ahj, confidence: "seeded",
    adoptedCodes: [], amendments: [], designCriteria: {}, prescriptive: {}, fireSetbacks: [], citations: [], updatedAt: "",
  };
  const field = `${proposal.block}.${proposal.criterion}`;
  const next: JurisdictionCodeProfile = {
    ...base,
    designCriteria: { ...base.designCriteria },
    prescriptive: { ...base.prescriptive },
    citations: base.citations.filter((c) => !(c.kind === "ahj_correction" && c.field === field)),
  };
  (next[proposal.block] as Record<string, unknown>)[proposal.criterion] = proposal.value;
  // THE SHARED ROW CARRIES THE VALUE, NOT THE COMMENT. jurisdiction_code_profiles reaches every
  // tenant (GET /api/code-profiles); the AHJ's sentence can name a homeowner's address, and the
  // correction id / record number point into one org's project. Those stay in the org-scoped review
  // item (proposal.basis) and the project's audit log below.
  next.citations.push(sharedCorrectionCitation(field, proposal.value, proposal.source.receivedAt));
  const saved = upsert(db, next, { confidence: "seeded" });
  addAuditLog(db, opts.projectId, "human", opts.actor || "operator", "code_profile.criterion_from_correction", {
    profileKey: codeProfileKey(next), field, from: proposal.currentValue, to: proposal.value,
    correctionId: proposal.source.correctionId, recordNumber: proposal.source.recordNumber,
    quote: proposal.basis.slice(0, 240),
  });
  return { status: "applied", note: `Recorded on the ${saved.ahj || proposal.ahj} code profile as seeded, citing the AHJ comment.`, profileKey: codeProfileKey(next) };
}

// --- Approved designs: corroboration, never the rule --------------------------------

/**
 * WHEN A PERMIT FIRST READS ISSUED, RECORD WHAT THE APPROVED DESIGN SAID. One row per
 * (project, target); idempotent. This is evidence ("approved designs used 25 psf") and is NEVER
 * written into designCriteria: a conservative design over-states the minimum, and treating it
 * as the rule would raise false below-ahj warnings on every leaner design after it. Skipped for
 * learning-excluded (demo/benchmark/fixture) projects — the table is pooled across tenants.
 */
/**
 * DID THIS TRACK REVIEW THE STRUCTURE? Only a building / structural / combined permit's issuance
 * says the jurisdiction accepted the design's snow and wind criteria. An ELECTRICAL permit issuing
 * says nothing about them (production: both issued targets were -ELEC, and recording them as
 * approved designs would corroborate the 16 psf the same city had just bounced), a NEM approval is
 * the utility's, and a blank / legacy "permit" type is unknown — an unknown is never recorded as
 * corroboration.
 */
export function isStructuralPermitTrack(targetType: string, permitType: string): boolean {
  if (String(targetType || "").trim().toLowerCase() === "nem") return false;
  return ["building", "structural", "combo"].includes(String(permitType || "").trim().toLowerCase());
}

export function recordApprovedDesignObservation(
  db: AppDb,
  project: ProjectRecord,
  input: { targetId: string; recordNumber: string; issuedAt?: string; ahj?: string },
): boolean {
  try {
    const ahj = String(input.ahj || project.ahj || "").trim();
    const state = String(project.state || "").trim();
    if (!ahj || !state || ahjLooksLikeHostname(ahj) || isLearningExcluded(db, project.id)) return false;
    const seen = new Set<string>();
    const criteria = extractStatedDesignCriteria(project).criteria
      .filter((c) => c.criterion === "groundSnowPsf" || c.criterion === "windSpeedMph" || c.criterion === "windExposure" || c.criterion === "riskCategory")
      .map((c) => ({ criterion: c.criterion, value: c.value, qualifier: c.qualifier }))
      .filter((c) => {
        const k = `${c.criterion}|${c.qualifier}|${c.value}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    // What the issued plan CARRIED (equipment, attachment hardware, roof detail): the precedent
    // the next plan here is compared with (permitPrecedents.ts, #147).
    const precedents = extractPermitPrecedents(project);
    if (!criteria.length && !precedents.length) return false;
    const before = db.get<Row>("SELECT id FROM jurisdiction_design_observations WHERE project_id = ? AND target_id = ?", [project.id, input.targetId || ""]);
    if (before) return false;
    db.run(
      `INSERT OR IGNORE INTO jurisdiction_design_observations
        (id, profile_key, state, ahj, project_id, target_id, record_number, issued_at, criteria_json, precedent_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [newId(), codeProfileKey({ state, ahj }), state, ahj, project.id, input.targetId || "", String(input.recordNumber || "").slice(0, 80),
        input.issuedAt || nowIso(), JSON.stringify(criteria.slice(0, 24)), JSON.stringify(precedents.slice(0, 12)), nowIso()],
    );
    return true;
  } catch (err) {
    logger.warn("code-profiles", `approved-design observation not recorded: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** Observations for one AHJ (exact key or the same fuzzy name match, state required). */
export function listApprovedDesignObservations(db: AppDb, state: string, ahj: string): ApprovedDesignObservation[] {
  const st = String(state || "").trim().toUpperCase();
  const wanted = String(ahj || "").trim();
  if (!st || !wanted) return [];
  const key = codeProfileKey({ state, ahj });
  const out: ApprovedDesignObservation[] = [];
  for (const row of db.query<Row>(
    "SELECT * FROM jurisdiction_design_observations WHERE UPPER(state) = ? ORDER BY issued_at DESC LIMIT 500", [st],
  )) {
    if (text(row.profile_key) !== key && knowledgeNameMatchScore(wanted, text(row.ahj)) < 60) continue;
    let criteria: ApprovedDesignObservation["criteria"] = [];
    try { criteria = JSON.parse(text(row.criteria_json) || "[]"); } catch { criteria = []; }
    let precedents: PermitPrecedentItem[] = [];
    try { precedents = JSON.parse(text(row.precedent_json) || "[]"); } catch { precedents = []; }
    out.push({
      projectId: text(row.project_id), recordNumber: text(row.record_number), issuedAt: text(row.issued_at), criteria: Array.isArray(criteria) ? criteria : [],
      ...(Array.isArray(precedents) && precedents.length ? { precedents } : {}),
    });
  }
  return out;
}

// --- Look it up at the AHJ -------------------------------------------------------------

const DESIGN_RESEARCH_WINDOW_MS = 30 * 24 * 3600_000;
const inFlightDesignResearch = new Map<string, number>();
/** An incomplete lookup is retried after this long — not held for the 30-day window, which is for
 *  ANSWERS (a complete lookup, values or none). */
export const DESIGN_RESEARCH_RETRY_MS = 3600_000;
/** Incomplete attempts in the window before the retry stops (a person looks; the next window retries). */
export const DESIGN_RESEARCH_MAX_INCOMPLETE = 3;

interface DesignLookupAttempt {
  jobType: string;
  status: string;
  /** A placement-rules retry (#69): asked only the placement half, so it is no criteria answer. */
  placementOnly: boolean;
  createdAt: string;
  startedAt: string;
  finishedAt: string;
  result: Record<string, unknown> | null;
}

/** The AHJ's lookup jobs in the 30-day window (plus any still pending/running), newest first: the
 *  design-criteria lookup and the full code research that asks for the same criteria. A READ. */
function designLookupAttempts(db: AppDb, key: string): DesignLookupAttempt[] {
  if (!key) return [];
  return db.query<Row>(
    `SELECT job_type, status, payload, created_at, started_at, finished_at, result FROM job_queue
      WHERE job_type IN ('design_criteria_research','code_research') AND payload LIKE ? ESCAPE '\\'
        AND (status IN ('pending','running') OR created_at > ?)
      ORDER BY created_at DESC LIMIT 20`,
    [`%"profileKey":"${likeLiteral(key)}"%`, new Date(Date.now() - DESIGN_RESEARCH_WINDOW_MS).toISOString()],
  ).map((r) => {
    let result: Record<string, unknown> | null = null;
    try { result = r.result ? JSON.parse(text(r.result)) : null; } catch { result = null; }
    let placementOnly = false;
    try { placementOnly = JSON.parse(text(r.payload) || "{}").placementOnly === true; } catch { placementOnly = false; }
    return { jobType: text(r.job_type), status: text(r.status), placementOnly, createdAt: text(r.created_at), startedAt: text(r.started_at), finishedAt: text(r.finished_at), result };
  }).filter((a) => a.jobType === "design_criteria_research" || a.status === "pending" || a.status === "running");
}

/** A finished design-criteria lookup that is NOT an answer: it failed, was cut off, or did not
 *  ground on the web (model memory is never stored, so nothing was looked at). */
function isIncompleteDesignLookup(a: DesignLookupAttempt): boolean {
  if (a.status === "failed") return true;
  return a.result?.webGrounded === false || a.result?.truncated === true;
}

/** Every finished attempt in the window is incomplete, under the cap, and the newest is older than
 *  the retry backoff. */
function designLookupRetryDue(attempts: DesignLookupAttempt[]): boolean {
  const finished = attempts.filter((a) => a.jobType === "design_criteria_research" && !a.placementOnly && a.status !== "pending" && a.status !== "running");
  if (!finished.length) return true;
  if (!finished.every(isIncompleteDesignLookup)) return false;
  if (finished.length >= DESIGN_RESEARCH_MAX_INCOMPLETE) return false;
  const newest = Date.parse(finished[0].finishedAt || finished[0].createdAt);
  return !Number.isFinite(newest) || Date.now() - newest >= DESIGN_RESEARCH_RETRY_MS;
}

/** A finished lookup whose PLACEMENT half ran but is not an answer (#69): aborted (the 240 s
 *  timeout), errored, or not web-grounded. A half that was skipped (rules already on file, no web
 *  lookup) asked nothing; a grounded half that found no rule IS an answer (not_found). */
function isIncompletePlacementLookup(a: DesignLookupAttempt): boolean {
  if (a.status === "failed") return true;
  const p = a.result?.placement as Record<string, unknown> | undefined;
  if (!p || typeof p !== "object" || p.skipped) return false;
  return !!p.error || p.webGrounded !== true;
}

/**
 * THE PLACEMENT HALF IS DUE A RETRY ON ITS OWN (#69). The criteria half may be an answer (values or
 * none) while the placement half was cut off — that is not an answer for fire setbacks / local PV
 * amendments, so it is retried on the same backoff and cap as an incomplete criteria lookup, as a
 * placement-only job (the criteria half is not re-asked). Only attempts that asked placement count.
 */
function placementLookupRetryDue(attempts: DesignLookupAttempt[]): boolean {
  const asked = attempts.filter((a) => a.jobType === "design_criteria_research" && a.status !== "pending" && a.status !== "running"
    && (a.status === "failed" ? a.placementOnly : !!a.result?.placement && !(a.result.placement as Record<string, unknown>).skipped));
  if (!asked.length || !asked.every(isIncompletePlacementLookup)) return false;
  if (asked.length >= DESIGN_RESEARCH_MAX_INCOMPLETE) return false;
  const newest = Date.parse(asked[0].finishedAt || asked[0].createdAt);
  return !Number.isFinite(newest) || Date.now() - newest >= DESIGN_RESEARCH_RETRY_MS;
}

/** Whether a design lookup may be queued at all in this process (key, switches). */
function designLookupEnabled(): boolean {
  if (process.env.SKIP_CODE_RESEARCH === "1" || codeResearchSwitchedOff() || isAutoSeedDisabled()) return false;
  return !!String(process.env.ANTHROPIC_API_KEY ?? "").trim();
}

/**
 * WHERE THIS AHJ'S DESIGN-CRITERIA LOOKUP STANDS, for the reviewer's wording. A pure READ of
 * job_queue (the page-load reads write nothing — nextStep.test pins it). undefined = no lookup in the
 * window (the finding keeps its "not on file" wording).
 */
export function readDesignLookupProgress(db: AppDb, state: string, ahj: string): DesignCriteriaLookupProgress | undefined {
  const target = resolveCriteriaWriteRow(db, state, ahj);
  if (!target || target.kind === "blocked_verified") return undefined;
  const attempts = designLookupAttempts(db, target.key);
  const live = attempts.find((a) => a.status === "pending" || a.status === "running");
  if (live) return live.status === "running" ? { status: "running", at: live.startedAt || live.createdAt } : { status: "queued", at: live.createdAt };
  // Queued by this process a moment ago: the job row is inserted after a dynamic import resolves.
  const askedAt = inFlightDesignResearch.get(target.key);
  // A placement-only retry that FAILED carries no checklist and says nothing about the criteria (#69).
  const lastRow = attempts.find((a) => a.jobType === "design_criteria_research" && !(a.placementOnly && a.status === "failed"));
  if (askedAt != null && (!lastRow || Date.parse(lastRow.createdAt) < askedAt - 1000)) return { status: "queued", at: new Date(askedAt).toISOString() };
  const last = lastRow;
  if (!last) return undefined;
  const at = last.finishedAt || last.createdAt;
  if (isIncompleteDesignLookup(last)) {
    // "Retrying" only when a retry will actually be queued: the next review of this AHJ queues it.
    const finished = attempts.filter((a) => a.jobType === "design_criteria_research" && !a.placementOnly);
    const retrying = designLookupEnabled() && finished.every(isIncompleteDesignLookup) && finished.length < DESIGN_RESEARCH_MAX_INCOMPLETE;
    return { status: retrying ? "retrying" : "incomplete", at };
  }
  const items = designCriteriaLookupOf({ at, items: last.result?.checklist })?.items;
  return { status: "landed", at, ...(items ? { items } : {}) };
}

/**
 * THE CHECKLIST OF A LOOKUP THAT HAS NO ROW TO LIVE ON. A county in a statewide-minimum state gets
 * no AHJ row from code research, and a lookup that found nothing creates none (an empty row would
 * read as researched) — so its checklist lives only in the job result. The KB card reads these
 * (GET /api/code-profiles) so "we looked and found nothing" shows with its date, not as "not
 * researched". Newest complete lookup per profile key without a row. A READ.
 */
export function listRowlessDesignLookups(db: AppDb): Array<{ key: string; state: string; ahj: string; designCriteriaLookup: DesignCriteriaLookupRecord }> {
  const haveRow = new Set(db.query<Row>("SELECT profile_key FROM jurisdiction_code_profiles").map((r) => text(r.profile_key)));
  const out = new Map<string, { key: string; state: string; ahj: string; designCriteriaLookup: DesignCriteriaLookupRecord }>();
  for (const r of db.query<Row>(
    "SELECT payload, result, finished_at FROM job_queue WHERE job_type = 'design_criteria_research' AND status = 'done' ORDER BY finished_at DESC LIMIT 500",
  )) {
    let payload: Record<string, unknown> = {};
    let result: Record<string, unknown> = {};
    try { payload = JSON.parse(text(r.payload) || "{}"); result = JSON.parse(text(r.result) || "{}"); } catch { continue; }
    const key = String(payload.profileKey || "");
    if (!key || haveRow.has(key) || out.has(key)) continue;
    if (result.webGrounded === false || result.truncated === true) continue;
    const record = designCriteriaLookupOf({ at: text(r.finished_at), items: result.checklist });
    if (!record) continue;
    out.set(key, { key, state: String(payload.state || ""), ahj: String(payload.ahj || ""), designCriteriaLookup: record });
  }
  return [...out.values()];
}

/**
 * ONE design-criteria lookup per AHJ whose own row lacks ground snow or wind speed. Deduped per
 * AHJ (a pending/running job, or ANY attempt in the last 30 days — a lookup that found nothing
 * leaves no row change, so the job row is the backoff marker). Never for a human-verified row
 * (filling a blank on it would still be an automatic write to verified knowledge), never while
 * a full code_research for that AHJ is in flight (it asks for the same criteria), and never
 * with research switched off, no API key, or the explicit offline/dev switch.
 */
export function ensureDesignCriteriaResearched(db: AppDb, state: string, ahj: string): number {
  if (process.env.SKIP_CODE_RESEARCH === "1" || codeResearchSwitchedOff() || isAutoSeedDisabled()) return 0;
  if (!String(process.env.ANTHROPIC_API_KEY ?? "").trim()) return 0;
  const st = String(state || "").trim();
  const name = String(ahj || "").trim();
  if (!st || !name || ahjLooksLikeHostname(name)) return 0;
  // The row the merge will write (resolveCriteriaWriteRow): never a verified row the reads use.
  const target = resolveCriteriaWriteRow(db, st, name);
  if (!target || target.kind === "blocked_verified") return 0;
  const own = target.kind === "create" ? null : { key: target.key, profile: target.profile };
  const dc = own?.profile.designCriteria ?? {};
  // A jurisdiction that publishes only pg(asd) (2024 IRC Table R301.2) has its ground snow answered.
  const snowAnswered = typeof dc.groundSnowLoadPsf === "number" || typeof dc.groundSnowLoadAsdPsf === "number";
  // Answered criteria: nothing to ask. (The AHJ's placement rules ride this job — runDesignCriteriaResearch
  // — so a NEW AHJ gets them; a row whose criteria were filled earlier is not re-queued for them alone,
  // unless THIS lookup's placement half was cut off: placementLookupRetryDue below.)
  const criteriaAnswered = snowAnswered && typeof dc.windSpeedMph === "number";
  if (criteriaAnswered && !designLookupAttempts(db, target.key).length) return 0;
  // Rules already on the row: the placement half would skip, so there is nothing to retry for it.
  const placementOnFile = !!own?.profile.fireSetbacks.length;
  const key = target.key;
  const fullAskedAt = inFlightCodeResearch.get(key);
  if (fullAskedAt != null && Date.now() - fullAskedAt < CODE_RESEARCH_WINDOW_MS) return 0;
  const fullPending = db.get<Row>(
    "SELECT id FROM job_queue WHERE job_type = 'code_research' AND payload LIKE ? ESCAPE '\\' AND status IN ('pending','running')", [`%${likeLiteral(key)}%`],
  );
  if (fullPending) return 0;
  const askedAt = inFlightDesignResearch.get(key);
  if (askedAt != null && Date.now() - askedAt < DESIGN_RESEARCH_WINDOW_MS) return 0;
  // A complete lookup in the window backs off 30 days; an INCOMPLETE one (failed, cut off, not
  // web-grounded) is not an answer and is retried (designLookupRetryDue).
  const attempts = designLookupAttempts(db, key);
  if (attempts.some((a) => a.status === "pending" || a.status === "running")) return 0;
  // The criteria are answered (on the row, or by a complete lookup): only an incomplete placement
  // half is left to ask, alone (#69).
  let placementOnly = false;
  if (criteriaAnswered || (attempts.length && !designLookupRetryDue(attempts))) {
    if (placementOnFile || !placementLookupRetryDue(attempts)) return 0;
    placementOnly = true;
  }
  inFlightDesignResearch.set(key, Date.now());
  const ahjForJob = own?.profile.ahj || name;
  const stateForJob = own?.profile.state || st;
  const payload = { state: stateForJob, ahj: ahjForJob, profileKey: key, ...(placementOnly ? { placementOnly: true } : {}) };
  if (designResearchEnqueuerForTests) designResearchEnqueuerForTests(db, payload);
  else void import("./jobQueue").then(({ enqueueJob, processNextJob }) => {
    enqueueJob(db, "design_criteria_research", payload, { priority: 3, maxRetries: 2 });
    void processNextJob(db).catch(() => null);
  }).catch(() => { inFlightDesignResearch.delete(key); });
  logger.info("code-profiles", `${placementOnly ? "placement-rules retry" : "design-criteria lookup"} queued for ${stateForJob}/${ahjForJob}`);
  return 1;
}

/** Test seam: the profile keys this process has queued full code research for. */
export function researchQueuedForTests(): string[] {
  return [...inFlightCodeResearch.keys()];
}

/** Test seam: forget this process's in-flight markers (the DB job rows still dedupe). */
export function resetResearchMarkersForTests(): void {
  inFlightCodeResearch.clear();
  inFlightDesignResearch.clear();
}

/** Test seam: enqueue WITHOUT kicking the worker (the real path runs the job at once, which
 *  would reach the network with a test key). null restores the real path. */
let designResearchEnqueuerForTests: ((db: AppDb, payload: Record<string, unknown>) => void) | null = null;
export function setDesignResearchEnqueuerForTests(fn: ((db: AppDb, payload: Record<string, unknown>) => void) | null): void {
  designResearchEnqueuerForTests = fn;
}

/**
 * Land a design-criteria lookup: fill ONLY blank fields on the AHJ's own row, as "seeded", each
 * with its citation. Never a verified row; never overwrite a value already on file (an AHJ
 * correction or an operator put it there); only web-grounded values with a source URL.
 */
export function mergeResearchedDesignCriteria(
  db: AppDb,
  target: { state: string; ahj: string; profileKey?: string },
  result: DesignCriteriaResearchResult,
): { saved: boolean; filled: string[]; skipped: string[]; reason?: string; profileKey: string; official?: string[]; conflicts?: OfficialConflict[] } {
  // The row is resolved NOW (resolveCriteriaWriteRow), not taken from the job payload: a row may
  // have been verified, or created, since the job was queued.
  const resolved = resolveCriteriaWriteRow(db, target.state, target.ahj);
  if (!resolved) return { saved: false, filled: [], skipped: [], reason: "no state / jurisdiction", profileKey: "" };
  const key = resolved.key;
  // Which of the lookup's values were read on the authority's OWN official page (#683): decided
  // once per value, before anything is written, by the one landing function.
  const landing = officialLandings(db, target, result);
  if (resolved.kind === "blocked_verified") {
    // Rule 3: the human-verified row is not written. An OFFICIAL read that differs from it is kept as
    // a conflict a person resolves (re-verify the row, or leave it); the row is unchanged.
    const conflicts = recordOfficialConflicts(db, resolved.profile, result, landing);
    return { saved: false, filled: [], skipped: [], reason: `profile is human-verified — ${resolved.message}`, profileKey: key, ...(conflicts.length ? { conflicts } : {}) };
  }
  if (target.profileKey && target.profileKey !== key) {
    logger.info("code-profiles", `design-criteria lookup for ${target.state}/${target.ahj} was queued for ${target.profileKey}; it now resolves to ${key}`);
  }
  const own = resolved.kind === "create" ? null : { key, profile: resolved.profile };
  if (result.provider === "stub") return { saved: false, filled: [], skipped: [], reason: "stub LLM (no API key)", profileKey: key };
  if (!result.webGrounded) return { saved: false, filled: [], skipped: [], reason: "not web-grounded — model memory is not stored as a design criterion", profileKey: key };
  const base: JurisdictionCodeProfile = own?.profile ?? {
    key: "", state: target.state, ahj: target.ahj, confidence: "seeded",
    adoptedCodes: [], amendments: [], designCriteria: {}, prescriptive: {}, fireSetbacks: [], citations: [], updatedAt: "",
  };
  const dc: JurisdictionDesignCriteria = { ...base.designCriteria };
  const citations = [...base.citations];
  const filled: string[] = [];
  const skipped: string[] = [];
  const official: string[] = [];
  const at = nowIso();
  for (const v of result.values ?? []) {
    const url = String(v.sourceUrl || "").trim();
    if (!/^https?:\/\//i.test(url)) { skipped.push(`${v.criterion} (no source URL)`); continue; }
    const value = criterionValue(v);
    if (value == null) { skipped.push(`${v.criterion} (unusable value)`); continue; }
    const field = criterionField(v);
    const land = landing.get(v);
    const isOfficial = land?.tier === "official";
    const had = (dc as Record<string, unknown>)[field];
    if (had !== undefined && had !== null && had !== "") {
      // WRITE RULES PER FIELD (#683): an official read replaces a seeded value; an official value is
      // refreshed only by an official read from the SAME host; a seeded read never replaces either.
      const onFile = officialCitationFor(base.citations, `designCriteria.${field}`);
      if (!isOfficial) { skipped.push(`${field} (already on file)`); continue; }
      // A value a PERSON applied from the AHJ's own correction is that person's statement: an
      // automatic read never replaces it (rule 3's spirit), official or not.
      if (base.citations.filter((c) => c.field === `designCriteria.${field}`).pop()?.kind === "ahj_correction") { skipped.push(`${field} (applied by a person from an AHJ correction)`); continue; }
      if (onFile && onFile.host !== land!.host) { skipped.push(`${field} (official value on file from ${onFile.host})`); continue; }
    }
    if (verifiedStateLayerNote(db, target.state, "designCriteria", field)) { skipped.push(`${field} (the state's verified profile sets it)`); continue; }
    (dc as Record<string, unknown>)[field] = value;
    // The field's earlier lookup citations go with the value they backed (one citation per value).
    for (let i = citations.length - 1; i >= 0; i--) {
      if (citations[i].field === `designCriteria.${field}` && citations[i].kind === "design_criteria_research") citations.splice(i, 1);
    }
    // A project-type handout is kept (seeded, like every lookup value) but FLAGGED on its citation.
    citations.push({
      label: `Design criteria lookup: ${field} = ${value}`, sourceUrl: url.slice(0, 500), kind: "design_criteria_research", field: `designCriteria.${field}`,
      ...(v.quote ? { quote: String(v.quote).slice(0, 240) } : {}), at, ...(v.weakSource ? { weakSource: String(v.weakSource).slice(0, 200) } : {}),
      ...(isOfficial && !v.weakSource ? { tier: "official" as const, fetchedAt: land!.fetchedAt } : {}),
    });
    filled.push(field);
    if (isOfficial && !v.weakSource) official.push(field);
  }
  if (!filled.length) return { saved: false, filled, skipped, reason: "nothing new to fill", profileKey: key };
  if (!dc.sourceUrl) dc.sourceUrl = citations.filter((c) => c.kind === "design_criteria_research").pop()?.sourceUrl;
  upsert(db, { ...base, designCriteria: dc, citations }, { confidence: "seeded" });
  addAuditLog(db, null, "system", "design criteria lookup", "code_profile.design_criteria_researched", { profileKey: key, filled, skipped, ...(official.length ? { official } : {}) });
  return { saved: true, filled, skipped, profileKey: key, ...(official.length ? { official } : {}) };
}

type LookupValue = DesignCriteriaResearchResult["values"][number];

/** A lookup value as the row stores it, or null when it is not a usable value for its field. */
function criterionValue(v: LookupValue): number | string | null {
  // One category, or a published two-category list ("B or C", #210): llm.exposureValue.
  if (v.criterion === "windExposure") return exposureValue(v.value);
  if (v.criterion === "seismicDesignCategory") return /^(?:A|B|C|D[012]?|E|F)$/i.test(String(v.value).trim()) ? String(v.value).trim().toUpperCase() : null;
  if (v.criterion === "riskCategory") return /^(?:I|II|III|IV)$/i.test(String(v.value).trim()) ? String(v.value).trim().toUpperCase() : null;
  if (v.criterion === "weathering") return /^(?:negligible|moderate|severe)$/i.test(String(v.value).trim()) ? String(v.value).trim().toLowerCase() : null;
  if (v.criterion === "termite") return typeof v.value === "string" && v.value.trim() && v.value.trim().length <= 120 ? v.value.trim() : null;
  // Soil bearing is published in the thousands (1,500 psf): its own bounds, not the load cap below.
  if (v.criterion === "soilBearingPsf") return typeof v.value === "number" && Number.isFinite(v.value) && v.value >= 500 && v.value <= 20000 ? v.value : null;
  return typeof v.value === "number" && Number.isFinite(v.value) && v.value > 0 && v.value < 400 ? v.value : null;
}

/** pg(asd) is ANOTHER quantity (allowable-stress, ~0.7 x Pg): stored in its own field, never in
 *  groundSnowLoadPsf, which every rule compares with a plan's strength-level Pg. */
function criterionField(v: LookupValue): keyof JurisdictionDesignCriteria {
  return v.criterion === "groundSnowLoadPsf" && v.qualifier === "pg_asd" ? "groundSnowLoadAsdPsf" : v.criterion;
}

const pageKey = (u: string): string => { try { const x = new URL(u); return `${x.hostname.toLowerCase()}${x.pathname.replace(/\/$/, "")}${x.search}`; } catch { return ""; } };

/**
 * EACH LOOKUP VALUE THROUGH THE ONE LANDING FUNCTION (#683): official only when it was read on the
 * authority's official host (a government host, or a domain a PERSON verified as the AHJ's own),
 * the quote names the value, and the quote is in the page bytes THIS process retrieved (the
 * issuer-site probe's read). A model's answer has no retrieved page: seeded.
 */
function officialLandings(db: AppDb, target: { state: string; ahj: string }, result: DesignCriteriaResearchResult): Map<LookupValue, { tier: "official" | "seeded"; host: string; fetchedAt: string; reasons: string[] }> {
  const out = new Map<LookupValue, { tier: "official" | "seeded"; host: string; fetchedAt: string; reasons: string[] }>();
  const pages = new Map((result.retrieved ?? []).map((r) => [pageKey(r.url), r]));
  let hosts: string[] | null = null;
  for (const v of result.values ?? []) {
    const page = pages.get(pageKey(String(v.sourceUrl || "")));
    if (!page || v.weakSource) { out.set(v, { tier: "seeded", host: sourceHostOf(String(v.sourceUrl || "")), fetchedAt: "", reasons: [v.weakSource ? "a project-type handout" : "the page was not read by this process"] }); continue; }
    hosts ??= personVerifiedAuthorityHostsSync(db, target.state, target.ahj);
    const value = criterionValue(v);
    const r = landingTierFor({ sourceUrl: String(v.sourceUrl), quote: v.quote, value: value ?? String(v.value), ...(v.publishedValue !== undefined ? { publishedValue: v.publishedValue } : {}), fetchedAt: page.fetchedAt, retrievedText: page.text, verifiedAuthorityHosts: hosts });
    out.set(v, { ...r, fetchedAt: page.fetchedAt });
  }
  return out;
}

/** The authority's person-verified own hosts (issuerDesignCriteria.personVerifiedAuthorityHosts),
 *  plus the hosts the AHJ's own row cites when a PERSON verified that row. */
function personVerifiedAuthorityHostsSync(db: AppDb, state: string, ahj: string): string[] {
  const own = ownCodeProfileRow(db, state, ahj)?.profile ?? null;
  const verifiedUrls = own && own.confidence === "verified" && own.verifiedBy && own.verifiedBy !== "reference-seed" ? issuerUrlsIn(own) : [];
  // A government page's vouch counts as well as a person's (owner, 2026-11-13; governmentVouches.ts).
  return officialAuthorityHosts(db, state, ahj, verifiedUrls);
}

const OFFICIAL_CONFLICT_ACTION = "code_profile.official_conflict";

/** Record (once per distinct finding) each OFFICIAL read that disagrees with a human-verified row.
 *  The row is never written (rule 3). (A field the state's human-verified row sets is skipped on the
 *  AHJ's seeded row as before — verifiedStateLayerNote — and records nothing.) */
function recordOfficialConflicts(db: AppDb, row: JurisdictionCodeProfile, result: DesignCriteriaResearchResult, landing: ReturnType<typeof officialLandings>): OfficialConflict[] {
  const out: OfficialConflict[] = [];
  const key = row.key || codeProfileKey(row);
  for (const v of result.values ?? []) {
    const land = landing.get(v);
    if (land?.tier !== "official") continue;
    const value = criterionValue(v);
    if (value == null) continue;
    const field = criterionField(v);
    const current = (row.designCriteria as Record<string, unknown>)[field];
    if (current === value) continue;
    const c: OfficialConflict = { profileKey: key, field: `designCriteria.${field}`, current: (current as number | string | undefined) ?? null, found: value, sourceUrl: String(v.sourceUrl), ...(v.quote ? { quote: String(v.quote).slice(0, 240) } : {}), fetchedAt: land.fetchedAt, createdAt: nowIso() };
    const fp = `${key}|${c.field}|${String(c.current)}|${String(value)}`;
    const seen = db.get<Row>("SELECT id FROM audit_logs WHERE action = ? AND details LIKE ? ESCAPE '\\' LIMIT 1", [OFFICIAL_CONFLICT_ACTION, `%"fingerprint":"${likeLiteral(fp)}"%`]);
    if (!seen) {
      addAuditLog(db, null, "system", "design criteria lookup", OFFICIAL_CONFLICT_ACTION, { ...c, fingerprint: fp } as unknown as Record<string, unknown>);
      logger.warn("code-profiles", `human-verified ${key}: the official page ${c.sourceUrl} states ${c.field} = ${String(value)}, the row says ${String(c.current)} — kept as a conflict for a person; the row is unchanged`);
    }
    out.push(c);
  }
  return out;
}

/** Official reads that still disagree with a human-verified row: for a person (GET /api/code-profiles). */
export function listOfficialConflicts(db: AppDb, profileKey?: string): OfficialConflict[] {
  const rows = db.query<Row>(
    `SELECT details FROM audit_logs WHERE action = ? ${profileKey ? "AND details LIKE ? ESCAPE '\\'" : ""} ORDER BY created_at DESC LIMIT 500`,
    profileKey ? [OFFICIAL_CONFLICT_ACTION, `%"profileKey":"${likeLiteral(profileKey)}"%`] : [OFFICIAL_CONFLICT_ACTION],
  );
  const newest = new Map<string, OfficialConflict>();
  for (const r of rows) {
    let c: OfficialConflict;
    try { c = JSON.parse(text(r.details)) as OfficialConflict; } catch { continue; }
    if (!c?.profileKey || (profileKey && c.profileKey !== profileKey)) continue;
    const slot = `${c.profileKey}|${c.field}`;
    if (!newest.has(slot)) newest.set(slot, c);
  }
  const out: OfficialConflict[] = [];
  for (const c of newest.values()) {
    const row = db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [c.profileKey]);
    if (!row || text(row.confidence) !== "verified") continue;
    // The field's block: a design criterion, or a battery (ESS) rule (ESS data follow-up).
    const [block, field] = c.field.split(".");
    const now = block === "essRules" || block === "designCriteria" ? ((mapRow(row)[block] ?? {}) as Record<string, unknown>)[field] : undefined;
    if (now === c.found) continue; // a person re-verified it to the official value since
    const { fingerprint: _f, ...rest } = c as OfficialConflict & { fingerprint?: string };
    out.push(rest);
  }
  return out;
}

// ── THE BATTERY (ESS) RULES RESEARCH READ, LANDED FIELD BY FIELD (ESS data follow-up) ─────────────
//
// Code research proposes the jurisdiction's own ESS rules (essRulesResearch.ts), each with its page and
// a verbatim quote. Each value lands through #683's ONE landing function (landingTierFor):
//   official  — the page is on the authority's official host (a government host, or a domain a PERSON
//               verified as its own), the quote contains the value, and the quote is in the bytes THIS
//               process read from that page (confirmed by reading it: a model's own quote of a page we
//               did not read is never enough). A yes/no rule cannot be official: no quote "contains"
//               true, so it lands seeded and a person verifies it;
//   seeded    — everything else. The review applies a seeded value only where it is stricter than the
//               model baseline, and then only as a warning (Helm's #637 bar).
// Write rules per field, as the design-criteria lookup's (#683):
//   a person-verified row is NEVER written (rule 3): an official read that differs from it is recorded
//     as a conflict for a person (listOfficialConflicts), the row unchanged;
//   a value a person applied from an AHJ correction is never replaced;
//   an official read replaces a seeded value; an official value is refreshed only from the SAME host;
//   a seeded read never replaces a value already on file;
//   an AHJ's seeded value never overrides a rule the state's person-verified row sets.

/** A page this process read, for the landing: its URL, the text read, and when. */
export interface RetrievedSourcePage { url: string; text: string; fetchedAt: string }

/** Pages read to confirm official ESS reads, per research (each on the reader's politeness and budget). */
export const ESS_OFFICIAL_CONFIRM_MAX_READS = 4;

export interface EssRulesLanding {
  saved: boolean;
  profileKey: string;
  filled: string[];
  skipped: string[];
  /** Fields that landed official ("from <host>"). */
  official: string[];
  conflicts?: OfficialConflict[];
  /** Pages read to confirm a quote, and what came back. */
  pagesRead?: Array<{ url: string; ok: boolean; reason: string }>;
  reason?: string;
}

const ESS_CONFLICT_ACTOR = "ESS rules research";

/** The row an ESS read lands on: the AHJ's (resolveCriteriaWriteRow: exact, same jurisdiction, or a new
 *  row; a person-verified row it reads is blocked), or for a state-level research the state's row. */
function essWriteRow(db: AppDb, state: string, ahj: string): CriteriaWriteRow | null {
  if (String(ahj || "").trim()) return resolveCriteriaWriteRow(db, state, ahj);
  const st = String(state || "").trim();
  if (!st) return null;
  const key = codeProfileKey({ state: st, ahj: "" });
  const row = db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [key]);
  if (!row) return { kind: "create", key, profile: null };
  const profile = mapRow(row);
  return profile.confidence === "verified"
    ? { kind: "blocked_verified", key, profile, message: `${st}'s state profile is human-verified — it is not changed automatically.` }
    : { kind: "exact", key, profile };
}

/** A rule the STATE's person-verified row sets (an AHJ's seeded value would override it on every read). */
function verifiedStateEssRule(db: AppDb, state: string, key: EssRuleKey): boolean {
  const row = db.get<Row>("SELECT * FROM jurisdiction_code_profiles WHERE profile_key = ?", [codeProfileKey({ state, ahj: "" })]);
  if (!row || text(row.confidence) !== "verified") return false;
  return mapRow(row).essRules?.[key] !== undefined;
}

/** Read each numeric read's page once when it is on an official host (nothing else could land official),
 *  so the landing checks the quote against bytes this process retrieved. */
async function readEssSourcePages(reads: EssRuleRead[], reader: PageReader | null, hosts: string[]): Promise<{ pages: RetrievedSourcePage[]; log: Array<{ url: string; ok: boolean; reason: string }> }> {
  const pages: RetrievedSourcePage[] = [];
  const log: Array<{ url: string; ok: boolean; reason: string }> = [];
  if (!reader) return { pages, log };
  const urls = [...new Set(reads.filter((r) => typeof r.value === "number" && isOfficialSourceHost(r.sourceUrl, hosts)).map((r) => r.sourceUrl))];
  for (const url of urls.slice(0, ESS_OFFICIAL_CONFIRM_MAX_READS)) {
    try {
      const page = await reader.read(url);
      const fetchedAt = nowIso();
      log.push({ url, ok: page.ok, reason: String(page.reason || "").slice(0, 160) });
      if (page.ok && page.text) pages.push({ url, text: page.text, fetchedAt });
    } catch (err) {
      log.push({ url, ok: false, reason: (err instanceof Error ? err.message : String(err)).slice(0, 160) });
    }
  }
  return { pages, log };
}

/** Each read through the one landing function. A yes/no rule is never official (no quote contains true). */
function essLandings(reads: EssRuleRead[], pages: RetrievedSourcePage[], hosts: string[]): Map<EssRuleRead, { tier: "official" | "seeded"; host: string; fetchedAt: string; reasons: string[] }> {
  const byPage = new Map(pages.map((p) => [pageKey(p.url), p]));
  const out = new Map<EssRuleRead, { tier: "official" | "seeded"; host: string; fetchedAt: string; reasons: string[] }>();
  for (const r of reads) {
    const host = sourceHostOf(r.sourceUrl);
    if (typeof r.value !== "number") { out.set(r, { tier: "seeded", host, fetchedAt: "", reasons: ["a yes/no rule: no quote can contain the value, so a person verifies it"] }); continue; }
    const page = byPage.get(pageKey(r.sourceUrl));
    const land = landingTierFor({
      sourceUrl: r.sourceUrl, quote: r.quote, value: r.value, ...(r.publishedValue !== undefined ? { publishedValue: r.publishedValue } : {}),
      ...(page ? { fetchedAt: page.fetchedAt, retrievedText: page.text } : {}), verifiedAuthorityHosts: hosts,
    });
    out.set(r, { ...land, fetchedAt: page?.fetchedAt ?? "" });
  }
  return out;
}

/** Record (once per distinct finding) each OFFICIAL ESS read that disagrees with a person-verified row. */
function recordEssOfficialConflicts(db: AppDb, row: JurisdictionCodeProfile, reads: EssRuleRead[], landing: ReturnType<typeof essLandings>): OfficialConflict[] {
  const out: OfficialConflict[] = [];
  const key = row.key || codeProfileKey(row);
  for (const r of reads) {
    const land = landing.get(r);
    if (land?.tier !== "official" || typeof r.value !== "number") continue;
    const current = row.essRules?.[r.key];
    if (current === r.value) continue;
    const c: OfficialConflict = {
      profileKey: key, field: `essRules.${r.key}`, current: typeof current === "number" ? current : current === undefined ? null : String(current),
      found: r.value, sourceUrl: r.sourceUrl, quote: r.quote.slice(0, 240), fetchedAt: land.fetchedAt, createdAt: nowIso(),
    };
    const fp = `${key}|${c.field}|${String(c.current)}|${String(r.value)}`;
    const seen = db.get<Row>("SELECT id FROM audit_logs WHERE action = ? AND details LIKE ? ESCAPE '\\' LIMIT 1", [OFFICIAL_CONFLICT_ACTION, `%"fingerprint":"${likeLiteral(fp)}"%`]);
    if (!seen) {
      addAuditLog(db, null, "system", ESS_CONFLICT_ACTOR, OFFICIAL_CONFLICT_ACTION, { ...c, fingerprint: fp } as unknown as Record<string, unknown>);
      logger.warn("code-profiles", `human-verified ${key}: the official page ${c.sourceUrl} states ${c.field} = ${String(r.value)}, the row says ${String(c.current)} — kept as a conflict for a person; the row is unchanged`);
    }
    out.push(c);
  }
  return out;
}

/**
 * LAND A RESEARCH'S ESS RULE READS on the jurisdiction's row (see the section comment). `reader` reads
 * the official pages to confirm their quotes (null = no page reads: everything lands seeded);
 * `retrieved` = pages the caller already read. Never throws on a page read.
 */
export async function landResearchedEssRules(
  db: AppDb,
  target: { state: string; ahj: string },
  reads: EssRuleRead[],
  opts: { reader?: PageReader | null; retrieved?: RetrievedSourcePage[]; at?: string } = {},
): Promise<EssRulesLanding> {
  const resolved = essWriteRow(db, target.state, target.ahj);
  if (!resolved) return { saved: false, profileKey: "", filled: [], skipped: [], official: [], reason: "no state / jurisdiction" };
  const key = resolved.key;
  const clean = essRuleReadsOf(reads).reads;
  if (!clean.length) return { saved: false, profileKey: key, filled: [], skipped: [], official: [], reason: "no usable ESS rule read" };
  const hosts = String(target.ahj || "").trim() ? personVerifiedAuthorityHostsSync(db, target.state, target.ahj) : [];
  const read = await readEssSourcePages(clean, opts.reader ?? null, hosts);
  const landing = essLandings(clean, [...(opts.retrieved ?? []), ...read.pages], hosts);
  const pagesRead = read.log.length ? { pagesRead: read.log } : {};
  if (resolved.kind === "blocked_verified") {
    const conflicts = recordEssOfficialConflicts(db, resolved.profile, clean, landing);
    return { saved: false, profileKey: key, filled: [], skipped: clean.map((r) => `${r.key} (the row is human-verified)`), official: [], reason: `profile is human-verified — ${resolved.message}`, ...(conflicts.length ? { conflicts } : {}), ...pagesRead };
  }
  const base: JurisdictionCodeProfile = resolved.kind === "create" ? {
    key: "", state: target.state, ahj: target.ahj, confidence: "seeded",
    adoptedCodes: [], amendments: [], designCriteria: {}, prescriptive: {}, fireSetbacks: [], citations: [], updatedAt: "",
  } : resolved.profile;
  const rules: Record<string, number | boolean> = { ...(base.essRules ?? {}) };
  const citations = [...base.citations];
  const filled: string[] = [];
  const skipped: string[] = [];
  const official: string[] = [];
  const at = opts.at && /^\d{4}-\d{2}-\d{2}T/.test(opts.at) ? opts.at : nowIso();
  for (const r of clean) {
    const field = `essRules.${r.key}`;
    const land = landing.get(r)!;
    const isOfficial = land.tier === "official";
    const had = rules[r.key];
    if (had !== undefined) {
      if (citations.filter((c) => c.field === field).pop()?.kind === "ahj_correction") { skipped.push(`${r.key} (applied by a person from an AHJ correction)`); continue; }
      const onFile = officialCitationFor(citations, field);
      if (!isOfficial) { skipped.push(`${r.key} (${onFile ? `official value on file from ${onFile.host}` : "already on file"})`); continue; }
      if (onFile && onFile.host !== land.host) { skipped.push(`${r.key} (official value on file from ${onFile.host})`); continue; }
      if (had === r.value && onFile) { skipped.push(`${r.key} (the same official value is on file)`); continue; }
    }
    if (String(target.ahj || "").trim() && verifiedStateEssRule(db, base.state || target.state, r.key)) { skipped.push(`${r.key} (the state's verified profile sets it)`); continue; }
    rules[r.key] = r.value;
    // One citation per value: the field's earlier research / reference citations go with the value they backed.
    for (let i = citations.length - 1; i >= 0; i--) {
      if (citations[i].field === field && (citations[i].kind === "ess_rules_research" || citations[i].kind === "reference")) citations.splice(i, 1);
    }
    citations.push({
      label: `ESS rule research: ${r.key} = ${String(r.value)}`, sourceUrl: r.sourceUrl.slice(0, 500), kind: "ess_rules_research", field,
      quote: r.quote.slice(0, 300), at,
      // When the page was read: this process's own read when it made one, else when the research answered.
      fetchedAt: land.fetchedAt || at,
      ...(isOfficial ? { tier: "official" as const } : {}),
    });
    filled.push(r.key);
    if (isOfficial) official.push(r.key);
  }
  if (!filled.length) return { saved: false, profileKey: key, filled, skipped, official, reason: "nothing new to land", ...pagesRead };
  upsert(db, { ...base, essRules: rules as JurisdictionEssRules, citations }, { confidence: "seeded" });
  addAuditLog(db, null, "system", ESS_CONFLICT_ACTOR, "code_profile.ess_rules_researched", { profileKey: key, filled, skipped, ...(official.length ? { official } : {}) });
  return { saved: true, profileKey: key, filled, skipped, official, ...pagesRead };
}

/**
 * A SHIPPED CITY / COUNTY PROFILE'S ESS RULES ONTO THE SEEDED ROW ALREADY THERE (seedReferenceAhjProfile),
 * field by field: a blank or a machine-seeded value takes the reference's (with the reference's own
 * citation for that field, kind "reference"); a value read OFFICIAL, a value a person applied from an
 * AHJ correction, and an AHJ value the state's person-verified row sets are kept. (A person-verified
 * row never gets here: the caller proposes instead.) The reference lands seeded: it carries no bytes
 * this process read, so it is never official (#683).
 */
function mergeReferenceEssRules(db: AppDb, row: JurisdictionCodeProfile, ref: JurisdictionCodeProfile): JurisdictionCodeProfile {
  const incoming = essRulesOf(ref.essRules);
  if (!incoming) return row;
  const rules: Record<string, number | boolean> = { ...(row.essRules ?? {}) };
  const citations = [...row.citations];
  let changed = false;
  for (const [k, v] of Object.entries(incoming) as Array<[EssRuleKey, number | boolean]>) {
    const field = `essRules.${k}`;
    const refCite = ref.citations.filter((c) => c.field === field).pop();
    if (rules[k] !== undefined) {
      if (officialCitationFor(citations, field)) continue;
      if (citations.filter((c) => c.field === field).pop()?.kind === "ahj_correction") continue;
      if (rules[k] === v && citations.some((c) => c.field === field && c.kind === "reference")) continue;
    }
    if (String(row.ahj || "").trim() && verifiedStateEssRule(db, row.state, k)) continue;
    rules[k] = v;
    for (let i = citations.length - 1; i >= 0; i--) {
      if (citations[i].field === field && (citations[i].kind === "ess_rules_research" || citations[i].kind === "reference")) citations.splice(i, 1);
    }
    if (refCite) {
      const { tier: _t, fetchedAt: _f, ...plain } = refCite;
      citations.push({ ...plain, kind: "reference", ...(ref.researchProvenance?.at ? { at: ref.researchProvenance.at } : {}) });
    }
    changed = true;
  }
  return changed ? { ...row, essRules: rules as JurisdictionEssRules, citations } : row;
}

/** Stored placement-rule ids carry this prefix: the reviewer shows ONLY these as "AHJ rule on file"
 *  callouts (a reference/import setback row keeps its own id and behaviour). */
export const PLACEMENT_RULE_ID_PREFIX = "placement-research:";

/**
 * THE AHJ'S OWN PV PLACEMENT RULES ONTO ITS OWN ROW (pvPlacementRules.ts found and grounded them).
 * Fire setbacks / access pathways / placement rules land in fireSetbacks — only when the row holds
 * none (a human's or an import's rules are never replaced); local PV amendments are appended to
 * amendments (deduped). Always seeded; never a human-verified row (resolveCriteriaWriteRow).
 */
export function saveResearchedPlacementRules(
  db: AppDb,
  target: { state: string; ahj: string },
  rules: Array<{ kind: string; rule: string; sourceUrl: string; section?: string }>,
): { saved: boolean; setbacks: number; amendments: number; reason?: string; profileKey: string } {
  const resolved = resolveCriteriaWriteRow(db, target.state, target.ahj);
  if (!resolved) return { saved: false, setbacks: 0, amendments: 0, reason: "no state / jurisdiction", profileKey: "" };
  const key = resolved.key;
  if (resolved.kind === "blocked_verified") return { saved: false, setbacks: 0, amendments: 0, reason: `profile is human-verified — ${resolved.message}`, profileKey: key };
  if (!rules.length) return { saved: false, setbacks: 0, amendments: 0, reason: "no cited rule found", profileKey: key };
  const base: JurisdictionCodeProfile = resolved.kind === "create" ? {
    key: "", state: target.state, ahj: target.ahj, confidence: "seeded",
    adoptedCodes: [], amendments: [], designCriteria: {}, prescriptive: {}, fireSetbacks: [], citations: [], updatedAt: "",
  } : resolved.profile;
  const at = nowIso();
  const who = base.ahj || target.ahj;
  const placement = rules.filter((r) => r.kind !== "local_amendment");
  const local = rules.filter((r) => r.kind === "local_amendment");
  const fireSetbacks = base.fireSetbacks.length ? base.fireSetbacks : placement.map((r, i) => ({
    id: `${PLACEMENT_RULE_ID_PREFIX}${r.kind}:${i + 1}`,
    description: r.rule,
    codeReference: {
      code: `${who} ${r.kind === "fire_setback" || r.kind === "access_pathway" ? "fire access rule" : "PV placement rule"}`,
      section: r.section || "",
      title: r.kind.replace(/_/g, " "),
      adoptionScope: `${who}'s own published rule (seeded from its page — verify before citing as authoritative).`,
      sourceUrl: r.sourceUrl,
      note: "Looked up from the AHJ's own page; the rule is quoted, not checked against the plan.",
    },
  }));
  const amendKey = (a: { code: string; section?: string; summary: string }) => `${a.code}|${a.section ?? ""}|${a.summary}`.toLowerCase();
  const have = new Set(base.amendments.map(amendKey));
  const newAmend = local.map((r) => ({ code: "Local PV amendment", section: r.section || undefined, summary: r.rule.slice(0, 400), sourceUrl: r.sourceUrl }))
    .filter((a) => !have.has(amendKey(a)));
  const addedSetbacks = base.fireSetbacks.length ? 0 : fireSetbacks.length;
  if (!addedSetbacks && !newAmend.length) return { saved: false, setbacks: 0, amendments: 0, reason: "the row already holds placement rules; nothing new", profileKey: key };
  // The citation carries no `kind` (the shared type names two kinds, and this module may not widen
  // it); its label marks it, and it is deduped by label + URL.
  const label = `PV placement / fire access rules (${who})`;
  const citeKeys = new Set(base.citations.map((c) => `${c.label}|${c.sourceUrl}`.toLowerCase()));
  const citations = [...base.citations];
  for (const r of rules) {
    const k = `${label}|${r.sourceUrl.slice(0, 500)}`.toLowerCase();
    if (citeKeys.has(k)) continue;
    citeKeys.add(k);
    citations.push({ label, sourceUrl: r.sourceUrl.slice(0, 500), quote: r.rule.slice(0, 240), at });
  }
  upsert(db, { ...base, fireSetbacks, amendments: [...base.amendments, ...newAmend], citations }, { confidence: "seeded" });
  addAuditLog(db, null, "system", "placement rules lookup", "code_profile.placement_rules_researched", { profileKey: key, setbacks: addedSetbacks, amendments: newAmend.length });
  return { saved: true, setbacks: addedSetbacks, amendments: newAmend.length, profileKey: key };
}

// --- The lookup's checklist -------------------------------------------------------------

/** WHAT THE DESIGN-CRITERIA JOB MUST ANSWER for every AHJ, in display order. */
export const DESIGN_CRITERIA_CHECKLIST: readonly DesignCriteriaChecklistItem[] = [
  "groundSnowLoad", "windSpeed", "windExposure", "seismicDesignCategory", "frostDepth", "riskCategory", "fireSetbacks", "localPvAmendments",
];
const CHECKLIST_FIELDS: Partial<Record<DesignCriteriaChecklistItem, Array<keyof JurisdictionDesignCriteria>>> = {
  groundSnowLoad: ["groundSnowLoadPsf", "groundSnowLoadAsdPsf"],
  windSpeed: ["windSpeedMph"],
  windExposure: ["windExposure"],
  seismicDesignCategory: ["seismicDesignCategory"],
  frostDepth: ["frostDepthIn"],
  riskCategory: ["riskCategory"],
};

const SITE_SPECIFIC_ITEM: Record<NonNullable<DesignCriteriaResearchResult["siteSpecific"]>[number]["criterion"], DesignCriteriaChecklistItem> = {
  groundSnowLoadPsf: "groundSnowLoad", windSpeedMph: "windSpeed", windExposure: "windExposure", seismicDesignCategory: "seismicDesignCategory", frostDepthIn: "frostDepth",
};

/**
 * EVERY CHECKLIST ITEM, EXPLICITLY (pure). A value on the row is found — or weak_source when its
 * lookup citation is flagged (a project-type handout). A missing one is not_found ONLY when the half
 * that asks for it ran web-grounded and complete; otherwise it is not_researched (no API key, a
 * failed or truncated lookup, a lookup that never ran) — "we looked and it isn't published" and "we
 * never looked" are different answers for the operator.
 * `research` null = the criteria lookup did not run; `placementRan` = the placement lookup ran grounded.
 */
export function buildDesignCriteriaChecklist(
  profile: Pick<JurisdictionCodeProfile, "designCriteria" | "fireSetbacks" | "amendments" | "citations"> | null,
  research: DesignCriteriaResearchResult | null,
  placementRan: boolean,
  at: string = nowIso(),
): DesignCriteriaLookupRecord {
  const dc = (profile?.designCriteria ?? {}) as Record<string, unknown>;
  const cites = profile?.citations ?? [];
  const lookupComplete = !!research && research.provider !== "stub" && research.webGrounded && !research.truncated;
  const whyNot = !research ? "the design-criteria lookup did not run"
    : research.provider === "stub" ? "no LLM configured"
      : !research.webGrounded ? "the lookup was not web-grounded"
        : "the lookup was cut off before it finished";
  const items = DESIGN_CRITERIA_CHECKLIST.map((item): DesignCriteriaLookupRecord["items"][number] => {
    const fields = CHECKLIST_FIELDS[item];
    if (fields) {
      const field = fields.find((f) => dc[f] !== undefined && dc[f] !== null && dc[f] !== "");
      if (field) {
        const c = cites.filter((x) => x && x.field === `designCriteria.${field}`).pop();
        if (c?.weakSource) return { item, status: "weak_source", ...(c.sourceUrl ? { sourceUrl: c.sourceUrl } : {}), note: c.weakSource };
        return { item, status: "found", ...(c?.sourceUrl ? { sourceUrl: c.sourceUrl } : {}) };
      }
      // Published only per site (an elevation-banded table, an address lookup): a page for a person.
      const site = research?.webGrounded ? (research.siteSpecific ?? []).find((x) => SITE_SPECIFIC_ITEM[x.criterion] === item) : undefined;
      if (site) return { item, status: "site_specific", sourceUrl: site.sourceUrl, note: site.note || "published per site (elevation band / address lookup), not one jurisdiction-wide value" };
      // The AHJ's own design-criteria page was found but its table did not give this (#210): that
      // page is where a person reads it — never "no jurisdiction-wide value".
      const page = research?.issuerPage;
      if (page && !page.parsed) return { item, status: "candidate_unparsed", sourceUrl: page.url, note: `candidate page found, not parsed: ${page.url}` };
      if (page && lookupComplete) return { item, status: "not_found", sourceUrl: page.url, note: `not stated on the jurisdiction's own design-criteria page (${page.url})` };
      return lookupComplete ? { item, status: "not_found", note: "no jurisdiction-wide value found on an official page" } : { item, status: "not_researched", note: whyNot };
    }
    const have = item === "fireSetbacks" ? (profile?.fireSetbacks ?? []).length > 0 : (profile?.amendments ?? []).length > 0;
    if (have) return { item, status: "found" };
    return placementRan ? { item, status: "not_found", note: "no cited rule found on the AHJ's own pages" } : { item, status: "not_researched", note: "the placement-rules lookup did not run or was not web-grounded" };
  });
  return { at, items };
}

/** Store the checklist on the AHJ's own EXISTING row, as seeded — never a human-verified row
 *  (resolveCriteriaWriteRow), and never a new row created only to say "nothing found" (an empty AHJ
 *  row would read as researched; the job result carries the checklist either way). */
export function saveDesignCriteriaLookupRecord(db: AppDb, target: { state: string; ahj: string }, record: DesignCriteriaLookupRecord): boolean {
  const row = resolveCriteriaWriteRow(db, target.state, target.ahj);
  if (!row || row.kind === "blocked_verified" || row.kind === "create") return false;
  upsert(db, { ...row.profile, designCriteriaLookup: record }, { confidence: "seeded" });
  return true;
}

/** The design_criteria_research job body. `provider` is a test seam; so is `reader`, the page reader
 *  the issuer-site probe uses (#210) — undefined = the production reader (on only when a model key
 *  is set and page reads are allowed), null = no probe. */
export async function runDesignCriteriaResearch(
  db: AppDb,
  payload: { state?: unknown; ahj?: unknown; profileKey?: unknown; placementOnly?: unknown },
  provider?: LLMProvider,
  reader?: PageReader | null,
): Promise<Record<string, unknown>> {
  const state = String(payload.state || "");
  const ahj = String(payload.ahj || "");
  const profileKey = String(payload.profileKey || "") || undefined;
  const placementOnly = payload.placementOnly === true;
  // The job row dedupes from here on (a complete lookup backs off 30 days; an incomplete or FAILED
  // one is retried after DESIGN_RESEARCH_RETRY_MS) — this process's own marker would hold a retry for
  // the whole window. Cleared however the job ends: a lookup that THROWS (#38) used to leave it set,
  // so the gate read "retrying" while ensureDesignCriteriaResearched queued nothing until a restart.
  let mergedKey: string | undefined;
  try {
    return await designCriteriaResearchBody(db, state, ahj, profileKey, placementOnly, provider, (k) => { mergedKey = k; }, reader);
  } finally {
    if (mergedKey) inFlightDesignResearch.delete(mergedKey);
    if (profileKey) inFlightDesignResearch.delete(profileKey);
  }
}

async function designCriteriaResearchBody(
  db: AppDb, state: string, ahj: string, profileKey: string | undefined, placementOnly: boolean, provider: LLMProvider | undefined,
  onMerged: (key: string) => void, reader?: PageReader | null,
): Promise<Record<string, unknown>> {
  const llm = provider ?? (await import("./llm")).createLLMProvider();
  // THE AHJ'S OWN PLACEMENT RULES ride the same job (it runs for every AHJ, a uniform-state one
  // included — Waltham's access-path rule is Waltham's, whatever Massachusetts adopts). Best effort:
  // a failed lookup never fails the criteria half.
  const placementHalf = async (): Promise<Record<string, unknown>> => {
    try {
      const row = resolveCriteriaWriteRow(db, state, ahj);
      if (!row || row.kind === "blocked_verified") return { skipped: "no writable row" };
      if (row.kind !== "create" && row.profile.fireSetbacks.length) return { skipped: "placement rules already on file" };
      if (!llm.webLookup) return { skipped: "no web lookup available" };
      const { researchPlacementRules } = await import("./pvPlacementRules");
      const found = await researchPlacementRules(llm, { ahj, state });
      const saved = saveResearchedPlacementRules(db, { state, ahj }, found.rules);
      return { ...saved, found: found.rules.length, webGrounded: found.webGrounded, ...(found.dropped.length ? { dropped: found.dropped.slice(0, 6) } : {}), ...(found.error ? { error: found.error.slice(0, 300) } : {}) };
    } catch (err) {
      return { error: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300) };
    }
  };
  const own = resolveCriteriaWriteRow(db, state, ahj);
  const dcNow = own && own.kind !== "create" ? own.profile.designCriteria ?? {} : {};
  // ANSWERED needs the STRENGTH-LEVEL pg (#258), as researchWithIssuerPage does: a row holding only
  // the ASD pg (2024 IRC Table R301.2) plus wind still runs the lookup for the pg it lacks. NOTE: the
  // scheduler gate (ensureDesignCriteriaResearched's snowAnswered) still counts ASD-only as answered, so
  // such a row is not re-queued on its own; whether it should be is a cost call, ruled separately.
  const criteriaAnswered = typeof dcNow.groundSnowLoadPsf === "number" && typeof dcNow.windSpeedMph === "number";
  // EVERY CHECKLIST ITEM IS RECORDED (found / weak source / not found / not researched) on the row
  // and in the job result, so a criterion nobody found is a visible gap, never a silent pass.
  const ownProfile = () => {
    const row = resolveCriteriaWriteRow(db, state, ahj);
    return row && row.kind !== "create" ? row.profile : null;
  };
  const placementRan = (placement: Record<string, unknown>): boolean => placement.webGrounded === true && !placement.error;
  const checklist = (research: DesignCriteriaResearchResult | null, placement: Record<string, unknown>): DesignCriteriaLookupRecord => {
    const record = buildDesignCriteriaChecklist(ownProfile(), research, placementRan(placement));
    saveDesignCriteriaLookupRecord(db, { state, ahj }, record);
    return record;
  };
  // A PLACEMENT-ONLY RETRY (#69): the criteria half answered earlier, so it is not re-asked. Its
  // checklist keeps that answer's criteria items (a criterion it never asked would otherwise read
  // "not researched" over the earlier "not found").
  if (placementOnly) {
    const placement = await placementHalf();
    const record = buildDesignCriteriaChecklist(ownProfile(), null, placementRan(placement));
    const earlier = profileKey ? designLookupAttempts(db, profileKey).find((a) => a.jobType === "design_criteria_research"
      && a.status === "done" && !a.placementOnly && !isIncompleteDesignLookup(a) && Array.isArray(a.result?.checklist)) : undefined;
    const before = new Map(((earlier?.result?.checklist ?? []) as DesignCriteriaLookupRecord["items"]).map((i) => [i.item, i]));
    const items = record.items.map((i) => (CHECKLIST_FIELDS[i.item] && i.status === "not_researched" && before.get(i.item)) || i);
    saveDesignCriteriaLookupRecord(db, { state, ahj }, { ...record, items });
    return { saved: false, reason: "placement-rules retry (the criteria half answered earlier)", placementOnly: true, placement, checklist: items };
  }
  if (criteriaAnswered || !llm.researchDesignCriteria) {
    const placement = await placementHalf();
    return { saved: false, reason: criteriaAnswered ? "design criteria already on file" : "provider has no design-criteria lookup", placement, checklist: checklist(null, placement).items };
  }
  const { research, issuerProbe } = await researchWithIssuerPage(db, llm as LLMProvider & Required<Pick<LLMProvider, "researchDesignCriteria">>, state, ahj, own, reader);
  const merged = mergeResearchedDesignCriteria(db, { state, ahj, profileKey }, research);
  onMerged(merged.profileKey);
  const placement = await placementHalf();
  // The lookup's own notes (truncated, pages read, what was dropped and why) reach the job result.
  return {
    ...merged, webGrounded: research.webGrounded, ...(research.truncated ? { truncated: true } : {}),
    ...(research.issuerPage ? { issuerPage: research.issuerPage } : {}), ...(issuerProbe ? { issuerProbe } : {}),
    found: research.values?.length ?? 0, notes: String(research.notes || "").slice(0, 1000), placement, checklist: checklist(research, placement).items,
  };
}

/**
 * THE AHJ'S OWN SITE FIRST, THEN THE WEB (#210). The issuer-site probe (issuerDesignCriteria.ts)
 * reads the AHJ's own host for its design-criteria page; its table goes through the SAME parser the
 * model's answer does (llm.parseDesignCriteriaLookup). When it answers the core criteria (ground
 * snow and wind) no web-search round is spent. Otherwise the web lookup runs as before — handed the
 * candidate page's text as grounding when there is one — and the page's own values come first (the
 * merge fills blanks, first value wins). No issuer host on file, or no reader: exactly the old lookup,
 * and `issuerProbe` says why no page was read (the job result carries it, #250).
 */
async function researchWithIssuerPage(
  db: AppDb,
  llm: LLMProvider & Required<Pick<LLMProvider, "researchDesignCriteria">>,
  state: string, ahj: string,
  own: CriteriaWriteRow | null,
  reader: PageReader | null | undefined,
): Promise<{ research: DesignCriteriaResearchResult; issuerProbe?: string }> {
  const probeMod = await import("./issuerDesignCriteria");
  // Every URL the AHJ's own row cites (its adopted codes, its citations, its criteria page).
  const cited = own && own.kind !== "create" ? probeMod.urlsIn(own.profile) : [];
  const host = probeMod.issuerHostFor(db, state, ahj, cited);
  const pageReader = !host ? null : reader !== undefined ? reader : (await import("./permitProcessLookup")).defaultLookupReader(probeMod.ISSUER_PROBE_MAX_READS);
  let probe: Awaited<ReturnType<typeof probeMod.probeIssuerDesignCriteria>> | null = null;
  if (host && pageReader) {
    try { probe = await probeMod.probeIssuerDesignCriteria(pageReader, { host, ahj, state }); }
    catch (err) { logger.warn("code-profiles", `issuer-site probe failed for ${state}/${ahj}`, { err: err instanceof Error ? err.message : String(err) }); }
  }
  const url = probe?.candidateUrl ?? "";
  const pages = (n: number) => `${n} page${n === 1 ? "" : "s"} read on ${host}`;
  if (!url) {
    // Say why no page was read: a probe skipped in silence reads as a page that does not exist.
    const issuerProbe = !host ? "no issuer host on file"
      : !pageReader ? `issuer host ${host} on file; page reads off`
        : !probe ? `issuer-site probe failed on ${host}`
          : `no design-criteria page found (${pages(probe.pagesRead.length)}${probe.hubBudget !== undefined ? `; hub reads capped at ${probe.hubBudget}` : ""})`;
    return { research: await llm.researchDesignCriteria({ state, ahj }), issuerProbe };
  }
  // The page THIS process read, for the official-source landing (#683): a value whose quote is in
  // these bytes, on the authority's official host, lands official; a model's answer never does. The
  // parser may also bind a value by its own line on it (#333) — the landing is unchanged.
  const retrieved = probe!.candidateText && probe!.candidateReadAt ? [{ url, text: probe!.candidateText, fetchedAt: probe!.candidateReadAt }] : [];
  const { parseDesignCriteriaLookup } = await import("./llm");
  const fromPage = parseDesignCriteriaLookup(probe!.raw ?? {}, true, false, { ahj, state }, retrieved);
  // ANSWERED needs a STRENGTH-LEVEL ground snow (#250): a page giving only the ASD pg (qualifier
  // pg_asd) still sends the web round to look for the strength-level one it does not state.
  const answered = fromPage.values.some((v) => v.criterion === "groundSnowLoadPsf" && v.qualifier !== "pg_asd") && fromPage.values.some((v) => v.criterion === "windSpeedMph");
  const read = pages(probe!.pagesRead.length);
  const dropped = /Dropped: [^]*?\.(?= |$)/.exec(fromPage.notes)?.[0] ?? "";
  if (answered) {
    return { research: {
      provider: "issuer_page", values: fromPage.values, webGrounded: true, issuerPage: { url, parsed: true }, retrieved,
      notes: `Read from the jurisdiction's own design-criteria page ${url} (${read}); no web search spent.${dropped ? ` ${dropped}` : ""}`,
    } };
  }
  const web = await llm.researchDesignCriteria({ state, ahj, issuerPage: { url, text: probe!.candidateText ?? "" } });
  const same = (a: DesignCriteriaResearchResult["values"][number], b: DesignCriteriaResearchResult["values"][number]) => a.criterion === b.criterion && (a.qualifier ?? "") === (b.qualifier ?? "");
  return { research: {
    ...web,
    values: [...fromPage.values, ...(web.values ?? []).filter((v) => !fromPage.values.some((p) => same(p, v)))],
    webGrounded: web.webGrounded || fromPage.values.length > 0,
    issuerPage: { url, parsed: false },
    retrieved,
    notes: `Candidate page found on the jurisdiction's own site, not parsed: ${url} (${read}; ${fromPage.values.length} value${fromPage.values.length === 1 ? "" : "s"} read from it). ${web.notes ?? ""}`.trim(),
  } };
}
