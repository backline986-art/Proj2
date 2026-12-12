// THE INTAKE ADDRESS — one predicate for "is this recipient the intake address?" (#559).
//
// A LEAF (env only, no database, no imports): emailIntake.ts re-exports these and the poller routes
// by them (emailPoller: a message addressed to the intake address goes to intake and NEVER to the
// status tracker); goLiveCheck asks the same question of the filing contact and the tracking inboxes,
// so it cannot answer it with a different regex than the poller does.

/** EMAIL_INTAKE_ADDRESS as local@domain (lower case), or null when it is not an address. A local
 *  part that already carries a +tag is not an intake address (the tag is the client's). */
export function intakeAddressSetting(env: NodeJS.ProcessEnv = process.env): { local: string; domain: string } | null {
  const m = /^([^@\s+]+)@([^@\s]+)$/.exec(String(env.EMAIL_INTAKE_ADDRESS ?? "").trim().toLowerCase());
  return m ? { local: m[1], domain: m[2] } : null;
}

/** The tag an intake recipient carries: "" for the bare intake address, null when no recipient is
 *  the intake address at all. A tagged recipient wins over a bare one. */
export function intakeTagFrom(recipients: string[], addr = intakeAddressSetting()): string | null {
  if (!addr) return null;
  let found: string | null = null;
  for (const r of recipients) {
    const m = /^([^@\s]+)@([^@\s]+)$/.exec(String(r).trim().toLowerCase());
    if (!m || m[2] !== addr.domain) continue;
    const [base, ...tagParts] = m[1].split("+");
    if (base !== addr.local) continue;
    const tag = tagParts.join("+");
    if (tag) return tag;
    found = "";
  }
  return found;
}
