// WHAT A DROPPED FILE IS, FROM ITS OWN PAGES (#414).
//
// The unattended doors (email intake, the bulk job-folder drop) typed a PDF by its file NAME and by
// one phrase of its text. Both failed on real drops (backtest 2026-12-02, 19 plan sets; counts only):
//   - a plan set named "…Stamped_Plans.pdf" matched the letter pattern (/stamp|calc|…/) and went to
//     the structural-letter slot, where its text is bounded at 12,000 characters;
//   - a plan set whose cover prints "METER NUMBER" scored as a utility bill (classifyDoc: one phrase,
//     +3) BEFORE the "PDF with the most text is the plan set" rule ran: 7 of 19, whatever its name.
// Either way the whole plan read was lost and nothing said so: no split, no page classification, no
// image-page read, and "plan set missing" raised over a plan set that was on the project.
//
// So the plan set is recognised FIRST, by what its pages are, and no name or phrase overrides it.
// A drawing set says what it is on every sheet: a title block with a sheet number, a sheet name the
// splitter files by, a sheet index on the cover. A letter, a calculation package, a bill, a
// datasheet or a permit form carries none of those across three pages, however many pages it has.
// The words are the splitter's own (docSplitter): one reader of "is this page a plan sheet".
import { indexSpecSheets, isIndexOrNotesPage, labelledSheetNumber, scorePage } from "./docSplitter";

/** How many pages must be plan sheets by their own title block. Three: a letter that cites one
 *  sheet ("see PV-3") or reprints one detail is not a drawing set. */
const PLAN_SHEET_PAGES = 3;
/** With a sheet index on the cover, two sheets beside it are enough (a four-page set: cover, site
 *  plan, one-line, labels). An index names at least this many sheet numbers. */
const PLAN_SHEET_PAGES_WITH_INDEX = 2;
const INDEX_SHEETS = 3;

export interface PlanSetEvidence {
  /** Pages that are plan sheets by their own words: a labelled sheet number, or a sheet name the
   *  splitter files the page by. */
  sheetPages: number;
  /** A cover with a sheet index that lists the set's sheets. */
  indexed: boolean;
  /** A sheet the splitter files as the electrical diagram, and one it files as the site plan, each
   *  by its own title-block name. */
  diagram: boolean;
  sitePlan: boolean;
  isPlanSet: boolean;
}

/**
 * IS THIS PDF A PLAN SET? `pages` is each page's text (batchImport.extractPdfTextAndPages).
 *
 * TITLE-BLOCKED SHEETS ALONE ARE NOT ENOUGH (measured on real files, 2026-12-05, counts only): a
 * design vendor's three-sheet structural calculations and a packet of data sheets cut out of a set
 * carry a sheet number on every page too, and neither is the plan set. What only a plan set holds is
 * its CORE: a cover whose sheet index lists the set, or both an electrical diagram and a site plan
 * among its sheets. Never page count alone: a 40-page calculation package is not a plan set. A PDF
 * with no text layer has no evidence either way and is not one here: the door's own rule for that
 * (the largest unplaced PDF) is unchanged.
 */
export function planSetEvidence(pages: readonly string[]): PlanSetEvidence {
  let sheetPages = 0;
  let indexed = false;
  let diagram = false;
  let sitePlan = false;
  for (const text of pages) {
    if (!text.trim()) continue;
    if (isIndexOrNotesPage(text)) {
      if (indexSpecSheets([text]).listed.size >= INDEX_SHEETS) indexed = true;
      // The index page is a plan sheet too when its own title block numbers it.
      if (labelledSheetNumber(text)) sheetPages += 1;
      continue;
    }
    const scored = scorePage(text);
    if (scored.byPattern && scored.docTypes.includes("sld")) diagram = true;
    if (scored.byPattern && scored.docTypes.includes("site_plan")) sitePlan = true;
    if (labelledSheetNumber(text) || scored.byPattern) sheetPages += 1;
  }
  const isPlanSet = indexed ? sheetPages >= PLAN_SHEET_PAGES_WITH_INDEX : diagram && sitePlan && sheetPages >= PLAN_SHEET_PAGES;
  return { sheetPages, indexed, diagram, sitePlan, isPlanSet };
}
