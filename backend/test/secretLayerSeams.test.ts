// RULE 2: THE LAYERS THAT SIT BEHIND OTHER LAYERS, EACH TESTED AT ITS OWN SEAM (#622 part B).
//
// The prover found three scrubs that failed nothing when disabled alone, because the known values and
// the model door sit in front of them: projectEvidence.cleanExcerpt (the evidence excerpts staff and the
// notice read), reviewerVision.visionPrompt (the words a vision call carries) and correctionAgent's
// projectSummary (the design digest the correction agent's tool returns). Each is pinned here on its own,
// so removing it fails a test even while the layers in front still hold. Invented numbers only.
// Run: tsx backend/test/secretLayerSeams.test.ts
import "./_isolate";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "secret-layer-seams-test-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.AUTOPILOT_AUTO_START = "0";
process.env.SEED_TEST_INSTALLER = "false";
delete process.env.ANTHROPIC_API_KEY;

let failures = 0;
const run = (label: string, ok: boolean, detail = "") => {
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label} ${detail}`); }
};

async function main() {
  const { cleanExcerpt } = await import("../src/projectEvidence");
  const { visionPrompt } = await import("../src/reviewerVision");
  const { projectSummary } = await import("../src/correctionAgent");

  console.log("cleanExcerpt");
  for (const t of ["(E) UTILITY METER #G66612340 ON SOUTH WALL", "ACCT: A1234-5678-90 ON FILE", "ESI ID 10443720001234567"]) {
    const out = cleanExcerpt(t);
    run(`withholds the printed id: ${JSON.stringify(t.replace(/\d/g, "N"))}`, !/\d{4,}/.test(out.replace(/[\s-]/g, "")) && out.includes("[number withheld]"), JSON.stringify(out.replace(/\d/g, "N")));
  }
  for (const t of ["SITE ADDRESS: 12345 SW EXAMPLE ST, ANYTOWN OR 97401", "PHONE 503-555-0142", "PERMIT # BLD26-00685", "MAIN BREAKER 200A BUS 225A"]) {
    run(`MUST-NOT-MASK: ${JSON.stringify(t)}`, cleanExcerpt(t) === t, cleanExcerpt(t));
  }

  console.log("visionPrompt");
  const finding = {
    id: "city.plan.sld-weak", severity: "warning", category: "plan_set",
    title: "One-line shows (E) UTILITY METER #G66612340", message: "", cityFeedback: "Confirm the one-line near meter 55512340099.",
    designTeamAction: "", evidenceNeeded: ["Main breaker 200A beside METER # 77712340011", "Service at 12345 SW Example St, 97401"], codeReferences: [], installerCallout: false,
  };
  const prompt = visionPrompt(finding as never, ["55512340099"]);
  run("the labelled ids in the finding's words are withheld (predicate)", !/G66612340|77712340011/.test(prompt), prompt.slice(0, 400));
  run("the project's own value in the finding's words is withheld (values)", !/55512340099/.test(prompt));
  run("MUST-NOT-MASK: the rating, the address and the zip stay", /200A/.test(prompt) && /12345 SW Example St, 97401/.test(prompt));

  console.log("correctionAgent projectSummary");
  // A record with no stored texts behind it: only the secrets handed in know the number.
  const record = {
    id: "no-such-project", homeownerName: "Seam Owner", projectAddress: "12345 SW Example St, Anytown OR 97401", ahj: "Seam City", utility: "Seam Power",
    accountNumber: "", meterNumber: "", systemSizeDcKw: "7.6", systemSizeAcKw: "7.6", interconnectionMethod: "",
    parserSnapshot: { sitePlanNotesText: "AC DISCONNECT WITHIN 10 FT OF SERVICE 58812340077 ON THE SOUTH WALL. MAIN PANEL 200A." },
  };
  const summary = projectSummary(record as never, ["58812340077"]);
  run("the design digest carries no value the builder was handed", !JSON.stringify(summary).includes("58812340077"), String(summary.designNotes));
  run("MUST-PASS: the digest still reads the narrative", /AC DISCONNECT/.test(String(summary.designNotes)) && /200A/.test(String(summary.designNotes)), String(summary.designNotes));

  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  console.log(failures ? `\n${failures} FAILED` : "\nsecretLayerSeams: all passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
