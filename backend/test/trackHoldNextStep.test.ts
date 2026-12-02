// "FILED" IS A REAL STATE, AND A HOLD IS SAID — on the next step, the board and the track card
// (process review 2026-12-01). After a person recorded "I submitted it", the page still said "click
// submit manually", Approve stayed on, and the board showed a filed permit as "Ready to stage · Next:
// You", exactly like a brand-new job. A person's "do not stage again" hold existed only in notes.
//
//   (n1) a job whose only track left is held → track_held, who held it and why, no button, never
//        "stage it again"; still not "all filed" (an unknown never reads as done).
//   (n2) MUST PASS: an un-held track still reads ready_to_stage with the Stage portals button.
//   (n3) a held track beside a stageable one: "ready to stage" names ONLY the stageable track, and a
//        why line says the other is on hold.
//   (n4) a filed permit beside an unstaged NEM: the answer names the NEM only, says the permit is
//        filed with its number, and carries filedTracks (the board's "Filed" chip).
//   (n5) a held track's staged draft is never offered for Approve (no staged_awaiting_submit for it).
//   (n6) a held track whose run paused is never told "then stage again".
//   (f1) the REAL facts loader (one batched query): held from track_holds by family, filedNumber from
//        a person's filing row, and NO filedNumber from a tracking card's number alone (a draft's).
//   (d1) the board chip and the card line, lifted from frontend/dashboard.js: Filed with its number,
//        Held, "not confirmed" for an automation click, everything escaped; nothing for a clean track.
//   (d2) every NextStepKey (track_held included) has a board chip row.
//
// Run: npx tsx backend/test/trackHoldNextStep.test.ts
import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setupStageFixture, check, finish } from "./_stageFixture";

const fx = await setupStageFixture("track-hold-next-step");
process.env.CLIENT_NOTIFICATIONS = "off";
const { db, repo } = fx;
const ns = await import("../src/nextStep");
const tracksMod = await import("../src/submittalTracks");
const holdMod = await import("../src/trackHold");
type TrackFacts = import("../src/nextStep").TrackFacts;
type NextStepFacts = import("../src/nextStep").NextStepFacts;
type RunLite = import("../src/nextStep").RunLite;

const run = (status: string, over: Partial<RunLite> = {}): RunLite => ({
  id: `run-${status}-${Math.random()}`, status, permitType: "nem", startedAt: "2026-11-20T10:00:00.000Z", errorMessage: "", pauseReason: null, ...over,
});
const track = (t: TrackFacts["track"], over: Partial<TrackFacts> = {}): TrackFacts => ({
  track: t, filed: false, filedAt: null, done: false, latestRun: null, onPortal: false, stagedRun: null, gapFillMissing: [], feeDue: false, paymentDue: false, ...over,
});
const facts = (over: Partial<NextStepFacts> = {}): NextStepFacts => ({
  projectId: "p1", status: "ready_to_stage", stageDetail: "", archived: false, ahj: "Portland", utility: "PGE",
  operatorHold: null, openCorrections: [], jobInFlight: null, tracks: [track("nem"), track("combo")], reopenPause: null,
  qcRan: true, qcFails: [], qcReview: [], portalReadings: 0, approvedRunIds: [], ...over,
});
const HELD = { reason: "Filed by hand on the portal", by: "Pat Holder", at: "2026-11-30T09:00:00.000Z", track: "nem" };
const gate = { decision: "ready_to_stage" as const, blockers: [] };
const noStageAgain = (text: string) => text.replace(/do not stage (it|them) again/gi, "");

await check("(n1) only a held track left → track_held with who and why, no button, never 'stage it again', not all filed", () => {
  const step = ns.decideNextStep(facts({ tracks: [track("nem", { held: HELD }), track("combo", { filed: true, filedNumber: "SYN-BLD-1" })], gate, reviewerBlockers: [] }));
  assert.equal(step.key, "track_held");
  assert.equal(step.button, null);
  assert.match(step.headline, /on hold/);
  assert.doesNotMatch(noStageAgain(step.headline), /stage (it )?again|re-stage/i);
  assert.ok(step.why.some((w) => w.text.includes("Pat Holder") && w.text.includes("Filed by hand on the portal")), JSON.stringify(step.why));
  assert.equal(step.allFiled, false, "a held, unfiled track read as all filed");
  assert.deepEqual(step.heldTracks, ["nem"]);
});

await check("(n2) MUST PASS: an un-held track still reads ready_to_stage with the Stage portals button", () => {
  const step = ns.decideNextStep(facts({ gate, reviewerBlockers: [] }));
  assert.equal(step.key, "ready_to_stage");
  assert.equal(step.button?.id, "startAutopilotBtn");
  assert.equal(step.heldTracks, undefined);
  assert.equal(step.filedTracks, undefined);
});

await check("(n3) a held track beside a stageable one: ready_to_stage names only the stageable track; a why says the other is held", () => {
  const step = ns.decideNextStep(facts({ tracks: [track("nem", { held: HELD }), track("combo")], gate, reviewerBlockers: [] }));
  assert.equal(step.key, "ready_to_stage");
  assert.doesNotMatch(step.headline, /interconnection|NEM/i, `the held track is offered to stage: ${step.headline}`);
  assert.ok(step.why.some((w) => /On hold \(do not stage again\)/.test(w.text)), JSON.stringify(step.why));
});

await check("(n4) a filed permit beside an unstaged NEM: names the NEM only, says the permit is filed with its number, carries filedTracks", () => {
  const step = ns.decideNextStep(facts({ status: "awaiting_human_submit", tracks: [track("nem"), track("combo", { filed: true, filedNumber: "SYN-BLD-7" })], gate, reviewerBlockers: [] }));
  assert.equal(step.key, "ready_to_stage");
  assert.doesNotMatch(step.headline, /permit/i, step.headline);
  assert.ok(step.why.some((w) => /Filed: .*SYN-BLD-7.*not staged again/.test(w.text)), JSON.stringify(step.why));
  assert.deepEqual(step.filedTracks, [{ track: "combo", number: "SYN-BLD-7" }]);
  const compact = ns.compactNextStep(step);
  assert.deepEqual(compact.filedTracks, [{ track: "combo", number: "SYN-BLD-7" }], "the board's compact answer drops the filing");
});

await check("(n5) a held track's staged draft is never offered for Approve", () => {
  const staged = run("awaiting_human_submit");
  // The permit still to stage keeps the rule table past 4b (track_held), so the staged-draft rule is asked.
  const step = ns.decideNextStep(facts({ status: "awaiting_human_submit", tracks: [track("nem", { held: HELD, stagedRun: staged, latestRun: staged, onPortal: true }), track("combo")], gate, reviewerBlockers: [] }));
  assert.notEqual(step.key, "staged_awaiting_submit", step.headline);
  assert.equal(step.key, "ready_to_stage", step.headline);
  assert.notEqual(step.button?.id, "approveSubmitBtn");
  assert.equal(step.hasStagedDraft, false);
});

await check("(n6) a held track whose run paused is never told 'then stage again'", () => {
  const paused = run("paused_for_human", { pauseReason: "mfa_captcha" });
  const step = ns.decideNextStep(facts({ tracks: [track("nem", { held: HELD, latestRun: paused }), track("combo", { filed: true })] }));
  assert.equal(step.key, "portal_paused");
  assert.doesNotMatch(step.headline, /then stage again/);
  const unheld = ns.decideNextStep(facts({ tracks: [track("nem", { latestRun: paused }), track("combo", { filed: true })] }));
  assert.match(unheld.headline, /then stage again/, "MUST PASS: the un-held wording changed");
});

await check("(f1) the real facts loader: held by family, filedNumber from a person's filing, never from a tracking card's number", () => {
  const pid = fx.newProject();
  holdMod.setTrackHold(db, repo.getProjectDetail(db, pid).project, "combo", { reason: "Held in the facts test", by: "Pat Holder" });
  tracksMod.markTrackSubmitted(db, repo.getProjectDetail(db, pid).project, "combo", { applicationNumber: "SYN-BLD-8", submittedBy: "Pat Holder" });
  // A draft's number on the NEM tracking card (PowerClerk numbers a draft): never a filing.
  repo.createPermitCheckTarget(db, pid, { targetType: "nem", permitType: "nem", applicationNumber: "SYN-NEM-DRAFT", notes: "a draft's number" });
  const f = ns.loadNextStepFacts(db, [repo.getProjectDetail(db, pid).project]).get(pid)!;
  const combo = f.tracks.find((t) => t.track === "combo")!;
  const nem = f.tracks.find((t) => t.track === "nem")!;
  assert.equal(combo.held?.by, "Pat Holder");
  assert.equal(combo.filedNumber, "SYN-BLD-8");
  assert.equal(nem.held, undefined, "a permit hold reached the utility track");
  assert.equal(nem.filedNumber, undefined, "a tracking card's draft number read as a person's filing");
  const step = ns.computeNextStep(db, pid);
  assert.deepEqual(step.filedTracks, [{ track: "combo", number: "SYN-BLD-8" }]);
});

// ── the dashboard, lifted (no browser) ──────────────────────────────────────────────────────────
const here = path.dirname(fileURLToPath(import.meta.url));
const dashboard = fs.readFileSync(path.join(here, "..", "..", "frontend", "dashboard.js"), "utf8").replace(/\r\n/g, "\n");
const cut = (kind: "function" | "const", name: string): string => {
  const re = kind === "function" ? new RegExp(`^function ${name}\\(`, "m") : new RegExp(`^const ${name} = `, "m");
  const m = re.exec(dashboard);
  if (!m) throw new Error(`dashboard.js: could not find ${kind} ${name}`);
  let depth = 0, end = -1;
  for (let j = dashboard.indexOf("{", m.index); j < dashboard.length; j++) {
    if (dashboard[j] === "{") depth++;
    else if (dashboard[j] === "}") { depth--; if (depth === 0) { end = j + 1; break; } }
  }
  return dashboard.slice(m.index, end) + (kind === "const" ? ";" : "");
};
const bundle = [cut("function", "esc"), cut("function", "fmtDate"), cut("const", "BOARD_TRACK_WORD"), cut("function", "boardFiledHeldChips"), cut("function", "trackFiledHoldHtml"), cut("function", "trackHoldControlHtml")].join("\n\n");
// eslint-disable-next-line no-new-func
const lifted = new Function(`${bundle}\nreturn { boardFiledHeldChips, trackFiledHoldHtml, trackHoldControlHtml };`)() as {
  boardFiledHeldChips: (p: unknown) => string; trackFiledHoldHtml: (t: unknown) => string; trackHoldControlHtml: (t: unknown) => string;
};

await check("(d1) board chip and card line: Filed with its number, Held, 'not confirmed' for an automation click, escaped; nothing for a clean track", () => {
  const board = lifted.boardFiledHeldChips({ nextStep: { filedTracks: [{ track: "combo", number: "SYN-<b>9" }], heldTracks: ["nem"] } });
  assert.match(board, /Permit: Filed SYN-&lt;b&gt;9/);
  assert.match(board, /Interconnection: Held/);
  assert.doesNotMatch(board, /<b>/, "an unescaped number reached the board");
  assert.equal(lifted.boardFiledHeldChips({ nextStep: { key: "ready_to_stage" } }), "", "MUST PASS: a clean job shows a Filed/Held chip");
  const filedCard = lifted.trackFiledHoldHtml({ type: "combo", filed: { via: "submitted", number: "SYN-BLD-9", at: "2026-11-30T00:00:00.000Z", confirmed: true } });
  assert.match(filedCard, />Filed<\/span> as <strong>SYN-BLD-9<\/strong>/);
  assert.match(filedCard, /Stage and Approve are off/);
  const clicked = lifted.trackFiledHoldHtml({ type: "nem", filed: { via: "automation_click", number: "", at: null, confirmed: false } });
  assert.match(clicked, /not confirmed/);
  assert.doesNotMatch(clicked, />Filed</, "an unconfirmed automation click read as Filed");
  const heldCard = lifted.trackFiledHoldHtml({ type: "nem", hold: { track: "nem", reason: "<i>why</i>", setBy: "Pat Holder", setAt: "2026-11-30T00:00:00.000Z" } });
  assert.match(heldCard, /On hold — do not stage again/);
  assert.match(heldCard, /data-track-hold-clear="nem"/);
  assert.doesNotMatch(heldCard, /<i>why/, "an unescaped reason reached the card");
  assert.equal(lifted.trackFiledHoldHtml({ type: "nem" }), "", "MUST PASS: a clean card shows a Filed/Held line");
  assert.match(lifted.trackHoldControlHtml({ type: "nem", status: "not_started" }), /data-track-hold-set="nem"/);
  assert.equal(lifted.trackHoldControlHtml({ type: "nem", status: "not_started", hold: { track: "nem" } }), "", "the set control shows while a hold stands");
});

await check("(d2) every NextStepKey has a board chip row (track_held included)", () => {
  const types = fs.readFileSync(path.join(here, "..", "..", "shared", "src", "types.ts"), "utf8");
  const union = /export type NextStepKey =([\s\S]*?);/.exec(types)![1];
  const keys = [...union.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
  assert.ok(keys.includes("track_held"));
  const chip = cut("const", "NEXT_STEP_CHIP");
  for (const k of keys) assert.ok(new RegExp(`\\b${k}: \\{`).test(chip), `no board chip row for ${k}`);
});

finish("track-hold-next-step");
