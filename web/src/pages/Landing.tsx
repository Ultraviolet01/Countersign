// The landing page, laid out as Keel's and Sluice's are: hero, a ship on its
// load line, How it works, the dark "can't pay past the line" band, a closing
// call to action. The ship rides light while the agent pays under the line,
// then sinks past it when a payment needs the owner's countersignature.
import { useEffect, useState } from "react";
import { LineMark } from "../components/ui.tsx";
import { APP, SiteFooter, SiteNav, appLabel, scrollTo, useReveal } from "./site.tsx";

/** What the agent's key can and cannot do, as the API enforces it. */
const CALLS: [string, string, "ok" | "owner" | "never"][] = [
  ["POST /v1/agent/pay", "Listed bills only", "ok"],
  ["POST /v1/agent/propose", "Allowed", "ok"],
  ["PATCH /v1/companies/:id (limits)", "Owner only", "owner"],
  ["POST /v1/companies/:id/payees", "Owner only", "owner"],
  ["POST …/proposals/:pid/approve", "Owner only", "owner"],
  ["Send to an account not on file", "Never", "never"],
];

export default function Landing() {
  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);
  useReveal("landing");
  // Every four seconds the scene swaps between a payment under the line and one over it.
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setOver((v) => !v), 4000);
    return () => clearInterval(t);
  }, []);

  return (
    <div className="site">
      <SiteNav />

      <header className="s-hero">
        <h1>
          Pays your bills.
          <br />
          Never past the line
        </h1>
        <div className="s-intro">
          <p>
            Countersign is an AI agent that pays your company's bills in naira, cedis, shillings, rand, dollars, pounds or euros: rent, salaries, hosting, suppliers. Only bills you listed, only to the account on file, only inside your limits. Anything else comes to you on Telegram to countersign.
          </p>
          <div className="row">
            <a className="btn primary pill lg" href={APP}>{appLabel}</a>
            <button className="btn pill lg" onClick={() => scrollTo("how")}>See how it works</button>
          </div>
        </div>
      </header>

      <Scene over={over} />

      <section className="s-how" id="how">
        <h2>How it works</h2>
        <div className="s-steps">
          <div>
            <span className="n">1</span>
            <h3>Draw the line</h3>
            <p>Set a limit per payment, a limit per 24 hours and a cash buffer. List your bills and payees, or import them from Excel. Countersign asks each bank whose name is on the account.</p>
          </div>
          <div>
            <span className="n">2</span>
            <h3>The agent keeps watch</h3>
            <p>Every 15 minutes it pays the listed bills that fall due, looks 14 days ahead, and warns you before money runs short. A fake "new bank details" invoice gets held.</p>
          </div>
          <div>
            <span className="n">3</span>
            <h3>You countersign the big ones</h3>
            <p>Anything past your line comes to Telegram with the reason attached. Tap Countersign, Reject, or Reject and block payee.</p>
          </div>
        </div>
        <a className="s-more" href="#/how-it-works">How Countersign works in detail</a>
      </section>

      <section className="s-band" id="security">
        <div className="s-row">
          <div className="s-copy">
            <h2>
              It can't pay
              <br />
              past the line
            </h2>
            <p>
              Not "won't". Can't. The agent holds a key to a narrow API and no bank keys. It names a bill, never a payee or an amount. Every payment re-runs your rules on the server, in the same database transaction that records it, before any money moves.
            </p>
            <a className="s-more light" href="#/security">Read the security page</a>
          </div>
          <div className="s-perms">
            <p className="s-perms-h">What the agent's key can call</p>
            {CALLS.map(([c, t, k]) => (
              <div key={c} className="s-perm">
                <span className="mono">{c}</span>
                <span className={`p-${k}`}>{t}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="s-close">
        <h2>Put your bills on Countersign</h2>
        <div className="row">
          <a className="btn primary pill lg" href={APP}>{appLabel}</a>
          <a className="btn pill lg" href="#/docs">Read the docs</a>
        </div>
      </section>

      <SiteFooter />
    </div>
  );
}

/** A container ship marked with its load line: the owner's limit. */
function Scene({ over }: { over: boolean }) {
  const colours = ["#165c56", "#4d6870", "#c48a2c", "#e3ebea", "#a9c7cf", "#0f5e52", "#1d4f5c"];
  const boxes: { x: number; y: number; c: string }[] = [];
  const stacks = [3, 3, 4, 4, 4, 3, 3, 4, 3, 4, 4, 3, 2];
  stacks.forEach((h, i) => {
    for (let j = 0; j < h; j++) boxes.push({ x: 300 + i * 35, y: 250 - j * 19, c: colours[(i * 3 + j * 5) % colours.length]! });
  });
  return (
    <section className="s-scene" aria-label="A ship labelled Countersign on its load line. A payment inside your limit keeps it above the line; one over the limit sinks it past the line and waits for you.">
      <div className={`s-callout${over ? " hide" : ""}`} aria-live="polite">
        <b>Paying BrightPath Internet, ₦38,500</b>
        <span className="under">Under the line, so Countersign pays it alone</span>
      </div>
      <div className={`s-callout${over ? "" : " hide"}`}>
        <b>Paying Adeola Properties rent, ₦2,400,000</b>
        <span className="overl">Over the line, so it waits for your countersignature</span>
      </div>
      <svg viewBox="0 0 1100 480" width="100%" style={{ display: "block" }} aria-hidden="true">
        <defs>
          <pattern id="grid" width="90" height="90" patternUnits="userSpaceOnUse">
            <path d="M90 0H0V90" fill="none" stroke="#e5ebe9" />
          </pattern>
        </defs>
        <rect width="1100" height="372" fill="url(#grid)" />
        {/* compass: the card swings with the swell */}
        <g transform="translate(985 92)">
          <text y="-44" textAnchor="middle" fontFamily="Fraunces, Georgia, serif" fontSize="12" fill="#12303a">N</text>
          <g className="s-swing">
            <circle r="34" fill="none" stroke="#9aa9ad" />
            <circle r="27" fill="none" stroke="#c9d3d1" />
            <path d="M-40 0H40M0 -40V40" stroke="#c9d3d1" />
            <path d="M0-30L5 0H-5z" fill="#c48a2c" />
            <path d="M0 30L5 0H-5z" fill="#8aa0a6" />
          </g>
        </g>
        {/* the sea behind the ship */}
        <rect x="0" y="372" width="1100" height="108" fill="#b5d0d8" />
        <path d="M0 372H1100" stroke="#7e9ea8" strokeWidth="1.5" />
        <g className={`s-ship${over ? " low" : ""}`}>
          <g className="s-bob">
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
            {/* the heavy load: extra containers stacked when a payment goes over the line */}
            <g className="s-load">
              {[0, 2, 4, 6, 8, 10].map((i) => <rect key={i} x={300 + i * 35} y={250 - (stacks[i]!) * 19} width="33" height="17" fill={colours[(i + 2) % colours.length]} />)}
            </g>
            {/* hull, reaching below the waterline */}
            <path d="M180 286L880 268L840 400H200z" fill="#12303a" />
            <path d="M180 286L880 268" stroke="#2e5560" strokeWidth="4" />
            <path d="M200 330L860 312" stroke="#203f48" strokeWidth="1.5" />
            <text x="824" y="300" textAnchor="end" fontFamily="Fraunces, Georgia, serif" fontSize="17" fontWeight="600" letterSpacing="3" fill="#f2f5f4">COUNTERSIGN</text>
            {/* the load line */}
            <rect x="190" y="356" width="660" height="6" fill="#1d7a5f" />
            <g transform="translate(552 346)">
              <circle r="11" fill="none" stroke="#c48a2c" strokeWidth="2.5" />
              <path d="M-22 0H22" stroke="#c48a2c" strokeWidth="2.5" />
            </g>
            <text x="585" y="351" fontFamily="Fraunces, Georgia, serif" fontSize="14" fontWeight="600" fill="#fff">Your line</text>
            <text x="656" y="351" fontFamily="Hanken Grotesk, sans-serif" fontSize="11.5" fill="#c7d6da">₦500,000 per payment</text>
          </g>
        </g>
        {/* water in front of the hull, so the ship sinks into it */}
        <rect x="0" y="372" width="1100" height="108" fill="#b5d0d8" opacity="0.9" />
        <path d="M200 372H840L832 392Q520 410 208 392z" fill="#93b2ba" opacity="0.6" />
        {[0, 1, 2].map((r) => (
          <g key={r} className={`s-waves w${r}`}>
            {Array.from({ length: 18 }, (_, i) => (
              <path key={i} d={`M${i * 72 - 72 + (r % 2) * 36} ${405 + r * 28}q16 -6 32 0`} fill="none" stroke="#e6f0f2" strokeWidth="1.4" />
            ))}
          </g>
        ))}
      </svg>
      <div className="s-scene-mark">
        <LineMark size={22} />
      </div>
    </section>
  );
}
