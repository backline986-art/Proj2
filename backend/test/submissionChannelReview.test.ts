// HOW AN AUTHORITY TAKES SUBMISSIONS — the readings Helm's full review of PR #308 (2026-11-30) found
// wrong, each pinned on synthetic pages (no network, no model key):
//   A. item 5: the electrical issuer is the AGENT of "issued by / through / from X", never a stray
//      "state" token ("issued by the City … State Electrical Code" names the city).
//   B. item 6: a help inbox, another subject's footer ("Apply for a business license online"), a fee
//      line, opening hours ("we are open …") never set the kind; an email-only page reads `email`.
//   C. item 7: steps come only from the authority's own pages — never a permit platform's, a utility
//      platform's, a sign-in or a password page; a utility platform is never the "Online system"; a bare
//      menu label ("Apply Online") never flips a counter-only page to portal.
//   D. item 9: the submission block reaches the permit track through runPermitProcessLookup and
//      getSubmittalTracks, and the card escapes every untrusted quote and URL.
//
// Kill tests (mutation → checks that fail), run by hand:
//   K1 electricalIssuerOf → STATE_ISSUER.test(sentence) first                    → A1.
//   K2 drop HELP_INBOX / INBOX_SUBMIT from the inbox gate                         → B1.
//   K3 drop offSubject (NOT_PERMIT_SUBJECT / FEE_SENTENCE) from channelLine       → B2, B3.
//   K4 STAFF_OPENS back to "open" anywhere in the sentence                        → B4.
//   K5 `if (digital || inbox)` back to `digital || (inbox && portalShape)`        → B5.
//   K6 drop isNotAStepsPage from extractSubmissionChannel / submittalFollowUps    → C1, C2.
//   K7 drop the utility-platform check on portalHost                              → C3.
//   K8 drop bareLabel from channelLine                                           → C4.
//   K9 permitProcessLookup / submittalTracks: drop `submission`                   → D1.
//   K10 trackSubmissionHtml: interpolate f.quote without esc()                   → D2.

import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { WebLookupResult } from "../../shared/src/types";
import { REPO } from "./_isolate";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "submission-channel-review-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.FEE_RESEARCH = "off";
process.env.DOCUMENT_FETCH_BROWSER = "0";
process.env.SESSION_ENCRYPTION_KEY = process.env.SESSION_ENCRYPTION_KEY || "unit-test-key-not-a-real-secret";
const emptyRef = (name: string, body: unknown) => { const p = path.join(tmp, name); fs.writeFileSync(p, JSON.stringify(body)); return p; };
process.env.ELIGIBILITY_LIMITS_REFERENCE_PATH = emptyRef("elig.json", { records: [] });
process.env.UTILITY_REQUIREMENTS_REFERENCE_PATH = emptyRef("ureq.json", { records: [], strictDefault: {}, qcRuleDefinitions: [] });
process.env.AHJ_PROCESS_REFERENCE_PATH = emptyRef("ahj.json", { count: 0, profiles: [] });
delete process.env.ANTHROPIC_API_KEY;

const db = await (await import("../src/db")).openDatabase();
const reader = await import("../src/agencyPageReader");
const ppl = await import("../src/permitProcessLookup");
const pp = await import("../src/permitProcess");
const sc = await import("../src/submissionChannel");
const tracks = await import("../src/submittalTracks");

let failures = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); console.log(`  ok   - ${name}`); } catch (e) { failures++; console.error(`  FAIL - ${name}\n         ${(e as Error).message}`); }
};

const SITE = "https://www.quillhavenzz.gov";
const official = (u: string) => { try { return /\.gov$/.test(new URL(u).hostname); } catch { return false; } };
const pg = (url: string, lines: string[], links: Array<{ text: string; href: string }> = []) =>
  ({ ok: true, url, finalUrl: url, text: lines.join("\n"), links, reason: "HTTP 200", status: 200 });
/** A counter line so a page with only an issuer sentence still records a channel (the issuer rides on it). */
const COUNTER_LINE = "Bring the completed application and two sets of plans to the permit counter at City Hall, 100 Main Street.";
const read = (pages: ReturnType<typeof pg>[]) => sc.extractSubmissionChannel(pages as never, official, { now: "2026-12-12T00:00:00Z" });

// ── A. The electrical issuer (item 5) ──────────────────────────────────────────────────────────
await check("(A1) 'issued by the City … State Electrical Code' names the city; 'issued by the state' names the state", () => {
  const city = read([pg(`${SITE}/building`, [COUNTER_LINE, "Electrical permits are issued by the City of Quillhaven in accordance with the State Electrical Code."])]);
  assert.equal(city?.electricalIssuer?.by, "city", JSON.stringify(city?.electricalIssuer));
  const state = read([pg(`${SITE}/building`, [COUNTER_LINE, "Electrical permits are issued by the State Electrical Division, not the city."])]);
  assert.equal(state?.electricalIssuer?.by, "state", JSON.stringify(state?.electricalIssuer));
  const county = read([pg(`${SITE}/building`, [COUNTER_LINE, "Electrical permits are obtained through Quillhaven County Building Safety under the state code."])]);
  assert.equal(county?.electricalIssuer?.by, "county", JSON.stringify(county?.electricalIssuer));
  const notBy = read([pg(`${SITE}/building`, [COUNTER_LINE, "Electrical permits are not issued by the City of Quillhaven."])]);
  assert.equal(notBy?.electricalIssuer, undefined, "a negated agent names nobody");
  const next = read([pg(`${SITE}/building`, [COUNTER_LINE, "The City does not issue electrical permits.", "Contact the State Electrical Division for an electrical permit."])]);
  assert.equal(next?.electricalIssuer?.by, "state", "the next sentence that sends the applicant to a body names it");
  assert.equal(sc.electricalIssuerOf("All work must meet the State Electrical Code; electrical permits are issued by the Town."), "city", "the agent, not the earlier state token");
});

// ── B. The kind (item 6) ───────────────────────────────────────────────────────────────────────
await check("(B1) a help inbox is not where the application goes", () => {
  const s = read([pg(`${SITE}/building`, [
    "Questions about your permit? Email permits@quillhavenzz.gov for help.",
    "Bring the completed application and two sets of plans to the permit counter at City Hall, 100 Main Street.",
  ])]);
  assert.equal(s?.kind, "counter_mail", JSON.stringify(s));
  assert.equal(s?.inbox, undefined);
});
await check("(B2) another subject's footer ('Apply for a business license online') never sets the kind", () => {
  const s = read([pg(`${SITE}/building`, [
    "Business license applications and renewals are submitted online through the permit portal.",
    "Bring the completed application and two sets of plans to the permit counter at City Hall, 100 Main Street.",
  ])]);
  assert.equal(s?.kind, "counter_mail", JSON.stringify(s));
});
await check("(B3) a fee-schedule line ('permit fees may be paid online') never sets the kind; 'digital' needs a permit subject", () => {
  const s = read([pg(`${SITE}/building`, [
    "Building permit fees are paid online when you submit your application.",
    "Residents can sign up electronically for our newsletter.",
    "Bring the completed application and two sets of plans to the permit counter at City Hall, 100 Main Street.",
  ])]);
  assert.equal(s?.kind, "counter_mail", JSON.stringify(s));
});
await check("(B4) 'we are open …' is opening hours, not staff opening a record", () => {
  const s = read([pg(`${SITE}/building`, [
    "Submit permit applications by email to permits@quillhavenzz.gov with the plans attached.",
    "We are open Monday through Friday for permit questions and applications.",
  ])]);
  assert.equal(s?.kind, "email", JSON.stringify(s));
  const opens = read([pg(`${SITE}/building`, [
    "Submit permit applications by email to permits@quillhavenzz.gov with the plans attached.",
    "Staff will then open a new record in the online permit center and send you an access code.",
  ])]);
  assert.equal(opens?.kind, "email_then_portal", JSON.stringify(opens));
});
await check("(B5) an email-only page ('submit by email to X') reads email, with the inbox", () => {
  const s = read([pg(`${SITE}/building`, ["Please submit your permit application and plans by email to permits@quillhavenzz.gov."])]);
  assert.equal(s?.kind, "email", JSON.stringify(s));
  assert.equal(s?.inbox?.value, "permits@quillhavenzz.gov");
});

// ── C. The authority's own pages only (item 7) ─────────────────────────────────────────────────
const DIGITAL_LINES = ["All building permit applications are submitted online through the Online Permit Center."];
await check("(C1) a permit platform's, a utility platform's, a sign-in or a password page is never read for steps", () => {
  for (const url of ["https://aca-prod.accela.com/QUILL/Default.aspx", "https://quillpower.powerclerk.com/MvcProjects/Info", `${SITE}/account/login`]) {
    assert.equal(read([pg(url, DIGITAL_LINES)]), null, url);
  }
  const pw = read([pg(`${SITE}/portal-home`, ["Sign in to the permit portal.", "Password", ...DIGITAL_LINES])]);
  assert.equal(pw, null, "a password form is not the authority's page of steps");
});
await check("(C2) follow-ups never go to a platform, a utility platform or a sign-in page", () => {
  const from = pg(`${SITE}/building`, ["Building"], [
    { text: "Apply online (Accela)", href: "https://aca-prod.accela.com/QUILL/Default.aspx" },
    { text: "Online interconnection application", href: "https://quillpower.powerclerk.com/MvcProjects/Info" },
    { text: "Submit online", href: `${SITE}/account/login` },
    { text: "Digital plan submittal", href: `${SITE}/building/digital-plan-submittal` },
  ]);
  assert.deepEqual(sc.submittalFollowUps([from as never], official), [`${SITE}/building/digital-plan-submittal`]);
});
await check("(C3) a utility platform is never recorded as the permit's online system", () => {
  const s = read([pg(`${SITE}/building`, [
    "Submit permit applications by email to permits@quillhavenzz.gov with the plans attached.",
    "Upload your solar interconnection documents through the portal at https://quillpower.powerclerk.com/apply.",
  ])]);
  assert.equal(s?.portalHost, undefined, JSON.stringify(s?.portalHost));
});
await check("(C4) a bare menu label 'Apply Online' never flips a counter-only page to portal", () => {
  const s = read([pg(`${SITE}/building`, [
    "Apply Online for Building Permits",
    "Bring the completed application and two sets of plans to the permit counter at City Hall, 100 Main Street.",
  ], [{ text: "Apply Online for Building Permits", href: `${SITE}/apply` }])]);
  assert.equal(s?.kind, "counter_mail", JSON.stringify(s));
});

// ── D. Through the lookup and the track, and the card (item 9) ─────────────────────────────────
const g = (answer: unknown, urls: string[]): WebLookupResult => ({ text: JSON.stringify(answer), groundedSearches: 3, searches: 3, stopReason: "end_turn", resultUrls: urls, pagesRead: 0 });
type Raw = import("../src/agencyPageReader").RawFetch;
const transport = (pages: Record<string, string>): Raw => async (url) => {
  const body = pages[url] ?? pages[url.replace(/\/$/, "")];
  if (body == null) return { ok: false, status: 404, contentType: "text/html", finalUrl: url, reason: "HTTP 404" };
  return { ok: true, status: 200, contentType: "text/html; charset=utf-8", text: body, finalUrl: url, reason: "HTTP 200" };
};
const html = (body: string) => `<html><head><title>Residential</title></head><body><main>${body}</main></body></html>`;
const cite = (value: unknown, sourceUrl: string, quote: string) => ({ value, sourceUrl, quote, notFound: "" });
const NONE = { value: null, sourceUrl: "", quote: "", notFound: "no page states it" };
const BUILD = `${SITE}/building/residential`;
const AGENCY = "Residential permits are issued by the Quillhaven Building Division.";
const EMAIL_LINE = "Please submit your permit application and plans by email to permits@quillhavenzz.gov.";
await check("(D1) runPermitProcessLookup lands the submission on the row, and getSubmittalTracks carries it to the permit track", async () => {
  const permit = { discipline: "combo", label: "Residential permit", issuingAgency: cite("Quillhaven Building Division", BUILD, AGENCY), portalUrl: NONE, recordType: NONE };
  const a = {
    process: { issuingAgency: cite("Quillhaven Building Division", BUILD, AGENCY), permitStructure: NONE, prerequisites: [], groundMountZoning: NONE, permits: [permit] },
    portal: { permits: [{ discipline: "combo", portalUrl: NONE, recordType: NONE }], prerequisites: [] },
    docsFees: { permits: [{ discipline: "combo", documents: NONE, fee: NONE }] },
  };
  reader._resetPoliteness();
  const r = reader.createPageReader({ fetch: transport({ [BUILD]: html(`<p>${AGENCY}</p><p>${EMAIL_LINE}</p>`) }), minGapMs: 0, maxReads: 14 });
  await ppl.runPermitProcessLookup(db, {
    webLookup: async (q: { label: string }) => g(/\.process$/.test(q.label) ? a.process : /\.portal$/.test(q.label) ? a.portal : /documentsFees$/.test(q.label) ? a.docsFees : {}, [BUILD]),
  } as never, { state: "CO", ahj: "Quillhaven", force: true, reader: r });
  const row = pp.getPermitProcessLookup(db, "CO", "Quillhaven");
  assert.equal(row?.submission?.kind, "email", JSON.stringify(row?.submission));
  assert.equal(row?.submission?.personVerified, false);
  const project = { id: "p-sub-1", clientId: null, state: "CO", ahj: "Quillhaven", city: "Quillhaven", utility: "Example Mountain Electric", homeownerName: "Test Owner",
    projectAddress: "1 Test Way", zip: "80000", systemSizeDcKw: 6, systemSizeAcKw: 5, parserSnapshot: {}, status: "parsed" } as never;
  const permitTrack = tracks.getSubmittalTracks(db, project).find((t) => t.category === "permit");
  assert.ok(permitTrack, "a permit track");
  assert.equal(permitTrack!.submission?.kind, "email", JSON.stringify(permitTrack!.submission));
  assert.equal(permitTrack!.submission?.inbox?.value, "permits@quillhavenzz.gov");
  assert.ok(!tracks.getSubmittalTracks(db, project).some((t) => t.category !== "permit" && (t as { submission?: unknown }).submission), "only the permit track carries it");
});

const dashboard = fs.readFileSync(path.join(REPO, "frontend", "dashboard.js"), "utf8").replace(/\r\n/g, "\n");
const cut = (name: string): string => {
  const m = new RegExp(`^function ${name}\\(|^const ${name} = `, "m").exec(dashboard);
  if (!m) throw new Error(`dashboard.js: could not find ${name}`);
  const brace = dashboard.indexOf("{", m.index);
  let depth = 0, end = -1;
  for (let j = brace; j < dashboard.length; j++) {
    if (dashboard[j] === "{") depth++;
    else if (dashboard[j] === "}") { depth--; if (depth === 0) { end = j + 1; break; } }
  }
  return dashboard.slice(m.index, end);
};
await check("(D2) MUST-EXCLUDE: the card escapes every quote, value and URL; a non-http source draws no link", () => {
  const bundle = ["esc", "httpUrl", "portalHostname", "linkifyText", "SUBMISSION_KIND_WORDS", "trackSubmissionHtml"].map(cut).join("\n;\n");
  const render = new Function(`${bundle}\nreturn trackSubmissionHtml;`)() as (t: Record<string, unknown>) => string;
  const evil = "<img src=x onerror=alert(1)>";
  const f = (value: string, sourceUrl: string) => ({ value, sourceUrl, quote: `Quote ${evil} here`, fetchedAt: "2026-12-12T00:00:00Z" });
  const out = render({ submission: {
    kind: "email_then_portal", personVerified: false,
    basis: f("x", `${SITE}/a"><script>alert(1)</script>`),
    inbox: f(`a${evil}@x.gov`, "javascript:alert(1)"),
    portalHost: f(`host${evil}`, `${SITE}/b`),
    fileRules: [f("", `${SITE}/c`)],
    electricalIssuer: { ...f("the city", `${SITE}/d`), by: "city" },
    unread: [{ url: `javascript:alert(1)//${evil}`, reason: "refused" }],
  } });
  assert.ok(out.includes("How this authority takes submissions"), out);
  assert.ok(!out.includes("<img"), "no raw tag from a quote, a value or a URL");
  assert.ok(!out.includes("<script"), "no raw script from a URL");
  assert.ok(!/href="javascript:/i.test(out), "a non-http source draws no link");
  assert.ok(out.includes("&lt;img"), "the text is shown escaped");
  assert.ok(/not confirmed by a person/.test(out));
  assert.equal(render({}), "");
});

if (failures) { console.error(`FAIL - ${failures} submission channel review check(s) failed`); process.exit(1); }
console.log("submission channel review: all passed");
