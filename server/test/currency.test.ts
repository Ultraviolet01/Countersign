import assert from "node:assert/strict";
import { test } from "node:test";
import { embedded, migrate } from "../src/db/index.ts";
import { DemoProvider } from "../src/providers/demo.ts";
import { Countersign } from "../src/service.ts";
import { money } from "../src/currency.ts";
import { banksFor } from "../src/banks.ts";

const OWNER = "owner:user-1";
const MAJOR = (n: number) => n * 100;

async function setup() {
  const db = await embedded();
  await migrate(db);
  const clock = Date.parse("2026-12-10T09:00:00Z");
  const bank = new DemoProvider(MAJOR(2_000_000), 60_000, undefined, () => clock);
  const cs = new Countersign(db, bank, () => new Date(clock), async () => {});
  return { cs, bank };
}

test("money formats in each currency", () => {
  assert.equal(money(245_000_000, "NGN"), "₦2,450,000");
  assert.equal(money(4550, "USD"), "$45.50");
  assert.equal(money(1_250_000, "GHS"), "GH₵12,500");
  assert.equal(money(-9900, "EUR"), "−€99");
});

test("a company in cedis pays a cedi bill with cedi limits and a cedi balance", async () => {
  const { cs, bank } = await setup();
  const co = await cs.createCompany("user-1", null, "Accra Studio", { perPaymentCap: MAJOR(5_000), dailyCap: MAJOR(10_000), cashBuffer: MAJOR(1_000) }, "GHS");
  assert.equal(co.currency, "GHS");
  const payee = (await cs.addPayee(co.id, OWNER, { displayName: "Akosua Mensah Ventures", bankCode: "GCB", accountNumber: "1400123456" })).payee;
  assert.equal(payee.name_check, "match");
  const tok = await cs.createAgentToken(co.id, OWNER);
  const bill = await cs.addBill(co.id, OWNER, { payeeId: payee.id, amount: MAJOR(1_200), firstDue: new Date("2026-12-10T00:00:00Z"), memo: "Rent" });
  assert.equal(bill.currency, "GHS");
  const due = await cs.due(co.id, 1);
  assert.equal(due[0]!.decision.outcome, "pay");
  await cs.agentPay(co.id, tok.id, bill.id, 0, "ok");
  assert.equal(await bank.getBalance("GHS"), MAJOR(2_000_000 - 1_200));
  assert.equal(await bank.getBalance("NGN"), MAJOR(2_000_000)); // other currencies untouched
});

test("over a cedi limit, the reason is written in cedis", async () => {
  const { cs } = await setup();
  const co = await cs.createCompany("user-1", null, "Accra Studio", { perPaymentCap: MAJOR(5_000), dailyCap: MAJOR(10_000), cashBuffer: 0 }, "GHS");
  const p = (await cs.addPayee(co.id, OWNER, { displayName: "Kofi Asante", bankCode: "ECO", accountNumber: "1400234567" })).payee;
  await cs.addBill(co.id, OWNER, { payeeId: p.id, amount: MAJOR(8_000), firstDue: new Date("2026-12-10T00:00:00Z") });
  const d = (await cs.due(co.id, 1))[0]!.decision;
  assert.equal(d.reason, "over_per_payment_cap");
  assert.match(d.message, /GH₵8,000 is over the GH₵5,000/);
});

test("a naira company can pay a dollar bill, but only the owner countersigns it", async () => {
  const { cs, bank } = await setup();
  const co = await cs.createCompany("user-1", null, "Kora Design Studio", { perPaymentCap: MAJOR(500_000), dailyCap: MAJOR(800_000), cashBuffer: 0 });
  const p = (await cs.addPayee(co.id, OWNER, { displayName: "Northwind Hosting LLC", bankCode: "CHS", accountNumber: "8800789012", currency: "USD" })).payee;
  assert.equal(p.name_check, "match");
  const tok = await cs.createAgentToken(co.id, OWNER);
  const bill = await cs.addBill(co.id, OWNER, { payeeId: p.id, amount: 4_500_00, firstDue: new Date("2026-12-10T00:00:00Z"), currency: "USD", memo: "US hosting" });
  assert.equal(bill.currency, "USD");
  const it = (await cs.due(co.id, 1))[0]!;
  assert.equal(it.decision.outcome, "needs_owner");
  assert.equal(it.decision.reason, "foreign_currency");
  await assert.rejects(cs.agentPay(co.id, tok.id, bill.id, 0, "try"));
  const prop = await cs.agentPropose(co.id, tok.id, bill.id, 0, "in dollars");
  await cs.approve(co.id, OWNER, prop.id, "ok");
  assert.equal(await bank.getBalance("USD"), MAJOR(2_000_000) - 4_500_00); // paid from the dollar balance
  assert.equal(await bank.getBalance("NGN"), MAJOR(2_000_000));
  const f = await cs.forecast(co.id, 14);
  assert.equal(f.days.flatMap((d) => d.bills).length, 0); // the naira forecast leaves dollar bills out
});

test("account numbers follow the currency's format, and bank lists differ", async () => {
  const { cs } = await setup();
  const ng = await cs.createCompany("user-1", null, "Lagos Co", { perPaymentCap: 1, dailyCap: 1, cashBuffer: 0 });
  await assert.rejects(cs.addPayee(ng.id, OWNER, { displayName: "X", bankCode: "058", accountNumber: "12345" }), /10 digits/);
  const ke = await cs.createCompany("user-1", null, "Nairobi Co", { perPaymentCap: 1, dailyCap: 1, cashBuffer: 0 }, "KES");
  const r = await cs.addPayee(ke.id, OWNER, { displayName: "Wanjiku Kamau", bankCode: "EQT", accountNumber: "1100456789" });
  assert.equal(r.payee.name_check, "match");
  assert.ok(banksFor("KES").some((b) => b.code === "EQT"));
  assert.ok(!banksFor("KES").some((b) => b.code === "058"));
});
