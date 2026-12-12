// READ A FILED RECORD'S PAGE THE WAY A PERSON SEES IT — after its script has loaded.
//
// An Accela record detail page (CapDetail.aspx) fills its Fees section by script: the one Coos
// Bay capture on file reads "Print/View Summary Fees Loading...". A plain HTTP fetch sees that
// placeholder forever, so the permit monitor's fee reader (backend/src/portalFeeReadings.ts)
// falls back to this: open the record's own public URL in a headless browser, wait for the
// placeholder to go, and hand back the page text.
//
// THE PAYMENTS TAB (#590). On the current ACA record page the Fees table is not on the default
// view at all; it sits under the record's "Payments" tab. With openPaymentsView, a page that
// shows no Fees section has that tab opened: its own link followed when it is a URL (a
// navigation, no click), or — a script-only tab — the ONE control whose whole visible name is
// "Payments" (then its "Fees" sub-item) clicked.
//
// SAFETY — READ-ONLY. It never types, never submits and never pays (hard rule 1). The only
// clicks are on a tab whose WHOLE name is "Payments" or "Fees" (an anchored match: "Pay Fees",
// "Pay Now" and every other control are out of reach), and a URL that leads into paying
// (shared isPaymentsViewLink) is never opened. A fresh, ephemeral
// browser context — no profile, no stored session, no credential — because a public record
// page needs none, and a profile would contend with staging runs for the same lock.
// PORTAL_AUTOMATION_DISABLED stops it like every other portal door.

import { chromium } from "playwright";
import type { Page } from "playwright";
import { portalAutomationDisabled } from "./browser";
import { PAYMENTS_VIEW_NAME, controlRunsPayAction, hasAccelaFeeSection, isPaymentsViewLink } from "../../shared/src/portalFeeItems";

/** The placeholder the page shows until its Fees section loads. */
export const FEES_LOADING = /Print\/View Summary Fees\s*Loading/i;

export async function readRecordPageInBrowser(
  url: string,
  opts: { timeoutMs?: number; headless?: boolean; openPaymentsView?: boolean } = {},
): Promise<string | null> {
  if (!/^https?:\/\//i.test(String(url || ""))) return null;
  if (portalAutomationDisabled()) return null;
  const timeoutMs = Math.max(2000, Math.min(opts.timeoutMs ?? 20_000, 60_000));
  const browser = await chromium.launch({ headless: opts.headless ?? true });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForLoadState("networkidle", { timeout: Math.min(timeoutMs, 15_000) }).catch(() => null);
    // Wait for the script-loaded Fees section to replace its placeholder. A page that never
    // had the placeholder is returned as soon as it is idle; a page whose fees never load is
    // returned WITH the placeholder, and the parser reports "not_loaded" — never a number.
    const deadline = Date.now() + timeoutMs;
    const readBody = async (): Promise<string> => {
      let text = "";
      for (;;) {
        text = String(await page.locator("body").innerText({ timeout: 5_000 }).catch(() => ""));
        if (!FEES_LOADING.test(text) || Date.now() >= deadline) break;
        await page.waitForTimeout(400);
      }
      return text;
    };
    let text = await readBody();
    if (opts.openPaymentsView && text && !hasAccelaFeeSection(text)) {
      // "Payments" first (the tab), then "Fees" (its sub-item, when the tab is a menu).
      for (const name of ["Payments", "Fees"] as const) {
        if (hasAccelaFeeSection(text) || Date.now() >= deadline) break;
        if (!(await openViewTab(page, name))) continue;
        // A tab's content often arrives a beat after the click (an async postback): wait for a
        // Fees section to appear, briefly, then read whatever is there.
        const until = Math.min(deadline, Date.now() + 6_000);
        while (Date.now() < until && !hasAccelaFeeSection(String(await page.locator("body").innerText({ timeout: 5_000 }).catch(() => "")))) {
          await page.waitForTimeout(300);
        }
        text = await readBody();
      }
    }
    return text ? text.slice(0, 60_000) : null;
  } catch {
    return null;
  } finally {
    await browser.close().catch(() => null);
  }
}

/** Open the record's tab whose WHOLE visible name is `name` ("Payments" / "Fees"). A real link
 *  is navigated to (isPaymentsViewLink: same host, never a payment URL); a script tab is clicked
 *  only when neither its href nor its onclick names a pay action (controlRunsPayAction).
 *  Anything else — no such control, a payment URL, a pay handler — opens nothing. Returns whether it opened. */
async function openViewTab(page: Page, name: "Payments" | "Fees"): Promise<boolean> {
  // Anchored literals, never a pattern built from a string: "Pay Fees" must never match.
  const exact = name === "Payments" ? /^\s*Payments\s*$/i : /^\s*Fees\s*$/i;
  if (!PAYMENTS_VIEW_NAME.test(name)) return false;
  const tab = page.locator("a, [role=tab], [role=menuitem], button").filter({ hasText: exact }).filter({ visible: true }).first();
  if (!(await tab.count().catch(() => 0))) return false;
  // Belt and braces: the element's own whole text must be the tab name (filter hasText matches
  // descendants' text too).
  const own = String(await tab.innerText({ timeout: 2_000 }).catch(() => "")).trim();
  if (!exact.test(own)) return false;
  const href = String(await tab.getAttribute("href", { timeout: 2_000 }).catch(() => "") ?? "").trim();
  // Read what the control RUNS before any click (hard rule 1): an href or onclick that names a
  // pay action (a payment URL, "PayFees", checkout…) opens nothing, whatever the tab is called.
  const onclick = String(await tab.getAttribute("onclick", { timeout: 2_000 }).catch(() => "") ?? "");
  if (controlRunsPayAction({ href, onclick })) return false;
  const realHref = href && !href.startsWith("#") && !/^javascript:/i.test(href);
  if (realHref) {
    const target = isPaymentsViewLink({ text: own, href }, page.url());
    if (!target) return false;
    await page.goto(target, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => null);
  } else {
    await tab.click({ timeout: 5_000 }).catch(() => null);
  }
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => null);
  return true;
}
