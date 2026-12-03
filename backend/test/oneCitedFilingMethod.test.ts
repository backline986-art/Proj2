// #500: WHERE AN AGENCY TAKES FILINGS COMES FROM ONE CITED RECORD. The per-job lookup finds how an
// agency takes filings and cites the agency's page; the form search used to write a second, uncited
// "AI AHJ research" row with its own submission method ("Email", "in person", a retired portal), and
// the stage text ("— submitted via …") repeated the uncited row. Pins, through the real write paths
// (savePermitProcessLookup = the lookup's landing; learnAhjPortalFromResearch / saveResearchedAhjProfile
// = the form search's and the research route's door), in BOTH orders:
//   must pass  · after both paths run for a new agency exactly ONE submission method is stored, and it
//                carries a source URL (the lookup's); the research row's method is "unknown";
//              · with no cited answer the method is "unknown" (row, predicate and stage text);
//              · the stage text (describePermitType's callout, the submittal-email draft) shows the
//                cited method, never the research guess;
//   must exclude · a person-verified row is untouched (rule 3);
//              · a cited lookup answer is never downgraded by the uncited path (and a differing
//                researched portal URL is not written beside it — kept as a reference link);
//              · forms the form search found (its forms page) are still saved.
// Made-up agencies only. Run: npx tsx backend/test/oneCitedFilingMethod.test.ts
import "./_isolate"; // FIRST: temp cwd, off the network
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "one-cited-filing-method-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.PROJECT_DOCS_DIR = path.join(tmpDir, "docs");
process.env.SEED_TEST_INSTALLER = "false";
process.env.SKIP_CODE_RESEARCH = "1";
delete process.env.ANTHROPIC_API_KEY;
for (const k of ["CLIENT_NOTIFICATIONS", "BACKGROUND_WORKERS", "FEE_RESEARCH", "PORTAL_URL_RESEARCH", "RUN_TRIAGE", "PERMIT_PROCESS_LOOKUP", "UTILITY_FILING_LOOKUP"]) process.env[k] = "off";
for (const k of ["DOCUMENT_FETCH", "AHJ_FORM_DOWNLOADS", "AHJ_FORM_RESEARCH"]) delete process.env[k];
process.env.DOCUMENT_FETCH_BROWSER = "0";

const { openDatabase } = await import("../src/db");
const { savePermitProcessLookup, getPermitProcessLookup, citedFilingMethodFor, isUnknownFilingMethod } = await import("../src/permitProcess");
const { saveResearchedAhjProfile, saveVerifiedAhjProfile, verifiedFilingFor } = await import("../src/knowledgeBase");
const { learnAhjPortalFromResearch, ensureAhjFormTemplate } = await import("../src/ahjFormAuto");
const { describePermitType, findApplicationProfile, buildSubmittalEmailDraft } = await import("../src/applicationDocs");

const db = await openDatabase();

let failures = 0;
const run = async (label: string, fn: () => void | Promise<void>) => {
  try {
    await fn();
    console.log(`  ok   - ${label}`);
  } catch (err) {
    failures++;
    console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`);
  }
};

const STATE = "WA";
const cited = <T>(value: T, sourceUrl: string, quote: string) => ({ value, sourceUrl, quote, origin: "lookup" as const });
const notFound = (why: string) => ({ value: null, sourceUrl: "", quote: "", origin: "lookup" as const, notFound: why });

/** The lookup's landing: one combo permit, its portal and its channel cited to the agency's page. */
function saveCitedLookup(ahj: string, host: string, channel: { kind: "portal" | "email" | "in_person"; value: string } | null = null): void {
  const page = `https://www.${host}/permits/solar`;
  const portal = `https://permits.${host}/apply`;
  const r = savePermitProcessLookup(db, {
    state: STATE, ahj, lookedUpAt: new Date().toISOString(),
    issuingAgency: cited(ahj, page, `${ahj} Building Division issues solar permits`),
    permitStructure: cited("combo", page, "one combined permit covers rooftop solar"),
    permits: [{
      discipline: "combo", label: "Solar permit",
      issuingAgency: cited(ahj, page, `${ahj} Building Division issues solar permits`),
      portalUrl: channel && channel.kind !== "portal" ? notFound("the page says it is not filed online") : cited(portal, page, `Apply online at ${portal}`),
      recordType: notFound("none"),
      documents: notFound("no list"),
      fee: notFound("none"),
      ...(channel ? { channel: cited(channel, page, channel.kind === "email" ? `Email applications to ${channel.value}` : channel.kind === "in_person" ? `Bring applications to ${channel.value}` : `Apply online at ${channel.value}`) } : {}),
    }],
    notes: [],
  } as never);
  assert.equal(r.saved, true, `lookup for ${ahj} saved`);
}

const project = (ahj: string) => ({
  id: `p-${ahj.replace(/\W+/g, "-")}`, ahj, state: STATE, city: ahj.replace(/^(?:city|town) of /i, ""), zip: "00000", utility: "",
  homeownerName: "Test Owner", projectAddress: "1 Test Rd", systemSizeDcKw: 8, systemSizeAcKw: 7, parserSnapshot: {},
}) as never;

/** The form search's research result: an uncited method guess, a (retired) portal, its forms page. */
const formSearch = (host: string, over: Record<string, unknown> = {}) => ({
  provider: "claude" as const, formName: "Solar application", candidateUrls: [], formType: "building", confidence: "medium" as const,
  notes: "Applications are accepted at the permit counter.",
  formsPageUrl: `https://www.${host}/forms`,
  submissionMethod: "in person at the counter",
  portalPlatform: "In person",
  submittalPortalUrl: `https://oldpermits.${host}/retired`,
  ...over,
});

type KbRow = { submission_method: string; portal_url: string; portal_name: string; portal_platform: string; notes: string; verified_at: string | null; sources_json: string };
const kbRows = (ahj: string): KbRow[] => db.query<KbRow>("SELECT * FROM permit_utility_knowledge WHERE lower(ahj) = lower(?)", [ahj]);

/** Every filing method stored for the agency, across both stores, that SAYS something. */
function storedMethods(ahj: string): Array<{ where: string; method: string; sourceUrl: string }> {
  const out: Array<{ where: string; method: string; sourceUrl: string }> = [];
  for (const r of kbRows(ahj)) {
    if (!isUnknownFilingMethod(r.submission_method)) out.push({ where: "knowledge row", method: r.submission_method, sourceUrl: "" });
    for (const seg of String(r.notes || "").split(" | ")) {
      const m = /\bSubmission:\s*([^.]+)/i.exec(seg);
      if (m) out.push({ where: "knowledge note", method: m[1], sourceUrl: "" });
    }
    if (/^(?:e-?mail|in[\s-]?person)/i.test(r.portal_platform) || /^(?:e-?mail|in[\s-]?person)/i.test(r.portal_name)) out.push({ where: "knowledge platform", method: r.portal_platform || r.portal_name, sourceUrl: "" });
  }
  const lk = getPermitProcessLookup(db, STATE, ahj);
  const c = citedFilingMethodFor({ state: STATE, ahj }, null, lk);
  if (c) out.push({ where: "lookup", method: c.method, sourceUrl: c.sourceUrl });
  return out;
}

for (const order of ["lookup first", "form search first"] as const) {
  const ahj = order === "lookup first" ? "City of Anytown" : "City of Sometown";
  const host = order === "lookup first" ? "anytownwa.example" : "sometownwa.example";
  await run(`${order}: exactly one submission method is stored, and it carries a source URL`, () => {
    if (order === "lookup first") { saveCitedLookup(ahj, host); learnAhjPortalFromResearch(db, project(ahj), formSearch(host) as never); }
    else { learnAhjPortalFromResearch(db, project(ahj), formSearch(host) as never); saveCitedLookup(ahj, host); }
    const methods = storedMethods(ahj);
    assert.equal(methods.length, 1, `expected one stored method, got ${JSON.stringify(methods)}`);
    assert.equal(methods[0].where, "lookup");
    assert.match(methods[0].sourceUrl, /^https:\/\/www\./, "the one method carries the agency page as its source");
    assert.match(methods[0].method, new RegExp(`permits\\.${host.replace(/\./g, "\\.")}`), "the cited portal is the method");
    const rows = kbRows(ahj);
    assert.equal(rows.length, 1, "the research row still lands (forms page, notes)");
    assert.equal(rows[0].submission_method, "unknown", "the research row's method is unknown");
  });
  await run(`${order}: the cited lookup answer is not downgraded; the retired portal is not written beside it`, () => {
    const lk = getPermitProcessLookup(db, STATE, ahj);
    assert.equal(lk?.permits[0].portalUrl.value, `https://permits.${host}/apply`, "the lookup's cited portal stands");
    const row = kbRows(ahj)[0];
    if (order === "lookup first") {
      assert.ok(!row.portal_url.includes("oldpermits."), `the retired portal landed as portal_url: ${row.portal_url}`);
      assert.match(row.notes, /Reference link \(not confirmed as the application portal\): https:\/\/oldpermits\./, "the retired URL is kept as a reference link");
    }
    assert.doesNotMatch(row.notes, /Submission:/, "no uncited Submission: note segment");
    assert.doesNotMatch(`${row.portal_platform} ${row.portal_name}`, /in[\s-]?person|e-?mail/i, "no pseudo-platform");
  });
  await run(`${order}: forms found by the form search are still saved`, () => {
    assert.match(kbRows(ahj)[0].notes, new RegExp(`Forms page: https://www\\.${host.replace(/\./g, "\\.")}/forms`));
  });
  await run(`${order}: the stage text shows the cited method`, () => {
    const p = project(ahj);
    const pt = describePermitType(findApplicationProfile(p), { ...verifiedFilingFor(db, p), cited: citedFilingMethodFor(p), lead: "in person at the counter" });
    assert.match(pt.callout, new RegExp(`submitted via Online portal \\(https://permits\\.${host.replace(/\./g, "\\.")}/apply\\) \\(cited: https://www\\.`), pt.callout);
    assert.doesNotMatch(pt.callout, /counter/i, "the research guess reached the stage text");
    const draft = buildSubmittalEmailDraft(p, {});
    assert.equal(draft.isEmailSubmittal, false, "a portal agency drafted as email");
  });
}

await run("no cited answer: the method is unknown in the row, the predicate and the stage text", () => {
  const ahj = "Town of Nowhereville";
  const host = "nowherevillewa.example";
  learnAhjPortalFromResearch(db, project(ahj), formSearch(host, { submissionMethod: "Email", portalPlatform: "Email", submittalPortalUrl: "" }) as never);
  const rows = kbRows(ahj);
  assert.equal(rows.length, 1, "the forms page still lands a row");
  assert.equal(rows[0].submission_method, "unknown");
  assert.deepEqual(storedMethods(ahj), [], "a guessed method was stored");
  const p = project(ahj);
  assert.equal(citedFilingMethodFor(p), null);
  const pt = describePermitType(findApplicationProfile(p), { ...verifiedFilingFor(db, p), cited: citedFilingMethodFor(p), lead: "Email" });
  assert.match(pt.submissionMethod, /^Unknown/, pt.callout);
  assert.match(pt.callout, /uncited, not confirmed/, "the lead is said as unconfirmed");
  assert.equal(buildSubmittalEmailDraft(p, {}).isEmailSubmittal, false, "an uncited Email guess drafted an email");
});

await run("the research route's door (researchAndSaveAhj → saveResearchedAhjProfile) stores no method either", () => {
  const ahj = "City of Elsewhere";
  saveResearchedAhjProfile(db, { state: STATE, ahj }, {
    provider: "claude", portalName: "Email", portalUrl: "", portalPlatform: "Email", submissionMethod: "Email to permits@elsewhere.example",
    requiredDocuments: ["Site plan"], commonCorrections: [], submissionSteps: [], tips: [], confidence: "medium", notes: "", needsHumanVerification: true,
  } as never);
  const row = kbRows(ahj)[0];
  assert.equal(row.submission_method, "unknown");
  assert.deepEqual(storedMethods(ahj), []);
  assert.match(row.sources_json, /Site plan|ai_researched/, "the rest of the research still lands");
});

await run("a cited email channel reaches the stage text and the email draft", () => {
  const ahj = "City of Mailtown";
  saveCitedLookup(ahj, "mailtownwa.example", { kind: "email", value: "permits@mailtownwa.example" });
  learnAhjPortalFromResearch(db, project(ahj), formSearch("mailtownwa.example", { submittalPortalUrl: "" }) as never);
  const methods = storedMethods(ahj);
  assert.equal(methods.length, 1, JSON.stringify(methods));
  const p = project(ahj);
  const pt = describePermitType(findApplicationProfile(p), { cited: citedFilingMethodFor(p) });
  assert.match(pt.callout, /submitted via Email to permits@mailtownwa\.example \(cited: https:\/\/www\.mailtownwa\.example/);
  assert.equal(buildSubmittalEmailDraft(p, {}).isEmailSubmittal, true);
});

await run("a person-verified row is untouched by the uncited path (rule 3)", () => {
  const ahj = "City of Verifiedville";
  const host = "verifiedvillewa.example";
  saveVerifiedAhjProfile(db, { state: STATE, ahj, portalUrl: `https://permits.${host}/apply`, submissionMethod: "Online portal", verifiedBy: "Test Person" });
  const before = kbRows(ahj)[0];
  learnAhjPortalFromResearch(db, project(ahj), formSearch(host, { submittalPortalUrl: "" }) as never);
  const after = kbRows(ahj)[0];
  assert.equal(after.submission_method, before.submission_method, "the verified method changed");
  assert.equal(after.portal_url, before.portal_url);
  assert.equal(after.verified_at, before.verified_at);
  assert.doesNotMatch(after.notes, /Submission: in person/i);
  // A verified row with NO method keeps its blank (no "unknown" filled in).
  const ahj2 = "City of Blankville";
  saveVerifiedAhjProfile(db, { state: STATE, ahj: ahj2, portalUrl: "https://permits.blankvillewa.example/apply", verifiedBy: "Test Person" });
  learnAhjPortalFromResearch(db, project(ahj2), formSearch("blankvillewa.example", { submittalPortalUrl: "" }) as never);
  assert.equal(kbRows(ahj2)[0].submission_method, "", "an unknown was written into a verified row");
  // And the verified method is what the stage text reads.
  const p = project(ahj);
  const pt = describePermitType(findApplicationProfile(p), { ...verifiedFilingFor(db, p), cited: citedFilingMethodFor(p) });
  assert.match(pt.callout, /submitted via Online portal\./, pt.callout);
});

await run("end to end: the form search's own stage text (ensureAhjFormTemplate) reads the cited record, not its guess", async () => {
  const ahj = "City of Stagetown";
  const host = "stagetownwa.example";
  saveCitedLookup(ahj, host);
  const llm = {
    findAhjFormUrl: async () => ({ ...formSearch(host), candidateUrls: [], notes: "" }),
  } as never;
  const res = await ensureAhjFormTemplate(db, llm, project(ahj), "permit_application", { allowMapping: false, formsPage: { reader: null } });
  const text = `${res.permitType || ""} ${res.message || ""}`;
  assert.match(String(res.permitType || ""), new RegExp(`submitted via Online portal \\(https://permits\\.${host.replace(/\./g, "\\.")}/apply\\)`), text);
  assert.doesNotMatch(String(res.permitType || ""), /counter|in person/i, `the uncited guess reached the stage text: ${text}`);
  assert.equal(kbRows(ahj)[0]?.submission_method, "unknown");
});

console.log(failures ? `\n${failures} FAILED` : "\nall one-cited-filing-method tests passed");
process.exit(failures ? 1 : 0);
