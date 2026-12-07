// NAME UPLOADED FILES THE WAY THE AGENCY SAYS (city how-to pages, follow-up to #677).
//
// An agency's own submittal guide often states its file-name rules: "Limit the number of characters
// in the file name to 35 characters or less", "Do not include special characters (&, %, #, etc.)",
// "Do not add address or project information in the file name", "no spaces". The per-job lookup keeps
// those sentences, cited (PermitProcessLookup.filingRules, kind "file_naming"). This module reads them
// into a few plain constraints and applies them to the name a portal is handed. ONE reader, ONE
// applier, used by the replay's one payload builder (portal-bot uploadPayload.ts).
//
// Only a constraint a saved sentence states is applied; with no sentence, the name is unchanged.
// Every constraint only makes a name SHORTER or PLAINER, so it never breaks a looser agency's rule.
// No agency, city or state is named here: all of it is data.

export interface UploadNameRules {
  /** Longest allowed file name, extension included (the strictest reading). */
  maxChars?: number;
  /** Only letters, digits, spaces, dashes and underscores. */
  noSpecialChars?: boolean;
  /** No address, owner or project information: the name says what the document IS. */
  noProjectInfo?: boolean;
  /** No spaces (an underscore stands in). */
  noSpaces?: boolean;
  /** The saved sentences each constraint came from (page + words), for the run's record. */
  sources: Array<{ sourceUrl: string; quote: string }>;
}

type RuleLike = { kind?: unknown; value?: unknown; quote?: unknown; sourceUrl?: unknown };
const s = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v)).trim();
const NEG = String.raw`(?:do not|don't|never|no|avoid|must not|should not|shall not|cannot|may not|without)`;

/** The constraints the saved file-naming sentences state; null when they state none. */
export function uploadNameRulesFrom(rules: readonly RuleLike[] | null | undefined): UploadNameRules | null {
  const out: UploadNameRules = { sources: [] };
  for (const r of rules ?? []) {
    if (s(r?.kind) !== "file_naming" || !/^https?:\/\//i.test(s(r?.sourceUrl))) continue;
    const t = s(r?.quote) || s(r?.value);
    if (!t) continue;
    let used = false;
    const n = /(?:limit|maximum|max\.?|no more than|not (?:to )?exceed|up to|at most|fewer than|less than)[^.]{0,60}?\b(\d{1,3})\s*(?:characters?|chars?)\b|\b(\d{1,3})\s*(?:characters?|chars?)\s*(?:or (?:less|fewer)|maximum|max\b|long at most)/i.exec(t);
    const num = n ? Number(n[1] ?? n[2]) : NaN;
    if (Number.isFinite(num) && num >= 8 && num <= 255) { out.maxChars = Math.min(out.maxChars ?? Infinity, num); used = true; }
    if (new RegExp(`${NEG}[^.]{0,40}\\b(?:special characters|symbols|punctuation)\\b`, "i").test(t)) { out.noSpecialChars = true; used = true; }
    if (new RegExp(`${NEG}[^.]{0,40}\\b(?:address(?:es)?|project (?:information|info|names?|numbers?)|owner(?:'s|s)? names?|homeowner|customer names?|personal information)\\b`, "i").test(t)) { out.noProjectInfo = true; used = true; }
    if (new RegExp(`${NEG}[^.]{0,20}\\b(?:use |include |contain )?(?:any )?spaces\\b`, "i").test(t) || /\bspaces (?:are not|aren't) (?:allowed|permitted|accepted)\b/i.test(t)) { out.noSpaces = true; used = true; }
    if (used) out.sources.push({ sourceUrl: s(r?.sourceUrl), quote: t.slice(0, 300) });
  }
  return out.sources.length ? out : null;
}

/** What a document IS, in plain words, from its document type ("plan_set" -> "Plan Set", "sld" -> "SLD"). */
export function documentTypeWords(docType: string): string {
  return s(docType).split(/[_\s-]+|(?<=[a-z])(?=[A-Z])/).filter(Boolean)
    .map((w) => (w.length <= 3 && !/^(?:set|for|and|the|bid|letter)$/i.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()))
    .join(" ");
}

/** The name, with `ext` kept, under the rules. `docType` gives the plain name when the rules forbid
 *  project information (and is the fallback when nothing usable is left). Unchanged without rules. */
export function applyUploadNameRules(name: string, rules: UploadNameRules | null | undefined, docType?: string): string {
  if (!rules) return name;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 6 ? name.slice(dot) : "";
  let base = ext ? name.slice(0, dot) : name;
  const plain = docType ? documentTypeWords(docType) : "";
  if (rules.noProjectInfo && plain) base = plain;
  if (rules.noSpecialChars) base = base.normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9 _-]+/g, " ");
  base = base.replace(/\s+/g, " ").trim();
  if (rules.noSpaces) base = base.replace(/ /g, "_");
  if (rules.maxChars) base = base.slice(0, Math.max(1, rules.maxChars - ext.length)).replace(/[\s_-]+$/, "");
  if (!/[A-Za-z0-9]/.test(base)) base = (plain || "Document").replace(/ /g, rules.noSpaces ? "_" : " ").slice(0, Math.max(1, (rules.maxChars ?? 255) - ext.length));
  return `${base}${ext}`;
}
