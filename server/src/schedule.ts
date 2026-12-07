/** Bill schedules: one-off, or every N calendar months. */

export interface Schedule {
  firstDue: Date;
  intervalMonths: number; // 0 = one-off
  periods: number | null; // null = until cancelled
}

/** The agent may pay a bill this long before it is due. */
export const EARLY_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * Add calendar months in UTC, keeping the day of month where it exists and
 * clamping to the month's last day otherwise (31 Jan + 1 month = 28/29 Feb).
 * Always counted from the first due date, so 31 Jan, 28 Feb, 31 Mar...
 */
export function addMonths(d: Date, months: number): Date {
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const out = new Date(d);
  out.setUTCDate(1);
  out.setUTCFullYear(y, m, Math.min(d.getUTCDate(), lastDay));
  return out;
}

export function isValidPeriod(s: Schedule, period: number): boolean {
  if (!Number.isInteger(period) || period < 0) return false;
  if (s.intervalMonths === 0) return period === 0;
  return s.periods === null || period < s.periods;
}

export function dueAt(s: Schedule, period: number): Date {
  return s.intervalMonths === 0 ? new Date(s.firstDue) : addMonths(s.firstDue, s.intervalMonths * period);
}

/** Periods whose due date falls in [from, to], in order. */
export function periodsBetween(s: Schedule, from: Date, to: Date, max = 120): number[] {
  const out: number[] = [];
  for (let p = 0; out.length < max && isValidPeriod(s, p); p++) {
    const due = dueAt(s, p);
    if (due > to) break;
    if (due >= from) out.push(p);
    if (s.intervalMonths === 0) break;
  }
  return out;
}
