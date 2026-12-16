import { startTelegramLink, TELEGRAM_BOT } from "../components/telegram.ts";
import { useState } from "react";
import { api, type Forecast } from "../api.ts";
import { go, useCompany } from "../App.tsx";
import { AddPayeeModal, ExportModal, NewBillModal } from "../components/forms.tsx";
import { Chip, Icon, LineMark, Loading, Modal, errorText, toast, useLoad } from "../components/ui.tsx";
import { ACTIVITY_TONE, reason } from "../reasons.ts";
import { age, ago, amount, baseCurrency, compact, longToday, naira, plural, shortDate } from "../format.ts";

const DAY = 86_400_000;

export default function Overview() {
  const { company, version, agentKey } = useCompany();
  const [modal, setModal] = useState<"bill" | "export" | "payee" | null>(null);
  const d = useLoad(
    async () => {
      const [co, f, open, act, due, payees, payments, setup] = await Promise.all([
        api.company(company.id),
        api.forecast(company.id, 14),
        api.proposals(company.id, "open"),
        api.activity(company.id, "30d"),
        api.due(company.id, 14),
        api.payees(company.id),
        api.payments(company.id),
        api.setup(company.id),
      ]);
      return { setup, co, f, open: open.proposals, act: act.items, due: due.items, payees: payees.payees, payments: payments.payments };
    },
    [company.id, version],
  );
  if (!d.data) return <Loading error={d.error} />;
  const { co, f, open, act, due, payees, payments, setup } = d.data;
  const shortDays = f.days.filter((x) => x.bills.length && x.balance_after < f.cash_buffer).length;
  const since = Date.now() - DAY;
  const spent24 = payments.filter((p) => p.paid_by === "agent" && (p.status === "pending" || p.status === "success") && new Date(p.created_at).getTime() > since).reduce((a, p) => a + p.amount, 0);
  const outNext = f.days.reduce((a, x) => a + x.out, 0);
  const decisions = act.filter((a) => a.type !== "Rule change").slice(0, 4);
  const keyDays = agentKey ? Math.max(0, Math.ceil((new Date(agentKey.expires_at).getTime() - Date.now()) / DAY)) : 0;

  return (
    <>
      <div className="head">
        <div>
          <h1>Overview</h1>
          <p>
            {longToday()}, {shortDays ? plural(shortDays, "shortfall") + " ahead" : "no shortfall ahead"}, {open.length ? `${plural(open.length, "item")} need${open.length === 1 ? "s" : ""} you` : "nothing needs you"}
          </p>
        </div>
        <div className="actions">
          <button className="btn" onClick={() => setModal("export")}>Export</button>
          <button className="btn primary" onClick={() => setModal("bill")}>New bill</button>
        </div>
      </div>

      {(setup.done < setup.total || (co.balance !== null && co.balance <= company.cash_buffer)) && <Setup company={company.name.replace(/ \(demo\)$/, "")} setup={setup} balance={co.balance} onPayee={() => setModal("payee")} onBill={() => setModal("bill")} />}

      <div className="grid g-main" style={{ alignItems: "start" }}>
        <div className="card">
          <div className="muted">Payout account balance</div>
          <div className="row" style={{ alignItems: "baseline", marginTop: 6 }}>
            <span className="big">{co.balance === null ? "—" : amount(co.balance)}</span>
            <span className="muted">{baseCurrency()}</span>
          </div>
          <div className="between" style={{ marginTop: 6 }}>
            <span className="muted">{plural(due.length, "bill")} due in the next 14 days, {naira(outNext)} out</span>
            <span className="row muted" style={{ fontSize: 14, gap: 18 }}>
              <span className="row" style={{ gap: 6 }}><Swatch kind="solid" /> Balance after bills</span>
              <span className="row" style={{ gap: 6 }}><Swatch kind="gold" /> Cash buffer</span>
            </span>
          </div>
          <BalanceChart f={f} />
        </div>

        <div className="card gold">
          <div className="between">
            <h3>Needs you</h3>
            <span style={{ color: "#9a6a1c" }}>{open.length} open</span>
          </div>
          {open.length === 0 ? (
            <p className="muted" style={{ marginBottom: 0 }}>Nothing is waiting. The agent pays what is inside your line and sends the rest here and to Telegram.</p>
          ) : (
            <>
              {open.slice(0, 3).map((p) => (
                <a key={p.id} href={`#/app/approvals/${p.id}`} className="card" style={{ display: "block", padding: "16px 18px", marginTop: 14, color: "inherit" }}>
                  <div className="between">
                    <strong style={{ fontWeight: 500 }}>Pay {p.payee_name}</strong>
                    <span className="num">{naira(p.amount, { currency: p.currency })}</span>
                  </div>
                  <div className="muted" style={{ fontSize: 14, marginTop: 4 }}>{reason(p.reason_code)}{p.memo ? `, ${p.memo}` : ""}</div>
                </a>
              ))}
              <button className="btn primary block" style={{ marginTop: 16 }} onClick={() => go("#/app/approvals")}>
                Review {plural(open.length, "item")}
              </button>
            </>
          )}
        </div>
      </div>

      <div className="grid g-3" style={{ marginTop: 28 }}>
        <StatCard
          title="Bills ahead"
          sub="Next 14 days, against the balance"
          tag="14 days"
          value={amount(outNext)}
          fill={co.balance ? Math.min(1, outNext / co.balance) : 0}
          warn={Boolean(f.shortfall)}
          note={`${plural(due.length, "payment")}, ${due.filter((x) => x.decision.outcome === "pay" || x.decision.reason === "not_due_yet").length} inside your line`}
          chip={
            co.balance === null ? <Chip tone="grey">Balance unavailable</Chip> : f.shortfall ? <Chip tone="gold">Under the buffer on {shortDate(f.shortfall.date)}</Chip> : <Chip tone="green">Covered, {compact(co.balance - outNext - company.cash_buffer)} spare</Chip>
          }
        />
        <StatCard
          title="Agent"
          sub={agentKey ? (agentKey.last_used_at ? `Key "${agentKey.label}", checked in ${ago(agentKey.last_used_at)}` : `Key "${agentKey.label}", no check-in yet`) : "No agent key"}
          tag="24 hours"
          value={amount(spent24)}
          fill={Math.min(1, spent24 / Math.max(1, company.daily_cap))}
          warn={spent24 > company.daily_cap * 0.8}
          note={`Paid alone in 24 hours, of the ${naira(company.daily_cap)} limit`}
          chip={company.paused ? <Chip tone="red">Paused</Chip> : agentKey ? <Chip tone={keyDays <= 3 ? "gold" : "green"}>Key ends in {plural(keyDays, "day")}</Chip> : <Chip tone="gold">Not hired</Chip>}
        />
        <StatCard
          title="Payees"
          sub={company.telegram_chat_id ? "Telegram linked for countersigning" : "Telegram not linked yet"}
          tag="Banks"
          value={String(payees.filter((p) => p.status === "allowed").length)}
          unit={`of ${payees.length} approved`}
          fill={payees.length ? payees.filter((p) => p.status === "allowed").length / payees.length : 0}
          note={`${payees.filter((p) => p.name_check === "mismatch").length} with a bank-name mismatch, ${payees.filter((p) => p.status === "blocked").length} blocked`}
          chip={payees.some((p) => p.name_check === "mismatch" && p.status !== "blocked") ? <Chip tone="gold">Check a bank name</Chip> : payees.length ? <Chip tone="green">Names checked with banks</Chip> : <Chip tone="grey">No payees yet</Chip>}
        />
      </div>

      <div className="grid g-split" style={{ marginTop: 28, gridTemplateColumns: "minmax(0,1.15fr) minmax(0,1fr)" }}>
        <div className="card">
          <div className="between">
            <div>
              <h3>Countersign's decisions</h3>
              <div className="sub">Every move, with the rule it checked</div>
            </div>
            <a className="linkbtn" href="#/app/activity">View all</a>
          </div>
          <div className="list" style={{ marginTop: 10 }}>
            {decisions.length === 0 && <p className="muted">Nothing yet. The agent checks the bills every round.</p>}
            {decisions.map((a) => (
              <div key={a.id} className="item">
                <div className="between">
                  <div className="row" style={{ minWidth: 0 }}>
                    <Chip tone={ACTIVITY_TONE[a.type] ?? "grey"}>{chipLabel(a.type, a.outcome)}</Chip>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.what.replace(/^Settled: /, "")}</span>
                  </div>
                  <div className="row" style={{ flex: "none" }}>
                    {a.amount !== null && <span className="num">{naira(Math.round(Math.abs(a.amount) * 100), { currency: a.currency })}</span>}
                    <span className="muted" style={{ fontSize: 14 }}>{age(a.at)} ago</span>
                  </div>
                </div>
                <div className="muted" style={{ marginTop: 6 }}>{a.outcome === "Settled" ? "The money reached the payee's bank" : a.rule || a.explanation || a.outcome}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="grid" style={{ gap: 28 }}>
          <div className="card">
            <h3>Upcoming payments</h3>
            <div className="sub">Next 14 days, {naira(outNext)} out</div>
            <table className="t" style={{ marginTop: 16 }}>
              <thead>
                <tr><th>Payee</th><th>Due</th><th className="right">Amount</th><th className="right">Status</th></tr>
              </thead>
              <tbody>
                {due.length === 0 && <tr><td colSpan={4} className="muted">No bills due in the next 14 days.</td></tr>}
                {due.slice(0, 6).map((it) => {
                  const short = f.days.find((x) => x.bills.some((b) => b.bill_id === it.bill_id && b.period === it.period) && x.balance_after < f.cash_buffer);
                  return (
                    <tr key={`${it.bill_id}-${it.period}`} className="clickable" onClick={() => go(`#/app/bills/${it.bill_id}`)}>
                      <td>{it.payee.name}</td>
                      <td className="nowrap">{shortDate(it.due_at)}</td>
                      <td className="right num">{it.currency && it.currency !== baseCurrency() ? naira(it.amount, { currency: it.currency }) : amount(it.amount)}</td>
                      <td className="right">{dueChip(it.open_proposal_id, it.decision.outcome, it.decision.reason, short ? f.cash_buffer - short.balance_after : 0)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="card">
            <div className="between">
              <div className="row"><LineMark size={30} /> <h3>Active rules</h3></div>
              <span className="muted" style={{ fontSize: 14 }}>Checked on every payment</span>
            </div>
            <div style={{ marginTop: 8 }}>
              <div className="kv"><span>Per payment</span><span className="num">{naira(company.per_payment_cap)}</span></div>
              <div className="kv"><span>Per 24 hours</span><span className="num">{naira(spent24)} of {naira(company.daily_cap)} used by the agent</span></div>
              <div className="kv"><span>Cash buffer</span><span className="num">{naira(company.cash_buffer)}</span></div>
              <div className="kv"><span>Approved payees</span><span>{plural(payees.filter((p) => p.status === "allowed").length, "account")}</span></div>
              <div className="kv"><span>Blocked payees</span><span>{plural(payees.filter((p) => p.status === "blocked").length, "account")}</span></div>
              <div className="kv"><span>New payees and bank-name mismatches</span><span>Always need you</span></div>
            </div>
          </div>
        </div>
      </div>

      {modal === "bill" && <NewBillModal onClose={() => setModal(null)} />}
      {modal === "export" && <ExportModal onClose={() => setModal(null)} />}
      {modal === "payee" && <AddPayeeModal onClose={() => setModal(null)} />}
    </>
  );
}

function chipLabel(type: string, outcome: string) {
  if (type === "Paid by the agent") return "Auto";
  if (type === "Countersigned") return "Countersigned";
  if (type === "Sent to you") return "Needs approval";
  if (type === "Refused") return "Refused";
  if (type === "Rejected") return "Rejected";
  if (type === "Bank update") return outcome === "Settled" ? "Settled" : outcome;
  return type;
}

function dueChip(openId: string | null, outcome: string, why: string, short: number) {
  if (openId) return <Chip tone="gold">Needs you</Chip>;
  if (short > 0) return <Chip tone="gold">Short {compact(short)}</Chip>;
  if (outcome === "pay") return <Chip tone="green">Agent will pay</Chip>;
  if (outcome === "needs_owner") return <Chip tone="gold">{reason(why)}</Chip>;
  if (why === "not_due_yet") return <Chip tone="grey">Waiting</Chip>;
  return <Chip tone="red">{reason(why)}</Chip>;
}

const Swatch = ({ kind }: { kind: "solid" | "gold" }) => (
  <svg width="22" height="4" aria-hidden>
    <path d="M0 2H22" stroke={kind === "solid" ? "#0f5e52" : "#b8812a"} strokeWidth="2" strokeDasharray={kind === "gold" ? "3 3" : undefined} />
  </svg>
);

function StatCard(p: { title: string; sub: string; tag: string; value: string; unit?: string; fill: number; warn?: boolean; note: string; chip: React.ReactNode }) {
  return (
    <div className="card">
      <div className="between" style={{ alignItems: "flex-start" }}>
        <div style={{ minWidth: 0 }}>
          <h3>{p.title}</h3>
          <div className="mono muted" style={{ marginTop: 4 }}>{p.sub}</div>
        </div>
        <span className="tag">{p.tag}</span>
      </div>
      <div className="row" style={{ alignItems: "baseline", marginTop: 18 }}>
        <span className="big md">{p.value}</span>
        <span className="muted">{p.unit ?? baseCurrency()}</span>
      </div>
      <div className="bar" style={{ marginTop: 14 }}><i style={{ width: `${Math.round(p.fill * 100)}%`, background: p.warn ? "var(--gold)" : undefined }} /></div>
      <div style={{ margin: "10px 0 14px", fontSize: 15 }}>{p.note}</div>
      {p.chip}
    </div>
  );
}

/** The balance after each day's bills, as a step line, against the cash buffer. */
function BalanceChart({ f }: { f: Forecast }) {
  const W = 640, H = 250, L = 52, R = 10, T = 20, B = 30;
  const pts = [{ x: 0, v: f.balance }, ...f.days.map((d, i) => ({ x: i, v: d.balance_after }))];
  const values = [f.balance, f.cash_buffer, 0, ...f.days.map((d) => d.balance_after)];
  const max = Math.max(...values) * 1.12 || 1;
  const min = Math.min(0, ...values);
  const n = Math.max(1, f.days.length - 1);
  const X = (i: number) => L + (i / n) * (W - L - R);
  const Y = (v: number) => T + (1 - (v - min) / (max - min)) * (H - T - B);
  let path = `M${X(0)} ${Y(f.balance)}`;
  f.days.forEach((d, i) => {
    path += `H${X(i)}V${Y(d.balance_after)}`;
  });
  path += `H${X(n)}`;
  void pts;
  const short = f.shortfall ? f.days.findIndex((d) => d.date === f.shortfall!.date) : -1;
  const ticks = [0, Math.round(n * 0.25), Math.round(n * 0.5), Math.round(n * 0.75), n];
  const biggest = f.days.reduce((b, d, i) => (d.out > (f.days[b]?.out ?? 0) ? i : b), 0);
  return (
    <div style={{ marginTop: 16 }}>
      <div className="muted" style={{ fontSize: 14 }}>Next 14 days</div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Balance after each day's bills over the next 14 days, against the cash buffer">
        {[max, (max + min) / 2, 0].map((v) => (
          <g key={v}>
            <path d={`M${L} ${Y(v)}H${W - R}`} stroke="#e6ecea" />
            <text x={L - 10} y={Y(v) + 4} textAnchor="end" fontSize="12" fill="#7d8f93">{compact(v)}</text>
          </g>
        ))}
        <path d={`${path}V${Y(min)}H${X(0)}z`} fill="#0f5e52" opacity="0.06" />
        <path d={`M${L} ${Y(f.cash_buffer)}H${W - R}`} stroke="#b8812a" strokeWidth="1.6" strokeDasharray="5 5" />
        <path d={path} fill="none" stroke="#0f5e52" strokeWidth="2.6" />
        {f.days[biggest] && f.days[biggest]!.out > 0 && short !== biggest && (
          <Callout x={X(biggest)} y={Y(f.days[biggest]!.balance_after)} tone="gold" text={`−${compact(f.days[biggest]!.out)}, ${f.days[biggest]!.bills[0]?.payee ?? ""}${f.days[biggest]!.bills.length > 1 ? ` +${f.days[biggest]!.bills.length - 1}` : ""}`} W={W} />
        )}
        {short >= 0 && (
          <Callout x={X(short)} y={Y(f.days[short]!.balance_after)} tone="red" text={`Under the buffer ${shortDate(f.days[short]!.date)}`} W={W} />
        )}
        {ticks.map((i) => f.days[i] && (
          <text key={i} x={X(i)} y={H - 8} textAnchor={i === 0 ? "start" : i === n ? "end" : "middle"} fontSize="12" fill="#7d8f93">{shortDate(f.days[i]!.date)}</text>
        ))}
      </svg>
      {f.shortfall && (
        <div className="row" style={{ color: "var(--red)", fontSize: 14 }}>
          <Icon name="alert" size={16} /> {naira(f.cash_buffer - f.shortfall.balance_after)} short of the buffer on {shortDate(f.shortfall.date)}. Top up the payout account, or critical bills go first and the rest wait for you.
        </div>
      )}
    </div>
  );
}

function Callout({ x, y, text, tone, W }: { x: number; y: number; text: string; tone: "gold" | "red"; W: number }) {
  const c = tone === "gold" ? "#b8812a" : "#c0392b";
  const w = text.length * 6.6 + 20;
  const left = x + 14 + w > W ? x - 14 - w : x + 14;
  const ty = Math.max(4, Math.min(y - 34, 200));
  return (
    <g>
      <circle cx={x} cy={y} r="6" fill="#fff" stroke={c} strokeWidth="2.2" />
      <rect x={left} y={ty} width={w} height="26" rx="5" fill="#fff" stroke={c} />
      <text x={left + 11} y={ty + 17} fontSize="13" fill={c}>{text}</text>
    </g>
  );
}

const STEP_NOTE: Record<string, string> = {
  limits: "Per payment, per 24 hours, and the cash buffer the agent must keep",
  payee: "Suppliers and staff. Countersign asks each bank whose name is on the account",
  bill: "What, to whom, how much and when: typed in, read from an invoice, or imported from Excel",
  agent: "A key that can only pay listed bills inside your line, or send them to you",
  telegram: "Countersign or reject from your phone, with the reason attached",
  first_payment: "The agent pays the first bill that falls due inside your line",
  fund: "Money in the account the agent pays from, above your cash buffer",
};

/** "Finish setting up" (Keel) / "Get started" (Sluice): the list to fill in after naming the company. Hidden once all are done. */
function Setup({ company, setup, balance, onPayee, onBill }: { company: string; setup: { steps: { key: string; label: string; done: boolean }[]; done: number; total: number }; balance: number | null; onPayee: () => void; onBill: () => void }) {
  const { company: co, refresh } = useCompany();
  const [key, setKey] = useState<{ token: string; expires: string } | null>(null);
  const [link, setLink] = useState<{ code: string; instructions: string } | null>(null);
  const bot = TELEGRAM_BOT;
  // Sluice's "Fund the vault": here, money in the payout account above the cash buffer.
  const funded = balance !== null && balance > co.cash_buffer;
  const steps = [...setup.steps];
  steps.splice(1, 0, { key: "fund", label: "Fund the payout account", done: funded });
  const done = steps.filter((x) => x.done).length;
  const action: Record<string, React.ReactNode> = {
    limits: <button className="btn small" onClick={() => go("#/app/rules")}>Set limits</button>,
    fund: <button className="btn small" onClick={() => go("#/app/bills")}>See what's due</button>,
    payee: <button className="btn primary small" onClick={onPayee}>Add payee</button>,
    bill: <button className="btn small" onClick={onBill}>New bill</button>,
    agent: <button className="btn small" onClick={() => api.hireAgent(co.id, "agent", 90, true).then(() => (toast("Countersign is running the agent for you."), refresh()), (e) => toast(errorText(e)))}>Hire the agent</button>,
    telegram: <button className="btn small" onClick={() => startTelegramLink(co.id, setLink)}>Link Telegram</button>,
  };
  const next = steps.find((x) => !x.done);
  return (
    <section className="setup">
      <div>
        <h2>Finish setting up {company}</h2>
        <p className="why">
          {done} of {steps.length} done. Your line is already drawn.{" "}
          {next?.key === "payee" || next?.key === "bill" ? "Until there's a payee and a bill, the agent has nothing it may pay." : next?.key === "fund" ? `Top up the payout account above the ${naira(co.cash_buffer)} cash buffer, or the agent holds every bill.` : "A few steps left before the agent looks after this company's bills."}
        </p>
        <div className="bar" style={{ marginTop: 14 }}><i style={{ width: `${Math.round((done / steps.length) * 100)}%` }} /></div>
      </div>
      <div className="checklist">
        {steps.map((x) => (
          <div key={x.key} className={`ck${x.done ? " done" : ""}${x.key === next?.key ? " next" : ""}`}>
            <span className="box">{x.done && <Icon name="check" size={13} stroke={2.5} />}</span>
            <span className="t">
              <b>{x.label}</b>
              <span>{STEP_NOTE[x.key] ?? ""}</span>
            </span>
            {!x.done && action[x.key]}
          </div>
        ))}
      </div>
      {key && (
        <Modal title="Your agent's key" sub="Shown once. Put it in the agent's COUNTERSIGN_AGENT_KEY setting." onClose={() => (setKey(null), refresh())}>
          <code className="key" style={{ display: "block", wordBreak: "break-all", padding: 14 }}>{key.token}</code>
          <p className="muted" style={{ fontSize: 14 }}>It works until {shortDate(key.expires)}. It can pay listed bills inside your line or send them to you, nothing else. Rotate or revoke it in Rules.</p>
          <div className="foot">
            <button className="btn" onClick={() => navigator.clipboard.writeText(key.token).then(() => toast("Copied."), () => {})}>Copy key</button>
            <button className="btn primary" onClick={() => (setKey(null), refresh())}>Done</button>
          </div>
        </Modal>
      )}
      {link && (
        <Modal title="Link Telegram" sub="Countersign and reject from your phone." onClose={() => (setLink(null), refresh())}>
          <p>{bot ? <><a className="btn primary" href={`https://t.me/${bot}?start=${link.code}`} target="_blank" rel="noreferrer">Open @{bot} and link</a> or send</> : "Send"} this to the Countersign bot on Telegram, within 15 minutes:</p>
          <code className="key" style={{ display: "block", padding: 14, fontSize: 18 }}>/link {link.code}</code>
          <p className="muted" style={{ fontSize: 14 }}>The code works once. When the bot replies "Linked", bills that need you arrive there with Countersign, Reject and Reject and block payee buttons.</p>
          <div className="foot"><button className="btn primary" onClick={() => (setLink(null), refresh())}>Done</button></div>
        </Modal>
      )}
    </section>
  );
}
