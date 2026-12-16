import { useState } from "react";
import { api, type Company, type Proposal } from "../api.ts";
import { go, useCompany } from "../App.tsx";
import { Chip, Icon, Loading, errorText, toast, useLoad } from "../components/ui.tsx";
import { age, amount, naira, shortDate } from "../format.ts";
import { reason } from "../reasons.ts";

export default function Approvals({ selected }: { selected?: string }) {
  const { company, version, refresh } = useCompany();
  const [tab, setTab] = useState<"open" | "decided">("open");
  const d = useLoad(
    async () => {
      const [all, banks, co] = await Promise.all([api.proposals(company.id), api.banks(), api.company(company.id)]);
      return { all: all.proposals, banks: new Map(banks.banks.map((b) => [b.code, b.name])), balance: co.balance };
    },
    [company.id, version],
  );
  if (!d.data) return <Loading error={d.error} />;
  const open = d.data.all.filter((p) => p.status === "open");
  const decided = d.data.all.filter((p) => p.status !== "open").sort((a, b) => (b.decided_at ?? b.created_at).localeCompare(a.decided_at ?? a.created_at)).slice(0, 20);
  const shown = tab === "open" ? open : decided;
  const current = d.data.all.find((p) => p.id === selected) ?? shown[0] ?? open[0] ?? decided[0];

  return (
    <>
      <div className="head">
        <div>
          <h1>Approvals</h1>
          <p>{open.length ? `${open.length} waiting for you` : "Nothing waiting for you"}</p>
        </div>
      </div>
      <div className="grid g-split">
        <div className="card" style={{ padding: 20 }}>
          <div className="tabs">
            <button className={tab === "open" ? "on" : ""} onClick={() => setTab("open")}>Waiting ({open.length})</button>
            <button className={tab === "decided" ? "on" : ""} onClick={() => setTab("decided")}>Decided</button>
          </div>
          <div style={{ marginTop: 14 }}>
            {shown.length === 0 && <p className="muted" style={{ padding: "0 6px" }}>{tab === "open" ? "Nothing is waiting. Bills over your line, new payees and bank-name mismatches land here." : "Nothing decided yet."}</p>}
            {shown.map((p) => <ProposalCard key={p.id} p={p} on={p.id === current?.id} />)}
            {tab === "open" && decided.length > 0 && (
              <>
                <div className="muted" style={{ margin: "22px 14px 4px", fontSize: 14 }}>Recently decided</div>
                {decided.slice(0, 3).map((p) => <ProposalCard key={p.id} p={p} on={p.id === current?.id} />)}
              </>
            )}
          </div>
        </div>
        {current ? (
          <Detail key={current.id} p={current} company={company} bankName={d.data.banks.get(current.bank_code) ?? current.bank_code} balance={d.data.balance} onDone={() => (refresh(), d.reload())} />
        ) : (
          <div className="card">
            <h3>Nothing to countersign</h3>
            <p className="muted">When the agent finds a bill it may not pay alone, it lands here and on Telegram with the reason attached.</p>
          </div>
        )}
      </div>
    </>
  );
}

const statusChip = (p: Proposal) =>
  p.status === "open" ? <Chip tone="gold">{reason(p.reason_code)}</Chip>
  : p.status === "approved" ? <Chip tone="green">Countersigned</Chip>
  : p.status === "rejected" ? <Chip tone="red">Rejected</Chip>
  : <Chip tone="grey">Closed</Chip>;

function ProposalCard({ p, on }: { p: Proposal; on: boolean }) {
  return (
    <div className={`card clickable${on ? " selected" : ""}`} style={{ padding: "16px 18px", marginTop: 8, borderColor: on ? undefined : "transparent" }} onClick={() => go(`#/app/approvals/${p.id}`)}>
      <div className="between">
        {statusChip(p)}
        <span className="muted" style={{ fontSize: 13 }}>{age(p.decided_at ?? p.created_at)}</span>
      </div>
      <div className="between" style={{ marginTop: 10 }}>
        <span style={{ fontSize: 17 }}>Pay {p.payee_name}</span>
        <span className="num">{naira(p.amount, { currency: p.currency })}</span>
      </div>
      <div className="muted" style={{ marginTop: 6, fontSize: 15 }}>
        {p.status === "open" ? p.memo || "Listed bill" : p.status === "approved" ? `Countersigned${p.decided_by?.startsWith("telegram") ? " on Telegram" : ""}, ${shortDate(p.decided_at!)}` : p.status === "rejected" ? p.decision_note || `Rejected, ${shortDate(p.decided_at!)}` : "Closed: paid or cancelled another way"}
      </div>
    </div>
  );
}

function Detail({ p, company, bankName, balance, onDone }: { p: Proposal; company: Company; bankName: string; balance: number | null; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const checks = useLoad(() => api.checks(company.id, p.bill_id, p.period), [p.id, p.status]);
  const act = async (what: "approve" | "reject" | "block") => {
    if (what === "block" && !confirm(`Reject and block ${p.payee_name}? The agent will never pay this account again until you unblock it in Rules.`)) return;
    setBusy(true);
    try {
      if (what === "approve") {
        await api.approve(company.id, p.id);
        toast(`Countersigned. ${naira(p.amount, { currency: p.currency })} is on its way to ${p.payee_name}.`);
      } else {
        await api.reject(company.id, p.id, "", what === "block");
        toast(what === "block" ? `Rejected, and ${p.payee_name} is blocked.` : "Rejected. The agent won't propose this payment again unless you reopen it.");
      }
      onDone();
    } catch (e) {
      toast(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const nameLine =
    p.name_check === "match" ? "Bank's name matches" : p.name_check === "mismatch" ? `Bank says: ${p.resolved_name ?? "unknown"}` : p.name_check === "acknowledged" ? `You accepted: ${p.resolved_name ?? ""}` : "Bank didn't return a name";

  const why: string[] = [p.note || reason(p.reason_code) + "."];
  if (p.reason_code === "foreign_currency") why.push(`This bill is in ${p.currency}, and your limits are in ${company.currency}. Countersigning pays it from your ${p.currency} balance.`);
  if (p.reason_code === "over_per_payment_cap") why.push(`${naira(p.amount)} is over your ${naira(company.per_payment_cap)} per-payment limit.`);
  if (p.reason_code === "name_mismatch") why.push(`The invoice says ${p.payee_name}; the bank says the account belongs to ${p.resolved_name ?? "someone else"}. This is how fake "new bank details" invoices work.`);
  if (p.reason_code === "new_payee") why.push("The agent never pays an account you haven't approved. Countersigning this approves the payee too.");
  if (balance !== null && p.currency === company.currency) why.push(`After paying, the payout account would hold ${naira(balance - p.amount)}${balance - p.amount < company.cash_buffer ? `, under the ${naira(company.cash_buffer)} cash buffer` : ""}.`);
  if (p.critical) why.push("Marked critical: salaries or rent.");

  return (
    <div className="card" style={{ padding: "30px 34px" }}>
      <div className="row" style={{ flexWrap: "wrap" }}>
        {p.status === "open" ? <Chip tone="gold">Needs your countersignature</Chip> : statusChip(p)}
        <span className="muted" style={{ fontSize: 14 }}>Sent to you by the agent {age(p.created_at)} ago</span>
      </div>
      <h2 style={{ fontSize: 30, fontWeight: 500, margin: "16px 0 4px" }}>Pay {p.payee_name}</h2>
      <div className="row" style={{ alignItems: "baseline" }}>
        <span className="big">{amount(p.amount, p.currency)}</span>
        <span className="muted">{p.currency}</span>
      </div>

      <div className="flow flow-pay" style={{ marginTop: 22, gridTemplateColumns: "minmax(0,1fr) 150px minmax(0,1fr)", gap: 16 }}>
        <div className="end">
          <div className="muted" style={{ fontSize: 13 }}>Paystack</div>
          <div style={{ fontSize: 17, margin: "4px 0" }}>Payout account</div>
          <div className="muted num" style={{ fontSize: 13 }}>{balance === null || p.currency !== company.currency ? "Paid from your " + p.currency + " balance" : `${amount(balance)} → ${amount(balance - p.amount)}`}</div>
        </div>
        <div className="arrow">
          <Icon name="arrow" size={40} stroke={1.4} />
          Bank transfer
          <div className="muted" style={{ fontSize: 13, overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>{p.memo || "Listed bill"}</div>
        </div>
        <div className="end">
          <div className="muted" style={{ fontSize: 13 }}>{bankName}</div>
          <div style={{ fontSize: 17, margin: "4px 0" }}>{p.payee_name}</div>
          <div className="mono muted" style={{ fontSize: 13 }}>{p.account_masked}</div>
          <div style={{ fontSize: 14, marginTop: 2, color: p.name_check === "mismatch" ? "var(--red)" : "var(--muted)" }}>{nameLine}</div>
        </div>
      </div>

      <div className="row" style={{ marginTop: 26 }}><Icon name="anchor" /> <h3 style={{ margin: 0, fontWeight: 500, fontSize: 19 }}>Why it waits for you</h3></div>
      <ol className="why">{why.map((w) => <li key={w}>{w}</li>)}</ol>

      <div className="between" style={{ marginTop: 26, paddingBottom: 10, borderBottom: "1px solid var(--line)" }}>
        <div className="row"><Icon name="shield" /> <h3 style={{ margin: 0, fontWeight: 500, fontSize: 19 }}>Rule checks</h3></div>
        <span className="muted" style={{ fontSize: 14 }}>run again on the server when you countersign</span>
      </div>
      {!checks.data ? <Loading error={checks.error} /> : checks.data.checks.map((c) => (
        <div key={c.key} className="checkrow" title={c.detail}>
          <span className={`ic ${c.result}`}><Icon name={c.result === "pass" ? "check" : c.result === "owner" ? "shield" : "x"} size={16} stroke={2} /></span>
          <span>{c.label}</span>
          <span className="res" style={{ color: c.result === "pass" ? "var(--green)" : c.result === "owner" ? "var(--gold)" : "var(--red)" }}>
            {c.result === "pass" ? "Pass" : c.result === "owner" ? "Needs you" : "Refused"}
          </span>
        </div>
      ))}

      {p.status === "open" ? (
        <div className="between" style={{ marginTop: 26, paddingTop: 22, borderTop: "1px solid var(--line)", flexWrap: "wrap" }}>
          <div className="muted" style={{ fontSize: 14 }}>
            Or countersign on Telegram{company.telegram_chat_id ? "" : " once it's linked in Settings"}.
            <div>Every rule is checked again when you do.</div>
          </div>
          <div className="row">
            <button className="btn danger" disabled={busy} onClick={() => act("reject")}>Reject</button>
            <button className="btn" disabled={busy} onClick={() => act("block")}>Reject and block payee</button>
            <button className="btn primary" disabled={busy || checks.data?.checks.some((c) => c.result === "refuse")} onClick={() => act("approve")}>Countersign {naira(p.amount, { currency: p.currency })}</button>
          </div>
        </div>
      ) : (
        <div className="muted" style={{ marginTop: 22, paddingTop: 18, borderTop: "1px solid var(--line)" }}>
          {p.status === "approved" ? "Countersigned" : p.status === "rejected" ? "Rejected" : "Closed"}
          {p.decided_at ? ` on ${shortDate(p.decided_at)}` : ""}
          {p.decided_by ? ` by ${p.decided_by.startsWith("telegram") ? "you on Telegram" : p.decided_by.startsWith("owner") ? "you in the app" : "Countersign"}` : ""}
          {p.decision_note ? `: ${p.decision_note}` : "."}
          {p.status === "rejected" && (
            <button className="linkbtn" style={{ marginLeft: 10, color: "var(--green)" }} onClick={() => api.reopen(company.id, p.bill_id, p.period).then(() => (toast("Reopened. The agent will look at it again."), onDone()), (e) => toast(errorText(e)))}>Reopen this payment</button>
          )}
        </div>
      )}
    </div>
  );
}
