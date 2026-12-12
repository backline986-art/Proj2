// "PER kW FOR EACH INVERTER" IS TWO MULTIPLIERS, NOT ONE (#532).
//
// PR #522 made the per-kW / per-watt reader refuse a rate followed by a second "per …" (year, month,
// inverter): it names a quantity the reader does not have. The same meaning in other words still
// priced, dropping the count: "$30 per kW for each inverter" priced $240 at 8 kW.
//
//   MUST EXCLUDE — "for each", "for every", "each", "every" or a comma-separated "per" followed by a
//                  counted thing (inverter, module, string, meter, unit, year, month…) refuses.
//   MUST PASS    — "$30 per kW, per permit" and "$30 per kW of installed capacity" still price $240
//                  at 8 kW: a permit and the installed capacity are not counted on the job.
//
//   npx tsx backend/test/feePerKwEachThing.test.ts
import "./_isolate";

async function main(): Promise<void> {
  const F = await import("../src/feeSchedules");
  let failures = 0;
  const check = (name: string, ok: boolean, detail = ""): void => {
    if (!ok) { failures++; console.error(`  FAIL - ${name}${detail ? ` — ${detail}` : ""}`); }
    else console.log(`  ok   - ${name}`);
  };
  const flatSchedule = { basis: "flat" as const, brackets: [] as never[] };
  const refuses = (label: string, feeUsd: number) =>
    F.parseKwRateFormula({ feeUsd, label }) === null && F.parseFeeRule({ feeUsd, label }, flatSchedule) === null;
  const priceAt = (label: string, feeUsd: number, kw: number): number | null => {
    const f = F.parseKwRateFormula({ feeUsd, label });
    return f ? F.evaluateKwRateFormula(f, kw) : null;
  };

  for (const [label, fee] of [
    ["Inverter review $30 per kW for each inverter", 30],
    ["Module review $5 per kW each module", 5],
    ["Inverter review $30 per kW for every inverter", 30],
    ["Inverter review $30 per kW, for each inverter", 30],
    ["String review $30 per kW, per string", 30],
    ["Solar program fee $0.03 per watt for each module", 0.03],
    ["Solar program fee $30 per kW every year", 30],
  ] as Array<[string, number]>) {
    check(`MUST EXCLUDE: "${label}" names a count the reader does not have`, refuses(label, fee),
      `priced ${priceAt(label, fee, 8)} at 8 kW`);
  }
  check("MUST EXCLUDE: a base plus a rate for each additional inverter refuses too",
    refuses("Permit $250 + $10 per kW for each additional inverter", 250));

  check("MUST PASS: \"$30 per kW, per permit\" prices $240 at 8 kW",
    priceAt("Solar permit $30 per kW, per permit", 30, 8) === 240, String(priceAt("Solar permit $30 per kW, per permit", 30, 8)));
  check("MUST PASS: \"$30 per kW of installed capacity\" prices $240 at 8 kW",
    priceAt("Solar permit $30 per kW of installed capacity", 30, 8) === 240, String(priceAt("Solar permit $30 per kW of installed capacity", 30, 8)));
  check("MUST PASS: a base plus a per-kW rate still prices ($250 + $10 x 8 kW = $330)",
    priceAt("Permit $250 + $10 per kW", 250, 8) === 330, String(priceAt("Permit $250 + $10 per kW", 250, 8)));

  if (failures) { console.error(`feePerKwEachThing: ${failures} check(s) failed`); process.exit(1); }
  console.log("feePerKwEachThing: all checks passed");
}

main().catch((err) => { console.error(err); process.exit(1); });
