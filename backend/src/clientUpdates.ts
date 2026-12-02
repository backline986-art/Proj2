// ---------------------------------------------------------------------------
// ONE VOICE, TWO CHANNELS.
//
// The wording a client sees for "your permit was issued" was living inside clientNotifier as an
// email template. Adding a note to the portal would have made a second copy, and two copies of
// client-facing prose drift — the client then gets one wording in their inbox and a different
// one on the page, for the same event, on the same day. So the words live here and both
// channels render them.
//
// WHAT MAKES A NOTE READ LIKE A PROJECT MANAGER RATHER THAN A STATUS BADGE
//
// Not prose variety. It is that a person's update always answers three things, and a status
// label answers only the first:
//
//   · what happened, with the number, so they can look it up themselves
//   · what it means for them — what they can now do, or not do
//   · what happens next, and what is needed FROM them when we know it
//
// That third line is the one that matters. "Correction requested" reads as an emergency; "we're
// reading it now and will come back to you" is the same fact and a completely different Tuesday.
// It never claims "nothing needed from you": these templates cannot see an open ask, a homeowner
// signature, a client-paid fee or a revised-plans request (process review 2026-12-01), so an
// unknown is left unsaid rather than said as reassurance.
//
// WHY THESE ARE TEMPLATES AND NOT LLM-WRITTEN. The event set is four outcomes, a filing and three
// closeout milestones, so a template
// can be genuinely well written once and then be right every time. An LLM would cost per event,
// and — the real objection — it would occasionally claim something we do not know, in text sent
// to a paying customer under our name. The variation a model would add is not worth a single
// sentence telling somebody they can schedule an install when they cannot.
//
// NEVER IN HERE: correction TEXT. It is raw scraped portal prose and forwarded AHJ email
// carrying homeowner names, phone numbers and examiners' direct lines. The client learns a
// correction landed and that we are on it. The wording stays internal.
// ---------------------------------------------------------------------------
import type { AppDb } from "./db";
import type { ProjectRecord } from "../../shared/src/types";
import { text } from "./json";
import { BRAND } from "./brand";
import { renderEmail, type EmailContent } from "./emailLayout";

/** The name a client sees on every update — defined in brand.ts (a leaf, so the email layout can
 *  read it without the database layer) and re-exported here for the modules that always took it
 *  from here. Change BRAND_NAME in .env. */
export { BRAND };
import { id } from "./ids";
import { nowIso } from "./time";
import { isNemApprovalOutcome, outcomeTrack, trackKind } from "./permitMonitor";
import { permitStructureAnswer, permitStructureIsCitedOrVerified } from "./applicationDocs";

export interface ClientUpdateContext {
  /** "permit" | "nem" — which track moved. */
  targetType: string;
  /** 'building' | 'electrical' | 'combo' | 'nem'. A project often files a structural AND an
   *  electrical permit; "the permit has been issued" is ambiguous when two are outstanding, and
   *  the client cannot tell which trade they can now schedule. Blank when we do not know, and
   *  the wording then stays deliberately general rather than guessing. */
  permitType?: string;
  /** The jurisdiction's own reference, when the portal gave us one. */
  permitNumber?: string;
  applicationNumber?: string;
  /** THE FILING EVENT ONLY (#490): who received the filing, already resolved for THIS track by the
   *  notifier — the utility for NEM, the track's issuing agency for a permit (a split-issuer job
   *  files its electrical permit with a different office than its building permit). Blank falls
   *  back to the project's AHJ / utility. */
  agency?: string;
  /** THE FILING EVENT ONLY: the measured median days from filing to issued/approved for that
   *  agency, when the KB has enough filings to say it (clientNotifier.usualReviewDays). Never a
   *  seeded or one-off figure: a client plans a crew around this number. */
  reviewDays?: number | null;
}

export interface ClientUpdate {
  /** Email subject line, without the address — callers append that. */
  subject: string;
  /** What happened. One sentence, names the authority, carries the number. */
  headline: string;
  /** What it means for them. */
  meaning: string;
  /**
   * What happens next, and what is needed from them when that is KNOWN. It never says "Nothing
   * needed from you": this wording cannot see an open ask, a homeowner signature, a client-paid fee
   * or a revised-plans request, so that sentence was reassurance we did not have (process review
   * 2026-12-01; the one "needed from you" answer is a bigger build). Empty when there is nothing
   * true to add — the note and email then simply leave the line out.
   */
  action: string;
}

/** The other track's latest outcome, so an update can say what is still outstanding rather than
 *  implying the whole job is done. Returns "" when there is no other track. */
function otherTrackOutcome(db: AppDb, projectId: string, thisType: string): string {
  const want = thisType === "nem" ? "permit" : "nem";
  // Kind by trackKind — the ONE "what track is this target" answer — judged in JS: a raw
  // `target_type = ?` filter missed a legacy 'permit'-typed NEM filing, so a permit's "issued"
  // update told the client the install could be scheduled while that interconnection was open.
  const row = db.query<{ latest_outcome?: string; target_type?: string; permit_type?: string }>(
    `SELECT latest_outcome, target_type, permit_type FROM permit_check_targets
      WHERE project_id = ? AND active = 1
      ORDER BY last_checked_at DESC`,
    [projectId],
  ).find((r) => trackKind(text(r.target_type), text(r.permit_type)) === want);
  return text(row?.latest_outcome);
}

// The permit side's done outcomes; the NEM side answers through isNemApprovalOutcome — the one
// "is this NEM target approved" predicate (permitMonitor.ts), never a second list here.
const DONE_OUTCOMES = new Set(["issued", "approved"]);
const isDoneOutcome = (outcome: string): boolean => DONE_OUTCOMES.has(outcome) || isNemApprovalOutcome(outcome);

/** The project's OTHER permit filings not yet issued, named ("the building permit"). A target of
 *  this filing's own discipline is this filing; with the discipline unknown, every permit filing
 *  not done counts (the issued one already reads issued). */
function openSiblingPermits(db: AppDb, projectId: string, permitType: string, structure: { combo: boolean }): string[] {
  const mine = text(permitType).toLowerCase();
  const rows = db.query<{ latest_outcome?: string; target_type?: string; permit_type?: string }>(
    "SELECT latest_outcome, target_type, permit_type FROM permit_check_targets WHERE project_id = ? AND active = 1",
    [projectId],
  );
  return Array.from(new Set(rows
    .filter((r) => trackKind(text(r.target_type), text(r.permit_type)) === "permit" && !DONE_OUTCOMES.has(text(r.latest_outcome))
      && (!mine || text(r.permit_type).toLowerCase() !== mine))
    .map((r) => permitPhrase(clientFacingPermitType(text(r.permit_type), structure)))));
}

/**
 * "the electrical permit" when we know, plain "the permit" when we do not. Never a guess: naming
 * the wrong trade tells a client to schedule the wrong crew.
 */
function permitPhrase(permitType: string): string {
  switch (text(permitType).toLowerCase()) {
    case "electrical": return "the electrical permit";
    case "building": case "structural": return "the building permit";
    case "combo": return "the combination building & electrical permit";
    default: return "the permit";
  }
}

/**
 * The same filing named as an APPLICATION rather than a permit.
 *
 * A correction lands against a filing that is not a permit yet — "the city sent the electrical
 * permit back" reads as a permit having been issued and then withdrawn, which is a different and
 * much worse Tuesday. Derived from permitPhrase so the two cannot drift: one switch, one list of
 * disciplines. An unknown discipline collapses to the general "the application", which is what
 * this sentence has always said.
 */
function applicationPhrase(permitType: string): string {
  const which = permitPhrase(permitType);
  return which === "the permit" ? "the application" : `${which} application`;
}

/**
 * "READY FOR ISSUE", IN ONE PLACE (process review 2026-12-01). It was worded three ways — the email
 * said "Permit ready for issue", the tracker "Permit ready for issue — fees or pickup may be due",
 * the status page "Permit ready for issue", and the Applications card / timeline "Approved — ready
 * for issue" / "Approved — fee or pickup due before issue". The client email's subject, the tracker,
 * the status page and the timeline all read this one line. (A reading that says a FEE is needed keeps
 * its narrower, known "Approved — fee due before issue".)
 */
export const READY_FOR_ISSUE_TEXT = "Approved — fee or pickup due before issue";

/**
 * The outcomes a client hears about. THE ONE LIST — shouldNotifyClient derives its gate from
 * this rather than keeping a parallel copy, the same way the API-key allowlist is derived from
 * the product registry. Two lists of "what the client is told about" would eventually disagree,
 * and the failure is silent in both directions: an event with wording but no gate is never sent,
 * and an event with a gate but no wording used to send a blank line.
 */
export const CLIENT_FACING_OUTCOMES = ["issued", "ready_for_issue", "nem_approved", "correction_flagged"] as const;

export function isClientFacingOutcome(outcome: string): boolean {
  return (CLIENT_FACING_OUTCOMES as readonly string[]).includes(outcome);
}

/**
 * "WE FILED IT" (#490). Clients heard from us only when something came back, so the day their
 * review clock started was the day they phoned to ask whether we had filed yet.
 *
 * DELIBERATELY NOT IN CLIENT_FACING_OUTCOMES. That list is the MONITOR's gate (shouldNotifyClient
 * fires on a change of a polled reading), and a filing is not a reading: no portal poll ever
 * produces it. It is sent only by clientNotifier.notifyClientOfFiling, from the doors that record
 * a confirmed filing, once per track — so a monitor re-read can never send it, and a submit the
 * portal did not confirm (submitted_unconfirmed) is never announced as filed.
 */
export const CLIENT_FILED_EVENT = "filed";

/**
 * THE CLOSEOUT MILESTONES A CLIENT HEARS ABOUT (#497): final inspection passed, PTO requested,
 * PTO granted. "installed" is not here on purpose — the client is the installer, and the one
 * thing they do not need is us telling them their own crew finished.
 *
 * Kept out of CLIENT_FACING_OUTCOMES for the same reason as CLIENT_FILED_EVENT: that list is the
 * MONITOR's gate on a change of a polled reading, and none of these is a reading. They are sent
 * only by clientTimeline.recordProjectMilestone, once per milestone, when it is recorded.
 */
export const CLIENT_MILESTONE_EVENTS = ["final_passed", "pto_requested", "pto_granted"] as const;

export function isClientMilestoneEvent(milestone: string): boolean {
  return (CLIENT_MILESTONE_EVENTS as readonly string[]).includes(milestone);
}

/**
 * WHAT THE PERMIT STRUCTURE LETS US SAY TO A CLIENT (leak sweep unknown-as-fact-client-email-combo-
 * default, 2026-09-28). A job whose structure is NOT confirmed gets ONE 'combo' track by default
 * (submittalTracks.requiredTracks) — a template default, not a fact — and its target's permit_type
 * 'combo' told the client "the combination building & electrical permit" was issued and "the
 * building and electrical side is cleared, so the installation can be scheduled" while Waltham's
 * separate wire permit had never been filed. ONE answer (applicationDocs.permitStructureAnswer +
 * permitStructureIsCitedOrVerified); a partial record we cannot ask about is NOT confirmed.
 */
export function clientPermitStructure(project: Partial<ProjectRecord>): { confirmed: boolean; combo: boolean } {
  if (typeof project.state !== "string" || typeof project.ahj !== "string" || !project.parserSnapshot) return { confirmed: false, combo: false };
  try {
    const answer = permitStructureAnswer(project as ProjectRecord);
    const confirmed = answer.structure !== "unknown" && permitStructureIsCitedOrVerified(answer);
    return { confirmed, combo: confirmed && answer.structure === "combo" };
  } catch {
    return { confirmed: false, combo: false };
  }
}

/** The permit_type a client-facing sentence may name: 'combo' only for a CONFIRMED combination permit. */
export function clientFacingPermitType(permitType: string, structure: { combo: boolean }): string {
  return text(permitType).trim().toLowerCase() === "combo" && !structure.combo ? "" : text(permitType);
}

/** Both trades are tracked on this job and the OTHER one is already issued — so "the building and
 *  electrical side is cleared" is backed by the targets themselves, whatever the structure answer. */
function otherTradeIssued(db: AppDb, projectId: string, permitType: string): boolean {
  const mine = text(permitType).toLowerCase();
  const trade = (t: string) => (t === "electrical" ? "electrical" : t === "building" || t === "structural" ? "building" : "");
  if (!trade(mine)) return false;
  return db.query<{ latest_outcome?: string; target_type?: string; permit_type?: string }>(
    "SELECT latest_outcome, target_type, permit_type FROM permit_check_targets WHERE project_id = ? AND active = 1",
    [projectId],
  ).some((r) => trackKind(text(r.target_type), text(r.permit_type)) === "permit"
    && DONE_OUTCOMES.has(text(r.latest_outcome)) && trade(text(r.permit_type).toLowerCase()) !== ""
    && trade(text(r.permit_type).toLowerCase()) !== trade(mine));
}

/**
 * The client-facing wording for one status change, or null when this outcome is not something a
 * client is told about. The null is the gate — it keeps internal states internal.
 */
export function clientUpdateFor(
  db: AppDb,
  project: Pick<ProjectRecord, "id" | "ahj" | "utility"> & Partial<ProjectRecord>,
  outcome: string,
  ctx: ClientUpdateContext,
): ClientUpdate | null {
  // THE OUTCOME'S FAMILY MUST BE THIS TRACK'S. "Permit issued" on the NEM track's target, or
  // "interconnection approved" on a permit's, is not an update about this filing — it is a
  // reading a person must look at (the writer records it as unconfirmed and raises a
  // human-review item). Wording it here would tell the client the city issued a permit because a
  // utility page said "issued". The same family half of the provenance predicate the writer and
  // shouldNotifyClient ask (outcomeTrack), asked again at the wording door.
  const family = outcomeTrack(outcome);
  if (family && family !== trackKind(String(ctx.targetType || ""), "")) return null;
  const ahj = text(project.ahj) || "the jurisdiction";
  const utility = text(project.utility) || "the utility";
  const ref = text(ctx.permitNumber) || text(ctx.applicationNumber);
  const structure = clientPermitStructure(project);
  const permitType = clientFacingPermitType(text(ctx.permitType), structure);
  const which = permitPhrase(permitType);
  const whichApplication = applicationPhrase(permitType);
  const refPhrase = ref ? `, reference ${ref}` : "";
  const other = otherTrackOutcome(db, project.id, ctx.targetType);
  const otherDone = isDoneOutcome(other);
  const hasOther = Boolean(other);

  switch (outcome) {
    case "issued": {
      // ANOTHER PERMIT OF THIS JOB STILL IN REVIEW (live 2026-09-28: the electrical permit issued
      // while the building permit sat in review) — "that clears the permit side" would be false.
      const siblings = openSiblingPermits(db, project.id, text(ctx.permitType), structure);
      if (siblings.length) {
        const list = siblings.join(" and ");
        return {
          subject: "Permit issued",
          headline: `${ahj} has issued ${which}${refPhrase}.`,
          meaning: `${list.charAt(0).toUpperCase()}${list.slice(1)} ${siblings.length > 1 ? "are" : "is"} still in review, so the installation cannot be scheduled yet.`,
          action: `We are watching ${list}${hasOther && !otherDone ? ` and the ${utility} interconnection` : ""} and will tell you the day it moves.`,
        };
      }
    }
      return {
        subject: "Permit issued",
        headline: `${ahj} has issued ${which}${refPhrase}.`,
        // THE CLAIM IS CONDITIONAL, and the operator caught it not being so. The action line
        // already named the outstanding interconnection, while this line said the install could
        // be scheduled — the two contradicted each other in the same paragraph. A permit is not
        // permission to energise, so with the interconnection still open this states what was
        // actually cleared and nothing more.
        // …and "the building and electrical side is cleared" is a claim about EVERY permit of the job:
        // made only when the permit structure is confirmed (cited / verified / state rule / curated)
        // or both trades are tracked here and the other one is already issued. Otherwise the true
        // sentence is narrower, and says what we are still confirming.
        meaning: hasOther && !otherDone
          ? "That clears the permit side."
          : structure.confirmed || otherTradeIssued(db, project.id, text(ctx.permitType))
            ? "The building and electrical side is cleared, so the installation can be scheduled."
            : `That clears this permit. We are confirming whether ${ahj} also requires a separate electrical permit before the installation is scheduled.`,
        action: hasOther && !otherDone
          ? `The ${utility} interconnection is still in review — we are watching it and will tell you the day it moves.`
          : "",
      };

    case "ready_for_issue":
      return {
        // The ONE wording (READY_FOR_ISSUE_TEXT): "Permit approved — fee or pickup due before issue".
        subject: `Permit ${READY_FOR_ISSUE_TEXT.charAt(0).toLowerCase()}${READY_FOR_ISSUE_TEXT.slice(1)}`,
        headline: `${ahj} has approved ${which}${refPhrase}, but has not issued it yet.`,
        // The distinction that saves a phone call: approved is not the same as in your hand.
        meaning: "Most jurisdictions want a fee paid or the permit collected before it is issued.",
        action: "We are confirming which applies here and will come straight back to you.",
      };

    case "nem_approved":
      return {
        subject: "Interconnection approved",
        headline: `${utility} has approved the interconnection${refPhrase}.`,
        meaning: "The permission-to-operate path is open.",
        action: hasOther && !otherDone
          ? `The ${ahj} permit is still in review — we are watching it and will tell you the day it moves.`
          : "",
      };

    case CLIENT_FILED_EVENT: {
      // WHICH filing, WITH WHOM, and the number — the three things that let a client look it up
      // themselves. The usual review time only when it was measured (see reviewDays above); with
      // none, the sentence says the clock started and promises nothing about when it stops.
      const nem = trackKind(String(ctx.targetType || ""), text(ctx.permitType)) === "nem";
      const agency = text(ctx.agency) || (nem ? utility : ahj);
      const days = Number(ctx.reviewDays);
      const usual = Number.isFinite(days) && days > 0
        ? ` Recent filings with ${agency} have taken about ${Math.max(1, Math.round(days))} day${Math.round(days) === 1 ? "" : "s"} to be ${nem ? "approved" : "issued"}.`
        : "";
      return {
        subject: nem ? "Interconnection application filed" : "Permit application filed",
        headline: nem
          ? `We have filed the interconnection application with ${agency}${refPhrase}.`
          : `We have filed ${whichApplication} with ${agency}${refPhrase}.`,
        meaning: `Their review has started.${usual}`,
        action: "We are watching it and will tell you the day it moves.",
      };
    }

    // THE CLOSEOUT (#497). Recorded by a person (or the finals / PTO automation) through
    // clientTimeline.recordProjectMilestone, never read off a portal. None of the three promises a
    // date: there is no measured history for these steps yet, and a client books around it.
    //
    // WHO REQUESTS PTO: the installer, for now (owner, 2026-11-02: "to start they request pto").
    // The handoff packet's checklist already tells them to send the signed final inspection card to
    // the utility, so these two say the same thing: after the final passes the next move is THEIRS,
    // and the "requested" update never claims we sent it. Revisit when the PTO package (#496) files
    // it for them.
    case "final_passed":
      return {
        subject: "Final inspection passed",
        headline: `${ahj} has passed the final inspection.`,
        // The utility's permission to operate is the next gate only on a job that has one.
        meaning: text(project.utility)
          ? `That closes out the permit. The last step is ${utility}'s permission to operate.`
          : "That closes out the permit.",
        action: text(project.utility)
          ? `Next for you: send the signed final inspection card to ${utility} to request permission to operate, and let us know when it has gone in.`
          : "",
      };

    case "pto_requested":
      return {
        subject: "Permission to operate requested",
        headline: `Permission to operate has been requested from ${utility}.`,
        // The sentence that saves a phone call AND a problem: an installed system is not a
        // system the homeowner may switch on.
        meaning: "The system stays off until they grant it.",
        action: "We are watching it and will tell you the day it is granted.",
      };

    case "pto_granted":
      return {
        subject: "Permission to operate granted",
        headline: `${utility} has granted permission to operate.`,
        meaning: "The system can be turned on.",
        action: "",
      };

    case "correction_flagged": {
      // WHO sent it back is the track's agency (#617): the client was told the CITY returned an
      // interconnection application the city never saw. Asked the same way as the filed event —
      // trackKind, the one "what track is this target" answer — so a legacy 'permit'-typed NEM
      // filing reads as the utility's too. A permit correction's wording is unchanged.
      const nem = trackKind(String(ctx.targetType || ""), text(ctx.permitType)) === "nem";
      return {
        subject: "Correction requested",
        // WHICH filing came back. A project files a structural AND an electrical application; a
        // client told only that "the application" was returned cannot tell which of the two is
        // stalled, and the reference number alone makes them go and look it up.
        headline: nem
          ? `${utility} has sent the interconnection application back with a correction${refPhrase}.`
          : `${ahj} has sent ${whichApplication} back with a correction${refPhrase}.`,
        // Deliberately does NOT quote the correction. See the header.
        meaning: "The reviewer wants changes before it can go further. This is routine and it is not a rejection.",
        // The single most useful sentence we send. A correction notice with no instruction reads
        // as an emergency, so it says what we are doing — and never "nothing for you to do", which
        // this wording cannot know (an open ask or signature may still be waiting on them).
        action: "We are reading exactly what they asked for and will come back to you with it — and tell you if we need anything from your designer.",
      };
    }

    default:
      return null;
  }
}

/** The note as it appears on the client's portal — the three lines, as a PM would write them. */
export function clientUpdateNoteBody(update: ClientUpdate): string {
  return [update.headline, update.meaning, update.action].filter((line) => String(line || "").trim()).join(" ");
}

/**
 * A client email subject: BRAND — EVENT — HOMEOWNER — ADDRESS. A client filing for several
 * homeowners on one street cannot tell two jobs apart from the address alone, and the inbox shows
 * the subject before anything else. Each segment is dropped when it is blank rather than leaving a
 * dangling dash. The one composition every client email uses (notices, asks, the handoff).
 */
export function clientEmailSubject(...parts: Array<string | null | undefined>): string {
  return [BRAND, ...parts].map((part) => String(part ?? "").trim()).filter(Boolean).join(" — ");
}

/** The email, as layout content (emailLayout.ts). Same words as the note, plus the greeting and the
 *  link the email needs; the action line is set apart as the next step. */
export function clientUpdateEmailContent(
  update: ClientUpdate,
  opts: { company: string; address: string; statusLine: string; link: string },
): EmailContent {
  return {
    audience: "client",
    preheader: update.headline,
    eyebrow: "Project update",
    headline: update.subject,
    greeting: `Hi ${opts.company || "there"},`,
    intro: [`Update on your solar project at ${opts.address || "the project site"}:`, update.headline, update.meaning],
    nextStep: update.action,
    action: { label: "View live status", textLabel: "Live status page (no login needed)", url: opts.link },
    signoff: [`— ${BRAND} (automated update; reply to reach the team)`],
  };
}

/** Both parts of the email; the text twin is the body the communication row stores. */
export function clientUpdateEmail(
  update: ClientUpdate,
  opts: { company: string; address: string; statusLine: string; link: string },
): { body: string; html: string } {
  const { text: body, html } = renderEmail(clientUpdateEmailContent(update, opts));
  return { body, html };
}

/** The email body (the text twin). Same words, plus the greeting and the link the email needs. */
export function clientUpdateEmailBody(
  update: ClientUpdate,
  opts: { company: string; address: string; statusLine: string; link: string },
): string {
  return clientUpdateEmail(update, opts).body;
}

/**
 * Record the update as a client-visible note.
 *
 * Inserts directly rather than calling repository.addProjectNote, which would be the obvious
 * reuse: repository.ts imports clientNotifier (it is the one trigger site for status-change
 * notifications), so clientNotifier importing repository back is a cycle. Same guard the
 * codebase already applies between jobQueue and repository.
 *
 * note_type is ALWAYS client_update. project_notes also holds pm_note, blocker, handoff and
 * system_note, which are where an operator writes things like "client is chasing, do not mention
 * the re-inspection fee yet" — the portal filters on this one type and nothing else.
 */
export function recordClientUpdateNote(db: AppDb, projectId: string, update: ClientUpdate): void {
  db.run(
    `INSERT INTO project_notes (id, project_id, note_type, body, created_by, created_at)
     VALUES (?, ?, 'client_update', ?, 'client-notifier (automated)', ?)`,
    [id(), projectId, clientUpdateNoteBody(update), nowIso()],
  );
}
