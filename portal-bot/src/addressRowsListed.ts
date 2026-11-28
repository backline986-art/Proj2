// IS AN ADDRESS LIST ON THE PAGE? — how many rows offer a pick, in the page and its frames.
//
// The one question the "not served" reading (shared/src/portalNotServed.readNotServed) asks of the
// live page while no row has been selected: a portal's "No … services were returned for this
// address." standing over a list of selectable address rows is not an answer about the job's address
// — the row is chosen first (production 2026-11-27). The same row shape the replay's and the
// learner's address pickers read: a visible table row with its own "Select" action (a link / button
// worded Select, or the one radio / checkbox that marks it) — AND a cell that reads as an address (a
// house number, then a street word). A row with a digit and one checkbox is not an address list: an
// acknowledgement ("[ ] I have read notice 2 of the guide") beside the sentence read "not yet"
// forever and the run walked past a true answer (PR #304 review).
// Read-only: nothing on the page is tagged or changed.
import { SUFFIXES } from "../../shared/src/addressMatch";

/** Runs INSIDE the page (serialized; self-contained; no inner named helpers). `streetTypes`: the
 *  street-type words of the one table (shared SUFFIXES), passed in by listedAddressRowCount. */
export function readAddressRowsInPage(streetTypes: string[] = []): { rows: number; ticked: string } {
  const seen = new Set<Element>();
  // The text of a row whose own radio / checkbox IS ticked ("" when none): a row is selected.
  let ticked = "";
  // A house number and a street type a few words on, anywhere in a cell ("Parcel 12 | 123 W Example Dr").
  const within = streetTypes.length ? new RegExp(`(?:^|[\\s,|:;(])\\d{1,6}[a-z]?\\s+(?:[a-z0-9"'.]+\\s+){0,4}(?:${streetTypes.join("|")})(?![a-z0-9])`, "i") : null;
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
    if (!action) continue;
    // ONE OF THE ROW'S OWN CELLS READS AS AN ADDRESS: a house number, then (after a directional) a
    // word with a letter in it — `100 AVE "D"`, "2500 HWY 101", "718 NE 8TH ST" — or carries a house
    // number and a street type further in. Its own cells only, and never a cell that holds a whole
    // table: the wrapper row around a grid is not a row of it.
    const addressLike = Array.from(tr.children).some((c) => {
      if (!(c.tagName === "TD" || c.tagName === "TH") || c.querySelector("table")) return false;
      const cell = ((c as HTMLElement).innerText || "").replace(/\s+/g, " ").trim();
      return /^(?:select\s+)?\d{1,6}[a-z]?(?:-\d+)?\s+(?:[nsew]{1,2}\.?\s+)?["'“]?[a-z0-9]*[a-z]/i.test(cell) || Boolean(within && cell.length <= 200 && within.test(cell));
    });
    // A wrapper row around the whole grid reaches the same action as the row inside it: once.
    if (!addressLike) continue;
    seen.add(action);
    if (!ticked && action !== link && (action as HTMLInputElement).checked) ticked = text;
  }
  return { rows: seen.size, ticked };
}

/** One tagged row's cells under its grid's column headers. */
export interface TaggedRowCells { address?: string; city?: string; zip?: string }

/**
 * THE ADDRESS / CITY / ZIP CELLS OF EVERY TAGGED ROW, read under the grid's own column headers —
 * keyed by the row's data-al-row tag (the pickers stamp it on the row's action while they scan).
 * Only for a row whose own table has a header row (every cell a <th>) of the same width that names
 * an "Address" column; a grid without headers gives nothing and the picker reads the row's text by
 * the stricter rules (addressVersion.rowPlace). Runs INSIDE the page (serialized; self-contained; no
 * inner named helpers). Read-only.
 */
export function readTaggedAddressRowCellsInPage(): Record<string, TaggedRowCells> {
  const out: Record<string, TaggedRowCells> = {};
  for (const el of Array.from(document.querySelectorAll("[data-al-row]"))) {
    const key = el.getAttribute("data-al-row") || "";
    const tr = el.closest("tr") as HTMLTableRowElement | null;
    const table = tr ? (tr.closest("table") as HTMLTableElement | null) : null;
    if (!key || !tr || !table) continue;
    const head = Array.from(table.rows).find((r) => r !== tr && r.cells.length > 1 && Array.from(r.cells).every((c) => c.tagName === "TH"));
    if (!head || head.cells.length !== tr.cells.length) continue;
    const cells: TaggedRowCells = {};
    for (let i = 0; i < head.cells.length; i++) {
      const h = (head.cells[i].innerText || "").replace(/\s+/g, " ").trim().toLowerCase();
      const v = (tr.cells[i].innerText || "").replace(/\s+/g, " ").trim();
      if (cells.address === undefined && /^(?:(?:site|property|work|street|project|location)\s+)?address$/.test(h)) cells.address = v;
      else if (cells.city === undefined && h === "city") cells.city = v;
      else if (cells.zip === undefined && /^(?:zip|zip code|zipcode|postal code)$/.test(h)) cells.zip = v;
    }
    if (cells.address !== undefined) out[key] = cells;
  }
  return out;
}

/** readTaggedAddressRowCellsInPage in a scope that can evaluate (a page, a frame, a body locator);
 *  {} when the scope cannot be read. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function taggedAddressRowCells(scope: any): Promise<Record<string, TaggedRowCells>> {
  if (!scope || typeof scope.evaluate !== "function") return {};
  const got = await scope.evaluate(readTaggedAddressRowCellsInPage).catch(() => null);
  return got && typeof got === "object" ? got as Record<string, TaggedRowCells> : {};
}

/** Selectable address rows in `page` and every frame of it; 0 when the page cannot be read. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function listedAddressRowCount(page: any): Promise<number> {
  return (await listedAddressRows(page)).rows;
}

/** The text of an address row whose own radio / checkbox is ticked, in `page` or a frame of it; "". */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function tickedAddressRowText(page: any): Promise<string> {
  return (await listedAddressRows(page)).ticked;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function listedAddressRows(page: any): Promise<{ rows: number; ticked: string }> {
  const out = { rows: 0, ticked: "" };
  if (!page) return out;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const frames: any[] = (() => { try { return typeof page.frames === "function" ? page.frames() : []; } catch { return []; } })();
  const docs = frames.length ? frames : [page];
  for (const doc of docs) {
    if (!doc || typeof doc.evaluate !== "function") continue;
    const got = await doc.evaluate(readAddressRowsInPage, Object.keys(SUFFIXES)).catch(() => null) as { rows?: unknown; ticked?: unknown } | null;
    if (typeof got?.rows === "number" && Number.isFinite(got.rows)) out.rows += got.rows;
    if (!out.ticked && typeof got?.ticked === "string") out.ticked = got.ticked;
  }
  return out;
}
