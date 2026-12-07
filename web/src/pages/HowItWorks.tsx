// How it works, as a guide page (Keel's /how-it-works, Sluice's How it works),
// with every step matched to what Countersign's server and agent actually do.
import { Code, DocPage, Sec } from "./site.tsx";

const SECTIONS = [
  ["parts", "Three parts"],
  ["line", "Drawing the line"],
  ["round", "Every 15 minutes"],
  ["decides", "What gets decided"],
  ["bill", "A bill's life"],
  ["telegram", "Countersigning on Telegram"],
  ["ai", "Where AI is used"],
] as const;

const ROUND = [
  ["Check in", "Asks the API which company its key belongs to. If you paused payments, it stops there.", "server/src/agent/loop.ts"],
  ["Read what's due", "Fetches the unpaid bills due in the next 14 days, each with the rules' decision already worked out by the server: pay, needs you, or refuse.", "server/src/policy.ts"],
  ["Guard", "Before any model reads a bill, plain code checks the payee name, memo and bank name for instructions aimed at software. A hit sends the payment to you.", "server/src/agent/review.ts"],
  ["Review", "Claude takes a second look at each payment the agent would make alone: lookalike payees, odd amounts, pressure. It can only answer \"ask the owner\".", "server/src/agent/review.ts"],
  ["Act", "Pays what the rules allow, or proposes the rest to you with a note. The server runs every rule again before money moves.", "server/src/service.ts"],
  ["Hold", "A bill that is short on cash but isn't critical waits until its due date, because money may come in first. Salaries and rent are proposed at once.", "server/src/agent/loop.ts"],
] as const;

const DECISIONS = [
  ["Pay", "A listed bill, due now, to an approved payee whose bank name matches, inside the per-payment limit, the 24-hour limit and the cash buffer, and not unusually large", "The agent pays; the server checks it all again"],
  ["Needs you", "Over a limit, under the cash buffer, a new or unapproved payee, the bank's name doesn't match, 25% above the usual amount, over 30 days overdue, or flagged by the review", "Comes to you in the app and on Telegram"],
  ["Refuse", "A blocked payee, a cancelled bill, a period already paid or one you rejected, paused, or not due for more than 3 days", "Refused for the agent, and for your countersignature where it's a block"],
] as const;

export default function HowItWorks() {
  return (
    <DocPage
      current="how-it-works"
      title="How it works"
      lead="You list the bills and draw the line. Countersign's agent pays what fits, every 15 minutes, and brings you the rest on Telegram with its reasons."
      sections={SECTIONS}
    >
      <Sec id="parts" title="Three parts">
        <div className="dp-cards">
          <div>
            <p className="dp-k">The server</p>
            <p>Holds your bills, payees and limits in Postgres, talks to the payout provider (Paystack, Flutterwave or the demo bank), and checks every payment against your rules in the transaction that records it.</p>
            <Code path="server/src/service.ts">service.ts</Code>
          </div>
          <div>
            <p className="dp-k">The agent</p>
            <p>A separate program that runs every 15 minutes. It holds one agent key that can read what's due, pay a listed bill, or propose one to you. No bank keys, nothing else.</p>
            <Code path="server/src/agent/loop.ts">agent/</Code>
          </div>
          <div>
            <p className="dp-k">You</p>
            <p>The owner, signed in with Google in the web app, and on Telegram once you link it. You set the line, approve payees, and countersign or reject what waits for you.</p>
            <Code path="web/src/App.tsx">web/</Code>
          </div>
        </div>
      </Sec>

      <Sec id="line" title="Drawing the line">
        <ol className="dp-steps">
          <li><b>Sign in with Google and name your company.</b> Set a limit per payment, a limit per rolling 24 hours, and a cash buffer the balance must never go below.</li>
          <li><b>Add payees.</b> Pick the bank and type the account number. Countersign asks the bank whose name is on the account, and flags a new payee that looks like one you already pay.</li>
          <li><b>List your bills.</b> Type one in, upload an invoice photo or PDF and check the draft, or import up to 50 from an Excel workbook. Mark salaries and rent critical: they go first and are never held.</li>
          <li><b>Hire the agent.</b> Its key is shown once, expires in 30 days by default, and hiring a new one revokes the old.</li>
          <li><b>Link Telegram.</b> Send the bot <code>/link CODE</code> and alerts reach your phone with buttons to countersign.</li>
        </ol>
      </Sec>

      <Sec id="round" title="One round, every 15 minutes">
        <div className="dp-round">
          {ROUND.map(([t, d, path], i) => (
            <div key={t}>
              <span className="dp-num">{i + 1}</span>
              <p className="dp-k">{t}</p>
              <p>{d}</p>
              <Code path={path}>{path.split("/").pop()}</Code>
            </div>
          ))}
        </div>
        <p className="dp-note">The agent keeps no memory of its own. The server remembers which bill periods were paid, proposed or rejected, so a round can run anywhere, any time, and a bill period is never paid twice.</p>
      </Sec>

      <Sec id="decides" title="What gets decided">
        <table className="dp-table">
          <thead><tr><th>Decision</th><th>When</th><th>What happens</th></tr></thead>
          <tbody>{DECISIONS.map(([a, b, c]) => <tr key={a}><td><b>{a}</b></td><td>{b}</td><td>{c}</td></tr>)}</tbody>
        </table>
        <p className="dp-note">Every decision is one pure function, tested with over 3,000 random cases: <Code path="server/src/policy.ts">policy.ts</Code>.</p>
      </Sec>

      <Sec id="bill" title="A bill's life">
        <div className="dp-flow">
          <span>Listed by you</span><i>→</i><span>Due within 3 days</span><i>→</i>
          <span className="ok">Paid alone</span><em>or</em><span className="wait">Sent to you</span><i>→</i><span>Countersigned or rejected</span><i>→</i><span>Settled at the bank</span>
        </div>
        <p className="dp-note">A repeating bill (monthly, quarterly, half-yearly or yearly) comes back each period, and each period is paid at most once. A period you reject stays closed until you reopen it. A transfer the bank fails or reverses frees the period again.</p>
      </Sec>

      <Sec id="telegram" title="Countersigning on Telegram">
        <p>When a payment needs you, the bot sends the payee, the amount and the reason (with the bank's name on the account when it doesn't match), with three buttons: <b>Countersign</b>, <b>Reject</b> and <b>Reject and block payee</b>. Countersigning asks once more before money moves.</p>
        <p>Commands: <code>/pending</code>, <code>/due</code>, <code>/forecast</code>, <code>/balance</code> and <code>/pause</code>. Telegram can only make things stricter: unpausing and raising a limit are done in the app.</p>
      </Sec>

      <Sec id="ai" title="Where AI is used">
        <div className="dp-cards">
          <div>
            <p className="dp-k">Reading invoices</p>
            <p>A photo or PDF becomes a draft bill: vendor, amount, due date, bank and account, with warning signs listed. Nothing is saved until you check it.</p>
            <Code path="server/src/invoices.ts">invoices.ts</Code>
          </div>
          <div>
            <p className="dp-k">A second look</p>
            <p>Before the agent pays alone, Claude reviews the payment. Its answer must match a fixed schema, and it can only turn a payment into a request for you.</p>
            <Code path="server/src/agent/review.ts">review.ts</Code>
          </div>
          <div>
            <p className="dp-k">Never the rules</p>
            <p>Plain code decides what's allowed. A model can never release a payment the rules hold back, and if the review can't run, the payment comes to you.</p>
            <Code path="server/src/policy.ts">policy.ts</Code>
          </div>
        </div>
      </Sec>
    </DocPage>
  );
}
