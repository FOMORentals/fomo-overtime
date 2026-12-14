/** Shapes stored in Firestore (collections prefixed ot_). Money is whole pence. Instants are UTC ms. */

export type SlotStatus = "open" | "full" | "cancelled" | "completed";
export type Route = "paid" | "early_finish";
export type ClaimStatus = "confirmed" | "withdrawn" | "cancelled" | "completed";

export const SLOT_KINDS = ["Early opening", "Late closing", "Weekend opening", "Weekend closing", "Other"] as const;
/** Slots are a single time (Sam, 6 Nov): the end is set this many minutes after the start, for clash checks and calendars. */
export const SLOT_MINUTES = 30;

export interface SlotInput {
  kind: string;
  title: string; // client / job name, e.g. "Andrew Berekdar"
  rentmanJob: string; // digits or ""
  details: string;
  date: string; // YYYY-MM-DD London
  startTime: string; // HH:MM
  endTime: string; // HH:MM (≤ start means past midnight)
  feePence: number; // 0 = Free
  spaces: number;
  leaveEarlyAt: string | null; // HH:MM, only on slots starting before 09:00
}

export interface Slot extends SlotInput {
  id: string;
  startAt: number;
  endAt: number;
  status: SlotStatus;
  claimedCount: number;
  postedBy: string; // Slack user id
  postedByName: string;
  createdAt: number;
  updatedAt: number;
  channel: string | null;
  messageTs: string | null;
  repostedAt: number | null;
  unclaimedAlertAt: number | null;
  /** The slot's updatedAt last written to the shared team calendar (missing on older slots). */
  teamCalendarSyncedAt?: number | null;
  /**
   * Posted after it happened (Sam, 1 Dec 2026): marked "Already worked" with only an "I worked this" button.
   * No reminders or reposts, and the 15-minute check never closes it (missing on older slots).
   */
  pastShift?: boolean;
}

/** Late-recorded paid shifts wait for Sam (or Jamie for Sam's own) before they count (Jamie, 1 Dec 2026). */
export type Approval = "waiting" | "approved" | "left_out";

export interface Claim {
  id: string; // `${slotId}_${userId}`
  slotId: string;
  userId: string;
  email: string;
  name: string;
  route: Route;
  amountPence: number;
  status: ClaimStatus;
  claimedAt: number;
  withdrawnAt: number | null;
  /** Copied from the slot so lists and month-end work without joins. */
  date: string;
  startAt: number;
  endAt: number;
  slotLabel: string;
  flagged: boolean;
  flagReason: string | null;
  paidRunId: string | null;
  calendarEventId: string | null;
  calendarError: string | null;
  reminderDayBeforeAt: number | null;
  reminderHourBeforeAt: number | null;
  /** Give away: offered to this colleague, waiting for them to accept (missing on older claims). */
  offerTo?: string | null;
  offerToName?: string | null;
  offerAt?: number | null;
  /** A freelancer (not on Slack) assigned by the poster or an admin. Paid outside payroll: no DMs, reminders or pay run. */
  freelancer?: boolean;
  /** Freelancer invites: the staff member whose calendar sends the Google invite (whoever assigned them). */
  invitedBy?: string | null;
  /** Set on the old claim when someone else took it over. */
  swappedTo?: string | null;
  /** Recorded with "I worked this" on a slot posted after the event (missing on older claims). */
  late?: boolean;
  /** Only on late paid shifts; null or missing means it counts as usual. */
  approval?: Approval | null;
  decidedBy?: string | null;
  decidedAt?: number | null;
  /** The approval DM to Sam or Jamie, so it can be updated when it's decided anywhere. */
  approvalMsg?: { channel: string; ts: string } | null;
}

export interface PayRun {
  id: string; // YYYY-MM of pay day
  createdAt: number;
  status: "awaiting_sam" | "awaiting_jamie" | "sent";
  claimIds: string[];
  totalPence: number;
  /** Overtime dated before this day (YYYY-MM-DD) is in this run: paid a month behind from Jan 2027. Missing on older runs. */
  coversBefore?: string;
  approvedBy: string | null;
  approvedAt: number | null;
  sentBy: string | null;
  sentAt: number | null;
  /** Added by Sam or Jamie on the month-end summary (14 Dec 2026). Missing on older runs. */
  bonuses?: Bonus[];
  /** Approve and email (14 Dec 2026): set while the email is going, so a double press can't send it twice. */
  emailingAt?: number | null;
  /** The payroll email to Lambert Chapman: when it went, Gmail's message id and the grand total (salaries + overtime + bonuses). */
  emailedAt?: number | null;
  emailMessageId?: string | null;
  emailTotalPence?: number | null;
  /** Payroll email failure to show Jamie, e.g. the Team tab couldn't be read. */
  payrollError?: string | null;
}

export interface Bonus {
  id: string;
  name: string;
  email: string;
  amountPence: number;
  reason: string;
  addedBy: string;
  addedAt: number;
}
