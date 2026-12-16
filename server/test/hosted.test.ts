// The hosted agent: Countersign runs the agent for the company, so no key is ever shown or stored by
// the user, but every payment still goes through the same rules, limits, pause and revoke.
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { runHostedRounds } from "../src/agent/hosted.ts";
import { createApi } from "../src/api.ts";
import { embedded, migrate } from "../src/db/index.ts";
import { DemoProvider } from "../src/providers/demo.ts";
import { Countersign } from "../src/service.ts";

const NGN = (n: number) => n * 100;
const clock = Date.parse("2026-12-10T09:00:00Z");
const O = "test:hosted";
let app: ReturnType<typeof createApi>;
let cs: Countersign;
let co = "";
let payee = "";

const req = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(path, { method, headers: { Authorization: `Bearer ${O}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
};

before(async () => {
  const db = await embedded();
  await migrate(db);
  cs = new Countersign(db, new DemoProvider(NGN(3_000_000), 3_600_000, undefined, () => clock), () => new Date(clock));
  app = createApi({ cs, verifyOwner: async (t) => (t.startsWith("test:") ? { userId: t.slice(5), email: null } : null), nowMs: () => clock });
  co = (await req("POST", "/v1/companies", { name: "Hosted Co", limits: { per_payment_cap: NGN(100_000), daily_cap: NGN(150_000), cash_buffer: 0 } })).json.company.id;
  payee = (await req("POST", `/v1/companies/${co}/payees`, { display_name: "Northwind Hosting", bank_code: "058", account_number: "0123456789" })).json.payee.id;
});

test("hosted agent: no key is shown, it pays inside the line and sends the rest to the owner", async () => {
  const hire = await req("POST", `/v1/companies/${co}/agent-keys`, { hosted: true });
  assert.equal(hire.status, 201);
  assert.equal(hire.json.token, null);
  assert.equal(hire.json.hosted, true);
  assert.equal((await cs.hostedAgents()).length, 1);

  await req("POST", `/v1/companies/${co}/bills`, { payee_id: payee, amount: NGN(40_000), first_due: "2026-12-10", memo: "Hosting" });
  await req("POST", `/v1/companies/${co}/bills`, { payee_id: payee, amount: NGN(900_000), first_due: "2026-12-10", memo: "Rent" });
  await runHostedRounds(cs, () => {});

  const paid = await cs.payments(co);
  assert.equal(paid.length, 1, "only the bill inside the line is paid");
  assert.equal(Number((paid[0] as any).amount), NGN(40_000));
  const approvals = (await req("GET", `/v1/companies/${co}/proposals`)).json;
  assert.ok(JSON.stringify(approvals).includes("Rent"), "the big bill waits for the owner");

  const keys = (await req("GET", `/v1/companies/${co}/agent-keys`)).json.keys;
  assert.ok(keys[0].last_used_at, "check-in is recorded");
});

test("pausing or revoking stops the hosted agent", async () => {
  await req("POST", `/v1/companies/${co}/bills`, { payee_id: payee, amount: NGN(10_000), first_due: "2026-12-10", memo: "Paused" });
  await req("POST", `/v1/companies/${co}/pause`);
  const before = (await cs.payments(co)).length;
  await runHostedRounds(cs, () => {});
  assert.equal((await cs.payments(co)).length, before, "paused: nothing paid");
  await req("POST", `/v1/companies/${co}/unpause`);
  const keys = (await req("GET", `/v1/companies/${co}/agent-keys`)).json.keys;
  await req("DELETE", `/v1/companies/${co}/agent-keys/${keys[0].id}`);
  assert.equal((await cs.hostedAgents()).length, 0);
  await runHostedRounds(cs, () => {});
  assert.equal((await cs.payments(co)).length, before, "revoked: nothing paid");
});

test("unlinking Telegram clears the chat and is recorded", async () => {
  const code = (await req("POST", `/v1/companies/${co}/telegram-link`)).json.code as string;
  await cs.linkTelegram(code, "555");
  assert.equal((await cs.company(co)).telegram_chat_id, "555");
  const r = await req("DELETE", `/v1/companies/${co}/telegram`);
  assert.equal(r.status, 200);
  assert.equal(r.json.company.telegram_chat_id, null);
  assert.equal((await req("DELETE", `/v1/companies/${co}/telegram`)).status, 200, "unlinking twice is harmless");
});

test("/health answers the web app's origin (CORS), and nothing secret is in it", async () => {
  const api = createApi({ cs, verifyOwner: async () => null, webOrigin: "https://app.example", nowMs: () => clock });
  const res = await api.request("/health", { headers: { Origin: "https://app.example" } });
  assert.equal(res.headers.get("access-control-allow-origin"), "https://app.example");
  assert.deepEqual(Object.keys(await res.json()).sort(), ["ok", "provider"]);
});
