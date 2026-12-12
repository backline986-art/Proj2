// ---------------------------------------------------------------------------
// THE INSTALLER HANDOFF, SENT BY THE SERVER (#491, closeout of #485).
//
// When every required filing is issued / approved, triggerHandoffIfReady (repository.ts) moves
// the project to handoff_ready and writes the installer checklist as a `handoff` note. Before this
// module that was where it stopped: the Next step said "send the installer the handoff packet" and
// a person had to notice, copy the packet and email it. The last hand-off before install waited on
// someone looking.
//
// Now the transition emails the submitting client's updates inbox (business email as fallback, the
// clientNotifier rule) the packet: what was approved with its reference numbers, the issued permit
// and the utility's approval letter attached when they are on file (handoffDocuments.ts), and the
// installer checklist — final inspection, then permission to operate.
//
// WHICH TEXT. The checklist below is the ONE copy: the `handoff` note the transition writes and
// this email both render installerHandoffChecklist. The dashboard's "Copy handoff packet"
// (repository.getProjectHandoffPacket) is the OPERATIONS packet — PM notes, blockers, the raw
// timeline — and is internal: clientUpdates.ts keeps pm_note out of every client channel, and
// this does too.
//
// ONCE PER HANDOFF. The automatic send happens on the transition only, and only when this handoff
// has no packet on record yet (installerHandoffRecords): a repeat "PTO granted" read cannot reach
// it (the writer returns early on a handed-off project and the trigger fires only on a
// transition). A project that left handoff_ready on a late correction and came back is a new
// handoff, and its installer hears about it again. The row is inserted synchronously
// before the first await, so two triggers in one process cannot both pass the check. A person can
// always send it again from the project page (POST /api/projects/:id/handoff-packet/send).
//
// SAFETY. Rule 2: no account or meter number, no credential in the body or the attachment list —
// the body carries the project's address, the agencies and the agencies' own reference numbers,
// and is then scrubbed with the project's own secret values (redactSecretValues), failing closed
// when they cannot be read; attachments are the issued documents only, under names we make. Rule
// 6: the recipient is the project's own client, read from the project row, and the communication
// row carries the project's org.
// ---------------------------------------------------------------------------
import type { AppDb } from "./db";
import type { ProjectRecord } from "../../shared/src/types";
import { addAuditLog } from "./audit";
import { addCommunication, undeliveredCommunications } from "./crm";
import { clientLinkRefusal } from "./clientLinkGuard";
import {
  CLIENT_EMAIL_HELD_DETAIL, HELD_DELIVERY_STATUS, clientEmailsOffFor, clientUpdatesUnrecorded, ensureStatusShareToken, formatProjectAddress, sendEmail, smtpConfigured, statusShareUrl,
} from "./clientNotifier";
import { BRAND, clientEmailSubject, clientFacingPermitType, clientPermitStructure, recordClientUpdateNote, type ClientUpdate } from "./clientUpdates";
import { mapEmailText, renderEmail, renderEmailText, type EmailContent } from "./emailLayout";
import { INSTALLER_HANDOFF_SENDER, installerHandoffAttachments } from "./handoffDocuments";
import { isNemApprovalOutcome, trackKind } from "./permitMonitor";
import { projectSecretValuesById } from "./projectSecrets";
import { redactSecretValues } from "../../shared/src/portalSafety";
import { text } from "./json";
import { HttpError } from "./httpError";
import { logger } from "./logger";
import { nowIso } from "./time";

type Row = Record<string, unknown>;

/** The installer checklist — the ONE copy (see the header). The `handoff` note and the email
 *  both render it. Moved here from repository.ts unchanged. */
export function installerHandoffChecklist(project: ProjectRecord): string[] {
  const size = project.systemSizeDcKw ? `${project.systemSizeDcKw} kW DC` : "system";
  return [
    `PERMIT ISSUED — ${project.ahj || "AHJ"}: Download permit card and post at job site before work begins.`,
    `NEM APPROVED — ${project.utility || "Utility"}: Save the approval confirmation email/letter.`,
    `INSTALLATION: Install per the approved plans. Do not deviate from stamped set without re-permit.`,
    `RAPID SHUTDOWN: Label all rapid shutdown devices per approved plans before inspection.`,
    `FINAL INSPECTION: Schedule with ${project.ahj || "AHJ"}. Inspector will verify install matches approved plans.`,
    `AFTER INSPECTION PASSES: Send a copy of the signed final inspection card to ${project.utility || "the utility"} to trigger Permission to Operate (PTO).`,
    `PTO: Utility will issue PTO once inspection record is received. Timeline varies by utility.`,
    `SYSTEM SIZE: ${size} — verify AC output at inverter matches NEM application.`,
    project.interconnectionMethod ? `INTERCONNECTION: ${project.interconnectionMethod}` : "",
    `HOMEOWNER: Notify ${project.homeownerName || "homeowner"} that the system can be energized only after PTO is received.`,
  ].filter(Boolean);
}

/** The `handoff` note the transition writes (triggerHandoffIfReady). */
export function installerHandoffNoteBody(project: ProjectRecord): string {
  return [
    "✓ PERMIT ISSUED + NEM APPROVED — your submission scope is complete.",
    "",
    "Installer handoff checklist:",
    ...installerHandoffChecklist(project).map((line, i) => `${i + 1}. ${line}`),
    "",
    "No further action required from this platform unless a correction is received after final inspection.",
  ].join("\n");
}

/** The newest handoff email on record for each project's CURRENT handoff — what the Next step
 *  reads back and what the one-send check asks. "Current" is since the latest transition (the
 *  newest `handoff` note): a project that left handoff_ready on a late correction and came back
 *  is a new handoff, and its packet is news again; a repeat reading on a handed-off project is not
 *  a transition and changes nothing here. */
export interface InstallerHandoffRecord {
  /** The email's delivery status — or "by_hand": a named person recorded handing it off outside
   *  Keelix (recordHandoffByHand), with no email at all. */
  deliveryStatus: string;
  at: string;
  recipient: string;
  detail: string;
  /** by_hand only: the person who recorded it. */
  by?: string;
}

/** HANDED OFF BY HAND (2026-12-01 "finish buttons") counts for the current handoff and is the
 *  record when it is newer than any handoff email (a later "send again" that went out wins back). */
export function installerHandoffRecords(db: AppDb, projectIds: string[]): Map<string, InstallerHandoffRecord> {
  const out = new Map<string, InstallerHandoffRecord>();
  if (!projectIds.length) return out;
  const ph = projectIds.map(() => "?").join(",");
  const since = new Map(db.query<Row>(
    `SELECT project_id, MAX(created_at) AS t FROM project_notes WHERE project_id IN (${ph}) AND note_type = 'handoff' GROUP BY project_id`,
    projectIds,
  ).map((r) => [text(r.project_id), text(r.t)] as const));
  const rows = db.query<Row>(
    `SELECT project_id, delivery_status, delivery_detail, occurred_at, created_at, recipient FROM communications
      WHERE project_id IN (${ph}) AND logged_by = ? AND direction = 'outbound' AND channel = 'email'
      ORDER BY occurred_at DESC, rowid DESC`,
    [...projectIds, INSTALLER_HANDOFF_SENDER],
  );
  for (const r of rows) {
    const pid = text(r.project_id);
    if (out.has(pid)) continue;
    // created_at, not occurred_at: a send re-stamps occurred_at, the row was made when it was made.
    if (text(r.created_at) < (since.get(pid) ?? "")) continue;
    out.set(pid, { deliveryStatus: text(r.delivery_status), at: text(r.occurred_at), recipient: text(r.recipient), detail: text(r.delivery_detail) });
  }
  const byHand = db.query<Row>(
    `SELECT id, handoff_by_hand_at, handoff_by_hand_by, handoff_by_hand_note FROM projects WHERE id IN (${ph}) AND handoff_by_hand_at != ''`,
    projectIds,
  );
  for (const r of byHand) {
    const pid = text(r.id);
    const at = text(r.handoff_by_hand_at);
    if (at < (since.get(pid) ?? "")) continue; // an earlier handoff's, not this one
    const email = out.get(pid);
    // Only a newer email that WENT (or is going) wins back; a later draft or failed send (a press of
    // Send with mail not set up) leaves the person's record standing.
    if (email && email.at > at && (email.deliveryStatus === "sent" || email.deliveryStatus === "pending")) continue;
    out.set(pid, { deliveryStatus: "by_hand", at, recipient: "", detail: text(r.handoff_by_hand_note), by: text(r.handoff_by_hand_by) });
  }
  return out;
}

/**
 * HANDED OFF BY HAND (2026-12-01 "finish buttons"): a named person gave the installer the handoff
 * outside Keelix (while client email is off, or by phone / their own email). Clears the closeout for
 * the CURRENT handoff (installerHandoffRecords) and SENDS NOTHING. Refuses (409) a project that is not
 * at handoff_ready, and one whose current handoff is already on record (an emailed packet that went,
 * or an earlier by-hand record) — recording it twice would move the date.
 */
export function recordHandoffByHand(db: AppDb, projectId: string, input: { by: string; note?: unknown }): InstallerHandoffRecord {
  const by = String(input.by ?? "").trim().slice(0, 120);
  if (!by) throw new HttpError(400, "A handoff by hand is recorded under a person's name.");
  const row = db.get<Row>("SELECT status FROM projects WHERE id = ?", [projectId]);
  if (!row) throw new HttpError(404, "Project not found.");
  if (text(row.status) !== "handoff_ready") {
    throw new HttpError(409, "Only a handed-off project (permit issued and interconnection approved) can be recorded as handed off by hand.");
  }
  const prior = installerHandoffRecords(db, [projectId]).get(projectId);
  if (prior && (prior.deliveryStatus === "sent" || prior.deliveryStatus === "by_hand")) {
    throw new HttpError(409, prior.deliveryStatus === "sent"
      ? `The handoff packet already went to ${prior.recipient} on ${prior.at.slice(0, 10)}.`
      : `Already recorded as handed off by hand by ${prior.by || "a person"} on ${prior.at.slice(0, 10)}.`);
  }
  const note = String(input.note ?? "").trim().slice(0, 400);
  db.run("UPDATE projects SET handoff_by_hand_at = ?, handoff_by_hand_by = ?, handoff_by_hand_note = ? WHERE id = ?", [nowIso(), by, note, projectId]);
  addAuditLog(db, projectId, "human", by, "installer_handoff.by_hand", { ...(note ? { note } : {}) });
  return installerHandoffRecords(db, [projectId]).get(projectId)!;
}

/** The client's per-client opt-out (clients.handoff_auto_send = 'off'): staff send it by hand. */
export function clientHandoffAutoSendOff(db: AppDb, clientId: string | null | undefined): boolean {
  if (!clientId) return false;
  const row = db.get<{ handoff_auto_send?: string }>("SELECT handoff_auto_send FROM clients WHERE id = ?", [clientId]);
  return /^(0|false|off|no)$/i.test(text(row?.handoff_auto_send).trim());
}

/** What was approved, one line per finished filing, with the agency's own reference. */
function approvalLines(db: AppDb, project: ProjectRecord): { lines: string[]; permitCount: number } {
  const structure = clientPermitStructure(project);
  const rows = db.query<Row>(
    `SELECT target_type, permit_type, jurisdiction, portal_name, application_number, permit_number, latest_outcome
       FROM permit_check_targets WHERE project_id = ? AND active = 1 ORDER BY created_at ASC, rowid ASC`,
    [project.id],
  );
  const lines: string[] = [];
  let permitCount = 0;
  for (const r of rows) {
    const outcome = text(r.latest_outcome);
    const nem = trackKind(text(r.target_type), text(r.permit_type)) === "nem";
    const ref = text(r.permit_number) || text(r.application_number);
    if (nem) {
      if (!isNemApprovalOutcome(outcome)) continue;
      lines.push(`Interconnection — ${project.utility || text(r.jurisdiction) || "the utility"}: approved${ref ? `, application ${ref}` : ""}.`);
    } else {
      if (outcome !== "issued" && outcome !== "approved") continue;
      permitCount += 1;
      const kind = clientFacingPermitType(text(r.permit_type), structure).toLowerCase();
      const name = kind === "electrical" ? "Electrical permit"
        : kind === "building" || kind === "structural" ? "Building permit"
          : kind === "combo" ? "Combination building & electrical permit"
            : kind === "mpu" ? "Panel-upgrade permit" : "Permit";
      lines.push(`${name} — ${text(r.jurisdiction) || project.ahj || "the jurisdiction"}: ${outcome === "issued" ? "issued" : "approved"}${ref ? `, permit ${ref}` : ""}.`);
    }
  }
  return { lines, permitCount };
}

/** THE AGENCY FEES WE PAID FOR THE CLIENT, with their receipts (owner 2026-12-12: "make the receipt part
 *  of their closeout packet"). One line per Paid that carries a receipt, i.e. a fee we fronted; a fee
 *  the client paid at the portal has no receipt here and is not listed. */
export function agencyFeeReceiptLines(db: AppDb, projectId: string): string[] {
  let rows: Row[] = [];
  try {
    rows = db.query<Row>(
      `SELECT track, amount_usd, record_number, receipt_ref, paid_at FROM track_fee_payments
        WHERE project_id = ? AND TRIM(COALESCE(receipt_ref, '')) <> '' ORDER BY paid_at, rowid`,
      [projectId],
    );
  } catch {
    return [];
  }
  return rows.map((r) => {
    const what = text(r.track) === "nem" ? "Interconnection fee" : "Permit fee";
    const amount = `$${(Number(r.amount_usd) || 0).toFixed(2)}`;
    const ref = text(r.record_number);
    return `${what}${ref ? ` (${ref})` : ""}: ${amount} paid by us on ${text(r.paid_at).slice(0, 10)}, receipt ${text(r.receipt_ref)}. Billed to you at cost.`;
  });
}

/** The client portal note: the same three lines every client update carries (clientUpdates.ts). */
function handoffClientUpdate(project: ProjectRecord, permitCount: number): ClientUpdate {
  const ahj = project.ahj || "the jurisdiction";
  const utility = project.utility || "the utility";
  return {
    subject: "Ready for install — handoff packet",
    headline: `${ahj} has issued ${permitCount > 1 ? "the permits" : "the permit"} and ${utility} has approved the interconnection, so the job is ready for install.`,
    meaning: "Our filing work on it is complete. The handoff packet — the approvals with their reference numbers, the issued documents we have on file and the steps to permission to operate — goes to your updates inbox by email.",
    action: "Schedule the install. After the final inspection passes, the utility issues permission to operate; the system stays off until then.",
  };
}

/**
 * The handoff email (pure: the preview and the tests render it without a database). The text twin
 * is the body the communication row stores; both parts render from the SCRUBBED content (rule 2),
 * and the text is scrubbed once more whole, as it always was. `rawSubject` / `rawBody` are the
 * unscrubbed text, for the audit's "was anything scrubbed" flag only — never sent or stored.
 */
export function installerHandoffEmail(input: {
  project: ProjectRecord;
  company: string;
  address: string;
  link: string;
  approved: string[];
  attachmentLabels: string[];
  update: ClientUpdate;
  secrets: string[];
  /** agencyFeeReceiptLines: the fees we fronted on this job, with receipts. Omitted or [] = no section. */
  agencyFees?: string[];
}): { subject: string; body: string; html: string; rawSubject: string; rawBody: string } {
  const { project, update } = input;
  const hasIssuedPermit = input.attachmentLabels.includes("Issued permit");
  const rawSubject = clientEmailSubject(update.subject, text(project.homeownerName), input.address || project.id);
  const content: EmailContent = {
    audience: "client",
    preheader: update.headline,
    eyebrow: "Installer handoff",
    headline: update.subject,
    greeting: `Hi ${input.company || "there"},`,
    intro: [
      `Closeout for your solar project at ${input.address || "the project site"}:`,
      update.headline,
      // The portal note's meaning line says the packet "goes to your updates inbox by email";
      // inside that very email it points at what follows instead.
      "Our filing work on it is complete. Below are the approvals with their reference numbers, the issued documents we have on file and the steps to permission to operate.",
    ],
    sections: [
      { heading: "Approved", items: input.approved.length ? input.approved : ["The permit and the interconnection (see the status page for each filing)."] },
      {
        heading: "Documents",
        items: input.attachmentLabels.length
          ? input.attachmentLabels.map((label) => `${label} (attached)`)
          : ["None on file with us yet. The issued permit and the utility's approval are on each agency's record; we will send them once we have them."],
      },
      {
        paragraphs: [hasIssuedPermit
          ? "Conditions of approval are printed on the issued permit — read them before work starts."
          : `Conditions of approval are printed on the issued permit — download it from ${project.ahj || "the jurisdiction"}'s record and read them before work starts.`],
      },
      ...(input.agencyFees?.length ? [{ heading: "Agency fees we paid for you", items: input.agencyFees }] : []),
      { heading: "Installer handoff checklist", items: installerHandoffChecklist(project), ordered: true },
    ],
    nextStep: update.action,
    action: { label: "View live status", textLabel: "Live status page (no login needed)", url: input.link },
    signoff: [`— ${BRAND} (automated update; reply to reach the team)`],
  };
  const scrub = (s: string): string => redactSecretValues(s, input.secrets);
  const rendered = renderEmail(mapEmailText(content, scrub));
  return {
    subject: scrub(rawSubject),
    body: scrub(rendered.text),
    html: rendered.html,
    rawSubject,
    rawBody: renderEmailText(content),
  };
}

export interface InstallerHandoffResult {
  /** sent | draft | failed | held when an email was recorded; skipped when nothing was. held = the
   *  client-email switch is off: recorded, never sent, and never sent later by itself. */
  deliveryStatus: "sent" | "draft" | "failed" | "held" | "skipped";
  /** Why nothing was recorded, or why the send failed. */
  detail: string;
  recipient: string;
  attachments: string[];
  /** For the route: the HTTP status a refused manual send answers with. */
  refusedStatus?: number;
}

const skip = (detail: string, refusedStatus = 409): InstallerHandoffResult =>
  ({ deliveryStatus: "skipped", detail, recipient: "", attachments: [], refusedStatus });

/**
 * Send (or draft) the installer handoff packet for a handed-off project. Never throws.
 *   trigger "automatic": the transition. Honours the per-client opt-out and sends only when this
 *     project has no handoff email on record yet.
 *   trigger "manual": a person pressed Send on the project page. Sends again whatever is on record.
 * Both record nothing for a project with no client or an archived one, and refuse a project not at
 *  handoff_ready. CLIENT_NOTIFICATIONS=off: the automatic trigger still records the client note and
 *  the packet email, as HELD (never sent, never re-sent later by itself); a manual Send is refused.
 */
export async function sendInstallerHandoff(
  db: AppDb,
  project: ProjectRecord,
  opts: { trigger: "automatic" | "manual"; actor?: string },
): Promise<InstallerHandoffResult> {
  try {
    // Read fresh: callers hold a record captured before the transition.
    const row = db.get<Row>("SELECT status, archived_at, client_id, org_id FROM projects WHERE id = ?", [project.id]);
    if (!row) return skip("Project not found.", 404);
    if (text(row.status) !== "handoff_ready") {
      return skip("The handoff packet goes out once the permit is issued and the interconnection approved — this project is not there yet.");
    }
    const clientId = text(row.client_id);
    // No submitting client, or an archived project: nothing is recorded (#490).
    if (clientUpdatesUnrecorded(db, { id: project.id, clientId: clientId || null })) {
      return skip(!clientId ? "This project has no submitting client to send the packet to." : "This project is archived.");
    }
    // THE CLIENT-EMAIL SWITCH GOVERNS THE SEND ONLY. A person pressing Send while it is off is
    // refused (nothing goes to the client while email is off); the automatic transition records the
    // note and the packet email as held below.
    const held = clientEmailsOffFor(clientId || null);
    if (held && opts.trigger === "manual") {
      return skip("Client emails are switched off on this server (CLIENT_NOTIFICATIONS=off).");
    }

    const prior = installerHandoffRecords(db, [project.id]).get(project.id);
    if (opts.trigger === "automatic") {
      if (prior) return skip("A handoff packet is already on record for this handoff.");
      if (clientHandoffAutoSendOff(db, clientId)) {
        addAuditLog(db, project.id, "system", "installer-handoff", "installer_handoff.auto_send_off", {});
        return skip("This client's handoff packets are sent by hand (automatic send is off).");
      }
    }

    const client = db.get<Row>("SELECT company_name, business_email, updates_inbox FROM clients WHERE id = ?", [clientId]);
    const to = text(client?.updates_inbox).trim() || text(client?.business_email).trim();
    if (!to) {
      addAuditLog(db, project.id, "system", "installer-handoff", "installer_handoff.no_recipient", { trigger: opts.trigger });
      return skip("The client has neither an updates inbox nor a business email — add one on the client record.");
    }
    // Rule 2, failing closed: no secret list, no packet.
    const secrets = projectSecretValuesById(db, project.id);
    if (!secrets) {
      addAuditLog(db, project.id, "system", "installer-handoff", "installer_handoff.refused_unscrubbed", { trigger: opts.trigger });
      return skip("The project's record could not be read to scrub account and meter numbers, so nothing was sent.", 500);
    }

    const { lines: approved, permitCount } = approvalLines(db, project);
    const attachments = installerHandoffAttachments(db, project.id);
    const address = formatProjectAddress(project);
    const link = statusShareUrl(ensureStatusShareToken(db, project.id));
    const update = handoffClientUpdate(project, permitCount);
    const { subject, body, html, rawSubject, rawBody } = installerHandoffEmail({
      project,
      company: text(client?.company_name),
      address,
      link,
      approved,
      attachmentLabels: attachments.map((a) => a.label),
      update,
      secrets,
      agencyFees: agencyFeeReceiptLines(db, project.id),
    });

    // The client portal hears it once per handoff — a re-send is the same event.
    if (!prior) {
      try {
        // HELD: the tracker must not say the packet "goes to your updates inbox by email" when no
        // email goes. The held email keeps its own words (what the client would have been told).
        recordClientUpdateNote(db, project.id, held
          ? { ...update, meaning: "Our filing work on it is complete. The handoff packet — the approvals with their reference numbers, the issued documents we have on file and the steps to permission to operate — is ready." }
          : update);
      } catch (err) {
        logger.warn("handoff", `could not record the client note: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // Recorded BEFORE the first await: this row is the one-send marker (see the header).
    // NO DEAD LINK TO A CLIENT (clientLinkGuard.ts): the packet's status link must open off this
    // machine. Asked only when a send would happen (SMTP set), so the "never tried" draft keeps its
    // reason; refused = the row is a draft with the guard's reason, sent by a person once the base is set.
    const linkRefusal = !held && smtpConfigured() ? clientLinkRefusal({ body, html }) : null;
    const configured = !held && smtpConfigured() && !linkRefusal;
    const notTried = held ? CLIENT_EMAIL_HELD_DETAIL
      : linkRefusal || "SMTP is not configured (SMTP_HOST / SMTP_FROM are unset), so no send was attempted.";
    const comm = addCommunication(db, {
      projectId: project.id,
      orgId: text(row.org_id) || undefined,
      direction: "outbound",
      channel: "email",
      subject,
      body,
      loggedBy: INSTALLER_HANDOFF_SENDER,
      deliveryStatus: configured ? "pending" : held ? HELD_DELIVERY_STATUS : "draft",
      deliveryDetail: configured ? "" : notTried,
      recipient: to,
    });
    let deliveryStatus: "sent" | "draft" | "failed" | "held" = held ? "held" : "draft";
    let detail = configured ? "" : notTried;
    if (configured) {
      try {
        await sendEmail(to, subject, body, attachments, { html });
        deliveryStatus = "sent";
      } catch (err) {
        deliveryStatus = "failed";
        detail = err instanceof Error ? err.message : String(err);
        logger.warn("handoff", `installer handoff send failed (${to}): ${detail}`);
      }
      db.run("UPDATE communications SET delivery_status = ?, delivery_detail = ?, occurred_at = ? WHERE id = ?",
        [deliveryStatus, detail, nowIso(), comm.id]);
    }
    addAuditLog(db, project.id, opts.trigger === "manual" ? "human" : "system", opts.actor || "installer-handoff",
      deliveryStatus === "sent" ? "installer_handoff.sent" : deliveryStatus === "held" ? "installer_handoff.held"
        : deliveryStatus === "draft" ? "installer_handoff.drafted" : "installer_handoff.failed", {
        trigger: opts.trigger,
        attachments: attachments.length,
        scrubbed: subject !== rawSubject || body !== rawBody,
        to: to.replace(/(.).+(@.*)/, "$1***$2"),
      });
    if (deliveryStatus === "held") {
      logger.info("handoff", `installer handoff recorded and held for project ${project.id}: client email is switched off`);
    } else if (deliveryStatus !== "sent") {
      const stranded = undeliveredCommunications(db).length;
      logger.warn("handoff", `installer handoff NOT delivered (${deliveryStatus}) for project ${project.id}: ${detail} — ${stranded} message(s) now waiting. Run: npx tsx scripts/undelivered.ts`);
    }
    return { deliveryStatus, detail, recipient: to, attachments: attachments.map((a) => a.label) };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    logger.warn("handoff", `installer handoff failed: ${detail}`);
    return skip(`The handoff packet could not be built: ${detail}`, 500);
  }
}
