/**
 * Name checks for Nigerian bank accounts. The bank's name for an account
 * ("NORTHWIND HOSTING LIMITED") rarely matches an invoice letter for letter,
 * so we compare normalised words. The point is to catch the classic scam:
 * an invoice from "Northwind Hosting" asking you to pay an account that the
 * bank says belongs to "CHINEDU OKAFOR".
 */

const NOISE = new Set([
  "LTD", "LIMITED", "PLC", "NIG", "NIGERIA", "NG", "CO", "COMPANY", "INC", "LLC",
  "ENTERPRISE", "ENTERPRISES", "VENTURES", "VENTURE", "SERVICES", "SERVICE", "GLOBAL",
  "INTERNATIONAL", "INTL", "AND", "THE", "OF", "RC", "BN",
]);

export function nameWords(name: string): string[] {
  return name
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/[^A-Z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !NOISE.has(w));
}

/** Levenshtein distance, stopping early above `max`. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length]!;
}

const wordsMatch = (a: string, b: string) => a === b || (a.length >= 5 && b.length >= 5 && editDistance(a, b, 1) <= 1);

/**
 * Does the bank's account name plausibly belong to `expected`?
 * True when most of the shorter name's words appear in the longer one.
 */
export function namesMatch(expected: string, bankName: string): boolean {
  const a = nameWords(expected);
  const b = nameWords(bankName);
  if (a.length === 0 || b.length === 0) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const hits = short.filter((w) => long.some((v) => wordsMatch(w, v))).length;
  return hits / short.length >= 0.66;
}

/**
 * Two display names that a person would read as the same business,
 * such as "Northwind Hosting" and "NorthwInd Hosting Ltd" or "Northwlnd Hosting".
 */
export function looksAlike(a: string, b: string): boolean {
  const x = nameWords(a).join(" ");
  const y = nameWords(b).join(" ");
  if (!x || !y) return false;
  if (x === y) return true;
  const confusable = (s: string) => s.replace(/[1IL|]/g, "L").replace(/0/g, "O").replace(/5/g, "S").replace(/RN/g, "M").replace(/VV/g, "W");
  if (confusable(x) === confusable(y)) return true;
  return Math.max(x.length, y.length) >= 6 && editDistance(x, y, 2) <= 2;
}
