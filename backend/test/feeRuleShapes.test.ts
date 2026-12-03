// #499 — A FEE RULE THAT WAS READ CORRECTLY IS PRICED, ON THE JOB'S OWN QUANTITIES.
//
// Research read the rule right and the sheet still showed a generic estimate, for four causes:
//   1. a formula bracket ("first $1,000 = $50, each further $1,000 = $10") could not be priced;
//   2. "per watt or a minimum, whichever is greater" was priced at the minimum;
//   3. a fixed per-permit administrative fee the document prints was left out of the charges;
//   4. a "state / local surcharge" line presumed on every permit, priced by nothing, held the total
//      open — and the priced lines were then set aside for the 1.5%-of-valuation estimate.
//
// Every rule shape is read off the bracket's own printed wording and evaluated on the job's own
// kW / watts / valuation (feeSchedules.parseFeeRule / evaluateFeeRule). Made-up agencies and
// invented amounts only, through the real research write path (researchFeeSchedule with a reader
// that "retrieves" a synthetic document) and the real quote (buildPaymentQuote).
//
//   npx tsx backend/test/feeRuleShapes.test.ts
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fee-rule-shapes-"));
  process.env.AUTOPILOT_DB_PATH = path.join(dir, "test.db");
  process.env.AUTOPILOT_LOG_FILE = "";
  process.env.SUBMISSION_SERVICE_FEE_USD = "0";
  process.env.FEE_RESEARCH = "off";
  process.env.ANTHROPIC_API_KEY = "";
  delete process.env.PERMIT_FEE_ESTIMATE_RATE;
  delete process.env.PERMIT_FEE_ESTIMATE_MIN_USD;
  delete process.env.PERMIT_FEE_ESTIMATE_MAX_USD;

  const { openDatabase } = await import("../src/db");
  const F = await import("../src/feeSchedules");
  const { createProject, getProjectDetail } = await import("../src/repository");
  const { buildPaymentQuote } = await import("../src/submissionFees");
  const { stateSurchargeRuleFor } = await import("../src/stateFeeRules");
  type Finding = import("../src/feeSchedules").FeeScheduleFinding;
  type Ledger = import("../src/feeSchedules").FeeDocumentLedger;

  const db = await openDatabase();
  let failures = 0;
  const check = (name: string, ok: boolean, detail = ""): void => {
    if (!ok) { failures++; console.error(`FAIL - ${name}${detail ? ` — ${detail}` : ""}`); }
    else console.log(`ok   - ${name}`);
  };

  // A state with NO surcharge record on file, and one researched as "none found".
  const STATE = "UT";
  const NONE_STATE = "WY";
  db.run(
    `INSERT INTO state_permit_rules (state, family, rule_key, value_json, citation, source_url, confidence, updated_at)
     VALUES (?, 'fee', 'surcharge', ?, 'Synthetic Stat. 1-2-3: no surcharge on permit fees', 'https://legislature.example.gov/1-2-3', 'seeded', ?)`,
    [NONE_STATE, JSON.stringify({ percent: 0, section: "Synthetic Stat. 1-2-3" }), new Date().toISOString()],
  );
  check("0. fixture: UT has no surcharge record, WY is researched 'none'",
    stateSurchargeRuleFor(db, STATE).status === "not_researched" && stateSurchargeRuleFor(db, NONE_STATE).status === "none");

  /** A researcher that "opens" one synthetic document into the ledger and reports the permit line
   *  plus whichever charges it names — corroborated against that document as the real one is. */
  const reading = (url: string, corpus: string, finding: Partial<Finding> & Pick<Finding, "basis" | "brackets">, reported: unknown[] = []) =>
    async (_input: unknown, options?: { ledger?: Ledger }): Promise<Finding> => {
      const ledger = options!.ledger!;
      (ledger.attempted ??= []).push(url);
      ledger.evidence.push({ url, via: "http", status: 200, kind: "pdf", bytes: corpus.length, handed: 10 });
      ledger.corpus.push(corpus);
      const f: Finding = {
        found: true, reason: "", notes: "", sourceUrl: url, sourceQuote: finding.brackets[0]?.label ?? "", sourceKind: "official",
        paymentMethod: "portal", ...finding,
      } as Finding;
      const { held } = F.corroborateAncillaryCharges(reported, f, ledger);
      F.attachAncillaryCharges(f.brackets, held);
      return f;
    };
  const research = (state: string, ahj: string, url: string, corpus: string, finding: Partial<Finding> & Pick<Finding, "basis" | "brackets">, reported: unknown[] = []) =>
    F.researchFeeSchedule(db, { state, ahj, track: "permit" }, { researcher: reading(url, corpus, finding, reported) });
  let seq = 0;
  const job = (state: string, ahj: string, kw: string, extra: Record<string, unknown> = {}) => {
    const p = createProject(db, {
      owner: `Rule Shape ${++seq}`, street: `${seq} Test Way`, city: ahj.replace(/^City of /, ""), state, zip: "84000",
      ahj, utility: "", account: "1", meter: "1", dcKw: kw, acKw: kw, ...extra,
    } as never);
    return getProjectDetail(db, p.project.id).project;
  };
  const bare = (state: string, ahj: string, acKw: number | null, snapshot: Record<string, unknown> = {}) =>
    ({ state, ahj, utility: "", systemSizeAcKw: acKw, systemSizeDcKw: acKw, parserSnapshot: snapshot }) as never;

  // ── 1. ANYTOWN: flat permit + a fixed per-permit administration fee + plan review 65% ──────────
  console.log("\n1. ANYTOWN — flat + fixed per-permit add-on + percent of the permit fee");
  const ANY_URL = "https://anytown.example.test/building-fees.pdf";
  const ANY_CORPUS = [
    "p1  City of Anytown | Building Fee Schedule",
    "p1  Solar permit | $60.00",
    "p1  Administration fee | $20.00 per permit",
    "p1  Plan review | 65% of the permit fee",
  ].join("\n");
  // Research reported the permit and the plan review — NOT the administration fee, which the
  // document prints as a fixed per-permit charge (cause 3).
  const any = await research(STATE, "City of Anytown", ANY_URL, ANY_CORPUS,
    { basis: "flat", brackets: [{ feeUsd: 60, label: "Solar permit" }] },
    [{ label: "Plan review", kind: "plan_review", percent: 65, percentOf: "of the permit fee", conditional: false, appliesTo: "" }]);
  const anyRow = any.schedule;
  const admin = anyRow?.brackets[0]?.ancillaryCharges?.find((c) => c.kind === "processing");
  check("1a. the printed fixed per-permit administration fee is HELD as a charge, cited to its printed line",
    !!admin && admin.amountUsd === 20 && !admin.conditional && /Administration fee/.test(admin.matchedLine) && admin.sourceUrl === ANY_URL,
    JSON.stringify(anyRow?.brackets[0]?.ancillaryCharges));
  const anyFee = F.feeForProject(db, bare(STATE, "City of Anytown", 7), "permit");
  check("1b. Anytown, 7 kW: $60 + $20 + $39 = $119, a TOTAL (no presumed surcharge holds it open in a state with no surcharge record)",
    anyFee?.feeUsd === 119, JSON.stringify({ fee: anyFee?.feeUsd, sub: anyFee?.pricedSubtotalUsd, open: anyFee?.unpricedItems, charges: anyFee?.charges.map((c) => [c.kind, c.amountUsd]) }));
  const anyQuote = buildPaymentQuote(db, job(STATE, "City of Anytown", "7"), "permit");
  check("1c. the quote is the schedule's $119 — never the generic $150 estimate",
    anyQuote.permitFeeUsd === 119 && anyQuote.permitFeeSource === "published_schedule", `${anyQuote.permitFeeUsd} ${anyQuote.permitFeeSource} ${anyQuote.permitFeeBasis.slice(0, 300)}`);
  // Research that DID report the administration fee holds it once, never twice.
  await research(STATE, "City of Anytown Twice", ANY_URL.replace("anytown", "anytown-twice"), ANY_CORPUS,
    { basis: "flat", brackets: [{ feeUsd: 60, label: "Solar permit" }] },
    [{ label: "Plan review", kind: "plan_review", percent: 65, percentOf: "of the permit fee", conditional: false, appliesTo: "" },
      { label: "Administration fee", kind: "processing", amountUsd: 20, conditional: false, appliesTo: "" }]);
  const twice = F.feeForProject(db, bare(STATE, "City of Anytown Twice", 7), "permit");
  check("1d. MUST-EXCLUDE: a reported AND printed administration fee is charged once ($119, not $139)",
    twice?.feeUsd === 119 && (twice?.charges.filter((c) => c.kind === "processing").length ?? 0) === 1, JSON.stringify({ fee: twice?.feeUsd, charges: twice?.charges.map((c) => [c.kind, c.label, c.amountUsd]) }));
  // A conditional fixed line ("when required") is not promoted to a charge the filing owes.
  await research(STATE, "City of Maybetown", "https://maybetown.example.test/fees.pdf",
    ["p1  Solar permit | $60.00", "p1  Administrative fee, when applicable | $20.00"].join("\n"),
    { basis: "flat", brackets: [{ feeUsd: 60, label: "Solar permit" }] },
    [{ label: "Plan review", kind: "plan_review", amountUsd: 0, conditional: false, appliesTo: "" }]);
  const maybe = F.getFeeSchedule(db, F.feeScheduleProfileKey({ state: STATE, ahj: "City of Maybetown" }, "permit"), "permit");
  check("1e. MUST-EXCLUDE: a fixed line printed with a condition is NOT held as an owed charge",
    !(maybe?.brackets[0]?.ancillaryCharges ?? []).some((c) => c.kind === "processing"), JSON.stringify(maybe?.brackets[0]?.ancillaryCharges));

  // ── 2. SAMPLEVILLE: per watt or a minimum, whichever is greater ────────────────────────────────
  console.log("\n2. SAMPLEVILLE — per watt, greater of");
  const SAMPLE_LABEL = "Solar photovoltaic permit: $0.02 per watt or $120.00, whichever is greater";
  await research(STATE, "City of Sampleville", "https://sampleville.example.test/fees.pdf",
    ["p1  City of Sampleville Fees", `p1  ${SAMPLE_LABEL}`, "p1  Plan review | $25.00"].join("\n"),
    { basis: "flat", brackets: [{ feeUsd: 120, label: SAMPLE_LABEL }] },
    [{ label: "Plan review", kind: "plan_review", amountUsd: 25, conditional: false, appliesTo: "" }]);
  const s9 = F.feeForProject(db, bare(STATE, "City of Sampleville", 9), "permit");
  check("2a. 9,000 W: $0.02 x 9,000 = $180 permit line (greater than the $120 minimum) + $25 plan review = $205",
    s9?.lines[0]?.feeUsd === 180 && s9?.feeUsd === 205, JSON.stringify({ line: s9?.lines[0]?.feeUsd, fee: s9?.feeUsd, label: s9?.lines[0]?.bracketLabel, reason: s9?.reason }));
  check("2b. the line says what it computed on (the job's own rating, in watts)",
    /9,?000 W/.test(s9?.lines[0]?.bracketLabel ?? ""), s9?.lines[0]?.bracketLabel);
  const s4 = F.feeForProject(db, bare(STATE, "City of Sampleville", 4), "permit");
  check("2c. 4,000 W: $80 is below the minimum, so the minimum $120 stands", s4?.lines[0]?.feeUsd === 120, JSON.stringify(s4?.lines[0]));
  const s0 = F.feeForProject(db, bare(STATE, "City of Sampleville", null), "permit");
  check("2d. MUST-EXCLUDE: no system size on file — the line is UNPRICED and says why, never priced at the $120 minimum",
    s0?.lines[0]?.feeUsd === null && /no system size/i.test(s0?.lines[0]?.reason ?? ""), JSON.stringify({ fee: s0?.lines[0]?.feeUsd, reason: s0?.lines[0]?.reason }));
  // The rate stored as the bracket's fee (a different reading of the same sentence) prices the same.
  await research(STATE, "City of Sampleville Rate", "https://sampleville-rate.example.test/fees.pdf",
    ["p1  City of Sampleville Fees", `p1  ${SAMPLE_LABEL}`].join("\n"),
    { basis: "system_kw", brackets: [{ feeUsd: 0.02, minKw: 0, maxKw: null, label: SAMPLE_LABEL }] });
  const sr = F.feeForProject(db, bare(STATE, "City of Sampleville Rate", 9), "permit");
  check("2e. the same rule stored with the RATE as the bracket's fee prices the same $180", sr?.lines[0]?.feeUsd === 180, JSON.stringify(sr?.lines[0]));
  // A printed figure the bracket does not carry is two readings that disagree — refused, not priced.
  await research(STATE, "City of Sampleville Odd", "https://sampleville-odd.example.test/fees.pdf",
    ["p1  City of Sampleville Fees", `p1  ${SAMPLE_LABEL}`].join("\n"),
    { basis: "flat", brackets: [{ feeUsd: 95, label: SAMPLE_LABEL }] });
  const so = F.feeForProject(db, bare(STATE, "City of Sampleville Odd", 9), "permit");
  check("2f. MUST-EXCLUDE: a stored fee that is none of the printed figures is refused (feeUsd null), never priced",
    so?.lines[0]?.feeUsd === null, JSON.stringify(so?.lines[0]));

  // ── 3. A VALUATION LADDER: first $1,000 = $50, each further $1,000 = $10 ───────────────────────
  console.log("\n3. VALUATION LADDER");
  const LADDER = "Building permit: first $1,000 of valuation = $50.00, each further $1,000 or fraction thereof = $10.00";
  for (const [ahj, basis, bracket] of [
    ["City of Laddertown", "valuation", { feeUsd: 50, minValuationUsd: 0, maxValuationUsd: null, label: LADDER }],
    ["City of Laddertown Flat", "flat", { feeUsd: 50, label: LADDER }],
  ] as const) {
    await research(STATE, ahj, `https://${ahj.toLowerCase().replace(/\W+/g, "-")}.example.test/fees.pdf`,
      ["p1  Fee Schedule", `p1  ${LADDER}`, "p1  Plan review | $0.00 (included)"].join("\n"),
      { basis, brackets: [bracket as never] },
      [{ label: "Plan review", kind: "plan_review", amountUsd: 0, conditional: false, appliesTo: "" }]);
    // jobValue $22,500 x the operator's 40% valuation formula = a $9,000 valuation.
    const r = F.feeForProject(db, bare(STATE, ahj, 7, { jobValue: "22500" }), "permit");
    check(`3. ${basis} basis: a $9,000 valuation walks the ladder: $50 + 8 x $10 = $130`,
      r?.lines[0]?.feeUsd === 130 && r?.feeUsd === 130, JSON.stringify({ fee: r?.lines[0]?.feeUsd, label: r?.lines[0]?.bracketLabel, reason: r?.lines[0]?.reason }));
    const none = F.feeForProject(db, bare(STATE, ahj, 7, {}), "permit");
    // No contract on file: the valuation is the per-watt ESTIMATE, so the walk is an estimate too.
    check(`3. ${basis} basis: a ladder walked on an estimated valuation is flagged as an estimate`,
      none?.lines[0]?.feeUsd != null && none?.valuationEstimated === true, JSON.stringify({ fee: none?.lines[0]?.feeUsd, est: none?.valuationEstimated }));
  }

  // ── 4. A PERCENT TECHNOLOGY FEE ON THE WHOLE BASE IT NAMES ─────────────────────────────────────
  console.log("\n4. PERCENT OF THE BASE IT NAMES");
  const TECH_CORPUS = [
    "p1  City of Techville Fees",
    "p1  Solar permit | $100.00",
    "p1  Plan review | 65% of the permit fee",
    "p1  Administrative fee | $20.00 per permit",
    "p1  Technology fee | 5% of total fees",
  ].join("\n");
  await research(STATE, "City of Techville", "https://techville.example.test/fees.pdf", TECH_CORPUS,
    { basis: "flat", brackets: [{ feeUsd: 100, label: "Solar permit" }] },
    [{ label: "Plan review", kind: "plan_review", percent: 65, percentOf: "of the permit fee", conditional: false, appliesTo: "" },
      { label: "Technology fee", kind: "technology", percent: 5, percentOf: "of total fees", conditional: false, appliesTo: "" }]);
  const tv = F.feeForProject(db, bare(STATE, "City of Techville", 7), "permit");
  const techCharge = tv?.charges.find((c) => c.kind === "technology");
  check("4a. 5% of TOTAL fees is taken on permit + plan review + administrative ($100 + $65 + $20 = $185 -> $9.25); total $194.25",
    techCharge?.amountUsd === 9.25 && tv?.feeUsd === 194.25, JSON.stringify({ fee: tv?.feeUsd, charges: tv?.charges.map((c) => [c.kind, c.amountUsd, c.quote.slice(-80)]) }));
  const TECH2 = TECH_CORPUS.replace("5% of total fees", "5% of the permit fee").replace("City of Techville", "City of Techburg");
  await research(STATE, "City of Techburg", "https://techburg.example.test/fees.pdf", TECH2,
    { basis: "flat", brackets: [{ feeUsd: 100, label: "Solar permit" }] },
    [{ label: "Plan review", kind: "plan_review", percent: 65, percentOf: "of the permit fee", conditional: false, appliesTo: "" },
      { label: "Technology fee", kind: "technology", percent: 5, percentOf: "of the permit fee", conditional: false, appliesTo: "" }]);
  const tb = F.feeForProject(db, bare(STATE, "City of Techburg", 7), "permit");
  check("4b. MUST-EXCLUDE: 5% of THE PERMIT FEE stays on the permit fee alone ($5.00); total $190",
    tb?.charges.find((c) => c.kind === "technology")?.amountUsd === 5 && tb?.feeUsd === 190, JSON.stringify({ fee: tb?.feeUsd, charges: tb?.charges.map((c) => [c.kind, c.amountUsd]) }));

  // ── 5. THE PRESUMED SURCHARGE AND THE FLOOR ────────────────────────────────────────────────────
  console.log("\n5. PRESUMED LINES");
  // WY is researched "none": no surcharge line, named or priced.
  await research(NONE_STATE, "City of Noneville", "https://noneville.example.test/fees.pdf", ANY_CORPUS.replace("Anytown", "Noneville"),
    { basis: "flat", brackets: [{ feeUsd: 60, label: "Solar permit" }] },
    [{ label: "Plan review", kind: "plan_review", percent: 65, percentOf: "of the permit fee", conditional: false, appliesTo: "" }]);
  const nv = F.feeForProject(db, bare(NONE_STATE, "City of Noneville", 7), "permit");
  check("5a. MUST-EXCLUDE: a state researched 'none found' gets no surcharge line, and the total resolves ($119)",
    nv?.feeUsd === 119 && !nv.charges.some((c) => /surcharge/.test(c.kind)), JSON.stringify({ fee: nv?.feeUsd, charges: nv?.charges.map((c) => [c.kind, c.amountUsd]) }));
  // A presumed PLAN REVIEW nobody priced: the priced lines are AT LEAST, never discarded for the estimate,
  // even though the estimate ($150) is higher than what priced ($80).
  await research(STATE, "City of Openville", "https://openville.example.test/fees.pdf",
    ["p1  City of Openville Fees", "p1  Solar permit | $80.00"].join("\n"),
    { basis: "flat", brackets: [{ feeUsd: 80, label: "Solar permit" }] });
  const ov = buildPaymentQuote(db, job(STATE, "City of Openville", "7"), "permit");
  check("5b. an unpriced PRESUMED line never discards the priced lines: AT LEAST $80.00, the open line named (not the $150 estimate)",
    ov.permitFeeUsd === 80 && ov.permitFeeIsFloor === true && /^AT LEAST \$80\.00/.test(ov.permitFeeBasis) && /Plan review/.test(ov.permitFeeBasis),
    `${ov.permitFeeUsd} ${ov.permitFeeSource} ${ov.permitFeeBasis.slice(0, 300)}`);
  check("5c. MUST-EXCLUDE: no surcharge line is presumed in a state with no surcharge record",
    !/surcharge"/i.test(ov.permitFeeBasis.split("not yet priced")[0] ?? ""), ov.permitFeeBasis.slice(0, 300));

  // WHERE SOMETHING SHOWS A SURCHARGE, THE PRESUMED LINE STAYS. (a) a cited state record this quote
  // cannot apply ("unmodeled": it applies to the valuation, not the permit fees).
  db.run(
    `INSERT INTO state_permit_rules (state, family, rule_key, value_json, citation, source_url, confidence, updated_at)
     VALUES ('NV', 'fee', 'surcharge', ?, 'Synthetic Stat. 4-5-6', 'https://legislature.example.gov/4-5-6', 'seeded', ?)`,
    [JSON.stringify({ percent: 1, appliesTo: "valuation", section: "Synthetic Stat. 4-5-6" }), new Date().toISOString()],
  );
  await research("NV", "City of Ruleville", "https://ruleville.example.test/fees.pdf", ANY_CORPUS.replace("Anytown", "Ruleville"),
    { basis: "flat", brackets: [{ feeUsd: 60, label: "Solar permit" }] },
    [{ label: "Plan review", kind: "plan_review", percent: 65, percentOf: "of the permit fee", conditional: false, appliesTo: "" }]);
  const rv = F.feeForProject(db, bare("NV", "City of Ruleville", 7), "permit");
  check("5d. a cited state record the quote cannot apply keeps the presumed surcharge NAMED: AT LEAST $119, plus the surcharge",
    rv?.feeUsd === null && rv?.pricedSubtotalUsd === 119 && !!rv?.unpricedItems?.includes('"State / local surcharge"') && rv?.floorOpenItemsPresumed === true,
    JSON.stringify({ fee: rv?.feeUsd, sub: rv?.pricedSubtotalUsd, open: rv?.unpricedItems, presumed: rv?.floorOpenItemsPresumed }));
  // (b) a paid receipt for the jurisdiction that printed a surcharge line. Receipts are recorded
  // through the real writer (recordPaidFeeReceipt); this scratch DB drops the OR record so the
  // receipt is the only thing showing a surcharge.
  const { recordPaidFeeReceipt } = await import("../src/feeReceipts");
  db.run("DELETE FROM state_permit_rules WHERE state = 'OR' AND family = 'fee' AND rule_key = 'surcharge'");
  await research("OR", "City of Receiptville", "https://receiptville.example.test/fees.pdf", ANY_CORPUS.replace("Anytown", "Receiptville"),
    { basis: "flat", brackets: [{ feeUsd: 60, label: "Solar permit" }] },
    [{ label: "Plan review", kind: "plan_review", percent: 65, percentOf: "of the permit fee", conditional: false, appliesTo: "" }]);
  const pre = F.feeForProject(db, bare("OR", "City of Receiptville", 7), "permit");
  check("5e. before any receipt (no state record): no surcharge presumed, a $119 total", pre?.feeUsd === 119, JSON.stringify({ fee: pre?.feeUsd, open: pre?.unpricedItems }));
  recordPaidFeeReceipt(db, {
    jurisdiction: "City of Receiptville", permitNumber: "SYN-1", receiptNumber: "R-1", discipline: "building",
    authorityAmountUsd: 125, processingFeeUsd: 0, totalPaidUsd: 125, paidAt: "2026-11-01",
    lines: [{ label: "Solar permit", feeUsd: 60, paidUsd: 60 }, { label: "Plan review", feeUsd: 39, paidUsd: 39 },
      { label: "Administration fee", feeUsd: 20, paidUsd: 20 }, { label: "Local surcharge", feeUsd: 6, paidUsd: 6 }],
  });
  const post = F.feeForProject(db, bare("OR", "City of Receiptville", 7), "permit");
  const surLine = post?.charges.find((c) => c.kind === "surcharge");
  check("5f. a paid receipt that printed a surcharge line keeps the presumed surcharge, named with why: AT LEAST $119",
    post?.feeUsd === null && post?.pricedSubtotalUsd === 119 && !!surLine && /paid receipt/.test(surLine.reason),
    JSON.stringify({ fee: post?.feeUsd, sub: post?.pricedSubtotalUsd, sur: surLine?.reason }));

  // ── 6. HARD RULE 3: a person-verified fee row is never replaced ────────────────────────────────
  console.log("\n6. PERSON-VERIFIED ROW");
  const vKey = F.feeScheduleProfileKey({ state: STATE, ahj: "City of Sampleville" }, "permit");
  F.markFeeScheduleVerified(db, vKey, "permit", "Synthetic Reviewer");
  const before = JSON.stringify(F.getFeeSchedule(db, vKey, "permit")?.brackets);
  const again = await research(STATE, "City of Sampleville", "https://sampleville.example.test/fees.pdf",
    ["p1  City of Sampleville Fees", "p1  Solar photovoltaic permit: $0.05 per watt or $300.00, whichever is greater"].join("\n"),
    { basis: "flat", brackets: [{ feeUsd: 300, label: "Solar photovoltaic permit: $0.05 per watt or $300.00, whichever is greater" }] });
  const after = F.getFeeSchedule(db, vKey, "permit");
  check("6a. MUST-EXCLUDE: research against the verified row refuses and leaves it byte-for-byte",
    again.refusedVerified === true && after?.confidence === "verified" && JSON.stringify(after?.brackets) === before, JSON.stringify({ refused: again.refusedVerified }));
  const v9 = F.feeForProject(db, bare(STATE, "City of Sampleville", 9), "permit");
  check("6b. the verified row still evaluates its own rule ($180 on 9,000 W) and nothing was written by evaluating it",
    v9?.lines[0]?.feeUsd === 180 && JSON.stringify(F.getFeeSchedule(db, vKey, "permit")?.brackets) === before, JSON.stringify(v9?.lines[0]?.feeUsd));

  db.close();
  if (failures) { console.error(`\n${failures} FAILED`); process.exit(1); }
  console.log("\nall fee rule shape checks passed");
}

main().catch((err) => { console.error(err); process.exit(1); });
