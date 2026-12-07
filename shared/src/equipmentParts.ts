// AN EQUIPMENT MAKE / MODEL BOX ASKS FOR THIS JOB'S EQUIPMENT (#391).
//
// A learn on a utility's equipment page met ONE box per side asking for "Manufacturer and Model".
// No key held a joined make + model, so the learn saved its own job's "<make> <model>" as fixed
// text — and recipes are shared across companies and orgs, so every later replay would have filed
// that customer's module and inverter. The separate parts had their own gaps: an unbound "Inverter
// Manufacturer" select literal replayed the learn job's make on every job, because a select was
// taken to be the portal's own vocabulary.
//
// ONE reading of such a control, asked at every door: the learner (which key a box binds to), the
// save binder (convertLiteralsToBoundFields), the replay binder (recipeReplayBinding R15) and the
// replay adapter's literal guard (resolveValue). It reads generic words only — part words, side
// words, "existing" — never a portal's, utility's, vendor's or product's name.
//
// And ONE join / decompose of a make and a model, beside it: the resolver composes the combined
// keys with it, and the binders ask it whether a recorded literal IS a job's make and model.

export type EquipmentSide = "module" | "inverter" | "battery" | "optimizer" | "unknown";
export type EquipmentPart = "make" | "model" | "makeModel";
export type EquipmentOrder = "makeFirst" | "modelFirst";

export interface EquipmentPartReading {
  side: EquipmentSide;
  part: EquipmentPart;
  /** The order in which the LABEL names the two parts (makeFirst when it names only one). */
  order: EquipmentOrder;
  /** The label or section says the EXISTING system's equipment. */
  existing: boolean;
  /** Where the side came from: the label's own words, the section heading, or nowhere ("unknown").
   *  A section-derived side is a guess the save binder checks against the recorded literal. */
  sideFrom: "label" | "section" | "none";
}

/** The part words. "make" and "model" as whole words only ("Model Number" is a model; "remake" is not). */
const MAKE_WORD = /\b(?:manufacturer|manufacturers|manuf|make|brand|mfr|mfg)\b/;
const MODEL_WORD = /\bmodels?\b/;
/** Wording that asks for a count, a rating or a size — never a make or model. "number OF" only:
 *  "Model Number" is a model. */
const QUANTITY_OR_RATING = /\b(?:quantity|qty|count|number of|no\.? of|how many|wattage|watts?|kw|kwh|kva|va|amps?|amperage|ratings?|rated|voltage|volts?|capacity|size|efficiency|nameplate)\b/;
/** The AC disconnect's own make/model is readDisconnectPart's (portal-bot unrecordedControls). */
const DISCONNECT = /\bdisconnect|\bswitch\b/;
/** Other equipment with a make and model of its own (the adapter's EQUIPMENT_NEGATIVE_GUARD meaning,
 *  less the storage and optimizer sides, which this reading names). */
const OTHER_EQUIPMENT = /main (?:service )?panel|service panel|sub ?panel|panelboard|electrical panel|load center|breaker|\bmeter\b|charger|vehicle|\bev\b|evse|generator|genset|hvac|heat ?pump|racking|\brails?\b|mounting|\bmounts?\b|attachment|monitor/;
/** A program, incentive, rebate, plan, tariff or financing answer names a brand at most — it is never
 *  the job's equipment. */
const PROGRAM = /\b(?:program|programme|incentive|rebate|plan|tariff|financing|finance|loan|lease|ppa|offer)\b/;
/** A kind / type / category of equipment ("Inverter Model Type", "Module Technology") is the portal's
 *  own list, not the job's make or model. */
const TAXONOMY = /\b(?:type|types|category|kind|class|technology|chemistry|phase|listing|certification|standard|codes?|years?|editions?|versions?)\b/;
/** "Make" as a verb ("Make a selection", "Make your choice") asks for nothing of the equipment. */
const MAKE_VERB = /\bmake (?:a|an|the|your|one|selection|choice|sure)\b/;
/** Words a BARE part label may carry beside its part words ("Manufacturer Name", "Model No.",
 *  "Equipment Make and Model"). A label with any other subject ("Roofing Material Manufacturer",
 *  "Truss Manufacturer", "Water Heater Model") names something this reading does not know: it is not
 *  this job's equipment, and the section heading never lends it a side. */
const BARE_FILLER = /\b(?:and|or|name|names|number|no|nbr|num|new|proposed|existing|the|of|equipment|unit|units|product|device|component|panel|panels|array|arrays|row)\b/g;
const QUESTION_LEAD = /^(?:is|are|was|were|do|does|did|will|would|can|could|should|has|have|please (?:describe|explain|list|provide|confirm)|describe|explain|list)\b/;

const OPTIMIZER = /\boptimi[sz]ers?\b/;
const BATTERY = /\bbatter(?:y|ies)\b|\benergy storage\b|\bstorage\b|\bess\b/;
const INVERTER = /\binverters?\b|\bmicro-?inverters?\b|\bmicros?\b/;
// "PV" on its own names the module side, but a "PV System" is the whole system, not a module.
// A bare "Solar" in a part label ("Solar Manufacturer and Model", "Solar (or Wind Turbine) Manufacturer
// and Model") names the generating equipment, the module — never a solar SYSTEM, installer, contractor,
// company or program. A solar inverter or battery is read as those first (sideOf's order).
const MODULE = /\bmodules?\b|\bsolar panels?\b|\bpv panels?\b|\bphotovoltaic\b|\bpv\b(?!\s*systems?\b)|\bsolar\b(?!\s*(?:systems?|installers?|contractors?|company|companies|programs?)\b)/;
/** A heading that is a question or prose names no side: "Is the system using UL 1741 rated
 *  inverters?" is about inverters, not about the box under it. */
const headingNamesSide = (s: string): boolean => !!s && !/\?/.test(s) && !QUESTION_LEAD.test(s) && s.split(" ").length <= 9;
const EXISTING = /\bexisting\b/;

const clean = (s: unknown): string => String(s ?? "")
  .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
  .replace(/[*:]+/g, " ")
  .replace(/[_]+/g, " ")
  .replace(/\s+/g, " ")
  .trim()
  .toLowerCase();

function sideOf(text: string): EquipmentSide | null {
  if (!text) return null;
  // Most specific first: a "Battery Inverter Model" is storage gear, an "Optimizer" is never a module.
  if (OPTIMIZER.test(text)) return "optimizer";
  if (BATTERY.test(text)) return "battery";
  if (INVERTER.test(text)) return "inverter";
  if (MODULE.test(text)) return "module";
  return null;
}

/**
 * What equipment part this control asks for, or null when it asks for something else.
 *
 * `label` is the control's own label (the note only when it has none); `section` the heading it sits
 * under. The side is the LABEL's when the label names one, else the section's, else "unknown". The
 * part comes from the label alone, as does `order`. Null for: no part word (a bare "Inverter" or
 * "Please select…" is the certified repeater select, decided elsewhere); a question or a long prose
 * label; an AC disconnect part; a quantity / wattage / rating; other equipment with its own make and
 * model (named in the label OR the section — a "Racking Manufacturer" under "Inverter Information"
 * is the racking's); a program / incentive / rebate / plan / financing answer.
 */
export function equipmentPartOf(label: unknown, section?: unknown): EquipmentPartReading | null {
  const l = clean(label);
  const s = clean(section);
  if (!l) return null;
  const hasMake = MAKE_WORD.exec(l);
  const hasModel = MODEL_WORD.exec(l);
  if (!hasMake && !hasModel) return null;
  // A question, or prose: "Is the inverter model listed on the CEC?" asks something else.
  if (/\?/.test(l) || QUESTION_LEAD.test(l)) return null;
  if (l.split(" ").length > 9 || l.length > 70) return null;
  if (QUANTITY_OR_RATING.test(l)) return null;
  if (DISCONNECT.test(l) || DISCONNECT.test(s)) return null;
  if (OTHER_EQUIPMENT.test(l) || PROGRAM.test(l) || TAXONOMY.test(l) || MAKE_VERB.test(l)) return null;
  const labelSide = sideOf(l);
  if (!labelSide) {
    // A label that names no side must be a BARE part label: any other subject is something else's.
    // Digits go first: a repeater's "Model Number1" or "Array 1 Model" is still bare.
    const rest = l
      .replace(/\d+/g, " ")
      .replace(new RegExp(MAKE_WORD.source, "g"), " ")
      .replace(new RegExp(MODEL_WORD.source, "g"), " ")
      .replace(BARE_FILLER, " ");
    if (/[a-z]/.test(rest)) return null;
  }
  // The section only counts when the label names no side of its own, and only a heading (never a
  // question) lends one; it can still rule a bare "Manufacturer" out (an "EV Charger Information" or
  // a disconnect section).
  if (!labelSide && (OTHER_EQUIPMENT.test(s) || PROGRAM.test(s))) return null;
  const sectionSide = !labelSide && headingNamesSide(s) ? sideOf(s) : null;
  const side: EquipmentSide = labelSide ?? sectionSide ?? "unknown";
  const sideFrom: EquipmentPartReading["sideFrom"] = labelSide ? "label" : sectionSide ? "section" : "none";
  const part: EquipmentPart = hasMake && hasModel ? "makeModel" : hasMake ? "make" : "model";
  const order: EquipmentOrder = hasMake && hasModel && hasModel.index < hasMake.index ? "modelFirst" : "makeFirst";
  // An "Existing System" section makes its bare parts the existing system's, unless the label says new.
  const existing = EXISTING.test(l) || (EXISTING.test(s) && !/\bnew\b|\bproposed\b/.test(l));
  return { side, part, order, existing, sideFrom };
}

/**
 * May a recorded literal on this control that is NOT this job's part be blanked (replay) or withheld
 * (save)? Not on a SELECT whose side nothing names: a select lists the portal's own words, and with no
 * side word in the label or heading the reading cannot tell an equipment make from the portal's
 * vocabulary, so it replays as recorded, as before #391. A fill, or a select with a side, may.
 */
export function mayBlankUnmatchedEquipmentLiteral(reading: EquipmentPartReading, action: unknown): boolean {
  return !(reading.side === "unknown" && action === "select");
}

/** Does the label or section name other equipment with its own make and model, or the existing
 *  system? Then a value that happens to decompose into THIS job's module is not the job's module. */
export function namesOtherEquipmentOrExisting(label: unknown, section?: unknown): boolean {
  const t = `${clean(label)} ${clean(section)}`;
  return OTHER_EQUIPMENT.test(t) || DISCONNECT.test(t) || EXISTING.test(t) || OPTIMIZER.test(t) || PROGRAM.test(t);
}

// ── THE JOIN AND THE DECOMPOSE ──────────────────────────────────────────────────────────────────

/** The combined keys the resolver always emits ("" unless BOTH parts are present). */
export const COMBINED_EQUIPMENT_KEYS = Object.freeze([
  "moduleMakeModel", "inverterMakeModel", "batteryMakeModel",
  "moduleModelMake", "inverterModelMake", "batteryModelMake",
] as const);
export type CombinedEquipmentKey = typeof COMBINED_EQUIPMENT_KEYS[number];
export const COMBINED_EQUIPMENT_KEY_SET: ReadonlySet<string> = new Set<string>(COMBINED_EQUIPMENT_KEYS);

/** The combined key for a side in an order; null for a side with none (optimizer, unknown). */
export function combinedEquipmentKey(side: EquipmentSide, order: EquipmentOrder): CombinedEquipmentKey | null {
  if (side !== "module" && side !== "inverter" && side !== "battery") return null;
  return `${side}${order === "modelFirst" ? "ModelMake" : "MakeModel"}` as CombinedEquipmentKey;
}

/** The side and order a combined key names, or null. */
export function readCombinedEquipmentKey(key: unknown): { side: "module" | "inverter" | "battery"; order: EquipmentOrder } | null {
  const m = /^(module|inverter|battery)(MakeModel|ModelMake)$/.exec(String(key ?? ""));
  return m ? { side: m[1] as "module" | "inverter" | "battery", order: m[2] === "ModelMake" ? "modelFirst" : "makeFirst" } : null;
}

/**
 * The key a classified control binds to, or null when no key holds it (an optimizer; an existing
 * module or inverter combined box; an existing battery's separate part; an unknown side).
 *  - new equipment, separate part: <side>Make / <side>Model (the keys the equipment pass binds);
 *  - new equipment, combined: the combined key in `order` (the label's, unless the caller read the
 *    recorded literal's);
 *  - existing system, separate part: existingModuleMake / existingInverterModel / …;
 *  - existing battery, combined: existingBatteryMakeModel.
 */
export function equipmentKeyFor(reading: EquipmentPartReading, order: EquipmentOrder = reading.order): string | null {
  const { side, part, existing } = reading;
  if (side !== "module" && side !== "inverter" && side !== "battery") return null;
  if (existing) {
    if (part === "makeModel") return side === "battery" ? "existingBatteryMakeModel" : null;
    if (side === "battery") return null;
    return `existing${side === "module" ? "Module" : "Inverter"}${part === "make" ? "Make" : "Model"}`;
  }
  if (part === "makeModel") return combinedEquipmentKey(side, order);
  return `${side}${part === "make" ? "Make" : "Model"}`;
}

/** Make and model joined with one space in the order asked; "" unless BOTH are present. Half an
 *  identity is not the equipment, and a blank is a visible stop. */
export function joinMakeModel(make: unknown, model: unknown, order: EquipmentOrder = "makeFirst"): string {
  const a = String(make ?? "").replace(/\s+/g, " ").trim();
  const b = String(model ?? "").replace(/\s+/g, " ").trim();
  if (!a || !b) return "";
  return order === "modelFirst" ? `${b} ${a}` : `${a} ${b}`;
}

/** Case and spacing ignored. */
export const sameEquipmentText = (a: unknown, b: unknown): boolean => {
  const n = (s: unknown) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const x = n(a);
  return x !== "" && x === n(b);
};

/** The joiners a person or a portal writes between a make and a model. */
const JOINERS = [" ", " - ", " / ", ", ", ": ", "-", "/", ","];

/**
 * Does `literal` decompose exactly into this make and model? Returns the order it was written in,
 * or null. Case and spacing are ignored; the joiners " ", " - ", " / ", ", " and ": " all decompose.
 * Both parts must be present.
 */
export function decomposeMakeModel(literal: unknown, make: unknown, model: unknown): EquipmentOrder | null {
  const n = (s: unknown) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const lit = n(literal);
  const a = n(make);
  const b = n(model);
  if (!lit || !a || !b) return null;
  const squash = (s: string) => s.replace(/\s*([-/,:])\s*/g, "$1");
  const target = squash(lit);
  for (const j of JOINERS) {
    if (target === squash(`${a}${j}${b}`)) return "makeFirst";
  }
  for (const j of JOINERS) {
    if (target === squash(`${b}${j}${a}`)) return "modelFirst";
  }
  return null;
}

/** A job's make and model for each side, as the resolver reads them. */
export interface EquipmentParts {
  moduleMake?: string; moduleModel?: string;
  inverterMake?: string; inverterModel?: string;
  batteryMake?: string; batteryModel?: string;
}

/**
 * The six combined keys, every one present: make first (<side>MakeModel) and model first
 * (<side>ModelMake), each "" unless BOTH parts are present. `isPlaceholderBatteryModel` (shared
 * batteryControls) is passed in by the caller so this module imports nothing: a battery "model"
 * that says there is no battery ("N/A", "None") is not half of an identity, it is none.
 */
export function equipmentMakeModelFields(parts: EquipmentParts, isPlaceholderBatteryModel?: (v: unknown) => boolean): Record<CombinedEquipmentKey, string> {
  const batteryModel = isPlaceholderBatteryModel?.(parts.batteryModel) ? "" : parts.batteryModel;
  return {
    moduleMakeModel: joinMakeModel(parts.moduleMake, parts.moduleModel, "makeFirst"),
    inverterMakeModel: joinMakeModel(parts.inverterMake, parts.inverterModel, "makeFirst"),
    batteryMakeModel: joinMakeModel(parts.batteryMake, batteryModel, "makeFirst"),
    moduleModelMake: joinMakeModel(parts.moduleMake, parts.moduleModel, "modelFirst"),
    inverterModelMake: joinMakeModel(parts.inverterMake, parts.inverterModel, "modelFirst"),
    batteryModelMake: joinMakeModel(parts.batteryMake, batteryModel, "modelFirst"),
  };
}

/**
 * The side whose make AND model `literal` decomposes into, with the order it was written in —
 * exactly one side, else null (two sides with the same equipment cannot be told apart).
 */
export function sideOfMakeModelLiteral(literal: unknown, parts: EquipmentParts): { side: "module" | "inverter" | "battery"; order: EquipmentOrder } | null {
  const hits: Array<{ side: "module" | "inverter" | "battery"; order: EquipmentOrder }> = [];
  for (const side of ["module", "inverter", "battery"] as const) {
    const order = decomposeMakeModel(literal, parts[`${side}Make`], parts[`${side}Model`]);
    if (order) hits.push({ side, order });
  }
  return hits.length === 1 ? hits[0] : null;
}

/**
 * Does `literal` equal THIS job's value for the part this control asks for? (The replay's test of a
 * recorded literal it has no key for: it plays only when it is already this job's answer.)
 * `certified` is a side's certified model string (<side>ModelCertified), also this job's model.
 */
export function literalIsJobsPart(
  literal: unknown,
  reading: EquipmentPartReading,
  values: Record<string, string | undefined>,
): boolean {
  const lit = String(literal ?? "").trim();
  if (!lit) return false;
  const v = (k: string) => String(values[k] ?? "").trim();
  const partsOf = (side: "module" | "inverter" | "battery") => ({
    make: v(`${side}Make`) || v(`${side}Manufacturer`),
    model: v(`${side}Model`),
    certified: side === "battery" ? "" : v(`${side}ModelCertified`),
  });
  const sides: Array<"module" | "inverter" | "battery"> = reading.side === "module" || reading.side === "inverter" || reading.side === "battery"
    ? [reading.side]
    : reading.side === "unknown" ? ["module", "inverter", "battery"] : [];
  if (reading.existing) {
    // The existing system's parts: its own keys only, never the new equipment's.
    const ex: Record<string, string> = {
      module: `${v("existingModuleMake")}\u0007${v("existingModuleModel")}`,
      inverter: `${v("existingInverterMake")}\u0007${v("existingInverterModel")}`,
    };
    return sides.some((side) => {
      if (side === "battery") return sameEquipmentText(lit, v("existingBatteryMakeModel"));
      const [mk, md] = ex[side].split("\u0007");
      if (reading.part === "make") return sameEquipmentText(lit, mk);
      if (reading.part === "model") return sameEquipmentText(lit, md);
      return decomposeMakeModel(lit, mk, md) !== null;
    });
  }
  return sides.some((side) => {
    const p = partsOf(side);
    if (reading.part === "make") return sameEquipmentText(lit, p.make);
    if (reading.part === "model") return sameEquipmentText(lit, p.model) || sameEquipmentText(lit, p.certified);
    return decomposeMakeModel(lit, p.make, p.model) !== null;
  });
}
