import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Db, Sql } from "./db/index.ts";
import { AppError, PolicyRefusal, badRequest, conflict, isUniqueViolation, notFound } from "./errors.ts";
import { looksAlike, namesMatch } from "./names.ts";
import { accountOk, accountRule, bankCodeOk, bankRule, DEFAULT_CURRENCY, money } from "./currency.ts";
import { checks, decide, type Decision, type Limits, type PolicyInput } from "./policy.ts";
import { TransferRejected, type Provider, type TransferStatus } from "./providers/types.ts";
import type { ReportData } from "./report.ts";
import { dueAt, periodsBetween, type Schedule } from "./schedule.ts";
import { hasHidden, isUuid } from "./text.ts";

export { isUuid };

/** Ceilings that stop one account from filling the database. Far above any real small business. */
export const MAX_COMPANIES_PER_OWNER = 20;
export const MAX_PAYEES = 1000;
export const MAX_BILLS = 5000;

// ------------------------------------------------------------------ rows

export interface Company {
  id: string;
  name: string;
  owner_user_id: string;
  owner_email: string | null;
  per_payment_cap: number;
  daily_cap: number;
  cash_buffer: number;
  currency: string;
  paused: boolean;
  telegram_chat_id: string | null;
  created_at: Date;
}

export type PayeeStatus = "unknown" | "allowed" | "blocked";
export type NameCheck = "match" | "mismatch" | "acknowledged" | "unavailable";

export interface Payee {
  id: string;
  company_id: string;
  display_name: string;
  bank_code: string;
  account_number: string;
  resolved_name: string | null;
  name_check: NameCheck;
  status: PayeeStatus;
  recipient_ref: string | null;
  created_at: Date;
}

export interface Bill {
  id: string;
  company_id: string;
  payee_id: string;
  amount: number;
  first_due: Date;
  interval_months: number;
  periods: number | null;
  memo: string;
  critical: boolean;
  active: boolean;
  source: string;
  currency: string;
  created_at: Date;
}

export interface Payment {
  id: string;
  company_id: string;
  bill_id: string;
  period: number;
  payee_id: string;
  amount: number;
  paid_by: "agent" | "owner";
  proposal_id: string | null;
  reference: string;
  status: TransferStatus;
  provider_status: string | null;
  note: string;
  failure_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface Proposal {
  id: string;
  company_id: string;
  bill_id: string;
  period: number;
  reason_code: string;
  note: string;
  status: "open" | "approved" | "rejected" | "closed";
  decided_by: string | null;
  decision_note: string | null;
  created_at: Date;
  decided_at: Date | null;
}

export interface DueItem {
  bill: Bill;
  payee: Payee;
  period: number;
  dueAt: Date;
  decision: Decision;
  openProposalId: string | null;
}

export interface PayeeWarning {
  code: "name_mismatch" | "name_unavailable" | "lookalike";
  message: string;
}

/** Who did something, for the audit log: owner:<id>, agent:<token id>, telegram:<chat>, system. */
export type Actor = string;

const scheduleOf = (b: Bill): Schedule => ({ firstDue: b.first_due, intervalMonths: b.interval_months, periods: b.periods });
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
/** Provider-safe reference: lowercase letters, digits and underscores, 35 characters. */
const newReference = () => "cs_" + randomUUID().replace(/-/g, "");

export const HOSTED_LABEL = "hosted";

export class Countersign {
  constructor(
    readonly db: Db,
    readonly provider: Provider,
    readonly now: () => Date = () => new Date(),
    /** Called after anything the owner should hear about (Telegram alerts). */
    readonly notify: (companyId: string, event: NotifyEvent) => Promise<void> = async () => {},
  ) {}

  // ============================================================ companies

  async createCompany(ownerUserId: string, ownerEmail: string | null, name: string, limits: Limits, currency: string = DEFAULT_CURRENCY): Promise<Company> {
    if (hasHidden(name)) throw badRequest("Remove hidden or control characters from the name");
    return this.db.tx(async (sql) => {
      const [n] = await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM companies WHERE owner_user_id = $1`, [ownerUserId]);
      if (n!.n >= MAX_COMPANIES_PER_OWNER) throw conflict("too_many_companies", `One account can have at most ${MAX_COMPANIES_PER_OWNER} companies.`);
      const [c] = await sql.query<Company>(
        `INSERT INTO companies (name, owner_user_id, owner_email, per_payment_cap, daily_cap, cash_buffer, currency)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [name, ownerUserId, ownerEmail, limits.perPaymentCap, limits.dailyCap, limits.cashBuffer, currency],
      );
      await audit(sql, c!.id, `owner:${ownerUserId}`, "company_created", { name, limits, currency });
      return c!;
    });
  }

  async companiesOf(ownerUserId: string) {
    return this.db.query<Company>(`SELECT * FROM companies WHERE owner_user_id = $1 ORDER BY created_at`, [ownerUserId]);
  }

  async company(companyId: string): Promise<Company> {
    const [c] = await this.db.query<Company>(`SELECT * FROM companies WHERE id = $1`, [companyId]);
    if (!c) throw notFound("Company");
    return c;
  }

  /** The company, if `ownerUserId` owns it. Not-found otherwise, so ids do not leak. */
  async ownedCompany(companyId: string, ownerUserId: string): Promise<Company> {
    if (!isUuid(companyId)) throw notFound("Company");
    const [c] = await this.db.query<Company>(`SELECT * FROM companies WHERE id = $1 AND owner_user_id = $2`, [companyId, ownerUserId]);
    if (!c) throw notFound("Company");
    return c;
  }

  async updateCompany(companyId: string, actor: Actor, patch: { name?: string; limits?: Partial<Limits>; reason?: string }) {
    return this.db.tx(async (sql) => {
      const [before] = await sql.query<Company>(`SELECT * FROM companies WHERE id = $1 FOR UPDATE`, [companyId]);
      if (!before) throw notFound("Company");
      const [c] = await sql.query<Company>(
        `UPDATE companies SET
           name = COALESCE($2, name),
           per_payment_cap = COALESCE($3, per_payment_cap),
           daily_cap = COALESCE($4, daily_cap),
           cash_buffer = COALESCE($5, cash_buffer)
         WHERE id = $1 RETURNING *`,
        [companyId, patch.name ?? null, patch.limits?.perPaymentCap ?? null, patch.limits?.dailyCap ?? null, patch.limits?.cashBuffer ?? null],
      );
      if (!c) throw notFound("Company");
      // Old and new values side by side, so a raised limit is never a mystery later.
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      for (const k of ["name", "per_payment_cap", "daily_cap", "cash_buffer"] as const) {
        if (before[k] !== c[k]) changes[k] = { from: before[k], to: c[k] };
      }
      await audit(sql, companyId, actor, "company_updated", { changes, reason: patch.reason ?? "" });
      return c;
    });
  }

  async setPaused(companyId: string, actor: Actor, paused: boolean) {
    return this.db.tx(async (sql) => {
      const [c] = await sql.query<Company>(`UPDATE companies SET paused = $2 WHERE id = $1 RETURNING *`, [companyId, paused]);
      if (!c) throw notFound("Company");
      await audit(sql, companyId, actor, paused ? "paused" : "unpaused", {});
      return c;
    });
  }

  async balance(currency: string = DEFAULT_CURRENCY): Promise<number> {
    return this.provider.getBalance(currency);
  }

  // =============================================================== payees

  /**
   * Add a payee. The bank's name for the account is looked up and compared
   * with the name the owner (or the invoice) gave, and with payees already on
   * file, so "Northwind Hosting" at a stranger's account stands out.
   */
  async addPayee(
    companyId: string,
    actor: Actor,
    input: { displayName: string; bankCode: string; accountNumber: string; status?: PayeeStatus; acknowledgeNameMismatch?: boolean; currency?: string },
  ): Promise<{ payee: Payee; warnings: PayeeWarning[] }> {
    const displayName = input.displayName.trim();
    const bankCode = input.bankCode.trim();
    const accountNumber = input.accountNumber.trim();
    if (!displayName) throw badRequest("Payee name is required");
    if (displayName.length > 120) throw badRequest("Payee name is too long");
    if (hasHidden(displayName)) throw badRequest("Remove hidden or control characters from the payee name");
    const cur = input.currency ?? (await this.company(companyId)).currency;
    if (!accountOk(cur, accountNumber)) throw badRequest(accountRule(cur));
    if (!bankCodeOk(cur, bankCode)) throw badRequest(bankRule(cur));

    const resolved = await this.provider.resolveAccount(bankCode, accountNumber).catch(() => null);
    const warnings: PayeeWarning[] = [];
    let nameCheck: NameCheck;
    if (resolved === null) {
      nameCheck = "unavailable";
      warnings.push({ code: "name_unavailable", message: "The bank did not return a name for this account." });
    } else if (namesMatch(displayName, resolved)) {
      nameCheck = "match";
    } else {
      nameCheck = input.acknowledgeNameMismatch ? "acknowledged" : "mismatch";
      warnings.push({ code: "name_mismatch", message: `The bank says this account belongs to ${resolved}, not ${displayName}.` });
    }

    const others = await this.db.query<Payee>(`SELECT * FROM payees WHERE company_id = $1`, [companyId]);
    if (others.length >= MAX_PAYEES) throw conflict("too_many_payees", `A company can have at most ${MAX_PAYEES} payees.`);
    for (const o of others) {
      const sameAccount = o.bank_code === bankCode && o.account_number === accountNumber;
      if (!sameAccount && looksAlike(o.display_name, displayName)) {
        warnings.push({
          code: "lookalike",
          message: `You already pay ${o.display_name} at ${o.bank_code}/${maskAccount(o.account_number)}. This is a different account.`,
        });
      }
    }

    const status = input.status ?? "allowed";
    return this.db.tx(async (sql) => {
      try {
        const [p] = await sql.query<Payee>(
          `INSERT INTO payees (company_id, display_name, bank_code, account_number, resolved_name, name_check, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
          [companyId, displayName, bankCode, accountNumber, resolved, nameCheck, status],
        );
        await audit(sql, companyId, actor, "payee_added", {
          payeeId: p!.id, displayName, bankCode, account: maskAccount(accountNumber), resolvedName: resolved, nameCheck, status,
          warnings: warnings.map((w) => w.code),
        });
        return { payee: p!, warnings };
      } catch (e) {
        if (isUniqueViolation(e)) throw conflict("payee_exists", "This account is already a payee.");
        throw e;
      }
    });
  }

  async setPayeeStatus(companyId: string, actor: Actor, payeeId: string, status: PayeeStatus, acknowledgeNameMismatch = false) {
    if (!isUuid(payeeId)) throw notFound("Payee");
    return this.db.tx(async (sql) => {
      const [p] = await sql.query<Payee>(
        `UPDATE payees SET status = $3,
           name_check = CASE WHEN $4 AND name_check = 'mismatch' THEN 'acknowledged' ELSE name_check END
         WHERE id = $1 AND company_id = $2 RETURNING *`,
        [payeeId, companyId, status, acknowledgeNameMismatch],
      );
      if (!p) throw notFound("Payee");
      await audit(sql, companyId, actor, `payee_${status}`, { payeeId, acknowledgeNameMismatch });
      if (status === "blocked") {
        // A blocked payee's open proposals can never be paid: close them.
        await sql.query(
          `UPDATE proposals SET status = 'closed', decided_by = $3, decision_note = 'payee blocked', decided_at = now()
           WHERE company_id = $1 AND status = 'open' AND bill_id IN (SELECT id FROM bills WHERE payee_id = $2)`,
          [companyId, payeeId, actor],
        );
      }
      return p;
    });
  }

  async payees(companyId: string) {
    return this.db.query<Payee>(`SELECT * FROM payees WHERE company_id = $1 ORDER BY display_name`, [companyId]);
  }

  // ================================================================ bills

  async addBill(
    companyId: string,
    actor: Actor,
    input: { payeeId: string; amount: number; firstDue: Date; intervalMonths?: number; periods?: number | null; memo?: string; critical?: boolean; source?: string; currency?: string },
  ): Promise<Bill> {
    if (!Number.isInteger(input.amount) || input.amount <= 0) throw badRequest("Amount must be a positive whole number of minor units (kobo, cents)");
    if (!isUuid(input.payeeId)) throw notFound("Payee");
    if (hasHidden(input.memo ?? "")) throw badRequest("Remove hidden or control characters from the memo");
    const due = input.firstDue.getTime();
    if (!(due >= Date.UTC(2000, 0, 1) && due < Date.UTC(2101, 0, 1))) throw badRequest("The first due date must be between 2000 and 2100");
    const interval = input.intervalMonths ?? 0;
    const periods = interval === 0 ? null : (input.periods ?? null);
    return this.db.tx(async (sql) => {
      const [payee] = await sql.query<Payee>(`SELECT * FROM payees WHERE id = $1 AND company_id = $2`, [input.payeeId, companyId]);
      if (!payee) throw notFound("Payee");
      const [n] = await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM bills WHERE company_id = $1`, [companyId]);
      if (n!.n >= MAX_BILLS) throw conflict("too_many_bills", `A company can have at most ${MAX_BILLS} bills.`);
      const [co] = await sql.query<Company>(`SELECT currency FROM companies WHERE id = $1`, [companyId]);
      const currency = input.currency ?? co?.currency ?? DEFAULT_CURRENCY;
      const [b] = await sql.query<Bill>(
        `INSERT INTO bills (company_id, payee_id, amount, first_due, interval_months, periods, memo, critical, source, currency)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [companyId, payee.id, input.amount, input.firstDue, interval, periods, input.memo ?? "", input.critical ?? false, input.source ?? "manual", currency],
      );
      await audit(sql, companyId, actor, "bill_added", {
        billId: b!.id, payee: payee.display_name, amount: input.amount, currency, firstDue: input.firstDue, intervalMonths: interval, periods, memo: input.memo ?? "",
      });
      return b!;
    });
  }

  async cancelBill(companyId: string, actor: Actor, billId: string) {
    if (!isUuid(billId)) throw notFound("Bill");
    return this.db.tx(async (sql) => {
      const [b] = await sql.query<Bill>(`UPDATE bills SET active = false WHERE id = $1 AND company_id = $2 RETURNING *`, [billId, companyId]);
      if (!b) throw notFound("Bill");
      await sql.query(
        `UPDATE proposals SET status = 'closed', decided_by = $3, decision_note = 'bill cancelled', decided_at = now()
         WHERE company_id = $1 AND bill_id = $2 AND status = 'open'`,
        [companyId, billId, actor],
      );
      await audit(sql, companyId, actor, "bill_cancelled", { billId });
      return b;
    });
  }

  async bills(companyId: string) {
    return this.db.query<Bill & { payee_name: string }>(
      `SELECT b.*, p.display_name AS payee_name FROM bills b JOIN payees p ON p.id = b.payee_id
       WHERE b.company_id = $1 ORDER BY b.active DESC, b.first_due`,
      [companyId],
    );
  }

  // ============================================================== the rules

  private async policyInput(sql: Sql, company: Company, billId: string, period: number): Promise<{ input: PolicyInput; bill: Bill | null; payee: Payee | null }> {
    if (!Number.isSafeInteger(period) || period < 0 || period > 1200) throw badRequest("Period must be a whole number from 0 to 1200");
    const [bill] = isUuid(billId) ? await sql.query<Bill>(`SELECT * FROM bills WHERE id = $1 AND company_id = $2`, [billId, company.id]) : [];
    const [payee] = bill ? await sql.query<Payee>(`SELECT * FROM payees WHERE id = $1`, [bill.payee_id]) : [];
    const now = this.now();
    const since = new Date(now.getTime() - 24 * 3600 * 1000);
    const [paidRow] = bill
      ? await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM payments WHERE bill_id = $1 AND period = $2 AND status IN ('pending','success')`, [bill.id, period])
      : [{ n: 0 }];
    const [rejRow] = bill
      ? await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM proposals WHERE bill_id = $1 AND period = $2 AND status = 'rejected'`, [bill.id, period])
      : [{ n: 0 }];
    const [spend] = await sql.query<{ total: number; n: number }>(
      `SELECT COALESCE(sum(amount), 0)::bigint AS total, count(*)::int AS n FROM payments
       WHERE company_id = $1 AND paid_by = 'agent' AND status IN ('pending','success') AND created_at > $2`,
      [company.id, since],
    );
    const recent = payee
      ? await sql.query<{ amount: number }>(
          `SELECT amount FROM payments WHERE payee_id = $1 AND status = 'success' ORDER BY created_at DESC LIMIT 3`,
          [payee.id],
        )
      : [];
    const balance = bill ? await this.provider.getBalance(bill.currency) : 0;
    return {
      bill: bill ?? null,
      payee: payee ?? null,
      input: {
        now,
        paused: company.paused,
        limits: { perPaymentCap: company.per_payment_cap, dailyCap: company.daily_cap, cashBuffer: company.cash_buffer },
        currency: company.currency,
        billCurrency: bill?.currency,
        bill: bill ? { ...scheduleOf(bill), amount: bill.amount, active: bill.active } : null,
        period,
        payee: payee ? { status: payee.status, nameCheck: payee.name_check } : null,
        alreadyPaid: (paidRow?.n ?? 0) > 0,
        rejected: (rejRow?.n ?? 0) > 0,
        spentLast24h: Number(spend?.total ?? 0),
        paymentsLast24h: spend?.n ?? 0,
        recentAmountsToPayee: recent.map((r) => r.amount),
        balance,
      },
    };
  }

  /** Every rule for a bill period, one by one, with the overall decision. Changes nothing. */
  async checkList(companyId: string, billId: string, period: number) {
    const company = await this.company(companyId);
    const { input } = await this.policyInput(this.db, company, billId, period);
    return { decision: decide(input), checks: checks(input) };
  }

  /** What would happen if the agent paid this bill period now. Changes nothing. */
  async check(companyId: string, billId: string, period: number): Promise<Decision> {
    const company = await this.company(companyId);
    return decide((await this.policyInput(this.db, company, billId, period)).input);
  }

  /**
   * Unpaid bill periods due within `horizonDays`, plus overdue ones, each with
   * the rules' decision. Critical bills first, then by due date.
   */
  async due(companyId: string, horizonDays = 14): Promise<DueItem[]> {
    const company = await this.company(companyId);
    const now = this.now();
    const to = new Date(now.getTime() + horizonDays * 24 * 3600 * 1000);
    const bills = await this.db.query<Bill>(`SELECT * FROM bills WHERE company_id = $1 AND active`, [companyId]);
    const out: DueItem[] = [];
    for (const bill of bills) {
      const from = new Date(Math.min(now.getTime(), bill.first_due.getTime()) - 366 * 24 * 3600 * 1000);
      for (const period of periodsBetween(scheduleOf(bill), from, to)) {
        const { input, payee } = await this.policyInput(this.db, company, bill.id, period);
        if (input.alreadyPaid) continue;
        const [open] = await this.db.query<{ id: string }>(`SELECT id FROM proposals WHERE bill_id = $1 AND period = $2 AND status = 'open'`, [bill.id, period]);
        out.push({ bill, payee: payee!, period, dueAt: dueAt(scheduleOf(bill), period), decision: decide(input), openProposalId: open?.id ?? null });
      }
    }
    return out.sort((a, b) => Number(b.bill.critical) - Number(a.bill.critical) || a.dueAt.getTime() - b.dueAt.getTime());
  }

  // ======================================================= agent payments

  /**
   * The agent pays a listed bill alone. The rules run inside the transaction
   * that records the payment, with the company row locked, so two agent runs
   * cannot both squeeze under the daily limit.
   */
  async agentPay(companyId: string, tokenId: string, billId: string, period: number, note = ""): Promise<Payment> {
    const actor = `agent:${tokenId}`;
    const { payment, payee, decision } = await this.db.tx(async (sql) => {
      const [company] = await sql.query<Company>(`SELECT * FROM companies WHERE id = $1 FOR UPDATE`, [companyId]);
      if (!company) throw notFound("Company");
      const { input, bill, payee } = await this.policyInput(sql, company, billId, period);
      const decision = decide(input);
      if (decision.outcome !== "pay") {
        await audit(sql, companyId, actor, "agent_pay_refused", { billId, period, reason: decision.reason, message: decision.message });
        return { payment: null, payee: null, decision };
      }
      const payment = await insertPayment(sql, { company, bill: bill!, payee: payee!, period, paidBy: "agent", proposalId: null, note, at: this.now() });
      await closeOpenProposal(sql, bill!.id, period, actor, "paid by the agent");
      await audit(sql, companyId, actor, "agent_paid", { billId, period, paymentId: payment.id, amount: payment.amount, currency: bill!.currency, payee: payee!.display_name, note });
      return { payment, payee: payee!, decision };
    });
    if (!payment) throw new PolicyRefusal(decision);
    return this.send(payment, payee!, actor);
  }

  /**
   * The agent asks the owner to countersign a bill period. Allowed when the
   * rules say the owner must decide, and also when the rules would let the
   * agent pay but the agent (or its AI review) wants the owner to look.
   */
  async agentPropose(companyId: string, tokenId: string, billId: string, period: number, note = ""): Promise<Proposal> {
    const actor = `agent:${tokenId}`;
    const proposal = await this.db.tx(async (sql) => {
      const [company] = await sql.query<Company>(`SELECT * FROM companies WHERE id = $1`, [companyId]);
      if (!company) throw notFound("Company");
      const { input, bill } = await this.policyInput(sql, company, billId, period);
      const decision = decide(input);
      if (decision.outcome === "refuse") throw new PolicyRefusal(decision);
      const reason = decision.outcome === "needs_owner" ? decision.reason : "agent_flagged";
      try {
        const [p] = await sql.query<Proposal>(
          `INSERT INTO proposals (company_id, bill_id, period, reason_code, note, status) VALUES ($1, $2, $3, $4, $5, 'open') RETURNING *`,
          [companyId, bill!.id, period, reason, note],
        );
        await audit(sql, companyId, actor, "proposed", { proposalId: p!.id, billId, period, reason, note });
        return p!;
      } catch (e) {
        if (isUniqueViolation(e)) throw conflict("already_proposed", "There is already an open proposal for this bill period.");
        throw e;
      }
    });
    await this.notify(companyId, { type: "proposal", proposalId: proposal.id }).catch(() => {});
    return proposal;
  }

  // ======================================================= owner decisions

  /**
   * Countersign. The owner's approval lifts the agent's limits (caps, buffer,
   * new payee, name mismatch: the owner has seen them) but never pays a
   * blocked payee, a cancelled bill, a period already paid, or more than the
   * balance.
   */
  async approve(companyId: string, actor: Actor, proposalId: string, note = ""): Promise<Payment> {
    const { payment, payee } = await this.db.tx(async (sql) => {
      const [company] = await sql.query<Company>(`SELECT * FROM companies WHERE id = $1 FOR UPDATE`, [companyId]);
      if (!company) throw notFound("Company");
      const [p] = isUuid(proposalId)
        ? await sql.query<Proposal>(`SELECT * FROM proposals WHERE id = $1 AND company_id = $2 FOR UPDATE`, [proposalId, companyId])
        : [];
      if (!p) throw notFound("Proposal");
      if (p.status !== "open") throw conflict("proposal_closed", `This proposal is already ${p.status}.`);
      const [bill] = await sql.query<Bill>(`SELECT * FROM bills WHERE id = $1`, [p.bill_id]);
      const [payee] = await sql.query<Payee>(`SELECT * FROM payees WHERE id = $1`, [bill!.payee_id]);
      if (!bill!.active) throw conflict("bill_cancelled", "The bill was cancelled.");
      if (payee!.status === "blocked") throw conflict("payee_blocked", "The payee is blocked.");
      const [paid] = await sql.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM payments WHERE bill_id = $1 AND period = $2 AND status IN ('pending','success')`,
        [bill!.id, p.period],
      );
      if ((paid?.n ?? 0) > 0) throw conflict("already_paid", "This bill period is already paid.");
      const cur = bill!.currency;
      const balance = await this.provider.getBalance(cur);
      if (balance < bill!.amount) throw conflict("insufficient_balance", `Balance ${money(balance, cur)} is short of ${money(bill!.amount, cur)}.`);

      await sql.query(`UPDATE proposals SET status = 'approved', decided_by = $2, decision_note = $3, decided_at = now() WHERE id = $1`, [p.id, actor, note]);
      // Approving a new payee's bill approves the payee too.
      if (payee!.status === "unknown") await sql.query(`UPDATE payees SET status = 'allowed' WHERE id = $1`, [payee!.id]);
      const payment = await insertPayment(sql, { company, bill: bill!, payee: payee!, period: p.period, paidBy: "owner", proposalId: p.id, note: note || p.note, at: this.now() });
      await audit(sql, companyId, actor, "countersigned", { proposalId: p.id, billId: bill!.id, period: p.period, paymentId: payment.id, amount: payment.amount, currency: bill!.currency, note });
      return { payment, payee: payee! };
    });
    return this.send(payment, payee, actor);
  }

  async reject(companyId: string, actor: Actor, proposalId: string, note = "", blockPayee = false): Promise<Proposal> {
    return this.db.tx(async (sql) => {
      const [p] = isUuid(proposalId)
        ? await sql.query<Proposal>(`SELECT * FROM proposals WHERE id = $1 AND company_id = $2 FOR UPDATE`, [proposalId, companyId])
        : [];
      if (!p) throw notFound("Proposal");
      if (p.status !== "open") throw conflict("proposal_closed", `This proposal is already ${p.status}.`);
      const [out] = await sql.query<Proposal>(
        `UPDATE proposals SET status = 'rejected', decided_by = $2, decision_note = $3, decided_at = now() WHERE id = $1 RETURNING *`,
        [p.id, actor, note],
      );
      await audit(sql, companyId, actor, "rejected", { proposalId: p.id, billId: p.bill_id, period: p.period, note, blockPayee });
      if (blockPayee) {
        const [bill] = await sql.query<Bill>(`SELECT * FROM bills WHERE id = $1`, [p.bill_id]);
        await sql.query(`UPDATE payees SET status = 'blocked' WHERE id = $1`, [bill!.payee_id]);
        await audit(sql, companyId, actor, "payee_blocked", { payeeId: bill!.payee_id, via: "reject" });
        // Like blocking in Rules: the payee's other open proposals can never be paid now, so close them.
        await sql.query(
          `UPDATE proposals SET status = 'closed', decided_by = $3, decision_note = 'payee blocked', decided_at = now()
           WHERE company_id = $1 AND status = 'open' AND id <> $4 AND bill_id IN (SELECT id FROM bills WHERE payee_id = $2)`,
          [companyId, bill!.payee_id, actor, p.id],
        );
      }
      return out!;
    });
  }

  /**
   * Reopen a bill period the owner rejected, so the agent may pay or propose
   * it again. Only the owner can do this; until then the period stays closed.
   */
  async reopenPeriod(companyId: string, actor: Actor, billId: string, period: number, note = "") {
    return this.db.tx(async (sql) => {
      const rows = await sql.query<Proposal>(
        `UPDATE proposals SET status = 'closed', decision_note = COALESCE(decision_note, '') || ' (reopened)'
         WHERE company_id = $1 AND bill_id = $2 AND period = $3 AND status = 'rejected' RETURNING *`,
        [companyId, isUuid(billId) ? billId : null, period],
      );
      if (rows.length === 0) throw notFound("Rejected bill period");
      await audit(sql, companyId, actor, "period_reopened", { billId, period, note });
      return { billId, period, reopened: rows.length };
    });
  }

  async proposals(companyId: string, status?: Proposal["status"]) {
    return this.db.query<Proposal & { amount: number; currency: string; payee_name: string; memo: string; critical: boolean; payee_id: string; bank_code: string; account_masked: string; resolved_name: string | null; name_check: NameCheck }>(
      `SELECT pr.*, b.amount, b.currency, b.memo, b.critical, p.id AS payee_id, p.display_name AS payee_name, p.resolved_name, p.name_check, p.bank_code,
              '******' || right(p.account_number, 4) AS account_masked
       FROM proposals pr JOIN bills b ON b.id = pr.bill_id JOIN payees p ON p.id = b.payee_id
       WHERE pr.company_id = $1 AND ($2::text IS NULL OR pr.status = $2) ORDER BY pr.created_at DESC`,
      [companyId, status ?? null],
    );
  }

  async payments(companyId: string, limit = 100) {
    return this.db.query<Payment & { payee_name: string; memo: string; currency: string }>(
      `SELECT pm.*, p.display_name AS payee_name, b.memo, b.currency FROM payments pm
       JOIN payees p ON p.id = pm.payee_id JOIN bills b ON b.id = pm.bill_id
       WHERE pm.company_id = $1 ORDER BY pm.created_at DESC LIMIT $2`,
      [companyId, limit],
    );
  }

  async auditLog(companyId: string, limit = 200) {
    return this.db.query<{ id: number; actor: string; action: string; detail: unknown; at: Date }>(
      `SELECT id, actor, action, detail, at FROM audit_log WHERE company_id = $1 ORDER BY id DESC LIMIT $2`,
      [companyId, limit],
    );
  }

  // ======================================================== sending money

  /** Hand a recorded payment to the provider and record what it said. */
  private async send(payment: Payment, payee: Payee, actor: Actor): Promise<Payment> {
    try {
      let recipientRef = payee.recipient_ref;
      if (!recipientRef) {
        recipientRef = await this.provider.prepareRecipient({ ...toAccount(payee), currency: (await this.db.query<Bill>(`SELECT currency FROM bills WHERE id = $1`, [payment.bill_id]))[0]?.currency });
        if (recipientRef) await this.db.query(`UPDATE payees SET recipient_ref = $2 WHERE id = $1`, [payee.id, recipientRef]);
      }
      const bill = (await this.db.query<Bill>(`SELECT * FROM bills WHERE id = $1`, [payment.bill_id]))[0]!;
      const currency = bill.currency;
      const res = await this.provider.transfer({
        reference: payment.reference,
        amount: payment.amount,
        currency,
        payee: { ...toAccount(payee), recipientRef },
        narration: bill.memo || `Countersign payment`,
      });
      return await this.updateStatus(payment.reference, res.status, res.providerStatus, actor);
    } catch (e) {
      if (e instanceof TransferRejected || (e instanceof Error && /recipient/i.test(e.message))) {
        return this.updateStatus(payment.reference, "failed", "rejected", actor, e.message);
      }
      // Unknown outcome: leave it pending; `reconcile` asks the provider later.
      await audit(this.db, payment.company_id, actor, "transfer_outcome_unknown", { paymentId: payment.id, error: String((e as Error).message ?? e) });
      return payment;
    }
  }

  /** Record a transfer's new status (from the provider's reply, a webhook or a check). */
  async updateStatus(reference: string, status: TransferStatus, providerStatus: string, actor: Actor = "system", failureReason?: string): Promise<Payment> {
    return this.db.tx(async (sql) => {
      const [cur] = await sql.query<Payment>(`SELECT * FROM payments WHERE reference = $1 FOR UPDATE`, [reference]);
      if (!cur) throw notFound("Payment");
      // Final states stay final, except a success the bank later reverses.
      const final = cur.status === "failed" || cur.status === "reversed" || (cur.status === "success" && status !== "reversed");
      if (final || cur.status === status) return cur;
      const [p] = await sql.query<Payment>(
        `UPDATE payments SET status = $2, provider_status = $3, failure_reason = COALESCE($4, failure_reason), updated_at = $5
         WHERE id = $1 RETURNING *`,
        [cur.id, status, providerStatus, failureReason ?? null, this.now()],
      );
      await audit(sql, cur.company_id, actor, `payment_${status}`, { paymentId: cur.id, billId: cur.bill_id, period: cur.period, amount: cur.amount, providerStatus, failureReason });
      if (status === "failed" || status === "reversed") {
        this.notify(cur.company_id, { type: "payment_failed", paymentId: cur.id }).catch(() => {});
      }
      return p!;
    });
  }

  /** Ask the provider about payments still pending after `olderThanMs`. */
  async reconcile(olderThanMs = 60_000): Promise<number> {
    const cutoff = new Date(this.now().getTime() - olderThanMs);
    const pending = await this.db.query<Payment>(`SELECT * FROM payments WHERE status = 'pending' AND updated_at <= $1 ORDER BY created_at LIMIT 50`, [cutoff]);
    let changed = 0;
    for (const p of pending) {
      const r = await this.provider.checkTransfer(p.reference).catch(() => undefined);
      if (r === undefined) continue; // provider unreachable: try again later
      if (r === null) {
        // The provider never saw it: nothing was sent, so free the bill period.
        await this.updateStatus(p.reference, "failed", "not_found", "system", "The provider has no record of this transfer.");
        changed++;
      } else if (r.status !== p.status) {
        await this.updateStatus(p.reference, r.status, r.providerStatus, "system");
        changed++;
      }
    }
    return changed;
  }

  async handleWebhook(rawBody: string, headers: Headers): Promise<boolean> {
    const ev = await this.provider.parseWebhook(rawBody, headers);
    if (!ev) return false;
    try {
      await this.updateStatus(ev.reference, ev.status, ev.providerStatus, `webhook:${this.provider.name}`);
    } catch (e) {
      if (!(e instanceof AppError && e.status === 404)) throw e;
    }
    return true;
  }

  // ========================================================= agent tokens

  /** A key the agent uses to call /agent. Returned once; only its hash is kept. */
  async createAgentToken(companyId: string, actor: Actor, label = "agent", days = 30) {
    const token = "cs_agent_" + randomBytes(24).toString("base64url");
    const expiresAt = new Date(this.now().getTime() + days * 24 * 3600 * 1000);
    return this.db.tx(async (sql) => {
      // One agent per company: hiring a new key fires the old ones in the same transaction.
      const fired = await sql.query<{ id: string }>(
        `UPDATE agent_tokens SET revoked_at = $2 WHERE company_id = $1 AND revoked_at IS NULL RETURNING id`,
        [companyId, this.now()],
      );
      for (const f of fired) await audit(sql, companyId, actor, "agent_fired", { tokenId: f.id, why: "replaced by a new key" });
      const [row] = await sql.query<{ id: string }>(
        `INSERT INTO agent_tokens (company_id, token_hash, label, expires_at) VALUES ($1, $2, $3, $4) RETURNING id`,
        [companyId, sha256(token), label, expiresAt],
      );
      await audit(sql, companyId, actor, "agent_hired", { tokenId: row!.id, label, expiresAt });
      return { id: row!.id, token, expiresAt };
    });
  }

  async revokeAgentToken(companyId: string, actor: Actor, tokenId: string) {
    return this.db.tx(async (sql) => {
      const rows = await sql.query(`UPDATE agent_tokens SET revoked_at = $3 WHERE id = $1 AND company_id = $2 AND revoked_at IS NULL RETURNING id`, [isUuid(tokenId) ? tokenId : null, companyId, this.now()]);
      if (rows.length === 0) throw notFound("Agent key");
      await audit(sql, companyId, actor, "agent_fired", { tokenId });
    });
  }

  async agentTokens(companyId: string) {
    return this.db.query(`SELECT id, label, expires_at, revoked_at, last_used_at, created_at FROM agent_tokens WHERE company_id = $1 ORDER BY created_at DESC`, [companyId]);
  }

  /** Companies whose agent runs inside Countersign: a live key labelled "hosted". */
  async hostedAgents(): Promise<{ companyId: string; tokenId: string }[]> {
    const rows = await this.db.query<{ id: string; company_id: string }>(
      `SELECT id, company_id FROM agent_tokens WHERE label = $1 AND revoked_at IS NULL AND expires_at > $2`,
      [HOSTED_LABEL, this.now()],
    );
    return rows.map((r) => ({ companyId: r.company_id, tokenId: r.id }));
  }

  async touchAgentToken(tokenId: string) {
    await this.db.query(`UPDATE agent_tokens SET last_used_at = $2 WHERE id = $1`, [tokenId, this.now()]);
  }

  async authenticateAgent(token: string): Promise<{ companyId: string; tokenId: string } | null> {
    if (!token.startsWith("cs_agent_")) return null;
    const [row] = await this.db.query<{ id: string; company_id: string }>(
      `SELECT id, company_id FROM agent_tokens WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > $2`,
      [sha256(token), this.now()],
    );
    if (!row) return null;
    // When the agent last checked in, for the app's "agent is running" panel.
    await this.db.query(`UPDATE agent_tokens SET last_used_at = $2 WHERE id = $1`, [row.id, this.now()]);
    return { companyId: row.company_id, tokenId: row.id };
  }

  // ============================================================ look-ahead

  /**
   * The next `days` days of bills against today's balance: what leaves each
   * day and what is left, and the first day the balance would dip under the
   * cash buffer. Overdue bills count on day one. Rejected periods do not count.
   */
  async forecast(companyId: string, days = 14): Promise<Forecast> {
    const company = await this.company(companyId);
    // The forecast is in the company's currency; bills in other currencies are paid from their own balances and are left out.
    const items = (await this.due(companyId, days)).filter((it) => it.bill.currency === company.currency && (it.decision.outcome !== "refuse" || it.decision.reason === "not_due_yet"));
    const balance = await this.provider.getBalance(company.currency);
    const today = startOfUtcDay(this.now());
    const out: ForecastDay[] = [];
    let running = balance;
    for (let d = 0; d <= days; d++) {
      const dayStart = today.getTime() + d * DAY_MS;
      const dayEnd = dayStart + DAY_MS;
      const bills = items
        .filter((it) => (d === 0 ? it.dueAt.getTime() < dayEnd : it.dueAt.getTime() >= dayStart && it.dueAt.getTime() < dayEnd))
        .map((it) => ({
          billId: it.bill.id, period: it.period, payee: it.payee.display_name, memo: it.bill.memo, amount: it.bill.amount, critical: it.bill.critical, dueAt: it.dueAt,
        }));
      const spent = bills.reduce((a, b) => a + b.amount, 0);
      running -= spent;
      out.push({ date: new Date(dayStart).toISOString().slice(0, 10), out: spent, balanceAfter: running, bills });
    }
    const shortfall = out.find((d) => d.bills.length > 0 && d.balanceAfter < company.cash_buffer) ?? null;
    return { balance, cashBuffer: company.cash_buffer, days: out, shortfall };
  }

  /** The "Get started" list: what the owner still has to do before the agent can work. */
  async setup(companyId: string) {
    const c = await this.company(companyId);
    const [n] = await this.db.query<{ payees: number; bills: number; keys: number; paid: number }>(
      `SELECT
         (SELECT count(*)::int FROM payees WHERE company_id = $1) AS payees,
         (SELECT count(*)::int FROM bills WHERE company_id = $1 AND active) AS bills,
         (SELECT count(*)::int FROM agent_tokens WHERE company_id = $1 AND revoked_at IS NULL AND expires_at > $2) AS keys,
         (SELECT count(*)::int FROM payments WHERE company_id = $1 AND status = 'success') AS paid`,
      [companyId, this.now()],
    );
    const steps = [
      { key: "limits", label: "Set your limits: per payment, per day and a cash buffer", done: c.per_payment_cap > 0 && c.daily_cap > 0 },
      { key: "payee", label: "Add a payee (the bank's name is checked)", done: (n?.payees ?? 0) > 0 },
      { key: "bill", label: "List a bill, or read one from an invoice", done: (n?.bills ?? 0) > 0 },
      { key: "agent", label: "Hire the agent: create an agent key", done: (n?.keys ?? 0) > 0 },
      { key: "telegram", label: "Link Telegram to countersign from your phone", done: Boolean(c.telegram_chat_id) },
      { key: "first_payment", label: "First bill paid", done: (n?.paid ?? 0) > 0 },
    ];
    return { steps, done: steps.filter((x) => x.done).length, total: steps.length };
  }

  // ================================================================ report

  /** Everything the Excel treasury report needs, read in one place. */
  async reportData(companyId: string, range: { from: Date | null; to: Date | null }): Promise<ReportData> {
    const company = await this.company(companyId);
    const now = this.now();
    const [payees, bills, payments, audit, due, keys, spend] = await Promise.all([
      this.payees(companyId),
      this.bills(companyId),
      this.payments(companyId, 100_000),
      this.auditLog(companyId, 100_000),
      this.due(companyId, 30),
      this.agentTokens(companyId) as Promise<ReportData["keys"]>,
      this.db.query<{ total: number }>(
        `SELECT COALESCE(sum(amount), 0)::bigint AS total FROM payments
         WHERE company_id = $1 AND paid_by = 'agent' AND status IN ('pending','success') AND created_at > $2`,
        [companyId, new Date(now.getTime() - DAY_MS)],
      ),
    ]);
    const balance = await this.provider.getBalance(company.currency).catch(() => null);
    const forecast = balance === null ? null : await this.forecast(companyId, 14).catch(() => null);
    return {
      company, generatedAt: now, range, provider: this.provider.name, balance, payees, bills, payments, audit, due, forecast, keys,
      spentLast24h: Number(spend[0]?.total ?? 0),
    };
  }

  // ================================================================ import

  /**
   * Many bills at once (a spreadsheet's worth). Every row is checked before
   * anything is saved. A payee not on file is added with its bank name
   * checked, but as not yet approved: its first payment needs the owner.
   */
  async importBills(companyId: string, actor: Actor, rows: BillImportRow[]) {
    if (rows.length === 0) throw badRequest("No bills to import");
    if (rows.length > MAX_IMPORT_ROWS) throw badRequest(`At most ${MAX_IMPORT_ROWS} bills at once`);
    const cur = (await this.company(companyId)).currency;
    const problems: string[] = [];
    rows.forEach((r, i) => {
      const n = i + 1;
      if (!r.payeeName.trim()) problems.push(`Row ${n}: payee name is missing`);
      if (!accountOk(cur, r.accountNumber.trim())) problems.push(`Row ${n}: ${accountRule(cur).toLowerCase()}`);
      if (!bankCodeOk(cur, r.bankCode.trim())) problems.push(`Row ${n}: ${bankRule(cur).toLowerCase()}`);
      if (!Number.isInteger(r.amount) || r.amount <= 0) problems.push(`Row ${n}: amount must be positive`);
      if (Number.isNaN(r.firstDue.getTime())) problems.push(`Row ${n}: due date is not a date`);
      if (![0, 1, 3, 6, 12].includes(r.intervalMonths)) problems.push(`Row ${n}: repeat must be 0, 1, 3, 6 or 12 months`);
      // Everything addPayee and addBill would refuse is caught here, before anything is saved.
      if (r.payeeName.trim().length > 120) problems.push(`Row ${n}: payee name is too long`);
      if (hasHidden(r.payeeName) || hasHidden(r.memo)) problems.push(`Row ${n}: remove hidden or control characters`);
      const due = r.firstDue.getTime();
      if (!Number.isNaN(due) && !(due >= Date.UTC(2000, 0, 1) && due < Date.UTC(2101, 0, 1))) problems.push(`Row ${n}: due date must be between 2000 and 2100`);
      if (r.periods !== null && !(Number.isInteger(r.periods) && r.periods > 0 && r.periods <= 1200)) problems.push(`Row ${n}: periods must be 1 to 1200`);
      if (r.amount > 1e14) problems.push(`Row ${n}: amount is too large`);
    });
    if (problems.length) throw badRequest("Some rows are not valid", { problems });

    const results: { row: number; billId: string; payeeId: string; newPayee: boolean; warnings: PayeeWarning[] }[] = [];
    for (const [i, r] of rows.entries()) {
      const [existing] = await this.db.query<Payee>(
        `SELECT * FROM payees WHERE company_id = $1 AND bank_code = $2 AND account_number = $3`,
        [companyId, r.bankCode.trim(), r.accountNumber.trim()],
      );
      let payee = existing;
      let warnings: PayeeWarning[] = [];
      if (!payee) {
        const added = await this.addPayee(companyId, actor, { displayName: r.payeeName, bankCode: r.bankCode, accountNumber: r.accountNumber, status: "unknown" });
        payee = added.payee;
        warnings = added.warnings;
      }
      const bill = await this.addBill(companyId, actor, {
        payeeId: payee.id, amount: r.amount, firstDue: r.firstDue, intervalMonths: r.intervalMonths, periods: r.periods, memo: r.memo, critical: r.critical, source: "import",
      });
      results.push({ row: i + 1, billId: bill.id, payeeId: payee.id, newPayee: !existing, warnings });
    }
    await audit(this.db, companyId, actor, "bills_imported", { count: results.length, newPayees: results.filter((r) => r.newPayee).length });
    return results;
  }

  // ================================================================ alerts

  /**
   * Things the owner should hear about before they bite: an agent key about to
   * expire (or expired, so nothing is being paid), and a shortfall in the next
   * 14 days. Each is sent once; run it as often as you like.
   */
  async sweepAlerts(): Promise<number> {
    const now = this.now();
    const companies = await this.db.query<Company>(`SELECT * FROM companies WHERE telegram_chat_id IS NOT NULL`);
    let sent = 0;
    for (const c of companies) {
      const events: [string, NotifyEvent][] = [];
      const keys = await this.db.query<{ id: string; label: string; expires_at: Date }>(
        `SELECT id, label, expires_at FROM agent_tokens WHERE company_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC`,
        [c.id],
      );
      const active = keys.filter((k) => k.expires_at > now);
      for (const k of active) {
        if (k.expires_at.getTime() - now.getTime() <= 3 * DAY_MS) {
          events.push([`key_expiring:${k.id}`, { type: "agent_key_expiring", tokenId: k.id, label: k.label, expiresAt: k.expires_at }]);
        }
      }
      const lapsed = keys.find((k) => k.expires_at <= now);
      if (active.length === 0 && lapsed) {
        events.push([`key_expired:${lapsed.id}`, { type: "agent_key_expired", tokenId: lapsed.id, label: lapsed.label, expiresAt: lapsed.expires_at }]);
      }
      if (!c.paused) {
        const f = await this.forecast(c.id, 14);
        if (f.shortfall) {
          events.push([
            `shortfall:${f.shortfall.date}:${f.shortfall.balanceAfter}`,
            { type: "shortfall", date: f.shortfall.date, balanceAfter: f.shortfall.balanceAfter, cashBuffer: f.cashBuffer, bills: f.shortfall.bills },
          ]);
        }
      }
      for (const [key, ev] of events) {
        const [fresh] = await this.db.query(
          `INSERT INTO alerts_sent (company_id, key, sent_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING key`,
          [c.id, key, now],
        );
        if (!fresh) continue;
        try {
          await this.notify(c.id, ev);
          sent++;
        } catch {
          // Not delivered: forget it so the next sweep tries again.
          await this.db.query(`DELETE FROM alerts_sent WHERE company_id = $1 AND key = $2`, [c.id, key]);
        }
      }
    }
    return sent;
  }

  // ============================================================= telegram

  /** Stop alerts and buttons going to a Telegram chat. Linking again needs a new code. */
  async unlinkTelegram(companyId: string, actor: Actor) {
    const [c] = await this.db.query<Company>(`UPDATE companies SET telegram_chat_id = NULL WHERE id = $1 RETURNING *`, [companyId]);
    await audit(this.db, companyId, actor, "telegram_unlinked", {});
    return c!;
  }


  /**
   * A one-time code that links a Telegram chat, which can then countersign.
   * Ten characters from 32 (50 bits), valid 15 minutes; a new code cancels the
   * company's earlier unused ones.
   */
  async createTelegramLinkCode(companyId: string, actor: Actor) {
    const bytes = randomBytes(10);
    const code = Array.from(bytes, (b) => LINK_ALPHABET[b % 32]).join("");
    await this.db.query(`UPDATE telegram_links SET expires_at = $2 WHERE company_id = $1 AND used_at IS NULL AND expires_at > $2`, [companyId, this.now()]);
    await this.db.query(`INSERT INTO telegram_links (code, company_id, expires_at) VALUES ($1, $2, $3)`, [
      code, companyId, new Date(this.now().getTime() + 15 * 60 * 1000),
    ]);
    await audit(this.db, companyId, actor, "telegram_link_started", {});
    return code;
  }

  /** Link a chat with a code. Returns the company and the chat it was linked to before, if another. */
  async linkTelegram(code: string, chatId: string): Promise<(Company & { previous_chat_id: string | null }) | null> {
    if (!/^[0-9A-Za-z]{4,32}$/.test(code.trim())) return null;
    return this.db.tx(async (sql) => {
      const [link] = await sql.query<{ company_id: string }>(
        `UPDATE telegram_links SET used_at = now() WHERE code = $1 AND used_at IS NULL AND expires_at > $2 RETURNING company_id`,
        [code.trim().toUpperCase(), this.now()],
      );
      if (!link) return null;
      const [before] = await sql.query<Company>(`SELECT * FROM companies WHERE id = $1 FOR UPDATE`, [link.company_id]);
      const previous = before!.telegram_chat_id && before!.telegram_chat_id !== chatId ? before!.telegram_chat_id : null;
      const [c] = await sql.query<Company>(`UPDATE companies SET telegram_chat_id = $2 WHERE id = $1 RETURNING *`, [link.company_id, chatId]);
      await audit(sql, link.company_id, `telegram:${chatId}`, "telegram_linked", previous ? { replacedChat: true } : {});
      return { ...c!, previous_chat_id: previous };
    });
  }

  async companiesForChat(chatId: string) {
    return this.db.query<Company>(`SELECT * FROM companies WHERE telegram_chat_id = $1`, [chatId]);
  }
}

export type NotifyEvent =
  | { type: "proposal"; proposalId: string }
  | { type: "payment_failed"; paymentId: string }
  | { type: "agent_key_expiring"; tokenId: string; label: string; expiresAt: Date }
  | { type: "agent_key_expired"; tokenId: string; label: string; expiresAt: Date }
  | { type: "shortfall"; date: string; balanceAfter: number; cashBuffer: number; bills: ForecastBill[] };

export interface ForecastBill {
  billId: string;
  period: number;
  payee: string;
  memo: string;
  amount: number;
  critical: boolean;
  dueAt: Date;
}

export interface ForecastDay {
  date: string; // YYYY-MM-DD, UTC
  out: number; // kobo leaving that day
  balanceAfter: number;
  bills: ForecastBill[];
}

export interface Forecast {
  balance: number;
  cashBuffer: number;
  days: ForecastDay[];
  /** The first day the balance would go under the cash buffer, if any. */
  shortfall: ForecastDay | null;
}

export interface BillImportRow {
  payeeName: string;
  bankCode: string;
  accountNumber: string;
  amount: number; // kobo
  firstDue: Date;
  intervalMonths: number;
  periods: number | null;
  memo: string;
  critical: boolean;
}

/** At most this many bills in one import, like a page of a spreadsheet. */
export const MAX_IMPORT_ROWS = 50;
/** Crockford's base32: no I, L, O or U, so a code read aloud or copied by hand can't be mistaken. */
const LINK_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const DAY_MS = 24 * 3600 * 1000;

// -------------------------------------------------------------- helpers

async function insertPayment(
  sql: Sql,
  a: { company: Company; bill: Bill; payee: Payee; period: number; paidBy: "agent" | "owner"; proposalId: string | null; note: string; at: Date },
): Promise<Payment> {
  try {
    const [p] = await sql.query<Payment>(
      `INSERT INTO payments (company_id, bill_id, period, payee_id, amount, paid_by, proposal_id, reference, status, note, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9, $10, $10) RETURNING *`,
      [a.company.id, a.bill.id, a.period, a.payee.id, a.bill.amount, a.paidBy, a.proposalId, newReference(), a.note, a.at],
    );
    return p!;
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict("already_paid", "This bill period is already paid or being paid.");
    throw e;
  }
}

async function closeOpenProposal(sql: Sql, billId: string, period: number, actor: Actor, why: string) {
  await sql.query(
    `UPDATE proposals SET status = 'closed', decided_by = $3, decision_note = $4, decided_at = now()
     WHERE bill_id = $1 AND period = $2 AND status = 'open'`,
    [billId, period, actor, why],
  );
}

export async function audit(sql: Sql, companyId: string, actor: Actor, action: string, detail: unknown) {
  await sql.query(`INSERT INTO audit_log (company_id, actor, action, detail) VALUES ($1, $2, $3, $4)`, [companyId, actor, action, JSON.stringify(detail ?? {})]);
}

const toAccount = (p: Payee) => ({
  displayName: p.display_name,
  bankCode: p.bank_code,
  accountNumber: p.account_number,
  resolvedName: p.resolved_name,
  recipientRef: p.recipient_ref,
});

const startOfUtcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

export const maskAccount = (n: string) => "******" + n.slice(-4);
