import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { before, test } from "node:test";
import ExcelJS from "exceljs";
import { createApi } from "../src/api.ts";
import { embedded, migrate } from "../src/db/index.ts";
import { DemoProvider } from "../src/providers/demo.ts";
import { PaystackProvider } from "../src/providers/paystack.ts";
import { Countersign } from "../src/service.ts";

const NGN = (n: number) => n * 100;
let clock = Date.parse("2026-12-10T09:00:00Z");
let app: ReturnType<typeof createApi>;
let cs: Countersign;

const verifyOwner = async (t: string) => (t.startsWith("test:") ? { userId: t.slice(5), email: `${t.slice(5)}@example.com` } : null);

async function req(method: string, path: string, token?: string, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as any };
}

before(async () => {
  const db = await embedded();
  await migrate(db);
  cs = new Countersign(db, new DemoProvider(NGN(2_000_000), 0, undefined, () => clock), () => new Date(clock));
  app = createApi({ cs, verifyOwner });
});

test("an owner sets up a company; the agent pays inside the limits and proposes the rest", async () => {
  const ada = "test:ada";
  assert.equal((await req("GET", "/v1/companies")).status, 401);

  const co = await req("POST", "/v1/companies", ada, { name: "Kora Design Studio", limits: { per_payment_cap: NGN(500_000), daily_cap: NGN(800_000), cash_buffer: NGN(300_000) } });
  assert.equal(co.status, 201);
  const id = co.json.company.id;

  const host = await req("POST", `/v1/companies/${id}/payees`, ada, { display_name: "Northwind Hosting", bank_code: "058", account_number: "0123456789" });
  assert.equal(host.status, 201);
  assert.equal(host.json.payee.name_check, "match");
  assert.equal(host.json.payee.recipient_ref, undefined);
  const rent = await req("POST", `/v1/companies/${id}/payees`, ada, { display_name: "Adeola Properties", bank_code: "044", account_number: "0234567891" });

  // the scam payee comes back with warnings the app can show
  const scam = await req("POST", `/v1/companies/${id}/payees`, ada, { display_name: "Northwind Hosting", bank_code: "50211", account_number: "5091234567", status: "unknown" });
  assert.deepEqual(scam.json.warnings.map((w: any) => w.code).sort(), ["lookalike", "name_mismatch"]);

  const b1 = await req("POST", `/v1/companies/${id}/bills`, ada, { payee_id: host.json.payee.id, amount: NGN(45_000), first_due: "2026-12-10", interval_months: 1, memo: "Hosting" });
  assert.equal(b1.status, 201);
  const b2 = await req("POST", `/v1/companies/${id}/bills`, ada, { payee_id: rent.json.payee.id, amount: NGN(1_200_000), first_due: "2026-12-11", memo: "Office rent 2027", critical: true });
  assert.equal((await req("POST", `/v1/companies/${id}/bills`, ada, { payee_id: rent.json.payee.id, amount: -5, first_due: "2026-12-11" })).status, 400);

  const key = await req("POST", `/v1/companies/${id}/agent-keys`, ada, { label: "agent" });
  assert.equal(key.status, 201);
  const agent = key.json.token as string;

  const due = await req("GET", "/v1/agent/due", agent);
  assert.equal(due.status, 200);
  assert.deepEqual(due.json.items.map((i: any) => [i.payee.name, i.decision.outcome]), [
    ["Adeola Properties", "needs_owner"],
    ["Northwind Hosting", "pay"],
  ]);
  assert.match(due.json.items[1].payee.account, /^\*+6789$/);

  const paid = await req("POST", "/v1/agent/pay", agent, { bill_id: b1.json.bill.id, period: 0, note: "Routine" });
  assert.equal(paid.status, 201);
  const refused = await req("POST", "/v1/agent/pay", agent, { bill_id: b2.json.bill.id, period: 0 });
  assert.equal(refused.status, 409);
  assert.equal(refused.json.error, "over_per_payment_cap");
  assert.equal(refused.json.outcome, "needs_owner");

  const prop = await req("POST", "/v1/agent/propose", agent, { bill_id: b2.json.bill.id, period: 0, note: "Above your limit" });
  assert.equal(prop.status, 201);

  // the agent key cannot do owner things
  assert.equal((await req("GET", `/v1/companies/${id}`, agent)).status, 401);
  assert.equal((await req("POST", `/v1/companies/${id}/proposals/${prop.json.proposal.id}/approve`, agent)).status, 401);

  // another owner cannot see or act on this company
  const eve = "test:eve";
  assert.equal((await req("GET", `/v1/companies/${id}`, eve)).status, 404);
  assert.equal((await req("POST", `/v1/companies/${id}/proposals/${prop.json.proposal.id}/approve`, eve)).status, 404);
  assert.deepEqual((await req("GET", "/v1/companies", eve)).json.companies, []);

  const ok = await req("POST", `/v1/companies/${id}/proposals/${prop.json.proposal.id}/approve`, ada, { note: "Yes" });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.payment.paid_by, "owner");

  const payments = await req("GET", `/v1/companies/${id}/payments`, ada);
  assert.equal(payments.json.payments.length, 2);
  const audit = await req("GET", `/v1/companies/${id}/audit`, ada);
  assert.ok(audit.json.entries.some((e: any) => e.action === "countersigned"));

  // firing the agent works at once
  await req("DELETE", `/v1/companies/${id}/agent-keys/${key.json.id}`, ada);
  assert.equal((await req("GET", "/v1/agent/me", agent)).status, 401);
});

test("bad input is a 400 with details, not a crash", async () => {
  const r = await req("POST", "/v1/companies", "test:ada", { name: "", limits: { per_payment_cap: -1 } });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, "bad_request");
  const co = (await req("POST", "/v1/companies", "test:ada", { name: "X", limits: { per_payment_cap: 0, daily_cap: 0, cash_buffer: 0 } })).json.company;
  const bad = await req("POST", `/v1/companies/${co.id}/payees`, "test:ada", { display_name: "A", bank_code: "058", account_number: "123" });
  assert.equal(bad.status, 400);
  assert.match(bad.json.message, /10 digits/);
});

test("invoice reading says so plainly when it is not configured", async () => {
  const co = (await req("POST", "/v1/companies", "test:ada", { name: "Y", limits: { per_payment_cap: 0, daily_cap: 0, cash_buffer: 0 } })).json.company;
  const form = new FormData();
  form.set("file", new File([new Uint8Array([1, 2, 3])], "inv.png", { type: "image/png" }));
  const res = await app.request(`/v1/companies/${co.id}/invoices/read`, { method: "POST", headers: { Authorization: "Bearer test:ada" }, body: form });
  assert.equal(res.status, 503);
});

test("payout webhooks: only correctly signed Paystack events change a payment", async () => {
  const db = await embedded();
  await migrate(db);
  const secret = "sk_test_abc";
  const demo = new DemoProvider(NGN(1_000_000), 3_600_000, undefined, () => clock);
  // Paystack's webhook check with the demo bank's payouts underneath.
  const ps = new PaystackProvider(secret);
  const provider = Object.assign(Object.create(demo), { name: "paystack", parseWebhook: ps.parseWebhook.bind(ps) });
  const cs2 = new Countersign(db, provider, () => new Date(clock));
  const app2 = createApi({ cs: cs2, verifyOwner });
  const co = await cs2.createCompany("u", null, "Z", { perPaymentCap: NGN(100_000), dailyCap: NGN(100_000), cashBuffer: 0 });
  const { payee } = await cs2.addPayee(co.id, "owner:u", { displayName: "Northwind Hosting", bankCode: "058", accountNumber: "0123456789" });
  const bill = await cs2.addBill(co.id, "owner:u", { payeeId: payee.id, amount: NGN(10_000), firstDue: new Date("2026-12-10T00:00:00Z") });
  const tok = await cs2.createAgentToken(co.id, "owner:u");
  const p = await cs2.agentPay(co.id, tok.id, bill.id, 0);

  const body = JSON.stringify({ event: "transfer.success", data: { reference: p.reference } });
  const forged = await app2.request("/v1/webhooks/payouts", { method: "POST", headers: { "x-paystack-signature": "00" }, body });
  assert.equal(forged.status, 401);
  assert.equal((await cs2.payments(co.id))[0]!.status, "pending");

  const sig = createHmac("sha512", secret).update(body).digest("hex");
  const real = await app2.request("/v1/webhooks/payouts", { method: "POST", headers: { "x-paystack-signature": sig }, body });
  assert.equal(real.status, 200);
  assert.equal((await cs2.payments(co.id))[0]!.status, "success");
});

test("owner extras: spreadsheet import, the Excel report, forecast, setup checklist, bulk payee status, reopening a rejected period", async () => {
  const kemi = "test:kemi";
  const id = (await req("POST", "/v1/companies", kemi, { name: "Kemi Foods", limits: { per_payment_cap: NGN(100_000), daily_cap: NGN(200_000), cash_buffer: NGN(100_000) } })).json.company.id;
  assert.equal((await req("GET", `/v1/companies/${id}/setup`, kemi)).json.done, 1); // limits only

  const csv = "payee,bank,account_number,amount,due,repeat,memo\nNorthwind Hosting,GTBank,0123456789,45000,2026-12-10,monthly,\"=cmd|' /C calc'!A0\"\nAdeola Properties,044,0234567891,900000,2026-12-12,none,Rent\n";
  const imp = await app.request(`/v1/companies/${id}/bills/import`, { method: "POST", headers: { Authorization: `Bearer ${kemi}`, "Content-Type": "text/csv" }, body: csv });
  assert.equal(imp.status, 201);
  assert.equal(((await imp.json()) as any).imported, 2);
  const badImport = await req("POST", `/v1/companies/${id}/bills/import`, kemi, { csv: "payee,bank,account_number,amount,due\nX,058,123,5,tomorrow\n" });
  assert.equal(badImport.status, 400);
  assert.equal(badImport.json.problems.length, 2);
  assert.equal((await req("GET", `/v1/companies/${id}/bills`, kemi)).json.bills.length, 2); // nothing from the bad file

  // Imported payees wait for the owner; approve both at once.
  const payees = (await req("GET", `/v1/companies/${id}/payees`, kemi)).json.payees;
  assert.ok(payees.every((p: any) => p.status === "unknown"));
  const bulk = await req("POST", `/v1/companies/${id}/payees/status`, kemi, { payee_ids: payees.map((p: any) => p.id), status: "allowed" });
  assert.ok(bulk.json.payees.every((p: any) => p.status === "allowed"));

  const f = await req("GET", `/v1/companies/${id}/forecast?days=7`, kemi);
  assert.equal(f.status, 200);
  assert.equal(f.json.days.length, 8);
  assert.equal(f.json.days[0].out, NGN(45_000));

  const agent = (await req("POST", `/v1/companies/${id}/agent-keys`, kemi, {})).json.token;
  const due = (await req("GET", "/v1/agent/due", agent)).json.items;
  const rent = due.find((i: any) => i.payee.name === "Adeola Properties");
  const hosting = due.find((i: any) => i.payee.name === "Northwind Hosting");
  assert.equal((await req("POST", "/v1/agent/pay", agent, { bill_id: hosting.bill_id, period: 0 })).status, 201);
  const prop = (await req("POST", "/v1/agent/propose", agent, { bill_id: rent.bill_id, period: 0 })).json.proposal;
  await req("POST", `/v1/companies/${id}/proposals/${prop.id}/reject`, kemi, { note: "next month" });
  assert.equal((await req("POST", "/v1/agent/propose", agent, { bill_id: rent.bill_id, period: 0 })).json.error, "owner_rejected");
  assert.equal((await req("POST", `/v1/companies/${id}/bills/${rent.bill_id}/periods/0/reopen`, kemi, {})).status, 200);
  assert.equal((await req("POST", "/v1/agent/propose", agent, { bill_id: rent.bill_id, period: 0 })).status, 201);
  assert.equal((await req("POST", `/v1/companies/${id}/bills/${rent.bill_id}/periods/0/reopen`, "test:ada", {})).status, 404); // not Ada's company

  const rep = await app.request(`/v1/companies/${id}/reports/treasury.xlsx?period=month`, { headers: { Authorization: `Bearer ${kemi}` } });
  assert.equal(rep.status, 200);
  assert.match(rep.headers.get("content-type") ?? "", /spreadsheetml/);
  assert.match(rep.headers.get("content-disposition") ?? "", /countersign-kemi-foods-2026-12-01-to-present\.xlsx/);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await rep.arrayBuffer()) as ArrayBuffer);
  assert.equal(wb.worksheets.length, 9);
  assert.equal(wb.getWorksheet("Summary")!.getCell("B2").value, "2026-12-01 to present");
  const memos = wb.getWorksheet("Bills")!.getColumn(1).values as unknown[];
  assert.ok(memos.includes("'=cmd|' /C calc'!A0")); // the formula from the import cannot run in Excel
  assert.equal((await req("GET", `/v1/companies/${id}/reports/treasury.xlsx?period=yesterday`, kemi)).status, 400);
  assert.equal((await req("GET", `/v1/companies/${id}/reports/treasury.xlsx?from=2026-12-31&to=2026-12-01`, kemi)).status, 400);
  assert.equal((await app.request(`/v1/companies/${id}/reports/treasury.xlsx`, { headers: { Authorization: "Bearer test:ada" } })).status, 404);

  // The import template, filled in and sent back as an Excel file.
  const tpl = await app.request("/v1/templates/bills.xlsx");
  const twb = new ExcelJS.Workbook();
  await twb.xlsx.load((await tpl.arrayBuffer()) as ArrayBuffer);
  const tws = twb.worksheets[0]!;
  tws.getRow(2).values = ["Ibrahim Musa", "UBA", "2067891234", 280000, new Date("2026-12-28T00:00:00Z"), "monthly", null, "Salary", "yes"];
  const form = new FormData();
  form.append("file", new File([new Uint8Array(await twb.xlsx.writeBuffer())], "bills.xlsx"));
  const xi = await app.request(`/v1/companies/${id}/bills/import`, { method: "POST", headers: { Authorization: `Bearer ${kemi}` }, body: form });
  assert.equal(xi.status, 201);
  assert.equal(((await xi.json()) as any).imported, 1);
  assert.ok((await req("GET", `/v1/companies/${id}/bills`, kemi)).json.bills.some((b: any) => b.memo === "Salary" && b.critical && b.amount === NGN(280_000)));
  assert.equal((await req("GET", `/v1/companies/${id}/setup`, kemi)).json.steps.find((s: any) => s.key === "agent").done, true);
});

test("what the web app reads: rule checks one by one, activity in words, the agent's last check-in", async () => {
  const ada = "test:ada-web";
  const id = (await req("POST", "/v1/companies", ada, { name: "Web Co", limits: { per_payment_cap: NGN(100_000), daily_cap: NGN(300_000), cash_buffer: NGN(50_000) } })).json.company.id;
  const host = await req("POST", `/v1/companies/${id}/payees`, ada, { display_name: "Northwind Hosting", bank_code: "058", account_number: "0123456789" });
  const rent = await req("POST", `/v1/companies/${id}/payees`, ada, { display_name: "Adeola Properties", bank_code: "044", account_number: "0234567891" });
  const small = (await req("POST", `/v1/companies/${id}/bills`, ada, { payee_id: host.json.payee.id, amount: NGN(45_000), first_due: "2026-12-10", memo: "Hosting" })).json.bill;
  const big = (await req("POST", `/v1/companies/${id}/bills`, ada, { payee_id: rent.json.payee.id, amount: NGN(400_000), first_due: "2026-12-10", memo: "Rent" })).json.bill;

  const key = await req("POST", `/v1/companies/${id}/agent-keys`, ada, { label: "agent" });
  const before = (await req("GET", `/v1/companies/${id}/agent-keys`, ada)).json.keys[0];
  assert.equal(before.last_used_at, null);
  await req("GET", "/v1/agent/due", key.json.token);
  const after = (await req("GET", `/v1/companies/${id}/agent-keys`, ada)).json.keys[0];
  assert.ok(after.last_used_at, "the agent's call is recorded as a check-in");

  // every rule, one row each; the small bill passes them all
  const ok = await req("GET", `/v1/companies/${id}/bills/${small.id}/periods/0/checks`, ada);
  assert.equal(ok.status, 200);
  assert.equal(ok.json.decision.outcome, "pay");
  assert.ok(ok.json.checks.length >= 8);
  assert.ok(ok.json.checks.every((c: any) => c.result === "pass"));

  // the big one fails exactly the per-payment limit (and so goes over the 24-hour one too)
  const over = await req("GET", `/v1/companies/${id}/bills/${big.id}/periods/0/checks`, ada);
  assert.equal(over.json.decision.reason, "over_per_payment_cap");
  const failing = over.json.checks.filter((c: any) => c.result !== "pass").map((c: any) => c.key);
  assert.ok(failing.includes("per_payment"));
  assert.ok(over.json.checks.find((c: any) => c.key === "per_payment").label.includes("₦100,000"));

  // the agent's key cannot read checks, and another owner gets nothing
  assert.equal((await req("GET", `/v1/companies/${id}/bills/${big.id}/periods/0/checks`, key.json.token)).status, 401);
  assert.equal((await req("GET", `/v1/companies/${id}/bills/${big.id}/periods/0/checks`, "test:eve-web")).status, 404);
  assert.equal((await req("GET", `/v1/companies/${id}/bills/${big.id}/periods/99999/checks`, ada)).status, 400);

  await req("POST", "/v1/agent/pay", key.json.token, { bill_id: small.id, period: 0 });
  await req("POST", "/v1/agent/propose", key.json.token, { bill_id: big.id, period: 0, note: "Over your limit" });

  const act = await req("GET", `/v1/companies/${id}/activity`, ada);
  assert.equal(act.status, 200);
  const types = act.json.items.map((i: any) => i.type);
  assert.ok(types.includes("Paid by the agent"));
  assert.ok(types.includes("Sent to you"));
  assert.ok(types.includes("Rule change"));
  const paid = act.json.items.find((i: any) => i.type === "Paid by the agent");
  assert.equal(paid.amount, -45_000);
  assert.equal(paid.decided_by, "Agent");
  assert.match(paid.what, /Northwind Hosting/);
  const sent = act.json.items.find((i: any) => i.type === "Sent to you");
  assert.ok(sent.proposal_id, "a proposal links to its approval screen");
  // newest first
  const times = act.json.items.map((i: any) => Date.parse(i.at));
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
  assert.equal((await req("GET", `/v1/companies/${id}/activity?period=nonsense`, ada)).status, 400);
});
