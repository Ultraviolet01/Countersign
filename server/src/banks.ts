/**
 * Common Nigerian banks and their transfer codes (as Paystack and
 * Flutterwave use them). Used to turn a bank name read off an invoice into a
 * code. The provider's own bank list is the authority; this covers the usual
 * names so a draft bill can be filled in without a network call.
 */
export const NIGERIAN_BANKS: { code: string; name: string; aliases: string[] }[] = [
  { code: "044", name: "Access Bank", aliases: ["access", "access bank plc", "diamond", "diamond bank"] },
  { code: "023", name: "Citibank Nigeria", aliases: ["citibank", "citi"] },
  { code: "050", name: "Ecobank Nigeria", aliases: ["ecobank"] },
  { code: "070", name: "Fidelity Bank", aliases: ["fidelity"] },
  { code: "011", name: "First Bank of Nigeria", aliases: ["first bank", "firstbank", "fbn"] },
  { code: "214", name: "First City Monument Bank", aliases: ["fcmb", "first city monument"] },
  { code: "058", name: "Guaranty Trust Bank", aliases: ["gtbank", "gtb", "gt bank", "guaranty trust", "gtco"] },
  { code: "030", name: "Heritage Bank", aliases: ["heritage"] },
  { code: "301", name: "Jaiz Bank", aliases: ["jaiz"] },
  { code: "082", name: "Keystone Bank", aliases: ["keystone"] },
  { code: "50211", name: "Kuda Bank", aliases: ["kuda", "kuda microfinance"] },
  { code: "50515", name: "Moniepoint MFB", aliases: ["moniepoint", "moniepoint microfinance", "teamapt"] },
  { code: "999992", name: "OPay", aliases: ["opay", "paycom", "o pay"] },
  { code: "999991", name: "PalmPay", aliases: ["palmpay", "palm pay"] },
  { code: "076", name: "Polaris Bank", aliases: ["polaris", "skye bank"] },
  { code: "101", name: "Providus Bank", aliases: ["providus"] },
  { code: "221", name: "Stanbic IBTC Bank", aliases: ["stanbic", "stanbic ibtc", "ibtc"] },
  { code: "068", name: "Standard Chartered Bank", aliases: ["standard chartered", "stanchart"] },
  { code: "232", name: "Sterling Bank", aliases: ["sterling"] },
  { code: "100", name: "Suntrust Bank", aliases: ["suntrust"] },
  { code: "032", name: "Union Bank of Nigeria", aliases: ["union bank", "union"] },
  { code: "033", name: "United Bank for Africa", aliases: ["uba", "united bank for africa"] },
  { code: "215", name: "Unity Bank", aliases: ["unity"] },
  { code: "035", name: "Wema Bank", aliases: ["wema", "alat", "alat by wema"] },
  { code: "057", name: "Zenith Bank", aliases: ["zenith", "zenith bank plc"] },
  { code: "565", name: "Carbon", aliases: ["carbon", "one finance"] },
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\b(plc|limited|ltd|nigeria|nig|mfb|microfinance bank)\b/g, " ").replace(/\s+/g, " ").trim();

/** Bank code for a bank name as written on an invoice, or null if unsure. */
export function bankCodeFor(name: string | null | undefined, currency = "NGN"): string | null {
  const NIGERIAN_BANKS = banksFor(currency);
  if (!name) return null;
  const n = norm(name);
  if (!n) return null;
  for (const b of NIGERIAN_BANKS) {
    if (norm(b.name) === n || b.aliases.some((a) => norm(a) === n)) return b.code;
  }
  // "GTBank Lekki branch" -> GTBank
  for (const b of NIGERIAN_BANKS) {
    if ([b.name, ...b.aliases].some((a) => { const x = norm(a); return x.length >= 3 && new RegExp(`\\b${x}\\b`).test(n); })) return b.code;
  }
  return null;
}

export const bankName = (code: string, currency = "NGN") => banksFor(currency).find((b) => b.code === code)?.name ?? null;

type Bank = { code: string; name: string; aliases: string[] };
/** Banks per currency. NGN is the full list above; the others are the commonly used banks and match the demo bank's accounts. A live provider's own list is the authority. */
const OTHER_BANKS: Record<string, Bank[]> = {
  GHS: [
    { code: "GCB", name: "GCB Bank", aliases: ["gcb"] },
    { code: "ECO", name: "Ecobank Ghana", aliases: ["ecobank ghana"] },
    { code: "SCB", name: "Stanbic Bank Ghana", aliases: ["stanbic ghana"] },
    { code: "ABG", name: "Absa Bank Ghana", aliases: ["absa ghana"] },
    { code: "MTN", name: "MTN Mobile Money", aliases: ["mtn momo", "momo"] },
  ],
  KES: [
    { code: "KCB", name: "KCB Bank", aliases: ["kenya commercial bank"] },
    { code: "EQT", name: "Equity Bank", aliases: ["equity"] },
    { code: "COP", name: "Co-operative Bank of Kenya", aliases: ["coop bank", "co-op bank"] },
    { code: "NCB", name: "NCBA Bank", aliases: ["ncba"] },
    { code: "MPS", name: "M-Pesa", aliases: ["mpesa", "m pesa"] },
  ],
  ZAR: [
    { code: "ABS", name: "Absa Bank", aliases: ["absa"] },
    { code: "FNB", name: "First National Bank", aliases: ["fnb"] },
    { code: "NED", name: "Nedbank", aliases: ["nedbank"] },
    { code: "STD", name: "Standard Bank", aliases: ["standard bank sa"] },
    { code: "CAP", name: "Capitec Bank", aliases: ["capitec"] },
  ],
  USD: [
    { code: "CHS", name: "Chase", aliases: ["jpmorgan chase", "jp morgan"] },
    { code: "BOA", name: "Bank of America", aliases: ["bofa"] },
    { code: "WFB", name: "Wells Fargo", aliases: ["wells fargo"] },
    { code: "CIT", name: "Citibank", aliases: ["citi"] },
  ],
  GBP: [
    { code: "BAR", name: "Barclays", aliases: ["barclays bank"] },
    { code: "HSB", name: "HSBC UK", aliases: ["hsbc"] },
    { code: "LLO", name: "Lloyds Bank", aliases: ["lloyds"] },
    { code: "NWB", name: "NatWest", aliases: ["national westminster"] },
  ],
  EUR: [
    { code: "DEU", name: "Deutsche Bank", aliases: ["deutsche"] },
    { code: "BNP", name: "BNP Paribas", aliases: ["bnp"] },
    { code: "ING", name: "ING", aliases: ["ing bank"] },
    { code: "SAN", name: "Banco Santander", aliases: ["santander"] },
  ],
};

export const banksFor = (currency: string): Bank[] => (currency === "NGN" || !OTHER_BANKS[currency] ? NIGERIAN_BANKS : OTHER_BANKS[currency]!);
