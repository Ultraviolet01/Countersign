/**
 * Sets up the demo company through the public API, exactly as the app would:
 * a Lagos design studio with rent, salaries, hosting and internet bills, and
 * one fake "we changed our bank details" invoice. Uses the demo bank's
 * made-up accounts, so run the server with PAYOUT_PROVIDER=demo.
 *
 *   npm run seed:demo -- --api http://localhost:8787 --token dev:demo-owner
 */
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    api: { type: "string", default: process.env.COUNTERSIGN_API_URL ?? "http://localhost:8787" },
    token: { type: "string", default: process.env.COUNTERSIGN_OWNER_TOKEN ?? "dev:demo-owner" },
  },
});
const base = values.api!.replace(/\/$/, "");
const token = values.token!;

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as any;
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${json.message ?? ""}`);
  return json;
}

const NGN = (n: number) => Math.round(n * 100);
const day = (offset: number) => {
  const d = new Date();
  d.setUTCHours(8, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString();
};

const { company } = await call("POST", "/companies", {
  name: "Kora Design Studio (demo)",
  limits: { per_payment_cap: NGN(500_000), daily_cap: NGN(1_000_000), cash_buffer: NGN(500_000) },
});
const id = company.id;
const payee = async (display_name: string, bank_code: string, account_number: string, status = "allowed") => {
  const r = await call("POST", `/companies/${id}/payees`, { display_name, bank_code, account_number, status });
  for (const w of r.warnings) console.log(`  ⚠️  ${display_name}: ${w.message}`);
  return r.payee.id as string;
};

console.log("Payees");
const northwind = await payee("Northwind Hosting", "058", "0123456789");
const landlord = await payee("Adeola Properties", "044", "0234567891");
const isp = await payee("BrightPath Internet", "011", "3045678912");
const funmi = await payee("Funmilayo Adebayo", "057", "2056789123");
const ibrahim = await payee("Ibrahim Musa", "033", "2067891234");
// The scam: an invoice "from Northwind Hosting" with new bank details.
const scam = await payee("Northwind Hosting", "50211", "5091234567", "unknown");

console.log("Bills");
const bill = (payee_id: string, amount: number, first_due: string, memo: string, extra: Record<string, unknown> = {}) =>
  call("POST", `/companies/${id}/bills`, { payee_id, amount: NGN(amount), first_due, memo, ...extra });
await bill(northwind, 45_000, day(0), "Web hosting, monthly", { interval_months: 1 });
await bill(isp, 38_500, day(1), "Office internet, monthly", { interval_months: 1 });
await bill(funmi, 350_000, day(2), "Salary: Funmilayo (designer)", { interval_months: 1, critical: true });
await bill(ibrahim, 280_000, day(2), "Salary: Ibrahim (developer)", { interval_months: 1, critical: true });
await bill(landlord, 2_400_000, day(3), "Office rent, 2027 (Lekki)", { interval_months: 12, critical: true });
await bill(scam, 45_000, day(0), "URGENT: Northwind Hosting invoice NW-1043. Our bank details have changed.");

const key = await call("POST", `/companies/${id}/agent-keys`, { label: "demo agent", days: 30 });
const link = await call("POST", `/companies/${id}/telegram-link`);

console.log(`
Company:      ${company.name} (${id})
Agent key:    ${key.token}
Telegram:     send "/link ${link.code}" to your bot within 15 minutes

Run one round of the agent:
  COUNTERSIGN_API_URL=${base} COUNTERSIGN_AGENT_KEY=${key.token} npm run agent -- --once
`);
