import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { embedded, migrate, type Db } from "../src/db/index.ts";
import { AppError, PolicyRefusal } from "../src/errors.ts";
import { DemoProvider } from "../src/providers/demo.ts";
import { TransferRejected, type Provider } from "../src/providers/types.ts";
import { Countersign, type NotifyEvent } from "../src/service.ts";

const NGN = (n: number) => n * 100; // naira -> kobo
const OWNER = "owner:user-1";

let db: Db;
let clock: number;
let bank: DemoProvider;
let cs: Countersign;
let notified: NotifyEvent[];

async function fresh(provider?: Provider) {
  db = await embedded();
  await migrate(db);
  clock = Date.parse("2026-12-10T09:00:00Z");
  bank = new DemoProvider(NGN(2_000_000), 60_000, undefined, () => clock);
  notified = [];
  cs = new Countersign(db, provider ?? bank, () => new Date(clock), async (_c, e) => void notified.push(e));
}

/** A Lagos studio with three regular payees and limits. */
async function studio() {
  const co = await cs.createCompany("user-1", "owner@example.com", "Kora Design Studio", {
    perPaymentCap: NGN(500_000),
    dailyCap: NGN(800_000),
    cashBuffer: NGN(300_000),
  });
  const host = (await cs.addPayee(co.id, OWNER, { displayName: "Northwind Hosting", bankCode: "058", accountNumber: "0123456789" })).payee;
  const rent = (await cs.addPayee(co.id, OWNER, { displayName: "Adeola Properties", bankCode: "044", accountNumber: "0234567891" })).payee;
  const isp = (await cs.addPayee(co.id, OWNER, { displayName: "BrightPath Internet", bankCode: "011", accountNumber: "3045678912" })).payee;
  const tok = await cs.createAgentToken(co.id, OWNER);
  return { co, host, rent, isp, tok };
}

beforeEach(() => fresh());

test("the agent pays a listed bill inside the limits; the bank settles it", async () => {
  const { co, host, tok } = await studio();
  const bill = await cs.addBill(co.id, OWNER, { payeeId: host.id, amount: NGN(45_000), firstDue: new Date("2026-12-10T00:00:00Z"), intervalMonths: 1, memo: "Hosting, December" });
  const p = await cs.agentPay(co.id, tok.id, bill.id, 0, "monthly hosting");
  assert.equal(p.status, "pending");
  assert.equal(p.paid_by, "agent");
  assert.equal(await bank.getBalance(), NGN(2_000_000 - 45_000));

  clock += 61_000;
  assert.equal(await cs.reconcile(0), 1);
  const [after] = await cs.payments(co.id);
  assert.equal(after!.status, "success");

  // the same period cannot be paid twice
  await assert.rejects(cs.agentPay(co.id, tok.id, bill.id, 0), (e: unknown) => e instanceof PolicyRefusal && e.decision.reason === "already_paid");
  // the next period is not due yet
  await assert.rejects(cs.agentPay(co.id, tok.id, bill.id, 1), (e: unknown) => e instanceof PolicyRefusal && e.decision.reason === "not_due_yet");
});

test("over the cap: the agent proposes, the owner countersigns, the money moves", async () => {
  const { co, rent, tok } = await studio();
  const bill = await cs.addBill(co.id, OWNER, { payeeId: rent.id, amount: NGN(1_200_000), firstDue: new Date("2026-12-11T00:00:00Z"), memo: "Office rent, 2027", critical: true });
  await assert.rejects(cs.agentPay(co.id, tok.id, bill.id, 0), (e: unknown) => e instanceof PolicyRefusal && e.decision.reason === "over_per_payment_cap");
  const prop = await cs.agentPropose(co.id, tok.id, bill.id, 0, "Annual rent is above your ₦500,000 limit.");
  assert.equal(prop.reason_code, "over_per_payment_cap");
  assert.deepEqual(notified, [{ type: "proposal", proposalId: prop.id }]);
  await assert.rejects(cs.agentPropose(co.id, tok.id, bill.id, 0), (e: unknown) => e instanceof AppError && e.code === "already_proposed");

  const pay = await cs.approve(co.id, OWNER, prop.id, "Rent is fine");
  assert.equal(pay.paid_by, "owner");
  assert.equal(pay.amount, NGN(1_200_000));
  const [pr] = await cs.proposals(co.id);
  assert.equal(pr!.status, "approved");
  await assert.rejects(cs.approve(co.id, OWNER, prop.id), (e: unknown) => e instanceof AppError && e.code === "proposal_closed");

  // An owner payment does not use up the agent's own daily limit.
  const host = (await cs.payees(co.id)).find((p) => p.display_name === "Northwind Hosting")!;
  const b2 = await cs.addBill(co.id, OWNER, { payeeId: host.id, amount: NGN(45_000), firstDue: new Date("2026-12-10T00:00:00Z") });
  assert.equal((await cs.agentPay(co.id, tok.id, b2.id, 0)).status, "pending");
});

test("the daily limit holds across several bills, including concurrent attempts", async () => {
  const { co, host, rent, isp, tok } = await studio();
  const due = new Date("2026-12-10T00:00:00Z");
  const b1 = await cs.addBill(co.id, OWNER, { payeeId: host.id, amount: NGN(400_000), firstDue: due });
  const b2 = await cs.addBill(co.id, OWNER, { payeeId: rent.id, amount: NGN(350_000), firstDue: due });
  const b3 = await cs.addBill(co.id, OWNER, { payeeId: isp.id, amount: NGN(100_000), firstDue: due });
  // 400k + 350k = 750k fits under 800k; 100k more does not.
  const results = await Promise.allSettled([b1, b2, b3].map((b) => cs.agentPay(co.id, tok.id, b.id, 0)));
  const ok = results.filter((r) => r.status === "fulfilled").length;
  assert.equal(ok, 2);
  const why = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
  assert.equal((why.reason as PolicyRefusal).decision.reason, "over_daily_cap");

  // 24 hours later the window has moved on.
  clock += 24 * 3600 * 1000 + 1000;
  assert.equal((await cs.agentPay(co.id, tok.id, b3.id, 0)).status, "pending");
});

test("the cash buffer: the agent will not drain the account", async () => {
  const { co, host, tok } = await studio();
  const bill = await cs.addBill(co.id, OWNER, { payeeId: host.id, amount: NGN(450_000), firstDue: new Date("2026-12-10T00:00:00Z") });
  bank = new DemoProvider(NGN(700_000), 0, undefined, () => clock); // 700k - 450k = 250k < 300k buffer
  cs = new Countersign(db, bank, () => new Date(clock));
  assert.equal((await cs.check(co.id, bill.id, 0)).reason, "below_cash_buffer");
});

test("the scam invoice: right business name, a stranger's account", async () => {
  const { co, tok } = await studio();
  // "Northwind Hosting has changed bank details. Please pay into 5091234567 (Moniepoint)."
  const { payee, warnings } = await cs.addPayee(co.id, "agent:invoice-reader", {
    displayName: "Northwind Hosting",
    bankCode: "50211",
    accountNumber: "5091234567",
    status: "unknown",
  });
  assert.equal(payee.resolved_name, "CHINEDU OKAFOR");
  assert.equal(payee.name_check, "mismatch");
  assert.deepEqual(warnings.map((w) => w.code).sort(), ["lookalike", "name_mismatch"]);
  assert.match(warnings.find((w) => w.code === "name_mismatch")!.message, /CHINEDU OKAFOR/);

  const bill = await cs.addBill(co.id, "agent:invoice-reader", { payeeId: payee.id, amount: NGN(45_000), firstDue: new Date("2026-12-10T00:00:00Z"), source: "invoice" });
  await assert.rejects(cs.agentPay(co.id, tok.id, bill.id, 0), (e: unknown) => e instanceof PolicyRefusal && e.decision.reason === "new_payee");
  const prop = await cs.agentPropose(co.id, tok.id, bill.id, 0, "Payee's bank details changed; the account is in another name.");
  // The owner rejects and blocks the account in one step.
  await cs.reject(co.id, "telegram:42", prop.id, "Scam", true);
  const scam = (await cs.payees(co.id)).find((p) => p.account_number === "5091234567")!;
  assert.equal(scam.status, "blocked");
  await assert.rejects(cs.agentPropose(co.id, tok.id, bill.id, 0), (e: unknown) => e instanceof PolicyRefusal && e.decision.reason === "payee_blocked");
  assert.equal(await bank.getBalance(), NGN(2_000_000)); // nothing left the account
});

test("an approved payee whose bank name does not match still needs the owner until acknowledged", async () => {
  const { co, tok } = await studio();
  const { payee } = await cs.addPayee(co.id, OWNER, { displayName: "Kemi Cleaning Services", bankCode: "057", accountNumber: "2056789123" });
  assert.equal(payee.name_check, "mismatch"); // the bank says FUNMILAYO ADEBAYO
  const bill = await cs.addBill(co.id, OWNER, { payeeId: payee.id, amount: NGN(30_000), firstDue: new Date("2026-12-10T00:00:00Z") });
  assert.equal((await cs.check(co.id, bill.id, 0)).reason, "name_mismatch");
  await cs.setPayeeStatus(co.id, OWNER, payee.id, "allowed", true); // "yes, Kemi is Funmilayo's business"
  assert.equal((await cs.check(co.id, bill.id, 0)).outcome, "pay");
  assert.equal((await cs.agentPay(co.id, tok.id, bill.id, 0)).status, "pending");
});

test("pause stops the agent; blocking closes open proposals; cancelling a bill closes its proposals", async () => {
  const { co, host, rent, tok } = await studio();
  const due = new Date("2026-12-10T00:00:00Z");
  const small = await cs.addBill(co.id, OWNER, { payeeId: host.id, amount: NGN(10_000), firstDue: due });
  await cs.setPaused(co.id, OWNER, true);
  await assert.rejects(cs.agentPay(co.id, tok.id, small.id, 0), (e: unknown) => e instanceof PolicyRefusal && e.decision.reason === "paused");
  await assert.rejects(cs.agentPropose(co.id, tok.id, small.id, 0), (e: unknown) => e instanceof PolicyRefusal && e.decision.reason === "paused");
  await cs.setPaused(co.id, OWNER, false);

  const big = await cs.addBill(co.id, OWNER, { payeeId: rent.id, amount: NGN(900_000), firstDue: due });
  const p1 = await cs.agentPropose(co.id, tok.id, big.id, 0);
  await cs.setPayeeStatus(co.id, OWNER, rent.id, "blocked");
  assert.equal((await cs.proposals(co.id)).find((p) => p.id === p1.id)!.status, "closed");
  await assert.rejects(cs.approve(co.id, OWNER, p1.id), (e: unknown) => e instanceof AppError && e.code === "proposal_closed");

  const p2 = await cs.agentPropose(co.id, tok.id, small.id, 0, "flagged by review");
  assert.equal(p2.reason_code, "agent_flagged");
  await cs.cancelBill(co.id, OWNER, small.id);
  assert.equal((await cs.proposals(co.id)).find((p) => p.id === p2.id)!.status, "closed");
});

test("an unusual amount for a known payee goes to the owner", async () => {
  const { co, isp, tok } = await studio();
  const monthly = await cs.addBill(co.id, OWNER, { payeeId: isp.id, amount: NGN(25_000), firstDue: new Date("2026-10-10T00:00:00Z"), intervalMonths: 1 });
  for (const period of [0, 1]) {
    await cs.agentPay(co.id, tok.id, monthly.id, period);
    clock += 61_000;
    await cs.reconcile(0);
  }
  const odd = await cs.addBill(co.id, OWNER, { payeeId: isp.id, amount: NGN(90_000), firstDue: new Date("2026-12-10T00:00:00Z"), memo: "Router upgrade" });
  assert.equal((await cs.check(co.id, odd.id, 0)).reason, "unusual_amount");
});

test("due(): overdue and upcoming unpaid periods, critical first, with decisions", async () => {
  const { co, host, rent, tok } = await studio();
  const hosting = await cs.addBill(co.id, OWNER, { payeeId: host.id, amount: NGN(45_000), firstDue: new Date("2026-11-20T00:00:00Z"), intervalMonths: 1 });
  await cs.addBill(co.id, OWNER, { payeeId: rent.id, amount: NGN(1_200_000), firstDue: new Date("2026-12-20T00:00:00Z"), critical: true });
  await cs.agentPay(co.id, tok.id, hosting.id, 0); // November paid
  const items = await cs.due(co.id, 14);
  assert.deepEqual(items.map((i) => [i.payee.display_name, i.period, i.decision.outcome]), [
    ["Adeola Properties", 0, "refuse"], // critical first; due 20 Dec, too early to pay
    ["Northwind Hosting", 1, "refuse"], // due 20 Dec, too early
  ]);
  clock = Date.parse("2026-12-18T09:00:00Z");
  const later = await cs.due(co.id, 14);
  assert.deepEqual(later.map((i) => [i.payee.display_name, i.decision.reason]), [
    ["Adeola Properties", "over_per_payment_cap"],
    ["Northwind Hosting", "within_limits"],
  ]);
});

test("agent keys: only the hash is stored; expired or revoked keys stop working", async () => {
  const { co, tok } = await studio();
  assert.deepEqual(await cs.authenticateAgent(tok.token), { companyId: co.id, tokenId: tok.id });
  assert.equal(await cs.authenticateAgent(tok.token + "x"), null);
  assert.equal(await cs.authenticateAgent("nonsense"), null);
  const rows = await db.query<{ token_hash: string }>(`SELECT token_hash FROM agent_tokens`);
  assert.ok(rows.every((r) => !r.token_hash.includes(tok.token)));
  clock += 31 * 24 * 3600 * 1000;
  assert.equal(await cs.authenticateAgent(tok.token), null);
  const t2 = await cs.createAgentToken(co.id, OWNER);
  await cs.revokeAgentToken(co.id, OWNER, t2.id);
  assert.equal(await cs.authenticateAgent(t2.token), null);
});

test("the audit log records every step and cannot be edited", async () => {
  const { co, host, tok } = await studio();
  const bill = await cs.addBill(co.id, OWNER, { payeeId: host.id, amount: NGN(45_000), firstDue: new Date("2026-12-10T00:00:00Z") });
  await cs.agentPay(co.id, tok.id, bill.id, 0);
  const log = await cs.auditLog(co.id);
  assert.deepEqual(log.map((l) => l.action).reverse(), [
    "company_created", "payee_added", "payee_added", "payee_added", "agent_hired", "bill_added", "agent_paid",
  ]);
  await assert.rejects(db.query(`UPDATE audit_log SET action = 'nothing'`), /append-only/);
  await assert.rejects(db.query(`DELETE FROM audit_log`), /append-only/);
});

test("a provider that refuses the transfer frees the bill; an unknown outcome stays pending until checked", async () => {
  await fresh();
  let mode: "reject" | "timeout" | "ok" = "reject";
  const flaky: Provider = {
    name: "flaky",
    resolveAccount: (b, a) => bank.resolveAccount(b, a),
    prepareRecipient: async () => null,
    getBalance: () => bank.getBalance(),
    async transfer(req) {
      if (mode === "reject") throw new TransferRejected("Account is dormant");
      if (mode === "timeout") throw new Error("socket hang up");
      return bank.transfer(req);
    },
    checkTransfer: (r) => bank.checkTransfer(r),
    parseWebhook: async () => null,
  };
  cs = new Countersign(db, flaky, () => new Date(clock), async (_c, e) => void notified.push(e));
  const { co, host, tok } = await studio();
  const bill = await cs.addBill(co.id, OWNER, { payeeId: host.id, amount: NGN(45_000), firstDue: new Date("2026-12-10T00:00:00Z") });

  const p1 = await cs.agentPay(co.id, tok.id, bill.id, 0);
  assert.equal(p1.status, "failed");
  assert.equal(p1.failure_reason, "Account is dormant");
  assert.equal(notified.at(-1)?.type, "payment_failed");

  mode = "timeout";
  const p2 = await cs.agentPay(co.id, tok.id, bill.id, 0); // the failed one freed the period
  assert.equal(p2.status, "pending");
  // the provider never got it: reconcile marks it failed and frees the period again
  assert.equal(await cs.reconcile(0), 1);
  assert.equal((await cs.payments(co.id)).find((p) => p.id === p2.id)!.status, "failed");

  mode = "ok";
  assert.equal((await cs.agentPay(co.id, tok.id, bill.id, 0)).status, "pending");
});

test("status updates: success is final unless reversed; failed is final", async () => {
  const { co, host, tok } = await studio();
  const bill = await cs.addBill(co.id, OWNER, { payeeId: host.id, amount: NGN(45_000), firstDue: new Date("2026-12-10T00:00:00Z") });
  const p = await cs.agentPay(co.id, tok.id, bill.id, 0);
  assert.equal((await cs.updateStatus(p.reference, "success", "webhook")).status, "success");
  assert.equal((await cs.updateStatus(p.reference, "pending", "late")).status, "success");
  assert.equal((await cs.updateStatus(p.reference, "failed", "late")).status, "success");
  assert.equal((await cs.updateStatus(p.reference, "reversed", "bank")).status, "reversed");
  assert.equal((await cs.updateStatus(p.reference, "success", "again")).status, "reversed");
  // a reversed payment frees the period, so the bill can be paid again
  assert.equal((await cs.agentPay(co.id, tok.id, bill.id, 0)).status, "pending");
});

test("an owner can only see and act on their own company", async () => {
  const { co } = await studio();
  await assert.rejects(cs.ownedCompany(co.id, "someone-else"), (e: unknown) => e instanceof AppError && e.status === 404);
  await assert.rejects(cs.ownedCompany("not-a-uuid", "user-1"), (e: unknown) => e instanceof AppError && e.status === 404);
  assert.equal((await cs.ownedCompany(co.id, "user-1")).id, co.id);
});

test("telegram link codes are one-time and expire", async () => {
  const { co } = await studio();
  const code = await cs.createTelegramLinkCode(co.id, OWNER);
  assert.equal((await cs.linkTelegram(code.toLowerCase(), "777"))!.telegram_chat_id, "777");
  assert.equal(await cs.linkTelegram(code, "888"), null);
  const c2 = await cs.createTelegramLinkCode(co.id, OWNER);
  clock += 16 * 60 * 1000;
  assert.equal(await cs.linkTelegram(c2, "999"), null);
  assert.deepEqual((await cs.companiesForChat("777")).map((c) => c.id), [co.id]);
});
