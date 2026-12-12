// Ground-snow layout corpus, part 1 of 3: the grid family at TRUE Pg 36. The corpus body and what it proves are in
// _groundSnowLayoutCorpus.ts; it runs as three suites so none sits at the runner's per-suite budget (#656).
// Run: npx tsx backend/test/groundSnowLayoutCorpusGrid36.test.ts
import "./_isolate";
import { SUITE_PARTS, runCorpus } from "./_groundSnowLayoutCorpus";

runCorpus(SUITE_PARTS.grid36);
