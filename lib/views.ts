/** Slack Block Kit layouts. Pure functions (tested in views.test.ts). */
import { counts, money, offersEarlyFinish, pairedSlotWarnings, spacesLeft, timeInsteadLabel, totalsByPerson } from "./rules";
import { addDays, addMinutesToTime, londonParts, monthLabel, parseTime, prettyDate } from "./time";
import { gbp, PAYROLL_TO, payrollPreviewText, type Payroll } from "./payroll";
import { STAFF } from "./staff";
import { SLOT_KINDS, SLOT_MINUTES, type Claim, type PayRun, type Slot } from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Block = Record<string, any>;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Slots are a single time now (Sam, 6 Nov). */
export function timeRange(s: Pick<Slot, "startTime">) {
  return s.startTime;
}

/** One line, like the old Slack posts: "EARLY OPENING · Tue 10 Nov · 05:40–06:10 · £50 · Andrew Berekdar · 11887" */
export function slotLine(s: Slot): string {
  return [s.kind.toUpperCase(), prettyDate(s.date), timeRange(s), money(s.feePence), esc(s.title), s.rentmanJob ? `#${s.rentmanJob}` : ""]
    .filter(Boolean)
    .join(" · ");
}

export function slotMessage(s: Slot, claims: Claim[], appUrl: string): { text: string; blocks: Block[] } {
  if (s.pastShift) return pastSlotMessage(s, claims);
  const active = claims.filter((c) => c.status === "confirmed" || c.status === "completed");
  const closed = s.status === "cancelled" || s.status === "completed";
  const head = s.status === "cancelled" ? `~${slotLine(s)}~  *CANCELLED*` : `*${slotLine(s)}*`;
  const lines: string[] = [head];
  if (s.details) lines.push(esc(s.details));
  // Only while someone can still pick it: on a taken or finished slot it read as if the claim had changed (Louis, 9 Nov).
  const left = spacesLeft(s);
  if (offersEarlyFinish(s) && !closed && left > 0)
    lines.push(s.leaveEarlyAt ? `:sunrise: Option to work the time instead of being paid, and *leave at ${s.leaveEarlyAt}*.` : ":sunrise: Option to work the time instead of being paid.");
  const who = active.map((c) => `${c.freelancer ? `${esc(c.name)} (freelancer)` : `<@${c.userId}>`}${c.route === "early_finish" ? ` (${timeInsteadLabel(s)})` : ""}`).join(", ");
  let status: string;
  if (s.status === "cancelled") status = "Cancelled";
  else if (s.status === "completed") status = active.length ? `Done: ${who}` : "Done, nobody claimed it";
  else if (left === 0) status = `:white_check_mark: Covered by ${who}`;
  else status = `${active.length ? `Claimed by ${who}. ` : ""}*${left} of ${s.spaces} ${s.spaces === 1 ? "space" : "spaces"} left*`;

  const blocks: Block[] = [
    { type: "section", text: { type: "mrkdwn", text: lines.join("\n") } },
    { type: "context", elements: [{ type: "mrkdwn", text: `${status}  ·  posted by <@${s.postedBy}>` }] },
  ];
  if (!closed) {
    const elements: Block[] = [];
    if (left > 0) elements.push({ type: "button", style: "primary", text: { type: "plain_text", text: "Claim" }, action_id: "claim", value: s.id });
    if (active.length) {
      elements.push({ type: "button", text: { type: "plain_text", text: "Give away" }, action_id: "give_away", value: s.id });
      elements.push({ type: "button", text: { type: "plain_text", text: "Withdraw" }, action_id: "withdraw", value: s.id });
    }
    elements.push({
      type: "overflow",
      action_id: "manage",
      options: [
        { text: { type: "plain_text", text: "Edit" }, value: `edit:${s.id}` },
        ...(left > 0 ? [{ text: { type: "plain_text", text: "Assign to a freelancer" }, value: `assign:${s.id}` }] : []),
        ...(active.some((c) => c.freelancer) ? [{ text: { type: "plain_text", text: "Remove freelancer" }, value: `unassign:${s.id}` }] : []),
        { text: { type: "plain_text", text: "Cancel slot" }, value: `cancel:${s.id}` },
      ],
    });
    blocks.push({ type: "actions", elements });
  }
  void appUrl;
  return { text: slotLine(s).replace(/\*/g, ""), blocks };
}

/**
 * An "Already worked" post (Sam, 1 Dec 2026): only "I worked this" (and Undo for your own), no Claim, Give away or
 * Withdraw. It stays open for presses; the 15-minute check never closes it.
 */
export function pastSlotMessage(s: Slot, claims: Claim[]): { text: string; blocks: Block[] } {
  const active = claims.filter((c) => c.status === "confirmed" || c.status === "completed");
  const cancelled = s.status === "cancelled";
  const head = cancelled ? `~${slotLine(s)}~  *CANCELLED*` : `*${slotLine(s)}*`;
  const lines = [":rewind: *Already worked* (recorded after the event)", head];
  if (s.details) lines.push(esc(s.details));
  const left = spacesLeft(s);
  const who = active.map((c) => `${c.freelancer ? `${esc(c.name)} (freelancer)` : `<@${c.userId}>`}${c.route === "early_finish" ? ` (${timeInsteadLabel(s)})` : ""}`).join(", ");
  let status: string;
  if (cancelled) status = "Cancelled";
  else if (!active.length) status = `Did you work it? Press *I worked this* (${s.spaces} ${s.spaces === 1 ? "person" : "people"})`;
  else status = `Worked by ${who}${left > 0 ? `. *${left} of ${s.spaces} still to press I worked this*` : ""}`;
  const blocks: Block[] = [
    { type: "section", text: { type: "mrkdwn", text: lines.join("\n") } },
    { type: "context", elements: [{ type: "mrkdwn", text: `${status}  ·  posted by <@${s.postedBy}>` }] },
  ];
  if (!cancelled) {
    const elements: Block[] = [];
    if (left > 0) elements.push({ type: "button", style: "primary", text: { type: "plain_text", text: "I worked this" }, action_id: "worked", value: s.id });
    if (active.some((c) => !c.freelancer)) elements.push({ type: "button", text: { type: "plain_text", text: "Undo mine" }, action_id: "unworked", value: s.id });
    elements.push({
      type: "overflow",
      action_id: "manage",
      options: [
        { text: { type: "plain_text", text: "Edit" }, value: `edit:${s.id}` },
        ...(left > 0 ? [{ text: { type: "plain_text", text: "Assign to a freelancer" }, value: `assign:${s.id}` }] : []),
        ...(active.some((c) => c.freelancer) ? [{ text: { type: "plain_text", text: "Remove freelancer" }, value: `unassign:${s.id}` }] : []),
        { text: { type: "plain_text", text: "Cancel slot" }, value: `cancel:${s.id}` },
      ],
    });
    blocks.push({ type: "actions", elements });
  }
  return { text: `Already worked: ${slotLine(s)}`.replace(/\*/g, ""), blocks };
}

/** "I worked this" on a paid slot: Paid (needs Sam's OK) or Time instead, as when claiming. */
export function workedRouteModal(s: Slot, approverName: string): Block {
  return {
    type: "modal",
    callback_id: "worked_form",
    private_metadata: s.id,
    title: { type: "plain_text", text: "I worked this" },
    submit: { type: "plain_text", text: "Record it" },
    close: { type: "plain_text", text: "Back" },
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `*${slotLine(s)}*` } },
      {
        type: "input",
        block_id: "route",
        label: { type: "plain_text", text: "How did you do it?" },
        element: {
          type: "radio_buttons",
          action_id: "v",
          initial_option: { text: { type: "mrkdwn", text: `*Paid overtime* (${money(s.feePence)})` }, value: "paid" },
          options: [
            { text: { type: "mrkdwn", text: `*Paid overtime* (${money(s.feePence)})` }, value: "paid" },
            {
              text: { type: "mrkdwn", text: s.leaveEarlyAt ? `*Worked the time instead*: left at *${s.leaveEarlyAt}*, no extra pay` : "*Worked the time instead*: took the time back, no extra pay" },
              value: "early_finish",
            },
          ],
        },
        hint: { type: "plain_text", text: `Paid overtime recorded after the event counts once ${approverName} approves it.` },
      },
    ],
  };
}

/** Overlap warning before recording a past shift. */
export function workedClashModal(slot: Slot, route: string, other: Slot | null, warning: string): Block {
  return {
    type: "modal",
    callback_id: "worked_clash",
    private_metadata: `${slot.id}|${route}`,
    title: { type: "plain_text", text: "Already booked" },
    submit: { type: "plain_text", text: "Yes, record both" },
    close: { type: "plain_text", text: "No, leave it" },
    blocks: [{ type: "section", text: { type: "mrkdwn", text: `:warning: ${warning}${other ? `\nAlready on: *${slotLine(other)}*` : ""}\nThis one: *${slotLine(slot)}*` } }],
  };
}

/** DM to the person once they've pressed "I worked this". */
export function workedConfirmation(s: Slot, c: Claim, approverName: string): string {
  const parts = [`:white_check_mark: Recorded: you worked *${slotLine(s)}*.`];
  if (c.route === "early_finish") parts.push(s.leaveEarlyAt ? `You worked the time and left at ${s.leaveEarlyAt} (no extra pay).` : "You worked the time instead of being paid (no extra pay).");
  if (c.approval === "waiting") parts.push(`${money(c.amountPence)} counts once ${approverName} approves it. It shows as *waiting for approval* on your Home tab until then, and I'll message you when it's done.`);
  else if (c.amountPence > 0) parts.push(`${money(c.amountPence)} is in your overtime for ${monthLabel(s.date.slice(0, 7))}.`);
  parts.push("Pressed it by mistake? Press *Undo mine* on the post.");
  return parts.join("\n");
}

/** The approval DM to Sam (or Jamie for Sam's own). Redrawn whenever its state changes. */
export function approvalMessage(s: Pick<Slot, "id"> | null, c: Claim): { text: string; blocks: Block[] } {
  void s;
  const what = `${esc(c.name)} recorded *${prettyDate(c.date)} ${londonParts(c.startAt).time} · ${esc(c.slotLabel)}* after the event, as paid overtime (${money(c.amountPence)}).`;
  const gone = c.status !== "confirmed" && c.status !== "completed";
  let state: string | null = null;
  if (gone) state = `:leftwards_arrow_with_hook: ${c.status === "cancelled" ? "The slot was cancelled" : `${esc(c.name)} undid it`}, so there's nothing to approve.`;
  else if (c.approval === "approved") state = `:white_check_mark: Approved by ${esc(c.decidedBy ?? "an admin")}. It's in the next month-end summary.`;
  else if (c.approval === "left_out") state = `:no_entry_sign: Left out of pay by ${esc(c.decidedBy ?? "an admin")}.`;
  else if (c.approval !== "waiting") state = c.route === "early_finish" ? "It's now time instead (no extra pay), so it doesn't need approval." : "It no longer needs approval.";
  const blocks: Block[] = [{ type: "section", text: { type: "mrkdwn", text: `:rewind: ${what}` } }];
  if (state) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: state }] });
  else {
    blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: "It doesn't count until you approve it. Anything still waiting at month end is listed under *Still to approve* and goes in the next summary once approved." }] });
    blocks.push({
      type: "actions",
      elements: [
        { type: "button", style: "primary", text: { type: "plain_text", text: "Approve" }, action_id: "approve_late", value: c.id },
        { type: "button", style: "danger", text: { type: "plain_text", text: "Leave out" }, action_id: "leave_out_late", value: c.id },
      ],
    });
  }
  return { text: `Approve overtime: ${c.name}, ${c.slotLabel}, ${money(c.amountPence)}`, blocks };
}

/** DM to the person when their late shift is approved or left out. */
export function decisionMessage(c: Claim): string {
  const shift = `*${prettyDate(c.date)} · ${esc(c.slotLabel)}*`;
  return c.approval === "approved"
    ? `:white_check_mark: ${esc(c.decidedBy ?? "Sam")} approved your overtime on ${shift}. ${money(c.amountPence)} is in your overtime for ${monthLabel(c.date.slice(0, 7))}.`
    : `:no_entry_sign: ${esc(c.decidedBy ?? "Sam")} left your overtime on ${shift} out of pay. Message them if you think that's wrong.`;
}

function opt(text: string, value = text) {
  return { text: { type: "plain_text", text }, value };
}

/**
 * The post form. `today` (London) decides whether the "I worked this too" tick box shows: only on a new post
 * whose date is today or earlier (the date picker redraws the form when it changes).
 */
export function slotModal(existing: Slot | null, defaultDate: string, today = defaultDate, chosenDate = existing?.date ?? defaultDate): Block {
  const v = existing;
  const input = (block_id: string, label: string, element: Block, optional = false, hint?: string) => ({
    type: "input",
    block_id,
    optional,
    label: { type: "plain_text", text: label },
    element: { ...element, action_id: "v" },
    ...(hint ? { hint: { type: "plain_text", text: hint } } : {}),
  });
  return {
    type: "modal",
    callback_id: "slot_form",
    private_metadata: v?.id ?? "",
    title: { type: "plain_text", text: v ? "Edit overtime" : "Post overtime" },
    submit: { type: "plain_text", text: v ? "Save" : "Post" },
    close: { type: "plain_text", text: "Cancel" },
    blocks: [
      input("kind", "Type", {
        type: "static_select",
        // An older slot may carry a type that's since been retired; keep it selectable when editing.
        options: [...SLOT_KINDS, ...(v && !(SLOT_KINDS as readonly string[]).includes(v.kind) ? [v.kind] : [])].map((k) => opt(k)),
        initial_option: opt(v?.kind ?? "Early opening"),
      }),
      input("title", "Client / job", { type: "plain_text_input", initial_value: v?.title ?? "", placeholder: { type: "plain_text", text: "e.g. Andrew Berekdar" } }),
      { ...input("date", "Date", { type: "datepicker", initial_date: v?.date ?? defaultDate }, false, v?.pastShift ? "Already worked: the time has to be in the past." : "A shift that's already happened can be posted too."), dispatch_action: !v },
      input("startTime", "Time", { type: "plain_text_input", initial_value: v?.startTime ?? "", placeholder: { type: "plain_text", text: "e.g. 05:40 or 17:35" } }, false, "24-hour clock, to the minute."),
      input("fee", "Fee", { type: "plain_text_input", initial_value: v ? (v.feePence ? String(v.feePence / 100) : "Free") : "25" }, false, "Pounds, e.g. 25, or Free"),
      input("spaces", "People needed", { type: "number_input", is_decimal_allowed: false, min_value: "1", max_value: "10", initial_value: String(v?.spaces ?? 1) }),
      input(
        "leaveEarlyAt",
        "Leave time if they work it (optional)",
        { type: "plain_text_input", initial_value: v?.leaveEarlyAt ?? "", placeholder: { type: "plain_text", text: "e.g. 15:30" } },
        true,
        "Anyone claiming a paid slot can choose to work the time instead of being paid. For slots before 9am you can add the time they'd leave.",
      ),
      input("details", "Notes", { type: "plain_text_input", multiline: true, initial_value: v?.details ?? "" }, true),
      ...(!v && chosenDate <= today
        ? [
            input(
              "workedToo",
              "Already happened?",
              { type: "checkboxes", options: [{ text: { type: "mrkdwn", text: "*I worked this too*" }, value: "yes" }] },
              true,
              "If the time has passed, it's posted as already worked. Tick this if you were on it; anyone else on it presses I worked this on the post.",
            ),
          ]
        : []),
    ],
  };
}

/** Read the modal's submitted values. */
export function readSlotForm(values: Record<string, Record<string, any>>) {
  const g = (b: string) => values[b]?.v;
  return {
    kind: g("kind")?.selected_option?.value ?? "Other",
    title: (g("title")?.value ?? "").trim(),
    rentmanJob: "",
    details: (g("details")?.value ?? "").trim(),
    date: g("date")?.selected_date ?? "",
    startTimeRaw: (g("startTime")?.value ?? "").trim(),
    startTime: parseTime(g("startTime")?.value) ?? "",
    endTime: addMinutesToTime(parseTime(g("startTime")?.value) ?? "00:00", SLOT_MINUTES),
    feeRaw: g("fee")?.value ?? "",
    spaces: Number(g("spaces")?.value ?? 1),
    leaveEarlyAtRaw: (g("leaveEarlyAt")?.value ?? "").trim(),
    leaveEarlyAt: parseTime(g("leaveEarlyAt")?.value),
    workedToo: (g("workedToo")?.selected_options ?? []).some((o: { value: string }) => o.value === "yes"),
  };
}

export function routeModal(s: Slot): Block {
  return {
    type: "modal",
    callback_id: "route_form",
    private_metadata: s.id,
    title: { type: "plain_text", text: "Claim overtime" },
    submit: { type: "plain_text", text: "Claim" },
    close: { type: "plain_text", text: "Back" },
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `*${slotLine(s)}*` } },
      {
        type: "input",
        block_id: "route",
        label: { type: "plain_text", text: "How do you want to do it?" },
        element: {
          type: "radio_buttons",
          action_id: "v",
          initial_option: { text: { type: "mrkdwn", text: `*Paid overtime* (${money(s.feePence)}): work the slot only` }, value: "paid" },
          options: [
            { text: { type: "mrkdwn", text: `*Paid overtime* (${money(s.feePence)}): work the slot only` }, value: "paid" },
            {
              text: {
                type: "mrkdwn",
                text: s.leaveEarlyAt
                  ? `*Work the time instead*: start at ${s.startTime} and leave at *${s.leaveEarlyAt}*, no extra pay`
                  : "*Work the time instead*: take the time back rather than being paid, no extra pay",
              },
              value: "early_finish",
            },
          ],
        },
      },
    ],
  };
}

/** DM when an admin switches someone's shift between Paid and Time instead. */
export function routeSwitchMessage(s: Slot, c: Claim, by: string): string {
  const now =
    c.route === "early_finish"
      ? `It's now *time instead* (no extra pay)${s.leaveEarlyAt ? `, so you *leave at ${s.leaveEarlyAt}*` : ""}.`
      : `It's now *paid*: ${money(c.amountPence)} goes in your overtime for ${monthLabel(s.date.slice(0, 7))}.`;
  return `:arrows_counterclockwise: ${esc(by)} changed your overtime on *${slotLine(s)}*. ${now} Your calendar has been updated.`;
}

export function claimConfirmation(s: Slot, c: Claim, calendarBusy: boolean): string {
  const parts = [`You're down for *${slotLine(s)}*.`];
  if (c.route === "early_finish") parts.push(s.leaveEarlyAt ? `You chose to work the time and *leave at ${s.leaveEarlyAt}* (no extra pay).` : "You chose to work the time instead of being paid (no extra pay).");
  else if (c.amountPence > 0) parts.push(`${money(c.amountPence)} will be added to your overtime for ${monthLabel(s.date.slice(0, 7))}.`);
  parts.push("It's in your Google Calendar, and I'll remind you at 5pm the day before.");
  if (calendarBusy) parts.push(":warning: Heads up: your calendar already has something else at that time.");
  parts.push("Can't make it? Press *Give away* on the post to hand it to a colleague, or *Withdraw*. Withdrawing up to 48 hours before is fine; after that Sam gets told.");
  return parts.join("\n");
}

/**
 * Bump this whenever the buttons or menu on a slot post change. The next cron run then
 * rebuilds every upcoming post, so older posts get the new options too.
 */
export const POST_LAYOUT = 3;

/** Put a freelancer (not on Slack) on a slot. */
export function assignModal(s: Slot): Block {
  return {
    type: "modal",
    callback_id: "assign_form",
    private_metadata: s.id,
    title: { type: "plain_text", text: "Assign to a freelancer" },
    submit: { type: "plain_text", text: "Assign" },
    close: { type: "plain_text", text: "Back" },
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `*${slotLine(s)}*` } },
      {
        type: "input",
        block_id: "name",
        label: { type: "plain_text", text: "Freelancer's name" },
        element: { type: "plain_text_input", action_id: "v", placeholder: { type: "plain_text", text: "e.g. Eden" } },
        hint: { type: "plain_text", text: "Shows on the post and the team calendar. Freelancers are paid outside the overtime payroll, so this isn't counted at month end." },
      },
      {
        type: "input",
        block_id: "email",
        optional: true,
        label: { type: "plain_text", text: "Their email (for a calendar invite)" },
        element: { type: "email_text_input", action_id: "v", placeholder: { type: "plain_text", text: "eden@example.com" } },
        hint: { type: "plain_text", text: "Optional. Google sends them an invite from your calendar, plus updates if the slot changes or is cancelled." },
      },
    ],
  };
}

/** Choose which freelancer to take off a slot. */
export function unassignModal(s: Slot, freelancers: Claim[]): Block {
  return {
    type: "modal",
    callback_id: "unassign_form",
    private_metadata: s.id,
    title: { type: "plain_text", text: "Remove freelancer" },
    submit: { type: "plain_text", text: "Remove" },
    close: { type: "plain_text", text: "Back" },
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `*${slotLine(s)}*` } },
      {
        type: "input",
        block_id: "who",
        label: { type: "plain_text", text: "Who's no longer doing it?" },
        element: {
          type: "static_select",
          action_id: "v",
          options: freelancers.map((c) => opt(c.name.slice(0, 70), c.id)),
          ...(freelancers.length === 1 ? { initial_option: opt(freelancers[0].name.slice(0, 70), freelancers[0].id) } : {}),
        },
      },
    ],
  };
}

/** Give away: pick the colleague. */
export function giveModal(s: Slot): Block {
  return {
    type: "modal",
    callback_id: "give_form",
    private_metadata: s.id,
    title: { type: "plain_text", text: "Give away" },
    submit: { type: "plain_text", text: "Offer it" },
    close: { type: "plain_text", text: "Back" },
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `*${slotLine(s)}*` } },
      {
        type: "input",
        block_id: "to",
        label: { type: "plain_text", text: "Who are you giving it to?" },
        element: { type: "users_select", action_id: "v", placeholder: { type: "plain_text", text: "Pick a colleague" } },
        hint: { type: "plain_text", text: "They get a message to accept. You stay on it until they do." },
      },
    ],
  };
}

/** The DM a colleague gets when someone offers them a slot. */
export function offerMessage(s: Slot, from: Pick<Claim, "userId" | "name" | "route">): { text: string; blocks: Block[] } {
  const value = `${s.id}|${from.userId}`;
  const leave = from.route === "early_finish" ? ` They chose to work the time instead of being paid${s.leaveEarlyAt ? ` (leave at ${s.leaveEarlyAt})` : ""}, and you'd do the same.` : "";
  const text = `${from.name} would like to give you *${slotLine(s)}*.${leave}`;
  return {
    text: text.replace(/\*/g, ""),
    blocks: [
      { type: "section", text: { type: "mrkdwn", text } },
      {
        type: "actions",
        elements: [
          { type: "button", style: "primary", text: { type: "plain_text", text: "Take it" }, action_id: "swap_accept", value },
          { type: "button", text: { type: "plain_text", text: "No thanks" }, action_id: "swap_decline", value },
        ],
      },
    ],
  };
}

/** Monday round-up for #rentals_overtime: every slot this week and who's on it. */
export function roundupMessage(week: Slot[], claims: Claim[]): { text: string; blocks: Block[] } {
  if (!week.length) {
    const text = ":calendar: *Overtime this week:* nothing posted yet. Use `/overtime` to post a slot.";
    return { text, blocks: [{ type: "section", text: { type: "mrkdwn", text } }] };
  }
  let open = 0;
  const lines = week.map((s) => {
    const on = claims.filter((c) => c.slotId === s.id && (c.status === "confirmed" || c.status === "completed"));
    const left = Math.max(0, s.spaces - on.length);
    open += left;
    const who = on.map((c) => c.name).join(", ");
    const state = s.pastShift
      ? `already worked${who ? ` · ${who}` : ""}`
      : left > 0 ? `*OPEN${s.spaces > 1 ? ` (${left} of ${s.spaces})` : ""}*${who ? ` · ${who}` : ""}` : who;
    if (s.pastShift) open -= left;
    return `• ${slotLine(s)} · ${state}`;
  });
  const footer = open
    ? `:raising_hand: ${open} ${open === 1 ? "space is" : "spaces are"} still open. Press *Claim* on the post or on the Overtime app's Home tab.`
    : ":white_check_mark: Everything's covered.";
  const text = `:calendar: *Overtime this week*\n${lines.join("\n")}\n\n${footer}`;
  return { text: text.slice(0, 3000), blocks: [{ type: "section", text: { type: "mrkdwn", text: text.slice(0, 2990) } }] };
}

function claimLine(c: Claim, showPay = true) {
  const p = londonParts(c.startAt);
  const pay = c.route === "early_finish" ? "time instead" : money(c.amountPence);
  const state = c.paidRunId
    ? "paid"
    : c.approval === "waiting" ? "waiting for approval"
    : c.flagged ? `left out: ${c.flagReason ?? ""}`
    : c.status === "completed" ? (c.late ? "done, recorded after" : "done") : "upcoming";
  return `• ${prettyDate(c.date)} ${p.time} · ${esc(c.slotLabel)}${showPay ? ` · ${pay}` : ""} · _${state}_`;
}

export function homeView(opts: {
  name: string;
  /** Signed admin-page link, only for admins. */
  adminUrl: string | null;
  mine: Claim[];
  openSlots: Slot[];
  now: number;
}): Block {
  const { mine, openSlots, now } = opts;
  const upcoming = mine.filter((c) => c.status === "confirmed" && c.endAt > now);
  const counted = mine.filter((c) => c.status === "completed" || (c.status === "confirmed" && c.endAt <= now));
  const thisMonth = londonParts(now).date.slice(0, 7);
  const months = [...new Set(counted.map((c) => c.date.slice(0, 7)))].sort().reverse().slice(0, 4);
  if (!months.includes(thisMonth)) months.unshift(thisMonth);

  const blocks: Block[] = [
    { type: "header", text: { type: "plain_text", text: `Hi ${opts.name}, here's your overtime` } },
    {
      type: "actions",
      elements: [
        { type: "button", style: "primary", text: { type: "plain_text", text: "Post overtime" }, action_id: "open_post" },
        ...(opts.adminUrl ? [{ type: "button", text: { type: "plain_text", text: "Admin page" }, url: opts.adminUrl, action_id: "admin_link" }] : []),
      ],
    },
    { type: "divider" },
    { type: "section", text: { type: "mrkdwn", text: `*Your upcoming overtime*\n${upcoming.length ? upcoming.map((c) => claimLine(c)).join("\n") : "_Nothing booked._"}` } },
    { type: "divider" },
    { type: "section", text: { type: "mrkdwn", text: "*Earnings*" } },
  ];
  for (const m of months) {
    const list = counted.filter((c) => c.date.slice(0, 7) === m && counts(c));
    const total = list.reduce((n, c) => n + c.amountPence, 0);
    const pending = upcoming.filter((c) => c.date.slice(0, 7) === m).reduce((n, c) => n + c.amountPence, 0);
    const waiting = counted.filter((c) => c.date.slice(0, 7) === m && c.approval === "waiting").reduce((n, c) => n + c.amountPence, 0);
    const extra = [pending ? `+ ${money(pending)} booked` : "", waiting ? `+ ${money(waiting)} waiting for approval` : ""].filter(Boolean).join(", ");
    blocks.push({ type: "section", text: { type: "mrkdwn", text: `*${monthLabel(m)}*: ${total ? money(total) : "£0"}${extra ? ` (${extra})` : ""}` } });
    const done = counted.filter((c) => c.date.slice(0, 7) === m);
    if (done.length) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: done.map((c) => claimLine(c)).join("\n").slice(0, 2900) }] });
  }
  blocks.push({ type: "divider" });
  const open = openSlots.filter((s) => s.status === "open" && spacesLeft(s) > 0 && s.startAt > now).slice(0, 15);
  blocks.push({ type: "section", text: { type: "mrkdwn", text: `*Open slots*${open.length ? "" : "\n_None right now._"}` } });
  for (const s of open) {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: slotLine(s) },
      accessory: { type: "button", text: { type: "plain_text", text: "Claim" }, action_id: "claim", value: s.id },
    });
  }
  return { type: "home", blocks: blocks.slice(0, 100) };
}

export type PayRunAudience = "sam" | "jamie" | "done";

/**
 * The month-end message. links: signed admin-page and CSV links for the person receiving it (lib/admin-link.ts).
 * Sam's version never shows salaries. Jamie's shows the whole payroll email (salaries + overtime + bonuses) when
 * the Team tab could be read (14 Dec 2026), with Approve and email.
 */
export function payRunBlocks(
  run: PayRun,
  claims: Claim[],
  links: { admin: string; csv: string },
  forWho: PayRunAudience,
  /** Late paid shifts still waiting for approval: listed, not in the totals (Sam, 1 Dec 2026). */
  waiting: Claim[] = [],
  payroll: { payroll: Payroll | null; error: string | null; sheetUrl: string } | null = null,
): { text: string; blocks: Block[] } {
  const totals = totalsByPerson(claims);
  const warnings = pairedSlotWarnings(claims);
  const bonuses = run.bonuses ?? [];
  const late = (c: Claim) => (c.late ? " · _recorded after the event_" : "");
  const lines = totals.map((t) => `*${t.name}: ${money(t.totalPence)}*\n${t.claims.map((c) => `   ${prettyDate(c.date)} · ${esc(c.slotLabel)} · ${money(c.amountPence)}${late(c)}`).join("\n")}`);
  const showPayroll = forWho !== "sam" && payroll?.payroll;
  const title = showPayroll
    ? `Payroll for ${monthLabel(run.id)}: ${gbp(payroll!.payroll!.totalPence)} total`
    : `Overtime for ${monthLabel(run.id)} payroll: ${money(run.totalPence)} total`;
  const blocks: Block[] = [{ type: "header", text: { type: "plain_text", text: title.slice(0, 150) } }];
  if (showPayroll) {
    const p = payroll!.payroll!;
    blocks.push({ type: "section", text: { type: "mrkdwn", text: payrollPreviewText(p).slice(0, 2900) } });
    if (p.warnings.length) blocks.push({ type: "section", text: { type: "mrkdwn", text: `:warning: ${p.warnings.map(esc).join("\n:warning: ")}`.slice(0, 2900) } });
    blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `Salaries from the Team tab of <${payroll!.sheetUrl}|FOMO Payroll>. Overtime approved by ${run.approvedBy ?? "Sam"} (${money(run.totalPence)}), detail below.` }] });
    blocks.push({ type: "divider" });
  } else if (forWho === "jamie" && payroll?.error) {
    blocks.push({ type: "section", text: { type: "mrkdwn", text: `:warning: Couldn't read salaries from <${payroll.sheetUrl}|FOMO Payroll>: ${esc(payroll.error)}\nHere's the overtime only. Fix the sheet and press *Refresh*, or send it yourself.` } });
  }
  blocks.push({ type: "section", text: { type: "mrkdwn", text: (lines.join("\n\n") || "_No paid overtime to pay this month._").slice(0, 2900) } });
  if (bonuses.length) {
    const removable = forWho !== "done" && run.status !== "sent";
    blocks.push({ type: "section", text: { type: "mrkdwn", text: "*Bonuses*" } });
    for (const b of bonuses.slice(0, 20)) {
      const block: Block = { type: "section", text: { type: "mrkdwn", text: `${esc(b.name)}: ${gbp(b.amountPence)}${b.reason ? ` · ${esc(b.reason)}` : ""} _(added by ${esc(b.addedBy)})_` } };
      if (removable) block.accessory = { type: "button", text: { type: "plain_text", text: "Remove" }, action_id: "payrun_bonus_remove", value: `${run.id}|${b.id}|${forWho}` };
      blocks.push(block);
    }
  }
  if (warnings.length) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `:warning: *Check these* (two paid slots within an hour, normally only one is paid):\n${warnings
          .map((w) => `• ${w.a.name}: ${esc(w.a.slotLabel)} and ${esc(w.b.slotLabel)} on ${prettyDate(w.a.date)}`)
          .join("\n")}`.slice(0, 2900),
      },
    });
  }
  if (waiting.length && forWho !== "done") {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `:hourglass_flowing_sand: *Still to approve* (recorded after the event, not in the totals; once approved they go in the next summary):\n${waiting
          .map((c) => `• ${esc(c.name)}: ${prettyDate(c.date)} · ${esc(c.slotLabel)} · ${money(c.amountPence)}`)
          .join("\n")}`.slice(0, 2900),
      },
    });
  }
  const csvUrl = links.csv;
  const bonusButton = { type: "button", text: { type: "plain_text", text: "Add a bonus" }, action_id: "payrun_bonus", value: `${run.id}|${forWho}` };
  if (forWho === "sam") {
    blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `Covers finished, unpaid overtime up to ${prettyDate(addDays(run.coversBefore ?? londonParts(run.createdAt).date, -1))}${run.coversBefore ? " (overtime is paid a month behind)" : ""}. Fix anything on the <${links.admin}|admin page> first (flag a slot to leave it out), add any bonuses, then approve.` }] });
    blocks.push({ type: "actions", elements: [{ type: "button", style: "primary", text: { type: "plain_text", text: "Approve and send to Jamie" }, action_id: "payrun_approve", value: run.id }, bonusButton] });
  } else if (forWho === "jamie") {
    const elements: Block[] = [];
    if (showPayroll) {
      const total = gbp(payroll!.payroll!.totalPence);
      elements.push({
        type: "button",
        style: "primary",
        text: { type: "plain_text", text: "Approve and email Lambert Chapman" },
        action_id: "payroll_send",
        value: run.id,
        confirm: {
          title: { type: "plain_text", text: "Send payroll?" },
          text: { type: "mrkdwn", text: `This emails ${monthLabel(run.id)} payroll (${total} in total) to ${PAYROLL_TO} from your address, and marks the overtime paid.` },
          confirm: { type: "plain_text", text: "Send it" },
          deny: { type: "plain_text", text: "Not yet" },
        },
      });
    }
    elements.push(bonusButton);
    elements.push({ type: "button", text: { type: "plain_text", text: "Refresh" }, action_id: "payroll_refresh", value: run.id });
    elements.push({ type: "button", text: { type: "plain_text", text: "I sent it myself" }, action_id: "payrun_sent", value: run.id });
    blocks.push({
      type: "context",
      elements: [{ type: "mrkdwn", text: `Approved by ${run.approvedBy}. Changed a salary in the sheet? Press *Refresh*. <${csvUrl}|Overtime CSV>.${run.payrollError ? ` :warning: Last try failed: ${esc(run.payrollError)}` : ""}` }],
    });
    blocks.push({ type: "actions", elements });
  } else if (run.emailedAt) {
    blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `:white_check_mark: Emailed to ${PAYROLL_TO} by ${run.sentBy}${run.emailTotalPence != null ? ` (${gbp(run.emailTotalPence)})` : ""}. Overtime marked paid. <${csvUrl}|CSV>` }] });
  } else {
    blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `:white_check_mark: Sent to payroll by ${run.sentBy}. All marked paid. <${csvUrl}|CSV>` }] });
  }
  return { text: title, blocks };
}

/** Add a bonus to this month's payroll (Sam or Jamie). `ref` is the message to redraw afterwards. */
export function bonusModal(runId: string, ref: { channel: string; ts: string; forWho: PayRunAudience }): Block {
  return {
    type: "modal",
    callback_id: "bonus_form",
    private_metadata: JSON.stringify({ runId, ...ref }),
    title: { type: "plain_text", text: "Add a bonus" },
    submit: { type: "plain_text", text: "Add" },
    close: { type: "plain_text", text: "Back" },
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `Goes in the ${monthLabel(runId)} payroll email to the accountant.` } },
      {
        type: "input",
        block_id: "who",
        label: { type: "plain_text", text: "Who" },
        element: { type: "static_select", action_id: "v", options: STAFF.map((st) => ({ text: { type: "plain_text", text: st.name }, value: st.email })) },
      },
      {
        type: "input",
        block_id: "amount",
        label: { type: "plain_text", text: "Amount (£, before tax)" },
        element: { type: "plain_text_input", action_id: "v", placeholder: { type: "plain_text", text: "e.g. 250" } },
      },
      {
        type: "input",
        block_id: "reason",
        optional: true,
        label: { type: "plain_text", text: "What for" },
        element: { type: "plain_text_input", action_id: "v", placeholder: { type: "plain_text", text: "e.g. Christmas bonus" } },
        hint: { type: "plain_text", text: "Only Sam and Jamie see this. The accountant just gets the amount." },
      },
    ],
  };
}
