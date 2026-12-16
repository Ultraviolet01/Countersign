import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { bankCodeFor } from "../src/banks.ts";
import { embedded, migrate } from "../src/db/index.ts";
import { toDraft } from "../src/invoices.ts";
import { DemoProvider } from "../src/providers/demo.ts";
import { FlutterwaveProvider } from "../src/providers/flutterwave.ts";
import { PaystackProvider } from "../src/providers/paystack.ts";
import { TransferRejected } from "../src/providers/types.ts";
import { Countersign } from "../src/service.ts";
import { CountersignBot, esc, type TelegramClient } from "../src/telegram/bot.ts";

test("bank names on invoices map to codes", () => {
  assert.equal(bankCodeFor("GTBank"), "058");
  assert.equal(bankCodeFor("Guaranty Trust Bank Plc"), "058");
  assert.equal(bankCodeFor("GTBank, Lekki branch"), "058");
  assert.equal(bankCodeFor("Kuda Microfinance Bank"), "50211");
  assert.equal(bankCodeFor("MONIEPOINT MFB"), "50515");
  assert.equal(bankCodeFor("United Bank for Africa"), "033");
  assert.equal(bankCodeFor("Zenith"), "057");
  assert.equal(bankCodeFor("Bank of Narnia"), null);
  assert.equal(bankCodeFor(null), null);
});

test("an invoice reading becomes a draft bill, with what still needs a human", () => {
  const d = toDraft({
    vendor_name: " Northwind Hosting ",
    invoice_number: "NW-1042",
    description: "Web hosting, December 2026",
    amount: 45000.5,
    currency: "NGN",
    due_date: "2026-12-15",
    bank_name: "GTBank",
    account_number: "0123-456-789",
    account_name: "Northwind Hosting Ltd",
    recurring: "monthly",
    warning_signs: [],
  });
  assert.equal(d.amount, 4_500_050);
  assert.equal(d.account_number, "0123456789");
  assert.equal(d.bank_code, "058");
  assert.equal(d.interval_months, 1);
  assert.equal(d.memo, "Web hosting, December 2026 (invoice NW-1042)");
  assert.deepEqual(d.needs_review, []);

  const bad = toDraft({
    vendor_name: "Acme", invoice_number: null, description: "Consulting", amount: 300, currency: "JPY", due_date: "next week",
    bank_name: "Bank of Narnia", account_number: "12345", account_name: null, recurring: "unclear", warning_signs: ["Says bank details changed"],
  });
  assert.equal(bad.amount, null);
  assert.deepEqual(bad.needs_review, ["amount (invoice is in JPY, which Countersign does not support yet)", "account_number", "bank", "due_date", "schedule"]);
  assert.deepEqual(bad.warning_signs, ["Says bank details changed"]);

  // A dollar invoice is read in dollars, against a dollar bank list.
  const usd = toDraft({
    vendor_name: "Northwind Hosting LLC", invoice_number: null, description: "Hosting", amount: 450.5, currency: "$", due_date: "2026-12-20",
    bank_name: "Chase", account_number: "8800789012", account_name: null, recurring: "monthly", warning_signs: [],
  }, "NGN");
  assert.equal(usd.currency, "USD");
  assert.equal(usd.amount, 45050);
  assert.equal(usd.bank_code, "CHS");
  assert.deepEqual(usd.needs_review, []);
});

test("Paystack: requests, statuses and refusals", async () => {
  const seen: { url: string; body: any }[] = [];
  const reply = (status: number, json: unknown) => new Response(JSON.stringify(json), { status });
  const fake: typeof fetch = async (url, init) => {
    seen.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
    const u = String(url);
    if (u.includes("/bank/resolve")) return reply(200, { status: true, data: { account_name: "NORTHWIND HOSTING LIMITED" } });
    if (u.endsWith("/transferrecipient")) return reply(200, { status: true, data: { recipient_code: "RCP_1" } });
    if (u.endsWith("/balance")) return reply(200, { status: true, data: [{ currency: "NGN", balance: 123400 }] });
    if (u.endsWith("/transfer")) return seen.at(-1)!.body.amount > 1e9 ? reply(400, { status: false, message: "Insufficient balance" }) : reply(200, { status: true, data: { status: "pending" } });
    if (u.includes("/transfer/verify/")) return reply(200, { status: true, data: { status: "success" } });
    return reply(404, { status: false });
  };
  const ps = new PaystackProvider("sk_test_x", "https://api.paystack.co", fake);
  assert.equal(await ps.resolveAccount("058", "0123456789"), "NORTHWIND HOSTING LIMITED");
  assert.match(seen[0]!.url, /account_number=0123456789&bank_code=058/);
  const payee = { displayName: "Northwind", bankCode: "058", accountNumber: "0123456789", resolvedName: "NORTHWIND HOSTING LIMITED", recipientRef: null };
  assert.equal(await ps.prepareRecipient(payee), "RCP_1");
  assert.equal(await ps.getBalance(), 123400);
  const t = await ps.transfer({ reference: "cs_abc", amount: 4_500_000, currency: "NGN", payee: { ...payee, recipientRef: "RCP_1" }, narration: "Hosting" });
  assert.equal(t.status, "pending");
  assert.deepEqual(seen.at(-1)!.body, { source: "balance", amount: 4_500_000, recipient: "RCP_1", reference: "cs_abc", reason: "Hosting", currency: "NGN" });
  await assert.rejects(ps.transfer({ reference: "cs_big", amount: 2e9, currency: "NGN", payee: { ...payee, recipientRef: "RCP_1" }, narration: "x" }), TransferRejected);
  assert.equal((await ps.checkTransfer("cs_abc"))!.status, "success");

  const body = JSON.stringify({ event: "transfer.reversed", data: { reference: "cs_abc" } });
  const sig = createHmac("sha512", "sk_test_x").update(body).digest("hex");
  assert.deepEqual(await ps.parseWebhook(body, new Headers({ "x-paystack-signature": sig })), { reference: "cs_abc", status: "reversed", providerStatus: "transfer.reversed" });
  assert.equal(await ps.parseWebhook(body, new Headers({ "x-paystack-signature": sig.replace(/^./, "0") })), null);
  const charge = JSON.stringify({ event: "charge.success", data: {} });
  assert.equal(await ps.parseWebhook(charge, new Headers({ "x-paystack-signature": createHmac("sha512", "sk_test_x").update(charge).digest("hex") })), null);
});

test("Flutterwave: naira not kobo, the test reference suffix, and the webhook hash", async () => {
  const seen: any[] = [];
  const fake: typeof fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    seen.push({ url: String(url), body });
    const u = String(url);
    if (u.endsWith("/transfers")) return new Response(JSON.stringify({ status: "success", data: { status: "NEW" } }));
    if (u.includes("/balances/NGN")) return new Response(JSON.stringify({ status: "success", data: { available_balance: 1500.25 } }));
    if (u.includes("/transfers?")) return new Response(JSON.stringify({ status: "success", data: [{ status: "SUCCESSFUL" }] }));
    if (u.endsWith("/accounts/resolve")) return new Response(JSON.stringify({ status: "success", data: { account_name: "IBRAHIM MUSA" } }));
    return new Response("{}", { status: 404 });
  };
  const fw = new FlutterwaveProvider("FLWSECK_TEST-x", "hash123", "_PMCKDU_1", "https://api.flutterwave.com/v3", fake);
  assert.equal(await fw.getBalance(), 150025);
  assert.equal(await fw.resolveAccount("044", "0690000031"), "IBRAHIM MUSA");
  const r = await fw.transfer({ reference: "cs_abc", amount: 4_500_050, currency: "NGN", payee: { displayName: "x", bankCode: "044", accountNumber: "0690000031", resolvedName: null, recipientRef: null }, narration: "Salary" });
  assert.equal(r.status, "pending");
  assert.equal(seen.at(-1).body.amount, 45000.5);
  assert.equal(seen.at(-1).body.reference, "cs_abc_PMCKDU_1");
  assert.equal((await fw.checkTransfer("cs_abc"))!.status, "success");
  assert.match(seen.at(-1).url, /reference=cs_abc_PMCKDU_1/);
  const hook = JSON.stringify({ event: "transfer.completed", data: { reference: "cs_abc_PMCKDU_1", status: "FAILED" } });
  assert.deepEqual(await fw.parseWebhook(hook, new Headers({ "verif-hash": "hash123" })), { reference: "cs_abc", status: "failed", providerStatus: "FAILED" });
  assert.equal(await fw.parseWebhook(hook, new Headers({ "verif-hash": "nope123" })), null);
});

test("the demo bank never pays the same reference twice", async () => {
  const bank = new DemoProvider(100_000, 0);
  const payee = { displayName: "x", bankCode: "058", accountNumber: "0123456789", resolvedName: null, recipientRef: null };
  await bank.transfer({ reference: "r1", amount: 60_000, currency: "NGN", payee, narration: "" });
  await bank.transfer({ reference: "r1", amount: 60_000, currency: "NGN", payee, narration: "" });
  assert.equal(await bank.getBalance(), 40_000);
  await assert.rejects(bank.transfer({ reference: "r2", amount: 60_000, currency: "NGN", payee, narration: "" }), TransferRejected);
});

test("Telegram: link, alert, countersign with a second tap, reject and block; strangers get nothing", async () => {
  const db = await embedded();
  await migrate(db);
  const clock = Date.parse("2026-12-10T09:00:00Z");
  const bank = new DemoProvider(500_000_000, 0, undefined, () => clock);
  const sent: { method: string; body: any }[] = [];
  const tg = {
    send: async (chat: string, text: string, rows?: unknown) => void sent.push({ method: "send", body: { chat, text, rows } }),
    edit: async (chat: string, id: number, text: string, rows?: unknown) => void sent.push({ method: "edit", body: { chat, id, text, rows } }),
    answer: async (id: string, text?: string) => void sent.push({ method: "answer", body: { id, text } }),
  } as unknown as TelegramClient;
  let bot!: CountersignBot;
  const cs = new Countersign(db, bank, () => new Date(clock), (c, e) => bot.notify(c, e));
  bot = new CountersignBot(cs, tg);

  const co = await cs.createCompany("u1", null, "Kora <Studio>", { perPaymentCap: 10_000_000, dailyCap: 10_000_000, cashBuffer: 0 });
  const { payee } = await cs.addPayee(co.id, "owner:u1", { displayName: "Adeola Properties", bankCode: "044", accountNumber: "0234567891" });
  const bill = await cs.addBill(co.id, "owner:u1", { payeeId: payee.id, amount: 120_000_000, firstDue: new Date("2026-12-11T00:00:00Z"), memo: "Rent <2027>" });
  const tok = await cs.createAgentToken(co.id, "owner:u1");

  const code = await cs.createTelegramLinkCode(co.id, "owner:u1");
  await bot.handle({ update_id: 1, message: { chat: { id: 42, type: "private" }, from: { id: 42 }, text: `/link ${code}` } });
  assert.match(sent.at(-1)!.body.text, /Linked to <b>Kora &lt;Studio&gt;<\/b>/);
  // the app's t.me/<bot>?start=CODE link arrives as "/start CODE" and links too; a bare /start just says hello
  const code2 = await cs.createTelegramLinkCode(co.id, "owner:u1");
  await bot.handle({ update_id: 2, message: { chat: { id: 42, type: "private" }, from: { id: 42 }, text: `/start ${code2}` } });
  assert.match(sent.at(-1)!.body.text, /Linked to/);
  await bot.handle({ update_id: 3, message: { chat: { id: 44, type: "private" }, from: { id: 44 }, text: "/start" } });
  assert.match(sent.at(-1)!.body.text, /send me the code/);

  const prop = await cs.agentPropose(co.id, tok.id, bill.id, 0, "Above your limit");
  const alert = sent.at(-1)!.body;
  assert.equal(alert.chat, "42");
  assert.match(alert.text, /Countersign needed/);
  assert.match(alert.text, /Rent &lt;2027&gt;/);
  assert.match(alert.text, /Over your per-payment limit/);
  assert.equal(alert.rows[0][0].callback_data, `ap:${prop.id}`);

  // a stranger's chat cannot press the buttons
  await bot.handle({ update_id: 2, callback_query: { id: "q0", from: { id: 99 }, data: `cf:${prop.id}`, message: { chat: { id: 99, type: "private" }, message_id: 7 } } });
  assert.equal(sent.at(-1)!.body.text, "That request is not available.");
  assert.equal((await cs.payments(co.id)).length, 0);

  // first tap asks again; second tap pays
  await bot.handle({ update_id: 3, callback_query: { id: "q1", from: { id: 42 }, data: `ap:${prop.id}`, message: { chat: { id: 42, type: "private" }, message_id: 7 } } });
  assert.match(sent.at(-1)!.body.text, /Pay Adeola Properties ₦1,200,000 now\?/);
  assert.equal((await cs.payments(co.id)).length, 0);
  await bot.handle({ update_id: 4, callback_query: { id: "q2", from: { id: 42 }, data: `cf:${prop.id}`, message: { chat: { id: 42, type: "private" }, message_id: 7 } } });
  assert.match(sent.at(-1)!.body.text, /Countersigned/);
  const [pm] = await cs.payments(co.id);
  assert.equal(pm!.paid_by, "owner");
  assert.ok((await cs.auditLog(co.id)).some((e) => e.actor === "telegram:42" && e.action === "countersigned"));

  // reject and block from the chat
  const { payee: scam } = await cs.addPayee(co.id, "owner:u1", { displayName: "Adeola Properties", bankCode: "50211", accountNumber: "5091234567", status: "unknown" });
  const b2 = await cs.addBill(co.id, "owner:u1", { payeeId: scam.id, amount: 5_000_000, firstDue: new Date("2026-12-10T00:00:00Z") });
  const p2 = await cs.agentPropose(co.id, tok.id, b2.id, 0, "New bank details");
  assert.match(sent.at(-1)!.body.text, /The bank says this account belongs to <b>CHINEDU OKAFOR<\/b>/);
  await bot.handle({ update_id: 5, callback_query: { id: "q3", from: { id: 42 }, data: `bk:${p2.id}`, message: { chat: { id: 42, type: "private" }, message_id: 8 } } });
  assert.match(sent.at(-1)!.body.text, /Rejected and payee blocked/);
  assert.equal((await cs.payees(co.id)).find((p) => p.id === scam.id)!.status, "blocked");

  // pressing an old button again changes nothing
  await bot.handle({ update_id: 6, callback_query: { id: "q4", from: { id: 42 }, data: `cf:${p2.id}`, message: { chat: { id: 42, type: "private" }, message_id: 8 } } });
  assert.equal((await cs.payments(co.id)).length, 1);

  await bot.handle({ update_id: 7, message: { chat: { id: 42, type: "private" }, from: { id: 42 }, text: "/pending" } });
  assert.equal(sent.at(-1)!.body.text, "Nothing is waiting for you. ✅");
  await bot.handle({ update_id: 8, message: { chat: { id: 77, type: "private" }, from: { id: 77 }, text: "/balance" } });
  assert.match(sent.at(-1)!.body.text, /\/link CODE/);
  assert.equal(esc("<b>&"), "&lt;b&gt;&amp;");
});
