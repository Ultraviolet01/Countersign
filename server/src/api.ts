import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { z, ZodError } from "zod";
import type { OwnerVerifier } from "./auth.ts";
import { NIGERIAN_BANKS } from "./banks.ts";
import { billsFromCsv, toCsv } from "./csv.ts";
import { AppError, badRequest } from "./errors.ts";
import type { InvoiceReader } from "./invoices.ts";
import { Countersign, MAX_IMPORT_ROWS, type Company, type Payee, maskAccount } from "./service.ts";

type Env = { Variables: { company: Company; actor: string; tokenId: string; me: { userId: string; email: string | null } } };

const kobo = z.number().int().positive().max(1e14);
/** A bill period: 0 is the first due date. 1,200 months is a century of monthly bills. */
const periodNo = z.number().int().min(0).max(1200);
const limits = z.object({
  per_payment_cap: z.number().int().min(0).max(1e14),
  daily_cap: z.number().int().min(0).max(1e14),
  cash_buffer: z.number().int().min(0).max(1e14),
});
const toLimits = (l: z.infer<typeof limits>) => ({ perPaymentCap: l.per_payment_cap, dailyCap: l.daily_cap, cashBuffer: l.cash_buffer });

export interface ApiOptions {
  cs: Countersign;
  verifyOwner: OwnerVerifier;
  invoices?: InvoiceReader;
  webOrigin?: string;
}

const bearer = (c: Context) => {
  const h = c.req.header("authorization") ?? "";
  return h.toLowerCase().startsWith("bearer ") ? h.slice(7).trim() : "";
};

export function createApi({ cs, verifyOwner, invoices, webOrigin }: ApiOptions) {
  const app = new Hono<Env>();

  app.use("/v1/*", cors({ origin: webOrigin ? webOrigin.split(",") : "*", allowHeaders: ["Authorization", "Content-Type"], allowMethods: ["GET", "POST", "PATCH", "DELETE"] }));

  app.onError((err, c) => {
    if (err instanceof ZodError) return c.json({ error: "bad_request", message: "Invalid input", issues: err.issues }, 400);
    if (err instanceof AppError) {
      const body: Record<string, unknown> = { error: err.code, message: err.message, ...err.extra };
      return c.json(body, err.status as 400);
    }
    console.error(err);
    return c.json({ error: "internal", message: "Something went wrong" }, 500);
  });

  app.get("/health", (c) => c.json({ ok: true, provider: cs.provider.name }));

  /** Banks for the payee form. Public: it is the same list for everyone. */
  app.get("/v1/banks", (c) => c.json({ banks: NIGERIAN_BANKS.map(({ code, name }) => ({ code, name })) }));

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
      company: { id: co.id, name: co.name, paused: co.paused },
      limits: { per_payment_cap: co.per_payment_cap, daily_cap: co.daily_cap, cash_buffer: co.cash_buffer },
      balance: await cs.balance(),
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

  const billPeriod = z.object({ bill_id: z.string().max(64), period: periodNo, note: z.string().max(1000).default("") });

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
    const b = z.object({ name: z.string().trim().min(1).max(120), limits }).parse(await c.req.json());
    const co = await cs.createCompany(me(c).userId, me(c).email, b.name, toLimits(b.limits));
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
    const [balance, proposals] = await Promise.all([cs.balance().catch(() => null), cs.proposals(id(c), "open")]);
    return c.json({ company: c.get("company"), balance, open_proposals: proposals.length });
  });

  owner.patch("/companies/:id", async (c) => {
    const b = z
      .object({ name: z.string().trim().min(1).max(120).optional(), limits: limits.partial().optional(), reason: z.string().max(280).optional() })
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
        display_name: z.string().trim().min(1).max(120),
        bank_code: z.string().trim(),
        account_number: z.string().trim(),
        status: z.enum(["unknown", "allowed", "blocked"]).default("allowed"),
        acknowledge_name_mismatch: z.boolean().default(false),
      })
      .parse(await c.req.json());
    const r = await cs.addPayee(id(c), actor(c), {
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
      .object({ payee_ids: z.array(z.string()).min(1).max(MAX_IMPORT_ROWS), status: z.enum(["unknown", "allowed", "blocked"]), acknowledge_name_mismatch: z.boolean().default(false) })
      .parse(await c.req.json());
    const out = [];
    for (const pid of b.payee_ids) out.push(publicPayee(await cs.setPayeeStatus(id(c), actor(c), pid, b.status, b.acknowledge_name_mismatch)));
    return c.json({ payees: out });
  });

  owner.get("/companies/:id/bills", async (c) => c.json({ bills: await cs.bills(id(c)) }));

  owner.post("/companies/:id/bills", async (c) => {
    const b = z
      .object({
        payee_id: z.string(),
        amount: kobo,
        first_due: z.coerce.date(),
        interval_months: z.number().int().min(0).max(24).default(0),
        periods: z.number().int().positive().max(1200).nullable().default(null),
        memo: z.string().max(200).default(""),
        critical: z.boolean().default(false),
      })
      .parse(await c.req.json());
    const bill = await cs.addBill(id(c), actor(c), {
      payeeId: b.payee_id, amount: b.amount, firstDue: b.first_due, intervalMonths: b.interval_months, periods: b.periods, memo: b.memo, critical: b.critical,
    });
    return c.json({ bill }, 201);
  });

  /**
   * Many bills from a spreadsheet: send the CSV as text/csv, or JSON {"csv": "..."}.
   * Every line is checked first; nothing is saved if any line is wrong.
   */
  owner.post("/companies/:id/bills/import", async (c) => {
    const type = c.req.header("content-type") ?? "";
    const text = type.includes("application/json")
      ? z.object({ csv: z.string().max(200_000) }).parse(await c.req.json()).csv
      : await c.req.text();
    if (text.length > 200_000) throw new AppError(413, "too_large", "Up to 200 KB of CSV.");
    const { rows, problems } = billsFromCsv(text);
    if (problems.length) throw badRequest("Some lines are not valid", { problems });
    const results = await cs.importBills(id(c), actor(c), rows);
    return c.json({ imported: results.length, results }, 201);
  });

  /** Reopen a bill period the owner rejected, so the agent may pay or propose it again. */
  owner.post("/companies/:id/bills/:billId/periods/:period/reopen", async (c) => {
    const period = z.coerce.number().pipe(periodNo).parse(c.req.param("period"));
    const b = z.object({ note: z.string().max(500).default("") }).parse(await c.req.json().catch(() => ({})));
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

  /** The "Get started" checklist. */
  owner.get("/companies/:id/setup", async (c) => c.json(await cs.setup(id(c))));

  owner.get("/companies/:id/proposals", async (c) => {
    const status = z.enum(["open", "approved", "rejected", "closed"]).optional().parse(c.req.query("status") ?? undefined);
    return c.json({ proposals: await cs.proposals(id(c), status) });
  });

  owner.post("/companies/:id/proposals/:proposalId/approve", async (c) => {
    const b = z.object({ note: z.string().max(500).default("") }).parse(await c.req.json().catch(() => ({})));
    return c.json({ payment: await cs.approve(id(c), actor(c), c.req.param("proposalId"), b.note) }, 201);
  });

  owner.post("/companies/:id/proposals/:proposalId/reject", async (c) => {
    const b = z.object({ note: z.string().max(500).default(""), block_payee: z.boolean().default(false) }).parse(await c.req.json().catch(() => ({})));
    return c.json({ proposal: await cs.reject(id(c), actor(c), c.req.param("proposalId"), b.note, b.block_payee) });
  });

  owner.get("/companies/:id/payments", async (c) => c.json({ payments: await cs.payments(id(c)) }));
  owner.get("/companies/:id/audit", async (c) => c.json({ entries: await cs.auditLog(id(c)) }));

  // Spreadsheet exports for the accountant.
  const csvFile = (c: Context<Env>, name: string, body: string) =>
    c.body(body, 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"` });
  owner.get("/companies/:id/exports/payments.csv", async (c) => {
    const rows = await cs.payments(id(c), 10_000);
    return csvFile(c, "payments.csv", toCsv(
      ["date", "payee", "memo", "amount_naira", "status", "paid_by", "period", "reference", "failure_reason"],
      rows.map((p) => [p.created_at, p.payee_name, p.memo, (p.amount / 100).toFixed(2), p.status, p.paid_by, p.period, p.reference, p.failure_reason ?? ""]),
    ));
  });
  owner.get("/companies/:id/exports/audit.csv", async (c) => {
    const rows = await cs.auditLog(id(c), 10_000);
    return csvFile(c, "audit.csv", toCsv(["id", "at", "actor", "action", "detail"], rows.map((r) => [r.id, r.at, r.actor, r.action, r.detail])));
  });

  owner.get("/companies/:id/agent-keys", async (c) => c.json({ keys: await cs.agentTokens(id(c)) }));
  owner.post("/companies/:id/agent-keys", async (c) => {
    const b = z.object({ label: z.string().max(60).default("agent"), days: z.number().int().min(1).max(365).default(30) }).parse(await c.req.json().catch(() => ({})));
    const t = await cs.createAgentToken(id(c), actor(c), b.label, b.days);
    return c.json({ id: t.id, token: t.token, expires_at: t.expiresAt, note: "Shown once. Store it as the agent's COUNTERSIGN_AGENT_KEY." }, 201);
  });
  owner.delete("/companies/:id/agent-keys/:keyId", async (c) => {
    await cs.revokeAgentToken(id(c), actor(c), c.req.param("keyId"));
    return c.json({ ok: true });
  });

  owner.post("/companies/:id/telegram-link", async (c) => {
    const code = await cs.createTelegramLinkCode(id(c), actor(c));
    return c.json({ code, expires_in_minutes: 15, instructions: `Send /link ${code} to the Countersign bot on Telegram.` }, 201);
  });

  /** Read an invoice photo or PDF into a draft bill. Nothing is saved: the owner checks and submits it. */
  owner.post("/companies/:id/invoices/read", async (c) => {
    if (!invoices) throw new AppError(503, "invoice_reader_off", "Invoice reading is not configured (set ANTHROPIC_API_KEY).");
    const form = await c.req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new AppError(400, "bad_request", "Send the invoice as multipart field 'file'.");
    if (file.size > 8 * 1024 * 1024) throw new AppError(413, "too_large", "Invoices up to 8 MB.");
    const draft = await invoices.read(new Uint8Array(await file.arrayBuffer()), file.type);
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

const publicDueItem = (i: Awaited<ReturnType<Countersign["due"]>>[number]) => ({
  bill_id: i.bill.id,
  period: i.period,
  due_at: i.dueAt,
  amount: i.bill.amount,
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

