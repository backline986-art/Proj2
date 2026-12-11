// THE SHARED CORRECTION ROLLUP CARRIES NO ADDRESS, RECORD NUMBER OR NAME (#631).
//
// permit_utility_knowledge.common_corrections_json is read by every tenant. CLAUDE.md: it carries
// bucket / rootCause / requiredAction / count / lastSeenAt only, never a raw sample. A read-only
// check of a production copy found rows still holding `sample`, and a root cause typed on the
// dashboard holding a street address and a permit record number. Drives the REAL paths: a
// correction learned on a job (learnFromCorrection → historical_failure_examples →
// rebuildKnowledgeRollup), the shared read (listKnowledgeProfiles), and the one-off cleanup
// script on a scratch database, dry run first.
import { REPO } from "./_isolate";
import { execFileSync } from "node:child_process";
import path from "node:path";

let failures = 0;
const check = (name: string, ok: boolean, detail = ""): void => {
  if (!ok) { failures++; console.error(`  FAIL - ${name}${detail ? ` — ${detail}` : ""}`); }
  else console.log(`  ok   - ${name}`);
};

const NAME = "Rosalind Featherstone";
const ADDRESS = "4821 Quillan Ridge Dr";
const RECORD = "BLD-2026-004417";
const NAME_2 = "Tobias Wren";
const ADDRESS_2 = "77 Ostrander Ct";
const RECORD_2 = "BLD-2026-009931";

const { openDatabase } = await import("../src/db");
const kb = await import("../src/knowledgeBase");
const db = await openDatabase();
const now = new Date().toISOString();

const mkProject = (id: string, homeowner: string, address: string) => {
  db.run(
    `INSERT INTO projects (id, homeowner_name, project_address, city, state, ahj, utility, status, parser_json, created_at, updated_at)
     VALUES (?, ?, ?, 'Coos Bay', 'OR', 'City of Coos Bay', 'Pacific Power', 'parsed', '{}', ?, ?)`,
    [id, homeowner, address, now, now],
  );
  return {
    id, clientId: null, homeownerName: homeowner, projectAddress: address, city: "Coos Bay", state: "OR", zip: "97420",
    ahj: "City of Coos Bay", utility: "Pacific Power", accountNumber: "", meterNumber: "", systemSizeDcKw: 5, systemSizeAcKw: 5,
    totalExportKw: null, interconnectionMethod: "", status: "parsed", currentStage: "", parserConfidenceSummary: "",
    parserSnapshot: {}, createdAt: now, updatedAt: now,
  } as never as Parameters<typeof kb.learnFromCorrection>[1];
};
const typed = (address: string, record: string, homeowner: string) => ({
  bucket: "A_we_fix" as const,
  rootCause: `Plan set for ${address} (${record}) is missing the rapid shutdown label per NEC 690.12; homeowner: ${homeowner}`,
  requiredAction: `Add the NEC 690.12 rapid shutdown label to sheet E-1 and resubmit ${record}`,
  assignedTo: "operator",
  draftResponse: "",
  newRuleRecommended: false,
});

// ── 1. A correction typed on the dashboard, learned on a job ────────────────────────────────
const p1 = mkProject("proj-631-a", NAME, ADDRESS);
const c1 = typed(ADDRESS, RECORD, NAME);
kb.learnFromCorrection(db, p1, null, c1 as never, c1.rootCause, "portal");
const key = kb.knowledgeProfileKey({ state: "OR", ahj: "City of Coos Bay", utility: "Pacific Power" });
const sharedRow = () => db.get<{ c: string; n: number }>("SELECT common_corrections_json c, correction_count n FROM permit_utility_knowledge WHERE profile_key = ?", [key]);
const shared = () => JSON.parse(sharedRow()?.c || "[]") as Array<Record<string, unknown>>;
const entry = shared()[0] || {};
const raw = sharedRow()?.c || "";
check("SETUP: the shared row learned one pattern", shared().length === 1, raw.slice(0, 200));
check("the shared entry holds no street address", !raw.includes("Quillan") && !raw.includes("4821"), raw);
check("the shared entry holds no permit record number", !raw.includes(RECORD) && !raw.includes("004417"), raw);
check("the shared entry holds no homeowner name", !raw.includes("Featherstone") && !raw.includes("Rosalind"), raw);
check("the shared entry stores no sample key", !raw.includes('"sample"'), raw);
check("the bucket is unchanged", entry.bucket === "A_we_fix", String(entry.bucket));
check("the code section and the action wording stay", String(entry.rootCause).includes("rapid shutdown label per NEC 690.12")
  && String(entry.requiredAction).includes("Add the NEC 690.12 rapid shutdown label to sheet E-1 and resubmit"), JSON.stringify(entry));
check("the count is one per correction", entry.count === 1 && sharedRow()?.n === 1, `${entry.count}/${sharedRow()?.n}`);
const hfe = db.get<{ root_cause: string }>("SELECT root_cause FROM historical_failure_examples WHERE project_id = ?", ["proj-631-a"]);
check("the org-scoped source row keeps the operator's text as typed", String(hfe?.root_cause).includes(ADDRESS), String(hfe?.root_cause));

// ── 2. The same correction on another job: the scrub makes them one pattern, counted twice ────
const p2 = mkProject("proj-631-b", NAME_2, ADDRESS_2);
const c2 = typed(ADDRESS_2, RECORD_2, NAME_2);
kb.learnFromCorrection(db, p2, null, c2 as never, c2.rootCause, "portal");
const raw2 = sharedRow()?.c || "";
check("two jobs' same correction pool as ONE shared pattern", shared().length === 1, raw2);
check("…counted twice (no count lost)", shared()[0]?.count === 2 && sharedRow()?.n === 2, `${shared()[0]?.count}/${sharedRow()?.n}`);
check("…and neither job's address, record or name is in it", !/Ostrander|Quillan|004417|009931|Wren|Featherstone/.test(raw2), raw2);

// ── 3. Must exclude: wording with no personal data is left exactly as written ─────────────────
const plain = [
  "Missing UL 1741-SA certificate; IEEE 1547-2018 compliance and R324.6.1 setback required",
  "200A bus with 120% rule exceeded; 2 disconnects on IQ8PLUS-72-2-US string, see NEC 690.12-690.15",
  "Owner Builder form not signed",
];
for (const line of plain) check(`unchanged: "${line.slice(0, 40)}…"`, kb.sharedCorrectionText(line) === line, kb.sharedCorrectionText(line));

// ── 4. A row written before the fix: the shared READ serves it scrubbed, with no sample ───────
const LEGACY_KEY = "or|city of legacyville|pacific power";
const legacyEntries = [
  { signature: "x1", bucket: "B_designer_fix", rootCause: `Hi ${NAME}, roof plan for ${ADDRESS} shows the wrong setback`, requiredAction: `Revise sheet PV-2 for ${RECORD}`, count: 3, lastSeenAt: "2026-10-01T00:00:00.000Z", sample: `Hi ${NAME}, please call 541-555-0187` },
  { signature: "x2", bucket: "B_designer_fix", rootCause: `Hi ${NAME_2}, roof plan for ${ADDRESS_2} shows the wrong setback`, requiredAction: `Revise sheet PV-2 for ${RECORD_2}`, count: 2, lastSeenAt: "2026-11-01T00:00:00.000Z", sample: "excerpt" },
  { signature: "x3", bucket: "C_documents", rootCause: "Missing UL 1741-SA certificate", requiredAction: "Upload the inverter certificate", count: 1, lastSeenAt: "2026-09-01T00:00:00.000Z" },
];
const LEGACY_UPDATED = "2026-11-02T00:00:00.000Z";
db.run(
  `INSERT INTO permit_utility_knowledge (id, profile_key, state, ahj, utility, common_corrections_json, correction_count, first_seen_at, last_learned_at, updated_at)
   VALUES ('kb-legacy-631', ?, 'OR', 'City of Legacyville', 'Pacific Power', ?, 6, ?, ?, ?)`,
  [LEGACY_KEY, JSON.stringify(legacyEntries), LEGACY_UPDATED, LEGACY_UPDATED, LEGACY_UPDATED],
);
const served = kb.listKnowledgeProfiles(db).find((p) => p.profileKey === LEGACY_KEY);
const servedRaw = JSON.stringify(served?.commonCorrections ?? null);
check("SETUP: the legacy row is served", Boolean(served), servedRaw);
check("the shared read never serves a sample", !servedRaw.includes("sample") && !servedRaw.includes("555-0187"), servedRaw);
check("the shared read never serves an address, record or name", !/Quillan|Ostrander|004417|009931|Featherstone|Wren/.test(servedRaw), servedRaw);

// ── 5. The one-off cleanup: dry run writes nothing, apply cleans and keeps the counts ─────────
db.close();
const dbPath = String(process.env.AUTOPILOT_DB_PATH);
const run = (...args: string[]): string => execFileSync(process.execPath,
  [path.join(REPO, "node_modules", "tsx", "dist", "cli.mjs"), path.join(REPO, "scripts", "scrub-shared-correction-rollup.ts"), ...args],
  { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const Database = (await import("better-sqlite3")).default;
const readLegacy = () => {
  const ro = new Database(dbPath, { readonly: true });
  const row = ro.prepare("SELECT common_corrections_json c, correction_count n, updated_at u FROM permit_utility_knowledge WHERE id = 'kb-legacy-631'").get() as { c: string; n: number; u: string };
  ro.close();
  return row;
};
let refused = "";
try { run(); refused = "ran"; } catch (err) { refused = String((err as { status?: number }).status); }
check("the script refuses to run without --db", refused === "2", refused);
const before = readLegacy();
const dry = run("--db", dbPath);
check("the dry run says it is a dry run and lists the row", /DRY RUN/.test(dry) && dry.includes("kb-legac"), dry);
check("the dry run prints no customer text", !/Quillan|Ostrander|004417|009931|Featherstone|Wren|555-0187/.test(dry), dry);
check("the dry run wrote nothing", JSON.stringify(readLegacy()) === JSON.stringify(before));
const applied = run("--db", dbPath, "--apply");
const after = readLegacy();
const afterEntries = JSON.parse(after.c) as Array<Record<string, unknown>>;
check("apply leaves no sample and no address, record, name or phone", !/sample|Quillan|Ostrander|004417|009931|Featherstone|Wren|555-0187/.test(after.c), after.c);
check("apply pools the two entries the scrub made equal", afterEntries.length === 2, after.c);
check("…and keeps every count (correction_count unchanged)", after.n === 6 && afterEntries.reduce((s, e) => s + Number(e.count), 0) === 6, `${after.n} ${after.c}`);
check("…with the newer last-seen date on the pooled entry", afterEntries.find((e) => e.count === 5)?.lastSeenAt === "2026-11-01T00:00:00.000Z", after.c);
check("…leaving buckets, actions and plain entries as they were", afterEntries.some((e) => e.bucket === "B_designer_fix" && String(e.requiredAction).startsWith("Revise sheet PV-2 for"))
  && afterEntries.some((e) => e.bucket === "C_documents" && e.rootCause === "Missing UL 1741-SA certificate" && e.requiredAction === "Upload the inverter certificate"), after.c);
check("…and updated_at untouched", after.u === LEGACY_UPDATED, after.u);
check("apply prints no customer text", !/Quillan|Ostrander|004417|009931|Featherstone|Wren|555-0187/.test(applied), applied);
const again = run("--db", dbPath);
check("a second run finds nothing left to change", /rowsChanged\s+0\b/.test(again), again);

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
