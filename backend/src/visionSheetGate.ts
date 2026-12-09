// MAY THIS SHEET GO TO A VISION MODEL AS A PICTURE? (#622, rule 2) — the one per-sheet answer.
//
// The sheet mask (#293/#612) paints a project's account / meter / utility id wherever the sheet's
// TEXT LAYER prints it. Pixels nothing reads are out of its reach. Two sheets are therefore refused,
// at every door that turns a plan sheet into an image for a model (the reviewer's vision checks, the
// roof-plan read, the standalone review's AI pass, the title-block-only listing read, the module
// datasheet read, the spec-page index):
//   1. NO USABLE TEXT LAYER (outlinedTextPages.hasUsableTextLayer, under 40 letters and digits): a
//      scan, or a picture with a short title. Nothing can say what it prints. Refused on every job.
//   2. MOSTLY PICTURE (scannedPlanSet.imageOnlyPages: little body text beside the title block and a
//      large raster) on a job whose text prints an account / meter / utility-id label of a kind the
//      project has SAVED NO VALUE of (projectSecrets.printedKindsNotSaved). The text's own copy of the
//      id is masked (it is a known value), but the plan has just said the number exists and nobody
//      checked it, and a picture of the one-line or the meter can carry it again where no text layer
//      places it. A job that saved a value of the kind is untouched by this arm (its sheets go as they
//      did before #622 part B); so is a job whose text prints no such label at all.
// What this does not cover, named: a text-rich sheet with a raster inset, and an id drawn ONLY in
// pixels on a job whose text never labels one (no text says it exists). OCR masking is #696 part 2.
// If the raster cannot be counted, every page with little body text counts as mostly picture on such
// a job (fails closed).
import type { AppDb } from "./db";
import type { PrintedSecretKind } from "./projectSecrets";
import { printedKindsNotSaved, printedSecretKindsInWords, projectStoredTexts } from "./projectSecrets";
import { DESIGN_NOTE_SOURCES } from "../../shared/src/exportLimiting";
import { hasUsableTextLayer } from "./outlinedTextPages";
import { bodyCharsPerPage, imageOnlyPages, MIN_BODY_CHARS, rasterPixelsPerPage } from "./scannedPlanSet";

/** Why a sheet with no usable text layer is not sent (the words staff read). */
export const TEXTLESS_PAGE_WHY = "the page has no usable text layer (under 40 letters and digits), so Keelix cannot find, or paint over, a meter or account number printed on it";

/** Why a mostly-picture sheet is not sent on a job that saved no value of a kind its plan prints. */
export function pictureSheetWhy(kinds: readonly PrintedSecretKind[]): string {
  return `the page is mostly a picture and the plan prints ${printedSecretKindsInWords(kinds)} that is not saved on the project, so a copy drawn in the picture could not be found or painted over; save it on the project and run this again, or check the sheet yourself`;
}

export interface VisionSheetGate {
  /** Why page `page` (1-based) must not be sent as a picture, or null when it may go (masked). */
  why(page: number): string | null;
}

/** The answer for one plan set. `pageTexts` is every page's text (the body-text test reads the title
 *  block the pages share); `unsavedKinds` is projectSecrets.printedKindsNotSaved over the job's texts;
 *  `pdf` the bytes or a path (read only when that arm applies). */
export async function visionSheetGate(
  pdf: Uint8Array | string | null,
  pageTexts: readonly string[],
  unsavedKinds: readonly PrintedSecretKind[],
): Promise<VisionSheetGate> {
  const pictured = new Set<number>();
  if (unsavedKinds.length) {
    const texts = pageTexts.map((t) => String(t ?? ""));
    const body = bodyCharsPerPage(texts);
    let raster: number[] | null = null;
    try {
      if (pdf) {
        const bytes = typeof pdf === "string" ? new Uint8Array((await import("node:fs")).readFileSync(pdf)) : pdf;
        raster = await rasterPixelsPerPage(bytes);
      }
    } catch {
      raster = null;
    }
    // The repo's one image-only test; unknown raster: every low-body page counts (fails closed).
    if (raster) for (const p of imageOnlyPages(texts, raster)) pictured.add(p);
    else body.forEach((chars, i) => { if (chars < MIN_BODY_CHARS) pictured.add(i + 1); });
  }
  const pictureWhy = pictured.size ? pictureSheetWhy(unsavedKinds) : "";
  return {
    why(page: number): string | null {
      if (!hasUsableTextLayer(pageTexts[page - 1])) return TEXTLESS_PAGE_WHY;
      if (pictured.has(page)) return pictureWhy;
      return null;
    },
  };
}

const ALL_KINDS: readonly PrintedSecretKind[] = ["meter", "account", "utility-id"];

/** The gate for a stored project's plan pages: the kinds read from the project's row, its stored
 *  texts (every document, corrections) and the narratives intake wrote, beside `pageTexts`. A row or
 *  table that cannot be read counts every kind as unsaved (fails closed). */
export async function visionSheetGateForProject(db: AppDb, projectId: string, pdf: Uint8Array | string | null, pageTexts: readonly string[]): Promise<VisionSheetGate> {
  let kinds: readonly PrintedSecretKind[] = ALL_KINDS;
  try {
    const row = db.get<{ account_number: string; meter_number: string; parser_json: string; project_address: string; zip: string }>(
      "SELECT account_number, meter_number, parser_json, project_address, zip FROM projects WHERE id = ?", [projectId]);
    if (row) {
      const parserSnapshot = row.parser_json ? JSON.parse(row.parser_json) as Record<string, unknown> : {};
      const project = { accountNumber: row.account_number, meterNumber: row.meter_number, parserSnapshot, projectAddress: row.project_address, zip: row.zip };
      kinds = printedKindsNotSaved([...projectStoredTexts(db, projectId), ...DESIGN_NOTE_SOURCES.map((key) => parserSnapshot[key]), ...pageTexts], project);
    }
  } catch {
    kinds = ALL_KINDS;
  }
  return visionSheetGate(pdf, pageTexts, kinds);
}
