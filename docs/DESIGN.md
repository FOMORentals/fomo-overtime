# Overtime tracker: agreed design (5 Nov 2026)

Agreed with Jamie in a grill-me interview on Sam's "Overtime Tracker: Project Brief". Sam's pain points: overtime posted but never claimed; claimed but forgotten; adding up earnings is laborious.

## App card
Approved by Jamie, 24 Nov 2026. #app-requests uses this card to tell which app a request belongs to; a request
for something under "Must never" goes against Jamie's decision, so it goes to Jamie as a proposal. Change it
only with Jamie's OK, in the same pull request as the change.

- **What it's for:** Overtime slots in #rentals_overtime: post, claim, give away; the admin page and CSV; the monthly payroll email to the accountant (Jamie, 14 Dec 2026).
- **Who uses it:** The whole team; admins Sam and Jamie.
- **Must never:** Change what anyone is paid; let someone claim a slot for someone else.
- **Belongs elsewhere:** Rotas and holidays (not an app yet).

## Design

**Where it lives.** Slack (#rentals_overtime), because that's where the team already works. A small web page (`/admin`) is only for Sam and Jamie: monthly view, flagging, CSV. They open it from a signed link in the Slack app (no separate login).

**Who.** Sam, Louis, Rosie, Will, Margarita, plus Jamie. Admins: Sam and Jamie. Matched by fomorentals.co.uk email (`lib/staff.ts`).

**Posting.** Anyone runs `/overtime` (or "Post overtime" on the app's Home tab): type (Early opening, Late closing, Weekend opening, Weekend closing, Other), client/job, date, a single time typed to the minute (e.g. 17:35; Sam, 6 Nov: no end time and no Rentman number, slots count as 30 minutes for clash checks and calendars), fee in £ or Free, people needed, notes, and for slots starting before 9am an optional leave-early time. The slot is posted to the channel with Claim / Withdraw buttons and an Edit / Cancel menu (poster or admin).

**Free slots.** Sam: "Free are unpaid overtime opportunities, mostly between 8am and 7pm, or before or after other overtime slots" (only the first of two back-to-back slots is paid). So any time is allowed, the poster sets the fee, and INCLUDED is treated as Free. Two paid slots one person does within an hour of each other are flagged in the month-end summary for Sam to check, unless they overlap (18 Nov 2026, Jamie, via #app-requests: overlapping slots someone confirmed are both paid as posted and not flagged).

**Claiming.** One click, first come first served (transaction: two people can't take the last space). Overlapping overtime is a warning, not a block (18 Nov 2026, Jamie, via #app-requests; replaces "Overlapping overtime is blocked", 5 Nov): the person sees "You already have overtime booked at that time. Are you sure?" and can press *Yes, claim both*. They are then on both slots, each paid at its posted fee, each its own event in their calendar and on the team calendar. The same warning and confirm applies when taking a slot someone gives away. Audit rows note `clashConfirmed`. A busy Google Calendar is a warning only. On slots with a leave-early time the person chooses Paid, or Leave early (£0, calendar runs from arrival to the leave time).

**Calendar.** Event added to the person's Google Calendar on claim (service account with domain-wide delegation, one approval for the domain), updated on edits, removed on withdraw/cancel.

**Reminders.** DM at 5pm the day before; also 1 hour before for starts before 8am. Unclaimed slots: reposted in the channel at noon two days before; Sam and the poster DM'd at 4pm the same day if still empty.

**Work the time instead (6 Nov, Sam).** Anyone claiming a paid slot chooses Paid, or work the time instead (£0). The poster can optionally add a leave time for slots before 9am, which then goes in the choice and the calendar. Free slots skip the choice. The post shows the option only while a space is still open; once taken, the name shows "(working the time instead)" if that was picked, otherwise it is paid (9 Nov, Louis).

**Admins can switch Paid and Time instead (23 Nov 2026, Jamie, via #app-requests from Sam).** On the admin page each team member's shift on a paid slot has a *Switch to Paid* / *Switch to Time instead* button. Paid uses the slot's posted fee; Time instead is £0 and, where the slot has a leave time, the calendar runs to it. The person gets a Slack DM, their calendar, the slot post and their Home tab are updated, and the switch is logged (`claim.switch_route`, who and when). Allowed until Jamie presses "Sent to payroll", then locked. Free slots and freelancer rows have no switch. If a month-end summary not yet sent includes the shift and it becomes Time instead, it is taken out of that summary and its total lowered; a shift switched to Paid after the summary was made goes in the next month's summary.

**Freelancers (9 Nov, Louis).** The poster or an admin can pick "Assign to a freelancer" on a post's ⋮ menu and type a name (e.g. Eden). It takes a space like a claim and shows on the post, the team calendar and the round-up, marked "(freelancer)". Freelancers aren't on Slack, so they get no DMs or reminders. An optional email (added 9 Nov, Jamie) sends them a Google Calendar invite from the assigner's own calendar (sendUpdates=all, so edits and cancellations reach them too); assigning the same name again with an email adds it later. Without an email there's no invite, and they're paid outside overtime payroll (£0 here, never in the month-end summary). "Remove freelancer" frees the space. Audit: `claim.assign_freelancer`, `claim.remove_freelancer`. The admin page shows the slot fee on a freelancer's row ("Invoices" tag) and a freelancer subtotal under Totals, so Sam can check it against their invoice; it never joins the payroll totals (11 Nov, Sam).

**Give away (added 6 Nov).** Someone on a slot can press *Give away* on the post and pick a colleague. The colleague gets a DM with *Take it* / *No thanks*. The giver stays on the slot until it's accepted; on accept the claim moves across in one transaction (spaces unchanged, same paid/leave-early route, the taker's clash check applies), calendars move, both are told. Not treated as a drop-out, so no Sam alert. Audit: `claim.offer`, `claim.offer_decline`, `claim.swap`.

**Overtime already worked (1 Dec 2026, Jamie approved Sam's spec, via #app-requests).** For shifts worked before anyone posted them (e.g. a last-minute early opening).
- *Posting:* the /overtime form accepts a start time that has passed, back to the first day the last summary sent to payroll didn't cover, i.e. the 1st of that month (older summaries without that date: the day they were made; before any summary has been sent: 31 days). Older dates are refused with "sort it out with Sam". Future slots work as before. A new post dated today or earlier shows an "I worked this too" tick box for the poster.
- *The post:* marked "Already worked", with only *I worked this* (and *Undo mine*) plus the usual Edit / freelancer / Cancel menu. No Claim, Give away, Withdraw, reminders, noon reposts or unclaimed alerts, and no nudge if nobody presses. The 15-minute check never closes it as "happened with nobody on it".
- *I worked this:* each person presses it for themselves (nobody puts anyone else on a shift). Paid slots get the Paid / Time instead choice with the leave time; free slots skip it. The usual clash warning applies. People needed caps presses; the poster, Sam or Jamie can raise it with Edit.
- *Calendars:* on the shared team calendar in green with names, never "OPEN". Nothing on anyone's own calendar.
- *Approval (new, Jamie 1 Dec 2026):* a Paid-route shift on a paid slot recorded this way is "Waiting for approval" and doesn't count yet. Sam gets a Slack DM per shift with Approve / Leave out; the admin page has a "Waiting for approval" list (any month) with the same buttons. Sam or Jamie can approve, never their own: Sam's go to Jamie. Leave out is the same as "Leave out of pay"; putting it back in pay approves it. £0 shifts (Free, Time instead, freelancers) need no approval. The person gets a DM when it's approved or left out, and their Home tab shows "waiting for approval" until then. An admin switching a waiting shift to Paid approves it (unless it's their own); switching it to Time instead removes the need.
- *Marked:* "Recorded after" on the admin page and "recorded after the event" in the month-end summary.
- *Month end:* shifts still waiting are left out of the totals and listed under "Still to approve" in the summary DM; once approved they go in the next summary. Payroll is never held up. The within-an-hour flag still applies.
- *Undo, edit, cancel:* a person can undo their own until it's approved or left out. The poster, Sam or Jamie can edit (the time stays in the past) or cancel until anyone on it is approved or left out; after that only Sam or Jamie change it, with Leave out of pay or the Paid / Time instead switch, locked once sent to payroll.
- *Freelancers:* can be assigned to a past slot as now (£0, no approval, no calendar invite since it's already happened).
- *Audit:* `claim.worked`, `claim.unworked`, `claim.approve`, `claim.leave_out`.

**Shared team calendar (added 6 Nov).** A "FOMO Overtime" Google Calendar owned by Jamie and shared with the team shows every slot: red "OPEN" while a space is free, green with names once covered, removed if cancelled. Events are "free" time so nobody looks busy. Kept in step on every change; the 15-minute cron catches up anything missed. Off until `OT_TEAM_CALENDAR_ID` is set (set in Vercel production since 7 Nov 2026; checked working 1 Dec 2026).

**Monday round-up (added 6 Nov).** Mondays from 8am, one message in #rentals_overtime listing this week's slots (Mon to Sun), who's on each and how many spaces are open.

**Drop-outs.** Withdraw freely until 48 hours before. After that it's still allowed, but the slot is reposted and Sam is alerted.

**Earnings.** A finished shift counts automatically unless an admin flags it, except a paid shift recorded after the event, which waits for approval (1 Dec 2026, below). Each person sees upcoming overtime and earnings by month on the Home tab or with `/overtime me`.

**Month end.** At 9am on the Monday before pay day (final Friday), Sam is DM'd a per-person summary of finished, unpaid overtime. He approves it, it goes to Jamie with a CSV link for Mark Pearson's team, and when Jamie presses "Sent to payroll" (or the payroll email goes) everything in it is marked paid.
- *Overtime is paid a month behind (Sam proposed, Jamie agreed 11 Dec 2026).* From January 2027 each month's summary covers overtime worked before the 1st of that month: January's pay has December's overtime (and anything from late November the November summary missed), February's has January's, and so on. Overtime worked in the current month always waits for next month's summary. "Already worked" shifts can be posted back to the 1st of the last month sent to payroll.
- *December (Jamie, 14 Dec 2026).* Lambert Chapman closes around the 18th, so December's summary comes on the second Monday of December, not the Monday before pay day (the Tuesday reminder follows the next day).
- *December 2026 was done by hand* (Jamie emailed Lambert Chapman himself on 14 Dec, £20,365.83): no overtime, plus Christmas bonuses (Sam £750; Louis, Margarita, Rosie and Will £500 each; Jamie corrected Sam's from £1,000 on 14 Dec). The app skips that month entirely (`SKIPPED_RUNS` in `lib/rules.ts`), so all unpaid overtime goes in January's summary.

**Monthly payroll email (14 Dec 2026, Jamie).** The old "FOMO Studios Payroll Tracker" was lost with the fomostudios Drive, so payroll now runs from here. Salaries live in Jamie's private Google Sheet "FOMO Payroll" (his My Drive > 02 Finance, Accounts & Lending > 09 Payroll; not shared with anyone). Tab *Team*: one row per person per salary (annual or fixed monthly, Starts, Leaves, Slack email to match overtime); a pay rise is a new row. Tab *History*: one row per person per month, back to June 2021 (copied from the old tracker).
- On the Monday summary Sam (or Jamie) can press *Add a bonus*: person, amount, what for. Bonuses show on both messages with Remove until the month is sent. Sam never sees salaries.
- When Sam approves, Jamie's DM shows the whole email: each person's salary + overtime + bonus = total, the grand total, and warnings (e.g. overtime for someone not on the Team tab, which is left out of the email). Buttons: *Approve and email Lambert Chapman* (asks to confirm), *Add a bonus*, *Refresh* (after editing the sheet), *I sent it myself* (the old manual route).
- Approve sends the email straight away (Jamie chose auto-send over a Gmail draft, 14 Dec 2026) from jamie@fomorentals.co.uk to Payroll@lambert-chapman.co.uk, subject "FOMO Studios <Month> Payroll", a table of monthly gross amounts, ending "Kind regards, Jamie" (no designed signature: an automatic send can't add it). It shows in his Sent folder. The overtime is then marked paid and the month added to History. A double press can't send twice; if sending fails nothing is marked paid and the reason shows on the message.
- If Sam hasn't approved by 9am on the Tuesday before pay day, he gets one reminder and Jamie is told.
- How: the same service account, acting as Jamie through domain-wide delegation, with two extra scopes (`https://www.googleapis.com/auth/spreadsheets`, `https://www.googleapis.com/auth/gmail.send`). Sheet id and recipient are in `lib/payroll.ts`. Audit: `payrun.bonus_add`, `payrun.bonus_remove`, `payrun.email_start`, `payrun.email_failed`, `payrun.sent` (with the Gmail message id).

**Audit.** Every create, claim, withdraw, edit, cancel, completion, flag and pay-run step is written to `ot_audit` with who and when.

**Not in v1.** Payroll software integration (the accountant gets an email, 14 Dec 2026). Rentman-suggested slots. Rentman job numbers (removed from the form on 6 Nov at Sam's request).
