import { useState } from "react";
import { api, type AgentKey } from "../api.ts";
import { signOut, whoAmI } from "../auth.ts";
import { useCompany } from "../App.tsx";
import { startTelegramLink, TELEGRAM_BOT } from "../components/telegram.ts";
import { Chip, Modal, errorText, toast, useLoad } from "../components/ui.tsx";
import { naira, shortDate } from "../format.ts";
import { currencyInfo } from "../currency.ts";

const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const daysLeft = (iso: string) => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000));

/** One labelled row, like Rules: what it is on the left, the control on the right. */
const Row = ({ title, sub, children }: { title: string; sub?: React.ReactNode; children?: React.ReactNode }) => (
  <div className="item between">
    <div>
      <div>{title}</div>
      {sub && <div className="muted" style={{ fontSize: 14, marginTop: 3 }}>{sub}</div>}
    </div>
    {children}
  </div>
);

export default function Settings() {
  const { company, agentKey, refresh } = useCompany();
  const bot = TELEGRAM_BOT;
  const [name, setName] = useState(company.name);
  const [token, setToken] = useState<string | null>(null);
  const [link, setLink] = useState<{ code: string } | null>(null);
  const health = useLoad(() => api.health(), []);
  const bal = useLoad(() => api.company(company.id), [company.id]);
  const me = whoAmI();
  const hosted = agentKey?.label === "hosted";

  const run = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      toast(done);
      refresh();
    } catch (e) {
      toast(errorText(e));
    }
  };

  const agentStatus = (k: AgentKey | null) => {
    if (!k) return <Chip tone="grey">Not hired</Chip>;
    if (company.paused) return <Chip tone="red">Paused by you</Chip>;
    return <Chip tone="green">{hosted ? "Hosted by Countersign" : "Running on your side"}</Chip>;
  };

  return (
    <>
      <div className="head">
        <div>
          <h1>Settings</h1>
          <p>Your company, its agent, Telegram and your account. Limits and payees are in Rules.</p>
        </div>
      </div>

      <div className="card">
        <h3>The agent</h3>
        <p className="sub">It can only pay a bill you listed, to the account on file, inside your line, or send it to you. It can't change limits, add payees or approve anything.</p>
        <div style={{ marginTop: 14 }}>
          <Row title="Status" sub={agentKey ? (agentKey.last_used_at ? `Last checked in ${ago(agentKey.last_used_at)}` : "Waiting for its first check-in") : "Hire it to start paying bills"}>
            {agentStatus(agentKey)}
          </Row>
          {agentKey && (
            <Row title="Key" sub={`${hosted ? "Held by Countersign, never shown" : `"${agentKey.label}"`}. Ends ${shortDate(agentKey.expires_at)} (${daysLeft(agentKey.expires_at)} days left).`}>
              <button
                className="btn danger small"
                onClick={() => confirm("Revoke the agent now? It stops at once and pays nothing until you hire it again.") && run(() => api.fireAgent(company.id, agentKey.id), "Agent revoked.")}
              >
                Revoke now
              </button>
            </Row>
          )}
          <Row title="Schedule" sub="Checks what's due every 15 minutes. Each round's work shows in Activity, and Telegram tells you when it needs you." />
          <Row title={hosted ? "Hire again (hosted)" : "Let Countersign run it"} sub="No key to look after. Replaces any current key.">
            <button className="btn small" onClick={() => run(() => api.hireAgent(company.id, "agent", 90, true), "Countersign is running the agent for you.")}>{agentKey && hosted ? "Renew" : "Hire the agent"}</button>
          </Row>
          <Row title="Run it yourself" sub="A 30-day key for your own agent. Shown once, and replaces any current key.">
            <button
              className="btn small"
              onClick={() => (!agentKey || confirm("Make a key to run yourself? The current agent, hosted or not, stops at once.")) && api.hireAgent(company.id, "agent", 30).then((r) => (setToken(r.token), refresh()), (e) => toast(errorText(e)))}
            >
              Make a key
            </button>
          </Row>
        </div>
      </div>

      <div className="card" style={{ marginTop: 22 }}>
        <h3>Pause</h3>
        <p className="sub">Stops every payment, hosted or self-run, until you resume. Only you can resume, from here.</p>
        <div style={{ marginTop: 14 }}>
          <Row title={company.paused ? "Payments are paused" : "Payments are running"} sub={company.paused ? "The agent pays nothing and proposes nothing." : "Pause it any time; bills stay listed."}>
            <button className={company.paused ? "btn primary small" : "btn danger small"} onClick={() => run(() => (company.paused ? api.unpause(company.id) : api.pause(company.id)), company.paused ? "Payments resumed." : "Paused. The agent will pay nothing until you resume.")}>
              {company.paused ? "Resume payments" : "Pause all payments"}
            </button>
          </Row>
        </div>
      </div>

      <div className="card" style={{ marginTop: 22 }}>
        <h3>Telegram</h3>
        <p className="sub">Countersign or reject a bill from your phone. Linking takes a one-time code that expires in 15 minutes.</p>
        <div style={{ marginTop: 14 }}>
          <Row title={company.telegram_chat_id ? "Linked" : "Not linked"} sub={company.telegram_chat_id ? "Bills that need you arrive there with Countersign, Reject and Reject and block payee buttons." : "Until it's linked, approve bills here on the Approvals page."}>
            <span className="row" style={{ gap: 8 }}>
              <button className="btn small" onClick={() => startTelegramLink(company.id, setLink)}>{company.telegram_chat_id ? "Link again" : "Link Telegram"}</button>
              {company.telegram_chat_id && <button className="btn small" onClick={() => confirm("Unlink Telegram? Alerts stop until you link again.") && run(() => api.telegramUnlink(company.id), "Telegram unlinked.")}>Unlink</button>}
            </span>
          </Row>
        </div>
      </div>

      <div className="card" style={{ marginTop: 22 }}>
        <h3>Company</h3>
        <div style={{ marginTop: 14 }}>
          <Row title="Name" sub="Shown in the sidebar, alerts and reports.">
            <span className="row" style={{ gap: 8 }}>
              <input className="input" style={{ width: 240 }} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} aria-label="Company name" />
              <button className="btn small" disabled={!name.trim() || name.trim() === company.name} onClick={() => run(() => api.updateCompany(company.id, { name: name.trim() }), "Renamed.")}>Save</button>
            </span>
          </Row>
          <Row title="Pays from" sub={health.data?.provider === "demo" ? "The demo bank: made-up accounts, nothing real moves." : `${health.data?.provider ?? "…"} (real transfers)`}>
            <span>{bal.data?.balance != null ? naira(bal.data.balance) : "—"}</span>
          </Row>
          <Row title="Currency" sub="Set when the company was made. Limits and the balance are in it; add another company for another country.">
            <span>{currencyInfo(company.currency).name} ({company.currency})</span>
          </Row>
          <Row title="Created" sub={shortDate(company.created_at)} />
        </div>
      </div>

      <div className="card" style={{ marginTop: 22 }}>
        <h3>Your account</h3>
        <div style={{ marginTop: 14 }}>
          <Row title="Signed in as" sub={me?.email ?? me?.name ?? "demo owner"}>
            <button className="btn small" onClick={() => signOut().then(() => { location.hash = "#/"; location.reload(); })}>Sign out</button>
          </Row>
        </div>
      </div>

      {token && (
        <Modal title="The agent's new key" sub="Shown once. Put it in the agent's COUNTERSIGN_AGENT_KEY setting. It works for 30 days." onClose={() => setToken(null)}>
          <code className="key" style={{ display: "block", wordBreak: "break-all", padding: 14 }}>{token}</code>
          <div className="foot"><button className="btn primary" onClick={() => navigator.clipboard.writeText(token).then(() => toast("Copied."))}>Copy</button></div>
        </Modal>
      )}
      {link && (
        <Modal title="Link Telegram" sub="Countersign and reject from your phone." onClose={() => setLink(null)}>
          {bot ? (
            <>
              <p>Telegram should have opened. If it didn't, tap here:</p>
              <a className="btn primary" href={`https://t.me/${bot}?start=${link.code}`} target="_blank" rel="noreferrer">Open @{bot} and tap Start</a>
              <p className="muted" style={{ fontSize: 14 }}>Or send <code>/link {link.code}</code> to the bot yourself. The code works once and expires in 15 minutes.</p>
            </>
          ) : (
            <>
              <p className="muted">This copy of Countersign has no Telegram bot connected, so there is nothing to open. If you run the bot yourself, send this to it within 15 minutes:</p>
              <code className="key" style={{ display: "block", padding: 14, fontSize: 18 }}>/link {link.code}</code>
            </>
          )}
        </Modal>
      )}
    </>
  );
}
