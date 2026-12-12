// ONE BROWSER PROFILE PER PORTAL DOOR (#375).
//
// A run's logged-in browser session lives in a profile directory, and everything that protects a
// window a person is using is keyed on that directory: the profile queue (portal-bot browser.ts),
// the open-window map and the prior-window rule (portal-bot index.ts), the review marker
// (reviewSession.ts). The stage used `<profiles>/<client>/<portal_profiles type>`, and nothing
// writes portal_profiles, so every replay a client staged ran in `<client>/mock`: a window left
// open for a person on one portal made a run on an unrelated portal, of the same client, wait 15
// minutes and then fail with "a window is still open on this portal".
//
// So ONE function maps (client, scope, portal URL) to a directory:
//
//     <profiles>/<clientId>/<AHJ | utility | status-read>/<portal key>
//
// The portal key is the host (portalHostOf: lower-cased, "www." dropped). On a shared vendor
// instance — one host serving many agencies — it is the host plus the tenant. "Shared instance"
// and "tenant" are decided ONLY by portalChannel's existing predicates (isPathTenantedHost /
// portalTenantKey / portalHostOf; rule 5: one predicate, no host list here). It is the same
// composition draftSubmitGate.draftTenantKey uses (a test pins that they agree); that gate is not
// imported or edited here.
//
// portalTenantKey is NEVER asked of a plain host: there it returns `host/<first segment>?<params>`,
// which would split one portal into a profile per page path, or per `agency=` style parameter.
//
// THE NAME. One path segment (so the review-marker walk, two levels under the client, still reaches
// it), lower-case, no whitespace, no path separator, no `..`, nothing Windows forbids. A plain host
// is the host exactly — the same name the correction reopen and the status read already used for an
// ordinary host — so their paths do not move. A tenant key is `<host>~<tenant slug>-<hash>`: the
// host first so a person reads it in a listing and accountLease recovers it (split at "~", which a
// sanitized host never contains); the hash of the full key keeps two tenants apart even when the
// slug sanitizes to the same text.
//
// MIGRATION, NEVER A COPY. A new directory is created empty. A session in an older directory
// (the per-client `<client>/mock`, or a `www.` host's old reopen directory) is never copied, moved,
// adopted or deleted: copying would carry other portals' cookies — on a hosted platform a
// domain-wide session cookie, on a shared instance another tenant's session — into this profile,
// which is the contamination per-portal profiles exist to remove. The cost is one fresh sign-in per
// client per portal; the caller says so (an audit row, and the run's message on a stage).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isPathTenantedHost, portalHostOf, portalTenantKey } from "./portalChannel";

/** The directory directly under the client that holds a door's per-portal profiles. A NEM stage is
 *  `utility`, a permit stage `AHJ`; a status read has its own, so it never shares a profile with a
 *  window a person uses (#517). */
export type PortalProfileScope = "AHJ" | "utility" | "status-read";

/** Joins the host and the tenant in a directory name. Never produced by sanitizing a host. */
export const PROFILE_TENANT_SEPARATOR = "~";

const HOST_CAP = 100;
const SLUG_CAP = 40;

/** What makes two portal URLs the SAME profile: the host, or on a shared instance the host + tenant.
 *  "" when the URL is not an http(s) page. */
export function portalProfileKey(url: string | null | undefined): string {
  const host = portalHostOf(url);
  if (!host) return "";
  return isPathTenantedHost(host) ? portalTenantKey(url) : host;
}

function shortHash(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 8);
}

function sanitizeHost(host: string): string {
  return host.toLowerCase().replace(/[^a-z0-9.-]+/g, "_").replace(/\.{2,}/g, ".").replace(/^\.+|\.+$/g, "");
}

/** The one-segment directory name for a portal key ("" for ""). */
export function portalProfileDirName(key: string): string {
  const raw = String(key ?? "").toLowerCase();
  if (!raw) return "";
  const cut = raw.search(/[/?]/);
  const hostPart = cut < 0 ? raw : raw.slice(0, cut);
  const rest = cut < 0 ? "" : raw.slice(cut);
  let host = sanitizeHost(hostPart) || "portal";
  // A plain host keeps its exact name (the paths reopen and status read already use) unless it had
  // to be shortened, and then a hash keeps two long hosts apart.
  if (host.length > HOST_CAP) host = `${host.slice(0, HOST_CAP - 9)}-${shortHash(hostPart)}`;
  if (cut < 0) return host;
  const slug = rest.replace(/[^a-z0-9.-]+/g, "-").replace(/\.{2,}/g, ".").replace(/^[-.]+|[-.]+$/g, "").slice(0, SLUG_CAP).replace(/[-.]+$/g, "");
  return `${host}${PROFILE_TENANT_SEPARATOR}${slug || "root"}-${shortHash(raw)}`;
}

/** The host a profile directory name is for (the part before the tenant suffix). */
export function hostOfProfileDirName(name: string): string {
  const base = String(name ?? "").toLowerCase();
  const i = base.indexOf(PROFILE_TENANT_SEPARATOR);
  return i < 0 ? base : base.slice(0, i);
}

/** The formula the correction reopen and the status read used before #375 (host only, "www." kept).
 *  Kept for the run that has no http(s) portal URL (its path does not move) and as the predecessor a
 *  migration notices; never used to pick a new directory for a portal URL. */
export function legacyPortalProfileDir(profileBase: string, clientId: string | null, portalType: string, portalUrl?: string): string {
  let host = "";
  try { host = portalUrl ? new URL(portalUrl).hostname.toLowerCase().replace(/[^a-z0-9.-]+/g, "_") : ""; }
  catch { host = ""; }
  const parts = clientId ? [profileBase, clientId, portalType] : [profileBase, portalType];
  if (host) parts.push(host);
  return path.join(...parts);
}

/**
 * THE browser profile directory for a run on a portal: `<profiles>/<clientId>/<scope>/<portal key>`
 * (clientless: `<profiles>/<scope>/<portal key>`). A URL that is not an http(s) page keeps the old
 * path exactly.
 */
export function portalProfileDir(profileBase: string, clientId: string | null, scope: PortalProfileScope, portalUrl?: string | null): string {
  const name = portalProfileDirName(portalProfileKey(portalUrl));
  if (!name) return legacyPortalProfileDir(profileBase, clientId, scope, portalUrl ?? undefined);
  return clientId ? path.join(profileBase, clientId, scope, name) : path.join(profileBase, scope, name);
}

/** A stage's scope: the track decides (NEM is the utility's, every permit track the AHJ's); a
 *  trackless stage takes the driving recipe's scope, `AHJ` when there is none. */
export function stageProfileScope(track: string | null | undefined, recipeScopeType?: string | null): "AHJ" | "utility" {
  if (track) return track === "nem" ? "utility" : "AHJ";
  return recipeScopeType === "utility" ? "utility" : "AHJ";
}

/**
 * Open a door's profile directory for a run. When it does not exist yet it is created EMPTY, and the
 * first older directory (from `predecessors`) that still exists is returned so the caller can say
 * the portal signs in again once. Nothing is copied from, moved out of, or removed from any other
 * directory; an existing directory (one a correction reopen already made for the same client, scope
 * and portal) is used as it is.
 */
export function openPortalProfileDir(dir: string, predecessors: Array<string | null | undefined> = []): { created: boolean; predecessor: string | null } {
  if (!dir) return { created: false, predecessor: null };
  if (fs.existsSync(dir)) return { created: false, predecessor: null };
  fs.mkdirSync(dir, { recursive: true });
  const target = path.resolve(dir);
  const predecessor = predecessors
    .filter((p): p is string => typeof p === "string" && p.length > 0)
    .map((p) => path.resolve(p))
    // Never the directory itself, and never one of its own parents (`<client>/utility` exists as
    // soon as any utility profile does — it holds no session).
    .find((p) => p !== target && !target.startsWith(p + path.sep) && fs.existsSync(p)) ?? null;
  return { created: true, predecessor };
}

/** The sentence a run's message carries when its portal got a fresh profile. */
export const PROFILE_REKEYED_NOTE = " This portal now has its own browser profile, so it signs in again once (a portal that asks for a code pauses once for a person).";
