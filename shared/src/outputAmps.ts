// THE INVERTER OUTPUT CURRENT IS AMPS, AND ITS KEY SAYS SO (#424).
//
// The rated output current always lived under keys ending in "W" (invOutputW, pvMicroOutputW). Every
// rule read it as amps (the llm.ts read contract, QC's inverter-output row, baselineRules' 125% check,
// electricalSizing, the Iowa worksheet), the dashboard labelled it "(A)", and the portal planner was
// told "AMPS despite the key's name". A name that says watts invites a watts value: one stored job
// holds a 290 W rating there, person-verified, and every sizing check then reads 290 A.
//
// THE KEYS: invOutputA (a string inverter's rated output current per unit) and pvMicroOutputA (a
// microinverter's, per unit). During the migration:
//   - outputAmpsValue reads the new key, else the old one (an alias), so a job saved before the rename
//     reads the same amps and sizes the same;
//   - withOutputAmpsKeys moves an old key under the new one at every save (normalize.canonicalizeSnapshot,
//     and an edit before it is merged), with the parse-review record's field names, so a stored job, a
//     stale page or an old read all land on the new key and the old key is not written again;
//   - the replay map still carries the old name as an alias of the same amps value, so a portal recipe
//     recorded against it keeps filling what it filled (portalRecipes.resolveRecipeFieldValues); the
//     planner is offered only the new name.
//
// A WATTS BOX NEVER TAKES THE AMPS (ampsKeyInPowerBox): a box whose label asks for power (watts, kW,
// VA) is never filled from an amps key — asked by the learn planner's fills, the replay adapter and the
// AHJ form filler. A label that names amps or current, or no unit at all, fills as before.
//
// PLAUSIBLE: no residential inverter puts out more than 100 A (PLAUSIBLE_OUTPUT_AMPS, the guard
// baselineRules' 125% check already used). A value above it is QUESTIONED — QC's inverter-output row
// says it may be the watt rating, and the dashboard asks before saving one — never refused and never
// rewritten (a person-verified value stays exactly what the person entered).
//
// Pure: no imports, so the backend, the portal bot and a test can all ask it.

export type OutputAmpsKey = "invOutputA" | "pvMicroOutputA";

/** The old name each amps key was stored under before #424: read as an alias, never written again. */
export const LEGACY_OUTPUT_AMPS_KEY: Readonly<Record<OutputAmpsKey, string>> = {
  invOutputA: "invOutputW",
  pvMicroOutputA: "pvMicroOutputW",
};

const NEW_OF_LEGACY: Readonly<Record<string, OutputAmpsKey>> = { invOutputW: "invOutputA", pvMicroOutputW: "pvMicroOutputA" };

/** Every key, new or old, whose value is an inverter's output current in amps. */
export const OUTPUT_AMPS_KEYS: ReadonlySet<string> = new Set(["invOutputA", "pvMicroOutputA", "invOutputW", "pvMicroOutputW"]);

/** The old names only (what the planner is no longer offered). */
export const LEGACY_OUTPUT_AMPS_KEYS: ReadonlySet<string> = new Set(Object.values(LEGACY_OUTPUT_AMPS_KEY));

/** The amps key a key names, new or old ("invOutputW" -> "invOutputA"); null for any other key. */
export function outputAmpsKeyOf(key: string | null | undefined): OutputAmpsKey | null {
  const k = String(key ?? "");
  return k === "invOutputA" || k === "pvMicroOutputA" ? k : NEW_OF_LEGACY[k] ?? null;
}

const present = (v: unknown): boolean => v != null && v !== "" && !(Array.isArray(v) && v.length === 0);

/** The output current under the new key, else under its old name (the migration alias). undefined
 *  when neither holds one. */
export function outputAmpsValue(snapshot: Record<string, unknown> | null | undefined, key: OutputAmpsKey): unknown {
  const s = snapshot ?? {};
  if (present(s[key])) return s[key];
  const legacy = s[LEGACY_OUTPUT_AMPS_KEY[key]];
  return present(legacy) ? legacy : undefined;
}

/** A parse-review record's field name under the new key (the record lists the read's own keys). */
const renamed = (field: unknown): unknown => (typeof field === "string" && NEW_OF_LEGACY[field] ? NEW_OF_LEGACY[field] : field);

function renameRecordFields(record: unknown): unknown {
  if (!record || typeof record !== "object" || Array.isArray(record)) return record;
  const r = record as Record<string, unknown>;
  const rows = (v: unknown) => (Array.isArray(v) ? v.map((x) => (x && typeof x === "object" && !Array.isArray(x) ? { ...(x as Record<string, unknown>), field: renamed((x as Record<string, unknown>).field) } : x)) : v);
  const touches = (v: unknown) => Array.isArray(v) && v.some((x) => typeof (x as Record<string, unknown>)?.field === "string" && NEW_OF_LEGACY[(x as Record<string, unknown>).field as string]);
  const vision = Array.isArray(r.visionFields) && r.visionFields.some((f) => typeof f === "string" && NEW_OF_LEGACY[f]);
  if (!touches(r.uncertain) && !touches(r.conflicts) && !touches(r.missing) && !vision) return record;
  return {
    ...r,
    ...(Array.isArray(r.uncertain) ? { uncertain: rows(r.uncertain) } : {}),
    ...(Array.isArray(r.conflicts) ? { conflicts: rows(r.conflicts) } : {}),
    ...(Array.isArray(r.missing) ? { missing: rows(r.missing) } : {}),
    ...(Array.isArray(r.visionFields) ? { visionFields: [...new Set(r.visionFields.map(renamed))] } : {}),
  };
}

/**
 * THE ONE INBOUND BOUNDARY: the payload with each old amps key moved under its new key and the old key
 * dropped. A value the payload already carries under the new key wins (it was written by a door that
 * knows the new name). The parse-review record (`parseReview`) names its fields the same way. Returns
 * the payload itself when there is nothing to move.
 */
export function withOutputAmpsKeys<T extends Record<string, unknown>>(payload: T): T {
  if (!payload || typeof payload !== "object") return payload;
  const hasLegacy = Object.keys(NEW_OF_LEGACY).some((k) => k in payload);
  const record = (payload as Record<string, unknown>).parseReview;
  const renamedRecord = renameRecordFields(record);
  if (!hasLegacy && renamedRecord === record) return payload;
  const out: Record<string, unknown> = { ...payload };
  for (const [legacy, key] of Object.entries(NEW_OF_LEGACY)) {
    if (!(legacy in out)) continue;
    if (!present(out[key]) && present(out[legacy])) out[key] = out[legacy];
    delete out[legacy];
  }
  if (renamedRecord !== record) out.parseReview = renamedRecord;
  return out as T;
}

/** No residential inverter puts out more than this per unit, nor a residential system in total. */
export const PLAUSIBLE_OUTPUT_AMPS = 100;

/** The number an output-current value states, when it is ABOVE what any residential inverter puts out
 *  (it is most likely the watt rating). null = plausible, or not a number. */
export function implausibleOutputAmps(value: unknown): number | null {
  // The FIRST number stated ("290 W" -> 290, "1,200" -> 1200): digits are never joined across words,
  // so "20 x 1.21 A" reads 20, never 201.21.
  const m = String(value ?? "").replace(/(\d),(?=\d{3}(?!\d))/g, "$1").match(/-?\d+(?:\.\d+)?/);
  const n = m ? Number.parseFloat(m[0]) : Number.NaN;
  return Number.isFinite(n) && n > PLAUSIBLE_OUTPUT_AMPS ? n : null;
}

// What a box's label asks for. Power: watts / wattage / kW / kilowatts / VA / kVA / "power", or a bare
// "(W)". Current: amps / amperes / current / a bare "(A)". A label naming current is a current box even
// when it names power too ("output current (A) / power (W)" asks for both and the amps fit); a label
// with neither (just "Output") is no evidence and fills as before.
const POWER_WORDS = /\b(?:watts?|wattage|kw|kilowatts?|kva|va|power)\b|\(\s*w\s*\)|\bw\s*(?:ac|dc)\b/i;
const CURRENT_WORDS = /\b(?:amps?|amperes?|amperage|current)\b|\(\s*a\s*\)/i;

/** Does this label ask for POWER and not for current? */
export function labelAsksForPower(label: string | null | undefined): boolean {
  const text = String(label ?? "");
  return POWER_WORDS.test(text) && !CURRENT_WORDS.test(text);
}

/** THE ONE PREDICATE: a box bound to an amps key whose label asks for power is never filled from it. */
export function ampsKeyInPowerBox(boundKey: string | null | undefined, label: string | null | undefined): boolean {
  return Boolean(boundKey) && OUTPUT_AMPS_KEYS.has(String(boundKey)) && labelAsksForPower(label);
}
