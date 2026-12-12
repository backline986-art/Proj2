// A REDIRECT LOOP IS PACED, CAPPED AND NOT ASKED AGAIN (#501).
//
// A document fetch followed up to 10 redirects by hand with no per-host gap between hops. A link
// guarded by a login page that redirects back to it made ~22 requests in 15 s, failed with "more
// than 10 redirects", and was not remembered, so the next feature that read the link did it again:
// one vendor host took 88 connections in four bursts of one research run.
//
// Now every hop waits its host's gap (read off the injected sleep seam, not the wall clock), one
// chain asks a host at most REDIRECT_HOPS_PER_HOST times and never asks the same URL twice, and a
// loop backs the LINK (not the host) off for the process, so a second read sends nothing. Asserted
// on the local server's own request log, not on exit codes.
//
// Browser-free, no public network. Run: tsx backend/test/documentFetchRedirectLoop.test.ts
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { DocumentBrowserLauncher } from "../src/documentFetch";

delete process.env.DOCUMENT_FETCH_BROWSER;
process.env.AUTOPILOT_LOG_FILE = "";
process.env.AUTOPILOT_DB_PATH = path.join(os.tmpdir(), "document-fetch-redirect-loop-never-opened.sqlite");

const df = await import("../src/documentFetch");
const { fetchPublicDocument } = df;
const reset = (df as { _resetHostPoliteness?: () => void })._resetHostPoliteness ?? (() => {});
const setPoliteness = (df as { _setDocumentFetchPoliteness?: (s: Record<string, unknown>) => void })._setDocumentFetchPoliteness ?? (() => {});
const HOP_CAP = (df as { REDIRECT_HOPS_PER_HOST?: number }).REDIRECT_HOPS_PER_HOST ?? 3;
type LoopVerdict = { redirectLoop?: true; siteRefused?: true; hostBackedOff?: true };
const verdict = (r: unknown): LoopVerdict => r as LoopVerdict;

let failures = 0;
const check = (label: string, fn: () => void | Promise<void>): Promise<void> =>
  Promise.resolve()
    .then(fn)
    .then(() => { console.log(`  ok   - ${label}`); })
    .catch((err: unknown) => {
      failures++;
      console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`);
    });

// The window must never be needed here: a loop is ours to stop, not a wall to climb.
let launches = 0;
const launcher: DocumentBrowserLauncher = async () => {
  launches++;
  throw new Error("no window should be launched for a redirect loop");
};

const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0x25, 0x45, 0x4f, 0x46]);
let vendorBase = "";
function makeServer(log: string[]): Promise<{ base: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const url = req.url || "/";
    log.push(url);
    if (url === "/ok.pdf") { res.writeHead(200, { "content-type": "application/pdf" }); res.end(Buffer.from(PDF_BYTES)); return; }
    // A link guarded by a login page that sends the client straight back: A -> B -> A -> …
    if (url.startsWith("/apply")) { res.writeHead(302, { location: "/login?next=apply" }); res.end(); return; }
    if (url.startsWith("/login")) { res.writeHead(302, { location: "/apply?id=12" }); res.end(); return; }
    // A loop that never repeats a URL: the counter grows on every hop.
    const counter = /^\/count\?n=(\d+)$/.exec(url);
    if (counter) { res.writeHead(302, { location: `/count?n=${Number(counter[1]) + 1}` }); res.end(); return; }
    // One ordinary same-host hop (a scheme or path move), then the document.
    if (url === "/moved.pdf") { res.writeHead(301, { location: "/ok.pdf" }); res.end(); return; }
    // A vanity link onto the vendor's host.
    if (url === "/go") { res.writeHead(302, { location: `${vendorBase}/ok.pdf` }); res.end(); return; }
    res.writeHead(404, { "content-type": "text/plain" }); res.end("Not Found");
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    resolve({ base, close: () => new Promise<void>((r) => server.close(() => r())) });
  }));
}
const siteLog: string[] = [];
const vendorLog: string[] = [];
const site = await makeServer(siteLog);
const vendor = await makeServer(vendorLog);
vendorBase = vendor.base;
process.env.DOCUMENT_FETCH_ALLOW_ORIGINS = `${site.base},${vendor.base}`;

// The clock stands still and the sleep records: every gap the module asks for is read off `sleeps`.
const sleeps: number[] = [];
let clock = 1_700_000_000_000;
setPoliteness({ sleep: async (ms: number) => { sleeps.push(ms); }, now: () => clock });
const begin = (): void => { reset(); siteLog.length = 0; vendorLog.length = 0; sleeps.length = 0; launches = 0; };

await check("THE BITE: a login loop (A -> B -> A) is asked at most the hop cap, and the gap is waited between hops", async () => {
  begin();
  const r = await fetchPublicDocument(`${site.base}/apply?id=12`, { launcher });
  assert.equal(r.ok, false);
  assert.ok(siteLog.length <= HOP_CAP, `at most ${HOP_CAP} requests to the looping host, got ${siteLog.length}: ${JSON.stringify(siteLog)}`);
  assert.deepEqual(siteLog, ["/apply?id=12", "/login?next=apply"], "A, then B, then the return to A is not sent");
  assert.equal(sleeps.length, siteLog.length - 1, `one gap waited before each hop after the first: ${JSON.stringify(sleeps)}`);
  assert.ok(sleeps.every((ms) => ms >= 10_000), `each hop waits >= 10 s: ${JSON.stringify(sleeps)}`);
  assert.equal(verdict(r).redirectLoop, true, "the result says it was a redirect loop");
  assert.match(r.reason, /could not read: redirect loop/i);
  assert.equal(verdict(r).siteRefused, undefined, "a loop is not the site refusing us");
  assert.equal(launches, 0, "no window is opened for a loop");
});

await check("a second read of the same looping link sends nothing and says why", async () => {
  // Same process, same hour: the record from the check above stands (no reset).
  siteLog.length = 0; sleeps.length = 0;
  const r = await fetchPublicDocument(`${site.base}/apply?id=12`, { launcher });
  assert.equal(r.ok, false);
  assert.deepEqual(siteLog, [], "zero requests on the second read");
  assert.equal(verdict(r).redirectLoop, true);
  assert.match(r.reason, /redirect loop/i);
  assert.equal(r.status, 0, "status 0: nothing was sent");
});

await check("the looping link's host is NOT backed off: a different document on it is still read, after the gap", async () => {
  siteLog.length = 0; sleeps.length = 0;
  const r = await fetchPublicDocument(`${site.base}/ok.pdf`, { launcher });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(siteLog, ["/ok.pdf"]);
  assert.ok(sleeps.length === 1 && sleeps[0] >= 10_000, `the host's gap is still waited: ${JSON.stringify(sleeps)}`);
});

await check("a loop that never repeats a URL stops at the per-host hop cap", async () => {
  begin();
  const r = await fetchPublicDocument(`${site.base}/count?n=1`, { launcher });
  assert.equal(r.ok, false);
  assert.equal(siteLog.length, HOP_CAP, `exactly ${HOP_CAP} requests, got ${JSON.stringify(siteLog)}`);
  assert.equal(verdict(r).redirectLoop, true);
  assert.match(r.reason, new RegExp(`more than ${HOP_CAP} requests`));
  const again = await fetchPublicDocument(`${site.base}/count?n=1`, { launcher });
  assert.equal(siteLog.length, HOP_CAP, "the second read sends nothing");
  assert.equal(verdict(again).redirectLoop, true);
});

await check("must exclude: one ordinary same-host redirect still resolves (after the gap)", async () => {
  begin();
  const r = await fetchPublicDocument(`${site.base}/moved.pdf`, { launcher });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.finalUrl, `${site.base}/ok.pdf`);
  assert.deepEqual(siteLog, ["/moved.pdf", "/ok.pdf"]);
  assert.ok(sleeps.length === 1 && sleeps[0] >= 10_000, `the hop onto the same host waits the gap: ${JSON.stringify(sleeps)}`);
  assert.equal(verdict(r).redirectLoop, undefined);
});

await check("must exclude: a vanity host redirecting onto the vendor's host resolves without a wait", async () => {
  begin();
  const r = await fetchPublicDocument(`${site.base}/go`, { launcher });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.finalUrl, `${vendor.base}/ok.pdf`);
  assert.deepEqual(siteLog, ["/go"]);
  assert.deepEqual(vendorLog, ["/ok.pdf"]);
  assert.deepEqual(sleeps, [], "a first request to the vendor's host waits for nothing");
});

await check("the vendor host's gap clock moved with the hop: the next request to it waits", async () => {
  // No reset: the vanity hop above landed on the vendor a moment ago (the clock stands still).
  sleeps.length = 0;
  const r = await fetchPublicDocument(`${vendor.base}/ok.pdf`, { launcher });
  assert.equal(r.ok, true, r.reason);
  assert.ok(sleeps.length === 1 && sleeps[0] >= 10_000, `the vendor's gap is waited after a hop onto it: ${JSON.stringify(sleeps)}`);
});

await site.close();
await vendor.close();
if (failures > 0) {
  console.error(`documentFetchRedirectLoop: ${failures} check(s) failed`);
  process.exit(1);
}
console.log("documentFetchRedirectLoop: all checks passed");
