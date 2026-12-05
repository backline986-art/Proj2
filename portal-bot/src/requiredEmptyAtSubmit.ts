// #568 — A REQUIRED BOX LEFT EMPTY IS NEVER FILED AUTOMATICALLY, AND NEVER SITS UNDER "NO MISMATCH".
//
// A replay knows which required boxes it left empty (requiredStillEmpty: the sweep at every advance
// and on the last page; requiredLeftEmptyByReplay: the subset whose recorded answer it withheld on
// purpose, #277). Two readers did not ask that list:
//   · the approved final-submit click (recipeAdapter.finalSubmitRefusalsNow): an approved auto-submit
//     could file an application with a required box blank;
//   · the review read-back's sentence: "… confirmed present, no mismatch." beside a required box that
//     no recorded step ever touched — an unknown read as reassurance.
// This module is the one answer both read. Pure: names in, words out; nothing here clicks.
//
// RULE 1: this only ADDS a refusal at the click. The pinned gate (portalSafety.mayClickFinalSubmit,
// repository.automaticSubmitRefusals — recipeShapeGatePin.test) is unchanged; the refusal sits beside
// the D4 owed-document refusals in the adapter's own list, and a person can still submit at review.

/** The suffix the sweep adds to a box the portal itself flagged (emptyRequiredControls). */
const FLAGGED_SUFFIX = / — the portal flagged this field/;

/** A box only a PERSON ever types: a CAPTCHA's "type the characters you see", a security or
 *  verification code, "I'm not a robot". Automation never fills one (hard rule 1). Matched on the
 *  swept name (with its " [page]" tail), never on a value. */
const CHALLENGE_BOX = /captcha|characters (you see|shown|in the (image|picture|box))|security code|verification code|i'?m not a robot|are you (a )?human/i;

export function isChallengeBox(name: string): boolean {
  return CHALLENGE_BOX.test(String(name || ""));
}

/** One spelling per box: the flagged-by-the-portal suffix dropped, whitespace collapsed. */
function boxKey(name: string): string {
  return String(name || "").replace(FLAGGED_SUFFIX, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Every distinct box in the lists, first spelling kept. */
function distinct(...lists: ReadonlyArray<readonly string[]>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const raw of list) {
      const name = String(raw || "").replace(/\s+/g, " ").trim();
      const key = boxKey(name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

/**
 * WHY THE APPROVED FINAL SUBMIT MAY NOT BE CLICKED: a required box is empty. Reads the run's own list
 * (requiredStillEmpty, every page so far) and the sweep of the page the click is on, taken just before
 * it. `atClick` is:
 *   string[]       the sweep ran (an empty list = nothing empty on this page);
 *   "unreadable"   the sweep was asked and could not read the page — refused: "could not tell" is
 *                  never "nothing is empty";
 *   null           no sweep was taken for this ask (an ask that is not the click: the fee check, the
 *                  no-review-marker stop) — the run's own list alone decides.
 * A CAPTCHA or security-code box is refused too, named as one only a person types: automation never
 * fills it, so a run that would click past it empty is a run a person must finish. Null = no refusal.
 */
export function requiredEmptyRefusal(stillEmpty: readonly string[], atClick: readonly string[] | "unreadable" | null): string | null {
  const parts: string[] = [];
  if (atClick === "unreadable") parts.push("the page's required boxes could not be read just before the click");
  const boxes = distinct(stillEmpty, Array.isArray(atClick) ? atClick : []);
  const challenge = boxes.filter(isChallengeBox);
  const plain = boxes.filter((b) => !isChallengeBox(b));
  const list = (xs: string[]) => `${xs.slice(0, 4).map((x) => `"${x.slice(0, 120)}"`).join("; ")}${xs.length > 4 ? `, and ${xs.length - 4} more` : ""}`;
  if (plain.length) parts.push(`${plain.length} required box(es) still empty: ${list(plain)}`);
  if (challenge.length) parts.push(`a box only a person types is empty (${list(challenge)}) — automation never fills it`);
  if (!parts.length) return null;
  return `${parts.join("; ")} — a person checks the application and submits it at review`;
}

/**
 * THE BOXES THE READ-BACK MUST NAME: every required box still empty that the withheld-literal
 * sentence (#277, `leftByReplay`) does not already name, CAPTCHA/security-code boxes left out (a
 * person types those on every filing; they are not a gap in this one). Any at all takes
 * "no mismatch" away.
 */
export function requiredEmptyForSummary(stillEmpty: readonly string[], leftByReplay: readonly string[]): string[] {
  const named = new Set(leftByReplay.map(boxKey));
  return distinct(stillEmpty).filter((b) => !isChallengeBox(b) && !named.has(boxKey(b)));
}

/** The read-back's sentence naming those boxes ("" when none). */
export function requiredEmptyTell(stillEmpty: readonly string[], leftByReplay: readonly string[]): string {
  const left = requiredEmptyForSummary(stillEmpty, leftByReplay);
  if (!left.length) return "";
  const names = left.slice(0, 4).map((n) => `"${n.slice(0, 140)}"`).join("; ");
  return ` ${left.length} REQUIRED box(es) still EMPTY on the portal: ${names}${left.length > 4 ? ", …" : ""} — fill ${left.length === 1 ? "it" : "them"} before submitting.`;
}
