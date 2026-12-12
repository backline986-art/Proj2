// NAME UPLOADED FILES THE WAY THE AGENCY SAYS (city how-to pages, #679, follow-up to #677).
//
// An agency's own submittal guide often states its file-name rules: "Limit the number of characters
// in the file name to 35 characters or less", "Do not include special characters (&, %, #, etc.)",
// "Do not add address or project information in the file name", "no spaces". The per-job lookup keeps
// those sentences, cited (PermitProcessLookup.filingRules, kind "file_naming"). This module reads them
// into a few plain constraints and applies them to the name a portal is handed. ONE reader, ONE
// applier, ONE run-level claim (distinct names), used by the replay's one payload builder
// (portal-bot uploadPayload.ts).
//
// SAFETY-CRITICAL (#679): this changes what a portal is handed. So:
//   - only a sentence that landed OFFICIAL (read on the authority's own government page, its quote in
//     the bytes Keelix retrieved — lookupFactTiers) or that sits on a PERSON-VERIFIED row drives it; a
//     seeded sentence is shown on the card and changes nothing (rule 3);
//   - a negation binds to its own object inside its own clause, and a sentence that asks FOR a thing
//     ("include the project address in the file name") never forbids it;
//   - two different files never end with the same name in one run (claimUploadName), so an owed
//     document is never skipped as "already listed";
//   - every rename is reported with the old name, the new name and the agency sentence and page.
// With no constraint, the name is unchanged. No agency, city or state is named here: all of it is data.

export interface UploadNameRules {
  /** Longest allowed file name, extension included (the strictest reading). */
  maxChars?: number;
  /** Only letters, digits, spaces, dashes and underscores. */
  noSpecialChars?: boolean;
  /** No address, owner or project information: the name says what the document IS. */
  noProjectInfo?: boolean;
  /** No spaces (an underscore stands in). */
  noSpaces?: boolean;
  /** The saved sentences the constraints came from (page + words), for the run's record. */
  sources: Array<{ sourceUrl: string; quote: string }>;
}

type RuleLike = { kind?: unknown; value?: unknown; quote?: unknown; sourceUrl?: unknown; tier?: unknown };
const s = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v)).trim();

/** The sentence's clauses: a constraint is read inside one clause only ("Do not abbreviate; include
 *  the address" is two clauses, and the negation of the first never reaches the second). */
const clausesOf = (t: string): string[] => t.split(/;|:|\.\s|,\s*(?:but|and|or|however)\b|\bbut\b|\bhowever\b|\binstead\b/i).map((c) => c.trim()).filter(Boolean);
/** A negation bound to its own verb and object: "do not (add|include|use|put) [any|the] <object>",
 *  "no <object>", "<object> (is|are) not allowed", "without <object>". Nothing else between them. */
const forbids = (clause: string, object: string): boolean =>
  new RegExp(`\\b(?:do not|don't|never|must not|should not|shall not|cannot|can ?not|may not|avoid)\\s+(?:add|include|use|put|place|insert|type|enter|contain|have|be)?\\s*(?:any|the|an?|your|of)?\\s*(?:${object})\\b`, "i").test(clause)
  // "no spaces or special characters": a short list after the one negation counts for each item.
  || new RegExp(`\\b(?:no|without)\\s+(?:[a-z'-]+(?:\\s+[a-z'-]+)?\\s*(?:,|\\bor\\b|\\band\\b|\\bnor\\b)\\s*){0,3}(?:${object})\\b`, "i").test(clause)
  || new RegExp(`\\b(?:${object})\\s+(?:is|are)\\s+not\\s+(?:allowed|permitted|accepted)\\b`, "i").test(clause);
/** The sentence asks FOR it ("include the project address in the file name"): never forbidden then. */
const asksFor = (t: string, object: string): boolean =>
  new RegExp(`(?:^|[;:,.]\\s*|\\b(?:must|should|shall|please|to)\\s+)(?:also\\s+)?(?:include|add|use|contain|show|list|start with|begin with|end with)\\s+(?:the|a|an|your)?\\s*(?:${object})\\b`, "i").test(t);

const PROJECT_INFO = String.raw`(?:project |site |property |street |job )?address(?:es)?|project (?:information|info|names?|numbers?)|owner(?:'s|s)? names?|homeowner(?:'s|s)?(?: names?)?|customer names?|personal information`;
const SPECIAL = String.raw`special characters|symbols|punctuation`;
const SPACES = String.raw`spaces|blank spaces`;

/** The constraints the saved file-naming sentences state; null when they state none. Only a sentence
 *  that landed OFFICIAL drives it, or any sentence on a row a PERSON verified (`rowVerified`). */
export function uploadNameRulesFrom(rules: readonly RuleLike[] | null | undefined, opts: { rowVerified?: boolean } = {}): UploadNameRules | null {
  const out: UploadNameRules = { sources: [] };
  for (const r of rules ?? []) {
    if (s(r?.kind) !== "file_naming" || !/^https?:\/\//i.test(s(r?.sourceUrl))) continue;
    if (!opts.rowVerified && s(r?.tier) !== "official") continue;
    const t = s(r?.quote) || s(r?.value);
    if (!t) continue;
    let used = false;
    const n = /(?:limit|maximum|max\.?|no more than|not (?:to )?exceed|up to|at most)[^.;]{0,60}?\b(\d{1,3})\s*(?:characters?|chars?)\b|\b(?:(?:fewer|less) than|under|below)\s+(\d{1,3})\s*(?:characters?|chars?)\b|\b(\d{1,3})\s*(?:characters?|chars?)\s*(?:or (?:less|fewer)|maximum|max\b|long at most)/i.exec(t);
    // "less than / under / below 35 characters" allows 34 (Helm, #680).
    const num = n ? (n[2] ? Number(n[2]) - 1 : Number(n[1] ?? n[3])) : NaN;
    if (Number.isFinite(num) && num >= 8 && num <= 255) { out.maxChars = Math.min(out.maxChars ?? Infinity, num); used = true; }
    const clauses = clausesOf(t);
    const rule = (object: string) => !asksFor(t, object) && clauses.some((c) => forbids(c, object));
    if (rule(SPECIAL)) { out.noSpecialChars = true; used = true; }
    if (rule(PROJECT_INFO)) { out.noProjectInfo = true; used = true; }
    if (rule(SPACES)) { out.noSpaces = true; used = true; }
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

const extOf = (name: string): string => { const dot = name.lastIndexOf("."); return dot > 0 && name.length - dot <= 6 ? name.slice(dot) : ""; };
/** Shorten `base` to `room` characters keeping what tells documents apart: its last word when that
 *  word carries a digit ("E-01", "Rev2", "2026"), cut from the middle. */
function shorten(base: string, room: number): string {
  if (base.length <= room) return base;
  const tail = /[\s_-]+(\S*\d\S*)$/.exec(base)?.[1] ?? "";
  if (tail && tail.length + 2 < room) {
    const head = base.slice(0, base.length - tail.length).replace(/[\s_-]+$/, "").slice(0, room - tail.length - 1).replace(/[\s_-]+$/, "");
    if (head) return `${head}${base.includes(" ") ? " " : "_"}${tail}`;
  }
  return base.slice(0, Math.max(1, room)).replace(/[\s_-]+$/, "");
}

/** The name, with its extension kept, under the rules. `docType` gives the plain name when the rules
 *  forbid project information (and is the fallback when nothing usable is left). Unchanged without rules. */
export function applyUploadNameRules(name: string, rules: UploadNameRules | null | undefined, docType?: string): string {
  if (!rules) return name;
  const ext = extOf(name);
  let base = ext ? name.slice(0, name.length - ext.length) : name;
  const plain = docType ? documentTypeWords(docType) : "";
  if (rules.noProjectInfo && plain) base = plain;
  if (rules.noSpecialChars) base = base.normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9 _-]+/g, " ");
  base = base.replace(/\s+/g, " ").trim();
  if (rules.noSpaces) base = base.replace(/ /g, "_");
  if (rules.maxChars) base = shorten(base, rules.maxChars - ext.length);
  if (!/[A-Za-z0-9]/.test(base)) base = shorten((plain || "Document").replace(/ /g, rules.noSpaces ? "_" : " "), (rules.maxChars ?? 255) - ext.length);
  return `${base}${ext}`;
}

/** ONE RUN'S NAMES (#680 review): the claim is on a file's BASE name. The same file keeps its base on
 *  every call and always carries the extension of the form it is sent in (an image wrapped as a PDF is
 *  "Meter Photo.pdf", never a PDF named ".jpg"); a DIFFERENT file whose base is already given gets a
 *  counter (" 2", "_3"), within the length limit, so no document is taken for another ("already
 *  listed") and skipped. */
export function claimUploadName(claims: Map<string, string>, fileKey: string, name: string, rules: UploadNameRules | null | undefined): string {
  const ext = extOf(name);
  const fit = (base: string) => base.slice(0, Math.max(1, (rules?.maxChars ?? 255) - ext.length)).replace(/[\s_-]+$/, "") || base.slice(0, 1);
  const mine = claims.get(fileKey);
  if (mine) return `${fit(mine)}${ext}`;
  const base0 = ext ? name.slice(0, name.length - ext.length) : name;
  const taken = new Set([...claims.values()].map((n) => n.toLowerCase()));
  let base = base0;
  if (taken.has(base.toLowerCase())) {
    const sep = rules?.noSpaces || !base0.includes(" ") ? "_" : " ";
    for (let i = 2; i < 1000; i++) {
      const suffix = `${sep}${i}`;
      const room = (rules?.maxChars ?? 255) - ext.length - suffix.length;
      const cand = `${base0.slice(0, Math.max(1, room)).replace(/[\s_-]+$/, "")}${suffix}`;
      if (!taken.has(cand.toLowerCase())) { base = cand; break; }
    }
  }
  claims.set(fileKey, base);
  return `${base}${ext}`;
}
