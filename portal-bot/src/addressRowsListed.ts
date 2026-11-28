// IS AN ADDRESS LIST ON THE PAGE? — how many rows offer a pick, in the page and its frames.
//
// The one question the "not served" reading (shared/src/portalNotServed.readNotServed) asks of the
// live page while no row has been selected: a portal's "No … services were returned for this
// address." standing over a list of selectable address rows is not an answer about the job's address
// — the row is chosen first (production 2026-11-27). The same row shape the replay's and the
// learner's address pickers read: a visible table row that carries a house number and its own
// "Select" action (a link / button worded Select, or the one radio / checkbox that marks it).
// Read-only: nothing on the page is tagged or changed.

/** Runs INSIDE the page (serialized; self-contained; no inner named helpers). */
export function countAddressRowsInPage(): number {
  const seen = new Set<Element>();
  for (const tr of Array.from(document.querySelectorAll("tr"))) {
    const box = (tr as HTMLElement).getBoundingClientRect();
    if (!(box.width > 0 && box.height > 0)) continue;
    const text = ((tr as HTMLElement).innerText || "").replace(/\s+/g, " ").trim();
    if (!text || text.length > 400 || !/\d/.test(text)) continue;
    const link = Array.from(tr.querySelectorAll("a, button, [role='button']"))
      .find((a) => /^\s*select\s*$/i.test((a as HTMLElement).innerText || ""));
    const ticks = Array.from(tr.querySelectorAll("input[type='radio'], input[type='checkbox']"))
      .filter((i) => !(i as HTMLInputElement).disabled && (i as HTMLElement).getBoundingClientRect().width > 0);
    const action = link ?? (ticks.length === 1 ? ticks[0] : null);
    // A wrapper row around the whole grid reaches the same action as the row inside it: once.
    if (action) seen.add(action);
  }
  return seen.size;
}

/** Selectable address rows in `page` and every frame of it; 0 when the page cannot be read. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function listedAddressRowCount(page: any): Promise<number> {
  if (!page) return 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const frames: any[] = (() => { try { return typeof page.frames === "function" ? page.frames() : []; } catch { return []; } })();
  const docs = frames.length ? frames : [page];
  let total = 0;
  for (const doc of docs) {
    if (!doc || typeof doc.evaluate !== "function") continue;
    const n = await doc.evaluate(countAddressRowsInPage).catch(() => 0);
    total += typeof n === "number" && Number.isFinite(n) ? n : 0;
  }
  return total;
}
