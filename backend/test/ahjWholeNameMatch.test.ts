// AN AGENCY IS NEVER GIVEN ANOTHER AGENCY'S PROFILE BECAUSE ONE NAME CONTAINS THE OTHER (#490).
//
// A backtest of real first-submission plan sets found a city whose name contains another city's
// name ("North Exampleton" / "Exampleton") handed that other city's process profile: the reviewer
// printed the other city's portal steps and a "structural stamp required" line as this job's. The
// process-profile lookup scored whole-word containment 55 and applied it; the KB fuzzy lookup
// scored compacted containment ("cityofnorthexampleton" ⊃ "exampleton") 82 and applied it.
//
// Pinned here, over a GENERATED list of name pairs (prefix, suffix, compass word, "New",
// "Township"), each against a fixture profile/KB row of the bare city:
//   1. The longer name never receives the bare city's process profile, nor its KB row.
//   2. The bare city still receives its own, under "City of X", "X city" and "X, ST".
//   3. "X County" never receives the city's profile; "X Township" never receives "City of X"'s.
//   4. The near name is offered as "did you mean" (nearAhjProcessProfiles) naming the agency.
//   5. Operator short names that resolved before still resolve (acronym utilities, "Woodburn").
// The reviewer's missing-profile line names that near agency, never applies it.
// Names are made up. Kill check: restore the 55-point containment score and case 1 fails.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) console.log(`ok   - ${name}`);
  else { failures++; console.error(`FAIL - ${name}${detail ? ` — ${detail}` : ""}`); }
}

const BASE = "Exampleton";
const blank = {
  submissionMethod: "", timeline: "", requiresElectricianSign: false, requiresElectricalStamp: false,
  requiresStructuralStamp: false, requiresElectricalPermitApplication: false, requiresBuildingPermitApplication: false,
  requiresSolarChecklist: false, requiresPlanSet: false, requiresUtilityApproval: false, requiresCustomerSignature: false,
  requiresFloodplainCheck: false, requiresJurisdictionCheck: false, otherRequirements: "", reviewerNotes: "", sourceSheet: "fixture",
};
const rich = (ahj: string, note: string) => ({
  ...blank, state: "ZZ", ahj, requiresStructuralStamp: true, requiresPlanSet: true,
  submissionMethod: `${ahj} online portal`, reviewerNotes: `${note} — portal steps that belong to ${ahj} only.`,
});

// The generated "contains the base name" variants: each is a DIFFERENT place.
const prefixes = ["North", "South", "East", "West", "New", "Old", "Port", "Lake", "Fort", "Mount"];
const suffixes = ["Springs", "Heights", "Falls", "Junction", "Park", "Hills", "Beach"];
const containing: string[] = [
  ...prefixes.map((p) => `${p} ${BASE}`),
  ...suffixes.map((s) => `${BASE} ${s}`),
  `${prefixes[0]} ${BASE} ${suffixes[0]}`,
];

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ahj-whole-name-"));
  const refPath = path.join(dir, "reference.json");
  fs.writeFileSync(refPath, JSON.stringify({ profiles: [
    rich(`City of ${BASE}`, "Exampleton city"),
    rich(`${BASE} County`, "Exampleton county"),
    rich(`Lakeview Township`, "Lakeview township"),
    rich(`City of Riverbend`, "Riverbend city"),
  ] }));
  process.env.AHJ_PROCESS_REFERENCE_PATH = refPath;
  process.env.AUTOPILOT_DB_PATH = path.join(dir, "test.db");
  const { findAhjProcessProfile, nearAhjProcessProfiles, jurisdictionNameRelation } = await import("../src/processProfiles");
  const { openDatabase } = await import("../src/db");
  const { importSeededAhjKnowledge, findKnowledgeForLearn } = await import("../src/knowledgeBase");
  const db = await openDatabase();

  const profileFor = (ahj: string, city = "") => findAhjProcessProfile({ state: "ZZ", ahj, city } as never)?.ahj ?? null;

  // 1. A name that only contains the base name is a different government.
  for (const name of containing) {
    for (const spelled of [`City of ${name}`, `${name}`, `${name} city`]) {
      const got = profileFor(spelled);
      check(`"${spelled}" does not receive City of ${BASE}'s profile`, got !== `City of ${BASE}`, String(got));
    }
    check(`"${name}" is a different place than "${BASE}"`, jurisdictionNameRelation(`City of ${name}`, `City of ${BASE}`) === "contained");
  }
  // The AHJ field empty: the mailing city decides, and containment still never applies.
  check("mailing city North Exampleton (no AHJ) gets nothing", profileFor("", `North ${BASE}`) === null);

  // 2. The bare city still receives its own profile under every ordinary spelling.
  for (const spelled of [`City of ${BASE}`, `${BASE}`, `${BASE} city`, `${BASE}, ZZ`, `City of ${BASE} Building Division`]) {
    check(`"${spelled}" receives City of ${BASE}'s profile`, profileFor(spelled) === `City of ${BASE}`, String(profileFor(spelled)));
  }

  // 3. Kinds: a county is not the city; a township is not a city of the same name.
  check(`"${BASE} County" receives the county's profile, not the city's`, profileFor(`${BASE} County`) === `${BASE} County`, String(profileFor(`${BASE} County`)));
  check(`"${BASE} Township" receives neither the city's nor the county's profile`, profileFor(`${BASE} Township`) === null, String(profileFor(`${BASE} Township`)));
  check(`"Township of ${BASE}" likewise`, profileFor(`Township of ${BASE}`) === null, String(profileFor(`Township of ${BASE}`)));
  check(`"City of Lakeview" does not receive Lakeview Township's profile`, profileFor("City of Lakeview") === null, String(profileFor("City of Lakeview")));
  check(`"Lakeview Twp" receives Lakeview Township's profile`, profileFor("Lakeview Twp") === "Lakeview Township", String(profileFor("Lakeview Twp")));
  check("a state mismatch still loses", findAhjProcessProfile({ state: "YY", ahj: `City of ${BASE}` } as never) === null);

  // 4. "Did you mean": offered, naming the agency, never applied.
  const near = nearAhjProcessProfiles({ state: "ZZ", ahj: `City of North ${BASE}` } as never);
  check("North Exampleton is offered City of Exampleton as did-you-mean", near.some((n) => n.ahj === `City of ${BASE}`), JSON.stringify(near));
  check("the did-you-mean never names a county for a city", !near.some((n) => n.ahj === `${BASE} County`), JSON.stringify(near));
  check("an exact match offers no did-you-mean", nearAhjProcessProfiles({ state: "ZZ", ahj: `City of ${BASE}` } as never).length === 0);

  // The reviewer never prints Exampleton's stamp rule for North Exampleton; it names the near agency
  // as a question instead.
  const { buildReviewerReport } = await import("../src/reviewerEngine");
  const report = buildReviewerReport({ id: "p-490", state: "ZZ", ahj: `City of North ${BASE}`, city: `North ${BASE}`, parserSnapshot: {}, documents: [] } as never);
  const text = report.findings.map((f) => `${f.id} ${f.title} ${f.message}`).join("\n");
  check("reviewer: no process profile matched for North Exampleton", report.matchedProcessProfile == null, String(report.matchedProcessProfile?.ahj));
  check("reviewer: no stamp line from Exampleton's profile", !/reviewer\.profile\.structural-stamp/.test(text), text.slice(0, 300));
  check("reviewer: the missing-profile line names the near agency as not applied",
    /City of Exampleton, ZZ\); it is a different agency and was not applied/.test(text), text.slice(0, 400));

  // KB rows (permit_utility_knowledge): the same rule in the fuzzy name lookup.
  importSeededAhjKnowledge(db, { state: "ZZ", ahj: BASE, notes: `${BASE} portal steps.` });
  importSeededAhjKnowledge(db, { state: "ZZ", ahj: "Woodburn", notes: "Woodburn portal steps." });
  for (const name of containing) {
    const got = findKnowledgeForLearn(db, { state: "ZZ", ahj: `City of ${name}` }).ahj?.ahj ?? null;
    check(`KB: "City of ${name}" does not receive the ${BASE} rows`, got !== BASE && got !== `City of ${BASE}`, String(got));
  }
  const ownKb = findKnowledgeForLearn(db, { state: "ZZ", ahj: `City of ${BASE}` }).ahj?.ahj ?? null;
  // (The reference seed also lands the fixture's "City of Exampleton" profile as a KB row: either is its own.)
  check(`KB: "City of ${BASE}" still receives its own row`, ownKb === BASE || ownKb === `City of ${BASE}`, String(ownKb));
  const countyKb = findKnowledgeForLearn(db, { state: "ZZ", ahj: `${BASE} County` }).ahj?.ahj ?? null;
  check(`KB: "${BASE} County" does not receive a city row`, countyKb !== BASE && countyKb !== `City of ${BASE}`, String(countyKb));

  // 5. Operator short names that resolved before still resolve.
  check("KB: short name Woodburn still resolves under City of Woodburn", findKnowledgeForLearn(db, { state: "ZZ", ahj: "City of Woodburn" }).ahj?.ahj === "Woodburn");
  const pge = findKnowledgeForLearn(db, { state: "OR", utility: "PGE" }).utility?.utility ?? "";
  check("KB: utility short name PGE still resolves", ["PGE", "Portland General Electric"].includes(pge), pge);

  if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
  console.log("\nall ok");
}

main().catch((err) => { console.error("FAIL - crashed:", err); process.exit(1); });
