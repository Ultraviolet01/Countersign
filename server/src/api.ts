import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { z, ZodError } from "zod";
import type { OwnerVerifier } from "./auth.ts";
import { banksFor } from "./banks.ts";
import { CURRENCIES, currencyCodes } from "./currency.ts";
import { billsFromTable, parseCsv, tableFromXlsx } from "./bill-import.ts";
import { buildReport, describe, lookups, reportSymbol, setReportCurrency, toXlsx, who } from "./report.ts";
import { AppError, badRequest } from "./errors.ts";
import type { InvoiceReader } from "./invoices.ts";
import { Countersign, HOSTED_LABEL, MAX_IMPORT_ROWS, type Company, type Payee, maskAccount } from "./service.ts";
import { line, prose } from "./text.ts";

type Env = { Variables: { company: Company; actor: string; tokenId: string; me: { userId: string; email: string | null } } };

const kobo = z.number().int().positive().max(1e14);
/** A bill period: 0 is the first due date. 1,200 months is a century of monthly bills. */
const periodNo = z.number().int().min(0).max(1200);
const limits = z.object({
  per_payment_cap: z.number().int().min(0).max(1e14),
  daily_cap: z.number().int().min(0).max(1e14),
  cash_buffer: z.number().int().min(0).max(1e14),
});
/** A due date as a real day between 2000 and 2100. */
const dueDate = z.coerce.date().min(new Date(Date.UTC(2000, 0, 1)), "Too early").max(new Date(Date.UTC(2100, 11, 31)), "Too late");

/** How big a request body may be. Spreadsheets and invoices are files; everything else is a little JSON. */
const KB = 1024;
function maxBody(path: string) {
  if (path.endsWith("/bills/import")) return 2 * 1024 * KB + 64 * KB;
  if (path.endsWith("/invoices/read")) return 8 * 1024 * KB + 64 * KB;
  if (path === "/v1/webhooks/payouts") return 256 * KB;
  return 64 * KB;
}

/** Invoice reading calls a paid model: at most this many reads per company per hour. */
export const INVOICE_READS_PER_HOUR = 30;

const toLimits = (l: z.infer<typeof limits>) => ({ perPaymentCap: l.per_payment_cap, dailyCap: l.daily_cap, cashBuffer: l.cash_buffer });

export interface ApiOptions {
  cs: Countersign;
  verifyOwner: OwnerVerifier;
  invoices?: InvoiceReader;
  webOrigin?: string;
  /** Clock for rate limits; defaults to Date.now. */
  nowMs?: () => number;
}

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const MAX_SHEET_BYTES = 2 * 1024 * 1024;
const day = (d: Date) => d.toISOString().slice(0, 10);
/** .xlsx files are zip archives: they start with "PK". */
const isXlsx = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b;
const billsTableFromText = (text: string) => parseCsv(text);

/** The report's date range from ?period= or ?from=&to= (UTC days, `to` inclusive). */
export function reportRange(period: string | undefined, from: string | undefined, to: string | undefined, now: Date): { from: Date | null; to: Date | null } {
  const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
  if (from || to) {
    const f = from ? new Date(`${ymd.parse(from)}T00:00:00Z`) : null;
    const t = to ? new Date(`${ymd.parse(to)}T23:59:59.999Z`) : null;
    if ((f && Number.isNaN(f.getTime())) || (t && Number.isNaN(t.getTime()))) throw badRequest("Not a date");
    if (f && t && f > t) throw badRequest("'from' is after 'to'");
    return { from: f, to: t };
  }
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  switch (period ?? "all") {
    case "all":
      return { from: null, to: null };
    case "month":
      return { from: new Date(Date.UTC(y, m, 1)), to: null };
    case "lastmonth":
      return { from: new Date(Date.UTC(y, m - 1, 1)), to: new Date(Date.UTC(y, m, 1) - 1) };
    case "30d":
      return { from: new Date(now.getTime() - 30 * 24 * 3600 * 1000), to: null };
    default:
      throw badRequest("period must be month, lastmonth, 30d or all");
  }
}

const bearer = (c: Context) => {
  const h = c.req.header("authorization") ?? "";
  return h.toLowerCase().startsWith("bearer ") ? h.slice(7).trim() : "";
};

export function createApi({ cs, verifyOwner, invoices, webOrigin, nowMs = Date.now }: ApiOptions) {
  const app = new Hono<Env>();

  // nosniff, no framing, no referrer leaks and the like on every answer; money data is never cached.
  app.use("*", secureHeaders({ crossOriginResourcePolicy: false }));
  app.use("/v1/*", async (c, next) => {
    await next();
    if (!c.res.headers.has("Cache-Control")) c.res.headers.set("Cache-Control", "no-store");
  });
  // Refuse oversized bodies before reading them, whether or not they say how big they are.
  app.use("/v1/*", (c, next) =>
    bodyLimit({ maxSize: maxBody(c.req.path), onError: (cc) => cc.json({ error: "too_large", message: "That request is too large." }, 413) })(c, next),
  );

  const corsOptions = { origin: webOrigin ? webOrigin.split(",") : "*", allowHeaders: ["Authorization", "Content-Type"], allowMethods: ["GET", "POST", "PATCH", "DELETE"] };
  app.use("/v1/*", cors(corsOptions));
  app.use("/health", cors(corsOptions)); // the app reads which payout provider is in use

  app.onError((err, c) => {
    if (err instanceof ZodError) return c.json({ error: "bad_request", message: "Invalid input", issues: err.issues }, 400);
    // c.req.json() on a body that isn't JSON.
    if (err instanceof SyntaxError) return c.json({ error: "bad_request", message: "The body is not valid JSON" }, 400);
    if (err instanceof AppError) {
      const body: Record<string, unknown> = { error: err.code, message: err.message, ...err.extra };
      return c.json(body, err.status as 400);
    }
    console.error(err);
    return c.json({ error: "internal", message: "Something went wrong" }, 500);
  });

  app.get("/health", (c) => c.json({ ok: true, provider: cs.provider.name }));

  /** A blank bill-import workbook with the right columns and one example line. */
  app.get("/v1/templates/bills.xlsx", async (c) => {
    const xlsx = await toXlsx(
      [{
        name: "Bills",
        columns: [
          { header: "payee", width: 26 }, { header: "bank", width: 18 }, { header: "account_number", width: 16 }, { header: "amount", width: 12 },
          { header: "due", width: 12 }, { header: "repeat", width: 12 }, { header: "periods", width: 9 }, { header: "memo", width: 30 }, { header: "critical", width: 9 },
        ],
        rows: [["Northwind Hosting", "GTBank", "0123456789", 45000, "2027-01-10", "monthly", null, "Web hosting", "no"]],
      }],
      { title: "Countersign bill import", created: new Date(0) },
    );
    return c.body(new Uint8Array(xlsx), 200, { "Content-Type": XLSX_TYPE, "Content-Disposition": 'attachment; filename="countersign-bills-template.xlsx"' });
  });

  /** Banks for the payee form. Public: it is the same list for everyone. */
  app.get("/v1/banks", (c) => c.json({ banks: banksFor(z.enum(currencyCodes).catch("NGN").parse(c.req.query("currency"))).map(({ code, name }) => ({ code, name })) }));
  /** The currencies a company can run in. */
  app.get("/v1/currencies", (c) => c.json({ currencies: CURRENCIES }));

  // ============================================================ webhooks

  app.post("/v1/webhooks/payouts", async (c) => {
    const raw = await c.req.text();
    const handled = await cs.handleWebhook(raw, c.req.raw.headers);
    // Always 200 for authentic events so the provider stops retrying; 401 otherwise.
    return handled ? c.json({ ok: true }) : c.json({ error: "unauthorized" }, 401);
  });

  // ============================================================ agent API

  const agent = new Hono<Env>();
  agent.use("*", async (c, next) => {
    const who = await cs.authenticateAgent(bearer(c));
    if (!who) return c.json({ error: "unauthorized", message: "Invalid or expired agent key" }, 401);
    c.set("company", await cs.company(who.companyId));
    c.set("tokenId", who.tokenId);
    c.set("actor", `agent:${who.tokenId}`);
    await next();
  });

  agent.get("/me", async (c) => {
    const co = c.get("company");
    return c.json({
      company: { id: co.id, name: co.name, paused: co.paused, currency: co.currency },
      limits: { per_payment_cap: co.per_payment_cap, daily_cap: co.daily_cap, cash_buffer: co.cash_buffer },
      balance: await cs.balance(co.currency),
      currency: co.currency,
    });
  });

  agent.get("/due", async (c) => {
    const days = z.coerce.number().int().min(1).max(60).default(14).parse(c.req.query("days") ?? undefined);
    const items = await cs.due(c.get("company").id, days);
    return c.json({ items: items.map(publicDueItem) });
  });

  agent.get("/check", async (c) => {
    const q = z.object({ bill_id: z.string().max(64), period: z.coerce.number().pipe(periodNo) }).parse(c.req.query());
    return c.json(await cs.check(c.get("company").id, q.bill_id, q.period));
  });

  const billPeriod = z.object({ bill_id: z.string().max(64), period: periodNo, note: prose(1000).default("") });

  agent.post("/pay", async (c) => {
    const b = billPeriod.parse(await c.req.json());
    const p = await cs.agentPay(c.get("company").id, c.get("tokenId"), b.bill_id, b.period, b.note);
    return c.json({ payment: p }, 201);
  });

  agent.post("/propose", async (c) => {
    const b = billPeriod.parse(await c.req.json());
    const p = await cs.agentPropose(c.get("company").id, c.get("tokenId"), b.bill_id, b.period, b.note);
    return c.json({ proposal: p }, 201);
  });

  app.route("/v1/agent", agent);

  // ============================================================ owner API

  const owner = new Hono<Env>();
  /** When each company last had invoices read, for the hourly cap. */
  const invoiceReads = new Map<string, number[]>();
  owner.use("*", async (c, next) => {
    const me = await verifyOwner(bearer(c));
    if (!me) return c.json({ error: "unauthorized", message: "Sign in again" }, 401);
    c.set("actor", `owner:${me.userId}`);
    c.set("me", me);
    await next();
  });
  const me = (c: Context<Env>) => c.get("me");

  owner.get("/companies", async (c) => c.json({ companies: await cs.companiesOf(me(c).userId) }));

  owner.post("/companies", async (c) => {
    const b = z.object({ name: line(120).pipe(z.string().min(1)), limits, currency: z.enum(currencyCodes).default("NGN") }).parse(await c.req.json());
    const co = await cs.createCompany(me(c).userId, me(c).email, b.name, toLimits(b.limits), b.currency);
    return c.json({ company: co }, 201);
  });

  // Everything under /companies/:id requires owning that company.
  owner.use("/companies/:id/*", async (c, next) => {
    c.set("company", await cs.ownedCompany(c.req.param("id")!, me(c).userId));
    await next();
  });
  owner.use("/companies/:id", async (c, next) => {
    c.set("company", await cs.ownedCompany(c.req.param("id")!, me(c).userId));
    await next();
  });

  const id = (c: Context<Env>) => c.get("company").id;
  const actor = (c: Context<Env>) => c.get("actor");

  owner.get("/companies/:id", async (c) => {
    const [balance, proposals] = await Promise.all([cs.balance(c.get("company").currency).catch(() => null), cs.proposals(id(c), "open")]);
    return c.json({ company: c.get("company"), balance, open_proposals: proposals.length });
  });

  owner.patch("/companies/:id", async (c) => {
    const b = z
      .object({ name: line(120).pipe(z.string().min(1)).optional(), limits: limits.partial().optional(), reason: prose(280).optional() })
      .parse(await c.req.json());
    const l = b.limits;
    const co = await cs.updateCompany(id(c), actor(c), {
      name: b.name,
      reason: b.reason,
      limits: l && { perPaymentCap: l.per_payment_cap, dailyCap: l.daily_cap, cashBuffer: l.cash_buffer },
    });
    return c.json({ company: co });
  });

  owner.post("/companies/:id/pause", async (c) => c.json({ company: await cs.setPaused(id(c), actor(c), true) }));
  owner.post("/companies/:id/unpause", async (c) => c.json({ company: await cs.setPaused(id(c), actor(c), false) }));

  owner.get("/companies/:id/payees", async (c) => c.json({ payees: (await cs.payees(id(c))).map(publicPayee) }));

  owner.post("/companies/:id/payees", async (c) => {
    const b = z
      .object({
        display_name: line(120).pipe(z.string().min(1)),
        bank_code: z.string().trim().max(10),
        account_number: z.string().trim().max(20),
        status: z.enum(["unknown", "allowed", "blocked"]).default("allowed"),
        acknowledge_name_mismatch: z.boolean().default(false),
        currency: z.enum(currencyCodes).optional(),
      })
      .parse(await c.req.json());
    const r = await cs.addPayee(id(c), actor(c), {
      currency: b.currency,
      displayName: b.display_name,
      bankCode: b.bank_code,
      accountNumber: b.account_number,
      status: b.status,
      acknowledgeNameMismatch: b.acknowledge_name_mismatch,
    });
    return c.json({ payee: publicPayee(r.payee), warnings: r.warnings }, 201);
  });

  owner.patch("/companies/:id/payees/:payeeId", async (c) => {
    const b = z.object({ status: z.enum(["unknown", "allowed", "blocked"]), acknowledge_name_mismatch: z.boolean().default(false) }).parse(await c.req.json());
    const p = await cs.setPayeeStatus(id(c), actor(c), c.req.param("payeeId"), b.status, b.acknowledge_name_mismatch);
    return c.json({ payee: publicPayee(p) });
  });

  /** Allow or block several payees at once. */
  owner.post("/companies/:id/payees/status", async (c) => {
    const b = z
      .object({ payee_ids: z.array(z.string().max(64)).min(1).max(MAX_IMPORT_ROWS), status: z.enum(["unknown", "allowed", "blocked"]), acknowledge_name_mismatch: z.boolean().default(false) })
      .parse(await c.req.json());
    const out = [];
    for (const pid of b.payee_ids) out.push(publicPayee(await cs.setPayeeStatus(id(c), actor(c), pid, b.status, b.acknowledge_name_mismatch)));
    return c.json({ payees: out });
  });

  owner.get("/companies/:id/bills", async (c) => c.json({ bills: await cs.bills(id(c)) }));

  owner.post("/companies/:id/bills", async (c) => {
    const b = z
      .object({
        payee_id: z.string().max(64),
        amount: kobo,
        first_due: dueDate,
        interval_months: z.number().int().min(0).max(24).default(0),
        periods: z.number().int().positive().max(1200).nullable().default(null),
        memo: line(200).default(""),
        critical: z.boolean().default(false),
        currency: z.enum(currencyCodes).optional(),
      })
      .parse(await c.req.json());
    const bill = await cs.addBill(id(c), actor(c), {
      currency: b.currency,
      payeeId: b.payee_id, amount: b.amount, firstDue: b.first_due, intervalMonths: b.interval_months, periods: b.periods, memo: b.memo, critical: b.critical,
    });
    return c.json({ bill }, 201);
  });

  /**
   * Many bills from a spreadsheet: an Excel workbook (.xlsx) or CSV, as a
   * multipart `file`, as the raw body, or as JSON {"csv": "..."}.
   * Every line is checked first; nothing is saved if any line is wrong.
   */
  owner.post("/companies/:id/bills/import", async (c) => {
    const type = c.req.header("content-type") ?? "";
    let table: string[][];
    if (type.includes("multipart/form-data")) {
      const file = (await c.req.formData()).get("file");
      if (!(file instanceof File)) throw badRequest("Send the spreadsheet as multipart field 'file'.");
      if (file.size > MAX_SHEET_BYTES) throw new AppError(413, "too_large", "Spreadsheets up to 2 MB.");
      const bytes = new Uint8Array(await file.arrayBuffer());
      table = isXlsx(bytes) ? await tableFromXlsx(bytes) : billsTableFromText(new TextDecoder().decode(bytes));
    } else if (type.includes("spreadsheetml")) {
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      if (bytes.length > MAX_SHEET_BYTES) throw new AppError(413, "too_large", "Spreadsheets up to 2 MB.");
      table = await tableFromXlsx(bytes);
    } else if (type.includes("application/json")) {
      table = billsTableFromText(z.object({ csv: z.string().max(MAX_SHEET_BYTES) }).parse(await c.req.json()).csv);
    } else {
      const text = await c.req.text();
      if (text.length > MAX_SHEET_BYTES) throw new AppError(413, "too_large", "Spreadsheets up to 2 MB.");
      table = billsTableFromText(text);
    }
    const { rows, problems } = billsFromTable(table);
    if (problems.length) throw badRequest("Some lines are not valid", { problems });
    const results = await cs.importBills(id(c), actor(c), rows);
    return c.json({ imported: results.length, results }, 201);
  });

  /** Reopen a bill period the owner rejected, so the agent may pay or propose it again. */
  owner.post("/companies/:id/bills/:billId/periods/:period/reopen", async (c) => {
    const period = z.coerce.number().pipe(periodNo).parse(c.req.param("period"));
    const b = z.object({ note: prose(500).default("") }).parse(await c.req.json().catch(() => ({})));
    return c.json(await cs.reopenPeriod(id(c), actor(c), c.req.param("billId"), period, b.note));
  });

  owner.delete("/companies/:id/bills/:billId", async (c) => c.json({ bill: await cs.cancelBill(id(c), actor(c), c.req.param("billId")) }));

  owner.get("/companies/:id/due", async (c) => {
    const days = z.coerce.number().int().min(1).max(60).default(14).parse(c.req.query("days") ?? undefined);
    return c.json({ items: (await cs.due(id(c), days)).map(publicDueItem) });
  });

  /** The next days of bills against today's balance, and the first day it would dip under the cash buffer. */
  owner.get("/companies/:id/forecast", async (c) => {
    const days = z.coerce.number().int().min(1).max(60).default(14).parse(c.req.query("days") ?? undefined);
    const f = await cs.forecast(id(c), days);
    const day = (d: (typeof f.days)[number]) => ({
      date: d.date, out: d.out, balance_after: d.balanceAfter,
      bills: d.bills.map((b) => ({ bill_id: b.billId, period: b.period, payee: b.payee, memo: b.memo, amount: b.amount, critical: b.critical, due_at: b.dueAt })),
    });
    return c.json({ balance: f.balance, cash_buffer: f.cashBuffer, days: f.days.map(day), shortfall: f.shortfall && day(f.shortfall) });
  });

  /** Every rule for one bill period, one by one, as the Approvals screen shows them. */
  owner.get("/companies/:id/bills/:billId/periods/:period/checks", async (c) => {
    const period = z.coerce.number().pipe(periodNo).parse(c.req.param("period"));
    return c.json(await cs.checkList(id(c), c.req.param("billId"), period));
  });

  /**
   * The audit log in words: what happened, the rule checked, who decided.
   * ?period=month|lastmonth|30d|all or ?from=&to=, like the report.
   */
  owner.get("/companies/:id/activity", async (c) => {
    const range = reportRange(c.req.query("period") ?? "30d", c.req.query("from"), c.req.query("to"), cs.now());
    const [payees, bills, entries] = await Promise.all([cs.payees(id(c)), cs.bills(id(c)), cs.auditLog(id(c), 5000)]);
    const look = lookups(payees, bills);
    setReportCurrency(c.get("company").currency);
    const from = range.from?.getTime() ?? -Infinity;
    const to = range.to?.getTime() ?? Infinity;
    const items = [];
    for (const e of entries) {
      if (e.at.getTime() < from || e.at.getTime() > to) continue;
      const d = describe(e, look);
      if (!d) continue;
      const detail = (e.detail ?? {}) as Record<string, unknown>;
      items.push({
        id: e.id, at: e.at, action: e.action, type: d.type, what: d.what, amount: d.amount, currency: d.currency ?? c.get("company").currency, outcome: d.outcome,
        decided_by: who(e.actor), rule: d.rule, explanation: d.explanation, reference: d.ref,
        proposal_id: (detail.proposalId as string | undefined) ?? null,
      });
    }
    return c.json({ items });
  });

  /** The "Get started" checklist. */
  owner.get("/companies/:id/setup", async (c) => c.json(await cs.setup(id(c))));

  owner.get("/companies/:id/proposals", async (c) => {
    const status = z.enum(["open", "approved", "rejected", "closed"]).optional().parse(c.req.query("status") ?? undefined);
    return c.json({ proposals: await cs.proposals(id(c), status) });
  });

  owner.post("/companies/:id/proposals/:proposalId/approve", async (c) => {
    const b = z.object({ note: prose(500).default("") }).parse(await c.req.json().catch(() => ({})));
    return c.json({ payment: await cs.approve(id(c), actor(c), c.req.param("proposalId"), b.note) }, 201);
  });

  owner.post("/companies/:id/proposals/:proposalId/reject", async (c) => {
    const b = z.object({ note: prose(500).default(""), block_payee: z.boolean().default(false) }).parse(await c.req.json().catch(() => ({})));
    return c.json({ proposal: await cs.reject(id(c), actor(c), c.req.param("proposalId"), b.note, b.block_payee) });
  });

  owner.get("/companies/:id/payments", async (c) => c.json({ payments: await cs.payments(id(c)) }));
  owner.get("/companies/:id/audit", async (c) => c.json({ entries: await cs.auditLog(id(c)) }));

  /**
   * The treasury report as an Excel workbook: Summary, Activity, Ledger,
   * Upcoming, Forecast, Payees, Bills, Rule changes and Accounts.
   * ?period=month|lastmonth|30d|all, or ?from=YYYY-MM-DD&to=YYYY-MM-DD.
   */
  owner.get("/companies/:id/reports/treasury.xlsx", async (c) => {
    const range = reportRange(c.req.query("period"), c.req.query("from"), c.req.query("to"), cs.now());
    const data = await cs.reportData(id(c), range);
    const xlsx = await toXlsx(buildReport(data), { title: `Countersign treasury report: ${data.company.name}`, created: data.generatedAt, symbol: reportSymbol(data.company.currency) });
    const slug = data.company.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "company";
    const span = range.from || range.to ? `${range.from ? day(range.from) : "start"}-to-${range.to ? day(range.to) : "present"}` : "all-time";
    return c.body(new Uint8Array(xlsx), 200, {
      "Content-Type": XLSX_TYPE,
      "Content-Disposition": `attachment; filename="countersign-${slug}-${span}.xlsx"`,
    });
  });

  owner.get("/companies/:id/agent-keys", async (c) => c.json({ keys: await cs.agentTokens(id(c)) }));
  owner.post("/companies/:id/agent-keys", async (c) => {
    const b = z.object({ label: line(60).default("agent"), days: z.number().int().min(1).max(365).default(30), hosted: z.boolean().default(false) }).parse(await c.req.json().catch(() => ({})));
    // A hosted agent runs inside Countersign: its key is never shown and never leaves the server.
    const t = await cs.createAgentToken(id(c), actor(c), b.hosted ? HOSTED_LABEL : b.label, b.hosted ? Math.max(b.days, 90) : b.days);
    if (b.hosted) return c.json({ id: t.id, token: null, hosted: true, expires_at: t.expiresAt, note: "Countersign runs the agent for you. There is no key to store." }, 201);
    return c.json({ id: t.id, token: t.token, expires_at: t.expiresAt, note: "Shown once. Store it as the agent's COUNTERSIGN_AGENT_KEY." }, 201);
  });
  owner.delete("/companies/:id/agent-keys/:keyId", async (c) => {
    await cs.revokeAgentToken(id(c), actor(c), c.req.param("keyId"));
    return c.json({ ok: true });
  });

  owner.delete("/companies/:id/telegram", async (c) => c.json({ company: await cs.unlinkTelegram(id(c), actor(c)) }));

  owner.post("/companies/:id/telegram-link", async (c) => {
    const code = await cs.createTelegramLinkCode(id(c), actor(c));
    return c.json({ code, expires_in_minutes: 15, instructions: `Send /link ${code} to the Countersign bot on Telegram.` }, 201);
  });

  /** Read an invoice photo or PDF into a draft bill. Nothing is saved: the owner checks and submits it. */
  owner.post("/companies/:id/invoices/read", async (c) => {
    if (!invoices) throw new AppError(503, "invoice_reader_off", "Invoice reading is not configured (set ANTHROPIC_API_KEY).");
    const now = nowMs();
    const recent = (invoiceReads.get(id(c)) ?? []).filter((t) => t > now - 3600_000);
    if (recent.length >= INVOICE_READS_PER_HOUR) {
      throw new AppError(429, "too_many_requests", `At most ${INVOICE_READS_PER_HOUR} invoices an hour. Try again later, or type the bill in.`);
    }
    invoiceReads.set(id(c), [...recent, now]);
    const form = await c.req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new AppError(400, "bad_request", "Send the invoice as multipart field 'file'.");
    if (file.size > 8 * 1024 * 1024) throw new AppError(413, "too_large", "Invoices up to 8 MB.");
    const draft = await invoices.read(new Uint8Array(await file.arrayBuffer()), file.type, c.get("company").currency);
    return c.json({ draft });
  });

  app.route("/v1", owner);
  return app;
}

// ---------------------------------------------------------------- views

/** Owners see their payees' full details, except the provider's internal recipient id. */
const publicPayee = (p: Payee) => {
  const { recipient_ref: _r, ...rest } = p;
  return { ...rest, account_number_masked: maskAccount(p.account_number) };
};

export const publicDueItem = (i: Awaited<ReturnType<Countersign["due"]>>[number]) => ({
  bill_id: i.bill.id,
  period: i.period,
  due_at: i.dueAt,
  amount: i.bill.amount,
  currency: i.bill.currency,
  memo: i.bill.memo,
  critical: i.bill.critical,
  source: i.bill.source,
  payee: {
    id: i.payee.id,
    name: i.payee.display_name,
    bank_name_on_account: i.payee.resolved_name,
    name_check: i.payee.name_check,
    status: i.payee.status,
    account: maskAccount(i.payee.account_number),
  },
  decision: i.decision,
  open_proposal_id: i.openProposalId,
});

