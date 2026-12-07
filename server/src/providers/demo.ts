import { TransferRejected, type PayeeAccount, type Provider, type TransferRequest, type TransferResult, type TransferStatus } from "./types.ts";

/**
 * A pretend bank for demos and tests. It knows a handful of made-up accounts
 * and their registered names, holds a balance in memory and settles every
 * transfer after `settleMs`. Nothing real moves. Label it as demo data
 * wherever it is shown.
 */
export const DEMO_ACCOUNTS: Record<string, string> = {
  // bankCode:accountNumber -> name the "bank" holds
  "058:0123456789": "NORTHWIND HOSTING LIMITED",
  "044:0234567891": "ADEOLA PROPERTIES LTD",
  "011:3045678912": "BRIGHTPATH INTERNET SERVICES",
  "057:2056789123": "FUNMILAYO ADEBAYO",
  "033:2067891234": "IBRAHIM MUSA",
  "232:0078912345": "LAGOS POWER AND UTILITIES",
  // the scam account a fake "we changed our bank details" invoice points to
  "50211:5091234567": "CHINEDU OKAFOR",
};

export class DemoProvider implements Provider {
  readonly name = "demo";
  private balance: number;
  private readonly transfers = new Map<string, { status: TransferStatus; at: number; amount: number }>();

  constructor(
    startingBalance = 5_000_000_00, // ₦5,000,000
    private readonly settleMs = 5_000,
    private readonly accounts: Record<string, string> = DEMO_ACCOUNTS,
    private readonly clock: () => number = Date.now,
  ) {
    this.balance = startingBalance;
  }

  async resolveAccount(bankCode: string, accountNumber: string) {
    return this.accounts[`${bankCode}:${accountNumber}`] ?? null;
  }

  async prepareRecipient(p: PayeeAccount) {
    return `DEMO_${p.bankCode}_${p.accountNumber}`;
  }

  async getBalance() {
    return this.balance;
  }

  /** Top up the demo balance (a pretend deposit). */
  deposit(amount: number) {
    this.balance += amount;
  }

  async transfer(req: TransferRequest): Promise<TransferResult> {
    const existing = this.transfers.get(req.reference);
    if (existing) return this.view(req.reference)!; // same reference twice: no second payout
    if (req.amount > this.balance) throw new TransferRejected("Insufficient demo balance");
    this.balance -= req.amount;
    this.transfers.set(req.reference, { status: "pending", at: this.clock(), amount: req.amount });
    return this.view(req.reference)!;
  }

  private view(reference: string): TransferResult | null {
    const t = this.transfers.get(reference);
    if (!t) return null;
    if (t.status === "pending" && this.clock() - t.at >= this.settleMs) t.status = "success";
    return { status: t.status, providerStatus: `demo:${t.status}` };
  }

  async checkTransfer(reference: string) {
    return this.view(reference);
  }

  async parseWebhook() {
    return null; // the demo bank does not call back; payments are checked instead
  }
}
