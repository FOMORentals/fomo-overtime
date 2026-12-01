import { revalidatePath } from "next/cache";
import { adminEmail } from "@/lib/admin-session";
import { COL, db } from "@/lib/firestore";
import { counts, money, pairedSlotWarnings, totalsByPerson } from "@/lib/rules";
import { staffByEmail } from "@/lib/staff";
import { afterDecision, afterRouteSwitch } from "@/lib/actions";
import { claimsInMonth, claimsWaitingApproval, decideApproval, getClaim, getPayRun, getSlot, liveSlots, setClaimFlag, switchClaimRoute, type Actor } from "@/lib/store";
import { finalFriday, londonParts, monthLabel, prettyDate } from "@/lib/time";
import { ClaimsList, Group, type SlotFees } from "./claims-list";

export const dynamic = "force-dynamic";

async function adminActor(): Promise<Actor> {
  const staff = staffByEmail(await adminEmail());
  if (!staff?.admin) throw new Error("Admins only");
  return { userId: `web:${staff.email}`, email: staff.email, name: staff.name, admin: true };
}

async function flagAction(form: FormData) {
  "use server";
  const actor = await adminActor();
  await setClaimFlag(String(form.get("claimId")), true, String(form.get("reason") || "Didn't happen"), actor);
  revalidatePath("/admin");
}

async function unflagAction(form: FormData) {
  "use server";
  const actor = await adminActor();
  const claimId = String(form.get("claimId"));
  const before = await getClaim(claimId);
  await setClaimFlag(claimId, false, null, actor);
  // Putting a left-out late shift back in pay approves it: tell the person and redraw the approval DM.
  if (before?.approval === "left_out") {
    const after = await getClaim(claimId);
    if (after) await afterDecision(after);
  }
  revalidatePath("/admin");
}

async function decide(form: FormData, decision: "approved" | "left_out") {
  const actor = await adminActor();
  const claim = await decideApproval(String(form.get("claimId")), decision, actor);
  await afterDecision(claim);
  revalidatePath("/admin");
}

async function approveAction(form: FormData) {
  "use server";
  await decide(form, "approved");
}

async function leaveOutAction(form: FormData) {
  "use server";
  await decide(form, "left_out");
}

async function switchRouteAction(form: FormData) {
  "use server";
  const actor = await adminActor();
  const to = form.get("to") === "paid" ? "paid" : "early_finish";
  const { slot, claim } = await switchClaimRoute(String(form.get("claimId")), to, actor);
  await afterRouteSwitch(slot, claim, actor);
  revalidatePath("/admin");
}

/** Server component: the time of this request. */
async function requestTime() {
  return Date.now();
}

function shiftMonth(month: string, delta: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

export default async function Admin({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const email = await adminEmail();
  if (!email)
    return (
      <main>
        <h1>FOMO Overtime</h1>
        <p className="muted">
          This page is for Sam and Jamie. Open it from the <b>Admin page</b> button on the Overtime app&apos;s Home tab in Slack
          (links last 12 hours).
        </p>
      </main>
    );

  const now = await requestTime();
  const thisMonth = londonParts(now).date.slice(0, 7);
  const sp = await searchParams;
  const month = sp.month && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : thisMonth;
  const [all, slots, run, tickSnap, waiting] = await Promise.all([
    claimsInMonth(month),
    liveSlots(now),
    getPayRun(month),
    db().collection(COL.meta).doc("tick").get(),
    claimsWaitingApproval(),
  ]);
  // Each active claim's slot fee: freelancers are £0 on payroll (they invoice FOMO), but Sam wants to see what
  // they're owed (11 Nov); team members' shifts on paid slots can be switched between Paid and Time instead (23 Nov).
  const active = all.filter((c) => c.status === "confirmed" || c.status === "completed");
  const slotIds = [...new Set(active.map((c) => c.slotId))];
  const slotFee = new Map((await Promise.all(slotIds.map((id) => getSlot(id)))).map((s, i) => [slotIds[i], s?.feePence ?? 0]));
  const fees: SlotFees = Object.fromEntries(active.map((c) => [c.id, slotFee.get(c.slotId) ?? 0]));
  const flClaims = active.filter((c) => c.freelancer);
  const flTotals = new Map<string, number>();
  for (const c of flClaims) flTotals.set(c.name, (flTotals.get(c.name) ?? 0) + (fees[c.id] ?? 0));
  const counted = all.filter((c) => c.status === "completed" || (c.status === "confirmed" && c.endAt <= now));
  const payable = counted.filter((c) => counts(c) && c.amountPence > 0);
  const totals = totalsByPerson(payable);
  const warnings = pairedSlotWarnings(payable);
  const tick = tickSnap.data() as { lastRunAt?: number; lastSuccessAt?: number; lastFailures?: number } | undefined;
  const tickAgeMin = tick?.lastSuccessAt ? Math.round((now - tick.lastSuccessAt) / 60000) : null;
  const calendarProblems = all.filter((c) => c.calendarError && c.status === "confirmed");

  return (
    <main>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <div>
          <h1>Overtime · {monthLabel(month)}</h1>
          <div className="muted">
            Pay day {prettyDate(finalFriday(month))}.{" "}
            {run ? `Pay run: ${run.status.replace("_", " ")} (${money(run.totalPence)}).` : "Month-end summary not sent yet."}
          </div>
        </div>
        <div className="row">
          <a className="btn" href={`/admin?month=${shiftMonth(month, -1)}`}>← {monthLabel(shiftMonth(month, -1))}</a>
          {month !== thisMonth && <a className="btn" href={`/admin?month=${shiftMonth(month, 1)}`}>{monthLabel(shiftMonth(month, 1))} →</a>}
          <a className="btn" href={`/api/export?month=${month}`}>Download CSV</a>
        </div>
      </div>

      <p className={tickAgeMin === null || tickAgeMin > 40 || (tick?.lastFailures ?? 0) > 0 ? "bad" : "muted"}>
        Reminders and checks last ran OK {tickAgeMin === null ? "never" : `${tickAgeMin} min ago`}
        {(tick?.lastFailures ?? 0) > 0 ? `; the latest run had ${tick?.lastFailures} problem(s), see Sentry.` : "."}
      </p>

      {waiting.length > 0 && (
        <>
          <h2 className="warn">Waiting for approval</h2>
          <p className="muted">
            Paid shifts recorded after the event. They don&apos;t count until approved; anything still here at month end is listed in the
            summary under &quot;Still to approve&quot; and goes in the next one once approved. Leave out is the same as Leave out of pay.
          </p>
          <Group
            title="To approve"
            claims={waiting}
            now={now}
            flagAction={flagAction}
            unflagAction={unflagAction}
            fees={{}}
            approvals={{ approveAction, leaveOutAction, viewer: email }}
          />
        </>
      )}

      <h2>Totals (finished, not flagged, approved)</h2>
      <div className="scroll">
        <table>
          <thead><tr><th>Person</th><th className="num">Slots</th><th className="num">Total</th></tr></thead>
          <tbody>
            {totals.map((t) => (
              <tr key={t.userId}><td>{t.name}</td><td className="num">{t.claims.length}</td><td className="num">{money(t.totalPence)}</td></tr>
            ))}
            {!totals.length && <tr><td colSpan={3} className="muted">Nothing paid yet this month.</td></tr>}
          </tbody>
        </table>
      </div>
      {flTotals.size > 0 && (
        <p className="muted">
          Freelancers (they invoice FOMO; not in payroll):{" "}
          {[...flTotals].map(([name, pence]) => `${name} ${money(pence)}`).join(", ")}.
        </p>
      )}

      {warnings.length > 0 && (
        <>
          <h2 className="warn">Check these: two paid slots within an hour</h2>
          <ul>
            {warnings.map((w) => (
              <li key={w.a.id + w.b.id}>{w.a.name}: {w.a.slotLabel} and {w.b.slotLabel} on {prettyDate(w.a.date)}. Flag one if only one should be paid.</li>
            ))}
          </ul>
        </>
      )}

      {calendarProblems.length > 0 && (
        <>
          <h2 className="bad">Calendar problems</h2>
          <ul>{calendarProblems.map((c) => <li key={c.id}>{c.name}: {c.slotLabel} on {prettyDate(c.date)}. {c.calendarError}</li>)}</ul>
        </>
      )}

      <h2>Claims this month</h2>
      <ClaimsList claims={all} now={now} flagAction={flagAction} unflagAction={unflagAction} switchAction={switchRouteAction} fees={fees} />

      <h2>Upcoming slots</h2>
      <div className="scroll">
        <table>
          <thead><tr><th>When</th><th>Slot</th><th className="num">Fee</th><th>Claimed</th></tr></thead>
          <tbody>
            {slots.filter((s) => s.startAt > now).map((s) => (
              <tr key={s.id}>
                <td>{prettyDate(s.date)} {s.startTime}</td>
                <td>{s.kind} · {s.title}</td>
                <td className="num">{money(s.feePence)}</td>
                <td className={s.claimedCount < s.spaces ? "warn" : "ok"}>{s.claimedCount} of {s.spaces}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted">Signed in as {email}. &quot;Leave out of pay&quot; and the Paid / Time instead switch can be changed until Jamie presses &quot;Sent to payroll&quot;; every change is logged.</p>
    </main>
  );
}
