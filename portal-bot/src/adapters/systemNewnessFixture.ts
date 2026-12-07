// #379 — the loopback pages both new-vs-existing DOM smokes drive (systemNewnessLearn /
// systemNewnessReplay): a utility-form select and a permit-portal fieldset radio group, each with a
// Next that submits the form to /review, so what reached the portal is read from the server's log.
// Synthetic wording only.
import http from "node:http";
import { chromium, type Browser, type Page } from "playwright";
import type { RecipeStep } from "../../../shared/src/types";

export const P1_OPTIONS = ["New system", "Change to an existing system"];
export const P2_OPTIONS = ["New installation", "Addition to existing system"];
export const P6_OPTIONS = ["New system", "Addition to existing system", "Addition of storage only to an existing system"];
/** #379 review: two options speak NEW (the place differs, not the system) and one speaks EXISTING. */
export const SITE_OPTIONS = ["This is a new generating system at an existing site.", "This is a new generating system at a new construction site.", "This is an addition to an existing generating system."];
export const RADIO_QUESTION = "Is this a new installation or an addition to an existing system?";

const SELECT_PAGE = (options: string[]) => `<!doctype html><html><body>
  <h2>Interconnection Application</h2>
  <form action="/review" method="get">
    <label for="apptype">Application Type</label>
    <select id="apptype" name="apptype"><option value="">-- Select --</option>${options.map((o) => `<option>${o}</option>`).join("")}</select>
    <label><input type="checkbox" id="terms" name="terms"> I agree to the terms and conditions</label>
    <button type="submit" id="next">Next</button>
  </form>
</body></html>`;
const RADIO_PAGE = (order: Array<["newInst" | "addExist", string]>) => `<!doctype html><html><body>
  <h2>Project Information</h2>
  <form action="/review" method="get">
    <fieldset><legend>${RADIO_QUESTION}</legend>
      ${order.map(([id, text]) => `<label><input type="radio" name="installType" id="${id}" value="${id}"> ${text}</label>`).join("\n      ")}
    </fieldset>
    <button type="submit" id="next">Next</button>
  </form>
</body></html>`;
const PAGES: Record<string, string> = {
  "/p1": SELECT_PAGE(P1_OPTIONS),
  "/p6": SELECT_PAGE(P6_OPTIONS),
  "/p9": SELECT_PAGE(SITE_OPTIONS),
  // The same control worded so the job's own words are no substring of the right option: only the
  // mapping (an option that SPEAKS the side) can find it — a contains-match cannot.
  "/p1b": SELECT_PAGE(["Modify an existing solar system", "Install a new solar system"]),
  "/p2": RADIO_PAGE([["newInst", P2_OPTIONS[0]], ["addExist", P2_OPTIONS[1]]]),
  "/p2r": RADIO_PAGE([["addExist", P2_OPTIONS[1]], ["newInst", P2_OPTIONS[0]]]),
  // One fillable control on the review page: the replay's after-advance wait for interactive controls
  // ends at once instead of running out its budget on every replay.
  "/review": "<!doctype html><html><body><h1>Review your application</h1><p>Please review before submitting.</p><label for=\"notes\">Notes to reviewer</label><input id=\"notes\" name=\"notes\"><button id=\"submit\">Submit Application</button></body></html>",
};

/** The steps a learn records on these pages (systemNewnessLearn asserts the learn records exactly these
 *  answers, keys and options; systemNewnessReplay replays them): the select and the radio bound to the
 *  key with the options seen, no value; the terms box a literal check. */
export const LEARNED_SELECT: RecipeStep = { action: "select", phase: "fill", selector: { label: "Application Type", fallbacks: [{ css: "#apptype" }] }, note: "Application Type", field: "newOrExistingSystem", options: [...P1_OPTIONS] } as RecipeStep;
export const LEARNED_TERMS: RecipeStep = { action: "check", phase: "fill", selector: { label: "I agree to the terms and conditions", fallbacks: [{ css: "#terms" }] }, note: "I agree to the terms and conditions" } as RecipeStep;
export const LEARNED_RADIO: RecipeStep = { action: "check", phase: "fill", selector: { label: "New installation", fallbacks: [{ css: "#newInst" }] }, note: "New installation",
  fingerprint: { id: "newInst", name: "installType", section: RADIO_QUESTION }, options: [...P2_OPTIONS], field: "newOrExistingSystem" } as RecipeStep;

export interface NewnessFixture {
  base: string;
  hits: string[];
  reviewHits(): string[];
  newPage(path: string): Promise<Page>;
  close(): Promise<void>;
}

export async function startNewnessFixture(): Promise<NewnessFixture> {
  const hits: string[] = [];
  const server = http.createServer((q, r) => {
    const url = String(q.url || "/");
    hits.push(url);
    r.writeHead(200, { "Content-Type": "text/html" });
    r.end(PAGES[url.split("?")[0]] ?? "<p>not found</p>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const browser: Browser = await chromium.launch();
  return {
    base,
    hits,
    reviewHits: () => hits.filter((h) => h.startsWith("/review")),
    newPage: async (p: string) => {
      const ctx = await browser.newContext();
      // The esbuild keepNames shim openPortal injects in production.
      await ctx.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
      const page = await ctx.newPage();
      await page.goto(`${base}${p}`);
      return page;
    },
    close: async () => { await browser.close(); server.close(); },
  };
}
