// ===========================================================================
// open-windows.js — the Dashboard's "Open portal windows" strip, no DOM.
// Named open-windows.js, never /portal…: "/portal" (the client tracker) is on the public Access bypass
// list (backend/src/accessBypass.ts), and a bypass path with no wildcard covers its prefix.
//
// GET /api/portal-windows lists the portal windows this server holds open for a person (a staged
// review page, a failed step's fix, a paused run, a reopened correction form, a learn's review) and
// every run parked RIGHT NOW at a security code or CAPTCHA (owner process review 2026-12-01). Each can
// hold a portal login that other jobs then wait for. This renders it. dashboard.html loads it as a
// classic script (window.PortalWindows) ahead of the dashboard module, and
// backend/test/portalWindows.test.ts loads the same file through node:vm. Keep it pure: payload in,
// HTML out, every value escaped.
//
// The display rules:
//   - a run waiting for a person comes first and says so in words, with the time since;
//   - every row names the job, the track, why it is open, since when and which login it holds;
//   - nothing open is said only when the list LOADED and is empty; a failed load says it failed,
//     never "nothing open" (an unknown must not read as reassurance).
// ===========================================================================
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.PortalWindows = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  const esc = (value) => String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

  function clock(ms) {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function elapsed(ms) {
    if (!Number.isFinite(ms) || ms < 0) return 'time unknown';
    const min = Math.floor(ms / 60000);
    if (min < 1) return 'under 1 min';
    if (min < 60) return `${min} min`;
    return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
  }

  /** "since 10:42 (3 min)", or "since an unknown time". */
  function sinceWords(iso, nowMs) {
    const t = Date.parse(String(iso || ''));
    return Number.isFinite(t) ? `since ${clock(t)} (${elapsed(nowMs - t)})` : 'since an unknown time';
  }

  function row(w, nowMs) {
    const job = w.address || (w.projectId ? `Project ${w.projectId}` : 'No job recorded');
    const track = w.track ? ` · ${esc(w.track)}` : '';
    const open = w.projectId
      ? ` <button type="button" class="secondary" data-portal-window-open="${esc(w.projectId)}" style="font-size:11px">Open job</button>`
      : '';
    return `<li class="portal-window ${w.waitingForPerson ? 'waiting' : ''}" data-portal-window="${esc(w.id)}">
      <strong>${esc(job)}</strong>${track}${w.client ? ` <span class="muted">(${esc(w.client)})</span>` : ''}${open}<br>
      <span>${esc(w.whyWords)} · ${esc(sinceWords(w.since, nowMs))}</span><br>
      <span class="muted">${esc(w.login)}</span>
    </li>`;
  }

  /**
   * The strip's HTML. `payload` is the API's { windows: [...] }, or null when the load failed
   * (`error` then says why). Returns { html, hidden }: the strip hides only on a loaded empty list.
   */
  function renderPortalWindows(payload, nowMs, error) {
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    if (!payload || !Array.isArray(payload.windows)) {
      return {
        hidden: false,
        html: `<p class="muted">Open portal windows: could not be read${error ? ` (${esc(error)})` : ''}. Whether a window is open, or a run is waiting for a security code, is unknown.</p>`,
      };
    }
    const list = [...payload.windows].sort((a, b) => Number(Boolean(b.waitingForPerson)) - Number(Boolean(a.waitingForPerson)) || String(a.since).localeCompare(String(b.since)));
    if (!list.length) return { hidden: true, html: '' };
    const waiting = list.filter((w) => w.waitingForPerson).length;
    const head = `Open portal windows: ${list.length}${waiting ? ` · ${waiting} waiting for a person now` : ''}`;
    return {
      hidden: false,
      html: `<div class="portal-windows ${waiting ? 'has-waiting' : ''}">
        <strong>${esc(head)}</strong>
        <ul>${list.map((w) => row(w, now)).join('')}</ul>
        ${payload.note ? `<p class="muted" style="font-size:11px">${esc(payload.note)}</p>` : ''}
      </div>`,
    };
  }

  return { renderPortalWindows, sinceWords };
});
