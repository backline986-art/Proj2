// HOW THE AGENCY WANTS THE FILES (city how-to pages, 2026-12-07).
//
// Most agencies publish a residential "how to apply" page and an electronic-submittal guide (file
// names, unlocked PDFs, no digital signatures, upload within 48 hours of the invite, review starts once
// the fee is paid, an authorization form when the applicant is not the contractor). The per-job lookup
// now keeps those rules, each the page's own sentence, cited, and reads the guide the agency's page links.
//
// What these checks pin:
//   A. extractFilingRules takes rule sentences by kind and leaves descriptions; another permit type's
//      page gives nothing; submittalGuideLinks finds the guide on the agency's own domain only.
//   B. A lookup run reads the linked guide (one extra polite read), lands its rules on the row, official
//      when the page is a government page Keelix read; a re-run that finds none keeps the earlier rules.
//
// Names, hosts and pages are invented; every read is a fake transport; no model key.
//
// Kill tests (mutation → checks that fail), run by hand:
//   K1 extractFilingRules: drop the directive gate                → A1 (the description is taken).
//   K2 readAgencyEvidence: skip the guide read                     → B1.
//   K3 save: drop the earlier-row fallback                         → B2.
//   K5 file_format, upload_deadline, permit_expiry: drop `also` + `not` → A1b.
//   K6 selectFilingRules: cap in page order                         → A1c.
//   K4 trackFilingRulesHtml: interpolate r.rule without esc()      → C1.

import "./_isolate"; // FIRST
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { WebLookupResult } from "../../shared/src/types";
import { REPO } from "./_isolate";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agency-filing-rules-"));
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
const cat = await import("../src/permitPlatformCatalog");

let failures = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); console.log(`  ok   - ${name}`); } catch (e) { failures++; console.error(`  FAIL - ${name}\n         ${(e as Error).message}`); }
};

const GUIDE_TEXT = [
  "Electronic plan review improves efficiency and reduces costs.",
  "Saved in PDF format that can be edited.",
  "Files should be unlocked and not secured.",
  "Files should not contain digital signatures.",
  "Limit the number of characters in the file name to 35 characters or less.",
  "Do not add address or project information in the file name.",
  "The revised set should be named the same as the original files with a -SEC and a number appended to the end of the file name.",
  "Plan review will not start until applicable fees are paid.",
].join("\n");
const HOWTO_TEXT = [
  "A residential building has one or two separate residences.",
  "If the permit applicant is NOT the contractor, a contractor authorization form must be signed by the actual contractor doing the work before the permit can be issued.",
  "You will receive an email with a link to upload the documents to be reviewed. Upload the requested files within 48 hours.",
  "You have 180 days from the day the permit is issued to get your first inspection in order to keep your permit active, or the permit will expire.",
].join("\n");

console.log("agency filing rules");

// ── A. The extractor and the guide link ─────────────────────────────────────────────────────────
await check("(A1) rule sentences are kept by kind, each its own words; a description is not a rule", () => {
  const rules = cat.extractFilingRules({ ok: true, finalUrl: "https://www.quillhavenzz.gov/building/submittal-guide", text: `${GUIDE_TEXT}\n${HOWTO_TEXT}` });
  const kinds = (k: string) => rules.filter((r) => r.kind === k).map((r) => r.quote);
  assert.ok(kinds("file_format").some((q) => /digital signatures/.test(q)), JSON.stringify(rules));
  assert.ok(kinds("file_format").some((q) => /unlocked/.test(q)));
  assert.ok(kinds("file_naming").some((q) => /35 characters/.test(q)));
  assert.ok(kinds("resubmittal").some((q) => /-SEC/.test(q)), "the revised-set naming is a resubmittal rule");
  assert.ok(kinds("fee_before_review").some((q) => /not start until applicable fees are paid/.test(q)));
  assert.ok(kinds("applicant_authorization").some((q) => /contractor authorization form/.test(q)));
  assert.ok(kinds("upload_deadline").some((q) => /within 48 hours/.test(q)));
  assert.ok(kinds("permit_expiry").some((q) => /180 days/.test(q)));
  assert.ok(!rules.some((r) => /improves efficiency|one or two separate residences/.test(r.quote)), "descriptions are not rules");
  for (const r of rules) {
    assert.equal(r.value, r.quote, "the value is the page's own sentence");
    assert.equal(r.sourceUrl, "https://www.quillhavenzz.gov/building/submittal-guide");
  }
  assert.ok(rules.length <= 12);
});
await check("(A1b) a sentence that only mentions a PDF, a window or an expiry is not a filing rule (Helm, #678)", () => {
  for (const line of [
    "Download the PDF application here; a building permit is required for all work.",
    "Our office is open Monday only by appointment; PDF maps are available.",
    "Pay your water bill online within 10 days of the notice; you upload nothing.",
    "Dog licenses expire 12 months after issue; a kennel permit is required.",
  ]) {
    const got = cat.extractFilingRules({ ok: true, finalUrl: "https://www.quillhavenzz.gov/building/x", text: line });
    assert.deepEqual(got.map((r) => r.kind), [], `${line} -> ${JSON.stringify(got.map((r) => r.kind))}`);
  }
});
await check("(A1c) ranked across pages before the cap: a landing page's weak format lines never crowd out the guide's no-signature rule", () => {
  const landing = cat.extractFilingRules({ ok: true, finalUrl: "https://www.quillhavenzz.gov/building/residential", text: [
    "Plans must be submitted as PDF files.",
    "Each sheet of the plans should be a separate page in the PDF.",
    "Drawings should be legible and searchable PDF documents.",
  ].join("\n") });
  assert.equal(landing.filter((r) => r.kind === "file_format").length, 3, JSON.stringify(landing));
  const guide = cat.extractFilingRules({ ok: true, finalUrl: "https://www.quillhavenzz.gov/building/submittal-guide", text: GUIDE_TEXT });
  const kept = cat.selectFilingRules([guide, landing]).filter((r) => r.kind === "file_format").map((r) => r.quote);
  assert.ok(kept.some((q) => /digital signatures/.test(q)), JSON.stringify(kept));
  assert.ok(kept.some((q) => /unlocked/.test(q)), JSON.stringify(kept));
  assert.equal(kept.length, 3);
  const keptReadOrder = cat.selectFilingRules([landing, guide]).filter((r) => r.kind === "file_format").map((r) => r.quote);
  assert.ok(keptReadOrder.some((q) => /digital signatures/.test(q)), "the high-value rule wins whatever the page order");
});
await check("(A2) another permit type's page gives no rules", () => {
  const rules = cat.extractFilingRules({ ok: true, finalUrl: "https://www.quillhavenzz.gov/building/fence-permits", title: "Fence Permits", text: GUIDE_TEXT });
  assert.deepEqual(rules, []);
});
await check("(A3) the submittal guide is found on the agency's own domain; a fee link or another site's guide is not", () => {
  const page = {
    ok: true, kind: "html", status: 200, url: "https://www.quillhavenzz.gov/building/residential", finalUrl: "https://www.quillhavenzz.gov/building/residential", title: "Residential", text: "x", reason: "",
    links: [
      { href: "https://www.quillhavenzz.gov/building/help/electronic-plan-submittal-guidelines", text: "submittal standards" },
      { href: "https://www.quillhavenzz.gov/building/fees", text: "permit fees" },
      { href: "https://www.someconsultantzz.com/submittal-guidelines", text: "submittal guidelines" },
    ],
  } as never;
  const links = cat.submittalGuideLinks([page], ["Quillhaven"], "ZZ");
  assert.deepEqual(links.map((l) => l.href), ["https://www.quillhavenzz.gov/building/help/electronic-plan-submittal-guidelines"]);
});

// ── B. Through a lookup run ─────────────────────────────────────────────────────────────────────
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
const SITE = "www.quillhavenzz.gov";
const BUILD = `https://${SITE}/building/residential`;
const GUIDE = `https://${SITE}/building/help/electronic-plan-submittal-guidelines`;
const AGENCY = "Residential permits are issued by the Quillhaven Building Division.";
async function run(pages: Record<string, string>) {
  const permit = { discipline: "combo", label: "Residential permit", issuingAgency: cite("Quillhaven Building Division", BUILD, AGENCY), portalUrl: NONE, recordType: NONE };
  const a = {
    process: { issuingAgency: cite("Quillhaven Building Division", BUILD, AGENCY), permitStructure: NONE, prerequisites: [], groundMountZoning: NONE, permits: [permit] },
    portal: { permits: [{ discipline: "combo", portalUrl: NONE, recordType: NONE }], prerequisites: [] },
    docsFees: { permits: [{ discipline: "combo", documents: NONE, fee: NONE }] },
  };
  reader._resetPoliteness();
  const r = reader.createPageReader({ fetch: transport(pages), minGapMs: 0, maxReads: 14 });
  const out = await ppl.runPermitProcessLookup(db, {
    webLookup: async (q: { label: string }) => g(/\.process$/.test(q.label) ? a.process : /\.portal$/.test(q.label) ? a.portal : /documentsFees$/.test(q.label) ? a.docsFees : {}, [BUILD]),
  } as never, { state: "ZZ", ahj: "Quillhaven", force: true, reader: r });
  return { out, row: pp.getPermitProcessLookup(db, "ZZ", "Quillhaven") };
}
const howtoPage = html(`<p>${AGENCY}</p>${HOWTO_TEXT.split("\n").map((l) => `<p>${l}</p>`).join("")}<p>Review the <a href="${GUIDE}">submittal standards</a> before preparing your documents.</p>`);

await check("(B1) the lookup reads the guide its page links and lands the rules, official from the government page", async () => {
  const { out, row } = await run({ [BUILD]: howtoPage, [GUIDE]: html(GUIDE_TEXT.split("\n").map((l) => `<p>${l}</p>`).join("")) });
  assert.ok(out.reads?.some((l) => l.url === GUIDE && l.ok), `the guide was read: ${JSON.stringify(out.reads?.map((l) => l.url))}`);
  const rules = row?.filingRules ?? [];
  assert.ok(rules.some((r) => r.kind === "file_format" && /digital signatures/.test(String(r.value)) && r.sourceUrl === GUIDE), JSON.stringify(rules));
  assert.ok(rules.some((r) => r.kind === "applicant_authorization" && r.sourceUrl === BUILD), "the how-to page's own rule too");
  assert.ok(rules.every((r) => (r as { tier?: string }).tier === "official"), JSON.stringify(rules.map((r) => [r.kind, (r as { tier?: string }).tier])));
  assert.equal(row?.confidence, "seeded");
});
await check("(B2) a re-run that finds no rules keeps the earlier ones", async () => {
  const { row } = await run({ [BUILD]: html(`<p>${AGENCY}</p>`) });
  assert.ok((row?.filingRules ?? []).some((r) => r.kind === "file_format"), JSON.stringify(row?.filingRules));
});

// ── C. The permit card ──────────────────────────────────────────────────────────────────────────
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
await check("(C1) the card lists each rule with its kind and page, escaped; no rules, no block", () => {
  const bundle = ["esc", "httpUrl", "linkifyText", "FILING_RULE_LABEL", "trackFilingRulesHtml"].map(cut).join("\n;\n");
  const render = new Function(`${bundle}\nreturn trackFilingRulesHtml;`)() as (t: Record<string, unknown>) => string;
  const out = render({ filingRules: [
    { kind: "file_format", rule: "Files should not contain <b>digital signatures</b>.", sourceUrl: GUIDE, official: true },
    { kind: "upload_deadline", rule: "Upload the requested files within 48 hours.", sourceUrl: "javascript:alert(1)", official: false },
  ] });
  assert.ok(/How the agency wants the files/.test(out), out);
  assert.ok(out.includes("File format:") && out.includes("Upload window:"), out);
  assert.ok(out.includes("&lt;b&gt;digital signatures&lt;/b&gt;") && !out.includes("<b>digital"), "the rule is escaped");
  assert.ok(out.includes(GUIDE), "the page is linked");
  assert.ok(!/javascript:/i.test(out), "a non-http source draws no link");
  assert.equal(render({}), "");
});

if (failures) { console.error(`FAIL - ${failures} agency filing rules check(s) failed`); process.exit(1); }
console.log("agency filing rules: all passed");
