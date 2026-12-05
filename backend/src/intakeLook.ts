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
// So a file its name does not type gets ONE cheap look: the photo as it came (the API scales it
// down), or the first page of a text-less PDF drawn small, all of a job's files in one model call,
// answered with one of four words each: a utility bill, the meter's face, a sealed letter, or none.
//
// WHAT THIS MODULE WILL NOT DO:
//   - It never decodes a photo in this process (imageForLook): the native decoder ends the server
//     on a damaged file. A photo whose header plain code cannot read is NOT CHECKED.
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
 *  not cost forty images. Files past the cap (or past the byte budget) are NOT CHECKED, and said so. */
export const MAX_LOOK_FILES = 12;
/** The first page of a text-less PDF is drawn small: a bill, a meter face and a letter are told
 *  apart at a glance. About 1 MP. */
const LOOK_LONG_EDGE = 1024;
const LOOK_PIXELS = 1024 * 1024;
const LOOK_JPEG_QUALITY = 70;
/** A photo goes AS IT CAME, never decoded here (see imageForLook): at most this many bytes each (the
 *  Messages API's per-image limit), at most LOOK_MAX_TOTAL_BYTES for the job's call (base64 adds a
 *  third, and a request must stay well under the API's size limit), at most LOOK_MAX_EDGE pixels on a
 *  side (the API refuses larger). The API scales a large photo down itself before reading it. */
export const LOOK_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const LOOK_MAX_TOTAL_BYTES = 18 * 1024 * 1024;
const LOOK_MAX_EDGE = 8000;
/** The photo formats the look sends, and their media types. HEIC (iPhone), TIFF and GIF are not
 *  taken by the reader: such a file is NOT CHECKED, and said so. */
const LOOK_PHOTO_TYPES: Readonly<Record<string, "image/jpeg" | "image/png" | "image/webp">> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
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

type LookImage = { base64: string; mimeType: "image/jpeg" | "image/png" | "image/webp"; bytes: number } | { why: string };

/**
 * A photo's pixel size, read from its own header bytes in plain code: the JPEG frame header, the
 * PNG IHDR, the WebP VP8/VP8L/VP8X header. null when the header is not there or makes no sense,
 * which is how a damaged or mislabelled file is told before anything tries to open it.
 */
export function photoPixelSize(kind: string, b: Buffer): { width: number; height: number } | null {
  const ok = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
  if (kind === "png") {
    if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.toString("latin1", 12, 16) !== "IHDR") return null;
    return ok(b.readUInt32BE(16), b.readUInt32BE(20));
  }
  if (kind === "webp") {
    if (b.length < 30 || b.toString("latin1", 0, 4) !== "RIFF" || b.toString("latin1", 8, 12) !== "WEBP") return null;
    const chunk = b.toString("latin1", 12, 16);
    if (chunk === "VP8X") return ok(1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3));
    // A lossy frame starts with its start code (9D 01 2A); a lossless one with its signature (2F).
    if (chunk === "VP8 ") return b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a ? ok(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff) : null;
    if (chunk === "VP8L") return b[20] !== 0x2f ? null : ok(1 + (((b[22] & 0x3f) << 8) | b[21]), 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)));
    return null;
  }
  if (kind === "jpeg") {
    if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1];
      if (marker === 0xff) { i += 1; continue; } // fill byte
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; } // no length
      // A frame header (SOF0-3, 5-7, 9-11, 13-15): height then width.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return ok(b.readUInt16BE(i + 7), b.readUInt16BE(i + 5));
      if (marker === 0xd9 || marker === 0xda) return null; // the image data began with no frame header
      const length = b.readUInt16BE(i + 2);
      if (length < 2) return null;
      i += 2 + length;
    }
    return null;
  }
  return null;
}

/**
 * What the look sends for one file. A PHOTO GOES AS IT CAME, NEVER DECODED IN THIS PROCESS: the
 * native image decoder (@napi-rs/canvas loadImage) ends the whole server process, with no error to
 * catch, on a damaged JPEG, a WebP, a TIFF or a HEIC header (measured 2026-12-05 on synthetic
 * files), and a drop is a stranger's file. So the photo's bytes are sent as they came, within the
 * reader's limits, once plain code has read a sane pixel size from its header. A text-less PDF's
 * first page is drawn small by the renderer the scanned-plan-set read already uses at intake.
 */
async function imageForLook(file: LookFile): Promise<LookImage> {
  if (file.kind === "pdf") {
    try {
      const { openPdfForVisionRender } = await import("./pageImages");
      const pdf = await openPdfForVisionRender(new Uint8Array(file.content));
      try {
        const page = await pdf.render(1, { maxLongEdge: LOOK_LONG_EDGE, maxPixels: LOOK_PIXELS, quality: LOOK_JPEG_QUALITY });
        return { base64: page.bytes.toString("base64"), mimeType: "image/jpeg", bytes: page.bytes.length };
      } finally { await pdf.close(); }
    } catch {
      return { why: "its first page could not be drawn for a look" };
    }
  }
  if (!isImageKind(file.kind as SniffedKind)) return { why: "not a photo or a PDF" };
  const mimeType = LOOK_PHOTO_TYPES[file.kind];
  if (!mimeType) return { why: `a ${file.kind.toUpperCase()} photo, a format the look does not take` };
  if (file.content.length > LOOK_MAX_IMAGE_BYTES) return { why: `over ${Math.round(LOOK_MAX_IMAGE_BYTES / 1024 / 1024)} MB, more than the look takes` };
  const size = photoPixelSize(file.kind, file.content);
  if (!size) return { why: "the photo's header could not be read (a damaged or mislabelled file)" };
  if (Math.max(size.width, size.height) > LOOK_MAX_EDGE) return { why: `over ${LOOK_MAX_EDGE.toLocaleString("en-US")} pixels on a side, more than the look takes` };
  return { base64: file.content.toString("base64"), mimeType, bytes: file.content.length };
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
    const prepared: Array<{ at: number; image: { base64: string; mimeType: "image/jpeg" | "image/png" | "image/webp" } }> = [];
    let total = 0;
    for (const [at, file] of files.entries()) {
      if (prepared.length >= MAX_LOOK_FILES) { verdicts[at] = { checked: false, why: `more than ${MAX_LOOK_FILES} unnamed files in one job; this one was not looked at` }; continue; }
      const image = await imageForLook(file);
      if ("why" in image) { verdicts[at] = { checked: false, why: image.why }; continue; }
      if (total + image.bytes > LOOK_MAX_TOTAL_BYTES) { verdicts[at] = { checked: false, why: "the job's unnamed photos are more than one look takes; this one was not looked at" }; continue; }
      total += image.bytes;
      prepared.push({ at, image: { base64: image.base64, mimeType: image.mimeType } });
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
