// IS THIS UPLOAD SLOT / REQUIRED-DOCUMENT LINE THE ONE-LINE DIAGRAM? - ONE ANSWER FOR BOTH TABLES.
//
// The learner's UPLOAD_LABEL_PATTERNS (portal-bot autoLearnAdapter, which document goes in a portal
// slot) and the backend's requirementSlots (which slot a required-documents line names) both have an
// "sld" row. They read the same words through this one regex, so they agree on whether a label is
// the one-line (each table still orders its own rows).
//
// ELECTRICAL WORDING ONLY. A "System Schematic" slot (live, a utility PowerClerk program, 2026-11-30)
// is the one-line - but a bare "schematic" is not: "Schematic Site Plan", "Mounting Schematic",
// "Racking Attachment Schematic" and "Array Layout Schematic" name a site plan or a structural
// sheet (PR #395 review, blocker 2). So the one-line is named by:
//   one-line / single-line / three-line / SLD, an electrical / line / wiring / riser diagram, an
//   electrical schematic (anywhere in the label, as on origin/main); or
//   a "system schematic" / "wiring schematic" / "PV schematic" whose ONLY qualifiers are
//   PV / solar / photovoltaic / electrical / electric (and filler: upload / the / proposed / new /
//   final / stamped / required, a list number).
// THE QUALIFIER IS AN ALLOWLIST, NEVER A LIST OF OTHER TRADES (PR #395 re-check, Q2). Every trade has a
// "System Schematic": fire sprinkler, plumbing, HVAC, fire alarm, solar THERMAL, drainage, gas piping,
// septic, irrigation, water heater, roof framing, ventilation, mechanical, elevator... A denylist
// would miss the next one and file the one-line into it. So a word in front of "system schematic"
// that is not on the allowlist - "Roof Framing", "Inverter", any trade - makes it NOT the one-line
// here: the label goes to its own row ("Roof Framing ..." -> structural, "Inverter ..." ->
// inverter_spec, as on origin/main), or to none, left for a person.
// THE ALLOWLIST GUARDS BOTH SIDES (PR #395 re-check 2, R1). A trade or structural word AFTER the
// phrase names the slot just as one before it does: "System Schematic / Roof Framing Plan",
// "System Schematic - Plumbing", "System Schematic (Fire Sprinkler)", "Wiring Schematic for EV
// Charger". So the phrase must also END the label: after it only punctuation, a number, the same
// electrical qualifiers and filler, or "pdf" ("System Schematic *", "System Schematic (PV)",
// "PV Schematic - Required"). Any other word after it - a trade, "and", "for", "storage" - and this
// branch does not answer: the label goes to its own row (structural for roof framing, as on
// origin/main) or to none, for a person.
// And a label that says "schematic" AND names a site / plot / layout / mount / rack / attach /
// structure is never the one-line, whatever else it says. A bare "Schematic" matches nothing here.
//
// A plain, non-global RegExp on purpose: callers use .test() on it inside their own tables.
// Pure: no imports.

const ELECTRICAL_QUALIFIER = String.raw`(?:pv|solar|photovoltaic|electrical|electric)`;
const FILLER = String.raw`(?:upload|the|proposed|new|final|stamped|required)`;

export const SLD_SLOT_LABEL = new RegExp(
  String.raw`^(?!(?=[\s\S]*\bschematics?\b)[\s\S]*\b(?:site|plot|layout|mount|rack|attach|structur))(?:`
  // Electrical wording anywhere in the label.
  + String.raw`[\s\S]*?(?:` + [
    String.raw`one[-\s]?line`,
    String.raw`single[-\s]?line`,
    String.raw`\bsld\b`,
    String.raw`\b(?:three|3)[-\s]?line\b`,
    String.raw`electrical\s*(?:diagram|one)`,
    String.raw`\b(?:electrical\s+)?(?:line|wiring|riser)\s+diagram`,
    String.raw`\belectrical\s+schematics?\b`,
  ].join("|") + ")"
  // A system / wiring / PV schematic: from the label's start, only allowlisted words before it.
  + "|" + String.raw`[^a-z0-9]*(?:\d+[.)]?\s+)?(?:${FILLER}\s+)*`
  + String.raw`(?:(?:${ELECTRICAL_QUALIFIER}\s+)*(?:system|wiring)\s+schematics?\b|(?:${ELECTRICAL_QUALIFIER}\s+)+schematics?\b)`
  // ...and only allowlisted words after it, to the label's end. ONE CHARACTER (or one whole word) PER
  // ITERATION: a `+` inside this `*` backtracks exponentially on a long run of spaces / dots / " -"
  // before a word that fails (a label[for] text is not whitespace-collapsed; prose has dot leaders).
  + String.raw`(?:[^a-z]|(?:${ELECTRICAL_QUALIFIER}|${FILLER}|pdf)\b)*$`
  + ")",
  "i",
);
