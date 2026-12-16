// The currencies a company can run in. Same list as the server's.
export interface CurrencyInfo { code: string; name: string; symbol: string; country: string; locale: string }

export const CURRENCIES: CurrencyInfo[] = [
  { code: "NGN", name: "Nigerian naira", symbol: "₦", country: "Nigeria", locale: "en-NG" },
  { code: "GHS", name: "Ghanaian cedi", symbol: "GH₵", country: "Ghana", locale: "en-GH" },
  { code: "KES", name: "Kenyan shilling", symbol: "KSh", country: "Kenya", locale: "en-KE" },
  { code: "ZAR", name: "South African rand", symbol: "R", country: "South Africa", locale: "en-ZA" },
  { code: "USD", name: "US dollar", symbol: "$", country: "United States", locale: "en-US" },
  { code: "GBP", name: "British pound", symbol: "£", country: "United Kingdom", locale: "en-GB" },
  { code: "EUR", name: "Euro", symbol: "€", country: "Eurozone", locale: "en-IE" },
];
export const currencyInfo = (code: string): CurrencyInfo => CURRENCIES.find((c) => c.code === code) ?? CURRENCIES[0]!;
