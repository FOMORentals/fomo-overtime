/**
 * Monthly payroll email to Lambert Chapman (Jamie, 14 Dec 2026). Pure: no network.
 *
 * Salaries live in Jamie's private Google Sheet "FOMO Payroll" (My Drive > 02 Finance > 09 Payroll), tab Team.
 * The app adds the overtime Sam approved and any bonuses, shows Jamie the whole email in a Slack DM,
 * and on his Approve sends it from jamie@fomorentals.co.uk and logs the month in the History tab.
 * Salaries only ever appear in Jamie's DM and the email, never in Sam's messages or the admin page.
 */
import { totalsByPerson } from "./rules";
import { monthLabel } from "./time";
import type { Bonus, Claim } from "./types";

/** Not secret, so kept in the repo (FOMO engineering rule 5). */
export const PAYROLL_SHEET_ID = "1qntGc1Zn1abfslHMxXF1_OYze3IFdH_ziJwfMSDJPpQ";
export const PAYROLL_SHEET_URL = `https://docs.google.com/spreadsheets/d/${PAYROLL_SHEET_ID}/edit`;
export const PAYROLL_TO = "Payroll@lambert-chapman.co.uk";
export const PAYROLL_FROM_NAME = "Jamie Bezencenet";

export interface TeamRow {
  name: string;
  email: string; // lower case, "" if none
  annualPence: number | null;
  fixedMonthlyPence: number | null;
  starts: string | null; // YYYY-MM-DD
  leaves: string | null; // YYYY-MM-DD
}

export interface PayLine {
  name: string;
  email: string;
  salaryPence: number;
  overtimePence: number;
  bonusPence: number;
  totalPence: number;
}

export interface Payroll {
  month: string; // YYYY-MM
  lines: PayLine[];
  totalPence: number;
  /** Things Jamie should look at before approving (e.g. overtime for someone not on the Team tab). */
  warnings: string[];
}

function pence(v: unknown): number | null {
  if (v === "" || v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[£,\s]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

function date(v: unknown): string | null {
  const s = String(v ?? "").trim();
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) throw new Error(`Team tab: "${s}" isn't a date (use YYYY-MM-DD)`);
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/** Rows of Team!A2:G as the Sheets API returns them (unformatted values, dates as YYYY-MM-DD strings). */
export function parseTeam(rows: unknown[][]): TeamRow[] {
  const out: TeamRow[] = [];
  for (const r of rows) {
    const name = String(r[0] ?? "").trim();
    if (!name) continue;
    const row: TeamRow = {
      name,
      email: String(r[1] ?? "").trim().toLowerCase(),
      annualPence: pence(r[2]),
      fixedMonthlyPence: pence(r[3]),
      starts: date(r[5]),
      leaves: date(r[6]),
    };
    if (row.annualPence === null && row.fixedMonthlyPence === null) throw new Error(`Team tab: ${name} has no salary`);
    out.push(row);
  }
  return out;
}

/** Monthly pay in pence: the fixed monthly amount if there is one, else annual / 12, to the penny. */
export function monthlyPence(r: TeamRow): number {
  return r.fixedMonthlyPence ?? Math.round((r.annualPence ?? 0) / 12);
}

/** On the payroll for `month` (YYYY-MM): started on or before its last day and not left before its first day. */
export function onPayroll(r: TeamRow, month: string): boolean {
  const first = `${month}-01`;
  const last = `${month}-31`;
  return (!r.starts || r.starts <= last) && (!r.leaves || r.leaves >= first);
}

export function buildPayroll(team: TeamRow[], month: string, claims: Claim[], bonuses: Bonus[]): Payroll {
  const warnings: string[] = [];
  const current = team.filter((r) => onPayroll(r, month));
  const byName = new Map<string, TeamRow>();
  for (const r of current) {
    if (byName.has(r.name)) warnings.push(`${r.name} has two salary rows for this month on the Team tab; the first is used.`);
    else byName.set(r.name, r);
  }
  const lines = [...byName.values()].map((r) => ({ name: r.name, email: r.email, salaryPence: monthlyPence(r), overtimePence: 0, bonusPence: 0, totalPence: 0 }));
  const byEmail = new Map(lines.filter((l) => l.email).map((l) => [l.email, l]));

  for (const t of totalsByPerson(claims)) {
    if (t.totalPence === 0) continue;
    const line = byEmail.get(t.email.toLowerCase());
    if (line) line.overtimePence += t.totalPence;
    else warnings.push(`${t.name} has £${(t.totalPence / 100).toFixed(2)} overtime but isn't on the Team tab with ${t.email}. It's not in the email.`);
  }
  for (const b of bonuses) {
    const line = byEmail.get(b.email.toLowerCase());
    if (line) line.bonusPence += b.amountPence;
    else warnings.push(`Bonus for ${b.name} (£${(b.amountPence / 100).toFixed(2)}) has no match on the Team tab. It's not in the email.`);
  }
  for (const l of lines) l.totalPence = l.salaryPence + l.overtimePence + l.bonusPence;
  lines.sort((a, b) => a.name.localeCompare(b.name));
  if (!lines.length) warnings.push("Nobody on the Team tab is on the payroll this month.");
  return { month, lines, totalPence: lines.reduce((n, l) => n + l.totalPence, 0), warnings };
}

/** £1,234.50 (always two decimals, unlike rules.money, which says "Free" for 0). */
export function gbp(p: number): string {
  return `£${(p / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function emailSubject(month: string): string {
  return `FOMO Studios ${monthLabel(month)} Payroll`;
}

const COLS = ["Name", "Salary", "Overtime", "Bonus", "Total"] as const;
function cells(l: PayLine): string[] {
  return [l.name, gbp(l.salaryPence), l.overtimePence ? gbp(l.overtimePence) : "-", l.bonusPence ? gbp(l.bonusPence) : "-", gbp(l.totalPence)];
}

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** The email Jamie used to send by hand, with the figures as a table. Ends "Kind regards, Jamie" (no typed signature). */
export function emailContent(p: Payroll): { subject: string; text: string; html: string } {
  const month = monthLabel(p.month);
  const rows = p.lines.map(cells);
  const totalRow = ["Total", "", "", "", gbp(p.totalPence)];
  const widths = COLS.map((c, i) => Math.max(c.length, ...rows.map((r) => r[i].length), totalRow[i].length));
  const pad = (r: string[]) => r.map((v, i) => (i === 0 ? v.padEnd(widths[i]) : v.padStart(widths[i]))).join("   ");
  const text = [
    "Hi Payroll Team,",
    "",
    `Please find our ${month} figures below (monthly gross amounts).`,
    "",
    pad([...COLS]),
    ...rows.map(pad),
    pad(totalRow),
    "",
    "Kind regards,",
    "Jamie",
  ].join("\n");
  const td = (v: string, i: number, bold = false) =>
    `<td style="padding:4px 12px;border:1px solid #ccc;${i ? "text-align:right;" : ""}${bold ? "font-weight:bold;" : ""}">${escHtml(v)}</td>`;
  const html = [
    `<p>Hi Payroll Team,</p>`,
    `<p>Please find our ${escHtml(month)} figures below (monthly gross amounts).</p>`,
    `<table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px">`,
    `<tr>${COLS.map((c, i) => td(c, i, true)).join("")}</tr>`,
    ...rows.map((r) => `<tr>${r.map((v, i) => td(v, i)).join("")}</tr>`),
    `<tr>${totalRow.map((v, i) => td(v, i, true)).join("")}</tr>`,
    `</table>`,
    `<p>Kind regards,<br>Jamie</p>`,
  ].join("\n");
  return { subject: emailSubject(p.month), text, html };
}

function b64(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n");
}

/** RFC 2822 message for the Gmail API's messages.send (base64url of the result goes in `raw`). */
export function mimeMessage(from: string, to: string, content: { subject: string; text: string; html: string }, boundary = "fomo-payroll"): string {
  return [
    `From: ${PAYROLL_FROM_NAME} <${from}>`,
    `To: ${to}`,
    `Subject: ${content.subject}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    b64(content.text),
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    b64(content.html),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

/** Google Sheets date serial (days since 1899-12-30) for the 1st of `month`. */
export function monthSerial(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return Math.round((Date.UTC(y, m - 1, 1) - Date.UTC(1899, 11, 30)) / 86_400_000);
}

/** History tab rows (Month, Name, Salary, Overtime, Bonus, Total, Sent on, Notes), written USER_ENTERED. */
export function historyRows(p: Payroll, sentOn: string): (string | number)[][] {
  return p.lines.map((l) => [
    `${p.month}-01`,
    l.name,
    l.salaryPence / 100,
    l.overtimePence ? l.overtimePence / 100 : "",
    l.bonusPence ? l.bonusPence / 100 : "",
    '=SUM(INDIRECT("RC3:RC5",FALSE))',
    sentOn,
    "Sent by the overtime app",
  ]);
}

/** Slack blocks of the payroll for Jamie (salaries included: only ever DM'd to Jamie). */
export function payrollPreviewText(p: Payroll): string {
  const lines = p.lines.map(
    (l) =>
      `*${l.name}: ${gbp(l.totalPence)}*  ·  salary ${gbp(l.salaryPence)}${l.overtimePence ? ` + overtime ${gbp(l.overtimePence)}` : ""}${l.bonusPence ? ` + bonus ${gbp(l.bonusPence)}` : ""}`,
  );
  return [...lines, "", `*Total: ${gbp(p.totalPence)}*`].join("\n");
}
