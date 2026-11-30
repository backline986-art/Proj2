// WIDGET CORPUS: DATE INPUTS (owner goal 2026-11-25: "it must be able to go through and learn
// without needing to go back and code it again").
//
// Six date widgets a permit / interconnection portal really ships, each a synthetic replica of the
// LIBRARY'S OWN DOM and behaviour (not of any portal), driven through the REAL learner and replay:
//   native       <input type=date min max required>: the value is ISO, the browser refuses a
//                malformed assignment, an out-of-range value is kept but invalid (validity).
//   bootstrap    bootstrap-datepicker 1.9 (format mm/dd/yyyy, startDate/endDate, forceParse,
//                autoclose): text input + div.datepicker.datepicker-dropdown.dropdown-menu appended
//                to <body>, shown on focus, hidden on Escape/Tab KEYDOWN IN THE INPUT or a mousedown
//                outside; forceParse runs on HIDE (not on blur): the typed text is parsed by the
//                format's parts (month setter is modulo 12) and rewritten, an out-of-range date is
//                dropped (the box is emptied).
//   jqueryui     jQuery UI 1.13 datepicker (dateFormat mm/dd/yy, minDate/maxDate): input.hasDatepicker
//                + the one #ui-datepicker-div, shown on focus, Escape/Tab keydown in the input or a
//                mousedown outside hides it; keyup parses strictly (a mismatch is ignored, the typed
//                text is NEVER rewritten); the page's validator (jquery-validate style) marks a bad
//                or out-of-range date aria-invalid + label.error and keeps the text.
//   flatpickr    flatpickr 4.6 with altInput (dateFormat Y-m-d, altFormat "F j, Y", minDate/maxDate,
//                allowInput false): the ORIGINAL input (the one label[for] names) becomes type=hidden
//                and carries the posted ISO value; a new READONLY, id-less, label-less alt input shows
//                "February 14, 2027"; div.flatpickr-calendar (.open) with span.flatpickr-day
//                [aria-label="February 14, 2027"], .flatpickr-disabled outside the range, opened on
//                focus/click of the alt input; Escape on the document / mousedown outside closes it.
//                (Modelled from flatpickr 4.6.13's documented altInput behaviour, from memory: the
//                library source was not fetched for this file.)
//   threeselect  three native selects (Month names / Day 1-31 / Year 2025-2028) under one legend,
//                combined into a hidden input; the day list is rebuilt to the month's length.
//   masked       a MM/DD/YYYY mask (inputmask-style): every input event is reduced to its digits and
//                re-slashed; on blur an incomplete or impossible date is CLEARED with an error, an
//                out-of-range one is kept and marked aria-invalid. ?order=dmy: DD/MM/YYYY.
//
// For each widget: a person-style drive proves the replica (click the calendar, type the keys);
// the LEARN must enter the job's date so the FORM POSTS IT (truth = what Next posted to the fixture
// server), its read-back must say held, the recorded step must REPLAY for another job's date, and a
// NEAR-MISS (a date the widget's range refuses) must be refused, never a nearby date, never "held".
// Synthetic data only. Red rows are the deliverable; nothing here is softened to go green.
//
//   npx tsx portal-bot/src/adapters/widgetCorpus_dates.dom.smoke.ts
// dom-smoke-timeout: 3600
// (measured 2026-11-25: native ~9 min, bootstrap/jqueryui/masked ~7 min each, threeselect ~6 min,
//  flatpickr ~20 min — every flatpickr learn spends ~341 s on the readonly alt input.)
import "../smokeArtifactDirs"; // hand-run safe: artifact dirs default to a temp folder, never data/
import http from "node:http";
import { chromium, type Page } from "playwright";
import type { PortalRecipe, RecipeStep } from "../../../shared/src/types";
import { AutoLearnAdapter, EXTRACT_SEL, extractFieldsInPage, toExtractedField, type LearnPlanner, type LearnResult } from "./autoLearnAdapter";
import { RecipeAdapter } from "./recipeAdapter";
import { withDeadline } from "../smokeDeadline";
import { knownRedReason } from "./widgetCorpusKnownRed";

// ---- bookkeeping -------------------------------------------------------------------------------
type Row = { widget: string; check: string; ok: boolean; detail: string; knownRed?: boolean };
const rows: Row[] = [];
const check = (widget: string, label: string, ok: boolean, detail = ""): void => {
  const kr = knownRedReason(widget, label);
  rows.push({ widget, check: label, ok, detail, knownRed: !ok && !!kr });
  if (ok) console.log(`  ok   - [${widget}] ${label}${kr ? "   (now passing: remove its known-red entry)" : ""}`);
  else if (kr) console.log(`  known-red - [${widget}] ${label}\n         (${kr})`);
  else console.error(`  FAIL - [${widget}] ${label}\n         ${detail}`);
};

// ---- synthetic dates ---------------------------------------------------------------------------
type D = { y: number; m: number; d: number };
const p2 = (n: number): string => String(n).padStart(2, "0");
const ISO = (x: D): string => `${x.y}-${p2(x.m)}-${p2(x.d)}`;
const US = (x: D): string => `${p2(x.m)}/${p2(x.d)}/${x.y}`;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const LONG = (x: D): string => `${MONTHS[x.m - 1]} ${x.d}, ${x.y}`;
const JOB_A: D = { y: 2027, m: 2, d: 14 };   // the learn job's commissioning estimate
const JOB_B: D = { y: 2027, m: 3, d: 9 };    // another job, for the replay
const OUT: D = { y: 2029, m: 6, d: 20 };     // past every widget's range (max 2028-12-31)
const LABEL_DATE = "Estimated Commissioning Date";
const LABEL_START = "Planned start"; // no "date" in it: the learner's Escape/sweep is keyed on the label

// ---- the replicas ------------------------------------------------------------------------------
const SHELL_CSS = `body{font:14px sans-serif;margin:0;padding:16px} .row{margin:10px 0} .err{color:#b00}
  .sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);border:0}
  label.error{color:#b00;margin-left:6px} input.error{border-color:#b00}`;

/** Every page: one date control, Next directly under it (where a popup lands), Next posts the form. */
const shell = (key: string, body: string, script: string, css = ""): string => `<!doctype html><html><head><meta charset="utf-8">
<title>Schedule - Application</title><style>${SHELL_CSS}${css}</style></head><body>
<h1>Interconnection Application</h1><h2>Schedule</h2>
<form id="f" onsubmit="return false" autocomplete="off">
${body}
<div id="err" class="err" role="alert"></div>
<div class="row"><button type="button" id="next">Next</button></div>
</form>
<script>
var KEY = ${JSON.stringify(key)};
window.__nextClicks = 0;
function postForm() {
  var fd = new FormData(document.getElementById('f')); var o = {};
  fd.forEach(function (v, k) { o[k] = String(v); });
  o.__popupAtNext = String(window.__popupAtNext || '');
  fetch('/post?k=' + encodeURIComponent(KEY), { method: 'POST', body: JSON.stringify(o) })
    .then(function () { location.href = '/review?k=' + encodeURIComponent(KEY); });
}
function pad(n) { return (n < 10 ? '0' : '') + n; }
function digitsOf(s) { var o = ''; for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); if (c >= 48 && c <= 57) o += s[i]; } return o; }
function numberRuns(s) { var out = [], cur = ''; for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); if (c >= 48 && c <= 57) cur += s[i]; else if (cur) { out.push(cur); cur = ''; } } if (cur) out.push(cur); return out; }
var MIN = new Date(2026, 0, 1), MAX = new Date(2028, 11, 31);
function inRange(d) { return d && d.getTime() >= MIN.getTime() && d.getTime() <= MAX.getTime(); }
var MONTHS = ${JSON.stringify(MONTHS)};
// WHAT NEXT'S CLICK MET: registered before any widget's own listener, in the capture phase, so it
// reads the popup's state before a mousedown-outside closes it; posted with the form.
window.__popupAtNext = '';
document.addEventListener('mousedown', function (e) {
  if (!e.target || e.target.id !== 'next') return;
  var open = Array.prototype.some.call(document.querySelectorAll('.datepicker-dropdown, #ui-datepicker-div, .flatpickr-calendar.open'), function (p) { return getComputedStyle(p).display !== 'none' && getComputedStyle(p).visibility !== 'hidden'; });
  window.__popupAtNext = open ? 'open' : 'closed';
}, true);
${script}
</script></body></html>`;

const labelText = (q: URLSearchParams): string => q.get("label") === "start" ? LABEL_START : LABEL_DATE;

function nativePage(key: string, q: URLSearchParams): string {
  const L = labelText(q);
  return shell(key, `<div class="row"><label for="cod">${L}</label> <input type="date" id="cod" name="commissioning_date" min="2026-01-01" max="2028-12-31" required></div>`, `
document.getElementById('next').addEventListener('click', function () {
  window.__nextClicks++;
  var el = document.getElementById('cod');
  if (!el.value || !el.checkValidity()) { document.getElementById('err').textContent = ${JSON.stringify(L)} + ': ' + (el.validationMessage || 'required'); return; }
  postForm();
});`);
}

function bootstrapPage(key: string, q: URLSearchParams): string {
  const L = labelText(q);
  return shell(key, `<div class="row"><label for="cod">${L}</label> <input type="text" class="form-control datepicker" id="cod" name="commissioning_date" data-provide="datepicker" data-date-format="mm/dd/yyyy" data-date-start-date="01/01/2026" data-date-end-date="12/31/2028" required></div>`, `
// bootstrap-datepicker 1.9 (subset faithful to the parts a filler meets)
(function () {
  var input = document.getElementById('cod');
  var picker = document.createElement('div');
  picker.className = 'datepicker datepicker-dropdown dropdown-menu datepicker-orient-left datepicker-orient-bottom';
  picker.style.display = 'none';
  picker.innerHTML = '<div class="datepicker-days" style="display:block"><table class="table-condensed"><thead></thead><tbody></tbody><tfoot><tr><th colspan="7" class="today" style="display:none">Today</th></tr><tr><th colspan="7" class="clear" style="display:none">Clear</th></tr></tfoot></table></div>'
    + '<div class="datepicker-months" style="display:none"></div><div class="datepicker-years" style="display:none"></div>';
  document.body.appendChild(picker);
  var shown = false, dates = [], today = new Date(); var view = new Date(today.getFullYear(), today.getMonth(), 1);
  window.__bsdp = { shownAfterBlur: null };
  function fmt(d) { return pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + '/' + d.getFullYear(); }
  // parseDate: parts assigned by the format (mm, dd, yyyy), applied yyyy, mm, dd; month setter modulo 12.
  function parse(s) {
    var parts = numberRuns(s || ''); if (parts.length !== 3) return null;
    var t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    t.setFullYear(parseInt(parts[2], 10));
    var v = parseInt(parts[0], 10) - 1; while (v < 0) v += 12; v = v % 12;
    t.setMonth(v); while (t.getMonth() !== v) t.setDate(t.getDate() - 1);
    t.setDate(parseInt(parts[1], 10));
    return isNaN(t.getTime()) ? null : t;
  }
  function render() {
    var head = picker.querySelector('thead'), body = picker.querySelector('tbody');
    head.innerHTML = '<tr><th class="prev">&laquo;</th><th colspan="5" class="datepicker-switch">' + MONTHS[view.getMonth()] + ' ' + view.getFullYear() + '</th><th class="next">&raquo;</th></tr>'
      + '<tr><th class="dow">Su</th><th class="dow">Mo</th><th class="dow">Tu</th><th class="dow">We</th><th class="dow">Th</th><th class="dow">Fr</th><th class="dow">Sa</th></tr>';
    var start = new Date(view.getFullYear(), view.getMonth(), 1); start.setDate(1 - start.getDay());
    var html = '';
    for (var w = 0; w < 6; w++) {
      html += '<tr>';
      for (var i = 0; i < 7; i++) {
        var d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7 + i);
        var cls = ['day'];
        if (d.getTime() < view.getTime()) cls.push('old');
        else if (d.getTime() >= new Date(view.getFullYear(), view.getMonth() + 1, 1).getTime()) cls.push('new');
        if (!inRange(d)) cls.push('disabled');
        if (dates[0] && dates[0].getTime() === d.getTime()) cls.push('active');
        html += '<td class="' + cls.join(' ') + '" data-date="' + d.getTime() + '">' + d.getDate() + '</td>';
      }
      html += '</tr>';
    }
    body.innerHTML = html;
  }
  function show() {
    if (shown) return; shown = true; render();
    var r = input.getBoundingClientRect();
    picker.style.cssText = 'display:block;position:absolute;top:' + (r.bottom + window.scrollY + 2) + 'px;left:' + (r.left + window.scrollX) + 'px;z-index:1000;background:#fff;border:1px solid #999;padding:4px';
  }
  function setValue() { input.value = dates[0] ? fmt(dates[0]) : ''; input.dispatchEvent(new Event('change', { bubbles: true })); }
  function hide() {
    if (!shown) return; shown = false; picker.style.display = 'none';
    if (input.value) { update(); setValue(); } // forceParse, on hide
  }
  function update() { var d = parse(input.value); dates = d && inRange(d) ? [d] : []; if (dates[0]) view = new Date(dates[0].getFullYear(), dates[0].getMonth(), 1); if (shown) render(); }
  input.addEventListener('focus', show);
  input.addEventListener('click', show);
  input.addEventListener('keyup', function (e) { if (e.key !== 'Escape' && e.key !== 'Tab' && e.key !== 'Enter') update(); });
  input.addEventListener('keydown', function (e) { if (!shown) return; if (e.key === 'Escape' || e.key === 'Tab') hide(); else if (e.key === 'Enter') { e.preventDefault(); hide(); } });
  input.addEventListener('blur', function () { setTimeout(function () { window.__bsdp.shownAfterBlur = shown; }, 0); });
  document.addEventListener('mousedown', function (e) { if (shown && e.target !== input && !picker.contains(e.target)) hide(); });
  picker.addEventListener('mousedown', function (e) { e.preventDefault(); });
  picker.addEventListener('click', function (e) {
    var t = e.target;
    if (t.classList.contains('prev')) { view = new Date(view.getFullYear(), view.getMonth() - 1, 1); render(); return; }
    if (t.classList.contains('next')) { view = new Date(view.getFullYear(), view.getMonth() + 1, 1); render(); return; }
    if (t.classList.contains('day') && !t.classList.contains('disabled')) { dates = [new Date(Number(t.getAttribute('data-date')))]; setValue(); hide(); }
  });
})();
document.getElementById('next').addEventListener('click', function () {
  window.__nextClicks++;
  var v = document.getElementById('cod').value;
  var p = numberRuns(v); var d = p.length === 3 ? new Date(+p[2], +p[0] - 1, +p[1]) : null;
  if (!v || !d || !inRange(d) || v.length !== 10) { document.getElementById('err').textContent = ${JSON.stringify(L)} + ' is required'; return; }
  postForm();
});`);
}

function jqueryUiPage(key: string, q: URLSearchParams): string {
  const L = labelText(q);
  return shell(key, `<div class="row"><label for="cod">${L}</label> <input type="text" id="cod" name="commissioning_date" class="hasDatepicker" required></div>`, `
// jQuery UI 1.13 datepicker + a jquery-validate style "date" rule
(function () {
  var input = document.getElementById('cod');
  var div = document.createElement('div');
  div.id = 'ui-datepicker-div';
  div.className = 'ui-datepicker ui-widget ui-widget-content ui-helper-clearfix ui-corner-all';
  div.style.display = 'none';
  document.body.appendChild(div);
  var shown = false, selected = null, today = new Date(); var draw = new Date(today.getFullYear(), today.getMonth(), 1);
  window.__jqui = { shownAfterBlur: null };
  function fmt(d) { return pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + '/' + d.getFullYear(); }
  // parseDate("mm/dd/yy"): 1-2 digit month, literal '/', 1-2 digit day, '/', 4 digit year; anything else throws.
  function parse(s) {
    var i = 0; function num(max) { var st = i; while (i < s.length && i - st < max && s.charCodeAt(i) >= 48 && s.charCodeAt(i) <= 57) i++; if (i === st) throw 'Missing number'; return parseInt(s.slice(st, i), 10); }
    function lit(c) { if (s[i] !== c) throw 'Unexpected literal'; i++; }
    var m = num(2); lit('/'); var d = num(2); lit('/'); var y = num(4);
    if (i < s.length) throw 'Extra/unparsed characters found in date';
    var t = new Date(y, m - 1, d); if (t.getFullYear() !== y || t.getMonth() !== m - 1 || t.getDate() !== d) throw 'Invalid date';
    return t;
  }
  function render() {
    var y = draw.getFullYear(), m = draw.getMonth();
    var prevOff = new Date(y, m, 0).getTime() < MIN.getTime(), nextOff = new Date(y, m + 1, 1).getTime() > MAX.getTime();
    var h = '<div class="ui-datepicker-header ui-widget-header ui-helper-clearfix ui-corner-all">'
      + '<a class="ui-datepicker-prev ui-corner-all' + (prevOff ? ' ui-state-disabled' : '') + '" data-handler="prev" data-event="click" title="Prev"><span class="ui-icon ui-icon-circle-triangle-w">Prev</span></a>'
      + '<a class="ui-datepicker-next ui-corner-all' + (nextOff ? ' ui-state-disabled' : '') + '" data-handler="next" data-event="click" title="Next"><span class="ui-icon ui-icon-circle-triangle-e">Next</span></a>'
      + '<div class="ui-datepicker-title"><span class="ui-datepicker-month">' + MONTHS[m] + '</span>&#xa0;<span class="ui-datepicker-year">' + y + '</span></div></div>'
      + '<table class="ui-datepicker-calendar"><thead><tr><th scope="col" class="ui-datepicker-week-end"><span title="Sunday">Su</span></th><th scope="col"><span title="Monday">Mo</span></th><th scope="col"><span title="Tuesday">Tu</span></th><th scope="col"><span title="Wednesday">We</span></th><th scope="col"><span title="Thursday">Th</span></th><th scope="col"><span title="Friday">Fr</span></th><th scope="col" class="ui-datepicker-week-end"><span title="Saturday">Sa</span></th></tr></thead><tbody>';
    var first = new Date(y, m, 1).getDay(), days = new Date(y, m + 1, 0).getDate(), cell = 0;
    for (var w = 0; w < 6 && cell < first + days; w++) {
      h += '<tr>';
      for (var i = 0; i < 7; i++, cell++) {
        var dn = cell - first + 1;
        if (dn < 1 || dn > days) { h += '<td class="ui-datepicker-other-month ui-datepicker-unselectable ui-state-disabled">&#xa0;</td>'; continue; }
        var d = new Date(y, m, dn);
        if (!inRange(d)) { h += '<td class="ui-datepicker-unselectable ui-state-disabled"><span class="ui-state-default">' + dn + '</span></td>'; continue; }
        var act = selected && selected.getTime() === d.getTime();
        h += '<td class="' + (act ? 'ui-datepicker-current-day' : '') + '" data-handler="selectDay" data-event="click" data-month="' + m + '" data-year="' + y + '"><a class="ui-state-default' + (act ? ' ui-state-active' : '') + '" href="#" aria-current="' + (act ? 'true' : 'false') + '" data-date="' + dn + '">' + dn + '</a></td>';
      }
      h += '</tr>';
    }
    div.innerHTML = h + '</tbody></table>';
  }
  function show() {
    if (shown) return; shown = true; if (selected) draw = new Date(selected.getFullYear(), selected.getMonth(), 1); render();
    var r = input.getBoundingClientRect();
    div.style.cssText = 'position:absolute;top:' + (r.bottom + window.scrollY) + 'px;left:' + (r.left + window.scrollX) + 'px;z-index:1;display:block;background:#fff;border:1px solid #999;padding:4px';
  }
  function hide() { if (!shown) return; shown = false; div.style.display = 'none'; }
  input.addEventListener('focus', show);
  input.addEventListener('keydown', function (e) { if (!shown) return; if (e.key === 'Escape' || e.key === 'Tab') hide(); else if (e.key === 'Enter') { e.preventDefault(); if (selected) { input.value = fmt(selected); input.dispatchEvent(new Event('change', { bubbles: true })); } hide(); } });
  input.addEventListener('keypress', function (e) { if (e.key.length === 1 && '0123456789/'.indexOf(e.key) < 0) e.preventDefault(); }); // constrainInput
  input.addEventListener('keyup', function () { try { var d = parse(input.value); if (inRange(d)) { selected = d; draw = new Date(d.getFullYear(), d.getMonth(), 1); if (shown) render(); } } catch (x) { /* ignored, text kept */ } });
  input.addEventListener('blur', function () { setTimeout(function () { window.__jqui.shownAfterBlur = shown; }, 0); });
  document.addEventListener('mousedown', function (e) { if (shown && e.target !== input && !div.contains(e.target)) hide(); });
  div.addEventListener('click', function (e) {
    var a = e.target.closest('[data-handler]'); if (!a) return; e.preventDefault();
    var h = a.getAttribute('data-handler');
    if (h === 'prev' && !a.classList.contains('ui-state-disabled')) { draw = new Date(draw.getFullYear(), draw.getMonth() - 1, 1); render(); }
    else if (h === 'next' && !a.classList.contains('ui-state-disabled')) { draw = new Date(draw.getFullYear(), draw.getMonth() + 1, 1); render(); }
    else if (h === 'selectDay') { var t = a.querySelector('a'); selected = new Date(+a.getAttribute('data-year'), +a.getAttribute('data-month'), +t.getAttribute('data-date')); input.value = fmt(selected); input.dispatchEvent(new Event('change', { bubbles: true })); hide(); validate(); }
  });
  // the page's validator: a bad or out-of-range date is marked and KEPT (jquery-validate style)
  function validate() {
    var v = input.value, ok = true, msg = '';
    if (!v) { ok = false; msg = 'This field is required.'; }
    else { try { var d = parse(v); if (!inRange(d)) { ok = false; msg = 'Please enter a date between 01/01/2026 and 12/31/2028.'; } } catch (x) { ok = false; msg = 'Please enter a valid date.'; } }
    var lab = document.getElementById('cod-error');
    if (ok) { input.classList.remove('error'); input.removeAttribute('aria-invalid'); if (lab) lab.remove(); }
    else { input.classList.add('error'); input.setAttribute('aria-invalid', 'true'); if (!lab) { lab = document.createElement('label'); lab.id = 'cod-error'; lab.className = 'error'; lab.setAttribute('for', 'cod'); input.parentNode.appendChild(lab); } lab.textContent = msg; }
    return ok;
  }
  input.addEventListener('blur', function () { if (input.value) validate(); });
  window.__jquiValidate = validate;
})();
document.getElementById('next').addEventListener('click', function () {
  window.__nextClicks++;
  if (!window.__jquiValidate()) { document.getElementById('err').textContent = 'Please correct the errors above.'; return; }
  postForm();
});`);
}

function flatpickrPage(key: string, q: URLSearchParams): string {
  const L = labelText(q);
  return shell(key, `<div class="row"><label for="cod">${L}</label> <input type="text" id="cod" name="commissioning_date" placeholder="Select date..." required></div>`, `
// flatpickr 4.6 with altInput
(function () {
  var input = document.getElementById('cod');
  var alt = document.createElement('input');
  alt.className = 'form-control input'; alt.placeholder = input.placeholder; alt.required = input.required; alt.tabIndex = input.tabIndex; alt.type = 'text';
  alt.setAttribute('readonly', 'readonly');
  input.classList.add('flatpickr-input'); input.setAttribute('type', 'hidden');
  input.parentNode.insertBefore(alt, input.nextSibling);
  var cal = document.createElement('div');
  cal.className = 'flatpickr-calendar animate arrowTop arrowLeft'; cal.tabIndex = -1;
  document.body.appendChild(cal);
  var isOpen = false, selected = null, today = new Date(); var cur = { y: today.getFullYear(), m: today.getMonth() };
  window.__fp = { openAfter: null };
  function fmtAlt(d) { return MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear(); }
  function fmtIso(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function build() {
    var opts = ''; for (var i = 0; i < 12; i++) opts += '<option class="flatpickr-monthDropdown-month" value="' + i + '"' + (i === cur.m ? ' selected' : '') + '>' + MONTHS[i] + '</option>';
    var h = '<div class="flatpickr-months"><span class="flatpickr-prev-month"><svg version="1.1" viewBox="0 0 17 17"><path d="M5 8l7-7 1 1-6 6 6 6-1 1z"></path></svg></span>'
      + '<div class="flatpickr-month"><div class="flatpickr-current-month"><select class="flatpickr-monthDropdown-months" aria-label="Month" tabindex="-1">' + opts + '</select>'
      + '<div class="numInputWrapper"><input class="numInput cur-year" type="number" tabindex="-1" aria-label="Year" value="' + cur.y + '"><span class="arrowUp"></span><span class="arrowDown"></span></div></div></div>'
      + '<span class="flatpickr-next-month"><svg version="1.1" viewBox="0 0 17 17"><path d="M12 8l-7-7-1 1 6 6-6 6 1 1z"></path></svg></span></div>'
      + '<div class="flatpickr-innerContainer"><div class="flatpickr-rContainer"><div class="flatpickr-weekdays"><div class="flatpickr-weekdaycontainer">'
      + '<span class="flatpickr-weekday">Sun</span><span class="flatpickr-weekday">Mon</span><span class="flatpickr-weekday">Tue</span><span class="flatpickr-weekday">Wed</span><span class="flatpickr-weekday">Thu</span><span class="flatpickr-weekday">Fri</span><span class="flatpickr-weekday">Sat</span></div></div>'
      + '<div class="flatpickr-days" tabindex="-1"><div class="dayContainer">';
    var first = new Date(cur.y, cur.m, 1), start = new Date(cur.y, cur.m, 1 - first.getDay());
    for (var k = 0; k < 42; k++) {
      var d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + k);
      var cls = ['flatpickr-day'];
      if (d.getMonth() !== cur.m) cls.push(d < first ? 'prevMonthDay' : 'nextMonthDay');
      if (!inRange(d)) cls.push('flatpickr-disabled');
      if (selected && selected.getTime() === d.getTime()) cls.push('selected');
      h += '<span class="' + cls.join(' ') + '" aria-label="' + fmtAlt(d) + '" tabindex="-1">' + d.getDate() + '</span>';
    }
    cal.innerHTML = h + '</div></div></div></div>';
  }
  function open() {
    if (isOpen) return; isOpen = true; build(); cal.classList.add('open');
    var r = alt.getBoundingClientRect();
    cal.style.top = (r.bottom + window.scrollY + 2) + 'px'; cal.style.left = (r.left + window.scrollX) + 'px';
  }
  function close() { if (!isOpen) return; isOpen = false; cal.classList.remove('open'); }
  alt.addEventListener('focus', open); alt.addEventListener('click', open);
  document.addEventListener('keydown', function (e) { if (isOpen && e.key === 'Escape') { close(); alt.blur(); } });
  document.addEventListener('mousedown', function (e) { if (isOpen && e.target !== alt && !cal.contains(e.target)) close(); });
  cal.addEventListener('click', function (e) {
    var t = e.target.closest('.flatpickr-prev-month, .flatpickr-next-month, .flatpickr-day'); if (!t) return;
    if (t.classList.contains('flatpickr-prev-month')) { cur.m--; if (cur.m < 0) { cur.m = 11; cur.y--; } build(); return; }
    if (t.classList.contains('flatpickr-next-month')) { cur.m++; if (cur.m > 11) { cur.m = 0; cur.y++; } build(); return; }
    if (t.classList.contains('flatpickr-disabled')) return;
    var parts = t.getAttribute('aria-label');
    var d = null; for (var k = -45; k < 45 && !d; k++) { var c = new Date(cur.y, cur.m, 1 + k); if (fmtAlt(c) === parts) d = c; }
    selected = d; input.value = fmtIso(d); alt.value = fmtAlt(d);
    input.dispatchEvent(new Event('change', { bubbles: true }));
    close();
  });
  cal.addEventListener('change', function (e) {
    if (e.target.classList.contains('flatpickr-monthDropdown-months')) { cur.m = Number(e.target.value); build(); }
    if (e.target.classList.contains('cur-year')) { cur.y = Number(e.target.value) || cur.y; build(); }
  });
})();
document.getElementById('next').addEventListener('click', function () {
  window.__nextClicks++;
  var v = document.getElementById('cod').value; var p = numberRuns(v);
  var d = p.length === 3 ? new Date(+p[0], +p[1] - 1, +p[2]) : null;
  if (!v || !d || !inRange(d)) { document.getElementById('err').textContent = ${JSON.stringify(L)} + ' is required'; return; }
  postForm();
});`, `.flatpickr-calendar{position:absolute;opacity:0;display:none;visibility:hidden;background:#fff;border:1px solid #999;width:308px}
  .flatpickr-calendar.open{opacity:1;display:inline-block;visibility:visible;z-index:99999}
  .flatpickr-day{display:inline-block;width:40px;text-align:center;cursor:pointer} .flatpickr-disabled{color:#ccc;cursor:not-allowed}
  .flatpickr-prev-month,.flatpickr-next-month{display:inline-block;width:20px;height:20px;cursor:pointer} .flatpickr-prev-month svg,.flatpickr-next-month svg{width:14px;height:14px}`);
}

function threeSelectPage(key: string, q: URLSearchParams): string {
  const L = labelText(q);
  const months = MONTHS.map((m, i) => `<option value="${p2(i + 1)}">${m}</option>`).join("");
  const days = Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("");
  const years = [2025, 2026, 2027, 2028].map((y) => `<option value="${y}">${y}</option>`).join("");
  return shell(key, `<fieldset class="row"><legend>${L}</legend>
  <label for="cod_m" class="sr-only">Month</label><select id="cod_m" name="commissioning_month" required><option value="">Month</option>${months}</select>
  <label for="cod_d" class="sr-only">Day</label><select id="cod_d" name="commissioning_day" required><option value="">Day</option>${days}</select>
  <label for="cod_y" class="sr-only">Year</label><select id="cod_y" name="commissioning_year" required><option value="">Year</option>${years}</select>
  <input type="hidden" id="cod" name="commissioning_date">
</fieldset>`, `
(function () {
  var m = document.getElementById('cod_m'), d = document.getElementById('cod_d'), y = document.getElementById('cod_y'), h = document.getElementById('cod');
  function sync() {
    var len = new Date(Number(y.value) || 2027, Number(m.value) || 1, 0).getDate(), keep = d.value;
    if (d.options.length - 1 !== len) {
      var html = '<option value="">Day</option>'; for (var i = 1; i <= len; i++) html += '<option value="' + i + '">' + i + '</option>';
      d.innerHTML = html; d.value = Number(keep) <= len ? keep : '';
    }
    h.value = m.value && d.value && y.value ? y.value + '-' + m.value + '-' + pad(Number(d.value)) : '';
  }
  m.addEventListener('change', sync); d.addEventListener('change', sync); y.addEventListener('change', sync);
})();
document.getElementById('next').addEventListener('click', function () {
  window.__nextClicks++;
  if (!document.getElementById('cod').value) { document.getElementById('err').textContent = ${JSON.stringify(L)} + ' is required'; return; }
  postForm();
});`);
}

function maskedPage(key: string, q: URLSearchParams): string {
  const L = labelText(q);
  const dmy = q.get("order") === "dmy";
  const ph = dmy ? "DD/MM/YYYY" : "MM/DD/YYYY";
  return shell(key, `<div class="row"><label for="cod">${L}</label> <input type="text" id="cod" name="commissioning_date" placeholder="${ph}" inputmode="numeric" maxlength="10" required> <span id="cod-msg" class="err"></span></div>`, `
(function () {
  var DMY = ${JSON.stringify(dmy)};
  var input = document.getElementById('cod'), msg = document.getElementById('cod-msg');
  function mask(v) { var g = digitsOf(v).slice(0, 8); var o = g.slice(0, 2); if (g.length > 2) o += '/' + g.slice(2, 4); if (g.length > 4) o += '/' + g.slice(4); return o; }
  input.addEventListener('input', function () { var v = mask(input.value); if (v !== input.value) input.value = v; });
  function dateOf(v) {
    if (v.length !== 10) return null;
    var a = Number(v.slice(0, 2)), b = Number(v.slice(3, 5)), yy = Number(v.slice(6));
    var mo = DMY ? b : a, da = DMY ? a : b;
    var t = new Date(yy, mo - 1, da);
    return t.getFullYear() === yy && t.getMonth() === mo - 1 && t.getDate() === da ? t : null;
  }
  window.__maskCheck = function () {
    var v = input.value; msg.textContent = ''; input.removeAttribute('aria-invalid');
    if (!v) return false;
    var t = dateOf(v);
    if (!t) { input.value = ''; msg.textContent = 'Invalid date'; input.setAttribute('aria-invalid', 'true'); input.dispatchEvent(new Event('change', { bubbles: true })); return false; }
    if (!inRange(t)) { msg.textContent = 'Date must be between ' + (DMY ? '01/01/2026 and 31/12/2028' : '01/01/2026 and 12/31/2028'); input.setAttribute('aria-invalid', 'true'); return false; }
    return true;
  };
  input.addEventListener('blur', function () { window.__maskCheck(); });
})();
document.getElementById('next').addEventListener('click', function () {
  window.__nextClicks++;
  if (!window.__maskCheck()) { document.getElementById('err').textContent = ${JSON.stringify(L)} + ' is required'; return; }
  postForm();
});`);
}

const REVIEW = `<!doctype html><html><head><title>Review Application</title></head><body>
<h1>Review</h1><p>Review your application before you submit it.</p>
<button type="button" id="submit">Submit Application</button></body></html>`;

const BUILDERS: Record<string, (key: string, q: URLSearchParams) => string> = {
  native: nativePage, bootstrap: bootstrapPage, jqueryui: jqueryUiPage, flatpickr: flatpickrPage, threeselect: threeSelectPage, masked: maskedPage,
};

// ---- the fixture server: truth is what the form POSTS -------------------------------------------
const POSTED = new Map<string, Record<string, string>>();
const server = http.createServer((req, res) => {
  const u = new URL(req.url || "/", "http://x");
  if (u.pathname === "/post" && req.method === "POST") {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      try { POSTED.set(u.searchParams.get("k") || "", JSON.parse(body)); } catch { /* malformed post is no post */ }
      res.writeHead(204); res.end();
    });
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  if (u.pathname === "/review") return res.end(REVIEW);
  const w = u.pathname.replace(/^\/w\//, "");
  const b = BUILDERS[w];
  if (!b) return res.end("<html><body>not found</body></html>");
  res.end(b(u.searchParams.get("k") || w, u.searchParams));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;
let runSeq = 0;
const urlFor = (w: string, extra = ""): { url: string; key: string } => {
  const key = `${w}-${++runSeq}`;
  return { url: `${base}/w/${w}?k=${encodeURIComponent(key)}${extra}`, key };
};

const browser = await chromium.launch();
const ctx = await browser.newContext();
await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");

// ---- the planner: binds the job's date the way the save-time binder would ------------------------
// The live planner is given todayDate (ISO) and computes the estimate itself (backend/src/autoLearn.ts
// ~760); its output format is not fixed, and the save binder (portalRecipes.ts dateFieldForLiteral)
// keys the literal by its format: "/" -> estimatedCommissioningDate (US), else ...Iso. So every text
// widget is learned TWICE, once per format, and the planner names the key the binder would.
type PlanCase = { value: string; field: string; parts?: { month: string; day: string; year: string } };
let PLAN: PlanCase = { value: "", field: "" };
let lastFields: string[] = [];
const DATE_LABEL_RE = /commission|planned start|select date|mm\/dd|dd\/mm/i;
const planner: LearnPlanner = async (req) => {
  if (/review/i.test(req.pageTitle || "")) return { fills: [], atReview: true };
  lastFields = req.fields.map((f) => `${f.fieldType}:${JSON.stringify(f.label)}${f.fillStrategy ? `[${f.fillStrategy}]` : ""} sel=${JSON.stringify(f.selector)}`);
  const fills: Array<{ selectorIndex: number; value: string; field?: string }> = [];
  req.fields.forEach((f, i) => {
    if (f.fieldType === "select" && PLAN.parts) {
      if (/^month$/i.test(f.label)) fills.push({ selectorIndex: i, value: PLAN.parts.month });
      else if (/^day$/i.test(f.label)) fills.push({ selectorIndex: i, value: PLAN.parts.day });
      else if (/^year$/i.test(f.label)) fills.push({ selectorIndex: i, value: PLAN.parts.year });
      return;
    }
    if (f.fieldType === "text" && DATE_LABEL_RE.test(f.label || "") && !PLAN.parts) fills.push({ selectorIndex: i, value: PLAN.value, field: PLAN.field });
  });
  const next = req.fields.findIndex((f) => f.fieldType === "button" && /^next$/i.test(String(f.label || "").trim()));
  return { fills, atReview: false, ...(next >= 0 ? { advanceSelectorIndex: next } : {}) };
};

type LearnOut = { result: LearnResult; key: string; ms: number; posted?: Record<string, string>; page: Page; fields: string[]; endUrl: string; error?: string };
async function learn(w: string, plan: PlanCase, extra = ""): Promise<LearnOut> {
  PLAN = plan; lastFields = [];
  const { url, key } = urlFor(w, extra);
  const page = await ctx.newPage();
  await page.goto(url);
  const adapter = new AutoLearnAdapter(`Dates ${w}`, planner, { maxPages: 3 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (adapter as any).page = page;
  const t0 = Date.now();
  let result: LearnResult;
  let error: string | undefined;
  try {
    result = await adapter.learn({ portalUrl: url } as never,
      { projectAddress: "1 Synthetic Way, Exampleton, ZZ, 00000", city: "Exampleton", state: "ZZ", zip: "00000", homeownerName: "Synthetic Owner", permitType: "building" } as never);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    result = { ok: false, portalName: "", steps: [], reviewScreen: { fields: [], bodyTextSnippet: "" }, finalSubmitRecorded: false, pageCount: 0, pauseReason: null, message: `THREW: ${error}` } as unknown as LearnResult;
  }
  const ms = Date.now() - t0;
  await page.waitForTimeout(300);
  return { result, key, ms, posted: POSTED.get(key), page, fields: lastFields, endUrl: page.url(), error };
}

type ReplayOut = { data: Record<string, unknown>; ok: boolean; message: string; posted?: Record<string, string>; ms: number; page: Page; box: string };
async function replay(w: string, steps: RecipeStep[], job: D, extra = ""): Promise<ReplayOut> {
  const { url, key } = urlFor(w, extra);
  const page = await ctx.newPage();
  const body = steps.filter((s) => s.action !== "goto" && !s.isFinalSubmit);
  const recipe = {
    id: `dates-${key}`, scopeType: "utility", profileKey: "zz||synthetic utility", state: "ZZ", ahj: "", utility: "Synthetic Utility",
    portalPlatform: "synthetic", portalUrl: url, status: "complete", version: 1,
    steps: [{ action: "goto", phase: "open", value: url, note: "entry url" }, ...body],
    createdBy: "test", createdAt: "", updatedAt: "", notes: "", discipline: "",
  } as unknown as PortalRecipe;
  const values = {
    estimatedCommissioningDate: US(job), estimatedCommissioningDateIso: ISO(job),
    todayDate: "2026-11-25", todayDateUs: "11/25/2026",
  };
  const adapter = new RecipeAdapter(recipe, values, {}, { autoSubmit: false });
  (adapter as unknown as { page: unknown }).page = page;
  const t0 = Date.now();
  const r = await adapter.fillApplication({} as never);
  const ms = Date.now() - t0;
  await page.waitForTimeout(300);
  // What the control holds where the replay ended (a page that advanced has none).
  const box = /\/review/.test(page.url()) ? "(advanced)" : await page.evaluate(() => {
    const el = document.getElementById("cod") as HTMLInputElement | null;
    const sib = el?.nextElementSibling as HTMLInputElement | null;
    return JSON.stringify({ value: el?.value ?? null, ariaInvalid: el?.getAttribute("aria-invalid") ?? null, valid: el ? el.checkValidity() : null, alt: sib && sib.tagName === "INPUT" ? sib.value : undefined });
  }).catch(() => "(unreadable)");
  return { data: (r.data ?? {}) as Record<string, unknown>, ok: r.ok, message: String(r.message ?? ""), posted: POSTED.get(key), ms, page, box };
}

const stepsSummary = (s: RecipeStep[]): string => JSON.stringify(s.map((x) => `${x.action}:${x.note ?? ""}${x.field ? `{${x.field}}` : ""}${x.value !== undefined && x.action !== "goto" ? `=${JSON.stringify(x.value)}` : ""}`));
const dateSteps = (r: LearnResult, labels: RegExp): RecipeStep[] => r.steps.filter((s) => (s.action === "fill" || s.action === "select") && labels.test(String(s.note ?? s.selector?.label ?? "")));
const listOf = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const namedAsMiss = (r: LearnResult, label: RegExp): boolean =>
  [...(r.requiredFieldMisses ?? []), ...(r.validationBlocks ?? []), ...(r.typeaheadMisses ?? []), ...(r.portalNotices ?? [])].some((m) => label.test(m));
const CASE_MS = 600_000;
const T = <X>(name: string, p: Promise<X>): Promise<X> => withDeadline(name, CASE_MS, p);

/** The step a learn of this widget should record, written by hand when the learn recorded none, so
 *  the replay is still exercised. */
const handStep = (field: string, label = LABEL_DATE, selector: Record<string, unknown> = { label }): RecipeStep[] => [
  { action: "fill", phase: "fill", selector, field, note: label } as RecipeStep,
  { action: "click", phase: "fill", selector: { css: "#next" }, note: "advance: Next" } as RecipeStep,
];

// ---- one text-like widget: person drive, learn ISO + US, replay, near-miss ------------------------
type PersonDrive = (page: Page, x: D) => Promise<void>;
async function textWidget(w: string, opts: { person: PersonDrive; postedFor: (x: D) => string; extraProbe?: () => Promise<void>; handSelector?: Record<string, unknown> }): Promise<void> {
  const LBL = /Estimated Commissioning Date|Select date/i;
  // The hand-written step names the control the way the EXTRACTOR named it (flatpickr: the alt
  // input's placeholder; label[for] points at the hidden original).
  const hand = (field: string): RecipeStep[] => handStep(field, LABEL_DATE, opts.handSelector ?? { label: LABEL_DATE });
  // 0) the replica, driven as a person would
  await T(`${w} person`, (async () => {
    const { url, key } = urlFor(w);
    const page = await ctx.newPage();
    await page.goto(url);
    await opts.person(page, JOB_A);
    await page.locator("#next").click();
    await page.waitForURL(/\/review/, { timeout: 5000 }).catch(() => null);
    const posted = POSTED.get(key)?.commissioning_date;
    check(w, "replica: a person's pick posts the job's date", posted === opts.postedFor(JOB_A), `posted=${JSON.stringify(posted)} want ${JSON.stringify(opts.postedFor(JOB_A))}`);
    await page.close();
  })());

  // 1) learn, both formats the planner may send
  const recorded: Record<string, RecipeStep[]> = {};
  for (const fmt of ["US", "ISO"] as const) {
    const plan = fmt === "US" ? { value: US(JOB_A), field: "estimatedCommissioningDate" } : { value: ISO(JOB_A), field: "estimatedCommissioningDateIso" };
    const l = await T(`${w} learn ${fmt}`, learn(w, plan));
    const ds = dateSteps(l.result, LBL);
    const posted = l.posted?.commissioning_date;
    console.log(`   [${w} learn ${fmt}] ${l.ms} ms end=${l.endUrl.replace(base, "")} posted=${JSON.stringify(posted)} stop=${l.result.stopReason ?? "-"}`);
    console.log(`     fields: ${l.fields.filter((f) => !/^button:/.test(f)).join(" | ")}`);
    console.log(`     steps: ${stepsSummary(l.result.steps)}`);
    console.log(`     misses=${JSON.stringify(l.result.requiredFieldMisses ?? [])} blocks=${JSON.stringify(l.result.validationBlocks ?? [])} notices=${JSON.stringify(l.result.portalNotices ?? [])}${l.error ? ` THREW ${l.error}` : ""}`);
    check(w, `learn (${fmt} ${plan.value}): the form POSTS the job's date`, posted === opts.postedFor(JOB_A), `posted=${JSON.stringify(posted)} want ${JSON.stringify(opts.postedFor(JOB_A))}; ended ${l.endUrl.replace(base, "")}; msg=${l.result.message.slice(0, 240)}`);
    check(w, `learn (${fmt}): a date step is recorded, bound to the job's key`, ds.length >= 1 && ds.every((s) => s.field === plan.field), `steps=${stepsSummary(l.result.steps)}`);
    // Only meaningful when the date went in: a date that never went in SHOULD be named.
    if (posted === opts.postedFor(JOB_A)) check(w, `learn (${fmt}): the read-back does not name the date as unheld`, !namedAsMiss(l.result, LBL), `misses=${JSON.stringify(l.result.requiredFieldMisses)} blocks=${JSON.stringify(l.result.validationBlocks)}`);
    else check(w, `learn (${fmt}): the date that did not go in is named by the LEARNER (requiredFieldMisses / validationBlocks), not only quoted from the portal`,
      [...(l.result.requiredFieldMisses ?? []), ...(l.result.validationBlocks ?? [])].some((m) => LBL.test(m)),
      `misses=${JSON.stringify(l.result.requiredFieldMisses)} blocks=${JSON.stringify(l.result.validationBlocks)} notices=${JSON.stringify(l.result.portalNotices)}`);
    if (posted !== opts.postedFor(JOB_A)) check(w, `learn (${fmt}): a value the control refused is NOT recorded as a step`, ds.length === 0, `steps=${stepsSummary(l.result.steps)}`);
    check(w, `learn (${fmt}): finished within 90 s`, l.ms < 90_000, `${l.ms} ms`);
    recorded[fmt] = ds.length ? l.result.steps : [];
    await l.page.close();
  }

  // 2) replay each recording for ANOTHER job's date
  for (const fmt of ["US", "ISO"] as const) {
    const field = fmt === "US" ? "estimatedCommissioningDate" : "estimatedCommissioningDateIso";
    const steps = recorded[fmt].length ? recorded[fmt] : hand(field);
    const r = await T(`${w} replay ${fmt}`, replay(w, steps, JOB_B));
    const posted = r.posted?.commissioning_date;
    const verified = listOf(r.data.fieldsVerified), skipped = listOf(r.data.skipped);
    console.log(`   [${w} replay ${fmt}${recorded[fmt].length ? "" : " (hand step)"}] ${r.ms} ms ok=${r.ok} posted=${JSON.stringify(r.posted)} box=${r.box} verified=${JSON.stringify(verified)} skipped=${JSON.stringify(skipped)} drift=${JSON.stringify(listOf(r.data.driftWarnings).slice(0, 3))} msg=${r.message.slice(0, 160)}`);
    check(w, `replay (${fmt}${recorded[fmt].length ? "" : ", hand-written step"}): the form POSTS the other job's date`, posted === opts.postedFor(JOB_B), `posted=${JSON.stringify(posted)} want ${JSON.stringify(opts.postedFor(JOB_B))}; msg=${r.message.slice(0, 240)}`);
    check(w, `replay (${fmt}): the read-back says held (verified, not skipped)`, verified.some((v) => LBL.test(v)) && !skipped.some((s) => LBL.test(s)), `verified=${JSON.stringify(verified)} skipped=${JSON.stringify(skipped)}`);
    await r.page.close();
  }

  // 3) near-miss: a date the widget's range refuses. Nothing else may be entered, and nothing may say held.
  {
    // In the widget's own format (the one a person's pick posts), so the miss is the RANGE, not the format.
    const isoWidget = opts.postedFor === ISO;
    const nearPlan = isoWidget ? { value: ISO(OUT), field: "estimatedCommissioningDateIso" } : { value: US(OUT), field: "estimatedCommissioningDate" };
    const l = await T(`${w} learn near-miss`, learn(w, nearPlan));
    const held = await l.page.evaluate(() => {
      const el = document.getElementById("cod") as HTMLInputElement | null;
      const alt = el?.nextElementSibling as HTMLInputElement | null;
      return { value: el?.value ?? "", alt: alt && alt.tagName === "INPUT" ? alt.value : "", invalid: el?.getAttribute("aria-invalid") ?? "" };
    }).catch(() => ({ value: "(gone)", alt: "", invalid: "" }));
    console.log(`   [${w} near-miss learn] ${l.ms} ms posted=${JSON.stringify(l.posted)} box=${JSON.stringify(held)} steps=${stepsSummary(l.result.steps)} misses=${JSON.stringify(l.result.requiredFieldMisses ?? [])} blocks=${JSON.stringify(l.result.validationBlocks ?? [])} notices=${JSON.stringify(l.result.portalNotices ?? [])}`);
    const otherDate = [held.value, held.alt].some((v) => v && !/2029/.test(v) && v !== US(OUT));
    check(w, "near-miss learn: nothing posted and no OTHER date entered (never a nearby pick)", !l.posted && !otherDate, `posted=${JSON.stringify(l.posted)} box=${JSON.stringify(held)}`);
    check(w, "near-miss learn: the refusal reaches the result (the portal's own error at least)",
      namedAsMiss(l.result, LBL), `misses=${JSON.stringify(l.result.requiredFieldMisses)} blocks=${JSON.stringify(l.result.validationBlocks)} message=${l.result.message.slice(0, 240)}`);
    check(w, "near-miss learn: the LEARNER names it (requiredFieldMisses / validationBlocks), not only the portal's quoted text",
      [...(l.result.requiredFieldMisses ?? []), ...(l.result.validationBlocks ?? [])].some((m) => LBL.test(m)),
      `misses=${JSON.stringify(l.result.requiredFieldMisses)} blocks=${JSON.stringify(l.result.validationBlocks)} notices=${JSON.stringify(l.result.portalNotices)}`);
    check(w, "near-miss learn: a refused value is NOT recorded as a step (a recipe must not replay it)",
      dateSteps(l.result, LBL).length === 0, `steps=${stepsSummary(l.result.steps)}`);
    await l.page.close();
    const nk = isoWidget ? "ISO" : "US";
    const steps = recorded[nk].length ? recorded[nk] : hand(nearPlan.field);
    const r = await T(`${w} replay near-miss`, replay(w, steps, OUT));
    const verified = listOf(r.data.fieldsVerified), skipped = listOf(r.data.skipped);
    console.log(`   [${w} near-miss replay] ok=${r.ok} posted=${JSON.stringify(r.posted)} box=${r.box} verified=${JSON.stringify(verified)} skipped=${JSON.stringify(skipped)} drift=${JSON.stringify(listOf(r.data.driftWarnings).slice(0, 3))} msg=${r.message.slice(0, 160)}`);
    check(w, "near-miss replay: nothing posted", !r.posted, `posted=${JSON.stringify(r.posted)}`);
    check(w, "near-miss replay: the step is NOT verified (skipped / FAILED with its reason)",
      !verified.some((v) => LBL.test(v)) && (skipped.some((s) => LBL.test(s)) || (!r.ok && LBL.test(r.message))),
      `verified=${JSON.stringify(verified)} skipped=${JSON.stringify(skipped)} ok=${r.ok} msg=${r.message.slice(0, 200)}`);
    await r.page.close();
  }
  if (opts.extraProbe) await opts.extraProbe();
}

// ---- person drives ------------------------------------------------------------------------------
const monthsAhead = (x: D): number => { const n = new Date(); return (x.y - n.getFullYear()) * 12 + (x.m - 1 - n.getMonth()); };
const personNative: PersonDrive = async (page, x) => { await page.locator("#cod").fill(ISO(x)); };
const personBootstrap: PersonDrive = async (page, x) => {
  await page.locator("#cod").click();
  for (let i = 0; i < monthsAhead(x); i++) await page.locator(".datepicker-days th.next").click();
  await page.locator(".datepicker-days td.day:not(.old):not(.new)", { hasText: new RegExp(`^${x.d}$`) }).click();
};
const personJqui: PersonDrive = async (page, x) => {
  await page.locator("#cod").click();
  for (let i = 0; i < monthsAhead(x); i++) await page.locator("#ui-datepicker-div a.ui-datepicker-next").click();
  await page.locator("#ui-datepicker-div td[data-handler=selectDay] a", { hasText: new RegExp(`^${x.d}$`) }).click();
};
const personFlatpickr: PersonDrive = async (page, x) => {
  await page.locator("input.form-control.input").click();
  for (let i = 0; i < monthsAhead(x); i++) await page.locator(".flatpickr-calendar.open .flatpickr-next-month").click();
  await page.locator(`.flatpickr-calendar.open span.flatpickr-day[aria-label="${LONG(x)}"]`).click();
};
const personMasked: PersonDrive = async (page, x) => { await page.locator("#cod").click(); await page.keyboard.type(`${p2(x.m)}${p2(x.d)}${x.y}`, { delay: 20 }); };

// ---- the label-without-"date" probe (the learner's Escape + overlay sweep is keyed on the label) ---
const popupProbe = (w: string, flag: string): (() => Promise<void>) => async () => {
  const l = await T(`${w} label probe`, learn(w, { value: US(JOB_A), field: "estimatedCommissioningDate" }, "&label=start"));
  void flag;
  console.log(`   [${w} label "${LABEL_START}"] ${l.ms} ms posted=${JSON.stringify(l.posted)} end=${l.endUrl.replace(base, "")} steps=${stepsSummary(l.result.steps)}`);
  check(w, `label without "date" ("${LABEL_START}"): the form still POSTS the job's date`, l.posted?.commissioning_date === US(JOB_A), `posted=${JSON.stringify(l.posted)} msg=${l.result.message.slice(0, 200)}`);
  // Measured at Next's own mousedown (capture phase), before the widget's outside-click closes it.
  check(w, `label without "date": the picker was CLOSED when Next was pressed (the walk never presses into an open popup)`,
    l.posted?.__popupAtNext === "closed", `popup at Next = ${JSON.stringify(l.posted?.__popupAtNext)}`);
  // ...and for comparison, the same with "date" in the label (the learner's Escape is keyed on it).
  const d = await T(`${w} label probe date`, learn(w, { value: US(JOB_A), field: "estimatedCommissioningDate" }));
  console.log(`   [${w} label "${LABEL_DATE}"] popup at Next = ${JSON.stringify(d.posted?.__popupAtNext)}`);
  check(w, `label WITH "date": the picker was CLOSED when Next was pressed`, d.posted?.__popupAtNext === "closed", `popup at Next = ${JSON.stringify(d.posted?.__popupAtNext)}`);
  await d.page.close();
  await l.page.close();
};

// ---- run ----------------------------------------------------------------------------------------
// Classification first: what the planner is given for each widget.
for (const w of Object.keys(BUILDERS)) {
  const page = await ctx.newPage();
  await page.goto(urlFor(w).url);
  const fields = (await page.$$eval(EXTRACT_SEL, extractFieldsInPage)).map(toExtractedField).filter((f) => f.fieldType !== "button");
  console.log(`   [${w}] extracted: ${fields.map((f) => `${f.fieldType}:${JSON.stringify(f.label)}${f.fillStrategy ? `[${f.fillStrategy}]` : ""}`).join(" | ") || "(nothing)"}`);
  await page.close();
}

// DATES_ONLY=native,flatpickr runs a subset (hand debugging); the default is every widget.
const ONLY = new Set(String(process.env.DATES_ONLY || "").split(",").map((s) => s.trim()).filter(Boolean));
const want = (w: string): boolean => ONLY.size === 0 || ONLY.has(w);
if (want("native")) await textWidget("native", { person: personNative, postedFor: ISO });
if (want("bootstrap")) await textWidget("bootstrap", { person: personBootstrap, postedFor: US, extraProbe: popupProbe("bootstrap", "__bsdp") });
if (want("jqueryui")) await textWidget("jqueryui", { person: personJqui, postedFor: US, extraProbe: popupProbe("jqueryui", "__jqui") });
if (want("flatpickr")) await textWidget("flatpickr", {
  person: personFlatpickr, postedFor: ISO, handSelector: { placeholder: "Select date..." },
  // What the learner's fill meets on the alt input: the raw error of the same bounded fill.
  extraProbe: async () => {
    const page = await ctx.newPage();
    await page.goto(urlFor("flatpickr").url);
    const t0 = Date.now();
    const err = await page.getByPlaceholder("Select date...").first().fill(US(JOB_A), { timeout: 8000 }).then(() => "(no error)").catch((e: Error) => e.message.split("\n")[0]);
    console.log(`   [flatpickr raw fill on the alt input] ${Date.now() - t0} ms: ${err}`);
    await page.close();
  },
});
if (want("masked")) await textWidget("masked", { person: personMasked, postedFor: US });

// ---- masked DD/MM: a day/month swap must not read back as held ------------------------------------
if (want("masked")) {
  const w = "masked";
  const AMB: D = { y: 2027, m: 3, d: 4 }; // 03/04/2027 is 4 March in the job, 3 April in a DD/MM box
  const r = await T("masked dmy replay", replay(w, handStep("estimatedCommissioningDate"), AMB, "&order=dmy"));
  const verified = listOf(r.data.fieldsVerified);
  console.log(`   [masked DD/MM ambiguous] posted=${JSON.stringify(r.posted)} verified=${JSON.stringify(verified)} skipped=${JSON.stringify(listOf(r.data.skipped))}`);
  check("masked", "DD/MM/YYYY box given the job's MM/DD 03/04/2027: not verified as held (the box now means 3 April)",
    !verified.some((v) => /Commissioning/i.test(v)), `posted=${JSON.stringify(r.posted)} verified=${JSON.stringify(verified)}`);
  await r.page.close();
  const r2 = await T("masked dmy replay unambiguous", replay(w, handStep("estimatedCommissioningDate"), JOB_A, "&order=dmy"));
  console.log(`   [masked DD/MM 02/14] posted=${JSON.stringify(r2.posted)} verified=${JSON.stringify(listOf(r2.data.fieldsVerified))} skipped=${JSON.stringify(listOf(r2.data.skipped))}`);
  check("masked", "DD/MM/YYYY box given 02/14/2027 (month 14): refused, never posted, never verified",
    !r2.posted && !listOf(r2.data.fieldsVerified).some((v) => /Commissioning/i.test(v)), `posted=${JSON.stringify(r2.posted)}`);
  await r2.page.close();
}

// ---- three selects --------------------------------------------------------------------------------
if (want("threeselect")) {
  const w = "threeselect";
  const LBL = /^(Month|Day|Year)$/;
  const partsOf = (x: D) => ({ month: MONTHS[x.m - 1], day: String(x.d), year: String(x.y) });
  const postedIso = (p?: Record<string, string>): string | undefined => p?.commissioning_date;
  await T("threeselect person", (async () => {
    const { url, key } = urlFor(w);
    const page = await ctx.newPage();
    await page.goto(url);
    await page.locator("#cod_m").selectOption({ label: "February" });
    await page.locator("#cod_y").selectOption("2027");
    await page.locator("#cod_d").selectOption("14");
    await page.locator("#next").click();
    await page.waitForURL(/\/review/, { timeout: 5000 }).catch(() => null);
    check(w, "replica: a person's pick posts the job's date", postedIso(POSTED.get(key)) === ISO(JOB_A), JSON.stringify(POSTED.get(key)));
    await page.close();
  })());
  const l = await T("threeselect learn", learn(w, { value: "", field: "", parts: partsOf(JOB_A) }));
  const ds = dateSteps(l.result, LBL);
  console.log(`   [${w} learn] ${l.ms} ms posted=${JSON.stringify(l.posted)} end=${l.endUrl.replace(base, "")}`);
  console.log(`     fields: ${l.fields.filter((f) => !/^button:/.test(f)).join(" | ")}`);
  console.log(`     steps: ${stepsSummary(l.result.steps)}`);
  check(w, "learn (February / 14 / 2027): the form POSTS the job's date", postedIso(l.posted) === ISO(JOB_A), `posted=${JSON.stringify(l.posted)} msg=${l.result.message.slice(0, 200)}`);
  check(w, "learn: three select steps recorded", ds.length === 3, stepsSummary(l.result.steps));
  check(w, "learn: the read-back does not name a part as unheld", !namedAsMiss(l.result, /Month|Day|Year/), JSON.stringify(l.result.requiredFieldMisses));
  check(w, "learn: the parts are BOUND to the job's date (not frozen literals) — else every replay files the learn job's date",
    ds.length === 3 && ds.every((s) => !!s.field), stepsSummary(ds));
  await l.page.close();
  const steps = ds.length === 3 ? l.result.steps : [
    { action: "select", phase: "fill", selector: { label: "Month" }, value: "February", note: "Month" },
    { action: "select", phase: "fill", selector: { label: "Day" }, value: "14", note: "Day" },
    { action: "select", phase: "fill", selector: { label: "Year" }, value: "2027", note: "Year" },
    { action: "click", phase: "fill", selector: { css: "#next" }, note: "advance: Next" },
  ] as RecipeStep[];
  const r = await T("threeselect replay", replay(w, steps, JOB_B));
  console.log(`   [${w} replay for job B] posted=${JSON.stringify(r.posted)} verified=${JSON.stringify(listOf(r.data.fieldsVerified))} skipped=${JSON.stringify(listOf(r.data.skipped))}`);
  check(w, "replay of the recorded steps for ANOTHER job posts THAT job's date (2027-03-09)", postedIso(r.posted) === ISO(JOB_B), `posted=${JSON.stringify(r.posted)}`);
  check(w, "replay: the parts read back as held", ["Month", "Day", "Year"].every((p) => listOf(r.data.fieldsVerified).includes(p)), JSON.stringify(r.data.fieldsVerified));
  await r.page.close();

  // near-miss 1: the job's year is not in the list. Nothing may be picked for it (never 2028).
  const n = await T("threeselect near-miss learn", learn(w, { value: "", field: "", parts: partsOf(OUT) }));
  const yv = await n.page.locator("#cod_y").inputValue().catch(() => "(gone)");
  console.log(`   [${w} near-miss year 2029] posted=${JSON.stringify(n.posted)} year=${JSON.stringify(yv)} steps=${stepsSummary(n.result.steps)} misses=${JSON.stringify(n.result.requiredFieldMisses ?? [])}`);
  check(w, "near-miss learn: year 2029 (not offered) — no other year picked, nothing posted", !n.posted && (yv === "" || yv === "(gone)"), `year=${JSON.stringify(yv)} posted=${JSON.stringify(n.posted)}`);
  check(w, "near-miss learn: the Year step is not recorded, and the miss is named", !dateSteps(n.result, /^Year$/).length && namedAsMiss(n.result, /Year/),
    `steps=${stepsSummary(n.result.steps)} misses=${JSON.stringify(n.result.requiredFieldMisses)}`);
  await n.page.close();
  // near-miss 2: an unpadded month NUMBER ("2") against option values 01-12 and names: February or
  // nothing, never December ("12" contains "2").
  const m2 = await T("threeselect month-number learn", learn(w, { value: "", field: "", parts: { month: "2", day: "14", year: "2027" } }));
  const mv = await m2.page.locator("#cod_m").inputValue().catch(() => "(gone)");
  console.log(`   [${w} month "2"] month=${JSON.stringify(mv)} posted=${JSON.stringify(m2.posted)}`);
  check(w, `month given as "2": February or nothing — never a contains-match (December, "12")`, mv === "02" || mv === "" || mv === "(gone)", `month=${JSON.stringify(mv)} posted=${JSON.stringify(m2.posted)}`);
  await m2.page.close();
  // The near-miss replay is a recipe whose parts ask for 2029 (written by hand: the learn's steps are
  // frozen literals, so a replay of THEM can never ask for another year — the binding finding above).
  const nearSteps = [
    { action: "select", phase: "fill", selector: { label: "Month" }, value: MONTHS[OUT.m - 1], note: "Month" },
    { action: "select", phase: "fill", selector: { label: "Day" }, value: String(OUT.d), note: "Day" },
    { action: "select", phase: "fill", selector: { label: "Year" }, value: String(OUT.y), note: "Year" },
    { action: "click", phase: "fill", selector: { css: "#next" }, note: "advance: Next" },
  ] as RecipeStep[];
  const r3 = await T("threeselect replay near-miss", replay(w, nearSteps, OUT));
  console.log(`   [${w} replay near-miss] posted=${JSON.stringify(r3.posted)} verified=${JSON.stringify(listOf(r3.data.fieldsVerified))} skipped=${JSON.stringify(listOf(r3.data.skipped))}`);
  check(w, "near-miss replay (job year 2029): nothing posted, Year not verified", !r3.posted && !listOf(r3.data.fieldsVerified).includes("Year"),
    `posted=${JSON.stringify(r3.posted)} verified=${JSON.stringify(r3.data.fieldsVerified)}`);
  await r3.page.close();
}

await browser.close();
server.close();

// ---- summary --------------------------------------------------------------------------------------
const widgets = [...new Set(rows.map((r) => r.widget))];
console.log("\n=== widgetCorpus_dates summary ===");
for (const w of widgets) {
  const mine = rows.filter((r) => r.widget === w);
  const bad = mine.filter((r) => !r.ok && !r.knownRed);
  const kr = mine.filter((r) => r.knownRed).length;
  console.log(`${w.padEnd(12)} ${mine.filter((r) => r.ok).length}/${mine.length} passed, ${kr} known-red${bad.length ? `  FAILED: ${bad.map((b) => b.check).join(" || ")}` : ""}`);
}
const failed = rows.filter((r) => !r.ok && !r.knownRed).length;
const knownRedTotal = rows.filter((r) => r.knownRed).length;
console.log(`TOTAL ${rows.filter((r) => r.ok).length}/${rows.length} passed, ${knownRedTotal} known-red (quarantined, see widgetCorpusKnownRed.ts), ${failed} failed`);
console.log(failed === 0 ? "widgetCorpus_dates.dom.smoke: PASS" : `widgetCorpus_dates.dom.smoke: ${failed} FAILURE(S)`);
process.exit(failed === 0 ? 0 : 1);
