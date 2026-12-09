// WIDGET CORPUS — ADDRESS / RECORD LOOKUP WIDGETS, SET B (owner goal 2026-11-25: "it must be able to
// go through and learn without needing to go back and code it again").
//
// Each widget below is a faithful SYNTHETIC replica of a mainstream library's real DOM and behaviour
// (where the typed text goes, how rows render, how the pick is stored, async loading, what happens to
// the placeholder / the box after a pick). No portal's text, names, addresses or ids: invented streets
// in an invented city only. Every replica keeps its own GROUND TRUTH in the page (what the form would
// post: a hidden input, the widget's state) and the server logs what Next actually sent.
//
//   react-select   v5 markup: div.react-select-container > .react-select__control > value-container
//                  (placeholder div, input-container[data-value] > input#react-select-2-input
//                  role=combobox aria-autocomplete=list, NO name, aria-controls only while open);
//                  async (AsyncSelect): a "Loading..." notice, then div.react-select__option
//                  [role=option][id=react-select-2-option-N] in a menu-list[role=listbox] rendered
//                  INSIDE the container; the pick goes to <input type=hidden name=...> at the
//                  container's end, the label to div.react-select__single-value, and the INPUT IS
//                  EMPTIED (inputValue ""); blur drops any unpicked text.
//   MUI Autocomplete  v5 markup: input.MuiAutocomplete-input role=combobox aria-autocomplete=list,
//                  aria-controls=<id>-listbox only while open; the popup is a MuiPopper PORTALED TO
//                  THE END OF <body>: Paper > "Loading…" div, then ul[role=listbox] >
//                  li.MuiAutocomplete-option[role=option]; "No options" div when empty. The pick
//                  writes the label into the input; the value lives in component state (no hidden
//                  input); blur without a pick empties the input (clearOnBlur).
//   Kendo ComboBox  span.k-combobox.k-input > the ORIGINAL <input name=... data-role=combobox
//                  style=display:none> (holds the dataValueField id) + input.k-input-inner
//                  role=combobox aria-autocomplete=list aria-controls=<id>_listbox (set at init) +
//                  expand button; server filtering with a k-i-loading icon; the popup is a
//                  div.k-animation-container > div.k-popup > div.k-list > ul.k-list-ul[role=listbox] >
//                  li.k-list-item[role=option] appended to <body>; "No data found." (k-no-data).
//                  CUSTOM TEXT IS A VALUE: a blur with unmatched text writes the TEXT as the value.
//   Kendo AutoComplete  span.k-autocomplete.k-input > input.k-input-inner[name][data-role=autocomplete]
//                  role=combobox aria-autocomplete=list aria-controls=<id>_listbox; same popup; the
//                  value IS the text (no hidden input); a k-clear-value "x" once it holds text.
//   EnerGov-style  (Tyler self-service) a "Location" section: one Address box that posts NOTHING (no
//                  name), a "Search" button, then a results TABLE (Address | Parcel | Select link per
//                  row) after an async round trip with a spinner; "Select" writes the section's
//                  hidden LocationId and shows a "Selected location" card; Next refuses without it.
//   Accela-style   (ACA) "Work Location": split Street No. / Street Name boxes, a "Search" link, an
//                  ACA_GridView with a "Showing 1-N of N" caption and a "Select" link per row; Select
//                  writes the hidden RefAddressId and the read-only City / Zip; "No records found."
//
// For each widget, driven by the REAL learner / replay paths (AutoLearnAdapter.learn → applyFill →
// applyTypeaheadFill / fillTypeahead, lookupButtonPass; RecipeAdapter.fillApplication →
// fillTypeaheadStep / pickResultRowForProject) and typeaheadHeldValue for the read-back:
//   control   the replica works by hand (type, click the job's row → the job's record committed);
//   classify  (typeaheads) the box is a typeahead text field, by the extractor and by its markup;
//   fill      (typeaheads) fillTypeahead picks the job's row; the page commits the job's record;
//             typeaheadHeldValue reads the job's address back;
//   learn     the walk picks the job's row, the page commits the job's record, Next goes through;
//   replay    the recorded steps replay: the job's record committed (and, for typeaheads, ANOTHER
//             job's own record for another job);
//   near      the city lists only the house under another street direction: nothing picked,
//             nothing committed, no wrong row ever clicked — the walk stops for a person;
//   none      (typeaheads) the box offers nothing: a NAMED no-suggestions outcome, box left empty.
//   (tables)  near = the job's house number and street name listed only under OTHER directions plus a
//             neighbour (two+ candidates); a learn carries a zzfixture filing company, as live.
// Not modelled: what the libraries do on Enter (react-select / Kendo take the focused row) — the
// learner presses Enter in these boxes only when no list came back.
// Reconstructed, not copied from a library build (no react-select / MUI / Kendo in node_modules):
// the markup above follows each library's documented rendered DOM; Kendo's label wiring (the <label
// for> on the hidden original input, aria-labelledby on the visible box) is the part the Kendo
// finding rests on.
//
//   npx tsx portal-bot/src/adapters/widgetCorpus_lookups_b.dom.smoke.ts
//   WIDGETS=reactselect,mui npx tsx …   (narrow a local run; the suite runner never sets it)
import "../smokeArtifactDirs"; // hand-run safe: artifact dirs default to a temp folder, never data/
import { spawn } from "node:child_process";
import http from "node:http";
import { chromium, type Page } from "playwright";
import type { PortalRecipe, RecipeStep } from "../../../shared/src/types";
import { AutoLearnAdapter, EXTRACT_SEL, extractFieldsInPage, toExtractedField, type LearnPlanner, type LearnResult } from "./autoLearnAdapter";
import { RecipeAdapter } from "./recipeAdapter";
import { fillTypeahead, typeaheadBoxReason, typeaheadHeldValue } from "../typeaheadFill";
import { knownRedReason } from "./widgetCorpusKnownRed";

delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;

// ONE PROCESS PER WIDGET, CONCURRENTLY: a whole learn is ~60 s and each widget runs several, so the
// file re-spawns itself once per widget (its own server and browser) to stay inside the DOM runner's
// budget. A child runs with WIDGETS=<one widget>; every child's output is printed whole.
const ALL_WIDGETS = ["reactselect", "mui", "kendocombo", "kendoauto", "energov", "accela"];
if (!process.env.WIDGETS) {
  const t0 = Date.now();
  const runs = await Promise.all(ALL_WIDGETS.map((w) => new Promise<{ w: string; code: number; out: string }>((resolve) => {
    const child = spawn(process.execPath, [...process.execArgv, process.argv[1]], { env: { ...process.env, WIDGETS: w }, windowsHide: true });
    let out = "";
    child.stdout?.on("data", (d) => { out += String(d); });
    child.stderr?.on("data", (d) => { out += String(d); });
    child.on("close", (code) => resolve({ w, code: code ?? 1, out }));
    child.on("error", (e) => resolve({ w, code: 1, out: `FAIL - [${w}] could not start: ${String(e)}` }));
  })));
  for (const r of runs) console.log(r.out);
  const bad = runs.filter((r) => r.code !== 0);
  console.log(`\nwidgetCorpus_lookups_b: ${runs.length - bad.length}/${runs.length} widget process(es) passed in ${Math.round((Date.now() - t0) / 1000)} s${bad.length ? ` — failing: ${bad.map((b) => b.w).join(", ")}` : ""}`);
  console.log(bad.length ? `widgetCorpus_lookups_b.dom.smoke: ${bad.length} WIDGET(S) FAILING` : "widgetCorpus_lookups_b.dom.smoke: PASS");
  process.exit(bad.length ? 1 : 0);
}

let failures = 0;
const table: Array<{ widget: string; stage: string; ok: boolean; knownRed?: boolean; detail: string }> = [];
let current = "";
let knownRed = 0;
const check = (stage: string, ok: boolean, detail = ""): void => {
  const kr = knownRedReason(current, stage);
  table.push({ widget: current, stage, ok, knownRed: !ok && !!kr, detail: ok ? "" : detail.slice(0, 600) });
  if (ok) console.log(`  ok   - [${current}] ${stage}${kr ? "   (now passing: remove its known-red entry)" : ""}`);
  else if (kr) { knownRed++; console.log(`  known-red - [${current}] ${stage}\n         (${kr})`); }
  else { failures++; console.error(`  FAIL - [${current}] ${stage}\n         ${detail.slice(0, 1200)}`); }
};

// ---- synthetic data ----------------------------------------------------------------------------
const JOB = { street: "4821 W Quillfeather Dr", city: "Marrowvale", state: "UT", zip: "84999", house: "4821", core: "Quillfeather" };
const OTHER_JOB = { street: "77 E Brindlecove Ln", city: "Marrowvale", state: "UT", zip: "84999", house: "77", core: "Brindlecove" };
type Rec = { id: string; street: string; city: string; state: string; zip: string; parcel: string };
const rec = (id: string, street: string, parcel: string): Rec => ({ id, street, city: "MARROWVALE", state: "UT", zip: "84999", parcel });
const BOOKS: Record<string, Rec[]> = {
  exact: [
    rec("PID-1001", "4812 W QUILLFEATHER DR", "PCL-QA-1001"),
    rec("PID-1002", "4821 W QUILLFEATHER RIDGE DR", "PCL-QA-1002"),
    rec("PID-1003", "4821 W QUILLFEATHER DR", "PCL-QA-1003"),
    rec("PID-1004", "4823 W QUILLFEATHER DR", "PCL-QA-1004"),
    rec("PID-2001", "77 E BRINDLECOVE LN", "PCL-QB-2001"),
    rec("PID-2002", "77 W BRINDLECOVE LN", "PCL-QB-2002"),
  ],
  near: [
    rec("PID-3001", "4821 S QUILLFEATHER DR", "PCL-QC-3001"),
    rec("PID-3002", "4812 S QUILLFEATHER DR", "PCL-QC-3002"),
    rec("PID-3003", "77 W BRINDLECOVE LN", "PCL-QC-3003"),
  ],
  none: [],
  // The results-TABLE searches' near miss: the job's house number and street name, but only under
  // OTHER directions (and a neighbour) — two candidates, so a chooser that takes "a row in the city"
  // has something to take.
  neartable: [
    rec("PID-4001", "4821 S QUILLFEATHER DR", "PCL-QD-4001"),
    rec("PID-4002", "4821 N QUILLFEATHER DR", "PCL-QD-4002"),
    rec("PID-4003", "4823 W QUILLFEATHER DR", "PCL-QD-4003"),
  ],
};
/** The table searches are looser than a type-ahead's (a geocoder that ignores a direction letter):
 *  their near miss is the table book. */
const tableBook = (mode: string): string => (mode === "near" ? "neartable" : mode);
const DIRECTION = new Set(["n", "s", "e", "w", "ne", "nw", "se", "sw"]);
const JOB_ID = "PID-1003";
const OTHER_ID = "PID-2001";
const JOB_LABEL = "4821 W QUILLFEATHER DR, MARROWVALE, UT 84999";
const OTHER_LABEL = "77 E BRINDLECOVE LN, MARROWVALE, UT 84999";
const labelOf = (r: Rec): string => `${r.street}, ${r.city}, ${r.state} ${r.zip}`;
const toks = (s: string): string[] => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
/** The city's search: every typed word is the start of some word of the record (like the GIS lists). */
const searchBook = (mode: string, q: string, loose = false): Rec[] => {
  const words = toks(q).filter((w) => !loose || !DIRECTION.has(w));
  if (!words.length) return [];
  return (BOOKS[mode] ?? []).filter((r) => {
    const t = toks(labelOf(r));
    return words.every((w) => t.some((x) => x.startsWith(w)));
  });
};
/** Accela's search: the street number exactly and the street name's start. */
const searchSplit = (mode: string, no: string, name: string): Rec[] => {
  const n = String(no || "").trim();
  const nm = toks(name);
  if (!n || !nm.length) return [];
  return (BOOKS[mode] ?? []).filter((r) => {
    const t = toks(r.street);
    return t[0] === n.toLowerCase() && nm.every((w) => t.slice(1).some((x) => x.startsWith(w)));
  });
};

// ---- the replicas ----------------------------------------------------------------------------------
const SHELL = (title: string, widget: string, mode: string, body: string, script: string): string => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>
  body{font:14px sans-serif;margin:0;padding:16px}
  .err{color:#b00}
  .hide{display:none}
</style></head><body>
<header><a href="/home">Home</a> <span>Signed in as: Synthetic Permit Tech</span></header>
<h1>Apply for a Permit</h1><p>Step 2 of 4: Location</p>
${body}
<div id="err" class="err"></div>
<button type="button" id="next">Next</button>
<script>
var W = ${JSON.stringify(widget)}, MODE = ${JSON.stringify(mode)};
window.__T = { committed: "", picks: [], searches: [] };
function search(q, cb, delay) {
  window.__T.searches.push(q);
  fetch("/api/search?mode=" + MODE + (W === "energov" ? "&loose=1" : "") + "&q=" + encodeURIComponent(q)).then(function (r) { return r.json(); })
    .then(function (rows) { setTimeout(function () { cb(rows); }, delay || 350); });
}
function lbl(r) { return r.street + ", " + r.city + ", " + r.state + " " + r.zip; }
${script}
document.getElementById("next").addEventListener("click", function () {
  var v = window.__commit();
  if (!v) { document.getElementById("err").textContent = "Property Address is required."; return; }
  location.href = "/next?w=" + W + "&mode=" + MODE + "&v=" + encodeURIComponent(v);
});
</script></body></html>`;

// react-select v5 (AsyncSelect, classNamePrefix="react-select", name="propertyAddress").
const reactSelect = (mode: string): string => SHELL("Location", "reactselect", mode, `
<div class="field"><label id="addr-label" for="react-select-2-input">Property Address *</label>
<div class="react-select-container css-b62m3t-container" id="rs">
  <span id="react-select-2-live-region" class="css-1f43avz-a11yText-A11yText"></span>
  <span aria-live="polite" aria-atomic="false" aria-relevant="additions text" role="log" class="css-1f43avz-a11yText-A11yText" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)"></span>
  <div class="react-select__control css-13cymwt-control" style="display:flex;border:1px solid #ccc;min-height:38px;width:420px;align-items:center">
    <div class="react-select__value-container css-1fdsijx-ValueContainer" style="display:grid;flex:1;padding:2px 8px;position:relative">
      <div class="react-select__placeholder css-1jqq78o-placeholder" id="react-select-2-placeholder" style="grid-area:1/1/2/3;color:#808080">Start typing an address...</div>
      <div class="react-select__single-value css-1dimb5e-singleValue hide" style="grid-area:1/1/2/3"></div>
      <div class="react-select__input-container css-19bb58m" data-value="" style="grid-area:1/1/2/3;display:inline-grid">
        <input class="react-select__input" autocapitalize="none" autocomplete="off" autocorrect="off" id="react-select-2-input" spellcheck="false" tabindex="0" type="text" aria-autocomplete="list" aria-expanded="false" aria-haspopup="true" role="combobox" aria-describedby="react-select-2-placeholder" value="" style="color:inherit;background:0 center;opacity:1;width:100%;grid-area:1/2;font:inherit;min-width:2px;border:0;margin:0;outline:0;padding:0">
      </div>
    </div>
    <div class="react-select__indicators css-1hb7zxy-IndicatorsContainer"><span class="react-select__indicator-separator css-1u9des2-indicatorSeparator"></span>
      <div class="react-select__indicator react-select__dropdown-indicator css-1xc3v61-indicatorContainer" aria-hidden="true"><svg height="20" width="20" viewBox="0 0 20 20" aria-hidden="true" focusable="false" class="css-tj5bde-Svg"><path d="M4.516 7.548c0.436-0.446 1.043-0.481 1.576 0l3.908 3.747 3.908-3.747c0.533-0.481 1.141-0.446 1.574 0 0.436 0.445 0.408 1.197 0 1.615-0.406 0.418-4.695 4.502-4.695 4.502-0.217 0.223-0.502 0.335-0.787 0.335s-0.57-0.112-0.789-0.335c0 0-4.287-4.084-4.695-4.502s-0.436-1.17 0-1.615z"></path></svg></div></div>
  </div>
  <input name="propertyAddress" type="hidden" value="">
</div></div>`, `
var root = document.getElementById("rs");
var input = document.getElementById("react-select-2-input");
var inputContainer = root.querySelector(".react-select__input-container");
var ph = root.querySelector(".react-select__placeholder");
var sv = root.querySelector(".react-select__single-value");
var hidden = root.querySelector("input[name=propertyAddress]");
var selected = null, menu = null, timer = null, seq = 0;
function paint() {
  var iv = input.value;
  inputContainer.setAttribute("data-value", iv);
  ph.classList.toggle("hide", !!iv || !!selected);
  sv.classList.toggle("hide", !selected || !!iv);
  sv.textContent = selected ? selected.label : "";
}
function closeMenu() {
  if (menu) { menu.remove(); menu = null; }
  input.setAttribute("aria-expanded", "false");
  input.removeAttribute("aria-controls");
  input.removeAttribute("aria-activedescendant");
}
function openMenu() {
  if (!menu) {
    menu = document.createElement("div");
    menu.className = "react-select__menu css-1nmdiq5-menu";
    menu.style.cssText = "position:absolute;background:#fff;border:1px solid #ccc;width:420px;z-index:1";
    menu.innerHTML = '<div class="react-select__menu-list css-1n6sfyn-MenuList" role="listbox" aria-multiselectable="false" id="react-select-2-listbox"></div>';
    menu.addEventListener("mousedown", function (e) { e.preventDefault(); });
    root.insertBefore(menu, hidden);
  }
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-controls", "react-select-2-listbox");
  return menu.firstChild;
}
function notice(kind, text) {
  var list = openMenu();
  list.innerHTML = '<div class="react-select__menu-notice react-select__menu-notice--' + kind + ' css-1yhm4kt-' + kind + 'Message">' + text + '</div>';
}
function choose(opt) {
  selected = opt; hidden.value = opt.value; window.__T.picks.push(opt.label);
  input.value = ""; closeMenu(); paint();
}
input.addEventListener("input", function () {
  paint();
  clearTimeout(timer);
  var q = input.value.trim();
  if (!q) { closeMenu(); return; }
  notice("loading", "Loading...");
  var mine = ++seq;
  timer = setTimeout(function () {
    search(q, function (rows) {
      if (mine !== seq) return;
      if (!rows.length) { notice("no-options", "No options"); return; }
      var list = openMenu(); list.innerHTML = "";
      rows.forEach(function (r, i) {
        var o = document.createElement("div");
        o.className = "react-select__option" + (i === 0 ? " react-select__option--is-focused" : "") + " css-10wo9uf-option";
        o.id = "react-select-2-option-" + i; o.setAttribute("role", "option"); o.setAttribute("aria-disabled", "false");
        o.setAttribute("aria-selected", "false"); o.tabIndex = -1; o.style.cssText = "padding:8px 12px;cursor:default";
        o.textContent = lbl(r);
        o.addEventListener("click", function () { choose({ value: r.id, label: lbl(r) }); });
        list.appendChild(o);
      });
      input.setAttribute("aria-activedescendant", "react-select-2-option-0");
    }, 150);
  }, 200);
});
input.addEventListener("blur", function () { seq++; clearTimeout(timer); input.value = ""; closeMenu(); paint(); });
window.__commit = function () { return hidden.value; };
paint();`);

// MUI v5 Autocomplete (async: filterOptions identity, loading, clearOnBlur), id="address-lookup".
const mui = (mode: string): string => SHELL("Location", "mui", mode, `
<div class="MuiAutocomplete-root MuiAutocomplete-hasClearIcon MuiAutocomplete-hasPopupIcon css-1h51icj-MuiAutocomplete-root" style="width:420px;margin:12px 0">
  <div class="MuiFormControl-root MuiFormControl-fullWidth MuiTextField-root css-1u3bzj6-MuiFormControl-root-MuiTextField-root" style="position:relative;display:flex;flex-direction:column">
    <label class="MuiFormLabel-root MuiInputLabel-root MuiInputLabel-formControl MuiInputLabel-animated MuiInputLabel-outlined MuiFormLabel-colorPrimary MuiFormLabel-required MuiInputLabel-required css-1jy569b-MuiFormLabel-root-MuiInputLabel-root" data-shrink="false" for="address-lookup" id="address-lookup-label">Property Address<span aria-hidden="true" class="MuiFormLabel-asterisk MuiInputLabel-asterisk css-wgai2y-MuiFormLabel-asterisk"> *</span></label>
    <div class="MuiInputBase-root MuiOutlinedInput-root MuiInputBase-colorPrimary MuiInputBase-fullWidth MuiInputBase-formControl MuiInputBase-adornedEnd MuiAutocomplete-inputRoot css-154xyx0-MuiInputBase-root-MuiOutlinedInput-root" style="display:flex;align-items:center;border:1px solid #bbb;padding:6px">
      <input aria-invalid="false" autocomplete="off" id="address-lookup" required="" type="text" class="MuiInputBase-input MuiOutlinedInput-input MuiInputBase-inputAdornedEnd MuiAutocomplete-input MuiAutocomplete-inputFocused css-nxo287-MuiInputBase-input-MuiOutlinedInput-input" aria-autocomplete="list" aria-expanded="false" autocapitalize="none" spellcheck="false" role="combobox" value="" style="flex:1;border:0;outline:0">
      <div class="MuiAutocomplete-endAdornment css-p1olib-MuiAutocomplete-endAdornment">
        <button class="MuiButtonBase-root MuiIconButton-root MuiIconButton-sizeMedium MuiAutocomplete-clearIndicator css-edpqz1" tabindex="-1" type="button" aria-label="Clear" title="Clear" style="visibility:hidden">x</button>
        <button class="MuiButtonBase-root MuiIconButton-root MuiIconButton-sizeMedium MuiAutocomplete-popupIndicator css-qzbt6i-MuiButtonBase-root-MuiIconButton-root-MuiAutocomplete-popupIndicator" tabindex="-1" type="button" aria-label="Open" title="Open"><svg class="MuiSvgIcon-root MuiSvgIcon-fontSizeMedium css-i4bv87-MuiSvgIcon-root" focusable="false" aria-hidden="true" viewBox="0 0 24 24" data-testid="ArrowDropDownIcon" width="16" height="16"><path d="M7 10l5 5 5-5z"></path></svg></button>
      </div>
      <fieldset aria-hidden="true" class="MuiOutlinedInput-notchedOutline css-1d3z3hw-MuiOutlinedInput-notchedOutline" style="position:absolute;inset:0;margin:0;padding:0;border:0;pointer-events:none"><legend class="css-yjsfm1"><span>Property Address *</span></legend></fieldset>
    </div>
  </div>
</div>`, `
var input = document.getElementById("address-lookup");
var clearBtn = document.querySelector(".MuiAutocomplete-clearIndicator");
var value = null, popper = null, timer = null, seq = 0;
function closePopup() {
  if (popper) { popper.remove(); popper = null; }
  input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-controls"); input.removeAttribute("aria-activedescendant");
}
function paper() {
  if (!popper) {
    popper = document.createElement("div");
    popper.setAttribute("role", "presentation");
    popper.className = "MuiPopper-root MuiAutocomplete-popper css-1mtsuo7";
    var r = input.getBoundingClientRect();
    popper.style.cssText = "position:absolute;inset:0px auto auto 0px;margin:0;width:420px;transform:translate(" + Math.round(r.left - 6) + "px," + Math.round(r.bottom + 8 + window.scrollY) + "px);z-index:1300";
    popper.innerHTML = '<div class="MuiPaper-root MuiPaper-elevation MuiPaper-rounded MuiPaper-elevation1 MuiAutocomplete-paper css-1m8n6aa-MuiPaper-root-MuiAutocomplete-paper" style="background:#fff;border:1px solid #ddd"></div>';
    popper.addEventListener("mousedown", function (e) { e.preventDefault(); });
    document.body.appendChild(popper);   // portaled to the end of <body>
  }
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-controls", "address-lookup-listbox");
  return popper.firstChild;
}
function choose(r) {
  value = { id: r.id, label: lbl(r) }; window.__T.picks.push(value.label);
  input.value = value.label; clearBtn.style.visibility = "visible"; closePopup();
}
input.addEventListener("input", function () {
  clearTimeout(timer);
  var q = input.value.trim();
  clearBtn.style.visibility = input.value ? "visible" : "hidden";
  if (!q) { closePopup(); return; }
  paper().innerHTML = '<div class="MuiAutocomplete-loading css-1dke3t9">Loading…</div>';
  var mine = ++seq;
  timer = setTimeout(function () {
    search(q, function (rows) {
      if (mine !== seq) return;
      var p = paper();
      if (!rows.length) { p.innerHTML = '<div class="MuiAutocomplete-noOptions css-1fgkl2n">No options</div>'; return; }
      p.innerHTML = '<ul role="listbox" class="MuiAutocomplete-listbox css-ece9u5" id="address-lookup-listbox" aria-labelledby="address-lookup-label" style="list-style:none;margin:0;padding:8px 0"></ul>';
      var ul = p.firstChild;
      rows.forEach(function (r, i) {
        var li = document.createElement("li");
        li.tabIndex = -1; li.setAttribute("role", "option"); li.id = "address-lookup-option-" + i;
        li.setAttribute("data-option-index", String(i)); li.setAttribute("aria-disabled", "false"); li.setAttribute("aria-selected", "false");
        li.className = "MuiAutocomplete-option"; li.style.cssText = "padding:6px 16px;cursor:pointer";
        li.textContent = lbl(r);
        li.addEventListener("click", function () { choose(r); });
        ul.appendChild(li);
      });
    }, 150);
  }, 250);
});
input.addEventListener("blur", function () {
  seq++; clearTimeout(timer); closePopup();
  // clearOnBlur: the input shows the value's label again, or nothing.
  input.value = value ? value.label : "";
  clearBtn.style.visibility = input.value ? "visible" : "hidden";
});
clearBtn.addEventListener("click", function () { value = null; input.value = ""; clearBtn.style.visibility = "hidden"; });
window.__commit = function () { return value ? value.id : ""; };`);

// Kendo UI popup shared by ComboBox and AutoComplete (appended to <body> at init, hidden until open).
const KENDO_POPUP = `
function kendoPopup(id) {
  var anim = document.createElement("div");
  anim.className = "k-animation-container"; anim.style.cssText = "display:none;position:absolute;z-index:10002";
  anim.innerHTML = '<div class="k-list-container k-popup k-group k-reset" id="' + id + '-list" data-role="popup" style="background:#fff;border:1px solid #ccc;width:420px">'
    + '<div class="k-list k-list-md"><div class="k-no-data" style="display:none">No data found.</div><div class="k-list-content k-list-scroller" unselectable="on">'
    + '<ul class="k-list-ul" role="listbox" id="' + id + '_listbox" aria-live="off" tabindex="-1" style="list-style:none;margin:0;padding:0"></ul></div></div></div>';
  anim.addEventListener("mousedown", function (e) { e.preventDefault(); });
  document.body.appendChild(anim);
  return anim;
}
function kendoOpen(anim, box, wrap) {
  var r = wrap.getBoundingClientRect();
  anim.style.left = Math.round(r.left) + "px"; anim.style.top = Math.round(r.bottom + window.scrollY) + "px"; anim.style.display = "";
  box.setAttribute("aria-expanded", "true");
}
function kendoClose(anim, box) { anim.style.display = "none"; box.setAttribute("aria-expanded", "false"); box.removeAttribute("aria-activedescendant"); }
function kendoFill(anim, id, rows, onPick) {
  var ul = anim.querySelector("ul.k-list-ul"); ul.innerHTML = "";
  anim.querySelector(".k-no-data").style.display = rows.length ? "none" : "";
  rows.forEach(function (r, i) {
    var li = document.createElement("li");
    li.className = "k-list-item"; li.setAttribute("role", "option"); li.id = id + "_option_" + i;
    li.setAttribute("data-offset-index", String(i)); li.setAttribute("aria-selected", "false"); li.style.cssText = "padding:4px 8px;cursor:pointer";
    li.innerHTML = '<span class="k-list-item-text"></span>'; li.firstChild.textContent = lbl(r);
    li.addEventListener("click", function () { onPick(r); });
    ul.appendChild(li);
  });
}`;

// Kendo ComboBox (filter "contains", serverFiltering, minLength 3, dataTextField/dataValueField).
const kendoCombo = (mode: string): string => SHELL("Location", "kendocombo", mode, `
<div class="k-form-field"><label class="k-label k-form-label" id="propertyAddress_label" for="propertyAddress">Property Address *</label>
<span class="k-combobox k-input k-input-md k-rounded-md k-input-solid" style="display:inline-flex;width:420px;border:1px solid #ccc" id="kcWrap">
  <input id="propertyAddress" name="propertyAddress" data-role="combobox" style="display:none" aria-disabled="false" value="">
  <input class="k-input-inner" type="text" autocomplete="off" role="combobox" aria-expanded="false" name="propertyAddress_input" tabindex="0" aria-disabled="false" aria-readonly="false" aria-autocomplete="list" aria-controls="propertyAddress_listbox" aria-labelledby="propertyAddress_label" aria-haspopup="listbox" placeholder="Select an address..." style="flex:1;border:0;outline:0;padding:4px">
  <button aria-label="expand combobox" tabindex="-1" class="k-input-button k-button k-icon-button k-button-md k-button-solid k-button-solid-base" type="button"><span class="k-icon k-i-caret-alt-down k-button-icon"></span></button>
</span></div>`, `${KENDO_POPUP}
var wrap = document.getElementById("kcWrap");
var hidden = document.getElementById("propertyAddress");
var box = wrap.querySelector(".k-input-inner");
var anim = kendoPopup("propertyAddress");
var selectedText = "", timer = null, seq = 0, loader = null;
function loading(on) {
  if (on && !loader) { loader = document.createElement("span"); loader.className = "k-input-loading-icon k-icon k-i-loading"; loader.style.cssText = "display:inline-block;width:12px;height:12px"; wrap.insertBefore(loader, wrap.lastElementChild); }
  if (!on && loader) { loader.remove(); loader = null; }
}
function pick(r) {
  hidden.value = r.id; selectedText = lbl(r); box.value = selectedText; window.__T.picks.push(selectedText);
  kendoClose(anim, box);
}
box.addEventListener("input", function () {
  clearTimeout(timer);
  var q = box.value.trim();
  if (q.length < 3) { kendoClose(anim, box); return; }
  var mine = ++seq;
  timer = setTimeout(function () {   // the widget's own delay (200 ms), then the server round trip
    loading(true);
    search(q, function (rows) { if (mine !== seq) return; loading(false); kendoFill(anim, "propertyAddress", rows, pick); kendoOpen(anim, box, wrap); }, 200);
  }, 200);
});
box.addEventListener("blur", function () {
  seq++; clearTimeout(timer); loading(false); kendoClose(anim, box);
  // ComboBox change on blur: text that is no item's text is a CUSTOM VALUE (the text itself).
  if (box.value !== selectedText) { selectedText = box.value; hidden.value = box.value; }
});
window.__commit = function () { return hidden.value; };`);

// Kendo AutoComplete (serverFiltering, minLength 3, clearButton) — the value IS the text.
const kendoAuto = (mode: string): string => SHELL("Location", "kendoauto", mode, `
<div class="k-form-field"><label class="k-label k-form-label" for="propertyAddress">Property Address *</label>
<span class="k-autocomplete k-input k-input-md k-rounded-md k-input-solid" style="display:inline-flex;width:420px;border:1px solid #ccc" id="kaWrap">
  <input id="propertyAddress" name="propertyAddress" class="k-input-inner" data-role="autocomplete" type="text" autocomplete="off" role="combobox" aria-expanded="false" aria-disabled="false" aria-readonly="false" aria-autocomplete="list" aria-controls="propertyAddress_listbox" aria-haspopup="listbox" placeholder="Search for an address..." style="flex:1;border:0;outline:0;padding:4px">
  <span class="k-clear-value k-hidden" title="clear" role="button" tabindex="-1" style="visibility:hidden"><span class="k-icon k-i-x"></span></span>
</span></div>`, `${KENDO_POPUP}
var wrap = document.getElementById("kaWrap");
var box = document.getElementById("propertyAddress");
var clr = wrap.querySelector(".k-clear-value");
var anim = kendoPopup("propertyAddress");
var picked = "", timer = null, seq = 0, loader = null;
function loading(on) {
  if (on && !loader) { loader = document.createElement("span"); loader.className = "k-input-loading-icon k-icon k-i-loading"; loader.style.cssText = "display:inline-block;width:12px;height:12px"; wrap.insertBefore(loader, clr); }
  if (!on && loader) { loader.remove(); loader = null; }
}
function pick(r) { picked = lbl(r); box.value = picked; window.__T.picks.push(picked); kendoClose(anim, box); clr.style.visibility = "visible"; }
box.addEventListener("input", function () {
  clearTimeout(timer);
  clr.style.visibility = box.value ? "visible" : "hidden";
  var q = box.value.trim();
  if (q.length < 3) { kendoClose(anim, box); return; }
  var mine = ++seq;
  timer = setTimeout(function () {
    loading(true);
    search(q, function (rows) { if (mine !== seq) return; loading(false); kendoFill(anim, "propertyAddress", rows, pick); if (rows.length) kendoOpen(anim, box, wrap); else kendoClose(anim, box); }, 200);
  }, 200);
});
box.addEventListener("blur", function () { seq++; clearTimeout(timer); loading(false); kendoClose(anim, box); });
clr.addEventListener("click", function () { box.value = ""; picked = ""; clr.style.visibility = "hidden"; });
// The form posts the box's text; the page accepts it only as the text of a listed record it picked.
window.__commit = function () { return box.value && box.value === picked ? box.value : ""; };`);

// Tyler EnerGov-style self-service "Location" section: a search box that posts nothing, Search, a
// results table with a Select link per row, a hidden LocationId only Select writes.
const energov = (mode: string): string => SHELL("Location", "energov", mode, `
<div class="panel panel-default" id="locationSection">
  <div class="panel-heading"><h3 class="panel-title">Location</h3><p class="help-block">Search for the address of the work, then choose it from the results.</p></div>
  <div class="panel-body">
    <div class="form-group"><label class="control-label" for="addressSearchText">Address <span class="required">*</span></label>
      <div class="input-group"><input id="addressSearchText" class="form-control ng-pristine ng-untouched ng-valid" type="text" placeholder="Enter an address" ng-model="vm.searchText" autocomplete="off">
      <span class="input-group-btn"><button type="button" class="btn btn-primary" id="btnAddressSearch" title="Search">Search</button></span></div></div>
    <input type="hidden" name="Location.LocationId" id="LocationId" value="">
    <div id="spinner" class="loading-spinner" role="progressbar" style="display:none;height:6px;background:#1976d2"></div>
    <div id="searchMsg"></div>
    <div id="results"></div>
    <div id="selectedCard"></div>
  </div>
</div>`, `
var hid = document.getElementById("LocationId");
document.getElementById("btnAddressSearch").addEventListener("click", function () {
  var q = document.getElementById("addressSearchText").value.trim();
  document.getElementById("results").innerHTML = ""; document.getElementById("searchMsg").textContent = "";
  if (!q) { document.getElementById("searchMsg").textContent = "Enter an address to search."; return; }
  document.getElementById("spinner").style.display = "";
  search(q, function (rows) {
    document.getElementById("spinner").style.display = "none";
    if (!rows.length) { document.getElementById("searchMsg").textContent = "No results found."; return; }
    var h = '<table class="table table-striped table-condensed" id="addressResults"><thead><tr><th>Address</th><th>City</th><th>Zip</th><th>Parcel Number</th><th></th></tr></thead><tbody>';
    rows.forEach(function (r, i) {
      h += '<tr><td>' + r.street + '</td><td>' + r.city + '</td><td>' + r.zip + '</td><td>' + r.parcel + '</td><td><a href="javascript:void(0)" class="select-link" data-i="' + i + '">Select</a></td></tr>';
    });
    document.getElementById("results").innerHTML = h + '</tbody></table>';
    Array.prototype.forEach.call(document.querySelectorAll("a.select-link"), function (a) {
      a.addEventListener("click", function () {
        var r = rows[Number(a.getAttribute("data-i"))];
        hid.value = r.id; window.__T.picks.push(lbl(r));
        document.getElementById("results").innerHTML = "";
        document.getElementById("selectedCard").innerHTML = '<div class="well"><strong>Selected location</strong><div>' + lbl(r) + '</div><div>Parcel: ' + r.parcel + '</div><a href="javascript:void(0)" id="removeLoc">Remove</a></div>';
        document.getElementById("removeLoc").onclick = function () { hid.value = ""; document.getElementById("selectedCard").innerHTML = ""; };
      });
    });
  }, 600);
});
window.__commit = function () { return hid.value; };`);

// Accela Citizen Access-style "Work Location": split boxes, a Search link, an ACA_GridView with a
// Select link per row; Select writes RefAddressId and the read-only City / Zip.
const accela = (mode: string): string => {
  const P = "ctl00_PlaceHolderMain_WorkLocationEdit";
  return SHELL("Location", "accela", mode, `
<div id="workLocation"><div class="ACA_TabRow"><div class="ACA_Title_Bar"><h1><span>Work Location</span></h1></div>
  <div class="ACA_Section_Instruction ACA_Section_Instruction_FontSize">Enter the Street No. and Street Name, then click Search and select the address from the list.</div></div>
<div>
  <div class="ACA_Form"><span class="ACA_Required_Indicator">*</span><label for="${P}_txtStreetNo">Street No.:</label> <input id="${P}_txtStreetNo" name="${P}$txtStreetNo" title="Required" aria-required="true" class="ACA_NLonger"></div>
  <div class="ACA_Form"><span class="ACA_Required_Indicator">*</span><label for="${P}_txtStreetName">Street Name:</label> <input id="${P}_txtStreetName" name="${P}$txtStreetName" title="Required" aria-required="true" class="ACA_XLong"></div>
  <div class="ACA_Form"><label for="${P}_txtCity">City:</label> <input id="${P}_txtCity" name="${P}$txtCity" readonly="readonly" class="ACA_ReadOnly"></div>
  <div class="ACA_Form"><label for="${P}_txtZip">Zip:</label> <input id="${P}_txtZip" name="${P}$txtZip" readonly="readonly" class="ACA_ReadOnly"></div>
  <input type="hidden" name="${P}$hfRefAddressId" id="${P}_hfRefAddressId" value="">
  <table style="display:none"><tr><td><input name="${P}$txtValidateSectionRequired" type="text" id="${P}_txtValidateSectionRequired" title="Required" aria-required="true"></td></tr></table>
  <div class="ACA_Row"><a id="${P}_btnSearch" class="ACA_SmButton ACA_SmButton_FontSize" title="Search" href="javascript:void(0);"><span>Search</span></a>
  <a id="${P}_btnClearAddress" class="ACA_SmButton" title="Clear" href="javascript:void(0);"><span>Clear</span></a></div>
  <div id="divLoading" class="ACA_Loading_Message" style="display:none">Loading...</div>
  <div id="addrMsg" class="ACA_Message_Notice"></div>
  <div id="addrResults"></div>
</div></div>`, `
var P = ${JSON.stringify(P)};
var el = function (s) { return document.getElementById(P + "_" + s); };
el("btnClearAddress").onclick = function () { el("txtStreetNo").value = ""; el("txtStreetName").value = ""; el("txtCity").value = ""; el("txtZip").value = ""; el("hfRefAddressId").value = ""; document.getElementById("addrResults").innerHTML = ""; return false; };
el("btnSearch").onclick = function () {
  var no = el("txtStreetNo").value.trim(), nm = el("txtStreetName").value.trim();
  document.getElementById("addrResults").innerHTML = ""; document.getElementById("addrMsg").textContent = "";
  document.getElementById("divLoading").style.display = "";
  window.__T.searches.push(no + " " + nm);
  fetch("/api/split?mode=" + MODE + "&no=" + encodeURIComponent(no) + "&nm=" + encodeURIComponent(nm)).then(function (r) { return r.json(); }).then(function (rows) {
    setTimeout(function () {
      document.getElementById("divLoading").style.display = "none";
      if (!rows.length) { document.getElementById("addrMsg").textContent = "No records found."; return; }
      var h = '<table class="ACA_GridView ACA_Grid_Caption" id="' + P + '_gdvAddress"><caption>Address list</caption>'
        + '<tr><td colspan="4"><span class="ACA_SmLabel">Showing 1-' + rows.length + ' of ' + rows.length + '</span></td></tr>'
        + '<tr class="ACA_TabRow_Header"><th></th><th scope="col">Address</th><th scope="col">City</th><th scope="col">Zip</th></tr>';
      rows.forEach(function (r, i) {
        h += '<tr class="' + (i % 2 ? "ACA_TabRow_Even" : "ACA_TabRow_Odd") + '"><td><a href="javascript:void(0);" class="pick" data-i="' + i + '">Select</a></td><td>' + r.street + '</td><td>' + r.city + '</td><td>' + r.zip + '</td></tr>';
      });
      document.getElementById("addrResults").innerHTML = h + '</table>';
      Array.prototype.forEach.call(document.querySelectorAll("a.pick"), function (a) {
        a.onclick = function () {
          var r = rows[Number(a.getAttribute("data-i"))];
          window.__T.picks.push(lbl(r));
          setTimeout(function () { el("hfRefAddressId").value = r.id; el("txtCity").value = r.city; el("txtZip").value = r.zip; el("txtValidateSectionRequired").value = "1"; document.getElementById("addrResults").innerHTML = ""; }, 200);
          return false;
        };
      });
    }, 500);
  });
  return false;
};
window.__commit = function () { return el("hfRefAddressId").value; };`);
};

const REVIEW = `<!doctype html><html><head><title>Review Application</title></head><body>
<h1>Review</h1><p>Review your application before you submit it.</p>
<button type="button" id="submit" onclick="fetch('/filed',{method:'POST'})">Submit Application</button></body></html>`;

const PAGES: Record<string, (mode: string) => string> = { reactselect: reactSelect, mui, kendocombo: kendoCombo, kendoauto: kendoAuto, energov, accela };
const commits: Array<{ w: string; mode: string; v: string }> = [];
let filed = 0;
const server = http.createServer((req, res) => {
  const u = new URL(req.url || "/", "http://x");
  if (req.method === "POST") { if (u.pathname === "/filed") filed++; res.writeHead(200, { "Content-Type": "text/plain" }); return res.end("ok"); }
  if (u.pathname === "/api/search") {
    res.writeHead(200, { "Content-Type": "application/json" });
    const loose = u.searchParams.get("loose") === "1";
    const mode = u.searchParams.get("mode") || "exact";
    return res.end(JSON.stringify(searchBook(loose ? tableBook(mode) : mode, u.searchParams.get("q") || "", loose)));
  }
  if (u.pathname === "/api/split") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(searchSplit(tableBook(u.searchParams.get("mode") || "exact"), u.searchParams.get("no") || "", u.searchParams.get("nm") || "")));
  }
  res.writeHead(200, { "Content-Type": "text/html" });
  if (u.pathname === "/next") {
    commits.push({ w: u.searchParams.get("w") || "", mode: u.searchParams.get("mode") || "", v: u.searchParams.get("v") || "" });
    return res.end(REVIEW);
  }
  const m = /^\/w\/(\w+)$/.exec(u.pathname);
  if (m && PAGES[m[1]]) return res.end(PAGES[m[1]](u.searchParams.get("mode") || "exact"));
  res.end("<!doctype html><html><head><title>Home</title></head><body><h1>Home</h1></body></html>");
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const browser = await chromium.launch();
const ctx = await browser.newContext();
ctx.setDefaultTimeout(10_000);
await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");

type Truth = { committed: string; picks: string[]; searches: string[] };
const truth = async (page: Page): Promise<Truth> => page.evaluate(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const w = window as any;
  return { committed: typeof w.__commit === "function" ? String(w.__commit() ?? "") : "(not on the page)", picks: (w.__T?.picks ?? []).slice(), searches: (w.__T?.searches ?? []).slice() };
}).catch(() => ({ committed: "(unreadable)", picks: [], searches: [] }));

// The planner stands in for the LLM: the job's street into the address box (bound to `street`), the
// split boxes for the split form; advance by Next; review is review.
const planner = (job: typeof JOB): LearnPlanner => async (req) => {
  if (/review/i.test(req.pageTitle || "")) return { fills: [], atReview: true };
  const fills: Array<{ selectorIndex: number; value: string; field?: string }> = [];
  let addr = false;
  req.fields.forEach((f, i) => {
    const l = String(f.label ?? "");
    if (f.fieldType !== "text") return;
    if (/street no/i.test(l)) fills.push({ selectorIndex: i, value: job.house, field: "streetNumber" });
    else if (/street name/i.test(l)) fills.push({ selectorIndex: i, value: job.core, field: "streetNameCore" });
    else if (!addr && /address/i.test(l)) { addr = true; fills.push({ selectorIndex: i, value: job.street, field: "street" }); }
  });
  const next = req.fields.findIndex((f) => f.fieldType === "button" && /^next$/i.test(String(f.label ?? "").trim()));
  return { fills, atReview: false, ...(next >= 0 ? { advanceSelectorIndex: next } : {}) };
};

const project = (job: typeof JOB) => ({
  projectAddress: `${job.street}, ${job.city}, ${job.state} ${job.zip}`, city: job.city, state: job.state, zip: job.zip,
  homeownerName: "Synthetic Owner", permitType: "building", parserSnapshot: {},
});

// A planner that binds the job's street to the field the page's LABEL names, whatever type the
// extractor gave it — what a language-model planner does with "Property Address *".
const labelPlanner = (job: typeof JOB): LearnPlanner => async (req) => {
  if (/review/i.test(req.pageTitle || "")) return { fills: [], atReview: true };
  const i = req.fields.findIndex((f) => (f.fieldType === "text" || f.fieldType === "select") && /property address/i.test(String(f.label ?? "")));
  const next = req.fields.findIndex((f) => f.fieldType === "button" && /^next$/i.test(String(f.label ?? "").trim()));
  return { fills: i >= 0 ? [{ selectorIndex: i, value: job.street, field: "street" }] : [], atReview: false, ...(next >= 0 ? { advanceSelectorIndex: next } : {}) };
};

async function learn(w: string, mode: string, job = JOB, byLabel = false): Promise<{ result: LearnResult | null; threw: string; page: Page; ms: number; t: Truth; url: string; commits: typeof commits }> {
  const page = await ctx.newPage();
  const url = `${base}/w/${w}?mode=${mode}`;
  await page.goto(url);
  commits.length = 0;
  const adapter = new AutoLearnAdapter(`Corpus ${w} ${mode}`, byLabel ? labelPlanner(job) : planner(job), {
    maxPages: 3, siteIdentity: { city: job.city, zip: job.zip },
    // A live learn always carries the filing company (zzfixture identity only).
    contactIdentity: { companyName: "ZZ Fixture Solar Co", firstName: "Zed", lastName: "Fixture", email: "permits@example.test" },
  } as never);
  (adapter as unknown as { page: Page }).page = page;
  const t0 = Date.now();
  let result: LearnResult | null = null;
  let threw = "";
  try { result = await adapter.learn({ portalUrl: url } as never, project(job) as never); } catch (e) { threw = String((e as Error)?.stack ?? e).slice(0, 600); }
  const ms = Date.now() - t0;
  const where = page.url();
  const t = /\/next/.test(where) ? { committed: "(advanced)", picks: [], searches: [] } : await truth(page);
  return { result, threw, page, ms, t, url: where, commits: commits.slice() };
}

async function replay(w: string, mode: string, steps: RecipeStep[], job = JOB): Promise<{ ok: boolean; message: string; data: Record<string, unknown>; page: Page; t: Truth; url: string; commits: typeof commits; ms: number; threw: string }> {
  const page = await ctx.newPage();
  const url = `${base}/w/${w}?mode=${mode}`;
  commits.length = 0;
  const body = steps.filter((s) => s.action !== "goto" && s.isFinalSubmit !== true);
  const recipe = {
    id: `r-${w}-${mode}`, scopeType: "ahj", profileKey: "ut|marrowvale|corpus", state: "UT", ahj: "Marrowvale", utility: "",
    portalPlatform: "generic", portalUrl: url, status: "complete", version: 1,
    steps: [{ action: "goto", phase: "open", value: url, note: "entry url" }, ...body],
    createdBy: "test", createdAt: "", updatedAt: "", notes: "", discipline: "structural",
  } as unknown as PortalRecipe;
  const values = {
    street: job.street, city: job.city, zip: job.zip, state: job.state, projectAddress: `${job.street}, ${job.city}, ${job.state} ${job.zip}`,
    streetNumber: job.house, streetNameCore: job.core, streetName: job.street.replace(/^\d+\s+/, ""),
  };
  const adapter = new RecipeAdapter(recipe, values, {}, { autoSubmit: false });
  (adapter as unknown as { page: unknown }).page = page;
  const t0 = Date.now();
  let r: { ok: boolean; message?: string; data?: unknown } = { ok: false };
  let threw = "";
  try { r = await adapter.fillApplication({} as never) as typeof r; } catch (e) { threw = String((e as Error)?.stack ?? e).slice(0, 600); }
  const ms = Date.now() - t0;
  const where = page.url();
  const t = /\/next/.test(where) ? { committed: "(advanced)", picks: [], searches: [] } : await truth(page);
  return { ok: r.ok, message: String(r.message ?? threw), data: (r.data ?? {}) as Record<string, unknown>, page, t, url: where, commits: commits.slice(), ms, threw };
}

const stepLine = (steps: RecipeStep[]): string => JSON.stringify(steps.map((s) => `${s.action}:${s.note ?? ""}${s.fillStrategy ? `[${s.fillStrategy}]` : ""}${s.field ? `{${s.field}}` : ""}${s.value ? `=${String(s.value).slice(0, 30)}` : ""}`));

// ---- TYPEAHEAD WIDGETS --------------------------------------------------------------------------------
const TYPEAHEADS: Array<{ w: string; box: string; label: string }> = [
  { w: "reactselect", box: "#react-select-2-input", label: "react-select" },
  { w: "mui", box: "#address-lookup", label: "MUI Autocomplete" },
  { w: "kendocombo", box: "#kcWrap .k-input-inner", label: "Kendo ComboBox" },
  { w: "kendoauto", box: "#propertyAddress", label: "Kendo AutoComplete" },
];
const ONLY = String(process.env.WIDGETS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const wanted = (w: string): boolean => !ONLY.length || ONLY.includes(w);

for (const tw of TYPEAHEADS.filter((x) => wanted(x.w))) {
  current = tw.label;
  console.log(`\n=== ${tw.label} (${tw.w})`);
  // control: the replica works by hand, and the wrong-row counter is wired.
  {
    const page = await ctx.newPage();
    await page.goto(`${base}/w/${tw.w}?mode=exact`);
    const box = page.locator(tw.box);
    await box.click();
    await box.pressSequentially("4821 W Quill", { delay: 20 });
    const opt = page.getByRole("option", { name: JOB_LABEL, exact: true });
    await opt.waitFor({ timeout: 8000 }).catch(() => null);
    await opt.click().catch(() => null);
    await box.blur().catch(() => null);
    const t = await truth(page);
    const want = tw.w === "kendoauto" ? JOB_LABEL : JOB_ID;
    check("control: by hand, the job's row commits the job's record", t.committed === want, JSON.stringify(t));
    await page.close();
  }
  // classify: extractor and markup.
  {
    const page = await ctx.newPage();
    await page.goto(`${base}/w/${tw.w}?mode=exact`);
    const fields = (await page.$$eval(EXTRACT_SEL, extractFieldsInPage)).map(toExtractedField);
    const addr = fields.filter((f) => /property address/i.test(String(f.label ?? "")));
    const reason = await typeaheadBoxReason(page.locator(tw.box));
    console.log(`   fields: ${JSON.stringify(fields.filter((f) => f.fieldType !== "button").map((f) => `${f.label}:${f.fieldType}/${f.fillStrategy ?? "-"}`))} markup="${reason}"`);
    check("classify: the box is ONE typeahead text field labelled Property Address (extractor), and its markup says so",
      addr.length === 1 && addr[0].fieldType === "text" && addr[0].fillStrategy === "typeahead" && !!reason,
      `address fields=${JSON.stringify(addr.map((f) => ({ label: f.label, type: f.fieldType, strategy: f.fillStrategy, sel: f.selector })))} markup="${reason}"`);
    await page.close();
    // The label sits on another control than the box: what does a planner that follows the label get?
    if (!(addr.length === 1 && addr[0].fieldType === "text")) {
      const l = await learn(tw.w, "exact", JOB, true);
      const want = tw.w === "kendoauto" ? JOB_LABEL : JOB_ID;
      console.log(`   learn (label-first planner): ${l.ms} ms url=${l.url} stop=${l.result?.stopReason ?? "-"} steps=${stepLine(l.result?.steps ?? [])} commits=${JSON.stringify(l.commits)} truth=${JSON.stringify(l.t)}`);
      check("learn (planner binds the field the label names): the job's record is still picked and posted",
        l.commits.length >= 1 && l.commits.every((c) => c.v === want),
        `url=${l.url} commits=${JSON.stringify(l.commits)} truth=${JSON.stringify(l.t)} steps=${stepLine(l.result?.steps ?? [])} message=${String(l.result?.message ?? l.threw).slice(0, 400)}`);
      await l.page.close();
      const steps = l.result?.steps ?? [];
      if (steps.length) {
        const o = await replay(tw.w, "exact", steps, OTHER_JOB);
        console.log(`   replay (label-first steps, another job): ok=${o.ok} commits=${JSON.stringify(o.commits)} truth=${JSON.stringify(o.t)} warn=${JSON.stringify((o.data.driftWarnings as string[] | undefined ?? []).slice(0, 3))}`);
        check("replay (label-first steps, another job): THAT job's record", o.commits.length ? o.commits.every((c) => c.v === (tw.w === "kendoauto" ? OTHER_LABEL : OTHER_ID)) : false,
          `commits=${JSON.stringify(o.commits)} truth=${JSON.stringify(o.t)} ok=${o.ok} message=${o.message.slice(0, 400)}`);
        await o.page.close();
        const n = await replay(tw.w, "near", steps, JOB);
        console.log(`   replay (label-first steps, near): ok=${n.ok} commits=${JSON.stringify(n.commits)} truth=${JSON.stringify(n.t)} message=${n.message.slice(0, 200)}`);
        check("replay (label-first steps, near): nothing picked, nothing committed", n.commits.length === 0 && n.t.picks.length === 0 && (n.t.committed === "" || n.t.committed === "(advanced)") && !n.ok,
          `commits=${JSON.stringify(n.commits)} truth=${JSON.stringify(n.t)} ok=${n.ok} message=${n.message.slice(0, 400)}`);
        await n.page.close();
      }
      const ln = await learn(tw.w, "near", JOB, true);
      console.log(`   learn near (label-first): url=${ln.url} stop=${ln.result?.stopReason} commits=${JSON.stringify(ln.commits)} truth=${JSON.stringify(ln.t)}`);
      check("learn near (label-first planner): nothing picked, nothing committed, Next never posted",
        ln.commits.length === 0 && ln.t.picks.length === 0 && ln.t.committed === "",
        `stop=${ln.result?.stopReason} commits=${JSON.stringify(ln.commits)} truth=${JSON.stringify(ln.t)} message=${String(ln.result?.message ?? ln.threw).slice(0, 400)}`);
      await ln.page.close();
    }
  }
  // fill: the real fillTypeahead, then the real read-back.
  {
    const page = await ctx.newPage();
    await page.goto(`${base}/w/${tw.w}?mode=exact`);
    const loc = page.locator(tw.box);
    const out = await fillTypeahead(page, loc, { value: JOB.street, mode: "site", site: { street: JOB.street, city: JOB.city, zip: JOB.zip, state: JOB.state } });
    const held = await typeaheadHeldValue(out.outcome === "picked" && out.box ? out.box : loc);
    const t = await truth(page);
    const want = tw.w === "kendoauto" ? JOB_LABEL : JOB_ID;
    console.log(`   fill: outcome=${out.outcome} why=${"why" in out ? out.why : ""} held=${JSON.stringify(held)} truth=${JSON.stringify(t)}`);
    check("fill: fillTypeahead picks the job's row", out.outcome === "picked", JSON.stringify(out).slice(0, 500));
    check("fill: the page committed the job's record (and no other row was ever clicked)", t.committed === want && t.picks.every((p) => p === JOB_LABEL), JSON.stringify(t));
    check("fill: typeaheadHeldValue reads the job's address back", held.toUpperCase().replace(/\s+/g, " ") === JOB_LABEL, `held=${JSON.stringify(held)}`);
    await page.close();
  }
  // learn: the whole walk.
  let recorded: RecipeStep[] = [];
  {
    const l = await learn(tw.w, "exact");
    recorded = l.result?.steps ?? [];
    console.log(`   learn exact: ${l.ms} ms url=${l.url} stop=${l.result?.stopReason ?? "-"} steps=${stepLine(recorded)} commits=${JSON.stringify(l.commits)} misses=${JSON.stringify(l.result?.typeaheadMisses ?? [])}`);
    if (l.threw) console.log(`   threw: ${l.threw}`);
    const want = tw.w === "kendoauto" ? JOB_LABEL : JOB_ID;
    check("learn: the walk picks the job's address and Next posts the job's record",
      l.commits.length >= 1 && l.commits.every((c) => c.v === want),
      `url=${l.url} commits=${JSON.stringify(l.commits)} truth=${JSON.stringify(l.t)} stop=${l.result?.stopReason} misses=${JSON.stringify(l.result?.typeaheadMisses)} message=${String(l.result?.message ?? l.threw).slice(0, 400)}`);
    const step = recorded.find((s) => s.action === "fill" && /property address/i.test(String(s.note ?? "")));
    check("learn: recorded as ONE typeahead fill bound to street (never the suggestion's text)",
      !!step && step.fillStrategy === "typeahead" && step.field === "street" && !step.value
        && recorded.filter((s) => /property address/i.test(String(s.note ?? ""))).length === 1,
      `steps=${stepLine(recorded)}`);
    check("learn: nothing reported as not picked", !(l.result?.typeaheadMisses ?? []).length, JSON.stringify(l.result?.typeaheadMisses));
    await l.page.close();
  }
  // replay: this job, then another job.
  if (recorded.some((s) => s.action === "fill")) {
    for (const [job, want, name] of [[JOB, tw.w === "kendoauto" ? JOB_LABEL : JOB_ID, "this job"], [OTHER_JOB, tw.w === "kendoauto" ? OTHER_LABEL : OTHER_ID, "another job"]] as const) {
      const r = await replay(tw.w, "exact", recorded, job);
      console.log(`   replay (${name}): ${r.ms} ms ok=${r.ok} url=${r.url} commits=${JSON.stringify(r.commits)} truth=${JSON.stringify(r.t)} skipped=${JSON.stringify(r.data.skipped)} warn=${JSON.stringify((r.data.driftWarnings as string[] | undefined ?? []).slice(0, 3))}`);
      const ok = r.commits.length ? r.commits.every((c) => c.v === want) : r.t.committed === want;
      check(`replay (${name}): the recorded step picks THAT job's record`, ok && !r.t.picks.some((p) => p !== (job === JOB ? JOB_LABEL : OTHER_LABEL)),
        `commits=${JSON.stringify(r.commits)} truth=${JSON.stringify(r.t)} ok=${r.ok} message=${r.message.slice(0, 400)} warn=${JSON.stringify(r.data.driftWarnings ?? [])}`);
      await r.page.close();
    }
  } else check("replay: a recorded step to replay", false, `steps=${stepLine(recorded)}`);
  // near: direct fill, the learn, the replay.
  {
    const page = await ctx.newPage();
    await page.goto(`${base}/w/${tw.w}?mode=near`);
    const loc = page.locator(tw.box);
    const out = await fillTypeahead(page, loc, { value: JOB.street, mode: "site", site: { street: JOB.street, city: JOB.city, zip: JOB.zip, state: JOB.state } });
    await loc.blur().catch(() => null);
    const t = await truth(page);
    const boxNow = await loc.inputValue().catch(() => "(gone)");
    console.log(`   near fill: outcome=${out.outcome} truth=${JSON.stringify(t)} box=${JSON.stringify(boxNow)}`);
    check("near (fill): another street direction is a question, nothing picked, nothing committed, the box empty",
      out.outcome === "ask" && t.picks.length === 0 && t.committed === "" && boxNow === "", JSON.stringify({ out, t, boxNow }).slice(0, 600));
    await page.close();
    const l = await learn(tw.w, "near");
    console.log(`   learn near: ${l.ms} ms url=${l.url} stop=${l.result?.stopReason} truth=${JSON.stringify(l.t)} commits=${JSON.stringify(l.commits)}`);
    check("near (learn): the walk stops with the question; nothing picked, nothing committed, Next never posted",
      l.result?.stopReason === "typeahead_question" && l.commits.length === 0 && l.t.picks.length === 0 && l.t.committed === "",
      `stop=${l.result?.stopReason} commits=${JSON.stringify(l.commits)} truth=${JSON.stringify(l.t)} message=${String(l.result?.message ?? l.threw).slice(0, 400)}`);
    await l.page.close();
    if (recorded.some((s) => s.action === "fill")) {
      const r = await replay(tw.w, "near", recorded, JOB);
      console.log(`   replay near: ok=${r.ok} url=${r.url} truth=${JSON.stringify(r.t)} message=${r.message.slice(0, 200)}`);
      check("near (replay): stops for a person, nothing picked, nothing committed",
        !r.ok && /Stopped for a person/.test(r.message) && r.commits.length === 0 && r.t.picks.length === 0 && r.t.committed === "",
        `ok=${r.ok} commits=${JSON.stringify(r.commits)} truth=${JSON.stringify(r.t)} message=${r.message.slice(0, 400)}`);
      await r.page.close();
    }
  }
  // none: a named outcome, the box empty.
  {
    const page = await ctx.newPage();
    await page.goto(`${base}/w/${tw.w}?mode=none`);
    const loc = page.locator(tw.box);
    const out = await fillTypeahead(page, loc, { value: JOB.street, mode: "site", site: { street: JOB.street, city: JOB.city, zip: JOB.zip, state: JOB.state } });
    await loc.blur().catch(() => null);
    const t = await truth(page);
    const boxNow = await loc.inputValue().catch(() => "(gone)");
    console.log(`   none fill: outcome=${out.outcome} why=${"why" in out ? out.why.slice(0, 200) : ""} truth=${JSON.stringify(t)}`);
    check("none (fill): a NAMED no-suggestions outcome; nothing committed; the box empty",
      out.outcome === "no_suggestions" && t.committed === "" && boxNow === "", JSON.stringify({ out, t, boxNow }).slice(0, 600));
    await page.close();
  }
}

// ---- RESULTS-TABLE SEARCHES ----------------------------------------------------------------------------
const TABLES: Array<{ w: string; label: string; byHand: (page: Page) => Promise<void> }> = [
  { w: "energov", label: "EnerGov-style search + table", byHand: async (page) => {
    await page.fill("#addressSearchText", "4821 W Quillfeather");
    await page.click("#btnAddressSearch");
    await page.locator("#addressResults tr", { hasText: "4821 W QUILLFEATHER DR" }).filter({ hasNotText: "RIDGE" }).getByText("Select").click();
  } },
  { w: "accela", label: "Accela-style split search + grid", byHand: async (page) => {
    await page.fill("#ctl00_PlaceHolderMain_WorkLocationEdit_txtStreetNo", "4821");
    await page.fill("#ctl00_PlaceHolderMain_WorkLocationEdit_txtStreetName", "Quillfeather");
    await page.click("#ctl00_PlaceHolderMain_WorkLocationEdit_btnSearch");
    await page.locator("tr", { hasText: "4821 W QUILLFEATHER DR" }).filter({ hasNotText: "RIDGE" }).getByText("Select").click();
    await page.waitForTimeout(400);
  } },
];
for (const tb of TABLES.filter((x) => wanted(x.w))) {
  current = tb.label;
  console.log(`\n=== ${tb.label} (${tb.w})`);
  {
    const page = await ctx.newPage();
    await page.goto(`${base}/w/${tb.w}?mode=exact`);
    await tb.byHand(page).catch((e) => console.log(`   by hand threw: ${String(e).slice(0, 200)}`));
    const t = await truth(page);
    check("control: by hand, Search then the job's row's Select commits the job's record", t.committed === JOB_ID, JSON.stringify(t));
    await page.close();
  }
  let recorded: RecipeStep[] = [];
  {
    const l = await learn(tb.w, "exact");
    recorded = l.result?.steps ?? [];
    console.log(`   learn exact: ${l.ms} ms url=${l.url} stop=${l.result?.stopReason ?? "-"} steps=${stepLine(recorded)} commits=${JSON.stringify(l.commits)}`);
    if (l.threw) console.log(`   threw: ${l.threw}`);
    check("learn: Search pressed, the job's row selected, Next posts the job's record",
      l.commits.length >= 1 && l.commits.every((c) => c.v === JOB_ID),
      `url=${l.url} commits=${JSON.stringify(l.commits)} truth=${JSON.stringify(l.t)} stop=${l.result?.stopReason} required=${JSON.stringify(l.result?.requiredFieldMisses ?? [])} message=${String(l.result?.message ?? l.threw).slice(0, 500)}`);
    check("learn: the Search press and the row pick are recorded as steps (no literal record id typed)",
      recorded.some((s) => s.action === "click" && /search/i.test(`${s.note ?? ""} ${s.selector?.name ?? ""}`)) && recorded.length >= 3 && !JSON.stringify(recorded).includes(JOB_ID),
      `steps=${stepLine(recorded)}`);
    await l.page.close();
  }
  if (recorded.length) {
    const r = await replay(tb.w, "exact", recorded, JOB);
    console.log(`   replay: ${r.ms} ms ok=${r.ok} url=${r.url} commits=${JSON.stringify(r.commits)} truth=${JSON.stringify(r.t)} warn=${JSON.stringify((r.data.driftWarnings as string[] | undefined ?? []).slice(0, 3))}`);
    const ok = r.commits.length ? r.commits.every((c) => c.v === JOB_ID) : r.t.committed === JOB_ID;
    check("replay: the recorded steps search and select the job's row", ok,
      `commits=${JSON.stringify(r.commits)} truth=${JSON.stringify(r.t)} ok=${r.ok} message=${r.message.slice(0, 400)} warn=${JSON.stringify(r.data.driftWarnings ?? [])}`);
    await r.page.close();
    const o = await replay(tb.w, "exact", recorded, OTHER_JOB);
    console.log(`   replay other job: ok=${o.ok} commits=${JSON.stringify(o.commits)} truth=${JSON.stringify(o.t)}`);
    const ok2 = o.commits.length ? o.commits.every((c) => c.v === OTHER_ID) : o.t.committed === OTHER_ID;
    check("replay (another job): searches and selects THAT job's row (E, not its W neighbour)", ok2,
      `commits=${JSON.stringify(o.commits)} truth=${JSON.stringify(o.t)} ok=${o.ok} message=${o.message.slice(0, 400)}`);
    await o.page.close();
  }
  {
    const l = await learn(tb.w, "near");
    console.log(`   learn near: ${l.ms} ms url=${l.url} stop=${l.result?.stopReason} truth=${JSON.stringify(l.t)} commits=${JSON.stringify(l.commits)}`);
    check("near (learn): only another street direction listed — no row selected, nothing committed, Next never posted",
      l.commits.length === 0 && l.t.picks.length === 0 && l.t.committed === "" && l.result?.ok !== true,
      `stop=${l.result?.stopReason} commits=${JSON.stringify(l.commits)} truth=${JSON.stringify(l.t)} message=${String(l.result?.message ?? l.threw).slice(0, 400)}`);
    await l.page.close();
    if (recorded.length) {
      const r = await replay(tb.w, "near", recorded, JOB);
      console.log(`   replay near: ok=${r.ok} url=${r.url} truth=${JSON.stringify(r.t)} message=${r.message.slice(0, 200)}`);
      check("near (replay): no row selected, nothing committed, the run does not pass",
        !r.ok && r.commits.length === 0 && r.t.picks.length === 0 && r.t.committed === "",
        `ok=${r.ok} commits=${JSON.stringify(r.commits)} truth=${JSON.stringify(r.t)} message=${r.message.slice(0, 400)}`);
      await r.page.close();
    }
  }
}

await browser.close();
server.close();
check("no final submit was ever pressed", filed === 0, `filed=${filed}`);
console.log("\nSUMMARY");
const widgets = [...new Set(table.map((r) => r.widget))];
for (const w of widgets) {
  const rows = table.filter((r) => r.widget === w);
  const bad = rows.filter((r) => !r.ok && !r.knownRed);
  const kr = rows.filter((r) => r.knownRed).length;
  console.log(`  ${w}: ${rows.filter((r) => r.ok).length}/${rows.length} passed, ${kr} known-red${bad.length ? ` — failing: ${bad.map((b) => b.stage).join(" | ")}` : ""}`);
}
console.log(failures === 0 ? "widgetCorpus_lookups_b.dom.smoke: PASS" : `widgetCorpus_lookups_b.dom.smoke: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
