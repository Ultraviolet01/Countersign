/**
 * The treasury report: one Excel workbook with everything an owner or their
 * accountant needs. `buildReport` turns the company's records into sheets
 * (plain data, unit-tested); `toXlsx` writes them with formatting.
 *
 * Sheets: Summary, Activity, Ledger, Upcoming, Forecast, Payees, Bills,
 * Rule changes, Accounts.
 */
import ExcelJS from "exceljs";
import { bankName } from "./banks.ts";
import { currencyInfo, money } from "./currency.ts";

/** The company currency for the report being built; building is synchronous, so a module variable is safe. */
let CUR = "NGN";
const naira = (k: number) => money(k, CUR);
const SYM = () => currencyInfo(CUR).symbol;
export const setReportCurrency = (c: string) => { CUR = c; };
export const reportSymbol = (c: string) => currencyInfo(c).symbol;
import type { Bill, Company, DueItem, Forecast, Payee, Payment } from "./service.ts";
import { maskAccount } from "./service.ts";

export type Cell = string | number | Date | null;
export interface Column {
  header: string;
  width: number;
  kind?: "money" | "date" | "datetime";
}
export interface Sheet {
  name: string;
  columns: Column[];
  rows: Cell[][];
  /** Summary-style sheet: no header row, section titles in bold. */
  keyValue?: boolean;
}

export interface AuditEntry {
  id: number;
  actor: string;
  action: string;
  detail: unknown;
  at: Date;
}

export interface ReportData {
  company: Company;
  generatedAt: Date;
  /** Activity, Ledger and Rule changes cover this range; null ends mean from the start / up to now. */
  range: { from: Date | null; to: Date | null };
  provider: string;
  balance: number | null;
  payees: Payee[];
  bills: (Bill & { payee_name: string })[];
  payments: (Payment & { payee_name: string; memo: string })[];
  audit: AuditEntry[];
  due: DueItem[];
  forecast: Forecast | null;
  keys: { id: string; label: string; expires_at: Date; revoked_at: Date | null; created_at: Date }[];
  spentLast24h: number;
}

/** Section titles on the Summary sheet. */
export const SECTIONS = ["Balances (now)", "Activity in the period", "Rules (now)", "Next 14 days"];

const N = (kobo: number) => kobo / 100;
const day = (d: Date) => d.toISOString().slice(0, 10);
const REPEATS: Record<number, string> = { 0: "Once", 1: "Monthly", 3: "Quarterly", 6: "Every 6 months", 12: "Yearly" };
const repeats = (b: Bill) => (REPEATS[b.interval_months] ?? `Every ${b.interval_months} months`) + (b.periods ? `, ${b.periods} times` : "");

export function periodLabel(r: ReportData["range"]) {
  if (!r.from && !r.to) return "All time";
  return `${r.from ? day(r.from) : "Start"} to ${r.to ? day(r.to) : "present"}`;
}

/** Who did it, in words. */
export function who(actor: string): string {
  if (actor.startsWith("owner:")) return "You (app)";
  if (actor.startsWith("telegram:")) return "You (Telegram)";
  if (actor.startsWith("agent:invoice")) return "Invoice reader";
  if (actor.startsWith("agent:")) return "Agent";
  if (actor.startsWith("webhook:")) return `Bank (${actor.slice(8)})`;
  if (actor.startsWith("reconcile")) return "Bank check";
  return actor === "system" ? "Countersign" : actor;
}

const REASON_TEXT: Record<string, string> = {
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
  over_per_payment_cap: "Over per-payment limit",
  over_daily_cap: "Over 24-hour limit",
  too_many_payments: "Too many payments in 24 hours",
  unusual_amount: "Unusual amount for this payee",
  insufficient_balance: "Not enough money",
  below_cash_buffer: "Would go under the cash buffer",
  foreign_currency: "In another currency than your limits",
  agent_flagged: "The agent's check flagged it",
};
export const reasonText = (code: string) => REASON_TEXT[code] ?? code;

const LIMIT_NAMES: Record<string, string> = { per_payment_cap: "Per-payment limit", daily_cap: "24-hour limit", cash_buffer: "Cash buffer", name: "Company name" };
const fmtLimit = (k: string, v: unknown) => (k === "name" ? String(v) : naira(Number(v)));

type Row = { currency?: string; type: string; what: string; amount: number | null; outcome: string; rule: string; explanation: string; ref: string };

/** One audit entry in words, or null for bookkeeping entries the owner need not see. */
export function describe(e: AuditEntry, look: { bill: (id: unknown) => string; payee: (id: unknown) => string }): Row | null {
  const d = (e.detail ?? {}) as Record<string, any>;
  const period = d.period !== undefined ? ` (payment ${Number(d.period) + 1})` : "";
  const ref = String(d.paymentId ?? d.proposalId ?? d.billId ?? d.payeeId ?? d.tokenId ?? "");
  switch (e.action) {
    case "agent_paid":
      return { currency: d.currency, type: "Paid by the agent", what: `${look.bill(d.billId)}${period}`, amount: -N(d.amount), outcome: "Sent", rule: reasonText("within_limits"), explanation: d.note ?? "", ref };
    case "countersigned":
      return { currency: d.currency, type: "Countersigned", what: `${look.bill(d.billId)}${period}`, amount: -N(d.amount), outcome: "Sent", rule: "Your countersignature", explanation: d.note ?? "", ref };
    case "proposed":
      return { type: "Sent to you", what: `${look.bill(d.billId)}${period}`, amount: null, outcome: "Waiting for you", rule: reasonText(d.reason), explanation: d.note ?? "", ref };
    case "agent_pay_refused":
      return { type: "Refused", what: `${look.bill(d.billId)}${period}`, amount: null, outcome: "Not paid", rule: reasonText(d.reason), explanation: d.message ?? "", ref };
    case "rejected":
      return { type: "Rejected", what: `${look.bill(d.billId)}${period}`, amount: null, outcome: d.blockPayee ? "Rejected, payee blocked" : "Rejected", rule: "Your decision", explanation: d.note ?? "", ref };
    case "payment_success":
      return { type: "Bank update", what: `Settled: ${look.bill(d.billId)}${period}`, amount: null, outcome: "Settled", rule: "", explanation: d.providerStatus ? `Bank status: ${d.providerStatus}` : "", ref };
    case "payment_failed":
      return { type: "Bank update", what: `Payment failed: ${look.bill(d.billId)}${period}`, amount: N(d.amount ?? 0), outcome: "Failed, money back", rule: "", explanation: d.failureReason ?? d.providerStatus ?? "", ref };
    case "payment_reversed":
      return { type: "Bank update", what: `Payment reversed: ${look.bill(d.billId)}${period}`, amount: N(d.amount ?? 0), outcome: "Reversed, money back", rule: "", explanation: d.providerStatus ?? "", ref };
    case "transfer_outcome_unknown":
      return { type: "Bank update", what: "Transfer outcome unknown; checking with the bank", amount: null, outcome: "Pending", rule: "", explanation: d.error ?? "", ref };
    case "period_reopened":
      return { type: "Rule change", what: `Reopened ${look.bill(d.billId)}${period}`, amount: null, outcome: "Reopened", rule: "Your decision", explanation: d.note ?? "", ref };
    default: {
      const rc = ruleChange(e, look);
      return rc ? { type: "Rule change", what: rc.change, amount: null, outcome: "Done", rule: "", explanation: rc.reason, ref } : null;
    }
  }
}

/** A change to the rules, payees, bills, agent or alerts, or null if the entry is not one. */
export function ruleChange(e: AuditEntry, look: { bill: (id: unknown) => string; payee: (id: unknown) => string }): { change: string; reason: string } | null {
  const d = (e.detail ?? {}) as Record<string, any>;
  switch (e.action) {
    case "company_created":
      return { change: `Company created. Per-payment limit ${naira(d.limits?.perPaymentCap ?? 0)}, 24-hour limit ${naira(d.limits?.dailyCap ?? 0)}, cash buffer ${naira(d.limits?.cashBuffer ?? 0)}`, reason: "" };
    case "company_updated": {
      const parts = Object.entries((d.changes ?? {}) as Record<string, { from: unknown; to: unknown }>).map(
        ([k, v]) => `${LIMIT_NAMES[k] ?? k}: ${fmtLimit(k, v.from)} → ${fmtLimit(k, v.to)}`,
      );
      return { change: parts.join("; ") || "Settings saved, nothing changed", reason: d.reason ?? "" };
    }
    case "paused":
      return { change: "Paused all agent payments", reason: "" };
    case "unpaused":
      return { change: "Resumed agent payments", reason: "" };
    case "payee_added":
      return {
        change: `Added payee ${d.displayName} (${bankName(d.bankCode) ?? d.bankCode} ${d.account}); bank's name: ${d.resolvedName ?? "not returned"}; ${d.status === "allowed" ? "approved" : d.status === "blocked" ? "blocked" : "not approved yet"}`,
        reason: (d.warnings ?? []).length ? `Warnings: ${(d.warnings as string[]).join(", ")}` : "",
      };
    case "payee_allowed":
      return { change: `Approved payee ${look.payee(d.payeeId)}${d.acknowledgeNameMismatch ? " (bank's different name accepted)" : ""}`, reason: "" };
    case "payee_blocked":
      return { change: `Blocked payee ${look.payee(d.payeeId)}`, reason: d.via === "reject" ? "Rejected a payment and blocked the payee" : "" };
    case "payee_unknown":
      return { change: `Payee ${look.payee(d.payeeId)} needs your approval again`, reason: "" };
    case "bill_added":
      return { change: `Listed bill: ${d.payee}, ${naira(d.amount)}${d.memo ? `, ${d.memo}` : ""}, first due ${String(d.firstDue).slice(0, 10)}, ${REPEATS[d.intervalMonths] ?? `every ${d.intervalMonths} months`}`, reason: "" };
    case "bill_cancelled":
      return { change: `Cancelled bill: ${look.bill(d.billId)}`, reason: "" };
    case "bills_imported":
      return { change: `Imported ${d.count} bills (${d.newPayees} new payees, not approved yet)`, reason: "" };
    case "agent_hired":
      return { change: `Hired the agent: key "${d.label}", valid until ${String(d.expiresAt).slice(0, 10)}`, reason: "" };
    case "agent_fired":
      return { change: "Fired an agent key", reason: d.why ?? "" };
    case "telegram_linked":
      return { change: "Linked a Telegram chat for alerts and countersigning", reason: "" };
    case "telegram_unlinked":
      return { change: "Unlinked the Telegram chat", reason: "" };
    default:
      return null;
  }
}

/** Names for ids in the audit log. */
export function lookups(payees: Payee[], bills: (Bill & { payee_name: string })[]) {
  const payeeById = new Map(payees.map((p) => [p.id, p]));
  const billById = new Map(bills.map((b) => [b.id, b]));
  return {
    bill: (id: unknown) => {
      const b = billById.get(String(id));
      return b ? `${b.payee_name}${b.memo ? `: ${b.memo}` : ""}` : "Bill";
    },
    payee: (id: unknown) => payeeById.get(String(id))?.display_name ?? "a payee",
  };
}

export function buildReport(r: ReportData): Sheet[] {
  CUR = r.company.currency;
  const { company: co } = r;
  const from = r.range.from?.getTime() ?? -Infinity;
  const to = r.range.to?.getTime() ?? Infinity;
  const inRange = (d: Date) => d.getTime() >= from && d.getTime() <= to;
  const payeeById = new Map(r.payees.map((p) => [p.id, p]));
  const billById = new Map(r.bills.map((b) => [b.id, b]));
  const look = lookups(r.payees, r.bills);

  // ---------------------------------------------------------- activity
  const entries = r.audit.filter((e) => inRange(e.at)).sort((a, b) => a.id - b.id);
  const activity: Cell[][] = [];
  for (const e of entries) {
    const row = describe(e, look);
    if (row) activity.push([activity.length + 1, e.at, row.what, row.type, row.amount, row.outcome, who(e.actor), row.rule, row.explanation, row.ref]);
  }

  // ------------------------------------------------------------ ledger
  const pays = r.payments.filter((p) => inRange(p.created_at)).sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
  const ledger: Cell[][] = pays.map((p) => {
    const payee = payeeById.get(p.payee_id);
    const status = { pending: "Sent, awaiting bank", success: "Settled", failed: "Failed, money back", reversed: "Reversed, money back" }[p.status];
    return [
      p.created_at,
      p.paid_by === "agent" ? "Bill payment (agent)" : "Bill payment (countersigned)",
      -N(p.amount),
      p.payee_name,
      payee ? (bankName(payee.bank_code) ?? payee.bank_code) : "",
      payee ? maskAccount(payee.account_number) : "",
      payee?.resolved_name ?? "",
      p.memo,
      `Payment ${p.period + 1}`,
      p.paid_by === "agent" ? "Agent, inside your limits" : "You (countersigned)",
      status,
      p.failure_reason ?? "",
      p.updated_at,
      p.reference,
    ];
  });

  // ---------------------------------------------------------- upcoming
  const upcoming: Cell[][] = r.due.map((it) => [
    it.dueAt,
    it.bill.memo || "Bill",
    it.payee.display_name,
    N(it.bill.amount),
    repeats(it.bill),
    it.bill.critical ? "Yes" : "No",
    it.openProposalId ? "Waiting for your countersignature" : it.decision.outcome === "pay" ? "Agent will pay" : it.decision.outcome === "needs_owner" ? "Needs you" : "Will not be paid",
    reasonText(it.decision.reason),
    it.decision.message,
    `Bill ${it.bill.id.slice(0, 8)}, payment ${it.period + 1}`,
  ]);

  // ---------------------------------------------------------- forecast
  const forecast: Cell[][] = (r.forecast?.days ?? []).map((d) => [
    new Date(`${d.date}T00:00:00Z`),
    N(d.out),
    N(d.balanceAfter),
    d.bills.length === 0 ? "" : d.balanceAfter < (r.forecast?.cashBuffer ?? 0) ? (d.balanceAfter < 0 ? "Short of money" : "Under the cash buffer") : "OK",
    d.bills.map((b) => `${b.payee} ${naira(b.amount)}${b.critical ? " (critical)" : ""}`).join("; "),
  ]);

  // ------------------------------------------------------------ payees
  const paidTo = new Map<string, { n: number; total: number; last: Date | null }>();
  for (const p of r.payments.filter((x) => x.status === "success" || x.status === "pending")) {
    const s = paidTo.get(p.payee_id) ?? { n: 0, total: 0, last: null };
    s.n++;
    s.total += p.amount;
    if (!s.last || p.created_at > s.last) s.last = p.created_at;
    paidTo.set(p.payee_id, s);
  }
  const NAME_CHECK = { match: "Matches", mismatch: "Does NOT match", acknowledged: "Different, accepted by you", unavailable: "Bank gave no name" };
  const STATUS = { allowed: "Approved", unknown: "Not approved yet", blocked: "Blocked" };
  const payees: Cell[][] = r.payees.map((p) => {
    const s = paidTo.get(p.id);
    return [p.display_name, bankName(p.bank_code) ?? p.bank_code, p.bank_code, maskAccount(p.account_number), p.resolved_name ?? "", NAME_CHECK[p.name_check], STATUS[p.status], s?.n ?? 0, N(s?.total ?? 0), s?.last ?? null, p.created_at];
  });

  // ------------------------------------------------------------- bills
  const bills: Cell[][] = r.bills.map((b) => [
    b.memo || "Bill", b.payee_name, N(b.amount), b.first_due, repeats(b), b.critical ? "Yes" : "No", b.active ? "Active" : "Cancelled", b.source, b.created_at, b.id,
  ]);

  // ------------------------------------------------------ rule changes
  const rules: Cell[][] = [];
  for (const e of entries) {
    const rc = ruleChange(e, look);
    if (rc) rules.push([e.at, rc.change, rc.reason, who(e.actor)]);
    if (e.action === "period_reopened") {
      const d = e.detail as Record<string, any>;
      rules.push([e.at, `Reopened ${look.bill(d.billId)} (payment ${Number(d.period) + 1})`, d.note ?? "", who(e.actor)]);
    }
  }

  // ---------------------------------------------------------- accounts
  const activeKey = r.keys.find((k) => !k.revoked_at && k.expires_at > r.generatedAt);
  const buffer = co.cash_buffer;
  const accounts: Cell[][] = [
    [
      r.provider === "demo" ? "Payout account (demo bank, not real money)" : `Payout account (${r.provider})`,
      r.balance === null ? null : N(r.balance),
      N(buffer),
      r.balance === null ? null : N(Math.max(0, r.balance - buffer)),
      "Holds the money. Countersign pays only listed bills from it, inside your rules.",
    ],
    [
      "Agent",
      null,
      null,
      null,
      activeKey
        ? `Key "${activeKey.label}" until ${day(activeKey.expires_at)}. May pay up to ${naira(co.per_payment_cap)} per payment and ${naira(co.daily_cap)} per 24 hours. Holds no money and no bank keys.`
        : "No active key: the agent is not paying anything.",
    ],
    [
      "Telegram",
      null,
      null,
      null,
      co.telegram_chat_id ? "Linked. Can countersign (with a second tap), reject, block a payee and pause. Cannot unpause or change a limit." : "Not linked.",
    ],
    ["Owner", null, null, null, `${co.owner_email ?? "Signed-in owner"}. Sets every rule, approves payees, countersigns.`],
  ];

  // ----------------------------------------------------------- summary
  const count = (type: string) => activity.filter((a) => a[3] === type).length;
  const out = (by: "agent" | "owner") => pays.filter((p) => p.paid_by === by && p.status !== "failed" && p.status !== "reversed");
  // Only the company's own currency is summed; bills in other currencies are never added in.
  const curOf = new Map(r.bills.map((b) => [b.id, (b as { currency?: string }).currency ?? CUR]));
  const sum = (ps: Payment[]) => N(ps.filter((p) => (curOf.get(p.bill_id) ?? CUR) === CUR).reduce((a, p) => a + p.amount, 0));
  const openNow = r.due.filter((d) => d.openProposalId).length;
  const next14 = r.forecast?.days.reduce((a, d) => a + d.out, 0) ?? 0;
  const summary: Cell[][] = [
    [`Countersign treasury report: ${co.name}`, ""],
    ["Period", periodLabel(r.range)],
    ["Generated", `${r.generatedAt.toISOString().replace("T", " ").slice(0, 16)} UTC`],
    ["Company ID", co.id],
    ["Owner", co.owner_email ?? "—"],
    ["Payouts", r.provider === "demo" ? "Demo bank (made-up accounts, no real money)" : r.provider],
    ["", ""],
    ["Balances (now)", ""],
    [`Cash in the payout account (${SYM()})`, r.balance === null ? "Could not be read" : N(r.balance)],
    [`Cash buffer (${SYM()})`, N(buffer)],
    [`Above the buffer (${SYM()})`, r.balance === null ? "—" : N(Math.max(0, r.balance - buffer))],
    ["", ""],
    ["Activity in the period", ""],
    ["Bills paid by the agent alone", out("agent").length],
    [`Paid by the agent (${SYM()})`, sum(out("agent"))],
    ["Bills you countersigned and paid", out("owner").length],
    [`Countersigned and paid (${SYM()})`, sum(out("owner"))],
    [`Total paid out (${SYM()})`, sum([...out("agent"), ...out("owner")])],
    ["Sent to you to countersign", count("Sent to you")],
    ["Rejected by you", count("Rejected")],
    ["Refused by the rules", count("Refused")],
    ["Failed or reversed transfers", pays.filter((p) => p.status === "failed" || p.status === "reversed").length],
    ["Rule changes", rules.length],
    ["", ""],
    ["Rules (now)", ""],
    ["Payments", co.paused ? "Paused" : "Running"],
    [`Per-payment limit (${SYM()})`, N(co.per_payment_cap)],
    [`24-hour limit (${SYM()})`, N(co.daily_cap)],
    [`Agent spent, last 24 hours (${SYM()})`, N(r.spentLast24h)],
    [`Cash buffer (${SYM()})`, N(buffer)],
    ["Approved payees", r.payees.filter((p) => p.status === "allowed").length],
    ["Payees not approved yet", r.payees.filter((p) => p.status === "unknown").length],
    ["Blocked payees", r.payees.filter((p) => p.status === "blocked").length],
    ["Payees whose bank name does not match", r.payees.filter((p) => p.name_check === "mismatch").length],
    ["Listed bills", r.bills.filter((b) => b.active).length],
    ["Agent key", activeKey ? `Active until ${day(activeKey.expires_at)}` : "None: the agent is not paying"],
    ["Telegram", co.telegram_chat_id ? "Linked (countersign, reject, block, pause)" : "Not linked"],
    ["", ""],
    ["Next 14 days", ""],
    [`Bills due, including overdue (${SYM()})`, N(next14)],
    ["Waiting for your countersignature now", openNow],
    [`Balance after them (${SYM()})`, r.forecast ? N(r.forecast.days.at(-1)?.balanceAfter ?? r.forecast.balance) : "—"],
    ["First day under the cash buffer", r.forecast?.shortfall ? r.forecast.shortfall.date : "None"],
  ];
  if (r.provider === "demo") summary.push(["", ""], ["Note", "Demo data: the demo bank's accounts and names are made up, and no real money moved."]);

  return [
    { name: "Summary", keyValue: true, columns: [{ header: "", width: 42 }, { header: "", width: 56 }], rows: summary },
    {
      name: "Activity",
      columns: [
        { header: "#", width: 5 }, { header: "When (UTC)", width: 18, kind: "datetime" }, { header: "What happened", width: 46 }, { header: "Type", width: 18 },
        { header: `Amount (${SYM()})`, width: 14, kind: "money" }, { header: "Outcome", width: 22 }, { header: "Decided by", width: 16 },
        { header: "Rule checked", width: 30 }, { header: "Explanation", width: 60 }, { header: "Reference", width: 38 },
      ],
      rows: activity,
    },
    {
      name: "Ledger",
      columns: [
        { header: "When (UTC)", width: 18, kind: "datetime" }, { header: "Movement", width: 28 }, { header: `Amount (${SYM()})`, width: 14, kind: "money" },
        { header: "Payee", width: 26 }, { header: "Bank", width: 18 }, { header: "Account", width: 13 }, { header: "Bank's name on account", width: 26 },
        { header: "Bill", width: 30 }, { header: "Period", width: 11 }, { header: "By", width: 26 }, { header: "Status", width: 20 },
        { header: "Failure reason", width: 30 }, { header: "Last update (UTC)", width: 18, kind: "datetime" }, { header: "Bank reference", width: 38 },
      ],
      rows: ledger,
    },
    {
      name: "Upcoming",
      columns: [
        { header: "Due", width: 12, kind: "date" }, { header: "Bill", width: 30 }, { header: "Payee", width: 26 }, { header: `Amount (${SYM()})`, width: 14, kind: "money" },
        { header: "Repeats", width: 16 }, { header: "Critical", width: 8 }, { header: "Status", width: 32 }, { header: "Rule checked", width: 30 },
        { header: "Explanation", width: 60 }, { header: "Reference (paid once)", width: 30 },
      ],
      rows: upcoming,
    },
    {
      name: "Forecast",
      columns: [
        { header: "Day", width: 12, kind: "date" }, { header: `Out (${SYM()})`, width: 14, kind: "money" }, { header: `Balance after (${SYM()})`, width: 16, kind: "money" },
        { header: "Against the buffer", width: 22 }, { header: "Bills", width: 80 },
      ],
      rows: forecast,
    },
    {
      name: "Payees",
      columns: [
        { header: "Payee", width: 26 }, { header: "Bank", width: 18 }, { header: "Bank code", width: 10 }, { header: "Account", width: 13 },
        { header: "Bank's name on account", width: 26 }, { header: "Name check", width: 24 }, { header: "Status", width: 16 },
        { header: "Payments", width: 9 }, { header: `Paid in total (${SYM()})`, width: 16, kind: "money" }, { header: "Last paid (UTC)", width: 18, kind: "datetime" },
        { header: "Added (UTC)", width: 18, kind: "datetime" },
      ],
      rows: payees,
    },
    {
      name: "Bills",
      columns: [
        { header: "Bill", width: 30 }, { header: "Payee", width: 26 }, { header: `Amount (${SYM()})`, width: 14, kind: "money" }, { header: "First due", width: 12, kind: "date" },
        { header: "Repeats", width: 18 }, { header: "Critical", width: 8 }, { header: "Status", width: 11 }, { header: "Source", width: 10 },
        { header: "Listed (UTC)", width: 18, kind: "datetime" }, { header: "Bill ID", width: 38 },
      ],
      rows: bills,
    },
    {
      name: "Rule changes",
      columns: [{ header: "When (UTC)", width: 18, kind: "datetime" }, { header: "Change", width: 80 }, { header: "Your reason", width: 40 }, { header: "By", width: 16 }],
      rows: rules,
    },
    {
      name: "Accounts",
      columns: [
        { header: "Account", width: 40 }, { header: `Balance (${SYM()})`, width: 16, kind: "money" }, { header: `Cash buffer (${SYM()})`, width: 16, kind: "money" },
        { header: `Above buffer (${SYM()})`, width: 16, kind: "money" }, { header: "Note", width: 90 },
      ],
      rows: accounts,
    },
  ];
}

/** Text a spreadsheet would run as a formula. Payee names and memos come from invoices. */
export const looksLikeFormula = (v: unknown) => typeof v === "string" && /^[=+\-@\t\r]/.test(v);

const GREEN = "FF14532D";
const moneyFmt = (sym: string) => `"${sym}"#,##0.00;[Red]-"${sym}"#,##0.00`;

export async function toXlsx(sheets: Sheet[], meta: { title: string; created: Date; symbol?: string }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Countersign";
  wb.title = meta.title;
  wb.created = meta.created;
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name, {
      views: [{ state: "frozen", ySplit: s.keyValue ? 0 : 1 }],
      // Prints one page wide; wide sheets in landscape.
      pageSetup: { orientation: s.keyValue ? "portrait" : "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
    });
    if (!s.keyValue) ws.pageSetup.printTitlesRow = "1:1";
    ws.columns = s.columns.map((c) => ({ header: s.keyValue ? undefined : c.header, width: c.width }));
    if (!s.keyValue) {
      const head = ws.getRow(1);
      head.font = { bold: true, color: { argb: "FFFFFFFF" } };
      head.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
      head.height = 20;
      head.alignment = { vertical: "middle" };
      if (s.rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: s.columns.length } };
    }
    for (const row of s.rows) {
      const added = ws.addRow(row);
      added.eachCell((cell) => {
        // A string is never a formula in ExcelJS, but keep it text even when the file is re-saved as CSV.
        if (looksLikeFormula(cell.value)) cell.value = `'${cell.value as string}`;
      });
    }
    s.columns.forEach((c, i) => {
      const col = ws.getColumn(i + 1);
      if (c.kind === "money") col.numFmt = moneyFmt(meta.symbol ?? "₦");
      if (c.kind === "date") col.numFmt = "yyyy-mm-dd";
      if (c.kind === "datetime") col.numFmt = "yyyy-mm-dd hh:mm";
    });
    if (s.keyValue) {
      ws.getCell("A1").font = { bold: true, size: 14, color: { argb: GREEN } };
      ws.getColumn(2).alignment = { horizontal: "right" };
      s.rows.forEach((r, k) => {
        const label = String(r[0]);
        if (SECTIONS.includes(label)) {
          const row = ws.getRow(k + 1);
          row.font = { bold: true, color: { argb: "FFFFFFFF" } };
          for (const col of ["A", "B"]) ws.getCell(`${col}${k + 1}`).fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
        }
        if (typeof r[1] === "number" && label.includes(`(${meta.symbol ?? "₦"})`)) ws.getCell(`B${k + 1}`).numFmt = moneyFmt(meta.symbol ?? "₦");
        if (label === "Note") {
          ws.getCell(`B${k + 1}`).alignment = { wrapText: true, horizontal: "left", vertical: "top" };
          ws.getRow(k + 1).height = 30;
        }
      });
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
