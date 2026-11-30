// #279 — WHAT AN INFORMATION PAGE'S FORWARD CLICK DID WHILE ITS AUTOMATIC PASS WAS OPEN.
//
// The automatic pass admits exactly ONE request at the backstop's 4(b): the page's own form POST,
// matched against the request the page's identity said it would send. But a page script can turn the
// click into something else: preventDefault() and `location.href = '/finalize?go=1'`, or
// `window.open('/finalize?pop=1')`. A GET is never judged by the backstop, so that request reaches the
// server, and nothing is admitted through the pass. Before this file the run then stopped saying
// "nothing was admitted … nothing is recorded as filed", locked nothing, reported nothing — and the
// next job was handed the same page.
//
// The ONE shared answer, used by the replay (recipeAdapter settleInfoAutoClick) and the learn
// (autoLearnAdapter, its automatic-pass settle):
//   watchInfoPageClick        armed just before the click, stopped at the settle: every main-frame
//                             navigation request of the clicked page (with the first leg of its
//                             redirect chain) and every page that opened in its context (a popup).
//   foreignInfoPageClickEffects  what the click did that is NOT the pass's own admitted request — a
//                             main-frame navigation that is not the admitted POST (or a redirect hop of
//                             it), or a new page. Unreadable = foreign.
//   judgeInfoPageClickIncident  the incident's evidence: the backstop's after-click reading of the
//                             clicked page and of every page the click opened, then the sticky
//                             review lock. Always returns at least one line; the caller ALWAYS reports
//                             the incident (the backend audits it and switches the page off for every
//                             job) whatever the readings say.
//   infoPageClickIncidentMessage  the run's message: the click's effect is UNKNOWN — never "nothing
//                             was sent".
// Only for an AUTOMATIC pass: a person's verified pass is judged by the after-check alone (filed
// evidence, #294's next information page, or an incident), so this file is never asked about one.
import type { FilingBackstop, InfoPageAfterClickOutcome } from "../filingBackstop";

export interface InfoPageClickNav {
  method: string;
  url: string;
  /** The first leg of the redirect chain this request belongs to (itself when it is no hop). */
  firstMethod: string;
  firstUrl: string;
}

export interface InfoPageClickEffects {
  /** The clicked page's main-frame navigation requests while the watch ran, in order. */
  navs: InfoPageClickNav[];
  /** Pages that opened in the clicked page's context while the watch ran (a popup, a new tab). */
  popups: unknown[];
  /** The watch could not be armed (no events on the page): nothing it did can be told apart. */
  unwatched: boolean;
}

export interface InfoPageClickWatch {
  /** Detach the listeners and return what was seen (idempotent). */
  stop(): InfoPageClickEffects;
}

const whereOf = (url: string): string => {
  try { const u = new URL(url); return `${u.origin}${u.pathname}`; } catch { return String(url || "").split(/[?#]/)[0].slice(0, 200); }
};

/** Arm the watch on the page the click acts on. Never throws. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function watchInfoPageClick(page: any): InfoPageClickWatch {
  const navs: InfoPageClickNav[] = [];
  const popups: unknown[] = [];
  const detach: Array<() => void> = [];
  let armed = false;
  try {
    if (page && typeof page.on === "function" && typeof page.off === "function") {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const onRequest = (req: any): void => {
        try {
          if (!req.isNavigationRequest() || req.frame() !== page.mainFrame()) return;
          let first = req;
          for (let i = 0; i < 20; i++) {
            const prev = typeof first.redirectedFrom === "function" ? first.redirectedFrom() : null;
            if (!prev) break;
            first = prev;
          }
          navs.push({ method: String(req.method() || "").toUpperCase(), url: String(req.url() || ""), firstMethod: String(first.method() || "").toUpperCase(), firstUrl: String(first.url() || "") });
        } catch {
          // Unreadable: a navigation that cannot be told apart from the admitted one is foreign.
          navs.push({ method: "?", url: "", firstMethod: "?", firstUrl: "" });
        }
      };
      page.on("request", onRequest);
      detach.push(() => { try { page.off("request", onRequest); } catch { /* page gone */ } });
      armed = true;
      const onPopup = (p: unknown): void => { if (p && !popups.includes(p)) popups.push(p); };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let ctx: any = null;
      try { ctx = typeof page.context === "function" ? page.context() : null; } catch { ctx = null; }
      if (ctx && typeof ctx.on === "function" && typeof ctx.off === "function") {
        ctx.on("page", onPopup);
        detach.push(() => { try { ctx.off("page", onPopup); } catch { /* context gone */ } });
      }
      page.on("popup", onPopup);
      detach.push(() => { try { page.off("popup", onPopup); } catch { /* page gone */ } });
    }
  } catch { /* what was armed stays armed; the rest is unwatched */ }
  let stopped: InfoPageClickEffects | null = null;
  return {
    stop(): InfoPageClickEffects {
      if (!stopped) {
        for (const d of detach.splice(0)) d();
        stopped = { navs: [...navs], popups: [...popups], unwatched: !armed };
      }
      return stopped;
    },
  };
}

/** What the click did that is not the pass's own admitted request (`admittedWheres`: origin + path of
 *  each request the backstop admitted through the pass). One line each; empty = nothing foreign. */
export function foreignInfoPageClickEffects(e: InfoPageClickEffects, admittedWheres: ReadonlyArray<string>): string[] {
  const out: string[] = [];
  for (const n of e.navs) {
    const own = n.firstMethod === "POST" && admittedWheres.includes(whereOf(n.firstUrl));
    if (!own) out.push(`the click sent the page to ${whereOf(n.url).slice(0, 120) || "an address that could not be read"} by ${n.method || "?"} — not the one request the automatic pass admits`);
  }
  if (e.popups.length) out.push(`the click opened ${e.popups.length === 1 ? "a new page (a popup or tab)" : `${e.popups.length} new pages (popups or tabs)`} — not the one request the automatic pass admits`);
  return out;
}

/**
 * The incident's evidence, after a click whose automatic pass admitted nothing (or that did something
 * else besides): the backstop's after-click reading of the clicked page and of every page the click
 * opened (each bounded), then the sticky review lock — nothing state-changing leaves the page after
 * this. The first line always says the click's effect is unknown. Never throws.
 */
export async function judgeInfoPageClickIncident(
  bs: Partial<FilingBackstop> | null | undefined,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  page: any,
  effects: InfoPageClickEffects,
  opts: { admitted: boolean; held: ReadonlyArray<string>; foreign: ReadonlyArray<string> },
): Promise<string[]> {
  // THE LOCK FIRST: with nothing admitted no proof hold is armed, so until the lock nothing would stop
  // the page the click led to (a receipt, a popup) posting while the readings below wait for it.
  try { if (bs && typeof bs.lockReview === "function") bs.lockReview("an information page's automatic pass ended with a click whose effect is unknown"); } catch { /* disposed */ }
  const why: string[] = [];
  why.push(opts.admitted
    ? "the click did more than the one request the automatic pass admitted — what it did is unknown"
    : "the automatic pass opened, the click went, and nothing was admitted through the pass — what the click did is unknown");
  for (const h of opts.held.slice(0, 2)) why.push(`the backstop held the click's request (${String(h).slice(0, 160)})`);
  why.push(...opts.foreign);
  if (effects.unwatched) why.push("the click could not be watched (the page gives no events)");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pages: any[] = [page, ...effects.popups.filter((p) => p && p !== page)];
  for (const [i, pg] of pages.entries()) {
    if (!bs || typeof bs.checkInfoPageAfterClick !== "function") { why.push("the network backstop cannot read the page after the click"); break; }
    const what = i === 0 ? "the clicked page" : "a page the click opened";
    try { if (pg && typeof pg.waitForLoadState === "function") await pg.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => null); } catch { /* read what is there */ }
    let after: { ok: boolean; refusals: string[]; outcome?: InfoPageAfterClickOutcome; filed?: string[] };
    try { after = await bs.checkInfoPageAfterClick(pg); }
    catch (e) { after = { ok: false, refusals: [`could not be read (${String((e as { message?: string })?.message ?? e).slice(0, 80)})`], outcome: "unread" }; }
    const filed = Array.isArray(after.filed) ? after.filed : [];
    const lines = [...new Set([...filed, ...(Array.isArray(after.refusals) ? after.refusals : [])].map((r) => String(r).replace(/^the page after the click /, "")))].slice(0, 3);
    why.push(`${what} after the click: ${lines.join("; ").slice(0, 300) || (after.ok ? "reads as a form" : "no reading")}`);
  }
  return [...new Set(why)].slice(0, 8);
}

/** A SHORT BOUNDED SETTLE before the click is judged: the admission awaits the backend's reservation
 *  inside the route handler, so a click can return before its request is admitted; and a popup the
 *  click opened can be announced after the click returns. Returns once an automatic admission past
 *  `before` is on record AND at least `minMs` have passed, or after `ms`. The slot stays open meanwhile. */
export async function waitForInfoPageAutoAdmission(bs: Partial<FilingBackstop> | null | undefined, before: number, ms = 2_000, minMs = 500): Promise<void> {
  const start = Date.now();
  const until = start + ms;
  const seen = (): boolean => !!bs && Array.isArray(bs.infoPageAdmissions) && bs.infoPageAdmissions.slice(before).some((a) => a.automatic === true && a.exempted === true);
  while ((!seen() || Date.now() - start < minMs) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
}

/** The backstop's held requests since `before` (infoPageRefusedRequests), one line each. */
export function infoPageHeldSince(bs: Partial<FilingBackstop> | null | undefined, before: number): string[] {
  const all = bs && Array.isArray(bs.infoPageRefusedRequests) ? bs.infoPageRefusedRequests.slice(before) : [];
  return all.map((r) => `${String(r.where ?? "").slice(0, 120)}: ${(Array.isArray(r.refusals) ? r.refusals : []).slice(0, 2).join("; ").slice(0, 200)}`);
}

/** The run's message for such an incident. It never says nothing was sent: the click's effect is
 *  unknown — it may have reached the portal by a way the backstop does not hold. */
export function infoPageClickIncidentMessage(why: ReadonlyArray<string>, admitted: boolean): string {
  const shown = why.slice(1, 4).map((r) => String(r)).join("; ").slice(0, 500);
  return `STOPPED AT AN AUTOMATICALLY PASSED INFORMATION PAGE: the network backstop opened its one-time automatic pass for the recorded forward click, and ${admitted ? "the click did more than the one request the pass admitted" : "nothing was admitted through the pass"}${shown ? ` (${shown})` : ""}. WHAT THE CLICK DID IS UNKNOWN: it may have reached the portal another way (a page script's navigation, a new window, or a request the backstop does not hold), so the page may have filed — check the portal for this project before any run continues. Nothing is recorded as filed, the run is locked at that page, and automatic passing is switched off for that page until a named person re-enables it.`;
}
