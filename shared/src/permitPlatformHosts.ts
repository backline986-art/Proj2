// ── Permit-platform host knowledge (the OTHER direction of rule 5) ──────────────────────
// ONE list: backend/src/portalChannel.ts (isPermitPlatformUrl) reads it from here (moved for #279
// round 3, G, so the automatic information-page pass — shared/src/infoPageAutoPass.ts, condition 6 —
// asks the same question in shared code).
//
// Rule 5 is two-way: a permit track never launches a utility portal, AND a NEM track never
// launches an AHJ permit portal. The second half had no predicate at all — the NEM chain took
// the first URL any AHJ-keyed KB row offered, so a Coos Bay project's NEM stage could resolve
// aca-oregon.accela.com. These are the permit-software VENDORS' own domains (a city's own .gov
// domain is deliberately NOT here: municipal utilities file interconnections on .gov hosts too).
export const PERMIT_PLATFORM_HOSTS: ReadonlyArray<string> = [
  "accela.com",            // Accela Citizen Access (aca-oregon, aca-prod/<agency>, …)
  "tylerhost.net",         // Tyler EnerGov CSS (<city>-energovweb.tylerhost.net)
  "iworq.net",             // iWorQ (<city>.portal.iworq.net)
  "opengov.com",           // OpenGov / ViewPoint (<city>.portal.opengov.com)
  "viewpointcloud.com",
  "smartgovcommunity.com", // SmartGov
  "citizenserve.com",
  "mygovernmentonline.org", // MyGovernmentOnline (TX/LA/…) — one host, many jurisdictions
  "avolvecloud.com",       // ProjectDox
  "communitycore.com",
  "bsaonline.com",
  "permittrax.com",
  "cloudpermit.com",
  "permiteyes.us",
  "civicgov4.com",
  "govoutreach.com",
  "mapsonline.net",        // PeopleGIS Simplicity
  "aspgov.com",
  "gosolarapp.org",        // SolarAPP+ — an AHJ permit, never an interconnection
  "etrakit.net",
  "mygov.us",              // MyGov (public.mygov.us/<city_st>/) — TX / OK small cities
  "geocivix.com",          // Geocivix (<county>.geocivix.com) — Santa Fe County NM and others
  // Vendors' marketing / hosting domains the lookup's portal door listed on its own (lookup-close-5
  // MF2: two lists for one question — a page on a vendor's domain never vouches for a tenant).
  "tylertech.com",         // Tyler Technologies (EnerGov's vendor)
  "tylerportico.com",      // Tyler Portico (Tyler's hosted citizen services)
  "govwelltech.com",       // GovWell
  "cityview.com",          // CityView (Harris)
  "clariti.com",           // Clariti
  // The listed platforms' MARKETING domains (lookup-close-7 R3) — on the one list so the door asks
  // isVendorRootOrMarketing of them; see VENDOR_MARKETING_DOMAINS.
  "iworq.com", "bsasoftware.com", "centralsquare.com", "peoplegis.com", "avolvesoftware.com", "fullcircletech.com",
];

/** Is this HOST (no scheme; "www." ignored) a permit-software vendor's platform host? */
export function isPermitPlatformHost(host: string | null | undefined): boolean {
  const h = String(host ?? "").trim().toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  if (!h) return false;
  return PERMIT_PLATFORM_HOSTS.some((p) => h === p || h.endsWith(`.${p}`));
}
