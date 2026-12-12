// THE CALLER'S RULE GOES INTO THE WINDOW (PR #308 full review, item 4), in a real Chromium.
//
// The lookup opens the one-window rung only on the authority's own official pages (allowBrowserOn).
// Chromium follows a page's own redirects, so the rule must be asked inside the window too: a walled
// official page that sends the window to a vendor sign-in page — by a browser-only 302, by
// location.replace, or by a meta refresh — is NOT a read of the authority's page. The read fails,
// says a person must check the page, and the vendor host is never sent the request.
//
// Two stubs on 127.0.0.1 (both let through by DOCUMENT_FETCH_ALLOW_ORIGINS): an "official" one,
// which walls the plain rung (403, Akamai shape) and answers the window, and a "vendor" one, which
// counts every request. allowBrowserOn says yes to the official origin only.
//
// Run: tsx backend/test/documentFetchAllowOnWindow.dom.smoke.ts
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "document-fetch-allow-on-window-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "smoke.sqlite");
process.env.LOG_LEVEL = "error";
delete process.env.DOCUMENT_FETCH;
delete process.env.DOCUMENT_FETCH_BROWSER;

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) { failures++; console.error(`FAIL - ${name}${detail ? ` — ${detail}` : ""}`); }
  else console.log(`ok   - ${name}`);
};

const vendorHits: string[] = [];
const vendorStub = http.createServer((req, res) => {
  vendorHits.push(String(req.url || ""));
  if (/\.pdf$/.test(String(req.url))) { res.writeHead(200, { "content-type": "application/pdf" }); res.end("%PDF-1.4 vendor bytes"); return; }
  res.writeHead(200, { "content-type": "text/html" });
  res.end("<html><body><h1>Vendor sign in</h1><form><input type=password></form></body></html>");
});
await new Promise<void>((r) => vendorStub.listen(0, "127.0.0.1", () => r()));
const VENDOR = `http://127.0.0.1:${(vendorStub.address() as AddressInfo).port}`;

const officialStub = http.createServer((req, res) => {
  const fromWindow = /HeadlessChrome/.test(String(req.headers["user-agent"] || ""));
  const url = String(req.url || "");
  if (url === "/") { res.writeHead(200, { "content-type": "text/html" }); res.end("<html><body>home</body></html>"); return; }
  if (url === "/favicon.ico") { res.writeHead(404); res.end(); return; }
  if (!fromWindow) { res.writeHead(403, { "content-type": "text/html", server: "AkamaiGHost" }); res.end(""); return; }
  const html = (body: string) => { res.writeHead(200, { "content-type": "text/html" }); res.end(`<html><head>${body.startsWith("<meta") ? body : ""}</head><body>${body.startsWith("<meta") ? "Permit services: moving" : body}</body></html>`); };
  if (url === "/walled-302") { res.writeHead(302, { location: `${VENDOR}/signin-302` }); res.end(); return; }
  if (url === "/walled-replace") return html(`Permit services<script>location.replace(${JSON.stringify(`${VENDOR}/signin-replace`)});</script>`);
  if (url === "/walled-meta") return html(`<meta http-equiv="refresh" content="0; url=${VENDOR}/signin-meta">`);
  if (url === "/walled-iframe") return html(`<h1>Permit services</h1><p>Submit plans online.</p><iframe src="${VENDOR}/map-embed"></iframe>`);
  if (url === "/walled-page") return html("<h1>Permit services</h1><p>Submit plans online.</p>");
  if (url === "/walled-doc.pdf") { res.writeHead(302, { location: `${VENDOR}/elsewhere.pdf` }); res.end(); return; }
  res.writeHead(404); res.end();
});
await new Promise<void>((r) => officialStub.listen(0, "127.0.0.1", () => r()));
const OFFICIAL = `http://127.0.0.1:${(officialStub.address() as AddressInfo).port}`;
process.env.DOCUMENT_FETCH_ALLOW_ORIGINS = `${OFFICIAL},${VENDOR}`;

const { fetchPublicDocument, chromiumDocumentLauncher, _resetHostPoliteness, _setDocumentFetchPoliteness } = await import("../src/documentFetch");
_setDocumentFetchPoliteness({ minGapMs: 0 });
const launcher = chromiumDocumentLauncher(true);
const allowBrowserOn = (u: string) => { try { return new URL(u).origin === OFFICIAL; } catch { return false; } };
const opts = { launcher, browserTimeoutMs: 30_000, allowBrowserOn };

async function offPage(label: string, p: string, vendorPath: string, render = true) {
  _resetHostPoliteness();
  vendorHits.length = 0;
  const got = await fetchPublicDocument(`${OFFICIAL}${p}`, { ...opts, render });
  check(`${label}: not a read`, !got.ok && got.via === "browser" && /a person must check this page/.test(got.reason), got.reason);
  check(`${label}: the vendor's text is not returned`, !/Vendor sign in|vendor bytes/.test(String(got.text ?? "")));
  check(`${label}: the vendor host was never sent ${vendorPath}`, !vendorHits.includes(vendorPath), vendorHits.join(","));
  check(`${label}: not stamped as the site refusing us`, !got.siteRefused && !got.refusedHost);
}

try {
  await offPage("browser-only 302 to a vendor sign-in", "/walled-302", "/signin-302");
  await offPage("location.replace to a vendor sign-in", "/walled-replace", "/signin-replace");
  await offPage("meta refresh to a vendor sign-in", "/walled-meta", "/signin-meta");
  await offPage("in-page document fetch 302 to another host", "/walled-doc.pdf", "/elsewhere.pdf", false);
  {
    _resetHostPoliteness();
    const got = await fetchPublicDocument(`${OFFICIAL}/walled-iframe`, { ...opts, render: true });
    check("an embedded frame from another host does not cost the page its read", got.ok && /Submit plans online/.test(String(got.text)), got.reason);
  }
  {
    _resetHostPoliteness();
    const got = await fetchPublicDocument(`${OFFICIAL}/walled-page`, { ...opts, render: true });
    check("control: the walled official page is read through the window", got.ok && got.via === "browser" && /Submit plans online/.test(String(got.text)), got.reason);
  }
} catch (err) {
  failures++;
  console.error(`FAIL - smoke threw: ${err instanceof Error ? err.stack || err.message : String(err)}`);
} finally {
  officialStub.close();
  vendorStub.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

if (failures) { console.error(`\n${failures} check(s) failed.`); process.exit(1); }
console.log("\ndocumentFetchAllowOnWindow: all checks passed.");
process.exit(0);
