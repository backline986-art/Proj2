// THE BILL, METER AND LETTER TEXT AS THE READER IS GIVEN IT, AND HOW MUCH OF IT THAT WAS (#414).
//
// The plan set's text goes to the reader under a bound that NAMES the pages it leaves out
// (structuralIntake.planTextForExtractionWindow, #697). The other three slots were cut inline in
// the prompt builder (8,000 / 2,000 / 12,000 characters) and nothing said so: a plan set typed as a
// letter lost half of its text or more, a long calculation package lost its tail, and the saved
// project read as a clean parse. And of two files of one type only the first was read at all.
//
// This module is the one place those bounds live. The prompt builder (llm.ts) takes its text from
// here, and the route that answers the Parser page and the unattended doors (parserExtraction.ts)
// asks the same function how much was read, so the flag can never disagree with the prompt.
//   - one file of a type: its text, cut at the slot's bound, exactly the bytes sent before;
//   - several files of a type: every one is read, each under its own "DOCUMENT n of m" line, and
//     the bound is shared between them (a short file's unused share goes to the longer ones), so a
//     second letter is never crowded out by the first;
//   - whenever anything was cut, the caller is told how many characters of how many were read.

/** The most text of each slot that reaches the reader, in characters. */
export const SLOT_TEXT_BOUNDS = { utility_bill: 8000, meter_photo: 2000, structural_letter: 12000 } as const;
export type BoundedSlot = keyof typeof SLOT_TEXT_BOUNDS;

const SLOT_LABELS: Record<BoundedSlot, string> = { utility_bill: "utility bill", meter_photo: "meter photo", structural_letter: "structural letter" };

const documentLine = (n: number, of: number): string => `--- DOCUMENT ${n} of ${of} ---`;
const DOCUMENT_LINE = /^--- DOCUMENT \d+ of \d+ ---$/;

/**
 * Several files of one type as ONE slot text: each under its "--- DOCUMENT n of m ---" line, in the
 * order given. A file with no text is left out (and takes no number); a single file is its own
 * text, unmarked, so a one-file slot is byte-for-byte what it always was.
 */
export function joinSlotDocuments(texts: readonly string[]): string {
  const kept = texts.map((t) => String(t ?? "").trim()).filter(Boolean);
  if (kept.length <= 1) return kept[0] ?? "";
  return kept.map((t, i) => `${documentLine(i + 1, kept.length)}\n${t}`).join("\n\n");
}

/** A slot text split back into its documents (joinSlotDocuments). One document when unmarked. */
function slotDocuments(text: string): string[] {
  const lines = text.split("\n");
  if (!DOCUMENT_LINE.test(lines[0] ?? "")) return [text];
  const docs: string[][] = [];
  for (const line of lines) {
    if (DOCUMENT_LINE.test(line)) docs.push([]);
    else docs[docs.length - 1].push(line);
  }
  return docs.map((d) => d.join("\n").trim());
}

export interface SlotTextWindow {
  /** What goes in the prompt. */
  text: string;
  /** Characters the slot's documents hold, and how many of them `text` carries. */
  charsTotal: number;
  charsRead: number;
  documents: number;
}

/** The slot's text as the reader is given it, with how much of it that is. */
export function slotTextForExtraction(slot: BoundedSlot, text: string): SlotTextWindow {
  const bound = SLOT_TEXT_BOUNDS[slot];
  const docs = slotDocuments(String(text ?? ""));
  if (docs.length === 1) {
    const whole = String(text ?? "");
    const cut = whole.slice(0, bound);
    return { text: cut, charsTotal: whole.length, charsRead: cut.length, documents: 1 };
  }
  // SHARE THE BOUND: every document gets an equal share; what a short one does not use is shared
  // again among the ones still cut, until nothing is left to hand out.
  const take = docs.map(() => 0);
  let left = bound;
  let open = docs.map((_, i) => i);
  while (left > 0 && open.length) {
    const share = Math.max(1, Math.floor(left / open.length));
    const still: number[] = [];
    for (const i of open) {
      const want = Math.min(share, docs[i].length - take[i], left);
      take[i] += want;
      left -= want;
      if (take[i] < docs[i].length) still.push(i);
    }
    open = still;
  }
  const out = docs.map((d, i) => `${documentLine(i + 1, docs.length)}\n${d.slice(0, take[i])}`).join("\n\n");
  return { text: out, charsTotal: docs.reduce((n, d) => n + d.length, 0), charsRead: take.reduce((n, t) => n + t, 0), documents: docs.length };
}

/** One slot the reader was given only part of. */
export interface DocumentPartlyRead { document: BoundedSlot; charsRead: number; charsTotal: number }

/** The slots whose text was cut for this read: [] when everything supplied was read whole. */
export function documentsPartlyRead(input: { utilityBillText?: string; meterText?: string; structuralLetterText?: string }): DocumentPartlyRead[] {
  const slots: Array<[BoundedSlot, string | undefined]> = [["utility_bill", input.utilityBillText], ["meter_photo", input.meterText], ["structural_letter", input.structuralLetterText]];
  const out: DocumentPartlyRead[] = [];
  for (const [document, text] of slots) {
    if (!text?.trim()) continue;
    const w = slotTextForExtraction(document, text);
    if (w.charsRead < w.charsTotal) out.push({ document, charsRead: w.charsRead, charsTotal: w.charsTotal });
  }
  return out;
}

/** The sentence a person reads. Thousands are written with commas: a bare run of five digits is
 *  scrubbed from review prose as a possible account number (portalSafety.redactDigitRuns). */
export function partlyReadLine(p: DocumentPartlyRead): string {
  const n = (v: number) => Math.max(0, Math.round(v)).toLocaleString("en-US");
  const pct = p.charsTotal > 0 ? Math.floor((p.charsRead / p.charsTotal) * 100) : 0;
  return `The ${SLOT_LABELS[p.document] ?? "document"} was only PARTLY READ: the first ${n(p.charsRead)} of ${n(p.charsTotal)} characters (${pct}%) reached the reader. Check the rest by hand, or check that the file is typed right.`;
}
