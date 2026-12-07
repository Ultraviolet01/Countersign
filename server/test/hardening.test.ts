// Hostile input through the real HTTP API and the Telegram bot: junk ids,
// broken JSON, oversized bodies, a zip bomb, hidden characters, spam, group
// chats and code guessing. Each was found by attacking the running app; each
// must now be refused cleanly (a 4xx, never a 500) and leave nothing behind.
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { INVOICE_READS_PER_HOUR, createApi } from "../src/api.ts";
import { embedded, migrate } from "../src/db/index.ts";
import { DemoProvider } from "../src/providers/demo.ts";
import { Countersign, MAX_COMPANIES_PER_OWNER } from "../src/service.ts";
import { CountersignBot, LINK_TRIES, type TelegramClient } from "../src/telegram/bot.ts";

const NGN = (n: number) => n * 100;
const clock = Date.parse("2026-12-10T09:00:00Z");
const O = "test:ada";
let app: ReturnType<typeof createApi>;
let cs: Countersign;
let co = "";
let payee = "";
let reads = 0;

async function req(method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}) {
  const raw = typeof body === "string" || body instanceof Uint8Array || body instanceof FormData;
  const res = await app.request(path, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined && !raw ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : raw ? (body as BodyInit) : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, headers: res.headers };
}

before(async () => {
  const db = await embedded();
  await migrate(db);
  const bank = new DemoProvider(NGN(3_000_000), 3_600_000, undefined, () => clock);
  cs = new Countersign(db, bank, () => new Date(clock));
  app = createApi({
    cs,
    verifyOwner: async (t) => (t.startsWith("test:") ? { userId: t.slice(5), email: null } : null),
    invoices: { read: async () => (reads++, { vendor: "x" }) as never },
    nowMs: () => clock,
  });
  co = (await req("POST", "/v1/companies", O, { name: "Kora", limits: { per_payment_cap: NGN(100_000), daily_cap: NGN(150_000), cash_buffer: 0 } })).json.company.id;
  payee = (await req("POST", `/v1/companies/${co}/payees`, O, { display_name: "Northwind Hosting", bank_code: "058", account_number: "0123456789" })).json.payee.id;
});

test("junk ids are 'not found', never a database error", async () => {
  for (const junk of ["x", "1", "'; DROP TABLE payees;--", "%00", "a".repeat(60)]) {
    const e = encodeURIComponent(junk);
    const calls = [
      await req("PATCH", `/v1/companies/${co}/payees/${e}`, O, { status: "allowed" }),
      await req("POST", `/v1/companies/${co}/payees/status`, O, { payee_ids: [junk], status: "blocked" }),
      await req("POST", `/v1/companies/${co}/bills`, O, { payee_id: junk, amount: 100, first_due: "2026-12-10" }),
      await req("DELETE", `/v1/companies/${co}/bills/${e}`, O),
      await req("GET", `/v1/companies/${e}`, O),
    ];
    for (const r of calls) assert.equal(r.status, 404, `${junk}: ${JSON.stringify(r.json)}`);
  }
});

test("a body that isn't JSON is a 400 on every route that reads one", async () => {
  for (const [m, p] of [["POST", "/v1/companies"], ["PATCH", `/v1/companies/${co}`], ["POST", `/v1/companies/${co}/payees`], ["POST", `/v1/companies/${co}/bills`]] as const) {
    const r = await req(m, p, O, "{not json", { "Content-Type": "application/json" });
    assert.equal(r.status, 400, p);
    assert.equal(r.json.error, "bad_request");
  }
});

test("due dates outside 2000 to 2100 are refused", async () => {
  for (const d of ["275760-09-13", "1899-12-31", "2101-01-01", "not a date"]) {
    assert.equal((await req("POST", `/v1/companies/${co}/bills`, O, { payee_id: payee, amount: 100, first_due: d })).status, 400, d);
  }
  assert.equal((await req("POST", `/v1/companies/${co}/bills`, O, { payee_id: payee, amount: 100, first_due: "2099-06-01" })).status, 201);
});

test("hidden characters can't disguise a name; real Nigerian names are fine", async () => {
  const sneaky = ["Northwind \u202Egnitsoh", "Adeola\u200B Properties", "A\u0000B", "Two\nlines", "North\uFEFFwind"];
  for (const [i, n] of sneaky.entries()) {
    const r = await req("POST", `/v1/companies/${co}/payees`, O, { display_name: n, bank_code: "058", account_number: `11111111${10 + i}` });
    assert.equal(r.status, 400, JSON.stringify(n));
  }
  assert.equal((await req("POST", "/v1/companies", O, { name: "Kora\u202E", limits: { per_payment_cap: 1, daily_cap: 1, cash_buffer: 0 } })).status, 400);
  assert.equal((await req("POST", `/v1/companies/${co}/bills`, O, { payee_id: payee, amount: 100, first_due: "2026-12-20", memo: "rent\u2066 approved\u2069" })).status, 400);
  const ok = await req("POST", `/v1/companies/${co}/payees`, O, { display_name: "Ọ̀jọ́ Adébáyọ̀ & Sons", bank_code: "058", account_number: "1111111199" });
  assert.equal(ok.status, 201);
  // Notes may span lines, but not hide characters.
  assert.equal((await req("PATCH", `/v1/companies/${co}`, O, { reason: "rent went up\nin January" })).status, 200);
  assert.equal((await req("PATCH", `/v1/companies/${co}`, O, { reason: "ok\u202E" })).status, 400);
});

test("oversized bodies are refused before they are read", async () => {
  assert.equal((await req("POST", `/v1/companies/${co}/payees`, O, JSON.stringify({ display_name: "x".repeat(200 * 1024) }), { "Content-Type": "application/json" })).status, 413);
  const form = new FormData();
  form.append("file", new File([new Uint8Array(3 * 1024 * 1024)], "bills.csv"));
  assert.equal((await req("POST", `/v1/companies/${co}/bills/import`, O, form)).status, 413);
  const inv = new FormData();
  inv.append("file", new File([new Uint8Array(9 * 1024 * 1024)], "invoice.pdf", { type: "application/pdf" }));
  assert.equal((await req("POST", `/v1/companies/${co}/invoices/read`, O, inv)).status, 413);
});

/** A one-file zip; `claim` is the uncompressed size the headers state (a bomb can lie). */
function zip(name: string, content: Buffer, claim = content.length) {
  const data = deflateRawSync(content);
  const n = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(claim, 22);
  local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(claim, 24);
  central.writeUInt16LE(n.length, 28);
  central.writeUInt32LE(0, 42);
  const cdStart = local.length + n.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + n.length, 12);
  end.writeUInt32LE(cdStart, 16);
  return new Uint8Array(Buffer.concat([local, n, data, central, n, end]));
}

test("a zip bomb dressed as a workbook is refused without unpacking it", async () => {
  // 40 MB of zeros packs into about 40 KB, and the headers claim it is 100 bytes.
  const bomb = zip("xl/worksheets/sheet1.xml", Buffer.alloc(40 * 1024 * 1024), 100);
  assert.ok(bomb.length < 100 * 1024);
  const started = Date.now();
  const r = await req("POST", `/v1/companies/${co}/bills/import`, O, bomb, { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  assert.equal(r.status, 400);
  assert.match(r.json.message, /too large once unpacked/);
  assert.ok(Date.now() - started < 3000);
  // A real workbook still imports: the template, as downloaded.
  const tpl = new Uint8Array(await (await app.request("/v1/templates/bills.xlsx")).arrayBuffer());
  const ok = await req("POST", `/v1/companies/${co}/bills/import`, O, tpl, { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
});

test("a sheet with thousands of lines is one problem, not thousands", async () => {
  const csv = "payee,bank,account_number,amount,due\n" + "x,058,1,1,2026-12-10\n".repeat(20_000);
  const r = await req("POST", `/v1/companies/${co}/bills/import`, O, csv, { "Content-Type": "text/csv" });
  assert.equal(r.status, 400);
  assert.equal(r.json.problems.length, 1);
  assert.match(r.json.problems[0], /20000 lines/);
});

test("an import with one bad line saves nothing", async () => {
  const before = (await req("GET", `/v1/companies/${co}/bills`, O)).json.bills.length;
  const csv = "payee,bank,account_number,amount,due\nBrightPath Internet,058,2222222222,38500,2026-12-14\nIbrahim\u202E Musa,033,2333333333,280000,2026-12-15\n";
  assert.equal((await req("POST", `/v1/companies/${co}/bills/import`, O, csv, { "Content-Type": "text/csv" })).status, 400);
  assert.equal((await req("GET", `/v1/companies/${co}/bills`, O)).json.bills.length, before);
});

test("one account can't create companies without end", async () => {
  let made = 0;
  for (let i = 0; i < MAX_COMPANIES_PER_OWNER + 5; i++) {
    const r = await req("POST", "/v1/companies", "test:spam", { name: `S${i}`, limits: { per_payment_cap: 1, daily_cap: 1, cash_buffer: 0 } });
    if (r.status === 201) made++;
    else assert.equal(r.json.error, "too_many_companies");
  }
  assert.equal(made, MAX_COMPANIES_PER_OWNER);
});

test("every answer carries security headers, and money data is never cached", async () => {
  const r = await req("GET", `/v1/companies/${co}`, O);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(r.headers.get("x-frame-options"), "SAMEORIGIN");
  assert.equal(r.headers.get("cache-control"), "no-store");
});

test("invoice reading, a paid model call, is capped per company per hour", async () => {
  const send = () => {
    const f = new FormData();
    f.append("file", new File([new Uint8Array([1, 2, 3])], "i.png", { type: "image/png" }));
    return req("POST", `/v1/companies/${co}/invoices/read`, O, f);
  };
  for (let i = 0; i < INVOICE_READS_PER_HOUR; i++) assert.equal((await send()).status, 200);
  const r = await send();
  assert.equal(r.status, 429);
  assert.equal(reads, INVOICE_READS_PER_HOUR);
});

test("reject and block payee also closes that payee's other open requests", async () => {
  const c2 = (await req("POST", "/v1/companies", "test:bisi", { name: "Bisi", limits: { per_payment_cap: NGN(10), daily_cap: NGN(10), cash_buffer: 0 } })).json.company.id;
  const p = (await req("POST", `/v1/companies/${c2}/payees`, "test:bisi", { display_name: "Adeola Properties", bank_code: "044", account_number: "0234567891" })).json.payee.id;
  const b1 = (await req("POST", `/v1/companies/${c2}/bills`, "test:bisi", { payee_id: p, amount: NGN(500), first_due: "2026-12-10" })).json.bill.id;
  const b2 = (await req("POST", `/v1/companies/${c2}/bills`, "test:bisi", { payee_id: p, amount: NGN(600), first_due: "2026-12-11" })).json.bill.id;
  const key = (await req("POST", `/v1/companies/${c2}/agent-keys`, "test:bisi", {})).json.token;
  const p1 = (await req("POST", "/v1/agent/propose", key, { bill_id: b1, period: 0 })).json.proposal.id;
  await req("POST", "/v1/agent/propose", key, { bill_id: b2, period: 0 });
  await req("POST", `/v1/companies/${c2}/proposals/${p1}/reject`, "test:bisi", { block_payee: true });
  assert.equal((await req("GET", `/v1/companies/${c2}/proposals?status=open`, "test:bisi")).json.proposals.length, 0);
});

test("Telegram: private chats only, code guessing is cut off, a moved link warns the old chat", async () => {
  const sent: { chat: string; text: string }[] = [];
  const answers: string[] = [];
  const tg = {
    send: async (chat: string, text: string) => void sent.push({ chat, text }),
    edit: async (chat: string, _id: number, text: string) => void sent.push({ chat, text }),
    answer: async (_id: string, text?: string) => void answers.push(text ?? ""),
  } as unknown as TelegramClient;
  let now = clock;
  const bot = new CountersignBot(cs, tg, null, () => now);
  const company = await cs.company(co);
  const msg = (chat: number, text: string, type = "private", from = chat) => bot.handle({ update_id: 1, message: { chat: { id: chat, type }, from: { id: from }, text } });

  // A group can't be linked: everyone in it could countersign.
  const code = await cs.createTelegramLinkCode(co, "owner:ada");
  assert.match(code, /^[0-9A-HJKMNP-TV-Z]{10}$/);
  await msg(-100500, `/link ${code}`, "supergroup", 7);
  assert.match(sent.at(-1)!.text, /private chat/);
  assert.equal((await cs.company(co)).telegram_chat_id, company.telegram_chat_id);

  // A new code cancels the old one.
  const fresh = await cs.createTelegramLinkCode(co, "owner:ada");
  await msg(42, `/link ${code}`);
  assert.match(sent.at(-1)!.text, /wrong or has expired/);
  await msg(42, `/link ${fresh}`);
  assert.match(sent.at(-1)!.text, /Linked to/);

  // Guessing: after LINK_TRIES wrong codes the chat waits, even with a right code.
  const good = await cs.createTelegramLinkCode(co, "owner:ada");
  for (let i = 0; i < LINK_TRIES; i++) await msg(666, `/link WRONGCODE${i}`);
  await msg(666, `/link ${good}`);
  assert.match(sent.at(-1)!.text, /Too many wrong codes/);
  assert.equal((await cs.company(co)).telegram_chat_id, "42");
  now += 16 * 60 * 1000;

  // Linking another chat tells the old one, in case it wasn't the owner.
  sent.length = 0;
  await msg(666, `/link ${good}`);
  assert.ok(sent.some((m) => m.chat === "42" && /Telegram moved/.test(m.text)));
  assert.equal((await cs.company(co)).telegram_chat_id, "666");

  // Buttons: only the linked private chat's own user, never a group or a forwarded tap.
  const c2 = await cs.createCompany("u-tg", null, "Tolu", { perPaymentCap: 1, dailyCap: 1, cashBuffer: 0 });
  const { payee: pp } = await cs.addPayee(c2.id, "owner:u-tg", { displayName: "Adeola Properties", bankCode: "044", accountNumber: "0234567891" });
  const bill = await cs.addBill(c2.id, "owner:u-tg", { payeeId: pp.id, amount: 500_000, firstDue: new Date("2026-12-10T00:00:00Z") });
  const tok = await cs.createAgentToken(c2.id, "owner:u-tg");
  await cs.linkTelegram(await cs.createTelegramLinkCode(c2.id, "owner:u-tg"), "55");
  const prop = await cs.agentPropose(c2.id, tok.id, bill.id, 0, "over the limit");
  const tap = (chat: number, type: string, from: number) => bot.handle({ update_id: 2, callback_query: { id: "q", from: { id: from }, data: `cf:${prop.id}`, message: { chat: { id: chat, type }, message_id: 1 } } });
  await tap(55, "group", 55);
  await tap(55, "private", 99);
  assert.deepEqual(answers.slice(-2), ["Only the owner's private chat can do this.", "Only the owner's private chat can do this."]);
  assert.equal((await cs.proposals(c2.id, "open")).length, 1);
  await tap(55, "private", 55);
  assert.equal((await cs.proposals(c2.id, "open")).length, 0);
});
