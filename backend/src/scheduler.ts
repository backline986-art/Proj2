import type { AppDb } from "./db";
import { imapPollDue, pollImap } from "./emailPoller";
import { gmailStatus, pollGmail } from "./gmail";
import { sseBroadcast } from "./events";
import { logger } from "./logger";
import { mboxTrackerSourceIds, runDuePermitChecks, runEmailTracker } from "./repository";

/**
 * HOW OFTEN THE INBOXES ARE READ (sales demo, 2026-12-07: "status checks every 5 minutes").
 * An agency's approval, correction or fee notice usually arrives by EMAIL, so the tracking inbox
 * (IMAP sources and connected Gmail) is read on its own, faster timer: EMAIL_POLL_MINUTES,
 * default 5. Reading an inbox costs one mail-server login, never a portal request, so this does
 * NOT speed up portal status reads: those stay at most once a day per filing (permitMonitor's
 * OPEN_FILING_CHECK_DAYS), on purpose since the Oregon ePermitting rate-limit ban (#301).
 * Never slower than the monitor sweep it used to ride on; an unreadable value means the default;
 * 0 or less leaves the inboxes on the monitor sweep, as before; above 0 the floor is 1 minute.
 */
export const DEFAULT_EMAIL_POLL_MINUTES = 5;
export function inboxPollMinutes(raw: string | undefined, monitorMinutes: number): number {
  const parsed = raw == null || String(raw).trim() === "" ? DEFAULT_EMAIL_POLL_MINUTES : Number(raw);
  const value = Number.isFinite(parsed) ? parsed : DEFAULT_EMAIL_POLL_MINUTES;
  if (value <= 0) return monitorMinutes;
  // A fraction of a minute is a mail-server login every few seconds: one minute is the floor.
  return Math.min(Math.max(1, value), monitorMinutes);
}

/** One read of every live inbox (IMAP + Gmail), through the same email-tracker pipeline as mbox. */
export async function pollInboxes(db: AppDb): Promise<{ imapMatches: number; gmailMatches: number }> {
  // IMAP live polling — runs when the env inbox (EMAIL_IMAP_*) OR any active database
  // IMAP source exists (#514: env-only gating never polled DB-only installs). Fetches
  // new messages and runs them through the same email tracker pipeline as mbox.
  let imapMatches = 0;
  if (imapPollDue(db)) {
    try {
      const imap = await pollImap(db);
      imapMatches = imap.matches;
      if (imap.fetched > 0) {
        logger.info("monitor", `IMAP: fetched ${imap.fetched} message(s), ${imap.matches} match(es).`);
        sseBroadcast({ type: "imap_poll_done", message: `IMAP: ${imap.fetched} fetched, ${imap.matches} matched.`, data: { fetched: imap.fetched, matches: imap.matches } });
      }
      // Emailed jobs (#489) are filed by an email_intake job (#539), off this tick: one model
      // read each held every permit/NEM check behind a burst.
      if (imap.intakeQueued) logger.info("monitor", `Email intake: ${imap.intakeQueued} message(s) queued.`);
    } catch (err) {
      logger.warn("monitor", `IMAP poll failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Gmail OAuth polling. Same tracker pipeline as mbox/IMAP; previously this
  // ONLY ran via a manual POST /api/gmail/poll, so a connected Gmail inbox was
  // silently never watched. Skipped entirely (not an error) when Gmail isn't
  // configured+authorized. `scheduled` reads everything since the last tick that caught up,
  // in pages, carrying what one tick's bound leaves over (#539).
  let gmailMatches = 0;
  if (gmailStatus().authorized) {
    try {
      const gm = await pollGmail(db, undefined, { scheduled: true });
      gmailMatches = gm.matches?.length ?? 0;
      if (gm.fetched > 0) {
        logger.info("monitor", `Gmail: fetched ${gm.fetched} message(s), ${gmailMatches} match(es).`);
        sseBroadcast({ type: "imap_poll_done", message: `Gmail: ${gm.fetched} fetched, ${gmailMatches} matched.`, data: { fetched: gm.fetched, matches: gmailMatches } });
      }
    } catch (err) {
      logger.warn("monitor", `Gmail poll failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { imapMatches, gmailMatches };
}

// Automated monitor scheduler — makes operation hands-off. On a fixed interval it runs
// the due permit/NEM status checks and the email tracker for every active source, so
// approvals, corrections, fees, and PTO updates are matched back to projects without a
// coordinator hitting endpoints. Mirrors startBackupScheduler/startJobWorker (setInterval
// + unref). Tunable via MONITOR_INTERVAL_MINUTES (default 15); 0 disables it.
export function startMonitorScheduler(db: AppDb): void {
  // THE SAME GATE server.ts ALREADY APPLIES (it returns before calling this when workers are
  // off), restated here so the refusal is a property of the scheduler rather than of one call
  // site. It cannot change production behavior — that early return still fires first — and it
  // is what makes "BACKGROUND_WORKERS=off means nothing sweeps, not even at boot" provable
  // without booting an HTTP server.
  if (process.env.BACKGROUND_WORKERS === "off") {
    logger.info("monitor", "Monitor scheduler disabled (BACKGROUND_WORKERS=off).");
    return;
  }
  const minutes = Number(process.env.MONITOR_INTERVAL_MINUTES ?? 15);
  if (!Number.isFinite(minutes) || minutes <= 0) {
    logger.info("monitor", "Monitor scheduler disabled (MONITOR_INTERVAL_MINUTES <= 0).");
    return;
  }

  // THE INBOXES ON THEIR OWN TIMER (inboxPollMinutes). One guard for both callers, so a slow
  // mail server never has two reads of the same inbox in flight.
  const inboxMinutes = inboxPollMinutes(process.env.EMAIL_POLL_MINUTES, minutes);
  const inboxOwnTimer = inboxMinutes < minutes;
  let inboxRunning = false;
  const readInboxes = async (): Promise<{ imapMatches: number; gmailMatches: number }> => {
    if (inboxRunning) return { imapMatches: 0, gmailMatches: 0 };
    inboxRunning = true;
    try {
      return await pollInboxes(db);
    } catch (err) {
      logger.warn("monitor", `inbox read failed: ${err instanceof Error ? err.message : String(err)}`);
      return { imapMatches: 0, gmailMatches: 0 };
    } finally {
      inboxRunning = false;
    }
  };

  let running = false;
  let lastFollowupSweep = 0;
  const tick = async (): Promise<void> => {
    if (running) return; // never overlap a slow run with the next interval
    running = true;
    try {
      const permit = await runDuePermitChecks(db, "all").catch((err) => {
        logger.warn("monitor", `permit/NEM checks failed: ${err instanceof Error ? err.message : String(err)}`);
        return { checked: 0, projects: [] };
      });
      // Broadcast permit-status changes to any open dashboard tabs.
      for (const detail of permit.projects ?? []) {
        const projectId = detail.project.id;
        // Look at the most recent status check for this project.
        const latest = detail.permitStatusChecks[0];
        if (!latest) continue;
        const outcome = latest.outcome;
        if (outcome === "issued") {
          sseBroadcast({ type: "permit_issued", projectId, message: `Permit issued for ${detail.project.homeownerName || projectId} — ready for inspection scheduling.` });
        } else if (outcome === "ready_for_issue") {
          sseBroadcast({ type: "permit_ready_for_issue", projectId, message: `Permit ready for issue — fees or pickup may be required (${detail.project.homeownerName || projectId}).` });
        } else if (outcome === "nem_approved") {
          sseBroadcast({ type: "nem_approved", projectId, message: `NEM / interconnection approved — PTO path open (${detail.project.homeownerName || projectId}).` });
        } else if (outcome === "correction_flagged") {
          sseBroadcast({ type: "correction_received", projectId, message: `AHJ correction flagged on permit status check (${detail.project.homeownerName || projectId}).` });
        }
      }

      let emailMatches = 0;
      // Mbox rows only: an IMAP row is read by pollImap below, never as a local file (#514).
      const sources = mboxTrackerSourceIds(db);
      for (const sourceId of sources) {
        try {
          const res = await runEmailTracker(db, { sourceId });
          const matches = res.matches?.length ?? 0;
          emailMatches += matches;
          if (matches > 0) {
            sseBroadcast({ type: "email_matched", message: `${matches} correction/approval email(s) matched and bucketed.`, data: { matches } });
          }
        } catch (err) {
          logger.warn("monitor", `email tracker source ${sourceId} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // Live inboxes (IMAP + Gmail): here only when they have no faster timer of their own.
      let imapMatches = 0;
      let gmailMatches = 0;
      if (!inboxOwnTimer) ({ imapMatches, gmailMatches } = await readInboxes());

      // THE ONE REMINDER for an intake / login link the server emailed a client (#488): due
      // CLIENT_REQUEST_REMINDER_DAYS after a send that left, re-checked against the need first.
      try {
        const { remindClientRequests } = await import("./clientRequestLinks");
        const r = await remindClientRequests(db);
        if (r.reminded > 0) logger.info("monitor", `client request reminders: ${r.reminded} sent, ${r.closed} ask(s) closed.`);
      } catch (err) {
        logger.warn("monitor", `client request reminders failed: ${err instanceof Error ? err.message : String(err)}`);
      }

      // AGENCY FOLLOW-UPS (owner 2026-12-04): a status-check email to the agency for each filing whose
      // review ran past its expected time plus grace, to a person-verified address only, once per
      // interval (reviewFollowups.ts). Off unless REVIEW_FOLLOWUP_ALLOW_SEND=1; read at most hourly.
      if (Date.now() - lastFollowupSweep >= 60 * 60 * 1000) {
        lastFollowupSweep = Date.now();
        try {
          const { runReviewFollowups } = await import("./reviewFollowups");
          const r = await runReviewFollowups(db);
          if (r.sent > 0 || r.failed > 0) logger.info("monitor", `agency follow-ups: ${r.sent} sent, ${r.failed} failed (${r.due} due).`);
        } catch (err) {
          logger.warn("monitor", `agency follow-ups failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // AN AGENCY'S NOTICE SYSTEM, SECOND SIGNAL (#502): re-read up to two agencies' own official
      // pages per tick for a vendor host their mail already shows (noticeSystems.recheckNoticeSystems).
      // Public pages only, through the shared host throttle; never a vendor's host, never a door.
      try {
        const { recheckNoticeSystems } = await import("./noticeSystems");
        const r = await recheckNoticeSystems(db, { limit: 2 });
        if (r.checked > 0) logger.info("monitor", `notice systems: ${r.checked} official page check(s), ${r.confirmed} confirmed.`);
      } catch (err) {
        logger.warn("monitor", `notice system checks failed: ${err instanceof Error ? err.message : String(err)}`);
      }

      if (permit.checked > 0 || emailMatches > 0 || imapMatches > 0 || gmailMatches > 0) {
        logger.info("monitor", `auto-run: ${permit.checked} permit/NEM check(s), ${emailMatches + imapMatches + gmailMatches} email match(es) across ${sources.length} mbox source(s).`);
      }
    } catch (err) {
      logger.warn("monitor", `tick failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      running = false;
    }
  };

  // THE LEADING TICK. setInterval alone fires FIRST at +interval, so every restart bought
  // MONITOR_INTERVAL_MINUTES (15 by default) of nothing being checked — and a process that
  // restarts more often than its interval would never sweep at all. A filing whose status
  // changed while the server was down stayed unread until a full window had also elapsed.
  //
  // Short delay, not zero: cold start is already doing the orphan-browser reap, the job
  // worker's first claim and the CEC cache prime, and a status sweep opens browsers. This
  // is late enough to stay out of that and far earlier than the interval.
  //
  // It shares the `tick` closure above, so the running-overlap guard covers it BY
  // CONSTRUCTION: if the boot sweep is still going when the first interval fires, the
  // interval's call returns immediately rather than running a second sweep alongside it.
  // .unref() for the reason every other timer here has it — a one-shot script must not be
  // held open by a sweep it never asked for.
  // An unreadable override falls back to the default rather than to NaN — Math.max(0, NaN)
  // is NaN, and setTimeout(fn, NaN) fires on the next tick, which would put a portal sweep
  // right in the middle of cold start.
  const bootDelayRaw = Number(process.env.MONITOR_BOOT_DELAY_MS ?? 30_000);
  const bootDelayMs = Number.isFinite(bootDelayRaw) ? Math.max(0, bootDelayRaw) : 30_000;
  logger.info("monitor", `Monitor scheduler started — permit/NEM checks + email tracker every ${minutes} min, first sweep in ${Math.round(bootDelayMs / 1000)}s.`);
  setTimeout(() => void tick(), bootDelayMs).unref();
  setInterval(() => void tick(), minutes * 60 * 1000).unref();
  if (inboxOwnTimer) {
    logger.info("monitor", `Inbox reads every ${inboxMinutes} min (portal status reads stay at most daily per filing).`);
    setTimeout(() => void readInboxes(), bootDelayMs).unref();
    setInterval(() => void readInboxes(), inboxMinutes * 60 * 1000).unref();
  }
}
