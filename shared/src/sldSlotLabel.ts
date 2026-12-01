// IS THIS UPLOAD SLOT / REQUIRED-DOCUMENT LINE THE ONE-LINE DIAGRAM? - ONE ANSWER FOR BOTH TABLES.
//
// The learner's UPLOAD_LABEL_PATTERNS (portal-bot autoLearnAdapter, which document goes in a portal
// slot) and the backend's requirementSlots (which slot a required-documents line names) both have an
// "sld" row. They read the same words through this one regex so they cannot drift.
//
// ELECTRICAL WORDING ONLY. A "System Schematic" slot (live, a utility PowerClerk program, 2026-11-30)
// is the one-line - but a bare "schematic" is not: "Schematic Site Plan", "Mounting Schematic",
// "Racking Attachment Schematic" and "Array Layout Schematic" name a site plan or a structural
// sheet (PR #395 review, blocker 2). So the one-line is named by:
//   one-line / single-line / three-line / SLD, an electrical / line / wiring / riser diagram, or a
//   system / PV system / electrical / electric / wiring schematic;
// and a label that says "schematic" AND names a site / plot / layout / mount / rack / attach /
// structure is never the one-line, whatever else it says: it goes to its own row, or to none (left
// for a person). A bare "Schematic" names no document and matches nothing here.
//
// A plain, non-global RegExp on purpose: callers use .test() on it inside their own tables.
// Pure: no imports.

export const SLD_SLOT_LABEL = new RegExp(
  String.raw`^(?!(?=[\s\S]*\bschematics?\b)[\s\S]*\b(?:site|plot|layout|mount|rack|attach|structur))[\s\S]*?(?:`
  + [
    String.raw`one[-\s]?line`,
    String.raw`single[-\s]?line`,
    String.raw`\bsld\b`,
    String.raw`\b(?:three|3)[-\s]?line\b`,
    String.raw`electrical\s*(?:diagram|one)`,
    String.raw`\b(?:electrical\s+)?(?:line|wiring|riser)\s+diagram`,
    String.raw`\b(?:pv\s+system|system|electrical|electric|wiring)\s+schematics?\b`,
  ].join("|")
  + ")",
  "i",
);
