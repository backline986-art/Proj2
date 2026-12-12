// THE CONTRACTOR BLOCK IS FILLED FROM THE FILING CLIENT'S OWN RECORD, BOUND BY KEY (#687).
//
// Owner, 2026-12-08: "Keelix fills those out for us using the data it collected." A supervised permit
// learn reached the full application and left the Contractor Information block blank — Contractor
// Business Name, Contractor Address, Contractor City State Zip, Contractor or Representative Contact
// Name, Contractor Email Address — beside a filled licence number, though the client record held
// every value.
//
// THE CAUSE (step 1, named on main 2100eed2 with this fixture before the fix):
//   - nothing outside the model bound a contractor block on a plain page. The contact pass runs only
//     inside a contact dialog; a model that leaves the five boxes blank leaves them blank (the live run).
//   - the one box predicate (contactRoles.contactFieldKind) read "Contractor Address" as no part at all
//     and "Contractor City State Zip" as the ZIP alone — so even the dialog passes could only type the
//     zip into the combined box.
//   - the offline heuristic planner put the PROJECT's city (the homeowner's) into the combined box.
//   - (found by the real-Chromium smoke, contractorBlock.dom.smoke.ts) the learner typed a "Zip"-labelled
//     box through its zip mask, cutting "Fernhollow, OR 97000" to "97000".
//   - a client with no business address had no installerStreet key at all, so the replay typed a
//     silent blank and the stage gate (which names only defined keys) never said why.
//
// MUST-PASS
//   1. the predicate: each of the five boxes → its company key; one combined City State Zip box →
//      installerCityStateZip (one composite key, never a part); an address beside a city/state/zip box
//      is the street line, a lone one the full address; a box under a "Contractor Information" heading
//      whose own label names no one belongs to the block.
//   2. the learn planner (buildPortalPlanner) fills all five from client A's record, each BOUND to its
//      key, over a model that left them blank (the live run) and over a model that typed a literal.
//   3. a second client's job on the same page fills THAT client's values; the steps saved from the
//      learn (convertLiteralsToBoundFields) carry keys and no literal, and a replay for client B
//      resolves client B's values.
//   4. the contact name and email are the client's own, never the filing service's mailbox, even with
//      FILING_CONTACT_EMAIL set.
// MUST-EXCLUDE
//   5. a client with no business address: the address and city/state/zip boxes stay EMPTY (still
//      bound), the plan's notes say which box and why, and no other client's value appears; the
//      replay stage gate names the same gaps.
//   6. an owner's address box beside the block, a licence-number box under the contractor heading,
//      and a lone "City" box elsewhere on the page are not the block's.
//
// KILLS (each run by hand; each turns this file red):
//   (a) contactRoles.contactFieldKind: delete the isCityStateZipLabel line → the combined box is "zip".
//   (b) autoLearn.buildPortalPlanner: delete the applyContractorBlock call → 2, 3, 5 go red.
//   (c) contactRoles.applyContractorBlock: `if (!value) continue;` before the fill → the empty box
//       keeps the model's literal and is not bound (5).
//
//   npx tsx backend/test/contractorBlock.test.ts
import "./_isolate";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RecipeStep } from "../../shared/src/types";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "contractor-block-"));
process.env.AUTOPILOT_DB_PATH = path.join(scratch, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.AUTOPILOT_TEST_SEAMS = "1";
process.env.SEED_TEST_INSTALLER = "false";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.FILING_CONTACT_EMAIL;

let failures = 0;
const check = (name: string, ok: boolean, detail = ""): void => {
  if (!ok) { failures++; console.error(`FAIL - ${name}${detail ? ` — ${detail}` : ""}`); }
  else console.log(`ok   - ${name}`);
};

const { contactFieldKind, contractorBlockBindings, isCityStateZipLabel, applyContractorBlock } = await import("../../shared/src/contactRoles");
const { openDatabase } = await import("../src/db");
const repo = await import("../src/repository");
const { createClient } = await import("../src/clients");
const { resolveRecipeFieldValues, convertLiteralsToBoundFields } = await import("../src/portalRecipes");
const autoLearn = await import("../src/autoLearn");
const { recipeStageGaps } = await import("../src/recipeStageGaps");

// The block as the page shows it (labels only; no client data), with a licence box the learn DID fill,
// an owner box beside it, and a project-site City box on the same page.
const PAGE = [
  { label: "Contractor Business Name", fieldType: "text", section: "Contractor Information" },
  { label: "Contractor Address", fieldType: "text", section: "Contractor Information" },
  { label: "Contractor City State Zip", fieldType: "text", section: "Contractor Information" },
  { label: "Contractor or Representative Contact Name", fieldType: "text", section: "Contractor Information" },
  { label: "Contractor Email Address", fieldType: "text", section: "Contractor Information" },
  { label: "CCB License Number", fieldType: "text", section: "Contractor Information" },
  { label: "Owner Address", fieldType: "text", section: "Contractor Information" },
  { label: "City", fieldType: "text", section: "Project Location" },
  { label: "Next", fieldType: "button" },
];
const BLOCK_KEYS = ["installerCompanyName", "installerStreet", "installerCityStateZip", "installerContactName", "installerEmail"];

// ─── 1. the predicate ────────────────────────────────────────────────────────────────────────────
{
  check("the combined box is none of the three parts (kill a)", contactFieldKind("Contractor City State Zip") === null, String(contactFieldKind("Contractor City State Zip")));
  check("\"Contractor Address\" is a street line; \"Business Address\" is not the company's NAME",
    contactFieldKind("Contractor Address") === "street" && contactFieldKind("Business Address") === "street");
  check("the email box stays an email, not an address", contactFieldKind("Contractor Email Address") === "email");
  for (const l of ["City State Zip", "City, State ZIP", "City/State/Zip", "CityStateZip", "City / State", "State & Zip Code"]) check(`combined: ${JSON.stringify(l)}`, isCityStateZipLabel(l));
  for (const l of ["City", "State", "Zip Code", "State/Province", "Electricity Provider", "Real Estate Agent"]) check(`not combined: ${JSON.stringify(l)}`, !isCityStateZipLabel(l));

  const b = contractorBlockBindings(PAGE.filter((f) => f.fieldType === "text"));
  const keys = Object.fromEntries(b.map((x) => [x.index, x.key]));
  check("the five boxes → the company's five keys, in order", BLOCK_KEYS.every((k, i) => keys[i] === k), JSON.stringify(b));
  check("MUST-EXCLUDE: the licence box, the owner's address and the site City are not the block's",
    keys[5] === undefined && keys[6] === undefined && keys[7] === undefined, JSON.stringify(b));
  const lone = contractorBlockBindings([{ label: "Contractor Address" }, { label: "Contractor Business Name" }]);
  check("a lone address box (no city/state/zip asked) takes the full one-line address",
    lone.find((x) => x.index === 0)?.key === "installerAddress", JSON.stringify(lone));
  const bySection = contractorBlockBindings([
    { label: "Business Name", section: "Contractor Information" }, { label: "Address", section: "Contractor Information" },
    { label: "City", section: "Contractor Information" }, { label: "State", section: "Contractor Information" },
    { label: "Zip", section: "Contractor Information" }, { label: "State License Number", section: "Contractor Information" },
    { label: "Address", section: "Property Owner" },
  ]);
  check("plain labels under a contractor heading belong to the block; three parts → three keys; a licence number and the owner's section do not",
    JSON.stringify(bySection.map((x) => x.key)) === JSON.stringify(["installerCompanyName", "installerStreet", "installerCity", "installerState", "installerZip"]),
    JSON.stringify(bySection));
}

// ─── the fixture: three clients, three jobs ─────────────────────────────────────────────────────
const db = await openDatabase();
const A = createClient(db, {
  companyName: "Alder Ridge Solar Test", legalBusinessName: "Alder Ridge Solar Test LLC", businessEmail: "office@alder-ridge.test",
  contactName: "Robin Testperson", businessAddress: "100 Synthetic Way", businessCity: "Fernhollow", businessState: "OR", businessZip: "97000",
  businessPhone: "5415550100", ccbLicenseNumber: "999001",
} as never);
const B = createClient(db, {
  companyName: "Birchline Energy Test", legalBusinessName: "Birchline Energy Test Inc", businessEmail: "permits@birchline.test",
  contactName: "Casey Mockname", businessAddress: "200 Placeholder Rd", businessCity: "Millbrook", businessState: "OR", businessZip: "97111",
  businessPhone: "5415550200", ccbLicenseNumber: "999002",
} as never);
const C = createClient(db, { companyName: "Cedar Nomail Test", businessEmail: "hello@cedar.test", contactName: "Jordan Sample", ccbLicenseNumber: "999003" } as never);
const job = (clientId: string, street: string) => {
  const p = repo.createProject(db, {
    state: "OR", ahj: "City of Fernhollow", utility: "Zzexample Power", projectAddress: street, city: "Testville", zip: "97498",
    dcKw: 7.2, homeownerName: "Finley Mockdata", homeownerEmail: "homeowner.mockdata@example.test",
  } as never).project;
  db.run("UPDATE projects SET client_id = ? WHERE id = ?", [clientId, p.id]);
  return repo.getProjectDetail(db, p.id).project;
};
const jobA = job(A.id, "1 Test St");
const jobB = job(B.id, "2 Test St");
const jobC = job(C.id, "3 Test St");

type Fill = { selectorIndex: number; value: string; field?: string };
type Plan = { fills: Fill[]; notes?: string };
async function plan(project: typeof jobA, modelFills: Array<{ index: number; field?: string; value: string }> | null): Promise<Plan> {
  autoLearn.setAutoLearnSeamsForTests({ llm: modelFills ? () => ({ planPortalFields: async () => ({ fills: modelFills, atReview: false }) }) as never : null });
  try {
    const { planner } = autoLearn.buildPortalPlanner(db, project, { portalType: "AHJ", scopeType: "ahj", permitType: "structural" });
    return await planner({ url: "https://portal.test/apply", pageTitle: "Application", bodyText: "Contractor Information", alreadyFilledLabels: [], fields: PAGE } as never) as Plan;
  } finally { autoLearn.setAutoLearnSeamsForTests({ llm: null }); }
}
const at = (p: Plan, i: number) => p.fills.find((f) => f.selectorIndex === i);
const blockOf = (p: Plan) => BLOCK_KEYS.map((_, i) => at(p, i));

// ─── 2. client A, a model that left the block blank (the live run) ──────────────────────────────
const LIVE_MODEL = [{ index: 5, field: "ccbLicenseNumber", value: "999001" }];
const valuesA = resolveRecipeFieldValues(db, jobA, "AHJ", "structural");
{
  const p = await plan(jobA, LIVE_MODEL);
  const got = blockOf(p);
  check("2. every contractor box is filled, bound to its key (the live run left all five blank)",
    got.every((f, i) => f?.field === BLOCK_KEYS[i]), JSON.stringify(got));
  check("2. ...with client A's own values",
    got[0]?.value === "Alder Ridge Solar Test LLC" && got[1]?.value === "100 Synthetic Way" && got[2]?.value === "Fernhollow, OR 97000"
      && got[3]?.value === "Robin Testperson" && got[4]?.value === "office@alder-ridge.test", JSON.stringify(got));
  check("2. the combined box is composed from the three parts (one composite binding)", got[2]?.value === valuesA.installerCityStateZip && !!valuesA.installerCity);
  check("2. the licence the model filled is untouched", at(p, 5)?.field === "ccbLicenseNumber");
  check("MUST-EXCLUDE 6: the owner's address and the site City are not filled from the client", !at(p, 6) && at(p, 7)?.field !== "installerCity");
  check("2. nothing is said missing for a complete record", !/left empty/.test(String(p.notes ?? "")), String(p.notes));
}
{
  const p = await plan(jobA, [{ index: 0, value: "Birchline Energy Test Inc" }, { index: 2, field: "city", value: "Testville" }]);
  check("2. a model's literal (another company's name) and a project-city binding are replaced by the client's keys",
    at(p, 0)?.field === "installerCompanyName" && at(p, 0)?.value === "Alder Ridge Solar Test LLC" && at(p, 2)?.field === "installerCityStateZip",
    JSON.stringify(p.fills));
}
{
  const p = await plan(jobA, null); // the offline heuristic planner
  check("2. the offline heuristic: the combined box takes the client's composite, not the project's city",
    at(p, 2)?.field === "installerCityStateZip" && at(p, 2)?.value === "Fernhollow, OR 97000", JSON.stringify(at(p, 2)));
}

// ─── 3. a second client; what the recipe keeps; the replay ──────────────────────────────────────
{
  const p = await plan(jobB, LIVE_MODEL);
  const got = blockOf(p);
  check("3. client B's job fills client B's values",
    got[0]?.value === "Birchline Energy Test Inc" && got[1]?.value === "200 Placeholder Rd" && got[2]?.value === "Millbrook, OR 97111"
      && got[3]?.value === "Casey Mockname" && got[4]?.value === "permits@birchline.test", JSON.stringify(got));
  check("3. ...and none of client A's", !JSON.stringify(got).includes("Alder") && !JSON.stringify(got).includes("Fernhollow, OR"));
}
{
  // What the learner records for a bound fill: selector + note + field, no value (autoLearnAdapter.applyFill).
  const learned: RecipeStep[] = BLOCK_KEYS.map((field, i) => ({ action: "fill", selector: { label: PAGE[i].label }, note: PAGE[i].label, field }));
  const saved = convertLiteralsToBoundFields(learned, valuesA).steps;
  check("3. the saved steps keep their keys and carry no client literal",
    saved.every((s, i) => s.field === BLOCK_KEYS[i] && s.value === undefined), JSON.stringify(saved));
  const valuesB = resolveRecipeFieldValues(db, jobB, "AHJ", "structural");
  check("3. a replay for client B resolves client B's values for every key",
    saved.map((s) => valuesB[String(s.field)]).join("|") === "Birchline Energy Test Inc|200 Placeholder Rd|Millbrook, OR 97111|Casey Mockname|permits@birchline.test",
    saved.map((s) => valuesB[String(s.field)]).join("|"));
  // ─── 5 (replay half): client C's job — the stage gate names the empty boxes ──────────────────
  const valuesC = resolveRecipeFieldValues(db, jobC, "AHJ", "structural");
  const gaps = recipeStageGaps(saved, valuesC, {}).map((g) => g.key);
  check("MUST-EXCLUDE 5: on replay the stage gate names the address and city/state/zip boxes for client C, nothing else",
    gaps.includes("installerStreet") && gaps.includes("installerCityStateZip") && !gaps.includes("installerCompanyName") && !gaps.includes("installerEmail"),
    JSON.stringify(gaps));
}

// ─── 4. the filing service's mailbox never lands in the contractor block ────────────────────────
{
  process.env.FILING_CONTACT_EMAIL = "tracking@filing-service.test";
  try {
    const p = await plan(jobA, [...LIVE_MODEL, { index: 4, field: "filingContactEmail", value: "tracking@filing-service.test" }]);
    check("4. the contractor's email box takes the client's email, never the filing service's",
      at(p, 4)?.field === "installerEmail" && at(p, 4)?.value === "office@alder-ridge.test", JSON.stringify(at(p, 4)));
    check("4. the contact name is the client's contact", at(p, 3)?.value === "Robin Testperson");
  } finally { delete process.env.FILING_CONTACT_EMAIL; }
}

// ─── 5. a client with no address on file ────────────────────────────────────────────────────────
{
  const p = await plan(jobC, [...LIVE_MODEL, { index: 1, value: "100 Synthetic Way" }]);
  const got = blockOf(p);
  check("MUST-EXCLUDE 5: the address and city/state/zip boxes stay EMPTY, still bound to the keys",
    got[1]?.field === "installerStreet" && got[1]?.value === "" && got[2]?.field === "installerCityStateZip" && got[2]?.value === "", JSON.stringify(got));
  check("MUST-EXCLUDE 5: no other client's value (the model's literal from another job is gone)", !JSON.stringify(p.fills).includes("Synthetic Way"));
  check("5. what the client HAS is still filled", got[0]?.value === "Cedar Nomail Test" && got[3]?.value === "Jordan Sample" && got[4]?.value === "hello@cedar.test", JSON.stringify(got));
  const notes = String(p.notes ?? "");
  check("5. the plan says which box and why",
    /"Contractor Address" left empty: the client's record has no business street address/.test(notes)
      && /"Contractor City State Zip" left empty: the client's record has no business city, state and zip/.test(notes), notes);
}
{
  // The pure pass on its own: an index with no field in front of it is skipped, a button never bound.
  const fills: Fill[] = [];
  const empty = applyContractorBlock([undefined, { label: "Contractor Email Address", fieldType: "text" }, { label: "Contractor Name", fieldType: "button" }], fills, { installerEmail: "x@y.test" });
  check("the pass reads text boxes only, at their own indexes", fills.length === 1 && fills[0].selectorIndex === 1 && empty.length === 0, JSON.stringify(fills));
}

db.close?.();
fs.rmSync(scratch, { recursive: true, force: true });
if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log("\ncontractorBlock: all checks passed");
