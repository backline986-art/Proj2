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

/** The upload window the saved rules state (the shortest, when several do); null when none does. */
export function uploadWindowFrom(rules: readonly RuleLike[] | null | undefined): UploadWindow | null {
  let best: UploadWindow | null = null;
  const hoursOf = (w: UploadWindow) => (w.unit === "hours" ? w.amount : w.unit === "business_days" ? w.amount * 24 : w.amount * 24);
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
    const w: UploadWindow = { amount, unit, phrase: m[0], sourceUrl: s(r?.sourceUrl), quote: quote.slice(0, 300) };
    if (!best || hoursOf(w) < hoursOf(best)) best = w;
  }
  return best;
}

/** When the upload is due, counted from the invite's arrival (business days skip Saturday and Sunday). */
export function uploadDueBy(receivedAt: string, w: UploadWindow): string | null {
  const t = Date.parse(s(receivedAt));
  if (!Number.isFinite(t)) return null;
  if (w.unit === "hours") return new Date(t + w.amount * 3600_000).toISOString();
  const d = new Date(t);
  if (w.unit === "days") { d.setUTCDate(d.getUTCDate() + w.amount); return d.toISOString(); }
  let left = w.amount;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return d.toISOString();
}
