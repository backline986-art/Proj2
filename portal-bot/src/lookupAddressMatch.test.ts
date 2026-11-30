// IS WHAT A LOOKUP HOLDS THE JOB'S ADDRESS? (pdx-address)
//
// Pins shared/src/addressMatch.readsAsJobAddress — the one address reading the type-ahead pick and the
// proof of progress share — and the proof's use of it (infoPagePass.infoPageProofStepRefusals with
// formLookup), plus typeaheadBoxSays' select-replacement rule.
//   MUST PASS     the job's street as a portal record words it: upper case, St / Street, Ave / Avenue,
//                 the city / ZIP after it, a directional spelled out, a parcel id after it.
//   MUST EXCLUDE  another house number, another street, another suffix, another directional (or one
//                 the job does not have), a unit the job does not name, another ZIP or city, the
//                 widget's "Not Listed" row, an empty selection.
//   THE PROOF     a required lookup of the main form holding the job's address is proof; the same with
//                 formLookup unread / false (a header or site search), holding another address, a near
//                 miss, or bound to a non-address field holding a reworded value is not.
// All addresses are synthetic: invented streets, numbers and cities.
// Run: tsx portal-bot/src/lookupAddressMatch.test.ts
import assert from "node:assert/strict";
import { readsAsJobAddress } from "../../shared/src/addressMatch";
import { infoPageProofStepRefusals } from "../../shared/src/infoPagePass";
import { typeaheadBoxSays } from "./typeaheadMatch";

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const SITE = { street: "4821 SE 37th Ave", city: "Marrowvale", zip: "97999" };
const PLAIN = { street: "12 ZZ Test Way", city: "Testville", zip: "00001" };

const MUST_PASS: Array<[string, typeof SITE]> = [
  ["4821 SE 37th Ave", SITE],
  ["4821 SE 37TH AVE", SITE],
  ["4821 se 37th avenue", SITE],
  ["4821 Southeast 37th Ave", SITE],
  ["4821 SE 37TH AVE, MARROWVALE, OR 97999", SITE],
  ["4821 SE 37TH AVE - MARROWVALE", SITE],
  ["4821 SE 37TH AVE Parcel: R123456", SITE],
  ["  4821   SE   37th   Ave.  ", SITE],
  ["12 ZZ TEST WAY", PLAIN],
  ["12 ZZ Test Way, Testville 00001", PLAIN],
  ["4821 W Quillfeather Street", { street: "4821 W Quillfeather St", city: "", zip: "" }],
];
const MUST_EXCLUDE: Array<[string, typeof SITE, string]> = [
  ["4820 SE 37TH AVE", SITE, "another house number"],
  ["48210 SE 37TH AVE", SITE, "a house number that only starts the same"],
  ["4821 SE 38TH AVE", SITE, "another street"],
  ["4821 SE 37TH CT", SITE, "another suffix"],
  ["4821 NE 37TH AVE", SITE, "another directional"],
  ["4821 37TH AVE", SITE, "no directional where the job has one"],
  ["4821 SE 37TH AVE UNIT B", SITE, "a unit the job does not name"],
  ["4821 SE 37TH AVE, MARROWVALE, OR 97111", SITE, "another ZIP"],
  ["4821 SE 37TH AVE, ELSEWHERE", SITE, "another city"],
  ["Not Listed", SITE, "the widget's not-listed row"],
  ["", SITE, "an empty selection"],
  ["14 ZZ TEST WAY", PLAIN, "a neighbour"],
  ["12 N ZZ TEST WAY", PLAIN, "a directional the job does not have"],
  ["12 ZZ TEST WAY", { street: "", city: "", zip: "" }, "a job with no street"],
];

check("MUST PASS: the job's street as a portal record words it", () => {
  const missed = MUST_PASS.filter(([t, s]) => !readsAsJobAddress(t, s)).map(([t]) => t);
  assert.deepEqual(missed, []);
});
check("MUST EXCLUDE: another address, a near miss, a non-address row, an empty selection", () => {
  const passed = MUST_EXCLUDE.filter(([t, s]) => readsAsJobAddress(t, s)).map(([t, , why]) => `${t} (${why})`);
  assert.deepEqual(passed, []);
});
check("MUST EXCLUDE: no site at all", () => {
  assert.equal(readsAsJobAddress("12 ZZ TEST WAY", null), false);
  assert.equal(readsAsJobAddress(null, PLAIN), false);
});

// ---- THE PROOF ------------------------------------------------------------------------------
const JOB = { street: "12 ZZ Test Way", city: "Testville", zip: "00001", homeownerName: "ZZ Test Owner" };
const step = (o: Partial<{ field: string; held: string[]; chrome: boolean; formLookup: boolean; value: string }>) => ({
  action: "fill", field: o.field ?? "street", value: o.value ?? "12 ZZ Test Way", held: o.held ?? ["", "12 ZZ TEST WAY, TESTVILLE 00001", "P1"],
  chrome: o.chrome ?? true, ...(o.formLookup === undefined ? {} : { formLookup: o.formLookup }),
});
check("THE PROOF: a required lookup of the main form holding the job's address (worded as the portal's record) is proof", () => {
  assert.deepEqual(infoPageProofStepRefusals(step({ formLookup: true }), JOB), []);
});
check("THE PROOF: the same control with formLookup unread or false (a header box, a site search) stays chrome — refused", () => {
  assert.ok(infoPageProofStepRefusals(step({}), JOB).some((r) => /header, navigation, footer, menu, toolbar, search or lookup/.test(r)));
  assert.ok(infoPageProofStepRefusals(step({ formLookup: false }), JOB).some((r) => /search or lookup/.test(r)));
});
check("THE PROOF: without formLookup the address is compared exactly, as before (a reworded record is not the job's value)", () => {
  assert.ok(infoPageProofStepRefusals(step({ chrome: false }), JOB).some((r) => /does not hold this job's own value/.test(r)));
  assert.deepEqual(infoPageProofStepRefusals(step({ chrome: false, held: ["12 ZZ Test Way"] }), JOB), []);
});
check("THE PROOF: a required lookup holding ANOTHER address, a near miss or nothing is never proof", () => {
  for (const held of [["", "14 ZZ TEST WAY", "P2"], ["", "12 N ZZ TEST WAY", "P3"], ["", "12 ZZ TEST WAY UNIT 4", "P4"], ["", "12 ZZ TEST WAY, ELSEWHERE 00002", "P5"], [""], ["", "Not Listed", "NL"]]) {
    const r = infoPageProofStepRefusals(step({ formLookup: true, held }), JOB);
    assert.ok(r.some((x) => /does not hold this job's own value/.test(x)), `${JSON.stringify(held)} → ${JSON.stringify(r)}`);
  }
});
check("THE PROOF: the address rule is for address bindings only — a lookup bound to another job value is compared exactly", () => {
  const r = infoPageProofStepRefusals(step({ formLookup: true, field: "homeownerName", value: "ZZ Test Owner", held: ["ZZ TEST OWNER JR"] }), JOB);
  assert.ok(r.some((x) => /does not hold this job's own value/.test(x)), JSON.stringify(r));
  assert.deepEqual(infoPageProofStepRefusals(step({ formLookup: true, field: "homeownerName", value: "ZZ Test Owner", held: ["zz test owner"] }), JOB), []);
});
check("THE PROOF: everything else still refuses (a literal, a secret, a gap fill)", () => {
  assert.ok(infoPageProofStepRefusals({ ...step({ formLookup: true }), field: undefined } as never, JOB).length > 0);
  assert.ok(infoPageProofStepRefusals({ ...step({ formLookup: true }), sensitive: true }, JOB).some((r) => /secret/.test(r)));
  assert.ok(infoPageProofStepRefusals({ ...step({ formLookup: true }), gapFill: true }, JOB).some((r) => /gap fill/.test(r)));
});

// ---- typeaheadBoxSays, rule 4 ---------------------------------------------------------------
check("typeaheadBoxSays: the search box of a select-replacement widget is a type-ahead; not when read-only or not a text box", () => {
  assert.match(typeaheadBoxSays({ textBox: true, editable: true, pairedSelect: true }), /select-replacement/);
  assert.equal(typeaheadBoxSays({ textBox: true, editable: false, pairedSelect: true }), "");
  assert.equal(typeaheadBoxSays({ textBox: false, editable: true, pairedSelect: true }), "");
  assert.equal(typeaheadBoxSays({ textBox: true, editable: true, pairedSelect: false }), "");
});

if (failures) { console.error(`\n${failures} lookupAddressMatch check(s) failed`); process.exit(1); }
console.log("\nlookupAddressMatch: all checks passed");
