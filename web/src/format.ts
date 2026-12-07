// Naira, dates and times, the way the screens show them.

/** ₦ with thousands separators; kobo shown only when there are any. */
export function naira(kobo: number, opts: { sign?: boolean; symbol?: boolean } = {}): string {
  const n = kobo / 100;
  const s = Math.abs(n).toLocaleString("en-NG", { minimumFractionDigits: kobo % 100 ? 2 : 0, maximumFractionDigits: 2 });
  const sign = n < 0 ? "−" : opts.sign && n > 0 ? "+" : "";
  return `${sign}${opts.symbol === false ? "" : "₦"}${s}`;
}

/** Big figures: always two decimals, like a bank statement. */
export function amount(kobo: number): string {
  return (kobo / 100).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Short naira for chart axes: ₦2.4M, ₦850k. */
export function compact(kobo: number): string {
  const n = kobo / 100;
  if (Math.abs(n) >= 1e6) return `₦${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}M`;
  if (Math.abs(n) >= 1e3) return `₦${Math.round(n / 1e3)}k`;
  return `₦${Math.round(n)}`;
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

/** kobo from a naira text field ("45,000.50" → 4500050). */
export const toKobo = (text: string) => Math.round(Number(text.replace(/[₦,\s]/g, "")) * 100);
