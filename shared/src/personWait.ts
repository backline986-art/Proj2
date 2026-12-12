// ---------------------------------------------------------------------------
// A RUN WAITING FOR A PERSON, IN HONEST WORDS (owner process review 2026-12-01, "portal waits shout").
//
// A replay or learn that meets a second factor or a CAPTCHA on a headed browser PARKS: it holds the
// window open and only watches (portal-bot loginFlow.holdForPerson; rule 1: automation never types a
// code, requests one, or solves a CAPTCHA). The dashboard used to keep saying "Signing in to the
// portal" for the whole wait, and every pause was called "MFA". This module is the one answer to
// "what is it waiting for, and since when", for the replay's progress line, the staff alert and the
// open-windows list.
//
// THE KIND IS READ FROM THE DETECTOR'S OWN REASON (safeAction.detectChallengeFrame /
// detectSecondFactor). Only a reason that NAMES a CAPTCHA is "captcha"; only one that names a
// second-factor screen or a one-time code is "security_code". Anything else is "challenge" and says
// both words: an unknown is never narrowed into a reassuring guess. Pure: no DOM, no clock of its own.
// ---------------------------------------------------------------------------

export type PersonWaitKind = "security_code" | "captcha" | "challenge";

/** How long an emailed / texted portal security code usually lives. Said in the alert as "about". */
export const SECURITY_CODE_EXPIRY_MINUTES = 20;

const CAPTCHA_WORDS = /captcha|recaptcha|hcaptcha|turnstile|challenges\.cloudflare|arkose|funcaptcha|are you a robot|not a robot/i;
const CODE_WORDS = /second[- ]factor|one[- ]time[- ]code|verification code|security code|passcode|two[- ]step|2fa|\botp\b|authenticator/i;

/** What a park is waiting for, from the detector's reason. Unknown → "challenge" (both named). */
export function personWaitKind(reason: string | null | undefined): PersonWaitKind {
  // holdForPerson tells every park as "mfa_captcha: complete the MFA/CAPTCHA in the open browser
  // window — <the detector's reason>": its fixed words name both, so only the detector's part counts.
  // Our own code words ("mfa_captcha", "MFA/CAPTCHA") name both kinds, so they decide nothing either.
  const r = String(reason ?? "").replace(/^mfa_captcha:[^—]*—\s*/i, "").replace(/\bmfa_captcha\b|\bMFA\s*\/\s*CAPTCHA\b/gi, " ");
  const captcha = CAPTCHA_WORDS.test(r);
  const code = CODE_WORDS.test(r);
  if (captcha && !code) return "captcha";
  if (code && !captcha) return "security_code";
  return "challenge";
}

/** The headline words: "Waiting for a security code", "Waiting for a person (CAPTCHA)". */
export function personWaitWords(kind: PersonWaitKind): string {
  if (kind === "security_code") return "Waiting for a security code";
  if (kind === "captcha") return "Waiting for a person (CAPTCHA)";
  return "Waiting for a person (security code or CAPTCHA)";
}

/** HH:MM in the server's local time. */
export function clockTime(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** "3 min", "under 1 min", "1 h 05 min". Negative / unreadable reads as "time unknown". */
export function elapsedWords(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "time unknown";
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "under 1 min";
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`;
}

/** The one progress / status line: "Waiting for a security code since 10:42 (3 min)". */
export function personWaitLine(kind: PersonWaitKind, sinceMs: number, nowMs: number): string {
  return `${personWaitWords(kind)} since ${clockTime(sinceMs)} (${elapsedWords(nowMs - sinceMs)})`;
}
