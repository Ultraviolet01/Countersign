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

const naira = (kobo: number) =>
  "₦" + (kobo / 100).toLocaleString("en-NG", { minimumFractionDigits: kobo % 100 ? 2 : 0, maximumFractionDigits: 2 });

const refuse = (reason: Reason, message: string): Decision => ({ outcome: "refuse", reason, message });
const owner = (reason: Reason, message: string): Decision => ({ outcome: "needs_owner", reason, message });

export function decide(i: PolicyInput): Decision {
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

export { naira };
