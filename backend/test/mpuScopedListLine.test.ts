// A REQUIRED-LIST LINE SCOPED TO A MAIN PANEL / SERVICE UPGRADE ("… covers the main panel/service
// upgrade (MPU) when in scope") is not missing on a job with no upgrade. It used to sit in the
// docs.complete warning on every job whose AHJ list carries it (a sales demo showed it amber on a
// plain rooftop PV job). hasMpuScope is the one answer; the line still counts where an MPU is in scope.
// Fictional jurisdiction, list from a per-job lookup.
import "./_isolate";

process.env.SEED_TEST_INSTALLER = "false";
process.env.ANTHROPIC_API_KEY = "";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.CODE_RESEARCH = "off";
process.env.SKIP_CODE_RESEARCH = "1";
process.env.DOCUMENT_FETCH = "off";
process.env.AHJ_FORM_DOWNLOADS = "off";
process.env.PORTAL_AUTOMATION = "off";
process.env.PORTAL_AUTOSEED = "0";
process.env.PERMIT_PROCESS_LOOKUP = "off";

let failures = 0;
const check = (name: string, ok: boolean, detail = ""): void => {
  if (!ok) { failures++; console.error(`FAIL ${name}${detail ? ` — ${detail.slice(0, 600)}` : ""}`); }
  else console.log(`ok   ${name}`);
};

const { openDatabase } = await import("../src/db");
const { createClient } = await import("../src/clients");
const { createProject, getProjectDetail } = await import("../src/repository");
const { documentInventory, requiredListCheck } = await import("../src/requiredDocuments");
const permitProcess = await import("../src/permitProcess");
const db = await openDatabase();

const client = createClient(db, { companyName: "Scope Line Solar LLC", legalBusinessName: "Scope Line Solar LLC", businessEmail: "ops@scopeline.test" });
const J = { state: "NM", city: "Piñon Flats", ahj: "City of Piñon Flats", utility: "Piñon Flats Power" };
const none = (why = "not searched") => ({ value: null, sourceUrl: "", quote: "", origin: "lookup" as const, notFound: why });
const url = "https://www.pinonflats-nm.gov/building/solar";
const MPU_LINE = "Electrical permit covers the main panel/service upgrade (MPU) when in scope";
const LIST = ["Waste debris form", MPU_LINE];
permitProcess.savePermitProcessLookup(db, {
  state: J.state, ahj: J.ahj, lookedUpAt: new Date().toISOString(), issuingAgency: none(), permitStructure: none(),
  permits: [{ discipline: "structural", label: "Building permit", issuingAgency: none(), portalUrl: none(), recordType: none(), fee: none(),
    documents: { value: LIST, sourceUrl: url, quote: LIST[0], origin: "lookup", fetchedAt: new Date().toISOString() } }],
} as never);

const listFor = (over: Record<string, string>) => {
  const d = createProject(db, { clientId: client.id, owner: "Scope Owner", street: "1 Test Way", zip: "99999", dcKw: "6", acKw: "5", ...J, ...over });
  const project = getProjectDetail(db, d.project.id).project;
  return requiredListCheck(db, project, documentInventory(db, project));
};

{
  const list = listFor({ projectDescriptionText: "Install a roof-mounted PV system. No main panel upgrade." });
  const item = list.items.find((i) => i.text === MPU_LINE);
  check("no MPU on the job: the MPU-scoped line is skipped, with the reason", Boolean(item?.skipped) && /main panel\/service upgrade/.test(item?.skipped || ""), JSON.stringify(item));
  check("…and it is not in the missing list", !list.missing.some((m) => m.text === MPU_LINE), JSON.stringify(list.missing));
  check("…while an unscoped line on the same list is still missing", list.missing.some((m) => m.text === "Waste debris form"), JSON.stringify(list.missing));
}
{
  const list = listFor({ projectDescriptionText: "Install a roof-mounted PV system with a 200A main panel upgrade." });
  const item = list.items.find((i) => i.text === MPU_LINE);
  check("MPU in scope: the line applies (not skipped) and is missing until shown", !item?.skipped && list.missing.some((m) => m.text === MPU_LINE), JSON.stringify(item));
}

if (failures) { console.error(`\n${failures} FAIL`); process.exit(1); }
console.log("\nmpuScopedListLine: all checks passed");
