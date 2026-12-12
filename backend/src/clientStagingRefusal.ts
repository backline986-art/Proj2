// THE CLIENT GATE OF THE STAGING DOOR, AS ONE PURE PREDICATE (#732).
//
// prepareSubmission refuses to stage (409) when no submitting client is assigned, or when an Oregon
// (or state-unknown) job's client has no CCB number on file. The next step and the autopilot panel
// used to know only that the last run "stopped on a gate", and said "nothing blocks it now" while the
// same refusal fired on every press. They now ask this same predicate, live, so the answer names the
// cause until it is fixed and goes back to "Ready to stage" the moment it is. Pure: the caller reads
// the project and client rows (one query for a whole board).

import { stagingNeedsNamedContractorLicence } from "./clients";
import type { ClientRecord } from "../../shared/src/types";

export interface ClientStagingRefusal {
  code: "needs_client" | "needs_ccb";
  /** The staging door's own sentence (the 409 message). */
  sentence: string;
}

export function clientStagingRefusal(
  project: { clientId?: string | null; state?: string | null },
  client: { id?: string | null; companyName?: string | null; legalBusinessName?: string | null; ccbLicenseNumber?: string | null } | null | undefined,
): ClientStagingRefusal | null {
  const clientId = String(project.clientId ?? "").trim();
  if (!clientId || !client) {
    return {
      code: "needs_client",
      sentence: "No submitting client assigned. Assign the client whose CCB/contractor license belongs on this permit before staging — we never submit with default or another client's info.",
    };
  }
  // The CCB is Oregon's contractor board: required for an Oregon filing only. Elsewhere the licence a
  // state requires is on its own form, and the gate reports it (never a CCB demand). The question is
  // clients.stagingNeedsNamedContractorLicence's (#738), asked here so every caller gets one answer.
  if (stagingNeedsNamedContractorLicence(client as Partial<ClientRecord>, project.state)) {
    return {
      code: "needs_ccb",
      sentence: `Submitting client "${client.companyName || client.legalBusinessName || clientId}" has no CCB license number on file. Add it in the Clients tab before staging.`,
    };
  }
  return null;
}
