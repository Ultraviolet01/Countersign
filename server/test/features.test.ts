// Rejected periods, key rotation, the look-ahead, alerts, setup, spreadsheet import, the Excel report.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import ExcelJS from "exceljs";
import { billsFromCsv, billsFromTable, parseCsv, tableFromXlsx } from "../src/bill-import.ts";
import { buildReport, toXlsx } from "../src/report.ts";
import { embedded, migrate, type Db } from "../src/db/index.ts";
import { PolicyRefusal } from "../src/errors.ts";
import { DemoProvider } from "../src/providers/demo.ts";
import { Countersign, type NotifyEvent } from "../src/service.ts";
import { CountersignBot, type TelegramClient } from "../src/telegram/bot.ts";

const NGN = (n: number) => n * 100;
const OWNER = "owner:user-1";
const DAY = 24 * 3600 * 1000;

let db: Db;
let clock: number;
let bank: DemoProvider;
let cs: Countersign;
let notified: NotifyEvent[];
let failNotify = false;

beforeEach(async () => {
  db = await embedded();
  await migrate(db);
  clock = Date.parse("2026-12-10T09:00:00Z");
  bank = new DemoProvider(NGN(2_000_000), 60_000, undefined, () => clock);
  notified = [];
  failNotify = false;
  cs = new Countersign(db, bank, () => new Date(clock), async (_c, e) => {
    if (failNotify) throw new Error("telegram down");
    notified.push(e);
  });
});

async function studio() {
  const co = await cs.createCompany("user-1", null, "Kora Design Studio", { perPaymentCap: NGN(500_000), dailyCap: NGN(800_000), cashBuffer: NGN(300_000) });
  const host = (await cs.addPayee(co.id, OWNER, { displayName: "Northwind Hosting", bankCode: "058", accountNumber: "0123456789" })).payee;
  const rent = (await cs.addPayee(co.id, OWNER, { displayName: "Adeola Properties", bankCode: "044", accountNumber: "0234567891" })).payee;
  const tok = await cs.createAgentToken(co.id, OWNER);
  return { co, host, rent, tok };
}

test("a rejected bill period stays closed: the agent cannot re-propose it until the owner reopens it", async () => {
  const { co, rent, tok } = await studio();
  const bill = await cs.addBill(co.id, OWNER, { payeeId: rent.id, amount: NGN(900_000), firstDue: new Date("2026-12-10T00:00:00Z") });
  const p = await cs.agentPropose(co.id, tok.id, bill.id, 0, "over the cap");
  await cs.reject(co.id, OWNER, p.id, "not this month");

  // Next round: no new proposal, no new Telegram message.
  const before = notified.length;
  await assert.rejects(cs.agentPropose(co.id, tok.id, bill.id, 0), (e: unknown) => e instanceof PolicyRefusal && e.decision.reason === "owner_rejected");
  await assert.rejects(cs.agentPay(co.id, tok.id, bill.id, 0), (e: unknown) => e instanceof PolicyRefusal && e.decision.reason === "owner_rejected");
  assert.equal(notified.length, before);
  const item = (await cs.due(co.id)).find((i) => i.bill.id === bill.id)!;
  assert.equal(item.decision.reason, "owner_rejected");

  await cs.reopenPeriod(co.id, OWNER, bill.id, 0, "money came in");
  const again = await cs.agentPropose(co.id, tok.id, bill.id, 0);
  assert.equal(again.status, "open");
  await assert.rejects(cs.reopenPeriod(co.id, OWNER, bill.id, 0)); // nothing rejected now
  const actions = (await cs.auditLog(co.id)).map((a) => a.action);
  assert.ok(actions.includes("period_reopened"));
});

test("a bill more than 30 days overdue goes to the owner instead of being paid alone", async () => {
  const { co, host, tok } = await studio();
  const old = await cs.addBill(co.id, OWNER, { payeeId: host.id, amount: NGN(10_000), firstDue: new Date("2026-10-01T00:00:00Z") });
  assert.equal((await cs.check(co.id, old.id, 0)).reason, "long_overdue");
  await assert.rejects(cs.agentPay(co.id, tok.id, old.id, 0), (e: unknown) => e instanceof PolicyRefusal && e.decision.reason === "long_overdue");
  const p = await cs.agentPropose(co.id, tok.id, old.id, 0);
  assert.equal((await cs.approve(co.id, OWNER, p.id)).status, "pending"); // the owner can still pay it
});

test("hiring a new agent key fires the old one at once", async () => {
  const { co, tok } = await studio();
  const fresh = await cs.createAgentToken(co.id, OWNER, "agent v2");
  assert.equal(await cs.authenticateAgent(tok.token), null);
  assert.deepEqual(await cs.authenticateAgent(fresh.token), { companyId: co.id, tokenId: fresh.id });
  const keys = await cs.agentTokens(co.id);
  assert.equal(keys.filter((k: any) => !k.revoked_at).length, 1);
});

test("changing a limit records the old and new value and the reason", async () => {
  const { co } = await studio();
  await cs.updateCompany(co.id, OWNER, { limits: { perPaymentCap: NGN(700_000) }, reason: "rent went up" });
  const [entry] = await cs.auditLog(co.id, 1);
  assert.equal(entry!.action, "company_updated");
  assert.deepEqual(entry!.detail, { changes: { per_payment_cap: { from: NGN(500_000), to: NGN(700_000) } }, reason: "rent went up" });
});

test("forecast: what leaves each day, and the first day under the cash buffer", async () => {
  const { co, host, rent } = await studio();
  await cs.addBill(co.id, OWNER, { payeeId: host.id, amount: NGN(45_000), firstDue: new Date("2026-12-12T09:00:00Z"), intervalMonths: 1 });
  await cs.addBill(co.id, OWNER, { payeeId: rent.id, amount: NGN(1_800_000), firstDue: new Date("2026-12-20T09:00:00Z"), critical: true });
  const f = await cs.forecast(co.id, 14);
  assert.equal(f.balance, NGN(2_000_000));
  assert.equal(f.days.length, 15);
  assert.equal(f.days[2]!.out, NGN(45_000));
  assert.equal(f.days[10]!.out, NGN(1_800_000));
  assert.equal(f.days[10]!.balanceAfter, NGN(2_000_000 - 45_000 - 1_800_000));
  assert.equal(f.shortfall?.date, "2026-12-20");
  assert.equal(f.shortfall?.bills[0]!.payee, "Adeola Properties");

  // Enough money: no shortfall.
  bank.deposit(NGN(1_000_000));
  assert.equal((await cs.forecast(co.id, 14)).shortfall, null);
});

test("alerts: shortfall and key expiry are sent once each, and retried if Telegram fails", async () => {
  const { co, rent } = await studio();
  await db.query(`UPDATE companies SET telegram_chat_id = '42' WHERE id = $1`, [co.id]);
  await cs.addBill(co.id, OWNER, { payeeId: rent.id, amount: NGN(1_900_000), firstDue: new Date("2026-12-20T09:00:00Z") });

  failNotify = true;
  assert.equal(await cs.sweepAlerts(), 0);
  failNotify = false;
  assert.equal(await cs.sweepAlerts(), 1);
  assert.deepEqual(notified.map((n) => n.type), ["shortfall"]);
  assert.equal(await cs.sweepAlerts(), 0); // not repeated

  clock += 28 * DAY; // the 30-day key has 2 days left
  await cs.sweepAlerts();
  assert.ok(notified.some((n) => n.type === "agent_key_expiring"));
  clock += 3 * DAY; // and now it has ended
  await cs.sweepAlerts();
  assert.ok(notified.some((n) => n.type === "agent_key_expired"));
  const count = notified.length;
  await cs.sweepAlerts();
  assert.equal(notified.length, count);
});

test("the Get started checklist follows the company's setup", async () => {
  const empty = await cs.createCompany("user-2", null, "Empty", { perPaymentCap: 0, dailyCap: 0, cashBuffer: 0 });
  assert.equal((await cs.setup(empty.id)).done, 0);
  const { co, host } = await studio();
  await cs.addBill(co.id, OWNER, { payeeId: host.id, amount: NGN(10_000), firstDue: new Date("2026-12-10T00:00:00Z") });
  const s = await cs.setup(co.id);
  assert.deepEqual(s.steps.filter((x) => !x.done).map((x) => x.key), ["telegram", "first_payment"]);
});

test("CSV parsing: quoted fields, doubled quotes, blank lines", () => {
  assert.deepEqual(parseCsv('a,b\r\n"x, y","say ""hi"""\n\n1,2'), [["a", "b"], ["x, y", 'say "hi"'], ["1", "2"]]);
});

test("Excel import: the first sheet is read, with real dates and numbers", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("My bills");
  ws.addRow(["Payee", "Bank", "Account Number", "Amount", "Due", "Repeat", "Critical"]);
  ws.addRow(["Adeola Properties", "Access Bank", "0234567891", 2400000, new Date("2027-01-01T00:00:00Z"), "yearly", "yes"]);
  ws.addRow([{ richText: [{ text: "Bright" }, { text: "Path Internet" }] }, "011", "3045678912", { formula: "30000+8500", result: 38500 }, "2026-12-15", "monthly", ""]);
  const table = await tableFromXlsx(new Uint8Array(await wb.xlsx.writeBuffer()));
  const { rows, problems } = billsFromTable(table);
  assert.deepEqual(problems, []);
  assert.equal(rows[0]!.bankCode, "044");
  assert.equal(rows[0]!.amount, NGN(2_400_000));
  assert.equal(rows[0]!.firstDue.toISOString().slice(0, 10), "2027-01-01");
  assert.equal(rows[0]!.intervalMonths, 12);
  assert.equal(rows[0]!.critical, true);
  assert.equal(rows[1]!.payeeName, "BrightPath Internet");
  assert.equal(rows[1]!.amount, NGN(38_500));
  await assert.rejects(tableFromXlsx(new TextEncoder().encode("not a workbook")), /not an Excel/);
});

test("Excel report: every sheet, the numbers add up, and invoice text cannot run as a formula", async () => {
  const { co, host, rent, tok } = await studio();
  await db.query(`UPDATE companies SET telegram_chat_id = '42' WHERE id = $1`, [co.id]);
  const hosting = await cs.addBill(co.id, OWNER, { payeeId: host.id, amount: NGN(45_000), firstDue: new Date("2026-12-10T00:00:00Z"), intervalMonths: 1, memo: "Hosting" });
  const big = await cs.addBill(co.id, OWNER, { payeeId: rent.id, amount: NGN(900_000), firstDue: new Date("2026-12-10T00:00:00Z"), memo: "=HYPERLINK(\"http://evil\")" });
  await cs.agentPay(co.id, tok.id, hosting.id, 0, "routine");
  clock += 1_000;
  const p = await cs.agentPropose(co.id, tok.id, big.id, 0, "over the cap");
  await cs.approve(co.id, "telegram:42", p.id);
  await cs.updateCompany(co.id, OWNER, { limits: { dailyCap: NGN(1_000_000) }, reason: "payroll month" });
  clock += 61_000;
  await cs.reconcile(0);

  const data = await cs.reportData(co.id, { from: null, to: null });
  const sheets = buildReport(data);
  assert.deepEqual(sheets.map((s) => s.name), ["Summary", "Activity", "Ledger", "Upcoming", "Forecast", "Payees", "Bills", "Rule changes", "Accounts"]);
  const sheet = (n: string) => sheets.find((s) => s.name === n)!;
  const summary = new Map(sheet("Summary").rows.map((r) => [r[0], r[1]]));
  assert.equal(summary.get("Bills paid by the agent alone"), 1);
  assert.equal(summary.get("Bills you countersigned and paid"), 1);
  assert.equal(summary.get("Total paid out (₦)"), 945_000);
  assert.equal(summary.get("Cash in the payout account (₦)"), 2_000_000 - 945_000);
  assert.equal(summary.get("24-hour limit (₦)"), 1_000_000);
  assert.equal(summary.get("Agent spent, last 24 hours (₦)"), 45_000);
  assert.equal(summary.get("Telegram"), "Linked (countersign, reject, block, pause)");

  const ledger = sheet("Ledger").rows;
  assert.equal(ledger.length, 2);
  assert.deepEqual(ledger.map((r) => [r[1], r[2], r[10]]), [["Bill payment (agent)", -45_000, "Settled"], ["Bill payment (countersigned)", -900_000, "Settled"]]);
  assert.equal(ledger[1]![6], "ADEOLA PROPERTIES LTD"); // the bank's name for the account
  const activity = sheet("Activity").rows;
  assert.ok(activity.some((r) => r[3] === "Sent to you" && r[7] === "Over per-payment limit"));
  assert.ok(activity.some((r) => r[3] === "Countersigned" && r[6] === "You (Telegram)"));
  assert.ok(sheet("Rule changes").rows.some((r) => r[1] === "24-hour limit: ₦800,000 → ₦1,000,000" && r[2] === "payroll month"));
  assert.ok(sheet("Payees").rows.some((r) => r[0] === "Northwind Hosting" && r[7] === 1 && r[8] === 45_000));
  assert.equal(sheet("Forecast").rows.length, 15);

  // A range before anything happened has no activity.
  const empty = buildReport(await cs.reportData(co.id, { from: new Date("2020-01-01"), to: new Date("2020-12-31") }));
  assert.equal(empty.find((s) => s.name === "Activity")!.rows.length, 0);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await toXlsx(sheets, { title: "t", created: new Date(clock) })) as unknown as ArrayBuffer);
  assert.deepEqual(wb.worksheets.map((w) => w.name), sheets.map((s) => s.name));
  const led = wb.getWorksheet("Ledger")!;
  assert.equal(led.getCell("A1").value, "When (UTC)");
  assert.match(led.getColumn(3).numFmt ?? "", /₦/);
  assert.equal(led.getCell("C2").value, -45_000);
  const bills = wb.getWorksheet("Bills")!;
  const memoCells = bills.getColumn(1).values as unknown[];
  assert.ok(memoCells.includes(`'=HYPERLINK("http://evil")`));
  bills.eachRow((row) => row.eachCell((c) => assert.equal(c.type === ExcelJS.ValueType.Formula, false)));
});

test("CSV import: every line checked first; new payees need the owner's first countersign", async () => {
  const { co, host, tok } = await studio();
  const bad = billsFromCsv("payee,bank,account_number,amount,due\nAcme,Nowhere Bank,123,abc,12/10/2026\n");
  assert.equal(bad.problems.length, 4);

  const csv = [
    "Payee,Bank,Account Number,Amount,Due,Repeat,Memo,Critical",
    "Northwind Hosting,058,0123456789,\"45,000\",2026-12-10,monthly,Hosting,no",
    "Funmilayo Adebayo,Zenith Bank,2056789123,₦120000,2026-12-10,monthly,Cleaning,yes",
  ].join("\n");
  const { rows, problems } = billsFromCsv(csv);
  assert.deepEqual(problems, []);
  assert.equal(rows[1]!.bankCode, "057");
  assert.equal(rows[1]!.amount, NGN(120_000));
  const res = await cs.importBills(co.id, OWNER, rows);
  assert.equal(res.length, 2);
  assert.equal(res[0]!.payeeId, host.id); // existing payee reused
  assert.equal(res[1]!.newPayee, true);

  const cleaning = (await cs.bills(co.id)).find((b) => b.memo === "Cleaning")!;
  assert.equal(cleaning.source, "import");
  assert.equal((await cs.check(co.id, cleaning.id, 0)).reason, "new_payee");
  await assert.rejects(cs.agentPay(co.id, tok.id, cleaning.id, 0));

  const tooMany = Array.from({ length: 51 }, () => rows[0]!);
  await assert.rejects(cs.importBills(co.id, OWNER, tooMany), /At most 50/);
});

test("Telegram: /pause makes things stricter, /forecast reads ahead, alerts are worded for people", async () => {
  const { co, rent } = await studio();
  await db.query(`UPDATE companies SET telegram_chat_id = '42' WHERE id = $1`, [co.id]);
  await cs.addBill(co.id, OWNER, { payeeId: rent.id, amount: NGN(1_900_000), firstDue: new Date("2026-12-20T09:00:00Z"), memo: "Rent" });
  const sent: string[] = [];
  const tg = { send: async (_c: string, text: string) => void sent.push(text), call: async () => [], edit: async () => {}, answer: async () => {} } as unknown as TelegramClient;
  const bot = new CountersignBot(cs, tg, "https://app.example");

  await bot.handle({ update_id: 1, message: { chat: { id: 42, type: "private" }, from: { id: 42 }, text: "/forecast" } });
  assert.match(sent.at(-1)!, /Under your cash buffer on 2026-12-20/);
  await bot.handle({ update_id: 2, message: { chat: { id: 42, type: "private" }, from: { id: 42 }, text: "/pause" } });
  assert.equal((await cs.company(co.id)).paused, true);
  await bot.handle({ update_id: 3, message: { chat: { id: 42, type: "private" }, from: { id: 42 }, text: "/unpause" } });
  assert.equal((await cs.company(co.id)).paused, true); // only the app can unpause

  await bot.notify(co.id, { type: "agent_key_expired", tokenId: "x", label: "agent", expiresAt: new Date("2027-01-09T00:00:00Z") });
  assert.match(sent.at(-1)!, /The agent has stopped/);
  await bot.notify(co.id, { type: "shortfall", date: "2026-12-20", balanceAfter: NGN(100_000), cashBuffer: NGN(300_000), bills: [] });
  assert.match(sent.at(-1)!, /Money runs short on 2026-12-20/);
});
