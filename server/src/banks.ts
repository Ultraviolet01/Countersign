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
export function bankCodeFor(name: string | null | undefined): string | null {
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

export const bankName = (code: string) => NIGERIAN_BANKS.find((b) => b.code === code)?.name ?? null;
