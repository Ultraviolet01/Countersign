/**
 * The owner's line, as a pure function. Every payment the agent makes passes
 * through `decide`, inside the same database transaction that records it, so
 * the agent cannot pay anything this function would not allow, whatever its
 * model was told by an invoice.
 */
import { EARLY_WINDOW_MS, dueAt, isValidPeriod, type Schedule } from "./schedule.ts";

export type Outcome = "pay" | "needs_owner" | "refuse";

export type Reason =
  // refuse: nobody should pay this now
  | "no_such_bill"
  | "bill_cancelled"
  | "bad_period"
  | "already_paid"
  | "owner_rejected"
  | "not_due_yet"
  | "payee_blocked"
  | "paused"
  // needs_owner: the agent may only ask the owner to countersign
  | "new_payee"
  | "name_mismatch"
  | "long_overdue"
  | "foreign_currency"
  | "over_per_payment_cap"
  | "over_daily_cap"
  | "too_many_payments"
  | "unusual_amount"
  | "insufficient_balance"
  | "below_cash_buffer"
  // pay
  | "within_limits";

export interface Limits {
  perPaymentCap: number; // kobo
  dailyCap: number; // kobo, rolling 24 hours
  cashBuffer: number; // kobo the balance must not go below
}

export interface PolicyInput {
  now: Date;
  paused: boolean;
  limits: Limits;
  bill: (Schedule & { amount: number; active: boolean }) | null;
  period: number;
  payee: { status: "unknown" | "allowed" | "blocked"; nameCheck: "match" | "mismatch" | "acknowledged" | "unavailable" } | null;
  alreadyPaid: boolean; // a pending or successful payment exists for this bill period
  rejected: boolean; // the owner rejected this bill period and has not reopened it
  spentLast24h: number; // what the agent paid alone, pending or successful, kobo
  paymentsLast24h: number;
  recentAmountsToPayee: number[]; // last successful payments to this payee, newest first
  balance: number; // kobo available to pay out
  currency?: string; // the company's currency; naira if absent
  billCurrency?: string; // the bill's currency; the company's if absent
}

export interface Decision {
  outcome: Outcome;
  reason: Reason;
  message: string;
}

/** At most this many payments by the agent alone in any 24 hours. */
export const MAX_AGENT_PAYMENTS_PER_DAY = 32;
/** A bill more than this far above the payee's usual amount needs the owner. */
export const UNUSUAL_AMOUNT_RATIO = 1.25;
/** A period more than this far past its due date is paid only with the owner's countersignature. */
export const CATCH_UP_MS = 30 * 24 * 3600 * 1000;

import { money } from "./currency.ts";

const refuse = (reason: Reason, message: string): Decision => ({ outcome: "refuse", reason, message });
const owner = (reason: Reason, message: string): Decision => ({ outcome: "needs_owner", reason, message });

export function decide(i: PolicyInput): Decision {
  const naira = (k: number) => money(k, i.currency);
  const { bill, payee } = i;
  if (i.paused) return refuse("paused", "The owner has paused all payments.");
  if (!bill || !payee) return refuse("no_such_bill", "The owner never listed this bill.");
  if (!bill.active) return refuse("bill_cancelled", "The owner cancelled this bill.");
  if (!isValidPeriod(bill, i.period)) return refuse("bad_period", "This bill has no such period.");
  if (i.alreadyPaid) return refuse("already_paid", "This bill period is already paid or being paid.");
  const due = dueAt(bill, i.period);
  if (i.now.getTime() + EARLY_WINDOW_MS < due.getTime()) {
    return refuse("not_due_yet", `Not due until ${due.toISOString().slice(0, 10)}.`);
  }
  if (payee.status === "blocked") return refuse("payee_blocked", "The owner blocked this payee.");
  if (i.rejected) return refuse("owner_rejected", "The owner rejected this bill period. Only the owner can reopen it.");

  // A stranger's name on the account is the louder warning, so it comes first.
  if (payee.nameCheck === "mismatch") {
    return owner("name_mismatch", "The bank's name for this account does not match the payee.");
  }
  if (payee.status !== "allowed") return owner("new_payee", "The owner has not approved this payee yet.");
  if (i.now.getTime() - due.getTime() > CATCH_UP_MS) {
    return owner("long_overdue", `Due on ${due.toISOString().slice(0, 10)}, over 30 days ago. An old bill is paid only with the owner's say-so.`);
  }
  const foreignCur = i.billCurrency && i.billCurrency !== (i.currency ?? "NGN") ? i.billCurrency : null;
  if (foreignCur) {
    // The limits are in the company's currency and there is no exchange rate to trust, so the owner decides.
    if (i.balance < bill.amount) return owner("insufficient_balance", `Balance ${money(i.balance, foreignCur)} is short of ${money(bill.amount, foreignCur)}.`);
    return owner("foreign_currency", `Paid in ${foreignCur}, not ${i.currency ?? "NGN"}. Your limits are in ${i.currency ?? "NGN"}, so this one is yours to countersign.`);
  }
  if (bill.amount > i.limits.perPaymentCap) {
    return owner("over_per_payment_cap", `${naira(bill.amount)} is over the ${naira(i.limits.perPaymentCap)} per-payment limit.`);
  }
  if (i.paymentsLast24h >= MAX_AGENT_PAYMENTS_PER_DAY) {
    return owner("too_many_payments", `Already ${i.paymentsLast24h} payments in the last 24 hours.`);
  }
  if (i.spentLast24h + bill.amount > i.limits.dailyCap) {
    return owner(
      "over_daily_cap",
      `${naira(i.spentLast24h)} paid in the last 24 hours; ${naira(bill.amount)} more would pass the ${naira(i.limits.dailyCap)} daily limit.`,
    );
  }
  const usual = i.recentAmountsToPayee.slice(0, 3);
  if (usual.length > 0) {
    const avg = usual.reduce((a, b) => a + b, 0) / usual.length;
    if (bill.amount > avg * UNUSUAL_AMOUNT_RATIO) {
      return owner("unusual_amount", `${naira(bill.amount)} is over 25% above this payee's usual ${naira(Math.round(avg))}.`);
    }
  }
  if (i.balance < bill.amount) {
    return owner("insufficient_balance", `Balance ${naira(i.balance)} is short of ${naira(bill.amount)}.`);
  }
  if (i.balance - bill.amount < i.limits.cashBuffer) {
    return owner("below_cash_buffer", `Paying would leave ${naira(i.balance - bill.amount)}, under the ${naira(i.limits.cashBuffer)} cash buffer.`);
  }
  return { outcome: "pay", reason: "within_limits", message: "Inside every limit the owner set." };
}

export { money };

export interface Check {
  key: string;
  label: string;
  /** pass: fine for the agent alone; owner: only you can let it through; refuse: nobody can pay it now. */
  result: "pass" | "owner" | "refuse";
  detail: string;
}

/**
 * Every rule, one by one, for the Approvals screen: what passed and what
 * needs the owner. `decide` stops at the first problem; this lists them all.
 */
export function checks(i: PolicyInput): Check[] {
  const naira = (k: number) => money(k, i.currency);
  const out: Check[] = [];
  const add = (key: string, label: string, result: Check["result"], detail: string) => out.push({ key, label, result, detail });
  const { bill, payee } = i;
  add("paused", "Payments running", i.paused ? "refuse" : "pass", i.paused ? "You paused all payments" : "Not paused");
  if (!bill || !payee) {
    add("listed", "A bill you listed", "refuse", "No such bill");
    return out;
  }
  add("listed", "A bill you listed", bill.active ? "pass" : "refuse", bill.active ? "Listed by you" : "You cancelled it");
  add("paid", "Not paid already", i.alreadyPaid ? "refuse" : "pass", i.alreadyPaid ? "This period is paid or being paid" : "Not paid yet");
  if (i.rejected) add("rejected", "Not rejected", "refuse", "You rejected this period");
  add("blocked", "Payee not blocked", payee.status === "blocked" ? "refuse" : "pass", payee.status === "blocked" ? "You blocked this payee" : "Not blocked");
  if (isValidPeriod(bill, i.period)) {
    const due = dueAt(bill, i.period).getTime();
    const early = i.now.getTime() + EARLY_WINDOW_MS < due;
    const stale = i.now.getTime() - due > CATCH_UP_MS;
    add("due", "Due now", early ? "refuse" : stale ? "owner" : "pass", early ? `Not due until ${new Date(due).toISOString().slice(0, 10)}` : stale ? "Over 30 days overdue" : `Due ${new Date(due).toISOString().slice(0, 10)}`);
  }
  add("approved", "Payee approved", payee.status === "allowed" ? "pass" : payee.status === "blocked" ? "refuse" : "owner", payee.status === "allowed" ? "On your approved list" : "Not approved yet");
  const nameOk = payee.nameCheck === "match" || payee.nameCheck === "acknowledged";
  add(
    "name",
    "Bank's name matches",
    payee.nameCheck === "mismatch" ? "owner" : "pass",
    payee.nameCheck === "mismatch" ? "The bank has another name on this account" : nameOk ? (payee.nameCheck === "match" ? "Matches the payee" : "Different, accepted by you") : "The bank gave no name",
  );
  const foreignCur = i.billCurrency && i.billCurrency !== (i.currency ?? "NGN") ? i.billCurrency : null;
  if (foreignCur) {
    add("currency", `Paid in your currency (${i.currency ?? "NGN"})`, "owner", `This bill is in ${foreignCur}. Limits are not compared across currencies, so it needs you.`);
    const shortF = i.balance < bill.amount;
    add("buffer", `Enough ${foreignCur} in the payout account`, shortF ? "owner" : "pass", shortF ? `Balance ${money(i.balance, foreignCur)} is not enough` : `Leaves ${money(i.balance - bill.amount, foreignCur)}`);
    return out;
  }
  const over = bill.amount > i.limits.perPaymentCap;
  add("per_payment", `Under the ${naira(i.limits.perPaymentCap)} per-payment limit`, over ? "owner" : "pass", over ? `${naira(bill.amount)} is over it` : `${naira(bill.amount)}`);
  const daily = i.spentLast24h + bill.amount > i.limits.dailyCap;
  add("daily", `Inside the ${naira(i.limits.dailyCap)} 24-hour limit`, daily ? "owner" : "pass", `${naira(i.spentLast24h)} paid by the agent in 24 hours`);
  if (i.paymentsLast24h >= MAX_AGENT_PAYMENTS_PER_DAY) add("count", `Under ${MAX_AGENT_PAYMENTS_PER_DAY} payments a day`, "owner", `${i.paymentsLast24h} in 24 hours`);
  const usual = i.recentAmountsToPayee.slice(0, 3);
  if (usual.length) {
    const avg = usual.reduce((a, b) => a + b, 0) / usual.length;
    const spike = bill.amount > avg * UNUSUAL_AMOUNT_RATIO;
    add("usual", "Usual amount for this payee", spike ? "owner" : "pass", `Usually ${naira(Math.round(avg))}`);
  } else {
    add("usual", "Usual amount for this payee", "pass", "First payment to this payee");
  }
  const short = i.balance < bill.amount;
  const under = i.balance - bill.amount < i.limits.cashBuffer;
  add(
    "buffer",
    `Keeps the ${naira(i.limits.cashBuffer)} cash buffer`,
    short || under ? "owner" : "pass",
    short ? `Balance ${naira(i.balance)} is not enough` : `Leaves ${naira(i.balance - bill.amount)}`,
  );
  return out;
}
