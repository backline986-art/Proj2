// A DAMAGED SIGNATURE IMAGE NEVER TAKES THE SERVER DOWN (#629).
//
// The native decoder (@napi-rs/canvas loadImage) ends the whole process with a segmentation
// fault on some damaged files (a JPEG, WebP, TIFF or HEIC header followed by junk, measured
// 2026-12-05). trimSignatureMargins used to call it in the server process on a stored,
// person-uploaded signature. It now reads the header in plain code first and decodes in a
// child process. Everything here runs IN THIS PROCESS, so a crash fails the suite.
//
//   MUST PASS    — a valid PNG and a valid JPEG signature are still cropped to their ink.
//   MUST EXCLUDE — a damaged JPEG, WebP, TIFF or HEIC signature comes back as its original
//                  bytes and the process is alive; and no file under backend/src calls the
//                  native decoder outside the one allowed place.
//
//   npx tsx backend/test/signatureTrimSafety.test.ts
import "./_isolate";
import { REPO } from "./_isolate";
import fs from "node:fs";
import path from "node:path";

async function main(): Promise<void> {
  const { trimSignatureMargins, signatureImageKind } = await import("../src/signatureTrim");
  const { createCanvas } = await import("@napi-rs/canvas");

  let failures = 0;
  const check = (name: string, ok: boolean, detail = ""): void => {
    if (!ok) { failures++; console.error(`  FAIL - ${name}${detail ? ` — ${detail}` : ""}`); }
    else console.log(`  ok   - ${name}`);
  };

  // A made-up signature: ink in the middle of a mostly blank canvas.
  const drawSignature = (background: string | null): ReturnType<typeof createCanvas> => {
    const c = createCanvas(400, 120);
    const ctx = c.getContext("2d");
    if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, 400, 120); }
    ctx.strokeStyle = "#111111";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(150, 70); ctx.lineTo(200, 40); ctx.lineTo(250, 75);
    ctx.stroke();
    return c;
  };

  // MUST PASS: a valid PNG is cropped to its ink.
  const png = new Uint8Array(drawSignature(null).toBuffer("image/png"));
  const pngOut = await trimSignatureMargins(png, "image/png");
  const pngShape = signatureImageKind(pngOut.bytes);
  check("MUST PASS: a valid PNG signature is cropped to its ink",
    pngOut.mime === "image/png" && pngOut.bytes !== png && !!pngShape && pngShape.width < 400 && pngShape.height < 120,
    JSON.stringify(pngShape));

  // MUST PASS: a valid JPEG on white is cropped too (and comes back as PNG).
  const jpeg = new Uint8Array(drawSignature("#ffffff").toBuffer("image/jpeg"));
  check("(setup) the plain-code header read accepts a real JPEG", signatureImageKind(jpeg)?.kind === "jpeg");
  const jpegOut = await trimSignatureMargins(jpeg, "image/jpeg");
  const jpegShape = signatureImageKind(jpegOut.bytes);
  check("MUST PASS: a valid JPEG signature is cropped to its ink",
    jpegOut.mime === "image/png" && jpegShape?.kind === "png" && jpegShape.width < 400 && jpegShape.height < 120,
    JSON.stringify(jpegShape));

  // MUST EXCLUDE: the measured crash shapes, each a real header followed by junk.
  const junk = Buffer.alloc(4096);
  for (let i = 0; i < junk.length; i++) junk[i] = (i * 2654435761) >>> 24;
  const damaged: Array<[string, Buffer, string]> = [
    ["JPEG", Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from("JFIF\0"), junk]), "image/jpeg"],
    ["WebP", Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x00, 0x10, 0x00, 0x00]), Buffer.from("WEBPVP8 "), junk]), "image/webp"],
    ["TIFF", Buffer.concat([Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]), junk]), "image/tiff"],
    ["HEIC", Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftypheic"), junk]), "image/heic"],
  ];
  for (const [name, bytes, mime] of damaged) {
    const raw = new Uint8Array(bytes);
    const out = await trimSignatureMargins(raw, mime);
    check(`MUST EXCLUDE: a damaged ${name} signature comes back as its original bytes`,
      out.bytes === raw && out.mime === mime, `${out.mime} ${out.bytes.length} bytes`);
  }

  // A JPEG whose STRUCTURE reads but whose compressed data is junk passes the header read, so
  // it is decoded — in the child. Whatever the decoder does with it, this process lives.
  const scanAt = Buffer.from(jpeg).indexOf(Buffer.from([0xff, 0xda]));
  const scanLen = (jpeg[scanAt + 2] << 8) | jpeg[scanAt + 3];
  const corrupt = Buffer.from(jpeg);
  for (let i = scanAt + 2 + scanLen; i < corrupt.length - 2; i++) corrupt[i] = junk[i % junk.length];
  check("(setup) a JPEG with a junk scan still passes the plain-code header read",
    signatureImageKind(new Uint8Array(corrupt))?.kind === "jpeg");
  const corruptOut = await trimSignatureMargins(new Uint8Array(corrupt), "image/jpeg");
  check("MUST EXCLUDE: a JPEG with junk compressed data is decoded outside this process, which lives",
    corruptOut.mime === "image/jpeg" || signatureImageKind(corruptOut.bytes)?.kind === "png",
    corruptOut.mime);

  check("MUST EXCLUDE: a truncated PNG never reaches the decoder (no IEND)",
    signatureImageKind(png.subarray(0, png.length - 20)) === null);

  // GUARD: every native-decoder call under backend/src, against an allow-list with its reason.
  const ALLOWED: Record<string, string> = {
    "signatureTrim.ts": "inside CHILD_PROGRAM only: runs in a child process, so a decoder crash ends the child, not the server",
  };
  const src = path.join(REPO, "backend", "src");
  const files: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|js|mjs|cjs)$/.test(e.name)) files.push(p);
    }
  };
  walk(src);
  const DECODER = /\bloadImage\s*[(,}]/;
  const offenders = files.filter((f) => DECODER.test(fs.readFileSync(f, "utf8")) && !ALLOWED[path.relative(src, f)]);
  check("GUARD: no file under backend/src calls the native image decoder outside the allow-list",
    offenders.length === 0, offenders.map((f) => path.relative(REPO, f)).join(", "));
  const trimSrc = fs.readFileSync(path.join(src, "signatureTrim.ts"), "utf8");
  const childStart = trimSrc.indexOf("const CHILD_PROGRAM = `");
  const childEnd = trimSrc.indexOf("`;", childStart);
  const outside = trimSrc.slice(0, childStart) + trimSrc.slice(childEnd);
  check("GUARD: in signatureTrim.ts the decoder is called only inside the child's program",
    childStart > 0 && DECODER.test(trimSrc.slice(childStart, childEnd)) && !DECODER.test(outside));

  if (failures) { console.error(`signatureTrimSafety: ${failures} check(s) failed`); process.exit(1); }
  console.log("signatureTrimSafety: all checks passed");
}

main().catch((err) => { console.error(err); process.exit(1); });
