// THE UPLOAD WINDOW AFTER THE INVITE (city how-to pages, follow-up to #677).
//
// An agency that sends an emailed link to upload the plans often gives a window for it ("Upload the
// requested files within 48 hours"); miss it and the application waits or is cancelled. The per-job
// lookup keeps that sentence, cited (PermitProcessLookup.filingRules, kind "upload_deadline"). This
// reads the window from it and, once the invite is on file, gives the time the upload is due by. It
// is shown on the track card beside the invite; it opens nothing, sends nothing and files nothing.
// No agency, city or state is named here: all of it is data.

export interface UploadWindow {
  amount: number;
  unit: "hours" | "business_days" | "days";
  /** The window in the page's own words ("within 48 hours"). */
  phrase: string;
  sourceUrl: string;
  quote: string;
}

type RuleLike = { kind?: unknown; value?: unknown; quote?: unknown; sourceUrl?: unknown };
const s = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v)).trim();
const WORD_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, fourteen: 14, thirty: 30 };
const WINDOW = /\bwithin\s+(\d{1,3}|one|two|three|four|five|six|seven|ten|fourteen|thirty)\s*(?:\(\d+\)\s*)?(hours?|business days?|working days?|calendar days?|days?|weeks?)\b/i;

/** Every upload window the saved rules state, in the page's order. */
export function uploadWindowsFrom(rules: readonly RuleLike[] | null | undefined): UploadWindow[] {
  const out: UploadWindow[] = [];
  for (const r of rules ?? []) {
    if (s(r?.kind) !== "upload_deadline" || !/^https?:\/\//i.test(s(r?.sourceUrl))) continue;
    const quote = s(r?.quote) || s(r?.value);
    const m = WINDOW.exec(quote);
    if (!m || !/\bupload/i.test(quote)) continue;
    const raw = m[1].toLowerCase();
    let amount = /^\d+$/.test(raw) ? Number(raw) : WORD_NUMBERS[raw] ?? NaN;
    const u = m[2].toLowerCase();
    let unit: UploadWindow["unit"] = /^hour/.test(u) ? "hours" : /business|working/.test(u) ? "business_days" : "days";
    if (/^week/.test(u)) { amount *= 7; unit = "days"; }
    if (!Number.isFinite(amount) || amount <= 0 || amount > 365) continue;
    out.push({ amount, unit, phrase: m[0], sourceUrl: s(r?.sourceUrl), quote: quote.slice(0, 300) });
  }
  return out;
}

/** The upload window to name before the invite exists: the shortest by nominal length (a business day
 *  counts as 24 h here). Once the invite is on file, use uploadDueFrom, which compares real due times. */
export function uploadWindowFrom(rules: readonly RuleLike[] | null | undefined): UploadWindow | null {
  const hoursOf = (w: UploadWindow) => (w.unit === "hours" ? w.amount : w.amount * 24);
  let best: UploadWindow | null = null;
  for (const w of uploadWindowsFrom(rules)) if (!best || hoursOf(w) < hoursOf(best)) best = w;
  return best;
}

/** The time zone days are counted in: the server's own (set TZ on the host to the agencies' zone). */
export function countingTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
}

type Wall = { y: number; mo: number; d: number; h: number; mi: number; s: number; ms: number };
function wallIn(t: number, timeZone: string): Wall {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(t));
  const g = (k: string) => Number(parts.find((p) => p.type === k)?.value ?? 0);
  return { y: g("year"), mo: g("month"), d: g("day"), h: g("hour") % 24, mi: g("minute"), s: g("second"), ms: ((t % 1000) + 1000) % 1000 };
}
/** The instant that reads as this wall-clock time in the zone (the later reading in a DST overlap). */
function instantOf(w: Wall, timeZone: string): number {
  const asUtc = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s, w.ms);
  let t = asUtc;
  for (let i = 0; i < 3; i++) {
    const seen = wallIn(t, timeZone);
    const diff = asUtc - Date.UTC(seen.y, seen.mo - 1, seen.d, seen.h, seen.mi, seen.s, w.ms);
    if (diff === 0) break;
    t += diff;
  }
  return t;
}

/** When the upload is due, counted from the invite's arrival. Days and business days are counted on the
 *  calendar of `timeZone` (an invite on Friday evening there is a Friday invite, whatever UTC says), and
 *  the due time keeps the invite's wall-clock time; business days skip Saturday and Sunday. */
export function uploadDueBy(receivedAt: string, w: UploadWindow, timeZone: string = countingTimeZone()): string | null {
  const t = Date.parse(s(receivedAt));
  if (!Number.isFinite(t)) return null;
  if (w.unit === "hours") return new Date(t + w.amount * 3600_000).toISOString();
  let zone = timeZone;
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); } catch { zone = "UTC"; }
  const wall = wallIn(t, zone);
  const day = new Date(Date.UTC(wall.y, wall.mo - 1, wall.d));
  if (w.unit === "days") day.setUTCDate(day.getUTCDate() + w.amount);
  else {
    let left = w.amount;
    while (left > 0) {
      day.setUTCDate(day.getUTCDate() + 1);
      const wd = day.getUTCDay();
      if (wd !== 0 && wd !== 6) left--;
    }
  }
  return new Date(instantOf({ ...wall, y: day.getUTCFullYear(), mo: day.getUTCMonth() + 1, d: day.getUTCDate() }, zone)).toISOString();
}

/** The upload due time once the invite is on file: the EARLIEST due time any saved window gives. */
export function uploadDueFrom(rules: readonly RuleLike[] | null | undefined, receivedAt: string, timeZone?: string): { by: string; window: UploadWindow } | null {
  let best: { by: string; window: UploadWindow } | null = null;
  for (const w of uploadWindowsFrom(rules)) {
    const by = uploadDueBy(receivedAt, w, timeZone);
    if (by && (!best || Date.parse(by) < Date.parse(best.by))) best = { by, window: w };
  }
  return best;
}
