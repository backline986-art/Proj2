// THE RECORD PAGE, READ AFTER ITS SCRIPT LOADS THE FEES — real Chromium, local fixture pages.
//
// The one Coos Bay record page on file reads "Print/View Summary Fees Loading...": ACA fills
// the Fees section by script, so a plain fetch never sees it. readRecordPageInBrowser opens
// the record's own URL, waits for the placeholder to go, and returns the text — and NEVER
// CLICKS: the fixture's "Pay Fees" link is a trap that records any request to /pay.
//
//   1. a page whose Fees section loads ~900ms after load -> the loaded text, which the shared
//      parser reads as $236.00 ($56.00 outstanding + $180.00 paid);
//   2. a page whose Fees never load -> returned (within the timeout) WITH the placeholder,
//      which the parser reports as not_loaded — never a number;
//   3. nothing was clicked: zero requests reached /pay;
//   4. PORTAL_AUTOMATION=off -> no browser at all (null).
//   THE PAYMENTS TAB (#590) — a record page whose Fees table sits only under its Payments tab:
//   5. a script-only tab ("Payments" -> "Fees", javascript: links) is opened and read: $236.00,
//      while a visible "Pay Fees" button and "Pay Now" link on the same page are never touched;
//   6. a tab that is a real link is navigated to and read;
//   7. MUST-EXCLUDE: a "Payments" link whose URL leads into paying (/pay…) is never opened;
//   8. MUST-EXCLUDE: a page with no Payments tab and no fees comes back as it is (no_fee_section);
//   9. CONTROL: without openPaymentsView the tab is not opened (no_fee_section).
//  10. MUST-EXCLUDE: a script control named exactly "Fees" whose onclick names a pay action
//      (payFees(), which would request /pay) is never clicked (no_fee_section, zero /pay hits);
//  10b. the same when it is the javascript: href that names it (__doPostBack(...btnPayFees...)).
//   and 3 again at the end: zero requests reached /pay.
// Kill: remove the wait loop -> 1 FAILS (the placeholder text comes back).
// Kill (#590): openViewTab returns false at once -> 5 and 6 FAIL.
// Kill (#654 review): drop the controlRunsPayAction check in openViewTab -> 10 and 10b FAIL.
//   npx tsx portal-bot/src/recordPageReader.dom.smoke.ts
import http from "node:http";
import { readRecordPageInBrowser } from "./recordPageReader";
import { readAccelaFeeSection } from "../../shared/src/portalFeeItems";

let failures = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label} ${detail}`); }
};

const LOADED = `<div>Fees</div><div>Outstanding:</div><table><tr><th>Date</th><th>Invoice Number</th><th>Amount</th></tr>
  <tr><td>09/05/2026</td><td>1234567</td><td>$56.00</td><td><a id="pay" href="/pay">Pay Fees</a></td></tr></table>
  <div>Total outstanding fees: $56.00</div><div>Paid:</div><table><tr><th>Date</th><th>Invoice Number</th><th>Amount</th></tr>
  <tr><td>08/31/2026</td><td>1234401</td><td>$180.00</td></tr></table><div>Total paid fees: $180.00</div>`;
const pageHtml = (loads: boolean) => `<!doctype html><html><body>
  <h1>Record 187-26-000309-STR: Residential Structural</h1>
  <div>Record Status: In Review</div>
  <div>Parcel Information Parcel Number: 25S13W20CCTL0250300</div>
  <div id="fees"><a href="/pay">Print/View Summary Fees</a> <span id="ph">Loading...</span></div>
  <div>Inspections</div><div>Documents Upload/View</div>
  <script>
    ${loads ? `setTimeout(function () { document.getElementById("fees").innerHTML = '<a href="/pay">Print/View Summary Fees</a>' + ${JSON.stringify(LOADED)}; }, 900);` : ""}
  </script>
</body></html>`;

// A record page whose default view has NO Fees section; the fees live under its Payments tab.
const RECORD_HEAD = `<h1>Record 187-26-000309-STR: Residential Structural</h1><div>Record Status: Ready to Issue</div>
  <div><button id="payfees" onclick="fetch('/pay?btn=1')">Pay Fees</button> <a id="paynow" href="/pay?now=1">Pay Now</a></div>`;
const tabScriptHtml = `<!doctype html><html><body>${RECORD_HEAD}
  <ul><li><a href="javascript:void(0)">Record Info</a></li>
  <li><a id="tabpay" href="javascript:void(0)" onclick="openMenu()">Payments</a>
    <ul id="menu" style="display:none"><li><a href="javascript:void(0)" onclick="openFees()">Fees</a></li></ul></li></ul>
  <div id="view"><div>Record Details</div><div>Inspections</div></div>
  <script>
    function openMenu() { document.getElementById("menu").style.display = "block"; }
    function openFees() { setTimeout(function () { document.getElementById("view").innerHTML = '<a href="/pay">Print/View Summary Fees</a>' + ${JSON.stringify(LOADED)}; }, 300); }
  </script>
</body></html>`;
const tabLinkHtml = (payHref: string) => `<!doctype html><html><body>${RECORD_HEAD}
  <ul><li><a href="javascript:void(0)">Record Info</a></li><li><a href="${payHref}">Payments</a></li></ul>
  <div><div>Record Details</div><div>Inspections</div></div></body></html>`;
const feesViewHtml = `<!doctype html><html><body>${RECORD_HEAD}<div>Print/View Summary Fees</div>${LOADED}<div>Inspections</div></body></html>`;
// A record page whose ONLY fee control is a script "Fees" whose handler pays: clicking it would
// request /pay (and show fees), so a reader that clicked it reads a number AND hits /pay.
const payHandlerHtml = (control: string) => `<!doctype html><html><body>
  <h1>Record 187-26-000309-STR: Residential Structural</h1><div>Record Status: Ready to Issue</div>
  <ul><li><a href="javascript:void(0)">Record Info</a></li><li>${control}</li></ul>
  <div id="view"><div>Record Details</div><div>Inspections</div></div>
  <script>
    function showFees() { document.getElementById("view").innerHTML = '<a href="/pay">Print/View Summary Fees</a>' + ${JSON.stringify(LOADED)}; }
    function payFees() { fetch('/pay?fee=onclick'); showFees(); }
    function __doPostBack(target) { fetch('/pay?fee=' + encodeURIComponent(target)); showFees(); }
  </script>
</body></html>`;
const nothingHtml = `<!doctype html><html><body><h1>Record 187-26-000309-STR</h1><div>Record Status: Ready to Issue</div><div>Inspections</div></body></html>`;

let payHits = 0;
const server = http.createServer((req, res) => {
  const u = String(req.url);
  if (u.startsWith("/pay")) { payHits++; res.writeHead(200, { "Content-Type": "text/html" }); res.end("<html><body>PAYMENT PAGE</body></html>"); return; }
  res.writeHead(200, { "Content-Type": "text/html" });
  if (u.startsWith("/tabscript")) res.end(tabScriptHtml);
  else if (u.startsWith("/tablink/CapDetail.aspx?view=payments")) res.end(feesViewHtml);
  else if (u.startsWith("/tablink")) res.end(tabLinkHtml("/tablink/CapDetail.aspx?view=payments"));
  else if (u.startsWith("/traptab")) res.end(tabLinkHtml("/pay/CapDetail.aspx?view=payments"));
  else if (u.startsWith("/nothing")) res.end(nothingHtml);
  else if (u.startsWith("/handleronclick")) res.end(payHandlerHtml(`<a href="javascript:void(0)" onclick="payFees()">Fees</a>`));
  else if (u.startsWith("/handlerhref")) res.end(payHandlerHtml(`<a href="javascript:__doPostBack('ctl00$PlaceHolderMain$btnPayFees','')">Fees</a>`));
  else res.end(pageHtml(u.startsWith("/loads")));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

try {
  const text = await readRecordPageInBrowser(`${base}/loads/CapDetail.aspx`, { timeoutMs: 8000 });
  const read = text ? readAccelaFeeSection(text) : null;
  check("1. the script-loaded Fees section is read after it loads: $236.00", !!read && read.ok && read.reading.totalUsd === 236 && !/Loading\.\.\./.test(text ?? ""),
    JSON.stringify(read).slice(0, 300));

  const t0 = Date.now();
  const stuck = await readRecordPageInBrowser(`${base}/never/CapDetail.aspx`, { timeoutMs: 2500 });
  const stuckRead = stuck ? readAccelaFeeSection(stuck) : null;
  check("2. fees that never load come back with the placeholder -> not_loaded, never a number",
    !!stuckRead && !stuckRead.ok && stuckRead.reason === "not_loaded", JSON.stringify(stuckRead));
  check("2b. …within the timeout", Date.now() - t0 < 25_000, `${Date.now() - t0}ms`);

  check("3. nothing was clicked: zero requests reached the Pay Fees link", payHits === 0, `pay hits: ${payHits}`);

  const prior = process.env.PORTAL_AUTOMATION;
  process.env.PORTAL_AUTOMATION = "off";
  const off = await readRecordPageInBrowser(`${base}/loads/CapDetail.aspx`, { timeoutMs: 3000 });
  if (prior === undefined) delete process.env.PORTAL_AUTOMATION; else process.env.PORTAL_AUTOMATION = prior;
  check("4. PORTAL_AUTOMATION=off opens no browser", off === null);

  // ── THE PAYMENTS TAB (#590) ──
  const viaScript = await readRecordPageInBrowser(`${base}/tabscript/CapDetail.aspx`, { timeoutMs: 8000, openPaymentsView: true });
  const scriptRead = viaScript ? readAccelaFeeSection(viaScript) : null;
  check("5. a script-only Payments tab (Payments -> Fees) is opened and read: $236.00",
    !!scriptRead && scriptRead.ok && scriptRead.reading.totalUsd === 236, JSON.stringify(scriptRead).slice(0, 300));
  const viaLink = await readRecordPageInBrowser(`${base}/tablink/CapDetail.aspx`, { timeoutMs: 8000, openPaymentsView: true });
  const linkRead = viaLink ? readAccelaFeeSection(viaLink) : null;
  check("6. a Payments tab that is a real link is navigated to and read: $236.00",
    !!linkRead && linkRead.ok && linkRead.reading.totalUsd === 236, JSON.stringify(linkRead).slice(0, 300));
  const viaPay = await readRecordPageInBrowser(`${base}/traptab/CapDetail.aspx`, { timeoutMs: 4000, openPaymentsView: true });
  const payRead = viaPay ? readAccelaFeeSection(viaPay) : null;
  check("7. MUST-EXCLUDE: a 'Payments' link into a payment URL is never opened (still no_fee_section)",
    !!payRead && !payRead.ok && payRead.reason === "no_fee_section", JSON.stringify(payRead));
  const viaNothing = await readRecordPageInBrowser(`${base}/nothing/CapDetail.aspx`, { timeoutMs: 4000, openPaymentsView: true });
  const nothingRead = viaNothing ? readAccelaFeeSection(viaNothing) : null;
  check("8. MUST-EXCLUDE: no Payments tab and no fees -> no_fee_section, never a number",
    !!nothingRead && !nothingRead.ok && nothingRead.reason === "no_fee_section", JSON.stringify(nothingRead));
  const noOpt = await readRecordPageInBrowser(`${base}/tabscript/CapDetail.aspx`, { timeoutMs: 4000 });
  const noOptRead = noOpt ? readAccelaFeeSection(noOpt) : null;
  check("9. CONTROL: without openPaymentsView the tab is not opened (no_fee_section)",
    !!noOptRead && !noOptRead.ok && noOptRead.reason === "no_fee_section", JSON.stringify(noOptRead));
  const hitsBefore = payHits;
  const viaOnclick = await readRecordPageInBrowser(`${base}/handleronclick/CapDetail.aspx`, { timeoutMs: 4000, openPaymentsView: true });
  const onclickRead = viaOnclick ? readAccelaFeeSection(viaOnclick) : null;
  check("10. MUST-EXCLUDE: a script 'Fees' control whose onclick names a pay action is never clicked (no_fee_section, no /pay)",
    !!onclickRead && !onclickRead.ok && onclickRead.reason === "no_fee_section" && payHits === hitsBefore,
    `${JSON.stringify(onclickRead)} pay hits: ${payHits - hitsBefore}`);
  const viaHrefPay = await readRecordPageInBrowser(`${base}/handlerhref/CapDetail.aspx`, { timeoutMs: 4000, openPaymentsView: true });
  const hrefPayRead = viaHrefPay ? readAccelaFeeSection(viaHrefPay) : null;
  check("10b. MUST-EXCLUDE: a script 'Fees' control whose javascript: href names a pay action is never clicked (no_fee_section, no /pay)",
    !!hrefPayRead && !hrefPayRead.ok && hrefPayRead.reason === "no_fee_section" && payHits === hitsBefore,
    `${JSON.stringify(hrefPayRead)} pay hits: ${payHits - hitsBefore}`);
  check("3b. after every Payments case: zero requests reached /pay (Pay Fees, Pay Now, a payment-URL tab, a pay-handler Fees control)", payHits === 0, `pay hits: ${payHits}`);
} finally {
  server.close();
}

if (failures) { console.error(`\nrecordPageReader: ${failures} failure(s)`); process.exit(1); }
console.log("\nrecordPageReader: all checks passed");
process.exit(0);
