// backend/src and shared/src stay LF (PR #567 review). A whole-file CRLF rewrite of a source file
// shows as every line changed: it hides the real diff, wipes git blame and conflicts with every open
// PR touching that file. The repo has no .gitattributes, so nothing else stops a Windows editor from
// committing one. This reads the tracked files from disk and fails on any carriage return.
//
// Run: npx tsx backend/test/sourceLineEndings.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOTS = ["backend/src", "shared/src"];
const EXT = /\.(ts|mts|cts|js|mjs|json)$/;

function walk(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (EXT.test(entry.name)) out.push(full);
  }
}

const files: string[] = [];
for (const root of ROOTS) walk(path.join(repoRoot, root), files);
assert.ok(files.length > 50, `expected the source trees to hold many files, found ${files.length}`);

const crlf = files.filter((f) => fs.readFileSync(f).includes(0x0d)).map((f) => path.relative(repoRoot, f).split(path.sep).join("/"));
if (crlf.length) {
  console.log(`FAIL - ${crlf.length} source file(s) carry carriage returns (convert to LF): ${crlf.join(", ")}`);
  process.exit(1);
}
console.log(`PASS - ${files.length} source files under ${ROOTS.join(", ")} are LF only`);
