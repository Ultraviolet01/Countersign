import { demoMode } from "../auth.ts";
import { LineMark } from "../components/ui.tsx";

const REPO = (import.meta.env.VITE_REPO_URL as string | undefined) || "https://github.com/Ultraviolet01/Countersign";

/** What the agent's key can and cannot do, as the API enforces it. */
const CALLS: [string, string, "ok" | "owner" | "never"][] = [
  ["POST /agent/pay", "Allowed", "ok"],
  ["POST /agent/propose", "Allowed", "ok"],
  ["PATCH /companies/:id (limits)", "Owner only", "owner"],
  ["POST /companies/:id/payees", "Owner only", "owner"],
  ["Send to any other account", "Never", "never"],
];
const tone = { ok: "#7fd1b0", owner: "#e0b25a", never: "#f08b7c" };

export default function Landing() {
  return (
    <div className="land">
      <div className="wrap">
        <nav>
          <a className="wordmark" href="#/" style={{ padding: 0, fontSize: 22 }}>COUNTERSIGN</a>
          <div className="links">
            <a href="#how">How it works</a>
            <a href="#security">Security</a>
            <a href={`${REPO}#readme`}>Docs</a>
            <a href={REPO}>GitHub</a>
            <a className="btn pill small" href="#/app">Open app</a>
          </div>
        </nav>
        <h1>
          Pays your bills.
          <br />
          Never past the line
        </h1>
        <div className="lede">
          <p>
            Countersign is an AI agent that pays your company's bills: rent, salaries, hosting, suppliers. Only bills you listed, only to the account on file, only inside your limits. Anything else comes to you on Telegram to countersign.
          </p>
          <div className="row">
            <a className="btn primary pill" href="#/app">{demoMode ? "Open the demo" : "Open app"}</a>
            <a className="btn pill" href="#how">See how it works</a>
          </div>
        </div>
      </div>
      <Ship />
      <section id="how" style={{ padding: "110px 0" }}>
        <div className="wrap">
          <h2>How it works</h2>
          <div className="steps">
            <div>
              <div className="n">1</div>
              <h4>Draw the line</h4>
              <p>Set a limit per payment, a limit per 24 hours and a cash buffer. List your bills and payees. Countersign asks each bank whose name is on the account.</p>
            </div>
            <div>
              <div className="n">2</div>
              <h4>The agent keeps watch</h4>
              <p>It pays listed bills as they fall due, looks 14 days ahead, and warns you before money runs short. A fake "new bank details" invoice gets held.</p>
            </div>
            <div>
              <div className="n">3</div>
              <h4>You countersign the big ones</h4>
              <p>Anything over your line comes to Telegram with the reason attached. Tap Countersign, Reject, or Reject and block payee.</p>
            </div>
          </div>
        </div>
      </section>
      <section className="dark-band" id="security">
        <div className="wrap cols">
          <div>
            <h2 style={{ fontSize: 58 }}>
              It can't pay
              <br />
              past the line
            </h2>
            <p>
              Not "won't". Can't. The agent holds a key to two calls and no bank keys. Every payment re-runs your rules on the server, in the same database transaction that records it, before any money moves.
            </p>
          </div>
          <table className="calls">
            <caption>What the agent's key can call</caption>
            <tbody>
              {CALLS.map(([c, t, k]) => (
                <tr key={c}>
                  <td>{c}</td>
                  <td style={{ color: tone[k] }}>{t}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="cta-band">
        <div className="wrap">
          <h2>Put your bills on Countersign</h2>
          <div className="row" style={{ marginTop: 34 }}>
            <a className="btn primary pill" href="#/app">{demoMode ? "Open the demo" : "Open app"}</a>
            <a className="btn pill" href={`${REPO}#readme`} style={{ background: "transparent" }}>Read the docs</a>
          </div>
        </div>
      </section>
      <footer className="wrap between">
        <span className="muted">Built for Zura Hack: Beta Edition, Fintech and payments track</span>
        <a href={REPO}>Source on GitHub</a>
      </footer>
    </div>
  );
}

/** A container ship riding exactly on its load line: the owner's limit. */
function Ship() {
  const colours = ["#165c56", "#4d6870", "#c48a2c", "#e3ebea", "#a9c7cf", "#0f5e52", "#1d4f5c"];
  const boxes: { x: number; y: number; c: string }[] = [];
  const stacks = [3, 3, 4, 4, 4, 3, 3, 4, 3, 4, 4, 3, 2];
  stacks.forEach((h, i) => {
    for (let j = 0; j < h; j++) boxes.push({ x: 300 + i * 35, y: 250 - j * 19, c: colours[(i * 3 + j * 5) % colours.length]! });
  });
  return (
    <div style={{ position: "relative", background: "linear-gradient(var(--bg) 0 70%, var(--sea-2) 70%)", borderTop: "1px solid var(--line)" }}>
      <svg viewBox="0 0 1100 480" width="100%" style={{ display: "block" }} role="img" aria-label="A ship labelled Countersign floating exactly on a line marked 'Your line, ₦500,000 per payment'">
        <defs>
          <pattern id="grid" width="90" height="90" patternUnits="userSpaceOnUse">
            <path d="M90 0H0V90" fill="none" stroke="#e5ebe9" />
          </pattern>
        </defs>
        <rect width="1100" height="300" fill="url(#grid)" />
        <text x="90" y="72" fontFamily="Fraunces, Georgia, serif" fontSize="23" fontWeight="600" fill="#12303a">Paying Northwind Hosting, ₦45,000</text>
        <text x="90" y="98" fontFamily="Hanken Grotesk, sans-serif" fontSize="14" fill="#0f5e52">Under the line, so Countersign pays it alone</text>
        {/* compass */}
        <g transform="translate(985 92)">
          <circle r="34" fill="none" stroke="#9aa9ad" />
          <circle r="27" fill="none" stroke="#c9d3d1" />
          <path d="M-40 0H40M0 -40V40" stroke="#c9d3d1" />
          <path d="M0-30L5 0H-5z" fill="#c48a2c" />
          <path d="M0 30L5 0H-5z" fill="#8aa0a6" />
          <text y="-44" textAnchor="middle" fontFamily="Fraunces, Georgia, serif" fontSize="12" fill="#12303a">N</text>
        </g>
        {/* bridge */}
        <rect x="215" y="200" width="72" height="88" fill="#dfe7e5" />
        <rect x="207" y="190" width="88" height="10" fill="#c9d4d2" />
        {[0, 1, 2, 3].map((r) => [0, 1, 2, 3, 4, 5].map((c) => <rect key={`${r}${c}`} x={224 + c * 9.5} y={212 + r * 17} width="6" height="5" fill="#2c4a52" />))}
        <rect x="238" y="160" width="22" height="30" fill="#165c56" />
        <rect x="238" y="168" width="22" height="5" fill="#c48a2c" />
        <path d="M282 190V140M276 150h12" stroke="#12303a" strokeWidth="2" />
        <circle cx="282" cy="138" r="2.5" fill="#c48a2c" />
        {boxes.map((b, i) => (
          <g key={i}>
            <rect x={b.x} y={b.y} width="33" height="17" fill={b.c} />
            {b.c === "#e3ebea" || b.c === "#a9c7cf" ? [6, 12, 18, 24].map((dx) => <path key={dx} d={`M${b.x + dx} ${b.y + 3}v11`} stroke="#8fa9ae" strokeWidth="1" />) : null}
          </g>
        ))}
        {/* hull */}
        <path d="M180 286L880 268L848 372H196z" fill="#12303a" />
        <path d="M180 286L880 268" stroke="#2e5560" strokeWidth="4" />
        <path d="M200 330L860 312" stroke="#203f48" strokeWidth="1.5" />
        <text x="824" y="300" textAnchor="end" fontFamily="Fraunces, Georgia, serif" fontSize="17" fontWeight="600" letterSpacing="3" fill="#f2f5f4">COUNTERSIGN</text>
        {/* the load line, right on the water */}
        <rect x="188" y="364" width="664" height="8" fill="#1d7a5f" />
        <g transform="translate(552 352)">
          <circle r="11" fill="none" stroke="#c48a2c" strokeWidth="2.5" />
          <path d="M-22 0H22" stroke="#c48a2c" strokeWidth="2.5" />
        </g>
        <text x="585" y="357" fontFamily="Fraunces, Georgia, serif" fontSize="14" fontWeight="600" fill="#fff">Your line</text>
        <text x="656" y="357" fontFamily="Hanken Grotesk, sans-serif" fontSize="11.5" fill="#c7d6da">₦500,000 per payment</text>
        {/* sea */}
        <rect x="0" y="372" width="1100" height="108" fill="#b5d0d8" />
        <path d="M196 372H848L840 396Q520 420 200 396z" fill="#93b2ba" />
        <path d="M0 372H1100" stroke="#7e9ea8" strokeWidth="1.5" />
        {[0, 1, 2].map((r) => Array.from({ length: 16 }, (_, i) => (
          <path key={`${r}-${i}`} d={`M${i * 72 + (r % 2) * 36} ${405 + r * 28}q16 -6 32 0`} fill="none" stroke="#e6f0f2" strokeWidth="1.4" />
        )))}
      </svg>
      <div style={{ position: "absolute", right: 24, bottom: 14 }} className="row">
        <LineMark size={22} />
      </div>
    </div>
  );
}
