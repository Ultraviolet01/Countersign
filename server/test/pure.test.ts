import assert from "node:assert/strict";
import { test } from "node:test";
import { looksAlike, namesMatch } from "../src/names.ts";
import { decide, type PolicyInput } from "../src/policy.ts";
import { addMonths, dueAt, isValidPeriod, periodsBetween } from "../src/schedule.ts";

const d = (s: string) => new Date(s);

test("addMonths clamps to the end of short months and counts from the first date", () => {
  assert.equal(addMonths(d("2026-01-31T09:00:00Z"), 1).toISOString(), "2026-02-28T09:00:00.000Z");
  assert.equal(addMonths(d("2028-01-31T09:00:00Z"), 1).toISOString(), "2028-02-29T09:00:00.000Z");
  assert.equal(addMonths(d("2026-01-31T09:00:00Z"), 2).toISOString(), "2026-03-31T09:00:00.000Z");
  assert.equal(addMonths(d("2026-11-15T00:00:00Z"), 2).toISOString(), "2027-01-15T00:00:00.000Z");
  assert.equal(addMonths(d("2026-12-01T00:00:00Z"), 12).toISOString(), "2027-12-01T00:00:00.000Z");
});

test("periods: one-off has only period 0; limited recurring stops; open-ended goes on", () => {
  const once = { firstDue: d("2026-12-10T00:00:00Z"), intervalMonths: 0, periods: null };
  assert.equal(isValidPeriod(once, 0), true);
  assert.equal(isValidPeriod(once, 1), false);
  const three = { firstDue: d("2026-12-10T00:00:00Z"), intervalMonths: 1, periods: 3 };
  assert.equal(isValidPeriod(three, 2), true);
  assert.equal(isValidPeriod(three, 3), false);
  assert.equal(isValidPeriod(three, -1), false);
  assert.equal(isValidPeriod(three, 1.5), false);
  assert.equal(dueAt(three, 2).toISOString(), "2027-02-10T00:00:00.000Z");
  const monthly = { firstDue: d("2026-01-25T00:00:00Z"), intervalMonths: 1, periods: null };
  assert.deepEqual(periodsBetween(monthly, d("2026-11-01T00:00:00Z"), d("2027-01-01T00:00:00Z")), [10, 11]);
  assert.deepEqual(periodsBetween(three, d("2026-01-01T00:00:00Z"), d("2030-01-01T00:00:00Z")), [0, 1, 2]);
});

test("namesMatch: the bank's name for a business account", () => {
  assert.equal(namesMatch("Northwind Hosting", "NORTHWIND HOSTING LIMITED"), true);
  assert.equal(namesMatch("Adeola Properties", "ADEOLA PROPERTIES LTD"), true);
  assert.equal(namesMatch("BrightPath Internet", "BRIGHTPATH INTERNET SERVICES"), true);
  assert.equal(namesMatch("Funmilayo Adebayo", "ADEBAYO FUNMILAYO"), true); // order differs
  assert.equal(namesMatch("Funmilayo Adebayo", "ADEBAYO FUNMILAYO GRACE"), true); // middle name
  assert.equal(namesMatch("Lagos Power & Utilities", "LAGOS POWER AND UTILITIES"), true);
  // the scam: right business name on the invoice, someone else's account
  assert.equal(namesMatch("Northwind Hosting", "CHINEDU OKAFOR"), false);
  assert.equal(namesMatch("Northwind Hosting", "NORTHWIND"), true);
  assert.equal(namesMatch("Northwind Hosting", "SOUTHWIND CATERING"), false);
  assert.equal(namesMatch("Ltd", "LIMITED"), false); // nothing left to compare
});

test("looksAlike: a lookalike of a payee already on file", () => {
  assert.equal(looksAlike("Northwind Hosting", "Northwind Hosting Ltd"), true);
  assert.equal(looksAlike("Northwind Hosting", "Northwlnd Hosting"), true);
  assert.equal(looksAlike("Northwind Hosting", "N0rthwind Hosting"), true);
  assert.equal(looksAlike("Northwind Hosting", "Nortwind Hosting"), true);
  assert.equal(looksAlike("Northwind Hosting", "BrightPath Internet"), false);
  assert.equal(looksAlike("Ibrahim Musa", "Ibrahim Bello"), false);
});

const NOW = d("2026-12-10T10:00:00Z");
const base = (over: Partial<PolicyInput> = {}): PolicyInput => ({
  now: NOW,
  paused: false,
  limits: { perPaymentCap: 500_000_00, dailyCap: 1_000_000_00, cashBuffer: 200_000_00 },
  bill: { firstDue: d("2026-12-10T00:00:00Z"), intervalMonths: 1, periods: null, amount: 150_000_00, active: true },
  period: 0,
  payee: { status: "allowed", nameCheck: "match" },
  alreadyPaid: false,
  rejected: false,
  spentLast24h: 0,
  paymentsLast24h: 0,
  recentAmountsToPayee: [],
  balance: 2_000_000_00,
  ...over,
});

test("decide: pays a listed bill inside every limit", () => {
  assert.deepEqual(decide(base()).outcome, "pay");
  // early window: 3 days before due is fine, 4 is not
  assert.equal(decide(base({ bill: { ...base().bill!, firstDue: d("2026-12-13T09:00:00Z") } })).outcome, "pay");
  assert.equal(decide(base({ bill: { ...base().bill!, firstDue: d("2026-12-14T00:00:00Z") } })).reason, "not_due_yet");
});

test("decide: refusals nobody may pay", () => {
  assert.equal(decide(base({ paused: true })).reason, "paused");
  assert.equal(decide(base({ bill: null, payee: null })).reason, "no_such_bill");
  assert.equal(decide(base({ bill: { ...base().bill!, active: false } })).reason, "bill_cancelled");
  assert.equal(decide(base({ period: -1 })).reason, "bad_period");
  assert.equal(decide(base({ alreadyPaid: true })).reason, "already_paid");
  assert.equal(decide(base({ payee: { status: "blocked", nameCheck: "match" } })).reason, "payee_blocked");
  for (const over of [{ paused: true }, { bill: null, payee: null }, { alreadyPaid: true }, { period: 7.5 }]) {
    assert.equal(decide(base(over as Partial<PolicyInput>)).outcome, "refuse");
  }
});

test("decide: what goes to the owner, and why", () => {
  const cases: [Partial<PolicyInput>, string][] = [
    [{ payee: { status: "unknown", nameCheck: "match" } }, "new_payee"],
    [{ payee: { status: "allowed", nameCheck: "mismatch" } }, "name_mismatch"],
    [{ bill: { ...base().bill!, amount: 500_000_01 } }, "over_per_payment_cap"],
    [{ paymentsLast24h: 32 }, "too_many_payments"],
    [{ spentLast24h: 900_000_00 }, "over_daily_cap"],
    [{ recentAmountsToPayee: [100_000_00, 110_000_00, 120_000_00] }, "unusual_amount"], // 150k > 1.25 * 110k
    [{ balance: 100_000_00 }, "insufficient_balance"],
    [{ balance: 300_000_00 }, "below_cash_buffer"], // 300k - 150k < 200k
  ];
  for (const [over, reason] of cases) {
    const r = decide(base(over));
    assert.equal(r.outcome, "needs_owner", reason);
    assert.equal(r.reason, reason);
    assert.ok(r.message.length > 0);
  }
  // exactly at the limits is fine
  assert.equal(decide(base({ bill: { ...base().bill!, amount: 500_000_00 }, limits: { perPaymentCap: 500_000_00, dailyCap: 500_000_00, cashBuffer: 0 } })).outcome, "pay");
  assert.equal(decide(base({ recentAmountsToPayee: [120_000_00] })).outcome, "pay"); // 150k == 1.25 * 120k
  assert.equal(decide(base({ payee: { status: "allowed", nameCheck: "acknowledged" } })).outcome, "pay");
  assert.equal(decide(base({ payee: { status: "allowed", nameCheck: "unavailable" } })).outcome, "pay");
});

test("decide: a blocked payee is refused even when it is also over every limit", () => {
  const r = decide(base({ payee: { status: "blocked", nameCheck: "mismatch" }, bill: { ...base().bill!, amount: 9e12 }, balance: 0 }));
  assert.equal(r.outcome, "refuse");
  assert.equal(r.reason, "payee_blocked");
});
