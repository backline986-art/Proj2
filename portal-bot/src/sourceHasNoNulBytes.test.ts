// #385 review: a raw NUL byte (0x00) in a source file makes grep/ripgrep treat the whole
// file as binary, so every search that should land after that byte silently returns
// nothing. recipeAdapter.ts (the replay engine every agent searches) carried one as a
// map-key separator. Write the escape `\u0000` in source, never the byte itself.
// This scans every hand-written source file in the repo and fails naming each offender.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const NUL = String.fromCharCode(0);
/** 1-based line numbers holding a raw NUL byte. */
function nulByteLines(text: string): number[] {
  const out: number[] = [];
  text.split("\n").forEach((line, i) => { if (line.includes(NUL)) out.push(i + 1); });
  return out;
}

check("MUST PASS: the escape text `\\u0000` is not a NUL byte", () => {
  assert.deepEqual(nulByteLines("const k = `${a}\\u0000${b}`;\nconst j = 1;"), []);
});
check("MUST EXCLUDE: a raw NUL byte is found, on its own line number", () => {
  assert.deepEqual(nulByteLines(`const j = 1;\nconst k = \`\${a}${NUL}\${b}\`;`), [2]);
});

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const roots = ["portal-bot/src", "backend/src", "backend/test", "shared/src", "frontend", "scripts"];
const exts = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".html", ".css"]);
const skipDirs = new Set(["node_modules", "dist", "build", ".agent-tmp", ".probe", "data"]);
const files: string[] = [];
const walk = (dir: string): void => {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (!skipDirs.has(e.name)) walk(full); }
    else if (e.isFile() && exts.has(path.extname(e.name))) files.push(full);
  }
};
for (const r of roots) walk(path.join(repoRoot, r));

check(`every source file is free of raw NUL bytes (${files.length} files scanned)`, () => {
  assert.ok(files.length > 100, `expected to scan the repo's sources, found only ${files.length}`);
  const bad: string[] = [];
  for (const f of files) {
    const lines = nulByteLines(fs.readFileSync(f, "utf8"));
    if (lines.length) bad.push(`${path.relative(repoRoot, f)}:${lines.join(",")}`);
  }
  assert.deepEqual(bad, [], `raw NUL byte(s) found; write \\u0000 instead: ${bad.join("; ")}`);
});

console.log(failures === 0 ? "sourceHasNoNulBytes.test: PASS" : `sourceHasNoNulBytes.test: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
