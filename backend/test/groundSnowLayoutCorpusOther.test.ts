// Ground-snow layout corpus, part 3 of 3: table, formula, asd and metric at both Pg values. The corpus body and what it proves are in
// _groundSnowLayoutCorpus.ts; it runs as three suites so none sits at the runner's per-suite budget (#656).
// Run: npx tsx backend/test/groundSnowLayoutCorpusOther.test.ts
import "./_isolate";
import { CORPUS_PARTS, SUITE_PARTS, runCorpus } from "./_groundSnowLayoutCorpus";

// The split loses nothing: the three suites' parts are the whole corpus, each exactly once.
const key = ([kind, family]: readonly [string, number]): string => `${kind}/${family}`;
const assigned = Object.values(SUITE_PARTS).flat().map(key).sort();
const whole = CORPUS_PARTS.map(key).sort();
if (JSON.stringify(assigned) !== JSON.stringify(whole)) {
  console.error(`  FAIL - the three corpus suites run [${assigned.join(", ")}], the corpus is [${whole.join(", ")}]`);
  process.exit(1);
}
console.log(`corpus split covers all ${whole.length} parts exactly once`);

runCorpus(SUITE_PARTS.other);
