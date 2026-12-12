// TWO TRIGGERS THAT OVERLAP QUEUE ONE LOOKUP (#708). ensurePermitProcessLookedUp checks its 24 h
// dedupe inside planProcessLookup, then awaits (module imports) before enqueueJob. A Find pass and a
// Stage pass fire it without awaiting each other (ahjFormAuto), so on a slow runner both passed the
// dedupe before either enqueued and the same AHJ got two lookups (formsFindPage A4, red on main).
// The enqueue pass now re-asks the dedupe synchronously, with no await before enqueueJob.
//
// No network: the model key is a placeholder, the worker's interval is cleared, and a test-only SQL
// trigger lands every queued lookup as already done, so nothing can claim one (the dedupe still
// counts it). No model call is made.
import "./_isolate";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ppl-overlap-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmp, "t.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.DOCUMENT_FETCH = "off";
process.env.PORTAL_AUTOMATION = "off";
delete process.env.PERMIT_PROCESS_LOOKUP;

let failures = 0;
const check = (name: string, ok: boolean, detail = ""): void => {
  if (!ok) { failures++; console.error(`FAIL - ${name}${detail ? ` — ${detail.slice(0, 600)}` : ""}`); }
  else console.log(`ok   - ${name}`);
};

const { openDatabase } = await import("../src/db");
const { ensurePermitProcessLookedUp } = await import("../src/permitProcessLookup");
const jobQueue = await import("../src/jobQueue");

const db = await openDatabase();
clearInterval(jobQueue.startJobWorker(db));
db.exec("CREATE TRIGGER overlap_test_hold AFTER INSERT ON job_queue WHEN NEW.job_type = 'permit_process_lookup' BEGIN UPDATE job_queue SET status = 'done' WHERE id = NEW.id; END;");
process.env.ANTHROPIC_API_KEY = "sk-ant-test-not-a-real-key";

let seq = 0;
const projectLike = (ahj: string, city: string) => ({
  id: `overlap-${++seq}`, clientId: null, state: "OR", ahj, city, utility: "Probe Electric", homeownerName: "Owner", projectAddress: "1 Way", zip: "97000",
  systemSizeDcKw: 6, systemSizeAcKw: 5, parserSnapshot: {}, status: "parsed",
});
const queuedFor = (ahj: string): number =>
  db.query<{ id: string }>("SELECT id FROM job_queue WHERE job_type = 'permit_process_lookup' AND payload LIKE ?", [`%"ahj":${JSON.stringify(ahj)}%`]).length;

try {
  // (1) Two passes for one AHJ, started together and awaited together.
  const [a, b] = await Promise.all([
    ensurePermitProcessLookedUp(db, projectLike("City of Overlapton", "Overlapton")),
    ensurePermitProcessLookedUp(db, projectLike("City of Overlapton", "Overlapton")),
  ]);
  check("(1) MUST-PASS two overlapping triggers for one AHJ queue ONE lookup", queuedFor("City of Overlapton") === 1, `rows ${queuedFor("City of Overlapton")}`);
  check("(1b) both report the lookup as queued (one queued it, the other found it)", a === true && b === true, `returned ${a}, ${b}`);

  // (2) Three at once, a different AHJ: still one.
  await Promise.all([1, 2, 3].map(() => ensurePermitProcessLookedUp(db, projectLike("Town of Triplet", "Triplet"))));
  check("(2) three overlapping triggers still queue ONE lookup", queuedFor("Town of Triplet") === 1, `rows ${queuedFor("Town of Triplet")}`);

  // (3) MUST-EXCLUDE over-blocking: overlapping triggers for DIFFERENT AHJs each queue their own.
  await Promise.all([
    ensurePermitProcessLookedUp(db, projectLike("City of Alder", "Alder")),
    ensurePermitProcessLookedUp(db, projectLike("City of Birch", "Birch")),
  ]);
  check("(3) overlapping triggers for two AHJs queue one lookup EACH", queuedFor("City of Alder") === 1 && queuedFor("City of Birch") === 1,
    `alder ${queuedFor("City of Alder")}, birch ${queuedFor("City of Birch")}`);

  // (4) A later trigger inside the 24 h window queues nothing new.
  await ensurePermitProcessLookedUp(db, projectLike("City of Overlapton", "Overlapton"));
  check("(4) a later trigger inside 24 h queues nothing new", queuedFor("City of Overlapton") === 1, `rows ${queuedFor("City of Overlapton")}`);

  check("(5) no job ran (none claimed, no model call attempted)", db.query("SELECT id FROM job_queue WHERE status NOT IN ('done')").length === 0
    && db.query("SELECT id FROM llm_calls").length === 0, JSON.stringify(db.query("SELECT job_type, status FROM job_queue")));
} finally {
  delete process.env.ANTHROPIC_API_KEY;
  db.close();
}

if (failures) { console.error(`${failures} overlap check(s) failed.`); process.exit(1); }
console.log("permitProcessLookupOverlap: all checks passed");
process.exit(0);
