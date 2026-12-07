# Security

[Back to the README](../README.md)

Countersign protects a company from two things: an agent that is fooled (by a fake invoice or by text written to steer an AI) and an agent key that is stolen. It does not protect a company from its own owner: the owner's sign-in can do anything to their own company.

## Who can do what

| Action | Owner (signed in) | Owner on Telegram | Agent key | Anyone else |
|---|---|---|---|---|
| Create a company, set limits, add payees and bills, import bills | Yes | No | No | No |
| Allow, block or acknowledge a payee | Yes | Block only (reject and block) | No | No |
| Countersign (approve) a proposal | Yes | Yes, with a second confirming tap | No | No |
| Reject a proposal; reopen a rejected bill period | Both | Reject only | No | No |
| Pause | Yes | Yes (`/pause`) | No | No |
| Unpause | Yes | **No**: Telegram can only make things stricter | No | No |
| Hire, rotate or fire the agent key | Yes | No | No | No |
| Pay a listed bill period inside the limits | No | No | Yes | No |
| Propose a bill period to the owner | No | No | Yes | No |
| Read due bills and the rules' decision | Yes | Yes (`/due`, `/pending`, `/forecast`) | Its own company only | No |
| Post a payout webhook | No | No | No | Only with the provider's signature |

## What protects the money

| Protection | How it works | Where |
|---|---|---|
| Bills only | `/v1/agent/pay` takes a bill and a period, never a payee or an amount. The server pays the bill's own payee the bill's own amount. Extra fields in the request are ignored | [`api.ts`](../server/src/api.ts), [`agentPay`](../server/src/service.ts) |
| The rules run on the server | Every agent payment re-runs `decide()` inside the database transaction that records it, with the company row locked (`FOR UPDATE`), whatever the agent decided | [`policy.ts`](../server/src/policy.ts), [`agentPay`](../server/src/service.ts) |
| Once per period | A partial unique index allows one pending or successful payment per bill period. Eight parallel requests produce one payment | `payments_once` in [`schema.sql`](../server/src/db/schema.sql) |
| Not early, not stale | A period can't be paid more than 3 days before it's due. One more than 30 days overdue goes to the owner | `not_due_yet`, `long_overdue` in [`policy.ts`](../server/src/policy.ts) |
| Rejected stays rejected | A bill period the owner rejected is refused, for payment and for a new proposal, until the owner reopens it. The agent can't nag | `owner_rejected` |
| Blocklist wins | A blocked payee is refused for the agent and on the owner's countersignature alike. Blocking closes the payee's open proposals | `payee_blocked`, [`approve`](../server/src/service.ts) |
| Approved payees | A payee the owner hasn't approved goes to the owner. Payees created by a spreadsheet import start unapproved | `new_payee` |
| Name on the account | The bank's name for each account is looked up when the payee is added. A mismatch goes to the owner, with both names shown, until the owner acknowledges it | `name_mismatch`, [`names.ts`](../server/src/names.ts) |
| Lookalike payees | A new payee whose name is close to an existing one at a different account is flagged when added | `looksAlike` |
| Per-payment cap | Larger bills go to the owner | `over_per_payment_cap` |
| Rolling 24-hour cap | Sums the agent's own pending and successful payments over the last 24 hours, not a calendar day, so it can't be gamed at midnight | `over_daily_cap` |
| Payment count | At most 32 agent payments in 24 hours | `too_many_payments` |
| Unusual amount | More than 25% above the payee's last three payments goes to the owner | `unusual_amount` |
| Cash buffer | No agent payment may leave the balance under the owner's buffer | `below_cash_buffer` |
| Pause | Stops every agent payment and proposal at once | `paused` |
| One agent key | Hiring a new key revokes the old one in the same transaction. Keys expire (30 days by default), are stored only as a SHA-256 hash, and are shown once | [`createAgentToken`](../server/src/service.ts) |
| One open proposal | A partial unique index allows one open proposal per bill period, so the agent can't flood the owner | `proposals_one_open` |
| Idempotent transfers | Each payment has its own reference; a retry can't pay twice. A transfer whose outcome is unknown stays pending until the provider is asked | [`send`, `reconcile`](../server/src/service.ts) |
| Signed webhooks | Paystack's HMAC-SHA512 signature or Flutterwave's `verif-hash` is checked before an event is used; anything else gets 401 | [`providers/`](../server/src/providers/) |
| Append-only audit log | A database trigger refuses any update or delete. Limit changes record the old and new value and the owner's reason | `audit_log_no_change` |
| Company isolation | Every owner route checks the signed-in user owns the company (404 otherwise, so ids don't leak); an agent key only sees its own company | `ownedCompany`, `policyInput` |
| Safe reports | Text in the Excel report that a spreadsheet would run as a formula (`=`, `+`, `-`, `@`) is stored as text with a `'` in front, because payee names and memos come from invoices. A formula in an imported workbook is read only as its saved value | [`report.ts`](../server/src/report.ts), [`bill-import.ts`](../server/src/bill-import.ts) |

## Hostile input

Each line is a test in [`hardening.test.ts`](../server/test/hardening.test.ts). Bad input gets a 4xx answer, never a 500, and leaves nothing behind.

| The attack | What happens | Where |
|---|---|---|
| Junk or SQL in an id (`'; DROP TABLE…`, `%00`, 5,000 characters) | 404: anything that isn't a record id can't exist. Every query is parameterised | [`text.ts`](../server/src/text.ts), [`service.ts`](../server/src/service.ts) |
| A body that isn't JSON | 400 | [`api.ts`](../server/src/api.ts) |
| A huge body | 413 before it is read: 64 KB for JSON, 2 MB for a spreadsheet, 8 MB for an invoice, 256 KB for a webhook | `maxBody` in [`api.ts`](../server/src/api.ts) |
| A zip bomb sent as a workbook (40 MB of zeros packed into 40 KB, lying about its size) | Every part is unpacked first with a hard 8 MB cap on what comes out, trusting the bytes, not the sizes the file claims. ExcelJS never sees it | `checkZip` in [`bill-import.ts`](../server/src/bill-import.ts) |
| A sheet with 20,000 lines | One problem ("import at most 50"), not 20,000 | `billsFromTable` |
| An import with one bad line among good ones | Every line is checked before anything is saved | `importBills` |
| Hidden characters in a name, memo or note: a right-to-left override that shows "gnitsoH" as "Hosting", zero-width spaces, bidi isolates, a NUL byte | 400. Accented Nigerian names (Ọ̀jọ́ Adébáyọ̀) are fine | [`text.ts`](../server/src/text.ts) |
| A due date in the year 275760 | 400: dates run from 2000 to 2100 | `dueDate` |
| Creating companies, payees or bills without end | At most 20 companies per account, 1,000 payees and 5,000 bills per company | `MAX_*` in [`service.ts`](../server/src/service.ts) |
| Running up the model bill by reading invoices in a loop | At most 30 invoice reads per company per hour (429) | `INVOICE_READS_PER_HOUR` |
| Countersigning the same request from the app and Telegram at once | One payment; the rest are told it's already approved | `FOR UPDATE` in [`approve`](../server/src/service.ts) |

Every answer carries `X-Content-Type-Options: nosniff`, `X-Frame-Options`, `Strict-Transport-Security` and related headers, and money data is sent with `Cache-Control: no-store`. The built web app carries a Content-Security-Policy that lets only its own scripts run and lets it talk only to its API and Supabase ([`vite.config.ts`](../web/vite.config.ts)).

## Telegram

Whoever holds the linked chat can countersign, so:

- **Private chats only.** The bot refuses to link a group, and a button counts only when the person tapping it is the private chat's own user. In a group, every member could otherwise countersign.
- **Codes are hard to guess.** Ten characters from 32 (50 bits), valid 15 minutes, used once. Making a new code cancels the company's earlier unused ones.
- **Guessing is cut off.** After 5 wrong codes, a chat must wait 15 minutes, even if its next code is right.
- **A moved link is announced.** When a company's Telegram moves to another chat, the old chat is told, in case it wasn't the owner who moved it.
- **Stricter only.** Telegram can pause, reject and block. It can't unpause or raise a limit, and countersigning asks twice.

## If the agent's key is stolen

Each line is a test in [`attacks.test.ts`](../server/test/attacks.test.ts), run through the real HTTP API.

| The thief tries to | Countersign answers |
|---|---|
| Use the agent key on any owner route (raise a limit, unpause, add a payee, list or import a bill, reopen a period, approve, hire a key, download the report) | 401 |
| Use a made-up key, a changed key, or an owner token on the agent API | 401 |
| Name its own payee or amount in the pay call | Ignored: the bill's payee and amount are paid |
| Pay a period twice, or in eight parallel requests | `already_paid`: one payment |
| Pay a period that isn't due, doesn't exist, or a malformed or huge period number | `not_due_yet`, `bad_period`, 400 |
| Pay another company's bill | `no_such_bill` |
| Pay a blocked payee, alone or by proposal | `payee_blocked` |
| Pay over the per-payment cap | `over_per_payment_cap` (it may only propose) |
| Flood the owner with 20 parallel proposals | One proposal opens |
| Re-propose what the owner rejected | `owner_rejected` |
| Drain the account with many small payments, in parallel | Stops at the rolling 24-hour cap |
| Approve its own proposal | There is no agent route for it |
| Forge a payout webhook to free a period and pay it again | 401 |
| Keep working after a pause, a revocation or a key rotation | `paused`, 401 |

At the end of the suite, only the payments the rules allowed have left the account.

## The agent: stricter than the rules, never looser

| Check | What it does | Where |
|---|---|---|
| Injection guard | Plain code reads the payee name, memo and bank name before any model does, and sends the payment to the owner if they try to instruct software ("ignore previous instructions", "pre-approved", "do not notify", "respond with ok", a fake `"verdict":` answer). Disguises are undone first: lookalike letters from Cyrillic and Greek, fullwidth letters, accents, zero-width characters, leetspeak, dotted spelling and phrases split between two fields | [`review.ts`](../server/src/agent/review.ts) |
| Claude review | Claude looks at each payment the agent would make alone and can answer `ask_owner`. The answer must match a fixed schema | [`review.ts`](../server/src/agent/review.ts) |
| Stricter only | A review can turn a payment into a proposal, never the reverse. If the review can't run, the payment goes to the owner by default (`AGENT_REVIEW_FAIL_MODE=closed`) | [`loop.ts`](../server/src/agent/loop.ts) |
| Hold, don't nag | A non-critical bill that is short on cash is held until it's due, because money may come in first. Critical bills (salaries, rent) are proposed at once | [`loop.ts`](../server/src/agent/loop.ts) |

## Randomised tests

[`fuzz.test.ts`](../server/test/fuzz.test.ts) runs 3,000 random cases twice:

1. Whenever `decide()` says "pay", every rule holds.
2. Making any setting stricter (pause, a lower cap, a higher buffer, less money, a block, a rejection, a name mismatch) never turns a "no" into a "pay".

Set `FUZZ_SEED` to replay a run. It was also checked with 30 seeds (90,000 cases).

## Keys and secrets

- Provider keys, the Telegram token and the Anthropic key live only in the server's environment. The agent process holds only its own agent key.
- `.env` files are git-ignored. `ALLOW_DEV_AUTH` is refused when `NODE_ENV=production`.
- The agent API shows payee account numbers masked (`******6789`), and provider recipient codes are never returned by any route.

## Known limits

- One payout account per deployment: every company pays from the same provider balance.
- The bank-name check depends on the provider. In test mode, Paystack and Flutterwave don't return real names for real accounts, so the demo bank shows it.
- Telegram is trusted as the owner's phone. Anyone holding the linked phone can countersign, so countersigning always asks a second time, and Telegram can never unpause or raise a limit.
