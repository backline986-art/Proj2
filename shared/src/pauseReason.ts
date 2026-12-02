// WHY A PORTAL RUN PAUSED, IN WORDS A PERSON CAN ACT ON (process review 2026-12-01).
//
// Every pause used to read "MFA/CAPTCHA", whatever stopped the run: a fee page, a signature step, a
// stop before the review page. A pause_reason we do not know says only that a person is needed. It is
// never guessed into one of the known reasons.
//
// The one answer for the autopilot panel (autopilot.ts), the next-step headline (nextStep.ts), the
// portal run card (PortalRun.pauseLabel, mapped in repository.ts) and the learn verdict (autoLearn.ts).

/** A pause the portal raised before anything was staged: a security code or a CAPTCHA at login or
 *  mid-run. `mfa_captcha` cannot tell the two apart, so the words name both. */
export const NOTHING_STAGED_PAUSE = "mfa_captcha";

const PAUSE_LABELS: Record<string, string> = {
  mfa_captcha: "Security code or CAPTCHA",
  fee_payment: "Fee page: a payment is due",
  fee_tier_undecided: "Fee choice needs a person",
  signature_no_signer: "Signature needed: no signer on file",
  signature_drawn: "Signature needed: sign in the open window",
  stopped_before_review: "Stopped before the review page",
  required_value_missing: "A required value is missing",
  draft_submit_unexpected: "The draft submit did not read as a draft",
};

export const UNKNOWN_PAUSE_LABEL = "Paused - needs a person";

/** The label for a run's pause_reason. Unknown, empty or absent: "Paused - needs a person". */
export function pauseReasonLabel(reason: string | null | undefined): string {
  const key = String(reason ?? "").trim();
  return Object.prototype.hasOwnProperty.call(PAUSE_LABELS, key) ? PAUSE_LABELS[key] : UNKNOWN_PAUSE_LABEL;
}
