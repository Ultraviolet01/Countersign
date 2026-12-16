/** Currencies a company can run in. All have two decimals, so amounts are always stored in minor units (kobo, pesewas, cents). */
export interface CurrencyInfo {
  code: string;
  name: string;
  symbol: string;
  country: string;
  locale: string;
}

export const CURRENCIES: CurrencyInfo[] = [
  { code: "NGN", name: "Nigerian naira", symbol: "₦", country: "Nigeria", locale: "en-NG" },
  { code: "GHS", name: "Ghanaian cedi", symbol: "GH₵", country: "Ghana", locale: "en-GH" },
  { code: "KES", name: "Kenyan shilling", symbol: "KSh", country: "Kenya", locale: "en-KE" },
  { code: "ZAR", name: "South African rand", symbol: "R", country: "South Africa", locale: "en-ZA" },
  { code: "USD", name: "US dollar", symbol: "$", country: "United States", locale: "en-US" },
  { code: "GBP", name: "British pound", symbol: "£", country: "United Kingdom", locale: "en-GB" },
  { code: "EUR", name: "Euro", symbol: "€", country: "Eurozone", locale: "en-IE" },
];

export const DEFAULT_CURRENCY = "NGN";
export const currencyCodes = CURRENCIES.map((c) => c.code) as [string, ...string[]];
export const currencyInfo = (code: string): CurrencyInfo => CURRENCIES.find((c) => c.code === code) ?? CURRENCIES[0]!;

/** "₦2,400,000" or "$45.50": thousands separators, decimals only when there are any. */
export function money(minor: number, code: string = DEFAULT_CURRENCY): string {
  const c = currencyInfo(code);
  const n = minor / 100;
  const s = Math.abs(n).toLocaleString(c.locale, { minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 });
  return `${n < 0 ? "−" : ""}${c.symbol}${s}`;
}

/** Account numbers: 10 digits (NUBAN) in Nigeria; 6 to 20 letters or digits elsewhere. */
export const accountOk = (cur: string, v: string) => (cur === "NGN" ? /^\d{10}$/.test(v) : /^[A-Za-z0-9]{6,20}$/.test(v));
export const accountRule = (cur: string) => (cur === "NGN" ? "Account number must be 10 digits (NUBAN)" : "Account number must be 6 to 20 letters or digits");
export const bankCodeOk = (cur: string, v: string) => (cur === "NGN" ? /^\d{3,6}$/.test(v) : /^[A-Za-z0-9]{3,8}$/.test(v));
export const bankRule = (cur: string) => (cur === "NGN" ? "Bank code must be 3 to 6 digits" : "Bank code must be 3 to 8 letters or digits");
