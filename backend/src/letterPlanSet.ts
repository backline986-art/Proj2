// ---------------------------------------------------------------------------
// THE SEALED LETTER MUST MATCH THE PLAN SET IT IS FILED WITH (#447).
//
// An engineer's structural letter certifies ONE design: the plans it names (by date or revision),
// the site, the module count and the racking. Agencies return packages where the letter and the
// plan set have drifted apart:
//   - "the structural design criteria conflict between the stamped letter and the plan set"
//     (already city.struct.design-criteria-conflict, designCriteria.ts);
//   - "if additional modules were added I need a revised engineer's letter";
//   - "the engineer's stamps are missing on the revised pages" / a letter covering an older revision;
//   - a letter excluding, or naming another, racking system.
// Nothing compared the letter's own statements with the plan set before this module.
//
// What it compares, each ONLY when both sides are read and unambiguous:
//   city.struct.letter-plan-date-mismatch   the letter names plans dated X (or revision R); no such
//                                           date (revision) is anywhere in the plan set
//   city.struct.letter-earlier-revision     the letter's plan date IS in the set, but the set carries
//                                           a later revision date
//   city.struct.letter-module-count-mismatch the letter states one module count; the job has another
//   city.struct.letter-equipment-mismatch   the letter names a racking / module brand the plan set
//                                           never names, and none the plan set does
//   city.struct.letter-address-mismatch     the letter's project/site address line names another
//                                           house number than the job's
//
// UNIVERSAL: no agency, no state, no engineer is named here. Every check WARNS (the #510 policy
// table rows are reading-quality, warn): a letter that drifted is something a person reconciles,
// and an unread or ambiguous side raises NOTHING — never "not on the plans".
//
// The letter is a document of its own (structural_letter / engineering_letter in documentTexts). A
// letter bound inside the plan PDF is not a separate source here (designDocumentTexts skips split
// pages) — a named gap.
// ---------------------------------------------------------------------------
import type { CodeReference, ProjectRecord, ReviewerFinding } from "../../shared/src/types";
import type { DesignTextSource } from "./designCriteria";

/** Every id this module emits. Each is a COMPARISON of two statements, so a vision look at one sheet
 *  never relaxes it (reviewerVision.MEASURED_FINDING_IDS spreads this set). */
export const LETTER_PLAN_SET_FINDING_IDS: readonly string[] = [
  "city.struct.letter-plan-date-mismatch",
  "city.struct.letter-earlier-revision",
  "city.struct.letter-module-count-mismatch",
  "city.struct.letter-equipment-mismatch",
  "city.struct.letter-address-mismatch",
];

/** The design-document labels that ARE the engineer's letter (repository.DESIGN_DOC_LABELS). */
export const LETTER_SOURCE_LABELS: ReadonlySet<string> = new Set(["Structural letter", "Engineering letter"]);

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

export interface ReadDate { iso: string; raw: string; index: number }

function isoOf(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Every calendar date written in the text, in any of the usual forms, normalised to yyyy-mm-dd.
 *  "3/10/26", "03-10-2026", "2026-03-10", "March 10, 2026", "Mar. 10 2026" and "10 March 2026" are
 *  one date. Numeric dates are read US month-first. */
export function readDates(text: string): ReadDate[] {
  const out: ReadDate[] = [];
  const push = (iso: string | null, raw: string, index: number) => { if (iso) out.push({ iso, raw, index }); };
  for (const m of text.matchAll(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/g)) push(isoOf(+m[1], +m[2], +m[3]), m[0], m.index ?? 0);
  for (const m of text.matchAll(/(?<![\d/.-])(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?![\d/-]|\.\d)/g)) push(isoOf(+m[3], +m[1], +m[2]), m[0], m.index ?? 0);
  for (const m of text.matchAll(new RegExp(`\\b${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, "gi"))) {
    push(isoOf(+m[3], MONTHS[m[1].slice(0, 3).toLowerCase()], +m[2]), m[0], m.index ?? 0);
  }
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}\\.?,?\\s+(\\d{4})\\b`, "gi"))) {
    push(isoOf(+m[3], MONTHS[m[2].slice(0, 3).toLowerCase()], +m[1]), m[0], m.index ?? 0);
  }
  return out.sort((a, b) => a.index - b.index);
}

/** "Rev 2", "Revision B", "REV. NO. 1" -> "2" / "B" / "1" (leading zeros dropped). */
const REV_TOKEN = /\brev(?:isions?)?\.?\s*(?:no\.?\s*)?[#:]?\s*([0-9]{1,2}|[a-z])(?![a-z0-9])/gi;
const normRev = (r: string): string => (/^\d+$/.test(r) ? String(Number(r)) : r.toUpperCase());

/** What the LETTER says about the plans it covers: the dates and the revision written right after
 *  "plans / drawings / plan set ... dated". A letter that names no plan date reads as nothing. */
export function letterPlanReference(letter: string): { dates: ReadDate[]; revisions: string[] } {
  const dates: ReadDate[] = [];
  const revisions: string[] = [];
  const anchor = /\b(?:plans?|drawings?|plan\s+sets?|construction\s+documents|permit\s+sets?|sheets)\b/gi;
  for (const m of letter.matchAll(anchor)) {
    const start = (m.index ?? 0) + m[0].length;
    // The clause after the anchor, to the sentence end, at most 120 characters.
    const clause = letter.slice(start, start + 120).split(/[;\n]|\.(?=\s+[A-Z])/)[0];
    const dated = /^[^.]{0,40}?\b(?:dated|dtd|issued(?:\s+on)?|revised(?:\s+on)?|prepared\s+on)\s*:?\s*/i.exec(clause);
    if (dated) {
      const rest = clause.slice(dated.index + dated[0].length, dated.index + dated[0].length + 30);
      const d = readDates(rest).find((x) => x.index === 0);
      if (d) dates.push({ ...d, index: start + dated.index + dated[0].length });
    }
    for (const r of clause.slice(0, 60).matchAll(REV_TOKEN)) revisions.push(normRev(r[1]));
  }
  const seen = new Set<string>();
  return { dates: dates.filter((d) => !seen.has(d.iso) && seen.add(d.iso)), revisions: [...new Set(revisions)] };
}

/** The plan set's revision-history dates: a date within 100 characters after a revision word. */
function planSetRevisionDates(plan: string): string[] {
  const out = new Set<string>();
  for (const m of plan.matchAll(/\b(?:rev(?:ision)?s?|revised|initial\s+(?:design|issue|submittal))\b/gi)) {
    const start = (m.index ?? 0) + m[0].length;
    for (const d of readDates(plan.slice(start, start + 100))) out.add(d.iso);
  }
  return [...out].sort();
}

/** Module counts a text states: "(24) modules", "24 PV modules", "module quantity: 24",
 *  "number of modules: 24". Counts under 4 are ignored (a rail-splice note, "2 modules per row"). */
export function statedModuleCounts(text: string): number[] {
  const out: number[] = [];
  const add = (v: string) => { const n = Number(v); if (n >= 4 && n <= 400) out.push(n); };
  for (const m of text.matchAll(/\(?\b(\d{1,3})\)?\s*(?:x\s*)?(?:new\s+)?(?:pv\s+|solar\s+|photovoltaic\s+)?(?:modules|panels)\b(?!\s+(?:per|each|in\s+an?|on\s+each|max)\b)/gi)) add(m[1]);
  for (const m of text.matchAll(/\b(?:modules?|panels?)\s*(?:qty|quantity|count)\s*[:=]?\s*\(?(\d{1,3})\b/gi)) add(m[1]);
  for (const m of text.matchAll(/\b(?:number|quantity|qty)\s+of\s+(?:pv\s+|solar\s+)?(?:modules|panels)\s*(?:is|:|=)?\s*\(?(\d{1,3})\b/gi)) add(m[1]);
  return out;
}

// Brand names, each with the words that name it unambiguously. Product names that belong to one
// maker count for that maker. Brand data only: no agency, no job.
const RACKING_BRANDS: Array<[string, RegExp]> = [
  ["IronRidge", /\biron\s?ridge\b|\bXR\s?1000?\b|\bflash\s?foot\b/i],
  ["Unirac", /\bunirac\b|\bsolar\s?mount\b|\bnxt\s+u-?mount\b/i],
  ["SnapNrack", /\bsnap\s?n\s?rack\b|\bultra\s?rail\b/i],
  ["K2 Systems", /\bk2\s+systems\b/i],
  ["EcoFasten", /\beco\s?fasten\b/i],
  ["QuickBOLT", /\bquick\s?bolt\b/i],
  ["Quick Mount PV", /\bquick\s?mount\s?pv\b/i],
  ["Roof Tech", /\broof\s?tech\s+(?:rt|mini|e-?mount)\b|\brt-?mini\b/i],
  ["S-5!", /\bS-5!/],
  ["Everest", /\beverest\s+(?:solar|crossrail)\b/i],
  ["Pegasus", /\bpegasus\s+solar\b/i],
  ["Tamarack", /\btamarack\s+solar\b/i],
  ["Chiko", /\bchiko\b/i],
  ["Sunmodo", /\bsunmodo\b/i],
];
const MODULE_BRANDS: Array<[string, RegExp]> = [
  ["Qcells", /\bq\.?\s?cells\b|\bq\.?peak\b|\bhanwha\b/i],
  ["REC", /\bREC\s*(?:alpha|twin\s?peak|n-?peak|\d{3}\s?[A-Z]{2})/i],
  ["Silfab", /\bsilfab\b/i],
  ["Canadian Solar", /\bcanadian\s+solar\b/i],
  ["LONGi", /\blongi\b|\bhi-?mo\b/i],
  ["Jinko", /\bjinko\b/i],
  ["Trina", /\btrina\b/i],
  ["JA Solar", /\bja\s+solar\b/i],
  ["Panasonic", /\bpanasonic\b/i],
  ["LG", /\bLG\s*(?:neon|\d{3}[a-z])/i],
  ["SunPower / Maxeon", /\bsun\s?power\b|\bmaxeon\b/i],
  ["Mission Solar", /\bmission\s+solar\b/i],
  ["Meyer Burger", /\bmeyer\s+burger\b/i],
  ["Aptos", /\baptos\s+solar\b|\bDNA-\d{3}/i],
  ["Hyundai", /\bhyundai\s+(?:energy|solar|hi-?[a-z])/i],
  ["Solaria", /\bsolaria\b/i],
  ["Axitec", /\baxitec\b/i],
  ["Heliene", /\bheliene\b/i],
  ["ZNShine", /\bznshine\b/i],
  ["Seraphim", /\bseraphim\b/i],
  ["Boviet", /\bboviet\b/i],
];
const brandsIn = (text: string, list: Array<[string, RegExp]>): string[] => list.filter(([, re]) => re.test(text)).map(([b]) => b);

/** The house number and first street word of an address ("123 N Example Rd" -> 123 / "example"). */
function addressKey(addr: string): { number: string; street: string } | null {
  const m = /\b(\d{1,6})\s+(?:(?:n|s|e|w|ne|nw|se|sw|north|south|east|west)\.?\s+)?([a-z0-9]+)/i.exec(addr);
  return m ? { number: m[1], street: m[2].toLowerCase() } : null;
}
/** The address the letter states on an anchored line ("Project address:", "Site address:",
 *  "Property:", "Job address:", "Installation address:"). */
const STREET_SHAPE = /\b\d{1,6}\s+(?:[a-z0-9.]+\s+){0,3}?(?:st|street|rd|road|ave|avenue|dr|drive|ln|lane|ct|court|way|blvd|boulevard|pl|place|cir|circle|hwy|highway|pkwy|parkway|ter|terrace|trl|trail|loop|pike|run)\b\.?/i;
function letterAddress(letter: string): string | null {
  const anchored = /\b(?:project|site|property|job|installation)\s+(?:address|location)\s*[:–-]?\s*([^\n]{3,80})/i.exec(letter)
    ?? /(?:^|\n)\s*re\s*:\s*([^\n]{3,120})/i.exec(letter);
  if (!anchored) return null;
  const street = STREET_SHAPE.exec(anchored[1]);
  return street ? street[0] : null;
}

const s = (v: unknown): string => (v == null ? "" : String(v));
function snap(project: ProjectRecord, key: string): string {
  const p = (project.parserSnapshot ?? {}) as Record<string, unknown>;
  return s(p[key] ?? (project as unknown as Record<string, unknown>)[key]).trim();
}

const constructionDocsRef: CodeReference = {
  code: "IRC",
  section: "R106.1",
  title: "Construction documents — information on construction documents",
  adoptionScope: "Residential construction documents; verify the locally adopted edition.",
  sourceUrl: "https://codes.iccsafe.org/content/IRC2021P1/chapter-1-scope-and-administration",
  note: "The construction documents, the engineer's letter among them, must describe one consistent design; the examiner reviews the package as submitted.",
};

function warn(id: string, title: string, message: string, cityFeedback: string, designTeamAction: string, evidenceNeeded: string[]): ReviewerFinding {
  return {
    id, severity: "warning", category: "structural", title, message, cityFeedback, designTeamAction, evidenceNeeded,
    codeReferences: [constructionDocsRef], installerCallout: true,
  };
}

const human = (iso: string): string => { const [y, m, d] = iso.split("-"); return `${Number(m)}/${Number(d)}/${y}`; };

/** The letter-vs-plan-set findings. `documentTexts`: one source per uploaded design document
 *  (repository.designDocumentTexts); only the letter sources are read as letters. */
export function letterPlanSetFindings(project: ProjectRecord, documentTexts: DesignTextSource[]): ReviewerFinding[] {
  const readable = (d: DesignTextSource) => s(d.text).trim() !== "" && s(d.text) !== "[no text layer]";
  const letters = documentTexts.filter((d) => LETTER_SOURCE_LABELS.has(d.label) && readable(d));
  // THE PLAN SIDE NEVER CONTAINS THE LETTER. On a stored job planSetExtractedText is the overlay of
  // every plan-family document (projectDocuments.planSetTextForProject), the letter included, so the
  // letter's own date, count and brands would always be "in the plan set". Read the plan side from the
  // other design documents; with none, from the snapshot text with each letter's text taken out.
  const others = documentTexts.filter((d) => !LETTER_SOURCE_LABELS.has(d.label) && readable(d)).map((d) => s(d.text));
  const plan = others.length
    ? others.join("\n")
    : letters.reduce((text, l) => text.split(s(l.text)).join("\n"), snap(project, "planSetExtractedText"));
  if (!letters.length || !plan.trim()) return [];
  const out: ReviewerFinding[] = [];
  const letterText = letters.map((l) => s(l.text)).join("\n");
  const which = letters.map((l) => l.label.toLowerCase()).join(" / ");

  // 1. Which plans the letter covers (date / revision) vs the plan set's own.
  const ref = letterPlanReference(letterText);
  const planDates = new Set(readDates(plan).map((d) => d.iso));
  const planRevDates = planSetRevisionDates(plan);
  const planRevs = new Set([...plan.matchAll(REV_TOKEN)].map((m) => normRev(m[1])));
  // The plan set's OWN date must be read (a date in its revision history / title block), not merely
  // some date: a spec sheet's or a code's date says nothing about which revision this set is.
  const dateMiss = ref.dates.length > 0 && planRevDates.length > 0 && !ref.dates.some((d) => planDates.has(d.iso));
  const revMiss = ref.revisions.length > 0 && planRevs.size > 0 && !ref.revisions.some((r) => planRevs.has(r));
  if (dateMiss || revMiss) {
    const planShown = (planRevDates.length ? planRevDates : [...planDates].sort()).slice(-3).map(human);
    const parts = [
      dateMiss ? `plans dated ${ref.dates.map((d) => d.raw).join(" / ")}` : "",
      revMiss ? `revision ${ref.revisions.join(" / ")}` : "",
    ].filter(Boolean).join(", ");
    const planParts = [
      dateMiss ? `dates ${planShown.join(", ")}` : "",
      revMiss ? `revision ${[...planRevs].sort().join(" / ")}` : "",
    ].filter(Boolean).join(" and ");
    out.push(warn(
      "city.struct.letter-plan-date-mismatch",
      "Engineer's letter covers a different plan revision",
      `The ${which} certifies the ${parts}; the plan set filed with it carries ${planParts}. A letter certifies the plans it names, so the agency reads it as covering a different revision.`,
      "The engineer's letter must reference the plan set submitted (same date and revision), or be reissued for it.",
      "Have the engineer reissue the letter against the current plan set (its date and revision), or file the plan set the letter names.",
      ["Engineer's letter naming the submitted plan set's date / revision"],
    ));
  } else if (ref.dates.length && planRevDates.length) {
    // 2. The letter's plan date is in the set, but the set was revised after it.
    const covered = ref.dates.filter((d) => planDates.has(d.iso)).map((d) => d.iso).sort();
    const latestLetter = covered[covered.length - 1];
    const later = planRevDates.filter((d) => latestLetter && d > latestLetter);
    if (latestLetter && later.length) {
      out.push(warn(
        "city.struct.letter-earlier-revision",
        "Plan set was revised after the plans the engineer's letter covers",
        `The ${which} certifies plans dated ${human(latestLetter)}; the plan set carries a later revision dated ${later.map(human).join(", ")}. If the revision touched the array, the racking or the roof, the agency asks for a letter (and seals) covering it.`,
        "Revised structural sheets need the engineer's seal again, and the letter must cover the revision submitted.",
        "Confirm with the engineer that the letter covers the later revision; if the revision changed modules, layout, racking or framing, have the letter reissued and the revised sheets sealed.",
        ["Engineer's letter covering the latest plan revision"],
      ));
    }
  }

  // 3. Module count.
  const letterCounts = [...new Set(statedModuleCounts(letterText))];
  const qty = Number(snap(project, "moduleQty"));
  if (letterCounts.length === 1 && Number.isFinite(qty) && qty > 0) {
    const n = letterCounts[0];
    const planCounts = new Set(statedModuleCounts(plan));
    if (n !== qty && !planCounts.has(n)) {
      out.push(warn(
        "city.struct.letter-module-count-mismatch",
        `Engineer's letter covers ${n} modules; the job has ${qty}`,
        `The ${which} states ${n} modules; the plan set and the job carry ${qty}. A letter certifies the load it was given, so the agency asks for one covering the array submitted.`,
        "The engineer's letter must cover the array as submitted (module count, layout and weight).",
        n < qty
          ? "Modules were added after the letter: have the engineer reissue it for the current module count and layout."
          : "Have the engineer reissue the letter for the current module count, or correct the plan set if the count there is wrong.",
        ["Engineer's letter stating the submitted module count"],
      ));
    }
  }

  // 4. Racking / module brand.
  const planEquip = `${plan}\n${snap(project, "moduleMake")} ${snap(project, "moduleModel")} ${snap(project, "rackingMake")} ${snap(project, "rackingModel")} ${snap(project, "racking")}`;
  for (const [kind, list] of [["racking", RACKING_BRANDS], ["module", MODULE_BRANDS]] as const) {
    const inLetter = brandsIn(letterText, list as Array<[string, RegExp]>);
    const inPlan = brandsIn(planEquip, list as Array<[string, RegExp]>);
    if (inLetter.length && inPlan.length && !inLetter.some((b) => inPlan.includes(b))) {
      out.push(warn(
        "city.struct.letter-equipment-mismatch",
        `Engineer's letter names other ${kind} than the plan set`,
        `The ${which} names ${kind === "racking" ? "the racking" : "modules"} ${inLetter.join(" / ")}; the plan set names ${inPlan.join(" / ")}. The letter certifies the equipment it names, so it does not cover the ${kind} submitted.`,
        `The engineer's letter must cover the ${kind} shown on the plans, or the plans must show the ${kind} the letter covers.`,
        `Have the engineer reissue the letter for the ${kind} on the plans (or correct the plan set).`,
        [`Engineer's letter naming the submitted ${kind}`],
      ));
    }
  }

  // 5. Site address.
  const job = addressKey(s(project.projectAddress) || snap(project, "projectAddress") || snap(project, "address"));
  const stated = letterAddress(letterText);
  const said = stated ? addressKey(stated) : null;
  if (job && said && said.number !== job.number
      && !new RegExp(`\\b${job.number}\\s+(?:[a-z]{1,5}\\.?\\s+)?${job.street}\\b`, "i").test(letterText)) {
    out.push(warn(
      "city.struct.letter-address-mismatch",
      "Engineer's letter names another site address",
      `The ${which} states the site as "${stated!.trim().slice(0, 60)}"; the job is at ${s(project.projectAddress) || "another address"}. A letter is site-specific, so the agency reads it as written for another property.`,
      "The engineer's letter must be site-specific to the permit address.",
      "Have the engineer reissue the letter for this address (or attach the letter written for it).",
      ["Site-specific engineer's letter for the permit address"],
    ));
  }
  return out;
}
