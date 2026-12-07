import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, type AgentKey, type Company } from "./api.ts";
import { demoMode, enterDemo, restore, sendLink, signOut } from "./auth.ts";
import { Icon, Toasts, errorText, toast } from "./components/ui.tsx";
import { ago, naira, toKobo } from "./format.ts";
import Activity from "./pages/Activity.tsx";
import Approvals from "./pages/Approvals.tsx";
import Bills from "./pages/Bills.tsx";
import Landing from "./pages/Landing.tsx";
import Overview from "./pages/Overview.tsx";
import Rules from "./pages/Rules.tsx";

// ------------------------------------------------------------- routing

function useHash() {
  const [hash, setHash] = useState(location.hash || "#/");
  useEffect(() => {
    const on = () => setHash(location.hash || "#/");
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash;
}
export const go = (path: string) => {
  location.hash = path;
};

// ------------------------------------------------------------- context

interface Ctx {
  company: Company;
  companies: Company[];
  openCount: number;
  agentKey: AgentKey | null;
  /** Bumped after anything changes, so every screen reloads. */
  version: number;
  refresh: () => void;
  setCompanyId: (id: string) => void;
}
const CompanyCtx = createContext<Ctx | null>(null);
export const useCompany = () => {
  const c = useContext(CompanyCtx);
  if (!c) throw new Error("No company");
  return c;
};

const PAGES = [
  { key: "overview", label: "Overview", icon: "overview" },
  { key: "approvals", label: "Approvals", icon: "approvals" },
  { key: "activity", label: "Activity", icon: "activity" },
  { key: "rules", label: "Rules", icon: "rules" },
  { key: "bills", label: "Bills", icon: "bills" },
] as const;

export default function App() {
  const hash = useHash();
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  useEffect(() => {
    restore().then(setSignedIn);
  }, []);

  if (!hash.startsWith("#/app")) return <Landing />;
  if (signedIn === null) return <div className="spinner">Loading…</div>;
  if (!signedIn) return <SignIn onIn={() => setSignedIn(true)} />;
  return (
    <>
      <Shell page={hash.split("/")[2] ?? "overview"} sub={hash.split("/")[3]} onSignOut={() => signOut().then(() => setSignedIn(false))} />
      <Toasts />
    </>
  );
}

// ------------------------------------------------------------- sign in

function SignIn({ onIn }: { onIn: () => void }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="signin">
      <div className="card">
        <a className="wordmark" href="#/" style={{ padding: 0 }}>COUNTERSIGN</a>
        <h2 className="serif" style={{ fontSize: 32, margin: "26px 0 8px" }}>Sign in</h2>
        {demoMode ? (
          <>
            <p className="muted">This copy runs in demo mode: a made-up company, a demo bank and no real money.</p>
            <button className="btn primary block" onClick={() => (enterDemo(), onIn())}>Open the demo</button>
          </>
        ) : sent ? (
          <div className="ok">Check {email} for a sign-in link.</div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendLink(email).then(() => setSent(true), (x) => setErr(errorText(x)));
            }}
          >
            <p className="muted">We'll email you a link. No password.</p>
            <div className="field">
              <label htmlFor="email">Work email</label>
              <input id="email" className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            {err && <div className="error">{err}</div>}
            <button className="btn primary block" style={{ marginTop: 10 }}>Email me a link</button>
          </form>
        )}
      </div>
    </div>
  );
}

// --------------------------------------------------------------- shell

function Shell({ page, sub, onSignOut }: { page: string; sub?: string; onSignOut: () => void }) {
  const [companies, setCompanies] = useState<Company[] | null>(null);
  const [companyId, setCompanyIdState] = useState<string | null>(localStorage.getItem("countersign.company"));
  const [openCount, setOpenCount] = useState(0);
  const [agentKey, setAgentKey] = useState<AgentKey | null>(null);
  const [version, setVersion] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const setCompanyId = (id: string) => {
    localStorage.setItem("countersign.company", id);
    setCompanyIdState(id);
  };

  useEffect(() => {
    api.companies().then((r) => setCompanies(r.companies), (e) => setErr(errorText(e)));
  }, [version]);

  const company = companies?.find((c) => c.id === companyId) ?? companies?.[0] ?? null;

  // The sidebar's badge and agent panel; refreshed every 20 seconds.
  useEffect(() => {
    if (!company) return;
    const load = () => {
      api.proposals(company.id, "open").then((r) => setOpenCount(r.proposals.length), () => {});
      api.agentKeys(company.id).then((r) => setAgentKey(r.keys.find((k) => !k.revoked_at && new Date(k.expires_at) > new Date()) ?? null), () => {});
    };
    load();
    const t = window.setInterval(load, 20_000);
    return () => window.clearInterval(t);
  }, [company?.id, version]);

  if (err) return <div className="signin"><div className="card"><div className="error">{err}</div><button className="btn" style={{ marginTop: 14 }} onClick={onSignOut}>Sign out</button></div></div>;
  if (!companies) return <div className="spinner">Loading…</div>;
  if (!company) return <CreateCompany onDone={(c) => (setCompanyId(c.id), refresh())} />;

  const ctx: Ctx = { company, companies, openCount, agentKey, version, refresh, setCompanyId };
  const current = PAGES.find((p) => p.key === page)?.key ?? "overview";
  return (
    <CompanyCtx.Provider value={ctx}>
      <div className="app">
        <aside className="side">
          <a className="wordmark" href="#/">COUNTERSIGN</a>
          <div className="cobox">
            <div className="between">
              {companies.length > 1 ? (
                <select value={company.id} onChange={(e) => setCompanyId(e.target.value)} aria-label="Company">
                  {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              ) : (
                <span style={{ fontWeight: 500 }}>{company.name.replace(/ \(demo\)$/, "")}</span>
              )}
              <span className="tag">{demoMode ? "Demo" : "Live"}</span>
            </div>
            <div className="mono muted" style={{ marginTop: 6 }}>{company.owner_email ?? "Demo bank · Naira"}</div>
          </div>
          <nav className="nav">
            {PAGES.map((p) => (
              <a key={p.key} href={`#/app/${p.key}`} className={current === p.key ? "on" : ""}>
                <Icon name={p.icon} />
                {p.label}
                {p.key === "approvals" && openCount > 0 && <span className="count">{openCount}</span>}
              </a>
            ))}
          </nav>
          <AgentPanel />
          <button className="linkbtn signout" onClick={onSignOut}>Sign out</button>
        </aside>
        <main className="main">
          {current === "overview" && <Overview />}
          {current === "approvals" && <Approvals selected={sub} />}
          {current === "activity" && <Activity />}
          {current === "rules" && <Rules />}
          {current === "bills" && <Bills selected={sub} />}
        </main>
      </div>
    </CompanyCtx.Provider>
  );
}

/** "Countersign is running": the agent's key, when it last checked in, and the pause switch. */
function AgentPanel() {
  const { company, agentKey, refresh } = useCompany();
  const [, tick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => tick((x) => x + 1), 5000);
    return () => window.clearInterval(t);
  }, []);
  const toggle = async () => {
    try {
      if (company.paused) await api.unpause(company.id);
      else await api.pause(company.id);
      toast(company.paused ? "Payments resumed." : "Paused. The agent will pay nothing until you resume.");
      refresh();
    } catch (e) {
      toast(errorText(e));
    }
  };
  const state = company.paused ? "stop" : agentKey ? "" : "off";
  const title = company.paused ? "Payments paused" : agentKey ? "Countersign is running" : "The agent is not hired";
  const line = company.paused
    ? "The agent can pay nothing"
    : agentKey
      ? agentKey.last_used_at ? `Agent checked in ${ago(agentKey.last_used_at)}` : "Waiting for the agent's first check-in"
      : "Create an agent key in Rules";
  return (
    <div className="status">
      <div className="row"><span className={`dot ${state}`} /> <span style={{ fontSize: 17 }}>{title}</span></div>
      <small>{line}</small>
      <button className="btn ghost-dark block" onClick={toggle}>
        <Icon name={company.paused ? "check" : "pause"} size={18} /> {company.paused ? "Resume payments" : "Pause all payments"}
      </button>
    </div>
  );
}

function CreateCompany({ onDone }: { onDone: (c: Company) => void }) {
  const [name, setName] = useState("");
  const [cap, setCap] = useState("500,000");
  const [daily, setDaily] = useState("1,000,000");
  const [buffer, setBuffer] = useState("500,000");
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="signin">
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          api
            .createCompany(name, { per_payment_cap: toKobo(cap), daily_cap: toKobo(daily), cash_buffer: toKobo(buffer) })
            .then((r) => onDone(r.company), (x) => setErr(errorText(x)));
        }}
      >
        <span className="wordmark" style={{ padding: 0 }}>COUNTERSIGN</span>
        <h2 className="serif" style={{ fontSize: 32, margin: "22px 0 6px" }}>Draw your line</h2>
        <p className="muted">The agent pays alone only inside these limits. You can change them later in Rules.</p>
        <Field label="Company name"><input className="input" required value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Per payment, at most (₦)"><input className="input" required value={cap} onChange={(e) => setCap(e.target.value)} /></Field>
        <Field label="Per 24 hours, at most (₦)"><input className="input" required value={daily} onChange={(e) => setDaily(e.target.value)} /></Field>
        <Field label="Always keep at least (₦), the cash buffer"><input className="input" required value={buffer} onChange={(e) => setBuffer(e.target.value)} /></Field>
        {err && <div className="error">{err}</div>}
        <button className="btn primary block" style={{ marginTop: 8 }}>Create company</button>
        <p className="muted" style={{ fontSize: 13 }}>Example: with these, a {naira(45_000_00)} hosting bill is paid alone; {naira(2_400_000_00)} rent waits for you.</p>
      </form>
    </div>
  );
}

export const Field = ({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) => (
  <div className="field">
    <label>{label}</label>
    {children}
    {hint && <span className="muted" style={{ fontSize: 13 }}>{hint}</span>}
  </div>
);
