// WHAT DID THIS FILING LEAVE BLANK? — the one question replay must never get wrong.
//
// This was a private method inside recipeAdapter, which meant the only way to find out
// whether it worked was to drive a live government portal and look at a screenshot
// afterwards. It did not work, and that is exactly how the failure was found: the first
// live replay benchmark scored PacifiCorp `replayed_clean` — "every recorded step ran and
// nothing was left blank" — on a page that was, in the portal's own red lettering, telling
// us two required fields were missing.
//
// The two misses, both general and neither PacifiCorp's fault:
//
//   1. A COMPLAINT IN A ROW THAT HOLDS MORE THAN ONE CONTROL WAS DISCARDED. The sweep
//      attributed "This field is required." only to a container holding exactly ONE control
//      — a bound added for good reason (a bare div ancestor is the whole page on some
//      layouts, and one complaint then blamed every control on it). But "Qty [18]
//      [Please select...]" is one row with two controls, which is the ordinary shape of
//      every quantity-plus-model row in every equipment table there is. The bound threw the
//      evidence away. Proximity, not container arity, is what ties a message to a field —
//      it is how a person reads the page.
//
//   2. AN ASTERISK OUTSIDE A <label for> WAS INVISIBLE. Requiredness was read from
//      `label[for=id]` only, so "Total System Export (kW) *" rendered as a plain div above
//      its input carried no requirement at all. Captions are written a dozen ways; the
//      asterisk is the marker, wherever it sits.
//
// And a floor under both: A VISIBLE COMPLAINT THE SWEEP CANNOT ATTRIBUTE IS STILL REPORTED.
// Attribution is heuristic and will meet a layout that defeats it. The portal saying "this
// field is required" is not heuristic — it is the portal refusing the filing. Losing that
// because we could not name the field is how an incomplete application reaches a reviewer
// wearing a clean bill of health.
import type { Page } from "playwright";

/** A visible required control that is still empty, named as the page names it. */
export interface EmptyRequired {
  name: string;
  /** How we know it was required — for the operator's report, and for arguing with it. */
  why: "attribute" | "asterisk" | "complaint" | "unattributed-complaint" | "radio-group" | "checkbox";
  /**
   * `why: "complaint"` only (#327): one entry per complaint this control was handed. `next` is the
   * next-nearest EMPTY control in range, named exactly as `name` would name it ("" when there is
   * none); `unattributed` is the entry the sweep reports when no field can own the complaint. A
   * caller that discharges this control (a held upload, recipeAdapter.sweepRequired) must not
   * discharge the complaint with it: the portal's refusal is re-attributed or reported unowned.
   */
  handed?: Array<{ next: string; unattributed: string }>;
  /**
   * True only when EVERY control reported under this name is an `<input type=file>` (#327 round
   * 4). The one thing a held upload may discharge: a text box captioned like the slot ("Plan set
   * revision *", or exactly "Plan set *"), a checkbox or a radio row is never a file box, so one
   * such control under the name clears the mark.
   */
  file?: boolean;
}

/** The attribute the sweep leaves on each blank control it names (#362): its value is the blank's
 *  name. What a re-assert checks it is about to write the very control the sweep called that blank
 *  (one namer for both, never two readings of a label). Cleared at the start of every sweep. */
export const SWEPT_BLANK_ATTR = "data-al-blank";

/**
 * IS THIS CONTROL STILL UNANSWERED? — THE ONE READING (PR #353 round 2).
 *
 * "Filled" must mean filled. A native select resting on its placeholder reports that option's
 * text as .value, and a custom combobox is an input whose .value IS the placeholder — both read
 * as non-empty and blessed unanswered controls. So: no value, or what the control SHOWS is a
 * placeholder ("Select...", "Please choose", anything starting "--", whatever its value attribute
 * says — "<option value="0">-- Select --</option>" is unanswered).
 *
 * The sweep below and every caller that asks about ONE control (the replay's answer to a required
 * control its recipe never recorded) read the same function — a second copy disagreed: a
 * "-- Select --" with a value was empty to the sweep and answered to the replay, so nothing filled it.
 *
 * SELF-CONTAINED ON PURPOSE: the page runs this very function text (the sweep embeds its source; a
 * caller passes it to locator.evaluate), so it has no outer references, no nested functions and its
 * regexes inline.
 */
export function controlReadsUnanswered(el: Element): boolean {
  const raw = String((el as HTMLInputElement).value || "").trim();
  const isSelect = String(el.tagName || "").toLowerCase() === "select";
  const opt = isSelect ? (el as HTMLSelectElement).options[(el as HTMLSelectElement).selectedIndex] : null;
  const shown = isSelect ? String((opt && opt.textContent) || "").trim() : raw;
  return !raw || /^(please\s+)?(select|choose)\b\.{0,3}$/i.test(shown) || /^--/.test(shown);
}

/**
 * IS THIS CONTROL MARKED REQUIRED BY THE BLOCK IT SITS IN? — THE ONE READING for a marker that is
 * neither on the control nor inside its own <label>.
 *
 * Live (a utility PowerClerk program, 2026-11-30): a required Yes/No question renders its caption and
 * a separate red " * " span ABOVE a <fieldset> whose (visually hidden) legend repeats the caption
 * without the asterisk; a required file slot renders "<label for=…>System Schematic</label><span> *
 * </span>" several wrappers above an input whose own nearest label is the empty Browse face. Every
 * reader that looked at the control, its label or its fieldset legend called both optional: the
 * questions were left unanswered, the schematic slot empty, and the sweep said nothing was blank.
 *
 * So: climb from the control through its OWN block, and look for a VISIBLE required marker there: a
 * leaf whose whole text is "*" or "(required)", an element whose data-test-role / class names a
 * required indicator, an <abbr title="required">, a short caption ending in its asterisk ("Back-up
 * generator? *"), or aria-required on the block.
 *
 * THE BLOCK IS THE SLOT'S HEADING AND NOTHING MORE (PR #395 review, blocker 3). A page legend
 * "<p><span>*</span> indicates a required field</p>" sat beside an optional "Additional Documents
 * (optional)" slot with no other control in between, and the first version of this climb read the
 * legend's "*" as the slot's own marker. So:
 *   - the control's FACE is not text: its own option labels (a radio's "Yes" / "No"), a picker face
 *     (a label wrapping it, a "Browse" / "Choose file" label), every button (the Browse button, a "?"
 *     help glyph), and anything display:none;
 *   - the first ancestor with any text left fixes the slot's HEADING (its words);
 *   - the climb stops (false) at the first ancestor that holds another control, or that adds a word
 *     the heading does not have (a legend, a section title, the next field's caption), and at
 *     <form> / <body>. Repeating the heading adds no word: a fieldset's visually hidden legend that
 *     repeats the caption bare stays inside the block;
 *   - a block whose text says "optional" is not required, whatever marker it carries; a block whose
 *     text is notation talk ("indicates", "required field(s)", "asterisk", "denotes", "marked with",
 *     "means required", "all fields", "= required", or opens with "* Required") is a legend, never a
 *     marker;
 *   - A LEGEND SENTENCE IS NOT TEXT EITHER (PR #395 re-check, Q3). In a flat panel - "<p><span>*</span>
 *     = required</p><label>Additional Documents</label><input type=file>", no wrapper per slot - the
 *     slot's first block with text is the panel, so the legend sat INSIDE its heading and its "*" read
 *     as the slot's own marker. So an element laid out as a block of its own (display not inline)
 *     whose whole text is an asterisk plus notation words only ("* Required", "* = required", "*
 *     indicates a required field", "* Mandatory") is skipped with everything in it, like a face: it
 *     gives the heading no words and the slot no marker. An INLINE "* Required" badge beside the
 *     heading ("<label>Doc</label><span>* Required</span>") is the slot's own marker and still counts,
 *     as does a star-less "Required" / "(required)" leaf.
 * When unsure, false: the slot is left as the page's other readings say, for a person.
 *
 * SELF-CONTAINED ON PURPOSE, like controlReadsUnanswered: the sweep embeds its source and the upload
 * tagger is handed it, so it has no outer references, no nested functions and its regexes inline.
 */
export function requiredMarkNearInPage(el: Element): boolean {
  const own: Element[] = [el];
  const type = String(el.getAttribute("type") || "").toLowerCase();
  const nm = el.getAttribute("name");
  const root = el.getRootNode() as Document | ShadowRoot;
  if ((type === "radio" || type === "checkbox") && nm && typeof (root as Document).querySelectorAll === "function") {
    const mates = (root as Document).querySelectorAll(`input[name="${CSS.escape(nm)}"]`);
    for (let i = 0; i < mates.length; i++) if (own.indexOf(mates[i]) < 0) own.push(mates[i]);
  }
  // The control's face: an option's own label (radio / checkbox), a label wrapping the control, or a
  // picker-face label ("Browse", "Choose file"). A file slot's <label for> that names the document is
  // its heading, not its face.
  const faces: Element[] = [];
  for (let i = 0; i < own.length; i++) {
    const lbls = (own[i] as HTMLInputElement).labels ? Array.from((own[i] as HTMLInputElement).labels as NodeListOf<HTMLLabelElement>) : [];
    for (let j = 0; j < lbls.length; j++) {
      const lt = String(lbls[j].textContent || "").replace(/\s+/g, " ").trim();
      if (type === "radio" || type === "checkbox" || lbls[j].contains(own[i]) || !lt
        || /^(browse|choose|select|upload|add|attach)\b[\w\s.]{0,24}$/i.test(lt)) faces.push(lbls[j]);
    }
  }
  let heading: string[] | null = null;
  let anc: Element | null = el.parentElement;
  for (let depth = 0; anc && depth < 14; depth++, anc = anc.parentElement) {
    const tag = anc.tagName.toLowerCase();
    if (tag === "body" || tag === "html" || tag === "form") return false;
    const ctrls = anc.querySelectorAll("input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image]), select, textarea");
    let foreign = false;
    for (let i = 0; i < ctrls.length; i++) if (own.indexOf(ctrls[i]) < 0) { foreign = true; break; }
    if (foreign) return false;
    // What of this block is NOT the control or its face: elements skipped with every descendant.
    const all = Array.from(anc.querySelectorAll("*"));
    const skipped = new Set<Element>();
    for (let i = 0; i < all.length; i++) {
      const m = all[i];
      const tg = m.tagName.toLowerCase();
      const parentSkipped = !!m.parentElement && m.parentElement !== anc && skipped.has(m.parentElement);
      const mt = String(m.textContent || "").replace(/\s+/g, " ").trim();
      if (parentSkipped || own.indexOf(m) >= 0 || faces.indexOf(m) >= 0
        || /^(script|style|template|noscript|option|select|textarea|button)$/.test(tg)
        || m.getAttribute("role") === "button"
        || getComputedStyle(m).display === "none"
        // A picker face that is no button (PR #395 re-check, Q4): an <a> / onclick / "btn"-classed
        // element whose words are only "Browse" / "Choose file" / "Upload..." opens the hidden input.
        || ((tg === "a" || m.hasAttribute("onclick") || /\b(?:btn|button)\b/i.test(typeof (m as HTMLElement).className === "string" ? (m as HTMLElement).className : ""))
          && /^(?:browse|choose|select|upload|add|attach)\b.{0,24}$/i.test(mt))) { skipped.add(m); continue; }
      // A legend sentence laid out as its own block: an asterisk plus notation words only.
      if (mt.length <= 80 && mt.indexOf("*") >= 0 && !/^inline/.test(getComputedStyle(m).display)
        && /^[\s=:\-]*(?:(?:indicates?|denotes?|means|is|are|=)\s+)?(?:an?\s+)?(?:required|mandatory)(?:\s+(?:fields?|items?|information|questions?|documents?|entries))?[\s.:!]*$/i.test(mt.replace(/\*/g, " "))) skipped.add(m);
    }
    let text = "";
    const walker = (anc.ownerDocument || document).createTreeWalker(anc, 4);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const p = t.parentElement;
      if (p && p !== anc && skipped.has(p)) continue;
      text += ` ${t.nodeValue || ""}`;
    }
    text = text.replace(/\s+/g, " ").trim();
    const words = text.toLowerCase().match(/[a-z0-9]+/g) || [];
    if (heading === null) {
      if (words.length) heading = words;
    } else {
      // Anything beyond the slot's own heading is not this slot's block: stop.
      for (let i = 0; i < words.length; i++) if (heading.indexOf(words[i]) < 0) return false;
    }
    if (/\boptional\b/i.test(text)) return false;
    if (/asterisk|marked with|indicat|denote|all fields|means required|required\s+fields?\b|=\s*required\b|^\W*\*\s*[:\-]?\s*required\b/i.test(text)) return false;
    if (anc.getAttribute("aria-required") === "true") return true;
    for (let i = 0; i < all.length; i++) {
      const m = all[i] as HTMLElement;
      if (skipped.has(m)) continue;
      const tg = m.tagName.toLowerCase();
      const hook = `${m.getAttribute("data-test-role") || ""} ${typeof m.className === "string" ? m.className : ""}`;
      const leaf = m.children.length === 0;
      const lt = leaf ? String(m.textContent || "").replace(/\s+/g, " ").trim() : "";
      // "*", "Required", "(required)", or an inline "* Required" badge (a block legend sentence of the
      // same words was skipped above, so one that reaches here sits beside the heading).
      const mark = (leaf && (lt === "*" || /^\*?\s*\(?required\)?\s*\*?$/i.test(lt)))
        || /\brequired[-_]?(indicator|marker|mark|asterisk|star)\b/i.test(hook)
        || (tg === "abbr" && /required/i.test(m.getAttribute("title") || ""))
        || (leaf && lt.length <= 200 && /\S\s*\*$/.test(lt));
      if (!mark) continue;
      if (getComputedStyle(m).visibility === "hidden") continue;
      // A MARK INSIDE A NOTATION SENTENCE IS NO SLOT'S MARK, WHATEVER ITS WORDING (PR #395 re-check 2,
      // R2). "Fields marked <span>*</span> are required", "Items marked * are mandatory", "(*)
      // Required", "Items with * must be completed", "* Required to submit": a list of legend
      // sentences loses to the next portal's wording, so read the mark's POSITION in its own sentence
      // (the shown text of its nearest block ancestor, at most this block). A slot's own "*" follows
      // its caption's words, with at most a bare requirement word between it and the end of its block
      // ("Site Plan *", "Site Plan * Required"). A legend's "*" is talked about:
      //   - it OPENS its sentence and a requirement word follows ("* Required", "(*) Required");
      //   - a connector and a requirement word follow ("* = required", "* are mandatory", "* is
      //     required", "* indicates a mandatory item");
      //   - a requirement word follows and the sentence goes on ("* Required. Max 10 MB", "* Required
      //     to submit", "* must be completed");
      //   - a verb leads into it ("marked", "denoted", "flagged", "indicated", "identified", with an
      //     optional "with / by / an"), or a requirement word just before it ("Required fields (*)").
      // A requirement word beside a "*" read that way is the same legend's ("Fields marked * are
      // <b>required</b>"); a "* Required" badge or "Required" word with words AFTER it in its block
      // stands in front of the next caption, as a legend does. When unsure, false.
      let blk: Element = anc;
      for (let up = m.parentElement; up && up !== anc; up = up.parentElement) {
        if (!/^(inline|contents)/.test(getComputedStyle(up).display)) { blk = up; break; }
      }
      let before = "";
      let after = "";
      const tw: TreeWalker = (anc.ownerDocument || document).createTreeWalker(blk, 4);
      for (let t: Node | null = tw.nextNode(); t; t = tw.nextNode()) {
        const p: HTMLElement | null = t.parentElement;
        if (!p || m.contains(p) || (p !== anc && skipped.has(p))) continue;
        if (m.compareDocumentPosition(t) & 4) after += ` ${t.nodeValue || ""}`;
        else before += ` ${t.nodeValue || ""}`;
      }
      const mText = String(m.textContent || "").replace(/\s+/g, " ").trim();
      const starAt = mText.indexOf("*");
      let notation = false;
      if (/\b(?:required|mandatory)\b/i.test(mText) && /[a-z]/i.test(after)) notation = true;
      else if (starAt >= 0) {
        // The mark carries the star: what follows it, and what leads into it.
        const pre = `${before} ${mText.slice(0, starAt)}`;
        const post = `${mText.slice(starAt + 1)} ${after}`;
        const lr = post.match(/^[\s)\]:\-]*(?:required|mandatory|must|compulsory|needed)\b([\s\S]*)$/i);
        notation = /^[\s)\]:\-]*(?:=|(?:is|are|indicates?|denotes?|means|signifies)\s+(?:an?\s+|the\s+)?(?:required|mandatory|must|compulsory|needed)\b)/i.test(post)
          || (!!lr && (!/[a-z]/i.test(pre) || /[a-z]/i.test(lr[1])))
          || /\b(?:marked|denoted|flagged|indicated|identified)(?:\s+(?:with|by))?(?:\s+(?:an?|the))?(?:\s+(?:red|asterisk))?\s*[(\[]?\s*$/i.test(pre)
          || /\b(?:required|mandatory)\b(?:\s+\w+){0,2}\s*[(\[]?\s*$/i.test(pre);
      } else if (/\*/.test(`${before} ${after}`)) {
        // A requirement word (or a star-less hook) beside a star in its block: the star's reading.
        const s = before.lastIndexOf("*");
        if (s < 0) notation = true;
        else {
          const pre = before.slice(0, s);
          notation = !/[a-z]/i.test(pre) || /[a-z=]/i.test(before.slice(s + 1))
            || /\b(?:marked|denoted|flagged|indicated|identified)(?:\s+(?:with|by))?(?:\s+(?:an?|the))?(?:\s+(?:red|asterisk))?\s*[(\[]?\s*$/i.test(pre)
            || /\b(?:required|mandatory)\b(?:\s+\w+){0,2}\s*[(\[]?\s*$/i.test(pre);
        }
      }
      if (notation) continue;
      return true;
    }
  }
  return false;
}

/**
 * Every visible required control still empty on the current page.
 *
 * Deliberately conservative about FALSE positives: a warning that fires on a correctly
 * filled page trains the operator to ignore the warning, which is worse than not having
 * one. Every widening below is paired with a bound, and the smoke drives both directions.
 */
export async function sweepEmptyRequiredControls(
  page: Page,
): Promise<{ empty: EmptyRequired[]; requiredSeen: string[]; unreadable?: true }> {
  if (!page || typeof page.evaluate !== "function") return { empty: [], requiredSeen: [] };
  // The page runs the sweep with THE answered-reading (controlReadsUnanswered) handed in as source —
  // the same function text a single-control caller evaluates. The __name shim first: tsx/esbuild
  // wraps the sweep's inner arrow functions in __name(…) calls the page does not define.
  const swept = await page.evaluate(
    `globalThis.__name = globalThis.__name || function (fn) { return fn; };\n(${sweepInPage.toString()})(${controlReadsUnanswered.toString()}, ${JSON.stringify(SWEPT_BLANK_ATTR)}, null, ${requiredMarkNearInPage.toString()})`,
  ).catch(() => null) as { empty: EmptyRequired[]; requiredSeen: string[] } | null;

  // NORMALISE BEFORE RETURNING. The .catch above absorbs a page that throws, but not a page
  // that RESOLVES with something else — a stub, a page mid-navigation, an evaluate the portal
  // interrupted. This is a diagnostic: the worst it may ever do is report nothing. Iterating
  // an undefined here would abort a filing that was otherwise going fine, which is the only
  // outcome worse than a missing warning.
  // #568: …and SAYS it reported nothing because it could not read the page (`unreadable`). Every
  // diagnostic caller ignores the flag as before; the approved final-submit click refuses on it,
  // because "could not tell" is never "nothing is empty".
  return {
    empty: Array.isArray(swept?.empty) ? swept.empty : [],
    requiredSeen: Array.isArray(swept?.requiredSeen) ? swept.requiredSeen : [],
    ...(!swept || !Array.isArray(swept.empty) ? { unreadable: true as const } : {}),
  };
}

/** The attribute pinEmptyRequiredControl stamps on the one control it pins. */
export const PINNED_CONTROL_ATTR = "data-al-unrec";

/**
 * PIN THE ONE EMPTY REQUIRED CONTROL THE SWEEP NAMES `name` — by the sweep's own reading, not by
 * re-resolving the name (PR #353 round 3).
 *
 * The replay's answer to a required control its recipe never recorded wrote by LABEL: an ordinal
 * among same-label controls, resolved through a case-insensitive SUBSTRING label match. With no ids,
 * "Disconnect Switch Model".nth(1) landed on "Disconnect Switch Model Notes" (an optional textarea
 * between a filled namesake and the empty one), wrote the AC part there, left the required box blank
 * and reported it answered. A label resolves to a SET; the sweep found an ELEMENT.
 *
 * So the page runs the sweep itself, and every visible, required, unanswered control whose sweep
 * name (cleaned exactly as the sweep's list is) equals `name` is collected at the point the sweep
 * would list it. Exactly one → it is stamped `data-al-unrec="<token>"` (any earlier stamp is cleared
 * first) and 1 is returned. None, or several the name cannot tell apart → nothing is stamped and the
 * count is returned: the caller types nothing. The page is otherwise untouched.
 */
export async function pinEmptyRequiredControl(page: Page, name: string, token: string): Promise<number> {
  if (!page || typeof page.evaluate !== "function") return 0;
  const pin = JSON.stringify({ name: String(name ?? ""), token: String(token ?? ""), attr: PINNED_CONTROL_ATTR });
  const res = await page.evaluate(
    `globalThis.__name = globalThis.__name || function (fn) { return fn; };\n(${sweepInPage.toString()})(${controlReadsUnanswered.toString()}, null, ${pin}, ${requiredMarkNearInPage.toString()})`,
  ).catch(() => null) as { pinned?: unknown } | null;
  return typeof res?.pinned === "number" ? res.pinned : 0;
}

/** The sweep, as the page runs it. `unanswered` is controlReadsUnanswered (see the caller). `BLANK`
 *  is SWEPT_BLANK_ATTR, or null when pinning: a pin leaves the sweep's blank tags as they were. `pin`,
 *  when given, is pinEmptyRequiredControl's request: the sweep's own list is not returned then. */
const sweepInPage = (
  unanswered: (el: Element) => boolean,
  BLANK: string | null,
  pin?: { name: string; token: string; attr: string } | null,
  // requiredMarkNearInPage: a required marker in the block a radio group or a file slot sits in.
  markedNear?: ((el: Element) => boolean) | null,
): { empty: Array<{ name: string; why: string; handed?: Array<{ next: string; unattributed: string }>; file?: boolean }>; requiredSeen: string[]; pinned?: number } => {
  {
    if (BLANK) for (const el of Array.from(document.querySelectorAll(`[${BLANK}]`))) el.removeAttribute(BLANK);
    // TWO GRADES OF COMPLAINT, BECAUSE ONE OF THEM IS ALSO ORDINARY PROSE.
    //
    // "This field is required" is a portal refusing a filing. "Please select an option" is
    // equally often the INSTRUCTION above a group — and portals are full of instructions.
    // Treating the second as evidence manufactures blanks on correct pages, and this sweep
    // now gates two things that must not be jammed: a benchmark verdict, and
    // pageIsPassThrough, which decides whether replay may click on. So the soft phrasings
    // must LOOK like errors — an alert role, an error-ish class, or red text — to count.
    const HARD = /this field is required|required field|field is (mandatory|required)|must be (provided|entered|selected)|cannot be (blank|empty)|is required\b/i;
    const SOFT = /please (select|enter|choose|provide|complete)/i;
    // A LEGEND IS NOT A COMPLAINT. Nearly every form carries one — "All Information
    // indicated with a red * (asterisk) is required" — and it matches `is required` exactly
    // as a real validation message does, while referring to no field at all. Ameren's live
    // run reported that sentence as a blank required field: a fabricated gap, on a page that
    // may have been complete. Legends describe the form's notation; complaints name a
    // failure. The tell is the notation talk.
    const LEGEND = /asterisk|marked with|indicat(e|es|ed|ing)\b|denotes?\b|all information|all fields|fields? marked|red \*|^\s*\*|\*\s*=|means required/i;
    // NOR IS AN ADVISORY NOTE A COMPLAINT. Oregon ePermitting's attachment page carries
    // "Please note: Plan review is required for some services" — prose about the PROCESS, not
    // about any control on the page. It matched `is required`, was reported as a blank
    // required field, and because pageIsPassThrough shares this sweep it also stopped replay
    // clicking through. A sentence that opens by addressing the reader is telling them
    // something, not refusing their filing.
    const ADVISORY = /^\s*(please note|note|notice|important|reminder|attention)\b[:,]?/i;
    const COMPLAINT = new RegExp(`${HARD.source}|${SOFT.source}`, "i");
    const out: Array<{ name: string; why: string; handed?: Array<{ next: string; unattributed: string }>; file?: boolean }> = [];
    const requiredSeen: string[] = [];
    const tidy = (name: string): string => String(name || "").replace(/\s*\*\s*$/, "").replace(/\s+/g, " ").trim().slice(0, 70);
    // ONE ENTRY PER NAME, BUT EVERY COMPLAINT IT WAS HANDED (#327). Two upload rows captioned
    // "Attachment *" are one entry; when the second one is the slot a complaint went to, dropping
    // its `handed` with the duplicate lost the complaint the moment the held read-back discharged
    // "Attachment", and the PSE draft was created with Customer phone blank. So a same-name entry
    // takes the newcomer's hand-offs too — and stays a FILE entry only while every control under
    // the name is a file box. The control's blank tag (SWEPT_BLANK_ATTR) is set from the same
    // `tidy` call as the entry's name: the re-assert compares the two.
    const push = (name: string, why: string, el?: Element, handed?: Array<{ next: string; unattributed: string }>, file = false): void => {
      const clean = tidy(name);
      if (!clean) return;
      if (BLANK && el && !el.hasAttribute(BLANK)) el.setAttribute(BLANK, clean);
      const had = out.find((o) => o.name === clean);
      if (!had) { out.push({ name: clean, why, ...(handed && handed.length ? { handed } : {}), ...(file ? { file } : {}) }); return; }
      if (handed && handed.length) had.handed = [...(had.handed ?? []), ...handed];
      if (!file) delete had.file;
    };
    const pinnedEls: HTMLElement[] = [];
    const orphanName = (c: HTMLElement): string => tidy(`portal reports "${(c.innerText || "").replace(/\s+/g, " ").trim().slice(0, 48)}" (field could not be identified)`);

    const visible = (el: Element): boolean => {
      const r = el.getBoundingClientRect();
      return !!r && (r.width > 0 || r.height > 0);
    };

    // A HIDDEN FILE INPUT'S SLOT (PR #395 review, blocker 4). Many portals render the slot as a heading
    // and a visible Browse <button> and keep the <input type=file> display:none, the button calling
    // input.click(). The slot is what a person sees, so it is judged by its block: climb from the
    // input through ancestors that hold no other control (never past <form> / <body>) to the first one
    // with text that is not a button's (its heading). `face`: a visible button / label in that block.
    // A PICKER FACE THAT IS NO BUTTON (PR #395 re-check, Q4): "<a href class=btn>Browse</a>", "<span
    // class=btn onclick=...>Browse...</span>" - an <a> / onclick / "btn"-classed element whose words
    // are only "Browse" / "Choose file" / "Upload..." opens the hidden input just as a <button> does.
    const pickerFace = (b: HTMLElement): boolean => {
      const tg = b.tagName.toLowerCase();
      const cls = typeof b.className === "string" ? b.className : "";
      if (!(tg === "a" || b.hasAttribute("onclick") || /\b(?:btn|button)\b/i.test(cls))) return false;
      return /^(?:browse|choose|select|upload|add|attach)\b.{0,24}$/i.test((b.textContent || "").replace(/\s+/g, " ").trim());
    };
    // A FILE NAME THE SLOT OFFERS IS NOT ONE IT HOLDS (PR #395 re-check, Q4): "Download
    // authorization-form.pdf, sign it and upload it here" names a template, before anything is
    // attached. Text in a sentence (or a link whose sentence) offers a download / template / sample /
    // blank form / instructions is read for the slot's name, never as an uploaded file. A file the
    // page lists as uploaded - as a link or not - carries no such words.
    const OFFER = /\b(?:download|template|sample|blank|example|instructions?|print|fill\s+(?:out|in)|sign\s+(?:it|and))\b/i;
    const offered = (host: Element): boolean => {
      const a = host.closest("a");
      const sentence = ((a && a.parentElement) || host).cloneNode(true) as Element;
      // A listing's own Download / View BUTTON beside an uploaded file is not an offer sentence.
      for (const b of Array.from(sentence.querySelectorAll('button, [role="button"], input, a'))) {
        if (b.tagName.toLowerCase() !== "a" || /^\s*(?:download|view|open|preview|remove|delete)\s*$/i.test(b.textContent || "")) b.remove();
      }
      // The file names themselves are not the sentence's words: an uploaded "sample-layout.pdf" offers
      // nothing; "Download authorization-form.pdf" still does.
      const words = (s: string | null): string => String(s || "").replace(/[\w.()\[\]-]+\.(?:pdf|docx?|xlsx?|csv|jpe?g|png|gif|tiff?|zip|dwg|dxf)\b/gi, " ");
      return OFFER.test(words(sentence.textContent)) || (!!a && OFFER.test(words(a.textContent)));
    };
    const slotOf = (el: HTMLElement): { block: HTMLElement; text: string; face: boolean; listed: boolean } | null => {
      let face = false;
      let p = el.parentElement;
      for (let depth = 0; p && depth < 6; depth++, p = p.parentElement) {
        const tg = p.tagName.toLowerCase();
        if (tg === "form" || tg === "body" || tg === "html") return null;
        const others = Array.from(p.querySelectorAll("input:not([type=hidden]), select, textarea")).some((o) => o !== el);
        if (others) return null;
        const btns = Array.from(p.querySelectorAll('button, [role="button"], input[type="button"], label')) as HTMLElement[];
        const faces = (Array.from(p.querySelectorAll("a, [onclick], [class]")) as HTMLElement[]).filter((b) => pickerFace(b));
        if ([...btns, ...faces].some((b) => visible(b) && getComputedStyle(b).visibility !== "hidden")) face = true;
        let text = "";
        let held = "";
        const walker = document.createTreeWalker(p, 4);
        for (let t = walker.nextNode(); t; t = walker.nextNode()) {
          const host = t.parentElement;
          if (host && host.closest('button, [role="button"], script, style, template, noscript')) continue;
          if (host && faces.some((f) => f.contains(host))) continue;
          text += ` ${t.nodeValue || ""}`;
          if (host && !offered(host)) held += ` ${t.nodeValue || ""}`;
        }
        text = text.replace(/\s+/g, " ").trim();
        if (!text) continue;
        // AN UPLOADED FILE THE PAGE LISTS IN THE SLOT: a file name ("plan-set.pdf", never an accept
        // hint "(.pdf)", never a file the slot offers - `held` leaves those out), or the listing's own
        // Remove / Delete button. Never a Download / View button: a slot offers "Download template"
        // before anything is attached.
        const listed = /[A-Za-z0-9_)\]-]\.(pdf|docx?|xlsx?|csv|jpe?g|png|gif|tiff?|zip|dwg|dxf)\b/i.test(held)
          || btns.some((b) => visible(b) && /^\s*(remove|delete)\b/i.test(b.innerText || b.getAttribute("aria-label") || ""));
        return { block: p, text, face, listed };
      }
      return null;
    };
    const hiddenSlots = new Map<HTMLElement, { block: HTMLElement; text: string; face: boolean; listed: boolean }>();

    // ---- the controls in play -------------------------------------------------------
    const controls = (Array.from(document.querySelectorAll("input, select, textarea")) as HTMLElement[])
      .filter((el) => {
        const t = (el.getAttribute("type") || "").toLowerCase();
        if (["hidden", "submit", "button", "checkbox", "radio", "image", "reset"].includes(t)) return false;
        // A file input hidden behind its own visible Browse face (a styled <label> wrapping it) is a
        // slot a person sees: its face, not its own box, says it is on the page.
        if (t === "file" && !visible(el)) {
          const face = el.closest("label");
          if (face) return visible(face);
          // ...or behind a Browse <button> in its slot block (slotOf, above).
          const s = slotOf(el);
          if (!s || !s.face || !visible(s.block)) return false;
          hiddenSlots.set(el, s);
          return true;
        }
        return visible(el);
      });

    // A CONCEALED SLIVER IS ALSO MEASURED BY ITS WIDGET (#327). A bootstrap-select keeps the native
    // <select> as a 0.5 px, opacity-0 sliver at left:50% of the widget, so its own box puts it
    // half a widget to the right of where a person sees the field: a complaint under the widget's
    // left edge was never "under" it, and lost to whatever sat nearer on the complaint's line. A
    // control that thin, or invisible and small, is ALSO judged by the nearest ancestor a person
    // can see (at least 20 x 10 px) — never by one that holds another visible control, which is a
    // row or a form, not this control's widget.
    //
    // "ALSO", NOT "INSTEAD": THE WIDGET BOX MAY ONLY BRING A SLIVER NEARER. That ancestor is a
    // guess at the widget, and for select2 it is a bad one: select2's face is the hidden select's
    // SIBLING, so the nearest box is the whole form-group — the label above, and the complaint and
    // help text below. Judged by that box alone, a Bootstrap 4 Utility (one help line under
    // "This field is required.") ends 42 px below its own complaint, past the -40 bound, and the
    // complaint went to the filled "Service address" above and was dropped: the PSE draft was
    // created with Utility blank. So were a crispy-forms wrapper, two help lines, a 450 px inline
    // caption (the box starts at the row's left edge, past the 420 px column bound) and a float
    // wrapper that collapses and climbs to a radio fieldset. So a sliver is judged by its OWN rect
    // and its widget box, and wherever it is measured (range, distance, beside, ownedBelow) the
    // nearer of the two counts.
    //
    // FOR AN EMPTY CONTROL ONLY. A FILLED select2 with no per-field wrapper climbs to the whole
    // fieldset, and that box held "This field is required." at the fieldset's foot — for an
    // unticked checkbox or an unmarked Yes/No this sweep cannot see. Pass 1 handed the complaint
    // to the filled Utility, a filled claimant drops it, and the stamped PSE draft was created
    // where main reports the complaint unattributed. So pass 1 (filled controls) measures each by
    // its own rect, exactly main's rule, and never drops a complaint main reports.
    const rectsOf = (el: HTMLElement): DOMRect[] => {
      const r = el.getBoundingClientRect();
      const sliver = r.width < 4 || r.height < 4 || (Number(getComputedStyle(el).opacity) === 0 && (r.width < 20 || r.height < 10));
      if (!sliver) return [r];
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (controls.some((o) => o !== el && p!.contains(o))) break;
        const pr = p.getBoundingClientRect();
        if (pr.width >= 20 && pr.height >= 10) return [r, pr];
      }
      return [r];
    };
    const rects = new Map<HTMLElement, DOMRect[]>(controls.map((el) => [el, rectsOf(el)]));

    // ---- complaint messages, attributed by PROXIMITY --------------------------------
    // Leaf-most matching elements only: an ancestor whose text merely CONTAINS the message
    // is the container, not the message, and using it puts the anchor in the wrong place.
    const complaints = (Array.from(document.querySelectorAll("span, div, p, li, label, strong, em, small, td")) as HTMLElement[])
      .filter((el) => {
        const own = (el.innerText || "").replace(/\s+/g, " ").trim();
        if (!own || own.length > 120 || !COMPLAINT.test(own)) return false;
        if (LEGEND.test(own) || ADVISORY.test(own)) return false;
        if (Array.from(el.children).some((c) => COMPLAINT.test(((c as HTMLElement).innerText || "")))) return false;
        if (!visible(el)) return false;
        if (HARD.test(own)) return true;
        // Soft phrasing: only an element DRESSED as an error counts. Anything else is the
        // page telling a person what to do, not evidence that they failed to do it.
        const marks = `${el.className || ""} ${el.id || ""} ${el.getAttribute("role") || ""} ${el.getAttribute("aria-live") || ""}`;
        if (/error|invalid|danger|warning|alert|validation|required/i.test(marks)) return true;
        const rgb = (getComputedStyle(el).color || "").match(/\d+/g) || [];
        const r = Number(rgb[0] || 0), g = Number(rgb[1] || 0), b = Number(rgb[2] || 0);
        return r > 110 && r > g * 1.6 && r > b * 1.6;
      });

    // IS THIS CONTROL ANSWERED? Needed before attribution, not after — see below.
    const emptyish = new Set<HTMLElement>();
    for (const el of controls) {
      if (unanswered(el)) emptyish.add(el);
    }

    const claimed = new Set<HTMLElement>();
    // Each complaint a control was handed, with the next-nearest empty control (see `handed`).
    const handedTo = new Map<HTMLElement, Array<{ next: HTMLElement | null; unattributed: string }>>();
    for (const c of complaints) {
      const cr = c.getBoundingClientRect();
      // A FIELD THAT HOLDS THE COMPLAINT UNDER ITSELF OUTRANKS ANY NEIGHBOUR'S "BESIDE" (#327).
      //
      // The beside rule below zeroes the vertical distance of a control the complaint sits just
      // right of, on its own line. Without this bound it also handed "This field is required."
      // UNDER an empty Customer phone to the upload slot ending to its left on the complaint's
      // line — a slot the run had uploaded to, so the held-upload read-back discharged it, the
      // complaint with it, and the PSE draft was created with Customer phone blank (main stopped).
      // So when an EMPTY control sits directly above the complaint, aligned with it, holding the
      // complaint inside its own box, nothing gets the beside discount and plain distance decides.
      //
      // "Aligned" is a window, not |dleft| <= 12: a complaint indented 20 to 40 px under its field
      // is still that field's. And the window is CAPPED at 48 px: a full-width box above (a notes
      // textarea, a Bootstrap .form-control-file slot) must not cancel a real beside complaint —
      // without the cap requiredBlank's "Additional notes" misattribution comes back, and so does
      // the draft created under a wide held slot (draftSubmitClick heldAboveMeter).
      const ownedBelow = controls.some((el) => emptyish.has(el) && rects.get(el)!.some((er) => {
        const dy = cr.top - er.bottom;
        return dy >= -2 && dy <= 90 && cr.left >= er.left - 12 && cr.left <= er.left + Math.min(48, Math.max(12, er.width / 3));
      }));
      // AN EMPTY FIELD IS THE ONLY THING "THIS FIELD IS REQUIRED" CAN MEAN.
      //
      // Pure proximity gave the message to the wrong control and lost it: on PacifiCorp's
      // "Qty [18] [Please select...]" row the complaint sits under the row, and the QUANTITY
      // is fractionally nearer than the empty model select beside it. Attributed to a field
      // that already has a value, the complaint evaporates — which is precisely what the
      // live run did, and why a filing missing its module model scored `replayed_clean`.
      // So: consider answered controls only if no unanswered one is in range.
      let best: HTMLElement | null = null;
      let bestD = Infinity;
      // The runner-up among the EMPTY controls, so a caller that discharges `best` can re-attribute.
      let next: HTMLElement | null = null;
      let nextD = Infinity;
      for (const pass of [0, 1]) {
        for (const el of controls) {
          if (pass === 0 && !emptyish.has(el)) continue;
          // The nearer of a sliver's own rect and its widget box (rectsOf, above) — for an EMPTY
          // control only. A FILLED one (pass 1) is judged by its own rect, exactly main's rule.
          let d = Infinity;
          for (const er of (pass === 0 ? rects.get(el)! : rects.get(el)!.slice(0, 1))) {
            // A validation message sits BELOW or beside its field, never far above it, and
            // never in another column. Both bounds keep one complaint from claiming a page.
            const dy = cr.top - er.bottom;
            if (dy < -40 || dy > 90) continue;
            if (Math.abs(cr.left - er.left) > 420) continue;
            // BESIDE IS NOT FARTHER THAN BELOW (#327). A message on the SAME LINE, just after its
            // field, overlaps it vertically, so |dy| charged it the field's whole height — and an
            // empty box ending exactly where the message's line begins, far to the left, won by
            // under a pixel: requiredBlank.dom.smoke's "This field is required." beside the empty
            // inverter Manufacturer was blamed on the optional "Additional notes" box above it
            // whenever the fonts wrapped that box onto the line above (since 3817c24d). Only a
            // message to the RIGHT of the field counts as beside it; one that merely shares a
            // line with a control further right is still measured as before. And never when an
            // empty field holds the complaint under itself (ownedBelow, above).
            const beside = !ownedBelow && cr.top < er.bottom && cr.bottom > er.top && cr.left >= er.right - 4;
            d = Math.min(d, (beside ? 0 : Math.abs(dy)) + Math.abs(cr.left - er.left) / 8);
          }
          if (d === Infinity) continue;
          if (d < bestD) {
            if (pass === 0) { next = best; nextD = bestD; }
            bestD = d; best = el;
          } else if (pass === 0 && d < nextD) { nextD = d; next = el; }
        }
        if (best) break;
      }
      if (best) {
        claimed.add(best);
        (handedTo.get(best) ?? handedTo.set(best, []).get(best)!).push({ next: emptyish.has(best) ? next : null, unattributed: orphanName(c) });
        continue;
      }
      // COULD NOT ATTRIBUTE IT — say so rather than drop it. The portal is refusing the
      // filing; not knowing which field is a reason to report harder, not to go quiet.
      push(orphanName(c), "unattributed-complaint");
    }

    // ---- requiredness and emptiness -------------------------------------------------
    // How the page captions a control, and the name it is reported under. One reading, shared by
    // the report and by `handed` (a complaint's runner-up must be named as the report names it,
    // or a caller cannot tell it from a held slot).
    // A BOX'S TEXT WITHOUT THE PAGE'S LEGEND (PR #395 re-check, Q3). In a flat panel the one
    // container a control sits in may also hold the form's legend - "<p><span>*</span> Required</p>"
    // or "* = required" - and its "*" read as this control's asterisk. A descendant laid out as its own
    // block (display not inline) whose whole text is an asterisk plus notation words only is the
    // form's notation: dropped here, the same reading requiredMarkNearInPage skips. An inline
    // "* Required" badge beside a caption stays.
    const LEGEND_SENTENCE = /^[\s=:\-]*(?:(?:indicates?|denotes?|means|is|are|=)\s+)?(?:an?\s+)?(?:required|mandatory)(?:\s+(?:fields?|items?|information|questions?|documents?|entries))?[\s.:!]*$/i;
    const legendFree = (box: HTMLElement): string => {
      let t = box.innerText || "";
      for (const e of Array.from(box.querySelectorAll("*")) as HTMLElement[]) {
        const et = (e.innerText || "").replace(/\s+/g, " ").trim();
        if (!et || et.length > 80 || et.indexOf("*") < 0 || /^inline/.test(getComputedStyle(e).display)) continue;
        if (LEGEND_SENTENCE.test(et.replace(/\*/g, " "))) t = t.replace(e.innerText || "", " ");
      }
      return t.replace(/\s+/g, " ").trim();
    };
    // (Helm review of e758e3ff) legendFree shapes a NAME only. Whether a control is REQUIRED reads the
    // container's whole text, as main always has: a control's own hint is written exactly like the
    // form's legend ("<div>* Required</div>"), so dropping it turned required controls optional. The
    // cost is main's own over-read (an optional control beside a block legend in a one-control panel
    // is named for a person) — the safe direction.
    const captionOf = (el: HTMLElement): { labelText: string; containerText: string; rawContainerText: string } => {
      const id = el.getAttribute("id") || "";
      const forLbl = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
      const wrapLbl = el.closest("label");
      const byAria = (el.getAttribute("aria-labelledby") || "")
        .split(/\s+/).filter(Boolean)
        .map((r) => (document.getElementById(r) || { textContent: "" }).textContent || "").join(" ");
      const labelText = [
        (forLbl && (forLbl as HTMLElement).textContent) || "",
        byAria,
        (wrapLbl && wrapLbl !== (el as unknown as Element) && (wrapLbl as HTMLElement).textContent) || "",
        el.getAttribute("aria-label") || "",
      ].map((s) => s.replace(/\s+/g, " ").trim()).find(Boolean) || "";

      // THE ASTERISK NEED NOT LIVE IN A <label>. When the control's own small container
      // holds exactly one control, that container's text is this control's caption
      // whatever element it happens to be written in.
      const container = el.closest('[class*="form-group"], [class*="field"], [class*="row"], li, tr, dd, p, div');
      const ownsOne = !!container && container.querySelectorAll("input, select, textarea").length === 1;
      const containerText = ownsOne ? legendFree(container as HTMLElement) : "";
      const rawContainerText = ownsOne ? ((container as HTMLElement).innerText || "").replace(/\s+/g, " ").trim() : "";
      return { labelText, containerText, rawContainerText };
    };
    const nameOf = (el: HTMLElement): string => {
      const { labelText, containerText } = captionOf(el);
      // A hidden file slot behind a Browse button is named by its slot's heading (slotOf), not by the
      // "Browse" face its own small container reads as.
      const slot = hiddenSlots.get(el);
      if (slot && !labelText) return slot.text;
      return labelText
        || (containerText && containerText.length <= 90 ? containerText : "")
        || el.getAttribute("aria-label")
        || el.getAttribute("placeholder")
        || el.getAttribute("name")
        || "(unlabelled control)";
    };
    for (const el of controls) {
      const { labelText, containerText, rawContainerText } = captionOf(el);
      const asterisk = /\*/.test(labelText) || (rawContainerText.length <= 160 && /\*/.test(rawContainerText));
      // A FILE SLOT'S ASTERISK MAY SIT WITH ITS HEADING, wrappers above the input (requiredMarkNearInPage).
      const fileSlot = el.tagName === "INPUT" && (el.getAttribute("type") || "").toLowerCase() === "file";

      const required = el.hasAttribute("required")
        || el.getAttribute("aria-required") === "true"
        || asterisk
        || claimed.has(el)
        || (fileSlot && !!markedNear && markedNear(el));
      if (!required) continue;
      // EVERY REQUIRED CONTROL, not only the empty ones. "Nothing was left blank" is only
      // half an answer: it cannot distinguish a page where twenty required fields were all
      // filled from one where the portal asked for nothing. The operator's question — is
      // everything this permit needs actually present — needs the denominator.
      {
        const seenName = (labelText
          || (hiddenSlots.has(el) ? hiddenSlots.get(el)!.text : "")
          || (containerText && containerText.length <= 90 ? containerText : "")
          || el.getAttribute("aria-label") || el.getAttribute("name") || "").replace(/\s*\*\s*$/, "").replace(/\s+/g, " ").trim().slice(0, 70);
        if (seenName && !requiredSeen.includes(seenName)) requiredSeen.push(seenName);
      }

      // "Filled" must mean filled — controlReadsUnanswered, the one reading.
      if (!unanswered(el)) continue;
      // A hidden slot whose block lists an uploaded file is filled: an async-upload portal clears the
      // input once the file is sent and shows the file name in the slot instead.
      if (hiddenSlots.get(el)?.listed) continue;

      const handed = (handedTo.get(el) ?? []).map((h) => ({ next: h.next ? tidy(nameOf(h.next)) : "", unattributed: h.unattributed }));
      const isFile = el.tagName === "INPUT" && (el.getAttribute("type") || "").toLowerCase() === "file";
      const name = nameOf(el);
      push(name, claimed.has(el) ? "complaint" : el.hasAttribute("required") || el.getAttribute("aria-required") === "true" ? "attribute" : "asterisk", el, handed, isFile);
      // THE PIN (pinEmptyRequiredControl): this very element, at the point the sweep lists it.
      if (pin && tidy(name) === pin.name) pinnedEls.push(el);
    }

    if (pin) {
      document.querySelectorAll(`[${pin.attr}]`).forEach((e) => e.removeAttribute(pin.attr));
      if (pinnedEls.length === 1) pinnedEls[0].setAttribute(pin.attr, pin.token);
      return { empty: [], requiredSeen: [], pinned: pinnedEls.length };
    }

    // ---- unanswered required radio GROUPS -------------------------------------------
    // A single unchecked radio is not a blank; a group where nothing is checked is exactly
    // one. PGE's required "disconnect within 10 feet" pair sat unanswered while this sweep
    // reported a clean page.
    // A STYLED GROUP (PR #395 review, blocker 4): the inputs display:none, each answered through a
    // sibling <label for> face. The group is judged by its inputs' checked state whatever their own
    // visibility, when a face a person sees is there. A group in a hidden section has no visible face
    // and stays out, as before.
    const radios = (Array.from(document.querySelectorAll("input[type=radio]")) as HTMLInputElement[])
      .filter((el) => visible(el) || !!el.closest("label") || Array.from(el.labels ?? []).some((l) => visible(l)));
    const groups = new Map<string, HTMLInputElement[]>();
    for (const r of radios) {
      const key = r.getAttribute("name") || (r.getAttribute("id") || "").replace(/_\d+$/, "");
      if (!key) continue;
      (groups.get(key) ?? groups.set(key, []).get(key)!).push(r);
    }
    // A GROUP WHOSE OWN CONTAINER ASKS NOTHING TAKES ITS ROW'S CAPTION (#363).
    //
    // The rule below reads requiredness from the smallest element holding every radio. PowerClerk's
    // row layout puts the question and its asterisk in one div and the radios in a sibling
    // `div.mb-3`: "<div><label>Disconnect within the stated distance?</label><span> * </span></div>
    // <div class="mb-3">(o) Yes (o) No</div>". That container's text is "Yes No", so the group was
    // never reported, and the stamped draft Submit (#354) was clicked with it blank.
    //
    // So when the container holds nothing but the options, the question is looked for outside it:
    // a <label for> naming the container, its radiogroup or a member (never an option's own label),
    // the container's or radiogroup's aria-labelledby, else the nearest preceding sibling with text,
    // climbing only through ancestors that hold no other control. Bounded both ways: a container
    // that already carries its own question never borrows a neighbour's (a section heading above a
    // captioned group is not its caption), and the climb stops at the first sibling or ancestor that
    // holds another control (that is the previous field, not this one's caption). A legend ("* means
    // required") is never a caption. "" when there is none.
    const rowCaptionOf = (cont: HTMLElement, members: HTMLInputElement[]): string => {
      const flat = (s: string): string => s.replace(/\s+/g, " ").trim();
      const optionLabels = members.flatMap((r) => Array.from(r.labels ?? []))
        .filter((l) => cont.contains(l) || !!l.querySelector("input[type=radio]"));
      let own = flat(cont.innerText || "");
      for (const l of optionLabels) own = own.replace(flat((l as HTMLElement).innerText || ""), " ");
      // What is left once the options are read off: a question if anything but yes/no-ish words.
      if (own.replace(/\b(yes|no|n\/?a|true|false|unknown|other)\b/gi, "").replace(/[\s*:.,;()/-]+/g, "")) return "";
      const usable = (t: string): string => (t && t.length <= 300 && !LEGEND.test(t) ? t : "");
      const radiogroup = members[0].closest('[role="radiogroup"]') as HTMLElement | null;
      const ids = [cont.id, radiogroup?.id ?? "", ...members.map((r) => r.id)].filter(Boolean);
      for (const id of ids) {
        for (const l of Array.from(document.querySelectorAll(`label[for="${CSS.escape(id)}"]`)) as HTMLElement[]) {
          if (cont.contains(l) || l.querySelector("input[type=radio]")) continue;
          // The label and the asterisk beside it in the same row: "<label>Q</label><span> * </span>".
          const row = l.parentElement && !l.parentElement.contains(cont)
            && !l.parentElement.querySelector("input:not([type=hidden]), select, textarea") ? l.parentElement : l;
          const t = usable(flat(row.innerText || ""));
          if (t) return t;
        }
      }
      for (const host of [cont, radiogroup]) {
        const refs = (host?.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
        const t = usable(flat(refs.map((r) => (document.getElementById(r) as HTMLElement | null)?.innerText || "").join(" ")));
        if (t) return t;
      }
      const memberSet = new Set<Element>(members);
      const isControl = (el: Element): boolean => el.matches("input:not([type=hidden]), select, textarea") && !memberSet.has(el);
      const otherControl = (el: Element): boolean => Array.from(el.querySelectorAll("input:not([type=hidden]), select, textarea"))
        .some((c) => !memberSet.has(c));
      let node: HTMLElement = cont;
      for (let depth = 0; depth < 4; depth++) {
        let sib = node.previousElementSibling as HTMLElement | null;
        while (sib && !flat(sib.innerText || "") && !isControl(sib) && !otherControl(sib)) sib = sib.previousElementSibling as HTMLElement | null;
        if (sib) {
          if (isControl(sib) || otherControl(sib)) return "";
          return usable(flat(sib.innerText || ""));
        }
        const up = node.parentElement;
        if (!up || up === document.body || otherControl(up)) return "";
        node = up;
      }
      return "";
    };
    for (const [, members] of groups) {
      if (members.length < 2 || members.some((r) => r.checked)) continue;
      let cont: HTMLElement | null = members[0].parentElement;
      while (cont && cont !== document.body && !members.every((r) => cont!.contains(r))) cont = cont.parentElement;
      if (!cont || cont === document.body) continue;
      // Requiredness reads the container's whole text, as main does (Helm review of e758e3ff): a
      // group's own "* Required" hint is written like the form's legend. legendFree only names it.
      const text = (cont.innerText || "").replace(/\s+/g, " ").trim();
      // Required by the markup too (#362): a member's own `required` / aria-required, or its
      // radiogroup's. A required "ready to submit?" group with no asterisk read as a clean page,
      // and the stamped draft Submit was clicked past it.
      // Only a group a person could answer (Helm review of 4081f12, SF3): a member enabled and the
      // group rendered. A hidden or disabled group's markup says nothing about THIS page.
      const shownEl = (el: Element): boolean => {
        if (!visible(el)) return false;
        const cs = getComputedStyle(el);
        return cs.visibility !== "hidden" && cs.display !== "none";
      };
      const answerable = members.some((r) => !r.disabled && !r.closest("fieldset[disabled]"))
        && (members.some((r) => shownEl(r) || Array.from(r.labels ?? []).some((l) => shownEl(l))) && shownEl(cont));
      const marked = answerable && (members.some((r) => r.required || r.getAttribute("aria-required") === "true")
        || !!members[0].closest('[role="radiogroup"][aria-required="true"]'));
      const caption = answerable ? rowCaptionOf(cont, members) : "";
      // A group whose asterisk sits in its block but outside both its container and the caption read
      // above (a red * span beside the question, the fieldset's hidden legend repeating it bare) is
      // required too — requiredMarkNearInPage, the one reading the upload tagger shares.
      const markedInBlock = answerable && !!markedNear && markedNear(members[0]);
      if (!marked && !/\*/.test(text.slice(0, 200)) && !COMPLAINT.test(text) && !/\*/.test(caption) && !markedInBlock) continue;
      push((caption || legendFree(cont) || text).replace(/\s*\*\s*/g, " ").trim(), "radio-group");
    }

    // ---- an unticked REQUIRED checkbox (#362, Helm review of 4081f12, SF5) ------------
    // "I am ready to submit [ ] *" with the box unticked is a blank like any other: without this
    // a refused ready-to-submit box read as a clean page, and the stamped draft Submit was clicked
    // into the portal's own refusal (an incident, not a review stop). Markup-required only
    // (`required` / aria-required), visible and enabled — never an asterisk guess, so an optional
    // "email me updates" box is not a blank. Boxes sharing a name are ONE group (Helm review of
    // 381204a): one ticked member answers it, and an unanswered group is one blank, not one per box.
    // Its own kind, "checkbox": a re-assert never re-runs another page's step into one.
    const allBoxes = Array.from(document.querySelectorAll("input[type=checkbox]")) as HTMLInputElement[];
    const groupDone = new Set<string>();
    for (const box of allBoxes) {
      const gname = box.getAttribute("name") || "";
      const mates = gname ? allBoxes.filter((b) => b.getAttribute("name") === gname) : [box];
      if (mates.length > 1) {
        if (groupDone.has(gname)) continue;
        groupDone.add(gname);
        if (mates.some((b) => b.checked)) continue;
      }
      const cb = mates.find((b) => !b.checked && !b.disabled && !b.closest("fieldset[disabled]")
        && (b.required || b.getAttribute("aria-required") === "true")
        && (visible(b) || Array.from(b.labels ?? []).some((l) => visible(l))));
      if (!cb) continue;
      const lbls = Array.from(cb.labels ?? []);
      const name = (lbls.map((l) => (l.textContent || "").replace(/\s+/g, " ").trim()).find(Boolean)
        || cb.getAttribute("aria-label") || cb.getAttribute("name") || "(unlabelled checkbox)");
      if (!requiredSeen.includes(name.slice(0, 70))) requiredSeen.push(name.slice(0, 70));
      push(name, "checkbox", cb);
    }

    return { empty: out.slice(0, 14), requiredSeen: requiredSeen.slice(0, 120) };
  }
};
