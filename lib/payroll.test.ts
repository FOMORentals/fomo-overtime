import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPayroll, emailContent, historyRows, mimeMessage, monthSerial, monthlyPence, onPayroll, parseTeam, PAYROLL_TO } from "./payroll";
import { claimsForRun, payRunDue, payrollNudgeDue } from "./rules";
import { londonToUtc, summaryDay } from "./time";
import { payRunBlocks } from "./views";
import type { Bonus, Claim, PayRun } from "./types";

// Team tab rows as the Sheets API returns them: Name, Email, Annual, Fixed monthly, Monthly pay (formula), Starts, Leaves.
const rows: unknown[][] = [
  ["Sam Knight", "sam@fomorentals.co.uk", 51000, "", 4250, "2025-09-01", ""],
  ["Louis Berman", "Louis@fomorentals.co.uk", 35000, "", 2916.67, "2024-06-01", "2026-06-30"],
  ["Louis Berman", "louis@fomorentals.co.uk", 37000, "", 3083.33, "2026-07-01", ""],
  ["Jamie Bezencenet", "jamie@fomorentals.co.uk", "", 1047.5, 1047.5, "2025-12-01", ""],
  ["Katie Bezencenet", "", "", 1047.5, 1047.5, "2025-12-01", ""],
  ["Leaver", "old@fomorentals.co.uk", 30000, "", 2500, "2023-01-01", "2026-10-15"],
  ["", "", "", "", "", "", ""],
];

function claim(email: string, name: string, pence: number, id = `${email}-${pence}`): Claim {
  return {
    id, slotId: "s", userId: `U-${email}`, email, name, route: "paid", amountPence: pence, status: "completed", claimedAt: 0, withdrawnAt: null,
    date: "2026-12-01", startAt: 0, endAt: 0, slotLabel: "Early opening", flagged: false, flagReason: null, paidRunId: null,
    calendarEventId: null, calendarError: null, reminderDayBeforeAt: null, reminderHourBeforeAt: null,
  };
}
const bonus: Bonus = { id: "b1", name: "Sam", email: "SAM@fomorentals.co.uk", amountPence: 50000, reason: "Christmas", addedBy: "Jamie", addedAt: 0 };

test("Team tab: reads salaries, skips blank rows, lower-cases emails", () => {
  const team = parseTeam(rows);
  assert.equal(team.length, 6);
  assert.equal(team[1].email, "louis@fomorentals.co.uk");
  assert.equal(monthlyPence(team[0]), 425000);
  assert.equal(monthlyPence(team[2]), 308333); // 37,000 / 12 to the penny
  assert.equal(monthlyPence(team[3]), 104750); // fixed monthly wins
});

test("Team tab: a row with no salary or a bad date is an error, not a silent £0", () => {
  assert.throws(() => parseTeam([["Someone", "", "", "", "", "2026-01-01", ""]]), /has no salary/);
  assert.throws(() => parseTeam([["Someone", "", 30000, "", "", "January", ""]]), /isn't a date/);
});

test("on the payroll: started by the month's end and not left before it began", () => {
  const [, oldLouis, newLouis, , , leaver] = parseTeam(rows);
  assert.equal(onPayroll(oldLouis, "2026-06"), true);
  assert.equal(onPayroll(oldLouis, "2026-07"), false);
  assert.equal(onPayroll(newLouis, "2026-07"), true);
  assert.equal(onPayroll(leaver, "2026-10"), true); // left mid-month: still paid that month
  assert.equal(onPayroll(leaver, "2026-11"), false);
});

test("payroll adds overtime and bonuses by email, and totals each person", () => {
  const p = buildPayroll(parseTeam(rows), "2026-12", [claim("sam@fomorentals.co.uk", "Sam", 2500), claim("sam@fomorentals.co.uk", "Sam", 4000), claim("louis@fomorentals.co.uk", "Louis", 16500)], [bonus]);
  assert.deepEqual(p.lines.map((l) => l.name), ["Jamie Bezencenet", "Katie Bezencenet", "Louis Berman", "Sam Knight"]);
  const sam = p.lines.find((l) => l.name === "Sam Knight")!;
  assert.deepEqual([sam.salaryPence, sam.overtimePence, sam.bonusPence, sam.totalPence], [425000, 6500, 50000, 481500]);
  assert.equal(p.totalPence, 104750 * 2 + 308333 + 16500 + 481500);
  assert.deepEqual(p.warnings, []);
});

test("overtime for someone not on the Team tab is flagged, not lost silently", () => {
  const p = buildPayroll(parseTeam(rows), "2026-12", [claim("rosie@fomorentals.co.uk", "Rosie", 2500)], []);
  assert.equal(p.warnings.length, 1);
  assert.match(p.warnings[0], /Rosie has £25.00 overtime but isn't on the Team tab/);
});

test("the email: subject as Jamie sent it, a row per person, total, and no typed signature", () => {
  const p = buildPayroll(parseTeam(rows), "2026-12", [claim("sam@fomorentals.co.uk", "Sam", 6500)], [bonus]);
  const e = emailContent(p);
  assert.equal(e.subject, "FOMO Studios December 2026 Payroll");
  assert.match(e.text, /Please find our December 2026 figures below/);
  assert.match(e.text, /Sam Knight\s+£4,250\.00\s+£65\.00\s+£500\.00\s+£4,815\.00/);
  assert.match(e.text, /Katie Bezencenet\s+£1,047\.50\s+-\s+-\s+£1,047\.50/);
  assert.match(e.text, /Kind regards,\nJamie$/);
  assert.match(e.html, /<table/);
  const mime = mimeMessage("jamie@fomorentals.co.uk", PAYROLL_TO, e);
  assert.match(mime, /^From: Jamie Bezencenet <jamie@fomorentals.co.uk>\r\nTo: Payroll@lambert-chapman.co.uk\r\nSubject: FOMO Studios December 2026 Payroll/);
  assert.match(mime, /multipart\/alternative/);
});

test("History rows: one per person, total as a formula, and the month's sheet serial", () => {
  const p = buildPayroll(parseTeam(rows), "2026-12", [], []);
  const h = historyRows(p, "2026-12-22");
  assert.equal(h.length, 4);
  assert.deepEqual(h[0].slice(0, 5), ["2026-12-01", "Jamie Bezencenet", 1047.5, "", ""]);
  assert.match(String(h[0][5]), /^=SUM/);
  assert.equal(monthSerial("2026-12"), 46357); // =DATE(2026,12,1) in Sheets
});

test("payroll reminder: Tuesday after the summary Monday, from 9am only", () => {
  // January 2027: pay day Fri 29 Jan, summary Mon 25 Jan, reminder Tue 26 Jan.
  assert.equal(summaryDay("2027-01"), "2027-01-25");
  assert.equal(payrollNudgeDue(londonToUtc("2027-01-26", "08:59"), summaryDay), null);
  assert.equal(payrollNudgeDue(londonToUtc("2027-01-26", "09:00"), summaryDay), "2027-01");
  assert.equal(payrollNudgeDue(londonToUtc("2027-01-25", "10:00"), summaryDay), null);
});

test("December runs early: the second Monday, before Lambert Chapman's Christmas closure", () => {
  assert.equal(summaryDay("2027-12"), "2027-12-13");
  assert.equal(summaryDay("2028-12"), "2028-12-11");
  assert.equal(summaryDay("2029-12"), "2029-12-10");
  assert.equal(summaryDay("2030-12"), "2030-12-09");
  assert.equal(summaryDay("2031-12"), "2031-12-08");
  assert.equal(payRunDue(londonToUtc("2027-12-13", "09:00"), summaryDay), "2027-12");
  assert.equal(payrollNudgeDue(londonToUtc("2027-12-14", "09:00"), summaryDay), "2027-12");
});

test("December 2026 was sent by hand: no run, no reminder", () => {
  assert.equal(payRunDue(londonToUtc(summaryDay("2026-12"), "10:00"), summaryDay), null);
  assert.equal(payrollNudgeDue(londonToUtc("2026-12-15", "10:00"), summaryDay), null);
  assert.equal(payrollNudgeDue(londonToUtc("2026-12-22", "10:00"), summaryDay), null);
});

test("overtime is paid a month behind: January's run covers everything unpaid before 1 Jan", () => {
  const c = (date: string) => ({ ...claim("sam@fomorentals.co.uk", "Sam", 2500, date), date });
  const got = claimsForRun("2027-01", [c("2026-11-28"), c("2026-12-31"), c("2027-01-01"), c("2027-01-20")]);
  assert.deepEqual(got.map((x) => x.date), ["2026-11-28", "2026-12-31"]);
});

const run: PayRun = {
  id: "2026-12", createdAt: 0, status: "awaiting_jamie", claimIds: ["a"], totalPence: 6500, approvedBy: "Sam", approvedAt: 0, sentBy: null, sentAt: null, bonuses: [bonus],
};

test("Sam's summary never shows salaries; it has Add a bonus and lists bonuses", () => {
  const json = JSON.stringify(payRunBlocks({ ...run, status: "awaiting_sam" }, [claim("sam@fomorentals.co.uk", "Sam", 6500)], { admin: "a", csv: "c" }, "sam").blocks);
  assert.match(json, /payrun_bonus"/);
  assert.match(json, /£500\.00 · Christmas/);
  assert.doesNotMatch(json, /4,250|salary/i);
});

test("Jamie's message shows the whole payroll with Approve and email (confirm first)", () => {
  const payroll = buildPayroll(parseTeam(rows), "2026-12", [claim("sam@fomorentals.co.uk", "Sam", 6500)], [bonus]);
  const m = payRunBlocks(run, [claim("sam@fomorentals.co.uk", "Sam", 6500)], { admin: "a", csv: "c" }, "jamie", [], { payroll, error: null, sheetUrl: "https://sheet" });
  const json = JSON.stringify(m.blocks);
  assert.match(m.text, /^Payroll for December 2026: /);
  assert.match(json, /salary £4,250\.00 \+ overtime £65\.00 \+ bonus £500\.00/);
  assert.match(json, /"action_id":"payroll_send"/);
  assert.match(json, /Payroll@lambert-chapman.co.uk/);
  assert.match(json, /"confirm":/);
});

test("Jamie's message without the sheet: says why, no send button, manual route still there", () => {
  const m = payRunBlocks(run, [], { admin: "a", csv: "c" }, "jamie", [], { payroll: null, error: "403 The caller does not have permission", sheetUrl: "https://sheet" });
  const json = JSON.stringify(m.blocks);
  assert.match(json, /Couldn't read salaries/);
  assert.doesNotMatch(json, /payroll_send/);
  assert.match(json, /payrun_sent/);
});

test("after sending: says it was emailed, no buttons", () => {
  const m = payRunBlocks({ ...run, status: "sent", sentBy: "Jamie", emailedAt: 1, emailTotalPence: 123456 }, [], { admin: "a", csv: "c" }, "done");
  const json = JSON.stringify(m.blocks);
  assert.match(json, /Emailed to Payroll@lambert-chapman.co.uk by Jamie \(£1,234.56\)/);
  assert.doesNotMatch(json, /"type":"button"/);
});
