// The treasury as it looks once you're in, with sample figures. Shown blurred and inert
// behind the first-visit cards (as Keel and Sluice do), never interactive.
import { Chip, Icon, LineMark } from "./ui.tsx";

const NAV = [
  ["overview", "Overview"],
  ["approvals", "Approvals"],
  ["activity", "Activity"],
  ["rules", "Rules"],
  ["bills", "Bills"],
] as const;

const DECISIONS: [Parameters<typeof Chip>[0]["tone"], string, string, string, string][] = [
  ["green", "Auto", "Northwind Hosting: web hosting", "₦45,000", "Inside every limit"],
  ["gold", "Needs approval", "Adeola Properties: office rent", "₦2,400,000", "Over the per-payment limit"],
  ["red", "Refused", "Northwind Hosting: \"new bank details\"", "₦45,000", "Bank's name does not match"],
  ["grey", "Settled", "Funmilayo Adebayo: salary", "₦350,000", "The money reached the payee's bank"],
];

const UPCOMING: [string, string, string, Parameters<typeof Chip>[0]["tone"], string][] = [
  ["Adeola Properties", "Dec 10", "2,400,000.00", "gold", "Needs you"],
  ["Funmilayo Adebayo", "Dec 12", "350,000.00", "green", "Agent will pay"],
  ["BrightPath Internet", "Dec 14", "38,500.00", "green", "Agent will pay"],
  ["Ibrahim Musa", "Dec 15", "280,000.00", "gold", "Short ₦120k"],
];

export function TreasuryPreview() {
  return (
    <div className="app">
      <aside className="side">
        <span className="wordmark">COUNTERSIGN</span>
        <div className="cobox">
          <div className="between">
            <span style={{ fontWeight: 500 }}>Kora Design Studio</span>
            <span className="tag">Live</span>
          </div>
          <div className="muted" style={{ marginTop: 6, fontSize: 13 }}>₦500,000 per payment · running</div>
        </div>
        <nav className="nav">
          {NAV.map(([k, l]) => (
            <a key={k} className={k === "overview" ? "on" : ""}>
              <Icon name={k} />
              {l}
              {k === "approvals" && <span className="count">2</span>}
            </a>
          ))}
        </nav>
        <div className="status">
          <div className="row"><span className="dot" /> <span style={{ fontSize: 17 }}>Countersign is running</span></div>
          <small>Agent checked in 12s ago</small>
          <span className="btn ghost-dark block"><Icon name="pause" size={18} /> Pause all payments</span>
        </div>
      </aside>
      <main className="main">
        <div className="head">
          <div>
            <h1>Overview</h1>
            <p>Monday, 7 December, 1 shortfall ahead, 2 items need you</p>
          </div>
          <div className="actions">
            <span className="btn">Export</span>
            <span className="btn primary">New bill</span>
          </div>
        </div>
        <div className="grid g-main" style={{ alignItems: "start" }}>
          <div className="card">
            <div className="muted">Payout account balance</div>
            <div className="row" style={{ alignItems: "baseline", marginTop: 6 }}>
              <span className="big">4,286,500.00</span>
              <span className="muted">NGN</span>
            </div>
            <div className="muted" style={{ marginTop: 6 }}>6 bills due in the next 14 days, ₦3,158,500 out</div>
            <svg viewBox="0 0 640 230" width="100%" style={{ marginTop: 16 }} aria-hidden>
              {[30, 105, 180].map((y) => <path key={y} d={`M50 ${y}H630`} stroke="#e6ecea" />)}
              <path d="M50 40H170V60H300V150H420V165H520V172H630V200H50z" fill="#0f5e52" opacity="0.06" />
              <path d="M50 150H630" stroke="#b8812a" strokeWidth="1.6" strokeDasharray="5 5" />
              <path d="M50 40H170V60H300V150H420V165H520V172H630" fill="none" stroke="#0f5e52" strokeWidth="2.6" />
              <circle cx="420" cy="165" r="6" fill="#fff" stroke="#c0392b" strokeWidth="2.2" />
              <rect x="434" y="176" width="160" height="26" rx="5" fill="#fff" stroke="#c0392b" />
              <text x="445" y="193" fontSize="13" fill="#c0392b">Under the buffer Dec 15</text>
            </svg>
          </div>
          <div className="card gold">
            <div className="between"><h3>Needs you</h3><span style={{ color: "#9a6a1c" }}>2 open</span></div>
            {[["Pay Adeola Properties", "₦2,400,000", "Over the per-payment limit, office rent"], ["Pay Northwind Hosting", "₦45,000", "Bank's name does not match"]].map(([a, b, c]) => (
              <div key={a} className="card" style={{ padding: "16px 18px", marginTop: 14 }}>
                <div className="between"><span>{a}</span><span className="num">{b}</span></div>
                <div className="muted" style={{ fontSize: 14, marginTop: 4 }}>{c}</div>
              </div>
            ))}
            <span className="btn primary block" style={{ marginTop: 16 }}>Review 2 items</span>
          </div>
        </div>
        <div className="grid g-3" style={{ marginTop: 28 }}>
          {[["Bills ahead", "3,158,500.00", 70, "Under the buffer on Dec 15"], ["Agent", "713,500.00", 71, "Key ends in 30 days"], ["Payees", "5", 83, "Names checked with banks"]].map(([t, v, w, c]) => (
            <div key={t as string} className="card">
              <h3>{t}</h3>
              <div className="row" style={{ alignItems: "baseline", marginTop: 18 }}><span className="big md">{v}</span><span className="muted">NGN</span></div>
              <div className="bar" style={{ marginTop: 14 }}><i style={{ width: `${w}%` }} /></div>
              <div style={{ marginTop: 14 }}><Chip tone={t === "Bills ahead" ? "gold" : "green"}>{c}</Chip></div>
            </div>
          ))}
        </div>
        <div className="grid g-split" style={{ marginTop: 28, gridTemplateColumns: "minmax(0,1.15fr) minmax(0,1fr)" }}>
          <div className="card">
            <h3>Countersign's decisions</h3>
            <div className="sub">Every move, with the rule it checked</div>
            <div className="list" style={{ marginTop: 10 }}>
              {DECISIONS.map(([tone, chip, what, amt, rule]) => (
                <div key={what} className="item">
                  <div className="between"><div className="row"><Chip tone={tone}>{chip}</Chip><span>{what}</span></div><span className="num">{amt}</span></div>
                  <div className="muted" style={{ marginTop: 6 }}>{rule}</div>
                </div>
              ))}
            </div>
          </div>
          <div className="card">
            <div className="row"><LineMark size={30} /><h3>Upcoming payments</h3></div>
            <table className="t" style={{ marginTop: 16 }}>
              <tbody>
                {UPCOMING.map(([p, d, a, tone, s]) => (
                  <tr key={p}><td>{p}</td><td>{d}</td><td className="right num">{a}</td><td className="right"><Chip tone={tone}>{s}</Chip></td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </main>
    </div>
  );
}
