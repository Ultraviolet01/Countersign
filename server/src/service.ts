import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Db, Sql } from "./db/index.ts";
import { AppError, PolicyRefusal, badRequest, conflict, isUniqueViolation, notFound } from "./errors.ts";
import { looksAlike, namesMatch } from "./names.ts";
import { decide, naira, type Decision, type Limits, type PolicyInput } from "./policy.ts";
import { TransferRejected, type Provider, type TransferStatus } from "./providers/types.ts";
import { dueAt, periodsBetween, type Schedule } from "./schedule.ts";

// ------------------------------------------------------------------ rows

export interface Company {
  id: string;
  name: string;
  owner_user_id: string;
  owner_email: string | null;
  per_payment_cap: number;
  daily_cap: number;
  cash_buffer: number;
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

export class Countersign {
  constructor(
    readonly db: Db,
    readonly provider: Provider,
    readonly now: () => Date = () => new Date(),
    /** Called after anything the owner should hear about (Telegram alerts). */
    readonly notify: (companyId: string, event: NotifyEvent) => Promise<void> = async () => {},
  ) {}

  // ============================================================ companies

  async createCompany(ownerUserId: string, ownerEmail: string | null, name: string, limits: Limits): Promise<Company> {
    return this.db.tx(async (sql) => {
      const [c] = await sql.query<Company>(
        `INSERT INTO companies (name, owner_user_id, owner_email, per_payment_cap, daily_cap, cash_buffer)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [name, ownerUserId, ownerEmail, limits.perPaymentCap, limits.dailyCap, limits.cashBuffer],
      );
      await audit(sql, c!.id, `owner:${ownerUserId}`, "company_created", { name, limits });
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

  async updateCompany(companyId: string, actor: Actor, patch: { name?: string; limits?: Partial<Limits> }) {
    return this.db.tx(async (sql) => {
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
      await audit(sql, companyId, actor, "company_updated", patch);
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

  async balance(): Promise<number> {
    return this.provider.getBalance();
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
    input: { displayName: string; bankCode: string; accountNumber: string; status?: PayeeStatus; acknowledgeNameMismatch?: boolean },
  ): Promise<{ payee: Payee; warnings: PayeeWarning[] }> {
    const displayName = input.displayName.trim();
    const bankCode = input.bankCode.trim();
    const accountNumber = input.accountNumber.trim();
    if (!displayName) throw badRequest("Payee name is required");
    if (!/^\d{10}$/.test(accountNumber)) throw badRequest("Account number must be 10 digits (NUBAN)");
    if (!/^\d{3,6}$/.test(bankCode)) throw badRequest("Bank code must be 3 to 6 digits");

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
    input: { payeeId: string; amount: number; firstDue: Date; intervalMonths?: number; periods?: number | null; memo?: string; critical?: boolean; source?: string },
  ): Promise<Bill> {
    if (!Number.isInteger(input.amount) || input.amount <= 0) throw badRequest("Amount must be a positive number of kobo");
    const interval = input.intervalMonths ?? 0;
    const periods = interval === 0 ? null : (input.periods ?? null);
    return this.db.tx(async (sql) => {
      const [payee] = await sql.query<Payee>(`SELECT * FROM payees WHERE id = $1 AND company_id = $2`, [input.payeeId, companyId]);
      if (!payee) throw notFound("Payee");
      const [b] = await sql.query<Bill>(
        `INSERT INTO bills (company_id, payee_id, amount, first_due, interval_months, periods, memo, critical, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
        [companyId, payee.id, input.amount, input.firstDue, interval, periods, input.memo ?? "", input.critical ?? false, input.source ?? "manual"],
      );
      await audit(sql, companyId, actor, "bill_added", {
        billId: b!.id, payee: payee.display_name, amount: input.amount, firstDue: input.firstDue, intervalMonths: interval, periods, memo: input.memo ?? "",
      });
      return b!;
    });
  }

  async cancelBill(companyId: string, actor: Actor, billId: string) {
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
    const [bill] = isUuid(billId) ? await sql.query<Bill>(`SELECT * FROM bills WHERE id = $1 AND company_id = $2`, [billId, company.id]) : [];
    const [payee] = bill ? await sql.query<Payee>(`SELECT * FROM payees WHERE id = $1`, [bill.payee_id]) : [];
    const now = this.now();
    const since = new Date(now.getTime() - 24 * 3600 * 1000);
    const [paidRow] = bill
      ? await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM payments WHERE bill_id = $1 AND period = $2 AND status IN ('pending','success')`, [bill.id, period])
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
    const balance = bill ? await this.provider.getBalance() : 0;
    return {
      bill: bill ?? null,
      payee: payee ?? null,
      input: {
        now,
        paused: company.paused,
        limits: { perPaymentCap: company.per_payment_cap, dailyCap: company.daily_cap, cashBuffer: company.cash_buffer },
        bill: bill ? { ...scheduleOf(bill), amount: bill.amount, active: bill.active } : null,
        period,
        payee: payee ? { status: payee.status, nameCheck: payee.name_check } : null,
        alreadyPaid: (paidRow?.n ?? 0) > 0,
        spentLast24h: Number(spend?.total ?? 0),
        paymentsLast24h: spend?.n ?? 0,
        recentAmountsToPayee: recent.map((r) => r.amount),
        balance,
      },
    };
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
      await audit(sql, companyId, actor, "agent_paid", { billId, period, paymentId: payment.id, amount: payment.amount, payee: payee!.display_name, note });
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
      const balance = await this.provider.getBalance();
      if (balance < bill!.amount) throw conflict("insufficient_balance", `Balance ${naira(balance)} is short of ${naira(bill!.amount)}.`);

      await sql.query(`UPDATE proposals SET status = 'approved', decided_by = $2, decision_note = $3, decided_at = now() WHERE id = $1`, [p.id, actor, note]);
      // Approving a new payee's bill approves the payee too.
      if (payee!.status === "unknown") await sql.query(`UPDATE payees SET status = 'allowed' WHERE id = $1`, [payee!.id]);
      const payment = await insertPayment(sql, { company, bill: bill!, payee: payee!, period: p.period, paidBy: "owner", proposalId: p.id, note: note || p.note, at: this.now() });
      await audit(sql, companyId, actor, "countersigned", { proposalId: p.id, billId: bill!.id, period: p.period, paymentId: payment.id, amount: payment.amount, note });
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
      }
      return out!;
    });
  }

  async proposals(companyId: string, status?: Proposal["status"]) {
    return this.db.query<Proposal & { amount: number; payee_name: string; memo: string; resolved_name: string | null; name_check: NameCheck }>(
      `SELECT pr.*, b.amount, b.memo, p.display_name AS payee_name, p.resolved_name, p.name_check
       FROM proposals pr JOIN bills b ON b.id = pr.bill_id JOIN payees p ON p.id = b.payee_id
       WHERE pr.company_id = $1 AND ($2::text IS NULL OR pr.status = $2) ORDER BY pr.created_at DESC`,
      [companyId, status ?? null],
    );
  }

  async payments(companyId: string, limit = 100) {
    return this.db.query<Payment & { payee_name: string; memo: string }>(
      `SELECT pm.*, p.display_name AS payee_name, b.memo FROM payments pm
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
        recipientRef = await this.provider.prepareRecipient(toAccount(payee));
        if (recipientRef) await this.db.query(`UPDATE payees SET recipient_ref = $2 WHERE id = $1`, [payee.id, recipientRef]);
      }
      const bill = (await this.db.query<Bill>(`SELECT * FROM bills WHERE id = $1`, [payment.bill_id]))[0]!;
      const res = await this.provider.transfer({
        reference: payment.reference,
        amount: payment.amount,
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
      const rows = await sql.query(`UPDATE agent_tokens SET revoked_at = now() WHERE id = $1 AND company_id = $2 AND revoked_at IS NULL RETURNING id`, [tokenId, companyId]);
      if (rows.length === 0) throw notFound("Agent key");
      await audit(sql, companyId, actor, "agent_fired", { tokenId });
    });
  }

  async agentTokens(companyId: string) {
    return this.db.query(`SELECT id, label, expires_at, revoked_at, created_at FROM agent_tokens WHERE company_id = $1 ORDER BY created_at DESC`, [companyId]);
  }

  async authenticateAgent(token: string): Promise<{ companyId: string; tokenId: string } | null> {
    if (!token.startsWith("cs_agent_")) return null;
    const [row] = await this.db.query<{ id: string; company_id: string }>(
      `SELECT id, company_id FROM agent_tokens WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > $2`,
      [sha256(token), this.now()],
    );
    return row ? { companyId: row.company_id, tokenId: row.id } : null;
  }

  // ============================================================= telegram

  async createTelegramLinkCode(companyId: string, actor: Actor) {
    const code = randomBytes(4).toString("hex").toUpperCase();
    await this.db.query(`INSERT INTO telegram_links (code, company_id, expires_at) VALUES ($1, $2, $3)`, [
      code, companyId, new Date(this.now().getTime() + 15 * 60 * 1000),
    ]);
    await audit(this.db, companyId, actor, "telegram_link_started", {});
    return code;
  }

  async linkTelegram(code: string, chatId: string): Promise<Company | null> {
    return this.db.tx(async (sql) => {
      const [link] = await sql.query<{ company_id: string }>(
        `UPDATE telegram_links SET used_at = now() WHERE code = $1 AND used_at IS NULL AND expires_at > $2 RETURNING company_id`,
        [code.trim().toUpperCase(), this.now()],
      );
      if (!link) return null;
      const [c] = await sql.query<Company>(`UPDATE companies SET telegram_chat_id = $2 WHERE id = $1 RETURNING *`, [link.company_id, chatId]);
      await audit(sql, link.company_id, `telegram:${chatId}`, "telegram_linked", {});
      return c!;
    });
  }

  async companiesForChat(chatId: string) {
    return this.db.query<Company>(`SELECT * FROM companies WHERE telegram_chat_id = $1`, [chatId]);
  }
}

export type NotifyEvent = { type: "proposal"; proposalId: string } | { type: "payment_failed"; paymentId: string };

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

export const maskAccount = (n: string) => "******" + n.slice(-4);
export const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
