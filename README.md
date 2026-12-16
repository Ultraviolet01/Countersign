# Countersign

**Your agent pays the small bills. You countersign the rest.**

Small businesses across Africa and beyond pay rent, salaries, hosting and suppliers by hand, and a fake "we've changed our bank details" invoice can empty an account in one transfer. Countersign is an AI agent that pays a company's bills, but only the bills the owner listed, to the payee on file, inside the owner's limits. Anything else comes to the owner on Telegram to countersign with a tap.

The rules run on the server, inside the same database transaction that records each payment. The agent only holds a key to a narrow API, never the bank keys. So even if the AI is tricked by an invoice, or its key is stolen, it can't pay anything the rules wouldn't allow.

**Live:** [use-countersign.vercel.app](https://use-countersign.vercel.app) (web, sign in with Google) · API at `https://countersign-api.fly.dev`. The live app uses the demo bank: made-up accounts, no real money moves.

**Demo video:** submitted with the hackathon entry, not stored in this repository. It walks through every page, and [the script that records it](docs/demo/recorder/) is here if you want to make your own.

Built for **Zura Hack: Beta Edition** (7 to 20 Dec 2026), Fintech and payments track. All code in this repository was written during the hackathon.

## What it does

- **Any currency, any country.** Each company picks its currency when it is made: naira, cedi, Kenyan shilling, rand, dollar, pound or euro, with its own bank list and limits, so one account can run companies in Lagos, Accra and Nairobi. A company can also pay a bill in another currency (a naira company paying a US hosting bill in dollars): the limits are never compared across currencies, so it always goes to the owner to countersign, and is paid from the balance in its own currency.
- **Bills the owner lists.** One-off, monthly or yearly. Payroll and rent can be marked critical: they go first and are never held back.
- **The owner's line.** A per-payment limit, a rolling 24-hour limit and a cash buffer the balance must never go below. The agent pays alone inside the line. Outside it, the agent proposes and the owner countersigns.
- **Checks the name on the account.** When a payee is added, Countersign asks the bank whose name the account is in. An invoice from "Northwind Hosting" that asks you to pay an account the bank says belongs to "CHINEDU OKAFOR" is held, with both names shown side by side. A new payee that looks like one you already pay, at a different account, is flagged too.
- **Unusual amounts.** A bill more than 25% above what that payee usually gets goes to the owner.
- **Invoice in, draft bill out.** A photo or PDF of an invoice becomes a draft bill (vendor, amount, due date, bank, account), with warning signs listed and nothing saved until the owner checks it.
- **A second look that can only say "wait".** Before paying alone, the agent checks the bill's text for instructions aimed at software, then asks Claude for a quick review. Either can turn a payment into a request for the owner. Neither can release a payment the rules hold back.
- **Countersign on Telegram.** Alerts with **Countersign**, **Reject** and **Reject and block payee**. Countersigning asks once more before money moves. `/pause` stops the agent from your phone; unpausing is done only in the app.
- **No means no.** A bill period the owner rejects stays closed until the owner reopens it, so the agent can't ask again every round. A bill more than 30 days overdue also goes to the owner.
- **Hosted or self-run agent.** By default Countersign runs the agent for each company on a timer, so there is no key to look after. It makes the same four calls through the same rules, and pausing or revoking stops it. Anyone who prefers can run the agent themselves with a 30-day key.
- **Looks ahead.** A 14-day forecast of bills against the balance, and a Telegram warning before money runs short or the agent's key ends.
- **Excel in and out.** Import up to 50 bills from an Excel workbook (or CSV), with every line checked before anything is saved; a template is provided. Download a treasury report as an Excel workbook for any period, with nine sheets: Summary, Activity, Ledger, Upcoming, Forecast, Payees, Bills, Rule changes and Accounts. [See a sample](docs/sample-treasury-report.xlsx).
- **A record that can't be edited.** Every decision, payment and rule change goes in an append-only audit log. The database refuses to change or delete its rows.

## How it fits together

```
Owner (web app, Supabase sign-in) ──► /v1 API ──┐
Owner (Telegram) ──► bot ───────────────────────┤
                                                ▼
                                   Rules + ledger (Postgres)
                                                │  pays only what the rules allow
                                                ▼
                               Payout provider (Paystack, Flutterwave or demo bank)
                                                ▲
Agent: hosted by Countersign inside the API (no key to copy), or your own process with an agent key
   └─ the same /v1/agent calls either way: due, pay, propose
   └─ injection guard, then a Claude review (can only make it stricter)
```

| Piece | Where |
|---|---|
| The rules, as a pure function | [`server/src/policy.ts`](server/src/policy.ts) |
| Payments, proposals, countersigning, transfers | [`server/src/service.ts`](server/src/service.ts) |
| Bank-name checks and lookalike payees | [`server/src/names.ts`](server/src/names.ts) |
| Payout providers | [`server/src/providers/`](server/src/providers/) |
| HTTP API | [`server/src/api.ts`](server/src/api.ts) |
| The agent | [`server/src/agent/`](server/src/agent/) |
| Invoice reader | [`server/src/invoices.ts`](server/src/invoices.ts) |
| Telegram bot | [`server/src/telegram/bot.ts`](server/src/telegram/bot.ts) |
| Database schema | [`server/src/db/schema.sql`](server/src/db/schema.sql) |
| Web app: landing and guide pages, owner dashboard | [`web/src/`](web/src/) |

### Why the agent can't go past the line

1. **The agent never holds money keys.** It has an agent key for `/v1/agent` (stored only as a hash), which can read due bills, pay a listed bill period, or propose one. That's all.
2. **Every payment re-runs the rules on the server,** whatever the agent decided. It runs inside a transaction with the company's row locked, so two agent runs can't both squeeze under the daily limit.
3. **A bill period can be paid once.** A unique index in the database enforces it. Only a failed or reversed transfer frees the period again.
4. **One agent key at a time.** Hiring a new key revokes the old one in the same step, and keys expire.
5. **The owner's countersignature lifts the limits but never pays a blocked payee,** a cancelled bill, an already-paid period, or more than the balance.
6. **Transfers are idempotent.** Each payment has its own reference, so a retry can't pay twice. A transfer whose outcome is unknown stays pending until the provider is asked.

## Run it

Requires Node.js 22.

```bash
cd server
npm install
npm run verify                    # typecheck and 96 tests on an in-process Postgres, no services needed

# Start the API with the demo bank and an in-memory database
ALLOW_DEV_AUTH=1 npm run dev

# In another terminal: set up the demo company (prints an agent key and a Telegram link code)
npm run seed:demo -- --api http://localhost:8787 --token dev:demo-owner

# Run one round of the agent
COUNTERSIGN_AGENT_KEY=cs_agent_... AGENT_REVIEW=off npm run agent -- --once
```

A demo round pays the hosting, internet and both salaries alone. It sends the ₦2,400,000 rent (over the ₦500,000 limit) and the fake "Northwind Hosting" invoice (account in a stranger's name) to the owner.

For a real setup, copy `server/.env.example` to `server/.env` and fill in:
- `DATABASE_URL`, then run `npm run migrate`
- `SUPABASE_URL` for owner sign-in
- `ANTHROPIC_API_KEY` for invoice reading and the agent's review
- `TELEGRAM_BOT_TOKEN`
- a payout provider (see the next section)

The agent runs as its own process (`npm run agent`) and needs only `COUNTERSIGN_API_URL` and `COUNTERSIGN_AGENT_KEY`.

### The web app

```bash
cd web
npm install
npm run dev        # http://localhost:5173, talks to the API on :8787 through Vite's proxy
```

With no `VITE_SUPABASE_URL` set, the app runs in demo mode: "Open the demo company" signs in as `dev:demo-owner` (the API must have `ALLOW_DEV_AUTH=1`). With Supabase set, owners sign in with Google. `npm run build` writes a static site to `web/dist/`; set `VITE_API_URL` if the API lives on another host. Other settings are in [`web/.env.example`](web/.env.example).

![Overview](docs/screenshots/overview.png)

More: [sign in](docs/screenshots/sign-in.png), [first company](docs/screenshots/first-company.png), [setup checklist](docs/screenshots/setup-checklist.png), [landing](docs/screenshots/landing.png), [how it works](docs/screenshots/how-it-works.png), [security](docs/screenshots/security.png), [docs](docs/screenshots/docs.png), [approvals](docs/screenshots/approvals.png), [activity](docs/screenshots/activity.png), [rules](docs/screenshots/rules.png), [bills](docs/screenshots/bills.png), [settings](docs/screenshots/settings.png).

The app moves: pages fade in block by block, buttons lift and ripple under the pointer, numbers count up, loading shows skeletons, and on a phone the menu becomes a bottom tab bar. All of it is switched off for people who ask their device for reduced motion ([`motion.css`](web/src/motion.css), [`motion.ts`](web/src/motion.ts)).

#### First visit

1. **Sign in.** "Continue with Google" (or "Open the demo company" in demo mode). The same button creates the account.
2. **Name your first company and draw its line**, over the dashboard shown blurred behind the card: per-payment limit, 24-hour limit and cash buffer. "Hire Countersign's agent now" is ticked by default; the agent's key is then shown once.
3. **Finish setting up.** Straight after, the Overview shows the list to fill in (as Keel's "Finish setting up" and Sluice's "Get started"): fund the payout account above the cash buffer, add a payee (the bank's name is checked), list a bill, hire the agent, link Telegram, first bill paid. Each step opens in place and ticks off when done.
4. **Who runs the agent?** By default Countersign does, inside the API, on a timer (`AGENT_INTERVAL_MINUTES`, 15 by default), so nobody copies a key anywhere. It makes the same calls through the same rules, and pausing or revoking stops it. To run your own agent instead, make a key in Settings.
5. **Several companies?** After sign-in you choose one; the company card at the top of the sidebar switches between them and adds more.

#### Turning on Google sign-in

1. In Supabase: Authentication → Sign In / Providers → Google. Turn it on and paste a Google OAuth client ID and secret ([Supabase guide](https://supabase.com/docs/guides/auth/social-login/auth-google)).
2. In Google Cloud, add `https://<project>.supabase.co/auth/v1/callback` as the client's authorised redirect URI.
3. In Supabase: Authentication → URL Configuration. Add the app's address (for example `http://localhost:5173` and your deployed URL) to the redirect URLs.
4. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `web/.env`, and `SUPABASE_URL` in `server/.env`. The API checks Google sign-ins the same way as any Supabase session.

| Page | What's on it |
|---|---|
| Landing (`#/`) | What Countersign does; a ship that rides under its load line while the agent pays, and sinks past it when a payment waits for you; how it works; what the agent's key can and can't call |
| How it works (`#/how-it-works`) | The three parts, drawing the line, one agent round step by step, what gets decided, a bill's life, Telegram, and where AI is used |
| Security (`#/security`) | Who can do what, every protection with the file that enforces it, the stolen-key attacks, and known limits |
| Docs (`#/docs`) | Running it, setting up a company, the agent, Google sign-in, payout providers, Excel, and the API |
| Overview | Payout balance with the next 14 days of bills against the cash buffer, what needs you, the agent's 24-hour spend, recent decisions, upcoming payments, active rules |
| Approvals | Each payment waiting for you: the transfer, why it waits, every rule check, and Countersign / Reject / Reject and block payee |
| Activity | Everything that happened, with who decided and the rule checked; filters, and Export to Excel |
| Rules | Limits (changes need a reason and are logged) and payees with their bank-name checks |
| Settings | The agent (hosted or self-run, last check-in, expiry, revoke), pause all payments, Telegram (opens the bot with the code filled in; unlink), rename the company, payout provider and balance, sign out |
| Bills | Every listed bill, its next payments and the balance after each, shortfall warnings, and New bill (typed in, read from an invoice, or imported from Excel) |

### Deploying (what the live site runs on)

| Part | Where | Notes |
|---|---|---|
| Web app | Vercel, root `web/`, auto-deploys from `main` | Set `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_API_URL`, `VITE_TELEGRAM_BOT`, `VITE_REPO_URL` |
| API, hosted agent, Telegram bot | Fly.io machine ([`server/fly.toml`](server/fly.toml)) | Secrets: `DATABASE_URL`, `TELEGRAM_BOT_TOKEN`. Env: `SUPABASE_URL`, `WEB_ORIGIN` (comma-separated site addresses), `PAYOUT_PROVIDER=demo` |
| Database | Fly Managed Postgres | The server migrates on start |
| Sign-in | Supabase Auth with Google | Set the Site URL and redirect URLs to the web address |

`WEB_ORIGIN` decides which sites a browser may call the API from. Fly injects secrets when a machine is created or updated, not on a plain restart.

### With Docker

```bash
docker build -t countersign server
docker run -p 8787:8787 --env-file server/.env countersign                       # the API
docker run --env-file server/.env countersign npx tsx src/agent/main.ts          # the agent
```

The image runs as an unprivileged user and has a health check on `/health`. In production it refuses to start without `SUPABASE_URL`, and refuses `ALLOW_DEV_AUTH`. CI builds the image and checks that it starts on every push.

### Payout providers

- **Demo bank** (`PAYOUT_PROVIDER=demo`, the default). Made-up accounts with made-up registered names, a balance held in memory, and transfers that settle after `DEMO_SETTLE_MS`. Nothing real moves. It's labelled as demo data everywhere it appears.
- **Flutterwave** (`flutterwave`). Uses the v3 Transfers API. In test mode, transfers to Flutterwave's test accounts (Access Bank `044`, `0690000031` to `0690000041`) stay pending unless the reference ends in a mock suffix. `FLW_TEST_REFERENCE_SUFFIX=_PMCKDU_1` makes them succeed after one minute. Source: [Flutterwave testing docs](https://developer.flutterwave.com/docs/testing).
- **Paystack** (`paystack`). Uses Paystack Transfers, with webhooks checked by HMAC-SHA512. Not yet tested against a live Paystack test key: their docs couldn't be read from the build environment.

In test mode, neither provider returns real registered names for real accounts. That's why the demo shows the name check with the demo bank.

## API

The owner API is under `/v1` and takes `Authorization: Bearer <Supabase access token>`. Amounts are in **kobo**.

| Method | Path | |
|---|---|---|
| GET, POST | `/v1/companies` | List or create companies (with limits) |
| GET, PATCH | `/v1/companies/:id` | Details and balance; change name or limits |
| POST | `/v1/companies/:id/pause`, `/unpause` | Stop or restart the agent |
| GET, POST | `/v1/companies/:id/payees` | Add a payee: the bank's name is checked; returns warnings |
| PATCH | `/v1/companies/:id/payees/:payeeId` | Allow or block; acknowledge a name mismatch |
| GET, POST | `/v1/companies/:id/bills` | List or add bills |
| DELETE | `/v1/companies/:id/bills/:billId` | Cancel a bill |
| POST | `/v1/companies/:id/payees/status` | Allow or block several payees at once |
| POST | `/v1/companies/:id/bills/import` | An Excel (.xlsx) or CSV file as multipart `file` (or the raw body): up to 50 bills, all checked first |
| POST | `/v1/companies/:id/bills/:billId/periods/:period/reopen` | Reopen a bill period you rejected |
| GET | `/v1/companies/:id/due?days=14` | Unpaid bills due, each with the rules' decision |
| GET | `/v1/companies/:id/forecast?days=14` | Bills day by day against the balance, and the first day under the cash buffer |
| GET | `/v1/companies/:id/setup` | The "Get started" checklist |
| GET | `/v1/companies/:id/proposals?status=open` | Waiting for the owner |
| POST | `/v1/companies/:id/proposals/:pid/approve` | Countersign |
| POST | `/v1/companies/:id/proposals/:pid/reject` | Reject (`block_payee: true` to block too) |
| GET | `/v1/companies/:id/payments`, `/audit` | History |
| GET | `/v1/companies/:id/reports/treasury.xlsx?period=month` | The Excel treasury report. `period` is `month`, `lastmonth`, `30d` or `all`, or use `from` and `to` (YYYY-MM-DD) |
| GET | `/v1/templates/bills.xlsx` | A blank bill-import workbook with an example line |
| GET, POST, DELETE | `/v1/companies/:id/agent-keys` | Hire or fire the agent |
| POST | `/v1/companies/:id/telegram-link` | One-time code for `/link` in the bot |
| POST | `/v1/companies/:id/invoices/read` | Multipart `file`: an invoice becomes a draft bill |
| GET | `/v1/banks?currency=` | Banks and codes for a currency (default NGN) |

The agent API is `/v1/agent/me`, `/v1/agent/due`, `/v1/agent/check`, `/v1/agent/pay` and `/v1/agent/propose`, with `Authorization: Bearer cs_agent_...`.

Payout webhooks go to `POST /v1/webhooks/payouts`.

Import columns (first sheet, header row, any order): `payee`, `bank` (code or name), `account_number`, `amount` (in the company's currency), `due` (YYYY-MM-DD), and optionally `repeat` (none, monthly, quarterly, half-yearly, yearly), `periods`, `memo`, `critical` (yes or no).

Telegram commands: `/pending`, `/due`, `/forecast`, `/balance`, `/pause`, and `/link CODE` to connect a chat.

### The treasury report

| Sheet | What's in it |
|---|---|
| Summary | Balance, cash buffer and what's above it; the period's activity (paid by the agent, countersigned, totals, sent to you, rejected, refused, failed, rule changes); the rules now (limits, the agent's spend in the last 24 hours, payees approved, unapproved, blocked or with a mismatched bank name, the agent key, Telegram); the next 14 days |
| Activity | Every event in order: when, what happened, type, amount, outcome, who decided (agent, you in the app, you on Telegram, the bank), the rule checked and the explanation |
| Ledger | Every payment: amount, payee, bank, masked account, the bank's name on the account, bill, period, who paid it, status, failure reason and the bank reference |
| Upcoming | Unpaid bills due in the next 30 days and overdue, with what the rules would do and why |
| Forecast | The next 14 days: money out each day, the balance after, and any day under the cash buffer |
| Payees | Bank, account, the bank's name and whether it matches, approval status, how many payments and how much |
| Bills | Every listed bill, how it repeats, critical or not, active or cancelled, and where it came from (typed, invoice, import) |
| Rule changes | Limits (old → new, with your reason), pauses, payees approved or blocked, bills listed or cancelled, agent keys, reopened periods |
| Accounts | The payout account, the agent, Telegram and the owner, and what each can and cannot do |

Amounts are real numbers formatted in the company's currency, dates are real dates, and text from invoices can never run as a formula.

## Checked

`npm run verify` in `server/` runs the typecheck and every test. CI runs it on each push, builds the web app, and builds and starts the Docker image. Among the tests:

- **Attacks with a stolen agent key** ([`attacks.test.ts`](server/test/attacks.test.ts)). Fifteen groups of attacks through the real HTTP API, all refused. Afterwards only the payments the rules allowed have left the account.
- **Randomised checks** ([`fuzz.test.ts`](server/test/fuzz.test.ts)). Over 3,000 random cases: whenever the rules say "pay", every limit holds, and making any setting stricter never turns a "no" into a "pay".
- **Hostile input** ([`hardening.test.ts`](server/test/hardening.test.ts)). Junk ids, broken JSON, oversized bodies, a zip bomb dressed as a workbook, hidden characters that disguise a name, spam, and Telegram group chats and code guessing: all refused cleanly.
- **The injection guard.** Instructions disguised with lookalike letters, fullwidth text, leetspeak, dotted spelling or a phrase split across two fields are caught, and ordinary bills pass.

Every protection, and where it's enforced: [docs/SECURITY.md](docs/SECURITY.md).

## Known limits

- Naira is the rail tested against Paystack and Flutterwave. The demo bank handles every currency; live payouts in other currencies work only where your provider account is enabled for them, and the non-naira bank lists are short.
- There are no exchange rates: a bill in another currency always needs the owner, and the forecast covers only the company's own currency.
- One payout account per deployment: every company pays from the same provider balance. A real product would connect each company's own account.
- Monthly bills repeat on the same day of the month, moved to the last day in shorter months.
- The demo bank's balance lives in memory and resets when the server restarts.
- The hosted agent runs inside the API process: one API instance, one agent. Running several API instances needs a lock so two don't run the same round (the database still stops a double payment).
- Paystack Transfers needs a registered business account on Paystack, even in test mode; the live site therefore runs on the demo bank. Paystack and Flutterwave are written to their docs but untested against live keys.
- On Fly, the machine fetches the server code from this repository when it boots, so a restart takes about a minute.

## Built with

TypeScript, Node.js, [React](https://react.dev) and [Vite](https://vitejs.dev) for the web app, [Hono](https://hono.dev), [Zod](https://zod.dev), [node-postgres](https://node-postgres.com), [PGlite](https://pglite.dev) for tests, [jose](https://github.com/panva/jose), [ExcelJS](https://github.com/exceljs/exceljs) for the Excel report and import, the [Anthropic TypeScript SDK](https://github.com/anthropics/anthropic-sdk-typescript) (Claude for invoice reading and payment review), the Telegram Bot API, and the Paystack and Flutterwave transfer APIs. Claude Code helped write the code.

## License

MIT
