// Money in the company's currency, dates and times, the way the screens show them.

import { currencyInfo } from "./currency.ts";

/** The company on screen sets this, so every amount shows in its currency unless a currency is given. */
let base = "NGN";
export const setBaseCurrency = (code: string | undefined) => { base = code || "NGN"; };
export const baseCurrency = () => base;
export const symbol = (cur: string = base) => currencyInfo(cur).symbol;

/** Amount with the currency symbol and thousands separators; minor units shown only when there are any. */
export function naira(minor: number, opts: { sign?: boolean; symbol?: boolean; currency?: string } = {}): string {
  const c = currencyInfo(opts.currency ?? base);
  const n = minor / 100;
  const s = Math.abs(n).toLocaleString(c.locale, { minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 });
  const sign = n < 0 ? "−" : opts.sign && n > 0 ? "+" : "";
  return `${sign}${opts.symbol === false ? "" : c.symbol}${s}`;
}
export const money = naira;

/** Big figures: always two decimals, like a bank statement. */
export function amount(minor: number, cur: string = base): string {
  return (minor / 100).toLocaleString(currencyInfo(cur).locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Short amounts for chart axes: ₦2.4M, ₦850k. */
export function compact(minor: number, cur: string = base): string {
  const n = minor / 100;
  const sym = symbol(cur);
  if (Math.abs(n) >= 1e6) return `${sym}${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}M`;
  if (Math.abs(n) >= 1e3) return `${sym}${Math.round(n / 1e3)}k`;
  return `${sym}${Math.round(n)}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const shortDate = (iso: string | Date) => {
  const d = new Date(iso);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
};
export const dateTime = (iso: string | Date) => {
  const d = new Date(iso);
  return `${shortDate(d)}, ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
export const longToday = (d = new Date()) =>
  d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }).replace(/^(\w+) /, "$1, ");

export function ago(iso: string | Date | null, now = Date.now()): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/** "14 min", "1 h", "1 d" for list corners. */
export const age = (iso: string) => ago(iso).replace(" ago", "");

export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

export const REPEATS: Record<number, string> = { 0: "Once", 1: "Monthly", 3: "Quarterly", 6: "Every 6 months", 12: "Yearly" };

/** Minor units from an amount text field ("45,000.50" → 4500050). */
export const toKobo = (text: string) => Math.round(Number(text.replace(/[^0-9.\-]/g, "")) * 100);
