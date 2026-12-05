// ===========================================================================
// THE UTILITY'S OWN INTERCONNECTION RULES, CHECKED ON THE REVIEW.
//
// Common utility rejections (owner's list, 2026-12-03) that no check caught: "interconnection method
// not accepted (meter collar, taps)", "AC disconnect location / distance from meter", "meter base or
// service upgrade required (ringless…)", "transformer upgrade required", "working clearance / equipment
// location", "meter or site photos missing" and "homeowner email verification pending". Each is a fact
// about what ONE utility accepts, so each is DATA on that utility's requirement record (kinds in
// UTILITY_INTERCONNECTION_RULE_KEYS, with a `limit` or `accepted` value the quote must state), read
// here by kind. No utility, state or city is named in code (keep it universal).
//
// SEVERITY (owner ruling #510, Helm's #637 bar): a plan that does what the utility's rule refuses is a
// BLOCKER only when the rule may block (requirementMayBlock: a person's or an official item, or a seeded
// row quoting its named source in words that name it); otherwise a warning. Whether that blocker HOLDS
// is the check policy's (#510 S2: the item's tier, R6), decided in applyPolicyLive. A rule the plan does not let
// us measure is a callout that names the rule, never a hold. A transformer study, the meter clearance and
// the email verification are information about the utility's process, never a defect: callouts or
// warnings only.
//
// Reads the job's fields and the package's own words; no model call, nothing logged (rule 2 untouched).
// ===========================================================================
import type { CodeReference, ProjectRecord, ReviewerFinding, UtilityApplicationRequirement, UtilityRequirementList } from "../../shared/src/types";
import { placardWordingsOf, requirementHoldNote, requirementMayBlock } from "./utilityRequirements";
import { sourceHostOf } from "../../shared/src/officialSource";
import { interconnectionKind } from "./pvOutputOcpd";

const str = (v: unknown): string => (v == null ? "" : String(v).trim());

/** A meter collar / meter socket adapter named by the interconnection or the package. */
const METER_COLLAR = /\bmeter\s+(?:collar|socket\s+adapter|adapter)s?\b|\bcollar\s+adapters?\b/i;
const RINGLESS = /\bringless\b/i;
/** A distance the package states between the AC / utility disconnect and the meter, in feet. */
const DISTANCE_NEAR_DISCONNECT = /disconnect[^.\n]{0,80}?\b(?:within|max(?:imum)?(?:\s+of)?|at|approx(?:imately)?\.?)?\s*(\d{1,3}(?:\.\d+)?)\s*(?:'|ft\b|feet\b|foot\b)[^.\n]{0,40}?\bmeter\b|\bmeter\b[^.\n]{0,40}?\b(\d{1,3}(?:\.\d+)?)\s*(?:'|ft\b|feet\b|foot\b)[^.\n]{0,60}?disconnect/i;
const SITE_PHOTO_DOC_TYPES = new Set(["site_photo", "roof_photo", "photo"]);
const SITE_PHOTO_WORDS = /\bsite\s+photos?\b|\bphotos?\s+of\s+the\s+(?:site|install(?:ation)?|equipment|array|system)\b|\bequipment\s+photos?\b/i;

/** Letters and digits only, upper-cased, single-spaced: how placard wording is compared. */
const normalizeWords = (s: string): string => ` ${str(s).toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim()} `;
/** A placard material a utility's sentence names, and the same on the package's sheets. */
const MATERIAL_IN_QUOTE = /\b(?:engraved|phenolic|metal(?:lic)?|embossed|aluminum|stainless(?:\s+steel)?|riveted|plastic)\b/i;
const MATERIAL_WORD = String.raw`(?:ENGRAV(?:ED|ING)|PHENOLIC|METAL(?:LIC)?|EMBOSS(?:ED)?|ALUMINUM|STAINLESS|RIVET(?:ED)?|PLASTIC)`;
const LABEL_WORD = String.raw`(?:LABEL(?:S|ED|ING)?|PLACARDS?|SIGN(?:S|AGE)?|TAGS?|PLAQUES?)`;
/** A placard material said of a label: the material word within a few words of a label word. */
const MATERIAL_BY_LABEL = new RegExp(String.raw`\b${MATERIAL_WORD}\b[^.;]{0,60}?\b${LABEL_WORD}\b|\b${LABEL_WORD}\b[^.;]{0,60}?\b${MATERIAL_WORD}\b`, "i");
/** A label sheet with readable label text. */
const LABEL_PAGE = /\b(?:LABELS?|PLACARDS?|SIGNAGE)\b/i;
const LABEL_TEXT = /\b(?:WARNING|CAUTION|DANGER)\b/i;

/** The distance in feet the package states between the disconnect and the meter, or null. */
export function statedDisconnectDistanceFt(text: string): number | null {
  const m = str(text).match(DISTANCE_NEAR_DISCONNECT);
  if (!m) return null;
  const n = Number(m[1] ?? m[2]);
  return Number.isFinite(n) ? n : null;
}

function reference(u: string, item: UtilityApplicationRequirement): CodeReference[] {
  if (!item.quote) return [];
  const status = item.tier === "verified"
    ? `Recorded by ${item.verifiedBy || "a person"}`
    : item.tier === "official"
      ? `From ${sourceHostOf(item.sourceUrl) || "the utility's official page"} (official source)`
      : "Seeded from the utility's page; verify locally";
  return [{
    code: item.sourceName || u,
    section: "",
    title: `${u} interconnection rule`,
    adoptionScope: status,
    sourceUrl: item.sourceUrl,
    note: `"${item.quote}"${item.fetchedAt ? ` (read ${item.fetchedAt.slice(0, 10)})` : ""}`,
  }];
}

function make(
  id: string,
  severity: ReviewerFinding["severity"],
  title: string,
  message: string,
  action: string,
  refs: CodeReference[],
  evidenceNeeded: string[] = [],
): ReviewerFinding {
  return {
    id, severity, category: "utility_nem", title, message,
    cityFeedback: message, designTeamAction: action, evidenceNeeded, codeReferences: refs, installerCallout: true,
  };
}

/** The finding's weight when the plan does what the rule refuses: a blocker only on a rule that may block. */
function refusedWeight(item: UtilityApplicationRequirement): ReviewerFinding["severity"] {
  // #510 S2: the RULE stays at requirementMayBlock; the item's tier is the check policy's (its row,
  // policyFacts.checklistTier below), so a seeded quoted rule is lowered THROUGH applyPolicyLive: it keeps
  // policyFrom/policy, the approver ticks it, and a tier drop after Approve stops the run (design 2b).
  return requirementMayBlock(item) ? "blocker" : "warning";
}

/** The findings refusedWeight weighs: what the item's tier means is stated for the check policy. */
const REFUSED_IDS = new Set([
  "reviewer.utility.meter-collar-not-accepted", "reviewer.utility.line-side-tap-not-accepted", "reviewer.utility.ringless-meter-base",
  "reviewer.utility.disconnect-too-far-from-meter", "reviewer.utility.site-photos",
]);
function statePolicyFacts(f: ReviewerFinding, item: UtilityApplicationRequirement): void {
  if (!REFUSED_IDS.has(f.id)) return;
  f.policyFacts = {
    outcome: f.id === "reviewer.utility.site-photos" ? "absent" : "violated",
    readings: [{ reader: "text", agrees: true }],
    checklistTier: item.tier === "verified" || item.tier === "official" ? item.tier : "seeded",
    requirementMayBlock: requirementMayBlock(item),
  };
}
function uncitedNote(item: UtilityApplicationRequirement): string {
  return requirementHoldNote(item, "rule");
}

/**
 * The reviewer's findings from the job's utility's interconnection rules (and its site-photo item).
 * `packageText` = the plan set's text and the document texts; `uploadedDocTypes` = the job's document
 * types.
 */
export function interconnectionRuleFindings(
  project: ProjectRecord,
  list: UtilityRequirementList | null,
  packageText: string,
  uploadedDocTypes: string[] = [],
): ReviewerFinding[] {
  if (!list?.requirements.length) return [];
  const u = list.displayName || str(project.utility);
  const out: ReviewerFinding[] = [];
  const interco = `${str(project.interconnectionMethod)}\n${str((project.parserSnapshot as Record<string, unknown> | undefined)?.interco)}`;
  const all = `${interco}\n${packageText}`;

  for (const item of list.requirements) {
    const refs = reference(u, item);
    const first = out.length;
    switch (item.key) {
      case "meter_collar": {
        if (item.accepted !== false || !METER_COLLAR.test(all)) break;
        out.push(make("reviewer.utility.meter-collar-not-accepted", refusedWeight(item),
          `${u} does not accept a meter collar`,
          `The interconnection uses a meter collar / meter socket adapter, and ${u}'s rule says it does not accept one.${uncitedNote(item)}`,
          `Change the interconnection to a method ${u} accepts (load-side breaker or a supply-side connection it allows), or get ${u}'s written approval of the collar.`, refs));
        break;
      }
      case "line_side_tap": {
        // The one interconnection predicate the code rules use (pvOutputOcpd.interconnectionKind).
        if (item.accepted !== false || interconnectionKind(interco) !== "supply-side") break;
        out.push(make("reviewer.utility.line-side-tap-not-accepted", refusedWeight(item),
          `${u} does not accept a line-side tap`,
          `The interconnection is a supply-side (line-side) connection, and ${u}'s rule says it does not accept one.${uncitedNote(item)}`,
          `Change to a load-side connection (a main panel upgrade if the busbar cannot take it), or get ${u}'s approval before filing.`, refs));
        break;
      }
      case "ringless_meter_base": {
        if (item.accepted !== false || !RINGLESS.test(packageText)) break;
        out.push(make("reviewer.utility.ringless-meter-base", refusedWeight(item),
          `${u} requires the ringless meter base to be replaced`,
          `The package shows a ringless meter base, and ${u}'s rule says it is not accepted with a generating system.${uncitedNote(item)}`,
          "Add the meter base replacement to the scope (and the electrical permit), or confirm the base is not ringless.", refs, ["Meter photo", "Service equipment on the one-line"]));
        break;
      }
      case "disconnect_distance_ft": {
        const limit = item.limit;
        if (!limit) break;
        const answer = str(project.disconnectWithin10ft).toLowerCase();
        const stated = statedDisconnectDistanceFt(packageText);
        const beyond = (stated != null && stated > limit) || (answer === "no" && limit <= 10);
        const within = (stated != null && stated <= limit) || (answer === "yes" && limit >= 10);
        if (beyond) {
          const how = stated != null && stated > limit ? `The package puts the disconnect ${stated} ft from the meter` : "The site answer says the disconnect is not within 10 ft of the meter";
          out.push(make("reviewer.utility.disconnect-too-far-from-meter", refusedWeight(item),
            `AC disconnect is farther from the meter than ${u} allows`,
            `${how}; ${u} requires it within ${limit} ft.${uncitedNote(item)}`,
            `Move the disconnect within ${limit} ft of the meter, or add the placard / directory ${u} asks for where it allows one.`, refs, ["Site plan with the disconnect and meter located"]));
        } else if (!within) {
          out.push(make("reviewer.utility.disconnect-distance-unknown", "callout",
            `${u}: AC disconnect within ${limit} ft of the meter`,
            `${u} requires the AC disconnect within ${limit} ft of the meter. The package does not state the distance.`,
            `Confirm the distance on the site plan (or answer the site question "disconnect within 10 ft of the meter").`, refs, ["Site plan with the disconnect and meter located"]));
        }
        break;
      }
      case "transformer_review_kw": {
        const limit = item.limit;
        const ac = Number(project.systemSizeAcKw);
        if (!limit || !Number.isFinite(ac) || ac <= limit) break;
        out.push(make("reviewer.utility.transformer-review", "warning",
          `${u} reviews the transformer above ${limit} kW AC`,
          `The system is ${ac} kW AC, over the ${limit} kW at which ${u} studies the service transformer. A transformer upgrade, at the customer's cost, and a longer review are possible.`,
          "Tell the installer and the homeowner before filing; budget time for the utility's study.", refs));
        break;
      }
      case "meter_clearance_in": {
        if (!item.limit) break;
        out.push(make("reviewer.utility.meter-clearance", "callout",
          `${u}: ${item.limit} in clear at the meter`,
          `${u} requires ${item.limit} inches of clear space at the meter. New equipment (disconnect, inverter, battery, conduit) must stay out of it.`,
          "Confirm on the site plan and elevation that no new equipment sits in the meter's clear space.", refs));
        break;
      }
      case "homeowner_email_verification": {
        out.push(make("reviewer.utility.homeowner-email-verification", "callout",
          `${u} emails the homeowner to verify the application`,
          `After filing, ${u} emails the homeowner to verify the application, and it waits until they do.`,
          "Tell the homeowner to watch for the utility's email and confirm it; make sure the homeowner's email on the application is current.", refs));
        break;
      }
      case "site_photos": {
        const shown = uploadedDocTypes.some((t) => SITE_PHOTO_DOC_TYPES.has(t)) || SITE_PHOTO_WORDS.test(packageText);
        if (shown) break;
        out.push(make("reviewer.utility.site-photos", refusedWeight(item),
          `${u} site / equipment photos missing`,
          `${u}'s application asks for photos of the site / equipment; none are on the job.${uncitedNote(item)}`,
          `Add the site and equipment photos ${u} asks for to the application package.`, refs, ["Site / equipment photos"]));
        break;
      }
      case "placard_wording": {
        // THE UTILITY'S PLACARD WORDS (#491): the wording its own sentence quotes, looked for in the
        // package's words (letters and digits only, so line breaks and punctuation on a label sheet do not
        // matter). A material the sentence names (engraved, phenolic, metal...) is asked too, read only on
        // the label sheets and only beside a label word (a "STAINLESS" bolt or an "ALUMINUM" rail on the
        // racking sheet is not a placard). WARNS only.
        // UNREAD IS NOT ABSENT: "missing" is said only when a label sheet with readable label text is in
        // the package (a page naming labels / placards that carries WARNING / CAUTION / DANGER text). A
        // set whose label sheet is a picture gets a note that the wording could not be checked.
        const wordings = placardWordingsOf(item.quote);
        if (!wordings.length) break;
        const labelPages = str(packageText).split(/\n/).filter((p) => LABEL_PAGE.test(p) && LABEL_TEXT.test(p));
        if (!labelPages.length) {
          if (normalizeWords(packageText).includes(normalizeWords(wordings[0]))) break;
          out.push(make("reviewer.utility.placard-wording-missing", "callout",
            `${u}'s required placard wording could not be checked`,
            `${u}'s rule asks for a placard reading ${wordings.map((w) => `"${w}"`).join(", ")}. No label sheet with readable text was found in the package (it may be a picture), so the wording could not be read.`,
            `Confirm the label sheet carries ${u}'s placard wording ${wordings.map((w) => `"${w}"`).join(", ")}.`, refs, ["Label sheet with the utility's placard wording"]));
          break;
        }
        const text = normalizeWords(packageText);
        const missing = wordings.filter((w) => !text.includes(normalizeWords(w)));
        const material = MATERIAL_IN_QUOTE.exec(item.quote)?.[0] ?? "";
        const materialMissing = material !== "" && !labelPages.some((p) => MATERIAL_BY_LABEL.test(p));
        if (!missing.length && !materialMissing) break;
        const similar = /\bor\s+(?:similar|equivalent)\b/i.test(item.quote) ? " (or wording it accepts as similar)" : "";
        const parts = [
          missing.length ? `no sheet carries the wording ${missing.map((w) => `"${w}"`).join(", ")}${similar}` : "",
          materialMissing ? `no sheet says the placards are ${material.toLowerCase()}` : "",
        ].filter(Boolean);
        out.push(make("reviewer.utility.placard-wording-missing", "warning",
          `${u}'s required placard ${missing.length ? "wording" : "material"} not on the label sheet`,
          `${u}'s rule asks for a placard${material ? ` (${material.toLowerCase()})` : ""} reading ${wordings.map((w) => `"${w}"`).join(", ")}; ${parts.join(", and ")}.${uncitedNote(item)}`,
          `Add ${u}'s placard${missing.length ? ` ${missing.map((w) => `"${w}"`).join(", ")}` : ""} to the label sheet, where ${u} puts it (the meter, the AC disconnect)${material ? `, noted as ${material.toLowerCase()}` : ""}.`, refs, ["Label sheet with the utility's placard wording"]));
        break;
      }
      default:
        break;
    }
    for (const f of out.slice(first)) statePolicyFacts(f, item);
  }
  return out;
}
