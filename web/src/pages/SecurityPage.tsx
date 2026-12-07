// Security, as a guide page (Keel's /security, Sluice's Security), taken from
// docs/SECURITY.md: every claim points at the code that enforces it.
import { Code, DocPage, Sec } from "./site.tsx";

const SECTIONS = [
  ["who", "Who can do what"],
  ["guards", "What protects the money"],
  ["stolen", "If the agent's key is stolen"],
  ["hostile", "Hostile input"],
  ["telegram", "Telegram"],
  ["stricter", "The agent can only be stricter"],
  ["keys", "Keys and secrets"],
  ["limits", "Known limits"],
] as const;

const WHO = [
  ["Set limits, add payees and bills, import bills", "Yes", "No", "No"],
  ["Allow, block or accept a payee's bank name", "Yes", "Block only", "No"],
  ["Countersign a payment", "Yes", "Yes, with a second tap", "No"],
  ["Reject; reopen a rejected bill period", "Both", "Reject only", "No"],
  ["Pause", "Yes", "Yes (/pause)", "No"],
  ["Unpause", "Yes", "No", "No"],
  ["Hire, rotate or fire the agent key", "Yes", "No", "No"],
  ["Pay a listed bill period inside the limits", "No", "No", "Yes"],
  ["Propose a bill period to the owner", "No", "No", "Yes"],
] as const;

const GUARDS = [
  ["Bills only", "The agent's pay call takes a bill and a period, never a payee or an amount. The server pays the bill's own payee the bill's own amount.", "server/src/api.ts"],
  ["Rules on the server", "Every agent payment re-runs the rules inside the database transaction that records it, with the company's row locked, whatever the agent decided.", "server/src/policy.ts"],
  ["Once per period", "A unique index allows one pending or paid payment per bill period. Eight parallel requests make one payment.", "server/src/db/schema.sql"],
  ["Name on the account", "The bank's name for each account is checked when the payee is added. A mismatch comes to you with both names shown, until you accept it.", "server/src/names.ts"],
  ["Rolling 24-hour limit", "Sums the agent's own payments over the last 24 hours, not a calendar day, so midnight can't be gamed. At most 32 agent payments a day.", "server/src/policy.ts"],
  ["Cash buffer", "No agent payment may leave the balance under your buffer.", "server/src/policy.ts"],
  ["Rejected stays rejected", "A period you rejected is refused, for payment and for a new proposal, until you reopen it. The agent can't nag.", "server/src/policy.ts"],
  ["Blocklist wins", "A blocked payee is refused for the agent and on your countersignature alike. Blocking closes the payee's open proposals.", "server/src/service.ts"],
  ["Idempotent transfers", "Each payment has its own reference, so a retry can't pay twice. A transfer with an unknown outcome stays pending until the provider is asked.", "server/src/service.ts"],
  ["Signed webhooks", "Paystack's HMAC-SHA512 signature or Flutterwave's verif-hash is checked before an event is used. Anything else gets 401.", "server/src/providers/paystack.ts"],
  ["Append-only audit log", "A database trigger refuses any change or deletion. Limit changes keep the old value, the new one and your reason.", "server/src/db/schema.sql"],
  ["Safe Excel", "Report text that a spreadsheet would run as a formula is stored as text, because payee names and memos come from invoices.", "server/src/report.ts"],
] as const;

const ATTACKS = [
  ["Use the agent key on any owner route: raise a limit, unpause, add a payee, list a bill, approve, hire a key, download the report", "401"],
  ["Use a made-up key, a changed key, or an owner token on the agent API", "401"],
  ["Name its own payee or amount in the pay call", "Ignored: the bill's payee and amount are paid"],
  ["Pay a period twice, or in eight parallel requests", "One payment"],
  ["Pay a period that isn't due or doesn't exist", "Refused: not due yet, bad period"],
  ["Pay another company's bill", "Refused: no such bill"],
  ["Pay a blocked payee, alone or by proposal", "Refused: payee blocked"],
  ["Pay over the per-payment limit", "Refused: it may only propose"],
  ["Flood you with 20 parallel proposals", "One proposal opens"],
  ["Re-propose what you rejected", "Refused: owner rejected"],
  ["Drain the account with many small payments, in parallel", "Stops at the rolling 24-hour limit"],
  ["Forge a payout webhook to free a period and pay it again", "401"],
  ["Keep working after a pause, a revocation or a key rotation", "Refused: paused, 401"],
] as const;

const HOSTILE = [
  ["Junk or SQL in an id", "Not found: anything that isn't a record id can't exist, and every query is parameterised"],
  ["A body that isn't JSON, or a huge one", "400, or 413 before it is read: 64 KB for JSON, 2 MB for a spreadsheet, 8 MB for an invoice"],
  ["A zip bomb sent as a workbook", "Unpacked first with a hard 8 MB cap on what comes out, trusting the bytes, not the sizes the file claims"],
  ["A sheet with 20,000 lines, or one bad line among good ones", "One problem; every line is checked before anything is saved"],
  ["A right-to-left override that shows \"gnitsoH\" as \"Hosting\", zero-width spaces, a NUL byte", "Refused in names, memos and notes. Accented Nigerian names are fine"],
  ["Companies, payees or bills without end", "At most 20 companies per account, 1,000 payees and 5,000 bills per company"],
  ["Reading invoices in a loop to run up the model bill", "At most 30 reads per company per hour"],
  ["Countersigning from the app and Telegram at the same moment", "One payment; the other is told it's already approved"],
] as const;

export default function SecurityPage() {
  return (
    <DocPage
      current="security"
      title="Security"
      lead="The rules live on the server, not in the agent's prompt. They hold if the model is fooled, if an invoice tries to talk it round, or if its key is stolen."
      sections={SECTIONS}
    >
      <Sec id="who" title="Who can do what">
        <table className="dp-table">
          <thead><tr><th>Action</th><th>You, signed in</th><th>You, on Telegram</th><th>Agent key</th></tr></thead>
          <tbody>{WHO.map(([a, o, t, g]) => <tr key={a}><td>{a}</td><td>{o}</td><td>{t}</td><td>{g}</td></tr>)}</tbody>
        </table>
        <p className="dp-note">Anyone else can do nothing. Every owner route checks that you own the company, and an agent key only sees its own company.</p>
      </Sec>

      <Sec id="guards" title="What protects the money">
        <div className="dp-cards two">
          {GUARDS.map(([t, d, path]) => (
            <div key={t}>
              <p className="dp-k">{t}</p>
              <p>{d}</p>
              <Code path={path}>{path.split("/").pop()}</Code>
            </div>
          ))}
        </div>
      </Sec>

      <Sec id="stolen" title="If the agent's key is stolen">
        <p>The attack suite signs in as the agent through the real HTTP API and tries everything a thief would. Every attempt is refused.</p>
        <table className="dp-table">
          <thead><tr><th>The thief tries to</th><th>Countersign answers</th></tr></thead>
          <tbody>{ATTACKS.map(([a, b]) => <tr key={a}><td>{a}</td><td>{b}</td></tr>)}</tbody>
        </table>
        <p className="dp-note">At the end of the suite, only the payments the rules allowed have left the account. The worst a stolen key can do is pay your own listed bills, to your own payees, at their listed amounts, inside your limits. Hire a new key and the old one stops. Run it yourself: <Code path="server/test/attacks.test.ts">attacks.test.ts</Code>.</p>
      </Sec>

      <Sec id="hostile" title="Hostile input">
        <p>Bad input gets a clear refusal, never a server error, and leaves nothing behind.</p>
        <table className="dp-table">
          <thead><tr><th>The attack</th><th>What happens</th></tr></thead>
          <tbody>{HOSTILE.map(([a, b]) => <tr key={a}><td>{a}</td><td>{b}</td></tr>)}</tbody>
        </table>
        <p className="dp-note">Every answer carries security headers and money data is never cached. The web app runs under a Content-Security-Policy that lets only its own scripts run. Tests: <Code path="server/test/hardening.test.ts">hardening.test.ts</Code>.</p>
      </Sec>

      <Sec id="telegram" title="Telegram">
        <ul className="dp-list">
          <li><b>Private chats only.</b> The bot won't link a group, and a button counts only when the chat's own user taps it. In a group, everyone could countersign.</li>
          <li><b>Hard-to-guess codes.</b> Ten characters (50 bits), valid 15 minutes, used once. A new code cancels the earlier ones.</li>
          <li><b>Guessing is cut off.</b> After 5 wrong codes a chat waits 15 minutes, even if its next code is right.</li>
          <li><b>A moved link is announced.</b> If the company's Telegram moves to another chat, the old chat is told.</li>
        </ul>
      </Sec>

      <Sec id="stricter" title="The agent can only be stricter">
        <div className="dp-cards">
          <div>
            <p className="dp-k">Injection guard</p>
            <p>Plain code reads the payee name, memo and bank name before any model does. Instructions aimed at software are caught after undoing lookalike letters, fullwidth text, leetspeak, dotted spelling and phrases split across two fields.</p>
            <Code path="server/src/agent/review.ts">review.ts</Code>
          </div>
          <div>
            <p className="dp-k">Claude review</p>
            <p>Claude looks at each payment the agent would make alone and can answer "ask the owner". The answer must match a fixed schema.</p>
            <Code path="server/src/agent/review.ts">review.ts</Code>
          </div>
          <div>
            <p className="dp-k">Fails closed</p>
            <p>A review can turn a payment into a proposal, never the reverse. If the review can't run, the payment comes to you.</p>
            <Code path="server/src/agent/loop.ts">loop.ts</Code>
          </div>
        </div>
        <p className="dp-note">Randomised tests run 3,000 cases twice: whenever the rules say "pay", every limit holds, and making any setting stricter never turns a "no" into a "pay". <Code path="server/test/fuzz.test.ts">fuzz.test.ts</Code></p>
      </Sec>

      <Sec id="keys" title="Keys and secrets">
        <ul className="dp-list">
          <li>Provider keys, the Telegram token and the Anthropic key live only in the server's environment. The agent process holds only its own agent key.</li>
          <li>Agent keys are stored only as a SHA-256 hash, shown once, and expire (30 days by default). Hiring a new key revokes the old one in the same transaction.</li>
          <li>The agent API shows account numbers masked (<code>******6789</code>), and provider recipient codes are never returned.</li>
          <li>Demo sign-in is refused when the server runs in production.</li>
        </ul>
      </Sec>

      <Sec id="limits" title="Known limits">
        <ul className="dp-list">
          <li>One payout account per deployment: every company pays from the same provider balance.</li>
          <li>The bank-name check depends on the provider. In test mode, Paystack and Flutterwave don't return real names for real accounts, so the demo bank shows it.</li>
          <li>Telegram is trusted as your phone. Anyone holding it can countersign, so countersigning always asks twice, and Telegram can never unpause or raise a limit.</li>
        </ul>
        <p className="dp-note">Every claim with where it's enforced: <Code path="docs/SECURITY.md">docs/SECURITY.md</Code>.</p>
      </Sec>
    </DocPage>
  );
}
