import type { ExistingSystemInfo, IssuerTrackKey, ParserPayload, ProjectRecord, ProjectStatus, TrackIssuerOverrides } from "../../shared/src/types";
import { nowIso } from "./time";
import { firstEmail } from "../../shared/src/emailAddress";
import { isBillHolderName } from "./accountHolders";
import { isPlaceholderBatteryModel } from "../../shared/src/batteryControls";
import { PARSE_REVIEW_KEY, parseReviewSummaryLines, sanitizeParseReview } from "./parseReview";
import { LEGACY_OUTPUT_AMPS_KEY, withOutputAmpsKeys } from "../../shared/src/outputAmps";

/** THE OPERATOR'S PER-TRACK ISSUER, as it is stored: flat parser-snapshot keys, written by
 *  PUT /api/projects/:id exactly like permitPathOverride / structureTypeOverride (updateProject merges
 *  them into parser_json), so no new column and no new route. "" clears one. Read back only through
 *  trackIssuersFromSnapshot (mapProject / normalizeProject) and permitProcess.trackIssuer. */
export const TRACK_ISSUER_SNAPSHOT_KEYS: Record<IssuerTrackKey, string> = {
  building: "trackIssuerBuilding",
  electrical: "trackIssuerElectrical",
  combo: "trackIssuerCombo",
  mpu: "trackIssuerMpu",
};

/** The operator's per-track issuers on file, or undefined when none is set (so a record without one
 *  carries no key at all — nothing about such a project changes shape). */
export function trackIssuersFromSnapshot(snapshot: ParserPayload | null | undefined): TrackIssuerOverrides | undefined {
  if (!snapshot || typeof snapshot !== "object") return undefined;
  const out: TrackIssuerOverrides = {};
  for (const [track, key] of Object.entries(TRACK_ISSUER_SNAPSHOT_KEYS) as Array<[IssuerTrackKey, string]>) {
    const raw = (snapshot as Record<string, unknown>)[key];
    const value = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
    if (value) out[track] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

function str(payload: ParserPayload, key: string): string {
  const value = payload[key];
  return typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
}

function num(payload: ParserPayload, key: string): number | null {
  const raw = str(payload, key).replace(/[^0-9.-]/g, "");
  if (!raw) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
}

function first(payload: ParserPayload, keys: string[]): string {
  for (const key of keys) {
    const value = str(payload, key);
    // The bill's holder stands in for the homeowner only when it IS a holder: never the utility's
    // website or its own name off the bill (#28, "Pnm.Com"). An empty name gets asked for.
    if (value && (key !== "ubAccountHolder" || isBillHolderName(value, str(payload, "utility")))) return value;
  }
  return "";
}

// THE SERVICE'S PHASE AND VOLTAGE, BY THE PARSER'S OWN KEYS (#689 3a). The parser emits
// `servicePhase` / `serviceVoltage` (llm.ts's field list); the worksheets read `phase` / `voltage`, the
// names older fixtures and hand-entered snapshots carry, so "Service phase/voltage" printed [verify]
// on every parsed job. The parser's key first, the legacy key as the fallback; "" when neither is set.
// The raw text, unconverted: a reader that needs a number normalises it (iowaPvWorksheet.serviceVoltageOf).
export function serviceFieldText(payload: ParserPayload, field: "phase" | "voltage"): string {
  return field === "phase"
    ? str(payload, "servicePhase") || str(payload, "phase")
    : str(payload, "serviceVoltage") || str(payload, "voltage");
}

function addressFrom(payload: ParserPayload): string {
  const street = str(payload, "street");
  const city = str(payload, "city");
  const state = str(payload, "state");
  const zip = str(payload, "zip");
  const tail = [city, state, zip].filter(Boolean).join(", ").replace(", ", city && state ? ", " : " ");
  return [street, tail].filter(Boolean).join(", ");
}

function confidenceSummary(payload: ParserPayload): string {
  const flags = payload.reviewFlags;
  const priorities = payload.utilityPriorityFlags;
  const lines: string[] = [];
  // THE PARSE'S OWN REVIEW RECORD (parseReview.ts): what every intake door saves of what it did not
  // settle. Without it a save from any door read "completed without explicit review flags" —
  // the Parser page never sent its flags, and the unattended doors had nowhere to put theirs.
  const review = sanitizeParseReview(payload[PARSE_REVIEW_KEY], payload);
  const flagCount = Array.isArray(flags) && flags.length ? flags.length : review?.flags.length ?? 0;
  if (flagCount) lines.push(`${flagCount} parser review flag(s)`);
  lines.push(...parseReviewSummaryLines(review, payload));
  if (Array.isArray(priorities) && priorities.length) lines.push(`${priorities.length} utility/electrical priority flag(s)`);
  const readiness = str(payload, "packetReadinessText");
  if (/MISSING/i.test(readiness)) lines.push("packet readiness has missing items");
  return lines.join("; ") || "parser completed without explicit review flags";
}

/** The snapshot with its parse-review record validated (it arrives posted by the Parser page) —
 *  or without the key when there is nothing in it. */
function withParseReview(snapshot: ParserPayload, payload: ParserPayload): ParserPayload {
  if (!(PARSE_REVIEW_KEY in snapshot)) return snapshot;
  const review = sanitizeParseReview(payload[PARSE_REVIEW_KEY], payload);
  const { [PARSE_REVIEW_KEY]: _posted, ...rest } = snapshot;
  return review ? { ...rest, [PARSE_REVIEW_KEY]: review } : rest;
}

// Canonical keys that canonicalizeSnapshot fills FROM A DIFFERENT parser field (first non-empty
// source wins). Kept as one table because two places must agree on it: the derivation here, and
// updateProject's re-derivation on edit (staleDerivedKeys below). Identity copies (moduleModel,
// batteryModel, serviceType…) have no separate source, so an edit can't leave them stale.
export const CANONICAL_ALIAS_SOURCES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["homeownerPhone", ["ownerPhone"]],
  ["moduleManufacturer", ["moduleMake"]],
  ["moduleWatts", ["moduleWattage"]],
  ["moduleQuantity", ["moduleQty"]],
  ["inverterManufacturer", ["invMake", "pvMicroMake"]],
  ["inverterModel", ["invModel", "pvMicroModel"]],
  ["inverterQuantity", ["invQty", "pvMicroQty"]],
  ["batteryManufacturer", ["batteryMake"]],
  ["batteryQuantity", ["batteryQty"]],
  ["essKwh", ["batteryCapacityKwh"]],
  ["mainServiceRating", ["busRating", "mainBreaker"]],
];

// A FALLBACK NEVER REACHES PAST A READING THAT WAS READ AND WITHHELD (#445). At an unattended door a
// low-confidence reading is kept off the project and listed in the snapshot's own parse-review record
// (`saved: false`, parseReview.ts). The table above then filled the empty key from a DIFFERENT field
// with no flag: a sheet reading "NEW 150A PANEL WITH 125A MAIN BREAKER", service rating read as 125 A
// and withheld, saved 150 A (the bus) as an ordinary intake read while the review item still offered
// 125 A (5 of 103 stored reads; 4 held a different number than the reader's own). So the walk down a
// row stops at the first link whose reading was withheld and has no value on file: the key's own
// reading, or a source above the one that would have filled it (bus rating read and withheld, main
// breaker saved: the lower source is not the answer either, it would flip the moment a person
// confirms the bus). The key stays blank until a person gives it a value. A field that was never
// read at all is not in the record, so its fallback applies exactly as before. The Parser page posts
// its values `saved: true` (a person saw them), so nothing changes at that door.

/** The field ids the snapshot's parse-review record lists as READ BUT NOT SAVED. Read from the raw
 *  record on purpose (it may be a posted one): anything that is not a row with a field id is ignored. */
export function withheldReadingFields(snapshot: ParserPayload | null | undefined): Set<string> {
  const out = new Set<string>();
  const review = snapshot ? snapshot[PARSE_REVIEW_KEY] : null;
  const rows = review && typeof review === "object" && !Array.isArray(review) ? (review as { uncertain?: unknown }).uncertain : null;
  if (!Array.isArray(rows)) return out;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const { field, saved } = row as { field?: unknown; saved?: unknown };
    if (typeof field === "string" && field && saved !== true) out.add(field);
  }
  return out;
}

/** What one row of the table derives for `key` from the OTHER evidence in `snapshot`: the value and
 *  the field it came from; `blockedBy` when the walk met a withheld reading first (nothing is
 *  derived); null when no source holds a value. THE ONE ANSWER every reader of the table takes
 *  (the fill, the stale-echo test, the diverged report, the "derived from" mark). */
type AliasDerivation = { value: string; from: string } | { blockedBy: string } | null;
function aliasDerivation(snapshot: ParserPayload, key: string, sources: readonly string[], withheld: ReadonlySet<string>): AliasDerivation {
  if (withheld.has(key)) return { blockedBy: key };
  for (const source of sources) {
    const value = first(snapshot, [source]);
    if (value) return { value, from: source };
    if (withheld.has(source)) return { blockedBy: source };
  }
  return null;
}
const derivedValue = (d: AliasDerivation): string | null => (d && "value" in d ? d.value : null);

/**
 * ANY VALUE THE TABLE WROTE IS MARKED "derived from <field>" (#445): each canonical key whose stored
 * value is exactly its derivation, with the source field it came from. The same echo test the edit
 * doors use (staleDerivedKeys), so the mark and the behaviour cannot disagree: a key marked derived
 * is one an edit to its source moves. fieldHistory.ts writes the mark on the field's history row.
 */
export function derivedAliasSources(snapshot: ParserPayload): Map<string, string> {
  const out = new Map<string, string>();
  const withheld = withheldReadingFields(snapshot);
  for (const [key, sources] of CANONICAL_ALIAS_SOURCES) {
    const derived = aliasDerivation(snapshot, key, sources, withheld);
    if (derived && "value" in derived && str(snapshot, key) === derived.value) out.set(key, derived.from);
  }
  return out;
}

// A DERIVED ALIAS IS AN ECHO OF ITS EVIDENCE, NOT A FACT OF ITS OWN (#225). canonicalizeSnapshot
// never clobbers a present key, so once `inverterModel` is stored it outlives an edit to `invModel`:
// a design corrected from Enphase micros to a Sunny Boy string inverter kept the micro alias, and
// readers that join both fields (codeReviewRules.isMlpeDesign) kept softening its rapid-shutdown
// blocker. Returns the keys of `snapshot` whose stored value is exactly what canonicalization would
// derive from the OTHER evidence in it — those carry no information beyond their sources and must be
// dropped before an edit is merged, so they are re-derived from the merged evidence. A stored value
// that differs from its derivation was provided on its own (the parser emitted the canonical name,
// or an operator set it) and is kept. pvArrays is the same shape: built from moduleQty/moduleModel/
// tilt/azimuth when absent, so a stored copy equal to that build is an echo too.
export function staleDerivedKeys(snapshot: ParserPayload): string[] {
  const out: string[] = [];
  const has = (key: string): boolean => snapshot[key] !== undefined && snapshot[key] !== null && snapshot[key] !== "";
  // A key the table could NOT have written (a withheld reading stops its walk, #445) is never an
  // echo: a value stored there was given on its own (a person's answer to the withheld reading), and
  // dropping it would lose it, because nothing re-derives it.
  const withheld = withheldReadingFields(snapshot);
  for (const [key, sources] of CANONICAL_ALIAS_SOURCES) {
    const derived = aliasDerivation(snapshot, key, sources, withheld);
    if (derived && "blockedBy" in derived) continue;
    if (has(key) && str(snapshot, key) === (derivedValue(derived) ?? "")) out.push(key);
  }
  if (Array.isArray(snapshot["pvArrays"])) {
    const { pvArrays: stored, ...rest } = snapshot;
    const rebuilt = canonicalizeSnapshot(rest as ParserPayload)["pvArrays"];
    if (rebuilt !== undefined && JSON.stringify(rebuilt) === JSON.stringify(stored)) out.push("pvArrays");
  }
  return out;
}

// THE ONE WAY AN EDIT LANDS ON A STORED SNAPSHOT (#225, #238). Every edit door (updateProject, the
// human-review queue's applyVerifiedField) goes through here, so a door can't forget the re-derivation:
// the derived flags (hasExistingSystem/hasBattery) and every alias that merely echoes its source
// (staleDerivedKeys, judged on the snapshot BEFORE the edit) are dropped, then the edit is merged on
// top. The caller canonicalizes the result (directly, or via normalizeProject), which re-derives what
// was dropped from the merged evidence. What the edit itself carries always wins — a human-verified
// value is evidence, never something a derivation overwrites — and an alias stored on its own
// (differs from its source) is kept.
export function mergeEditOverSnapshot(snapshot: ParserPayload, edit: ParserPayload): ParserPayload {
  // An edit under the inverter output current's OLD key (a stale page, an old client) is an edit of
  // the amps key (#424, shared/outputAmps): moved before the merge so it overrides the stored value.
  edit = withOutputAmpsKeys(edit);
  const kept: Record<string, unknown> = { ...snapshot };
  // An edit OF the amps key (a cleared box too) is the answer: a stored old name must not come back
  // under the amps key at the save's move.
  for (const [key, legacy] of Object.entries(LEGACY_OUTPUT_AMPS_KEY)) if (key in edit) delete kept[legacy];
  delete kept["hasExistingSystem"];
  delete kept["hasBattery"];
  for (const key of staleDerivedKeys(snapshot)) delete kept[key];
  return { ...kept, ...edit } as ParserPayload;
}

// A HUMAN VERIFY ON A FIELD WINS ON THAT FIELD (#238, Helm ruling). The review queue writes a field's
// first parser alias (inverterModel → invModel), but when the reviewed field IS a canonical alias
// (inverterModel) or writes that alias's PRIMARY source (inverterMake → invMake → inverterManufacturer),
// a stored canonical value that diverged from its source — operator-set, or a legacy pre-#225 row —
// would survive mergeEditOverSnapshot and keep contradicting what the person just verified. Returns
// the canonical key the verify must write too, or null. Only the primary source maps: verifying
// mainBreaker is not a statement about mainServiceRating, which derives from busRating first.
// NOR IS A VERIFY OF THE SOURCE AN ANSWER TO THE KEY'S OWN WITHHELD READING (#445): the reader read a
// service rating of its own and it was withheld for a person, so a person confirming the BUS rating
// has not said what the service rating is. With `stored` given, that verify writes its own field
// only; the key keeps waiting for its own answer (verifying the key itself still writes it).
export function canonicalAliasForVerifiedField(fieldName: string, writtenKey: string, stored?: ParserPayload | null): string | null {
  const withheld = withheldReadingFields(stored);
  for (const [key, sources] of CANONICAL_ALIAS_SOURCES) {
    if (key === fieldName || key === writtenKey) return key;
    if (sources[0] === writtenKey) return withheld.has(key) ? null : key;
  }
  return null;
}

// A PERSON SAYING "THAT IS NOT THE MICRO" IS RECORDED, NEVER INFERRED (#270, Helm rulings on PR #274).
// The parser deliberately writes a Tesla/Powerwall ESS inverter into invModel while the micro stays in
// pvMicroModel, so inverterModel ≠ pvMicroModel says nothing about topology; and a verify that only
// corrects the micro's string (OCR "HMS-2OOO-4T" → "HMS-2000-4T", a suffix, "DS3-D" → "DS3D") is not a
// change of inverter. So the raw pvMicro* evidence stops answering MLPE ONLY on a person's statement:
// the human review queue's verify of inverterModel (applyVerifiedField), or a human-only caller that
// passes updateProject's explicit humanInverterEdit option (corrections-apply). NEVER PUT
// /api/projects/:id — the parser sends inverterModel on every save, and that route is also the API-key
// door. The statement is stored on the snapshot under this key, with the model it was made about; the
// reader honours it only while inverterModel still holds that model. createProject/updateProject
// strip it from every payload, so parser output and re-saves can't forge or move it.
export const MICRO_SUPERSEDED_KEY = "microSupersededBy";
export type MicroSupersessionDoor = "review_queue" | "correction_apply";

// OCR-tolerant model family: alphanumerics only, upper case, O→0 and I/L→1 (the usual misreads).
function modelFamily(value: unknown): string {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
}
function editDistanceAtMost(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length] <= max;
}
/** Same model family: equal, a shared prefix of 5+ characters, or at most 2 edits apart (normalised). */
export function isNearModelVariant(a: unknown, b: unknown): boolean {
  const x = modelFamily(a);
  const y = modelFamily(b);
  if (!x || !y) return false;
  if (x === y) return true;
  let prefix = 0;
  while (prefix < x.length && prefix < y.length && x[prefix] === y[prefix]) prefix++;
  return prefix >= 5 || editDistanceAtMost(x, y, 2);
}

// THE ESS INVERTER IS NOT "A DIFFERENT INVERTER" (Helm re-review blocker 1). essInverterModel never
// reaches a parser-built project, and the parser writes a PW3 with expansion as "POWERWALL 3 … +
// EXPANSION …" — so an exact-string guard let an APPROVE of the parser's own Powerwall model, or a
// person typing "Tesla Powerwall 3", record a supersession. Family match instead: a near-variant of,
// or contained in / containing, the battery or ESS-inverter model; and on a battery design, an
// inverter make equal to the battery make (Tesla/Tesla) is the ESS inverter too.
function namesTheEss(snapshot: ParserPayload, model: string): boolean {
  const family = modelFamily(model);
  for (const ess of [str(snapshot, "essInverterModel"), str(snapshot, "batteryModel")]) {
    const e = modelFamily(ess);
    if (!e) continue;
    if (isNearModelVariant(model, ess)) return true;
    if (Math.min(e.length, family.length) >= 4 && (family.includes(e) || e.includes(family))) return true;
  }
  const batteryDesign = str(snapshot, "batteryModel") !== "" || Number.parseFloat(str(snapshot, "batteryQty")) > 0;
  const invMake = modelFamily(str(snapshot, "invMake"));
  return batteryDesign && invMake !== "" && invMake === modelFamily(str(snapshot, "batteryMake"));
}

/** Called ONLY by a human door after it has set inverterModel on `snapshot` (mutated in place). */
export function recordMicroSupersession(snapshot: ParserPayload, door: MicroSupersessionDoor): void {
  const model = str(snapshot, "inverterModel");
  const micro = str(snapshot, "pvMicroModel");
  if (!model || !micro || isNearModelVariant(model, micro) || namesTheEss(snapshot, model)) return;
  (snapshot as Record<string, unknown>)[MICRO_SUPERSEDED_KEY] = { model, door, at: nowIso() };
}

/** True only while a recorded human statement is about the inverterModel now on file. */
export function microEvidenceSupersededIn(snapshot: ParserPayload): boolean {
  const marker = (snapshot as Record<string, unknown>)[MICRO_SUPERSEDED_KEY];
  const model = marker && typeof marker === "object" ? String((marker as Record<string, unknown>).model ?? "").trim() : "";
  return model !== "" && str(snapshot, "pvMicroModel") !== "" && model === str(snapshot, "inverterModel");
}

// Canonical aliases whose stored value DIFFERS from what their sources would derive (#238). Before
// #225 an edit to a source left its alias behind, and a snapshot carries no provenance, so a diverged
// alias may be that legacy staleness OR a value someone set on purpose — only a person can tell. This
// only reports; nothing calls it to rewrite a snapshot. homeownerPhone is left out HERE, at the
// source, so no caller can print one: the dashboard writes it on purpose (every phone correction
// would be noise), and its values are a homeowner's contact details.
export function divergedAliases(snapshot: ParserPayload): Array<{ key: string; stored: string; derived: string }> {
  const out: Array<{ key: string; stored: string; derived: string }> = [];
  // A key whose own reading was withheld derives nothing (#445): a person's answer stored there is
  // not a divergence from a source that never stood in for it.
  const withheld = withheldReadingFields(snapshot);
  for (const [key, sources] of CANONICAL_ALIAS_SOURCES) {
    if (key === "homeownerPhone") continue;
    const stored = str(snapshot, key);
    const derived = derivedValue(aliasDerivation(snapshot, key, sources, withheld));
    if (stored && derived && stored !== derived) out.push({ key, stored, derived });
  }
  return out;
}

// Produces the canonical snapshot keys that portal adapters and the AHJ PDF
// form engine read, mapping the parser's short field names to canonical names
// and building a structured pvArrays list. Additive and idempotent: existing
// canonical keys are preserved, so a future parser emitting canonical names
// still works. This is what makes intake "pulled properly" end to end.
export function canonicalizeSnapshot(payload: ParserPayload): ParserPayload {
  // THE INVERTER OUTPUT CURRENT IS SAVED UNDER ITS AMPS KEY (#424): an old invOutputW / pvMicroOutputW
  // moves to invOutputA / pvMicroOutputA (a value already there wins) and is not written again.
  payload = withOutputAmpsKeys(payload);
  const pick = (keys: string[]): string => first(payload, keys);
  const has = (key: string): boolean => payload[key] !== undefined && payload[key] !== null && payload[key] !== "";

  const canonical: Record<string, unknown> = {};
  const set = (key: string, value: unknown) => {
    if (has(key)) return; // never clobber a value the parser already provided
    if (value === "" || value == null) return;
    canonical[key] = value;
  };

  // THE EMAIL SLOT IS SAVED AS AN EMAIL ADDRESS OR NOTHING (looksLikeEmail, #71/#92). Every entry
  // page and the parser save through here, so a name typed or autofilled into the email box is
  // dropped at save instead of stored and re-checked at every reader. The one key this rewrites even
  // when present: a non-email in it is not a value worth keeping.
  const email = firstEmail(payload["homeownerEmail"], payload["ownerEmail"]);
  if (email || has("homeownerEmail")) canonical["homeownerEmail"] = email;
  // Each alias from its sources, first non-empty wins; a withheld reading stops the walk (#445).
  const withheld = withheldReadingFields(payload);
  for (const [key, sources] of CANONICAL_ALIAS_SOURCES) set(key, derivedValue(aliasDerivation(payload, key, sources, withheld)));
  set("moduleModel", pick(["moduleModel"]));
  set("batteryModel", pick(["batteryModel"]));
  set("serviceType", pick(["serviceType"]));
  set("jobValue", pick(["jobValue"]));
  set("pgeSchedule", pick(["pgeSchedule"]));
  set("phase", pick(["phase"]));

  const batteryQty = pick(["batteryQuantity", "batteryQty"]);
  const batteryModel = pick(["batteryModel"]);
  // A placeholder model ("N/A", "None") typed into "Battery model (if any)" says there is NO battery —
  // deriving "Yes" from it put a blocking battery spec-sheet row on a PV-only job (#246). And REAL
  // evidence (a model or a quantity) outranks a bare "No"/false (operator ruling on #256: the design
  // evidence is the plan set), so the stored flag every raw reader (the portal's storage declaration,
  // replay, the learner's guard) binds agrees with batteryStatus().
  const batteryEvidence = Boolean((batteryModel && !isPlaceholderBatteryModel(batteryModel)) || (batteryQty && Number(batteryQty) > 0));
  if (batteryEvidence) canonical["hasBattery"] = "Yes";
  else set("hasBattery", "No");

  // System ADDITION: an existing PV system remains in service alongside the new
  // install. Portals/forms ask "is there existing generation on site?" — answer
  // "Yes" ONLY from affirmative parser evidence. Absence of evidence sets
  // NOTHING (blank, not "No"): a definitive "No" from unparsed data would let a
  // form falsely attest "no existing generation", and a blank flag is safe under
  // both checkbox fill semantics (equals:"Yes" and truthy both leave it unticked).
  const existingEvidence = pick([
    "existingSystem", "existingDcKw", "existingAcKw",
    "existingModuleMake", "existingModuleModel", "existingModuleQty",
    "existingInvMake", "existingInvModel", "existingInvQty",
    "combinedDcKw", "combinedAcKw",
  ]);
  if (existingEvidence && !/^no$/i.test(existingEvidence)) set("hasExistingSystem", "Yes");

  // Build a structured pvArrays list when the parser didn't provide one.
  if (!Array.isArray(payload["pvArrays"])) {
    const qty = pick(["moduleQuantity", "moduleQty"]);
    const model = pick(["moduleModel"]);
    if (qty || model) {
      canonical["pvArrays"] = [
        {
          quantity: qty,
          moduleManufacturer: pick(["moduleManufacturer", "moduleMake"]),
          moduleModel: model,
          tilt: pick(["tilt"]),
          azimuth: pick(["azimuth"]),
        },
      ];
    }
  }

  return { ...payload, ...canonical };
}

// Structured existing-system / NEM-addition view over the snapshot's
// existing*/combined* keys (intake/manual fields — NOT auto-populated by the
// parser beyond what canonicalizeSnapshot already records as raw evidence).
// Returns undefined when the snapshot carries no existing-system evidence, so
// greenfield projects don't grow a noisy empty block.
export function existingSystemFromSnapshot(payload: ParserPayload): ExistingSystemInfo | undefined {
  const pick = (keys: string[]): string => first(payload, keys);
  const numPick = (keys: string[]): number | undefined => {
    for (const key of keys) {
      const v = num(payload, key);
      if (v != null) return v;
    }
    return undefined;
  };
  const hasFlag = pick(["hasExistingSystem", "existingSystem"]);
  const info: ExistingSystemInfo = {};
  const setStr = (key: keyof ExistingSystemInfo, value: string) => {
    if (value) (info as Record<string, unknown>)[key] = value;
  };
  const setNum = (key: keyof ExistingSystemInfo, value: number | undefined) => {
    if (value != null) (info as Record<string, unknown>)[key] = value;
  };
  setNum("existingDcKw", numPick(["existingDcKw"]));
  setNum("existingAcKw", numPick(["existingAcKw"]));
  setStr("existingInverterMake", pick(["existingInverterMake", "existingInvMake"]));
  setStr("existingInverterModel", pick(["existingInverterModel", "existingInvModel"]));
  setNum("existingInverterQty", numPick(["existingInverterQty", "existingInvQty"]));
  setStr("existingModuleMake", pick(["existingModuleMake"]));
  setStr("existingModuleModel", pick(["existingModuleModel"]));
  setStr("existingBatteryMakeModel", pick(["existingBatteryMakeModel"]));
  setNum("combinedDcKw", numPick(["combinedDcKw"]));
  setNum("combinedAcKw", numPick(["combinedAcKw"]));
  setStr("nemTariff", pick(["nemTariff", "existingNemTariff"]));
  setStr("ptoDate", pick(["ptoDate", "existingPtoDate"]));
  setStr("agreementNumber", pick(["existingNemAgreementNumber", "nemAgreementNumber", "agreementNumber"]));
  setStr("applicationNumber", pick(["existingNemApplicationNumber", "nemApplicationNumber"]));
  const em = pick(["exportMode"]).toLowerCase();
  if (em === "export" || em === "non-export-pcs" || em === "ngom") info.exportMode = em;
  const hasEvidence = Object.keys(info).length > 0 || (!!hasFlag && /^yes$/i.test(hasFlag));
  if (!hasEvidence) return undefined;
  info.hasExistingSystem = true;
  return info;
}

export function normalizeProject(
  id: string,
  payload: ParserPayload,
  status: ProjectStatus = "parsed",
  createdAt = nowIso(),
): ProjectRecord {
  const updatedAt = nowIso();
  // The amps keys (#424) before anything reads the payload, its parse-review record included.
  payload = withOutputAmpsKeys(payload);
  return {
    id,
    clientId: typeof payload["client_id"] === "string" ? (payload["client_id"] as string)
      : typeof payload["clientId"] === "string" ? (payload["clientId"] as string)
      : null,
    homeownerName: first(payload, ["owner", "homeownerName", "ubAccountHolder"]),
    projectAddress: addressFrom(payload),
    city: str(payload, "city"),
    state: str(payload, "state"),
    zip: str(payload, "zip"),
    ahj: str(payload, "ahj"),
    utility: str(payload, "utility"),
    accountNumber: first(payload, ["account", "ubAccountNumber"]),
    meterNumber: first(payload, ["meter", "ubMeterNumber"]),
    systemSizeDcKw: num(payload, "dcKw"),
    systemSizeAcKw: num(payload, "acKw"),
    totalExportKw: num(payload, "exportKw"),
    interconnectionMethod: str(payload, "interco"),
    status,
    currentStage: status === "parsed" ? "Parsed by front-end engine" : status,
    parserConfidenceSummary: confidenceSummary(payload),
    parserSnapshot: withParseReview(canonicalizeSnapshot(payload), payload),
    existingSystem: existingSystemFromSnapshot(payload),
    ...withTrackIssuers(payload),
    createdAt,
    updatedAt,
  };
}

/** `{ trackIssuers }` when the snapshot carries any, else nothing (see trackIssuersFromSnapshot). */
export function withTrackIssuers(snapshot: ParserPayload | null | undefined): { trackIssuers?: TrackIssuerOverrides } {
  const issuers = trackIssuersFromSnapshot(snapshot);
  return issuers ? { trackIssuers: issuers } : {};
}

export function parserField(payload: ParserPayload, fieldName: string): string {
  return first(payload, fieldAliases[fieldName] ?? [fieldName]);
}

// Lower-case and collapse every run of non-alphanumerics to a single space, then trim.
// The canonical token-normalizer for fuzzy matching (search, historical failures,
// process profiles) — previously re-implemented locally in several modules.
export function normalizeTokens(value: string): string {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// Lower-case and strip every non-alphanumeric character (no separators). Used to
// compare identifiers/model numbers ignoring punctuation and spacing.
export function compactAlnum(value: string): string {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

export const fieldAliases: Record<string, string[]> = {
  homeownerName: ["owner", "homeownerName", "ubAccountHolder"],
  projectAddress: ["street"],
  utility: ["utility"],
  ahj: ["ahj"],
  accountNumber: ["account", "ubAccountNumber"],
  meterNumber: ["meter", "ubMeterNumber"],
  systemSizeDcKw: ["dcKw"],
  systemSizeAcKw: ["acKw"],
  totalExportKw: ["exportKw"],
  moduleMake: ["moduleMake"],
  moduleModel: ["moduleModel"],
  moduleWattage: ["moduleWattage"],
  moduleQty: ["moduleQty"],
  inverterMake: ["invMake", "pvMicroMake"],
  inverterModel: ["invModel", "pvMicroModel"],
  inverterQty: ["invQty", "pvMicroQty"],
  // The amps keys first (#424: a review answer lands on invOutputA); the old names are read as aliases.
  inverterOutput: ["invOutputA", "pvMicroOutputA", "invOutputW", "pvMicroOutputW"],
  batteryModel: ["batteryModel"],
  gatewayModel: ["gatewayModel"],
  interconnectionMethod: ["interco"],
  busRating: ["busRating"],
  mainBreaker: ["mainBreaker"],
  pvBreaker: ["pvBreaker"],
  permitPath: ["permitPath"],
  locates: ["locateCalloutText"],
  splitPages: ["splitPagesText"],
  utilityPacketBaseName: ["utilityPacketBaseName"],
};

