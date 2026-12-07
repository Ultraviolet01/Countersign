/**
 * CSV in and out: bills from a spreadsheet, and payments and the audit log
 * back out for the accountant.
 */
import { bankCodeFor } from "./banks.ts";
import type { BillImportRow } from "./service.ts";

/** Parse CSV text (RFC 4180: quoted fields, doubled quotes, CRLF or LF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/**
 * One CSV cell. Text that a spreadsheet would run as a formula (=, +, -, @)
 * is prefixed with a quote, because payee names and memos come from invoices.
 */
export function cell(v: unknown): string {
  let s = v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

const REPEAT: Record<string, number> = { "": 0, none: 0, once: 0, "one-off": 0, monthly: 1, quarterly: 3, "half-yearly": 6, yearly: 12, annually: 12 };

/**
 * Bills from CSV with a header row. Columns (any order, case ignored):
 * payee, bank (code or name), account_number, amount (naira), due (YYYY-MM-DD),
 * repeat (none, monthly, quarterly, yearly, or months), periods, memo, critical (yes/no).
 * Returns the rows, or the problems found, by line number.
 */
export function billsFromCsv(text: string): { rows: BillImportRow[]; problems: string[] } {
  const [head, ...body] = parseCsv(text);
  if (!head) return { rows: [], problems: ["The file is empty"] };
  const cols = head.map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, "_"));
  const at = (names: string[]) => cols.findIndex((c) => names.includes(c));
  const idx = {
    payee: at(["payee", "payee_name", "vendor", "name"]),
    bank: at(["bank", "bank_code", "bank_name"]),
    account: at(["account_number", "account", "account_no", "nuban"]),
    amount: at(["amount", "amount_naira", "naira"]),
    due: at(["due", "first_due", "due_date"]),
    repeat: at(["repeat", "interval", "interval_months", "frequency"]),
    periods: at(["periods", "times"]),
    memo: at(["memo", "description", "note"]),
    critical: at(["critical"]),
  };
  const problems: string[] = [];
  for (const k of ["payee", "bank", "account", "amount", "due"] as const) {
    if (idx[k] < 0) problems.push(`Missing column: ${k}`);
  }
  if (problems.length) return { rows: [], problems };

  const rows: BillImportRow[] = [];
  body.forEach((r, i) => {
    const line = i + 2;
    const get = (j: number) => (j >= 0 ? (r[j] ?? "").trim() : "");
    const bankRaw = get(idx.bank);
    const bankCode = /^\d{3,6}$/.test(bankRaw) ? bankRaw : bankCodeFor(bankRaw);
    if (!bankCode) problems.push(`Line ${line}: unknown bank "${bankRaw}"`);
    if (!get(idx.payee)) problems.push(`Line ${line}: payee name is missing`);
    if (!/^\d{10}$/.test(get(idx.account))) problems.push(`Line ${line}: account number "${get(idx.account)}" must be 10 digits`);
    const naira = Number(get(idx.amount).replace(/[₦,\s]/g, ""));
    if (!Number.isFinite(naira) || naira <= 0) problems.push(`Line ${line}: amount "${get(idx.amount)}" is not a positive number`);
    const dueRaw = get(idx.due);
    const firstDue = /^\d{4}-\d{2}-\d{2}$/.test(dueRaw) ? new Date(`${dueRaw}T09:00:00Z`) : new Date(NaN);
    if (Number.isNaN(firstDue.getTime())) problems.push(`Line ${line}: due date "${dueRaw}" must be YYYY-MM-DD`);
    const repRaw = get(idx.repeat).toLowerCase();
    const intervalMonths = /^\d+$/.test(repRaw) ? Number(repRaw) : REPEAT[repRaw];
    if (intervalMonths === undefined) problems.push(`Line ${line}: repeat "${repRaw}" is not one of none, monthly, quarterly, half-yearly, yearly`);
    const periodsRaw = get(idx.periods);
    const periods = periodsRaw ? Number(periodsRaw) : null;
    if (periods !== null && !(Number.isInteger(periods) && periods > 0)) problems.push(`Line ${line}: periods must be a whole number`);
    rows.push({
      payeeName: get(idx.payee),
      bankCode: bankCode ?? "",
      accountNumber: get(idx.account),
      amount: Math.round(naira * 100),
      firstDue,
      intervalMonths: intervalMonths ?? 0,
      periods,
      memo: get(idx.memo).slice(0, 200),
      critical: /^(y|yes|true|1)$/i.test(get(idx.critical)),
    });
  });
  return { rows, problems };
}
