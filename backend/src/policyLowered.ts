// #510 S2 — WAS THIS FINDING A RULE'S BLOCKER THAT THE CHECK POLICY LOWERED? One predicate, a leaf
// module: the policy's own list (checkPolicy.policyLoweredBlockers, what an approval records and the
// run compares, design 2b) and the approval sheet's acknowledgement items (approvalReviewItems: each
// such warning is ticked by a named person before Approve & auto-submit, design 2b "would hold once
// ... verified") read the same answer. An S1 to-do lowering (policyFrom with no `policy`) is not one:
// it has its own tick.
import type { ReviewerFinding } from "../../shared/src/types";

export function isPolicyLoweredHold(f: Pick<ReviewerFinding, "policy" | "policyFrom" | "severity">): boolean {
  return Boolean(f.policy) && f.policyFrom === "blocker" && f.severity !== "blocker";
}
