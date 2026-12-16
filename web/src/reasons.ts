// Reason codes from the server's rules, in words. Kept in step with server/src/report.ts.
export const REASON: Record<string, string> = {
  within_limits: "Inside every limit",
  paused: "Payments paused",
  no_such_bill: "Not a listed bill",
  bill_cancelled: "Bill cancelled",
  bad_period: "No such period",
  already_paid: "Already paid",
  owner_rejected: "You rejected it",
  not_due_yet: "Not due yet",
  payee_blocked: "Payee blocked",
  name_mismatch: "Bank's name does not match",
  new_payee: "Payee not approved yet",
  long_overdue: "Over 30 days overdue",
  over_per_payment_cap: "Over the per-payment limit",
  over_daily_cap: "Over the 24-hour limit",
  too_many_payments: "Too many payments in 24 hours",
  unusual_amount: "Unusual amount for this payee",
  insufficient_balance: "Not enough money",
  below_cash_buffer: "Would go under the cash buffer",
  foreign_currency: "In another currency than your limits",
  agent_flagged: "The agent's check flagged it",
};
export const reason = (code: string) => REASON[code] ?? code;

/** The Activity tabs, by the server's activity types. */
export const ACTIVITY_TONE: Record<string, "green" | "gold" | "red" | "grey"> = {
  "Paid by the agent": "green",
  Countersigned: "green",
  "Sent to you": "gold",
  Refused: "red",
  Rejected: "red",
  "Bank update": "grey",
  "Rule change": "grey",
};
