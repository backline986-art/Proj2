import type { ParserLlmExtraction } from "../../shared/src/types";
import { splitPlanPages } from "./packetApplication";

// THE PV OUTPUT OVERCURRENT DEVICE, BY INTERCONNECTION METHOD (#415).
//
// The `pvBreaker` field means "the PV output circuit's overcurrent device", not "a backfed breaker".
// Which device that is depends on how the system connects:
//   - LOAD SIDE (705.12, a backfed breaker): the breaker the PV output lands on in the panel
//     ("(N) 30A/2P PV BREAKER"). The 120% busbar screen measures it.
//   - SUPPLY-SIDE (line-side) TAP (705.11) or a FEEDER TAP: there is no backfed breaker. The OCPD is
//     the FUSES in the PV disconnect ("60A FUSIBLE DISCONNECT WITH (2) 40A FUSES"), and the busbar
//     screen does not apply.
// 12-job intake re-run, 2026-12-02: the reader saw the fuse on a tap, called it "inferred", it was
// withheld, and QC then blocked on a missing "backfed PV breaker" citing the 120% rule (8 of 12 jobs
// blocked; 5 of the 6 withheld were taps).
//
// ONE CLASSIFIER, the vocabulary codeReviewRules has always used for supply side (it imports it from
// here), plus the feeder tap. A FEEDER TAP is a load-side connection in the code's sense, but it lands
// on feeder conductors, not on a busbar: it is a tap, never busbar backfeed.
//
// THE READ IS A STATEMENT, NOT A GUESS. A value is taken only where the sheets print it against its
// own label, and only when ONE distinct value is printed; two different values are a question for a
// person (nothing is read). A BRANCH breaker inside a combiner (an Enphase-style combiner's 20 A
// branches, often labelled "PV BREAKERS" too) is never the PV output breaker: a line that names a
// combiner or a branch is not read. A module datasheet's "series fuse rating" and DC string fuses are
// not the AC output OCPD. Nothing here reaches an LLM (it runs on the model's RESPONSE and on QC's own
// copy of the sheet text) and nothing is logged.

export type InterconnectionKind = "supply-side" | "feeder-tap" | "load-side" | "ambiguous" | "unknown";

/** Supply-side / line-side wording — codeReviewRules' saysSupplySide, shared so the two cannot drift. */
export const SUPPLY_SIDE_WORDS = /supply.?side|supply breaker|line.?side|705\.11|ahead of (?:the )?main|feed.?thr(?:u|ough) lug|service.entrance tap/i;
/** A tap on feeder conductors: a tap, not busbar backfeed. */
export const FEEDER_TAP_WORDS = /\bfeeder[-\s]*tap|\btap(?:ped)?\s+(?:on|onto|into|to|of)\s+(?:the\s+)?(?:[a-z()]+\s+)?feeders?\b/i;
const LOAD_SIDE_WORDS = /load.?side|back.?fed|back.?feed|705\.12/i;

/** How the recorded interconnection method connects. A feeder tap that also says "load side" is still a
 *  feeder tap (it is load side in the code's sense); supply side AND load side together is ambiguous. */
export function interconnectionKind(text: unknown): InterconnectionKind {
  const t = String(text ?? "");
  if (!t.trim()) return "unknown";
  const supply = SUPPLY_SIDE_WORDS.test(t);
  const feeder = FEEDER_TAP_WORDS.test(t);
  const load = LOAD_SIDE_WORDS.test(t);
  if (supply && (load || feeder)) return "ambiguous";
  if (supply) return "supply-side";
  if (feeder) return "feeder-tap";
  if (load || /breaker|bus/i.test(t)) return "load-side";
  return "unknown";
}

/** A tap (supply side or feeder): the OCPD is the disconnect's fuses and no busbar screen applies. */
export const isTapInterconnection = (kind: InterconnectionKind): boolean => kind === "supply-side" || kind === "feeder-tap";

/**
 * INTAKE (#579): readings of the interconnection method that AGREE are not a conflict.
 *
 * A one-line that says "SUPPLY SIDE CONNECTION" on one callout and "LINE SIDE TAP" on another names one
 * method twice. The reader listed the two wordings as a `conflicting` low-confidence read, the intake
 * withheld the field (payloadFromExtraction), the job had no interconnection method, and every
 * supply-side check went quiet, the supply-side disconnect's service-equipment rating among them
 * (accuracy re-score, 2026-12-04: a check that caught an agency's ask on 12-02 no longer fired).
 *
 * "Are these the same method?" is answered by the ONE classifier, interconnectionKind, on each
 * reading's VALUE (never its excerpt: a 2017 "705.12(A)" citation beside a line-side tap would read as
 * load side). The low-confidence flag is cleared only when ALL of these hold:
 *   - every uncertainty row the reader gave the field is `conflicting` (an unreadable, guessed or
 *     inferred value stays withheld whatever its readings say);
 *   - the reader listed the disagreement: a conflicts entry for the field, each with two or more
 *     readings (a bare "conflicting" with nothing to compare stays withheld);
 *   - the field's value and every listed reading classify as SUPPLY SIDE (supply against load, an
 *     ambiguous or an unclassifiable reading stays withheld).
 * SUPPLY SIDE ONLY (review of PR #592): "supply side" and "line side" are one method, the #579 case.
 * Load-side readings are NOT cleared, because interconnectionKind puts every "breaker"/"bus" wording and
 * every load-side tap in one bucket: a load-side tap against a backfed breaker (or a main breaker against
 * a bus) changes the 120% busbar screen and which device is the PV OCPD, so it is a real disagreement for
 * a person. A feeder tap is not cleared either (it is not the #579 case).
 * The model's own value is kept, its agreeing conflict entries are dropped, and a resolution records
 * the readings, and the reader's own notes on them, so a person sees why it was saved and what the
 * reader remarked.
 */
export function supplementAgreeingInterconnection(result: ParserLlmExtraction): ParserLlmExtraction {
  const field = "interco";
  const value = result.fields?.[field]?.value;
  if (value == null || !String(value).trim()) return result;
  if (!(result.lowConfidenceFields ?? []).includes(field)) return result;
  const rows = (result.uncertainties ?? []).filter((u) => u?.field === field);
  if (!rows.length || !rows.every((u) => u.kind === "conflicting")) return result;
  const conflicts = (result.conflicts ?? []).filter((c) => c?.field === field);
  if (!conflicts.length || conflicts.some((c) => (c.readings ?? []).length < 2)) return result;
  const readings = conflicts.flatMap((c) => c.readings ?? []);
  const kind = interconnectionKind(value);
  if (kind !== "supply-side") return result;
  if (!readings.every((r) => interconnectionKind(r?.value) === kind)) return result;
  const said = [...new Set(readings.map((r) => String(r.value).trim()))].map((v) => `"${v}"`).join(", ");
  const notes = [...new Set(conflicts.map((c) => String(c.note ?? "").trim()).filter(Boolean))];
  const noted = notes.length ? ` The reader noted: ${notes.join(" ")}` : "";
  const out: ParserLlmExtraction = {
    ...result,
    lowConfidenceFields: (result.lowConfidenceFields ?? []).filter((f) => f !== field),
    conflicts: (result.conflicts ?? []).filter((c) => c?.field !== field),
    resolutions: [...(result.resolutions ?? []), {
      field, value: String(value),
      how: `The plan set's readings of the interconnection method (${said}) all name the same ${kind} connection: one method in different words, not a conflict.${noted}`,
    }],
  };
  if (result.uncertainties) out.uncertainties = result.uncertainties.filter((u) => u?.field !== field);
  return out;
}

export interface PvOcpdReading {
  amps: number;
  device: "fuse" | "breaker";
  page: number | null;
  /** The line it was read from, at most 100 characters. */
  excerpt: string;
}

const AMPS = String.raw`(\d{2,3})\s*A(?:MPS?)?\b`;
// "30A/2P", "30A 2P", "30A-2P", "30 A, 2-POLE": the pole count between a breaker's amps and its label.
const POLES = String.raw`(?:\s*[,/-]?\s*[1-3]\s*-?\s*P(?:OLE)?\b)?`;
// "(N)", "NEW", "(E)": a callout marker between the rating and the label.
const MARK = String.raw`(?:\s*(?:\(N\)|\(E\)|NEW|EXISTING))?`;
const BREAKER_LABEL = String.raw`(?:(?:PV|SOLAR|PHOTOVOLTAIC)\s+(?:BACK\s*-?\s*FE(?:E|)D(?:ING)?\s+)?(?:OUTPUT\s+)?(?:BREAKER|OCPD|CIRCUIT\s+BREAKER)|BACK\s*-?\s*FE(?:E|)D(?:ING)?\s+(?:PV\s+|SOLAR\s+)?(?:BREAKER|OCPD))`;
// A rating printed right after ANOTHER label ("MAIN BREAKER 200A PV BREAKER 35A") is that label's.
const NOT_AFTER_LABEL = String.raw`(?<![\d.])(?<!\b(?:BREAKER|OCPD|RATING|BUS|BUSBAR|MAIN|PANEL|SERVICE)\s*[:=]?\s*)`;
const BREAKER_BEFORE = new RegExp(String.raw`${NOT_AFTER_LABEL}${AMPS}${POLES}${MARK}\s*${BREAKER_LABEL}`, "gi");
const BREAKER_AFTER = new RegExp(String.raw`${BREAKER_LABEL}\s*(?:\([A-Z]+\))?\s*(?:RATING|SIZE)?\s*[:=]?\s*(?:\(N\)\s*)?${AMPS}`, "gi");
// "(2) 40A FUSES", "40 A CLASS R FUSES", "FUSED AT 40A", "FUSES: 40A", "FUSE SIZE 40 A".
const FUSE_BEFORE = new RegExp(String.raw`${NOT_AFTER_LABEL}${AMPS}\s*(?:(?:CLASS\s+[A-Z0-9]{1,3}|RK-?[15]|TIME[-\s]DELAY|DUAL[-\s]ELEMENT|CURRENT[-\s]LIMITING)\s+)*FUSES?\b`, "gi");
const FUSE_AFTER = new RegExp(String.raw`\bFUSE(?:S|D)?\s*(?:AT|@|RATING|SIZE)?\s*[:=]?\s*${AMPS}`, "gi");
/** A fuse is the PV output OCPD only where its line names the disconnect (or the PV output / the tap). */
const FUSE_CONTEXT = /\bDISCONNECT|\bSAFETY\s+SWITCH|\bFUSIBLE\b|\bFUSED\s+DISC|\b(?:PV|SOLAR)\s+(?:AC\s+)?(?:OUTPUT|OCPD)|\bTAP\b/i;
/** Not the AC output OCPD: a module's series fuse, a DC / string fuse, a battery's. */
const FUSE_NOT_OUTPUT = /\bSERIES\s+FUSE|\bMAX(?:IMUM|\.)?\s+(?:SERIES\s+)?FUSE|\bDC\b|\bSTRINGS?\b|\bBATTER(?:Y|IES)\b|\bESS\b/i;
/** A fused disconnect that names ANOTHER OWNER is that owner's, wherever the words sit on the line
 *  (Helm's review of #469: "MAIN SERVICE DISCONNECT WITH 200A FUSES", "UTILITY DISCONNECT 100A FUSES",
 *  "(E) GENERATOR DISCONNECT 100A FUSES" were read as the PV output device). */
const FUSE_OTHER_OWNER = /\b(?:MAIN|SERVICE|UTILITY|GENERATOR|GEN|BACK-?UP|GATEWAY|LOADS?|SUB-?PANEL|METER|TRANSFER|ATS|HVAC|CONDENSER|PUMP|WELL|EVSE|EV|CHARGER|SPA|HOT\s+TUB|SHOP|BARN|GARAGE|ADU)\b/i;
/** A combiner's branch breakers are never the PV output breaker. */
const BREAKER_NOT_OUTPUT = /\bCOMBINER\b|\bBRANCH(?:ES)?\b|\bBATTER(?:Y|IES)\b|\bESS\b/i;

/** Words that describe a disconnect or where a tap lands, never who owns it. */
const PROPERTY_NOT_OWNER = /\bSERVICE[-\s]+(?:ENTRANCE[-\s]+)?RATED\b|\bSUITABLE\s+(?:FOR\s+)?(?:USE\s+)?(?:AS\s+)?SERVICE\s+EQUIPMENT\b|\b(?:AHEAD|(?:ON\s+(?:THE\s+)?)?(?:LINE|SUPPLY)[-\s]+SIDE)\s+OF\s+(?:THE\s+)?(?:\(E\)\s*)?(?:MAIN|SERVICE)(?:\s+(?:SERVICE\s+)?(?:BREAKER|DISCONNECT|OCPD|PANEL|SWITCH))?\b|\bUTILITY[-\s]+(?:REQUIRED|ACCESSIBLE|APPROVED)\b/gi;
/** A disconnect that names the PV / solar system as its own. */
const PV_OWN_DISCONNECT = /\b(?:PV|SOLAR|PHOTOVOLTAIC)\s+(?:SYSTEM\s+)?(?:AC\s+)?(?:FUSED\s+|FUSIBLE\s+)?(?:DISCONNECT|SAFETY\s+SWITCH)\b/i;

function readAll(planText: string, device: "fuse" | "breaker"): PvOcpdReading[] {
  const out: PvOcpdReading[] = [];
  for (const page of splitPlanPages(String(planText ?? ""))) {
    // One callout at a time: a line, a schedule cell run, or a sentence (electricalSizing's segments).
    for (const line of page.raw.split(/[\n;]|\.(?=\s|$)/)) {
      const t = line.replace(/\s+/g, " ").trim();
      if (!t) continue;
      const patterns = device === "fuse" ? [FUSE_BEFORE, FUSE_AFTER] : [BREAKER_BEFORE, BREAKER_AFTER];
      for (const re of patterns) {
        for (const m of t.matchAll(re)) {
          const amps = Number(m[1]);
          if (!(amps >= 10 && amps <= 400)) continue;
          const at = m.index!;
          const end = at + m[0].length;
          // WHOSE DEVICE IS IT? Judged on the match's OWN callout, not the whole line: sheet text often
          // arrives flattened (a page as one line), where "...AHEAD OF MAIN DISCONNECT (N) 60A FUSIBLE AC
          // DISCONNECT WITH (2) 40A FUSES" must still read the PV disconnect's fuses. The callout runs
          // from the nearest marker ("(N)", "(E)", "NEW", a sentence or cell break) before the rating, up
          // to 80 characters, to 30 characters past it.
          const back = t.slice(Math.max(0, at - 80), at);
          const marks = [...back.matchAll(/\(N\)|\(E\)|\bNEW\b|[,:|]\s*(?=\(N\)|\(E\)|NEW\b)/gi)];
          const from = marks.length ? Math.max(0, at - 80) + marks[marks.length - 1].index! : Math.max(0, at - 80);
          // The tail stops at the next callout's marker: its words are not this device's.
          const tail = t.slice(end, end + 30);
          const nextMark = tail.search(/\(N\)|\(E\)|\bNEW\b/i);
          const callout = t.slice(from, end) + (nextMark >= 0 ? tail.slice(0, nextMark) : tail);
          // A PROPERTY OR A LOCATION IS NOT AN OWNER (Helm's re-review of #469): "SERVICE RATED",
          // "SUITABLE FOR USE AS SERVICE EQUIPMENT", "AHEAD OF THE MAIN BREAKER", "LINE SIDE OF MAIN",
          // "UTILITY-REQUIRED" describe the PV disconnect or where the tap lands. And a disconnect that
          // names PV / SOLAR as its own, before the rating, is the PV disconnect whatever else it says.
          const ownerWords = callout.replace(PROPERTY_NOT_OWNER, " ");
          // The PV override holds only when the PV-named disconnect is the device NEAREST the rating: no
          // other owner's word, and no "non-fused" (a non-fused switch has no fuses), between its name and
          // the rating (Helm's re-review: "SOLAR AC DISCONNECT 60A NON-FUSIBLE, MAIN SERVICE DISCONNECT
          // 200A FUSES" is the service's 200 A).
          const head = t.slice(from, at);
          const pvNames = [...head.matchAll(new RegExp(PV_OWN_DISCONNECT.source, "gi"))];
          const lastPv = pvNames[pvNames.length - 1];
          const between = lastPv ? head.slice(lastPv.index! + lastPv[0].length) : "";
          const ownPv = Boolean(lastPv) && !FUSE_OTHER_OWNER.test(between.replace(PROPERTY_NOT_OWNER, " ")) && !/\bNON-?FUS(?:ED|IBLE)\b|\bUN-?FUSED\b/i.test(between);
          if (device === "fuse" && (!FUSE_CONTEXT.test(callout) || FUSE_NOT_OUTPUT.test(callout) || (!ownPv && FUSE_OTHER_OWNER.test(ownerWords)))) continue;
          if (device === "breaker" && BREAKER_NOT_OUTPUT.test(callout)) continue;
          // A COUNTED RUN OF BREAKERS IS NOT ONE BREAKER: "(3) 20A/2P PV BREAKERS FOR MICROINVERTER
          // CIRCUITS" are branch breakers, and "(2) 30A/2P PV BREAKERS" put 60 A on the bus — one rating
          // read from either is wrong. A quantity above one, or a plural label, reads nothing. ("(2) 40A
          // FUSES" is one two-pole fuse set, so fuses are exempt.)
          if (device === "breaker") {
            const qty = /(?:\(\s*(\d{1,2})\s*\)|\b(\d{1,2})\s*X)\s*(?:\(N\)\s*|NEW\s+)?$/i.exec(t.slice(Math.max(0, at - 12), at));
            if (qty && Number(qty[1] ?? qty[2]) > 1) continue;
            if (/^S\b/i.test(t.slice(end))) continue;
          }
          // THE EXISTING SYSTEM'S DEVICE IS NOT THE NEW SYSTEM'S: a rating marked (E) / EXISTING, or
          // "TO REMAIN", belongs to what is already there.
          const pre = t.slice(Math.max(0, at - 30), at);
          const lastExisting = Math.max(pre.lastIndexOf("(E)"), pre.search(/\bEXISTING\b(?!.*\bEXISTING\b)/i));
          const lastNew = Math.max(pre.lastIndexOf("(N)"), pre.search(/\bNEW\b(?!.*\bNEW\b)/i));
          if (lastExisting > lastNew || /\(E\)|\bEXISTING\b/i.test(m[0]) || /^.{0,40}?(?:TO\s+REMAIN|\bEXISTING\b)/i.test(t.slice(end))) continue;
          const cut = Math.max(0, at - 40);
          out.push({ amps, device, page: page.page, excerpt: t.slice(cut, cut + 100) });
        }
      }
    }
  }
  return out;
}

/** The ONE distinct value among the readings, or null (none, or a disagreement for a person). */
function single(readings: PvOcpdReading[]): PvOcpdReading | null {
  return readings.length && new Set(readings.map((r) => r.amps)).size === 1 ? readings[0] : null;
}

/**
 * The PV output overcurrent device the plan set STATES, for this interconnection method:
 *   - a tap (supply side / feeder): the PV disconnect's fuses, or a labelled PV breaker (a tap may land
 *     on a breaker enclosure). A fuse value and a breaker value that differ disagree: nothing is read;
 *   - load side, ambiguous or unknown: a labelled PV / backfed breaker only. A fuse is never read as a
 *     load-side backfed breaker.
 * Null when nothing is stated or two different values are.
 */
export function readPvOutputOcpd(planText: string, kind: InterconnectionKind): PvOcpdReading | null {
  if (!String(planText ?? "").trim()) return null;
  const breakers = readAll(planText, "breaker");
  return single(isTapInterconnection(kind) ? [...readAll(planText, "fuse"), ...breakers] : breakers);
}

/** Every amp value the sheets state as the PV output OCPD for this method (electricalSizing's
 *  "documentStated" test): fuses on a tap, labelled PV / backfed breakers everywhere. */
export function statedPvOcpdAmps(planText: string, kind: InterconnectionKind): number[] {
  const breakers = readAll(planText, "breaker").map((r) => r.amps);
  return isTapInterconnection(kind) ? [...readAll(planText, "fuse").map((r) => r.amps), ...breakers] : breakers;
}

const ampsOf = (value: unknown): number | null => {
  const nums = String(value ?? "").match(/\d+(?:\.\d+)?/g);
  return nums && nums.length === 1 ? Number(nums[0]) : null;
};

/** What the field is called for this method — the words QC and the intake resolution use. */
export function pvOcpdDescription(kind: InterconnectionKind): string {
  if (kind === "supply-side") return "the fuses in the PV disconnect on this supply-side (line-side) tap";
  if (kind === "feeder-tap") return "the fuses in the PV disconnect on this feeder tap";
  return "the PV breaker the inverter output backfeeds";
}

/**
 * INTAKE: fill pvBreaker from the plan set's own statement when the model read left it empty, or
 * clear the model's low-confidence flag when the sheets state exactly the value it read (a tap's fuse
 * rating IS the output OCPD — stated, not inferred). A value the model read confidently is never
 * touched; a stated value that DIFFERS from a low-confidence read is kept beside it as a structured
 * conflict for the reviewer, never swapped in.
 */
export function supplementPvOutputOcpd(result: ParserLlmExtraction, planText: string): ParserLlmExtraction {
  const kind = interconnectionKind(result.fields.interco?.value);
  const read = readPvOutputOcpd(planText, kind);
  if (!read) return result;
  const prior = result.fields.pvBreaker;
  const priorValue = prior?.value != null ? String(prior.value).trim() : "";
  const low = (result.lowConfidenceFields ?? []).includes("pvBreaker");
  if (priorValue && !low) return result;
  const what = read.device === "fuse" ? `${read.amps} A fuses in the PV disconnect` : `${read.amps} A PV breaker`;
  const sheet = read.page != null ? `Page ${read.page} (PV output OCPD)` : "PV output OCPD";
  const evidence = { source: "plan_set" as const, sheet, excerpt: read.excerpt };
  const resolutions = [...(result.resolutions ?? [])];
  if (priorValue && ampsOf(priorValue) !== read.amps) {
    const conflicts = [...(result.conflicts ?? []), {
      field: "pvBreaker",
      note: `The plan set states the PV output overcurrent device as ${what}; the text read gave a different, low-confidence value.`,
      readings: [
        { value: `${read.amps}A`, source: "plan_set" as const, sheet, excerpt: read.excerpt },
        { value: priorValue, source: prior?.evidence?.source ?? "plan_set", sheet: prior?.evidence?.sheet, excerpt: prior?.evidence?.excerpt },
      ],
    }];
    return { ...result, conflicts };
  }
  resolutions.push({ field: "pvBreaker", value: `${read.amps}A`, how: `PV output overcurrent device stated on the plan set: ${what}${isTapInterconnection(kind) ? ` (${kind === "feeder-tap" ? "feeder" : "supply-side"} tap: the disconnect's fuses are the OCPD; there is no backfed breaker)` : ""}` });
  const out: ParserLlmExtraction = {
    ...result,
    fields: { ...result.fields, pvBreaker: { value: `${read.amps}A`, confidence: 0.95, evidence } },
    lowConfidenceFields: (result.lowConfidenceFields ?? []).filter((f) => f !== "pvBreaker"),
    resolutions,
  };
  if (result.uncertainties) out.uncertainties = result.uncertainties.filter((u) => u.field !== "pvBreaker");
  return out;
}
