// THE DROP DOOR'S CONTENT LOOK (#412, owner ruling 2026-12-02: "Yes, look inside").
//
// At the unattended doors an image was typed by its file NAME only: "bill", "statement", "invoice"
// or "account" in the name made it a utility bill, "meter" a meter photo, and anything else stayed a
// plain photo that nothing ever opened. A phone names its pictures IMG_0001.jpg. So intake reported
// "utility bill missing" while the bill was on the project, on 6 of 12 real jobs (and a meter photo
// on 1, a scanned letter on 1), and the same gap was then shown as a QC blocker, a review item, a
// reviewer blocker, a "still needed" line and a next-step reason. The same for a PDF with no text
// layer and no keyword in its name: typed "other", read by nothing.
//
// So a file its name does not type gets ONE cheap look: a small image of it (a photo scaled down;
// the first page of a text-less PDF), all of a job's files in one model call, answered with one of
// four words each: a utility bill, the meter's face, a sealed letter, or none of these.
//
// WHAT THIS MODULE WILL NOT DO:
//   - It never re-types a file a person put in a box, or one its name already typed (the caller
//     only hands over what is still untyped).
//   - It never turns "could not look" into "none of these". No model configured, a format this
//     machine cannot open, a page that may not be drawn, a file past the cap, a failed call, a file
//     the answer skipped: each is a verdict with `checked: false` and its reason, and the caller
//     says "not checked" where it would have said "bill missing".
//   - RULE 2: it reads no value. The request is images and "FILE n:" labels, never a file name or a
//     document's text; the answer is cut down to the four kinds before it gets here
//     (llm.intakeLookKindsFromResponse); nothing of the response is stored or logged, and a failed
//     call logs the error's class only. The account and meter numbers are still read by the one
//     intake read (billVision / the parser), which this look only points at the right files.
import type { IntakeLookKind, LLMProvider } from "../../shared/src/types";
import { isImageKind, type SniffedKind } from "./fileTypes";
import { logger } from "./logger";

/** One call per job, and at most this many files in it: a folder of forty site-survey photos must
 *  not cost forty images. Files past the cap are NOT CHECKED, and said so. */
export const MAX_LOOK_FILES = 12;
/** Small on purpose: a bill, a meter face and a roof are told apart at a glance. About 1 MP. */
const LOOK_LONG_EDGE = 1024;
const LOOK_PIXELS = 1024 * 1024;
const LOOK_JPEG_QUALITY = 70;
/** A PDF with fewer characters of text than this, whitespace aside, has no text layer to speak of
 *  (a scan; a digital-signature line alone does not make it readable). */
export const TEXTLESS_PDF_CHARS = 200;

/** A file to look at: its sniffed kind and its bytes. Never its name. */
export interface LookFile { kind: string; content: Buffer }
/** What the look said of one file, or why it was not looked at. */
export type LookVerdict = { checked: true; shows: IntakeLookKind } | { checked: false; why: string };
/** The look itself: one verdict per file, in the order given. Never throws. */
export type IntakeLook = (files: readonly LookFile[]) => Promise<LookVerdict[]>;

export function isTextlessPdf(kind: string, pdfText: string): boolean {
  return kind === "pdf" && pdfText.replace(/\s/g, "").length < TEXTLESS_PDF_CHARS;
}

type SmallImage = { base64: string; mimeType: "image/jpeg" } | { why: string };

/** A small JPEG of the file: the photo scaled down, or the first page of the PDF. */
async function smallImageOf(file: LookFile): Promise<SmallImage> {
  if (file.kind === "pdf") {
    try {
      const { openPdfForVisionRender } = await import("./pageImages");
      const pdf = await openPdfForVisionRender(new Uint8Array(file.content));
      try {
        const page = await pdf.render(1, { maxLongEdge: LOOK_LONG_EDGE, maxPixels: LOOK_PIXELS, quality: LOOK_JPEG_QUALITY });
        return { base64: page.bytes.toString("base64"), mimeType: "image/jpeg" };
      } finally { await pdf.close(); }
    } catch {
      return { why: "its first page could not be drawn for a look" };
    }
  }
  if (!isImageKind(file.kind as SniffedKind)) return { why: "not a photo or a PDF" };
  try {
    const { createCanvas, loadImage } = await import("@napi-rs/canvas" as string);
    const img = await loadImage(file.content);
    const w = Number(img.width) || 0, h = Number(img.height) || 0;
    if (w < 1 || h < 1) return { why: "the image could not be opened" };
    const scale = Math.min(1, LOOK_LONG_EDGE / Math.max(w, h), Math.sqrt(LOOK_PIXELS / (w * h)));
    const cw = Math.max(1, Math.floor(w * scale)), ch = Math.max(1, Math.floor(h * scale));
    const canvas = createCanvas(cw, ch);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff"; // JPEG has no alpha
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(img, 0, 0, cw, ch);
    return { base64: (canvas.toBuffer("image/jpeg", LOOK_JPEG_QUALITY) as Buffer).toString("base64"), mimeType: "image/jpeg" };
  } catch {
    return { why: "this image format could not be opened for a look" };
  }
}

/** The look as the doors run it: `llm` is the provider (tests pass a fake one, so the real image
 *  preparation and the real verdict mapping run under it). */
export function modelIntakeLook(llm?: LLMProvider): IntakeLook {
  return async (files) => {
    const verdicts: LookVerdict[] = files.map(() => ({ checked: false, why: "not looked at" }));
    if (!files.length) return verdicts;
    let provider: LLMProvider;
    try { provider = llm ?? (await import("./llm")).createLLMProvider(); } catch { return files.map(() => ({ checked: false, why: "no model is configured, so nothing looked inside" })); }
    const type = provider.typeIntakeDocuments?.bind(provider);
    if (!type) return files.map(() => ({ checked: false, why: "no model is configured, so nothing looked inside" }));
    const prepared: Array<{ at: number; image: { base64: string; mimeType: "image/jpeg" } }> = [];
    for (const [at, file] of files.entries()) {
      if (prepared.length >= MAX_LOOK_FILES) { verdicts[at] = { checked: false, why: `more than ${MAX_LOOK_FILES} unnamed files in one job; this one was not looked at` }; continue; }
      const image = await smallImageOf(file);
      if ("why" in image) { verdicts[at] = { checked: false, why: image.why }; continue; }
      prepared.push({ at, image });
    }
    if (!prepared.length) return verdicts;
    let kinds: Array<{ index: number; shows: IntakeLookKind }>;
    try {
      kinds = await type({ images: prepared.map((p) => p.image) });
    } catch (err) {
      // The error's CLASS only: nothing a model or an API said about a customer's document is logged.
      logger.warn("intake-look", "the content look failed; the files stay as their names typed them", { files: prepared.length, error: err instanceof Error ? err.name : "error" });
      for (const p of prepared) verdicts[p.at] = { checked: false, why: "the look could not be made (the model call failed)" };
      return verdicts;
    }
    prepared.forEach((p, n) => {
      const said = (Array.isArray(kinds) ? kinds : []).find((k) => k && k.index === n + 1);
      verdicts[p.at] = said && isLookKind(said.shows) ? { checked: true, shows: said.shows } : { checked: false, why: "the look gave no answer for this file" };
    });
    return verdicts;
  };
}

function isLookKind(v: unknown): v is IntakeLookKind {
  return v === "utility_bill" || v === "meter_photo" || v === "structural_letter" || v === "none";
}
