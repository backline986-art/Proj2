// ---------------------------------------------------------------------------
// WHICH SUGGESTION IS THIS JOB'S? — the one answer for a search-as-you-type box (#575).
//
// A city's GIS address search (Cityworks PublicAccess "Location": an EDITABLE <input
// role="combobox" aria-autocomplete="list">) offers suggestions only after you type, and the
// application cannot advance until one of them is picked. Picking is the dangerous half: a permit
// filed against a GIS record for a neighbour's house is worse than a stop, and the live case
// (2026-11-03) was exactly the near miss — the city's records give the house the same number and
// street name as the project, but a DIFFERENT street direction (S vs W). So:
//
//   - an ADDRESS suggestion is picked only when it is unmistakably the job's address: the same
//     house number, the same street words in the same order, the same directional(s), no unit
//     disagreement, and the job's city / ZIP whenever the suggestion shows one. Case, punctuation
//     and street suffixes (Dr / Drive) are normalized by the shared site key (draftCreated
//     siteKey — the draft finder's own address tokenizer, so the two never disagree on what a
//     suffix, a unit or a ZIP is) and its row verdict (rowFit) decides unit / ZIP / city;
//   - a near miss (a directional, a unit, a city the suggestion names that is not the job's) or
//     several equally good suggestions pick NOTHING: the run stops with a plain question for a
//     person ("The portal's address list shows … ; the project says … . Use the portal's?");
//   - any other lookup (a contractor, a parcel) is picked only on an exact match of the bound
//     value (case, spacing and punctuation ignored), exactly one.
//
// Pure (no browser): the learner (autoLearnAdapter) and the replay (recipeAdapter) both reach it
// through typeaheadFill.ts, so a learn that picks a suggestion replays by the same rule.
// ---------------------------------------------------------------------------
import { isAutocompleteWidgetClass } from "../../shared/src/portalSafety";
import { parseStreetName, parseStreetNumber } from "./addressParse";
import { siteKey } from "./draftCreated";
import { matchFilerIdentityOption, normalizeCompanyLabel } from "./filerIdentitySelect";

// THE ADDRESS VERDICT (chooseAddressSuggestion and its helpers) lives in shared/src/addressMatch.ts
// (pdx-address: the proof of progress asks the same question); re-exported here unchanged.
export { chooseAddressSuggestion, noMatchSaid, oneLineAddress, suggestionText, type TypeaheadChoice, type TypeaheadSite } from "../../shared/src/addressMatch";
import { keyable, streetLineOf, suggestionText, type TypeaheadChoice } from "../../shared/src/addressMatch";

const loose = (s: string): string => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();


/** ANY OTHER LOOKUP: the one suggestion equal to the bound value (case, spacing, punctuation
 *  ignored). Several equal → ask; none → none. Never a containment match: "Sun Co" is not
 *  "Sun Co Northwest". */
export function chooseExactSuggestion(suggestions: unknown[], value: string): TypeaheadChoice {
  const want = loose(value);
  if (!want) return { kind: "none", why: "there is no value to match a suggestion against" };
  const texts = (Array.isArray(suggestions) ? suggestions : []).map(suggestionText);
  const hits: number[] = [];
  for (let i = 0; i < texts.length; i++) if (texts[i] && loose(texts[i]) === want) hits.push(i);
  const offered = texts.filter(Boolean);
  if (hits.length === 1) return { kind: "pick", index: hits[0], text: texts[hits[0]], why: `"${texts[hits[0]]}" is exactly the value` };
  if (hits.length > 1) {
    return {
      kind: "ask",
      candidates: hits.map((i) => texts[i]),
      why: `${hits.length} suggestions read exactly "${value}"`,
      question: `The portal's list shows ${hits.length} entries reading exactly "${String(value).trim()}". Which one is this job's?`,
    };
  }
  return {
    kind: "none",
    why: offered.length
      ? `none of the ${offered.length} suggestion(s) is exactly "${String(value).trim()}" (offered: ${offered.slice(0, 5).map((t) => `"${t}"`).join(" | ")})`
      : "the box offered no suggestions",
  };
}

/** THE SUBMITTING COMPANY IN A CONTRACTOR SEARCH (#244): the one suggestion that is this client's
 *  company, by the SAME rule a company select is answered by (filerIdentitySelect
 *  matchFilerIdentityOption, #524) — the exact name wins, else the one suggestion that folds to the
 *  same name ("Acme Solar & Electric LLC" is "ACME SOLAR AND ELECTRIC LLC"); words are never dropped,
 *  so "Acme Solar" is never "Acme Solar of Idaho". Two that read as the name → ask; none → none. Why:
 *  an iWorQ "Contractor(s)" search (City of Star, live 2026-11-15) decides who files the permit, and
 *  a second, looser reading of "is this row my company?" would let the two answers disagree. */
export function chooseCompanySuggestion(suggestions: unknown[], company: string): TypeaheadChoice {
  const want = String(company ?? "").replace(/\s+/g, " ").trim();
  if (!normalizeCompanyLabel(want)) return { kind: "none", why: "there is no company name to match a suggestion against" };
  const texts = (Array.isArray(suggestions) ? suggestions : []).map(suggestionText);
  const options = texts.map((label, i) => ({ value: String(i), label })).filter((o) => o.label);
  const offered = texts.filter(Boolean);
  const m = matchFilerIdentityOption(options, want, "company");
  if ("hit" in m) {
    const index = Number(m.hit.value);
    return { kind: "pick", index, text: texts[index], why: `"${texts[index]}" is the submitting company "${want}"` };
  }
  const folded = normalizeCompanyLabel(want);
  const same = offered.filter((t) => normalizeCompanyLabel(t) === folded);
  if (same.length > 1) {
    return {
      kind: "ask",
      candidates: same,
      why: m.why,
      question: `The portal's list shows ${same.length} entries that read as the submitting company "${want}": ${same.slice(0, 5).map((t) => `"${t}"`).join(" | ")}. Which one is this job's?`,
    };
  }
  return {
    kind: "none",
    why: offered.length
      ? `none of the ${offered.length} suggestion(s) is the submitting company "${want}" (offered: ${offered.slice(0, 5).map((t) => `"${t}"`).join(" | ")})`
      : "the box offered no suggestions",
  };
}

/** What a box's own markup says about it, read in the page (typeaheadFill typeaheadBoxFactsInPage)
 *  and judged here by typeaheadBoxSays. */
export interface TypeaheadBoxFacts {
  /** An <input> of type text or search (or no type). */
  textBox: boolean;
  /** Not read-only and not disabled (natively or by aria). */
  editable: boolean;
  role?: string;
  ariaAutocomplete?: string;
  /** The box's own class attribute. */
  className?: string;
  id?: string;
  ariaLabel?: string;
  /** The class attributes of the box's own widget, nearest first: its ancestors up to the highest one
   *  that holds no other text-entry control (at most four levels, never past a <form>). */
  widgetClasses?: string[];
  /** pdx-address: the box belongs to a SELECT-REPLACEMENT WIDGET — a hidden native <select> beside its
   *  widget that the widget renders (portalSafety pairedSelectInPage, read by structure). */
  pairedSelect?: boolean;
}

/** A word that names a search-as-you-type widget, inside one class token / id / label word. */
const TYPEAHEAD_WORD = /autocomplete|typeahead|autosuggest/;
/** A token that says the opposite ("autocomplete-off", "noautocomplete", "typeahead-disabled") —
 *  the reading isAutocompleteWidgetClass applies to the box's own stamp. */
const NEGATED_TOKEN = /off|no|disable/;
const namesTypeahead = (token: string): boolean => {
  const t = String(token ?? "").toLowerCase();
  return !!t && TYPEAHEAD_WORD.test(t) && !NEGATED_TOKEN.test(t);
};
const classTokens = (cls: unknown): string[] => String(cls ?? "").toLowerCase().split(/\s+/).filter(Boolean);

/**
 * IS THIS BOX A SEARCH-AS-YOU-TYPE BOX? — THE ONE ANSWER, FROM THE BOX'S OWN MARKUP (#244). The
 * reason ("" when it is not). The learner asks it at its fill door, the replay at its own, so a step
 * recorded as a plain fill before the box was recognised still types and picks: the markup decides,
 * not the recording. An editable text/search <input> only, and any of:
 *   1. ARIA: role=combobox with aria-autocomplete list|both (#575, a Cityworks GIS "Location");
 *   2. an autocomplete widget's stamp on the box (portalSafety isAutocompleteWidgetClass, #139 — the
 *      predicate the Enter question reads; READ here, never widened here);
 *   3. THE WIDGET NAMES ITSELF ONE, with no ARIA and no stamp: an "autocomplete" / "typeahead" /
 *      "autosuggest" token in the box's own id, its aria-label, its class, or the class of its own
 *      widget container — never a token that says the opposite. Live City of Star (iWorQ,
 *      2026-11-15): <input id="autocomplete_1" aria-label="properties autocomplete" class="form-control"
 *      placeholder="Search properties…"> inside div.autocomplete-template, no role, no name; recorded
 *      as a plain fill, the replay typed the address, picked nothing, and called the step verified.
 *   4. A SELECT-REPLACEMENT WIDGET (pdx-address): the box's widget renders a HIDDEN native <select>
 *      beside it (pairedSelect — read by structure, never by a library's class name). The page posts
 *      the select; the box only searches its list, and a pick writes the select and empties the box.
 *      Live (2026-11-24): a required "Address" whose box carried type="select-one", no role, no aria
 *      and no autocomplete word anywhere; filled as a plain box, nothing was picked and the select
 *      stayed empty.
 * Never "Search…" wording alone: a keyword box (Tigard's) is typed into and searched, not picked from.
 */
export function typeaheadBoxSays(f: TypeaheadBoxFacts | null | undefined): string {
  if (!f || !f.textBox || !f.editable) return "";
  const role = String(f.role ?? "").trim().toLowerCase();
  const completes = String(f.ariaAutocomplete ?? "").trim().toLowerCase();
  if (role === "combobox" && (completes === "list" || completes === "both")) return `role=combobox with aria-autocomplete=${completes}`;
  if (isAutocompleteWidgetClass(f.className)) return `an autocomplete widget's stamp on the box (class "${String(f.className ?? "").trim().slice(0, 60)}")`;
  if (f.pairedSelect === true) return "it is the search box of a select-replacement widget (a hidden <select> beside it holds the pick)";
  const id = String(f.id ?? "").trim();
  if (namesTypeahead(id)) return `its own id "${id.slice(0, 60)}" names it an autocomplete`;
  const aria = String(f.ariaLabel ?? "").replace(/\s+/g, " ").trim();
  if (!/\b(?:off|disabled?|no|not|without)\b/i.test(aria) && aria.split(" ").some(namesTypeahead)) return `its aria-label "${aria.slice(0, 60)}" names it an autocomplete`;
  const own = classTokens(f.className).find(namesTypeahead);
  if (own) return `its class "${own.slice(0, 60)}" names it an autocomplete`;
  for (const cls of f.widgetClasses ?? []) {
    const tok = classTokens(cls).find(namesTypeahead);
    if (tok) return `its widget ("${tok.slice(0, 60)}") names itself an autocomplete`;
  }
  return "";
}

/** What to TYPE into an address search, in order: the house number and the street's core name
 *  ("123 Example" — no directional, no suffix, so a list holding "123 S EXAMPLE DR" still answers),
 *  then the house number alone (wider: a list that matches from the start of its entries). An
 *  address without a numeric house number is typed as its street line. */
export function addressQueries(street: string): string[] {
  const line = streetLineOf(street);
  const house = parseStreetNumber(line);
  const core = parseStreetName(line);
  if (!/^\d+[A-Za-z]?$/.test(house) || !core) return line ? [line] : [];
  const out = [`${house} ${core}`, house];
  return out.filter((q, i) => q && out.indexOf(q) === i);
}

/** The bindings whose value IS the project's site address (resolveRecipeFieldValues: `street` is
 *  the street line, `projectAddress` the whole line). Only these are judged with the job's city and
 *  ZIP. */
const SITE_ADDRESS_FIELDS = new Set(["street", "projectAddress"]);

/** How a typeahead fill is judged: "site" — the project's own address (house, street, direction,
 *  unit, city/ZIP); "address" — some other street address (a mailing address: no city/ZIP check);
 *  "company" — the submitting company (#244: bound to installerCompanyName, judged by
 *  chooseCompanySuggestion); "exact" — anything else. By the binding first; then a value that IS the
 *  project's street line (same house number and street words — a literal of the job's own address);
 *  then, for a value in a box labelled as an address, the address rule without the job's city. Never
 *  by "the value starts with a digit" alone ("100 Amp"). */
export function typeaheadMatchMode(fill: { field?: string | null; label?: string | null; value?: string | null; projectStreet?: string | null }): "site" | "address" | "exact" | "company" {
  const field = String(fill.field ?? "").trim();
  if (SITE_ADDRESS_FIELDS.has(field)) return "site";
  if (field === "installerCompanyName") return "company";
  const own = siteKey({ street: keyable(String(fill.value ?? "")) });
  if (!own) return "exact";
  const project = siteKey({ street: keyable(String(fill.projectStreet ?? "")) });
  if (project && project.house === own.house && project.words.join(" ") === own.words.join(" ")) return "site";
  // An address in a box labelled as one: judged as an address, without the city/ZIP (the job's city
  // would be wrong for a contractor's or an owner's mailing address).
  return /\b(?:address|location|street|site)\b/i.test(String(fill.label ?? "")) ? "address" : "exact";
}
