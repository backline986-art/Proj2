// WIDGET CORPUS — ADDRESS / RECORD LOOKUP WIDGETS, SET A (owner goal 2026-11-25: "it must be able to
// go through and learn without needing to go back and code it again").
//
// One faithful SYNTHETIC replica per lookup-widget library, each in its real DOM structure and
// behaviour (where the typed text goes, how rows render, how the pick is stored, async loading, what
// happens to the placeholder / visibility after a pick), driven through the REAL learner and replay
// code paths a live learn uses:
//   select2   4.x single select, AJAX: hidden <select class="select2-hidden-accessible"> + the
//             span.select2-container face (role=combobox, rendered placeholder) + a dropdown appended
//             to <body> on open, holding input.select2-search__field and ul#select2-<id>-results with
//             li.select2-results__option rows (loading row, minimum-input message, "No results found").
//             The pick appends an <option> to the select, selects it, and the rendered span replaces
//             the placeholder; the dropdown is removed.
//   chosen    1.8 single select: display:none <select> + div.chosen-container (a.chosen-single.chosen-
//             default placeholder) + div.chosen-drop clipped shut at rest, .chosen-search input
//             (filters on KEYUP only) and ul.chosen-results li.active-result / li.no-results. The pick
//             selects the native option and writes the face; the drop clips shut again.
//   jqueryui  jQuery UI 1.12 autocomplete: input.ui-autocomplete-input (no ARIA), AJAX source after a
//             300 ms delay, minLength 3, ul.ui-menu.ui-autocomplete appended to <body> (display:none at
//             rest), li.ui-menu-item > div.ui-menu-item-wrapper, a hidden live region; the select
//             callback writes the box AND a hidden record id the typing cleared.
//   aria      W3C APG combobox (list autocomplete): input role=combobox aria-autocomplete=list
//             aria-controls → ul role=listbox, li role=option, aria-activedescendant on arrow keys,
//             async results; the pick writes the box and a hidden parcel id.
// For each: the learn picks the job's address (the form's Next only advances when the widget's STORED
// value is set; the review URL carries what the form would post), the read-back says held, the
// recorded step replays (for this job and another one), and a near miss / no match is refused.
// SYNTHETIC data only (invented streets, numbers and cities).
//
//   npx tsx portal-bot/src/adapters/widgetCorpus_lookups_a.dom.smoke.ts [--only select2,chosen,...]
import "../smokeArtifactDirs"; // hand-run safe: artifact dirs default to a temp folder, never data/
import http from "node:http";
import { chromium, type Page } from "playwright";
import type { PortalRecipe, RecipeStep } from "../../../shared/src/types";
import { AutoLearnAdapter, EXTRACT_SEL, extractFieldsInPage, toExtractedField, type LearnPlanner, type LearnResult } from "./autoLearnAdapter";
import { RecipeAdapter } from "./recipeAdapter";
import { fillTypeahead, typeaheadHeldValue } from "../typeaheadFill";
import { selectWithFallback } from "../comboboxFill";
import { knownRedReason } from "./widgetCorpusKnownRed";

let failures = 0;
let knownRed = 0;
const results: Record<string, { pass: number; fail: string[] }> = {};
let current = "";
const check = (label: string, ok: boolean, detail = ""): void => {
  const r = (results[current] ??= { pass: 0, fail: [] });
  const kr = knownRedReason(current, label);
  if (ok) { r.pass++; console.log(`  ok   - [${current}] ${label}${kr ? "   (now passing: remove its known-red entry)" : ""}`); }
  else if (kr) { knownRed++; console.log(`  known-red - [${current}] ${label}\n         (${kr})`); }
  else { failures++; r.fail.push(label); console.error(`  FAIL - [${current}] ${label}\n         ${detail}`); }
};

// ---- synthetic data ----------------------------------------------------------------------------
const JOB = { street: "4821 W Quillfeather Dr", city: "Marrowvale", state: "UT", zip: "84999" };
const OTHER_JOB = { street: "77 E Brindlecove Ln", city: "Marrowvale", state: "UT", zip: "84999" };
type Rec = { id: string; text: string };
const R = (id: string, text: string): Rec => ({ id, text });
// Sorted as an address book sorts (lexically): the 5-digit neighbour 14821 comes FIRST, and its line
// CONTAINS the job's line — a contains-match would take it.
const BOOKS: Record<string, Rec[]> = {
  exact: [
    R("rec-14821w", "14821 W QUILLFEATHER DR, MARROWVALE, UT 84999"),
    R("rec-4812w", "4812 W QUILLFEATHER DR, MARROWVALE, UT 84999"),
    R("rec-4821wr", "4821 W QUILLFEATHER RIDGE DR, MARROWVALE, UT 84999"),
    R("rec-4821w", "4821 W QUILLFEATHER DR, MARROWVALE, UT 84999"),
    R("rec-4823w", "4823 W QUILLFEATHER DR, MARROWVALE, UT 84999"),
    R("rec-77e", "77 E BRINDLECOVE LN, MARROWVALE, UT 84999"),
    R("rec-77w", "77 W BRINDLECOVE LN, MARROWVALE, UT 84999"),
  ],
  // NEAR MISS: the house listed under another direction, a longer street name, and a 5-digit house
  // whose line contains the job's — none is the job's address.
  near: [
    R("rec-14821w", "14821 W QUILLFEATHER DR, MARROWVALE, UT 84999"),
    R("rec-4821s", "4821 S QUILLFEATHER DR, MARROWVALE, UT 84999"),
    R("rec-4821wr", "4821 W QUILLFEATHER RIDGE DR, MARROWVALE, UT 84999"),
  ],
  none: [],
};
const JOB_LINE = "4821 W QUILLFEATHER DR, MARROWVALE, UT 84999";
const OTHER_LINE = "77 E BRINDLECOVE LN, MARROWVALE, UT 84999";

const toks = (s: string): string[] => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
/** The server's search: every typed word is the start of a word of the entry (punctuation ignored). */
function search(mode: string, q: string): Rec[] {
  const words = toks(q);
  if (!words.length) return [];
  return (BOOKS[mode] ?? []).filter((r) => { const t = toks(r.text); return words.every((w) => t.some((x) => x.startsWith(w))); });
}

// ---- the replicas ------------------------------------------------------------------------------
const shell = (title: string, css: string, body: string, script: string): string => `<!doctype html><html><head><title>${title}</title>
<style>body{font:14px sans-serif;margin:0;padding:16px}.row{margin:10px 0}label{display:block;margin-bottom:4px}.err{color:#b00}${css}</style></head><body>
<h2>New Solar Application</h2>
<div class="row"><label for="projName">Project Name</label><input id="projName" name="projName" type="text" style="width:300px"></div>
${body}
<div id="err" class="err"></div>
<button type="button" id="next">Next</button>
<script>
window.__searches = [];
function goNext(held, text) {
  if (!held) { document.getElementById('err').textContent = 'Site Address is required'; return; }
  location.href = '/review?held=' + encodeURIComponent(held) + '&text=' + encodeURIComponent(text || '');
}
${script}
</script></body></html>`;

// select2 4.1 — single, AJAX, placeholder, minimumInputLength 3.
const SELECT2_CSS = `
.select2-hidden-accessible{border:0!important;clip:rect(0 0 0 0)!important;-webkit-clip-path:inset(50%)!important;clip-path:inset(50%)!important;height:1px!important;overflow:hidden!important;padding:0!important;position:absolute!important;width:1px!important;white-space:nowrap!important}
.select2-container{box-sizing:border-box;display:inline-block;margin:0;position:relative;vertical-align:middle}
.select2-container .select2-selection--single{box-sizing:border-box;cursor:pointer;display:block;height:28px;user-select:none;border:1px solid #aaa;border-radius:4px;background:#fff}
.select2-container .select2-selection--single .select2-selection__rendered{display:block;padding-left:8px;padding-right:20px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:28px}
.select2-selection__placeholder{color:#999}
.select2-selection__arrow{height:26px;position:absolute;top:1px;right:1px;width:20px}
.select2-dropdown{background:#fff;border:1px solid #aaa;border-radius:4px;box-sizing:border-box;display:block;position:absolute;left:-100000px;width:100%;z-index:1051}
.select2-container--open .select2-dropdown{left:0}
.select2-container--open .select2-dropdown--below{border-top:none;border-top-left-radius:0;border-top-right-radius:0}
.select2-search--dropdown{display:block;padding:4px}
.select2-search--dropdown .select2-search__field{padding:4px;width:100%;box-sizing:border-box}
.select2-results{display:block}
.select2-results__options{list-style:none;margin:0;padding:0;max-height:200px;overflow-y:auto}
.select2-results__option{padding:6px;user-select:none}
.select2-results__option--highlighted{background:#5897fb;color:#fff}`;
const select2Page = (mode: string): string => shell("Apply - Location", SELECT2_CSS, `
<div class="row">
<label for="site">Site Address</label>
<select id="site" name="site" class="form-control select2-hidden-accessible" data-select2-id="select2-data-site" tabindex="-1" aria-hidden="true"><option data-select2-id="select2-data-2-a1"></option></select><span class="select2 select2-container select2-container--default" dir="ltr" data-select2-id="select2-data-1-b2" style="width: 400px;"><span class="selection"><span class="select2-selection select2-selection--single" role="combobox" aria-haspopup="true" aria-expanded="false" tabindex="0" aria-disabled="false" aria-labelledby="select2-site-container" aria-controls="select2-site-container"><span class="select2-selection__rendered" id="select2-site-container" role="textbox" aria-readonly="true" title="Search for an address"><span class="select2-selection__placeholder">Search for an address</span></span><span class="select2-selection__arrow" role="presentation"><b role="presentation"></b></span></span></span><span class="dropdown-wrapper" aria-hidden="true"></span></span>
</div>`, `
var MODE = ${JSON.stringify(mode)};
var sel = document.getElementById('site');
var cont = sel.nextElementSibling;
var selection = cont.querySelector('.select2-selection');
var rendered = document.getElementById('select2-site-container');
var drop = null, timer = null, seq = 0, items = [];
function ul() { return drop ? drop.querySelector('#select2-site-results') : null; }
function message(text, cls) {
  var u = ul(); if (!u) return; u.innerHTML = '';
  var li = document.createElement('li');
  li.className = 'select2-results__option ' + (cls || 'select2-results__message');
  if (cls === 'loading-results') { li.setAttribute('role', 'option'); li.setAttribute('aria-disabled', 'true'); }
  else { li.setAttribute('role', 'alert'); li.setAttribute('aria-live', 'assertive'); }
  li.textContent = text; u.appendChild(li);
}
function highlight(li) {
  var all = ul().querySelectorAll('.select2-results__option--highlighted');
  for (var i = 0; i < all.length; i++) all[i].classList.remove('select2-results__option--highlighted');
  if (li) { li.classList.add('select2-results__option--highlighted'); drop.querySelector('input').setAttribute('aria-activedescendant', li.id); }
}
function renderResults(list) {
  var u = ul(); if (!u) return; u.innerHTML = ''; items = list;
  if (!list.length) { message('No results found'); return; }
  list.forEach(function (it, i) {
    var li = document.createElement('li');
    li.className = 'select2-results__option select2-results__option--selectable';
    li.id = 'select2-site-result-' + (1000 + i) + '-' + it.id;
    li.setAttribute('role', 'option'); li.setAttribute('aria-selected', sel.value === it.id ? 'true' : 'false');
    li.textContent = it.text;
    li.addEventListener('mouseenter', function () { highlight(li); });
    li.addEventListener('mouseup', function () { choose(it); });
    u.appendChild(li);
  });
  highlight(u.firstElementChild);
}
function query(term) {
  clearTimeout(timer);
  if (term.length < 3) { message('Please enter ' + (3 - term.length) + ' or more characters'); return; }
  timer = setTimeout(function () {
    var my = ++seq; message('Searching\\u2026', 'loading-results'); window.__searches.push(term);
    fetch('/api/addr?mode=' + MODE + '&q=' + encodeURIComponent(term)).then(function (r) { return r.json(); }).then(function (list) {
      if (my !== seq || !drop) return;
      renderResults(list);
    });
  }, 250);
}
function open() {
  if (drop) return;
  cont.classList.add('select2-container--open', 'select2-container--below');
  selection.setAttribute('aria-expanded', 'true'); selection.setAttribute('aria-owns', 'select2-site-results');
  var r = cont.getBoundingClientRect();
  drop = document.createElement('span');
  drop.className = 'select2-container select2-container--default select2-container--open';
  drop.style.cssText = 'position:absolute;left:' + (r.left + window.scrollX) + 'px;top:' + (r.bottom + window.scrollY) + 'px';
  drop.innerHTML = '<span class="select2-dropdown select2-dropdown--below" dir="ltr" style="width: ' + r.width + 'px;"><span class="select2-search select2-search--dropdown"><input class="select2-search__field" type="search" tabindex="0" autocorrect="off" autocapitalize="none" spellcheck="false" role="searchbox" aria-autocomplete="list" autocomplete="off" aria-controls="select2-site-results"></span><span class="select2-results"><ul class="select2-results__options" role="listbox" id="select2-site-results" aria-expanded="true" aria-hidden="false"></ul></span></span>';
  document.body.appendChild(drop);
  var input = drop.querySelector('input');
  input.addEventListener('input', function () { query(input.value); });
  input.addEventListener('keydown', function (e) {
    var h = ul().querySelector('.select2-results__option--highlighted');
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown' && h && h.nextElementSibling) { e.preventDefault(); highlight(h.nextElementSibling); }
    else if (e.key === 'ArrowUp' && h && h.previousElementSibling) { e.preventDefault(); highlight(h.previousElementSibling); }
    else if (e.key === 'Enter') { e.preventDefault(); if (h && h.classList.contains('select2-results__option--selectable')) { var idx = Array.prototype.indexOf.call(ul().children, h); choose(items[idx]); } }
  });
  message('Please enter 3 or more characters');
  input.focus();
}
function close() {
  if (!drop) return;
  clearTimeout(timer); seq++;
  drop.remove(); drop = null;
  cont.classList.remove('select2-container--open', 'select2-container--below');
  selection.setAttribute('aria-expanded', 'false'); selection.removeAttribute('aria-owns');
  selection.focus();
}
function choose(it) {
  var o = null;
  for (var i = 0; i < sel.options.length; i++) if (sel.options[i].value === it.id) o = sel.options[i];
  if (!o) { o = document.createElement('option'); o.value = it.id; o.textContent = it.text; o.setAttribute('data-select2-id', 'select2-data-' + it.id); sel.appendChild(o); }
  o.selected = true;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  rendered.innerHTML = ''; rendered.textContent = it.text; rendered.setAttribute('title', it.text);
  close();
}
selection.addEventListener('mousedown', function (e) { e.preventDefault(); if (drop) close(); else open(); });
selection.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') { e.preventDefault(); open(); } });
document.addEventListener('mousedown', function (e) { if (drop && !drop.contains(e.target) && !cont.contains(e.target)) close(); });
window.__held = function () { var o = sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null; return { value: sel.value, text: o && o.value ? o.textContent : '', face: rendered.textContent }; };
document.getElementById('next').addEventListener('click', function () { var h = window.__held(); goNext(h.value, h.text); });
`);

// chosen 1.8 — single, options in the native select, client-side filter on keyup.
const CHOSEN_CSS = `
.chosen-container{position:relative;display:inline-block;vertical-align:middle;font-size:13px;user-select:none}
.chosen-container .chosen-drop{position:absolute;top:100%;z-index:1010;width:100%;border:1px solid #aaa;border-top:0;background:#fff;box-shadow:0 4px 5px rgba(0,0,0,.15);clip:rect(0,0,0,0);clip-path:inset(100% 100%)}
.chosen-container.chosen-with-drop .chosen-drop{clip:auto;clip-path:none}
.chosen-container-single .chosen-single{position:relative;display:block;overflow:hidden;padding:0 0 0 8px;height:25px;border:1px solid #aaa;border-radius:5px;background:#fff;color:#444;text-decoration:none;white-space:nowrap;line-height:24px}
.chosen-container-single .chosen-default{color:#999}
.chosen-container-single .chosen-single span{display:block;overflow:hidden;margin-right:26px;text-overflow:ellipsis;white-space:nowrap}
.chosen-container-single .chosen-search{position:relative;z-index:1010;margin:0;padding:3px 4px;white-space:nowrap}
.chosen-container-single .chosen-search input[type=text]{margin:1px 0;padding:4px 20px 4px 5px;width:100%;height:auto;box-sizing:border-box}
.chosen-container .chosen-results{position:relative;overflow-x:hidden;overflow-y:auto;margin:0 4px 4px 0;padding:0 0 0 4px;max-height:240px}
.chosen-container .chosen-results li{display:none;margin:0;padding:5px 6px;list-style:none;line-height:15px}
.chosen-container .chosen-results li.active-result{display:list-item;cursor:pointer}
.chosen-container .chosen-results li.highlighted{background:#3875d7;color:#fff}
.chosen-container .chosen-results li.no-results{display:list-item;background:#f4f4f4;color:#777}
.chosen-container .chosen-results li em{font-style:normal;text-decoration:underline}`;
const chosenPage = (mode: string): string => {
  const opts = (BOOKS[mode] ?? []).map((r) => `<option value="${r.id}">${r.text}</option>`).join("");
  return shell("Apply - Location", CHOSEN_CSS, `
<div class="row">
<label for="site">Site Address</label>
<select id="site" name="site" class="chosen-select" data-placeholder="Search for an address" style="display: none;"><option value=""></option>${opts}</select><div class="chosen-container chosen-container-single" title="" id="site_chosen" style="width: 400px;"><a class="chosen-single chosen-default"><span>Search for an address</span><div><b></b></div></a><div class="chosen-drop"><div class="chosen-search"><input class="chosen-search-input" type="text" autocomplete="off"></div><ul class="chosen-results"></ul></div></div>
</div>`, `
var sel = document.getElementById('site');
var cont = document.getElementById('site_chosen');
var single = cont.querySelector('a.chosen-single');
var face = single.querySelector('span');
var search = cont.querySelector('input.chosen-search-input');
var results = cont.querySelector('ul.chosen-results');
var open = false;
function esc(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
function highlight(li) {
  var all = results.querySelectorAll('li.highlighted');
  for (var i = 0; i < all.length; i++) all[i].classList.remove('highlighted');
  if (li) li.classList.add('highlighted');
}
function winnow() {
  var q = search.value.trim(); var ql = q.toLowerCase();
  results.innerHTML = ''; var n = 0;
  for (var i = 1; i < sel.options.length; i++) {
    var o = sel.options[i]; var t = o.textContent; var tl = t.toLowerCase();
    var at = -1;
    if (!ql) at = 0;
    else { var from = 0; for (;;) { var k = tl.indexOf(ql, from); if (k < 0) break; if (k === 0 || tl.charAt(k - 1) === ' ') { at = k; break; } from = k + 1; } }
    if (at < 0) continue;
    var li = document.createElement('li');
    li.className = 'active-result' + (o.selected ? ' result-selected' : '');
    li.setAttribute('data-option-array-index', String(i));
    li.innerHTML = ql ? esc(t.slice(0, at)) + '<em>' + esc(t.slice(at, at + q.length)) + '</em>' + esc(t.slice(at + q.length)) : esc(t);
    (function (idx, el) {
      el.addEventListener('mouseover', function () { highlight(el); });
      el.addEventListener('mouseup', function () { choose(idx); });
    })(i, li);
    results.appendChild(li); n++;
  }
  if (!n) { var none = document.createElement('li'); none.className = 'no-results'; none.innerHTML = 'No results match <span>' + esc(q) + '</span>'; results.appendChild(none); }
  else highlight(results.querySelector('li.active-result'));
  if (q) window.__searches.push(q);
}
function show() { if (open) return; open = true; cont.classList.add('chosen-with-drop', 'chosen-container-active'); search.value = ''; winnow(); search.focus(); }
function hide() { if (!open) return; open = false; cont.classList.remove('chosen-with-drop'); search.value = ''; results.innerHTML = ''; }
function choose(idx) {
  sel.selectedIndex = idx;
  face.textContent = sel.options[idx].textContent;
  single.classList.remove('chosen-default');
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  hide();
}
single.addEventListener('mousedown', function (e) { e.preventDefault(); if (open) hide(); else show(); });
// keyup_checker: a key typed while the drop is shut opens it (results_show), else winnows.
search.addEventListener('keyup', function (e) { if (e.key !== 'Enter' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Escape') { if (!open) { open = true; cont.classList.add('chosen-with-drop', 'chosen-container-active'); } winnow(); } });
search.addEventListener('focus', function () { cont.classList.add('chosen-container-active'); });
search.addEventListener('paste', function () { setTimeout(winnow, 50); });
search.addEventListener('keydown', function (e) {
  var h = results.querySelector('li.highlighted');
  if (e.key === 'Enter') { e.preventDefault(); if (h) choose(Number(h.getAttribute('data-option-array-index'))); }
  else if (e.key === 'Escape') hide();
  else if (e.key === 'ArrowDown' && h && h.nextElementSibling) { e.preventDefault(); highlight(h.nextElementSibling); }
  else if (e.key === 'ArrowUp' && h && h.previousElementSibling) { e.preventDefault(); highlight(h.previousElementSibling); }
});
document.addEventListener('mousedown', function (e) { if (open && !cont.contains(e.target)) hide(); });
// chosen listens for chosen:updated, never 'change': a script that sets the native select leaves the face stale.
window.__held = function () { var o = sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null; return { value: sel.value, text: o && o.value ? o.textContent : '', face: face.textContent }; };
document.getElementById('next').addEventListener('click', function () { var h = window.__held(); goNext(h.value, h.text); });
`);
};

// jQuery UI 1.12 autocomplete — AJAX source, delay 300, minLength 3, record id in a hidden input.
const JQUI_CSS = `
.ui-helper-hidden-accessible{border:0;clip:rect(0 0 0 0);height:1px;margin:-1px;overflow:hidden;padding:0;position:absolute;width:1px}
.ui-front{z-index:100}
.ui-menu{list-style:none;padding:0;margin:0;display:block;outline:0}
.ui-autocomplete{position:absolute;top:0;left:0;cursor:default}
.ui-widget-content{border:1px solid #c5c5c5;background:#fff;color:#333}
.ui-menu .ui-menu-item{margin:0;cursor:pointer}
.ui-menu .ui-menu-item-wrapper{position:relative;padding:3px 1em 3px .4em}
.ui-state-active{border:1px solid #003eff;background:#007fff;color:#fff}`;
const jquiPage = (mode: string): string => shell("Apply - Location", JQUI_CSS, `
<div class="row">
<label for="siteAddr">Site Address</label>
<input id="siteAddr" name="siteAddr" type="text" class="form-control ui-autocomplete-input" autocomplete="off" style="width:400px">
<input type="hidden" id="siteId" name="siteId" value="">
</div>`, `
var MODE = ${JSON.stringify(mode)};
var box = document.getElementById('siteAddr');
var hid = document.getElementById('siteId');
var menu = document.createElement('ul');
menu.id = 'ui-id-1'; menu.tabIndex = 0; menu.className = 'ui-menu ui-widget ui-widget-content ui-autocomplete ui-front'; menu.style.display = 'none';
document.body.appendChild(menu);
var live = document.createElement('div');
live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'assertive'); live.setAttribute('aria-relevant', 'additions'); live.className = 'ui-helper-hidden-accessible';
document.body.appendChild(live);
var timer = null, term = null, seq = 0, items = [], uid = 2;
function say(t) { var d = document.createElement('div'); d.textContent = t; live.appendChild(d); }
function closeMenu() { menu.style.display = 'none'; menu.innerHTML = ''; }
function activate(li) {
  var all = menu.querySelectorAll('.ui-state-active');
  for (var i = 0; i < all.length; i++) all[i].classList.remove('ui-state-active');
  if (li) li.firstChild.classList.add('ui-state-active');
}
function suggest(list) {
  items = list; menu.innerHTML = '';
  if (!list.length) { closeMenu(); say('No search results.'); return; }
  list.forEach(function (it) {
    var li = document.createElement('li'); li.className = 'ui-menu-item';
    var w = document.createElement('div'); w.id = 'ui-id-' + (uid++); w.tabIndex = -1; w.className = 'ui-menu-item-wrapper'; w.textContent = it.text;
    li.appendChild(w);
    li.addEventListener('mouseenter', function () { activate(li); });
    li.addEventListener('click', function () { select(it); });
    menu.appendChild(li);
  });
  var r = box.getBoundingClientRect();
  menu.style.cssText = 'display:block;width:' + r.width + 'px;top:' + (r.bottom + window.scrollY) + 'px;left:' + (r.left + window.scrollX) + 'px';
  say(list.length + (list.length > 1 ? ' results are' : ' result is') + ' available, use up and down arrow keys to navigate.');
}
function select(it) { box.value = it.text; hid.value = it.id; closeMenu(); box.focus(); }
menu.addEventListener('mousedown', function (e) { e.preventDefault(); });
box.addEventListener('input', function () {
  hid.value = '';
  clearTimeout(timer);
  timer = setTimeout(function () {
    var v = box.value;
    if (v === term) return;
    term = v;
    if (v.length < 3) { closeMenu(); return; }
    var my = ++seq; window.__searches.push(v);
    box.classList.add('ui-autocomplete-loading');
    fetch('/api/addr?mode=' + MODE + '&q=' + encodeURIComponent(v)).then(function (r) { return r.json(); }).then(function (list) {
      box.classList.remove('ui-autocomplete-loading');
      if (my !== seq) return;
      suggest(list);
    });
  }, 300);
});
box.addEventListener('keydown', function (e) {
  var act = menu.querySelector('.ui-state-active');
  var li = act ? act.parentNode : null;
  if (e.key === 'Escape') closeMenu();
  else if (e.key === 'ArrowDown' && menu.style.display !== 'none') { e.preventDefault(); activate(li ? li.nextElementSibling || li : menu.firstElementChild); }
  else if (e.key === 'Enter' && li) { e.preventDefault(); select(items[Array.prototype.indexOf.call(menu.children, li)]); }
});
box.addEventListener('blur', function () { setTimeout(closeMenu, 150); term = null; });
window.__held = function () { return { value: hid.value, text: hid.value ? box.value : '', face: box.value }; };
document.getElementById('next').addEventListener('click', function () { var h = window.__held(); goNext(h.value, h.text); });
`);

// W3C APG combobox, list autocomplete, async.
const ARIA_CSS = `
.combobox-list{position:relative;width:420px}
.combobox .group{display:inline-flex;padding:2px;border:1px solid #888}
.combobox .group input{width:380px;border:0;outline:0}
ul[role="listbox"]{margin:0;padding:0;position:absolute;left:4px;top:30px;list-style:none;background:#fff;display:none;width:400px;border:1px solid #888;max-height:250px;overflow:auto;z-index:2}
ul[role="listbox"] li[role="option"]{margin:0;display:block;padding:4px}
[role="listbox"] [role="option"][aria-selected="true"]{background:#def}`;
const ariaPage = (mode: string): string => shell("Apply - Location", ARIA_CSS, `
<div class="row">
<label for="cb1-input">Site Address</label>
<div class="combobox combobox-list">
  <div class="group">
    <input id="cb1-input" class="cb_edit" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="cb1-listbox">
    <button type="button" id="cb1-button" tabindex="-1" aria-label="Addresses" aria-expanded="false" aria-controls="cb1-listbox">&#9661;</button>
  </div>
  <ul id="cb1-listbox" role="listbox" aria-label="Addresses"></ul>
  <input type="hidden" id="siteParcel" name="siteParcel" value="">
</div>
</div>`, `
var MODE = ${JSON.stringify(mode)};
var box = document.getElementById('cb1-input');
var btn = document.getElementById('cb1-button');
var lb = document.getElementById('cb1-listbox');
var hid = document.getElementById('siteParcel');
var timer = null, seq = 0, items = [];
function setOpen(on) { lb.style.display = on ? 'block' : 'none'; box.setAttribute('aria-expanded', on ? 'true' : 'false'); btn.setAttribute('aria-expanded', on ? 'true' : 'false'); if (!on) box.removeAttribute('aria-activedescendant'); }
function setActive(li) {
  var all = lb.querySelectorAll('[aria-selected="true"]');
  for (var i = 0; i < all.length; i++) all[i].removeAttribute('aria-selected');
  if (li) { li.setAttribute('aria-selected', 'true'); box.setAttribute('aria-activedescendant', li.id); } else box.removeAttribute('aria-activedescendant');
}
function pick(it) { box.value = it.text; hid.value = it.id; setOpen(false); }
function render(list) {
  items = list; lb.innerHTML = '';
  list.forEach(function (it, i) {
    var li = document.createElement('li'); li.id = 'lb1-' + i; li.setAttribute('role', 'option'); li.textContent = it.text;
    li.addEventListener('click', function () { pick(it); });
    lb.appendChild(li);
  });
  setOpen(list.length > 0);
}
box.addEventListener('input', function () {
  hid.value = ''; clearTimeout(timer);
  var q = box.value.trim();
  if (q.length < 2) { setOpen(false); return; }
  timer = setTimeout(function () {
    var my = ++seq; window.__searches.push(q);
    fetch('/api/addr?mode=' + MODE + '&q=' + encodeURIComponent(q)).then(function (r) { return r.json(); }).then(function (list) { if (my === seq) render(list); });
  }, 200);
});
box.addEventListener('keydown', function (e) {
  var cur = box.getAttribute('aria-activedescendant'); var li = cur ? document.getElementById(cur) : null;
  if (e.key === 'ArrowDown') { e.preventDefault(); if (lb.style.display !== 'block' && items.length) setOpen(true); setActive(li ? li.nextElementSibling || lb.firstElementChild : lb.firstElementChild); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(li ? li.previousElementSibling || lb.lastElementChild : lb.lastElementChild); }
  else if (e.key === 'Enter') { if (li) { e.preventDefault(); pick(items[Number(li.id.slice(4))]); } }
  else if (e.key === 'Escape') { if (lb.style.display === 'block') setOpen(false); else { box.value = ''; hid.value = ''; } }
});
btn.addEventListener('click', function () { setOpen(lb.style.display !== 'block' && items.length > 0); box.focus(); });
box.addEventListener('blur', function () { setTimeout(function () { setOpen(false); }, 300); });
window.__held = function () { return { value: hid.value, text: hid.value ? box.value : '', face: box.value }; };
document.getElementById('next').addEventListener('click', function () { var h = window.__held(); goNext(h.value, h.text); });
`);

const PAGES: Record<string, (mode: string) => string> = { select2: select2Page, chosen: chosenPage, jqueryui: jquiPage, aria: ariaPage };

const REVIEW = `<!doctype html><html><head><title>Review Application</title></head><body>
<h1>Review</h1><p>Review your application before you submit it.</p>
<button type="button" id="submit">Submit Application</button></body></html>`;

const server = http.createServer((req, res) => {
  const u = new URL(req.url || "/", "http://x");
  if (u.pathname === "/api/addr") {
    const hits = search(u.searchParams.get("mode") || "exact", u.searchParams.get("q") || "");
    // A network round trip.
    setTimeout(() => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(hits)); }, 300);
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html" });
  if (u.pathname === "/review") return res.end(REVIEW);
  const m = /^\/w\/([a-z0-9]+)$/.exec(u.pathname);
  const page = m ? PAGES[m[1]] : undefined;
  if (!page) return res.end("<!doctype html><title>404</title>not found");
  res.end(page(u.searchParams.get("mode") || "exact"));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;
// --serve: keep the replicas up for a hand probe (pages at /w/<widget>?mode=exact|near|none).
if (process.argv.includes("--serve")) {
  console.log(`serving ${base}`);
  await new Promise(() => undefined);
}

const browser = await chromium.launch();
const ctx = await browser.newContext();
await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");

// The planner: binds "Site Address" (the FIRST field so labelled — what a planner that reads labels
// does) to the job's street, and the project name to a literal.
let plannerSaw: string[] = [];
const planner: LearnPlanner = async (req) => {
  if (/review/i.test(req.pageTitle || "")) return { fills: [], atReview: true };
  plannerSaw = req.fields.map((f, i) => `${i}:${f.fieldType}${(f as { fillStrategy?: string }).fillStrategy ? `/${(f as { fillStrategy?: string }).fillStrategy}` : ""}:"${String(f.label ?? "").slice(0, 40)}"`);
  const fills: Array<{ selectorIndex: number; value: string; field?: string }> = [];
  const name = req.fields.findIndex((f) => f.label === "Project Name");
  const site = req.fields.findIndex((f) => /site address/i.test(String(f.label ?? "")));
  if (name >= 0) fills.push({ selectorIndex: name, value: "Synthetic Test Job", field: "projectName" });
  if (site >= 0) fills.push({ selectorIndex: site, value: JOB.street, field: "street" });
  const next = req.fields.findIndex((f) => f.label === "Next");
  return { fills, atReview: false, ...(next >= 0 ? { advanceSelectorIndex: next } : {}) };
};

type Held = { value: string; text: string; face: string };
const held = async (page: Page): Promise<Held | null> =>
  page.evaluate(() => (window as unknown as { __held?: () => Held }).__held?.() ?? null).catch(() => null);
const reviewHeld = (page: Page): { value: string; text: string } | null => {
  if (!/\/review/.test(page.url())) return null;
  const u = new URL(page.url());
  return { value: u.searchParams.get("held") || "", text: u.searchParams.get("text") || "" };
};

async function learn(widget: string, mode: string, maxPages = 2): Promise<{ result: LearnResult; page: Page; ms: number; before: Held | null }> {
  const page = await ctx.newPage();
  const url = `${base}/w/${widget}?mode=${mode}`;
  await page.goto(url);
  const adapter = new AutoLearnAdapter(`Corpus ${widget} ${mode}`, planner, { maxPages, siteIdentity: { city: JOB.city, zip: JOB.zip } });
  (adapter as unknown as { page: unknown }).page = page;
  const t0 = Date.now();
  const result = await adapter.learn(
    { portalUrl: url } as never,
    { projectAddress: `${JOB.street}, ${JOB.city}, ${JOB.state}, ${JOB.zip}`, city: JOB.city, state: JOB.state, zip: JOB.zip, homeownerName: "Synthetic Owner", permitType: "building" } as never,
  );
  const ms = Date.now() - t0;
  return { result, page, ms, before: /\/review/.test(page.url()) ? null : await held(page) };
}

async function replay(widget: string, mode: string, step: RecipeStep, job: typeof JOB): Promise<{ data: Record<string, unknown>; ok: boolean; message: string; page: Page; after: Held | null; ms: number }> {
  const page = await ctx.newPage();
  const url = `${base}/w/${widget}?mode=${mode}`;
  const recipe = {
    id: `r-${widget}-${mode}`, scopeType: "ahj", profileKey: "ut|marrowvale|x", state: "UT", ahj: "Marrowvale", utility: "",
    portalPlatform: "generic", portalUrl: url, status: "complete", version: 1,
    steps: [{ action: "goto", phase: "open", value: url, note: "entry url" }, step],
    createdBy: "test", createdAt: "", updatedAt: "", notes: "", discipline: "structural",
  } as unknown as PortalRecipe;
  const adapter = new RecipeAdapter(recipe, { street: job.street, city: job.city, zip: job.zip, projectAddress: `${job.street}, ${job.city}, ${job.state}, ${job.zip}` }, {}, { autoSubmit: false });
  (adapter as unknown as { page: unknown }).page = page;
  const t0 = Date.now();
  const r = await adapter.fillApplication({} as never);
  const ms = Date.now() - t0;
  return { data: (r.data ?? {}) as Record<string, unknown>, ok: r.ok, message: String(r.message ?? ""), page, after: await held(page), ms };
}

const stepLine = (s: RecipeStep): string => `${s.action}:${s.note ?? ""}${s.fillStrategy ? `[${s.fillStrategy}]` : ""}${s.field ? `{${s.field}}` : ""}${s.value ? `="${String(s.value).slice(0, 50)}"` : ""}`;
const siteStepOf = (steps: RecipeStep[]): RecipeStep | undefined =>
  steps.find((s) => (s.action === "fill" || s.action === "select") && (s.field === "street" || /site address|search for an address/i.test(String(s.note ?? ""))));

/** How the learner's field scan reads the widget at rest. */
async function classify(widget: string): Promise<void> {
  const page = await ctx.newPage();
  await page.goto(`${base}/w/${widget}?mode=exact`);
  const fields = (await page.$$eval(EXTRACT_SEL, extractFieldsInPage)).map(toExtractedField);
  console.log(`   [${widget}] scan: ${JSON.stringify(fields.map((f) => `${f.fieldType}${f.fillStrategy ? `/${f.fillStrategy}` : ""}:"${String(f.label ?? "").slice(0, 30)}"`))}`);
  const site = fields.filter((f) => /site address/i.test(String(f.label ?? "")));
  check("scan: the lookup is offered to the planner under its label \"Site Address\"", site.length >= 1, JSON.stringify(fields.map((f) => f.label)));
  await page.close();
}

/** The learner's own fill path, called directly on the control the learner would fill, and its read-back. */
async function directFill(widget: string): Promise<void> {
  const page = await ctx.newPage();
  await page.goto(`${base}/w/${widget}?mode=exact`);
  if (widget === "select2" || widget === "chosen") {
    const loc = page.locator("#site");
    const took = await selectWithFallback(page, loc, JOB.street);
    const h = await held(page);
    const readBack = await typeaheadHeldValue(loc);
    console.log(`   [${widget}] direct selectWithFallback: took=${took} held=${JSON.stringify(h)} typeaheadHeldValue=${JSON.stringify(readBack)}`);
    check("direct (selectWithFallback on the native select): the job's record is stored, not a neighbour's",
      took && h?.value === "rec-4821w", `took=${took} held=${JSON.stringify(h)}`);
    check("direct: the read-back (typeaheadHeldValue) says the job's address is held",
      readBack === JOB_LINE, `read back ${JSON.stringify(readBack)}`);
    // A NON-AJAX select2 (its options preloaded in the hidden select, the commonest select2 of all):
    // the address book holds a 5-digit neighbour whose line CONTAINS the job's, sorted first.
    if (widget === "select2") {
      const p3 = await ctx.newPage();
      await p3.goto(`${base}/w/select2?mode=near`);
      await p3.evaluate((recs: Rec[]) => {
        const sel = document.getElementById("site") as HTMLSelectElement;
        for (const r of recs) { const o = document.createElement("option"); o.value = r.id; o.textContent = r.text; sel.appendChild(o); }
      }, BOOKS.near);
      const took3 = await selectWithFallback(p3, p3.locator("#site"), JOB.street);
      const h3 = await held(p3);
      console.log(`   [select2] preloaded near-miss selectWithFallback: took=${took3} held=${JSON.stringify(h3)}`);
      check("preloaded select2, near miss: the select path never takes a neighbour (14821 for 4821)", !took3 && (h3?.value ?? "") === "", `took=${took3} held=${JSON.stringify(h3)}`);
      await p3.close();
    }
    // DIAGNOSTIC (not the learner's own route today): the widget's OWN search box, opened the way a
    // person opens it (a real pointer press on the face for select2, whose box exists only while open;
    // chosen's box is always in the DOM), handed to fillTypeahead — does the shared typeahead path
    // pick right and refuse a near miss once it is given the box?
    for (const mode of ["exact", "near"]) {
      const p2 = await ctx.newPage();
      await p2.goto(`${base}/w/${widget}?mode=${mode}`);
      let box;
      if (widget === "select2") { await p2.locator(".select2-selection").click(); box = p2.locator(".select2-container--open .select2-search__field"); }
      else box = p2.locator("#site_chosen input.chosen-search-input");
      const out = await fillTypeahead(p2, box, { value: JOB.street, mode: "site", site: { street: JOB.street, city: JOB.city, zip: JOB.zip, state: JOB.state } });
      const h2 = await held(p2);
      console.log(`   [${widget}] diagnostic fillTypeahead on the widget's own search box (${mode}): outcome=${out.outcome} why=${"why" in out ? out.why.slice(0, 200) : ""} held=${JSON.stringify(h2)}`);
      if (mode === "exact") check("diagnostic: once given the widget's own search box, fillTypeahead stores the job's record", out.outcome === "picked" && h2?.value === "rec-4821w", `${JSON.stringify(out).slice(0, 300)} held=${JSON.stringify(h2)}`);
      else check("diagnostic: ...and refuses the near miss (nothing stored)", out.outcome !== "picked" && (h2?.value ?? "") === "", `${JSON.stringify(out).slice(0, 300)} held=${JSON.stringify(h2)}`);
      await p2.close();
    }
  } else {
    const loc = page.locator(widget === "jqueryui" ? "#siteAddr" : "#cb1-input");
    const out = await fillTypeahead(page, loc, { value: JOB.street, mode: "site", site: { street: JOB.street, city: JOB.city, zip: JOB.zip, state: JOB.state } });
    const h = await held(page);
    const readBack = await typeaheadHeldValue(loc);
    console.log(`   [${widget}] direct fillTypeahead: outcome=${out.outcome} why=${"why" in out ? out.why.slice(0, 160) : ""} held=${JSON.stringify(h)} read=${JSON.stringify(readBack)}`);
    check("direct (fillTypeahead): picked the job's address and its record id is stored",
      out.outcome === "picked" && h?.value === "rec-4821w", `${JSON.stringify(out).slice(0, 300)} held=${JSON.stringify(h)}`);
    check("direct: the read-back (typeaheadHeldValue) says the job's address is held", readBack === JOB_LINE, JSON.stringify(readBack));
  }
  await page.close();
}

const ONLY = (() => { const i = process.argv.indexOf("--only"); return i >= 0 ? String(process.argv[i + 1] || "").split(",") : null; })();
const WIDGETS = ["select2", "chosen", "jqueryui", "aria"].filter((w) => !ONLY || ONLY.includes(w));

for (const widget of WIDGETS) {
  current = widget;
  console.log(`\n== ${widget} ==`);
  await classify(widget);
  await directFill(widget);

  // LEARN, EXACT
  let recorded: RecipeStep | undefined;
  {
    const { result, page, ms, before } = await learn(widget, "exact");
    recorded = siteStepOf(result.steps);
    const rv = reviewHeld(page);
    console.log(`   learn exact: ${ms} ms planner saw ${JSON.stringify(plannerSaw)}`);
    console.log(`   steps=${JSON.stringify(result.steps.map(stepLine))} stop=${result.stopReason ?? "-"} misses=${JSON.stringify(result.typeaheadMisses ?? [])}`);
    if (!rv) console.log(`   ended at ${page.url()} held=${JSON.stringify(before)} message=${result.message.slice(0, 400)}`);
    check("learn: the job's address is picked and the application advanced (the form posted the job's record)",
      rv?.value === "rec-4821w", `review=${JSON.stringify(rv)} ended=${page.url()} held=${JSON.stringify(before)}`);
    check("learn: the lookup step is recorded BOUND to the street (never the suggestion's literal text)",
      !!recorded && recorded.field === "street", `recorded ${JSON.stringify(recorded)}`);
    check("learn: nothing is reported as not picked", !(result.typeaheadMisses ?? []).length, JSON.stringify(result.typeaheadMisses));
    await page.close();
  }

  // REPLAY, EXACT (this job, then another job)
  if (recorded) {
    const r = await replay(widget, "exact", recorded, JOB);
    console.log(`   replay exact: ${r.ms} ms ok=${r.ok} held=${JSON.stringify(r.after)} skipped=${JSON.stringify(r.data.skipped)} warn=${JSON.stringify(((r.data.driftWarnings as string[]) ?? []).slice(0, 3))}`);
    check("replay: the recorded step stores the job's record", r.after?.value === "rec-4821w" && r.after?.text === JOB_LINE, JSON.stringify(r.after));
    check("replay: the step is not skipped", Array.isArray(r.data.skipped) && (r.data.skipped as string[]).length === 0, JSON.stringify(r.data.skipped));
    await r.page.close();
    const o = await replay(widget, "exact", recorded, OTHER_JOB);
    console.log(`   replay other job: held=${JSON.stringify(o.after)}`);
    check("replay: for ANOTHER job it stores that job's record (E, not its W neighbour)",
      o.after?.value === "rec-77e" && o.after?.text === OTHER_LINE, JSON.stringify(o.after));
    await o.page.close();
  } else {
    check("replay: a recorded lookup step to replay", false, "the learn recorded no Site Address step");
  }

  // LEARN, NEAR MISS: nothing stored, never advanced on a neighbour
  {
    const { result, page, ms, before } = await learn(widget, "near");
    const rv = reviewHeld(page);
    const step = siteStepOf(result.steps);
    console.log(`   learn near: ${ms} ms stop=${result.stopReason ?? "-"} review=${JSON.stringify(rv)} held=${JSON.stringify(before)} misses=${JSON.stringify(result.typeaheadMisses ?? [])}`);
    console.log(`   steps=${JSON.stringify(result.steps.map(stepLine))} message=${result.message.slice(0, 300)}`);
    check("learn near-miss: no neighbour's record is stored or posted",
      !rv && (before?.value ?? "") === "", `review=${JSON.stringify(rv)} held=${JSON.stringify(before)}`);
    check("learn near-miss: no lookup step recorded for it", !step, JSON.stringify(step));
    check("learn near-miss: the miss is said (a question or a named not-picked), not dropped",
      result.stopReason === "typeahead_question" || (result.typeaheadMisses ?? []).length > 0 || /not picked|not offered|did not hold|offer/i.test(result.message),
      `stop=${result.stopReason} misses=${JSON.stringify(result.typeaheadMisses)} message=${result.message.slice(0, 300)}`);
    await page.close();
  }

  // REPLAY, NEAR MISS and NO MATCH: refused, nothing stored
  if (recorded) {
    for (const mode of ["near", "none"]) {
      const r = await replay(widget, mode, recorded, JOB);
      const warnings = (r.data.driftWarnings as string[] | undefined) ?? [];
      console.log(`   replay ${mode}: ${r.ms} ms ok=${r.ok} held=${JSON.stringify(r.after)} skipped=${JSON.stringify(r.data.skipped)} msg=${r.message.slice(0, 200)} warn=${JSON.stringify(warnings.slice(0, 3))}`);
      check(`replay ${mode}: nothing stored (never a neighbour's record)`, (r.after?.value ?? "") === "", JSON.stringify(r.after));
      check(`replay ${mode}: the step is refused out loud (stopped, or a FAILED/skipped step), never a silent accept`,
        !r.ok || (Array.isArray(r.data.skipped) && (r.data.skipped as string[]).length > 0) || warnings.some((w) => /FAILED/.test(w)),
        `ok=${r.ok} skipped=${JSON.stringify(r.data.skipped)} warnings=${JSON.stringify(warnings)}`);
      await r.page.close();
    }
  }
}

await browser.close();
server.close();
console.log("\nSUMMARY");
for (const [w, r] of Object.entries(results)) console.log(`  ${w}: ${r.pass} passed, ${r.fail.length} failed${r.fail.length ? ` — ${r.fail.join(" | ")}` : ""}`);
console.log(`  known-red (quarantined, see widgetCorpusKnownRed.ts): ${knownRed}`);
console.log(failures === 0 ? "widgetCorpus_lookups_a.dom.smoke: PASS" : `widgetCorpus_lookups_a.dom.smoke: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
