// A FAILED ROW PICK ON A BORROWED RECIPE WRITES NOTHING ABOUT WHERE THE BORROWER FILES.
//
// Production replay, 2026-11-27: a county job borrowed another city's recipe on the statewide host.
// The replay took another agency's version of the job's address, the portal's "No Building services
// were returned for this address." for THAT row came back as data.notServed — the words alone — and
// staging saved a refused recipe row for the county, wrote "the county does not file this permit on
// that portal" and told a person to confirm the county's own portal. The county files there.
//
// The rule (shared/src/portalNotServed.notServedVerdictInResult): staging acts on "not served" only
// when the words come WITH what the door's reading stood on (readNotServed: the job's own row was
// selected and the services read, or the page has no address list at all). A pick problem — no row
// for the job, another agency's version, a tie, a version that offers no services — carries no
// notServed; it is reported in the run's own words.
//
// Through the real staging path (prepareSubmission on a borrowed recipe, stubbed runner):
//   MUST-EXCLUDE  the words alone (no basis) on a borrowed run: no recipe row for the borrower, no
//                 not-served audit, no "does not file" / "own portal" sentence, the next stage still
//                 borrows, the donor untouched.
//   MUST-EXCLUDE  the replay's pick stops (their real wording): the same, and the failure classifier
//                 never blames the recipe for them.
//   MUST KEEP     a verdict with its basis on a borrowed run (portal-truth D5): the refused row for
//                 the borrower, the donor untouched.
//   npx tsx backend/test/notServedBorrowedPick.test.ts
import "./_isolate"; // FIRST
const { setupStageFixture } = await import("./_stageFixture");
const fx = await setupStageFixture("not-served-borrowed-pick");
const { db, repo, recipes } = fx;
const kb = await import("../src/knowledgeBase");
const pp = await import("../src/permitProcess");
const portalRecipes = await import("../src/portalRecipes");
const notServedMod = await import("../../shared/src/portalNotServed");
const { chooseAddressVersion } = await import("../../portal-bot/src/addressVersion");
const { streetNameSearchTerms } = await import("../../portal-bot/src/addressParse");

const STATEWIDE = "https://aca-oregon.accela.com/oregon/";
const COUNTY = "Quillmere County";
const SENTENCE = "No Building services were returned for this address.";
let failures = 0;
let checks = 0;
const check = (label: string, ok: boolean, detail = ""): void => { checks++; console.log(`  ${ok ? "ok  " : "FAIL"} - ${label}${ok || !detail ? "" : ` :: ${detail}`}`); if (!ok) failures++; };

// The donor: another city's complete structural recipe on the statewide host.
const donorRec = recipes.startPortalRecording(db, { scopeType: "ahj", state: "OR", ahj: "City of Donorvale", utility: "PGE", portalUrl: STATEWIDE, discipline: "structural", portalPlatform: "accela", createdBy: "test" });
const donor = recipes.savePortalRecipeSteps(db, donorRec.id, [
  { action: "goto", value: `${STATEWIDE}Dashboard.aspx`, note: "entry url" },
  { action: "fill", selector: { name: "f1" }, field: "streetNumber", note: "work location: street number" },
  { action: "fill", selector: { name: "f2" }, field: "streetNameSearchPortion", note: "work location: street name (portion)" },
  { action: "click", selector: { text: "Search" }, note: "work location: search" },
  { action: "click", selector: { css: "[data-al-row=\"ar1\"]" }, note: "address version: City Applications" },
  { action: "check", selector: { label: "Residential - Structural" }, note: "record type: Residential - Structural" },
  { action: "click", selector: { text: "Continue Application »" }, note: "record type: continue" },
  { action: "stopForReview", selector: {} },
], { status: "complete" });
// The county's KB row: the statewide URL, nothing on file saying it files elsewhere.
kb.saveResearchedAhjProfile(db, { state: "OR", ahj: COUNTY, utility: "PGE" }, {
  provider: "claude", portalName: "", portalPlatform: "Accela", portalUrl: STATEWIDE, submissionMethod: "online portal",
  requiredDocuments: ["Plan set"], commonCorrections: [], tips: [], submissionSteps: [], confidence: "medium", needsHumanVerification: true, notes: "", webGrounded: true,
});

const countyRows = () => db.query<Record<string, unknown>>("SELECT id, status, flag_reason FROM portal_recipes WHERE ahj = ?", [COUNTY]);
const notServedAudits = () => fx.audits("portal_recipe.not_served").length;
const borrows = (projectId: string): boolean => {
  const project = pp.projectForTrack(repo.getProjectDetail(db, projectId).project, "building");
  const resolved = repo.resolveStagePortal(db, { projectId, project, track: "building", portalType: "mock", isRealPortal: false });
  borrowWhy = `own=${resolved.ownPortalUrl} reason=${String(resolved.borrowDecisionReason).slice(0, 240)}`;
  return resolved.borrowed != null;
};
let borrowWhy = "";
const donorClean = (): boolean => String(fx.recipeRow(donor.id).flag_reason ?? "") === "" && fx.recipeRow(donor.id).status === "complete";
const WRITES_WHERE_IT_FILES = /does not file this permit|own portal|not served there/i;

/** One borrowed building stage whose replay stops with `stop` (the failing step's message / data). */
async function stage(street: string, stop: { message: string; data?: Record<string, unknown> }): Promise<{ projectId: string; msg: string; borrowedBefore: boolean }> {
  const projectId = fx.newProject({ ahj: "City of Tarnwick", street, city: "Tarnwick", zip: "97990", utility: "PGE" });
  repo.updateProject(db, projectId, { trackIssuerBuilding: COUNTY }); // the small city's permits are its county's (operator)
  const borrowedBefore = borrows(projectId);
  if (!borrowedBefore) console.log(`  (not borrowed before the stage: ${borrowWhy})`);
  fx.stubRunner(async () => ({
    ok: false, finalSubmitClicked: false, message: stop.message,
    steps: [{ ok: true, message: "Opened stub portal." }, { ok: false, message: stop.message, ...(stop.data ? { data: stop.data } : {}) }],
  }));
  await repo.prepareSubmission(db, projectId, "building");
  return { projectId, msg: String(fx.latestRun(projectId)?.error_message ?? ""), borrowedBefore };
}

// The replay's own stop wording, from the one chooser (never retyped here).
const JOB = { city: "Tarnwick", zip: "97990", isElectrical: false, issuingAgency: COUNTY, street: "100 D Ave" };
const stopOf = (rows: string[]): string => { const c = chooseAddressVersion(rows, JOB); return c.kind === "stop" ? c.message : ""; };
const OTHER_AGENCY = stopOf(["100 D AVE, DEQ Applications, TARNWICK Quillmere OR 97990"]);
const NO_ROW = stopOf(["100 AVE \"E\", COUNTY APPLICATIONS, TARNWICK QUILLMERE OR 97990"]);
const TIE = stopOf(["100 AVE \"D\", COUNTY APPLICATIONS, TARNWICK QUILLMERE OR 97990 00A1 OWNER, ONE", "100 AVE \"D\", COUNTY APPLICATIONS, TARNWICK QUILLMERE OR 97990 00A2 OWNER, TWO"]);
const VERSION = `Address version: the row selected for this job ("100 D AVE, DEQ Applications, TARNWICK Quillmere OR 97990") offers no services — the portal says "${SENTENCE}" about that version, and that row is an agency's version of the address not known to be the issuing agency's (${COUNTY}). The permit type this job files is not offered here under the selected version: a person chooses the version. This is the portal's answer about one row, not about where this job's permit is filed; nothing was filed.`;

check("fixture: the chooser stops for another agency's version, for no row, and for a tie", !!OTHER_AGENCY && !!NO_ROW && !!TIE, JSON.stringify({ OTHER_AGENCY, NO_ROW, TIE }).slice(0, 400));
check("a lettered street's search terms: the letter the job writes, then the street type (the portal may keep it type-first)", JSON.stringify(streetNameSearchTerms("100 D Ave, Tarnwick, OR, 97990")) === JSON.stringify(["D", "Ave"]), JSON.stringify(streetNameSearchTerms("100 D Ave, Tarnwick, OR, 97990")));

// ── the verdict a backend may act on ────────────────────────────────────────────────────────────
const stepsWith = (data: Record<string, unknown>) => ({ ok: false, steps: [{ ok: true }, { ok: false, data }] });
check("MUST-EXCLUDE: the words alone are not a verdict", notServedMod.notServedVerdictInResult(stepsWith({ notServed: SENTENCE })) === null);
check("MUST-EXCLUDE: a basis with no words is not a verdict", notServedMod.notServedVerdictInResult(stepsWith({ notServedBasis: "row-selected" })) === null);
check("MUST-PASS: the words with their basis are the verdict (replay step data, and a learn result's own fields)",
  notServedMod.notServedVerdictInResult(stepsWith({ notServed: SENTENCE, notServedBasis: "row-selected" }))?.basis === "row-selected"
  && notServedMod.notServedVerdictInResult({ ok: false, notServed: SENTENCE, notServedBasis: "no-address-list" })?.quote === SENTENCE);
check("readNotServed: an unselected list is never the verdict; a selected row beside other versions, or an unconfirmed agency version, is that version's answer",
  notServedMod.readNotServed({ rowSelected: false, otherVersions: 0, addressRowsListed: 2 }).kind === "not-yet"
  && notServedMod.readNotServed({ rowSelected: true, otherVersions: 1, addressRowsListed: 0 }).kind === "version"
  && notServedMod.readNotServed({ rowSelected: true, otherVersions: 0, addressRowsListed: 0, versionUnconfirmed: true }).kind === "version"
  && notServedMod.readNotServed({ rowSelected: true, otherVersions: 0, addressRowsListed: 0 }).kind === "verdict"
  && notServedMod.readNotServed({ rowSelected: false, otherVersions: 0, addressRowsListed: 0 }).kind === "verdict");

// ── the classifier never blames the recipe for a pick stop ──────────────────────────────────────
for (const [name, text] of [["another agency's version", OTHER_AGENCY], ["no row for the job", NO_ROW], ["a tie", TIE], ["a version with no services", VERSION]] as const) {
  const blame = portalRecipes.replayFailureBlamesRecipe(text);
  check(`MUST-EXCLUDE: the pick stop for ${name} never blames the recipe (no demotion, no re-learn)`, blame.blamesRecipe === false && blame.attribution === "not_recipe", `${blame.attribution}: ${blame.reason}`);
}

// ── through staging, on a borrowed recipe ───────────────────────────────────────────────────────
const wordsOnly = await stage("100 D Ave", { message: `Stopped: the portal says this address is not served there — "${SENTENCE}".`, data: { notServed: SENTENCE } });
check("fixture: the county's building stage borrows the donor's recipe on the statewide host", wordsOnly.borrowedBefore);
check("MUST-EXCLUDE the words alone on a borrowed run: no recipe row is created for the borrower", countyRows().length === 0, JSON.stringify(countyRows()));
check("MUST-EXCLUDE ...no not-served refusal is recorded", notServedAudits() === 0, String(notServedAudits()));
check("MUST-EXCLUDE ...the run never says the borrower \"does not file this permit on that portal\" nor sends a person to its \"own portal\"", !/does not file this permit|own portal/i.test(wordsOnly.msg) && /recipe was not changed/.test(wordsOnly.msg), wordsOnly.msg.slice(0, 400));
check("MUST-EXCLUDE ...the next stage still borrows on that host, and the donor is untouched", borrows(wordsOnly.projectId) && donorClean());

for (const [name, text] of [["another agency's version", OTHER_AGENCY], ["no row for the job", NO_ROW], ["a tie", TIE], ["a version with no services", VERSION]] as const) {
  const run = await stage("100 D Ave", { message: text });
  check(`MUST-EXCLUDE a pick stop (${name}) on a borrowed run: nothing is written about where the borrower files — no recipe row, no refusal, no "own portal"`,
    countyRows().length === 0 && notServedAudits() === 0 && !WRITES_WHERE_IT_FILES.test(run.msg.replace(text, "")) && borrows(run.projectId) && donorClean(), run.msg.slice(0, 400));
  check(`MUST-PASS ...the run reports the pick problem in the replay's own words (${name})`, run.msg.includes(text.slice(0, 60)), run.msg.slice(0, 300));
}

// ── MUST KEEP (portal-truth D5): a verdict with its basis ───────────────────────────────────────
const verdict = await stage("100 D Ave", { message: `Stopped: the portal says this address is not served there — "${SENTENCE}".`, data: { notServed: SENTENCE, notServedBasis: "row-selected" } });
check("MUST KEEP (D5): the job's own row selected and the portal still says it — a refused row is saved for the borrower, the donor untouched",
  countyRows().length === 1 && String(countyRows()[0].flag_reason ?? "").startsWith(notServedMod.NOT_SERVED_FLAG_PREFIX) && notServedAudits() === 1 && donorClean() && !borrows(verdict.projectId),
  `${JSON.stringify(countyRows())} audits=${notServedAudits()} msg=${verdict.msg.slice(0, 200)}`);

console.log(failures ? `\n${failures} of ${checks} not-served borrowed-pick check(s) FAILED` : `\nAll ${checks} not-served borrowed-pick checks passed.`);
process.exit(failures ? 1 : 0);
