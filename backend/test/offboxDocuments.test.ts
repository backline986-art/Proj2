// OFF-MACHINE BACKUPS MUST INCLUDE THE JOB DOCUMENTS (process review 2026-12-01, "do first" #1).
//
// The off-machine backup reported "ok" while it copied only the database: the job documents (plan
// sets, filled forms, issued permits) left the machine only if a separate scheduled task had been
// installed, and nothing reported whether they had.
//
//   MUST-PASS    the server's backup copies the document mirror to BACKUP_SECOND_DIR/documents;
//                a first mirror run copies everything (a path past 260 characters included); a
//                second copies nothing; a same-size file edited later IS copied again; the
//                go-live documents line is ok only after a recorded, recent, complete copy to
//                THIS folder; offbox-sync records its documents run too.
//   MUST-EXCLUDE a junction inside the tree is not followed; one file that cannot be copied is
//                counted and the rest still copy; nothing is deleted at the target; a missing
//                source is not "0 files, ok"; the go-live line is NOT ok with no record, a record
//                for another folder, a failed file, a missing mirror, or a stale copy; a dry run
//                writes no record; no status or output carries a document file name.
//
// Scratch dirs only (the isolate's temp cwd). Run: npx tsx backend/test/offboxDocuments.test.ts
import { REPO, ISOLATED_CWD } from "./_isolate";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const backupDir = path.join(ISOLATED_CWD, "backups");
const secondDir = path.join(ISOLATED_CWD, "offbox-cloud");
process.env.BACKUP_DIR = backupDir;
process.env.BACKUP_SECOND_DIR = secondDir;
process.env.BACKUP_KEEP = "3";
process.env.BACKUP_INTERVAL_HOURS = "0";
process.env.PORTAL_PROFILES_DIR = path.join(ISOLATED_CWD, "profiles");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.CLIENT_NOTIFICATIONS = "off";

const O = await import("../src/offboxBackup");
const { openDatabase } = await import("../src/db");
const { runBackup, offboxDocumentsCopyInFlight } = await import("../src/backup");
const { saveProjectDocument } = await import("../src/projectDocuments");
const R = await import("../src/repository");
const G = await import("../src/goLiveCheck");

let failures = 0;
const check = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};
const files = (root: string): string[] => {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) walk(r); else if (e.isFile()) out.push(r);
    }
  };
  if (fs.existsSync(root)) walk("");
  return out.sort();
};

// Made-up, customer-shaped names: they must never reach a status record or a console line.
const SECRET_NAME = "Brightwater_Fennimore_plan_set.pdf";

// ── mirrorTree: incremental, Windows-safe ─────────────────────────────────────────────────────
console.log("mirrorTree: incremental copy, no links followed, failures counted");
const src = path.join(ISOLATED_CWD, "mt-src");
const dest = path.join(ISOLATED_CWD, "mt-dest");
const outside = path.join(ISOLATED_CWD, "mt-outside");
fs.mkdirSync(path.join(src, "proj-a"), { recursive: true });
fs.mkdirSync(path.join(src, "proj-b"), { recursive: true });
fs.mkdirSync(outside, { recursive: true });
fs.writeFileSync(path.join(src, "proj-a", SECRET_NAME), "plan set v1");
fs.writeFileSync(path.join(src, "proj-a", "permit.txt"), "issued permit");
fs.writeFileSync(path.join(src, "proj-b", "form.txt"), "filled form");
fs.writeFileSync(path.join(outside, "not-a-document.txt"), "must never be copied through the junction");
// A path past Windows' 260-character MAX_PATH.
let deep = "proj-deep";
while (path.join(src, deep).length < 280) deep = path.join(deep, "nested-folder-segment");
fs.mkdirSync(path.join(src, deep), { recursive: true });
fs.writeFileSync(path.join(src, deep, "long-path-doc.txt"), "deep");
let junctionMade = false;
try { fs.symlinkSync(outside, path.join(src, "proj-link"), "junction"); junctionMade = true; } catch { /* no junction support */ }

const first = await O.mirrorTree(src, dest);
await check("first run copies every file, including one past 260 characters", () => {
  assert.equal(first.errors, 0, `errors: ${first.errorCodes.join(",")}`);
  assert.equal(first.total, 4);
  assert.equal(first.copied, 4);
  assert.ok(path.join(dest, deep, "long-path-doc.txt").length > 260);
  assert.equal(fs.readFileSync(path.join(dest, deep, "long-path-doc.txt"), "utf8"), "deep");
  assert.equal(fs.readFileSync(path.join(dest, "proj-a", SECRET_NAME), "utf8"), "plan set v1");
});
await check("a junction inside the tree is not followed (MUST-EXCLUDE)", () => {
  if (!junctionMade) { console.log("         (junctions unavailable here; skipped)"); return; }
  assert.equal(first.skippedLinks, 1);
  assert.ok(!files(dest).some((f) => f.includes("not-a-document")), files(dest).join(" | "));
  assert.ok(!fs.existsSync(path.join(dest, "proj-link")));
});

const second = await O.mirrorTree(src, dest);
await check("second run copies nothing", () => {
  assert.equal(second.copied, 0);
  assert.equal(second.total, 4);
  assert.equal(second.errors, 0);
});

// Same size, different bytes, modified later — a size-only check would keep the old copy forever.
const later = new Date(Date.now() + 60_000);
fs.writeFileSync(path.join(src, "proj-a", "permit.txt"), "ISSUED PERMIT");
fs.utimesSync(path.join(src, "proj-a", "permit.txt"), later, later);
fs.writeFileSync(path.join(src, "proj-b", "new-upload.txt"), "new");
const third = await O.mirrorTree(src, dest);
await check("a same-size file modified later is copied again, with only the changes copied", () => {
  assert.equal(third.copied, 2);
  assert.equal(fs.readFileSync(path.join(dest, "proj-a", "permit.txt"), "utf8"), "ISSUED PERMIT");
});
const fourth = await O.mirrorTree(src, dest);
await check("...and the run after that copies nothing again (the copy took the source's mtime)", () => {
  assert.equal(fourth.copied, 0, `copied ${fourth.copied}`);
});

fs.rmSync(path.join(src, "proj-b", "form.txt"));
await O.mirrorTree(src, dest);
await check("a file deleted at the source is kept at the target (MUST-EXCLUDE: no mirrored delete)", () => {
  assert.ok(fs.existsSync(path.join(dest, "proj-b", "form.txt")));
});

// One file that cannot be written (a folder sits where the file should go) must not stop the rest.
fs.writeFileSync(path.join(src, "proj-b", "blocked.txt"), "blocked");
fs.mkdirSync(path.join(dest, "proj-b", "blocked.txt", "occupied"), { recursive: true });
fs.writeFileSync(path.join(src, "proj-b", "after-blocked.txt"), "still copies");
const blocked = await O.mirrorTree(src, dest);
await check("one failed file is counted by error code and the rest still copy", () => {
  assert.equal(blocked.errors, 1);
  assert.ok(blocked.errorCodes.length >= 1 && blocked.errorCodes.every((c) => /^[A-Z]+$/.test(c)), blocked.errorCodes.join(","));
  assert.equal(fs.readFileSync(path.join(dest, "proj-b", "after-blocked.txt"), "utf8"), "still copies");
  assert.ok(!files(dest).some((f) => f.includes(".partial")), "a temp file was left behind");
});

const missing = await O.mirrorTree(path.join(ISOLATED_CWD, "no-such-tree"), dest);
await check("a missing source is reported as missing, not as 0 files ok (MUST-EXCLUDE)", () => {
  assert.equal(missing.sourceMissing, true);
  assert.equal(O.offboxDocumentsStatus(missing, dest, "server").ok, false);
});

// ── the server's backup takes the documents off the machine ────────────────────────────────────
console.log("runBackup: the documents go to BACKUP_SECOND_DIR/documents too");
const db = await openDatabase();
const projectId = R.createProject(db, {
  owner: "Test Owner", state: "OR", dcKw: "8.4", acKw: "7.7", permitPath: "prescriptive",
  street: "1 Example Way", city: "Exampleton", zip: "97000", ahj: "City of Example", utility: "Example Power",
} as never).project.id;
saveProjectDocument(db, projectId, { docType: "other", filename: SECRET_NAME, buffer: Buffer.from("made-up plan set bytes\n") });

const run1 = runBackup(db);
const done1 = await offboxDocumentsCopyInFlight();
await check("the run starts the document copy, and the database copy is unchanged", () => {
  assert.equal(run1.secondDocuments, "started");
  assert.ok(run1.secondCopy && fs.existsSync(run1.secondCopy), `secondError=${run1.secondError}`);
  assert.equal(run1.secondError, null);
});
await check("the document lands in BACKUP_SECOND_DIR/documents", () => {
  const off = files(path.join(secondDir, "documents"));
  assert.equal(off.length, 1, off.join(" | "));
  assert.ok(off[0].endsWith(SECRET_NAME));
  assert.ok(done1 && done1.ok && done1.total === 1 && done1.copied === 1, JSON.stringify(done1));
});
const statusFile = path.join(backupDir, O.OFFBOX_DOCUMENTS_STATUS_NAME);
await check("the status record says ok, for this folder, and names no file", () => {
  const raw = fs.readFileSync(statusFile, "utf8");
  assert.ok(!raw.includes("Brightwater") && !raw.includes("Fennimore"), "a document name reached the status record");
  const st = O.readOffboxDocumentsStatus(backupDir);
  assert.ok(st && st.ok && st.failed === 0 && st.writer === "server");
  assert.equal(path.resolve(st!.destination).toLowerCase(), path.resolve(secondDir).toLowerCase());
});
runBackup(db);
const done2 = await offboxDocumentsCopyInFlight();
await check("a second backup copies no document again", () => {
  assert.ok(done2 && done2.ok && done2.copied === 0 && done2.total === 1, JSON.stringify(done2));
});

// ── go-live: the documents line ────────────────────────────────────────────────────────────────
console.log("goLiveCheck: the documents are reported on their own line");
const NOW = Date.now();
const env = { BACKUP_DIR: backupDir, BACKUP_SECOND_DIR: secondDir, BACKUP_INTERVAL_HOURS: "4" };
const docLine = async (e: Record<string, string>, now = NOW) => {
  const r = await G.goLiveReport(e, null, null, { browserExecutable: process.execPath, now });
  const l = r.lines.find((x) => x.id === "offbox-documents");
  assert.ok(l, "no offbox-documents line");
  assert.ok(!l!.meaning.includes(secondDir) && !l!.meaning.includes(backupDir), "a folder path reached the report");
  return l!;
};
const writeStatus = (over: Partial<ReturnType<typeof O.offboxDocumentsStatus>>): void => {
  O.writeStatusFile(statusFile, { ...O.offboxDocumentsStatus({ copied: 0, total: 1, errors: 0, errorCodes: [], skippedLinks: 0, sourceMissing: false }, secondDir, "server", new Date(NOW - 3_600_000)), ...over });
};
const good = fs.readFileSync(statusFile, "utf8");
await check("ok after a recent complete copy to this folder", async () => {
  const l = await docLine(env);
  assert.equal(l.state, "ok", l.meaning);
});
await check("NOT ok when no document copy was ever recorded (MUST-EXCLUDE)", async () => {
  fs.rmSync(statusFile);
  const l = await docLine(env);
  assert.equal(l.state, "red", l.meaning);
  assert.match(l.meaning, /not backed up/i);
});
await check("NOT ok when files failed: it says how many (MUST-EXCLUDE)", async () => {
  writeStatus({ ok: false, failed: 3, errorCodes: ["EPERM"] });
  const l = await docLine(env);
  assert.equal(l.state, "red", l.meaning);
  assert.match(l.meaning, /3 document file\(s\) failed/);
});
await check("NOT ok when the last copy went to another folder (MUST-EXCLUDE)", async () => {
  writeStatus({ destination: path.join(ISOLATED_CWD, "some-other-share") });
  assert.equal((await docLine(env)).state, "red");
});
await check("NOT ok when the document mirror was missing (MUST-EXCLUDE)", async () => {
  writeStatus({ ok: false, sourceMissing: true, total: 0 });
  assert.equal((await docLine(env)).state, "red");
});
await check("NOT ok when the copy is stale (MUST-EXCLUDE)", async () => {
  writeStatus({});
  assert.equal((await docLine(env)).state, "ok");
  assert.equal((await docLine(env, NOW + 48 * 3_600_000)).state, "warn");
});
await check("NOT ok when the off-machine documents folder is gone (MUST-EXCLUDE)", async () => {
  fs.renameSync(path.join(secondDir, "documents"), path.join(secondDir, "documents-moved"));
  try { assert.equal((await docLine(env)).state, "red"); }
  finally { fs.renameSync(path.join(secondDir, "documents-moved"), path.join(secondDir, "documents")); }
});
await check("NOT ok (red) when no off-machine folder is set", async () => {
  assert.equal((await docLine({ BACKUP_DIR: backupDir })).state, "red");
});
fs.writeFileSync(statusFile, good);

// ── offbox-sync records its documents run; a dry run does not ─────────────────────────────────
console.log("offbox-sync: records the documents run; a dry run records nothing");
const TSX = path.join(REPO, "node_modules", "tsx", "dist", "cli.mjs");
const syncDest = path.join(ISOLATED_CWD, "offbox-sync-dest");
const sync = (argv: string[]) => {
  const r = spawnSync(process.execPath, [TSX, path.join(REPO, "scripts/ops/offbox-sync.ts"), ...argv], {
    cwd: ISOLATED_CWD, env: { ...process.env, OFFBOX_SETTLE_SECONDS: "0" }, encoding: "utf8", timeout: 180_000,
  });
  return { code: r.status ?? -1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};
fs.rmSync(statusFile);
const dry = sync(["--from", backupDir, "--to", syncDest, "--dry-run"]);
await check("a dry run writes no documents record (MUST-EXCLUDE)", () => {
  assert.equal(dry.code, 0, dry.out);
  assert.ok(!fs.existsSync(statusFile));
});
const real = sync(["--from", backupDir, "--to", syncDest]);
await check("a real sync copies the documents and records them for the go-live check", () => {
  assert.equal(real.code, 0, real.out);
  const st = O.readOffboxDocumentsStatus(backupDir);
  assert.ok(st && st.ok && st.writer === "offbox-sync" && st.total === 1, JSON.stringify(st));
  assert.equal(files(path.join(syncDest, "documents")).length, 1);
  assert.ok(!real.out.includes("Brightwater") && !real.out.includes("Fennimore"), "a document name reached the output");
});

// ── documents on record, but nothing mirrored: never "0 files, ok" ─────────────────────────────
console.log("runBackup: document rows with no mirrored file are not backed up");
const liveDocs = process.env.PROJECT_DOCS_DIR!;
assert.ok(liveDocs && path.resolve(liveDocs).startsWith(path.resolve(ISOLATED_CWD) + path.sep), "PROJECT_DOCS_DIR must be the isolate's scratch tree");
fs.rmSync(liveDocs, { recursive: true, force: true });
fs.rmSync(path.join(backupDir, "documents"), { recursive: true, force: true });
runBackup(db);
const done3 = await offboxDocumentsCopyInFlight();
await check("rows in the database + an empty/missing mirror are recorded as NOT backed up (MUST-EXCLUDE)", async () => {
  assert.ok(done3 && !done3.ok && done3.sourceMissing, JSON.stringify(done3));
  const l = await docLine(env);
  assert.equal(l.state, "red", l.meaning);
  assert.match(l.meaning, /not backed up/i);
});

db.close?.();
console.log(failures ? `\nFAIL - offboxDocuments: ${failures} check(s) failed` : "\noffboxDocuments: all checks passed");
process.exit(failures ? 1 : 0);
