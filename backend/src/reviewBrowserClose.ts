// WHAT THE TWO "DONE" DOORS ASK PORTAL-BOT TO CLOSE (#375). Profiles are per portal now
// (portalProfileDir.ts), so a client can have review windows open on several portals of one scope,
// and a stage and a correction reopen share one portal's directory. These build the request; the
// selection itself (by window owner, never a correction reopen's) is portal-bot's
// stagingWindowsToClose. Pure: the server passes what it has, a test pins what each call site sends.
import path from "node:path";
import type { StagingWindowClose } from "../../portal-bot/src/index";
import { portalProfileDir, portalProfileKey } from "./portalProfileDir";

/** A track was marked submitted: close THAT project's own left-open windows in the track's scope. */
export function markSubmittedCloseRule(profileBase: string, clientId: string, projectId: string, track: string): StagingWindowClose {
  return { kind: "project", clientRoot: path.join(profileBase, clientId), scope: track === "nem" ? "utility" : "ahj", projectId };
}

/** A recording was finished: close only the window(s) on that recipe's portal, under the client and the
 *  recipe's scope. A recipe with no http(s) portal URL closes nothing. */
export function recipeFinishCloseRule(profileBase: string, clientId: string, recipe: { scopeType?: string | null; portalUrl?: string | null }): StagingWindowClose {
  const url = String(recipe.portalUrl ?? "");
  if (!portalProfileKey(url)) return { kind: "portal", dirs: [] };
  return { kind: "portal", dirs: [portalProfileDir(profileBase, clientId, recipe.scopeType === "utility" ? "utility" : "AHJ", url)] };
}
