// #568 — the one answer the approved final-submit click and the review read-back ask about empty
// required boxes (requiredEmptyAtSubmit.ts), and the sweep's "could not read the page" signal.
//
//   MUST-PASS     nothing empty and a readable page -> no refusal (auto-submit proceeds as today).
//   MUST-EXCLUDE  any box empty (from the run's list or the sweep at the click) -> refused, named;
//                 a sweep that could not read the page -> refused ("could not tell" is never "nothing
//                 is empty"); a CAPTCHA box -> refused, named as one only a person types.
//   SUMMARY       the read-back names a box the withheld-literal sentence does not already name, never a
//                 CAPTCHA box, and the same box under its "portal flagged" spelling only once.
//   SWEEP         sweepEmptyRequiredControls says `unreadable` when the page's evaluate throws or answers
//                 nonsense, and not on a page that answered.
//
//   npx tsx portal-bot/src/requiredEmptyAtSubmit.test.ts
import assert from "node:assert/strict";
import { isChallengeBox, requiredEmptyForSummary, requiredEmptyRefusal, requiredEmptyTell } from "./requiredEmptyAtSubmit";
import { sweepEmptyRequiredControls } from "./requiredControlSweep";

let failures = 0;
let passes = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); passes++; console.log(`  ok   - ${label}`); } catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

await check("MUST-PASS: nothing empty on a readable page -> no refusal", () => {
  assert.equal(requiredEmptyRefusal([], []), null);
  assert.equal(requiredEmptyRefusal([], null), null);
});
await check("MUST-EXCLUDE: a box the run's own list carries -> refused, named", () => {
  const r = requiredEmptyRefusal(["* Parcel Number: [Application]"], []);
  assert.ok(r && /1 required box\(es\) still empty: "\* Parcel Number: \[Application\]"/.test(r), String(r));
});
await check("MUST-EXCLUDE: a box only the sweep at the click sees -> refused, named", () => {
  const r = requiredEmptyRefusal([], ["Owner Name — the portal flagged this field"]);
  assert.ok(r && /Owner Name/.test(r), String(r));
});
await check("MUST-EXCLUDE: the sweep could not read the page -> refused", () => {
  const r = requiredEmptyRefusal([], "unreadable");
  assert.ok(r && /could not be read just before the click/.test(r), String(r));
});
await check("MUST-EXCLUDE: an empty CAPTCHA / security-code box -> refused, named as one only a person types", () => {
  for (const box of ["* Type the characters you see in the image above", "Security code", "Enter the verification code", "CAPTCHA"]) {
    assert.ok(isChallengeBox(box), box);
    const r = requiredEmptyRefusal([], [box]);
    assert.ok(r && /only a person types/.test(r) && !/required box\(es\) still empty/.test(r), `${box}: ${r}`);
  }
  assert.equal(isChallengeBox("Parcel Number"), false);
});
await check("one box under two spellings is counted once", () => {
  const r = requiredEmptyRefusal(["Owner Name"], ["Owner Name — the portal flagged this field"]);
  assert.ok(r && /^1 required box/.test(r), String(r));
});
await check("SUMMARY: names a box the withheld sentence does not, never a CAPTCHA box", () => {
  const still = ["* Parcel Number: [Application]", "* Other parties [Application]", "* Type the characters you see [Application]"];
  assert.deepEqual(requiredEmptyForSummary(still, ["* Other parties [Application]"]), ["* Parcel Number: [Application]"]);
  assert.match(requiredEmptyTell(still, ["* Other parties [Application]"]), /1 REQUIRED box\(es\) still EMPTY on the portal: "\* Parcel Number: \[Application\]"/);
  assert.equal(requiredEmptyTell(["* Type the characters you see [Application]"], []), "");
  assert.equal(requiredEmptyTell([], []), "");
});
await check("SWEEP: an evaluate that throws is `unreadable`; one that answers is not", async () => {
  const throwing = { evaluate: async () => { throw new Error("Execution context was destroyed"); } } as never;
  const nonsense = { evaluate: async () => undefined } as never;
  const answered = { evaluate: async () => ({ empty: [], requiredSeen: ["Owner Name"] }) } as never;
  assert.equal((await sweepEmptyRequiredControls(throwing)).unreadable, true);
  assert.equal((await sweepEmptyRequiredControls(nonsense)).unreadable, true);
  assert.equal((await sweepEmptyRequiredControls(answered)).unreadable, undefined);
});

console.log(`\nrequiredEmptyAtSubmit: ${passes} passed, ${failures} failed (of ${passes + failures} checks)`);
if (failures) process.exit(1);
