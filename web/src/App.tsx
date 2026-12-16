import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, type AgentKey, type Company } from "./api.ts";
import { demoMode, restore, signOut, whoAmI } from "./auth.ts";
import { Icon, Toasts, errorText, toast } from "./components/ui.tsx";
import { ago, naira, setBaseCurrency } from "./format.ts";
import Activity from "./pages/Activity.tsx";
import Approvals from "./pages/Approvals.tsx";
import Bills from "./pages/Bills.tsx";
import Docs from "./pages/Docs.tsx";
import HowItWorks from "./pages/HowItWorks.tsx";
import Landing from "./pages/Landing.tsx";
import { CompanyPicker, CreateCompanyPanel, SignInPanel } from "./pages/Onboarding.tsx";
import Overview from "./pages/Overview.tsx";
import Rules from "./pages/Rules.tsx";
import Settings from "./pages/Settings.tsx";
import SecurityPage from "./pages/SecurityPage.tsx";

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
  { key: "settings", label: "Settings", icon: "settings" },
] as const;

export default function App() {
  const hash = useHash();
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  useEffect(() => {
    restore().then(setSignedIn);
  }, []);

  if (hash.startsWith("#/how-it-works")) return <HowItWorks />;
  if (hash.startsWith("#/security")) return <SecurityPage />;
  if (hash.startsWith("#/docs")) return <Docs />;
  if (!hash.startsWith("#/app")) return <Landing />;
  if (signedIn === null) return <div className="spinner">Loading…</div>;
  if (!signedIn) return <SignInPanel onIn={() => setSignedIn(true)} />;
  return (
    <>
      <Shell page={hash.split("/")[2] ?? "overview"} sub={hash.split("/")[3]} onSignOut={() => signOut().then(() => setSignedIn(false))} />
      <Toasts />
    </>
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

  const [adding, setAdding] = useState(false);
  const chosen = companies?.find((c) => c.id === companyId) ?? null;
  // One company: open it. Several and none chosen yet: let the owner choose.
  const company = chosen ?? (companies && companies.length === 1 ? companies[0]! : null);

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
  const created = (c: Company) => (setCompanyId(c.id), setAdding(false), go("#/app/overview"), refresh());
  if (companies.length === 0 || adding)
    return <CreateCompanyPanel first={companies.length === 0} onCreated={created} onClose={companies.length ? () => setAdding(false) : undefined} onSignOut={onSignOut} />;
  if (!company) return <CompanyPicker companies={companies} onPick={setCompanyId} onAdd={() => setAdding(true)} onSignOut={onSignOut} />;

  setBaseCurrency(company.currency);
  const ctx: Ctx = { company, companies, openCount, agentKey, version, refresh, setCompanyId };
  const current = PAGES.find((p) => p.key === page)?.key ?? "overview";
  return (
    <CompanyCtx.Provider value={ctx}>
      <div className="app">
        <aside className="side">
          <a className="wordmark" href="#/">COUNTERSIGN</a>
          <CompanySwitch company={company} companies={companies} onPick={setCompanyId} onAdd={() => setAdding(true)} />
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
          <div className="signedin">
            <span className="muted" title={whoAmI()?.email ?? undefined}>{whoAmI()?.email ?? whoAmI()?.name ?? ""}</span>
            <button className="linkbtn" onClick={onSignOut}>Sign out</button>
          </div>
        </aside>
        <main className="main page-in" key={current}>
          {current === "overview" && <Overview />}
          {current === "approvals" && <Approvals selected={sub} />}
          {current === "activity" && <Activity />}
          {current === "rules" && <Rules />}
          {current === "bills" && <Bills selected={sub} />}
          {current === "settings" && <Settings />}
        </main>
      </div>
    </CompanyCtx.Provider>
  );
}

/** The company card at the top of the sidebar. Clicking it opens "Your companies" and "Add a company". */
function CompanySwitch({ company, companies, onPick, onAdd }: { company: Company; companies: Company[]; onPick: (id: string) => void; onAdd: () => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target as HTMLElement).closest(".cs")) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => (document.removeEventListener("mousedown", close), document.removeEventListener("keydown", close));
  }, [open]);
  return (
    <div className="cs">
      <button className={`cobox${open ? " open" : ""}`} onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>
        <div className="between">
          <span style={{ fontWeight: 500 }}>{company.name.replace(/ \(demo\)$/, "")}</span>
          <span className="tag">{demoMode ? "Demo" : "Live"}</span>
        </div>
        <div className="muted" style={{ marginTop: 6, fontSize: 13 }}>{naira(company.per_payment_cap, { currency: company.currency })} per payment · {company.paused ? "paused" : "running"}</div>
      </button>
      {open && (
        <div className="cs-menu" role="menu">
          <p className="muted" style={{ fontSize: 12, margin: "4px 10px 6px" }}>Your companies</p>
          {companies.map((c) => (
            <button key={c.id} role="menuitem" className={`cs-item${c.id === company.id ? " on" : ""}`} onClick={() => (onPick(c.id), setOpen(false), go("#/app/overview"))}>
              <span className="badge">{(c.name.trim()[0] ?? "?").toUpperCase()}</span>
              <span>{c.name}</span>
            </button>
          ))}
          <button role="menuitem" className="cs-item add" onClick={() => (setOpen(false), onAdd())}>+ Add a company</button>
        </div>
      )}
    </div>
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
      : "Hire the agent in Settings";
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

export const Field = ({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) => (
  <div className="field">
    <label>{label}</label>
    {children}
    {hint && <span className="muted" style={{ fontSize: 13 }}>{hint}</span>}
  </div>
);
