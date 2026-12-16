// The first visit, as in a bank app: sign in with Google, name your first company and
// draw its line, hire the agent. With several companies, choose one.
import { useEffect, useState, type ReactNode } from "react";
import { api, type Company } from "../api.ts";
import { demoMode, enterDemo, signInWithGoogle, takeSignInError, whoAmI } from "../auth.ts";
import { Icon, LineMark, errorText, toast } from "../components/ui.tsx";
import { naira, setBaseCurrency, symbol, toKobo } from "../format.ts";
import { CURRENCIES } from "../currency.ts";
import { TreasuryPreview } from "../components/Preview.tsx";

/** A centred card over the treasury, blurred behind it: what opens once you're in. */
export function Panel({ children, wide, label, onClose, above }: { children: ReactNode; wide?: boolean; label: string; onClose?: () => void; above?: ReactNode }) {
  useEffect(() => {
    if (!onClose) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <>
    <div className="ob-behind" aria-hidden ref={(el) => el?.setAttribute("inert", "")}>
      <TreasuryPreview />
    </div>
    <div className="ob" onMouseDown={(e) => onClose && e.target === e.currentTarget && onClose()}>
      {above}
      <section className={`ob-card${wide ? " wide" : ""}`} role="dialog" aria-label={label}>
        {onClose && (
          <button className="linkbtn ob-close" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        )}
        {children}
      </section>
    </div>
    </>
  );
}

const Promises = () => (
  <div className="ob-promises">
    <div><LineMark size={30} /> Nothing is paid alone until you draw the line</div>
    <div><span style={{ color: "var(--green)", display: "inline-flex" }}><Icon name="shield" size={22} /></span> The server checks every payment against it, and refuses anything past it</div>
  </div>
);

export const GoogleG = () => (
  <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden>
    <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
    <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
    <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
    <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
  </svg>
);

// ------------------------------------------------------------- sign in

export function SignInPanel({ onIn }: { onIn: () => void }) {
  const [err, setErr] = useState<string | null>(() => takeSignInError());
  const [busy, setBusy] = useState(false);
  return (
    <Panel label="Sign in" above={<a className="wordmark ob-wordmark" href="#/">COUNTERSIGN</a>}>
      <div className="ob-center">
        <h1 className="ob-title">Sign in to open your treasury</h1>
        <p className="ob-lead">
          Your Google account owns your companies' rules. The agent gets its own narrow key; Countersign never sees your Google password or your bank login.
        </p>
        {demoMode ? (
          <>
            <button className="btn primary block lg" onClick={() => (enterDemo(), onIn())}>Open the demo company</button>
            <p className="muted" style={{ fontSize: 13, marginTop: 12 }}>
              Google sign-in is switched off on this copy (no <code>VITE_SUPABASE_URL</code>). The demo uses a made-up company and a demo bank; no real money moves.
            </p>
          </>
        ) : (
          <>
            <button
              className="btn block lg google"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setErr(null);
                try {
                  await signInWithGoogle();
                } catch (e) {
                  setErr(errorText(e));
                  setBusy(false);
                }
              }}
            >
              <GoogleG /> {busy ? "Opening Google…" : "Continue with Google"}
            </button>
            <p className="muted" style={{ fontSize: 13, marginTop: 12 }}>First time? The same button creates your account.</p>
          </>
        )}
        {err && <div className="error" style={{ marginTop: 12 }}>{err}</div>}
        <Promises />
      </div>
    </Panel>
  );
}

// ------------------------------------------------------- create company

const STARTER_LIMITS: Record<string, [string, string, string]> = {
  NGN: ["500,000", "1,000,000", "500,000"], GHS: ["5,000", "10,000", "5,000"], KES: ["50,000", "100,000", "50,000"], ZAR: ["10,000", "20,000", "10,000"],
  USD: ["1,000", "2,000", "1,000"], GBP: ["1,000", "2,000", "1,000"], EUR: ["1,000", "2,000", "1,000"],
};

export function CreateCompanyPanel({ first, onCreated, onClose, onSignOut }: { first: boolean; onCreated: (c: Company) => void; onClose?: () => void; onSignOut: () => void }) {
  const me = whoAmI();
  const [name, setName] = useState("");
  const [cap, setCap] = useState("500,000");
  const [daily, setDaily] = useState("1,000,000");
  const [buffer, setBuffer] = useState("500,000");
  const [currency, setCurrency] = useState("NGN");
  const pickCurrency = (code: string) => {
    setCurrency(code);
    setBaseCurrency(code);
    const [a, b, c] = STARTER_LIMITS[code] ?? STARTER_LIMITS.NGN!;
    setCap(a); setDaily(b); setBuffer(c);
  };
  const [hire, setHire] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [provider, setProvider] = useState<string | null>(null);
  const [key, setKey] = useState<{ company: Company; token: string; expires: string } | null>(null);
  useEffect(() => {
    api.health().then((h) => setProvider(h.provider), () => {});
  }, []);

  if (key) return <AgentKeyPanel token={key.token} expires={key.expires} onDone={() => onCreated(key.company)} />;

  const limits = { per_payment_cap: toKobo(cap), daily_cap: toKobo(daily), cash_buffer: toKobo(buffer) };
  const bad = !name.trim() ? "Give the company a name" : Object.values(limits).some((v) => !Number.isFinite(v) || v <= 0) ? `Every limit must be an amount above ${symbol(currency)}0` : limits.daily_cap < limits.per_payment_cap ? "The 24-hour limit can't be lower than the per-payment limit" : null;
  const payout = provider === "demo" ? "Demo bank: made-up accounts, no real money" : provider === "paystack" ? "Your Paystack balance" : provider === "flutterwave" ? "Your Flutterwave balance" : "The payout account this copy is set up with";

  const create = async () => {
    setBusy(true);
    setErr(null);
    try {
      const { company } = await api.createCompany(name.trim(), limits, currency);
      if (hire) {
        try {
          const k = await api.hireAgent(company.id, "agent", 90, true);
          if (k.token) setKey({ company, token: k.token, expires: k.expires_at });
          else onCreated(company);
          return;
        } catch (e) {
          toast(`Company created; the agent wasn't hired (${errorText(e)}). Hire it from Settings.`);
        }
      }
      onCreated(company);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel label={first ? "Name your first company" : "Add a company"} wide onClose={onClose}>
      <div className="ob-top">
        <span className="wordmark" style={{ padding: 0, fontSize: 17 }}>COUNTERSIGN</span>
        <span className="muted" style={{ fontSize: 13 }}>
          Signed in as <strong style={{ fontWeight: 500, color: "var(--ink)" }}>{me?.email ?? me?.name ?? "you"}</strong> ·{" "}
          <button className="linkbtn" style={{ fontSize: 13 }} onClick={onSignOut}>Use another account</button>
        </span>
      </div>
      <h1 className="ob-title" style={{ textAlign: "left" }}>{first ? "Name your first company" : "Add a company"}</h1>
      <p className="ob-lead" style={{ textAlign: "left" }}>
        Countersign keeps this company's limits, payees and bills. The agent pays inside the line you draw here; everything else comes to you to countersign.
      </p>
      <div className="field">
        <label htmlFor="ob-name">Company name</label>
        <input id="ob-name" className="input" autoFocus maxLength={120} placeholder="Kora Design Studio" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="ob-cur">Currency</label>
        <select id="ob-cur" className="input" value={currency} onChange={(e) => pickCurrency(e.target.value)}>
          {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.name} ({c.code}) · {c.country}</option>)}
        </select>
        <p className="muted" style={{ fontSize: 13, margin: "6px 0 0" }}>The currency of this company's limits and balance. Each company picks its own, so you can run one in Lagos and another in Accra or Nairobi. Bills in other currencies are paid only when you countersign them.</p>
      </div>
      <div className="ob-line">
        <div className="row" style={{ marginBottom: 10 }}><LineMark size={28} /> <strong style={{ fontWeight: 500 }}>Your line</strong> <span className="muted" style={{ fontSize: 13 }}>You can change it any time in Rules</span></div>
        <div className="grid" style={{ gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
          <div className="field"><label>Per payment, at most</label><div className="unit-input" style={{ width: "100%" }}><input inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} aria-label="Per payment" /><span>{currency}</span></div></div>
          <div className="field"><label>Per 24 hours, at most</label><div className="unit-input" style={{ width: "100%" }}><input inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value)} aria-label="Per 24 hours" /><span>{currency}</span></div></div>
          <div className="field"><label>Always keep (cash buffer)</label><div className="unit-input" style={{ width: "100%" }}><input inputMode="decimal" value={buffer} onChange={(e) => setBuffer(e.target.value)} aria-label="Cash buffer" /><span>{currency}</span></div></div>
        </div>
        {!bad && <p className="muted" style={{ fontSize: 13, margin: "2px 0 0" }}>With these, a {naira(limits.per_payment_cap / 10, { currency })} hosting bill is paid alone; {naira(limits.per_payment_cap + 100_00, { currency })} or more waits for you.</p>}
      </div>
      <label className="check" style={{ marginTop: 14 }}>
        <input type="checkbox" checked={hire} onChange={(e) => setHire(e.target.checked)} />
        <span><strong style={{ fontWeight: 500 }}>Hire Countersign's agent now.</strong> Countersign runs it for you, so there is no key to look after. It can only pay bills you list, to the account on file, inside this line.</span>
      </label>
      <div className="facts">
        <div><span>The agent</span><span>Pays listed bills inside your line; sends the rest to you</span></div>
        <div><span>Payees</span><span className="gold-ink">None yet · you add them next, and each bank is asked whose name is on the account</span></div>
        <div><span>Pays from</span><span>{payout}</span></div>
      </div>
      {err && <div className="error" style={{ marginTop: 12 }}>{err}</div>}
      <button className="btn primary block lg" style={{ marginTop: 18 }} disabled={busy || Boolean(bad)} onClick={create}>
        {busy ? "Creating…" : "Create company"}
      </button>
      <p className="muted" style={{ fontSize: 13, textAlign: "center", margin: "10px 0 0" }}>{bad && name ? bad : "Next: add payees, list bills and link Telegram. A checklist on the Overview walks you through it."}</p>
    </Panel>
  );
}

/** The agent's key, shown once, right after hiring it. */
export function AgentKeyPanel({ token, expires, onDone }: { token: string; expires: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Panel label="Your agent's key" above={<span className="wordmark ob-wordmark">COUNTERSIGN</span>}>
      <div className="ob-center">
        <span className="ob-icon"><Icon name="shield" size={22} /></span>
        <h1 className="ob-title">Your agent's key</h1>
        <p className="ob-lead">Shown once. Put it in the agent's <code>COUNTERSIGN_AGENT_KEY</code> setting. It works until {new Date(expires).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}, and you can rotate or revoke it in Settings.</p>
      </div>
      <code className="key" style={{ display: "block", wordBreak: "break-all", padding: 14, background: "var(--navy)", color: "#e8f0ee", borderRadius: 10 }}>{token}</code>
      <p className="muted" style={{ fontSize: 13 }}>With this key the agent can read due bills, pay a listed bill inside your line, or send one to you. It can't change limits, add payees, approve anything or pay any other account.</p>
      <div className="row" style={{ justifyContent: "flex-end", marginTop: 8 }}>
        <button className="btn" onClick={() => navigator.clipboard.writeText(token).then(() => setCopied(true), () => {})}>{copied ? "Copied" : "Copy key"}</button>
        <button className="btn primary" onClick={onDone}>Continue</button>
      </div>
    </Panel>
  );
}

// ------------------------------------------------------- company picker

export function CompanyPicker({ companies, onPick, onAdd, onSignOut }: { companies: Company[]; onPick: (id: string) => void; onAdd: () => void; onSignOut: () => void }) {
  const me = whoAmI();
  return (
    <Panel
      label="Your companies"
      above={
        <>
          <span className="wordmark ob-wordmark">COUNTERSIGN</span>
          <p className="ob-signed">Signed in as <strong>{me?.email ?? me?.name ?? "you"}</strong> · <button className="linkbtn" onClick={onSignOut}>Use another account</button></p>
        </>
      }
    >
      <h1 className="ob-title" style={{ textAlign: "left" }}>Your companies</h1>
      <div className="ob-list">
        {companies.map((c) => (
          <button key={c.id} className="ob-company" onClick={() => onPick(c.id)}>
            <span className="badge">{(c.name.trim()[0] ?? "?").toUpperCase()}</span>
            <span style={{ flex: 1, textAlign: "left" }}>
              <span style={{ display: "block", fontSize: 16 }}>{c.name}</span>
              <span className="muted" style={{ fontSize: 13 }}>{naira(c.per_payment_cap, { currency: c.currency })} per payment · {c.paused ? "paused" : "running"}</span>
            </span>
            <Icon name="arrow" size={18} />
          </button>
        ))}
      </div>
      <button className="btn" onClick={onAdd}>+ Add a company</button>
    </Panel>
  );
}
