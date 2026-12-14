/**
 * What happens around each change: Slack messages, calendar events, DMs.
 * The database change itself has already succeeded by the time these run. Each side effect
 * is tried separately; a failure is reported to Sentry and recorded on the claim, never swallowed.
 */
import { adminLink } from "./admin-link";
import { deleteEvent, deleteInvite, deleteTeamEvent, isBusy, teamCalendarId, upsertEvent, upsertInvite, upsertTeamEvent } from "./calendar";
import { appUrl, report } from "./report";
import { approverFor, calendarWindow, timeInsteadLabel, waitingClaims } from "./rules";
import { appendHistory, readTeam, sendPayrollEmail } from "./google-payroll";
import { buildPayroll, emailContent, PAYROLL_SHEET_URL, type Payroll } from "./payroll";
import { londonParts } from "./time";
import { dm, dmEmail, overtimeChannel, slack } from "./slack";
import { APPROVER_EMAIL, OPS_ALERT_EMAIL, PAYROLL_SENDER_EMAIL, staffByEmail } from "./staff";
import {
  claimsByIds, claimsForSlot, claimsForUser, getSlot, liveSlots, markPayRunSent, releasePayrollEmail, startPayrollEmail, unpaidCompletedClaims, updateClaimFields,
  updateSlotFields, UserError, type Actor,
} from "./store";
import type { Claim, PayRun, Slot } from "./types";
import {
  approvalMessage, claimConfirmation, decisionMessage, homeView, payRunBlocks, routeSwitchMessage, slotLine, slotMessage, workedConfirmation, type PayRunAudience,
} from "./views";

export async function postSlotToChannel(slot: Slot): Promise<Slot> {
  const msg = slotMessage(slot, await claimsForSlot(slot.id), appUrl()); // someone may already have pressed "I worked this"
  const res = await slack<{ ts: string; channel: string }>("chat.postMessage", { channel: overtimeChannel(), ...msg });
  await updateSlotFields(slot.id, { channel: res.channel, messageTs: res.ts });
  return { ...slot, channel: res.channel, messageTs: res.ts };
}

export async function refreshSlotMessage(slotId: string) {
  const slot = await getSlot(slotId);
  if (!slot?.channel || !slot.messageTs) return;
  const claims = await claimsForSlot(slotId);
  await slack("chat.update", { channel: slot.channel, ts: slot.messageTs, ...slotMessage(slot, claims, appUrl()) });
}

/** Keep the shared team calendar in step with the slot. Records what it synced so the cron can retry. */
export async function syncTeamCalendar(slotId: string) {
  if (!teamCalendarId()) return;
  const slot = await getSlot(slotId);
  if (!slot) return;
  if (slot.status === "cancelled") await deleteTeamEvent(slot.id);
  else await upsertTeamEvent(slot, await claimsForSlot(slot.id), appUrl());
  await updateSlotFields(slot.id, { teamCalendarSyncedAt: slot.updatedAt });
}

/** After any change to a slot: update its channel post and the team calendar. */
export async function refreshSlot(slotId: string) {
  await Promise.all([
    safe("slack.refresh", () => refreshSlotMessage(slotId), { slotId }),
    safe("team_calendar.sync", () => syncTeamCalendar(slotId), { slotId }),
  ]);
}

export async function permalink(slot: Slot): Promise<string | null> {
  if (!slot.channel || !slot.messageTs) return null;
  const r = await slack<{ permalink: string }>("chat.getPermalink", { channel: slot.channel, message_ts: slot.messageTs });
  return r.permalink;
}

async function safe(context: string, fn: () => Promise<unknown>, extra: Record<string, unknown> = {}) {
  try {
    await fn();
  } catch (err) {
    report(err, context, extra);
  }
}

async function syncCalendar(slot: Slot, claim: Claim) {
  try {
    const id = await upsertEvent(slot, claim, appUrl());
    await updateClaimFields(claim.id, { calendarEventId: id, calendarError: null });
  } catch (err) {
    report(err, "calendar.upsert", { claimId: claim.id });
    await updateClaimFields(claim.id, { calendarError: String((err as Error).message ?? err).slice(0, 300) });
    await safe("dm.calendar_failed", () => dm(claim.userId, `:warning: I couldn't add *${slotLine(slot)}* to your Google Calendar. You're still booked on it, so please add it yourself.`));
  }
}

async function removeCalendar(claim: Claim) {
  try {
    await deleteEvent(claim);
    await updateClaimFields(claim.id, { calendarEventId: null, calendarError: null });
  } catch (err) {
    report(err, "calendar.delete", { claimId: claim.id });
    await updateClaimFields(claim.id, { calendarError: `delete failed: ${String((err as Error).message ?? err).slice(0, 280)}` });
  }
}

export async function afterClaim(slot: Slot, claim: Claim) {
  let busy = false;
  await safe("calendar.freebusy", async () => {
    const w = calendarWindow(slot, claim.route);
    busy = await isBusy(claim.email, w.startAt, w.endAt);
  });
  await Promise.all([
    syncCalendar(slot, claim),
    refreshSlot(slot.id),
    safe("dm.claim_confirm", () => dm(claim.userId, claimConfirmation(slot, claim, busy))),
  ]);
  await safe("home.publish", () => publishHome(claim.userId));
}

export async function afterWithdraw(slot: Slot, claim: Claim, late: boolean, actor: Actor) {
  await Promise.all([removeCalendar(claim), refreshSlot(slot.id)]);
  await safe("dm.withdraw_confirm", () => dm(claim.userId, `You've withdrawn from *${slotLine(slot)}*. It's off your calendar.`));
  if (late) {
    await safe("slack.late_repost", () => repostSlot(slot, `:rotating_light: *Back up for grabs* (${actor.name} can't make it): ${slotLine(slot)}`));
    await safe("dm.late_withdraw_alert", async () => {
      const link = await permalink(slot);
      await dmEmail(OPS_ALERT_EMAIL, `:rotating_light: ${actor.name} has dropped out of *${slotLine(slot)}* (less than 48 hours to go). It's been reposted in the channel.${link ? ` <${link}|View post>` : ""}`);
    });
  }
  await safe("home.publish", () => publishHome(claim.userId));
}

export async function afterEdit(slot: Slot, claims: Claim[], actor: Actor) {
  await refreshSlot(slot.id);
  for (const c of claims) {
    if (c.freelancer) {
      if (c.email && c.invitedBy) await sendFreelancerInvite(slot, c, actor.userId);
      continue; // not on Slack
    }
    if (c.late) {
      // Past shifts never go on personal calendars; the approval DM follows the new details.
      await safe("approval.sync", () => syncApprovalRequest(c), { claimId: c.id });
      await safe("home.publish", () => publishHome(c.userId));
      if (c.userId !== actor.userId)
        await safe("dm.slot_changed", () => dm(c.userId, `:pencil2: ${actor.name} changed a shift you recorded. It's now: *${slotLine(slot)}*.`));
      continue;
    }
    await syncCalendar(slot, c);
    if (c.userId !== actor.userId)
      await safe("dm.slot_changed", () =>
        dm(c.userId, `:pencil2: ${actor.name} changed a slot you're on. It's now: *${slotLine(slot)}*${c.route === "early_finish" ? ` (${timeInsteadLabel(slot)})` : ""}. Your calendar has been updated.`),
      );
  }
}

export async function afterCancel(slot: Slot, claims: Claim[], actor: Actor) {
  await refreshSlot(slot.id);
  for (const c of claims) {
    if (c.freelancer) {
      await cancelFreelancerInvite(c);
      continue;
    }
    if (c.late) {
      await safe("approval.sync", () => syncApprovalRequest(c), { claimId: c.id });
      await safe("dm.slot_cancelled", () => dm(c.userId, `:x: ${actor.name} cancelled *${slotLine(slot)}*, which you'd recorded, so nothing is owed for it.`));
      await safe("home.publish", () => publishHome(c.userId));
      continue;
    }
    await removeCalendar(c);
    await safe("dm.slot_cancelled", () => dm(c.userId, `:x: ${actor.name} cancelled *${slotLine(slot)}*. It's been taken off your calendar, and nothing is owed for it.`));
    await safe("home.publish", () => publishHome(c.userId));
  }
}

/** An admin switched a shift between Paid and Time instead: calendar, post, Home tab and a DM to the person. */
export async function afterRouteSwitch(slot: Slot, claim: Claim, actor: Actor) {
  await Promise.all([claim.late ? syncApprovalRequest(claim) : syncCalendar(slot, claim), refreshSlot(slot.id)]);
  await safe("dm.route_switched", () => dm(claim.userId, routeSwitchMessage(slot, claim, actor.name)));
  await safe("home.publish", () => publishHome(claim.userId));
}

// ---------- overtime already worked (Sam, 1 Dec 2026) ----------

/** Who approves this person's late shift: Sam, or Jamie for Sam's own. */
export function approverEmailFor(claim: Pick<Claim, "email">): string {
  return approverFor(claim.email, APPROVER_EMAIL, PAYROLL_SENDER_EMAIL);
}

export function approverName(claim: Pick<Claim, "email">): string {
  return staffByEmail(approverEmailFor(claim))?.name ?? "Sam";
}

/**
 * Keep the approval DM in step with the claim: send it when a shift starts waiting, redraw it when it's decided,
 * undone, cancelled or edited. The message's place is stored on the claim so it's sent once.
 */
export async function syncApprovalRequest(claim: Claim) {
  if (claim.freelancer || !claim.late) return;
  const msg = approvalMessage(null, claim);
  if (claim.approvalMsg) {
    await slack("chat.update", { channel: claim.approvalMsg.channel, ts: claim.approvalMsg.ts, ...msg });
    return;
  }
  if (claim.approval !== "waiting") return;
  const res = await dmEmail(approverEmailFor(claim), msg.text, msg.blocks);
  await updateClaimFields(claim.id, { approvalMsg: { channel: res.channel, ts: res.ts } });
}

/** Someone pressed "I worked this": post, team calendar, their DM and Home tab, and the approval DM if it's paid. */
export async function afterWorked(slot: Slot, claim: Claim) {
  await Promise.all([
    refreshSlot(slot.id),
    safe("dm.worked_confirm", () => dm(claim.userId, workedConfirmation(slot, claim, approverName(claim)))),
    safe("approval.request", () => syncApprovalRequest(claim), { claimId: claim.id }),
  ]);
  await safe("home.publish", () => publishHome(claim.userId));
}

export async function afterUnworked(slot: Slot, claim: Claim) {
  await Promise.all([
    refreshSlot(slot.id),
    safe("approval.sync", () => syncApprovalRequest(claim), { claimId: claim.id }),
    safe("dm.unworked", () => dm(claim.userId, `You've taken yourself off *${slotLine(slot)}*.`)),
  ]);
  await safe("home.publish", () => publishHome(claim.userId));
}

/** Approved or left out: redraw the approval DM, tell the person, update their Home tab. */
export async function afterDecision(claim: Claim) {
  await safe("approval.sync", () => syncApprovalRequest(claim), { claimId: claim.id });
  await safe("dm.decision", () => dm(claim.userId, decisionMessage(claim)), { claimId: claim.id });
  await safe("home.publish", () => publishHome(claim.userId));
}

/** Freelancer invite: Google emails it from the assigner's calendar. A failure is reported and the assigner told. */
export async function sendFreelancerInvite(slot: Slot, claim: Claim, tellUserId: string): Promise<boolean> {
  try {
    const id = await upsertInvite(slot, claim, staffByEmail(claim.invitedBy)?.name ?? "FOMO");
    await updateClaimFields(claim.id, { calendarEventId: id, calendarError: null });
    return true;
  } catch (err) {
    report(err, "calendar.freelancer_invite", { claimId: claim.id });
    await updateClaimFields(claim.id, { calendarError: String((err as Error).message ?? err).slice(0, 300) }).catch((e) => report(e, "claim.update"));
    await safe("dm.invite_failed", () => dm(tellUserId, `:warning: I couldn't send ${claim.name} a calendar invite for *${slotLine(slot)}*. They're still booked on it, so please let them know directly.`));
    return false;
  }
}

export async function cancelFreelancerInvite(claim: Claim) {
  if (!claim.email || !claim.invitedBy) return;
  try {
    await deleteInvite(claim);
  } catch (err) {
    report(err, "calendar.freelancer_uninvite", { claimId: claim.id });
  }
}

/** Give away accepted: move the calendar event, update the post and tell both people. */
export async function afterSwap(slot: Slot, oldClaim: Claim, claim: Claim) {
  await Promise.all([removeCalendar(oldClaim), syncCalendar(slot, claim), refreshSlot(slot.id)]);
  await safe("dm.swap_giver", () => dm(oldClaim.userId, `:handshake: ${claim.name} has taken *${slotLine(slot)}* off your hands. It's off your calendar.`));
  await safe("dm.swap_taker", () => dm(claim.userId, claimConfirmation(slot, claim, false)));
  await safe("home.publish", () => publishHome(oldClaim.userId));
  await safe("home.publish", () => publishHome(claim.userId));
}

/** Post a reminder in the slot's thread and show it in the channel. */
export async function repostSlot(slot: Slot, text: string) {
  if (!slot.channel || !slot.messageTs) {
    await slack("chat.postMessage", { channel: overtimeChannel(), text });
    return;
  }
  await slack("chat.postMessage", { channel: slot.channel, thread_ts: slot.messageTs, reply_broadcast: true, text });
}

export async function publishHome(userId: string, actor?: Actor | null) {
  const { actorFor } = await import("./slack");
  const who = actor ?? (await actorFor(userId));
  if (!who) {
    await slack("views.publish", {
      user_id: userId,
      view: { type: "home", blocks: [{ type: "section", text: { type: "mrkdwn", text: "This app is for the FOMO London team's overtime. Ask Sam if you should be on it." } }] },
    });
    return;
  }
  const now = Date.now();
  const [mine, open] = await Promise.all([claimsForUser(userId), liveSlots(now)]);
  const adminUrl = who.admin ? adminLink(appUrl(), who.email) : null;
  await slack("views.publish", { user_id: userId, view: homeView({ name: who.name, adminUrl, mine, openSlots: open, now }) });
}

/** Signed admin/CSV links for whoever gets a pay-run message. */
export function payRunLinks(email: string, runId: string) {
  return { admin: adminLink(appUrl(), email), csv: adminLink(appUrl(), email, `/api/export?run=${runId}`) };
}

// ---------- monthly payroll email (Jamie, 14 Dec 2026) ----------

/** Builds the month-end message for Sam, Jamie or the finished state. Jamie's reads salaries from his sheet. */
export async function payRunMessage(run: PayRun, forWho: PayRunAudience): Promise<{ text: string; blocks: unknown[] }> {
  const claims = await claimsByIds(run.claimIds);
  const waiting = forWho === "done" ? [] : waitingClaims(await unpaidCompletedClaims());
  const email = forWho === "sam" ? APPROVER_EMAIL : PAYROLL_SENDER_EMAIL;
  let payroll: { payroll: Payroll | null; error: string | null; sheetUrl: string } | null = null;
  if (forWho === "jamie") {
    try {
      payroll = { payroll: buildPayroll(await readTeam(), run.id, claims, run.bonuses ?? []), error: null, sheetUrl: PAYROLL_SHEET_URL };
    } catch (err) {
      report(err, "payroll.read_team", { runId: run.id });
      payroll = { payroll: null, error: googleError(err), sheetUrl: PAYROLL_SHEET_URL };
    }
  }
  return payRunBlocks(run, claims, payRunLinks(email, run.id), forWho, waiting, payroll);
}

function googleError(err: unknown): string {
  const e = err as { response?: { status?: number; data?: { error?: { message?: string } | string } }; message?: string };
  const data = e.response?.data?.error;
  const msg = typeof data === "string" ? data : data?.message;
  return [e.response?.status, msg ?? e.message ?? String(err)].filter(Boolean).join(" ").slice(0, 300);
}

/**
 * Jamie pressed "Approve and email Lambert Chapman": rebuild the figures fresh, send the email from his
 * address, mark the overtime paid, then log the month in the sheet's History tab. A second press can't send twice.
 */
export async function sendPayroll(runId: string, actor: Actor): Promise<{ run: PayRun; historyNote: string }> {
  const started = await startPayrollEmail(runId, actor);
  let payroll: Payroll;
  let messageId: string;
  try {
    const claims = await claimsByIds(started.claimIds);
    payroll = buildPayroll(await readTeam(), runId, claims, started.bonuses ?? []);
    if (!payroll.lines.length) throw new UserError("Nobody is on the Team tab for this month, so nothing was sent.");
    messageId = await sendPayrollEmail(emailContent(payroll));
  } catch (err) {
    const msg = err instanceof UserError ? err.message : googleError(err);
    await releasePayrollEmail(runId, actor, msg);
    throw err;
  }
  const run = await markPayRunSent(runId, actor, Date.now(), { messageId, totalPence: payroll.totalPence });
  let historyNote = "Added to the History tab.";
  try {
    if ((await appendHistory(payroll, londonParts(Date.now()).date)) === "already_there") historyNote = "That month was already in the History tab, so it wasn't added again.";
  } catch (err) {
    report(err, "payroll.history", { runId });
    historyNote = `The email went, but adding it to the History tab failed (${googleError(err)}). Please add it by hand.`;
  }
  return { run, historyNote };
}
