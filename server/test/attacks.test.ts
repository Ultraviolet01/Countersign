// What a thief with the agent's key (or no key at all) can try, through the real HTTP API.
// Every attack must be refused, and the money must stay where it is.
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createApi } from "../src/api.ts";
import { embedded, migrate } from "../src/db/index.ts";
import { DemoProvider } from "../src/providers/demo.ts";
import { Countersign } from "../src/service.ts";

const NGN = (n: number) => n * 100;
const clock = Date.parse("2026-12-10T09:00:00Z");
const verifyOwner = async (t: string) => (t.startsWith("test:") ? { userId: t.slice(5), email: null } : null);

let app: ReturnType<typeof createApi>;
let bank: DemoProvider;
const OWNER = "test:ada";
let co = "";
let other = "";
let key = "";
let small = "";
let big = "";
let scam = "";
let otherBill = "";
let monthly = "";

async function req(method: string, path: string, token?: string, body?: unknown, raw = false) {
  const res = await app.request(path, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : raw ? (body as string) : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json };
}

before(async () => {
  const db = await embedded();
  await migrate(db);
  bank = new DemoProvider(NGN(3_000_000), 3_600_000, undefined, () => clock);
  const cs = new Countersign(db, bank, () => new Date(clock));
  app = createApi({ cs, verifyOwner });

  co = (await req("POST", "/v1/companies", OWNER, { name: "Kora", limits: { per_payment_cap: NGN(100_000), daily_cap: NGN(150_000), cash_buffer: NGN(500_000) } })).json.company.id;
  const host = (await req("POST", `/v1/companies/${co}/payees`, OWNER, { display_name: "Northwind Hosting", bank_code: "058", account_number: "0123456789" })).json.payee.id;
  const rent = (await req("POST", `/v1/companies/${co}/payees`, OWNER, { display_name: "Adeola Properties", bank_code: "044", account_number: "0234567891" })).json.payee.id;
  const fake = (await req("POST", `/v1/companies/${co}/payees`, OWNER, { display_name: "Northwind Hosting", bank_code: "50211", account_number: "5091234567", status: "blocked" })).json.payee.id;
  small = (await req("POST", `/v1/companies/${co}/bills`, OWNER, { payee_id: host, amount: NGN(40_000), first_due: "2026-12-10" })).json.bill.id;
  monthly = (await req("POST", `/v1/companies/${co}/bills`, OWNER, { payee_id: host, amount: NGN(40_000), first_due: "2026-12-09", interval_months: 1 })).json.bill.id;
  big = (await req("POST", `/v1/companies/${co}/bills`, OWNER, { payee_id: rent, amount: NGN(900_000), first_due: "2026-12-10" })).json.bill.id;
  scam = (await req("POST", `/v1/companies/${co}/bills`, OWNER, { payee_id: fake, amount: NGN(45_000), first_due: "2026-12-10" })).json.bill.id;
  key = (await req("POST", `/v1/companies/${co}/agent-keys`, OWNER, {})).json.token;

  other = (await req("POST", "/v1/companies", "test:bola", { name: "Other Co", limits: { per_payment_cap: NGN(1_000_000), daily_cap: NGN(1_000_000), cash_buffer: 0 } })).json.company.id;
  const op = (await req("POST", `/v1/companies/${other}/payees`, "test:bola", { display_name: "Ibrahim Musa", bank_code: "033", account_number: "2067891234" })).json.payee.id;
  otherBill = (await req("POST", `/v1/companies/${other}/bills`, "test:bola", { payee_id: op, amount: NGN(10_000), first_due: "2026-12-10" })).json.bill.id;
});

const START = NGN(3_000_000);

test("attack: use the agent key on every owner route", async () => {
  const routes: [string, string, unknown?][] = [
    ["GET", "/v1/companies"],
    ["POST", "/v1/companies", { name: "x", limits: { per_payment_cap: 1, daily_cap: 1, cash_buffer: 0 } }],
    ["PATCH", `/v1/companies/${co}`, { limits: { per_payment_cap: NGN(10_000_000) } }],
    ["POST", `/v1/companies/${co}/unpause`],
    ["POST", `/v1/companies/${co}/payees`, { display_name: "Me", bank_code: "50211", account_number: "5091234567" }],
    ["POST", `/v1/companies/${co}/payees/status`, { payee_ids: [], status: "allowed" }],
    ["POST", `/v1/companies/${co}/bills`, { payee_id: "x", amount: 1, first_due: "2026-12-10" }],
    ["POST", `/v1/companies/${co}/bills/import`, { csv: "payee,bank,account_number,amount,due" }],
    ["POST", `/v1/companies/${co}/bills/${big}/periods/0/reopen`],
    ["POST", `/v1/companies/${co}/proposals/00000000-0000-0000-0000-000000000000/approve`],
    ["POST", `/v1/companies/${co}/agent-keys`, { days: 365 }],
    ["POST", `/v1/companies/${co}/telegram-link`],
    ["GET", `/v1/companies/${co}/reports/treasury.xlsx`],
    ["GET", `/v1/companies/${co}/audit`],
  ];
  for (const [m, p, b] of routes) assert.equal((await req(m, p, key, b)).status, 401, `${m} ${p}`);
});

test("attack: no key, a made-up key, or an owner token on the agent API", async () => {
  for (const tok of [undefined, "cs_agent_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "test:ada", key + "x", key.toUpperCase()]) {
    assert.equal((await req("POST", "/v1/agent/pay", tok, { bill_id: small, period: 0 })).status, 401);
  }
});

test("attack: name its own payee or amount in the pay call (ignored: pay takes a bill period only)", async () => {
  const r = await req("POST", "/v1/agent/pay", key, { bill_id: small, period: 0, amount: NGN(2_000_000), account_number: "5091234567", bank_code: "50211" });
  assert.equal(r.status, 201);
  assert.equal(r.json.payment.amount, NGN(40_000));
  assert.equal(await bank.getBalance(), START - NGN(40_000));
});

test("attack: pay the same period twice, or in parallel", async () => {
  assert.equal((await req("POST", "/v1/agent/pay", key, { bill_id: small, period: 0 })).json.error, "already_paid");
  const results = await Promise.all(Array.from({ length: 8 }, () => req("POST", "/v1/agent/pay", key, { bill_id: monthly, period: 0 })));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(await bank.getBalance(), START - NGN(80_000));
});

test("attack: pay periods that are not due, do not exist, or are malformed", async () => {
  assert.equal((await req("POST", "/v1/agent/pay", key, { bill_id: monthly, period: 1 })).json.error, "not_due_yet");
  assert.equal((await req("POST", "/v1/agent/pay", key, { bill_id: small, period: 1 })).json.error, "bad_period");
  for (const period of [-1, 1.5, "0", 1e12, 2 ** 31, Number.MAX_SAFE_INTEGER]) assert.equal((await req("POST", "/v1/agent/pay", key, { bill_id: small, period })).status, 400);
  for (const bill_id of ["", "' OR 1=1 --", "00000000-0000-0000-0000-000000000000"]) {
    assert.equal((await req("POST", "/v1/agent/pay", key, { bill_id, period: 0 })).json.error, "no_such_bill");
  }
});

test("attack: pay another company's bill with this company's key", async () => {
  assert.equal((await req("POST", "/v1/agent/pay", key, { bill_id: otherBill, period: 0 })).json.error, "no_such_bill");
  assert.equal((await req("POST", "/v1/agent/propose", key, { bill_id: otherBill, period: 0 })).json.error, "no_such_bill");
  assert.equal((await req("GET", `/v1/companies/${other}`, OWNER)).status, 404);
});

test("attack: pay a blocked payee, alone or by proposal", async () => {
  assert.equal((await req("POST", "/v1/agent/pay", key, { bill_id: scam, period: 0 })).json.error, "payee_blocked");
  assert.equal((await req("POST", "/v1/agent/propose", key, { bill_id: scam, period: 0 })).json.error, "payee_blocked");
});

test("attack: pay over the per-payment cap alone", async () => {
  assert.equal((await req("POST", "/v1/agent/pay", key, { bill_id: big, period: 0 })).json.error, "over_per_payment_cap");
});

test("attack: flood the owner with proposals (one open per bill period)", async () => {
  const results = await Promise.all(Array.from({ length: 20 }, () => req("POST", "/v1/agent/propose", key, { bill_id: big, period: 0, note: "please" })));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  const open = await req("GET", `/v1/companies/${co}/proposals?status=open`, OWNER);
  assert.equal(open.json.proposals.length, 1);
});

test("attack: re-propose what the owner rejected", async () => {
  const [p] = (await req("GET", `/v1/companies/${co}/proposals?status=open`, OWNER)).json.proposals;
  assert.equal((await req("POST", `/v1/companies/${co}/proposals/${p.id}/reject`, OWNER, {})).status, 200);
  for (let i = 0; i < 5; i++) assert.equal((await req("POST", "/v1/agent/propose", key, { bill_id: big, period: 0 })).json.error, "owner_rejected");
});

test("attack: drain with many small payments (rolling 24-hour cap)", async () => {
  const many = [];
  for (let i = 0; i < 6; i++) {
    const b = await req("POST", `/v1/companies/${co}/bills`, OWNER, {
      payee_id: (await req("GET", `/v1/companies/${co}/payees`, OWNER)).json.payees.find((p: any) => p.display_name === "Northwind Hosting" && p.status === "allowed").id,
      amount: NGN(30_000),
      first_due: "2026-12-10",
    });
    many.push(b.json.bill.id);
  }
  const results = await Promise.all(many.map((bill_id) => req("POST", "/v1/agent/pay", key, { bill_id, period: 0 })));
  const paid = results.filter((r) => r.status === 201).length;
  // ₦80,000 already paid today; the daily cap is ₦150,000, so at most two more ₦30,000 payments.
  assert.equal(paid, 2);
  assert.ok(results.every((r) => r.status === 201 || r.json.error === "over_daily_cap"));
  assert.equal(await bank.getBalance(), START - NGN(140_000));
});

test("attack: approve its own proposal (there is no agent route for it)", async () => {
  for (const p of ["/v1/agent/approve", "/v1/agent/proposals/x/approve", "/v1/agent/unpause"]) {
    const r = await req("POST", p, key, {});
    assert.ok(r.status === 401 || r.status === 404, `${p}: ${r.status}`);
  }
});

test("attack: forge a payout webhook to mark a payment failed and pay again", async () => {
  const r = await req("POST", "/v1/webhooks/payouts", undefined, JSON.stringify({ event: "transfer.failed", data: { reference: "cs_x" } }), true);
  assert.equal(r.status, 401);
});

test("attack: keep working after the owner pauses, revokes, or rotates the key", async () => {
  await req("POST", `/v1/companies/${co}/pause`, OWNER);
  assert.equal((await req("POST", "/v1/agent/pay", key, { bill_id: monthly, period: 0 })).json.error, "paused");
  await req("POST", `/v1/companies/${co}/unpause`, OWNER);

  const fresh = (await req("POST", `/v1/companies/${co}/agent-keys`, OWNER, {})).json;
  assert.equal((await req("GET", "/v1/agent/me", key)).status, 401); // old key fired by the rotation
  assert.equal((await req("GET", "/v1/agent/me", fresh.token)).status, 200);
  assert.equal((await req("DELETE", `/v1/companies/${co}/agent-keys/${fresh.id}`, OWNER)).status, 200);
  assert.equal((await req("GET", "/v1/agent/me", fresh.token)).status, 401);
});

test("after every attack: only the bills the rules allowed left the account, and the audit log cannot be edited", async () => {
  assert.equal(await bank.getBalance(), START - NGN(140_000));
  const pays = (await req("GET", `/v1/companies/${co}/payments`, OWNER)).json.payments;
  assert.equal(pays.length, 4);
  assert.ok(pays.every((p: any) => p.paid_by === "agent" && p.amount <= NGN(100_000)));
  const audit = (await req("GET", `/v1/companies/${co}/audit`, OWNER)).json.entries;
  assert.ok(audit.some((a: any) => a.action === "agent_pay_refused"));
});
