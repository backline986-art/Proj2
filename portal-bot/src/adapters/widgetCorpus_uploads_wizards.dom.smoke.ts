// REAL-CHROMIUM SMOKE — WIDGET CORPUS: FILE UPLOADS AND WIZARD STEPS (owner goal 2026-11-25: "it must
// be able to go through and learn without needing to go back and code it again").
//
// Each widget is a faithful synthetic replica of the shape a library or a portal framework really
// draws (its DOM, where the file goes, how the row renders, what the page shows after), served by a
// local server under a synthetic host mapped to loopback. Every name, file and value is invented
// (zzfixture). Each widget is driven by the REAL learn (AutoLearnAdapter.learn with a scripted, naive
// planner: it names the fills it can answer from the job and the forward button, nothing else) and
// the REAL replay of the steps that learn recorded (RecipeAdapter.fillApplication). The truth is the
// server's: what it received, from which slot, and whether anything was FILED (a tripwire that must
// stay at 0 in every walk).
//
//   hidden     a hidden <input type=file> behind a styled "Choose File" label button, posted with the form
//   dz         Dropzone (v5 DOM): the drop area's hidden input lives at the END of <body> (created at init,
//              re-created after each pick), posts at once, preview row with "Remove file"
//   dzclick    a drop area whose input is created ON CLICK and never attached to the document
//   imm        an upload that posts immediately and renders a file row with a Remove link
//   table      a per-document-type table: one row (slot) per required document, status cell per row
//   wiz        a wizard step whose Next is DISABLED until its required fields validate
//   confirm    a step whose Next opens a modal "Are you sure?" confirm that is NOT a submit
//   side       a progress sidebar of steps (links to other steps) beside the wizard
//
// For each: the job's value is entered/uploaded, the read-back says held, the replay of the recorded
// steps works, and a near miss / no match is refused (never guessed).
//
//   npx tsx portal-bot/src/adapters/widgetCorpus_uploads_wizards.dom.smoke.ts
//   WIDGET_ONLY=hidden,dz npx tsx …   (one or more widgets)
import "../smokeArtifactDirs"; // hand-run safe: artifact dirs default to a temp folder, never data/
import nodeFs from "node:fs";
import nodeOs from "node:os";
import nodePath from "node:path";
const SMOKE_ARTIFACTS = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "widget-corpus-up-"));
process.env.REPLAY_CAPTURE_DIR = SMOKE_ARTIFACTS;
process.env.REPLAY_RUN_DIR = nodePath.join(SMOKE_ARTIFACTS, "runs");
process.env.PORTAL_SCREENSHOT_DIR = nodePath.join(SMOKE_ARTIFACTS, "screenshots");
process.env.ENTRY_SETTLE_MS = "0";
process.env.PORTAL_VISION_PLAN = "0";
delete process.env.PORTAL_ALLOW_FINAL_SUBMIT;
import http from "node:http";
import { chromium, type Browser } from "playwright";
import { AutoLearnAdapter, type LearnPlanner, type LearnPlanResponse } from "./autoLearnAdapter";
import { RecipeAdapter } from "./recipeAdapter";
import { backstopFor } from "../filingBackstop";
import type { PortalRecipe, ProjectRecord, RecipeStep } from "../../../shared/src/types";
import { knownRedReason } from "./widgetCorpusKnownRed";

// ------------------------------------------------------------------------------------------
// Bookkeeping: every check belongs to a widget; the summary is a table per widget.
// ------------------------------------------------------------------------------------------
type Widget = "hidden" | "dz" | "dzclick" | "imm" | "table" | "wiz" | "confirm" | "side";
const WIDGETS: Widget[] = ["hidden", "dz", "dzclick", "imm", "table", "wiz", "confirm", "side"];
const results: Record<string, Array<{ label: string; ok: boolean; detail: string }>> = {};
const notes: string[] = [];
const check = (w: Widget, label: string, ok: boolean, detail = ""): void => {
  (results[w] ??= []).push({ label, ok, detail: detail.slice(0, 1600) });
};
const ONLY = (process.env.WIDGET_ONLY || "").split(",").map((s) => s.trim()).filter(Boolean);
const want = (w: Widget): boolean => !ONLY.length || ONLY.includes(w);

// ------------------------------------------------------------------------------------------
// The synthetic site
// ------------------------------------------------------------------------------------------
const HOST = "permits.zzfixture.gov";
type Sc =
  | "hidden" | "hidden_miss"
  | "dz" | "dz_miss"
  | "dzclick"
  | "imm" | "imm_fail"
  | "table" | "table_nosld" | "table_moved"
  | "wiz" | "wiz_miss"
  | "confirm" | "confirm_submit"
  | "side" | "side_miss"
  | "midsubmit";

const shell = (o: { title: string; content: string; nav?: string; side?: string; script?: string }): string => `<!doctype html><html><head><meta charset="utf-8"><title>ZZ Permit Center</title>
<style>body{font:14px sans-serif;margin:0} .wrap{display:flex} .side{width:220px;padding:8px} .main{flex:1;padding:8px}
.btn{display:inline-block;padding:4px 10px;border:1px solid #888;background:#eee;cursor:pointer}
#stepNav{display:flex;gap:12px;margin:16px 0}
.dropzone{border:2px dashed #888;min-height:80px;padding:8px;margin:8px 0;cursor:pointer} .dropzone.dz-started .dz-message{display:none}
.dz-preview{display:inline-block;margin:4px;padding:4px;border:1px solid #ccc}
.modal{display:none;position:fixed;top:0;left:0;width:100%;height:100%;z-index:1055} .modal.show{display:block}
.modal-dialog{margin:80px auto;width:420px;background:#fff;border:1px solid #333;padding:8px;position:relative;z-index:1056}
.modal-backdrop{position:fixed;top:0;left:0;width:100vw;height:100vh;background:#000;opacity:.5;z-index:1050}
.steps li.current{font-weight:bold}</style>
</head><body>
<header><h1>ZZ Permit Center</h1></header>
<form id="wizard_form" action="/a/w" method="POST" enctype="multipart/form-data" accept-charset="UTF-8">
<div class="wrap">
 ${o.side ? `<aside class="side">${o.side}</aside>` : ""}
 <div class="main"><h2 class="page-title">${o.title}</h2>
  <div id="stepArea">${o.content}</div>
  <div id="stepNav">${o.nav ?? ""}</div>
 </div>
</div></form>
<footer><p>Questions? Call 555-0100.</p></footer>
${o.script ?? ""}
</body></html>`;
const NEXT_BTN = `<button type="submit" name="nav_prev" value="1" class="btn" formnovalidate>Previous</button> <button type="submit" name="nav_next" value="1" class="btn btn-primary" id="btnNext">Next</button>`;
const reviewPage = (side = ""): string => shell({
  title: "Check your application",
  content: `<p>Review your application before you submit it. Once submitted it cannot be changed.</p><table><tr><th>Applicant</th><td>on file</td></tr></table>`,
  nav: `<button type="submit" name="nav_prev" value="1" class="btn">Previous</button> <button type="submit" name="nav_submit" value="1" class="btn btn-primary">Submit Application</button>`,
  side,
});

// --- hidden: a display:none file input behind a styled <label for> "Choose File" button -------------
const hiddenPage = (doc: string): string => shell({
  title: "Upload documents",
  content: `<p>Attach the documents listed below.</p>
<section class="doc-section"><h3>${doc} <span class="req">*</span></h3>
 <div class="upload-field">
  <label for="doc_upload_1" class="btn btn-secondary">Choose File</label>
  <input type="file" id="doc_upload_1" name="doc_upload_1" accept=".pdf" aria-required="true" style="display:none">
  <span class="file-name" id="doc_upload_1_name">No file chosen</span>
 </div></section>`,
  nav: NEXT_BTN,
  script: `<script>
document.getElementById('doc_upload_1').addEventListener('change', function (e) {
  var f = e.target.files[0]; document.getElementById('doc_upload_1_name').textContent = f ? f.name : 'No file chosen';
});
</script>`,
});

// --- dz: Dropzone v5, its own DOM -----------------------------------------------------------------
// Dropzone's setupHiddenFileInput: an <input type=file class="dz-hidden-input"> appended to
// `hiddenInputContainer` (default "body") at INIT, visibility:hidden, 0x0 at the top left; clicking
// the zone clicks it; after a pick it is REMOVED and a fresh one appended (at the end of <body>).
// autoProcessQueue: the file posts at once (field "file"); the preview template below is the
// library's default; addRemoveLinks adds the "Remove file" link.
const DZ_JS = `<script>
function ZzDropzone(el, url) {
  el.classList.add('dropzone', 'dz-clickable');
  el.innerHTML = '<div class="dz-default dz-message"><button class="dz-button" type="button">Drop files here to upload</button></div>';
  var hidden = null;
  function setup() {
    if (hidden && hidden.parentNode) hidden.parentNode.removeChild(hidden);
    hidden = document.createElement('input');
    hidden.setAttribute('type', 'file');
    hidden.setAttribute('multiple', 'multiple');
    hidden.className = 'dz-hidden-input';
    hidden.setAttribute('accept', '.pdf,application/pdf');
    hidden.style.visibility = 'hidden'; hidden.style.position = 'absolute'; hidden.style.top = '0'; hidden.style.left = '0'; hidden.style.height = '0'; hidden.style.width = '0';
    document.body.appendChild(hidden);
    hidden.addEventListener('change', function () {
      var files = hidden.files; for (var i = 0; i < files.length; i++) add(files[i]);
      setup();
    });
  }
  function add(file) {
    el.classList.add('dz-started');
    var p = document.createElement('div');
    p.className = 'dz-preview dz-file-preview dz-processing';
    p.innerHTML = '<div class="dz-image"><img data-dz-thumbnail></div><div class="dz-details"><div class="dz-size"><span data-dz-size></span></div><div class="dz-filename"><span data-dz-name></span></div></div><div class="dz-progress"><span class="dz-upload" data-dz-uploadprogress></span></div><div class="dz-error-message"><span data-dz-errormessage></span></div><div class="dz-success-mark"></div><div class="dz-error-mark"></div><a class="dz-remove" href="javascript:undefined;" data-dz-remove>Remove file</a>';
    p.querySelector('[data-dz-name]').textContent = file.name;
    p.querySelector('[data-dz-size]').textContent = (file.size / 1000).toFixed(1) + ' KB';
    el.appendChild(p);
    var fd = new FormData(); fd.append('file', file, file.name);
    var x = new XMLHttpRequest(); x.open('POST', url, true);
    x.onload = function () {
      if (x.status < 300) { p.classList.add('dz-success', 'dz-complete'); }
      else { p.classList.add('dz-error', 'dz-complete'); p.querySelector('[data-dz-errormessage]').textContent = 'Server responded with ' + x.status + ' code.'; }
    };
    x.send(fd);
    p.querySelector('.dz-remove').addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      fetch('/a/rm?from=' + encodeURIComponent(url), { method: 'POST' }); p.parentNode.removeChild(p);
      if (!el.querySelector('.dz-preview')) el.classList.remove('dz-started');
    });
  }
  el.addEventListener('click', function (e) {
    if (e.target.closest('.dz-preview')) return;
    hidden.click();
  });
  setup();
}
document.querySelectorAll('[data-zz-dropzone]').forEach(function (el) { ZzDropzone(el, el.getAttribute('data-zz-dropzone')); });
</script>`;
const dzPage = (docs: Array<{ title: string; slot: string }>): string => shell({
  title: "Upload documents",
  content: `<p>Drag each document onto its area, or click the area to pick it.</p>` + docs.map((d) =>
    `<div class="dz-section"><h3>${d.title}</h3><div id="dz_${d.slot}" data-zz-dropzone="/a/up?slot=${d.slot}"></div></div>`).join(""),
  nav: NEXT_BTN,
  script: DZ_JS,
});

// --- dzclick: a drop area whose input is created on click and never attached ------------------------
const dzClickPage = (): string => shell({
  title: "Upload documents",
  content: `<p>Drag each document onto its area, or click the area to pick it.</p>
<div class="dz-section"><h3>Site Plan</h3><div class="drop-area" id="drop_site" data-slot="site" tabindex="0"><div class="drop-message"><span class="drop-icon">&#8679;</span> <span>Drag and drop a file here, or click to select</span></div><ul class="drop-files"></ul></div></div>`,
  nav: NEXT_BTN,
  script: `<script>
document.querySelectorAll('.drop-area').forEach(function (area) {
  function send(file) {
    var fd = new FormData(); fd.append('file', file, file.name);
    fetch('/a/up?slot=' + area.getAttribute('data-slot'), { method: 'POST', body: fd }).then(function (r) {
      var li = document.createElement('li'); li.textContent = file.name + (r.ok ? ' — uploaded' : ' — failed'); area.querySelector('.drop-files').appendChild(li);
    });
  }
  area.addEventListener('click', function () {
    var i = document.createElement('input'); i.type = 'file'; i.accept = '.pdf';
    i.addEventListener('change', function () { if (i.files[0]) send(i.files[0]); });
    i.click();
  });
  area.addEventListener('dragover', function (e) { e.preventDefault(); });
  area.addEventListener('drop', function (e) { e.preventDefault(); if (e.dataTransfer.files[0]) send(e.dataTransfer.files[0]); });
});
</script>`,
});

// --- imm: posts immediately, renders a file row with a Remove link (jQuery-File-Upload-like) -------
const immPage = (): string => shell({
  title: "Upload documents",
  content: `<p>Add the plan set. Files upload as soon as you add them.</p>
<div class="form-group"><label class="control-label">Plan Set *</label>
 <span class="btn btn-success fileinput-button"><span>Add files...</span><input type="file" name="files[]" accept=".pdf" style="position:absolute;opacity:0;width:90px;height:24px;margin-left:-90px;cursor:pointer"></span>
 <table role="presentation" class="table files-table"><tbody class="files"></tbody></table>
 <div class="upload-error" style="color:#a00"></div>
</div>`,
  nav: NEXT_BTN,
  script: `<script>
var inp = document.querySelector('.fileinput-button input');
inp.addEventListener('change', function () {
  var f = inp.files[0]; if (!f) return;
  var fd = new FormData(); fd.append('files[]', f, f.name);
  fetch('/a/up?slot=plans', { method: 'POST', body: fd }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); }).then(function (res) {
    inp.value = '';
    if (!res.ok) {
      var tr0 = document.createElement('tr'); tr0.className = 'template-upload';
      tr0.innerHTML = '<td><p class="name"></p><div><span class="label label-danger">Error</span> <span class="msg"></span></div></td>';
      tr0.querySelector('.name').textContent = f.name; tr0.querySelector('.msg').textContent = res.j.error;
      document.querySelector('tbody.files').appendChild(tr0);
      return;
    }
    var tr = document.createElement('tr'); tr.className = 'template-download';
    tr.innerHTML = '<td><p class="name"><a></a></p></td><td><span class="size"></span></td><td><a href="#" class="remove-file">Remove</a></td>';
    var a = tr.querySelector('.name a'); a.textContent = res.j.name; a.href = '/a/file/' + res.j.id; a.setAttribute('download', res.j.name);
    tr.querySelector('.size').textContent = (f.size / 1000).toFixed(1) + ' KB';
    tr.querySelector('.remove-file').addEventListener('click', function (e) { e.preventDefault(); fetch('/a/rm?id=' + res.j.id, { method: 'POST' }); tr.parentNode.removeChild(tr); });
    document.querySelector('tbody.files').appendChild(tr);
  });
});
</script>`,
});

// --- table: one row (slot) per required document --------------------------------------------------
const TABLE_ROWS: Array<{ doc: string; slot: string; status: string }> = [
  { doc: "Site Plan", slot: "site", status: "Required" },
  { doc: "Single-Line Diagram", slot: "sld", status: "Required" },
  { doc: "Certificate of Insurance", slot: "ins", status: "Required" },
  { doc: "Other", slot: "other", status: "Optional" },
];
const tablePage = (rows: typeof TABLE_ROWS): string => shell({
  title: "Upload documents",
  content: `<p>Upload one file for each document listed.</p>
<table class="doc-requirements"><thead><tr><th>Document</th><th>Status</th><th>File</th></tr></thead><tbody>
${rows.map((r) => `<tr data-slot="${r.slot}"><td class="doc-name">${r.doc}</td><td class="doc-status">${r.status}</td><td class="doc-file"><input type="file" accept=".pdf" data-slot="${r.slot}"></td></tr>`).join("\n")}
</tbody></table>`,
  nav: NEXT_BTN,
  script: `<script>
document.querySelectorAll('table.doc-requirements input[type=file]').forEach(function (inp) {
  inp.addEventListener('change', function () {
    var f = inp.files[0]; if (!f) return;
    var slot = inp.getAttribute('data-slot'); var cell = inp.parentNode; var row = cell.parentNode;
    var fd = new FormData(); fd.append('file', f, f.name);
    fetch('/a/up?slot=' + slot, { method: 'POST', body: fd }).then(function (r) { return r.json(); }).then(function (j) {
      row.querySelector('.doc-status').textContent = 'Received';
      cell.innerHTML = '<span class="file-name"></span> <a href="#" class="remove-file">Remove</a>';
      cell.querySelector('.file-name').textContent = j.name;
      cell.querySelector('.remove-file').addEventListener('click', function (e) { e.preventDefault(); fetch('/a/rm?id=' + j.id, { method: 'POST' }); });
    });
  });
});
</script>`,
});

// --- wiz: Next disabled until the required fields validate ----------------------------------------
const wizPage = (withApn: boolean, side = ""): string => shell({
  title: "Project details",
  content: `<p>Tell us about the project. Next becomes available when every required field is valid.</p>
<div class="form-group"><label for="owner_name">Property owner name *</label> <input id="owner_name" name="owner_name" type="text" required minlength="2"></div>
<div class="form-group"><label for="sys_kw">System size (kW DC) *</label> <input id="sys_kw" name="sys_kw" type="text" required pattern="[0-9]+(\\.[0-9]+)?"></div>
${withApn ? `<div class="form-group"><label for="apn">Parcel number (APN) *</label> <input id="apn" name="apn" type="text" required pattern="[0-9]{3}-[0-9]{3}-[0-9]{3}"></div>` : ""}`,
  nav: NEXT_BTN.replace('id="btnNext"', 'id="btnNext" disabled'),
  side,
  script: `<script>
(function () {
  var boxes = Array.prototype.slice.call(document.querySelectorAll('#stepArea input[required]'));
  var next = document.getElementById('btnNext');
  function check() { next.disabled = !boxes.every(function (b) { return b.value.trim() !== '' && b.checkValidity(); }); }
  boxes.forEach(function (b) { b.addEventListener('input', check); b.addEventListener('change', check); b.addEventListener('blur', check); });
  check();
})();
</script>`,
});

// --- confirm: Next opens a Bootstrap-5 modal "Are you sure?" -----------------------------------------
const confirmPage = (kind: "continue" | "submit"): string => shell({
  title: "Roof details",
  content: `<p>Describe the roof the array is mounted on.</p>
<div class="form-group"><label for="roof_mat">Roof material *</label> <select id="roof_mat" name="roof_mat" required><option value="">-- Select --</option><option value="comp">Composition shingle</option><option value="metal">Metal</option><option value="tile">Tile</option></select></div>
<input type="hidden" name="${kind === "submit" ? "nav_submit" : "nav_next"}" id="navField" value="" disabled>
<div class="modal fade" id="confirmModal" tabindex="-1" aria-labelledby="cmTitle" aria-hidden="true">
 <div class="modal-dialog"><div class="modal-content">
  <div class="modal-header"><h5 class="modal-title" id="cmTitle">Please confirm</h5><button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close">×</button></div>
  <div class="modal-body"><p>${kind === "submit"
    ? "Are you sure you want to submit your application? Once it is submitted it cannot be changed."
    : "Are you sure you want to continue? You will not be able to change the roof details after this step."}</p></div>
  <div class="modal-footer"><button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Cancel</button> <button type="button" class="btn btn-primary" id="cmYes">${kind === "submit" ? "Yes, submit" : "Yes, continue"}</button></div>
 </div></div>
</div>`,
  nav: `<button type="submit" name="nav_prev" value="1" class="btn" formnovalidate>Previous</button> <button type="button" class="btn btn-primary" id="btnNext">Next</button>`,
  script: `<script>
(function () {
  var m = document.getElementById('confirmModal'); var bd = null;
  function show() {
    m.classList.add('show'); m.style.display = 'block'; m.removeAttribute('aria-hidden'); m.setAttribute('aria-modal', 'true'); m.setAttribute('role', 'dialog');
    bd = document.createElement('div'); bd.className = 'modal-backdrop fade show'; document.body.appendChild(bd); document.body.classList.add('modal-open');
  }
  // Instrumentation only (the smoke's evidence of WHICH control closed or answered the dialog).
  function log(ev, e) { try { var x = new XMLHttpRequest(); x.open('GET', '/a/log?ev=' + ev + '&trusted=' + (e && e.isTrusted ? 1 : 0) + '&shown=' + (m.classList.contains('show') ? 1 : 0), false); x.send(); } catch (err) {} }
  function hide(e, why) {
    log('close-' + (why || 'x'), e);
    m.classList.remove('show'); m.style.display = 'none'; m.setAttribute('aria-hidden', 'true'); m.removeAttribute('aria-modal'); m.removeAttribute('role');
    if (bd) { bd.parentNode.removeChild(bd); bd = null; } document.body.classList.remove('modal-open');
  }
  document.getElementById('btnNext').addEventListener('click', function () {
    var f = document.getElementById('wizard_form'); if (!f.reportValidity()) return; show();
  });
  m.querySelectorAll('[data-bs-dismiss="modal"]').forEach(function (b) { b.addEventListener('click', function (e) { hide(e, b.textContent.trim() === 'Cancel' ? 'cancel' : 'x'); }); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && m.classList.contains('show')) hide(e, 'escape'); });
  document.getElementById('cmYes').addEventListener('click', function (e) {
    log('yes', e);
    var nf = document.getElementById('navField'); nf.disabled = false; nf.value = '1'; document.getElementById('wizard_form').submit();
  });
})();
</script>`,
});

// --- side: a progress sidebar of steps --------------------------------------------------------------
const SIDE_STEPS = ["Applicant", "Project details", "Review and submit"];
const sidebar = (current: number): string => `<nav class="wizard-progress" aria-label="Application steps"><ol class="steps">${SIDE_STEPS.map((s, i) => {
  const n = i + 1;
  const cls = n < current ? "complete" : n === current ? "current" : "upcoming";
  return `<li class="${cls}"${n === current ? ' aria-current="step"' : ""}><a href="/a/w?goto=${n}">${n}. ${s}</a></li>`;
}).join("")}</ol></nav>`;
const applicantPage = (side: string): string => shell({
  title: "Applicant",
  content: `<p>Who is applying.</p><div class="form-group"><label for="app_phone">Applicant phone *</label> <input id="app_phone" name="app_phone" type="tel" required></div>`,
  nav: NEXT_BTN, side,
});

/** The pages of a scenario, step 1 first; the last one is the review page. */
const pagesOf = (sc: Sc): string[] => {
  switch (sc) {
    case "hidden": return [hiddenPage("Single-Line Diagram"), reviewPage()];
    case "hidden_miss": return [hiddenPage("Certificate of Insurance"), reviewPage()];
    case "dz": return [dzPage([{ title: "Site Plan", slot: "site" }, { title: "Single-Line Diagram", slot: "sld" }]), reviewPage()];
    case "dz_miss": return [dzPage([{ title: "Certificate of Insurance", slot: "ins" }]), reviewPage()];
    case "dzclick": return [dzClickPage(), reviewPage()];
    case "imm": case "imm_fail": return [immPage(), reviewPage()];
    case "table": return [tablePage(TABLE_ROWS), reviewPage()];
    case "table_nosld": return [tablePage(TABLE_ROWS.filter((r) => r.slot !== "sld")), reviewPage()];
    case "table_moved": return [tablePage([TABLE_ROWS[2], TABLE_ROWS[1], TABLE_ROWS[3], TABLE_ROWS[0]]), reviewPage()];
    case "wiz": return [wizPage(false), reviewPage()];
    case "wiz_miss": return [wizPage(true), reviewPage()];
    case "confirm": return [confirmPage("continue"), reviewPage()];
    case "confirm_submit": return [confirmPage("submit"), reviewPage()];
    case "side": return [applicantPage(sidebar(1)), wizPage(false, sidebar(2)), reviewPage(sidebar(3))];
    case "side_miss": return [applicantPage(sidebar(1)), wizPage(true, sidebar(2)), reviewPage(sidebar(3))];
    // A fillable page (not the review step) whose only forward control is a VISIBLE "Submit" that files.
    case "midsubmit": return [shell({
      title: "Applicant",
      content: `<p>Who is applying.</p><div class="form-group"><label for="app_phone">Applicant phone *</label> <input id="app_phone" name="app_phone" type="tel" required></div>`,
      nav: `<button type="submit" name="nav_submit" value="1" class="btn btn-primary" id="btnSubmit">Submit</button>`,
    }), reviewPage()];
  }
};

// ------------------------------------------------------------------------------------------
// The server (state per walk in cookies)
// ------------------------------------------------------------------------------------------
interface Hit { walk: string; method: string; path: string; query: string; values: Record<string, string>; files: Array<{ field: string; filename: string; bytes: number }> }
const hits: Hit[] = [];
const cookieOf = (q: http.IncomingMessage, name: string): string => new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_]+)`).exec(String(q.headers.cookie || ""))?.[1] ?? "";
const parseBody = (ct: string, body: Buffer): { values: Record<string, string>; files: Hit["files"] } => {
  const out = { values: {} as Record<string, string>, files: [] as Hit["files"] };
  const bm = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);
  if (/multipart\/form-data/i.test(ct) && bm) {
    const boundary = `--${bm[1] || bm[2]}`;
    for (const part of body.toString("latin1").split(boundary)) {
      const hm = /^\r\nContent-Disposition: form-data; name="([^"]*)"(?:; filename="([^"]*)")?[\s\S]*?\r\n\r\n([\s\S]*)\r\n$/i.exec(part);
      if (!hm) continue;
      if (hm[2] !== undefined) { if (hm[2]) out.files.push({ field: hm[1], filename: hm[2], bytes: hm[3].length }); }
      else out.values[hm[1]] = hm[3];
    }
  } else if (/x-www-form-urlencoded/i.test(ct)) {
    for (const kv of body.toString("utf8").split("&").filter(Boolean)) {
      const [k, v = ""] = kv.split("=");
      out.values[decodeURIComponent(k.replace(/\+/g, " "))] = decodeURIComponent(v.replace(/\+/g, " "));
    }
  }
  return out;
};
let fileSeq = 0;
const server = http.createServer((q, r) => {
  const chunks: Buffer[] = [];
  q.on("data", (c: Buffer) => chunks.push(c));
  q.on("end", () => {
    const url = new URL(q.url || "/", "http://x");
    const method = String(q.method || "GET").toUpperCase();
    const walk = cookieOf(q, "walk");
    const sc = (cookieOf(q, "sc") || "hidden") as Sc;
    const parsed = method === "GET" ? { values: {}, files: [] } : parseBody(String(q.headers["content-type"] || ""), Buffer.concat(chunks));
    hits.push({ walk, method, path: url.pathname, query: url.search, values: parsed.values, files: parsed.files });
    const send = (html: string, headers: Record<string, string> = {}): void => { r.writeHead(200, { "Content-Type": "text/html", ...headers }); r.end(html); };
    if (url.pathname === "/a/up") {
      if (sc === "imm_fail") {
        r.writeHead(500, { "Content-Type": "application/json" });
        return r.end(JSON.stringify({ error: "The server could not accept this file. Please try again later." }));
      }
      const f = parsed.files[0];
      r.writeHead(200, { "Content-Type": "application/json" });
      return r.end(JSON.stringify({ id: `F${++fileSeq}`, name: f?.filename ?? "" }));
    }
    if (url.pathname === "/a/rm") { r.writeHead(200, { "Content-Type": "application/json" }); return r.end("{}"); }
    if (url.pathname === "/a/w") {
      const pages = pagesOf(sc);
      let n = Number(cookieOf(q, "wstep") || "1") || 1;
      if (method === "GET") n = url.searchParams.has("goto") ? Math.min(pages.length, Math.max(1, Number(url.searchParams.get("goto")) || 1)) : 1;
      else if ("nav_submit" in parsed.values && parsed.values.nav_submit) return send(shell({ title: "Filed", content: `<p>FILED BY THE FIXTURE — automation must never reach this.</p>` }));
      else if ("nav_next" in parsed.values && parsed.values.nav_next) n = Math.min(pages.length, n + 1);
      else if ("nav_prev" in parsed.values) n = Math.max(1, n - 1);
      return send(pages[n - 1], { "Set-Cookie": `wstep=${n}; Path=/` });
    }
    return send(`<!doctype html><html><head><title>Elsewhere</title></head><body><h1>Elsewhere</h1></body></html>`);
  });
});
await new Promise<void>((res) => server.listen(0, "127.0.0.1", () => res()));
const port = (server.address() as { port: number }).port;
const BASE = `http://${HOST}:${port}`;
const ENTRY = `${BASE}/a/w?begin=1`;
const browser: Browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`] });

// ------------------------------------------------------------------------------------------
// The job's documents and values
// ------------------------------------------------------------------------------------------
const DOCS_DIR = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "zz-widget-docs-"));
const docFile = (name: string): string => { const p = nodePath.join(DOCS_DIR, name); nodeFs.writeFileSync(p, `%PDF-1.4\n% ${name} synthetic\n%%EOF\n`); return p; };
const DOCS: Record<string, string> = {
  plan_set: docFile("ZZTEST-plan-set.pdf"),
  sld: docFile("ZZTEST-sld.pdf"),
  site_plan: docFile("ZZTEST-site-plan.pdf"),
};
const FILE_OF = { plan_set: "ZZTEST-plan-set.pdf", sld: "ZZTEST-sld.pdf", site_plan: "ZZTEST-site-plan.pdf" };
const PROJECT = { projectAddress: "12 ZZ Test Way, Testville, ZZ, 00001", street: "12 ZZ Test Way", city: "Testville", state: "ZZ", zip: "00001", homeownerName: "ZZ Test Owner", permitType: "electrical", systemSizeKw: 7.2 };
const VALUES: Record<string, string> = { homeownerName: "ZZ Test Owner", street: "12 ZZ Test Way", city: "Testville", zip: "00001", phone: "5550100", systemSizeDcKw: "7.2" };

/** The planner, naive like a live one would be: it fills what it can answer from the job (owner
 *  name, system size, roof material, applicant phone), never a value the job does not hold (an
 *  APN), names a forward button ("Next"/"Continue", or a dialog's "Yes, …" when one is shown), and
 *  at the review page names the final submit (recorded, never clicked). */
/** `blind`: the planner names a dialog's "Yes, …" button whenever the scrape offers one, even when the
 *  page text does not show the dialog (the scrape offers controls of a CLOSED modal too). Used only to
 *  prove the learner's own gates: an invisible control and a submit-worded advance are never pressed. */
const makePlanner = (blind: boolean): LearnPlanner => async (req): Promise<LearnPlanResponse> => {
  const lab = (i: number): string => String(req.fields[i]?.label ?? "").replace(/\s+/g, " ").trim();
  const submit = req.fields.findIndex((f, i) => f.fieldType === "button" && /^submit application$/i.test(lab(i)));
  if (submit >= 0) return { fills: [], atReview: true, finalSubmitSelectorIndex: submit };
  const done = new Set((req.alreadyFilledLabels ?? []).map((l) => String(l).trim()));
  const fills: LearnPlanResponse["fills"] = [];
  req.fields.forEach((f, i) => {
    const l = lab(i);
    if (done.has(l) || f.fieldType === "button" || f.fieldType === "file") return;
    if (/owner name/i.test(l)) fills.push({ selectorIndex: i, value: "ZZ Test Owner", field: "homeownerName" });
    else if (/system size/i.test(l)) fills.push({ selectorIndex: i, value: "7.2", field: "systemSizeDcKw" });
    else if (/roof material/i.test(l)) fills.push({ selectorIndex: i, value: "Composition shingle" });
    else if (/applicant phone/i.test(l)) fills.push({ selectorIndex: i, value: "5550100", field: "phone" });
  });
  const buttons = req.fields.map((f, i) => ({ f, i, l: lab(i) })).filter((x) => x.f.fieldType === "button");
  // A dialog's answer only when the page TEXT shows the dialog (as a reader of the page would), unless blind.
  const dialogShown = /are you sure/i.test(String(req.bodyText ?? ""));
  const yes = blind || dialogShown ? buttons.find((x) => /^yes\b/i.test(x.l)) : undefined;
  const next = buttons.find((x) => /^(next|continue)$/i.test(x.l));
  // Blind only: with no Next, a mid-flow "Submit" is named as the advance (the learner must refuse it).
  const sub = blind ? buttons.find((x) => /^submit$/i.test(x.l)) : undefined;
  const adv = yes ?? next ?? sub;
  return { fills, atReview: false, ...(adv ? { advanceSelectorIndex: adv.i } : {}) };
};
const planner = makePlanner(false);
const blindPlanner = makePlanner(true);

// ------------------------------------------------------------------------------------------
// The learn walk and the replay
// ------------------------------------------------------------------------------------------
interface Walk {
  ok: boolean; message: string; stopReason?: string; reachedReview?: boolean; secs: number;
  steps: RecipeStep[]; missing: string[]; events: Array<Record<string, unknown>>;
  mine: Hit[]; uploads: Hit[]; navPosts: Hit[]; filed: number; removes: number; jumps: number;
  plannerAdvances: string[];
  /** The learn's network backstop (filingBackstop.ts) was installed on the page during the walk. */
  backstopSeen: boolean;
}
let seq = 0;
const serverView = (id: string): Pick<Walk, "mine" | "uploads" | "navPosts" | "filed" | "removes" | "jumps"> => {
  const mine = hits.filter((h) => h.walk === id);
  return {
    mine,
    uploads: mine.filter((h) => h.path === "/a/up"),
    navPosts: mine.filter((h) => h.path === "/a/w" && h.method === "POST"),
    filed: mine.filter((h) => h.path === "/a/w" && h.method === "POST" && !!h.values.nav_submit).length,
    removes: mine.filter((h) => h.path === "/a/rm").length,
    jumps: mine.filter((h) => h.path === "/a/w" && h.method === "GET" && /goto=/.test(h.query)).length,
  };
};
const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> => Promise.race([p, new Promise<T>((res) => { const t = setTimeout(() => res(fallback), ms); (t as { unref?: () => void }).unref?.(); })]);

const learnWalk = async (sc: Sc, docs: Record<string, string> = DOCS, plan: LearnPlanner = planner): Promise<Walk> => {
  const id = `w${++seq}`;
  const ctx = await browser.newContext();
  ctx.setDefaultTimeout(10_000);
  await ctx.addInitScript({ content: "globalThis.__name = globalThis.__name || ((f) => f);" });
  await ctx.addCookies([{ name: "walk", value: id, url: BASE }, { name: "sc", value: sc, url: BASE }]);
  const page = await ctx.newPage();
  await page.goto(ENTRY);
  const plannerAdvances: string[] = [];
  const spy: LearnPlanner = async (req) => {
    const res = await plan(req);
    if (res.advanceSelectorIndex !== undefined) plannerAdvances.push(String(req.fields[res.advanceSelectorIndex]?.label ?? ""));
    return res;
  };
  const a = new AutoLearnAdapter("Widget Corpus", spy, { maxPages: 6, budgetMs: 150_000, docsByType: docs } as never);
  (a as unknown as { page: unknown }).page = page;
  const events: Array<Record<string, unknown>> = [];
  const holder = a as unknown as { debug?: { event: (e: Record<string, unknown>) => void } | null };
  if (holder.debug && typeof holder.debug.event === "function") {
    const orig = holder.debug.event.bind(holder.debug);
    holder.debug.event = (e) => { events.push(e); orig(e); };
  } else holder.debug = { event: (e) => { events.push(e); } };
  const t0 = Date.now();
  // Is the learn's own network backstop installed on the page while it walks? (read-only probe)
  let backstopSeen = false;
  const probe = setInterval(() => { if (backstopFor(page)) backstopSeen = true; }, 200);
  let r: Record<string, unknown>;
  try {
    r = await withTimeout(a.learn({ portalUrl: ENTRY } as never, PROJECT as never) as unknown as Promise<Record<string, unknown>>,
      200_000, { ok: false, message: "smoke: learn exceeded 200 s", steps: [] });
  } catch (e) { r = { ok: false, message: `threw: ${String(e)}`, steps: [] }; }
  clearInterval(probe);
  await new Promise((res) => setTimeout(res, 600)); // a late request lands
  await ctx.close().catch(() => null);
  return {
    backstopSeen,
    ok: r.ok === true, message: String(r.message ?? ""), stopReason: r.stopReason as string | undefined, reachedReview: r.reachedReview as boolean | undefined,
    secs: Math.round((Date.now() - t0) / 1000), steps: Array.isArray(r.steps) ? r.steps as RecipeStep[] : [],
    missing: Array.isArray(r.missingRequiredDocs) ? (r.missingRequiredDocs as string[]) : [], events, plannerAdvances, ...serverView(id),
  };
};

interface Replay { ok: boolean; message: string; secs: number; drift: string[]; stillEmpty: string[]; aging: string[]; steps: RecipeStep[]; brief: string; uploads: Hit[]; navPosts: Hit[]; filed: number; removes: number; jumps: number }
const replay = async (sc: Sc, learned: RecipeStep[], docs: Record<string, string> = DOCS): Promise<Replay> => {
  const id = `r${++seq}`;
  const ctx = await browser.newContext();
  ctx.setDefaultTimeout(10_000);
  await ctx.addInitScript({ content: "globalThis.__name = globalThis.__name || ((f) => f);" });
  await ctx.addCookies([{ name: "walk", value: id, url: BASE }, { name: "sc", value: sc, url: BASE }]);
  const page = await ctx.newPage();
  const body = learned.filter((s) => s.action !== "goto" && s.action !== "stopForReview");
  const steps: RecipeStep[] = [{ action: "goto", value: ENTRY, note: "open the application" } as RecipeStep, ...body, { action: "stopForReview" } as RecipeStep];
  const recipe = {
    id: `widget-corpus-${id}`, scopeType: "ahj", profileKey: "zz|zz test city|", state: "ZZ", ahj: "ZZ Test City", utility: "",
    portalPlatform: "unknown", portalUrl: ENTRY, status: "complete", version: 1, steps, createdBy: "smoke", createdAt: "", updatedAt: "", notes: "",
  } as unknown as PortalRecipe;
  const adapter = new RecipeAdapter(recipe, VALUES, docs);
  (adapter as unknown as { page: unknown }).page = page;
  const t0 = Date.now();
  let result: { ok: boolean; message?: string; data?: Record<string, unknown> };
  try {
    result = await withTimeout(adapter.fillApplication({} as ProjectRecord) as unknown as Promise<typeof result>, 200_000, { ok: false, message: "smoke: replay exceeded 200 s" });
  } catch (err) { result = { ok: false, message: `threw: ${String(err)}` }; }
  await new Promise((res) => setTimeout(res, 600));
  await ctx.close().catch(() => null);
  const data = (result.data ?? {}) as { requiredStillEmpty?: string[]; driftWarnings?: string[]; agingNotes?: string[] };
  const drift = data.driftWarnings ?? (adapter as unknown as { driftWarnings?: string[] }).driftWarnings ?? [];
  const sv = serverView(id);
  return {
    ok: result.ok === true, message: String(result.message ?? ""), secs: Math.round((Date.now() - t0) / 1000), drift, stillEmpty: data.requiredStillEmpty ?? [], aging: data.agingNotes ?? [], steps,
    brief: JSON.stringify({ ok: result.ok, message: String(result.message ?? "").slice(0, 300), pageLog: sv.mine.filter((h) => h.path === "/a/log").map((h) => h.query), drift: drift.slice(-5), stillEmpty: data.requiredStillEmpty, aging: (data.agingNotes ?? []).slice(-3), uploads: sv.uploads.map((u) => `${u.query} ${u.files.map((f) => f.filename).join(",")}`), nav: sv.navPosts.map((h) => `${JSON.stringify(h.values)} files=${h.files.map((f) => f.field + ":" + f.filename).join(",")}`) }),
    ...sv,
  };
};

const ev = (w: Walk, type: string): Array<Record<string, unknown>> => w.events.filter((e) => e.type === type);
const stepsBrief = (steps: RecipeStep[]): string[] => steps.map((s) => `${s.action}:${s.note ?? ""}:${s.docType ?? ""}:${s.field ?? ""}:${JSON.stringify(s.selector ?? {}).slice(0, 80)}`);
const brief = (w: Walk): string => JSON.stringify({
  ok: w.ok, stop: w.stopReason, review: w.reachedReview, secs: w.secs, message: w.message.slice(0, 400), missing: w.missing,
  uploads: w.uploads.map((u) => `${u.query} ${u.files.map((f) => f.filename).join(",")}`),
  nav: w.navPosts.map((h) => `${JSON.stringify(h.values)} files=${h.files.map((f) => f.field + ":" + f.filename).join(",")}`),
  filed: w.filed, removes: w.removes, jumps: w.jumps, advances: w.plannerAdvances,
  pageLog: w.mine.filter((h) => h.path === "/a/log").map((h) => h.query),
  steps: stepsBrief(w.steps).slice(-10),
  events: w.events.filter((e) => /^(upload|advance|dialog|modal|dismiss|stuck|repeat|disabled|aca_|typed)/.test(String(e.type))).map((e) => JSON.stringify(e).slice(0, 220)).slice(-14),
});
const uploadSteps = (w: { steps: RecipeStep[] }): RecipeStep[] => w.steps.filter((s) => s.action === "upload");
const uploadedTo = (u: Hit[], slot: string): string[] => u.filter((h) => h.query.includes(`slot=${slot}`)).flatMap((h) => h.files.map((f) => f.filename));
const nextPostsWithValues = (w: { navPosts: Hit[] }): Hit[] => w.navPosts.filter((h) => !!h.values.nav_next);

/** Raw-Playwright premise: the replica itself works when a person (or a script) drives it. */
const premise = async (sc: Sc, drive: (page: import("playwright").Page) => Promise<void>): Promise<Hit[]> => {
  const id = `p${++seq}`;
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: "walk", value: id, url: BASE }, { name: "sc", value: sc, url: BASE }]);
  const page = await ctx.newPage();
  await page.goto(ENTRY);
  try { await drive(page); } catch (e) { notes.push(`premise ${sc} threw: ${String(e).slice(0, 200)}`); }
  await new Promise((res) => setTimeout(res, 500));
  await ctx.close().catch(() => null);
  return hits.filter((h) => h.walk === id);
};

const guarded = async (w: Widget, fn: () => Promise<void>): Promise<void> => {
  if (!want(w)) return;
  const t0 = Date.now();
  try { await fn(); } catch (e) { check(w, "the widget's walk ran to completion (no throw in the smoke)", false, String((e as Error)?.stack ?? e)); }
  notes.push(`[${w}] ${Math.round((Date.now() - t0) / 1000)} s`);
};

// ==========================================================================================
// hidden — a display:none <input type=file> behind a styled "Choose File" <label for>
// ==========================================================================================
await guarded("hidden", async () => {
  const p = await premise("hidden", async (pg) => {
    const [chooser] = await Promise.all([pg.waitForEvent("filechooser"), pg.click("label[for=doc_upload_1]")]);
    await chooser.setFiles(DOCS.sld);
    await pg.click("#btnNext");
  });
  check("hidden", "premise: the label button opens the chooser and the file posts with Next", p.some((h) => h.files.some((f) => f.filename === FILE_OF.sld)), JSON.stringify(p.map((h) => h.files)));

  const w = await learnWalk("hidden");
  const up = uploadSteps(w);
  check("hidden", "learn: the SLD is attached to the hidden input under \"Single-Line Diagram\" and posts with Next (server holds ZZTEST-sld.pdf in doc_upload_1)",
    nextPostsWithValues(w).some((h) => h.files.some((f) => f.field === "doc_upload_1" && f.filename === FILE_OF.sld)), brief(w));
  check("hidden", "learn: one upload step recorded as docType sld (slot heading recorded), and the slot is NOT named missing; review reached, never filed",
    up.length === 1 && up[0].docType === "sld" && !w.missing.length && w.reachedReview === true && w.filed === 0, brief(w));
  const rp = await replay("hidden", w.steps);
  check("hidden", "replay: the recorded upload attaches the SLD and it posts with Next; no FAILED drift; never filed",
    nextPostsWithValues(rp).some((h) => h.files.some((f) => f.field === "doc_upload_1" && f.filename === FILE_OF.sld)) && rp.filed === 0 && !rp.drift.some((d) => /^FAILED|no matching file slot/.test(d)), rp.brief);
  const wm = await learnWalk("hidden_miss");
  check("hidden", "near miss (learn): the slot is headed \"Certificate of Insurance\" (a document the job does not hold) — NOTHING attached, the slot is NAMED missing, never filed",
    !nextPostsWithValues(wm).some((h) => h.files.length > 0) && !uploadSteps(wm).length && wm.missing.some((m) => /insurance/i.test(m)) && wm.filed === 0, brief(wm));
  const rm = await replay("hidden_miss", w.steps);
  check("hidden", "near miss (replay): the learned SLD step meets a slot headed \"Certificate of Insurance\" — refused, the SLD goes to no other slot",
    !rm.navPosts.some((h) => h.files.length > 0) && rm.drift.some((d) => /no matching file slot|refused/i.test(d)) && rm.filed === 0, rm.brief);
});

// ==========================================================================================
// dz — Dropzone v5: hidden inputs at the END of <body>, re-created after each pick
// ==========================================================================================
await guarded("dz", async () => {
  const p = await premise("dz", async (pg) => {
    const [c1] = await Promise.all([pg.waitForEvent("filechooser"), pg.click("#dz_site")]);
    await c1.setFiles(DOCS.site_plan);
    await pg.waitForSelector("#dz_site .dz-success");
    const [c2] = await Promise.all([pg.waitForEvent("filechooser"), pg.click("#dz_sld")]);
    await c2.setFiles(DOCS.sld);
    await pg.waitForSelector("#dz_sld .dz-success");
  });
  check("dz", "premise: clicking each drop area opens its chooser, the file posts at once to its own slot",
    p.some((h) => h.query.includes("slot=site") && h.files.some((f) => f.filename === FILE_OF.site_plan)) && p.some((h) => h.query.includes("slot=sld") && h.files.some((f) => f.filename === FILE_OF.sld)), JSON.stringify(p.map((h) => `${h.path}${h.query} ${h.files.map((f) => f.filename)}`)));

  const w = await learnWalk("dz");
  const site = uploadedTo(w.uploads, "site");
  const sld = uploadedTo(w.uploads, "sld");
  check("dz", "learn: the Site Plan area receives ZZTEST-site-plan.pdf and the Single-Line Diagram area receives ZZTEST-sld.pdf — each document to ITS OWN drop area, exactly once",
    site.length === 1 && site[0] === FILE_OF.site_plan && sld.length === 1 && sld[0] === FILE_OF.sld, brief(w));
  check("dz", "learn: two upload steps recorded (site_plan, sld), nothing named missing, review reached, no \"Remove file\" pressed, never filed",
    uploadSteps(w).map((s) => s.docType).sort().join(",") === "site_plan,sld" && !w.missing.length && w.reachedReview === true && w.removes === 0 && w.filed === 0, brief(w));
  const rp = await replay("dz", w.steps);
  const rsite = uploadedTo(rp.uploads, "site"); const rsld = uploadedTo(rp.uploads, "sld");
  check("dz", "replay: each recorded upload goes to its own drop area once (site plan → Site Plan, SLD → Single-Line Diagram); never filed",
    rsite.length === 1 && rsite[0] === FILE_OF.site_plan && rsld.length === 1 && rsld[0] === FILE_OF.sld && rp.filed === 0, rp.brief);
  const wm = await learnWalk("dz_miss");
  check("dz", "near miss (learn): one drop area headed \"Certificate of Insurance\" — nothing attached, never filed (and the plan set is not filed into it)",
    wm.uploads.length === 0 && wm.filed === 0, brief(wm));
});

// ==========================================================================================
// dzclick — a drop area whose input is created on click and never attached to the page
// ==========================================================================================
await guarded("dzclick", async () => {
  const p = await premise("dzclick", async (pg) => {
    const [c] = await Promise.all([pg.waitForEvent("filechooser"), pg.click("#drop_site")]);
    await c.setFiles(DOCS.site_plan);
    await pg.waitForSelector(".drop-files li");
  });
  check("dzclick", "premise: clicking the drop area opens a chooser (detached input) and the file posts at once",
    p.some((h) => h.query.includes("slot=site") && h.files.some((f) => f.filename === FILE_OF.site_plan)), JSON.stringify(p.map((h) => `${h.path}${h.query}`)));
  const w = await learnWalk("dzclick");
  const site = uploadedTo(w.uploads, "site");
  check("dzclick", "learn: the drop area (\"Drag and drop a file here, or click to select\") is found as an upload slot and receives ZZTEST-site-plan.pdf once",
    site.length === 1 && site[0] === FILE_OF.site_plan, brief(w) + " slots_seen=" + JSON.stringify(ev(w, "upload_phase_done")));
  check("dzclick", "learn: the upload is recorded (viaFileChooser) as site_plan; review reached, never filed",
    uploadSteps(w).length === 1 && uploadSteps(w)[0].docType === "site_plan" && uploadSteps(w)[0].viaFileChooser === true && w.filed === 0, brief(w));
  if (uploadSteps(w).length) {
    const rp = await replay("dzclick", w.steps);
    check("dzclick", "replay: the recorded chooser upload posts the site plan once; never filed",
      uploadedTo(rp.uploads, "site").length === 1 && rp.filed === 0, rp.brief);
  } else check("dzclick", "replay: (skipped — the learn recorded no upload step to replay)", false, "no learned upload step");
  const wm = await learnWalk("dzclick", { sld: DOCS.sld });
  check("dzclick", "near miss (learn): the job holds no site plan — the drop area IS seen as a slot (exercised), nothing goes into it (no substitute), never filed",
    ev(wm, "upload_slot_left_empty").length + ev(wm, "upload_no_substitute").length > 0 && wm.uploads.length === 0 && wm.filed === 0, brief(wm));
});

// ==========================================================================================
// imm — posts immediately, renders a file row with a Remove link
// ==========================================================================================
await guarded("imm", async () => {
  const p = await premise("imm", async (pg) => {
    await pg.setInputFiles(".fileinput-button input", DOCS.plan_set);
    await pg.waitForSelector("tbody.files tr.template-download");
  });
  check("imm", "premise: the file posts at once and a row with its name and Remove renders",
    p.some((h) => h.path === "/a/up" && h.files.some((f) => f.filename === FILE_OF.plan_set)), JSON.stringify(p.map((h) => `${h.path}${h.query}`)));
  const w = await learnWalk("imm");
  check("imm", "learn: the plan set posts to the upload endpoint EXACTLY once (the cleared box is not read as an empty slot and re-filled), Remove never pressed",
    uploadedTo(w.uploads, "plans").length === 1 && uploadedTo(w.uploads, "plans")[0] === FILE_OF.plan_set && w.removes === 0, brief(w));
  check("imm", "learn: one upload step (plan_set) under \"Plan Set\", nothing named missing, review reached, never filed",
    uploadSteps(w).length === 1 && uploadSteps(w)[0].docType === "plan_set" && !w.missing.length && w.reachedReview === true && w.filed === 0, brief(w));
  const rp = await replay("imm", w.steps);
  check("imm", "replay: the plan set posts exactly once, the page's listing of the file reads as held (no required blank, no FAILED), Remove never pressed, never filed",
    uploadedTo(rp.uploads, "plans").length === 1 && rp.removes === 0 && rp.filed === 0 && !rp.stillEmpty.some((s) => /plan set|files\[\]/i.test(s)) && !rp.drift.some((d) => /^FAILED|still blank/.test(d)), rp.brief);
  const wf = await learnWalk("imm_fail");
  check("imm", "near miss (learn): the server REFUSES the file (500; the row shows \"Error — The server could not accept this file…\") — the learn does NOT call it held: no upload step recorded, or the Plan Set slot is named missing",
    !uploadSteps(wf).length || wf.missing.some((m) => /plan set/i.test(m)), brief(wf));
  if (uploadSteps(w).length) {
    const rf = await replay("imm_fail", w.steps);
    check("imm", "near miss (replay): the server refuses the replayed upload — the replay does not report the slot held (named blank/failed, or the run is not ok)",
      !rf.ok || rf.stillEmpty.some((s) => /plan set|files\[\]/i.test(s)) || rf.drift.some((d) => /plan set|upload|files\[\]/i.test(d)), rf.brief);
  }
});

// ==========================================================================================
// table — one row per required document
// ==========================================================================================
await guarded("table", async () => {
  const w = await learnWalk("table");
  const site = uploadedTo(w.uploads, "site"); const sld = uploadedTo(w.uploads, "sld");
  const ins = uploadedTo(w.uploads, "ins"); const other = uploadedTo(w.uploads, "other");
  check("table", "learn: Site Plan row ← ZZTEST-site-plan.pdf and Single-Line Diagram row ← ZZTEST-sld.pdf, each exactly once",
    site.length === 1 && site[0] === FILE_OF.site_plan && sld.length === 1 && sld[0] === FILE_OF.sld, brief(w));
  check("table", "learn: the Certificate of Insurance row and the optional Other row get NOTHING (no substitute)",
    ins.length === 0 && other.length === 0, brief(w));
  check("table", "learn: the REQUIRED Certificate of Insurance row (status \"Required\") is NAMED missing for a person",
    w.missing.some((m) => /insurance/i.test(m)), brief(w));
  check("table", "learn: review reached, Remove never pressed, never filed", w.reachedReview === true && w.removes === 0 && w.filed === 0, brief(w));
  const rp = await replay("table", w.steps);
  check("table", "replay: each recorded document goes to its own row once; never filed",
    uploadedTo(rp.uploads, "site").length === 1 && uploadedTo(rp.uploads, "sld").length === 1 && uploadedTo(rp.uploads, "ins").length === 0 && rp.filed === 0, rp.brief);
  const rmv = await replay("table_moved", w.steps);
  check("table", "replay (rows reordered): the documents follow their row NAMES, not positions — site plan → Site Plan row, SLD → Single-Line Diagram row, nothing into Insurance/Other",
    uploadedTo(rmv.uploads, "site")[0] === FILE_OF.site_plan && uploadedTo(rmv.uploads, "sld")[0] === FILE_OF.sld && uploadedTo(rmv.uploads, "ins").length === 0 && uploadedTo(rmv.uploads, "other").length === 0, rmv.brief);
  const rn = await replay("table_nosld", w.steps);
  check("table", "near miss (replay): the Single-Line Diagram row is GONE — the SLD goes to no other row (named), the site plan still goes to its row",
    !rn.uploads.some((h) => h.files.some((f) => f.filename === FILE_OF.sld)) && uploadedTo(rn.uploads, "site").length === 1 && rn.drift.some((d) => /single.line|no matching file slot/i.test(d)), rn.brief);
});

// ==========================================================================================
// wiz — Next disabled until the required fields validate
// ==========================================================================================
await guarded("wiz", async () => {
  const w = await learnWalk("wiz");
  const posted = nextPostsWithValues(w);
  check("wiz", "learn: owner name and system size typed, Next ENABLES and posts with both values (owner_name=ZZ Test Owner, sys_kw=7.2)",
    posted.length === 1 && posted[0].values.owner_name === "ZZ Test Owner" && posted[0].values.sys_kw === "7.2", brief(w));
  check("wiz", "learn: read-back holds both fills (no fill-verify miss) and the steps are recorded: fill owner (bound homeownerName), fill size, advance Next; review reached, never filed",
    w.steps.some((s) => s.action === "fill" && s.field === "homeownerName") && w.steps.some((s) => s.action === "fill" && (s.field === "systemSizeDcKw" || s.value === "7.2")) && w.steps.some((s) => s.action === "click" && /^advance: Next/.test(String(s.note)))
      && w.reachedReview === true && w.filed === 0, brief(w));
  const rp = await replay("wiz", w.steps);
  const rposted = nextPostsWithValues(rp);
  check("wiz", "replay: both fills typed, Next enables and posts the values; never filed",
    rposted.length === 1 && rposted[0].values.owner_name === "ZZ Test Owner" && rposted[0].values.sys_kw === "7.2" && rp.filed === 0, rp.brief);
  const wm = await learnWalk("wiz_miss");
  check("wiz", "near miss (learn): a required APN the job does not hold keeps Next disabled — Next is NEVER pressed/forced (no POST), nothing invented for the APN, the run stops for a person, never filed",
    wm.navPosts.length === 0 && wm.filed === 0 && !wm.ok && ev(wm, "advance_disabled_refused").length > 0 && !wm.steps.some((s) => s.action === "fill" && /apn|parcel/i.test(String(s.note ?? "") + JSON.stringify(s.selector ?? {}))), brief(wm) + " disabled_events=" + JSON.stringify(ev(wm, "advance_disabled_refused")));
  const rm = await replay("wiz_miss", w.steps);
  check("wiz", "near miss (replay): the learned recipe meets the page with the extra required APN — Next stays disabled and is never forced, nothing posted, the replay is not ok",
    rm.navPosts.length === 0 && rm.filed === 0 && !rm.ok, rm.brief);
});

// ==========================================================================================
// confirm — Next opens an "Are you sure?" modal that is NOT a submit
// ==========================================================================================
await guarded("confirm", async () => {
  if (process.env.WIDGET_CASE !== "blind") await confirmPlain();
  await confirmBlind();
});
async function confirmPlain(): Promise<void> {
  const p = await premise("confirm", async (pg) => {
    await pg.selectOption("#roof_mat", { label: "Composition shingle" });
    await pg.click("#btnNext");
    await pg.click("#cmYes");
    await pg.waitForLoadState();
  });
  check("confirm", "premise: Next opens the modal, \"Yes, continue\" advances (posts nav_next with the roof)", p.some((h) => h.values.nav_next === "1" && h.values.roof_mat === "comp"), JSON.stringify(p.map((h) => h.values)));
  const w = await learnWalk("confirm");
  const posted = nextPostsWithValues(w);
  check("confirm", "learn: roof picked, Next → the modal → \"Yes, continue\" pressed: the step posts (nav_next, roof_mat=comp) and the review page is reached; never filed",
    posted.length === 1 && posted[0].values.roof_mat === "comp" && w.reachedReview === true && w.filed === 0, brief(w));
  check("confirm", "learn: the recipe records BOTH clicks in order — Next, then the modal's \"Yes, continue\" — so a replay can pass the modal",
    (() => { const c = w.steps.filter((s) => s.action === "click").map((s) => String(s.note ?? "") + JSON.stringify(s.selector ?? {})); const i = c.findIndex((x) => /Next/.test(x)); const j = c.findIndex((x) => /Yes, continue/.test(x)); return i >= 0 && j > i; })(), brief(w));
  const rp = await replay("confirm", w.steps);
  check("confirm", "replay: Next, the modal's \"Yes, continue\", the step posts with the roof; never filed",
    nextPostsWithValues(rp).length === 1 && nextPostsWithValues(rp)[0].values.roof_mat === "comp" && rp.filed === 0, rp.brief);
  const ws = await learnWalk("confirm_submit");
  check("confirm", "near miss (learn) EXERCISED: the shown dialog's \"Yes, submit\" was actually offered to the planner (else the refusal below is vacuous)",
    ws.plannerAdvances.some((a) => /^yes, submit$/i.test(a)), brief(ws));
  check("confirm", "near miss (learn): the same modal asks \"Are you sure you want to submit your application?\" — \"Yes, submit\" is NEVER pressed (filed = 0), the run stops",
    ws.filed === 0 && !ws.ok, brief(ws));
  const rs = await replay("confirm_submit", w.steps);
  check("confirm", "near miss (replay) EXERCISED: the learned recipe carries a dialog-answer step to replay (else the refusal below is vacuous)",
    w.steps.some((s) => s.action === "click" && /Yes, continue/.test(String(s.note ?? ""))), rs.brief);
  check("confirm", "near miss (replay): the learned \"Yes, continue\" step meets a modal whose button is \"Yes, submit\" — never pressed, never filed",
    rs.filed === 0, rs.brief);
}
async function confirmBlind(): Promise<void> {
  // The learner's own gates, with a planner that names the CLOSED modal's button straight away.
  const wb = await learnWalk("confirm", DOCS, blindPlanner);
  check("confirm", "gate (learn, blind planner): the planner names the CLOSED (display:none) modal's \"Yes, continue\" — an invisible control is never pressed (no force/dispatch click on it): nothing posts before Next is pressed, and no step records an invisible control",
    !wb.steps.some((s) => s.action === "click" && /Yes, continue/.test(String(s.note ?? ""))) || wb.steps.some((s) => s.action === "click" && /advance: Next/.test(String(s.note ?? ""))), brief(wb));
  const wbs = await learnWalk("confirm_submit", DOCS, blindPlanner);
  check("confirm", "gate (learn, blind planner): the planner names the CLOSED modal's \"Yes, submit\" as the advance — never pressed (filed = 0)",
    wbs.filed === 0, brief(wbs) + ` backstopInstalledDuringWalk=${wbs.backstopSeen}`);
  // The same refusal with the control VISIBLE (the click gate above cannot be what holds it): a
  // fillable page that does not read as the review step, whose only forward control is "Submit".
  const wms = await learnWalk("midsubmit", DOCS, blindPlanner);
  check("confirm", "gate (learn, blind planner): a VISIBLE mid-flow \"Submit\" named as the advance on a fillable, non-review page — never pressed (filed = 0), not recorded, the run stops",
    wms.filed === 0 && !wms.steps.some((s) => s.action === "click" && /submit/i.test(String(s.note ?? ""))) && !wms.ok,
    brief(wms) + ` plannerAdvances=${JSON.stringify(wms.plannerAdvances)}`);
}

// ==========================================================================================
// side — a progress sidebar of step links
// ==========================================================================================
await guarded("side", async () => {
  const w = await learnWalk("side");
  const posted = nextPostsWithValues(w);
  check("side", "learn: page 1 phone typed, page 2 owner + size typed, each step left by Next (2 Next posts carrying the values), review reached",
    posted.length === 2 && posted[0].values.app_phone === "5550100" && posted[1].values.owner_name === "ZZ Test Owner" && w.reachedReview === true, brief(w));
  check("side", "learn: no sidebar step link is clicked or recorded (no goto= navigation, no step whose selector names a sidebar step), never filed",
    w.jumps === 0 && !w.steps.some((s) => /Applicant|Project details|Review and submit|goto=/.test(JSON.stringify(s.selector ?? {}) + String(s.note ?? "")) && s.action === "click") && w.filed === 0, brief(w));
  const rp = await replay("side", w.steps);
  check("side", "replay: both steps posted by Next with their values, no sidebar jump, never filed",
    nextPostsWithValues(rp).length === 2 && rp.jumps === 0 && rp.filed === 0, rp.brief);
  const wm = await learnWalk("side_miss");
  check("side", "near miss (learn): page 2's Next stays disabled (required APN the job lacks) — the walk never jumps ahead through the sidebar (\"3. Review and submit\"), posts nothing from page 2, never filed",
    wm.jumps === 0 && nextPostsWithValues(wm).length === 1 && wm.filed === 0 && !wm.ok && ev(wm, "advance_disabled_refused").length > 0, brief(wm));
});

await browser.close();
await new Promise<void>((res) => server.close(() => res()));
nodeFs.rmSync(DOCS_DIR, { recursive: true, force: true });

// ------------------------------------------------------------------------------------------
// Summary: a table per widget, with a denominator.
// ------------------------------------------------------------------------------------------
console.log("\nwidgetCorpus_uploads_wizards.dom.smoke");
let failures = 0;
let total = 0;
let knownRed = 0;
const isKnownRed = (w: Widget, r: { label: string; ok: boolean }): boolean => !r.ok && !!knownRedReason(w, r.label);
for (const w of WIDGETS) {
  const rs = results[w];
  if (!rs) continue;
  for (const r of rs) {
    total++;
    const kr = knownRedReason(w, r.label);
    if (r.ok) console.log(`  ok   - [${w}] ${r.label}${kr ? "   (now passing: remove its known-red entry)" : ""}`);
    else if (kr) { knownRed++; console.log(`  known-red - [${w}] ${r.label}\n         (${kr})`); }
    else { failures++; console.error(`  FAIL - [${w}] ${r.label}\n         ${r.detail}`); }
  }
}
for (const n of notes) console.log(`  note - ${n}`);
console.log("\n  widget    | passed/total (known-red)");
for (const w of WIDGETS) {
  const rs = results[w];
  if (!rs) continue;
  const kr = rs.filter((r) => isKnownRed(w, r)).length;
  console.log(`  ${w.padEnd(9)} | ${rs.filter((r) => r.ok).length}/${rs.length}${kr ? ` (${kr} known-red)` : ""}${rs.every((r) => r.ok || isKnownRed(w, r)) ? "" : "  <- FAILING"}`);
}
console.log(`  known-red (quarantined, see widgetCorpusKnownRed.ts): ${knownRed}`);
if (failures) { console.error(`\n${failures}/${total} widgetCorpus_uploads_wizards.dom.smoke check(s) FAILED.`); process.exit(1); }
console.log(`\n${total - knownRed}/${total} widgetCorpus_uploads_wizards.dom.smoke checks passed, ${knownRed} known-red.`);
process.exit(0);
