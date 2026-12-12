// CROP A STORED SIGNATURE TO ITS INK, WITHOUT LETTING ITS BYTES TAKE THE SERVER DOWN (#629).
//
// A signature image is a file a person uploaded. The native image decoder (@napi-rs/canvas
// `loadImage`) ends the whole node process on some damaged files: a segmentation fault (exit
// 139) that no `try` can catch. Measured 2026-12-05 on a JPEG, WebP, TIFF and HEIC header each
// followed by junk bytes. A damaged signature would then kill the server while a form is filled.
//
// So the decode never runs in the server process. Two gates, both of which fall back to the
// ORIGINAL bytes (a form with a slightly small signature beats a form with none):
//   1. A plain-code structural read of the header: only a PNG whose chunks walk to IEND, or a
//      JPEG whose segments walk to a frame header and a scan, is decoded at all.
//   2. The decode and crop run in a short-lived child process. If the decoder crashes, only the
//      child dies; a timeout bounds a hang.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

export type SignatureImageKind = "png" | "jpeg";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** The same cap the in-process crop had: nothing larger is decoded. */
const MAX_PIXELS = 8_000_000;
const CHILD_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

const u32 = (b: Uint8Array, i: number): number => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const u16 = (b: Uint8Array, i: number): number => (b[i] << 8) | b[i + 1];

function pngShape(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 8 + 25 + 12) return null;
  for (let i = 0; i < 8; i++) if (b[i] !== PNG_SIGNATURE[i]) return null;
  let at = 8;
  let width = 0, height = 0, sawData = false, first = true;
  while (at + 12 <= b.length) {
    const len = u32(b, at);
    const type = String.fromCharCode(b[at + 4], b[at + 5], b[at + 6], b[at + 7]);
    if (!/^[A-Za-z]{4}$/.test(type) || at + 12 + len > b.length) return null;
    if (first) {
      if (type !== "IHDR" || len !== 13) return null;
      width = u32(b, at + 8);
      height = u32(b, at + 12);
      first = false;
    }
    if (type === "IDAT") sawData = true;
    if (type === "IEND") return sawData && width > 0 && height > 0 ? { width, height } : null;
    at += 12 + len;
  }
  return null;                                                    // never reached IEND
}

function jpegShape(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let at = 2;
  let width = 0, height = 0;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null;                              // every segment starts with a marker
    const marker = b[at + 1];
    if (marker === 0xff) { at += 1; continue; }                   // fill byte
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) return null;
    const len = u16(b, at + 2);
    if (len < 2 || at + 2 + len > b.length) return null;
    // SOF0..SOF15, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (len < 8) return null;
      height = u16(b, at + 5);
      width = u16(b, at + 7);
    }
    if (marker === 0xda) {                                        // start of scan: header is done
      if (!width || !height) return null;
      return b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9 ? { width, height } : null;
    }
    at += 2 + len;
  }
  return null;
}

/**
 * What kind of image these bytes are, read in plain code and never by a decoder. Only a PNG or a
 * JPEG whose structure reads end to end qualifies; anything else (WebP, TIFF, HEIC, a damaged
 * file, a header followed by junk) is null and is never decoded.
 */
export function signatureImageKind(bytes: Uint8Array): { kind: SignatureImageKind; width: number; height: number } | null {
  const png = pngShape(bytes);
  if (png) return { kind: "png", ...png };
  const jpeg = jpegShape(bytes);
  if (jpeg) return { kind: "jpeg", ...jpeg };
  return null;
}

// The child's whole program. Plain JavaScript (run by node itself, no tsx), given the decoder's
// resolved file URL so it does not depend on the server's working directory. It reads the image
// from stdin and writes the cropped PNG to stdout, or nothing when there is nothing to crop.
// This program is the one place in backend/src allowed to decode an image natively
// (signatureTrimSafety.test lists every decoder call and fails on a new one).
const CHILD_PROGRAM = `
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const { createCanvas, loadImage } = await import(process.argv[1]);
const img = await loadImage(Buffer.concat(chunks));
const w = img.width, h = img.height;
if (!w || !h || w * h > ${MAX_PIXELS}) process.exit(0);
const probe = createCanvas(w, h);
const pctx = probe.getContext("2d");
pctx.drawImage(img, 0, 0);
const data = pctx.getImageData(0, 0, w, h).data;
let minX = w, minY = h, maxX = -1, maxY = -1;
for (let y = 0; y < h; y++) {
  for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    // Ink is opaque AND dark. Alpha alone would keep a white-filled background;
    // darkness alone would keep a transparent-but-dark antialias halo.
    if (data[i + 3] <= 24 || (data[i] + data[i + 1] + data[i + 2]) / 3 >= 200) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
}
if (maxX < 0 || maxY < 0) process.exit(0);
const pad = 2;
const sx = Math.max(0, minX - pad), sy = Math.max(0, minY - pad);
const sw = Math.min(w - sx, maxX - minX + 1 + pad * 2);
const sh = Math.min(h - sy, maxY - minY + 1 + pad * 2);
if (sw <= 0 || sh <= 0 || (sw === w && sh === h)) process.exit(0);
const out = createCanvas(sw, sh);
out.getContext("2d").drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
// Always PNG out: the crop preserves transparency, which a JPEG round-trip would fill.
process.stdout.write(out.toBuffer("image/png"));
`;

function decoderUrl(): string | null {
  try {
    return pathToFileURL(createRequire(import.meta.url).resolve("@napi-rs/canvas")).href;
  } catch {
    return null;
  }
}

/** Run the crop in a child process. Resolves to the cropped PNG, or null for "use the original". */
function cropInChild(bytes: Uint8Array): Promise<Uint8Array | null> {
  const url = decoderUrl();
  if (!url) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: Uint8Array | null): void => { if (!settled) { settled = true; resolve(v); } };
    let child;
    try {
      child = spawn(process.execPath, ["--input-type=module", "-e", CHILD_PROGRAM, url], {
        stdio: ["pipe", "pipe", "ignore"],
        timeout: CHILD_TIMEOUT_MS,
        killSignal: "SIGKILL",
      });
    } catch {
      done(null);
      return;
    }
    const out: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_OUTPUT_BYTES) { child.kill("SIGKILL"); done(null); return; }
      out.push(c);
    });
    child.on("error", () => done(null));
    child.on("close", (code) => {
      if (code !== 0 || size === 0) { done(null); return; }
      const png = new Uint8Array(Buffer.concat(out));
      done(pngShape(png) ? png : null);
    });
    child.stdin.on("error", () => { /* a child that died early closes its stdin; 'close' answers */ });
    child.stdin.end(Buffer.from(bytes));
  });
}

/**
 * Crop a signature image to its ink, so the placement box is spent on signature rather than on
 * the blank border around it. Best-effort: anything that is not a readable PNG or JPEG, any
 * decoder failure or crash, and any image with nothing to crop return the original bytes.
 */
export async function trimSignatureMargins(bytes: Uint8Array, mime: string): Promise<{ bytes: Uint8Array; mime: string }> {
  const shape = signatureImageKind(bytes);
  if (!shape || shape.width * shape.height > MAX_PIXELS) return { bytes, mime };
  const cropped = await cropInChild(bytes);
  return cropped ? { bytes: cropped, mime: "image/png" } : { bytes, mime };
}
