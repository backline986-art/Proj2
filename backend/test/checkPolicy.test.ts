// THE #510 CHECK POLICY, SLICE S0 (shadow mode).
//
// A finding may hold a job only with a cite (owner ruling on #510, 2026-12-03). The table
// (backend/data/reference-check-policy.json) says which checks may hold and what they cite per
// edition; checkPolicy.decideSeverity turns a finding into hold / warn / note. S0 computes it beside
// the live gate (report.policyShadow) and changes nothing.
//
// Pinned here (design section 5, row S0):
//   must pass    every finding id the reviewer, QC and baseline emit resolves to a row;
//   must exclude a hold row with no cite, or with no NEC 2023 entry, fails the table check;
//                an outside id comes back unchanged; an unmapped id is never lowered;
//                a hard-rule module importing checkPolicy fails.
// Plus R0..R10 one by one, the NEC cells against necEditions, and no job or record identifiers in
// the shipped (public) table.
//
// Every fixture is SYNTHETIC. No database, no LLM, no network.
//
// Run: npx tsx backend/test/checkPolicy.test.ts
import "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ReviewerFinding } from "../../shared/src/types";
import {
  applyPolicyLive, decideSeverity, loadPolicyTable, policyShadowFor, policyTableProblems, resolvePolicyRow,
  type PolicyAgencyInput, type PolicyFindingInput, type PolicyRow, type PolicyTable,
} from "../src/checkPolicy";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const SRC = path.join(root, "backend", "src");

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); } catch (e) { failures += 1; console.log(`  FAIL - ${label}: ${(e as Error).message}`); }
};

const table = loadPolicyTable();
const clone = (t: PolicyTable): PolicyTable => JSON.parse(JSON.stringify(t)) as PolicyTable;
const rowOf = (t: PolicyTable, id: string): PolicyRow => {
  const r = t.rows.find((x) => x.id === id);
  if (!r) throw new Error(`no row ${id}`);
  return r;
};
// #645: five rows were measured false and ship as warn only until each is fixed and re-measured.
// The R4..R10 mechanism below was built on two of them (the busbar, the fire pathway); it is still
// exercised on a COPY of the table with those five raised back to hold, so the mechanism stays pinned
// for the day a row is raised again. The shipped table's own five are pinned in "#645" below.
const MEASURED_FALSE_645 = [
  "city.code.basis-mismatch",
  "city.elec.sizing-ocpd-under-125",
  "city.elec.sizing-busbar-120",
  "city.elec.sizing-ocpd-over-ampacity",
  "city.fire.pathway-below-required",
] as const;
const mech = clone(table);
for (const id of MEASURED_FALSE_645) rowOf(mech, id).defaultSeverity = "hold";

// ── The table ──────────────────────────────────────────────────────────────────────────────────
console.log("table");
check("the shipped table loads with rows and a row version", () => {
  assert.ok(table.rows.length > 100, `rows: ${table.rows.length}`);
  assert.match(table.rowVersion, /\S/);
});
check("the shipped table passes every table check", () => {
  assert.deepEqual(policyTableProblems(table), []);
});
check("must exclude: a hold-eligible row with no cite fails the table check", () => {
  const t = clone(mech);
  rowOf(t, "city.elec.sizing-ocpd-under-125").cites = [];
  assert.ok(policyTableProblems(t).some((p) => p.startsWith("city.elec.sizing-ocpd-under-125: hold-capable with no cite")));
});
check("must exclude: a hold-eligible NEC cite with no 2023 entry fails the table check", () => {
  const t = clone(table);
  delete rowOf(t, "city.elec.sizing-string-voc").cites[0].sections!["2023"];
  assert.ok(policyTableProblems(t).some((p) => p === "city.elec.sizing-string-voc: NEC cite has no 2023 entry"));
});
check("must exclude: a hold-eligible data-gap row fails the table check", () => {
  const t = clone(table);
  rowOf(t, "reviewer.core.homeowner").defaultSeverity = "hold";
  assert.ok(policyTableProblems(t).some((p) => p.startsWith("reviewer.core.homeowner: hold-capable but kind data-gap")));
});
check("must exclude: an owner-held / hard-rule id mapped to a lowerable row fails", () => {
  const t = clone(table);
  rowOf(t, "city.struct.stamped-engineering-missing").kind = "code";
  assert.ok(policyTableProblems(t).some((p) => p.startsWith("city.struct.stamped-engineering-missing: must be an outside row")));
});
check("the NEC numbers equal necEditions: a drifted busbar cell fails", () => {
  const t = clone(table);
  rowOf(t, "city.elec.sizing-busbar-120").cites[0].sections!["2020"] = "705.12(B)(2)";
  assert.ok(policyTableProblems(t).some((p) => p.includes("NEC 2020 prints 705.12(B)(2), necEditions has 705.12(B)(3)(2)")));
});
check("a null necEditions cell (NEC 2023 busbar) must be marked unconfirmed in the cite", () => {
  const t = clone(table);
  rowOf(t, "city.elec.sizing-busbar-120").cites[0].unconfirmed = ["2026"];
  assert.ok(policyTableProblems(t).some((p) => p.startsWith("city.elec.sizing-busbar-120: NEC 2023 cell is null or unconfirmed")));
});
check("seeded per-agency rows ship as pending verify and never on an outside row", () => {
  const seeds = table.rows.flatMap((r) => (r.perAgency ?? []).map((p) => ({ r, p })));
  assert.ok(seeds.length >= 3, `seeds: ${seeds.length}`);
  for (const { r, p } of seeds) {
    assert.equal(p.tier, "seeded", `${r.id} ${p.profileKey}`);
    assert.equal(p.pendingVerify, true);
    assert.notEqual(r.kind, "outside");
  }
});
check("the public table carries no job numbers, ask ids or permit record numbers", () => {
  const text = fs.readFileSync(path.join(root, "backend", "data", "reference-check-policy.json"), "utf8");
  const hit = text.match(/\b[A-Z]{2,5}\d{2}-\d{4,}\b|\b1[45]\d{3}\b|\b2[2-4]\d{4}(-\d+)?\b/);
  assert.equal(hit, null, `identifier in the table: ${hit?.[0]}`);
});

// ── Coverage: every emitted id has a row ──────────────────────────────────────────────────────
console.log("coverage");
// A finding id is a dotted, lower-case literal in one of the reviewer / QC / baseline namespaces.
// Trailing-dot literals are startsWith() prefixes, not ids; smoke.ts names ids it only checks for.
const ID_LITERAL = /["'`]((?:city|reviewer|state|installer|critical|cec|historical|docs)\.[a-z0-9_-]+(?:\.[a-z0-9_-]+)*|xcheck-[a-z0-9-]+)["'`]/g;
function emittedIdLiterals(): string[] {
  const ids = new Set<string>();
  for (const f of fs.readdirSync(SRC)) {
    if (!f.endsWith(".ts") || f === "smoke.ts") continue;
    const src = fs.readFileSync(path.join(SRC, f), "utf8");
    for (const m of src.matchAll(ID_LITERAL)) ids.add(m[1]);
  }
  return [...ids].sort();
}
check("must pass: every literal finding id in backend/src resolves to a row", () => {
  const ids = emittedIdLiterals();
  assert.ok(ids.length > 150, `scanned ids: ${ids.length}`);
  const unmapped = ids.filter((id) => !resolvePolicyRow(id, table));
  assert.deepEqual(unmapped, []);
});
check("must pass: the dynamic id families resolve (QC fields, doc slots, eligibility, class, AI)", () => {
  // Every `ruleId: "..."` in backend/src (QC fields, baseline and jurisdiction screens, check records).
  const qcIds = fs.readdirSync(SRC).filter((f) => f.endsWith(".ts") && f !== "smoke.ts")
    .flatMap((f) => [...fs.readFileSync(path.join(SRC, f), "utf8").matchAll(/ruleId: "([a-z0-9_.:-]+)"/g)].map((m) => m[1]));
  assert.ok(qcIds.length > 40, `rule ids: ${qcIds.length}`);
  const samples = [
    ...qcIds, "docs.module_spec.content", "docs.labels.content", "xcheck-pv-breaker-125",
    "eligibility.utility.nem-cap", "project-class.commercial", "ai.review.3",
  ];
  const unmapped = samples.filter((id) => !resolvePolicyRow(id, table));
  assert.deepEqual(unmapped, []);
});
check("an exact id or alias wins over a prefix", () => {
  assert.equal(resolvePolicyRow("eligibility.utility-program.not-on-file", table)?.kind, "knowledge-gap");
  assert.equal(resolvePolicyRow("eligibility.anything-else", table)?.id, "eligibility.limit");
});
check("must exclude: a missing or broken table maps nothing, so nothing is lowered", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-policy-"));
  const broken = path.join(dir, "broken.json");
  fs.writeFileSync(broken, "{ not json");
  for (const file of [broken, path.join(dir, "absent.json")]) {
    const t = loadPolicyTable(file);
    assert.equal(t.rows.length, 0);
    const d = decideSeverity({ checkId: "reviewer.core.homeowner", outcome: "absent", readings: [], ownSeverity: "hold" }, agencyNone(), t);
    assert.equal(d.severity, "hold");
    assert.equal(d.rule, "R1");
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── decideSeverity, rule by rule ───────────────────────────────────────────────────────────────
console.log("decideSeverity");
function agencyNone(): PolicyAgencyInput {
  return { profileKey: "zz|testville city|unknown", editions: [], judgingDay: "2026-12-03" };
}
function agencyNec(year: string, over: Partial<PolicyAgencyInput["editions"][number]> = {}): PolicyAgencyInput {
  return { ...agencyNone(), editions: [{ family: "electrical", year, tier: "verified", effectiveDate: "2024-01-01", ...over }] };
}
const certainValue = (checkId: string, ownSeverity: PolicyFindingInput["ownSeverity"] = "hold"): PolicyFindingInput => ({
  checkId, outcome: "violated", ownSeverity,
  readings: [{ reader: "parser", agrees: true }, { reader: "sheet", agrees: true }],
});
const BUSBAR = "city.elec.sizing-busbar-120";

check("R0 must exclude: an outside id (stamped engineering) comes back unchanged at every severity", () => {
  for (const own of ["hold", "warn", "note"] as const) {
    const d = decideSeverity({ checkId: "city.struct.stamped-engineering-missing", outcome: "unclear", readings: [], ownSeverity: own }, agencyNone(), table);
    assert.equal(d.severity, own);
    assert.equal(d.rule, "R0");
  }
  const tile = decideSeverity({ checkId: "city.struct.tile-stamped-engineering-missing", outcome: "absent", readings: [], ownSeverity: "hold" }, agencyNone(), table);
  assert.equal(tile.severity, "hold");
  const cls = decideSeverity({ checkId: "project-class.size.dc_over_cap", outcome: "violated", readings: [], ownSeverity: "hold" }, agencyNone(), table);
  assert.equal(cls.severity, "hold");
});
check("R1 must exclude: an unmapped id is never lowered", () => {
  const d = decideSeverity({ checkId: "zz.never.seen", outcome: "unclear", readings: [], ownSeverity: "hold" }, agencyNone(), table);
  assert.deepEqual([d.severity, d.rule, d.rowId], ["hold", "R1", null]);
});
check("R1b: by-cause decides with the cause's row; no mapped cause warns", () => {
  const none = decideSeverity({ checkId: "historical.learned-blocker", outcome: "violated", readings: [], ownSeverity: "hold" }, agencyNone(), table);
  assert.deepEqual([none.severity, none.rule], ["warn", "R1b"]);
  const gap = decideSeverity({ checkId: "historical.learned-blocker", causeCheckId: "critical.homeowner", outcome: "violated", readings: [], ownSeverity: "hold" }, agencyNone(), table);
  assert.deepEqual([gap.severity, gap.lane, gap.rule], ["note", "todo", "R2"]);
});
check("R2: a Keelix data gap (homeowner name, account) is a staff to-do note, never a hold", () => {
  for (const id of ["critical.homeowner", "reviewer.core.account", "reviewer.utility.meter-differs-from-bill"]) {
    const d = decideSeverity({ checkId: id, outcome: "absent", readings: [{ reader: "text", agrees: true }], ownSeverity: "hold" }, agencyNec("2020"), table);
    assert.deepEqual([d.severity, d.lane, d.rule], ["note", "todo", "R2"], id);
  }
});
check("R3: a reading-quality row keeps its default", () => {
  const d = decideSeverity({ checkId: "city.elec.dc-size-mismatch", outcome: "violated", readings: [], ownSeverity: "hold" }, agencyNec("2020"), table);
  assert.deepEqual([d.severity, d.rule], ["warn", "R3"]);
});
check("R4: an exact-key verified per-agency row lowers; another key or a seeded row does not", () => {
  const t = clone(mech);
  rowOf(t, BUSBAR).perAgency = [{ profileKey: "zz|testville city|unknown", severity: "warn", tier: "verified", requirement: "synthetic" }];
  assert.equal(decideSeverity(certainValue(BUSBAR), agencyNec("2020"), t).rule, "R4");
  assert.equal(decideSeverity(certainValue(BUSBAR), { ...agencyNec("2020"), profileKey: "zz|other city|unknown" }, t).rule, "R10");
  rowOf(t, BUSBAR).perAgency![0].tier = "seeded";
  assert.equal(decideSeverity(certainValue(BUSBAR), agencyNec("2020"), t).rule, "R10");
});
check("R5: a row that is not hold-eligible returns its default; a seeded per-agency hold does not raise it", () => {
  const d = decideSeverity({ checkId: "city.struct.deck-mount-basis-missing", outcome: "absent", readings: [], ownSeverity: "hold" },
    { ...agencyNone(), profileKey: "or|north bend city|unknown" }, table);
  assert.deepEqual([d.severity, d.rule], ["warn", "R5"]);
});
check("R6 must pass: busbar with two agreeing readers under a verified, dated NEC 2020 holds", () => {
  const d = decideSeverity(certainValue(BUSBAR), agencyNec("2020"), mech);
  assert.deepEqual([d.severity, d.rule], ["hold", "R10"]);
});
check("R6 must exclude: seeded edition, undated newer edition, unconfirmed 2023 cell, unmapped edition, no edition", () => {
  const cases: Array<[string, PolicyAgencyInput, RegExp]> = [
    ["seeded", agencyNec("2020", { tier: "seeded" }), /seeded/],
    ["undated", { ...agencyNone(), editions: [
      { family: "electrical", year: "2017", tier: "verified", effectiveDate: "2019-01-01", successorMandatoryDate: null },
      { family: "electrical", year: "2020", tier: "verified", effectiveDate: null },
    ] }, /no recorded effective date/],
    ["2023 busbar", agencyNec("2023"), /cite not confirmed for NEC 2023/],
    ["2011", agencyNec("2011"), /cite not mapped for NEC 2011/],
    ["none", agencyNone(), /no electrical edition on file/],
  ];
  for (const [label, agency, why] of cases) {
    const d = decideSeverity(certainValue(BUSBAR), agency, mech);
    assert.equal(d.severity, "warn", label);
    assert.equal(d.rule, "R6", label);
    assert.match(d.reason, why, label);
  }
});
check("R6/R8: an older edition still in its phase-in must carry the cite too", () => {
  const phaseIn: PolicyAgencyInput = { ...agencyNone(), editions: [
    { family: "electrical", year: "2020", tier: "verified", effectiveDate: "2021-01-01", successorMandatoryDate: "2027-06-01" },
    { family: "electrical", year: "2023", tier: "verified", effectiveDate: "2026-10-01" },
  ] };
  assert.match(decideSeverity(certainValue(BUSBAR), phaseIn, mech).reason, /NEC 2023/);
  const cutoffPassed: PolicyAgencyInput = { ...agencyNone(), editions: [
    { family: "electrical", year: "2017", tier: "verified", effectiveDate: "2018-01-01", successorMandatoryDate: "2021-01-01" },
    { family: "electrical", year: "2020", tier: "verified", effectiveDate: "2021-01-01" },
  ] };
  assert.equal(decideSeverity(certainValue(BUSBAR), cutoffPassed, mech).severity, "hold");
});
check("R6: a checklist row needs a verified or official list item (and requirementMayBlock for a utility item)", () => {
  const f: PolicyFindingInput = { checkId: "reviewer.utility.one-line", outcome: "absent", unreadPages: 0, ownSeverity: "hold",
    readings: [{ reader: "text", agrees: true }, { reader: "vision", agrees: true, checked: true, confidence: "high" }] };
  assert.equal(decideSeverity(f, { ...agencyNone(), checklistTier: "seeded", requirementMayBlock: true }, table).rule, "R6");
  assert.equal(decideSeverity(f, { ...agencyNone(), checklistTier: "official", requirementMayBlock: false }, table).rule, "R6");
  assert.equal(decideSeverity(f, { ...agencyNone(), checklistTier: "official", requirementMayBlock: true }, table).severity, "hold");
});
check("R6: a required local value from a model default never holds", () => {
  const f: PolicyFindingInput = { checkId: "city.fire.pathway-below-required", outcome: "violated", ownSeverity: "hold",
    readings: [{ reader: "text", agrees: true }, { reader: "vision", agrees: true, checked: true, confidence: "high" }] };
  const residential: PolicyAgencyInput = { ...agencyNone(), editions: [{ family: "residential", year: "2021", tier: "verified", effectiveDate: "2023-10-01" }] };
  assert.equal(decideSeverity(f, { ...residential, valueTier: "model" }, mech).rule, "R6");
  assert.equal(decideSeverity(f, { ...residential, valueTier: "seeded" }, mech).rule, "R6");
  assert.equal(decideSeverity(f, { ...residential, valueTier: "official" }, mech).severity, "hold");
});
check("R7: parser-only or slot-only evidence warns (read, please confirm)", () => {
  for (const reader of ["parser", "slot", "withheld"] as const) {
    const d = decideSeverity({ checkId: BUSBAR, outcome: "violated", readings: [{ reader, agrees: true }], ownSeverity: "hold" }, agencyNec("2020"), mech);
    assert.deepEqual([d.severity, d.rule], ["warn", "R7"], reader);
  }
});
check("R9: a contradicting reading, one reader, or an unread page warns", () => {
  const contradicted = decideSeverity({ checkId: BUSBAR, outcome: "violated", ownSeverity: "hold",
    readings: [{ reader: "parser", agrees: true }, { reader: "sheet", agrees: true }, { reader: "sheet", agrees: false }] }, agencyNec("2020"), mech);
  assert.equal(contradicted.rule, "R9");
  const single = decideSeverity({ checkId: BUSBAR, outcome: "violated", ownSeverity: "hold", readings: [{ reader: "sheet", agrees: true }] }, agencyNec("2020"), mech);
  assert.equal(single.rule, "R9");
  const absence: PolicyFindingInput = { checkId: "city.elec.rapid-shutdown-missing", outcome: "absent", unreadPages: 1, ownSeverity: "hold",
    readings: [{ reader: "text", agrees: true }, { reader: "vision", agrees: true, checked: true, confidence: "high" }] };
  assert.equal(decideSeverity(absence, agencyNec("2020"), mech).rule, "R9");
  assert.equal(decideSeverity({ ...absence, unreadPages: 0 }, agencyNec("2020"), mech).severity, "hold");
});
check("the same finding gets the same severity on every job with the same inputs", () => {
  const a = decideSeverity(certainValue(BUSBAR), agencyNec("2017"), mech);
  const b = decideSeverity(certainValue(BUSBAR), agencyNec("2017"), mech);
  assert.deepEqual(a, b);
});

// ── Shadow ─────────────────────────────────────────────────────────────────────────────────────
console.log("shadow");
const finding = (id: string, severity: ReviewerFinding["severity"], extra: Partial<ReviewerFinding> = {}): ReviewerFinding => ({
  id, severity, category: "project_data", title: id, message: `synthetic ${id}`, cityFeedback: "", designTeamAction: "",
  evidenceNeeded: [], codeReferences: [], installerCallout: false, ...extra,
});
check("shadow records disagreements and unmapped ids and changes no finding", () => {
  const report = { findings: [
    finding("critical.homeowner", "blocker"),
    finding("city.struct.stamped-engineering-missing", "blocker"),
    finding("zz.never.seen", "blocker"),
    finding(BUSBAR, "blocker", { evidenceFound: [{ kind: "source_excerpt", label: "", source: "", excerpt: "", confidence: "high", pageHint: "", screenshotPath: "", verifier: "parser", note: "" }] }),
    finding("city.elec.sizing-busbar-120.pass", "pass", { checkOutcome: "passed" }),
    finding("reviewer.core.ahj", "callout", { overriddenFrom: "blocker" }),
  ] };
  const before = JSON.stringify(report);
  const shadow = policyShadowFor(report, agencyNone(), mech);
  assert.equal(JSON.stringify(report), before, "the report's findings changed");
  assert.equal(shadow.judged, 5);
  assert.deepEqual(shadow.unmapped, ["zz.never.seen"]);
  const by = new Map(shadow.disagreements.map((d) => [d.findingId, d]));
  assert.deepEqual([by.get("critical.homeowner")?.policy, by.get("critical.homeowner")?.lane], ["note", "todo"]);
  assert.equal(by.has("city.struct.stamped-engineering-missing"), false);
  assert.equal(by.has("zz.never.seen"), false);
  assert.deepEqual([by.get(BUSBAR)?.policy, by.get(BUSBAR)?.rule], ["warn", "R6"]);
  assert.equal(by.get("reviewer.core.ahj")?.live, "hold", "the live side is the rule's own severity, before the override");
});

// ── #645: the five measured-false rows warn only ───────────────────────────────────────────────
// The reviewer precision audit and the Wave 2 score (2026-12-05) measured these five false (none meets
// the hold bar), so they warn until each is fixed and re-measured. Each is given the strongest input
// that held before: on the raised copy it still holds (the positive control), on the shipped table it
// warns under R5. Every other hold row keeps hold.
console.log("#645");
const strongestInput645 = (id: (typeof MEASURED_FALSE_645)[number]): { f: PolicyFindingInput; agency: PolicyAgencyInput } => {
  if (id === "city.fire.pathway-below-required") {
    return {
      f: { checkId: id, outcome: "violated", ownSeverity: "hold", readings: [{ reader: "text", agrees: true }, { reader: "vision", agrees: true, checked: true, confidence: "high" }] },
      agency: { ...agencyNone(), editions: [{ family: "residential", year: "2021", tier: "verified", effectiveDate: "2023-10-01" }], valueTier: "official" },
    };
  }
  if (id === "city.code.basis-mismatch") return { f: certainValue(id), agency: { ...agencyNone(), valueTier: "official" } };
  return { f: certainValue(id), agency: agencyNec("2020") };
};
check("#645 must pass: the five rows ship as warn, keep their cites and say why", () => {
  for (const id of MEASURED_FALSE_645) {
    const r = rowOf(table, id);
    assert.equal(r.defaultSeverity, "warn", id);
    assert.ok(r.cites.length > 0, `${id}: cites kept, so raising it again is one field`);
    assert.ok(!(r.perAgency ?? []).some((p) => p.severity === "hold"), `${id}: no per-agency hold raises it`);
    assert.match((r as PolicyRow & { notes?: string }).notes ?? "", /#645/, id);
  }
});
check("#645 must pass: on the input that held before, each of the five now warns (R5), never holds", () => {
  for (const id of MEASURED_FALSE_645) {
    const { f, agency } = strongestInput645(id);
    assert.deepEqual([decideSeverity(f, agency, mech).severity, id], ["hold", id], "positive control: the raised copy holds on this input");
    const d = decideSeverity(f, agency, table);
    assert.deepEqual([d.severity, d.rule, d.rowId], ["warn", "R5", id]);
  }
});
check("#645 must pass: live, a blocker from each of the five stays visible as a warning, its own severity kept", () => {
  for (const id of MEASURED_FALSE_645) {
    const { f, agency } = strongestInput645(id);
    const live = finding(id, "blocker", { policyFacts: { outcome: f.outcome, readings: f.readings, ...(agency.valueTier ? { valueTier: agency.valueTier } : {}) } as ReviewerFinding["policyFacts"] });
    const raised = finding(id, "blocker", { policyFacts: live.policyFacts });
    applyPolicyLive([raised], agency, mech);
    assert.equal(raised.severity, "blocker", `${id}: positive control, the raised copy keeps it a blocker`);
    assert.equal(applyPolicyLive([live], agency, table), 1, id);
    assert.deepEqual([live.severity, live.policyFrom, live.policy?.rule, live.policy?.severity], ["warning", "blocker", "R5", "warn"], id);
  }
});
check("#645 must exclude: every other hold row keeps hold (the set is exactly the earlier one minus the five)", () => {
  const holds = table.rows.filter((r) => r.defaultSeverity === "hold").map((r) => r.id).sort();
  assert.deepEqual(holds, [
    "city.code.amendment-not-met", "city.elec.labels-edition-missing", "city.elec.load-side-calc-missing",
    "city.elec.pvws-arith", "city.elec.pvws-form", "city.elec.rapid-shutdown-edition-evidence",
    "city.elec.rapid-shutdown-missing", "city.elec.sizing-string-voc", "city.elec.supply-side-detail-missing",
    "city.ess.measured", "city.fire.pathways-missing", "city.plan.site-roof-missing", "city.plan.sld-missing",
    "city.struct.anchor-spacing-exceeds-ahj", "city.struct.attachment-detail-missing", "city.struct.design-criteria-below-ahj",
    "city.struct.framing-missing", "city.struct.ground-snow-below-state-minimum", "city.struct.loads-missing",
    "city.struct.seal-out-of-state", "city.struct.span-table-incomplete", "city.struct.tile-attachment-missing",
    "docs.agency-checklist-item", "reviewer.profile.electrical-stamp", "reviewer.utility.item", "state.struct.prescriptive-refused",
  ]);
});
check("#645 must exclude: the string Voc check on the same certain input still holds (R10) on the shipped table", () => {
  const d = decideSeverity(certainValue("city.elec.sizing-string-voc"), agencyNec("2020"), table);
  assert.deepEqual([d.severity, d.rule], ["hold", "R10"]);
});

// ── The rule-1 boundary ────────────────────────────────────────────────────────────────────────
console.log("boundary");
const HARD_RULE_MODULES = [
  "shared/src/portalSafety.ts", "backend/src/portalChannel.ts", "backend/src/auth.ts",
  "backend/src/approvalReviewItems.ts", "backend/src/portalDraft.ts", "portal-bot/src/adapters/recipeAdapter.ts",
  "portal-bot/src/draftSubmitGate.ts",
];
const importsPolicy = (src: string): boolean => /from\s+["'][^"']*checkPolicy["']|import\(\s*["'][^"']*checkPolicy["']\s*\)/.test(src);
check("must exclude: no hard-rule module imports checkPolicy", () => {
  for (const rel of HARD_RULE_MODULES) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.equal(importsPolicy(src), false, rel);
  }
});
check("must exclude: the import grep catches an injected import", () => {
  assert.equal(importsPolicy(`import { decideSeverity } from "./checkPolicy";`), true);
  assert.equal(importsPolicy(`const m = await import("../src/checkPolicy");`), true);
});
check("nothing in portal-bot reads the policy", () => {
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith(".ts") ? [path.join(dir, e.name)] : []);
  const hits = walk(path.join(root, "portal-bot", "src")).filter((f) => importsPolicy(fs.readFileSync(f, "utf8")) || fs.readFileSync(f, "utf8").includes("policyShadow"));
  assert.deepEqual(hits, []);
});
check("automaticSubmitRefusals never reads the policy or its shadow", () => {
  const src = fs.readFileSync(path.join(SRC, "repository.ts"), "utf8");
  const start = src.indexOf("export function automaticSubmitRefusals(");
  assert.ok(start > 0);
  const next = src.indexOf("\nexport ", start + 10);
  const body = src.slice(start, next > 0 ? next : undefined);
  assert.doesNotMatch(body, /checkPolicy|policyShadow|decideSeverity/);
});
check("no backend module but checkPolicy and the gate's attach point reads policyShadow", () => {
  const readers = fs.readdirSync(SRC).filter((f) => f.endsWith(".ts") && f !== "checkPolicy.ts")
    .filter((f) => fs.readFileSync(path.join(SRC, f), "utf8").includes("policyShadow"));
  assert.deepEqual(readers, ["repository.ts"]);
  const repo = fs.readFileSync(path.join(SRC, "repository.ts"), "utf8");
  assert.equal((repo.match(/\bpolicyShadow\b/g) ?? []).length, 1, "repository.ts may only assign the shadow");
});

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall check-policy checks passed");
