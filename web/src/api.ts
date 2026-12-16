// The Countersign API, typed for the app. Amounts are always kobo.

export interface Company {
  id: string;
  name: string;
  owner_email: string | null;
  per_payment_cap: number;
  daily_cap: number;
  cash_buffer: number;
  currency: string;
  paused: boolean;
  telegram_chat_id: string | null;
  created_at: string;
}

export type NameCheck = "match" | "mismatch" | "acknowledged" | "unavailable";
export type PayeeStatus = "unknown" | "allowed" | "blocked";

export interface Payee {
  id: string;
  display_name: string;
  bank_code: string;
  account_number: string;
  account_number_masked: string;
  resolved_name: string | null;
  name_check: NameCheck;
  status: PayeeStatus;
  created_at: string;
}

export interface Bill {
  id: string;
  payee_id: string;
  payee_name: string;
  amount: number;
  currency: string;
  first_due: string;
  interval_months: number;
  periods: number | null;
  memo: string;
  critical: boolean;
  active: boolean;
  source: string;
  created_at: string;
}

export interface Decision {
  outcome: "pay" | "needs_owner" | "refuse";
  reason: string;
  message: string;
}

export interface DueItem {
  bill_id: string;
  period: number;
  due_at: string;
  amount: number;
  currency: string;
  memo: string;
  critical: boolean;
  source: string;
  payee: { id: string; name: string; bank_name_on_account: string | null; name_check: NameCheck; status: PayeeStatus; account: string };
  decision: Decision;
  open_proposal_id: string | null;
}

export interface Proposal {
  id: string;
  bill_id: string;
  period: number;
  reason_code: string;
  note: string;
  status: "open" | "approved" | "rejected" | "closed";
  decided_by: string | null;
  decision_note: string | null;
  created_at: string;
  decided_at: string | null;
  amount: number;
  currency: string;
  memo: string;
  critical: boolean;
  payee_id: string;
  payee_name: string;
  bank_code: string;
  account_masked: string;
  resolved_name: string | null;
  name_check: NameCheck;
}

export interface Payment {
  id: string;
  bill_id: string;
  period: number;
  amount: number;
  currency: string;
  paid_by: "agent" | "owner";
  status: "pending" | "success" | "failed" | "reversed";
  payee_name: string;
  memo: string;
  reference: string;
  failure_reason: string | null;
  created_at: string;
}

export interface ForecastDay {
  date: string;
  out: number;
  balance_after: number;
  bills: { bill_id: string; period: number; payee: string; memo: string; amount: number; critical: boolean; due_at: string }[];
}
export interface Forecast {
  balance: number;
  cash_buffer: number;
  days: ForecastDay[];
  shortfall: ForecastDay | null;
}

export interface Check {
  key: string;
  label: string;
  result: "pass" | "owner" | "refuse";
  detail: string;
}

export interface ActivityItem {
  id: number;
  at: string;
  action: string;
  type: string;
  what: string;
  amount: number | null; // major units of `currency`, negative when money left
  currency: string;
  outcome: string;
  decided_by: string;
  rule: string;
  explanation: string;
  reference: string;
  proposal_id: string | null;
}

export interface AgentKey {
  id: string;
  label: string;
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

export interface Bank {
  code: string;
  name: string;
}

export interface PayeeWarning {
  code: "name_mismatch" | "name_unavailable" | "lookalike";
  message: string;
}

export interface InvoiceDraft {
  vendor_name: string;
  invoice_number: string | null;
  memo: string;
  amount: number | null; // minor units of `currency`
  currency: string | null;
  due_date: string | null;
  bank_name: string | null;
  bank_code: string | null;
  account_number: string | null;
  account_name: string | null;
  interval_months: number;
  warning_signs: string[];
  needs_review: string[];
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") ?? "";

let token = "";
export const setToken = (t: string) => {
  token = t;
};

async function call<T>(method: string, path: string, body?: unknown, raw?: BodyInit): Promise<T> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(BASE + path, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    throw new ApiError(res.status, String(j.error ?? res.status), String(j.message ?? res.statusText), j);
  }
  return (await res.json()) as T;
}

/** Download a file the API returns (the Excel report). */
async function download(path: string, fallbackName: string) {
  const res = await fetch(BASE + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    throw new ApiError(res.status, String(j.error ?? res.status), String(j.message ?? res.statusText));
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const co = (id: string) => `/v1/companies/${id}`;

export const api = {
  health: () => call<{ ok: boolean; provider: string }>("GET", "/health"),
  banks: (currency = "NGN") => call<{ banks: Bank[] }>("GET", `/v1/banks?currency=${encodeURIComponent(currency)}`),
  companies: () => call<{ companies: Company[] }>("GET", "/v1/companies"),
  createCompany: (name: string, limits: { per_payment_cap: number; daily_cap: number; cash_buffer: number }, currency = "NGN") =>
    call<{ company: Company }>("POST", "/v1/companies", { name, limits, currency }),
  company: (id: string) => call<{ company: Company; balance: number | null; open_proposals: number }>("GET", co(id)),
  updateCompany: (id: string, patch: { name?: string; limits?: Partial<{ per_payment_cap: number; daily_cap: number; cash_buffer: number }>; reason?: string }) =>
    call<{ company: Company }>("PATCH", co(id), patch),
  pause: (id: string) => call<{ company: Company }>("POST", `${co(id)}/pause`),
  unpause: (id: string) => call<{ company: Company }>("POST", `${co(id)}/unpause`),

  payees: (id: string) => call<{ payees: Payee[] }>("GET", `${co(id)}/payees`),
  addPayee: (id: string, p: { display_name: string; bank_code: string; account_number: string; status?: PayeeStatus; acknowledge_name_mismatch?: boolean; currency?: string }) =>
    call<{ payee: Payee; warnings: PayeeWarning[] }>("POST", `${co(id)}/payees`, p),
  setPayee: (id: string, payeeId: string, status: PayeeStatus, acknowledgeNameMismatch = false) =>
    call<{ payee: Payee }>("PATCH", `${co(id)}/payees/${payeeId}`, { status, acknowledge_name_mismatch: acknowledgeNameMismatch }),

  bills: (id: string) => call<{ bills: Bill[] }>("GET", `${co(id)}/bills`),
  addBill: (id: string, b: { payee_id: string; amount: number; first_due: string; interval_months: number; periods: number | null; memo: string; critical: boolean; currency?: string }) =>
    call<{ bill: Bill }>("POST", `${co(id)}/bills`, b),
  cancelBill: (id: string, billId: string) => call<{ bill: Bill }>("DELETE", `${co(id)}/bills/${billId}`),
  importBills: (id: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return call<{ imported: number; results: { row: number; newPayee: boolean; warnings: PayeeWarning[] }[] }>("POST", `${co(id)}/bills/import`, undefined, form);
  },
  reopen: (id: string, billId: string, period: number) => call<unknown>("POST", `${co(id)}/bills/${billId}/periods/${period}/reopen`, {}),
  checks: (id: string, billId: string, period: number) => call<{ decision: Decision; checks: Check[] }>("GET", `${co(id)}/bills/${billId}/periods/${period}/checks`),

  due: (id: string, days = 14) => call<{ items: DueItem[] }>("GET", `${co(id)}/due?days=${days}`),
  forecast: (id: string, days = 14) => call<Forecast>("GET", `${co(id)}/forecast?days=${days}`),
  setup: (id: string) => call<{ steps: { key: string; label: string; done: boolean }[]; done: number; total: number }>("GET", `${co(id)}/setup`),

  proposals: (id: string, status?: Proposal["status"]) => call<{ proposals: Proposal[] }>("GET", `${co(id)}/proposals${status ? `?status=${status}` : ""}`),
  approve: (id: string, pid: string, note = "") => call<{ payment: Payment }>("POST", `${co(id)}/proposals/${pid}/approve`, { note }),
  reject: (id: string, pid: string, note = "", blockPayee = false) => call<{ proposal: Proposal }>("POST", `${co(id)}/proposals/${pid}/reject`, { note, block_payee: blockPayee }),

  payments: (id: string) => call<{ payments: Payment[] }>("GET", `${co(id)}/payments`),
  activity: (id: string, period = "30d") => call<{ items: ActivityItem[] }>("GET", `${co(id)}/activity?period=${period}`),

  agentKeys: (id: string) => call<{ keys: AgentKey[] }>("GET", `${co(id)}/agent-keys`),
  hireAgent: (id: string, label = "agent", days = 30, hosted = false) => call<{ id: string; token: string | null; hosted?: boolean; expires_at: string; note: string }>("POST", `${co(id)}/agent-keys`, { label, days, hosted }),
  fireAgent: (id: string, keyId: string) => call<{ ok: boolean }>("DELETE", `${co(id)}/agent-keys/${keyId}`),
  telegramUnlink: (id: string) => call<{ company: Company }>("DELETE", `${co(id)}/telegram`),
  telegramLink: (id: string) => call<{ code: string; expires_in_minutes: number; instructions: string }>("POST", `${co(id)}/telegram-link`),

  readInvoice: (id: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return call<{ draft: InvoiceDraft }>("POST", `${co(id)}/invoices/read`, undefined, form);
  },

  downloadReport: (id: string, period: string) => download(`${co(id)}/reports/treasury.xlsx?period=${period}`, "countersign-report.xlsx"),
  downloadTemplate: () => download("/v1/templates/bills.xlsx", "countersign-bills-template.xlsx"),
};
