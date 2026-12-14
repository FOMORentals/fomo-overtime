/**
 * Google Sheets and Gmail for the monthly payroll email (Jamie, 14 Dec 2026).
 * Same service account and domain-wide delegation as the calendar (lib/calendar.ts), acting as Jamie:
 * it reads and appends to his private "FOMO Payroll" sheet and sends one email a month from his address.
 * Needs these two scopes added to the service account's domain-wide delegation entry (docs/DESIGN.md):
 *   https://www.googleapis.com/auth/spreadsheets
 *   https://www.googleapis.com/auth/gmail.send
 * Every failure throws (FOMO engineering rule 1).
 */
import { JWT } from "google-auth-library";
import { historyRows, mimeMessage, monthSerial, parseTeam, PAYROLL_SHEET_ID, PAYROLL_TO, type Payroll, type TeamRow } from "./payroll";
import { PAYROLL_SENDER_EMAIL } from "./staff";

const SCOPES = ["https://www.googleapis.com/auth/spreadsheets", "https://www.googleapis.com/auth/gmail.send"];
const SHEETS = `https://sheets.googleapis.com/v4/spreadsheets/${PAYROLL_SHEET_ID}`;

function client(): JWT {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_BASE64;
  if (!raw) throw new Error("GOOGLE_SERVICE_ACCOUNT_BASE64 is not set");
  const c = JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as { client_email: string; private_key: string };
  return new JWT({ email: c.client_email, key: c.private_key, scopes: SCOPES, subject: PAYROLL_SENDER_EMAIL });
}

export async function readTeam(): Promise<TeamRow[]> {
  const res = await client().request<{ values?: unknown[][] }>({
    url: `${SHEETS}/values/${encodeURIComponent("Team!A2:G200")}`,
    params: { valueRenderOption: "UNFORMATTED_VALUE", dateTimeRenderOption: "FORMATTED_STRING" },
  });
  return parseTeam(res.data.values ?? []);
}

/** Adds the month to the History tab, unless rows for that month are already there (safe to retry). */
export async function appendHistory(p: Payroll, sentOn: string): Promise<"added" | "already_there"> {
  const c = client();
  const have = await c.request<{ values?: unknown[][] }>({
    url: `${SHEETS}/values/${encodeURIComponent("History!A2:A")}`,
    params: { valueRenderOption: "UNFORMATTED_VALUE", dateTimeRenderOption: "SERIAL_NUMBER" },
  });
  const serial = monthSerial(p.month);
  if ((have.data.values ?? []).some((r) => Number(r[0]) === serial)) return "already_there";
  await c.request({
    url: `${SHEETS}/values/${encodeURIComponent("History!A:H")}:append`,
    method: "POST",
    params: { valueInputOption: "USER_ENTERED", insertDataOption: "INSERT_ROWS" },
    data: { values: historyRows(p, sentOn) },
  });
  return "added";
}

/** Sends from Jamie's mailbox (it shows in his Sent folder). Returns Gmail's message id. */
export async function sendPayrollEmail(content: { subject: string; text: string; html: string }): Promise<string> {
  const raw = Buffer.from(mimeMessage(PAYROLL_SENDER_EMAIL, PAYROLL_TO, content)).toString("base64url");
  const res = await client().request<{ id?: string }>({
    url: "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    method: "POST",
    data: { raw },
  });
  if (!res.data.id) throw new Error("Gmail send returned no message id");
  return res.data.id;
}
