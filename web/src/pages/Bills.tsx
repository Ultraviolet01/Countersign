import { useState } from "react";
import { api, type Bill, type Company, type DueItem, type Forecast, type Payee, type Proposal } from "../api.ts";
import { go, useCompany } from "../App.tsx";
import { NewBillModal } from "../components/forms.tsx";
import { Chip, Loading, errorText, toast, useLoad } from "../components/ui.tsx";
import { REPEATS, amount, baseCurrency, naira, plural, shortDate } from "../format.ts";
import { reason } from "../reasons.ts";

const DAY = 86_400_000;
const AHEAD = 60;

export default function Bills({ selected }: { selected?: string }) {
  const { company, version, agentKey, refresh } = useCompany();
  const [adding, setAdding] = useState(false);
  const d = useLoad(
    async () => {
      const [bills, f, due, payees, open, co, banks] = await Promise.all([
        api.bills(company.id), api.forecast(company.id, AHEAD), api.due(company.id, AHEAD), api.payees(company.id), api.proposals(company.id, "open"), api.company(company.id), api.banks(),
      ]);
      const next = (id: string) => due.items.find((x) => x.bill_id === id)?.due_at ?? "9999";
      return { banks: new Map(banks.banks.map((b) => [b.code, b.name])), bills: bills.bills.filter((b) => b.active).sort((a, b) => next(a.id).localeCompare(next(b.id))), f, due: due.items, payees: new Map(payees.payees.map((p) => [p.id, p])), open: open.proposals, balance: co.balance };
    },
    [company.id, version],
  );
  if (!d.data) return <Loading error={d.error} />;
  const { bills, f, due, payees, open, balance, banks } = d.data;
  const shortDays = f.days.filter((x) => x.bills.length && x.balance_after < f.cash_buffer);
  const keyDays = agentKey ? Math.max(0, Math.ceil((new Date(agentKey.expires_at).getTime() - Date.now()) / DAY)) : 0;
  const current = bills.find((b) => b.id === selected) ?? bills[0];

  return (
    <>
      <div className="head">
        <div>
          <h1>Bills</h1>
          <p>The agent pays only these, to the payee on file, and keeps your cash buffer</p>
        </div>
        <div className="actions"><button className="btn" onClick={() => setAdding(true)}>New bill</button></div>
      </div>

      <div className="card stat-strip" style={{ padding: 0, display: "grid", gridTemplateColumns: "repeat(4, 1fr)" }}>
        <Stat label="Payout account" value={balance === null ? "—" : amount(balance)} unit={baseCurrency()} note="Payout account balance, now" />
        <Stat label="Above the cash buffer" value={balance === null ? "—" : amount(Math.max(0, balance - f.cash_buffer))} unit={baseCurrency()} note={`${naira(f.cash_buffer)} held back as the buffer`} />
        <Stat label="Shortfalls ahead" value={String(shortDays.length)} note={shortDays[0] ? `First on ${shortDate(shortDays[0].date)}, next ${AHEAD} days` : `None in the next ${AHEAD} days`} warn={shortDays.length > 0} />
        <Stat label="Agent key" value={agentKey ? String(keyDays) : "—"} unit={agentKey ? "days left" : ""} note={agentKey ? `Ends ${shortDate(agentKey.expires_at)}; rotate it in Settings` : "Hire the agent in Settings"} warn={Boolean(agentKey) && keyDays <= 3} />
      </div>

      {bills.length === 0 ? (
        <div className="card" style={{ marginTop: 28 }}>
          <h3>No bills yet</h3>
          <p className="muted">List your first bill: type it in, read it from an invoice, or import up to 50 from Excel.</p>
          <button className="btn primary" onClick={() => setAdding(true)}>New bill</button>
        </div>
      ) : (
        <div className="grid g-split" style={{ marginTop: 28, gridTemplateColumns: "minmax(0,1fr) minmax(0,1.35fr)" }}>
          <div className="grid" style={{ gap: 14 }}>
            {bills.map((b) => <BillCard key={b.id} b={b} on={b.id === current?.id} next={due.find((x) => x.bill_id === b.id)} f={f} />)}
          </div>
          {current && (
            <Detail
              key={current.id}
              b={current}
              company={company}
              payee={payees.get(current.payee_id)}
              bankName={banks.get(payees.get(current.payee_id)?.bank_code ?? "") ?? ""}
              items={due.filter((x) => x.bill_id === current.id)}
              f={f}
              balance={balance}
              open={open.filter((p) => p.bill_id === current.id)}
              onCancel={() => api.cancelBill(company.id, current.id).then(() => (toast("Bill cancelled. The agent won't pay it again."), go("#/app/bills"), refresh()), (e) => toast(errorText(e)))}
            />
          )}
        </div>
      )}
      {adding && <NewBillModal onClose={() => setAdding(false)} />}
    </>
  );
}

function Stat({ label, value, unit, note, warn }: { label: string; value: string; unit?: string; note: string; warn?: boolean }) {
  return (
    <div style={{ padding: "26px 30px", borderRight: "1px solid var(--line)" }}>
      <div>{label}</div>
      <div className="row" style={{ alignItems: "baseline", margin: "8px 0 6px" }}>
        <span className="big sm">{value}</span>
        {unit && <span className="muted">{unit}</span>}
      </div>
      <div style={{ fontSize: 14, color: warn ? "#9a6a1c" : "var(--muted)" }}>{note}</div>
    </div>
  );
}

const shortOn = (f: Forecast, billId: string, period: number) =>
  f.days.find((x) => x.bills.some((b) => b.bill_id === billId && b.period === period) && x.balance_after < f.cash_buffer);

function BillCard({ b, on, next, f }: { b: Bill; on: boolean; next?: DueItem; f: Forecast }) {
  const short = next ? shortOn(f, b.id, next.period) : undefined;
  const chip = !next ? <Chip tone="grey">Nothing due in {AHEAD} days</Chip>
    : next.open_proposal_id ? <Chip tone="gold">Needs you</Chip>
    : short ? <Chip tone="gold">Short {naira(f.cash_buffer - short.balance_after)}</Chip>
    : next.decision.outcome === "pay" ? <Chip tone="green">Agent will pay</Chip>
    : next.decision.outcome === "needs_owner" ? <Chip tone="gold">{reason(next.decision.reason)}</Chip>
    : next.decision.reason === "not_due_yet" ? <Chip tone="green">Covered</Chip>
    : <Chip tone="red">{reason(next.decision.reason)}</Chip>;
  return (
    <div className={`card clickable${on ? " selected" : ""}`} style={{ padding: "22px 26px" }} onClick={() => go(`#/app/bills/${b.id}`)}>
      <div className="between" style={{ alignItems: "flex-start" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 18 }}>{b.payee_name}</div>
          <div className="muted" style={{ marginTop: 3, fontSize: 14 }}>{b.memo || "Listed bill"}</div>
        </div>
        <span className="tag">{REPEATS[b.interval_months] ?? `Every ${b.interval_months} months`}</span>
      </div>
      <div className="between" style={{ marginTop: 16, alignItems: "flex-end" }}>
        <div>
          <div className="row" style={{ alignItems: "baseline" }}>
            <span className="big sm">{amount(b.amount, b.currency)}</span>
            <span className="muted">{b.currency}</span>
          </div>
          <div style={{ fontSize: 14, marginTop: 4 }}>{next ? `Next due ${shortDate(next.due_at)}` : "No payment due soon"}{b.critical ? ", critical" : ""}</div>
        </div>
        {chip}
      </div>
    </div>
  );
}

function Detail({ b, company, payee, bankName, items, f, balance, open, onCancel }: { b: Bill; bankName: string; company: Company; payee?: Payee; items: DueItem[]; f: Forecast; balance: number | null; open: Proposal[]; onCancel: () => void }) {
  const rows = items.map((it) => {
    const day = f.days.find((x) => x.bills.some((y) => y.bill_id === b.id && y.period === it.period));
    return { it, after: day?.balance_after ?? null, short: day && day.balance_after < f.cash_buffer ? f.cash_buffer - day.balance_after : 0 };
  });
  const firstShort = rows.find((r) => r.short > 0);
  const p = open[0];
  return (
    <div className="card" style={{ padding: "30px 34px" }}>
      <div className="between" style={{ alignItems: "flex-start" }}>
        <div>
          <div className="row"><h2 style={{ margin: 0, fontWeight: 500, fontSize: 28 }}>{b.payee_name}</h2><span className="tag">{REPEATS[b.interval_months] ?? "Repeats"}</span></div>
          <div className="mono muted" style={{ marginTop: 6 }}>{payee ? `${payee.account_number_masked} · ${bankName || payee.bank_code}` : ""}</div>
        </div>
        <button className="btn" onClick={() => confirm(`Cancel the ${b.payee_name} bill? The agent will never pay it again.`) && onCancel()}>Cancel bill</button>
      </div>
      <div className="row" style={{ alignItems: "baseline", marginTop: 10 }}>
        <span className="big">{amount(b.amount, b.currency)}</span>
        <span className="muted">{b.currency} each time</span>
      </div>

      <div className="between" style={{ marginTop: 22, paddingBottom: 12, borderBottom: "1px solid var(--line)" }}>
        <h3 style={{ margin: 0, fontWeight: 500, fontSize: 19 }}>Next {AHEAD} days</h3>
        <span className="muted" style={{ fontSize: 14 }}>Payout balance after</span>
      </div>
      <table className="t plain">
        <tbody>
          <tr>
            <td className="muted">Today</td>
            <td>Current balance</td>
            <td />
            <td className="right num">{balance === null ? "—" : amount(balance)}</td>
          </tr>
          {rows.length === 0 && <tr><td colSpan={4} className="muted">No payment of this bill falls in the next {AHEAD} days.</td></tr>}
          {rows.map(({ it, after, short }) => (
            <tr key={it.period}>
              <td className="muted">{shortDate(it.due_at)}</td>
              <td>
                Payment {it.period + 1}{" "}
                {it.open_proposal_id ? <Chip tone="gold">Waiting for you</Chip> : short ? <Chip tone="gold">Short</Chip> : it.decision.outcome === "pay" ? <Chip tone="green">Agent will pay</Chip> : it.decision.outcome === "refuse" && it.decision.reason !== "not_due_yet" ? <Chip tone="red">{reason(it.decision.reason)}</Chip> : null}
              </td>
              <td className="right num">−{amount(it.amount)}</td>
              <td className="right num" style={{ color: short ? "var(--red)" : undefined }}>{after === null ? "—" : amount(after)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {firstShort ? (
        <div className="card gold between" style={{ padding: "18px 22px", marginTop: 20 }}>
          <div>
            <div style={{ fontSize: 17 }}>On {shortDate(firstShort.it.due_at)} the balance dips {naira(firstShort.short)} under your buffer</div>
            <div style={{ color: "#6d4c12", fontSize: 14, marginTop: 4 }}>
              Top up the payout account before then. {b.critical ? "This bill is critical, so it is still paid first." : "Until then the agent sends this payment to you instead of paying it."}
            </div>
          </div>
          {p && <button className="btn primary" onClick={() => go(`#/app/approvals/${p.id}`)}>Review it</button>}
        </div>
      ) : p ? (
        <div className="card gold between" style={{ padding: "18px 22px", marginTop: 20 }}>
          <div>
            <div style={{ fontSize: 17 }}>Waiting for your countersignature</div>
            <div style={{ color: "#6d4c12", fontSize: 14, marginTop: 4 }}>{reason(p.reason_code)}. {p.note}</div>
          </div>
          <button className="btn primary" onClick={() => go(`#/app/approvals/${p.id}`)}>Review it</button>
        </div>
      ) : null}

      <div className="between" style={{ marginTop: 26, paddingBottom: 12, borderBottom: "1px solid var(--line)" }}>
        <h3 style={{ margin: 0, fontWeight: 500, fontSize: 19 }}>Rules for this bill</h3>
        <a className="linkbtn" href="#/app/rules">Edit in Rules</a>
      </div>
      <div className="kv"><span>Payee</span><span>{payee ? (payee.status === "allowed" ? "Approved" : payee.status === "blocked" ? "Blocked" : "Not approved yet: first payment comes to you") : "—"}</span></div>
      <div className="kv"><span>Bank's name on the account</span><span>{payee?.resolved_name ?? "Not returned"}{payee?.name_check === "mismatch" ? " (doesn't match)" : ""}</span></div>
      <div className="kv"><span>Paid alone up to</span><span>{b.currency !== company.currency ? `No: it is in ${b.currency} and your limits are in ${company.currency}, so you countersign` : b.amount > company.per_payment_cap ? `No: over your ${naira(company.per_payment_cap)} limit, so you countersign` : `Yes, under your ${naira(company.per_payment_cap)} limit`}</span></div>
      <div className="kv"><span>Critical</span><span>{b.critical ? "Yes: paid before other bills" : "No"}</span></div>
      <div className="kv"><span>Repeats</span><span>{REPEATS[b.interval_months] ?? `Every ${b.interval_months} months`}{b.periods ? `, ${plural(b.periods, "time")}` : ""}, from {shortDate(b.first_due)}</span></div>
      <div className="kv"><span>Listed from</span><span>{b.source === "invoice" ? "An invoice Claude read" : b.source === "import" ? "An Excel import" : "Typed in"}</span></div>
    </div>
  );
}
