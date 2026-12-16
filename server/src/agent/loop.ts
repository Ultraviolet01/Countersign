/**
 * The Countersign agent. It runs on its own, holds only an agent key, and
 * talks to the backend over HTTP like any outside client: it never sees the
 * database or the payout provider's keys, so a compromised agent can only
 * do what /v1/agent allows, and the backend re-checks every rule.
 */
import { money } from "../currency.ts";
import { injectionGuard, type Reviewer } from "./review.ts";

export interface DueItem {
  bill_id: string;
  period: number;
  due_at: string;
  amount: number;
  currency?: string;
  memo: string;
  critical: boolean;
  source: string;
  payee: { id: string; name: string; bank_name_on_account: string | null; name_check: string; status: string; account: string };
  decision: { outcome: "pay" | "needs_owner" | "refuse"; reason: string; message: string };
  open_proposal_id: string | null;
}

export interface AgentApi {
  me(): Promise<{ company: { id: string; name: string; paused: boolean } }>;
  due(days: number): Promise<DueItem[]>;
  pay(billId: string, period: number, note: string): Promise<unknown>;
  propose(billId: string, period: number, note: string): Promise<unknown>;
}

export interface RoundResult {
  paid: string[];
  proposed: string[];
  held: string[];
  skipped: string[];
  errors: string[];
}

export interface AgentOptions {
  horizonDays?: number;
  reviewer?: Reviewer | null;
  /** If the AI review is unreachable: "closed" asks the owner, "open" pays on the rules alone. */
  reviewFailMode?: "closed" | "open";
  now?: () => Date;
  log?: (line: string) => void;
}


/** One pass over the bills that are due. Safe to run as often as you like. */
export async function runRound(api: AgentApi, opts: AgentOptions = {}): Promise<RoundResult> {
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? ((l: string) => console.log(l));
  const out: RoundResult = { paid: [], proposed: [], held: [], skipped: [], errors: [] };

  const me = await api.me();
  if (me.company.paused) {
    log(`${me.company.name}: paused by the owner; doing nothing.`);
    return out;
  }
  const items = await api.due(opts.horizonDays ?? 14);
  for (const it of items) {
    const label = `${it.payee.name} ${money(it.amount, it.currency)} (${it.memo || "bill"}, period ${it.period})`;
    try {
      const d = it.decision;
      if (d.outcome === "refuse") {
        out.skipped.push(`${label}: ${d.message}`);
        continue;
      }
      if (d.outcome === "needs_owner") {
        if (it.open_proposal_id) {
          out.skipped.push(`${label}: already waiting for the owner`);
          continue;
        }
        // Money may come in before the due date: hold, don't nag, unless it is critical or due.
        const notDueYet = new Date(it.due_at).getTime() > now().getTime();
        if ((d.reason === "below_cash_buffer" || d.reason === "insufficient_balance") && !it.critical && notDueYet) {
          out.held.push(`${label}: ${d.message} Waiting until it is due.`);
          continue;
        }
        await api.propose(it.bill_id, it.period, d.message);
        out.proposed.push(`${label}: ${d.message}`);
        continue;
      }

      // The rules allow it. Look once more before paying alone.
      const guard = injectionGuard(it.payee.name, it.memo, it.payee.bank_name_on_account);
      if (guard) {
        await api.propose(it.bill_id, it.period, guard);
        out.proposed.push(`${label}: ${guard}`);
        continue;
      }
      let note = "Inside your limits.";
      if (opts.reviewer) {
        try {
          const r = await opts.reviewer.review({
            company: me.company.name,
            payeeName: it.payee.name,
            bankNameOnAccount: it.payee.bank_name_on_account,
            nameCheck: it.payee.name_check,
            amountNaira: it.amount / 100,
            currency: it.currency,
            dueDate: it.due_at.slice(0, 10),
            memo: it.memo,
            source: it.source,
            critical: it.critical,
          });
          if (r.verdict === "ask_owner") {
            await api.propose(it.bill_id, it.period, r.reason);
            out.proposed.push(`${label}: ${r.reason}`);
            continue;
          }
          note = r.reason;
        } catch (e) {
          if ((opts.reviewFailMode ?? "closed") === "closed") {
            const why = "The AI check could not run, so this waits for you.";
            await api.propose(it.bill_id, it.period, why);
            out.proposed.push(`${label}: ${why}`);
            log(`review failed: ${(e as Error).message}`);
            continue;
          }
          note = "Inside your limits (AI check unavailable).";
        }
      }
      await api.pay(it.bill_id, it.period, note);
      out.paid.push(`${label}: ${note}`);
    } catch (e) {
      // The backend said no (another round got there first, the balance moved...). Next round tries again.
      out.errors.push(`${label}: ${(e as Error).message}`);
    }
  }
  for (const [k, v] of Object.entries(out)) for (const line of v as string[]) log(`[${k}] ${line}`);
  return out;
}

/** The agent's HTTP client for /v1/agent. */
export function httpAgentApi(baseUrl: string, key: string, fetchImpl: typeof fetch = fetch): AgentApi {
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetchImpl(baseUrl.replace(/\/$/, "") + "/v1/agent" + path, {
      method,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(`${res.status} ${json.error ?? ""}: ${json.message ?? res.statusText}`);
    return json;
  };
  return {
    me: () => call("GET", "/me") as never,
    due: async (days) => ((await call("GET", `/due?days=${days}`)) as { items: DueItem[] }).items,
    pay: (bill_id, period, note) => call("POST", "/pay", { bill_id, period, note }),
    propose: (bill_id, period, note) => call("POST", "/propose", { bill_id, period, note }),
  };
}
