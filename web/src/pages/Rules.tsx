import { useState } from "react";
import { api, type Company, type Payee, type Payment, type Proposal } from "../api.ts";
import { go, useCompany } from "../App.tsx";
import { AddPayeeModal } from "../components/forms.tsx";
import { Chip, Loading, Modal, errorText, toast, useLoad } from "../components/ui.tsx";
import { naira, plural, shortDate, toKobo } from "../format.ts";

export default function Rules() {
  const { company, version, agentKey, refresh } = useCompany();
  const [adding, setAdding] = useState(false);
  const d = useLoad(
    async () => {
      const [payees, open, payments, banks] = await Promise.all([api.payees(company.id), api.proposals(company.id, "open"), api.payments(company.id), api.banks()]);
      return { payees: payees.payees, open: open.proposals, payments: payments.payments, banks: new Map(banks.banks.map((b) => [b.code, b.name])) };
    },
    [company.id, version],
  );
  if (!d.data) return <Loading error={d.error} />;
  const { payees, open, payments, banks } = d.data;
  const mismatch = payees.find((p) => p.name_check === "mismatch" && p.status !== "blocked");
  const unusual = open.find((p) => p.reason_code === "unusual_amount");

  return (
    <>
      <div className="head">
        <div>
          <h1>Rules</h1>
          <p>Checked by the server on every payment. Only you can change them; the agent's key can't.</p>
        </div>
      </div>

      {mismatch ? (
        <MismatchBanner p={mismatch} bank={banks.get(mismatch.bank_code) ?? mismatch.bank_code} onDone={refresh} />
      ) : unusual ? (
        <UnusualBanner p={unusual} history={payments.filter((x) => x.payee_name === unusual.payee_name && x.status === "success").slice(0, 4).reverse()} />
      ) : null}

      <div className="grid g-rules" style={{ marginTop: mismatch || unusual ? 28 : 0 }}>
        <Limits company={company} onSaved={refresh} />
        <div className="card">
          <div className="between">
            <div>
              <h3>Payees</h3>
              <div className="sub">Only approved payees are paid without asking</div>
            </div>
            <button className="btn" onClick={() => setAdding(true)}>Add payee</button>
          </div>
          <div className="list" style={{ marginTop: 10 }}>
            {payees.filter((p) => p.status !== "blocked").map((p) => <PayeeRow key={p.id} p={p} bank={banks.get(p.bank_code) ?? p.bank_code} onDone={refresh} />)}
            {payees.length === 0 && <p className="muted">No payees yet. Add one, or list a bill from an invoice.</p>}
            {payees.some((p) => p.status === "blocked") && (
              <div className="item between">
                <div>
                  <div>{plural(payees.filter((p) => p.status === "blocked").length, "blocked account")}</div>
                  <div className="muted" style={{ fontSize: 14 }}>{payees.filter((p) => p.status === "blocked").map((p) => p.display_name).join(", ")}</div>
                </div>
                <Chip tone="red">Blocked</Chip>
              </div>
            )}
          </div>
        </div>
      </div>

      <AgentBand company={company} hasKey={Boolean(agentKey)} keyLabel={agentKey ? `${agentKey.label === "hosted" ? "Hosted agent" : `Key "${agentKey.label}"`}, ends ${shortDate(agentKey.expires_at)}` : "No agent key yet"} onDone={refresh} />
      {adding && <AddPayeeModal onClose={() => setAdding(false)} />}
    </>
  );
}

function MismatchBanner({ p, bank, onDone }: { p: Payee; bank: string; onDone: () => void }) {
  const { company } = useCompany();
  return (
    <div className="card gold" style={{ display: "grid", gridTemplateColumns: "1fr auto auto", gap: 30, alignItems: "center" }}>
      <div>
        <div className="row">
          <span className="chip" style={{ background: "#fff", color: "#9a6a1c" }}>The bank's name doesn't match</span>
          <span style={{ color: "#9a6a1c", fontSize: 14 }}>Checked {shortDate(p.created_at)}</span>
        </div>
        <div className="row" style={{ fontSize: 24, margin: "14px 0 10px", flexWrap: "wrap" }}>
          <span>{p.display_name}</span>
          <span className="muted">→</span>
          <span>{p.resolved_name ?? "No name returned"}</span>
        </div>
        <div style={{ color: "#6d4c12" }}>The agent won't pay this account alone. Fake "new bank details" invoices look exactly like this.</div>
      </div>
      <div className="card" style={{ padding: "16px 20px" }}>
        <div className="muted" style={{ fontSize: 14 }}>On file</div>
        <div className="kv" style={{ padding: "8px 0" }}><span>Bank</span><span>{bank}</span></div>
        <div className="kv" style={{ padding: "8px 0" }}><span>Account</span><span className="mono">{p.account_number_masked}</span></div>
      </div>
      <div className="grid" style={{ gap: 10 }}>
        <button className="btn danger" onClick={() => api.setPayee(company.id, p.id, "blocked").then(() => (toast(`${p.display_name} is blocked.`), onDone()), (e) => toast(errorText(e)))}>Block payee</button>
        <button className="btn" onClick={() => api.setPayee(company.id, p.id, "allowed", true).then(() => (toast("Accepted. The agent may pay this account inside your limits."), onDone()), (e) => toast(errorText(e)))}>The bank's name is right</button>
      </div>
    </div>
  );
}

function UnusualBanner({ p, history }: { p: Proposal; history: Payment[] }) {
  const all = [...history.map((h) => ({ label: shortDate(h.created_at), v: h.amount, hi: false })), { label: "Now", v: p.amount, hi: true }];
  const max = Math.max(...all.map((x) => x.v));
  return (
    <div className="card gold" style={{ display: "grid", gridTemplateColumns: "1fr auto auto", gap: 30, alignItems: "center" }}>
      <div>
        <div className="row">
          <span className="chip" style={{ background: "#fff", color: "#9a6a1c" }}>Unusual amount</span>
          <span style={{ color: "#9a6a1c", fontSize: 14 }}>Sent to you {shortDate(p.created_at)}</span>
        </div>
        <div style={{ fontSize: 24, margin: "14px 0 10px" }}>{p.payee_name}: {naira(p.amount)}</div>
        <div style={{ color: "#6d4c12" }}>More than 25% above this payee's usual amount, so the agent sent it to you instead of paying.</div>
      </div>
      <div className="card" style={{ padding: "16px 20px" }}>
        <div className="muted" style={{ fontSize: 14, marginBottom: 8 }}>Last payments to {p.payee_name}</div>
        <div className="bars">
          {all.map((x) => (
            <div key={x.label + x.v}>
              <strong className="num" style={{ fontSize: 12 }}>{naira(x.v).replace(",000", "k")}</strong>
              <i className={x.hi ? "hi" : ""} style={{ height: `${Math.max(8, (x.v / max) * 70)}px` }} />
              <span className="muted">{x.label}</span>
            </div>
          ))}
        </div>
      </div>
      <button className="btn primary" onClick={() => go(`#/app/approvals/${p.id}`)}>Review it</button>
    </div>
  );
}

function Limits({ company, onSaved }: { company: Company; onSaved: () => void }) {
  const fmt = (k: number) => (k / 100).toLocaleString("en-NG");
  const [cap, setCap] = useState(fmt(company.per_payment_cap));
  const [daily, setDaily] = useState(fmt(company.daily_cap));
  const [buffer, setBuffer] = useState(fmt(company.cash_buffer));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const changed = toKobo(cap) !== company.per_payment_cap || toKobo(daily) !== company.daily_cap || toKobo(buffer) !== company.cash_buffer;
  const Row = ({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) => (
    <div className="item between">
      <div>
        <div>{title}</div>
        <div className="muted" style={{ fontSize: 14, marginTop: 3 }}>{sub}</div>
      </div>
      {children}
    </div>
  );
  const input = (v: string, set: (s: string) => void, label: string) => (
    <div className="unit-input" style={{ width: 210 }}>
      <input className="input num" aria-label={label} value={v} onChange={(e) => set(e.target.value)} />
      <span className="unit">NGN</span>
    </div>
  );
  return (
    <div className="card">
      <h3>Spending limits</h3>
      <div className="sub">Every agent payment</div>
      <div className="list" style={{ marginTop: 10, borderTop: "1px solid var(--line-2)" }}>
        <Row title="Per payment" sub="Biggest single payment without you">{input(cap, setCap, "Per payment")}</Row>
        <Row title="Per 24 hours" sub="Total the agent may pay without you">{input(daily, setDaily, "Per 24 hours")}</Row>
        <Row title="Cash buffer" sub="Never pay below this balance without you">{input(buffer, setBuffer, "Cash buffer")}</Row>
        <Row title="Unusual amount" sub="Above a payee's usual amount goes to you">
          <div className="unit-input" style={{ width: 210 }}><input className="input num" value="25" readOnly aria-label="Unusual amount" /><span className="unit">%</span></div>
        </Row>
        <Row title="Payments in 24 hours" sub="More than this, and the rest go to you">
          <div className="unit-input" style={{ width: 210 }}><input className="input num" value="32" readOnly aria-label="Payments in 24 hours" /><span className="unit">max</span></div>
        </Row>
      </div>
      {changed && (
        <form
          style={{ marginTop: 16 }}
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await api.updateCompany(company.id, { limits: { per_payment_cap: toKobo(cap), daily_cap: toKobo(daily), cash_buffer: toKobo(buffer) }, reason });
              toast("Limits saved. The change is in the audit log and the Excel report.");
              setReason("");
              onSaved();
            } catch (x) {
              toast(errorText(x));
            } finally {
              setBusy(false);
            }
          }}
        >
          <input className="input" placeholder="Why? (kept in the audit log)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
          <div className="row" style={{ justifyContent: "flex-end", marginTop: 10 }}>
            <button type="button" className="btn" onClick={() => (setCap(fmt(company.per_payment_cap)), setDaily(fmt(company.daily_cap)), setBuffer(fmt(company.cash_buffer)))}>Undo</button>
            <button className="btn primary" disabled={busy}>Save limits</button>
          </div>
        </form>
      )}
    </div>
  );
}

function PayeeRow({ p, bank, onDone }: { p: Payee; bank: string; onDone: () => void }) {
  const { company } = useCompany();
  const chip =
    p.name_check === "mismatch" ? <Chip tone="gold">Name mismatch</Chip>
    : p.status === "allowed" ? <Chip tone="green">Approved</Chip>
    : <Chip tone="gold">Not approved</Chip>;
  const nameNote = p.name_check === "match" ? "name matches" : p.name_check === "acknowledged" ? "name accepted by you" : p.name_check === "unavailable" ? "bank gave no name" : `bank says ${p.resolved_name}`;
  return (
    <div className="item between">
      <div style={{ minWidth: 0 }}>
        <div>{p.display_name}</div>
        <div className="muted" style={{ marginTop: 3, fontSize: 14 }}><span className="mono">{p.account_number_masked}</span> · {bank} · <span style={{ color: p.name_check === "mismatch" ? "var(--red)" : undefined }}>{nameNote}</span></div>
      </div>
      <div className="row" style={{ flex: "none" }}>
        {p.status === "unknown" && p.name_check !== "mismatch" && (
          <button className="linkbtn" style={{ color: "var(--green)" }} onClick={() => api.setPayee(company.id, p.id, "allowed").then(() => (toast(`${p.display_name} approved.`), onDone()), (e) => toast(errorText(e)))}>Approve</button>
        )}
        {chip}
      </div>
    </div>
  );
}

function AgentBand({ company, hasKey, keyLabel, onDone }: { company: Company; hasKey: boolean; keyLabel: string; onDone: () => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [link, setLink] = useState<{ code: string; instructions: string } | null>(null);
  const bot = import.meta.env.VITE_TELEGRAM_BOT as string | undefined;
  const hire = async () => {
    try {
      await api.hireAgent(company.id, "agent", 90, true);
      toast("Countersign is running the agent for you. It checks every 15 minutes.");
      onDone();
    } catch (e) {
      toast(errorText(e));
    }
  };
  const rotate = async () => {
    if (hasKey && !confirm("Make a new agent key to run yourself? Any agent running now, hosted or not, stops at once, so update your own agent with the new key.")) return;
    try {
      const r = await api.hireAgent(company.id, "agent", 30);
      if (r.token) setToken(r.token);
      onDone();
    } catch (e) {
      toast(errorText(e));
    }
  };
  return (
    <div className="card dark" style={{ marginTop: 28, display: "grid", gridTemplateColumns: "1fr auto", gap: 30, alignItems: "center" }}>
      <div>
        <h3 style={{ fontSize: 20 }}>What the agent can and cannot do</h3>
        <p style={{ color: "#bccbd0", margin: "10px 0 14px" }}>
          Its key can only pay a listed bill, or send one to you. It can't change limits, add payees, approve anything or send money to any other account. Every payment is checked again on the server.
        </p>
        <code className="key">{keyLabel}, 30-day keys{company.telegram_chat_id ? ", Telegram linked" : ""}</code>
      </div>
      <div className="grid" style={{ gap: 10, minWidth: 260 }}>
        <button className="btn ghost-dark" style={{ color: "#f08b7c", borderColor: "#6b3a35" }} onClick={() => (company.paused ? api.unpause(company.id) : api.pause(company.id)).then(() => (toast(company.paused ? "Payments resumed." : "Paused. The agent will pay nothing until you resume."), onDone()), (e) => toast(errorText(e)))}>
          {company.paused ? "Resume payments" : "Pause all payments"}
        </button>
        <button className="btn ghost-dark" onClick={hire}>{hasKey ? "Hire the agent again (hosted)" : "Hire the agent (Countersign runs it)"}</button>
        <button className="btn ghost-dark" onClick={rotate}>Run it myself: make a key</button>
        <button className="btn ghost-dark" onClick={() => api.telegramLink(company.id).then(setLink, (e) => toast(errorText(e)))}>{company.telegram_chat_id ? "Link Telegram again" : "Link Telegram"}</button>
      </div>
      {token && (
        <Modal title="The agent's new key" sub="Shown once. Put it in the agent's AGENT_TOKEN setting. It works for 30 days." onClose={() => setToken(null)}>
          <code className="key" style={{ display: "block", wordBreak: "break-all", padding: 14 }}>{token}</code>
          <div className="foot"><button className="btn primary" onClick={() => navigator.clipboard.writeText(token).then(() => toast("Copied."))}>Copy</button></div>
        </Modal>
      )}
      {link && (
        <Modal title="Link Telegram" sub="Countersign and reject from your phone." onClose={() => setLink(null)}>
          <p>{bot ? <><a className="btn primary" href={`https://t.me/${bot}?start=${link.code}`} target="_blank" rel="noreferrer">Open @{bot} and link</a> or send</> : "Send"} this to the Countersign bot on Telegram, within 15 minutes:</p>
          <code className="key" style={{ display: "block", padding: 14, fontSize: 18 }}>/link {link.code}</code>
          <p className="muted" style={{ fontSize: 14 }}>The code works once. When the bot replies "Linked", bills that need you arrive there with Countersign, Reject and Reject and block payee buttons.</p>
        </Modal>
      )}
    </div>
  );
}
