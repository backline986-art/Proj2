// OFF-BOX BACKUP PRIMITIVES — checksums, verified copies, rotation, an incremental tree mirror.
//
// WHY THIS EXISTS. Every snapshot and every mirrored document lived on E:, an internal disk in the
// SAME desktop as the live database (DAY1-OF-100 blocker 9). A fire, a theft, or the power surge
// that already hard-killed this box five times in twelve days takes both copies at once. A second
// destination — a synced cloud folder (OneDrive / Google Drive / Dropbox) or a network share — is
// the fix, and a copy nobody can prove is intact is not a backup, so every snapshot carries a
// SHA-256 sidecar (`<file>.sha256`, the `sha256sum` format: "<hex>  <name>") written right after it
// is taken and checked again after every copy.
//
// Used by two callers, one implementation:
//   * backup.ts (the server's own scheduler) — writes the sidecar at snapshot time and, when
//     BACKUP_SECOND_DIR is set, copies the snapshot there, then starts an ASYNC copy of the
//     document mirror to the same folder (mirrorTree below), so a slow network share never
//     stalls the event loop and the documents still leave the machine without the scheduled task.
//   * scripts/ops/offbox-sync.ts — a separate process (scheduled task) that catches up snapshots
//     AND mirrors the document tree. It also works against a server build that predates this file.
//
// NEVER LOGS FILE NAMES FROM THE DOCUMENT TREE. Stored document names embed the uploaded file name,
// which routinely carries a homeowner's name or street. Callers report counts and error CODES only.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** The automatic snapshot series (what backup.ts writes and rotates). Named restore points
 *  (`autopilot-manual-…`, `autopilot-pre-…`) never match, exactly as in backup.ts. */
export const AUTOMATIC_SNAPSHOT_RE = /^autopilot-\d.*\.sqlite$/;

export const SIDECAR_EXT = ".sha256";

/** Status files the watchdog reads, both kept in the PRIMARY backup directory:
 *  written by the server after every snapshot attempt, and by offbox-sync after every run. */
export const BACKUP_STATUS_NAME = ".last-backup.json";
export const OFFBOX_STATUS_NAME = ".offbox-status.json";

/** SHA-256 of a file, streamed in 1 MB chunks so a 30 MB snapshot or a 100 MB plan set never has
 *  to sit in memory whole. Synchronous on purpose: callers run it in a script or right after a
 *  synchronous VACUUM INTO. */
export function sha256File(file: string): string {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let n: number;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

export function sidecarPath(file: string): string {
  return `${file}${SIDECAR_EXT}`;
}

/** Write `<file>.sha256` ("<hex>  <basename>\n", checkable with `sha256sum -c`). Returns the hex. */
export function writeChecksumSidecar(file: string, hex = sha256File(file)): string {
  fs.writeFileSync(sidecarPath(file), `${hex}  ${path.basename(file)}\n`);
  return hex;
}

/** The hex recorded in `<file>.sha256`, or null when there is no readable sidecar. */
export function readChecksumSidecar(file: string): string | null {
  try {
    const m = fs.readFileSync(sidecarPath(file), "utf8").trim().match(/^([0-9a-f]{64})\b/i);
    return m ? m[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

export type ChecksumVerdict =
  | { state: "ok"; sha256: string }
  | { state: "mismatch"; expected: string; actual: string }
  | { state: "no-sidecar"; sha256: string };

/** Re-hash `file` and compare it with its sidecar. "no-sidecar" is NOT "ok": a snapshot written
 *  by a server build older than the sidecar cannot be proven intact, and callers must say so. */
export function verifyChecksum(file: string): ChecksumVerdict {
  const actual = sha256File(file);
  const expected = readChecksumSidecar(file);
  if (!expected) return { state: "no-sidecar", sha256: actual };
  return expected === actual ? { state: "ok", sha256: actual } : { state: "mismatch", expected, actual };
}

/**
 * Copy `src` into `destDir` and PROVE the copy: write to `<name>.partial`, hash the partial, refuse
 * (and delete it) unless it matches `expectedSha256`, then rename into place and write the sidecar.
 * A half-written file therefore never carries a real name, and a copy that a flaky share or a
 * sync client mangled never carries a sidecar claiming it is good.
 */
export function copyVerified(src: string, destDir: string, expectedSha256: string): { dest: string; sha256: string } {
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, path.basename(src));
  const partial = `${dest}.partial`;
  fs.copyFileSync(src, partial);
  const got = sha256File(partial);
  if (got !== expectedSha256) {
    try { fs.unlinkSync(partial); } catch { /* best effort */ }
    throw new Error(`copy of ${path.basename(src)} did not verify (expected ${expectedSha256.slice(0, 12)}…, got ${got.slice(0, 12)}…)`);
  }
  fs.renameSync(partial, dest);
  writeChecksumSidecar(dest, got);
  return { dest, sha256: got };
}

/** Automatic snapshots in `dir`, newest first (by the ISO stamp in the name, which sorts). */
export function listAutomaticSnapshots(dir: string): string[] {
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((f) => AUTOMATIC_SNAPSHOT_RE.test(f)).sort().reverse();
}

/** Keep the newest `keep` automatic snapshots in `dir`; delete older ones AND their sidecars.
 *  Named restore points are never touched. Returns how many snapshots were removed. */
export function pruneAutomaticSnapshots(dir: string, keep: number): number {
  if (!Number.isFinite(keep) || keep < 1) return 0; // never "prune everything" on a bad setting
  let removed = 0;
  for (const name of listAutomaticSnapshots(dir).slice(keep)) {
    try { fs.unlinkSync(path.join(dir, name)); removed++; } catch { /* best effort */ }
    try { fs.unlinkSync(sidecarPath(path.join(dir, name))); } catch { /* may not exist */ }
  }
  return removed;
}

/** What one tree mirror run did. `errors` counts files (and folders) that could not be read or
 *  copied; `errorCodes` names them by CODE only. `sourceMissing` is true when the source tree
 *  does not exist at all — which is NOT "nothing to back up" and must never be reported as ok. */
export interface TreeMirrorResult {
  copied: number;
  total: number;
  errors: number;
  errorCodes: string[];
  /** Symlinks / junctions / other reparse points met in the tree and NOT followed. */
  skippedLinks: number;
  sourceMissing: boolean;
}

/** FAT, exFAT and many SMB shares store mtimes at 2 s granularity; a copy whose stamp was
 *  rounded must not read as "older than the source" and be copied again on every run. */
const MTIME_SLACK_MS = 2000;

/** Does `dest` need (re)copying from `src`? Missing, a different size, or a source modified
 *  AFTER the copy was taken. One predicate for every tree mirror (the server's off-box document
 *  copy and scripts/ops/offbox-sync.ts both go through mirrorTree). */
export function mirrorNeedsCopy(src: { size: number; mtimeMs: number }, dest: { size: number; mtimeMs: number } | null): boolean {
  if (!dest) return true;
  if (dest.size !== src.size) return true;
  return src.mtimeMs > dest.mtimeMs + MTIME_SLACK_MS;
}

/**
 * Incremental one-way mirror of a file tree: new files, files whose size changed, and files
 * modified since they were copied. NOTHING IS EVER DELETED at the destination — the source is
 * itself an append-only backup mirror, and a document deleted from the live tree should survive
 * in the backup.
 *
 * ASYNC ON PURPOSE: the server runs this against a synced cloud folder or a network share, and a
 * synchronous copy of a 2 GB tree would stall the event loop for the whole run.
 *
 * WINDOWS-SAFE:
 *   * a symlink, junction or other reparse point inside the tree is never followed (a junction
 *     can point at the whole drive, or back up the tree into a loop) — it is counted in
 *     `skippedLinks` and left alone;
 *   * both roots are resolved to absolute paths, so Node's long-path (\\?\) handling applies to
 *     paths past 260 characters;
 *   * one file that cannot be read or copied never aborts the rest: it is counted in `errors` by
 *     error CODE — never by name, because document names carry customer names. A folder that
 *     cannot be listed is an error too, not a silent "nothing here".
 * Each copy goes to a per-process `.partial` name and is renamed into place, so an interrupted
 * run never leaves a truncated file under a real name, and two mirrors running at once (the
 * server and the scheduled sync) never write into each other's temp file. The copy then takes
 * the source's mtime, so the next run compares equal and skips it.
 */
export async function mirrorTree(srcRoot: string, destRoot: string): Promise<TreeMirrorResult> {
  const out: TreeMirrorResult = { copied: 0, total: 0, errors: 0, errorCodes: [], skippedLinks: 0, sourceMissing: false };
  const fail = (err: unknown): void => {
    out.errors++;
    const code = (err as NodeJS.ErrnoException)?.code || "ERROR";
    if (!out.errorCodes.includes(code)) out.errorCodes.push(code);
  };
  const src0 = path.resolve(srcRoot);
  const dest0 = path.resolve(destRoot);
  try {
    if (!(await fs.promises.stat(src0)).isDirectory()) { out.sourceMissing = true; return out; }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") out.sourceMissing = true;
    else fail(err);
    return out;
  }
  const partialSuffix = `.${process.pid}.partial`;
  const walk = async (rel: string): Promise<void> => {
    let entries: fs.Dirent[];
    try { entries = await fs.promises.readdir(path.join(src0, rel), { withFileTypes: true }); } catch (err) { fail(err); return; }
    for (const e of entries) {
      const r = rel ? path.join(rel, e.name) : e.name;
      if (e.isSymbolicLink()) { out.skippedLinks++; continue; }
      if (e.isDirectory()) { await walk(r); continue; }
      if (!e.isFile() || /\.partial$/.test(e.name)) continue;
      out.total++;
      const src = path.join(src0, r);
      const dest = path.join(dest0, r);
      try {
        // lstat, not stat: a reparse point the directory listing did not flag is still not followed.
        const s = await fs.promises.lstat(src);
        if (s.isSymbolicLink()) { out.total--; out.skippedLinks++; continue; }
        let d: fs.Stats | null = null;
        try { d = await fs.promises.stat(dest); } catch (err) { if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err; }
        if (!mirrorNeedsCopy(s, d)) continue;
        await fs.promises.mkdir(path.dirname(dest), { recursive: true });
        const tmp = `${dest}${partialSuffix}`;
        try {
          await fs.promises.copyFile(src, tmp);
          await fs.promises.utimes(tmp, s.atime, s.mtime).catch(() => undefined);
          await fs.promises.rename(tmp, dest);
        } catch (err) {
          await fs.promises.unlink(tmp).catch(() => undefined);
          throw err;
        }
        out.copied++;
      } catch (err) {
        fail(err);
      }
    }
  };
  await walk("");
  return out;
}

/** The off-box DOCUMENT copy's own status record, in the PRIMARY backup directory. Written by
 *  whichever mirror ran last (the server after a snapshot, or scripts/ops/offbox-sync.ts) and
 *  read by goLiveCheck. Separate from `.offbox-status.json` so the watchdog's contract is
 *  untouched. Counts and error codes only — never a file name. */
export const OFFBOX_DOCUMENTS_STATUS_NAME = ".offbox-documents.json";

export interface OffboxDocumentsStatus {
  /** true only when the source existed and every file is at the destination. */
  ok: boolean;
  at: string;
  /** The off-box folder the documents were copied INTO (its `documents/` subfolder holds them). */
  destination: string;
  total: number;
  copied: number;
  failed: number;
  errorCodes: string[];
  skippedLinks: number;
  sourceMissing: boolean;
  writer: "server" | "offbox-sync";
}

export function offboxDocumentsStatus(
  result: TreeMirrorResult, destination: string, writer: OffboxDocumentsStatus["writer"], at = new Date(),
): OffboxDocumentsStatus {
  return {
    ok: !result.sourceMissing && result.errors === 0,
    at: at.toISOString(),
    destination: path.resolve(destination),
    total: result.total,
    copied: result.copied,
    failed: result.errors,
    errorCodes: result.errorCodes.slice(0, 10),
    skippedLinks: result.skippedLinks,
    sourceMissing: result.sourceMissing,
    writer,
  };
}

/** The last documents status recorded in `backupDirPath`, or null when none is readable. */
export function readOffboxDocumentsStatus(backupDirPath: string): OffboxDocumentsStatus | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(backupDirPath, OFFBOX_DOCUMENTS_STATUS_NAME), "utf8")) as Partial<OffboxDocumentsStatus>;
    if (typeof raw.at !== "string" || typeof raw.destination !== "string" || typeof raw.failed !== "number" || typeof raw.total !== "number") return null;
    return {
      ok: raw.ok === true, at: raw.at, destination: raw.destination, total: raw.total,
      copied: Number(raw.copied) || 0, failed: raw.failed,
      errorCodes: Array.isArray(raw.errorCodes) ? raw.errorCodes.map(String) : [],
      skippedLinks: Number(raw.skippedLinks) || 0, sourceMissing: raw.sourceMissing === true,
      writer: raw.writer === "offbox-sync" ? "offbox-sync" : "server",
    };
  } catch {
    return null;
  }
}

/** Write a small JSON status file atomically (tmp + rename) — read by scripts/ops/watchdog.ts.
 *  Never throws: bookkeeping must not fail a backup. */
export function writeStatusFile(file: string, status: Record<string, unknown>): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(status, null, 2)}\n`);
    fs.renameSync(`${file}.tmp`, file);
  } catch {
    /* best effort */
  }
}
