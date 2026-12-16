// Docs, as a guide page (Keel's /docs, Sluice's Docs): run it, set up a company,
// connect Google, a payout provider and Telegram, and the API, from the README.
import { Cmd, Code, DocPage, REPO, Sec } from "./site.tsx";

const SECTIONS = [
  ["start", "Start"],
  ["company", "Set up a company"],
  ["agent", "Run the agent"],
  ["web", "The web app"],
  ["google", "Google sign-in"],
  ["currencies", "Currencies and countries"],
  ["providers", "Payout providers"],
  ["excel", "Excel in and out"],
  ["api", "API reference"],
  ["check", "Check it"],
] as const;

const OWNER_API = [
  ["GET, POST", "/v1/companies", "List or create companies (with limits)"],
  ["GET, PATCH", "/v1/companies/:id", "Details and balance; change name or limits"],
  ["POST", "/v1/companies/:id/pause, /unpause", "Stop or restart the agent"],
  ["GET, POST", "/v1/companies/:id/payees", "Add a payee: the bank's name is checked; returns warnings"],
  ["GET, POST", "/v1/companies/:id/bills", "List or add bills"],
  ["POST", "/v1/companies/:id/bills/import", "An Excel or CSV file: up to 50 bills, all checked first"],
  ["GET", "/v1/companies/:id/forecast?days=14", "Bills day by day against the balance, and the first day under the buffer"],
  ["GET", "/v1/companies/:id/proposals?status=open", "What's waiting for you"],
  ["POST", "/v1/companies/:id/proposals/:pid/approve", "Countersign"],
  ["POST", "/v1/companies/:id/proposals/:pid/reject", "Reject (block_payee: true to block too)"],
  ["GET", "/v1/companies/:id/reports/treasury.xlsx", "The Excel treasury report for a period"],
  ["GET, POST, DELETE", "/v1/companies/:id/agent-keys", "Hire or fire the agent"],
  ["POST", "/v1/companies/:id/telegram-link", "One-time code for /link in the bot"],
  ["POST", "/v1/companies/:id/invoices/read", "An invoice becomes a draft bill"],
  ["GET", "/v1/banks", "Nigerian banks and their codes"],
] as const;

const AGENT_API = [
  ["GET", "/v1/agent/me", "Which company this key serves, and whether it's paused"],
  ["GET", "/v1/agent/due", "Unpaid bills due, each with the rules' decision"],
  ["GET", "/v1/agent/check", "Every rule check for one bill period"],
  ["POST", "/v1/agent/pay", "Pay a listed bill period: a bill and a period, nothing else"],
  ["POST", "/v1/agent/propose", "Send a bill period to the owner with a note"],
] as const;

const ApiTable = ({ rows }: { rows: readonly (readonly [string, string, string])[] }) => (
  <table className="dp-table">
    <thead><tr><th>Method</th><th>Path</th><th>What</th></tr></thead>
    <tbody>{rows.map(([m, p, d]) => <tr key={p + m}><td className="nowrap">{m}</td><td><code>{p}</code></td><td>{d}</td></tr>)}</tbody>
  </table>
);

export default function Docs() {
  return (
    <DocPage current="docs" title="Docs" lead="Run Countersign, set up a company, connect Google, a payout provider and Telegram, and check every claim yourself." sections={SECTIONS}>
      <Sec id="start" title="Start">
        <p>You need Node.js 22. Clone the repository and run every check. No database or other service is needed: the tests run on an in-process Postgres.</p>
        <Cmd>{`git clone ${REPO} && cd Countersign/server\nnpm install\nnpm run verify`}</Cmd>
        <p>Then start the API with the demo bank and an in-memory database:</p>
        <Cmd>{"ALLOW_DEV_AUTH=1 npm run dev"}</Cmd>
      </Sec>

      <Sec id="company" title="Set up a company">
        <p>In another terminal, set up the demo company. It prints an agent key and a Telegram link code:</p>
        <Cmd>{"npm run seed:demo -- --api http://localhost:8787 --token dev:demo-owner"}</Cmd>
        <p>Or do it in the web app:</p>
        <ol className="dp-steps">
          <li><b>Sign in</b> with Google (or open the demo company), name your company and set its limits: per payment, per 24 hours, and the cash buffer.</li>
          <li><b>Fund the payout account</b> above the cash buffer.</li>
          <li><b>Add payees.</b> The bank's name on each account is checked.</li>
          <li><b>List bills</b>: typed in, read from an invoice, or imported from Excel.</li>
          <li><b>Hire the agent</b> and keep its key, shown once. <b>Link Telegram</b> by sending the bot <code>/link CODE</code>.</li>
        </ol>
      </Sec>

      <Sec id="agent" title="Run the agent">
        <p>Run one round with the key you were given:</p>
        <Cmd>{"COUNTERSIGN_AGENT_KEY=cs_agent_... AGENT_REVIEW=off npm run agent -- --once"}</Cmd>
        <p>A demo round pays the hosting, internet and both salaries alone. It sends the ₦2,400,000 rent (over the ₦500,000 limit) and the fake "Northwind Hosting" invoice (account in a stranger's name) to you.</p>
        <p>Leave off <code>--once</code> to run every 15 minutes (<code>AGENT_INTERVAL_MINUTES</code> changes it). The agent runs as its own process and needs only <code>COUNTERSIGN_API_URL</code> and <code>COUNTERSIGN_AGENT_KEY</code>.</p>
        <table className="dp-table">
          <thead><tr><th>Server setting</th><th>What it's for</th></tr></thead>
          <tbody>
            <tr><td><code>DATABASE_URL</code></td><td>Postgres; then run <code>npm run migrate</code></td></tr>
            <tr><td><code>SUPABASE_URL</code></td><td>Owner sign-in</td></tr>
            <tr><td><code>ANTHROPIC_API_KEY</code></td><td>Invoice reading and the agent's review</td></tr>
            <tr><td><code>TELEGRAM_BOT_TOKEN</code></td><td>Alerts and countersigning on Telegram</td></tr>
            <tr><td><code>PAYOUT_PROVIDER</code></td><td><code>demo</code> (default), <code>paystack</code> or <code>flutterwave</code></td></tr>
          </tbody>
        </table>
        <p className="dp-note">Copy <Code path="server/.env.example">server/.env.example</Code> to <code>server/.env</code>. With Docker: <code>docker build -t countersign server</code>, then run the API and the agent from the same image.</p>
      </Sec>

      <Sec id="web" title="The web app">
        <Cmd>{"cd web\nnpm install\nnpm run dev        # http://localhost:5173"}</Cmd>
        <p>With no <code>VITE_SUPABASE_URL</code> set, the app runs in demo mode: "Open the demo company" signs in as the demo owner (the API needs <code>ALLOW_DEV_AUTH=1</code>). <code>npm run build</code> writes a static site to <code>web/dist/</code>; set <code>VITE_API_URL</code> if the API lives on another host, and <code>VITE_TELEGRAM_BOT</code> for the bot link.</p>
      </Sec>

      <Sec id="google" title="Google sign-in">
        <ol className="dp-steps">
          <li>In Supabase, open <b>Authentication → Sign In / Providers → Google</b>. Turn it on and paste a Google OAuth client ID and secret.</li>
          <li>In Google Cloud, add <code>https://&lt;project&gt;.supabase.co/auth/v1/callback</code> as the client's authorised redirect URI.</li>
          <li>In Supabase, open <b>Authentication → URL Configuration</b> and add the app's address to the redirect URLs.</li>
          <li>Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> in <code>web/.env</code>, and <code>SUPABASE_URL</code> in <code>server/.env</code>.</li>
        </ol>
      </Sec>

      <Sec id="currencies" title="Currencies and countries">
        <p>Each company has one currency, chosen when it is made: naira, Ghanaian cedi, Kenyan shilling, South African rand, US dollar, pound or euro. Its limits, cash buffer, balance and forecast are all in that currency, and amounts are stored in minor units (kobo, pesewas, cents). One account can hold companies in different countries, each with its own currency and bank list.</p>
        <p>A company can also pay a bill in another currency, for example a naira company paying a US hosting bill in dollars. Limits are never compared across currencies, because there is no exchange rate to trust: such a bill always comes to the owner to countersign, and is paid from the balance in its own currency. The agent only ever pays bills in the company's own currency.</p>
        <p className="dp-note">Naira is the rail tested against Paystack and Flutterwave. The demo bank handles every currency. For the others, live payouts work only where your provider account is enabled for that currency and country.</p>
      </Sec>

      <Sec id="providers" title="Payout providers">
        <div className="dp-cards">
          <div>
            <p className="dp-k">Demo bank</p>
            <p>The default. Made-up accounts with made-up registered names, a balance in memory, and transfers that settle after a short delay. Nothing real moves.</p>
            <Code path="server/src/providers/demo.ts">demo.ts</Code>
          </div>
          <div>
            <p className="dp-k">Paystack</p>
            <p>Paystack Transfers, with webhooks checked by HMAC-SHA512. Not yet tested against a live Paystack test key.</p>
            <Code path="server/src/providers/paystack.ts">paystack.ts</Code>
          </div>
          <div>
            <p className="dp-k">Flutterwave</p>
            <p>The v3 Transfers API. In test mode, set <code>FLW_TEST_REFERENCE_SUFFIX</code> so transfers to the test accounts succeed.</p>
            <Code path="server/src/providers/flutterwave.ts">flutterwave.ts</Code>
          </div>
        </div>
        <p className="dp-note">Webhooks go to <code>POST /v1/webhooks/payouts</code>.</p>
      </Sec>

      <Sec id="excel" title="Excel in and out">
        <p><b>Import</b> up to 50 bills from the first sheet of an Excel workbook or a CSV, with every line checked before anything is saved. Columns, in any order: <code>payee</code>, <code>bank</code> (code or name), <code>account_number</code>, <code>amount</code> (in the company's currency), <code>due</code> (YYYY-MM-DD), and optionally <code>repeat</code>, <code>periods</code>, <code>memo</code>, <code>critical</code>. A template is at <code>/v1/templates/bills.xlsx</code>.</p>
        <p><b>Export</b> a treasury report for any period, with nine sheets: Summary, Activity, Ledger, Upcoming, Forecast, Payees, Bills, Rule changes and Accounts. <a className="dp-code" href={`${REPO}/raw/main/docs/sample-treasury-report.xlsx`}>Download a sample</a>.</p>
      </Sec>

      <Sec id="api" title="API reference">
        <p>The owner API takes <code>Authorization: Bearer &lt;Supabase access token&gt;</code>. Amounts are in kobo.</p>
        <ApiTable rows={OWNER_API} />
        <p>The agent API takes <code>Authorization: Bearer cs_agent_...</code>:</p>
        <ApiTable rows={AGENT_API} />
        <p className="dp-note">Every route: <Code path="server/src/api.ts">api.ts</Code> and the <a className="dp-code" href={`${REPO}#api`} target="_blank" rel="noreferrer">README</a>.</p>
      </Sec>

      <Sec id="check" title="Check it">
        <ul className="dp-list">
          <li><b>Everything:</b> <code>cd server && npm run verify</code>, the typecheck and 91 tests. CI runs it on each push, builds the web app, and builds and starts the Docker image.</li>
          <li><b>A stolen agent key:</b> <Code path="server/test/attacks.test.ts">attacks.test.ts</Code>, fifteen groups of attacks through the real HTTP API, all refused.</li>
          <li><b>The rules:</b> <Code path="server/test/fuzz.test.ts">fuzz.test.ts</Code>, over 3,000 random cases. Set <code>FUZZ_SEED</code> to replay a run.</li>
        </ul>
      </Sec>
    </DocPage>
  );
}
