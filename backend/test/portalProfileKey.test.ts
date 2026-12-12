// ONE BROWSER PROFILE PER PORTAL DOOR: THE KEY, THE NAME, THE DOORS THAT CLOSE (#375).
//
// backend/src/portalProfileDir.ts maps (client, scope, portal URL) to
// <profiles>/<clientId>/<AHJ|utility|status-read>/<portal key>. The key is the host, or the host +
// tenant on a shared vendor instance — decided only by portalChannel's predicates.
//
// Fixtures (every host synthetic, except the shared-instance shapes isPathTenantedHost must
// recognize; every tenant code invented):
//   (a) a self-hosted permit portal on its own host; a hosted interconnection platform where each
//       tenant is its own subdomain.
//   (b) a shared instance naming its tenant in the first path segment (an ACA host), and one naming
//       it in a query parameter (a BS&A host).
//
//   P3  a shared instance: two tenants -> two directories; one tenant by two deep URLs -> one. A plain
//       host: two deep URLs (paths, a ?project= query) -> one.
//   E3  a plain host is never split by a path segment or a tenant-NAMED parameter (agency, uid, client).
//   AGREE the key equals draftSubmitGate.draftTenantKey over the whole fixture table.
//   P9  an ordinary host with no "www.": the reopen and status-read paths are today's exactly
//       (pinned against a copy of today's formula); a "www." host and a tenant URL move — and the
//       first open of the moved directory reports its predecessor (not silent), copying nothing.
//   E9  no directory name carries whitespace, a path separator, "..", or a character Windows forbids.
//   E1  every directory sits under <profiles>/<clientId>/; two clients never share one.
//   E6  a URL that is not an http(s) page keeps today's path.
//   P4  accountSiteOf(undefined, dir) equals accountSiteOf(url) for every fixture URL (the tenant
//       suffix is never read as part of the host).
//   P6  the "done" doors' requests: mark-submitted -> that project, the track's scope; recipe finish
//       -> exactly the recipe's portal directory. server.ts call sites pinned.
//   E7  portalProfileDir.ts names no vendor or agency host and carries no tenant regex.
//
// KILL TESTS (each turns this file red; see the PR):
//   key = host only                         -> P3 fails
//   key = portalTenantKey for every host    -> E3 fails
//
//   npx tsx backend/test/portalProfileKey.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  legacyPortalProfileDir, openPortalProfileDir, portalProfileDir, portalProfileDirName, portalProfileKey, stageProfileScope,
} from "../src/portalProfileDir";
import { markSubmittedCloseRule, recipeFinishCloseRule } from "../src/reviewBrowserClose";
import { draftTenantKey } from "../../portal-bot/src/draftSubmitGate";
import { accountSiteOf } from "../../portal-bot/src/accountLease";

let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const BASE = path.join(os.tmpdir(), "profiles-375-fixture");
const CLIENT = "client-alder";

// (a)
const PERMIT_A = "https://permits.cityofalder.example/apply";
const PERMIT_A_DEEP = "https://permits.cityofalder.example/Building/Search?project=4471";
const PERMIT_A_TENANTISH = "https://permits.cityofalder.example/portal/apply?agency=alder&uid=17&client=9";
const PERMIT_WWW = "https://www.cityofbirch.example/permits/apply";
const PLATFORM_T1 = "https://alderpower.interconnect.example/Account/Login";
const PLATFORM_T2 = "https://birchenergy.interconnect.example/Account/Login";
// (b) shared instance, tenant in the first path segment (invented tenant codes)
const ACA_T1 = "https://aca-prod.accela.com/ALDERTWP/Default.aspx";
const ACA_T1_DEEP = "https://aca-prod.accela.com/ALDERTWP/Cap/CapHome.aspx?module=Building&TabName=Building";
const ACA_T2 = "https://aca-prod.accela.com/BIRCHVLG/Default.aspx";
// (b) shared instance, tenant in a query parameter (invented ids)
const BSA_T1 = "https://www.bsaonline.com/?uid=90001";
const BSA_T1_DEEP = "https://www.bsaonline.com/SiteSearch/SiteSearchResults?uid=90001&SearchCategory=Address";
const BSA_T2 = "https://bsaonline.com/?uid=90002";

const ALL = [PERMIT_A, PERMIT_A_DEEP, PERMIT_A_TENANTISH, PERMIT_WWW, PLATFORM_T1, PLATFORM_T2, ACA_T1, ACA_T1_DEEP, ACA_T2, BSA_T1, BSA_T1_DEEP, BSA_T2];
const dirOf = (url: string, scope: "AHJ" | "utility" | "status-read" = "AHJ", client: string | null = CLIENT) => portalProfileDir(BASE, client, scope, url);

check("P3 a shared instance: two tenants get two directories; one tenant by two deep URLs gets one (path-segment and query shapes)", () => {
  assert.notEqual(dirOf(ACA_T1), dirOf(ACA_T2), "two path tenants share a profile");
  assert.equal(dirOf(ACA_T1), dirOf(ACA_T1_DEEP), "one path tenant split by page path / non-tenant query");
  assert.notEqual(dirOf(BSA_T1), dirOf(BSA_T2), "two query tenants share a profile");
  assert.equal(dirOf(BSA_T1), dirOf(BSA_T1_DEEP), "one query tenant split by page path / non-tenant query");
  assert.ok(path.basename(dirOf(ACA_T1)).startsWith("aca-prod.accela.com~"), path.basename(dirOf(ACA_T1)));
  assert.ok(path.basename(dirOf(BSA_T1)).startsWith("bsaonline.com~"), path.basename(dirOf(BSA_T1)));
});

check("P3 a plain host: two deep URLs (another path, a ?project= query) get one directory; two platform tenants on their own subdomains get two", () => {
  assert.equal(dirOf(PERMIT_A), dirOf(PERMIT_A_DEEP));
  assert.equal(path.basename(dirOf(PERMIT_A)), "permits.cityofalder.example");
  assert.notEqual(dirOf(PLATFORM_T1, "utility"), dirOf(PLATFORM_T2, "utility"));
});

check("E3 a plain host is never split by a path segment or a parameter portalTenantKey treats as a tenant (agency, uid, client)", () => {
  assert.equal(dirOf(PERMIT_A_TENANTISH), dirOf(PERMIT_A));
  assert.equal(portalProfileKey(PERMIT_A_TENANTISH), "permits.cityofalder.example");
});

check("AGREE the profile key equals draftSubmitGate.draftTenantKey over the whole fixture table", () => {
  for (const u of ALL) assert.equal(portalProfileKey(u), draftTenantKey(u), u);
});

check("P9 an ordinary host with no www: the reopen and status-read paths are today's exactly (copy of today's formula)", () => {
  // TODAY'S FORMULA, copied (repository.ts portalProfileDir before #375).
  const today = (base: string, clientId: string | null, portalType: string, portalUrl?: string): string => {
    let host = "";
    try { host = portalUrl ? new URL(portalUrl).hostname.toLowerCase().replace(/[^a-z0-9.-]+/g, "_") : ""; } catch { host = ""; }
    const parts = clientId ? [base, clientId, portalType] : [base, portalType];
    if (host) parts.push(host);
    return path.join(...parts);
  };
  for (const u of [PERMIT_A, PERMIT_A_DEEP, PLATFORM_T1, PLATFORM_T2]) {
    for (const scope of ["AHJ", "utility", "status-read"] as const) {
      assert.equal(dirOf(u, scope), today(BASE, CLIENT, scope, u), `${scope} ${u}`);
      assert.equal(dirOf(u, scope, null), today(BASE, null, scope, u), `clientless ${scope} ${u}`);
    }
  }
  assert.equal(legacyPortalProfileDir(BASE, CLIENT, "AHJ", PERMIT_A), today(BASE, CLIENT, "AHJ", PERMIT_A));
});

check("P9 where the path moves (a www. host, a shared-instance tenant) the first open reports the predecessor and copies nothing; a second open reports nothing", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "profile-375-"));
  try {
    for (const u of [PERMIT_WWW, ACA_T1, BSA_T1]) {
      const oldDir = legacyPortalProfileDir(root, CLIENT, "AHJ", u);
      const newDir = portalProfileDir(root, CLIENT, "AHJ", u);
      assert.notEqual(newDir, oldDir, `expected ${u} to move`);
      fs.mkdirSync(path.join(oldDir, "Default"), { recursive: true });
      fs.writeFileSync(path.join(oldDir, "Default", "Cookies"), "old-session");
      const first = openPortalProfileDir(newDir, [oldDir]);
      assert.deepEqual(first, { created: true, predecessor: path.resolve(oldDir) }, u);
      assert.deepEqual(fs.readdirSync(newDir), [], "something was copied into the new directory");
      assert.equal(fs.readFileSync(path.join(oldDir, "Default", "Cookies"), "utf8"), "old-session");
      assert.deepEqual(openPortalProfileDir(newDir, [oldDir]), { created: false, predecessor: null }, "a second open noticed again");
    }
    // A parent of the directory is never a predecessor (it holds no session).
    const nested = portalProfileDir(root, "client-x", "utility", PLATFORM_T1);
    fs.mkdirSync(path.dirname(nested), { recursive: true });
    assert.deepEqual(openPortalProfileDir(nested, [path.dirname(nested)]), { created: true, predecessor: null });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

check("E9 no directory name carries whitespace, a path separator, '..' or a character Windows forbids; one segment under <client>/<scope>/", () => {
  const odd = [...ALL, "https://aca-prod.accela.com/Alder Twp/Default.aspx", "https://www.bsaonline.com/?uid=..%2F..%2Fx", "https://aca-prod.accela.com/..%5C..%5Cx/"];
  for (const u of odd) {
    const name = portalProfileDirName(portalProfileKey(u));
    assert.ok(name, `no name for ${u}`);
    assert.doesNotMatch(name, /[\s/\\:?*<>|"]/, `${u} -> ${name}`);
    assert.ok(!name.includes(".."), `${u} -> ${name}`);
    assert.ok(name.length <= 160, `${u} -> ${name.length}`);
    assert.equal(path.dirname(dirOf(u)), path.join(BASE, CLIENT, "AHJ"), u);
  }
});

check("E1 every directory sits under <profiles>/<clientId>/; two clients on one host + tenant never share one", () => {
  for (const u of ALL) {
    assert.ok(dirOf(u).startsWith(path.join(BASE, CLIENT) + path.sep), u);
    assert.notEqual(dirOf(u, "AHJ", CLIENT), dirOf(u, "AHJ", "client-birch"), u);
  }
});

check("E6 a URL that is not an http(s) page keeps today's path; stage scope: NEM utility, permit AHJ, trackless the recipe's", () => {
  assert.equal(portalProfileDir(BASE, CLIENT, "AHJ", ""), path.join(BASE, CLIENT, "AHJ"));
  assert.equal(portalProfileDir(BASE, CLIENT, "AHJ", "not a url"), path.join(BASE, CLIENT, "AHJ"));
  assert.equal(stageProfileScope("nem", "ahj"), "utility");
  assert.equal(stageProfileScope("building", "utility"), "AHJ");
  assert.equal(stageProfileScope("electrical", null), "AHJ");
  assert.equal(stageProfileScope(null, "utility"), "utility");
  assert.equal(stageProfileScope(null, "ahj"), "AHJ");
  assert.equal(stageProfileScope(null, null), "AHJ");
});

check("P4 accountSiteOf(undefined, dir) equals accountSiteOf(url) for every fixture URL — the tenant suffix is never part of the host", () => {
  for (const u of ALL) {
    const site = accountSiteOf(u);
    assert.ok(site, `no site for ${u}`);
    assert.equal(accountSiteOf(undefined, dirOf(u)), site, `${u} -> ${dirOf(u)}`);
  }
});

check("P6 the done doors' requests: mark-submitted names the project and the track's scope; recipe finish exactly the recipe's portal directory", () => {
  assert.deepEqual(markSubmittedCloseRule(BASE, CLIENT, "proj-1", "nem"), { kind: "project", clientRoot: path.join(BASE, CLIENT), scope: "utility", projectId: "proj-1" });
  assert.deepEqual(markSubmittedCloseRule(BASE, CLIENT, "proj-1", "electrical"), { kind: "project", clientRoot: path.join(BASE, CLIENT), scope: "ahj", projectId: "proj-1" });
  assert.deepEqual(recipeFinishCloseRule(BASE, CLIENT, { scopeType: "ahj", portalUrl: ACA_T1_DEEP }), { kind: "portal", dirs: [dirOf(ACA_T1)] });
  assert.deepEqual(recipeFinishCloseRule(BASE, CLIENT, { scopeType: "utility", portalUrl: PLATFORM_T1 }), { kind: "portal", dirs: [dirOf(PLATFORM_T1, "utility")] });
  assert.deepEqual(recipeFinishCloseRule(BASE, CLIENT, { scopeType: "ahj", portalUrl: "" }), { kind: "portal", dirs: [] }, "no URL closes nothing");
});

check("P6 server.ts call sites pass the project and the track (mark submitted) and the recipe (finish) — and nothing calls the old per-scope close", () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), "backend/src/server.ts"), "utf8");
  assert.match(src, /closeReviewBrowsers\(detail\.project\.clientId, \(base, client\) => markSubmittedCloseRule\(base, client, detail\.project\.id, type\)\)/);
  assert.match(src, /closeReviewBrowsers\(clientId, \(base, client\) => recipeFinishCloseRule\(base, client, recipe\)\)/);
  assert.equal((src.match(/closeReviewBrowsers\(/g) ?? []).length, 3, "a new closeReviewBrowsers call site: pin what it passes");
  assert.doesNotMatch(src, /closeStagingBrowsersForTrack|closeStagingBrowsersUnder/);
});

check("E7 portalProfileDir.ts names no vendor or agency host and carries no tenant regex — only portalChannel's predicates", () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), "backend/src/portalProfileDir.ts"), "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(src, /accela|powerclerk|bsaonline|citizenserve|mygov|permiteyes|mapsonline|iworq|tylerhost|opengov/i);
  assert.doesNotMatch(src, /installationid|agencycode|site_id|\buid\b/i);
  assert.match(src, /import \{ isPathTenantedHost, portalHostOf, portalTenantKey \} from "\.\/portalChannel"/);
});

if (failures > 0) {
  console.error(`\n${failures} portal profile key test(s) FAILED.`);
  process.exit(1);
}
console.log("\nAll portal profile key tests passed.");
process.exit(0);
