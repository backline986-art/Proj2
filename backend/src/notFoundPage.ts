/**
 * THE PAGE A BROWSER GETS FOR A LINK THAT LEADS NOWHERE. A mistyped page address, or an old reviewer
 * report link, used to answer with raw JSON ({"error":"Route not found."}) in the browser: no brand,
 * no title, no next step. This is the same dead-link shape the client pages use (credentials.html,
 * onboarding.html): brand bar, eyebrow, the news as the headline, one next step. A fixed string with
 * nothing from the request in it, so there is nothing to escape. API callers still get JSON
 * (the error handler in server.ts decides by the Accept header).
 */
export function notFoundPageHtml(reportLink = false): string {
  const title = reportLink ? "This report link can’t be used." : "This page doesn’t exist.";
  const text = reportLink
    ? "It may have been copied only in part, or replaced by a newer link. Ask your Keelix contact to send it again."
    : "The address may be mistyped, or the page has moved. Check the link, or ask your Keelix contact for a new one.";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="referrer" content="no-referrer">
  <link rel="icon" type="image/png" href="/assets/brand/keel-symbol-64.png" />
  <title>${reportLink ? "Report link not found" : "Page not found"} · Keelix Automation</title>
  <link rel="stylesheet" href="/styles.css">
  <style>
    body { margin: 0; font-family: var(--font-sans); font-size: var(--text-sm); line-height: 1.5; background: var(--bg); color: var(--text); }
    .nf-top { border-bottom: 1px solid var(--line); background: var(--bg); }
    .nf-top .bar { max-width: 680px; margin: 0 auto; padding: 16px 24px; display: flex; align-items: center; gap: 9px; }
    .nf-top .name { font-size: 15px; font-weight: 800; letter-spacing: .07em; line-height: 1; }
    .nf-top .sub { font-size: 8px; font-weight: 700; letter-spacing: .2em; color: var(--muted); line-height: 1; margin-top: 3px; }
    .nf-wrap { max-width: 680px; margin: 0 auto; padding: 52px 24px 90px; }
    .nf-eyebrow { display: block; font-size: 11px; font-weight: 700; line-height: 1; letter-spacing: .16em; text-transform: uppercase; color: var(--primary); }
    h1 { margin: 18px 0 0; font-size: clamp(28px, 4vw, 40px); font-weight: 600; letter-spacing: -.028em; line-height: 1.12; }
    p { margin-top: 18px; font-size: var(--text-base); line-height: 1.65; color: var(--muted); }
    .nf-foot { margin-top: 40px; padding-top: 20px; border-top: 1px solid var(--line); font-size: var(--text-xs); }
  </style>
</head>
<body>
  <header class="nf-top"><div class="bar">
    <img src="/assets/brand/keel-symbol-64.png" alt="" width="22" height="22" aria-hidden="true" />
    <div><div class="name">KEELIX</div><div class="sub">AUTOMATION</div></div>
  </div></header>
  <main class="nf-wrap">
    <span class="nf-eyebrow">Not found</span>
    <h1>${title}</h1>
    <p>${text}</p>
    <p class="nf-foot">Keelix Automation</p>
  </main>
</body>
</html>`;
}
