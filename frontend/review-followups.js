// ===========================================================================
// review-followups.js — the AGENCY FOLLOW-UPS view (owner, 2026-12-04; backend/src/reviewFollowups.ts,
// GET /api/review-followups). No DOM, no network: render(data) returns the HTML for the dashboard's
// Agency follow-ups modal, and dashboard.js does the fetch and wires the buttons.
//
// Each filing in review: the job, the agency, how long it has waited against the expected time (and
// where that time comes from), the follow-ups sent, and what (if anything) stops the next one. A
// filing whose agency has no person-verified status address shows a form, pre-filled from the
// agency's verified filing-email record when there is one, so a person confirms it in one click.
// Every interpolated string is escaped. dashboard.html loads it as a classic script
// (window.ReviewFollowups); reviewFollowups.test loads it through node:vm.
// ===========================================================================
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.ReviewFollowups = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  const esc = (value) => String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const day = (iso) => (iso ? String(iso).slice(0, 10) : '');

  const STATE = {
    due: ['badge-warning', 'Follow-up due'],
    waiting: ['badge-info', 'Waiting'],
    max_reached: ['badge-fail', 'Call them'],
    not_followed: ['badge-info', 'No expected time'],
  };

  function contactHtml(it) {
    if (!it.authority) return '';
    const data = `data-rf-project="${esc(it.projectId)}" data-rf-track="${esc(it.track)}"`;
    if (it.contact) {
      return `<div class="rf-contact muted">Status address: <code>${esc(it.contact.address)}</code> — verified by ${esc(it.contact.verifiedBy)} on ${esc(day(it.contact.verifiedAt))}` +
        ` <button type="button" class="secondary rf-withdraw" ${data} data-rf-withdraw="1">Withdraw</button></div>`;
    }
    const s = it.suggestedContact || {};
    const hint = it.suggestedContact
      ? 'Pre-filled from this agency\'s verified filing-email record. Check it is where they answer status questions, then verify.'
      : 'Copy the address from the agency\'s own page, with the page link and the words that show it.';
    return `<details class="rf-contact-form"${it.suggestedContact ? ' open' : ''}><summary>Verify where ${esc(it.authority.name)} answers status questions</summary>` +
      `<p class="muted">${esc(hint)}</p>` +
      `<label>Email address<input data-rf-field="address" value="${esc(s.address)}" autocomplete="off" /></label>` +
      `<label>Agency page it is on<input data-rf-field="sourceUrl" value="${esc(s.sourceUrl)}" autocomplete="off" /></label>` +
      `<label>The page's words showing it<textarea data-rf-field="quote" rows="2">${esc(s.quote)}</textarea></label>` +
      `<button type="button" class="primary" ${data} data-rf-verify="1">Verify address</button></details>`;
  }

  function itemHtml(it, settings) {
    const [cls, word] = it.agencyWrote && it.state === 'due' ? ['badge-info', 'Agency replied'] : (STATE[it.state] || STATE.waiting);
    const expected = it.expected
      ? `${esc(it.daysInReview)} of ${esc(it.expected.days)} expected days (${esc(it.expected.label)}), then ${esc(it.graceDays)} days' grace`
      : `${esc(it.daysInReview)} days in review; no expected time on record`;
    const due = it.state === 'waiting' && it.dueAt ? ` · next follow-up ${esc(day(it.dueAt))}` : '';
    const sends = (it.sends || []).map((s) =>
      `<li>#${esc(s.sequence)} ${esc(s.status)} ${esc(day(s.sentAt || s.createdAt))} to <code>${esc(s.recipient)}</code> by ${esc(s.sentBy)}${s.detail ? ` — ${esc(s.detail)}` : ''}</li>`).join('');
    // The button sends now; automatic-sending-off is the only blocker a person's click lifts.
    // So is the hold on an agency reply: the person read it and still wants to follow up.
    const personBlockers = (it.blockers || []).filter((b) => !/^Automatic sending is off/.test(b) && !/^The agency wrote/.test(b));
    const canSend = it.state === 'due' && personBlockers.length === 0;
    const send = canSend
      ? ` <button type="button" class="primary" data-rf-project="${esc(it.projectId)}" data-rf-track="${esc(it.track)}" data-rf-send="1">Send follow-up now</button>` : '';
    const blockers = (it.blockers || []).length && it.state !== 'not_followed'
      ? `<ul class="rf-blockers muted">${it.blockers.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>` : '';
    const why = it.state === 'not_followed' && (it.blockers || []).length ? `<div class="muted">${esc(it.blockers[0])}</div>` : '';
    return `<li class="rf-item rf-${esc(it.state)}" data-rf-item="${esc(it.projectId)}:${esc(it.track)}">` +
      `<span class="badge ${cls}">${word}</span> <a href="#/project/${encodeURIComponent(it.projectId)}">${esc(it.jobLabel)}</a>` +
      ` · ${esc(it.trackLabel)} · ${esc(it.authority ? it.authority.name : 'no agency')}${it.recordNumber ? ` · record ${esc(it.recordNumber)}` : ''}` +
      `${it.clientName ? ` <span class="muted">(${esc(it.clientName)})</span>` : ''}` +
      `<div class="muted">${expected}${due}</div>${why}` +
      (it.agencyWrote ? `<div class="rf-agency-wrote" data-rf-agency-wrote="1">Agency wrote ${esc(day(it.agencyWrote.at))}${it.agencyWrote.subject ? `: “${esc(it.agencyWrote.subject)}”` : ''}. Read it on the job before sending another.</div>` : '') +
      blockers +
      (sends ? `<ul class="rf-sends">${sends}</ul>` : '') + send + contactHtml(it) + '</li>';
  }

  function render(data) {
    if (!data || !Array.isArray(data.items)) return '<p class="muted">Agency follow-ups did not load.</p>';
    const st = data.settings || {};
    const mode = st.autoSend
      ? `<strong>Automatic:</strong> a status-check email goes to the agency once a review is ${esc(st.graceDays)} days past its expected time, then every ${esc(st.intervalDays)} days, at most ${esc(st.maxPerFiling)} per filing.`
      : `<strong>Automatic sending is off</strong> (REVIEW_FOLLOWUP_ALLOW_SEND): a due follow-up waits here for a person to send it.`;
    const smtp = st.smtp ? '' : ' The outgoing mail server is not set up, so nothing can be sent yet.';
    const head = `<p class="rf-summary">${mode}${esc(smtp)} Only to an address a person verified for that agency; never for a client switched off in Clients.</p>`;
    if (!data.items.length) return head + '<p class="muted">No filing is in review.</p>';
    const counts = data.items.reduce((m, it) => { m[it.state] = (m[it.state] || 0) + 1; return m; }, {});
    const line = `<p class="muted">${esc(counts.due || 0)} due, ${esc(counts.waiting || 0)} waiting, ${esc(counts.max_reached || 0)} to call, ${esc(counts.not_followed || 0)} with no expected time.</p>`;
    return head + line + `<ul class="rf-items">${data.items.map((it) => itemHtml(it, st)).join('')}</ul>`;
  }

  return { render };
});
