// WHAT A RECORDED SELECTOR'S `name` MEANS — ONE predicate (#229).
//
// `RecipeSelector.name` has carried two different things. Beside a `role` it is the control's
// ACCESSIBLE name ({ role: "button", name: "Next" } → getByRole). On its own it was the input's
// HTML `name` ATTRIBUTE: toExtractedField fell back to `raw.name` for an input with no usable
// label or placeholder. Replay read only the first meaning, so a bare name matched no strategy
// and threw "Recipe step has no usable selector." Live, City of Star (iWorQ) 2026-11-14: the
// valuation box `<input type="number" id="fee244341" name="fee244341">`, whose label is not tied
// to it, was recorded `{ name: "fee244341", fallbacks: [{ css: "#fee244341" }] }`, and replay
// failed step 8 without ever trying the #id.
//
// So the ROLE decides, here and nowhere else: with a role, `name` is the accessible name; without
// one, it is the name attribute. The recipe locator builders (replay, learner, login, review
// digest) and the readers that want the words a person sees ask these functions, never `sel.name`
// directly. The learner no longer writes a bare name (it writes nameAttributeCss), but recipes
// saved before that still carry one and cannot be re-recorded on demand, so the reading stays.
// Three places still hand-build a `[name=…]` css of their own and are NOT this builder:
// signatureRequestStep's selectorFor (it addresses checkbox toggles, which nameAttributeCss
// refuses by design), and recordRecipe / humanCapture (person-recorded steps, written in-page).

type NamedSelector = { role?: string | null; name?: string | null; css?: string | null };

/** The accessible name a selector records — its `name` only when a `role` stands beside it.
 *  WHITESPACE-COLLAPSED, as an accessible name is: a recording made before the learner collapsed
 *  it (City of Tigard 2026-11-15, a two-line card recorded as "Contractor\n   …\n   Add\n   Contact")
 *  never matched the page's "Contractor Add Contact" by role, nor by whole words. One reading for
 *  every door that asks a selector's name. */
export function accessibleNameOf(sel: NamedSelector | null | undefined): string {
  return sel?.role && sel.name ? String(sel.name).replace(/\s+/g, " ").trim() : "";
}

/** The HTML name attribute a selector records — a `name` with NO role beside it. */
export function nameAttributeOf(sel: NamedSelector | null | undefined): string {
  return sel && !sel.role && sel.name ? String(sel.name) : "";
}

/** A CSS selector for the control whose name ATTRIBUTE is `name`.
 *
 *  A RADIO'S OR CHECKBOX'S NAME IS ITS GROUP'S, NOT ITS OWN. Every option of a radio group
 *  carries the same name, so `[name="grp"]` matches them all and, with no recorded option id to
 *  tell them apart, replay ticks the first one — an answer nobody recorded, reported as success
 *  (bareNameSelector smoke, red without this). So the name level matches no radio or checkbox:
 *  the option's own #id fallback decides, or the step finds nothing, as it did before #229.
 *
 *  ONLY A FORM CONTROL'S NAME IS A CONTROL'S NAME. `<meta name="description">`, `<form name>`,
 *  `<a name>` and `<iframe name>` carry the attribute too, so an untied `<textarea name=
 *  "description">` matched twice and replay logged a false "matched 2 controls" aging note (#229
 *  review). Every name the learner ever recorded came from an input, select, textarea or button.
 *
 *  The value is quoted with `\` and `"` escaped (Node has no CSS.escape); ASP.NET names
 *  (`ctl00$Main$txtValue`) need nothing more inside quotes. nameAttributeOfCss reads it back. */
export function nameAttributeCss(name: string): string {
  const v = String(name)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r\n|\r|\n|\f/g, "\\a ");
  return `:is(input,select,textarea,button)[name="${v}"]:not([type="radio"]):not([type="checkbox"])`;
}

const NAME_ATTRIBUTE_CSS = /^:is\(input,select,textarea,button\)\[name="((?:[^"\\]|\\[\s\S])*)"\]:not\(\[type="radio"\]\):not\(\[type="checkbox"\]\)$/;

/** The name attribute a css written by nameAttributeCss addresses, else "".
 *
 *  A WORD-READER READS THE NAME, NEVER THE CSS AROUND IT. The encoding's own scaffolding
 *  (`name`, `type`, `radio`, `button`…) is not the control's words: read as words, an unlabeled
 *  box whose name attribute is "OwnerSigns" became "… name Owner Signs …", which the e-signature
 *  test reads as a signature box, and replay typed the client's signer into it (#229 review). */
export function nameAttributeOfCss(css: string | null | undefined): string {
  const m = NAME_ATTRIBUTE_CSS.exec(String(css ?? ""));
  if (!m) return "";
  return m[1].replace(/\\(?:a |([\s\S]))/g, (_m, c: string | undefined) => (c === undefined ? "\n" : c));
}

/** The name attribute a selector addresses its control by — a bare `name`, or the css
 *  nameAttributeCss wrote — else "". */
export function recordedNameAttribute(sel: NamedSelector | null | undefined): string {
  return nameAttributeOf(sel) || nameAttributeOfCss(sel?.css);
}

// AN ID THAT IS NOT A CSS IDENTIFIER IS NOT A `#id` SELECTOR.
//
// A generated id often starts with a digit ("1AB2...Input_44"). `#1AB2...` is not valid CSS: the
// browser throws on it, Playwright's count() of it rejects, and every reader that catches the
// rejection reads it as "matched nothing". Live (a utility PowerClerk program, two required Yes/No
// questions): each "No" was recorded as label "No" - ambiguous, every question on the page has one -
// with the option's own #id as the fallback meant to pin it. The fallback "matched nothing", the
// ambiguous label won, and the learn clicked the FIRST "No" on the page instead of the two it meant.
// Both questions were left unanswered while the walk believed it had answered them.
//
// So an id is written as `#id` only when it IS an identifier, else as `[id="..."]` (quoted, `\` and
// `"` escaped, as nameAttributeCss quotes a name). And a recorded bare `#id` that is not an
// identifier is read the same way at every locator builder (usableCss), so recipes saved before
// this resolve their control too.

/** A CSS identifier as `#id` takes it unescaped: a letter, `_` or a non-ASCII character first
 *  (after an optional `-`), then those, digits and `-`. The non-ASCII range (U+00A0 to U+FFFF) is
 *  written as code-point escapes (the `u` flag), so the source stays pure ASCII and no editor or
 *  patch tool can turn it into raw bytes. A character past U+FFFF is not in the range: such an id
 *  is written as `[id="..."]`, which is always valid. */
const CSS_IDENT = /^-?[A-Za-z_\u{a0}-\u{ffff}][\w\u{a0}-\u{ffff}-]*$/u;

/** The css that addresses the element whose id is `id`. */
export function idCss(id: string): string {
  const v = String(id ?? "");
  if (CSS_IDENT.test(v)) return `#${v}`;
  return `[id="${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r\n|\r|\n|\f/g, "\\a ")}"]`;
}

/** A recorded css, made usable: a bare `#<id>` whose id is not a CSS identifier becomes
 *  `[id="<id>"]` (idCss). Anything else is returned unchanged. */
export function usableCss(css: string): string {
  const s = String(css ?? "");
  const m = /^#([^\s>+~,.:[\]#()*"'=]+)$/.exec(s);
  if (!m || CSS_IDENT.test(m[1])) return s;
  return idCss(m[1]);
}
